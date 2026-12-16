// Take a screenshot of a seeded state:  node counselor-portal/dev/snap.mjs <a|b|c|d> <width> <height> <out.png> [js to run first]
// Needs the local stack running and a prior `node counselor-portal/dev/check.mjs` (which seeds), or run seed first.
import { localEnv, startServer, seed, openAs, loadPlaywright } from "./lib.mjs";
const [who, w, h, out, action] = process.argv.slice(2);
const env = localEnv();
await seed(env); // fresh data every time, so b always shows the empty form
const server = await startServer(env);
const browser = await (await loadPlaywright()).chromium.launch();
try {
  const page = await openAs(browser, who, { width: +w, height: +h });
  await page.waitForFunction(() => [...document.querySelectorAll("main > section")].some((s) => !s.hidden));
  await page.waitForTimeout(500);
  if (action) await new Function("page", `return (async () => { ${action} })()`)(page);
  await page.screenshot({ path: out, fullPage: process.env.FULL !== "0" });
  console.log("saved", out, page.errors.length ? "PAGE ERRORS: " + page.errors.join(" | ") : "no page errors");
} finally { await browser.close(); server.close(); }
