# Quickstart: validating the Counselor Portal

Prerequisites: Docker on PATH, local stack (`npx supabase start`), Node 20+. Use PowerShell for Supabase CLI commands on this machine.

## 1. Logic tests (no network)
```
node --test counselor-portal/lib.test.mjs counselor-portal/contrast.test.mjs
```
Expect all tests pass: validation refusals, working hours round trip, state derivation, cancel window, timezone display.

## 2. Database
```
npx supabase db reset
node supabase/tests/db/run.mjs
```
Expect: bucket exists with 2 MB and image-only limits; a counselor cannot write outside their own folder; `counselor_upcoming_sessions()` returns only the caller's confirmed future sessions and only `id`, times, name and the meeting link; a counselor cannot set `approved` on themselves. See [contracts/backend-calls.md](./contracts/backend-calls.md).

## 3. Run the page locally
Serve `counselor-portal/public/` with any static server (for example `npx serve counselor-portal/public`). Put the local Supabase URL and anon key in `public/config.js`.

## 4. Manual flow (real Google, staging project)
Prerequisites: staging Supabase project with the Google provider enabled using the same OAuth client as the function secrets; the Supabase auth callback (`https://vegbgkgrqiwjnuaovjye.supabase.co/auth/v1/callback`) added to that Google client; the portal URL in the Supabase Auth redirect allow-list; a test Google account (on the OAuth client's Test users list). See tasks T010a.
1. Sign in. Allow all permissions. Expect the setup form.
2. Decline a permission on a second attempt. Expect the "calendar access required" message and no connected state.
3. Submit with no length, no working day, reversed hours, a PDF as photo. Expect each refused with a named reason.
4. Submit a valid form. Expect "awaiting approval". Flip `approved` as operator.
5. Create a confirmed booking for the counselor (student app or script). Expect it in the list with the student's name only.
6. Cancel it. Expect it leaves the list, calendar entry gone, student sees cancelled.
7. Create a booking starting in under one hour and try to cancel. Expect a refusal with a reason.
8. Revoke access in the Google account settings, reload the portal after the next calendar check. Expect the reconnect banner; reconnect clears it.
9. Inspect network responses for any email or guardian detail. Expect none.

## Expected outcomes
Maps to spec success criteria SC-001 to SC-006.
