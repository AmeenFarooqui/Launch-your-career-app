# Contract: `counselor-portal/public/lib.mjs`

Pure functions, no DOM, no network, no imports. Each is covered by `lib.test.mjs`.

| Function | Input | Output |
|---|---|---|
| `portalState(counselor, hasSession)` | counselor row or null, boolean | one of `signed-out`, `needs-calendar`, `needs-setup`, `awaiting-approval`, `active` |
| `isOnboardingComplete(counselor)` | row | boolean per data-model.md |
| `serializeWorkingHours(rows)` | form rows `[{day, on, start, end}]` | object keyed `mon`..`fri`, each value a list of one `["HH:MM","HH:MM"]` pair (other days in the stored object are preserved), or throws with a message naming the bad day |
| `deserializeWorkingHours(obj)` | stored object | form rows for Monday to Friday (a day with more than one stored range is flagged read-only) |
| `collectDurations(checked)` | array of checked values | sorted subset of 30/60/90/120, or throws "pick at least one length" |
| `validatePhoto(file)` | `{ type, size }` | `{ ok, reason }` (type allowed, max 2 MB) |
| `formatSession(session, tz)` | session row, IANA tz | `{ when, length, student }` strings in the counselor's zone, placeholder name if missing |
| `canCancel(startIso, nowMs)` | ISO string, ms | `{ ok, reason }` (false if past or under 1 hour) |
| `syncMessage(syncStatus)` | `"synced" \| "pending"` | user-facing string |

Behavior fixed by the spec: reversed hours, zero days, zero durations all throw with a message that names the problem (FR-005); `canCancel` mirrors the server rule only for UX, the server stays authoritative (FR-012).
