// node --test src/lib/purge.test.mjs — round 6 §4.1: the in-app permanent delete of a soft-deleted term (History ›
// Deleted terms › [Delete permanently]), through the REAL route on the in-memory Firestore. The pure planner; every
// refusal writes nothing; chunks of at most 400 deletes, one transaction and one chain entry each, the counts adding
// up across calls; resumable after a failed chunk; the purges/{t} record and term.purged in the final transaction;
// archived files, the email log and the chain untouched; the Spark daily share; a guard that every term subcollection
// is covered. Writes per call are measured.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { Timestamp } from "firebase-admin/firestore";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess, QUOTA_MESSAGE } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { forgetPending, REAUTH_REQUIRED } = await import("./owner.ts");
const { HEAD_DOC, pacificDay } = await import("./audit-chain.ts");
const P = await import("./purge.ts");
const { assertChainOk, assertUnchanged, chain, entriesAfter, failWrites, meter, seqOf, snapshot } = await import("./chain-test.mjs");

const purge = await import(new URL("../app/api/terms/[termId]/purge/route.ts", import.meta.url).href);
const OWNER = fx.SUPER;
const SA = "sa@example.edu";
const T9 = { termId: "t9" }; // "Fall 2028", soft-deleted by erin in the fixture
const NAME = "Fall 2028";

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${SA}`, { role: "superadmin", name: null, addedBy: OWNER, addedAt: fx.past(10), updatedBy: OWNER, updatedAt: fx.past(10) });
  for (const e of [OWNER, SA, fx.ERIN, fx.ED]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  forgetPending();
  return env;
}
const call = (body = { confirmName: NAME }, email = OWNER, params = T9) => fx.call(purge, "POST", { email, params, body }, env);
const under = (prefix) => [...env.db.docs.keys()].filter((p) => p === prefix || p.startsWith(`${prefix}/`));

/** A deleted term with `runs` runs × `versions` versions, `audit` audit rows and a few of everything else, plus the
 *  things a purge must leave alone (an archived file of the term, a legacy email_log row). Returns the number of docs under
 *  the term (the term doc and term_live/{t} included). */
function seedTerm(termId, { runs = 2, versions = 3, audit = 5 } = {}) {
  let n = 0;
  const put = (path, data) => {
    env.seed(path, data);
    n++;
  };
  put(`terms/${termId}/datasets/ds1`, { blob: Buffer.from("x"), uploadedBy: fx.ERIN, uploadedAt: fx.past(9) });
  put(`terms/${termId}/datasets/ds2`, { blob: Buffer.from("y"), uploadedBy: fx.ERIN, uploadedAt: fx.past(8) });
  for (let r = 1; r <= runs; r++) {
    put(`terms/${termId}/runs/r${r}`, { number: r, status: "draft", createdAt: fx.past(7) });
    for (let v = 1; v <= versions; v++) put(`terms/${termId}/runs/r${r}/versions/v${String(v).padStart(4, "0")}`, { number: v, kind: "engine", createdAt: fx.past(7) });
  }
  for (let a = 1; a <= audit; a++) put(`terms/${termId}/audit/a${String(a).padStart(5, "0")}`, { action: "edit", ts: fx.past(6) });
  put(`terms/${termId}/audit_client/c1`, { action: "export", ts: fx.past(6) });
  put(`terms/${termId}/audit_advisor/d1`, { action: "advisor_view", ts: fx.past(6) });
  put(`terms/${termId}/change_requests/q1`, { status: "pending", createdAt: fx.past(6) });
  put(`terms/${termId}/choices/items`, { items: [] });
  put(`terms/${termId}/choice_decisions/k1`, { decided: true });
  put(`term_live/${termId}`, { counter: 3 });
  env.seed(`archives/arch-${termId}`, { termId, workspaceId: "ws1", filename: "kept.xlsx", deleted: false, year: 2028, program: "BIDA" });
  env.seed(`email_log/el-${termId}`, { termId, workspaceId: "ws1", kind: "program_files", result: "sent" });
  return n + 1; // the term doc
}

// ---------- the planner (pure) ----------
test("the planner: everything plus the term doc when it fits and the listing saw it all; otherwise the first 400", () => {
  const paths = (n) => Array.from({ length: n }, (_, i) => `terms/t/audit/a${i}`);
  assert.deepEqual(P.planPurgeChunk({ paths: paths(3), complete: true }, "terms/t"), { now: [...paths(3), "terms/t"], final: true, remaining: 0 });
  assert.deepEqual(P.planPurgeChunk({ paths: [], complete: true }, "terms/t"), { now: ["terms/t"], final: true, remaining: 0 });
  const full = P.planPurgeChunk({ paths: paths(399), complete: true }, "terms/t");
  assert.deepEqual([full.now.length, full.final], [400, true], "399 + the term doc is exactly one chunk");
  const big = P.planPurgeChunk({ paths: paths(400), complete: true }, "terms/t");
  assert.deepEqual([big.now.length, big.final, big.remaining], [400, false, 1], "400 + the term doc: two calls");
  const unknown = P.planPurgeChunk({ paths: paths(401), complete: false }, "terms/t");
  assert.deepEqual([unknown.now.length, unknown.final, unknown.remaining], [400, false, null], "the listing stopped at its cap: remaining unknown");
  const share = P.planPurgeChunk({ paths: paths(50), complete: true }, "terms/t", 20);
  assert.deepEqual([share.now.length, share.final, share.remaining], [20, false, 31], "the day's share left caps the chunk");
  assert.ok(!P.planPurgeChunk({ paths: paths(401), complete: false }, "terms/t").now.includes("terms/t"), "the term doc goes last, never early");
});

// ---------- refusals ----------
test("refusals write nothing: not the owner (a stored super admin, an admin), a stale sign-in, an open term, the wrong name, no such term", async () => {
  fresh();
  seedTerm("t9");
  const before = snapshot(env);
  const seq = seqOf(env);
  for (const [who, why] of [[SA, "Only the App owner or a co-owner can do this."], [fx.ERIN, "Only the App owner or a co-owner can do this."], ["ann@school.edu", null]]) {
    const r = await call(undefined, who);
    assert.equal(r.status, 403, `${who}: ${r.text}`);
    if (why) assert.equal(r.json.error, why);
  }
  const stale = env.token(OWNER, { authTime: Math.floor(Date.now() / 1000) - 6 * 60 });
  const req = new Request("http://localhost/api/terms/t9/purge", { method: "POST", headers: { authorization: stale, "content-type": "application/json" }, body: JSON.stringify({ confirmName: NAME }) });
  const staleR = await purge.POST(req, { params: Promise.resolve(T9) });
  assert.deepEqual([staleR.status, (await staleR.json()).code], [401, "reauth_required"]);
  const open = await call({ confirmName: "Fall 2027" }, OWNER, { termId: "t1" });
  assert.deepEqual([open.status, open.json.error], [409, P.NOT_DELETED]);
  for (const confirmName of ["fall 2028", " Fall 2028", "Fall 2028 ", "", undefined, 2028]) {
    const r = await call({ confirmName });
    assert.deepEqual([r.status, r.json.error], [400, P.nameMismatch(NAME)], String(confirmName));
  }
  assert.equal((await call({ confirmName: NAME }, OWNER, { termId: "nosuch" })).status, 404);
  assert.equal((await call({ confirmName: NAME }, OWNER, { termId: "bad/id" })).status, 400);
  assertUnchanged(before, env, "refusals");
  assert.equal(seqOf(env), seq, "no chain entry");
  assert.equal(REAUTH_REQUIRED.length > 0, true);
});

// ---------- a small term: one call ----------
test("a small term goes in one call: the subtree, term_live and the term doc; purges/{t} and term.purged in the same transaction", async () => {
  fresh();
  const count = seedTerm("t9");
  const archives = env.db.read("archives/arch-t9");
  const emailRow = env.db.read("email_log/el-t9");
  const chainBefore = chain(env).map((e) => JSON.stringify(e));
  const since = seqOf(env);
  const m = await meter(env, () => call());
  const r = m.result;
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { done: true, deleted: count, remaining: 0, total: count, note: P.ARCHIVES_KEPT });
  assert.deepEqual(under("terms/t9"), [], "nothing left under the term");
  assert.equal(env.db.read("term_live/t9"), undefined);
  const rec = env.db.read("purges/t9");
  assert.deepEqual(Object.keys(rec).sort(), ["deletedAt", "deletedBy", "docCount", "purgedAt", "purgedBy", "termName"]);
  assert.deepEqual([rec.termName, rec.deletedBy, rec.purgedBy, rec.docCount], [NAME, fx.ERIN, OWNER, count]);
  assert.ok(rec.deletedAt instanceof Timestamp && rec.purgedAt instanceof Timestamp);
  const added = entriesAfter(env, since);
  assert.deepEqual(added.map((e) => [e.type, e.target, e.details.docCount, e.details.termName, e.actor.email]), [["term.purged", { termId: "t9" }, count, NAME, OWNER]]);
  // the entry, the deletes and the record were one commit: every path of this request was written by it
  assert.ok(m.written.includes("purges/t9") && m.written.includes("terms/t9") && m.written.includes(HEAD_DOC));
  // what stays: the archived file, the email log, the chain (every earlier entry byte for byte), the other terms
  assert.deepEqual(env.db.read("archives/arch-t9"), archives);
  assert.deepEqual(env.db.read("email_log/el-t9"), emailRow);
  assert.deepEqual(chain(env).slice(0, chainBefore.length).map((e) => JSON.stringify(e)), chainBefore, "the chain is never touched");
  assertChainOk(env);
  assert.ok(env.db.read("terms/t1") && env.db.read("terms/t1/runs/r1/versions/v1"), "other terms are untouched");
  console.log(`measured: one-call purge of ${count} docs = ${m.reads} reads, ${m.writes} writes`);
  // a repeated call (its answer was lost) learns it finished, and writes nothing
  const snap = snapshot(env);
  const again = await call();
  assert.deepEqual(again.json, { done: true, deleted: 0, remaining: 0, total: count, note: P.ARCHIVES_KEPT });
  assertUnchanged(snap, env, "a repeated last call");
});

test("a permanent term purge removes private scheduling clarification notes and personal answers", async () => {
  fresh();
  const note = { action: "other", note: "A private synthetic note", runId: "r1", versionId: "v1", course: "90-711" };
  env.seed("terms/t9/scheduling_clarifications/review", note);
  env.seed("terms/t1/scheduling_clarifications/review", note);
  const answers = { exemptRules: { "BIDA|95-703;95-891": "whole" } };
  env.seed("terms/t9/exemption_answers/editor", answers);
  env.seed("terms/t1/exemption_answers/editor", answers);
  const purged = await call();
  assert.equal(purged.status, 200, purged.text);
  assert.equal(env.db.read("terms/t9/scheduling_clarifications/review"), undefined);
  assert.deepEqual(env.db.read("terms/t1/scheduling_clarifications/review"), note);
  assert.equal(env.db.read("terms/t9/exemption_answers/editor"), undefined);
  assert.deepEqual(env.db.read("terms/t1/exemption_answers/editor"), answers);
});

// ---------- a big term: chunks ----------
test("a term of > 400 docs goes in chunks of ≤ 400 (one transaction and one chain entry each); the counts add up to docCount", async () => {
  fresh();
  const count = seedTerm("t9", { runs: 3, versions: 150, audit: 560 }); // 1,000 + docs
  assert.ok(count > 1000, String(count));
  const since = seqOf(env);
  const answers = [];
  const costs = [];
  for (let i = 0; i < 10; i++) {
    const m = await meter(env, () => call());
    assert.equal(m.result.status, 200, m.result.text);
    answers.push(m.result.json);
    costs.push({ reads: m.reads, writes: m.writes });
    assert.ok(m.result.json.deleted <= P.PURGE_CHUNK, `call ${i + 1} deleted ${m.result.json.deleted}`);
    assert.ok(m.writes <= P.PURGE_CHUNK + 3, `call ${i + 1}: ${m.writes} writes (≤ 400 deletes + the count or the record + the chain's 2)`);
    if (m.result.json.done) break;
  }
  const last = answers.at(-1);
  assert.equal(last.done, true);
  assert.equal(answers.reduce((s, a) => s + a.deleted, 0), count, "the calls' deletes add up");
  assert.deepEqual(answers.map((a) => a.total), answers.map((_, i) => answers.slice(0, i + 1).reduce((s, a) => s + a.deleted, 0)), "total is the running sum");
  assert.equal(env.db.read("purges/t9").docCount, count);
  assert.deepEqual(under("terms/t9"), []);
  assert.ok(answers.slice(0, -1).every((a) => !a.done && a.note === null));
  assert.ok(answers.some((a) => a.remaining === null), "while more than a chunk is left the call can't tell how much");
  answers.forEach((a, i) => {
    if (a.remaining !== null) assert.equal(a.remaining, answers.slice(i + 1).reduce((s, x) => s + x.deleted, 0), `call ${i + 1}'s remaining is what the later calls deleted`);
  });
  const types = entriesAfter(env, since).map((e) => e.type);
  assert.deepEqual(types, [...Array(answers.length - 1).fill("term.purge_progress"), "term.purged"], "one entry per call");
  assertChainOk(env);
  console.log(`measured: purge of ${count} docs in ${answers.length} calls; per chunk ${costs.map((c) => `${c.reads}r/${c.writes}w`).join(", ")}`);
});

test("exactly 400 docs under the term: the first call deletes them and says 1 is left (the term doc); the second finishes", async () => {
  fresh();
  const count = seedTerm("t9", { runs: 1, versions: 384, audit: 7 }); // 400 under the term (term_live included) + the term doc
  assert.equal(count, 401);
  const first = await call();
  assert.deepEqual([first.json.done, first.json.deleted, first.json.remaining, first.json.total], [false, 400, 1, 400]);
  assert.ok(env.db.read("terms/t9"), "the term doc goes last");
  const second = await call();
  assert.deepEqual([second.json.done, second.json.deleted, second.json.remaining, second.json.total], [true, 1, 0, 401]);
  assert.equal(env.db.read("purges/t9").docCount, 401);
});

test("resumable: a chunk whose commit fails deletes nothing (503), and the next calls carry on with the counts intact", async () => {
  fresh();
  const count = seedTerm("t9", { runs: 2, versions: 200, audit: 300 });
  const first = await call();
  assert.equal(first.status, 200);
  assert.equal(first.json.deleted, 400);
  const before = snapshot(env);
  const seq = seqOf(env);
  // the next chunk's commit dies on the chain head (quota): nothing of that chunk lands
  const restore = failWrites(env, (p) => p === HEAD_DOC, Object.assign(new Error("8 RESOURCE_EXHAUSTED"), { code: 8 }));
  try {
    const failed = await call();
    assert.deepEqual([failed.status, failed.json.error], [503, QUOTA_MESSAGE]);
  } finally {
    restore();
  }
  assertUnchanged(before, env, "a failed chunk");
  assert.equal(seqOf(env), seq);
  let total = first.json.deleted;
  for (let i = 0; i < 10; i++) {
    const r = await call();
    assert.equal(r.status, 200, r.text);
    total += r.json.deleted;
    assert.equal(r.json.total, total);
    if (r.json.done) break;
  }
  assert.equal(total, count);
  assert.equal(env.db.read("purges/t9").docCount, count);
  assertChainOk(env);
});

test("two calls at once (a double click): one deletes the chunk, the other is told another delete is running; the counts stay right", async () => {
  fresh();
  const count = seedTerm("t9", { runs: 1, versions: 450, audit: 10 });
  const [a, b] = await Promise.all([call(), call()]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, [200, 409], `${a.text} / ${b.text}`);
  assert.equal((a.status === 409 ? a : b).json.error, P.CONCURRENT);
  let total = (a.status === 200 ? a : b).json.total;
  for (let i = 0; i < 10 && !env.db.read("purges/t9"); i++) total = (await call()).json.total;
  assert.equal(total, count);
  assert.equal(env.db.read("purges/t9").docCount, count);
});

test("the Spark share: at most 4,000 deletes a day per term; past it 429 in plain words, and it continues the next Pacific day", async () => {
  fresh();
  seedTerm("t9");
  env.clock.set(Date.UTC(2026, 9, 23, 18, 0, 0));
  const today = pacificDay(env.clock.now());
  env.seed("terms/t9", { ...env.db.read("terms/t9"), purge: { deleted: 4000, chunks: 10, day: today, dayDeleted: 4000, by: OWNER } });
  const before = snapshot(env);
  const r = await call();
  assert.deepEqual([r.status, r.json.error], [429, P.DAILY_LIMIT]);
  assertUnchanged(before, env, "past the day's share");
  env.clock.advance(24 * 60 * 60 * 1000);
  const next = await call();
  assert.equal(next.status, 200, next.text);
  assert.equal(next.json.done, true);
  assert.equal(env.db.read("purges/t9").docCount, 4000 + next.json.deleted, "the record counts every call, yesterday's too");
});

// ---------- guard: every term subcollection the code writes is purged ----------
test("every subcollection the server writes under terms/{t} is in the purge's list (a new one can't be left behind)", () => {
  const dir = new URL("./", import.meta.url);
  const found = new Set();
  for (const name of readdirSync(dir)) {
    if (!/\.ts$/.test(name)) continue;
    const src = readFileSync(new URL(name, dir), "utf8");
    // termRef(t).collection("x"), terms().doc(t).collection("x"), collection("terms").doc(…).collection("x")
    for (const m of src.matchAll(/(?:termRef\([^)]*\)|terms\(\)\.doc\([^)]*\)|collection\("terms"\)\.doc\([^)]*\))\.collection\("([a-z_]+)"\)/g)) found.add(m[1]);
  }
  for (const m of readFileSync(new URL("./store.ts", dir), "utf8").matchAll(/termRef\(t\)\.collection\("([a-z_]+)"\)/g)) found.add(m[1]);
  assert.ok(found.size >= 6, [...found].join(", "));
  const missing = [...found].filter((c) => !P.TERM_SUBCOLLECTIONS.includes(c));
  assert.deepEqual(missing, [], `add to TERM_SUBCOLLECTIONS: ${missing.join(", ")}`);
});
