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

## 3. Direction (Restrained, familiar)
- **Color:** the app's own palette, calmed. Page background `#F6F6F6`, cards white, text `#2D2F2F`, muted `#6C7075`, lines `#E7E7E7`. Purple `#8800DE` only for the one primary action per screen, links, and focus rings. No night-sky background, no gradients. Status colors: success `#006B0A` on light green tint, warning on a pale yellow tint, error `#D90429` on a pale red tint. Check every pair for AA contrast.
- **Type:** system font stack, no web font (nothing to download, nothing sent to a third party). Fixed scale: 13 / 16 / 20 / 28. One weight step for headings. No display font in labels or buttons.
- **Shape:** 12px radius, 1px lines, one soft shadow level for cards. No clay depth, no pressed-button effects.
- **Motion:** 150ms color and opacity changes only. No page-load animation. Respect `prefers-reduced-motion`.
- **Voice:** plain sentences, short. Say what happened and what to do next.

## 4. Structure and screens (layout chosen by the owner: Simple agenda)

**Layout decision:** the owner picked "Simple agenda" from three dealt structures (week grid, list and detail, simple agenda; seed reference `seed:247e6b21a2ac8495`). One column, sessions grouped by day.

**Look (committed, not grey):** the impeccable skill's Operate rule says a grey screen with one accent is the category default, so the shell commits to color. Deep-purple header band (`#5C0097`), lavender-tinted ground (`#F4EEFB`), white cards, `#8800DE` for the primary action, warning tint for the reconnect banner. All text pairs checked for AA at build.

**Signature move:** sessions are drawn with a bar sized to their real length (30, 60, 90 or 120 min), in three purple steps, always with the length written next to it so color is never the only signal. Everything else stays standard controls.

**Frame (all screens):** header with "Launch Your Career", "Counselor Portal", a status chip ("Awaiting approval" or "Approved") and Sign out. One centered column, about 760px. Messages and the reconnect banner sit under the header.

**A. Sign in / connect calendar** (signed-out and needs-calendar)
- One card: heading, two sentences of why, one primary button "Continue with Google".
- A "What Google will ask you to allow" list that matches Google's own consent screen, not softer: see your basic identity, view and edit events on your calendars, and see when you are free or busy. Then one line on what we do with it: add session events with a Meet link, remove cancelled ones, and avoid double-booking. Copy the exact wording from the live Google consent screen during the staging walkthrough. Also: "Student contact details are never shown in this portal."
- The needs-calendar variant says "Connect your calendar" and explains that signing in again with all boxes ticked is required.

**B. Profile setup** (needs-setup, and "Edit my profile")
- Progress line at the top: Signed in, Calendar, Profile, Approval, with the current step filled.
- Three titled sections in one form: **About you** (round photo preview with a Replace button, name, bio with a live character count), **When you can meet** (time zone select, weekday rows with a switch, start and end as 30-minute selects), **Session lengths** (four checkbox chips: 30, 60, 90, 120 min).
- Errors appear next to the field, in words, plus a short summary above Save. The first bad field gets focus.
- One primary Save button; on a phone it sticks to the bottom.
- After the first save: "Saved. An administrator will approve your profile. You will be bookable once approved."

**C. Dashboard** (awaiting-approval and active)
- Progress line (while awaiting approval), then "Upcoming sessions" with an "Edit profile" secondary button.
- Sessions grouped by day ("Today", "Tomorrow", then "Thu, Dec 19"). The day is worked out in the counselor's saved time zone, never the browser's. This is new logic: a tested function in `lib.mjs`, with tests for a session near midnight and a viewer in a different zone.
- Each row: time, student name, the length bar and length in words, a Join link (Meet), and Cancel.
- **Cancel is two-step, inline:** the button turns into "Cancel this session?" with "Yes, cancel" and "Keep". When it turns, focus moves to "Keep" and the change is announced to screen readers. No browser pop-up. After success the row collapses and a message says whether the calendar update is done or still catching up.
- A session under an hour away keeps a disabled Cancel with the reason written next to it ("Cancel closes in 40 min"), never only in a tooltip.
- Empty state by status: awaiting approval says "Students can book you once an administrator approves your profile." Active says "No upcoming sessions. New bookings appear here."
- Loading shows grey skeleton rows. A load error shows a message with a Try again button.

**D. Reconnect banner**
- Full column width under the header, warning tint, an icon, one sentence ("Your calendar is disconnected, so students cannot book you."), and a real Reconnect button. Stays until the row shows connected.

**E. Messages**
- One message area with a live region. Messages do not time out; they clear on the counselor's next action, and errors also have a Dismiss button.
## 5. Constraints
- Plain HTML, CSS and JS. No framework, no build, no CDN fonts or icon packs (inline SVG for the few icons). Tokens as CSS variables at the top of `style.css`.
- Works from 360px wide up. Touch targets at least 44px. Visible focus rings. Labels tied to inputs. Color is never the only signal.
- **Student privacy:** no student or guardian email or phone anywhere; only the name the student typed (placeholder "A student" if missing).
- Persisting this brief: the impeccable skill reads surface briefs only from `.impeccable/surfaces/` in a format it writes itself, so this file is not picked up automatically. At build time, save the confirmed brief through the skill rather than hand-building that file.
- Logic stays in `lib.mjs`. `app.js` changes are limited to rendering and the inline confirm; no change to backend calls.

## 6. Decisions (confirmed by the owner, 2026-12-16)
1. **Look and feel: calm and official.** The portal is a quiet work tool for adults. It keeps the app's colors and name but not the clay, night-sky or playful display font. This knowingly differs from PRODUCT.md, which describes the student app only.
2. **Meet link: add it.** Each session row gets a Join link. This needs a NEW migration file (the portal migration is already applied to staging and must not be edited) that adds the link to the `counselor_upcoming_sessions()` result, a test in the db suite, and edits to FR-009 and SC-004 in spec.md and to `data-model.md Session row`. The link is a counselor-only convenience: it is not student contact detail.
3. **Student name: shown as typed for now.** `student_name` is free text (app spec FR-006a), so a "first name only" rule belongs in the student app spec (for example, ask for a first name at entry). Open item for app spec 002, not for the portal.
4. **No "Copy Monday to all weekdays".** Visual and structural changes only; no new form behavior.
## 7. How it will be checked (one batch, not a loop)
- Build everything, then one detector run (`detect.mjs`) and one browser pass at desktop and 390px wide, fix in one batch, one confirming pass.
- Run the `web-design-guidelines` review on the three files.
- Keep `node --test counselor-portal/lib.test.mjs` green.
- The real sign-in and photo upload still need the staging walkthrough.

## 8. Out of scope
Dark mode, a sidebar or tabs, a calendar grid, notifications, and any redesign of the student app.
