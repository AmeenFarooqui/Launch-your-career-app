---

description: "Task list for Counselor Booking in the Student App"
---

# Tasks: Counselor Booking in the Student App

**Input**: Design documents from `specs/002-counselor-booking-app/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Base branch**: build on `master` (it already includes the reviewed follow-up work: the `openid` token check, calendar-account binding, and the sign-out-and-start-fresh helper). Work on a feature branch, and do not push without being told.

**Tests**: Included because plan.md specifies them (Jest for the wrapper and screens, DB and e2e for new server pieces, Deno for pure logic). Real email delivery, real Google invites and push are manual.

**Organization**: Grouped by user story. Field rules live in [data-model.md](./data-model.md); tasks cite them as `data-model.md Entity.field` instead of repeating them.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task)
- **[Story]**: US1 to US7, matching spec.md

## Phase 1: Setup

- [ ] T001 Install `expo-notifications` with `npx expo install expo-notifications` and confirm `npm test` still passes before any other change
- [ ] T002 [P] Create empty `lib/bookings.js` and `lib/bookings.test.js` and the thin route files `app/(tabs)/counselors.jsx`, `app/counselor/[id].jsx`, `app/bookings.jsx` (each re-exports its screen from `components/screens/`, matching the repo convention)

---

## Phase 2: Foundational (blocks all stories)

- [ ] T002a Add an error `code` to the shared error helper in `supabase/functions/_shared/http.ts` (it has none today, so this is new work, not a gap check), then make every refusal in `create-booking`, `cancel-booking`, `reschedule-booking` and `get-availability` return `{ error, code }` with stable codes: `slot_taken`, `limit_reached`, `too_soon`, `too_late`, `already_cancelled`, `length_not_offered`, `counselor_unavailable`, `emails_unverified`. Assert each code in `supabase/tests/e2e/booking.test.mjs`. T003 depends on this.
- [ ] T003 Implement in `lib/bookings.js` the `BookingError { message, code, status }` class and `invokeOrThrow(name, body)` that reads the real message and code from the response body via `error.context` ([contracts/bookings-module.md](./contracts/bookings-module.md), research decision 2)
- [ ] T004 [P] Write tests in `lib/bookings.test.js` for `invokeOrThrow`: JSON body with code, non-JSON body, network failure, success passthrough (mock `./supabase`)
- [ ] T005 [P] Implement `isDistinctGuardianEmail` (trimmed, case-insensitive) in `lib/bookings.js` with tests in `lib/bookings.test.js`, citing `data-model.md Student profile.email` and `data-model.md Student profile.guardian_email`
- [ ] T006 `create-booking` already returns `sync_status` (it returns the full booking row, `index.ts` line 169); only extend `supabase/tests/e2e/booking.test.mjs` to assert it (contracts/backend-calls.md gap, code change not needed)
- [ ] T007 [P] Add a shared error and empty-state component or helper in `components/screens/` reusing `Screen` and `constants/theme.js`, used by every new screen (FR-004, FR-005, FR-019)

**Checkpoint**: wrapper foundation tested, create-booking contract confirmed.

---

## Phase 3: User Story 1 - Browse counselors (P1)

**Goal**: Counselors tab lists approved, connected counselors with photo, name, bio, rating.

**Independent Test**: Approved and unapproved counselors seeded; only approved, connected ones show; unrated shows "no ratings yet"; empty and error states work.

- [ ] T008 [US1] Create migration `supabase/migrations/<timestamp>_counselor_ratings.sql`: add `reviews.counselor_id` set by a before-insert trigger from the booking, and the `counselor_ratings` view over `reviews` only, per `data-model.md Review.counselor_id` and `data-model.md Counselor rating.avg_rating`
- [ ] T009 [P] [US1] Add DB test `supabase/tests/db/counselor_ratings.sql`: trigger overwrites a client-supplied `counselor_id`, average and count are correct, a counselor with no reviews has no row
- [ ] T010 [US1] Run `npx supabase db reset` and `node supabase/tests/db/run.mjs` (PowerShell); fix until green
- [ ] T011 [US1] Implement `listBookableCounselors` and `getCounselor` in `lib/bookings.js` (card shape in contracts/bookings-module.md; `avgRating` null when no reviews) with tests in `lib/bookings.test.js`
- [ ] T012 [US1] Build `components/screens/CounselorsScreen.jsx` with loading, empty, and error-with-retry states, and long-bio and missing-photo handling (the stored `photo_url` is an object path: build the address with `getPublicUrl`, see data-model.md); add the tab entry in `app/(tabs)/_layout.jsx` or the existing tab config
- [ ] T013 [US1] Add a navigation test in `__tests__/counselor-booking.test.jsx` that the tab renders cards and opens a counselor page

---

## Phase 4: User Story 3 - Verify contact details (P1)

Placed before booking because booking is blocked until this exists (FR-007). Story label keeps spec numbering.

**Goal**: Student enters two distinct addresses and verifies both with one-time codes.

**Independent Test**: Server tests for every failure case; in the app, the full flow reaches "both verified" ([quickstart.md](./quickstart.md) step 3).

- [ ] T014 [US3] Create migration `supabase/migrations/<timestamp>_email_verification.sql`: `email_challenges` and `email_verifications` per `data-model.md Email challenge.expires_at`, `Email challenge.attempts`, `Email challenge.consumed_at` and `data-model.md Email verification.verified_at` (RLS on, no client policies), atomic consume and increment statements, and send-limit enforcement in the insert statement
- [ ] T015 [US3] In the same or a follow-up migration, change `reserve_booking` to read profile `email` and `guardian_email` once, require a matching `email_verifications` row for exactly both (`data-model.md Email verification.email`), and write the same values to `booking_recipients`; refuse with a stable reason code `emails_unverified` and keep guardian-differs-from-student
- [ ] T016 [P] [US3] Add Deno unit tests in `supabase/functions/_shared/` for code generation, hashing, constant-time compare, and limit math (new file `email-code.ts` plus `email-code.test.ts`)
- [ ] T017 [US3] Implement `supabase/functions/send-email-code/index.ts` per [contracts/backend-calls.md](./contracts/backend-calls.md): authenticated, address must match the profile, 429 `rate_limited`, 503 when the provider is down; provider key from a function secret; wrap with the shared `safe()` and CORS helpers
- [ ] T018 [US3] Implement `supabase/functions/verify-email-code/index.ts`: life, single use and attempt limits per `data-model.md Email challenge.expires_at`, `Email challenge.consumed_at` and `Email challenge.attempts`; bound to caller and exact address; error codes `wrong_code`, `expired`, `used`, `too_many_attempts`
- [ ] T019 [US3] Add `supabase/tests/db/email_verification.sql` and extend `supabase/tests/e2e/` with cases: guardian address belonging to a counselor leaves that account untouched; another student's code, another address, reuse, expiry, 6th attempt, rate limits, address changed after verification blocks booking, `create-booking` returns `emails_unverified` before reserving
- [ ] T020 [US3] Make `create-booking` check verification early in `supabase/functions/create-booking/index.ts` and return the clear message "Verify your email and your guardian's email before booking"
- [ ] T021 [US3] Implement `getMyContact`, `saveContactEmails` (also saves the optional display name, per `data-model.md Student profile.name`), `sendEmailCode`, `verifyEmailCode` in `lib/bookings.js` with tests in `lib/bookings.test.js`
- [ ] T022 [US3] Build `components/screens/ContactVerifyModal.jsx`: an optional display name field, two address fields, distinct check, code entry per address, resend with cooldown, shows server reasons, tracks which exact address each code verified, re-verifies after an edit
- [ ] T023 [US3] Run `npx supabase db reset`, `node supabase/tests/db/run.mjs`, the functions server, and the e2e suite; fix until green
- [ ] T024 [US3] User step: choose the email provider (Resend suggested), create the account and API key, and set the function secret; record the choice in plan.md. Real inbox delivery is checked manually

---

## Phase 5: User Story 2 - Book a session (P1)

**Goal**: Pick a length, pick a time, confirm; booking has a meeting link and honest sync state.

**Independent Test**: Book an open slot end to end; a taken slot, the 3-booking limit and offline each show a specific message with no duplicate.

- [ ] T025 [US2] Implement `getAvailability` and `createBooking` in `lib/bookings.js` returning `{ booking, syncStatus }`, with tests for taken slot (409), limit reached, too soon, `emails_unverified`
- [ ] T026 [US2] Build `components/screens/CounselorDetailScreen.jsx`: bio, length picker showing only `data-model.md Counselor card` offered lengths, slot list for the next 14 days in device-local time, empty state "no times available", confirm button disabled while in flight (FR-002, FR-018)
- [ ] T027 [US2] Wire the confirm step: if contacts are missing or unverified open `ContactVerifyModal` first, then continue the booking; show who was invited and show "invite still catching up" when `syncStatus` is pending
- [ ] T028 [US2] On slot-taken, refresh the slot list; on limit-reached and too-soon show the specific message; on offline show retry
- [ ] T029 [US2] Add screen tests in `__tests__/counselor-booking.test.jsx` for the happy path, taken slot, unverified path opening the modal, double-tap sending one request, and a slot across a daylight-saving change showing the right local time

---

## Phase 6: User Story 4 - Manage my bookings (P2)

**Goal**: Upcoming and past lists; cancel; reschedule with a new length and time.

**Independent Test**: Cancel one seeded booking and reschedule another; lists, meeting link and messages are right (quickstart steps 7 and 8).

- [ ] T030 [US4] Implement `listMyBookings`, `cancelBooking`, `rescheduleBooking` in `lib/bookings.js` (`canChange` false inside 1 hour, `canRate`, counselor name, `cancel_reason`) with tests
- [ ] T031 [US4] Build `components/screens/MyBookingsScreen.jsx` with upcoming and past groups in local time, confirm-before-cancel, disabled actions with a stated reason inside 1 hour, cancelled-by-deactivation shown with the reason, and `sync_status` message
- [ ] T032 [US4] Add the reschedule flow: length picker fed by the counselor's current offered lengths (so a dropped original length still works), slots fetched for the chosen length, new time at least 2 hours out; same meeting link kept
- [ ] T033 [US4] Add link to My Bookings from `components/screens/ProfileScreen.jsx` and register `app/bookings.jsx` in `app/_layout.jsx`
- [ ] T034 [US4] Add screen tests for cancel, blocked cancel inside 1 hour, and reschedule with a changed length

---

## Phase 7: User Story 5 - Rate a finished session (P2)

**Goal**: One 1 to 5 star rating per finished, non-cancelled session.

**Independent Test**: Rate a seeded past booking; second try refused; average updates.

- [ ] T035 [US5] Implement `submitReview` in `lib/bookings.js` (insert `{ booking_id, rating }` only) with tests
- [ ] T036 [US5] Add the star control to past rows in `MyBookingsScreen.jsx`: offered only when `canRate`, becomes read-only after saving, shows the server reason on refusal
- [ ] T037 [US5] Add screen test for rate once and no control for cancelled or not-yet-ended sessions

---

## Phase 8: User Story 7 - Log out and delete account (P2)

Done before push because it closes a known safety gap (guardian email now stored).

**Goal**: Honest Log Out; Delete Account that really removes contact data.

**Independent Test**: Delete an account with an upcoming booking; booking cancelled, no contact details remain, app starts fresh (SC-006).

- [ ] T038 [US7] Create migration `supabase/migrations/<timestamp>_delete_account.sql`: routine that cancels the student's upcoming confirmed bookings with sync queued, clears `data-model.md Student profile.email`, `Student profile.guardian_email`, `Student profile.push_token` and `Student profile.name`, removes challenge and verification rows; it fits `20261208160000_bookings_keep_history.sql` (checked: deleting the profile sets `bookings.student_id` to null), so past bookings survive without contact data (research decision 10)
- [ ] T039 [US7] Implement `supabase/functions/delete-account/index.ts` per contracts/backend-calls.md: run the routine, delete the auth identity, return `{ ok, cancelled }`; any failure returns an error and never reports success
- [ ] T040 [US7] Add DB and e2e tests: upcoming cancelled, contact details gone, past bookings kept without contact data, a failure leaves the account intact; run them (PowerShell)
- [ ] T041 [US7] Implement `deleteAccount` in `lib/bookings.js` with tests; then update `components/screens/SettingsScreen.jsx`: Log Out warns and requires confirmation for anonymous accounts, Delete Account confirms then signs out and clears local state, and the button is shown only when the build flag `EXPO_PUBLIC_ENABLE_DELETE` is on (set it only once the function is deployed)
- [ ] T042 [US7] Add screen tests for logout confirmation and delete flow, including failure message

---

## Phase 9: User Story 6 - Get notified (P3)

**Goal**: Best-effort push registration that never blocks.

**Independent Test**: With permission denied or registration failing, app boot and the full booking flow still work.

- [ ] T043 [US6] Implement `registerForPush` in `lib/bookings.js`: ask permission, get the token, upsert to the profile's `push_token`, wrapped so it never throws (FR-015)
- [ ] T044 [US6] Call it from `app/_layout.jsx` after session bootstrap without awaiting it, and handle foreground notification display
- [ ] T045 [US6] Add tests in `lib/bookings.test.js` and `__tests__/session-bootstrap.test.jsx`: denied permission, thrown error, and no token all leave boot and booking unaffected

---

## Phase 10: Polish and cross-cutting

- [ ] T046 [P] Walk every failure case in spec SC-005 (taken slot, limit, too soon, unverified, offline, email service down) and confirm each message names the problem and a next step
- [ ] T047 [P] Confirm the web build still starts (`npx expo start --web`) and no new screen uses a native-only API without a guard
- [ ] T048 Run `npm test` in full; all pre-existing suites must be unchanged (FR-020)
- [ ] T049 Run `quickstart.md` sections 1 and 2 on the local stack; stop the functions server afterwards
- [ ] T050 Check that the `sync-calendar` worker is scheduled on staging (unverified; it covers retries and the hourly spot-check) and schedule it per the README if not. Then do the user-run staging check from quickstart section 4 with a real counselor, two inboxes and a real email provider key (needs the real-Google two-account run already pending from the backend work)
- [ ] T051 Update `README.md` with the new secrets, functions, and migrations to deploy, and the note that deploying stays a user-only step

---

## Dependencies and Order

- The student `name` column is added by the portal feature (001 T005). Build 001 T005 first, or add the same `alter table` in this feature's first migration.
- Phase 1, then Phase 2 (blocks all).
- US1 (browse) and US3 (verify) are independent of each other and can run in parallel after Phase 2.
- US2 (book) needs US1 for the counselor page entry and US3 for verification.
- US4 and US5 need US2 for bookings to exist; US5 builds on the US4 screen.
- US7 (logout and delete) needs only Phase 2 and the verification tables from US3 for cleanup.
- US6 (push) is independent and last.
- T006 must finish before T020 (both edit `create-booking`). Migrations run in timestamp order.
- Within a story: migration and server first, then wrapper and tests, then screens.

## Parallel Opportunities

- After Phase 2: US1 (T008 to T013) alongside US3 server work (T014 to T020).
- T016 with T014 and T015 (different files).
- US7 server work (T038 to T040) alongside US2 screens.
- T046 and T047 together.
- Migrations all touch `supabase/migrations/`; give each a distinct timestamp and run `db reset` once after each is written.

## Implementation Strategy

- **MVP**: Phases 1 to 5 (US1, US3, US2). A student can browse, verify contacts and book. Do not launch before US3 is done, since unverified booking is unsafe.
- Next: US4, US5, then US7 (before any public release because of stored guardian email), then US6.
- Check against staging after the MVP, once you have chosen the email provider (T024).
