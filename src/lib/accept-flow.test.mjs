// node --test src/lib/accept-flow.test.mjs — review of PR #169 (2026-11-21, round 4): the Build page's "Accept
// recommendations and build" from the click to the saved run, on the REAL routes (the in-memory Firestore) and the REAL
// engine (webapi.dispatch, with the room check signed as api/engine.py signs it). The page is a React component, so its
// click is put together here from the same helpers in the page's order (run/page.tsx acceptAndBuild, and runScheduler's
// scheduleAndSave); the last test pins that order in the page's source, so a change there fails here.
//   (a) Back on a question asked before anything is accepted (the exempt question, the clashing-letters question)
//       leaves nothing saved and builds nothing. The one question that comes after the accept (the TBA question, asked
//       by the build) builds nothing either, and the page says the decision just accepted stays saved.
//   (b) A room a colleague edits between the page's room check and the build is caught wherever the edit lands: before
//       the accept (the write refuses the check and the page checks again), before the engine runs (the build reads
//       the rooms again, so nobody new goes past the new seats) and before the save (the server refuses the run).
// Synthetic ids only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { camelKeys, snakeKeys } = await import("./wire-keys.ts");
const store = await import("./store.ts");
const S = await import("./room-decisions-store.ts");
const { acceptThenBuild, BuildBackedOut, checkRooms, confirmReleased, exemptAnswersForAccept, exemptRulesNow, roomsBeforeBuild } = await import("./build-schedule.ts");
const { buildInputs, datasetWithChoices, datasetWithRoomMoves, roomData } = await import("./build-choices.ts");
const { lockedStart } = await import("./build-schedule-seed.ts");
const { decisionWire } = await import("./room-decisions.ts");
const { lockedPairsOf } = await import("./preferences.ts");
const { roomConfirmedWire } = await import("./room-keep.ts");
const { placeTbaFor } = await import("./tba-question.ts");
const { SETTINGS_DEFAULTS } = await import("./types.ts");

const API = new URL("../app/api/", import.meta.url);
const decisionsRoute = await import(new URL("terms/[termId]/room-decisions/route.ts", API).href);
const roomsRoute = await import(new URL("terms/[termId]/rooms/route.ts", API).href);
const termRoute = await import(new URL("terms/[termId]/route.ts", API).href);
const runsRoute = await import(new URL("terms/[termId]/runs/route.ts", API).href);
const datasetsRoute = await import(new URL("terms/[termId]/datasets/route.ts", API).href);
const t1 = { termId: "t1" };
const { personalApprovedExemptionsRef, personalExemptionAnswersRef } = await import("./personal-exemptions.ts");
const editorUid = `uid-${fx.ED}`;
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));

// ---------- the engine, as /api/engine answers it (api/engine.py do_POST: dispatch, then the room check signed) ----------
const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python";
const OP = [
  "import json, sys",
  "from scheduler import audit_chain",
  "from scheduler.webapi import dispatch",
  "body = json.load(sys.stdin)",
  "result = dispatch(body)",
  "if body.get('op') == 'room_check':",
  "    result['verdict'] = audit_chain.sign_room_verdict(result['verdict'])",
  "print(json.dumps(result))",
].join("\n");
/** api.engine(op, body): snake_case on the wire, camelCase back. */
const engine = (op) => async (body) => {
  const out = spawnSync(python, ["-c", OP], { input: JSON.stringify({ op, ...snakeKeys(body) }), encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" }, maxBuffer: 1 << 26 });
  assert.equal(out.status, 0, out.stderr);
  return camelKeys(JSON.parse(out.stdout));
};

// ---------- the term ----------
const A = "95-703 A";
const MOVE = "95-703 A|MW|540|620|F|HBH1002"; // the decision that moves 95-703 A's MW meeting out of HBH 1002
const CELL = "MAM|93-801;93-802";

/** The fixture term (advisor-fixture.mjs) with rooms: 95-703 A (max 5) meets in HBH 1002, which has 2 seats, and three
 *  students are locked there, so the office's own rows put the room past its seats and the engine recommends moving
 *  the class to HBH 2000 (10 seats). 95-703 B has one seat. `exemptCell`: MAM's "93-801 or 93-802" with one student
 *  marked exempt from 93-801, so a build asks what that exemption means. `clash`: x00000003 is locked into 95-703 C
 *  and 95-891 A, which meet at once on Tuesday and Thursday, so a build asks before it releases one of them. `tba`: MAM
 *  needs 93-805, whose one section has no set time, so a build asks whether to place students in such classes. */
function world({ exemptCell = false, clash = false, tba = false } = {}) {
  const env = installTestFirestore();
  fx.seedWorld(env);
  const ds = fx.dataset();
  const sec = (course, section) => ds.sections.find((x) => x.course === course && x.section === section);
  Object.assign(sec("95-703", "A"), { capacity: 5, room: "HBH 1002", roomCapacity: 2 });
  sec("95-703", "B").capacity = 1;
  ds.rooms = [{ room: "HBH 1002", seats: 2 }, { room: "HBH 2000", seats: 10 }];
  if (exemptCell) {
    ds.sections.push({ course: "93-802", section: "A", title: "Cost Accounting", units: 12, mini: "F", meetings: [{ days: "F", start: 780, end: 960 }], capacity: 10, enrolled: 0 });
    ds.programs.find((p) => p.name === "MAM").coreCourses.push("93-802");
    ds.placementGroups = [{ id: "choice_MAM_0", courses: ["93-801", "93-802"], programs: ["MAM"] }];
    ds.exemptions = { x00000102: ["93-801"] };
    ds.placements = { x00000102: { "course_93-801": "EXEMPT" } };
  }
  if (tba) {
    ds.sections.push({ course: "93-805", section: "A", title: "Practicum", units: 6, mini: "F", meetings: [], capacity: 10, enrolled: 0 });
    ds.programs.find((p) => p.name === "MAM").coreCourses.push("93-805");
  }
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds) });
  let rows = fx.assignments().map((r) => (r[2] === A ? [r[0], r[1], r[2], true] : r));
  if (clash) rows = [...rows.filter((r) => r[0] !== "x00000003"), ["x00000003", "95-703", "95-703 C", true], ["x00000003", "95-891", "95-891 A", true]];
  env.seed("terms/t1/runs/r1/versions/v1", { ...env.db.read("terms/t1/runs/r1/versions/v1"), assignments: gz(rows) });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  return env;
}

const sent = (res) => {
  if (res.status < 200 || res.status > 299) throw new Error(res.json?.error ?? res.text);
  return res.json;
};
/** What the page reads and writes, through the real routes and store reads, as the signed-in editor (lib/api). */
const api = (env) => ({
  getChoices: () => store.getChoices("t1"),
  getRoomCaps: async () => sent(await fx.call(roomsRoute, "GET", { email: fx.ED, params: t1 }, env)),
  getTerm: async () => sent(await fx.call(termRoute, "GET", { email: fx.ED, params: t1 }, env)),
  createDataset: async (termId, body) => sent(await fx.call(datasetsRoute, "POST", { email: fx.ED, params: { termId }, body }, env)),
});
/** A colleague (an admin, on the Rooms page) gives a room other seats. */
const colleagueSets = async (env, room, seats) => sent(await fx.call(roomsRoute, "PATCH", { email: fx.ERIN, params: t1, body: { room, seats } }, env));

/** The Build page as it loaded: the checked dataset, the head version, the exempt answers on screen (the ones its room
 *  check ran on) and that room check (checkRooms, as the page's effect runs it). */
async function openPage(env) {
  const { dataset } = await store.getDataset("t1", "ds1");
  const head = await store.getVersion("t1", "r1", env.db.read("terms/t1/runs/r1").headVersionId);
  const page = { dataset, head, shownRules: { ...(env.db.read(personalExemptionAnswersRef("t1", editorUid).path)?.exemptRules ?? {}) } };
  return { ...page, check: await checkNow(env, page) };
}
const checkNow = (env, page) =>
  checkRooms({ term: { id: "t1", latestDatasetId: "ds1" }, dataset: page.dataset, head: page.head, keepLocks: true, seed: null, programs: [] }, { choices: api(env), engine: engine("room_check") });

/** The click on "Accept recommendations and build" (run/page.tsx acceptAndBuild). `press`: what the person answers in
 *  each dialog (a dialog nobody expects fails the test); `edit`: a colleague's change, made at that point of the flow.
 *  Answers which way it went, every step taken, the toasts, and the build's own outcome. */
async function click(env, page, { press = {}, edit = {} } = {}) {
  const steps = [];
  const toasts = [];
  const lib = api(env);
  const dialog = (name, words) => async (q) => {
    steps.push(`asked: ${name}`);
    if (!press[name]) assert.fail(`the ${words} question was not expected`);
    return press[name](q);
  };
  const askClashing = dialog("clashing", "clashing-letters");
  // the page's askExemptRules: exemptRulesNow with the term read fresh; an answer is saved to the term (PATCH)
  const askExemptRules = (onSaved) =>
    exemptRulesNow({
      termId: "t1",
      dataset: page.dataset,
      programs: [],
      read: lib,
      ask: dialog("exempt", "exempt"),
      save: async (answers) => {
        sent(await fx.call(termRoute, "PATCH", { email: fx.ED, params: t1, body: { exemptRules: answers } }, env));
        steps.push("saved: exempt answer");
        onSaved?.();
      },
    });

  /** runScheduler's scheduleAndSave: the exempt question, the picks' dataset, the rooms checked on this attempt's own
   *  request, the clashing-letters and TBA questions, the engine, then the run saved. */
  async function build({ confirmed }) {
    const again = await askExemptRules();
    if (again === "back") throw new BuildBackedOut();
    const { dataset, datasetId, roomDecisions, usePreferences } = await datasetWithChoices("t1", page.dataset, "ds1", lib, lockedPairsOf(page.head, true));
    const start = lockedStart({ seed: null, head: page.head, keepLocks: true, dataset, programs: [] });
    const request = { dataset, programs: [], locks: "keep", assignments: start.assignments, unplaced: start.unplaced, ...(roomDecisions.length ? { roomDecisions: roomDecisions.map(decisionWire) } : {}) };
    const rooms = await roomsBeforeBuild(engine("room_check"), { ...request, settings: {}, stamp: { termId: "t1", datasetId: "ds1", headVersionId: page.head.version.id, decisionsKey: null, roomsKey: null } }, { unsignedOk: true });
    await confirmReleased(start, dataset, confirmed ? undefined : askClashing);
    const placeTba = await placeTbaFor({ term: env.db.read("terms/t1"), dataset, programs: [], ask: dialog("tba", "TBA"), save: async () => void steps.push("saved: TBA answer") });
    if (placeTba === "back") throw new BuildBackedOut();
    const settings = { ...SETTINGS_DEFAULTS, placeTba, usePreferences };
    const result = await engine("schedule")({ ...request, settings, masterSeed: [], roomConfirmed: roomConfirmedWire(page.head.version.roomConfirmedAt) });
    await edit.beforeSave?.();
    const onRooms = await datasetWithRoomMoves("t1", { dataset, datasetId }, "ds1", result, lib);
    const saved = await fx.call(runsRoute, "POST", {
      email: fx.ED,
      params: t1,
      body: {
        kind: "engine", datasetId: onRooms.datasetId, settings: result.settings, programs: [], baseRunId: "r1", source: { runId: "r1", versionId: page.head.version.id },
        assignments: result.assignments, unplaced: result.unplaced, summary: result.summary, timingMs: result.timingMs, stoppedEarly: result.stoppedEarly ?? null,
        warnings: result.warnings.map((w) => w.slice(0, 500)), acknowledgedWarnings: [], ...roomData(result),
      },
    }, env);
    return { dataset: onRooms.dataset, rooms, result, saved };
  }

  let built = null;
  const out = await acceptThenBuild(page.check, {
    // the page's confirm: the exempt question, then the clashing-letters question on the rows the room check started from
    confirm: async () => {
      const { moved } = await exemptAnswersForAccept(page.shownRules, askExemptRules);
      const inputs = await buildInputs("t1", page.dataset, lib, lockedPairsOf(page.head, true));
      const start = lockedStart({ seed: null, head: page.head, keepLocks: true, dataset: inputs.dataset, programs: [] });
      await confirmReleased(start, inputs.dataset, askClashing);
      return moved;
    },
    accept: async (verdict, accept) => {
      await edit.beforeAccept?.();
      const saved = sent(await fx.call(decisionsRoute, "POST", { email: fx.ED, params: t1, body: { action: "accept", verdict, accept } }, env));
      steps.push("accepted");
      await edit.afterAccept?.();
      return saved;
    },
    fresh: async () => (steps.push("fresh check"), checkNow(env, page)),
    build: async (o) => {
      steps.push("build");
      try {
        built = await build(o);
      } catch (e) {
        built = { error: e }; // the page's runScheduler words a failure itself and never throws
      }
    },
    recheck: () => void steps.push("recheck"),
    toast: (t) => void toasts.push(t),
  });
  return { out, steps, toasts, built };
}

/** Everything a click could have saved: the term's exempt answers and room decisions, its head run and run count, and
 *  how many documents hold a run or a dataset. */
const savedState = (env) => {
  const term = env.db.read("terms/t1");
  return {
    exemptRules: env.db.read(personalExemptionAnswersRef("t1", editorUid).path)?.exemptRules ?? {},
    roomDecisions: Object.keys(term.roomDecisions ?? {}),
    headRunId: term.headRunId,
    runCounter: term.runCounter,
    runs: env.db.list("terms/t1/runs").length,
    datasets: env.db.list("terms/t1/datasets").length,
  };
};
/** Students in a section, and the seats of the room its (one) meeting is in, in the dataset a run was built on. */
const inSection = (rows, key) => rows.filter((r) => r[2] === key).map((r) => r[0]).sort();
const roomOf = (dataset, key) => {
  const s = dataset.sections.find((x) => `${x.course} ${x.section}` === key);
  return { room: s.meetings[0].room ?? s.room, seats: s.meetings[0].roomCapacity ?? s.roomCapacity };
};

test("the page's room check is the engine's own: HBH 1002 is past its seats on locked rows, and one move is recommended and signed", async () => {
  const env = world();
  const page = await openPage(env);
  assert.deepEqual(page.check.recommendations.map((r) => [r.id, r.fromRoom, r.fromSeats, r.toRoom, r.toSeats, r.students]), [[MOVE, "HBH 1002", 2, "HBH 2000", 10, 3]]);
  assert.equal(typeof page.check.verdict.sig, "string");
  // nothing interferes: the accept saves the decision and the build places a fourth student in the class's new room
  const before = savedState(env);
  const writes = env.db.writes;
  const { out, steps, toasts, built } = await click(env, page);
  assert.ok(env.db.writes > writes, "a click that goes through is counted in the store's writes (the Back tests rely on it)");
  assert.deepEqual([out, steps, toasts], ["built", ["accepted", "build"], []]);
  assert.equal(built.saved.status, 201, built.saved.text);
  assert.deepEqual(roomOf(built.dataset, A), { room: "HBH 2000", seats: 10 });
  assert.deepEqual(inSection(built.result.assignments, A), ["x00000001", "x00000002", "x00000003", "x00000101"]);
  assert.deepEqual(built.result.unplaced.filter((u) => u[1] === "95-703"), []);
  const after = savedState(env);
  assert.deepEqual(after.roomDecisions, [MOVE]);
  assert.equal(after.runCounter, before.runCounter + 1);
  assert.notEqual(after.headRunId, before.headRunId);
});

// ---------- (a) Back before anything is accepted ----------
test("(a) Back on the exempt question: no answer saved, no room decision saved, nothing built", async () => {
  const env = world({ exemptCell: true });
  const page = await openPage(env);
  assert.equal(page.check.recommendations.length, 1, "a recommendation is waiting to be accepted");
  const before = savedState(env);
  const writes = env.db.writes;
  let asked = null;
  const { out, steps, toasts, built } = await click(env, page, { press: { exempt: async (q) => ((asked = q), null) } }); // null: Back
  assert.equal(out, "backed_out");
  assert.deepEqual(steps, ["asked: exempt"], "the first question; nothing after it");
  assert.deepEqual(asked.cells.map((c) => [c.key, c.named]), [[CELL, [{ course: "93-801", count: 1 }]]]);
  assert.deepEqual([toasts, built], [[], null], "nothing to say, nothing built");
  assert.deepEqual(savedState(env), before);
  assert.equal(env.db.writes, writes, "not one write: no answer, no decision, no dataset, no run, no log entry");
  // the same click again asks again (nothing was remembered as answered), and an answer then goes all the way
  const again = await click(env, page, { press: { exempt: async () => ({ [CELL]: "first_only" }) } });
  assert.equal(again.out, "built");
  // the answer changed what the room check ran on, so the rooms were checked again before the accept
  assert.deepEqual(again.steps, ["asked: exempt", "saved: exempt answer", "fresh check", "accepted", "build"]);
  assert.equal(again.built.saved.status, 201, again.built.saved.text);
  assert.deepEqual(savedState(env).exemptRules, { [CELL]: "first_only" });
  // "Just the named course": the exempt student takes the other course of the cell
  assert.deepEqual(again.built.result.assignments.filter((r) => r[0] === "x00000102").map((r) => r[1]).sort(), ["93-802", "95-703"]);
});

test("(a) Back on the clashing-letters question: no room decision saved, nothing built", async () => {
  const env = world({ clash: true });
  const page = await openPage(env);
  assert.equal(page.check.recommendations.length, 1);
  const before = savedState(env);
  const writes = env.db.writes;
  let shown = null;
  const { out, steps, toasts, built } = await click(env, page, { press: { clashing: async (info) => ((shown = info), false) } }); // false: Back
  assert.equal(out, "backed_out");
  assert.deepEqual(steps, ["asked: clashing"]);
  assert.deepEqual([shown.source, shown.released.map((r) => r.andrewId)], ["head", ["x00000003"]], "the two locked rows that meet at once");
  assert.deepEqual([toasts, built], [[], null]);
  assert.deepEqual(savedState(env), before);
  assert.equal(env.db.writes, writes, "not one write");
  // Build, not Back: the decision is saved and the build runs without asking the same question twice
  const go = await click(env, page, { press: { clashing: async () => true } });
  assert.deepEqual([go.out, go.steps], ["built", ["asked: clashing", "accepted", "build"]]);
  assert.equal(go.built.saved.status, 201, go.built.saved.text);
});

test("(a) an exempt answer given, then Back on the next question: the answer stays (it is the term's), and nothing else is saved or built", async () => {
  const env = world({ exemptCell: true, clash: true });
  const page = await openPage(env);
  const before = savedState(env);
  const { out, steps, toasts, built } = await click(env, page, { press: { exempt: async () => ({ [CELL]: "whole" }), clashing: async () => false } });
  assert.equal(out, "backed_out");
  assert.deepEqual(steps, ["asked: exempt", "saved: exempt answer", "asked: clashing"]);
  assert.deepEqual([toasts, built], [[], null]);
  assert.deepEqual(savedState(env), { ...before, exemptRules: { [CELL]: "whole" } }, "the answer only: no room decision, no dataset, no run");
});

test("(a) Back on the TBA question, which the build asks after the accept: nothing is built, and the decision accepted stays, as the page says", async () => {
  const { backedOutAfterAccept } = await import("./build-schedule.ts");
  const env = world({ tba: true });
  const page = await openPage(env);
  const before = savedState(env);
  let asked = null;
  const { out, steps, toasts, built } = await click(env, page, { press: { tba: async (q) => ((asked = q), null) } }); // null: Back
  assert.deepEqual([out, steps], ["built", ["accepted", "build", "asked: tba"]], "the accept went through; the build is what stopped");
  assert.deepEqual(asked.classes, ["93-805 A"]);
  assert.ok(built.error instanceof BuildBackedOut, String(built.error));
  assert.deepEqual(toasts, [], "the accept itself has nothing to say; the page words the Back (below)");
  // no TBA answer, no dataset and no run were saved; the room decision was accepted before the question, and it stays
  assert.deepEqual(savedState(env), { ...before, roomDecisions: [MOVE] });
  assert.equal(env.db.read("terms/t1").settingsDefaults?.placeTba, undefined);
  // run/page.tsx words a Back after an accept with the count the accept saved (the pin is in build-schedule.test.mjs)
  assert.deepEqual(backedOutAfterAccept(1), { tone: "info", title: "Nothing was built", text: "You went back, so no schedule was built. 1 room decision was saved; build again when ready." });
});

// ---------- (b) a colleague edits a room between the room check and the build ----------
test("a signed room recommendation uses the same approved rule revision as the build", async () => {
  const env = world({ exemptCell: true });
  const activate = (proposalId) => env.seed(personalApprovedExemptionsRef("ws1", editorUid).path, {
    approvedExemptionRules: { [CELL]: { rule: "first_only", proposalId } },
  });
  activate("a".repeat(64));
  const older = await openPage(env);
  const proposalId = "b".repeat(64);
  activate(proposalId);
  const stale = await fx.call(decisionsRoute, "POST", { email: fx.ED, params: t1, body: {
    action: "accept", verdict: older.check.verdict, accept: [{ id: MOVE }],
  } }, env);
  assert.equal(stale.status, 409, stale.text);
  const current = { ...await openPage(env), shownRules: { [CELL]: "first_only" } };
  const { out, built } = await click(env, current);
  assert.equal(out, "built");
  assert.equal(built.saved.status, 201, built.saved.text);
  assert.deepEqual(built.dataset.exemptionApprovalIds, { [CELL]: proposalId });
  assert.ok(built.result.assignments.some(([student, course]) => student === "x00000102" && course === "93-802"));
});
test("(b) a room edited before the accept: the write refuses the check shown, nothing is saved or built, and the page checks again", async () => {
  // the colleague lowers the room the recommendation moves the class into, from 10 seats to 3 (the class needs 5); or
  // gives the room the class is in 4 seats, so it is no longer past them. Either way the check on screen is of rooms
  // that are no longer so
  for (const [room, seats, unfit] of [["HBH 2000", 3, [["HBH 1002", 3, 2, 5]]], ["HBH 1002", 4, []]]) {
    const env = world();
    const page = await openPage(env);
    const before = savedState(env);
    const { out, steps, toasts, built } = await click(env, page, { edit: { beforeAccept: () => colleagueSets(env, room, seats) } });
    assert.equal(out, "not_accepted", room);
    assert.deepEqual(steps, ["recheck"], "no decision saved, no build; the page checks the rooms again");
    assert.deepEqual(toasts, [{ tone: "bad", title: "The room recommendations were not accepted", text: S.STALE_CHECK }]);
    assert.equal(built, null);
    assert.deepEqual(savedState(env), before, room);
    // the check the page then runs is of the rooms as they are: the move is no longer offered
    const now = await checkNow(env, page);
    assert.deepEqual(now.recommendations, [], room);
    assert.deepEqual(now.unfitRooms.map((u) => [u.room, u.students, u.seats, u.seatsNeeded]), unfit, room);
  }
});

test("(b) a room edited after the accept, before the engine runs: the build reads the rooms again and nobody new goes past the new seats", async () => {
  const env = world();
  const page = await openPage(env);
  const { out, steps, built } = await click(env, page, { edit: { afterAccept: () => colleagueSets(env, "HBH 2000", 3) } });
  assert.deepEqual([out, steps], ["built", ["accepted", "build"]]);
  assert.deepEqual(savedState(env).roomDecisions, [MOVE], "the decision stays saved, as accepted");
  // the build's own room check, on the rooms as they are now: the decision no longer fits and no move is open
  assert.deepEqual(built.rooms.decisions.map((d) => [d.id, d.status]), [[MOVE, "no_fit"]]);
  assert.deepEqual(built.rooms.recommendations, []);
  // so the class is built where the files have it, and the engine adds no student past either room's seats: HBH 2000's
  // three seats are never filled with the four students the accepted move would have put there
  assert.deepEqual(roomOf(built.dataset, A), { room: "HBH 1002", seats: 2 });
  const inA = inSection(built.result.assignments, A);
  assert.ok(inA.length <= 2, `95-703 A holds ${inA.length} in a 2-seat room`);
  assert.ok(inA.every((aid) => page.head.assignments.some((r) => r[0] === aid && r[2] === A && r[3])), "only students who were locked there already");
  assert.ok(built.result.warnings.some((w) => w.startsWith("1 room decision(s) were not applied: 95-703 A (no longer fits; decide again).")), built.result.warnings.join(" | "));
  // students with no seat left are listed with the room's numbers, never seated past it
  const noSeat = built.result.unplaced.filter((u) => u[1] === "95-703");
  assert.ok(noSeat.length > 0 && noSeat.every((u) => u[2].startsWith("no seat: every section of 95-703 is full")), JSON.stringify(noSeat));
  assert.ok(noSeat.every((u) => u[2].includes("A full (2 / 2 in HBH 1002 (2 seats))")), JSON.stringify(noSeat));
  // and the server, holding the run to the seats at the commit, saves it
  assert.equal(built.saved.status, 201, built.saved.text);
});

test("(b) a room edited after the engine answered, before the save: the server refuses the run, so the students past the new seats are never saved", async () => {
  const env = world();
  const page = await openPage(env);
  const before = savedState(env);
  const { out, steps, built } = await click(env, page, { edit: { beforeSave: () => colleagueSets(env, "HBH 2000", 3) } });
  assert.deepEqual([out, steps], ["built", ["accepted", "build"]]); // the accept went through; the build is what failed
  // the engine built on the 10 seats it was given: four students in the class's new room
  assert.deepEqual(roomOf(built.dataset, A), { room: "HBH 2000", seats: 10 });
  assert.equal(inSection(built.result.assignments, A).length, 4);
  // the room has 3 seats now: the run is refused whole
  assert.equal(built.saved.status, 400, built.saved.text);
  assert.equal(built.saved.json.error, "This run's rooms don't match the term's: HBH 2000 has 3 seats in the term's files and on the Rooms page, not 10. Build again.");
  const after = savedState(env);
  assert.deepEqual([after.headRunId, after.runCounter, after.runs], [before.headRunId, before.runCounter, before.runs], "no run was saved");
  assert.deepEqual(after.roomDecisions, [MOVE], "the accepted decision stays, and the next build says it no longer fits");
});

test("the click above is the page's own: the same helpers in the same order (run/page.tsx)", () => {
  const page = readFileSync(new URL("../app/(app)/run/page.tsx", import.meta.url), "utf8");
  const flat = page.replace(/\/\/[^\n]*\n/g, "\n").replace(/\s+/g, " ");
  // acceptAndBuild: the exempt question, then the clashing-letters question, before anything is accepted
  assert.match(
    flat,
    /await acceptThenBuild\(check, \{ confirm: async \(\) => \{ const \{ moved, rules \} = await exemptAnswersForAccept\(shownRules, \(onSaved\) => askExemptRules\(dataset, undefined, onSaved\)\); const inputs = await buildInputs\(term\.id, dataset, undefined, lockedPairsOf\(head, keepLocks\)\); assertBuildExemptRules\(rules, inputs\.dataset\); const start = lockedStart\(\{[^}]*\}\); await confirmReleased\(start, inputs\.dataset, askClashingLetters\); return moved; \},/,
  );
  assert.match(flat, /accept: \(verdict, accept\) => api\.acceptRoomDecisions\(term\.id, verdict, accept\),/);
  assert.match(flat, /fresh: \(\) => checkRooms\(\{/);
  assert.match(flat, /recheck: \(\) => setRecheck\(\(n\) => n \+ 1\),/);
  // askExemptRules saves an answer to the term and tells the accept
  assert.match(flat, /const save = async \(answers: Record<string, string>\) => \{ await saveExemptRules\(answers\); onSaved\?\.\(\); \};/);
  assert.match(flat, /return exemptRulesNow\(\{ termId: term\.id, dataset: fromDs, programs: enginePrograms, read: api, ask: askExemptRule, save, signal, onTermRead:/);
  // scheduleAndSave: every step reads the term as it is at the build, in this order
  const order = [
    "const exemptAnswer = await askExemptRules(fromDs, stop.signal);",
    "await datasetWithChoices(term.id, fromDs, fromDatasetId, undefined, lockedPairsOf(base, keepLocks));",
    "const start = lockedStart({ seed, head: base, keepLocks, dataset: runDs, programs: enginePrograms });",
    "await roomsBeforeBuild(",
    "await confirmReleased(start, runDs, asked ? undefined : askClashingLetters);",
    "const placeTba = await placeTbaFor({",
    'const answer = await api.engine("schedule", { ...request, settings, ...keepPastRoom }, { signal: stop.signal, reportTermId: term.id });',
    "const onRooms = await datasetWithRoomMoves(term.id, { dataset: runDs, datasetId: runDatasetId }, fromDatasetId, answer);",
    "const saved = await api.createRun(term.id, {",
  ];
  let at = 0;
  for (const step of order) {
    const found = flat.indexOf(step, at);
    assert.ok(found >= 0, `not found, or out of order: ${step}`);
    at = found + step.length;
  }
});
