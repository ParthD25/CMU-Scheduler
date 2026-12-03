// node --test src/lib/owner-race.test.mjs — round 6.1 fix 1 (QA 1.11c): "transfer ownership to R" and "remove R" at the
// same moment, through the REAL route handlers on the in-memory Firestore (test-firestore.mjs: like Firestore, a
// transaction's commit is refused and its callback re-run when a document it READ inside the transaction changed).
// The bug: changeAccess read system/owner OUTSIDE its transaction and used that copy for "<R> is receiving app
// ownership" (R6: the recipient's row is frozen while a transfer is pending). A remove that read "nothing pending",
// lost the race to initiate's commit (which writes system/owner and system/owner_transfer, never the row) and then
// ran its own transaction (which read only the row, the users doc and the membership) committed: a pending transfer
// to a deleted row. The fix reads system/owner INSIDE the transaction and runs both owner checks on that copy, so
// the two transactions share a document and one of them retries against the other's result.
//   (a) the deterministic interleaving that lost: remove's pre-transaction read, then initiate commits, then remove's
//       transaction runs (the store's runTransaction is the seam; a POST /api/access runs no other transaction first);
//   (b) 50 runs of Promise.all([initiate, remove]) on fresh stores with a random 0–5 ms delay before each request and
//       before each commit (timing only; no randomness in any assertion): every run ends in exactly one consistent
//       outcome, the chain verifies, and no owner.transfer_initiated entry sits next to a removed row;
//   (c) the measured cost: one more read per add / update / remove (the owner record, inside the transaction).
// No real address anywhere (owner@example.edu, erin@school.edu, sa@example.edu are synthetic).
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { assertChainOk, chain, meter } = await import("./chain-test.mjs");
const O = await import("./owner.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = { transfer: await route("owner/transfer"), access: await route("access") };

const A = fx.SUPER; // owner@example.edu: the App owner (system/owner, no row)
const B = fx.ERIN; // erin@school.edu: admin, owns ws1: the recipient R
const SA = "sa@example.edu"; // a stored super admin row: the other person who can remove R
const T0 = Date.UTC(2026, 9, 22, 14, 0, 0); // Oct 22, 2026, 10:00 AM ET: the fake server clock

const staff = (role) => ({ role, name: null, download: true, addedBy: A, addedAt: fx.past(10), updatedBy: A, updatedAt: fx.past(10) });

/** A fresh world: the fixture, a stored super admin, everyone signed in once, the per-instance memos cleared. */
function fresh() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  env.clock.set(T0);
  O.forgetPending();
  forgetWorkspaces();
  env.seed(`access/${SA}`, staff("superadmin"));
  env.seed(`workspaces/ws1/members/${SA}`, { role: "admin", invitedBy: B, createdAt: fx.past(5) });
  env.seed(`users/${SA}`, { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(5), updatedAt: fx.past(5) });
  for (const e of [A, B, SA]) {
    env.token(e);
    forgetNoAccess(e);
  }
  return env;
}

const call = (mod, method, opts, env) => fx.call(mod, method, { path: "/api/x", ...opts }, env);
const initiate = (env) => call(R.transfer, "POST", { email: A, body: { action: "initiate", toEmail: B, toEmailConfirm: B } }, env);
const remove = (env, who) => call(R.access, "POST", { email: who, body: { action: "remove", email: B } }, env);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 0–5 ms, timing only: never part of an assertion. */
const jitter = () => sleep(Math.floor(Math.random() * 6));

/** What a run must look like: exactly one of the two outcomes, with the answers, the records and the chain agreeing.
 *  Returns which outcome it was and everything wrong with it (empty when consistent). */
function outcome(env, init, rm) {
  const transfer = env.db.read("system/owner_transfer");
  const owner = env.db.read("system/owner");
  const row = env.db.read(`access/${B}`);
  const pending = transfer?.status === "pending";
  const initiated = chain(env).filter((e) => e.type === "owner.transfer_initiated").length;
  const removed = chain(env).filter((e) => e.type === "access.removed" && e.target?.email === B).length;
  const wrong = [];
  if (pending && !row) wrong.push("a pending transfer to a deleted row");
  if (row && rm.status === 200) wrong.push("remove answered 200 but the row is still there");
  if (!row && init.status === 201) wrong.push("initiate answered 201 but the row is gone");
  if (pending) {
    if (owner?.pendingTo?.email !== B) wrong.push("pending, but the owner record doesn't name the recipient");
    if (init.status !== 201) wrong.push(`initiate answered ${init.status} although the transfer is pending`);
    if (rm.status !== 409 || rm.json?.error !== O.pendingRecipientMessage(B)) wrong.push(`remove answered ${rm.status} ${rm.text}`);
    if (initiated !== 1 || removed !== 0) wrong.push(`chain: ${initiated} transfer_initiated, ${removed} access.removed for the recipient`);
  } else {
    if (row) wrong.push("neither won: the row is still there and nothing is pending");
    if (owner?.pendingTo) wrong.push("nothing pending, but the owner record names a recipient");
    if (rm.status !== 200) wrong.push(`remove answered ${rm.status} ${rm.text}`);
    if (!(init.status === 400 && init.json?.error === O.NOT_ELIGIBLE_ROLE) && init.status !== 409) wrong.push(`initiate answered ${init.status} ${init.text}`);
    if (initiated !== 0 || removed !== 1) wrong.push(`chain: ${initiated} transfer_initiated next to a removed row, ${removed} access.removed`);
  }
  return { kind: pending ? "transfer" : "removed", wrong };
}

test("(a) the interleaving that lost: remove reads the owner record (nothing pending), initiate commits, then remove's transaction runs — it now re-reads the owner record in the transaction and answers 409; the row stays", async () => {
  for (const who of [SA, A]) {
    const env = fresh();
    const original = env.db.runTransaction.bind(env.db);
    let fired = false;
    // the first transaction a POST /api/access starts is changeAccess's own (nothing before it runs one): by then the
    // request has read system/owner outside the transaction and seen nothing pending
    env.db.runTransaction = async (fn) => {
      env.db.runTransaction = original;
      fired = true;
      assert.equal(env.db.read("system/owner").pendingTo, null, "nothing was pending when the remove read the owner record");
      const init = await initiate(env); // the owner's other tab commits the transfer now
      assert.equal(init.status, 201, init.text);
      assert.equal(env.db.read("system/owner_transfer").status, "pending");
      return original(fn);
    };
    const rm = await remove(env, who);
    assert.ok(fired, "the seam ran");
    const { kind, wrong } = outcome(env, { status: 201 }, rm);
    assert.deepEqual(wrong, [], `${who} removing:\n${wrong.join("\n")}`);
    assert.equal(kind, "transfer");
    assert.equal(rm.status, 409, rm.text);
    assert.equal(rm.json.error, O.pendingRecipientMessage(B));
    assert.ok(env.db.read(`access/${B}`), "the recipient keeps the row");
    assert.equal(env.db.read("system/owner").pendingTo.email, B);
    assertChainOk(env, `after the interleaving (${who} removing)`);
  }
});

const RUNS = 50;
test(`(b) ${RUNS} runs of initiate(R) and remove(R) at once: every run ends in exactly one consistent outcome, never both writes, and the chain verifies after every run`, async () => {
  const counts = { transfer: 0, removed: 0 };
  const problems = [];
  let attemptsRerun = 0;
  for (let n = 1; n <= RUNS; n++) {
    const env = fresh();
    const who = n % 2 ? SA : A; // another super admin, or the owner's other tab
    // the seam for "before the commit": the callback ran (every read done, every write staged), then a random wait
    // before the store checks the read set and commits (the in-memory runTransaction does both right after fn returns)
    const original = env.db.runTransaction.bind(env.db);
    env.db.runTransaction = (fn) =>
      original(async (tx) => {
        const out = await fn(tx);
        await jitter();
        return out;
      });
    const [init, rm] = await Promise.all([jitter().then(() => initiate(env)), jitter().then(() => remove(env, who))]);
    const { kind, wrong } = outcome(env, init, rm);
    counts[kind] += 1;
    attemptsRerun += env.db.aborts;
    try {
      assertChainOk(env, `run ${n}`);
    } catch (err) {
      wrong.push(err.message);
    }
    if (wrong.length) problems.push(`run ${n} (${who} removing, ${kind}): ${wrong.join("; ")}`);
  }
  console.log(`measured: ${RUNS} runs of initiate vs remove — the transfer won ${counts.transfer}, the remove won ${counts.removed}, inconsistent ${problems.length}; ${attemptsRerun} transaction attempts were refused on a conflict and re-run`);
  assert.deepEqual(problems, [], `\n${problems.join("\n")}`);
  assert.equal(counts.transfer + counts.removed, RUNS);
});

test("(c) measured: the owner record is read inside the transaction of every add, update and remove (one more read; the refusals stay free of writes)", async () => {
  const env = fresh();
  const who = SA; // a stored super admin: the auth cost is the row (1 read), no owner read of its own
  env.seed("access/newish@example.edu", staff("editor"));
  env.seed("users/newish@example.edu", { personalWorkspaceId: null, workspaceIds: [], createdAt: fx.past(5), updatedAt: fx.past(5) });
  const add = await meter(env, () => call(R.access, "POST", { email: who, body: { action: "add", email: "added@example.edu", role: "editor" } }, env));
  assert.equal(add.result.status, 201, add.result.text);
  const update = await meter(env, () => call(R.access, "POST", { email: who, body: { action: "update", email: "newish@example.edu", role: "viewer" } }, env));
  assert.equal(update.result.status, 200, update.result.text);
  const rm = await meter(env, () => call(R.access, "POST", { email: who, body: { action: "remove", email: "newish@example.edu" } }, env));
  assert.equal(rm.result.status, 200, rm.result.text);
  console.log(`measured: by a stored super admin, the whole request (auth 1 read, the response's listAccess included): add = ${add.reads} reads / ${add.writes} writes; update (role) = ${update.reads} / ${update.writes}; remove = ${rm.reads} / ${rm.writes}`);
  // the refusals from the in-transaction copy write nothing: the recipient's row while pending, the owner's address
  assert.equal((await initiate(env)).status, 201);
  for (const body of [
    { action: "remove", email: B },
    { action: "update", email: B, role: "viewer" },
    { action: "add", email: A, role: "admin" },
    { action: "remove", email: A },
  ]) {
    const m = await meter(env, () => call(R.access, "POST", { email: who, body }, env));
    assert.ok(m.result.status === 409 || m.result.status === 400 || m.result.status === 404, `${JSON.stringify(body)}: ${m.result.status}`);
    assert.deepEqual(m.written, [], `${JSON.stringify(body)} wrote ${m.written.join(", ")}`);
  }
  assert.ok(env.db.read(`access/${B}`));
  assertChainOk(env, "at the end");
});
