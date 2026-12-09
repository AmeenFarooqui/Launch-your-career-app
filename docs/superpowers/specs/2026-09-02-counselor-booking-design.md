# Counselor Booking — Launch Your Career

**Date:** 2026-09-02
**Status:** Approved design. Extends the [Supabase backend design](2026-07-10-supabase-backend-design.md); builds on the existing anonymous-auth Expo app.

## Goal

Let students browse a pool of counselors (not just their own school counselor), pick one, book a video session of a length the counselor offers, and manage that booking (reschedule/cancel) — with a Google Meet link generated automatically, a guardian kept in the loop, and a post-session star rating.

## Constraints

- Students keep using anonymous Supabase auth — no forced real-identity migration. A real email is only collected the first time a student books.
- Counselors are a second identity type in the *same* `auth.users` table, authenticated via Google OAuth through Supabase Auth (not anonymous) — used both for portal login and for granting Calendar access in one step.
- Google Calendar + Meet only. No Zoom, no Outlook. One provider, one OAuth integration.
- No payments in v1. Sessions are free.
- Counselor onboarding (profile + Calendar connection) happens on a **separate minimal static web portal** (plain HTML/JS + supabase-js, hosted on Vercel/Netlify), not inside the Expo app. The portal does exactly two jobs: one-time setup, and a way to cancel an upcoming session. Nothing more.
- **External prerequisite, not code:** the Google Cloud project's OAuth consent screen must be moved out of "Testing" publishing status (or complete Google's verification for the sensitive `calendar.events` scope) before onboarding real counselors. In Testing mode, refresh tokens for sensitive scopes expire after 7 days and the app is capped at 100 authorized users — unusable for production beyond a demo. This is a lead-time risk to plan around, not an engineering task.
- Counselors are approved manually (a human glances at their portal-submitted profile and flips a flag) — **this is not a background check or credential verification**, and carries no legal weight. Given the audience is 14–18-year-olds meeting an outside adult 1:1, this limitation is stated explicitly rather than implied.

## Schema

Extends the 5 existing tables (`profiles`, `questions`, `answers`, `rewards`, `redemptions`).

| Table | Columns | Notes |
|---|---|---|
| `profiles` (extended) | + `email`, + `guardian_email`, + `push_token` | Both emails collected together, required, the first time a student attempts to book. `guardian_email` must differ from `email` (rejected if equal — blocks the trivial self-approval bypass; this does *not* verify the address actually belongs to a guardian, which stays out of scope). |
| `counselors` | `id` (PK, FK `auth.users` — the counselor's Google-authenticated identity), `name`, `bio`, `photo_url`, `timezone` (IANA string), `working_hours` jsonb, `allowed_durations` int[] (subset of `{30,60,90,120}`, at least one required), `approved` bool default false, `calendar_connected` bool default false | Row created on first portal login; not bookable until `approved = true` (manual) and `calendar_connected = true`. |
| `counselor_tokens` | `counselor_id` (PK, FK `counselors`), `refresh_token` | **Separate table, zero client-facing RLS policies, service-role access only.** Kept apart from `counselors` because Postgres RLS is row-level, not column-level — a client-readable `counselors` row would otherwise leak this column to its own owner. |
| `bookings` | `id`, `student_id`, `counselor_id`, `start_time`, `end_time`, `meet_link`, `status` ('confirmed'\|'cancelled'), `created_at` | See constraint below. Rows are never deleted (kept for review-eligibility and history), only status-flipped. |
| `reviews` | `booking_id` (unique FK), `rating` smallint 1–5, `created_at` | Rating only — no comment field, so no moderation surface exists to build. |

**Overlap constraint** (needs `CREATE EXTENSION IF NOT EXISTS btree_gist;`):

```sql
ALTER TABLE bookings ADD CONSTRAINT no_overlapping_bookings
  EXCLUDE USING gist (
    counselor_id WITH =,
    tstzrange(start_time, end_time, '[)') WITH &&
  ) WHERE (status = 'confirmed');
```

The `WHERE (status = 'confirmed')` clause is load-bearing, not decoration: without it, a cancelled booking's old time range would still count as a conflict forever, permanently blocking that slot after a single cancellation. A plain `UNIQUE(counselor_id, start_time)` was considered and rejected — with variable session lengths, two bookings can have different start times and still overlap (3:00–4:30 vs 3:30–4:00), which a start-time-only uniqueness check would miss.

This constraint — re-checked by Postgres on every `INSERT` and `UPDATE` — is the actual source of truth for "is this slot taken." The freebusy check is a pre-filter: `get-availability` uses it to avoid offering taken slots, and `create-booking`/`reschedule-booking` repeat it so a client cannot submit a time that was never offered. The constraint is what prevents a real double-book under concurrent requests.

## Trusted logic (Edge Functions)

All booking writes go through these functions using the service role — there is no direct client `INSERT`/`UPDATE` on `bookings`, because the validation (duration checks, lead-time cutoffs, the Google Calendar API call) can't be expressed as a row-level policy.

### `save-calendar-token(provider_refresh_token)`
Called by the portal immediately after the Google OAuth redirect completes (the refresh token is only available in that window — Supabase does not re-surface it later). First proves the token works by exchanging it with Google (a bad token is rejected), then persists it into `counselor_tokens` keyed by the caller's `auth.uid()`. The portal always requests the OAuth flow with `access_type: 'offline'` and `prompt: 'consent'`, so a fresh refresh token is issued on every login, not just the first.

### `get-availability(counselor_id, duration_minutes)`
0. Requires a logged-in caller (each call hits Google).
1. Reject if `duration_minutes` is not in that counselor's `allowed_durations` (defense in depth — the app UI already only offers valid options, but the function doesn't trust the client).
2. Refresh a Google access token from the stored refresh token; call `freebusy.query`.
3. Intersect busy blocks with `working_hours` (converted using the counselor's stored `timezone`, DST-safe). A counselor with no `timezone` is not bookable.
4. Return start times on a 30-minute grid, at least 2 hours from now, over the next 14 calendar days, where a full `duration_minutes`-long window is free and at least 15 minutes clear of any busy block.
5. On `invalid_grant` from Google (token revoked): flip `calendar_connected = false`, return "unavailable."

### `create-booking(counselor_id, start_time, duration_minutes)`
1. Validate input types, `duration_minutes ∈ allowed_durations`, `start_time ≥ now() + 2h`, that the student has fewer than 3 upcoming confirmed bookings, and that `start_time` is a slot `get-availability` would offer (working hours, 30-minute grid, live freebusy).
2. Validate the caller's profile has `email` and `guardian_email` set (`guardian_email ≠ email`) **and that both addresses are verified** (see "Email verification" below); if missing or unverified, the app collects and verifies them first via a one-time flow before calling this.
3. Compute `end_time = start_time + duration_minutes`.
4. Create a Google Calendar event on the counselor's calendar: `conferenceData.createRequest` (auto-generates the Meet link), attendees = student's email + counselor + guardian's email (`optional: true`), `guestsCanInviteOthers: false`, `sendUpdates: 'all'`. **This single call is the entire notification mechanism** — Google emails the confirmation to all three parties natively; no separate email service exists in this design.
5. Insert the `bookings` row. If the exclusion constraint rejects it (lost a race to a concurrent booking), delete the just-created Calendar event and return "slot no longer available."
6. Best-effort Expo push to the student's `push_token` (non-blocking — booking succeeds even if push fails or no token is on file).

Note on the guardian attendee: because they're a real Calendar attendee (not a stripped-down notice), they receive the same Meet link and could join the live call. This is intentional — for this app's minor-safety context, standing parental access to observe is the desired behavior, not an accidental leak.

### Booking safety and calendar sync (implemented 2026-12-08)
- **Atomic reservation.** `create-booking` calls the database function `reserve_booking`, which takes a per-student lock and a share lock on the counselor row, then checks the counselor is approved and connected, checks the student has fewer than 3 upcoming confirmed bookings, and inserts. Simultaneous requests cannot exceed the cap, and a deactivation waits for any in-flight booking (so its sweep sees it), while a booking that starts after a deactivation is refused. `reschedule-booking` uses `reschedule_booking_row` with the same counselor lock.
- **15-minute gap in the database.** The exclusion constraint reserves each booking plus 15 minutes after it, so two bookings can never be closer than 15 minutes even when requested at the same instant.
- **Durable Google sync.** A booking is the source of truth. Every change that Google must hear about marks the booking `sync_status = 'pending'` in the same statement. The `sync-calendar` worker claims due rows (exponential backoff; after 10 attempts it stops claiming and records `sync_error`), reads the current booking row, and makes Google match it: delete if cancelled, create the event if it is missing, patch only if the times differ, and fetch a Meet link that was not ready. A confirmed booking only counts as synced once it has a Meet link.
- **Ordering of Google writes: three layers.** (1) *Etag-conditional updates.* Every change to an existing event is sent with the event's etag (`If-Match`), so if the event changed since it was read, Google itself refuses the write (412). This is what makes a delayed older write harmless, including one Google received but applied only after our request timed out, which a timeout cannot cancel and a lease cannot detect. (2) *A write lease with an owner.* Each booking has a short lease (`acquire_sync_lease`, 60 seconds) that returns a unique lease id; release and acknowledgement only clear it when they present that id, so a stalled writer cannot free the next writer's lease. A request that cannot get the lease leaves the booking `pending`. (3) *Acknowledge against the pushed state.* `mark_booking_synced` marks a booking synced only if it still has the state that was pushed (and, when confirmed, a Meet link); otherwise a booking that believed it was in sync goes back to `pending`, due now. Every Google request also times out after 15 seconds (`GOOGLE_TIMEOUT_MS` overrides this in tests only).
- **The worker re-reads after leasing.** It claims a batch, then for each booking takes the lease and re-reads the row before acting, skipping work that finished in between (for example a booking cancelled and its event deleted after the claim), so a stale claimed copy can never recreate a cancelled invite.
- **Recipients are fixed at reservation.** The student and guardian addresses are copied into `booking_recipients` (no client access) in the same transaction as the reservation; the immediate invite and any later recovery use that pair, so editing the profile cannot redirect an invite. Rows back-filled by the migration come from the profile as it is at migration time and cannot prove the original recipients, so they are marked `confirmed = false` and the worker refuses to recreate an invite from them until an operator reviews them. The Meet link is compared with the event's on every reconciliation, so a replacement link (recreated event) is stored even if it only appears on a later retry.- **Recovery racing the original request.** If the worker created the event first, the original request gets a 409 for our event id, reads that event and carries on instead of cancelling the booking.- **Reserve first, then invite.** `create-booking` reserves the booking before creating the Google event, using an event id chosen by us. A refused booking never sends an invite, and if the request dies after reserving, the worker creates the event itself (or deletes it if the booking was cancelled). Reschedule and cancel responses include `sync_status` so the app can show that an invite is still catching up. A reschedule is refused (and nothing changes) if Google is unreachable during the pre-checks (token refresh, live availability); only failures after the database change are queued.
- **Deactivation is one transaction.** `deactivate_counselor_row` revokes approval and cancels every upcoming booking together, queuing each for Google.
- **A counselor deleting the event by hand.** The worker spot-checks upcoming confirmed bookings that are in sync (at most about once an hour each, ten per run) by reading their event from Google. The evidence is tiered, because Google answers 404 both for "deleted" and for "you cannot see this calendar":
  - *Proof:* Google returns the event with status `cancelled`. The booking is cancelled (`cancel_reason = 'calendar_event_deleted'`), marked synced so nothing retries it, and a push notification is attempted for the student (a push is attempted when they have a token; delivery is not guaranteed).
  - *Not proof by itself:* the event is merely missing (404). Each booking records the Google account its invite is created on (`bookings.calendar_id`), written BEFORE the invite is sent: `create-booking` passes the account of the credential it is about to use. Accounts are read from the credential itself (the `id_token` Google returns with each access token; the portal requests the `openid` scope and `save-calendar-token` refuses a token without it). A missing event counts as a deletion only when the account of the credential that made THAT request equals the booking's account. Otherwise the result is "unverifiable": nothing is cancelled, the booking id is returned and `sync_error` says a person needs to look. The same rule covers deletion (a 404 on delete only completes a cancellation on the booking's own account; otherwise it stays pending, visibly) and recovery (a never-confirmed invite is only re-created on the booking's own account, because the first attempt may have created it there just before dying).
  - *Never:* an error (outage, expired token, timeout) cancels anything.
  - *Never resurrect:* once an invite is confirmed to exist (`invite_created_at`), a missing event is not recreated by the retry path (only a booking whose invite was never confirmed, meaning the creating request died, is). An event that is cancelled is never patched back to life, and a reschedule of a session whose event is deleted or missing is refused before anything changes (409).
  - Limits: the check runs roughly hourly, so a deletion can go unnoticed for an hour or more depending on the worker schedule; a counselor MOVING an event by hand is not detected; bookings made before `calendar_id` existed have an unknown identity and are only cancelled on the "proof" tier; and the other attendees' own emails about the deletion are Google's, sent only if the counselor chose to notify guests.- **Operations.** `select id, sync_error from bookings where sync_status = 'pending' and sync_attempts >= 10;` lists exhausted syncs and `select public.requeue_failed_syncs();` puts them back in the queue.
### Email verification (required before a first booking)
**Why:** accounts are anonymous and free, and `create-booking` makes the counselor's Google account email both addresses. Without proof of ownership, anyone could use a counselor's account to send invites to arbitrary people, including a minor's contact details. Both the student's and the guardian's address must be verified.

**Design (revised 2026-12-08 after review):** verification is independent of Supabase accounts. An earlier idea used Supabase's email OTP sign-in on a throwaway client and deleted the resulting user; that is unsafe because an OTP sign-in can resolve to an EXISTING account (a guardian who is also a counselor), and cleaning up would delete a real person's account. Nothing in this design creates, signs in to, or deletes an auth user.
- `email_challenges(id, user_id, purpose, email, code_hash, expires_at, attempts, consumed_at)`: one row per code sent, bound to the requesting student and the exact address. RLS on, no client policies.
- `send-email-code` Edge Function: authenticated; generates a random 6-digit code, stores only its hash, expires in 10 minutes, and emails it through a transactional email provider. Rate limits: at most 3 codes per address per hour and 10 per student per day.
- `verify-email-code` Edge Function: authenticated; checks the code with a constant-time comparison, at most 5 attempts per challenge, not expired, not already used, and that it belongs to the caller and to that address. A challenge is single use. On success it writes `email_verifications(user_id, email, verified_at)` (no client policies).
- `reserve_booking` reads the profile's two addresses ONCE (a single statement, so both come from the same committed row, not two separate reads that could see different values), requires a verification row for exactly those two values, and inserts those same values into `booking_recipients`. Editing an address on the profile therefore invalidates it automatically, and nothing can slip in between the check and the reservation.
- Concurrency: consuming a challenge is one atomic statement (`update ... set consumed_at = now() where id = ... and consumed_at is null and expires_at > now() and attempts < 5 returning ...`), failed attempts are counted with an atomic increment, and send limits are enforced in the same statement that inserts the challenge, so simultaneous requests cannot bypass them.
- `create-booking` also checks early so the student gets a clear message ("Verify your email and your guardian's email before booking") instead of a late database error. It answers 403 with `{ "error": "...", "code": "emails_unverified" }`; the app uses that code (not its own reading of the profile) to open the verification flow.
- **Needs a transactional email provider** (for example Resend, Postmark, or any SMTP service): an API key stored as an Edge Function secret. This is the one new external dependency; the same provider can also be set as Supabase's custom SMTP for auth emails, which production needs anyway because the built-in mailer allows only a few emails per hour.
- Tests required: a guardian address that already belongs to a counselor is verified without touching that account; a code cannot be used by another student, for another address, twice, after expiry, or after 5 wrong tries; rate limits hold; an address changed after verification blocks booking; the lifecycle script verifies its test addresses first (or inserts the verification rows with the service role).
### `cancel-booking(booking_id)`
Self-service only (student or counselor on that row). Guards: `start_time > now()` (can't cancel something that already happened) and `now() < start_time - 1h` (can't cancel last-minute). Deletes the Calendar event (`sendUpdates: 'all'` notifies everyone), sets `status = 'cancelled'`.

### `reschedule-booking(booking_id, new_start_time, new_duration_minutes)`
Student-only. Guards on **both ends**: the booking being left must satisfy `start_time > now()` and `now() < start_time - 1h`; the new slot must satisfy `new_start_time ≥ now() + 2h` and `new_duration_minutes ∈ allowed_durations`, and the new start must be an open slot (same check as create, ignoring the booking's own calendar block). Duration is freely re-pickable, not locked to the original — it's the same picker UI as a fresh booking. `PATCH`es the *same* Calendar event's start/end (same event thread, same Meet link), `sendUpdates: 'all'`. Updates `bookings.start_time`/`end_time` (re-checked against the exclusion constraint on `UPDATE` — a reschedule can't land on top of another booking either).

### `deactivate-counselor(counselor_id)`
Revoking approval cancels the counselor's upcoming bookings in the SAME database change, however it is done (dashboard, SQL, this function): the trigger `counselors_cancel_bookings_on_unapprove` fires on `approved` going from true to false, sets `cancel_reason = 'counselor_deactivated'` and queues each booking for the sync worker, which deletes the invites. No webhook is used: an earlier webhook design revoked approval from the payload, so a late delivery could undo a reapproval. This function is an operator tool (service key, `{ counselor_id }` only) that revokes and then tries the Google deletions immediately, returning the bookings that need a personal follow-up. Cancelling this way is a **privileged path that bypasses the 1h/2h self-service cutoffs** — those exist to stop students/counselors from cancelling on each other, not to block an operator removing someone for cause. Loops over that counselor's future `confirmed` bookings: attempts to delete the Calendar event (which notifies everyone via `sendUpdates`) and sets `status = 'cancelled'`.

**Known accepted limitation:** if the counselor's own Google token is already dead (a plausible scenario for a for-cause removal — e.g. they revoked access themselves), the Calendar delete fails silently. The booking still flips to `cancelled` in the database, but nobody gets notified automatically and the Meet link isn't actually killed, since editing their calendar requires their own live token. This is documented as a **manual runbook step**: if a for-cause deactivation coincides with a dead token, the operator personally follows up with the affected student/guardian using the contact info already on file. No new email infrastructure was added to close this gap — it's rare enough (an admin-triggered removal *and* an already-revoked token, at the same time) to accept rather than build around.

## Security (RLS)

- `profiles`: existing rules, plus owner-only update of `email`/`guardian_email`.
- `counselors`: `SELECT` for authenticated users where `approved = true AND calendar_connected = true` (the public bookable pool); full `SELECT`/`UPDATE` of their own row where `id = auth.uid()`.
- `counselor_tokens`: no client-facing policies at all. Service role only.
- `bookings`: `SELECT` where `student_id = auth.uid() OR counselor_id = auth.uid()`. No client `INSERT`/`UPDATE`/`DELETE` — everything goes through the Edge Functions above.
- `reviews`: `INSERT` allowed only when `EXISTS (SELECT 1 FROM bookings WHERE id = booking_id AND student_id = auth.uid() AND status = 'confirmed' AND end_time < now())` — one review per booking (unique FK), only after it happened, only by the student who booked it, only if it wasn't cancelled. `SELECT` open to authenticated users (powers the average-rating display on counselor cards).

## App wiring

- New dependency: `expo-notifications` (best-effort push on booking events).
- New tab `app/(tabs)/counselors.jsx`: list of bookable counselors — photo, name, bio, average rating.
- Counselor detail screen: bio, a duration picker showing only that counselor's `allowed_durations`, then a slot picker (`get-availability`), then confirm. If the student's profile is missing `email`/`guardian_email`, a one-time modal collects both before the booking call fires.
- **My Bookings** screen: upcoming (reschedule/cancel, cutoffs enforced client-side for UX and server-side regardless) and past (leave a star rating if not already reviewed).
- All times are rendered in the device's local timezone at display time — no timezone is stored for students, only for counselors (whose working hours are meaningless without one).
- Push token is registered (best-effort, permission optional) and upserted to `profiles.push_token` on first launch.

**Inherited, not new:** because students remain on anonymous auth, uninstalling the app / clearing data loses booking history along with everything else tied to that anonymous identity — this is an existing limitation of the anonymous-auth model from the original backend spec, not something this feature introduces.

## Counselor portal

Static site (plain HTML/JS + supabase-js, no framework), hosted separately from the Expo app.

- **Sign in with Google** via Supabase Auth, requesting `https://www.googleapis.com/auth/calendar.events` and `https://www.googleapis.com/auth/calendar.freebusy` (`calendar.events` alone does not authorize `freebusy.query`), `access_type: 'offline'`, `prompt: 'consent'` — one login step yields both identity and calendar access. Immediately after the redirect, the page reads the `provider_refresh_token` from the session and posts it to `save-calendar-token`.
- **One-time onboarding form**: name, bio, photo (uploaded to a Supabase Storage bucket — public read, owner-only write), timezone, weekly working hours, and duration checkboxes (`30`/`60`/`90`/`120` min — the form won't submit with none checked).
- **Reconnect banner**: shown on login if `calendar_connected = false`.
- **Upcoming sessions list** (date/time/student name/duration) with a **Cancel** button, calling the same `cancel-booking` function students use. This is the entire extent of the portal's "dashboard" — no history, no stats, no reschedule-from-portal. Counselors already see their bookings on their own Google Calendar; this list exists only so a cancellation made here stays in sync with our database, which an edit made directly in Google Calendar would not.

**Known limitation, accepted:** a counselor DELETING a session in Google Calendar is noticed by the sync worker's spot-check, roughly hourly (see "A counselor deleting the event by hand" above), and the booking is cancelled. A counselor MOVING a session in Google Calendar is not detected, so counselors should use the portal for anything else that needs to stay in sync.

## Days off / holidays

No separate "vacation mode" feature exists or is needed. Availability is computed live from the counselor's actual Google Calendar via `freebusy.query` — if they block a day off on their real calendar, it's already unavailable to book. Do not rebuild this as a feature later; it's already covered.

## Delivery

- `supabase/migrations/*.sql` — new tables, RLS, the `btree_gist` extension and exclusion constraint, any supporting triggers.
- `supabase/functions/{save-calendar-token,get-availability,create-booking,cancel-booking,reschedule-booking,deactivate-counselor}/`.
- `counselor-portal/` — the static site, deployed separately (Vercel/Netlify).
- Prerequisite before onboarding real counselors: Google Cloud OAuth consent screen out of Testing mode (see Constraints).

## Testing

- One integration script: book a session → a concurrent request for an overlapping window is rejected by the DB constraint, not just the freebusy hint → reschedule (both cutoff directions enforced, duration changeable) → cancel (rejects a booking whose `start_time` has already passed) → review is blocked until `end_time` passes, allowed once after, rejected on a second attempt.
- Validation checks: `guardian_email == email` rejected; onboarding rejected with zero durations checked.
- `deactivate-counselor`: verify future bookings cancel, and that a dead-token counselor's bookings still flip to `cancelled` in the database with a flagged manual-follow-up marker.
- Manual-only (not automatable): the actual Google OAuth consent/token-capture flow, since it requires a real Google consent screen.
- Existing jest suite keeps passing.

## Explicitly skipped (YAGNI)

- Payments/Stripe — free in v1.
- Any calendar/video provider besides Google Calendar + Meet.
- A full in-portal booking dashboard, history, or stats beyond the minimal upcoming-sessions + cancel list.
- Review comments and any moderation/appeals system — ratings-only removed the need for this entirely.
- Rate limiting beyond what is listed (the 3-upcoming cap and the email-code send limits). A daily cap on bookings created per student is still worth adding with email verification; note that it limits one identity only, and new anonymous identities each get a fresh allowance, so verification is what actually protects recipients.
- Multi-device push tokens (one `push_token` per profile; a reinstall or new device overwrites it).
- Counselor background-check or credential verification — `approved` is a manual human glance, not vetting, and carries no legal guarantee.
- Automatic fallback notification when a counselor's token is dead during a for-cause deactivation — a documented manual runbook step instead of new email infrastructure.
- Counselor "vacation mode" — already covered by their real Google Calendar's busy blocks.
