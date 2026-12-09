import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildSessionEvent, reconcileBooking, type SyncApi } from "./calendar-sync.ts";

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
  assertEquals(calls, ["get", "create"]);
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
