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
7. In the Supabase dashboard, create a Database Webhook (Database → Webhooks) on `public.counselors`, event **Update**, calling the `deactivate-counselor` Edge Function with an `Authorization: Bearer <service role key>` header. The function ignores updates unless `approved` flips from true to false, and then cancels that counselor's upcoming bookings. It is not wired up by a migration because that would put the service key in the repo.
8. Schedule the `sync-calendar` function (for example every 5 minutes) with the service-role key, using Supabase Cron or pg_cron with pg_net. It retries Google Calendar changes that failed (a reschedule, a cancellation, a Meet link that was still being created) and is what keeps invites in step with the database. Without it a failed Google call stays "pending" forever.
9. Before treating the real-Google check as a release signal, strengthen `supabase/tests/verify-booking-lifecycle.mjs`: it currently accepts HTTP 200 for reschedule and cancel, and both can legitimately report `sync_status: "pending"`. Use two controlled inboxes and verify the actual event time, the video link and the final cancellation on the test calendar. `supabase/tests/verify-booking-lifecycle.mjs` (the end-to-end booking lifecycle integration script) exists but has never been run. It requires a real Google account and manual OAuth setup (see the script's header comment / Task 12 of the counselor-booking plan for the exact steps) before it can verify the full booking lifecycle.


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
```

The shared helper tests in `supabase/functions/_shared/*.test.ts` are Deno tests (`deno test supabase/functions/_shared`).
`npm test` runs the app tests only.