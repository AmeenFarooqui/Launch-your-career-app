// supabase/functions/cancel-booking/index.ts
import { getAccessToken, deleteCalendarEvent } from "../_shared/google-calendar.ts";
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
    .select("student_id, counselor_id, start_time, status, google_event_id")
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

  const { data: tokenRow } = await admin
    .from("counselor_tokens")
    .select("refresh_token")
    .eq("counselor_id", booking.counselor_id)
    .single();
  if (tokenRow) {
    // A dead/revoked Google token must not trap the cancel forever: the DB
    // update below is the authoritative state change.
    try {
      const accessToken = await getAccessToken(tokenRow.refresh_token);
      await deleteCalendarEvent(accessToken, "primary", booking.google_event_id);
    } catch (error) {
      console.error(`Failed to delete calendar event for booking ${booking_id}:`, error);
    }
  }

  const { error: updateError } = await admin.from("bookings").update({ status: "cancelled" }).eq("id", booking_id);
  if (updateError) {
    console.error("Failed to mark booking cancelled after calendar deletion:", updateError);
    throw new HttpError(500, "Failed to cancel booking");
  }

  return json({ ok: true });
}));
