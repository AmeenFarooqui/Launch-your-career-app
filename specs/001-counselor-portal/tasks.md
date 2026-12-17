---

description: "Task list for the Counselor Portal"
---

# Tasks: Counselor Portal

**Input**: Design documents from `specs/001-counselor-portal/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Base branch**: build on `master` (it already includes the reviewed follow-up work: the `openid` token check, calendar-account binding, and the sign-out-and-start-fresh helper). Work on a feature branch, and do not push without being told.

**Tests**: Included because plan.md specifies them (Node tests for `lib.mjs`, one database test). Real Google consent is manual only.

**Organization**: Grouped by user story. Field rules live in [data-model.md](./data-model.md); tasks cite them as `data-model.md Entity.field` instead of repeating them.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task)
- **[Story]**: US1 to US5, matching spec.md

## Phase 1: Setup

- [x] T001 Create `counselor-portal/` with empty `index.html`, `style.css`, `config.js`, `app.js`, `lib.mjs`, `lib.test.mjs`, `README.md` per plan.md
- [x] T002 [P] Write `counselor-portal/public/index.html` shell with three view containers (`login-view`, `onboarding-view`, `dashboard-view`), a banner area for reconnect and messages, and a module script tag for `app.js`
- [x] T003 [P] Write `counselor-portal/public/style.css` with a simple responsive layout that is usable at phone width (FR-018)
- [x] T004 [P] Write `counselor-portal/public/config.js` exporting the Supabase URL and anon key (public values), with local-stack defaults and a comment on where staging values go

---

## Phase 2: Foundational (blocks all stories)

- [x] T005 Create migration `supabase/migrations/<timestamp>_counselor_portal.sql`: add the optional student `name` column (`alter table public.profiles add column if not exists name text`; `profiles` has no `name` today and the session function below reads it; the existing owner update policy already lets a student write it); `counselor-photos` bucket (public read, 2 MB, JPEG/PNG/WebP, write only inside `<uid>/`) per `data-model.md Photo object`, and `counselor_upcoming_sessions()` (security definer, filtered by caller, returns only `data-model.md Session row` columns) with execute granted to authenticated only
- [x] T005a In the same migration add check constraints to `counselors` that allow the empty starting row (`save-calendar-token` creates it with only an id, so `name`, `bio`, `allowed_durations` and `working_hours` start empty) and only constrain what is present: name and bio length when set per `data-model.md Counselor.name` and `Counselor.bio`; `Counselor.allowed_durations` stays a subset of 30, 60, 90, 120 (already in the earlier migration, do not duplicate); no database check on `Counselor.working_hours` (the backend, the e2e fixtures and existing counselors use all seven days, so Monday to Friday is a form rule only). Completeness (at least one day, at least one length) stays a form rule and an operator check before approval. First check existing counselor rows so the constraints do not fail on current data (use NOT VALID then validate if needed)
- [x] T006 [P] Write database test `supabase/tests/db/counselor_portal.sql` (follow the existing runner pattern in `supabase/tests/db/run.mjs`): bucket limits, folder-scoped writes, session function returns only the caller's confirmed future rows and only the four columns, each constraint from T005a rejects a violating row (name or bio too long) and a brand-new row with only an id is still accepted; a counselor cannot set `data-model.md Counselor.approved` or `Counselor.calendar_connected` on their own row
- [x] T007 Run `npx supabase db reset` and `node supabase/tests/db/run.mjs`; fix the migration until green (PowerShell, not Bash)
- [x] T008 Implement in `counselor-portal/public/app.js` the Supabase client setup (supabase-js 2.116.0 from the CDN as an ES module), a `showView(name)` helper, a `showMessage(text, kind)` helper, and an `invokeError(error)` helper that reads the real message from the response body
- [x] T009 [P] Implement `portalState`, `isOnboardingComplete` in `counselor-portal/public/lib.mjs` per [contracts/lib-module.md](./contracts/lib-module.md) and `data-model.md Counselor` (onboarding-complete rule and derived states (no removed state; a removed counselor shows as awaiting approval))
- [x] T010 [P] Write tests for `portalState` and `isOnboardingComplete` in `counselor-portal/lib.test.mjs` covering every state

**Checkpoint**: migration applied and tested, shell loads, state logic tested.

---

## Phase 3: User Story 1 - Sign in and connect my calendar (P1)

**Goal**: Google sign-in grants identity and calendar access in one step; connection is saved and shown.

**Independent Test**: Sign in with a fresh Google account; counselor is recognized, shows connected, and lands on the setup form (quickstart steps 1 and 2).

- [ ] T010a [US1] User step (dashboard and console, needs your logins): in the Supabase dashboard enable the Google provider using the SAME Google client ID and secret already stored as the function secrets (a refresh token works only with the client that issued it, and `save-calendar-token` checks it against `GOOGLE_CLIENT_ID`, so a second client would get a 400); add `https://vegbgkgrqiwjnuaovjye.supabase.co/auth/v1/callback` as an authorized redirect URI on that Google client (it currently lists only `http://127.0.0.1:53682`); add the portal's local and staging URLs to the Supabase Auth redirect allow-list. Do this before the US1 checkpoint.
- [x] T011 [US1] Implement the Sign in button in `counselor-portal/public/app.js` using the OAuth call in [contracts/backend-calls.md](./contracts/backend-calls.md): scopes `openid`, `calendar.events`, `calendar.freebusy`, `access_type=offline`, `prompt=consent`, redirect to the portal URL (FR-001, FR-002) *(verified 2026-12-16 on staging with a real Google account: sign-in, setup form, profile save and photo upload)*
- [ ] T012 [US1] After the redirect, read the provider refresh token once, post it to `save-calendar-token`, drop it, and handle 400 (not granted or missing `openid`) with the "Calendar access was not granted" message and no connected state (FR-003) *(2026-12-16: token drop verified in a browser, the stored login holds no provider_refresh_token; still to run: the declined-permission 400 message, quickstart step 2)*
- [x] T013 [US1] Load the counselor row, compute `portalState`, and route to login, onboarding, or dashboard; send an expired session back to sign-in (spec edge case) *(verified 2026-12-16 on staging with a real Google account: sign-in, setup form, profile save and photo upload)*
- [x] T014 [US1] Add a Sign out control and the approval-state line in plain language (awaiting approval or approved) in `counselor-portal/public/app.js` and `index.html` (FR-016) *(verified 2026-12-16 in a browser against staging: header shows Awaiting approval; Edit profile refills the saved values)*

**Checkpoint**: sign-in works end to end against staging (manual).

---

## Phase 4: User Story 2 - Complete one-time setup (P1)

**Goal**: Counselor saves name, bio, photo, timezone, working hours and lengths; invalid input is refused with a named reason.

**Independent Test**: Valid submit saves the profile; each invalid case in quickstart step 3 is refused.

- [x] T015 [P] [US2] Implement `serializeWorkingHours`, `deserializeWorkingHours`, `collectDurations`, `validatePhoto` in `counselor-portal/public/lib.mjs` per contracts/lib-module.md, using `data-model.md Counselor.working_hours`, `Counselor.allowed_durations`, `Counselor.photo_url`; the form offers `mon` to `fri` only; the stored shape is `{ mon: [["HH:MM","HH:MM"], ...], ... }`, a list of start/end pairs per day, as `supabase/functions/_shared/availability.ts` reads it (checked); days that already hold more than one range are shown read-only and saved unchanged; no backend change
- [x] T016 [P] [US2] Write tests in `counselor-portal/lib.test.mjs`: reversed hours, no day set, no length, bad photo type, oversize photo, round trip of working hours
- [x] T017 [US2] Build the onboarding form markup in `counselor-portal/public/index.html`: name, bio, photo input, timezone select, a row per weekday Monday to Friday, four length checkboxes; limits per `data-model.md Counselor.name`, `Counselor.bio`, `Counselor.timezone` *(verified 2026-12-16 on staging with a real Google account: sign-in, setup form, profile save and photo upload)*
- [x] T018 [US2] Implement photo upload to `<uid>/<filename>` and form submit in `counselor-portal/public/app.js`; the update must never send `approved` or `calendar_connected` (FR-007); show the database's reason on refusal *(verified 2026-12-16 on staging with a real Google account: sign-in, setup form, profile save and photo upload)*
- [x] T019 [US2] Pre-fill the form for returning counselors and allow editing (FR-008); after a first save show "awaiting approval" *(verified 2026-12-16 in a browser against staging: header shows Awaiting approval; Edit profile refills the saved values)*

**Checkpoint**: setup works; bookable only after the operator flips approval.

---

## Phase 5: User Story 3 - See upcoming sessions (P2)

**Goal**: Onboarded counselor sees upcoming confirmed sessions in their timezone.

**Independent Test**: Seed confirmed, cancelled and past bookings; only upcoming confirmed show, in order, student name only (quickstart step 5).

- [x] T020 [P] [US3] Implement `formatSession` in `counselor-portal/public/lib.mjs` per contracts/lib-module.md (counselor timezone, placeholder name)
- [x] T021 [P] [US3] Write tests for `formatSession` in `counselor-portal/lib.test.mjs` (DST day, missing name)
- [ ] T022 [US3] Add the sessions list markup to `counselor-portal/public/index.html` and render it from `rpc("counselor_upcoming_sessions")` in `counselor-portal/public/app.js`, with an empty state and a load-error state (FR-009, FR-010) *(written, not yet run in a browser; confirm at the staging checkpoint)*

---

## Phase 6: User Story 4 - Cancel an upcoming session (P2)

**Goal**: Counselor cancels one session after confirming; the list and calendar stay in sync.

**Independent Test**: Cancel a seeded session more than an hour out; it leaves the list and the student sees it cancelled (quickstart steps 6 and 7).

- [x] T023 [P] [US4] Implement `canCancel` and `syncMessage` in `counselor-portal/public/lib.mjs` per contracts/lib-module.md
- [x] T024 [P] [US4] Write tests for `canCancel` (past, under 1 hour, exactly 1 hour, far future) and `syncMessage` in `counselor-portal/lib.test.mjs`
- [ ] T025 [US4] Add a Cancel button and a confirm/dismiss prompt per row in `counselor-portal/public/app.js`; call `cancel-booking`; on 200 show `syncMessage`, on 4xx show the server's reason and keep the row, on network or 5xx show "Could not confirm" and refresh the list (FR-011 to FR-014) *(written, not yet run in a browser; confirm at the staging checkpoint)*
- [ ] T026 [US4] Disable the button while the request runs and refresh the list from the server after any result, so a second tab cannot show a stale cancellable row (spec edge case) *(written, not yet run in a browser; confirm at the staging checkpoint)*

---

## Phase 7: User Story 5 - Reconnect a lost calendar connection (P3)

**Goal**: A revoked connection shows a clear banner with one-click reconnect.

**Independent Test**: Mark a counselor disconnected; banner shows; reconnect clears it (quickstart step 8).

- [ ] T027 [US5] Show a banner above everything when `data-model.md Counselor.calendar_connected` is false, with a Reconnect button that re-runs the sign-in flow from T011 and T012 (FR-015) *(written, not yet run in a browser; confirm at the staging checkpoint)*
- [ ] T028 [US5] After reconnect, reload the counselor row and clear the banner only when the row shows connected *(written, not yet run in a browser; confirm at the staging checkpoint)*

---

## Phase 8: Polish and cross-cutting

- [x] T029 [P] Write `counselor-portal/README.md`: local run, deploy to Netlify or Vercel with no build, Supabase Auth redirect URL, Google OAuth client redirect, and the warning that the consent screen must leave Testing status before real counselors
- [x] T030 [P] Review all portal network responses and rendered text for student or guardian contact detail (SC-004); fix any leak
- [x] T031 Run `node --test counselor-portal/lib.test.mjs counselor-portal/contrast.test.mjs` and `npm test`; confirm existing suites are unchanged
- [ ] T032 Before the walkthrough, check whether the `sync-calendar` worker is scheduled on staging (unverified; `cancel-booking` deletes the Google event itself, the worker only covers retries and the hourly spot-check) and schedule it per the README if not. Also before any remote push of the migration: read-only query on staging for counselors whose name or bio would fail the new length checks (an empty bio fails). At the walkthrough, check browser localStorage for a stored provider_refresh_token (T012 says drop it); 	okenSent resets on reload, so a stored token would be re-posted. Then walk [quickstart.md](./quickstart.md) section 4 against the staging project with a test Google account and record results (user-run, needs staging and a real account)

---

## Phase 9: Join link, photo path and the confirmed UI (from [ui-brief.md](./ui-brief.md))

Order: spec edits are already done (FR-009, FR-006, SC-004 note, data-model Session row and `Counselor.photo_url`, backend-calls, research). T033 to T036 first, then the restyle. Nothing here touches staging until T041, which needs the owner's OK.

- [x] T033 Read-only first: query staging for the current `photo_url` values (service role, print only whether each is null, a full address or a path). Then create migration `supabase/migrations/<timestamp>_portal_join_link_and_photo_path.sql`: `drop function public.counselor_upcoming_sessions()` and recreate it returning `id, start_time, end_time, student_name, meet_link` (Postgres cannot change returned columns with `create or replace`), repeating the `revoke ... from public, anon` and `grant execute ... to authenticated`; rewrite existing `counselors.photo_url` full addresses to the path after `/counselor-photos/`; then add a check that `photo_url` is null or exactly the row's own id, a slash and one plain file name (`^<id>/[A-Za-z0-9_-][A-Za-z0-9._-]*$`) per `data-model.md Counselor.photo_url` *(done 2026-12-16, local only; staging untouched)*
- [x] T034 Update `supabase/tests/db/11_counselor_portal.sql`: five columns now (not four), `meet_link` null stays null, a full web address in `photo_url` is refused, a path in the counselor's own folder is accepted, a path in another counselor's folder is refused. Run `npx supabase db reset` and `node supabase/tests/db/run.mjs` (PowerShell) *(done 2026-12-16, local only; staging untouched)*
- [x] T035 [P] Add `groupByDay(sessions, tz, nowMs)` to `counselor-portal/public/lib.mjs` returning ordered groups labelled "Today", "Tomorrow", then "Sat, Dec 19", with the day worked out in the counselor's saved time zone and never the browser's; tests in `counselor-portal/lib.test.mjs` for a session near midnight, a viewer in a different zone, a DST change day, and an empty list *(done 2026-12-16; day key built with `formatToParts`; also run with the machine zone forced to Pacific/Kiritimati and Pacific/Pago_Pago, all passing)*
- [x] T036 In `counselor-portal/public/app.js` store only the object path from the upload in `photo_url` and build the display address with `getPublicUrl`; update the form preview. The student app (plan 4) builds photo addresses from the path the same way; `specs/002-counselor-booking-app` already says so (data-model, backend-calls, bookings-module, T012) *(done 2026-12-16; checked by script on the local stack: upload, save path accepted, fullPath and outside address refused, read back returns 200. Until the migration reaches staging, the staging test row''s full address makes its preview break; no fallback was added on purpose)*
- [x] T042 Replacing a photo on purpose deleted nothing, so the old file stayed publicly readable. Now the old file is removed only after the profile save succeeds (a failed save keeps it). Testing `remove()` by script first found it silently deleted nothing: Storage must be able to read a row before it will delete it, so the local migration 20261216130000 gains a SELECT policy limited to the counselor's own folder (safe: uploads no longer use upsert, and the bucket is public anyway). Both outcomes are in the browser checks. Old files from before this change, and files from a save the counselor abandons, are not cleaned up.

## External review round (2026-12-16, a second reviewer read e5908ed)

- [x] R1 (P1) `save-calendar-token` now reads the `scope` Google returns and refuses (400) a token missing either calendar permission, so a counselor who declines Calendar is no longer marked connected (FR-003). Needs the function REDEPLOYED to staging; unit, e2e (41) and a fake-Google case added.
- [x] R2 (P2) The session list keeps a session until it ENDS, not until it starts, so Join stays available while it is under way (changed in the still-local migration; db test added with a session under way and one that ended).
- [x] R3 (P2) Returning to the tab no longer resets an unsaved form (a repeat SIGNED_IN for the same person is ignored).
- [x] R4 (P2) A profile that fails to load shows its own "could not load, try again" card instead of the calendar sign-in.
- [x] R5 (P2) A save followed by a failed reload says so instead of "Saved".
- [x] R6 (P3) The photo preview is hidden again when a profile has no photo. Not browser-checked (cannot happen with one cached profile per page); a one-line change.
- [x] R7 (P3) Each working-hours time box has its own accessible name ("Monday start time").
- [x] R8 (P3) A clock time that happens twice when clocks go back (1:30 AM CDT then CST) now shows its zone abbreviation; ordinary times stay plain.
- [x] R10 A failed reload after a successful save no longer brings back the deleted old photo path: the page remembers what it just saved before the reload (check added, red without the fix).
- [x] R11 Returning to the dashboard tab re-reads the sessions, but not while a Cancel question is open, and never touches the profile form (two checks, each red without its part).
- [x] R12 The under-way-session browser check no longer asserts "Today" (it broke for a few minutes after midnight); it asserts order, a day heading and Join instead. Not run across a real midnight.
- Note: run `npx supabase db reset` after the browser checks and before the database suites, because the checks seed bookings and suite 08 counts them.
- [ ] F1 Follow-up (not blocking): make the database suites independent of the browser checks. Today suite 08 counts every booking, so `db reset` must run in between. Options: have `dev/check.mjs` clean up the bookings it seeds, or have suite 08 count only its own rows.
- [ ] F2 Follow-up (not blocking): a dashboard refresh race. The tab-return refresh (R11) checks that no Cancel question is open when it starts, but a Cancel could be opened while the re-read is still in flight and the redraw would then close it. Re-check the guard when the reply arrives (or ignore the reply if a Cancel is open by then), and add a browser check that opens Cancel during a slow re-read.
- [x] Staging, applied with the owner's OK on 2026-12-16: migration `20261216130000` (remote now reports up to date) and `save-calendar-token` redeployed (version 3 to 4). Not yet exercised: the scope check against a real declined-permission sign-in.
- [ ] R9 Hover appearance and keyboard focus rings have only CSS and contrast tests behind them, no capture. Include them in the T041 walkthrough, with a screenshot of each.
- [x] T037 Restyle `counselor-portal/public/style.css` and `index.html` to the confirmed brief: tokens as CSS variables (deep-purple header, lavender ground, AA-checked pairs), system font scale, header with status chip and sign out, centered 760px column, progress line, session rows with the length bar (four purple steps, length always written), real focus rings, 44px targets, 360px and up, `prefers-reduced-motion` *(done 2026-12-16: all 22 ids app.js uses still exist; new tested progressSteps drives the progress line; counselor-portal/contrast.test.mjs checks 30 color pairs from the stylesheet itself, including the 3:1 bars and focus rings; seen at 1280 and 375 wide through the local-stack harness now in `counselor-portal/dev/` (own server on port 3001 answering /config.js with the local stack, seed script, Playwright checks; see its README): signed-out, setup form, awaiting approval and dashboard; fixed phone hours rows from that. Session rows still use the old markup until T038.)*
- [x] T038 Rewrite the dashboard rendering in `counselor-portal/public/app.js` per ui-brief section 4C: day groups from T035, Join link only when `meet_link` is not null, inline two-step Cancel (focus moves to "Keep", change announced, no `confirm()`), disabled Cancel with the reason written beside it, skeleton rows while loading, empty text by status, load error with Try again *(done 2026-12-16. Pure logic is unit-tested: time-only formatter across a DST change, length bar step, https-only Join address, cancel reason in minutes. The page was driven by real clicks in Chromium against the local stack with a seeded counselor in London time: day headings, Join only where a link exists, disabled Cancel with its reason written beside it, two-step cancel with focus on Keep, Keep restoring focus, a refused cancel, a successful cancel (function reply stubbed; the database change made the way the real function does), skeleton rows, the load error with Try again, and the empty text by status. That run caught a real bug (focus lost after a refused cancel because the re-read rebuilt every row); fixed and shown red without the fix. Repeatable with `node counselor-portal/dev/check.mjs` (22 checks). NOT verified: the real cancel-booking function and Google (T041).)*
- [x] T039 Sign-in card with the Google-matching permission list and the accurate privacy line (portal shows no contact details; the Google invite lists student and guardian), setup form in three sections with per-field errors and first-bad-field focus, sticky Save on phone, reconnect banner with a real button, one message area with a live region and a Dismiss button (no auto-clear) per ui-brief sections 4A, 4B, 4D, 4E *(done 2026-12-16. New tested logic: validateProfile (all problems at once, per field, page order) and saveErrorMessage (the three database check names become plain sentences). Browser checks in counselor-portal/dev/check.mjs, 42 in all, against the local stack: live regions rendered from load and never display:none; Dismiss on errors, focus to main; next action clears the message; errors beside fields with aria-invalid and aria-describedby, summary above, first bad field focused, fixing a field clears its error; real save and photo upload to the local database (photo stored as an own-folder path); exact first-save message; stubbed 400 constraint and 500 failures; reconnect banner with icon and real button (the check caught that an SVG has no .hidden property); both sign-in variants. Deviations from the brief, on purpose: hours stay time inputs (not selects), no separate Replace-photo button, progress line has three steps. The two calendar permission lines are copied word for word from Google's scopes reference (calendar.events and calendar.freebusy, the scopes app.js requests); the identity line is only summary-sourced and unverified, and whether Supabase adds email and profile scopes on its own is unverified. Compare with the live consent screen at T041 and fix any difference. Review fix: Edit profile now clears the chosen photo, so later saves no longer upload it again (red without the fix: two files in the bucket; green with it); 44 checks. Reconnect and Continue with Google were not clicked (no Google sign-in locally).)*
- [x] T040 Checks per ui-brief section 7 (the direction contract was written before T037; no detector output appeared after the T037 edits, so do the one `impeccable detect --json` run here, after T038 and T039): `impeccable first-viewport` capture at desktop and phone width driving the real states, one `impeccable detect --json` run, the finish reviewer, then the documenter writes `counselor-portal/DESIGN.md`; run the `web-design-guidelines` review; `node --test counselor-portal/lib.test.mjs counselor-portal/contrast.test.mjs`, `node supabase/tests/db/run.mjs` and `npm test` stay green *(done 2026-12-16. Direction contract written before T037 and amended once (progress line only while setup is unfinished; one filled Join). `impeccable first-viewport` was run but captured a blank page before sign-in finished, so its pass/fail lines were discarded; the ten signed-in captures in .impeccable/review/ were taken with counselor-portal/dev/snap.mjs instead. Detector: run three times, not once (one finding, an img with no src, fixed; the next two runs clean). web-design-guidelines review: skip link, theme-color, field names and autocomplete, image size, touch-action, text-wrap balance, scroll padding under the sticky Save, hover on Join, ellipsis characters and a Saving text fixed; sentence-case copy kept on purpose (brief), no unsaved-changes warning (not asked for). Finish reviewer: disposition fix with 8 findings, all applied; a second pass found one regression (phone header wrapping on the long Awaiting approval chip), fixed; the final pass returned ship. Later review fix: Keep no longer demotes the filled Join (check added, 47 browser checks). Documenter wrote counselor-portal/DESIGN.md and counselor-portal/.impeccable/design.json; its tonal ramps were its own synthesis, so they were removed from the sidecar and generatedAt set to the real time. ::selection, caret-color, text-underline-offset and color-scheme were added but only confirmed by reading the CSS, not in a capture. 58 unit and contrast tests, 45 browser checks pass.)*
- [ ] T041 User-run, needs the owner's OK before each write to staging: dry-run then apply the T033 migration with `npx supabase db push --remote`; run the declined-permission sign-in (quickstart step 2) to confirm the 400 message (closes T012); approve the second test counselor; make one booking through `create-booking` (sends real invites to account B, `STUDENT_EMAIL` and `GUARDIAN_EMAIL`). Release order: the T033 migration goes to staging only once T036's `app.js` is the code being served, because the old `app.js` saves a full address after an upload and uses `photo_url` directly as the preview image, both of which break once the rule is in place and walk the sessions list, Join link and Cancel in a browser (closes T022 and T025 to T028)

---
## Dependencies and Order

- Phase 1 then Phase 2, which blocks everything else.
- US1 first (sign-in is needed to test anything). US2 depends on US1. US3 and US4 depend on US1 and the Phase 2 migration. US5 depends on US1.
- US4 builds on the list from US3 (same view), so do US3 before US4.
- Within a story: lib functions and tests, then markup, then wiring.

## Parallel Opportunities

- T002, T003, T004 together.
- T006 with T009 and T010 after T005.
- T015 and T016, T020 and T021, T023 and T024 are each a pair of files that can be done alongside other stories' lib work, since they all touch `lib.mjs` in different functions (merge carefully) and `lib.test.mjs`.

## Implementation Strategy

- **MVP**: Phases 1 to 4 (US1 and US2). That gives a signed-in, set-up counselor who can be approved and booked.
- Then US3 and US4 for the session list and cancel, then US5.
- Stop after Phase 4 for a first staging check before building the rest. (Done 2026-12-16: sign-in, profile save and photo upload verified.)
- Phase 9 comes last: T033 and T034 (migration and test), T035 and T036 in parallel, then T037 to T039, then T040, then T041 with the owner.
