# Implementation Plan: Counselor Booking in the Student App

**Branch**: `002-counselor-booking-app` (no git branch; current branch) | **Date**: 2026-12-15 | **Spec**: [spec.md](./spec.md)

## Summary

Add the student side of counselor booking to the Expo app: a Counselors tab, a counselor page with length and slot pickers, a one-time verified-contact flow, a My Bookings screen (cancel, reschedule with length change, rate), best-effort push registration, and real Log Out and Delete Account. Screens never call the backend directly; everything goes through one wrapper, `lib/bookings.js`, which also turns server errors into readable messages. The existing backend already has availability, create, cancel, reschedule and durable calendar sync. This feature adds the missing server pieces: email code send and verify, the verified-contact check inside reservation, a ratings view, and account deletion.

## Technical Context

**Language/Version**: JavaScript (React Native on Expo, existing); TypeScript on Deno for new Edge Functions (existing pattern).

**Primary Dependencies**: Existing: expo, expo-router, `@supabase/supabase-js`, jest-expo. New: `expo-notifications`. New external service: a transactional email provider (Resend suggested) for codes, key held as an Edge Function secret.

**Storage**: Existing Postgres. New: `email_challenges`, `email_verifications`, `reviews.counselor_id` plus a `counselor_ratings` view, and a deletion routine. No client policies on the verification tables.

**Testing**: Jest with `expo-router/testing-library` for screens and `lib/bookings.js`; DB tests via `supabase/tests/db/run.mjs`; e2e via `supabase/tests/e2e` (local functions server); Deno tests in `_shared` for pure logic. Real email delivery and push are manual only.

**Target Platform**: iOS and Android via Expo; web build must not break.

**Project Type**: Mobile app plus existing Supabase backend.

**Performance Goals**: Counselor list under 1.5 s on a normal connection; slot list under 3 s (live calendar lookup).

**Constraints**: No new UI library; reuse `Screen`, `PressableScale`, `constants/theme.js`. Push is best effort. All times in device timezone. The server decides every rule; the client only mirrors for UX. Every failure shows the server's real reason.

**Scale/Scope**: Hundreds of students, tens of counselors. About 6 screens or modals, 1 wrapper module, 3 new functions, 3 migrations.

## Constitution Check

`.specify/memory/constitution.md` is still the blank template, so there are no ratified gates. Result: PASS by absence. Applied the design's own rules: server is source of truth, no PII beyond need, YAGNI, existing conventions. Re-checked after design: no violations.

## Project Structure

### Documentation (this feature)

```text
specs/002-counselor-booking-app/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── backend-calls.md
│   └── bookings-module.md
└── tasks.md             # created later by /speckit-tasks
```

### Source Code (repository root)

```text
lib/
├── bookings.js                   # only door to the backend for these screens
└── bookings.test.js

app/
├── (tabs)/counselors.jsx         # thin re-export
├── counselor/[id].jsx            # thin re-export
├── bookings.jsx                  # thin re-export
└── _layout.jsx                   # push registration hook-up (edit)

components/screens/
├── CounselorsScreen.jsx
├── CounselorDetailScreen.jsx
├── ContactVerifyModal.jsx
├── MyBookingsScreen.jsx
├── ProfileScreen.jsx             # link to My Bookings (edit)
└── SettingsScreen.jsx            # real Log Out and Delete Account (edit)

__tests__/counselor-booking.test.jsx

supabase/
├── migrations/                   # ratings view, email verification, account deletion
├── functions/send-email-code/
├── functions/verify-email-code/
├── functions/delete-account/
├── functions/create-booking/     # early unverified check (edit)
└── tests/                        # db, e2e, Deno additions
```

**Structure Decision**: Follow the repo's existing screen convention (thin route file re-exporting a real component) and keep all backend access in `lib/bookings.js`. Backend additions follow the existing Edge Function plus migration pattern.

## Complexity Tracking

No constitution violations to justify. One deliberate cost: a third-party email service, required to prove address ownership.
