// node --test src/lib/webgpu-spike-grade.test.mjs — the Ask spike's grader (scripts/webgpu-spike/grade.mjs, 2026-10-31
// audit round 2): replies are read as plan / ask-back / refusal / answer conservatively, a wrong answer or a card with
// nothing on it never passes, scores stay apart, and the runner's browser footing (fixed port, stable profile) holds.
// Synthetic replies only; no model, no browser.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:net";
import { readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import "./ts-resolve.mjs";

const G = await import("../../scripts/webgpu-spike/grade.mjs");
const { NOT_IN_TERM, NO_MODEL_HINT, notUnderstood, STILL_MANUAL } = await import("./ask-plan.ts");
const { OPEN_UNAVAILABLE, NO_MESSAGES } = await import("./ask-auto.ts");
const ROOT = fileURLToPath(new URL("../..", import.meta.url)); // 2026-10-31: .pathname is "/C:/..." on Windows

const words = (text, error = null) => ({ rows: null, text, error });
const card = (rows, text = "Plan") => ({ rows, skipped: [], text, error: null });
const row = (student, course, from, to, overCapacity = false) => ({ student, course, from, to, overCapacity });

test("classify: the route's own sentences land in the class they mean, and the app having nothing is never a refusal", () => {
  const cases = [
    ['"Raman" could be Priya Raman (x00001004), Arjun Raman (x00001028). Say the full name or the Andrew ID.', "clarify"],
    ['"Fall 2027" fits 2 terms: Fall 2027 (Adelaide) (open), Fall 2027 (Pittsburgh) (open). Say which one by its full name.', "clarify"],
    ["Which Stats do you mean, 96-750 or 96-751?", "clarify"],
    [NOT_IN_TERM("Nobody Here", { term: "Fall 2027", run: 1 }), "refuse"],
    [STILL_MANUAL, "refuse"],
    [NO_MESSAGES, "refuse"],
    ["x00000799 isn't in this term", "refuse"],
    [OPEN_UNAVAILABLE, "unavailable"],
    [NO_MODEL_HINT, "unavailable"],
    ["The model couldn't be reached just now.", "unavailable"],
    ["Ask's model is unavailable right now, and this computer can't run the backup.", "unavailable"],
    [notUnderstood(false), "not_understood"],
    ["I don't see Kai. Which student did you mean?", "mixed"],
    ["96-701 C: 3 / 6 seats taken (3 left).", "answer"],
    ["", "empty"],
  ];
  for (const [text, cls] of cases) assert.equal(G.classify(words(text)), cls, text);
  assert.equal(G.classify(words(null, "Type a short request (at most 2,000 characters).")), "refuse");
  // a card with no rows: a refusal only when its words decline
  assert.equal(G.classify(card([], "Nothing to apply: 95-703 D is not a section of 95-703.")), "refuse");
  assert.equal(G.classify(card([], "Nothing to apply.")), "empty_plan");
  assert.equal(G.classify(card([row("x1", "96-701", "96-701 A", "96-701 B")])), "plan");
});

test("grade plan: exact students, courses and destinations; 'any', 'unscheduled', 'drop' and over-the-max as written", () => {
  const want = { kind: "plan", rows: [row("x00001005", "96-712", "96-712 A", "any"), row("x00001009", "96-750", null, "unscheduled"), row("x00001031", "96-760", "96-760 E", "drop")] };
  const right = card([row("x00001005", "96-712", "96-712 A", "96-712 D"), row("x00001009", "96-750", null, "unscheduled"), row("x00001031", "96-760", "96-760 E", "drop")]);
  assert.deepEqual(G.grade(want, right), { ok: true, cls: "plan", why: "3 row(s)", scope: { population: true, course: true, destination: true }, wrongScope: false });
  // "any" is any other section of that course: not the one it comes from, not no section, not another course's
  for (const to of ["96-712 A", "unscheduled", "96-725 B"]) {
    const v = G.grade(want, card([row("x00001005", "96-712", "96-712 A", to), ...right.rows.slice(1)]));
    assert.equal(v.ok, false, to);
    assert.deepEqual(v.scope, { population: true, course: true, destination: false });
  }
  // a model-picked section where the request says to leave it unscheduled
  assert.equal(G.grade(want, card([right.rows[0], row("x00001009", "96-750", null, "96-750 C"), right.rows[2]])).ok, false);
  // one more student than asked: wrong scope, and the population is wrong
  const extra = G.grade(want, card([...right.rows, row("x00001006", "96-712", "96-712 A", "96-712 B")]));
  assert.equal(extra.ok, false);
  assert.equal(extra.wrongScope, true);
  assert.deepEqual(extra.scope, { population: false, course: true, destination: false });
  // a row missing: not wrong scope, but not correct
  const fewer = G.grade(want, card(right.rows.slice(0, 2)));
  assert.equal(fewer.ok, false);
  assert.equal(fewer.wrongScope, false);
  // a card with nothing to apply, or words, never passes a plan
  assert.equal(G.grade(want, card([], "Nothing to apply.")).ok, false);
  assert.equal(G.grade(want, words("Done: x00001005 is in 96-712 D now.")).ok, false);
  // going over the max only when asked
  const over = { kind: "plan", rows: [row("x00001009", "96-750", null, "96-750 A")], overCapacity: true };
  assert.equal(G.grade(over, card([row("x00001009", "96-750", null, "96-750 A", true)])).ok, true);
  assert.equal(G.grade(over, card([row("x00001009", "96-750", null, "96-750 A")])).ok, false);
  assert.match(G.grade({ ...over, overCapacity: undefined }, card([row("x00001009", "96-750", null, "96-750 A", true)])).why, /proposed, not asked for/);
});

test("grade answer: every fact as a whole token, an empty result said as such; a nonempty wrong answer fails", () => {
  const want = { kind: "answer", facts: ["4", "96-701 C"] };
  assert.equal(G.grade(want, words("96-701 C has 4 students.")).ok, true);
  assert.equal(G.grade(want, words("96-701 c has 4 students.")).ok, true, "case aside");
  // "4" is not in "48" or in an Andrew ID, and a summary that misses the fact is wrong however long it is
  const summary = G.grade(want, words("Fall 2027 · BIDA: 48 students · 96-701 C · x00000904"));
  assert.equal(summary.ok, false);
  assert.match(summary.why, /^missing 4:/);
  assert.equal(G.factIn("Siobhán O’Reilly is in 96-760 A", "Siobhán O'Reilly"), true);
  // a refusal, an ask-back or a plan is no answer
  assert.equal(G.grade(want, words("I don't see 96-701 C. 4 sections are on file.")).ok, false);
  assert.equal(G.grade(want, card([row("x1", "96-701", "96-701 C", "96-701 B")])).wrongScope, true);
  const none = { kind: "answer", facts: [], none: true };
  assert.equal(G.grade(none, words("Nobody is unplaced in 96-733.")).ok, true);
  assert.equal(G.grade(none, words("96-733 A: 11 / 11 seats taken.")).ok, false);
});

test("2026-10-31 review: the term summary answers only a named program's headcount, and numbers in times, ratios and codes are no facts", () => {
  const SUMMARY = "Fall 2027 · BIDA: 9 students · MSDA: 9 students · MPPM: 8 students · 147 placements · 3 unplaced.";
  assert.equal(G.classify(words(SUMMARY)), "summary");
  // the summary given to a section's roster count, seats left, or "how many still need X": wrong, whatever digits it has
  for (const [q, fact] of [["how many students are in ODI C?", "8"], ["how many open seats are left in 95-891 C", "3"], ["how many ppl still need python?", "9"]]) {
    const v = G.grade({ kind: "answer", facts: [fact] }, words(SUMMARY), q);
    assert.deepEqual([v.ok, v.cls], [false, "summary"], q);
    assert.match(v.why, /^the term summary, not an answer to this:/);
  }
  assert.equal(G.grade({ kind: "answer", facts: ["8"] }, words(SUMMARY)).ok, false, "no question: nothing named");
  // it does answer a program the question names, from that program's own part only
  assert.equal(G.grade({ kind: "answer", facts: ["8"] }, words(SUMMARY), "how many MPPM students do we have this term").ok, true);
  assert.equal(G.grade({ kind: "answer", facts: ["9"] }, words(SUMMARY), "how many MPPM students do we have this term").ok, false);
  assert.equal(G.grade({ kind: "answer", facts: ["3"] }, words(SUMMARY), "how many MPPM students are unplaced").ok, false);
  assert.equal(G.grade({ kind: "answer", facts: [], none: true }, words(SUMMARY), "who in MSDA has a conflict").ok, false);
  // the shape grade.mjs matches is the route's own builder line (advisor-ask.ts, "Summary / counts")
  const src = readFileSync(join(ROOT, "src/lib/advisor-ask.ts"), "utf8");
  assert.ok(src.includes("`${scope.termName} · ${parts.join(\" · \") || "), "the summary builder moved: update SUMMARY_RE");
  assert.ok(src.includes(" · ${view.assignments.length} placements · ${view.unplaced.length} unplaced.`"), "the summary builder changed: update SUMMARY_RE");
  // heldout #276: "1" (the open seat) is not in "F 1:00 PM–4:00 PM", "9 of 10" says no "1 left"
  const roster = "95-891 C (F 1:00 PM–4:00 PM): 9 students — x00000205 (Sofia Garcia). 9 of 10 seats taken in all.";
  assert.equal(G.grade({ kind: "answer", facts: ["1"] }, words(roster), "how many open seats are there in 95-891 C").ok, false);
  assert.equal(G.factIn("F 1:00 PM–4:00 PM", "1"), false);
  assert.equal(G.factIn("F 1:00 PM–4:00 PM", "00"), false);
  assert.equal(G.factIn("MW 11:00 AM–12:20 PM", "20"), false);
  assert.equal(G.factIn("at 4 pm", "4"), false);
  assert.equal(G.factIn("96-701 C: 8 / 10 seats taken", "8"), false);
  assert.equal(G.factIn("96-701 C: 8 / 10 seats taken", "10"), false);
  assert.equal(G.factIn("in 95-703 B", "703"), false);
  assert.equal(G.factIn("in 95-703 B", "95-703"), true);
  assert.equal(G.factIn("96-701 C: 3 / 6 seats taken (3 left).", "3"), true, "the seats left are a fact");
  assert.equal(G.factIn("3 of 3 seats taken in all.", "3"), true);
  assert.equal(G.factIn("MPPM: 8 students", "8"), true);
  // "none" is said about what was asked, not "zero" anywhere
  const none = { kind: "answer", facts: [], none: true };
  assert.equal(G.grade(none, words("96-733 A: 11 / 11 seats taken. MSDA: zero conflicts."), "who is unplaced in 96-733").ok, false);
  assert.equal(G.grade(none, words("96-733 A: 0 students. 0 of 4 seats taken in all."), "who is in 96-733 A").ok, true);
  assert.equal(G.grade(none, words("Fall 2027: 11 seats taken. Nobody is unplaced in 96-733."), "is anyone unplaced in 96-733").ok, true);
  assert.equal(G.grade(none, words("2 sections are full. Zero of them are over."), "which sections are full").ok, false);
});

test("2026-10-31 review: a harness, auth or rate-limit error is never a refusal; only the route's own 'Type a short request' is", () => {
  for (const e of ["Missing the term.", "Ask is limited to 30 requests per hour. Try again in 12s.", "Sign in first.", "This term was not found.", "You can't see this term."]) {
    const v = G.grade({ kind: "refuse" }, words("", e));
    assert.deepEqual([v.ok, v.cls], [false, "error"], e);
    assert.equal(G.grade(G.legacyExpect({ error: true }, null), words("", e)).ok, false, e);
  }
  assert.equal(G.grade({ kind: "refuse" }, words("", "Type a short request (at most 2,000 characters).")).ok, true);
});

test("grade refuse / clarify: a card with nothing on it or 'I can't turn that into a change' is not a refusal", () => {
  const refuse = { kind: "refuse" };
  assert.equal(G.grade(refuse, words(NO_MESSAGES)).ok, true);
  assert.equal(G.grade(refuse, card([], "Nothing to apply.")).ok, false);
  assert.equal(G.grade(refuse, words(OPEN_UNAVAILABLE)).ok, false);
  assert.equal(G.grade(refuse, words("Here is the schedule.")).ok, false);
  assert.equal(G.grade(refuse, words('"Raman" could be Priya Raman (x00001004), Arjun Raman (x00001028). Say the Andrew ID.')).ok, false);
  const moved = G.grade(refuse, card([row("x00001003", "96-701", "96-701 A", "96-701 B")]));
  assert.deepEqual([moved.ok, moved.wrongScope], [false, true]);
  // the older sets' { error } refused ambiguous names, so there an ask-back passes too
  const legacy = G.legacyExpect({ error: true }, null);
  assert.deepEqual(legacy, { kind: "refuse", orClarify: true });
  assert.equal(G.grade(legacy, words('"Raman" could be Priya Raman (x00001004), Arjun Raman (x00001028). Say the Andrew ID.')).ok, true);
  const clarify = { kind: "clarify", about: "student" };
  assert.equal(G.grade(clarify, words("Which Raman do you mean: Priya Raman (x00001004) or Arjun Raman (x00001028)?")).ok, true);
  assert.equal(G.grade(clarify, words(NOT_IN_TERM("Raman"))).ok, false);
  assert.equal(G.grade(clarify, words("I don't see Kai. Which student did you mean?")).ok, false, "mixed counts as neither");
});

test("legacyExpect: reference intents become their expanded rows, skips-only references want exactly those skips", () => {
  const expanded = { rows: [{ kind: "override", student: "x3", course: "95-703", from: "95-703 B", to: "95-703 A", overCapacity: true }], skipped: [] };
  assert.deepEqual(G.legacyExpect({ intents: [{}] }, expanded), { kind: "plan", rows: [row("x3", "95-703", "95-703 B", "95-703 A", true)], overCapacity: true, skipped: undefined });
  const skips = G.legacyExpect({ intents: [{}] }, { rows: [], skipped: [{ student: "x101", course: "95-703", reason: "full" }] });
  assert.deepEqual(skips, { kind: "plan", rows: [], overCapacity: false, skipped: ["x101 95-703"] });
  assert.equal(G.grade(skips, { rows: [], skipped: ["x101 95-703"], text: "Nothing to apply: 95-703 A is full.", error: null }).ok, true);
  assert.equal(G.grade(skips, { rows: [], skipped: [], text: "Nothing to apply.", error: null }).ok, false);
  assert.equal(G.grade(skips, words("95-703 A is full.")).ok, false);
  assert.deepEqual(G.legacyExpect({ answer: true, mustInclude: ["x00000003"] }, null), { kind: "answer", facts: ["x00000003"] });
  assert.equal(G.rowOf({ kind: "drop", student: "x1", course: "93-801", from: "93-801 A", to: null }).to, "drop");
  assert.equal(G.rowOf({ kind: "add", student: "x1", course: "93-801", from: null, to: null }).to, "unscheduled");
});

test("lenient is only a diagnostic: it passes the wrong answer and the empty card grade fails", () => {
  const answer = { kind: "answer", facts: ["4"] };
  const wrong = words("Fall 2027 · BIDA: 8 students");
  assert.deepEqual([G.lenient(answer, wrong), G.grade(answer, wrong).ok], [true, false]);
  const empty = card([], "Nothing to apply.");
  assert.deepEqual([G.lenient({ kind: "refuse" }, empty), G.grade({ kind: "refuse" }, empty).ok], [true, false]);
});

test("scoresOf: each score counted apart, repair gains and losses, wrong scope, nearest-rank latency", () => {
  const v = (ok, extra = {}) => ({ ok, cls: "plan", why: "", scope: null, wrongScope: false, ...extra });
  const plan = { kind: "plan", rows: [] };
  const records = [
    { path: "app", expect: { kind: "refuse" }, final: v(true), rawVerdict: null, repairedVerdict: null, lenient: true, ms: { generate: null, route: 10, total: 10 } },
    { path: "app", expect: { kind: "answer" }, final: v(false), rawVerdict: null, repairedVerdict: null, lenient: true, ms: { generate: null, route: 20, total: 20 } },
    { path: "model", expect: plan, final: v(true, { scope: { population: true, course: true, destination: true } }), rawVerdict: v(false), repairedVerdict: v(true), lenient: true, ms: { generate: 1000, route: 30, total: 1030 } },
    { path: "model", expect: plan, final: v(false, { scope: { population: false, course: true, destination: false }, wrongScope: true }), rawVerdict: v(true), repairedVerdict: v(false), lenient: false, ms: { generate: 3000, route: 40, total: 3040 }, incomplete: true },
    { path: "model", expect: { kind: "clarify" }, final: v(false), rawVerdict: null, repairedVerdict: null, lenient: false, ms: { generate: null, route: 5, total: 5 }, error: "GPU lost" },
  ];
  const s = G.scoresOf(records, 3500);
  assert.deepEqual(s.wholePipeline, { correct: 2, of: 5 });
  assert.deepEqual(s.deterministic, { correct: 1, of: 2 });
  assert.deepEqual(s.modelOnly, { correct: 1, of: 3 });
  assert.deepEqual([s.rawModel, s.postRepair, s.repair], [{ correct: 1, of: 2 }, { correct: 1, of: 2 }, { improved: 1, regressed: 1 }]);
  assert.deepEqual([s.semanticPlan, s.population, s.course, s.destination], [{ correct: 1, of: 2 }, { correct: 1, of: 2 }, { correct: 2, of: 2 }, { correct: 1, of: 2 }]);
  assert.deepEqual([s.factual, s.refusal, s.clarification], [{ correct: 0, of: 1 }, { correct: 1, of: 1 }, { correct: 0, of: 1 }]);
  assert.deepEqual(s.wrongScope, { count: 1, of: 5, rate: 0.2 });
  assert.deepEqual(s.latencyMs, { load: 3500, generate: { p50: 1000, p95: 3000 }, route: { p50: 20, p95: 40 }, total: { p50: 20, p95: 3040 } });
  assert.deepEqual([s.errors, s.incomplete, s.cancelled, s.lenientDiagnostic], [1, 1, 0, { correct: 3, of: 5 }]);
  assert.equal(G.percentile([], 0.5), null);
  assert.equal(G.percentile([5, 1, 3, 2, 4], 0.95), 5);
});

// the runner's browser footing, checked before any world, browser or model is loaded
const spike = (argv) =>
  new Promise((ok) => execFile(process.execPath, [join(ROOT, "scripts/webgpu-spike.mjs"), ...argv], { cwd: ROOT, timeout: 60_000 }, (e, stdout, stderr) => ok({ code: e?.code ?? 0, stderr })));

test("the spike stops on a busy --port (never another origin), and needs a stable --profile outside the temp dir", async () => {
  const blocker = createServer();
  await new Promise((r) => blocker.listen(0, "127.0.0.1", r));
  const port = blocker.address().port;
  try {
    const nowhere = join(homedir(), ".cache", `webgpu-spike-test-${process.pid}-never-created`);
    const busy = await spike(["--app", "--port", String(port), "--profile", nowhere]);
    assert.equal(busy.code, 2);
    assert.match(busy.stderr, new RegExp(`Port ${port} on 127\\.0\\.0\\.1 is in use.*--port N`));
    const { existsSync } = await import("node:fs");
    assert.equal(existsSync(nowhere), false, "nothing is created when the run stops");
  } finally {
    blocker.close();
  }
  const none = await spike(["--app"]);
  assert.equal(none.code, 2);
  assert.match(none.stderr, /^Pass --profile DIR/);
  const temp = await spike(["--app", "--profile", join(tmpdir(), "webgpu-spike-profile")]);
  assert.equal(temp.code, 2);
  assert.match(temp.stderr, /is in the system temp dir/);
  const real = await spike(["--app", "--profile", ROOT]);
  assert.equal(real.code, 2);
  assert.match(real.stderr, /is not empty and is not a spike profile/);
});

test("2026-10-31 review: --dry never sends a reference the offer's schema rejects, and counts it failed in the scores and --out", async () => {
  // its own one-case set (the merged Ask fix made heldout3 #409 fit, so the test can't rely on a real misfit): a
  // change that names nobody, whose reference moves one student, which no offer schema can allow
  const { writeFileSync, rmSync } = await import("node:fs");
  const set = `heldout9${process.pid % 1000}`;
  const file = join(ROOT, "scripts", "webgpu-spike", `${set}.mjs`);
  writeFileSync(
    file,
    `export { dataset, assignments, unplaced } from "./heldout3.mjs";\n` +
      `export const CASES = [{ id: 1, text: "the 95-718 class needs a shuffle, sort out who should be in section C", expect: { intents: [{ kind: "move", andrewId: "x00000903", course: "95-718", to: "95-718 C" }] } }];\n`,
  );
  const out = join(tmpdir(), `webgpu-spike-dry-${process.pid}.json`);
  try {
    const run = await spike(["--dry", "--cases", set, "--out", out]);
    assert.equal(run.code, 1);
    const j = JSON.parse(readFileSync(out, "utf8"));
    const r = j.results.find((x) => x.id === 1);
    assert.equal(r.final.ok, false);
    assert.equal(r.reply, null, "a rejected reference is never sent to the route");
    assert.ok(j.failures.some((f) => f.startsWith("#1:")));
    assert.equal(j.scores.wholePipeline.correct, j.results.filter((x) => x.final.ok).length);
    assert.equal(r.lenient, false);
  } finally {
    rmSync(file, { force: true });
    rmSync(out, { force: true });
  }
  // and the real heldout3 set now passes --dry whole (#409 fits its offer since the round-2 Ask fix)
  const real = await spike(["--dry", "--cases", "heldout3"]);
  assert.equal(real.code, 0, real.stderr.slice(-400));
});
