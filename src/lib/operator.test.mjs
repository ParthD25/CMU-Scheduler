// node --test src/lib/operator.test.mjs — round 10 (F2): the platform operator's identity, through the REAL route
// handlers on the in-memory Firestore. Who matches (a verified Google account with the configured address, the uid pin
// and the Google sub when pinned; never unverified, another provider, another uid or sub, or a .edu setting), the
// one-time capture on the full /api/me (one transaction with operator.pinned; every other route fails closed until
// then), the App owner winning over the setting, what the operator gets (every workspace, the owner powers, never the
// owner's own), requireOperator (fresh sign-in, MONITOR_ALLOWED_IPS), the chain's "operator" actor and its caps, and
// that nothing changes for anyone while the setting is unset. Every address is synthetic.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const FA = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const OP = await import("./operator.ts");
const { IDENTITY_MISMATCH } = await import("./owner.ts");
const C = await import("./audit-chain.ts");
const { actorOf } = await import("./audit-actor.ts");
const S = await import("./access-state.ts");
const { chain, assertChainOk } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  me: await route("me"),
  terms: await route("terms"),
  term: await route("terms/[termId]"),
  workspaces: await route("workspaces"),
  members: await route("workspaces/[workspaceId]/members"),
  system: await route("owner/system"),
  transfer: await route("owner/transfer"),
  coOwners: await route("owner/co-owners"),
  programRecipients: await route("settings/program-recipients"),
  access: await route("access"),
  advisors: await route("access/advisors"),
  files: await route("files"),
  file: await route("files/[id]"),
  zip: await route("files/zip"),
};

const OPER = "operator@example.com";
const OWNER = fx.SUPER; // owner@example.edu: the App owner (system/owner, no row)
const ENV_KEYS = ["PLATFORM_OPERATOR_EMAIL", "PLATFORM_OPERATOR_UID", "PLATFORM_OPERATOR_GOOGLE_SUB", "MONITOR_ALLOWED_IPS"];

/** A fresh world with the operator setting as given (every other operator variable unset). */
function fresh(settings = { PLATFORM_OPERATOR_EMAIL: OPER }) {
  for (const k of ENV_KEYS) delete process.env[k];
  for (const [k, v] of Object.entries(settings)) process.env[k] = v;
  const env = installTestFirestore();
  fx.seedWorld(env);
  OP.forgetOperatorPin();
  forgetWorkspaces();
  for (const e of [OPER, OWNER, fx.ERIN, fx.ED, "boss@example.com", "op@school.edu"]) FA.forgetNoAccess(e);
  return env;
}
const captured = (env, extra = {}) =>
  env.seed("system/operator", { email: OPER, uid: `uid-${OPER}`, googleSub: `sub-${OPER}`, capturedAt: fx.past(1), ...extra });

/** Like fx.call, with the token options env.token takes (unverified, provider, authTime). */
async function call(env, mod, method, { email = OPER, token = {}, body, params = {}, path = "/api/x" } = {}) {
  const headers = { authorization: env.token(email, token) };
  if (body !== undefined) headers["content-type"] = "application/json";
  const req = new Request(`http://localhost${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await mod[method](req, { params: Promise.resolve(params) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text };
}
const me = (env, opts = {}) => call(env, R.me, "GET", opts);
const lite = (env, opts = {}) => call(env, R.me, "GET", { path: "/api/me?lite=1", ...opts });
const entries = (env, type) => chain(env).filter((e) => e.type === type);

/** How many times `path` was read while `fn` ran (direct gets and transaction gets alike). */
async function readsOf(env, path, fn) {
  const proto = Object.getPrototypeOf(env.db.doc(path));
  const original = proto.get;
  let n = 0;
  proto.get = function (...args) {
    if (this.path === path) n += 1;
    return original.apply(this, args);
  };
  try {
    await fn();
  } finally {
    proto.get = original;
  }
  return n;
}

/** The reads billed by queries on the collection `path` while `fn` ran (round 10 review: the operator's workspace list). */
async function queryReadsOf(env, path, fn) {
  const proto = Object.getPrototypeOf(env.db.collection(path).limit(1));
  const original = proto.get;
  let n = 0;
  proto.get = async function (...args) {
    const before = this.db.reads;
    const out = await original.apply(this, args);
    if (this.path === path) n += this.db.reads - before;
    return out;
  };
  try {
    await fn();
  } finally {
    proto.get = original;
  }
  return n;
}

// ---------- the setting ----------
test("the setting: one exact address, lower-cased; a .edu value, a list or junk is refused (off)", () => {
  assert.equal(OP.operatorEmail({ PLATFORM_OPERATOR_EMAIL: " Operator@Example.COM " }), OPER);
  for (const bad of ["op@school.edu", "op@andrew.cmu.edu", "op@edu", "a@example.com,b@example.com", "not an address", "", undefined]) {
    assert.equal(OP.operatorEmail({ PLATFORM_OPERATOR_EMAIL: bad }), null, String(bad));
  }
  assert.equal(OP.isOperatorEmail("OPERATOR@example.com", { PLATFORM_OPERATOR_EMAIL: OPER }), true);
  assert.equal(OP.isOperatorEmail(OPER, {}), false);
  assert.equal(OP.isOperatorEmail("op@school.edu", { PLATFORM_OPERATOR_EMAIL: "op@school.edu" }), false);
});

test("the setting unset: the operator's address is nobody, nothing is read for it, and staff pay no more reads", async () => {
  let env = fresh({});
  captured(env); // a doc left behind: ignored while the setting is off
  const r = await me(env);
  assert.equal(r.json.role, null);
  assert.equal(r.json.operator, false);
  assert.equal(r.json.accessCode, null);
  assert.equal(entries(env, "auth.sign_in_denied").length, 1, "an ordinary denied sign-in");
  assert.equal(await readsOf(env, OP.OPERATOR_DOC, () => me(env)), 0);
  assert.equal((await call(env, R.terms, "GET")).status, 403);
  // a staff member's request reads exactly as much with the setting on as with it off
  env = fresh({});
  let r0 = env.db.reads;
  await call(env, R.terms, "GET", { email: fx.ERIN });
  const off = env.db.reads - r0;
  env = fresh();
  captured(env);
  r0 = env.db.reads;
  await call(env, R.terms, "GET", { email: fx.ERIN });
  assert.equal(env.db.reads - r0, off, "no extra read for anyone but the operator's address");
  // and the owner's
  env = fresh({});
  r0 = env.db.reads;
  await call(env, R.terms, "GET", { email: OWNER });
  const ownerOff = env.db.reads - r0;
  env = fresh();
  captured(env);
  r0 = env.db.reads;
  await call(env, R.terms, "GET", { email: OWNER });
  assert.equal(env.db.reads - r0, ownerOff);
});

test("a .edu setting is refused: that address stays an ordinary (here: unlisted) account", async () => {
  const env = fresh({ PLATFORM_OPERATOR_EMAIL: "op@school.edu" });
  env.seed("system/operator", { email: "op@school.edu", uid: "uid-op@school.edu", googleSub: "sub-op@school.edu", capturedAt: fx.past(1) });
  const r = await me(env, { email: "op@school.edu" });
  assert.equal(r.json.role, null);
  assert.equal(r.json.operator, false);
  assert.equal(entries(env, "operator.pinned").length, 0);
  assert.equal((await call(env, R.terms, "GET", { email: "op@school.edu" })).status, 403);
});

// ---------- who matches ----------
test("unverified, or signed in with another provider: plain no access, never a capture", async () => {
  const env = fresh();
  for (const token of [{ unverified: true }, { provider: "password" }]) {
    const r = await me(env, { token });
    assert.equal(r.status, 200);
    assert.equal(r.json.role, null, JSON.stringify(token));
    assert.equal(r.json.operator, false);
    assert.equal(r.json.accessCode, null);
    const t = await call(env, R.terms, "GET", { token });
    assert.equal(t.status, 403);
  }
  assert.equal(env.db.read(OP.OPERATOR_DOC), undefined);
  assert.equal(entries(env, "operator.pinned").length, 0);
});

test("the uid pinned in env: a match is the operator with no read; another uid is operator_mismatch with the lock-screen sentence", async () => {
  let env = fresh({ PLATFORM_OPERATOR_EMAIL: OPER, PLATFORM_OPERATOR_UID: `uid-${OPER}` });
  let n = await readsOf(env, OP.OPERATOR_DOC, async () => {
    const r = await me(env);
    assert.equal(r.json.role, "superadmin");
    assert.equal(r.json.operator, true);
    assert.equal(r.json.owner, false);
    assert.equal(r.json.coOwner, false);
    assert.equal(r.json.canEdit, true);
    assert.equal(r.json.canDownload, true);
  });
  assert.equal(n, 0, "the env pin needs no read");
  assert.equal(env.db.read(OP.OPERATOR_DOC), undefined, "and nothing is captured");
  // another account with the operator's address (deleted and re-created)
  env = fresh({ PLATFORM_OPERATOR_EMAIL: OPER, PLATFORM_OPERATOR_UID: `uid-${OPER}` });
  env.recreateAccount(OPER);
  const r = await me(env);
  assert.equal(r.json.role, null);
  assert.equal(r.json.operator, false);
  assert.equal(r.json.accessCode, "operator_mismatch");
  assert.equal(S.lockText({ accessCode: r.json.accessCode, ownershipMovedTo: null }), OP.OPERATOR_MISMATCH);
  const denied = entries(env, "auth.sign_in_denied");
  assert.equal(denied.length, 1);
  assert.equal(denied[0].details.reason, "operator_mismatch");
  for (const [mod, params] of [
    [R.terms, {}],
    [R.term, { termId: "t1" }],
    [R.system, {}],
  ]) {
    const d = await call(env, mod, "GET", { params });
    assert.equal(d.status, 403, d.text);
    assert.equal(d.json.error, OP.OPERATOR_MISMATCH);
    assert.equal(d.json.code, "no_access", "an open tab locks");
  }
  n = await readsOf(env, OP.OPERATOR_DOC, () => me(env));
  assert.equal(n, 0);
});

test("the Google sub: a pinned sub must match (env, else the captured one)", async () => {
  let env = fresh({ PLATFORM_OPERATOR_EMAIL: OPER, PLATFORM_OPERATOR_UID: `uid-${OPER}`, PLATFORM_OPERATOR_GOOGLE_SUB: "sub-someone-else" });
  let r = await me(env);
  assert.equal(r.json.role, null);
  assert.equal(r.json.accessCode, "operator_mismatch");
  env = fresh({ PLATFORM_OPERATOR_EMAIL: OPER, PLATFORM_OPERATOR_UID: `uid-${OPER}`, PLATFORM_OPERATOR_GOOGLE_SUB: `sub-${OPER}` });
  assert.equal((await me(env)).json.operator, true);
  // the captured pin carries the sub it was captured with
  env = fresh();
  captured(env, { googleSub: "sub-captured-elsewhere" });
  r = await me(env);
  assert.equal(r.json.accessCode, "operator_mismatch");
  assert.equal(entries(env, "operator.pinned").length, 0, "a held pin is never replaced by a sign-in");
  // a sub pin set before the capture: the wrong account is told, and nothing is captured
  env = fresh({ PLATFORM_OPERATOR_EMAIL: OPER, PLATFORM_OPERATOR_GOOGLE_SUB: "sub-someone-else" });
  r = await me(env);
  assert.equal(r.json.accessCode, "operator_mismatch");
  assert.equal(env.db.read(OP.OPERATOR_DOC), undefined);
});

// ---------- the capture ----------
test("capture once: every other route and the lite check fail closed until the full /api/me pins the uid, in one transaction with operator.pinned", async () => {
  const env = fresh();
  // before the capture
  const l = await lite(env);
  assert.equal(l.json.role, null, "the lite check never captures");
  for (const [mod, params] of [
    [R.terms, {}],
    [R.term, { termId: "t1" }],
    [R.workspaces, {}],
  ]) {
    const d = await call(env, mod, "GET", { params });
    assert.equal(d.status, 403, d.text);
    assert.equal(d.json.code, "no_access");
  }
  assert.equal(env.db.read(OP.OPERATOR_DOC), undefined);
  // the full /api/me: captured, and the same answer already says operator
  const seq0 = chain(env).length;
  const r = await me(env);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.role, "superadmin");
  assert.equal(r.json.operator, true);
  assert.equal(r.json.owner, false);
  const doc = env.db.read(OP.OPERATOR_DOC);
  assert.deepEqual({ email: doc.email, uid: doc.uid, googleSub: doc.googleSub }, { email: OPER, uid: `uid-${OPER}`, googleSub: `sub-${OPER}` });
  assert.ok(doc.capturedAt, "when");
  const after = chain(env).slice(seq0);
  assert.deepEqual(after.map((e) => e.type), ["operator.pinned", "auth.sign_in"]);
  assert.deepEqual(after[0].actor, { email: OPER, uid: `uid-${OPER}`, role: "operator", kind: "user", operator: true });
  assert.deepEqual(after[0].target, { email: OPER });
  assert.deepEqual(after[0].details, { uid: `uid-${OPER}`, replaced: null });
  assert.equal(after[1].actor.role, "operator", "the sign-in names the operator as such");
  // from now on: no second capture, and the routes let the operator in
  await me(env);
  assert.equal(entries(env, "operator.pinned").length, 1);
  assert.equal((await lite(env)).json.operator, true);
  assert.equal((await call(env, R.terms, "GET")).status, 200);
  assertChainOk(env, "after the capture");
  // a re-created account later is told why, and never re-captures over the pin
  env.recreateAccount(OPER);
  const m = await me(env);
  assert.equal(m.json.accessCode, "operator_mismatch");
  assert.equal(env.db.read(OP.OPERATOR_DOC).uid, `uid-${OPER}`);
  assert.equal(entries(env, "operator.pinned").length, 1);
});

test("capture: two first sign-ins at once pin one uid with one entry; another instance finds the pin; the pin is remembered 60 s", async () => {
  const env = fresh();
  const [a, b] = await Promise.all([me(env), me(env)]);
  assert.equal(a.json.operator, true);
  assert.equal(b.json.operator, true);
  assert.equal(entries(env, "operator.pinned").length, 1);
  // another server instance (no memo) reads the doc once, then remembers it
  OP.forgetOperatorPin();
  assert.equal(await readsOf(env, OP.OPERATOR_DOC, () => call(env, R.terms, "GET")), 1);
  assert.equal(await readsOf(env, OP.OPERATOR_DOC, () => call(env, R.terms, "GET")), 0, "remembered");
});

test("capture: a pin left for an earlier operator address is replaced, and the entry says whose", async () => {
  const env = fresh();
  env.seed("system/operator", { email: "previous@example.com", uid: "uid-previous", googleSub: "sub-previous", capturedAt: fx.past(30) });
  assert.equal((await lite(env)).json.role, null, "not this address's pin");
  const r = await me(env);
  assert.equal(r.json.operator, true);
  assert.equal(env.db.read(OP.OPERATOR_DOC).email, OPER);
  assert.equal(entries(env, "operator.pinned")[0].details.replaced, "previous@example.com");
});

test("capture: nothing is pinned while PLATFORM_OPERATOR_UID is set, and a refused chain write captures nothing", async () => {
  let env = fresh({ PLATFORM_OPERATOR_EMAIL: OPER, PLATFORM_OPERATOR_UID: "uid-another" });
  assert.equal((await me(env)).json.accessCode, "operator_mismatch");
  assert.equal(env.db.read(OP.OPERATOR_DOC), undefined);
  assert.equal(await OP.captureOperatorPin({ uid: `uid-${OPER}`, email: OPER, email_verified: true, firebase: { sign_in_provider: "google.com", identities: { "google.com": [`sub-${OPER}`] } } }), "none");
  // no signing key: the capture fails closed (503), nothing written
  env = fresh();
  delete process.env.AUDIT_HMAC_KEYS;
  const r = await me(env);
  assert.equal(r.status, 503, r.text);
  assert.equal(env.db.read(OP.OPERATOR_DOC), undefined);
});

// ---------- the App owner wins ----------
test("the App owner always wins: the owner's own address set as the operator is the owner, never the operator", async () => {
  const BOSS = "boss@example.com"; // an owner with a personal address (the bootstrap allows one)
  const env = fresh({ PLATFORM_OPERATOR_EMAIL: BOSS, PLATFORM_OPERATOR_UID: `uid-${BOSS}` });
  env.seed("system/owner", fx.ownerDoc(BOSS));
  const r = await me(env, { email: BOSS });
  assert.equal(r.json.role, "superadmin");
  assert.equal(r.json.owner, true);
  assert.equal(r.json.operator, false);
  const signIn = entries(env, "auth.sign_in").at(-1);
  assert.deepEqual(signIn.actor, { email: BOSS, uid: `uid-${BOSS}`, role: "superadmin", kind: "user", owner: true });
  // and the owner-only route is theirs
  assert.equal((await call(env, R.transfer, "GET", { email: BOSS })).status, 200);
  // the actor helper agrees even for a hand-built user carrying both flags
  assert.deepEqual(actorOf({ email: BOSS, uid: "u", role: "superadmin", owner: true, operator: true }), { email: BOSS, uid: "u", role: "superadmin", kind: "user", owner: true });
});

test("round 10 review: the owner's address set as the operator, no uid pin: a re-created account there is the owner lock, never captured or granted", async () => {
  const BOSS = "boss@example.com";
  let env = fresh({ PLATFORM_OPERATOR_EMAIL: BOSS });
  env.seed("system/owner", fx.ownerDoc(BOSS));
  const r = await me(env, { email: BOSS });
  assert.equal(r.json.owner, true);
  assert.equal(r.json.operator, false);
  assert.equal(env.db.read(OP.OPERATOR_DOC), undefined, "the owner's own sign-in captures nothing");
  env.recreateAccount(BOSS);
  let m;
  const n = await readsOf(env, OP.OPERATOR_DOC, async () => {
    m = await me(env, { email: BOSS });
  });
  assert.equal(n, 0, "the operator setting is never asked about the owner's address from another account");
  assert.equal(m.status, 200, m.text);
  assert.equal(m.json.role, null);
  assert.equal(m.json.owner, false);
  assert.equal(m.json.operator, false);
  assert.equal(m.json.accessCode, "owner_mismatch");
  assert.equal(env.db.read(OP.OPERATOR_DOC), undefined, "no capture");
  assert.equal(entries(env, "operator.pinned").length, 0);
  assert.equal(entries(env, "owner.identity_mismatch").length, 1);
  for (const [mod, params] of [
    [R.terms, {}],
    [R.system, {}],
  ]) {
    const d = await call(env, mod, "GET", { email: BOSS, params });
    assert.equal(d.status, 403, d.text);
    assert.equal(d.json.error, IDENTITY_MISMATCH);
  }
  // the capture itself refuses the address system/owner holds, should anything else call it
  const claims = { uid: env.uidOf(BOSS), email: BOSS, email_verified: true, firebase: { sign_in_provider: "google.com", identities: { "google.com": [`sub-${BOSS}`] } } };
  assert.equal(await OP.captureOperatorPin(claims), "none");
  assert.equal(env.db.read(OP.OPERATOR_DOC), undefined);
  assert.equal(entries(env, "operator.pinned").length, 0);
  // and a uid pinned in env doesn't turn the owner's lock into the operator either
  env = fresh({ PLATFORM_OPERATOR_EMAIL: BOSS });
  env.seed("system/owner", fx.ownerDoc(BOSS));
  env.recreateAccount(BOSS);
  process.env.PLATFORM_OPERATOR_UID = env.uidOf(BOSS);
  const p = await me(env, { email: BOSS });
  assert.equal(p.json.role, null);
  assert.equal(p.json.operator, false);
  assert.equal(p.json.accessCode, "owner_mismatch");
});

// ---------- what the operator gets ----------
test("the operator: every workspace as an admin, every workspace's terms, the owner powers, never the App owner's own", async () => {
  const env = fresh();
  captured(env);
  env.seed("workspaces/ws2", { name: "second workspace", ownerEmail: "someone@school.edu", createdAt: fx.past(50), createdBy: "someone@school.edu" });
  const ws = await call(env, R.workspaces, "GET");
  assert.equal(ws.status, 200);
  assert.deepEqual(
    ws.json.workspaces.map((w) => [w.id, w.role]),
    [
      ["ws1", "admin"],
      ["ws2", "admin"],
    ],
  );
  assert.equal(env.db.read(`users/${OPER}`), undefined, "no personal workspace and no users doc for the operator");
  const terms = await call(env, R.terms, "GET");
  assert.deepEqual(terms.json.terms.map((t) => t.id).sort(), ["t1", "t2", "tother", "tpast"]);
  const other = await call(env, R.term, "GET", { params: { termId: "tother" } });
  assert.equal(other.status, 200, "another workspace's term is found, not a 404");
  assert.equal(other.json.term.id, "tother");
  assert.equal((await call(env, R.members, "GET", { params: { workspaceId: "ws2" } })).status, 200);
  assert.equal((await call(env, R.members, "GET", { params: { workspaceId: "nosuch" } })).status, 404, "a workspace that doesn't exist");
  // the owner powers: Settings › System
  assert.equal((await call(env, R.system, "GET")).status, 200);
  // never the App owner's own: handing the app over, choosing co-owners
  const t = await call(env, R.transfer, "GET");
  assert.equal(t.status, 403);
  assert.match(t.json.error, /^Only the App owner can (see|do) this\.$/);
  assert.equal((await call(env, R.coOwners, "POST", { body: { email: "sa@school.edu", coOwner: true } })).status, 403);
  // an admin of every workspace for the advisor addresses too (no member doc to read)
  const patch = await call(env, R.programRecipients, "PATCH", { body: { workspaceId: "ws1", programRecipientsPatch: { BIDA: { to: "office@example.edu", cc: "" } } } });
  assert.equal(patch.status, 200, patch.text);
  // the guards, on hand-built users
  const op = { uid: "u", email: OPER, role: "superadmin", advisor: null, advisorExpiredAt: null, operator: true };
  assert.equal(FA.hasOwnerPowers(op), true);
  assert.throws(() => FA.assertOwner(op), /Only the App owner can do this\./);
  assert.doesNotThrow(() => FA.assertOwnerPowers(op));
  assert.equal(FA.hasOwnerPowers({ ...op, role: "admin" }), false, "the flag counts only with the super admin role verifyUser gives it");
  assert.equal(FA.hasOwnerPowers({ ...op, operator: false }), false);
});

// ---------- round 10 review: the operator owns no workspace, so nothing lands in "the first of its list" ----------
/** A stranger's workspace whose name sorts before ws1 ("erin's workspace"), so "the first of the operator's list" is it. */
const seedFirstWorkspace = (env) => {
  env.seed("workspaces/wsA", { name: "aaron's workspace", ownerEmail: "aaron@example.edu", createdAt: fx.past(60), createdBy: "aaron@example.edu" });
  env.seed("workspaces/wsA/members/aaron@example.edu", { role: "owner", invitedBy: "aaron@example.edu", createdAt: fx.past(60) });
};
const ymd = (days) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

test("round 10 review: a staff member the operator adds joins no workspace (no membership, no workspace.member_added), and the note says so", async () => {
  const env = fresh();
  captured(env);
  seedFirstWorkspace(env);
  const CAROL = "carol@example.edu";
  let r;
  const r0 = env.db.reads;
  const listed = await queryReadsOf(env, "workspaces", async () => {
    r = await call(env, R.access, "POST", { body: { action: "add", email: CAROL, role: "editor" } });
  });
  assert.equal(listed, 0, "no list of every workspace (up to 500 reads) to pick one from");
  assert.ok(env.db.reads - r0 <= 25, `${env.db.reads - r0} reads: the pin, the owner, the transaction, the chain and the access list it answers with`);
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.workspaceNote, `${CAROL} wasn't added to a workspace; add them from a workspace's Members list.`);
  assert.equal(env.db.read(`access/${CAROL}`).role, "editor", "the staff row itself is written");
  for (const ws of ["wsA", "ws1"]) assert.equal(env.db.read(`workspaces/${ws}/members/${CAROL}`), undefined, ws);
  assert.equal(env.db.read(`users/${CAROL}`), undefined, "no workspace list staged for them");
  assert.equal(entries(env, "workspace.member_added").length, 0);
  assert.equal(entries(env, "access.added").length, 1);
  assertChainOk(env, "the operator's add");
});

test("round 10 review: the operator's new term names its workspace (400 without one, nothing written), and lands in the one named", async () => {
  const env = fresh();
  captured(env);
  seedFirstWorkspace(env);
  const body = { season: "Spring", year: 2031, name: "Spring 2031", dataMode: "real" };
  const termsBefore = env.db.list("terms").length;
  const refused = await call(env, R.terms, "POST", { body });
  assert.equal(refused.status, 400, refused.text);
  assert.equal(refused.json.error, "Choose the workspace for this term.");
  assert.equal(env.db.list("terms").length, termsBefore, "no term in wsA, the first of everyone's");
  const made = await call(env, R.terms, "POST", { body: { ...body, workspaceId: "ws1" } });
  assert.equal(made.status, 201, made.text);
  assert.equal(made.json.term.workspaceId, "ws1");
  assert.equal(env.db.read(`terms/${made.json.term.id}`).workspaceId, "ws1");
  // a staff member who names none still gets their own (unchanged)
  const erin = await call(env, R.terms, "POST", { email: fx.ERIN, body: { ...body, name: "Spring 2031 (Erin)" } });
  assert.equal(erin.status, 201, erin.text);
  assert.equal(erin.json.term.workspaceId, "ws1");
  // and the operator's advisor add names one too (Access › Advisors sends the one on screen)
  const advisor = { action: "add", email: "dana@example.edu", programs: ["BIDA"], terms: ["t1"], newestTermOnly: false, expiresYmd: ymd(30) };
  const noWs = await call(env, R.advisors, "POST", { body: advisor });
  assert.equal(noWs.status, 400, noWs.text);
  assert.equal(noWs.json.error, "Choose the workspace for this advisor.");
  assert.equal(env.db.read("access/dana@example.edu"), undefined);
  const added = await call(env, R.advisors, "POST", { body: { ...advisor, workspaceId: "ws1" } });
  assert.equal(added.status, 201, added.text);
  assert.equal(env.db.read("access/dana@example.edu").workspaceId, "ws1");
});

test("round 10 review: what the operator files goes to its term's workspace; Files without a term names one; its downloads find the file", async () => {
  const env = fresh();
  captured(env);
  seedFirstWorkspace(env);
  const bytes = Buffer.from("PK synthetic workbook (no student in it)");
  const upload = {
    year: 2027,
    program: "BIDA",
    filename: "advisor_BIDA.xlsx",
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    data: bytes.toString("base64"),
    source: "run",
    termId: "t1",
    runId: "r1",
    kind: "advisor_BIDA.xlsx",
  };
  // no term: refused, nothing filed anywhere
  const archivesBefore = env.db.list("archives").length;
  const noTerm = await call(env, R.files, "POST", { body: { ...upload, termId: undefined, source: "manual" } });
  assert.equal(noTerm.status, 400, noTerm.text);
  assert.equal(noTerm.json.error, "Choose the term or the workspace to file this in.");
  assert.equal(env.db.list("archives").length, archivesBefore);
  // no term, a workspace named: filed there (checked against every workspace); a made-up one is 404
  const named = await call(env, R.files, "POST", { body: { ...upload, termId: undefined, source: "manual", workspaceId: "ws1" } });
  assert.equal(named.status, 201, named.text);
  assert.equal(named.json.file.workspaceId, "ws1");
  const madeUp = await call(env, R.files, "POST", { body: { ...upload, termId: undefined, source: "manual", workspaceId: "wsMadeUp" } });
  assert.equal(madeUp.status, 404, madeUp.text);
  assert.equal(madeUp.json.error, "Workspace not found.");
  assert.equal(env.db.list("archives").length, archivesBefore + 1);
  // t1 is ws1's: filed there (one read for the term, no membership read, no list of every workspace), never in wsA
  let filed;
  const r0 = env.db.reads;
  const filingLists = await queryReadsOf(env, "workspaces", async () => {
    filed = await call(env, R.files, "POST", { body: upload });
  });
  assert.equal(filed.status, 201, filed.text);
  assert.equal(filed.json.file.workspaceId, "ws1");
  assert.equal(env.db.read(`archives/${filed.json.file.id}`).workspaceId, "ws1");
  assert.equal(filingLists, 0);
  assert.ok(env.db.reads - r0 <= 6, `${env.db.reads - r0} reads: the pin, the term, the filing's own and the chain`);
  // the Files page without a term: the operator names the workspace (a 400 without one, never wsA's files)
  const unnamed = await call(env, R.files, "GET");
  assert.equal(unnamed.status, 400, unnamed.text);
  assert.equal(unnamed.json.error, "Choose the workspace whose files to show.");
  const failures = await call(env, R.files, "GET", { path: "/api/files?failures=1" });
  assert.equal(failures.status, 400);
  const listed = await call(env, R.files, "GET", { path: "/api/files?workspaceId=ws1" });
  assert.equal(listed.status, 200, listed.text);
  assert.equal(listed.json.workspaceId, "ws1");
  assert.ok(listed.json.files.some((f) => f.id === filed.json.file.id));
  assert.equal((await call(env, R.files, "GET", { path: "/api/files?workspaceId=nosuch" })).status, 404, "a workspace that doesn't exist");
  // a ws1 file opens and downloads (its own workspace, not wsA)
  const meta = await call(env, R.file, "GET", { params: { id: "fbida" }, path: "/api/files/fbida?meta=1" });
  assert.equal(meta.status, 200, meta.text);
  assert.equal(meta.json.file.workspaceId, "ws1");
  const bytesOut = await call(env, R.file, "GET", { params: { id: filed.json.file.id } });
  assert.equal(bytesOut.status, 200, bytesOut.text);
  assert.equal(bytesOut.text, bytes.toString());
  assert.equal(entries(env, "data.export").at(-1).target.workspaceId, "ws1");
  assert.equal((await call(env, R.file, "GET", { params: { id: "nosuch" } })).status, 404);
  // the zip names one too
  assert.equal((await call(env, R.zip, "GET", { path: "/api/files/zip?year=2027&program=BIDA" })).status, 400);
  const zip = await call(env, R.zip, "GET", { path: "/api/files/zip?year=2027&program=BIDA&workspaceId=ws1" });
  assert.equal(zip.status, 200, zip.text);
  assert.equal(entries(env, "data.export").at(-1).target.workspaceId, "ws1");
  // the delete finds it in ws1
  const del = await call(env, R.file, "DELETE", { params: { id: filed.json.file.id } });
  assert.equal(del.status, 200, del.text);
  assert.equal(env.db.read(`archives/${filed.json.file.id}`).deleted, true);
  assertChainOk(env, "the operator's files");
});

test("round 10 review: the operator's advisor addresses are the named workspace's, none without one, never the first of everyone's; /api/me gives it no workspace of its own", async () => {
  const env = fresh();
  captured(env);
  seedFirstWorkspace(env);
  assert.equal((await me(env)).json.currentWorkspaceId, null, "not wsA, the first of everyone's");
  assert.equal((await me(env, { email: fx.ERIN })).json.currentWorkspaceId, "ws1", "a staff member's own, unchanged");
  const none = await call(env, R.programRecipients, "GET");
  assert.equal(none.status, 200, none.text);
  assert.deepEqual(none.json.programRecipients, {});
  const refused = await call(env, R.programRecipients, "PATCH", { body: { programRecipientsPatch: { BIDA: { to: "office@example.edu", cc: "" } } } });
  assert.equal(refused.status, 400, refused.text);
  assert.equal(refused.json.error, "Choose the workspace for these settings.");
  assert.equal(env.db.read("workspaces/wsA").programRecipients, undefined);
  const named = await call(env, R.programRecipients, "PATCH", { body: { workspaceId: "ws1", programRecipientsPatch: { BIDA: { to: "office@example.edu", cc: "" } } } });
  assert.equal(named.status, 200, named.text);
  assert.deepEqual(env.db.read("workspaces/ws1").programRecipients, { BIDA: { to: "office@example.edu", cc: "" } });
  assert.equal(env.db.read("workspaces/wsA").programRecipients, undefined);
  const read = await call(env, R.programRecipients, "GET", { path: "/api/settings/program-recipients?workspaceId=ws1" });
  assert.deepEqual(read.json.programRecipients, { BIDA: { to: "office@example.edu", cc: "" } });
});

test("round 10 review: the operator's tab names the workspace: the open term's, on Files, the filing notice and the advisor addresses", () => {
  const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  // the context's current workspace is the open term's for the operator (the server answers null)
  assert.match(src("components/AppProvider.tsx"), /currentWorkspaceId: gate\.me\.operator === true \? \(term\?\.workspaceId \?\? null\) : \(gate\.me\.currentWorkspaceId \?\? null\)/);
  const named = /const (named|workspaceId) = operator \? \(?(currentWorkspaceId \?\? undefined|term\.workspaceId)\)? : undefined;/;
  for (const file of ["app/(app)/files/page.tsx", "components/ArchiveFilingNotice.tsx", "app/(app)/settings/AdvisorEmails.tsx"]) {
    assert.match(src(file), named, file);
  }
  const files = src("app/(app)/files/page.tsx");
  assert.match(files, /api\.listFiles\(\{ workspaceId: named \}\)/);
  assert.equal((files.match(/api\.filesZipUrl\([^)]*named\)/g) ?? []).length, 3, "every zip download");
  assert.match(src("components/ArchiveFilingNotice.tsx"), /api\.listFailures\(named\)/);
  assert.match(src("app/(app)/settings/AdvisorEmails.tsx"), /api\.getProgramRecipients\(workspaceId\)/);
  assert.match(src("app/(app)/settings/AdvisorEmails.tsx"), /programRecipientsPatch: patch, workspaceId \}/);
  assert.match(src("app/(app)/exports/ProgramMessage.tsx"), /workspaceId: operator \? term\.workspaceId : undefined/);
});

// ---------- requireOperator ----------
const guarded = FA.route(async (req) => FA.json({ email: (await FA.requireOperator(req)).email }));

test("requireOperator: the operator only, signed in within the hour, from an allowed network when MONITOR_ALLOWED_IPS is set", async () => {
  const env = fresh();
  captured(env);
  assert.equal((await call(env, { GET: guarded }, "GET")).status, 200);
  for (const email of [OWNER, "sa@school.edu", fx.ERIN]) {
    if (email === "sa@school.edu") env.seed(`access/${email}`, { role: "superadmin", name: null, addedBy: OWNER, addedAt: fx.past(5), updatedBy: OWNER, updatedAt: fx.past(5) });
    const r = await call(env, { GET: guarded }, "GET", { email });
    assert.equal(r.status, 403, email);
    assert.equal(r.json.error, OP.OPERATOR_ONLY);
  }
  const advisor = await call(env, { GET: guarded }, "GET", { email: "ann@school.edu" });
  assert.equal(advisor.status, 403);
  const outsider = await call(env, { GET: guarded }, "GET", { email: "nobody@school.edu" });
  assert.equal(outsider.json.code, "no_access");
  // a sign-in older than an hour: 401 reauth_required (the page asks for a fresh Google sign-in)
  const stale = await call(env, { GET: guarded }, "GET", { token: { authTime: Math.floor(Date.now() / 1000) - 3_700 } });
  assert.equal(stale.status, 401);
  assert.equal(stale.json.code, "reauth_required");
  assert.equal((await call(env, { GET: guarded }, "GET", { token: { authTime: Math.floor(Date.now() / 1000) - 3_000 } })).status, 200);
  // the allowlist (node:test is "local", like the emulator stack)
  process.env.MONITOR_ALLOWED_IPS = "203.0.113.0/24, 2001:db8::/32";
  const refused = await call(env, { GET: guarded }, "GET");
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error, OP.OPERATOR_NETWORK_REFUSED);
  process.env.MONITOR_ALLOWED_IPS = "203.0.113.0/24,local";
  assert.equal((await call(env, { GET: guarded }, "GET")).status, 200);
  delete process.env.MONITOR_ALLOWED_IPS;
  assert.equal(OP.OPERATOR_FRESH_S, 3_600);
});

test("MONITOR_ALLOWED_IPS: addresses and CIDR ranges, IPv4 and IPv6; unset allows all; an unknown address or a junk entry never matches", () => {
  const ok = (ip, raw) => OP.monitorIpAllowed(ip, raw);
  assert.equal(ok("198.51.100.9", undefined), true);
  assert.equal(ok(null, ""), true, "unset: every address");
  assert.equal(ok(null, "10.0.0.0/8"), false, "set: an unknown address is refused");
  assert.equal(ok("10.1.2.3", "10.0.0.0/8"), true);
  assert.equal(ok("11.1.2.3", "10.0.0.0/8"), false);
  assert.equal(ok("203.0.113.7", "203.0.113.7"), true);
  assert.equal(ok("203.0.113.8", "203.0.113.7"), false);
  assert.equal(ok("203.0.113.8", "203.0.113.7/32"), false);
  assert.equal(ok("203.0.113.8", "203.0.113.0/31"), false);
  assert.equal(ok("203.0.113.1", "203.0.113.0/31"), true);
  assert.equal(ok("1.2.3.4", "0.0.0.0/0"), true);
  assert.equal(ok("2001:db8:0:0:0:0:0:1", "2001:DB8::1"), true, "IPv6 compares as numbers, not text");
  assert.equal(ok("2001:db8:85a3::8a2e:370:7334", "2001:db8::/32"), true);
  assert.equal(ok("2001:db9::1", "2001:db8::/32"), false);
  assert.equal(ok("::1", "::1"), true);
  assert.equal(ok("10.0.0.1", "2001:db8::/32, 10.0.0.1"), true, "a list, spaces allowed");
  assert.equal(ok("10.0.0.1", "::ffff:10.0.0.1/128"), false, "IPv4 never matches an IPv6 entry");
  for (const junk of ["10.0.0.0/33", "300.1.1.1", "10.0.0/8", "nonsense", "2001:db8:::1", "/8"]) assert.equal(ok("10.0.0.1", junk), false, junk);
  assert.equal(ok("local", "local"), true);
  assert.equal(ok("local", "127.0.0.1"), false);
});

// ---------- the chain ----------
test("the chain: the operator is role 'operator' with operator: true, a co-owner's exemptions at the app-wide cap and the ordinary cap of its own", async () => {
  const env = fresh();
  const OPA = actorOf({ email: OPER, uid: `uid-${OPER}`, role: "superadmin", operator: true });
  assert.deepEqual(OPA, { email: OPER, uid: `uid-${OPER}`, role: "operator", kind: "user", operator: true });
  const KEYS = C.chainKeys();
  const append = (actor, e) => C.appendAuditNow(actor, e, { db: env.db, keys: KEYS });
  const written = await append(OPA, { type: "settings.email", details: { fp: "…a1b2" } });
  assert.deepEqual(written.entries[0].actor, OPA);
  // at the app-wide cap: settings.* and audit.verified still go through; its sign-in and everything else do not
  const head = () => env.db.read(C.HEAD_DOC);
  env.seed(C.HEAD_DOC, { ...head(), dayCount: C.GLOBAL_DAILY_CAP });
  assert.equal((await append(OPA, { type: "settings.model", details: { enabled: false } })).entries.length, 1);
  assert.equal((await append(OPA, { type: "audit.verified", details: { ok: true } })).entries.length, 1);
  await assert.rejects(append(OPA, { type: "auth.sign_in", authTime: 1 }), (err) => err instanceof C.ChainError && err.status === 429);
  await assert.rejects(append(OPA, { type: "schedule.move" }), (err) => err instanceof C.ChainError && err.status === 429);
  // its own cap is the ordinary 1,000, exempt actions included (the owner's 3,000 is the owner's alone)
  env.seed(C.HEAD_DOC, { ...head(), dayCount: 10, dayActors: { [`uid-${OPER}`]: { n: C.ACTOR_DAILY_CAP, lastAuthTime: null } } });
  await assert.rejects(append(OPA, { type: "settings.email" }), (err) => err instanceof C.ChainError && err.status === 429);
  assertChainOk(env, "the operator's entries");
});

// ---------- guards ----------
test("the lock-screen sentence is the same on both sides, and only operator.ts writes system/operator", () => {
  assert.equal(S.OPERATOR_MISMATCH, OP.OPERATOR_MISMATCH);
  assert.equal(S.lockText({ accessCode: "operator_mismatch", ownershipMovedTo: null }), OP.OPERATOR_MISMATCH);
  const ROOT = fileURLToPath(new URL("../../", import.meta.url));
  const files = [];
  const walk = (p) => {
    for (const name of readdirSync(p)) {
      if (["node_modules", ".next", ".venv", "__pycache__"].includes(name)) continue;
      const f = join(p, name);
      if (statSync(f).isDirectory()) walk(f);
      else if (/\.(ts|tsx|mjs|py)$/.test(name) && !name.endsWith(".test.mjs")) files.push(f);
    }
  };
  for (const d of ["src", "api", "scheduler", "scripts"]) walk(join(ROOT, d));
  const writers = files
    .filter((f) => readFileSync(f, "utf8").split("\n").some((l) => /system\/operator|OPERATOR_DOC|pinRef\(\)/.test(l) && /\b(set|create|update|delete)\s*\(/.test(l)))
    .map((f) => relative(ROOT, f).split("\\").join("/"));
  assert.deepEqual(writers, ["src/lib/operator.ts"]);
});
