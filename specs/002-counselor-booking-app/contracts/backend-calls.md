# Contract: Backend calls the app makes

All calls use the student's session. Failed calls surface `{ message, code }` from the response body.

## Existing functions
| Function | Request | Success | Notable refusals (code) |
|---|---|---|---|
| `get-availability` | `{ counselor_id, duration_minutes }` | list of start times (ISO) | length not offered, counselor unavailable |
| `create-booking` | `{ counselor_id, start_time, duration_minutes }` | booking with `meet_link`, `sync_status` | `emails_unverified`, slot taken (409), limit reached, too soon, counselor unavailable |
| `cancel-booking` | `{ booking_id }` | `{ ok, sync_status }` | too late, already cancelled |
| `reschedule-booking` | `{ booking_id, new_start_time, new_duration_minutes }` | `{ ok, sync_status }` | too late, slot taken, length not offered, Google unreachable |

Gap to confirm: `create-booking` must also return `sync_status` (add if missing).

## New functions
### `send-email-code`
- Request: `{ email, purpose: "student" | "guardian" }`
- 200: `{ ok: true, expires_in: 600 }`
- 429: `{ code: "rate_limited", retry_after }`
- 400: invalid address, or purpose and address do not match the profile
- 503: email service unavailable

### `verify-email-code`
- Request: `{ email, code }`
- 200: `{ ok: true }`
- 400 `wrong_code` (with `attempts_left`), `expired`, `used`, `too_many_attempts`

### `delete-account`
- Request: `{ confirm: true }`
- 200: `{ ok: true, cancelled: number }` then the app signs out and clears local state
- 5xx: nothing is reported as deleted; the app tells the student to try again

## Table reads
- `counselors`: approved and connected rows (`id`, `name`, `bio`, `photo_url`, `allowed_durations`). `photo_url` is an object path in the `counselor-photos` bucket, not a full address; build the address with `getPublicUrl`.
- `counselor_ratings` view: `avg_rating`, `review_count`.
- `bookings`: own rows, with counselor name via a join or a second read.
- `profiles`: own `email`, `guardian_email`.

## Table writes (client)
- `profiles`: own `email`, `guardian_email`, `push_token`.
- `reviews`: insert `{ booking_id, rating }` only; `counselor_id` is set by the server.
