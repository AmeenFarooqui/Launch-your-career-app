# Data Model: Counselor Booking in the Student App

Terminology: the spec's "Student account" is `Student profile` here, "Verification code" is `Email challenge`, and "Verified contact" is `Email verification`.

Existing tables used as is: `profiles`, `counselors`, `bookings`, `booking_recipients`, `reviews`. New items are marked.

## Student profile (`profiles`, existing)
`email`, `guardian_email`, `push_token`, `name` (the `name` column is added by the portal feature, 001 T005). `name` is optional, trimmed, 1 to 40 characters, and is the only student detail counselors see. Rules: both addresses required before a first booking; must differ (case-insensitive, trimmed); editing either invalidates its verification.

## Email challenge (NEW `email_challenges`)
`id`, `user_id`, `purpose`, `email`, `code_hash`, `expires_at` (10 min), `attempts` (max 5), `consumed_at`, `created_at`. No client access. Limits: 3 per address per hour, 10 per student per day. Single use.

## Email verification (NEW `email_verifications`)
`user_id`, `email`, `verified_at`. No client access. A booking needs a row for exactly the profile's current email and guardian email.

## Booking (`bookings`, existing)
Fields used by the app: `id`, `counselor_id`, `start_time`, `end_time`, `meet_link`, `status` (confirmed, cancelled), `cancel_reason`, `sync_status` (pending, synced), `sync_error`. Students read only their own rows.

State transitions the app triggers: confirmed to cancelled (student cancel, or counselor deactivation); start and end change on reschedule while the meeting link stays.

## Review (`reviews`, existing; changed)
Add `counselor_id`, set by a trigger from the booking, never by the client. One per booking. Insert only by the booking's student, after it ended, if not cancelled.

## Counselor rating (NEW view `counselor_ratings`)
`counselor_id`, `avg_rating` (2 decimals), `review_count`. Built from `reviews` only. No row means "no ratings yet".

## Counselor card (read model)
From `counselors` where approved and calendar connected: `id`, `name`, `bio`, `photo_url`, `allowed_durations`, plus rating from the view. `photo_url` is an object path (`<counselor id>/<file>` in the public `counselor-photos` bucket), not a web address; the app builds the display address with the Supabase storage `getPublicUrl`.

## Account deletion (NEW routine)
Cancels the student's upcoming confirmed bookings, clears `email`, `guardian_email`, `push_token`, `name` from the profile, removes their verification and challenge rows, then deletes the auth identity. Past bookings stay for counselor history with no student contact data.

## Validation summary
| Rule | Where enforced |
|---|---|
| Emails differ | App (UX) and server |
| Both verified before booking | Server (reservation); app shows early message |
| 3 upcoming bookings max | Server |
| Lead time 2 h, cancel cutoff 1 h | Server; app mirrors |
| One rating per finished booking | Database policy and unique key |
