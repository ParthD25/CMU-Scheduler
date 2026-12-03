// node --test src/lib/ask-model.test.mjs — round 10 (F4): every Ask model call is bounded and budgeted
// (src/lib/ask-model.ts). Against the in-memory Firestore and a local stand-in for the model (ANTHROPIC_BASE_URL points
// at a node:http server that records every request and answers canned text, an error, or nothing for a while; nothing
// leaves the machine):
//   - the model id and its prices are pinned together, and the budget's sizing follows from them;
//   - the budget doc ask_budget/{workspace}_{Pacific day}: one transaction before a call reserves the call and its
//     largest cost under an id (1 read + 1 write), one transaction after it settles that id to the answer's usage,
//     never above the reservation and only once (1 read + 1 write); a day that cannot hold the call's reservation
//     (round 2 H: a hard cap), a used-up call count or ASK_IN_FLIGHT_MAX calls in flight refuses with its sentence and
//     writes nothing; questions racing on a day with room for N let exactly N through;
//   - the time limit, one retry at most, a Stop through the request's own signal, and this instance's counts;
//   - the staff and advisor Ask routes answer the sentence when the day is used up, and pass req.signal along;
//   - only ask-model.ts calls the model; both Ask routes set maxDuration.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { seedModelKey } = await import("./secrets-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { pacificDay } = await import("./audit-chain.ts");
const { serverNow } = await import("./clock.ts");
const { ASK_MAX_INPUT_TOKENS, ASK_MAX_OUTPUT_TOKENS, estimateTokens } = await import("./assistant-limits.ts");
const { ASK_LEAST_RESERVE_MICRO, ASK_MODEL, ASK_PRICE_USD_PER_MTOK } = await import("./assistant-ask.ts");
const { ADVISOR_ASK_SYSTEM } = await import("./advisor-ask.ts");
const { noModelHint } = await import("./ask-plan.ts");
const { askDownText } = await import("./ask-backup-text.ts");
const H = await import("./ask-health.ts");
const M = await import("./ask-model.ts");
const { PRIVACY_SYSTEM_NOTE } = await import("./ask-privacy.ts");
const C = await import("./build-check.ts");
const P = await import("./ask-providers.ts");
const staffRoute = await import(new URL("../app/api/assistant/ask/route.ts", import.meta.url).href);
const advisorRoute = await import(new URL("../app/api/advisor/terms/[termId]/ask/route.ts", import.meta.url).href);

// ---------- the model stand-in ----------
const model = { calls: [], reply: '{"answer":"Two sections are close."}', usage: { input_tokens: 1234, output_tokens: 56 }, status: 200, statuses: [], delayMs: 0 };
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    model.calls.push(JSON.parse(body));
    const answer = () => {
      const status = model.statuses.shift() ?? model.status;
      if (status !== 200) {
        res.writeHead(status, { "content-type": "application/json", "retry-after-ms": "1" });
        res.end(JSON.stringify({ type: "error", error: { type: status === 400 ? "invalid_request_error" : "api_error", message: "stand-in" } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: "claude-haiku-5-5",
          content: [{ type: "text", text: model.reply }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: model.usage,
        }),
      );
    };
    if (!model.delayMs) return answer();
    // a slow model: answers after delayMs unless the caller has gone by then
    const timer = setTimeout(answer, model.delayMs);
    res.on("close", () => clearTimeout(timer));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => server.close());

const ANN = "ann@school.edu"; // advisor, BIDA, read only
const EDIE = "edie@school.edu"; // advisor, BIDA, Can edit
const SYS = "You answer from the rows given.";
const PROMPT = "Which sections are close to full?";
const KEY = "sk-ant-test-key-0000000000";

let env;
/** The fixture world (workspace ws1, term t1) with the model on and pointed at the stand-in; counts forgotten. */
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: false, name: "Edie Advisor" }));
  for (const e of [fx.ERIN, ANN, EDIE]) forgetNoAccess(e);
  seedModelKey(env);
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  delete process.env.ASK_DAILY_BUDGET_USD;
  Object.assign(model, { calls: [], reply: '{"answer":"Two sections are close."}', usage: { input_tokens: 1234, output_tokens: 56 }, status: 200, statuses: [], delayMs: 0 });
  M.forgetAskStats();
  // 2026-11-09: a model call reads system/ask_health (the breaker) at most every 30 s per instance; read it here, so
  // the counts below stay those of the call itself (1 read + 1 write to reserve, the same to settle)
  void H.askBreakerFor("…0000");
  return env;
}
const today = () => pacificDay(serverNow());
const budgetPath = (ws = "ws1", day = today()) => `${M.ASK_BUDGET}/${M.askBudgetDocId(ws, day)}`;
/** What the call did to the store: reads and writes. */
async function metered(fn) {
  const before = [env.db.reads, env.db.writes];
  let error = null;
  let value = null;
  try {
    value = await fn();
  } catch (e) {
    error = e;
  }
  return { value, error, reads: env.db.reads - before[0], writes: env.db.writes - before[1] };
}
/** 2026-11-20 (ask-privacy.ts): every hosted call carries its roster; none of these prompts names a student. */
const ROSTER = { students: [] };
const ask = (opts = {}) => M.callAskModel({ system: SYS, prompt: PROMPT, workspaceId: "ws1", key: KEY, people: ROSTER, ...opts });
/** The system prompt as sent: the privacy note in front of it (2026-11-20). Reservations are sized on what is sent. */
const SENT_SYS = `${PRIVACY_SYSTEM_NOTE}\n${SYS}`;
/** What a call cut off is charged: the whole prompt and the output cap. */
const WHOLE = { input: estimateTokens(SENT_SYS) + estimateTokens(PROMPT), output: ASK_MAX_OUTPUT_TOKENS };
/** What a call reserves before the model is asked (and keeps when it does not answer): the whole prompt with 25%
 *  tokenizer slack and the output cap, for each of its two attempts (round 2 H). */
const { attempt: ATTEMPT, total: RESERVE } = M.askReserveMicroUsd(SENT_SYS, PROMPT, ASK_PRICE_USD_PER_MTOK);
/** What the stand-in's usual answer (1,234 tokens in, 56 out) is charged. */
const ANSWER = M.askCostMicroUsd({ input: 1234, output: 56 }, ASK_PRICE_USD_PER_MTOK);
/** The reservation ids of the day, and what each still holds (0 once settled). */
const held = (doc) => Object.values(doc?.reservations ?? {});
const BUDGET_MICRO = Math.round(M.ASK_DAILY_BUDGET_USD * 1e6);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = () => {
  const { since, ...counts } = M.askStats();
  assert.ok(!Number.isNaN(Date.parse(since)));
  return counts;
};

// ---------- the model and its prices ----------
test("the model ids and their price are pinned together; the budget's sizing follows from them", () => {
  // 2026-11-14: one price for both providers, at least each one's list price (change it with the models): Groq's
  // openai/gpt-oss-120b $0.15 in, $0.60 out per million; Claude Haiku 5.5 (first-party, prompts up to 100K tokens)
  // $0.10 in, $0.50 out
  assert.equal(ASK_MODEL, "claude-haiku-5-5");
  assert.deepEqual(Object.fromEntries(Object.entries(P.ASK_PROVIDERS).map(([k, v]) => [k, v.model])), { anthropic: "claude-haiku-5-5", groq: "openai/gpt-oss-120b" });
  assert.deepEqual({ ...ASK_PRICE_USD_PER_MTOK }, { input: 0.15, output: 0.6 });
  assert.ok(ASK_PRICE_USD_PER_MTOK.input >= 0.1 && ASK_PRICE_USD_PER_MTOK.output >= 0.5, "at least Claude's price too");
  assert.ok(ASK_MAX_INPUT_TOKENS * 1.25 < 100_000, "Ask's prompts stay far under Claude's 100K-token price step");
  assert.equal(M.askCostMicroUsd({ input: 1_000_000, output: 0 }, ASK_PRICE_USD_PER_MTOK), 150_000, "a million input tokens: $0.15");
  assert.equal(M.askCostMicroUsd({ input: 0, output: 1_000_000 }, ASK_PRICE_USD_PER_MTOK), 600_000, "a million output tokens: $0.60");
  assert.equal(M.askCostMicroUsd({ input: 1234, output: 56 }, ASK_PRICE_USD_PER_MTOK), 219, "185.1 + 33.6 micro-USD, rounded up");
  assert.equal(ANSWER, 219);
  assert.equal(M.askCostMicroUsd({ input: 0, output: 0 }, ASK_PRICE_USD_PER_MTOK), 0);
  // the worst case: the input cap plus 25% tokenizer slack, and the output cap (1,000 since 2026-11-14): $0.00435
  assert.equal(ASK_MAX_OUTPUT_TOKENS, 1000);
  const worst = M.askCostMicroUsd({ input: ASK_MAX_INPUT_TOKENS * 1.25, output: ASK_MAX_OUTPUT_TOKENS }, ASK_PRICE_USD_PER_MTOK);
  assert.equal(worst, 4_350);
  assert.equal(Math.floor((M.ASK_DAILY_BUDGET_USD * 1e6) / worst), 57, "about 57 worst-case calls a day per workspace (89 before)");
  // round 2 H: what a call reserves: its prompt's estimate with that slack and the output cap, for each attempt
  assert.equal(M.ASK_TOKENIZER_SLACK, 1.25);
  assert.equal(estimateTokens(SYS) + estimateTokens(PROMPT), 17);
  assert.deepEqual(Object.values(M.askReserveMicroUsd(SYS, PROMPT, ASK_PRICE_USD_PER_MTOK)), [604, 1208], "22 input tokens (17 × 1.25, rounded up) at $0.15/M + 1,000 at $0.60/M = 603.3, rounded up; twice");
  const capped = M.askReserveMicroUsd("", "x".repeat(ASK_MAX_INPUT_TOKENS * 4), ASK_PRICE_USD_PER_MTOK);
  assert.deepEqual(capped, { attempt: 4_350, total: 8_700 }, "a prompt at the input cap reserves the sizing's worst case per attempt");
  assert.deepEqual([M.ASK_DAILY_BUDGET_USD, M.ASK_DAILY_CALLS_MAX, M.ASK_TIMEOUT_MS, M.ASK_MAX_RETRIES], [0.25, 400, 20_000, 1]);
  assert.equal(M.ASK_BUDGET_USED, "Ask's daily budget for this workspace is used up; typed commands still work. It resets at midnight Pacific.");
  assert.equal(M.ASK_IN_FLIGHT_MAX, 5);
  assert.equal(M.ASK_BUSY, "Ask is already answering several questions for this workspace; try again in a moment. Typed commands still work.");
});

test("ASK_DAILY_BUDGET_USD: a number of dollars (0 turns the model off); anything else is the default", () => {
  const prev = process.env.ASK_DAILY_BUDGET_USD;
  try {
    for (const [raw, want] of [[undefined, 0.25], ["", 0.25], ["1.5", 1.5], [" 2 ", 2], ["0", 0], ["-1", 0.25], ["abc", 0.25], ["Infinity", 0.25]]) {
      if (raw === undefined) delete process.env.ASK_DAILY_BUDGET_USD;
      else process.env.ASK_DAILY_BUDGET_USD = raw;
      assert.equal(M.askDailyBudgetUsd(), want, String(raw));
    }
    process.env.ASK_DAILY_BUDGET_USD = "0";
    assert.equal(M.askBudgetStatus("ws1", "2026-10-27", undefined).exhausted, true, "a $0 budget refuses the first call");
  } finally {
    if (prev === undefined) delete process.env.ASK_DAILY_BUDGET_USD;
    else process.env.ASK_DAILY_BUDGET_USD = prev;
  }
});

test("askBudgetStatus: the day as stored; used up by cost or by the number of calls", () => {
  delete process.env.ASK_DAILY_BUDGET_USD;
  const base = { workspaceId: "ws1", day: "2026-10-27", budgetUsd: 0.25, callsMax: 400 };
  assert.deepEqual(M.askBudgetStatus("ws1", "2026-10-27", undefined), { ...base, spentUsd: 0, reservedUsd: 0, remainingUsd: 0.25, calls: 0, inFlight: 0, exhausted: false });
  // 2026-10-31 (round 2 H review): this once read exhausted: false, while admission refused every call (1 micro-USD
  // left cannot hold any reservation); "used up" now follows admission's rule for the least a call reserves
  assert.deepEqual(M.askBudgetStatus("ws1", "2026-10-27", { microUsd: 249_999, calls: 399, inFlight: 2 }), { ...base, spentUsd: 0.249999, reservedUsd: 0, remainingUsd: 0.000001, calls: 399, inFlight: 2, exhausted: true });
  // the boundary: "used up" exactly when admission refuses the least a call reserves (by default an empty prompt and
  // the output cap, twice: 1,200 micro-USD since 2026-11-14; the Monitor and Settings pass the smallest charged system
  // prompt's)
  const EMPTY = M.askReserveMicroUsd("", "", ASK_PRICE_USD_PER_MTOK).total;
  assert.equal(EMPTY, 1200);
  for (const [least, microUsd, used] of [[undefined, 250_000 - EMPTY, false], [undefined, 250_000 - EMPTY + 1, true], [ASK_LEAST_RESERVE_MICRO, 250_000 - ASK_LEAST_RESERVE_MICRO, false], [ASK_LEAST_RESERVE_MICRO, 250_000 - ASK_LEAST_RESERVE_MICRO + 1, true]]) {
    const st = M.askBudgetStatus("ws1", "2026-10-27", { microUsd, calls: 10, reservations: {} }, least);
    assert.equal(M.askBudgetFits({ microUsd, calls: 10 }, least ?? EMPTY), !used);
    assert.deepEqual([st.exhausted, Math.round(st.remainingUsd * 1e6)], [used, 250_000 - microUsd], `${least}, ${microUsd}: used up exactly when that call is refused`);
  }
  // the review's case (2026-10-31): one micro-USD more than an empty prompt's left, a short question refused; every
  // charged call reserves more than that
  const SHORT = M.askReserveMicroUsd("", "how many students?", ASK_PRICE_USD_PER_MTOK).total;
  assert.equal(SHORT, 1204);
  assert.equal(M.askBudgetStatus("ws1", "2026-10-27", { microUsd: 250_000 - (EMPTY + 1), calls: 10 }, ASK_LEAST_RESERVE_MICRO).exhausted, true);
  assert.equal(ASK_LEAST_RESERVE_MICRO, M.askReserveMicroUsd(ADVISOR_ASK_SYSTEM, "", ASK_PRICE_USD_PER_MTOK).total, "the advisor's is the shortest system prompt today");
  assert.ok(ASK_LEAST_RESERVE_MICRO > SHORT);
  // round 2 H: what open reservations hold is shown apart from what calls settled to; settled ones (0) hold nothing
  assert.deepEqual(
    M.askBudgetStatus("ws1", "2026-10-27", { microUsd: 10_000, reservations: { a: 606, b: 0, c: 5_600, junk: "x" }, calls: 9, inFlight: 2 }),
    { ...base, spentUsd: 0.003794, reservedUsd: 0.006206, remainingUsd: 0.24, calls: 9, inFlight: 2, exhausted: false },
  );
  // a day an older build let past its budget reads as nothing left, never as a negative
  assert.equal(M.askBudgetStatus("ws1", "2026-10-27", { microUsd: 250_000, calls: 1 }).exhausted, true, "the dollars");
  assert.equal(M.askBudgetStatus("ws1", "2026-10-27", { microUsd: 0, calls: 400 }).exhausted, true, "the calls");
  assert.equal(M.askBudgetStatus("ws1", "2026-10-27", { microUsd: 250_400, calls: 3 }).remainingUsd, 0);
  assert.deepEqual(M.askBudgetStatus("ws1", "2026-10-27", { microUsd: "x", calls: null }), { ...base, spentUsd: 0, reservedUsd: 0, remainingUsd: 0.25, calls: 0, inFlight: 0, exhausted: false }, "junk reads as nothing spent");
  // admission: spent + reserved + this call's reservation within the budget, never past it
  assert.equal(M.askBudgetFits({ microUsd: 250_000 - 606, calls: 1 }, 606), true, "exactly fits");
  assert.equal(M.askBudgetFits({ microUsd: 250_000 - 605, calls: 1 }, 606), false, "one micro-USD short");
  assert.equal(M.askBudgetFits(undefined, 606), true);
  assert.equal(M.askBudgetFits({ microUsd: 0, calls: 400 }, 606), false, "the calls");
  assert.equal(M.askBudgetDocId("ws1", "2026-10-27"), "ws1_2026-10-27");
});

// ---------- the budget ----------
test("the budget pre-check: a used-up day refuses with the sentence before any model call, 1 read and nothing written", async () => {
  fresh();
  env.seed(budgetPath(), { workspaceId: "ws1", day: today(), microUsd: 250_000, calls: 7 });
  const r = await metered(() => ask());
  assert.ok(M.isAskBudgetError(r.error), String(r.error));
  assert.equal(r.error.message, M.ASK_BUDGET_USED);
  assert.deepEqual([r.reads, r.writes], [1, 0], "1 read, no write");
  assert.equal(model.calls.length, 0, "the model is never asked");
  assert.deepEqual(env.db.read(budgetPath()), { workspaceId: "ws1", day: today(), microUsd: 250_000, calls: 7 }, "the doc is left as it was");
  // the number of calls alone uses the day up too
  env.seed(budgetPath(), { microUsd: 0, calls: M.ASK_DAILY_CALLS_MAX });
  assert.ok(M.isAskBudgetError((await metered(() => ask())).error));
  assert.deepEqual(stats(), { calls: 0, timeouts: 0, failures: 0, budgetRefusals: 2 });
  // another workspace's day is its own
  const other = await metered(() => ask({ workspaceId: "ws2" }));
  assert.equal(other.error, null);
  assert.equal(env.db.read(budgetPath("ws2")).calls, 1);
  // a bigger budget from the environment lets the same day go on
  env.seed(budgetPath(), { microUsd: 250_000, calls: 7 });
  process.env.ASK_DAILY_BUDGET_USD = "1";
  try {
    assert.equal((await metered(() => ask())).error, null);
  } finally {
    delete process.env.ASK_DAILY_BUDGET_USD;
  }
  assert.ok(!M.isAskBudgetError(new Error(M.ASK_BUDGET_USED)), "told by its code, not its words");
});

test("the charge comes from the answer's usage: 2 reads + 2 writes per call (reserve, settle), on the Pacific day", async () => {
  fresh();
  // 23:30 on Oct 27 in California is 06:30 UTC on Oct 28: the day is the Pacific one
  env.clock.set(Date.UTC(2026, 9, 28, 6, 30));
  assert.equal(today(), "2026-10-27");
  const first = await metered(() => ask());
  assert.equal(first.error, null);
  assert.deepEqual(first.value, { text: '{"answer":"Two sections are close."}', source: "model" });
  assert.deepEqual([first.reads, first.writes], [2, 2], "1 read + 1 write before (the reservation), the same after (the settle)");
  const doc = env.db.read(budgetPath("ws1", "2026-10-27"));
  assert.deepEqual({ ...doc, updatedAt: undefined, reservations: undefined }, { workspaceId: "ws1", day: "2026-10-27", microUsd: ANSWER, calls: 1, inFlight: 0, inFlightAt: "2026-10-28T06:30:00.000Z", inputTokens: 1234, outputTokens: 56, updatedAt: undefined, reservations: undefined });
  assert.deepEqual(held(doc), [0], "one reservation, settled");
  assert.match(Object.keys(doc.reservations)[0], /^[0-9a-f-]{36}$/);
  assert.equal(doc.updatedAt.toMillis(), Date.UTC(2026, 9, 28, 6, 30));
  // the next call adds to it
  model.usage = { input_tokens: 20, output_tokens: 590 };
  await ask();
  assert.deepEqual(
    (({ microUsd, calls, inputTokens, outputTokens }) => ({ microUsd, calls, inputTokens, outputTokens }))(env.db.read(budgetPath("ws1", "2026-10-27"))),
    { microUsd: ANSWER + M.askCostMicroUsd({ input: 20, output: 590 }, ASK_PRICE_USD_PER_MTOK), calls: 2, inputTokens: 1_254, outputTokens: 646 },
  );
  assert.deepEqual(held(env.db.read(budgetPath("ws1", "2026-10-27"))), [0, 0]);
  // what the model was asked: the model id, the output cap, the system and the prompt
  assert.equal(model.calls[0].model, "claude-haiku-5-5");
  assert.equal(model.calls[0].max_tokens, ASK_MAX_OUTPUT_TOKENS);
  // past midnight Pacific a new day starts with nothing spent
  env.clock.set(Date.UTC(2026, 9, 28, 7, 30));
  assert.equal(today(), "2026-10-28");
  await ask();
  assert.equal(env.db.read(budgetPath("ws1", "2026-10-28")).calls, 1);
  assert.equal(env.db.read(budgetPath("ws1", "2026-10-27")).calls, 2);
  assert.deepEqual(stats(), { calls: 3, timeouts: 0, failures: 0, budgetRefusals: 0 });
});

test("a failed settle keeps the reservation: logged, the answer still goes out, the day stays charged at the worst case and in flight", async () => {
  fresh();
  const original = console.error;
  const logged = [];
  console.error = (...a) => logged.push(a.join(" "));
  // only the second write to the budget doc (the settle) fails in the store (the daily write quota, say)
  const write = env.db._write;
  let budgetWrites = 0;
  env.db._write = function (path, ...rest) {
    if (path.startsWith(`${M.ASK_BUDGET}/`) && ++budgetWrites === 2) throw Object.assign(new Error("RESOURCE_EXHAUSTED"), { code: 8 });
    return write.call(this, path, ...rest);
  };
  try {
    assert.deepEqual(await ask(), { text: '{"answer":"Two sections are close."}', source: "model" });
  } finally {
    env.db._write = write;
    console.error = original;
  }
  assert.equal(logged.filter((l) => l.includes("[api] ref")).length, 1, "logged once");
  const doc = env.db.read(budgetPath());
  assert.deepEqual([doc.microUsd, doc.inFlight, doc.calls, doc.inputTokens], [RESERVE, 1, 1, undefined], "the conservative side: charged at the reservation, still in flight");
  assert.deepEqual(held(doc), [RESERVE], "the reservation stays open");
  assert.equal(M.askBudgetStatus("ws1", today(), doc).reservedUsd * 1e6, RESERVE, "and shows as reserved, not spent");
});

test("two questions racing on a day with room for one: exactly one reaches the model", async () => {
  fresh();
  env.seed(budgetPath(), { workspaceId: "ws1", day: today(), microUsd: BUDGET_MICRO - RESERVE, calls: 3 });
  model.delayMs = 100;
  const results = await Promise.allSettled([ask(), ask()]);
  assert.equal(model.calls.length, 1, "one call, not two");
  const refused = results.filter((r) => r.status === "rejected");
  assert.equal(refused.length, 1);
  assert.ok(M.isAskBudgetError(refused[0].reason));
  assert.equal(refused[0].reason.message, M.ASK_BUDGET_USED);
  const doc = env.db.read(budgetPath());
  assert.deepEqual([doc.calls, doc.inFlight, doc.microUsd], [4, 0, BUDGET_MICRO - RESERVE + ANSWER]);
  assert.deepEqual(stats(), { calls: 1, timeouts: 0, failures: 0, budgetRefusals: 1 });
});

test("the reservation is written before the model is asked and settled after it", async () => {
  fresh();
  model.delayMs = 200;
  const pending = metered(() => ask());
  await sleep(50);
  const mid = env.db.read(budgetPath());
  assert.deepEqual([mid.microUsd, mid.inFlight, mid.calls, mid.inputTokens], [RESERVE, 1, 1, undefined], "the worst case reserved, in flight");
  assert.deepEqual(held(mid), [RESERVE]);
  const r = await pending;
  assert.equal(r.error, null);
  assert.deepEqual([r.reads, r.writes], [2, 2]);
  const doc = env.db.read(budgetPath());
  assert.deepEqual([doc.microUsd, doc.inFlight, doc.calls, doc.inputTokens, doc.outputTokens], [ANSWER, 0, 1, 1234, 56]);
});

test("at most ASK_IN_FLIGHT_MAX calls in flight per workspace: the sixth is refused with the busy sentence, 1 read and nothing written", async () => {
  fresh();
  env.seed(budgetPath(), { workspaceId: "ws1", day: today(), microUsd: 0, calls: 5, inFlight: M.ASK_IN_FLIGHT_MAX });
  const r = await metered(() => ask());
  assert.ok(M.isAskBudgetError(r.error), String(r.error));
  assert.equal(r.error.message, M.ASK_BUSY);
  assert.deepEqual([r.reads, r.writes], [1, 0]);
  assert.equal(model.calls.length, 0);
  assert.equal(stats().budgetRefusals, 1, "counted with the budget refusals");
  // one fewer in flight: the call goes ahead
  env.seed(budgetPath(), { workspaceId: "ws1", day: today(), microUsd: 0, calls: 5, inFlight: M.ASK_IN_FLIGHT_MAX - 1 });
  assert.equal((await metered(() => ask())).error, null);
  assert.equal(model.calls.length, 1);
  assert.equal(env.db.read(budgetPath()).inFlight, M.ASK_IN_FLIGHT_MAX - 1, "back where it was once settled");
});

test("an in-flight count left by instances killed mid-call goes stale after 3 minutes: the next question is not refused and starts the count again", async () => {
  fresh();
  const now = Date.UTC(2026, 9, 27, 18, 0);
  env.clock.set(now);
  const seed = (ms) => env.seed(budgetPath(), { workspaceId: "ws1", day: today(), microUsd: 0, calls: 5, inFlight: M.ASK_IN_FLIGHT_MAX, inFlightAt: new Date(now - ms).toISOString() });
  // a fresh reservation (just under the cutoff): still busy, as before
  seed(M.ASK_IN_FLIGHT_STALE_MS - 1);
  const busy = await metered(() => ask());
  assert.equal(busy.error?.message, M.ASK_BUSY);
  assert.deepEqual([busy.reads, busy.writes, model.calls.length], [1, 0, 0]);
  // past the cutoff: the count is from calls that died (the routes end at 30 s); this question goes ahead
  seed(M.ASK_IN_FLIGHT_STALE_MS + 1);
  const ok = await metered(() => ask());
  assert.equal(ok.error, null);
  assert.equal(model.calls.length, 1);
  const doc = env.db.read(budgetPath());
  assert.equal(doc.inFlight, 0, "set to 1 for this call, not 6, then settled");
  assert.equal(doc.inFlightAt, new Date(now).toISOString(), "the reservation's own time");
  assert.equal(doc.calls, 6);
  // a doc from before the field keeps its count (the conservative side)
  env.seed(budgetPath(), { workspaceId: "ws1", day: today(), microUsd: 0, calls: 5, inFlight: M.ASK_IN_FLIGHT_MAX });
  assert.equal((await metered(() => ask())).error?.message, M.ASK_BUSY);
});

// ---------- the limits ----------
test("the time limit: a slow model is cut off, counted as a timeout, keeps its reservation (the whole prompt and the output cap), and is not retried", async () => {
  fresh();
  globalThis.__schedulerTestHooks.askTimeoutMs = 150; // production: ASK_TIMEOUT_MS (20 s)
  model.delayMs = 10_000;
  const started = Date.now();
  const r = await metered(() => ask());
  assert.ok(r.error, "the call fails");
  assert.ok(!M.isAskBudgetError(r.error));
  assert.ok(Date.now() - started < 5_000, `cut off at the limit (${Date.now() - started} ms)`);
  assert.equal(model.calls.length, 1, "a timeout is not retried");
  assert.deepEqual([r.reads, r.writes], [2, 2]);
  const doc = env.db.read(budgetPath());
  assert.deepEqual([doc.calls, doc.inputTokens, doc.outputTokens, doc.microUsd, doc.inFlight], [1, WHOLE.input, WHOLE.output, RESERVE, 0]);
  assert.deepEqual(held(doc), [0], "settled at its whole reservation");
  assert.deepEqual(stats(), { calls: 1, timeouts: 1, failures: 0, budgetRefusals: 0 });
});

test("a Stop (the request's own signal) ends the call: neither a timeout nor a failure, charged like a cut-off call", async () => {
  fresh();
  model.delayMs = 10_000;
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 100);
  const started = Date.now();
  const r = await metered(() => ask({ signal: stop.signal }));
  assert.ok(r.error);
  assert.ok(Date.now() - started < 5_000);
  assert.deepEqual([env.db.read(budgetPath()).microUsd, env.db.read(budgetPath()).inFlight], [RESERVE, 0], "the reservation kept, no longer in flight");
  assert.deepEqual(stats(), { calls: 1, timeouts: 0, failures: 0, budgetRefusals: 0 });
  // a signal already stopped never waits for the model at all
  const gone = new AbortController();
  gone.abort();
  assert.ok((await metered(() => ask({ signal: gone.signal }))).error);
  assert.deepEqual(stats(), { calls: 2, timeouts: 0, failures: 0, budgetRefusals: 0 });
});

test("one retry at most: an API error is a failure that keeps its whole reservation (round 2 policy), with no tokens counted", async () => {
  fresh();
  model.status = 400; // not retryable (a key over its limit answers this way)
  let r = await metered(() => ask());
  assert.ok(r.error);
  assert.equal(model.calls.length, 1);
  assert.deepEqual([r.reads, r.writes], [2, 2]);
  // 2026-10-31 (round 2 H): it once settled to nothing; failures now keep the reservation, the conservative side
  assert.deepEqual((({ microUsd, calls, inFlight, inputTokens, outputTokens }) => ({ microUsd, calls, inFlight, inputTokens, outputTokens }))(env.db.read(budgetPath())), { microUsd: RESERVE, calls: 1, inFlight: 0, inputTokens: 0, outputTokens: 0 });
  model.status = 500; // retryable: tried twice, never three times
  model.calls = [];
  r = await metered(() => ask());
  assert.ok(r.error);
  assert.equal(model.calls.length, 1 + M.ASK_MAX_RETRIES, "one retry, not the SDK's default two");
  assert.equal(env.db.read(budgetPath()).calls, 2, "one call charged however many attempts it took");
  assert.equal(env.db.read(budgetPath()).microUsd, 2 * RESERVE, "one reservation each, never one per attempt on top");
  assert.deepEqual(stats(), { calls: 2, timeouts: 0, failures: 2, budgetRefusals: 0 });
  // no workspace or no key: refused before anything is read or counted
  for (const opts of [{ workspaceId: "" }, { key: null }]) {
    if (opts.key === null) seedModelKey(env, { enabled: false });
    const none = await metered(() => ask(opts));
    assert.ok(none.error && !M.isAskBudgetError(none.error));
    assert.equal(none.writes, 0);
  }
  assert.equal(stats().calls, 2);
});

// ---------- round 2 H: a hard cap, reservations settled once and never past what they hold ----------
test("the hard cap: a call whose reservation does not fit what is left is refused, 1 read and nothing written; one that fits ends the day at or under the budget", async () => {
  fresh();
  const seed = (microUsd) => env.seed(budgetPath(), { workspaceId: "ws1", day: today(), microUsd, calls: 3 });
  // one micro-USD short of room for this call's reservation (it was let through before: spent alone was checked)
  seed(BUDGET_MICRO - RESERVE + 1);
  const short = await metered(() => ask());
  assert.equal(short.error?.message, M.ASK_BUDGET_USED);
  assert.deepEqual([short.reads, short.writes, model.calls.length], [1, 0, 0]);
  assert.deepEqual(env.db.read(budgetPath()), { workspaceId: "ws1", day: today(), microUsd: BUDGET_MICRO - RESERVE + 1, calls: 3 });
  // exactly room for it: let through, and even a call that uses its whole first attempt's worst case ends within the budget
  seed(BUDGET_MICRO - RESERVE);
  model.usage = { input_tokens: Math.ceil(WHOLE.input * M.ASK_TOKENIZER_SLACK), output_tokens: ASK_MAX_OUTPUT_TOKENS };
  assert.equal((await metered(() => ask())).error, null);
  assert.equal(env.db.read(budgetPath()).microUsd, BUDGET_MICRO - RESERVE + ATTEMPT);
  assert.ok(env.db.read(budgetPath()).microUsd <= BUDGET_MICRO);
});

test("parallel questions at the limit: a day with room for two reservations lets exactly two through, and is never past the budget mid-flight", async () => {
  fresh();
  env.seed(budgetPath(), { workspaceId: "ws1", day: today(), microUsd: BUDGET_MICRO - 2 * RESERVE, calls: 3 });
  model.delayMs = 100;
  const pending = Promise.allSettled([ask(), ask(), ask(), ask(), ask()]);
  await sleep(50);
  const mid = env.db.read(budgetPath());
  assert.deepEqual([mid.microUsd, mid.inFlight, held(mid)], [BUDGET_MICRO, 2, [RESERVE, RESERVE]], "two reserved, the budget exactly full");
  assert.deepEqual(M.askBudgetStatus("ws1", today(), mid), {
    workspaceId: "ws1",
    day: today(),
    spentUsd: (BUDGET_MICRO - 2 * RESERVE) / 1e6,
    reservedUsd: (2 * RESERVE) / 1e6,
    remainingUsd: 0,
    budgetUsd: 0.25,
    calls: 5,
    callsMax: 400,
    inFlight: 2,
    exhausted: true,
  }, "the Monitor's view of that moment: spent, reserved and nothing left, as admission saw it");
  const results = await pending;
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 2);
  assert.ok(results.filter((r) => r.status === "rejected").every((r) => r.reason.message === M.ASK_BUDGET_USED));
  assert.equal(model.calls.length, 2);
  const doc = env.db.read(budgetPath());
  assert.deepEqual([doc.microUsd, doc.calls, doc.inFlight, held(doc)], [BUDGET_MICRO - 2 * RESERVE + 2 * ANSWER, 5, 0, [0, 0]]);
  assert.deepEqual(stats(), { calls: 2, timeouts: 0, failures: 0, budgetRefusals: 3 });
});

test("a settle never charges past its reservation: a tokenizer far over the estimate is charged the reservation and logged", async () => {
  fresh();
  const original = console.warn;
  const warned = [];
  console.warn = (...a) => warned.push(a.join(" "));
  model.usage = { input_tokens: 20_000, output_tokens: 600 }; // $0.00336, against a 1,208 micro-USD reservation
  try {
    assert.equal((await metered(() => ask())).error, null);
  } finally {
    console.warn = original;
  }
  const doc = env.db.read(budgetPath());
  assert.deepEqual([doc.microUsd, doc.inputTokens, doc.outputTokens, held(doc)], [RESERVE, 20_000, 600, [0]], "charged what it held; the tokens as used");
  assert.deepEqual(warned, [`[ask] a call used 3360 micro-USD, over its reservation of ${RESERVE}: charged ${RESERVE}`]);
});

test("a retried attempt: the answer after a failed first attempt is charged its usage and a whole attempt for the one that failed, within the reservation", async () => {
  fresh();
  model.statuses = [500]; // the first attempt fails (retryable), the retry answers
  const r = await metered(() => ask());
  assert.equal(r.error, null);
  assert.equal(model.calls.length, 2);
  const doc = env.db.read(budgetPath());
  assert.deepEqual([doc.microUsd, doc.calls, doc.inFlight, doc.inputTokens, doc.outputTokens], [ANSWER + ATTEMPT, 1, 0, 1234, 56]);
  assert.ok(doc.microUsd <= RESERVE);
});

test("a settle counts once per reservation id: settled again (a lost answer, retried) or for an id never reserved, it charges and writes nothing", async () => {
  fresh();
  const ref = env.db.collection(M.ASK_BUDGET).doc(M.askBudgetDocId("ws1", today()));
  env.seed(budgetPath(), { workspaceId: "ws1", day: today(), microUsd: 700, reservations: { r1: 606, r2: 94 }, calls: 2, inFlight: 2 });
  await M.settleAskReservation(ref, "r1", 152, { input: 1234, output: 56 });
  const once = env.db.read(budgetPath());
  assert.deepEqual([once.microUsd, once.reservations, once.inFlight, once.inputTokens], [246, { r1: 0, r2: 94 }, 1, 1234]);
  const again = await metered(() => M.settleAskReservation(ref, "r1", 152, { input: 1234, output: 56 }));
  assert.deepEqual([again.reads, again.writes], [1, 0], "already settled: read, nothing written");
  const unknown = await metered(() => M.settleAskReservation(ref, "never", 999, { input: 1, output: 1 }));
  assert.deepEqual([unknown.reads, unknown.writes], [1, 0]);
  const doc = env.db.read(budgetPath());
  assert.deepEqual([doc.microUsd, doc.reservations, doc.inFlight, doc.inputTokens, doc.outputTokens], [246, { r1: 0, r2: 94 }, 1, 1234, 56], "charged once");
});

test("an instance killed mid-call leaves its reservation: it stays charged and shown as reserved all day, and admission counts it", async () => {
  fresh();
  const now = Date.UTC(2026, 9, 27, 18, 0);
  env.clock.set(now);
  const dead = { workspaceId: "ws1", day: today(), microUsd: BUDGET_MICRO - RESERVE + 1, reservations: { dead: 5_600 }, calls: 40, inFlight: 1, inFlightAt: new Date(now - M.ASK_IN_FLIGHT_STALE_MS - 1).toISOString() };
  env.seed(budgetPath(), dead);
  const status = M.askBudgetStatus("ws1", today(), dead);
  assert.deepEqual([status.spentUsd * 1e6, status.reservedUsd * 1e6, status.remainingUsd * 1e6], [BUDGET_MICRO - RESERVE + 1 - 5_600, 5_600, RESERVE - 1]);
  // the stale in-flight count no longer blocks, but the dead call's hold still counts: this one does not fit
  assert.equal((await metered(() => ask())).error?.message, M.ASK_BUDGET_USED);
  assert.equal(model.calls.length, 0);
  assert.deepEqual(env.db.read(budgetPath()), dead, "nothing released, nothing written");
});

test("askStats: this instance's counts, a copy; forgetAskStats starts them again", () => {
  M.forgetAskStats();
  const a = M.askStats();
  a.calls = 99;
  assert.equal(M.askStats().calls, 0, "a copy");
  assert.deepEqual(Object.keys(M.askStats()).sort(), ["budgetRefusals", "calls", "failures", "since", "timeouts"]);
});

// ---------- the routes ----------
const t1 = { termId: "t1" };
const staffAsk = async (request) => {
  const r = await fx.call(staffRoute, "POST", { email: fx.ERIN, body: { request, termId: "t1", runId: "r1", versionId: "v1" } }, env);
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const advisorAsk = async (email, question, auto = false) => {
  const r = await fx.call(advisorRoute, "POST", { email, params: t1, body: { question, auto } }, env);
  assert.equal(r.status, 200, r.text);
  return r.json;
};

test("over budget, the staff and advisor Ask routes answer the sentence, ask no model and charge nothing", async () => {
  fresh();
  const used = { workspaceId: "ws1", day: today(), microUsd: 250_000, calls: 12 };
  env.seed(budgetPath(), used);
  // staff: a request the typed forms don't read goes to the model, and the day is used up
  const staff = await staffAsk("balance the 95-703 sections please");
  assert.deepEqual([staff.answer, staff.plan, staff.error, staff.source], [M.ASK_BUDGET_USED, null, null, "app"]);
  // advisor, read only: an open question
  const open = await advisorAsk(ANN, "Do Ada Lovelace and Grace Hopper share a class?");
  assert.deepEqual([open.answer, open.source, open.refused], [M.ASK_BUDGET_USED, "data", false]);
  // advisor, Can edit, Auto: an open change request
  const auto = await advisorAsk(EDIE, "can you move x00000003 somewhere with free afternoons", true);
  assert.deepEqual([auto.answer, auto.refused, auto.proposals], [M.ASK_BUDGET_USED, false, undefined]);
  // typed commands still work
  const typed = await advisorAsk(EDIE, "move x00000003 95-703 to C", true);
  assert.equal(typed.proposals.length, 1);
  assert.equal(model.calls.length, 0, "no model call over budget");
  assert.deepEqual(env.db.read(budgetPath()), used, "nothing charged");
  assert.equal(stats().budgetRefusals, 3);
  // a new day (the doc gone): the same request reaches the model and is charged to the term's workspace
  env.db.unseed(budgetPath());
  const back = await staffAsk("balance the 95-703 sections please");
  assert.deepEqual([back.answer, back.source], ["Two sections are close.", "model_words"]);
  assert.equal(model.calls.length, 1);
  assert.deepEqual([env.db.read(budgetPath()).calls, env.db.read(budgetPath()).microUsd], [1, ANSWER]);
  // the day busy (ASK_IN_FLIGHT_MAX calls in flight): both routes answer the busy sentence, no model asked
  env.seed(budgetPath(), { workspaceId: "ws1", day: today(), microUsd: 0, calls: 5, inFlight: M.ASK_IN_FLIGHT_MAX });
  assert.equal((await staffAsk("balance the 95-703 sections please")).answer, M.ASK_BUSY);
  assert.equal((await advisorAsk(ANN, "Do Ada Lovelace and Grace Hopper share a class?")).answer, M.ASK_BUSY);
  assert.equal((await advisorAsk(EDIE, "can you move x00000003 somewhere with free afternoons", true)).answer, M.ASK_BUSY);
  assert.equal(model.calls.length, 1, "no model call while busy");
});

/** The paths of every document read by `fn` (a query's documents aside). */
async function docsRead(fn) {
  const proto = Object.getPrototypeOf(env.db.doc("x/y"));
  const get = proto.get;
  const paths = [];
  proto.get = function () {
    paths.push(this.path);
    return get.call(this);
  };
  try {
    await fn();
  } finally {
    proto.get = get;
  }
  return paths;
}

test("ASK_DAILY_BUDGET_USD=0 turns the model off (round 10 review): GET /api/assistant/ask says off, the no-model answers apply, no budget doc is read", async () => {
  fresh();
  const { MODEL_OFF_INTRO, withHelp } = await import("./advisor-ask.ts");
  const { OPEN_UNAVAILABLE } = await import("./ask-auto.ts");
  const enabled = async () => {
    const r = await fx.call(staffRoute, "GET", { email: fx.ERIN }, env);
    assert.equal(r.status, 200, r.text);
    return r.json.enabled;
  };
  assert.equal(await enabled(), true, "a key is set up");
  process.env.ASK_DAILY_BUDGET_USD = "0";
  try {
    const paths = await docsRead(async () => {
      assert.equal(await enabled(), false, "the model is off, key or no key");
      // staff: the request the typed forms don't read gets the no-model hint, not the budget's "resets at midnight";
      // round 8: as Ask's model switched off, never "adds a model key" (a key is set up)
      assert.equal((await staffAsk("balance the 95-703 sections please")).answer, noModelHint(false, true, "off"));
      // advisor, read only: an open question; Can edit, Auto: an open change request
      assert.equal((await advisorAsk(ANN, "Do Ada Lovelace and Grace Hopper share a class?")).answer, withHelp(MODEL_OFF_INTRO));
      assert.equal((await advisorAsk(EDIE, "can you move x00000003 somewhere with free afternoons", true)).answer, OPEN_UNAVAILABLE);
      // typed commands still work
      assert.equal((await advisorAsk(EDIE, "move x00000003 95-703 to C", true)).proposals.length, 1);
    });
    assert.deepEqual(paths.filter((p) => p.startsWith(`${M.ASK_BUDGET}/`)), [], "no budget doc read");
    assert.equal(model.calls.length, 0);
    assert.equal(env.db.read(budgetPath()), undefined, "nothing charged");
    assert.deepEqual(stats(), { calls: 0, timeouts: 0, failures: 0, budgetRefusals: 0 }, "never a budget refusal");
    // callAskModel still refuses on its own (the backstop for a caller that skips the gate)
    assert.ok(M.isAskBudgetError((await metered(() => ask())).error));
  } finally {
    delete process.env.ASK_DAILY_BUDGET_USD;
  }
  assert.equal(await enabled(), true, "back on with the budget");
});

test("the staff Ask route passes req.signal: a request that goes away stops the model call (no timeout, no failure)", async () => {
  fresh();
  model.delayMs = 10_000;
  const stop = new AbortController();
  const req = new Request("http://localhost/api/assistant/ask", {
    method: "POST",
    headers: { authorization: env.token(fx.ERIN), "content-type": "application/json" },
    body: JSON.stringify({ request: "balance the 95-703 sections please", termId: "t1", runId: "r1", versionId: "v1" }),
    signal: stop.signal,
  });
  setTimeout(() => stop.abort(), 150);
  const started = Date.now();
  const res = await staffRoute.POST(req, { params: Promise.resolve({}) });
  assert.ok(Date.now() - started < 5_000, "the route did not wait for the model");
  assert.equal(res.status, 200);
  // the person has gone: the reply is the plain one, and a Stop is nobody's failure (2026-11-09: nothing logged)
  assert.equal((await res.json()).answer, askDownText({ kind: "none" }, noModelHint(false, true, "down")));
  assert.equal(model.calls.length, 1);
  assert.deepEqual(stats(), { calls: 1, timeouts: 0, failures: 0, budgetRefusals: 0 });
});

// ---------- the source ----------
const ROOT = fileURLToPath(new URL("../", import.meta.url)); // src/
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

test("a reservation lost to contention past every retry is a failure in this instance's counts, not a budget refusal; the model is not asked", async () => {
  fresh();
  env.db._abortTimes(4); // the first run and the three rounds of firebaseAdmin's outer retry, each refused
  const r = await metered(() => ask());
  assert.ok(r.error && !M.isAskBudgetError(r.error), String(r.error));
  assert.equal(model.calls.length, 0, "no reservation, no model call");
  assert.equal(env.db.read(budgetPath()), undefined, "nothing written");
  assert.deepEqual(stats(), { calls: 0, timeouts: 0, failures: 1, budgetRefusals: 0 });
});

test("only ask-model.ts calls the model, with the limits; both Ask routes set maxDuration and pass req.signal", () => {
  const callers = walk(ROOT).filter((p) => /\bgenerateText\s*\(/.test(readFileSync(p, "utf8")));
  assert.deepEqual(callers.map((p) => p.slice(ROOT.length).replaceAll("\\", "/")), ["lib/ask-model.ts"]);
  // 2026-10-31 (round 2 H review): every system prompt a charged call sends is one ASK_LEAST_RESERVE_MICRO counts, so
  // "used up" stays admission's rule. 2026-11-09 (one Ask path): the browser's model gets STAFF_SYSTEM too, with the
  // same prompt and reply schema, so its answer is bound to the very prompt Claude would have read
  const systems = walk(ROOT).flatMap((p) => [...readFileSync(p, "utf8").matchAll(/callAskModel\(\{ system: (\w+)/g)].map((m) => m[1]));
  // 2026-11-20: the check after a build (build-check.ts) is a charged call too. Its system prompt is shorter than the
  // three ASK_LEAST_RESERVE_MICRO is computed from, but it never goes with an empty prompt: even its smallest summary
  // (one line) reserves at least ASK_LEAST_RESERVE_MICRO, privacy note included, so "used up" stays admission's rule
  assert.deepEqual([...new Set(systems)].sort(), ["ADVISOR_ASK_SYSTEM", "CHECK_SYSTEM", "STAFF_SYSTEM", "SYSTEM"]);
  const smallest = C.checkSummary({ unplaced: [{ andrewId: "a1", course: "95-703", reason: "", options: [] }], uneven: [], rooms: [], longDays: [], friday: [], questions: [], totals: {} }, [], 100_000);
  assert.ok(M.askReserveMicroUsd(`${PRIVACY_SYSTEM_NOTE}\n${C.CHECK_SYSTEM}`, smallest.prompt, ASK_PRICE_USD_PER_MTOK).total >= ASK_LEAST_RESERVE_MICRO, "the check's smallest call reserves at least the least reserve");
  assert.match(read("lib/assistant-ask.ts"), /Math\.min\(\.\.\.\[SYSTEM, STAFF_SYSTEM, ADVISOR_ASK_SYSTEM\]\.map/);
  assert.match(read("lib/assistant-ask.ts"), /await callAskModel\(\{ system: STAFF_SYSTEM, prompt, schema, \.\.\.call \}\)/);
  assert.doesNotMatch(read("lib/assistant-ask.ts"), /LOCAL_STAFF_SYSTEM|compactStaffAskPrompt|source === "local" \? repair/);
  const src = read("lib/ask-model.ts");
  assert.match(src, /maxRetries: ASK_MAX_RETRIES,/);
  assert.match(src, /timeout: ms,/);
  // 2026-11-09: and a 429 ends the call at once (the breaker waits out its retry-after, the backup takes the question)
  assert.match(src, /abortSignal: AbortSignal\.any\(signal \? \[signal, deadline, limited\.signal\] : \[deadline, limited\.signal\]\),/);
  assert.match(src, /FieldValue\.increment\(Math\.min\(held, Math\.max\(0, chargeMicro\)\) - held\)/, "a settle never charges past what it holds");
  assert.match(src, /if \(!askBudgetFits\(data, reserve\.total\)\) throw new AskBudgetError\(\);/, "admission counts this call's reservation");
  assert.match(src, /runTransaction\(/, "the reservation is a transaction");
  assert.match(src, /\}, \{ maxAttempts: 2 \}\)\.catch\(/, "two SDK attempts at most before the model call: the route has 30 s in all");
  for (const r of ["app/api/assistant/ask/route.ts", "app/api/advisor/terms/[termId]/ask/route.ts"]) {
    const route = read(r);
    assert.match(route, /^export const maxDuration = 30;$/m, r);
    assert.match(route, /req\.signal/, r);
    // a route file exports its handlers and segment config only
    for (const m of route.matchAll(/^export (?:const|async function|function) (\w+)/gm)) assert.ok(["GET", "POST", "runtime", "dynamic", "maxDuration"].includes(m[1]), `${r}: ${m[1]}`);
  }
  const advisor = read("lib/advisor-store.ts");
  assert.match(advisor, /callAskModel\(\{ system: ADVISOR_ASK_SYSTEM, prompt, workspaceId: term\.workspaceId, signal, people: \{ students: head\.dataset\.students, typed: \[question\]/);
  assert.match(advisor, /translateAssistantRequest\(question, catalog, view\.unplaced, view\.assignments, \{ workspaceId: term\.workspaceId, signal: opts\.signal, people: \{ students: head\.dataset\.students, typed: \[question\]/);
});
