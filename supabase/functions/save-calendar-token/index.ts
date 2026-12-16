// supabase/functions/save-calendar-token/index.ts
import { getGoogleAccess, GoogleTokenError } from "../_shared/google-calendar.ts";
import { HttpError, json, readJson, requireString, safe } from "../_shared/http.ts";
import { adminClient, requireUser } from "../_shared/auth.ts";

const REQUIRED_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.freebusy",
];

Deno.serve(safe(async (req) => {
  const user = await requireUser(req);

  const refresh_token = requireString(await readJson(req), "refresh_token");

  // Prove the token works with our OAuth client before storing it. A random string, or a token
  // from another OAuth client, fails here. Approval stays manual, so a junk counselors row is harmless.
  // The account is read from Google's answer for THIS token, never from the Supabase login, which
  // could be a different Google account than the one that granted the token.
  let accountId: string | null;
  let scope: string | undefined;
  try {
    ({ accountId, scope } = await getGoogleAccess(refresh_token));
  } catch (error) {
    if (error instanceof GoogleTokenError) throw new HttpError(400, "That Google token is not valid");
    throw error;
  }
  if (!accountId) {
    throw new HttpError(400, "Google did not say which account this token belongs to. Reconnect and include the openid permission.");
  }

  // The counselor can untick a permission on Google's screen. Without both calendar permissions,
  // availability checks and bookings would fail later, so refuse to mark them connected now.
  const granted = (scope ?? "").split(" ");
  if (!REQUIRED_SCOPES.every((s) => granted.includes(s))) {
    throw new HttpError(400, "Google did not grant calendar access. Reconnect and allow both calendar permissions.");
  }

  const admin = adminClient();

  const { error: counselorError } = await admin
    .from("counselors")
    .upsert({ id: user.id }, { onConflict: "id", ignoreDuplicates: true });
  if (counselorError) {
    console.error("counselors upsert failed:", counselorError);
    throw new HttpError(500, "Failed to save calendar connection");
  }

  const { error: tokenError } = await admin
    .from("counselor_tokens")
    .upsert(
      // calendar_id: which Google account this token belongs to, so a later reconnect with a DIFFERENT
      // account is never mistaken for "the counselor deleted every event".
      { counselor_id: user.id, refresh_token, calendar_id: accountId },
      { onConflict: "counselor_id" },
    );
  if (tokenError) {
    console.error("counselor_tokens upsert failed:", tokenError);
    throw new HttpError(500, "Failed to save calendar connection");
  }

  // Flip the flag last so a failed token write never leaves a counselor "connected" without credentials.
  const { error: flagError } = await admin.from("counselors").update({ calendar_connected: true }).eq("id", user.id);
  if (flagError) {
    console.error("calendar_connected update failed:", flagError);
    throw new HttpError(500, "Failed to save calendar connection");
  }

  return json({ ok: true });
}));
