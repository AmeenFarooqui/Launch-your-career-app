# Portal browser checks (local only)

These drive the real page in Chromium against the **local** Supabase stack. They never touch staging and never read `public/config.js`.

- `node counselor-portal/dev/check.mjs` starts its own server on port 3001, seeds fresh data, runs every check, and stops. Exit code 1 if anything fails.
- `node counselor-portal/dev/snap.mjs <a|b|c|d> <width> <height> <out.png>` screenshots one seeded state (a: dashboard, b: setup form, c: awaiting approval, d: calendar disconnected). Run `check.mjs` first so the data exists.

Needs: `npx supabase start` running, and Playwright. This repo does not depend on Playwright, so set `PLAYWRIGHT_DIR` to a folder that has `node_modules/playwright` (browsers installed), or install it somewhere Node can resolve.

`dev/.local/` holds the seeded sign-in tokens for the local stack only and is git-ignored.
