// node --test src/lib/owner-logs.test.mjs — 2026-11-09: Records › Logs' routes (src/app/api/owner/logs/*). The App
// owner, co-owners and the platform operator only (a plain super admin, an admin, an editor and an advisor get 403);
// newest first with the area and resolved filters and paging; resolve and reopen by id and for a whole filter; the
// nav's count; the CSV export (csv.ts's formula guard, a data.export entry first). Through the REAL route handlers on
// the in-memory Firestore.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const FA = await import("./firebaseAdmin.ts");
const FL = await import("./failure-log.ts");
const { forgetOperatorPin } = await import("./operator.ts");
const { chain } = await import("./chain-test.mjs");
const at = (p) => import(new URL(`../app/api/owner/logs/${p}route.ts`, import.meta.url).href);
const list = await at("");
const count = await at("count/");
const resolve = await at("resolve/");
const exportRoute = await at("export/");

const NOON = Date.UTC(2026, 10, 9, 17, 0); // Nov 9, 2026, 12:00 PM ET
const MIN = 60_000;
const DAY = 86_400_000;
const CO = "co@school.edu";
const SA = "sa@school.edu";
const OPER = "operator@example.com";
const ADV = "ann@school.edu";

process.env.PLATFORM_OPERATOR_EMAIL = OPER;
delete process.env.PLATFORM_OPERATOR_UID;
delete process.env.MONITOR_ALLOWED_IPS;

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.clock.set(NOON);
  FL.forgetFailureLog();
  forgetOperatorPin();
  env.seed("system/operator", { email: OPER, uid: `uid-${OPER}`, googleSub: `sub-${OPER}`, capturedAt: fx.past(3) });
  const staff = (extra = {}) => ({ role: "superadmin", name: null, addedBy: fx.SUPER, addedAt: fx.past(10), updatedBy: fx.SUPER, updatedAt: fx.past(10), ...extra });
  env.seed(`access/${SA}`, staff());
  env.seed(`access/${CO}`, staff({ coOwner: true }));
  for (const e of [fx.SUPER, CO, SA, OPER, fx.ERIN, fx.ED, ADV]) FA.forgetNoAccess(e);
  return env;
}
const call = (mod, method, email, { body, query = "", params } = {}) =>
  fx.call(mod, method, { email, body, params, path: `/api/owner/logs${query}` }, env);

let n = 0;
/** One entry as failure-log.ts writes it (its own doc builder), `minsAgo` minutes before NOON. */
function seed(minsAgo, { area = "api", code = "http_500", email = fx.ED, role = "editor", domain = null, termId = null, message = "Error: boom", resolved = false, recovered = null, count: c = 1 } = {}) {
  const id = `F${String(++n).padStart(6, "0")}`;
  const t = NOON - minsAgo * MIN;
  const k = { area, code, status: 500, message, route: "/api/terms/[id]/changes", ref: "abc123", email, domain, role, workspaceId: "ws1", termId, recovered };
  env.seed(`failure_log/${id}`, { ...FL.failureDoc(k, t, t, c, "f".repeat(16)), resolved, resolvedAt: null, resolvedBy: resolved ? fx.SUPER : null });
  return id;
}

test("who may read the Logs: the App owner, a co-owner and the platform operator; a plain super admin, admin, editor and advisor get 403", async () => {
  fresh();
  seed(5);
  for (const email of [fx.SUPER, CO, OPER]) {
    for (const [mod, method, body] of [[list, "GET"], [count, "GET"], [resolve, "POST", { resolved: true, all: true }], [exportRoute, "GET"]]) {
      const r = await call(mod, method, email, { body });
      assert.equal(r.status, 200, `${email} ${method}: ${r.text}`);
    }
  }
  for (const email of [SA, fx.ERIN, fx.ED, ADV, "nobody@school.edu"]) {
    for (const [mod, method, body] of [[list, "GET"], [count, "GET"], [resolve, "POST", { resolved: true, all: true }], [exportRoute, "GET"]]) {
      assert.equal((await call(mod, method, email, { body })).status, 403, `${email} ${method}`);
    }
  }
});

test("the list: newest first, 50 a page (before: the last id), filtered by area and by resolved (open by default); the term's name looked up", async () => {
  fresh();
  const ids = [];
  for (let i = 0; i < 55; i++) ids.push(seed(i, { termId: i === 0 ? "t1" : null }));
  seed(100, { area: "ask", code: "timeout", recovered: "local_backup", termId: "t9" });
  seed(200, { area: "ask", code: "budget", resolved: true });
  const page1 = await call(list, "GET", fx.SUPER, { query: "?area=api" });
  assert.equal(page1.status, 200, page1.text);
  assert.equal(page1.json.entries.length, FL.FAILURE_PAGE);
  assert.equal(page1.json.entries[0].id, ids[0], "newest first");
  assert.equal(page1.json.entries[0].termName, "Fall 2027");
  assert.deepEqual(Object.keys(page1.json.entries[0]).sort(), ["area", "at", "code", "count", "domain", "email", "id", "lastAt", "message", "recovered", "ref", "resolved", "resolvedAt", "resolvedBy", "role", "route", "status", "termId", "termName", "workspaceId"]);
  assert.equal(page1.json.next, page1.json.entries.at(-1).id);
  const page2 = await call(list, "GET", fx.SUPER, { query: `?area=api&before=${page1.json.next}` });
  assert.equal(page2.json.entries.length, 5);
  assert.equal(page2.json.next, null);
  assert.equal(new Set([...page1.json.entries, ...page2.json.entries].map((e) => e.id)).size, 55, "no entry twice");
  const ask = await call(list, "GET", fx.SUPER, { query: "?area=ask" });
  assert.deepEqual(ask.json.entries.map((e) => [e.code, e.recovered, e.termName]), [["timeout", "local_backup", "Fall 2028 (deleted)"]], "open only by default");
  const resolvedAsk = await call(list, "GET", fx.SUPER, { query: "?area=ask&resolved=resolved" });
  assert.deepEqual(resolvedAsk.json.entries.map((e) => e.code), ["budget"]);
  const all = await call(list, "GET", fx.SUPER, { query: "?resolved=all" });
  assert.equal(all.json.entries.length, 50);
  for (const q of ["?area=nowhere", "?resolved=maybe", "?before=../x"]) assert.equal((await call(list, "GET", fx.SUPER, { query: q })).status, 400, q);
  assert.equal(chain(env).filter((e) => e.type !== "auth.sign_in").length, 0, "a look writes nothing to the record");
});

test("resolve and reopen: by id (who and when kept) and for a whole filter, 200 at a time; the nav's count follows", async () => {
  fresh();
  const a = seed(1);
  const b = seed(2, { area: "ask", code: "timeout" });
  seed(3, { area: "ask", code: "api_down" });
  seed(8 * 24 * 60); // 8 days ago: not in the count
  let c = await call(count, "GET", fx.SUPER);
  assert.deepEqual(c.json, { unresolvedWeek: 3 });
  let r = await call(resolve, "POST", CO, { body: { ids: [a, "Fnosuch"], resolved: true } });
  assert.deepEqual(r.json, { changed: 1, more: false });
  const doc = env.db.read(`failure_log/${a}`);
  assert.deepEqual([doc.resolved, doc.resolvedBy, doc.resolvedAt.toMillis() > 0], [true, CO, true]);
  r = await call(resolve, "POST", fx.SUPER, { body: { all: true, area: "ask", resolved: true } });
  assert.deepEqual(r.json, { changed: 2, more: false });
  c = await call(count, "GET", fx.SUPER);
  assert.deepEqual(c.json, { unresolvedWeek: 0 }, "the count on this instance follows at once");
  r = await call(resolve, "POST", OPER, { body: { ids: [b], resolved: false } });
  assert.deepEqual(r.json, { changed: 1, more: false });
  assert.deepEqual([env.db.read(`failure_log/${b}`).resolved, env.db.read(`failure_log/${b}`).resolvedBy], [false, null]);
  r = await call(resolve, "POST", OPER, { body: { all: true, resolved: true } });
  assert.equal(env.db.read(`failure_log/${b}`).resolvedBy, "Platform operator", "never the operator's address");
  for (const bad of [{}, { resolved: "yes", ids: [a] }, { resolved: true }, { resolved: true, ids: [] }, { resolved: true, ids: ["../x"] }, { resolved: true, all: true, area: "x" }, { resolved: true, ids: Array(201).fill(a) }]) {
    assert.equal((await call(resolve, "POST", fx.SUPER, { body: bad })).status, 400, JSON.stringify(bad));
  }
  // 200 at a time
  for (let i = 0; i < 205; i++) seed(10 + i, { area: "client", code: "uncaught_error" });
  r = await call(resolve, "POST", fx.SUPER, { body: { all: true, area: "client", resolved: true } });
  assert.deepEqual(r.json, { changed: 200, more: true });
  r = await call(resolve, "POST", fx.SUPER, { body: { all: true, area: "client", resolved: true } });
  assert.deepEqual(r.json, { changed: 5, more: false });
  assert.equal(chain(env).filter((e) => !e.type.startsWith("auth.")).length, 0, "the Logs are not the activity record");
});

test("the CSV export: the filter's rows in plain words with ET times, every text cell through csv.ts's formula guard, a data.export entry first", async () => {
  fresh();
  seed(1, { email: "=cmd@school.edu", message: "=HYPERLINK(evil)", termId: "t1", recovered: "retry", count: 4 });
  seed(2, { area: "auth", code: "no_access", email: null, domain: "example.org", role: "none" });
  seed(3, { area: "ask", code: "timeout" });
  const r = await call(exportRoute, "GET", fx.SUPER, { query: "?resolved=all" });
  assert.equal(r.status, 200, r.text);
  assert.match(r.headers.get("content-type"), /^text\/csv/);
  assert.match(r.headers.get("content-disposition"), /^attachment; filename="failure_log_2026-11-09\.csv"$/);
  const lines = r.text.trim().split("\r\n");
  assert.equal(lines[0], FL.FAILURE_CSV_COLUMNS.join(","));
  assert.equal(lines.length, 4);
  assert.ok(lines[1].startsWith('"Nov 9, 2026, 11:59 AM ET","Nov 9, 2026, 11:59 AM ET",4,\'=cmd@school.edu,Editor,Server,The server answered 500,http_500,500,\'=HYPERLINK(evil),'), lines[1]);
  assert.ok(lines[1].includes("Fall 2027,Retried and saved,No,"), lines[1]);
  assert.ok(lines[2].includes("Someone at example.org,No access,Sign-in and permissions,Signed in without access,no_access"), lines[2]);
  const entry = chain(env).at(-1);
  assert.equal(entry.type, "data.export");
  assert.deepEqual([entry.target.file, entry.details.source, entry.details.rows], ["failure_log_2026-11-09.csv", "failure_log", 3]);
  const asked = await call(exportRoute, "GET", fx.SUPER, { query: "?area=ask" });
  assert.equal(asked.text.trim().split("\r\n").length, 2, "the filter applies");
});

test("the count ignores what is resolved or older than 7 days, and is kept a minute per instance", async () => {
  fresh();
  seed(1);
  seed(2, { resolved: true });
  seed(7 * 24 * 60 + 1);
  assert.deepEqual((await call(count, "GET", CO)).json, { unresolvedWeek: 1 });
  seed(3);
  assert.deepEqual((await call(count, "GET", CO)).json, { unresolvedWeek: 1 }, "within the minute");
  env.clock.advance(61_000);
  assert.deepEqual((await call(count, "GET", CO)).json, { unresolvedWeek: 2 });
  assert.equal(DAY, 86_400_000);
});
