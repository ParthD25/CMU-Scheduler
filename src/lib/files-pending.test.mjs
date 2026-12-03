// node --test src/lib/files-pending.test.mjs — 2026-11-05 (Set B QA, the first pass's findings 4 and 5): every run
// output is filed or has a gap on record, through the REAL routes on the in-memory Firestore. A run created (or marked
// final) records one "filing pending" doc per expected output; the filing of each clears its own in the same
// transaction; a gap report replaces its; what is still pending past the deadline is listed as overdue (a gap with
// "File this run's outputs now"); Dismiss removes a gap or an overdue record with a chain entry, guarded like the
// other Files writes; and at the day's activity limit the gap is still written down (the gap doc alone, marked
// unlogged) instead of the file going missing without a word. Synthetic fixture only.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { chain } = await import("./chain-test.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { FILING_DEADLINE_MS, pendingDeadlineMs, pendingId, STILL_FILING, TERM_GAPS_DETAILS_MAX } = await import("./archive.ts");
const { canonicalJson } = await import("./hash.ts");
const { expectedRunOutputs, RUN_EXPORTS } = await import("./archive-naming.ts");
const { FILING_UNFINISHED_REASON } = await import("./filing-notice.ts");
const { chainDay, FLOOD_MESSAGE } = await import("./audit-chain.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  files: await route("files"),
  gap: await route("files/failures/[id]"),
  gaps: await route("files/failures"),
  runs: await route("terms/[termId]/runs"),
  run: await route("terms/[termId]/runs/[runId]"),
  advisor: await route("terms/[termId]/runs/[runId]/advisor-workbooks"),
};

let env;
let seededIds = new Set();
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  seededIds = new Set(env.db.list("archives").map((f) => f.id));
  for (const e of [fx.ERIN, fx.ED]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
}
const bytes = (text) => Buffer.from(`PK ${text}`);
const post = (body) => fx.call(R.files, "POST", { email: fx.ERIN, body }, env);
/** A build as the browser saves it: an engine run on ds1 from the term's head. */
const build = () =>
  fx.call(
    R.runs,
    "POST",
    { email: fx.ERIN, params: { termId: "t1" }, body: { kind: "engine", datasetId: "ds1", settings: {}, programs: [], baseRunId: env.db.read("terms/t1").headRunId, assignments: fx.assignments(), unplaced: fx.unplaced(), summary: fx.SUMMARY } },
    env,
  );
/** A run output as a build files it (schedule.xlsx under All programs unless told otherwise). */
const runOutput = (extra = {}) =>
  post({
    year: 2027,
    program: "All programs",
    filename: "Fall-2027-All-programs-schedule-r2v1-20261105-101010.xlsx",
    data: bytes("schedule r2").toString("base64"),
    source: "run",
    termId: "t1",
    kind: "schedule.xlsx",
    ...extra,
  });
/** The browser's report of a gap. */
const report = (extra = {}) => post({ failure: true, year: 2027, program: "All programs", filename: "x.xlsx", source: "run", termId: "t1", kind: "schedule.xlsx", reason: "the engine export failed", ...extra });
const failures = () => env.db.list("archive_failures").map((f) => ({ source: f.source, termId: f.termId, runId: f.runId, kind: f.kind, program: f.program, reason: f.reason, unlogged: f.unlogged === true }));
const pending = () => env.db.list("archive_pending").map((p) => ({ id: p.id, runId: p.runId, kind: p.kind, program: p.program, final: p.final }));
const liveFiles = () => env.db.list("archives").filter((f) => !f.deleted && !seededIds.has(f.id));
const listed = (email = fx.ERIN) => fx.call(R.files, "GET", { email, path: "/api/files?failures=1" }, env);
const dismiss = (id, email = fx.ERIN) => fx.call(R.gap, "DELETE", { email, params: { id } }, env);
const dismissTerm = (termId, email = fx.ERIN) => fx.call(R.gaps, "DELETE", { email, path: `/api/files/failures?termId=${termId}` }, env);

test("the expected outputs of a run: an advisor workbook per program, the five school-wide exports, a cheat sheet per program; [] means every program", () => {
  assert.deepEqual(expectedRunOutputs([], ["BIDA", "MAM"]), [
    { kind: "advisor_BIDA.xlsx", program: "BIDA" },
    { kind: "advisor_MAM.xlsx", program: "MAM" },
    ...RUN_EXPORTS.map((kind) => ({ kind, program: "All programs" })),
    { kind: "cheat_sheet.xlsx", program: "BIDA" },
    { kind: "cheat_sheet.xlsx", program: "MAM" },
  ]);
  assert.deepEqual(
    expectedRunOutputs(["MAM"], ["BIDA", "MAM"]).map((o) => `${o.kind}/${o.program}`),
    ["advisor_MAM.xlsx/MAM", ...RUN_EXPORTS.map((k) => `${k}/All programs`), "cheat_sheet.xlsx/MAM"],
  );
  assert.equal(expectedRunOutputs(["MAM", "MAM"], []).filter((o) => o.kind.startsWith("advisor_")).length, 1, "a program named twice is one");
});

test("a run created records one pending doc per expected output; a filing clears its own (one transaction); a gap report replaces its; the same bytes again clear it too", async () => {
  fresh();
  const r = await build();
  assert.equal(r.status, 201, r.text);
  const { run, version } = r.json;
  const want = expectedRunOutputs([], ["BIDA", "MAM"]);
  assert.equal(want.length, 9);
  assert.deepEqual(pending().map((p) => [p.runId, p.kind, p.program, p.final]).sort(), want.map((o) => [run.id, o.kind, o.program, false]).sort());
  const now = await listed();
  assert.equal(now.status, 200, now.text);
  assert.equal(now.json.pending.length, 9, "GET ?failures=1 lists them");
  assert.ok(now.json.pending.every((p) => p.overdue === false && p.runId === run.id && p.termId === "t1" && typeof p.deadlineAt === "string"), "a filing in progress, not a gap");
  assert.deepEqual(now.json.failures, []);
  // schedule.xlsx lands: its record goes with the filing, the rest stay
  const text = "schedule r2";
  const filed = await runOutput({ runId: run.id, versionId: version.id, versionNumber: 1, inputHash: fx.sha256(bytes(text)) });
  assert.equal(filed.status, 201, filed.text);
  assert.equal(pending().length, 8);
  assert.ok(!pending().some((p) => p.kind === "schedule.xlsx"));
  // the record put back (another tab's batch) and the same bytes filed again: the "unchanged" answer clears it
  const id = pendingId({ workspaceId: "ws1", termId: "t1", runId: run.id, kind: "schedule.xlsx", program: "All programs", final: false });
  env.seed(`archive_pending/${id}`, { workspaceId: "ws1", termId: "t1", runId: run.id, versionId: version.id, year: 2027, kind: "schedule.xlsx", program: "All programs", final: false, source: "run", createdBy: fx.ERIN, createdAt: fx.past(0) });
  const again = await runOutput({ runId: run.id, versionId: version.id, versionNumber: 1, inputHash: fx.sha256(bytes(text)), filename: "Fall-2027-All-programs-schedule-r2v1-20261105-101011.xlsx" });
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.unchanged, true);
  assert.equal(pending().length, 8, "nothing pending for a copy already on record");
  // a gap reported for MAM's cheat sheet replaces its pending record; BIDA's is not MAM's
  const gap = await report({ runId: run.id, kind: "cheat_sheet.xlsx", program: "MAM", filename: "cs.xlsx", reason: "The engine answered 502." });
  assert.equal(gap.status, 200, gap.text);
  assert.equal(pending().length, 7);
  assert.ok(pending().some((p) => p.kind === "cheat_sheet.xlsx" && p.program === "BIDA"));
  assert.deepEqual(failures(), [{ source: "run", termId: "t1", runId: run.id, kind: "cheat_sheet.xlsx", program: "MAM", reason: "The engine answered 502.", unlogged: false }]);
  // the gap is on the chain as before (the chain could take it)
  assert.equal(chain(env).at(-1).type, "workspace.file_failed");
});

test("past the deadline what is still pending is overdue (a gap); a later filing still clears it; Dismiss removes a record with a chain entry, guarded like the other Files writes", async () => {
  fresh();
  const r = await build();
  const { run } = r.json;
  env.clock.advance(FILING_DEADLINE_MS + 1_000);
  const late = await listed();
  assert.equal(late.json.pending.length, 9);
  assert.ok(late.json.pending.every((p) => p.overdue === true), "the tab was closed: every output still pending is a gap now");
  // "File this run's outputs now" after a reload: the filing clears the overdue record like any other
  const filed = await runOutput({ runId: run.id });
  assert.equal(filed.status, 201, filed.text);
  assert.equal(pending().length, 8);
  // an editor who is a member dismisses an overdue record: gone, on the chain with what it was
  const target = late.json.pending.find((p) => p.kind === "cheat_sheet.xlsx" && p.program === "BIDA");
  const d = await dismiss(target.id, fx.ED);
  assert.equal(d.status, 200, d.text);
  assert.deepEqual(d.json, { id: target.id, pending: true });
  assert.equal(pending().length, 7);
  const entry = chain(env).at(-1);
  assert.equal(entry.type, "workspace.file_gap_dismissed");
  assert.equal(entry.actor.email, fx.ED);
  assert.deepEqual(entry.target, { workspaceId: "ws1", termId: "t1", runId: run.id, program: "BIDA", file: "cheat_sheet.xlsx" });
  assert.equal(entry.details.pending, true);
  assert.equal(entry.details.reason, FILING_UNFINISHED_REASON);
  // a gap on record is dismissed the same way
  const gap = await report({ runId: run.id, kind: "assignments.xlsx" });
  assert.equal(gap.status, 200, gap.text);
  const d2 = await dismiss(gap.json.failure.id);
  assert.equal(d2.status, 200, d2.text);
  assert.deepEqual(failures(), []);
  assert.equal(chain(env).at(-1).details.pending, false);
  assert.equal(chain(env).at(-1).details.reason, "the engine export failed");
  // dismissed twice, another workspace's record: 404 (as every Files route answers what the caller may not see)
  assert.equal((await dismiss(gap.json.failure.id)).status, 404);
  env.seed("archive_pending/other", { workspaceId: "ws2", termId: "tother", runId: "rx", versionId: "v", year: 2027, kind: "schedule.xlsx", program: "All programs", final: false, source: "run", createdBy: "x@school.edu", createdAt: fx.past(1) });
  assert.equal((await dismiss("other")).status, 404);
  assert.ok(env.db.read("archive_pending/other"), "untouched");
  // a read-only viewer (403), an advisor (403): never a dismissal
  env.seed("access/view@school.edu", { role: "viewer", name: null, addedBy: fx.SUPER, addedAt: fx.past(1), updatedBy: fx.SUPER, updatedAt: fx.past(1) });
  env.seed("workspaces/ws1/members/view@school.edu", { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(1) });
  const left = pending()[0].id;
  assert.equal((await dismiss(left, "view@school.edu")).status, 403);
  assert.equal((await dismiss(left, "ann@school.edu")).status, 403);
  assert.equal((await dismiss("..%2Fx")).status, 400, "a bad id is 400");
  assert.equal(pending().length, 7, "nothing else went");
});

test("Mark final replaces the draft batch's pending records with the FINAL batch's; a draft copy filed late does not stand in for a FINAL one; Undo final expects nothing", async () => {
  fresh();
  // the seeded r1 (exemptions on file, so it can be marked final), with two of its draft batch's records still pending
  // (a build whose tab closed mid-filing)
  for (const kind of ["schedule.xlsx", "assignments.xlsx"]) {
    const id = pendingId({ workspaceId: "ws1", termId: "t1", runId: "r1", kind, program: "All programs", final: false });
    env.seed(`archive_pending/${id}`, { workspaceId: "ws1", termId: "t1", runId: "r1", versionId: "v1", year: 2027, kind, program: "All programs", final: false, source: "run", createdBy: fx.ERIN, createdAt: fx.past(1) });
  }
  assert.equal(pending().length, 2);
  const fin = await fx.call(R.run, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { status: "final", baseVersionId: "v1" } }, env);
  assert.equal(fin.status, 200, fin.text);
  assert.equal(pending().length, 9, "the FINAL batch: every output again, as the Export page re-files them");
  assert.ok(pending().every((p) => p.final === true && p.runId === "r1"), "the draft batch's records made way");
  const draft = await runOutput({ runId: "r1" });
  assert.equal(draft.status, 201, draft.text);
  assert.equal(pending().length, 9, "a draft copy (the first batch still running in another tab) clears no FINAL record");
  const final = await runOutput({ runId: "r1", final: true, filename: "FINAL-Fall-2027-All-programs-schedule-r1v1-20261105-101010.xlsx", data: bytes("schedule final").toString("base64") });
  assert.equal(final.status, 201, final.text);
  assert.equal(pending().length, 8);
  const undo = await fx.call(R.run, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { status: "draft" } }, env);
  assert.equal(undo.status, 200, undo.text);
  assert.deepEqual(pending(), [], "a draft again: the FINAL copies still to come are no copies of it");
});

test("the server-filed advisor workbook clears its pending record, filed anew or already on record", async () => {
  fresh();
  const r = await build();
  const { run } = r.json;
  const stub = fx.stubEngine();
  try {
    const adv = await fx.call(R.advisor, "POST", { email: fx.ERIN, params: { termId: "t1", runId: run.id }, body: { programs: ["BIDA"] } }, env);
    assert.equal(adv.status, 200, adv.text);
    assert.ok(adv.json.files[0].file?.id, adv.text);
    assert.ok(!pending().some((p) => p.kind === "advisor_BIDA.xlsx"), "filed: its record went in the same transaction");
    assert.ok(pending().some((p) => p.kind === "advisor_MAM.xlsx"), "MAM's stays");
    // the record put back while the copy is already on record: the "unchanged" answer clears it
    const id = pendingId({ workspaceId: "ws1", termId: "t1", runId: run.id, kind: "advisor_BIDA.xlsx", program: "BIDA", final: false });
    env.seed(`archive_pending/${id}`, { workspaceId: "ws1", termId: "t1", runId: run.id, versionId: "v", year: 2027, kind: "advisor_BIDA.xlsx", program: "BIDA", final: false, source: "run", createdBy: fx.ERIN, createdAt: fx.past(0) });
    const again = await fx.call(R.advisor, "POST", { email: fx.ERIN, params: { termId: "t1", runId: run.id }, body: { programs: ["BIDA"] } }, env);
    assert.equal(again.status, 200, again.text);
    assert.equal(again.json.files[0].unchanged, true);
    assert.ok(!pending().some((p) => p.kind === "advisor_BIDA.xlsx"));
  } finally {
    stub.restore();
  }
});

// PR #131 review (Codex): the tab closed before the background filing finished, then the missing output was downloaded
// from Export: that filing (source export) stores the same run output and must clear its pending record too
test("a downloaded export of a run output clears the output's pending record; a FINAL batch's record goes only with a FINAL export", async () => {
  fresh();
  const r = await build();
  assert.equal(r.status, 201, r.text);
  const { run, version } = r.json;
  const exported = (extra = {}, text = "schedule r2 export") =>
    post({
      year: 2027,
      program: "All programs",
      filename: "Fall-2027-All-programs-schedule-r2v1-20261105-101010.xlsx",
      data: bytes(text).toString("base64"),
      source: "export",
      termId: "t1",
      runId: run.id,
      versionId: version.id,
      versionNumber: 1,
      kind: "schedule.xlsx",
      inputHash: fx.sha256(bytes(text)),
      ...extra,
    });
  assert.equal(pending().length, 9);
  const filed = await exported();
  assert.equal(filed.status, 201, filed.text);
  assert.equal(pending().length, 8, "was: the export was on record and Files still said it was not filed");
  assert.ok(!pending().some((p) => p.kind === "schedule.xlsx"));
  // the record put back (another tab's batch), the same export downloaded again: the "unchanged" answer clears it
  const id = pendingId({ workspaceId: "ws1", termId: "t1", runId: run.id, kind: "schedule.xlsx", program: "All programs", final: false });
  env.seed(`archive_pending/${id}`, { workspaceId: "ws1", termId: "t1", runId: run.id, versionId: version.id, year: 2027, kind: "schedule.xlsx", program: "All programs", final: false, source: "run", createdBy: fx.ERIN, createdAt: fx.past(0) });
  const again = await exported({ filename: "Fall-2027-All-programs-schedule-r2v1-20261105-101011.xlsx" });
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.unchanged, true);
  assert.equal(pending().length, 8);
  // a cheat sheet downloaded for MAM clears MAM's record, not BIDA's
  const mam = await exported({ program: "MAM", kind: "cheat_sheet.xlsx", filename: "Fall-2027-MAM-cheat_sheet-r2v1-20261105-101010.xlsx" }, "cs mam export");
  assert.equal(mam.status, 201, mam.text);
  assert.ok(!pending().some((p) => p.kind === "cheat_sheet.xlsx" && p.program === "MAM"));
  assert.ok(pending().some((p) => p.kind === "cheat_sheet.xlsx" && p.program === "BIDA"));
  // the FINAL batch's record (the run marked final in another tab) is not answered by a draft export, only by a FINAL one
  const finalId = pendingId({ workspaceId: "ws1", termId: "t1", runId: run.id, kind: "assignments.xlsx", program: "All programs", final: true });
  env.seed(`archive_pending/${finalId}`, { workspaceId: "ws1", termId: "t1", runId: run.id, versionId: version.id, year: 2027, kind: "assignments.xlsx", program: "All programs", final: true, source: "run", createdBy: fx.ERIN, createdAt: fx.past(0) });
  const before = pending().length;
  const draft = await exported({ kind: "assignments.xlsx", filename: "Fall-2027-All-programs-assignments-r2v1-20261105-101010.xlsx" }, "assignments draft export");
  assert.equal(draft.status, 201, draft.text);
  assert.equal(pending().length, before - 1, "the draft batch's assignments record went");
  assert.ok(pending().some((p) => p.kind === "assignments.xlsx" && p.final === true), "the FINAL batch's stays");
  const fin = await exported({ kind: "assignments.xlsx", final: true, filename: "FINAL-Fall-2027-All-programs-assignments-r2v1-20261105-101010.xlsx" }, "assignments final export");
  assert.equal(fin.status, 201, fin.text);
  assert.ok(!pending().some((p) => p.kind === "assignments.xlsx"));
});

test("at the day's activity limit: the filing is refused (429), the gap is still on record (the gap doc alone, unlogged) and its pending record goes; a dismissal there is refused like any change", async () => {
  fresh();
  const r = await build();
  const { run } = r.json;
  // this account has written its 1,000 entries today (the per-actor cap, audit-chain.ts ACTOR_DAILY_CAP)
  const head = env.db.read("system/audit_head");
  env.seed("system/audit_head", { ...head, day: chainDay(Date.now()), dayCount: head.dayCount + 1_000, dayActors: { ...head.dayActors, [env.uidOf(fx.ERIN)]: { n: 1_000, lastAuthTime: null } } });
  const seq = chain(env).length;
  const filed = await runOutput({ runId: run.id });
  assert.equal(filed.status, 429, filed.text);
  assert.equal(filed.json.error, FLOOD_MESSAGE);
  assert.equal(liveFiles().length, 0, "fail closed: no file without its entry");
  assert.equal(pending().length, 9, "still expected");
  // the browser reports the gap with the server's words (auto-archive.ts: a 429 is not retried)
  const gap = await report({ runId: run.id, reason: FLOOD_MESSAGE });
  assert.equal(gap.status, 200, gap.text); // was 429: the gap vanished and the file went missing without a word
  assert.equal(gap.json.failure?.unlogged, true);
  assert.deepEqual(failures(), [{ source: "run", termId: "t1", runId: run.id, kind: "schedule.xlsx", program: "All programs", reason: FLOOD_MESSAGE, unlogged: true }]);
  assert.equal(chain(env).length, seq, "no chain entry at the cap: the gap doc alone");
  assert.equal(pending().length, 8, "its pending record went with the gap");
  const shown = await listed(fx.ED);
  assert.equal(shown.json.failures[0].unlogged, true, "Files shows it like any other gap, marked");
  // a person's dismissal is a change: refused at the cap, the gap stays
  assert.equal((await dismiss(gap.json.failure.id)).status, 429);
  assert.equal(failures().length, 1);
});

test("a gap report that is not a run output clears nothing pending, and a run output of another run leaves this run's records alone", async () => {
  fresh();
  const r = await build();
  const { run } = r.json;
  assert.equal((await report({ source: "upload", runId: undefined, kind: "master_sheet", program: "Shared inputs" })).status, 200);
  assert.equal(pending().length, 9);
  assert.equal((await runOutput({ runId: "r1" })).status, 201);
  assert.equal(pending().length, 9, "r1's schedule is not this run's");
  assert.equal((await runOutput({ runId: run.id, data: bytes("mine").toString("base64") })).status, 201);
  assert.equal(pending().length, 8);
});

// PR #131 review (Codex): the run marked final while its draft batch was still filing in another tab, then one of the
// draft filings failed: the gap report answers for the draft batch's record only. Before, the report's pending query
// matched the FINAL batch's record too (nothing checked `final`), and a late draft success then cleared the gap
// (clearMatchingArchiveFailures keys on term, kind and folder): the FINAL copy missing, with neither a record nor a word.
test("a draft filing's gap report does not take the FINAL batch's pending record with it; a FINAL report takes only the FINAL one", async () => {
  fresh();
  const id = pendingId({ workspaceId: "ws1", termId: "t1", runId: "r1", kind: "schedule.xlsx", program: "All programs", final: false });
  env.seed(`archive_pending/${id}`, { workspaceId: "ws1", termId: "t1", runId: "r1", versionId: "v1", year: 2027, kind: "schedule.xlsx", program: "All programs", final: false, source: "run", createdBy: fx.ERIN, createdAt: fx.past(1) });
  const fin = await fx.call(R.run, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { status: "final", baseVersionId: "v1" } }, env);
  assert.equal(fin.status, 200, fin.text);
  assert.equal(pending().length, 9);
  assert.ok(pending().every((p) => p.final === true));
  // the draft batch (still running in the other tab) could not produce schedule.xlsx: its report says which batch
  const gap = await report({ runId: "r1", final: false, reason: "The engine answered 502." });
  assert.equal(gap.status, 200, gap.text);
  assert.ok(pending().some((p) => p.kind === "schedule.xlsx" && p.final === true), "the FINAL schedule is still expected: the draft failure says nothing about it");
  assert.equal(pending().length, 9);
  // the draft copy lands late after all: the gap it reported goes, the FINAL record still stands
  const draft = await runOutput({ runId: "r1" });
  assert.equal(draft.status, 201, draft.text);
  assert.deepEqual(failures(), []);
  assert.ok(pending().some((p) => p.kind === "schedule.xlsx" && p.final === true), "was: no FINAL document, no pending record and no gap");
  // the FINAL batch's own report for assignments.xlsx replaces that record alone
  const seeded = pendingId({ workspaceId: "ws1", termId: "t1", runId: "r1", kind: "assignments.xlsx", program: "All programs", final: false });
  env.seed(`archive_pending/${seeded}`, { workspaceId: "ws1", termId: "t1", runId: "r1", versionId: "v1", year: 2027, kind: "assignments.xlsx", program: "All programs", final: false, source: "run", createdBy: fx.ERIN, createdAt: fx.past(0) });
  const finGap = await report({ runId: "r1", kind: "assignments.xlsx", final: true, filename: "FINAL-x.xlsx" });
  assert.equal(finGap.status, 200, finGap.text);
  assert.deepEqual(pending().filter((p) => p.kind === "assignments.xlsx").map((p) => p.final), [false], "the draft batch's record is not the FINAL batch's");
  // a report that names no batch (a tab opened before this change) keeps answering for both, as before
  const old = await report({ runId: "r1", kind: "cheat_sheet.xlsx", program: "MAM" });
  assert.equal(old.status, 200, old.text);
  assert.ok(!pending().some((p) => p.kind === "cheat_sheet.xlsx" && p.program === "MAM"));
});

test("2026-11-14: Dismiss all for this term removes the term's gaps and its overdue pending records with one chain entry; a filing in progress, other terms and other workspaces stay", async () => {
  fresh();
  const gap = (id, extra = {}) =>
    env.seed(`archive_failures/${id}`, { workspaceId: "ws1", year: 2027, program: "All programs", filename: "", source: "run", termId: "t1", runId: "rT", kind: "schedule.xlsx", reason: "Not filed: the filing stopped after 3 failures in a row. Download it from the Export page to file it.", createdBy: fx.ERIN, createdAt: fx.past(1), ...extra });
  const pend = (id, createdAt, extra = {}) =>
    env.seed(`archive_pending/${id}`, { workspaceId: "ws1", termId: "t1", runId: "rT", versionId: "v", year: 2027, kind: "assignments.xlsx", program: "All programs", final: false, source: "run", createdBy: fx.ERIN, createdAt, ...extra });
  gap("g1", { kind: "advisor_BIDA.xlsx", program: "BIDA", filename: "TEST_x-advisor_BIDA-r1v1.xlsx", reason: "The engine answered 401: this deployment's own address is behind Vercel Deployment Protection." });
  gap("g2");
  gap("g3", { kind: "cheat_sheet.xlsx", program: "MAM", unlogged: true }); // recorded at the day's activity limit
  gap("g4", { termId: "t2" }); // another term of the workspace
  gap("g5", { workspaceId: "ws2", termId: "tx" }); // another workspace's term
  pend("p1", fx.past(1)); // past its deadline: shown as a gap
  pend("p2", fx.past(0), { kind: "schedule.xlsx" }); // a filing still running
  const ids = (col) => env.db.list(col).map((d) => d.id).sort();

  // a read-only viewer and an advisor never dismiss; another workspace's term and a term with none on record are 404
  env.seed("access/view@school.edu", { role: "viewer", name: null, addedBy: fx.SUPER, addedAt: fx.past(1), updatedBy: fx.SUPER, updatedAt: fx.past(1) });
  env.seed("workspaces/ws1/members/view@school.edu", { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(1) });
  assert.equal((await dismissTerm("t1", "view@school.edu")).status, 403);
  assert.equal((await dismissTerm("t1", "ann@school.edu")).status, 403);
  const elsewhere = await dismissTerm("tx");
  assert.equal(elsewhere.status, 404, "a term of a workspace Erin is not in");
  assert.equal(elsewhere.json.error, "Workspace not found.", "as every Files route answers another workspace's record");
  const none = await dismissTerm("t9");
  assert.equal(none.status, 404);
  assert.equal(none.json.error, "No filing gaps are listed for this term.");
  assert.equal((await dismissTerm("..%2Fx")).status, 400, "a bad id is 400");
  assert.deepEqual(ids("archive_failures"), ["g1", "g2", "g3", "g4", "g5"], "nothing went yet");

  const before = chain(env).length;
  const d = await dismissTerm("t1", fx.ED);
  assert.equal(d.status, 200, d.text);
  assert.deepEqual(d.json, { termId: "t1", gaps: 3, pending: 1, more: false });
  assert.deepEqual(ids("archive_failures"), ["g4", "g5"], "only t1's gaps went");
  assert.deepEqual(ids("archive_pending"), ["p2"], "the filing still running stays");
  assert.equal(chain(env).length, before + 1, "one chain entry for the lot");
  const entry = chain(env).at(-1);
  assert.equal(entry.type, "workspace.file_gaps_dismissed");
  assert.equal(entry.actor.email, fx.ED);
  assert.deepEqual(entry.target, { workspaceId: "ws1", termId: "t1" });
  assert.deepEqual(entry.details, {
    gaps: 3,
    pending: 1,
    files: ["TEST_x-advisor_BIDA-r1v1.xlsx", "schedule.xlsx", "cheat_sheet.xlsx · MAM", "assignments.xlsx"],
    runs: ["rT"],
    unlogged: 1,
    unloggedFiles: ["cheat_sheet.xlsx · MAM"],
    more: false,
  });
  assert.equal((await dismissTerm("t1")).status, 404, "dismissed: none left on record");
  const left = await listed();
  assert.deepEqual(left.json.failures.map((f) => f.id), ["g4"], "the Files list holds the other term's gap");
});

test("Codex review (#145): filings still running never hide an overdue record behind a read window; past the cap the answer says more and a second call takes the rest", async () => {
  fresh();
  const pend = (id, createdAt) =>
    env.seed(`archive_pending/${id}`, { workspaceId: "ws1", termId: "t1", runId: "rT", versionId: "v", year: 2027, kind: `k${id}.xlsx`, program: "All programs", final: false, source: "run", createdBy: fx.ERIN, createdAt });
  for (let i = 0; i < 405; i++) pend(`a${String(i).padStart(3, "0")}`, fx.past(0)); // in progress, sorted first by id
  pend("z-overdue", fx.past(1));
  const d = await dismissTerm("t1");
  assert.equal(d.status, 200, d.text);
  assert.deepEqual(d.json, { termId: "t1", gaps: 0, pending: 1, more: false });
  assert.equal(env.db.list("archive_pending").length, 405, "every filing still running stays");

  for (let i = 0; i < 401; i++)
    env.seed(`archive_failures/g${String(i).padStart(3, "0")}`, { workspaceId: "ws1", year: 2027, program: "All programs", filename: "", source: "run", termId: "t1", runId: "rT", kind: "schedule.xlsx", reason: "x", createdBy: fx.ERIN, createdAt: fx.past(1) });
  const first = await dismissTerm("t1");
  assert.equal(first.status, 200, first.text);
  assert.deepEqual(first.json, { termId: "t1", gaps: 400, pending: 0, more: true });
  const second = await dismissTerm("t1");
  assert.deepEqual(second.json, { termId: "t1", gaps: 1, pending: 0, more: false });
  assert.equal(env.db.list("archive_failures").length, 0);
});

test("EGM review (#145, round 2): the bulk dismissal's counts always reach the chain, whatever a client recorded as a gap's run id or name", async () => {
  fresh();
  const quotes = '"'.repeat(200); // each one doubles under JSON escaping
  for (let i = 0; i < 25; i++)
    env.seed(`archive_failures/q${String(i).padStart(2, "0")}`, { workspaceId: "ws1", year: 2027, program: "All programs", filename: `${i}${quotes}`, source: "run", termId: "t1", runId: `${i}${"r".repeat(8100)}`, kind: "schedule.xlsx", reason: "x", unlogged: true, createdBy: fx.ERIN, createdAt: fx.past(1) });
  const d = await dismissTerm("t1");
  assert.equal(d.status, 200, d.text);
  assert.deepEqual(d.json, { termId: "t1", gaps: 25, pending: 0, more: false });
  const { details } = chain(env).at(-1);
  assert.equal(details.truncated, undefined, "never replaced by {truncated, bytes}");
  assert.equal(details.gaps, 25);
  assert.equal(details.unlogged, 25);
  assert.ok(details.runs.every((r) => r.length <= 64), "a run id is cut to 64 characters");
  // 20 distinct escape-heavy names in each of two lists come to about 11,000 characters before the loop halves them
  assert.ok(details.files.length < 20 && details.unloggedFiles.length < 20, "the distinct names were halved");
  assert.ok(canonicalJson(details).length <= TERM_GAPS_DETAILS_MAX, "the lists shrank to fit");
  assert.ok(details.files.length >= 1 && details.unloggedFiles.length >= 1, "some names still kept");
});

// 2026-11-19 (review of #145): the bulk route had no test at the day's activity limit (the single route has one above)
test("review of #145: at the day's activity limit Dismiss all for this term is refused like any change (429); the gaps, the overdue records and the chain stay as they were", async () => {
  fresh();
  const r = await build(); // also writes the chain's head (system/audit_head)
  assert.equal(r.status, 201, r.text);
  env.seed("archive_failures/g1", { workspaceId: "ws1", year: 2027, program: "All programs", filename: "", source: "run", termId: "t1", runId: "rT", kind: "schedule.xlsx", reason: "x", createdBy: fx.ERIN, createdAt: fx.past(1) });
  env.seed("archive_pending/p1", { workspaceId: "ws1", termId: "t1", runId: "rT", versionId: "v", year: 2027, kind: "assignments.xlsx", program: "All programs", final: false, source: "run", createdBy: fx.ERIN, createdAt: fx.past(1) });
  // this account has written its 1,000 entries today (the per-actor cap, audit-chain.ts ACTOR_DAILY_CAP)
  const head = env.db.read("system/audit_head");
  env.seed("system/audit_head", { ...head, day: chainDay(Date.now()), dayCount: head.dayCount + 1_000, dayActors: { ...head.dayActors, [env.uidOf(fx.ERIN)]: { n: 1_000, lastAuthTime: null } } });
  const seq = chain(env).length;
  const d = await dismissTerm("t1");
  assert.equal(d.status, 429, d.text);
  assert.equal(d.json.error, FLOOD_MESSAGE);
  assert.deepEqual(env.db.list("archive_failures").map((f) => f.id), ["g1"], "the gap stays");
  assert.equal(pending().length, 10, "the overdue record stays, with the run's nine still being filed");
  assert.equal(chain(env).length, seq, "no chain entry at the cap, and nothing dismissed without one");
  const shown = await listed(fx.ED);
  assert.deepEqual(shown.json.failures.map((f) => f.id), ["g1"]);
  assert.ok(shown.json.pending.some((p) => p.id === "p1" && p.overdue === true), "still listed as a gap");
});

// 2026-11-19 (review of #146): the listing and the bulk dismissal share one rule (archive.ts pendingDeadlineMs). The
// app always stores a Timestamp, so only a record edited by hand in Firestore reaches this branch
test("review of #146: a pending record whose createdAt does not read as a time is overdue: listed as a gap and taken by Dismiss all for this term", async () => {
  fresh();
  assert.equal(pendingDeadlineMs("not-a-date"), 0);
  env.seed("archive_pending/bad", { workspaceId: "ws1", termId: "t1", runId: "rT", versionId: "v", year: 2027, kind: "assignments.xlsx", program: "All programs", final: false, source: "run", createdBy: fx.ERIN, createdAt: "not-a-date" });
  const shown = await listed();
  assert.equal(shown.status, 200, shown.text);
  assert.deepEqual(shown.json.pending.map((p) => [p.id, p.overdue, p.deadlineAt]), [["bad", true, "1970-01-01T00:00:00.000Z"]]);
  const d = await dismissTerm("t1");
  assert.equal(d.status, 200, d.text);
  assert.deepEqual(d.json, { termId: "t1", gaps: 0, pending: 1, more: false });
  assert.deepEqual(pending(), []);
});

// 2026-11-19 (review of #146, an older issue from #131): the single Dismiss took a pending record whatever its age.
// The page offers Dismiss for an overdue record only, but the route was open to any id the listing shows
test("2026-11-19 (review of #146): Dismiss refuses a pending record still inside its deadline (409, a filing in progress); from the deadline on it goes as before", async () => {
  fresh();
  const r = await build();
  assert.equal(r.status, 201, r.text);
  const target = (await listed()).json.pending.find((p) => p.kind === "cheat_sheet.xlsx" && p.program === "BIDA");
  assert.equal(target.overdue, false, "being filed now");
  const seq = chain(env).length;
  // was 200: the record went, and if that filing then failed with the tab closed no gap was ever shown for the output
  const early = await dismiss(target.id, fx.ED);
  assert.equal(early.status, 409, early.text);
  assert.equal(early.json.error, STILL_FILING);
  assert.equal(STILL_FILING, "This file is still being filed.");
  // another workspace's record inside its deadline is 404 as before: the workspace is checked first
  env.seed("archive_pending/other", { workspaceId: "ws2", termId: "tother", runId: "rx", versionId: "v", year: 2027, kind: "schedule.xlsx", program: "All programs", final: false, source: "run", createdBy: "x@school.edu", createdAt: fx.past(0) });
  assert.equal((await dismiss("other")).status, 404);
  // one millisecond before the deadline it is still a filing in progress
  env.clock.set(Date.parse(target.deadlineAt) - 1);
  assert.equal((await dismiss(target.id, fx.ED)).status, 409);
  assert.equal(pending().length, 10, "the record stays (the run's nine and the other workspace's)");
  assert.ok(pending().some((p) => p.id === target.id));
  assert.equal(chain(env).length, seq, "nothing on the chain");
  // at the deadline the listing calls it overdue (a gap), and the dismissal takes it with its chain entry
  env.clock.set(Date.parse(target.deadlineAt));
  assert.equal((await listed()).json.pending.find((p) => p.id === target.id).overdue, true);
  const late = await dismiss(target.id, fx.ED);
  assert.equal(late.status, 200, late.text);
  assert.deepEqual(late.json, { id: target.id, pending: true });
  assert.ok(!pending().some((p) => p.id === target.id), "gone");
  assert.equal(pending().length, 9);
  assert.equal(chain(env).length, seq + 1);
  assert.equal(chain(env).at(-1).type, "workspace.file_gap_dismissed");
  assert.equal(chain(env).at(-1).details.reason, FILING_UNFINISHED_REASON);
  // a record whose time does not read is overdue here too, as in the listing
  env.seed("archive_pending/bad", { workspaceId: "ws1", termId: "t1", runId: "rT", versionId: "v", year: 2027, kind: "assignments.xlsx", program: "All programs", final: false, source: "run", createdBy: fx.ERIN, createdAt: "not-a-date" });
  assert.equal((await dismiss("bad")).status, 200);
});
