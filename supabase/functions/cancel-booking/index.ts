// supabase/functions/cancel-booking/index.ts
import { getGoogleAccess, deleteBookingEvent } from "../_shared/google-calendar.ts";
import { canCancelOrReschedule } from "../_shared/booking-rules.ts";
import { HttpError, json, readJson, requireString, safe } from "../_shared/http.ts";
import { adminClient, requireUser } from "../_shared/auth.ts";

Deno.serve(safe(async (req) => {
  const user = await requireUser(req);
  const callerId = user.id;

  const booking_id = requireString(await readJson(req), "booking_id");
  const admin = adminClient();

  const { data: booking, error: bookingError } = await admin
    .from("bookings")
    .select("student_id, counselor_id, start_time, end_time, status, google_event_id, calendar_id")
    .eq("id", booking_id)
    .single();
  if (bookingError || !booking) throw new HttpError(404, "Booking not found");
  if (callerId !== booking.student_id && callerId !== booking.counselor_id) {
    throw new HttpError(403, "Not your booking");
  }
  if (booking.status !== "confirmed") throw new HttpError(400, "Booking is already cancelled");
  if (!canCancelOrReschedule(booking.start_time)) {
    throw new HttpError(400, "Too late to cancel: must be more than 1 hour before start");
  }

  // The database change comes first and is the source of truth. It is marked pending, so if the
  // Google call below fails the sync worker retries the deletion instead of it being lost.
  const { data: cancelled, error: updateError } = await admin
    .from("bookings")
    .update({ status: "cancelled", sync_status: "pending", sync_attempts: 0, sync_next_at: new Date().toISOString(), sync_error: null })
    .eq("id", booking_id)
    .eq("status", "confirmed")
    .select("id");
  if (updateError) {
    console.error("Failed to mark booking cancelled:", updateError);
    throw new HttpError(500, "Failed to cancel booking");
  }
  if (!cancelled?.length) throw new HttpError(400, "Booking is already cancelled");

  let syncStatus = "pending";
  const { data: lease } = await admin.rpc("acquire_sync_lease", { p_booking: booking_id, p_seconds: 60 });
  if (lease) {
    try {
      const { data: tokenRow } = await admin
        .from("counselor_tokens")
        .select("refresh_token")
        .eq("counselor_id", booking.counselor_id)
        .single();
      if (!tokenRow) throw new Error("Counselor has no calendar token");
      // Throws unless the deletion is proven on the calendar the booking was made on.
      await deleteBookingEvent(await getGoogleAccess(tokenRow.refresh_token), booking);
      const { data: acked, error: ackError } = await admin.rpc("mark_booking_synced", { p_booking: booking_id, p_start: booking.start_time, p_end: booking.end_time, p_status: "cancelled", p_lease: lease });
      if (ackError) throw new Error(`Could not record the sync: ${ackError.message}`);
      syncStatus = acked ? "synced" : "pending";
    } catch (error) {
      console.error(`Failed to delete calendar event for booking ${booking_id}; the sync worker will retry:`, error);
      // Leave the reason on the row (still under our lease) so an unresolved cancellation is visible.
      await admin.from("bookings").update({ sync_error: String(error).slice(0, 500) }).eq("id", booking_id).eq("sync_lease_id", lease);
      await admin.rpc("release_sync_lease", { p_booking: booking_id, p_lease: lease });
    }
  }
  return json({ ok: true, sync_status: syncStatus });
}));
