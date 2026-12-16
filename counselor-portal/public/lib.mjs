// Pure logic for the counselor portal: no DOM, no network, no imports.
// Everything here is covered by lib.test.mjs. Contract: specs/001-counselor-portal/contracts/lib-module.md

export const FORM_DAYS = ["mon", "tue", "wed", "thu", "fri"];
export const DAY_LABELS = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday" };
const DURATIONS = [30, 60, 90, 120];
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
const HOUR_MS = 60 * 60 * 1000;

const hasText = (s) => typeof s === "string" && s.trim().length > 0;
const hasAnyHours = (wh) =>
  !!wh && typeof wh === "object" && Object.values(wh).some((ranges) => Array.isArray(ranges) && ranges.length > 0);

// The profile fields are filled in (the calendar is a separate question).
function profileFilled(c) {
  return hasText(c.name) && hasText(c.bio) && hasText(c.timezone) && hasAnyHours(c.working_hours) &&
    Array.isArray(c.allowed_durations) && c.allowed_durations.length > 0;
}

// data-model.md: name, bio, timezone, a working day, a duration, and a connected calendar.
export function isOnboardingComplete(counselor) {
  return !!counselor && profileFilled(counselor) && counselor.calendar_connected === true;
}

// A counselor who finished setup and later lost the calendar stays on their dashboard: the
// reconnect banner (calendar_connected === false) handles that, not a different screen.
export function portalState(counselor, hasSession) {
  if (!hasSession) return "signed-out";
  if (!counselor) return "needs-calendar";
  if (!profileFilled(counselor)) return counselor.calendar_connected ? "needs-setup" : "needs-calendar";
  return counselor.approved === true ? "active" : "awaiting-approval";
}

// The setup progress line: three steps, shown until the counselor is approved.
// Returns null when there is nothing to show (signed out, or fully approved).
export function progressSteps(state) {
  const labels = ["Connect calendar", "Set up profile", "Approval"];
  const current = { "needs-calendar": 0, "needs-setup": 1, "awaiting-approval": 2 }[state];
  if (current === undefined) return null;
  return labels.map((label, i) => ({ label, status: i < current ? "done" : i === current ? "current" : "todo" }));
}

// "HH:MM" on a 30-minute step, 00:00 to 23:30, as minutes after midnight (or null).
function toMinutes(hhmm) {
  const m = /^([01]\d|2[0-3]):([03]0)$/.exec(hhmm ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// rows: [{ day, on, start, end, readOnly? }]; existing: the stored object, so other days survive.
export function serializeWorkingHours(rows, existing = {}) {
  const out = { ...existing };
  for (const row of rows) {
    if (row.readOnly) continue; // more than one range stored: leave it exactly as it is
    const name = DAY_LABELS[row.day] ?? row.day;
    if (!row.on) {
      delete out[row.day];
      continue;
    }
    const start = toMinutes(row.start);
    const end = toMinutes(row.end);
    if (start === null || end === null) throw new Error(`${name}: use times on the hour or half hour`);
    if (start >= end) throw new Error(`${name}: the start must be before the end`);
    out[row.day] = [[row.start, row.end]];
  }
  if (!hasAnyHours(out)) throw new Error("Pick at least one working day");
  return out;
}

export function deserializeWorkingHours(obj) {
  const stored = obj ?? {};
  return FORM_DAYS.map((day) => {
    const ranges = Array.isArray(stored[day]) ? stored[day] : [];
    if (ranges.length === 0) return { day, on: false, start: "09:00", end: "17:00", readOnly: false };
    return { day, on: true, start: ranges[0][0], end: ranges[0][1], readOnly: ranges.length > 1 };
  });
}

export function collectDurations(checked) {
  const picked = [...new Set((checked ?? []).map(Number))].filter((n) => DURATIONS.includes(n)).sort((a, b) => a - b);
  if (picked.length === 0) throw new Error("Pick at least one session length");
  return picked;
}

export function validatePhoto(file) {
  if (!file || !PHOTO_TYPES.includes(file.type)) return { ok: false, reason: "Photo must be a JPEG, PNG or WebP image" };
  if (file.size > PHOTO_MAX_BYTES) return { ok: false, reason: "Photo must be 2 MB or smaller" };
  return { ok: true, reason: "" };
}

// Checks the whole setup form at once so every problem can be shown next to its own field.
// input: { name, bio, timezone, hourRows, existingHours, durations (strings), file (or null) }
// Returns { errors: [{ field, message }] in page order, value } where value is the data to save (null if any error).
export function validateProfile({ name, bio, timezone, hourRows, existingHours, durations, file }) {
  const errors = [];
  const n = (name ?? "").trim();
  const b = (bio ?? "").trim();
  if (!n) errors.push({ field: "name", message: "Enter your name" });
  else if (n.length > 80) errors.push({ field: "name", message: "Name must be 80 characters or fewer" });
  if (!b) errors.push({ field: "bio", message: "Enter a short bio" });
  else if (b.length > 500) errors.push({ field: "bio", message: "Bio must be 500 characters or fewer" });
  if (file) {
    const check = validatePhoto(file);
    if (!check.ok) errors.push({ field: "photo", message: check.reason });
  }
  if (!hasText(timezone)) errors.push({ field: "timezone", message: "Choose a time zone" });
  let working_hours = null;
  try { working_hours = serializeWorkingHours(hourRows, existingHours ?? {}); }
  catch (e) { errors.push({ field: "hours", message: e.message }); }
  let allowed_durations = null;
  try { allowed_durations = collectDurations(durations); }
  catch (e) { errors.push({ field: "durations", message: e.message }); }
  if (errors.length) return { errors, value: null };
  return { errors, value: { name: n, bio: b, timezone, working_hours, allowed_durations } };
}

// Turns a failed save into a sentence for the right field. The three database checks are named in
// the raw error; anything else gets a general sentence rather than database wording.
export function saveErrorMessage(error) {
  const text = `${error?.message ?? ""} ${error?.details ?? ""}`;
  if (text.includes("counselor_name_length")) return { field: "name", message: "Name must be 1 to 80 characters" };
  if (text.includes("counselor_bio_length")) return { field: "bio", message: "Bio must be 1 to 500 characters" };
  if (text.includes("counselor_photo_is_own_path")) return { field: "photo", message: "That photo could not be saved. Choose it again" };
  return { field: null, message: "Could not save your profile. Try again" };
}
export function formatSession(session, tz) {
  const start = new Date(session.start_time);
  const minutes = Math.round((new Date(session.end_time) - start) / 60000);
  const when = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  }).format(start);
  // Time only, for rows under a day heading. Same zone rules as `when`, so a DST day reads correctly.
  const clock = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  let time = clock.format(start);
  // When clocks go back, one hour of local time happens twice. Show CDT/CST etc. only then, so the two stay distinguishable.
  const t = start.getTime();
  if (clock.format(t - 3600000) === time || clock.format(t + 3600000) === time) {
    time += " " + new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(start).find((p) => p.type === "timeZoneName").value;
  }
  return { when, time, minutes, length: `${minutes} min`, student: hasText(session.student_name) ? session.student_name.trim() : "A student" };
}

// Which of the four bar steps a session length uses (30, 60, 90, 120); odd lengths round up to the next step.
export function lengthStep(minutes) {
  return minutes <= 30 ? 30 : minutes <= 60 ? 60 : minutes <= 90 ? 90 : 120;
}

// The Join link comes from Google via the server, but only ever render a plain https address.
export function joinUrl(link) {
  try { return new URL(link).protocol === "https:" ? link : null; } catch { return null; }
}


// The calendar day of an instant in a given time zone, as "YYYY-MM-DD". Never uses the browser's zone.
function dayKey(ms, tz) {
  // formatToParts, so the key never depends on how a locale happens to punctuate a date.
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(ms);
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

// Sessions grouped by calendar day in the counselor's saved time zone, in start order:
// [{ key: "2026-12-16", label: "Today" | "Tomorrow" | "Thu, Dec 19", sessions: [...] }]
export function groupByDay(sessions, tz, nowMs) {
  const today = dayKey(nowMs, tz);
  // "Tomorrow" is the next calendar day, not now + 24h (a DST change day has 23 or 25 hours).
  const [y, m, d] = today.split("-").map(Number);
  const tomorrow = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  const groups = [];
  const sorted = [...sessions].sort((a, b) => new Date(a.start_time) - new Date(b.start_time));
  for (const s of sorted) {
    const ms = new Date(s.start_time).getTime();
    const key = dayKey(ms, tz);
    let group = groups[groups.length - 1];
    if (!group || group.key !== key) {
      const label = key === today ? "Today" : key === tomorrow ? "Tomorrow"
        : new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(ms);
      group = { key, label, sessions: [] };
      groups.push(group);
    }
    group.sessions.push(s);
  }
  return groups;
}

// Mirrors the server rule for a nicer button only; the server stays the authority.
export function canCancel(startIso, nowMs) {
  const diff = new Date(startIso).getTime() - nowMs;
  if (diff <= 0) return { ok: false, reason: "Already started" };
  if (diff <= HOUR_MS) return { ok: false, reason: `Starts in ${Math.ceil(diff / 60000)} min, too late to cancel` };
  return { ok: true, reason: "" };
}

export function syncMessage(syncStatus) {
  return syncStatus === "synced"
    ? "Cancelled. The calendar event is removed."
    : "Cancelled. The calendar update is still catching up.";
}
