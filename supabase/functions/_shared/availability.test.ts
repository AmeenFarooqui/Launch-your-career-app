import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { computeOpenSlots, isSlotOpen, zonedTimeToUtc } from "./availability.ts";

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const keyFor = (d: Date, tz: string) =>
  d.toLocaleDateString("en-US", { weekday: "short", timeZone: tz }).slice(0, 3).toLowerCase();

Deno.test("zonedTimeToUtc - converts a local time in America/Chicago to the correct UTC instant", () => {
  const day = new Date("2026-09-02T12:00:00Z");
  const utcMs = zonedTimeToUtc(day, "09:00", "America/Chicago");
  // Chicago is UTC-5 (CDT) in September.
  assertEquals(new Date(utcMs).toISOString(), "2026-09-02T14:00:00.000Z");
});

Deno.test("zonedTimeToUtc - local time after spring-forward uses the new offset", () => {
  // 2026-03-08 is the US spring-forward day. 03:30 CDT (UTC-5) is 08:30Z.
  const day = new Date("2026-03-08T18:00:00Z");
  const utcMs = zonedTimeToUtc(day, "03:30", "America/Chicago");
  assertEquals(new Date(utcMs).toISOString(), "2026-03-08T08:30:00.000Z");
});

Deno.test("computeOpenSlots - a skipped local opening time shifts forward instead of opening early", () => {
  // 2027-03-14: clocks jump 02:00 -> 03:00 in Chicago, so 02:00-04:00 is really 03:00-04:00 CDT.
  const slots = computeOpenSlots({
    busy: [],
    workingHours: { sun: [["02:00", "04:00"]] },
    timezone: "America/Chicago",
    durationMinutes: 30,
    from: new Date("2027-03-14T06:30:00Z"),
    days: 1,
  });
  assertEquals(slots, ["2027-03-14T08:00:00.000Z", "2027-03-14T08:30:00.000Z"]);
});

Deno.test("computeOpenSlots - hours that end inside the skipped hour offer nothing past closing", () => {
  const chicago = (h: [string, string], from: string) =>
    computeOpenSlots({
      busy: [],
      workingHours: { sun: [h] },
      timezone: "America/Chicago",
      durationMinutes: 30,
      from: new Date(from),
      days: 1,
    });
  // 02:00-02:30 does not exist on 2027-03-14, so there is no session.
  assertEquals(chicago(["02:00", "02:30"], "2027-03-14T06:30:00Z"), []);
  // 01:00-02:30 is really 01:00-02:00 CST: 01:00 and 01:30 only.
  assertEquals(chicago(["01:00", "02:30"], "2027-03-14T06:30:00Z"), [
    "2027-03-14T07:00:00.000Z",
    "2027-03-14T07:30:00.000Z",
  ]);
});

Deno.test("computeOpenSlots - fall-back never offers a start before the local opening time", () => {
  // 01:30-02:00 on 2026-11-01: 01:30 happens twice (CDT then CST); 01:00 CST is before opening.
  const slots = computeOpenSlots({
    busy: [],
    workingHours: { sun: [["01:30", "02:00"]] },
    timezone: "America/Chicago",
    durationMinutes: 30,
    from: new Date("2026-11-01T05:30:00Z"),
    days: 1,
  });
  assertEquals(slots, ["2026-11-01T06:30:00.000Z", "2026-11-01T07:30:00.000Z"]);
});

Deno.test("computeOpenSlots - a session that spans the fall-back rollback must stay inside the hours", () => {
  // 01:30-03:00 with a 90 minute session: starting at 01:30 CDT would run through 01:00-01:30 CST.
  const slots = computeOpenSlots({
    busy: [],
    workingHours: { sun: [["01:30", "03:00"]] },
    timezone: "America/Chicago",
    durationMinutes: 90,
    from: new Date("2026-11-01T05:30:00Z"),
    days: 1,
  });
  assertEquals(slots, ["2026-11-01T07:30:00.000Z"]);
});

Deno.test("computeOpenSlots - both occurrences of a repeated hour are offered when each fits", () => {
  const slots = computeOpenSlots({
    busy: [],
    workingHours: { sun: [["01:00", "01:30"]] },
    timezone: "America/Chicago",
    durationMinutes: 30,
    from: new Date("2026-11-01T05:30:00Z"),
    days: 1,
  });
  assertEquals(slots, ["2026-11-01T06:00:00.000Z", "2026-11-01T07:00:00.000Z"]);
});

Deno.test("zonedTimeToUtc - an ambiguous fall-back time takes the first occurrence", () => {
  // 2026-11-01 01:30 happens twice in Chicago; the first is CDT (UTC-5) = 06:30Z.
  const utcMs = zonedTimeToUtc(new Date("2026-11-01T12:00:00Z"), "01:30", "America/Chicago");
  assertEquals(new Date(utcMs).toISOString(), "2026-11-01T06:30:00.000Z");
});

Deno.test("computeOpenSlots - excludes a slot that overlaps a busy block or its 15 minute buffer", () => {
  const from = new Date("2026-09-02T12:00:00Z");
  const slots = computeOpenSlots({
    busy: [{ start: "2026-09-02T14:00:00Z", end: "2026-09-02T14:30:00Z" }],
    workingHours: { [keyFor(from, "America/Chicago")]: [["09:00", "11:00"]] },
    timezone: "America/Chicago",
    durationMinutes: 30,
    from,
    days: 1,
  });

  assertEquals(slots.includes("2026-09-02T14:00:00.000Z"), false);
  // 14:30 starts inside the buffer after the busy block.
  assertEquals(slots.includes("2026-09-02T14:30:00.000Z"), false);
  assertEquals(slots.includes("2026-09-02T15:00:00.000Z"), true);
});

Deno.test("computeOpenSlots - offers no slots on a day not listed in working hours", () => {
  const from = new Date("2026-09-02T12:00:00Z");
  const otherKey = DAYS.find((d) => d !== keyFor(from, "America/Chicago"))!;

  const slots = computeOpenSlots({
    busy: [],
    workingHours: { [otherKey]: [["09:00", "17:00"]] },
    timezone: "America/Chicago",
    durationMinutes: 30,
    from,
    days: 1,
  });

  assertEquals(slots.length, 0);
});

Deno.test("computeOpenSlots - steps in 30 minute increments", () => {
  const from = new Date("2026-09-02T12:00:00Z");
  const slots = computeOpenSlots({
    busy: [],
    workingHours: { [keyFor(from, "America/Chicago")]: [["09:00", "11:00"]] },
    timezone: "America/Chicago",
    durationMinutes: 60,
    from,
    days: 1,
  });

  assertEquals(slots, [
    "2026-09-02T14:00:00.000Z",
    "2026-09-02T14:30:00.000Z",
    "2026-09-02T15:00:00.000Z",
  ]);
});

Deno.test("computeOpenSlots - yields one slot per calendar day across the DST change", () => {
  // Sat 2026-03-07, Sun 03-08 (spring forward), Mon 03-09 in Chicago.
  const from = new Date("2026-03-07T12:00:00Z");
  const slots = computeOpenSlots({
    busy: [],
    workingHours: {
      sat: [["09:00", "09:30"]],
      sun: [["09:00", "09:30"]],
      mon: [["09:00", "09:30"]],
    },
    timezone: "America/Chicago",
    durationMinutes: 30,
    from,
    days: 3,
  });

  assertEquals(slots, [
    "2026-03-07T15:00:00.000Z",
    "2026-03-08T14:00:00.000Z",
    "2026-03-09T14:00:00.000Z",
  ]);
});

Deno.test("isSlotOpen - accepts an open slot and rejects off-hours or off-grid starts", () => {
  const now = new Date("2026-09-02T12:00:00Z");
  const args = {
    busy: [],
    workingHours: { [keyFor(now, "America/Chicago")]: [["09:00", "11:00"]] as Array<[string, string]> },
    timezone: "America/Chicago",
    durationMinutes: 60,
    now,
  };

  assertEquals(isSlotOpen("2026-09-02T14:30:00.000Z", args), true);
  assertEquals(isSlotOpen("2026-09-02T08:00:00.000Z", args), false); // 3am local
  assertEquals(isSlotOpen("2026-09-02T14:10:00.000Z", args), false); // off the 30 minute grid
});

Deno.test("isSlotOpen - tolerates null or malformed working hours", () => {
  const now = new Date("2026-09-02T12:00:00Z");
  const base = { busy: [], timezone: "America/Chicago", durationMinutes: 30, now };

  assertEquals(isSlotOpen("2026-09-02T14:00:00.000Z", { ...base, workingHours: null }), false);
  assertEquals(
    isSlotOpen("2026-09-02T14:00:00.000Z", {
      ...base,
      workingHours: { [keyFor(now, "America/Chicago")]: "09:00-17:00" },
    }),
    false,
  );
});
