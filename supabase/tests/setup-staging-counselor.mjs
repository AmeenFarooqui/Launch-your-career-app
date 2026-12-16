// One-time setup of a dedicated TEST counselor on staging, for verify-booking-lifecycle.mjs.
//   node --env-file=.env.staging supabase/tests/setup-staging-counselor.mjs
// Signs in as a fresh anonymous user (the counselor identity), saves Google account A's refresh
// token through the real save-calendar-token function (so the token is validated with Google and
// the account is recorded), then approves the counselor with the service role. Writes
// TEST_COUNSELOR_ID into .env.staging. Never prints a token.
import { readFileSync, writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const need = (k) => {
  const v = process.env[k];
  if (!v) { console.error(`Missing ${k}`); process.exit(2); }
  return v;
};
const URL_ = need("SUPABASE_URL");
const ANON = need("SUPABASE_ANON_KEY");
const SERVICE = need("SUPABASE_SERVICE_ROLE_KEY");
const TOKEN_A = need("GOOGLE_REFRESH_TOKEN");
if (process.env.TEST_COUNSELOR_ID) {
  console.error("TEST_COUNSELOR_ID is already set; remove that line from .env.staging to create a new test counselor.");
  process.exit(2);
}

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const anon = createClient(URL_, ANON, opts);
const admin = createClient(URL_, SERVICE, opts);

const { data: sess, error: signInError } = await anon.auth.signInAnonymously();
if (signInError) { console.error("Anonymous sign-in failed:", signInError.message); process.exit(1); }
const id = sess.user.id;

const res = await fetch(`${URL_}/functions/v1/save-calendar-token`, {
  method: "POST",
  headers: { "Content-Type": "application/json", apikey: ANON, Authorization: `Bearer ${sess.session.access_token}` },
  body: JSON.stringify({ refresh_token: TOKEN_A }),
});
const body = await res.text();
if (!res.ok) { console.error(`save-calendar-token failed (${res.status}): ${body}`); process.exit(1); }

const hours = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [["06:00", "22:00"]]]));
const { error: upError } = await admin.from("counselors").update({
  name: "Staging Test Counselor",
  bio: "Dedicated staging test account. Not a real person.",
  timezone: "America/Chicago",
  working_hours: hours,
  allowed_durations: [30, 60],
  approved: true,
}).eq("id", id);
if (upError) { console.error("Approving the counselor failed:", upError.message); process.exit(1); }

const { data: row } = await admin.from("counselors").select("approved, calendar_connected").eq("id", id).single();
console.log(`Counselor ${id}: approved=${row.approved}, calendar_connected=${row.calendar_connected}`);

const envText = readFileSync(".env.staging", "utf8");
writeFileSync(".env.staging", envText.replace(/\s*$/, "\n") + `TEST_COUNSELOR_ID=${id}\n`);
console.log("Wrote TEST_COUNSELOR_ID to .env.staging");
