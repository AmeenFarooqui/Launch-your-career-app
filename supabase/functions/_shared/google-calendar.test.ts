import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { getAccessToken, getGoogleAccess, deleteBookingEvent, GoogleTokenError, freeBusyQuery, createCalendarEvent, getCalendarEvent, deleteCalendarEvent, patchCalendarEvent, GoogleApiError } from "./google-calendar.ts";

function fakeFetch(status: number, body: unknown) {
  return async () => new Response(JSON.stringify(body), { status });
}

Deno.test("getAccessToken - returns the access token on success", async () => {
  const token = await getAccessToken("refresh-abc", fakeFetch(200, { access_token: "new-token" }));
  assertEquals(token, "new-token");
});

Deno.test("getGoogleAccess - the account comes from the id_token in the SAME token response", async () => {
  Deno.env.set("GOOGLE_CLIENT_ID", "client-1");
  const b64 = (o: unknown) => btoa(JSON.stringify(o));
  const idToken = `${b64({})}.${b64({ iss: "https://accounts.google.com", aud: "client-1", sub: "acct-9" })}.sig`;
  assertEquals(await getGoogleAccess("r", fakeFetch(200, { access_token: "t", id_token: idToken, scope: "openid x" })), { accessToken: "t", accountId: "acct-9", scope: "openid x" });
  assertEquals(await getGoogleAccess("r", fakeFetch(200, { access_token: "t" })), { accessToken: "t", accountId: null, scope: undefined }, "no openid scope: unknown");
});

Deno.test("deleteBookingEvent - a 404 is only a deletion on the account the booking was made on", async () => {
  const booking = { google_event_id: "evt", calendar_id: "acct-a" };
  await deleteBookingEvent({ accessToken: "t", accountId: "acct-a" }, booking, fakeFetch(404, {}));
  await assertRejects(() => deleteBookingEvent({ accessToken: "t", accountId: "acct-b" }, booking, fakeFetch(404, {})), Error, "could not be verified");
  await assertRejects(() => deleteBookingEvent({ accessToken: "t", accountId: null }, booking, fakeFetch(404, {})), Error, "could not be verified");
  // Google deleted it, or says it was already deleted HERE: proof on any account
  await deleteBookingEvent({ accessToken: "t", accountId: "acct-b" }, booking, async () => new Response(null, { status: 204 }));
  await deleteBookingEvent({ accessToken: "t", accountId: "acct-b" }, booking, fakeFetch(410, {}));
});

Deno.test("getAccessToken - throws GoogleTokenError on invalid_grant", async () => {
  await assertRejects(
    () => getAccessToken("dead-refresh", fakeFetch(400, { error: "invalid_grant" })),
    GoogleTokenError
  );
});

Deno.test("freeBusyQuery - returns the busy blocks for the requested calendar", async () => {
  const calendarId = "primary";
  const busy = await freeBusyQuery(
    "token",
    calendarId,
    "2026-09-02T00:00:00Z",
    "2026-09-03T00:00:00Z",
    fakeFetch(200, {
      calendars: {
        [calendarId]: { busy: [{ start: "2026-09-02T15:00:00Z", end: "2026-09-02T15:30:00Z" }] },
      },
    })
  );
  assertEquals(busy, [{ start: "2026-09-02T15:00:00Z", end: "2026-09-02T15:30:00Z" }]);
});

Deno.test("freeBusyQuery - throws when Google reports a per-calendar error with HTTP 200", async () => {
  await assertRejects(() =>
    freeBusyQuery(
      "tok", "primary", "2026-09-02T00:00:00Z", "2026-09-03T00:00:00Z",
      fakeFetch(200, { calendars: { primary: { errors: [{ domain: "global", reason: "notFound" }], busy: [] } } }),
    )
  );
});

Deno.test("freeBusyQuery - throws when the calendar entry is missing", async () => {
  await assertRejects(() =>
    freeBusyQuery("tok", "primary", "2026-09-02T00:00:00Z", "2026-09-03T00:00:00Z", fakeFetch(200, { calendars: {} }))
  );
});

Deno.test("freeBusyQuery - falls back to the first calendar entry when Google keys the response differently", async () => {
  const busy = await freeBusyQuery(
    "token",
    "primary",
    "2026-09-02T00:00:00Z",
    "2026-09-03T00:00:00Z",
    fakeFetch(200, {
      calendars: {
        "counselor@example.com": { busy: [{ start: "2026-09-02T16:00:00Z", end: "2026-09-02T16:30:00Z" }] },
      },
    })
  );
  assertEquals(busy, [{ start: "2026-09-02T16:00:00Z", end: "2026-09-02T16:30:00Z" }]);
});

Deno.test("createCalendarEvent - returns the created event including its Meet link", async () => {
  const event = await createCalendarEvent(
    "token",
    "primary",
    { summary: "Session" },
    fakeFetch(200, { id: "evt1", hangoutLink: "https://meet.google.com/abc-defg-hij" })
  );
  assertEquals(event.hangoutLink, "https://meet.google.com/abc-defg-hij");
});

Deno.test("createCalendarEvent - throws when Google rejects the request", async () => {
  await assertRejects(() =>
    createCalendarEvent("token", "primary", {}, fakeFetch(400, { error: "invalid request" }))
  );
});

Deno.test("getCalendarEvent - returns null for a missing event but throws on other failures", async () => {
  assertEquals(await getCalendarEvent("tok", "primary", "evt", fakeFetch(404, { error: "not found" })), null);
  assertEquals(await getCalendarEvent("tok", "primary", "evt", fakeFetch(410, { error: "gone" })), null); // deleted for good
  assertEquals((await getCalendarEvent("tok", "primary", "evt", fakeFetch(200, { id: "evt" }))).id, "evt");
  await assertRejects(() => getCalendarEvent("tok", "primary", "evt", fakeFetch(500, { error: "boom" })));
});

Deno.test("deleteCalendarEvent - an event that is already gone counts as deleted", async () => {
  assertEquals(await deleteCalendarEvent("tok", "primary", "evt", fakeFetch(404, { error: "not found" })), false, "404: not on this calendar");
  assertEquals(await deleteCalendarEvent("tok", "primary", "evt", fakeFetch(410, { error: "gone" })), true, "410: already deleted here");
  await assertRejects(() => deleteCalendarEvent("tok", "primary", "evt", fakeFetch(500, { error: "boom" })));
});
Deno.test("createCalendarEvent - a rejected event carries its HTTP status (409 = id already exists)", async () => {
  const err = await createCalendarEvent("tok", "primary", { id: "abc" }, fakeFetch(409, { error: "identifier already exists" })).catch((e) => e);
  assertEquals(err instanceof GoogleApiError && err.status, 409);
});
Deno.test("patchCalendarEvent - sends If-Match when given an etag, and a 412 is a GoogleApiError", async () => {
  let ifMatch: string | null = null;
  const capturing = ((_url: string, init: RequestInit) => {
    ifMatch = new Headers(init.headers).get("If-Match");
    return Promise.resolve(new Response(JSON.stringify({ error: "precondition failed" }), { status: 412 }));
  }) as unknown as typeof fetch;
  const err = await patchCalendarEvent("tok", "primary", "evt", { summary: "x" }, capturing, '"v1"').catch((e) => e);
  assertEquals(ifMatch, '"v1"');
  assertEquals(err instanceof GoogleApiError && err.status, 412);
});