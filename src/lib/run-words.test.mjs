// node --test src/lib/run-words.test.mjs — round 9 wave 2 (stream C): the plain schedule words the Dashboard, Results
// and Build share (QA D13, U1, D5), with no run numbers in them.
import assert from "node:assert/strict";
import { test } from "node:test";

await import("./ts-resolve.mjs");
const { notInRunProgram, paperRunWord, requestsPlacedLine, runStampWord, runStateWord, scheduleWord, sourceVerb } = await import("./run-words.ts");

test("QA D13: 'of 1,756' gets its noun: '1,713 of 1,756 course requests placed'", () => {
  assert.equal(requestsPlacedLine(1713, 1756), "1,713 of 1,756 course requests placed");
  assert.equal(requestsPlacedLine(0, 1), "0 of 1 course request placed");
  assert.equal(requestsPlacedLine(0, 0), "0 of 0 course requests placed");
});

test("QA U1: a previous year reads Final or Draft, never a run number", () => {
  assert.equal(scheduleWord({ finalRunId: "r1" }, { status: "draft" }), "Final", "a final run, with a newer draft as the head");
  assert.equal(scheduleWord({ finalRunId: null }, { status: "final" }), "Final", "a stored Master sheet is final");
  assert.equal(scheduleWord({}, { status: "draft" }), "Draft");
  assert.equal(scheduleWord({ finalRunId: null }, null), "Draft");
});

test("QA D5: a program with 0 students, or none placed, is not in the run; unknown stays unknown", () => {
  assert.equal(notInRunProgram(0, null), true, "0 students in the dataset");
  assert.equal(notInRunProgram(12, false), true, "students, but the build placed none (no core courses)");
  assert.equal(notInRunProgram(12, true), false);
  assert.equal(notInRunProgram(null, null), false, "still loading: no label yet");
  assert.equal(notInRunProgram(0, true), true);
});

test("round 9 (review): the run's word for Details tells a test or older run from a draft", () => {
  const run = (id, status, practice = false) => ({ id, status, practice });
  assert.equal(runStateWord(run("r4", "draft"), "r4"), "Draft");
  assert.equal(runStateWord(run("r3", "draft"), "r4"), "Older run");
  assert.equal(runStateWord(run("r3", "test"), "r4"), "Test run");
  assert.equal(runStateWord(run("r3", "test"), "r3"), "Test run");
  assert.equal(runStateWord(run("r2", "final"), "r4"), "Final");
  assert.equal(runStateWord(run("r2", "final"), "r4", false), "Draft", "an older version of a final run is not final");
  assert.equal(runStateWord(run("r4", "draft", true), "r4"), "Practice");
});

test("round 9 (review): the header stamp only for a run that isn't the working draft, with no run number", () => {
  const run = (id, status) => ({ id, status });
  assert.equal(runStampWord(run("r4", "draft"), "r4"), null, "the working draft: Draft is said once, on Export");
  assert.equal(runStampWord(run("r3", "draft"), "r4"), "Older run");
  assert.equal(runStampWord(run("r3", "test"), "r4"), "Test run");
  assert.equal(runStampWord(run("r4", "final"), "r4"), "Final");
  assert.equal(runStampWord(run("r2", "final"), "r4"), "Final", "a final run behind a newer draft is still final");
  for (const w of [runStampWord(run("r3", "draft"), "r4"), runStampWord(run("r3", "test"), "r4")]) assert.doesNotMatch(w, /\d|#/);
});

test("round 9 (review): a printed calendar keeps DRAFT or FINAL, as the cheat sheet's file does", () => {
  assert.equal(paperRunWord({ status: "draft" }, true), "DRAFT");
  assert.equal(paperRunWord({ status: "test" }, true), "DRAFT");
  assert.equal(paperRunWord({ status: "final" }, true), "FINAL");
  assert.equal(paperRunWord({ status: "final" }, false), "DRAFT", "an older version of a final run");
});

test("round 9 (review): only a restore is 'copied from' its source; a rebuild is 'built on' it", () => {
  assert.equal(sourceVerb({ kind: "restore" }), "copied from");
  assert.equal(sourceVerb({ kind: "engine" }), "built on");
  assert.equal(sourceVerb({ kind: "reimport" }), "built on");
});
