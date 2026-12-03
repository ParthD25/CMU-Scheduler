// node --test src/lib/term-live.test.mjs — round 5 §4: live collaboration within the Spark budget. Every write path
// moves term_live/{termId} in the same transaction or batch (counters, a time, the head ids, program codes; never a
// student), the counter for one program doesn't move another's, and a refetch after a change is cheap: measured here
// with the in-memory store's read counter (the numbers go into .round5/REPORT.md).
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { SETTINGS_DEFAULTS } = await import("./types.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  changes: await route("advisor/terms/[termId]/changes"),
  requests: await route("advisor/terms/[termId]/requests"),
  advisorTerm: await route("advisor/terms/[termId]"),
  staffRequests: await route("terms/[termId]/requests"),
  versions: await route("terms/[termId]/runs/[runId]/versions"),
  runs: await route("terms/[termId]/runs"),
  run: await route("terms/[termId]/runs/[runId]"),
  restore: await route("terms/[termId]/runs/[runId]/restore"),
  term: await route("terms/[termId]"),
  live: await route("terms/[termId]/live"),
};

const EDIE = "edie@school.edu"; // BIDA, Can edit
const MAMA = "mama@school.edu"; // MAM, Read only
const t1 = { termId: "t1" };
const STUDENT_TRACES = ["x0000", "Ada", "Grace", "Mary", "95-703 A", "95-703 B", "95-703 C", "afternoon"];

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Edie Advisor" }));
  env.seed(`access/${MAMA}`, fx.advisorDoc(["MAM"], { access: "read", download: false }));
  for (const e of [EDIE, MAMA, "ann@school.edu", fx.ERIN, fx.ED]) forgetNoAccess(e);
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const live = () => env.db.read("term_live/t1") ?? { seq: 0, programs: {}, requests: 0 };
const headOf = (runId = env.db.read("terms/t1").headRunId) => env.db.read(`terms/t1/runs/${runId}`).headVersionId;
const edit = (email, body) => call(R.changes, "POST", { email, params: t1, body: { reason: "moves to the afternoon", baseVersionId: headOf(), ...body } });
const lock = (kind, student, course) =>
  call(R.versions, "POST", { email: fx.ERIN, params: { termId: "t1", runId: env.db.read("terms/t1").headRunId }, body: { kind, baseVersionId: headOf(), reason: "keep it", change: { student, course } } });
function noStudentData() {
  const text = JSON.stringify(env.db.read("term_live/t1"));
  for (const t of STUDENT_TRACES) assert.ok(!text.includes(t), `term_live holds ${t}`);
  assert.ok(!text.includes("@"), "term_live holds an email");
}
/** One write path: it moves seq by exactly one, and whatever else `check` wants. */
async function bumps(what, fn, check = () => undefined) {
  const before = live();
  const r = await fn();
  assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`);
  const after = live();
  assert.equal(after.seq, (before.seq ?? 0) + 1, `${what} moved seq by one`);
  check(before, after, r);
  noStudentData();
  return r;
}
const moved = (before, after, program) => (after.programs?.[program] ?? 0) - (before.programs?.[program] ?? 0);

test("every write path moves term_live in the same write: versions, runs, restore, final and undo, archive, requests", async () => {
  fresh();
  // a staff edit (lock) of a BIDA student: BIDA moves, MAM doesn't, the head ids follow
  await bumps("staff lock", () => lock("lock", "x00000001", "95-703"), (b, a) => {
    assert.equal(moved(b, a, "BIDA"), 1);
    assert.equal(moved(b, a, "MAM"), 0);
    assert.equal(a.headVersionId, headOf());
    assert.equal(a.headRunId, "r1");
  });
  await bumps("staff undo", () => call(R.versions, "POST", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { kind: "undo", baseVersionId: headOf() } }), (b, a) =>
    assert.equal(moved(b, a, "BIDA"), 1),
  );
  // an advisor's direct edit and a change request's life
  await bumps("advisor edit", () => edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" }), (b, a) => assert.equal(moved(b, a, "BIDA"), 1));
  const req = await bumps(
    "request filed",
    () => call(R.requests, "POST", { email: "ann@school.edu", params: t1, body: { student: "x00000004", course: "95-891", to: "95-891 A", reason: "needs python", runId: "r1", versionId: headOf() } }),
    (b, a) => {
      assert.equal(a.requests, (b.requests ?? 0) + 1);
      assert.equal(a.headVersionId, b.headVersionId, "a request is not a schedule change");
    },
  );
  const req2 = await call(R.requests, "POST", { email: "ann@school.edu", params: t1, body: { student: "x00000002", course: "95-703", to: "95-703 B", reason: "afternoon please", runId: "r1", versionId: headOf() } });
  await bumps("request withdrawn", () => call(R.requests, "POST", { email: "ann@school.edu", params: t1, body: { action: "withdraw", id: req2.json.request.id } }), (b, a) =>
    assert.equal(a.requests, b.requests + 1),
  );
  // approve: the version and the decision (two writes, each with its bump)
  const before = live();
  const ok = await call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: req.json.request.id, action: "approve" } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(live().seq, before.seq + 2, "approve: the version and the decision");
  assert.equal(live().requests, before.requests + 1);
  noStudentData();
  const req3 = await call(R.requests, "POST", { email: "ann@school.edu", params: t1, body: { student: "x00000002", course: "95-703", to: "95-703 B", reason: "afternoon please", runId: "r1", versionId: headOf() } });
  await bumps("request rejected", () => call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: req3.json.request.id, action: "reject" } }));

  // final and undo final (every program's view changes: DRAFT ↔ FINAL)
  await bumps("mark final", () => call(R.run, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { status: "final", baseVersionId: headOf() } }), (b, a) => {
    assert.equal(moved(b, a, "BIDA"), 1);
    assert.equal(moved(b, a, "MAM"), 1);
  });
  await bumps("undo final", () => call(R.run, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { status: "draft" } }));
  // a new run and a restore: a new head run
  const version = env.db.read(`terms/t1/runs/r1/versions/${headOf("r1")}`);
  const { gunzipSync } = await import("node:zlib");
  await bumps(
    "new run",
    () =>
      call(R.runs, "POST", {
        email: fx.ERIN,
        params: t1,
        body: {
          kind: "engine",
          datasetId: "ds1",
          settings: SETTINGS_DEFAULTS,
          programs: [],
          baseRunId: "r1",
          assignments: JSON.parse(gunzipSync(version.assignments).toString()),
          unplaced: JSON.parse(gunzipSync(version.unplaced).toString()),
          summary: fx.SUMMARY,
        },
      }),
    (b, a, r) => {
      assert.equal(a.headRunId, r.json.run.id);
      assert.equal(a.headVersionId, r.json.version.id);
      assert.equal(moved(b, a, "MAM"), 1);
    },
  );
  await bumps("restore", () => call(R.restore, "POST", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { baseRunId: env.db.read("terms/t1").headRunId } }), (b, a) =>
    assert.equal(a.headRunId, env.db.read("terms/t1").headRunId),
  );
  await bumps("archive", () => call(R.term, "PATCH", { email: fx.ERIN, params: t1, body: { status: "archived" } }));
});

test("a program's counter wakes only that program: a MAM change leaves BIDA's count alone", async () => {
  fresh();
  const b = live();
  assert.equal((await lock("lock", "x00000101", "93-801")).status, 201);
  const a = live();
  assert.equal(moved(b, a, "MAM"), 1);
  assert.equal(moved(b, a, "BIDA"), 0, "a BIDA advisor's tab has nothing to refetch");
});

test("the light refetch: the head schedule in scope, what changed (others only counted), and a measured read cost", async () => {
  fresh();
  // the advisor's page loads (full view), then three changes land: theirs-to-see, MAM, theirs-to-see
  const full = await call(R.advisorTerm, "GET", { email: EDIE, params: t1 });
  const since = full.json.run.headVersionId;
  await edit(EDIE, { student: "x00000003", course: "95-703", to: "95-703 C" });
  await lock("lock", "x00000101", "93-801");
  await lock("lock", "x00000002", "95-703");
  const L = live();
  const path = `/api/x?live=1&run=${L.headRunId}&version=${L.headVersionId}&since=${since}`;
  const first = await call(R.advisorTerm, "GET", { email: EDIE, params: t1, path });
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.run.headVersionId, L.headVersionId);
  assert.ok(first.json.view.students.every((s) => fx.BIDA.includes(s.andrewId)));
  assert.deepEqual(
    first.json.lastChanges.entries.map((e) => [e.actor, e.student, e.course, e.from, e.to]),
    [["Erin", "x00000002", "95-703", "95-703 A", "95-703 A"], ["Edie Advisor (BIDA)", "x00000003", "95-703", "95-703 B", "95-703 C"]],
  );
  assert.equal(first.json.lastChanges.others, 1, "the MAM change is counted, never shown");
  assert.ok(!first.text.includes("x00000101") && !first.text.includes("Mary Mam"));
  assert.equal(first.json.requests, undefined, "the light answer has no requests or files");

  // measured: a second viewer of the same change (versions and the dataset already cached on this instance)
  const r0 = env.db.reads;
  const again = await call(R.advisorTerm, "GET", { email: EDIE, params: t1, path });
  const advisorReads = env.db.reads - r0;
  assert.equal(again.status, 200);
  const s0 = env.db.reads;
  const staff = await call(R.live, "GET", { email: fx.ERIN, params: t1, path: `/api/x?run=${L.headRunId}&version=${L.headVersionId}&since=${since}` });
  const staffReads = env.db.reads - s0;
  assert.equal(staff.status, 200, staff.text);
  assert.equal(staff.json.newRun, false);
  assert.equal(staff.json.version.id, L.headVersionId);
  assert.equal(staff.json.lastChanges.entries.length, 3, "staff see every change");
  console.log(`# measured reads per refetch: advisor ${advisorReads}, staff ${staffReads}`);
  assert.ok(advisorReads <= 2, `advisor refetch read ${advisorReads} docs`);
  assert.ok(staffReads <= 3, `staff refetch read ${staffReads} docs`);
  // a new head run: the staff tab is told to load it the usual way
  const stale = await call(R.live, "GET", { email: fx.ERIN, params: t1, path: "/api/x?run=old&version=v1" });
  assert.equal(stale.json.newRun, true);
});

test("the read budget: a realistic day and a bad day, measured on the real routes (listener reads added per viewer)", async () => {
  fresh();
  // viewers: staff use the staff refetch; advisors refetch only when their program's counter moved
  const extraStaff = ["s1@school.edu", "s2@school.edu", "s3@school.edu", "s4@school.edu"];
  for (const e of extraStaff) {
    env.seed(`access/${e}`, { role: "viewer", download: true, name: null, addedBy: fx.SUPER, addedAt: fx.past(5), updatedBy: fx.SUPER, updatedAt: fx.past(5) });
    env.seed(`workspaces/ws1/members/${e}`, { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(5) });
    forgetNoAccess(e);
  }
  const bida = Array.from({ length: 6 }, (_, i) => `bida${i}@school.edu`);
  const mam = Array.from({ length: 4 }, (_, i) => `mam${i}@school.edu`);
  for (const e of bida) env.seed(`access/${e}`, fx.advisorDoc(["BIDA"]));
  for (const e of mam) env.seed(`access/${e}`, fx.advisorDoc(["MAM"]));
  for (const e of [...bida, ...mam]) forgetNoAccess(e);

  /** n changes alternating a BIDA edit (x00000003 between B and C) and a MAM lock toggle; after each, every viewer's
   *  listener gets the counter (1 read each) and the relevant viewers refetch through the server (measured). */
  async function day(staff, bidaAdvisors, mamAdvisors, n) {
    let refetchReads = 0;
    let editReads = 0;
    const viewers = staff.length + bidaAdvisors.length + mamAdvisors.length;
    for (let i = 0; i < n; i++) {
      const since = live().headVersionId ?? "v1";
      const w0 = env.db.reads;
      const isBida = i % 2 === 0;
      const r = isBida
        ? await edit(EDIE, { student: "x00000003", course: "95-703", to: i % 4 === 0 ? "95-703 C" : "95-703 B" })
        : await lock(i % 4 === 1 ? "lock" : "unlock", "x00000101", "93-801");
      assert.ok(r.status < 300, r.text);
      editReads += env.db.reads - w0;
      const L = live();
      const q = `run=${L.headRunId}&version=${L.headVersionId}&since=${since}`;
      const r0 = env.db.reads;
      for (const e of staff) await call(R.live, "GET", { email: e, params: t1, path: `/api/x?${q}` });
      for (const e of isBida ? bidaAdvisors : mamAdvisors) await call(R.advisorTerm, "GET", { email: e, params: t1, path: `/api/x?live=1&${q}` });
      refetchReads += env.db.reads - r0;
    }
    return { listener: n * viewers, refetch: refetchReads, perChange: { refetch: refetchReads / n, edit: editReads / n } };
  }
  const SAMPLE = 20; // measured over 20 changes, then scaled (the cost per change is flat: cached docs, no lists)
  const realistic = await day([fx.ERIN], bida.slice(0, 2), mam.slice(0, 2), SAMPLE);
  const bad = await day([fx.ERIN, ...extraStaff], bida, mam, SAMPLE);
  const scale = (d, changes, viewers) => ({ listener: changes * viewers, refetch: Math.round((d.refetch / SAMPLE) * changes), attach: viewers });
  const real = scale(realistic, 150, 5);
  const worst = scale(bad, 300, 15);
  const total = (d) => d.listener + d.refetch + d.attach;
  console.log(`# realistic day (Erin + 4 advisors, 150 changes): listener ${real.listener} + refetch ${real.refetch} + attach ${real.attach} = ${total(real)} reads`);
  console.log(`# bad day (15 viewers, 300 changes): listener ${worst.listener} + refetch ${worst.refetch} + attach ${worst.attach} = ${total(worst)} reads`);
  console.log(`# per change: refetch reads (realistic) ${realistic.perChange.refetch.toFixed(2)}, (bad) ${bad.perChange.refetch.toFixed(2)}; the edit itself ${realistic.perChange.edit.toFixed(2)}`);
  assert.ok(total(worst) <= 15_000, `bad day ${total(worst)} reads exceeds 15k`);
});
