// Server only (2026-11-09). Which engine answers Ask, and why, for Ask itself (the circuit breaker) and for the owner
// (Settings › System). Found on production: Ask answered from the backup on the person's computer for days, with
// ANTHROPIC_API_KEY set and no Anthropic call charged since 2026-10-31, and nothing anywhere said why.
//   - Every Ask failure is named here at the call (classifyAskError): no_key, bad_key (401 / 403), rate_limited (429),
//     timeout (our 20-second limit), api_down (a 5xx, 529, or no connection), budget (the workspace's day is used up;
//     the backup still takes over, as it did before) or other (any other answer, a 400 among them). 2026-11-14, with Ask
//     on Groq: no_credit (a 400 saying the credit balance is too low: the Anthropic account ran out), request_too_large
//     (a 413, or a request ask-model.ts skipped before the call because the key's provider can't take it in one
//     request) and cut_off (the answer stopped at the output cap or came back empty, or Groq's 400 saying so).
//   - "Anthropic" in this file's names (the engine id, lastAnthropicAt) means the API model, whichever provider the key
//     is for (ask-providers.ts). 2026-11-14 (re-review): the walk can cross providers (a saved key, then GROQ_API_KEY,
//     then ANTHROPIC_API_KEY: a refused key, one with no credit, or a question too big for Groq moves on), so an
//     answer, the last answer and a takeover carry the provider they came from. Re-review 2 (the same day): a breaker
//     keeps its key's provider too, and the day's counts record whose keys they came from, since the keys in use when
//     the page is viewed can't tell that (a key replaced mid-day left its counts and its breaker named after the new
//     key's provider).
//   - 2026-11-14 (one shared server key, GROQ_API_KEY; its EGM synthesis): a key refused or with no credit gives way to
//     the next key, whatever its source (keyGivesWay, in the call and at the gate alike); every other failure holds for
//     every key, so a Groq 429 never moves a question to Anthropic. A server key refused is remembered by its variable
//     (serverKeyRefused) for the owner's line, as the saved key's is (storedKey).
//   - The API model is always tried first, except while a key's breaker is open, so people don't wait out a 20-second
//     limit per question while the API is down: after bad_key or no_credit that key is skipped for 10 minutes (a new
//     key has a new fingerprint, so it is tried at once); after rate_limited for the retry-after Anthropic sent, at
//     most 2 minutes (1 minute without one); after api_down or timeout for 1 minute. The first answer from that key
//     closes it. no_key, budget, request_too_large, cut_off and other open nothing (no call to skip, a per-workspace
//     day, a request too big for the key's provider or refused on its merits, an answer the next question may finish).
//   - Persisted in system/ask_health, so the breaker and the owner's lines survive a restart and reach the other
//     instances: read at most every 30 seconds per instance (1 read), written after the answer (one transaction:
//     1 read + 1 write) with what changed and today's counts. Newer wins, field by field. A change of state (a breaker
//     opening or closing, the saved key refused or answering again, a takeover starting, ending or changing its
//     reason) is written after that same answer; counts alone wait, at most one write a minute per instance, and go
//     with the next write (an instance recycled before then loses only counts, never a breaker).
//   - Keys appear only as their fingerprint (secrets.ts fingerprint: the last 4 hex of a SHA-256), never a character.
// Never throws to a caller: a read or write that fails is logged and Ask goes on with what this instance knows.
import { afterAnswer } from "./after-answer";
import { pacificDay } from "./audit-chain";
import { serverNow } from "./clock";
import { adminDb, logError } from "./firebaseAdmin";
import { ASK_PROVIDERS, isAskProvider, type AskProvider } from "./ask-providers";
import { isServerKeyEnv, modelKeyCandidates, modelKeySource, serverKeyShapes, type ModelKeyCandidate, type ServerKeyEnv } from "./secrets";
import type { AskEngine, AskFailureReason, AskHealthView } from "./types";

export const ASK_HEALTH_DOC = "system/ask_health";
/** At most one write of system/ask_health per instance per this long. */
export const ASK_HEALTH_WRITE_GAP_MS = 60_000;
/** How long an instance trusts what it last read of system/ask_health. */
export const ASK_HEALTH_READ_MS = 30_000;
export const ASK_BREAKER_BAD_KEY_MS = 10 * 60_000;
export const ASK_BREAKER_RATE_DEFAULT_MS = 60_000;
export const ASK_BREAKER_RATE_MAX_MS = 2 * 60_000;
export const ASK_BREAKER_DOWN_MS = 60_000;
export const ASK_REASONS: readonly AskFailureReason[] = ["no_key", "bad_key", "no_credit", "rate_limited", "timeout", "api_down", "request_too_large", "cut_off", "budget", "other"];
export const ASK_ENGINES: readonly AskEngine[] = ["anthropic", "local_backup", "data_answer", "fallback_message"];
const isReason = (v: unknown): v is AskFailureReason => typeof v === "string" && (ASK_REASONS as readonly string[]).includes(v);
const isEngine = (v: unknown): v is AskEngine => typeof v === "string" && (ASK_ENGINES as readonly string[]).includes(v);
const providerOrNull = (v: unknown): AskProvider | null => (isAskProvider(v) ? v : null);

// ---------- naming a failure ----------
/** An Ask model call that failed, named (code "ask_api", read by its code like the other Ask errors). `skipped`: the
 *  breaker was open (or the request too large for the key's provider), so the API wasn't asked at all. failure-log.ts
 *  askFailureReason reads `reason` and `status`. `provider`: whose key failed (null when no key was asked: no key, a
 *  lost reservation); it words the message and, since the re-review of 2026-11-14, the owner's lines (the route and
 *  the advisor's Ask pass it to noteTakeover). */
export class AskApiError extends Error {
  readonly code = "ask_api";
  readonly reason: AskFailureReason;
  readonly status: number | null;
  readonly retryAfterMs: number | null;
  readonly skipped: boolean;
  readonly provider: AskProvider | null;
  constructor(reason: AskFailureReason, opts: { status?: number | null; retryAfterMs?: number | null; skipped?: boolean; cause?: unknown; provider?: AskProvider | null } = {}) {
    super(REASON_MESSAGE[reason](opts.provider ? ASK_PROVIDERS[opts.provider].name : "The model service"), { cause: opts.cause });
    this.name = "AskApiError";
    this.reason = reason; // no parameter properties: node's strip-only TypeScript runs this file in the tests
    this.status = opts.status ?? null;
    this.retryAfterMs = opts.retryAfterMs ?? null;
    this.skipped = opts.skipped === true;
    this.provider = opts.provider ?? null;
  }
}
const REASON_MESSAGE: Record<AskFailureReason, (who: string) => string> = {
  no_key: () => "Ask is not configured.",
  bad_key: (who) => `${who} refused the model key.`,
  no_credit: (who) => `${who} says the account has no credit left.`,
  rate_limited: (who) => `${who}'s rate limit was reached.`,
  timeout: (who) => `${who} didn't answer in time.`,
  api_down: (who) => `${who}'s API couldn't be reached.`,
  request_too_large: (who) => `The request is larger than ${who} takes in one call.`,
  cut_off: (who) => `${who}'s answer was cut off at the output limit.`,
  budget: () => "Ask's daily budget is used up.",
  other: (who) => `${who} answered with an error.`,
};
export const askApiErrorOf = (err: unknown): AskApiError | null => ((err as { code?: unknown } | null)?.code === "ask_api" ? (err as AskApiError) : null);

type Headers = Record<string, string | undefined>;
interface SdkError {
  statusCode?: unknown;
  responseHeaders?: Headers;
  lastError?: SdkError;
  message?: unknown;
  name?: unknown;
  cause?: unknown;
  code?: unknown;
  /** The provider's raw answer (an APICallError keeps it); only matched against fixed text here, never logged. */
  responseBody?: unknown;
}
/** Groq's failed_generation when a structured reply ran out of max_tokens (its 400 json_validate_failed): fixed text,
 *  never the model's own words, which the other json_validate_failed answers carry there. */
const GROQ_CUT_OFF = /max completion tokens reached before generating a valid document/i;
/** retry-after-ms, else retry-after in seconds (an HTTP date is read too), in ms; null without one. */
export function retryAfterMsOf(headers: Headers | undefined, now = serverNow()): number | null {
  if (!headers) return null;
  const msRaw = headers["retry-after-ms"]?.trim();
  const ms = msRaw ? Number(msRaw) : NaN;
  if (Number.isFinite(ms) && ms >= 0) return ms;
  const raw = headers["retry-after"]?.trim();
  if (!raw) return null;
  const s = Number(raw);
  if (Number.isFinite(s) && s >= 0) return s * 1000;
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/** The AI SDK's error (an APICallError, or a RetryError around the last one) named. `timedOut`: our own deadline ran
 *  out (ask-model.ts tells a timeout from a Stop by it). Pure, tested in node. */
export function classifyAskError(err: unknown, opts: { timedOut?: boolean } = {}): { reason: AskFailureReason; status: number | null; retryAfterMs: number | null } {
  const named = askApiErrorOf(err);
  if (named) return { reason: named.reason, status: named.status, retryAfterMs: named.retryAfterMs };
  const e = (err ?? {}) as SdkError;
  if (e.code === "ask_budget") return { reason: "budget", status: null, retryAfterMs: null };
  const last = e.lastError ?? e;
  const status = typeof last.statusCode === "number" && Number.isInteger(last.statusCode) ? last.statusCode : null;
  const message = `${typeof last.message === "string" ? last.message : ""} ${String((last.cause as { code?: unknown } | undefined)?.code ?? "")}`;
  if (opts.timedOut) return { reason: "timeout", status, retryAfterMs: null };
  if (status === 401 || status === 403) return { reason: "bad_key", status, retryAfterMs: null };
  if (status === 429) return { reason: "rate_limited", status, retryAfterMs: retryAfterMsOf(last.responseHeaders) };
  // 2026-11-14: Groq refuses a request over its tokens-a-minute window outright ("Request too large"); Anthropic says
  // its account has run out in a 400 (found that day: the reason Ask moved to Groq)
  if (status === 413) return { reason: "request_too_large", status, retryAfterMs: null };
  if (status === 400 && /credit balance is too low/i.test(message)) return { reason: "no_credit", status, retryAfterMs: null };
  // 2026-11-14 (re-review): Groq checks a structured reply itself, so one stopped at max_tokens (gpt-oss reasoning past
  // the output cap) comes back as a 400 json_validate_failed whose failed_generation says so, never as a 200 "length".
  // Matched on that fixed text alone: the same 400 for a reply outside the schema stays other
  if (status === 400 && GROQ_CUT_OFF.test(typeof last.responseBody === "string" ? last.responseBody : "")) return { reason: "cut_off", status, retryAfterMs: null };
  if (status !== null && status >= 500) return { reason: "api_down", status, retryAfterMs: null };
  if (status === null && /cannot connect to api|fetch failed|failed to fetch|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|network/i.test(message)) return { reason: "api_down", status, retryAfterMs: null };
  if (status === null && (last.name === "TimeoutError" || /timed? ?out/i.test(message))) return { reason: "timeout", status, retryAfterMs: null };
  return { reason: "other", status, retryAfterMs: null };
}

/** A failure that is one key's or one account's (refused, or no credit left): that key gives way to the next one, in the
 *  call (ask-model.ts apiModelCall) and at the gate (askApiAvailability) by this one rule (2026-11-14, EGM synthesis
 *  blocker 1). Every other failure (a rate limit, an outage, a timeout) holds for every key after it: a Groq 429 never
 *  moves a question to Anthropic. */
export const keyGivesWay = (reason: AskFailureReason): boolean => reason === "bad_key" || reason === "no_credit";

/** How long a key is skipped after this failure; 0 opens nothing. */
export function breakerMs(reason: AskFailureReason, retryAfterMs: number | null): number {
  // no credit left is fixed by a person, as a refused key is: skipped as long (2026-11-14)
  if (reason === "bad_key" || reason === "no_credit") return ASK_BREAKER_BAD_KEY_MS;
  if (reason === "rate_limited") return Math.min(ASK_BREAKER_RATE_MAX_MS, retryAfterMs ?? ASK_BREAKER_RATE_DEFAULT_MS);
  if (reason === "api_down" || reason === "timeout") return ASK_BREAKER_DOWN_MS;
  return 0;
}

// ---------- what an instance knows ----------
/** One key's breaker: open while `until` is ahead; `at` is when it last changed (closed: until 0). `provider`: whose key
 *  it is (2026-11-14, re-review 2), so a key replaced since keeps its own name (null: an older instance wrote it). */
interface Breaker {
  fp: string;
  reason: AskFailureReason;
  status: number | null;
  until: number;
  at: number;
  provider: AskProvider | null;
}
interface Stamp<T> {
  at: number;
  value: T;
}
/** Whose keys a day's counts came from, by kind (2026-11-14, re-review 2): the API model's answers (engines) and the
 *  failures that were a provider's (reasons; no key, a used-up budget and the like are no one's). Null: counts an older
 *  build wrote, which didn't say, so the owner's lines name no provider for that day. */
type CountProviders = { engines: AskProvider[]; reasons: AskProvider[] };
interface Counts {
  day: string;
  engines: Partial<Record<AskEngine, number>>;
  reasons: Partial<Record<AskFailureReason, number>>;
  providers: CountProviders | null;
}
const noCounts = (day: string): Counts => ({ day, engines: {}, reasons: {}, providers: { engines: [], reasons: [] } });
/** Two sets of providers as one; unknown on either side stays unknown. */
const withProviders = (a: CountProviders | null, b: CountProviders | null): CountProviders | null =>
  a && b ? { engines: [...new Set([...a.engines, ...b.engines])], reasons: [...new Set([...a.reasons, ...b.reasons])] } : null;
interface Health {
  db: unknown;
  breakers: Map<string, Breaker>;
  /** The stored key's last answer from Anthropic: refused (401 / 403) or not. */
  storedKey: Stamp<{ fp: string; refused: boolean; status: number | null }> | null;
  /** 2026-11-14 (EGM item 5): each server key's variable, with its last refusal (401 / 403) by fingerprint; `refused`
   *  false once that key answered again (a stamp, so the clear reaches the other instances as the refusal did). */
  serverKeyRefused: Partial<Record<ServerKeyEnv, Stamp<{ fp: string; refused: boolean; status: number | null }>>>;
  /** `provider`: whose key answered (engine anthropic), or whose failure the reason is (null: none, or not known). */
  last: Stamp<{ engine: AskEngine; reason: AskFailureReason | null; status: number | null; provider: AskProvider | null }> | null;
  lastAnthropicAt: number | null;
  /** Whose key gave that last API answer (null: from before 2026-11-14's re-review). */
  lastApiProvider: AskProvider | null;
  /** Since when, and why, something other than Anthropic answers (value null: Anthropic answers again). */
  takeover: Stamp<{ since: number; reason: AskFailureReason | null; status: number | null; provider: AskProvider | null } | null> | null;
  /** Counted here since the last write, by Pacific day (whose keys, always known). */
  pending: Counts;
  /** Today's counts as last read from the doc (the other instances' too). */
  stored: Counts | null;
  dirty: boolean;
  /** A change of state waits to be written (it never waits out the minute between writes). */
  urgent: boolean;
  readAt: number;
  /** The doc read under way: a question that comes meanwhile waits for it (PR #137 review, Bugbot). */
  reading: Promise<void> | null;
  writtenAt: number;
  writing: boolean;
}
const fresh = (db: unknown): Health => ({
  db,
  breakers: new Map(),
  storedKey: null,
  serverKeyRefused: {},
  last: null,
  lastAnthropicAt: null,
  lastApiProvider: null,
  takeover: null,
  pending: noCounts(""),
  stored: null,
  dirty: false,
  urgent: false,
  readAt: 0,
  reading: null,
  writtenAt: 0,
  writing: false,
});
// on globalThis (a dev reload evaluates this module again) and per database handle, so a test's fresh in-memory store
// never sees an earlier one's breaker (as secrets.ts keys its memo)
const KEY = Symbol.for("scheduler.askHealth");
function state(): Health {
  const g = globalThis as Record<symbol, Health | undefined>;
  let db: unknown = null;
  try {
    db = adminDb();
  } catch {
    db = null;
  }
  const s = g[KEY];
  if (s && s.db === db) return s;
  return (g[KEY] = fresh(db));
}
/** Forget everything this instance knows (tests; forgetAskStats calls it too). */
export const forgetAskHealth = (): void => {
  (globalThis as Record<symbol, Health | undefined>)[KEY] = undefined;
};

const docRef = () => adminDb().doc(ASK_HEALTH_DOC);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const statusOf = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);
const newer = <T>(a: Stamp<T> | null, b: Stamp<T> | null): Stamp<T> | null => (!a ? b : !b ? a : b.at > a.at ? b : a);

/** The doc as this file writes it, read back into an instance's shape (anything malformed is left out). */
function fromDoc(d: Record<string, unknown> | undefined): Pick<Health, "breakers" | "storedKey" | "serverKeyRefused" | "last" | "lastAnthropicAt" | "lastApiProvider" | "takeover" | "stored"> {
  const breakers = new Map<string, Breaker>();
  for (const b of Array.isArray(d?.breakers) ? (d.breakers as Record<string, unknown>[]) : []) {
    if (typeof b?.fp === "string" && isReason(b.reason)) breakers.set(b.fp, { fp: b.fp, reason: b.reason, status: statusOf(b.status), until: num(b.until), at: num(b.at), provider: providerOrNull(b.provider) });
  }
  // a doc an older build wrote has no serverKeyRefused: nothing refused
  const serverKeyRefused: Health["serverKeyRefused"] = {};
  const skr = d?.serverKeyRefused;
  for (const [name, v] of Object.entries(skr && typeof skr === "object" ? (skr as Record<string, Record<string, unknown> | null>) : {})) {
    if (isServerKeyEnv(name) && typeof v?.fp === "string") serverKeyRefused[name] = { at: num(v.at), value: { fp: v.fp, refused: v.refused === true, status: statusOf(v.status) } };
  }
  const sk = d?.storedKey as Record<string, unknown> | undefined;
  const last = d?.last as Record<string, unknown> | undefined;
  const tk = d?.takeover as Record<string, unknown> | undefined;
  const today = d?.today as Record<string, unknown> | undefined;
  const counts = <K extends string>(v: unknown, ok: (k: string) => k is K) =>
    Object.fromEntries(Object.entries((v && typeof v === "object" ? v : {}) as Record<string, unknown>).filter(([k]) => ok(k)).map(([k, n]) => [k, num(n)])) as Partial<Record<K, number>>;
  const providers = (v: unknown): AskProvider[] | null => (Array.isArray(v) ? [...new Set(v.filter(isAskProvider))] : null);
  const tp = today?.providers as Record<string, unknown> | undefined;
  const [pe, pr] = [providers(tp?.engines), providers(tp?.reasons)];
  return {
    breakers,
    storedKey: sk && typeof sk.fp === "string" ? { at: num(sk.at), value: { fp: sk.fp, refused: sk.refused === true, status: statusOf(sk.status) } } : null,
    serverKeyRefused,
    last: last && isEngine(last.engine) ? { at: num(last.at), value: { engine: last.engine, reason: isReason(last.reason) ? last.reason : null, status: statusOf(last.status), provider: providerOrNull(last.provider) } } : null,
    lastAnthropicAt: typeof d?.lastAnthropicAt === "number" ? d.lastAnthropicAt : null,
    lastApiProvider: providerOrNull(d?.lastApiProvider),
    takeover: tk ? { at: num(tk.at), value: typeof tk.since === "number" ? { since: tk.since, reason: isReason(tk.reason) ? tk.reason : null, status: statusOf(tk.status), provider: providerOrNull(tk.provider) } : null } : null,
    stored: today && typeof today.day === "string" ? { day: today.day, engines: counts(today.engines, isEngine), reasons: counts(today.reasons, isReason), providers: pe && pr ? { engines: pe, reasons: pr } : null } : null,
  };
}

/** Fold what the doc says into what this instance knows: newer wins, field by field. */
function merge(s: Health, d: ReturnType<typeof fromDoc>): void {
  for (const b of d.breakers.values()) {
    const mine = s.breakers.get(b.fp);
    if (!mine || b.at > mine.at) s.breakers.set(b.fp, b);
  }
  s.storedKey = newer(s.storedKey, d.storedKey);
  for (const [name, r] of Object.entries(d.serverKeyRefused) as [ServerKeyEnv, NonNullable<Health["serverKeyRefused"][ServerKeyEnv]>][]) s.serverKeyRefused[name] = newer(s.serverKeyRefused[name] ?? null, r) ?? undefined;
  s.last = newer(s.last, d.last);
  // the newer last answer brings its provider with it
  if ((d.lastAnthropicAt ?? 0) > (s.lastAnthropicAt ?? 0)) {
    s.lastAnthropicAt = d.lastAnthropicAt;
    s.lastApiProvider = d.lastApiProvider;
  }
  s.takeover = newer(s.takeover, d.takeover);
  s.stored = d.stored;
}

/** What this instance knows, read from the doc when the last read is older than ASK_HEALTH_READ_MS (1 read). */
async function known(force = false): Promise<Health> {
  const s = state();
  const now = serverNow();
  // a read under way is waited for, never taken as fresh: stamping readAt before the doc came back let a second question
  // on a cold instance read empty breakers as current and call Anthropic while it is down (PR #137 review, Bugbot)
  if (s.reading) {
    await s.reading;
    if (!force) return s;
  }
  if (!force && now - s.readAt < ASK_HEALTH_READ_MS) return s;
  const read = (async () => {
    try {
      merge(s, fromDoc((await docRef().get()).data()));
    } catch (err) {
      logError(err);
    }
    s.readAt = now;
  })();
  s.reading = read;
  try {
    await read;
  } finally {
    if (s.reading === read) s.reading = null;
  }
  return s;
}

/** Today's counts and what changed, written after the answer (1 read + 1 write). `urgent`: a change of state, written
 *  whatever the gap (review of PR 2: a breaker opened inside the minute stayed in this instance's memory until a
 *  question came after the gap, so an instance recycled meanwhile never told the others); counts alone wait out
 *  ASK_HEALTH_WRITE_GAP_MS. A change made while a write runs is written by that same task once it is done. */
function scheduleWrite(s: Health, urgent = false): void {
  s.dirty = true;
  if (urgent) s.urgent = true;
  if (s.writing || (!s.urgent && serverNow() - s.writtenAt < ASK_HEALTH_WRITE_GAP_MS)) return;
  s.writing = true;
  afterAnswer(async () => {
    try {
      do {
        s.urgent = false;
        await writeNow(s);
      } while (s.urgent);
    } catch (err) {
      logError(err);
    } finally {
      s.writing = false;
    }
  });
}
async function writeNow(s: Health): Promise<void> {
  const db = adminDb();
  const now = serverNow();
  const day = pacificDay(now);
  // what is counted from here on waits for the next write; on a failed write these go back
  const pending = s.pending;
  s.pending = noCounts(pending.day);
  try {
    await writeTx(s, db, now, day, pending);
  } catch (err) {
    for (const kind of ["engines", "reasons"] as const) {
      const bag = s.pending[kind] as Record<string, number>;
      if (s.pending.day === pending.day) for (const [k, n] of Object.entries(pending[kind] as Record<string, number>)) bag[k] = (bag[k] ?? 0) + n;
    }
    if (s.pending.day === pending.day) s.pending.providers = withProviders(s.pending.providers, pending.providers);
    throw err;
  }
  s.writtenAt = now;
  s.dirty = false;
}
async function writeTx(s: Health, db: ReturnType<typeof adminDb>, now: number, day: string, pending: Counts): Promise<void> {
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(docRef());
    const d = fromDoc(snap.data());
    merge(s, d);
    const base = d.stored?.day === day ? d.stored : noCounts(day);
    const add = <K extends string>(a: Partial<Record<K, number>>, b: Partial<Record<K, number>>) => {
      const out: Partial<Record<K, number>> = { ...a };
      for (const [k, n] of Object.entries(b) as [K, number][]) out[k] = (out[k] ?? 0) + n;
      return out;
    };
    const today: Counts = pending.day === day ? { day, engines: add(base.engines, pending.engines), reasons: add(base.reasons, pending.reasons), providers: withProviders(base.providers, pending.providers) } : base;
    // the breakers still open, and the newest closed ones (so a close reaches the other instances), at most 6
    const breakers = [...s.breakers.values()].sort((a, b) => b.at - a.at).slice(0, 6);
    tx.set(docRef(), {
      breakers,
      storedKey: s.storedKey ? { at: s.storedKey.at, ...s.storedKey.value } : null,
      serverKeyRefused: Object.fromEntries(Object.entries(s.serverKeyRefused).map(([name, r]) => [name, r ? { at: r.at, ...r.value } : null])),
      last: s.last ? { at: s.last.at, ...s.last.value } : null,
      lastAnthropicAt: s.lastAnthropicAt,
      lastApiProvider: s.lastApiProvider,
      takeover: s.takeover ? { at: s.takeover.at, ...(s.takeover.value ?? { since: null, reason: null, status: null, provider: null }) } : null,
      today,
      updatedAt: now,
    });
    s.stored = today;
  });
}

/** One more of `key` today; `provider`: whose key it came from (null: no one's, such as no key or a used-up budget). */
const count = (s: Health, kind: "engines" | "reasons", key: string, provider: AskProvider | null = null): void => {
  const day = pacificDay(serverNow());
  if (s.pending.day !== day) s.pending = noCounts(day);
  const bag = s.pending[kind] as Record<string, number>;
  bag[key] = (bag[key] ?? 0) + 1;
  const seen = s.pending.providers?.[kind];
  if (provider && seen && !seen.includes(provider)) seen.push(provider);
};

// ---------- what Ask asks and tells ----------
/** The open breaker for this key, or null (1 read at most every 30 seconds). */
export async function askBreakerFor(fp: string): Promise<{ reason: AskFailureReason; status: number | null; until: number } | null> {
  const b = (await known()).breakers.get(fp);
  return b && b.until > serverNow() ? { reason: b.reason, status: b.status, until: b.until } : null;
}

/** Anthropic answered with this key: its breaker closes, the stored key is known good, Anthropic is the engine.
 *  `provider`: whose key it is, kept with the last answer (2026-11-14 re-review). A server key's refusal recorded under
 *  this fingerprint is cleared too (2026-11-14, EGM item 5), whichever variable it was recorded under. */
export function noteApiAnswer(c: Pick<ModelKeyCandidate, "fp" | "source"> & { provider?: AskProvider | null; envKey?: ServerKeyEnv | null }): void {
  const s = state();
  const now = serverNow();
  const b = s.breakers.get(c.fp);
  // the server variables whose record is this key's, refused or cleared
  const mine = (Object.entries(s.serverKeyRefused) as [ServerKeyEnv, Health["serverKeyRefused"][ServerKeyEnv]][]).filter(([, r]) => r?.value.fp === c.fp);
  // a breaker still open, the saved key known as refused, a server key's refusal under this fingerprint, or a takeover
  // under way (a breaker or a takeover this instance holds none of, a cold one, counts too): each a change the others
  // must hear, read from what this instance held before the stamps below
  const changed = !b || b.until > now || (c.source === "stored" && s.storedKey?.value.refused === true) || mine.some(([, r]) => r?.value.refused) || !s.takeover || !!s.takeover.value;
  // Each stamp is written now, whatever this instance holds: newer wins in merge, so the next write can't copy an
  // older open breaker back in (PR #137 review, Bugbot). 2026-11-19 (review of #137): that goes for a breaker, a saved
  // key, a refusal's clear and an ended takeover this instance already holds closed too. They kept their old time, so
  // another instance's failure from after it, and before this answer, won the merge: a key that had just answered was
  // skipped, and Settings › System showed it refused beside the fresh answer.
  // A server key is stamped clean under its own variable too, even when this instance holds no record for it (the
  // usual case: it was never refused here). With nothing held, another instance's older refusal was copied in by the
  // next write. A record held for another fingerprint is left alone: that is another value of the variable.
  // The saved key's standing is one slot for whichever key is saved. So an answer from the key saved before (an
  // instance keeps it for 30 seconds) can take a newer key's refusal out of the owner's line, until that key is next
  // called. The breaker is kept by fingerprint, so its "skipping" line still says it for 10 minutes
  s.breakers.set(c.fp, { fp: c.fp, reason: b?.reason ?? "other", status: b?.status ?? null, until: 0, at: now, provider: c.provider ?? b?.provider ?? null });
  if (c.source === "stored") s.storedKey = { at: now, value: { fp: c.fp, refused: false, status: null } };
  for (const [name] of mine) s.serverKeyRefused[name] = { at: now, value: { fp: c.fp, refused: false, status: null } };
  if (c.source === "server" && c.envKey && (!s.serverKeyRefused[c.envKey] || s.serverKeyRefused[c.envKey]!.value.fp === c.fp)) s.serverKeyRefused[c.envKey] = { at: now, value: { fp: c.fp, refused: false, status: null } };
  s.lastAnthropicAt = now;
  s.lastApiProvider = c.provider ?? null;
  s.last = { at: now, value: { engine: "anthropic", reason: null, status: null, provider: c.provider ?? null } };
  // likewise the takeover: Anthropic answering ends it, whichever instance started it
  s.takeover = { at: now, value: null };
  count(s, "engines", "anthropic", c.provider ?? null);
  scheduleWrite(s, changed);
}

/** Anthropic couldn't be used for one question: counted by its reason, and the key's breaker opened when the reason
 *  calls for it (a call the breaker skipped opens nothing new). The stored key refused is remembered for the owner, and
 *  (2026-11-14, EGM item 5) a server key refused by its variable, with one runtime-log line naming the variable and the
 *  fingerprint only. Whose failure it was: the key's provider, else `e.provider` (a skip or the gate names it; null: no
 *  one's, no key). */
export function noteApiFailure(c: (Pick<ModelKeyCandidate, "fp" | "source"> & { provider?: AskProvider | null; envKey?: ServerKeyEnv | null }) | null, e: { reason: AskFailureReason; status: number | null; retryAfterMs: number | null; skipped?: boolean; provider?: AskProvider | null }): void {
  const s = state();
  const now = serverNow();
  const provider = c?.provider ?? e.provider ?? null;
  count(s, "reasons", e.reason, provider);
  let changed = false;
  if (c && !e.skipped) {
    const ms = breakerMs(e.reason, e.retryAfterMs);
    if (ms > 0) {
      s.breakers.set(c.fp, { fp: c.fp, reason: e.reason, status: e.status, until: now + ms, at: now, provider });
      changed = true;
    }
    if (c.source === "stored" && e.reason === "bad_key") {
      s.storedKey = { at: now, value: { fp: c.fp, refused: true, status: e.status } };
      changed = true;
    }
    if (c.source === "server" && c.envKey && e.reason === "bad_key") {
      s.serverKeyRefused[c.envKey] = { at: now, value: { fp: c.fp, refused: true, status: e.status } };
      changed = true;
      console.warn(`[ask] ${c.envKey} (${c.fp}) refused: HTTP ${e.status ?? "?"}`);
    }
  }
  scheduleWrite(s, changed);
}

/** Something other than Anthropic answered one question (the backup, the schedule's own answer, or only the message),
 *  and why Anthropic didn't. `provider`: whose key that reason came from (the AskApiError's; null when none was asked
 *  or it isn't known), so the owner's line names the right one when the walk reached the server's key. */
export function noteTakeover(engine: Exclude<AskEngine, "anthropic">, reason: AskFailureReason | null, status: number | null = null, provider: AskProvider | null = null): void {
  const s = state();
  const now = serverNow();
  s.last = { at: now, value: { engine, reason, status, provider } };
  let changed = true;
  if (!s.takeover?.value) s.takeover = { at: now, value: { since: now, reason, status, provider } };
  else if (reason && (s.takeover.value.reason !== reason || s.takeover.value.provider !== provider)) s.takeover = { at: now, value: { ...s.takeover.value, reason, status, provider } };
  else changed = false;
  count(s, "engines", engine);
  scheduleWrite(s, changed);
}

/** Whether Anthropic can be asked right now (workspaces.ts assistantAskEnabled reads `usable`), by ask-model.ts
 *  apiModelCall's own rule (review of PR 2: this said usable when any key's breaker was closed, while the call stops at
 *  the first open one): the keys in order; a key skipped for being refused or out of credit gives way to the next
 *  (keyGivesWay), and any other open breaker (a limit, a down API) holds for every key after it. `reason`: why not
 *  ("off": the owner switched Ask's model off, on purpose); `provider`: whose key that reason is (null without one).
 *  2026-11-14 (re-review 2): `fits` says which keys' providers take the request (ask-model.ts askFits, or askFitsUnbuilt
 *  before the request is built). The call passes over a key that can't take it before reading its breaker, so that
 *  breaker never holds the keys after it. Re-review 3: a key passed over for its size that isn't known refused would
 *  take a narrower question, so the call ends in an answer or request_too_large, which it says itself as the question
 *  being too broad: that reads as usable, whatever the keys before or after it say, so a question never reads
 *  "unavailable" while a breaker is open and "too broad" once it closes. A key passed over that is known refused
 *  (bad_key, or no_credit since 2026-11-14) is named by its breaker, as the call names it, so keys that are all refused
 *  still hold the gate. Before the request is built every key is passed over, so only refused keys hold it, and a
 *  limit or an outage is the call's to say. Without `fits` (Settings › System, the Ask box's `enabled`), the request is
 *  taken to fit every key. */
export async function askApiAvailability(fits?: (provider: AskProvider) => boolean): Promise<{ usable: boolean; reason: AskFailureReason | "off" | null; provider: AskProvider | null; candidates: ModelKeyCandidate[] }> {
  const candidates = await modelKeyCandidates();
  if (!candidates.length) return { usable: false, reason: (await modelKeySource()) === "off" ? "off" : "no_key", provider: null, candidates };
  let first: { reason: AskFailureReason; provider: AskProvider } | null = null;
  for (const c of candidates) {
    const b = await askBreakerFor(c.fp);
    if (fits && !fits(c.provider)) {
      if (!b || !keyGivesWay(b.reason)) return { usable: true, reason: null, provider: null, candidates };
      first ??= { reason: b.reason, provider: c.provider };
      continue;
    }
    if (!b) return { usable: true, reason: null, provider: null, candidates };
    first ??= { reason: b.reason, provider: c.provider };
    if (!keyGivesWay(b.reason)) break;
  }
  return { usable: false, reason: first?.reason ?? null, provider: first?.provider ?? null, candidates };
}

// ---------- the owner's view (Settings › System) ----------
const iso = (ms: number | null | undefined): string | null => (ms ? new Date(ms).toISOString() : null);

/** Settings › System's Ask engine lines (a fresh read of system/ask_health; never a key character). The model and its
 *  provider are the first key's, worked out now (2026-11-14: Groq or Anthropic by the key's shape), Anthropic's
 *  without a key; `model` overrides the name (tests). The first key's provider is not always the one that answered or
 *  failed: a later key can answer after a refused key, one with no credit, or a question too big for Groq (the
 *  re-review of 2026-11-14), so the last answer, the takeover, each skipped key and today's counts say whose they are
 *  from what was recorded with them (re-review 2: never from the keys in use now, which a key replaced mid-day would
 *  name wrongly). `usable`: askApiAvailability's, so a skipped key's line says whether questions still have a key to
 *  go to. */
export async function askHealthView(model?: string): Promise<AskHealthView> {
  const s = await known(true);
  const now = serverNow();
  const day = pacificDay(now);
  const [candidates, keySource] = await Promise.all([modelKeyCandidates(), modelKeySource()]);
  // after the keys, so it reads them from secrets' memo and the breakers from the read above: no read of its own
  const { usable } = await askApiAvailability();
  // each server key by its shape, in the order Ask tries them (2026-11-14: one line per variable)
  const serverKeys = serverKeyShapes();
  const sourceOf = (fp: string) => candidates.find((c) => c.fp === fp)?.source ?? null;
  const envKeyOf = (fp: string) => candidates.find((c) => c.fp === fp)?.envKey ?? null;
  const providerOf = (fp: string) => candidates.find((c) => c.fp === fp)?.provider ?? null;
  const provider = candidates[0]?.provider ?? "anthropic";
  const base = s.stored?.day === day ? s.stored : noCounts(day);
  const pend = s.pending.day === day ? s.pending : noCounts(day);
  const engines = Object.fromEntries(ASK_ENGINES.map((k) => [k, (base.engines[k] ?? 0) + (pend.engines[k] ?? 0)])) as Record<AskEngine, number>;
  const reasons = Object.fromEntries(ASK_REASONS.map((k) => [k, (base.reasons[k] ?? 0) + (pend.reasons[k] ?? 0)])) as Record<AskFailureReason, number>;
  const counted = withProviders(base.providers, pend.providers);
  const one = (l: AskProvider[] | undefined): AskProvider | null => (l?.length === 1 ? l[0] : null);
  return {
    model: model ?? ASK_PROVIDERS[provider].model,
    provider,
    usable,
    keySource,
    baseUrlSet: !!process.env.ANTHROPIC_BASE_URL?.trim(),
    serverKeys,
    last: s.last ? { engine: s.last.value.engine, at: iso(s.last.at)!, reason: s.last.value.reason, status: s.last.value.status, provider: s.last.value.provider } : null,
    lastAnthropicAt: iso(s.lastAnthropicAt),
    lastApiProvider: s.lastAnthropicAt ? s.lastApiProvider : null,
    takeover: s.takeover?.value ? { since: iso(s.takeover.value.since)!, reason: s.takeover.value.reason, status: s.takeover.value.status, provider: s.takeover.value.provider } : null,
    // whose key: the candidate's, else the provider the breaker recorded (a key replaced since: re-review 2)
    skipping: [...s.breakers.values()].filter((b) => b.until > now).map((b) => ({ fp: b.fp, source: sourceOf(b.fp), envKey: envKeyOf(b.fp), provider: providerOf(b.fp) ?? b.provider, reason: b.reason, status: b.status, until: iso(b.until)! })),
    // only while that key is still the one saved and switched on (review of PR 2: the line outlived a key the owner
    // removed or replaced)
    storedKeyRefused: s.storedKey?.value.refused && candidates.some((c) => c.source === "stored" && c.fp === s.storedKey?.value.fp) ? { fp: s.storedKey.value.fp, at: iso(s.storedKey.at)!, status: s.storedKey.value.status } : null,
    // likewise a server key's: only while that fingerprint is still the variable's value (replaced in Vercel and
    // redeployed, the line goes)
    serverKeyRefused: serverKeys.flatMap((k) => {
      const r = s.serverKeyRefused[k.envKey];
      return k.state === "ok" && r?.value.refused && r.value.fp === k.fp ? [{ envKey: k.envKey, fp: r.value.fp, at: iso(r.at)!, status: r.value.status }] : [];
    }),
    today: { day, engines, reasons, providers: { engines: one(counted?.engines), reasons: one(counted?.reasons) } },
  };
}

/** Write what is waiting now (tests; the routes write after the answer). */
export async function flushAskHealth(): Promise<void> {
  const s = state();
  if (s.dirty) await writeNow(s);
}
