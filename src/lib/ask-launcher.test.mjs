// node --test src/lib/ask-launcher.test.mjs — the header Ask button's two modes and when it shows, and the run its
// panel's chip names (src/lib/ask-launcher.ts). Round 9: a header button and a docked panel, no floating button.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { ASK_EYEBROW, askContextLine, askLauncherMode, askLauncherVisible, askRunChip } = await import("./ask-launcher.ts");

const ok = { canEdit: true, termStatus: "open", runStatus: "draft", accessUnconfirmed: false, runId: "r1", versionId: "v1" };

test("an editor on an open term with a draft run on screen gets plans (changes and questions)", () => {
  assert.equal(askLauncherMode(ok), "plans");
  assert.equal(askLauncherMode({ ...ok, runStatus: "test" }), "plans", "a test run can still be changed");
  assert.equal(askLauncherVisible(ok), true);
});

test("questions alone for a viewer, a closed term, a final run or a page with no run on screen; the button still shows", () => {
  for (const [state, why] of [
    [{ ...ok, canEdit: false }, "read only"],
    [{ ...ok, termStatus: "final" }, "final term"],
    [{ ...ok, termStatus: "archived" }, "archived term"],
    [{ ...ok, termStatus: "final", runStatus: "final" }, "a final term with its final run on screen"],
    [{ ...ok, runStatus: "final" }, "final run"],
    [{ ...ok, runStatus: null, runId: null, versionId: null }, "no run on screen"],
    [{ ...ok, runId: null }, "no run id"],
    [{ ...ok, versionId: null }, "no version id"],
    [{ ...ok, canEdit: false, termStatus: "final", runStatus: null, runId: null, versionId: null }, "a viewer on a past year with no run on screen"],
  ]) {
    assert.equal(askLauncherMode(state), "questions", why);
    assert.equal(askLauncherVisible(state), true, why);
  }
});

test("no button before any term exists, on a deleted term, or while the access check has no answer", () => {
  for (const [state, why] of [
    [{ ...ok, termStatus: null }, "no term yet"],
    [{ ...ok, termStatus: "deleted" }, "deleted term"],
    [{ ...ok, accessUnconfirmed: true }, "access check unanswered"],
    [{ ...ok, canEdit: false, accessUnconfirmed: true }, "access check unanswered, read only"],
  ]) {
    assert.equal(askLauncherMode(state), null, why);
    assert.equal(askLauncherVisible(state), false, why);
  }
});

test("the panel names the run, the version and the term; without a run it says so, by the term's status", () => {
  const run = (runNumber, versionNumber = null) => ({ kind: "run", runNumber, versionNumber });
  assert.equal(askContextLine("Fall 2027", "open", run(6, 7)), "Run #6 · version 7 · Fall 2027");
  assert.equal(askContextLine("Fall 2025", "final", run(1, 1)), "Run #1 · version 1 · Fall 2025");
  assert.equal(askContextLine("Fall 2027", "open", run(6)), "Run #6 · Fall 2027", "the run known before its version");
  assert.equal(askContextLine("Fall 2027", "open", { kind: "loading" }), "Fall 2027 · Loading…");
  assert.equal(askContextLine("Fall 2027", "open", { kind: "unknown" }), "Fall 2027", "a run that can't be read: no claim at all");
  assert.equal(askContextLine("Fall 2026", "open", { kind: "none" }), "Fall 2026 · no run yet");
  assert.equal(askContextLine("Spring 2026", "final", { kind: "none" }), "Spring 2026 · no schedule stored");
  assert.equal(askContextLine("Spring 2026", "archived", { kind: "none" }), "Spring 2026 · no schedule stored");
});

test("round 9 (QA D3): the chip names the real run; 'no run yet' only for a term that truly has none", () => {
  const head = { id: "r1", number: 1 };
  const base = { runId: null, headRunId: null, loaded: null, known: [], loading: false };
  // the QA repro: a term with Run #1 whose run data isn't on screen (no version in the session) said "no run yet"
  assert.deepEqual(askRunChip({ ...base, headRunId: "r1", known: [null, head] }), { kind: "run", runNumber: 1, versionNumber: null });
  assert.deepEqual(askRunChip({ ...base, runId: "r1", headRunId: "r1", known: [head, head] }), { kind: "run", runNumber: 1, versionNumber: null });
  // loaded run data wins, with its version
  assert.deepEqual(askRunChip({ ...base, runId: "r2", headRunId: "r2", loaded: { runNumber: 2, versionNumber: 5 }, known: [head] }), { kind: "run", runNumber: 2, versionNumber: 5 });
  // another run on screen than the head: never the head's number
  assert.deepEqual(askRunChip({ ...base, runId: "r9", headRunId: "r1", known: [null, head], loading: true }), { kind: "loading" });
  assert.deepEqual(askRunChip({ ...base, runId: "r9", headRunId: "r1", known: [null, head] }), { kind: "unknown" });
  assert.deepEqual(askRunChip({ ...base, runId: "r9", headRunId: "r1", known: [{ id: "r9", number: 9 }, head] }), { kind: "run", runNumber: 9, versionNumber: null });
  // loading until known, then the run; nothing known and nothing loading: no claim
  assert.deepEqual(askRunChip({ ...base, runId: "r1", headRunId: "r1", loading: true }), { kind: "loading" });
  assert.deepEqual(askRunChip({ ...base, runId: "r1", headRunId: "r1" }), { kind: "unknown" });
  // truly none
  assert.deepEqual(askRunChip(base), { kind: "none" });
  assert.deepEqual(askRunChip({ ...base, loading: true }), { kind: "none" });
  for (const chip of [askRunChip({ ...base, headRunId: "r1", known: [null, head] }), askRunChip({ ...base, runId: "r1", loading: true }), askRunChip({ ...base, runId: "r1" })]) {
    assert.ok(!askContextLine("QA term", "open", chip).includes("no run yet"), JSON.stringify(chip));
  }
});

test("the eyebrow says what each mode does, in plain words", () => {
  assert.equal(ASK_EYEBROW.plans, "Describe a change in plain words, or ask about any term");
  assert.equal(ASK_EYEBROW.questions, "Ask a question about this term or an earlier one");
});

test("round 8 (A8): with one term on file the eyebrow, title, intro, examples and placeholder never mention other terms", async () => {
  const { askEyebrow, askTitle, askIntro, askExampleChips, askPlaceholder, ASK_EYEBROW_ONE_TERM } = await import("./ask-launcher.ts");
  assert.equal(askEyebrow("plans", true), ASK_EYEBROW.plans);
  assert.equal(askEyebrow("questions", true), ASK_EYEBROW.questions);
  assert.equal(askEyebrow("plans", false), "Describe a change in plain words, or ask about this term");
  assert.equal(askEyebrow("questions", false), "Ask a question about this term");
  assert.equal(ASK_EYEBROW_ONE_TERM.questions, "Ask a question about this term");
  assert.equal(askTitle("plans", true), "Ask: describe a change in plain words, or ask about any term");
  assert.equal(askTitle("questions", false), "Ask: a question about this term");
  for (const mode of ["plans", "questions"]) {
    for (const text of [askIntro(mode, false), ...askExampleChips(mode, false), askPlaceholder(mode, false)]) {
      assert.ok(!/earlier one|last fall|Fall 2025|Fall 2026|two terms|any term/.test(text), `${mode}: ${text}`);
    }
    assert.ok(askExampleChips(mode, true).some((c) => c.includes("last fall")), mode);
  }
  assert.ok(askIntro("questions", true).includes("an earlier one on file"));
  assert.equal(askLauncherMode({ ...ok, hasOtherTerms: false }), "plans", "the mode does not depend on other terms");
});

test("round 9 (QA U9): 3 or 4 example chips instead of a paragraph, an empty box with a placeholder, and one plain line", async () => {
  const { askIntro, askExampleChips, askPlaceholder, ASK_OUTRO } = await import("./ask-launcher.ts");
  for (const mode of ["plans", "questions"]) {
    for (const other of [true, false]) {
      const chips = askExampleChips(mode, other);
      assert.ok(chips.length >= 3 && chips.length <= 4, `${mode}/${other}: ${chips.length} chips`);
      assert.equal(new Set(chips).size, chips.length, "no chip twice");
      for (const c of chips) assert.ok(!c.includes(" · "), `one example per chip: ${c}`);
      // the placeholder is an instruction, never an example that looks typed in (QA: "the input is pre-filled")
      const ph = askPlaceholder(mode, other);
      assert.ok(ph.startsWith("Type ") && ph.endsWith("…"), ph);
      assert.ok(!chips.includes(ph));
      assert.ok(askIntro(mode, other).split(". ").length === 1, "one short line");
    }
  }
  assert.deepEqual(askExampleChips("plans", true), ["move every MISM student in 95-703 A to B", "fix all the time conflicts in BIDA", "who is still unplaced in BIDA?", "who was in 95-703 A last fall"]);
  assert.deepEqual(askExampleChips("questions", false), ["who is still unplaced in BIDA?", "sections 95-703", "summary", "who is in 95-703 A"]);
  assert.equal(ASK_OUTRO.questions, "Editors can make changes while the term is open.");
  assert.equal(ASK_OUTRO.plans, "Nothing changes until you press Apply.");
  // the box: chips fill the input (never send), the input starts empty, the old paragraph and wording are gone
  const { readFileSync } = await import("node:fs");
  const box = readFileSync(new URL("../components/AskBox.tsx", import.meta.url), "utf8");
  assert.match(box, /askExampleChips\(mode, hasOtherTerms\)\.map\(\(ex\) => \(/);
  assert.match(box, /onClick=\{\(\) => \{\s*setText\(ex\);\s*input\.current\?\.focus\(\);\s*\}\}/);
  assert.match(box, /const \[text, setText\] = useState\(""\);/, "the input starts empty");
  assert.ok(!/For example:/.test(box), "no paragraph of examples");
  assert.ok(!/Changes are made by an editor on an open term/.test(box));
  assert.match(box, /\{ASK_OUTRO\[mode\]\}/);
});
