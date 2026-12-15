# Launch Your Career Constitution

## Core Principles

### I. The Server Decides
Every booking rule (lead time, cancel cutoff, booking limit, verified contacts, approval) is enforced on the server. The app and portal may mirror a rule for a better experience, but must never be the only check.

### II. Minors' Data Is Minimal
Students are minors. Collect only what a feature needs, expose only the student's display name to counselors, never log or return contact details to a client that does not own them, and make deletion real or do not offer it.

### III. Honest Outcomes
Show the real result of every action: success, a specific refusal reason, or "still syncing". Never a generic error, and never claim success that has not happened.

### IV. Simplest Thing That Works
No new framework, library or service without a stated need. Reuse existing components and conventions. The portal stays a static site with no build step.

### V. Tested Where It Matters
Rules enforced by the server are tested against a real local database and functions. Pure logic has unit tests. Real Google, real email delivery and push are checked by hand and recorded.

## Constraints

- Counselor approval is a manual operator action. The portal and app never set it.
- Deploying, pushing to master, and anything touching real Google or email accounts are done only when the owner says so. Risky work goes on a review branch.
- No em dashes in generated prose.

## Development Workflow

- Specs describe what and why, plans describe how, tasks are ordered by user story.
- Run the full test suite before calling work done, and report failures as they are.
- Run Supabase CLI commands from PowerShell, not Bash, on this machine.

## Governance

This constitution guides spec, plan and task review. Changes are made deliberately with `/speckit-constitution`, with the version and date updated.

**Version**: 1.0.0 | **Ratified**: 2026-12-15 | **Last Amended**: 2026-12-15
