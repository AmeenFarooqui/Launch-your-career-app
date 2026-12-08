// supabase/functions/create-booking/index.ts
import { getAccessToken, createCalendarEvent, deleteCalendarEvent } from "../_shared/google-calendar.ts";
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

  const event = await createCalendarEvent(accessToken, "primary", {
    summary: "Career counseling session",
    start: { dateTime: start_time },
    end: { dateTime: endTime },
    attendees: [{ email: profile.email }, { email: profile.guardian_email, optional: true }],
    guestsCanInviteOthers: false,
    conferenceData: { createRequest: { requestId: crypto.randomUUID() } },
  });
  const meetLink = event.hangoutLink ?? event.conferenceData?.entryPoints?.[0]?.uri;

  // One transaction checks the 3-session cap and the counselor's approval, then inserts.
  const { data: booking, error: bookingError } = await admin.rpc("reserve_booking", {
    p_student: studentId,
    p_counselor: counselor_id,
    p_start: start_time,
    p_end: endTime,
    p_meet_link: meetLink ?? null,
    p_event_id: event.id,
  });

  if (bookingError) {
    // Lost a race (overlap, cap, or the counselor was just deactivated): undo the
    // calendar event so the counselor's calendar doesn't show a phantom session.
    console.error("reserve_booking failed:", bookingError);
    await deleteCalendarEvent(accessToken, "primary", event.id).catch((err) =>
      console.error("Failed to roll back calendar event after booking insert failure:", err)
    );
    throw mapBookingDbError(bookingError);
  }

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

  return json({ booking });
}));
