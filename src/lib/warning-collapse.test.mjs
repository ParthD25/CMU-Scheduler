import assert from "node:assert/strict";
import { test } from "node:test";
import { collapsedWarningLine, collapseWarnings } from "./warning-collapse.ts";

test("collapseWarnings groups exemption-not-core lines and keeps the true count", () => {
  const msgs = Array.from({ length: 38 }, (_, i) => `exemption s${String(i).padStart(7, "0")}: course is not a core requirement of MEIM`);
  msgs.push("unknown section 93-861 A (student placement; not invented)");
  const groups = collapseWarnings(msgs);
  const exempt = groups.find((g) => /not a core requirement of MEIM/.test(g.label));
  assert.ok(exempt);
  assert.equal(exempt.count, 38);
  assert.equal(exempt.items.length, 38);
  assert.match(collapsedWarningLine(exempt), /^38× exemption …:/);
  assert.equal(
    groups.reduce((n, g) => n + g.count, 0),
    39,
    "true count is not capped at 100",
  );
});

test("round 9: the no-sections warnings collapse into one summary line; students counted once", async () => {
  const { noSectionSummary } = await import("./warning-collapse.ts");
  assert.equal(noSectionSummary([]), null);
  assert.equal(noSectionSummary([{ course: "93-861", students: ["x00000001", "x00000002", "x00000003", "x00000004"] }]), "93-861: no sections this term (4 students)");
  assert.equal(noSectionSummary([{ course: "93-861", students: ["x00000001"] }]), "93-861: no sections this term (1 student)");
  const groups = [
    { course: "93-861", students: ["x00000001", "x00000002"] },
    { course: "94-700", students: ["x00000002", "x00000003"] },
    { course: "95-891", students: ["x00000004"] },
  ];
  assert.equal(noSectionSummary(groups), "3 courses have no sections this term (4 students)", "x00000002 needs two of them: one student");
});

test("round 9: Review shows one warning with the courses in a details list, not one Notice per course", async () => {
  const { readFileSync } = await import("node:fs");
  const review = readFileSync(new URL("../app/(app)/review/page.tsx", import.meta.url), "utf8");
  assert.match(review, /const noSections = noSectionGroups\(version\.unplaced\);/);
  assert.match(review, /\{noSections\.length > 0 && \(\s*<Notice tone="warn" title=\{noSectionSummary\(noSections\)\}>/);
  assert.match(review, /<details className="no-section-details" open=\{noSections\.length === 1\}>/);
  assert.match(review, /\{noSections\.map\(\(g\) => \(\s*<li key=\{g\.course\}/, "each course is a row of the list");
  assert.ok(!/noSectionGroups\(version\.unplaced\)\.map\(/.test(review), "no Notice per course any more");
  assert.equal(review.match(/: no sections this term`/g), null, "the per-course title is gone");
  // each course keeps its advice and its drop button
  assert.match(review, /\{noSectionAdvice\(g\.course, g\.students\.length\)\}/);
  assert.match(review, /Drop this requirement for all \{g\.students\.length\}/);
});
