// node --test src/app/showcase/showcase.test.mjs — the public /showcase page (2026-11-08, the 3D "term, taken apart"
// landing page): the app's own tokens only, the figures pinned to the Set B test that measures them, a reduced-motion
// branch that never starts the observer, no fades, the title and links outside the decorative scene, readable text.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const here = new URL("./", import.meta.url);
const read = (p) => readFileSync(new URL(p, here), "utf8");
const files = readdirSync(here).filter((f) => /\.(css|tsx|ts)$/.test(f) && !f.endsWith(".test.mjs"));
const globals = read("../globals.css");
const root = globals.match(/:root \{([\s\S]*?)\n\}/)?.[1] ?? "";

test("colours come from the app's tokens only: no hex, rgb(), hsl() or named colours in the showcase", () => {
  assert.ok(files.length >= 5, `files read: ${files}`);
  for (const f of files) {
    const src = read(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(src, /#[0-9a-f]{3}(?:[0-9a-f]{3})?(?:[0-9a-f]{2})?\b(?![-\w])/i, `${f}: a hex colour`);
    assert.doesNotMatch(src, /\b(?:rgba?|hsla?|oklch|lab|lch)\(/i, `${f}: a colour function`);
    if (f.endsWith(".css")) {
      for (const [, value] of src.matchAll(/:\s*([^;{}]+);/g)) {
        const bare = value.replace(/var\(--[\w-]+\)/g, "");
        assert.doesNotMatch(bare, /\b(?:white|black|red|blue|green|gr[ae]y|orange|yellow|purple|pink|brown|navy|teal|silver|gold|maroon)\b/i, `${f}: a named colour in "${value.trim()}"`);
      }
    }
  }
});

/** The var(--x) names `src` reads that `declared` does not hold. */
const undeclared = (src, declared) => [...src.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]).filter((name) => !declared.has(name));

test("every var(--x) the showcase reads is a globals.css token or set by the showcase itself, the fonts too", () => {
  const declared = new Set([...root.matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
  for (const f of files) for (const m of read(f).matchAll(/(--[\w-]+)\s*:|"(--[\w-]+)"/g)) declared.add(m[1] ?? m[2]);
  declared.add("--hour"); // set inline by components/Timetable.tsx on the week
  for (const f of files) assert.deepEqual(undeclared(read(f), declared), [], `${f}: a var() declared nowhere`);
  // 2026-11-19 (review of #150): the three fonts are :root tokens in globals.css (no next/font since #150), so they are
  // checked like any other. Every --font-* name used to be skipped, and a mistyped one passed
  assert.ok(files.some((f) => /var\(--font-/.test(read(f))), "the showcase reads the font tokens");
  assert.deepEqual(undeclared("font-family: var(--font-dispaly); font: 12px var(--font-mono);", declared), ["--font-dispaly"]);
});

test("2026-11-19 (review of #150): the mono stack starts with fonts a stock Mac or iPhone has, before the generic one", () => {
  // it was "Cascadia Mono", "SFMono-Regular", Consolas, "Liberation Mono": none ships with macOS or iOS (SF Mono only
  // when a person installed it), so Safari fell through to its generic monospace, thin Courier
  const mono = root.match(/--font-mono: ([^;]+);/)?.[1];
  assert.equal(mono, 'ui-monospace, "SFMono-Regular", Menlo, Monaco, "Cascadia Mono", Consolas, "Liberation Mono", monospace');
});

test("the figures are the Set B fixture's, pinned by tests/test_live_setb.py, and add up", () => {
  const data = read("scene-data.ts");
  const fig = Object.fromEntries([...data.matchAll(/^\s+(\w+): (\d+),$/gm)].map(([, k, v]) => [k, Number(v)]));
  // re-pinned 2026-11-20 (a build keeps the office's placements; the fire limit of #144 is gone): it was 3,695 kept,
  // 72 placed, 22 left, with 13 of 94-804 B1's Master rows left out of HBH A301's full Friday block. They stay now
  // re-pinned 2026-11-20, the exemptions slice: the 19 MS-DA 90-711 letters are a question on Upload, answered "they
  // take 90-777" for the fixture, so they are not kept (3,708 kept, 3,789 requests, 42 Friday overlaps before)
  assert.deepEqual(fig, { requests: 3770, keptFromMaster: 3689, placedByEngine: 72, leftForAPerson: 9, monThuConflicts: 0, fridayOverlaps: 36 });
  assert.equal(fig.keptFromMaster + fig.placedByEngine + fig.leftForAPerson, fig.requests);
  const live = readFileSync(new URL("../../../tests/test_live_setb.py", import.meta.url), "utf8");
  const fn = live.match(/def test_with_the_switch_off_full_sections[\s\S]*?\n\n\n/)?.[0] ?? "";
  assert.match(fn, /assert len\(sch\.assignments\) == 3761 and len\(sch\.unplaced\) == 9\n/, "3,761 placed (3,689 kept + 72), 9 left");
  assert.match(fn, /assert sum\(1 for p in base\.locked if p in sch\.locked\) == 3689, /, "3,689 kept from the Master sheet");
  assert.match(fn, /assert by_program == \{"BIDA": 1, "MS-DA": 8\}/, "the 9 left: 8 with no seat and the one deadlock");
  assert.match(fn, /assert \[u\.course for u in sch\.unplaced if not u\.reason\.startswith\(FULL_REASON\)\] == \["95-703"\]/, "the one deadlock");
  assert.match(fn, /assert not hard_conflicts\(ds, sch\)/, "no Monday–Thursday conflicts");
  assert.match(fn, /assert len\(friday_overlaps\(ds, sch\)\) == 36/, "36 Friday overlaps");
  assert.match(live, /notes\["seeded_locked"\] == 3689/, "3,689 Master rows seeded as locks, every one kept");
  assert.match(live, /3,761 \/ 3,770/, "3,770 requests");
  assert.match(data, /FIGURES_SOURCE = "F26 Set B fixture \(synthetic\)";/, "the figures say where they come from");
  assert.doesNotMatch(data, /FIGURES_SOURCE = .*Allow seats over the max/, "no removed switch named (gone 2026-11-10)");
});

// 2026-11-14: the clash overlay's blocks carry tt-block too, outside any .tt-day; an unscoped .week .tt-block rule
// outranked .placed and pulled 90-819 B to the slab's corner in stage 2
test("the scene's course-block rules reach only the Timetable's own blocks, never the clash overlay's", () => {
  const css = read("WeekScene.module.css").replace(/\/\*[\s\S]*?\*\//g, "");
  // the static layout only switches motion off, for every block alike
  const motion = css.slice(0, css.indexOf("@media (prefers-reduced-motion: reduce)"));
  const selectors = [...motion.matchAll(/([^{}]+)\{/g)].flatMap(([, list]) => list.split(/,(?![^(]*\))/)).map((sel) => sel.trim()).filter((sel) => sel.includes(".tt-block"));
  assert.ok(selectors.length >= 8, `selectors read: ${selectors}`);
  for (const sel of selectors) assert.match(sel, /\.tt-day\b[^,]*\.tt-block/, `${sel}: not scoped to a .tt-day`);
  const art = read("SceneArt.tsx");
  assert.match(art, /className=\{`tt-block [^`]*\$\{s\.placed\}`\}/, "the overlay's blocks are tt-blocks");
  assert.match(art, /<div className=\{`timetable--compact \$\{s\.overlay\}`\}>/, "the overlay takes the compact block sizes, and only the modifier");
});

// 2026-11-14: together the layers are 5 px apart, so a closing overshoot passed the week under the sheets; and the
// labels kept the old top-down order after the sheets began opening outside in
test("the stack closes with no overshoot, opens on the spring, and each label draws as its sheet lands", () => {
  const css = read("WeekScene.module.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (sel) => css.match(new RegExp(`(?:^|\\})\\s*${sel}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
  const closing = rule("\\.sheet,\\s*\\.week");
  assert.match(css, /--settle: cubic-bezier\(0\.22, 1, 0\.36, 1\);/, "--settle: an ease-out with no overshoot");
  assert.match(closing, /transition: transform 520ms var\(--settle\);/, "closing: on --settle");
  assert.doesNotMatch(closing, /--spring/, "closing never uses the spring");
  const opening = rule('\\.scene\\[data-stage="2"\\] :is\\(\\.sheet, \\.week\\)');
  assert.match(opening, /transition-timing-function: var\(--spring\);/, "opening keeps the spring");
  assert.match(opening, /transition-delay: calc\(min\(var\(--i\), 4 - var\(--i\)\) \* var\(--stagger\)\);/, "opening: outside in");
  assert.match(rule("\\.label"), /--label-in: calc\(min\(var\(--i\) \+ 1, 3 - var\(--i\)\) \* var\(--stagger\) \+ 520ms\);/, "a label's --i is its sheet's minus 1");
});

// 2026-11-14: a course block landing on the week is 0 px from it, so the spring's 10% overshoot sank it under the
// grid's paper for ~180 ms on every landing; the closing fix above covered only the layers
test("every block that comes down onto the week lands on --settle; lifting off keeps the spring", () => {
  const css = read("WeekScene.module.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (sel) => css.match(new RegExp(`(?:^|\\})\\s*${sel}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
  const frame = (name, at) => css.match(new RegExp(`@keyframes ${name} \\{[\\s\\S]*?^\\s*${at} \\{([^}]*)\\}`, "m"))?.[1] ?? "";
  const lands = { "the week's blocks": rule("\\.week :global\\(\\.tt-day\\) :global\\(\\.tt-block\\)"), ".placed": rule("\\.placed") };
  for (const [name, body] of Object.entries(lands)) {
    assert.match(body, /transition: transform 520ms var\(--settle\)/, `${name}: lands on --settle`);
    assert.doesNotMatch(body, /--spring/, `${name}: never lands on the spring`);
  }
  for (const sel of ['\\.scene\\[data-stage="2"\\] \\.week :global\\(\\.tt-day\\) :global\\(\\.tt-block\\)', '\\.scene\\[data-stage="2"\\] \\.placed'])
    assert.match(rule(sel), /transition-timing-function: var\(--spring\);/, `${sel}: lifts on the spring`);
  assert.match(frame("clash", "0%"), /animation-timing-function: var\(--settle\);/, "90-819 A lands on 90-777 A1 on --settle");
  assert.match(frame("lift", "35%, 70%"), /animation-timing-function: var\(--settle\);/, "the locked block drops back on --settle");
  assert.match(frame("lift", "0%"), /animation-timing-function: var\(--spring\);/, "and lifts on the spring");
});

// 2026-11-14: label 04 draws at 520 ms, before a single re-measure at 800 ms, so after a jump back from stage 5 it drew
// at the corner the rig had while still turned. A resize across a breakpoint rescales the rig (--k) over the same 700 ms,
// and its single measure read the old scale.
test("the labels follow the rig every frame until its turn back from stage 5, or a resize's rescale, is over", () => {
  const scene = read("WeekScene.tsx");
  const follow = scene.match(/const follow = \(\) => \{\s*cancelAnimationFrame\(frame\);\s*measure\(\);\s*const end = performance\.now\(\) \+ (\d+);\s*frame = requestAnimationFrame\(function tick\(now\) \{\s*measure\(\);\s*if \(now < end\) frame = requestAnimationFrame\(tick\);/);
  assert.ok(follow, "measure() every frame until a set time, one loop at a time");
  const turn = Number(read("WeekScene.module.css").match(/\.rig \{[^}]*transition: transform (\d+)ms/)?.[1]);
  assert.ok(Number(follow[1]) > turn, `followed for ${follow[1]} ms, the rig turns for ${turn} ms`);
  assert.match(scene, /follow\(\);\s*addEventListener\("resize", follow\);/, "stage 2 starts it and a resize restarts it");
  assert.doesNotMatch(scene, /addEventListener\("resize", measure\)/, "no single measure on resize");
  assert.match(scene, /return \(\) => \{\s*cancelAnimationFrame\(frame\);\s*removeEventListener\("resize", follow\);/, "stopped when the stage changes");
  assert.doesNotMatch(scene, /setTimeout\(measure/, "no single late re-measure");
});

test("reduced motion and 379 px and narrower: a flat layout, and the observer never starts", () => {
  const css = read("WeekScene.module.css");
  const scene = read("WeekScene.tsx");
  const query = "(prefers-reduced-motion: reduce), (max-width: 379px)";
  assert.ok(scene.includes(`STATIC_QUERY = "${query}"`), "WeekScene's query");
  const block = css.slice(css.indexOf(`@media ${query} {`));
  assert.ok(block.length > 100, "the static @media block exists, with the same query");
  for (const rule of ["transform: none", "transition: none", "animation: none", "height: auto"]) assert.ok(block.includes(rule), rule);
  assert.match(scene, /if \(mq\.matches\) return;[\s\S]*new IntersectionObserver/, "no observer under the static query");
  assert.equal(scene.match(/new IntersectionObserver/g)?.length, 1, "one motion driver");
  assert.doesNotMatch(scene, /addEventListener\("scroll"/, "no scroll listener");
});

test("springs, never fades: nothing in the scene animates opacity", () => {
  for (const f of files.filter((f) => f.endsWith(".css"))) assert.doesNotMatch(read(f), /opacity/, f);
  assert.match(read("WeekScene.module.css"), /--spring: linear\(/, "the spring is a linear() easing");
});

test("the title, the lede and the links are page text outside the decorative scene", () => {
  const scene = read("WeekScene.tsx");
  assert.match(scene, /<div className=\{s\.copy\}>\{copy\}<\/div>\s*<div className=\{s\.visual\} aria-hidden>/);
  const page = read("page.tsx");
  const copy = page.slice(page.indexOf("copy={"), page.indexOf("<SceneArt />"));
  for (const bit of ["<h1", 'href="/signin"', 'href="#in-words"']) assert.ok(copy.includes(bit), bit);
  assert.doesNotMatch(read("SceneArt.tsx"), /<h1|href=/, "the scene holds no heading or link");
  assert.match(page, /id="in-words"/, "the text equivalent of the scene");
});

test("text on paper reads at 4.5:1 or more", () => {
  const tok = (name) => root.match(new RegExp(`${name}: (#[0-9a-f]{6});`, "i"))?.[1];
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const lum = (h) => { const [r, g, b] = rgb(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(tok(a)), lum(tok(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  for (const fg of ["--ink", "--ink-2", "--ink-3", "--red", "--mini-2-ink"])
    for (const bg of ["--paper", "--paper-2", "--paper-3"]) assert.ok(ratio(fg, bg) >= 4.5, `${fg} on ${bg}: ${ratio(fg, bg).toFixed(2)}:1`);
  assert.ok(ratio("--paper", "--ink") >= 4.5, "the chip and the sign-in button");
});
