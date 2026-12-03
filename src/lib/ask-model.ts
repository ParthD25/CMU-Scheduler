// Server only (round 10, F4). Every Ask model call goes through callAskModel: the staff Ask's intents
// (assistant-ask.ts translateAskIntents), the advisor's Auto change (translateAssistantRequest) and the advisor's open
// question (advisor-store.ts advisorAsk). This is the ONLY file that calls the model and the only one that writes
// ask_budget/.
//   - Bounded: at most one retry (maxRetries 1; the SDK's own default is 2, each waiting out a retry-after of up to a
//     minute), a 20-second limit on the whole call, the retry and its wait included (ASK_TIMEOUT_MS), and the request's
//     own signal, so a closed tab or a Stop ends the call (Next aborts req.signal when the client goes before the
//     answer: next/dist/server/web/spec-extension/adapters/next-request.js). Both Ask routes set maxDuration = 30.
//   - A daily budget per workspace, on the Pacific day (the Spark quota's): ask_budget/{workspace}_{day} {workspaceId,
//     day, microUsd, reservations, calls, inFlight, inFlightAt, inputTokens, outputTokens, updatedAt}. microUsd is what
//     calls settled to plus what open reservations hold; reservations maps each call's id to what it holds (0 once
//     settled). Reserve, then settle: ONE transaction (1 read + 1 write) before the call refuses it when the day cannot
//     hold its reservation (spent + reserved + this call's reservation > ASK_DAILY_BUDGET_USD, env, default $0.25, or
//     calls ≥ ASK_DAILY_CALLS_MAX (400): AskBudgetError, ASK_BUDGET_USED; inFlight ≥ ASK_IN_FLIGHT_MAX: ASK_BUSY;
//     nothing written), else charges the reservation under a fresh id; ONE transaction after it (1 read + 1 write)
//     settles that id to what the call used, never above what it holds, and ends the in-flight count. So 2 reads + 2
//     writes per model call, 1 read per refusal. Questions racing on one workspace cannot pass the budget, and it is a
//     hard cap (2026-10-31, round 2 H: the check once read spent alone, so the day's last call could end up to its own
//     worst case over; a hard cap is the default chosen, office to confirm). Both refusals count as budgetRefusals.
//   - The reservation (askReserveMicroUsd) is the whole prompt with ASK_TOKENIZER_SLACK (the chars/4 estimate can run
//     under the real tokenizer) plus the output cap, once for each attempt the call may make (the first and its one
//     retry: a failed first attempt may have been billed, and the answer's usage covers only the last one). A settle
//     is keyed by the reservation's id, so one retried after a lost answer charges nothing twice.
//   - A call that did not answer (the time limit, a Stop, an API error) may still have been billed: it keeps its whole
//     reservation (the conservative side, round 2 policy). A failed settle is logged and the reservation stays charged
//     and in flight (the conservative side too).
//     An instance killed between the two writes leaves inFlight one too high; so every reservation also writes
//     inFlightAt (the server's ISO time), and the next reservation reads inFlight as 0 when inFlightAt is older than
//     ASK_IN_FLIGHT_STALE_MS (3 minutes; the routes' maxDuration is 30 s, so no real call is still running) and sets
//     the count to 1 instead of adding to it. The Monitor's In flight column shows the count as stored until then.
//   - This instance's counts since it started (askStats: calls, timeouts, failures, budget refusals) for Settings ›
//     System and the Monitor. A Stop is a call, neither a timeout nor a failure.
//   - 2026-11-09: a failure is named at the call (ask-health.ts AskApiError: no_key, bad_key, rate_limited, timeout,
//     api_down, other; budget stays AskBudgetError), the keys are tried in secrets' order with the breaker skipping a
//     key that just failed, and Settings › System is told which engine answered. A 429 ends the call at once.
//   - 2026-11-14 (Ask on Groq; the plan and its EGM review): the key's shape picks the provider
//     (ask-providers.ts): Anthropic's claude-haiku-5-5 or Groq's openai/gpt-oss-120b, one price and one output cap for
//     both. A key whose provider can't take the request in one call (Groq's 8K tokens a minute) is skipped before
//     anything is reserved (request_too_large), and the next key or the backup takes it. Refusals that are never
//     billed hand their reservation back; an answer cut off at the output cap is charged and named cut_off. The walk
//     can cross providers (the re-review of 2026-11-14), so each answer and failure carries its key's provider
//     (ask-health.ts) and the owner's lines name the right one; a size skip earlier in the walk is what the caller
//     hears, whatever a later key's failure.
//   - 2026-11-14 (one shared server key; its EGM synthesis): the keys are the saved one (switched on), then the
//     server's, Groq's before Anthropic's (secrets.ts, which alone reads their variables; this file only ever passes a
//     key to the SDK, never lets it read one). A key refused or with no credit gives way to the next one whatever its
//     source (ask-health.ts keyGivesWay, the gate's rule too); a rate limit, an outage or a timeout ends the call for
//     every key, so a Groq 429 never moves a question to Anthropic.
//   - 2026-11-20 (the owner's privacy design of 2026-11-19 late; SEC-009): apiModelCall, the one place that reaches a
//     hosted provider, runs every system prompt, prompt and reply schema through ask-privacy.ts first. Each roster
//     Andrew ID, full name and email, and any name a person typed that the term does not hold, becomes a random token
//     for that call (S_4821) or a neutral word; a last substring check refuses the call if one is still there. The reply
//     is mapped back before anyone reads it, and a token never issued (or a raw roster ID or name) refuses it. The map
//     lives in that call's memory only. Here, not in each caller, so every hosted path (the staff Ask, the advisor's
//     question and Auto change, the build check) is covered by construction. The browser backup keeps the raw prompt: it
//     runs on the person's own computer, and askPromptHash binds the raw prompt.
import { createHash, randomUUID } from "node:crypto";
import { FieldValue, type DocumentReference } from "firebase-admin/firestore";
import { ASK_MAX_INPUT_TOKENS, ASK_MAX_OUTPUT_TOKENS, estimateTokens } from "./assistant-limits";
import { pacificDay } from "./audit-chain";
import { serverIso, serverNow, serverTimestamp } from "./clock";
import { adminDb, logError } from "./firebaseAdmin";
import type { LanguageModel, Output as AiOutput } from "ai";
import { askApiErrorOf, AskApiError, askBreakerFor, classifyAskError, forgetAskHealth, keyGivesWay, noteApiAnswer, noteApiFailure, retryAfterMsOf } from "./ask-health";
import { LOCAL_CONTEXT, LOCAL_MAX_OUTPUT } from "./ask-backup-text";
import { openPrivacyCall, PRIVACY_SYSTEM_NOTE, type AskPeople } from "./ask-privacy";
import { ASK_PROVIDERS, providerOfKey, type AskProvider } from "./ask-providers";
import { fingerprint, modelKeyCandidates, type ModelKeyCandidate } from "./secrets";
import type { AskBudgetStatus, AskStats } from "./types";

/** What Ask's API model costs at most, USD per million tokens: at least each provider's list price, so one price
 *  serves both (2026-11-14, EGM synthesis item 4: a price per provider would bring back round 2 H's "least
 *  reservation" bug wherever a reservation is sized without knowing the key). Groq's openai/gpt-oss-120b: $0.15 in,
 *  $0.60 out (Groq's pricing page as the plan read it on 2026-11-14; cached input $0.075). Claude Haiku 5.5: $0.10 in,
 *  $0.50 out, first-party, prompts up to 100K tokens (the Claude API reference on 2026-10-27; Ask's prompts are capped
 *  at 20K), so a Claude call is charged a little over its cost. Groq's free tier costs nothing: the budget is a ceiling.
 *  A test pins these to the model ids, so change them together. Here, not in assistant-ask.ts (which re-exports it),
 *  since 2026-10-31 (round 2 H review): askBudgetStatus needs it, and assistant-ask.ts imports this file. */
export const ASK_PRICE_USD_PER_MTOK = { input: 0.15, output: 0.6 } as const;

export const ASK_BUDGET = "ask_budget";
/** The whole model call, its one retry and the wait before it included. */
export const ASK_TIMEOUT_MS = 20_000;
export const ASK_MAX_RETRIES = 1;
/** Per workspace per Pacific day (ASK_DAILY_BUDGET_USD in the environment overrides it). About 57 calls at the input
 *  cap with 25% tokenizer slack plus the output cap ($0.00435 each; about 89 before 2026-11-14's price and output cap),
 *  or 250–500 typical ones. While a call runs it holds that worst case for both of its attempts; settling hands back
 *  what it did not use. */
export const ASK_DAILY_BUDGET_USD = 0.25;
export const ASK_DAILY_CALLS_MAX = 400;
export const ASK_BUDGET_USED = "Ask's daily budget for this workspace is used up; typed commands still work. It resets at midnight Pacific.";
/** Model calls in flight per workspace at most: the budget's worst case is bounded even if an instance dies mid-call. */
export const ASK_IN_FLIGHT_MAX = 5;
export const ASK_BUSY = "Ask is already answering several questions for this workspace; try again in a moment. Typed commands still work.";
/** An in-flight count whose last reservation is older than this is from calls that died mid-way (the routes end at 30 s):
 *  the next reservation starts the count again at 1. */
export const ASK_IN_FLIGHT_STALE_MS = 3 * 60_000;
/** The chars/4 estimate (estimateTokens) can run under the real tokenizer by about this much: reservations allow it. */
export const ASK_TOKENIZER_SLACK = 1.25;

/** The workspace's Ask budget for today is used up, or too many of its questions are in flight: the caller answers
 *  e.message (ASK_BUDGET_USED or ASK_BUSY, never the model's words). */
export class AskBudgetError extends Error {
  readonly code = "ask_budget";
  constructor(message: string = ASK_BUDGET_USED) {
    super(message);
    this.name = "AskBudgetError";
  }
}
/** By its code, not instanceof (a dev reload evaluates this module again, with a class of its own). */
export const isAskBudgetError = (err: unknown): err is AskBudgetError => (err as { code?: unknown } | null)?.code === "ask_budget";

/** ASK_DAILY_BUDGET_USD from the environment (a number ≥ 0; 0 turns the model off: workspaces.assistantAskEnabled
 *  answers false, round 10 review), else the default. */
export function askDailyBudgetUsd(): number {
  const raw = process.env.ASK_DAILY_BUDGET_USD?.trim();
  if (!raw) return ASK_DAILY_BUDGET_USD;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : ASK_DAILY_BUDGET_USD;
}

export const askBudgetDocId = (workspaceId: string, day: string): string => `${workspaceId}_${day}`;

/** A call's cost in whole micro-USD, rounded up, at `price` USD per million tokens (integer arithmetic: a price is a
 *  whole number of pico-USD per token). */
export function askCostMicroUsd(tokens: { input: number; output: number }, price: { readonly input: number; readonly output: number }): number {
  const pico = Math.max(0, tokens.input) * Math.round(price.input * 1e6) + Math.max(0, tokens.output) * Math.round(price.output * 1e6);
  return Math.ceil(pico / 1e6);
}

/** What a call reserves before the model is asked (micro-USD): the whole prompt with ASK_TOKENIZER_SLACK and the
 *  output cap, for each attempt it may make (1 + ASK_MAX_RETRIES). `attempt` is one attempt's share. */
export function askReserveMicroUsd(system: string, prompt: string, price: { readonly input: number; readonly output: number }): { attempt: number; total: number } {
  const input = Math.ceil((estimateTokens(system) + estimateTokens(prompt)) * ASK_TOKENIZER_SLACK);
  const attempt = askCostMicroUsd({ input, output: ASK_MAX_OUTPUT_TOKENS }, price);
  return { attempt, total: attempt * (1 + ASK_MAX_RETRIES) };
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** What the day's open reservations hold (micro-USD); a doc from before the map holds none. */
function reservedMicro(data: Record<string, unknown> | undefined): number {
  const r = data?.reservations;
  if (!r || typeof r !== "object") return 0;
  return Object.values(r as Record<string, unknown>).reduce((n: number, v) => n + Math.max(0, num(v)), 0);
}

/** One workspace's day as stored (`data` = the budget doc, or undefined when nothing was spent yet). spentUsd is what
 *  calls settled to; reservedUsd what calls still running hold (and calls killed mid-call, until the day ends);
 *  remainingUsd the rest of the budget. A call goes ahead only when its reservation fits in remainingUsd. exhausted
 *  ("used up") is admission's own rule (askBudgetFits) for `leastMicro`, the least a call reserves: the Monitor and
 *  Settings › System pass assistant-ask.ts ASK_LEAST_RESERVE_MICRO (the smallest charged system prompt), the default
 *  is an empty prompt. 2026-10-31 (round 2 H review): it once read spent + reserved ≥ the budget, so a day that
 *  refused every call still read as not used up, with money left. ponytail: a call's own prompt adds to its
 *  reservation, so a day that reads as not used up can still refuse a long question; remainingUsd shows how close. */
export function askBudgetStatus(workspaceId: string, day: string, data: Record<string, unknown> | undefined, leastMicro = askReserveMicroUsd("", "", ASK_PRICE_USD_PER_MTOK).total): AskBudgetStatus {
  const microUsd = num(data?.microUsd);
  const reserved = Math.min(microUsd, reservedMicro(data));
  const calls = num(data?.calls);
  const budgetUsd = askDailyBudgetUsd();
  const budgetMicro = Math.round(budgetUsd * 1e6);
  return {
    workspaceId,
    day,
    spentUsd: (microUsd - reserved) / 1e6,
    reservedUsd: reserved / 1e6,
    remainingUsd: Math.max(0, budgetMicro - microUsd) / 1e6,
    budgetUsd,
    calls,
    callsMax: ASK_DAILY_CALLS_MAX,
    inFlight: num(data?.inFlight),
    exhausted: !askBudgetFits(data, leastMicro),
  };
}

/** True when the day (`data`) can take a reservation of `reserveMicro` more: spent + reserved + it ≤ the budget. */
export function askBudgetFits(data: Record<string, unknown> | undefined, reserveMicro: number): boolean {
  return num(data?.calls) < ASK_DAILY_CALLS_MAX && num(data?.microUsd) + reserveMicro <= Math.round(askDailyBudgetUsd() * 1e6);
}

// ---------- this instance's counts ----------
const freshStats = (): AskStats => ({ calls: 0, timeouts: 0, failures: 0, budgetRefusals: 0, since: new Date(serverNow()).toISOString() });
// on globalThis, so every instance of this module (a dev reload evaluates it again) shares one count
const STATS_KEY = Symbol.for("scheduler.askStats");
const stats = (): AskStats => ((globalThis as Record<symbol, AskStats | undefined>)[STATS_KEY] ??= freshStats());
export const askStats = (): AskStats => ({ ...stats() });
/** Forget this instance's counts (tests), and what it knows of Ask's health (the breaker, ask-health.ts) with them. */
export const forgetAskStats = (): void => {
  (globalThis as Record<symbol, AskStats | undefined>)[STATS_KEY] = freshStats();
  forgetAskHealth();
};

type Hooks = { askTimeoutMs?: number; groqBaseUrl?: string };
const hooks = (): Hooks | undefined =>
  process.env.NODE_ENV === "test" ? (globalThis as { __schedulerTestHooks?: Hooks }).__schedulerTestHooks : undefined;
/** The time limit (a node test shortens it through the NODE_ENV=test seam; production is always ASK_TIMEOUT_MS). */
const timeoutMs = (): number => hooks()?.askTimeoutMs ?? ASK_TIMEOUT_MS;
/** Where Groq calls go: the tests' stand-in through the same seam (test-firestore.mjs sets a dead local address by
 *  default, so no test reaches Groq), else Groq's own. Never an environment variable (2026-11-14, EGM item 2): Settings
 *  › System warns only about ANTHROPIC_BASE_URL, so a redirect of prompts holding Andrew IDs would go unseen. */
const groqBaseUrl = (): string | undefined => hooks()?.groqBaseUrl || undefined;

// ---------- one request's size, per provider (2026-11-14) ----------
/** The backup on the person's computer takes a prompt of at most this many estimated tokens (ask-backup-text.ts
 *  fitsBackup: its context less its output cap and 256 of room). */
export const ASK_BACKUP_INPUT_CAP = LOCAL_CONTEXT - LOCAL_MAX_OUTPUT - 256;
/** The most system + prompt may hold for this provider, in estimateTokens' measure (inputTokenError's and the backup's).
 *  Anthropic: its 20K cap. Groq: its tokens-a-minute window counts the prompt and the reply schema, which the chars/4
 *  estimate can undercount by ASK_TOKENIZER_SLACK, plus the output cap and the framing margin; one request over it is
 *  refused with a 413. So it fits when ceil((system + prompt + schema) × slack) + output cap + margin ≤ the window. */
export function askInputCap(provider: AskProvider, schema?: Record<string, unknown> | null): number {
  const w = ASK_PROVIDERS[provider].window;
  if (w.kind === "input") return w.cap;
  return Math.floor((w.tokensPerMinute - ASK_MAX_OUTPUT_TOKENS - w.margin) / ASK_TOKENIZER_SLACK) - (schema ? estimateTokens(JSON.stringify(schema)) : 0);
}
/** The early size check's caps for one request (2026-11-14, EGM item 5): `first`, what the first key's provider takes
 *  (the staff Ask drops the other term's block over it); `loosest`, the most any engine that may answer takes, the
 *  backup's when it may stand in (a prompt over it is refused up front). From the keys Ask would try, never the
 *  breaker, so a backup offer's prompt, whose hash binds the answer coming back, is built the same on both requests.
 *  Without a key: the backup's when it may answer, else ASK_MAX_INPUT_TOKENS. The call checks each key again
 *  (apiModelCall), so a prompt within `loosest` but over a key's window skips that key, never fails on it. */
export async function askInputCaps({ schema, localOk }: { schema?: Record<string, unknown> | null; localOk?: boolean }): Promise<{ first: number; loosest: number }> {
  const caps = [...(await modelKeyCandidates()).map((c) => askInputCap(c.provider, schema)), ...(localOk ? [ASK_BACKUP_INPUT_CAP] : [])];
  if (!caps.length) return { first: ASK_MAX_INPUT_TOKENS, loosest: ASK_MAX_INPUT_TOKENS };
  return { first: caps[0], loosest: Math.max(...caps) };
}
/** apiModelCall's size rule for the availability gate (ask-health.ts askApiAvailability; 2026-11-14, re-review 2): which
 *  keys' providers take a request of `size` estimated tokens (system + prompt) with this reply schema. The gate
 *  walked every key's breaker while the call passed over a key too small for the request first, so a question too big
 *  for Groq read "unavailable" while Groq's breaker was open (a rate limit is routine at 8K tokens a minute) and "too
 *  broad" or the server key's answer once it closed. */
export const askFits = (size: number, schema?: Record<string, unknown> | null) => (provider: AskProvider): boolean => size <= askInputCap(provider, schema);
/** The gate's rule before the request is built (the staff Ask's model gates, the advisor's Auto change): its size isn't
 *  known yet, so it is taken as one any key may be too big for, and only keys known refused hold the gate
 *  (askApiAvailability). A request that fits a key whose breaker is open (a limit, a down API) is refused by the call's
 *  own walk at once, with that breaker's reason and without a call or a reservation, the answer the gate would have
 *  given; one that fits no key is told "too large" by the early check first (re-review 3: taken as the largest the
 *  check lets through, a question too big for a lone Groq key read "unavailable" while its breaker was open, "too
 *  large" once it closed). */
export const askFitsUnbuilt = (): boolean => false;

const isAbortLike = (err: unknown): boolean => {
  const name = (err as { name?: unknown } | null)?.name;
  return name === "AbortError" || name === "TimeoutError" || name === "ResponseAborted";
};

/** The workspace and the request a model call is made for. */
export interface AskCall {
  workspaceId: string;
  /** The request's own signal (req.signal): a closed tab or a Stop ends the call. */
  signal?: AbortSignal | null;
  /** The person's browser has a model ready (issue #106): when the call can't be made or fails, throw a
   *  LocalModelOffer with the prompt instead of the error (a Stop never becomes an offer). */
  localOk?: boolean;
  /** The browser model's answer to an earlier offer: used as the model's text when the prompt built now is the one
   *  offered (same hash), never sent to the API and never charged to the budget. */
  local?: { text: string; promptHash: string } | null;
  /** 2026-11-20 (ask-privacy.ts): the students the prompt may name and what the person typed. Every hosted call needs it;
   *  without it the call is refused before anything is reserved or sent. */
  people?: AskPeople;
}

// ---------- a model in the person's browser (issue #106, 2026-10-30) ----------
/** At most this much of a browser model's text is read. */
export const ASK_LOCAL_TEXT_MAX = 4000;
export const ASK_LOCAL_STALE = "The schedule changed while Ask was answering; ask again.";
/** The server's model is off or failed and the browser has one: the prompt it should answer, and why (the reply the
 *  person sees until the browser's answer comes back, or if it never does). */
export class LocalModelOffer extends Error {
  readonly code = "ask_local_offer";
  readonly system: string;
  readonly prompt: string;
  readonly reason: unknown;
  /** The reply schema the browser decodes against (2026-10-30): narrowed to what this request names
   *  (assistant-ask.ts requestAskSchema); null for the route's general one. */
  readonly schema: Record<string, unknown> | null;
  constructor(system: string, prompt: string, reason: unknown, schema: Record<string, unknown> | null = null) {
    super("The backup on this computer can answer this.");
    this.name = "LocalModelOffer";
    this.system = system; // no parameter properties: node's strip-only TypeScript runs this file in the tests
    this.prompt = prompt;
    this.reason = reason;
    this.schema = schema;
  }
}
/** By its code, not instanceof (a dev reload evaluates this module again, with a class of its own). */
export const localOfferOf = (err: unknown): LocalModelOffer | null => ((err as { code?: unknown } | null)?.code === "ask_local_offer" ? (err as LocalModelOffer) : null);
/** A browser answer made for another prompt: the schedule (or the request's scope) changed in between. */
export class AskLocalError extends Error {
  readonly code = "ask_local";
  constructor() {
    super(ASK_LOCAL_STALE);
    this.name = "AskLocalError";
  }
}
export const isAskLocalError = (err: unknown): err is AskLocalError => (err as { code?: unknown } | null)?.code === "ask_local";
/** What binds a browser answer to the prompt it was made for. The prompt holds only rows the person can already read. */
export const askPromptHash = (system: string, prompt: string): string => createHash("sha256").update(`${system}\u0000${prompt}`).digest("hex");

/** The transaction after a call (1 read + 1 write): reservation `id` settled to `chargeMicro`, never above what it
 *  holds. Once only: a reservation already settled (a settle retried after a lost answer) or never made is left alone.
 *  Never throws: a failed settle is logged, the reservation stays charged and in flight, and the answer still goes out.
 *  A call that used more than it reserved (a tokenizer past the slack) is charged its reservation and logged, so the
 *  day never passes the budget (the Monitor's token columns still show what it used). */
export async function settleAskReservation(ref: DocumentReference, id: string, chargeMicro: number, tokens: { input: number; output: number }): Promise<void> {
  try {
    await adminDb().runTransaction(async (tx) => {
      const held = num(((await tx.get(ref)).data()?.reservations as Record<string, unknown> | undefined)?.[id]);
      if (held <= 0) return;
      if (chargeMicro > held) console.warn(`[ask] a call used ${chargeMicro} micro-USD, over its reservation of ${held}: charged ${held}`);
      tx.set(
        ref,
        {
          microUsd: FieldValue.increment(Math.min(held, Math.max(0, chargeMicro)) - held),
          reservations: { [id]: 0 },
          inFlight: FieldValue.increment(-1),
          inputTokens: FieldValue.increment(tokens.input),
          outputTokens: FieldValue.increment(tokens.output),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
    });
  } catch (err) {
    logError(err);
  }
}

/**
 * One Ask model call: the call and its largest possible cost reserved (one transaction: 1 read + 1 write), the model
 * asked within the limits above, the reservation settled to the answer's usage (1 write), the text returned. Throws
 * AskBudgetError when today's budget is used up or ASK_IN_FLIGHT_MAX calls are already in flight, the SDK's own error
 * when the call was stopped, and otherwise an AskApiError naming why (ask-health.ts: no_key, bad_key, rate_limited,
 * timeout, api_down, other; since 2026-11-14 no_credit, request_too_large, cut_off too); the callers say so in plain
 * words. `key`: a model key to use as it is (tests), else the keys secrets.modelKeyCandidates lists. `schema`: the
 * reply's JSON schema, sent as the provider's structured output (the same one the browser's model decodes against,
 * 2026-11-09); the caller still reads the text tolerantly.
 * With `localOk`, any failure but a Stop becomes a LocalModelOffer: the browser's model takes over (a budget refusal
 * too, as before; its reason is "budget").
 */
export async function callAskModel(args: AskCall & { system: string; prompt: string; key?: string | null; schema?: Record<string, unknown> | null }): Promise<{ text: string; source: "model" | "local" }> {
  if (args.local) {
    if (askPromptHash(args.system, args.prompt) !== args.local.promptHash) throw new AskLocalError();
    return { text: args.local.text.slice(0, ASK_LOCAL_TEXT_MAX), source: "local" };
  }
  try {
    return { ...(await apiModelCall(args)), source: "model" };
  } catch (err) {
    if (args.localOk && !args.signal?.aborted) throw new LocalModelOffer(args.system, args.prompt, err, args.schema ?? null);
    throw err;
  }
}

/** What Ask says with no model key (assistant-ask.ts answers it without a throw; failure-log.ts reads it as no_key). */
export const ASK_NOT_CONFIGURED = "Ask is not configured.";

/** The reply schema as the provider's structured output, with the text left as it came: readAskIntents parses it, the
 *  same tolerant reading the browser model's text gets (the SDK's own parse would throw on a reply it can't read).
 *  Exported for scripts/groq-smoke.mjs, which sends Ask's own request. */
export function replyOutput(schema: Record<string, unknown>): AiOutput.Output<string, string, never> {
  return {
    name: "ask_reply",
    responseFormat: Promise.resolve({ type: "json", schema: schema as never, name: "ask_reply" }),
    parseCompleteOutput: async ({ text }) => text,
    parsePartialOutput: async () => undefined,
    createElementStreamTransform: () => undefined,
  };
}

/**
 * The API model call itself (callAskModel without the browser model). The API model first, always; per key, the
 * breaker (ask-health.ts) may skip it for a while after a failure, so a question doesn't wait out the time limit while
 * the API is down. The keys in order: the one saved under Settings › Model key (the owner's choice), then the server's,
 * Groq's before Anthropic's (secrets.ts, each a different key). One rule decides when a key gives way to the next, here
 * and at the gate (ask-health.ts keyGivesWay, 2026-11-14): a key the provider refuses (401 / 403) or whose account has
 * no credit left is recorded as such (Settings › System says so) and the next key is tried on the same question; a key
 * skipped for either reason goes straight to the next. Any other failure ends the call for every key: a rate limit or
 * a down API is no reason to spend the next provider's quota.
 * 2026-11-14: before any of that, a key whose provider can't take this request in one call (askInputCap: Groq's 8K
 * tokens a minute) is skipped, named request_too_large: nothing reserved, no breaker opened, the next key tried. When
 * that next key fails too (the server's Anthropic key with no credit, say), the call still throws request_too_large,
 * as it does when that key's breaker is open: the first key would take a narrower question, so the advisor hears
 * "too broad" every time, never "unavailable" one question and "too broad" the next (re-review, the same day). The
 * later key's own failure is still counted and still opens its breaker.
 * Re-review 2 (the same day): a key skipped for size whose breaker is open as bad_key (or no_credit since the shared
 * key: keyGivesWay) is named so instead: such a key wouldn't take a narrower question either, so "too broad" would
 * only lead to "unavailable" (any other breaker on it lasts minutes, and a narrower question fits it after). And a real 413 (the chars/4 estimate fit the
 * window, the provider's tokenizer didn't) is that same skip, found by asking: the next key is tried, where it once
 * ended the walk, so a smaller question was refused while a larger one, skipped by the estimate, was answered.
 * Re-review 3: a later key not known refused that is skipped for size too wins over that bad_key, as a real 413 does: it
 * would take a narrower question, so the question is too broad (askApiAvailability reads it as usable).
 * askApiAvailability's walk follows these rules too, given the request's size.
 */
async function apiModelCall({ system: rawSystem, prompt: rawPrompt, workspaceId, signal, key, schema: rawSchema, people }: AskCall & { system: string; prompt: string; key?: string | null; schema?: Record<string, unknown> | null }): Promise<{ text: string }> {
  if (!workspaceId) throw new Error("An Ask model call needs its workspace.");
  if (!people) throw new Error("An Ask model call needs its roster.");
  // 2026-11-20: nothing that names a student goes past this point (ask-privacy.ts). The map stays inside `priv`, which
  // is dropped when this call returns; nothing about it goes into an error, a log or the reply
  const priv = openPrivacyCall(people);
  const scrubbedSystem = priv.scrubText(rawSystem);
  const system = `${PRIVACY_SYSTEM_NOTE}\n${scrubbedSystem}`;
  const prompt = priv.scrubText(rawPrompt);
  const schema = rawSchema ? priv.scrubSchema(rawSchema) : rawSchema;
  priv.assertClean(system);
  priv.assertClean(prompt);
  if (schema) priv.assertClean(JSON.stringify(schema));
  const candidates: ModelKeyCandidate[] = key ? [{ key, source: "server", fp: fingerprint(key), provider: providerOfKey(key) ?? "anthropic", envKey: null }] : await modelKeyCandidates();
  if (!candidates.length) {
    noteApiFailure(null, { reason: "no_key", status: null, retryAfterMs: null });
    throw new AskApiError("no_key");
  }
  const deadlineAt = serverNow() + timeoutMs();
  // the size rule reads the scrubbed request without the privacy note, as the callers' early checks do (they never see
  // the note): its 30-odd tokens sit inside Groq's 300-token framing margin (ask-providers.ts). The reservation counts it
  const size = estimateTokens(scrubbedSystem) + estimateTokens(prompt);
  let skipped: AskApiError | null = null;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (size > askInputCap(c.provider, schema)) {
      const open = await askBreakerFor(c.fp);
      if (open && keyGivesWay(open.reason)) skipped ??= new AskApiError(open.reason, { status: open.status, skipped: true, provider: c.provider });
      else if (skipped?.reason !== "request_too_large") skipped = new AskApiError("request_too_large", { skipped: true, provider: c.provider });
      continue;
    }
    const open = await askBreakerFor(c.fp);
    if (open) {
      skipped ??= new AskApiError(open.reason, { status: open.status, skipped: true, provider: c.provider });
      // only a refused key or one with no credit gives way to the next one: a limit or a down API holds for every key
      if (keyGivesWay(open.reason)) continue;
      break;
    }
    try {
      const out = await oneModelCall({ system, prompt, workspaceId, signal, key: c.key, provider: c.provider, schema, ms: Math.max(1_000, deadlineAt - serverNow()) });
      noteApiAnswer(c);
      // mapped back after the answer is noted: a privacy refusal opens no breaker and keeps its settled charge
      return { text: priv.restore(out.text) };
    } catch (err) {
      if (isAskBudgetError(err)) {
        noteApiFailure(null, { reason: "budget", status: null, retryAfterMs: null });
        throw err;
      }
      const named = askApiErrorOf(err);
      if (!named) throw err; // a Stop
      // a real 413: the skip above, found by asking (it opens no breaker, and its reservation went back). The next key
      // is tried; counted once, where the walk ends. It wins over an earlier refused key's skip, since this key would
      // take a narrower question
      if (named.reason === "request_too_large") {
        if (skipped?.reason !== "request_too_large") skipped = named;
        continue;
      }
      // a lost reservation (provider null: contention, the database's write limit) is no one's, never the key's provider
      noteApiFailure(named.provider ? c : null, named);
      if (keyGivesWay(named.reason) && i + 1 < candidates.length) continue;
      if (skipped?.reason === "request_too_large") {
        noteApiFailure(null, { reason: skipped.reason, status: skipped.status, retryAfterMs: null, skipped: true, provider: skipped.provider });
        throw skipped;
      }
      throw named;
    }
  }
  const why = skipped ?? new AskApiError("other");
  noteApiFailure(null, { reason: why.reason, status: why.status, retryAfterMs: null, skipped: true, provider: why.provider });
  throw why;
}

/** 2026-11-14 (EGM synthesis, the blocker): Groq's SDK sends the reply schema as strict by default, and strict mode
 *  refuses requestAskSchema (a root anyOf, optional properties, pattern, const, minItems) with a 400, named other,
 *  which would send every staff question to the backup. Best-effort json_schema keeps the per-request enums and the
 *  text is read tolerantly as before; if Groq refuses even that (scripts/groq-smoke.mjs says), the next step is
 *  structuredOutputs: false (json_object), never a second schema to keep in step. Low reasoning effort: gpt-oss counts
 *  its reasoning inside max_tokens (ASK_MAX_OUTPUT_TOKENS). Exported for scripts/groq-smoke.mjs. */
export const GROQ_OPTIONS = { groq: { reasoningEffort: "low", strictJsonSchema: false } };

/** The SDK model for this provider's key, loaded only when that provider is asked. */
async function sdkModel(provider: AskProvider): Promise<(apiKey: string, fetch: typeof globalThis.fetch) => LanguageModel> {
  if (provider === "groq") {
    const { createGroq } = await import("@ai-sdk/groq");
    return (apiKey, fetch) => createGroq({ apiKey, fetch, baseURL: groqBaseUrl() })(ASK_PROVIDERS.groq.model);
  }
  const { createAnthropic } = await import("@ai-sdk/anthropic");
  return (apiKey, fetch) => createAnthropic({ apiKey, fetch })(ASK_PROVIDERS.anthropic.model); // workspace-scoped key: no workspace header
}

/** Failures on the only attempt that the provider never bills: the reservation goes back whole (2026-11-14, EGM item
 *  6; a refused key since 2026-11-09). Groq's 429s are routine at 8K tokens a minute, and an expired key in front of a
 *  server key with no credit would otherwise hold a reservation per question until the day read "used up". */
const UNBILLED: readonly string[] = ["bad_key", "no_credit", "request_too_large", "rate_limited"];

/** One key, one call: reserved, asked, settled. Throws AskBudgetError, the SDK's error for a Stop, or an AskApiError. */
async function oneModelCall({ system, prompt, workspaceId, signal, key, provider, schema, ms }: { system: string; prompt: string; workspaceId: string; signal?: AbortSignal | null; key: string; provider: AskProvider; schema?: Record<string, unknown> | null; ms: number }): Promise<{ text: string }> {
  const day = pacificDay(serverNow());
  const ref = adminDb().collection(ASK_BUDGET).doc(askBudgetDocId(workspaceId, day));
  const [{ generateText }, modelFor] = await Promise.all([import("ai"), sdkModel(provider)]);
  // the tokens a call that did not answer is counted at: the whole prompt and the output cap
  const whole = { input: estimateTokens(system) + estimateTokens(prompt), output: ASK_MAX_OUTPUT_TOKENS };
  const reserve = askReserveMicroUsd(system, prompt, ASK_PRICE_USD_PER_MTOK);
  const id = randomUUID();
  // the one check and the reservation in one transaction: two questions racing read the same doc, one commits, the
  // other re-reads what it committed and is refused if the day can no longer hold its reservation
  await adminDb().runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (!askBudgetFits(data, reserve.total)) throw new AskBudgetError();
    // a count left behind by instances killed mid-call (no settle) is stale after 3 minutes and counts as 0; a doc
    // without inFlightAt (written before this field) keeps its count, the conservative side
    const at = typeof data?.inFlightAt === "string" ? Date.parse(data.inFlightAt) : NaN;
    const stale = Number.isFinite(at) && serverNow() - at > ASK_IN_FLIGHT_STALE_MS;
    const inFlight = !stale && typeof data?.inFlight === "number" && Number.isFinite(data.inFlight) ? data.inFlight : 0;
    if (inFlight >= ASK_IN_FLIGHT_MAX) throw new AskBudgetError(ASK_BUSY);
    tx.set(
      ref,
      {
        workspaceId,
        day,
        microUsd: FieldValue.increment(reserve.total),
        reservations: { [id]: reserve.total },
        calls: FieldValue.increment(1),
        inFlight: stale ? 1 : FieldValue.increment(1),
        inFlightAt: serverIso(),
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
  }, { maxAttempts: 2 }).catch((err: unknown) => {
    // maxAttempts 2: the SDK's own five attempts with backoff could take ~10 s of the route's 30 before the 20 s model
    // call even starts (the instance then dies between the two writes, above); at the daily write limit (quota) the
    // call fails fast here and Ask answers typed commands only, since the model is never asked without a reservation
    if (isAskBudgetError(err)) {
      stats().budgetRefusals += 1;
      throw err;
    }
    stats().failures += 1; // a reservation lost to contention or the database: the Monitor sees it as a failure
    throw new AskApiError("other", { cause: err });
  });
  // our own deadline beside the SDK's timeout, so a timeout is told apart from a Stop
  const deadline = AbortSignal.timeout(ms);
  stats().calls += 1;
  // each request the SDK sends (the first and its retry): an attempt that failed before the answer may have been billed
  let attempts = 0;
  // 2026-11-09: a 429 is the breaker's to wait out (ask-health.ts: its retry-after, up to 2 minutes), not this call's:
  // the SDK would sleep through the provider's retry-after (up to a minute) inside our 20 seconds and end as a timeout,
  // with the person waiting. The call ends at the 429, named rate_limited, and the backup takes the question.
  const limited = new AbortController();
  let rate = null as { status: number; retryAfterMs: number | null } | null;
  const counted: typeof fetch = async (input, init) => {
    attempts += 1;
    const res = await fetch(input, init);
    if (res.status === 429) {
      rate = { status: 429, retryAfterMs: retryAfterMsOf(Object.fromEntries(res.headers.entries())) };
      limited.abort();
    }
    return res;
  };
  let result: Awaited<ReturnType<typeof generateText>>;
  try {
    result = await generateText({
      model: modelFor(key, counted),
      maxOutputTokens: ASK_MAX_OUTPUT_TOKENS,
      system,
      prompt,
      ...(schema ? { output: replyOutput(schema) } : {}),
      ...(provider === "groq" ? { providerOptions: GROQ_OPTIONS } : {}),
      maxRetries: ASK_MAX_RETRIES,
      timeout: ms,
      abortSignal: AbortSignal.any(signal ? [signal, deadline, limited.signal] : [deadline, limited.signal]),
    });
  } catch (err) {
    const timedOut = !rate && deadline.aborted;
    const stopped = !rate && !timedOut && !!signal?.aborted;
    if (timedOut) stats().timeouts += 1;
    else if (!stopped) stats().failures += 1;
    const named = stopped ? null : rate ? { reason: "rate_limited" as const, ...rate } : classifyAskError(err, { timedOut });
    // no answer: maybe billed, so the whole reservation is kept (round 2 policy: failures keep it); its tokens are
    // counted as the whole prompt and the output cap when cut off or stopped, as none when the API refused it. A
    // refusal the provider never bills (UNBILLED) on the only attempt hands its reservation back and counts no tokens
    const refused = attempts <= 1 && !!named && UNBILLED.includes(named.reason);
    // 2026-11-14 (re-review): Groq's 400 for a structured reply that ran out of max_tokens (ask-health.ts
    // classifyAskError) is the cut-off answer of the 200 path below: generated, so billed. Charged as each attempt made
    // at its worst case (a 400 is never retried, so one), not both, with the prompt and the output cap as its tokens,
    // and logged the same way to tune ASK_MAX_OUTPUT_TOKENS
    const cut = named?.reason === "cut_off";
    if (cut) console.warn(`[ask] ${provider}'s answer was cut off: the output cap of ${ASK_MAX_OUTPUT_TOKENS} tokens ran out before the reply was valid JSON (HTTP ${named.status ?? "?"})`);
    await settleAskReservation(ref, id, refused ? 0 : cut ? Math.max(1, attempts) * reserve.attempt : reserve.total, !refused && (cut || timedOut || stopped || isAbortLike(err)) ? whole : { input: 0, output: 0 });
    if (!named) throw err;
    throw new AskApiError(named.reason, { status: named.status, retryAfterMs: named.retryAfterMs, cause: err, provider });
  }
  const { inputTokens, outputTokens } = result.usage;
  const used = { input: inputTokens ?? whole.input, output: outputTokens ?? whole.output };
  // the answer's usage, and a whole attempt for each one before it that failed (settle caps it at the reservation)
  await settleAskReservation(ref, id, askCostMicroUsd(used, ASK_PRICE_USD_PER_MTOK) + Math.max(0, attempts - 1) * reserve.attempt, used);
  // 2026-11-14: an answer cut off at the output cap (gpt-oss spends part of it reasoning) or empty is no answer. It was
  // billed, so it is charged as above, then named cut_off so the backup takes the question and the owner's counts show
  // it; the output tokens are logged to tune ASK_MAX_OUTPUT_TOKENS. Before, it was taken as the model's answer.
  if (result.finishReason === "length" || !result.text.trim()) {
    stats().failures += 1;
    console.warn(`[ask] ${provider}'s answer was cut off: ${outputTokens ?? "?"} output tokens of ${ASK_MAX_OUTPUT_TOKENS} (finish: ${result.finishReason})`);
    throw new AskApiError("cut_off", { provider });
  }
  return { text: result.text };
}
