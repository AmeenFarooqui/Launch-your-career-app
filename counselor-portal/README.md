# Counselor Portal

A static site (plain HTML, CSS and JavaScript, no build step). Counselors sign in with Google, connect their calendar, set up a profile, see upcoming sessions and cancel them.

## Run it locally

1. `npx supabase start` (PowerShell), then `npx supabase db reset` so the portal migration is applied.
2. Serve the `public` folder, for example `npx serve counselor-portal/public -l 3000` (or any static server). Open `http://localhost:3000`.
3. `config.js` already points at the local stack.

Google sign-in needs the setup below, so locally you can mostly check the screens; the full flow is run against staging.

## Tests

`node --test counselor-portal/lib.test.mjs counselor-portal/contrast.test.mjs` for the logic and the color contrast, and `node counselor-portal/dev/check.mjs` for the browser checks against the local stack (see `dev/README.md`), and `node supabase/tests/db/run.mjs` for the database part.

## Google and Supabase setup (once)

The portal signs in through Supabase's Google provider. It must use the SAME Google OAuth client as the function secrets (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`), because a refresh token only works with the client that issued it.

1. Supabase Dashboard > Authentication > Providers > Google: enable it with that client ID and secret.
2. Google Cloud Console, that OAuth client: add `https://<project-ref>.supabase.co/auth/v1/callback` as an authorized redirect URI.
3. Supabase Dashboard > Authentication > URL Configuration: add the portal's web addresses (local and deployed) to the redirect allow-list.
4. The consent screen must leave Testing status before real counselors use it (in Testing, Google expires refresh tokens after 7 days).

## Deploy (no build)

Netlify or Vercel: publish ONLY the `counselor-portal/public` folder (set it as the publish directory), never the whole `counselor-portal` folder, which also holds design notes. Before deploying, put the project's URL and publishable key in `public/config.js` (never the secret key).

## Staging checks

- Is the `sync-calendar` worker scheduled? `cancel-booking` deletes the Google event itself; the worker only covers retries and the hourly spot-check. If it is not scheduled, schedule it with the project's cron or Supabase Scheduled Functions before relying on retries.
- Approval is manual: after a counselor saves a profile, an operator sets `approved = true` on their row.
