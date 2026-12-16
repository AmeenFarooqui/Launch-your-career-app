import { test } from "node:test";
import assert from "node:assert/strict";
import {
  portalState, isOnboardingComplete, serializeWorkingHours, deserializeWorkingHours,
  collectDurations, validatePhoto, formatSession, canCancel, syncMessage, groupByDay, progressSteps, lengthStep, joinUrl, validateProfile, saveErrorMessage,
} from "./public/lib.mjs";

const full = {
  name: "Pat", bio: "Hi", timezone: "America/Chicago",
  working_hours: { mon: [["09:00", "17:00"]] }, allowed_durations: [30],
  calendar_connected: true, approved: true,
};

test("portalState covers every state", () => {
  assert.equal(portalState(null, false), "signed-out");
  assert.equal(portalState(full, false), "signed-out");
  assert.equal(portalState(null, true), "needs-calendar");
  assert.equal(portalState({ calendar_connected: false, working_hours: {}, allowed_durations: [] }, true), "needs-calendar");
  assert.equal(portalState({ calendar_connected: true, working_hours: {}, allowed_durations: [] }, true), "needs-setup");
  assert.equal(portalState({ ...full, approved: false }, true), "awaiting-approval");
  assert.equal(portalState(full, true), "active");
});

test("a set-up counselor who lost the calendar stays on the dashboard (banner handles it)", () => {
  assert.equal(portalState({ ...full, calendar_connected: false }, true), "active");
});

test("isOnboardingComplete needs every field and a connected calendar", () => {
  assert.equal(isOnboardingComplete(full), true);
  assert.equal(isOnboardingComplete(null), false);
  for (const patch of [
    { name: "  " }, { bio: "" }, { timezone: null }, { working_hours: {} },
    { working_hours: { mon: [] } }, { allowed_durations: [] }, { calendar_connected: false },
  ]) assert.equal(isOnboardingComplete({ ...full, ...patch }), false, JSON.stringify(patch));
});

test("serializeWorkingHours writes one pair per day and drops days turned off", () => {
  const rows = [
    { day: "mon", on: true, start: "09:00", end: "12:30" },
    { day: "tue", on: false, start: "09:00", end: "17:00" },
  ];
  assert.deepEqual(serializeWorkingHours(rows, { tue: [["09:00", "10:00"]] }), { mon: [["09:00", "12:30"]] });
});

test("serializeWorkingHours keeps weekend days and read-only days unchanged", () => {
  const existing = { sat: [["10:00", "12:00"]], wed: [["09:00", "10:00"], ["13:00", "14:00"]] };
  const out = serializeWorkingHours(
    [{ day: "mon", on: true, start: "09:00", end: "10:00" }, { day: "wed", on: true, readOnly: true }],
    existing,
  );
  assert.deepEqual(out, { ...existing, mon: [["09:00", "10:00"]] });
});

test("serializeWorkingHours refuses reversed hours, off-step times and no days", () => {
  assert.throws(() => serializeWorkingHours([{ day: "mon", on: true, start: "17:00", end: "09:00" }]), /Monday.*before/);
  assert.throws(() => serializeWorkingHours([{ day: "tue", on: true, start: "09:00", end: "09:00" }]), /Tuesday/);
  assert.throws(() => serializeWorkingHours([{ day: "fri", on: true, start: "09:15", end: "10:00" }]), /Friday.*half hour/);
  assert.throws(() => serializeWorkingHours([{ day: "mon", on: false }]), /at least one working day/);
});

test("working hours round trip", () => {
  const stored = { mon: [["08:00", "11:30"]], thu: [["13:00", "17:00"]] };
  assert.deepEqual(serializeWorkingHours(deserializeWorkingHours(stored), stored), stored);
});

test("deserializeWorkingHours flags a day with several ranges", () => {
  const rows = deserializeWorkingHours({ wed: [["09:00", "10:00"], ["13:00", "14:00"]] });
  assert.equal(rows.length, 5);
  assert.equal(rows.find((r) => r.day === "wed").readOnly, true);
  assert.equal(rows.find((r) => r.day === "mon").on, false);
  assert.equal(deserializeWorkingHours(null).every((r) => !r.on), true);
});

test("collectDurations sorts, dedupes, and refuses empty or unknown", () => {
  assert.deepEqual(collectDurations(["60", 30, "60"]), [30, 60]);
  assert.throws(() => collectDurations([]), /at least one/);
  assert.throws(() => collectDurations(["45"]), /at least one/);
});

test("validatePhoto checks type and size", () => {
  assert.equal(validatePhoto({ type: "image/png", size: 1000 }).ok, true);
  assert.equal(validatePhoto({ type: "image/gif", size: 1000 }).ok, false);
  assert.equal(validatePhoto({ type: "image/jpeg", size: 2 * 1024 * 1024 + 1 }).ok, false);
  assert.equal(validatePhoto({ type: "image/jpeg", size: 2 * 1024 * 1024 }).ok, true);
  assert.equal(validatePhoto(null).ok, false);
});

test("formatSession tells the two 1:30 AMs of a clock-change night apart, and only then", () => {
  const f = (iso) => formatSession({ start_time: iso, end_time: iso, student_name: "S" }, "America/Chicago").time;
  assert.equal(f("2027-11-07T06:30:00Z"), "1:30 AM CDT");
  assert.equal(f("2027-11-07T07:30:00Z"), "1:30 AM CST");
  assert.equal(f("2027-11-07T09:00:00Z"), "3:00 AM", "an ordinary time carries no zone name");
  assert.equal(f("2027-03-14T08:30:00Z"), "3:30 AM", "the skipped hour in spring does not repeat, so no zone name");
});

test("formatSession uses the counselor's zone, across a DST change", () => {
  // 2026-03-08 is the US spring-forward day: 15:00Z is 09:00 CDT, a day earlier 15:00Z is 09:00 CST.
  const after = formatSession({ start_time: "2026-03-08T15:00:00Z", end_time: "2026-03-08T15:30:00Z", student_name: " Sam " }, "America/Chicago");
  const before = formatSession({ start_time: "2026-03-07T15:00:00Z", end_time: "2026-03-07T16:00:00Z", student_name: "Sam" }, "America/Chicago");
  assert.match(after.when, /10:00 AM CDT/);
  assert.match(before.when, /9:00 AM CST/);
  assert.equal(after.length, "30 min");
  assert.equal(before.length, "60 min");
  assert.equal(after.student, "Sam");
});

test("formatSession shows a placeholder for a missing name", () => {
  const s = { start_time: "2026-03-08T15:00:00Z", end_time: "2026-03-08T15:30:00Z" };
  assert.equal(formatSession({ ...s, student_name: null }, "UTC").student, "A student");
  assert.equal(formatSession({ ...s, student_name: "  " }, "UTC").student, "A student");
});

test("canCancel matches the server: strictly more than an hour ahead", () => {
  const now = Date.parse("2026-12-20T10:00:00Z");
  assert.equal(canCancel("2026-12-20T09:00:00Z", now).ok, false);
  assert.equal(canCancel("2026-12-20T10:30:00Z", now).ok, false);
  assert.equal(canCancel("2026-12-20T11:00:00Z", now).ok, false); // exactly one hour
  assert.equal(canCancel("2026-12-20T11:00:01Z", now).ok, true);
  assert.equal(canCancel("2026-12-25T11:00:00Z", now).ok, true);
  assert.notEqual(canCancel("2026-12-20T09:00:00Z", now).reason, "");
});

test("syncMessage", () => {
  assert.match(syncMessage("synced"), /removed/);
  assert.match(syncMessage("pending"), /catching up/);
});

const at = (iso) => ({ start_time: iso, end_time: iso, student_name: "S" });

test("groupByDay labels Today, Tomorrow and later days in the counselor's zone, in start order", () => {
  const now = Date.parse("2026-12-16T18:00:00Z"); // 12:00 in Chicago
  const groups = groupByDay([at("2026-12-19T20:00:00Z"), at("2026-12-17T16:00:00Z"), at("2026-12-16T21:00:00Z"), at("2026-12-17T20:00:00Z")], "America/Chicago", now);
  assert.deepEqual(groups.map((g) => g.label), ["Today", "Tomorrow", "Sat, Dec 19"]);
  assert.deepEqual(groups.map((g) => g.sessions.length), [1, 2, 1]);
  assert.equal(groups[1].sessions[0].start_time, "2026-12-17T16:00:00Z"); // earlier one first
});

test("groupByDay: a late-evening session belongs to the counselor's day, not the UTC day", () => {
  // 02:30 UTC on Dec 17 is 8:30 pm on Dec 16 in Chicago, so it is still Today there.
  const now = Date.parse("2026-12-16T18:00:00Z");
  const g = groupByDay([at("2026-12-17T02:30:00Z")], "America/Chicago", now);
  assert.equal(g[0].label, "Today");
  assert.equal(g[0].key, "2026-12-16");
});

test("groupByDay: the same instants group differently for a counselor in another zone", () => {
  // now = Dec 16 18:00Z. Session at Dec 17 10:00Z:
  //   Chicago: now is Dec 16 noon, session is Dec 17 4 am, so Tomorrow.
  //   Tokyo:   now is Dec 17 3 am, session is Dec 17 7 pm, so Today.
  const now = Date.parse("2026-12-16T18:00:00Z");
  const s = [at("2026-12-17T10:00:00Z")];
  assert.equal(groupByDay(s, "America/Chicago", now)[0].label, "Tomorrow");
  assert.equal(groupByDay(s, "Asia/Tokyo", now)[0].label, "Today");
});
test("groupByDay: Tomorrow is the next calendar day across a DST change", () => {
  // US spring forward is 2026-03-08. Now: Mar 7 11 pm Chicago (05:00Z Mar 8 is still CST, 23:00 CST Mar 7 = 05:00Z).
  const now = Date.parse("2026-03-08T05:00:00Z");
  const g = groupByDay([at("2026-03-08T15:00:00Z")], "America/Chicago", now); // 10:00 CDT Mar 8
  assert.equal(g[0].label, "Tomorrow");
});

test("groupByDay returns no groups for no sessions and does not change its input", () => {
  assert.deepEqual(groupByDay([], "UTC", Date.now()), []);
  const input = [at("2026-12-18T10:00:00Z"), at("2026-12-17T10:00:00Z")];
  groupByDay(input, "UTC", Date.parse("2026-12-16T00:00:00Z"));
  assert.equal(input[0].start_time, "2026-12-18T10:00:00Z");
});
test("progressSteps follows the portal state and hides when there is nothing to show", () => {
  assert.equal(progressSteps("signed-out"), null);
  assert.equal(progressSteps("active"), null);
  assert.deepEqual(progressSteps("needs-calendar").map((s) => s.status), ["current", "todo", "todo"]);
  assert.deepEqual(progressSteps("needs-setup").map((s) => s.status), ["done", "current", "todo"]);
  assert.deepEqual(progressSteps("awaiting-approval").map((s) => s.status), ["done", "done", "current"]);
});
test("formatSession gives a time-only string in the counselor's zone, on both sides of a DST change", () => {
  const mk = (iso) => formatSession({ start_time: iso, end_time: iso, student_name: "S" }, "America/Chicago").time;
  assert.equal(mk("2026-03-07T15:00:00Z"), "9:00 AM");  // CST
  assert.equal(mk("2026-03-08T15:00:00Z"), "10:00 AM"); // CDT, the day clocks moved
  assert.equal(formatSession({ start_time: "2026-12-16T19:45:00Z", end_time: "2026-12-16T20:15:00Z" }, "Europe/London").minutes, 30);
});

test("lengthStep picks the bar for the four offered lengths and rounds odd ones up", () => {
  assert.deepEqual([30, 60, 90, 120].map(lengthStep), [30, 60, 90, 120]);
  assert.deepEqual([15, 45, 75, 100, 200].map(lengthStep), [30, 60, 90, 120, 120]);
});

test("joinUrl only lets a plain https address through", () => {
  assert.equal(joinUrl("https://meet.google.com/abc-defg-hij"), "https://meet.google.com/abc-defg-hij");
  assert.equal(joinUrl(null), null);
  assert.equal(joinUrl(""), null);
  assert.equal(joinUrl("javascript:alert(1)"), null);
  assert.equal(joinUrl("http://meet.google.com/abc"), null);
  assert.equal(joinUrl("not a url"), null);
});

test("canCancel's reason says how long is left in minutes, and 'Already started' for the past", () => {
  const now = Date.parse("2026-12-20T10:00:00Z");
  assert.equal(canCancel("2026-12-20T10:40:00Z", now).reason, "Starts in 40 min, too late to cancel");
  assert.equal(canCancel("2026-12-20T09:59:00Z", now).reason, "Already started");
});
const goodForm = () => ({
  name: " Maya ", bio: "Hello", timezone: "Europe/London",
  hourRows: [{ day: "mon", on: true, start: "09:00", end: "17:00" }, { day: "tue", on: false, start: "09:00", end: "17:00" }],
  existingHours: {}, durations: ["60", "30"], file: null,
});

test("validateProfile accepts a good form and returns trimmed, ready-to-save values", () => {
  const r = validateProfile(goodForm());
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.value, { name: "Maya", bio: "Hello", timezone: "Europe/London", working_hours: { mon: [["09:00", "17:00"]] }, allowed_durations: [30, 60] });
});

test("validateProfile reports every problem at once, each against its own field, in page order", () => {
  const r = validateProfile({ ...goodForm(), name: "  ", bio: "", timezone: "", hourRows: [{ day: "mon", on: true, start: "17:00", end: "09:00" }], durations: [], file: { type: "image/gif", size: 10 } });
  assert.deepEqual(r.errors.map((e) => e.field), ["name", "bio", "photo", "timezone", "hours", "durations"]);
  assert.equal(r.value, null);
  assert.match(r.errors.find((e) => e.field === "hours").message, /Monday: the start must be before the end/);
});

test("validateProfile refuses too-long text and no working day", () => {
  assert.equal(validateProfile({ ...goodForm(), name: "x".repeat(81) }).errors[0].field, "name");
  assert.equal(validateProfile({ ...goodForm(), bio: "x".repeat(501) }).errors[0].field, "bio");
  assert.equal(validateProfile({ ...goodForm(), hourRows: [{ day: "mon", on: false }] }).errors[0].message, "Pick at least one working day");
});

test("saveErrorMessage names the field for the three database checks and hides database wording otherwise", () => {
  assert.equal(saveErrorMessage({ message: 'new row for relation "counselors" violates check constraint "counselor_name_length"' }).field, "name");
  assert.equal(saveErrorMessage({ message: 'violates check constraint "counselor_bio_length"' }).field, "bio");
  const photo = saveErrorMessage({ message: 'violates check constraint "counselor_photo_is_own_path"' });
  assert.equal(photo.field, "photo");
  assert.doesNotMatch(photo.message, /constraint|counselor_/);
  const other = saveErrorMessage({ message: "JWT expired" });
  assert.equal(other.field, null);
  assert.doesNotMatch(other.message, /JWT/);
});