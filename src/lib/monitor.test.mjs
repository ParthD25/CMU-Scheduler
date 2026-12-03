// node --test src/lib/monitor.test.mjs — round 10 stream O (O3): the platform operator's Monitor through the REAL route
// handlers on the in-memory Firestore, synthetic people only.
//   - Events: monitor.viewed is written BEFORE anything is read (no entry, no events); each entry is projected without
//     its student, its program or any detail outside the whitelist (no typed reason, no id in a free-text field).
//   - Summary: what each part counts; at most SUMMARY_READS_MAX reads on a world past every part's cap; cached 60 s; its
//     entry is best effort (the counts still answer when the record can't be written).
//   - Errors: the newest 50 by their latest time. Platform: each part off until its setting is set.
//   - Round 11: the events and the errors are kept 60 s per instance like the summary (a type-filter change reads
//     nothing within the minute and the answer then misses the view's own entry; `cached` says so).
//   - Who: the operator only, signed in within the hour, from an allowed network when MONITOR_ALLOWED_IPS is set.
//   - The page and the nav item: the operator's only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Timestamp } from "firebase-admin/firestore";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetOperatorPin } = await import("./operator.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { forgetErrorLog } = await import("./error-log.ts");
const AC = await import("./audit-chain.ts");
const M = await import("./monitor.ts");
const { chain, meter, seqOf } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = { summary: await route("monitor/summary"), events: await route("monitor/events"), errors: await route("monitor/errors"), platform: await route("monitor/platform") };

const OPER = "operator@example.com";
const OWNER = fx.SUPER;
const STUDENT = "x00000003";

let env;
function fresh() {
  process.env.PLATFORM_OPERATOR_EMAIL = OPER;
  for (const k of ["PLATFORM_OPERATOR_UID", "PLATFORM_OPERATOR_GOOGLE_SUB", "MONITOR_ALLOWED_IPS", "MONITOR_GCP_SERVICE_ACCOUNT", "MONITOR_VERCEL_TOKEN", "MONITOR_VERCEL_TEAM_ID", "MONITOR_VERCEL_PROJECT_ID"]) delete process.env[k];
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed("system/operator", { email: OPER, uid: `uid-${OPER}`, googleSub: `sub-${OPER}`, capturedAt: fx.past(3) });
  forgetOperatorPin();
  forgetWorkspaces();
  forgetErrorLog();
  M.forgetMonitorCache();
  for (const e of [OWNER, OPER, fx.ERIN, fx.ED]) forgetNoAccess(e);
  return env;
}
const get = (mod, email = OPER, path = "/api/x", opts = {}) => fx.call(mod, "GET", { email, path, ...opts }, env);
const staffActor = { email: fx.ERIN, uid: `uid-${fx.ERIN}`, role: "admin", kind: "user" };

test("projectEvent: ids, type, actor, IP and route; never the student, the program, a typed reason or a non-whitelisted detail", () => {
  const e = M.projectEvent({
    seq: 7,
    at: "2026-10-28T15:00:00.000Z",
    type: "schedule.move",
    actor: { email: fx.ERIN, uid: "u", role: "admin", kind: "user" },
    ip: "203.0.113.9",
    route: "/api/terms/t1/runs/r1/versions?since=v1",
    method: "POST",
    target: { termId: "t1", runId: "r1", versionId: "v2", student: STUDENT, program: "BIDA" },
    details: { reason: `moved ${STUDENT} for afternoons`, student: STUDENT, from: "95-703 A", count: 2, via: "review", confirmed: true, label: "Erin's run", status: "free text here", kind: { nested: 1 } },
  });
  assert.deepEqual(e, {
    seq: 7,
    at: "2026-10-28T15:00:00.000Z",
    type: "schedule.move",
    actor: { email: fx.ERIN, role: "admin", kind: "user" },
    ip: "203.0.113.9",
    route: "/api/terms/[id]/runs/[id]/versions",
    method: "POST",
    target: { termId: "t1", runId: "r1", versionId: "v2" },
    details: { count: 2, via: "review", confirmed: true },
  });
  assert.ok(!JSON.stringify(e).includes(STUDENT));
  // a denied sign-in keeps its reason code (the server's word); the operator is named as such
  const denied = M.projectEvent({ type: "auth.sign_in_denied", actor: { email: "nobody@school.edu", role: null, kind: "user" }, details: { domain: "school.edu", reason: "no_access" } });
  assert.deepEqual(denied.details, { domain: "school.edu", reason: "no_access" });
  const op = M.projectEvent({ type: "monitor.viewed", actor: { email: OPER, uid: "u", role: "operator", kind: "user", operator: true }, details: { view: "events" } });
  assert.deepEqual(op.actor, { email: OPER, role: "operator", kind: "user", operator: true });
});

test("types: exact types, areas and prefixes; anything else is a 400 in plain words", () => {
  assert.deepEqual(M.parseTypes("auth.sign_in, access."), ["auth.sign_in", "access."]);
  assert.ok(M.typeMatches("access.added", ["access"]) && M.typeMatches("access.added", ["access."]) && M.typeMatches("auth.sign_in", ["auth.sign_in"]));
  assert.ok(!M.typeMatches("auth.sign_in_denied", ["auth.sign_in"]) && !M.typeMatches("accessx.y", ["access"]));
  assert.ok(M.typeMatches("anything.at_all", []));
  for (const bad of ["Auth", "a b", "x;y", Array.from({ length: 21 }, (_, i) => `t${"x".repeat(i % 3)}`).join(",")]) assert.throws(() => M.parseTypes(bad), /types must be/);
});

test("GET /api/monitor/events: monitor.viewed first, then the newest entries projected (no student id anywhere); a failed entry answers no events", async () => {
  fresh();
  await AC.appendAuditNow(staffActor, { type: "schedule.move", target: { termId: "t1", runId: "r1", student: STUDENT, program: "BIDA" }, details: { reason: `for ${STUDENT}`, student: STUDENT, count: 1 } });
  await AC.appendAuditNow(staffActor, { type: "access.added", target: { email: "new@school.edu" }, details: { role: "editor", confirmed: true } });
  const before = seqOf(env);
  const r = await get(R.events, OPER, "/api/monitor/events?limit=10");
  assert.equal(r.status, 200, r.text);
  assert.ok(!r.text.includes(STUDENT), "no student id reaches the Monitor");
  assert.equal(r.json.events[0].type, "monitor.viewed", "the view is recorded before the read, so it is the newest");
  assert.deepEqual(r.json.events[0].actor, { email: OPER, role: "operator", kind: "user", operator: true });
  assert.deepEqual(r.json.events.map((e) => e.type).slice(1, 3), ["access.added", "schedule.move"]);
  assert.equal(seqOf(env), before + 1, "one entry: the view");
  const filtered = await get(R.events, OPER, "/api/monitor/events?types=access");
  assert.deepEqual(filtered.json.events.map((e) => e.type), ["access.added"]);
  assert.equal((await get(R.events, OPER, "/api/monitor/events?limit=500")).status, 400);
  // fail closed: the record can't be written (no signing key), so nothing is read or answered
  delete process.env.AUDIT_HMAC_KEYS;
  const refused = await get(R.events, OPER, "/api/monitor/events");
  assert.equal(refused.status, 503);
  assert.equal(refused.json.events, undefined);
  process.env.AUDIT_HMAC_KEYS = "t1:" + "ab".repeat(32);
});

function seedBusyWorld(now) {
  const ts = (ms) => Timestamp.fromMillis(ms);
  // past every cap: 40 advisors ending soon, 30 recent Auth accounts, 25 live terms with 8 runs, 30 rate docs a limit,
  // 30 workspaces on Ask today, 150 emails today, 30 504s, 400 chain entries
  for (let i = 0; i < 40; i++) env.seed(`access/adv${i}@school.edu`, fx.advisorDoc(["BIDA"], { expiresAt: ts(now + (i + 1) * 3_600_000) }));
  for (let i = 0; i < 25; i++) {
    env.seed(`terms/live${i}`, { name: `Term ${i}`, status: i % 2 ? "open" : "final", workspaceId: "ws1", createdAt: ts(now - i * 86_400_000) });
    for (let k = 0; k < 8; k++) env.seed(`terms/live${i}/runs/r${k}`, { number: k + 1, status: "draft", createdAt: ts(now - k * 60_000), createdBy: fx.ERIN, timingMs: 1234, stoppedEarly: k === 0 ? "place" : null });
  }
  const hits = Array.from({ length: 59 }, (_, k) => now - k * 1000);
  for (const col of ["ask_rate", "advisor_request_rate", "edit_rate", "advisor_download_rate"]) for (let i = 0; i < 30; i++) env.seed(`${col}/p${i}@school.edu`, { hits, updatedAt: now - 1000 });
  const day = AC.pacificDay(now);
  for (let i = 0; i < 30; i++) env.seed(`ask_budget/w${i}_${day}`, { workspaceId: `w${i}`, day, microUsd: 1000 * i, calls: i });
  for (let i = 0; i < 30; i++) env.seed(`error_log/t${String(i).padStart(14, "0")}`, { kind: "engine", route: "/run", status: 504, name: "TimeoutError", message: "", count: 2, firstAt: ts(now), lastAt: ts(now - i), roles: ["admin"] });
  env.seed("system/audit_head", { seq: 400, hash: "0".repeat(64), keyId: "t1", day: AC.chainDay(now), dayCount: 0, dayActors: {}, deniedToday: 0 });
  for (let s = 1; s <= 400; s++) env.seed(`audit_chain/${AC.seqId(s)}`, { seq: s, at: new Date(now - (400 - s) * 1000).toISOString(), type: s % 3 ? "data.export" : "schedule.move", actor: { email: fx.ERIN, role: "admin", kind: "user" }, target: { termId: "t1", student: STUDENT }, details: {} });
  env.auth.listUsers = async () => ({
    users: Array.from({ length: 30 }, (_, i) => ({ email: `stray${i}@example.com`, metadata: { creationTime: new Date(now - i * 3_600_000).toUTCString(), lastSignInTime: new Date(now).toUTCString() } })),
  });
}

test("GET /api/monitor/summary: at most SUMMARY_READS_MAX reads on a world past every cap; cached 60 s; the view recorded", async () => {
  fresh();
  const now = Date.now();
  seedBusyWorld(now);
  env.token(OPER);
  const m = await meter(env, () => get(R.summary));
  const r = m.result;
  assert.equal(r.status, 200, r.text);
  assert.ok(m.reads <= M.SUMMARY_READS_MAX + 10, `${m.reads} reads (the summary's cap plus sign-in and the view's entry)`);
  console.log(`# measured: GET /api/monitor/summary = ${m.reads} reads on a world past every cap (SUMMARY_READS_MAX ${M.SUMMARY_READS_MAX})`);
  assert.ok(!r.text.includes(STUDENT), "no student id in the summary");
  const s = r.json;
  assert.equal(s.cached, false);
  assert.equal(s.people.advisorsEndingSoon.length, 20, "capped at 20");
  assert.equal(s.people.authWithoutAccess.length, 20, "the newest 20 accounts with no row");
  assert.equal(s.runs.length, 10, "the newest 10 live terms");
  assert.ok(s.runs.every((t) => t.runs.length === 5));
  assert.equal(s.runs[0].runs[0].stoppedEarly, "place");
  assert.equal(s.ask.budgets.length, 20);
  assert.equal(s.askToday.workspaces, 20);
  assert.ok(s.rateLimits.length >= 10 && s.rateLimits.every((x) => x.used >= 0.8 * x.limit));
  assert.equal(s.engineTimeouts, 40, "20 docs of 504 read, 2 each");
  assert.equal(s.activityToday[0].email, fx.ERIN);
  assert.ok(s.activityToday[0].exports > 0 && s.activityToday[0].exports <= 80);
  assert.equal(s.topErrors.length, 10);
  assert.equal(s.errorLog.docs, 30);
  assert.equal(chain(env).at(-1).type, "monitor.viewed");
  assert.deepEqual(chain(env).at(-1).details, { view: "summary", cached: false });
  // within the minute: the cache, a few reads only (sign-in and the entry), and the view is recorded again
  const again = await meter(env, () => get(R.summary));
  assert.equal(again.result.json.cached, true);
  assert.ok(again.reads <= 6, `${again.reads} reads from the cache`);
});

test("summary: people by role, an advisor ending soon, a stray account, today's figures; best effort when the record can't be written", async () => {
  fresh();
  const now = Date.now();
  env.seed("access/soon@school.edu", fx.advisorDoc(["BIDA"], { expiresAt: Timestamp.fromMillis(now + 2 * 86_400_000) }));
  env.auth.listUsers = async () => ({
    users: [
      { email: "stray@example.com", metadata: { creationTime: new Date(now - 3_600_000).toUTCString(), lastSignInTime: new Date(now).toUTCString() } },
      { email: fx.ED, metadata: { creationTime: new Date(now - 3_600_000).toUTCString() } }, // has a row
      { email: OPER, metadata: { creationTime: new Date(now - 3_600_000).toUTCString() } }, // the operator: no row by design
      { email: "old@example.com", metadata: { creationTime: new Date(now - 90 * 86_400_000).toUTCString() } }, // not new
    ],
  });
  delete process.env.AUDIT_HMAC_KEYS;
  const r = await get(R.summary);
  process.env.AUDIT_HMAC_KEYS = "t1:" + "ab".repeat(32);
  assert.equal(r.status, 200, "the counts answer when the record can't be written");
  const p = r.json.people;
  assert.deepEqual([p.byRole.owner, p.byRole.operator, p.byRole.admin, p.byRole.editor], [1, 1, 1, 1]);
  assert.ok(p.byRole.advisor >= 8);
  assert.deepEqual(p.advisorsEndingSoon.map((a) => a.email), ["soon@school.edu"]);
  assert.deepEqual(p.authWithoutAccess.map((a) => a.email), ["stray@example.com"]);
  assert.equal(r.json.runs.find((t) => t.termId === "t1").runs[0].number, 1);
  assert.deepEqual(r.json.notes, []);
  // without the Auth list (the seam has none), the summary says so instead of failing
  fresh();
  const none = await get(R.summary);
  assert.equal(none.status, 200);
  assert.deepEqual(none.json.notes, ["Sign-in accounts couldn't be listed here."]);
});

test("GET /api/monitor/errors: the newest ERRORS_LIMIT kinds by their latest time; GET /api/monitor/platform: each part off until set; a bad part is a 400", async () => {
  fresh();
  for (let i = 0; i < 120; i++) env.seed(`error_log/e${String(i).padStart(15, "0")}`, { kind: "server", route: "/api/terms/[id]", status: 500, name: "TypeError", message: "x", count: 1, firstAt: Timestamp.fromMillis(1e12), lastAt: Timestamp.fromMillis(1e12 + i), roles: [] });
  const r = await get(R.errors);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.errors.length, M.ERRORS_LIMIT);
  assert.equal(r.json.cached, false);
  assert.equal(r.json.errors[0].id, `e${String(119).padStart(15, "0")}`);
  for (const part of ["gcp", "vercel"]) {
    const p = await get(R.platform, OPER, `/api/monitor/platform?part=${part}`);
    assert.equal(p.status, 200, p.text);
    assert.deepEqual([p.json.part, p.json.configured, p.json.metrics.length], [part, false, 0]);
    assert.match(p.json.note, /^Off: set MONITOR_/);
  }
  assert.equal((await get(R.platform, OPER, "/api/monitor/platform?part=github")).status, 400);
  assert.equal((await get(R.platform, OPER, "/api/monitor/platform")).status, 400);
});

test("who: the operator only (the App owner and a co-owner too get 403), signed in within the hour (401 reauth_required), from an allowed network", async () => {
  fresh();
  for (const email of [OWNER, fx.ERIN, fx.ED, "ann@school.edu", "nobody@school.edu"]) {
    for (const mod of Object.values(R)) assert.equal((await get(mod, email, "/api/x?part=gcp")).status, 403, email);
  }
  // an older sign-in: asked to confirm with Google
  const stale = await fx.call(R.summary, "GET", { path: "/api/x", body: undefined }, env).catch(() => null);
  assert.equal(stale?.status, 401, "no token at all");
  const headers = { authorization: env.token(OPER, { authTime: Math.floor(Date.now() / 1000) - 2 * 3600 }) };
  const res = await R.summary.GET(new Request("http://localhost/api/monitor/summary", { headers }), { params: Promise.resolve({}) });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).code, "reauth_required");
  // an IP allowlist that doesn't list the request's address refuses it (the test request has none: unknown, refused)
  process.env.MONITOR_ALLOWED_IPS = "10.0.0.0/8";
  assert.equal((await get(R.summary)).status, 403);
  delete process.env.MONITOR_ALLOWED_IPS;
  assert.equal((await get(R.summary)).status, 200);
});

test("the page and the nav item are the operator's only; the page asks for a fresh sign-in and refreshes by hand", () => {
  const shell = readFileSync(new URL("../components/AppShell.tsx", import.meta.url), "utf8");
  assert.match(shell, /\{operator && \(\n\s+<li>\n\s+<NavItem href="\/monitor" active=\{path === "\/monitor"\} icon=\{Activity\}>\n\s+Monitor/);
  const page = readFileSync(new URL("../app/(app)/monitor/page.tsx", import.meta.url), "utf8");
  assert.match(page, /\{operator \? <MonitorView \/> : <Notice tone="info">\{MONITOR_OPERATOR_ONLY\}<\/Notice>\}/);
  assert.match(page, /setReauth\(failed\.some\(\(e\) => api\.reauthRequired\(e\)\)\);/);
  assert.match(page, /await api\.reauthenticate\(\);/);
  assert.doesNotMatch(page, /setInterval|setTimeout/, "no automatic refresh");
  // round 10 (integration): the five calls go one after another (each appends a monitor.viewed entry to the one head)
  assert.doesNotMatch(page, /Promise\.all(Settled)?\(/, "no five chain writes racing for the head");
  assert.match(page, /const summary = await settle\(\(\) => api\.getMonitorSummary\(\)\);\s+const events = await settle\(/);
  // route files export only handlers and segment config
  for (const p of ["summary", "events", "errors", "platform"]) {
    const src = readFileSync(new URL(`../app/api/monitor/${p}/route.ts`, import.meta.url), "utf8");
    const exported = [...src.matchAll(/^export const (\w+)/gm)].map((m) => m[1]);
    assert.ok(exported.every((n) => ["runtime", "dynamic", "maxDuration", "GET"].includes(n)), `${p}: ${exported}`);
  }
});

test("platform: a fetched part is kept 5 minutes per instance (no second call), an off part is asked again; each view recorded", async () => {
  fresh();
  const F = await import("./monitor-fixtures.mjs");
  process.env.MONITOR_VERCEL_TOKEN = "vercel-test-token";
  process.env.MONITOR_VERCEL_PROJECT_ID = "prj_demo";
  const fetchImpl = F.recordedFetch([
    ["/v7/deployments", 200, F.DEPLOYMENTS],
    ["/v1/security/firewall/attack-status", 200, F.ATTACKS],
    ["/v1/query/web-analytics/visits/count", 200, F.VISITS],
    ["/runtime-logs", 200, F.RUNTIME_LOG],
  ]);
  const user = { email: OPER, uid: `uid-${OPER}`, role: "superadmin", operator: true };
  const t0 = Date.now();
  const first = await M.monitorPlatform(user, "vercel", { now: t0, fetchImpl });
  const calls = fetchImpl.calls.length;
  assert.equal(first.configured, true);
  const second = await M.monitorPlatform(user, "vercel", { now: t0 + 4 * 60_000, fetchImpl });
  assert.equal(fetchImpl.calls.length, calls, "within 5 minutes: the kept answer");
  assert.equal(second.fetchedAt, first.fetchedAt);
  await M.monitorPlatform(user, "vercel", { now: t0 + 6 * 60_000, fetchImpl });
  assert.ok(fetchImpl.calls.length > calls, "after 5 minutes: asked again");
  const views = chain(env).filter((e) => e.type === "monitor.viewed");
  assert.deepEqual(views.map((e) => e.details), [
    { view: "platform", kind: "vercel", cached: false },
    { view: "platform", kind: "vercel", cached: true },
    { view: "platform", kind: "vercel", cached: false },
  ]);
  assert.ok(views.every((e) => e.actor.role === "operator"));
  delete process.env.MONITOR_VERCEL_TOKEN;
  delete process.env.MONITOR_VERCEL_PROJECT_ID;
  // an off part isn't kept: setting it later answers at once
  const off = await M.monitorPlatform(user, "gcp", { now: t0, fetchImpl });
  assert.equal(off.configured, false);
  await assert.rejects(M.monitorPlatform(user, "github", { now: t0 }), /part must be/);
});

test("the Monitor's words: figures against limits, the platform line, an entry's target, details and actor, a run's time, people", async () => {
  const W = await import("./monitor-text.ts");
  assert.equal(W.metricValue({ key: "r", label: "", value: 12_345, limit: 50_000 }), "12,345 of 50,000 (25%)");
  assert.equal(W.metricValue({ key: "r", label: "", value: 7 }), "7");
  assert.equal(W.metricValue({ key: "r", label: "", value: null }), "—");
  assert.equal(W.platformLine({ part: "gcp", configured: false, fetchedAt: null, note: "Off: set X.", metrics: [] }), "Off: set X.");
  assert.match(W.platformLine({ part: "gcp", configured: true, fetchedAt: "2026-10-28T19:00:00.000Z", note: "Security rules: refused.", metrics: [] }), /^Read .+ \(kept 5 minutes\)\. Security rules: refused\.$/);
  assert.equal(W.targetWords({ email: "a@school.edu", termId: "t1", runId: "r1" }), "a@school.edu · term t1 · run r1");
  assert.equal(W.targetWords({}), "—");
  assert.equal(W.detailWords({ previousRole: "editor", confirmed: true, reason: null }), "previous role: editor · confirmed: true · reason: none");
  assert.equal(W.actorWords({ email: OPER, role: "operator", kind: "user", operator: true }), `${OPER} (operator)`);
  assert.equal(W.actorWords({ email: fx.ERIN, role: "superadmin", kind: "user" }), `${fx.ERIN} (super admin)`);
  assert.equal(W.actorWords({ email: "", role: null, kind: "system" }), "System");
  assert.equal(W.runTimeWords({ timingMs: 40_000, stoppedEarly: "place" }), "40.0 s · stopped while placing");
  assert.equal(W.runTimeWords({ timingMs: null, stoppedEarly: null }), "—");
  assert.equal(W.peopleLine({ owner: 1, operator: 1, superadmin: 2, admin: 1, editor: 0, viewer: 3, advisor: 1 }), "1 App owner · 1 platform operator · 2 super admins · 1 admin · 0 editors · 3 viewers · 1 advisor row");
  assert.ok(W.EVENT_FILTERS.every((f) => f.value === "" || /^[a-z_]+(,[a-z_]+)*$/.test(f.value)), "every filter is a valid ?types= value");
  const EW = await import("./event-words.ts");
  assert.equal(EW.monitorEventWords("auth.sign_in_denied"), "Sign-in refused");
  assert.equal(EW.monitorEventWords("monitor.viewed"), "Monitor viewed", "round 10's own words first");
  assert.equal(EW.monitorEventWords("request.decided"), "Request: decided", "the rest through chainWords");
  for (const [type, words] of Object.entries(EW.MONITOR_EVENT_WORDS)) assert.match(words, /^[A-Z][^._]*$/, type);
});

// ---------- round 10 (integration): the audit of stream O ----------
test("projectEvent: no program through target.file or the route (an export's file name, an advisor's program download)", () => {
  const exp = M.projectEvent({
    type: "data.export",
    actor: { email: fx.ERIN, uid: "u", role: "admin", kind: "user" },
    route: "/api/advisor/terms/t1/files/BIDA?x=1",
    method: "GET",
    target: { termId: "t1", file: "BIDA_roster_Fall_2026.xlsx", program: "BIDA" },
    details: { format: "xlsx" },
  });
  assert.deepEqual(exp.target, { termId: "t1" });
  assert.equal(exp.route, "/api/advisor/terms/[id]/files/[id]");
  assert.ok(!JSON.stringify(exp).includes("BIDA"), "the program reaches the Monitor");
  // a client-reported export's file is whatever the browser sent: never shown
  const client = M.projectEvent({ type: "data.export_client_reported", target: { file: `${STUDENT} notes.csv` } });
  assert.deepEqual(client.target, {});
  assert.ok(!JSON.stringify(client).includes(STUDENT));
});

test("GET /api/monitor/events: an export entry through the route shows neither its file nor its program", async () => {
  fresh();
  await AC.appendAuditNow(staffActor, { type: "data.export", target: { termId: "t1", file: "BIDA_assignments.xlsx" }, details: { format: "xlsx" } });
  const r = await get(R.events, OPER, "/api/monitor/events?types=data.export");
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.events.length, 1);
  assert.ok(!r.text.includes("BIDA"), r.text);
});

test("summary: a new sign-in account on Firebase Auth's second page is found (the list is in uid order, not by creation)", async () => {
  fresh();
  const now = Date.now();
  const old = new Date(now - 90 * 86_400_000).toUTCString();
  const pages = [
    { users: Array.from({ length: 3 }, (_, i) => ({ email: `old${i}@example.com`, metadata: { creationTime: old } })), pageToken: "p2" },
    { users: [{ email: "brand-new@example.com", metadata: { creationTime: new Date(now - 60_000).toUTCString() } }] },
  ];
  const asked = [];
  env.auth.listUsers = async (max, token) => {
    asked.push([max, token ?? null]);
    return token === "p2" ? pages[1] : pages[0];
  };
  const r = await get(R.summary);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(asked, [[1000, null], [1000, "p2"]]);
  assert.deepEqual(r.json.people.authWithoutAccess.map((a) => a.email), ["brand-new@example.com"]);
  assert.deepEqual(r.json.notes, []);
  // past AUTH_PAGES_MAX pages it stops and says so
  M.forgetMonitorCache();
  let calls = 0;
  env.auth.listUsers = async () => ({ users: [], pageToken: `p${++calls}` });
  const capped = await get(R.summary);
  assert.equal(calls, M.AUTH_PAGES_MAX);
  assert.deepEqual(capped.json.notes, [`Sign-in accounts: only the first ${M.AUTH_PAGES_MAX * 1000} were looked through.`]);
});

test("summary: a rate counter near its limit is listed even when ten quieter ones were touched earlier in the hour", async () => {
  fresh();
  const now = Date.now();
  // ids sorting BEFORE the busy one, touched earlier: without the newest-first order they fill the 10 slots
  for (let i = 0; i < 12; i++) env.seed(`edit_rate/a${String(i).padStart(2, "0")}@school.edu`, { hits: [now - 50 * 60_000], updatedAt: now - 50 * 60_000 });
  const hits = Array.from({ length: 59 }, (_, k) => now - k * 1000);
  env.seed("edit_rate/zz-busy@school.edu", { hits, updatedAt: now - 1000 });
  const r = await get(R.summary);
  assert.equal(r.status, 200, r.text);
  assert.ok(r.json.rateLimits.some((l) => l.key === "edit_rate/zz-busy@school.edu"), JSON.stringify(r.json.rateLimits));
});

test("the page states what a load costs, and the number matches MONITOR_PAGE_READS_MAX", async () => {
  const T = await import("./monitor-text.ts");
  assert.equal(M.MONITOR_PAGE_READS_MAX, M.SUMMARY_READS_MAX + M.EVENTS_SCAN + M.ERRORS_LIMIT);
  assert.equal(T.MONITOR_PAGE_READS_SAID, M.MONITOR_PAGE_READS_MAX);
  // the number is pinned once, here: the words and the docs are matched against the constant
  assert.match(T.MONITOR_REFRESH_COST, new RegExp(`up to about ${M.MONITOR_PAGE_READS_MAX} documents`));
  assert.match(T.MONITOR_REFRESH_COST, /up to a minute old/);
  const page = readFileSync(new URL("../app/(app)/monitor/page.tsx", import.meta.url), "utf8");
  assert.match(page, /\{MONITOR_REFRESH_COST\}/);
  // round 11: a Type change asks for the entries only, the newest request wins; the empty text names no number
  assert.match(page, /if \(onlyTypes\) void loadEvents\(\);/);
  // round 11 review: the agreed caps are pinned here once; the checks above and below stay relative to the constants
  assert.deepEqual([M.SUMMARY_READS_MAX, M.EVENTS_SCAN, M.ERRORS_LIMIT, M.MONITOR_PAGE_READS_MAX], [300, 200, 50, 550]);
  assert.match(page, /\}, \[ask, types\]\);/);
  assert.match(page, /No entries of this type among the newest entries\./);
  for (const doc of ["SECURITY.md", "API_CONTRACT.md"]) {
    const text = readFileSync(new URL(`../../docs/${doc}`, import.meta.url), "utf8");
    assert.match(text, new RegExp(`at most ${M.MONITOR_PAGE_READS_MAX} reads`), doc);
    assert.match(text, new RegExp(`at most ${M.SUMMARY_READS_MAX} reads`), doc);
    assert.match(text, new RegExp(`newest ${M.EVENTS_SCAN} `), doc);
    assert.match(text, new RegExp(`newest ${M.ERRORS_LIMIT}[ ,]`), doc);
    assert.match(text, /`target\.file` \(an export's file name carries the program\)/, doc);
  }
});

test("one Monitor page load (its five calls) reads at most MONITOR_PAGE_READS_MAX on a world past every cap", async () => {
  fresh();
  const now = Date.now();
  seedBusyWorld(now);
  for (let i = 0; i < 120; i++) env.seed(`error_log/m${String(i).padStart(14, "0")}`, { kind: "server", route: "/api/terms/[id]", status: 500, name: "TypeError", message: "x", count: 1, firstAt: Timestamp.fromMillis(now), lastAt: Timestamp.fromMillis(now - i), roles: [] });
  env.token(OPER);
  const m = await meter(env, async () => {
    for (const [mod, path] of [[R.summary, "/api/x"], [R.events, "/api/monitor/events?limit=100"], [R.errors, "/api/x"], [R.platform, "/api/x?part=gcp"], [R.platform, "/api/x?part=vercel"]]) {
      const r = await get(mod, OPER, path);
      assert.equal(r.status, 200, r.text);
    }
  });
  // plus each call's sign-in and its monitor.viewed entry (a few reads apiece)
  assert.ok(m.reads <= M.MONITOR_PAGE_READS_MAX + 40, `${m.reads} reads`);
  console.log(`# measured: one Monitor page load = ${m.reads} reads (MONITOR_PAGE_READS_MAX ${M.MONITOR_PAGE_READS_MAX})`);
});

test("events and errors are kept 60 s per instance; a filter change re-reads nothing and still records its view; the minute's answer misses the view's own entry", async () => {
  fresh();
  const now = Date.now();
  env.clock.set(now);
  seedBusyWorld(now);
  await AC.appendAuditNow(staffActor, { type: "access.added", target: { email: "new@school.edu" }, details: { role: "editor" } });
  env.token(OPER);
  const first = await meter(env, () => get(R.events, OPER, "/api/monitor/events?limit=100"));
  assert.equal(first.result.status, 200, first.result.text);
  assert.equal(first.result.json.cached, false);
  assert.ok(first.reads > 100, `${first.reads} reads: the slice`);
  assert.equal(first.result.json.events[0].type, "monitor.viewed", "a fresh read sees the view's own entry");
  // within the minute: the slice is kept, so the second view costs its entry only, and the answer is the slice taken
  // before this view's entry (deliberately a minute old at most)
  const again = await meter(env, () => get(R.events, OPER, "/api/monitor/events?limit=100"));
  assert.ok(again.reads <= 6, `${again.reads} reads from the cache`);
  assert.equal(again.result.json.cached, true);
  assert.deepEqual(chain(env).at(-1).details, { view: "events", count: 100, cached: true });
  assert.equal(again.result.json.events[0].seq, first.result.json.events[0].seq, "the kept slice: not this view's entry");
  // a filter change: the kept slice filtered in memory
  const filtered = await meter(env, () => get(R.events, OPER, "/api/monitor/events?types=access&limit=100"));
  assert.ok(filtered.reads <= 6, `${filtered.reads} reads for the filter`);
  assert.ok(filtered.result.json.events.length > 0 && filtered.result.json.events.every((e) => e.type.startsWith("access.")));
  assert.deepEqual(chain(env).at(-1).details, { view: "events", count: 100, cached: true, kind: "access" });
  // the errors the same way
  const e1 = await meter(env, () => get(R.errors));
  assert.equal(e1.result.json.cached, false);
  assert.ok(e1.reads > 20, `${e1.reads} reads: the docs`);
  const e2 = await meter(env, () => get(R.errors));
  assert.ok(e2.reads <= 6, `${e2.reads} reads from the cache`);
  assert.deepEqual([e2.result.json.cached, e2.result.json.errors.length], [true, e1.result.json.errors.length]);
  assert.deepEqual(chain(env).at(-1).details, { view: "errors", cached: true });
  // after the minute: read afresh
  env.clock.advance(61_000);
  assert.equal((await get(R.events, OPER, "/api/monitor/events?limit=100")).json.cached, false);
  assert.equal((await get(R.errors)).json.cached, false);
  // forgetMonitorCache forgets both (fresh() relies on it between tests)
  assert.equal((await get(R.errors)).json.cached, true);
  M.forgetMonitorCache();
  assert.equal((await get(R.errors)).json.cached, false);
  assert.equal((await get(R.events, OPER, "/api/monitor/events?limit=100")).json.cached, false);
  env.clock.set(null);
});

test("e2e: the operator block deletes earlier operator accounts before pinning, and the preflight runs before the suite", () => {
  const e2e = readFileSync(new URL("../../scripts/e2e.mjs", import.meta.url), "utf8");
  const pre = e2e.indexOf('e2e: preflight: set PLATFORM_OPERATOR_EMAIL=operator@example.com');
  assert.ok(pre > 0 && pre < e2e.indexOf("const browser = "), "the preflight comes before the browser starts");
  const block = e2e.slice(e2e.indexOf("// round 10 stream O:"), e2e.indexOf("// end round 10 stream O"));
  const clean = block.indexOf("accounts:batchDelete");
  assert.ok(block.indexOf("accounts:lookup") > 0 && clean > 0, "no stale-account cleanup");
  assert.ok(clean < block.indexOf("r10o.opToken = await mint("), "cleaned before the new account is minted");
});
