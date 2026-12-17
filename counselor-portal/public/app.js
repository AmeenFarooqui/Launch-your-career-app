// Counselor portal wiring: Supabase calls and the page. Rules live in lib.mjs (tested separately).
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.116.0/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";
import {
  portalState, serializeWorkingHours, deserializeWorkingHours, collectDurations,
  validatePhoto, formatSession, canCancel, syncMessage, progressSteps, groupByDay, lengthStep, joinUrl, validateProfile, saveErrorMessage, DAY_LABELS,
} from "./lib.mjs";

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const $ = (id) => document.getElementById(id);
const SCOPES = "openid https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy";

let session = null;
let counselor = null;
let tokenSent = false;

// ---------- small helpers ----------
function showView(name) {
  for (const v of ["login", "onboarding", "dashboard", "load-error"]) $(`${v}-view`).hidden = v !== name;
}

// One message area, always rendered so screen readers are already watching it. Text is set with
// textContent, never as HTML. Messages do not time out: they clear on the counselor's next action,
// and errors also have a Dismiss button. kind: "ok" | "error".
let messageTimer;
function showMessage(text, kind = "ok") {
  clearTimeout(messageTimer);
  const box = $("message");
  const live = $("message-text");
  live.textContent = ""; // clear first so the same text twice in a row is announced again
  box.className = "notice" + (text ? ` on ${kind}` : "");
  $("message-dismiss").hidden = !text || kind !== "error";
  if (text) messageTimer = setTimeout(() => { live.textContent = text; }, 50);
}
const clearMessage = () => showMessage("");
$("message-dismiss").onclick = () => { clearMessage(); $("main").focus(); };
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
  clearMessage();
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
  if (error) { console.error(error); return false; }
  counselor = data;
  return true;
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
  const lost = !!counselor && counselor.calendar_connected === false && state !== "needs-calendar";
  $("banner").className = "notice banner" + (lost ? " on" : "");
  $("banner-text").textContent = lost ? "Your calendar is disconnected, so students cannot book you." : "";
  $("banner-icon").toggleAttribute("hidden", !lost); // an SVG has no .hidden property, so use the attribute
  $("reconnect").hidden = !lost;
  if (state === "signed-out" || state === "needs-calendar") {
    $("login-title").textContent = state === "signed-out" ? "Sign in" : "Connect your calendar";
    $("login-text").textContent = state === "signed-out"
      ? "Counselors sign in with Google. This portal adds booked sessions to your Google Calendar with a Meet link, so it needs your permission to do that."
      : "Your calendar is not connected yet. Sign in with Google again and tick every box on Google's permission screen, or students cannot book you.";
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

// A photo that uploaded but whose save then failed: reuse its path on the next Save instead of uploading again.
let pendingPhoto = null;
const updateBioCount = () => { $("bio-count").textContent = `${$("f-bio").value.length} / 500`; };
let hourRows = []; // [{ row, el: { on, start, end } }] kept so submit can read them back

function fillForm() {
  clearFieldErrors();
  const c = counselor ?? {};
  $("f-photo").value = ""; // a chosen file must not be uploaded again by the next Save
  pendingPhoto = null;
  $("f-name").value = c.name ?? "";
  $("f-bio").value = c.bio ?? "";
  updateBioCount();
  $("f-timezone").value = c.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  $("photo-preview").hidden = !c.photo_url; // hide it again when this profile has no photo
  if (c.photo_url) $("photo-preview").src = photoSrc(c.photo_url);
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
    start.setAttribute("aria-label", `${DAY_LABELS[row.day]} start time`);
    end.setAttribute("aria-label", `${DAY_LABELS[row.day]} end time`);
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

// Where each form field's error is shown, which control gets focus, and which control to mark invalid.
const FIELDS = {
  name: { focus: () => $("f-name"), mark: "f-name" },
  bio: { focus: () => $("f-bio"), mark: "f-bio" },
  photo: { focus: () => $("f-photo"), mark: "f-photo" },
  timezone: { focus: () => $("f-timezone"), mark: "f-timezone" },
  hours: { focus: () => $("hours-rows").querySelector("input:not(:disabled)") },
  durations: { focus: () => $("durations").querySelector("input") },
};

function clearFieldError(field) {
  const err = $(`e-${field}`);
  err.hidden = true; err.textContent = "";
  const mark = FIELDS[field].mark;
  if (mark) $(mark).removeAttribute("aria-invalid");
}

function clearFieldErrors() {
  for (const field of Object.keys(FIELDS)) clearFieldError(field);
  const summary = $("form-summary");
  summary.className = "form-summary"; summary.replaceChildren();
}

// Every problem goes next to its own field, a short summary goes above Save's form, and focus
// lands on the first bad field.
function showFieldErrors(errors) {
  clearFieldErrors();
  for (const { field, message } of errors) {
    const err = $(`e-${field}`);
    err.textContent = message; err.hidden = false;
    if (FIELDS[field].mark) $(FIELDS[field].mark).setAttribute("aria-invalid", "true");
  }
  const summary = $("form-summary");
  summary.className = "form-summary on";
  summary.append(el("p", "summary-title", errors.length === 1 ? "There is 1 thing to fix before saving:" : `There are ${errors.length} things to fix before saving:`));
  const list = el("ul");
  for (const { message } of errors) list.append(el("li", "", message));
  summary.append(list);
  FIELDS[errors[0].field]?.focus()?.focus();
}

async function saveProfile(event) {
  event.preventDefault();
  clearMessage();
  clearFieldErrors();
  const firstSave = portalState(counselor, true) === "needs-setup";
  const button = $("save-profile");
  button.disabled = true;
  button.textContent = "Saving…";
  try {
    const file = $("f-photo").files[0] ?? null;
    const { errors, value } = validateProfile({
      name: $("f-name").value, bio: $("f-bio").value, timezone: $("f-timezone").value,
      hourRows: hourRows.map(({ row, on, start, end }) => ({ day: row.day, on: on.checked, start: start.value, end: end.value, readOnly: row.readOnly })),
      existingHours: counselor?.working_hours ?? {},
      durations: [...$("durations").querySelectorAll("input:checked")].map((b) => b.value),
      file,
    });
    if (errors.length) { showFieldErrors(errors); return; }

    let photo_url = pendingPhoto ?? counselor?.photo_url ?? null;
    if (file) { // the input is cleared after an upload, so a file here is always a new choice
      const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[file.type];
      const path = `${session.user.id}/profile-${Date.now()}.${ext}`;
      const up = await supabase.storage.from("counselor-photos").upload(path, file, { contentType: file.type });
      if (up.error) { showFieldErrors([{ field: "photo", message: "The photo could not be uploaded. Try again" }]); return; }
      photo_url = path; // the path we built (not the upload result's fullPath, which includes the bucket name)
      pendingPhoto = path; // kept until the profile save succeeds, so a retry does not upload a second copy
      $("f-photo").value = "";
    }

    // Only profile fields: never approved or calendar_connected (the database refuses those anyway).
    const { error } = await supabase.from("counselors").update({ ...value, photo_url }).eq("id", session.user.id);
    if (error) {
      const m = saveErrorMessage(error);
      if (m.field) showFieldErrors([m]); else showMessage(m.message, "error");
      return;
    }

    // Remember what was just saved before anything else can fail: if the reload below fails, the next Save
    // must start from the new photo path, not the old (by then deleted) one.
    const replaced = counselor?.photo_url;
    counselor = { ...(counselor ?? {}), ...value, photo_url };
    // The new photo is saved, so the one it replaced can go (never before: a failed save must keep the old photo).
    if (replaced && replaced !== photo_url) {
      const del = await supabase.storage.from("counselor-photos").remove([replaced]);
      if (del.error) console.error("old photo not removed:", del.error);
    }
    pendingPhoto = null;
    if (!(await loadCounselor())) {
      showMessage("Your changes were saved, but the page could not reload them. Refresh to see them.", "error");
      return;
    }
    showMessage(firstSave
      ? "Saved. An administrator will approve your profile. You will be bookable once approved."
      : "Profile saved.", "ok");
    await route();
  } catch (e) {
    console.error(e);
    showMessage("Could not save your profile. Try again", "error");
  } finally {
    button.disabled = false;
    button.textContent = "Save profile";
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
  primaryJoinTaken = false;
  $("tz-note").hidden = data.length === 0; // the zone note only matters when there are sessions to read
  const empty = $("sessions-empty");
  empty.hidden = data.length > 0;
  empty.textContent = counselor.approved
    ? "No upcoming sessions. New bookings appear here."
    : "Students can book you once an administrator approves your profile. You can still edit your profile while you wait.";
  for (const group of groupByDay(data, counselor.timezone, Date.now())) {
    const li = el("li", "day-group");
    li.append(el("h3", "day-heading", group.label));
    const rows = el("ul", "day-list");
    for (const s of group.sessions) rows.append(sessionRow(s));
    li.append(rows);
    list.append(li);
  }
}

let primaryJoinTaken = false; // only the next session's Join is the filled primary button
function sessionRow(s) {
  const { time, minutes, length, student } = formatSession(s, counselor.timezone);
  const row = el("li", "session");
  row.dataset.id = s.id; // so focus can be put back on this session after the list is re-read
  // Decided once, here: Keep re-draws the buttons later and must not change which Join is the filled one.
  if (joinUrl(s.meet_link) && !primaryJoinTaken) { row.dataset.primaryJoin = "1"; primaryJoinTaken = true; }
  row.append(el("div", "time", time));

  // The name and the length each get their own column, so the bars line up down the day and can be compared.
  // The bar is decoration (the length is always written next to it), so screen readers skip it.
  row.append(el("div", "name", student));
  const len = el("div", "len");
  const bar = el("span", `bar len-${lengthStep(minutes)}`);
  bar.setAttribute("aria-hidden", "true");
  len.append(bar, el("span", "len-text small", length));
  row.append(len);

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
    const a = el("a", row.dataset.primaryJoin ? "join" : "join alt", "Join");
    a.href = link; a.target = "_blank"; a.rel = "noopener noreferrer";
    a.setAttribute("aria-label", `Join session with ${student}`);
    actions.append(a);
  }
  const can = canCancel(s.start_time, Date.now());
  const btn = el("button", "quiet", "Cancel session");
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
  clearMessage();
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
  group.querySelector(".confirm-text").textContent = "Cancelling…";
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
  if (error) document.querySelector(`.session[data-id="${s.id}"] button.quiet`)?.focus();
}
// ---------- start ----------
async function handleSession(next) {
  // Returning to the tab makes Supabase announce SIGNED_IN again for the same person. Keep the screen
  // (and any unsaved form) as it is; only take the fresh session object.
  // Exception: a refresh token that has not been sent yet must still go through the full path below.
  if (next && session && next.user.id === session.user.id && !(next.provider_refresh_token && !tokenSent)) {
    session = next;
    // On the dashboard, bring the list up to date (a booking or cancellation may have happened while the tab was away),
    // unless a Cancel question is open: re-drawing the rows would close it. The profile form is never touched.
    if (!$("dashboard-view").hidden && !document.querySelector(".session .confirm")) loadSessions({ quiet: true });
    return;
  }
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
    if (!(await loadCounselor())) {
      renderProgress(null);
      $("account").hidden = false;
      showView("load-error"); // not a calendar problem, so do not route with an empty profile
      $("load-error-view").querySelector("h2").focus?.();
      return;
    }
  }
  await route();
}
$("load-retry").onclick = async () => {
  clearMessage();
  if (await loadCounselor()) await route();
  else showMessage("Still could not load your profile. Check your connection and try again.", "error");
};

$("sign-in").onclick = signIn;
$("sign-out").onclick = () => { clearMessage(); supabase.auth.signOut(); };
$("reconnect").onclick = signIn;
$("profile-form").onsubmit = saveProfile;
$("edit-profile").onclick = () => { clearMessage(); fillForm(); showView("onboarding"); };
$("sessions-retry").onclick = () => { clearMessage(); loadSessions(); };
$("f-bio").addEventListener("input", updateBioCount);
// Fixing a field clears that field's error straight away.
$("profile-form").addEventListener("input", (e) => {
  const t = e.target;
  const field = t.closest("#hours-rows") ? "hours" : t.closest("#durations") ? "durations"
    : { "f-name": "name", "f-bio": "bio", "f-photo": "photo", "f-timezone": "timezone" }[t.id];
  if (field) clearFieldError(field);
});
buildTimezones();

// Do not await Supabase calls inside this callback (it can deadlock the client): hand off to a timer.
supabase.auth.onAuthStateChange((event, next) => {
  if (event === "TOKEN_REFRESHED") return;
  setTimeout(() => handleSession(next), 0);
});
