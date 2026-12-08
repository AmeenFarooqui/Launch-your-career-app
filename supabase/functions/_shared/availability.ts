// How many local calendar days ahead a student can book; get-availability and isSlotOpen must agree.
export const BOOKING_HORIZON_DAYS = 14;

const WEEKDAYS =["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export function zonedTimeToUtc(day: Date, hhmm: string, timezone: string): number {
  const dateStr = day.toLocaleDateString("en-CA", { timeZone: timezone }); // YYYY-MM-DD
  return localToUtc(dateStr, hhmm, timezone);
}

// For a repeated local time (fall back) `which` picks the first or the last occurrence.
function localToUtc(dateStr: string, hhmm: string, timezone: string, which: "first" | "last" = "first"): number {
  const [hours, minutes] = hhmm.split(":").map(Number);
  const localIso = `${dateStr}T${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:00`;
  const guess = new Date(`${localIso}Z`).getTime();
  // Try the offsets in force a day before and a day after; keep those that map back to the same local time.
  const dayMs = 24 * 60 * 60 * 1000;
  const offsets = [-dayMs, dayMs].map((d) => getTimezoneOffsetMinutes(timezone, new Date(guess + d)));
  const candidates = offsets.map((o) => guess - o * 60 * 1000);
  const valid = candidates.filter((c, i) => getTimezoneOffsetMinutes(timezone, new Date(c)) === offsets[i]);
  if (valid.length > 0) return which === "first" ? Math.min(...valid) : Math.max(...valid);
  return Math.max(...candidates); // skipped (spring forward): shift forward past the gap
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

// Minutes since local midnight for an instant in the given timezone.
function localMinutes(ms: number, timezone: string): number {
  const local = new Date(ms + getTimezoneOffsetMinutes(timezone, new Date(ms)) * 60 * 1000);
  return local.getUTCHours() * 60 + local.getUTCMinutes();
}

function getTimezoneOffsetMinutes(timezone: string, date: Date): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = Object.fromEntries(dtf.formatToParts(date).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );
  return (asUtc - date.getTime()) / 60000;
}

interface ComputeOpenSlotsArgs {
  busy: Array<{ start: string; end: string }>;
  // Comes from a jsonb column, so the shape is not guaranteed.
  workingHours: unknown;
  timezone: string;
  durationMinutes: number;
  from: Date;
  days: number;
  slotStepMinutes?: number;
  bufferMinutes?: number;
}

export function computeOpenSlots({
  busy,
  workingHours,
  timezone,
  durationMinutes,
  from,
  days,
  slotStepMinutes = 30,
  bufferMinutes = 15,
}: ComputeOpenSlotsArgs): string[] {
  const slots: string[] = [];
  const stepMs = slotStepMinutes * 60 * 1000;
  const durationMs = durationMinutes * 60 * 1000;
  const bufferMs = bufferMinutes * 60 * 1000;
  const hours = workingHours && typeof workingHours === "object"
    ? (workingHours as Record<string, unknown>)
    : {};

  // Step calendar days with date math, not +24h, so DST days stay aligned.
  const [y, m, d0] = from.toLocaleDateString("en-CA", { timeZone: timezone }).split("-").map(Number);

  for (let d = 0; d < days; d++) {
    const date = new Date(Date.UTC(y, m - 1, d0 + d));
    const dateStr = date.toISOString().slice(0, 10);
    const ranges = hours[WEEKDAYS[date.getUTCDay()]];
    if (!Array.isArray(ranges)) continue;

    for (const range of ranges) {
      if (!Array.isArray(range) || range.length !== 2) continue;
      const rangeStart = localToUtc(dateStr, String(range[0]), timezone);
      // The later occurrence of a repeated closing time, so the repeated hour is not cut short;
      // the wall-clock checks below drop anything that does not really fit.
      const rangeEnd = localToUtc(dateStr, String(range[1]), timezone, "last");

      const openMin = toMinutes(String(range[0]));
      const closeMin = toMinutes(String(range[1]));

      for (let t = rangeStart; t + durationMs <= rangeEnd; t += stepMs) {
        if (t < from.getTime()) continue;
        const slotEnd = t + durationMs;
        // Around a DST change the instants can drift outside the configured local hours
        // (a skipped closing time, or a clock rollback inside the session), so walk the whole
        // elapsed session and require the wall clock to stay inside the window throughout.
        let inHours = true;
        for (let s = t; s < slotEnd && inHours; s += 15 * 60 * 1000) {
          const lm = localMinutes(s, timezone);
          inHours = lm >= openMin && lm < closeMin;
        }
        // Measured one minute early so a slot ending exactly at a clock change keeps its own wall time.
        const endLocal = localMinutes(slotEnd - 60 * 1000, timezone) + 1;
        if (!inHours || endLocal > closeMin) continue;
        const overlapsBusy = busy.some((b) => {
          const busyStart = new Date(b.start).getTime() - bufferMs;
          const busyEnd = new Date(b.end).getTime() + bufferMs;
          return t < busyEnd && slotEnd > busyStart;
        });
        if (!overlapsBusy) {
          slots.push(new Date(t).toISOString());
        }
      }
    }
  }

  return slots;
}

interface IsSlotOpenArgs {
  busy: Array<{ start: string; end: string }>;
  workingHours: unknown;
  timezone: string;
  durationMinutes: number;
  now: Date;
}

// Server-side check that a requested start is one get-availability would have offered.
export function isSlotOpen(startIso: string, args: IsSlotOpenArgs): boolean {
  const start = new Date(startIso);
  if (Number.isNaN(start.getTime())) return false;
  const { now, ...rest } = args;
  return computeOpenSlots({ ...rest, from: now, days: BOOKING_HORIZON_DAYS }).includes(start.toISOString());
}
