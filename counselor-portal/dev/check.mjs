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
  check("under an hour: Cancel disabled, reason written beside it", !!reason && /too late to cancel/.test(reason) && await rows[0].$eval("button.danger", (b) => b.disabled), String(reason));
  const bars = await page.$$eval(".session .bar", (n) => n.map((b) => [b.className, b.getAttribute("aria-hidden")]));
  check("length bars use the four steps, hidden from screen readers", ["len-30", "len-60", "len-90", "len-120"].every((c) => bars.some(([cls]) => cls.includes(c))) && bars.every(([, h]) => h === "true"));
  check("length written in words next to every bar", (await page.$$eval(".len-text", (n) => n.map((x) => x.textContent))).join() === "30 min,60 min,90 min,120 min,30 min");

  // two-step cancel on row 2
  await (await page.$$(".session"))[1].$eval("button.danger", (b) => b.click());
  check("step one: question shown, focus on Keep", (await page.$eval(".confirm-text", (n) => n.textContent)) === "Cancel this session?" && (await page.evaluate(() => document.activeElement.textContent)) === "Keep");
  check("the question is an alert", await page.$eval(".confirm-text", (n) => n.getAttribute("role") === "alert"));
  await page.keyboard.press("Enter");
  check("Keep restores Cancel and returns focus to it", (await page.evaluate(() => document.activeElement.textContent)) === "Cancel session" && !(await page.$(".confirm")));

  // refusal (409): message, row kept, and focus back on the same session's Cancel AFTER the re-read
  await page.route("**/functions/v1/cancel-booking", (r) => r.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "That session can no longer be cancelled" }) }));
  await (await page.$$(".session"))[1].$eval("button.danger", (b) => b.click());
  const reread = settled(page);
  await page.click(".confirm button.danger");
  await page.waitForSelector("#message.error:not([hidden])");
  await reread;
  check("refusal shows the server's words and keeps the row", (await page.textContent("#message")).includes("can no longer be cancelled") && (await page.$$(".session")).length === 5);
  check("after the re-read, focus is on that session's Cancel button", !(await page.$(".confirm")) && (await page.evaluate(() => document.activeElement.textContent)) === "Cancel session");

  // success: stub the function and mark the booking cancelled the way the real one does
  await page.unroute("**/functions/v1/cancel-booking");
  await page.route("**/functions/v1/cancel-booking", async (r) => {
    const id = JSON.parse(r.request().postData()).booking_id;
    await fetch(`${env.url}/rest/v1/bookings?id=eq.${id}`, { method: "PATCH", headers: { apikey: env.secret, authorization: `Bearer ${env.secret}`, "content-type": "application/json" }, body: JSON.stringify({ status: "cancelled" }) });
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, sync_status: "pending" }) });
  });
  await (await page.$$(".session"))[1].$eval("button.danger", (b) => b.click());
  await page.click(".confirm button.danger");
  await page.waitForFunction(() => document.querySelectorAll(".session").length === 4);
  check("success: row gone, message says the calendar is still catching up", (await page.textContent("#message")).includes("still catching up") && (await page.$("#message.ok")) !== null);
  check("focus moved to the heading, not lost", (await page.evaluate(() => document.activeElement.id)) === "dash-title");
  await settled(page).catch(() => {});
  check("the re-read agrees with the database (4 rows)", (await page.$$(".session")).length === 4);
  check("no page errors (dashboard)", page.errors.length === 0, page.errors.join(" | "));

  // ---- other states ----
  page = await openAs(browser, "c");
  await page.waitForSelector("#sessions-empty:not([hidden])");
  check("awaiting approval: empty text and progress on step 3", (await page.textContent("#sessions-empty")) === "Students can book you once an administrator approves your profile." && (await page.getAttribute("#progress li:last-child", "aria-current")) === "step");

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
} finally {
  await browser.close();
  server.close();
}
console.log(results.every(Boolean) ? `ALL ${results.length} PASSED` : "SOME FAILED");
process.exit(results.every(Boolean) ? 0 : 1);
