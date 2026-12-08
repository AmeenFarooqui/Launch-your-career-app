// supabase/functions/get-availability/index.ts
import { getAccessToken, freeBusyQuery, GoogleTokenError } from "../_shared/google-calendar.ts";
import { isDurationOfferedByCounselor, isFarEnoughInAdvance } from "../_shared/booking-rules.ts";
import { BOOKING_HORIZON_DAYS, computeOpenSlots } from "../_shared/availability.ts";
import { HttpError, json, readJson, requireInt, requireString, safe } from "../_shared/http.ts";
import { adminClient, requireUser } from "../_shared/auth.ts";

Deno.serve(safe(async (req) => {
  // Each call hits Google, so keep it behind a login.
  await requireUser(req);

  const body = await readJson(req);
  const counselor_id = requireString(body, "counselor_id");
  const duration_minutes = requireInt(body, "duration_minutes");

  const admin = adminClient();

  const { data: counselor, error: counselorError } = await admin
    .from("counselors")
    .select("allowed_durations, timezone, working_hours, calendar_connected, approved")
    .eq("id", counselor_id)
    .single();
  if (counselorError || !counselor) throw new HttpError(404, "Counselor not found");

  if (!isDurationOfferedByCounselor(duration_minutes, counselor.allowed_durations)) {
    throw new HttpError(400, "This counselor does not offer that duration");
  }
  if (!counselor.approved || !counselor.calendar_connected || !counselor.timezone) {
    return json({ slots: [] });
  }

  const { data: tokenRow } = await admin
    .from("counselor_tokens")
    .select("refresh_token")
    .eq("counselor_id", counselor_id)
    .single();
  if (!tokenRow) return json({ slots: [] });

  let accessToken: string;
  try {
    accessToken = await getAccessToken(tokenRow.refresh_token);
  } catch (error) {
    if (error instanceof GoogleTokenError) {
      // Conditional on the failed token still being the stored one, so a reconnect is not undone.
      const { error: rpcError } = await admin.rpc("mark_calendar_disconnected", {
        p_counselor_id: counselor_id,
        p_failed_token: tokenRow.refresh_token,
      });
      if (rpcError) console.error("mark_calendar_disconnected failed:", rpcError);
      return json({ slots: [] });
    }
    throw error;
  }

  const now = new Date();
  const timeMax = new Date(now.getTime() + (BOOKING_HORIZON_DAYS + 1) * 24 * 60 * 60 * 1000).toISOString();
  const busy = await freeBusyQuery(accessToken, "primary", now.toISOString(), timeMax);

  const slots = computeOpenSlots({
    busy,
    workingHours: counselor.working_hours,
    timezone: counselor.timezone,
    durationMinutes: duration_minutes,
    from: now,
    days: BOOKING_HORIZON_DAYS,
  }).filter((slot) => isFarEnoughInAdvance(slot, now));

  return json({ slots });
}));
