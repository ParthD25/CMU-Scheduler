// node --test src/lib/failure-log.test.mjs — 2026-11-09: the owner's failure log (failure-log.ts). What an entry keeps
// (scrubbed words, a pattern, a staff address or only a domain, never a body, a query, a key or a student's details),
// the coalescing (same person, area, code and term within 10 minutes), the caps (150 writes a day per instance, 50 for
// a tab's reports, 40 for refusals, 10 per answer, 5 s each), that it never throws, the retention (expireAt and its TTL
// policy, the hourly prune, the 5,000-doc cap) and each call site: a route's 5xx and 403, POST /api/errors (client,
// engine, upload, drive), the database's 503s and a rescued transaction, a denied sign-in, a filing gap, Ask. Through
// the REAL route wrapper and handlers on the in-memory Firestore; what runs after an answer runs when the test says.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const FA = await import("./firebaseAdmin.ts");
const EL = await import("./error-log.ts");
const FL = await import("./failure-log.ts");
const FT = await import("./failure-text.ts");
const { failWrites } = await import("./chain-test.mjs");
const errorsRoute = await import(new URL("../app/api/errors/route.ts", import.meta.url).href);
const meRoute = await import(new URL("../app/api/me/route.ts", import.meta.url).href);

const NOON_PT = Date.UTC(2026, 9, 27, 19, 0); // 12:00 in Los Angeles (PDT)
const NEXT_DAY = Date.UTC(2026, 9, 28, 7, 30); // 00:30 in Los Angeles, the day after
const MIN = 60_000;
const DAY = 86_400_000;
const ADV = "ann@school.edu"; // a BIDA advisor of the fixture world

function fresh() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  env.clock.set(NOON_PT);
  EL.forgetErrorLog();
  FL.forgetFailureLog();
  for (const e of [fx.ED, fx.ERIN, ADV, "nobody@example.org"]) FA.forgetNoAccess(e);
  return env;
}
const docs = (env) => env.db.list("failure_log").sort((a, b) => a.at.toMillis() - b.at.toMillis());
async function quiet(fn) {
  const was = console.error;
  console.error = () => undefined;
  try {
    return await fn();
  } finally {
    console.error = was;
  }
}
const STAFF = { email: fx.ED, role: "editor" };
const fail = (code, extra = {}) => FL.logFailure("api", { code, user: STAFF, ...extra });
/** A route whose handler checks the caller (`role` at least) and then runs `then`. */
const guarded = (role, then) => ({ POST: FA.route(async (req) => (await FA.requireRole(req, role), then())), GET: FA.route(async (req) => (await FA.requireRole(req, role), then())) });

// ---------- what an entry keeps ----------
test("keptWho: a staff user's address and role; the owner flags as labels; an advisor and someone without access only the domain; the operator only the role", () => {
  assert.deepEqual(FL.keptWho({ email: "Ed@School.edu", role: "editor" }), { email: "ed@school.edu", domain: null, role: "editor" });
  assert.deepEqual(FL.keptWho({ email: fx.SUPER, role: "superadmin", owner: true }), { email: fx.SUPER, domain: null, role: "owner" });
  assert.deepEqual(FL.keptWho({ email: "co@school.edu", role: "superadmin", coOwner: true }), { email: "co@school.edu", domain: null, role: "co-owner" });
  assert.deepEqual(FL.keptWho({ email: ADV, role: "advisor" }), { email: null, domain: "school.edu", role: "advisor" }, "an advisor isn't staff: the domain only");
  assert.deepEqual(FL.keptWho({ email: "jsmith@andrew.cmu.edu", role: null }), { email: null, domain: "andrew.cmu.edu", role: "none" }, "maybe a student: the domain only");
  assert.deepEqual(FL.keptWho({ email: "operator@example.com", role: "superadmin", operator: true }), { email: null, domain: null, role: "operator" });
  assert.deepEqual(FL.keptWho(null), { email: null, domain: null, role: "unknown" });
  assert.deepEqual(FL.keptWho({ email: "not an address", role: "editor" }), { email: null, domain: null, role: "editor" });
});

test("keptOf: the message scrubbed (no address, id, number or quoted text), a code from the fixed shape, ids only when they are ids", () => {
  const k = FL.keptOf("api", {
    code: "http_500",
    err: new TypeError(`Cannot read 'name' of x00000003 for ed@school.edu "Ada Lovelace" in 95-703 A sk-ant-abc123`),
    user: STAFF,
    termId: "t1",
    workspaceId: "ws/../1",
    route: "/api/terms/AbC123/changes?student=x00000001",
    ref: "req 1; drop",
  });
  assert.equal(k.message, "TypeError: Cannot read … of … for … in … A …");
  assert.equal(k.route, "/api/terms/[id]/changes");
  assert.equal(k.termId, "t1");
  assert.equal(k.workspaceId, null);
  assert.equal(k.ref, null);
  assert.equal(FL.keptOf("api", { code: "Drop Table" }).code, "other");
  assert.equal(FL.keptOf("api", { code: "x", recovered: "magic" }).recovered, null);
  assert.equal(FL.keptOf("api", { code: "x", recovered: "retry" }).recovered, "retry");
  assert.equal(FL.keptOf("api", { code: "x", status: 1e9 }).status, null);
});

test("an entry: one doc after the answer, with every field of the schema and nothing else (no expireAt: no TTL policy); never a body, query, key or name", async () => {
  const env = fresh();
  FL.logFailure("ask", { code: "timeout", status: 504, message: "No answer from the model for ed@school.edu", user: STAFF, termId: "t1", workspaceId: "ws1", recovered: "local_backup", route: "/api/assistant/ask?q=secret" });
  assert.equal(docs(env).length, 0, "nothing before the answer");
  assert.equal(await env.runAfter(), 1);
  const [d] = docs(env);
  assert.deepEqual(Object.keys(d).sort(), [
    "area", "at", "code", "count", "domain", "email", "fingerprint", "id", "lastAt", "message", "recovered", "ref",
    "resolved", "resolvedAt", "resolvedBy", "role", "route", "status", "termId", "workspaceId",
  ]);
  assert.equal(FL.FAILURE_RETENTION_DAYS, 90);
  assert.deepEqual([d.area, d.code, d.status, d.email, d.role, d.termId, d.workspaceId, d.recovered, d.resolved, d.count], ["ask", "timeout", 504, fx.ED, "editor", "t1", "ws1", "local_backup", false, 1]);
  assert.equal(d.message, "No answer from the model for …");
  assert.equal(d.route, "/api/assistant/ask");
  assert.match(d.fingerprint, /^[0-9a-f]{16}$/);
  const text = JSON.stringify(d);
  for (const bad of ["secret", "ed@school.edu for", "Ada", "x0000"]) assert.ok(!text.includes(bad), bad);
});

test("the indexes file: no TTL policy (2026-11-10, owner: the app keeps the 90 days) and the composite indexes the Logs' queries need", () => {
  const file = JSON.parse(readFileSync(new URL("../../firestore.indexes.json", import.meta.url), "utf8"));
  // a TTL policy needs billing on; with one in the file a full `firebase deploy --only firestore:indexes` fails
  assert.ok(!file.fieldOverrides.some((o) => o.ttl), "no TTL policy in the file");
  assert.deepEqual(file.fieldOverrides.filter((o) => o.collectionGroup === "failure_log"), []);
  // the other PRs' overrides stay beside it (PR #135: a version's lockOrigins map is not indexed)
  assert.ok(file.fieldOverrides.some((o) => o.collectionGroup === "versions" && o.fieldPath === "lockOrigins"), "versions.lockOrigins kept");
  const shapes = file.indexes.filter((i) => i.collectionGroup === "failure_log").map((i) => i.fields.map((f) => `${f.fieldPath} ${f.order}`).join(", "));
  for (const want of [
    "area ASCENDING, at DESCENDING", // ?area=
    "resolved ASCENDING, at DESCENDING", // ?resolved= and "resolve all" of every area
    "resolved ASCENDING, at ASCENDING", // the prune's oldest resolved, the nav's count
    "area ASCENDING, resolved ASCENDING, at DESCENDING", // ?area=&resolved=, "resolve all" of an area
  ]) assert.ok(shapes.includes(want), want);
  const rules = readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8");
  assert.match(rules, /failure_log\/\* \(2026-11-09/);
});

// ---------- coalescing ----------
test("coalescing: the same person, area, code and term within 10 minutes adds to the latest entry; a kind is written at most once a minute", async () => {
  const env = fresh();
  fail("http_500", { termId: "t1" });
  assert.equal(await env.runAfter(), 1);
  env.clock.advance(30_000);
  fail("http_500", { termId: "t1" });
  assert.equal(await env.runAfter(), 0, "within the minute: counted, not scheduled");
  assert.equal(FL.failureLogStats().waiting, 1);
  env.clock.advance(31_000);
  fail("http_500", { termId: "t1" });
  assert.equal(await env.runAfter(), 1);
  let all = docs(env);
  assert.equal(all.length, 1, "one entry");
  assert.equal(all[0].count, 3);
  assert.equal(all[0].lastAt.toMillis(), NOON_PT + 61_000);
  // another person, another term, another code: entries of their own
  FL.logFailure("api", { code: "http_500", user: { email: fx.ERIN, role: "admin" }, termId: "t1" });
  fail("http_500", { termId: "t2" });
  fail("http_502", { termId: "t1" });
  await env.runAfter();
  assert.equal(docs(env).length, 4);
  // past 10 minutes from the latest: a new entry
  env.clock.advance(11 * MIN);
  fail("http_500", { termId: "t1" });
  await env.runAfter();
  all = docs(env).filter((d) => d.code === "http_500" && d.email === fx.ED && d.termId === "t1");
  assert.deepEqual(all.map((d) => d.count), [3, 1]);
});

test("coalescing: a repeat after the entry was marked resolved starts a new one (the owner's mark stays)", async () => {
  const env = fresh();
  fail("http_500");
  await env.runAfter();
  const [first] = docs(env);
  await FL.setFailuresResolved({ email: fx.SUPER, role: "superadmin", owner: true }, { ids: [first.id], resolved: true });
  env.clock.advance(2 * MIN);
  fail("http_500");
  await env.runAfter();
  const all = docs(env);
  assert.equal(all.length, 2);
  assert.deepEqual(all.map((d) => [d.resolved, d.count]), [[true, 1], [false, 1]]);
  assert.equal(all[0].resolvedBy, fx.SUPER);
});

test("the database's entries: one per kind whoever met it, written at most once per 10 minutes per instance", async () => {
  const env = fresh();
  FL.logFailure("database", { code: "quota", user: STAFF });
  FL.logFailure("database", { code: "quota", user: { email: fx.ERIN, role: "admin" }, termId: "t1" });
  assert.equal(await env.runAfter(), 1);
  env.clock.advance(5 * MIN);
  FL.logFailure("database", { code: "quota", user: STAFF });
  assert.equal(await env.runAfter(), 0, "within 10 minutes: counted only");
  env.clock.advance(6 * MIN);
  FL.logFailure("database", { code: "quota", user: STAFF });
  await env.runAfter();
  const all = docs(env);
  assert.equal(all.length, 1);
  assert.equal(all[0].count, 4);
  assert.deepEqual([all[0].email, all[0].role, all[0].termId], [null, "anyone", null], "nobody's, and no term");
});

// ---------- the caps ----------
test("caps: 10 writes per answer, 150 per instance per Pacific day, 50 of them a tab's reports and 40 refusals; the day rolls over", async () => {
  const env = fresh();
  for (let i = 0; i < 12; i++) fail(`code_${i}`);
  assert.equal(await env.runAfter(), 1);
  assert.equal(docs(env).length, FL.FAILURE_WRITES_PER_ANSWER, "10 in one answer");
  fail("code_x");
  await env.runAfter();
  assert.equal(docs(env).length, 13, "the two left over go with the next answer's");
  // the reports' and the refusals' shares
  for (let i = 0; i < 55; i++) {
    FL.logFailure("client", { code: `report_${i}`, user: STAFF }, { report: true });
    await env.runAfter();
  }
  for (let i = 0; i < 45; i++) {
    FL.logFailure("auth", { code: `refused_${i}`, user: STAFF });
    await env.runAfter();
  }
  assert.equal(docs(env).filter((d) => d.area === "client").length, FL.FAILURE_REPORT_WRITES_PER_DAY);
  assert.equal(docs(env).filter((d) => d.area === "auth").length, FL.FAILURE_AUTH_WRITES_PER_DAY);
  for (let i = 0; i < 120; i++) {
    fail(`more_${i}`);
    await env.runAfter();
  }
  assert.equal(docs(env).length, FL.FAILURE_WRITES_PER_DAY);
  assert.deepEqual([FL.FAILURE_WRITES_PER_DAY, FL.FAILURE_REPORT_WRITES_PER_DAY, FL.FAILURE_AUTH_WRITES_PER_DAY, FL.FAILURE_WRITES_PER_ANSWER], [150, 50, 40, 10]);
  assert.ok(FL.failureLogStats().waiting > 0, "the rest waits in memory");
  env.clock.set(NEXT_DAY);
  fail("tomorrow");
  assert.equal(await env.runAfter(), 1);
  assert.equal(docs(env).length, FL.FAILURE_WRITES_PER_DAY + FL.FAILURE_WRITES_PER_ANSWER, "what waited goes first, 10 an answer");
});

test("never throws: odd input, an unknown area, a write the quota refuses (which stops the day's writes; the count waits for tomorrow)", async () => {
  const env = fresh();
  const circular = {};
  circular.self = circular;
  assert.doesNotThrow(() => FL.logFailure("api", null));
  assert.doesNotThrow(() => FL.logFailure("nowhere", { code: "x" }));
  assert.doesNotThrow(() => FL.logFailure("api", { code: circular, message: circular, err: circular, user: circular, termId: circular }));
  assert.doesNotThrow(() => FL.logReportedFailure(null, null));
  assert.doesNotThrow(() => FL.recordRouteFailure(null));
  await env.runAfter();
  const restore = failWrites(env, (p) => p.startsWith("failure_log/"));
  try {
    fail("quota_day");
    await quiet(() => env.runAfter());
  } finally {
    restore();
  }
  const stats = FL.failureLogStats();
  assert.equal(stats.failed, 1);
  assert.equal(stats.writesToday, FL.FAILURE_WRITES_PER_DAY, "stopped for the day");
  env.clock.advance(2 * MIN);
  fail("quota_day");
  assert.equal(await env.runAfter(), 0, "nothing scheduled for the rest of the day");
  env.clock.set(NEXT_DAY);
  fail("quota_day");
  await env.runAfter();
  assert.equal(docs(env).find((d) => d.code === "quota_day").count, 3, "every one counted once it could be written");
});

/** Hold every failure_log commit (a plain create or update) until the test lands them. */
function holdCommits(env) {
  const proto = Object.getPrototypeOf(env.db.collection("failure_log").doc("x"));
  const original = { create: proto.create, update: proto.update };
  const held = [];
  for (const op of ["create", "update"]) {
    proto[op] = function (data) {
      if (!this.path.startsWith("failure_log/")) return original[op].call(this, data);
      return new Promise((resolve, reject) => held.push(() => original[op].call(this, data).then(resolve, reject)));
    };
  }
  return { held, land: () => held.splice(0).forEach((go) => go()), restore: () => Object.assign(proto, original) };
}

test("each write has 5 seconds: a late one lets the answer's after() end and pauses the log for 10 minutes; landing late, it counts once", async (t) => {
  const env = fresh();
  const commits = holdCommits(env);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    fail("slow_1");
    const flush = env.runAfter();
    t.mock.timers.tick(FL.FAILURE_WRITE_DEADLINE_MS);
    assert.equal(await Promise.race([flush.then(() => "ended"), new Promise((r) => setImmediate(() => r("held")))]), "ended");
    env.clock.advance(5 * MIN);
    fail("slow_2");
    assert.equal(await env.runAfter(), 0, "paused");
    commits.land();
    await new Promise((r) => setImmediate(r));
    commits.restore();
    env.clock.advance(6 * MIN);
    fail("slow_3");
    await env.runAfter();
    assert.deepEqual(docs(env).map((d) => [d.code, d.count]), [["slow_1", 1], ["slow_2", 1], ["slow_3", 1]]);
  } finally {
    commits.restore();
  }
});

// ---------- retention ----------
const seedEntry = (env, id, { at, resolved = false, area = "api", code = "http_500", email = fx.ED, termId = null, message = "Error: boom", lastAt = at, count = 1 } = {}) => {
  const k = { area, code, status: 500, message, route: "/api/x", ref: null, email, domain: null, role: "editor", workspaceId: null, termId, recovered: null };
  env.seed(`failure_log/${id}`, { ...FL.failureDoc(k, at, lastAt, count, "f".repeat(16)), resolved, resolvedAt: null, resolvedBy: resolved ? fx.SUPER : null });
};

test("retention: past 90 days an entry is pruned after a write, at most once an hour per instance, 50 at a time", async () => {
  const env = fresh();
  for (let i = 0; i < 3; i++) seedEntry(env, `old${i}`, { at: NOON_PT - 91 * DAY });
  seedEntry(env, "recent", { at: NOON_PT - 10 * DAY });
  fail("a");
  await env.runAfter();
  assert.deepEqual(docs(env).map((d) => d.id).filter((id) => !id.startsWith("T")), ["recent"]);
  assert.equal(FL.failureLogStats().pruned, 3);
  seedEntry(env, "old9", { at: NOON_PT - 95 * DAY });
  env.clock.advance(5 * MIN);
  fail("b");
  await env.runAfter();
  assert.ok(env.db.read("failure_log/old9"), "not within the hour");
  env.clock.advance(61 * MIN);
  fail("c");
  await env.runAfter();
  assert.equal(env.db.read("failure_log/old9"), undefined);
  assert.equal(FL.FAILURE_PRUNE_BATCH, 50);
});

test("retention without a TTL: the Logs and the export show only the last 90 days, whether or not the prune has run", async () => {
  const env = fresh();
  seedEntry(env, "old", { at: NOON_PT - 91 * DAY });
  seedEntry(env, "edge", { at: NOON_PT - 89 * DAY });
  seedEntry(env, "new", { at: NOON_PT - DAY });
  for (const filter of [{ area: null, resolved: "open" }, { area: null, resolved: "all" }, { area: "api", resolved: "open" }]) {
    const page = await FL.listFailures(filter, null);
    assert.deepEqual(page.entries.map((e) => e.id), ["new", "edge"], JSON.stringify(filter));
  }
  const csv = await FL.failuresCsv({ area: null, resolved: "all" });
  assert.equal(csv.rows, 2);
});

test("retention without a TTL: Mark all touches only the last 90 days, the entries the page shows", async () => {
  const env = fresh();
  seedEntry(env, "old", { at: NOON_PT - 91 * DAY });
  seedEntry(env, "new", { at: NOON_PT - DAY });
  const answer = await FL.setFailuresResolved({ email: fx.SUPER }, { resolved: true, all: true });
  assert.deepEqual([answer.changed, answer.more], [1, false]);
  assert.equal(env.db.read("failure_log/new").resolved, true);
  assert.equal(env.db.read("failure_log/old").resolved, false, "past retention: not shown, not touched");
});

test("retention without a TTL: an owner opening the Logs prunes too, after the answer and at most once an hour, with no new failure", async () => {
  const env = fresh();
  seedEntry(env, "old0", { at: NOON_PT - 91 * DAY });
  seedEntry(env, "recent", { at: NOON_PT - DAY });
  const filter = { area: null, resolved: "open" };
  await FL.listFailures(filter, null);
  assert.ok(env.db.read("failure_log/old0"), "never before the answer");
  await env.runAfter();
  assert.equal(env.db.read("failure_log/old0"), undefined, "pruned after the read");
  assert.ok(env.db.read("failure_log/recent"));
  seedEntry(env, "old1", { at: NOON_PT - 95 * DAY });
  env.clock.advance(5 * MIN);
  await FL.listFailures(filter, null);
  await env.runAfter();
  assert.ok(env.db.read("failure_log/old1"), "not within the hour");
  env.clock.advance(61 * MIN);
  await FL.listFailures(filter, null);
  await env.runAfter();
  assert.equal(env.db.read("failure_log/old1"), undefined);
  assert.equal(FL.failureLogStats().pruned, 2);
});

test("retention: past 5,000 entries the oldest resolved go first, then the oldest", async () => {
  const env = fresh();
  const n = FL.FAILURE_MAX_DOCS + 3;
  for (let i = 0; i < n; i++) seedEntry(env, `e${String(i).padStart(5, "0")}`, { at: NOON_PT - DAY + i * 1000, resolved: i === 10 || i === 20 });
  assert.equal(await FL.pruneFailureLog(NOON_PT), 3);
  assert.equal(env.db.read("failure_log/e00010"), undefined, "a resolved one");
  assert.equal(env.db.read("failure_log/e00020"), undefined, "the other resolved one");
  assert.equal(env.db.read("failure_log/e00000"), undefined, "then the oldest");
  assert.ok(env.db.read("failure_log/e00001"));
  assert.equal(env.db.list("failure_log").length, FL.FAILURE_MAX_DOCS);
});

// ---------- the call sites ----------
test("call site 1: a route's 5xx is an entry with the signed-in person, the term the route names and its area", async () => {
  const env = fresh();
  const boom = () => {
    throw new Error("boom for ed@school.edu x00000001");
  };
  const mod = guarded("viewer", boom);
  await quiet(async () => {
    assert.equal((await fx.call(mod, "POST", { email: fx.ED, params: { termId: "t1" }, path: "/api/terms/t1/changes" }, env)).status, 500);
    await fx.call(mod, "POST", { email: fx.ED, params: { termId: "t1" }, path: "/api/terms/t1/runs/r1" }, env);
    await fx.call(mod, "POST", { email: fx.ED, path: "/api/files/abc" }, env);
    await fx.call(mod, "POST", { email: fx.ED, params: { termId: "t1" }, path: "/api/terms/t1/datasets" }, env);
    await env.runAfter();
  });
  const all = docs(env);
  assert.deepEqual(all.map((d) => [d.area, d.code, d.route]).sort(), [
    ["api", "http_500", "/api/terms/[id]/changes"],
    ["engine", "http_500", "/api/terms/[id]/runs/[id]"],
    ["files", "http_500", "/api/files/[id]"],
    ["upload", "http_500", "/api/terms/[id]/datasets"],
  ]);
  const api = all.find((d) => d.area === "api");
  assert.deepEqual([api.email, api.role, api.termId, api.status, api.message], [fx.ED, "editor", "t1", 500, "Error: boom for …"]);
  assert.match(api.ref, /^[0-9a-f]{16}$/, "the request id");
  // error_log keeps its own rule: the role, never the address
  assert.ok(!JSON.stringify(env.db.list("error_log")).includes(fx.ED));
});

test("call site 2: POST /api/errors: a client error or crash, an engine failure, an Upload and a Drive failure, each with the person and term", async () => {
  const env = fresh();
  const send = (body) => fx.call(errorsRoute, "POST", { email: fx.ERIN, body, path: "/api/errors" }, env);
  assert.equal((await send({ kind: "client", route: "/results", name: "TypeError", message: "x of ed@school.edu is undefined", termId: "t1", crash: "page" })).status, 204);
  assert.equal((await send({ kind: "client", route: "/grid", name: "RangeError", message: "bad" })).status, 204);
  assert.equal((await send({ kind: "engine", route: "/run", op: "schedule", status: 504, termId: "t1" })).status, 204);
  assert.equal((await send({ kind: "drive", route: "/upload", code: "download_failed", count: 3, termId: "t1" })).status, 204);
  assert.equal((await send({ kind: "upload", route: "/upload", code: "convert_failed", status: 0 })).status, 204);
  // refused: a code not on the list, a file name, a bad term id, a crash of no known kind
  for (const bad of [
    { kind: "drive", route: "/upload", code: "Budget 2027.xlsx" },
    { kind: "upload", route: "/upload", code: "convert_failed", count: 500 },
    { kind: "client", route: "/", name: "E", message: "m", termId: "../t1" },
    { kind: "client", route: "/", name: "E", message: "m", crash: "everything" },
  ]) assert.equal((await send(bad)).status, 400, JSON.stringify(bad));
  await env.runAfter();
  const by = (area, code) => docs(env).find((d) => d.area === area && d.code === code);
  const crash = by("client", "page_crash");
  assert.deepEqual([crash.email, crash.role, crash.termId, crash.route, crash.message, crash.ref], [fx.ERIN, "admin", "t1", "/results", "TypeError: x of … is undefined", null]);
  assert.ok(by("client", "uncaught_error"));
  const engine = by("engine", "schedule_504");
  assert.deepEqual([engine.status, engine.termId, engine.message], [504, "t1", EL.engineWords(504)]);
  const drive = by("drive", "download_failed");
  assert.deepEqual([drive.count, drive.termId, drive.message], [3, "t1", FT.codeWords("download_failed")]);
  assert.ok(by("upload", "convert_failed"));
  // error_log keeps the client and engine kinds only, as before
  assert.deepEqual([...new Set(env.db.list("error_log").map((d) => d.kind))].sort(), ["client", "engine"]);
  assert.deepEqual(EL.LOGS_REPORT_CODES, FT.FAILURE_REPORT_CODES, "the two lists of codes agree");
});

test("call site 3: the daily quota's and the busy 503s are 'database' entries; a busy transaction the retry saved is 'retried and saved'", async () => {
  const env = fresh();
  const quota = guarded("viewer", () => {
    throw Object.assign(new Error("8 RESOURCE_EXHAUSTED: Quota exceeded."), { code: 8 });
  });
  const busy = guarded("viewer", () => {
    throw Object.assign(new Error("10 ABORTED: Too much contention"), { code: 10 });
  });
  await quiet(async () => {
    assert.equal((await fx.call(quota, "POST", { email: fx.ED }, env)).status, 503);
    assert.equal((await fx.call(busy, "POST", { email: fx.ED }, env)).status, 503);
  });
  let tries = 0;
  const rescued = FA.withContentionRetry(async () => {
    if (++tries === 1) throw Object.assign(new Error("ABORTED"), { code: 10 });
    return "saved";
  }, { sleep: async () => undefined });
  assert.equal(await rescued(), "saved");
  await env.runAfter();
  const all = docs(env).filter((d) => d.area === "database");
  assert.deepEqual(all.map((d) => [d.code, d.status, d.recovered]).sort(), [["busy", 503, null], ["contention", null, "retry"], ["quota", 503, null]]);
  // one entry per kind whoever met it, so it names nobody (the first caller would read as if they met them all)
  const quotaEntry = all.find((d) => d.code === "quota");
  assert.deepEqual([quotaEntry.email, quotaEntry.domain, quotaEntry.role, quotaEntry.termId], [null, null, "anyone", null]);
  assert.equal(FT.userWords(quotaEntry), "Anyone (not kept for the database)");
  assert.equal(FT.recoveredWords("retry"), "Retried and saved");
  assert.equal(docs(env).filter((d) => d.area === "api").length, 0, "never also a server entry");
});

test("call site 4: a denied sign-in (the code, the domain only) and a route's 403 (the reason code, the staff address), never the words", async () => {
  const env = fresh();
  assert.equal((await fx.call(meRoute, "GET", { email: "nobody@example.org", path: "/api/me" }, env)).status, 200);
  assert.equal((await fx.call(meRoute, "GET", { email: "nobody@example.org", path: "/api/me?lite=1" }, env)).status, 200);
  const adminOnly = guarded("admin", () => FA.json({ ok: true }));
  assert.equal((await fx.call(adminOnly, "POST", { email: fx.ED, params: { termId: "t1" }, path: "/api/terms/t1/x" }, env)).status, 403);
  assert.equal((await fx.call(adminOnly, "POST", { email: ADV, path: "/api/x" }, env)).status, 403);
  await env.runAfter();
  const all = docs(env).filter((d) => d.area === "auth");
  const denied = all.find((d) => d.code === "no_access");
  assert.deepEqual([denied.email, denied.domain, denied.role, denied.count, denied.message], [null, "example.org", "none", 1, ""], "the lite check adds nothing");
  const role = all.find((d) => d.code === "role_too_low");
  assert.deepEqual([role.email, role.role, role.termId, role.status, role.message], [fx.ED, "editor", "t1", 403, ""]);
  assert.ok(all.some((d) => d.code === "advisor_not_staff" && d.email === null && d.domain === "school.edu" && d.role === "advisor"));
  assert.equal(FL.refusalCode(new FA.HttpError(403, "x", "access_ended")), "access_ended");
  assert.equal(FL.refusalCode(new FA.HttpError(403, "Your access is Read only. Ask a super admin if you need to make changes.")), "read_only");
  assert.equal(FL.refusalCode(new FA.HttpError(403, "Only the App owner or a co-owner can do this.")), "owner_only");
  assert.equal(FL.refusalCode(new FA.HttpError(403, "That student is outside your programs (x00000003).")), "refused");
});

test("call site 5: a filing gap is a 'files' entry by who and which term; the gap's file name and reason stay on Files", async () => {
  const env = fresh();
  const { recordArchiveFailure } = await import("./archive.ts");
  const user = { uid: `uid-${fx.ERIN}`, email: fx.ERIN, role: "admin", advisor: null, advisorExpiredAt: null };
  await recordArchiveFailure(user, { year: 2027, program: "BIDA", filename: "Ada Lovelace advising.xlsx", source: "run", termId: "t1", runId: "r1", kind: "cheat_sheet.xlsx", workspaceId: "ws1", reason: "the engine export failed for x00000003" });
  await env.runAfter();
  const [d] = docs(env);
  assert.deepEqual([d.area, d.code, d.email, d.termId, d.workspaceId], ["files", "filing_gap", fx.ERIN, "t1", "ws1"]);
  assert.ok(!JSON.stringify(d).includes("Ada") && !JSON.stringify(d).includes("x0000"));
  assert.equal(env.db.list("archive_failures").length, 1, "the gap itself is where it was");
});

test("call site 7: logAskFailure keeps the reason, status and how Ask carried on; askFailureReason reads what it can today", async () => {
  const env = fresh();
  FL.logAskFailure({ reason: "rate_limited", status: 429, recovered: "local_backup", user: STAFF, termId: "t1", workspaceId: "ws1" });
  await env.runAfter();
  const [d] = docs(env);
  assert.deepEqual([d.area, d.code, d.status, d.recovered, d.email, d.termId, d.workspaceId, d.message], ["ask", "rate_limited", 429, "local_backup", fx.ED, "t1", "ws1", FT.codeWords("rate_limited")]);
  const R = FL.askFailureReason;
  assert.equal(R(new Error("Ask is not configured.")), "no_key");
  assert.equal(R(Object.assign(new Error("x"), { code: "ask_budget" })), "budget");
  assert.equal(R(Object.assign(new Error("x"), { statusCode: 401 })), "bad_key");
  assert.equal(R(Object.assign(new Error("x"), { lastError: { statusCode: 429 } })), "rate_limited");
  assert.equal(R(Object.assign(new Error("The operation timed out."), { name: "TimeoutError" })), "timeout");
  assert.equal(R(Object.assign(new Error("x"), { statusCode: 529 })), "api_down");
  assert.equal(R(new TypeError("fetch failed")), "api_down");
  assert.equal(R(Object.assign(new Error("credit balance too low"), { statusCode: 400 })), "other");
  assert.equal(FL.askFailureStatus(Object.assign(new Error("x"), { lastError: { statusCode: 503 } })), 503);
});

// ---------- review fixes (2026-11-09) ----------
test("a stranger's refusals keep no term and are one kind whatever term ids they send; a staff user's keep the term", async () => {
  const env = fresh();
  const editorsOnly = guarded("editor", () => FA.json({ ok: true }));
  for (let i = 0; i < 30; i++) {
    const id = `junk${i}`;
    assert.equal((await fx.call(editorsOnly, "GET", { email: "nobody@example.org", params: { termId: id }, path: `/api/terms/${id}/x` }, env)).status, 403);
  }
  assert.equal(FL.failureLogStats().recorded, 30);
  await env.runAfter();
  const auth = docs(env).filter((d) => d.area === "auth");
  assert.equal(auth.length, 1, "one kind");
  assert.deepEqual([auth[0].email, auth[0].domain, auth[0].role, auth[0].termId, auth[0].workspaceId], [null, "example.org", "none", null, null]);
  // keptOf: no term or workspace for someone without a role, whatever the caller passes
  assert.equal(FL.keptOf("api", { code: "http_500", user: { email: "x@example.org", role: null }, termId: "t1", workspaceId: "ws1" }).termId, null);
  assert.equal(FL.keptOf("api", { code: "http_500", user: null, termId: "t1" }).termId, null);
  assert.equal(FL.keptOf("ask", { code: "timeout", user: { email: ADV, role: "advisor" }, termId: "t1" }).termId, "t1", "an advisor's term stays");
});

test("memory full of refusals: a server's 500 still gets in and is written, and the refusals that can't be written today give way first", async () => {
  const env = fresh();
  // the day's 40 refusal writes used up
  for (let i = 0; i < FL.FAILURE_AUTH_WRITES_PER_DAY; i++) {
    FL.logFailure("auth", { code: `used_${i}`, user: STAFF });
    await env.runAfter();
  }
  assert.equal(docs(env).length, FL.FAILURE_AUTH_WRITES_PER_DAY);
  // then refusals (a staff user's, each a kind of its own) fill every place in memory
  for (let i = 0; i < FL.FAILURE_PENDING_MAX; i++) FL.logFailure("auth", { code: "role_too_low", user: STAFF, termId: `t${i}` });
  assert.equal(FL.failureLogStats().waiting, FL.FAILURE_PENDING_MAX);
  // an editor's engine 500 the same day: one refusal (the oldest, which can't be written today) gives way
  env.clock.advance(2 * MIN);
  FL.logFailure("engine", { code: "http_500", status: 500, user: STAFF, termId: "t1" });
  await env.runAfter();
  const engine = docs(env).filter((d) => d.area === "engine");
  assert.equal(engine.length, 1, "written");
  assert.equal(FL.failureLogStats().dropped, 1, "the refusal let go is counted");
  // with the refusals' share still open, a newcomer refusal gives way to nothing but its own kind: dropped
  env.clock.set(NEXT_DAY);
  FL.forgetFailureLog();
  for (let i = 0; i < FL.FAILURE_PENDING_MAX; i++) FL.logFailure("auth", { code: "role_too_low", user: STAFF, termId: `u${i}` });
  FL.logFailure("auth", { code: "role_too_low", user: STAFF, termId: "one_more" });
  assert.equal(FL.failureLogStats().dropped, 1);
  // ...but a server's failure takes the oldest refusal's place
  FL.logFailure("api", { code: "http_502", status: 502, user: STAFF });
  assert.equal(FL.failureLogStats().dropped, 2);
  assert.equal(FL.failureLogStats().waiting, FL.FAILURE_PENDING_MAX);
});

test("the whole flush has 8 seconds: writes each in time but slow together stop it without pausing the log; what is left waits", async (t) => {
  const env = fresh();
  const commits = holdCommits(env);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = () => new Promise((r) => setImmediate(r));
  try {
    fail("slow_a");
    fail("slow_b");
    fail("slow_c");
    let ended = false;
    const flush = env.runAfter().then(() => (ended = true));
    await settle();
    assert.equal(commits.held.length, 1, "the first write is out");
    t.mock.timers.tick(4_000); // in time
    commits.land();
    await settle();
    await settle();
    assert.equal(commits.held.length, 1, "the second write is out");
    t.mock.timers.tick(4_000); // in time too, but the flush's 8 s are up
    await settle();
    await settle();
    assert.equal(ended, true, "after() ends at the flush's budget");
    await flush;
    assert.equal(FL.failureLogStats().pausedUntil, null, "not paused: each write was in time");
    commits.land();
    await settle();
    commits.restore();
    assert.deepEqual(docs(env).map((d) => d.code).sort(), ["slow_a", "slow_b"]);
    assert.equal(FL.failureLogStats().waiting, 1, "slow_c waits for a later answer");
    assert.equal(FL.FAILURE_FLUSH_BUDGET_MS, 8_000);
    env.clock.advance(2 * MIN);
    fail("slow_d");
    await env.runAfter();
    assert.deepEqual(docs(env).map((d) => d.code).sort(), ["slow_a", "slow_b", "slow_c", "slow_d"]);
  } finally {
    commits.restore();
  }
});

test("the stats say when the log has stopped for today or paused, and Settings › System and the Monitor show it", async () => {
  const env = fresh();
  const ST = await import("./system-text.ts");
  assert.equal(FL.failureLogStats().stoppedForToday, false);
  const restore = failWrites(env, (p) => p.startsWith("failure_log/"));
  try {
    fail("quota_day");
    await quiet(() => env.runAfter());
  } finally {
    restore();
  }
  const stats = FL.failureLogStats();
  assert.equal(stats.stoppedForToday, true);
  const [line] = ST.failureLogLines(stats);
  assert.match(line, /^Records › Logs on this server: 1 failure recorded, 150 of 150 writes used today; stopped for today: the database's daily limit refused a write/);
  assert.match(line, /1 waiting to be written; 1 writes failed\.$/);
  assert.deepEqual(ST.failureLogLines(undefined), []);
  const SS = await import("./system-status.ts");
  assert.equal((await SS.errorLogView(env.db)).failures.stoppedForToday, true, "the System panel's and the Monitor's view carry it");
  env.clock.set(NEXT_DAY);
  assert.equal(FL.failureLogStats().stoppedForToday, false, "a new day");
});

test("Show older after the entry it goes on from is gone: a 409 asking for a refresh, never the first page again", async () => {
  const env = fresh();
  for (let i = 0; i < FL.FAILURE_PAGE + 5; i++) seedEntry(env, `e${String(i).padStart(3, "0")}`, { at: NOON_PT - DAY + i * 1000 });
  const filter = { area: null, resolved: "open" };
  const first = await FL.listFailures(filter, null);
  assert.ok(first.next);
  const older = await FL.listFailures(filter, first.next);
  assert.equal(older.entries.length, 5);
  assert.ok(!older.entries.some((e) => first.entries.some((f) => f.id === e.id)), "no row twice");
  await env.db.collection("failure_log").doc(first.next).delete();
  await assert.rejects(FL.listFailures(filter, first.next), (e) => e.status === 409 && e.message === FL.FAILURE_PAGE_GONE);
});

test("the words: every area labelled, codes in plain words, the person as the page shows them", () => {
  for (const a of FT.FAILURE_AREAS) assert.ok(FT.AREA_LABELS[a], a);
  assert.equal(FT.codeWords("http_503"), "The server answered 503");
  assert.equal(FT.codeWords("validate_504", "engine"), "Engine (validate) answered 504");
  assert.equal(FT.codeWords("schedule_timeout", "engine"), "Engine (schedule) ran past the page's time limit");
  assert.equal(FT.codeWords("something_new"), "something new");
  // "other" is keptOf's code for one it couldn't keep, in every area: only Ask's reads as a model call
  assert.equal(FT.codeWords("other", "ask"), "Ask's model call failed");
  for (const area of ["api", "upload", "client"]) assert.equal(FT.codeWords("other", area), "Another failure (its code wasn't one the Logs keep)", area);
  assert.equal(FL.keptOf("upload", { code: "Not A Code" }).code, "other");
  assert.equal(FT.userWords({ email: null, domain: "school.edu", role: "advisor" }), "An advisor at school.edu");
  assert.equal(FT.markAllNote(1, false), "1 entry marked resolved.");
  assert.equal(FT.markAllNote(2000, true), "2,000 entries marked resolved. More are still open; press the button again.");
  assert.equal(FT.userWords({ email: null, domain: "example.org", role: "none" }), "Someone at example.org");
  assert.equal(FT.userWords({ email: null, domain: null, role: "operator" }), "Platform operator");
  assert.deepEqual([FT.navCount(0), FT.navCount(null), FT.navCount(7), FT.navCount(140)], ["", "", "7", "99+"]);
  for (const r of FT.RECOVERED_CODES) assert.ok(FT.RECOVERED_WORDS[r], r);
});

test("one writer: failure_log/ is written by failure-log.ts only", () => {
  const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const others = ["./firebaseAdmin.ts", "./error-log.ts", "./archive.ts", "./advisor-store.ts", "../app/api/me/route.ts", "../app/api/errors/route.ts", "../app/api/assistant/ask/route.ts"];
  for (const p of others) assert.doesNotMatch(src(p), /collection\(\s*["'`]failure_log/, p);
  assert.match(src("./failure-log.ts"), /^\/\/ This is the ONLY file that writes failure_log\/\.$/m);
});

test("the browser side: a crash an error boundary caught is a client report with its kind and the term; a Stop or a server answer is none", async () => {
  const CE = await import("./client-errors.ts");
  const e = new TypeError("x is undefined");
  assert.deepEqual(CE.crashReport(e, "page", "/grid", "t1"), { kind: "client", route: "/grid", name: "TypeError", message: "x is undefined", stack: e.stack, crash: "page", termId: "t1" });
  assert.equal(CE.crashReport(Object.assign(new Error("Forbidden"), { status: 403, code: null }), "page", "/grid"), null, "a server answer: the server logged it");
  assert.equal(CE.crashReport(Object.assign(new Error("stop"), { name: "AbortError" }), "app", "/"), null);
  assert.equal(CE.crashReport(e, "app", "/", "../t1").termId, undefined, "an id only");
  // the dedupe tells the kinds apart, and an Upload or Drive report by its code
  const sent = [];
  const report = CE.createReporter((b) => sent.push(b), () => 0);
  assert.equal(report({ kind: "drive", route: "/upload", code: "download_failed", count: 2 }), true);
  assert.equal(report({ kind: "drive", route: "/upload", code: "download_failed", count: 3 }), false, "once per tab");
  assert.equal(report({ kind: "upload", route: "/upload", code: "convert_failed" }), true);
  assert.equal(report({ kind: "client", route: "/grid", name: "E", message: "m", crash: "page" }), true);
  assert.equal(report({ kind: "client", route: "/grid", name: "E", message: "m" }), true, "a crash and a plain error are two kinds");
  const via = [];
  assert.equal(report({ kind: "client", route: "/", name: "E", message: "n", crash: "app" }, (b) => via.push(b)), true);
  assert.deepEqual([sent.length, via.length], [4, 1], "a boundary's own sender takes its report");
});

test("PR #136 review: both providers tell the reporter the term on screen, and Show older drops a cursor the server called gone", () => {
  const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  assert.match(src("../components/AppProvider.tsx"), /setReportTerm\(shownTermId\)/);
  const advisor = src("../app/advisor/AdvisorProvider.tsx");
  assert.match(advisor, /useParams<\{ termId\?: string \}>\(\)/);
  assert.match(advisor, /setReportTerm\(shownTermId\)/);
  // a 409 (FAILURE_PAGE_GONE) clears `next`, so the button that would repeat it goes away until Refresh
  const logs = src("../app/(app)/logs/page.tsx");
  assert.match(logs, /e instanceof api\.ApiError && e\.status === 409\) setNext\(null\)/);
  // a successful Show older clears an earlier failure's words; a failed first read says so instead of "Loading…"
  assert.match(logs, /setNext\(list\.next\);\s*setProblem\(null\); \/\/ an earlier failed Show older/);
  assert.match(logs, /problem && !busy \? "The Logs couldn't be read\. Press Refresh to try again\." : "Loading…"/);
});

// ---------- review fixes (2026-11-19) ----------
const logsRoute = await import(new URL("../app/api/owner/logs/route.ts", import.meta.url).href);
const { ChainError } = await import("./audit-chain.ts");
const settle = () => new Promise((r) => setImmediate(r));
const OPEN = { area: null, resolved: "open" };

test("review of #136: a burst and then nothing is written in full after the next answer of any route, once the kind is due", async () => {
  const env = fresh();
  const anyRoute = guarded("viewer", () => FA.json({ ok: true }));
  const answer = () => fx.call(anyRoute, "GET", { email: fx.ED, path: "/api/terms" }, env);
  fail("http_500", { termId: "t1" });
  assert.equal(await env.runAfter(), 1);
  for (let i = 0; i < 19; i++) {
    env.clock.advance(3_000);
    fail("http_500", { termId: "t1" });
  }
  assert.equal(await env.runAfter(), 0, "19 more within the minute: counted, not scheduled");
  assert.equal((await answer()).status, 200);
  assert.equal(await env.runAfter(), 0, "an answer inside the minute schedules nothing either");
  assert.deepEqual([docs(env)[0].count, FL.failureLogStats().waiting], [1, 19]);
  env.clock.advance(30 * MIN); // and then no failure at all
  assert.equal((await answer()).status, 200);
  assert.equal(await env.runAfter(), 1, "the next answer, whatever it is, once the kind is due");
  assert.deepEqual(docs(env).map((d) => [d.count, d.lastAt.toMillis()]), [[20, NOON_PT + 57_000]], "the whole burst, in the one entry");
  assert.equal(FL.failureLogStats().waiting, 0);
  // an owner's read of the Logs is such an answer too (its routes use the same wrapper)
  fail("http_500", { termId: "t1" });
  env.clock.advance(10_000);
  fail("http_500", { termId: "t1" });
  assert.equal(await env.runAfter(), 0, "written a moment ago: these two wait");
  env.clock.advance(MIN);
  assert.equal((await fx.call(logsRoute, "GET", { email: fx.SUPER, path: "/api/owner/logs" }, env)).status, 200);
  assert.equal(await env.runAfter(), 1);
  assert.deepEqual(docs(env).map((d) => d.count), [20, 2], "past 10 minutes from the first entry's latest: a new one");
  // the check itself reads nothing, and one flush is queued however many answers follow within the minute
  fail("http_500", { termId: "t1" });
  env.clock.advance(MIN);
  const reads = env.db.reads;
  FL.flushFailuresIfDue();
  FL.flushFailuresIfDue();
  assert.equal(env.db.reads, reads, "in memory only");
  assert.equal(await env.runAfter(), 1, "queued once");
  assert.deepEqual(docs(env).map((d) => d.count), [20, 3]);
  // stopped for today (the quota refused a write): an answer schedules nothing, and what waits stays in memory
  const restore = failWrites(env, (p) => p.startsWith("failure_log/"));
  try {
    env.clock.advance(2 * MIN);
    fail("http_500", { termId: "t1" });
    await quiet(() => env.runAfter());
  } finally {
    restore();
  }
  assert.equal(FL.failureLogStats().stoppedForToday, true);
  env.clock.advance(2 * MIN);
  assert.equal((await answer()).status, 200);
  assert.equal(await env.runAfter(), 0);
  assert.equal(FL.failureLogStats().waiting, 1);
  // off (another log's tests count what runs after an answer): nothing
  FL.forgetFailureLog({ off: true });
  assert.equal((await answer()).status, 200);
  assert.equal(await env.runAfter(), 0);
});

test("review of #136: a write that lands after its deadline leaves the log paused, and the next late write doubles the pause", async (t) => {
  const env = fresh();
  const commits = holdCommits(env);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    fail("slow_1");
    let flush = env.runAfter();
    t.mock.timers.tick(FL.FAILURE_WRITE_DEADLINE_MS);
    await flush;
    const until = new Date(NOON_PT + FL.FAILURE_PAUSE_MS).toISOString();
    assert.equal(FL.failureLogStats().pausedUntil, until, "paused for 10 minutes at the deadline");
    commits.land(); // the slow commit lands after all
    await settle();
    assert.deepEqual(docs(env).map((d) => [d.code, d.count]), [["slow_1", 1]]);
    assert.equal(FL.failureLogStats().pausedUntil, until, "landing late does not lift the pause its own deadline set");
    env.clock.advance(61_000);
    fail("slow_2");
    assert.equal(await env.runAfter(), 0, "inside the pause: counted only");
    // past the pause the database is still slow: the pause doubles (it starts over only once a write is in time)
    env.clock.advance(10 * MIN);
    fail("slow_3");
    flush = env.runAfter();
    await settle();
    t.mock.timers.tick(FL.FAILURE_WRITE_DEADLINE_MS);
    await flush;
    assert.equal(FL.failureLogStats().pausedUntil, new Date(env.clock.now() + 2 * FL.FAILURE_PAUSE_MS).toISOString(), "20 minutes");
    commits.land();
    await settle();
    commits.restore();
    env.clock.advance(21 * MIN);
    fail("slow_4");
    await env.runAfter();
    assert.deepEqual(docs(env).map((d) => [d.code, d.count]), [["slow_1", 1], ["slow_2", 1], ["slow_3", 1], ["slow_4", 1]], "each counted once");
    assert.equal(FL.failureLogStats().pausedUntil, null);
    // a write in time started the doubling over: the next late one pauses for 10 minutes again
    const again = holdCommits(env);
    try {
      env.clock.advance(2 * MIN);
      fail("slow_5");
      flush = env.runAfter();
      await settle();
      t.mock.timers.tick(FL.FAILURE_WRITE_DEADLINE_MS);
      await flush;
      assert.equal(FL.failureLogStats().pausedUntil, new Date(env.clock.now() + FL.FAILURE_PAUSE_MS).toISOString());
      again.land();
      await settle();
    } finally {
      again.restore();
    }
  } finally {
    commits.restore();
  }
});

test("review of #136: a Mark resolved that lands between a repeat's read and its write is seen: the mark and its count stay, the repeat is a new entry", async () => {
  const env = fresh();
  const owner = { email: fx.SUPER, role: "superadmin", owner: true };
  fail("http_500");
  await env.runAfter();
  const [first] = docs(env);
  env.clock.advance(2 * MIN);
  fail("http_500");
  // the owner's Mark resolved commits after the repeat's write has read the entry and before it writes
  env.db._abortOnce = () => FL.setFailuresResolved(owner, { ids: [first.id], resolved: true });
  await env.runAfter();
  assert.equal(env.db._abortOnce, null, "the repeat's write is a transaction");
  assert.deepEqual(docs(env).map((d) => [d.resolved, d.count]), [[true, 1], [false, 1]]);
  assert.equal(docs(env)[0].resolvedBy, fx.SUPER);
  // an entry that is gone (the prune took it) gets a new one too, and an open one is still added to (1 read, 1 write)
  env.clock.advance(2 * MIN);
  fail("http_500");
  const before = { reads: env.db.reads, writes: env.db.writes };
  await env.runAfter();
  assert.deepEqual([env.db.reads - before.reads, env.db.writes - before.writes], [1, 1]);
  assert.deepEqual(docs(env).map((d) => d.count), [1, 2]);
  await env.db.collection("failure_log").doc(docs(env)[1].id).delete();
  env.clock.advance(2 * MIN);
  fail("http_500");
  await env.runAfter();
  assert.deepEqual(docs(env).map((d) => [d.resolved, d.count]), [[true, 1], [false, 1]]);
});

test("review of #136: the quota refusing a repeat's write inside its transaction stops the day's writes, as it does for a new entry", async () => {
  const env = fresh();
  fail("http_500");
  await env.runAfter();
  env.clock.advance(2 * MIN);
  fail("http_500");
  // as firebaseAdmin's failFastOnQuota hands a transaction's quota error on: a ChainError with the quota's words, no code
  const restore = failWrites(env, (p) => p.startsWith("failure_log/"), new ChainError(503, FA.QUOTA_MESSAGE));
  try {
    await quiet(() => env.runAfter());
  } finally {
    restore();
  }
  const stats = FL.failureLogStats();
  assert.deepEqual([stats.failed, stats.stoppedForToday, stats.waiting], [1, true, 1]);
  env.clock.set(NEXT_DAY);
  fail("http_500");
  await env.runAfter();
  assert.deepEqual(docs(env).map((d) => d.count), [3], "every one counted once it could be written");
});

test("review of #138: the prune an owner's read of the Logs starts honours the write path's guards: none while stopped for today, none for a refused read", async () => {
  const env = fresh();
  seedEntry(env, "old0", { at: NOON_PT - 91 * DAY });
  const restore = failWrites(env, (p) => p.startsWith("failure_log/"));
  try {
    fail("quota_day");
    await quiet(() => env.runAfter());
  } finally {
    restore();
  }
  assert.equal(FL.failureLogStats().stoppedForToday, true);
  await FL.listFailures(OPEN, null);
  assert.equal(await env.runAfter(), 0, "stopped for today: no prune");
  assert.ok(env.db.read("failure_log/old0"));
  // the day after: a read that is refused (a bad page, a page that is gone) schedules nothing and takes no hourly slot
  env.clock.set(NEXT_DAY);
  await assert.rejects(FL.listFailures(OPEN, "not an id!"), (e) => e.status === 400);
  await assert.rejects(FL.listFailures(OPEN, "gone"), (e) => e.status === 409);
  assert.equal(await env.runAfter(), 0, "a refused read: no prune");
  await FL.listFailures(OPEN, null);
  assert.ok(env.db.read("failure_log/old0"), "never before the answer");
  assert.equal(await env.runAfter(), 1, "the read that succeeds prunes, in the same hour");
  assert.equal(env.db.read("failure_log/old0"), undefined);
  assert.equal(FL.failureLogStats().pruned, 1);
});

test("review of #138: no prune from a read while the log is paused; a prune that hangs ends at the write deadline; one that fails is logged, never thrown", async (t) => {
  let env = fresh();
  seedEntry(env, "old0", { at: NOON_PT - 91 * DAY });
  const commits = holdCommits(env);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    fail("slow_1");
    const flush = env.runAfter();
    t.mock.timers.tick(FL.FAILURE_WRITE_DEADLINE_MS);
    await flush;
    assert.ok(FL.failureLogStats().pausedUntil, "paused");
    await FL.listFailures(OPEN, null);
    assert.equal(await env.runAfter(), 0, "paused: no prune");
    assert.ok(env.db.read("failure_log/old0"));
    commits.land();
    await settle();
  } finally {
    commits.restore();
  }
  // a prune whose delete never comes back: the answer's after() ends at the deadline, and the log pauses as for a late write
  env = fresh();
  seedEntry(env, "old0", { at: NOON_PT - 91 * DAY });
  const batchOf = env.db.batch;
  env.db.batch = function () {
    return Object.assign(batchOf.call(this), { commit: () => new Promise(() => undefined) });
  };
  await FL.listFailures(OPEN, null);
  const after = env.runAfter();
  await settle();
  t.mock.timers.tick(FL.FAILURE_WRITE_DEADLINE_MS);
  assert.equal(await Promise.race([after.then(() => "ended"), new Promise((r) => setImmediate(() => r("held")))]), "ended");
  assert.equal(FL.failureLogStats().pausedUntil, new Date(NOON_PT + FL.FAILURE_PAUSE_MS).toISOString());
  // a prune that fails: logged by its type only, nothing thrown into after()
  env = fresh();
  seedEntry(env, "old0", { at: NOON_PT - 91 * DAY });
  env.db.batch = function () {
    return Object.assign(batchOf.call(this), { commit: async () => Promise.reject(new Error("boom for ed@school.edu")) });
  };
  await FL.listFailures(OPEN, null);
  const logged = [];
  const was = console.error;
  console.error = (line) => logged.push(String(line));
  try {
    assert.equal(await env.runAfter(), 1);
  } finally {
    console.error = was;
  }
  assert.equal(logged.length, 1);
  assert.ok(!logged[0].includes("ed@school.edu"), "never the message");
  assert.equal(FL.failureLogStats().pruned, 0);
  assert.ok(env.db.read("failure_log/old0"));
});
