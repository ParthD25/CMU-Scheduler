// node --test src/lib/signout.test.mjs — round 6 §4.1 "Sign out everywhere" (a lost laptop), through the REAL route on
// the in-memory Firestore: who may sign out whom, the revoke (the old token is refused at once, 401; a fresh sign-in
// still works, because access is not changed), the chain's auth.sessions_revoked entry and the Access page's log row,
// and the pending transfer recipient (the one change the window allows). Reads/writes are measured.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { forgetPending } = await import("./owner.ts");
const { ADVISOR_NOT_STAFF } = await import("./advisors.ts");
const { assertChainOk, assertUnchanged, entriesAfter, meter, seqOf, snapshot } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = { signout: await route("access/signout"), me: await route("me"), terms: await route("terms"), transfer: await route("owner/transfer"), access: await route("access") };

const OWNER = fx.SUPER; // the App owner: no row
const SA = "sa@example.edu"; // a stored super admin
const SA2 = "sa2@example.edu"; // another stored super admin
const ERIN = fx.ERIN; // admin
const ED = fx.ED; // editor
const VERA = "vera@school.edu"; // viewer
const ANN = "ann@school.edu"; // a BIDA advisor (ws1)
const OUT = "nobody@school.edu"; // signed in once, never added
const NEVER = "never@school.edu"; // never signed in at all
const CAST = [OWNER, SA, SA2, ERIN, ED, VERA, ANN, OUT, NEVER];

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  const staff = (role) => ({ role, name: null, addedBy: OWNER, addedAt: fx.past(10), updatedBy: OWNER, updatedAt: fx.past(10) });
  env.seed(`access/${SA}`, staff("superadmin"));
  env.seed(`access/${SA2}`, staff("superadmin"));
  env.seed(`access/${VERA}`, staff("viewer"));
  env.seed(`workspaces/ws1/members/${VERA}`, { role: "editor", invitedBy: ERIN, createdAt: fx.past(5) });
  for (const e of CAST) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
    if (e !== NEVER && e !== OUT) env.token(e); // signed in once: a Firebase account to revoke
  }
  forgetPending();
  return env;
}
const signOut = (email, by = OWNER) => fx.call(R.signout, "POST", { email: by, body: { email } }, env);
/** Run a route with a token issued earlier (an open tab). */
async function withToken(mod, token, method = "GET") {
  const res = await mod[method](new Request("http://localhost/api/x", { method, headers: { authorization: token } }), { params: Promise.resolve({}) });
  return { status: res.status, json: await res.json() };
}
const logRows = () => env.db.list("access_log").filter((e) => e.action === "sessions_revoked" && e.reason === "signed_out");

test("the owner signs a staff member out everywhere: the open tab's token is refused next (401), a fresh sign-in still works", async () => {
  fresh();
  const tab = env.token(ED); // ed's open tab
  assert.equal((await withToken(R.terms, tab)).status, 200);
  const since = seqOf(env);
  const m = await meter(env, () => signOut(ED));
  const r = m.result;
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { result: "revoked" });
  const next = await withToken(R.terms, tab);
  assert.deepEqual([next.status, next.json.error], [401, "Your sign-in expired. Please sign in again."]);
  // access is not changed: a new Google sign-in works at once
  assert.equal((await fx.call(R.terms, "GET", { email: ED }, env)).status, 200);
  assert.equal(env.db.read(`access/${ED}`).role, "editor");
  const [entry] = entriesAfter(env, since);
  assert.deepEqual([entry.type, entry.target, entry.details, entry.actor.email, entry.actor.owner], ["auth.sessions_revoked", { email: ED }, { reason: "sign_out_everywhere", by: OWNER, result: "revoked" }, OWNER, true]);
  const [row] = logRows();
  assert.deepEqual([row.actor, row.email, row.role, row.previousRole, row.result, row.workspaceId], [OWNER, ED, "editor", "editor", "revoked", undefined]);
  // the Access page's log shows it
  const list = await fx.call(R.access, "GET", { email: OWNER }, env);
  assert.ok(JSON.stringify(list.json).includes('"reason":"signed_out"'), "listed in the Access page's log");
  assertChainOk(env);
  console.log(`measured: sign out everywhere (the owner, a staff row) = ${m.reads} reads, ${m.writes} writes`);
  assert.ok(m.reads <= 4 && m.writes <= 3, `${m.reads} reads, ${m.writes} writes`);
});

test("the owner may sign out anyone: an advisor (logged for its workspace), a super admin, an address with no row, one that never signed in, themselves", async () => {
  fresh();
  assert.deepEqual((await signOut(ANN)).json, { result: "revoked" });
  assert.equal(logRows().at(-1).workspaceId, "ws1", "the advisor's workspace admins see it");
  assert.deepEqual((await signOut(SA)).json, { result: "revoked" });
  env.token(OUT); // an outsider who signed in once (a Firebase account, no access)
  assert.deepEqual((await signOut(OUT)).json, { result: "revoked" });
  assert.deepEqual([logRows().at(-1).role, logRows().at(-1).email], [null, OUT]);
  assert.deepEqual((await signOut(NEVER)).json, { result: "no user" }, "nothing to revoke");
  const mine = env.token(OWNER);
  assert.deepEqual((await signOut(OWNER)).json, { result: "revoked" });
  assert.equal((await withToken(R.terms, mine)).status, 401, "the owner's own tabs too");
  assert.equal((await fx.call(R.terms, "GET", { email: OWNER }, env)).status, 200, "and the owner signs in again");
});

test("a super admin signs out rows below super admin; a super admin row, the owner and an unknown address are the owner's (403), and nothing happens", async () => {
  fresh();
  for (const who of [ERIN, ED, VERA, ANN]) assert.deepEqual((await signOut(who, SA)).json, { result: "revoked" }, who);
  assert.equal(entriesAfter(env, 0).filter((e) => e.type === "auth.sessions_revoked" && e.actor.email === SA).length, 4);
  const tabs = { [SA2]: env.token(SA2), [OWNER]: env.token(OWNER), [OUT]: env.token(OUT) };
  const before = snapshot(env);
  const seq = seqOf(env);
  const cases = [
    [SA2, "Only the App owner or a co-owner can sign a super admin out everywhere."],
    [OWNER, "Only the App owner can sign the App owner out everywhere."],
    [OUT, `${OUT} isn't on the staff or advisor list, so only the App owner can sign them out everywhere.`],
  ];
  for (const [target, why] of cases) {
    const r = await signOut(target, SA);
    assert.deepEqual([r.status, r.json.error], [403, why], target);
  }
  assertUnchanged(before, env, "refused sign-outs");
  assert.equal(seqOf(env), seq);
  assert.equal((await withToken(R.terms, tabs[SA2])).status, 200, "nobody was signed out");
  assert.equal((await withToken(R.terms, tabs[OWNER])).status, 200);
});

test("admins can't sign staff out, editors, viewers and advisors can't sign anyone out; a bad address is 400", async () => {
  fresh();
  const before = snapshot(env);
  // round 10 (A3): an admin passes the role check but may sign out only the advisors of workspaces they manage
  // (advisors-tab.test.mjs); a staff row is still a super admin's
  for (const [who, why] of [
    [ERIN, "An admin can sign out everywhere only the advisors of workspaces they own or are an admin of. A super admin signs staff out."],
    [ED, "Only an admin or a super admin can sign someone out everywhere."],
    [ANN, ADVISOR_NOT_STAFF],
  ]) {
    const r = await signOut(VERA, who);
    assert.deepEqual([r.status, r.json.error], [403, why], who);
  }
  assert.equal((await signOut(VERA, VERA)).status, 403);
  for (const bad of ["", "not an address", 42, null]) assert.equal((await signOut(bad)).status, 400, String(bad));
  assertUnchanged(before, env, "refused");
});

test("the recipient of a pending transfer can still be signed out everywhere (the one change the 24-hour window allows)", async () => {
  fresh();
  env.token(ERIN); // the recipient has signed in before
  const t = await fx.call(R.transfer, "POST", { email: OWNER, body: { action: "initiate", toEmail: ERIN, toEmailConfirm: ERIN } }, env);
  assert.equal(t.status, 201, t.text);
  const tab = env.token(ERIN);
  assert.deepEqual((await signOut(ERIN)).json, { result: "revoked" });
  assert.equal((await withToken(R.terms, tab)).status, 401);
  assert.equal(env.db.read(`access/${ERIN}`).role, "admin", "their row is untouched");
  assert.equal(env.db.read("system/owner_transfer").status, "pending", "and the transfer still stands");
  // a super admin may too (the row is an admin row)
  assert.deepEqual((await signOut(ERIN, SA)).json, { result: "revoked" });
});

test("a revoke Firebase refuses is answered 'failed', logged in the chain and the Access log, never thrown", async () => {
  fresh();
  const real = env.auth.revokeRefreshTokens;
  env.auth.revokeRefreshTokens = async () => {
    throw Object.assign(new Error("auth down"), { code: "auth/internal-error" });
  };
  try {
    const r = await signOut(ED);
    assert.deepEqual([r.status, r.json], [200, { result: "failed" }]);
  } finally {
    env.auth.revokeRefreshTokens = real;
  }
  assert.equal(logRows().at(-1).result, "failed");
  assert.equal(entriesAfter(env, 0).at(-1).details.result, "failed");
});
