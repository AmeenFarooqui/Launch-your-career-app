---
name: Launch Your Career Counselor Portal
description: A calm purple work tool where a counselor's week is one column of sessions drawn by their real length.
colors:
  header-purple: "#5c0097"
  lavender-ground: "#f4eefb"
  card-white: "#ffffff"
  lavender-line: "#e1d3f0"
  ink: "#2d2f2f"
  muted-ink: "#5d6065"
  action-violet: "#8800de"
  action-violet-hover: "#7300bd"
  chip-lilac: "#ddb9ff"
  chip-ink: "#2a0047"
  progress-lilac: "#e7d3fa"
  skeleton-lilac: "#ebe0f6"
  field-border: "#8a7a99"
  notice-amber: "#fff1b8"
  notice-amber-ink: "#3b2f00"
  notice-amber-line: "#e0c85a"
  ok-green: "#006b0a"
  ok-tint: "#e3f4e6"
  ok-ink: "#064a0d"
  err-red: "#b3001f"
  err-tint: "#fde7e5"
  err-ink: "#7a0016"
  len-30: "#a96be3"
  len-60: "#8a3fd1"
  len-90: "#6e1fb5"
  len-120: "#4c0a85"
typography:
  brand:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 700
    lineHeight: 1.2
  headline:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 700
    lineHeight: 1.2
  title:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1rem"
    fontWeight: 700
    lineHeight: 1.2
  body:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.5
  small:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  chip:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    lineHeight: 1.5
rounded:
  sm: "4px"
  md: "8px"
  card: "12px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  button-primary:
    backgroundColor: "{colors.action-violet}"
    textColor: "{colors.card-white}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "10px 18px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.action-violet-hover}"
  button-secondary:
    backgroundColor: "{colors.card-white}"
    textColor: "{colors.header-purple}"
    rounded: "{rounded.md}"
    padding: "10px 18px"
    height: "44px"
  button-danger:
    backgroundColor: "{colors.card-white}"
    textColor: "{colors.err-red}"
    rounded: "{rounded.md}"
    padding: "10px 18px"
    height: "44px"
  button-quiet:
    textColor: "{colors.err-red}"
    rounded: "{rounded.md}"
    height: "44px"
  card:
    backgroundColor: "{colors.card-white}"
    rounded: "{rounded.card}"
    padding: "24px"
  session-row:
    backgroundColor: "{colors.card-white}"
    rounded: "{rounded.card}"
    padding: "12px 16px"
  input:
    backgroundColor: "{colors.card-white}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "10px 12px"
    height: "44px"
  status-chip:
    backgroundColor: "{colors.chip-lilac}"
    textColor: "{colors.chip-ink}"
    typography: "{typography.chip}"
    rounded: "{rounded.pill}"
    padding: "4px 12px"
  header-band:
    backgroundColor: "{colors.header-purple}"
    textColor: "{colors.card-white}"
    padding: "12px 24px"
    height: "64px"
---

# Design System: Launch Your Career Counselor Portal

Scope: this file covers `counselor-portal/` only (plain HTML, CSS and JS, web, Operate mode). The student Expo app at the repo root has its own, separate identity and is not described here. There are no raster assets: no photographs, illustrations or generated images ship. The only graphics are three inline SVG icons (check, warning triangle) in `index.html` and `app.js`, plus the length bar, which is CSS.

## Overview

**Creative North Star: "The Week as One Column"**

A counselor's week is a single calm column of sessions, each drawn by its real length. The portal is a small official work tool: the same purple family as the student app, but quieter, flatter and denser in information than its playful sibling. It refuses the grey admin table and the game look. Nothing decorates; every colour that is not neutral either marks the shell, the one main action, or a session length.

The deep-purple header band holds the shell. Below it, a lavender ground carries white cards with fine lavender lines and 12px corners. Action violet appears once per screen as the filled primary. The signature is the length bar: four purple steps, one per session length, always paired with the length written out.

**Key Characteristics:**
- One 760px column, left-aligned content on a lavender ground.
- Flat: lines and tone separate things, not shadows.
- One filled primary per screen; everything else is outlined, quiet, or a text link.
- Colour is never the only signal: statuses carry icons or words, bars carry the minutes.
- Plain system sans, no display face.
- 44px minimum touch targets everywhere; works from 360px up.

## Colors

A deep-purple and lavender family with a single saturated violet for action; status colours appear only as tinted notices. Every text/background pair is machine-checked for contrast by `contrast.test.mjs` (30 pairs).

### Primary
- **Header Purple** (#5c0097): the shell band, the secondary button text and border, day headings, link text, the current progress step.
- **Action Violet** (#8800de): the one main action per screen, keyboard focus ring, checkbox accent, caret. Hover deepens to #7300bd.

### Neutral
- **Lavender Ground** (#f4eefb): page background and secondary-button hover.
- **Card White** (#ffffff): cards, session rows, inputs.
- **Lavender Line** (#e1d3f0): card, row, fieldset and section borders.
- **Ink** (#2d2f2f) body text; **Muted Ink** (#5d6065) helper text and counts.
- **Chip Lilac** (#ddb9ff) with **Chip Ink** (#2a0047): the approval status chip in the header, text selection. **Progress Lilac** (#e7d3fa) and **Skeleton Lilac** (#ebe0f6) are the quiet fills for upcoming progress steps and loading rows.
- **Field Border** (#8a7a99): input outlines, darker than the line colour so fields read as controls.

### Status
- **Notice Amber** (#fff1b8, ink #3b2f00, line #e0c85a): the reconnect banner under the header.
- **OK Green** (#006b0a, tint #e3f4e6, ink #064a0d): done steps, success message.
- **Error Red** (#b3001f, tint #fde7e5, ink #7a0016): errors, field errors, the Cancel text button, the inline confirm step.

### Length scale (signature)
- **Len 30** #a96be3, **Len 60** #8a3fd1, **Len 90** #6e1fb5, **Len 120** #4c0a85: one step per session length, each at least 3:1 against white.

### Named Rules
**The One Primary Rule.** One filled Action Violet button per screen. In the agenda it is only the next session's Join; later Joins are outlined.
**The Length Is Written Rule.** A length bar never appears without its minutes in text beside it. Colour step and bar width both encode length, and the words carry it for anyone who cannot tell the purples apart.

## Typography

**Font:** the system stack (system-ui, -apple-system, Segoe UI, Roboto, sans-serif) for everything. It is the contract's choice for a plain Operate tool, so there is no display face and none should be added for headings; hierarchy comes from weight and size.

### Hierarchy
- **Brand** (700, 1.125rem, 1.2): "Launch Your Career" in the header, no-wrap.
- **Headline** (700, 1.25rem, 1.2, balanced wrap): card and page headings such as "Upcoming sessions".
- **Title** (700, 1rem): form section headings, list titles.
- **Body** (400, 1rem, 1.5): paragraphs; labels are 600.
- **Small** (0.875rem): muted helper text, day headings (700, Header Purple), field errors.
- **Chip** (600, 0.8125rem): status chip and progress steps.
- Session time is bold with tabular numerals so times align down the list.

## Layout

A single column, `max-width: 760px`, centred, with 24px top and 96px bottom padding (the extra bottom room keeps the sticky Save button from covering a focused field). Spacing runs on a 4/8/12/16/24px rhythm; cards pad 24px, session rows 12px 16px, rows sit 8px apart.

The session row is a four-column grid: 5.5rem time, flexible name, 10.5rem length, 14.5rem actions. Every column except the name is fixed so the bars line up down the whole list. One breakpoint at 600px: rows collapse to one column, actions align left, the header brand stacks, padding tightens, and Save becomes sticky at the bottom of the viewport. Time-range inputs wrap inside each weekday row.

## Elevation & Depth

Flat. Depth comes from the 1px lavender border and the white-on-lavender tone shift. There are no ambient or structural shadows. The single `box-shadow` in the CSS is a 12px solid card-coloured spread behind the sticky phone Save button; it is a backing so text never shows through, not an elevation style.

## Shapes

12px corners on cards, session rows, fieldsets and skeletons; 8px on buttons, inputs, notices and the skip link; fully round pills for the status chip and progress steps; the profile photo preview is a 96px circle; the length bar is a 10px-tall capsule (5px radius). Borders are 1px; the focus ring is 3px.

## Components

### Buttons
Controls are 44px minimum height, 8px radius, weight 600. **Primary** is filled Action Violet with white text, hover #7300bd, disabled at 55% opacity. **Secondary / outlined Join** is white with Header Purple text and border. **Quiet Cancel** is an underlined Error Red text button with no fill, a tint on hover; it is the idle state of cancelling. **Danger** is white with a red border and appears only in the inline confirm step ("Yes, cancel" beside a secondary "Keep"). **Link** buttons are underlined text (Sign out in white on the header, Dismiss in purple).

### Session row
A white 12px-radius row: bold time, student name (wraps anywhere), length bar plus written minutes, then Join and Cancel. Cancel swaps in place for the inline confirm text, "Yes, cancel" and "Keep"; reasons a session cannot be cancelled wrap right-aligned beneath the buttons. Grouped under day headings ("Today" first).

### Length bar (signature)
A 10px-high capsule: 25px, 50px, 75px, 100px wide for 30, 60, 90, 120 minutes, coloured len-30 to len-120, in its own aligned column, always followed by the written length.

### Inputs
White, 1px Field Border, 8px radius, 44px tall, 10px 12px padding, labels above in 600 weight. Invalid fields turn the border Error Red and show a field error below; a summary block with an error tint lists problems at the top of the form. Checkboxes are 20px with Action Violet accent. File inputs carry a matching secondary-style button.

### Chips and progress line
The header chip is a pill in Chip Lilac. The setup progress line is a row of pills: upcoming in Progress Lilac, current in Header Purple with white bold text, done in OK tint with a check icon and screen-reader "(done)". It is shown only while setup or approval is unfinished.

### Notices
Banner and message regions stay in the DOM (collapsed, not hidden) so screen readers keep watching them. The reconnect banner is Notice Amber directly under the header with a warning icon; messages are green or red tint with an icon where needed.

### Navigation and focus
There is no navigation bar: the header holds the brand, status chip and Sign out; Edit profile sits at the right of the agenda heading. A skip link leads to main content. Focus is a 3px Action Violet outline, white on the header.

## Do's and Don'ts

### Do:
- **Do** keep one filled Action Violet (#8800de) button per screen; outline the rest.
- **Do** write the session length next to every length bar.
- **Do** keep Cancel as a quiet red text button and reserve the danger style for the inline confirm step.
- **Do** keep all non-name columns of the session row fixed so bars align.
- **Do** keep targets at 44px, focus rings visible, and contrast pairs under `contrast.test.mjs`.
- **Do** use 12px radius for containers and 8px for controls.

### Don't:
- **Don't** add shadows for elevation; separate with tone and 1px lavender lines.
- **Don't** introduce a display font or a second accent colour.
- **Don't** show any student detail beyond the name as typed (or "A student").
- **Don't** use colour alone to signal status or length.
- **Don't** import the student app's playful styling.

## Known gaps

- Google's real consent wording is unverified against the live screen; the "What Google will ask you to allow" list on the sign-in card is written from the requested scopes.
- Finish review (impeccable-finish-reviewer, final disposition: **ship**, 2026-12-16): the first pass returned "fix" with eight findings, all applied; a second pass found one regression (the phone header wrapping on the long "Awaiting approval" chip), which was fixed; the final pass confirmed it and returned "ship". The reviewer's scope was the scored fixes plus the confirm step, not the whole surface. Not captured, and checked only by browser checks instead: focus rings, hover and active states, and the error, load and skeleton states. The long-name row wraps to three lines at desktop, acceptable but not tuned. The "Keep keeps Join filled" behaviour was not seen in a capture by the reviewer.
- Evidence: the detector ran three times (one finding, an img with no src, fixed; the rest clean); 56 browser checks in `dev/check.mjs` and 59 unit and contrast tests pass (the counts grew after the review, which came after the design verdict); captures of the signed-in states live in the git-ignored `.impeccable/review/`.
