// node --test src/lib/operator-views.test.mjs — round 10 stream O (the plan's Risks 1): the platform operator's term views
// are in the activity record, one operator.viewed_term entry per term per hour per server instance, after the answer;
// nobody else's views write anything. Real term routes on the in-memory Firestore with the fake clock.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetOperatorPin } = await import("./operator.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const V = await import("./operator-views.ts");
const { chain } = await import("./chain-test.mjs");
const term = await import(new URL("../app/api/terms/[termId]/route.ts", import.meta.url).href);

const OPER = "operator@example.com";
let env;
function fresh() {
  process.env.PLATFORM_OPERATOR_EMAIL = OPER;
  delete process.env.PLATFORM_OPERATOR_UID;
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed("system/operator", { email: OPER, uid: `uid-${OPER}`, googleSub: `sub-${OPER}`, capturedAt: fx.past(3) });
  forgetOperatorPin();
  forgetWorkspaces();
  V.forgetOperatorViews();
  for (const e of [OPER, fx.ERIN, fx.ED]) forgetNoAccess(e);
}
const open = async (email, termId) => {
  const r = await fx.call(term, "GET", { email, params: { termId } }, env);
  await env.runAfter();
  return r;
};
const views = () => chain(env).filter((e) => e.type === "operator.viewed_term");

test("the operator's views: one entry per term per hour, named as the operator, after the answer", async () => {
  fresh();
  const t0 = Date.now();
  env.clock.set(t0);
  assert.equal((await open(OPER, "t1")).status, 200);
  assert.equal((await open(OPER, "t1")).status, 200);
  assert.equal((await open(OPER, "tother")).status, 200, "another workspace's term: the operator is in every one");
  assert.deepEqual(views().map((e) => [e.target.termId, e.actor.role, e.actor.operator]), [["t1", "operator", true], ["tother", "operator", true]]);
  env.clock.set(t0 + V.OPERATOR_VIEW_WINDOW_MS + 1000);
  await open(OPER, "t1");
  assert.equal(views().length, 3, "an hour later, noted again");
});

test("nobody else's views write an entry; a refused write is tried again on the next view", async () => {
  fresh();
  for (const email of [fx.ERIN, fx.ED]) assert.equal((await open(email, "t1")).status, 200);
  assert.equal(views().length, 0);
  delete process.env.AUDIT_HMAC_KEYS; // the record can't be written
  assert.equal((await open(OPER, "t1")).status, 200, "the view itself still answers");
  assert.equal(views().length, 0);
  process.env.AUDIT_HMAC_KEYS = "t1:" + "ab".repeat(32);
  await open(OPER, "t1");
  assert.equal(views().length, 1, "tried again, written");
});
