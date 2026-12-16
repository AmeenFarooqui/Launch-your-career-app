// A tiny fake of the parts of Google the Edge Functions call: OAuth token refresh, freeBusy,
// and Calendar event create / get / patch / delete. Used only by the local end-to-end tests.
//   GET  /__state            -> everything recorded so far
//   POST /__reset            -> clear events, busy blocks and failure switches
//   POST /__busy             -> body {busy:[{start,end}]} what freeBusy reports
//   POST /__manualDelete     -> body {id}: the counselor deletes the event by hand
//   POST /__purge            -> body {id}: Google forgets the event entirely (404)
//   POST /__fail             -> body {get: true} makes event reads fail, plus: {create|patch|delete|freebusy|conference: true|false, delayNextPatchMs: number, delayNextCreateMs: number, corruptPatchMs: number, conflictNextCreate: bool}
import http from "node:http";

export function startFakeGoogle(port = 54399) {
  let events, busy, fail, counter;
  const reset = () => {
    events = new Map();
    busy = [];
    fail = {};
    counter = 0;
  };
  reset();

  const send = (res, status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const readBody = (req) =>
    new Promise((resolve) => {
      let s = "";
      req.on("data", (d) => (s += d));
      req.on("end", () => resolve(s));
    });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const raw = await readBody(req);
    const ctype = req.headers["content-type"] ?? "";
    const body = !raw ? {} : ctype.includes("json") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    const path = url.pathname;

    if (path === "/__state") return send(res, 200, { events: [...events.values()], busy, fail });
    if (path === "/__reset") return reset(), send(res, 200, {});
    if (path === "/__busy") return (busy = body.busy), send(res, 200, {});
    // The counselor deletes the event from their calendar by hand (still readable, status "cancelled").
    if (path === "/__manualDelete") {
      const ev = events.get(body.id);
      if (ev) ev.deleted = true;
      return send(res, 200, {});
    }
    // Google has purged the event completely (reads give 404).
    if (path === "/__purge") return events.delete(body.id), send(res, 200, {});
    if (path === "/__fail") return Object.assign(fail, body), send(res, 200, {});

    // Two Google accounts, like reality: refresh token "other" belongs to account "someone-else", every
    // other good token to "cal-e2e". The id_token names the account (aud = the e2e client id), and
    // "no-openid" is a token granted without the openid scope, so Google names no account.
    // "other-then-outage" is account "someone-else", and Google goes down right after granting it.
    if (path === "/token") {
      if (fail.outage) return send(res, 503, { error: "backendError" });
      if (body.refresh_token === "dead") return send(res, 400, { error: "invalid_grant" });
      if (body.refresh_token === "other-then-outage") fail.outage = fail.get = true;
      const sub = body.refresh_token.startsWith("other") ? "someone-else" : "cal-e2e";
      const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
      const id_token = `${b64({ alg: "none" })}.${b64({ iss: "https://accounts.google.com", aud: body.client_id, sub })}.x`;
      return send(res, 200, { access_token: `stub-access:${sub}`, expires_in: 3600, ...(body.refresh_token === "no-openid" ? {} : { id_token }), scope: `openid ${body.refresh_token === "no-calendar" ? "" : "https://www.googleapis.com/auth/calendar.events"} ${body.refresh_token === "no-freebusy" ? "" : "https://www.googleapis.com/auth/calendar.freebusy"}`.replace(/ +/g, " ") });
    }
    // Which account a request acts as. Each account sees only the events on its own calendar.
    const account = (req.headers.authorization ?? "").split(":")[1] ?? "cal-e2e";
    if (path === "/calendar/v3/freeBusy") {
      if (fail.freebusy) return send(res, 200, { calendars: { primary: { errors: [{ reason: "notFound" }], busy: [] } } });
      const own = [...events.values()].filter((e) => !e.deleted && e.owner === account).map((e) => ({ start: e.start.dateTime, end: e.end.dateTime }));
      return send(res, 200, { calendars: { primary: { busy: [...busy, ...own] } } });
    }

    const m = path.match(/^\/calendar\/v3\/calendars\/primary\/events(?:\/([^/]+))?$/);
    if (m) {
      const id = m[1];
      if (req.method === "GET" && fail.get) return send(res, 500, { error: "boom" }); // reading events is down
      if (req.method === "POST") {
        if (fail.create) return send(res, 500, { error: "boom" });
        // Simulates a slow create: the event is only made after this many milliseconds.
        if (fail.delayNextCreateMs) {
          const ms = fail.delayNextCreateMs;
          fail.delayNextCreateMs = 0;
          await new Promise((r) => setTimeout(r, ms));
        }
        // Simulates the sync worker having created this very event an instant earlier.
        if (fail.conflictNextCreate && body.id) {
          fail.conflictNextCreate = false;
          events.set(body.id, { ...body, owner: account, etag: '"1"', query: {}, hangoutLink: `https://meet.example/${body.id}` });
          return send(res, 409, { error: "identifier already exists" });
        }
        // Like Google: a caller-chosen id is kept, and reusing one is a 409.
        if (body.id && events.has(body.id)) return send(res, 409, { error: "identifier already exists" });
        const ev = { ...body, owner: account, id: body.id ?? `evt-${++counter}`, etag: '"1"', query: Object.fromEntries(url.searchParams) };
        if (!fail.conference) ev.hangoutLink = `https://meet.example/${ev.id}`;
        events.set(ev.id, ev);
        return send(res, 200, ev);
      }
      const ev = events.get(id);
      // Like Google: an event on another account's calendar is simply "not found" from this one.
      if (!ev || ev.owner !== account) return send(res, 404, { error: "not found" });
      // Google finishes creating the Meet link some time after the event exists.
      if (!ev.hangoutLink && !fail.conference && req.method !== "DELETE") ev.hangoutLink = `https://meet.example/${ev.id}`;
      // Like Google: a deleted event can still be read, with status "cancelled".
      if (req.method === "GET") return send(res, 200, ev.deleted ? { ...ev, status: "cancelled" } : ev);
      if (req.method === "PATCH") {
        if (fail.patch) return send(res, 500, { error: "boom" });
        // Simulates a slow request: the NEXT patch only lands after this many milliseconds.
        if (fail.delayNextPatchMs) {
          const ms = fail.delayNextPatchMs;
          fail.delayNextPatchMs = 0;
          await new Promise((r) => setTimeout(r, ms));
        }
        // Optimistic concurrency like Google: a stale If-Match (the event changed since it was read) is a 412.
        const ifMatch = req.headers["if-match"];
        if (ifMatch && ifMatch !== ev.etag) {
          ev.rejected = (ev.rejected ?? 0) + 1;
          return send(res, 412, { error: "precondition failed" });
        }
        Object.assign(ev, body);
        // Test switch: Google "applies" the move to the WRONG time, so a verifier that only trusts 200s would miss it.
        if (fail.corruptPatchMs && ev.start?.dateTime) {
          const shift = (d) => new Date(new Date(d).getTime() + fail.corruptPatchMs).toISOString();
          ev.start = { dateTime: shift(ev.start.dateTime) };
          ev.end = { dateTime: shift(ev.end.dateTime) };
        }
        ev.etag = `"${Number(ev.etag.slice(1, -1)) + 1}"`;
        ev.patched = (ev.patched ?? 0) + 1;
        return send(res, 200, ev);
      }
      if (req.method === "DELETE") {
        if (fail.delete) return send(res, 500, { error: "boom" });
        ev.deleted = true;
        res.writeHead(204);
        return res.end();
      }
    }
    send(res, 404, { error: `unhandled ${req.method} ${path}` });
  });

  return new Promise((resolve) =>
    server.listen(port, "0.0.0.0", () =>
      resolve({
        close: () => server.close(),
        state: () => ({ events: [...events.values()], busy, fail }),
      }),
    ),
  );
}

// Run directly: `node supabase/tests/e2e/fake-google.mjs`
if (import.meta.url === `file:///${process.argv[1].replaceAll("\\", "/")}`) {
  await startFakeGoogle();
  console.log("fake Google listening on :54399");
}
