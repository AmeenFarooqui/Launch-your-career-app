import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  buildSessionEvent,
  calendarCancellationPush,
  EventDeletedError,
  reconcileBooking,
  syncOne,
  verifyOne,
  type SyncApi,
} from "./calendar-sync.ts";

const booking = {
  id: "b1",
  status: "confirmed",
  start_time: "2026-12-20T15:00:00+00:00",
  end_time: "2026-12-20T15:30:00+00:00",
  meet_link: "https://meet.example/x" as string | null,
  google_event_id: "evt1",
};

// `event` null = Google has no such event; `readError` makes reading fail outright.
function fakeApi(event: Record<string, unknown> | null, readError = false) {
  const calls: string[] = [];
  const api: SyncApi = {
    getEvent: () => {
      calls.push("get");
      return readError ? Promise.reject(new Error("Google unreachable")) : Promise.resolve(event);
    },
    discardMeetLink: () => {
      calls.push("discard");
      return Promise.resolve();
    },
    createEvent: () => {
      calls.push("create");
      return Promise.resolve({
        start: { dateTime: booking.start_time },
        end: { dateTime: booking.end_time },
        hangoutLink: "https://meet.example/created",
      });
    },
    patchEvent: (_id, patch) => {
      calls.push("patch");
      return Promise.resolve({ ...event, ...patch });
    },
    deleteEvent: () => {
      calls.push("delete");
      return Promise.resolve();
    },
  };
  return { api, calls };
}

Deno.test("reconcileBooking - a cancelled booking deletes the calendar event", async () => {
  const { api, calls } = fakeApi({});
  await reconcileBooking({ ...booking, status: "cancelled" }, api);
  assertEquals(calls, ["delete"]);
});

Deno.test("reconcileBooking - an event already at the right time is not patched (no needless emails)", async () => {
  const { api, calls } = fakeApi({
    start: { dateTime: "2026-12-20T09:00:00-06:00" }, // same instant as 15:00Z
    end: { dateTime: "2026-12-20T09:30:00-06:00" },
  });
  const result = await reconcileBooking(booking, api);
  assertEquals(calls, ["get"]);
  assertEquals(result, {});
});

Deno.test("reconcileBooking - an event at the old time is patched to the booking's current time", async () => {
  const { api, calls } = fakeApi({
    start: { dateTime: "2026-12-19T15:00:00Z" },
    end: { dateTime: "2026-12-19T15:30:00Z" },
  });
  await reconcileBooking(booking, api);
  assertEquals(calls, ["get", "patch"]);
});

Deno.test("reconcileBooking - fills in a missing Meet link once Google has made it", async () => {
  const { api } = fakeApi({
    start: { dateTime: booking.start_time },
    end: { dateTime: booking.end_time },
    hangoutLink: "https://meet.example/ready",
  });
  assertEquals(await reconcileBooking({ ...booking, meet_link: null }, api), { meet_link: "https://meet.example/ready" });
});

Deno.test("reconcileBooking - throws (so it is retried) while the Meet link is still pending", async () => {
  const { api } = fakeApi({ start: { dateTime: booking.start_time }, end: { dateTime: booking.end_time } });
  await assertRejects(() => reconcileBooking({ ...booking, meet_link: null }, api));
});

Deno.test("reconcileBooking - a missing event is created (the request that should have made it died)", async () => {
  const { api, calls } = fakeApi(null);
  const result = await reconcileBooking({ ...booking, meet_link: null }, api);
  assertEquals(calls, ["get", "create"]); // no stored link, so nothing to discard
  assertEquals(result, { meet_link: "https://meet.example/created" });
});

Deno.test("reconcileBooking - a RECREATED event replaces the old Meet link (it belonged to the deleted event)", async () => {
  const { api } = fakeApi(null);
  assertEquals(await reconcileBooking({ ...booking, meet_link: "https://meet.example/old" }, api), { meet_link: "https://meet.example/created" });
});

Deno.test("reconcileBooking - an unreadable event is an error, never mistaken for a missing one", async () => {
  const { api, calls } = fakeApi(null, true);
  await assertRejects(() => reconcileBooking(booking, api));
  assertEquals(calls, ["get"]); // did not try to create a duplicate
});

Deno.test("buildSessionEvent - one definition of the invite, with a fixed event id", () => {
  const ev = buildSessionEvent({
    eventId: "abc123",
    start: "2026-12-20T15:00:00Z",
    end: "2026-12-20T15:30:00Z",
    studentEmail: "s@example.com",
    guardianEmail: "g@example.com",
    requestId: "req-1",
  });
  assertEquals(ev.id, "abc123");
  assertEquals(ev.guestsCanInviteOthers, false);
  assertEquals((ev.attendees as Array<{ email: string }>).map((a) => a.email), ["s@example.com", "g@example.com"]);
  assertEquals((ev.conferenceData as { createRequest: { requestId: string } }).createRequest.requestId, "req-1");
});

Deno.test("reconcileBooking - the event's link is compared on EVERY run, so a replacement link arriving on a retry is stored", async () => {
  // run 1: the recreated event has no link yet -> retry
  const first = fakeApi(null);
  first.api.createEvent = () => Promise.resolve({ start: { dateTime: booking.start_time }, end: { dateTime: booking.end_time } });
  await assertRejects(() => reconcileBooking({ ...booking, meet_link: "https://meet.example/old" }, first.api));
  // run 2: the event exists with its NEW link; the booking still holds the OLD one
  const second = fakeApi({
    start: { dateTime: booking.start_time },
    end: { dateTime: booking.end_time },
    hangoutLink: "https://meet.example/new",
  });
  assertEquals(await reconcileBooking({ ...booking, meet_link: "https://meet.example/old" }, second.api), { meet_link: "https://meet.example/new" });
});

Deno.test("reconcileBooking - a patch carries the event's etag so Google itself rejects a stale write", async () => {
  let seenEtag: string | undefined;
  const { api } = fakeApi({
    etag: '"v7"',
    start: { dateTime: "2026-12-19T15:00:00Z" },
    end: { dateTime: "2026-12-19T15:30:00Z" },
  });
  const original = api.patchEvent;
  api.patchEvent = (id, patch, etag) => {
    seenEtag = etag;
    return original(id, patch, etag);
  };
  await reconcileBooking(booking, api);
  assertEquals(seenEtag, '"v7"');
});

// ---- syncOne: the worker's per-booking routine ----
type Current = { id: string; status: string; start_time: string; end_time: string; meet_link: string | null; google_event_id: string; sync_status: string };
function syncDeps(over: Partial<Parameters<typeof syncOne>[1]> & { current?: Current | null } = {}) {
  const log: string[] = [];
  const current = over.current === undefined ? { ...booking, sync_status: "pending" } : over.current;
  const deps = {
    acquireLease: () => (log.push("acquire"), Promise.resolve("lease-1" as string | null)),
    fetchCurrent: () => (log.push("fetch"), Promise.resolve(current)),
    reconcile: (b: unknown) => (log.push(`reconcile:${(b as Current).status}`), Promise.resolve({})),
    acknowledge: () => (log.push("ack"), Promise.resolve(true)),
    releaseLease: (l: string) => (log.push(`release:${l}`), Promise.resolve()),
    recordError: (_m: string, l: string) => (log.push(`error:${l}`), Promise.resolve()),
    ...over,
  };
  return { deps: deps as Parameters<typeof syncOne>[1], log };
}

Deno.test("syncOne - skips a booking whose lease someone else holds", async () => {
  const { deps, log } = syncDeps({ acquireLease: () => Promise.resolve(null) });
  assertEquals(await syncOne({ id: "b1" }, deps), "skipped");
  assertEquals(log, []);
});

Deno.test("syncOne - re-reads the booking after taking the lease and skips work that is already done", async () => {
  // claimed as pending earlier, but by now it was cancelled, its event deleted and the row marked synced
  const { deps, log } = syncDeps({ current: { ...booking, status: "cancelled", sync_status: "synced" } });
  assertEquals(await syncOne({ id: "b1" }, deps), "skipped");
  assertEquals(log, ["acquire", "fetch", "release:lease-1"]); // never touched Google, gave the lease back
});

Deno.test("syncOne - reconciles the FRESH row, not the stale one it claimed", async () => {
  const { deps, log } = syncDeps({ current: { ...booking, status: "cancelled", sync_status: "pending" } });
  assertEquals(await syncOne({ id: "b1" }, deps), "synced");
  assertEquals(log, ["acquire", "fetch", "reconcile:cancelled", "ack"]);
});

Deno.test("syncOne - a failure records the error against OUR lease and does not acknowledge", async () => {
  const { deps, log } = syncDeps({ reconcile: () => Promise.reject(new Error("Google down")) });
  assertEquals(await syncOne({ id: "b1" }, deps), "failed");
  assertEquals(log, ["acquire", "fetch", "error:lease-1"]);
});

Deno.test("syncOne - an acknowledgement the database rejects means the booking was re-queued", async () => {
  const { deps } = syncDeps({ acknowledge: () => Promise.resolve(false) });
  assertEquals(await syncOne({ id: "b1" }, deps), "requeued");
});
Deno.test("reconcileBooking - a recreated event DISCARDS the old stored link, so retries keep waiting for the new one", async () => {
  // run 1: event missing -> recreated, but Google has not produced a link yet
  const run1 = fakeApi(null);
  run1.api.createEvent = () => {
    run1.calls.push("create");
    return Promise.resolve({ start: { dateTime: booking.start_time }, end: { dateTime: booking.end_time } });
  };
  await assertRejects(() => reconcileBooking({ ...booking, meet_link: "https://meet.example/old" }, run1.api));
  assertEquals(run1.calls, ["get", "discard", "create"]); // the old link belonged to the deleted event; dropped BEFORE recreating

  // run 2: the database now holds no link; the event exists but STILL has none -> must keep retrying
  const run2 = fakeApi({ start: { dateTime: booking.start_time }, end: { dateTime: booking.end_time } });
  await assertRejects(() => reconcileBooking({ ...booking, meet_link: null }, run2.api));

  // run 3: the new link appears
  const run3 = fakeApi({ start: { dateTime: booking.start_time }, end: { dateTime: booking.end_time }, hangoutLink: "https://meet.example/new" });
  assertEquals(await reconcileBooking({ ...booking, meet_link: null }, run3.api), { meet_link: "https://meet.example/new" });
});
Deno.test("reconcileBooking - if the old link cannot be cleared, nothing is recreated and the run fails (retried later)", async () => {
  const { api, calls } = fakeApi(null);
  api.discardMeetLink = () => {
    calls.push("discard");
    return Promise.reject(new Error("lease was lost; the link was not cleared"));
  };
  await assertRejects(() => reconcileBooking({ ...booking, meet_link: "https://meet.example/old" }, api));
  assertEquals(calls, ["get", "discard"]); // no create: nothing changed, so a retry starts from the same state
});

Deno.test("syncOne - hands the lease it holds to the reconcile step", async () => {
  let seen: string | undefined;
  const { deps } = syncDeps({
    reconcile: (_b: unknown, lease?: string) => {
      seen = lease;
      return Promise.resolve({});
    },
  } as never);
  await syncOne({ id: "b1" }, deps);
  assertEquals(seen, "lease-1");
});
// ---- a counselor deleting the event by hand ----
Deno.test("reconcileBooking - an event the counselor deleted (status cancelled) is NEVER patched back to life", async () => {
  const { api, calls } = fakeApi({
    status: "cancelled",
    start: { dateTime: "2026-12-19T15:00:00Z" }, // old time: a patch would normally be sent
    end: { dateTime: "2026-12-19T15:30:00Z" },
  });
  await assertRejects(() => reconcileBooking(booking, api), EventDeletedError);
  assertEquals(calls, ["get"]); // no patch, no create
});

Deno.test("syncOne - an event deleted by the counselor cancels the booking, with our lease, instead of retrying", async () => {
  const cancelled: string[] = [];
  const { deps, log } = syncDeps({
    reconcile: () => Promise.reject(new EventDeletedError()),
    cancelDeleted: (_b: unknown, lease: string) => (cancelled.push(lease), Promise.resolve(true)),
  } as never);
  assertEquals(await syncOne({ id: "b1" }, deps), "calendar-cancelled");
  assertEquals(cancelled, ["lease-1"]);
  assertEquals(log.includes("ack"), false);
});

Deno.test("syncOne - without a way to cancel, a deleted event is just a failure (never silently synced)", async () => {
  const { deps } = syncDeps({ reconcile: () => Promise.reject(new EventDeletedError()) });
  assertEquals(await syncOne({ id: "b1" }, deps), "failed");
});

function verifyDeps(over: Record<string, unknown> = {}) {
  const log: string[] = [];
  const deps = {
    acquireLease: () => (log.push("acquire"), Promise.resolve("lease-1" as string | null)),
    fetchCurrent: () => (log.push("fetch"), Promise.resolve({ ...booking, sync_status: "synced" } as Current | null)),
    getEvent: () => (log.push("getEvent"), Promise.resolve({ status: "confirmed" } as Record<string, unknown> | null)),
    cancelDeleted: () => (log.push("cancel"), Promise.resolve(true)),
    calendarBound: () => (log.push("bound?"), Promise.resolve(true)),
    releaseLease: (l: string) => (log.push(`release:${l}`), Promise.resolve()),
    ...over,
  };
  return { deps: deps as Parameters<typeof verifyOne>[1], log };
}

Deno.test("verifyOne - an event that is still there leaves the booking alone", async () => {
  const { deps, log } = verifyDeps();
  assertEquals(await verifyOne({ id: "b1" }, deps), "ok");
  assertEquals(log, ["acquire", "fetch", "getEvent", "release:lease-1"]);
});

Deno.test("verifyOne - an event Google no longer has cancels the booking", async () => {
  const { deps, log } = verifyDeps({ getEvent: () => Promise.resolve(null) });
  assertEquals(await verifyOne({ id: "b1" }, deps), "cancelled");
  assertEquals(log.includes("cancel"), true);
});

Deno.test("verifyOne - an event with status cancelled cancels the booking", async () => {
  const { deps } = verifyDeps({ getEvent: () => Promise.resolve({ status: "cancelled" }) });
  assertEquals(await verifyOne({ id: "b1" }, deps), "cancelled");
});

Deno.test("verifyOne - a Google error NEVER cancels a booking (an outage is not a deletion)", async () => {
  const { deps, log } = verifyDeps({ getEvent: () => Promise.reject(new Error("Google 500")) });
  assertEquals(await verifyOne({ id: "b1" }, deps), "failed");
  assertEquals(log.includes("cancel"), false);
  assertEquals(log.includes("release:lease-1"), true); // and the lease is given back
});

Deno.test("verifyOne - skips a booking someone else is working on, or that is no longer confirmed and in sync", async () => {
  assertEquals(await verifyOne({ id: "b1" }, verifyDeps({ acquireLease: () => Promise.resolve(null) }).deps), "skipped");
  for (const current of [
    { ...booking, sync_status: "pending" },
    { ...booking, status: "cancelled", sync_status: "synced" },
    null,
  ]) {
    const { deps, log } = verifyDeps({ fetchCurrent: () => Promise.resolve(current) });
    assertEquals(await verifyOne({ id: "b1" }, deps), "skipped");
    assertEquals(log.includes("getEvent"), false); // never touched Google
    assertEquals(log.includes("release:lease-1"), true);
  }
});

Deno.test("verifyOne - if the booking changed before it could be cancelled, nothing is cancelled and the lease is released", async () => {
  const { deps, log } = verifyDeps({ getEvent: () => Promise.resolve(null), cancelDeleted: () => Promise.resolve(false) });
  assertEquals(await verifyOne({ id: "b1" }, deps), "skipped");
  assertEquals(log.at(-1), "release:lease-1");
});

Deno.test("calendarCancellationPush - tells the student plainly and does not leak details", () => {
  const msg = calendarCancellationPush();
  assertEquals(msg.title, "Session cancelled");
  assertEquals(/cancelled/i.test(msg.body) && /counselor/i.test(msg.body), true);
});
// ---- a missing event is only a deletion if we are still looking at the SAME calendar ----
Deno.test("reconcileBooking - a missing event for a booking whose invite WAS created is not recreated", async () => {
  const { api, calls } = fakeApi(null);
  const err = await reconcileBooking(
    { ...booking, meet_link: "https://meet.example/old", invite_created_at: "2026-12-01T00:00:00Z" },
    api,
  ).catch((e) => e);
  assertEquals(err instanceof EventDeletedError && err.confirmedByGoogle, false); // absence is not proof
  assertEquals(calls, ["get"]); // no discard, no create: the counselor may have deleted it on purpose
});

Deno.test("reconcileBooking - a missing event for a booking whose invite was NEVER confirmed is still created (crash recovery)", async () => {
  const { api, calls } = fakeApi(null);
  await reconcileBooking({ ...booking, meet_link: null, invite_created_at: null }, api);
  assertEquals(calls, ["get", "create"]);
});

Deno.test("syncOne - a missing event cancels the booking only if it is bound to this very calendar", async () => {
  const mk = (bound: boolean, confirmed: boolean) => {
    const errors: string[] = [];
    const cancelled: string[] = [];
    const { deps, log } = syncDeps({
      reconcile: () => Promise.reject(new EventDeletedError(confirmed)),
      cancelDeleted: (_b: unknown, lease: string) => (cancelled.push(lease), Promise.resolve(true)),
      calendarBound: () => (log.push("bound?"), Promise.resolve(bound)),
      recordError: (m: string) => (errors.push(m), Promise.resolve()),
    } as never);
    return { deps, log, errors, cancelled };
  };

  const bound = mk(true, false);
  assertEquals(await syncOne({ id: "b1" }, bound.deps), "calendar-cancelled");
  assertEquals(bound.cancelled, ["lease-1"]);

  const other = mk(false, false); // e.g. the counselor reconnected a DIFFERENT Google account
  assertEquals(await syncOne({ id: "b1" }, other.deps), "failed");
  assertEquals(other.cancelled, []);
  assertEquals(/could not be verified/i.test(other.errors[0]), true);

  const positive = mk(false, true); // Google itself said "cancelled": proof, no binding needed
  assertEquals(await syncOne({ id: "b1" }, positive.deps), "calendar-cancelled");
  assertEquals(positive.log.includes("bound?"), false);
});

Deno.test("verifyOne - a missing event cancels the booking only when the calendar is the bound one", async () => {
  const bound = verifyDeps({ getEvent: () => Promise.resolve(null) });
  assertEquals(await verifyOne({ id: "b1" }, bound.deps), "cancelled");

  const other = verifyDeps({ getEvent: () => Promise.resolve(null), calendarBound: () => Promise.resolve(false) });
  assertEquals(await verifyOne({ id: "b1" }, other.deps), "unverifiable");
  assertEquals(other.log.includes("cancel"), false);
  assertEquals(other.log.at(-1), "release:lease-1");
});

Deno.test("verifyOne - Google itself saying 'cancelled' is proof even if the calendar binding is unknown", async () => {
  const { deps } = verifyDeps({ getEvent: () => Promise.resolve({ status: "cancelled" }), calendarBound: () => Promise.resolve(false) });
  assertEquals(await verifyOne({ id: "b1" }, deps), "cancelled");
});