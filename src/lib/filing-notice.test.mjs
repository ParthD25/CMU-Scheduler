// node --test src/lib/filing-notice.test.mjs — 2026-11-05 (Set B QA): which filing gaps a page shows. Results shows
// its run's, Build shows its term's (it showed every gap of the workspace, other terms' included, for ever), Files all.
// Then (finding 4): the notice follows the server's own state: an output still pending is "filing" until its
// deadline, a gap after it; File-now re-files exactly the missing outputs of each run; Dismiss on the Files page.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { failuresToShow, filingState, FILING_UNFINISHED_REASON, gapLabel, gapsByTerm, inProgressWords, refileTargets, termDismissedWords } = await import("./filing-notice.ts");

const gaps = [
  { id: "a", runId: "r1", termId: "t1", filename: "schedule.xlsx" },
  { id: "b", runId: "r2", termId: "t1", filename: "cheat_sheet.xlsx" },
  { id: "c", runId: "", termId: "t1", filename: "master_sheet.xlsx" },
  { id: "d", runId: "r9", termId: "t9", filename: "schedule.xlsx" },
  { id: "e", runId: "", termId: "", filename: "notes.xlsx" },
];
const ids = (list) => list.map((g) => g.id);

test("one run's gaps on Results, one term's on Build (uploads included, other terms' not), every gap on Files", () => {
  assert.deepEqual(ids(failuresToShow(gaps, { runId: "r1" })), ["a"]);
  assert.deepEqual(ids(failuresToShow(gaps, { runId: "r1", termId: "t9" })), ["a"], "a run named wins over a term named");
  assert.deepEqual(ids(failuresToShow(gaps, { termId: "t1" })), ["a", "b", "c"]);
  assert.deepEqual(ids(failuresToShow(gaps, { termId: "t2" })), []);
  assert.deepEqual(ids(failuresToShow(gaps, {})), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(ids(failuresToShow(gaps, { runId: "", termId: "" })), ["a", "b", "c", "d", "e"], "empty scopes are no scope");
});

const failure = (id, extra = {}) => ({ id, kind: "schedule.xlsx", program: "All programs", filename: `${id}.xlsx`, source: "run", termId: "t1", runId: "r1", reason: "the engine export failed", createdAt: "2026-11-05T10:00:00.000Z", ...extra });
const pend = (id, extra = {}) => ({ id, kind: "cheat_sheet.xlsx", program: "BIDA", termId: "t1", runId: "r1", final: false, createdAt: "2026-11-05T10:05:00.000Z", deadlineAt: "2026-11-05T10:15:00.000Z", overdue: false, ...extra });

test("filingState: pending outputs are 'in progress' until the server says overdue, then gaps with the unfinished reason; newest first; in scope", () => {
  const s = filingState([failure("f1"), failure("f2", { runId: "r2", createdAt: "2026-11-05T11:00:00.000Z" })], [pend("p1"), pend("p2", { overdue: true, createdAt: "2026-11-05T10:30:00.000Z" }), pend("p3", { termId: "t9", runId: "r9", overdue: true })], { runId: "r1" });
  assert.deepEqual(s.inProgress.map((p) => p.id), ["p1"]);
  assert.deepEqual(
    s.gaps.map((g) => [g.id, g.pending, g.reason]),
    [
      ["p2", true, FILING_UNFINISHED_REASON],
      ["f1", false, "the engine export failed"],
    ],
    "r1's only, newest first; p3 is another run's",
  );
  assert.equal(s.gaps[0].source, "run");
  assert.equal(s.gaps[0].filename, "");
  assert.equal(s.gaps[1].unlogged, false);
  assert.equal(filingState([failure("f1", { unlogged: true })], [], {}).gaps[0].unlogged, true, "a gap recorded at the day's limit says so");
  assert.deepEqual(filingState([], [], {}), { gaps: [], inProgress: [] });
  assert.equal(filingState([], [pend("p1")], { termId: "t1" }).inProgress.length, 1, "Build follows its term's filing");
  assert.equal(filingState([], [pend("p1")], { termId: "t2" }).inProgress.length, 0);
});

test("gapLabel: the filed name, else the file with its program when that tells two apart; refileTargets: one entry per run with exactly its missing outputs", () => {
  assert.equal(gapLabel({ kind: "schedule.xlsx", program: "All programs", filename: "Fall-2027-schedule.xlsx" }), "Fall-2027-schedule.xlsx");
  assert.equal(gapLabel({ kind: "schedule.xlsx", program: "All programs", filename: "" }), "schedule.xlsx");
  assert.equal(gapLabel({ kind: "cheat_sheet.xlsx", program: "BIDA", filename: "" }), "cheat_sheet.xlsx · BIDA");
  assert.equal(gapLabel({ kind: "advisor_BIDA.xlsx", program: "BIDA", filename: "" }), "advisor_BIDA.xlsx", "an advisor workbook already names its program");
  assert.equal(gapLabel({ kind: "", program: "", filename: "" }), "file");
  const s = filingState(
    [failure("f1"), failure("f1b", { filename: "again.xlsx" }), failure("u1", { source: "upload", runId: "", kind: "master_sheet" }), failure("x1", { source: "export", kind: "section_roster-95-703-A" })],
    [pend("p1", { overdue: true }), pend("p2", { overdue: true, runId: "r2", kind: "schedule.xlsx", program: "All programs" }), pend("p3")],
    {},
  );
  assert.deepEqual(refileTargets(s.gaps), [
    { termId: "t1", runId: "r1", only: [{ kind: "cheat_sheet.xlsx", program: "BIDA" }, { kind: "schedule.xlsx", program: "All programs" }] },
    { termId: "t1", runId: "r2", only: [{ kind: "schedule.xlsx", program: "All programs" }] },
  ]);
  assert.equal(inProgressWords(1), "1 file still to file. This page follows the filing as each one lands.");
  assert.match(inProgressWords(7), /^7 files still to file\./);
});

test("the Build page names its term, Results its run, Files asks for the detailed list; the notice reads the server's state and polls only while a filing is in progress", () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  assert.match(read("../app/(app)/run/page.tsx"), /<ArchiveFilingNotice termId=\{term\.id\} \/>/);
  assert.match(read("../app/(app)/results/page.tsx"), /<ArchiveFilingNotice runId=\{run\.id\} \/>/);
  assert.match(read("../app/(app)/files/page.tsx"), /<ArchiveFilingNotice detailed \/>/);
  const notice = read("../components/ArchiveFilingNotice.tsx");
  assert.match(notice, /const next = filingState\(r\.failures \?\? \[\], r\.pending \?\? \[\], \{ runId, termId \}\);/);
  assert.match(notice, /watching = next\.inProgress\.length > 0;[\s\S]*?if \(watching && pollMs > 0\) timer = window\.setTimeout\(\(\) => void load\(\), pollMs\);/, "the server says what is still being filed; no 30 s timer");
  // PR #131 review (Codex): a failed status request does not end the watch while outputs may still be filing
  assert.match(notice, /\(\) => \{\s*if \(!live\) return;\s*setState\(\(cur\) => cur \?\? \{ gaps: \[\], inProgress: \[\] \}\);[\s\S]*?if \(watching && pollMs > 0\) timer = window\.setTimeout\(\(\) => void load\(\), pollMs\);/);
  assert.doesNotMatch(notice, /setInterval|30_000/);
  assert.match(notice, /refileRunOutputs\(\{ term, runId: t\.runId, only: t\.only \}\)/, "File-now re-files exactly the missing outputs");
  assert.match(notice, /api\.dismissFilingFailure\(g\.id\)/);
  assert.match(notice, /File this run's outputs now/);
  assert.match(notice, /<IfCanEdit>/, "File-now and Dismiss are edit controls");
});

test("2026-11-14: gapsByTerm keeps the newest-first order and groups each term's gaps; termDismissedWords counts them and says when more are on record", () => {
  const g = (id, termId) => ({ id, termId });
  assert.deepEqual(gapsByTerm([g("a", "t2"), g("b", "t1"), g("c", "t2"), g("d", ""), g("e", "t1")]), [
    { termId: "t2", gaps: [g("a", "t2"), g("c", "t2")] },
    { termId: "t1", gaps: [g("b", "t1"), g("e", "t1")] },
    { termId: "", gaps: [g("d", "")] },
  ]);
  assert.deepEqual(gapsByTerm([]), []);
  assert.equal(termDismissedWords("Erin live QA", { gaps: 28, pending: 1, more: false }), "Dismissed 29 filing gaps for Erin live QA.");
  assert.equal(termDismissedWords("Fall 2027", { gaps: 1, pending: 0, more: true }), "Dismissed 1 filing gap for Fall 2027. More of them are on record: dismiss again for the rest.");
});
