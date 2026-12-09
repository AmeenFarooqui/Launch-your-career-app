// Tests the lifecycle VERIFIER itself against the fake Google:
//   a correct run must pass; a wrong event time must fail; a booking that never finishes syncing must fail.
// Needs the same local setup as booking.test.mjs (supabase start + functions serve --env-file e2e.env).
//   node supabase/tests/e2e/lifecycle-verifier.test.mjs
import { spawn, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { startFakeGoogle } from "./fake-google.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const status = spawnSync("npx", ["supabase", "status", "-o", "json"], { encoding: "utf8", shell: true });
const env = JSON.parse(status.stdout.slice(status.stdout.indexOf("{")));
const admin = createClient(env.API_URL, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const google = await startFakeGoogle();
const gpost = (p, b = {}) => fetch(`http://127.0.0.1:54399${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });

const RUN = Date.now().toString(36);
const created = [];
const hours = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [["06:00", "22:00"]]]));
const { data: cu, error } = await admin.auth.admin.createUser({ email: `e2e-${RUN}-lifecycle-counselor@example.com`, email_confirm: true });
if (error) throw new Error(error.message);
created.push(cu.user.id);
const COUNSELOR = cu.user.id;
await admin.from("counselors").upsert({ id: COUNSELOR, name: "E2E", timezone: "America/Chicago", working_hours: hours, allowed_durations: [30, 60], approved: true, calendar_connected: true });
await admin.from("counselor_tokens").upsert({ counselor_id: COUNSELOR, refresh_token: "good" });

// Async on purpose: the fake Google runs inside THIS process, so a blocking spawn would freeze it
// and the Edge Functions' calls to it would time out.
function runVerifier(extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(here, "..", "verify-booking-lifecycle.mjs")], {
      env: {
        ...process.env,
        SUPABASE_URL: env.API_URL,
        SUPABASE_ANON_KEY: env.ANON_KEY,
        SUPABASE_SERVICE_ROLE_KEY: env.SERVICE_ROLE_KEY,
        TEST_COUNSELOR_ID: COUNSELOR,
        STUDENT_EMAIL: "student@example.com",
        GUARDIAN_EMAIL: "guardian@example.com",
        GOOGLE_CLIENT_ID: "e2e",
        GOOGLE_CLIENT_SECRET: "e2e",
        GOOGLE_REFRESH_TOKEN: "good",
        GOOGLE_TOKEN_URL: "http://127.0.0.1:54399/token",
        GOOGLE_CALENDAR_API: "http://127.0.0.1:54399/calendar/v3",
        SYNC_WAIT_MS: "8000",
        ...extraEnv,
      },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out }));
  });
}async function resetScenario() {
  await gpost("/__reset");
  await admin.from("bookings").delete().eq("counselor_id", COUNSELOR);
  await admin.from("counselor_tokens").update({ refresh_token: "good" }).eq("counselor_id", COUNSELOR);
}

const failures = [];
async function scenario(name, setup, expectCode, expectText, extraEnv = {}) {
  await resetScenario();
  await setup();
  const { code, out } = await runVerifier(extraEnv);
  const good = expectCode === 0 ? code === 0 : code !== 0 && code !== 2;
  const textOk = [].concat(expectText ?? []).every((t) => out.includes(t));
  if (good && textOk) {
    console.log(`PASS  ${name}`);
  } else {
    failures.push(name);
    console.log(`FAIL  ${name}\n      exit code ${code}, wanted ${expectCode === 0 ? "0" : "non-zero"}${expectText ? `, output containing "${expectText}"` : ""}\n${out.split("\n").slice(-12).join("\n")}`);
  }
}

try {
  await scenario("a correct lifecycle passes", async () => {}, 0, "LIFECYCLE CHECK PASSED");
  await scenario("an event moved to the WRONG time is caught", () => gpost("/__fail", { corruptPatchMs: 3_600_000 }), 1, "event start time");
  await scenario("a booking that never finishes syncing times out and fails", () => gpost("/__fail", { conference: true }), 1, "Timed out");
  await scenario("the two-account run passes", async () => {}, 0, "Two-account run", { GOOGLE_REFRESH_TOKEN_B: "other" });
  // Fails just after the switch to B, so the verifier must put account A back before exiting.
  // Google goes down right after B is granted, so B is stored and the next step fails with no Google
  // to ask: the verifier must still put A back, exactly as stored (not re-derived from Google).
  await scenario(
    "a failure after B is stored, during a Google outage, still reconnects A",
    () => admin.from("counselor_tokens").update({ calendar_id: "a-as-stored" }).eq("counselor_id", COUNSELOR),
    1,
    ["Timed out", "flag the booking as unverifiable", "(account A was reconnected)"],
    { GOOGLE_REFRESH_TOKEN_B: "other-then-outage" },
  );
  const { data: tok } = await admin.from("counselor_tokens").select("refresh_token, calendar_id").eq("counselor_id", COUNSELOR).single();
  if (tok.refresh_token !== "good" || tok.calendar_id !== "a-as-stored") { failures.push("restore"); console.log(`FAIL  account A's row was not restored as stored: ${JSON.stringify(tok)}`); } else console.log("PASS  account A's row was restored exactly as stored");
} finally {
  await resetScenario();
  for (const id of created) await admin.auth.admin.deleteUser(id);
  google.close();
}

console.log(failures.length ? `\n${failures.length} verifier scenario(s) failed` : "\nthe lifecycle verifier catches what it should");
process.exit(failures.length ? 1 : 0);