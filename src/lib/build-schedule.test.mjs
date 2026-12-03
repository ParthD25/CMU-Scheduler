// node --test src/lib/build-schedule.test.mjs
// Round 10 (L2): also the Stop: a build stopped before (or as) the engine answers saves no run, sends no note and files
// nothing, with the real buildAndSaveRun and fake calls (its deps, like datasetWithChoices' deps).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import "./ts-resolve.mjs";
import { engineProgramsArg, programSkipNotes, programsReadyToRun } from "./build-schedule-defaults.ts";

const ds = (programs, students) => ({
  v: 1,
  sections: [],
  programs,
  students,
  exemptions: {},
});

describe("programsReadyToRun", () => {
  test("keeps programs with students and cores; skips empty", () => {
    const dataset = ds(
      [
        { name: "MISM", coreCourses: ["95-703"], coreUnitTarget: 24, electiveUnits: 12, advisorEmails: "", directorEmails: "" },
        { name: "Empty", coreCourses: ["95-701"], coreUnitTarget: 24, electiveUnits: 12, advisorEmails: "", directorEmails: "" },
        { name: "NoCores", coreCourses: [], coreUnitTarget: 24, electiveUnits: 12, advisorEmails: "", directorEmails: "" },
      ],
      [
        { andrewId: "x11111111", program: "MISM" },
        { andrewId: "x22222222", program: "NoCores" },
      ],
    );
    assert.deepEqual(programsReadyToRun(dataset, []), ["MISM"]);
  });

  test("schedules every uploaded program, ignoring a leftover pilot filter", () => {
    const dataset = ds(
      [
        { name: "A", coreCourses: ["1"], coreUnitTarget: 24, electiveUnits: 12, advisorEmails: "", directorEmails: "" },
        { name: "B", coreCourses: ["2"], coreUnitTarget: 24, electiveUnits: 12, advisorEmails: "", directorEmails: "" },
      ],
      [
        { andrewId: "x11111111", program: "A" },
        { andrewId: "x22222222", program: "B" },
      ],
    );
    assert.deepEqual(programsReadyToRun(dataset, ["B"]), ["A", "B"]);
    assert.deepEqual(programsReadyToRun(dataset, []), ["A", "B"]);
  });
});

describe("programSkipNotes", () => {
  test("says 0 students or no core courses in plain English", () => {
    const dataset = ds(
      [
        { name: "MSPPM", coreCourses: ["90-707"], coreUnitTarget: 24, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
        { name: "BIDA", coreCourses: [], coreUnitTarget: 24, electiveUnits: 0, advisorEmails: "", directorEmails: "" },
      ],
      [{ andrewId: "x11111111", program: "BIDA" }],
    );
    assert.deepEqual(programSkipNotes(dataset), ["MSPPM: 0 students in this file", "BIDA: no core courses found"]);
  });
});

describe("engineProgramsArg", () => {
  test("returns [] when every dataset program is selected", () => {
    assert.deepEqual(engineProgramsArg(["A", "B"], ["B", "A"]), []);
  });

  test("returns the subset when some programs are skipped", () => {
    assert.deepEqual(engineProgramsArg(["A", "B", "C"], ["A", "B"]), ["A", "B"]);
  });
});

// round 10 stream L
const api = await import("./api.ts");
const { BUILD_STAGE, SAVE_STAGE, STOPPED_TOAST, buildAndSaveRun } = await import("./build-schedule.ts");

const TERM = { id: "t1", name: "Fall 2027", status: "open", programsInScope: [], settingsDefaults: {}, headRunId: null, headRun: null, dataMode: "test" };
const DATASET = ds(
  [{ name: "BIDA", coreCourses: ["95-703"], coreUnitTarget: 12, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
  [{ andrewId: "x00000001", program: "BIDA" }],
);
const SUMMARY = { students: 1, assignments: 1, hardConflicts: 0, unplaced: 0, maxSectionSpread: 0, overCapacitySections: 0, studentsWithLongDays: 0, meanMiniImbalanceUnits: 0 };
const RESULT = { assignments: [["x00000001", "95-703", "95-703 A", false]], unplaced: [], summary: SUMMARY, warnings: [], settings: {}, timings: {}, timingMs: 12, practice: true, stoppedEarly: "improve" };
const RUN = { id: "r4", number: 4, status: "test", practice: true, summary: SUMMARY };
const CLEAN_CHECK = { decisions: [], recommendations: [], unfitRooms: [], problems: [], verdict: {} };

/** Fake calls for one build, and what each was asked. `engine` is the engine's stand-in (the request's signal in its
 *  second argument, as api.engine takes it). */
function world(engine = async () => RESULT, stored = {}, roomCheck = async () => CLEAN_CHECK) {
  const seen = { choices: 0, engine: 0, createRun: [], toasts: [], archive: [], stages: [], datasetReads: [], roomChecks: [], engineBodies: [], marks: [] };
  const deps = {
    choices: {
      getChoices: async () => (seen.choices++, { items: [], decisions: [] }),
      createDataset: async () => ({ datasetId: "dX" }),
      getRoomCaps: async () => ({ roomCaps: [] }),
      getTerm: async () => ({ term: {} }),
    },
    engine: (body, opts) => (seen.engine++, seen.engineBodies.push(body), engine(body, opts)),
    roomCheck: (body, opts) => (seen.roomChecks.push(body), roomCheck(body, opts)),
    createRun: async (_t, body) => (seen.createRun.push(body), { run: RUN, version: { id: "v1", number: 1 } }),
    // 2026-11-06: the dataset's meta as GET …/datasets/{id} answers it, with the Master seed stored at its upload
    getDataset: async (t, id) => (seen.datasetReads.push([t, id]), { ...stored }),
    toast: (t) => void seen.toasts.push(t),
    archive: async (o) => void seen.archive.push(o),
    // 2026-11-20: the mark that starts the check after a build on Review results
    markCheck: (termId, runId) => void seen.marks.push([termId, runId]),
  };
  return { seen, deps };
}
const build = (deps, seen, signal) => buildAndSaveRun({ term: TERM, dataset: DATASET, datasetId: "d1", signal, onStage: (st) => seen.stages.push(st) }, deps);
/** The engine as api.engine behaves with a signal: it answers only when `answer` is called, and a Stop ends it at once
 *  with ApiError code "aborted". */
function slowEngine() {
  let started;
  const ready = new Promise((r) => (started = r));
  const engine = (_body, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(api.abortedError(signal.reason, signal)), { once: true });
      started();
    });
  return { engine, ready };
}
const nothingSaved = (seen) => {
  assert.deepEqual(seen.createRun, [], "no run is saved");
  assert.deepEqual(seen.marks, [], "no check after a build is marked");
  assert.deepEqual(seen.archive, [], "nothing is filed");
  assert.deepEqual(seen.toasts, [STOPPED_TOAST]);
  assert.ok(!seen.stages.includes(SAVE_STAGE), "it never reached saving");
};

describe("round 10 (L2): Stop on Build", () => {
  test("a Stop while the engine works ends the call at once and saves nothing", async () => {
    const stop = new AbortController();
    const { engine, ready } = slowEngine();
    const { seen, deps } = world(engine);
    const running = build(deps, seen, stop.signal);
    await ready;
    assert.deepEqual(seen.stages, [BUILD_STAGE], "the Stop is offered while it builds");
    stop.abort();
    await assert.rejects(running, (e) => api.stopped(e) && e.message === "Stopped.");
    nothingSaved(seen);
  });

  test("a Stop that lands as the engine answers still saves nothing", async () => {
    const stop = new AbortController();
    const { seen, deps } = world(async () => (stop.abort(), RESULT));
    await assert.rejects(build(deps, seen, stop.signal), (e) => api.stopped(e));
    assert.equal(seen.engine, 1);
    nothingSaved(seen);
  });

  test("stopped before it starts: no picks' dataset, no engine call", async () => {
    const stop = new AbortController();
    stop.abort();
    const { seen, deps } = world();
    await assert.rejects(build(deps, seen, stop.signal), (e) => api.stopped(e));
    assert.deepEqual([seen.choices, seen.engine], [0, 0]);
    nothingSaved(seen);
  });

  test("not stopped: saved once with the engine's stoppedEarly, then the built note and the filing", async () => {
    const stop = new AbortController();
    const { seen, deps } = world();
    const out = await build(deps, seen, stop.signal);
    assert.equal(out.run.number, 4);
    assert.equal(seen.createRun.length, 1);
    assert.equal(seen.createRun[0].stoppedEarly, "improve", "L1: the stage goes with the run");
    assert.deepEqual(seen.stages, [BUILD_STAGE, SAVE_STAGE]);
    assert.equal(seen.toasts[0].title, "Run #4 built");
    assert.equal(seen.archive.length, 1);
    assert.deepEqual(seen.marks, [[TERM.id, "r4"]], "2026-11-20: Review results checks this run once");
    stop.abort(); // too late: the run is saved, and nothing undoes it
    assert.equal(seen.createRun.length, 1);
  });

  test("a failure that is not a Stop still says the build failed", async () => {
    const { seen, deps } = world(async () => {
      throw new api.ApiError("The scheduling engine ran out of time before it answered, so nothing came back. Try again in a moment.", 504);
    });
    await assert.rejects(build(deps, seen, new AbortController().signal), (e) => e.status === 504);
    assert.deepEqual(seen.createRun, []);
    assert.deepEqual(seen.marks, [], "a failed build marks no check");
    assert.equal(seen.toasts[0].title, "Build failed");
  });

  test("the toast's words, and no seconds anywhere in them", () => {
    // round 10 integration: the run is what wasn't saved; on Upload the checked dataset already was, and stays
    assert.equal(STOPPED_TOAST.title, "Stopped. No run was saved.");
    assert.doesNotMatch(`${STOPPED_TOAST.title} ${STOPPED_TOAST.text}`, /[Nn]othing was saved/);
    assert.doesNotMatch(`${STOPPED_TOAST.title} ${STOPPED_TOAST.text}`, /\d/);
  });

  test("the three build pages offer Stop while the engine works only, and a Stop is no error", () => {
    const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
    const status = read("../components/BuildStatus.tsx");
    assert.match(status, /if \(!onStop\) return line;/, "BuildStatus shows Stop only when the page gives one");
    const dash = read("../app/(app)/page.tsx");
    assert.match(dash, /signal: stopRef\.current\?\.signal,\s+onStage: \(now\) => setStoppable\(now === BUILD_STAGE\),/);
    assert.match(dash, /onStop=\{stoppable \? \(\) => stopRef\.current\?\.abort\(\) : null\}/);
    // a Stop or Back on the clashing-letters question is quiet; anything else is the error (the Builder's decision 1)
    assert.match(dash, /if \(api\.stopped\(e\) \|\| e instanceof BuildBackedOut\) \{[\s\S]*?\} else setError/);
    const upload = read("../app/(app)/upload/page.tsx");
    assert.match(upload, /onStage: stage, signal: stopRef\.current\?\.signal \}\)/);
    assert.match(upload, /onStop=\{buildStage === BUILD_STAGE \? \(\) => stopRef\.current\?\.abort\(\) : null\}/);
    assert.match(upload, /if \(api\.stopped\(e\) \|\| e instanceof BuildBackedOut\) \{[\s\S]*?\} else setError\(message\(e\)\);/);
    const run = read("../app/(app)/run/page.tsx");
    // 2026-11-20: the body also carries the rows a room past its seats keeps (room-keep.ts)
    assert.match(run, /api\.engine\("schedule", \{ \.\.\.request, settings, \.\.\.keepPastRoom \}, \{ signal: stop\.signal, reportTermId: term\.id \}\);\s+throwIfStopped\(stop\.signal\); \/\/ a Stop that landed as the engine answered/);
    // Codex review (#144): each attempt (a retry from a newer upload included) checks its own rooms with the same Stop,
    // before the clashing-letters question and the engine
    assert.match(run, /await roomsBeforeBuild\([\s\S]*?\{ signal: stop\.signal, unsignedOk: true \},\s+\);\s+await confirmReleased\(start, runDs/);
    // and a recommendation found there builds nothing, quietly: the page's words, a fresh check, back to idle (never
    // "Build failed")
    assert.match(
      run,
      /if \(e instanceof RoomRecommendationsOpen\) \{[\s\S]*?showToast\(roomRecommendationsToast\(e, "build", opts\.accepted\)\);\s+setRecheck\(\(n\) => n \+ 1\);\s+setPhase\(\{ kind: "idle" \}\);\s+return;\s+\}\s+\/\/ EGM review \(2026-11-11\): the accept before this build/,
    );
    assert.match(run, /\{!r && \(\s+<Button size="sm" icon=\{CircleStop\} onClick=\{\(\) => stopRef\.current\?\.abort\(\)\}>/, "only before the engine answers");
    // round 10 review: the G01 rebuild (a newer upload saved meanwhile) clears the first answer, so Stop shows again
    // for its engine call
    assert.match(
      run,
      /if \(!latest \|\| latest === datasetId\) throw e;\s+(\/\/[^\n]*\n\s+)+result = undefined;\s+setPhase\(\{ kind: "run" \}\);[\s\S]*?built = await scheduleAndSave\(freshData\.dataset, latest,/,
    );
    // 2026-11-06: Back on the clashing-letters question (BuildBackedOut) ends the build like a Stop, without the toast;
    // review (2026-11-21): unless an accept saved room decisions first, then the toast says they stay
    assert.match(run, /if \(api\.stopped\(e\) \|\| e instanceof BuildBackedOut\) \{\s+\/\/ round 10 \(L2\)[^\n]*\n(\s+\/\/[^\n]*\n)*\s+if \(api\.stopped\(e\)\) reportBuildStopped\(\);\s+(\/\/[^\n]*\n\s+)?else if \(opts\.accepted\) showToast\(backedOutAfterAccept\(opts\.accepted\)!\);\s+setPhase\(\{ kind: "idle" \}\);\s+return;/);
  });
});

// 2026-11-05 (the Builder's decision 1): a build never saves a Monday-to-Thursday clash. Two kept Master letters of
// one student that meet at once are a question before the engine runs (Build / Back), one side is left to the
// scheduler, a released row the engine cannot place is in needs attention with the clash named, and a result that
// still clashed would be refused: there is no "Save anyway" and no allowConflicts in the body.
const { BuildBackedOut, clashingResultMessage } = await import("./build-schedule.ts");
const { SheetQuestionsPendingError } = await import("./build-choices.ts");
const W = { days: "W", start: 930, end: 1010 };
const CLASH_DS = {
  v: 1,
  sections: [
    { course: "A", section: "1", title: "", units: 12, mini: "F", meetings: [W], capacity: 0, enrolled: 0 },
    { course: "A", section: "2", title: "", units: 12, mini: "F", meetings: [{ days: "M", start: 600, end: 680 }], capacity: 0, enrolled: 0 },
    { course: "B", section: "1", title: "", units: 12, mini: "F", meetings: [W], capacity: 0, enrolled: 0 },
  ],
  programs: [{ name: "BIDA", coreCourses: ["A", "B"], coreUnitTarget: 24, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
  students: [{ andrewId: "x00000001", program: "BIDA" }],
  exemptions: {},
};
const SEED = { rows: [["x00000001", "A", "A 1"], ["x00000001", "B", "B 1"]] };
const RELEASED_LINE = "1 student: A 1 was left to the scheduler instead of locked because it clashed with B 1 (both meet W 3:30 PM–4:50 PM)";
const answer = (assignments, unplaced = [], extra = {}) => ({
  ...RESULT,
  assignments,
  unplaced,
  suggestFix: unplaced.map(() => ({ kind: "none", text: "" })),
  summary: { ...SUMMARY, assignments: assignments.length, unplaced: unplaced.length },
  stoppedEarly: null,
  ...extra,
});
/** A build from the Master letters A 1 and B 1 (a clash); `ask` answers the clashing-letters question. */
function seededBuild(engineAnswer, ask, extra = {}) {
  const { seen, deps } = world(engineAnswer);
  seen.asked = [];
  const onClashingLetters = async (info) => (seen.asked.push(info), ask(info));
  const run = buildAndSaveRun({ term: TERM, dataset: CLASH_DS, datasetId: "d1", seed: SEED, onClashingLetters, onStage: (st) => seen.stages.push(st), ...extra }, deps);
  return { seen, run };
}

describe("the Builder's decision 1: clashing locked letters, no Save anyway", () => {
  test("the page is asked before the engine runs; Back builds nothing, saves nothing and says nothing", async () => {
    const { seen, run } = seededBuild(async () => answer([]), () => false);
    await assert.rejects(run, (e) => e instanceof BuildBackedOut);
    assert.equal(seen.asked.length, 1);
    const info = seen.asked[0];
    assert.equal(info.source, "master");
    assert.deepEqual(info.released.map((r) => [r.andrewId, r.from, r.clashWith, r.fits]), [["x00000001", "A 1", "B 1", true]]);
    assert.equal(info.released[0].alternates, "Sections of A that fit this student's week: 1 → 2 (W → M, different time).");
    assert.deepEqual([seen.engine, seen.createRun, seen.archive, seen.toasts, seen.stages], [0, [], [], [], []]);
  });

  test("Build: the engine gets the released letter still locked (it releases the same row itself), the run is saved without allowConflicts and its warnings say what was released", async () => {
    let body;
    const { seen, run } = seededBuild(async (b) => ((body = b), answer([["x00000001", "A", "A 2", false], ["x00000001", "B", "B 1", true]], [], { keptLocked: 1 })), () => true);
    const out = await run;
    assert.equal(out.run.number, 4);
    // round 8 (review, 2026-11-23): both sides go locked; the engine releases the same side by the same rule
    // (engine.clashing_locks_to_release) and asks for it as a request of its own course (build-schedule-seed.ts
    // lockedStart). Sent unlocked, a released elective was neither placed nor listed
    assert.deepEqual(body.assignments, [["x00000001", "A", "A 1", true], ["x00000001", "B", "B 1", true]], "both sides locked: the engine releases one");
    assert.equal(body.locks, "keep");
    assert.equal(seen.createRun.length, 1);
    const saved = seen.createRun[0];
    assert.ok(!("allowConflicts" in saved), "no allowConflicts in the body, ever");
    assert.deepEqual(saved.seededFromMaster, { kept: 1, unknown: 0, notInDataset: 0 });
    assert.ok(saved.warnings.includes(RELEASED_LINE), saved.warnings.join("\n"));
    assert.ok(saved.warnings.every((w) => !/inside the kept placements|Save anyway/.test(w)));
    assert.equal(saved.unplaced.length, 0);
    assert.deepEqual(seen.stages, [BUILD_STAGE, SAVE_STAGE]);
    assert.equal(seen.toasts[0].title, "Run #4 built");
    assert.match(seen.toasts[0].text, / · 1 kept from the Master sheet$/);
  });

  test("a released letter the engine could not place is in needs attention with the clash and the alternates named, never a locked clash", async () => {
    const reason = "none of the 2 sections fit around this student's other courses — 1 blocked by B 1 (locked); 2 full (20 / 20)";
    const { seen, run } = seededBuild(async () => answer([["x00000001", "B", "B 1", true]], [["x00000001", "A", reason]]), () => true);
    await run;
    const saved = seen.createRun[0];
    assert.deepEqual(saved.assignments, [["x00000001", "B", "B 1", true]], "A 1 is not put back");
    assert.equal(saved.unplaced.length, 1);
    assert.equal(
      saved.unplaced[0][2],
      `A 1 from the Master sheet clashed with B 1 (both meet W 3:30 PM–4:50 PM) and was not kept; ${reason}. Sections of A that fit this student's week: 2 (M 10:00AM-11:20AM).`,
    );
    assert.ok(saved.warnings.includes(RELEASED_LINE));
    assert.ok(saved.warnings.includes("1 released placement could not be placed in another section and is in needs attention, with the sections that fit named"), saved.warnings.join("\n"));
    assert.equal(seen.toasts[0].title, "Run #4 built");
  });

  test("review of #170: a released letter that came back as \"requirement not met\" is saved with the clash and the engine's facts only: no section named, and no warning that says sections are named", async () => {
    // the engine's own words for a requirement its last step lists (scheduler/engine.py unmet_reason): facts, no advice.
    // A 2 fits this student's week (the test above names it), and on this row it is not named: Review may refuse it
    const reason = "requirement not met: this student still needs A or C, and the build added no course for it. A is an alternative to D, which the student already takes, so it would be a second course of one requirement.";
    const { seen, run } = seededBuild(async () => answer([["x00000001", "B", "B 1", true]], [["x00000001", "A", reason]]), () => true);
    await run;
    const saved = seen.createRun[0];
    assert.deepEqual(saved.assignments, [["x00000001", "B", "B 1", true]], "A 1 is not put back");
    assert.deepEqual(saved.unplaced, [["x00000001", "A", `A 1 from the Master sheet clashed with B 1 (both meet W 3:30 PM–4:50 PM) and was not kept; ${reason}`]]);
    assert.doesNotMatch(saved.unplaced[0][2], /Sections of|fit this student's week|move one of the clashing courses|in Review/);
    assert.ok(saved.warnings.includes(RELEASED_LINE), "the release itself is still said");
    assert.ok(saved.warnings.every((w) => !/sections that fit named/.test(w)), saved.warnings.join("\n"));
  });

  test("a result that still clashes is refused: nothing saved, the failure names the pair and offers no Save anyway", async () => {
    // the engine never makes a clash; a stand-in that keeps both letters locked stands for one it could not avoid
    const { seen, run } = seededBuild(async () => answer([["x00000001", "A", "A 1", true], ["x00000001", "B", "B 1", true]]), () => true);
    await assert.rejects(run, (e) => /^The schedule still has 1 time conflict: x00000001: A 1 and B 1 meet at the same time Monday to Thursday\. A Monday-to-Thursday overlap is never saved, so nothing was saved\./.test(e.message) && !/Save anyway/.test(e.message));
    assert.deepEqual([seen.createRun, seen.archive], [[], []]);
    assert.equal(seen.toasts[0].title, "Build failed");
    assert.match(clashingResultMessage([["x1", "A 1", "B 1"], ["x2", "A 1", "B 1"]]), /^The schedule still has 2 time conflicts: x1: A 1 and B 1 meet at the same time Monday to Thursday \(and 1 more\)\. /);
    // PR #131 review: a clash the release could not reach belongs to a student outside the build's programs; the message
    // names the program and what to do (on a first build there is no schedule to unlock anything in)
    const scope = { dataset: { students: [{ andrewId: "x1", program: "AIM" }, { andrewId: "x2", program: "MISM" }] }, programs: ["MISM"] };
    assert.match(clashingResultMessage([["x1", "A 1", "B 1"]], scope), /x1 is in AIM, a program this build does not schedule, so its placements were kept as they are\. Give that program a core list so it is built too, or change one of the two placements \(in Review, or on a first build in the Master sheet\), then build again\.$/);
    assert.match(clashingResultMessage([["x2", "A 1", "B 1"]], scope), /Unlock or move one of the two in the current schedule, then build again\.$/);
    assert.match(clashingResultMessage([["x1", "A 1", "B 1"]], { ...scope, programs: [] }), /Unlock or move one of the two/, "[] = every program is built");
  });

  test("letters that do not clash ask nothing; without the hook a clashing seed builds on and the warnings still say so", async () => {
    const quiet = seededBuild(async () => answer([["x00000001", "A", "A 2", true], ["x00000001", "B", "B 1", true]]), () => false, { seed: { rows: [["x00000001", "A", "A 2"], ["x00000001", "B", "B 1"]] } });
    await quiet.run;
    assert.deepEqual([quiet.seen.asked.length, quiet.seen.createRun.length], [0, 1]);
    const { seen, deps } = world(async () => answer([["x00000001", "A", "A 2", false], ["x00000001", "B", "B 1", true]]));
    await buildAndSaveRun({ term: TERM, dataset: CLASH_DS, datasetId: "d1", seed: SEED }, deps);
    assert.ok(seen.createRun[0].warnings.includes(RELEASED_LINE));
  });

  test("a rebuild treats the head's clashing locks the same way: one side released, the page asked with source head", async () => {
    let body;
    const { seen, deps } = world(async (b) => ((body = b), answer([["x00000001", "A", "A 2", false], ["x00000001", "B", "B 1", true]])));
    seen.asked = [];
    const head = { assignments: [["x00000001", "A", "A 1", true], ["x00000001", "B", "B 1", true]], unplaced: [], version: { id: "v9", number: 1 } };
    await buildAndSaveRun(
      { term: { ...TERM, headRunId: "r1" }, dataset: CLASH_DS, datasetId: "d1", head, onClashingLetters: async (info) => (seen.asked.push(info), true) },
      deps,
    );
    assert.equal(seen.asked[0].source, "head");
    assert.deepEqual(body.assignments, [["x00000001", "A", "A 1", true], ["x00000001", "B", "B 1", true]]);
    const saved = seen.createRun[0];
    assert.deepEqual(saved.source, { runId: "r1", versionId: "v9" });
    assert.ok(!("seededFromMaster" in saved) && !("allowConflicts" in saved));
    assert.ok(saved.warnings.includes(RELEASED_LINE));
    // keepLocks false: the engine drops the in-scope locks itself, nothing to ask
    seen.asked = [];
    await buildAndSaveRun({ term: { ...TERM, headRunId: "r1" }, dataset: CLASH_DS, datasetId: "d1", head, keepLocks: false, onClashingLetters: async (info) => (seen.asked.push(info), true) }, deps);
    assert.equal(seen.asked.length, 0);
  });
});

// 2026-11-06 (the Builder's live QA, Set B): a first build started from the Build page or the Dashboard skipped the
// Master sheet's letters (3,329 / 3,719 placed, 390 unplaced, no clash question), since the convert's rows lived only
// in the Upload page's memory. The seed is stored with the checked dataset now, and a build with no `seed` of its own
// (undefined) and no head reads it from there (deps.getDataset, as api.getDataset answers), so every build button
// locks the letters. `seed: null` still means no seed on purpose.
describe("a first build with no seed of its own reads the Master seed stored with the dataset", () => {
  const STORED = { masterSeed: [["x00000001", "A", "A 2"], ["x00000001", "B", "B 1"]] };

  test("the dataset is read, its rows are sent to the engine locked, the run says how many were kept", async () => {
    let body;
    const { seen, deps } = world(async (b) => ((body = b), answer([["x00000001", "A", "A 2", true], ["x00000001", "B", "B 1", true]], [], { keptLocked: 2 })), STORED);
    const out = await buildAndSaveRun({ term: TERM, dataset: CLASH_DS, datasetId: "d1", onStage: (st) => seen.stages.push(st) }, deps);
    assert.equal(out.run.number, 4);
    assert.deepEqual(seen.datasetReads, [["t1", "d1"]], "the checked dataset's meta, read once");
    assert.deepEqual(body.assignments, [["x00000001", "A", "A 2", true], ["x00000001", "B", "B 1", true]], "the stored letters, locked");
    assert.equal(body.locks, "keep");
    // 2026-11-20 (room-keep.ts): the same rows go as the Master sheet's own, which a room past its seats keeps
    assert.deepEqual([body.masterSeed, body.roomConfirmed], [STORED.masterSeed, []]);
    const saved = seen.createRun[0];
    assert.deepEqual(saved.seededFromMaster, { kept: 2, unknown: 0, notInDataset: 0 });
    assert.ok(saved.warnings.includes("2 placements from the Master sheet kept as locked (the office's own placements)"), saved.warnings.join("\n"));
    assert.match(seen.toasts[0].text, / · 2 kept from the Master sheet$/);
  });

  test("stored letters that clash are the same question as Upload's (Build / Back), with one side released", async () => {
    let body;
    const asked = [];
    const { seen, deps } = world(async (b) => ((body = b), answer([["x00000001", "A", "A 2", false], ["x00000001", "B", "B 1", true]])), { masterSeed: SEED.rows });
    const run = buildAndSaveRun({ term: TERM, dataset: CLASH_DS, datasetId: "d1", onClashingLetters: async (info) => (asked.push(info), false) }, deps);
    await assert.rejects(run, (e) => e instanceof BuildBackedOut);
    assert.equal(asked[0].source, "master");
    assert.deepEqual(asked[0].released.map((r) => [r.andrewId, r.from, r.clashWith]), [["x00000001", "A 1", "B 1"]]);
    assert.deepEqual([seen.engine, seen.createRun], [0, []], "Back builds nothing");
    // Build: the released side goes to the engine still locked (round 8: the engine releases it by the same rule) and
    // the warnings say so
    await buildAndSaveRun({ term: TERM, dataset: CLASH_DS, datasetId: "d1", onClashingLetters: async () => true }, deps);
    assert.deepEqual(body.assignments, [["x00000001", "A", "A 1", true], ["x00000001", "B", "B 1", true]]);
    assert.ok(seen.createRun[0].warnings.includes(RELEASED_LINE));
  });

  test("a dataset with no seed on file, seed: null, a rebuild and ignored locks seed nothing; null and ignored locks read no dataset", async () => {
    const plain = world(async () => answer([["x00000001", "A", "A 2", false], ["x00000001", "B", "B 1", false]]));
    await buildAndSaveRun({ term: TERM, dataset: CLASH_DS, datasetId: "d1" }, plain.deps);
    assert.deepEqual(plain.seen.datasetReads, [["t1", "d1"]]);
    assert.ok(!("seededFromMaster" in plain.seen.createRun[0]), "nothing stored: an unseeded first build");
    // seed: null is no seed on purpose (Upload's retry on another upload's dataset): nothing is read
    const none = world(async () => answer([["x00000001", "A", "A 2", false], ["x00000001", "B", "B 1", false]]), STORED);
    await buildAndSaveRun({ term: TERM, dataset: CLASH_DS, datasetId: "d1", seed: null }, none.deps);
    assert.deepEqual(none.seen.datasetReads, []);
    assert.ok(!("seededFromMaster" in none.seen.createRun[0]));
    assert.deepEqual(none.seen.engineBodies[0].masterSeed, [], "no seed on purpose: nothing is the Master sheet's own");
    // a rebuild keeps the head's own rows and never re-seeds. 2026-11-20 (room-keep.ts): it reads the stored seed once
    // all the same, so the engine knows which of the head's locks are the Master sheet's own, and it sends the head's
    // room-confirm marker
    const head = {
      assignments: [["x00000001", "A", "A 2", true], ["x00000001", "B", "B 1", false]],
      unplaced: [],
      version: { id: "v9", number: 1, roomConfirmedAt: { "x00000001|A": "A 2" } },
    };
    let body;
    const rebuild = world(async (b) => ((body = b), answer([["x00000001", "A", "A 2", true], ["x00000001", "B", "B 1", false]])), STORED);
    await buildAndSaveRun({ term: { ...TERM, headRunId: "r1" }, dataset: CLASH_DS, datasetId: "d1", head }, rebuild.deps);
    assert.deepEqual(rebuild.seen.datasetReads, [["t1", "d1"]]);
    assert.deepEqual(body.assignments, head.assignments);
    assert.deepEqual([body.masterSeed, body.roomConfirmed], [STORED.masterSeed, [["x00000001", "A", "A 2"]]]);
    assert.ok(!("seededFromMaster" in rebuild.seen.createRun[0]));
    // the Dashboard and Upload rebuild with `seed: null` (do not re-seed): the stored seed still goes as the Master
    // sheet's own, as the server gate reads it, or the engine's fire limit would move the Master rows out of a full room
    const nulled = world(async (b) => ((body = b), answer([["x00000001", "A", "A 2", true], ["x00000001", "B", "B 1", false]])), STORED);
    await buildAndSaveRun({ term: { ...TERM, headRunId: "r1" }, dataset: CLASH_DS, datasetId: "d1", head, seed: null }, nulled.deps);
    assert.deepEqual(nulled.seen.datasetReads, [["t1", "d1"]]);
    assert.deepEqual(body.assignments, head.assignments, "a rebuild never re-seeds");
    assert.deepEqual([body.masterSeed, body.roomConfirmed], [STORED.masterSeed, [["x00000001", "A", "A 2"]]]);
    assert.ok(!("seededFromMaster" in nulled.seen.createRun[0]));
    // keepLocks false on a first build: the letters are ignored (the toggle's meaning), so none are read
    const ignored = world(async (b) => ((body = b), answer([["x00000001", "A", "A 2", false], ["x00000001", "B", "B 1", false]])), STORED);
    await buildAndSaveRun({ term: TERM, dataset: CLASH_DS, datasetId: "d1", keepLocks: false }, ignored.deps);
    assert.deepEqual(ignored.seen.datasetReads, []);
    assert.deepEqual([body.locks, body.assignments, body.masterSeed], ["ignore", [], []]);
  });
});

describe("EGM review (2026-11-11): a build from Upload or the Dashboard runs the room check first", async () => {
  const B = await import("./build-schedule.ts");
  const REC = { id: "95-703 A|MW|540|620|F|HBH1002", decisions: [{ id: "a" }, { id: "b" }] };

  test("an open recommendation builds nothing: no engine run, no run saved, no failure toast; the page goes to the Build page", async () => {
    const { seen, deps } = world(undefined, {}, async () => ({ ...CLEAN_CHECK, recommendations: [REC] }));
    await assert.rejects(build(deps, seen), (e) => e instanceof B.RoomRecommendationsOpen && e.count === 1);
    assert.deepEqual([seen.engine, seen.createRun, seen.archive, seen.toasts], [0, [], [], []]);
    assert.equal(seen.roomChecks.length, 1);
    assert.equal(B.ROOM_RECOMMENDATIONS_HREF, "/run");
    assert.match(B.roomRecommendationsToast(new B.RoomRecommendationsOpen(2)).title, /^2 room recommendations to review$/);
  });

  test("the check runs on exactly the build's request: the same dataset, rows, locks, scope and decisions", async () => {
    const { seen, deps } = world();
    await build(deps, seen);
    const [check] = seen.roomChecks;
    const [body] = seen.engineBodies;
    for (const k of ["dataset", "programs", "locks", "assignments", "unplaced", "roomDecisions"]) assert.deepEqual(check[k], body[k], k);
    assert.deepEqual(check.stamp, { termId: "t1", datasetId: "d1", headVersionId: null, decisionsKey: null, roomsKey: null });
    assert.equal(seen.createRun.length, 1, "nothing open: it builds");
  });

  test("a room check that fails builds nothing, in words that say so", async () => {
    const { seen, deps } = world(undefined, {}, async () => {
      throw new api.ApiError("The engine is busy.", 503);
    });
    await assert.rejects(build(deps, seen), (e) => e.message === B.roomCheckFailed("The engine is busy."));
    assert.deepEqual([seen.engine, seen.createRun], [0, []]);
    assert.equal(seen.toasts[0]?.title, "Build failed");
  });
});

describe("Codex review (#144): every build attempt checks its own rooms (roomsBeforeBuild)", async () => {
  const B = await import("./build-schedule.ts");
  const REC = { id: "95-703 A|MW|540|620|F|HBH1002", decisions: [{ id: "a" }] };
  const BODY = { dataset: DATASET, settings: {}, programs: [], locks: "keep", assignments: [], unplaced: [] };
  const answering = (check) => async () => check;

  test("an open recommendation on a signed check builds nothing, wherever the build started", async () => {
    const signed = { ...CLEAN_CHECK, recommendations: [REC], verdict: { sig: "ab", kid: "k" } };
    await assert.rejects(B.roomsBeforeBuild(answering(signed), BODY), (e) => e instanceof B.RoomRecommendationsOpen && e.count === 1);
    await assert.rejects(B.roomsBeforeBuild(answering(signed), BODY, { unsignedOk: true }), (e) => e instanceof B.RoomRecommendationsOpen);
  });

  test("an unsigned check (no signing key) lets the Build page build without them; Upload and the Dashboard still stop", async () => {
    const unsigned = { ...CLEAN_CHECK, recommendations: [REC], verdict: { sig: null, kid: null } };
    assert.equal((await B.roomsBeforeBuild(answering(unsigned), BODY, { unsignedOk: true })).recommendations.length, 1);
    await assert.rejects(B.roomsBeforeBuild(answering(unsigned), BODY), (e) => e instanceof B.RoomRecommendationsOpen);
  });

  test("nothing open: the check is answered; a failed check builds nothing in words that say so; a Stop stays a Stop", async () => {
    assert.equal(await B.roomsBeforeBuild(answering(CLEAN_CHECK), BODY), CLEAN_CHECK);
    const busy = async () => {
      throw new api.ApiError("The engine is busy.", 503);
    };
    await assert.rejects(B.roomsBeforeBuild(busy, BODY), (e) => e.message === B.roomCheckFailed("The engine is busy."));
    const stop = new AbortController();
    stop.abort();
    const stopped = async () => {
      throw api.abortedError(stop.signal.reason, stop.signal);
    };
    await assert.rejects(B.roomsBeforeBuild(stopped, BODY, { signal: stop.signal }), (e) => api.stopped(e));
  });

  test("the Build page's words: nothing was built, they are listed above Build, and an accept just made stays saved", () => {
    const one = B.roomRecommendationsToast(new B.RoomRecommendationsOpen(1), "build");
    assert.equal(one.title, "1 room recommendation to accept first");
    assert.equal(one.text, "Nothing was built: the rooms changed since they were checked. It is listed above Build: accept it to build.");
    const two = B.roomRecommendationsToast(new B.RoomRecommendationsOpen(2), "build", 3);
    assert.equal(
      two.text,
      "Nothing was built: the rooms changed since they were checked (the 3 room decisions you accepted were saved). They are listed above Build: accept them to build.",
    );
  });
});

describe("EGM review (2026-11-11): the Build page's Accept recommendations and build", async () => {
  const B = await import("./build-schedule.ts");
  const REC = { id: "r1", decisions: [{ id: "a" }, { id: "b" }] };
  const SIGNED = { recommendations: [REC], verdict: { sig: "ab", kid: "k" } };
  const flow = (over = {}) => {
    const seen = { steps: [], toasts: [], builds: [] };
    const deps = {
      confirm: async () => void seen.steps.push("confirm"),
      accept: async (_v, ids) => void seen.steps.push(["accept", ids]),
      build: async (o) => void (seen.steps.push("build"), seen.builds.push(o)),
      recheck: () => void seen.steps.push("recheck"),
      fresh: async () => (seen.steps.push("fresh"), SIGNED),
      toast: (t) => void seen.toasts.push(t),
      ...over(seen),
    };
    return { seen, deps };
  };

  test("the clashing-letters question first, then the accept, then the build told both", async () => {
    const { seen, deps } = flow(() => ({}));
    assert.equal(await B.acceptThenBuild(SIGNED, deps), "built");
    assert.deepEqual(seen.steps, ["confirm", ["accept", [{ id: "r1" }]], "build"]);
    assert.deepEqual(seen.builds, [{ confirmed: true, accepted: 2 }]);
  });

  // a recommendation as the page holds it (its id, its decisions' ids, the room it shows) and a check's stamp
  const rec = (id, n, toRoom = "R 1") => ({ id, ids: [id], toRoom, decisions: Array.from({ length: n }, (_, i) => ({ id: `${id}${i}` })) });
  const stamp = { kid: "k", roomsKey: "rk", datasetId: "d1", headVersionId: null };
  const batches = (fresh, accept) =>
    flow((seen) => ({
      accept: async (v, ids) => (seen.steps.push(["accept", v.sig, ids.map((x) => x.id)]), accept ? accept(seen) : { decisionsKey: "k1" }),
      fresh: async () => (seen.steps.push("fresh"), fresh),
    }));

  test("Codex review (#144): more than one accept's worth goes in batches, with a fresh check between, then one build", async () => {
    const first = { recommendations: [rec("a", 150), rec("b", 100), rec("c", 60)], verdict: { ...stamp, sig: "s1", decisionsKey: "k0" } };
    // the check after batch 1: only that batch changed the term (its decisions key is the one the accept answered)
    const { seen, deps } = batches({ recommendations: [rec("b", 100), rec("c", 60)], verdict: { ...stamp, sig: "s2", decisionsKey: "k1" } });
    assert.equal(await B.acceptThenBuild(first, deps), "built");
    assert.deepEqual(seen.steps, ["confirm", ["accept", "s1", ["a"]], "fresh", ["accept", "s2", ["b", "c"]], "build"]);
    assert.deepEqual(seen.builds, [{ confirmed: true, accepted: 310 }]);
    assert.deepEqual(B.acceptBatch([rec("x", 250), rec("y", 1)]).map((r) => r.id), ["x"], "one recommendation larger than a batch still goes alone");
  });

  test("review (2026-11-21): an answer saved on the click (the exempt question): the rooms are checked again before the first accept", async () => {
    const shownCheck = { recommendations: [rec("a", 2)], verdict: { ...stamp, sig: "s1", decisionsKey: "k0" } };
    // the check after the answer: the same recommendation, signed over the inputs with the answer in
    const { seen, deps } = batches({ recommendations: [rec("a", 2)], verdict: { ...stamp, sig: "s2", decisionsKey: "k0" } });
    deps.confirm = async () => (seen.steps.push("confirm"), true);
    assert.equal(await B.acceptThenBuild(shownCheck, deps), "built");
    assert.deepEqual(seen.steps, ["confirm", "fresh", ["accept", "s2", ["a"]], "build"]);
    assert.deepEqual(seen.builds, [{ confirmed: true, accepted: 2 }]);
  });

  test("review (2026-11-21): the accept checks the rooms again when the exempt answers moved since the check shown, also when saved elsewhere", async () => {
    const shown = { "MSPPM|90-707;90-711;90-777": "first_only" };
    // the click's dialog saved an answer
    let r = await B.exemptAnswersForAccept({}, async (onSaved) => (onSaved(), { ...shown }));
    assert.deepEqual(r, { rules: shown, moved: true });
    // nothing asked, but the term (read fresh) holds an answer saved since the page's check: another tab, a colleague
    for (const now of [shown, { ...shown, "MSPPM|90-710;90-709": "whole" }, {}]) {
      r = await B.exemptAnswersForAccept({ "MSPPM|90-707;90-711;90-777": "whole" }, async () => now);
      assert.equal(r.moved, true, JSON.stringify(now));
    }
    // the same answers as the check ran on (whatever the order a map was written in): the check shown is accepted
    const two = { "MSPPM|90-707;90-711;90-777": "whole", "MSPPM|90-710;90-709": "first_only" };
    r = await B.exemptAnswersForAccept(two, async () => ({ "MSPPM|90-710;90-709": "first_only", "MSPPM|90-707;90-711;90-777": "whole" }));
    assert.equal(r.moved, false);
    assert.equal((await B.exemptAnswersForAccept({}, async () => ({}))).moved, false);
    // Back on the dialog accepts nothing
    await assert.rejects(B.exemptAnswersForAccept({}, async () => "back"), B.BuildBackedOut);
  });

  test("review (2026-11-21): the check after the answer came out otherwise: nothing accepted or built, the new ones listed", async () => {
    const shownCheck = { recommendations: [rec("a", 2)], verdict: { ...stamp, sig: "s1", decisionsKey: "k0" } };
    const later = { ...stamp, sig: "s2", decisionsKey: "k0" };
    for (const fresh of [
      { recommendations: [rec("a", 2, "R 9")], verdict: later }, // another room than she saw
      { recommendations: [rec("z", 2)], verdict: later }, // one she never saw
      { recommendations: [rec("a", 2)], verdict: { ...later, decisionsKey: "k9" } }, // a colleague's decision meanwhile
      { recommendations: [rec("a", 2)], verdict: { ...later, roomsKey: "rk2" } }, // a room's seats changed
    ]) {
      const { seen, deps } = batches(fresh);
      deps.confirm = async () => (seen.steps.push("confirm"), true);
      assert.equal(await B.acceptThenBuild(shownCheck, deps), "not_accepted");
      assert.deepEqual(seen.steps, ["confirm", "fresh", "recheck"], "nothing saved, nothing built");
      assert.deepEqual(seen.toasts, [{ tone: "info", ...B.RECHECKED_WORDS }]);
    }
    // the answer left no room to move: nothing to accept, and the build runs (its own room check follows)
    const { seen, deps } = batches({ recommendations: [], verdict: later });
    deps.confirm = async () => (seen.steps.push("confirm"), true);
    assert.equal(await B.acceptThenBuild(shownCheck, deps), "built");
    assert.deepEqual([seen.steps, seen.builds], [["confirm", "fresh", "build"], [{ confirmed: true, accepted: 0 }]]);
    assert.ok(!B.RECHECKED_WORDS.text.includes("\u2014") && !B.RECHECKED_WORDS.title.includes("\u2014"));
  });

  test("EGM review of round 4: a later batch only when nothing but Erin's own batch changed, and only what she was shown", async () => {
    const first = { recommendations: [rec("a", 150), rec("b", 100)], verdict: { ...stamp, sig: "s1", decisionsKey: "k0" } };
    const stopped = async (fresh) => {
      const { seen, deps } = batches(fresh);
      assert.equal(await B.acceptThenBuild(first, deps), "not_accepted");
      assert.deepEqual(seen.steps, ["confirm", ["accept", "s1", ["a"]], "fresh", "recheck"], "nothing more saved, nothing built");
      assert.deepEqual(seen.toasts, [{ tone: "info", ...B.partialAcceptWords(150) }]);
    };
    const later = { ...stamp, sig: "s2", decisionsKey: "k1" };
    await stopped({ recommendations: [rec("b", 100)], verdict: { ...later, roomsKey: "rk2" } }); // a room's seats changed
    await stopped({ recommendations: [rec("b", 100)], verdict: { ...later, decisionsKey: "k9" } }); // a colleague's decision
    await stopped({ recommendations: [rec("b", 100)], verdict: { ...later, headVersionId: "v9" } }); // a new build
    await stopped({ recommendations: [rec("b", 100, "R 9")], verdict: later }); // another room than she saw
    await stopped({ recommendations: [rec("z", 100)], verdict: later }); // one she never saw
    assert.equal(B.partialAcceptWords(150).title, "150 room decisions saved; the rest need a look");
  });

  test("a later batch refused says how many were saved before it, checks again and builds nothing", async () => {
    const big = { recommendations: [rec("a", 150), rec("b", 100)], verdict: { ...stamp, sig: "s", decisionsKey: "k0" } };
    let calls = 0;
    const { seen, deps } = batches({ recommendations: [rec("b", 100)], verdict: { ...stamp, sig: "s2", decisionsKey: "k1" } }, () => {
      if (++calls === 2) throw new api.ApiError("The rooms changed.", 409);
      return { decisionsKey: "k1" };
    });
    assert.equal(await B.acceptThenBuild(big, deps), "not_accepted");
    assert.deepEqual(seen.steps, ["confirm", ["accept", "s", ["a"]], "fresh", ["accept", "s2", ["b"]], "recheck"]);
    assert.equal(seen.toasts[0].text, "The rooms changed. 150 room decisions were saved before it.");
  });

  test("Back on the question accepts nothing and builds nothing", async () => {
    const { seen, deps } = flow((seen) => ({ confirm: async () => (seen.steps.push("confirm"), Promise.reject(new B.BuildBackedOut())) }));
    assert.equal(await B.acceptThenBuild(SIGNED, deps), "backed_out");
    assert.deepEqual([seen.steps, seen.toasts], [["confirm"], []]);
  });

  test("an accept refused (the rooms changed) checks again and builds nothing", async () => {
    const { seen, deps } = flow((seen) => ({ accept: async () => (seen.steps.push("accept"), Promise.reject(new api.ApiError("The rooms changed.", 409))) }));
    assert.equal(await B.acceptThenBuild(SIGNED, deps), "not_accepted");
    assert.deepEqual(seen.steps, ["confirm", "accept", "recheck"]);
    assert.equal(seen.toasts[0].title, "The room recommendations were not accepted");
  });

  test("accepted, then the build fails: its words say the decisions were saved", async () => {
    let failure = null;
    const { deps } = flow((seen) => ({
      // the page's runScheduler: its failure is worded with buildFailureText and the count it was given
      build: async (o) => {
        seen.steps.push("build");
        failure = B.buildFailureText("The engine ran out of time.", o.accepted);
      },
    }));
    assert.equal(await B.acceptThenBuild(SIGNED, deps), "built");
    assert.equal(failure, "The engine ran out of time. 2 room decisions were saved; build again when ready.");
    assert.equal(B.buildFailureText("x", 1), "x 1 room decision was saved; build again when ready.");
    assert.equal(B.buildFailureText("x"), "x", "nothing accepted: nothing to say");
  });

  test("a check this server could not sign is never sent to the write: the build runs without it and says so", async () => {
    const { seen, deps } = flow(() => ({}));
    assert.equal(await B.acceptThenBuild({ recommendations: [REC], verdict: { sig: null, kid: null } }, deps), "unsigned");
    assert.deepEqual(seen.steps, ["build"]);
    assert.deepEqual(seen.builds, [{ confirmed: false, accepted: 0 }]);
    assert.equal(seen.toasts[0].text, B.UNSIGNED_CHECK_WORDS);
  });
});

// 2026-11-20 (the owner, either-or exemptions; review): the exempt question per (program, cell) is worked out on the
// dataset with Erin's answers on Upload written in, so an exemption that comes from an answer is asked about too
describe("the exempt question: asked on the dataset the build uses, with Erin's answers on Upload", () => {
  const STATS = { id: "stats", courses: ["A", "B", "C"], programs: ["BIDA"] };
  const EXEMPT_DS = {
    v: 1,
    sections: ["A", "B", "C"].map((course) => ({ course, section: "1", title: "", units: 12, mini: "F", meetings: [W], capacity: 0, enrolled: 0 })),
    programs: [{ name: "BIDA", coreCourses: ["A", "B", "C"], coreUnitTarget: 12, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    students: [{ andrewId: "x00000001", program: "BIDA" }],
    exemptions: {},
    placements: {},
    placementGroups: [STATS],
  };
  // an unreadable cell on the A exemptions tab, answered "Exempt" on Upload (sheet-questions.ts applySheetAnswers)
  const q = {
    id: "x00000001|A", kind: "unreadable", andrewId: "x00000001", courses: ["A", "B", "C"], label: "A",
    cells: [{ sheet: "A exemptions", row: 3, course: "A", read: "unreadable", value: "", section: "", why: "question", named: "" }],
    options: [{ id: "exempt", label: "Exempt" }, { id: "not_listed", label: "Not exempt" }], fingerprint: "f1",
  };
  const sheet = { questions: [q], answers: [{ questionId: q.id, kind: "unreadable", fingerprint: "f1", answer: "exempt", decidedBy: "e", decidedAt: "t" }] };

  test("an exemption that exists only as an answer about the exemptions sheet is asked about, and the answer saved", async () => {
    const { seen, deps } = world(async () => answer([["x00000001", "B", "B 1", false]]));
    deps.choices.getChoices = async () => (seen.choices++, { items: [], decisions: [], sheet });
    seen.asked = [];
    seen.saved = [];
    deps.saveExemptRules = async (termId, a) => {
      seen.saved.push([termId, a]);
      deps.choices.getTerm = async () => ({ term: { exemptRules: a } });
    };
    const onExemptRules = async (qq) => (seen.asked.push(qq.cells.map((c) => [c.key, c.named])), { "BIDA|A;B;C": "first_only" });
    await buildAndSaveRun({ term: TERM, dataset: EXEMPT_DS, datasetId: "d1", seed: null, onExemptRules }, deps);
    assert.deepEqual(seen.asked, [[["BIDA|A;B;C", [{ course: "A", count: 1 }]]]]);
    assert.deepEqual(seen.saved, [["t1", { "BIDA|A;B;C": "first_only" }]]);
    // without the answer on Upload nobody is exempt: nothing is asked
    const quiet = world(async () => answer([["x00000001", "A", "A 1", false]]));
    await buildAndSaveRun({ term: TERM, dataset: EXEMPT_DS, datasetId: "d1", seed: null, onExemptRules: async () => assert.fail("not asked") }, quiet.deps);
  });

  test("the Build page asks, and shows 2. Policies, on the same dataset (withUploadAnswers)", () => {
    const build = readFileSync(new URL("../app/(app)/run/page.tsx", import.meta.url), "utf8");
    // review (2026-11-21): through exemptRulesNow (a fresh read of the term and Erin's answers, then withUploadAnswers)
    // (its `save` saves through saveExemptRules and tells the accept an answer was saved: asserted below)
    assert.match(build, /exemptRulesNow\(\{ termId: term\.id, dataset: fromDs, programs: enginePrograms, read: api, ask: askExemptRule, save, signal, onTermRead:/);
    assert.match(build, /multiCourseCells\(answeredDs\)/);
    const upload = readFileSync(new URL("../app/(app)/upload/page.tsx", import.meta.url), "utf8");
    assert.match(upload, /withUploadAnswers\(shownDataset, choices\.state\)/);
    assert.match(upload, /<ExemptReadingPanel\s+dataset=\{exemptReadDataset\}/);
  });

  // review (2026-11-21): the order every build asks in, read fresh
  const exemptBuild = (extra = {}, over = {}) => {
    const { seen, deps } = world(async () => answer([["x00000001", "B", "B 1", false]]));
    seen.asked = [];
    seen.saved = [];
    deps.choices.getChoices = async () => (seen.choices++, { items: [], decisions: [], sheet });
    deps.saveExemptRules = async (termId, a) => {
      seen.saved.push([termId, a]);
      deps.choices.getTerm = async () => ({ term: { exemptRules: a } });
      return { ...TERM, exemptRules: a };
    };
    Object.assign(deps.choices, over);
    const onExemptRules = async (qq) => (seen.asked.push(qq.cells.map((c) => c.key)), { "BIDA|A;B;C": "first_only" });
    return { seen, run: buildAndSaveRun({ term: TERM, dataset: EXEMPT_DS, datasetId: "d1", seed: null, onExemptRules, ...extra }, deps) };
  };

  test("an answer saved since the page loaded (the term read fresh) is not asked again", async () => {
    const { seen, run } = exemptBuild({}, { getTerm: async () => ({ term: { exemptRules: { "BIDA|A;B;C": "whole" } } }) });
    await run;
    assert.deepEqual([seen.asked, seen.saved], [[], []]);
    assert.equal(seen.createRun.length, 1);
  });

  test("disabling an approved rule after the prompt read stops the build before the engine", async () => {
    let reads = 0;
    const { seen, run } = exemptBuild({}, { getTerm: async () => ({
      term: ++reads === 1 ? { approvedExemptionRules: { "BIDA|A;B;C": { rule: "first_only", proposalId: "f".repeat(64) } } } : {},
    }) });
    await assert.rejects(run, /answers about students exempt .* changed while this was building/i);
    assert.deepEqual([reads, seen.asked, seen.engine, seen.createRun], [2, [], 0, []]);
  });

  test("the saved answer reaches the page's copy of the term (onTermSaved), so the Build page shows it", async () => {
    const terms = [];
    const { seen, run } = exemptBuild({ onTermSaved: (t) => terms.push(t) });
    await run;
    assert.deepEqual(seen.asked, [["BIDA|A;B;C"]]);
    assert.deepEqual(terms.map((t) => t.exemptRules), [{ "BIDA|A;B;C": "first_only" }]);
  });

  test("a question about the exemptions sheet still open stops the build before the exempt question: nothing asked or saved", async () => {
    // x00000001 is exempt from A in the files (so the cell would be asked); x00000002's cell is still a question
    const filed = { ...EXEMPT_DS, students: [...EXEMPT_DS.students, { andrewId: "x00000002", program: "BIDA" }], exemptions: { x00000001: ["A"] } };
    const open = { questions: [{ ...q, id: "x00000002|A", andrewId: "x00000002" }], answers: [] };
    const { seen, deps } = world(async () => RESULT);
    seen.asked = [];
    seen.saved = [];
    deps.choices.getChoices = async () => ({ items: [], decisions: [], sheet: open });
    deps.saveExemptRules = async (termId, a) => void seen.saved.push([termId, a]);
    const onExemptRules = async (qq) => (seen.asked.push(qq.cells.map((c) => c.key)), { "BIDA|A;B;C": "first_only" });
    const run = buildAndSaveRun({ term: TERM, dataset: filed, datasetId: "d1", seed: null, onExemptRules }, deps);
    await assert.rejects(run, (e) => e instanceof SheetQuestionsPendingError);
    assert.deepEqual([seen.asked, seen.saved, seen.engine, seen.createRun], [[], [], 0, []]);
  });

  test("Stop pressed while the answers are read: the dialog never opens and nothing is saved", async () => {
    const stop = new AbortController();
    const { seen, run } = exemptBuild({ signal: stop.signal }, { getChoices: async () => (stop.abort(), { items: [], decisions: [], sheet }) });
    await assert.rejects(run, (e) => api.stopped(e));
    assert.deepEqual([seen.asked, seen.saved, seen.engine], [[], [], 0]);
  });

  test("Back on the exempt question builds nothing and saves nothing", async () => {
    const { seen, deps } = world(async () => RESULT);
    deps.choices.getChoices = async () => ({ items: [], decisions: [], sheet });
    seen.saved = [];
    deps.saveExemptRules = async (termId, a) => void seen.saved.push([termId, a]);
    const run = buildAndSaveRun({ term: TERM, dataset: EXEMPT_DS, datasetId: "d1", seed: null, onExemptRules: async () => null }, deps);
    await assert.rejects(run, (e) => e instanceof BuildBackedOut);
    assert.deepEqual([seen.saved, seen.roomChecks.length, seen.engine, seen.createRun, seen.toasts], [[], 0, 0, [], []]);
  });

  test("Upload, the Dashboard and the Build page ask through the same question, render its dialog and show the answer", () => {
    for (const page of ["../app/(app)/upload/page.tsx", "../app/(app)/page.tsx"]) {
      const src = readFileSync(new URL(page, import.meta.url), "utf8");
      assert.match(src, /const \{ ask: askExemptRule, dialog: exemptRuleDialog \} = useExemptRuleQuestion\(\);/, page);
      assert.match(src, /onExemptRules: askExemptRule,/, page);
      assert.match(src, /onTermSaved: mergeTerm,/, page);
      assert.match(src, /\{exemptRuleDialog\}/, page);
    }
    const upload = readFileSync(new URL("../app/(app)/upload/page.tsx", import.meta.url), "utf8");
    assert.match(upload, /rules=\{exemptRulesOf\(term\)\}/, "Exemptions read follows the term's saved answers");
    const build = readFileSync(new URL("../app/(app)/run/page.tsx", import.meta.url), "utf8");
    assert.match(build, /const \{ ask: askExemptRule, dialog: exemptRuleDialog \} = useExemptRuleQuestion\(\);/);
    assert.match(build, /\{exemptRuleDialog\}/);
    // the build and the accept both ask, and Back throws (builds nothing, accepts nothing)
    assert.match(build, /const exemptAnswer = await askExemptRules\(fromDs, stop\.signal\);\n\s+if \(exemptAnswer === "back"\) throw new BuildBackedOut\(\);/);
    assert.match(build, /const \{ moved, rules \} = await exemptAnswersForAccept\(shownRules, \(onSaved\) => askExemptRules\(dataset, undefined, onSaved\)\);\n\s+const inputs = await buildInputs/);
    // review (2026-11-21): the accept's question says whether the answers differ from the ones the shown room check ran
    // on (saved on the click, or saved elsewhere since: another tab, a colleague), so the rooms are checked again first
    assert.match(build, /const shownRules = effectiveRules\.rules;\n\s+setAccepting\(true\);/);
    assert.match(build, /await confirmReleased\(start, inputs\.dataset, askClashingLetters\);\n\s+return moved;/);
    assert.match(build, /const save = async \(answers: Record<string, string>\) => \{\n\s+await saveExemptRules\(answers\);\n\s+onSaved\?\.\(\);/);
    // 2. Policies: one control per cell, saved on its own, and the room check runs again when an answer changes
    assert.match(build, /<ExemptRulePolicies cells=\{exemptCells\} saved=\{exemptRules\}/);
    assert.match(build, /await saveExemptRules\(\{ \[key\]: rule \}\);/);
    assert.match(build, /const checkKey = \[[^\]]*JSON\.stringify\(effectiveRules\)\]\.join\("\|"\);/);
    // review (2026-11-21): a core-unit target saved on this page changes the dataset the check runs on (withUnitTargets,
    // which the accept's write digests), so the room check runs again: the next accept never sends a check made before it
    assert.match(build, /const unitTargetsKey = JSON\.stringify\(term\.unitTargets \?\? \{\}\);/);
    assert.match(build, /const checkKey = \[[^\]]*, unitTargetsKey, JSON\.stringify\(effectiveRules\)\]\.join\("\|"\);/);
    // Back after an accept saved room decisions says they stay (a question asked after the accept: TBA)
    assert.match(build, /else if \(opts\.accepted\) showToast\(backedOutAfterAccept\(opts\.accepted\)!\);/);
  });

  test("Back after an accept saved room decisions: the toast says they stay; with none saved, nothing to say", async () => {
    const B = await import("./build-schedule.ts");
    assert.equal(B.backedOutAfterAccept(0), null);
    assert.deepEqual(B.backedOutAfterAccept(2), { tone: "info", title: "Nothing was built", text: "You went back, so no schedule was built. 2 room decisions were saved; build again when ready." });
  });
});

// 2026-11-20 (the owner, 2026-11-19 late): the TBA question before a build (tba-question.ts placeTbaFor)
describe("the TBA question: asked once per term before a build that uses a class with no set time", () => {
  const TBA_DS = {
    v: 1,
    sections: [
      { course: "A", section: "1", title: "", units: 12, mini: "F", meetings: [W], capacity: 0, enrolled: 0 },
      { course: "T", section: "1", title: "", units: 12, mini: "F", meetings: [], capacity: 0, enrolled: 0 },
    ],
    programs: [{ name: "BIDA", coreCourses: ["A", "T"], coreUnitTarget: 24, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    students: [{ andrewId: "x00000001", program: "BIDA" }, { andrewId: "x00000002", program: "BIDA" }],
    exemptions: {},
  };
  const placed = (rows) => answer(rows, [], { settings: { placeTba: false } });
  function tbaBuild(engineAnswer, reply, term = TERM, extra = {}) {
    const { seen, deps } = world(engineAnswer);
    seen.questions = [];
    seen.saved = [];
    deps.saveTbaAnswer = async (termId, a) => void seen.saved.push([termId, a]);
    const onTbaQuestion = async (q) => (seen.questions.push(q), reply);
    const run = buildAndSaveRun({ term, dataset: TBA_DS, datasetId: "d1", seed: null, onTbaQuestion, ...extra }, deps);
    return { seen, run };
  }

  test("not answered: asked once with the classes, the answer saved to the term and sent as settings.placeTba", async () => {
    for (const reply of [true, false]) {
      const { seen, run } = tbaBuild(async () => placed([["x00000001", "A", "A 1", false]]), reply);
      await run;
      assert.deepEqual(seen.questions, [{ classes: ["T 1"], termId: "t1" }]);
      assert.deepEqual(seen.saved, [["t1", reply]]);
      assert.equal(seen.engineBodies[0].settings.placeTba, reply);
      assert.equal(seen.createRun.length, 1);
    }
  });

  test("Back builds nothing: no room check, no engine, nothing saved, no toast", async () => {
    const { seen, run } = tbaBuild(async () => RESULT, null);
    await assert.rejects(run, (e) => e instanceof BuildBackedOut);
    assert.deepEqual([seen.saved, seen.roomChecks.length, seen.engine, seen.createRun, seen.toasts], [[], 0, 0, [], []]);
  });

  test("answered already, nothing to ask, or no dialog: no question; the term's answer, yes (moot), or the exclude fallback is sent", async () => {
    const { seen, run } = tbaBuild(async () => placed([]), true, { ...TERM, settingsDefaults: { placeTba: false } });
    await run;
    assert.deepEqual([seen.questions, seen.saved], [[], []]);
    assert.equal(seen.engineBodies[0].settings.placeTba, false);
    const quiet = world(async () => RESULT);
    await buildAndSaveRun({ term: TERM, dataset: DATASET, datasetId: "d1", seed: null, onTbaQuestion: async () => assert.fail("not asked") }, quiet.deps);
    assert.equal(quiet.seen.engineBodies[0].settings.placeTba, true, "no class a student needs has no set time: as before, nothing to ask");
    // 2026-11-20 external review: a build that cannot show the dialog (no onTbaQuestion), with a student needing a TBA
    // class, now EXCLUDES; nothing is saved, so the term stays unanswered
    const noHook = world(async () => answer([]));
    await buildAndSaveRun({ term: TERM, dataset: TBA_DS, datasetId: "d1", seed: null }, noHook.deps);
    assert.equal(noHook.seen.engineBodies[0].settings.placeTba, false, "no dialog: the silent fallback excludes");
  });

  test("a result with a new row in a class with no set time is refused before it is saved when the answer is no", async () => {
    const { seen, run } = tbaBuild(async () => placed([["x00000001", "T", "T 1", false]]), false);
    await assert.rejects(run, (e) => /^This build placed a student in a class it does not use: T 1 \(no set time, and this build does not place students in classes with no time\)\./.test(e.message));
    assert.deepEqual([seen.createRun, seen.archive], [[], []]);
    assert.equal(seen.toasts[0].title, "Build failed");
    // a locked start row there is kept: allowed
    const kept = tbaBuild(async () => placed([["x00000001", "T", "T 1", true]]), false, { ...TERM, headRunId: "r1" }, {
      head: { assignments: [["x00000001", "T", "T 1", true]], unplaced: [], version: { id: "v9", number: 1 } },
    });
    await kept.run;
    assert.equal(kept.seen.createRun.length, 1);
    // yes: the same row is an ordinary placement
    const yes = tbaBuild(async () => answer([["x00000001", "T", "T 1", false]]), true);
    await yes.run;
    assert.equal(yes.seen.createRun.length, 1);
  });

  test("2026-11-20: a result with a new row in a Z section is refused before it is saved, whatever the TBA answer", async () => {
    const zds = { ...TBA_DS, sections: [...TBA_DS.sections, { course: "A", section: "Z1", title: "", units: 12, mini: "F", meetings: [W], capacity: 0, enrolled: 0 }] };
    for (const term of [{ ...TERM, settingsDefaults: { placeTba: true } }, { ...TERM, settingsDefaults: { placeTba: false } }]) {
      const { seen, deps } = world(async () => answer([["x00000001", "A", "A Z1", false]]));
      const run = buildAndSaveRun({ term, dataset: zds, datasetId: "d1", seed: null }, deps);
      await assert.rejects(run, (e) => e.message === "This build placed a student in a class it does not use: A Z1 (a Z section). The scheduler never does that, so the page sent something the build did not make. Build again.");
      assert.deepEqual(seen.createRun, []);
    }
    // a locked start row there is a kept row: allowed
    const kept = world(async () => answer([["x00000001", "A", "A Z1", true]]));
    await buildAndSaveRun({ term: { ...TERM, headRunId: "r1" }, dataset: zds, datasetId: "d1", seed: null, head: { assignments: [["x00000001", "A", "A Z1", true]], unplaced: [], version: { id: "v9", number: 1 } } }, kept.deps);
    assert.equal(kept.seen.createRun.length, 1);
  });

  test("Upload, the Dashboard and the Build page ask through the same question and render its dialog", () => {
    for (const page of ["../app/(app)/upload/page.tsx", "../app/(app)/page.tsx"]) {
      const src = readFileSync(new URL(page, import.meta.url), "utf8");
      assert.match(src, /const \{ ask: askTba, dialog: tbaDialog \} = useTbaQuestion\(\);/, page);
      assert.match(src, /onTbaQuestion: askTba/, page);
      assert.match(src, /\{tbaDialog\}/, page);
    }
    const build = readFileSync(new URL("../app/(app)/run/page.tsx", import.meta.url), "utf8");
    assert.match(build, /await placeTbaFor\(\{/);
    assert.match(build, /ask: askTba,/);
    assert.match(build, /\{tbaDialog\}/);
    assert.match(build, /rowsBuildMayNotAdd\(runDs\.sections, answer\.assignments/);
    assert.match(build, /\.\.\.SETTINGS_DEFAULTS, placeTba: st\.placeTba \}/, "Reset keeps the answer");
  });
});

test("preferences: the run records the setting the dataset's marks were made with, not the page's term", async () => {
  const { seen, deps } = world();
  deps.choices.getTerm = async () => ({ term: { settingsDefaults: { usePreferences: true } } });
  await build(deps, seen); // TERM (the page's copy) says off; the fresh read says on
  assert.equal(seen.engineBodies[0].settings.usePreferences, true);
  const off = world();
  await build(off.deps, off.seen);
  assert.equal(off.seen.engineBodies[0].settings.usePreferences, false);
});
