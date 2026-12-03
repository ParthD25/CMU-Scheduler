// node --test src/lib/secrets.test.mjs — round 6 §4.1 / §4.3 "run it from the app": the model key stored encrypted in
// app_settings/secrets (AES-256-GCM with SETTINGS_KEY), write-only, owner only, a fresh sign-in for every write, a
// settings.* chain entry with the fingerprint only; the model key behind Ask; and the env vars that are gone. The
// sending account is gone with the app's email (2026-10-29). REAL route handlers on the in-memory Firestore; nothing is
// dialled (the model is a stand-in). 2026-11-14: the server's keys (GROQ_API_KEY, then ANTHROPIC_API_KEY), read here
// alone, and the On/Off switch that holds for them with no key saved.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess, QUOTA_MESSAGE } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { forgetPending, REAUTH_REQUIRED } = await import("./owner.ts");
const { HEAD_DOC } = await import("./audit-chain.ts");
const { ADVISOR_NOT_STAFF } = await import("./advisors.ts");
const S = await import("./secrets.ts");
const ST = await import("./system-text.ts");
const { assertChainOk, chain, entriesAfter, failWrites, meter, seqOf, snapshot, assertUnchanged } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  secrets: await route("settings/secrets"),
  system: await route("owner/system"),
  me: await route("me"),
  ask: await route("assistant/ask"),
};

const OWNER = fx.SUPER; // owner@example.edu: the App owner
const SA = "sa@example.edu"; // a stored super admin row: not the owner
const ERIN = fx.ERIN; // admin, owns ws1
const ED = fx.ED; // editor in ws1
const ANN = "ann@school.edu"; // a BIDA advisor
const MODEL_KEY = "sk-ant-api03-test-0123456789abcdef";
const GROQ_SERVER = `gsk_${"s3rV".repeat(12)}0000`; // a GROQ_API_KEY value: Groq's shape, gsk_ and 52 characters

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${SA}`, { role: "superadmin", name: null, addedBy: OWNER, addedAt: fx.past(10), updatedBy: OWNER, updatedAt: fx.past(10) });
  env.seed(`users/${OWNER}`, { personalWorkspaceId: "ws0", workspaceIds: ["ws0"], createdAt: fx.past(100), updatedAt: fx.past(100) });
  env.seed("workspaces/ws0", { name: "owner's workspace", ownerEmail: OWNER, createdAt: fx.past(100), createdBy: OWNER });
  env.seed(`workspaces/ws0/members/${OWNER}`, { role: "owner", invitedBy: OWNER, createdAt: fx.past(100) });
  for (const e of [OWNER, SA, ERIN, ED, ANN]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  forgetPending();
  S.forgetSecrets();
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
/** A request with a chosen token (a stale sign-in). */
async function callWith(mod, method, token, body) {
  const req = new Request("http://localhost/api/x", { method, headers: { authorization: token, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await mod[method](req, { params: Promise.resolve({}) });
  const text = await res.text();
  return { status: res.status, json: JSON.parse(text), text };
}
const save = (body, email = OWNER) => call(R.secrets, "POST", { email, body });
const ok = (r, status = 200) => assert.equal(r.status, status, `${r.status} ${r.text.slice(0, 200)}`);
const stored = () => env.db.read(S.SECRETS_DOC) ?? {};
const everything = () => JSON.stringify([...env.db.docs.entries()], (k, v) => (v && typeof v.toMillis === "function" ? v.toMillis() : v));
const measured = [];

// ---------- the pieces (pure) ----------
test("what the owner types: an sk-ant- key, or (2026-11-14) a gsk_ key; each server variable takes its own provider's prefix only, GROQ_API_KEY first", () => {
  assert.equal(S.modelKeyOf(` ${MODEL_KEY} `), MODEL_KEY);
  const groq = `gsk_${"a1B2".repeat(13)}`; // Groq's shape: gsk_ and 52 characters
  assert.equal(S.modelKeyOf(` ${groq} `), groq);
  for (const bad of ["sk-ant-short", `sk-ant-${"x".repeat(200)}`, "sk-proj-0123456789abcdefghij", "sk-ant-has space-0123456789", "gsk_short", `gsk_${"x".repeat(200)}`, "gsk-0123456789abcdefghijkl", ""]) assert.equal(S.modelKeyOf(bad), null, bad);
  assert.match(S.MODEL_KEY_PROBLEM, /sk-ant- \(Anthropic\) or gsk_ \(Groq\)/);
  // the order Ask tries the server's keys, pinned: GROQ_API_KEY, then ANTHROPIC_API_KEY (one shape per variable)
  assert.deepEqual(S.serverKeyShapes({}).map((k) => [k.envKey, k.provider, k.state]), [["GROQ_API_KEY", "groq", "not_set"], ["ANTHROPIC_API_KEY", "anthropic", "not_set"]]);
  assert.deepEqual(S.serverModelKeys({ ANTHROPIC_API_KEY: MODEL_KEY, GROQ_API_KEY: ` ${groq} ` }), [{ provider: "groq", envKey: "GROQ_API_KEY", key: groq }, { provider: "anthropic", envKey: "ANTHROPIC_API_KEY", key: MODEL_KEY }]);
  assert.deepEqual(S.serverKeyShapes({ GROQ_API_KEY: groq })[0], { envKey: "GROQ_API_KEY", provider: "groq", state: "ok", fp: S.fingerprint(groq) });
  // each provider's key under the other's variable is said by its shape, naming the variable that takes it, never used
  assert.deepEqual(S.serverModelKeys({ ANTHROPIC_API_KEY: groq, GROQ_API_KEY: MODEL_KEY }), []);
  assert.deepEqual(S.serverKeyShapes({ ANTHROPIC_API_KEY: groq, GROQ_API_KEY: MODEL_KEY }), [
    { envKey: "GROQ_API_KEY", provider: "groq", state: "malformed", length: MODEL_KEY.length, problem: "it is an Anthropic key: put it in ANTHROPIC_API_KEY" },
    { envKey: "ANTHROPIC_API_KEY", provider: "anthropic", state: "malformed", length: groq.length, problem: "it is a Groq key: put it in GROQ_API_KEY" },
  ]);
  // a variable's name in front, whichever name (Model_Key: the name the Groq key was first given in Vercel)
  for (const raw of [`GROQ_API_KEY=${groq}`, `Model_Key=${groq}`, `ANTHROPIC_API_KEY = ${MODEL_KEY}`]) assert.equal(S.serverKeyShapes({ GROQ_API_KEY: raw })[0].problem, "it has a variable's name and an equals sign in front", raw);
  const [dashed, short] = ["gsk-" + "0".repeat(22), "gsk_" + "0".repeat(5)]; // test shapes, not keys
  assert.equal(S.serverKeyShapes({ GROQ_API_KEY: dashed })[0].problem, "it doesn't start with gsk_ (it starts with another letter)");
  assert.equal(S.serverKeyShapes({ GROQ_API_KEY: short })[0].problem, "it is shorter than 20 characters");
  assert.ok(!JSON.stringify(S.serverKeyShapes({ ANTHROPIC_API_KEY: groq, GROQ_API_KEY: MODEL_KEY })).includes(groq.slice(4, 12)), "never a character of the value");
});

test("a developer's own GROQ_API_KEY or ANTHROPIC_API_KEY never reaches a test: installTestFirestore clears both", async () => {
  process.env.GROQ_API_KEY = GROQ_SERVER;
  process.env.ANTHROPIC_API_KEY = MODEL_KEY;
  try {
    fresh();
    assert.deepEqual(await S.modelKeyCandidates(), []);
    assert.equal(await S.modelKeySource(), "none");
  } finally {
    delete process.env.GROQ_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
  }
});

test("sealed with AES-256-GCM: opens with the key, not with another; a fingerprint is four hex characters", () => {
  const key = S.settingsKey({ SETTINGS_KEY: "ab".repeat(32) });
  const other = S.settingsKey({ SETTINGS_KEY: "ba".repeat(32) });
  assert.equal(S.settingsKey({ SETTINGS_KEY: "too-short" }), null);
  assert.equal(S.settingsKey({}), null);
  const a = S.seal(MODEL_KEY, key);
  const b = S.seal(MODEL_KEY, key);
  assert.notEqual(a.enc, b.enc, "a fresh IV every time");
  assert.equal(S.open(a, key), MODEL_KEY);
  assert.equal(S.open(a, other), null);
  assert.equal(S.open({ ...a, tag: b.tag }, key), null, "a tampered tag doesn't open");
  assert.match(S.fingerprint(MODEL_KEY), /^…[0-9a-f]{4}$/);
  assert.equal(S.fingerprint(MODEL_KEY), S.fingerprint(MODEL_KEY));
});

// ---------- GET / POST /api/settings/secrets ----------
test("only the App owner sees or changes the secrets; a stored super admin, an admin, an advisor are refused", async () => {
  fresh();
  const status = await call(R.secrets, "GET", { email: OWNER });
  ok(status);
  assert.deepEqual(status.json, { keyConfigured: true, modelSource: "none", server: null, model: null });
  for (const [who, why] of [[SA, "Only the App owner or a co-owner can do this."], [ERIN, "Only the App owner or a co-owner can do this."], [ANN, ADVISOR_NOT_STAFF]]) {
    const before = snapshot(env);
    const get = await call(R.secrets, "GET", { email: who });
    assert.deepEqual([get.status, get.json.error], [403, why], who);
    const post = await save({ kind: "model", key: MODEL_KEY, enabled: true }, who);
    assert.deepEqual([post.status, post.json.error], [403, why], who);
    assertUnchanged(before, env, who);
  }
  assert.equal((await fx.call(R.secrets, "GET", {}, env)).status, 401);
});

test("saving the model key: one transaction, settings.model_saved with the fingerprint only, the value never stored in the clear", async () => {
  fresh();
  const since = seqOf(env);
  const m = await meter(env, () => save({ kind: "model", key: ` ${MODEL_KEY} `, enabled: true }));
  const r = m.result;
  ok(r);
  measured.push(`secrets save (model) = ${m.reads} reads, ${m.writes} writes`);
  const fp = S.fingerprint(MODEL_KEY);
  assert.equal(r.json.note, `Saved. Only a fingerprint is kept: ${fp}. Ask's open questions are on.`);
  assert.deepEqual(r.json.status.model, { fp, enabled: true, updatedAt: r.json.status.model.updatedAt, updatedBy: OWNER, readable: true, provider: "anthropic" });
  assert.ok(!r.text.includes(MODEL_KEY), "the answer never carries the value");
  const doc = stored().model;
  assert.deepEqual(Object.keys(doc).sort(), ["enabled", "enc", "fp", "iv", "tag", "updatedAt", "updatedBy"]);
  assert.ok(!everything().includes(MODEL_KEY), "no document holds the key in the clear");
  const added = entriesAfter(env, since);
  assert.deepEqual(added.map((e) => [e.type, e.details, e.actor.email, e.actor.owner]), [["settings.model_saved", { fp, enabled: true }, OWNER, true]]);
  assertChainOk(env);
  // Ask has the key at once on this instance
  assert.deepEqual([await S.modelKeySource(), await S.modelKey()], ["stored", MODEL_KEY]);
  assert.ok(m.writes <= 3 && m.reads <= 6, `${m.reads} reads, ${m.writes} writes`);
});

test("every write needs a sign-in at most 5 minutes old (401 reauth_required); reading the status doesn't", async () => {
  fresh();
  const stale = env.token(OWNER, { authTime: Math.floor(Date.now() / 1000) - 6 * 60 });
  const before = snapshot(env);
  for (const body of [{ kind: "model", key: MODEL_KEY, enabled: true }, { kind: "model", enabled: false }, { kind: "model", action: "remove" }]) {
    const r = await callWith(R.secrets, "POST", stale, body);
    assert.deepEqual([r.status, r.json.code, r.json.error], [401, "reauth_required", REAUTH_REQUIRED], JSON.stringify(body));
  }
  assertUnchanged(before, env, "stale sign-in");
  const future = env.token(OWNER, { authTime: Math.floor(Date.now() / 1000) + 120 });
  assert.equal((await callWith(R.secrets, "POST", future, { kind: "model", action: "remove" })).status, 401, "a future auth_time beyond the skew");
  ok(await callWith(R.secrets, "GET", stale));
});

test("bad bodies are refused in plain words and write nothing", async () => {
  fresh();
  const before = snapshot(env);
  const cases = [
    [{}, /kind must be "model"/],
    [{ kind: "resend", key: "re_x" }, /kind must be "model"/],
    [{ kind: "smtp", user: "scheduler@example.edu", password: "abcd efgh ijkl mnop" }, /kind must be "model"/], // the sending account is gone
    [{ kind: "model", key: "sk-proj-abcdefghijklmnopqrstuv", enabled: true }, /starts with sk-ant-/],
    [{ kind: "model", key: MODEL_KEY }, /enabled must be true or false/],
    [{ kind: "model", enabled: true }, /No model key is stored/],
    [{ kind: "model", action: "delete" }, /action, when given, must be "remove"/],
  ];
  for (const [body, want] of cases) {
    const r = await save(body);
    assert.equal(r.status, 400, `${JSON.stringify(body)} → ${r.status} ${r.text}`);
    assert.match(r.json.error, want, JSON.stringify(body));
  }
  assertUnchanged(before, env, "bad bodies");
});

test("without SETTINGS_KEY nothing can be stored (503, code settings_key_missing); a stale value can still be removed", async () => {
  fresh();
  ok(await save({ kind: "model", key: MODEL_KEY, enabled: true }));
  const key = process.env.SETTINGS_KEY;
  delete process.env.SETTINGS_KEY;
  try {
    S.forgetSecrets();
    const before = snapshot(env);
    // a save and switching the saved key On need SETTINGS_KEY; switching it Off doesn't (2026-11-14, the next test)
    for (const body of [{ kind: "model", key: MODEL_KEY, enabled: true }, { kind: "model", key: MODEL_KEY, enabled: false }, { kind: "model", enabled: true }]) {
      const r = await save(body);
      assert.deepEqual([r.status, r.json.code, r.json.error], [503, "settings_key_missing", S.SETTINGS_KEY_MISSING]);
    }
    assertUnchanged(before, env, "no key");
    const status = (await call(R.secrets, "GET", { email: OWNER })).json;
    assert.deepEqual([status.keyConfigured, status.model.readable], [false, false]);
    const removed = await save({ kind: "model", action: "remove" });
    ok(removed);
    assert.equal(stored().model, null);
    assert.equal(chain(env).at(-1).type, "settings.model_removed");
  } finally {
    process.env.SETTINGS_KEY = key;
    S.forgetSecrets();
  }
});

test("a saved key is switched Off without SETTINGS_KEY (2026-11-14), so Ask on the server's key behind an unreadable saved one can still be stopped; On needs it", async () => {
  fresh();
  const { localModelAllowed } = await import("./workspaces.ts");
  ok(await save({ kind: "model", key: MODEL_KEY, enabled: true }));
  const sealedFields = (m) => [m.enc, m.iv, m.tag, m.fp];
  const sealed = sealedFields(stored().model);
  const settings = process.env.SETTINGS_KEY;
  process.env.SETTINGS_KEY = "not-64-hex-chars"; // set but malformed: the build's check passes it, settingsKey() is null
  process.env.GROQ_API_KEY = GROQ_SERVER;
  try {
    S.forgetSecrets();
    // the saved key can't be opened, so Ask runs on the server's key
    assert.deepEqual([await S.modelKeySource(), (await S.modelKeyCandidates()).map((c) => c.envKey), await localModelAllowed()], ["server", ["GROQ_API_KEY"], true]);
    assert.equal((await call(R.secrets, "GET", { email: OWNER })).json.keyConfigured, false);
    const since = seqOf(env);
    const off = await save({ kind: "model", enabled: false });
    ok(off);
    assert.equal(off.json.note, "Ask's open questions are off. The key is kept.");
    assert.deepEqual([sealedFields(stored().model), stored().model.enabled, stored().model.updatedBy], [sealed, false, OWNER], "only the switch changes; the sealed fields are kept as they were");
    assert.deepEqual([await S.modelKeySource(), await S.modelKeyCandidates(), await localModelAllowed(), off.json.status.modelSource], ["off", [], false, "off"]);
    assert.deepEqual(
      entriesAfter(env, since).filter((e) => e.type.startsWith("settings.")).map((e) => [e.type, e.details]),
      [["settings.model_toggled", { fp: S.fingerprint(MODEL_KEY), enabled: false }]],
    );
    assertChainOk(env);
    // switching it On again needs SETTINGS_KEY: 503, nothing written
    const before = snapshot(env);
    const on = await save({ kind: "model", enabled: true });
    assert.deepEqual([on.status, on.json.code], [503, "settings_key_missing"]);
    assertUnchanged(before, env, "On without SETTINGS_KEY");
  } finally {
    process.env.SETTINGS_KEY = settings;
    delete process.env.GROQ_API_KEY;
    S.forgetSecrets();
  }
});

test("the model key: save (on or off), switch, remove; Ask, /api/me and GET /api/assistant/ask follow; a no-op switch writes nothing", async () => {
  fresh();
  const askEnabled = async () => (await call(R.ask, "GET", { email: ED })).json.enabled;
  const meFlags = async (email = ERIN) => {
    const j = (await call(R.me, "GET", { email })).json;
    return [j.assistantAskEnabled];
  };
  assert.equal(await askEnabled(), false);
  assert.deepEqual(await meFlags(), [false]);
  const since = seqOf(env);
  const saved = await save({ kind: "model", key: ` ${MODEL_KEY} `, enabled: false });
  ok(saved);
  const fp = S.fingerprint(MODEL_KEY);
  assert.equal(saved.json.note, `Saved. Only a fingerprint is kept: ${fp}. Ask's open questions are off.`);
  assert.equal(await askEnabled(), false, "stored but off");
  const on = await save({ kind: "model", enabled: true });
  ok(on);
  assert.equal(on.json.note, "Ask's open questions are on.");
  assert.equal(await askEnabled(), true);
  assert.deepEqual(await meFlags(), [true]);
  assert.deepEqual(await meFlags(ANN), [true], "an advisor's Ask follows it");
  assert.equal(await S.modelKey(), MODEL_KEY);
  const before = snapshot(env);
  const same = await save({ kind: "model", enabled: true });
  assert.equal(same.json.note, "Ask's open questions are already on.");
  assertUnchanged(before, env, "a switch to the state it is in");
  ok(await save({ kind: "model", enabled: false }));
  assert.equal(await askEnabled(), false);
  assert.equal(stored().model.fp, fp, "switched off, the key is kept");
  const removed = await save({ kind: "model", action: "remove" });
  ok(removed);
  // 2026-11-14: removed while switched off, the switch stays Off, with nothing sealed left behind it
  assert.equal(removed.json.note, "The model key was removed. Ask's open questions stay off until the switch is turned on.");
  assert.deepEqual(Object.keys(stored().model).sort(), ["enabled", "updatedAt", "updatedBy"]);
  assert.deepEqual([stored().model.enabled, removed.json.status.model, removed.json.status.modelSource], [false, null, "off"]);
  assert.equal(await askEnabled(), false);
  assert.deepEqual(
    entriesAfter(env, since).filter((e) => e.type.startsWith("settings.")).map((e) => [e.type, e.details]), // the /api/me calls add their sign-ins
    [
      ["settings.model_saved", { enabled: false, fp }],
      ["settings.model_toggled", { enabled: true, fp }],
      ["settings.model_toggled", { enabled: false, fp }],
      ["settings.model_removed", { fp }],
    ],
  );
  assert.ok(!everything().includes(MODEL_KEY), "the key is never stored in the clear");
  assertChainOk(env);
});

// ---------- 2026-11-14: the server's keys and the switch alone (EGM synthesis, blocker 2) ----------
test("with only GROQ_API_KEY set, the switch alone turns Ask's model off and on: nothing sealed, no SETTINGS_KEY needed, fp null in the chain", async () => {
  fresh();
  const { assistantAskEnabled, localModelAllowed } = await import("./workspaces.ts");
  const settings = process.env.SETTINGS_KEY;
  process.env.GROQ_API_KEY = GROQ_SERVER;
  const fp = S.fingerprint(GROQ_SERVER);
  const lines = async () => ST.askHealthLines((await call(R.system, "GET", { email: OWNER })).json.askHealth).map((l) => l.text);
  try {
    assert.deepEqual([await S.modelKeySource(), await assistantAskEnabled(), await localModelAllowed()], ["server", true, true]);
    const status = (await call(R.secrets, "GET", { email: OWNER })).json;
    assert.deepEqual([status.modelSource, status.server, status.model], ["server", { provider: "groq", fp }, null]);
    let text = await lines();
    assert.ok(text.includes("Ask's key: the server's GROQ_API_KEY (Groq).") && text.includes(`GROQ_API_KEY is set and in the gsk_… format (${fp}).`), text.join("\n"));
    delete process.env.SETTINGS_KEY; // the switch alone seals nothing
    S.forgetSecrets();
    const since = seqOf(env);
    const off = await save({ kind: "model", enabled: false });
    ok(off);
    assert.equal(off.json.note, "Ask's open questions are off: the server's keys aren't used until it is switched on again.");
    assert.deepEqual(Object.keys(stored().model).sort(), ["enabled", "updatedAt", "updatedBy"]);
    assert.deepEqual([stored().model.enabled, stored().model.updatedBy], [false, OWNER]);
    assert.deepEqual([await S.modelKeySource(), await assistantAskEnabled(), await localModelAllowed(), await S.modelKeyCandidates()], ["off", false, false, []]);
    assert.deepEqual([off.json.status.modelSource, off.json.status.model], ["off", null]);
    text = await lines();
    assert.ok(text.some((l) => l.startsWith("Ask's key: none: Ask's model is switched off")), text.join("\n"));
    // the same switch again changes nothing
    const before = snapshot(env);
    assert.equal((await save({ kind: "model", enabled: false })).json.note, "Ask's open questions are already off.");
    assertUnchanged(before, env, "already off");
    const on = await save({ kind: "model", enabled: true });
    ok(on);
    assert.equal(on.json.note, `Ask's open questions are on. Ask now uses the Groq key set on the server (${fp}).`);
    assert.equal(stored().model, null);
    assert.deepEqual([await S.modelKeySource(), await assistantAskEnabled(), await localModelAllowed()], ["server", true, true]);
    assert.ok((await lines()).includes("Ask's key: the server's GROQ_API_KEY (Groq)."));
    assert.deepEqual(
      entriesAfter(env, since).filter((e) => e.type.startsWith("settings.")).map((e) => [e.type, e.details]),
      [
        ["settings.model_toggled", { fp: null, enabled: false }],
        ["settings.model_toggled", { fp: null, enabled: true }],
      ],
    );
    assertChainOk(env);
    // with no key here and none on the server there is nothing to switch on: refused, as before
    delete process.env.GROQ_API_KEY;
    S.forgetSecrets();
    assert.deepEqual([(await save({ kind: "model", enabled: true })).status, (await save({ kind: "model", enabled: true })).json.error], [400, "No model key is stored. Enter one first."]);
  } finally {
    process.env.SETTINGS_KEY = settings;
    delete process.env.GROQ_API_KEY;
    S.forgetSecrets();
  }
});

test("Remove keeps the switch: a saved key removed while On hands Ask to the server's key and says which; one removed while Off leaves Ask off", async () => {
  fresh();
  const { assistantAskEnabled } = await import("./workspaces.ts");
  process.env.GROQ_API_KEY = GROQ_SERVER;
  try {
    ok(await save({ kind: "model", key: MODEL_KEY, enabled: true }));
    assert.equal(await S.modelKeySource(), "stored");
    const r = await save({ kind: "model", action: "remove" });
    ok(r);
    assert.equal(r.json.note, `The model key was removed. Ask now uses the Groq key set on the server (${S.fingerprint(GROQ_SERVER)}).`);
    assert.equal(stored().model, null);
    assert.deepEqual([await S.modelKeySource(), await assistantAskEnabled()], ["server", true]);
    // saved switched off, then removed: the switch stays Off, and the server's key is still not used
    ok(await save({ kind: "model", key: MODEL_KEY, enabled: false }));
    const r2 = await save({ kind: "model", action: "remove" });
    ok(r2);
    assert.equal(r2.json.note, "The model key was removed. Ask's open questions stay off until the switch is turned on.");
    assert.deepEqual(Object.keys(stored().model).sort(), ["enabled", "updatedAt", "updatedBy"]);
    assert.deepEqual([await S.modelKeySource(), await assistantAskEnabled(), r2.json.status.modelSource], ["off", false, "off"]);
    assert.ok(!everything().includes(MODEL_KEY), "nothing of the removed key is kept");
    // a key saved over the switch alone replaces it whole
    ok(await save({ kind: "model", key: MODEL_KEY, enabled: true }));
    assert.deepEqual(Object.keys(stored().model).sort(), ["enabled", "enc", "fp", "iv", "tag", "updatedAt", "updatedBy"]);
    // with no server key either, the note says Ask answers typed commands only
    delete process.env.GROQ_API_KEY;
    S.forgetSecrets();
    assert.equal((await save({ kind: "model", action: "remove" })).json.note, "The model key was removed. No key is set on the server either, so Ask answers typed commands only.");
  } finally {
    delete process.env.GROQ_API_KEY;
    S.forgetSecrets();
  }
});

test("a failed chain write (quota on the head) saves nothing: 503, the doc as it was", async () => {
  fresh();
  const restore = failWrites(env, (p) => p === HEAD_DOC, Object.assign(new Error("8 RESOURCE_EXHAUSTED"), { code: 8 }));
  try {
    const before = snapshot(env);
    const r = await save({ kind: "model", key: MODEL_KEY, enabled: true });
    assert.deepEqual([r.status, r.json.error], [503, QUOTA_MESSAGE]);
    assertUnchanged(before, env, "quota");
  } finally {
    restore();
  }
  assert.equal(await S.modelKeySource(), "none", "and the memo didn't keep a half-saved state");
});

test("Settings › System shows the same status (keyConfigured, fingerprints, who and when; never a value)", async () => {
  fresh();
  ok(await save({ kind: "model", key: MODEL_KEY, enabled: true }));
  const sys = await call(R.system, "GET", { email: OWNER });
  ok(sys);
  assert.deepEqual(sys.json.secrets, (await call(R.secrets, "GET", { email: OWNER })).json);
  assert.equal(sys.json.secrets.model.enabled, true);
  assert.ok(!sys.text.includes(MODEL_KEY));
});

test("§9.34 the secrets never leave the server: no answer, no chain entry, no stored document carries them in the clear", async () => {
  fresh();
  // 2026-11-14: the server's keys too, set to sentinels for this test only
  const SENTINELS = [`gsk_${"SeNt".repeat(12)}9999`, "sk-ant-sentinel-server-key-9999"];
  process.env.GROQ_API_KEY = SENTINELS[0];
  process.env.ANTHROPIC_API_KEY = SENTINELS[1];
  S.forgetSecrets();
  const answers = [];
  const keep = async (p) => {
    const r = await p;
    answers.push(r.text);
    return r;
  };
  await keep(save({ kind: "model", key: MODEL_KEY, enabled: true }));
  await keep(call(R.secrets, "GET", { email: OWNER }));
  await keep(call(R.system, "GET", { email: OWNER }));
  await keep(call(R.me, "GET", { email: OWNER }));
  await keep(save({ kind: "model", action: "remove" }));
  await keep(call(R.system, "GET", { email: OWNER }));
  delete process.env.GROQ_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  S.forgetSecrets();
  for (const secret of [MODEL_KEY, process.env.SETTINGS_KEY, ...SENTINELS]) {
    for (const a of answers) assert.ok(!a.includes(secret), `an answer carries a secret: ${a.slice(0, 80)}`);
    assert.ok(!JSON.stringify(chain(env)).includes(secret), "a chain entry carries a secret");
    assert.ok(!everything().includes(secret), "a stored document carries a secret");
  }
});

test("the env path is gone: no server code reads SMTP_URL, RESEND_API_KEY, EMAIL_FROM, EMAIL_REPLY_TO, APP_URL, ASSISTANT_LLM or NEXT_PUBLIC_ASSISTANT_LLM; GROQ_API_KEY and ANTHROPIC_API_KEY are read by secrets.ts alone, by dot or bracket; every SDK is given its key", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const NAMES = ["SMTP_URL", "RESEND_API_KEY", "EMAIL_FROM", "EMAIL_REPLY_TO", "APP_URL", "ASSISTANT_LLM", "NEXT_PUBLIC_ASSISTANT_LLM"];
  const READ = new RegExp(`(process\\.env|\\benv)\\s*(\\.\\s*(${NAMES.join("|")})\\b|\\[\\s*["'\`](${NAMES.join("|")})["'\`])|os\\.environ[^\\n]*["'](${NAMES.join("|")})["']|getenv\\(\\s*["'](${NAMES.join("|")})["']`);
  const hits = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === ".next" || name.startsWith(".")) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|mjs|js|py)$/.test(name) && !/\.test\.mjs$|test-firestore\.mjs$|_test\.py$|^test_/.test(name)) {
        readFileSync(p, "utf8").split("\n").forEach((line, i) => {
          if (READ.test(line)) hits.push(`${relative(root, p)}:${i + 1}: ${line.trim()}`);
        });
      }
    }
  };
  for (const dir of ["src", "api", "scheduler", "scripts"]) walk(join(root, dir));
  for (const file of ["next.config.ts"]) {
    const text = readFileSync(join(root, file), "utf8");
    for (const n of NAMES) if (text.includes(n)) hits.push(`${file}: ${n}`);
  }
  assert.deepEqual(hits, [], `still read:\n${hits.join("\n")}`);
  // the server's model keys are read in exactly one place, secrets.ts SERVER_KEYS (2026-11-14: GROQ_API_KEY beside
  // ANTHROPIC_API_KEY), by dot or by bracket, in the form of READ above
  const KEY_NAMES = ["GROQ_API_KEY", "ANTHROPIC_API_KEY"];
  const KEY = new RegExp(`(process\\.env|\\benv)\\s*(\\.\\s*(${KEY_NAMES.join("|")})\\b|\\[\\s*["'\`](${KEY_NAMES.join("|")})["'\`])`);
  for (const read of ["process.env.GROQ_API_KEY", 'process.env["GROQ_API_KEY"]', "env.ANTHROPIC_API_KEY", "env[`ANTHROPIC_API_KEY`]"]) assert.ok(KEY.test(read), `the guard sees ${read}`);
  for (const other of ["process.env.GROQ_SMOKE_KEY", "env.NEXT_PUBLIC_GROQ_API_KEY", "env.GROQ_API_KEYS"]) assert.ok(!KEY.test(other), `the guard leaves ${other} alone`);
  const envKey = new Set();
  const sdkCalls = [];
  const walkKey = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === ".next" || name.startsWith(".")) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walkKey(p);
      else if (/\.(ts|tsx|mjs|js)$/.test(name) && !/\.test\.mjs$|test-firestore\.mjs$/.test(name)) {
        const text = readFileSync(p, "utf8");
        text.split("\n").forEach((line) => {
          if (KEY.test(line)) envKey.add(relative(root, p).replaceAll("\\", "/"));
        });
        // an SDK given no apiKey reads the variable itself (@ai-sdk's loadApiKey): every one is given the key Ask chose
        for (const m of text.matchAll(/\bcreate(Groq|Anthropic)\(([^)]*)/g)) sdkCalls.push([relative(root, p).replaceAll("\\", "/"), m[1], /\bapiKey\b/.test(m[2])]);
      }
    }
  };
  for (const dir of ["src", "api", "scripts"]) walkKey(join(root, dir));
  assert.deepEqual([...envKey], ["src/lib/secrets.ts"], `a server model key read outside secrets.ts: ${[...envKey].join(", ")}`);
  assert.ok(sdkCalls.length >= 3, `the SDK calls found: ${JSON.stringify(sdkCalls)}`);
  assert.deepEqual(sdkCalls.filter(([, , given]) => !given), [], "an SDK created without its apiKey");
  // and no key variable is ever a NEXT_PUBLIC_ one (Next would copy it into the pages) anywhere under src
  const publicNames = [];
  const walkPublic = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === ".next") continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walkPublic(p);
      else if (/\.(ts|tsx|mjs|js|css|json)$/.test(name) && !/\.test\.mjs$/.test(name) && /NEXT_PUBLIC_(GROQ|ANTHROPIC)/.test(readFileSync(p, "utf8"))) publicNames.push(relative(root, p));
    }
  };
  walkPublic(join(root, "src"));
  assert.deepEqual(publicNames, []);
  // and app_settings/secrets is read and written in exactly one module
  const owners = [];
  const walk2 = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk2(p);
      else if (/\.(ts|tsx)$/.test(name) && /["'`]app_settings\/secrets["'`]|\.doc\(\s*["'`]secrets["'`]\s*\)/.test(readFileSync(p, "utf8"))) owners.push(relative(root, p).replaceAll("\\", "/"));
    }
  };
  walk2(join(root, "src"));
  assert.deepEqual(owners, ["src/lib/secrets.ts"]);
});

test("measured (printed for the report)", () => {
  console.log(`measured: ${measured.join("; ")}`);
  assert.ok(measured.length >= 1);
});
