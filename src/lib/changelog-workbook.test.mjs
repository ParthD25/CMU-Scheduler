// node --test src/lib/changelog-workbook.test.mjs — round 10 (stream V): the words and rows History's Log tab and the
// change-log workbook share (pure). Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const wb = await import("./changelog-workbook.ts");

const runs = new Map([
  ["r1", { id: "r1", number: 1, source: null }],
  ["r2", { id: "r2", number: 2, source: { runId: "r1", versionId: "a2" } }],
  ["r3", { id: "r3", number: 3, source: { runId: "rX", versionId: "zz" } }],
]);
const row = (runId, runNumber, id, number, extra = {}) => ({
  id,
  runId,
  runNumber,
  number,
  parentVersionId: number > 1 ? `${id[0]}${number - 1}` : null,
  kind: number === 1 ? "engine" : "move",
  actor: "lead@example.edu",
  createdAt: `2026-09-01T12:0${number}:00.000Z`,
  reason: number > 1 ? "afternoons" : "",
  diffCounts: { changed: number > 1 ? 1 : 0, added: number === 1 ? 4 : 0, removed: 0 },
  fromVersionId: null,
  ...extra,
});
const versions = [row("r1", 1, "a1", 1), row("r1", 1, "a2", 2), row("r2", 2, "b1", 1, { kind: "restore", fromVersionId: "a2" }), row("r2", 2, "b2", 2, { amendsFinal: true }), row("r3", 3, "c1", 1)];

test("parentWords: the version before in the run, a run's source by run and version, nothing for a first build", () => {
  const words = Object.fromEntries(versions.map((v) => [v.id, wb.parentWords(v, runs, versions)]));
  assert.deepEqual(words, { a1: "—", a2: "v1", b1: "Run #1 v2", b2: "v1", c1: "an older run" });
  // a source version not on the page still names its run
  assert.equal(wb.parentWords(versions[2], runs, versions.slice(2)), "Run #1");
});

test("countsWords and the kind words", () => {
  assert.equal(wb.countsWords({ changed: 1, added: 2, removed: 0 }), "1 changed · 2 added");
  assert.equal(wb.countsWords({ changed: 0, added: 0, removed: 0 }), "no placement changed");
  assert.equal(wb.countsWords({ changed: 0, added: 1756, removed: 3 }), "1,756 added · 3 removed");
  assert.equal(wb.logKindWords({ kind: "engine" }), "Built");
  assert.equal(wb.logKindWords({ kind: "batch", via: "ask" }), "Ask change");
  assert.equal(wb.logKindWords({ kind: "batch", via: "ask", revertOf: "x" }), "Ask change undone");
  assert.equal(wb.logKindWords({ kind: "reimport" }), "Imported sheet", "never 'reimport'");
});

test("the Log tab's CSV: one row per version shown, the parent in words, FINAL amended marked", () => {
  assert.deepEqual(wb.LOG_CSV_HEADER, ["when", "run", "version", "what", "who", "made_from", "changed", "added", "removed", "reason", "final_amended"]);
  const rows = wb.logCsvRows([versions[3], versions[2]], runs, versions);
  assert.deepEqual(rows, [
    ["2026-09-01T12:02:00.000Z", 2, 2, "Move", "lead@example.edu", "v1", 1, 0, 0, "afternoons", "yes"],
    ["2026-09-01T12:01:00.000Z", 2, 1, "Restored", "lead@example.edu", "Run #1 v2", 0, 4, 0, "", ""],
  ]);
});

test("settings changes in words (the rows stream K writes): a room's seats, a section's max, the term's settings", () => {
  const room = (before, after) => wb.settingsChange({ action: "room_capacity_changed", meta: { room: "HBH 1006", before, after, scope: "workspace" } });
  assert.deepEqual(room(60, 45), { what: "Room capacity", change: "HBH 1006: 60 seats → 45 seats", detail: "Every term of this workspace" });
  assert.equal(room(null, 45).change, "HBH 1006: the room sheet's number → 45 seats");
  assert.equal(room(45, null).change, "HBH 1006: 45 seats → the room sheet's number");
  const max = wb.settingsChange({ action: "section_max_changed", meta: { section: "95-703 A", before: 30, after: null } });
  assert.deepEqual(max, { what: "Section max", change: "95-703 A: max 30 → the uploaded max", detail: "This term" });
  const term = wb.settingsChange({
    action: "term_settings_changed",
    meta: { fields: ["settingsDefaults", "unitTargets", "programRecipients", "secretVerifier", "somethingNew"], unitTargets: { programs: ["BIDA", "MISM"] }, programRecipients: { programs: ["BIDA"] }, secretVerifier: "set" },
  });
  assert.deepEqual(term, { what: "Term settings", change: "Build settings · Unit targets (BIDA, MISM) · Email To/CC (BIDA) · Shared secret · SomethingNew", detail: "This term" });
  assert.equal(wb.settingsChange({ action: "term_settings_changed", meta: {} }).change, "Settings");
  // 2026-11-20 (the owner, either-or exemptions): a saved exempt answer names its program and the cell's courses
  const exempt = wb.settingsChange({
    action: "term_settings_changed",
    meta: { fields: ["exemptRules"], exemptRules: { programs: ["MS-DA|90-713;90-714", "MSISPM|90-707;90-711;90-777"] } },
  });
  assert.equal(exempt.change, "Exempt answers (MS-DA 90-713 or 90-714, MSISPM 90-707 or 90-711 or 90-777)");
  assert.deepEqual(wb.SETTINGS_AUDIT_ACTIONS, ["room_capacity_changed", "room_removed", "section_max_changed", "section_room_changed", "room_decision_accepted", "room_decision_revoked", "term_settings_changed"]);
  // PR 4b-1: a room decision, one meeting's room (accepted; revoked; reopened with one it depended on)
  const meta = { decision: "95-796 D1|MW|570|650|1|HBH1206", section: "95-796 D1", meeting: "95-796 D1's MW 9:30 AM-10:50 AM (Mini 1) meeting", from: "HBH 1206", to: "HBH A301" };
  assert.deepEqual(wb.settingsChange({ action: "room_decision_accepted", meta: { ...meta, action: "accepted" } }), {
    what: "Room decision",
    change: "95-796 D1's MW 9:30 AM-10:50 AM (Mini 1) meeting moves: HBH 1206 → HBH A301",
    detail: "This term · accepted",
  });
  assert.equal(wb.settingsChange({ action: "room_decision_revoked", meta: { ...meta, action: "revoked" } }).change, "95-796 D1's MW 9:30 AM-10:50 AM (Mini 1) meeting back: HBH A301 → HBH 1206");
  assert.equal(wb.settingsChange({ action: "room_decision_revoked", meta: { ...meta, action: "reopened" } }).detail, "This term · reopened (a decision it depended on was revoked)");
  assert.ok(wb.isSettingsChange("room_decision_accepted") && wb.isSettingsChange("room_decision_revoked"));
  // 2026-11-05: a room taken off the workspace's rooms on file (the seats it had on file, and a saved capacity cleared with it)
  const removed = wb.settingsChange({ action: "room_removed", meta: { room: "HBH 1002", onFile: 63, saved: 50, scope: "workspace" } });
  assert.deepEqual(removed, { what: "Room removed", change: "HBH 1002: taken off the rooms on file (63 seats on file, saved capacity 50)", detail: "Every term of this workspace" });
  assert.equal(wb.settingsChange({ action: "room_removed", meta: { room: "HBH 1002", onFile: 63, saved: null } }).change, "HBH 1002: taken off the rooms on file (63 seats on file)");
  assert.equal(wb.settingsChange({ action: "room_removed", meta: {} }).change, "A room: taken off the rooms on file");
  // round 11: a section moved to another room
  const moved = wb.settingsChange({ action: "section_room_changed", meta: { section: "95-703 A", before: null, after: "HBH 2003" } });
  assert.deepEqual(moved, { what: "Section room", change: "95-703 A: the uploaded room → HBH 2003", detail: "This term" });
  assert.ok(wb.isSettingsChange("section_max_changed") && !wb.isSettingsChange("move"));
});
