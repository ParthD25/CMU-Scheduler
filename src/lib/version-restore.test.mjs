// node --test src/lib/version-restore.test.mjs — round 10 (V3): a new draft from any version of a run, like a git branch
// from an older commit. POST …/runs/{r}/restore takes `fromVersionId` (one of R's versions, else 400), copies that
// version into the new run's v1 and names it in the chain and the audit row; without it the head is copied as before.
// Through the REAL route on the in-memory Firestore; synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { chain, seqOf, assertChainOk } = await import("./chain-test.mjs");

const restore = await import(new URL("../app/api/terms/[termId]/runs/[runId]/restore/route.ts", import.meta.url).href);
const r1 = { termId: "t1", runId: "r1" };
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
const ungz = (b) => JSON.parse(gunzipSync(b).toString("utf8"));

/** t1's Run #1 with a second version (one student moved from 95-703 A to B), so v1 is no longer the head; and a
 *  second run r2 with its own version, to ask for a version of another run. */
function world() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  const moved = fx.assignments().map((a) => (a[0] === "x00000001" && a[1] === "95-703" ? [a[0], a[1], "95-703 B", false] : a));
  env.seed("terms/t1/runs/r1/versions/v2", {
    ...env.db.read("terms/t1/runs/r1/versions/v1"),
    number: 2,
    parentVersionId: "v1",
    kind: "move",
    reason: "afternoons",
    change: { student: "x00000001", course: "95-703", from: "95-703 A", to: "95-703 B" },
    diffCounts: { changed: 1, added: 0, removed: 0 },
    undoTargetId: "v1",
    assignments: gz(moved),
  });
  env.seed("terms/t1/runs/r1", { ...env.db.read("terms/t1/runs/r1"), headVersionId: "v2", versionCounter: 2 });
  env.seed("terms/t1/runs/r2", { ...env.db.read("terms/t1/runs/r1"), number: 2, headVersionId: "w1", versionCounter: 1 });
  env.seed("terms/t1/runs/r2/versions/w1", env.db.read("terms/t1/runs/r1/versions/v1"));
  for (const e of [fx.ERIN, fx.ED]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  return { env, moved };
}
const post = (env, body, email = fx.ED) => fx.call(restore, "POST", { email, params: r1, body }, env);

test("a new draft from an older version copies that version, and the chain and the audit row say which", async () => {
  const { env } = world();
  const since = seqOf(env);
  const res = await post(env, { baseRunId: "r1", reason: "back to the first build", fromVersionId: "v1" });
  assert.equal(res.status, 201, res.text);
  const { run, version } = res.json;
  assert.deepEqual([run.number, run.kind, run.status, run.source], [2, "restore", "draft", { runId: "r1", versionId: "v1" }]);
  assert.deepEqual([version.number, version.kind, version.fromVersionId, version.parentVersionId], [1, "restore", "v1", null]);
  assert.deepEqual(res.json.assignments, fx.assignments(), "the answer is v1's placements, not the head's");
  assert.deepEqual(ungz(env.db.read(`terms/t1/runs/${run.id}/versions/${version.id}`).assignments), fx.assignments(), "and so is the stored copy");
  assert.equal(env.db.read("terms/t1").headRunId, run.id, "the new run is the working run");
  assert.equal(env.db.read("terms/t1/runs/r1").headVersionId, "v2", "Run #1 is untouched");
  const entries = chain(env).filter((e) => e.seq > since);
  assert.deepEqual(
    entries.map((e) => [e.type, e.details.fromRunId, e.details.fromVersionId, e.details.fromVersionNumber, e.details.fromHead, e.details.fromFinal]),
    [["schedule.restore", "r1", "v1", 1, false, false]],
  );
  assertChainOk(env);
  const row = env.db.list("terms/t1/audit").find((a) => a.action === "restore");
  assert.deepEqual([row.runId, row.versionId, row.reason], [run.id, version.id, "back to the first build"]);
  assert.deepEqual(
    [row.meta.scope, row.meta.fromRunId, row.meta.fromVersionId, row.meta.fromVersionNumber, row.meta.fromHead],
    ["run", "r1", "v1", 1, false],
  );
});

test("without fromVersionId the head is copied, as before round 10", async () => {
  const { env, moved } = world();
  const res = await post(env, { baseRunId: "r1", reason: "" });
  assert.equal(res.status, 201, res.text);
  assert.deepEqual(res.json.run.source, { runId: "r1", versionId: "v2" });
  assert.deepEqual(res.json.assignments, moved);
  const entry = chain(env).at(-1);
  assert.deepEqual([entry.details.fromVersionId, entry.details.fromVersionNumber, entry.details.fromHead], ["v2", 2, true]);
});

test("a version of another run, or no such version, is a 400 that writes nothing", async () => {
  for (const fromVersionId of ["w1", "nosuch"]) {
    const { env } = world();
    const since = seqOf(env);
    const before = env.db.list("terms/t1/runs").length;
    const res = await post(env, { baseRunId: "r1", fromVersionId });
    assert.equal(res.status, 400, `${fromVersionId}: ${res.text}`);
    assert.equal(res.json.error, "fromVersionId must be a version of this run.");
    assert.equal(seqOf(env), since, "no chain entry");
    assert.equal(env.db.list("terms/t1/runs").length, before, "no run");
  }
  const { env } = world();
  assert.equal((await post(env, { baseRunId: "r1", fromVersionId: "../v1" })).status, 400, "an id that isn't one");
});

test("the FINAL run's head is the final schedule; an older version of it is not (fromFinal)", async () => {
  const { env } = world();
  env.seed("terms/t1/runs/r1", { ...env.db.read("terms/t1/runs/r1"), status: "final", finalizedBy: fx.ERIN, finalizedAt: fx.past(1) });
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "final", finalRunId: "r1" });
  const older = await post(env, { baseRunId: "r1", reason: "x", fromVersionId: "v1" });
  assert.equal(older.status, 201, older.text);
  assert.deepEqual([chain(env).at(-1).details.fromFinal, chain(env).at(-1).details.reopenedTerm], [false, true]);
  assert.equal(env.db.read("terms/t1").status, "open", "a new draft opens a final term again");
  assert.equal(env.db.read("terms/t1").finalRunId, "r1", "and the FINAL run stays final");
});

test("History offers a new draft from any version, sent with its fromVersionId (round 10, V3)", () => {
  const page = readFileSync(new URL("../app/(app)/history/page.tsx", import.meta.url), "utf8");
  // 2026-11-20: sent through the confirming helper, so a room the draft would put past its seats is a question with a
  // button ("Start the draft anyway"), not an error
  assert.match(page, /api\.withConfirms\(\(confirms\) => api\.restoreRun\(term\.id, r\.id, \{ baseRunId: term\.headRunId, reason, fromVersionId: v\.id, \.\.\.confirms \}\), askSave\("Start the draft anyway"\)\)/);
  assert.match(page, /aria-label=\{`New draft from version \$\{v\.number\} of Run #\$\{openRun\.number\}`\}/);
  assert.match(page, />\s*New draft from this version\s*</);
  // not offered for the working draft itself (it would only copy what is already the working run), nor on an archive
  assert.match(page, /const canBranch = \(r: Run, v: Version\) => !archived && !\(open && r\.id === term\.headRunId && v\.id === r\.headVersionId\);/);
});

// 2026-11-20 (build plan 8.2): every restore a person starts goes through api.withConfirms, so the server's question
// about a room ("over_room" with `pushed`) opens a dialog with a button; nothing calls the API bare.
test("History's three restore actions and 'new draft from FINAL' call the API through the confirming helper", () => {
  const page = readFileSync(new URL("../app/(app)/history/page.tsx", import.meta.url), "utf8");
  assert.match(page, /api\.withConfirms\(\(confirms\) => api\.restoreRun\(term\.id, r\.id, \{ baseRunId: term\.headRunId, reason, \.\.\.confirms \}\), askSave\("Restore anyway"\)\)/, "Restore run");
  assert.match(page, /api\.withConfirms\(\s*\(confirms\) => api\.createVersion\(term\.id, r\.id, \{ kind: "restore", baseVersionId: r\.headVersionId, fromVersionId: v\.id, reason, \.\.\.confirms \}\),\s*askSave\("Restore anyway"\),\s*\)/, "Restore this version");
  assert.equal(page.match(/api\.restoreRun\(/g).length, 2, "both run restores");
  assert.equal(page.match(/api\.withConfirms\(\(confirms\) => api\.restoreRun\(/g).length, 2, "none bare");
  assert.equal(page.match(/api\.createVersion\(/g).length, page.match(/\(confirms\) => api\.createVersion\(/g).length, "no bare version save");
  assert.equal(page.match(/if \(!res\) return; \/\/ the person said no: nothing was saved/g).length, 3, "a no ends quietly");
  assert.match(page, /const askSave = \(label: string\) => \(code: api\.ConfirmCode, message: string\) => askRoom\(\{ title: api\.CONFIRM_TITLE\[code\], body: message, confirmLabel: label, danger: true \}\);/);
  assert.match(page, /\{roomDialog\}/, "the dialog is rendered");
  const final = readFileSync(new URL("../components/FinalRunActions.tsx", import.meta.url), "utf8");
  assert.match(final, /api\.withConfirms\(\s*\(confirms\) => api\.restoreRun\(term\.id, run\.id, \{ baseRunId: term\.headRunId, reason: `New draft from FINAL Run #\$\{run\.number\}`, \.\.\.confirms \}\),/);
  assert.match(final, /confirmLabel: "Start the draft anyway"/);
  assert.equal(final.match(/api\.restoreRun\(/g).length, 1);
  // Ask's undo asks through the same helper, each question with its own button
  const undo = readFileSync(new URL("../components/AskUndoButton.tsx", import.meta.url), "utf8");
  assert.match(undo, /await withConfirms\(\s*\(confirms\) => askUndo\(termId, \{ versionId, \.\.\.confirms, /);
  assert.match(undo, /over_room: "Undo and go past the room's seats",/);
  assert.equal(undo.match(/askUndo\(termId/g).length, 1, "no hand-written retry");
  // an activity row of a save that went past a room says so (audit-text.ts)
  // (part B, 2026-11-20: the same cell also says which rooms a BUILD left past their seats, from its own record)
  assert.match(page, /const rooms = e\.action === "run_finalized" \? "" : overRoomConfirmedLine\(m\) \|\| overRoomKeptLine\(m\);/);
});

test("the activity line for a save that went past a room's seats names the room and its numbers", async () => {
  const { overRoomConfirmedLine } = await import("./audit-text.ts");
  assert.equal(overRoomConfirmedLine({ overRoomConfirmed: ["HBH 1002 · 95-703 A 4/3"] }), "Confirmed past a room's seats: HBH 1002 · 95-703 A 4/3");
  assert.equal(overRoomConfirmedLine({ overRoomConfirmed: ["A 4/3", "B 5/3", "C 6/3", "D 7/3"] }), "Confirmed past a room's seats: A 4/3, B 5/3, C 6/3, and 1 more");
  assert.equal(overRoomConfirmedLine({ overRoomConfirmed: ["A 4/3"], overRoomCount: 51 }), "Confirmed past a room's seats: A 4/3, and 50 more", "the count is of rooms not named here");
  // a build's kept rooms are never read as confirmed, and a confirm is never read as kept
  const { overRoomKeptLine } = await import("./audit-text.ts");
  assert.equal(overRoomKeptLine({ overRoomKept: ["HBH 1002 · 95-703 A 4/3"] }), "Kept past a room's seats: HBH 1002 · 95-703 A 4/3");
  assert.equal(overRoomKeptLine({ overRoomKept: ["A 4/3", "B 5/3", "C 6/3", "D 7/3"], overRoomCount: 60 }), "Kept past a room's seats: A 4/3, B 5/3, C 6/3, and 57 more");
  assert.equal(overRoomConfirmedLine({ overRoomKept: ["A 4/3"] }), "");
  assert.equal(overRoomKeptLine({ overRoomConfirmed: ["A 4/3"] }), "");
  assert.equal(overRoomKeptLine(undefined), "");
  assert.equal(overRoomConfirmedLine({ overRoomConfirmed: ["A 4/3", "B 5/3"], overRoomCount: 1 }), "Confirmed past a room's seats: A 4/3, B 5/3");
  for (const none of [undefined, {}, { overRoomConfirmed: [] }, { overRoomConfirmed: "A 4/3" }, { overCapacityConfirmed: ["95-703 A 4/3"] }]) assert.equal(overRoomConfirmedLine(none), "");
});
