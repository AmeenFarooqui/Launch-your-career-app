# Quickstart: validating counselor booking in the app

Prerequisites: Node, Docker on PATH, local stack (`npx supabase start`), more than 3 GB free RAM. Use PowerShell for Supabase CLI commands on this machine.

## 1. App tests
```
npm test
```
Expect all existing suites unchanged and the new wrapper and screen tests passing: error body mapping, unverified-email message, limit and taken-slot messages, reschedule with a changed length, push never blocking.

## 2. Backend
```
npx supabase db reset
node supabase/tests/db/run.mjs
npx supabase functions serve --env-file supabase/tests/e2e/e2e.env
node supabase/tests/e2e/booking.test.mjs
```
Expect: code limits and single use hold; an address changed after verification blocks booking; a guardian address that belongs to a counselor is verified without touching that account; ratings view averages correctly; account deletion cancels upcoming bookings and leaves no contact details. Stop the functions server afterwards. Contracts: [backend-calls.md](./contracts/backend-calls.md).

## 3. Run the app against the local stack
```
npx expo start
```
Use a test counselor that is approved and connected.

## 4. Manual flow
1. Open the Counselors tab: only approved, connected counselors appear; unrated shows "no ratings yet".
2. Open one, pick a length, pick a time, confirm. With no saved contacts you are asked for both addresses first.
3. Enter identical addresses: refused. Enter distinct ones, verify both with codes (local mail inbox or provider test mode). Try a wrong code, an expired code, and a sixth attempt.
4. Booking confirms with a meeting link; invitation reaches all three inboxes (real Google run, staging only).
5. Book the same slot from a second account: told it is no longer available.
6. Reach 3 upcoming bookings, try a fourth: told the limit.
7. My Bookings: cancel one more than an hour out; try to cancel one under an hour: unavailable with a reason.
8. Reschedule one, changing the length; same meeting link kept.
9. After a session ends, rate it once; a second try is refused; average updates.
10. Deny notification permission: everything above still works.
11. Log Out on an anonymous account: warned and must confirm. Delete Account with an upcoming booking: booking cancelled, app starts fresh.
12. Turn on airplane mode mid-action: clear error and retry, no duplicate booking.

## Expected outcomes
Maps to spec success criteria SC-001 to SC-007. Real email delivery and real Google invites are manual and need the user's provider key and staging accounts.
