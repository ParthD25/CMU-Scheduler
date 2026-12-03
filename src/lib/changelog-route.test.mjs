// node --test src/lib/changelog-route.test.mjs — round 10 (V5): GET …/changelog, the data change_log.xlsx is built
// from. Needs Allow download/export (403 and nothing written without it); the export is recorded before the answer
// (one data.export chain entry each time, the term's export row once per person and head; no entry, no data); the
// Changes rows come from each edit's stored rows, or a diff against the parent for a build, restore or undo; caps say
// `truncated`. Then the workbook's five sheets (pure). Through the REAL route on the in-memory Firestore; synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { Timestamp } from "firebase-admin/firestore";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { chain, seqOf, assertChainOk, failWrites, meter } = await import("./chain-test.mjs");
const wb = await import("./changelog-workbook.ts");

const changelog = await import(new URL("../app/api/terms/[termId]/changelog/route.ts", import.meta.url).href);
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
const T0 = Date.parse("2026-09-01T12:00:00.000Z");
const at = (min) => Timestamp.fromMillis(T0 + min * 60_000);
const NOD = "nod@school.edu"; // an editor with downloads off

/** t1: Run #1 = v1 (the first build), v2 (a move of x00000001's 95-703 A → B), v3 (an undo: back to v1); Run #2 = a
 *  restore of Run #1 v2 (v1), then a swap (v2: x00000003 drops 95-703 for 93-801 A). Two uploads (one derived for a
 *  build, left out), and one settings change of each kind. */
function world() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  const a1 = fx.assignments();
  const a2 = a1.map((a) => (a[0] === "x00000001" && a[1] === "95-703" ? [a[0], a[1], "95-703 B", false] : a));
  const a4 = a2.filter((a) => !(a[0] === "x00000003" && a[1] === "95-703")).concat([["x00000003", "93-801", "93-801 A", false]]);
  const v1 = env.db.read("terms/t1/runs/r1/versions/v1");
  const run1 = env.db.read("terms/t1/runs/r1");
  const version = (n, extra) => ({ ...v1, number: n, parentVersionId: n > 1 ? `v${n - 1}` : null, createdAt: at(n), ...extra });
  env.seed("terms/t1/runs/r1", { ...run1, createdAt: at(1), headVersionId: "v3", versionCounter: 3 });
  env.seed("terms/t1/runs/r1/versions/v1", version(1, { kind: "engine" }));
  env.seed("terms/t1/runs/r1/versions/v2", version(2, { kind: "move", reason: "afternoons", assignments: gz(a2), change: { student: "x00000001", course: "95-703", from: "95-703 A", to: "95-703 B" }, diffCounts: { changed: 1, added: 0, removed: 0 } }));
  env.seed("terms/t1/runs/r1/versions/v3", version(3, { kind: "undo", assignments: gz(a1), diffCounts: { changed: 1, added: 0, removed: 0 } }));
  env.seed("terms/t1/runs/r2", { ...run1, number: 2, kind: "restore", source: { runId: "r1", versionId: "v2" }, createdAt: at(10), headVersionId: "w2", versionCounter: 2 });
  env.seed("terms/t1/runs/r2/versions/w1", { ...version(1, { kind: "restore", fromVersionId: "v2", assignments: gz(a2) }), createdAt: at(10) });
  env.seed("terms/t1/runs/r2/versions/w2", {
    ...version(2, { kind: "swap", reason: "a better fit", assignments: gz(a4), parentVersionId: "w1" }),
    createdAt: at(11),
    change: { student: "x00000003", course: "93-801", from: null, to: "93-801 A", alsoDrop: "95-703", alsoFrom: "95-703 B" },
  });
  env.seed("terms/t1", { ...env.db.read("terms/t1"), headRunId: "r2", runCounter: 2 });
  const input = (filename, rows) => ({ filename, sha256: "ab".repeat(32), rows, columns: [], mapping: {}, mappingName: null, droppedColumns: [] });
  env.seed("terms/t1/datasets/ds2", { ...env.db.read("terms/t1/datasets/ds1"), inputs: { students: input("students.csv", 6), sections: input("sections.csv", 5) }, uploadedAt: at(0) });
  env.seed("terms/t1/datasets/ds3", { ...env.db.read("terms/t1/datasets/ds1"), inputs: {}, derived: true, baseDatasetId: "ds2", uploadedAt: at(9) });
  const row = (id, action, min, meta, extra = {}) =>
    env.seed(`terms/t1/audit/${id}`, { ts: at(min), actor: fx.ERIN, action, runId: null, versionId: null, student: null, course: null, from: null, to: null, reason: null, meta, ...extra });
  row("s1", "room_capacity_changed", 5, { room: "HBH 1006", before: null, after: 45, scope: "workspace", workspaceId: "ws1" });
  row("s2", "section_max_changed", 6, { section: "95-703 A", before: null, after: 20 }, { course: "95-703" });
  row("s3", "term_settings_changed", 7, { fields: ["unitTargets"], unitTargets: { programs: ["BIDA"], before: {}, after: { BIDA: 36 } } });
  row("m1", "move", 2, {}); // not a settings change
  env.seed("access/nod@school.edu", { role: "editor", name: null, download: false, addedBy: fx.SUPER, addedAt: fx.past(10), updatedBy: fx.SUPER, updatedAt: fx.past(10) });
  env.seed("workspaces/ws1/members/nod@school.edu", { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(5) });
  env.seed("users/nod@school.edu", { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(5), updatedAt: fx.past(5) });
  for (const e of [fx.ERIN, fx.ED, NOD]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  return env;
}
const get = (env, email = fx.ED) => fx.call(changelog, "GET", { email, params: { termId: "t1" } }, env);

test("downloads off: 403, and nothing is read out or written", async () => {
  const env = world();
  const since = seqOf(env);
  const m = await meter(env, () => get(env, NOD));
  assert.equal(m.result.status, 403, m.result.text);
  assert.equal(seqOf(env), since);
  assert.deepEqual(m.written.filter((p) => !p.startsWith("audit_chain") && p !== "audit_chain_head"), []);
  assert.equal((await get(env, "rhea@school.edu")).status, 403, "nor an advisor or a stranger");
});

test("the change log: versions newest first, each change in rows, the uploads and the settings changes", async () => {
  const env = world();
  const res = await get(env);
  assert.equal(res.status, 200, res.text);
  const d = res.json;
  assert.deepEqual(d.term, { id: "t1", name: "Fall 2027", status: "open", dataMode: d.term.dataMode });
  assert.equal(d.generatedBy, fx.ED);
  assert.equal(d.truncated, false);
  assert.deepEqual(d.versions.map((v) => `${v.runNumber}.${v.number} ${v.kind}`), ["2.2 swap", "2.1 restore", "1.3 undo", "1.2 move", "1.1 engine"]);
  assert.deepEqual(d.runs.map((r) => r.number), [2, 1]);
  const rows = d.changes.map((c) => `${c.runNumber}.${c.versionNumber} ${c.student} ${c.course} ${c.from}→${c.to}`);
  assert.deepEqual(rows, [
    // the swap's stored rows: the course it added and the one it dropped
    "2.2 x00000003 93-801 null→93-801 A",
    "2.2 x00000003 95-703 95-703 B→null",
    // the restore copies Run #1 v2 as it is: nothing changed against it; the undo is diffed against v2
    "1.3 x00000001 95-703 95-703 B→95-703 A",
    "1.2 x00000001 95-703 95-703 A→95-703 B",
    // the first build has nothing before it: no rows (its counts are on the Versions sheet)
  ]);
  assert.deepEqual(d.uploads.map((u) => [u.datasetId, u.kind, u.filename, u.rows]), [
    ["ds2", "students", "students.csv", 6],
    ["ds2", "sections", "sections.csv", 5],
  ]);
  assert.deepEqual(d.settings.map((e) => e.action), ["term_settings_changed", "section_max_changed", "room_capacity_changed"]);
});

test("the export is recorded before the answer: a data.export entry each time, the term's row once per person", async () => {
  const env = world();
  const since = seqOf(env);
  assert.equal((await get(env)).status, 200);
  const first = chain(env).filter((e) => e.seq > since);
  assert.deepEqual(first.map((e) => [e.type, e.target, e.details]), [
    ["data.export", { termId: "t1", file: "change_log.xlsx" }, { source: "change_log", versions: 5, changes: 4, uploads: 2, settings: 3, truncated: false }],
  ]);
  const rows = () => env.db.list("terms/t1/audit_client").filter((r) => r.action === "export" && r.meta.file === "change_log.xlsx");
  assert.equal(rows().length, 1);
  assert.deepEqual([rows()[0].actor, rows()[0].runId, rows()[0].versionId, rows()[0].meta.scope], [fx.ED, "r2", "w2", "term"]);
  assert.equal((await get(env)).status, 200);
  assert.equal(chain(env).filter((e) => e.seq > since).length, 2, "every download has its entry");
  assert.equal(rows().length, 1, "the same person at the same head: one row in History");
  assert.equal((await get(env, fx.ERIN)).status, 200);
  assert.equal(rows().length, 2, "another person: a row of their own");
  assertChainOk(env);
});

test("no entry, no data: a chain write that fails answers 503 and nothing else", async () => {
  const env = world();
  const restore = failWrites(env, (p) => p.startsWith("audit_chain"));
  const res = await get(env);
  restore();
  assert.equal(res.status, 503, res.text);
  assert.ok(!("versions" in (res.json ?? {})), "no change-log data in the answer");
  assert.equal(env.db.list("terms/t1/audit_client").length, 0, "no export row");
});

test("caps: more versions than the change log reads says truncated, and the newest are the ones kept", async () => {
  const env = world();
  const v = env.db.read("terms/t1/runs/r1/versions/v2");
  const n = wb.CHANGELOG_VERSIONS_MAX + 5;
  env.seed("terms/t1/runs/r3", { ...env.db.read("terms/t1/runs/r1"), number: 3, createdAt: at(20), headVersionId: `x${n}`, versionCounter: n });
  for (let i = 1; i <= n; i++) env.seed(`terms/t1/runs/r3/versions/x${i}`, { ...v, number: i, parentVersionId: i > 1 ? `x${i - 1}` : null, createdAt: at(20 + i) });
  env.seed("terms/t1", { ...env.db.read("terms/t1"), headRunId: "r3", runCounter: 3 });
  const m = await meter(env, () => get(env));
  assert.equal(m.result.status, 200, m.result.text);
  const d = m.result.json;
  assert.equal(d.truncated, true);
  assert.equal(d.versions.length, wb.CHANGELOG_VERSIONS_MAX);
  assert.equal(d.versions[0].number, n, "newest first");
  // on this term (one busy run) the reads stay near what is answered: the runs, the versions kept (plus a chunk of
  // look-ahead), the uploads, the settings query, the sign-in and the record; never every version of every run or a
  // blob per version. The worst case (30 interleaved runs) is the next test's, CHANGELOG_READS_MAX
  assert.ok(m.reads <= wb.CHANGELOG_VERSIONS_MAX + 30, `${m.reads} reads`);
});

test("round 10 (integration): the worst case stays under CHANGELOG_READS_MAX (30 busy runs, many uploads and settings rows)", async () => {
  const env = world();
  const v = env.db.read("terms/t1/runs/r1/versions/v1");
  const run1 = env.db.read("terms/t1/runs/r1");
  for (let r = 1; r <= 32; r++) {
    // every version a build-like kind, so the diff cap is reached too
    env.seed(`terms/t1/runs/b${r}`, { ...run1, number: 10 + r, createdAt: at(100 + r), headVersionId: `b${r}x40`, versionCounter: 40 });
    for (let i = 1; i <= 40; i++)
      env.seed(`terms/t1/runs/b${r}/versions/b${r}x${i}`, { ...v, kind: "undo", number: i, parentVersionId: i > 1 ? `b${r}x${i - 1}` : null, createdAt: at(100 + r + i * 50) });
  }
  const ds = env.db.read("terms/t1/datasets/ds1");
  for (let i = 0; i < 260; i++) env.seed(`terms/t1/datasets/u${i}`, { ...ds, derived: i % 2 === 0, uploadedAt: at(1000 + i) });
  for (let i = 0; i < 260; i++)
    env.seed(`terms/t1/audit/z${i}`, { ts: at(2000 + i), actor: fx.ERIN, action: "section_max_changed", runId: null, versionId: null, student: null, course: "95-703", from: null, to: null, reason: null, meta: { section: "95-703 A", before: null, after: i } });
  env.seed("terms/t1", { ...env.db.read("terms/t1"), headRunId: "b32", runCounter: 42 });
  const m = await meter(env, () => get(env));
  assert.equal(m.result.status, 200, m.result.text);
  assert.equal(m.result.json.truncated, true);
  assert.equal(m.result.json.settings.length, wb.CHANGELOG_SETTINGS_MAX, "one cap over the three kinds");
  assert.ok(m.reads <= wb.CHANGELOG_READS_MAX, `${m.reads} reads, the stated worst case is ${wb.CHANGELOG_READS_MAX}`);
  assert.equal(wb.CHANGELOG_READS_MAX, 1603, "the stated worst case itself (API_CONTRACT says about 1,600)");
});

test("round 10 (integration): derived datasets don't count toward the uploads cap, and don't make it truncated", async () => {
  const env = world();
  const ds = env.db.read("terms/t1/datasets/ds1");
  // 150 builds' derived datasets, all newer than the term's two uploads
  for (let i = 0; i < 150; i++) env.seed(`terms/t1/datasets/d${i}`, { ...ds, inputs: {}, derived: true, baseDatasetId: "ds2", uploadedAt: at(100 + i) });
  const d = (await get(env)).json;
  assert.deepEqual(d.uploads.map((u) => [u.datasetId, u.kind]), [["ds2", "students"], ["ds2", "sections"]], "the same uploads as without them");
  assert.equal(d.truncated, false);
});

test("round 10 (integration): a head run older than the newest 30 still gives the term's export row its version", async () => {
  const env = world();
  const run1 = env.db.read("terms/t1/runs/r1");
  for (let r = 1; r <= 30; r++) env.seed(`terms/t1/runs/n${r}`, { ...run1, number: 10 + r, createdAt: at(100 + r), headVersionId: null, versionCounter: 0 });
  // the head is Run #1 (an older run made the head again), outside the newest 30
  env.seed("terms/t1", { ...env.db.read("terms/t1"), headRunId: "r1", runCounter: 40 });
  assert.equal((await get(env)).status, 200);
  const row = env.db.list("terms/t1/audit_client").find((r) => r.action === "export" && r.meta.file === "change_log.xlsx");
  assert.deepEqual([row.runId, row.versionId], ["r1", "v3"]);
});

test("the workbook: five sheets, in order, with the parents, the counts and the settings in words", async () => {
  const env = world();
  const d = (await get(env)).json;
  const sheets = wb.changeLogSheets(d);
  assert.deepEqual(sheets.map((s) => s.name), [...wb.CHANGE_LOG_SHEETS]);
  assert.deepEqual(wb.CHANGE_LOG_SHEETS, ["Versions", "Changes", "Uploads", "Settings", "About"]);
  const [versions, changes, uploads, settings, about] = sheets;
  assert.deepEqual(versions.header, ["run", "version", "what", "who", "when", "why", "made_from", "changed", "added", "removed", "final_amended", "made_by"]);
  assert.deepEqual(versions.rows.map((r) => [r[0], r[1], r[2], r[6]]), [
    [2, 2, "Swap", "v1"],
    [2, 1, "Restored", "Run #1 v2"],
    [1, 3, "Undo", "v2"],
    [1, 2, "Move", "v1"],
    [1, 1, "Built", "—"],
  ]);
  assert.deepEqual(changes.rows[0], [2, 2, "Swap", fx.ERIN, d.changes[0].at, "x00000003", "93-801", null, "93-801 A"]);
  assert.equal(uploads.rows.length, 2);
  assert.deepEqual(settings.rows.map((r) => [r[2], r[3], r[4]]), [
    ["Term settings", "Unit targets (BIDA)", "This term"],
    ["Section max", "95-703 A: the uploaded max → max 20", "This term"],
    ["Room capacity", "HBH 1006: the room sheet's number → 45 seats", "Every term of this workspace"],
  ]);
  const aboutOf = (k) => about.rows.find((r) => r[0] === k)?.[1];
  assert.equal(aboutOf("Term"), "Fall 2027");
  assert.equal(aboutOf("Complete"), "Yes");
  assert.equal(aboutOf("Uploads"), "1 (2 files)");
  assert.match(wb.changeLogSheets({ ...d, truncated: true }).at(-1).rows.find((r) => r[0] === "Complete")[1], /^No: a cap was hit\. The file covers the newest 30 runs and their newest 300 versions, at most 12,000 change rows/);
});

test("the change log's worst case fits in one function answer (Vercel: 4.5 MB) with room to spare (round 10 review)", () => {
  // every cap hit at once, each field long: a 40-character email, 29-character version ids (newestFirstId), a
  // 500-character reason, 10-character Andrew IDs and 12-character section labels
  const email = `${"a".repeat(25)}@andrew.cmu.edu`;
  const at = "2027-12-31T23:59:59.999Z";
  const id = "A".repeat(29);
  const row = { runNumber: 999, versionNumber: 99_999, versionId: id, kind: "restore", actor: email, at, student: "x".repeat(10), course: "46-880", from: "46-880 A1 W3", to: "46-880 B2 W4" };
  const reason = "r".repeat(500);
  const version = { id, number: 99_999, parentVersionId: id, kind: "restore", actor: email, createdAt: at, reason, diffCounts: { moved: 9999, added: 9999, removed: 9999 }, via: "ask", revertOf: id, amendsFinal: true, fromVersionId: id, runId: id, runNumber: 999 };
  const upload = { datasetId: id, uploadedBy: email, uploadedAt: at, kind: "student_requests", filename: `${"f".repeat(120)}.xlsx`, rows: 99_999, sha256: "0".repeat(64) };
  const setting = { id, ts: at, actor: email, action: "section_max", runId: id, versionId: id, student: null, course: "46-880", from: "40", to: "45", reason, meta: { section: "46-880 A1", program: "BIDA", scope: "term", note: "n".repeat(200) } };
  const run = { id, number: 999, kind: "engine", status: "final", label: "l".repeat(80), createdBy: email, createdAt: at, headVersionId: id, versionCounter: 99_999, source: { runId: id, versionId: id }, practice: false };
  const body = JSON.stringify({
    term: { id, name: "Fall 2027", status: "final", dataMode: "real" },
    generatedAt: at,
    generatedBy: email,
    runs: Array.from({ length: wb.LOG_RUNS }, () => run),
    versions: Array.from({ length: wb.CHANGELOG_VERSIONS_MAX }, () => version),
    changes: Array.from({ length: wb.CHANGELOG_ROWS_MAX }, () => row),
    uploads: Array.from({ length: wb.CHANGELOG_UPLOADS_MAX }, () => upload),
    settings: Array.from({ length: wb.CHANGELOG_SETTINGS_MAX }, () => setting),
    truncated: true,
  });
  const bytes = Buffer.byteLength(body);
  assert.ok(bytes < 4_000_000, `the worst case is ${bytes} bytes`);
});
