// One command runs every browser check against the LOCAL stack:  node counselor-portal/dev/check.mjs
// Starts its own server on port 3001, re-seeds fresh data, drives the real page in Chromium, then stops.
import { localEnv, startServer, seed, openAs, loadPlaywright } from "./lib.mjs";

const env = localEnv();
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log((ok ? "PASS " : "FAIL ") + name + (ok ? "" : "   " + extra)); };
const settled = (page) => page.waitForResponse((r) => r.url().includes("counselor_upcoming_sessions"));

const server = await startServer(env);
const browser = await (await loadPlaywright()).chromium.launch();
try {
  await seed(env);

  // ---- counselor A: the dashboard ----
  let page = await openAs(browser, "a");
  await page.waitForSelector(".session");
  const headings = await page.$$eval(".day-heading", (n) => n.map((x) => x.textContent));
  check("day headings in the counselor's zone", headings[0] === "Today" && headings[1] === "Tomorrow" && headings.length === 4, JSON.stringify(headings));
  check("zone note shown", (await page.textContent("#tz-note")).includes("Europe/London"));
  const joins = await page.$$eval("a.join", (n) => n.map((a) => a.href));
  check("Join only where a link exists (4 of 5), https only", joins.length === 4 && joins.every((h) => h.startsWith("https://meet.google.com/")), String(joins.length));
  check("Join opens safely", await page.$eval("a.join", (a) => a.target === "_blank" && a.rel.includes("noopener")));
  const rows = await page.$$(".session");
  check("5 rows", rows.length === 5, String(rows.length));
  const reason = await rows[0].$eval(".reason", (n) => n.textContent).catch(() => null);
  check("under an hour: Cancel disabled, reason written beside it", !!reason && /too late to cancel/.test(reason) && await rows[0].$eval("button.quiet", (b) => b.disabled), String(reason));
  const bars = await page.$$eval(".session .bar", (n) => n.map((b) => [b.className, b.getAttribute("aria-hidden")]));
  check("length bars use the four steps, hidden from screen readers", ["len-30", "len-60", "len-90", "len-120"].every((c) => bars.some(([cls]) => cls.includes(c))) && bars.every(([, h]) => h === "true"));
  check("length written in words next to every bar", (await page.$$eval(".len-text", (n) => n.map((x) => x.textContent))).join() === "30 min,60 min,90 min,120 min,30 min");

  // two-step cancel on row 2
  await (await page.$$(".session"))[1].$eval("button.quiet", (b) => b.click());
  check("step one: question shown, focus on Keep", (await page.$eval(".confirm-text", (n) => n.textContent)) === "Cancel this session?" && (await page.evaluate(() => document.activeElement.textContent)) === "Keep");
  check("the question is an alert", await page.$eval(".confirm-text", (n) => n.getAttribute("role") === "alert"));
  await page.keyboard.press("Enter");
  check("Keep restores Cancel and returns focus to it", (await page.evaluate(() => document.activeElement.textContent)) === "Cancel session" && !(await page.$(".confirm")));

  // refusal (409): message, row kept, and focus back on the same session's Cancel AFTER the re-read
  await page.route("**/functions/v1/cancel-booking", (r) => r.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "That session can no longer be cancelled" }) }));
  await (await page.$$(".session"))[1].$eval("button.quiet", (b) => b.click());
  const reread = settled(page);
  await page.click(".confirm button.danger");
  await page.waitForFunction(() => document.getElementById("message-text").textContent);
  await reread;
  check("refusal shows the server's words and keeps the row", (await page.textContent("#message-text")).includes("can no longer be cancelled") && (await page.$$(".session")).length === 5);
  check("after the re-read, focus is on that session's Cancel button", !(await page.$(".confirm")) && (await page.evaluate(() => document.activeElement.textContent)) === "Cancel session");

  // success: stub the function and mark the booking cancelled the way the real one does
  await page.unroute("**/functions/v1/cancel-booking");
  await page.route("**/functions/v1/cancel-booking", async (r) => {
    const id = JSON.parse(r.request().postData()).booking_id;
    await fetch(`${env.url}/rest/v1/bookings?id=eq.${id}`, { method: "PATCH", headers: { apikey: env.secret, authorization: `Bearer ${env.secret}`, "content-type": "application/json" }, body: JSON.stringify({ status: "cancelled" }) });
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, sync_status: "pending" }) });
  });
  await (await page.$$(".session"))[1].$eval("button.quiet", (b) => b.click());
  await page.click(".confirm button.danger");
  await page.waitForFunction(() => document.querySelectorAll(".session").length === 4);
  await page.waitForFunction(() => document.getElementById("message-text").textContent);
  check("success: row gone, message says the calendar is still catching up", (await page.textContent("#message-text")).includes("still catching up") && (await page.$("#message.ok.on")) !== null);
  check("focus moved to the heading, not lost", (await page.evaluate(() => document.activeElement.id)) === "dash-title");
  await settled(page).catch(() => {});
  check("the re-read agrees with the database (4 rows)", (await page.$$(".session")).length === 4);
  check("no page errors (dashboard)", page.errors.length === 0, page.errors.join(" | "));

  // ---- other states ----
  page = await openAs(browser, "c");
  await page.waitForSelector("#sessions-empty:not([hidden])");
  check("awaiting approval: empty text and progress on step 3", (await page.textContent("#sessions-empty")).startsWith("Students can book you once an administrator approves your profile.") && (await page.getAttribute("#progress li:last-child", "aria-current")) === "step");

  page = await browser.newPage();
  let fail = true;
  await page.route("**/rest/v1/rpc/counselor_upcoming_sessions", (r) => (fail ? r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "boom" }) }) : r.continue()));
  await page.goto("http://localhost:3001/harness.html?who=a"); await page.waitForURL("**/index.html"); await page.waitForSelector("#sessions-error:not([hidden])");
  check("load error: message shown, no rows, no empty text", (await page.$$(".session")).length === 0 && await page.$eval("#sessions-empty", (n) => n.hidden));
  fail = false; await page.click("#sessions-retry"); await page.waitForSelector(".session");
  check("Try again loads the list and clears the error", await page.$eval("#sessions-error", (n) => n.hidden));

  page = await browser.newPage();
  await page.route("**/rest/v1/rpc/counselor_upcoming_sessions", async (r) => { await new Promise((s) => setTimeout(s, 1500)); r.continue(); });
  await page.goto("http://localhost:3001/harness.html?who=a"); await page.waitForURL("**/index.html"); await page.waitForSelector(".skeleton");
  check("skeleton rows while loading, list marked busy", (await page.$$(".skeleton")).length === 3 && (await page.getAttribute("#sessions", "aria-busy")) === "true");
  await page.waitForSelector(".session");
  check("skeletons replaced by rows", (await page.$$(".skeleton")).length === 0 && !(await page.getAttribute("#sessions", "aria-busy")));

  // exactly one filled Join, and pressing Cancel then Keep must not move it (Sam is hidden by the stub and Jordan was cancelled earlier in this run, so Alexandria is the first session with a link and an enabled Cancel)
  page = await browser.newPage();
  await page.route("**/rest/v1/rpc/counselor_upcoming_sessions", async (r) => { const res = await r.fetch(); const rows = await res.json(); r.fulfill({ response: res, json: rows.slice(1) }); });
  await page.goto("http://localhost:3001/harness.html?who=a"); await page.waitForURL("**/index.html"); await page.waitForSelector(".session");
  const ownerOf = () => page.$$eval(".session", (rs) => rs.filter((r) => r.querySelector("a.join:not(.alt)")).map((r) => r.querySelector(".name").textContent));
  check("one filled Join, on the first session that has a link", JSON.stringify(await ownerOf()) === '["Alexandria Montgomery-Featherstonehaugh"]', JSON.stringify(await ownerOf()));
  await page.locator(".session", { hasText: "Alexandria" }).locator("button.quiet").click();
  await page.keyboard.press("Enter"); // Keep is focused
  check("after Cancel then Keep, the filled Join stays on the same session", JSON.stringify(await ownerOf()) === '["Alexandria Montgomery-Featherstonehaugh"]', JSON.stringify(await ownerOf()));
  // ---- review fixes: tab return, profile load failure, save then failed reload, accessible time inputs ----
  page = await openAs(browser, "b");
  await page.waitForSelector("#f-name");
  check("each working-hours time box has its own name", await page.$$eval("#hours-rows input[type=time]", (n) => n.length > 0 && n.every((i) => /^\w+day (start|end) time$/.test(i.getAttribute("aria-label") ?? ""))));
  await page.fill("#f-name", "Typed but not saved");
  // supabase-js announces SIGNED_IN again when the tab becomes visible; that must not reset the form
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
  await page.waitForTimeout(300);
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true }); document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
  await page.waitForTimeout(1500);
  check("coming back to the tab keeps the unsaved form", (await page.inputValue("#f-name")) === "Typed but not saved" && await page.isVisible("#onboarding-view"), await page.inputValue("#f-name"));
  // save succeeds but the reload afterwards fails: do not say "saved" as if all is well
  let patched = false;
  await page.route("**/rest/v1/counselors*", (r) => {
    if (r.request().method() === "PATCH") { patched = true; return r.fulfill({ status: 204, body: "" }); } // stubbed, so b stays unsaved for later checks
    return patched ? r.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : r.continue();
  });
  await page.fill("#f-bio", "Hello");
  await page.check("#hours-rows .hours-row:first-child input[type=checkbox]");
  await page.check('#durations input[value="60"]');
  await page.click("#save-profile");
  await page.waitForTimeout(1500);
  const note = await page.textContent("#message-text");
  check("a failed reload after a save is reported, not hidden behind a success", /saved, but the page could not reload/i.test(note) && !/^Saved\./.test(note), note);
  await page.close();

  page = await browser.newPage();
  let down = true;
  await page.route("**/rest/v1/counselors*", (r) => (down ? r.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : r.continue()));
  await page.goto("http://localhost:3001/harness.html?who=a"); await page.waitForURL("**/index.html");
  await page.waitForSelector("#load-error-view:not([hidden])");
  check("a profile that will not load gets its own retry card, not the calendar sign-in", !(await page.isVisible("#login-view")) && (await page.textContent("#load-error-view")).includes("could not load your profile"));
  down = false;
  await page.click("#load-retry");
  await page.waitForSelector(".session");
  check("Try again recovers to the dashboard", await page.isVisible("#dashboard-view") && !(await page.isVisible("#load-error-view")));
  await page.close();
  // a session that started 10 minutes ago and ends in 20 is still listed, first, with Join
  page = await browser.newPage();
  await page.route("**/rest/v1/rpc/counselor_upcoming_sessions", async (r) => {
    const res = await r.fetch(); const rows = await res.json();
    const t = Date.now();
    r.fulfill({ response: res, json: [{ id: "00000000-0000-0000-0000-00000000beef", start_time: new Date(t - 600000).toISOString(), end_time: new Date(t + 1200000).toISOString(), student_name: "Underway Pat", meet_link: "https://meet.google.com/aaa-bbbb-ccc" }, ...rows.slice(1)] });
  });
  await page.goto("http://localhost:3001/harness.html?who=a"); await page.waitForURL("**/index.html"); await page.waitForSelector(".session");
  const under = page.locator(".session", { hasText: "Underway Pat" });
  // Not asserting "Today": 10 minutes ago is still yesterday for a few minutes after midnight in the counselor's zone.
  check("a session under way is listed first, under a day heading", (await under.count()) === 1 && (await page.locator(".day-heading").count()) > 0 && (await page.locator(".session").first().textContent()).includes("Underway Pat"));
  check("it keeps the filled Join, and Cancel says it already started", (await under.locator("a.join:not(.alt)").count()) === 1 && /already started/i.test(await under.locator(".reason").textContent()) && await under.locator("button.quiet").isDisabled());
  await page.close();
  // ---- T039: notices, form errors, sign-in card ----
  page = await openAs(browser, "a");
  await page.waitForSelector(".session");
  const live = await page.evaluate(() => ["message", "banner"].map((id) => ({ role: document.getElementById(id + "-text").getAttribute("role"), display: getComputedStyle(document.getElementById(id)).display, textDisplay: getComputedStyle(document.getElementById(id + "-text")).display })));
  check("message and banner live regions are rendered from load (never display:none)", live.every((l) => l.role === "status" && l.display !== "none" && l.textDisplay !== "none"), JSON.stringify(live));
  await page.route("**/functions/v1/cancel-booking", (r) => r.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "That session can no longer be cancelled" }) }));
  await (await page.$$(".session"))[1].$eval("button.quiet", (b) => b.click());
  await page.click(".confirm button.danger");
  await page.waitForFunction(() => document.getElementById("message-text").textContent);
  check("an error has a visible Dismiss button", await page.isVisible("#message-dismiss"));
  await page.click("#message-dismiss");
  check("Dismiss clears the message and focus moves to the page, not the void", (await page.textContent("#message-text")) === "" && (await page.evaluate(() => document.activeElement.id)) === "main");
  await page.waitForTimeout(300); // let the quiet re-read after the refusal finish
  // a next action clears an old message: show an error, then open Edit profile
  await (await page.$$(".session"))[1].$eval("button.quiet", (b) => b.click());
  await page.click(".confirm button.danger");
  await page.waitForFunction(() => document.getElementById("message-text").textContent);
  await page.waitForTimeout(300);
  await page.click("#edit-profile");
  await page.waitForSelector("#onboarding-view:not([hidden])");
  await page.waitForTimeout(150);
  check("the next action (Edit profile) clears the old message", (await page.textContent("#message-text")) === "");
  // saving a constraint violation: named field, plain sentence, no database words
  await page.route("**/rest/v1/counselors*", (r) => (r.request().method() === "PATCH"
    ? r.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ code: "23514", message: 'new row for relation "counselors" violates check constraint "counselor_name_length"' }) })
    : r.continue()));
  await page.click("#save-profile");
  await page.waitForSelector("#e-name:not([hidden])");
  check("database name-length refusal becomes a plain sentence on the name field", (await page.textContent("#e-name")) === "Name must be 1 to 80 characters" && !(await page.textContent("#form-summary")).includes("counselor_"));
  await page.unroute("**/rest/v1/counselors*");
  await page.route("**/rest/v1/counselors*", (r) => (r.request().method() === "PATCH"
    ? r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "JWT expired" }) }) : r.continue()));
  await page.click("#save-profile");
  await page.waitForFunction(() => document.getElementById("message-text").textContent);
  check("an unknown save failure shows a general sentence, never database wording", (await page.textContent("#message-text")) === "Could not save your profile. Try again");
  check("no page errors (form stubs)", page.errors.length === 0, page.errors.join(" | "));

  page = await openAs(browser, "d");
  await page.waitForSelector("#banner.on");
  check("reconnect banner: sentence, icon and a real Reconnect button", (await page.textContent("#banner-text")).includes("calendar is disconnected") && await page.isVisible("#banner-icon") && (await page.$eval("#reconnect", (b) => b.tagName === "BUTTON" && !b.hidden)));

  page = await openAs(browser, "b");
  await page.waitForSelector("#onboarding-view:not([hidden])");
  check("progress line shows setup as the current step", (await page.getAttribute("#progress li:nth-child(2)", "aria-current")) === "step");
  await page.click("#save-profile");
  await page.waitForSelector("#form-summary.on");
  const bad = await page.$$eval(".field-error:not([hidden])", (n) => n.map((x) => x.id));
  check("empty save: errors next to name, bio, hours and lengths", ["e-name", "e-bio", "e-hours", "e-durations"].every((id) => bad.includes(id)), bad.join());
  check("summary above the form counts the problems", /things to fix before saving/.test(await page.textContent("#form-summary")));
  check("first bad field has focus and is marked invalid", (await page.evaluate(() => document.activeElement.id)) === "f-name" && (await page.getAttribute("#f-name", "aria-invalid")) === "true");
  check("each error is linked to its field", (await page.getAttribute("#f-name", "aria-describedby")).includes("e-name") && (await page.getAttribute("#fs-hours", "aria-describedby")) === "e-hours");
  await page.fill("#f-name", "Check Person " + Date.now());
  check("fixing a field clears its error straight away", await page.$eval("#e-name", (n) => n.hidden) && (await page.getAttribute("#f-name", "aria-invalid")) === null);
  await page.fill("#f-bio", "A short bio for the check.");
  check("bio counter updates live", (await page.textContent("#bio-count")).startsWith("26 /"), await page.textContent("#bio-count"));
  await page.selectOption("#f-timezone", "Europe/Paris");
  await page.check("#hours-rows .hours-row:first-child input[type=checkbox]");
  await page.check('#durations input[value="60"]');
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await page.setInputFiles("#f-photo", { name: "me.png", mimeType: "image/png", buffer: png });
  await page.click("#save-profile");
  await page.waitForFunction(() => document.getElementById("approval-line").textContent && document.getElementById("message-text").textContent);
  check("first save: exact approval message and the awaiting-approval chip", (await page.textContent("#message-text")) === "Saved. An administrator will approve your profile. You will be bookable once approved." && (await page.textContent("#approval-line")) === "Awaiting approval", await page.textContent("#message-text"));
  const saved = await (await fetch(`${env.url}/rest/v1/counselors?select=name,photo_url,id&name=like.Check%20Person*&order=created_at.desc&limit=1`, { headers: { apikey: env.secret, authorization: `Bearer ${env.secret}` } })).json();
  check("saved to the database with the photo stored as an own-folder path", saved.length === 1 && new RegExp(`^${saved[0].id}/profile-\\d+\\.png$`).test(saved[0].photo_url), JSON.stringify(saved));
  // the chosen photo must not be uploaded again by later saves
  await page.click("#edit-profile");
  await page.waitForSelector("#onboarding-view:not([hidden])");
  check("Edit profile clears the chosen photo file", (await page.$eval("#f-photo", (i) => i.files.length)) === 0);
  const reread2 = page.waitForResponse((r) => r.url().includes("counselors") && r.request().method() === "PATCH");
  await page.click("#save-profile");
  await reread2;
  const files = await (await fetch(`${env.url}/storage/v1/object/list/counselor-photos`, { method: "POST", headers: { apikey: env.secret, authorization: `Bearer ${env.secret}`, "content-type": "application/json" }, body: JSON.stringify({ prefix: saved[0].id + "/", limit: 10 }) })).json();
  check("a second save does not upload the photo again (one file in the bucket)", Array.isArray(files) && files.length === 1, JSON.stringify(files.map((f) => f.name)));
  check("no page errors (setup form)", page.errors.length === 0, page.errors.join(" | "));

  // upload succeeded but the save failed once: the retry must reuse the uploaded file, not upload a second copy
  page = await openAs(browser, "f");
  await page.waitForSelector("#onboarding-view:not([hidden])");
  await page.fill("#f-name", "Retry Person " + Date.now());
  await page.fill("#f-bio", "Retry bio.");
  await page.selectOption("#f-timezone", "Europe/Paris");
  await page.check("#hours-rows .hours-row:first-child input[type=checkbox]");
  await page.check('#durations input[value="60"]');
  await page.setInputFiles("#f-photo", { name: "me.png", mimeType: "image/png", buffer: png });
  let failOnce = true;
  await page.route("**/rest/v1/counselors*", (r) => (r.request().method() === "PATCH" && failOnce ? (failOnce = false, r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "boom" }) })) : r.continue()));
  await page.click("#save-profile");
  await page.waitForFunction(() => document.getElementById("message-text").textContent);
  const retryPatch = page.waitForResponse((r) => r.url().includes("counselors") && r.request().method() === "PATCH");
  await page.click("#save-profile");
  await retryPatch;
  await page.waitForFunction(() => document.getElementById("approval-line").textContent);
  const retryRow = (await (await fetch(`${env.url}/rest/v1/counselors?select=id&name=like.Retry%20Person*&order=created_at.desc&limit=1`, { headers: { apikey: env.secret, authorization: `Bearer ${env.secret}` } })).json())[0];
  const retryFiles = await (await fetch(`${env.url}/storage/v1/object/list/counselor-photos`, { method: "POST", headers: { apikey: env.secret, authorization: `Bearer ${env.secret}`, "content-type": "application/json" }, body: JSON.stringify({ prefix: retryRow.id + "/", limit: 10 }) })).json();
  check("a failed save then a retry leaves exactly one photo file in the bucket", retryFiles.length === 1, JSON.stringify(retryFiles.map((f) => f.name)));
  // replacing a photo on purpose: a failed save keeps the old file, a successful one deletes it
  const listFiles = async () => (await (await fetch(`${env.url}/storage/v1/object/list/counselor-photos`, { method: "POST", headers: { apikey: env.secret, authorization: `Bearer ${env.secret}`, "content-type": "application/json" }, body: JSON.stringify({ prefix: retryRow.id + "/", limit: 10 }) })).json()).map((f) => f.name);
  const oldName = (await listFiles())[0];
  await page.click("#edit-profile");
  await page.waitForSelector("#onboarding-view:not([hidden])");
  await page.setInputFiles("#f-photo", { name: "new.png", mimeType: "image/png", buffer: png });
  failOnce = true;
  await page.click("#save-profile");
  await page.waitForFunction(() => document.getElementById("message-text").textContent);
  check("a failed save of a replacement photo keeps the old file", (await listFiles()).includes(oldName));
  const replacePatch = page.waitForResponse((r) => r.url().includes("counselors") && r.request().method() === "PATCH");
  await page.click("#save-profile");
  await replacePatch;
  await page.waitForTimeout(800);
  const after = await listFiles();
  check("a successful replacement deletes the old photo and keeps only the new one", after.length === 1 && after[0] !== oldName, JSON.stringify(after));  // a failed reload after a replacement save must not bring back the deleted photo path on the next Save
  let reloadDown = false;
  await page.route("**/rest/v1/counselors*", (r) => (r.request().method() === "GET" && reloadDown ? r.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : r.fallback()));
  await page.click("#edit-profile");
  await page.waitForSelector("#onboarding-view:not([hidden])");
  await page.setInputFiles("#f-photo", { name: "third.png", mimeType: "image/png", buffer: png });
  reloadDown = true;
  await page.click("#save-profile");
  await page.waitForFunction(() => /could not reload/i.test(document.getElementById("message-text").textContent));
  reloadDown = false;
  const againPatch = page.waitForRequest((r) => r.url().includes("counselors") && r.method() === "PATCH");
  await page.click("#save-profile"); // no new file this time
  const sentPhoto = JSON.parse((await againPatch).postData()).photo_url;
  await page.waitForTimeout(800);
  const finalFiles = await listFiles();
  check("after a failed reload, the next Save keeps the newly saved photo (not the deleted one)", finalFiles.length === 1 && sentPhoto === `${retryRow.id}/${finalFiles[0]}`, `${sentPhoto} vs ${JSON.stringify(finalFiles)}`);

  // coming back to the dashboard tab shows sessions that changed meanwhile, but never closes an open Cancel question
  page = await browser.newPage();
  let extra = false;
  await page.route("**/rest/v1/rpc/counselor_upcoming_sessions", async (r) => {
    const res = await r.fetch(); const rows = await res.json();
    r.fulfill({ response: res, json: extra ? [...rows, { id: "00000000-0000-0000-0000-00000000cafe", start_time: new Date(Date.now() + 9 * 86400000).toISOString(), end_time: new Date(Date.now() + 9 * 86400000 + 1800000).toISOString(), student_name: "Added Meanwhile", meet_link: null }] : rows });
  });
  await page.goto("http://localhost:3001/harness.html?who=a"); await page.waitForURL("**/index.html"); await page.waitForSelector(".session");
  const comeBack = async () => {
    await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
    await page.waitForTimeout(300);
    await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true }); document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
    await page.waitForTimeout(1500);
  };
  extra = true;
  await (await page.$$(".session"))[1].$eval("button.quiet", (b) => b.click()); // open a Cancel question
  await comeBack();
  check("tab return with a Cancel question open leaves it open", !!(await page.$(".confirm")) && !(await page.textContent("#sessions")).includes("Added Meanwhile"));
  await page.keyboard.press("Enter"); // Keep
  await comeBack();
  check("tab return on the dashboard shows a session added meanwhile", (await page.textContent("#sessions")).includes("Added Meanwhile"));
  await page.close();
  page = await browser.newPage();
  await page.goto("http://localhost:3001/index.html"); await page.waitForSelector("#login-view:not([hidden])");
  const card = await page.textContent("#login-view");
  check("sign-in card: three permissions, what we do with them, and the accurate privacy line", (await page.$$("#login-view .perms li")).length === 3 && card.includes("View and edit events on all your calendars") && card.includes("View your availability in your calendars") && card.includes("never shows student or guardian contact details") && card.includes("does list them") && (await page.textContent("#sign-in")) === "Continue with Google");
  page = await openAs(browser, "e");
  await page.waitForSelector("#login-view:not([hidden])");
  check("needs-calendar variant says to tick every box", (await page.textContent("#login-title")) === "Connect your calendar" && (await page.textContent("#login-text")).includes("tick every box"));} finally {
  await browser.close();
  server.close();
}
console.log(results.every(Boolean) ? `ALL ${results.length} PASSED` : "SOME FAILED");
process.exit(results.every(Boolean) ? 0 : 1);
