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
// Every fixture is unique to this run and recorded, and teardown deletes ONLY those ids (plus
// leftovers of a crashed earlier run, which always carry the e2e- email prefix). Nothing else in the
// local database is ever touched.
const RUN = Date.now().toString(36);
const PASSWORD = "e2e-Password-123!";
const created = [];
async function makeUser(label) {
  const email = `e2e-${RUN}-${label}@example.com`;
  const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (error) throw new Error(`could not create ${label}: ${error.message}`);
  created.push(data.user.id);
  const client = createClient(API, env.ANON_KEY, { auth: { persistSession: false } });
  const { data: session, error: signInError } = await client.auth.signInWithPassword({ email, password: PASSWORD });
  if (signInError) throw new Error(`could not sign in ${label}: ${signInError.message}`);
  return { id: data.user.id, token: session.session.access_token, client };
}
async function cleanUsers() {
  for (const id of created) await admin.auth.admin.deleteUser(id);
  const { data } = await admin.auth.admin.listUsers({ perPage: 1000 });
  for (const u of data.users) if (u.email?.startsWith("e2e-")) await admin.auth.admin.deleteUser(u.id);
}
await cleanUsers(); // leftovers from a crashed run
created.length = 0;
await gpost("/__reset");

const counselorUser = await makeUser("counselor");
const COUNSELOR = counselorUser.id;
await admin.from("counselors").upsert({ id: COUNSELOR, name: "E2E", timezone: "America/Chicago", working_hours: hours, allowed_durations: [30, 60], approved: true, calendar_connected: true });
await admin.from("counselor_tokens").upsert({ counselor_id: COUNSELOR, refresh_token: "good", calendar_id: "cal-e2e" });

const studentUser = await makeUser("student");
const STUDENT = studentUser.id;
const TOKEN = studentUser.token;
await studentUser.client.from("profiles").update({ email: "student@example.com", guardian_email: "guardian@example.com" }).eq("id", STUDENT);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The COUNSELOR's calendar day: UTC dates put 23:30 and 00:00 UTC on "different days" though they are
// 30 minutes apart on the same Chicago evening, and the 15 minute buffer refuses the second.
const dayOf = (iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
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
    const t = (await makeUser("intruder")).token;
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
  const dueNow = (id) => admin.from("bookings").update({ sync_next_at: new Date().toISOString() }).eq("id", id);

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

  await test("a slow Google write cannot be overtaken by a newer one, and the booking ends at the newest time", async () => {
    const r60 = await call("get-availability", { counselor_id: COUNSELOR, duration_minutes: 60 }, TOKEN);
    const older = r60.body.slots.at(-9);
    const newer = r60.body.slots.at(-12);
    await gpost("/__fail", { delayNextPatchMs: 1500 }); // the FIRST patch (the older change) is slow but inside the client timeout
    const slowRequest = call("reschedule-booking", { booking_id: made[0].id, new_start_time: older, new_duration_minutes: 60 }, TOKEN);
    await sleep(500);
    const fast = await call("reschedule-booking", { booking_id: made[0].id, new_start_time: newer, new_duration_minutes: 60 }, TOKEN);
    eq(fast.status, 200, `newer reschedule (${JSON.stringify(fast.body)})`);
    eq(fast.body.sync_status, "pending", "the newer request must not write to Google while the older one holds the lease");
    const slow = await slowRequest;
    eq(slow.status, 200, `older reschedule (${JSON.stringify(slow.body)})`);
    eq(slow.body.sync_status, "pending", "the older change must NOT claim to be in sync");
    // Google holds the older time (only the slow request wrote), but the database knows it is not final
    eq(new Date((await eventOf(made[0].google_event_id)).start.dateTime).toISOString(), older, "only the older write reached Google");
    const row = await rowOf(made[0].id);
    eq(new Date(row.start_time).toISOString(), newer, "database has the newer time");
    eq(row.sync_status, "pending", "booking re-queued");
    await dueNow(made[0].id);
    ok((await syncWorker()).body.synced >= 1, "worker repaired it");
    eq(new Date((await eventOf(made[0].google_event_id)).start.dateTime).toISOString(), newer, "calendar ends on the newer time");
    eq((await rowOf(made[0].id)).sync_status, "synced", "booking synced");
  });
  await test("a booking made before Google finished the Meet link gets the link from the worker", async () => {
    await gpost("/__fail", { conference: true });
    const day = pickOnDistinctDays(slots30, 4)[3];
    const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: day, duration_minutes: 30 }, TOKEN);
    eq(r.status, 200, `status (${JSON.stringify(r.body)})`);
    eq(r.body.booking.meet_link, null, "no link yet");
    eq((await rowOf(r.body.booking.id)).sync_status, "pending", "row pending");
    // rescheduling before the link exists must not make the booking look finished
    const moved = await call("reschedule-booking", { booking_id: r.body.booking.id, new_start_time: slots30.at(-3), new_duration_minutes: 30 }, TOKEN);
    eq(moved.status, 200, `reschedule (${JSON.stringify(moved.body)})`);
    eq(moved.body.sync_status, "pending", "still pending: no Meet link yet");
    eq((await rowOf(r.body.booking.id)).meet_link, null, "still no link");
    await gpost("/__fail", { conference: false });
    await dueNow(r.body.booking.id);
    ok((await syncWorker()).body.synced >= 1, "worker synced");
    const row = await rowOf(r.body.booking.id);
    ok(row.meet_link?.startsWith("https://meet.example/"), "link stored");
    eq(row.sync_status, "synced", "row synced");
  });

  await test("if Google cannot create the invite, the reservation is cancelled and the slot is freed", async () => {
    const day = pickOnDistinctDays(slots30, 7)[6];
    const activeBefore = (await bookings()).filter((b) => b.status === "confirmed").length;
    await gpost("/__fail", { create: true });
    const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: day, duration_minutes: 30 }, TOKEN);
    eq(r.status, 502, `status (${JSON.stringify(r.body)})`);
    await gpost("/__fail", { create: false });
    const row = (await bookings()).find((b) => new Date(b.start_time).toISOString() === day);
    eq(row.status, "cancelled", "reservation cancelled");
    eq((await bookings()).filter((b) => b.status === "confirmed").length, activeBefore, "no confirmed booking left behind");
    // the worker removes any half-created event by its known id; there is none here, which counts as done
    await dueNow(row.id);
    ok((await syncWorker()).body.synced >= 1, "worker finished the cleanup");
    eq((await rowOf(row.id)).sync_status, "synced", "cleanup synced");
    // and the slot can be booked again
    const again = await call("create-booking", { counselor_id: COUNSELOR, start_time: day, duration_minutes: 30 }, TOKEN);
    eq(again.status, 200, `rebook (${JSON.stringify(again.body)})`);
    await call("cancel-booking", { booking_id: again.body.booking.id }, TOKEN);
  });

  await test("a write that lands AFTER its request timed out is rejected by Google (412) and cannot overwrite a newer one", async () => {
    const r60 = await call("get-availability", { counselor_id: COUNSELOR, duration_minutes: 60 }, TOKEN);
    const older = r60.body.slots.at(-24);
    const newer = r60.body.slots.at(-27);
    await gpost("/__fail", { delayNextPatchMs: 4500 }); // Google receives it, but only applies it after we gave up (2s)
    const a = await call("reschedule-booking", { booking_id: made[0].id, new_start_time: older, new_duration_minutes: 60 }, TOKEN);
    eq(a.status, 200, `older reschedule (${JSON.stringify(a.body)})`);
    eq(a.body.sync_status, "pending", "timed out, so it is reported pending");
    const b = await call("reschedule-booking", { booking_id: made[0].id, new_start_time: newer, new_duration_minutes: 60 }, TOKEN);
    eq(b.status, 200, `newer reschedule (${JSON.stringify(b.body)})`);
    eq(b.body.sync_status, "synced", "the lease was free again and the newer write went through");
    await sleep(3500); // now the old request finally reaches Google
    const ev = await eventOf(made[0].google_event_id);
    ok((ev.rejected ?? 0) >= 1, "Google rejected the late stale write");
    eq(new Date(ev.start.dateTime).toISOString(), newer, "the invite still has the newer time");
    const row = await rowOf(made[0].id);
    eq(new Date(row.start_time).toISOString(), newer, "database has the newer time");
    eq(row.sync_status, "synced", "booking synced");
  });
  await test("a create request that LOST its lease does not cancel the booking a new owner is finishing", async () => {
    const day = pickOnDistinctDays(slots30, 11)[10];
    await gpost("/__fail", { delayNextCreateMs: 3500 }); // longer than the 2s client timeout, so our create fails
    const inFlight = call("create-booking", { counselor_id: COUNSELOR, start_time: day, duration_minutes: 30 }, TOKEN);
    let row;
    for (let i = 0; i < 20 && !row; i++) {
      await sleep(100);
      row = (await bookings()).find((b) => new Date(b.start_time).toISOString() === day);
    }
    ok(row, "the reservation exists while the invite is being created");
    // the lease expires and recovery takes the booking over
    await admin.from("bookings").update({ sync_lease_until: new Date(Date.now() - 1000).toISOString() }).eq("id", row.id);
    const { data: newOwner } = await admin.rpc("acquire_sync_lease", { p_booking: row.id, p_seconds: 60 });
    ok(newOwner, "the new owner took the lease");
    const r = await inFlight; // our create times out and its failure handler runs
    eq(r.status, 200, `the booking is reported, not failed (${JSON.stringify(r.body)})`);
    const after = await rowOf(row.id);
    eq(after.status, "confirmed", "the booking was NOT cancelled");
    eq(after.sync_lease_id, newOwner, "the new owner's lease is untouched");
    await admin.rpc("release_sync_lease", { p_booking: row.id, p_lease: newOwner });
    await sleep(2000); // the slow invite finally lands at Google
    eq((await call("cancel-booking", { booking_id: row.id }, TOKEN)).status, 200, "clean up");
  });
  await test("if the worker already created the event, the original request adopts it instead of cancelling", async () => {
    const day = pickOnDistinctDays(slots30, 9)[8];
    await gpost("/__fail", { conflictNextCreate: true });
    const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: day, duration_minutes: 30 }, TOKEN);
    eq(r.status, 200, `status (${JSON.stringify(r.body)})`);
    const row = await rowOf(r.body.booking.id);
    eq(row.status, "confirmed", "booking stays confirmed");
    eq(row.sync_status, "synced", "synced");
    ok(row.meet_link?.startsWith("https://meet.example/"), "link taken from the existing event");
    eq((await gstate()).events.filter((e) => e.id === row.google_event_id).length, 1, "exactly one event");
    await call("cancel-booking", { booking_id: row.id }, TOKEN);
  });
  await test("the worker will not create an invite from recipients that were only back-filled (unconfirmed)", async () => {
    const day = pickOnDistinctDays(slots30, 10)[9];
    const eventId = "legacyrecipients" + RUN.replace(/[^0-9a-v]/g, "0");
    const end = new Date(new Date(day).getTime() + 30 * 60000).toISOString();
    const { data: reserved, error } = await admin.rpc("reserve_booking", {
      p_student: STUDENT, p_counselor: COUNSELOR, p_start: day, p_end: end, p_meet_link: null, p_event_id: eventId,
    });
    ok(!error, `reserve (${error?.message})`);
    await admin.from("booking_recipients").update({ confirmed: false }).eq("booking_id", reserved.id);
    await dueNow(reserved.id);
    eq((await syncWorker()).body.failed, 1, "worker refused");
    eq(await eventOf(eventId), undefined, "no invite was created");
    ok((await rowOf(reserved.id)).sync_error?.includes("unconfirmed"), "the reason is recorded for an operator");
    await call("cancel-booking", { booking_id: reserved.id }, TOKEN); // free the cap for the next test
    await dueNow(reserved.id);
    await syncWorker();
  });
  await test("a booking whose request died before creating the invite gets its event from the worker", async () => {
    const day = pickOnDistinctDays(slots30, 8)[7];
    const eventId = "crashrecovery" + RUN.replace(/[^0-9a-v]/g, "0");
    const end = new Date(new Date(day).getTime() + 30 * 60000).toISOString();
    // exactly what create-booking does first, then the process "dies" before calling Google
    const { data: reserved, error } = await admin.rpc("reserve_booking", {
      p_student: STUDENT, p_counselor: COUNSELOR, p_start: day, p_end: end, p_meet_link: null, p_event_id: eventId,
    });
    ok(!error, `reserve (${error?.message})`);
    eq(await eventOf(eventId), undefined, "no event exists yet");
    // the profile is edited after the reservation: the invite must still go to the reserved addresses
    await studentUser.client.from("profiles").update({ email: "changed@example.com", guardian_email: "stranger@example.com" }).eq("id", STUDENT);
    await dueNow(reserved.id);
    ok((await syncWorker()).body.synced >= 1, "worker created the event");
    const ev = await eventOf(eventId);
    ok(ev, "event now exists under the reserved id");
    eq(ev.attendees.map((a) => a.email).join(","), "student@example.com,guardian@example.com", "invite went to the addresses recorded at reservation, not the edited profile");
    await studentUser.client.from("profiles").update({ email: "student@example.com", guardian_email: "guardian@example.com" }).eq("id", STUDENT);
    eq(ev.guestsCanInviteOthers, false, "guests cannot invite others");
    const row = await rowOf(reserved.id);
    ok(row.meet_link?.startsWith("https://meet.example/"), "link stored");
    eq(row.sync_status, "synced", "synced");
  });
  await test("a Google failure while reading the calendar offers nothing and books nothing", async () => {
    // the student is at the 3-booking cap after the tests above; free one so this reaches the Google read
    const spare = (await bookings()).filter((b) => b.status === "confirmed").at(-1);
    eq((await call("cancel-booking", { booking_id: spare.id }, TOKEN)).status, 200, "free a slot under the cap");
    await gpost("/__fail", { freebusy: true });
    const before = (await bookings()).length;
    eq((await call("get-availability", { counselor_id: COUNSELOR, duration_minutes: 30 }, TOKEN)).status, 500, "availability");
    const days = pickOnDistinctDays(slots30, 4);
    eq((await call("create-booking", { counselor_id: COUNSELOR, start_time: days[3], duration_minutes: 30 }, TOKEN)).status, 500, "booking");
    eq((await bookings()).length, before, "bookings unchanged");
    await gpost("/__fail", { freebusy: false });
  });

  // ---- the counselor deletes a session from their own calendar by hand ----
  const bookSynced = async (dayIndex) => {
    const day = pickOnDistinctDays(slots30, dayIndex + 1)[dayIndex];
    const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: day, duration_minutes: 30 }, TOKEN);
    eq(r.status, 200, `create (${JSON.stringify(r.body)})`);
    const row = await rowOf(r.body.booking.id);
    eq(row.sync_status, "synced", "booking starts in sync");
    return { day, row };
  };
  const uncheck = (id) => admin.from("bookings").update({ calendar_checked_at: null }).eq("id", id);

  await test("an event the counselor deleted by hand cancels the booking, and the slot can be booked again", async () => {
    const { day, row } = await bookSynced(11);
    await gpost("/__manualDelete", { id: row.google_event_id });
    await uncheck(row.id);
    const w = await syncWorker();
    eq(w.status, 200, `worker (${JSON.stringify(w.body)})`);
    eq(w.body.verified.cancelled, 1, "the spot-check found it");
    const after = await rowOf(row.id);
    eq(after.status, "cancelled", "booking cancelled");
    eq(after.cancel_reason, "calendar_event_deleted", "reason recorded");
    eq(after.sync_status, "synced", "nothing left queued (a retry could recreate the deleted event)");
    const again = await call("create-booking", { counselor_id: COUNSELOR, start_time: day, duration_minutes: 30 }, TOKEN);
    eq(again.status, 200, `rebook (${JSON.stringify(again.body)})`);
    await call("cancel-booking", { booking_id: again.body.booking.id }, TOKEN);
  });

  await test("an event Google has purged completely also cancels the booking", async () => {
    const { row } = await bookSynced(11);
    await gpost("/__purge", { id: row.google_event_id });
    await uncheck(row.id);
    eq((await syncWorker()).body.verified.cancelled, 1, "found missing");
    eq((await rowOf(row.id)).status, "cancelled", "booking cancelled");
  });

  await test("a Google outage while checking NEVER cancels a booking", async () => {
    const { row } = await bookSynced(11);
    await gpost("/__fail", { get: true });
    await uncheck(row.id);
    const w = await syncWorker();
    await gpost("/__fail", { get: false });
    eq(w.body.verified.cancelled, 0, "nothing cancelled");
    ok(w.body.verified.failed >= 1, "the failed check was counted");
    const after = await rowOf(row.id);
    eq(after.status, "confirmed", "still confirmed");
    eq(after.cancel_reason, null, "no reason recorded");
    // and once Google is back, a healthy booking passes the check
    await uncheck(row.id);
    eq((await syncWorker()).body.verified.cancelled, 0, "still not cancelled when Google is healthy");
    await call("cancel-booking", { booking_id: row.id }, TOKEN);
  });

  await test("a booking whose sync was still pending when the event was deleted is cancelled, not resurrected", async () => {
    await gpost("/__fail", { conference: true }); // no link yet, so the booking is still pending
    const day = pickOnDistinctDays(slots30, 12)[11];
    const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: day, duration_minutes: 30 }, TOKEN);
    await gpost("/__fail", { conference: false });
    eq(r.status, 200, `create (${JSON.stringify(r.body)})`);
    const id = r.body.booking.id;
    const eventId = (await rowOf(id)).google_event_id;
    eq((await rowOf(id)).sync_status, "pending", "pending");
    await gpost("/__manualDelete", { id: eventId });
    await dueNow(id);
    const w = await syncWorker();
    eq(w.body["calendar-cancelled"], 1, `worker (${JSON.stringify(w.body)})`);
    const row = await rowOf(id);
    eq(row.status, "cancelled", "booking cancelled");
    eq(row.cancel_reason, "calendar_event_deleted", "reason recorded");
    const ev = await eventOf(eventId);
    eq(ev.deleted, true, "the deleted event stayed deleted");
    eq(ev.patched, undefined, "and was never patched back to life");
  });
  // Swap ONLY the stored refresh token, the way a reconnect would; the token row's calendar_id is left
  // stale on purpose, so nothing can pass by trusting it: the account must come from the credential.
  const connectGoogle = (refresh) => admin.from("counselor_tokens").update({ refresh_token: refresh }).eq("counselor_id", COUNSELOR);

  await test("two accounts: reconnecting B while A's event exists neither cancels the booking nor fakes a cancellation", async () => {
    const { row } = await bookSynced(11);
    eq(row.calendar_id, "cal-e2e", "the booking is bound to account A, where its invite was created");
    await connectGoogle("other"); // account B: A's event still exists, it is just not visible from B
    try {
      await uncheck(row.id);
      const w = await syncWorker();
      eq(w.body.verified.cancelled, 0, "the spot-check cancels nothing");
      eq(w.body.verified.unverifiable, 1, "reported as unverifiable");
      ok(w.body.unverifiableIds?.includes(row.id), "and names the booking");
      const checked = await rowOf(row.id);
      eq(checked.status, "confirmed", "the booking survives the spot-check");
      ok(checked.sync_error?.includes("could not be verified"), `the reason is on the row: ${checked.sync_error}`);

      const c = await call("cancel-booking", { booking_id: row.id }, TOKEN);
      eq(c.status, 200, "the student's cancellation is accepted");
      eq(c.body.sync_status, "pending", "but reported as NOT synced");
      const after = await rowOf(row.id);
      eq(after.sync_status, "pending", "the cancellation stays visibly unresolved");
      ok(after.sync_error?.includes("could not be verified"), `with the reason: ${after.sync_error}`);
      eq((await eventOf(row.google_event_id)).deleted, undefined, "the invite on A is still live, and nobody pretends otherwise");

      await dueNow(row.id);
      await syncWorker();
      eq((await rowOf(row.id)).sync_status, "pending", "the worker does not acknowledge it from B either");
    } finally {
      await connectGoogle("good");
    }
    await dueNow(row.id);
    await syncWorker();
    eq((await rowOf(row.id)).sync_status, "synced", "back on A, the deletion is verified and acknowledged");
    eq((await eventOf(row.google_event_id)).deleted, true, "and A's invite is really deleted");
  });

  await test("a booking is refused when Google does not name the account, so nothing is sent or bound to a guessed account", async () => {
    // A stored token whose refresh answer has no id_token (acts as A), while the token row still names
    // an account: the old fallback would have bound the booking to whatever the row said at reservation.
    await connectGoogle("no-openid");
    try {
      const day = pickOnDistinctDays(slots30, 12)[11];
      const before = (await gstate()).events.length;
      const bookingsBefore = (await bookings()).length;
      const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: day, duration_minutes: 30 }, TOKEN);
      eq(r.status, 409, `refused (${JSON.stringify(r.body)})`);
      // A slot conflict is also 409 with nothing changed, so check WHY it was refused.
      eq(/reconnect Google Calendar/.test(r.body?.error ?? ""), true, `refused for the missing account (${JSON.stringify(r.body)})`);
      eq((await gstate()).events.length, before, "no invite was sent");
      eq((await bookings()).length, bookingsBefore, "no booking was reserved");
    } finally {
      await connectGoogle("good");
    }
  });

  await test("a token missing a calendar permission cannot be saved (FR-003)", async () => {
    for (const t of ["no-calendar", "no-freebusy"]) {
      const r = await call("save-calendar-token", { refresh_token: t }, TOKEN);
      eq(r.status, 400, `${t} refused`);
      ok(/calendar permissions/.test(JSON.stringify(r.body)), `${t} message names the permissions`);
    }
  });
  await test("a token without an account (no openid scope) cannot be saved", async () => {
    const r = await call("save-calendar-token", { refresh_token: "no-openid" }, TOKEN);
    eq(r.status, 400, `status (${JSON.stringify(r.body)})`);
  });

  await test("an invite that was created and then vanished is cancelled, never recreated behind the counselor's back", async () => {
    await gpost("/__fail", { conference: true }); // no Meet link yet, so the booking stays pending
    const day = pickOnDistinctDays(slots30, 12)[11];
    const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: day, duration_minutes: 30 }, TOKEN);
    await gpost("/__fail", { conference: false });
    eq(r.status, 200, `create (${JSON.stringify(r.body)})`);
    const id = r.body.booking.id;
    const before = await rowOf(id);
    eq(before.sync_status, "pending", "pending");
    ok(before.invite_created_at, "the invite is recorded as created even though the link is not ready");
    await gpost("/__purge", { id: before.google_event_id });
    await dueNow(id);
    const w = await syncWorker();
    eq(w.body["calendar-cancelled"], 1, `worker (${JSON.stringify(w.body)})`);
    eq((await rowOf(id)).status, "cancelled", "booking cancelled");
    eq(await eventOf(before.google_event_id), undefined, "and the invite was NOT recreated");
  });

  await test("the same vanished invite on a DIFFERENT Google account is not cancelled or recreated, and is flagged", async () => {
    await gpost("/__fail", { conference: true });
    const day = pickOnDistinctDays(slots30, 12)[11];
    const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: day, duration_minutes: 30 }, TOKEN);
    await gpost("/__fail", { conference: false });
    const id = r.body.booking.id;
    const eventId = (await rowOf(id)).google_event_id;
    await connectGoogle("other"); // A's invite still exists; B cannot see it
    await dueNow(id);
    const w = await syncWorker();
    await connectGoogle("good");
    eq(w.body["calendar-cancelled"], 0, "nothing cancelled");
    const row = await rowOf(id);
    eq(row.status, "confirmed", "still confirmed");
    ok(row.sync_error?.includes("could not be verified"), `the reason is recorded: ${row.sync_error}`);
    eq((await gstate()).events.filter((e) => e.id === eventId && e.owner === "someone-else").length, 0, "and nothing was recreated on B");
    await call("cancel-booking", { booking_id: id }, TOKEN);
  });

  await test("recovery never re-sends an invite from another account when the first attempt died after Google accepted it", async () => {
    // The state a dying create-booking leaves behind: reserved on account A (recorded BEFORE sending),
    // Google accepted the invite on A, and the request stopped before confirming it.
    const day = pickOnDistinctDays(slots30, 12)[11];
    const end = new Date(new Date(day).getTime() + 30 * 60 * 1000).toISOString();
    const eventId = crypto.randomUUID().replaceAll("-", "");
    const { data: reserved, error } = await admin.rpc("reserve_booking", {
      p_student: STUDENT, p_counselor: COUNSELOR, p_start: day, p_end: end, p_meet_link: null, p_event_id: eventId, p_calendar_id: "cal-e2e",
    });
    eq(error, null, `reserved (${error?.message})`);
    const accepted = await fetch("http://127.0.0.1:54399/calendar/v3/calendars/primary/events", {
      method: "POST",
      headers: { Authorization: "Bearer stub-access:cal-e2e", "Content-Type": "application/json" },
      body: JSON.stringify({ id: eventId, start: { dateTime: day }, end: { dateTime: end } }),
    });
    eq(accepted.status, 200, "Google accepted the invite on A");
    eq((await rowOf(reserved.id)).invite_created_at, null, "but creation was never confirmed");

    await connectGoogle("other"); // the counselor reconnects B before the worker runs
    try {
      await dueNow(reserved.id);
      await syncWorker();
      const onB = (await gstate()).events.filter((e) => e.id === eventId && e.owner === "someone-else");
      eq(onB.length, 0, "B sent no second invite");
      const row = await rowOf(reserved.id);
      eq(row.status, "confirmed", "the booking is left alone");
      ok(row.sync_error?.includes("could not be verified"), `and flagged: ${row.sync_error}`);
    } finally {
      await connectGoogle("good");
    }
    await dueNow(reserved.id);
    await syncWorker();
    const healed = await rowOf(reserved.id);
    eq(healed.sync_status, "synced", "back on A, the worker adopts A's invite");
    eq(healed.meet_link, `https://meet.example/${eventId}`, "with A's Meet link");
    eq((await gstate()).events.filter((e) => e.id === eventId).length, 1, "still exactly one invite");
    await call("cancel-booking", { booking_id: reserved.id }, TOKEN);
  });

  await test("rescheduling a session the counselor already deleted is refused, and changes nothing", async () => {
    const { row } = await bookSynced(11);
    await gpost("/__manualDelete", { id: row.google_event_id });
    const r = await call("reschedule-booking", { booking_id: row.id, new_start_time: slots30.at(-8), new_duration_minutes: 30 }, TOKEN);
    eq(r.status, 409, `status (${JSON.stringify(r.body)})`);
    const after = await rowOf(row.id);
    eq(new Date(after.start_time).toISOString(), new Date(row.start_time).toISOString(), "the booking was not moved");
    eq((await eventOf(row.google_event_id)).patched, undefined, "and the deleted event was not patched back to life");
    // purged completely: same refusal
    await gpost("/__purge", { id: row.google_event_id });
    eq((await call("reschedule-booking", { booking_id: row.id, new_start_time: slots30.at(-8), new_duration_minutes: 30 }, TOKEN)).status, 409, "purged event");
    await uncheck(row.id);
    eq((await syncWorker()).body.verified.cancelled, 1, "the spot-check then cancels it");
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

  await test("a delayed deactivation webhook delivered after reapproval changes nothing", async () => {
    await admin.from("counselors").update({ approved: true }).eq("id", COUNSELOR);
    const day = pickOnDistinctDays(slots30, 12)[11];
    const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: day, duration_minutes: 30 }, TOKEN);
    eq(r.status, 200, `booked after reapproval (${JSON.stringify(r.body)})`);
    const stale = { type: "UPDATE", table: "counselors", schema: "public", record: { id: COUNSELOR, approved: false }, old_record: { id: COUNSELOR, approved: true } };
    eq((await call("deactivate-counselor", stale, env.SERVICE_ROLE_KEY)).status, 400, "a webhook payload is refused");
    eq((await admin.from("counselors").select("approved").eq("id", COUNSELOR).single()).data.approved, true, "still approved");
    eq((await rowOf(r.body.booking.id)).status, "confirmed", "the new booking survives");
    await call("cancel-booking", { booking_id: r.body.booking.id }, TOKEN);
  });

  await test("revoking approval in the dashboard cancels upcoming bookings, and the worker deletes the invites", async () => {
    const day = pickOnDistinctDays(slots30, 12)[11];
    const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: day, duration_minutes: 30 }, TOKEN);
    eq(r.status, 200, `booked (${JSON.stringify(r.body)})`);
    await admin.from("counselors").update({ approved: false }).eq("id", COUNSELOR);
    const row = await rowOf(r.body.booking.id);
    eq(row.status, "cancelled", "cancelled by the revocation itself");
    eq(row.cancel_reason, "counselor_deactivated", "with the reason");
    await dueNow(row.id);
    await syncWorker();
    eq((await rowOf(row.id)).sync_status, "synced", "the worker finished the Google side");
    eq((await eventOf(row.google_event_id)).deleted, true, "and the invite is deleted");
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
    const stored = (await admin.from("counselor_tokens").select("refresh_token, calendar_id").eq("counselor_id", STUDENT).single()).data;
    eq(stored.refresh_token, "good-2", "token stored");
    eq(stored.calendar_id, "cal-e2e", "with the account Google named for THAT token");
    eq((await call("save-calendar-token", { refresh_token: "other" }, TOKEN)).status, 200, "reconnect another account");
    eq((await admin.from("counselor_tokens").select("calendar_id").eq("counselor_id", STUDENT).single()).data.calendar_id, "someone-else", "the account follows the token, not the login");
  });
} finally {
  await cleanUsers();
  google.close();
}

console.log(failures.length ? `\n${failures.length} of ${n} failed` : `\nall ${n} end-to-end checks passed`);
process.exit(failures.length ? 1 : 0);
