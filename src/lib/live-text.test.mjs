// node --test src/lib/live-text.test.mjs — round 5 §4: the "who changed what" toast after a live update.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import "./ts-resolve.mjs";

const { changeSentence, liveToast, agoText, markChanged, changedNow, changedSections, isChangedNow } = await import("./live-text.ts");

const now = Date.parse("2026-10-22T15:00:00Z");
const e = (extra) => ({ actor: "Jane Advisor (BIDA)", at: new Date(now - 5_000).toISOString(), student: "x00000003", course: "95-703", from: "95-703 B", to: "95-703 C", ...extra });

test("the sentence: who, a move, a placement, an alternative course, and when", () => {
  assert.equal(changeSentence(e(), now), "Jane Advisor (BIDA) moved x00000003 95-703 B → C · just now");
  assert.equal(changeSentence(e({ from: null, course: "95-891", to: "95-891 A" }), now), "Jane Advisor (BIDA) placed x00000003 95-891 in A · just now");
  assert.equal(changeSentence(e({ course: "90-707", from: "90-707 A", to: "90-711 B" }), now), "Jane Advisor (BIDA) moved x00000003 90-707 A → 90-711 B · just now");
  assert.equal(agoText(new Date(now - 5 * 60_000).toISOString(), now), "5 min ago");
});

test("the toast: the newest change as the title, the rest and the uncounted others as the text", () => {
  const t = liveToast([e(), e({ actor: "Erin", student: "x00000002", from: "95-703 A", to: "95-703 B" })], 3, now);
  assert.equal(t.title, "Jane Advisor (BIDA) moved x00000003 95-703 B → C · just now");
  assert.equal(t.text, "Erin moved x00000002 95-703 A → B · just now · and 3 other changes");
  assert.deepEqual(liveToast([], 2, now), { title: "2 changes by others", text: "The page shows the latest." });
  assert.equal(liveToast([], 0, now), null);
});

// ---------- round 6 §12.4: the class calendar glows where a live (advisor) edit landed ----------
// (round 6.1: the mark lasts MARK_MS and the glow itself starts when the cell is on screen: src/lib/glow.test.mjs)
// The schedule on screen: [student, course, section key, locked].
const onScreen = [
  ["x00000001", "95-703", "95-703 A", false],
  ["x00000002", "95-703", "95-703 A", false],
  ["x00000003", "95-703", "95-703 C", false], // after the advisor's move B → C
  ["x00000003", "95-891", "95-891 A", false],
  ["x00000004", "95-703", "95-703 B", false],
];

test("calendar glow: the section the changed student is in now AND the sections the change moved them out of and into", () => {
  markChanged([e()], Date.now()); // Jane Advisor moved x00000003 95-703 B → C
  const glow = changedSections(changedNow(), onScreen);
  assert.deepEqual([...glow].sort(), ["95-703 B", "95-703 C"], "B lost a seat, C gained it; 95-891 A (same student, untouched course) doesn't glow");
  assert.equal(isChangedNow("x00000003", "95-703"), true, "the student's row and cell still glow too");
  assert.equal(isChangedNow("x00000003", "95-891"), false);
});

test("calendar glow: the version on screen may still be the old one; the moved-from and moved-to sections glow anyway", () => {
  markChanged([e({ student: "x00000004", from: "95-703 B", to: "95-703 A" })], Date.now());
  const before = [["x00000004", "95-703", "95-703 B", false]]; // the page hasn't loaded the new version yet
  const glow = changedSections(changedNow(), before);
  assert.ok(glow.has("95-703 B") && glow.has("95-703 A"));
});

test("calendar glow: an Ask or own-write mark with no section keys still lights the student's current section; nothing marked, nothing glows", () => {
  const set = new Set(["x00000002\u000095-703"]); // what markChanged stores for {student, course} only
  assert.deepEqual([...changedSections(set, onScreen)], ["95-703 A"]);
  assert.deepEqual([...changedSections(new Set(), onScreen)], []);
  // a switch to an alternative course: the new course's section glows through toCourse
  markChanged([{ student: "x00000001", course: "90-707", toCourse: "95-891" }], Date.now());
  assert.equal(isChangedNow("x00000001", "95-891"), true);
});

test("the calendar uses this selector (CourseCalendar's `changed` comes from it on the Schedule grid page)", async () => {
  const { readFileSync } = await import("node:fs");
  const grid = readFileSync(new URL("../app/(app)/grid/page.tsx", import.meta.url), "utf8");
  assert.match(grid, /const changedKeys = changedSectionsOf\(version\.assignments\)/);
  assert.match(grid, /<CourseCalendar [^>]*changed=\{changedKeys\}/);
  const cal = readFileSync(new URL("../app/(app)/grid/CourseCalendar.tsx", import.meta.url), "utf8");
  assert.match(cal, /changed\?\.has\(`\$\{s\.course\} \$\{s\.section\}`\) \? `\$\{styles\.classEvent\} live-changed`/);
});

// ---------- round 6.1: the minute-long mark's expiry timer must not hold a Node process (the test runner) open ----------
test("markChanged's expiry timer is unref'd: a process that marked a cell exits at once, not after the minute", () => {
  const t0 = Date.now();
  const r = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", 'import "./ts-resolve.mjs"; const { markChanged } = await import("./live-text.ts"); markChanged([{ student: "x00000001", course: "95-703" }]);'],
    { cwd: fileURLToPath(new URL("./", import.meta.url)), encoding: "utf8", timeout: 15_000 },
  );
  assert.equal(r.status, 0, `the child did not exit cleanly (signal ${r.signal}): ${r.stderr}`);
  assert.ok(Date.now() - t0 < 15_000, "the child waited for the mark to run out");
});
