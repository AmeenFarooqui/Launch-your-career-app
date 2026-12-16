// Checks every text/background and non-text pairing in public/style.css against WCAG AA.
// Tokens are read from the stylesheet itself, so changing a color there re-runs these checks.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("./public/style.css", import.meta.url), "utf8");
const token = (name) => {
  const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  assert.ok(m, `token --${name} not found in style.css`);
  return m[1];
};
// A literal color used directly in a rule must still be in the stylesheet (so this test cannot drift from it).
const literal = (hex) => { assert.ok(css.toLowerCase().includes(hex.toLowerCase()), `${hex} is no longer in style.css`); return hex; };

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

const WHITE = "#ffffff";
const text = [
  ["body text on the page ground", token("ink"), token("ground")],
  ["body text on a card", token("ink"), token("card")],
  ["muted text on a card", token("muted"), token("card")],
  ["muted text on the page ground", token("muted"), token("ground")],
  ["header text", WHITE, token("header")],
  ["primary button", token("primary-ink"), token("primary")],
  ["primary button hover", WHITE, literal("#7300bd")],
  ["status chip", token("chip-ink"), token("chip")],
  ["reconnect banner", token("warn-ink"), token("warn")],
  ["link inside the banner", token("header"), token("warn")],
  ["secondary button and links on white", token("header"), WHITE],
  ["links and day headings on the ground", token("header"), token("ground")],
  ["danger button and field errors on white", token("err"), WHITE],
  ["field errors on a card", token("err"), token("card")],
  ["success message", literal("#064a0d"), token("ok-tint")],
  ["error message", literal("#7a0016"), token("err-tint")],
  ["progress step, waiting", literal("#2a0047"), literal("#e7d3fa")],
  ["progress step, current", WHITE, token("header")],
  ["progress step, done", literal("#064a0d"), token("ok-tint")],
  ["Join link", WHITE, token("primary")],
];
for (const [name, fg, bg] of text) {
  test(`text contrast: ${name}`, () => assert.ok(ratio(fg, bg) >= 4.5, `${fg} on ${bg} is ${ratio(fg, bg).toFixed(2)}:1, needs 4.5:1`));
}

const nonText = [
  ["length bar 30 min on a card", token("len-30"), token("card")],
  ["length bar 60 min on a card", token("len-60"), token("card")],
  ["length bar 90 min on a card", token("len-90"), token("card")],
  ["length bar 120 min on a card", token("len-120"), token("card")],
  ["focus ring on the ground", token("primary"), token("ground")],
  ["focus ring on a card", token("primary"), token("card")],
  ["focus ring on the header", WHITE, token("header")],
  ["input border on white", literal("#8a7a99"), WHITE],
  ["checkbox and button border on white", token("header"), WHITE],
];
for (const [name, fg, bg] of nonText) {
  test(`non-text contrast: ${name}`, () => assert.ok(ratio(fg, bg) >= 3, `${fg} on ${bg} is ${ratio(fg, bg).toFixed(2)}:1, needs 3:1`));
}

test("the four length-bar steps stay distinguishable from each other", () => {
  const steps = ["len-30", "len-60", "len-90", "len-120"].map(token);
  for (let i = 1; i < steps.length; i++) assert.ok(ratio(steps[i - 1], steps[i]) >= 1.25, `step ${i} and ${i + 1} are too close`);
});
