// supabase/functions/deactivate-counselor/index.ts
// Called by the counselors_deactivated database webhook (see migrations) or by an operator.
import { timingSafeEqual } from "node:crypto";
import { getAccessToken, deleteCalendarEvent } from "../_shared/google-calendar.ts";
import { HttpError, json, readJson, safe } from "../_shared/http.ts";
import { adminClient } from "../_shared/auth.ts";

Deno.serve(safe(async (req) => {
  const given = new TextEncoder().encode(req.headers.get("Authorization") ?? "");
  const expected = new TextEncoder().encode(`Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new HttpError(403, "Not authorized");
  }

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
    .select("id, google_event_id")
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
    let calendarDeleted = false;
    if (tokenRow) {
      try {
        const accessToken = await getAccessToken(tokenRow.refresh_token);
        await deleteCalendarEvent(accessToken, "primary", booking.google_event_id);
        calendarDeleted = true;
      } catch (error) {
        console.error(`Failed to delete calendar event for booking ${booking.id}:`, error);
      }
    }
    const { error: cancelError } = await admin.from("bookings").update({ status: "cancelled" }).eq("id", booking.id);
    if (cancelError) console.error(`Failed to mark booking ${booking.id} cancelled:`, cancelError);
    // Either the calendar cleanup or the DB update failed: the operator must follow up personally.
    if (!calendarDeleted || cancelError) manualFollowUp.push(booking.id);
  }

  return json({ cancelled: (bookings ?? []).length, manualFollowUp });
}));
