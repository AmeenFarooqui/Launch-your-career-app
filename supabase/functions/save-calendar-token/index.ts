// supabase/functions/save-calendar-token/index.ts
import { getAccessToken, GoogleTokenError } from "../_shared/google-calendar.ts";
import { HttpError, json, readJson, requireString, safe } from "../_shared/http.ts";
import { adminClient, requireUser } from "../_shared/auth.ts";

Deno.serve(safe(async (req) => {
  const user = await requireUser(req);

  // Only someone who signed in with Google (the portal flow) can be a counselor.
  const providers: string[] = user.app_metadata?.providers ?? [];
  if (!providers.includes("google")) throw new HttpError(403, "Sign in with Google to connect a calendar");

  const refresh_token = requireString(await readJson(req), "refresh_token");

  // Prove the token works with our OAuth client before storing it.
  try {
    await getAccessToken(refresh_token);
  } catch (error) {
    if (error instanceof GoogleTokenError) throw new HttpError(400, "That Google token is not valid");
    throw error;
  }

  const admin = adminClient();

  const { error: counselorError } = await admin
    .from("counselors")
    .upsert({ id: user.id, calendar_connected: true }, { onConflict: "id" });
  if (counselorError) {
    console.error("counselors upsert failed:", counselorError);
    throw new HttpError(500, "Failed to save calendar connection");
  }

  const { error: tokenError } = await admin
    .from("counselor_tokens")
    .upsert({ counselor_id: user.id, refresh_token }, { onConflict: "counselor_id" });
  if (tokenError) {
    console.error("counselor_tokens upsert failed:", tokenError);
    throw new HttpError(500, "Failed to save calendar connection");
  }

  return json({ ok: true });
}));
