// supabase/functions/deactivate-counselor/index.ts
// Called by a Supabase Database Webhook on counselors (see README) or by an operator.
import { getGoogleAccess, deleteBookingEvent, type GoogleAccess } from "../_shared/google-calendar.ts";
import { HttpError, json, readJson, safe } from "../_shared/http.ts";
import { adminClient, requireServiceRole } from "../_shared/auth.ts";

Deno.serve(safe(async (req) => {
  requireServiceRole(req);

  // Accept {counselor_id} from an operator, or a database webhook payload {record: {id}}.
  const body = await readJson(req);
  const record = body.record as { id?: unknown } | undefined;
  // A database webhook fires on every counselors update: only act when approval is revoked.
  const oldRecord = body.old_record as { approved?: unknown } | undefined;
  const newRecord = body.record as { approved?: unknown } | undefined;
  if (body.type === "UPDATE" && !(oldRecord?.approved === true && newRecord?.approved === false)) {
    return json({ skipped: true });
  }
  const counselor_id = typeof body.counselor_id === "string" ? body.counselor_id : record?.id;
  if (typeof counselor_id !== "string" || !counselor_id) throw new HttpError(400, "counselor_id is required");

  const admin = adminClient();

  // ONE database transaction revokes approval and cancels every upcoming booking, queuing each for
  // Google. If this process stops at any point after this call, nothing is half done: the worker
  // finishes the calendar side. It also returns exactly the bookings that were cancelled.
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
