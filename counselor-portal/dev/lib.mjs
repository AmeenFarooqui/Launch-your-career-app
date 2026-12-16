// Shared helpers for the portal's browser checks. Everything runs against the LOCAL Supabase stack only.
import { execSync } from "node:child_process";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { extname, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createClient } from "@supabase/supabase-js";

const here = dirname(fileURLToPath(import.meta.url));
export const LOCAL_DIR = join(here, ".local"); // git-ignored: holds the seeded sessions
const publicDir = join(here, "..", "public");

// Reads the local stack's URL and keys from `supabase status`. Nothing is printed or stored.
export function localEnv() {
  const out = execSync("npx supabase status -o env", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const get = (k) => new RegExp(`^${k}="?([^"\\r\\n]*)"?`, "m").exec(out)?.[1];
  const env = { url: get("API_URL"), pub: get("PUBLISHABLE_KEY"), secret: get("SECRET_KEY") };
  if (!env.url || !env.pub || !env.secret) throw new Error("Local Supabase is not running. Run `npx supabase start` first.");
  return env;
}

// Playwright is not a dependency of this repo. Point PLAYWRIGHT_DIR at any folder that has
// node_modules/playwright (and its browsers installed), or install it where Node can find it.
export async function loadPlaywright() {
  if (process.env.PLAYWRIGHT_DIR) return createRequire(join(process.env.PLAYWRIGHT_DIR, "package.json"))("playwright");
  return (await import("playwright")).default;
}

// Serves public/ but answers /config.js with the LOCAL stack, so the real config.js (staging values) is never touched.
export function startServer(env, port = 3001) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json" };
  const server = createServer(async (req, res) => {
    const p = new URL(req.url, "http://x").pathname;
    if (p === "/config.js") {
      res.writeHead(200, { "content-type": "text/javascript" });
      return res.end(`export const SUPABASE_URL = ${JSON.stringify(env.url)};\nexport const SUPABASE_ANON_KEY = ${JSON.stringify(env.pub)};\n`);
    }
    const f = p === "/sessions.json" ? join(LOCAL_DIR, "sessions.json") : p === "/harness.html" ? join(here, "harness.html") : join(publicDir, p === "/" ? "index.html" : p);
    try { const b = await readFile(f); res.writeHead(200, { "content-type": types[extname(f)] ?? "application/octet-stream" }); res.end(b); }
    catch { res.writeHead(404); res.end("not found"); }
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

const must = (r, what) => { if (r.error) throw new Error(`${what}: ${r.error.message}`); return r; };

// Four counselors and five sessions, all fresh (times are relative to now):
//   a: approved, set up, London time, 5 sessions    b: connected but not set up (the form)
//   c: set up, awaiting approval                    d: approved but the calendar is disconnected (the banner)
//   f: a second not-set-up counselor (used by the photo-retry check)
//   e: signed in with no counselor row yet (the "connect your calendar" card)
export async function seed(env) {
  const admin = createClient(env.url, env.secret);
  const anon = async () => { const { data, error } = await createClient(env.url, env.pub).auth.signInAnonymously(); if (error) throw error; return data.session; };
  const hours = { mon: [["09:00", "17:00"]], tue: [["09:00", "17:00"]], wed: [["10:00", "15:00"]], thu: [["09:00", "17:00"]], fri: [["09:00", "12:00"]] };
  const [a, b, c, d, e, f] = [await anon(), await anon(), await anon(), await anon(), await anon(), await anon()];
  must(await admin.from("counselors").upsert({ id: a.user.id, name: "Maya Okafor", bio: "Former admissions officer. I help students shape their college and career plans.", timezone: "Europe/London", working_hours: hours, allowed_durations: [30, 60, 90, 120], approved: true, calendar_connected: true }), "counselor a");
  must(await admin.from("counselors").upsert({ id: b.user.id, calendar_connected: true }), "counselor b");
  must(await admin.from("counselors").upsert({ id: f.user.id, calendar_connected: true }), "counselor f");
  must(await admin.from("counselors").upsert({ id: c.user.id, name: "Dev Patel", bio: "Engineering mentor.", timezone: "America/Chicago", working_hours: hours, allowed_durations: [60], approved: false, calendar_connected: true }), "counselor c");
  must(await admin.from("counselors").upsert({ id: d.user.id, name: "Lena Fischer", bio: "Career coach.", timezone: "Europe/Berlin", working_hours: hours, allowed_durations: [60], approved: true, calendar_connected: false }), "counselor d");

  const names = ["Sam Rivera", "Jordan Lee", "Priya Nair", "Alexandria Montgomery-Featherstonehaugh", null];
  const students = [];
  for (const [i, name] of names.entries()) {
    const u = must(await admin.auth.admin.createUser({ email: `harness-student-${Date.now()}-${i}@example.com`, email_confirm: true }), "student").data.user;
    if (name) must(await admin.from("profiles").update({ name }).eq("id", u.id), "student name");
    students.push(u.id);
  }
  const MIN = 60000, DAY = 24 * 60 * MIN, now = Date.now();
  const rows = [
    { s: 0, from: 30 * MIN, len: 30, link: "https://meet.google.com/abc-defg-hij" },   // under an hour: Cancel disabled
    { s: 1, from: 3 * 60 * MIN, len: 60, link: "https://meet.google.com/klm-nopq-rst" },
    { s: 2, from: DAY + 2 * 60 * MIN, len: 90, link: null },                          // sync pending: no Join
    { s: 3, from: 2 * DAY, len: 120, link: "https://meet.google.com/uvw-xyza-bcd" },  // long name
    { s: 4, from: 9 * DAY, len: 30, link: "https://meet.google.com/efg-hijk-lmn" },   // no name
  ];
  for (const [i, r] of rows.entries()) {
    must(await admin.from("bookings").insert({ student_id: students[r.s], counselor_id: a.user.id, start_time: new Date(now + r.from).toISOString(), end_time: new Date(now + r.from + r.len * MIN).toISOString(), google_event_id: `harness-${Date.now()}-${i}`, status: "confirmed", meet_link: r.link }), `booking ${i}`);
  }
  const tok = (s) => ({ access_token: s.access_token, refresh_token: s.refresh_token });
  await mkdir(LOCAL_DIR, { recursive: true });
  await writeFile(join(LOCAL_DIR, "sessions.json"), JSON.stringify({ a: tok(a), b: tok(b), c: tok(c), d: tok(d), e: tok(e), f: tok(f) }));
}

// Opens the portal already signed in as one of the seeded counselors (a, b, c or d).
export async function openAs(browser, who, viewport = { width: 1280, height: 900 }) {
  const page = await browser.newPage({ viewport });
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) page.errors.push("console: " + m.text()); });
  await page.goto(`http://localhost:3001/harness.html?who=${who}`);
  await page.waitForURL("**/index.html");
  return page;
}
