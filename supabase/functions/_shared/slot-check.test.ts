import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { requireOpenSlot } from "./slot-check.ts";
import { HttpError } from "./http.ts";

// A Chicago counselor open every day 00:00-23:30 would be enough, but keep hours realistic.
const everyDay = Object.fromEntries(
  ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [["06:00", "22:00"]]]),
);
const counselor = { timezone: "America/Chicago", working_hours: everyDay };

// A start 3 days out at 15:00Z is 09:00/10:00 local, inside 06:00-22:00 and on the 30 minute grid.
const day = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
day.setUTCHours(15, 0, 0, 0);
const start = day.toISOString();
const end = new Date(day.getTime() + 30 * 60 * 1000).toISOString();

const fakeFetch = (busy: Array<{ start: string; end: string }>) =>
  (() => Promise.resolve(new Response(JSON.stringify({ calendars: { primary: { busy } } })))) as unknown as typeof fetch;

Deno.test("requireOpenSlot - passes when the calendar is free", async () => {
  await requireOpenSlot("tok", counselor, start, 30, undefined, fakeFetch([]));
});

Deno.test("requireOpenSlot - rejects a slot that overlaps a busy block with 409", async () => {
  const err = await requireOpenSlot("tok", counselor, start, 30, undefined, fakeFetch([{ start, end }])).catch((e) => e);
  assertEquals(err instanceof HttpError && err.status, 409);
});

Deno.test("requireOpenSlot - ignores the booking's own block when rescheduling", async () => {
  await requireOpenSlot("tok", counselor, start, 30, { start, end }, fakeFetch([{ start, end }]));
});

Deno.test("requireOpenSlot - rejects a counselor without a timezone", async () => {
  await assertRejects(
    () => requireOpenSlot("tok", { ...counselor, timezone: null }, start, 30, undefined, fakeFetch([])),
    HttpError,
  );
});

Deno.test("requireOpenSlot - with no fetch override it uses the timed Google client (not plain fetch)", async () => {
  const original = globalThis.fetch;
  let signalSeen: boolean | null = null;
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    signalSeen = init?.signal instanceof AbortSignal;
    return Promise.resolve(new Response(JSON.stringify({ calendars: { primary: { busy: [] } } })));
  }) as unknown as typeof fetch;
  try {
    await requireOpenSlot("tok", counselor, start, 30);
  } finally {
    globalThis.fetch = original;
  }
  assertEquals(signalSeen, true);
});