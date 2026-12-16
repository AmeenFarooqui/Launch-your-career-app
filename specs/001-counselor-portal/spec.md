# Feature Specification: Counselor Portal

**Feature Branch**: `001-counselor-portal` (no branch created; work continues on the current branch)

**Created**: 2026-12-15

**Status**: Draft

**Input**: User description: "Plan 3 of the counselor booking feature: the counselor's web portal. A counselor signs in with Google, which also grants calendar access, completes a one-time profile and availability setup, sees upcoming sessions, and can cancel one. Source: docs/superpowers/plans/2026-09-02-counselor-booking-portal.md and docs/superpowers/specs/2026-09-02-counselor-booking-design.md"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Sign in and connect my calendar (Priority: P1)

A counselor opens the portal and signs in with their Google account. In that same step they allow the platform to see when they are busy and to create and remove sessions on their calendar. They never create a separate password or a second connection step.

**Why this priority**: Nothing else works without it. A counselor with no verified identity and no calendar access cannot be offered to students at all.

**Independent Test**: Sign in with a fresh Google account and confirm the counselor is recognized, calendar access is recorded as connected, and the counselor lands on the setup form.

**Acceptance Scenarios**:

1. **Given** a first-time counselor, **When** they sign in with Google and approve calendar access, **Then** they are taken to the one-time setup form and their calendar shows as connected.
2. **Given** a returning counselor whose setup is complete, **When** they sign in, **Then** they go straight to their upcoming sessions.
3. **Given** a counselor who declines the calendar permission, **When** sign-in returns, **Then** they are told calendar access is required, and they are not treated as connected.
4. **Given** a counselor who signs in again later, **When** sign-in completes, **Then** calendar access is refreshed so a lapsed connection is repaired.

---

### User Story 2 - Complete one-time setup (Priority: P1)

A new counselor fills in their public profile and availability: name, short bio, photo, timezone, working hours for each weekday (Monday to Friday), and which session lengths they offer (30, 60, 90, or 120 minutes). On submit they are told they are waiting for approval.

**Why this priority**: This is the information students see and the rules bookings follow. Without it a connected counselor still cannot be booked.

**Independent Test**: Submit the form with valid data and confirm the saved profile matches what was entered. Then try invalid submissions and confirm each is refused with a clear message.

**Acceptance Scenarios**:

1. **Given** a connected counselor on the setup form, **When** they submit a complete form, **Then** the profile is saved and they see that approval is pending.
2. **Given** the form with no session length checked, **When** they submit, **Then** it is refused and they are told to pick at least one length.
3. **Given** the form with no working day set, **When** they submit, **Then** it is refused.
4. **Given** working hours where a day ends before it starts, **When** they submit, **Then** it is refused.
5. **Given** a photo that is not an image or is too large, **When** they upload it, **Then** it is refused with a clear reason.
6. **Given** a completed profile, **When** the counselor returns later, **Then** the form is shown pre-filled and they can update it.
7. **Given** a counselor who has not been approved, **When** they finish setup, **Then** the portal never lets them approve themselves, and students cannot book them.

---

### User Story 3 - See upcoming sessions (Priority: P2)

An onboarded counselor sees a list of their upcoming confirmed sessions. Each shows date and time in the counselor's own timezone, the student's name, the length, and a Join link for the video meeting when one exists.

**Why this priority**: It gives counselors a view of what is booked and is the surface for cancelling.

**Independent Test**: With seeded confirmed and cancelled bookings, confirm only upcoming confirmed ones appear, in time order, with the right student name.

**Acceptance Scenarios**:

1. **Given** a counselor with upcoming confirmed sessions, **When** they open the portal, **Then** each session shows time, student name, length and (when the meeting link exists) a Join link, in start order, grouped by day in the counselor's timezone.
2. **Given** a counselor with none, **When** they open the portal, **Then** a plain "no upcoming sessions" message is shown.
3. **Given** a session that is cancelled or already past, **When** the list loads, **Then** it is not shown.
4. **Given** the list is shown, **Then** it exposes no student contact details beyond the name.
5. **Given** a session whose meeting link is not ready yet (calendar sync pending), **When** the list loads, **Then** no Join link is shown for it and nothing looks broken.

---

### User Story 4 - Cancel an upcoming session (Priority: P2)

A counselor cancels one upcoming session from the list. The student and guardian are told, the calendar entry is removed, and the slot opens up again.

**Why this priority**: A change made directly in the counselor's calendar is not known to the platform, so this button is the supported way to keep both sides in sync.

**Independent Test**: Cancel a seeded upcoming session and confirm it leaves the list, the calendar entry is removed, and the student sees it as cancelled.

**Acceptance Scenarios**:

1. **Given** an upcoming session more than one hour away, **When** the counselor confirms cancellation, **Then** the session is cancelled, the calendar entry is removed, and attendees are notified.
2. **Given** a session less than one hour away, **When** they try to cancel, **Then** it is refused and they are told why.
3. **Given** the counselor opens the cancel prompt, **When** they dismiss it, **Then** nothing changes.
4. **Given** the cancel request fails, **When** the counselor sees the result, **Then** the real reason is shown and the session stays in the list.
5. **Given** a cancel is still syncing to the calendar, **When** the result returns, **Then** the counselor is told the calendar update is still catching up.

---

### User Story 5 - Reconnect a lost calendar connection (Priority: P3)

If a counselor's calendar access is revoked or expires, the portal shows a clear banner with a one-click reconnect, instead of failing silently.

**Why this priority**: Without it a counselor silently disappears from the student pool and nobody knows why.

**Independent Test**: Mark a counselor as disconnected and confirm the banner shows and that reconnecting clears it.

**Acceptance Scenarios**:

1. **Given** a counselor whose calendar is disconnected, **When** they open the portal, **Then** a reconnect banner is shown above everything else.
2. **Given** the banner, **When** they reconnect, **Then** the banner disappears and they are bookable again.

---

### Edge Cases

- Sign-in completes but calendar access was not granted, or the grant could not be saved: the counselor is told and the portal stays in a not-connected state, never a half-connected one.
- The counselor's session expires while they are on the page: they are returned to sign-in without losing the form they were filling in where practical.
- A counselor signs in who is not yet approved: they can complete setup and see an "awaiting approval" state, but nothing else.
- A counselor is removed by the operator: they can no longer be booked and the portal shows them as not approved (it does not distinguish "never approved" from "removed").
- The counselor's timezone changes: working hours are read in the new timezone from then on.
- Two browser tabs: cancelling in one must not leave the other showing a stale, still-cancellable session.
- A student name is missing: the row shows a neutral placeholder instead of breaking.
- Slow or dropped network during cancel: the counselor can tell whether the cancel happened before retrying.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Counselors MUST be able to sign in with their Google account, with identity and calendar access granted in a single step.
- **FR-002**: Every sign-in MUST obtain fresh long-lived calendar access, so a lapsed connection is repaired by signing in again.
- **FR-003**: The platform MUST confirm the calendar access works before treating the counselor as connected, and MUST refuse access that lacks the permissions needed to read busy time and manage sessions.
- **FR-004**: First-time counselors MUST complete a one-time setup form: name, bio, photo, timezone, working hours for Monday to Friday, and offered session lengths from 30, 60, 90 and 120 minutes.
- **FR-005**: The form MUST refuse submission with no session length selected, no working day set, or any day whose end is not after its start.
- **FR-006**: Photos MUST be limited to image files under a stated size, and each counselor MUST only be able to replace their own photo. The profile stores only the photo's path inside the counselor's own folder (`<counselor id>/<file>`), never an arbitrary web address, and the database refuses any other value.
- **FR-007**: The portal MUST NOT allow a counselor to set their own approval. Approval stays a manual operator action.
- **FR-008**: A counselor MUST be able to edit their profile and availability after setup.
- **FR-009**: The portal MUST show only the signed-in counselor's own confirmed sessions that have not ended yet (so a session under way keeps its Join link), in start order, in the counselor's timezone, with student name, length and, when it exists, the Join link for the video meeting.
- **FR-010**: The portal MUST NOT expose student email, guardian email, or any contact detail beyond the student's name. (This concerns what the portal shows and returns. The Google Calendar invite for a session does list the student and guardian as attendees, because that is how they receive it.)
- **FR-011**: Counselors MUST be able to cancel an upcoming session after an explicit confirmation step.
- **FR-012**: Cancellation MUST follow the same rules students face: not for sessions that have passed, and not within one hour of the start.
- **FR-013**: Cancellation MUST remove the calendar entry, notify attendees, free the slot, and keep the booking record as cancelled.
- **FR-014**: When a cancel cannot complete, the portal MUST show the real reason and leave the session in the list. When the calendar update is still pending, it MUST say so.
- **FR-015**: The portal MUST show a reconnect banner whenever calendar access is not connected, and reconnecting MUST restore it.
- **FR-016**: The portal MUST show the counselor's approval state (awaiting approval or approved) in plain language.
- **FR-017**: The portal MUST do nothing beyond setup, sessions list, cancel, and reconnect. It MUST NOT offer history, statistics, rescheduling, or messaging.
- **FR-018**: All portal pages MUST work on a current desktop browser and remain usable on a phone-width screen.

### Key Entities *(include if feature involves data)*

- **Counselor**: A signed-in adult offering sessions. Has a name, bio, photo, timezone, Monday to Friday working hours, offered session lengths, approval state, and calendar-connected state.
- **Calendar connection**: The long-lived permission to read busy time and manage sessions on the counselor's calendar. Held privately by the platform and never shown to any client.
- **Session (booking)**: One student, one counselor, a start and end, a status of confirmed or cancelled, and a video meeting link.
- **Student summary**: Only the student's display name, as shown to the counselor.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A new counselor goes from first visit to a finished setup in under 10 minutes.
- **SC-002**: 100% of invalid setup submissions entered in the form (no length, no working day, reversed hours, bad photo) are refused with a message that names the problem.
- **SC-003**: A counselor's cancellation shows as cancelled to the student within 1 minute, and the calendar entry is removed within 5 minutes even if the calendar service is briefly unavailable.
- **SC-004**: In a review of what the portal displays and returns, no student or guardian contact detail appears anywhere.
- **SC-005**: A counselor who loses calendar access sees the reconnect banner on their next visit, and reconnecting makes them bookable again within 1 minute.
- **SC-006**: A counselor cannot set their own approval by any route in the portal.

## Assumptions

- The backend for counselors, bookings, calendar tokens, and the save-token and cancel functions already exists (Plan 2) and is not changed by this feature, apart from small supporting changes needed to show a student's name and the meeting link, to store photos, and to keep the photo value a path inside the counselor's own folder.
- Counselors are adults with a Google account that has a calendar. Other providers are out of scope.
- Approval is a manual human check with no legal weight, as stated in the design. The portal states this plainly to counselors.
- The portal is a separate static site from the student app, hosted independently.
- The Google consent screen must be out of "Testing" status before real counselors are onboarded. That is an external setup task, not part of this feature.
- Counselors who change their calendar directly (outside the portal) are handled by the existing background sync, not by this feature.
- Success criteria for cancel timing rely on the existing background sync and retry behavior.
- Out of scope: history, statistics, rescheduling from the portal, messaging, payments, multiple calendars, other video providers.
