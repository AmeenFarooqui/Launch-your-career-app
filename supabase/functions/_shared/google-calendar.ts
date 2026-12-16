import { accountIdFromIdToken, isBoundTo } from "./identity.ts";

// The env overrides exist only so the local end-to-end tests can point at a fake Google server.
// Never set them in a deployed project.
const GOOGLE_TOKEN_URL = Deno.env.get("GOOGLE_TOKEN_URL") ?? "https://oauth2.googleapis.com/token";
const CALENDAR_API = Deno.env.get("GOOGLE_CALENDAR_API") ?? "https://www.googleapis.com/calendar/v3";

// Every request to Google gives up after 15 seconds so a stuck call cannot hold a sync lease for long.
// A timeout only stops US waiting: Google may still apply a write it already received, which is why
// event updates also carry the event's etag (If-Match) and a stale write is rejected by Google itself.
const GOOGLE_TIMEOUT_MS = Number(Deno.env.get("GOOGLE_TIMEOUT_MS") ?? 15_000); // the env override is for tests only
const gfetch: typeof fetch = (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS) });

export class GoogleApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "GoogleApiError";
    this.status = status;
  }
}

export class GoogleTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GoogleTokenError";
  }
}

// An access token together with the Google account it acts as (null when Google did not say).
export interface GoogleAccess {
  accessToken: string;
  accountId: string | null;
  // The permissions Google says this token holds (space separated), when it said.
  scope?: string;
}

export async function getAccessToken(
  refreshToken: string,
  fetchImpl: typeof fetch = gfetch
): Promise<string> {
  return (await getGoogleAccess(refreshToken, fetchImpl)).accessToken;
}

// Use this wherever a Google answer feeds a decision about WHICH calendar a booking lives on: the
// account comes from the same token response as the access token, so it cannot drift from it.
export async function getGoogleAccess(
  refreshToken: string,
  fetchImpl: typeof fetch = gfetch
): Promise<GoogleAccess> {
  const clientId = Deno.env.get("GOOGLE_CLIENT_ID") ?? "";
  const response = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: Deno.env.get("GOOGLE_CLIENT_SECRET") ?? "",
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const data = await response.json();
  if (!response.ok) {
    if (data.error === "invalid_grant") {
      throw new GoogleTokenError("invalid_grant");
    }
    throw new Error(`Google token refresh failed: ${data.error}`);
  }
  return { accessToken: data.access_token, accountId: accountIdFromIdToken(data.id_token, clientId), scope: data.scope };
}

export async function freeBusyQuery(
  accessToken: string,
  calendarId: string,
  timeMin: string,
  timeMax: string,
  fetchImpl: typeof fetch = gfetch
): Promise<Array<{ start: string; end: string }>> {
  const response = await fetchImpl(`${CALENDAR_API}/freeBusy`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ timeMin, timeMax, items: [{ id: calendarId }] }),
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(`freeBusy query failed: ${JSON.stringify(data)}`);
  }
  // Google should key `calendars` by the requested calendarId; fall back to the
  // first entry in case it is keyed differently.
  const cal = data.calendars?.[calendarId] ?? Object.values(data.calendars ?? {})[0];
  // Google answers 200 with a per-calendar `errors` list when it could not read the calendar.
  // Treating that as "no busy blocks" would offer a busy day as free.
  if (!cal || cal.errors?.length || !Array.isArray(cal.busy)) {
    throw new Error(`freeBusy returned no usable calendar: ${JSON.stringify(cal ?? data)}`);
  }
  return cal.busy;
}

export async function createCalendarEvent(
  accessToken: string,
  calendarId: string,
  event: Record<string, unknown>,
  fetchImpl: typeof fetch = gfetch
) {
  const response = await fetchImpl(
    `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events?conferenceDataVersion=1&sendUpdates=all`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(event),
    }
  );
  const data = await response.json();
  if (!response.ok) {
    throw new GoogleApiError(`Calendar event creation failed: ${JSON.stringify(data)}`, response.status);
  }
  return data;
}

export async function getCalendarEvent(
  accessToken: string,
  calendarId: string,
  eventId: string,
  fetchImpl: typeof fetch = gfetch
) {
  const response = await fetchImpl(
    `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${eventId}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (response.status === 404 || response.status === 410) return null; // no such event (or deleted for good)
  const data = await response.json();
  if (!response.ok) {
    throw new Error(`Calendar event read failed: ${JSON.stringify(data)}`);
  }
  return data;
}

export async function patchCalendarEvent(
  accessToken: string,
  calendarId: string,
  eventId: string,
  patch: Record<string, unknown>,
  fetchImpl: typeof fetch = gfetch,
  // The event's current etag. Google rejects the update with 412 if the event changed since, so a
  // delayed older write can never overwrite a newer one.
  ifMatch?: string
) {
  const response = await fetchImpl(
    `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${eventId}?sendUpdates=all`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        ...(ifMatch ? { "If-Match": ifMatch } : {}),
      },
      body: JSON.stringify(patch),
    }
  );
  const data = await response.json();
  if (!response.ok) {
    throw new GoogleApiError(`Calendar event update failed: ${JSON.stringify(data)}`, response.status);
  }
  return data;
}
// Returns false when Google answered 404: no such event on THIS calendar, which is also Google's answer
// for an event on another account's calendar. 410 means it was here and is already deleted: true.
export async function deleteCalendarEvent(
  accessToken: string,
  calendarId: string,
  eventId: string,
  fetchImpl: typeof fetch = gfetch
): Promise<boolean> {
  const response = await fetchImpl(
    `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${eventId}?sendUpdates=all`,
    { method: "DELETE", headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!response.ok && response.status !== 410 && response.status !== 404) {
    const data = await response.json().catch(() => ({}));
    throw new Error(`Calendar event deletion failed: ${JSON.stringify(data)}`);
  }
  return response.status !== 404;
}

export const UNVERIFIED_DELETION =
  "The event was not found on the connected Google account, and that is not the account this booking was made on, so its deletion could not be verified. Needs a person to look (was a different Google account connected?).";

// Deletes a booking's invite and throws unless the deletion is proven: Google deleted it, or reported it
// already deleted, or it is missing from the very account the booking was made on.
export async function deleteBookingEvent(
  google: GoogleAccess,
  booking: { google_event_id: string; calendar_id?: string | null },
  fetchImpl: typeof fetch = gfetch
): Promise<void> {
  const found = await deleteCalendarEvent(google.accessToken, "primary", booking.google_event_id, fetchImpl);
  if (!found && !isBoundTo(booking, google.accountId)) throw new Error(UNVERIFIED_DELETION);
}
