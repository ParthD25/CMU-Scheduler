// node --test src/lib/round6-budget.test.mjs — round 6 §3.5: the Spark budget with the chain on, measured on the REAL
// route handlers with the in-memory store's counters. Each kind of event the brief's two days list is called through
// its route (a staff edit, an advisor edit, a sign-in, a denied sign-in, a served file, an advisor workbook, a program
// email, an access change), so the cost per event is everything the request reads and writes, the chain entry
// included. Round 5's live-update overhead (other tabs' listener reads and refetches) is measured here again the way
// src/lib/term-live.test.mjs does. The two days are then:
//   realistic  Erin + 4 advisors: 150 changes, 10 sign-ins, 15 exports, 5 emails, 5 access changes
//   bad        15 viewers: 300 changes, 45 sign-ins, 80 exports, 30 emails, 20 access changes, 200 denied sign-ins
// plus at most 2,000 reads for one [Check now]. The bad day must stay under 35k reads and 15k writes (§3.5).
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { forgetPending } = await import("./owner.ts");
const { VERIFY_BATCH } = await import("./audit-chain.ts");
const { seqOf } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  me: await route("me"),
  versions: await route("terms/[termId]/runs/[runId]/versions"),
  advChanges: await route("advisor/terms/[termId]/changes"),
  file: await route("files/[id]"),
  advFile: await route("advisor/terms/[termId]/files/[program]"),
  access: await route("access"),
  live: await route("terms/[termId]/live"),
  advisorTerm: await route("advisor/terms/[termId]"),
};

const EDIE = "edie@school.edu"; // BIDA advisor, Can edit, downloads on
const ANN = "ann@school.edu"; // BIDA advisor (legacy row: read only, downloads on)
const t1 = { termId: "t1" };

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Edie Advisor" }));
  for (const e of [EDIE, ANN, fx.ERIN, fx.ED, fx.SUPER]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  forgetPending();
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const headId = () => env.db.read("terms/t1/runs/r1").headVersionId;
const live = () => env.db.read("term_live/t1") ?? {};

/** Reads, writes and chain entries of `n` calls of `fn` (each must succeed), per call. */
async function cost(n, fn) {
  const r0 = env.db.reads;
  const w0 = env.db.writes;
  const s0 = seqOf(env);
  for (let i = 0; i < n; i++) {
    const r = await fn(i);
    assert.ok(r.status < 300, `${r.status} ${r.text.slice(0, 200)}`);
  }
  return { reads: (env.db.reads - r0) / n, writes: (env.db.writes - w0) / n, entries: (seqOf(env) - s0) / n };
}

const staffEdit = (i) =>
  call(R.versions, "POST", {
    email: fx.ERIN,
    params: { termId: "t1", runId: "r1" },
    body: { kind: i % 2 === 0 ? "lock" : "unlock", baseVersionId: headId(), reason: "keep it", change: { student: "x00000101", course: "93-801" } },
  });
const advisorEdit = (i) =>
  call(R.advChanges, "POST", {
    email: EDIE,
    params: t1,
    body: { student: "x00000003", course: "95-703", to: i % 2 === 0 ? "95-703 C" : "95-703 B", reason: "moves to the afternoon", baseVersionId: headId() },
  });

/** The editing tab's own refresh after its own edit (My changes, the version and audit deltas): round 5 measured
 *  about 30 server reads per edit all-in in the browser (.round5/REPORT.md, "All-in cost of a change"), of which the
 *  edit request itself is measured here; the rest is added per change. */
const OWN_REFRESH_READS = 22;

const DAY = {
  realistic: { changes: 150, signIns: 10, exports: 15, emails: 5, accessChanges: 5, denied: 0, viewers: 5 },
  bad: { changes: 300, signIns: 45, exports: 80, emails: 30, accessChanges: 20, denied: 200, viewers: 15 },
};

test("the budget with the chain on: a realistic day and a bad day, measured on the real routes (§3.5)", async () => {
  fresh();
  const per = {};
  // a change: half staff (Erin's lock toggle), half advisor (Edie's direct edit), as round 5 measured
  per.staffEdit = await cost(10, staffEdit);
  per.advisorEdit = await cost(10, advisorEdit);
  per.change = { reads: (per.staffEdit.reads + per.advisorEdit.reads) / 2, writes: (per.staffEdit.writes + per.advisorEdit.writes) / 2, entries: (per.staffEdit.entries + per.advisorEdit.entries) / 2 };
  // a sign-in: a full /api/me with a new session each time (a new auth_time: the chain logs it)
  let authTime = Math.floor(Date.now() / 1000) - 3_600;
  per.signIn = await cost(10, () => {
    authTime += 60;
    const req = new Request("http://localhost/api/me", { headers: { authorization: env.token(fx.ED, { authTime }) } });
    return R.me.GET(req, { params: Promise.resolve({}) }).then(async (res) => ({ status: res.status, text: await res.text() }));
  });
  // a denied sign-in: an outsider's first call (its 3-second "no access" memo cleared each time, the worst case)
  per.denied = await cost(10, (i) => {
    const who = `outsider${i}@school.edu`;
    forgetNoAccess(who);
    return call(R.me, "GET", { email: who });
  });
  // an export: half a served file (staff), half the advisor workbook
  per.file = await cost(10, () => call(R.file, "GET", { email: fx.ERIN, params: { id: "fbida" }, path: "/api/files/fbida" }));
  per.workbook = await cost(10, () => call(R.advFile, "GET", { email: ANN, params: { termId: "t1", program: "BIDA" } }));
  per.export = { reads: (per.file.reads + per.workbook.reads) / 2, writes: (per.file.writes + per.workbook.writes) / 2, entries: (per.file.entries + per.workbook.entries) / 2 };
  // an access change: half adds, half removes of a staff row (the response lists the access page: the expensive part)
  per.access = await cost(10, (i) => {
    const who = `pat${Math.floor(i / 2)}@school.edu`;
    forgetNoAccess(who);
    return call(R.access, "POST", { email: fx.SUPER, body: i % 2 === 0 ? { action: "add", email: who, role: "editor" } : { action: "remove", email: who } });
  });
  // an email send: what the send-and-log path costs (chain-wiring.test.mjs measures the full program-file route at 15
  // reads and 3 writes with its stubbed provider; the provider seam is the settings agent's, so it is taken from there)
  per.email = { reads: 15, writes: 3, entries: 1 };

  // round 5's live overhead: every other tab's listener read (1 per viewer per change) and the relevant refetches
  const viewersStaff = [fx.ERIN, "s1@school.edu", "s2@school.edu", "s3@school.edu", "s4@school.edu"];
  for (const e of viewersStaff.slice(1)) {
    env.seed(`access/${e}`, { role: "viewer", download: true, name: null, addedBy: fx.SUPER, addedAt: fx.past(5), updatedBy: fx.SUPER, updatedAt: fx.past(5) });
    env.seed(`workspaces/ws1/members/${e}`, { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(5) });
    forgetNoAccess(e);
  }
  const bidaViewers = Array.from({ length: 6 }, (_, i) => `bida${i}@school.edu`);
  for (const e of bidaViewers) {
    env.seed(`access/${e}`, fx.advisorDoc(["BIDA"]));
    forgetNoAccess(e);
  }
  async function refetchPerChange(staff, advisors, n = 10) {
    let reads = 0;
    for (let i = 0; i < n; i++) {
      const since = live().headVersionId ?? headId();
      assert.ok((await advisorEdit(i + 100)).status < 300);
      const L = live();
      const q = `run=${L.headRunId}&version=${L.headVersionId}&since=${since}`;
      const r0 = env.db.reads;
      for (const e of staff) await call(R.live, "GET", { email: e, params: t1, path: `/api/x?${q}` });
      for (const e of advisors) await call(R.advisorTerm, "GET", { email: e, params: t1, path: `/api/x?live=1&${q}` });
      reads += env.db.reads - r0;
    }
    return reads / n;
  }
  const liveRealistic = await refetchPerChange([fx.ERIN], bidaViewers.slice(0, 2));
  const liveBad = await refetchPerChange(viewersStaff, bidaViewers);

  const total = (d, liveRefetch) => {
    const reads =
      d.changes * per.change.reads +
      d.signIns * per.signIn.reads +
      d.denied * per.denied.reads +
      d.exports * per.export.reads +
      d.emails * per.email.reads +
      d.accessChanges * per.access.reads +
      d.changes * (d.viewers + liveRefetch) + // other tabs: one listener read each, plus the refetches
      d.changes * OWN_REFRESH_READS + // the editing tab's own refresh
      d.viewers + // one listener attach per viewer
      VERIFY_BATCH; // one [Check now]
    const writes =
      d.changes * per.change.writes +
      d.signIns * per.signIn.writes +
      d.denied * per.denied.writes +
      d.exports * per.export.writes +
      d.emails * per.email.writes +
      d.accessChanges * per.access.writes +
      2; // the [Check now] entry and its head (the checkpoint write is a third)
    const entries =
      d.changes * per.change.entries + d.signIns * per.signIn.entries + d.denied * Math.min(1, per.denied.entries) + d.exports * per.export.entries + d.emails + d.accessChanges * per.access.entries;
    return { reads: Math.round(reads), writes: Math.round(writes), entries: Math.round(entries) };
  };
  const realistic = total(DAY.realistic, liveRealistic);
  const badDay = total(DAY.bad, liveBad);
  const fmt = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? Math.round(v * 10) / 10 : v]));
  for (const [k, v] of Object.entries(per)) console.log(`# per ${k}: ${JSON.stringify(fmt(v))}`);
  console.log(`# live refetch reads per change: realistic ${liveRealistic.toFixed(1)}, bad ${liveBad.toFixed(1)}`);
  console.log(`# realistic day, all-in: ${realistic.reads} reads, ${realistic.writes} writes, ${realistic.entries} chain entries`);
  console.log(`# bad day, all-in: ${badDay.reads} reads, ${badDay.writes} writes, ${badDay.entries} chain entries`);
  // the chain itself costs 1 read + 2 writes per entry, inside the request that writes it
  assert.ok(per.change.entries === 1 && per.export.entries === 1 && per.signIn.entries === 1, JSON.stringify(per));
  assert.ok(per.denied.entries <= 1, "a denied sign-in writes at most one entry (capped at 200 a day)");
  assert.ok(badDay.reads < 35_000, `bad day ${badDay.reads} reads is over 35k`);
  assert.ok(badDay.writes < 15_000, `bad day ${badDay.writes} writes is over 15k`);
  assert.ok(realistic.reads < badDay.reads && realistic.writes < badDay.writes);
});
