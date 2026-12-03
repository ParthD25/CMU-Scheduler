// node --test src/components/button-motion.test.mjs — 2026-11-20, motion on the buttons: the shared .btn (Button and
// ButtonLink in ui.tsx) eases its colours, lift and fade and presses down slightly, on the app's motion tokens, under
// 200 ms, moving only transform, opacity and colours; reduced motion switches all of it off. Source pins on the CSS.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const css = strip(src("./components.css"));
const globals = strip(src("../app/globals.css"));
const root = globals.match(/:root \{([\s\S]*?)\n\}/)?.[1] ?? "";
const ui = src("./ui.tsx");
/** The body of the first rule whose selector list is exactly `sel` (a regex source). */
const rule = (sel, from = css) => from.match(new RegExp(`(?:^|\\})\\s*${sel}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
const ms = (v) => (v.endsWith("ms") ? Number(v.slice(0, -2)) : Number(v.slice(0, -1)) * 1000);

test("the motion tokens are on :root, short, and settle with no overshoot", () => {
  const tok = (name) => root.match(new RegExp(`${name}: ([^;]+);`))?.[1];
  for (const name of ["--dur-fast", "--dur-press"]) {
    const v = tok(name);
    assert.match(v ?? "", /^\d+(?:\.\d+)?m?s$/, `${name} is a duration`);
    assert.ok(ms(v) > 0 && ms(v) <= 200, `${name}: ${v}, under about 200 ms`);
  }
  const ease = tok("--ease-out")?.match(/^cubic-bezier\(([^)]+)\)$/)?.[1].split(",").map(Number);
  assert.ok(ease, "--ease-out is a cubic-bezier");
  assert.ok(ease[1] >= 0 && ease[1] <= 1 && ease[3] >= 0 && ease[3] <= 1, "no overshoot or undershoot");
});

test("every button goes through .btn, and .btn transitions only colours, shadow, opacity and transform, on tokens", () => {
  // Button and ButtonLink both draw their class from btnClass, which always starts with "btn"
  assert.match(ui, /const btnClass = \([^)]*\) =>\s*cx\("btn", `btn--\$\{variant\}`/);
  assert.equal(ui.match(/className=\{btnClass\(variant, size, className\)\}/g)?.length, 2, "Button and ButtonLink");
  const body = rule("\\.btn");
  const transition = body.match(/transition:([^;]+);/)?.[1] ?? "";
  const parts = transition.split(",").map((p) => p.trim().split(/\s+/));
  assert.deepEqual(parts.map(([prop]) => prop).sort(), ["background-color", "border-color", "box-shadow", "opacity", "transform"]);
  for (const [prop, dur, ease, ...rest] of parts) {
    assert.match(dur, /^var\(--dur-(?:fast|press)\)$/, `${prop}: a duration token`);
    assert.equal(ease, "var(--ease-out)", `${prop}: the easing token`);
    assert.deepEqual(rest, [], `${prop}: no delay`);
  }
  assert.doesNotMatch(transition, /\b(?:all|width|height|padding|margin|top|left|font-size|gap)\b/, "nothing that moves the layout");
});

test("the press scales down slightly and only on an enabled button; the lift reads the ink token", () => {
  const press = rule('\\.btn:active:not\\(:disabled, \\[aria-disabled="true"\\]\\)');
  const scale = Number(press.match(/transform: scale\(([0-9.]+)\);/)?.[1]);
  assert.ok(scale >= 0.95 && scale < 1, `scale(${scale}): slight`);
  const lift = rule('\\.btn:is\\(:hover, :focus-visible\\):not\\(:disabled, \\[aria-disabled="true"\\], \\.btn--ghost\\)');
  assert.match(lift, /box-shadow: 0 1px 2px color-mix\(in srgb, var\(--ink\) \d+%, transparent\);/);
  // the size stays the same: min-height and padding are what they were
  assert.match(rule("\\.btn"), /min-height: 34px;\s*padding: 6px 14px;/);
  assert.match(rule("\\.btn--sm"), /min-height: 28px;\s*gap: 5px;\s*padding: 3px 10px;/);
  // and the focus ring is still globals.css's 2px red outline, never on a transition
  assert.match(globals, /:focus-visible \{\s*outline: 2px solid var\(--red\);\s*outline-offset: 2px;\s*\}/);
  assert.doesNotMatch(css, /transition:[^;]*outline/, "the focus ring never eases in");
});

test("reduced motion: no transition and no press on .btn or the sidebar's buttons", () => {
  const at = css.indexOf("@media (prefers-reduced-motion: reduce) {");
  assert.ok(at > css.indexOf(".btn--sm {"), "the block comes after the rules it overrides");
  const block = css.slice(at, css.indexOf("\n}\n", at));
  assert.match(block, /\.btn,\s*\.spine-toggle,\s*\.spine-signout \{\s*transition: none;\s*\}/);
  assert.match(block, /\.btn:active:not\(:disabled, \[aria-disabled="true"\]\),\s*:is\(\.spine-toggle, \.spine-signout\):active \{\s*transform: none;\s*\}/, "same selector as the press, so it wins");
  // the global backstop stays too
  assert.match(globals, /@media \(prefers-reduced-motion: reduce\) \{\s*\*,\s*\*::before,\s*\*::after \{\s*animation-duration: 0\.001ms !important;\s*transition-duration: 0\.001ms !important;/);
});

test("the page-level filter buttons (Review, Logs) ease and press on the same tokens, and stop under reduced motion", () => {
  for (const page of ["../app/(app)/review/page.module.css", "../app/(app)/logs/page.module.css"]) {
    const p = strip(src(page));
    assert.match(rule("\\.filter", p), /transition:\s*background-color var\(--dur-fast\) var\(--ease-out\),\s*border-color var\(--dur-fast\) var\(--ease-out\),\s*color var\(--dur-fast\) var\(--ease-out\),\s*transform var\(--dur-press\) var\(--ease-out\);/, page);
    assert.match(rule("\\.filter:active", p), /transform: scale\(0\.97\);/, page);
    assert.match(p, /@media \(prefers-reduced-motion: reduce\) \{\s*\.filter \{\s*transition: none;\s*\}\s*\.filter:active \{\s*transform: none;\s*\}/, page);
  }
});
