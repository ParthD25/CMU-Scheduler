// node --test src/lib/contention-retry.test.mjs — round 8 (G04/G05, issue #108): every logged change serializes on the
// activity record's head document, so a background filing and a person's edit can lose their Firestore transaction
// past the SDK's own five attempts; the route then answered 503 "The database was busy" although nothing was wrong.
// firebaseAdmin wraps runTransaction once more (installContentionRetry): an ABORTED that escapes is run again, up to 3
// rounds with jittered backoff, and only then is BUSY answered. Proven here on a fake prototype (rounds and waits
// counted, pass-through for the quota, the chain's refusals and HttpError), on the real SDK prototype (installed once),
// and through the real routes on the in-memory store: a filing and an edit racing on the chain head, each refused once
// past the SDK's attempts, both commit; four refusals in a row still answer BUSY and change nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const env = installTestFirestore();
const FA = await import("./firebaseAdmin.ts");
const C = await import("./audit-chain.ts");
const fx = await import("./advisor-fixture.mjs");
const { assertChainOk, assertUnchanged, chain, seqOf, snapshot } = await import("./chain-test.mjs");

const aborted = () => Object.assign(new Error("10 ABORTED: Too much contention on these documents. Please try again."), { code: 10 });
const quota = () => Object.assign(new Error("8 RESOURCE_EXHAUSTED: Quota exceeded."), { code: 8 });
const ANN = { email: "ann@example.edu", uid: "uid-ann", role: "admin", kind: "user" };
/** The counters moved since `before`: [retries, rescued, exhausted]. */
const moved = (before) => {
  const now = FA.contentionRetryStats();
  return [now.retries - before.retries, now.rescued - before.rescued, now.exhausted - before.exhausted];
};
async function quietly(fn) {
  const real = console.error;
  let logged = 0;
  console.error = () => {
    logged += 1;
  };
  try {
    return { result: await fn(), logged };
  } finally {
    console.error = real;
  }
}

test("isContentionError: ABORTED by gRPC code or by message; never the quota, a ChainError or an HttpError", () => {
  assert.equal(FA.isContentionError(aborted()), true);
  assert.equal(FA.isContentionError(Object.assign(new Error("x"), { code: "aborted" })), true);
  assert.equal(FA.isContentionError(Object.assign(new Error("x"), { code: "ABORTED" })), true);
  assert.equal(FA.isContentionError(new Error("Transaction lock timeout: too much contention")), true);
  assert.equal(FA.isContentionError(quota()), false);
  assert.equal(FA.isContentionError(new C.ChainError(503, "ABORTED by the chain, in words")), false);
  assert.equal(FA.isContentionError(new FA.HttpError(409, "contention in words")), false);
  assert.equal(FA.isContentionError(Object.assign(new Error("FAILED_PRECONDITION"), { code: 9 })), false);
  assert.equal(FA.isContentionError(new Error("14 UNAVAILABLE")), false);
  assert.equal(FA.isContentionError(null), false);
  assert.equal(FA.isContentionError("ABORTED"), false);
});

test("backoff: round i waits 80·2^i + random(0..120) ms", () => {
  assert.equal(FA.contentionBackoffMs(0, () => 0), 80);
  assert.equal(FA.contentionBackoffMs(0, () => 0.999999), 200);
  assert.equal(FA.contentionBackoffMs(1, () => 0.5), 220);
  assert.equal(FA.contentionBackoffMs(2, () => 0), 320);
  assert.equal(FA.contentionBackoffMs(2, () => 0.999999), 440);
  for (let i = 0; i < 100; i++) {
    const ms = FA.contentionBackoffMs(0);
    assert.ok(ms >= 80 && ms <= 200, String(ms));
  }
  assert.equal(FA.CONTENTION_RETRY_ROUNDS, 3);
});

test("withContentionRetry: ABORTED is run again up to 3 more rounds with the backoff, `this` kept; then the ABORTED itself is thrown and maps to BUSY 503", async () => {
  const sleeps = [];
  const sleep = async (ms) => void sleeps.push(ms);
  const before = FA.contentionRetryStats();
  let n = 0;
  const run = FA.withContentionRetry(
    async function (x) {
      n++;
      if (n < 3) throw aborted();
      return [this.tag, x];
    },
    { sleep, random: () => 0.5 },
  );
  assert.deepEqual(await run.call({ tag: "db" }, 21), ["db", 21]);
  assert.equal(n, 3, "the first run, two retry rounds, then the commit");
  assert.deepEqual(sleeps, [140, 220]);
  assert.deepEqual(moved(before), [2, 1, 0]);

  let m = 0;
  const never = FA.withContentionRetry(
    async () => {
      m++;
      throw aborted();
    },
    { sleep, random: () => 0 },
  );
  const err = await never().then(
    () => assert.fail("committed"),
    (e) => e,
  );
  assert.equal(err.code, 10, "the ABORTED itself, so the callers' mapping is unchanged");
  assert.equal(m, 4, "the first run plus 3 rounds");
  assert.deepEqual(sleeps, [140, 220, 80, 160, 320]);
  assert.deepEqual(moved(before), [5, 1, 1]);
  const { result: res, logged } = await quietly(async () => FA.errorResponse(err));
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: FA.BUSY_MESSAGE });
  assert.equal(logged, 1, "the final failure is logged once (type and frames), by the caller, never per round");
  assert.equal(FA.BUSY_MESSAGE, "The database was busy, so nothing was changed. Please try again.");

  // fewer rounds when asked (the installed wrapper uses the default)
  let k = 0;
  const one = FA.withContentionRetry(
    async () => {
      k++;
      throw aborted();
    },
    { rounds: 1, sleep },
  );
  await assert.rejects(one(), (e) => e.code === 10);
  assert.equal(k, 2);
});

test("pass-through: the quota, a ChainError, an HttpError and any other failure are thrown at once, no round, no wait, no count", async () => {
  const before = FA.contentionRetryStats();
  const sleeps = [];
  const errors = [
    quota(),
    new C.ChainError(503, FA.QUOTA_MESSAGE),
    new C.ChainError(429, C.FLOOD_MESSAGE),
    new C.ChainError(503, C.CHAIN_WRITE_FAILED),
    new FA.HttpError(409, "A newer version was saved."),
    new Error("14 UNAVAILABLE: the backend went away"),
    Object.assign(new Error("NOT_FOUND"), { code: 5 }),
    new TypeError("x is not a function"),
  ];
  for (const err of errors) {
    let n = 0;
    const run = FA.withContentionRetry(
      async () => {
        n++;
        throw err;
      },
      { sleep: async (ms) => void sleeps.push(ms) },
    );
    await assert.rejects(run(), (e) => e === err);
    assert.equal(n, 1, err.message);
  }
  assert.deepEqual(sleeps, []);
  assert.deepEqual(moved(before), [0, 0, 0]);
  // and a plain success is untouched
  assert.equal(await FA.withContentionRetry(async (x) => x * 2)(21), 42);
  assert.deepEqual(moved(before), [0, 0, 0]);
});

test("installContentionRetry: wraps a prototype's runTransaction once (twice wraps once), the SDK's own prototype included; no method, no wrap, a warning", async () => {
  class Fake {
    constructor(failFirst) {
      this.calls = 0;
      this.failFirst = failFirst;
    }
    async runTransaction(fn) {
      this.calls++;
      if (this.calls <= this.failFirst) throw aborted();
      return fn(this);
    }
  }
  const sleeps = [];
  assert.equal(FA.installContentionRetry(Fake.prototype, { sleep: async (ms) => void sleeps.push(ms) }), true);
  assert.equal(FA.installContentionRetry(Fake.prototype), true, "installing twice wraps once");
  assert.equal(Fake.prototype.runTransaction.contentionRetry, true);
  const db = new Fake(3);
  assert.equal(await db.runTransaction(async (self) => (self === db ? "committed" : "lost `this`")), "committed");
  assert.equal(db.calls, 4, "the SDK's own loop gave up three times; the fourth call commits");
  assert.equal(sleeps.length, 3, "one wait per round, none after the commit");
  const busy = new Fake(4);
  await assert.rejects(busy.runTransaction(async () => "never"), (e) => e.code === 10);
  assert.equal(busy.calls, 4, "1 + 3 rounds, then busy");
  // the real SDK prototype (the default target): the wrapper is in place and a second install is a no-op
  const { Firestore } = await import("firebase-admin/firestore");
  assert.equal(FA.installContentionRetry(), true);
  assert.equal(FA.installContentionRetry(), true);
  assert.equal(Firestore.prototype.runTransaction.contentionRetry, true);
  // a prototype without runTransaction: false, one warning per prototype, nothing added
  const warnings = [];
  const realWarn = console.warn;
  console.warn = (m) => void warnings.push(m);
  const bare = {};
  try {
    assert.equal(FA.installContentionRetry(bare), false);
    assert.equal(FA.installContentionRetry(bare), false);
  } finally {
    console.warn = realWarn;
  }
  assert.equal(warnings.length, 1);
  assert.ok(!("runTransaction" in bare));
});

// ---------- through the in-memory store and the real routes ----------
const API = new URL("../app/api/", import.meta.url);
const R = {
  files: await import(new URL("files/route.ts", API).href),
  versions: await import(new URL("terms/[termId]/runs/[runId]/versions/route.ts", API).href),
};
const call = (mod, method, opts) => fx.call(mod, method, opts, env);
/** A run output filed by the browser after a build (auto-archive): the kind the four-at-a-time filing posts. */
const filing = (filename) =>
  call(R.files, "POST", {
    email: fx.ERIN,
    path: "/api/files",
    body: { year: 2027, program: "BIDA", filename, contentType: "text/csv", data: Buffer.from("a,b\n1,2\n").toString("base64"), source: "run", termId: "t1", runId: "r1", kind: "roster_BIDA.csv" },
  });
/** A person's edit on the same term (a lock of one synthetic student's row), saved on the head version. */
const lock = (student = "x00000001") =>
  call(R.versions, "POST", {
    email: fx.ERIN,
    params: { termId: "t1", runId: "r1" },
    path: "/api/terms/t1/runs/r1/versions",
    body: { kind: "lock", baseVersionId: env.db.read("terms/t1/runs/r1").headVersionId, reason: "keep it", change: { student, course: "95-703" } },
  });
const typesOf = () => chain(env).map((e) => e.type);

test("adminDb puts the retry on the in-memory store, so appendAuditNow (a download's or a claim's own transaction) commits after an ABORTED past the SDK's attempts; four in a row are still the chain's 503", async () => {
  fx.seedWorld(env);
  assert.equal(FA.adminDb(), env.db);
  assert.equal(Object.getPrototypeOf(env.db).runTransaction.contentionRetry, true, "installed on first use, as on the SDK's prototype");
  const before = FA.contentionRetryStats();
  const aborts = env.db.aborts;
  env.db._abortTimes(1);
  const t0 = Date.now();
  const { head, entries } = await C.appendAuditNow(ANN, { type: "schedule.move" }, { db: env.db });
  assert.deepEqual([head.seq, entries.length], [1, 1], "committed on the round after the refusal");
  assert.equal(env.db.aborts - aborts, 1);
  assert.ok(Date.now() - t0 >= 80, "after the first round's backoff");
  assert.deepEqual(moved(before), [1, 1, 0]);
  assertChainOk(env, "after one rescued append");
  // past the last round: appendAuditNow's own mapping, 503 CHAIN_WRITE_FAILED, logged once, nothing written
  const snap = snapshot(env);
  env.db._abortTimes(4);
  const { logged } = await quietly(() => assert.rejects(C.appendAuditNow(ANN, { type: "schedule.move" }, { db: env.db }), (e) => e instanceof C.ChainError && e.status === 503 && e.message === C.CHAIN_WRITE_FAILED));
  assert.equal(logged, 1);
  assert.equal(env.db.aborts - aborts, 5);
  assert.deepEqual(moved(before), [4, 1, 1]);
  assertUnchanged(snap, env, "an append refused past the last round");
  assert.equal(env.db._abortsLeft, 0, "every refusal was used up");
});

test("a filing and an edit racing on the chain head, each refused once past the SDK's attempts: both commit, one entry each, chain intact", async () => {
  const before = FA.contentionRetryStats();
  const aborts = env.db.aborts;
  const seq0 = seqOf(env);
  env.db._abortTimes(2);
  const [filed, edited] = await Promise.all([filing("roster_BIDA.csv"), lock()]);
  assert.equal(filed.status, 201, filed.text);
  assert.ok(filed.json.file?.id, "the file was filed, not recorded as a failure");
  assert.equal(edited.status, 201, edited.text);
  assert.equal(env.db.aborts - aborts, 2, "each lost its transaction once past the SDK's attempts");
  assert.deepEqual(moved(before), [2, 2, 0], "two rounds served, both rescued, none exhausted");
  assertChainOk(env, "after the race");
  const added = chain(env).filter((e) => e.seq > seq0);
  assert.deepEqual(added.map((e) => e.type).sort(), ["schedule.lock", "workspace.file_filed"]);
  assert.equal(seqOf(env), seq0 + 2);
  assert.equal(env.db.read("terms/t1/runs/r1").versionCounter, 2, "the edit landed once");
  assert.equal(env.db.read(`archives/${filed.json.file.id}`).deleted, false, "the file's doc landed once");
  assert.equal(env.db.list("archives").filter((f) => f.filename === "roster_BIDA.csv").length, 1);
});

test("refused past the last round, an edit still answers BUSY 503 and changes nothing; the same edit then goes through", async () => {
  const before = FA.contentionRetryStats();
  const snap = snapshot(env);
  const typesBefore = typesOf();
  env.db._abortTimes(4);
  const { result: busy, logged } = await quietly(() => lock("x00000002"));
  assert.equal(busy.status, 503, busy.text);
  assert.deepEqual(busy.json, { error: FA.BUSY_MESSAGE });
  assert.equal(logged, 1, "logged once, by errorResponse");
  assert.deepEqual(moved(before), [3, 0, 1]);
  assert.equal(env.db._abortsLeft, 0, "the first run and three rounds, each refused");
  assertUnchanged(snap, env, "an edit refused past the last round");
  assert.deepEqual(typesOf(), typesBefore);
  const again = await lock("x00000002");
  assert.equal(again.status, 201, again.text);
  assertChainOk(env, "after the retry the person made");
  assert.deepEqual(moved(before), [3, 0, 1], "a plain commit is not a retry");
});


test("round 8 code review: a retry round asks the SDK for 2 attempts of its own, the whole retry stops at the deadline, and a second module instance never wraps twice", async () => {
  const seen = [];
  let clock = 0;
  const run = async (fn, opts) => {
    seen.push(opts?.maxAttempts ?? null);
    clock += 5_000; // every call takes 5 s of the clock
    throw aborted();
  };
  const wrapped = FA.withContentionRetry(run, { sleep: async () => {}, now: () => clock, deadlineMs: 12_000 });
  await assert.rejects(wrapped(async () => {}), /ABORTED/);
  assert.deepEqual(seen, [null, FA.CONTENTION_ROUND_ATTEMPTS, FA.CONTENTION_ROUND_ATTEMPTS], "the first call keeps the SDK's five; it stops once 12 s are spent, not after 3 more rounds");
  // a prototype another module instance already wrapped (a dev reload) is not wrapped again
  const proto = { runTransaction: Object.assign(async () => "inner", { contentionRetry: true }) };
  const before = proto.runTransaction;
  assert.equal(FA.installContentionRetry(proto), true);
  assert.equal(proto.runTransaction, before);
});
