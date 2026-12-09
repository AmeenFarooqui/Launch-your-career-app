// supabase/functions/reschedule-booking/index.ts
import { getAccessToken, getCalendarEvent, patchCalendarEvent } from "../_shared/google-calendar.ts";
import {
  isDurationOfferedByCounselor,
  isFarEnoughInAdvance,
  canCancelOrReschedule,
} from "../_shared/booking-rules.ts";
import { HttpError, json, readJson, requireInt, requireIso, requireString, safe } from "../_shared/http.ts";
import { adminClient, requireUser } from "../_shared/auth.ts";
import { requireOpenSlot } from "../_shared/slot-check.ts";
import { mapBookingDbError } from "../_shared/booking-errors.ts";

Deno.serve(safe(async (req) => {
  const user = await requireUser(req);
  const studentId = user.id;

  const body = await readJson(req);
  const booking_id = requireString(body, "booking_id");
  const new_start_time = requireIso(body, "new_start_time");
  const new_duration_minutes = requireInt(body, "new_duration_minutes");

  const admin = adminClient();

  const { data: booking, error: bookingError } = await admin
    .from("bookings")
    .select("student_id, counselor_id, start_time, end_time, status, google_event_id, invite_created_at")
    .eq("id", booking_id)
    .single();
  if (bookingError || !booking || booking.student_id !== studentId) {
    throw new HttpError(404, "Booking not found");
  }
  if (booking.status !== "confirmed") throw new HttpError(400, "Booking is cancelled");
  if (!canCancelOrReschedule(booking.start_time)) {
    throw new HttpError(400, "Too late to reschedule: must be more than 1 hour before the current start time");
  }
  if (!isFarEnoughInAdvance(new_start_time)) {
    throw new HttpError(400, "New time must be at least 2 hours from now");
  }

  const { data: counselor, error: counselorError } = await admin
    .from("counselors")
    .select("allowed_durations, approved, calendar_connected, timezone, working_hours")
    .eq("id", booking.counselor_id)
    .single();
  if (counselorError || !counselor) throw new HttpError(404, "Counselor is not bookable");
  if (!isDurationOfferedByCounselor(new_duration_minutes, counselor.allowed_durations)) {
    throw new HttpError(400, "This counselor does not offer that duration");
  }

  // Look up the token before touching the DB so a missing row cannot report failure after a commit.
  const { data: tokenRow, error: tokenRowError } = await admin
    .from("counselor_tokens")
    .select("refresh_token")
    .eq("counselor_id", booking.counselor_id)
    .single();
  if (tokenRowError || !tokenRow || !counselor.approved || !counselor.calendar_connected) {
    throw new HttpError(404, "Counselor is not bookable");
  }

  const accessToken = await getAccessToken(tokenRow.refresh_token);
  // Check the invite BEFORE changing anything: if the counselor already deleted it from their calendar,
  // moving it would resurrect an event they removed on purpose. Refuse; the worker cancels the booking.
  const existing = await getCalendarEvent(accessToken, "primary", booking.google_event_id);
  if (existing?.status === "cancelled") {
    throw new HttpError(409, "This session was removed from the counselor's calendar, so it can't be moved. It will be cancelled shortly.");
  }
  if (!existing && booking.invite_created_at) {
    throw new HttpError(409, "We couldn't find this session on the counselor's calendar, so it can't be moved right now.");
  }

  await requireOpenSlot(accessToken, counselor, new_start_time, new_duration_minutes, {
    start: booking.start_time,
    end: booking.end_time,
  });

  const newEndTime = new Date(new Date(new_start_time).getTime() + new_duration_minutes * 60 * 1000).toISOString();

  // The DB update runs first so the exclusion constraint is the one true
  // arbiter of overlap: if it fails, Google Calendar was never touched.
  const { error: updateError } = await admin.rpc("reschedule_booking_row", {
    p_booking: booking_id,
    p_student: studentId,
    p_start: new_start_time,
    p_end: newEndTime,
  });
  if (updateError) {
    console.error("reschedule_booking_row failed:", updateError);
    throw mapBookingDbError(updateError);
  }

  // The DB update (source of truth) already committed and left the booking marked pending. If the
  // Calendar call fails the booking stays pending and the sync worker retries with the latest times,
  // so the student is told the reschedule worked but that the invite is still catching up.
  // Only one writer may talk to Google for this booking at a time (otherwise an older write could
  // land after a newer one). If someone else holds the lease the booking stays pending and the
  // worker brings Google up to date with the latest times.
  // Only one writer should talk to Google for this booking at a time. And even then, the update is
  // CONDITIONAL on the event's etag: if anything changed the event since we read it (including a
  // slow, older request of ours that Google applies late), Google refuses with 412 instead of
  // letting a stale write win. Either way the booking just stays pending and the worker brings
  // Google up to date from the latest row.
  let syncStatus = "pending";
  const { data: lease } = await admin.rpc("acquire_sync_lease", { p_booking: booking_id, p_seconds: 60 });
  if (lease) {
    try {
      const current = await getCalendarEvent(accessToken, "primary", booking.google_event_id);
      if (!current) throw new Error("The calendar event is missing; the worker will decide what to do");
      // Deleted by the counselor between the check above and now: never patch it back to life.
      if (current.status === "cancelled") throw new Error("The counselor deleted this event; the worker will cancel the booking");
      await patchCalendarEvent(
        accessToken,
        "primary",
        booking.google_event_id,
        { start: { dateTime: new_start_time }, end: { dateTime: newEndTime } },
        undefined,
        current.etag,
      );
      // Stays pending (acknowledged = false) if the booking changed again meanwhile or still has no Meet link.
      const { data: acked, error: ackError } = await admin.rpc("mark_booking_synced", {
        p_booking: booking_id,
        p_start: new_start_time,
        p_end: newEndTime,
        p_status: "confirmed",
        p_lease: lease,
      });
      if (ackError) throw new Error(`Could not record the sync: ${ackError.message}`);
      syncStatus = acked ? "synced" : "pending";
    } catch (error) {
      console.error(`Failed to patch calendar event for booking ${booking_id}; the sync worker will retry:`, error);
      await admin.rpc("release_sync_lease", { p_booking: booking_id, p_lease: lease });
    }
  }
  return json({ ok: true, sync_status: syncStatus });
}));
