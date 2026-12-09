export interface SyncApi {
  // null means Google has no such event; any other failure must throw.
  getEvent(eventId: string): Promise<Record<string, any> | null>;
  createEvent(booking: SyncableBooking): Promise<Record<string, any>>;
  patchEvent(eventId: string, patch: Record<string, unknown>): Promise<Record<string, any>>;
  deleteEvent(eventId: string): Promise<void>;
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
    event = await api.createEvent(booking);
    recreated = true;
  } else if (
    // Only patch when the times differ: a patch makes Google email every attendee.
    !sameInstant(event.start?.dateTime, booking.start_time) ||
    !sameInstant(event.end?.dateTime, booking.end_time)
  ) {
    event = await api.patchEvent(booking.google_event_id, {
      start: { dateTime: booking.start_time },
      end: { dateTime: booking.end_time },
    });
  }

  // A recreated event has a NEW Meet link; the stored one (if any) belonged to the deleted event.
  if (recreated || !booking.meet_link) {
    const link = event.hangoutLink ?? event.conferenceData?.entryPoints?.[0]?.uri;
    if (!link) throw new Error("Meet link is not ready yet");
    return { meet_link: link };
  }
  return {};
}
