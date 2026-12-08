import { timingSafeEqual } from "node:crypto";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.116.0";
import { HttpError } from "./http.ts";

export function adminClient() {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
}

// Only the service-role key may call internal functions (webhooks, the sync worker, operators).
export function requireServiceRole(req: Request) {
  const given = new TextEncoder().encode(req.headers.get("Authorization") ?? "");
  const expected = new TextEncoder().encode(`Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new HttpError(403, "Not authorized");
  }
}

// Resolves the calling user from the Authorization header or throws a 401.
export async function requireUser(req: Request) {
  const client = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) throw new HttpError(401, "Not authenticated");
  return data.user;
}
