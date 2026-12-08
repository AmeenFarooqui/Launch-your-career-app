import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { reconcileBooking, type SyncApi } from "./calendar-sync.ts";

const booking = {
  id: "b1",
  status: "confirmed",
  start_time: "2026-12-20T15:00:00+00:00",
  end_time: "2026-12-20T15:30:00+00:00",
  meet_link: "https://meet.example/x" as string | null,
  google_event_id: "evt1",
};

function fakeApi(event: Record<string, unknown> | null) {
  const calls: string[] = [];
  const api: SyncApi = {
    getEvent: () => {
      calls.push("get");
      return event ? Promise.resolve(event) : Promise.reject(new Error("event not found"));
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

Deno.test("reconcileBooking - throws when the event cannot be read", async () => {
  const { api } = fakeApi(null);
  await assertRejects(() => reconcileBooking(booking, api));
});
