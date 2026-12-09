import { freeBusyQuery } from "./google-calendar.ts";
import { BOOKING_HORIZON_DAYS, isSlotOpen } from "./availability.ts";
import { HttpError } from "./http.ts";

interface CounselorSchedule {
  timezone: string | null;
  working_hours: unknown;
}

// Re-checks a requested start against working hours, the slot grid and the counselor's live
// calendar, so a client cannot book a time get-availability would never have offered.
// `ignoreBusy` lets a reschedule skip the booking's own current calendar block.
// shortcut: the own-block match is exact, so if Google merges it with a touching event the
// reschedule is refused (safe direction); handle only if counselors report it.
export async function requireOpenSlot(
  accessToken: string,
  counselor: CounselorSchedule,
  startIso: string,
  durationMinutes: number,
  ignoreBusy?: { start: string; end: string },
  fetchImpl?: typeof fetch, // tests only; leaving it undefined keeps the timed Google client
): Promise<void> {
  if (!counselor.timezone) throw new HttpError(404, "Counselor is not bookable");
  const now = new Date();
  const timeMax = new Date(now.getTime() + (BOOKING_HORIZON_DAYS + 1) * 24 * 60 * 60 * 1000).toISOString();
  const busy = (await freeBusyQuery(accessToken, "primary", now.toISOString(), timeMax, fetchImpl)).filter(
    (b) =>
      !ignoreBusy ||
      new Date(b.start).getTime() !== new Date(ignoreBusy.start).getTime() ||
      new Date(b.end).getTime() !== new Date(ignoreBusy.end).getTime(),
  );
  const open = isSlotOpen(startIso, {
    busy,
    workingHours: counselor.working_hours,
    timezone: counselor.timezone,
    durationMinutes,
    now,
  });
  if (!open) throw new HttpError(409, "That time is not available");
}
