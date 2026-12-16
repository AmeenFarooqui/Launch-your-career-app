# UI Brief: Counselor Portal (plan only, no code yet)

Status: draft for confirmation. Made with the impeccable `shape` flow. Nothing here changes behavior; it changes how the existing screens look and read.

## 1. Job and audience
- **Who:** school counselors, on a laptop at a desk or a phone between meetings. Adults, busy, not technical. They are trusted with minors' schedules, so the page must feel safe and official, not like a game.
- **Mode:** Operate. The counselor is finishing a task (get set up, check who is coming, cancel one). The tool should disappear into the task.
- **Not the student app.** The student app is playful (night sky, clay, bouncy display font). The portal shares its colors and name only, so it reads as the same product but calm.

## 2. Outcome
1. A new counselor finishes setup in one sitting without help (SC-001 in spec.md).
2. A set-up counselor sees "who is coming and when" within one glance of opening the page.
3. Cancelling is deliberate (cannot be done by accident) and the result is stated plainly.
4. Losing the calendar connection is impossible to miss and fixable in one click.

## 3. Direction (committed color, familiar controls)
- **Color (committed, not grey):** deep-purple header band `#5C0097`, lavender-tinted ground `#F4EEFB`, white cards with `#E1D3F0` lines, text `#2D2F2F`, muted `#5D6065`, primary action `#8800DE`. Warning tint `#FFF1B8` for the reconnect banner, success `#006B0A`, error `#B3001F`. Every text and background pair is checked for AA at build.
- **Type:** system font stack, no web font (nothing to download, nothing sent to a third party). Fixed scale 13 / 16 / 20 / 28. One heading weight. No display font in labels or buttons.
- **Shape:** 12px radius, 1px lines, one soft shadow level for cards. No clay depth, no pressed-button effects.
- **Motion:** 150ms color and opacity changes only. No page-load animation. Respect `prefers-reduced-motion`.
- **Voice:** plain sentences, short. Say what happened and what to do next.
## 4. Structure and screens (layout chosen by the owner: Simple agenda)

**Layout decision:** the owner picked "Simple agenda" from three dealt structures (week grid, list and detail, simple agenda; seed reference `seed:247e6b21a2ac8495`). One column, sessions grouped by day.

**Look (committed, not grey):** the impeccable skill's Operate rule says a grey screen with one accent is the category default, so the shell commits to color. Deep-purple header band (`#5C0097`), lavender-tinted ground (`#F4EEFB`), white cards, `#8800DE` for the primary action, warning tint for the reconnect banner. All text pairs checked for AA at build.

**Signature move:** sessions are drawn with a bar sized to their real length (30, 60, 90 or 120 min), in four purple steps (one per length, so 120 min has its own darkest step), always with the length written next to it so color is never the only signal. Everything else stays standard controls.

**Frame (all screens):** header with "Launch Your Career", "Counselor Portal", a status chip ("Awaiting approval" or "Approved") and Sign out. One centered column, about 760px. Messages and the reconnect banner sit under the header.

**A. Sign in / connect calendar** (signed-out and needs-calendar)
- One card: heading, two sentences of why, one primary button "Continue with Google".
- A "What Google will ask you to allow" list using Google's own scope wording (from the scopes reference page, 2026-12-16): "Associate you with your personal info on Google" (openid; summary-sourced, unverified), "View and edit events on all your calendars" (calendar.events), "View your availability in your calendars" (calendar.freebusy). Supabase may add email and profile scopes of its own; compare with the live consent screen at the staging walkthrough (T041) and fix any difference. Then one line on what we do with it: add session events with a Meet link, remove cancelled ones, and avoid double-booking. Also: "This portal never shows student or guardian contact details. The Google Calendar invite for a session does list them, because that is how they receive it."
- The needs-calendar variant says "Connect your calendar" and explains that signing in again with all boxes ticked is required.

**B. Profile setup** (needs-setup, and "Edit my profile")
- Progress line at the top with three steps: Connect calendar, Set up profile, Approval, the current one filled and finished ones carrying a check mark and the word "done" for screen readers. (Deliberate change: the first draft had four steps including "Signed in".)
- Three titled sections in one form: **About you** (name, bio with a live character count, photo with a round preview), **When you work** (time zone select, weekday rows with a checkbox and start and end time inputs on a 30-minute step), **What you offer** (session lengths as four checkboxes: 30, 60, 90, 120 min). Deliberate changes from the first draft: section titles as written here; checkboxes, not switches; time inputs, not selects; no separate Replace-photo button (choosing a file replaces the photo, and the chosen file is cleared after every form open so it is never uploaded twice).
- Errors appear next to the field, in words, plus a short summary above Save. The first bad field gets focus.
- One primary Save button; on a phone it sticks to the bottom.
- After the first save: "Saved. An administrator will approve your profile. You will be bookable once approved."

**C. Dashboard** (awaiting-approval and active)
- Progress line (while awaiting approval), then "Upcoming sessions" with an "Edit profile" secondary button.
- Sessions grouped by day ("Today", "Tomorrow", then "Sat, Dec 19"). The day is worked out in the counselor's saved time zone, never the browser's. This is new logic: a tested function in `lib.mjs`, with tests for a session near midnight and a viewer in a different zone.
- Each row: time, student name, the length bar and length in words, a Join link (Meet), and Cancel.
- **Cancel is two-step, inline:** the button turns into "Cancel this session?" with "Yes, cancel" and "Keep". When it turns, focus moves to "Keep" and the change is announced to screen readers. No browser pop-up. After success the row collapses and a message says whether the calendar update is done or still catching up.
- A session under an hour away keeps a disabled Cancel with the reason written next to it ("Starts in 40 min, too late to cancel"), never only in a tooltip.
- Empty state by status: awaiting approval says "Students can book you once an administrator approves your profile." Active says "No upcoming sessions. New bookings appear here."
- Loading shows grey skeleton rows. A load error shows a message with a Try again button.
- **Deliberate changes after the build and its design review (2026-12-16):** the idle Cancel is a quiet underlined text button (the outlined danger style is kept for the inline confirm step only), so Cancel never competes with Join; only the next session's Join (the first row that has a link) is the filled primary button and the rest are outlined, which keeps one primary per screen; each row has separate fixed columns (time, name, length bar, actions) so the length bars line up down the list; the awaiting-approval empty text has a second sentence ("You can still edit your profile while you wait."); the time-zone note hides when there are no sessions; the empty message is a bordered card.

**D. Reconnect banner**
- Full column width under the header, warning tint, an icon, one sentence ("Your calendar is disconnected, so students cannot book you."), and a real Reconnect button. Stays until the row shows connected.

**E. Messages**
- One message area with a live region. Messages do not time out; they clear on the counselor's next action, and errors also have a Dismiss button.
## 5. Constraints
- Plain HTML, CSS and JS. No framework, no build, no CDN fonts or icon packs (inline SVG for the few icons). Tokens as CSS variables at the top of `style.css`.
- Works from 360px wide up. Touch targets at least 44px. Visible focus rings. Labels tied to inputs. Color is never the only signal.
- **Student privacy:** no student or guardian email or phone anywhere; only the name the student typed (placeholder "A student" if missing).
- **Build traps (Join link migration):** Postgres `create or replace` cannot change a function's returned columns, so the new migration must `drop function public.counselor_upcoming_sessions()`, recreate it with `meet_link`, and repeat the `revoke` and `grant` lines. `supabase/tests/db/11_counselor_portal.sql` asserts exactly four columns and must change to five. `bookings.meet_link` is nullable and stays empty while calendar sync is pending, so the row hides Join when it is null. Applying the migration to staging is a separate remote push and needs the owner's OK. Spec edits (FR-009, SC-004, `data-model.md Session row`) come before any code. New tasks for the migration, the day-grouping function, the inline two-step cancel (replacing `confirm()`) and the restyle go into `tasks.md` at build start (T033 onward, citing this brief).
- **Build trap (photo link, decided by the owner 2026-12-16):** `counselors.photo_url` is unchecked today, so a counselor could point it at any web address that the student app would then load on minors' phones. Fix, in the same new migration as the Join link: store only the object path `<counselor id>/<file>` (no host), first rewriting existing rows (the staging row "death" holds a full public address and must be converted), then add a check that the value starts with the row's own id and a slash (a check that it is the row's own id, a slash and one plain file name, which needs no environment-specific host). `app.js` builds the display address from the path with `getPublicUrl`; `data-model.md Counselor.photo_url`, `contracts/backend-calls.md` and the DB test change with it, and the student app (plan 4) must build the address from the path the same way.
- Persisting this brief: the impeccable skill reads surface briefs only from `.impeccable/surfaces/` in a format it writes itself, so this file is not picked up automatically. At build time, save the confirmed brief through the skill rather than hand-building that file.
- Logic stays in `lib.mjs`. `app.js` changes are limited to rendering and the inline confirm; no change to backend calls.

## 6. Decisions (confirmed by the owner, 2026-12-16)
1. **Look and feel: calm and official.** The portal is a quiet work tool for adults. It keeps the app's colors and name but not the clay, night-sky or playful display font. This knowingly differs from PRODUCT.md, which describes the student app only.
2. **Meet link: add it.** Each session row gets a Join link. This needs a NEW migration file (the portal migration is already applied to staging and must not be edited) that adds the link to the `counselor_upcoming_sessions()` result, a test in the db suite, and edits to FR-009 and SC-004 in spec.md and to `data-model.md Session row`. The link is a counselor-only convenience: it is not student contact detail.
3. **Student name: shown as typed for now.** `student_name` is free text (app spec FR-006a), so a "first name only" rule belongs in the student app spec (for example, ask for a first name at entry). Open item for app spec 002, not for the portal.
4. **No "Copy Monday to all weekdays".** Visual and structural changes only; no new form behavior.
5. **Design notes live separately (confirmed).** A new `counselor-portal/PRODUCT.md` (counselors, web, calm) with the portal's own DESIGN.md beside it, created at build start through the skill's `init`. The repo-root PRODUCT.md stays the student app's. Build order: the owner runs the profile Save test first, then the build starts.
## 7. How it will be checked (impeccable 4.13.16)
- At build start, write the direction contract with `impeccable surface-brief write counselor-portal/public/index.html <body-file>`. FORM line: "dealt index 1 of 5,4,1, seed:247e6b21a2ac8495" (no ranked list was written before the deal, so none is invented now).
- Build everything, then one capture pass: `impeccable first-viewport counselor-portal/public/index.html --thesis <selector> --action <selector> --capture .impeccable/review` (desktop and mobile), driving the real states: empty, loading, error, banner on, cancel confirm open, long names.
- One `impeccable detect --json` run on the changed files, unless the design hook already reported them.
- The `impeccable-finish-reviewer` agent returns one of `ship`, `fix`, `rebuild` or `recapture`; act on that word, one fix round, report open findings as they are.
- The `impeccable-documenter` agent then writes DESIGN.md. It goes in `counselor-portal/` (section 6, item 5).
- Also run the `web-design-guidelines` review on the three files, and keep `node --test counselor-portal/lib.test.mjs` and `node supabase/tests/db/run.mjs` green.
- The real sign-in and photo upload need the staging walkthrough; the owner runs the profile Save test BEFORE the restyle starts, so any bug is traced to the current code.
## 8. Out of scope
Dark mode, a sidebar or tabs, a calendar grid, notifications, and any redesign of the student app.
