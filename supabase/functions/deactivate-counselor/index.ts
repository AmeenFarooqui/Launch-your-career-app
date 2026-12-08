// supabase/functions/deactivate-counselor/index.ts
// Called by the counselors_deactivated database webhook (see migrations) or by an operator.
import { getAccessToken, deleteCalendarEvent } from "../_shared/google-calendar.ts";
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

  const { error: approveError } = await admin.from("counselors").update({ approved: false }).eq("id", counselor_id);
  if (approveError) {
    console.error(`Failed to mark counselor ${counselor_id} as not approved:`, approveError);
    throw new HttpError(500, "Failed to deactivate counselor");
  }

  const { data: bookings, error: bookingsError } = await admin
    .from("bookings")
    .select("id, google_event_id, start_time, end_time")
    .eq("counselor_id", counselor_id)
    .eq("status", "confirmed")
    .gt("start_time", new Date().toISOString());
  if (bookingsError) {
    console.error(`Failed to fetch upcoming bookings for counselor ${counselor_id}:`, bookingsError);
    throw new HttpError(500, "Failed to deactivate counselor");
  }

  const { data: tokenRow } = await admin
    .from("counselor_tokens")
    .select("refresh_token")
    .eq("counselor_id", counselor_id)
    .single();

  const manualFollowUp: string[] = [];

  for (const booking of bookings ?? []) {
    // Cancel in the database first and mark it pending; the sync worker retries the calendar side.
    const { error: cancelError } = await admin
      .from("bookings")
      .update({ status: "cancelled", sync_status: "pending", sync_attempts: 0, sync_next_at: new Date().toISOString(), sync_error: null })
      .eq("id", booking.id);
    if (cancelError) {
      console.error(`Failed to mark booking ${booking.id} cancelled:`, cancelError);
      manualFollowUp.push(booking.id);
      continue;
    }

    let calendarDeleted = false;
    if (tokenRow) {
      try {
        const accessToken = await getAccessToken(tokenRow.refresh_token);
        await deleteCalendarEvent(accessToken, "primary", booking.google_event_id);
        await admin.rpc("mark_booking_synced", { p_booking: booking.id, p_start: booking.start_time, p_end: booking.end_time, p_status: "cancelled" });
        calendarDeleted = true;
      } catch (error) {
        console.error(`Failed to delete calendar event for booking ${booking.id}:`, error);
      }
    }
    // If the counselor's Google token is dead the worker cannot delete the event either, so the
    // operator has to contact the student and guardian personally.
    if (!calendarDeleted) manualFollowUp.push(booking.id);
  }

  return json({ cancelled: (bookings ?? []).length, manualFollowUp });
}));
