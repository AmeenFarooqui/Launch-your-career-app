// End-to-end check of the booking lifecycle against a REAL (or fake) Google Calendar.
//
// It books, reschedules and cancels one session as a fresh test student, and after every step it
// reads the event back from Google and checks what Google really holds: the event id, the start and
// end times, the attendees, the video link, and the final cancellation. It never trusts an HTTP 200
// or a "synced" flag on its own, and it waits (bounded) for any sync that is still pending.
// Exit code 0 means every check passed; anything else, including a timeout, is a failure.
//
// Setup (a dedicated TEST counselor and calendar, never a real person's):
//   - the counselor is approved, calendar_connected, has a timezone, working hours, and offers 30 and 60
//     minute sessions; their Google refresh token is saved (save-calendar-token). The token must be
//     granted with the `openid` scope as well as the calendar scopes, or save-calendar-token refuses it
//   - two inboxes you control: STUDENT_EMAIL and GUARDIAN_EMAIL
// Required environment:
//   SUPABASE_URL, SUPABASE_ANON_KEY, TEST_COUNSELOR_ID, STUDENT_EMAIL, GUARDIAN_EMAIL,
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN (the counselor's token, to READ the calendar)
// Optional:
//   SUPABASE_SERVICE_ROLE_KEY  lets the script trigger the sync worker while it waits
//   SYNC_WAIT_MS               how long to wait for a pending sync (default 120000)
//   GOOGLE_TOKEN_URL, GOOGLE_CALENDAR_API   point at a fake Google (tests only)
//   GOOGLE_REFRESH_TOKEN_B     a token for a SECOND Google account (same OAuth client, with openid). Adds the
//                              two-account scenario. Needs SUPABASE_SERVICE_ROLE_KEY: the script swaps the token
//                              on the SAME counselor record and always puts account A back, even on failure. It
//                              also makes its test bookings due for the spot-check and retry at once, instead
//                              of waiting up to an hour.
// Keep these values local: never commit them.
//
// Email delivery itself cannot be read from here. After a PASS, check the two inboxes by hand:
// an invitation, an update after the reschedule, and a cancellation.
import { createClient } from "@supabase/supabase-js";

const need = (k) => {
  const v = process.env[k];
  if (!v) {
    console.error(`Missing required environment variable ${k}`);
    process.exit(2);
  }
  return v;
};
const URL_ = need("SUPABASE_URL");
const ANON = need("SUPABASE_ANON_KEY");
const COUNSELOR = need("TEST_COUNSELOR_ID");
const STUDENT_EMAIL = need("STUDENT_EMAIL").toLowerCase();
const GUARDIAN_EMAIL = need("GUARDIAN_EMAIL").toLowerCase();
const CLIENT_ID = need("GOOGLE_CLIENT_ID");
const CLIENT_SECRET = need("GOOGLE_CLIENT_SECRET");
const REFRESH = need("GOOGLE_REFRESH_TOKEN");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const REFRESH_B = process.env.GOOGLE_REFRESH_TOKEN_B;
if (REFRESH_B && !SERVICE_KEY) {
  console.error("GOOGLE_REFRESH_TOKEN_B needs SUPABASE_SERVICE_ROLE_KEY");
  process.exit(2);
}
const WAIT_MS = Number(process.env.SYNC_WAIT_MS ?? 120_000);
const TOKEN_URL = process.env.GOOGLE_TOKEN_URL ?? "https://oauth2.googleapis.com/token";
const CAL = process.env.GOOGLE_CALENDAR_API ?? "https://www.googleapis.com/calendar/v3";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (msg) => {
  throw new Error(msg);
};
const eq = (actual, expected, what) => {
  if (actual !== expected) fail(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
};
const ms = (iso) => new Date(iso).getTime();

async function call(fn, body, token) {
  const res = await fetch(`${URL_}/functions/v1/${fn}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch { /* empty body */ }
  return { status: res.status, body: json };
}

// ---- Google: read the calendar directly ----
let access;
async function googleGrant(refresh) {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, refresh_token: refresh, grant_type: "refresh_token" }),
  });
  const data = await res.json();
  if (!res.ok) fail(`could not read the counselor's Google calendar: ${JSON.stringify(data)}`);
  return data;
}
const googleToken = async () => (await googleGrant(REFRESH)).access_token;
// The Google account a token belongs to, as save-calendar-token records it.
async function accountOf(refresh) {
  const { id_token } = await googleGrant(refresh);
  if (!id_token) fail("a token was granted without the openid scope, so it names no account");
  return JSON.parse(Buffer.from(id_token.split(".")[1], "base64url").toString()).sub;
}
async function readEvent(eventId) {
  access ??= await googleToken();
  const res = await fetch(`${CAL}/calendars/primary/events/${eventId}`, { headers: { Authorization: `Bearer ${access}` } });
  if (res.status === 404 || res.status === 410) return null;
  const data = await res.json();
  if (!res.ok) fail(`Google event read failed: ${JSON.stringify(data)}`);
  return data;
}

// Waits (bounded) until `check` returns something truthy; a timeout is a FAILURE.
async function waitFor(what, check) {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) fail(`Timed out after ${WAIT_MS} ms waiting for ${what}`);
    if (SERVICE_KEY) await call("sync-calendar", {}, SERVICE_KEY); // nudge the worker if we are allowed to
    await sleep(2000);
  }
}

const video = (event) => event.hangoutLink ?? event.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video")?.uri;

// What Google really holds must match what the database says, at every step.
function assertEventMatches(event, booking, what) {
  if (!event) fail(`${what}: the Google event does not exist`);
  eq(event.id, booking.google_event_id, `${what}: event id`);
  if (event.status === "cancelled") fail(`${what}: the Google event is cancelled`);
  eq(ms(event.start?.dateTime), ms(booking.start_time), `${what}: event start time`);
  eq(ms(event.end?.dateTime), ms(booking.end_time), `${what}: event end time`);
  const emails = (event.attendees ?? []).filter((a) => !a.organizer && !a.self).map((a) => a.email.toLowerCase()).sort();
  eq(emails.join(","), [GUARDIAN_EMAIL, STUDENT_EMAIL].sort().join(","), `${what}: invited attendees`);
  eq(event.guestsCanInviteOthers, false, `${what}: guestsCanInviteOthers`);
  const link = video(event);
  if (!link) fail(`${what}: the event has no video link`);
  eq(link, booking.meet_link, `${what}: video link stored in the app`);
}

let step = 0;
let restoreA = null; // set while account B is connected, so a failure still puts A back
async function check(name, fn) {
  step++;
  try {
    await fn();
    console.log(`PASS  ${step}. ${name}`);
  } catch (e) {
    console.error(`FAIL  ${step}. ${name}\n      ${e.message}`);
    if (restoreA) await restoreA().then(() => console.error("(account A was reconnected)"), (err) => console.error(`COULD NOT RECONNECT ACCOUNT A, do it by hand: ${err.message}`));
    console.error("\nLIFECYCLE CHECK FAILED");
    process.exit(1);
  }
}

// ---------- the lifecycle ----------
const student = createClient(URL_, ANON, { auth: { persistSession: false } });
let token, studentId, booking, slot30, slot60;
const myBooking = async (id) => (await student.from("bookings").select("*").eq("id", id).single()).data;

await check("sign in as a fresh test student with the two controlled inboxes", async () => {
  const { data, error } = await student.auth.signInAnonymously();
  if (error) fail(error.message);
  token = data.session.access_token;
  studentId = data.user.id;
  const { error: upErr } = await student.from("profiles").update({ email: STUDENT_EMAIL, guardian_email: GUARDIAN_EMAIL }).eq("id", studentId);
  if (upErr) fail(`could not set the test addresses: ${upErr.message}`);
});

await check("the counselor offers open 30 and 60 minute slots", async () => {
  const a30 = await call("get-availability", { counselor_id: COUNSELOR, duration_minutes: 30 }, token);
  const a60 = await call("get-availability", { counselor_id: COUNSELOR, duration_minutes: 60 }, token);
  eq(a30.status, 200, "availability(30) status");
  eq(a60.status, 200, "availability(60) status");
  slot30 = a30.body.slots[0];
  slot60 = a60.body.slots.at(-1);
  if (!slot30 || !slot60) fail("no open slots: check the test counselor's working hours, timezone, durations and calendar");
});

await check("book a session: the invite exists on Google with the right people, time and video link", async () => {
  const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: slot30, duration_minutes: 30 }, token);
  eq(r.status, 200, `create-booking status (${JSON.stringify(r.body)})`);
  const id = r.body.booking.id;
  // 200 is not enough: wait for the booking to be fully synced WITH a video link
  booking = await waitFor("the booking to be synced with a Meet link", async () => {
    const b = await myBooking(id);
    return b.sync_status === "synced" && b.meet_link ? b : null;
  });
  eq(ms(booking.start_time), ms(slot30), "booked start");
  assertEventMatches(await readEvent(booking.google_event_id), booking, "after booking");
});

await check("booking the same slot again is refused and leaves the first invite untouched", async () => {
  const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: slot30, duration_minutes: 30 }, token);
  eq(r.status, 409, "second booking status");
  assertEventMatches(await readEvent(booking.google_event_id), await myBooking(booking.id), "after the refused double booking");
});

await check("reschedule to a 60 minute slot: the SAME event moves to the new time", async () => {
  const oldLink = booking.meet_link;
  const r = await call("reschedule-booking", { booking_id: booking.id, new_start_time: slot60, new_duration_minutes: 60 }, token);
  eq(r.status, 200, `reschedule status (${JSON.stringify(r.body)})`);
  booking = await waitFor("the rescheduled booking to be synced", async () => {
    const b = await myBooking(booking.id);
    return b.sync_status === "synced" ? b : null;
  });
  eq(ms(booking.start_time), ms(slot60), "database start after reschedule");
  eq((ms(booking.end_time) - ms(booking.start_time)) / 60000, 60, "database duration after reschedule");
  assertEventMatches(await readEvent(booking.google_event_id), booking, "after rescheduling");
  eq(booking.meet_link, oldLink, "the video link is unchanged (same event thread)");
});

await check("cancel: the booking is cancelled and the Google event is gone", async () => {
  const r = await call("cancel-booking", { booking_id: booking.id }, token);
  eq(r.status, 200, `cancel status (${JSON.stringify(r.body)})`);
  await waitFor("the cancellation to be synced", async () => {
    const b = await myBooking(booking.id);
    return b.status === "cancelled" && b.sync_status === "synced" ? b : null;
  });
  const event = await readEvent(booking.google_event_id);
  if (event && event.status !== "cancelled") fail(`the Google event still exists (status ${event.status})`);
});

await check("a review of a cancelled session is refused", async () => {
  const { error } = await student.from("reviews").insert({ booking_id: booking.id, rating: 5 });
  if (!error) fail("a review of a cancelled booking should have been rejected");
});

// ---------- optional: a second Google account on the same counselor ----------
if (REFRESH_B) {
  const admin = createClient(URL_, SERVICE_KEY, { auth: { persistSession: false } });
  const row = async (id) => (await admin.from("bookings").select("*").eq("id", id).single()).data;
  const setRow = async (id, fields) => {
    const { error } = await admin.from("bookings").update(fields).eq("id", id);
    if (error) fail(`could not update the test booking: ${error.message}`);
  };
  // Writes the counselor's token row, the one save-calendar-token writes, and requires exactly that row.
  const setToken = async (fields) => {
    const { data, error } = await admin.from("counselor_tokens").update(fields).eq("counselor_id", COUNSELOR).select("counselor_id");
    if (error) fail(`could not switch the counselor's Google account: ${error.message}`);
    eq(data.length, 1, "counselor token rows updated");
  };
  // A's row exactly as it was, so putting A back needs no call to Google (which may be the thing failing).
  const { data: original, error: origError } = await admin.from("counselor_tokens").select("refresh_token, calendar_id").eq("counselor_id", COUNSELOR).single();
  if (origError) fail(`could not read the counselor's token row: ${origError.message}`);
  const reconnectA = () => setToken(original);
  const bookOnA = async (what) => {
    const a = await call("get-availability", { counselor_id: COUNSELOR, duration_minutes: 30 }, token);
    eq(a.status, 200, "availability status");
    const slot = a.body.slots[0] ?? fail("no open 30 minute slot left");
    const r = await call("create-booking", { counselor_id: COUNSELOR, start_time: slot, duration_minutes: 30 }, token);
    eq(r.status, 200, `create-booking status (${JSON.stringify(r.body)})`);
    const b = await waitFor(`${what} to be synced with a Meet link`, async () => {
      const x = await row(r.body.booking.id);
      return x.sync_status === "synced" && x.meet_link ? x : null;
    });
    assertEventMatches(await readEvent(b.google_event_id), b, what); // read as A
    return b;
  };
  let two, three;

  await check("two accounts: book on A, the invite is on A's calendar", async () => {
    two = await bookOnA("the booking on A");
    eq(two.calendar_id, await accountOf(REFRESH), "the booking is bound to account A");
  });

  await check("reconnect B: the spot-check flags THIS booking and leaves it, and A's invite, alone", async () => {
    restoreA = reconnectA;
    await setToken({ refresh_token: REFRESH_B, calendar_id: await accountOf(REFRESH_B) });
    // The sync that finished the booking also spot-checked it; without this it is next due in an hour.
    await setRow(two.id, { calendar_checked_at: null });
    let named = false;
    // Wait for the VERDICT, not the claim: calendar_checked_at is set when a worker (maybe the cron one)
    // claims the booking, before Google answers. An unchanged booking alone could mean it was skipped.
    const b = await waitFor("the spot-check to flag the booking as unverifiable while B is connected", async () => {
      const r = await call("sync-calendar", {}, SERVICE_KEY);
      named ||= (r.body?.unverifiableIds ?? []).includes(two.id);
      const x = await row(two.id);
      return named || /could not be verified/.test(x.sync_error ?? "") ? x : null;
    });
    eq(b.status, "confirmed", "the booking is still confirmed");
    console.log(`      worker response named this booking: ${named ? "yes" : "no (another worker run, such as the cron job, checked it)"}`);
    assertEventMatches(await readEvent(two.google_event_id), b, "A's invite while B is connected");
  });

  await check("cancel while B is connected: cancelled here, pending for Google, A's invite still there", async () => {
    const r = await call("cancel-booking", { booking_id: two.id }, token);
    eq(r.status, 200, `cancel status (${JSON.stringify(r.body)})`);
    const b = await row(two.id);
    eq(b.status, "cancelled", "booking status");
    eq(b.sync_status, "pending", "booking sync_status");
    const event = await readEvent(two.google_event_id);
    if (!event || event.status === "cancelled") fail("A's invite was removed although B was connected");
  });

  await check("reconnect A: the pending cancellation removes A's original invite", async () => {
    await reconnectA();
    restoreA = null;
    await setRow(two.id, { sync_next_at: new Date().toISOString() }); // retry now, not after the backoff
    await waitFor("the cancellation to be synced on A", async () => ((await row(two.id)).sync_status === "synced" ? true : null));
    const event = await readEvent(two.google_event_id);
    if (event && event.status !== "cancelled") fail(`A's original invite still exists (status ${event.status})`);
  });

  await check("deleting a separate invite by hand on A cancels that booking", async () => {
    three = await bookOnA("a second booking on A");
    access ??= await googleToken();
    const res = await fetch(`${CAL}/calendars/primary/events/${three.google_event_id}?sendUpdates=all`, { method: "DELETE", headers: { Authorization: `Bearer ${access}` } });
    if (!res.ok && res.status !== 410) fail(`could not delete the event by hand: ${res.status} ${await res.text()}`);
    await setRow(three.id, { calendar_checked_at: null }); // due for its spot-check now
    await waitFor("the spot-check to cancel the booking", async () => {
      const b = await row(three.id);
      return b.status === "cancelled" && b.cancel_reason === "calendar_event_deleted" ? b : null;
    });
  });
}

console.log("\nLIFECYCLE CHECK PASSED (Google verified).");
console.log("Now check the two inboxes by hand: an invitation, an update after the reschedule, and a cancellation.");
if (REFRESH_B) console.log("Two-account run: also one more invitation and its cancellation (sent only after A was reconnected), and a second invitation and its cancellation from the hand deletion.");
