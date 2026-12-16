# Contract: `lib/bookings.js`

The only module screens use for data. Every function throws `BookingError { message, code, status }` on failure, built from the response body by an internal `invokeOrThrow`.

| Function | Returns |
|---|---|
| `listBookableCounselors()` | `[{ id, name, bio, photoUrl (built from the stored path with `getPublicUrl`; null when none), allowedDurations, avgRating \| null, reviewCount }]` |
| `getCounselor(id)` | one card, same shape |
| `getAvailability(counselorId, minutes)` | `[ISO start times]` |
| `getMyContact()` | `{ email, guardianEmail, emailVerified, guardianVerified }` |
| `saveContactEmails(email, guardianEmail)` | saved profile; throws if equal |
| `sendEmailCode(email, purpose)` | `{ expiresIn }` |
| `verifyEmailCode(email, code)` | `{ ok }` |
| `createBooking(counselorId, startIso, minutes)` | `{ booking, syncStatus }` |
| `listMyBookings()` | `{ upcoming: [...], past: [...] }` with counselor name, `canChange` (false inside 1 hour), `canRate`, `rating` |
| `cancelBooking(id)` | `{ syncStatus }` |
| `rescheduleBooking(id, startIso, minutes)` | `{ syncStatus }` |
| `submitReview(bookingId, rating)` | `{ ok }` |
| `registerForPush()` | resolves silently on any failure |
| `deleteAccount()` | `{ cancelled }` |
| `isDistinctGuardianEmail(a, b)` | boolean, trimmed and case-insensitive |

Rules: no function swallows a server error; none retries a write; `registerForPush` never throws.
