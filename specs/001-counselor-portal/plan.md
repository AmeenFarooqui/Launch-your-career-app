# Implementation Plan: Counselor Portal

**Branch**: `001-counselor-portal` (no git branch; current branch) | **Date**: 2026-12-15 | **Spec**: [spec.md](./spec.md)

## Summary

A small static web site where a counselor signs in with Google (identity and calendar access in one step), completes a one-time profile form, sees upcoming sessions, cancels one, and reconnects a lost calendar. It talks only to the existing Supabase backend: the `save-calendar-token` and `cancel-booking` functions, the `counselors` table, and one new migration (photo storage plus a student-name-only session list). No framework, no bundler, no build step. Pure logic is split into a dependency-free module tested with Node's built-in runner.

## Technical Context

**Language/Version**: Plain HTML, CSS and ES modules in the browser; Node 20+ only for tests.

**Primary Dependencies**: `@supabase/supabase-js` 2.116.0 (pinned, same as the Edge Functions) loaded from a CDN as an ES module. No npm dependencies for the portal.

**Storage**: Existing Postgres (`counselors`, `bookings`, `profiles`); new `counselor-photos` storage bucket; browser session storage handled by supabase-js.

**Testing**: `node --test` for `lib.mjs`; one SQL test for the new migration in the existing `supabase/tests/db` runner; manual-only for the real Google consent flow.

**Target Platform**: Current desktop browsers, usable at phone width. Static hosting (Vercel or Netlify, no build).

**Project Type**: Static web app (single project, `counselor-portal/`).

**Performance Goals**: First paint under 2 s on broadband; sessions list returns in under 1 s for a typical counselor.

**Constraints**: No framework or build step. No student contact data may reach the browser. Portal must never set `approved`. Cancel follows server rules (not past, not within 1 h).

**Scale/Scope**: Tens of counselors, under 10 upcoming sessions each. Three views, about 5 files.

## Constitution Check

`.specify/memory/constitution.md` is still the unfilled template, so there are no ratified principles to gate on. Result: PASS by absence. Applied the design's own rules instead (YAGNI, server is source of truth, no extra PII exposure). Re-checked after design: no violations. Run `/speckit-constitution` if you want formal gates.

## Project Structure

### Documentation (this feature)

```text
specs/001-counselor-portal/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── backend-calls.md
│   └── lib-module.md
└── tasks.md             # created later by /speckit-tasks
```

### Source Code (repository root)

```text
counselor-portal/
├── PRODUCT.md           # product notes for design work (not published)
├── README.md
├── lib.test.mjs         # node:test for public/lib.mjs (not published)
└── public/              # the ONLY folder that gets deployed
    ├── index.html           # three view containers: login, onboarding, dashboard
├── style.css
├── config.js            # Supabase URL and anon key (public values)
├── app.js               # DOM glue, auth, calls to the backend
├── lib.mjs              # pure logic (no DOM, no network)
├── lib.test.mjs         # node:test
└── README.md            # deploy steps and Google consent notes

supabase/
├── migrations/<timestamp>_counselor_portal.sql
└── tests/db/counselor_portal.sql   # follows existing db test runner pattern
```

**Structure Decision**: One static folder at the repo root (deploy only its `public/` subfolder, so design notes and review files never get published), separate from the Expo app, plus one migration. `lib.mjs` holds every branch that is not DOM glue so it can be tested without a browser.

## Complexity Tracking

No constitution violations to justify.
