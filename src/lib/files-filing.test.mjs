// node --test src/lib/files-filing.test.mjs — 2026-11-05 (Set B QA, "Some files were not stored under Files"): what
// POST /api/files does when a filing fails, through the REAL route on the in-memory Firestore. A failure that passes
// (the chain head busy past the server's retries, the daily quota) is answered with its status and words and leaves
// no gap behind (the browser retries it); a request that is wrong records the gap; a later filing of the same term's
// file clears the gap whatever the filename or run; the same bytes answered "unchanged" clear it too; and a gap
// report that cannot be written is answered as such, not swallowed. Synthetic fixture only.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { failWrites } = await import("./chain-test.mjs");
const { BUSY_MESSAGE, QUOTA_MESSAGE, forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");

const R = { files: await import(new URL("../app/api/files/route.ts", import.meta.url).href) };

let env;
/** The filed documents the fixture seeds (advisor copies): not what these tests file. */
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
/** A school workbook as Upload files it after a Convert: source upload, the term, the slot as its kind, a stamped name. */
const upload = (extra = {}, text = "master") =>
  post({
    year: 2027,
    program: "Shared inputs",
    filename: `Fall-2027-Shared-inputs-master_sheet-20261105-101010.xlsx`,
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    data: bytes(text).toString("base64"),
    source: "upload",
    termId: "t1",
    kind: "master_sheet",
    inputHash: fx.sha256(bytes(text)),
    ...extra,
  });
/** A run output as a build files it. */
const runOutput = (extra = {}) =>
  post({
    year: 2027,
    program: "All programs",
    filename: "Fall-2027-All-programs-schedule-r2v1-20261105-101010.xlsx",
    data: bytes("schedule r2").toString("base64"),
    source: "run",
    termId: "t1",
    runId: "r2",
    kind: "schedule.xlsx",
    ...extra,
  });
/** The browser's report of a gap (the engine export failed, or the filing failed past its retries). */
const report = (extra = {}) =>
  post({ failure: true, year: 2027, program: "All programs", filename: "x.xlsx", source: "run", termId: "t1", runId: "r1", kind: "schedule.xlsx", reason: "the engine export failed", ...extra });
const failures = () => env.db.list("archive_failures").map((f) => ({ source: f.source, termId: f.termId, runId: f.runId, kind: f.kind, program: f.program, reason: f.reason }));
const liveFiles = () => env.db.list("archives").filter((f) => !f.deleted && !seededIds.has(f.id));

test("the chain head busy past the retries: 503 in its own words, no gap recorded, nothing filed, no bytes left; the retry files it", async () => {
  fresh();
  const blobsBefore = env.db.list("archive_blobs").length;
  // the SDK's own attempts lost, then the server's three retry rounds too (installContentionRetry): ABORTED escapes
  env.db._abortTimes(4);
  const r = await upload();
  assert.equal(r.status, 503, r.text); // was 200 { filed: false, error: "Could not file this document." } with a gap written
  assert.equal(r.json.error, BUSY_MESSAGE);
  assert.deepEqual(failures(), [], "a failure that passes is no gap on record");
  assert.equal(liveFiles().length, 0);
  assert.equal(env.db.list("archive_blobs").length, blobsBefore, "the chunks written before the lost transaction are dropped again");
  // the browser tries again (auto-archive.ts withFilingRetry): the same request now lands
  const again = await upload();
  assert.equal(again.status, 201, again.text);
  assert.equal(liveFiles().length, 1);
  assert.deepEqual(failures(), []);
});

test("the daily quota: 503 in the quota's words, no gap recorded (recording it would spend the same quota)", async () => {
  fresh();
  const restore = failWrites(env, (p) => p.startsWith("archives/")); // RESOURCE_EXHAUSTED (code 8) on the file's doc
  try {
    const r = await upload();
    assert.equal(r.status, 503, r.text);
    assert.equal(r.json.error, QUOTA_MESSAGE);
  } finally {
    restore();
  }
  assert.deepEqual(failures(), []);
  assert.equal(liveFiles().length, 0);
});

test("a request that is wrong records the gap with the server's words (200, filed false); a person's own Add a file gets the error itself", async () => {
  fresh();
  const r = await upload({ filename: "notes.exe" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.filed, false);
  assert.equal(r.json.error, "Use an Excel, CSV, or PDF file.");
  assert.ok(r.json.failure?.id, "the gap's record comes back, so the browser does not report it a second time");
  assert.deepEqual(failures(), [{ source: "upload", termId: "t1", runId: "", kind: "master_sheet", program: "Shared inputs", reason: "Use an Excel, CSV, or PDF file." }]);
  const manual = await post({ year: 2027, program: "BIDA", filename: "notes.exe", data: bytes("n").toString("base64"), source: "manual", termId: "t1" });
  assert.equal(manual.status, 400, manual.text);
  assert.equal(failures().length, 1, "a person's own upload records no gap: they see the error");
});

test("an upload's gap is cleared by a later filing of the same term and kind, whatever the file was named or filed under", async () => {
  fresh();
  const gap = await report({ source: "upload", runId: undefined, kind: "master_sheet", program: "BIDA", filename: "Fall-2027-BIDA-master_sheet-20261104-090000.xlsx", reason: "The server didn't answer in time." });
  assert.equal(gap.status, 200, gap.text);
  assert.equal(failures().length, 1);
  // Convert pressed again the next day: a new timestamp in the name, and the folder changed with the programs found
  const r = await upload({ filename: "Fall-2027-Shared-inputs-master_sheet-20261105-111111.xlsx", program: "Shared inputs" });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(failures(), [], "the old filename key never matched a stamped name, so the gap stayed for ever");
});

test("a run output's gap is cleared by a later run filing the same kind under the same folder; another program's cheat sheet stays", async () => {
  fresh();
  assert.equal((await report({ runId: "r1", kind: "schedule.xlsx", program: "All programs" })).status, 200);
  assert.equal((await report({ runId: "r1", kind: "cheat_sheet.xlsx", program: "MAM", filename: "cs.xlsx" })).status, 200);
  assert.equal(failures().length, 2);
  // run #2 (another run id) files schedule.xlsx: run #1's gap for it goes ("a later Build files them", as the notice says)
  const r = await runOutput();
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(failures().map((f) => [f.kind, f.program]), [["cheat_sheet.xlsx", "MAM"]]);
  // BIDA's cheat sheet is not MAM's: MAM's gap stays until MAM's files
  const bida = await runOutput({ program: "BIDA", kind: "cheat_sheet.xlsx", filename: "Fall-2027-BIDA-cheat_sheet-r2v1-20261105-101010.xlsx", data: bytes("cs bida").toString("base64") });
  assert.equal(bida.status, 201, bida.text);
  assert.deepEqual(failures().map((f) => [f.kind, f.program]), [["cheat_sheet.xlsx", "MAM"]]);
  const mam = await runOutput({ program: "MAM", kind: "cheat_sheet.xlsx", filename: "Fall-2027-MAM-cheat_sheet-r2v1-20261105-101010.xlsx", data: bytes("cs mam").toString("base64") });
  assert.equal(mam.status, 201, mam.text);
  assert.deepEqual(failures(), []);
});

test("the same bytes filed again are answered unchanged, and that clears a gap recorded for the file meanwhile", async () => {
  fresh();
  const first = await upload();
  assert.equal(first.status, 201, first.text);
  // the browser's time limit passed while the first filing was landing: it reported the file as not filed
  assert.equal((await report({ source: "upload", runId: undefined, kind: "master_sheet", program: "Shared inputs", reason: "The server didn't answer in time; it may still have saved. Refresh to check." })).status, 200);
  assert.equal(failures().length, 1);
  const again = await upload({ filename: "Fall-2027-Shared-inputs-master_sheet-20261105-121212.xlsx" });
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.unchanged, true);
  assert.equal(again.json.file.id, first.json.file.id, "one copy of the same bytes per term");
  assert.deepEqual(failures(), [], "was: the unchanged answer returned before the gap scan, and the red notice never went");
  assert.equal(liveFiles().length, 1);
});

test("a gap report the chain cannot take right now is answered 503, not swallowed as recorded", async () => {
  fresh();
  env.db._abortTimes(4);
  const r = await report();
  assert.equal(r.status, 503, r.text); // was 200 { filed: false, failure: null }: the gap vanished
  assert.equal(r.json.error, BUSY_MESSAGE);
  assert.deepEqual(failures(), []);
  const again = await report();
  assert.equal(again.status, 200, again.text);
  assert.equal(failures().length, 1);
});

// PR #131 review (Codex): an export filing retried after a lost answer must not file a second copy
test("a downloaded export filed again with the same bytes is answered unchanged (one copy), a different export is filed anew", async () => {
  fresh();
  const exported = (extra = {}, text = "schedule r2") =>
    post({
      year: 2027,
      program: "All programs",
      filename: "Fall-2027-All-programs-schedule-r2v1-20261105-101010.xlsx",
      data: bytes(text).toString("base64"),
      source: "export",
      termId: "t1",
      runId: "r2",
      kind: "schedule.xlsx",
      inputHash: fx.sha256(bytes(text)),
      ...extra,
    });
  const first = await exported();
  assert.equal(first.status, 201, first.text);
  const retry = await exported({ filename: "Fall-2027-All-programs-schedule-r2v1-20261105-101011.xlsx" });
  assert.equal(retry.status, 200, retry.text);
  assert.equal(retry.json.unchanged, true);
  assert.equal(retry.json.file.id, first.json.file.id, "was: every retry filed another complete copy");
  assert.equal(liveFiles().length, 1);
  const other = await exported({}, "schedule r3");
  assert.equal(other.status, 201, other.text);
  assert.equal(liveFiles().length, 2);
});

// PR #131 review (Codex): one section's roster filed must not clear another section's roster gap
test("a section roster's gap clears only when that section's roster is filed, not another section's", async () => {
  fresh();
  const roster = (section, extra = {}) =>
    post({
      year: 2027,
      program: "All programs",
      filename: `Fall-2027-All-programs-section_roster-${section}-r2v1-20261105-101010.xlsx`,
      data: bytes(`roster ${section}`).toString("base64"),
      source: "export",
      termId: "t1",
      runId: "r2",
      kind: `section_roster-${section}`,
      inputHash: fx.sha256(bytes(`roster ${section}`)),
      ...extra,
    });
  assert.equal((await report({ source: "export", runId: "r2", kind: "section_roster-95-703-A", reason: "The server didn't answer in time." })).status, 200);
  assert.equal(failures().length, 1);
  assert.equal((await roster("95-703-B")).status, 201);
  assert.equal(failures().length, 1, "was: any roster filing cleared every roster's gap for the term");
  assert.equal((await roster("95-703-A")).status, 201);
  assert.deepEqual(failures(), []);
});
