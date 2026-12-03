// node --test src/lib/quota-fail-fast.test.mjs — round 6 §3.5: at the Spark daily quota a logged action answers 503 at
// once. The Admin SDK's runTransaction retries RESOURCE_EXHAUSTED after resetting its backoff to the 60 s maximum (up to
// 5 attempts), so firebaseAdmin wraps each attempt: a quota error becomes ChainError(503, QUOTA_MESSAGE), which has no
// gRPC code and therefore isn't retried. Proven here on the SDK's own retry loop (Transaction.runTransaction), with
// the attempt stubbed: no network, no emulator.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { Transaction } = await import("firebase-admin/firestore");
const { failFastOnQuota, installQuotaFailFast, QUOTA_MESSAGE } = await import("./firebaseAdmin.ts");
const { ChainError } = await import("./audit-chain.ts");

const quota = () => Object.assign(new Error("8 RESOURCE_EXHAUSTED: Quota exceeded."), { code: 8 });
const aborted = () => Object.assign(new Error("10 ABORTED: Too much contention"), { code: 10 });

test("failFastOnQuota: a quota error becomes ChainError 503 (no gRPC code); anything else passes through unchanged", async () => {
  const quiet = console.error;
  console.error = () => undefined;
  try {
    const q = failFastOnQuota(async () => {
      throw quota();
    });
    await assert.rejects(q(), (e) => e instanceof ChainError && e.status === 503 && e.message === QUOTA_MESSAGE && e.code === undefined);
    const a = failFastOnQuota(async () => {
      throw aborted();
    });
    await assert.rejects(a(), (e) => e.code === 10);
    const chain = failFastOnQuota(async () => {
      throw new ChainError(429, "cap");
    });
    await assert.rejects(chain(), (e) => e instanceof ChainError && e.status === 429);
    assert.equal(await failFastOnQuota(async (x) => x * 2)(21), 42);
  } finally {
    console.error = quiet;
  }
});

test("on the SDK's own retry loop: a quota error stops after ONE attempt (no 60 s backoff); ABORTED is still retried", async () => {
  assert.equal(installQuotaFailFast(), true, "the SDK still has the one-attempt method this wraps");
  assert.equal(installQuotaFailFast(), true, "installing twice wraps once");
  const proto = Transaction.prototype;
  const wrapped = proto.runTransactionOnce;
  assert.equal(wrapped.failFast, true);
  // drive Transaction.runTransaction (the real retry loop) on a minimal stand-in transaction: the attempt itself is the
  // SDK's original method, replaced here by a stub that fails the way the server would
  const fakeThis = (attemptImpl) => {
    const self = Object.create(proto);
    self._writeBatch = { _reset() {} };
    self._maxAttempts = 5;
    self._backoff = { backoffAndWait: async () => undefined, resetToMax() {}, reset() {} };
    self._requestTag = "test";
    self._firestore = { _traceUtil: { startActiveSpan: (_n, fn) => fn({ setAttributes() {}, addEvent() {} }) } };
    let n = 0;
    self.runTransactionOnce = failFastOnQuota(async () => {
      n++;
      return attemptImpl(n);
    });
    return { self, attempts: () => n };
  };
  const quiet = console.error;
  console.error = () => undefined;
  try {
    const q = fakeThis(() => {
      throw quota();
    });
    const t0 = Date.now();
    await assert.rejects(proto.runTransaction.call(q.self, async () => undefined), (e) => e instanceof ChainError && e.status === 503);
    assert.equal(q.attempts(), 1, "one attempt: the SDK does not retry a ChainError");
    assert.ok(Date.now() - t0 < 1_000, "and no backoff was waited");
    const a = fakeThis((n) => {
      if (n < 3) throw aborted();
      return "committed";
    });
    assert.equal(await proto.runTransaction.call(a.self, async () => undefined), "committed");
    assert.equal(a.attempts(), 3, "contention keeps the SDK's retries");
  } finally {
    console.error = quiet;
  }
});
