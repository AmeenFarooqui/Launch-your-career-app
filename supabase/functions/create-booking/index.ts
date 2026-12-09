// supabase/functions/create-booking/index.ts
import { getAccessToken, createCalendarEvent } from "../_shared/google-calendar.ts";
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

  const accessToken = await getAccessToken(tokenRow.refresh_token);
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
  });
  if (bookingError) {
    console.error("reserve_booking failed:", bookingError);
    throw mapBookingDbError(bookingError);
  }

  let meetLink: string | null = null;
  try {
    const event = await createCalendarEvent(
      accessToken,
      "primary",
      buildSessionEvent({
        eventId,
        start: start_time,
        end: endTime,
        studentEmail: profile.email,
        guardianEmail: profile.guardian_email,
        requestId: reserved.id,
      }),
    );
    meetLink = event.hangoutLink ?? event.conferenceData?.entryPoints?.[0]?.uri ?? null;
  } catch (error) {
    // Cancel the reservation and queue the cancellation: if Google actually created the event
    // before the failure, the worker deletes it by its known id.
    console.error("Calendar event creation failed; cancelling the reservation:", error);
    const { error: cancelError } = await admin
      .from("bookings")
      .update({ status: "cancelled", sync_status: "pending", sync_attempts: 0, sync_next_at: new Date().toISOString() })
      .eq("id", reserved.id);
    if (cancelError) console.error("Failed to cancel the reservation after a calendar failure:", cancelError);
    throw new HttpError(502, "Could not create the calendar invite. Please try again.");
  }

  // Acknowledge: stores the Meet link and marks the booking synced. Without a link yet the booking
  // stays pending and the worker fetches it later.
  const { error: ackError } = await admin.rpc("mark_booking_synced", {
    p_booking: reserved.id,
    p_start: reserved.start_time,
    p_end: reserved.end_time,
    p_status: "confirmed",
    p_meet_link: meetLink,
  });
  if (ackError) console.error("mark_booking_synced failed (the worker will reconcile):", ackError);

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
