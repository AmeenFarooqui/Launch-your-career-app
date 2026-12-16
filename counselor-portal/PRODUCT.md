# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Static HTML, CSS and JavaScript, no framework and no build step; supabase-js loaded from a CDN. Hosted as plain files (Netlify or Vercel). Confirmed in `specs/001-counselor-portal/plan.md`.

## Users

School and program counselors who give career-readiness sessions to high-school students (roughly 14 to 18). They work on a laptop at a desk or a phone between meetings. They are adults and busy, not technical, and are approved one at a time by an administrator. They open the portal to finish setup once, then to see who is coming and when, and occasionally to cancel a session. Expect about 5 to 15 sessions in a typical week.

Students never use this portal. They book through the student app, which has its own playful identity and its own product notes at the repository root.

## Product Purpose

The counselor side of the booking feature in Launch Your Career. A counselor signs in with Google, connects their calendar, sets up a profile (name, bio, photo, time zone, weekday hours, session lengths), and then sees upcoming sessions and can cancel one. Success: a new counselor finishes setup in one sitting without help; a set-up counselor sees their upcoming sessions at a glance; cancelling is deliberate and the result is stated plainly; a lost calendar connection is impossible to miss and fixable in one click.

## Positioning

A small work tool tied to the counselor's own Google Calendar: sessions land on their calendar with a Meet link. The portal itself shows only the student's name and nothing else about them. (The Google Calendar invite does list the student and guardian as attendees, because that is how they receive it, so a counselor can see those addresses there. Do not claim otherwise in any copy.)

## Operating Context

- Sign-in and calendar access are one Google step through Supabase Auth; the calendar connection is saved by a backend function.
- An administrator approves each counselor by hand; students can book only approved, connected counselors.
- Sessions are created and cancelled through backend functions; the calendar update can finish a little after the database change and the portal says so.
- There is no production counselor yet; only a staging project exists.

## Capabilities and Constraints

- Counselors see only their own upcoming confirmed sessions. The portal shows the student's name as typed (or "A student") and nothing else about the student: no student or guardian email or phone appears in the portal. The Google Calendar invite for each session lists the student and guardian as attendees.
- Cancelling is allowed only when the session is more than one hour away; the server is the authority, the page only mirrors the rule.
- Photos are JPEG, PNG or WebP up to 2 MB, stored under the counselor's own folder.
- Working hours in the form are Monday to Friday, 30-minute steps; the stored shape allows all seven days.
- Undecided: showing a first name only (depends on the student app's name field); when Google's consent screen leaves Testing status before real counselors join (in Testing, refresh tokens expire after 7 days).

## Brand Commitments

Name: Launch Your Career, "Counselor Portal". It shares its name and purple identity with the student app but is a calmer, official surface, confirmed by the owner on 2026-12-16. Plain, short sentences that say what happened and what to do next.

## Evidence on Hand

- Specs, plan, contracts and tasks in `specs/001-counselor-portal/`; the confirmed UI plan in `specs/001-counselor-portal/ui-brief.md`.
- A working staging project with one approved test counselor and one unapproved test counselor. No real counselor profiles, photos or session data exist yet; do not invent any.

## Product Principles

1. **The server decides.** The page shows what the database and backend say and never grants itself anything (approval, connection, cancel rights).
2. **Minors' data stays minimal.** Show the least about a student that the counselor needs to run a session.
3. **Honest outcomes.** If the calendar update is still catching up, say so; never claim a result that is not confirmed.
4. **Simplest thing that works.** One short path for each job; no feature a counselor did not need.
5. **Familiar over clever.** Standard controls and plain words; the tool should disappear into the task.

## Accessibility & Inclusion

Target WCAG AA. Visible keyboard focus, labels tied to inputs, touch targets at least 44px, and color never the only signal. Respect reduced motion. Works from phone width (360px) up.
