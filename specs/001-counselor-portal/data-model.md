# Data Model: Counselor Portal

The portal adds no tables. It reads and writes existing ones and adds one function and one storage bucket.

## Counselor (`counselors`, existing)
| Field | Rules |
|---|---|
| id | The signed-in Google identity. Row created by `save-calendar-token`. |
| name | Required, trimmed, 1 to 80 characters. |
| bio | Required, 1 to 500 characters. |
| photo_url | Optional. Holds only the object path `<id>/<file>` inside the `counselor-photos` bucket, never a full web address. The database refuses any value that is not the row's own id, a slash and one plain file name (letters, digits, dot, dash, underscore; not starting with a dot). The portal and the student app build the display address from the path. |
| timezone | Required IANA name, validated against the browser's known zones. A counselor without one is not bookable. |
| working_hours | The form offers Monday to Friday only; the backend and existing counselors use all seven days, so the database allows any. Each day holds a list of [start, end] pairs; the form writes one pair per day, start earlier than end, same-day, 30-minute steps. May be empty on a new row; the form requires at least one day. |
| allowed_durations | Subset of 30, 60, 90, 120. May be empty on a new row; the form requires at least one. |
| approved | Read-only to the portal. Set by operator only. |
| calendar_connected | Read-only to the portal. Set by the backend; false triggers the reconnect banner. |

**Onboarding complete** = name, bio, timezone, at least one working day, at least one duration, and calendar connected.

**Portal state** (derived): `signed-out`, `needs-calendar`, `needs-setup`, `awaiting-approval`, `active`. A removed counselor shows as `awaiting-approval`; there is no separate removed state.

## Working hours shape
An object keyed by lowercase day (`sun`..`sat`), each value a list of `["HH:MM", "HH:MM"]` pairs, absent when off. This is the shape `supabase/functions/_shared/availability.ts` reads. The form writes only `mon` to `fri`, one pair per day. A day that already holds more than one pair (or a weekend day set elsewhere) is left unchanged by the form. Start before end and 30-minute steps are checked by the form only.

## Calendar connection (`counselor_tokens`, existing)
Never readable by any client. Portal only sends a token to `save-calendar-token`.

## Session row (function output, new)
`counselor_upcoming_sessions()` returns: `id`, `start_time`, `end_time`, `student_name`, `meet_link` (null while calendar sync is pending). Nothing else. Only the caller's confirmed, future sessions, ordered by start. Missing name shows a placeholder.

## Photo object (`storage`, new bucket)
Path `<counselor_id>/<filename>`, max 2 MB, JPEG/PNG/WebP, public read, owner-only write.

## State transitions
- Session: `confirmed` to `cancelled` via `cancel-booking`; sync state `pending` then `synced` handled by the worker.
- Counselor connection: `calendar_connected` false to true on a successful token save; true to false when Google reports the token revoked.
