# Feature Specification: Counselor Booking in the Student App

**Feature Branch**: `002-counselor-booking-app` (no branch created; work continues on the current branch)

**Created**: 2026-12-15

**Status**: Draft

**Input**: User description: "Plan 4 of the counselor booking feature: the student-facing app screens. A Counselors tab to browse and book, verified contact details, a My Bookings screen to cancel, reschedule and rate, push notifications, and real account sign-out and deletion. Source: docs/superpowers/plans/2026-09-02-counselor-booking-app.md and docs/superpowers/specs/2026-09-02-counselor-booking-design.md"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Browse counselors (Priority: P1)

A student opens the Counselors tab and sees the pool of bookable counselors, each with photo, name, short bio, and average star rating. Tapping one opens the counselor's page.

**Why this priority**: It is the entry point to the whole feature and gives something visible and useful on its own.

**Independent Test**: With a few approved and unapproved counselors in place, confirm only approved, connected ones appear with correct ratings, and an empty pool shows a friendly message.

**Acceptance Scenarios**:

1. **Given** approved and connected counselors exist, **When** the student opens the tab, **Then** each is listed with photo, name, bio and average rating.
2. **Given** a counselor with no reviews, **When** listed, **Then** they show as "no ratings yet" rather than zero stars.
3. **Given** nobody is bookable, **When** the tab opens, **Then** a clear empty state is shown.
4. **Given** the list cannot load, **When** the student opens the tab, **Then** they see the real reason and a retry control.
5. **Given** a counselor is unapproved or disconnected, **When** the student browses, **Then** that counselor is not shown.

---

### User Story 2 - Book a session (Priority: P1)

On a counselor's page the student picks one of the lengths that counselor offers, sees open times for the next 14 days in their own timezone, picks one, and confirms. The booking is confirmed with a video meeting link, and the student, guardian and counselor are emailed by the calendar.

**Why this priority**: This is the feature's purpose.

**Independent Test**: Book an open slot end to end and confirm the booking exists, shows a meeting link, and the invite went to all three parties. Then try a taken slot and confirm a clear message.

**Acceptance Scenarios**:

1. **Given** a counselor page, **When** the student chooses a length, **Then** only that counselor's offered lengths are choices and open times for the chosen length appear.
2. **Given** open times, **When** the student confirms one, **Then** a confirmed booking appears with a meeting link and the student is told who was invited.
3. **Given** the slot was just taken by someone else, **When** the student confirms, **Then** they are told it is no longer available and the times refresh.
4. **Given** the student already has 3 upcoming bookings, **When** they try to book, **Then** they are told they have reached the limit.
5. **Given** no open times, **When** the page loads, **Then** a plain "no times available" message is shown.
6. **Given** the invite is still being sent, **When** the booking is confirmed, **Then** the student sees that the invite is catching up, not a false "all sent".
7. **Given** a poor connection, **When** a request fails, **Then** the student sees a retry option and is never double-booked by retrying.

---

### User Story 3 - Verify contact details before the first booking (Priority: P1)

The first time a student books, they enter their own email and a guardian's email. The two must differ. Each address is verified with a one-time code sent to it, and booking is blocked until both are verified. Changing an address later requires verifying again.

**Why this priority**: Without proof of ownership, the platform could be used to send invitations to arbitrary people, including a minor's contacts. It is required before launch.

**Independent Test**: Start a first booking with no saved details, complete both verifications, and confirm the booking proceeds. Then confirm each failure case blocks it.

**Acceptance Scenarios**:

1. **Given** a student with no saved details, **When** they start to book, **Then** they are asked for an optional display name and both addresses before anything else.
2. **Given** both addresses are the same, **When** they submit, **Then** it is refused.
3. **Given** a code was sent, **When** the student enters it correctly within its lifetime, **Then** that address is marked verified.
4. **Given** a wrong, expired or already used code, **When** entered, **Then** it is refused with a reason, and after 5 wrong tries a new code is required.
5. **Given** too many codes requested for one address or by one student, **When** another is requested, **Then** the student is told to wait.
6. **Given** both addresses are verified, **When** the student books, **Then** the booking goes through with no further prompt.
7. **Given** a verified address is later changed, **When** the student books, **Then** the new address must be verified first.
8. **Given** a guardian address that belongs to a counselor, **When** it is verified, **Then** nothing about that counselor's own account is affected.

---

### User Story 4 - Manage my bookings (Priority: P2)

A My Bookings screen lists upcoming and past sessions. For an upcoming one the student can cancel or reschedule. A reschedule lets them choose a new length (from the counselor's current options) and a new open time, and keeps the same meeting link.

**Why this priority**: Plans change, and students need to be able to undo a booking.

**Independent Test**: Cancel one seeded upcoming booking and reschedule another, then confirm the lists, the meeting link, and the calendar notifications.

**Acceptance Scenarios**:

1. **Given** upcoming and past bookings, **When** the student opens the screen, **Then** they are shown in two groups in the right order, in local time.
2. **Given** an upcoming booking more than one hour away, **When** the student cancels after confirming, **Then** it moves to cancelled and the slot reopens.
3. **Given** a booking less than one hour away, **When** the student tries to cancel or reschedule, **Then** the action is unavailable and the reason is stated.
4. **Given** a reschedule, **When** the student opens it, **Then** they can pick a new length and a new time, and the new time must be at least 2 hours from now.
5. **Given** the counselor no longer offers the booking's original length, **When** the student reschedules, **Then** they can still move it by choosing a length that is offered.
6. **Given** a reschedule or cancel is still syncing to the calendar, **When** the result returns, **Then** the student is told it is catching up.
7. **Given** any failed action, **When** the result returns, **Then** the real reason is shown, not a generic error.

---

### User Story 5 - Rate a finished session (Priority: P2)

After a session has ended, the student can leave a 1 to 5 star rating once. Ratings feed the average shown on the Counselors tab.

**Why this priority**: It builds trust in the pool and is cheap to do once bookings exist.

**Independent Test**: Rate a seeded past booking and confirm it is saved once, cannot be repeated, and updates the counselor's average.

**Acceptance Scenarios**:

1. **Given** a session that has ended and was not cancelled, **When** the student rates it, **Then** the rating is saved and the control becomes read-only.
2. **Given** a session that has not ended or was cancelled, **When** the student looks at it, **Then** no rating control is offered.
3. **Given** a session already rated, **When** the student tries again, **Then** it is refused.

---

### User Story 6 - Get notified (Priority: P3)

If the student allows notifications, the app registers for them and sends a message on booking events. Declining or failing never blocks anything.

**Why this priority**: Nice to have; invites by email already cover the essentials.

**Independent Test**: With permission granted, confirm a booking event produces a notification. With permission denied, confirm the app and booking still work.

**Acceptance Scenarios**:

1. **Given** permission is granted, **When** a booking is confirmed, **Then** the student receives a notification.
2. **Given** permission is denied or registration fails, **When** the app starts or the student books, **Then** nothing is blocked and no error is shown.

---

### User Story 7 - Log out and delete my account for real (Priority: P2)

Log Out ends the student's session honestly, with a warning when the account is anonymous that its bookings will no longer be reachable. Delete Account cancels upcoming bookings, removes the student's stored contact details and personal data, signs them out, and clears local state, or the button is not offered.

**Why this priority**: Students are minors and the platform now holds a guardian's email, so "Delete Account" cannot be a button that only navigates.

**Independent Test**: Delete an account that has upcoming bookings and confirm those are cancelled, no contact details remain, and the app returns to a fresh state.

**Acceptance Scenarios**:

1. **Given** an anonymous account, **When** the student logs out, **Then** they are warned that the account and its bookings cannot be recovered and must confirm.
2. **Given** an account with upcoming bookings, **When** the student deletes it after confirming, **Then** those bookings are cancelled with notifications, personal contact details are removed, and the app starts fresh.
3. **Given** a deletion that cannot complete, **When** it fails, **Then** the student is told and nothing is half-deleted from their point of view.
4. **Given** past bookings, **When** the account is deleted, **Then** the counselor's session history is retained without the student's contact details.

---

### Edge Cases

- The student's clock or timezone is wrong or changes: times shown follow the device, and the server decides what is bookable.
- The student leaves the booking screen mid-request and returns: they see the true state, not a duplicate attempt.
- A counselor is deactivated while a student has bookings with them: those bookings show as cancelled with the reason.
- Daylight saving changes between booking and session: the displayed time stays correct.
- School or shared Wi-Fi drops mid-action: every action has a clear retry and never double-submits.
- A student uninstalls or clears data: an anonymous account and its bookings are not recoverable. The student is warned before this can happen on logout.
- A very long bio or missing photo does not break the card layout.
- The email provider is down: the student is told codes cannot be sent right now, and no booking is allowed unverified.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The app MUST provide a Counselors tab listing approved, connected counselors with photo, name, bio and average rating, plus loading, empty and error states.
- **FR-002**: A counselor page MUST offer only the session lengths that counselor offers, and then show open times for the chosen length over the next 14 days, in the student's local time.
- **FR-003**: Students MUST be able to confirm a booking that results in a confirmed session with a video meeting link and an invitation sent to the student, the guardian and the counselor.
- **FR-004**: The app MUST show the true outcome of every action: success, a specific refusal reason (slot taken, limit reached, too soon, unverified contact), or "still syncing".
- **FR-005**: The app MUST show the real server-provided reason for any failed action, never a generic network message.
- **FR-006**: On a first booking the app MUST collect the student's email and a different guardian email, and MUST refuse identical addresses.
- **FR-006a**: The app MUST let the student give an optional display name (a first name or nickname) that counselors see on their sessions. Without one, counselors see "Student".
- **FR-007**: The app MUST verify both addresses with a one-time code before the first booking, and MUST block booking until both are verified.
- **FR-008**: Codes MUST expire after 10 minutes, be single use, allow at most 5 wrong attempts, and be limited to 3 codes per address per hour and 10 codes per student per day.
- **FR-009**: Changing a verified address MUST require verifying the new address before the next booking.
- **FR-010**: The app MUST provide a My Bookings screen with upcoming and past groups, in local time.
- **FR-011**: Students MUST be able to cancel an upcoming session after a confirmation step, unless it starts in under one hour.
- **FR-012**: Students MUST be able to reschedule an upcoming session to a new open time and a newly chosen length from the counselor's current options, keeping the same meeting link, unless it starts in under one hour. The new time MUST be at least 2 hours away.
- **FR-013**: A student MUST NOT be able to hold more than 3 upcoming confirmed bookings, and MUST be told clearly when at the limit.
- **FR-014**: Students MUST be able to leave one 1 to 5 star rating per finished, non-cancelled session, and ratings MUST update the counselor's displayed average.
- **FR-015**: The app MUST register for push notifications best effort. Denied permission or a failed registration MUST NOT block start-up, booking, or any screen.
- **FR-016**: Log Out MUST end the session, and for an anonymous account MUST warn that it cannot be recovered and require confirmation.
- **FR-017**: Delete Account MUST cancel upcoming bookings, remove the student's contact details and personal data, sign the student out and clear local state. If it cannot be done for real, the control MUST NOT be offered.
- **FR-018**: A request that fails mid-way MUST leave the student able to retry safely, with no duplicate booking possible from retrying.
- **FR-019**: All new screens MUST reuse the app's existing look, components and navigation conventions, with no new UI library.
- **FR-020**: The existing app behavior and its existing automated tests MUST be unaffected.

### Key Entities *(include if feature involves data)*

- **Student account**: Anonymous by default. Holds an optional display name, optional verified email and guardian email, and a notification token.
- **Counselor card**: Public view of an approved counselor: photo, name, bio, offered lengths, average rating.
- **Booking**: A student, a counselor, a start and end, a status (confirmed or cancelled), a meeting link, and a sync state describing whether the calendar invite has caught up.
- **Verification code**: A short-lived single-use code tied to one student and one email address.
- **Verified contact**: Proof that a specific address was confirmed by a specific student at a specific time.
- **Review**: One star rating per finished booking.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A verified student can go from opening the Counselors tab to a confirmed booking in under 2 minutes.
- **SC-002**: A first-time student can finish contact entry and both verifications in under 3 minutes.
- **SC-003**: 100% of booking attempts into a taken, too-soon, or over-limit slot are refused with a specific reason, and none create a duplicate.
- **SC-004**: No unverified address ever receives a booking invitation, confirmed by test.
- **SC-005**: Every defined failure case (taken slot, limit reached, too soon, unverified contact, offline, email service down) shows a message that names the problem and a next step, confirmed by walking each case in review.
- **SC-006**: After Delete Account, no student email or guardian email remains for that student, confirmed by test.
- **SC-007**: With notifications denied, the full booking journey completes with no change.

## Assumptions

- The backend (counselor pool, availability, create, cancel, reschedule, deactivation, durable calendar sync) exists from Plan 2 and is hardened. This feature uses it as is.
- New server pieces this feature needs: the code send and verify steps, the verified-contact check inside booking, rating support, and account deletion. They are in scope here but specified only by behavior in this document.
- A transactional email service is needed for codes. Resend is the suggested provider. The choice is a planning decision, not a requirement of this spec.
- Students stay on anonymous accounts. Real sign-in and signup for students are out of scope here.
- Counselors are onboarded and approved separately (Plan 3), and approval is manual.
- Times shown are in the device timezone. Counselor timezone is only for their working hours.
- Out of scope: payments, chat, other video providers, rating comments, multiple push devices, admin tooling.
- The 14-day window, 2-hour lead time, 1-hour cutoff, 3-booking limit, 10-minute code life and 5-try limit are taken from the approved design.
