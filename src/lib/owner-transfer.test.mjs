// node --test src/lib/owner-transfer.test.mjs — round 6 §2.3 / §2.8 / §9: the ownership transfer state machine through
// the REAL route handlers on the in-memory Firestore with the fake server clock (env.clock). Initiate → the 24-hour
// cancel window → lazy, idempotent completion on the next request by anyone; what completion moves; the races of
// §9.1–9.4; the old owner afterwards; A → B → C. No real address anywhere (owner@example.edu, erin@school.edu,
// successor@example.edu are synthetic).
import assert from "node:assert/strict";
import { test } from "node:test";
import { Timestamp } from "firebase-admin/firestore";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { expiredMessage } = await import("./advisors.ts");
const { failWrites, meter } = await import("./chain-test.mjs");
const O = await import("./owner.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  transfer: await route("owner/transfer"),
  system: await route("owner/system"),
  me: await route("me"),
  access: await route("access"),
  terms: await route("terms"),
  term: await route("terms/[termId]"),
  version: await route("terms/[termId]/runs/[runId]/versions/[versionId]"),
  audit: await route("terms/[termId]/audit"),
  workspaces: await route("workspaces"),
  advisorTerm: await route("advisor/terms/[termId]"),
};

const A = fx.SUPER; // owner@example.edu: the App owner (system/owner, no row)
const B = fx.ERIN; // erin@school.edu: admin, owns ws1 (the recipient in most tests)
const C = "successor@example.edu"; // admin with a workspace of their own (A → B → C)
const ALT = "owner.alt@example.edu"; // the owner's other staff address (alsoRemove, D3)
const SA = "sa@example.edu"; // a stored super admin row (not the owner)
const ED = fx.ED; // ed@school.edu: editor in ws1 (a staff member who is nobody in the transfer)
const OUT = "nobody@example.edu"; // signed in, never added
const CAST = [A, B, C, ALT, SA, ED, OUT];

const T0 = Date.UTC(2026, 9, 22, 14, 0, 0); // Oct 22, 2026, 10:00 AM ET: the fake server clock at the start
const WINDOW = 48 * 60 * 60 * 1000; // the handoff window (round 9: 48 h, owner-text.ts TRANSFER_WINDOW_HOURS; was 24)
const S = 1000;
const DAY = 24 * 60 * 60 * 1000;

const staff = (role, extra = {}) => ({ role, name: null, download: true, addedBy: A, addedAt: fx.past(10), updatedBy: A, updatedAt: fx.past(10), ...extra });
const member = (role, by) => ({ role, invitedBy: by, createdAt: fx.past(5) });
const userDoc = (ids, personal) => ({ personalWorkspaceId: personal, workspaceIds: ids, createdAt: fx.past(5), updatedAt: fx.past(5) });
const termDoc = (name, year, workspaceId, extra = {}) => ({
  name,
  year,
  season: "Fall",
  status: "open",
  workspaceId,
  dataMode: "real",
  programsInScope: [],
  programs: [],
  createdBy: A,
  createdAt: Timestamp.fromMillis(Date.UTC(year - 1, 0, 1)),
  headRunId: null,
  latestDatasetId: null,
  runCounter: 0,
  settingsDefaults: {},
  savedMappings: [],
  finalRunId: null,
  deletedBy: null,
  deletedAt: null,
  ...extra,
});

/** A fresh world: the fixture, the owner's own workspace (wsO, a term with a run and a version), C's workspace, the
 *  other staff rows, every cast member signed in once (a Firebase account with lastSignInTime), and the per-instance
 *  memos cleared. `env.violations` collects any write after which system/owner is missing (never zero owners). */
function fresh() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  env.clock.set(T0);
  O.forgetPending();
  forgetWorkspaces();
  env.seed(`workspaces/ws1/members/${A}`, member("admin", B));
  env.seed("workspaces/wsO", { name: "owner's workspace", ownerEmail: A, createdAt: fx.past(90), createdBy: A });
  env.seed(`workspaces/wsO/members/${A}`, member("owner", A));
  env.seed(`users/${A}`, userDoc(["wsO", "ws1"], "wsO"));
  env.seed("terms/tO", termDoc("Owner Fall 2027", 2027, "wsO", { headRunId: "rO", runCounter: 1 }));
  env.seed("terms/tO/runs/rO", { ...env.db.read("terms/t1/runs/r1"), headVersionId: "vO" });
  env.seed("terms/tO/runs/rO/versions/vO", env.db.read("terms/t1/runs/r1/versions/v1"));
  env.seed(`access/${C}`, staff("admin"));
  env.seed("workspaces/wsC", { name: "successor's workspace", ownerEmail: C, createdAt: fx.past(30), createdBy: C });
  env.seed(`workspaces/wsC/members/${C}`, member("owner", C));
  env.seed(`users/${C}`, userDoc(["wsC"], "wsC"));
  env.seed(`access/${ALT}`, staff("admin"));
  env.seed(`workspaces/ws1/members/${ALT}`, member("editor", B));
  env.seed(`users/${ALT}`, userDoc(["ws1"], null));
  env.seed(`access/${SA}`, staff("superadmin"));
  env.seed(`workspaces/ws1/members/${SA}`, member("admin", B));
  env.seed(`users/${SA}`, userDoc(["ws1"], null));
  for (const e of CAST) {
    env.token(e);
    forgetNoAccess(e);
  }
  env.violations = [];
  const write = env.db._write.bind(env.db);
  env.db._write = (path, op, data, opts) => {
    if (path === "system/owner" && op === "delete") env.violations.push(`delete ${path}`);
    write(path, op, data, opts);
    if (!env.db.docs.has("system/owner")) env.violations.push(`system/owner missing after ${op} ${path}`);
  };
  return env;
}

const call = (mod, method, opts, env) => fx.call(mod, method, { path: "/api/x", ...opts }, env);
const initiate = (env, to, extra = {}, from = A) => call(R.transfer, "POST", { email: from, body: { action: "initiate", toEmail: to, toEmailConfirm: to, ...extra } }, env);
const cancel = (env, id, who = A) => call(R.transfer, "POST", { email: who, body: { action: "cancel", id } }, env);
const me = (env, email, lite = false) => call(R.me, "GET", { email, path: lite ? "/api/me?lite=1" : "/api/me" }, env);
const chain = (env, type) => env.db.list("audit_chain").filter((e) => !type || e.type === type);
const ownerDoc = (env) => env.db.read("system/owner");
const transferDoc = (env) => env.db.read("system/owner_transfer");
const iso = (ms) => new Date(ms).toISOString();
const counted = async (env, fn) => {
  const r0 = env.db.reads;
  const w0 = env.db.writes;
  const out = await fn();
  return { out, reads: env.db.reads - r0, writes: env.db.writes - w0 };
};
/** Initiate A → B at T0 and move the clock to the effective time (+ `afterMs`). */
async function pendingAt(env, afterMs = S, to = B, extra = {}) {
  const r = await initiate(env, to, extra);
  assert.equal(r.status, 201, r.text);
  env.clock.set(T0 + WINDOW + afterMs);
  return r.json.transfer;
}
const noViolations = (env) => assert.deepEqual(env.violations, []);

// ---------- initiate and cancel ----------
test("initiate: the owner starts a 24-hour window; the transfer doc, the owner doc's pending fields, the chain entry, and who sees it", async () => {
  const env = fresh();
  const { out: r, reads, writes } = await counted(env, () => initiate(env, B));
  assert.equal(r.status, 201, r.text);
  const t = r.json.transfer;
  assert.equal(t.status, "pending");
  assert.equal(t.from, A);
  assert.equal(t.to, B);
  assert.equal(t.initiatedAt, iso(T0));
  assert.equal(t.effectiveAt, iso(T0 + WINDOW), "effectiveAt is initiatedAt + 24 h exactly, by the server clock");
  assert.match(t.id, /^[0-9a-f]{32}$/, "a 128-bit random id");
  const doc = transferDoc(env);
  assert.equal(doc.status, "pending");
  assert.deepEqual(doc.to, { email: B, uid: env.uidOf(B) });
  assert.deepEqual(doc.from, { email: A, uid: env.uidOf(A) });
  assert.equal(doc.effectiveAt.toMillis(), T0 + WINDOW);
  assert.deepEqual(doc.alsoRemove, []);
  const o = ownerDoc(env);
  assert.equal(o.email, A, "the owner is unchanged during the window");
  assert.equal(o.gen, 2, "gen moves on");
  assert.equal(o.transferId, t.id);
  assert.equal(o.pendingEffectiveAt.toMillis(), T0 + WINDOW);
  assert.deepEqual(o.pendingTo, { email: B, uid: env.uidOf(B) });
  assert.equal(doc.ownerGen, 2, "the transfer remembers the gen it expects at completion");
  const entries = chain(env, "owner.transfer_initiated");
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0].actor, { email: A, uid: env.uidOf(A), role: "superadmin", kind: "user", owner: true });
  assert.equal(entries[0].target.email, B);
  assert.equal(entries[0].details.effectiveAt, iso(T0 + WINDOW));
  // who sees the pending transfer: the owner and the recipient only
  const asOwner = await me(env, A);
  assert.equal(asOwner.json.owner, true);
  assert.equal(asOwner.json.ownerTransfer.to, B);
  assert.equal(asOwner.json.ownerTransfer.effectiveAt, iso(T0 + WINDOW));
  assert.equal(asOwner.json.ownerTransfer.serverNow, iso(T0));
  const asRecipient = await me(env, B);
  assert.equal(asRecipient.json.owner, false);
  assert.equal(asRecipient.json.ownerTransfer.from, A);
  const asRecipientLite = await me(env, B, true);
  assert.equal(asRecipientLite.json.ownerTransfer?.to, B, "the lite check tells the recipient too");
  assert.equal((await me(env, ED)).json.ownerTransfer, null, "other staff see nothing");
  assert.equal((await me(env, SA)).json.ownerTransfer, null, "a stored super admin sees nothing");
  const settingsOwner = await call(R.transfer, "GET", { email: A }, env);
  assert.equal(settingsOwner.json.transfer.status, "pending");
  assert.equal(settingsOwner.json.owner, true);
  const settingsRecipient = await call(R.transfer, "GET", { email: B }, env);
  assert.equal(settingsRecipient.json.transfer.id, t.id);
  assert.equal(settingsRecipient.json.owner, false);
  assert.equal((await call(R.transfer, "GET", { email: ED }, env)).status, 403);
  console.log(`measured: transfer initiate = ${reads} reads, ${writes} writes (owner doc, transfer doc, recipient row, chain head; transfer, owner, chain entry, head, the Access log row)`);
  // no mail-setup read any more: the app sends no transfer notice (2026-10-29)
  // + 1 write (round 6.1 fix 4): the Access log row, in the same transaction
  assert.ok(reads <= 7 && writes <= 5, `${reads} reads, ${writes} writes`);
  noViolations(env);
});

test("cancel: the initiating owner ends the window; the docs, the chain entry, and a new transfer can start", async () => {
  const env = fresh();
  const { id } = (await initiate(env, B)).json.transfer;
  env.clock.advance(5 * 60 * S);
  const { out: r, reads, writes } = await counted(env, () => cancel(env, id));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.transfer.status, "cancelled");
  assert.equal(r.json.transfer.cancelledAt, iso(T0 + 5 * 60 * S));
  assert.equal(r.json.transfer.cancelledBy, A);
  const o = ownerDoc(env);
  assert.equal(o.email, A);
  assert.equal(o.pendingEffectiveAt, null);
  assert.equal(o.pendingTo, null);
  assert.equal(o.gen, 3);
  assert.equal(chain(env, "owner.transfer_cancelled").length, 1);
  assert.equal(chain(env, "owner.transfer_cancelled")[0].details.by, "owner");
  assert.ok(env.db.read(`access/${B}`), "the recipient's row is untouched");
  assert.equal((await me(env, A)).json.ownerTransfer, null);
  assert.equal((await me(env, B)).json.ownerTransfer, null);
  // after a cancel the owner can transfer again (to anyone eligible)
  const again = await initiate(env, C);
  assert.equal(again.status, 201, again.text);
  assert.equal(transferDoc(env).to.email, C);
  console.log(`measured: transfer cancel = ${reads} reads, ${writes} writes (the owner's auth: missing row + owner doc; the transaction: owner, transfer, chain head; transfer, owner, chain entry, head, the Access log row)`);
  assert.ok(reads <= 5 && writes <= 5, `${reads} reads, ${writes} writes`); // round 6.1 fix 4: + the Access log row
  noViolations(env);
});

// ---------- lazy completion: every trigger ----------
test("completion (a): any staff request after the mark completes it (the instance that initiated knows, R6-20)", async () => {
  const env = fresh();
  const t = (await initiate(env, B)).json.transfer;
  await call(R.terms, "GET", { email: ED }, env); // PR Q: the editor's row is remembered after a first request, as after any
  const before = await counted(env, () => call(R.terms, "GET", { email: ED }, env)); // a staff request while nothing is due: measured below
  env.clock.set(T0 + WINDOW + S);
  const during = await counted(env, () => call(R.terms, "GET", { email: ED }, env));
  assert.equal(during.out.status, 200, during.out.text);
  const o = ownerDoc(env);
  assert.equal(o.email, B);
  assert.equal(o.uid, env.uidOf(B));
  assert.equal(o.since.toMillis(), T0 + WINDOW, "since is effectiveAt, not when the completion ran");
  assert.equal(o.gen, 3);
  assert.deepEqual(o.previous, { email: A, uid: env.uidOf(A) });
  assert.equal(o.transferId, t.id);
  assert.equal(o.pendingEffectiveAt, null);
  assert.equal(transferDoc(env).status, "completed");
  assert.equal(transferDoc(env).completedAt.toMillis(), T0 + WINDOW + S);
  const done = chain(env, "owner.transfer_completed");
  assert.equal(done.length, 1);
  assert.equal(done[0].details.trigger, ED, "the entry names who triggered it");
  assert.equal(done[0].details.lagMs, S);
  const after = await counted(env, () => call(R.terms, "GET", { email: ED }, env));
  assert.equal(after.out.status, 200);
  assert.equal(after.reads, before.reads, "once completed, a staff request costs what it did before");
  console.log(
    `measured: staff GET /api/terms = ${before.reads} reads / ${before.writes} writes while pending but not due; ${during.reads} reads / ${during.writes} writes on the request that completed the transfer (the difference is the completion: owner doc, transfer doc, rows, users, workspaces, chain head; then the writes); ${after.reads} reads afterwards`,
  );
  noViolations(env);
});

test("completion (a'): a transfer this instance never heard of is still completed by anyone with no row, and the owner's own requests never act after the mark", async () => {
  const env = fresh();
  await pendingAt(env);
  O.forgetPending(); // another server instance: it never read system/owner since the initiate
  const staffRequest = await call(R.terms, "GET", { email: ED }, env);
  assert.equal(staffRequest.status, 200);
  assert.equal(transferDoc(env).status, "pending", "a staff request on an instance that doesn't know pays nothing and completes nothing (R6-20)");
  const outsider = await me(env, OUT);
  assert.equal(outsider.json.role, null);
  assert.equal(transferDoc(env).status, "completed", "the first request that reads system/owner completes it");
  noViolations(env);
});

test("completion (b): an outsider's sign-in completes it", async () => {
  const env = fresh();
  await pendingAt(env);
  const r = await me(env, OUT);
  assert.equal(r.status, 200);
  assert.equal(r.json.role, null);
  assert.equal(r.json.accessCode, null);
  assert.equal(ownerDoc(env).email, B);
  assert.equal(chain(env, "owner.transfer_completed")[0].details.trigger, OUT);
  noViolations(env);
});

test("completion (c): the old owner's own sign-in completes it and is told where ownership went; old tokens 401; every later request says so", async () => {
  const env = fresh();
  await pendingAt(env);
  const revoked = [];
  const revoke = env.auth.revokeRefreshTokens;
  env.auth.revokeRefreshTokens = async (uid) => {
    revoked.push(uid);
    return revoke.call(env.auth, uid);
  };
  const oldToken = env.token(A);
  const r = await me(env, A);
  assert.equal(r.status, 200);
  assert.equal(r.json.role, null);
  assert.equal(r.json.owner, false);
  assert.equal(r.json.accessCode, "ownership_transferred");
  assert.deepEqual(r.json.ownershipMovedTo, { email: B, effectiveAt: iso(T0 + WINDOW) });
  assert.equal(ownerDoc(env).email, B);
  assert.deepEqual(revoked, [env.uidOf(A)], "the old owner's sessions are revoked once");
  // the token from before the completion is refused by Firebase (checkRevoked)
  const replay = new Request("http://localhost/api/me", { headers: { authorization: oldToken } });
  const replayed = await R.me.GET(replay, { params: Promise.resolve({}) });
  assert.equal(replayed.status, 401);
  // a fresh sign-in: no access, with the code, on /api/me and on every other route, also within the no-access memo
  const again = await me(env, A);
  assert.equal(again.json.role, null);
  assert.equal(again.json.accessCode, "ownership_transferred");
  for (const [mod, method, body] of [
    [R.access, "GET"],
    [R.terms, "GET"],
    [R.system, "GET"],
    [R.terms, "POST", { season: "Fall", year: 2029 }],
    [R.transfer, "POST", { action: "initiate", toEmail: C, toEmailConfirm: C }],
  ]) {
    const d = await call(mod, method, { email: A, body }, env);
    assert.equal(d.status, 403, d.text);
    assert.equal(d.json.code, "ownership_transferred", d.text);
    assert.equal(d.json.error, O.transferredMessage(B, T0 + WINDOW));
  }
  assert.equal(chain(env, "auth.sessions_revoked").length, 1);
  assert.equal(chain(env, "auth.sessions_revoked")[0].details.result, "revoked");
  noViolations(env);
});

test("completion (d): the recipient's sign-in completes it and continues as the new owner", async () => {
  const env = fresh();
  await pendingAt(env);
  const r = await me(env, B);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.role, "superadmin");
  assert.equal(r.json.owner, true);
  assert.equal(r.json.ownerTransfer, null);
  assert.equal(ownerDoc(env).email, B);
  assert.equal(env.db.read(`access/${B}`), undefined, "the new owner needs no row");
  assert.equal((await call(R.system, "GET", { email: B }, env)).status, 200, "owner-only routes open to the new owner");
  assert.equal(chain(env, "owner.transfer_completed")[0].details.trigger, B);
  noViolations(env);
});

test("completion (d'): on a server instance that never read the owner doc, the recipient's FIRST sign-in after the mark completes it, as the owner, with the inherited workspaces", async () => {
  const env = fresh();
  await pendingAt(env);
  O.forgetPending(); // another instance: it has never read system/owner since the initiate
  forgetWorkspaces(); // and holds no workspace list
  const r = await me(env, B);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.role, r.json.owner, r.json.ownerTransfer], ["superadmin", true, null], "the first call, not the second");
  assert.equal(transferDoc(env).status, "completed");
  assert.equal(ownerDoc(env).email, B);
  assert.deepEqual(r.json.workspaces.map((w) => [w.id, w.role]).sort(), [["ws1", "owner"], ["wsO", "owner"]], "the old owner's workspace is listed at once");
  noViolations(env);
});

test("after a completion this instance's workspace lists are fresh: the new owner sees the inherited workspace on the next call, not 30 s later", async () => {
  const env = fresh();
  const before = await me(env, B); // B's list is memoized for 30 s on this instance: [ws1]
  assert.deepEqual(before.json.workspaces.map((w) => w.id), ["ws1"]);
  await pendingAt(env);
  assert.equal((await call(R.terms, "GET", { email: ED }, env)).status, 200); // a staff request on this (warm) instance completes it
  assert.equal(transferDoc(env).status, "completed");
  const after = await me(env, B);
  assert.deepEqual(after.json.workspaces.map((w) => w.id).sort(), ["ws1", "wsO"]);
  noViolations(env);
});

test("completion (e): the old owner's own action after 24 h is refused with ownership_transferred, and the completion ran", async () => {
  const env = fresh();
  await pendingAt(env, 0); // exactly at the mark
  const r = await call(R.terms, "POST", { email: A, body: { season: "Fall", year: 2029, workspaceId: "wsO" } }, env);
  assert.equal(r.status, 403);
  assert.equal(r.json.code, "ownership_transferred");
  assert.equal(transferDoc(env).status, "completed");
  assert.equal(ownerDoc(env).email, B);
  assert.equal(env.db.list("terms").length, 6, "nothing was created");
  noViolations(env);
});

// ---------- what completion moves ----------
test("completion effects: rows, workspaces, revocation, chain entries, and the new owner reads everything the old one could", async () => {
  const env = fresh();
  const revoked = [];
  const revoke = env.auth.revokeRefreshTokens;
  env.auth.revokeRefreshTokens = async (uid) => {
    revoked.push(uid);
    return revoke.call(env.auth, uid);
  };
  const t = await pendingAt(env, S, B, { alsoRemove: [ALT] });
  env.seed(`access/${A}`, staff("superadmin")); // a leftover row for the owner's own address (a console edit): removed too
  env.seed("ask_prefs/" + B, { defaultTermId: "t1" });
  const r = await call(R.terms, "GET", { email: ED }, env);
  assert.equal(r.status, 200);
  // the owner doc
  const o = ownerDoc(env);
  assert.deepEqual(
    { email: o.email, uid: o.uid, googleSub: o.googleSub, gen: o.gen, transferId: o.transferId, previous: o.previous, since: o.since.toMillis() },
    { email: B, uid: env.uidOf(B), googleSub: `sub-${B}`, gen: 3, transferId: t.id, previous: { email: A, uid: env.uidOf(A) }, since: T0 + WINDOW },
  );
  // rows
  assert.equal(env.db.read(`access/${B}`), undefined, "access/{to} deleted");
  assert.equal(env.db.read(`access/${A}`), undefined, "access/{from} deleted");
  assert.equal(env.db.read(`access/${ALT}`), undefined, "every alsoRemove row deleted");
  assert.equal(env.db.read(`ask_prefs/${B}`), undefined, "what Ask remembered goes with the row (R5-52)");
  assert.ok(env.db.read(`access/${SA}`) && env.db.read(`access/${ED}`) && env.db.read(`access/${C}`), "nobody else is touched");
  // workspaces: the old owner's memberships go; what they owned is the new owner's; the rest is reachable as admin
  assert.equal(env.db.read(`workspaces/wsO/members/${A}`), undefined);
  assert.equal(env.db.read(`workspaces/ws1/members/${A}`), undefined);
  assert.equal(env.db.read("workspaces/wsO").ownerEmail, B);
  assert.equal(env.db.read(`workspaces/wsO/members/${B}`).role, "owner");
  assert.equal(env.db.read(`workspaces/ws1/members/${B}`).role, "owner", "B already owned ws1");
  assert.deepEqual([...env.db.read(`users/${B}`).workspaceIds].sort(), ["ws1", "wsO"]);
  assert.deepEqual(env.db.read(`users/${A}`).workspaceIds, []);
  assert.equal(env.db.read(`users/${A}`).personalWorkspaceId, null);
  // revocation: the old owner by uid, the alsoRemove address by lookup
  assert.deepEqual(revoked.sort(), [env.uidOf(A), env.uidOf(ALT)].sort());
  // chain entries
  const done = chain(env, "owner.transfer_completed");
  assert.equal(done.length, 1);
  assert.equal(done[0].actor.kind, "system");
  assert.deepEqual(
    { from: done[0].details.from, to: done[0].details.to, effectiveAt: done[0].details.effectiveAt, completedAt: done[0].details.completedAt, lagMs: done[0].details.lagMs, alsoRemove: done[0].details.alsoRemove },
    { from: A, to: B, effectiveAt: iso(T0 + WINDOW), completedAt: iso(T0 + WINDOW + S), lagMs: S, alsoRemove: [ALT] },
  );
  const removed = chain(env, "access.removed").map((e) => e.target.email).sort();
  assert.deepEqual(removed, [A, B, ALT].sort(), "access.removed per row");
  for (const e of chain(env, "access.removed")) assert.equal(e.details.via, "ownership_transfer");
  const revokedEntries = chain(env, "auth.sessions_revoked").map((e) => e.target.email).sort();
  assert.deepEqual(revokedEntries, [A, ALT].sort());
  const seqs = chain(env).map((e) => e.seq);
  assert.deepEqual(seqs, seqs.map((_, i) => i + 1), "the chain stays contiguous");
  // the new owner reads every term, version and history the old owner could, and lists both workspaces
  const terms = await call(R.terms, "GET", { email: B }, env);
  assert.equal(terms.status, 200, terms.text);
  assert.deepEqual(terms.json.terms.map((x) => x.id).sort(), ["t1", "t2", "tO", "tpast"]);
  assert.equal((await call(R.term, "GET", { email: B, params: { termId: "tO" } }, env)).status, 200);
  assert.equal((await call(R.version, "GET", { email: B, params: { termId: "tO", runId: "rO", versionId: "vO" } }, env)).status, 200);
  assert.equal((await call(R.audit, "GET", { email: B, params: { termId: "tO" } }, env)).status, 200);
  assert.equal((await call(R.version, "GET", { email: B, params: { termId: "t1", runId: "r1", versionId: "v1" } }, env)).status, 200);
  const ws = await call(R.workspaces, "GET", { email: B }, env);
  assert.deepEqual(ws.json.workspaces.map((w) => `${w.id}:${w.role}`).sort(), ["ws1:owner", "wsO:owner"]);
  assert.equal((await me(env, B)).json.owner, true);
  // the removed addresses: the former owner is told where ownership went; the other address gets plain no access
  assert.equal((await me(env, ALT)).json.role, null);
  assert.equal((await me(env, ALT)).json.accessCode, null);
  const alt = await call(R.terms, "GET", { email: ALT }, env);
  assert.equal(alt.status, 403);
  assert.equal(alt.json.code, "no_access");
  noViolations(env);
});

test("completion is idempotent: twice in a row and two at once leave one terminal status and one chain entry; never zero owners", async () => {
  const env = fresh();
  await pendingAt(env);
  const [a, b] = await Promise.all([call(R.terms, "GET", { email: ED }, env), me(env, OUT)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(transferDoc(env).status, "completed");
  assert.equal(chain(env, "owner.transfer_completed").length, 1);
  assert.equal(chain(env, "auth.sessions_revoked").length, 1);
  assert.equal(ownerDoc(env).gen, 3, "one completion, one gen step");
  assert.deepEqual(await O.completeTransferIfDue(), { kind: "noop" }, "running it again is a no-op");
  assert.equal(chain(env, "owner.transfer_completed").length, 1);
  assert.ok(env.db.aborts >= 0);
  noViolations(env);
});

test("§9.10a completion 2 days late: since is still the 48 h mark, lagMs says how late, and the old owner is refused", async () => {
  const env = fresh();
  await initiate(env, B);
  env.clock.set(T0 + WINDOW + 2 * DAY); // nothing touched the server for two days past the mark
  const r = await call(R.terms, "GET", { email: ED }, env);
  assert.equal(r.status, 200);
  const o = ownerDoc(env);
  assert.equal(o.email, B);
  assert.equal(o.since.toMillis(), T0 + WINDOW);
  const done = chain(env, "owner.transfer_completed")[0];
  assert.equal(done.details.lagMs, 2 * DAY);
  assert.equal(done.details.completedAt, iso(T0 + WINDOW + 2 * DAY));
  assert.equal(transferDoc(env).completedAt.toMillis(), T0 + WINDOW + 2 * DAY);
  const old = await call(R.access, "GET", { email: A }, env);
  assert.equal(old.status, 403);
  assert.equal(old.json.code, "ownership_transferred");
  noViolations(env);
});

test("A → B → C: Erin transfers on; the chain shows both steps in order and the owner doc's previous follows", async () => {
  const env = fresh();
  await pendingAt(env);
  assert.equal((await call(R.terms, "GET", { email: ED }, env)).status, 200);
  assert.equal(ownerDoc(env).email, B);
  // B (now the owner, with a fresh sign-in) hands it on to C
  const second = await initiate(env, C, {}, B);
  assert.equal(second.status, 201, second.text);
  assert.equal(transferDoc(env).from.email, B);
  env.clock.set(T0 + 2 * WINDOW + 2 * S);
  assert.equal((await call(R.terms, "GET", { email: ED }, env)).status, 200);
  const o = ownerDoc(env);
  assert.equal(o.email, C);
  assert.deepEqual(o.previous, { email: B, uid: env.uidOf(B) });
  assert.equal(o.since.toMillis(), T0 + 2 * WINDOW + S);
  assert.equal(o.gen, 5);
  const steps = chain(env, "owner.transfer_completed").map((e) => [e.details.from, e.details.to]);
  assert.deepEqual(steps, [
    [A, B],
    [B, C],
  ]);
  assert.ok(chain(env, "owner.transfer_completed")[0].seq < chain(env, "owner.transfer_completed")[1].seq);
  // C reads everything A and B could
  const terms = await call(R.terms, "GET", { email: C }, env);
  assert.deepEqual(terms.json.terms.map((x) => x.id).sort(), ["t1", "t2", "tO", "tpast"]);
  assert.equal(env.db.read("workspaces/ws1").ownerEmail, C);
  assert.equal(env.db.read("workspaces/wsO").ownerEmail, C);
  assert.equal(env.db.read("workspaces/wsC").ownerEmail, C);
  assert.equal(env.db.read(`workspaces/ws1/members/${B}`), undefined);
  assert.equal((await call(R.version, "GET", { email: C, params: { termId: "t1", runId: "r1", versionId: "v1" } }, env)).status, 200);
  // B is told where it went; A (two steps back) is a plain outsider now
  const b = await call(R.terms, "GET", { email: B }, env);
  assert.equal(b.json.code, "ownership_transferred");
  assert.equal(b.json.error, O.transferredMessage(C, T0 + 2 * WINDOW + S));
  const a = await call(R.terms, "GET", { email: A }, env);
  assert.equal(a.status, 403);
  assert.equal(a.json.code, "no_access");
  noViolations(env);
});

// ---------- the window ----------
test("§9.10b / §9.31 during the window: the recipient's row is frozen for every caller (409); other owner powers still work", async () => {
  const env = fresh();
  const { id } = (await initiate(env, B)).json.transfer;
  env.clock.advance(60 * S);
  const frozen = [
    [A, { action: "update", email: B, role: "viewer" }],
    [A, { action: "update", email: B, role: "admin", name: "Erin L" }],
    [A, { action: "update", email: B, download: false }],
    [A, { action: "remove", email: B }],
    [SA, { action: "update", email: B, role: "editor" }],
    [SA, { action: "remove", email: B }],
  ];
  for (const [who, body] of frozen) {
    const r = await call(R.access, "POST", { email: who, body }, env);
    assert.equal(r.status, 409, `${who} ${JSON.stringify(body)}: ${r.text}`);
    assert.equal(r.json.error, O.pendingRecipientMessage(B));
  }
  assert.equal(env.db.read(`access/${B}`).role, "admin");
  // a second transfer is refused
  const second = await initiate(env, C);
  assert.equal(second.status, 409);
  assert.equal(second.json.error, O.TRANSFER_PENDING);
  // other owner powers: add staff, change someone else, create a term, Settings › System, the integrity check
  assert.equal((await call(R.access, "POST", { email: A, body: { action: "add", email: "newstaff@example.edu", role: "editor" } }, env)).status, 201);
  assert.equal((await call(R.access, "POST", { email: A, body: { action: "update", email: ED, role: "viewer" } }, env)).status, 200);
  assert.equal((await call(R.terms, "POST", { email: A, body: { season: "Fall", year: 2029, workspaceId: "wsO" } }, env)).status, 201);
  assert.equal((await call(R.system, "GET", { email: A }, env)).status, 200);
  // only cancelling frees the row
  assert.equal((await cancel(env, id)).status, 200);
  assert.equal((await call(R.access, "POST", { email: A, body: { action: "remove", email: B } }, env)).status, 200);
  assert.equal(env.db.read(`access/${B}`), undefined);
  noViolations(env);
});

test("§9.19 replay: a second initiate and a second cancel are refused by the state machine", async () => {
  const env = fresh();
  const body = { action: "initiate", toEmail: B, toEmailConfirm: B };
  assert.equal((await call(R.transfer, "POST", { email: A, body }, env)).status, 201);
  const replay = await call(R.transfer, "POST", { email: A, body }, env);
  assert.equal(replay.status, 409);
  assert.equal(replay.json.error, O.TRANSFER_PENDING);
  const { id } = transferDoc(env);
  assert.equal((await cancel(env, id)).status, 200);
  const again = await cancel(env, id);
  assert.equal(again.status, 409);
  assert.equal(again.json.error, "No transfer is pending.");
  assert.equal(chain(env, "owner.transfer_initiated").length, 1);
  assert.equal(chain(env, "owner.transfer_cancelled").length, 1);
  noViolations(env);
});

test("cancel refusals: wrong id, the recipient, a stored super admin, an outsider, no transfer", async () => {
  const env = fresh();
  assert.equal((await cancel(env, "nosuch")).status, 409, "nothing pending");
  const { id } = (await initiate(env, B)).json.transfer;
  const wrong = await cancel(env, "0".repeat(32));
  assert.equal(wrong.status, 409);
  assert.match(wrong.json.error, /isn't the pending transfer/);
  for (const who of [B, SA]) {
    const r = await cancel(env, id, who);
    assert.equal(r.status, 403, `${who}: ${r.text}`);
    assert.equal(r.json.error, O.OWNER_ONLY);
  }
  const outsider = await cancel(env, id, OUT);
  assert.equal(outsider.status, 403);
  assert.equal(outsider.json.code, "no_access");
  const noToken = await R.transfer.POST(new Request("http://localhost/api/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "cancel", id }) }), { params: Promise.resolve({}) });
  assert.equal(noToken.status, 401);
  assert.equal(transferDoc(env).status, "pending", "still pending after every refusal");
  // §9.7 there is no accept: the recipient can't take it early, and the owner has no such action either
  const accept = await call(R.transfer, "POST", { email: B, body: { action: "accept", id } }, env);
  assert.equal(accept.status, 403);
  assert.equal(accept.json.error, O.OWNER_ONLY);
  const ownerAccept = await call(R.transfer, "POST", { email: A, body: { action: "accept", id } }, env);
  assert.equal(ownerAccept.status, 400);
  assert.match(ownerAccept.json.error, /"initiate" or "cancel"/);
  assert.equal(transferDoc(env).status, "pending");
  assert.equal(ownerDoc(env).email, A);
  assert.equal((await cancel(env, id)).status, 200);
  noViolations(env);
});

test("§9.29 the owner can't remove or demote themselves, and can't be given a row: there is nothing to act on, and no route deletes the owner doc", async () => {
  const env = fresh();
  const list = await call(R.access, "GET", { email: A }, env);
  assert.equal(list.json.owner.email, A, "the Access page shows the owner line, not a row");
  assert.ok(!list.json.people.some((p) => p.email === A));
  for (const body of [
    { action: "remove", email: A },
    { action: "update", email: A, role: "viewer" },
    { action: "update", email: A, download: false },
  ]) {
    const r = await call(R.access, "POST", { email: A, body }, env);
    assert.equal(r.status, 404, `${JSON.stringify(body)}: ${r.text}`);
    const sa = await call(R.access, "POST", { email: SA, body }, env);
    assert.equal(sa.status, 404, `${JSON.stringify(body)} by a super admin: ${sa.text}`);
  }
  const add = await call(R.access, "POST", { email: A, body: { action: "add", email: A, role: "admin" } }, env);
  assert.equal(add.status, 400);
  assert.match(add.json.error, /App owner/);
  assert.equal(env.db.read(`access/${A}`), undefined);
  assert.equal(ownerDoc(env).email, A);
  assert.equal((await me(env, A)).json.owner, true);
  noViolations(env);
});

test("§9.37 an advisor's end date is decided against the server clock, at the second: one second before it works, at it the access ended", async () => {
  const env = fresh();
  const ADV = "boundary@school.edu";
  const ends = T0 + 60 * 60 * S;
  env.seed(`access/${ADV}`, fx.advisorDoc(["BIDA"], { expiresAt: Timestamp.fromMillis(ends) }));
  env.token(ADV);
  forgetNoAccess(ADV);
  env.clock.set(ends - S);
  const before = await me(env, ADV, true);
  assert.equal(before.json.role, "advisor", before.text);
  assert.equal((await call(R.advisorTerm, "GET", { email: ADV, params: { termId: "t1" } }, env)).status, 200);
  env.clock.set(ends);
  const at = await me(env, ADV, true);
  assert.equal(at.json.role, null, "at the end date, to the second, the access has ended");
  assert.equal(at.json.advisorExpiredAt, new Date(ends).toISOString());
  const scoped = await call(R.advisorTerm, "GET", { email: ADV, params: { termId: "t1" } }, env);
  assert.equal(scoped.status, 403);
  assert.equal(scoped.json.code, "access_ended");
  assert.equal(scoped.json.error, expiredMessage(new Date(ends).toISOString()));
  // a client claiming an earlier time changes nothing (the body and headers carry no authority)
  const req = new Request("http://localhost/api/me?lite=1", { headers: { authorization: env.token(ADV), "x-client-now": iso(ends - 60 * S), date: new Date(ends - 60 * S).toUTCString() } });
  const res = await R.me.GET(req, { params: Promise.resolve({}) });
  assert.equal((await res.json()).role, null);
  // and the expiry is not remembered as "no access": every request keeps saying the date (R6-19)
  const again = await call(R.advisorTerm, "GET", { email: ADV, params: { termId: "t1" } }, env);
  assert.equal(again.json.code, "access_ended");
  noViolations(env);
});

// ---------- the races of §9.1–9.4 ----------
test("§9.1 two owner tabs initiate to different people at once: exactly one pending, the other 409", async () => {
  const env = fresh();
  const [x, y] = await Promise.all([initiate(env, B), initiate(env, C)]);
  assert.deepEqual([x.status, y.status].sort(), [201, 409], `${x.text} / ${y.text}`);
  const loser = x.status === 409 ? x : y;
  assert.equal(loser.json.error, O.TRANSFER_PENDING);
  assert.equal(transferDoc(env).status, "pending");
  assert.equal(transferDoc(env).to.email, x.status === 201 ? B : C);
  assert.equal(chain(env, "owner.transfer_initiated").length, 1);
  assert.equal(ownerDoc(env).gen, 2);
  assert.ok(env.db.aborts >= 1, "the loser's commit was refused and its callback re-run");
  // the same with Firestore's explicit abort: the first attempt is thrown away, another tab commits, the retry sees it
  const env2 = fresh();
  env2.db._abortOnce = async () => assert.equal((await initiate(env2, C)).status, 201);
  const retried = await initiate(env2, B);
  assert.equal(retried.status, 409);
  assert.equal(retried.json.error, O.TRANSFER_PENDING);
  assert.equal(transferDoc(env2).to.email, C);
  assert.equal(chain(env2, "owner.transfer_initiated").length, 1);
  noViolations(env);
  noViolations(env2);
});

test("§9.2 at the 24 h mark, one cancel and another request at once: one transaction wins, one terminal status, one chain entry", async () => {
  const env = fresh();
  const { id } = await pendingAt(env, 0);
  const [c, s] = await Promise.all([cancel(env, id), call(R.terms, "GET", { email: ED }, env)]);
  assert.equal(c.status, 409, c.text);
  assert.equal(c.json.error, O.tooLateMessage(T0 + WINDOW));
  assert.equal(s.status, 200);
  assert.equal(transferDoc(env).status, "completed");
  assert.equal(chain(env, "owner.transfer_completed").length, 1);
  assert.equal(chain(env, "owner.transfer_cancelled").length, 0);
  assert.equal(chain(env, "owner.transfer_refused_after_effective").length, 1, "the refused cancel is on the record");
  assert.equal(ownerDoc(env).email, B);
  assert.equal(ownerDoc(env).gen, 3);
  noViolations(env);
});

test("§9.2 (in the cancel's own transaction): the mark passes between the owner's check and the commit; the retry completes instead", async () => {
  const env = fresh();
  const { id } = (await initiate(env, B)).json.transfer;
  env.clock.set(T0 + WINDOW - S); // 23:59:59: the owner is still the owner when the request is checked
  env.db._abortOnce = async () => env.clock.set(T0 + WINDOW); // the commit is refused; by the retry it is 24:00:00
  const r = await cancel(env, id);
  assert.equal(r.status, 409, r.text);
  assert.equal(r.json.error, O.tooLateMessage(T0 + WINDOW));
  assert.equal(transferDoc(env).status, "completed");
  assert.equal(ownerDoc(env).email, B);
  assert.equal(chain(env, "owner.transfer_completed").length, 1);
  assert.equal(chain(env, "owner.transfer_completed")[0].details.trigger, A);
  assert.equal(chain(env, "owner.transfer_cancelled").length, 0);
  const [refused] = chain(env, "owner.transfer_refused_after_effective");
  assert.deepEqual(refused.details, { transferId: id, effectiveAt: iso(T0 + WINDOW) }, "recorded after the completion, by the old owner");
  assert.equal(refused.actor.email, A);
  assert.ok(refused.seq > chain(env, "owner.transfer_completed")[0].seq);
  noViolations(env);
});

test("§9.3 cancel at 23:59:59 wins; at 24:00:00 exactly it is too late and the transfer completes (server clock only)", async () => {
  const early = fresh();
  const { id } = (await initiate(early, B)).json.transfer;
  early.clock.set(T0 + WINDOW - S);
  const ok = await cancel(early, id);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(transferDoc(early).status, "cancelled");
  assert.equal(ownerDoc(early).email, A);
  const late = fresh();
  const t = (await initiate(late, B)).json.transfer;
  late.clock.set(T0 + WINDOW);
  const tooLate = await call(R.transfer, "POST", { email: A, body: { action: "cancel", id: t.id, now: iso(T0), serverNow: iso(T0), effectiveAt: iso(T0 + 2 * WINDOW) } }, late);
  assert.equal(tooLate.status, 409, tooLate.text);
  assert.equal(tooLate.json.error, O.tooLateMessage(T0 + WINDOW));
  assert.equal(transferDoc(late).status, "completed");
  assert.equal(ownerDoc(late).email, B);
  assert.equal(chain(early, "owner.transfer_refused_after_effective").length, 0, "a cancel in time is not a refusal");
  assert.deepEqual(chain(late, "owner.transfer_refused_after_effective").map((e) => e.details), [{ transferId: t.id, effectiveAt: iso(T0 + WINDOW) }]);
  noViolations(early);
  noViolations(late);
});

test("§9.8 client times in the body or headers change nothing: the server decides from its own clock", async () => {
  const env = fresh();
  const body = { action: "initiate", toEmail: B, toEmailConfirm: B, serverNow: iso(T0 - 10 * DAY), initiatedAt: iso(T0 - 10 * DAY), effectiveAt: iso(T0 - 9 * DAY), now: T0 - 10 * DAY };
  const req = new Request("http://localhost/api/x", {
    method: "POST",
    headers: { authorization: env.token(A), "content-type": "application/json", "x-server-now": iso(T0 - 10 * DAY), date: new Date(T0 - 10 * DAY).toUTCString() },
    body: JSON.stringify(body),
  });
  const res = await R.transfer.POST(req, { params: Promise.resolve({}) });
  const json = await res.json();
  assert.equal(res.status, 201, JSON.stringify(json));
  assert.equal(json.transfer.initiatedAt, iso(T0));
  assert.equal(json.transfer.effectiveAt, iso(T0 + WINDOW));
  assert.equal((await call(R.terms, "GET", { email: ED }, env)).status, 200);
  assert.equal(transferDoc(env).status, "pending", "a claimed past effective time completes nothing");
  env.clock.advance(60 * S);
  assert.equal((await cancel(env, json.transfer.id)).status, 200, "and the real window is still open");
  noViolations(env);
});

test("§9.4 break-glass during the window: the owner doc's gen moved on, so completion cancels it and the old owner stays owner", async () => {
  const env = fresh();
  const t = await pendingAt(env);
  env.seed("system/owner", { ...ownerDoc(env), gen: 50 }); // the reset script (or a console edit) rewrote the owner doc
  const r = await call(R.terms, "GET", { email: ED }, env);
  assert.equal(r.status, 200);
  const doc = transferDoc(env);
  assert.equal(doc.status, "cancelled");
  assert.equal(doc.cancelledBy, "system:owner_changed");
  assert.equal(doc.cancelledAt.toMillis(), T0 + WINDOW + S);
  const entry = chain(env, "owner.transfer_cancelled");
  assert.equal(entry.length, 1);
  assert.equal(entry[0].details.by, "system:owner_changed");
  assert.equal(entry[0].details.transferId, t.id);
  assert.equal(entry[0].actor.kind, "system");
  const o = ownerDoc(env);
  assert.equal(o.email, A);
  assert.equal(o.pendingEffectiveAt, null);
  assert.equal(o.gen, 51);
  assert.equal(chain(env, "owner.transfer_completed").length, 0);
  assert.ok(env.db.read(`access/${B}`), "the recipient keeps their row");
  assert.equal((await call(R.system, "GET", { email: A }, env)).status, 200, "the old owner is still the owner");
  assert.equal((await call(R.transfer, "GET", { email: A }, env)).json.transfer.cancelledBy, "system:owner_changed");
  noViolations(env);
});

test("§9.10c the recipient became ineligible by a console edit or an Auth deletion: completion cancels it, the owner is told, the old owner stays", async () => {
  const cases = [
    ["row removed", (env) => env.db.unseed(`access/${B}`)],
    ["row downgraded", (env) => env.seed(`access/${B}`, { ...env.db.read(`access/${B}`), role: "editor" })],
    ["row replaced by an advisor row", (env) => env.seed(`access/${B}`, fx.advisorDoc(["BIDA"]))],
    ["Auth account deleted", (env) => env.authUser(B, null)],
    ["Auth account re-created (a new uid)", (env) => env.recreateAccount(B)],
  ];
  for (const [name, breakIt] of cases) {
    const env = fresh();
    const t = await pendingAt(env);
    breakIt(env);
    const r = await call(R.terms, "GET", { email: ED }, env);
    assert.equal(r.status, 200, `${name}: ${r.text}`);
    const doc = transferDoc(env);
    assert.equal(doc.status, "cancelled", name);
    assert.equal(doc.cancelledBy, "system:recipient_ineligible", name);
    assert.equal(chain(env, "owner.transfer_cancelled").length, 1, name);
    assert.equal(chain(env, "owner.transfer_cancelled")[0].details.by, "system:recipient_ineligible", name);
    assert.equal(chain(env, "owner.transfer_completed").length, 0, name);
    assert.equal(ownerDoc(env).email, A, name);
    assert.equal(ownerDoc(env).pendingTo, null, name);
    const settings = await call(R.transfer, "GET", { email: A }, env);
    assert.equal(settings.status, 200, name);
    assert.equal(settings.json.transfer.id, t.id, name);
    assert.equal(settings.json.transfer.cancelledBy, "system:recipient_ineligible", name);
    assert.equal((await me(env, A)).json.owner, true, name);
    noViolations(env);
  }
});

test("the owner's request costs one owner-doc read on top of the missing row; staff pay nothing until the mark", async () => {
  const env = fresh();
  const lite = (email) => () => me(env, email, true); // the same route for everyone: only the auth cost differs
  // PR Q: staff rows are remembered by this instance after their first request (firebaseAdmin's auth cache); the owner
  // has no row and is never remembered
  for (const e of [ED, B]) await lite(e)();
  const staffIdle = await counted(env, lite(ED));
  const ownerIdle = await counted(env, lite(A));
  const staffTerms = await counted(env, () => call(R.terms, "GET", { email: ED }, env));
  const ownerTerms = await counted(env, () => call(R.terms, "GET", { email: A }, env));
  assert.equal(staffIdle.reads, 0, "staff: the access row, remembered");
  assert.equal(ownerIdle.reads, 2, "the owner: the (missing) row, then system/owner, never cached");
  await initiate(env, B);
  env.clock.advance(60 * S);
  // the moved clock is a new sign-in (test-firestore.mjs), which the auth cache answers from the row (review of
  // eb7414b): one request of each session first, so the counts below are the transfer's cost alone
  for (const e of [ED, B]) await lite(e)();
  const staffPending = await counted(env, lite(ED));
  const ownerPending = await counted(env, lite(A));
  const recipientPending = await counted(env, lite(B));
  assert.equal(staffPending.reads, staffIdle.reads, "staff pay 0 extra reads while a transfer is pending and not due");
  assert.equal(ownerPending.reads, ownerIdle.reads, "the owner's lite check reuses the owner doc it already read");
  assert.equal(recipientPending.reads, staffIdle.reads + 1, "the recipient's lite check reads the owner doc for the banner");
  env.clock.set(T0 + WINDOW + S);
  const completing = await counted(env, lite(ED));
  const staffAfter = await counted(env, lite(ED));
  assert.equal(staffAfter.reads, staffIdle.reads);
  assert.equal(transferDoc(env).status, "completed");
  console.log(
    `measured: GET /api/me?lite=1 as the owner = ${ownerIdle.reads} reads; as staff = ${staffIdle.reads} read; GET /api/terms as the owner = ${ownerTerms.reads} reads (two workspaces), as staff = ${staffTerms.reads} reads; staff lite while pending (not due) = ${staffPending.reads}; the recipient's lite while pending = ${recipientPending.reads}; the staff lite check that ran the completion = ${completing.reads} reads / ${completing.writes} writes (the completion itself: ${completing.reads - staffIdle.reads} reads, ${completing.writes - staffIdle.writes} writes, chain entries and the revoke entry included); staff afterwards = ${staffAfter.reads}`,
  );
  noViolations(env);
});

// ---------- round 6.1 fix 4: the hand-over in the visible Access log ----------
// Initiate, a cancel (the owner's or the system's) and the completion each write ONE access_log row in the transfer's
// own transaction: who (the owner's address, or "system"), when (the same server clock as the transfer record), the
// recipient as the person, and transfer {from, to, effectiveAt, cancelledBy?, transferId}. Never a uid or a token.
const transferRows = (env) => env.db.list("access_log").filter((e) => String(e.action).startsWith("ownership_transfer_"));
/** The row's whole shape: the addresses and the times, nothing that names an account or a session. */
function assertRowClean(env, row, what) {
  const text = JSON.stringify(row);
  for (const e of CAST) assert.ok(!text.includes(env.uidOf(e)), `${what}: no uid in the row: ${text}`);
  assert.ok(!/uid|sub-|bearer|test:/i.test(text), `${what}: nothing but the addresses and the times: ${text}`);
  assert.deepEqual(Object.keys(row).sort(), ["action", "actor", "email", "id", "previousRole", "role", "transfer", "ts"], what);
}
const rowView = (row) => ({ ts: row.ts.toMillis(), actor: row.actor, action: row.action, email: row.email, role: row.role, previousRole: row.previousRole, transfer: row.transfer });
const wroteTogether = (m, ...paths) => paths.every((p) => m.written.includes(p)) && m.written.some((p) => p.startsWith("access_log/"));

test("fix 4 (initiate): one Access log row, ownership_transfer_started, in the same commit as the transfer record; who, when and to whom; no uid; the Access page lists it", async () => {
  const env = fresh();
  const m = await meter(env, () => initiate(env, B));
  assert.equal(m.result.status, 201, m.result.text);
  const t = m.result.json.transfer;
  const rows = transferRows(env);
  assert.equal(rows.length, 1, "exactly one row");
  assert.deepEqual(rowView(rows[0]), { ts: T0, actor: A, action: "ownership_transfer_started", email: B, role: null, previousRole: null, transfer: { from: A, to: B, effectiveAt: iso(T0 + WINDOW), transferId: t.id } });
  assertRowClean(env, rows[0], "initiate");
  assert.ok(wroteTogether(m, "system/owner_transfer", "system/owner"), `one commit: ${m.written.join(", ")}`);
  assert.equal(m.writes, 5, "transfer, owner, chain entry, head, the row");
  // the Access page (the owner and super admins; the advisor log never shows these rows)
  const list = await call(R.access, "GET", { email: A }, env);
  const shown = list.json.log.find((l) => l.action === "ownership_transfer_started");
  assert.deepEqual([shown.email, shown.actor, shown.transfer, shown.ts], [B, A, { from: A, to: B, effectiveAt: iso(T0 + WINDOW), transferId: t.id }, iso(T0)]);
  assert.ok((await call(R.access, "GET", { email: SA }, env)).json.log.some((l) => l.action === "ownership_transfer_started"), "a stored super admin sees it too");
  // all or nothing: when the row can't be written, no transfer starts (the same transaction)
  const env2 = fresh();
  const restore = failWrites(env2, (p) => p.startsWith("access_log/"));
  let refused;
  try {
    refused = await initiate(env2, B);
  } finally {
    restore();
  }
  assert.equal(refused.status, 503, refused.text);
  assert.equal(transferDoc(env2), undefined, "nothing committed");
  assert.equal(ownerDoc(env2).pendingTo, null);
  assert.equal(chain(env2, "owner.transfer_initiated").length, 0);
  assert.equal(transferRows(env2).length, 0);
  noViolations(env);
  noViolations(env2);
});

test("fix 4 (cancel): one row, ownership_transfer_cancelled by the owner, in the cancel's own commit", async () => {
  const env = fresh();
  const { id } = (await initiate(env, B)).json.transfer;
  env.clock.advance(5 * 60 * S);
  const m = await meter(env, () => cancel(env, id));
  assert.equal(m.result.status, 200, m.result.text);
  const rows = transferRows(env).filter((r) => r.action === "ownership_transfer_cancelled");
  assert.equal(rows.length, 1, "exactly one cancel row");
  assert.deepEqual(rowView(rows[0]), {
    ts: T0 + 5 * 60 * S,
    actor: A,
    action: "ownership_transfer_cancelled",
    email: B,
    role: null,
    previousRole: null,
    transfer: { from: A, to: B, effectiveAt: iso(T0 + WINDOW), transferId: id, cancelledBy: A },
  });
  assertRowClean(env, rows[0], "cancel");
  assert.ok(wroteTogether(m, "system/owner_transfer", "system/owner"), `one commit: ${m.written.join(", ")}`);
  assert.equal(m.writes, 5, "transfer, owner, chain entry, head, the row");
  assert.deepEqual(
    transferRows(env).map((r) => r.action),
    ["ownership_transfer_started", "ownership_transfer_cancelled"],
    "the start row and the cancel row, nothing else",
  );
  noViolations(env);
});

test("fix 4 (completion): one row, ownership_transfer_completed by the system, in the completion's transaction; when the row can't be written nothing completes", async () => {
  const env = fresh();
  const t = await pendingAt(env);
  const m = await meter(env, () => call(R.terms, "GET", { email: ED }, env));
  assert.equal(m.result.status, 200, m.result.text);
  const rows = transferRows(env).filter((r) => r.action === "ownership_transfer_completed");
  assert.equal(rows.length, 1, "exactly one completion row");
  assert.deepEqual(rowView(rows[0]), { ts: T0 + WINDOW + S, actor: "system", action: "ownership_transfer_completed", email: B, role: null, previousRole: null, transfer: { from: A, to: B, effectiveAt: iso(T0 + WINDOW), transferId: t.id } });
  assertRowClean(env, rows[0], "completion");
  assert.ok(wroteTogether(m, "system/owner_transfer", "system/owner", `access/${B}`), `one commit: ${m.written.join(", ")}`);
  // the rows the completion deletes (the recipient's, alsoRemove) get no separate "Removed" row: this row and the
  // chain's access.removed entries record them
  assert.deepEqual(transferRows(env).map((r) => r.action), ["ownership_transfer_started", "ownership_transfer_completed"]);
  // all or nothing: a completion whose row can't be written commits nothing (the next request tries again)
  const env2 = fresh();
  await pendingAt(env2);
  const restore = failWrites(env2, (p) => p.startsWith("access_log/"));
  let refused;
  try {
    refused = await call(R.terms, "GET", { email: ED }, env2);
  } finally {
    restore();
  }
  assert.equal(refused.status, 503, refused.text);
  assert.equal(transferDoc(env2).status, "pending", "nothing committed");
  assert.equal(ownerDoc(env2).email, A);
  assert.ok(env.db.read(`access/${B}`) === undefined && env2.db.read(`access/${B}`), "the recipient's row went only where the completion committed");
  assert.equal(chain(env2, "owner.transfer_completed").length, 0);
  assert.equal((await call(R.terms, "GET", { email: ED }, env2)).status, 200, "the next request completes it");
  assert.equal(transferDoc(env2).status, "completed");
  assert.equal(transferRows(env2).filter((r) => r.action === "ownership_transfer_completed").length, 1);
  noViolations(env);
  noViolations(env2);
});

test("fix 4 (system cancel): at the 24-hour mark the recipient is no longer eligible, or ownership changed: one row each, actor system, saying why", async () => {
  const cases = [
    ["the recipient's row removed in the console", (env) => env.db.unseed(`access/${B}`), "system:recipient_ineligible"],
    ["the recipient's Google account deleted", (env) => env.authUser(B, null), "system:recipient_ineligible"],
    ["the owner record rewritten (break-glass or a console edit)", (env) => env.seed("system/owner", { ...ownerDoc(env), gen: 50 }), "system:owner_changed"],
  ];
  for (const [name, breakIt, why] of cases) {
    const env = fresh();
    const t = await pendingAt(env);
    breakIt(env);
    const m = await meter(env, () => call(R.terms, "GET", { email: ED }, env));
    assert.equal(m.result.status, 200, `${name}: ${m.result.text}`);
    const rows = transferRows(env).filter((r) => r.action === "ownership_transfer_cancelled");
    assert.equal(rows.length, 1, `${name}: exactly one cancel row`);
    assert.deepEqual(
      rowView(rows[0]),
      { ts: T0 + WINDOW + S, actor: "system", action: "ownership_transfer_cancelled", email: B, role: null, previousRole: null, transfer: { from: A, to: B, effectiveAt: iso(T0 + WINDOW), transferId: t.id, cancelledBy: why } },
      name,
    );
    assertRowClean(env, rows[0], name);
    assert.ok(wroteTogether(m, "system/owner_transfer", "system/owner"), `${name}: one commit: ${m.written.join(", ")}`);
    assert.deepEqual(transferRows(env).map((r) => r.action), ["ownership_transfer_started", "ownership_transfer_cancelled"], name);
    assert.equal(chain(env, "owner.transfer_cancelled")[0].details.by, why, name);
    noViolations(env);
  }
});

test("fix 4: a cancel at or after the mark writes no cancel row (the completion's row is the record), and a refused initiate or cancel writes none", async () => {
  const env = fresh();
  const { id } = await pendingAt(env, 0);
  const late = await cancel(env, id);
  assert.equal(late.status, 409, late.text);
  assert.deepEqual(transferRows(env).map((r) => r.action), ["ownership_transfer_started", "ownership_transfer_completed"]);
  // refusals: a second initiate while pending, a cancel by the recipient, a cancel of nothing
  const env2 = fresh();
  const { id: id2 } = (await initiate(env2, B)).json.transfer;
  for (const [what, fn] of [
    ["a second initiate", () => initiate(env2, C)],
    ["the recipient cancelling", () => cancel(env2, id2, B)],
    ["a wrong id", () => cancel(env2, "0".repeat(32))],
  ]) {
    const m = await meter(env2, fn);
    assert.ok(m.result.status === 409 || m.result.status === 403, `${what}: ${m.result.status}`);
    assert.deepEqual(m.written, [], `${what} wrote ${m.written.join(", ")}`);
  }
  assert.equal(transferRows(env2).length, 1);
  noViolations(env);
  noViolations(env2);
});
