// supabase/functions/deactivate-counselor/index.ts
// Operator-only: revoke a counselor and delete their upcoming invites right away.
// Revoking approval any other way (dashboard, SQL) cancels the bookings too, in the database itself
// (trigger counselors_cancel_bookings_on_unapprove), and the sync worker deletes the invites. No webhook
// is needed, and none is accepted: acting on a delayed webhook payload could undo a later reapproval.
import { getGoogleAccess, deleteBookingEvent, type GoogleAccess } from "../_shared/google-calendar.ts";
import { HttpError, json, readJson, requireString, safe } from "../_shared/http.ts";
import { adminClient, requireServiceRole } from "../_shared/auth.ts";

Deno.serve(safe(async (req) => {
  requireServiceRole(req);

  const counselor_id = requireString(await readJson(req), "counselor_id");

  const admin = adminClient();

  // Revoking approval cancels every upcoming booking in the same statement (the trigger), queuing each
  // for Google. It returns the upcoming bookings cancelled by deactivation that still wait for Google.
  const { data: cancelled, error } = await admin.rpc("deactivate_counselor_row", { p_counselor: counselor_id });
  if (error) {
    console.error(`Failed to deactivate counselor ${counselor_id}:`, error);
    if (error.message?.includes("counselor_not_found")) throw new HttpError(404, "Counselor not found");
    throw new HttpError(500, "Failed to deactivate counselor");
  }

  const { data: tokenRow } = await admin
    .from("counselor_tokens")
    .select("refresh_token")
    .eq("counselor_id", counselor_id)
    .single();

  // Best effort now (so people are told right away); anything that fails stays pending for the worker.
  const manualFollowUp: string[] = [];
  let google: GoogleAccess | null = null;
  for (const booking of cancelled ?? []) {
    let calendarDeleted = false;
    const { data: lease } = await admin.rpc("acquire_sync_lease", { p_booking: booking.id, p_seconds: 60 });
    if (tokenRow && lease) {
      try {
        google ??= await getGoogleAccess(tokenRow.refresh_token);
        await deleteBookingEvent(google, booking); // throws unless the deletion is proven
        const { data: acked, error: ackError } = await admin.rpc("mark_booking_synced", {
          p_booking: booking.id,
          p_start: booking.start_time,
          p_end: booking.end_time,
          p_status: "cancelled",
          p_lease: lease,
        });
        calendarDeleted = !ackError && acked === true;
      } catch (err) {
        console.error(`Failed to delete calendar event for booking ${booking.id}:`, err);
        await admin.rpc("release_sync_lease", { p_booking: booking.id, p_lease: lease });
      }
    }
    // If the counselor's Google token is dead the worker cannot delete the event either, so the
    // operator has to contact the student and guardian personally.
    if (!calendarDeleted) manualFollowUp.push(booking.id);
  }

  return json({ cancelled: (cancelled ?? []).length, manualFollowUp });
}));
