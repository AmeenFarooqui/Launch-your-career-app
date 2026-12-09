import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { getAccessToken, GoogleTokenError, freeBusyQuery, createCalendarEvent, getCalendarEvent, deleteCalendarEvent, patchCalendarEvent, GoogleApiError } from "./google-calendar.ts";

function fakeFetch(status: number, body: unknown) {
  return async () => new Response(JSON.stringify(body), { status });
}

Deno.test("getAccessToken - returns the access token on success", async () => {
  const token = await getAccessToken("refresh-abc", fakeFetch(200, { access_token: "new-token" }));
  assertEquals(token, "new-token");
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
  await deleteCalendarEvent("tok", "primary", "evt", fakeFetch(404, { error: "not found" }));
  await deleteCalendarEvent("tok", "primary", "evt", fakeFetch(410, { error: "gone" }));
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