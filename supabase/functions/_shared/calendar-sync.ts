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

// Brings Google Calendar in line with the booking's CURRENT row. Throws if anything is not done yet,
// so the caller leaves the booking pending and it is retried. Returns the Meet link to store, if new.
export async function reconcileBooking(booking: SyncableBooking, api: SyncApi): Promise<{ meet_link?: string }> {
  if (booking.status === "cancelled") {
    await api.deleteEvent(booking.google_event_id);
    return {};
  }

  let event = await api.getEvent(booking.google_event_id);
  let recreated = false;
  if (!event) {
    // The booking was reserved but the request that should have created the event died.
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

export type SyncOutcome = "synced" | "skipped" | "requeued" | "failed";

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
  },
): Promise<SyncOutcome> {
  const lease = await deps.acquireLease();
  if (!lease) return "skipped";
  try {
    const current = await deps.fetchCurrent();
    if (!current || current.sync_status !== "pending") {
      await deps.releaseLease(lease);
      return "skipped";
    }
    const result = await deps.reconcile(current, lease);
    const acknowledged = await deps.acknowledge(current, result.meet_link ?? null, lease);
    return acknowledged ? "synced" : "requeued";
  } catch (err) {
    await deps.recordError(String(err).slice(0, 500), lease);
    return "failed";
  }
}