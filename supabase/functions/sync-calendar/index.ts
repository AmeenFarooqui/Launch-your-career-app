// supabase/functions/sync-calendar/index.ts
// The retry worker. Run it on a schedule (see README) with the service-role key.
// It takes bookings whose Google Calendar copy may be out of date and brings Google in line with
// the booking's current row. Failures stay pending and are retried with a growing delay.
import { deleteCalendarEvent, getAccessToken, getCalendarEvent, GoogleTokenError, patchCalendarEvent } from "../_shared/google-calendar.ts";
import { reconcileBooking } from "../_shared/calendar-sync.ts";
import { json, safe } from "../_shared/http.ts";
import { adminClient, requireServiceRole } from "../_shared/auth.ts";

const BATCH = 25;

Deno.serve(safe(async (req) => {
  requireServiceRole(req);
  const admin = adminClient();

  const { data: due, error } = await admin.rpc("claim_pending_syncs", { p_limit: BATCH });
  if (error) {
    console.error("claim_pending_syncs failed:", error);
    throw new Error("Could not claim pending syncs");
  }

  const tokens = new Map<string, { refresh: string; access?: string }>();
  let synced = 0;
  let failed = 0;

  for (const booking of due ?? []) {
    try {
      let t = tokens.get(booking.counselor_id);
      if (!t) {
        const { data: row } = await admin.from("counselor_tokens").select("refresh_token").eq("counselor_id", booking.counselor_id).single();
        if (!row) throw new Error("Counselor has no calendar token");
        t = { refresh: row.refresh_token };
        tokens.set(booking.counselor_id, t);
      }
      try {
        t.access ??= await getAccessToken(t.refresh);
      } catch (err) {
        if (err instanceof GoogleTokenError) {
          await admin.rpc("mark_calendar_disconnected", { p_counselor_id: booking.counselor_id, p_failed_token: t.refresh });
        }
        throw err;
      }
      const access = t.access;

      const result = await reconcileBooking(booking, {
        getEvent: (id) => getCalendarEvent(access, "primary", id),
        patchEvent: (id, patch) => patchCalendarEvent(access, "primary", id, patch),
        deleteEvent: (id) => deleteCalendarEvent(access, "primary", id),
      });

      if (result.meet_link) {
        await admin.from("bookings").update({ meet_link: result.meet_link }).eq("id", booking.id);
      }
      await admin.rpc("mark_booking_synced", {
        p_booking: booking.id,
        p_start: booking.start_time,
        p_end: booking.end_time,
        p_status: booking.status,
      });
      synced++;
    } catch (err) {
      failed++;
      console.error(`Calendar sync failed for booking ${booking.id}:`, err);
      await admin.from("bookings").update({ sync_error: String(err).slice(0, 500) }).eq("id", booking.id);
    }
  }

  return json({ claimed: (due ?? []).length, synced, failed });
}));
