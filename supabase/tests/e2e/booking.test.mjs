// End-to-end booking tests: real Edge Functions + real local database + a fake Google.
// Needs (all local):  npx supabase start
//                     npx supabase functions serve --env-file supabase/tests/e2e/e2e.env
// Run:                node supabase/tests/e2e/booking.test.mjs
import { spawnSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import { startFakeGoogle } from "./fake-google.mjs";

const status = spawnSync("npx", ["supabase", "status", "-o", "json"], { encoding: "utf8", shell: true });
const env = JSON.parse(status.stdout.slice(status.stdout.indexOf("{")));
const API = env.API_URL;
const admin = createClient(API, env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const google = await startFakeGoogle();
const gstate = async () => (await fetch("http://127.0.0.1:54399/__state")).json();
const gpost = (p, b = {}) => fetch(`http://127.0.0.1:54399${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });

async function call(fn, body, token) {
  const res = await fetch(`${API}/functions/v1/${fn}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty body */ }
  return { status: res.status, body: json };
}

const failures = [];
let n = 0;
async function test(name, fn) {
  n++;
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`FAIL  ${name}\n      ${e.message}`);
  }
}
const eq = (a, b, msg) => { if (a !== b) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (c, msg) => { if (!c) throw new Error(msg); };

// ---------- setup ----------
const hours = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [["06:00", "22:00"]]]));
async function cleanUsers() {
  const { data } = await admin.auth.admin.listUsers({ perPage: 200 });
  for (const u of data.users) if (u.email?.startsWith("e2e-") || u.is_anonymous) await admin.auth.admin.deleteUser(u.id);
}
await cleanUsers();
await gpost("/__reset");

const { data: cu } = await admin.auth.admin.createUser({ email: "e2e-counselor@example.com", email_confirm: true });
const COUNSELOR = cu.user.id;
await admin.from("counselors").upsert({ id: COUNSELOR, name: "E2E", timezone: "America/Chicago", working_hours: hours, allowed_durations: [30, 60], approved: true, calendar_connected: true });
await admin.from("counselor_tokens").upsert({ counselor_id: COUNSELOR, refresh_token: "good" });

const studentClient = createClient(API, env.ANON_KEY, { auth: { persistSession: false } });
const { data: su } = await studentClient.auth.signInAnonymously();
const STUDENT = su.user.id;
const TOKEN = su.session.access_token;
await studentClient.from("profiles").update({ email: "student@example.com", guardian_email: "guardian@example.com" }).eq("id", STUDENT);

const dayOf = (iso) => iso.slice(0, 10);
const pickOnDistinctDays = (slots, count) => {
  const seen = new Set();
  return slots.filter((s) => (seen.has(dayOf(s)) ? false : seen.add(dayOf(s)))).slice(0, count);
};
const bookings = async () => (await admin.from("bookings").select("*").eq("counselor_id", COUNSELOR).order("start_time")).data;

// ---------- tests ----------
let slots30 = [];
const made = [];

try {
  await test("a request without a login is refused", async () => {
    eq((await call("get-availability", { counselor_id: COUNSELOR, duration_minutes: 30 })).status, 401, "status");
  });

  await test("get-availability rejects a bad body with 400 JSON", async () => {
    const r = await call("get-availability", { counselor_id: COUNSELOR, duration_minutes: "30" }, TOKEN);
    eq(r.status, 400, "status");
    ok(r.body?.error, "error message present");
  });

  await test("get-availability rejects a duration the counselor does not offer", async () => {
    eq((await call("get-availability", { counselor_id: COUNSELOR, duration_minutes: 90 }, TOKEN)).status, 400, "status");
  });

  await test("get-availability returns future slots on the 30 minute grid", async () => {
    const r = await call("get-availability", { counselor_id: COUNSELOR, duration_minutes: 30 }, TOKEN);
    eq(r.status, 200, "status");
    slots30 = r.body.slots;
    ok(slots30.length > 20, `expected many slots, got ${slots30.length}`);
    ok(slots30.every((s) => new Date(s).getTime() - Date.now() >= 2 * 3600 * 1000), "all slots at least 2 hours away");
    ok(slots30.every((s) => new Date(s).getUTCMinutes() % 30 === 0), "slots on the half hour");
  });

  await test("a busy block on the counselor's calendar removes those slots", async () => {
    const victim = slots30[5];
    await gpost("/__busy", { busy: [{ start: victim, end: new Date(new Date(victim).getTime() + 30 * 60000).toISOString() }] });
    const r = await call("get-availability", { counselor_id: COUNSELOR, duration_minutes: 30 }, TOKEN);
    ok(!r.body.slots.includes(victim), "busy slot removed");
    const c = await call("create-booking", { counselor_id: COUNSELOR, start_time: victim, duration_minutes: 30 }, TOKEN);
    eq(c.status, 409, "booking a busy slot");
    await gpost("/__busy", { busy: [] });
  });

  await test("create-booking works and sends the right invite", async () => {
    const [first] = pickOnDistinctDays(slots30, 1);
    const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: first, duration_minutes: 30 }, TOKEN);
    eq(r.status, 200, `status (${JSON.stringify(r.body)})`);
    made.push(r.body.booking);
    eq(r.body.booking.status, "confirmed", "booking status");
    ok(r.body.booking.meet_link?.startsWith("https://meet.example/"), "meet link stored");
    const ev = (await gstate()).events.find((e) => e.id === r.body.booking.google_event_id);
    ok(ev, "calendar event created");
    eq(ev.guestsCanInviteOthers, false, "guests cannot invite others");
    eq(ev.attendees.map((a) => a.email).join(","), "student@example.com,guardian@example.com", "attendees");
    eq(ev.query.sendUpdates, "all", "sendUpdates");
  });

  await test("booking the same slot again is refused with 409 and leaves no stray invite", async () => {
    const before = (await gstate()).events.filter((e) => !e.deleted).length;
    const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: made[0].start_time, duration_minutes: 30 }, TOKEN);
    eq(r.status, 409, "status");
    eq((await gstate()).events.filter((e) => !e.deleted).length, before, "active calendar events");
  });

  await test("a slot touching an existing booking (inside the 15 minute gap) is refused", async () => {
    const touching = new Date(new Date(made[0].end_time).getTime()).toISOString();
    eq((await call("create-booking", { counselor_id: COUNSELOR, start_time: touching, duration_minutes: 30 }, TOKEN)).status, 409, "status");
  });

  await test("the fourth upcoming booking is refused with 429", async () => {
    const days = pickOnDistinctDays(slots30, 4);
    for (const s of days.slice(1, 3)) {
      const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: s, duration_minutes: 30 }, TOKEN);
      eq(r.status, 200, `booking ${s}: ${JSON.stringify(r.body)}`);
      made.push(r.body.booking);
    }
    const before = (await gstate()).events.filter((e) => !e.deleted).length;
    const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: days[3], duration_minutes: 30 }, TOKEN);
    eq(r.status, 429, "status");
    eq((await gstate()).events.filter((e) => !e.deleted).length, before, "no invite for a refused booking");
  });

  await test("cancel-booking cancels the row and deletes the calendar event", async () => {
    const victim = made[2];
    const r = await call("cancel-booking", { booking_id: victim.id }, TOKEN);
    eq(r.status, 200, `status (${JSON.stringify(r.body)})`);
    eq((await admin.from("bookings").select("status").eq("id", victim.id).single()).data.status, "cancelled", "row status");
    ok((await gstate()).events.find((e) => e.id === victim.google_event_id).deleted, "calendar event deleted");
  });

  await test("another user cannot cancel or reschedule my booking", async () => {
    const other = createClient(API, env.ANON_KEY, { auth: { persistSession: false } });
    const { data } = await other.auth.signInAnonymously();
    const t = data.session.access_token;
    eq((await call("cancel-booking", { booking_id: made[0].id }, t)).status, 403, "cancel");
    eq((await call("reschedule-booking", { booking_id: made[0].id, new_start_time: slots30[40], new_duration_minutes: 30 }, t)).status, 404, "reschedule");
  });

  await test("reschedule-booking moves the row and the calendar event, and can change the duration", async () => {
    const r60 = await call("get-availability", { counselor_id: COUNSELOR, duration_minutes: 60 }, TOKEN);
    const target = r60.body.slots.at(-1);
    const r = await call("reschedule-booking", { booking_id: made[0].id, new_start_time: target, new_duration_minutes: 60 }, TOKEN);
    eq(r.status, 200, `status (${JSON.stringify(r.body)})`);
    const row = (await admin.from("bookings").select("*").eq("id", made[0].id).single()).data;
    eq(new Date(row.start_time).toISOString(), target, "row start");
    eq((new Date(row.end_time) - new Date(row.start_time)) / 60000, 60, "row duration");
    const ev = (await gstate()).events.find((e) => e.id === made[0].google_event_id);
    eq(new Date(ev.start.dateTime).toISOString(), target, "calendar start");
  });

  const syncWorker = (token = env.SERVICE_ROLE_KEY) => call("sync-calendar", {}, token);
  const rowOf = async (id) => (await admin.from("bookings").select("*").eq("id", id).single()).data;
  const eventOf = async (eventId) => (await gstate()).events.find((e) => e.id === eventId);

  await test("the sync worker refuses callers that are not the service role", async () => {
    eq((await syncWorker(TOKEN)).status, 403, "student");
  });

  await test("a Google failure on reschedule still moves the booking; the worker later applies the LATEST time", async () => {
    const r60 = await call("get-availability", { counselor_id: COUNSELOR, duration_minutes: 60 }, TOKEN);
    const first = r60.body.slots.at(-4);
    const latest = r60.body.slots.at(-6);
    await gpost("/__fail", { patch: true });
    const a = await call("reschedule-booking", { booking_id: made[0].id, new_start_time: first, new_duration_minutes: 60 }, TOKEN);
    eq(a.status, 200, `first reschedule (${JSON.stringify(a.body)})`);
    eq(a.body.sync_status, "pending", "reported as pending, not silently fine");
    const b = await call("reschedule-booking", { booking_id: made[0].id, new_start_time: latest, new_duration_minutes: 60 }, TOKEN);
    eq(b.status, 200, `second reschedule (${JSON.stringify(b.body)})`);
    const row = await rowOf(made[0].id);
    eq(new Date(row.start_time).toISOString(), latest, "database already has the newest time");
    eq(row.sync_status, "pending", "row pending");
    ok(new Date((await eventOf(made[0].google_event_id)).start.dateTime).toISOString() !== latest, "calendar still old while Google is down");
    await gpost("/__fail", { patch: false });
    const w = await syncWorker();
    eq(w.status, 200, `worker (${JSON.stringify(w.body)})`);
    ok(w.body.synced >= 1, "worker synced the booking");
    eq(new Date((await eventOf(made[0].google_event_id)).start.dateTime).toISOString(), latest, "calendar now has the newest time");
    eq((await rowOf(made[0].id)).sync_status, "synced", "row synced");
  });

  await test("cancelling while Google is down cancels in the database at once; the worker removes the event later", async () => {
    const victim = made[1];
    await gpost("/__fail", { delete: true });
    const r = await call("cancel-booking", { booking_id: victim.id }, TOKEN);
    eq(r.status, 200, `status (${JSON.stringify(r.body)})`);
    eq(r.body.sync_status, "pending", "reported as pending");
    const row = await rowOf(victim.id);
    eq(row.status, "cancelled", "row cancelled");
    eq(row.sync_status, "pending", "row pending");
    ok(!(await eventOf(victim.google_event_id)).deleted, "event still there while Google is down");
    await gpost("/__fail", { delete: false });
    ok((await syncWorker()).body.synced >= 1, "worker synced");
    ok((await eventOf(victim.google_event_id)).deleted, "event deleted by the worker");
    eq((await rowOf(victim.id)).sync_status, "synced", "row synced");
  });

  await test("a booking made before Google finished the Meet link gets the link from the worker", async () => {
    await gpost("/__fail", { conference: true });
    const day = pickOnDistinctDays(slots30, 4)[3];
    const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: day, duration_minutes: 30 }, TOKEN);
    eq(r.status, 200, `status (${JSON.stringify(r.body)})`);
    eq(r.body.booking.meet_link, null, "no link yet");
    eq((await rowOf(r.body.booking.id)).sync_status, "pending", "row pending");
    await gpost("/__fail", { conference: false });
    ok((await syncWorker()).body.synced >= 1, "worker synced");
    const row = await rowOf(r.body.booking.id);
    ok(row.meet_link?.startsWith("https://meet.example/"), "link stored");
    eq(row.sync_status, "synced", "row synced");
  });

  await test("a Google failure while reading the calendar offers nothing and books nothing", async () => {
    await gpost("/__fail", { freebusy: true });
    const before = (await bookings()).length;
    eq((await call("get-availability", { counselor_id: COUNSELOR, duration_minutes: 30 }, TOKEN)).status, 500, "availability");
    const days = pickOnDistinctDays(slots30, 4);
    eq((await call("create-booking", { counselor_id: COUNSELOR, start_time: days[3], duration_minutes: 30 }, TOKEN)).status, 500, "booking");
    eq((await bookings()).length, before, "bookings unchanged");
    await gpost("/__fail", { freebusy: false });
  });

  await test("deactivate-counselor cancels upcoming bookings and blocks new ones", async () => {
    const activeBefore = (await bookings()).filter((b) => b.status === "confirmed" && new Date(b.start_time) > new Date()).length;
    const r = await call("deactivate-counselor", { counselor_id: COUNSELOR }, env.SERVICE_ROLE_KEY);
    eq(r.status, 200, `status (${JSON.stringify(r.body)})`);
    eq(r.body.cancelled, activeBefore, "cancelled count");
    ok(activeBefore >= 2, "there were bookings to cancel");
    ok((await bookings()).every((b) => b.status === "cancelled"), "all bookings cancelled");
    const g = await gstate();
    ok(g.events.every((e) => e.deleted), "all calendar events deleted");
    const days = pickOnDistinctDays(slots30, 1);
    eq((await call("create-booking", { counselor_id: COUNSELOR, start_time: days[0], duration_minutes: 30 }, TOKEN)).status, 404, "booking after deactivation");
    eq((await call("deactivate-counselor", { counselor_id: COUNSELOR }, TOKEN)).status, 403, "students cannot deactivate");
  });

  await test("a revoked Google token marks the counselor disconnected", async () => {
    await admin.from("counselors").update({ approved: true, calendar_connected: true }).eq("id", COUNSELOR);
    await admin.from("counselor_tokens").update({ refresh_token: "dead" }).eq("counselor_id", COUNSELOR);
    const r = await call("get-availability", { counselor_id: COUNSELOR, duration_minutes: 30 }, TOKEN);
    eq(r.status, 200, "status");
    eq(r.body.slots.length, 0, "no slots");
    eq((await admin.from("counselors").select("calendar_connected").eq("id", COUNSELOR).single()).data.calendar_connected, false, "flag");
  });

  await test("save-calendar-token rejects a bad token and stores a good one", async () => {
    const bad = await call("save-calendar-token", { refresh_token: "dead" }, TOKEN);
    eq(bad.status, 400, "bad token");
    const good = await call("save-calendar-token", { refresh_token: "good-2" }, TOKEN);
    eq(good.status, 200, `good token (${JSON.stringify(good.body)})`);
    const row = (await admin.from("counselors").select("calendar_connected").eq("id", STUDENT).single()).data;
    eq(row.calendar_connected, true, "flag set after token saved");
    eq((await admin.from("counselor_tokens").select("refresh_token").eq("counselor_id", STUDENT).single()).data.refresh_token, "good-2", "token stored");
  });
} finally {
  await cleanUsers();
  google.close();
}

console.log(failures.length ? `\n${failures.length} of ${n} failed` : `\nall ${n} end-to-end checks passed`);
process.exit(failures.length ? 1 : 0);
