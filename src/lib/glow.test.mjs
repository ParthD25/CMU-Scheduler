// node --test src/lib/glow.test.mjs — round 6.1 fix 3: the changed-cell glow starts when the cell is on screen (a fake
// IntersectionObserver and mock timers), once per mark; the toast's jump; the mark store's minute-long window.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import "./ts-resolve.mjs";

const glow = await import("./glow.ts");
const { GLOW_MS, GLOW_VISIBLE_RATIO, cellAttr, parseCell, createGlowController, jumpTarget, requestJump, consumeJump, pendingJump, watchJump, scrollToCell } = glow;
const live = await import("./live-text.ts");
const { MARK_MS, LIVE_TOAST_MS, markChanged, markGeneration, markGenOf, sectionGenOf, isChangedNow, changedNow } = live;

const NOW = Date.parse("2026-10-23T15:00:00Z");

/** A fake IntersectionObserver: `show(el, ratio)` is what the browser would report. */
function fakeViewport() {
  const cbs = new Map();
  return {
    observe: (el, onRatio) => {
      cbs.set(el, onRatio);
      return () => cbs.delete(el);
    },
    show: (el, ratio = 1) => cbs.get(el)?.(ratio),
    watching: (el) => cbs.has(el),
  };
}

/** A controller over fake elements: `on` lists the elements glowing right now, `starts` counts the glows. */
function setup({ hidden = false } = {}) {
  const vp = fakeViewport();
  const on = new Set();
  const starts = new Map();
  const gens = new Map();
  const state = { hidden };
  const c = createGlowController({
    observe: vp.observe,
    genOf: (el) => gens.get(el) ?? 0,
    apply: (el, isOn) => {
      if (isOn) starts.set(el, (starts.get(el) ?? 0) + 1);
      if (isOn) on.add(el);
      else on.delete(el);
    },
    isHidden: () => state.hidden,
  });
  return { c, vp, on, starts, gens, state };
}

describe("the glow starts when the marked element is on screen", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW }));
  afterEach(() => mock.timers.reset());

  test("a cell below the fold waits; scrolled into view 20 s later it glows for GLOW_MS, then stops", () => {
    const { c, vp, on, gens, starts } = setup();
    const el = { id: "cell" };
    gens.set(el, 1);
    c.track(el);
    vp.show(el, 0); // marked while off screen (the class calendar under the student list)
    assert.equal(on.has(el), false, "nothing glows off screen");
    mock.timers.tick(20_000);
    vp.show(el, 1); // the owner scrolls to it
    assert.equal(on.has(el), true, "it glows when it comes into view");
    mock.timers.tick(GLOW_MS - 1);
    assert.equal(on.has(el), true, "still glowing just before GLOW_MS");
    mock.timers.tick(1);
    assert.equal(on.has(el), false, "the glow ends after GLOW_MS");
    assert.equal(starts.get(el), 1);
    assert.equal(GLOW_MS, 10_000, "about 10 s, as the brief asks");
  });

  test("a cell already on screen glows at once; it does not glow twice for the same mark, and glows again for a new one", () => {
    const { c, vp, on, gens, starts } = setup();
    const el = { id: "cell" };
    gens.set(el, 1);
    c.track(el);
    vp.show(el, 1);
    assert.equal(on.has(el), true);
    mock.timers.tick(GLOW_MS);
    assert.equal(on.has(el), false);
    vp.show(el, 0);
    vp.show(el, 1); // scrolled away and back: the same mark, no second glow
    assert.equal(on.has(el), false);
    assert.equal(starts.get(el), 1);
    gens.set(el, 2); // the toast's jump re-marked it
    c.remark();
    assert.equal(on.has(el), true, "a new mark generation glows again");
    assert.equal(starts.get(el), 2);
  });

  test("a re-mark in the middle of a glow restarts it (the full GLOW_MS from the re-mark)", () => {
    const { c, vp, on, gens, starts } = setup();
    const el = { id: "cell" };
    gens.set(el, 1);
    c.track(el);
    vp.show(el, 1);
    mock.timers.tick(7_000);
    gens.set(el, 2);
    c.remark();
    assert.equal(starts.get(el), 2, "applied again, so the animation restarts");
    mock.timers.tick(GLOW_MS - 1);
    assert.equal(on.has(el), true, "the old timer no longer ends it");
    mock.timers.tick(1);
    assert.equal(on.has(el), false);
  });

  test("barely in view is not in view: the glow needs GLOW_VISIBLE_RATIO of the element", () => {
    const { c, vp, on, gens } = setup();
    const el = { id: "cell" };
    gens.set(el, 1);
    c.track(el);
    vp.show(el, GLOW_VISIBLE_RATIO / 2);
    assert.equal(on.has(el), false);
    vp.show(el, GLOW_VISIBLE_RATIO);
    assert.equal(on.has(el), true);
  });

  test("a hidden tab waits: the glow starts when the tab is shown again, so it is not spent while nobody looks", () => {
    const { c, vp, on, gens, state } = setup({ hidden: true });
    const el = { id: "cell" };
    gens.set(el, 1);
    c.track(el);
    vp.show(el, 1);
    assert.equal(on.has(el), false, "in view, but the tab is hidden");
    mock.timers.tick(30_000);
    state.hidden = false;
    c.shown();
    assert.equal(on.has(el), true);
    mock.timers.tick(GLOW_MS);
    assert.equal(on.has(el), false);
  });

  test("an unmarked element never glows; losing the mark lets a glow in progress finish its GLOW_MS, then drops it", () => {
    const { c, vp, on, gens, starts } = setup();
    const el = { id: "cell" };
    c.track(el);
    vp.show(el, 1);
    assert.equal(on.has(el), false, "genOf = 0: not marked");
    gens.set(el, 3);
    c.remark();
    assert.equal(on.has(el), true);
    mock.timers.tick(4_000);
    c.untrack(el); // the mark ran out at the end of its minute, 4 s into the glow
    assert.equal(vp.watching(el), false, "the observer lets go of it");
    assert.equal(on.has(el), true, "the glow is not cut short");
    assert.equal(c.glowing(el), true);
    mock.timers.tick(GLOW_MS - 4_000 - 1);
    assert.equal(on.has(el), true);
    mock.timers.tick(1);
    assert.equal(on.has(el), false, "it ends on its own time");
    assert.equal(c.glowing(el), false);
    assert.equal(c.tracking(el), false, "and is dropped then");
    // marked again while a glow was finishing: watched again, and a new generation glows again
    c.track(el);
    gens.set(el, 4);
    vp.show(el, 1);
    assert.equal(on.has(el), true);
    c.untrack(el);
    c.track(el);
    assert.equal(vp.watching(el), true, "re-marked mid-finish: observed again");
    gens.set(el, 5);
    vp.show(el, 1);
    assert.equal(starts.get(el), 3);
    // not glowing when the mark goes: dropped at once
    const quiet = { id: "quiet" };
    c.track(quiet);
    c.untrack(quiet);
    assert.equal(c.tracking(quiet), false);
  });
});

describe("the mark store (live-text): a minute-long mark with a generation per change", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW }));
  afterEach(() => mock.timers.reset());

  test("a mark lasts MARK_MS (60 s), not the 4 s of round 6, and each markChanged is a new generation", () => {
    assert.equal(MARK_MS, 60_000);
    const g0 = markGeneration();
    markChanged([{ student: "x00000009", course: "95-703", from: "95-703 B", to: "95-703 C" }], NOW);
    assert.equal(markGeneration(), g0 + 1);
    assert.equal(markGenOf("x00000009", "95-703"), g0 + 1);
    assert.equal(markGenOf("x00000009"), g0 + 1, "the row (no course) takes the student's newest mark");
    assert.equal(sectionGenOf("95-703 B"), g0 + 1);
    assert.equal(sectionGenOf("95-703 C"), g0 + 1);
    assert.equal(sectionGenOf("95-703 A"), 0);
    assert.equal(markGenOf("x00000009", "95-891"), 0);
    assert.equal(markGenOf("x00000009", "95-703", NOW + MARK_MS - 1), g0 + 1, "still marked at 59.999 s");
    assert.equal(markGenOf("x00000009", "95-703", NOW + MARK_MS), 0, "gone at 60 s");
    assert.equal(isChangedNow("x00000009", "95-703"), true);
    mock.timers.tick(MARK_MS + 100);
    assert.equal(changedNow().has("x00000009\u000095-703"), false, "the snapshot drops it after the minute");
    markChanged([{ student: "x00000009", course: "95-703" }], Date.now());
    assert.equal(markGenOf("x00000009", "95-703"), g0 + 2, "a re-mark (the toast's jump) is a newer generation");
  });

  test("which mark an element shows: its own cell, section or row attribute, else the row it contains, else its first cell", () => {
    const { genOfElement, ROW_ATTR, CELL_ATTR, SECTION_ATTR } = glow;
    markChanged([{ student: "x00000011", course: "95-703", from: "95-703 B", to: "95-703 C" }], NOW);
    const g = markGeneration();
    const fake = (attrs, children = []) => ({
      getAttribute: (n) => attrs[n] ?? null,
      querySelector: (sel) => children.find((c) => c.getAttribute(sel.slice(1, -1)) !== null) ?? null,
    });
    assert.equal(genOfElement(fake({ [CELL_ATTR]: "x00000011|95-703" })), g, "a sheet cell or a week block");
    assert.equal(genOfElement(fake({ [CELL_ATTR]: "x00000011|95-891" })), 0, "another course of the same student");
    assert.equal(genOfElement(fake({ [SECTION_ATTR]: "95-703 B" })), g, "a class calendar event");
    assert.equal(genOfElement(fake({ [SECTION_ATTR]: "95-703 A" })), 0);
    // the advisor sheet's row: the Andrew ID cell carries data-changed-row, the course cells name every course
    const sheetRow = fake({}, [fake({ [CELL_ATTR]: "x00000011|90-707" }), fake({ [ROW_ATTR]: "x00000011" }), fake({ [CELL_ATTR]: "x00000011|95-703" })]);
    assert.equal(genOfElement(sheetRow), g, "the row takes the student's newest mark, not its first course cell");
    // Adjust students' course row: only its course cell
    assert.equal(genOfElement(fake({}, [fake({ [CELL_ATTR]: "x00000011|95-703" })])), g);
    assert.equal(genOfElement(fake({}, [fake({ [CELL_ATTR]: "x00000011|90-707" })])), 0);
    assert.equal(genOfElement(fake({}, [])), 0, "nothing to go by: never glows");
  });

  test("the live toast stays LIVE_TOAST_MS (long enough to click)", () => {
    assert.equal(LIVE_TOAST_MS, 12_000);
  });
});

describe("the toast's jump", () => {
  test("where a change is shown: the student's week on the Class calendar; an unplacing on Adjust students; an advisor's term sheet", () => {
    const e = { student: "x00000003", course: "95-703", from: "95-703 B", to: "95-703 C" };
    assert.deepEqual(jumpTarget(e, "staff"), { path: "/grid#x00000003/95-703", cell: "x00000003|95-703" });
    assert.deepEqual(jumpTarget({ ...e, to: null }, "staff"), { path: "/review#x00000003", cell: "x00000003|95-703" });
    assert.deepEqual(jumpTarget({ ...e, course: "90-707", toCourse: "95-891", to: "95-891 A" }, "staff"), { path: "/grid#x00000003/95-891", cell: "x00000003|95-891" }, "a switch lands on the course the student is in now");
    assert.deepEqual(jumpTarget(e, { advisorTermId: "T1 x" }), { path: "/advisor/T1%20x#x00000003/95-703", cell: "x00000003|95-703" });
    assert.equal(cellAttr("x00000003", "95-703"), "x00000003|95-703");
    assert.deepEqual(parseCell("x00000003|95-703"), { student: "x00000003", course: "95-703" });
    assert.equal(parseCell("nonsense"), null);
    assert.equal(parseCell(null), null);
  });

  test("a jump that arrives before the page mounts is still there for it; each page acts on it once", () => {
    requestJump("x00000003|95-703");
    const seen = [];
    const stops = [];
    const stop = watchJump((j) => {
      seen.push(j);
      consumeJump(j.seq);
      const s = mock.fn();
      stops.push(s);
      return s;
    });
    assert.equal(seen.length, 1, "the pending jump runs at mount");
    assert.equal(seen[0].student, "x00000003");
    assert.equal(seen[0].course, "95-703");
    assert.equal(pendingJump(), null, "consumed");
    requestJump("x00000004|95-891");
    assert.equal(seen.length, 2, "a later jump runs too");
    assert.equal(stops[0].mock.callCount(), 1, "the previous scroll poll is stopped first");
    stop();
    assert.equal(stops[1].mock.callCount(), 1);
    requestJump("x00000005|95-891");
    assert.equal(seen.length, 2, "nothing after the stop");
    consumeJump(pendingJump().seq);
    requestJump("garbage");
    assert.equal(pendingJump(), null, "not a cell: ignored");
  });

  test("a jump is for one page: the page being left never consumes it; the target page gets it, now or when it mounts", () => {
    const seen = { grid: [], review: [], any: [] };
    const stops = [
      watchJump((j) => void seen.review.push(j.cell), "/review"),
      watchJump((j) => void seen.any.push(j.cell)),
    ];
    requestJump("x00000003|95-703", "/grid"); // the Review page's toast: the change is shown on the Class calendar
    assert.deepEqual(seen.review, [], "Review shows the same cell but must not scroll to it and consume the jump");
    assert.deepEqual(seen.any, ["x00000003|95-703"], "a watcher with no page sees every jump");
    stops.push(watchJump((j) => void seen.grid.push(j.cell), "/grid")); // the grid page mounts after the navigation
    assert.deepEqual(seen.grid, ["x00000003|95-703"], "still pending for the page it is for");
    requestJump("x00000004|95-891", "/review");
    assert.deepEqual(seen.review, ["x00000004|95-891"]);
    assert.deepEqual(seen.grid, ["x00000003|95-703"]);
    requestJump("x00000005|95-891"); // no page: any watcher
    assert.deepEqual(seen.grid.at(-1), "x00000005|95-891");
    assert.deepEqual(seen.review.at(-1), "x00000005|95-891");
    stops.forEach((s) => s());
    consumeJump(pendingJump().seq);
  });

  test("a jump older than the mark it goes with is stale: a page mounting later ignores it", () => {
    mock.timers.enable({ apis: ["Date"], now: NOW });
    try {
      requestJump("x00000006|95-703", "/grid");
      mock.timers.tick(MARK_MS + 1);
      const seen = [];
      const stop = watchJump((j) => void seen.push(j.cell), "/grid");
      assert.deepEqual(seen, [], "a minute-old jump is not acted on at mount");
      requestJump("x00000007|95-703", "/grid");
      assert.deepEqual(seen, ["x00000007|95-703"], "a fresh one is");
      stop();
      consumeJump(pendingJump().seq);
    } finally {
      mock.timers.reset();
    }
  });

  test("scrollToCell keeps looking while the page renders, then scrolls the cell to the middle; it gives up after `tries`", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      let el = null;
      const calls = [];
      const find = (sel) => {
        calls.push(sel);
        return el;
      };
      const done = mock.fn();
      scrollToCell("x00000003|95-703", { find, done, tries: 5 });
      assert.equal(calls[0], '[data-changed-cell="x00000003|95-703"]');
      assert.equal(calls.length, 1, "one try at once");
      mock.timers.tick(100);
      mock.timers.tick(100);
      assert.equal(calls.length, 3, "then every 100 ms");
      el = { scrollIntoView: mock.fn() };
      mock.timers.tick(100);
      assert.equal(el.scrollIntoView.mock.callCount(), 1);
      assert.deepEqual(el.scrollIntoView.mock.calls[0].arguments[0], { block: "center", behavior: "smooth" });
      assert.deepEqual(done.mock.calls[0].arguments, [true]);
      for (let i = 0; i < 10; i++) mock.timers.tick(100);
      assert.equal(calls.length, 4, "no more looking once found");
      const gaveUp = mock.fn();
      scrollToCell("x|y", { find: () => null, done: gaveUp, tries: 3 });
      for (let i = 0; i < 10; i++) mock.timers.tick(100);
      assert.equal(gaveUp.mock.callCount(), 1);
      assert.deepEqual(gaveUp.mock.calls[0].arguments, [false]);
      const stopped = mock.fn();
      const stop = scrollToCell("x|y", { find: () => null, done: stopped, tries: 3 });
      stop();
      for (let i = 0; i < 10; i++) mock.timers.tick(100);
      assert.equal(stopped.mock.callCount(), 0, "stopped: no answer");
    } finally {
      mock.timers.reset();
    }
  });
});

describe("the pages render what the watcher and the jump need", () => {
  const src = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
  test("the glow rules: a 10 s live-glow animation, a steady tint under reduced motion that beats the cell's own color", () => {
    const css = src("../app/globals.css");
    assert.match(css, /@keyframes live-glow/);
    assert.match(css, /\.live-glow \{\s*animation: live-glow 10s/);
    assert.match(css, /@keyframes live-glow \{\s*from,\s*70% \{/, "the full tint holds for 7 s, then fades to the cell's own color");
    assert.match(css, /prefers-reduced-motion: reduce\)[^}]*\{[^}]*\.live-glow \{[^}]*animation: none;[^}]*background-color: var\(--warning-tint\) !important/);
    assert.doesNotMatch(css, /animation: live-changed 4s/, "the 4 s class animation is gone");
  });
  test("the class calendar, the week blocks, the Review rows and the advisor sheet carry the cell or section attribute", () => {
    assert.match(src("../app/(app)/grid/CourseCalendar.tsx"), /data-changed-section=\{`\$\{s\.course\} \$\{s\.section\}`\}/);
    const tt = src("../components/Timetable.tsx");
    assert.match(tt, /data-changed-section=\{b\.label\}/);
    assert.match(tt, /data-changed-cell=\{b\.cell\}/);
    const grid = src("../app/(app)/grid/page.tsx");
    assert.match(grid, /cell: view === "student" \? cellAttr\(student, s\.course\) : undefined/);
    assert.match(grid, /watchJump\(/);
    const review = src("../app/(app)/review/page.tsx");
    assert.match(review, /data-changed-cell=\{cellAttr\(student\.andrewId, r\.course\)\}/);
    assert.match(review, /watchJump\(/);
    assert.match(review, /changed: !!aid && isChanged\(aid, s\.course\),\s*cell: aid && variant !== "ghost" \? cellAttr\(aid, s\.course\) : undefined/, "the Review week preview's blocks glow too");
    const adv = src("../app/advisor/[termId]/page.tsx");
    assert.match(adv, /data-changed-cell=\{cellAttr\(r\.andrewId, course\)\}/);
    assert.match(adv, /rowClassName=\{\(r\) => \(isChanged\(student\.andrewId, r\.course\) \? "live-changed" : undefined\)\}/, "the advisor's student week glows too");
    assert.match(adv, /watchJump\(/);
  });
  test("every live toast is clickable and jumps to the change; the shells' Toasts mounts the watcher", () => {
    // the staff Ask's "someone else landed first" toast moved from the Review page into the Ask drawer's hook
    for (const rel of ["../components/AppProvider.tsx", "../components/useAskApplied.ts", "../app/advisor/[termId]/page.tsx"]) {
      const s = src(rel);
      assert.match(s, /jumpToChange\(/, rel);
      assert.match(s, /LIVE_TOAST_MS/, rel);
      assert.doesNotMatch(s, /showToast\(\{ tone: "info", \.\.\.(t|toast) \}, 8_000\)/, `${rel}: a live toast without a jump`);
    }
    const toasts = src("../components/Toasts.tsx");
    assert.match(toasts, /useGlowWatcher\(\)/);
    assert.match(toasts, /className="toast-go"/);
  });
});
