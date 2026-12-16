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

## 4. Structure and screens
**Frame (all screens):** top bar with the name "Launch Your Career" and "Counselor Portal", a status chip ("Awaiting approval" or "Approved"), and Sign out. Content is one centered column, max 720px. Messages and the reconnect banner sit under the top bar, inside the column.

**A. Sign in / connect calendar** (signed-out and needs-calendar)
- One card: heading, two sentences of why, one primary button "Continue with Google".
- A "What Google will ask you to allow" list that matches Google's own consent screen, not softer: see your basic identity, view and edit events on your calendars, and see when you are free or busy. Then one line on what we do with it: add session events with a Meet link, remove cancelled ones, and avoid double-booking. The exact wording must be copied from the live Google consent screen during the staging walkthrough, not written from memory. Also: "Student contact details are never shown in this portal."
- The needs-calendar variant says "Connect your calendar" and explains that signing in again with all boxes ticked is required.

**B. Profile setup** (needs-setup, and "Edit my profile")
- A small progress line at the top: Signed in ✓, Calendar ✓, Profile, Approval. Shows where they are.
- Three titled sections in one form: **About you** (photo with round preview and a Replace button, name, bio with live character count), **When you can meet** (time zone select, weekday rows with a switch, start and end as 30-minute selects, and a "Copy Monday to all weekdays" helper), **Session lengths** (four checkbox chips: 30, 60, 90, 120 min).
- Errors appear next to the field, in words ("Tuesday: the start must be before the end"), plus a short summary above the Save button. The first bad field gets focus.
- One primary Save button. On phone it sticks to the bottom of the screen.
- After the first save: a calm confirmation panel, "Saved. An administrator will approve your profile. You will be bookable once approved."

**C. Dashboard** (awaiting-approval and active)
- Heading "Upcoming sessions". Sessions grouped by day ("Today", "Tomorrow", then "Thu, Dec 18"). The day is worked out in the counselor's saved time zone, never the browser's, so a counselor travelling still sees the right "Today". This is new logic: a tested function in `lib.mjs`, with tests for a session near midnight and a viewer in a different zone. Each row: time range in the counselor's time zone, student name, length, and a Cancel button.
- **Cancel is two-step, inline:** clicking Cancel turns the row's button into "Cancel this session?" with "Yes, cancel" and "Keep". No browser pop-up dialog. When it turns into the question, keyboard focus moves to "Keep" (the safe choice) and the change is announced to screen readers. After success the row collapses and a message says whether the calendar update is done or still catching up.
- A session under an hour away (or started) keeps a disabled Cancel with the reason written next to it in text, not hidden in a tooltip (phones have no hover).
- **Empty state, by state:** awaiting approval says "Students can book you once an administrator approves your profile." Active says "No upcoming sessions. New bookings appear here."
- Loading shows grey skeleton rows. A load error shows a message with a Try again button.
- "Edit my profile" is a secondary button under the heading, not a text link.

**D. Reconnect banner**
- Full column width under the top bar, warning tint, an icon, one sentence ("Your calendar is disconnected, so students cannot book you."), and a real Reconnect button. Stays until the row shows connected.

**E. Messages**
- One message area with a live region (read by screen readers). Messages do not time out: a screen-reader user can miss one, and "the calendar update is still catching up" is worth keeping visible. A message clears on the counselor's next action, and errors also have a Dismiss button.

## 5. Constraints
- Plain HTML, CSS and JS. No framework, no build, no CDN fonts or icon packs (inline SVG for the few icons). Tokens as CSS variables at the top of `style.css`.
- Works from 360px wide up. Touch targets at least 44px. Visible focus rings. Labels tied to inputs. Color is never the only signal.
- **Student privacy:** no student or guardian email or phone anywhere; only the name the student typed (placeholder "A student" if missing).
- Persisting this brief: the impeccable skill reads surface briefs only from `.impeccable/surfaces/` in a format it writes itself, so this file is not picked up automatically. At build time, save the confirmed brief through the skill rather than hand-building that file.
- Logic stays in `lib.mjs`. `app.js` changes are limited to rendering and the inline confirm; no change to backend calls.

## 6. Open decisions (need a human answer, builder must not guess)
1. **Look and feel (conflicts with PRODUCT.md).** PRODUCT.md for the student app says "clay over flat" and lists dry gray portals as an anti-reference. This brief makes the portal calm and official because its users are adult counselors doing a task. Should the portal instead match the app's playful look? Calm is recommended; it is your call.
2. **Meet link on each session.** Counselors will want it. Cost: the portal migration is already on staging and cannot be edited, so this needs a new migration file plus edits to FR-009 and SC-004. Include or leave out?
3. **First name only.** `student_name` is free text a student typed (app spec FR-006a); it cannot be split reliably, so showing "first name only" is really a question for the student app's spec (for example, ask for a first name at entry). Until then the portal shows the name as typed.
4. **"Copy Monday to all weekdays."** New logic in `lib.mjs` with a test, and it must skip days that hold several time blocks. Keep, or drop to stay strictly visual?
## 7. How it will be checked (one batch, not a loop)
- Build everything, then one detector run (`detect.mjs`) and one browser pass at desktop and 390px wide, fix in one batch, one confirming pass.
- Run the `web-design-guidelines` review on the three files.
- Keep `node --test counselor-portal/lib.test.mjs` green.
- The real sign-in and photo upload still need the staging walkthrough.

## 8. Out of scope
Dark mode, a sidebar or tabs, a calendar grid, notifications, and any redesign of the student app.
