// node --test src/lib/advisor-revoke.test.mjs — round 4b (B1): removing an advisor, removing staff or lowering a staff
// role signs the person out everywhere (Admin SDK revokeRefreshTokens), so a token they already hold gets 401 on every
// route, /api/me included, not just a 403 from the row check. Calls the REAL route handlers against the in-memory
// Firestore and Auth of src/lib/test-firestore.mjs; the revoke is audited and never fails the access change.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { authErrorStatus, forgetNoAccess } = await import("./firebaseAdmin.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  me: await route("me"),
  advisor: await route("advisor"),
  term: await route("advisor/terms/[termId]"),
  access: await route("access"),
  advisors: await route("access/advisors"),
};

const ANN = "ann@school.edu";
const BOB = "bob@school.edu";
const WS2 = "ws2adv@school.edu";
const BOSS = "boss@school.edu";
const EMAILS = [ANN, BOB, WS2, BOSS, fx.ERIN, fx.ED, fx.SUPER];
const SIGNED_OUT = "Your sign-in expired. Please sign in again.";

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of EMAILS) forgetNoAccess(e);
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
/** A request with a token the person already holds (minted before the change), not a new sign-in. */
const held = (header, mod, method = "GET", opts = {}) => fx.call(mod, method, { ...opts, email: "held" }, { token: () => header });
/** The role the browser's periodic check (/api/me?lite=1) sees for a held token, or for a new sign-in. */
const roleHeld = async (header) => (await held(header, R.me, "GET", { path: "/api/me?lite=1" })).json.role;
const roleNow = async (email) => (await call(R.me, "GET", { email, path: "/api/me?lite=1" })).json.role;
const revokes = (email) => env.db.list("access_log").filter((e) => e.action === "sessions_revoked" && e.email === email);
const ymd = (days) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const t1 = { termId: "t1" };

test("a revoked ID token is 'sign in again' (401), like any bad sign-in; an Auth outage is not", () => {
  assert.equal(authErrorStatus({ code: "auth/id-token-revoked" }), 401);
  assert.equal(authErrorStatus({ code: "auth/internal-error" }), null);
});

test("removing an advisor signs them out: their old token is 401 on /api/me and advisor routes; re-added, a new sign-in works", async () => {
  fresh();
  const old = env.token(ANN);
  assert.equal(await roleHeld(old), "advisor");
  assert.equal((await held(old, R.term, "GET", { params: t1 })).status, 200);

  const rm = await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "remove", email: ANN } });
  assert.equal(rm.status, 200);
  assert.equal(env.db.read(`access/${ANN}`), undefined);
  const [entry] = revokes(ANN);
  assert.deepEqual(
    { actor: entry.actor, reason: entry.reason, result: entry.result, workspaceId: entry.workspaceId, role: entry.role, previousRole: entry.previousRole },
    { actor: fx.ERIN, reason: "advisor_removed", result: "revoked", workspaceId: "ws1", role: null, previousRole: "advisor" },
  );
  assert.ok(rm.json.log.some((l) => l.action === "sessions_revoked" && l.email === ANN), "the refreshed list shows it");

  for (const [mod, params] of [[R.me], [R.advisor], [R.term, t1]]) {
    const r = await held(old, mod, "GET", { params });
    assert.equal(r.status, 401);
    assert.equal(r.json.error, SIGNED_OUT);
  }
  // signing in again is allowed; it just has no access now (a 403, not a 401)
  assert.equal(await roleNow(ANN), null);
  assert.equal((await call(R.term, "GET", { email: ANN, params: t1 })).status, 403);

  const add = await call(R.advisors, "POST", {
    email: fx.ERIN,
    body: { action: "add", email: ANN, programs: ["BIDA"], terms: ["t1"], newestTermOnly: false, expiresYmd: ymd(30) },
  });
  assert.equal(add.status, 201);
  assert.equal(await roleNow(ANN), "advisor");
  assert.equal((await call(R.term, "GET", { email: ANN, params: t1 })).status, 200);
  assert.equal((await held(old, R.me)).status, 401, "the token from before the removal stays dead");
  assert.equal(revokes(ANN).length, 1, "adding back revokes nothing");
});

test("removing staff and lowering a role (admin → editor, super admin → admin) sign the person out", async () => {
  fresh();
  env.seed(`access/${BOSS}`, { role: "superadmin", name: null, addedBy: fx.SUPER, addedAt: fx.past(5), updatedBy: fx.SUPER, updatedAt: fx.past(5) });
  // round 9: the last super admin row can't be lowered (the App owner doesn't count), so BOSS isn't the only one
  env.seed("access/second-sa@school.edu", { role: "superadmin", name: null, addedBy: fx.SUPER, addedAt: fx.past(5), updatedBy: fx.SUPER, updatedAt: fx.past(5) });
  const erinOld = env.token(fx.ERIN);
  const bossOld = env.token(BOSS);

  const rm = await call(R.access, "POST", { email: fx.SUPER, body: { action: "remove", email: fx.ERIN } });
  assert.equal(rm.status, 200);
  const [removed] = revokes(fx.ERIN);
  assert.deepEqual(
    { actor: removed.actor, reason: removed.reason, result: removed.result, role: removed.role, previousRole: removed.previousRole, workspaceId: removed.workspaceId },
    { actor: fx.SUPER, reason: "removed", result: "revoked", role: null, previousRole: "admin", workspaceId: undefined },
  );
  assert.equal((await held(erinOld, R.me)).status, 401);
  assert.equal((await held(erinOld, R.advisors)).status, 401, "a staff route too, not the row check's 403");

  // round 9: lowering a super admin is confirmed first (the page asks; confirm: true sends it again)
  const down = await call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: BOSS, role: "admin", confirm: true } });
  assert.equal(down.status, 200);
  const [lowered] = revokes(BOSS);
  assert.deepEqual(
    { reason: lowered.reason, result: lowered.result, role: lowered.role, previousRole: lowered.previousRole },
    { reason: "downgraded", result: "revoked", role: "admin", previousRole: "superadmin" },
  );
  assert.equal((await held(bossOld, R.me)).status, 401);
  assert.equal(await roleNow(BOSS), "admin", "a new sign-in gets the new role");

  const again = env.token(BOSS);
  await call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: BOSS, role: "editor" } });
  assert.deepEqual(revokes(BOSS).map((e) => [e.previousRole, e.role]), [["superadmin", "admin"], ["admin", "editor"]]);
  assert.equal((await held(again, R.me)).status, 401);
});

test("an upgrade, a name change, an advisor extend and a staff-wins conversion leave sessions alone", async () => {
  fresh();
  const edOld = env.token(fx.ED);
  const annOld = env.token(ANN);
  const bobOld = env.token(BOB);
  assert.equal((await call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: fx.ED, role: "admin" } })).status, 200);
  assert.equal((await call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: fx.ED, role: "admin", name: "Ed" } })).status, 200);
  assert.equal(await roleHeld(edOld), "admin");
  const ext = await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "extend", email: ANN, expiresYmd: ymd(60) } });
  assert.equal(ext.status, 200);
  assert.equal((await held(annOld, R.term, "GET", { params: t1 })).status, 200);
  assert.equal((await call(R.access, "POST", { email: fx.SUPER, body: { action: "add", email: BOB, role: "editor" } })).status, 201);
  assert.equal(await roleHeld(bobOld), "editor");
  assert.equal(env.db.list("access_log").filter((e) => e.action === "sessions_revoked").length, 0);
});

test("someone who never signed in: logged 'no user', and the removal goes through", async () => {
  fresh(); // no token minted for BOB or ED: no Firebase account
  const rmAdvisor = await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "remove", email: BOB } });
  assert.equal(rmAdvisor.status, 200);
  assert.equal(env.db.read(`access/${BOB}`), undefined);
  assert.deepEqual(revokes(BOB).map((e) => [e.reason, e.result]), [["advisor_removed", "no user"]]);
  const rmStaff = await call(R.access, "POST", { email: fx.SUPER, body: { action: "remove", email: fx.ED } });
  assert.equal(rmStaff.status, 200);
  assert.equal(env.db.read(`access/${fx.ED}`), undefined);
  assert.deepEqual(revokes(fx.ED).map((e) => [e.reason, e.result]), [["removed", "no user"]]);
});

test("a failed revoke never fails the removal: logged 'failed' (no address in the server log), the row check still refuses", async () => {
  fresh();
  const annOld = env.token(ANN);
  const edOld = env.token(fx.ED);
  const { revokeRefreshTokens, getUserByEmail } = env.auth;
  const outage = async () => {
    throw Object.assign(new Error(`Auth is down for ${ANN} ${fx.ED}`), { code: "auth/internal-error" });
  };
  const logged = [];
  const consoleError = console.error;
  console.error = (...args) => logged.push(args.join(" "));
  try {
    env.auth.revokeRefreshTokens = outage;
    const rm = await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "remove", email: ANN } });
    assert.equal(rm.status, 200);
    env.auth.getUserByEmail = outage;
    const down = await call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: fx.ERIN, role: "editor" } });
    assert.equal(down.status, 200);
    const rmStaff = await call(R.access, "POST", { email: fx.SUPER, body: { action: "remove", email: fx.ED } });
    assert.equal(rmStaff.status, 200);
  } finally {
    Object.assign(env.auth, { revokeRefreshTokens, getUserByEmail });
    console.error = consoleError;
  }
  assert.equal(env.db.read(`access/${ANN}`), undefined);
  assert.equal(env.db.read(`access/${fx.ERIN}`).role, "editor");
  assert.equal(env.db.read(`access/${fx.ED}`), undefined);
  assert.deepEqual(revokes(ANN).map((e) => e.result), ["failed"]);
  assert.deepEqual(revokes(fx.ERIN).map((e) => [e.reason, e.result]), [["downgraded", "failed"]]);
  assert.deepEqual(revokes(fx.ED).map((e) => e.result), ["failed"]);
  assert.equal(logged.length, 3);
  assert.ok(logged.every((l) => l.startsWith("[api] ref ") && !l.includes(ANN) && !l.includes(fx.ED)), "type and stack only, never the message");
  // the token was not revoked, but the access row is gone: the next request is still refused
  assert.equal((await held(annOld, R.term, "GET", { params: t1 })).status, 403);
  assert.equal((await held(edOld, R.advisors)).status, 403);
});

test("sign-out entries: an advisor's in their workspace's advisor log; staff ones in the super admin's Access log only", async () => {
  fresh();
  for (const e of [ANN, WS2, fx.ED]) env.token(e);
  await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "remove", email: ANN } });
  await call(R.advisors, "POST", { email: fx.SUPER, body: { action: "remove", email: WS2 } });
  await call(R.access, "POST", { email: fx.SUPER, body: { action: "remove", email: fx.ED } });
  const shown = (log) => log.filter((l) => l.action === "sessions_revoked").map((l) => l.email).sort();

  const erin = await call(R.advisors, "GET", { email: fx.ERIN });
  assert.deepEqual(shown(erin.json.log), [ANN], "Erin's workspace only, and no staff entry");
  const superAdvisors = await call(R.advisors, "GET", { email: fx.SUPER });
  assert.deepEqual(shown(superAdvisors.json.log), [ANN, WS2], "every workspace, still no staff entry");
  const superAccess = await call(R.access, "GET", { email: fx.SUPER });
  assert.deepEqual(shown(superAccess.json.log), [ANN, fx.ED, WS2].sort(), "the Access log holds every entry");
  assert.equal((await call(R.access, "GET", { email: fx.ERIN })).status, 403, "the staff log is super admin only");
});

test("round 10 (A3, integration): an advisor signed out everywhere is in their workspace's advisor log; a staff sign-out is not", async () => {
  fresh();
  const signout = await route("access/signout");
  for (const e of [BOB, fx.ED]) env.token(e);
  const out = await call(signout, "POST", { email: fx.SUPER, body: { email: BOB } });
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal((await call(signout, "POST", { email: fx.SUPER, body: { email: fx.ED } })).status, 200);
  const signedOut = (log) => log.filter((l) => l.action === "sessions_revoked" && l.reason === "signed_out").map((l) => [l.email, l.workspaceId]);
  const erin = await call(R.advisors, "GET", { email: fx.ERIN });
  assert.deepEqual(signedOut(erin.json.log), [[BOB, "ws1"]], "Erin's advisor, and no staff entry");
  const superAccess = await call(R.access, "GET", { email: fx.SUPER });
  assert.ok(signedOut(superAccess.json.log).some(([e]) => e === fx.ED), "the staff one stays in the Access log");
});
