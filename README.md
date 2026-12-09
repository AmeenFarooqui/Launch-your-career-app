# Launch Your Career App

A mobile app for the **Launch Your Career** platform, a career development and job-readiness tool for ages 14 to 18. Built with Expo (React Native) and Expo Router, with a Supabase backend.

The original Proto.io HTML prototype was removed from the repo; it is still in the git history before this change.

## Running the Expo App

```
npm install
npm start        # or: expo start
```

### Environment setup

Copy `.env.example` to `.env` and fill in `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` from the Supabase project dashboard under Project Settings → API. Without this file the app crashes at boot with `supabaseUrl is required.`

### Remaining setup (real Supabase project)

These manual steps have not been done yet against the real (non-local) Supabase project:

1. Enable Anonymous Sign-Ins in the Supabase dashboard under Authentication → Providers.
2. Run `npx supabase link --project-ref <your-project-ref>` then `npx supabase db push` to apply the `profiles` table migration. This is interactive (requires browser OAuth login) and must be done by a human.
3. Re-run `node supabase/tests/verify-profiles-trigger.mjs` against the real project's URL/anon key to confirm the trigger works.

Additional setup required for the counselor-booking backend (`supabase/functions/save-calendar-token`, `get-availability`, `create-booking`, `cancel-booking`, `reschedule-booking`, `deactivate-counselor`):

4. Create a Google Cloud project with the Calendar API enabled and an OAuth client (Web application type). This is a prerequisite for step 5 and has real lead time — start early. Its OAuth consent screen also needs to be moved out of "Testing" publishing status (or verified) before production use: in Testing mode, refresh tokens for the `calendar.events` scope expire after 7 days.
5. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` as Edge Function secrets: `npx supabase secrets set GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=...`. No Edge Function that calls Google will work without these.
6. Deploy the Edge Functions to the real project — `npx supabase functions deploy` has not been run yet.
7. No webhook is needed for deactivation. Setting a counselor's `approved` to false (dashboard or SQL) cancels their upcoming bookings in the same database change, and the sync worker (step 8) deletes the invites. Do NOT point a Database Webhook at `deactivate-counselor`: it now only accepts an operator's `{ "counselor_id": ... }` call (with the service role key), which also tries the Google deletions immediately and lists bookings that need a personal follow-up.
8. Schedule the `sync-calendar` function (for example every 5 minutes) with the service-role key, using Supabase Cron or pg_cron with pg_net. It retries Google Calendar changes that failed (a reschedule, a cancellation, a Meet link that was still being created) and is what keeps invites in step with the database. Without it a failed Google call stays "pending" forever, and a session the counselor deletes from their own calendar is never noticed (the same run also spot-checks upcoming bookings against Google, about once an hour each).
9. Run the real-Google check, `node supabase/tests/verify-booking-lifecycle.mjs`, against a dedicated TEST counselor and calendar and two inboxes you control (its header comment lists the environment variables; keep them local and never commit them). It books, reschedules and cancels one session as a fresh test student and, after every step, reads the event back from Google to verify the event id, start and end times, attendees, video link and final cancellation. It waits (bounded) for pending syncs and exits non-zero on any mismatch or timeout. Email delivery cannot be read from the script, so afterwards check the two inboxes by hand for the invitation, the update and the cancellation.


## Testing the backend locally

Needs Docker Desktop running. From the repo root:

```
npx supabase start                         # local Postgres, auth, storage (first run downloads images)
node supabase/tests/db/run.mjs             # SQL + concurrency tests against the local database
```

End-to-end tests run the real Edge Functions against the local database with a fake Google server.
Start the functions in one terminal, then run the tests in another:

```
npx supabase functions serve --env-file supabase/tests/e2e/e2e.env
node supabase/tests/e2e/booking.test.mjs
node supabase/tests/e2e/lifecycle-verifier.test.mjs   # checks the real-Google verifier script itself against the fake
```

The shared helper tests in `supabase/functions/_shared/*.test.ts` are Deno tests (`deno test supabase/functions/_shared`).
`npm test` runs the app tests only.