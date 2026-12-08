import { freeBusyQuery } from "./google-calendar.ts";
import { isSlotOpen } from "./availability.ts";
import { HttpError } from "./http.ts";

const HORIZON_DAYS = 15;

interface CounselorSchedule {
  timezone: string | null;
  working_hours: unknown;
}

// Re-checks a requested start against working hours, the slot grid and the counselor's live
// calendar, so a client cannot book a time get-availability would never have offered.
// `ignoreBusy` lets a reschedule skip the booking's own current calendar block.
export async function requireOpenSlot(
  accessToken: string,
  counselor: CounselorSchedule,
  startIso: string,
  durationMinutes: number,
  ignoreBusy?: { start: string; end: string },
): Promise<void> {
  if (!counselor.timezone) throw new HttpError(404, "Counselor is not bookable");
  const now = new Date();
  const timeMax = new Date(now.getTime() + HORIZON_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const busy = (await freeBusyQuery(accessToken, "primary", now.toISOString(), timeMax)).filter(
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
