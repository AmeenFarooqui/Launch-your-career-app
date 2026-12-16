# Contract: Calls the portal makes

All calls use the signed-in counselor's session. Errors are read from the response body (`error.context.json()`), never the generic non-2xx text.

## Auth
`signInWithOAuth({ provider: "google", options: { scopes: "openid https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy", queryParams: { access_type: "offline", prompt: "consent" }, redirectTo: <portal url> } })`

## `save-calendar-token`
- Request: `{ "refresh_token": string }`
- 200: `{ "ok": true }`
- 400: token invalid or missing the `openid` scope. Show "Calendar access was not granted. Sign in again and allow all permissions."
- 401: not signed in. Return to sign-in.
- Called once right after the redirect when a provider refresh token is present. Token is dropped afterwards.

## Read own counselor row
`from("counselors").select("*").eq("id", uid).maybeSingle()` returns the portal state inputs.

## Save profile
`from("counselors").update({ name, bio, photo_url, timezone, working_hours, allowed_durations }).eq("id", uid)` where `photo_url` is the object path `<uid>/<file>` returned by the upload, never a full address
- Must never send `approved` or `calendar_connected`.
- The database refuses a name or bio that is too long and any length outside 30, 60, 90, 120. Working hours and the "at least one" rules are checked by the form only.

## Photo upload
`storage.from("counselor-photos").upload("<uid>/profile-<timestamp>.<ext>", file, { contentType })` (no `upsert`: Storage needs a read policy for it, and a unique name avoids it)`
- Client checks type and size first; server limits are the backstop.

## `counselor_upcoming_sessions()`
`rpc("counselor_upcoming_sessions")` returns rows `{ id, start_time, end_time, student_name, meet_link }`; `meet_link` is null until the calendar event exists, and the page hides Join then.

## `cancel-booking`
- Request: `{ "booking_id": uuid }`
- 200: `{ "ok": true, "sync_status": "synced" | "pending" }`. If `pending`, show "Cancelled. The calendar update is still catching up."
- 4xx: show the server's message (too late, already cancelled, not yours). Leave the row in the list.
- 5xx or network: show "Could not confirm. Check the list before retrying." and refresh the list.
