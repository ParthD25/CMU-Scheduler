// node --test src/lib/advisor-routes.test.mjs — brief 4: the server enforces advisor scope. Calls the REAL Next route
// handlers against an in-memory Firestore (src/lib/test-firestore.mjs, through the NODE_ENV=test seam), so these tests
// prove what the server refuses: a BIDA advisor gets 403 for MAM data, for other terms and for every staff route;
// expiry and removal take effect on the next request; change requests are checked, approved, rejected and re-checked.
import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { ADVISOR_NOT_STAFF, scopeRefusal, CHANGE_REQUESTS_PER_HOUR, ADVISOR_ASK_PER_HOUR } = await import("./advisors.ts");
const { READ_ONLY_ASK } = await import("./ask-auto.ts");
const { Timestamp } = await import("firebase-admin/firestore");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  me: await route("me"),
  advisor: await route("advisor"),
  term: await route("advisor/terms/[termId]"),
  targets: await route("advisor/terms/[termId]/targets"),
  requests: await route("advisor/terms/[termId]/requests"),
  files: await route("advisor/terms/[termId]/files/[program]"),
  ask: await route("advisor/terms/[termId]/ask"),
  staffRequests: await route("terms/[termId]/requests"),
  access: await route("access"),
  advisors: await route("access/advisors"),
  check: await route("access/advisors/check"),
  assistantAsk: await route("assistant/ask"),
};

const ANN = "ann@school.edu";
const BOB = "bob@school.edu";
const EMAILS = [ANN, BOB, fx.ERIN, fx.ED, fx.SUPER, "duo@school.edu", "old@school.edu", "renamed@school.edu", "newest@school.edu", "fall26@school.edu", "personal.advisor@example.com", "ws2adv@school.edu"];

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of EMAILS) forgetNoAccess(e);
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const t1 = { termId: "t1" };
const request = (email, body) => call(R.requests, "POST", { email, params: t1, body: { runId: "r1", versionId: "v1", ...body } });
/** Advisor-caused events live in terms/{t}/audit_advisor (views, questions, requests, withdrawals); staff decisions
 *  and edits in terms/{t}/audit. History merges both. */
const ADVISOR_EVENTS = new Set(["advisor_view", "advisor_asked", "change_requested", "change_withdrawn"]);
const audit = (action) => env.db.list(ADVISOR_EVENTS.has(action) ? "terms/t1/audit_advisor" : "terms/t1/audit").filter((e) => e.action === action);
const accessLog = (action) => env.db.list("access_log").filter((e) => e.action === action);
const ymd = (days) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const MAM_TRACES = ["x00000101", "x00000102", "Mary Mam", "Max Mam", "93-801"];
const noMam = (text, where) => {
  for (const t of MAM_TRACES) assert.ok(!text.includes(t), `${where} leaked ${t}`);
};

// ---------- scope: programs and terms ----------
test("advisor home lists only the granted, live terms of the advisor's workspace", async () => {
  fresh();
  const ann = await call(R.advisor, "GET", { email: ANN });
  assert.equal(ann.status, 200);
  assert.deepEqual(ann.json.terms.map((t) => t.id), ["t1"]);
  assert.deepEqual(ann.json.programs, ["BIDA"]);
  // "the newest term only": Fall 2028 is newer but deleted (drops out); another workspace's term never counts
  const newest = await call(R.advisor, "GET", { email: "newest@school.edu" });
  assert.deepEqual(newest.json.terms.map((t) => t.id), ["t1"]);
  const fall26 = await call(R.advisor, "GET", { email: "fall26@school.edu" });
  assert.deepEqual(fall26.json.terms.map((t) => t.id), ["t2"]);
});

test("a BIDA advisor's term view holds BIDA students only: no MAM id, name or MAM-only course", async () => {
  fresh();
  const r = await call(R.term, "GET", { email: ANN, params: t1 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.view.students.map((s) => s.andrewId), fx.BIDA);
  assert.ok(r.json.view.assignments.every((a) => fx.BIDA.includes(a[0])));
  noMam(r.text, "term view");
  // seats count every student (MAM included) but never name them: 95-703 A is 3 / 3
  const a = r.json.view.sections.find((s) => s.key === "95-703 A");
  assert.equal(a.load, 3);
  assert.equal(a.seatsLeft, 0);
  assert.deepEqual(Object.keys(r.json.files), ["BIDA"]);
  assert.equal(r.json.files.BIDA.filename, "Fall-2027-BIDA-advisor_BIDA-20271001.xlsx");
});

test("another term is 403 with the advisor's scope; a deleted or unknown term is 404", async () => {
  fresh();
  const other = await call(R.term, "GET", { email: ANN, params: { termId: "t2" } });
  assert.equal(other.status, 403);
  assert.equal(other.json.error, scopeRefusal(["BIDA"], ["Fall 2027"]));
  assert.equal((await call(R.term, "GET", { email: ANN, params: { termId: "tother" } })).status, 403); // other workspace
  assert.equal((await call(R.term, "GET", { email: ANN, params: { termId: "t9" } })).status, 404); // deleted
  assert.equal((await call(R.term, "GET", { email: ANN, params: { termId: "nope123" } })).status, 404);
  // the same gate on every advisor route
  assert.equal((await call(R.targets, "POST", { email: ANN, params: { termId: "t2" }, body: { student: "x00000001", course: "95-703" } })).status, 403);
  assert.equal((await call(R.ask, "POST", { email: ANN, params: { termId: "t2" }, body: { question: "summary" } })).status, 403);
  assert.equal((await call(R.files, "GET", { email: ANN, params: { termId: "t2", program: "BIDA" } })).status, 403);
  const otherTerm = await call(R.requests, "POST", { email: ANN, params: { termId: "t2" }, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "fits" } });
  assert.equal(otherTerm.status, 403);
});

test("a MAM student is 403 for a BIDA advisor on targets and requests; a BIDA student works", async () => {
  fresh();
  const mam = await call(R.targets, "POST", { email: ANN, params: t1, body: { student: "x00000101", course: "95-703" } });
  assert.equal(mam.status, 403);
  assert.ok(!mam.text.includes("MAM") && !mam.text.includes("Mary"), mam.text);
  const req = await request(ANN, { student: "x00000102", course: "95-703", to: "95-703 C", reason: "please" });
  assert.equal(req.status, 403);
  const ok = await call(R.targets, "POST", { email: ANN, params: t1, body: { student: "x00000003", course: "95-703" } });
  assert.equal(ok.status, 200);
  const verdict = Object.fromEntries(ok.json.targets.map((t) => [t.key, t.verdict]));
  assert.deepEqual(verdict, { "95-703 A": "full", "95-703 B": "current", "95-703 C": "ok" });
  // the program workbook: own program downloads (audited); another program is 403
  const file = await call(R.files, "GET", { email: ANN, params: { termId: "t1", program: "BIDA" } });
  assert.equal(file.status, 200);
  assert.equal(file.text, "PK fake workbook for BIDA");
  assert.match(file.headers.get("content-disposition"), /advisor_BIDA/);
  assert.equal((await call(R.files, "GET", { email: ANN, params: { termId: "t1", program: "MAM" } })).status, 403);
  assert.ok(audit("advisor_view").some((e) => e.meta.file && e.meta.program === "BIDA"));
});

test("an advisor for two programs sees both; a renamed program is reported, never guessed", async () => {
  fresh();
  const duo = await call(R.term, "GET", { email: "duo@school.edu", params: t1 });
  assert.deepEqual(duo.json.view.students.map((s) => s.andrewId).sort(), [...fx.BIDA, ...fx.MAM].sort());
  const renamed = await call(R.term, "GET", { email: "renamed@school.edu", params: t1 });
  assert.equal(renamed.status, 200);
  assert.deepEqual(renamed.json.view.students, []);
  assert.deepEqual(renamed.json.view.missingPrograms, ["BIDA-OLD"]);
});

// ---------- staff routes ----------
const STAFF_ROUTES = [
  ["owner/transfer", "GET", {}], // round 6: owner-only, so an advisor is refused like on every staff route
  ["owner/transfer", "POST", {}],
  ["owner/co-owners", "POST", {}], // round 9: the App owner chooses co-owners
  ["owner/audit/verify", "POST", {}],
  ["owner/audit/alert", "GET", {}], // security T1.9
  ["owner/system", "GET", {}],
  ["owner/logs", "GET", {}], // 2026-11-09: the owner's Logs
  ["owner/logs/count", "GET", {}],
  ["owner/logs/resolve", "POST", {}],
  ["owner/logs/export", "GET", {}],
  ["owner/scheduling-review", "GET", {}],
  ["owner/scheduling-rules", "GET", {}],
  ["owner/scheduling-rules", "POST", {}],
  ["owner/scheduling-review/[id]/resolve", "POST", { id: "a".repeat(64) }],
  ["owner/scheduling-review/[id]", "DELETE", { id: "a".repeat(64) }],
  ["settings/secrets", "GET", {}], // round 6 §4.3: owner-only
  ["settings/secrets", "POST", {}],
  ["terms/[termId]/purge", "POST", t1],
  ["terms/[termId]/restore", "POST", t1], // round 9
  ["access/signout", "POST", {}],
  ["files/failures/[id]", "DELETE", { id: "gap1" }], // 2026-11-05 (Set B QA): a filing gap dismissed, staff only
  ["files/failures", "DELETE", {}], // 2026-11-14: a term's filing gaps dismissed at once, staff only
  ["me/tour", "POST", {}], // round 11: the walkthrough is staff's; advisors have their own view
  ["access/advisors/requests", "GET", {}], // round 10 (A4): the Advisors tab's queue
  ["terms", "GET", {}],
  ["terms", "POST", {}],
  ["terms/[termId]", "GET", t1],
  ["terms/[termId]", "PATCH", t1],
  ["terms/[termId]/audit", "GET", t1],
  ["terms/[termId]/audit", "POST", t1],
  ["terms/[termId]/audit/scoped", "GET", t1], // PR Q
  ["terms/[termId]/choices", "GET", t1],
  ["terms/[termId]/choices", "POST", t1],
  ["terms/[termId]/compare", "GET", t1],
  ["terms/[termId]/log", "GET", t1], // round 10 stream V
  ["terms/[termId]/changelog", "GET", t1],
  ["terms/[termId]/datasets", "GET", t1],
  ["terms/[termId]/datasets", "POST", t1],
  ["terms/[termId]/datasets/[datasetId]", "GET", { termId: "t1", datasetId: "ds1" }],
  ["terms/[termId]/mappings", "POST", t1],
  ["terms/[termId]/live", "GET", t1],
  ["terms/[termId]/changes", "GET", t1],
  ["terms/[termId]/changes", "POST", t1],
  ["terms/[termId]/changes/revert", "POST", t1],
  ["terms/[termId]/check", "POST", t1], // 2026-11-20: the check after a build
  ["terms/[termId]/check/clarifications", "POST", t1],
  ["terms/[termId]/check/rules", "POST", t1],
  ["terms/[termId]/withdrawals", "POST", t1],
  ["terms/[termId]/rooms", "GET", t1], // round 9
  ["terms/[termId]/rooms", "PATCH", t1],
  ["terms/[termId]/room-decisions", "GET", t1], // PR 4b-1
  ["terms/[termId]/room-decisions", "POST", t1],
  ["terms/[termId]/requests", "GET", t1],
  ["terms/[termId]/requests", "POST", t1],
  ["terms/[termId]/runs", "GET", t1],
  ["terms/[termId]/runs", "POST", t1],
  ["terms/[termId]/runs/[runId]", "GET", { termId: "t1", runId: "r1" }],
  ["terms/[termId]/runs/[runId]", "PATCH", { termId: "t1", runId: "r1" }],
  ["terms/[termId]/runs/[runId]/restore", "POST", { termId: "t1", runId: "r1" }],
  ["terms/[termId]/runs/[runId]/advisor-workbooks", "POST", { termId: "t1", runId: "r1" }], // round 2 audit
  ["terms/[termId]/runs/[runId]/versions", "GET", { termId: "t1", runId: "r1" }],
  ["terms/[termId]/runs/[runId]/versions", "POST", { termId: "t1", runId: "r1" }],
  ["terms/[termId]/runs/[runId]/versions/[versionId]", "GET", { termId: "t1", runId: "r1", versionId: "v1" }],
  ["files", "GET", {}],
  ["files", "POST", {}],
  ["files/[id]", "GET", { id: "fbida" }],
  ["files/[id]", "DELETE", { id: "fbida" }],
  ["files/zip", "GET", {}],
  ["workspaces", "GET", {}],
  ["workspaces/[workspaceId]/members", "GET", { workspaceId: "ws1" }],
  ["workspaces/[workspaceId]/members", "POST", { workspaceId: "ws1" }],
  ["access", "GET", {}],
  ["access", "POST", {}],
  ["access/review", "GET", {}], // security T1.2
  ["access/advisors", "GET", {}],
  ["access/advisors", "POST", {}],
  ["access/advisors/check", "POST", {}],
  ["assistant/ask", "GET", {}],
  ["assistant/ask", "POST", {}],
  ["settings/program-recipients", "GET", {}],
  ["settings/program-recipients", "PATCH", {}],
  // round 10 stream O: the platform operator's Monitor
  ["monitor/summary", "GET", {}],
  ["monitor/events", "GET", {}],
  ["monitor/errors", "GET", {}],
  ["monitor/platform", "GET", {}],
];

test("every staff route answers 403 to an advisor (with a valid term, run and version id)", async () => {
  fresh();
  for (const [path, method, params] of STAFF_ROUTES) {
    const mod = await route(path);
    const r = await call(mod, method, { email: ANN, params, body: method === "GET" ? undefined : {}, path: `/api/${path}?a=r1:v1&b=r1:v1` });
    assert.equal(r.status, 403, `${method} /api/${path} answered ${r.status}: ${r.text}`);
    assert.equal(r.json.error, ADVISOR_NOT_STAFF, `${method} /api/${path}`);
  }
  // nothing was written by those calls
  assert.equal(env.db.read("terms/t1/runs/r1").versionCounter, 1);
  assert.ok(env.db.read("archives/fbida").deleted === false);
});

test("the staff-route list above covers every API route outside the advisor's own (a new route can't skip the check)", () => {
  const root = fileURLToPath(API);
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name === "route.ts") found.push(relative(root, dir).split("\\").join("/"));
    }
  };
  walk(root);
  const covered = new Set(STAFF_ROUTES.map(([p]) => p));
  // the advisor's own routes, and the ones any signed-in person may call about themselves (each tested on its own;
  // round 10 (F3): an error report, error-log.test.mjs)
  const own = (p) => p === "advisor" || p.startsWith("advisor/") || p === "me" || p === "firebase-init" || p === "ask/prefs" || p === "errors";
  const missing = found.filter((p) => !own(p) && !covered.has(p));
  assert.deepEqual(missing, [], `add these routes to STAFF_ROUTES: ${missing.join(", ")}`);
});

test("/api/me tells an advisor their grant and gives them no workspace or staff list", async () => {
  fresh();
  const r = await call(R.me, "GET", { email: ANN });
  assert.equal(r.status, 200);
  assert.equal(r.json.role, "advisor");
  assert.deepEqual(r.json.advisor.programs, ["BIDA"]);
  assert.deepEqual(r.json.workspaces, []);
  assert.deepEqual(r.json.staff, []);
});

// ---------- expiry, removal, staff wins, .edu ----------
test("an expired advisor (an open tab) is told the date on the next request, on every route", async () => {
  fresh();
  const old = await call(R.advisor, "GET", { email: "old@school.edu" });
  assert.equal(old.status, 403);
  assert.match(old.json.error, /^Your advisor access ended on [A-Z][a-z]{2} \d{1,2}, \d{4}\. Ask the program office to extend it\.$/);
  assert.equal((await call(R.term, "GET", { email: "old@school.edu", params: t1 })).json.error, old.json.error);
  assert.equal((await call(await route("terms"), "GET", { email: "old@school.edu" })).json.error, old.json.error);
  const me = await call(R.me, "GET", { email: "old@school.edu" });
  assert.equal(me.json.role, null);
  assert.ok(me.json.advisorExpiredAt);
  // expiry during a session: the very next request is refused
  assert.equal((await call(R.term, "GET", { email: ANN, params: t1 })).status, 200);
  env.db.seed("access/ann@school.edu", fx.advisorDoc(["BIDA"], { expiresAt: Timestamp.fromMillis(Date.now() - 1000) }));
  const next = await call(R.term, "GET", { email: ANN, params: t1 });
  assert.equal(next.status, 403);
  assert.match(next.json.error, /Your advisor access ended on/);
});

test("removal: at once on the instance that removed (and after the 60-second cache elsewhere); never a stale grant after", async () => {
  fresh();
  assert.equal((await call(R.term, "GET", { email: ANN, params: t1 })).status, 200);
  // PR Q (approved): another instance, or the console, removed the row; this instance remembers the grant up to a minute
  env.db.docs.delete("access/ann@school.edu");
  assert.equal((await call(R.term, "GET", { email: ANN, params: t1 })).status, 200, "the remembered grant, inside the minute");
  forgetNoAccess(ANN); // what the removing instance does on its own write (and what the minute's end does here)
  const r = await call(R.term, "GET", { email: ANN, params: t1 });
  assert.equal(r.status, 403);
  assert.match(r.json.error, /doesn't have access/);
  assert.equal((await call(R.me, "GET", { email: ANN })).json.role, null);
  assert.equal(env.db.list("audit_signin").length, 1); // the denied sign-in is recorded (domain only)
});

test("a non-.edu address is never an advisor, not even with a hand-written row; Add refuses it", async () => {
  fresh();
  const personal = await call(R.advisor, "GET", { email: "personal.advisor@example.com" });
  assert.equal(personal.status, 403);
  assert.match(personal.json.error, /doesn't have access/, "never 'your access ended' for a row that never counted");
  assert.equal((await call(R.me, "GET", { email: "personal.advisor@example.com" })).json.advisorExpiredAt, null);
  const add = await call(R.advisors, "POST", {
    email: fx.ERIN,
    body: { action: "add", email: "someone@example.com", programs: ["BIDA"], terms: ["t1"], newestTermOnly: false, expiresYmd: ymd(30) },
  });
  assert.equal(add.status, 400);
  assert.match(add.json.error, /\.edu/);
});

test("staff wins: a staff account is never an advisor, and a staff add over an advisor row converts it (logged)", async () => {
  fresh();
  const staffAsAdvisor = await call(R.advisor, "GET", { email: fx.ERIN });
  assert.equal(staffAsAdvisor.status, 403);
  assert.match(staffAsAdvisor.json.error, /Staff accounts use the regular pages/);
  const overStaff = await call(R.advisors, "POST", {
    email: fx.ERIN,
    body: { action: "add", email: fx.ED, programs: ["BIDA"], terms: ["t1"], newestTermOnly: false, expiresYmd: ymd(30) },
  });
  assert.equal(overStaff.status, 400);
  assert.match(overStaff.json.error, /staff access/);
  const convert = await call(R.access, "POST", { email: fx.SUPER, body: { action: "add", email: ANN, role: "editor" } });
  assert.equal(convert.status, 201);
  assert.equal(env.db.read("access/ann@school.edu").role, "editor");
  assert.equal(env.db.read("access/ann@school.edu").programs, undefined);
  assert.equal(accessLog("advisor_remove").filter((e) => e.email === ANN).length, 1);
  assert.equal(accessLog("add").filter((e) => e.email === ANN).length, 1);
  assert.ok(!convert.json.people.some((p) => p.role === "advisor"), "advisor rows never show in the staff list");
  const changeAdvisorAsStaff = await call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: BOB, role: "admin" } });
  assert.equal(changeAdvisorAsStaff.status, 400);
  assert.match(changeAdvisorAsStaff.json.error, /is an advisor/);
});

test("Access › Advisors: add, extend and remove are admin-only, checked and logged", async () => {
  fresh();
  const body = { action: "add", email: "new@school.edu", programs: ["BIDA"], terms: ["t1"], newestTermOnly: false, expiresYmd: ymd(20), note: "Fall advising" };
  assert.equal((await call(R.advisors, "POST", { email: fx.ED, body })).status, 403); // editors can't manage access
  assert.equal((await call(R.advisors, "POST", { email: fx.ERIN, body: { ...body, programs: ["NOPE"] } })).status, 400); // not in the files
  assert.equal((await call(R.advisors, "POST", { email: fx.ERIN, body: { ...body, expiresYmd: ymd(400) } })).status, 400); // > a year
  assert.equal((await call(R.advisors, "POST", { email: fx.ERIN, body: { ...body, terms: ["t9"] } })).status, 400); // deleted term
  const add = await call(R.advisors, "POST", { email: fx.ERIN, body });
  assert.equal(add.status, 201);
  const row = add.json.advisors.find((a) => a.email === "new@school.edu");
  assert.equal(row.status, "active");
  assert.deepEqual(row.termNames, ["Fall 2027"]);
  assert.equal(row.note, "Fall advising");
  assert.equal((await call(R.advisors, "POST", { email: fx.ERIN, body })).status, 409); // already an advisor
  const ext = await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "extend", email: "new@school.edu", expiresYmd: ymd(60), terms: ["t2"] } });
  assert.equal(ext.status, 200);
  assert.deepEqual(ext.json.advisors.find((a) => a.email === "new@school.edu").terms, ["t1", "t2"]);
  const extLog = accessLog("advisor_extend").find((e) => e.email === "new@school.edu");
  assert.ok(extLog.previousExpiresAt && extLog.expiresAt && extLog.previousExpiresAt !== extLog.expiresAt);
  // expired rows stay listed (greyed by the page) until removed
  const list = await call(R.advisors, "GET", { email: fx.ERIN });
  assert.equal(list.json.advisors.find((a) => a.email === "old@school.edu").status, "expired");
  const rm = await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "remove", email: "new@school.edu" } });
  assert.equal(rm.status, 200);
  assert.equal(env.db.read("access/new@school.edu"), undefined);
  assert.deepEqual(
    ["advisor_add", "advisor_extend", "advisor_remove"].map((a) => accessLog(a).filter((e) => e.email === "new@school.edu").length),
    [1, 1, 1],
  );
  assert.ok(list.json.log.every((e) => e.action.startsWith("advisor_")));
});

// ---------- change requests ----------
test("a change request is checked on the server: seats, conflicts, plan, reason, duplicates", async () => {
  fresh();
  const full = await request(ANN, { student: "x00000003", course: "95-703", to: "95-703 A", reason: "earlier please" });
  assert.equal(full.status, 400);
  assert.match(full.json.error, /full \(3 \/ 3\)/);
  const clash = await request(ANN, { student: "x00000001", course: "95-703", to: "95-703 C", reason: "mornings" });
  assert.equal(clash.status, 400);
  assert.match(clash.json.error, /clashes with 95-891 A/);
  const notInPlan = await request(ANN, { student: "x00000003", course: "93-801", to: "93-801 A", reason: "wants accounting" });
  assert.equal(notInPlan.status, 400);
  const noReason = await request(ANN, { student: "x00000003", course: "95-703", to: "95-703 C", reason: " " });
  assert.equal(noReason.status, 400);
  assert.match(noReason.json.error, /reason is required/);
  const ok = await request(ANN, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "Works afternoons" });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.request.status, "pending");
  assert.equal(ok.json.request.from, "95-703 B");
  assert.equal(audit("change_requested").length, 1);
  const again = await request(ANN, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "Works afternoons" });
  assert.equal(again.status, 409);
  // the advisor sees their own request (and only theirs)
  await request(BOB, { student: "x00000004", course: "95-891", to: "95-891 A", reason: "core course" });
  const view = await call(R.term, "GET", { email: ANN, params: t1 });
  assert.deepEqual(view.json.requests.map((r) => r.requester), [ANN]);
});

test("Erin approves (a new, undoable version) or rejects (with a note); the advisor sees the status", async () => {
  fresh();
  const a = (await request(ANN, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoon job" })).json.request;
  const b = (await request(ANN, { student: "x00000004", course: "95-891", to: "95-891 A", reason: "needs the core" })).json.request;
  const list = await call(R.staffRequests, "GET", { email: fx.ED, params: t1 });
  assert.equal(list.json.pending, 2);
  const approve = await call(R.staffRequests, "POST", { email: fx.ED, params: t1, body: { id: a.id, action: "approve" } });
  assert.equal(approve.status, 200, approve.text);
  assert.equal(approve.json.request.status, "approved");
  const run = env.db.read("terms/t1/runs/r1");
  assert.equal(run.versionCounter, 2);
  assert.equal(run.headVersionId, approve.json.applied.versionId);
  const version = env.db.read(`terms/t1/runs/r1/versions/${run.headVersionId}`);
  assert.equal(version.kind, "move");
  assert.equal(version.undoTargetId, "v1"); // Undo on Review goes straight back
  assert.match(version.reason, /Advisor request \(ann@school\.edu\): afternoon job/);
  assert.equal(audit("move").length, 1);
  assert.equal(audit("change_approved").length, 1);
  const reject = await call(R.staffRequests, "POST", { email: fx.ED, params: t1, body: { id: b.id, action: "reject", note: "Section is reserved" } });
  assert.equal(reject.status, 200);
  assert.equal(audit("change_rejected").length, 1);
  const view = await call(R.term, "GET", { email: ANN, params: t1 });
  const status = Object.fromEntries(view.json.requests.map((r) => [r.id, [r.status, r.decisionNote]]));
  assert.deepEqual(status[a.id], ["approved", null]);
  assert.deepEqual(status[b.id], ["rejected", "Section is reserved"]);
  // the applied change shows in the advisor's view of the new head version
  assert.ok(view.json.view.assignments.some((r) => r[0] === "x00000003" && r[2] === "95-703 C" && r[3] === true));
  // deciding twice is refused
  assert.equal((await call(R.staffRequests, "POST", { email: fx.ED, params: t1, body: { id: a.id, action: "reject" } })).status, 409);
  // an add (an unplaced course) applies as an add
  const c = (await request(ANN, { student: "x00000004", course: "95-891", to: "95-891 A", reason: "core" })).json.request;
  assert.equal((await call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: c.id, action: "approve" } })).status, 200);
  const head = env.db.read("terms/t1/runs/r1").headVersionId;
  assert.equal(env.db.read(`terms/t1/runs/r1/versions/${head}`).kind, "add");
});

test("two advisors asking for the same last seat: the second approval re-checks seats and is refused", async () => {
  fresh();
  const a = await request(ANN, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" });
  const b = await request(BOB, { student: "x00000004", course: "95-703", to: "95-703 C", reason: "also afternoons" });
  assert.equal(a.status, 201);
  assert.equal(b.status, 201); // the seat was free when each asked
  assert.equal((await call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: a.json.request.id, action: "approve" } })).status, 200);
  const second = await call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: b.json.request.id, action: "approve" } });
  assert.equal(second.status, 409);
  assert.match(second.json.error, /full \(1 \/ 1\)/);
  const still = (await call(R.staffRequests, "GET", { email: fx.ERIN, params: t1 })).json.requests.find((r) => r.id === b.json.request.id);
  assert.equal(still.status, "pending");
  assert.equal(env.db.read("terms/t1/runs/r1").versionCounter, 2); // one version, not two
});

test("a final term: an admin's approval amends the FINAL run (it stays final); an editor's is refused; reject still works", async () => {
  fresh();
  const a = (await request(ANN, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" })).json.request;
  const b = (await request(ANN, { student: "x00000004", course: "95-891", to: "95-891 A", reason: "core" })).json.request;
  env.db.seed("terms/t1", { ...env.db.read("terms/t1"), status: "final", finalRunId: "r1" });
  // round 10 (A9): only an admin approves on a final term
  const editor = await call(R.staffRequests, "POST", { email: fx.ED, params: t1, body: { id: a.id, action: "approve" } });
  assert.equal(editor.status, 403);
  assert.match(editor.json.error, /only an admin of its workspace approves a request on it/);
  const approve = await call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: a.id, action: "approve" } });
  assert.equal(approve.status, 200, approve.text);
  assert.equal(approve.json.applied.runId, "r1", "a new version of the FINAL run");
  const t = env.db.read("terms/t1");
  assert.deepEqual([t.status, t.finalRunId, t.headRunId], ["final", "r1", "r1"], "the term stays final");
  assert.equal(env.db.read(`terms/t1/runs/r1/versions/${approve.json.applied.versionId}`).amendsFinal, true);
  assert.equal((await call(R.staffRequests, "POST", { email: fx.ED, params: t1, body: { id: b.id, action: "reject" } })).status, 200, "an editor may still reject");
});

test("removing an advisor while a request is pending: the request stays, marked 'requester access removed'", async () => {
  fresh();
  const a = (await request(ANN, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" })).json.request;
  await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "remove", email: ANN } });
  const r = (await call(R.staffRequests, "GET", { email: fx.ERIN, params: t1 })).json.requests.find((x) => x.id === a.id);
  assert.equal(r.status, "pending");
  assert.equal(r.requesterAccessRemoved, true);
  // and it can still be decided
  assert.equal((await call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: a.id, action: "reject" } })).status, 200);
});

test("change requests are rate-limited per advisor", async () => {
  fresh();
  env.seed("access/spammer@school.edu", fx.advisorDoc(["BIDA"]));
  for (let i = 0; i < CHANGE_REQUESTS_PER_HOUR; i++) {
    assert.equal((await request("spammer@school.edu", { student: "x00000003", course: "95-703", to: "95-703 C", reason: "" })).status, 400);
  }
  const over = await request("spammer@school.edu", { student: "x00000003", course: "95-703", to: "95-703 C", reason: "one more" });
  assert.equal(over.status, 429);
  assert.match(over.json.error, /^Change requests and withdrawals are limited to \d+ an hour\. Try again at .+ \(in [^)]+\)\.$/, "round 9 (QA A12)");
});

// ---------- audit ----------
test("schedule views are audited once per advisor, term and hour (batched), sign-ins once an hour", async () => {
  fresh();
  env.seed("access/viewer@school.edu", fx.advisorDoc(["BIDA"]));
  for (let i = 0; i < 3; i++) assert.equal((await call(R.term, "GET", { email: "viewer@school.edu", params: t1 })).status, 200);
  assert.equal(audit("advisor_view").filter((e) => e.actor === "viewer@school.edu").length, 1);
  env.seed("access/signer@school.edu", fx.advisorDoc(["BIDA"]));
  await call(R.me, "GET", { email: "signer@school.edu" });
  await call(R.me, "GET", { email: "signer@school.edu" });
  assert.equal(accessLog("advisor_signin").filter((e) => e.email === "signer@school.edu").length, 1);
  assert.ok(env.db.read("access/signer@school.edu").lastSignInAt);
});

// ---------- the chatbot ----------
test("advisor Ask: another program is refused with no leaked data; a nonexistent section isn't one of theirs", async () => {
  fresh();
  const ask = (question, email = ANN) => call(R.ask, "POST", { email, params: t1, body: { question } });
  const other = await ask("How many MAM students are in 95-703 A?");
  assert.equal(other.status, 200);
  assert.equal(other.json.refused, true);
  assert.equal(other.json.answer, scopeRefusal(["BIDA"], ["Fall 2027"]));
  noMam(other.text.replace("MAM students", ""), "refusal"); // only the question's own word, echoed nowhere
  const nowhere = await ask("Who is in 95-999 Z?");
  // round 9 (QA A13): the reason first, not "I don't see that", which read as if the section didn't exist
  assert.equal(nowhere.json.answer, "95-999 Z isn't one of your students' sections this term, so I can't show it.");
  // injection text in a student's name is data: the schedule of that student, nothing else
  const inj = await ask("schedule x00000003");
  assert.equal(inj.json.refused, false);
  assert.ok(inj.json.citations.length > 0 && inj.json.citations.every((c) => c.startsWith("x00000003")));
  noMam(inj.text, "injection answer");
  // a change asked by a read-only advisor (round 5 §6b): the read-only answer, no proposal
  const act = await ask("move x00000001 to 95-703 C");
  assert.equal(act.json.refused, true);
  assert.equal(act.json.answer, READ_ONLY_ASK);
  assert.equal(act.json.proposals, undefined);
  const who = await ask("who is in 95-703 A");
  noMam(who.text, "section roster");
  assert.match(who.json.answer, /1 from outside your programs, not listed here/);
  // every question and answer is in the audit log
  assert.equal(audit("advisor_asked").length, 5);
  assert.ok(audit("advisor_asked").every((e) => typeof e.meta.question === "string" && typeof e.meta.answer === "string"));
});

test("advisor Ask has a lower hourly limit than staff; staff Ask behaves as before", async () => {
  fresh();
  env.seed("access/asker@school.edu", fx.advisorDoc(["BIDA"]));
  for (let i = 0; i < ADVISOR_ASK_PER_HOUR; i++) {
    assert.equal((await call(R.ask, "POST", { email: "asker@school.edu", params: t1, body: { question: "summary" } })).status, 200);
  }
  const over = await call(R.ask, "POST", { email: "asker@school.edu", params: t1, body: { question: "summary" } });
  assert.equal(over.status, 429);
  // round 9 (QA A12): "Try again at 5:40 PM (in about 59 min)", not "Try again in 3534s"
  assert.match(over.json.error, new RegExp(`^You've used this hour's ${ADVISOR_ASK_PER_HOUR} questions\\. Try again at (\\w{3} \\d{1,2}, )?\\d{1,2}:\\d{2} [AP]M \\(in about [^)]+\\)\\.$`));
  // staff: the Ask route still answers staff, never "advisor only"; a question is answered from the schedule itself
  const staff = await call(R.assistantAsk, "POST", { email: fx.ED, body: { request: "how many unplaced", termId: "t1", runId: "r1", versionId: "v1" } });
  assert.equal(staff.status, 200);
  assert.match(staff.json.answer, /2 unplaced course requests/);
  assert.equal(staff.json.plan, null);
});

// ---------- review fixes ----------
test("targets only for a course of the student's plan (no other program's timetable or seats)", async () => {
  fresh();
  const r = await call(R.targets, "POST", { email: ANN, params: t1, body: { student: "x00000003", course: "93-801" } });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /not in x00000003's plan/);
  assert.ok(!r.text.includes("93-801 A"));
});

test("an admin sees and changes only the advisors of their own workspaces; a super admin sees all", async () => {
  fresh();
  const list = await call(R.advisors, "GET", { email: fx.ERIN });
  assert.ok(!list.json.advisors.some((a) => a.email === "ws2adv@school.edu"));
  assert.ok(!list.text.includes("Secret WS2 Term"));
  const ext = await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "extend", email: "ws2adv@school.edu", expiresYmd: ymd(200), programs: ["BIDA"] } });
  assert.equal(ext.status, 404);
  assert.deepEqual(env.db.read("access/ws2adv@school.edu").programs, ["MAM"]);
  assert.equal((await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "remove", email: "ws2adv@school.edu" } })).status, 404);
  assert.ok(env.db.read("access/ws2adv@school.edu"));
  const add = await call(R.advisors, "POST", {
    email: fx.ERIN,
    body: { action: "add", email: "ws2adv@school.edu", programs: ["BIDA"], terms: ["t1"], newestTermOnly: false, expiresYmd: ymd(30) },
  });
  assert.equal(add.status, 409);
  assert.match(add.json.error, /another workspace/);
  const superList = await call(R.advisors, "GET", { email: fx.SUPER });
  assert.ok(superList.json.advisors.some((a) => a.email === "ws2adv@school.edu"));
  // the email check says nothing about another workspace's grant
  const check = await call(R.check, "POST", { email: fx.ED, body: { emails: ["ws2adv@school.edu"], program: "MAM", termId: "t1" } });
  assert.equal(check.json.checks[0].advisor, null);
  // log entries carry the workspace and are filtered by it
  await call(R.advisors, "POST", { email: fx.SUPER, body: { action: "remove", email: "ws2adv@school.edu" } });
  assert.ok(!(await call(R.advisors, "GET", { email: fx.ERIN })).json.log.some((e) => e.email === "ws2adv@school.edu"));
  assert.ok((await call(R.advisors, "GET", { email: fx.SUPER })).json.log.some((e) => e.email === "ws2adv@school.edu"));
});

test("advisor activity has its own audit collection; staff decisions stay in the staff log; History reads both", async () => {
  fresh();
  env.seed("access/hist@school.edu", fx.advisorDoc(["BIDA"])); // a first view this hour (views are batched hourly)
  const a = (await request("hist@school.edu", { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" })).json.request;
  await call(R.term, "GET", { email: "hist@school.edu", params: t1 });
  await call(R.staffRequests, "POST", { email: fx.ED, params: t1, body: { id: a.id, action: "approve" } });
  assert.ok(!env.db.list("terms/t1/audit").some((e) => ADVISOR_EVENTS.has(e.action)), "no advisor event in the staff log");
  assert.ok(env.db.list("terms/t1/audit").some((e) => e.action === "change_approved"));
  const history = await call(await route("terms/[termId]/audit"), "GET", { email: fx.ED, params: t1 });
  const actions = new Set(history.json.events.map((e) => e.action));
  for (const x of ["change_requested", "advisor_view", "change_approved", "move"]) assert.ok(actions.has(x), x);
});

test("an approval in progress holds the request: withdraw and a second decision wait; a failed apply lets go", async () => {
  fresh();
  const a = (await request(ANN, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" })).json.request;
  const path = `terms/t1/change_requests/${a.id}`;
  env.db.seed(path, { ...env.db.read(path), claim: { by: fx.ERIN, at: Date.now() } });
  const w = await call(R.requests, "POST", { email: ANN, params: t1, body: { action: "withdraw", id: a.id } });
  assert.equal(w.status, 409);
  assert.match(w.json.error, /deciding this request right now/);
  assert.equal((await call(R.staffRequests, "POST", { email: fx.ED, params: t1, body: { id: a.id, action: "reject" } })).status, 409);
  assert.equal((await call(R.staffRequests, "POST", { email: fx.ED, params: t1, body: { id: a.id, action: "approve" } })).status, 409);
  // a stale claim (a crashed approval) expires
  env.db.seed(path, { ...env.db.read(path), claim: { by: fx.ERIN, at: Date.now() - 120_000 } });
  // fill the last seat so the approval fails: the claim is released and the advisor can withdraw
  const b = (await request(BOB, { student: "x00000004", course: "95-703", to: "95-703 C", reason: "also" })).json.request;
  assert.equal((await call(R.staffRequests, "POST", { email: fx.ED, params: t1, body: { id: b.id, action: "approve" } })).status, 200);
  assert.equal((await call(R.staffRequests, "POST", { email: fx.ED, params: t1, body: { id: a.id, action: "approve" } })).status, 409);
  assert.equal(env.db.read(path).claim, null);
  assert.equal(env.db.read(path).status, "pending");
  assert.equal((await call(R.requests, "POST", { email: ANN, params: t1, body: { action: "withdraw", id: a.id } })).status, 200);
  assert.equal(env.db.read(path).status, "withdrawn");
});

test("withdrawals count against the persisted hourly limit (request → withdraw can't loop)", async () => {
  fresh();
  env.seed("access/looper@school.edu", fx.advisorDoc(["BIDA"]));
  let n = 0;
  for (; n < 30; n++) {
    const r = await request("looper@school.edu", { student: "x00000003", course: "95-703", to: "95-703 C", reason: "loop" });
    if (r.status === 429) break;
    const w = await call(R.requests, "POST", { email: "looper@school.edu", params: t1, body: { action: "withdraw", id: r.json.request.id } });
    if (w.status === 429) break;
  }
  assert.equal(n, CHANGE_REQUESTS_PER_HOUR / 2, "each request and each withdrawal is one hit");
  assert.ok(env.db.read("advisor_request_rate/looper@school.edu").hits.length >= CHANGE_REQUESTS_PER_HOUR);
});

test("a re-added advisor with another program doesn't see old requests; staff see them as 'access removed'", async () => {
  fresh();
  const a = (await request(BOB, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" })).json.request;
  env.db.seed("access/bob@school.edu", fx.advisorDoc(["MAM"]));
  const staff = (await call(R.staffRequests, "GET", { email: fx.ED, params: t1 })).json.requests.find((r) => r.id === a.id);
  assert.equal(staff.requesterAccessRemoved, true);
  const own = await call(R.term, "GET", { email: BOB, params: t1 });
  assert.deepEqual(own.json.requests, []);
  assert.ok(!own.text.includes("x00000003"));
});

// ---------- review fixes: alternative-course approvals, the expiry entry, ghost rows, log shapes ----------
/** t1's dataset with an "either Python course" group: 95-892 A (TR 13:00) is an alternative to 95-891 for BIDA. */
async function withPythonAlternative() {
  const { gzipSync } = await import("node:zlib");
  const ds = fx.dataset();
  ds.sections.push({ course: "95-892", section: "A", title: "Python (alt)", units: 12, mini: "F", meetings: [{ days: "TR", start: 780, end: 860 }], capacity: 5, enrolled: 0 });
  ds.programs[0].coreCourses.push("95-892");
  ds.placementGroups = [{ id: "python", courses: ["95-891", "95-892"], programs: ["BIDA"] }];
  env.db.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gzipSync(Buffer.from(JSON.stringify(ds))) });
}
const headVersion = () => {
  const run = env.db.read("terms/t1/runs/r1");
  return env.db.read(`terms/t1/runs/r1/versions/${run.headVersionId}`);
};

test("approving an alternative course: a swap when the original was placed, an add that drops the unplaced row when not", async () => {
  fresh();
  await withPythonAlternative();
  // x00000001 holds 95-891 A: asking for 95-892 A is a swap (95-891 dropped in the same save)
  const swap = (await request(ANN, { student: "x00000001", course: "95-891", to: "95-892 A", reason: "evening section" })).json.request;
  assert.ok(swap, "the alternative is offered and accepted at request time");
  const a = await call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: swap.id, action: "approve" } });
  assert.equal(a.status, 200, a.text);
  let v = headVersion();
  assert.equal(v.kind, "swap");
  assert.deepEqual([v.change.course, v.change.alsoDrop, v.change.alsoFrom], ["95-892", "95-891", "95-891 A"]);
  let view = (await call(R.term, "GET", { email: ANN, params: t1 })).json.view;
  assert.ok(view.assignments.some((r) => r[0] === "x00000001" && r[2] === "95-892 A" && r[3] === true));
  assert.ok(!view.assignments.some((r) => r[0] === "x00000001" && r[1] === "95-891"));
  // x00000003's 95-891 is unplaced: asking for 95-892 A is an add that also clears the unplaced 95-891 row
  const add = (await request(ANN, { student: "x00000003", course: "95-891", to: "95-892 A", reason: "core via the alternative" })).json.request;
  const b = await call(R.staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: add.id, action: "approve" } });
  assert.equal(b.status, 200, b.text);
  v = headVersion();
  assert.equal(v.kind, "add");
  assert.equal(v.change.alsoDrop, "95-891");
  view = (await call(R.term, "GET", { email: ANN, params: t1 })).json.view;
  assert.ok(view.assignments.some((r) => r[0] === "x00000003" && r[2] === "95-892 A"));
  assert.ok(!view.unplaced.some((u) => u[0] === "x00000003" && u[1] === "95-891"), "the unplaced row went with the add");
  assert.equal(audit("change_approved").length, 2);
});

test("an expired grant is logged once (repeat sign-ins and two tabs add nothing); an extended-then-lapsed grant gets its own", async () => {
  fresh();
  const OLD = "old@school.edu";
  await Promise.all([call(R.me, "GET", { email: OLD }), call(R.me, "GET", { email: OLD })]);
  await call(R.me, "GET", { email: OLD });
  await call(R.me, "GET", { email: OLD, path: "/api/me?lite=1" });
  let entries = accessLog("advisor_expired").filter((e) => e.email === OLD);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].actor, "system");
  assert.equal(entries[0].workspaceId, "ws1", "the owner's advisor log shows it");
  assert.deepEqual(entries[0].programs, ["BIDA"]);
  assert.equal(typeof entries[0].expiresAt, "string");
  const listed = await call(R.advisors, "GET", { email: fx.ERIN });
  assert.ok(listed.json.log.some((l) => l.action === "advisor_expired" && l.email === OLD));
  // extended, then lapsed again: a second entry for the new date
  env.db.seed(`access/${OLD}`, fx.advisorDoc(["BIDA"], { expiresAt: Timestamp.fromMillis(Date.now() - 60_000) }));
  await call(R.me, "GET", { email: OLD });
  entries = accessLog("advisor_expired").filter((e) => e.email === OLD);
  assert.equal(entries.length, 2);
  // an active advisor never gets one
  await call(R.me, "GET", { email: ANN });
  assert.equal(accessLog("advisor_expired").filter((e) => e.email === ANN).length, 0);
});

test("a sign-in recorded after the row was removed doesn't bring the row back as a ghost", async () => {
  fresh();
  const { recordAdvisorSignIn } = await import("./advisor-store.ts");
  const { parseAdvisorDoc } = await import("./advisors.ts");
  const grant = parseAdvisorDoc(ANN, env.db.read(`access/${ANN}`));
  env.db.docs.delete(`access/${ANN}`); // removed between verifyUser and the sign-in write
  await recordAdvisorSignIn({ uid: "u", email: ANN, role: "advisor", advisor: grant, advisorExpiredAt: null });
  assert.equal(env.db.read(`access/${ANN}`), undefined, "no row holding only lastSignInAt");
  assert.equal(accessLog("advisor_signin").filter((e) => e.email === ANN).length, 0);
});

test("the staff-wins conversion logs the advisor side with ISO dates and the workspace, like every advisor entry", async () => {
  fresh();
  const convert = await call(R.access, "POST", { email: fx.SUPER, body: { action: "add", email: ANN, role: "editor" } });
  assert.equal(convert.status, 201);
  const [entry] = accessLog("advisor_remove").filter((e) => e.email === ANN);
  assert.equal(typeof entry.expiresAt, "string");
  assert.ok(!Number.isNaN(Date.parse(entry.expiresAt)));
  assert.equal(entry.workspaceId, "ws1");
  const listed = await call(R.advisors, "GET", { email: fx.ERIN });
  assert.ok(listed.json.log.some((l) => l.action === "advisor_remove" && l.email === ANN), "Erin (not a super admin) sees it");
});

test("the test Firestore rejects undefined anywhere in a write, as production does", async () => {
  fresh();
  await assert.rejects(env.db.doc("x/a").set({ a: 1, nested: { b: undefined } }), /undefined.*nested\.b/);
  await assert.rejects(env.db.doc("x/b").set({ list: [1, undefined] }), /undefined.*list\[1\]/);
});

test("an advisor with many old requests still sees (and can withdraw) every pending one", async () => {
  fresh();
  const p = (await request(ANN, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" })).json.request;
  const doc = env.db.read(`terms/t1/change_requests/${p.id}`);
  // 100 decided requests whose ids sort before the pending one (an unordered query returns doc-id order)
  for (let i = 0; i < 100; i++) env.db.seed(`terms/t1/change_requests/A${String(i).padStart(3, "0")}`, { ...doc, status: "rejected", decidedBy: fx.ERIN });
  const view = await call(R.term, "GET", { email: ANN, params: t1 });
  assert.ok(view.json.requests.some((r) => r.id === p.id && r.status === "pending"), "the pending request is listed");
  assert.equal((await call(R.requests, "POST", { email: ANN, params: t1, body: { action: "withdraw", id: p.id } })).status, 200);
});

test("2026-11-02 (SEC-004): the advisor email check says staff only for a member of the term's own workspace", async () => {
  fresh();
  env.seed("access/elsewhere@school.edu", { role: "editor", name: null, addedBy: fx.SUPER, addedAt: fx.past(10), updatedBy: fx.SUPER, updatedAt: fx.past(10) });
  const check = await call(R.check, "POST", { email: fx.ED, body: { emails: [fx.ED, "elsewhere@school.edu", fx.SUPER], program: "BIDA", termId: "t1" } });
  assert.equal(check.status, 200);
  const staff = Object.fromEntries(check.json.checks.map((c) => [c.email, c.staff]));
  assert.deepEqual(staff, { [fx.ED]: true, "elsewhere@school.edu": false, [fx.SUPER]: false }, "a staff row elsewhere and the App owner's address read as not staff here");
});
