export interface SyncApi {
  // null means Google has no such event; any other failure must throw.
  getEvent(eventId: string): Promise<Record<string, any> | null>;
  createEvent(booking: SyncableBooking): Promise<Record<string, any>>;
  patchEvent(eventId: string, patch: Record<string, unknown>, etag?: string): Promise<Record<string, any>>;
  deleteEvent(eventId: string): Promise<void>;
  // Forget the stored Meet link (it belonged to an event that no longer exists). Must throw if the
  // link could not be cleared, so nothing proceeds on the assumption that it was.
  discardMeetLink(booking: SyncableBooking): Promise<void>;
}

export interface SyncableBooking {
  id: string;
  status: string;
  start_time: string;
  end_time: string;
  meet_link: string | null;
  google_event_id: string;
  student_id?: string | null;
  // Set once the invite is confirmed to exist. Tells "never created" (a request died: create it) from
  // "created, now missing" (do NOT recreate: the counselor may have deleted it on purpose).
  invite_created_at?: string | null;
}

const sameInstant = (a?: string, b?: string) => !!a && !!b && new Date(a).getTime() === new Date(b).getTime();

// The one definition of the session invite, used when a booking is created and when the worker
// has to create a missing event. Google accepts a caller-chosen event id (lowercase hex is valid),
// which is what lets us reserve the booking first and still know exactly which event is ours.
export function buildSessionEvent(p: {
  eventId: string;
  start: string;
  end: string;
  studentEmail: string;
  guardianEmail: string;
  requestId: string;
}): Record<string, unknown> {
  return {
    id: p.eventId,
    summary: "Career counseling session",
    start: { dateTime: p.start },
    end: { dateTime: p.end },
    attendees: [{ email: p.studentEmail }, { email: p.guardianEmail, optional: true }],
    guestsCanInviteOthers: false,
    conferenceData: { createRequest: { requestId: p.requestId } },
  };
}

// The counselor deleted this event from their own calendar. Never undo that: the booking must be
// cancelled, not retried (a retry could patch the deleted event back to life).
export class EventDeletedError extends Error {
  // true: Google itself returned the event with status "cancelled" (proof).
  // false: the event is merely MISSING, which is also what Google answers when we cannot see the
  // calendar (for example a different Google account was connected), so it only counts as a deletion
  // when the booking is bound to the calendar we are reading.
  confirmedByGoogle: boolean;
  constructor(confirmedByGoogle = true) {
    super("The counselor deleted this event from their calendar");
    this.name = "EventDeletedError";
    this.confirmedByGoogle = confirmedByGoogle;
  }
}

// Google keeps a deleted event readable with status "cancelled"; an event it has purged is missing.
export function isEventGone(event: Record<string, any> | null): boolean {
  return event === null || event.status === "cancelled";
}

export function calendarCancellationPush(): { title: string; body: string } {
  return {
    title: "Session cancelled",
    body: "Your upcoming counseling session was cancelled because your counselor removed it from their calendar. Open the app to book another time.",
  };
}

// Brings Google Calendar in line with the booking's CURRENT row. Throws if anything is not done yet,
// so the caller leaves the booking pending and it is retried. Returns the Meet link to store, if new.
export async function reconcileBooking(booking: SyncableBooking, api: SyncApi): Promise<{ meet_link?: string }> {
  if (booking.status === "cancelled") {
    await api.deleteEvent(booking.google_event_id);
    return {};
  }

  let event = await api.getEvent(booking.google_event_id);
  if (event && event.status === "cancelled") throw new EventDeletedError(); // never patch it back to life
  let recreated = false;
  if (!event && booking.invite_created_at) {
    // The invite WAS created and is now missing: never recreate it behind the counselor's back.
    throw new EventDeletedError(false);
  }
  if (!event) {
    // The invite was never confirmed: the request that should have created it died. Create it.
    // The stored link (if any) belonged to the deleted event. Drop it BEFORE recreating: if the clear
    // fails we stop with nothing changed, and if the new event has no link yet the retry sees no stored
    // link and keeps waiting instead of mistaking the old link for current.
    if (booking.meet_link) await api.discardMeetLink(booking);
    event = await api.createEvent(booking);
    recreated = true;
  } else if (
    // Only patch when the times differ: a patch makes Google email every attendee.
    !sameInstant(event.start?.dateTime, booking.start_time) ||
    !sameInstant(event.end?.dateTime, booking.end_time)
  ) {
    event = await api.patchEvent(
      booking.google_event_id,
      { start: { dateTime: booking.start_time }, end: { dateTime: booking.end_time } },
      event.etag, // conditional update: Google refuses it if the event changed since we read it
    );
  }

  // The event is the source of truth for the video link, so compare on EVERY run: a recreated event
  // has a new link, and it may only appear on a later retry.
  const link = event.hangoutLink ?? event.conferenceData?.entryPoints?.[0]?.uri;
  if (!link) {
    if (!booking.meet_link || recreated) throw new Error("Meet link is not ready yet");
    return {};
  }
  return link === booking.meet_link ? {} : { meet_link: link };
}

export type SyncOutcome = "synced" | "skipped" | "requeued" | "failed" | "calendar-cancelled";

// The worker's routine for ONE claimed booking. It takes the write lease first, then re-reads the
// booking: between claiming and leasing, an immediate request may have cancelled it, deleted the
// event and marked it synced, and acting on the stale claimed copy could recreate a cancelled invite.
export async function syncOne(
  claimed: { id: string },
  deps: {
    acquireLease(): Promise<string | null>;
    fetchCurrent(): Promise<(SyncableBooking & { sync_status: string }) | null>;
    reconcile(booking: SyncableBooking, lease: string): Promise<{ meet_link?: string }>;
    acknowledge(booking: SyncableBooking, meetLink: string | null, lease: string): Promise<boolean>;
    releaseLease(lease: string): Promise<void>;
    recordError(message: string, lease: string): Promise<void>;
    // Called when the counselor deleted the event: cancel the booking (it must NOT be retried).
    cancelDeleted?(booking: SyncableBooking, lease: string): Promise<boolean>;
    // Is the booking bound to the calendar we are reading? Needed before a MISSING event counts as deleted.
    calendarBound?(booking: SyncableBooking): Promise<boolean>;
  },
): Promise<SyncOutcome> {
  const lease = await deps.acquireLease();
  if (!lease) return "skipped";
  let current: (SyncableBooking & { sync_status: string }) | null = null;
  try {
    current = await deps.fetchCurrent();
    if (!current || current.sync_status !== "pending") {
      await deps.releaseLease(lease);
      return "skipped";
    }
    const result = await deps.reconcile(current, lease);
    const acknowledged = await deps.acknowledge(current, result.meet_link ?? null, lease);
    return acknowledged ? "synced" : "requeued";
  } catch (err) {
    if (err instanceof EventDeletedError && deps.cancelDeleted && current) {
      if (!err.confirmedByGoogle && !(await deps.calendarBound?.(current))) {
        // Missing, but we cannot show it is the same calendar: not proof of a deletion. Leave the booking.
        await deps.recordError("The event is missing, but it could not be verified that this is the calendar the booking was made on (was a different Google account connected?). Needs a person to look.", lease);
        return "failed";
      }
      if (await deps.cancelDeleted(current, lease)) return "calendar-cancelled";
      await deps.releaseLease(lease);
      return "skipped"; // the booking changed meanwhile; the next run decides again
    }
    await deps.recordError(String(err).slice(0, 500), lease);
    return "failed";
  }
}

export type VerifyOutcome = "ok" | "cancelled" | "skipped" | "failed" | "unverifiable";

// Spot-checks ONE confirmed, in-sync booking: does its Google event still exist? Only a clear answer
// from Google (event missing, or status cancelled) cancels the booking. Any error, such as an outage,
// an expired token or a timeout, leaves it exactly as it is: an outage is not a deletion.
export async function verifyOne(
  claimed: { id: string },
  deps: {
    acquireLease(): Promise<string | null>;
    fetchCurrent(): Promise<(SyncableBooking & { sync_status: string }) | null>;
    getEvent(booking: SyncableBooking): Promise<Record<string, any> | null>;
    cancelDeleted(booking: SyncableBooking, lease: string): Promise<boolean>;
    calendarBound(booking: SyncableBooking): Promise<boolean>;
    releaseLease(lease: string): Promise<void>;
  },
): Promise<VerifyOutcome> {
  const lease = await deps.acquireLease();
  if (!lease) return "skipped";
  try {
    const current = await deps.fetchCurrent();
    if (!current || current.status !== "confirmed" || current.sync_status !== "synced") {
      await deps.releaseLease(lease);
      return "skipped";
    }
    const event = await deps.getEvent(current);
    if (!isEventGone(event)) {
      await deps.releaseLease(lease);
      return "ok";
    }
    // A MISSING event proves nothing unless this is still the calendar the booking was made on;
    // only Google returning the event as "cancelled" is proof on its own.
    if (event === null && !(await deps.calendarBound(current))) {
      await deps.releaseLease(lease);
      return "unverifiable";
    }
    if (await deps.cancelDeleted(current, lease)) return "cancelled"; // also releases the lease
    await deps.releaseLease(lease);
    return "skipped";
  } catch {
    await deps.releaseLease(lease);
    return "failed";
  }
}