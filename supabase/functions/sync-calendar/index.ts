// supabase/functions/sync-calendar/index.ts
// The retry worker. Run it on a schedule (see README) with the service-role key.
// It takes bookings whose Google Calendar copy may be out of date and brings Google in line with
// the booking's current row (delete, move, create a missing event, or fetch a Meet link).
// Failures stay pending and are retried with a growing delay.
import {
  createCalendarEvent,
  deleteBookingEvent,
  getCalendarEvent,
  getGoogleAccess,
  GoogleApiError,
  GoogleTokenError,
  patchCalendarEvent,
  type GoogleAccess,
} from "../_shared/google-calendar.ts";
import { isBoundTo } from "../_shared/identity.ts";
import {
  buildSessionEvent,
  calendarCancellationPush,
  reconcileBooking,
  syncOne,
  verifyOne,
  type SyncableBooking,
} from "../_shared/calendar-sync.ts";
import { json, safe } from "../_shared/http.ts";
import { adminClient, requireServiceRole } from "../_shared/auth.ts";

const BATCH = 10;
const VERIFY_BATCH = 10; // upcoming bookings spot-checked against Google per run (each at most hourly)
const SPOT_CHECK_UNVERIFIABLE =
  "Spot-check: the event is missing from the connected Google account, and that is not the account this booking was made on, so it could not be verified. Needs a person to look (was a different Google account connected?).";

Deno.serve(safe(async (req) => {
  requireServiceRole(req);
  const admin = adminClient();

  const { data: due, error } = await admin.rpc("claim_pending_syncs", { p_limit: BATCH });
  if (error) {
    console.error("claim_pending_syncs failed:", error);
    throw new Error("Could not claim pending syncs");
  }

  // The access token and the account it acts as are cached TOGETHER, so a 404 is always judged
  // against the account of the credential that produced it, never a token row re-read later.
  const tokens = new Map<string, { refresh: string; access?: GoogleAccess }>();
  const counts = { synced: 0, skipped: 0, requeued: 0, failed: 0, "calendar-cancelled": 0 };

  const accessFor = async (counselorId: string): Promise<GoogleAccess> => {
    let t = tokens.get(counselorId);
    if (!t) {
      const { data: row } = await admin.from("counselor_tokens").select("refresh_token").eq("counselor_id", counselorId).single();
      if (!row) throw new Error("Counselor has no calendar token");
      t = { refresh: row.refresh_token };
      tokens.set(counselorId, t);
    }
    try {
      t.access ??= await getGoogleAccess(t.refresh);
    } catch (err) {
      if (err instanceof GoogleTokenError) {
        await admin.rpc("mark_calendar_disconnected", { p_counselor_id: counselorId, p_failed_token: t.refresh });
      }
      throw err;
    }
    return t.access;
  };

  // The counselor deleted the event: cancel the booking (with our lease) and tell the student.
  const cancelBecauseEventGone = async (booking: SyncableBooking & { student_id?: string | null }, lease: string) => {
    const { data, error: cancelError } = await admin.rpc("mark_booking_cancelled_by_calendar", { p_booking: booking.id, p_lease: lease });
    if (cancelError) {
      console.error(`Could not cancel booking ${booking.id} after its event was deleted:`, cancelError);
      return false;
    }
    if (data !== true) return false;
    console.warn(`Booking ${booking.id} cancelled: the counselor deleted its calendar event`);
    if (booking.student_id) {
      try {
        const { data: profile } = await admin.from("profiles").select("push_token").eq("id", booking.student_id).single();
        if (profile?.push_token) {
          await fetch("https://exp.host/--/api/v2/push/send", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ to: profile.push_token, ...calendarCancellationPush() }),
            signal: AbortSignal.timeout(10_000),
          });
        }
      } catch (err) {
        console.error("Could not send the cancellation notification (the booking is cancelled regardless):", err);
      }
    }
    return true;
  };

  for (const claimed of due ?? []) {
    let used: GoogleAccess | null = null; // the credential this booking's Google requests were made with
    const outcome = await syncOne(claimed, {
      cancelDeleted: (booking, lease) => cancelBecauseEventGone(booking as SyncableBooking & { student_id?: string | null }, lease),
      calendarBound: async (booking) => isBoundTo(booking as { calendar_id?: string | null }, used?.accountId),
      // Lease first, THEN re-read the row: it may have changed since it was claimed.
      acquireLease: async () => (await admin.rpc("acquire_sync_lease", { p_booking: claimed.id, p_seconds: 60 })).data ?? null,
      fetchCurrent: async () => (await admin.from("bookings").select("*").eq("id", claimed.id).single()).data,
      reconcile: async (booking: SyncableBooking & { counselor_id?: string; calendar_id?: string | null }, lease: string) => {
        const google = used = await accessFor(booking.counselor_id as string);
        const access = google.accessToken;
        return await reconcileBooking(booking, {
          getEvent: (id) => getCalendarEvent(access, "primary", id),
          patchEvent: (id, patch, etag) => patchCalendarEvent(access, "primary", id, patch, undefined, etag),
          // Throws (stays pending, reason recorded) unless the deletion is proven on the booking's account.
          deleteEvent: () => deleteBookingEvent(google, booking),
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
            // The first attempt may have created the invite on the booking's account just before it
            // died; from any other account it is invisible. Only recreate on that same account.
            if (!isBoundTo(b as { calendar_id?: string | null }, google.accountId)) {
              throw new Error("The invite may already exist on the Google account this booking was made on, and a different account is connected now, so it could not be verified and was not re-sent. Needs a person to look.");
            }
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
            const confirmCreated = async () => {
              const { error: confirmError } = await admin.rpc("confirm_invite_created", { p_booking: b.id, p_lease: lease, p_calendar_id: google.accountId });
              if (confirmError) console.error("confirm_invite_created failed:", confirmError);
            };
            try {
              const created = await createCalendarEvent(access, "primary", body);
              await confirmCreated();
              return created;
            } catch (err) {
              // 409: the original request created it just now. Use that event.
              if (err instanceof GoogleApiError && err.status === 409) {
                const existing = await getCalendarEvent(access, "primary", b.google_event_id);
                if (existing) {
                  await confirmCreated();
                  return existing;
                }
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

  // Spot-check upcoming bookings that are in sync: has the counselor deleted the event by hand?
  const verified = { ok: 0, cancelled: 0, skipped: 0, failed: 0, unverifiable: 0 };
  const unverifiableIds: string[] = [];
  const { data: toVerify, error: verifyClaimError } = await admin.rpc("claim_bookings_to_verify", { p_limit: VERIFY_BATCH });
  if (verifyClaimError) console.error("claim_bookings_to_verify failed:", verifyClaimError);
  for (const claimed of toVerify ?? []) {
    let used: GoogleAccess | null = null;
    const outcome = await verifyOne(claimed, {
      acquireLease: async () => (await admin.rpc("acquire_sync_lease", { p_booking: claimed.id, p_seconds: 60 })).data ?? null,
      fetchCurrent: async () => (await admin.from("bookings").select("*").eq("id", claimed.id).single()).data,
      getEvent: async (booking) => {
        try {
          used = await accessFor((booking as SyncableBooking & { counselor_id: string }).counselor_id);
          return await getCalendarEvent(used.accessToken, "primary", booking.google_event_id);
        } catch (err) {
          // An outage, a bad token or a timeout is NOT a deletion: log it and let verifyOne leave the booking alone.
          console.error(`Could not check the calendar event of booking ${booking.id}:`, err);
          throw err;
        }
      },
      cancelDeleted: (booking, lease) => cancelBecauseEventGone(booking as SyncableBooking & { student_id?: string | null }, lease),
      calendarBound: async (booking) => isBoundTo(booking as { calendar_id?: string | null }, used?.accountId),
      releaseLease: async (lease) => {
        await admin.rpc("release_sync_lease", { p_booking: claimed.id, p_lease: lease });
      },
    });
    verified[outcome]++;
    if (outcome === "unverifiable") {
      // Name the booking, in the response and on the row, so an operator knows which one to look at.
      unverifiableIds.push(claimed.id);
      console.warn(`Booking ${claimed.id}: its event is missing from the connected Google account, which is not the account it was made on`);
      await admin.from("bookings").update({ sync_error: SPOT_CHECK_UNVERIFIABLE }).eq("id", claimed.id).eq("status", "confirmed");
    }
  }

  return json({ claimed: (due ?? []).length, ...counts, verified, unverifiableIds });
}));
