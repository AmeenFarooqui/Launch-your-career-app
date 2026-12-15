# Research: Counselor Booking in the Student App

No spec clarifications were open. Decisions below.

## 1. Where backend access lives
- **Decision**: One module, `lib/bookings.js`. Screens never call `functions.invoke` or `.from()`.
- **Rationale**: Mirrors `lib/supabase.js`; one place to read error bodies and to mock in tests.

## 2. Reading real errors
- **Decision**: On a failed invoke, read the JSON body from `error.context` and throw an error carrying `message` and a machine `code` (for example `emails_unverified`, `slot_taken`, `limit_reached`). A single `invokeOrThrow` helper does this.
- **Rationale**: supabase-js only gives a generic non-2xx message (FR-005).
- **Alternatives**: Per-screen parsing (rejected: duplicated and easy to miss).

## 3. Email verification
- **Decision**: Two functions, `send-email-code` and `verify-email-code`, independent of auth users. Challenge table bound to student and exact address; code stored hashed; 10 minute life; single use; 5 attempts; limits of 3 per address per hour and 10 per student per day, enforced in the same statement that inserts. Verification rows have no client policies. `reserve_booking` reads both addresses once and requires a verification row for exactly that pair.
- **Rationale**: Settled in the approved design after review; an OTP sign-in approach could resolve to an existing counselor account and is unsafe (FR-007 to FR-009).
- **Alternatives**: Supabase email OTP on a throwaway client (rejected, unsafe). Link-based verification (rejected: harder in-app, needs deep links).

## 4. Email provider
- **Decision**: Resend, key as an Edge Function secret; also set as custom SMTP for auth mail later.
- **Rationale**: Simple HTTP API, free tier fits scale, recommended by review. Provider is swappable behind one small send function.
- **Alternatives**: Postmark, generic SMTP. **User still has to confirm the provider and create the account.**

## 5. Ratings average
- **Decision**: Add `counselor_id` to `reviews` set by a trigger, and a `counselor_ratings` view over `reviews` only.
- **Rationale**: A student cannot read other students' bookings, so averaging through bookings would be wrong. Trigger prevents spoofing.

## 6. Reschedule with length change
- **Decision**: Reschedule screen reuses the booking length picker, fed by the counselor's current `allowed_durations`, then fetches slots for the chosen length.
- **Rationale**: Otherwise a counselor who drops the original length strands the student.

## 7. Showing sync state
- **Decision**: Create, cancel and reschedule results carry `sync_status`; the UI shows "invite still catching up" when `pending`.
- **Rationale**: Honest outcomes (FR-004); backend already returns it for cancel and reschedule. Confirm create returns it too, add if missing.

## 8. Retry safety
- **Decision**: Disable the confirm control while a request is in flight and rely on the server's reservation and overlap protection for the rest.
- **Rationale**: Server already refuses overlaps and caps bookings, so a repeated tap cannot double-book (FR-018).

## 9. Push notifications
- **Decision**: `expo-notifications`, registered after session bootstrap inside a try/catch, token upserted to the profile. Denied or failed registration is silent.
- **Rationale**: Best effort (FR-015). Server push on booking events is already best effort in `create-booking`.
- **Alternatives**: Blocking permission prompt at first launch (rejected: hurts onboarding).

## 10. Log Out and Delete Account
- **Decision**: Log Out uses the existing sign-out-and-start-fresh helper with a one-way confirmation for anonymous accounts. Delete Account is a new `delete-account` function: cancel upcoming bookings (notifying via the existing sync), null or remove contact details and the push token, keep past bookings without contact data, delete the auth identity, then the app signs out and clears local state.
- **Rationale**: Students are minors and the profile holds a guardian email (FR-016, FR-017). If deletion cannot be completed for real, the button stays hidden, as it is now.
- **Open point**: confirm that deleting the auth user fits the existing "keep booking history on student delete" migration (`20261208160000`); plan assumes it does.

## 11. Testing
- **Decision**: Jest for the wrapper and screens (mock `lib/supabase`), DB and e2e suites for the new server pieces, Deno unit tests for code generation and limits. Real email and push: manual.

## 12. Dependencies on other work
- Needs the portal feature's migration for the `profiles.name` column (001 T005), or the same `alter table` added here. Otherwise independent of the portal, but needs at least one approved, connected counselor to see anything. Deployment and the real-Google staging run remain user-only steps.
