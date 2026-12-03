// node --test src/lib/round9-ownership.test.mjs — round 9 stream D (the meeting's ownership items), through the REAL
// route handlers on the in-memory Firestore with the fake server clock and synthetic people only:
//   - the 48-hour handoff: a new transfer waits 48 hours, the words say so, and a transfer already pending when the
//     window changed completes at the time it stored;
//   - co-owners: the App owner, after a fresh sign-in, marks up to 2 super admins (POST /api/owner/co-owners); they get
//     the owner-only routes except the transfer and choosing co-owners; /api/me says so on the full and the quick check;
//     the chain names them; their exemptions stop at their own daily cap;
//   - the guards on access changes: confirm first, never the last super admin, a co-owner only by the owner, logged.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Timestamp } from "firebase-admin/firestore";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const O = await import("./owner.ts");
const T = await import("./owner-text.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  transfer: await route("owner/transfer"),
  me: await route("me"),
  terms: await route("terms"),
  coOwners: await route("owner/co-owners"),
  access: await route("access"),
  system: await route("owner/system"),
  verify: await route("owner/audit/verify"),
  alert: await route("owner/audit/alert"),
  secrets: await route("settings/secrets"),
  signout: await route("access/signout"),
  purge: await route("terms/[termId]/purge"),
};
const CO = await import("./co-owners.ts");
const ST = await import("./store.ts");
const AC = await import("./audit-chain.ts");
const { chain, entriesAfter, seqOf } = await import("./chain-test.mjs");

const OWNER = fx.SUPER; // the App owner: system/owner, no row
const SA1 = "sa1@school.edu"; // super admins
const SA2 = "sa2@school.edu";
const SA3 = "sa3@school.edu";
const LEAD = fx.ERIN; // admin
const CAST = [OWNER, SA1, SA2, SA3, LEAD, fx.ED];

const T0 = Date.UTC(2026, 9, 26, 14, 0, 0); // Oct 26, 2026, 10:00 AM ET
const HOUR = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();
const staff = (role, extra = {}) => ({ role, name: null, download: true, addedBy: OWNER, addedAt: fx.past(10), updatedBy: OWNER, updatedAt: fx.past(10), ...extra });

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.clock.set(T0);
  O.forgetPending();
  forgetWorkspaces();
  for (const e of [SA1, SA2, SA3]) env.seed(`access/${e}`, staff("superadmin"));
  for (const e of CAST) {
    env.token(e); // signed in once: a Firebase account with a last sign-in
    forgetNoAccess(e);
  }
  return env;
}
const call = (mod, method, opts) => fx.call(mod, method, { path: "/api/x", ...opts }, env);

test("48-hour handoff: a new transfer takes effect 48 hours after it starts, and every sentence says 48", async () => {
  fresh();
  assert.equal(T.TRANSFER_WINDOW_HOURS, 48);
  assert.equal(O.TRANSFER_WINDOW_MS, 48 * HOUR);
  const r = await call(R.transfer, "POST", { email: OWNER, body: { action: "initiate", toEmail: LEAD, toEmailConfirm: LEAD } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.transfer.effectiveAt, iso(T0 + 48 * HOUR));
  assert.match(T.transferExplainer(LEAD), /automatically in 48 hours\./);
  assert.match(T.ownerPendingNote(LEAD, null), /when the 48-hour waiting time ends/);
  assert.match(T.systemCancelReason({ cancelledBy: "system:recipient_ineligible", to: LEAD }), /^when the 48 hours ended,/);
  // a day in, nothing has moved
  env.clock.set(T0 + 24 * HOUR + 1000);
  assert.equal((await call(R.terms, "GET", { email: fx.ED })).status, 200);
  assert.equal(env.db.read("system/owner").email, OWNER, "still the owner after 24 hours");
  // at 48 hours the next request by anyone completes it
  env.clock.set(T0 + 48 * HOUR + 1000);
  assert.equal((await call(R.terms, "GET", { email: fx.ED })).status, 200);
  const o = env.db.read("system/owner");
  assert.deepEqual([o.email, o.since.toMillis()], [LEAD, T0 + 48 * HOUR]);
});

test("48-hour handoff (round 9 review): the README and the code comments say the same window as the code", async () => {
  const { readFileSync } = await import("node:fs");
  const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
  assert.ok(readme.includes(`a ${T.TRANSFER_WINDOW_HOURS}-hour window`), "the README's feature table says the window");
  assert.ok(!readme.includes("24-hour window"), "no 24-hour handoff left in the README");
  for (const f of ["./clock.ts", "./types.ts"]) assert.ok(!readFileSync(new URL(f, import.meta.url), "utf8").includes("24-hour"), f);
});

test("48-hour handoff: a transfer pending from before the change keeps the effective time it stored (24 hours)", async () => {
  fresh();
  const before = T0 - 2 * HOUR; // started under the 24-hour window
  const effective = before + 24 * HOUR;
  const owner = env.db.read("system/owner");
  const transfer = {
    id: "tx24",
    status: "pending",
    from: { email: OWNER, uid: env.uidOf(OWNER) },
    to: { email: LEAD, uid: env.uidOf(LEAD) },
    ownerGen: owner.gen + 1,
    alsoRemove: [],
    initiatedAt: Timestamp.fromMillis(before),
    effectiveAt: Timestamp.fromMillis(effective),
    completedAt: null,
    cancelledAt: null,
    cancelledBy: null,
  };
  env.seed("system/owner_transfer", transfer);
  env.seed("system/owner", { ...owner, gen: owner.gen + 1, transferId: "tx24", pendingEffectiveAt: transfer.effectiveAt, pendingTo: transfer.to });
  const me = await call(R.me, "GET", { email: OWNER, path: "/api/me?lite=1" });
  assert.equal(me.json.ownerTransfer.effectiveAt, iso(effective), "the owner's countdown still ends at the stored time");
  env.clock.set(effective + 1000);
  assert.equal((await call(R.terms, "GET", { email: fx.ED })).status, 200);
  const o = env.db.read("system/owner");
  assert.deepEqual([o.email, o.since.toMillis()], [LEAD, effective], "completed at its own 24-hour mark, not 48");
});

// ---------- co-owners ----------
const mark = (email, coOwner = true, as = OWNER, extra = {}) => call(R.coOwners, "POST", { email: as, body: { email, coOwner }, ...extra });
const accessLog = (action) => env.db.list("access_log").filter((l) => l.action === action);

test("co-owners: the App owner marks up to 2 super admins after a fresh sign-in; each mark is one chain entry and one Access log row", async () => {
  fresh();
  const before = seqOf(env);
  const a = await mark(SA1);
  assert.equal(a.status, 200, a.text);
  assert.equal(a.json.people.find((p) => p.email === SA1).coOwner, true, "the answer is the Access list with the flag");
  assert.equal(a.json.people.find((p) => p.email === SA2).coOwner, undefined);
  assert.equal((await mark(SA2)).status, 200);
  const third = await mark(SA3);
  assert.deepEqual([third.status, third.json.error], [409, CO.tooManyCoOwners()]);
  assert.equal(env.db.read(`access/${SA3}`).coOwner, undefined, "the third is refused and nothing written");
  const added = entriesAfter(env, before).filter((e) => e.type === "access.co_owner_added");
  assert.deepEqual(added.map((e) => [e.target.email, e.details.coOwners, e.actor.email, e.actor.owner]), [[SA1, 1, OWNER, true], [SA2, 2, OWNER, true]]);
  assert.deepEqual(accessLog("co_owner_added").map((l) => [l.actor, l.email, l.role, l.coOwner]), [[OWNER, SA1, "superadmin", true], [OWNER, SA2, "superadmin", true]]);
  // marking again changes nothing and writes nothing
  const seq = seqOf(env);
  assert.equal((await mark(SA1)).status, 200);
  assert.equal(seqOf(env), seq);
  // clearing one makes room for the third
  const off = await mark(SA1, false);
  assert.equal(off.status, 200, off.text);
  assert.equal(env.db.read(`access/${SA1}`).coOwner, false);
  assert.deepEqual(accessLog("co_owner_removed").map((l) => [l.email, l.coOwner]), [[SA1, false]]);
  assert.equal(chain(env).at(-1).type, "access.co_owner_removed");
  assert.equal((await mark(SA3)).status, 200, "two again: SA2 and SA3");
});

test("co-owners: only the App owner chooses, with a sign-in at most 5 minutes old, and only a super admin who isn't receiving the app", async () => {
  fresh();
  assert.equal((await mark(SA1)).status, 200);
  for (const [who, as] of [["a co-owner", SA1], ["a plain super admin", SA2], ["an admin", LEAD]]) {
    const r = await mark(SA3, true, as);
    assert.deepEqual([r.status, r.json.error], [403, O.OWNER_ONLY], who);
  }
  const signedOut = await call(R.coOwners, "POST", { body: { email: SA2, coOwner: true } });
  assert.equal(signedOut.status, 401);
  const oldToken = env.token(OWNER, { authTime: Math.floor(T0 / 1000) - 600 }); // signed in 10 minutes ago
  const req = new Request("http://localhost/api/owner/co-owners", { method: "POST", headers: { authorization: oldToken, "content-type": "application/json" }, body: JSON.stringify({ email: SA2, coOwner: true }) });
  const res = await R.coOwners.POST(req, { params: Promise.resolve({}) });
  assert.deepEqual([res.status, (await res.json()).code], [401, "reauth_required"]);
  assert.deepEqual([(await mark(LEAD)).status, (await mark(LEAD)).json.error], [400, CO.notSuperAdmin(LEAD)], "an admin row");
  assert.equal((await mark(OWNER)).status, 400, "the owner needs no flag");
  assert.equal((await mark("nobody@school.edu")).status, 400, "no row");
  assert.equal((await call(R.coOwners, "POST", { email: OWNER, body: { email: SA2, coOwner: "yes" } })).status, 400);
  // the recipient of a pending transfer is frozen
  const t = await call(R.transfer, "POST", { email: OWNER, body: { action: "initiate", toEmail: SA2, toEmailConfirm: SA2 } });
  assert.equal(t.status, 201, t.text);
  const frozen = await mark(SA2);
  assert.deepEqual([frozen.status, frozen.json.error], [409, O.pendingRecipientMessage(SA2)]);
});

test("co-owners: /api/me says coOwner on the full and the quick check, the owner-only routes let them in except the handover, and the chain names them", async () => {
  fresh();
  assert.equal((await mark(SA1)).status, 200);
  for (const lite of [false, true]) {
    const path = lite ? "/api/me?lite=1" : "/api/me";
    const co = await call(R.me, "GET", { email: SA1, path });
    assert.deepEqual([co.json.role, co.json.owner, co.json.coOwner], ["superadmin", false, true], path);
    const sa = await call(R.me, "GET", { email: SA2, path });
    assert.deepEqual([sa.json.owner, sa.json.coOwner], [false, false], path);
    const owner = await call(R.me, "GET", { email: OWNER, path });
    assert.deepEqual([owner.json.owner, owner.json.coOwner], [true, false], path);
  }
  // shared with co-owners: System, the integrity check and its alert, the secrets; a plain super admin is refused
  for (const [what, mod, method, body] of [
    ["System", R.system, "GET"],
    ["the alert", R.alert, "GET"],
    ["the secrets", R.secrets, "GET"],
    ["Check now", R.verify, "POST", {}],
  ]) {
    const co = await call(mod, method, { email: SA1, body });
    assert.equal(co.status, 200, `${what} as a co-owner: ${co.text}`);
    const sa = await call(mod, method, { email: SA2, body });
    assert.deepEqual([sa.status, sa.json.error], [403, O.OWNER_POWERS_ONLY], `${what} as a plain super admin`);
  }
  const verified = chain(env).filter((e) => e.type === "audit.verified").at(-1);
  assert.deepEqual(verified.actor, { email: SA1, uid: env.uidOf(SA1), role: "superadmin", kind: "user", coOwner: true }, "the chain records the co-owner");
  // handing the app over stays the owner's
  const handover = await call(R.transfer, "POST", { email: SA1, body: { action: "initiate", toEmail: LEAD, toEmailConfirm: LEAD } });
  assert.deepEqual([handover.status, handover.json.error], [403, O.OWNER_ONLY]);
  // a cleared flag takes effect on the next request
  assert.equal((await mark(SA1, false)).status, 200);
  assert.equal((await call(R.system, "GET", { email: SA1 })).status, 403);
  assert.equal((await call(R.me, "GET", { email: SA1, path: "/api/me?lite=1" })).json.coOwner, false);
});

test("co-owners: the permanent delete and signing a super admin out are theirs too; the App owner and an address with no row stay the owner's", async () => {
  fresh();
  assert.equal((await mark(SA1)).status, 200);
  const purge = await call(R.purge, "POST", { email: SA1, params: { termId: "t9" }, body: { confirmName: "Fall 2028" } });
  assert.equal(purge.status, 200, purge.text);
  assert.equal((await call(R.purge, "POST", { email: SA2, params: { termId: "t9" }, body: { confirmName: "Fall 2028" } })).status, 403);
  const out = await call(R.signout, "POST", { email: SA1, body: { email: SA2 } });
  assert.equal(out.status, 200, out.text);
  const plain = await call(R.signout, "POST", { email: SA2, body: { email: SA3 } });
  assert.deepEqual([plain.status, plain.json.error], [403, "Only the App owner or a co-owner can sign a super admin out everywhere."]);
  const owner = await call(R.signout, "POST", { email: SA1, body: { email: OWNER } });
  assert.deepEqual([owner.status, owner.json.error], [403, "Only the App owner can sign the App owner out everywhere."]);
  assert.equal((await call(R.signout, "POST", { email: SA1, body: { email: "norow@school.edu" } })).status, 403);
});

test("co-owners: the owner's exemptions from the app-wide cap for settings.* and audit.verified, but their own 1,000 a day", async () => {
  fresh();
  const day = AC.chainDay(T0);
  const coActor = { email: SA1, uid: env.uidOf(SA1), role: "superadmin", kind: "user", coOwner: true };
  const plainActor = { email: SA2, uid: env.uidOf(SA2), role: "superadmin", kind: "user" };
  const seedHead = (dayCount, mine = 0) =>
    env.seed(AC.HEAD_DOC, { seq: 0, hash: AC.GENESIS_HASH, keyId: "", day, dayCount, dayActors: mine ? { [coActor.uid]: { n: mine, lastAuthTime: null } } : {}, deniedToday: 0 });
  seedHead(AC.GLOBAL_DAILY_CAP);
  await AC.appendAuditNow(coActor, { type: "audit.verified", details: { ok: true } });
  await AC.appendAuditNow(coActor, { type: "settings.model_key_saved", details: {} });
  await assert.rejects(AC.appendAuditNow(coActor, { type: "data.export", details: {} }), (e) => e.status === 429, "anything else waits for midnight");
  await assert.rejects(AC.appendAuditNow(plainActor, { type: "audit.verified", details: {} }), (e) => e.status === 429, "a plain super admin has no exemption");
  seedHead(10, AC.ACTOR_DAILY_CAP);
  await assert.rejects(AC.appendAuditNow(coActor, { type: "audit.verified", details: {} }), (e) => e.status === 429, "their own cap still holds");
});

// ---------- guards on access changes ----------
const change = (body, as = OWNER) => call(R.access, "POST", { email: as, body });

test("access guards: demoting or removing a super admin asks to confirm first (409 confirm_required, nothing written); confirmed, it is logged as such", async () => {
  fresh();
  const seq = seqOf(env);
  const logs = env.db.list("access_log").length;
  for (const body of [{ action: "update", email: SA1, role: "admin" }, { action: "remove", email: SA1 }]) {
    const r = await change(body);
    assert.deepEqual([r.status, r.json.code], [409, "confirm_required"], body.action);
    assert.equal(r.json.error, ST.confirmSuperAdminLoss(SA1, body.action === "remove" ? "remove" : "demote", false));
  }
  assert.equal(seqOf(env), seq, "no chain entry");
  assert.equal(env.db.list("access_log").length, logs, "no log row");
  assert.equal(env.db.read(`access/${SA1}`).role, "superadmin");
  const ok = await change({ action: "update", email: SA1, role: "admin", confirm: true });
  assert.equal(ok.status, 200, ok.text);
  const entry = chain(env).find((e) => e.type === "access.role_changed");
  assert.deepEqual([entry.details.before, entry.details.after, entry.details.confirmed], ["superadmin", "admin", true]);
  const row = env.db.list("access_log").find((l) => l.action === "update" && l.email === SA1);
  assert.equal(row.confirmed, true);
  // a role change that keeps super admin, or a download change, asks nothing
  assert.equal((await change({ action: "update", email: SA2, download: false })).status, 200);
  assert.equal((await change({ action: "update", email: LEAD, role: "editor" })).status, 200, "an admin is not guarded");
  // a coOwner in the body is never taken here
  const sneaky = await change({ action: "update", email: SA2, role: "superadmin", coOwner: true });
  assert.equal(sneaky.status, 400);
  assert.equal(env.db.read(`access/${SA2}`).coOwner, undefined);
});

test("access guards: the last super admin row can't be removed or demoted (the App owner doesn't count), confirmed or not", async () => {
  fresh();
  assert.equal((await change({ action: "remove", email: SA2, confirm: true })).status, 200);
  assert.equal((await change({ action: "remove", email: SA3, confirm: true })).status, 200);
  for (const body of [{ action: "remove", email: SA1, confirm: true }, { action: "update", email: SA1, role: "viewer", confirm: true }, { action: "remove", email: SA1 }]) {
    const r = await change(body);
    assert.deepEqual([r.status, r.json.error], [409, ST.LAST_SUPER_ADMIN(SA1)], JSON.stringify(body));
  }
  assert.equal(env.db.read(`access/${SA1}`).role, "superadmin");
  // a super admin row sign-in never honours (not .edu) is no second super admin
  env.seed("access/sa@example.com", staff("superadmin"));
  assert.equal((await change({ action: "remove", email: SA1, confirm: true })).status, 409);
  // another real one makes it possible again
  env.seed(`access/${SA2}`, staff("superadmin"));
  assert.equal((await change({ action: "remove", email: SA1, confirm: true })).status, 200);
});

test("access guards (round 9 review): a pending transfer's recipient, and its list to remove, don't count as another super admin", async () => {
  fresh();
  const initiate = (toEmail, alsoRemove = []) => call(R.transfer, "POST", { email: OWNER, body: { action: "initiate", toEmail, toEmailConfirm: toEmail, alsoRemove } });
  assert.equal((await change({ action: "remove", email: SA3, confirm: true })).status, 200);
  // SA1 and SA2 are the super admin rows; ownership goes to SA2, whose row goes when it completes
  const t = await initiate(SA2);
  assert.equal(t.status, 201, t.text);
  for (const body of [{ action: "remove", email: SA1, confirm: true }, { action: "update", email: SA1, role: "admin", confirm: true }]) {
    const r = await change(body);
    assert.deepEqual([r.status, r.json.error], [409, ST.LAST_SUPER_ADMIN_PENDING(SA1)], JSON.stringify(body));
  }
  assert.equal(env.db.read(`access/${SA1}`).role, "superadmin");
  // once it completes (48 hours), SA1 is still a super admin row
  env.clock.set(T0 + 48 * HOUR + 1000);
  assert.equal((await call(R.terms, "GET", { email: fx.ED })).status, 200);
  assert.equal(env.db.read("system/owner").email, SA2);
  assert.equal(env.db.read(`access/${SA1}`).role, "superadmin", "a super admin row is left");
});

test("transfer (round 9 review): its list to remove can't take the last super admin besides the recipient; to the only one, with no list, still starts", async () => {
  fresh();
  const initiate = (toEmail, alsoRemove = []) => call(R.transfer, "POST", { email: OWNER, body: { action: "initiate", toEmail, toEmailConfirm: toEmail, alsoRemove } });
  // SA1, SA2, SA3 are super admins: listing two of the three others besides the recipient leaves one
  const refused = await initiate(SA1, [SA2, SA3]);
  assert.deepEqual([refused.status, refused.json.error], [409, O.alsoRemoveLastSuper(SA2)]);
  assert.equal(env.db.read("system/owner").pendingTo ?? null, null, "nothing started");
  // an admin recipient with every super admin listed: refused too
  assert.equal((await initiate(LEAD, [SA1, SA2, SA3])).status, 409);
  const ok = await initiate(SA1, [SA2]);
  assert.equal(ok.status, 201, ok.text);
  assert.equal((await call(R.transfer, "POST", { email: OWNER, body: { action: "cancel", id: ok.json.transfer.id } })).status, 200);
  // the only super admin as recipient, nobody listed: allowed as before (the recipient becomes the App owner)
  for (const e of [SA2, SA3]) assert.equal((await change({ action: "remove", email: e, confirm: true })).status, 200);
  assert.equal((await initiate(SA1)).status, 201);
});

test("access guards: only the App owner demotes or removes a co-owner, and that clears the flag", async () => {
  fresh();
  assert.equal((await mark(SA1)).status, 200);
  for (const as of [SA2, SA1]) {
    const r = await change({ action: "update", email: SA1, role: "admin", confirm: true }, as);
    assert.deepEqual([r.status, r.json.error], [403, ST.CO_OWNER_OWNER_ONLY], as);
  }
  const ask = await change({ action: "update", email: SA1, role: "admin" });
  assert.deepEqual([ask.status, ask.json.error], [409, ST.confirmSuperAdminLoss(SA1, "demote", true)], "the owner is asked too, and told it is a co-owner");
  const ok = await change({ action: "update", email: SA1, role: "admin", confirm: true });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual([env.db.read(`access/${SA1}`).role, env.db.read(`access/${SA1}`).coOwner], ["admin", false]);
  const entry = chain(env).filter((e) => e.type === "access.role_changed").at(-1);
  assert.deepEqual([entry.details.confirmed, entry.details.coOwner], [true, true]);
  const row = env.db.list("access_log").find((l) => l.action === "update" && l.email === SA1);
  assert.deepEqual([row.confirmed, row.coOwner], [true, true]);
  // back to super admin (round 10, O1: confirmed): not a co-owner again until the owner says so
  assert.equal((await change({ action: "update", email: SA1, role: "superadmin", confirm: true })).status, 200);
  assert.equal((await call(R.me, "GET", { email: SA1, path: "/api/me?lite=1" })).json.coOwner, false);
  // a co-owner removed by the owner: the row and its flag go
  assert.equal((await mark(SA2)).status, 200);
  assert.equal((await change({ action: "remove", email: SA2, confirm: true })).status, 200);
  assert.equal(env.db.read(`access/${SA2}`), undefined);
  assert.equal(chain(env).filter((e) => e.type === "access.removed").at(-1).details.coOwner, true);
});

test("V5 (scripts/verify/co_owner_matrix.mjs): local only, a synthetic cast, every owner-only route against all four people", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../../scripts/verify/co_owner_matrix.mjs", import.meta.url), "utf8");
  assert.match(src, /refusing to run: the app and Auth must be local and FIRESTORE_EMULATOR_HOST must be set/);
  assert.match(src, /const WHO = \["owner", "coOwner", "superAdmin", "admin"\];/);
  for (const path of ["/api/owner/system", "/api/owner/audit/verify", "/api/owner/audit/alert", "/api/settings/secrets", "/purge", "/api/owner/transfer", "/api/owner/co-owners", "/restore", "/api/access/signout"]) {
    assert.ok(src.includes(path), path);
  }
  // what the table expects is what the routes answer here (owner, co-owner, super admin, admin)
  assert.match(src, /\["system", "GET", "\/api\/owner\/system", undefined, \["ok", "ok", 403, 403\]\]/);
  assert.match(src, /\["transfer \(cancel, none pending\)", "POST", "\/api\/owner\/transfer", \{ action: "cancel", id: "none" \}, \["ok", 403, 403, 403\]\]/);
  assert.match(src, /\["restore \(no such term\)", "POST", `\/api\/terms\/\$\{NO_TERM\}\/restore`, \{\}, \["ok", "ok", "ok", 403\]\]/);
  // synthetic addresses only (example.edu), plus the seeded owner
  for (const [, email] of src.matchAll(/email: "([^"]+)"/g)) assert.match(email, /@example\.edu$/, email);
});
