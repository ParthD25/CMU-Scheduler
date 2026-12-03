// node --test src/lib/error-log.test.mjs — round 10 (F3): the error log. What a doc keeps (the route's pattern, a
// scrubbed message, the top frame; never a body, a query, an address or student data), the fingerprint, the route
// wrapper recording every 5xx (the quota's and the busy 503s in memory only), the writes after the answer (a fingerprint
// at most once per 10 minutes, 200 writes per instance per Pacific day (60 for a tab's reports), 5 s each (a late one
// pauses the log, doubling; the quota's refusal stops it for the day), 1,000 docs shared out by kind then error_log/overflow_<kind>) and their reads and writes, POST /api/errors (any role, advisors too;
// 4 KB; 30 an hour; 204) and the browser side (client-errors.ts: the path pattern, once per kind, 10 an hour). Through
// the REAL route wrapper and route handler on the in-memory Firestore; what a route leaves for after its answer runs
// when the test says (env.runAfter).
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const FA = await import("./firebaseAdmin.ts");
const EL = await import("./error-log.ts");
const FL = await import("./failure-log.ts");
const CE = await import("./client-errors.ts");
const { ChainError, CHAIN_KEY_MISSING, CHAIN_WRITE_FAILED } = await import("./audit-chain.ts");
const { failWrites, meter, seqOf } = await import("./chain-test.mjs");
const errorsRoute = await import(new URL("../app/api/errors/route.ts", import.meta.url).href);

const ADV = "ann@school.edu"; // a BIDA advisor (Read only) of the fixture world
const NOON_PT = Date.UTC(2026, 9, 27, 19, 0); // 12:00 in Los Angeles (PDT)
const MIN = 60_000;

function fresh() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  env.clock.set(NOON_PT);
  EL.forgetErrorLog();
  FL.forgetFailureLog({ off: true }); // the owner's failure log has its own tests (failure-log.test.mjs); off here, so the counts are error_log's
  for (const e of [fx.ED, fx.ERIN, ADV]) FA.forgetNoAccess(e);
  return env;
}
const log = (env) => env.db.list("error_log");
/** Run `fn` with console.error quiet (a 500 logs its type and frames, by design). */
async function quiet(fn) {
  const was = console.error;
  console.error = () => undefined;
  try {
    return await fn();
  } finally {
    console.error = was;
  }
}
/** A route whose handler checks the caller (so the role is known) and then fails with `fail()`. */
const failing = (fail) => ({ POST: FA.route(async (req) => (await FA.requireRole(req, "viewer"), fail())), GET: FA.route(async () => fail()) });
const typeError = () => {
  const e = new TypeError(`Cannot read properties of undefined (reading 'x00000003') for ed@school.edu at "Ada Lovelace" 95-703`);
  e.stack = [
    `TypeError: ${e.message}`,
    "    at moveStudent (/var/task/.next/server/chunks/ssr/src_lib_store_ts.js:12:345)",
    "    at async POST (/home/someone/project/src/app/api/terms/[termId]/changes/route.ts:20:5)",
    "    at async /var/task/node_modules/next/dist/compiled/next-server/app-route.runtime.prod.js:6:1",
    "    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)",
  ].join("\n");
  return e;
};
/** A 500 of its own kind (`i`) through the route wrapper's entry point. */
const failAt = (i) => {
  const e = new Error("boom");
  e.stack = `Error: boom\n    at step${i} (/var/task/src/lib/x.ts:1:1)`;
  EL.recordServerError({ status: 500, threw: true, err: e, path: "/api/x", role: "editor" });
};
const NEXT_DAY = Date.UTC(2026, 9, 28, 7, 30); // 00:30 in Los Angeles, the day after NOON_PT
/** POST /api/errors as `email`. */
const report = (env, email, body) => fx.call(errorsRoute, "POST", { email, body, path: "/api/errors" }, env);

// ---------- what is kept ----------
test("routePattern: no query or hash, and every segment that isn't one of the app's own words is [id]", () => {
  assert.equal(EL.routePattern("/api/terms/AbC123xyz/runs/r1/versions/v1?student=x00000001#top"), "/api/terms/[id]/runs/[id]/versions/[id]");
  assert.equal(EL.routePattern("/api/advisor/terms/t1/files/BIDA"), "/api/advisor/terms/[id]/files/[id]");
  assert.equal(EL.routePattern("/advisor/fbida"), "/advisor/[id]", "a lower-case id is still an id");
  assert.equal(EL.routePattern("/api/x"), "/api/[id]");
  assert.equal(EL.routePattern("/api/files/ed@school.edu"), "/api/files/[id]");
  assert.equal(EL.routePattern("/api/settings/secrets/test"), "/api/settings/secrets/test");
  assert.equal(EL.routePattern(""), "/");
  assert.equal(EL.routePattern("/a/b/c/d/e/f/g/h/i/j/k/l"), `/${Array(10).fill("[id]").join("/")}`, "at most 10 segments");
});

test("ROUTE_WORDS holds every page and route folder under src/app (a new folder can't leave its name as [id])", () => {
  const app = fileURLToPath(new URL("../app/", import.meta.url));
  const missing = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (!statSync(p).isDirectory()) continue;
      // [param] folders are ids by definition; (group) folders never show in a path
      if (!/^[[(]/.test(name) && !EL.ROUTE_WORDS.has(name)) missing.push(relative(app, p));
      walk(p);
    }
  };
  walk(app);
  assert.deepEqual(missing, [], `add these folder names to ROUTE_WORDS in error-log.ts: ${missing.join(", ")}`);
  for (const w of EL.ROUTE_WORDS) assert.match(w, /^[a-z][a-z-]*$/, w);
});

test("scrub: no quoted text, no address, no token with a digit, a slash or a query; at most 120 characters", () => {
  assert.equal(EL.scrub("Cannot read properties of undefined (reading 'name')"), "Cannot read properties of undefined (reading …)");
  assert.equal(EL.scrub(`Unexpected token 'x', "Ada Lovelace" is not valid JSON`), "Unexpected token …, … is not valid JSON");
  assert.equal(EL.scrub("ed@school.edu was added, but the activity log couldn't be written"), "… was added, but the activity log couldn't be written", "an apostrophe in a word is not a quote");
  assert.equal(EL.scrub("No document to update: projects/demo/databases/(default)/documents/terms/abc"), "No document to update: …");
  assert.equal(EL.scrub("student x00000003 in 95-703 A at https://example.edu/api?x=1 ref 1a2b"), "student … in … A at … ref …");
  assert.equal(EL.scrub("a\u0000b\u200bc “quoted” ‘also’ `code` d"), "a b c … d", "dropped neighbours read as one …");
  assert.equal(EL.scrub(null), "");
  assert.equal(EL.scrub(42), "");
  const long = EL.scrub("word ".repeat(100));
  assert.equal(long.length, EL.ERROR_MESSAGE_MAX);
  assert.ok(long.endsWith("…"));
  assert.equal(EL.ERROR_MESSAGE_MAX, 120);
});

test("frames: a code location only (no host, query, home folder or message text); V8, Firefox and Safari lines", () => {
  assert.equal(EL.frameOf("    at moveStudent (/var/task/.next/server/chunks/ssr/x.js:12:345)"), "moveStudent (.next/server/chunks/ssr/x.js:12:345)");
  assert.equal(EL.frameOf("    at async POST (/home/someone/project/src/app/api/route.ts:20:5)"), "async POST (src/app/api/route.ts:20:5)");
  assert.equal(EL.frameOf("    at /var/task/node_modules/next/dist/x.js:6:1"), "node_modules/next/dist/x.js:6:1");
  assert.equal(EL.frameOf("    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)"), "process.processTicksAndRejections (node:internal/process/task_queues:105:5)");
  assert.equal(EL.frameOf("    at Array.map (<anonymous>)"), "Array.map (<anonymous>)");
  assert.equal(
    EL.frameOf("    at onClick (https://scheduler.example.edu/_next/static/chunks/app/page-ab12.js?dpl=dpl_Xy9:1:2345)"),
    "onClick (_next/static/chunks/app/page-ab12.js:1:2345)",
  );
  assert.equal(EL.frameOf("handleClick@https://scheduler.example.edu/_next/static/chunks/9.js?v=1:1:22"), "handleClick (_next/static/chunks/9.js:1:22)");
  assert.equal(EL.frameOf("@https://scheduler.example.edu/_next/static/chunks/9.js:1:22"), "_next/static/chunks/9.js:1:22");
  assert.equal(EL.frameOf("global code@https://scheduler.example.edu/advisor/AbC123:3:9"), "global code ((page))", "an inline script: never the page's path");
  assert.equal(EL.frameOf("    at C:\\Users\\someone\\app\\src\\lib\\x.ts:1:2"), "src/lib/x.ts:1:2");
  // message lines are never frames, even when they look like one
  for (const line of ["TypeError: x is undefined", "ed@school.edu is not staff", "at least 3 seats", "jsmith@school.edu:12", "    at the end"]) {
    assert.equal(EL.frameOf(line), null, line);
  }
  assert.deepEqual(EL.topFrames(typeError().stack), [
    "moveStudent (.next/server/chunks/ssr/src_lib_store_ts.js:12:345)",
    "async POST (src/app/api/terms/[termId]/changes/route.ts:20:5)",
    "node_modules/next/dist/compiled/next-server/app-route.runtime.prod.js:6:1",
  ]);
  assert.deepEqual(EL.topFrames(undefined), []);
  assert.equal(EL.cleanName("TypeError"), "TypeError");
  assert.equal(EL.cleanName("<b>x</b>"), "Error");
  assert.equal(EL.cleanName(7), "Error");
});

test("fingerprint: 16 hex over the kind, route pattern, status, name and top frames; a moved line number is the same error", () => {
  const base = { kind: "server", route: "/api/terms/[id]/changes", status: 500, name: "TypeError", frames: ["moveStudent (src/lib/store.ts:12:3)"] };
  const fp = EL.fingerprint(base);
  assert.match(fp, /^[0-9a-f]{16}$/);
  assert.equal(EL.fingerprint({ ...base, frames: ["moveStudent (src/lib/store.ts:14:9)"] }), fp);
  assert.equal(EL.fingerprint({ ...base, frames: ["onClick (_next/static/chunks/page-1a2b.js:1:2)"] }), EL.fingerprint({ ...base, frames: ["onClick (_next/static/chunks/page-9c8d.js:1:7)"] }), "a file renamed by a deploy");
  assert.notEqual(EL.fingerprint({ ...base, frames: ["step1 (src/lib/x.ts:1:1)"] }), EL.fingerprint({ ...base, frames: ["step2 (src/lib/x.ts:1:1)"] }), "the function's own name counts in full");
  assert.equal(EL.fingerprint({ ...base, frames: [...base.frames, "a (b.js:1:1)", "c (d.js:1:1)", "e (f.js:1:1)"] }), EL.fingerprint({ ...base, frames: [...base.frames, "a (b.js:1:1)", "c (d.js:1:1)"] }), "the top 3 only");
  for (const other of [{ kind: "client" }, { route: "/api/terms/[id]/runs" }, { status: 503 }, { name: "RangeError" }, { frames: ["other (src/lib/x.ts:1:1)"] }]) {
    assert.notEqual(EL.fingerprint({ ...base, ...other }), fp, JSON.stringify(other));
  }
});

test("round 10 review: a client error is told apart by its page's pattern and a standard name only; frames and other names a tab sends make no new kind", async () => {
  const base = { kind: "client", route: "/grid", status: null, name: "TypeError", frames: ["eK (_next/static/chunks/0q3ubzlhlijl-.js:1:2)"] };
  const fp = EL.fingerprint(base);
  assert.equal(EL.fingerprint({ ...base, frames: ["tQ (_next/static/chunks/0x7wvqpmrsta-.js:1:9)", "a (b.js:1:1)"] }), fp, "a deploy's new names, or any frames");
  assert.equal(EL.fingerprint({ ...base, frames: [] }), fp);
  for (const other of [{ route: "/run" }, { name: "RangeError" }]) assert.notEqual(EL.fingerprint({ ...base, ...other }), fp, JSON.stringify(other));
  const server = { ...base, kind: "server", status: 500 };
  assert.notEqual(EL.fingerprint({ ...server, frames: ["a (src/lib/x.ts:1:1)"] }), EL.fingerprint({ ...server, frames: ["b (src/lib/x.ts:1:1)"] }), "a server error's frames still count");
  assert.deepEqual(["TypeError", "ChunkLoadError", "E17", "eK", "<b>x</b>", 7].map(EL.clientName), ["TypeError", "ChunkLoadError", "Error", "Error", "Error", "Error"]);
  // one advisor's script sending a new name and frame each time: one doc, all counted on it
  const env = fresh();
  for (let i = 0; i < 5; i++) {
    const stack = `E${i}: x\n    at f${i} (https://scheduler.example.edu/_next/static/chunks/c${i}.js:1:1)`;
    assert.equal((await report(env, ADV, { kind: "client", route: "/advisor/AbC123", name: `E${i}`, message: "x", stack })).status, 204);
  }
  await env.runAfter();
  assert.deepEqual(log(env).map((d) => [d.kind, d.route, d.name, d.count]), [["client", "/advisor/[id]", "Error", 5]]);
});

// ---------- the route wrapper ----------
test("a 500 is written after the answer as one doc: the pattern, the scrubbed message, the top frame, the role; never the body, query, address or ids", async () => {
  const env = fresh();
  const mod = failing(() => {
    throw typeError();
  });
  const secret = { student: "x00000003", name: "Ada Lovelace", email: "ed@school.edu" };
  const m = await meter(env, () => quiet(() => fx.call(mod, "POST", { email: fx.ED, body: secret, path: "/api/terms/AbC123xyz/changes?student=x00000003" }, env)));
  assert.equal(m.result.status, 500);
  assert.match(m.result.json.error, /^Something went wrong \(ref [0-9a-f]{8}\)\.$/);
  assert.deepEqual(log(env), [], "nothing is written before the answer has gone");
  const since = seqOf(env);
  const w = await meter(env, () => env.runAfter());
  assert.equal(w.result, 1, "one write after the answer");
  assert.deepEqual(w.written, [`error_log/${log(env)[0]?.id}`]);
  assert.deepEqual([w.reads, w.writes], [2, 1], "a new kind: the doc and the log's count, then one write");
  assert.equal(seqOf(env), since, "no chain entry");
  const [doc] = log(env);
  const { id, firstAt, lastAt, lastRef, ...rest } = doc;
  assert.deepEqual(rest, {
    kind: "server",
    route: "/api/terms/[id]/changes",
    status: 500,
    name: "TypeError",
    message: "Cannot read properties of undefined (reading …) for … at …",
    frame: "moveStudent (.next/server/chunks/ssr/src_lib_store_ts.js:12:345)",
    count: 1,
    roles: ["editor"],
  });
  assert.equal(id, EL.fingerprint({ kind: "server", route: "/api/terms/[id]/changes", status: 500, name: "TypeError", frames: EL.topFrames(typeError().stack) }));
  assert.equal(firstAt.toMillis(), NOON_PT);
  assert.equal(lastAt.toMillis(), NOON_PT);
  assert.match(lastRef, /^[0-9a-f]{16}$/, "the request id (x-vercel-id on Vercel)");
  const text = JSON.stringify(doc);
  for (const leak of ["x00000003", "Ada", "Lovelace", "ed@school.edu", "AbC123xyz", "95-703", "student=", "/home/someone"]) assert.ok(!text.includes(leak), `${leak} in ${text}`);
});

test("coalescing: a fingerprint is written at most once per 10 minutes; what came in between is carried by its next write", async () => {
  const env = fresh();
  const mod = failing(() => {
    throw typeError();
  });
  const fail = (email = fx.ED) => quiet(() => fx.call(mod, "POST", { email, body: {}, path: "/api/terms/t1/changes" }, env));
  await fail();
  assert.equal(await env.runAfter(), 1);
  const id = log(env)[0].id;
  for (let i = 0; i < 3; i++) {
    env.clock.advance(2 * MIN);
    await fail(fx.ERIN);
    assert.equal(await env.runAfter(), 0, "nothing scheduled within the 10 minutes");
  }
  assert.equal(env.db.read(`error_log/${id}`).count, 1);
  assert.equal(EL.errorLogStats().waiting, 3);
  env.clock.advance(5 * MIN); // 11 minutes after the first write
  const w = await meter(env, async () => {
    await fail();
    return env.runAfter();
  });
  assert.equal(w.result, 1);
  const doc = env.db.read(`error_log/${id}`);
  assert.equal(doc.count, 5, "the 3 in between and this one");
  assert.deepEqual(doc.roles, ["editor", "admin"], "the roles that met it, each once");
  assert.equal(doc.firstAt.toMillis(), NOON_PT, "the first time stays");
  assert.equal(doc.lastAt.toMillis(), NOON_PT + 11 * MIN);
  assert.equal(EL.errorLogStats().waiting, 0);
  assert.equal(EL.errorLogStats().recorded, 5);
  assert.equal(EL.errorLogStats().written, 2);
});

test("a 5xx the handler returns is recorded too (name Response, no message); a 4xx or a 429 never", async () => {
  const env = fresh();
  const mod = { POST: FA.route(async (req) => (await FA.requireRole(req, "viewer"), FA.json({ error: "The settings key is missing." }, 503))) };
  assert.equal((await fx.call(mod, "POST", { email: fx.ED, body: {}, path: "/api/settings/secrets" }, env)).status, 503);
  await env.runAfter();
  const [doc] = log(env);
  assert.deepEqual([doc.kind, doc.route, doc.status, doc.name, doc.message, doc.frame], ["server", "/api/settings/secrets", 503, "Response", "", null]);
  for (const fail of [() => new FA.HttpError(404, "Term not found."), () => new FA.HttpError(409, "This term is final; it can't be changed."), () => new ChainError(429, "Too many changes today.")]) {
    const r = await fx.call(failing(() => { throw fail(); }), "POST", { email: fx.ED, body: {} }, env);
    assert.ok(r.status < 500, String(r.status));
  }
  assert.equal(await env.runAfter(), 0);
  assert.equal(log(env).length, 1);
  assert.equal(EL.errorLogStats().recorded, 1);
});

test("the daily quota's and the busy 503s are counted in memory only; another 503 (no signing key) is written", async () => {
  const env = fresh();
  const quota = () => Object.assign(new Error("8 RESOURCE_EXHAUSTED: Quota exceeded."), { code: 8 });
  const contention = () => Object.assign(new Error("10 ABORTED: Too much contention on these documents."), { code: 10 });
  for (const fail of [quota, () => new ChainError(503, FA.QUOTA_MESSAGE), contention, () => new ChainError(503, CHAIN_WRITE_FAILED)]) {
    const r = await quiet(() => fx.call(failing(() => { throw fail(); }), "POST", { email: fx.ED, body: {} }, env));
    assert.equal(r.status, 503);
  }
  assert.equal(await env.runAfter(), 0, "nothing scheduled");
  assert.deepEqual(log(env), []);
  const stats = EL.errorLogStats();
  assert.deepEqual([stats.quota, stats.busy, stats.recorded], [2, 2, 0]);
  const keyless = await fx.call(failing(() => { throw new ChainError(503, CHAIN_KEY_MISSING); }), "POST", { email: fx.ED, body: {} }, env);
  assert.equal(keyless.status, 503);
  assert.equal(await env.runAfter(), 1);
  assert.deepEqual(log(env).map((d) => [d.status, d.name, d.roles]), [[503, "ChainError", ["editor"]]]);
});

test("round 10 review: the HttpError 503 a route makes of the quota's or the activity log's failure after its own work is done is counted in memory only too", async () => {
  const env = fresh();
  for (const fail of [
    // a route's words once its work is done: "…, but <QUOTA_MESSAGE | CHAIN_WRITE_FAILED>", with more after them
    () => new FA.HttpError(503, `new.person@example.edu was added, but ${FA.QUOTA_MESSAGE}`),
    () => new FA.HttpError(503, `The BIDA file was filed, but ${FA.QUOTA_MESSAGE} (no sign-in for advisor.one@example.edu)`),
    () => new FA.HttpError(503, `The request was filed, but ${CHAIN_WRITE_FAILED}`),
    () => new FA.HttpError(503, `advisor.two@example.edu was added, but ${CHAIN_WRITE_FAILED}`),
  ]) {
    const r = await quiet(() => fx.call(failing(() => { throw fail(); }), "POST", { email: fx.ED, body: {} }, env));
    assert.equal(r.status, 503);
  }
  assert.equal(await env.runAfter(), 0, "nothing scheduled");
  assert.deepEqual(log(env), []);
  const stats = EL.errorLogStats();
  assert.deepEqual([stats.quota, stats.busy, stats.recorded], [2, 2, 0]);
  // the same words in another status, or another failure wrapped the same way, are still written
  for (const fail of [() => new FA.HttpError(500, `x, but ${FA.QUOTA_MESSAGE}`), () => new FA.HttpError(503, `The file was filed, but ${CHAIN_KEY_MISSING}`)]) {
    await quiet(() => fx.call(failing(() => { throw fail(); }), "POST", { email: fx.ED, body: {} }, env));
  }
  assert.equal(await env.runAfter(), 1);
  assert.deepEqual(log(env).map((d) => [d.status, d.name]).sort(), [[500, "HttpError"], [503, "HttpError"]]);
});

test("the roles: a failure before the sign-in check is 'unknown'; the platform operator is 'operator', never its address", async () => {
  const env = fresh();
  await quiet(() => fx.call(failing(() => { throw new RangeError("bad"); }), "GET", { email: fx.ED }, env));
  await env.runAfter();
  assert.deepEqual(log(env)[0].roles, ["unknown"]);
  assert.equal(EL.reportRole({ role: "superadmin", operator: true }), "operator");
  assert.equal(EL.reportRole({ role: "advisor" }), "advisor");
  assert.equal(EL.reportRole({ role: null }), "none");
  // verifyUser stamps the request's role (never the address) where route() reads it
  const src = readFileSync(new URL("./firebaseAdmin.ts", import.meta.url), "utf8");
  assert.match(src, /if \(context\) context\.role = operator \? "operator" : \(role \?\? "none"\);/);
});

test("200 writes per instance per Pacific day; past that the counts wait in memory, and the next day writes them", async () => {
  const env = fresh();
  const errAt = (i) => {
    const e = new Error("boom");
    e.stack = `Error: boom\n    at step${i} (/var/task/src/lib/x.ts:1:1)`;
    return e;
  };
  for (let i = 0; i < 205; i++) {
    EL.recordServerError({ status: 500, threw: true, err: errAt(i), path: "/api/terms/t1/runs", requestId: "r", role: "editor" });
    await env.runAfter();
  }
  assert.equal(log(env).length, 200);
  let stats = EL.errorLogStats();
  assert.deepEqual([stats.writesToday, stats.waiting, stats.recorded], [200, 5, 205]);
  // 11:30 pm Pacific: still the same day
  env.clock.set(Date.UTC(2026, 9, 28, 6, 30));
  EL.recordServerError({ status: 500, threw: true, err: errAt(999), path: "/api/x", role: "editor" });
  assert.equal(await env.runAfter(), 0);
  // past midnight Pacific: a new day's 200; the next error writes what waited too (at most 20 an answer)
  env.clock.set(Date.UTC(2026, 9, 28, 7, 30));
  EL.recordServerError({ status: 500, threw: true, err: errAt(1000), path: "/api/x", role: "editor" });
  const w = await meter(env, () => env.runAfter());
  assert.equal(log(env).length, 207);
  assert.equal(w.writes, 7);
  stats = EL.errorLogStats();
  assert.deepEqual([stats.writesToday, stats.waiting], [7, 0]);
  assert.equal(EL.ERROR_WRITES_PER_DAY, 200);
  assert.equal(EL.ERROR_WRITES_PER_ANSWER, 20);
});

test("round 10 review: two answers' writes that overlap never write the same kind twice (one write each, the day's count as many)", async () => {
  const env = fresh();
  const hooks = globalThis.__schedulerTestHooks;
  const held = hooks.after;
  const tasks = [];
  hooks.after = (task) => void tasks.push(task);
  try {
    const m = await meter(env, async () => {
      for (const i of [1, 2, 3]) failAt(i);
      assert.equal(tasks.length, 1, "one write scheduled for the three");
      const first = tasks[0](); // waits on Firestore for kind 1
      failAt(4); // another answer's error meanwhile: its own write, which takes 2, 3 and 4
      assert.equal(tasks.length, 2);
      await Promise.all([first, tasks[1]()]);
    });
    assert.equal(m.writes, 4, "one write per kind");
    assert.equal(new Set(m.written).size, 4);
    assert.equal(m.reads, 8, "each new kind: its doc and the log's count");
  } finally {
    hooks.after = held;
  }
  assert.deepEqual(log(env).map((d) => d.count), [1, 1, 1, 1]);
  assert.deepEqual([EL.errorLogStats().writesToday, EL.errorLogStats().written], [4, 4]);
});

test("at most 1,000 docs, 700 of them server ones: a new server kind past that is counted on error_log/overflow_server; a kind already in the log keeps its own doc", async () => {
  const env = fresh();
  const errAt = (i) => {
    const e = new Error("boom");
    e.stack = `Error: boom\n    at step${i} (/var/task/src/lib/x.ts:1:1)`;
    return e;
  };
  EL.recordServerError({ status: 500, threw: true, err: errAt(1), path: "/api/x", role: "editor" });
  await env.runAfter();
  const first = log(env)[0].id;
  for (let i = 0; i < 699; i++) env.seed(`error_log/seed${String(i).padStart(4, "0")}`, { kind: "server", count: 1 });
  assert.equal(log(env).length, 700);
  EL.recordServerError({ status: 500, threw: true, err: errAt(2), path: "/api/x", role: "viewer" });
  const w = await meter(env, () => env.runAfter());
  assert.deepEqual(w.written, ["error_log/overflow_server"]);
  assert.deepEqual([w.reads, w.writes], [3, 1], "the doc, the server kinds' count (700: 1 read), the overflow doc; one write");
  const over = env.db.read("error_log/overflow_server");
  assert.deepEqual([over.kind, over.name, over.count, over.roles, over.route, over.status, over.frame], ["server", "overflow", 1, ["viewer"], "", null, null]);
  assert.match(over.message, /More kinds of error than the log keeps/);
  // the same new kind again (after its 10 minutes): straight to overflow, 1 read; the kind already in the log: its own doc
  env.clock.advance(11 * MIN);
  EL.recordServerError({ status: 500, threw: true, err: errAt(2), path: "/api/x", role: "viewer" });
  EL.recordServerError({ status: 500, threw: true, err: errAt(1), path: "/api/x", role: "editor" });
  const again = await meter(env, () => env.runAfter());
  assert.deepEqual(again.written.sort(), ["error_log/overflow_server", `error_log/${first}`].sort());
  assert.deepEqual([again.reads, again.writes], [2, 2]);
  assert.equal(env.db.read("error_log/overflow_server").count, 2);
  assert.equal(env.db.read(`error_log/${first}`).count, 2);
  assert.equal(log(env).length, 701, "700 kinds and the overflow doc");
  assert.equal(EL.ERROR_LOG_MAX_DOCS, 1_000);
  assert.deepEqual(EL.ERROR_LOG_KIND_MAX, { server: 700, client: 200, engine: 100 });
  assert.equal(Object.values(EL.ERROR_LOG_KIND_MAX).reduce((a, b) => a + b), EL.ERROR_LOG_MAX_DOCS);
});

test("round 10 review: a tab's reports have their own shares of the log; full client and engine shares never send a new server error to overflow", async () => {
  const env = fresh();
  for (let i = 0; i < 200; i++) env.seed(`error_log/client${String(i).padStart(3, "0")}`, { kind: "client", count: 1 });
  for (let i = 0; i < 100; i++) env.seed(`error_log/engine${String(i).padStart(3, "0")}`, { kind: "engine", count: 1 });
  assert.equal((await report(env, ADV, { kind: "client", route: "/advisor/AbC123", name: "TypeError", message: "x" })).status, 204);
  assert.equal((await report(env, ADV, { kind: "engine", route: "/run", op: "export", status: 502, code: null })).status, 204);
  failAt(1);
  const w = await meter(env, () => env.runAfter());
  const server = log(env).find((d) => d.kind === "server" && d.name !== "overflow");
  assert.deepEqual(w.written.sort(), ["error_log/overflow_client", "error_log/overflow_engine", `error_log/${server.id}`].sort());
  assert.deepEqual([w.reads, w.writes], [8, 3], "a full share: the doc, its kind's count, its overflow doc (3); the server kind: the doc and its count (2)");
  assert.deepEqual([server.route, server.status, server.frame], ["/api/[id]", 500, "step1 (src/lib/x.ts:1:1)"], "the server error keeps its detail");
  assert.deepEqual(["client", "engine"].map((k) => [env.db.read(`error_log/overflow_${k}`).kind, env.db.read(`error_log/overflow_${k}`).count]), [["client", 1], ["engine", 1]]);
  assert.equal(EL.errorLogOverflowId("client"), "overflow_client");
});

test("a failed write keeps its count for the next one, and is logged by type only; the answer was never affected", async () => {
  const env = fresh();
  // not the quota's (that one stops the day's writes: below)
  const restore = failWrites(env, (p) => p.startsWith("error_log/"), Object.assign(new Error("13 INTERNAL: Received RST_STREAM."), { code: 13 }));
  const r = await quiet(async () => {
    const out = await fx.call(failing(() => { throw typeError(); }), "POST", { email: fx.ED, body: {} }, env);
    await env.runAfter();
    return out;
  });
  restore();
  assert.equal(r.status, 500);
  assert.deepEqual(log(env), []);
  assert.deepEqual([EL.errorLogStats().failed, EL.errorLogStats().waiting], [1, 1]);
  env.clock.advance(10 * MIN);
  await quiet(() => fx.call(failing(() => { throw typeError(); }), "POST", { email: fx.ED, body: {} }, env));
  await env.runAfter();
  assert.equal(log(env)[0].count, 2);
});

test("round 10 review: a write that fails on the daily quota stops this instance's writes until the Pacific day rolls over; what waited is written then", async () => {
  const env = fresh();
  const restore = failWrites(env, (p) => p.startsWith("error_log/")); // RESOURCE_EXHAUSTED, code 8
  const m = await quiet(() =>
    meter(env, async () => {
      failAt(1);
      failAt(2);
      return env.runAfter();
    }),
  );
  assert.equal(m.written.length, 1, "the first write fails on the quota; the second isn't tried");
  let stats = EL.errorLogStats();
  assert.deepEqual([stats.failed, stats.writesToday, stats.waiting], [1, EL.ERROR_WRITES_PER_DAY, 2]);
  env.clock.advance(11 * MIN);
  failAt(1);
  failAt(3);
  assert.equal(await env.runAfter(), 0, "nothing scheduled for the rest of the day");
  restore();
  env.clock.set(NEXT_DAY);
  failAt(4);
  assert.equal(await env.runAfter(), 1);
  assert.deepEqual(log(env).map((d) => d.count).sort(), [1, 1, 1, 2]);
  stats = EL.errorLogStats();
  assert.deepEqual([stats.writesToday, stats.waiting], [4, 0]);
});

/** Hold every error_log commit (a plain create or update) as the SDK holds one it keeps retrying on the quota, until
 *  the test lands them (`land()`); `restore()` puts the plain writes back. */
function holdCommits(env) {
  const proto = Object.getPrototypeOf(env.db.collection("error_log").doc("x"));
  const original = { create: proto.create, update: proto.update };
  const held = [];
  for (const op of ["create", "update"]) {
    proto[op] = function (data) {
      if (!this.path.startsWith("error_log/")) return original[op].call(this, data);
      return new Promise((resolve, reject) => held.push(() => original[op].call(this, data).then(resolve, reject)));
    };
  }
  return { held, land: () => held.splice(0).forEach((go) => go()), restore: () => Object.assign(proto, original) };
}

test("round 10 review: a write still running after 5 s lets the after() end and pauses the log (10 minutes, doubling), never the rest of the day; a commit landing late is counted once and clears the pause", async (t) => {
  const env = fresh();
  const commits = holdCommits(env);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lateFlush = async () => {
    const flush = env.runAfter();
    t.mock.timers.tick(EL.ERROR_WRITE_DEADLINE_MS);
    return Promise.race([flush.then(() => "ended"), new Promise((r) => setImmediate(() => r("still held")))]);
  };
  try {
    failAt(1);
    failAt(2);
    assert.equal(await lateFlush(), "ended", "the after() ends at the deadline, never the SDK's 10 minutes");
    assert.equal(commits.held.length, 1, "the second kind isn't tried");
    assert.equal(EL.errorLogStats().writesToday, 1, "a pause, not the day's writes used up");
    // within the 10 minutes: counted, nothing scheduled
    env.clock.advance(9 * MIN);
    failAt(3);
    assert.equal(await env.runAfter(), 0, "paused");
    // past it: the next error writes (still held: late again, so the next pause is 20 minutes)
    env.clock.advance(2 * MIN);
    failAt(4);
    assert.equal(await lateFlush(), "ended");
    assert.equal(commits.held.length, 2);
    env.clock.advance(15 * MIN);
    failAt(5);
    assert.equal(await env.runAfter(), 0, "the second pause is 20 minutes");
    // the SDK lands both held commits: each counted once (their counts aren't put back), and the pause is over
    commits.land();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual([EL.errorLogStats().written, EL.errorLogStats().failed], [2, 0]);
    commits.restore();
    failAt(6);
    assert.equal(await env.runAfter(), 1, "a landed write clears the pause");
    assert.deepEqual(log(env).map((d) => d.count).sort(), [1, 1, 1, 1, 1, 1], "kinds 1-6, each once");
    assert.deepEqual([EL.ERROR_WRITE_DEADLINE_MS, EL.ERROR_WRITE_PAUSE_MS, EL.ERROR_WRITE_PAUSE_MAX_MS], [5_000, 10 * MIN, 240 * MIN]);
  } finally {
    commits.restore();
  }
});

test("round 10 review: a tab's reports take at most 60 of an instance's 200 writes a day, so a server error still writes after a reporter has used them", async () => {
  const env = fresh();
  const words = ["run", "grid", "history", "exports", "upload", "rooms", "results", "settings", "access", "files"];
  // 70 reports with different pages (each its own kind), from enough people that the hourly limit never refuses them
  let sent = 0;
  for (const a of words) for (const b of words) {
    if (sent === 70) break;
    const user = { email: `reporter${sent}@example.edu`, role: "advisor" };
    const req = new Request("http://127.0.0.1/api/errors", { method: "POST", body: JSON.stringify({ kind: "client", route: `/${a}/${b}`, name: "TypeError", message: "x" }) });
    await EL.acceptErrorReport(req, user);
    await env.runAfter();
    sent += 1;
  }
  const clientDocs = () => log(env).filter((d) => d.kind === "client").length;
  assert.equal(clientDocs(), EL.ERROR_REPORT_WRITES_PER_DAY, "the reports' share");
  assert.equal(EL.errorLogStats().writesToday, 60);
  failAt(1);
  await env.runAfter();
  assert.equal(log(env).filter((d) => d.kind === "server").length, 1, "a server error still writes");
  // the next Pacific day: the share is back
  env.clock.set(NEXT_DAY);
  failAt(2);
  await env.runAfter();
  assert.equal(clientDocs(), 70, "what waited is written on the new day (at most 20 an answer)");
  assert.deepEqual([EL.ERROR_REPORT_WRITES_PER_DAY, EL.ERROR_WRITES_PER_DAY], [60, 200]);
});

test("without a Next request (and no test hook), next/server after() refuses, and the write runs at once, detached", async () => {
  const env = fresh();
  const hooks = globalThis.__schedulerTestHooks;
  const held = hooks.after;
  delete hooks.after;
  try {
    EL.recordServerError({ status: 500, threw: true, err: new Error("x"), path: "/api/x", role: "editor" });
    for (let i = 0; i < 20 && !log(env).length; i++) await new Promise((r) => setTimeout(r, 5));
  } finally {
    hooks.after = held;
  }
  assert.equal(log(env).length, 1);
});

// ---------- POST /api/errors ----------

test("POST /api/errors: staff and advisors, 204; a client error keeps the page's pattern, the scrubbed message and the top frame", async () => {
  const env = fresh();
  const stack = "TypeError: x\n    at render (https://scheduler.example.edu/_next/static/chunks/app/advisor/page-1a.js?dpl=abc:1:99)\n    at r (https://scheduler.example.edu/_next/static/chunks/2.js:1:1)";
  const m = await meter(env, () => report(env, ADV, { kind: "client", route: "/advisor/AbC123?student=x00000003", name: "TypeError", message: "x00000003 'Ada Lovelace' has no seat", stack }));
  assert.equal(m.result.status, 204);
  assert.equal(m.result.text, "");
  assert.deepEqual(m.written, [], "nothing written before the answer");
  await env.runAfter();
  const [doc] = log(env);
  assert.deepEqual(
    { kind: doc.kind, route: doc.route, status: doc.status, name: doc.name, message: doc.message, frame: doc.frame, roles: doc.roles, lastRef: doc.lastRef, count: doc.count },
    { kind: "client", route: "/advisor/[id]", status: null, name: "TypeError", message: "… has no seat", frame: "render (_next/static/chunks/app/advisor/page-1a.js:1:99)", roles: ["advisor"], lastRef: null, count: 1 },
  );
  assert.equal(log(env).length, 1);
  // an engine call the tab saw fail
  assert.equal((await report(env, fx.ED, { kind: "engine", route: "/upload", op: "schedule", status: 504, code: null })).status, 204);
  assert.equal((await report(env, fx.ED, { kind: "engine", route: "/run", op: "export", status: 0, code: "timeout" })).status, 204);
  env.clock.advance(MIN);
  await env.runAfter();
  const engine = log(env).filter((d) => d.kind === "engine").map((d) => [d.route, d.name, d.status, d.message, d.frame, d.roles]);
  assert.deepEqual(engine.sort(), [
    ["/run", "export", 0, EL.engineWords(0), null, ["editor"]],
    ["/upload", "schedule", 504, EL.engineWords(504), null, ["editor"]],
  ].sort());
  assert.match(EL.engineWords(502), /didn't start/);
});

test("round 9 (review of round 8): a lone half in a stack frame goes from the frame, and a write that fails leaves its kind unwritten: the next report of it is written at once", async () => {
  const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  // a frame is kept as a code location; round 8 kept a lone half in it, which Firestore refused (the write failed)
  assert.equal(EL.frameOf("at f (https://h.example/_next/static/chunks/a\ud800.js:1:2)"), "f (_next/static/chunks/a.js:1:2)");
  assert.equal(EL.frameOf("f@https://h.example/_next/static/chunks/b\udc00.js:3:4"), "f (_next/static/chunks/b.js:3:4)");
  assert.equal(EL.frameOf("at f (https://h.example/_next/static/chunks/c\u{1F393}.js:1:2)"), "f (_next/static/chunks/c\u{1F393}.js:1:2)", "a whole emoji stays");
  assert.ok(!LONE.test(EL.frameOf(`at f (/src/${"d".repeat(160)}\u{1F393}.ts:1:2)`)), "cut before a character");
  const env = fresh();
  const send = (route, stack) => report(env, fx.ERIN, { kind: "client", route, name: "TypeError", message: "broke", ...(stack ? { stack } : {}) });
  assert.equal((await send("/run", "TypeError: x\n    at f (https://h.example/_next/static/chunks/a\ud800.js:1:2)")).status, 204);
  await env.runAfter();
  assert.deepEqual(log(env).map((d) => [d.route, d.frame, d.count]), [["/run", "f (_next/static/chunks/a.js:1:2)", 1]]);
  // a write that fails (here the store refuses it): its count waits, and the kind is not marked written, so the next
  // report of it, a minute later, is written with both (round 8 waited 10 minutes and wrote nothing in between)
  const env2 = fresh();
  const restore = failWrites(env2, (p) => p.startsWith("error_log/"), Object.assign(new Error("3 INVALID_ARGUMENT: invalid UTF-8"), { code: 3 }));
  assert.equal((await report(env2, fx.ERIN, { kind: "client", route: "/exports", name: "TypeError", message: "first" })).status, 204);
  await quiet(() => env2.runAfter());
  restore();
  assert.deepEqual([log(env2).length, EL.errorLogStats().failed, EL.errorLogStats().waiting], [0, 1, 1]);
  env2.clock.advance(MIN);
  assert.equal((await report(env2, fx.ERIN, { kind: "client", route: "/exports", name: "TypeError", message: "second" })).status, 204);
  await env2.runAfter();
  assert.deepEqual(log(env2).map((d) => [d.route, d.message, d.count]), [["/exports", "second", 2]]);
});

test("POST /api/errors refuses: no role (403), over 4 KB (413), not a report (400), past 30 an hour per person (429)", async () => {
  const env = fresh();
  const outsider = await report(env, "nobody@example.edu", { kind: "client", route: "/", name: "Error", message: "x" });
  assert.equal(outsider.status, 403);
  assert.equal(outsider.json.code, "no_access");
  const big = await report(env, fx.ED, { kind: "client", route: "/", name: "Error", message: "x", stack: "y".repeat(4_200) });
  assert.equal(big.status, 413);
  assert.equal(big.json.error, EL.ERROR_REPORT_TOO_BIG);
  for (const body of [
    {},
    { kind: "server", route: "/", name: "Error", message: "x" },
    { kind: "client", name: "Error", message: "x" },
    { kind: "client", route: "/", name: 3, message: "x" },
    { kind: "engine", route: "/", op: "schedule", status: 503 },
    { kind: "engine", route: "/", op: "Schedule!", status: 504 },
    { kind: "engine", route: "/", op: "schedule", status: 504, code: "Not A Code" },
  ]) {
    const r = await report(env, fx.ED, body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.json.error, EL.ERROR_REPORT_INVALID);
  }
  await env.runAfter();
  assert.deepEqual(log(env), [], "a refused report writes nothing");
  // the hourly limit, from a clean count (a refused body counts as a hit too: it was sent)
  EL.forgetErrorLog();
  const ok = { kind: "client", route: "/", name: "Error", message: "x" };
  for (let i = 0; i < 30; i++) assert.equal((await report(env, fx.ED, ok)).status, 204, `report ${i + 1}`);
  const limited = await report(env, fx.ED, ok);
  assert.equal(limited.status, 429);
  assert.equal(limited.json.error, EL.ERROR_REPORTS_LIMITED);
  assert.equal((await report(env, fx.ERIN, ok)).status, 204, "per person");
  env.clock.advance(61 * MIN);
  assert.equal((await report(env, fx.ED, ok)).status, 204, "an hour later");
  assert.equal(EL.errorLogStats().refused, 1);
  assert.equal(EL.ERROR_REPORTS_PER_HOUR, 30);
  assert.equal(EL.ERROR_REPORT_MAX_BYTES, 4_096);
});

test("parseErrorReport keeps only the known fields, bounded", () => {
  assert.deepEqual(EL.parseErrorReport({ kind: "client", route: "/", name: "E", message: "m", stack: "s", extra: "dropped" }), { kind: "client", route: "/", name: "E", message: "m", stack: "s" });
  assert.deepEqual(EL.parseErrorReport({ kind: "engine", route: "/run", op: "report", status: 502 }), { kind: "engine", route: "/run", op: "report", status: 502, code: null });
  assert.equal(EL.parseErrorReport({ kind: "client", route: "x".repeat(501), name: "E", message: "m" }), null);
  assert.equal(EL.parseErrorReport({ kind: "client", route: "/", name: "E", message: "m".repeat(2_001) }), null);
  assert.deepEqual([...EL.ENGINE_REPORT_STATUSES], [0, 500, 502, 504]);
});

test("round 10 review: the engine's own 500 (api/engine.py prints it only to the platform's log) is taken from the tab and written, in its own words", async () => {
  const env = fresh();
  const body = { kind: "engine", route: "/run", op: "export", status: 500, code: null };
  assert.deepEqual(EL.parseErrorReport(body), body);
  assert.equal((await report(env, fx.ED, body)).status, 204);
  assert.equal(await env.runAfter(), 1);
  const [doc] = log(env);
  assert.deepEqual([doc.kind, doc.route, doc.name, doc.status, doc.message, doc.frame], ["engine", "/run", "export", 500, EL.engineWords(500), null]);
  assert.match(EL.engineWords(500), /engine failed/);
  assert.notEqual(EL.engineWords(500), EL.engineWords(0), "never the time limit's words");
});

// ---------- the browser side (client-errors.ts) ----------
test("build failure reports leave redacted durable records only for the reporter's editable term", async () => {
  const env = fresh();
  const body = { kind: "engine", route: "/run", op: "schedule", status: 502, code: null, termId: "t1" };
  assert.equal((await report(env, ADV, body)).status, 204);
  assert.equal((await report(env, fx.ED, { ...body, termId: "tother" })).status, 204);
  await env.runAfter();
  const records = () => env.db.list("workspaces/ws1/scheduling_review_issues");
  assert.equal(records().length, 0);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await report(env, fx.ED, body)).status, 204);
    await env.runAfter();
  }
  assert.deepEqual(records().map(({ termId, course, failure, occurrences }) => [termId, course, failure, occurrences]),
    [["t1", null, "engine_build_report", 1]]);
  assert.ok(!JSON.stringify(records()).includes(fx.ED));
  assert.deepEqual(env.db.list("workspaces/ws2/scheduling_review_issues"), []);
});

test("failed uploads and Drive imports leave only redacted term-scoped owner records", async () => {
  const env = fresh();
  const upload = { kind: "upload", route: "/upload", code: "workbook_unreadable", termId: "t1" };
  const drive = { kind: "drive", route: "/upload", code: "download_failed", termId: "t1" };
  assert.equal((await report(env, fx.ED, upload)).status, 204);
  assert.equal((await report(env, fx.ED, drive)).status, 204);
  assert.equal((await report(env, fx.ED, { ...drive, termId: "tother" })).status, 204);
  await env.runAfter();
  const records = env.db.list("workspaces/ws1/scheduling_review_issues");
  assert.deepEqual(records.map(({ failure }) => failure).sort(), ["drive_download", "upload_workbook"]);
  assert.ok(!JSON.stringify(records).includes(fx.ED));
  assert.deepEqual(env.db.list("workspaces/ws2/scheduling_review_issues"), []);
});

test("client-errors: the path as a pattern; each kind once per tab; at most 10 an hour; a failed send is dropped", async () => {
  assert.equal(CE.pathPattern("/advisor/AbC123?student=x00000003#top"), "/advisor/[id]");
  assert.equal(CE.pathPattern("/results"), "/results");
  assert.equal(CE.pathPattern("/"), "/");
  let t = 0;
  const sent = [];
  const send = CE.createReporter((b) => {
    sent.push(b);
    if (sent.length === 2) throw new Error("offline");
    return sent.length === 3 ? Promise.reject(new Error("refused")) : undefined;
  }, () => t);
  const err = (i) => ({ kind: "client", route: "/results", name: "TypeError", message: `m${i}` });
  assert.equal(send(err(0)), true);
  assert.equal(send(err(0)), false, "the same error again: once per tab");
  assert.equal(send({ kind: "engine", route: "/upload", op: "schedule", status: 504, code: null }), true);
  assert.equal(send({ kind: "engine", route: "/upload", op: "schedule", status: 504, code: null }), false);
  for (let i = 1; i <= 8; i++) assert.equal(send(err(i)), true, `report ${i + 2}`);
  assert.equal(send(err(9)), false, "the 11th in the hour");
  t += 3_600_001;
  assert.equal(send(err(9)), true, "an hour later");
  assert.equal(sent.length, 11);
  await new Promise((r) => setTimeout(r, 0)); // the refused send's rejection is caught, never unhandled
  assert.equal(CE.CLIENT_ERRORS_PER_HOUR, 10);
});

test("build failure reporting deduplicates each term and day independently", () => {
  let now = Date.UTC(2026, 10, 23, 23, 58);
  const send = CE.createReporter(() => undefined, () => now);
  const report = { kind: "engine", op: "schedule", status: 504, code: null, route: "/run" };
  assert.equal(send({ ...report, termId: "t1" }), true);
  assert.equal(send({ ...report, termId: "t1", route: "/upload" }), false);
  assert.equal(send({ ...report, termId: "t2" }), true);
  now += 180_000;
  assert.equal(send({ ...report, termId: "t1" }), true);
});

test("client-errors: what is sent for window error / unhandledrejection, and what isn't (server answers, a Stop, Script error.)", () => {
  const e = new RangeError("Invalid array length");
  const r = CE.clientReport(e, "", "/grid");
  assert.deepEqual({ ...r, stack: undefined }, { kind: "client", route: "/grid", name: "RangeError", message: "Invalid array length", stack: undefined });
  assert.match(r.stack, /RangeError: Invalid array length/);
  assert.deepEqual(CE.clientReport("plain text", "", "/"), { kind: "client", route: "/", name: "Error", message: "plain text" });
  assert.deepEqual(CE.clientReport(undefined, "Uncaught ReferenceError: q is not defined", "/"), { kind: "client", route: "/", name: "Error", message: "Uncaught ReferenceError: q is not defined" });
  const apiError = Object.assign(new Error("Only an admin can do this."), { status: 403, code: null });
  for (const reason of [apiError, Object.assign(new Error("Stopped."), { status: 0, code: "aborted" }), new DOMException("The operation was aborted.", "AbortError"), undefined]) {
    assert.equal(CE.clientReport(reason, "", "/"), null, String(reason?.message));
  }
  assert.equal(CE.clientReport(undefined, "Script error.", "/"), null);
  assert.equal(CE.clientReport(new Error("ResizeObserver loop completed with undelivered notifications."), "", "/"), null);
  assert.ok(CE.clientReport(new Error("x".repeat(900)), "", "/").message.length <= CE.CLIENT_MESSAGE_MAX);
  // outside a browser: nothing installed, nothing sent
  assert.equal(typeof CE.installClientErrors(() => assert.fail("no window"))(), "undefined");
  CE.reportEngineFailure("schedule", { status: 504, code: null });
});

// ---------- the wiring ----------
test("the wiring (source shape): route() records every 5xx; after() from next/server; the providers mount the listener; one writer", () => {
  const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const fa = src("./firebaseAdmin.ts");
  const route = /export function route<P[\s\S]*?\n\}/.exec(fa)?.[0] ?? "";
  assert.match(route, /if \(res\.status >= 500\) recordServerError\(\{ status: res\.status, threw, err: thrown, path, requestId: context\.requestId, role: context\.role \?\? null \}\);/);
  assert.match(src("./after-answer.ts"), /^import \{ after \} from "next\/server";$/m);
  assert.match(src("./error-log.ts"), /^import \{ afterAnswer \} from "\.\/after-answer";$/m);
  for (const p of ["../components/AppProvider.tsx", "../app/advisor/AdvisorProvider.tsx"]) {
    assert.match(src(p), /useEffect\(\(\) => \((ready|signedIn) \? installClientErrors\(api\.sendErrorReport\) : undefined\), \[(ready|signedIn)\]\);/, p);
  }
  // only error-log.ts names the collection in code; only after-answer.ts imports after() from next/server (round 11)
  const root = fileURLToPath(new URL("../", import.meta.url));
  const writers = [];
  const afterImporters = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(name)) {
        const text = readFileSync(p, "utf8");
        const rel = relative(root, p).split("\\").join("/");
        if (/["'`]error_log["'`/]/.test(text)) writers.push(rel);
        if (/^import \{[^}]*\bafter\b[^}]*\} from "next\/server";$/m.test(text)) afterImporters.push(rel);
      }
    }
  };
  walk(root);
  assert.deepEqual(writers, ["lib/error-log.ts"]);
  assert.deepEqual(afterImporters, ["lib/after-answer.ts"]);
  const routeFile = src("../app/api/errors/route.ts");
  assert.deepEqual([...routeFile.matchAll(/^export (?:const|async function|function) (\w+)/gm)].map((x) => x[1]), ["runtime", "dynamic", "POST"]);
});
