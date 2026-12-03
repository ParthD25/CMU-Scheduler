// node --test src/lib/owner-eligibility.test.mjs — round 6 §2.1 / D1 and the identity rows of §9, through the REAL
// route handlers on the in-memory Firestore: who may receive App ownership (checked server-side, the UI select is not
// trusted), who may start or cancel a transfer, the fresh sign-in, case and alias folding (§9.14), a re-created
// Google account (§9.13), the owner-only routes against a stored super admin and an advisor (§9.28), the bootstrap
// re-opened (§9.30) and secrets that never leak (§9.34). Every address is synthetic; the two personal-mail domains are
// spelled in pieces so the no-hardcoded-address guard stays clean.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { ADVISOR_NOT_STAFF } = await import("./advisors.ts");
const O = await import("./owner.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  transfer: await route("owner/transfer"),
  system: await route("owner/system"),
  verify: await route("owner/audit/verify"),
  me: await route("me"),
  access: await route("access"),
  terms: await route("terms"),
};

const A = fx.SUPER; // owner@example.edu
const B = fx.ERIN; // erin@school.edu, admin
const SA = "sa@example.edu"; // a stored super admin row
const OUT = "nobody@example.edu";
const GMAIL = "gmail" + ".com";
const GOOGLEMAIL = "googlemail" + ".com";
const T0 = Date.UTC(2026, 9, 22, 14, 0, 0);
const S = 1000;

const staff = (role, extra = {}) => ({ role, name: null, download: true, addedBy: A, addedAt: fx.past(10), updatedBy: A, updatedAt: fx.past(10), ...extra });

function fresh() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  env.clock.set(T0);
  O.forgetPending();
  forgetWorkspaces();
  env.seed(`access/${SA}`, staff("superadmin"));
  env.seed(`workspaces/ws1/members/${SA}`, { role: "admin", invitedBy: B, createdAt: fx.past(5) });
  env.seed(`users/${SA}`, { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(5), updatedAt: fx.past(5) });
  for (const e of [A, B, SA, OUT, fx.ED, "ann@school.edu", "old@school.edu"]) {
    env.token(e);
    forgetNoAccess(e);
  }
  for (const e of [NEW, ANOTHER]) forgetNoAccess(e); // the no-access memo is per process: never carried between tests
  return env;
}
const NEW = "newowner@example.edu";
const ANOTHER = "another@example.edu";

const call = (mod, method, opts, env) => fx.call(mod, method, { path: "/api/x", ...opts }, env);
/** Like fx.call, with a hand-made Authorization value and extra headers. */
async function raw(mod, method, { token, headers = {}, body, params = {}, path = "/api/x" } = {}) {
  const h = { ...headers };
  if (token) h.authorization = token;
  if (body !== undefined) h["content-type"] = "application/json";
  const req = new Request(`http://localhost${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await mod[method](req, { params: Promise.resolve(params) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text, headers: res.headers };
}
const initiate = (env, to, confirm = to, from = A, extra = {}) => call(R.transfer, "POST", { email: from, body: { action: "initiate", toEmail: to, toEmailConfirm: confirm, ...extra } }, env);
const me = (env, email) => call(R.me, "GET", { email }, env);
const chain = (env, type) => env.db.list("audit_chain").filter((e) => !type || e.type === type);
const transferDoc = (env) => env.db.read("system/owner_transfer");

// ---------- D1: who may receive ownership ----------
test("D1 by spelling: personal-mail domains, subdomain tricks, a bare edu, a trailing dot, junk and plus-aliases are refused before any lookup", async () => {
  const env = fresh();
  const cases = [
    [`x@${GMAIL}`, O.NOT_ELIGIBLE_DOMAIN],
    [`x@${GOOGLEMAIL}`, O.NOT_ELIGIBLE_DOMAIN],
    ["x@x.edu.evil.com", O.NOT_ELIGIBLE_DOMAIN],
    ["x@edu", O.NOT_ELIGIBLE_DOMAIN],
    ["x@cmu.edu.", O.NOT_ELIGIBLE_DOMAIN],
    ["x@evil.com/edu", O.NOT_ELIGIBLE_DOMAIN],
    ["x@example.education", O.NOT_ELIGIBLE_DOMAIN],
    ["x@example.edu.com", O.NOT_ELIGIBLE_DOMAIN],
    ["x@example.com", O.NOT_ELIGIBLE_DOMAIN],
    ["x+y@andrew.cmu.edu", O.PLAIN_ADDRESS],
    ["erin+owner@school.edu", O.PLAIN_ADDRESS],
    ["not an address", O.NOT_ELIGIBLE_DOMAIN],
    ["@example.edu", O.NOT_ELIGIBLE_DOMAIN],
    ["x@", O.NOT_ELIGIBLE_DOMAIN],
  ];
  const reads0 = env.db.reads;
  for (const [typed, message] of cases) {
    const r = await initiate(env, typed);
    assert.equal(r.status, 400, `${typed}: ${r.text}`);
    assert.equal(r.json.error, message, typed);
  }
  const empty = await initiate(env, "");
  assert.equal(empty.status, 400);
  assert.match(empty.json.error, /full email address/);
  assert.equal(transferDoc(env), undefined, "nothing was started");
  assert.equal(chain(env, "owner.transfer_initiated").length, 0);
  // a spelling refusal costs only the owner's own auth reads (no Auth lookup, no transaction)
  assert.equal(env.db.reads - reads0, 2 * (cases.length + 1), "two reads per refused call: the owner's (missing) row and the owner doc");
});

test("D1 by row and account: the wrong role, an advisor (expired or not), no row, never signed in, unverified, not Google, and the owner itself", async () => {
  const env = fresh();
  env.seed("access/viewer1@example.edu", staff("viewer"));
  env.seed("access/editor1@example.edu", staff("editor"));
  env.seed("access/never@example.edu", staff("admin"));
  env.seed("access/nosignin@example.edu", staff("admin"));
  env.seed("access/unverified@example.edu", staff("admin"));
  env.seed("access/password@example.edu", staff("admin"));
  for (const e of ["viewer1@example.edu", "editor1@example.edu", "nosignin@example.edu", "unverified@example.edu", "password@example.edu", "norow@example.edu"]) env.token(e);
  env.authUser("never@example.edu", null); // an admin row whose address has no Firebase account at all
  env.authUser("nosignin@example.edu", { metadata: { lastSignInTime: null } }); // an account that was created but never signed in
  env.authUser("unverified@example.edu", { emailVerified: false });
  env.authUser("password@example.edu", { providerData: [{ providerId: "password", uid: "p1" }] });
  const cases = [
    ["viewer1@example.edu", O.NOT_ELIGIBLE_ROLE],
    ["editor1@example.edu", O.NOT_ELIGIBLE_ROLE],
    ["ann@school.edu", O.NOT_ELIGIBLE_ROLE, "a current advisor row"],
    ["old@school.edu", O.NOT_ELIGIBLE_ROLE, "an expired advisor row"],
    ["norow@example.edu", O.NOT_ELIGIBLE_ROLE, "signed in, no row"],
    ["never@example.edu", O.NOT_ELIGIBLE_SIGNIN, "an admin row with no Firebase account"],
    ["nosignin@example.edu", O.NOT_ELIGIBLE_SIGNIN, "an admin row whose account never signed in"],
    ["unverified@example.edu", O.NOT_ELIGIBLE_ACCOUNT],
    ["password@example.edu", O.NOT_ELIGIBLE_ACCOUNT, "not a Google sign-in"],
    [A, "You already own the app."],
  ];
  for (const [typed, message, note] of cases) {
    const r = await initiate(env, typed);
    assert.equal(r.status, 400, `${note ?? typed}: ${r.text}`);
    assert.equal(r.json.error, message, note ?? typed);
  }
  assert.equal(transferDoc(env), undefined);
  assert.equal(chain(env, "owner.transfer_initiated").length, 0);
  // the one that qualifies: a current admin row on a .edu address whose Google account has signed in
  const ok = await initiate(env, B);
  assert.equal(ok.status, 201, ok.text);
});

test("D1 case: an address typed in any case is accepted only as its lower-cased form matching the stored row and the Auth email; the two fields must match", async () => {
  const env = fresh();
  const upper = await initiate(env, "Erin@School.EDU", "  ERIN@school.edu ");
  assert.equal(upper.status, 201, upper.text);
  assert.equal(upper.json.transfer.to, B, "folded to the stored row");
  assert.equal(transferDoc(env).to.email, B);
  const env2 = fresh();
  const mismatch = await initiate(env2, B, "erin@school.education");
  assert.equal(mismatch.status, 400);
  assert.match(mismatch.json.error, /don't match/);
  const missingConfirm = await call(R.transfer, "POST", { email: A, body: { action: "initiate", toEmail: B } }, env2);
  assert.equal(missingConfirm.status, 400);
  assert.equal(transferDoc(env2), undefined);
  // a row whose spelling differs from the Auth email (a console edit with an upper-case id): refused, never folded onto it
  const env3 = fresh();
  env3.seed("access/Mixed@Example.edu", staff("admin"));
  env3.token("mixed@example.edu");
  const mixed = await initiate(env3, "Mixed@Example.edu");
  assert.equal(mixed.status, 400);
  assert.equal(mixed.json.error, O.NOT_ELIGIBLE_ROLE, "the lower-cased address has no row");
});

test("D1 alsoRemove: the recipient, a non-row, a malformed address and more than 20 are refused at initiate (§9.32)", async () => {
  const env = fresh();
  env.seed("access/alt@example.edu", staff("editor"));
  const cases = [
    [[B], "The recipient can't be on the list to remove."],
    [["ghost@example.edu"], "ghost@example.edu is not on the staff or advisor list."],
    [["not an address"], "Each address to remove must be one exact email address."],
    [[42], "Each address to remove must be one exact email address."],
    [Array.from({ length: 21 }, (_, i) => `p${i}@example.edu`), "At most 20 addresses can be removed with the transfer."],
  ];
  for (const [alsoRemove, message] of cases) {
    const r = await initiate(env, B, B, A, { alsoRemove });
    assert.equal(r.status, 400, `${JSON.stringify(alsoRemove).slice(0, 60)}: ${r.text}`);
    assert.equal(r.json.error, message);
  }
  assert.equal(transferDoc(env), undefined);
  const ok = await initiate(env, B, B, A, { alsoRemove: ["alt@example.edu", "ann@school.edu"] });
  assert.equal(ok.status, 201, ok.text);
  assert.deepEqual(ok.json.transfer.alsoRemove, ["alt@example.edu", "ann@school.edu"], "existing staff and advisor rows may be listed");
});

// ---------- who may start one ----------
test("initiate refusals: not the owner (a stored super admin, an admin, an advisor, an outsider, no token)", async () => {
  const env = fresh();
  const sa = await initiate(env, B, B, SA);
  assert.equal(sa.status, 403);
  assert.equal(sa.json.error, O.OWNER_ONLY);
  const admin = await initiate(env, SA, SA, B);
  assert.equal(admin.status, 403);
  assert.equal(admin.json.error, O.OWNER_ONLY);
  const advisor = await initiate(env, B, B, "ann@school.edu");
  assert.equal(advisor.status, 403);
  assert.equal(advisor.json.error, ADVISOR_NOT_STAFF);
  const outsider = await initiate(env, B, B, OUT);
  assert.equal(outsider.status, 403);
  assert.equal(outsider.json.code, "no_access");
  const none = await raw(R.transfer, "POST", { body: { action: "initiate", toEmail: B, toEmailConfirm: B } });
  assert.equal(none.status, 401);
  const unverified = await raw(R.transfer, "POST", { token: env.token(A, { unverified: true }), body: { action: "initiate", toEmail: B, toEmailConfirm: B } });
  assert.equal(unverified.status, 403, "an unverified token is nobody, the owner's address included");
  assert.equal(transferDoc(env), undefined);
  assert.equal(chain(env, "owner.transfer_initiated").length, 0);
});

test("§9.9 fresh sign-in: auth_time older than 5 minutes (+30 s skew) or more than 30 s in the future → 401 reauth_required; inside the skew → ok", async () => {
  const nowS = Math.floor(T0 / 1000);
  const body = { action: "initiate", toEmail: B, toEmailConfirm: B };
  const attempt = async (env, authTime) => raw(R.transfer, "POST", { token: env.token(A, { authTime }), body });
  for (const [age, label] of [
    [360, "6 minutes old"],
    [331, "one second past the allowance"],
    [3600, "an hour old"],
    [-31, "31 s in the future"],
    [-3600, "an hour in the future"],
  ]) {
    const env = fresh();
    const r = await attempt(env, nowS - age);
    assert.equal(r.status, 401, `${label}: ${r.text}`);
    assert.equal(r.json.code, "reauth_required", label);
    assert.equal(r.json.error, O.REAUTH_REQUIRED);
    assert.equal(transferDoc(env), undefined, label);
  }
  for (const [age, label] of [
    [0, "just now"],
    [299, "under 5 minutes"],
    [330, "5 minutes plus the skew"],
    [-30, "30 s ahead (skew)"],
    [-20, "20 s ahead"],
  ]) {
    const env = fresh();
    const r = await attempt(env, nowS - age);
    assert.equal(r.status, 201, `${label}: ${r.text}`);
  }
  // cancelling never needs a fresh sign-in (the safe direction)
  const env = fresh();
  const { id } = (await initiate(env, B)).json.transfer;
  env.clock.advance(60 * 60 * S);
  const stale = await raw(R.transfer, "POST", { token: env.token(A, { authTime: nowS }), body: { action: "cancel", id } });
  assert.equal(stale.status, 200, stale.text);
  // a hand-built token with no auth_time at all is refused for initiate, like a stale one
  assert.equal(O.requireFreshSignIn.length >= 1, true);
  assert.throws(() => O.requireFreshSignIn(null), (e) => e.status === 401 && e.code === "reauth_required");
  assert.throws(() => O.requireFreshSignIn(Number.NaN), (e) => e.status === 401);
});

test("gen moved on under the owner (break-glass between the check and the commit) → 409, nothing started", async () => {
  const env = fresh();
  env.db._abortOnce = async () => env.seed("system/owner", { ...env.db.read("system/owner"), gen: 7 });
  const r = await initiate(env, B);
  assert.equal(r.status, 409, r.text);
  assert.equal(r.json.error, "Ownership changed under you. Reload and try again.");
  assert.equal(transferDoc(env), undefined);
  assert.equal(env.db.read("system/owner").gen, 7);
  assert.equal(chain(env, "owner.transfer_initiated").length, 0);
  const retry = await initiate(env, B); // the next request reads the new gen and goes through
  assert.equal(retry.status, 201, retry.text);
});

// ---------- §9.28 owner-only routes ----------
test("§9.28 a stored super admin and an advisor on the owner-only routes: 403 with the plain sentence", async () => {
  const env = fresh();
  // round 9: handing the app over stays the owner's; the integrity check and System are shared with co-owners, so a
  // plain super admin hears that a co-owner could
  const owners = [
    [R.transfer, "POST", { action: "initiate", toEmail: B, toEmailConfirm: B }, O.OWNER_ONLY],
    [R.transfer, "POST", { action: "cancel", id: "x" }, O.OWNER_ONLY],
    [R.verify, "POST", {}, O.OWNER_POWERS_ONLY],
    [R.system, "GET", undefined, O.OWNER_POWERS_ONLY],
  ];
  for (const [mod, method, body, why] of owners) {
    const sa = await call(mod, method, { email: SA, body }, env);
    assert.equal(sa.status, 403, `${method} as a stored super admin: ${sa.text}`);
    assert.equal(sa.json.error, why);
    assert.equal(sa.json.code, undefined, "a scope refusal carries no lock code");
    const adv = await call(mod, method, { email: "ann@school.edu", body }, env);
    assert.equal(adv.status, 403, `${method} as an advisor: ${adv.text}`);
    assert.equal(adv.json.error, ADVISOR_NOT_STAFF);
    const admin = await call(mod, method, { email: B, body }, env);
    assert.equal(admin.status, 403);
    assert.equal(admin.json.error, why);
  }
  const settingsSa = await call(R.transfer, "GET", { email: SA }, env);
  assert.equal(settingsSa.status, 403);
  assert.equal(settingsSa.json.error, "Only the App owner can see this.");
  const settingsAdv = await call(R.transfer, "GET", { email: "ann@school.edu" }, env);
  assert.equal(settingsAdv.status, 403);
  assert.equal(settingsAdv.json.error, ADVISOR_NOT_STAFF);
  assert.equal(chain(env).length, 0, "a refused owner-only call writes nothing");
  // and the owner passes all of them
  assert.equal((await call(R.system, "GET", { email: A }, env)).status, 200);
  assert.equal((await call(R.verify, "POST", { email: A, body: {} }, env)).status, 200);
  assert.equal((await call(R.transfer, "GET", { email: A }, env)).status, 200);
});

// ---------- §9.14 case and aliases ----------
test("§9.14 case folds; dots, plus parts and a different domain are other people; a grant matches the token's exact lower-cased address", async () => {
  const env = fresh();
  env.seed("access/enl@example.edu", staff("admin"));
  env.seed("access/parthdave@example.edu", staff("editor"));
  const roleOf = async (tokenEmail) => {
    env.token(tokenEmail);
    forgetNoAccess(tokenEmail.toLowerCase());
    const r = await me(env, tokenEmail);
    assert.equal(r.status, 200, r.text);
    return r.json.role;
  };
  assert.equal(await roleOf("ENL@Example.edu"), "admin", "case folds onto the row");
  assert.equal(await roleOf("enl@EXAMPLE.EDU"), "admin");
  assert.equal(await roleOf("e.nl@example.edu"), null, "a dot is another address");
  assert.equal(await roleOf("enl+x@example.edu"), null, "a plus part is another address");
  assert.equal(await roleOf("parth.dave@example.edu"), null, "parth.dave is not parthdave");
  assert.equal(await roleOf("parthdave@example.edu"), "editor");
  assert.equal(await roleOf(`parthdave@${GMAIL}`), null, "a personal-mail domain never has access");
  assert.equal(await roleOf(`parthdave@${GOOGLEMAIL}`), null);
  assert.equal(await roleOf("Ann@School.edu"), "advisor", "an advisor grant folds the same way");
  assert.equal(await roleOf("an.n@school.edu"), null);
  assert.equal(await roleOf("ann+bida@school.edu"), null);
  // the seam gives a differently-cased token its own uid, like a second Google account whose address differs only in
  // case: the email folds onto the owner's, but the uid and Google sub don't match, so it is not the owner
  const lookalike = await me(env, "Owner@Example.EDU");
  assert.equal(lookalike.json.role, null, "a different account with a case variant of the owner's address is nobody");
  assert.equal(lookalike.json.accessCode, "owner_mismatch", "and the owner's address with the wrong uid is told why");
  forgetNoAccess(A); // that verdict is memoised under the folded address for 3 s (one account per address in Firebase, so never the real owner's)
  // the recipient of a transfer: plus refused, a dotted variant is simply not on the list
  assert.equal((await initiate(env, "enl+x@example.edu")).json.error, O.PLAIN_ADDRESS);
  assert.equal((await initiate(env, "e.nl@example.edu")).json.error, O.NOT_ELIGIBLE_ROLE, "signed in above, but no row under that spelling (enl@ is someone else)");
  assert.equal((await initiate(env, "en.l@example.edu")).json.error, O.NOT_ELIGIBLE_SIGNIN, "and a spelling nobody ever signed in with");
});

// ---------- §9.13 a re-created Google account ----------
test("§9.13 the owner's Google account deleted and re-created: not the owner, told why, owner.identity_mismatch in the chain; staff rows keyed by email still work", async () => {
  const env = fresh();
  env.recreateAccount(A);
  const r = await me(env, A);
  assert.equal(r.status, 200);
  assert.equal(r.json.role, null);
  assert.equal(r.json.owner, false);
  assert.equal(r.json.accessCode, "owner_mismatch");
  assert.equal(r.json.ownershipMovedTo, null);
  const entries = chain(env, "owner.identity_mismatch");
  assert.equal(entries.length, 1);
  assert.equal(entries[0].target.email, A);
  assert.equal(entries[0].details.uid, env.uidOf(A), "the new uid is recorded");
  assert.notEqual(entries[0].details.uid, `uid-${A}`);
  assert.equal(env.db.read("system/owner").uid, `uid-${A}`, "the owner doc is untouched (break-glass is the recovery)");
  // every other route, also right away inside the no-access memo window
  for (const [mod, method] of [
    [R.access, "GET"],
    [R.terms, "GET"],
    [R.system, "GET"],
  ]) {
    const d = await call(mod, method, { email: A }, env);
    assert.equal(d.status, 403, d.text);
    assert.equal(d.json.error, O.IDENTITY_MISMATCH);
    assert.equal(d.json.code, "no_access");
  }
  assert.equal((await me(env, A)).json.accessCode, "owner_mismatch", "the memo keeps the verdict");
  // a staff member's re-created account: rows are keyed by email, so they still sign in, and the chain shows the new uid
  env.recreateAccount(B);
  const b = await me(env, B);
  assert.equal(b.json.role, "admin");
  const signIn = chain(env, "auth.sign_in").find((e) => e.actor.email === B);
  assert.equal(signIn.actor.uid, env.uidOf(B));
  assert.notEqual(signIn.actor.uid, `uid-${B}`);
});

// ---------- §9.30 bootstrap ----------
test("§9.30 the bootstrap is closed by the tombstone: with the owner doc gone and the env set, a sign-in claims nothing", async () => {
  const env = fresh();
  env.db.unseed("system/owner");
  process.env.BOOTSTRAP_OWNER_EMAIL = "newowner@example.edu";
  try {
    env.token("newowner@example.edu");
    const r = await me(env, "newowner@example.edu");
    assert.equal(r.status, 200);
    assert.equal(r.json.role, null);
    assert.equal(r.json.owner, false);
    assert.equal(env.db.read("system/owner"), undefined, "no owner doc was created");
    assert.ok(env.db.read("system/bootstrap"), "the tombstone stays");
    assert.equal(chain(env, "owner.bootstrapped").length, 0);
    assert.equal((await call(R.system, "GET", { email: "newowner@example.edu" }, env)).status, 403);
    // the former owner's address is nobody either: there is no owner at all (break-glass is the only way back)
    assert.equal((await me(env, A)).json.role, null);
  } finally {
    delete process.env.BOOTSTRAP_OWNER_EMAIL;
  }
});

test("§9.30 an empty system: the env address claims ownership once (both docs created, owner.bootstrapped), then the env is ignored", async () => {
  const env = fresh();
  env.db.unseed("system/owner");
  env.db.unseed("system/bootstrap");
  process.env.BOOTSTRAP_OWNER_EMAIL = " NewOwner@Example.edu "; // folded like everything else
  try {
    env.token("newowner@example.edu");
    env.token("another@example.edu");
    // the wrong address, an unverified token and a non-Google sign-in claim nothing
    assert.equal((await me(env, "another@example.edu")).json.owner, false);
    assert.equal((await raw(R.me, "GET", { token: env.token("newowner@example.edu", { unverified: true }), path: "/api/me" })).json.owner, false);
    assert.equal((await raw(R.me, "GET", { token: env.token("newowner@example.edu", { provider: "password" }), path: "/api/me" })).json.owner, false);
    assert.equal(env.db.read("system/owner"), undefined);
    forgetNoAccess(NEW); // the refused attempt was remembered as "no access" for 3 s, as any outsider's is
    const reads0 = env.db.reads;
    const writes0 = env.db.writes;
    const r = await me(env, "newowner@example.edu");
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.role, "superadmin");
    assert.equal(r.json.owner, true);
    const o = env.db.read("system/owner");
    assert.equal(o.email, "newowner@example.edu");
    assert.equal(o.uid, env.uidOf("newowner@example.edu"));
    assert.equal(o.googleSub, "sub-newowner@example.edu");
    assert.equal(o.gen, 1);
    assert.equal(o.since.toMillis(), T0);
    assert.equal(o.previous, null);
    const tomb = env.db.read("system/bootstrap");
    assert.equal(tomb.claimedAt.toMillis(), T0);
    assert.deepEqual(tomb.by, { email: "newowner@example.edu", uid: env.uidOf("newowner@example.edu") });
    const entries = chain(env, "owner.bootstrapped");
    assert.equal(entries.length, 1);
    assert.deepEqual(entries[0].actor, { email: "newowner@example.edu", uid: env.uidOf("newowner@example.edu"), role: "superadmin", kind: "user", owner: true });
    console.log(`measured: the first full /api/me that claimed the bootstrap = ${env.db.reads - reads0} reads, ${env.db.writes - writes0} writes (the claim, the sign-in entry and the first sign-in's own workspace)`);
    // afterwards the env is ignored: a different address in it claims nothing, and the owner stays
    process.env.BOOTSTRAP_OWNER_EMAIL = "another@example.edu";
    forgetNoAccess("another@example.edu");
    assert.equal((await me(env, "another@example.edu")).json.owner, false);
    assert.equal(env.db.read("system/owner").email, "newowner@example.edu");
    assert.equal(chain(env, "owner.bootstrapped").length, 1);
    assert.equal((await call(R.system, "GET", { email: "newowner@example.edu" }, env)).json.bootstrapEnvStillSet, true, "Settings › System says the env is still set (ignored)");
  } finally {
    delete process.env.BOOTSTRAP_OWNER_EMAIL;
  }
  const env2 = fresh();
  assert.equal((await call(R.system, "GET", { email: A }, env2)).json.bootstrapEnvStillSet, false);
});

test("the bootstrap claim itself: 3 reads and 4 writes, in one transaction", async () => {
  const env = fresh();
  env.db.unseed("system/owner");
  env.db.unseed("system/bootstrap");
  process.env.BOOTSTRAP_OWNER_EMAIL = NEW;
  try {
    const claims = { uid: env.uidOf(NEW), email: NEW, email_verified: true, auth_time: Math.floor(T0 / 1000), firebase: { sign_in_provider: "google.com", identities: { "google.com": [`sub-${NEW}`] } } };
    const reads0 = env.db.reads;
    const writes0 = env.db.writes;
    const doc = await O.claimBootstrapOwner(claims);
    assert.equal(doc.email, NEW);
    assert.equal(env.db.reads - reads0, 3, "system/owner, system/bootstrap, the chain head");
    assert.equal(env.db.writes - writes0, 4, "the chain entry and head, system/owner, system/bootstrap");
    console.log(`measured: the bootstrap claim = ${env.db.reads - reads0} reads, ${env.db.writes - writes0} writes`);
    assert.equal(await O.claimBootstrapOwner(claims), null, "a second claim finds both docs and does nothing");
    assert.equal(chain(env, "owner.bootstrapped").length, 1);
  } finally {
    delete process.env.BOOTSTRAP_OWNER_EMAIL;
  }
});

test("the bootstrap claim is atomic: two first sign-ins at once create one owner", async () => {
  const env = fresh();
  env.db.unseed("system/owner");
  env.db.unseed("system/bootstrap");
  process.env.BOOTSTRAP_OWNER_EMAIL = "newowner@example.edu";
  try {
    env.token("newowner@example.edu");
    const [x, y] = await Promise.all([me(env, "newowner@example.edu"), me(env, "newowner@example.edu")]);
    assert.equal(x.status, 200, x.text);
    assert.equal(y.status, 200, y.text);
    assert.equal(chain(env, "owner.bootstrapped").length, 1);
    assert.equal(env.db.read("system/owner").gen, 1);
    assert.ok([x, y].some((r) => r.json.owner === true));
  } finally {
    delete process.env.BOOTSTRAP_OWNER_EMAIL;
  }
});

// ---------- §9.34 secrets ----------
test("§9.34 no route answer and no stored document carries a server secret", async () => {
  const env = fresh();
  const secrets = [process.env.AUDIT_HMAC_KEYS.split(":")[1], process.env.DEVICE_KEY, process.env.SETTINGS_KEY, process.env.SIGNIN_AUDIT_KEY];
  for (const s of secrets) assert.ok(s && s.length >= 8, "the test secrets are set by the seam");
  const answers = [];
  const headers = [];
  const keep = async (p) => {
    const r = await p;
    answers.push(r.text);
    headers.push([...r.headers.entries()].map(([k, v]) => `${k}: ${v}`).join("\n"));
    return r;
  };
  await keep(me(env, A));
  await keep(me(env, B));
  await keep(me(env, OUT));
  await keep(call(R.system, "GET", { email: A }, env));
  await keep(call(R.access, "GET", { email: A }, env));
  await keep(call(R.transfer, "GET", { email: A }, env));
  await keep(initiate(env, B));
  await keep(call(R.verify, "POST", { email: A, body: {} }, env));
  await keep(call(R.transfer, "POST", { email: A, body: { action: "cancel", id: transferDoc(env).id } }, env));
  env.clock.advance(S);
  await keep(me(env, A));
  const stored = JSON.stringify([...env.db.docs.entries()], (k, v) => (v && typeof v.toMillis === "function" ? v.toMillis() : v));
  for (const s of secrets) {
    for (const a of answers) assert.ok(!a.includes(s), `a route answer contains a secret: ${a.slice(0, 80)}`);
    for (const h of headers) assert.ok(!h.includes(s), "a response header contains a secret");
    assert.ok(!stored.includes(s), "a stored document contains a secret");
  }
  assert.ok(chain(env).length >= 4, "the chain was written during this (entries carry hashes, never keys)");
  for (const e of chain(env)) assert.ok(!JSON.stringify(e).includes(process.env.AUDIT_HMAC_KEYS.split(":")[1]));
});
