// node --test src/lib/seats-review.test.mjs — PR 4a.1 review (2026-11-10).
//   MAJOR 1: while the Rooms page's seats are being read, or can't be read, no page calls a room fine from the run's own
//   seats; every page agrees with the Dashboard (seats-now.ts: useRunData's dataset waits, Exports says "Room seats:
//   checking" / "unknown" and holds Mark final and its files, Results / Review / the Grid wait or say why).
//   MAJOR 2: the auto-filed copy's identity is ONE rule from the run's stored dataset plus the seats saved now
//   (rooms.ts runSeats), the same from Mark final (the Exports page's dataset, already lowered) and from "File this
//   run's outputs now" (the stored one), and a room lowered again makes a new copy.
//   minor 9: the Dashboard keeps what needs no room seat (students, the per-program table, unit targets) meanwhile.
// Pure, and the filing with stand-in server calls (auto-archive.ts RunFilingDeps; no Firebase). Synthetic ids only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { runDataSeats, roomSeatsCheck, seatsStatusOf, seatsUnreadable, seatsWait } = await import("./seats-now.ts");
const { runSeats, storedSeatsOf, withSavedSeatsLowered } = await import("./rooms.ts");
const { archiveRunOutputs, refileRunOutputs } = await import("./auto-archive.ts");
const { ApiError } = await import("./api.ts");
const { QUOTA_MESSAGE } = await import("./quota-text.ts");
const { overMaxFigure } = await import("./over-max.ts");

const src = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const tr = (start) => [{ days: "TR", start, end: start + 80, room: "", roomCapacity: 0 }];
/** The run's dataset as stored: 90-777 A1 in HBH 1202 with 60 seats, 40 enrolled elsewhere; A2 in HBH 1204 (60). */
function stored() {
  return {
    recordsMax: true,
    students: [{ andrewId: "x1", program: "MISM" }],
    programs: [{ name: "MISM", coreCourses: ["90-777"], coreUnitTarget: 12, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    exemptions: {},
    placements: {},
    placementGroups: [],
    softConstraints: [],
    sections: [
      { course: "90-777", section: "A1", title: "Room Rule", units: 6, mini: "F", capacity: 60, maxEnrollment: 60, enrolled: 40, room: "HBH 1202", roomCapacity: 60, meetings: tr(780) },
      { course: "90-777", section: "A2", title: "Room Rule", units: 6, mini: "F", capacity: 40, maxEnrollment: 40, enrolled: 0, room: "HBH 1204", roomCapacity: 60, meetings: tr(900) },
    ],
  };
}
const capsAt = (seats) => [{ key: "HBH1202", room: "HBH 1202", seats }];
const a1Seats = (ds) => ds.sections.find((s) => s.section === "A1").roomCapacity;
const rows = Array.from({ length: 6 }, (_, i) => [`x${i}`, "90-777", "90-777 A1", false]); // 40 + 6 = 46
const quota = new ApiError(QUOTA_MESSAGE, 503);
const roomEvents = (ds) => (ds ? overMaxFigure(ds.sections, rows, ds.recordsMax).over.filter((e) => e.kind === "room") : null);

test("MAJOR 1: the run data waits for the Rooms page's seats: no dataset while they load or can't be read, as the Dashboard", () => {
  const ds = stored();
  assert.equal(seatsStatusOf(null, null), "loading");
  assert.equal(seatsStatusOf(null, quota), "failed");
  assert.equal(seatsStatusOf([], null), "ready");
  assert.equal(seatsStatusOf(capsAt(45), quota), "ready", "a re-read that fails keeps the seats read before");
  // loading, and unreadable: no dataset to read a room from (the run's own 60 seats would call HBH 1202 fine)
  assert.deepEqual(runDataSeats(ds, null, null), { dataset: null, storedDataset: ds, seatsKey: "", status: "loading" });
  assert.deepEqual(runDataSeats(ds, null, quota), { dataset: null, storedDataset: ds, seatsKey: "", status: "failed" });
  // read: nothing saved, or the room lowered to 45
  assert.equal(runDataSeats(ds, [], null).dataset, ds);
  const read = runDataSeats(ds, capsAt(45), null);
  assert.deepEqual([read.status, a1Seats(read.dataset), read.seatsKey], ["ready", 45, "HBH1202=45"]);
  // every page agrees with the Dashboard in each state: both wait ("—", or the page waits), or both see 46 / 45
  const dashboard = (caps) => (caps ? withSavedSeatsLowered(ds, caps) : null); // (app)/page.tsx `ds`
  for (const [caps, error] of [[null, null], [null, quota], [null, new Error("offline")], [capsAt(45), null], [[], null]]) {
    assert.deepEqual(roomEvents(runDataSeats(ds, caps, error).dataset), roomEvents(dashboard(caps)), `caps ${JSON.stringify(caps)}`);
  }
  assert.deepEqual(roomEvents(read.dataset).map((e) => [e.room, e.load, e.capacity]), [["HBH 1202", 46, 45]]);
});

test("MAJOR 1: Exports' Room seats check says checking / unknown, and Mark final and its files wait, in the Dashboard's words", () => {
  const engine = { id: "over_room", status: "ok", title: "Room seats", detail: "No room holds more students than its seats." };
  assert.deepEqual(roomSeatsCheck(engine, "loading", null), { id: "over_room", status: "pending", title: "Room seats: checking", detail: "Reading the rooms' seats saved on the Rooms page…" });
  assert.deepEqual(roomSeatsCheck(engine, "failed", quota), {
    id: "over_room",
    status: "bad",
    title: "Room seats: unknown",
    detail: "The daily database limit was reached, so the rooms' seats can't be read until midnight Pacific. Whether a room is past its seats is checked once they can be read.",
  });
  assert.equal(roomSeatsCheck(engine, "failed", new Error("offline"), true).status, "warn", "a stored schedule lists it, never blocks on it");
  assert.equal(roomSeatsCheck(engine, "ready", null), engine, "once read, the engine's own (the page is keyed by the seats)");
  assert.equal(roomSeatsCheck({ ...engine, id: "over_capacity" }, "loading", null).status, "ok", "only the room check waits");
  assert.equal(seatsUnreadable(new Error("offline")), "The rooms' seats could not be read (offline)");
  // Mark final waits for them (a stored schedule is marked final as it was); so does every file made on the page
  assert.match(seatsWait("final", "loading", null), /^Checking the rooms' seats first/);
  // 2026-11-19 (build plan 8.2): it waits so the dialog can name each room, not because a room blocks Mark final
  assert.equal(seatsWait("final", "loading", null), "Checking the rooms' seats first, so Mark final can name any room past its seats.");
  assert.doesNotMatch(seatsWait("final", "loading", null), /can't be marked final/);
  assert.match(seatsWait("final", "failed", quota), /^The daily database limit was reached, .*Mark this run final once they can be read\.$/);
  assert.equal(seatsWait("final", "failed", quota, true), null);
  assert.equal(seatsWait("final", "ready", null), null);
  assert.match(seatsWait("files", "failed", quota), /no file is made from the run's own seats/);
  assert.match(seatsWait("files", "loading", null), /still being read/);
  assert.equal(seatsWait("files", "ready", null), null);
  // the Dashboard's line is the same words (seatsUnreadable)
  const dashboard = src("../app/(app)/page.tsx");
  assert.match(dashboard, /\$\{seatsUnreadable\(capsNow\.error\)\}; the room and section-max figures show — and the problem lists wait for them\./);
});

test("MAJOR 1: the pages read it: useRunData waits, RunGate (Results, Review's #fix-room, the Grid) waits or says why, Exports holds", () => {
  const provider = src("../components/AppProvider.tsx");
  assert.match(provider, /const seats = useMemo\(\(\) => runDataSeats\(stored, caps\.caps, caps\.error, caps\.sheet\), \[stored, caps\.caps, caps\.error, caps\.sheet\]\);/);
  assert.match(provider, /dataset: seats\.dataset,\n/);
  assert.match(provider, /seats: \{ status: seats\.status, error: caps\.error, retry: caps\.retry \},/);
  assert.doesNotMatch(provider, /runSeats\(/, "no page gets the run's own seats as if they were read");
  const gate = src("../app/(app)/results/shared.tsx");
  assert.match(gate, /if \(run && version && !dataset && state\.seats\.status === "failed"\)/);
  assert.match(gate, /\{seatsUnreadable\(state\.seats\.error\)\}\. This page waits for them/);
  assert.match(gate, /<Button size="sm" onClick=\{state\.seats\.retry\}>/);
  assert.match(gate, /run && version \? "Reading the rooms' seats…" : "Loading the run…"/);
  // Review's fix-room view is worked out inside the gate, on the dataset with the seats read
  const review = src("../app/(app)/review/page.tsx");
  assert.match(review, /<RunGate state=\{state\}>\{\(d\) => <Review \{\.\.\.d\} ctl=\{ctl\} onList=\{onList\} \/>\}<\/RunGate>/);
  assert.match(review, /overMaxFigure\(dataset\.sections, version\.assignments, dataset\.recordsMax\)/);
  // Exports: the run with its own seats only for what needs none, the check and Mark final and the files held
  const exports = src("../app/(app)/exports/page.tsx");
  assert.match(exports, /const shown = dataset \?\? storedDataset;/);
  assert.match(exports, /if \(c\.id === "over_room" && seats\.status !== "ready"\) return roomSeatsCheck\(c, seats\.status, seats\.error, stored\);/);
  assert.equal(exports.match(/if \(filesWait\) throw new Error\(filesWait\);/g)?.length, 2, "one file, and every program's file");
  assert.match(exports, /: finalWait\n\s+\? finalWait\n\s+: bad\.length/);
  assert.match(exports, /hold=\{filesWait\}/);
  assert.match(exports, /c\.status === "ok" \|\| seats\.status !== "ready" \? undefined : \(/, "no room's fix linked from a stale check");
  assert.match(src("../app/(app)/exports/ProgramMessage.tsx"), /if \(hold\) throw new Error\(hold\);/);
});

test("MAJOR 2: one rule from the stored dataset and the seats now, whichever dataset the caller holds", () => {
  const ds = stored();
  const lowered = runSeats(ds, capsAt(45));
  assert.deepEqual([a1Seats(lowered.dataset), lowered.key], [45, "HBH1202=45"]);
  assert.equal(storedSeatsOf(lowered.dataset), ds);
  // the Exports page holds the lowered dataset at Mark final: the same seats and the same key as from the stored one
  assert.deepEqual(runSeats(lowered.dataset, capsAt(45)), lowered);
  // a room lowered again, and a capacity raised since: always from the stored 60
  assert.deepEqual([a1Seats(runSeats(lowered.dataset, capsAt(40)).dataset), runSeats(lowered.dataset, capsAt(40)).key], [40, "HBH1202=40"]);
  assert.deepEqual([a1Seats(runSeats(lowered.dataset, capsAt(55)).dataset), runSeats(lowered.dataset, capsAt(55)).key], [55, "HBH1202=55"]);
  assert.deepEqual(runSeats(lowered.dataset, capsAt(70)), { dataset: ds, key: "" }, "raised past the run's own: the run's own");
  assert.deepEqual(runSeats(lowered.dataset, []), { dataset: ds, key: "" });
});

/** The server as the filing sees it (auto-archive.ts RunFilingDeps): the seats saved now, the stored run, and what was
 *  sent to the engine and filed. */
function server(seats) {
  const caps = { now: seats };
  const calls = { engine: [], uploads: [], reports: [], advisor: [] };
  const run = { id: "r1", number: 3, datasetId: "ds1", headVersionId: "v5", status: "final", practice: false, settings: {}, programs: ["MISM"] };
  const deps = {
    getRoomCaps: async () => ({ roomCaps: caps.now === null ? [] : capsAt(caps.now), sectionMax: [], sectionRoom: [], roomSheet: null }),
    engine: async (_op, body) => {
      calls.engine.push(body);
      return { file: { name: body.file, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", data: Buffer.from(`${body.file}:${a1Seats(body.dataset)}`).toString("base64") } };
    },
    uploadFile: async (body) => {
      calls.uploads.push(body);
      return { file: { id: `f${calls.uploads.length}`, ...body } };
    },
    reportFilingFailure: async (body) => void calls.reports.push(body),
    fileAdvisorWorkbooks: async (_t, _r, programs) => {
      calls.advisor.push(programs);
      return { files: [] };
    },
    getRun: async () => ({ run }),
    getVersion: async () => ({ version: { id: "v5", number: 5 }, assignments: rows, unplaced: [] }),
    getDataset: async () => ({ dataset: stored() }),
  };
  return { caps, calls, deps, run };
}
const TERM = { id: "t1", year: 2027, name: "Fall 2027", dataMode: "real", workspaceId: "ws1" };
/** Exports' Mark final (the page's dataset, read with the seats on screen) and Files' "File this run's outputs now". */
const markFinal = (s, pageDataset) =>
  archiveRunOutputs(
    {
      term: TERM,
      dataset: pageDataset,
      runId: "r1",
      versionId: "v5",
      assignments: rows,
      unplaced: [],
      settings: {},
      programs: ["MISM"],
      datasetId: "ds1",
      runMeta: { term: TERM.name, number: 3, version: 5, status: "final", practice: false, dataMode: "real" },
    },
    s.deps,
  );
const fileNow = (s) => refileRunOutputs({ term: TERM, runId: "r1" }, s.deps);
const identities = (calls) => Object.fromEntries(calls.uploads.map((u) => [u.kind, u.inputHash]));

test("MAJOR 2: Mark final from Exports and 'File this run's outputs now' file the same output under the same identity", async () => {
  // HBH 1202 lowered to 50 on the Rooms page (46 in it: within its seats, so the run can be marked final); the Exports
  // page holds the run read with it
  const page = runSeats(stored(), capsAt(50)).dataset;
  const a = server(50);
  await markFinal(a, page);
  const b = server(50);
  await fileNow(b);
  assert.deepEqual([a.calls.reports, b.calls.reports], [[], []], "nothing failed");
  assert.ok(a.calls.uploads.length >= 5, "the school-wide exports and the cheat sheet were filed");
  assert.deepEqual(identities(a.calls), identities(b.calls), "one identity for one output");
  assert.ok(Object.values(identities(a.calls)).every(Boolean));
  for (const call of [...a.calls.engine, ...b.calls.engine]) assert.equal(a1Seats(call.dataset), 50, "every file made with the seats now");
  // the run's own seats (nothing saved) is another identity: a room lowered since is never answered "unchanged"
  const own = server(null);
  await fileNow(own);
  for (const [kind, hash] of Object.entries(identities(own.calls))) assert.notEqual(hash, identities(a.calls)[kind], kind);
});

test("MAJOR 2: Mark final, Undo final, a room lowered again (still within its seats), Mark final again: a new copy, never the old one", async () => {
  const first = server(55);
  await markFinal(first, runSeats(stored(), capsAt(55)).dataset);
  // Undo final, then HBH 1202 lowered to 50: 46 in it, still within its seats, so it is marked final again
  const page = runSeats(runSeats(stored(), capsAt(55)).dataset, capsAt(50)).dataset; // the page's dataset re-read
  assert.deepEqual(roomEvents(page), []);
  const second = server(50);
  await markFinal(second, page);
  for (const [kind, hash] of Object.entries(identities(second.calls))) assert.notEqual(hash, identities(first.calls)[kind], `${kind}: a new copy`);
  for (const call of second.calls.engine) assert.equal(a1Seats(call.dataset), 50);
  // and File now on the same seats answers with that new copy's identity
  const again = server(50);
  await fileNow(again);
  assert.deepEqual(identities(again.calls), identities(second.calls));
});

test("minor 9: the Dashboard keeps what needs no room seat while the seats are unknown; only the seat figures show —", () => {
  const page = src("../app/(app)/page.tsx");
  assert.match(page, /const base = stored;/);
  // the students, each program's students, conflicts and requests to place, and unit targets: the run's own dataset
  for (const re of [
    /for \(const st of base\?\.students \?\? \[\]\) byProgram\.set\(st\.program/,
    /const programOf = new Map\(base\?\.students\.map/,
    /const sections = new Map\(base\?\.sections\.map/,
    /const students = base\?\.students\.length \?\? sum\?\.students \?\? 0;/,
    /value=\{base \|\| sum \? n\(students\) : "—"\}/,
    /render: \(p\) => \(base \? n\(byProgram\.get\(p\) \?\? 0\) : "—"\)/,
    /const unitDs = base && !head \? withUnitTargets\(base, term\.unitTargets\) : base;/,
  ]) assert.match(page, re);
  assert.doesNotMatch(page, /ds\?\.students/, "no per-program figure waits for the seats");
  // the room and section-max figures and the problem lists still wait for them ("—"), as the line says
  assert.match(page, /const figure = head && ds \? overMaxFigure\(ds\.sections, head\.assignments, ds\.recordsMax\) : null;/);
  assert.match(page, /head && ds\n\s+\? groupProblems\(\{\n\s+dataset: ds,/);
});
