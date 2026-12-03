// node --test src/lib/chain-fail-closed.test.mjs — round 6 §3.5 "Fail closed", §9.24 and §9.23, through the REAL route
// handlers on the in-memory Firestore. When the chain's head write throws Firestore's quota error (code 8,
// RESOURCE_EXHAUSTED), an edit, a workbook download, an access change and an email send all answer 503 with
// QUOTA_MESSAGE: nothing is committed, no file bytes go out (an email, logged after its result is known, is the one
// case where the message is already out: the 503 says so). A missing signing key refuses every logged action. The
// flood caps (§3.5): the 1,000th entry of an actor's day refuses the next action with FLOOD_MESSAGE and the writes
// stay bounded; the 5,000th entry of a day refuses everyone but the owner's sign-in; denied sign-ins past 200 a day
// are only counted (deniedToday).
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess, QUOTA_MESSAGE } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { forgetPending } = await import("./owner.ts");
const { ACTOR_DAILY_CAP, CHAIN_KEY_MISSING, DENIED_DAILY_CAP, FLOOD_MESSAGE, GENESIS_HASH, GLOBAL_DAILY_CAP, HEAD_DOC, chainDay } = await import("./audit-chain.ts");
const { assertUnchanged, chain, entriesAfter, failWrites, head, meter, seqOf, snapshot } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  me: await route("me"),
  versions: await route("terms/[termId]/runs/[runId]/versions"),
  access: await route("access"),
  file: await route("files/[id]"),
  advFile: await route("advisor/terms/[termId]/files/[program]"),
  advChanges: await route("advisor/terms/[termId]/changes"),
};

const ANN = "ann@school.edu";
const EDIE = "edie@school.edu";
const PAT = "pat@school.edu";
const t1 = { termId: "t1" };
const r1 = { termId: "t1", runId: "r1" };
const quota = () => Object.assign(new Error("8 RESOURCE_EXHAUSTED: Quota exceeded."), { code: 8 });

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true }));
  for (const e of [ANN, EDIE, PAT, fx.ERIN, fx.ED, fx.SUPER]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  forgetPending();
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const ok = (r, status = 200) => assert.equal(r.status, status, `${r.status} ${r.text.slice(0, 200)}`);
const lock = (email = fx.ERIN) => call(R.versions, "POST", { email, params: r1, body: { kind: "lock", baseVersionId: env.db.read("terms/t1/runs/r1").headVersionId, reason: "keep it", change: { student: "x00000001", course: "95-703" } } });
const download = (email = fx.ERIN) => call(R.file, "GET", { email, params: { id: "fbida" }, path: "/api/files/fbida" });
const isJson = (r) => r.json !== null;

// ---------- §3.5 / §9.24: the head write throws the quota error ----------
test("quota (code 8) on the head write: an edit, a workbook download, a file download and an access change answer 503, nothing committed, no bytes", async () => {
  fresh();
  const restore = failWrites(env, (p) => p === HEAD_DOC, quota());
  try {
    const before = snapshot(env);
    // an edit (staff) and a direct edit (advisor)
    let r = await lock();
    assert.equal(r.status, 503, r.text);
    assert.equal(r.json.error, QUOTA_MESSAGE);
    r = await call(R.advChanges, "POST", { email: EDIE, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons", baseVersionId: "v1" } });
    assert.equal(r.status, 503, r.text);
    assert.equal(r.json.error, QUOTA_MESSAGE);
    // a file download and the advisor workbook: 503 as JSON, never bytes
    r = await download();
    assert.equal(r.status, 503, r.text);
    assert.ok(isJson(r) && r.json.error === QUOTA_MESSAGE, "no bytes: a JSON refusal");
    r = await call(R.advFile, "GET", { email: ANN, params: { termId: "t1", program: "BIDA" } });
    assert.equal(r.status, 503, r.text);
    assert.ok(isJson(r) && r.json.error === QUOTA_MESSAGE);
    assert.ok(!r.text.includes("PK fake"), "no workbook bytes");
    // an access change: add, update and remove
    for (const body of [
      { action: "add", email: PAT, role: "admin" },
      { action: "update", email: fx.ED, role: "viewer" },
      { action: "remove", email: fx.ED },
    ]) {
      r = await call(R.access, "POST", { email: fx.SUPER, body });
      assert.equal(r.status, 503, `${body.action}: ${r.status} ${r.text}`);
      assert.equal(r.json.error, QUOTA_MESSAGE);
    }
    assert.ok(env.db.read(`access/${fx.ED}`), "Ed's row is as it was");
    assert.equal(env.db.read(`access/${PAT}`), undefined);
    // nothing landed anywhere, besides the hourly counters charged before the checks (round 5) and the owner's first
    // workspace (its own transaction, refused too: the chain is down for it as well)
    assertUnchanged(before, env, "quota on the head", (p) => p.startsWith("edit_rate/") || p.startsWith("advisor_download_rate/"));
    assert.equal(seqOf(env), 0);
    assert.equal(env.db.list("audit_chain").length, 0);
  } finally {
    restore();
  }
  // the same requests go through once the quota is back, each with its entry
  ok(await lock(), 201);
  ok(await download());
  ok(await call(R.access, "POST", { email: fx.SUPER, body: { action: "add", email: PAT, role: "admin" } }), 201);
  assert.ok(seqOf(env) >= 4, `${seqOf(env)} entries once writes work again`);
});

test("a missing AUDIT_HMAC_KEYS refuses every logged action (503, the reason in plain words) and nothing is written", async () => {
  fresh();
  const keys = process.env.AUDIT_HMAC_KEYS;
  delete process.env.AUDIT_HMAC_KEYS;
  try {
    const before = snapshot(env);
    for (const [what, fn] of [
      ["edit", () => lock()],
      ["download", () => download()],
      ["access add", () => call(R.access, "POST", { email: fx.SUPER, body: { action: "add", email: PAT, role: "admin" } })],
    ]) {
      const r = await fn();
      assert.equal(r.status, 503, `${what}: ${r.status} ${r.text}`);
      assert.equal(r.json.error, CHAIN_KEY_MISSING, what);
    }
    assertUnchanged(before, env, "no signing key");
  } finally {
    process.env.AUDIT_HMAC_KEYS = keys;
  }
  ok(await lock(), 201);
});

// ---------- §3.5 / §9.23: flood caps ----------
const today = () => chainDay(Date.now()); // the head's day is Eastern (round 6.1 fix 5)
const nearCap = (extra) => ({ seq: 998, hash: GENESIS_HASH, keyId: "t1", day: today(), dayCount: 998, dayActors: {}, deniedToday: 0, ...extra });

test("per actor: the 1,000th entry of the day is the last; the next download is refused with FLOOD_MESSAGE and the writes stay bounded; others carry on", async () => {
  fresh();
  const erinUid = `uid-${fx.ERIN}`;
  env.seed(HEAD_DOC, nearCap({ dayActors: { [erinUid]: { n: ACTOR_DAILY_CAP - 2, lastAuthTime: null } } }));
  ok(await download());
  ok(await download());
  assert.equal(head(env).dayActors[erinUid].n, ACTOR_DAILY_CAP);
  assert.equal(seqOf(env), 1000);
  // a loop of downloads: every one refused, no bytes, nothing written
  const m = await meter(env, async () => {
    const statuses = [];
    for (let i = 0; i < 25; i++) {
      const r = await download();
      statuses.push([r.status, r.json?.error, r.text.includes("PK fake")]);
    }
    return statuses;
  });
  assert.deepEqual(new Set(m.result.map((s) => JSON.stringify(s))), new Set([JSON.stringify([429, FLOOD_MESSAGE, false])]));
  assert.equal(m.writes, 0, "a refused action writes nothing: the writes stay bounded");
  assert.equal(m.written.length, 0);
  assert.equal(seqOf(env), 1000);
  // every logged action of that actor is refused, an edit included; nothing is committed
  const before = snapshot(env);
  const edit = await lock();
  assert.equal(edit.status, 429, edit.text);
  assert.equal(edit.json.error, FLOOD_MESSAGE);
  assertUnchanged(before, env, "an edit past the cap");
  // another person is not at their cap
  ok(await download(fx.ED));
  assert.equal(seqOf(env), 1001);
  assert.equal(FLOOD_MESSAGE, "You've reached today's activity limit; it resets at midnight Eastern time.");
});

test("global: past 5,000 entries in a day every logged action is refused except the owner's sign-in", async () => {
  fresh();
  // the owner already has a workspace (a first-ever visit would create one, which is a logged action and refused too)
  env.seed(`users/${fx.SUPER}`, { personalWorkspaceId: "ws0", workspaceIds: ["ws0"], createdAt: fx.past(100), updatedAt: fx.past(100) });
  env.seed("workspaces/ws0", { name: "owner's workspace", ownerEmail: fx.SUPER, createdAt: fx.past(100), createdBy: fx.SUPER });
  env.seed(`workspaces/ws0/members/${fx.SUPER}`, { role: "owner", invitedBy: fx.SUPER, createdAt: fx.past(100) });
  env.seed(HEAD_DOC, nearCap({ seq: GLOBAL_DAILY_CAP - 1, dayCount: GLOBAL_DAILY_CAP - 1 }));
  ok(await download());
  assert.equal(head(env).dayCount, GLOBAL_DAILY_CAP);
  const refused = await download(fx.ED);
  assert.equal(refused.status, 429, refused.text);
  assert.equal(refused.json.error, FLOOD_MESSAGE);
  const edit = await lock();
  assert.equal(edit.status, 429);
  // the owner's sign-in is exempt (its entry is still written), and reads keep working
  const since = seqOf(env);
  ok(await call(R.me, "GET", { email: fx.SUPER }));
  assert.deepEqual(entriesAfter(env, since).map((e) => [e.type, e.actor.owner]), [["auth.sign_in", true]]);
});

test("denied sign-ins: 200 individual entries a day, then only deniedToday counts (one head write, no entry)", async () => {
  fresh();
  env.seed(HEAD_DOC, nearCap({ seq: 10, dayCount: 10, deniedToday: DENIED_DAILY_CAP - 1 }));
  const outsider = (n) => `outsider${n}@school.edu`;
  forgetNoAccess(outsider(1));
  const last = await call(R.me, "GET", { email: outsider(1) });
  ok(last);
  assert.equal(last.json.role, null);
  assert.deepEqual([seqOf(env), head(env).deniedToday, chain(env).at(-1).type], [11, DENIED_DAILY_CAP, "auth.sign_in_denied"]);
  // past the cap: counted only, bounded writes (the audit_signin doc and the head)
  const m = await meter(env, async () => {
    for (let n = 2; n <= 6; n++) {
      forgetNoAccess(outsider(n));
      ok(await call(R.me, "GET", { email: outsider(n) }));
    }
  });
  assert.equal(seqOf(env), 11, "no entry past the cap");
  assert.equal(head(env).deniedToday, DENIED_DAILY_CAP + 5);
  assert.deepEqual([...new Set(m.written.map((p) => p.split("/")[0]))].sort(), ["audit_signin", "system"]);
  assert.equal(m.writes, 10, "two writes per denied sign-in past the cap: the per-address record and the counter");
});
