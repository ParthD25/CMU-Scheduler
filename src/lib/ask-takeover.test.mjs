// node --test src/lib/ask-takeover.test.mjs — 2026-11-09: one Ask path, and the backup taking over when Anthropic can't
// answer (src/lib/ask-model.ts, ask-health.ts, the staff Ask route). Against the in-memory Firestore and a local
// stand-in for Anthropic (ANTHROPIC_BASE_URL; nothing leaves the machine):
//   - each failure (no key, a malformed server key, 401, 403, 429 with retry-after, a timeout, a 5xx, no connection)
//     hands the question to the backup on the person's computer, and the owner's Logs get one entry with the reason,
//     the status, how Ask carried on ("local_backup" once the backup answered), the person and the term;
//   - the same model text plans the same rows through either engine: the same system prompt, prompt and reply schema
//     go to Anthropic (as structured output) and to the backup, and the same repairs and checks follow;
//   - the breaker skips Anthropic after a failure, for as long as the reason calls for, then tries it again; what it
//     knows survives a restart (system/ask_health);
//   - a saved key Anthropic refuses gives way to the server's key once, and Settings › System says so;
//   - the sentences when the backup can't stand in; Settings › System's lines, which never hold a key character.
//   - 2026-11-19 (review of #137): an answer re-stamps what an instance already holds closed, so another instance's
//     older failure never wins the merge; a person's row keeps up to 3 pending backup offers, so a second tab's
//     question never takes the first tab's offer away.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { seedModelKey, removeModelKey } = await import("./secrets-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const M = await import("./ask-model.ts");
const H = await import("./ask-health.ts");
const R = await import("./assistant-rate.ts");
const B = await import("./ask-backup-text.ts");
const AA = await import("./assistant-ask.ts");
const S = await import("./secrets.ts");
const ST = await import("./system-text.ts");
const { NO_MODEL_HINT, noModelHint } = await import("./ask-plan.ts");
// round 8: the forms while a key is set up but unavailable, and while Ask's model is switched off (ask-plan.ts HintPath)
const DOWN_HINT = noModelHint(false, true, "down");
const OFF_HINT = noModelHint(false, true, "off");
const { forgetFailureLog } = await import("./failure-log.ts");
const route = await import(new URL("../app/api/assistant/ask/route.ts", import.meta.url).href);
const system = await import(new URL("../app/api/owner/system/route.ts", import.meta.url).href);
const advisorRoute = await import(new URL("../app/api/advisor/terms/[termId]/ask/route.ts", import.meta.url).href);

// 2026-11-20 (ask-privacy.ts): the hosted model reads the run's students as tokens and answers with them, so the
// stand-in's canned text names them by token (asModelReply); the backup reads and answers the raw prompt
const { asModelReply, fixedTokensOn } = await import("./ask-test-tokens.mjs");
const { openPrivacyCall, PRIVACY_SYSTEM_NOTE } = await import("./ask-privacy.ts");
const { catalogFromDataset } = await import("./assistant-plan.ts");
const ROSTER = fx.dataset().students;

const STORED = "sk-ant-stored-key-0000000000";
const SERVER = "sk-ant-server-key-1111111111";

// ---------- the stand-in: one canned answer, or a status (per key), a delay, or a dropped connection ----------
const model = { calls: [], keys: [], reply: "", status: 200, statusFor: {}, headers: {}, delayMs: 0 };
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    model.calls.push(JSON.parse(body));
    const key = req.headers["x-api-key"];
    model.keys.push(key);
    const answer = () => {
      const status = model.statusFor[key] ?? model.status;
      if (status !== 200) {
        res.writeHead(status, { "content-type": "application/json", "retry-after-ms": "1", ...model.headers });
        res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "stand-in" } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: asModelReply(model.reply, ROSTER) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 900, output_tokens: 40 } }));
    };
    if (!model.delayMs) return answer();
    const timer = setTimeout(answer, model.delayMs);
    res.on("close", () => clearTimeout(timer));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => server.close());
const BASE = `http://127.0.0.1:${server.address().port}/v1`;
// a port nothing listens on: no connection at all
const closed = createServer();
await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
const DEAD = `http://127.0.0.1:${closed.address().port}/v1`;
await new Promise((resolve) => closed.close(resolve));

let env;
/** The fixture world (workspace ws1, term t1, run r1, version v1). `key`: "stored" (saved and on), "server"
 *  (ANTHROPIC_API_KEY only), "both", "none", or a raw ANTHROPIC_API_KEY value to set as it is. GROQ_API_KEY is never
 *  set here (ask-groq.test.mjs covers it). */
function fresh({ key = "stored" } = {}) {
  env = installTestFirestore();
  fixedTokensOn();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.SUPER, "ann@school.edu"]) forgetNoAccess(e);
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.GROQ_API_KEY;
  delete process.env.ASK_DAILY_BUDGET_USD;
  if (key === "stored" || key === "both") seedModelKey(env, { key: STORED });
  if (key === "server" || key === "both") process.env.ANTHROPIC_API_KEY = SERVER;
  else if (!["stored", "none"].includes(key)) process.env.ANTHROPIC_API_KEY = key;
  process.env.ANTHROPIC_BASE_URL = BASE;
  Object.assign(model, { calls: [], keys: [], reply: "", status: 200, statusFor: {}, headers: {}, delayMs: 0 });
  delete globalThis.__schedulerTestHooks.askTimeoutMs;
  M.forgetAskStats();
  forgetFailureLog();
  S.forgetSecrets();
}
after(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.GROQ_API_KEY;
});

const post = async (body, email = fx.ERIN) => {
  env.db.unseed(`ask_rate/${email}`); // the hourly quota is not what these tests are about
  const r = await fx.call(route, "POST", { email, body: { termId: "t1", runId: "r1", versionId: "v1", ...body } }, env);
  assert.equal(r.status, 200, r.text);
  return r.json;
};
/** The backup's path: the first reply (with the offer), then `text` sent back as its answer. */
async function viaBackup(request, text) {
  const first = await post({ request, localModel: true });
  if (!first.localModel) return { first, final: null };
  const ask_rate = env.db.read(`ask_rate/${fx.ERIN}`); // the pending offer, kept with its why
  const final = await fx.call(route, "POST", { email: fx.ERIN, body: { termId: "t1", runId: "r1", versionId: "v1", request, localModel: true, localAnswer: { text, promptHash: first.localModel.promptHash } } }, env);
  assert.equal(final.status, 200, final.text);
  return { first, final: final.json, ask_rate };
}
const asks = () => env.db.list("failure_log").filter((d) => d.area === "ask");
const promptOf = (call) => call.messages.map((m) => (typeof m.content === "string" ? m.content : m.content.map((c) => c.text ?? "").join(""))).join("\n");
const systemOf = (call) => (typeof call.system === "string" ? call.system : (call.system ?? []).map((c) => c.text ?? "").join(""));
/** What a plan is, without its id: the rows, what was skipped, the intents and the notes said on the card. */
const planOf = (r) => (r.plan ? { rows: r.plan.rows, skipped: r.plan.skipped, intents: r.plan.intents, notes: r.plan.notes ?? [], summary: r.plan.summary } : { answer: r.answer });

// the request and the model's text both engines are given: a free-words change the typed forms don't read, and a
// reading the repairs bring back to the request (a time-conflict filter the request has no word for, round 2 R3c)
const Q = "x00000003 would do better in the afternoon section of 95-703, don't you think";
const TEXT = JSON.stringify({ intents: [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "best_feasible" }] });
const GQ = "the MAM people sitting in 95-703 A ought to go over to 95-703 C";
const GTEXT = JSON.stringify({ intents: [{ kind: "move_group", select: { course: "95-703", section: "95-703 A", program: "MAM", flag: "conflict" }, to: "95-703 C" }] });

// ---------- one Ask path ----------
test("the same model text plans the same rows through Anthropic and the backup: one system prompt, one prompt, one schema, one set of repairs", async () => {
  for (const [q, text] of [
    [Q, TEXT],
    [GQ, GTEXT],
  ]) {
    fresh();
    model.reply = text;
    const viaApi = await post({ request: q });
    assert.equal(viaApi.source, "model", q);
    assert.ok(viaApi.plan?.rows.length, `${q}: ${viaApi.answer}`);
    const sent = model.calls[0];
    // Anthropic got the reply schema as structured output (output_config.format), and temperature 0
    assert.equal(sent.output_config?.format?.type, "json_schema", q);
    assert.ok(Array.isArray(sent.output_config.format.schema.anyOf), "the request's narrowed schema");
    // (no temperature: Claude Haiku 5.5 takes no sampling parameters, the SDK drops them; the backup runs at 0)
    fresh({ key: "none" });
    const { first, final } = await viaBackup(q, text);
    assert.equal(final.source, "local", q);
    // the very prompt Claude read went to the backup, and the same schema (before Anthropic's own sanitizing). 2026-11-20
    // (ask-privacy.ts): Claude read it through the privacy layer (the students as tokens, the note in front); the
    // backup, on the person's own computer, reads it as built
    const priv = openPrivacyCall({ students: ROSTER, typed: [q], catalog: catalogFromDataset(fx.dataset()) });
    assert.equal(systemOf(sent), `${PRIVACY_SYSTEM_NOTE}\n${priv.scrubText(first.localModel.system)}`, q);
    assert.equal(promptOf(sent), priv.scrubText(first.localModel.prompt), q);
    assert.equal(first.localModel.system, AA.STAFF_SYSTEM);
    assert.deepEqual(planOf(final), planOf(viaApi), q);
  }
  // the repair said on the card for both (it was the backup's alone until 2026-11-09)
  fresh();
  model.reply = GTEXT;
  assert.deepEqual((await post({ request: GQ })).plan.notes, ['Ask adjusted the model\'s reading: removed the "time conflict" filter (the request doesn\'t mention a clash).']);
});

test("the prompt counts seats by the capacity rule: placed in the run plus enrolled, against the max, with the room's seats when they are more", () => {
  const catalog = {
    students: [{ andrewId: "x00000001", program: "BIDA" }],
    sections: [
      { key: "95-703 A", course: "95-703", section: "A", capacity: 3, enrolled: 2, roomCapacity: 6 },
      { key: "95-703 B", course: "95-703", section: "B", capacity: 3, roomCapacity: 3 },
    ],
    programs: ["BIDA"],
  };
  // two placed in A on the run (one outside the request's scope) plus the files' two enrolled: 4 taken
  const assignments = [
    ["x00000001", "95-703", "95-703 A", false],
    ["x00000009", "95-703", "95-703 A", false],
  ];
  const p = AA.staffAskPrompt("how full is 95-703 A for x00000001", catalog, [], assignments);
  assert.match(p, /^95-703 A · max 3 · taken 4 · room 6 seats · placed here: x00000001/m);
  assert.match(p, /^95-703 B · max 3 · taken 0$/m, "a room no bigger than the max adds nothing");
  assert.match(AA.STAFF_SYSTEM, /seats taken \(placed in this run plus enrolled in the files\)/);
});

// ---------- each failure becomes a takeover, named ----------
const FAILURES = [
  ["no key", { key: "none" }, () => {}, "no_key", null],
  ["a server key in quote marks", { key: `"${SERVER}"` }, () => {}, "no_key", null],
  ["401", {}, () => (model.status = 401), "bad_key", 401],
  ["403", {}, () => (model.status = 403), "bad_key", 403],
  ["429 with retry-after", {}, () => ((model.status = 429), (model.headers = { "retry-after-ms": "", "retry-after": "30" })), "rate_limited", 429],
  ["a timeout", {}, () => ((model.delayMs = 5_000), (globalThis.__schedulerTestHooks.askTimeoutMs = 120)), "timeout", null],
  ["a 5xx", {}, () => (model.status = 503), "api_down", 503],
  ["no connection", {}, () => (process.env.ANTHROPIC_BASE_URL = DEAD), "api_down", null],
];

test("each failure hands the question to the backup, which plans what Anthropic would have; one Logs entry with the reason, status, person, term and local_backup", async () => {
  fresh();
  model.reply = TEXT;
  const want = planOf(await post({ request: Q }));
  for (const [name, opts, breakIt, reason, status] of FAILURES) {
    fresh(opts);
    breakIt();
    const { first, final, ask_rate } = await viaBackup(Q, TEXT);
    assert.ok(first.localModel, `${name}: the backup was offered the question`);
    assert.equal(first.modelTrouble, true, `${name}: the backup may download in the background`);
    // and whose key it was (2026-11-14 re-review): none was asked without a usable key
    assert.deepEqual(ask_rate.localOffers.map((o) => o.why), [{ reason, status, provider: reason === "no_key" ? null : "anthropic" }], `${name}: the offer remembers why`);
    assert.equal(final.source, "local", name);
    assert.deepEqual(planOf(final), want, `${name}: the same plan`);
    await env.runAfter();
    const logged = asks();
    assert.equal(logged.length, 1, `${name}: one entry, written once the backup answered`);
    assert.deepEqual([logged[0].code, logged[0].status, logged[0].recovered, logged[0].email, logged[0].termId, logged[0].workspaceId], [reason, status, "local_backup", fx.ERIN, "t1", "ws1"], name);
    assert.ok(!JSON.stringify(logged[0]).includes("sk-ant"), `${name}: never a key`);
    // Settings › System: the backup answers since now, and why
    const h = await H.askHealthView("claude-haiku-5-5");
    assert.deepEqual([h.last?.engine, h.takeover?.reason, h.today.engines.local_backup, h.today.reasons[reason] >= 1], ["local_backup", reason, 1, true], name);
  }
});

test("a malformed server key is said by its shape only: the problem and the length, never a character of it", async () => {
  for (const [raw, problem] of [
    [`"${SERVER}"`, "it is wrapped in quote marks"],
    [`ANTHROPIC_API_KEY=${SERVER}`, "it has a variable's name and an equals sign in front"],
    [`${SERVER.slice(0, 15)}\n${SERVER.slice(15)}`, "it has a space or a line break inside"],
    ["xk-ant-0000000000000000000", "it doesn't start with sk-ant- (it starts with another letter)"],
    ["sk-ant-short", "it is shorter than 20 characters"],
  ]) {
    const shapes = S.serverKeyShapes({ ANTHROPIC_API_KEY: raw });
    assert.deepEqual(shapes, [{ envKey: "GROQ_API_KEY", provider: "groq", state: "not_set" }, { envKey: "ANTHROPIC_API_KEY", provider: "anthropic", state: "malformed", length: raw.trim().length, problem }], raw);
    fresh({ key: raw });
    const res = await fx.call(system, "GET", { email: fx.SUPER, path: "/api/owner/system" }, env);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.json.askHealth.serverKeys, shapes);
    assert.equal(res.json.askHealth.keySource, "none", "no usable key: the saved one isn't there, the server's is malformed");
    const text = JSON.stringify(res.json);
    for (const part of [SERVER.slice(7, 14), SERVER.slice(-8), "0000000000000"]) assert.ok(!text.includes(part), `${raw}: no key characters`);
  }
  assert.deepEqual(S.serverKeyShapes({}).map((k) => k.state), ["not_set", "not_set"]);
  assert.deepEqual(S.serverKeyShapes({ ANTHROPIC_API_KEY: SERVER })[1], { envKey: "ANTHROPIC_API_KEY", provider: "anthropic", state: "ok", fp: S.fingerprint(SERVER) });
  // the engine line names the cause when the backup stands in for a malformed key
  fresh({ key: `"${SERVER}"` });
  S.forgetSecrets();
  await viaBackup(Q, TEXT);
  const lines = ST.askHealthLines(await H.askHealthView("claude-haiku-5-5")).map((l) => l.text);
  assert.match(lines[0], /^Ask's engine: the backup on staff computers since .+, why: the server's ANTHROPIC_API_KEY isn't in the expected sk-ant-… format: it is wrapped in quote marks \(no model service answer recorded\)\.$/);
  assert.ok(lines.includes("Ask's key: none usable."), lines.join("\n"));
  assert.ok(lines.some((l) => /^ANTHROPIC_API_KEY is set but not in the sk-ant-… format \(30 characters; it is wrapped in quote marks\), so Ask can't use it\./.test(l)), lines.join("\n"));
  assert.ok(!lines.some((l) => l.startsWith("GROQ_API_KEY")), "a variable that isn't set has no line while another is set");
});

// ---------- the breaker ----------
test("the breaker: after a 5xx Anthropic is skipped for a minute (no wait, no call), then asked again; an answer closes it", async () => {
  fresh();
  model.status = 503;
  model.reply = JSON.stringify({ answer: "Two sections are close." });
  const q = "balance the 95-703 sections please";
  const down = await post({ request: q });
  assert.equal(down.answer, B.askDownText({ kind: "none" }, DOWN_HINT));
  assert.deepEqual(down.askDown, { why: "message", hint: DOWN_HINT });
  const calls = model.calls.length;
  assert.ok(calls >= 1);
  model.status = 200;
  // within the minute: skipped, answered at once with the same sentence, and logged with its reason
  const skipped = await post({ request: q });
  assert.equal(model.calls.length, calls, "Anthropic was not asked");
  assert.equal(skipped.answer, down.answer);
  // the backup offered at once while it is skipped
  const offered = await post({ request: q, localModel: true });
  assert.ok(offered.localModel, "the backup takes it straight away");
  assert.equal(model.calls.length, calls);
  // a minute on, Anthropic is first again, and its answer closes the breaker
  env.clock.advance(61_000);
  const back = await post({ request: q });
  assert.equal(model.calls.length, calls + 1);
  assert.equal(back.source, "model_words");
  const h = await H.askHealthView("claude-haiku-5-5");
  assert.deepEqual([h.last.engine, h.takeover, h.skipping], ["anthropic", null, []]);
  assert.match(ST.askHealthLines(h)[0].text, /^Ask's engine: Anthropic \(claude-haiku-5-5\), last answer /);
});

test("the breaker's lengths: a refused key 10 minutes, a rate limit its retry-after up to 2 minutes (1 without), a down API or a timeout 1 minute; nothing else opens it", () => {
  assert.equal(H.breakerMs("bad_key", null), 600_000);
  assert.equal(H.breakerMs("rate_limited", 30_000), 30_000);
  assert.equal(H.breakerMs("rate_limited", 900_000), 120_000);
  assert.equal(H.breakerMs("rate_limited", null), 60_000);
  assert.equal(H.breakerMs("api_down", null), 60_000);
  assert.equal(H.breakerMs("timeout", null), 60_000);
  for (const r of ["no_key", "budget", "other"]) assert.equal(H.breakerMs(r, null), 0, r);
  // the AI SDK's errors, named
  assert.deepEqual(H.classifyAskError({ statusCode: 401 }), { reason: "bad_key", status: 401, retryAfterMs: null });
  assert.deepEqual(H.classifyAskError({ name: "AI_RetryError", lastError: { statusCode: 429, responseHeaders: { "retry-after": "12" } } }), { reason: "rate_limited", status: 429, retryAfterMs: 12_000 });
  assert.deepEqual(H.classifyAskError({ statusCode: 529 }), { reason: "api_down", status: 529, retryAfterMs: null });
  assert.deepEqual(H.classifyAskError({ message: "Cannot connect to API: connect ECONNREFUSED 127.0.0.1:9" }), { reason: "api_down", status: null, retryAfterMs: null });
  assert.deepEqual(H.classifyAskError({ name: "AbortError" }, { timedOut: true }), { reason: "timeout", status: null, retryAfterMs: null });
  assert.deepEqual(H.classifyAskError({ statusCode: 400 }), { reason: "other", status: 400, retryAfterMs: null });
  assert.deepEqual(H.classifyAskError({ code: "ask_budget" }), { reason: "budget", status: null, retryAfterMs: null });
  assert.equal(H.retryAfterMsOf({ "retry-after-ms": "250" }), 250);
});

test("the breaker survives a restart and reaches other instances: system/ask_health, written after the answer, at most once a minute", async () => {
  fresh();
  model.status = 429;
  model.headers = { "retry-after-ms": "", "retry-after": "90" };
  await post({ request: "balance the 95-703 sections please" });
  const before = env.db.writes;
  await env.runAfter();
  const doc = env.db.read(H.ASK_HEALTH_DOC);
  assert.ok(doc, "written after the answer");
  assert.deepEqual(doc.breakers.map((b) => [b.fp, b.reason, b.status]), [[S.fingerprint(STORED), "rate_limited", 429]]);
  assert.equal(doc.today.reasons.rate_limited, 1);
  assert.ok(!JSON.stringify(doc).includes("sk-ant"), "never a key");
  assert.ok(env.db.writes > before);
  // another instance (this one forgetting what it knew) reads the doc and skips Anthropic too
  H.forgetAskHealth();
  model.status = 200;
  const calls = model.calls.length;
  await post({ request: "balance the 95-703 sections please" });
  assert.equal(model.calls.length, calls, "skipped from what the doc says");
  // that instance's first write carries its count (one write for what came while it waited)
  await post({ request: "balance the 95-703 sections please" });
  await env.runAfter();
  assert.equal(env.db.read(H.ASK_HEALTH_DOC).today.reasons.rate_limited, 3);
  // within the minute nothing more is written; the count waits in memory and goes with the next write
  await post({ request: "balance the 95-703 sections please" });
  await env.runAfter();
  assert.equal(env.db.read(H.ASK_HEALTH_DOC).today.reasons.rate_limited, 3, "at most one write a minute per instance");
  assert.equal((await H.askHealthView("claude-haiku-5-5")).today.reasons.rate_limited, 4, "Settings › System adds what waits");
  env.clock.advance(61_000);
  await post({ request: "balance the 95-703 sections please" });
  await env.runAfter();
  assert.equal(env.db.read(H.ASK_HEALTH_DOC).today.reasons.rate_limited, 5);
});

// ---------- the keys ----------
test("a saved key Anthropic refuses gives way to the server's key on the same question; it is skipped after, and Settings › System says so", async () => {
  fresh({ key: "both" });
  model.statusFor = { [STORED]: 401 };
  model.reply = TEXT;
  const r = await post({ request: Q });
  assert.deepEqual(model.keys, [STORED, SERVER], "the saved key first (the owner's choice), then the server's once");
  assert.equal(r.source, "model");
  assert.ok(r.plan.rows.length);
  // the refused call handed its reservation back (a 401 is never billed); the server's call was charged its usage
  const day = env.db.list("ask_budget")[0];
  assert.equal(day.calls, 2);
  assert.equal(day.microUsd, M.askCostMicroUsd({ input: 900, output: 40 }, M.ASK_PRICE_USD_PER_MTOK));
  // the next question goes straight to the server's key: the saved one is skipped for being refused
  await post({ request: Q });
  assert.deepEqual(model.keys.slice(2), [SERVER]);
  const h = await H.askHealthView("claude-haiku-5-5");
  assert.deepEqual(h.storedKeyRefused && [h.storedKeyRefused.fp, h.storedKeyRefused.status], [S.fingerprint(STORED), 401]);
  assert.deepEqual(h.skipping.map((s) => [s.fp, s.source, s.reason]), [[S.fingerprint(STORED), "stored", "bad_key"]]);
  const lines = ST.askHealthLines(h).map((l) => l.text);
  assert.ok(lines.some((l) => l.startsWith(`Anthropic refused the key saved under Settings › Model key (${S.fingerprint(STORED)}) at `) && l.endsWith("; Ask tries ANTHROPIC_API_KEY instead. Save a new key there, or remove it to use ANTHROPIC_API_KEY.")), lines.join("\n"));
  assert.ok(lines.some((l) => l.startsWith(`Ask is skipping Anthropic with the saved key (${S.fingerprint(STORED)}) until `)), lines.join("\n"));
  assert.equal(h.last.engine, "anthropic", "Anthropic answered, with the server's key");
  // a new key saved under Settings has a new fingerprint: tried at once
  seedModelKey(env, { key: "sk-ant-stored-key-2222222222" });
  model.statusFor = {};
  await post({ request: Q });
  assert.equal(model.keys.at(-1), "sk-ant-stored-key-2222222222");
});

test("a saved key switched off is never stood in for by the server's: Ask's model is off on purpose, and nothing is logged", async () => {
  fresh({ key: "both" });
  seedModelKey(env, { key: STORED, enabled: false });
  const r = await post({ request: "balance the 95-703 sections please" });
  assert.equal(r.answer, OFF_HINT);
  assert.equal(r.askDown, undefined);
  assert.equal(model.calls.length, 0);
  await env.runAfter();
  assert.equal(asks().length, 0);
});

// ---------- when the backup can't stand in ----------
test("the sentences when the backup can't stand in: this computer can't run it, it is downloading (how far), the question is too big, it failed", () => {
  const hint = NO_MODEL_HINT;
  const all = [
    [{ kind: "unsupported" }, /this computer can't run the backup \(it needs Chrome on a desktop or laptop whose graphics can run it\)/],
    [{ kind: "downloading", fraction: 0.42 }, /The backup is downloading to this computer \(42% so far\); once it is ready, Ask answers questions like this one with it\./],
    [{ kind: "downloading", fraction: null }, /The backup is downloading to this computer; once it is ready/],
    [{ kind: "waiting" }, /it downloads in the background while you work/],
    [{ kind: "off" }, /it can be downloaded in Settings, under "Ask backup on this computer"/],
    [{ kind: "ready" }, /ready now; ask again/],
    [{ kind: "too_large" }, /needs more of the schedule than the backup on this computer can read at once/],
    [{ kind: "error" }, /the backup on this computer couldn't answer either/],
  ];
  for (const [state, re] of all) {
    const t = B.askDownText(state, hint);
    assert.match(t, /^Ask's model is unavailable right now/, state.kind);
    assert.match(t, re, state.kind);
    assert.ok(t.includes(B.ASK_STILL_WORKS) && t.endsWith(hint), `${state.kind}: what still works, then the typed forms`);
    assert.doesNotMatch(t, /\b(?:4\d\d|5\d\d|429|HTTP|error code|Anthropic|Qwen|WebLLM|GPU)\b/, `${state.kind}: no codes or engine names in the chat`);
  }
  assert.equal(B.fitsBackup(8192 - 256 - 600), true);
  assert.equal(B.fitsBackup(8192 - 256 - 599), false);
});

test("an outage with no backup on this computer: the reply says so and carries askDown for the chat to word for this computer", async () => {
  fresh();
  model.status = 500;
  const r = await post({ request: "balance the 95-703 sections please" });
  assert.deepEqual([r.answer, r.askDown, r.localModel, r.modelTrouble], [B.askDownText({ kind: "none" }, DOWN_HINT), { why: "message", hint: DOWN_HINT }, undefined, true]);
  await env.runAfter();
  assert.deepEqual(asks().map((a) => [a.code, a.status, a.recovered]), [["api_down", 500, "fallback_message"]]);
});

test("the backup failing on this computer (or the prompt not fitting it): the chat says so, and the Logs entry the offer waited for is written", async () => {
  fresh();
  model.status = 503;
  const q = "balance the 95-703 sections please";
  const first = await post({ request: q, localModel: true });
  assert.ok(first.localModel);
  await env.runAfter();
  assert.equal(asks().length, 0, "nothing yet: the backup was handed the question");
  const durable = () => env.db.list("workspaces/ws1/scheduling_review_issues");
  assert.deepEqual(durable().map((entry) => entry.failure), ["model_unreachable"], "the hosted failure is durable before the browser responds");
  const wrongTerm = await fx.call(route, "POST", { email: fx.ERIN, body: {
    termId: "t2", request: q, localModel: true, localFailed: { promptHash: first.localModel.promptHash, why: "error" },
  } }, env);
  assert.equal(wrongTerm.status, 200, wrongTerm.text);
  await env.runAfter();
  assert.equal(durable().length, 1, "the offer cannot create a failure for another term");
  // the AskBox's report: the backup couldn't answer (sent with the pending offer still on the person's ask_rate row)
  const report = () => fx.call(route, "POST", { email: fx.ERIN, body: { termId: "t1", request: q, localModel: true, localFailed: { promptHash: first.localModel.promptHash, why: "error" } } }, env);
  const done = await report();
  assert.deepEqual([done.status, done.json.answer, done.json.plan], [200, null, null]);
  await env.runAfter();
  assert.deepEqual(asks().map((a) => [a.code, a.status, a.recovered, a.email, a.count]), [["api_down", 503, "fallback_message", fx.ERIN, 1]]);
  // the offer is used up: a second report (or a forged one) counts nothing more
  await report();
  await env.runAfter();
  assert.deepEqual(asks().map((a) => a.count), [1]);
  assert.deepEqual(durable().map(({ termId, failure, occurrences }) => [termId, failure, occurrences]).sort(),
    [["t1", "browser_error", 1], ["t1", "model_unreachable", 1]]);
  // the AskBox's own wiring
  const { readFileSync } = await import("node:fs");
  const box = readFileSync(new URL("../components/AskBox.tsx", import.meta.url), "utf8");
  assert.match(box, /localFailed: \{ promptHash: res\.localModel\.promptHash, why: "error" \}/);
  assert.match(box, /localFailed: \{ promptHash: res\.localModel\.promptHash, why: "too_large" \}/);
  assert.match(box, /m\.backupState\(\)/, "the sentence is worded for this computer");
});

// ---------- the advisor's Ask (no backup) ----------
test("the advisor's Ask: a failed model call is logged with its reason and said as the model being unavailable", async () => {
  fresh();
  model.status = 503;
  env.seed("access/ann@school.edu", fx.advisorDoc(["BIDA"], { access: "view", download: false, name: "Ann Advisor" }));
  const r = await fx.call(advisorRoute, "POST", { email: "ann@school.edu", params: { termId: "t1" }, body: { question: "Do Ada Lovelace and Grace Hopper share a class?" } }, env);
  assert.equal(r.status, 200, r.text);
  const { MODEL_UNAVAILABLE } = await import("./advisor-ask.ts");
  assert.equal(r.json.answer, MODEL_UNAVAILABLE);
  assert.match(MODEL_UNAVAILABLE, /^Ask's model is unavailable right now/);
  await env.runAfter();
  const a = asks();
  assert.deepEqual(a.map((x) => [x.code, x.status, x.recovered, x.role, x.email]), [["api_down", 503, "fallback_message", "advisor", null]]);
});

test("a used-up budget hands the question to the backup too (as before), named budget; it never starts the backup's download", async () => {
  fresh();
  // the day holds the least call but not this question's reservation
  process.env.ASK_DAILY_BUDGET_USD = String(AA.ASK_LEAST_RESERVE_MICRO / 1e6);
  try {
    const { first, final, ask_rate } = await viaBackup(Q, TEXT);
    assert.ok(first.localModel, "the backup takes it");
    assert.equal(first.modelTrouble, undefined, "a used-up budget is not Anthropic's trouble");
    assert.deepEqual(ask_rate.localOffers.map((o) => o.why), [{ reason: "budget", status: null, provider: null }]);
    assert.equal(model.calls.length, 0, "Anthropic is never asked past the budget");
    assert.ok(final.plan.rows.length);
    await env.runAfter();
    assert.deepEqual(asks().map((a) => [a.code, a.recovered]), [["budget", "local_backup"]]);
  } finally {
    delete process.env.ASK_DAILY_BUDGET_USD;
  }
});

// ---------- review of PR 2 ----------
test("a 429 ends the call at once: one request to Anthropic, no sleep through its retry-after, named rate_limited", async () => {
  fresh();
  model.status = 429;
  model.headers = { "retry-after-ms": "", "retry-after": "30" };
  const started = Date.now();
  const r = await post({ request: "balance the 95-703 sections please" });
  assert.ok(Date.now() - started < 5_000, `answered in ${Date.now() - started} ms`);
  assert.equal(model.calls.length, 1, "the SDK's retry never went out");
  assert.deepEqual(r.askDown, { why: "message", hint: DOWN_HINT });
  await env.runAfter();
  assert.deepEqual(asks().map((a) => [a.code, a.status]), [["rate_limited", 429]]);
});

test("a breaker opened inside the minute between writes is written after that answer; counts alone wait", async () => {
  fresh();
  model.reply = JSON.stringify({ answer: "Two sections are close." });
  const q = "balance the 95-703 sections please";
  await post({ request: q });
  await env.runAfter();
  // a success records the key's breaker as closed (until 0), so no older open one can be merged back in
  assert.deepEqual(env.db.read(H.ASK_HEALTH_DOC).breakers.filter((b) => b.until > 0), [], "Anthropic answered: written, nothing open");
  env.clock.advance(20_000);
  model.status = 503;
  await post({ request: q });
  await env.runAfter();
  const doc = env.db.read(H.ASK_HEALTH_DOC);
  assert.deepEqual(doc.breakers.map((b) => [b.reason, b.status, b.until > 0]), [["api_down", 503, true]], "the change of state did not wait out the minute");
  assert.equal(doc.takeover.reason, "api_down");
  // a question skipped by that breaker changes nothing but the counts: it waits for the next write
  await post({ request: q });
  await env.runAfter();
  assert.equal(env.db.read(H.ASK_HEALTH_DOC).today.reasons.api_down, 1);
  assert.equal((await H.askHealthView("claude-haiku-5-5")).today.reasons.api_down, 2);
});

test("a key skipped for a limit or a down API holds for every key: Ask reads as off (the backup is warmed), as the call skips them", async () => {
  fresh({ key: "both" });
  model.statusFor = { [STORED]: 503 };
  await post({ request: "balance the 95-703 sections please" });
  assert.ok(model.keys.length >= 1 && model.keys.every((k) => k === STORED), "a down API is down for both keys: the server's isn't tried");
  const a = await H.askApiAvailability();
  assert.deepEqual([a.usable, a.reason], [false, "api_down"]);
  assert.equal((await fx.call(route, "GET", { email: fx.ERIN }, env)).json.enabled, false);
  // a refused saved key gives way to the server's key, in both places
  fresh({ key: "both" });
  model.statusFor = { [STORED]: 401 };
  model.reply = TEXT;
  await post({ request: Q });
  assert.equal((await H.askApiAvailability()).usable, true);
  assert.equal((await fx.call(route, "GET", { email: fx.ERIN }, env)).json.enabled, true);
});

test("Settings › System's 'Anthropic refused the saved key' line lasts only while that key is still the one saved", async () => {
  fresh({ key: "both" });
  model.statusFor = { [STORED]: 401 };
  model.reply = TEXT;
  await post({ request: Q });
  assert.ok((await H.askHealthView("claude-haiku-5-5")).storedKeyRefused);
  removeModelKey(env);
  assert.equal((await H.askHealthView("claude-haiku-5-5")).storedKeyRefused, null, "removed: nothing of it is refused any more");
  seedModelKey(env, { key: "sk-ant-stored-key-2222222222" });
  assert.equal((await H.askHealthView("claude-haiku-5-5")).storedKeyRefused, null, "replaced: the new key isn't the refused one");
});

test("the backup's answer is logged as local_backup only once it is taken; a refused one (another prompt) is fallback_message", async () => {
  fresh();
  model.status = 503;
  const first = await post({ request: Q, localModel: true });
  assert.ok(first.localModel);
  // the same pending offer, answered for a prompt the route no longer builds (here: the request's words changed)
  const back = await fx.call(route, "POST", { email: fx.ERIN, body: { termId: "t1", runId: "r1", versionId: "v1", request: `${Q} now`, localModel: true, localAnswer: { text: TEXT, promptHash: first.localModel.promptHash } } }, env);
  assert.equal(back.status, 200, back.text);
  assert.equal(back.json.plan, null);
  await env.runAfter();
  assert.deepEqual(asks().map((a) => [a.code, a.status, a.recovered]), [["api_down", 503, "fallback_message"]]);
});

test("a Stop while the backup works still logs Anthropic's failure; a report with no offer behind it is charged to the hourly quota", async () => {
  fresh();
  model.status = 401;
  const first = await post({ request: Q, localModel: true });
  const report = (promptHash) => fx.call(route, "POST", { email: fx.ERIN, body: { termId: "t1", request: Q, localModel: true, localFailed: { promptHash, why: "stopped" } } }, env);
  const hits = () => env.db.read(`ask_rate/${fx.ERIN}`)?.hits?.length ?? 0;
  const before = hits();
  assert.equal((await report(first.localModel.promptHash)).status, 200);
  assert.equal(hits(), before, "the pending offer's own report is not charged");
  await env.runAfter();
  assert.deepEqual(asks().map((a) => [a.code, a.status, a.recovered]), [["bad_key", 401, "fallback_message"]]);
  assert.equal((await report("0".repeat(64))).status, 200);
  assert.equal(hits(), before + 1, "a report for no pending offer costs one question");
  await env.runAfter();
  assert.equal(asks()[0].count, 1, "and logs nothing");
  assert.ok(!env.db.list("workspaces/ws1/scheduling_review_issues").some((entry) => entry.failure === "browser_error"));
  const box = (await import("node:fs")).readFileSync(new URL("../components/AskBox.tsx", import.meta.url), "utf8");
  assert.match(box, /localFailed: \{ promptHash: res\.localModel\.promptHash, why: "stopped" \}/, "the AskBox reports its Stop");
});

test("the advisor's Stop (or closed tab) is nobody's failure: nothing logged, Settings › System unchanged", async () => {
  fresh();
  model.delayMs = 10_000;
  env.seed("access/ann@school.edu", fx.advisorDoc(["BIDA"], { access: "view", download: false, name: "Ann Advisor" }));
  for (const body of [{ question: "Do Ada Lovelace and Grace Hopper share a class?" }, { question: "could you sort out Ada Lovelace's schedule so it works better", auto: true }]) {
    const stop = new AbortController();
    const req = new Request("http://localhost/api/advisor/terms/t1/ask", { method: "POST", headers: { authorization: env.token("ann@school.edu"), "content-type": "application/json" }, body: JSON.stringify(body), signal: stop.signal });
    setTimeout(() => stop.abort(), 150);
    const started = Date.now();
    const res = await advisorRoute.POST(req, { params: Promise.resolve({ termId: "t1" }) });
    assert.ok(Date.now() - started < 5_000, "the route did not wait for the model");
    assert.equal(res.status, 200, await res.clone().text());
  }
  assert.ok(model.calls.length >= 1, "the model was asked");
  await env.runAfter();
  assert.equal(asks().length, 0);
  const h = await H.askHealthView("claude-haiku-5-5");
  assert.deepEqual([h.takeover, h.today.reasons.timeout], [null, 0]);
});

test("Settings › System's engine lines: who answers and why, today's counts, the key in use; owner powers only", async () => {
  const base = {
    model: "claude-haiku-5-5",
    provider: "anthropic",
    keySource: "server",
    serverKeys: [
      { envKey: "GROQ_API_KEY", provider: "groq", state: "not_set" },
      { envKey: "ANTHROPIC_API_KEY", provider: "anthropic", state: "ok", fp: "…a1b2" },
    ],
    baseUrlSet: false,
    // 2026-11-14 (re-review 2): each provider as recorded with the answer, the failure and today's counts
    last: { engine: "anthropic", at: "2026-11-09T20:42:00.000Z", reason: null, status: null, provider: "anthropic" },
    lastAnthropicAt: "2026-11-09T20:42:00.000Z",
    lastApiProvider: "anthropic",
    takeover: null,
    skipping: [],
    storedKeyRefused: null,
    serverKeyRefused: [],
    today: { day: "2026-11-09", engines: { anthropic: 12, local_backup: 3, data_answer: 0, fallback_message: 1 }, reasons: { no_key: 0, bad_key: 0, no_credit: 0, rate_limited: 0, timeout: 2, api_down: 2, request_too_large: 0, cut_off: 0, budget: 0, other: 0 }, providers: { engines: "anthropic", reasons: "anthropic" } },
  };
  const ok = ST.askHealthLines(base);
  assert.equal(ok[0].text, "Ask's engine: Anthropic (claude-haiku-5-5), last answer Nov 9, 2026, 3:42 PM ET.");
  assert.equal(ok[1].text, "Ask today (all servers, Pacific day): answered 12 by Anthropic, 3 by the backup, 1 with the message only; Anthropic couldn't be used: 2 timed out, 2 API down.");
  assert.equal(ok[2].text, "Ask's key: the server's ANTHROPIC_API_KEY (Anthropic).");
  assert.equal(ok[3].text, "ANTHROPIC_API_KEY is set and in the sk-ant-… format (…a1b2).");
  // 2026-11-14: one line per variable that is set (each named from the view), one line when none is
  const both = ST.askHealthLines({ ...base, serverKeys: [{ envKey: "GROQ_API_KEY", provider: "groq", state: "ok", fp: "…c3d4" }, base.serverKeys[1]] }).map((l) => l.text);
  assert.deepEqual(both.slice(2, 5), ["Ask's key: the server's GROQ_API_KEY (Groq).", "GROQ_API_KEY is set and in the gsk_… format (…c3d4).", "ANTHROPIC_API_KEY is set and in the sk-ant-… format (…a1b2)."]);
  const unset = { ...base, keySource: "none", serverKeys: base.serverKeys.map((k) => ({ envKey: k.envKey, provider: k.provider, state: "not_set" })) };
  assert.deepEqual(ST.askHealthLines(unset).slice(2, 4).map((l) => l.text), ["Ask's key: none usable.", "Neither GROQ_API_KEY nor ANTHROPIC_API_KEY is set on the server."]);
  assert.equal(ST.askReasonWords("no_key", null, unset), "no model key is set: none is saved under Settings › Model key, and neither GROQ_API_KEY nor ANTHROPIC_API_KEY is set");
  const wrong = { ...base, keySource: "none", serverKeys: [{ envKey: "GROQ_API_KEY", provider: "groq", state: "malformed", length: 30, problem: "it is an Anthropic key: put it in ANTHROPIC_API_KEY" }, unset.serverKeys[1]] };
  assert.equal(ST.askReasonWords("no_key", null, wrong), "the server's GROQ_API_KEY isn't in the expected gsk_… format: it is an Anthropic key: put it in ANTHROPIC_API_KEY");
  assert.deepEqual(ST.askHealthLines(wrong).slice(3, 4), [{ text: "GROQ_API_KEY is set but not in the gsk_… format (30 characters; it is an Anthropic key: put it in ANTHROPIC_API_KEY), so Ask can't use it. Correct it in the server's settings.", tone: "bad" }]);
  assert.ok(ST.askHealthLines({ ...base, keySource: "off" })[2].text.startsWith("Ask's key: none: Ask's model is switched off under Settings › Model key"));
  // the variable names come from the view, never from system-text.ts itself
  const textSrc = (await import("node:fs")).readFileSync(new URL("./system-text.ts", import.meta.url), "utf8");
  assert.ok(!/GROQ_API_KEY|ANTHROPIC_API_KEY/.test(textSrc), "system-text.ts names no key variable of its own");
  const down = ST.askHealthLines({ ...base, last: { engine: "local_backup", at: "2026-11-09T20:12:00.000Z", reason: "api_down", status: 503, provider: "anthropic" }, takeover: { since: "2026-11-09T20:10:00.000Z", reason: "api_down", status: 503, provider: "anthropic" }, baseUrlSet: true });
  assert.equal(down[0].text, "Ask's engine: the backup on staff computers since Nov 9, 2026, 3:10 PM ET, why: Anthropic's API couldn't be reached (HTTP 503) (last Anthropic answer Nov 9, 2026, 3:42 PM ET).");
  assert.equal(down[0].tone, "warn");
  assert.ok(down.some((l) => l.text.startsWith("ANTHROPIC_BASE_URL is set on the server")));
  assert.deepEqual(ST.askHealthLines(null), [{ text: "Ask's engine: couldn't be read just now.", tone: "warn" }]);
  // an older server's answer (a tab on this build after a rollback): serverKey where serverKeys and serverKeyRefused
  // are now; the lines go without them, never a crash
  const older = { ...base, serverKey: { state: "ok", fp: "…a1b2" } };
  delete older.serverKeys;
  delete older.serverKeyRefused;
  assert.deepEqual(ST.askHealthLines(older).slice(2).map((l) => l.text), ["Ask's key: the server's."]);
  assert.equal(ST.askReasonWords("no_key", null, { ...older, keySource: "none" }), "no model key could be used");
  // the route: the owner's powers only (an admin is refused), and the answer carries the view
  fresh();
  assert.equal((await fx.call(system, "GET", { email: fx.ERIN, path: "/api/owner/system" }, env)).status, 403);
  const res = await fx.call(system, "GET", { email: fx.SUPER, path: "/api/owner/system" }, env);
  assert.equal(res.status, 200);
  assert.deepEqual([res.json.askHealth.keySource, res.json.askHealth.model, res.json.askHealth.serverKeys.map((k) => [k.envKey, k.state])], ["stored", "claude-haiku-5-5", [["GROQ_API_KEY", "not_set"], ["ANTHROPIC_API_KEY", "not_set"]]]);
  // 2026-11-19: serverKey, the field serverKeys replaced, was sent for one release (2026-11-14's) and is gone
  assert.ok(!("serverKey" in res.json.askHealth), "the one-release field is no longer sent");
  assert.ok(!JSON.stringify(res.json).includes(STORED.slice(7)), "never the saved key");
});

test("PR #137 review: two questions on a cold instance both read the breaker the doc holds, never empty memory as fresh", async () => {
  fresh();
  model.status = 503; // a down API: a minute's breaker whatever the stand-in's retry-after says (a 429 here gets 1 ms)
  await post({ request: "balance the 95-703 sections please" });
  await env.runAfter();
  const fp = S.fingerprint(STORED);
  assert.deepEqual(env.db.read(H.ASK_HEALTH_DOC).breakers.map((b) => b.fp), [fp]);
  H.forgetAskHealth(); // a cold instance: nothing in memory yet
  // the doc read takes a moment, as Firestore's does: the second question arrives while the first read is under way
  const { adminDb } = await import("./firebaseAdmin.ts");
  const proto = Object.getPrototypeOf(adminDb().doc(H.ASK_HEALTH_DOC));
  const get = proto.get;
  proto.get = async function () {
    if (this.path === H.ASK_HEALTH_DOC) await new Promise((r) => setTimeout(r, 20));
    return get.call(this);
  };
  let both;
  try {
    both = await Promise.all([H.askBreakerFor(fp), H.askBreakerFor(fp)]);
  } finally {
    proto.get = get;
  }
  assert.deepEqual(both.map((b) => b?.reason), ["api_down", "api_down"], "the second waited for the first's read");
});

test("PR #137 review: a backup answer sent for a run no longer on screen is never logged as local_backup", async () => {
  fresh();
  model.status = 503;
  const first = await post({ request: Q, localModel: true });
  assert.ok(first.localModel);
  const back = await fx.call(route, "POST", { email: fx.ERIN, body: { termId: "t1", runId: "r0", versionId: "v1", request: Q, localModel: true, localAnswer: { text: TEXT, promptHash: first.localModel.promptHash } } }, env);
  assert.equal(back.status, 200, back.text);
  assert.equal(back.json.plan, null);
  await env.runAfter();
  assert.deepEqual(asks().map((a) => [a.code, a.status, a.recovered]), [["api_down", 503, "fallback_message"]]);
});

test("PR #137 review: Anthropic answering on an instance that never saw the breaker closes it for good, and the takeover too", async () => {
  fresh();
  model.status = 503;
  await post({ request: "balance the 95-703 sections please" });
  await env.runAfter();
  const fp = S.fingerprint(STORED);
  assert.ok(env.db.read(H.ASK_HEALTH_DOC).breakers.find((b) => b.fp === fp).until > 0, "open on file");
  H.forgetAskHealth(); // another instance: nothing in memory, no read yet
  H.noteApiAnswer({ fp, source: "stored" });
  await H.flushAskHealth();
  const doc = env.db.read(H.ASK_HEALTH_DOC);
  assert.equal(doc.breakers.find((b) => b.fp === fp).until, 0, "the write closed it, never copied the open one back");
  assert.equal(doc.takeover?.since ?? null, null, "and ended the takeover");
  H.forgetAskHealth();
  assert.equal(await H.askBreakerFor(fp), null, "a third instance reads it closed");
  assert.equal((await H.askHealthView("claude-haiku-5-5")).takeover, null);
});

// ---------- 2026-11-19 (review of #137) ----------
test("an answer re-stamps what this instance already holds closed: another instance's older failure never wins the merge", async () => {
  fresh({ key: "both" });
  env.clock.set(Date.UTC(2026, 10, 19, 15, 0)); // still, so each stamp reads exactly
  const [fp, serverFp] = [S.fingerprint(STORED), S.fingerprint(SERVER)];
  const saved = { fp, source: "stored", provider: "anthropic" };
  const servers = { fp: serverFp, source: "server", envKey: "ANTHROPIC_API_KEY", provider: "anthropic" };
  // instance A at T0: the server's key refused once and answering again (its refusal cleared), then the saved key
  // answers. All of it written, and read back: A trusts that read for 30 seconds
  const warn = console.warn;
  console.warn = () => {}; // the refusal's runtime-log line
  try {
    H.noteApiFailure(servers, { reason: "bad_key", status: 401, retryAfterMs: null });
  } finally {
    console.warn = warn;
  }
  H.noteApiAnswer(servers);
  H.noteApiAnswer(saved);
  await H.flushAskHealth();
  assert.deepEqual([await H.askBreakerFor(fp), await H.askBreakerFor(serverFp)], [null, null]);
  const d0 = env.db.read(H.ASK_HEALTH_DOC);
  assert.deepEqual([d0.breakers.map((b) => b.until), d0.storedKey.refused, d0.serverKeyRefused.ANTHROPIC_API_KEY.refused, d0.takeover.since], [[0, 0], false, false, null]);
  // instance B at T1, 5 seconds on: both keys refused, written as B writes it
  env.clock.advance(5_000);
  const t1 = env.clock.now();
  const open = (key) => ({ fp: key, reason: "bad_key", status: 401, until: t1 + H.ASK_BREAKER_BAD_KEY_MS, at: t1, provider: "anthropic" });
  env.seed(H.ASK_HEALTH_DOC, {
    ...d0,
    breakers: [open(fp), open(serverFp)],
    storedKey: { at: t1, fp, refused: true, status: 401 },
    serverKeyRefused: { ANTHROPIC_API_KEY: { at: t1, fp: serverFp, refused: true, status: 401 } },
    takeover: { at: t1, since: t1, reason: "bad_key", status: 401, provider: "anthropic" },
  });
  // A at T2, 5 seconds later and inside its read: both keys answer again
  env.clock.advance(5_000);
  const t2 = env.clock.now();
  assert.deepEqual([await H.askBreakerFor(fp), await H.askBreakerFor(serverFp)], [null, null], "A has not read B's write");
  H.noteApiAnswer(servers);
  H.noteApiAnswer(saved);
  await H.flushAskHealth();
  const doc = env.db.read(H.ASK_HEALTH_DOC);
  assert.deepEqual(doc.breakers.map((b) => [b.fp, b.until, b.at]).sort(), [[fp, 0, t2], [serverFp, 0, t2]].sort(), "both closes are the newer stamps");
  assert.deepEqual(doc.storedKey, { at: t2, fp, refused: false, status: null });
  assert.deepEqual(doc.serverKeyRefused, { ANTHROPIC_API_KEY: { at: t2, fp: serverFp, refused: false, status: null } });
  assert.deepEqual([doc.takeover.at, doc.takeover.since], [t2, null]);
  // A's next read folds nothing of B's back in, and Settings › System agrees with the answer it just gave
  env.clock.advance(H.ASK_HEALTH_READ_MS + 1_000);
  assert.deepEqual([await H.askBreakerFor(fp), await H.askBreakerFor(serverFp)], [null, null], "a key that just answered is never skipped");
  const h = await H.askHealthView("claude-haiku-5-5");
  assert.deepEqual([h.last.engine, h.takeover, h.skipping, h.storedKeyRefused, h.serverKeyRefused, h.usable], ["anthropic", null, [], null, [], true]);
  // and a third instance reads the same
  H.forgetAskHealth();
  assert.deepEqual([await H.askBreakerFor(fp), (await H.askHealthView("claude-haiku-5-5")).takeover], [null, null]);
});

test("a question asked in a second tab keeps the first tab's backup offer: both answers are logged local_backup, neither is charged again", async () => {
  fresh();
  model.status = 503;
  const Q2 = "x00000004 would do better in the morning section of 95-703, don't you think";
  const TEXT2 = JSON.stringify({ intents: [{ kind: "move", andrewId: "x00000004", course: "95-703", to: "best_feasible" }] });
  // post() clears the person's row first; from the second request on it must stay
  const send = (body) => fx.call(route, "POST", { email: fx.ERIN, body: { termId: "t1", runId: "r1", versionId: "v1", localModel: true, ...body } }, env);
  const row = () => env.db.read(`ask_rate/${fx.ERIN}`);
  const tab1 = await post({ request: Q, localModel: true });
  const tab2 = (await send({ request: Q2 })).json;
  assert.ok(tab1.localModel && tab2.localModel, "both tabs were offered their question");
  assert.notEqual(tab1.localModel.promptHash, tab2.localModel.promptHash);
  assert.deepEqual(row().localOffers.map((o) => [o.promptHash, o.why]), [tab1, tab2].map((t) => [t.localModel.promptHash, { reason: "api_down", status: 503, provider: "anthropic" }]));
  const hits = row().hits.length;
  assert.equal(hits, 2, "one hit a question");
  await env.runAfter();
  assert.equal(asks().length, 0, "nothing yet: the backup was handed both");
  // tab 1's backup answers after tab 2 asked: still the answer to its own offer
  const back1 = await send({ request: Q, localAnswer: { text: TEXT, promptHash: tab1.localModel.promptHash } });
  assert.deepEqual([back1.status, back1.json.source, back1.json.plan?.rows.length > 0], [200, "local", true], back1.text);
  await env.runAfter();
  assert.deepEqual(asks().map((a) => [a.code, a.status, a.recovered, a.count]), [["api_down", 503, "local_backup", 1]]);
  assert.deepEqual(row().localOffers.map((o) => o.promptHash), [tab2.localModel.promptHash], "tab 1's offer is used up, tab 2's waits");
  env.clock.advance(61_000); // the Logs write a kind at most once a minute; the offer waits 60
  const back2 = await send({ request: Q2, localAnswer: { text: TEXT2, promptHash: tab2.localModel.promptHash } });
  assert.deepEqual([back2.status, back2.json.source], [200, "local"], back2.text);
  await env.runAfter();
  assert.deepEqual(asks().map((a) => [a.code, a.recovered, a.count]), [["api_down", "local_backup", 2]], "tab 2's answer is logged too");
  assert.deepEqual([row().localOffers, row().hits.length], [[], hits], "neither answer was charged as a new question");
  // an offer is one answer's: the same answer sent again is a new question
  await send({ request: Q, localAnswer: { text: TEXT, promptHash: tab1.localModel.promptHash } });
  assert.equal(row().hits.length, hits + 1);
});

test("a person's pending backup offers: the newest 3, each for 60 minutes, one a prompt; an offer the build before made is still honoured", async () => {
  fresh();
  env.clock.set(Date.UTC(2026, 10, 19, 15, 0));
  assert.deepEqual([R.LOCAL_OFFERS_MAX, R.LOCAL_OFFER_MS], [3, 60 * 60_000]);
  const hash = (n) => String(n).repeat(64);
  const why = { reason: "api_down", status: 503, provider: "anthropic" };
  const row = () => env.db.read(`ask_rate/${fx.ERIN}`);
  env.seed(`ask_rate/${fx.ERIN}`, { hits: [1, 2], updatedAt: 2 });
  // four questions a second apart: the oldest offer is let go
  for (const n of [1, 2, 3, 4]) {
    await R.rememberLocalOffer(fx.ERIN, hash(n), why);
    env.clock.advance(1_000);
  }
  assert.deepEqual(row().localOffers.map((o) => o.promptHash), [hash(2), hash(3), hash(4)]);
  assert.deepEqual(row().hits, [1, 2], "the quota's hits stay as they were");
  assert.equal(await R.spendLocalOffer(fx.ERIN, hash(1)), null, "pushed out by three newer ones");
  assert.deepEqual(await R.spendLocalOffer(fx.ERIN, hash(3)), why);
  assert.equal(await R.spendLocalOffer(fx.ERIN, hash(3)), null, "an offer is spent once");
  assert.deepEqual(row().localOffers.map((o) => o.promptHash), [hash(2), hash(4)]);
  // the same prompt offered again: one entry, the newer
  await R.rememberLocalOffer(fx.ERIN, hash(2), { ...why, status: 500 });
  assert.deepEqual(row().localOffers.map((o) => [o.promptHash, o.why.status]), [[hash(4), 503], [hash(2), 500]]);
  // 60 minutes after it was made an offer is no longer one: its answer is a new question, and the next offer drops it
  env.clock.set(row().localOffers[0].at + R.LOCAL_OFFER_MS - 1);
  assert.deepEqual(await R.spendLocalOffer(fx.ERIN, hash(2)), { ...why, status: 500 }, "inside its 60 minutes");
  env.clock.advance(1);
  assert.equal(await R.spendLocalOffer(fx.ERIN, hash(4)), null, "60 minutes old");
  await R.rememberLocalOffer(fx.ERIN, hash(5), null);
  assert.deepEqual(row().localOffers.map((o) => o.promptHash), [hash(5)]);
  assert.deepEqual(await R.spendLocalOffer(fx.ERIN, hash(5)), { reason: "other", status: null, provider: null }, "an offer with no why");
  // the build before kept one offer in localOffer / localOfferWhy: its answer, arriving after the deploy, is still taken
  env.seed(`ask_rate/${fx.ERIN}`, { hits: [1, 2], localOffer: hash(7), localOfferWhy: { reason: "bad_key", status: 401, provider: "anthropic" } });
  await R.rememberLocalOffer(fx.ERIN, hash(8), why);
  assert.equal(await R.spendLocalOffer(fx.ERIN, hash(9)), null);
  assert.deepEqual(await R.spendLocalOffer(fx.ERIN, hash(7)), { reason: "bad_key", status: 401, provider: "anthropic" }, "the older build's offer, beside a newer one");
  assert.equal(await R.spendLocalOffer(fx.ERIN, hash(7)), null);
  assert.deepEqual([row().localOffer, row().localOfferWhy, row().localOffers.map((o) => o.promptHash), row().hits], [null, null, [hash(8)], [1, 2]]);
  // through the route: an answer to the older build's offer is logged local_backup and not charged again
  fresh();
  model.status = 503;
  const first = await post({ request: Q, localModel: true });
  env.seed(`ask_rate/${fx.ERIN}`, { hits: row().hits, localOffer: first.localModel.promptHash, localOfferWhy: { reason: "api_down", status: 503, provider: "anthropic" } });
  const back = await fx.call(route, "POST", { email: fx.ERIN, body: { termId: "t1", runId: "r1", versionId: "v1", request: Q, localModel: true, localAnswer: { text: TEXT, promptHash: first.localModel.promptHash } } }, env);
  assert.deepEqual([back.status, back.json.source], [200, "local"], back.text);
  await env.runAfter();
  assert.deepEqual(asks().map((a) => [a.code, a.status, a.recovered]), [["api_down", 503, "local_backup"]]);
  assert.deepEqual([row().hits.length, row().localOffer], [1, null]);
});

test("a backup answer or a Stop that comes 6 minutes after its offer (a second tab waited for the first to let go of the backup) is still the offer's: not charged again, and logged", async () => {
  const send = (body) => fx.call(route, "POST", { email: fx.ERIN, body: { termId: "t1", runId: "r1", versionId: "v1", request: Q, localModel: true, ...body } }, env);
  const hits = () => env.db.read(`ask_rate/${fx.ERIN}`).hits.length;
  for (const [late, source, recovered] of [
    [(promptHash) => ({ localAnswer: { text: TEXT, promptHash } }), "local", "local_backup"],
    [(promptHash) => ({ localFailed: { promptHash, why: "stopped" } }), "rules", "fallback_message"],
  ]) {
    fresh();
    model.status = 503;
    const first = await post({ request: Q, localModel: true });
    assert.ok(first.localModel, "the question was offered to the backup");
    assert.equal(hits(), 1);
    env.clock.advance(6 * 60_000);
    const back = await send(late(first.localModel.promptHash));
    assert.deepEqual([back.status, back.json.source], [200, source], back.text);
    assert.equal(hits(), 1, "the late reply is the same question");
    await env.runAfter();
    assert.deepEqual(asks().map((a) => [a.code, a.status, a.recovered]), [["api_down", 503, recovered]]);
  }
});

test("a server key answering on an instance that holds no record for it is stamped clean: another instance's older refusal never wins the merge", async () => {
  fresh({ key: "server" });
  env.clock.set(Date.UTC(2026, 10, 19, 15, 0)); // still, so each stamp reads exactly
  const serverFp = S.fingerprint(SERVER);
  const servers = { fp: serverFp, source: "server", envKey: "ANTHROPIC_API_KEY", provider: "anthropic" };
  // instance A at T0: the key answers, as it always has. Written, and read back
  H.noteApiAnswer(servers);
  await H.flushAskHealth();
  assert.equal(await H.askBreakerFor(serverFp), null);
  const d0 = env.db.read(H.ASK_HEALTH_DOC);
  assert.notEqual(d0.serverKeyRefused?.ANTHROPIC_API_KEY?.refused, true, "no refusal anywhere");
  // instance B at T1: the key refused, written as B writes it
  env.clock.advance(5_000);
  const t1 = env.clock.now();
  env.seed(H.ASK_HEALTH_DOC, {
    ...d0,
    breakers: [{ fp: serverFp, reason: "bad_key", status: 401, until: t1 + H.ASK_BREAKER_BAD_KEY_MS, at: t1, provider: "anthropic" }],
    serverKeyRefused: { ANTHROPIC_API_KEY: { at: t1, fp: serverFp, refused: true, status: 401 } },
    takeover: { at: t1, since: t1, reason: "bad_key", status: 401, provider: "anthropic" },
  });
  // A at T2, inside its read: the key answers again
  env.clock.advance(5_000);
  const t2 = env.clock.now();
  H.noteApiAnswer(servers);
  await H.flushAskHealth();
  const doc = env.db.read(H.ASK_HEALTH_DOC);
  assert.deepEqual(doc.serverKeyRefused.ANTHROPIC_API_KEY, { at: t2, fp: serverFp, refused: false, status: null });
  env.clock.advance(H.ASK_HEALTH_READ_MS + 1_000);
  assert.deepEqual((await H.askHealthView("claude-haiku-5-5")).serverKeyRefused, []);
  // a record held for another value of the variable is left alone: an answer from the older value clears nothing
  const other = S.fingerprint("sk-ant-server-key-2222222222");
  const d1 = env.db.read(H.ASK_HEALTH_DOC);
  env.clock.advance(5_000);
  const t3 = env.clock.now();
  env.seed(H.ASK_HEALTH_DOC, { ...d1, serverKeyRefused: { ANTHROPIC_API_KEY: { at: t3, fp: other, refused: true, status: 401 } } });
  env.clock.advance(H.ASK_HEALTH_READ_MS + 1_000);
  await H.askBreakerFor(serverFp); // A reads it
  H.noteApiAnswer(servers);
  await H.flushAskHealth();
  assert.deepEqual(env.db.read(H.ASK_HEALTH_DOC).serverKeyRefused.ANTHROPIC_API_KEY, { at: t3, fp: other, refused: true, status: 401 });
});
