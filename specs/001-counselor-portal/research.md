# Research: Counselor Portal

No open clarifications remained after the spec. These are the decisions the plan rests on.

## 1. Sign-in and calendar grant in one step
- **Decision**: Supabase Auth Google OAuth with scopes `openid`, `calendar.events`, `calendar.freebusy`, and query params `access_type=offline`, `prompt=consent`.
- **Rationale**: `calendar.events` alone does not authorize the busy-time lookup. `openid` is required because the backend binds a booking to the Google account from the id token and refuses a token without it. `offline` plus `consent` forces a fresh refresh token on every sign-in (FR-002).
- **Alternatives**: Separate "connect calendar" step (rejected: two steps, more drop-off). Calendar read-only scope (rejected: cannot create or delete events).

## 2. Capturing the refresh token
- **Decision**: After the redirect, read the provider refresh token from the session once, post it to `save-calendar-token`, and discard it. Do not store it in the page or in storage.
- **Rationale**: Supabase does not re-surface it later. The backend validates it against Google before saving (FR-003).
- **Alternatives**: Custom OAuth code flow handled by our own function (rejected: more code, larger secret surface).

## 3. Student names without exposing student data
- **Decision**: A `security definer` SQL function `counselor_upcoming_sessions()` filtered by `auth.uid()` returning id, times, student name and the meeting link only. No profiles SELECT policy.
- **Rationale**: Row-level security would expose the whole profiles row (emails, push token). The function exposes only the name (FR-009, FR-010).
- **Alternatives**: Policy on profiles (rejected: leaks columns). Show the name from the booking row (rejected: no such column).

## 4. Photos
- **Decision**: Public-read storage bucket `counselor-photos`, 2 MB cap, JPEG/PNG/WebP only, write allowed only inside the counselor's own folder (`<uid>/<file>`).
- **Rationale**: Photos appear to students in the app, so public read is simplest. Server-side limits cover FR-006 even if the form is bypassed.
- **Photo value**: the column stores only the object path (`<id>/<file>`), enforced by a check that it is the row's own id plus one plain file name, so a counselor can never point the student app at an outside web address (decided 2026-12-16). Display addresses are built from the path.
- **Alternatives**: Signed URLs (rejected: needless complexity for a public profile photo).

## 5. Profile save path
- **Decision**: Counselors update their own row directly (existing owner-only RLS). The approval flag is protected by the existing `with check` guard, so the portal cannot self-approve (FR-007). Verified by a DB test.
- **Alternatives**: A dedicated save function (rejected: duplicates validation the database already enforces).

## 6. Cancel
- **Decision**: Reuse `cancel-booking`. Read the real error body from the response and the returned `sync_status` to show "calendar still catching up" (FR-013, FR-014).
- **Rationale**: Same rules students face; one code path.

## 7. Hosting
- **Decision**: Static folder, no build, deploy root `counselor-portal/` to Netlify or Vercel. Redirect URL must be added to Supabase Auth and the Google OAuth client. The Supabase Google provider must use the same OAuth client as the Edge Function secrets, because a refresh token only works with the client that issued it.
- **Alternatives**: Serve from the Supabase project (rejected: not offered for plain static sites on the plan).

## 8. Testing
- **Decision**: `node --test` on `lib.mjs` for form validation, working hours serialisation, onboarding-complete check, and time display in the counselor's timezone. DB test for the migration and the self-approval guard. Google consent stays manual.
- **Alternatives**: Browser end-to-end tooling (rejected: new tooling for 3 views).

## 9. Known external dependency
- The Google consent screen must leave "Testing" status before real counselors. Testing mode expires refresh tokens after 7 days. Not engineering work; recorded in the README.
