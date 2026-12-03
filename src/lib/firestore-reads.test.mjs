// node --test src/lib/firestore-reads.test.mjs — PR Q (the Spark plan's 50,000 reads a day; prod hit it during QA):
// what each page's own requests cost in Firestore reads, on a term holding about 1,500 audit events (reads-world.mjs),
// through the REAL route handlers on the in-memory Firestore, whose `reads` counter bills like Firestore (one read per
// document a query returns, at least one per query). The upper bounds below fail a change that brings a whole-log read
// back. Measured with the person's access row and membership remembered (firebaseAdmin's auth cache, warm after any
// earlier request), as a person clicking through the app meets them.
//
//   action (Erin, about 1,500 events)              before (main 7c37cb7)   after (measured; bound)
//   Dashboard load (head and FINAL run)            1,529                   58; DASHBOARD_MAX
//   Results load, fresh tab                        1,511                   27; RESULTS_MAX
//   Results load after the Dashboard               1,511                   6; RESULTS_AFTER_DASHBOARD_MAX
//   Exports load (head and FINAL run)              1,522                   38; EXPORTS_MAX
//   Review first load                              1,513                   9; REVIEW_MAX (the student's events only)
//   History first page                             1,512                   1,508; HISTORY_MAX (the whole log, read once)
//   History after a change on its page            1,512                   6
//   One save (a move)                                 12                   10; SAVE_MAX
//   A version change with Results open             1,509                   4; VERSION_CHANGE_MAX
//   Dashboard, 2,500 older advisor changes and     5,524                   53; DASHBOARD_MAX ("Advisor edits today": 2,
//     1,500 staff moves today                                                TODAY_MAX, the same as on a quiet term)
//   PR 4a.1: the seats read again in an open tab   -                       2; SEATS_MAX (the workspace document)
//     (its seats counter moved, or focus)
//   PR 4a.1: an advisor's live refresh, with       -                       2; ADVISOR_LIVE_MAX (the term and the
//     the seats now                                                          workspace; the version and dataset cached)
//   2026-11-19: a room save that changes nothing   12 (10 terms in the     2; ROOMS_NOOP_MAX (the term and the
//     (a list of rooms, or a remove)                 workspace)              workspace, never its other terms)
// PR 4a.1: the Dashboard's room capacities are the provider's (read once per term, again on its seats counter or focus),
// no longer a fetch of its own: its row above counts that one read (GET …/rooms), never two.
// "Before" is the same requests on main (each GET …/audit read the three logs whole, and every request read the access
// row and the membership), counted on this world (review of eb7414b, re-measured with its FINAL run, yesterday's edit
// and the advisor's request). The file runs at a fixed noon New York (the clock below), so the world's "today" never
// straddles midnight; "Advisor edits today" is the day's counter (one document), so its cost grows with nothing.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { gunzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { seedAuditHistory, seedFinalRunClaims, seedBusyDay, seedYesterdaysAdvisorEdit, seedOldAdvisorChanges, seedAdvisorRequest } = await import("./reads-world.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { runEventStore } = await import("./run-events.ts");
const { acksFromEvents } = await import("./problems.ts");
const { advisorEditsToday, startOfEtDay } = await import("./advisor-activity.ts");
const { programFileStatus } = await import("./program-message.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  term: await route("terms/[termId]"),
  version: await route("terms/[termId]/runs/[runId]/versions/[versionId]"),
  versions: await route("terms/[termId]/runs/[runId]/versions"),
  dataset: await route("terms/[termId]/datasets/[datasetId]"),
  datasets: await route("terms/[termId]/datasets"),
  audit: await route("terms/[termId]/audit"),
  scoped: await route("terms/[termId]/audit/scoped"),
  rooms: await route("terms/[termId]/rooms"),
  advisorChanges: await route("advisor/terms/[termId]/changes"),
  advisorRevert: await route("advisor/terms/[termId]/changes/revert"),
  requests: await route("terms/[termId]/requests"),
  advisorTerm: await route("advisor/terms/[termId]"),
  recipients: await route("settings/program-recipients"),
  runs: await route("terms/[termId]/runs"),
};

// review of 9c1b563: the world is seeded relative to "now", and "today" is the New York day, so on the real clock the
// file failed between midnight and 00:40 New York. Every clock here (Date.now, which the in-memory store's
// serverTimestamp and the server's serverNow read) runs from noon New York of the real day: time still passes, the
// hour is always the same.
{
  const real = Date.now;
  const offset = startOfEtDay(real()) + 12 * 3_600_000 - real();
  Date.now = () => real() + offset;
}

// the bounds (measured values in the comment of each test; a little room for a field more, never a log)
const DASHBOARD_MAX = 100;
const RESULTS_MAX = 30;
const RESULTS_AFTER_DASHBOARD_MAX = 10;
const EXPORTS_MAX = 40;
const SAVE_MAX = 12;
const VERSION_CHANGE_MAX = 10;
// Review reads the selected student's events only (review of eb7414b): a whole-log read fails this bound
const REVIEW_MAX = 30;
// History still reads the log whole on its first page (its search and filters need every event): the bound only says
// it does so once
const HISTORY_MAX = 1_520;
// "Advisor edits today": the day's counter, one document, whatever the term holds
const TODAY_MAX = 5;
// PR 4a.1: the room capacities read again in an open tab (one workspace document), and the advisors' live refresh
// with the seats now (one more document than before)
const SEATS_MAX = 3;
const ADVISOR_LIVE_MAX = 10;
// 2026-11-19 (review of #143, LOW 3): a room save that changes nothing reads the term and the workspace, never the
// workspace's other terms
const ROOMS_NOOP_MAX = 3;

const t1 = { termId: "t1" };
const EDIE = "edie@school.edu"; // a BIDA advisor who can edit
let env;
function world() {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED, fx.SUPER, EDIE]) forgetNoAccess(e);
  forgetWorkspaces();
  return seedAuditHistory(env);
}
async function call(mod, method, params, { body, path } = {}) {
  const r = await fx.call(mod, method, { email: fx.ERIN, params, body, path }, env);
  assert.ok(r.status < 300, `${method} ${path ?? ""}: ${r.status} ${r.text}`);
  return r.json;
}
/** Reads `steps` cost, run in order. */
async function cost(steps) {
  const before = env.db.reads;
  const out = [];
  for (const s of steps) out.push(await s());
  return { reads: env.db.reads - before, out };
}
const qs = (o) => `/api/x?${new URLSearchParams(o)}`;
/** The browser's tab store (run-events.ts) over the real routes. */
function tabStore() {
  let held = null;
  return runEventStore(
    {
      scoped: (termId, runIds) => call(R.scoped, "GET", { termId }, { path: qs({ runs: runIds.join(",") }) }),
      since: (termId, since) => call(R.audit, "GET", { termId }, { path: qs({ since }) }),
    },
    { get: () => held, set: (h) => void (held = h) },
  );
}
const measured = [];
const note = (what, reads) => measured.push(`${what}: ${reads}`);
after(() => console.log(`measured (reads): ${measured.join("; ")}`));

test("the world: about 1,500 audit events over the three logs", () => {
  assert.equal(world(), 1504);
  assert.equal(env.db.list("terms/t1/audit").length + env.db.list("terms/t1/audit_client").length + env.db.list("terms/t1/audit_advisor").length, 1504);
});

test("the Dashboard: the scoped log answers what the whole log did (same acks, activity lines and counts), for a few dozen reads", async () => {
  world();
  seedFinalRunClaims(env); // a FINAL run rF behind the draft head r1: the page reads both
  seedYesterdaysAdvisorEdit(env);
  await call(R.term, "GET", t1); // any earlier request: the auth cache is warm
  const { reads, out } = await cost([
    () => call(R.version, "GET", { ...t1, runId: "r1", versionId: "v1" }),
    () => call(R.dataset, "GET", { ...t1, datasetId: "ds1" }),
    () => call(R.scoped, "GET", t1, { path: qs({ runs: "r1,rF", recent: "6", today: "1" }) }),
    () => call(R.rooms, "GET", t1),
    () => call(R.requests, "GET", t1),
  ]);
  note("Dashboard load", reads);
  assert.ok(reads <= DASHBOARD_MAX, `Dashboard load cost ${reads} reads`);
  const scoped = out[2].events;
  const whole = (await call(R.audit, "GET", t1)).events;
  // the page's every use of its events, from both
  const same = (f) => assert.deepEqual(f(scoped), f(whole));
  same((es) => es.slice(0, 6).map((e) => e.id)); // Recent activity
  same((es) => [...acksFromEvents(es, "r1")]); // the head run's acknowledgements
  same((es) => es.filter((e) => e.runId === "r1").some((e) => e.action === "export")); // the stepper's Export step
  same((es) => es.filter((e) => e.runId === "r1" && e.action === "mark_sent").map((e) => [e.meta.program, e.ts])); // "sent"
  same((es) => es.filter((e) => e.runId === "rF" && e.action === "mark_sent").map((e) => [e.meta.program, e.ts])); // the files run's
  assert.equal(scoped.filter((e) => e.runId === "rF").length, 4, "the files run's exports and marks");
  // "Advisor edits today": the day's counter says what counting the whole log says (yesterday's edit is not today's)
  const staff = new Set([fx.ERIN, fx.ED]);
  assert.equal(out[2].advisorEditsToday, advisorEditsToday(whole, staff));
  assert.equal(out[2].advisorEditsToday, 4);
  assert.ok(!scoped.some((e) => e.id === "y000001"), "no advisor change is read for the count");
  assert.equal(acksFromEvents(scoped, "r1").size, 3);
});

test("Results: the run's own events on a fresh tab; after the Dashboard, and on a version change, only what is new", async () => {
  world();
  await call(R.term, "GET", t1);
  const tab = tabStore();
  // a fresh tab: the run's acknowledgements, exports and marks (24 events, 3 queries), and the datasets list
  const fresh = await cost([() => tab.load("t1", ["r1"]), () => call(R.datasets, "GET", t1)]);
  note("Results load (fresh tab)", fresh.reads);
  assert.ok(fresh.reads <= RESULTS_MAX, `Results load cost ${fresh.reads} reads`);
  const whole = (await call(R.audit, "GET", t1)).events;
  assert.deepEqual([...acksFromEvents(fresh.out[0], "r1")], [...acksFromEvents(whole, "r1")], "the same acknowledgements");
  assert.equal(fresh.out[0].length, 24);

  // after the Dashboard (another tab, so this one starts empty): the Dashboard's scoped answer is held, and Results asks
  // only for what was recorded since, 3 reads for three empty answers
  const other = tabStore();
  other.hold("t1", ["r1"], await call(R.scoped, "GET", t1, { path: qs({ runs: "r1", recent: "6", today: "1" }) }));
  const again = await cost([() => other.load("t1", ["r1"]), () => call(R.datasets, "GET", t1)]);
  note("Results load after the Dashboard (events held in the tab)", again.reads);
  assert.ok(again.reads <= RESULTS_AFTER_DASHBOARD_MAX, `Results load after the Dashboard cost ${again.reads} reads`);
  assert.deepEqual(again.out[0].map((e) => e.id), fresh.out[0].map((e) => e.id));

  // a save, then the version change Results sees: the move's own event and an acknowledgement recorded elsewhere
  const v = env.db.read("terms/t1/runs/r1/versions/v1");
  const ungz = (b) => JSON.parse(gunzipSync(b).toString());
  const save = await cost([
    () =>
      call(R.versions, "POST", { ...t1, runId: "r1" }, {
        body: {
          kind: "move",
          baseVersionId: "v1",
          reason: "moved by hand",
          assignments: ungz(v.assignments).map((r) => (r[0] === "x00000102" && r[1] === "95-703" ? [r[0], r[1], "95-703 C", true] : r)),
          unplaced: ungz(v.unplaced),
          summary: fx.SUMMARY,
          change: { student: "x00000102", course: "95-703" },
        },
      }),
  ]);
  note("One save (a move)", save.reads);
  assert.ok(save.reads <= SAVE_MAX, `a save cost ${save.reads} reads`);
  const newHead = save.out[0].version.id;
  const ack = await call(R.audit, "POST", t1, { body: { action: "acknowledge", runId: "r1", versionId: newHead, item: "over_max:95-703 C" } });
  const change = await cost([() => tab.load("t1", ["r1"])]);
  note("A version change with Results open", change.reads);
  assert.ok(change.reads <= VERSION_CHANGE_MAX, `a version change cost ${change.reads} reads`);
  assert.ok(change.out[0].some((e) => e.id === ack.event.id), "the new acknowledgement is merged in");
  assert.equal(change.out[0].length, 25, "only the run's claims are kept (the move is not one)");
});

test("Exports: the run's claims and the files run's, the addresses and the filed master; a status reload reads the runs again, scoped", async () => {
  world();
  await call(R.term, "GET", t1);
  const tab = tabStore();
  seedFinalRunClaims(env); // the FINAL run rF the program files come from, beside the draft head r1
  const { reads, out } = await cost([() => tab.load("t1", ["r1", "rF"]), () => call(R.recipients, "GET", {}), () => call(R.dataset, "GET", { ...t1, datasetId: "ds1" })]);
  note("Exports load", reads);
  assert.ok(reads <= EXPORTS_MAX, `Exports load cost ${reads} reads`);
  const whole = (await call(R.audit, "GET", t1)).events;
  for (const p of ["BIDA", "MAM"]) {
    assert.deepEqual(programFileStatus(p, "r1", out[0], "v1"), programFileStatus(p, "r1", whole, "v1"), p);
    assert.deepEqual(programFileStatus(p, "rF", out[0], "vF"), programFileStatus(p, "rF", whole, "vF"), `${p} on the files run`);
  }
  assert.equal(programFileStatus("MAM", "rF", out[0], "vF").state, "marked_sent");
  assert.equal(programFileStatus("BIDA", "rF", out[0], "vF").state, "marked_sent", "an older version's mark counts for the run");
  assert.equal(programFileStatus("BIDA", "r1", out[0], "v1").state, "marked_sent");
  const reload = await cost([() => tab.load("t1", ["r1"], { fresh: true })]);
  assert.ok(reload.reads <= 30, `a status reload cost ${reload.reads} reads`);
});

test("Review: the selected student's events only, the same history the whole log gave; History still reads it whole, once", async () => {
  world();
  seedAdvisorRequest(env, "x00001000"); // the advisors' log names the student too
  await call(R.term, "GET", t1);
  const aid = "x00001000"; // four staff moves and an advisor's request
  const review = await cost([() => call(R.versions, "GET", { ...t1, runId: "r1" }), () => call(R.scoped, "POST", t1, { body: { student: aid } })]);
  note("Review first load", review.reads);
  assert.ok(review.reads <= REVIEW_MAX, `Review first load cost ${review.reads} reads`);
  const whole = (await call(R.audit, "GET", t1)).events;
  // what "History for <student>" shows (review/page.tsx: the events whose student is the one selected), from both
  for (const who of [aid, "x00000001", "x00000102", "nobody"]) {
    const scoped = await call(R.scoped, "POST", t1, { body: { student: who } });
    assert.deepEqual(scoped.events.filter((e) => e.student === who), whole.filter((e) => e.student === who), who);
    assert.equal(scoped.truncated, false);
  }
  assert.equal(review.out[1].events.length, 5, "four moves and the request");
  assert.equal((await fx.call(R.scoped, "POST", { email: fx.ERIN, params: t1, body: { student: "" } }, env)).status, 400);
  assert.equal((await fx.call(R.scoped, "POST", { email: fx.ERIN, params: t1, body: { student: aid, runs: "r1" } }, env)).status, 400);
  const history = await cost([() => call(R.runs, "GET", t1), () => call(R.audit, "GET", t1)]);
  note("History first page", history.reads);
  assert.ok(history.reads <= HISTORY_MAX, `History first page cost ${history.reads} reads`);
  // History after a change on its page: the runs and what was recorded since, not the log again
  const again = await cost([() => call(R.runs, "GET", t1), () => call(R.audit, "GET", t1, { path: qs({ since: history.out[1].asOf }) })]);
  note("History after a change on its page", again.reads);
  assert.ok(again.reads <= 40, `History's reload cost ${again.reads} reads`);
});

test("the scoped route refuses what it can't answer cheaply: three runs, a large recent, a bad run id", async () => {
  world();
  const bad = async (path) => (await fx.call(R.scoped, "GET", { email: fx.ERIN, params: t1, path }, env)).status;
  assert.equal(await bad(qs({ runs: "r1,r2,r3" })), 400);
  assert.equal(await bad(qs({ recent: "51" })), 400);
  assert.equal(await bad(qs({ recent: "x" })), 400);
  assert.equal(await bad(qs({ runs: "../x" })), 400);
  const none = await call(R.scoped, "GET", t1, { path: "/api/x" });
  assert.deepEqual(none.events, []);
  assert.equal(typeof none.asOf, "string");
});

test("Advisor edits today costs one document however long the term: 2,500 earlier advisor changes and 1,500 staff moves today", async () => {
  // review of eb7414b: an `in` query on the advisor actions read every advisor change of the term (2,000 at its cap,
  // in no order, so today's could be the ones cut); the day's counter reads one document
  world();
  await call(R.term, "GET", t1);
  const today = () => cost([() => call(R.scoped, "GET", t1, { path: qs({ today: "1" }) })]);
  const quiet = await today();
  seedOldAdvisorChanges(env, 2_500);
  seedBusyDay(env, 1_500);
  const heavy = await today();
  note("Advisor edits today (the Dashboard's count)", heavy.reads);
  const dashboard = await cost([
    () => call(R.version, "GET", { ...t1, runId: "r1", versionId: "v1" }),
    () => call(R.dataset, "GET", { ...t1, datasetId: "ds1" }),
    () => call(R.scoped, "GET", t1, { path: qs({ runs: "r1", recent: "6", today: "1" }) }),
    () => call(R.rooms, "GET", t1),
    () => call(R.requests, "GET", t1),
  ]);
  note("Dashboard load on that term", dashboard.reads);
  assert.ok(dashboard.reads <= DASHBOARD_MAX, `Dashboard load on a heavy term cost ${dashboard.reads} reads`);
  assert.equal(heavy.reads, quiet.reads, `a heavy term cost ${heavy.reads} reads, a quiet one ${quiet.reads}`);
  assert.ok(heavy.reads <= TODAY_MAX, `the today count cost ${heavy.reads} reads`);
  const whole = (await call(R.audit, "GET", t1)).events;
  assert.equal(heavy.out[0].advisorEditsToday, advisorEditsToday(whole, new Set([fx.ERIN, fx.ED])));
  assert.equal(heavy.out[0].advisorEditsToday, 4);
  assert.deepEqual(heavy.out[0].events, [], "no event is read for the count");
});

test("the counter moves with each advisor change in its own transaction: an edit and its revert count, a staff save does not, and the next day starts at 0", async () => {
  world();
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Edie Advisor" }));
  forgetNoAccess(EDIE);
  const count = async () => (await call(R.scoped, "GET", t1, { path: qs({ today: "1" }) })).advisorEditsToday;
  assert.equal(await count(), 4, "the world's four");
  const head = () => env.db.read("terms/t1/runs/r1").headVersionId;
  const edit = await fx.call(R.advisorChanges, "POST", { email: EDIE, params: t1, body: { reason: "moves to the afternoon", baseVersionId: head(), student: "x00000003", course: "95-703", to: "95-703 C" } }, env);
  assert.equal(edit.status, 201, edit.text);
  assert.equal(await count(), 5, "the edit");
  const revert = await fx.call(R.advisorRevert, "POST", { email: EDIE, params: t1, body: { versionId: edit.json.versionId } }, env);
  assert.ok(revert.status < 300, revert.text);
  assert.equal(await count(), 6, "its revert");
  // a staff save (a move on Review) is no advisor's change
  const v = env.db.read(`terms/t1/runs/r1/versions/${head()}`);
  const ungz = (b) => JSON.parse(gunzipSync(b).toString());
  await call(R.versions, "POST", { ...t1, runId: "r1" }, {
    body: {
      kind: "move",
      baseVersionId: head(),
      reason: "moved by hand",
      assignments: ungz(v.assignments).map((r) => (r[0] === "x00000102" && r[1] === "95-703" ? [r[0], r[1], "95-703 C", true] : r)),
      unplaced: ungz(v.unplaced),
      summary: fx.SUMMARY,
      change: { student: "x00000102", course: "95-703" },
    },
  });
  assert.equal(await count(), 6, "a staff save is not counted");
  const whole = (await call(R.audit, "GET", t1)).events;
  assert.equal(advisorEditsToday(whole, new Set([fx.ERIN, fx.ED])), 6, "the count agrees with the log");
  // tomorrow: a new day's document, none yet
  const real = Date.now;
  Date.now = () => real() + 86_400_000;
  try {
    assert.equal(await count(), 0, "a new day starts at 0");
  } finally {
    Date.now = real;
  }
});

test("the scoped route answers whoever GET …/audit answers: a viewer, and a super admin on a deleted term", async () => {
  world();
  env.db.docs.set("access/ed@school.edu", { ...env.db.read("access/ed@school.edu"), role: "viewer" });
  forgetNoAccess(fx.ED);
  const as = async (email, mod, path = "/api/x?runs=r1") => (await fx.call(mod, "GET", { email, params: t1, path }, env)).status;
  assert.equal(await as(fx.ED, R.scoped), 200, "a read-only viewer reads it, as the whole log");
  env.seed("workspaces/ws1/members/owner@example.edu", { role: "admin", invitedBy: fx.ERIN }); // the App owner, a member here
  env.db.docs.set("terms/t1", { ...env.db.read("terms/t1"), status: "deleted" });
  for (const mod of [R.audit, R.scoped]) {
    assert.equal(await as(fx.SUPER, mod), 200, "a super admin reads a deleted term's log");
    assert.equal(await as(fx.ERIN, mod), 404, "anyone else: not found");
  }
});

test("PR 4a.1: the seats read again (the term's seats counter moved, or focus) and the advisors' live refresh with the seats now stay small", async () => {
  world();
  await call(R.term, "GET", t1);
  // a colleague lowers a room: the term's seats counter moves (what wakes the open tab), then that tab reads the
  // capacities again: the workspace document
  const seen = env.db.read("term_live/t1")?.seats ?? 0;
  await call(R.rooms, "PATCH", t1, { body: { room: "HBH 1202", seats: 45 } });
  assert.equal(env.db.read("term_live/t1").seats, seen + 1, "the open tab's counter moved");
  const seats = await cost([() => call(R.rooms, "GET", t1)]);
  note("Seats read again (a colleague's change)", seats.reads);
  assert.ok(seats.reads <= SEATS_MAX, `the seats re-read cost ${seats.reads} reads`);
  // the advisor's light refetch: the term, the version and dataset (cached once read) and, PR 4a.1, the workspace's
  // seats; a second one after a seats change costs the same, never the log
  const ANN = "ann@school.edu";
  forgetNoAccess(ANN);
  const live = async () => {
    const r = await fx.call(R.advisorTerm, "GET", { email: ANN, params: t1, path: qs({ live: "1", run: "r1", version: "v1", since: "v1" }) }, env);
    assert.equal(r.status, 200, r.text);
    return r.json;
  };
  await live(); // the access row and the run warm, as on a tab that has been open
  const refresh = await cost([live]);
  note("Advisor live refresh (with the seats now)", refresh.reads);
  assert.ok(refresh.reads <= ADVISOR_LIVE_MAX, `the advisor's live refresh cost ${refresh.reads} reads`);
  assert.equal(refresh.out[0].view.seatsUnknown, undefined, "the seats were read");
});

test("2026-11-19 (review of #143, LOW 3): a room save that changes nothing never reads the workspace's terms", async () => {
  world();
  // more terms in the workspace: each one is a read of the `terms where workspaceId ==` query a real change makes
  for (let i = 0; i < 6; i++) env.seed(`terms/tmore${i}`, { ...env.db.read("terms/t2"), name: `Fall ${2030 + i}` });
  await call(R.term, "GET", t1);
  await call(R.rooms, "PATCH", t1, { body: { room: "HBH 1202", seats: 45 } }); // a real change: 45 is the saved number
  const state = () => [env.db.read("term_live/t1").seats, env.db.read("term_live/tmore0")?.seats ?? 0, env.db.list("terms/t1/audit").length, env.db.writes];
  const before = state();
  const noop = async (what, body, check) => {
    const { reads, out } = await cost([() => call(R.rooms, "PATCH", t1, { body })]);
    note(what, reads);
    assert.ok(reads <= ROOMS_NOOP_MAX, `${what} cost ${reads} reads`);
    check(out[0]);
    assert.deepEqual(state(), before, `${what}: nothing written, no seats counter moved`);
  };
  await noop("A list of rooms, each already at that number", { rooms: [{ room: "HBH 1202", seats: 45 }] }, (r) => assert.deepEqual([r.changed, r.skipped], [[], []]));
  await noop("A list of rooms, each skipped (the saved number is not the one expected)", { rooms: [{ room: "HBH 1202", seats: 50, expect: 30 }] }, (r) =>
    assert.deepEqual([r.changed, r.skipped], [[], [{ room: "HBH 1202", now: 45 }]]),
  );
  await noop("Remove a room that is neither saved nor on file", { room: "ZZZ 9999", remove: true }, (r) => assert.deepEqual(r.roomCaps.map((c) => [c.room, c.seats]), [["HBH 1202", 45]]));
  // a real change still reads the terms (before its first write) and moves every live term's seats counter
  const real = await cost([() => call(R.rooms, "PATCH", t1, { body: { rooms: [{ room: "HBH 1202", seats: 44 }] } })]);
  assert.deepEqual(real.out[0].changed, [{ room: "HBH 1202", before: 45, after: 44 }]);
  assert.ok(real.reads > ROOMS_NOOP_MAX, `a real change reads the workspace's terms (${real.reads} reads)`);
  assert.deepEqual([env.db.read("term_live/t1").seats, env.db.read("term_live/tmore0").seats], [before[0] + 1, before[1] + 1]);
  const gone = await call(R.rooms, "PATCH", t1, { body: { room: "HBH 1202", remove: true } });
  assert.deepEqual(gone.roomCaps, []);
  assert.deepEqual([env.db.read("term_live/t1").seats, env.db.read("term_live/tmore0").seats], [before[0] + 2, before[1] + 2], "a remove that changes something bumps them too");
});
