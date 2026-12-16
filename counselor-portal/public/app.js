// Counselor portal wiring: Supabase calls and the page. Rules live in lib.mjs (tested separately).
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.116.0/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";
import {
  portalState, serializeWorkingHours, deserializeWorkingHours, collectDurations,
  validatePhoto, formatSession, canCancel, syncMessage, progressSteps, groupByDay, lengthStep, joinUrl, DAY_LABELS,
} from "./lib.mjs";

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const $ = (id) => document.getElementById(id);
const SCOPES = "openid https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy";

let session = null;
let counselor = null;
let tokenSent = false;

// ---------- small helpers ----------
function showView(name) {
  for (const v of ["login", "onboarding", "dashboard"]) $(`${v}-view`).hidden = v !== name;
}

// kind: "ok" | "error". Text is set with textContent, never as HTML.
function showMessage(text, kind = "ok") {
  const el = $("message");
  el.textContent = text ?? "";
  el.className = kind;
  el.hidden = !text;
}

// supabase-js hides the server's real reason behind a generic message; the reason is in the body.
async function invokeError(error) {
  try {
    const body = await error.context.json();
    return { status: error.context.status, message: body.error ?? body.message ?? error.message };
  } catch {
    return { status: error.context?.status ?? 0, message: error.message };
  }
}

// ---------- sign-in and calendar connection ----------
async function signIn() {
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      scopes: SCOPES,
      queryParams: { access_type: "offline", prompt: "consent" },
      redirectTo: location.origin + location.pathname,
    },
  });
  if (error) showMessage(error.message, "error");
}

async function saveCalendarToken(refreshToken) {
  const { error } = await supabase.functions.invoke("save-calendar-token", { body: { refresh_token: refreshToken } });
  if (!error) return true;
  const { status, message } = await invokeError(error);
  if (status === 401) await supabase.auth.signOut();
  else if (status === 400) showMessage("Calendar access was not granted. Sign in again and allow all permissions.", "error");
  else showMessage(message, "error");
  return false;
}

async function loadCounselor() {
  const { data, error } = await supabase.from("counselors").select("*").eq("id", session.user.id).maybeSingle();
  if (error) { showMessage("Could not load your profile. Refresh to try again.", "error"); return; }
  counselor = data;
}

// ---------- routing ----------
const CHECK_SVG = '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// The setup steps. Done steps carry a check mark and the word "done" for screen readers; colour is never the only signal.
function renderProgress(steps) {
  const ol = $("progress");
  ol.hidden = !steps;
  ol.replaceChildren();
  for (const s of steps ?? []) {
    const li = document.createElement("li");
    li.className = s.status;
    if (s.status === "current") li.setAttribute("aria-current", "step");
    if (s.status === "done") li.insertAdjacentHTML("afterbegin", CHECK_SVG);
    li.append(s.label);
    if (s.status === "done") { const sr = document.createElement("span"); sr.className = "sr"; sr.textContent = " (done)"; li.append(sr); }
    ol.append(li);
  }
}

async function route() {
  const state = portalState(counselor, !!session);
  $("account").hidden = !session;
  $("approval-line").textContent = { "awaiting-approval": "Awaiting approval", active: "Approved" }[state] ?? "";
  renderProgress(progressSteps(state));

  // Lost connection: one banner above everything, with a one-click reconnect.
  const banner = $("banner");
  const lost = !!counselor && counselor.calendar_connected === false && state !== "needs-calendar";
  banner.hidden = !lost;
  banner.replaceChildren();
  if (lost) {
    banner.append("Your calendar is disconnected, so students cannot book you. ");
    const b = document.createElement("button");
    b.type = "button"; b.className = "link"; b.textContent = "Reconnect";
    b.onclick = signIn;
    banner.append(b);
  }

  if (state === "signed-out" || state === "needs-calendar") {
    $("login-title").textContent = state === "signed-out" ? "Sign in" : "Connect your calendar";
    showView("login");
  } else if (state === "needs-setup") {
    fillForm();
    showView("onboarding");
  } else {
    showView("dashboard");
    await loadSessions();
  }
}

// ---------- onboarding form ----------
// photo_url holds only the object path "<counselor id>/<file>"; the page builds the address from it.
const photoSrc = (path) => supabase.storage.from("counselor-photos").getPublicUrl(path).data.publicUrl;

function buildTimezones() {
  const zones = Intl.supportedValuesOf("timeZone");
  const sel = $("f-timezone");
  sel.replaceChildren(new Option("Choose a time zone", ""));
  for (const z of zones) sel.add(new Option(z, z));
}

let hourRows = []; // [{ row, el: { on, start, end } }] kept so submit can read them back

function fillForm() {
  const c = counselor ?? {};
  $("f-name").value = c.name ?? "";
  $("f-bio").value = c.bio ?? "";
  $("f-timezone").value = c.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (c.photo_url) { $("photo-preview").src = photoSrc(c.photo_url); $("photo-preview").hidden = false; }
  for (const box of $("durations").querySelectorAll("input")) box.checked = (c.allowed_durations ?? []).includes(Number(box.value));

  const wrap = $("hours-rows");
  wrap.replaceChildren();
  hourRows = deserializeWorkingHours(c.working_hours).map((row) => {
    const div = document.createElement("div");
    div.className = "hours-row";
    const label = document.createElement("label");
    label.className = "day";
    const on = document.createElement("input");
    on.type = "checkbox"; on.checked = row.on;
    label.append(on, " ", DAY_LABELS[row.day]);
    div.append(label);
    const start = Object.assign(document.createElement("input"), { type: "time", step: 1800, value: row.start });
    const end = Object.assign(document.createElement("input"), { type: "time", step: 1800, value: row.end });
    if (row.readOnly) {
      // More than one range is stored for this day: show it, do not let the form change it.
      for (const el of [on, start, end]) el.disabled = true;
      const note = document.createElement("span");
      note.className = "small"; note.textContent = "Several time blocks set elsewhere; left unchanged";
      div.append(note);
    } else {
      div.append(start, " to ", end);
    }
    wrap.append(div);
    return { row, on, start, end };
  });
}

async function saveProfile(event) {
  event.preventDefault();
  const button = $("save-profile");
  button.disabled = true;
  try {
    const name = $("f-name").value.trim();
    const bio = $("f-bio").value.trim();
    const timezone = $("f-timezone").value;
    if (!name) throw new Error("Enter your name");
    if (!bio) throw new Error("Enter a short bio");
    if (!timezone) throw new Error("Choose a time zone");

    const working_hours = serializeWorkingHours(
      hourRows.map(({ row, on, start, end }) => ({ day: row.day, on: on.checked, start: start.value, end: end.value, readOnly: row.readOnly })),
      counselor?.working_hours ?? {},
    );
    const allowed_durations = collectDurations([...$("durations").querySelectorAll("input:checked")].map((b) => b.value));

    let photo_url = counselor?.photo_url ?? null;
    const file = $("f-photo").files[0];
    if (file) {
      const check = validatePhoto(file);
      if (!check.ok) throw new Error(check.reason);
      const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[file.type];
      const path = `${session.user.id}/profile-${Date.now()}.${ext}`;
      const up = await supabase.storage.from("counselor-photos").upload(path, file, { contentType: file.type });
      if (up.error) throw new Error(up.error.message);
      photo_url = path; // the path we built (not the upload result's fullPath, which includes the bucket name)
    }

    // Only profile fields: never approved or calendar_connected (the database refuses those anyway).
    const { error } = await supabase.from("counselors")
      .update({ name, bio, photo_url, timezone, working_hours, allowed_durations })
      .eq("id", session.user.id);
    if (error) throw new Error(error.message);

    await loadCounselor();
    showMessage("Profile saved.", "ok");
    await route();
  } catch (e) {
    showMessage(e.message, "error");
  } finally {
    button.disabled = false;
  }
}

// ---------- sessions ----------
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function showSkeletons() {
  const list = $("sessions");
  list.setAttribute("aria-busy", "true");
  list.replaceChildren(...[1, 2, 3].map(() => el("li", "skeleton")));
}

// quiet: re-read without flashing skeleton rows (used after a cancel).
async function loadSessions({ quiet = false } = {}) {
  const list = $("sessions");
  $("sessions-error").hidden = true;
  $("sessions-empty").hidden = true;
  $("tz-note").textContent = `Times are shown in ${counselor.timezone}.`;
  if (!quiet) showSkeletons();
  const { data, error } = await supabase.rpc("counselor_upcoming_sessions");
  list.removeAttribute("aria-busy");
  if (error) { list.replaceChildren(); $("sessions-error").hidden = false; return; }
  list.replaceChildren();
  const empty = $("sessions-empty");
  empty.hidden = data.length > 0;
  empty.textContent = counselor.approved
    ? "No upcoming sessions. New bookings appear here."
    : "Students can book you once an administrator approves your profile.";
  for (const group of groupByDay(data, counselor.timezone, Date.now())) {
    const li = el("li", "day-group");
    li.append(el("h3", "day-heading", group.label));
    const rows = el("ul", "day-list");
    for (const s of group.sessions) rows.append(sessionRow(s));
    li.append(rows);
    list.append(li);
  }
}

function sessionRow(s) {
  const { time, minutes, length, student } = formatSession(s, counselor.timezone);
  const row = el("li", "session");
  row.dataset.id = s.id; // so focus can be put back on this session after the list is re-read
  row.append(el("div", "time", time));

  // The bar is decoration (the length is always written next to it), so screen readers skip it.
  const who = el("div", "who");
  const bar = el("span", `bar len-${lengthStep(minutes)}`);
  bar.setAttribute("aria-hidden", "true");
  who.append(el("span", "name", student), bar, el("span", "len-text small", length));
  row.append(who);

  const actions = el("div", "actions");
  row.append(actions);
  showIdleActions(row, actions, s, student);
  return row;
}

// The resting state of a row: Join (when the calendar sync has produced a link) and Cancel.
function showIdleActions(row, actions, s, student) {
  actions.replaceChildren();
  const link = joinUrl(s.meet_link);
  if (link) {
    const a = el("a", "join", "Join");
    a.href = link; a.target = "_blank"; a.rel = "noopener noreferrer";
    a.setAttribute("aria-label", `Join session with ${student}`);
    actions.append(a);
  }
  const can = canCancel(s.start_time, Date.now());
  const btn = el("button", "danger", "Cancel session");
  btn.type = "button";
  btn.setAttribute("aria-label", `Cancel session with ${student}`);
  if (can.ok) {
    btn.onclick = () => askToCancel(row, actions, s, student);
    actions.append(btn);
  } else {
    // The reason is written next to the disabled button, not only in a tooltip.
    btn.disabled = true;
    actions.append(btn, el("span", "reason small", can.reason));
  }
  return btn;
}

// Step one: the button turns into a question. Focus goes to "Keep" and the question is announced.
function askToCancel(row, actions, s, student) {
  actions.replaceChildren();
  const group = el("div", "confirm");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", `Confirm cancelling the session with ${student}`);
  const question = el("span", "confirm-text", "Cancel this session?");
  question.setAttribute("role", "alert");
  const yes = el("button", "danger", "Yes, cancel"); yes.type = "button";
  const keep = el("button", "secondary", "Keep"); keep.type = "button";
  group.append(question, yes, keep);
  actions.append(group);
  keep.focus();
  keep.onclick = () => showIdleActions(row, actions, s, student).focus();
  yes.onclick = () => cancelSession(row, actions, s, student, group);
}

// Step two: really cancel.
async function cancelSession(row, actions, s, student, group) {
  for (const b of group.querySelectorAll("button")) b.disabled = true;
  group.querySelector(".confirm-text").textContent = "Cancelling...";
  const { data, error } = await supabase.functions.invoke("cancel-booking", { body: { booking_id: s.id } });
  if (!error) {
    showMessage(syncMessage(data?.sync_status), "ok");
    const dayGroup = row.closest(".day-group");
    row.remove();
    if (dayGroup && !dayGroup.querySelector(".session")) dayGroup.remove();
    $("dash-title").focus(); // the row we were on is gone, so give focus somewhere sensible
  } else {
    const { status, message } = await invokeError(error);
    showMessage(status >= 400 && status < 500 ? message : "Could not confirm. Check the list before retrying.", "error");
    showIdleActions(row, actions, s, student);
  }
  await loadSessions({ quiet: true }); // always re-read, so a second tab never leaves a stale cancellable row
  // The re-read rebuilt every row, so after a refusal put focus back on this session's Cancel button.
  if (error) document.querySelector(`.session[data-id="${s.id}"] button.danger`)?.focus();
}
// ---------- start ----------
async function handleSession(next) {
  session = next;
  counselor = null;
  if (session) {
    // Google only hands over the refresh token right after sign-in: send it once, then forget it.
    const token = session.provider_refresh_token;
    if (token && !tokenSent) {
      tokenSent = true;
      await saveCalendarToken(token);
      if (!session) return; // a 401 signed us out
    }
    await loadCounselor();
  }
  await route();
}

$("sign-in").onclick = signIn;
$("sign-out").onclick = () => supabase.auth.signOut();
$("profile-form").onsubmit = saveProfile;
$("edit-profile").onclick = () => { fillForm(); showView("onboarding"); };
$("sessions-retry").onclick = loadSessions;
buildTimezones();

// Do not await Supabase calls inside this callback (it can deadlock the client): hand off to a timer.
supabase.auth.onAuthStateChange((event, next) => {
  if (event === "TOKEN_REFRESHED") return;
  setTimeout(() => handleSession(next), 0);
});
