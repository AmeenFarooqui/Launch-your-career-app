// supabase/functions/sync-calendar/index.ts
// The retry worker. Run it on a schedule (see README) with the service-role key.
// It takes bookings whose Google Calendar copy may be out of date and brings Google in line with
// the booking's current row (delete, move, create a missing event, or fetch a Meet link).
// Failures stay pending and are retried with a growing delay.
import {
  createCalendarEvent,
  deleteCalendarEvent,
  getAccessToken,
  getCalendarEvent,
  GoogleApiError,
  GoogleTokenError,
  patchCalendarEvent,
} from "../_shared/google-calendar.ts";
import { buildSessionEvent, reconcileBooking, syncOne, type SyncableBooking } from "../_shared/calendar-sync.ts";
import { json, safe } from "../_shared/http.ts";
import { adminClient, requireServiceRole } from "../_shared/auth.ts";

const BATCH = 10;

Deno.serve(safe(async (req) => {
  requireServiceRole(req);
  const admin = adminClient();

  const { data: due, error } = await admin.rpc("claim_pending_syncs", { p_limit: BATCH });
  if (error) {
    console.error("claim_pending_syncs failed:", error);
    throw new Error("Could not claim pending syncs");
  }

  const tokens = new Map<string, { refresh: string; access?: string }>();
  const counts = { synced: 0, skipped: 0, requeued: 0, failed: 0 };

  const accessFor = async (counselorId: string) => {
    let t = tokens.get(counselorId);
    if (!t) {
      const { data: row } = await admin.from("counselor_tokens").select("refresh_token").eq("counselor_id", counselorId).single();
      if (!row) throw new Error("Counselor has no calendar token");
      t = { refresh: row.refresh_token };
      tokens.set(counselorId, t);
    }
    try {
      t.access ??= await getAccessToken(t.refresh);
    } catch (err) {
      if (err instanceof GoogleTokenError) {
        await admin.rpc("mark_calendar_disconnected", { p_counselor_id: counselorId, p_failed_token: t.refresh });
      }
      throw err;
    }
    return t.access;
  };

  for (const claimed of due ?? []) {
    const outcome = await syncOne(claimed, {
      // Lease first, THEN re-read the row: it may have changed since it was claimed.
      acquireLease: async () => (await admin.rpc("acquire_sync_lease", { p_booking: claimed.id, p_seconds: 60 })).data ?? null,
      fetchCurrent: async () => (await admin.from("bookings").select("*").eq("id", claimed.id).single()).data,
      reconcile: async (booking: SyncableBooking & { counselor_id?: string }, lease: string) => {
        const access = await accessFor(booking.counselor_id as string);
        return await reconcileBooking(booking, {
          getEvent: (id) => getCalendarEvent(access, "primary", id),
          patchEvent: (id, patch, etag) => patchCalendarEvent(access, "primary", id, patch, undefined, etag),
          deleteEvent: (id) => deleteCalendarEvent(access, "primary", id),
          // Conditional on OUR lease and on the link we read: a delayed worker must not wipe a link a
          // newer owner has stored, and a clear that matched nothing must stop the run.
          discardMeetLink: async (b) => {
            const { data, error: clearError } = await admin
              .from("bookings")
              .update({ meet_link: null })
              .eq("id", b.id)
              .eq("sync_lease_id", lease)
              .eq("meet_link", b.meet_link as string)
              .select("id");
            if (clearError) throw new Error(`Could not clear the old Meet link: ${clearError.message}`);
            if (!data?.length) throw new Error("Could not clear the old Meet link: the booking changed or the lease was lost");
          },
          createEvent: async (b) => {
            // The addresses recorded when the booking was reserved, never the editable profile.
            const { data: recipients } = await admin
              .from("booking_recipients")
              .select("student_email, guardian_email, confirmed")
              .eq("booking_id", b.id)
              .single();
            if (!recipients?.student_email || !recipients?.guardian_email) throw new Error("No recipients were recorded for this booking");
            if (!recipients.confirmed) {
              throw new Error("Recipients of this older booking are unconfirmed; an operator must review them before an invite is created");
            }
            const body = buildSessionEvent({
              eventId: b.google_event_id,
              start: b.start_time,
              end: b.end_time,
              studentEmail: recipients.student_email,
              guardianEmail: recipients.guardian_email,
              requestId: b.id,
            });
            try {
              return await createCalendarEvent(access, "primary", body);
            } catch (err) {
              // 409: the original request created it just now. Use that event.
              if (err instanceof GoogleApiError && err.status === 409) {
                const existing = await getCalendarEvent(access, "primary", b.google_event_id);
                if (existing) return existing;
              }
              throw err;
            }
          },
        });
      },
      // Store the link and acknowledge in ONE step, against the exact state we just pushed.
      acknowledge: async (booking, meetLink, lease) => {
        const { data, error: ackError } = await admin.rpc("mark_booking_synced", {
          p_booking: booking.id,
          p_start: booking.start_time,
          p_end: booking.end_time,
          p_status: booking.status,
          p_meet_link: meetLink,
          p_lease: lease,
        });
        if (ackError) throw new Error(`Could not record the sync: ${ackError.message}`);
        return data === true;
      },
      releaseLease: async (lease) => {
        await admin.rpc("release_sync_lease", { p_booking: claimed.id, p_lease: lease });
      },
      recordError: async (message, lease) => {
        console.error(`Calendar sync failed for booking ${claimed.id}:`, message);
        await admin.from("bookings").update({ sync_error: message }).eq("id", claimed.id);
        await admin.rpc("release_sync_lease", { p_booking: claimed.id, p_lease: lease }); // only ours
      },
    });
    counts[outcome]++;
  }

  return json({ claimed: (due ?? []).length, ...counts });
}));
