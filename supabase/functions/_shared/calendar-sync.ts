export interface SyncApi {
  getEvent(eventId: string): Promise<Record<string, any>>;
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
}

const sameInstant = (a?: string, b?: string) => !!a && !!b && new Date(a).getTime() === new Date(b).getTime();

// Brings Google Calendar in line with the booking's CURRENT row. Throws if anything is not done yet,
// so the caller leaves the booking pending and it is retried. Returns the Meet link to store, if new.
export async function reconcileBooking(booking: SyncableBooking, api: SyncApi): Promise<{ meet_link?: string }> {
  if (booking.status === "cancelled") {
    await api.deleteEvent(booking.google_event_id);
    return {};
  }

  let event = await api.getEvent(booking.google_event_id);
  // Only patch when the times differ: a patch makes Google email every attendee.
  if (!sameInstant(event.start?.dateTime, booking.start_time) || !sameInstant(event.end?.dateTime, booking.end_time)) {
    event = await api.patchEvent(booking.google_event_id, {
      start: { dateTime: booking.start_time },
      end: { dateTime: booking.end_time },
    });
  }

  if (!booking.meet_link) {
    const link = event.hangoutLink ?? event.conferenceData?.entryPoints?.[0]?.uri;
    if (!link) throw new Error("Meet link is not ready yet");
    return { meet_link: link };
  }
  return {};
}
