// supabase/functions/create-booking/index.ts
import { getGoogleAccess, createCalendarEvent, getCalendarEvent, GoogleApiError } from "../_shared/google-calendar.ts";
import { buildSessionEvent } from "../_shared/calendar-sync.ts";
import { isDurationOfferedByCounselor, isFarEnoughInAdvance } from "../_shared/booking-rules.ts";
import { HttpError, json, readJson, requireInt, requireIso, requireString, safe } from "../_shared/http.ts";
import { adminClient, requireUser } from "../_shared/auth.ts";
import { requireOpenSlot } from "../_shared/slot-check.ts";
import { mapBookingDbError } from "../_shared/booking-errors.ts";

const MAX_ACTIVE_BOOKINGS = 3;

Deno.serve(safe(async (req) => {
  const user = await requireUser(req);
  const studentId = user.id;

  const body = await readJson(req);
  const counselor_id = requireString(body, "counselor_id");
  const start_time = requireIso(body, "start_time");
  const duration_minutes = requireInt(body, "duration_minutes");

  const admin = adminClient();

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("email, guardian_email, push_token")
    .eq("id", studentId)
    .single();
  if (profileError || !profile?.email || !profile?.guardian_email) {
    throw new HttpError(400, "Add your email and a guardian email before booking");
  }

  // Early, friendly check so we do not send an invite just to roll it back. The authoritative
  // check is inside reserve_booking, which holds up under simultaneous requests.
  const { count: activeCount } = await admin
    .from("bookings")
    .select("id", { count: "exact", head: true })
    .eq("student_id", studentId)
    .eq("status", "confirmed")
    .gt("start_time", new Date().toISOString());
  if ((activeCount ?? 0) >= MAX_ACTIVE_BOOKINGS) {
    throw new HttpError(429, `You can have at most ${MAX_ACTIVE_BOOKINGS} upcoming sessions`);
  }

  const { data: counselor, error: counselorError } = await admin
    .from("counselors")
    .select("allowed_durations, approved, calendar_connected, timezone, working_hours")
    .eq("id", counselor_id)
    .single();
  if (counselorError || !counselor || !counselor.approved || !counselor.calendar_connected) {
    throw new HttpError(404, "Counselor is not bookable");
  }
  if (!isDurationOfferedByCounselor(duration_minutes, counselor.allowed_durations)) {
    throw new HttpError(400, "This counselor does not offer that duration");
  }
  if (!isFarEnoughInAdvance(start_time)) {
    throw new HttpError(400, "Sessions must be booked at least 2 hours in advance");
  }

  const { data: tokenRow, error: tokenRowError } = await admin
    .from("counselor_tokens")
    .select("refresh_token")
    .eq("counselor_id", counselor_id)
    .single();
  if (tokenRowError || !tokenRow) throw new HttpError(404, "Counselor is not bookable");

  const google = await getGoogleAccess(tokenRow.refresh_token);
  // The invite's account must be known BEFORE anything is sent, and recorded exactly. Without it,
  // reserve_booking would fall back to the CURRENT token row, which a reconnect can change between
  // here and the reservation: the booking would name B while this request sends from A.
  if (!google.accountId) throw new HttpError(409, "This counselor needs to reconnect Google Calendar");
  const accessToken = google.accessToken;
  await requireOpenSlot(accessToken, counselor, start_time, duration_minutes);

  const endTime = new Date(new Date(start_time).getTime() + duration_minutes * 60 * 1000).toISOString();

  // Reserve the booking FIRST. The cap, the 15-minute gap and the counselor's approval are all
  // decided here, in one transaction, before any invite exists. A refused booking therefore never
  // sends anything, and an invite can never exist without a booking row that tracks it.
  // The event id is chosen by us (lowercase hex is a valid Google id) so the event is findable
  // even if this request dies half way: the sync worker will then finish or clean it up.
  const eventId = crypto.randomUUID().replaceAll("-", "");
  const { data: reserved, error: bookingError } = await admin.rpc("reserve_booking", {
    p_student: studentId,
    p_counselor: counselor_id,
    p_start: start_time,
    p_end: endTime,
    p_meet_link: null,
    p_event_id: eventId,
    // Recorded BEFORE the invite is sent: if this request dies after Google accepted it, recovery
    // knows which account holds the invite and never re-sends it from another one.
    p_calendar_id: google.accountId,
  });
  if (bookingError) {
    console.error("reserve_booking failed:", bookingError);
    throw mapBookingDbError(bookingError);
  }

  // Only one writer may talk to Google for this booking at a time. A brand-new reservation is ours,
  // so this normally succeeds; if it does not, the worker will finish the job and we report pending.
  const { data: lease } = await admin.rpc("acquire_sync_lease", { p_booking: reserved.id, p_seconds: 60 });

  // The invite goes to the addresses recorded WITH the reservation, never to a profile read later.
  const { data: recipients } = await admin
    .from("booking_recipients")
    .select("student_email, guardian_email")
    .eq("booking_id", reserved.id)
    .single();

  let meetLink: string | null = null;
  if (lease && recipients?.student_email && recipients?.guardian_email) {
    const inviteBody = buildSessionEvent({
      eventId,
      start: start_time,
      end: endTime,
      studentEmail: recipients.student_email,
      guardianEmail: recipients.guardian_email,
      requestId: reserved.id,
    });
    try {
      let event;
      try {
        event = await createCalendarEvent(accessToken, "primary", inviteBody);
      } catch (error) {
        // 409 = an event with our id already exists (the worker created it first): that is fine, use it.
        if (error instanceof GoogleApiError && error.status === 409) {
          event = await getCalendarEvent(accessToken, "primary", eventId);
        } else {
          throw error;
        }
      }
      meetLink = event?.hangoutLink ?? event?.conferenceData?.entryPoints?.[0]?.uri ?? null;
      // Record that the invite exists even if the Meet link is not ready yet, so a later missing event
      // is never mistaken for "never created" and recreated. Also records the account that created it.
      const { error: confirmError } = await admin.rpc("confirm_invite_created", { p_booking: reserved.id, p_lease: lease, p_calendar_id: google.accountId });
      if (confirmError) console.error("confirm_invite_created failed (the worker will reconcile):", confirmError);
    } catch (error) {
      // Cancel the reservation and queue the cancellation: if Google actually created the event
      // before the failure, the worker deletes it by its known id.
      console.error("Calendar event creation failed; cancelling the reservation:", error);
      // Only if we STILL hold the lease: if it expired and the sync worker took the booking over, that
      // writer is finishing the job and we must not cancel its booking or clear its lease.
      const { data: cancelledRows, error: cancelError } = await admin
        .from("bookings")
        .update({ status: "cancelled", sync_status: "pending", sync_attempts: 0, sync_next_at: new Date().toISOString(), sync_lease_until: null, sync_lease_id: null })
        .eq("id", reserved.id)
        .eq("sync_lease_id", lease)
        .select("id");
      if (cancelError) console.error("Failed to cancel the reservation after a calendar failure:", cancelError);
      if (cancelledRows?.length) {
        throw new HttpError(502, "Could not create the calendar invite. Please try again.");
      }
      console.error("Lost the sync lease while creating the invite; leaving the booking to its new owner");
    }
  }

  // Acknowledge: stores the Meet link, marks the booking synced and ends our lease. Without a link
  // (or without the lease) the booking stays pending and the worker finishes it.
  if (lease) {
    const { error: ackError } = await admin.rpc("mark_booking_synced", {
      p_booking: reserved.id,
      p_start: reserved.start_time,
      p_end: reserved.end_time,
      p_status: "confirmed",
      p_meet_link: meetLink,
      p_lease: lease,
    });
    if (ackError) console.error("mark_booking_synced failed (the worker will reconcile):", ackError);
  }
  const { data: booking } = await admin.from("bookings").select("*").eq("id", reserved.id).single();
  if (profile.push_token) {
    fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        to: profile.push_token,
        title: "Session booked",
        body: `Your session is confirmed for ${new Date(start_time).toLocaleString()}`,
      }),
    }).catch(() => {});
  }

  return json({ booking: booking ?? reserved });
}));
