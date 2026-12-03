// node --test src/lib/ask-groq.test.mjs — 2026-11-14: Ask on Groq (openai/gpt-oss-120b), the provider picked by the key's
// shape (src/lib/ask-providers.ts, secrets.ts, ask-model.ts, ask-health.ts, system-text.ts). Against the in-memory
// Firestore and local stand-ins for Groq (the test hooks' groqBaseUrl) and Anthropic (ANTHROPIC_BASE_URL); nothing leaves
// the machine, and without a stand-in a Groq call goes to a local port nothing listens on:
//   - a gsk_ key asks Groq: the request carries the reply schema as best-effort json_schema (strict false: strict mode
//     refuses the schema's root anyOf), low reasoning effort and the output cap as max_tokens; the answer is charged at
//     its usage;
//   - one request's size per provider: a key whose provider can't take the request in one call is skipped before
//     anything is reserved (request_too_large), the next key or the backup answers, no breaker opens; the early check
//     reads the loosest engine, the other term's block goes over the first key's;
//   - the new reasons: a 413 (request_too_large), Anthropic's credit-balance 400 (no_credit), an answer cut off at the
//     output cap (cut_off); refusals that are never billed hand their reservation back (401, 413, 429, no credit);
//   - every list of reasons holds every reason; Settings › System names the provider.
//   - the re-review (2026-11-14): Settings › System names the provider each answer and failure came from (the walk
//     reaches the server's Anthropic key behind a saved Groq key); a size skip earlier in the walk is what the call
//     throws whatever the next key's failure; Groq's 400 for a reply that ran out of max_tokens is cut_off; the other
//     term's block goes only when that lets the first key answer; the staff Ask says "too broad", never "unavailable".
//   - re-review 3: before the request is built only a refused key holds the gate; a question over every key's cap is too
//     broad behind a refused key too; a typed change's "who" the model never read gets the shared reader's plan; a lost
//     reservation is no provider's failure.
//   - one shared server key (GROQ_API_KEY, the same day): the keys' order (saved, GROQ_API_KEY, ANTHROPIC_API_KEY); a
//     refused key or one with no credit gives way to the next whatever its source, at the call and the gate alike; a
//     server key refused is remembered by its variable; the SDK only ever sees the key Ask passes; no key leaks.
//   - 2026-11-19 (review of #149): the saved key's refused line names the server key Ask tries instead, never one
//     that gave way too.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { seedModelKey } = await import("./secrets-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { pacificDay } = await import("./audit-chain.ts");
const { serverNow } = await import("./clock.ts");
const { ASK_MAX_INPUT_TOKENS, ASK_MAX_OUTPUT_TOKENS, estimateTokens } = await import("./assistant-limits.ts");
const P = await import("./ask-providers.ts");
const M = await import("./ask-model.ts");
const { PRIVACY_SYSTEM_NOTE } = await import("./ask-privacy.ts");
const H = await import("./ask-health.ts");
const S = await import("./secrets.ts");
const B = await import("./ask-backup-text.ts");
const AA = await import("./assistant-ask.ts");
const ST = await import("./system-text.ts");
const FL = await import("./failure-log.ts");
const FT = await import("./failure-text.ts");
const route = await import(new URL("../app/api/assistant/ask/route.ts", import.meta.url).href);
const advisorRoute = await import(new URL("../app/api/advisor/terms/[termId]/ask/route.ts", import.meta.url).href);
const systemRoute = await import(new URL("../app/api/owner/system/route.ts", import.meta.url).href);
const secretsRoute = await import(new URL("../app/api/settings/secrets/route.ts", import.meta.url).href);

const GROQ = `gsk_${"a1B2c3D4".repeat(6)}0000`; // Groq's shape: gsk_ and 52 characters
const SERVER = "sk-ant-server-key-1111111111";
const ENV_GROQ = `gsk_${"e5F6g7H8".repeat(6)}1111`; // the server's GROQ_API_KEY: another Groq key

// ---------- the Groq stand-in: POST …/openai/v1/chat/completions, OpenAI-shaped answers and errors ----------
const groq = { calls: [], auth: [], paths: [], content: "", finish: "stop", usage: { prompt_tokens: 900, completion_tokens: 300 }, status: 200, message: "stand-in", headers: {}, error: {} };
const groqServer = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    groq.calls.push(JSON.parse(body));
    groq.auth.push(req.headers.authorization);
    groq.paths.push(req.url);
    if (groq.status !== 200) {
      res.writeHead(groq.status, { "content-type": "application/json", ...groq.headers });
      res.end(JSON.stringify({ error: { message: groq.message, type: groq.status === 429 || groq.status === 413 ? "tokens" : "invalid_request_error", ...groq.error } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "chatcmpl-test",
        object: "chat.completion",
        created: 1,
        model: "openai/gpt-oss-120b",
        choices: [{ index: 0, message: { role: "assistant", content: groq.content, reasoning: "The request asks about the sections." }, finish_reason: groq.finish }],
        usage: { ...groq.usage, total_tokens: groq.usage.prompt_tokens + groq.usage.completion_tokens, completion_tokens_details: { reasoning_tokens: 40 } },
      }),
    );
  });
});
await new Promise((resolve) => groqServer.listen(0, "127.0.0.1", resolve));
after(() => groqServer.close());
const GROQ_BASE = `http://127.0.0.1:${groqServer.address().port}/openai/v1`;

// ---------- the Anthropic stand-in: an answer, or the 400 an account with no credit gets ----------
const anthropic = { calls: [], status: 200, message: "stand-in", reply: '{"answer":"From Anthropic."}' };
const anthropicServer = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    anthropic.calls.push(JSON.parse(body));
    if (anthropic.status !== 200) {
      res.writeHead(anthropic.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: anthropic.message } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: anthropic.reply }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 900, output_tokens: 40 } }));
  });
});
await new Promise((resolve) => anthropicServer.listen(0, "127.0.0.1", resolve));
after(() => anthropicServer.close());

const CREDIT = "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.";
const SYS = "You answer from the rows given.";
const PROMPT = "Which sections are close to full?";

let env;
/** The fixture world with a model key: "groq" (a gsk_ key saved and on), "both" (that and the server's Anthropic key),
 *  "anthropic" (the server's only), or "none"; `envGroq`: a GROQ_API_KEY value to set as well; both stand-ins reset. */
function fresh({ key = "groq", envGroq = null } = {}) {
  env = installTestFirestore();
  env.clock.set(Date.UTC(2026, 10, 14, 20, 0)); // still, so a breaker's length reads exactly
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.SUPER, "ann@school.edu"]) forgetNoAccess(e);
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.GROQ_API_KEY;
  delete process.env.ASK_DAILY_BUDGET_USD;
  if (key === "groq" || key === "both") seedModelKey(env, { key: GROQ });
  if (key === "anthropic" || key === "both") process.env.ANTHROPIC_API_KEY = SERVER;
  if (envGroq) process.env.GROQ_API_KEY = envGroq;
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${anthropicServer.address().port}/v1`;
  globalThis.__schedulerTestHooks.groqBaseUrl = GROQ_BASE;
  Object.assign(groq, { calls: [], auth: [], paths: [], content: '{"answer":"Two sections are close."}', finish: "stop", usage: { prompt_tokens: 900, completion_tokens: 300 }, status: 200, message: "stand-in", headers: {}, error: {} });
  Object.assign(anthropic, { calls: [], status: 200, message: "stand-in", reply: '{"answer":"From Anthropic."}' });
  M.forgetAskStats();
  FL.forgetFailureLog();
  S.forgetSecrets();
  return env;
}
after(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.GROQ_API_KEY;
});
const today = () => pacificDay(serverNow());
const budget = () => env.db.read(`${M.ASK_BUDGET}/${M.askBudgetDocId("ws1", today())}`);
/** 2026-11-20 (ask-privacy.ts): every hosted call carries its roster; these prompts name no student. */
const ROSTER = { students: [] };
/** The system prompt as sent: the privacy note in front of it (2026-11-20). Reservations are sized on what is sent. */
const SENT_SYS = `${PRIVACY_SYSTEM_NOTE}\n${SYS}`;
const ask = (opts = {}) => M.callAskModel({ system: SYS, prompt: PROMPT, workspaceId: "ws1", people: ROSTER, ...opts });
const caught = async (p) => {
  try {
    await p;
  } catch (e) {
    return e;
  }
  assert.fail("expected a throw");
};
const post = async (body, email = fx.ERIN) => {
  env.db.unseed(`ask_rate/${email}`); // the hourly quota is not what these tests are about
  const r = await fx.call(route, "POST", { email, body: { termId: "t1", runId: "r1", versionId: "v1", ...body } }, env);
  assert.equal(r.status, 200, r.text);
  return r.json;
};

// ---------- the providers ----------
test("the key's shape picks the provider: sk-ant- is Anthropic's claude-haiku-5-5, gsk_ is Groq's openai/gpt-oss-120b", () => {
  assert.equal(P.providerOfKey(GROQ), "groq");
  assert.equal(P.providerOfKey(SERVER), "anthropic");
  for (const other of ["sk-proj-0000", "gsk-0000", "", "GSK_0000"]) assert.equal(P.providerOfKey(other), null, other);
  assert.deepEqual(P.ASK_PROVIDERS.anthropic, { name: "Anthropic", prefix: "sk-ant-", model: "claude-haiku-5-5", window: { kind: "input", cap: ASK_MAX_INPUT_TOKENS } });
  assert.deepEqual(P.ASK_PROVIDERS.groq, { name: "Groq", prefix: "gsk_", model: "openai/gpt-oss-120b", window: { kind: "tpm", tokensPerMinute: 8_000, margin: 300 } });
  assert.equal(S.modelKeyOf(GROQ), GROQ);
});

test("the saved key's provider: the candidates and Settings › Model key say which; the server's keys, GROQ_API_KEY before ANTHROPIC_API_KEY, each by its variable", async () => {
  fresh({ key: "both" });
  assert.deepEqual((await S.modelKeyCandidates()).map((c) => [c.source, c.provider, c.envKey]), [["stored", "groq", null], ["server", "anthropic", "ANTHROPIC_API_KEY"]]);
  // 2026-11-14: the saved key (on), then GROQ_API_KEY, then ANTHROPIC_API_KEY
  process.env.GROQ_API_KEY = ENV_GROQ;
  assert.deepEqual((await S.modelKeyCandidates()).map((c) => [c.source, c.provider, c.envKey, c.fp]), [["stored", "groq", null, S.fingerprint(GROQ)], ["server", "groq", "GROQ_API_KEY", S.fingerprint(ENV_GROQ)], ["server", "anthropic", "ANTHROPIC_API_KEY", S.fingerprint(SERVER)]]);
  // the same value saved and in the environment: one candidate, the saved one (its switch and its refused line apply)
  process.env.GROQ_API_KEY = GROQ;
  assert.deepEqual((await S.modelKeyCandidates()).map((c) => [c.source, c.envKey]), [["stored", null], ["server", "ANTHROPIC_API_KEY"]]);
  delete process.env.GROQ_API_KEY;
  const status = await S.secretsStatus();
  assert.equal(status.model.provider, "groq");
  assert.ok(!JSON.stringify(status).includes(GROQ.slice(4)), "never the key");
  const page = (await import("node:fs")).readFileSync(new URL("../app/(app)/settings/ModelKey.tsx", import.meta.url), "utf8");
  assert.match(page, /saved\.provider \? `\$\{ASK_PROVIDERS\[saved\.provider\]\.name\} key · ` : ""/, "the panel names whose key is saved");
});

// ---------- the Groq call ----------
test("a gsk_ key asks Groq: best-effort json_schema (strict false), low reasoning effort, the output cap as max_tokens; charged at its usage", async () => {
  fresh();
  const schema = AA.staffAskJsonSchema();
  const out = await ask({ schema });
  assert.deepEqual(out, { text: '{"answer":"Two sections are close."}', source: "model" });
  assert.equal(anthropic.calls.length, 0, "Anthropic is never asked with a Groq key");
  assert.deepEqual(groq.paths, ["/openai/v1/chat/completions"]);
  assert.deepEqual(groq.auth, [`Bearer ${GROQ}`]);
  const sent = groq.calls[0];
  assert.equal(sent.model, "openai/gpt-oss-120b");
  assert.equal(sent.max_tokens, ASK_MAX_OUTPUT_TOKENS);
  assert.equal(sent.reasoning_effort, "low");
  assert.equal(sent.response_format.type, "json_schema");
  assert.equal(sent.response_format.json_schema.strict, false, "strict mode refuses the schema's root anyOf (EGM blocker)");
  assert.equal(sent.response_format.json_schema.name, "ask_reply");
  assert.deepEqual(sent.response_format.json_schema.schema, schema);
  assert.deepEqual(sent.messages.map((m) => [m.role, m.content]), [["system", SENT_SYS], ["user", PROMPT]]);
  assert.equal(sent.temperature, undefined);
  const day = budget();
  assert.deepEqual([day.calls, day.inFlight, day.inputTokens, day.outputTokens, day.microUsd], [1, 0, 900, 300, M.askCostMicroUsd({ input: 900, output: 300 }, M.ASK_PRICE_USD_PER_MTOK)]);
  // without a schema (the advisor's question), no response_format at all
  await ask();
  assert.equal(groq.calls[1].response_format, undefined);
  // Settings › System: Groq answered
  assert.equal((await H.askHealthView()).last.engine, "anthropic", "the stored engine id means the API model");
});

test("without a stand-in a Groq call goes to a local port nothing listens on: no test reaches Groq", async () => {
  installTestFirestore();
  assert.equal(globalThis.__schedulerTestHooks.groqBaseUrl, "http://127.0.0.1:9/openai/v1", "what the test hooks hold until a test points them at its stand-in");
  fresh();
  globalThis.__schedulerTestHooks.groqBaseUrl = "http://127.0.0.1:9/openai/v1";
  const e = await caught(ask());
  assert.equal(H.askApiErrorOf(e)?.reason, "api_down");
  assert.equal(groq.calls.length, 0);
});

test("the staff Ask route through Groq: the answer is the model's, Settings › System names Groq and its model", async () => {
  fresh();
  const r = await post({ request: "balance the 95-703 sections please" });
  assert.deepEqual([r.answer, r.source], ["Two sections are close.", "model_words"], "the model's own words, checked against nothing (review of PR 170)");
  assert.equal(groq.calls.length, 1);
  assert.equal(groq.calls[0].response_format.json_schema.strict, false);
  const h = await H.askHealthView();
  assert.deepEqual([h.provider, h.model, h.last.engine], ["groq", "openai/gpt-oss-120b", "anthropic"]);
  const lines = ST.askHealthLines(h).map((l) => l.text);
  assert.match(lines[0], /^Ask's engine: Groq \(openai\/gpt-oss-120b\), last answer /);
  assert.match(lines[1], /^Ask today \(all servers, Pacific day\): answered 1 by Groq\.$/);
  assert.ok(lines.some((l) => l.startsWith("Ask's key: the one saved under Settings › Model key.")), lines.join("\n"));
});

// ---------- refusals, named; the unbilled ones hand their reservation back ----------
test("Groq's refusals, named: 401 bad_key, 413 request_too_large, 429 rate_limited (its retry-after, one request); none billed, so each reservation goes back", async () => {
  for (const [status, headers, reason, breaker] of [
    [401, {}, "bad_key", H.ASK_BREAKER_BAD_KEY_MS],
    [413, {}, "request_too_large", 0],
    [429, { "retry-after": "8" }, "rate_limited", 8_000],
  ]) {
    fresh();
    Object.assign(groq, { status, headers, message: status === 413 ? "Request too large for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Requested 9100" : "stand-in" });
    const e = await caught(ask());
    const named = H.askApiErrorOf(e);
    assert.deepEqual([named?.reason, named?.status], [reason, status], String(status));
    assert.match(named.message, /Groq/, "the message names Groq");
    assert.equal(groq.calls.length, 1, `${status}: one request, no retry`);
    const day = budget();
    assert.deepEqual([day.calls, day.microUsd, day.inFlight, day.inputTokens, day.outputTokens], [1, 0, 0, 0, 0], `${status}: never billed, nothing kept, no tokens`);
    const open = await H.askBreakerFor(S.fingerprint(GROQ));
    assert.equal(open ? open.until - serverNow() : 0, breaker, `${status}: the breaker`);
  }
});

test("Anthropic's 'credit balance is too low' is no_credit: its reservation goes back, the key is skipped as long as a refused one", async () => {
  fresh({ key: "anthropic" });
  Object.assign(anthropic, { status: 400, message: CREDIT });
  const e = await caught(ask());
  assert.deepEqual([H.askApiErrorOf(e)?.reason, H.askApiErrorOf(e)?.status], ["no_credit", 400]);
  assert.match(e.message, /^Anthropic says the account has no credit left\.$/);
  assert.deepEqual([budget().microUsd, budget().calls], [0, 1]);
  const open = await H.askBreakerFor(S.fingerprint(SERVER));
  assert.deepEqual([open?.reason, open && open.until - serverNow()], ["no_credit", H.ASK_BREAKER_BAD_KEY_MS]);
  // skipped meanwhile: no call
  assert.equal(H.askApiErrorOf(await caught(ask()))?.reason, "no_credit");
  assert.equal(anthropic.calls.length, 1);
  // a 400 that says anything else is still other, and keeps its reservation
  fresh({ key: "anthropic" });
  Object.assign(anthropic, { status: 400, message: "messages: text content blocks must be non-empty" });
  assert.equal(H.askApiErrorOf(await caught(ask()))?.reason, "other");
  assert.equal(budget().microUsd, M.askReserveMicroUsd(SENT_SYS, PROMPT, M.ASK_PRICE_USD_PER_MTOK).total);
});

test("an answer cut off at the output cap (or empty) is cut_off: charged at its usage, logged, and the backup takes the question", async () => {
  for (const [content, finish] of [
    ['{"intents":[{"kind":"move","andrewId":"x00', "length"],
    ["", "length"],
    ["", "stop"],
  ]) {
    fresh();
    Object.assign(groq, { content, finish, usage: { prompt_tokens: 900, completion_tokens: ASK_MAX_OUTPUT_TOKENS } });
    const warn = console.warn;
    const warned = [];
    console.warn = (...a) => warned.push(a.join(" "));
    let e;
    try {
      e = await caught(ask({ localOk: true }));
    } finally {
      console.warn = warn;
    }
    const offer = M.localOfferOf(e);
    assert.ok(offer, `${finish}: the backup is offered the question`);
    assert.equal(H.askApiErrorOf(offer.reason)?.reason, "cut_off");
    assert.deepEqual(warned, [`[ask] groq's answer was cut off: ${ASK_MAX_OUTPUT_TOKENS} output tokens of ${ASK_MAX_OUTPUT_TOKENS} (finish: ${finish})`]);
    assert.equal(budget().microUsd, M.askCostMicroUsd({ input: 900, output: ASK_MAX_OUTPUT_TOKENS }, M.ASK_PRICE_USD_PER_MTOK), "billed: charged at its usage");
    const { since, ...counts } = M.askStats();
    assert.ok(since);
    assert.deepEqual(counts, { calls: 1, timeouts: 0, failures: 1, budgetRefusals: 0 });
    assert.equal(await H.askBreakerFor(S.fingerprint(GROQ)), null, "no breaker: the next question tries again");
  }
});

// ---------- one request's size ----------
test("one request's window: Groq's 8K tokens a minute hold the prompt and schema with the slack, the output cap and the margin; Anthropic's 20K; the backup's 7,336", async () => {
  // ceil((system + prompt + schema) × 1.25) + 1,000 + 300 ≤ 8,000
  assert.equal(M.askInputCap("groq"), Math.floor((8000 - ASK_MAX_OUTPUT_TOKENS - 300) / 1.25));
  assert.equal(M.askInputCap("groq"), 5360);
  const schema = AA.staffAskJsonSchema();
  assert.equal(M.askInputCap("groq", schema), 5360 - estimateTokens(JSON.stringify(schema)));
  assert.equal(M.askInputCap("anthropic", schema), ASK_MAX_INPUT_TOKENS, "Anthropic's cap is on the prompt alone, as before");
  assert.equal(M.ASK_BACKUP_INPUT_CAP, 7336);
  assert.ok(B.fitsBackup(M.ASK_BACKUP_INPUT_CAP) && !B.fitsBackup(M.ASK_BACKUP_INPUT_CAP + 1), "the backup's own rule");
  // the early check's caps, from the keys (never the breaker)
  fresh({ key: "groq" });
  assert.deepEqual(await M.askInputCaps({}), { first: 5360, loosest: 5360 });
  assert.deepEqual(await M.askInputCaps({ localOk: true }), { first: 5360, loosest: 7336 }, "the backup may stand in");
  fresh({ key: "both" });
  assert.deepEqual(await M.askInputCaps({ schema, localOk: true }), { first: M.askInputCap("groq", schema), loosest: ASK_MAX_INPUT_TOKENS });
  fresh({ key: "anthropic" });
  assert.deepEqual(await M.askInputCaps({ localOk: true }), { first: ASK_MAX_INPUT_TOKENS, loosest: ASK_MAX_INPUT_TOKENS });
  fresh({ key: "none" });
  assert.deepEqual(await M.askInputCaps({}), { first: ASK_MAX_INPUT_TOKENS, loosest: ASK_MAX_INPUT_TOKENS });
  assert.deepEqual(await M.askInputCaps({ localOk: true }), { first: 7336, loosest: 7336 }, "only the backup can answer");
});

test("a request over Groq's window: Groq is skipped before anything is reserved (request_too_large, no breaker), the next key answers; alone, the backup takes it", async () => {
  const big = "x".repeat(4 * 5400); // 5,400 tokens: over Groq's 5,360, far under Anthropic's 20K and the backup's 7,336
  fresh({ key: "both" });
  const r = await ask({ prompt: big });
  assert.deepEqual(r, { text: '{"answer":"From Anthropic."}', source: "model" });
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [0, 1], "Groq never asked; the server's Anthropic key answered");
  assert.equal(budget().calls, 1, "one reservation: Anthropic's");
  assert.equal(await H.askBreakerFor(S.fingerprint(GROQ)), null);
  assert.equal((await H.askApiAvailability()).usable, true);
  // the Groq key alone: nothing reserved, no breaker, Ask still reads as usable; with a backup, it is offered the question
  fresh({ key: "groq" });
  const e = await caught(ask({ prompt: big }));
  const named = H.askApiErrorOf(e);
  assert.deepEqual([named?.reason, named?.skipped], ["request_too_large", true]);
  assert.equal(groq.calls.length, 0);
  assert.equal(budget(), undefined, "nothing reserved");
  assert.equal(await H.askBreakerFor(S.fingerprint(GROQ)), null);
  assert.equal((await H.askApiAvailability()).usable, true, "a question that fits still goes to Groq");
  assert.equal((await H.askHealthView()).today.reasons.request_too_large, 1);
  const offer = M.localOfferOf(await caught(ask({ prompt: big, localOk: true })));
  assert.equal(H.askApiErrorOf(offer?.reason)?.reason, "request_too_large");
  // a question that fits goes to Groq as before
  assert.equal((await ask()).source, "model");
  assert.equal(groq.calls.length, 1);
});

test("the staff Ask's early check reads the loosest engine: over Groq's window but within the backup's, offered to the backup; without one, refused up front; the other term's block goes over the first key's", async () => {
  const catalog = { students: [{ andrewId: "x00000001", program: "BIDA" }], sections: [{ key: "95-703 A", course: "95-703", section: "A", capacity: 30 }], programs: ["BIDA"] };
  const other = { name: "Spring 2027", status: "final", catalog: { ...catalog, sections: [...catalog.sections, { key: "95-703 B", course: "95-703", section: "B", capacity: 30 }] }, unplaced: [], assignments: [] };
  const request = "how full is 95-703 A right now";
  const size = (context, withOther) => estimateTokens(AA.STAFF_SYSTEM) + estimateTokens(AA.staffAskPrompt(request, catalog, [], [], context, [], withOther ? other : null));
  const schema = AA.requestAskSchema(request, catalog, [], null, [], []);
  const call = (localOk) => ({ workspaceId: "ws1", localOk, people: { students: catalog.students } });
  // a prompt between Groq's window and the backup's
  fresh({ key: "groq" });
  const groqCap = M.askInputCap("groq", schema);
  const pad = "x".repeat(4 * (groqCap + 200 - size("", false)));
  assert.ok(size(pad, false) > groqCap && size(pad, false) <= M.ASK_BACKUP_INPUT_CAP, String(size(pad, false)));
  const offered = M.localOfferOf(await caught(AA.translateAskIntents(request, catalog, [], [], pad, [], null, call(true))));
  assert.ok(offered, "the backup is offered the question");
  assert.equal(H.askApiErrorOf(offered.reason)?.reason, "request_too_large");
  assert.equal(groq.calls.length, 0);
  const refused = await AA.translateAskIntents(request, catalog, [], [], pad, [], null, call(false));
  assert.match(refused.error ?? "", new RegExp(`^That request is too large for Ask \\(\\d+ tokens, cap ${groqCap}\\)\\.`));
  assert.equal(groq.calls.length, 0);
  // the other term's block: kept while the whole fits the first key's provider, dropped when only the rest does
  let n = 4 * (groqCap - size("", false));
  while (size("x".repeat(n), false) > groqCap) n -= 4;
  const tight = "x".repeat(n);
  assert.ok(size(tight, true) > groqCap, "with the other term's block it is over Groq's window");
  const t = await AA.translateAskIntents(request, catalog, [], [], tight, [], other, call(true));
  assert.equal(t.answer, "Two sections are close.");
  assert.equal(groq.calls.length, 1);
  assert.doesNotMatch(groq.calls[0].messages[1].content, /Other term Spring 2027/, "dropped: Groq answers about the term on screen");
  const small = await AA.translateAskIntents(request, catalog, [], [], "", [], other, call(true));
  assert.equal(small.answer, "Two sections are close.");
  assert.match(groq.calls[1].messages[1].content, /Other term Spring 2027/, "a prompt that fits keeps it");
  // re-review: dropped only when that lets the first key answer. Still over Groq's window without it, the whole prompt
  // goes to the engine that answers: the backup here, the server's Anthropic key with both keys
  const over = "x".repeat(n + 4 * 100);
  assert.ok(size(over, false) > groqCap && size(over, true) <= M.ASK_BACKUP_INPUT_CAP, String(size(over, true)));
  const whole = M.localOfferOf(await caught(AA.translateAskIntents(request, catalog, [], [], over, [], other, call(true))));
  assert.ok(whole, "the backup is offered the question");
  assert.match(whole.prompt, /Other term Spring 2027/, "with the term the question is about");
  assert.equal(groq.calls.length, 2, "Groq skipped");
  fresh({ key: "both" });
  const viaServer = await AA.translateAskIntents(request, catalog, [], [], over, [], other, call(false));
  assert.equal(viaServer.answer, "From Anthropic.");
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [0, 1]);
  assert.match(JSON.stringify(anthropic.calls[0].messages), /Other term Spring 2027/, "the server's key gets the whole prompt");
});

test("the advisor's question: a 413 from Groq is said as the question being too broad, logged as request_too_large", async () => {
  fresh();
  Object.assign(groq, { status: 413, message: "Request too large" });
  env.seed("access/ann@school.edu", fx.advisorDoc(["BIDA"], { access: "view", download: false, name: "Ann Advisor" }));
  const r = await fx.call(advisorRoute, "POST", { email: "ann@school.edu", params: { termId: "t1" }, body: { question: "Do Ada Lovelace and Grace Hopper share a class?" } }, env);
  assert.equal(r.status, 200, r.text);
  const { TOO_BROAD } = await import("./advisor-ask.ts");
  assert.equal(r.json.answer, TOO_BROAD);
  assert.equal(groq.calls.length, 1);
  await env.runAfter();
  assert.deepEqual(env.db.list("failure_log").filter((d) => d.area === "ask").map((d) => [d.code, d.status]), [["request_too_large", 413]]);
});

// ---------- the re-review (2026-11-14) ----------
test("a size skip earlier in the walk is what the call throws: request_too_large when the server's key then fails for no credit, and while its breaker is open", async () => {
  const big = "x".repeat(4 * 5400); // over Groq's window, within Anthropic's 20K
  fresh({ key: "both" });
  Object.assign(anthropic, { status: 400, message: CREDIT });
  for (const n of [1, 2]) {
    const named = H.askApiErrorOf(await caught(ask({ prompt: big })));
    assert.deepEqual([named?.reason, named?.skipped, named?.provider], ["request_too_large", true, "groq"], `question ${n}: never no_credit one time and request_too_large the next`);
  }
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [0, 1], "Anthropic asked once, then skipped by its breaker");
  assert.equal((await H.askBreakerFor(S.fingerprint(SERVER)))?.reason, "no_credit", "the server key's own failure still opens its breaker");
  const counted = (await H.askHealthView()).today.reasons;
  assert.deepEqual([counted.no_credit, counted.request_too_large], [1, 2], "both counted");
  assert.equal(budget().microUsd, 0, "the no-credit refusal handed its reservation back");
  // once the breaker closes, Anthropic is asked again: still request_too_large
  env.clock.advance(H.ASK_BREAKER_BAD_KEY_MS + 1_000);
  assert.equal(H.askApiErrorOf(await caught(ask({ prompt: big })))?.reason, "request_too_large");
  assert.equal(anthropic.calls.length, 2);
  // with the backup, it is offered the question with that reason
  const offer = M.localOfferOf(await caught(ask({ prompt: big, localOk: true })));
  assert.equal(H.askApiErrorOf(offer?.reason)?.reason, "request_too_large");
});

test("Groq's 400 for a structured reply that ran out of max_tokens is cut_off: charged as one attempt, logged, the backup takes it; its 400 for a reply outside the schema stays other", async () => {
  const schema = AA.staffAskJsonSchema();
  const reserve = M.askReserveMicroUsd(SENT_SYS, PROMPT, M.ASK_PRICE_USD_PER_MTOK);
  const failed = (failed_generation, message) => ({ status: 400, message, error: { code: "json_validate_failed", failed_generation } });
  fresh();
  Object.assign(groq, failed("max completion tokens reached before generating a valid document", "Failed to generate JSON. Please adjust your prompt. See 'failed_generation' for more details."));
  const warn = console.warn;
  const warned = [];
  console.warn = (...a) => warned.push(a.join(" "));
  let e;
  try {
    e = await caught(ask({ schema, localOk: true }));
  } finally {
    console.warn = warn;
  }
  const offer = M.localOfferOf(e);
  assert.ok(offer, "the backup is offered the question");
  const named = H.askApiErrorOf(offer.reason);
  assert.deepEqual([named?.reason, named?.status, named?.provider], ["cut_off", 400, "groq"]);
  assert.deepEqual(warned, [`[ask] groq's answer was cut off: the output cap of ${ASK_MAX_OUTPUT_TOKENS} tokens ran out before the reply was valid JSON (HTTP 400)`]);
  assert.equal(groq.calls.length, 1, "a 400 is never retried");
  const day = budget();
  assert.deepEqual([day.microUsd, day.inputTokens, day.outputTokens, day.inFlight], [reserve.attempt, estimateTokens(SENT_SYS) + estimateTokens(PROMPT), ASK_MAX_OUTPUT_TOKENS, 0], "one attempt at its worst case, not both");
  assert.equal(await H.askBreakerFor(S.fingerprint(GROQ)), null, "no breaker");
  // the same 400 for a reply outside the schema: other, the whole reservation kept, nothing logged as cut off
  fresh();
  Object.assign(groq, failed('{"answer":3}', "Generated JSON does not match the expected schema. Please adjust your prompt. See 'failed_generation' for more details."));
  assert.equal(H.askApiErrorOf(await caught(ask({ schema })))?.reason, "other");
  assert.equal(budget().microUsd, reserve.total);
  // the classifier alone: the fixed text in the raw body, never the message
  const body = JSON.stringify({ error: { message: "Failed to generate JSON.", type: "invalid_request_error", code: "json_validate_failed", failed_generation: "max completion tokens reached before generating a valid document" } });
  assert.deepEqual(H.classifyAskError({ statusCode: 400, message: "Failed to generate JSON.", responseBody: body }), { reason: "cut_off", status: 400, retryAfterMs: null });
  assert.equal(H.classifyAskError({ statusCode: 400, message: "max completion tokens reached before generating a valid document" }).reason, "other", "the message alone is not read for it");
});

test("the staff Ask: a question too large for every key, with no backup answering, is said to be too broad (as the advisor's), never unavailable; with the backup, it is offered", async () => {
  const { TOO_BROAD } = await import("./advisor-ask.ts");
  fresh();
  Object.assign(groq, { status: 413, message: "Request too large for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Requested 9100" });
  const q = "balance the 95-703 sections please";
  const r = await post({ request: q });
  assert.equal(r.answer, TOO_BROAD);
  assert.equal(r.askDown, undefined, "not the 'model unavailable' sentence");
  await env.runAfter();
  assert.deepEqual(env.db.list("failure_log").filter((d) => d.area === "ask").map((d) => [d.code, d.status, d.recovered]), [["request_too_large", 413, "fallback_message"]]);
  const h = await H.askHealthView();
  assert.deepEqual([h.takeover?.reason, h.takeover?.provider], ["request_too_large", "groq"]);
  assert.match(ST.askHealthLines(h)[0].text, /why: the question was larger than Groq takes in one call \(HTTP 413\)/);
  const offered = await post({ request: q, localModel: true });
  assert.ok(offered.localModel, "the backup takes it");
  assert.notEqual(offered.answer, TOO_BROAD);
});

test("Settings › System names the provider each failure came from: a refused Groq key, then the server's Anthropic key with no credit, never 'the Groq account has no credit'", async () => {
  fresh({ key: "both" });
  Object.assign(groq, { status: 401 });
  Object.assign(anthropic, { status: 400, message: CREDIT });
  await post({ request: "balance the 95-703 sections please" });
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [1, 1], "the refused saved key gave way to the server's");
  assert.deepEqual([budget().calls, budget().microUsd], [2, 0], "neither refusal billed");
  const h = await H.askHealthView();
  assert.deepEqual([h.provider, h.usable, h.takeover?.reason, h.takeover?.provider], ["groq", false, "no_credit", "anthropic"]);
  assert.deepEqual(h.today.providers, { engines: null, reasons: null }, "today's failures came from both providers' keys");
  const lines = ST.askHealthLines(h).map((l) => l.text);
  assert.match(lines[0], /^Ask's engine: none \(typed commands and the schedule's own answers only\) since .+, why: the Anthropic account has no credit left \(HTTP 400\) \(no model service answer recorded\)\.$/);
  assert.equal(lines[1], "Ask today (all servers, Pacific day): answered 1 with the message only; the model service couldn't be used: 1 key refused, 1 no credit left.");
  assert.ok(lines.some((l) => l.startsWith(`Groq refused the key saved under Settings › Model key (${S.fingerprint(GROQ)})`)), lines.join("\n"));
  assert.ok(lines.some((l) => l.startsWith(`Ask is skipping Anthropic with the server's ANTHROPIC_API_KEY (${S.fingerprint(SERVER)})`) && l.includes("the Anthropic account has no credit left (HTTP 400). Questions meanwhile go to the backup")), lines.join("\n"));
  assert.ok(!lines.some((l) => /Groq account has no credit|Groq couldn't be used/.test(l)), lines.join("\n"));
  // the provider survives the doc: another instance reads the same lines
  await env.runAfter();
  H.forgetAskHealth();
  assert.deepEqual((await H.askHealthView()).takeover?.provider, "anthropic");
});

test("Settings › System names the provider that answered: the server's Anthropic key for a question too big for Groq, then Groq again; today's counts name the one provider they came from, neither once both answered", async () => {
  fresh({ key: "both" });
  await ask({ prompt: "x".repeat(4 * 5400) });
  let h = await H.askHealthView();
  assert.deepEqual([h.last?.engine, h.last?.provider, h.lastApiProvider, h.usable], ["anthropic", "anthropic", "anthropic", true]);
  let lines = ST.askHealthLines(h).map((l) => l.text);
  assert.match(lines[0], /^Ask's engine: Anthropic \(claude-haiku-5-5\), last answer .+ \(Groq's openai\/gpt-oss-120b is tried first\)\.$/);
  assert.equal(lines[1], "Ask today (all servers, Pacific day): answered 1 by Anthropic.", "re-review 2: as recorded, not from the keys");
  // kept in the doc for the other instances
  await env.runAfter();
  H.forgetAskHealth();
  assert.deepEqual([(await H.askHealthView()).last?.provider, (await H.askHealthView()).lastApiProvider], ["anthropic", "anthropic"]);
  // a question that fits: Groq's answer
  await ask();
  h = await H.askHealthView();
  lines = ST.askHealthLines(h).map((l) => l.text);
  assert.match(lines[0], /^Ask's engine: Groq \(openai\/gpt-oss-120b\), last answer [^()]+\.$/);
  assert.equal(lines[1], "Ask today (all servers, Pacific day): answered 2 by the model service.");
  // a skipped key Ask can do without: questions still go to the other one
  const view = { ...h, skipping: [{ fp: S.fingerprint(SERVER), source: "server", provider: "anthropic", reason: "no_credit", status: 400, until: "2026-11-14T20:10:00.000Z" }] };
  assert.ok(ST.askHealthLines(view).some((l) => l.text.endsWith("the Anthropic account has no credit left (HTTP 400). Ask still asks the saved key.")));
  // a takeover recorded before the provider was kept: the model service, never a guess from the keys in use
  assert.match(ST.askHealthLines({ ...h, last: { engine: "local_backup", at: h.last.at, reason: "no_credit", status: 400, provider: null }, takeover: { since: h.last.at, reason: "no_credit", status: 400, provider: null } })[0].text, /why: the model service's account has no credit left \(HTTP 400\)/);
});

// ---------- re-review 2 (2026-11-14) ----------
const EDIE = "edie@school.edu"; // BIDA, Can edit
const autoChange = async (question = "can you move x00000003 somewhere with free afternoons") => {
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: false }));
  forgetNoAccess(EDIE);
  env.db.unseed(`ask_rate/${EDIE}`);
  const r = await fx.call(advisorRoute, "POST", { email: EDIE, params: { termId: "t1" }, body: { question, auto: true } }, env);
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const askOf = (a) => [a.usable, a.reason, a.provider];
/** Groq's breaker opened by a 429 (a minute), the stand-in answering again after. */
const rateLimitGroq = async () => {
  Object.assign(groq, { status: 429, headers: { "retry-after": "60" } });
  assert.equal(H.askApiErrorOf(await caught(ask()))?.reason, "rate_limited");
  Object.assign(groq, { status: 200, headers: {} });
};

test("the advisor's Auto change too large for every key that could take it is said to be too broad, never unavailable: a 413 with the server's key out of credit, again while its breaker is open, and with Groq alone", async () => {
  const { TOO_BROAD } = await import("./advisor-ask.ts");
  fresh({ key: "both" });
  Object.assign(groq, { status: 413, message: "Request too large for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Requested 9100" });
  Object.assign(anthropic, { status: 400, message: CREDIT });
  for (const n of [1, 2]) {
    const r = await autoChange();
    assert.deepEqual([r.answer, r.refused, r.proposals], [TOO_BROAD, false, undefined], `ask ${n}`);
  }
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [2, 1], "the second ask meets the server key's breaker");
  await env.runAfter();
  assert.deepEqual(env.db.list("failure_log").filter((d) => d.area === "ask").map((d) => [d.code, d.status, d.count]), [["request_too_large", 413, 2]], "the same failure twice: one entry, counted twice");
  fresh();
  Object.assign(groq, { status: 413 });
  assert.equal((await autoChange()).answer, TOO_BROAD);
});

test("the gate reads the question's size as the call's walk does: a saved Groq key on a rate limit never blocks a question the server's key can take, and one that fits Groq is held at the gate and the call alike", async () => {
  const big = "x".repeat(4 * 5400); // over Groq's 5,360, within Anthropic's 20K
  const size = (p) => estimateTokens(SYS) + estimateTokens(p);
  const { assistantAskEnabled } = await import("./workspaces.ts");
  fresh({ key: "both" });
  await rateLimitGroq();
  assert.deepEqual(askOf(await H.askApiAvailability()), [false, "rate_limited", "groq"], "without a size, as before: Groq's breaker holds every key");
  // too big for Groq: the call passes over Groq before reading its breaker, and so does the gate
  assert.deepEqual(askOf(await H.askApiAvailability(M.askFits(size(big)))), [true, null, null]);
  assert.equal(await assistantAskEnabled(M.askFits(size(big))), true);
  assert.deepEqual(await ask({ prompt: big }), { text: '{"answer":"From Anthropic."}', source: "model" });
  // one that fits Groq: held by its breaker at the gate, and refused by the walk without a call
  assert.deepEqual(askOf(await H.askApiAvailability(M.askFits(size(PROMPT)))), [false, "rate_limited", "groq"]);
  assert.equal(H.askApiErrorOf(await caught(ask()))?.reason, "rate_limited");
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [1, 1], "only the 429 and Anthropic's answer");
  // before the question is built (the staff Ask, the advisor's Auto change): its size isn't known, so only a refused key
  // holds the gate and Groq's breaker doesn't hold the server's key
  assert.equal((await H.askApiAvailability(M.askFitsUnbuilt)).usable, true);
  // the staff route: a small question goes to the walk, which refuses it at once with Groq's reason, the reply the
  // gate gave before (the "unavailable" sentence), logged rate_limited, no call made
  const r = await post({ request: "balance the 95-703 sections please" });
  assert.equal(r.askDown?.why, "message", JSON.stringify(r));
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [1, 1]);
  await env.runAfter();
  assert.deepEqual(env.db.list("failure_log").filter((d) => d.area === "ask").map((d) => d.code), ["rate_limited"]);
  // the Groq key alone: a question too big for it reads as usable and the call says "too large" itself (the advisor's
  // and the staff's "too broad"), whether or not Groq's breaker is open; before the build too (re-review 3: the gate once
  // took the question as the largest the check lets through, which fits Groq, so it read "unavailable" first)
  fresh({ key: "groq" });
  await rateLimitGroq();
  assert.equal((await H.askApiAvailability(M.askFits(size(big)))).usable, true);
  assert.equal(H.askApiErrorOf(await caught(ask({ prompt: big })))?.reason, "request_too_large");
  assert.deepEqual(askOf(await H.askApiAvailability(M.askFitsUnbuilt)), [true, null, null]);
});

// ---------- re-review 3 (2026-11-14) ----------
/** 95-703 with `n` more BIDA students placed in it (Mateo Rossi, mrossi, first), its sections made big enough. */
const bigCourse = (n) => {
  const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
  const ds = env.db.read("terms/t1/datasets/ds1");
  const data = JSON.parse(gunzipSync(ds.blob).toString());
  const extra = Array.from({ length: n }, (_, i) => ({ andrewId: i ? `s${String(i).padStart(6, "0")}` : "mrossi", program: "BIDA", name: i ? `Student${i} Person${i}` : "Mateo Rossi" }));
  data.students.push(...extra);
  data.sections = data.sections.map((s) => (s.course === "95-703" ? { ...s, capacity: n + 10 } : s));
  env.seed("terms/t1/datasets/ds1", { ...ds, blob: gz(data) });
  const v1 = env.db.read("terms/t1/runs/r1/versions/v1");
  const rows = JSON.parse(gunzipSync(v1.assignments).toString());
  rows.push(...extra.map((s, i) => [s.andrewId, "95-703", i % 2 ? "95-703 A" : "95-703 B", false]));
  env.seed("terms/t1/runs/r1/versions/v1", { ...v1, assignments: gz(rows) });
};

test("before the request is built only a refused key holds the gate: with Groq alone on a rate limit, an Auto change too big for it is told 'too large', never 'unavailable' first, and a small one still gets the outage sentence; a lone refused key still holds it", async () => {
  const { advisorChangeDown } = await import("./ask-backup-text.ts");
  const { CHANGE_EXAMPLES } = await import("./ask-auto.ts");
  fresh();
  bigCourse(300);
  await rateLimitGroq();
  assert.deepEqual(askOf(await H.askApiAvailability(M.askFitsUnbuilt)), [true, null, null]);
  const large = await autoChange("can you move everyone in 95-703 somewhere with free afternoons");
  assert.match(large.answer, /^That request is too large for Ask \(\d+ tokens, cap 5360\)\./, large.answer);
  // one that fits Groq meets its breaker in the call's walk: the outage sentence, logged rate_limited, no call made
  assert.equal((await autoChange()).answer, advisorChangeDown(CHANGE_EXAMPLES));
  assert.equal(groq.calls.length, 1, "only the 429 that opened the breaker");
  await env.runAfter();
  assert.deepEqual(env.db.list("failure_log").filter((d) => d.area === "ask").map((d) => d.code), ["rate_limited"]);
  // a lone key Groq refused: held under its reason before the build as after it
  fresh();
  Object.assign(groq, { status: 401 });
  assert.equal(H.askApiErrorOf(await caught(ask()))?.reason, "bad_key");
  assert.deepEqual(askOf(await H.askApiAvailability(M.askFitsUnbuilt)), [false, "bad_key", "groq"]);
  assert.deepEqual(askOf(await H.askApiAvailability(M.askFits(estimateTokens(SYS) + 5400))), [false, "bad_key", "groq"]);
});

test("a question over every key's cap is too broad behind a refused Groq key too: the gate reads it as usable and the walk names it request_too_large, never the refused key's reason", async () => {
  const { TOO_BROAD } = await import("./advisor-ask.ts");
  const huge = "x".repeat(4 * 21_000); // over Anthropic's 20K as well
  fresh({ key: "both" });
  Object.assign(groq, { status: 401 });
  assert.equal((await ask()).text, '{"answer":"From Anthropic."}', "the refused saved key gave way to the server's");
  assert.equal((await H.askBreakerFor(S.fingerprint(GROQ)))?.reason, "bad_key");
  assert.deepEqual(askOf(await H.askApiAvailability(M.askFits(estimateTokens(SYS) + estimateTokens(huge)))), [true, null, null]);
  const named = H.askApiErrorOf(await caught(ask({ prompt: huge })));
  assert.deepEqual([named?.reason, named?.provider], ["request_too_large", "anthropic"]);
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [1, 1], "nothing asked for the huge one");
  // the advisor's question over every key: too broad, where the refused key's breaker once made it "unavailable"
  bigCourse(1500);
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: false }));
  forgetNoAccess(EDIE);
  const r = await fx.call(advisorRoute, "POST", { email: EDIE, params: { termId: "t1" }, body: { question: "Which of my students have a Monday class?" } }, env);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.answer, TOO_BROAD);
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [1, 1]);
});

test("a typed change whose 'who' the shared reader finds gets that plan whenever the model never read it: too large for Groq alone; since 2026-11-20 never sent to a hosted model, whatever the keys (out of credit, a Groq rate limit)", async () => {
  const Q = "waive 95-703 for Mateo Rossi, he placed out of it";
  const rows = (r) => r.plan?.rows?.map((x) => [x.student, x.kind, x.course]);
  const PLAN = [["mrossi", "drop", "95-703"]];
  // the early check: the request with its schema is over Groq's window, the only engine
  fresh();
  bigCourse(260);
  assert.deepEqual(rows(await post({ request: Q })), PLAN);
  assert.equal(groq.calls.length, 0, "never sent to Groq");
  // 2026-11-20 (the owner's privacy design of 2026-11-19 late): a typed change whose "who" the term's typed forms don't
  // read never goes to a hosted model at all, so the shared reader's plan comes back without a call, whatever the keys
  // would have done: Groq skipped for size behind a server key out of credit, or a course Groq takes behind its 429.
  // Before, the same plan came back after the model's failure (and its Logs entry); now no model is asked and nothing
  // fails, so nothing is logged
  fresh({ key: "both" });
  bigCourse(260);
  Object.assign(anthropic, { status: 400, message: CREDIT });
  for (const n of [1, 2]) assert.deepEqual(rows(await post({ request: Q })), PLAN, `ask ${n}`);
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [0, 0], "no hosted call for an unknown who");
  fresh();
  bigCourse(1);
  Object.assign(groq, { status: 429, headers: { "retry-after": "60" } });
  for (const n of [1, 2]) assert.deepEqual(rows(await post({ request: Q })), PLAN, `ask ${n}`);
  assert.equal(groq.calls.length, 0, "no hosted call for an unknown who");
  await env.runAfter();
  assert.deepEqual(env.db.list("failure_log").filter((d) => d.area === "ask").map((d) => [d.code, d.recovered, d.count]), []);
});

test("a reservation lost (contention, the database's write limit) is no one's failure: Settings › System never blames the key's provider for it", async () => {
  fresh();
  env.db._abortTimes(4); // the reservation's run and firebaseAdmin's three rounds of retry, each refused
  const named = H.askApiErrorOf(await caught(ask()));
  assert.deepEqual([named?.reason, named?.provider], ["other", null]);
  assert.equal(groq.calls.length, 0, "no reservation, no call");
  const h = await H.askHealthView();
  assert.equal(h.today.providers.reasons, null);
  assert.equal(ST.askHealthLines(h)[1].text, "Ask today (all servers, Pacific day): no answers yet; the model service couldn't be used: 1 other error.");
});

test("a real 413 from Groq moves on to the next key, as the size skip does: a smaller question is never refused while a larger one is answered", async () => {
  const TOO_LARGE = "Request too large for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Requested 8100";
  fresh({ key: "both" });
  Object.assign(groq, { status: 413, message: TOO_LARGE });
  assert.deepEqual(await ask(), { text: '{"answer":"From Anthropic."}', source: "model" });
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [1, 1]);
  assert.equal(budget().microUsd, M.askCostMicroUsd({ input: 900, output: 40 }, M.ASK_PRICE_USD_PER_MTOK), "the 413's reservation went back; Anthropic's answer is charged");
  // the server's key out of credit: the 413 is what the caller hears ("too broad"), each reason counted once
  fresh({ key: "both" });
  Object.assign(groq, { status: 413, message: TOO_LARGE });
  Object.assign(anthropic, { status: 400, message: CREDIT });
  const named = H.askApiErrorOf(await caught(ask()));
  assert.deepEqual([named?.reason, named?.status, named?.provider], ["request_too_large", 413, "groq"]);
  const counted = (await H.askHealthView()).today.reasons;
  assert.deepEqual([counted.request_too_large, counted.no_credit], [1, 1]);
  assert.equal(await H.askBreakerFor(S.fingerprint(GROQ)), null, "a 413 opens no breaker");
});

test("a Groq key known refused and too small for the question is skipped under its own reason: the server key's failure is what the caller hears, never 'too broad'", async () => {
  const big = "x".repeat(4 * 5400);
  const fits = M.askFits(estimateTokens(SYS) + estimateTokens(big));
  fresh({ key: "both" });
  Object.assign(groq, { status: 401 });
  assert.equal((await ask()).text, '{"answer":"From Anthropic."}', "the refused saved key gave way to the server's");
  assert.equal((await H.askBreakerFor(S.fingerprint(GROQ)))?.reason, "bad_key");
  Object.assign(anthropic, { status: 400, message: CREDIT });
  assert.equal((await H.askApiAvailability(fits)).usable, true, "the server's key can still be asked");
  assert.equal(H.askApiErrorOf(await caught(ask({ prompt: big })))?.reason, "no_credit", "a narrower question would meet the refused key: not request_too_large");
  // the server key's breaker open as well: the refused key's reason, at the gate and at the call
  assert.deepEqual(askOf(await H.askApiAvailability(fits)), [false, "bad_key", "groq"]);
  assert.equal(H.askApiErrorOf(await caught(ask({ prompt: big })))?.reason, "bad_key");
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [1, 2]);
});

test("a whole prompt the backup can't take, behind keys that couldn't answer it, is offered to the backup without the other term's block; the answer coming back is matched to that prompt", async () => {
  const catalog = { students: [{ andrewId: "x00000001", program: "BIDA" }], sections: [{ key: "95-703 A", course: "95-703", section: "A", capacity: 30 }], programs: ["BIDA"] };
  const many = Array.from({ length: 40 }, (_, i) => ({ key: `95-703 Z${i}`, course: "95-703", section: `Z${i}`, capacity: 30, title: `Data analysis for program offices, part ${i} `.padEnd(160, "x") }));
  const other = { name: "Spring 2027", status: "final", catalog: { ...catalog, sections: [...catalog.sections, ...many] }, unplaced: [], assignments: [] };
  const request = "how full is 95-703 A right now";
  const size = (context, withOther) => estimateTokens(AA.STAFF_SYSTEM) + estimateTokens(AA.staffAskPrompt(request, catalog, [], [], context, [], withOther ? other : null));
  const schema = AA.requestAskSchema(request, catalog, [], null, [], []);
  const pad = "x".repeat(4 * (M.ASK_BACKUP_INPUT_CAP - 300 - size("", false)));
  // without the block it fits the backup and not Groq; with it, it fits only the server's Anthropic key
  assert.ok(size(pad, false) > M.askInputCap("groq", schema) && size(pad, false) <= M.ASK_BACKUP_INPUT_CAP, String(size(pad, false)));
  assert.ok(size(pad, true) > M.ASK_BACKUP_INPUT_CAP && size(pad, true) <= ASK_MAX_INPUT_TOKENS, String(size(pad, true)));
  const call = { workspaceId: "ws1", localOk: true, people: { students: catalog.students } };
  fresh({ key: "both" });
  Object.assign(anthropic, { status: 400, message: CREDIT });
  const offer = M.localOfferOf(await caught(AA.translateAskIntents(request, catalog, [], [], pad, [], other, call)));
  assert.ok(offer, "the backup is offered the question");
  assert.equal(H.askApiErrorOf(offer.reason)?.reason, "request_too_large");
  assert.match(JSON.stringify(anthropic.calls[0].messages), /Other term Spring 2027/, "the server's key was asked with the whole");
  assert.doesNotMatch(offer.prompt, /Other term Spring 2027/, "the backup, without the block");
  assert.ok(B.fitsBackup(estimateTokens(offer.system) + estimateTokens(offer.prompt)));
  const back = await AA.translateAskIntents(request, catalog, [], [], pad, [], other, { ...call, local: { text: '{"answer":"From the backup."}', promptHash: M.askPromptHash(offer.system, offer.prompt) } });
  assert.deepEqual([back.answer, back.source], ["From the backup.", "local"]);
  assert.equal(anthropic.calls.length, 1, "the answer coming back asks no key");
  // a key that answers still gets the whole
  fresh({ key: "both" });
  assert.equal((await AA.translateAskIntents(request, catalog, [], [], pad, [], other, call)).answer, "From Anthropic.");
  assert.match(JSON.stringify(anthropic.calls[0].messages), /Other term Spring 2027/);
});

test("Settings › System names a replaced key and today's counts by what was recorded with them: an out-of-credit Anthropic key replaced by a Groq key never reads as Groq's; an older build's records read as the model service", async () => {
  const OLD = "sk-ant-saved-old-key-2222222222";
  fresh({ key: "none" });
  seedModelKey(env, { key: OLD });
  Object.assign(anthropic, { status: 400, message: CREDIT });
  assert.equal(H.askApiErrorOf(await caught(ask()))?.reason, "no_credit");
  seedModelKey(env, { key: GROQ }); // the owner pastes the Groq key over it
  await ask();
  const read = async () => ST.askHealthLines(await H.askHealthView()).map((l) => l.text);
  for (const where of ["this instance", "another instance, from the doc"]) {
    const lines = await read();
    assert.equal(lines[1], "Ask today (all servers, Pacific day): answered 1 by Groq; Anthropic couldn't be used: 1 no credit left.", where);
    assert.ok(lines.some((l) => l === `Ask is skipping Anthropic with a key no longer in use (${S.fingerprint(OLD)}) until Nov 14, 2026, 3:10 PM ET: the Anthropic account has no credit left (HTTP 400).`), `${where}\n${lines.join("\n")}`);
    assert.ok(!lines.some((l) => /Groq account has no credit|Groq couldn't be used|skipping Groq/.test(l)), lines.join("\n"));
    await env.runAfter();
    H.forgetAskHealth();
  }
  // a doc an older build wrote: a breaker and counts without providers, an answer without one
  fresh();
  env.seed(H.ASK_HEALTH_DOC, {
    breakers: [{ fp: "…dead", reason: "no_credit", status: 400, until: serverNow() + 60_000, at: serverNow() }],
    last: { at: serverNow() - 60_000, engine: "anthropic", reason: null, status: null },
    lastAnthropicAt: serverNow() - 60_000,
    takeover: null,
    today: { day: today(), engines: { anthropic: 2 }, reasons: { no_credit: 4 } },
    updatedAt: serverNow(),
  });
  H.forgetAskHealth();
  const lines = await read();
  assert.match(lines[0], /^Ask's engine: the model service, last answer .+ \(Groq's openai\/gpt-oss-120b is tried first\)\.$/);
  assert.equal(lines[1], "Ask today (all servers, Pacific day): answered 2 by the model service; the model service couldn't be used: 4 no credit left.");
  assert.ok(lines.includes("Ask is skipping a key no longer in use (…dead) until Nov 14, 2026, 3:01 PM ET: the model service's account has no credit left (HTTP 400)."), lines.join("\n"));
  // counts made today on top of them are still unknown together
  await ask();
  assert.match((await read())[1], /^Ask today \(all servers, Pacific day\): answered 3 by the model service;/);
});

// ---------- the reasons, everywhere ----------
const NO_SERVER_KEYS = [
  { envKey: "GROQ_API_KEY", provider: "groq", state: "not_set" },
  { envKey: "ANTHROPIC_API_KEY", provider: "anthropic", state: "not_set" },
];
test("every list of reasons holds every reason: ask-health, failure-log, the Logs' words, Settings › System's counts and words", () => {
  assert.deepEqual([...H.ASK_REASONS].sort(), [...FL.ASK_REASON_CODES].sort());
  for (const r of ["no_credit", "request_too_large", "cut_off"]) assert.ok(H.ASK_REASONS.includes(r), r);
  for (const r of H.ASK_REASONS) {
    if (r !== "other") assert.notEqual(FT.codeWords(r, "ask"), r.replace(/_/g, " "), `${r}: the Logs have words for it`);
    assert.notEqual(ST.askReasonWords(r, null, { keySource: "stored", serverKeys: NO_SERVER_KEYS, provider: "groq" }), "not recorded", r);
  }
  // Settings › System counts each one in words (an unlisted reason would read "undefined")
  const view = {
    model: "openai/gpt-oss-120b",
    provider: "groq",
    keySource: "stored",
    serverKeys: NO_SERVER_KEYS,
    baseUrlSet: false,
    last: { engine: "local_backup", at: "2026-11-14T20:12:00.000Z", reason: "request_too_large", status: null, provider: "groq" },
    lastAnthropicAt: "2026-11-14T20:00:00.000Z",
    lastApiProvider: "groq",
    takeover: { since: "2026-11-14T20:10:00.000Z", reason: "request_too_large", status: null, provider: "groq" },
    skipping: [{ fp: "…a1b2", source: "stored", envKey: null, provider: "groq", reason: "rate_limited", status: 429, until: "2026-11-14T20:14:00.000Z" }],
    storedKeyRefused: null,
    serverKeyRefused: [],
    // every reason at once comes from both providers' keys (no_credit is only ever Anthropic's)
    today: { day: "2026-11-14", engines: { anthropic: 4, local_backup: 2, data_answer: 0, fallback_message: 0 }, reasons: Object.fromEntries(H.ASK_REASONS.map((r) => [r, 1])), providers: { engines: "groq", reasons: null } },
  };
  const lines = ST.askHealthLines(view).map((l) => l.text);
  assert.equal(lines[0], "Ask's engine: the backup on staff computers since Nov 14, 2026, 3:10 PM ET, why: the question was larger than Groq takes in one call (last Groq answer Nov 14, 2026, 3:00 PM ET).");
  assert.equal(lines[1], "Ask today (all servers, Pacific day): answered 4 by Groq, 2 by the backup; the model service couldn't be used: 1 no usable key, 1 key refused, 1 no credit left, 1 rate limit, 1 timed out, 1 API down, 1 too large for one call, 1 answer cut off, 1 budget used up, 1 other error.");
  assert.ok(!lines.join("\n").includes("undefined"));
  assert.ok(lines.includes("Ask is skipping Groq with the saved key (…a1b2) until Nov 14, 2026, 3:14 PM ET: Groq's rate limit was reached (HTTP 429). Questions meanwhile go to the backup, or get the plain answer."), lines.join("\n"));
  assert.equal(ST.askReasonWords("no_credit", 400, { ...view, provider: "anthropic" }), "the Anthropic account has no credit left (HTTP 400)");
  // the breaker's lengths and the SDK's errors, named
  assert.equal(H.breakerMs("no_credit", null), H.ASK_BREAKER_BAD_KEY_MS);
  for (const r of ["request_too_large", "cut_off"]) assert.equal(H.breakerMs(r, null), 0, r);
  assert.deepEqual(H.classifyAskError({ statusCode: 413 }), { reason: "request_too_large", status: 413, retryAfterMs: null });
  assert.deepEqual(H.classifyAskError({ statusCode: 400, message: CREDIT }), { reason: "no_credit", status: 400, retryAfterMs: null });
  assert.deepEqual(H.classifyAskError({ statusCode: 400, message: "invalid schema" }), { reason: "other", status: 400, retryAfterMs: null });
  assert.equal(FL.askFailureReason(Object.assign(new Error("x"), { statusCode: 413 })), "request_too_large");
  assert.equal(FL.askFailureReason(Object.assign(new Error(CREDIT), { statusCode: 400 })), "no_credit");
});

// ---------- one shared server key (GROQ_API_KEY, 2026-11-14; its EGM synthesis) ----------
/** console.warn's lines while `fn` runs (the runtime log), and its result. */
async function warnings(fn) {
  const warned = [];
  const warn = console.warn;
  console.warn = (...a) => warned.push(a.join(" "));
  try {
    return { result: await fn(), warned };
  } finally {
    console.warn = warn;
  }
}

test("GROQ_API_KEY refused gives way to ANTHROPIC_API_KEY, at the call and the gate alike: Anthropic answers, one bad_key counted, Groq's key skipped 10 minutes; the next question takes the same path", async () => {
  fresh({ key: "anthropic", envGroq: ENV_GROQ });
  Object.assign(groq, { status: 401 });
  assert.equal((await H.askApiAvailability()).usable, true, "before the first question");
  const { result, warned } = await warnings(() => ask());
  assert.equal(result.text, '{"answer":"From Anthropic."}');
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [1, 1]);
  assert.deepEqual(groq.auth, [`Bearer ${ENV_GROQ}`]);
  const open = await H.askBreakerFor(S.fingerprint(ENV_GROQ));
  assert.deepEqual([open?.reason, open && open.until - serverNow()], ["bad_key", H.ASK_BREAKER_BAD_KEY_MS]);
  assert.equal((await H.askApiAvailability()).usable, true, "the gate agrees: the refused key gives way");
  // the runtime log: the variable and the fingerprint, never the key
  assert.deepEqual(warned, [`[ask] GROQ_API_KEY (${S.fingerprint(ENV_GROQ)}) refused: HTTP 401`]);
  // the second question: Groq's key skipped by its breaker, Anthropic answers again
  assert.equal((await ask()).text, '{"answer":"From Anthropic."}');
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [1, 2]);
  assert.equal((await H.askApiAvailability()).usable, true);
  const h = await H.askHealthView();
  assert.deepEqual([h.today.reasons.bad_key, h.today.engines.anthropic, budget().microUsd], [1, 2, 2 * M.askCostMicroUsd({ input: 900, output: 40 }, M.ASK_PRICE_USD_PER_MTOK)]);
});

test("a saved Anthropic key with no credit gives way to a working GROQ_API_KEY: Groq answers, the gate agrees; a Groq 429 still holds every key", async () => {
  const OLD = "sk-ant-saved-old-key-3333333333";
  fresh({ key: "none", envGroq: ENV_GROQ });
  seedModelKey(env, { key: OLD });
  Object.assign(anthropic, { status: 400, message: CREDIT });
  assert.equal((await ask()).text, '{"answer":"Two sections are close."}');
  assert.deepEqual([anthropic.calls.length, groq.calls.length], [1, 1]);
  assert.deepEqual(groq.auth, [`Bearer ${ENV_GROQ}`]);
  assert.equal((await H.askBreakerFor(S.fingerprint(OLD)))?.reason, "no_credit");
  assert.equal((await H.askApiAvailability()).usable, true, "the gate: a key with no credit gives way too");
  await ask();
  assert.deepEqual([anthropic.calls.length, groq.calls.length], [1, 2], "skipped by its breaker, straight to Groq");
  // a rate limit is no key's own: it ends the call, and Anthropic's quota is never spent on it
  fresh({ key: "anthropic", envGroq: ENV_GROQ });
  Object.assign(groq, { status: 429, headers: { "retry-after": "8" } });
  assert.equal(H.askApiErrorOf(await caught(ask()))?.reason, "rate_limited");
  assert.equal((await H.askApiAvailability()).usable, false);
  assert.equal(H.askApiErrorOf(await caught(ask()))?.reason, "rate_limited");
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [1, 0]);
});

test("Settings › System remembers a refused server key by its variable, on every instance, while it is that variable's value; its next answer clears it", async () => {
  fresh({ key: "anthropic", envGroq: ENV_GROQ });
  Object.assign(groq, { status: 401 });
  await warnings(() => ask());
  const refusedLine = (lines) => lines.find((l) => l.startsWith("Groq refused GROQ_API_KEY"));
  const read = async () => ST.askHealthLines(await H.askHealthView()).map((l) => l.text);
  const lines = await read();
  assert.equal(refusedLine(lines), `Groq refused GROQ_API_KEY (${S.fingerprint(ENV_GROQ)}) at Nov 14, 2026, 3:00 PM ET (HTTP 401): replace it in Vercel and redeploy, or paste a key under Settings › Model key.`);
  assert.ok(lines.includes(`Ask is skipping Groq with the server's GROQ_API_KEY (${S.fingerprint(ENV_GROQ)}) until Nov 14, 2026, 3:10 PM ET: Groq refused the key (HTTP 401). Ask still asks the server's ANTHROPIC_API_KEY.`), lines.join("\n"));
  assert.ok(lines.includes("Ask's key: the server's GROQ_API_KEY (Groq)."), lines.join("\n"));
  assert.ok(lines.includes(`GROQ_API_KEY is set and in the gsk_… format (${S.fingerprint(ENV_GROQ)}).`), lines.join("\n"));
  assert.ok(lines.includes(`ANTHROPIC_API_KEY is set and in the sk-ant-… format (${S.fingerprint(SERVER)}).`), lines.join("\n"));
  // kept in system/ask_health, so another instance says the same. The key that answered is stamped clean under its
  // own variable (2026-11-19), so another instance's older refusal of it can't win the merge
  await env.runAfter();
  assert.deepEqual(env.db.read(H.ASK_HEALTH_DOC).serverKeyRefused, {
    GROQ_API_KEY: { at: serverNow(), fp: S.fingerprint(ENV_GROQ), refused: true, status: 401 },
    ANTHROPIC_API_KEY: { at: serverNow(), fp: S.fingerprint(SERVER), refused: false, status: null },
  });
  H.forgetAskHealth();
  assert.ok(refusedLine(await read()), "read back from the doc");
  // replaced in Vercel and redeployed: a new fingerprint, and the line goes
  process.env.GROQ_API_KEY = `gsk_${"n3W4".repeat(12)}2222`;
  S.forgetSecrets();
  assert.equal(refusedLine(await read()), undefined);
  // the same key answering again clears it, here and in the doc
  process.env.GROQ_API_KEY = ENV_GROQ;
  S.forgetSecrets();
  env.clock.advance(H.ASK_BREAKER_BAD_KEY_MS + 1_000);
  Object.assign(groq, { status: 200 });
  assert.equal((await ask()).text, '{"answer":"Two sections are close."}');
  assert.equal(refusedLine(await read()), undefined);
  await env.runAfter();
  assert.equal(env.db.read(H.ASK_HEALTH_DOC).serverKeyRefused.GROQ_API_KEY.refused, false);
  // a doc an older build wrote has no serverKeyRefused: nothing refused
  fresh({ envGroq: ENV_GROQ });
  env.seed(H.ASK_HEALTH_DOC, { breakers: [], last: null, lastAnthropicAt: null, takeover: null, updatedAt: serverNow() });
  H.forgetAskHealth();
  assert.deepEqual((await H.askHealthView()).serverKeyRefused, []);
});

test("2026-11-19 (review of #149): the saved key's refused line never names a server key that gave way too as the one Ask tries instead", async () => {
  fresh({ key: "both", envGroq: ENV_GROQ });
  Object.assign(groq, { status: 401 });
  assert.equal((await warnings(() => ask())).result.text, '{"answer":"From Anthropic."}');
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [2, 1], "the saved key, then GROQ_API_KEY, both refused; ANTHROPIC_API_KEY answered");
  const savedLine = (view) => ST.askHealthLines(view).map((l) => l.text).find((l) => l.startsWith("Groq refused the key saved under Settings › Model key"));
  const saved = `Groq refused the key saved under Settings › Model key (${S.fingerprint(GROQ)}) at Nov 14, 2026, 3:00 PM ET (HTTP 401)`;
  const h = await H.askHealthView();
  assert.deepEqual([h.storedKeyRefused?.fp, h.serverKeyRefused.map((r) => r.envKey), h.skipping.map((s) => [s.envKey, s.reason])], [S.fingerprint(GROQ), ["GROQ_API_KEY"], [[null, "bad_key"], ["GROQ_API_KEY", "bad_key"]]]);
  assert.equal(savedLine(h), `${saved}; Ask tries ANTHROPIC_API_KEY instead. Save a new key there, or remove it to use ANTHROPIC_API_KEY.`);
  // a server key skipped for no credit gives way as a refused one does (no refused line of its own)
  const skipGroqFor = (reason, status) => ({ ...h, serverKeyRefused: [], skipping: h.skipping.map((s) => (s.envKey === "GROQ_API_KEY" ? { ...s, reason, status } : s)) });
  assert.equal(savedLine(skipGroqFor("no_credit", 400)), `${saved}; Ask tries ANTHROPIC_API_KEY instead. Save a new key there, or remove it to use ANTHROPIC_API_KEY.`);
  // one on a rate limit holds every key after it, so it is still the key Ask tries
  assert.equal(savedLine(skipGroqFor("rate_limited", 429)), `${saved}; Ask tries GROQ_API_KEY instead. Save a new key there, or remove it to use GROQ_API_KEY.`);
  // every server key gave way: nothing is named
  const all = { ...h, skipping: [...h.skipping, { ...h.skipping[1], fp: S.fingerprint(SERVER), envKey: "ANTHROPIC_API_KEY", provider: "anthropic", reason: "no_credit", status: 400 }] };
  assert.equal(savedLine(all), `${saved}; there is no server key to try instead. Save a new key there, or remove it.`);
  // and through the call, with GROQ_API_KEY the only server key
  fresh({ key: "groq", envGroq: ENV_GROQ });
  Object.assign(groq, { status: 401 });
  assert.equal(H.askApiErrorOf((await warnings(() => caught(ask()))).result)?.reason, "bad_key");
  assert.equal(savedLine(await H.askHealthView()), `${saved}; there is no server key to try instead. Save a new key there, or remove it.`);
});

test("the SDK only ever sees the key Ask passes, never the variable it would read itself: a saved Groq key over GROQ_API_KEY is the one sent; switched off, no request reaches either stand-in", async () => {
  fresh({ key: "groq", envGroq: ENV_GROQ });
  process.env.ANTHROPIC_API_KEY = SERVER;
  await ask();
  assert.deepEqual(groq.auth, [`Bearer ${GROQ}`], "the saved key, not the environment's");
  seedModelKey(env, { key: GROQ, enabled: false });
  assert.equal(H.askApiErrorOf(await caught(ask()))?.reason, "no_key");
  assert.equal(H.askApiErrorOf(await caught(ask({ schema: AA.staffAskJsonSchema() })))?.reason, "no_key");
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [1, 0], "switched off: neither stand-in is asked");
});

test("no answer, chain entry, stored document or log line carries a server key: GROQ_API_KEY refused on the staff Ask, ANTHROPIC_API_KEY refused behind it", async () => {
  fresh({ key: "anthropic", envGroq: ENV_GROQ });
  Object.assign(groq, { status: 401 });
  Object.assign(anthropic, { status: 401 });
  const { result: answers, warned } = await warnings(async () => {
    const out = [JSON.stringify(await post({ request: "balance the 95-703 sections please" }))];
    await env.runAfter();
    out.push((await fx.call(systemRoute, "GET", { email: fx.SUPER, path: "/api/owner/system" }, env)).text);
    out.push((await fx.call(secretsRoute, "GET", { email: fx.SUPER }, env)).text);
    return out;
  });
  assert.deepEqual([groq.calls.length, anthropic.calls.length], [1, 1], "the refused GROQ_API_KEY gave way to ANTHROPIC_API_KEY");
  assert.deepEqual(warned.filter((l) => l.includes("refused")), [`[ask] GROQ_API_KEY (${S.fingerprint(ENV_GROQ)}) refused: HTTP 401`, `[ask] ANTHROPIC_API_KEY (${S.fingerprint(SERVER)}) refused: HTTP 401`]);
  const stored = JSON.stringify([...env.db.docs.entries()], (k, v) => (v && typeof v.toMillis === "function" ? v.toMillis() : v));
  for (const secret of [ENV_GROQ, SERVER, ENV_GROQ.slice(4, 24), SERVER.slice(7)]) {
    for (const a of answers) assert.ok(!a.includes(secret), `an answer carries a server key: ${a.slice(0, 80)}`);
    assert.ok(!stored.includes(secret), "a stored document (the chain's entries among them) carries a server key");
    assert.ok(!warned.join("\n").includes(secret), "a log line carries a server key");
  }
});
