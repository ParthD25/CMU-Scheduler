// node --test src/lib/store-access-change.test.mjs — 2026-11-19 (review of #142, post-merge item 1): POST /api/access
// is let in by a role this server instance may remember for up to a minute (firebaseAdmin AUTH_CACHE_MS), so the
// change's own transaction (store.ts changeAccess) reads the caller's access row again and refuses, 403 with nothing
// written, when it is no longer a super admin's. The App owner and the platform operator have no row and are not read.
// Through the REAL route on the in-memory Firestore; a removal or demotion made elsewhere is the store edited
// underneath, as another instance or the console would (auth-cache.test.mjs does the same). Synthetic people only.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { AUTH_CACHE_MS, forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { forgetOperatorPin } = await import("./operator.ts");
const { seqOf } = await import("./chain-test.mjs");

const access = await import(new URL("../app/api/access/route.ts", import.meta.url).href);

const OWNER = fx.SUPER; // the App owner (system/owner, no row)
const SA = "sa@school.edu"; // a stored super admin, admin of ws1
const OPER = "operator@example.com"; // the platform operator (env + captured uid, no row)
const NEW = "new.person@school.edu";
const REFUSED = "Only a super admin can manage access.";
const staff = (role, extra = {}) => ({ role, name: null, download: true, addedBy: OWNER, addedAt: fx.past(10), updatedBy: OWNER, updatedAt: fx.past(10), ...extra });

let env;
function world() {
  process.env.PLATFORM_OPERATOR_EMAIL = OPER;
  delete process.env.PLATFORM_OPERATOR_UID;
  delete process.env.PLATFORM_OPERATOR_GOOGLE_SUB;
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed("system/operator", { email: OPER, uid: `uid-${OPER}`, googleSub: `sub-${OPER}`, capturedAt: fx.past(3) });
  forgetOperatorPin();
  env.seed(`access/${SA}`, staff("superadmin"));
  env.seed(`workspaces/ws1/members/${SA}`, { role: "admin", invitedBy: OWNER, createdAt: fx.past(5) });
  env.seed(`users/${SA}`, { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(5), updatedAt: fx.past(5) });
  forgetWorkspaces();
  for (const e of [OWNER, SA, OPER, fx.ERIN, fx.ED, NEW]) forgetNoAccess(e);
}
const list = (email = SA) => fx.call(access, "GET", { email }, env);
const post = (body, email = SA) => fx.call(access, "POST", { email, body }, env);
/** What a change may write: the chain's sequence, the Access log's rows and the writes counted. */
const written = () => ({ seq: seqOf(env), log: env.db.list("access_log").length, writes: env.db.writes });
/** How many times `fn` reads the document at `path` through a transaction (`tx.get`). */
async function txReads(path, fn) {
  const db = env.db;
  const real = db.runTransaction;
  let reads = 0;
  db.runTransaction = function (cb) {
    return real.call(this, (tx) => {
      const get = tx.get.bind(tx);
      tx.get = (ref) => {
        if (ref.path === path) reads += 1;
        return get(ref);
      };
      return cb(tx);
    });
  };
  try {
    return { out: await fn(), reads };
  } finally {
    db.runTransaction = real;
  }
}

test("a super admin removed elsewhere can't add themselves back inside the remembered minute", async () => {
  world();
  assert.equal((await list()).status, 200, "this instance now remembers the super admin row");
  env.db.docs.delete(`access/${SA}`); // another instance (or the console) removed the row
  assert.equal((await list()).status, 200, `the read is still answered from memory, inside ${AUTH_CACHE_MS} ms`);
  const before = written();
  const back = await post({ action: "add", email: SA, role: "superadmin", confirm: true });
  assert.deepEqual([back.status, back.json.error], [403, REFUSED], back.text);
  assert.equal(env.db.read(`access/${SA}`), undefined, "no row written back");
  assert.deepEqual(written(), before, "no chain entry, no Access log row, no write at all");
  // nor anyone else's row
  const other = await post({ action: "add", email: NEW, role: "editor" });
  assert.deepEqual([other.status, other.json.error], [403, REFUSED], other.text);
  assert.equal(env.db.read(`access/${NEW}`), undefined);
  assert.deepEqual(written(), before);
});

test("a super admin demoted elsewhere changes nobody's access: add, update and remove are refused, nothing written", async () => {
  world();
  assert.equal((await list()).status, 200);
  env.db.docs.set(`access/${SA}`, { ...env.db.read(`access/${SA}`), role: "admin" }); // demoted on another instance
  const before = written();
  const ed = env.db.read(`access/${fx.ED}`);
  for (const body of [
    { action: "add", email: NEW, role: "editor" },
    { action: "update", email: SA, role: "superadmin", confirm: true }, // their own row back up
    { action: "update", email: fx.ED, role: "superadmin", confirm: true },
    { action: "update", email: fx.ED, download: false },
    { action: "remove", email: fx.ED },
  ]) {
    const r = await post(body);
    assert.deepEqual([r.status, r.json.error], [403, REFUSED], `${JSON.stringify(body)}: ${r.text}`);
  }
  assert.equal(env.db.read(`access/${NEW}`), undefined);
  assert.equal(env.db.read(`access/${SA}`).role, "admin");
  assert.deepEqual(env.db.read(`access/${fx.ED}`), ed);
  assert.deepEqual(written(), before);
});

test("a removal that lands while the change runs is seen: the caller's row is read on every attempt", async () => {
  world();
  // the first attempt runs as a super admin and is aborted; the row is gone before the callback runs again
  env.db._abortOnce = async () => void env.db.docs.delete(`access/${SA}`);
  const r = await post({ action: "add", email: NEW, role: "editor" });
  assert.deepEqual([r.status, r.json.error], [403, REFUSED], r.text);
  assert.equal(env.db.read(`access/${NEW}`), undefined);
});

test("a super admin whose row still says so, the App owner and the operator change access as before", async () => {
  world();
  // a stored super admin: one read of their own row, inside the transaction
  const bySa = await txReads(`access/${SA}`, () => post({ action: "add", email: NEW, role: "editor" }));
  assert.equal(bySa.out.status, 201, bySa.out.text);
  assert.equal(env.db.read(`access/${NEW}`).role, "editor");
  assert.equal(bySa.reads, 1, "the caller's row is read once in the transaction");
  // a change to their own row reads it once too (the row the change reads anyway)
  const own = await txReads(`access/${SA}`, () => post({ action: "update", email: SA, role: "superadmin", name: "Sam" }));
  assert.equal(own.out.status, 200, own.out.text);
  assert.equal(env.db.read(`access/${SA}`).name, "Sam");
  assert.equal(own.reads, 1, "their own row: one read, not two");
  // the App owner and the operator have no row: none is read, and their changes are saved
  const byOwner = await txReads(`access/${OWNER}`, () => post({ action: "update", email: NEW, role: "viewer" }, OWNER));
  assert.equal(byOwner.out.status, 200, byOwner.out.text);
  assert.equal(env.db.read(`access/${NEW}`).role, "viewer");
  assert.equal(byOwner.reads, 0, "the App owner has no row to read");
  const byOperator = await txReads(`access/${OPER}`, () => post({ action: "remove", email: NEW }, OPER));
  assert.equal(byOperator.out.status, 200, byOperator.out.text);
  assert.equal(env.db.read(`access/${NEW}`), undefined);
  assert.equal(byOperator.reads, 0, "the operator has no row to read");
});

// 2026-11-19 (review of #157): a handover that completes on another instance deletes the new owner's super admin row
// and names them in system/owner. This instance may remember the old row for up to a minute, so the change tells the
// App owner by the owner record its own transaction reads, and reads no row for them.
test("the new App owner changes access while this instance still remembers their old super admin row", async () => {
  world();
  assert.equal((await list()).status, 200, "this instance now remembers the super admin row");
  env.db.docs.delete(`access/${SA}`); // the handover completed elsewhere: the row is gone
  env.db.docs.set("system/owner", fx.ownerDoc(SA, { gen: 2, previous: { email: OWNER, uid: `uid-${OWNER}` } }));
  const r = await txReads(`access/${SA}`, () => post({ action: "add", email: NEW, role: "editor" }));
  assert.equal(r.out.status, 201, r.out.text);
  assert.equal(env.db.read(`access/${NEW}`).role, "editor");
  assert.equal(r.reads, 0, "the App owner has no row to read");
});

test("a handover during an access update requires the caller's current authority on retry", async () => {
  world();
  env.db._abortOnce = async () => {
    env.seed("system/owner", fx.ownerDoc(SA, { gen: 2 }));
  };
  const before = env.db.read(`access/${fx.ED}`);
  const response = await post({ action: "update", email: fx.ED, download: false }, OWNER);
  assert.equal(response.status, 403, response.text);
  assert.deepEqual(env.db.read(`access/${fx.ED}`), before);
});

test("a former owner who remains a super admin cannot demote a co-owner after a handover", async () => {
  world();
  env.seed(`access/${fx.ED}`, staff("superadmin", { coOwner: true }));
  env.db._abortOnce = async () => {
    env.seed("system/owner", fx.ownerDoc(SA, { gen: 2 }));
    env.seed(`access/${OWNER}`, staff("superadmin"));
  };
  const response = await post({ action: "update", email: fx.ED, role: "editor", confirm: true }, OWNER);
  assert.equal(response.status, 403, response.text);
  assert.equal(env.db.read(`access/${fx.ED}`).coOwner, true);
  assert.equal(env.db.read(`access/${fx.ED}`).role, "superadmin");
});
