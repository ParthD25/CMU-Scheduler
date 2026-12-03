// Server only. Firebase Admin SDK init, request auth, the term guard, and the HTTP plumbing every route shares.
// Logging rule: never log an error message (it may hold an Andrew ID or an email); only its type and stack frames.
import { createHmac, randomBytes } from "node:crypto";
import { cert, getApp, getApps, initializeApp, type App } from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";
import { FieldValue, Firestore, getFirestore, Timestamp, Transaction, type DocumentSnapshot } from "firebase-admin/firestore";
import { ADVISOR_NOT_STAFF, expiredMessage, parseAdvisorDoc, type AdvisorGrant } from "./advisors";
import { appendAuditNow, ChainError, SYSTEM_ACTOR, type AuditActor } from "./audit-chain";
import { serverNow } from "./clock";
import { QUOTA_MESSAGE } from "./quota-text";
import { actorOf } from "./audit-actor";
import { quietKind, recordServerError } from "./error-log";
import { flushFailuresIfDue, noteContentionRescued, recordRouteFailure } from "./failure-log";
import { isOperatorEmail, monitorIpAllowed, OPERATOR_FRESH_S, OPERATOR_MISMATCH, OPERATOR_NETWORK_REFUSED, OPERATOR_ONLY, operatorVerdict } from "./operator";
import { noteOperatorTermView } from "./operator-views";
import { checkOwner, completeTransferIfDue, IDENTITY_MISMATCH, OWNER_POWERS_ONLY, pendingDue, requireFreshSignIn, tokenMatchesOwner, transferredMessage, type OwnerClaims, type OwnerDoc } from "./owner";
import { DOWNLOAD_REFUSAL, NO_PERMISSIONS, permissionsOf, STAFF_READ_ONLY, type Permissions } from "./permissions";
import { currentRequest, originProblem, requestContextOf, runWithRequestContext } from "./request-context";
import { accessEmail, hasRole, isEduEmail, isStaffRole, roleFor } from "./roles";
import { dataModeOf, type AccessLogEntry, type Role, type Term } from "./types";

// ---------- init (plan D3) ----------
export function adminApp(): App {
  // Emulator settings turn off token signature checks. Refuse them on Vercel and under `next start` (production
  // builds; a pasted .env.example would set them), and refuse the Auth emulator without the Firestore emulator:
  // unsigned test tokens must never reach real data.
  const authEmulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if ((process.env.VERCEL || process.env.NODE_ENV === "production") && (authEmulator || process.env.FIRESTORE_EMULATOR_HOST)) {
    throw new Error("emulator settings are set in a production server");
  }
  if (authEmulator && !process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error("the Auth emulator is set without the Firestore emulator");
  }
  if (getApps().length) return getApp();
  // Emulators: no credential. projectId must match the browser's so the ID token `aud` check passes.
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    return initializeApp({ projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID });
  }
  let raw = (process.env.FIREBASE_SERVICE_ACCOUNT ?? "").trim(); // raw JSON or base64 of it
  if (raw) {
    if (!raw.startsWith("{")) raw = Buffer.from(raw, "base64").toString("utf8");
    return initializeApp({ credential: cert(JSON.parse(raw)) });
  }
  return initializeApp(); // Application Default Credentials
}

/**
 * Test seam for node:test only (src/lib/test-firestore.mjs): an in-memory Firestore, a token checker and the two
 * Auth calls revokeSessions makes, so the real route handlers can be called without emulators. Read only while
 * NODE_ENV is "test" (never on Vercel, `next start` or `next dev`), so nothing a request does can switch it on.
 */
interface TestHooks {
  db?: Firestore;
  verifyIdToken?: (token: string) => Promise<OwnerClaims>;
  auth?: Pick<Auth, "getUserByEmail" | "revokeRefreshTokens">;
}
const testHooks = (): TestHooks | undefined =>
  process.env.NODE_ENV === "test" ? (globalThis as { __schedulerTestHooks?: TestHooks }).__schedulerTestHooks : undefined;

/** Writes never contain `undefined` (store.ts writes explicit nulls). The two wrappers on the SDK (fail fast at the
 *  quota, one more round of retries on contention) are installed on first use. The in-memory test store gets the
 *  contention retry too, so a route called in a node test ends the way it does in production. */
export const adminDb = (): Firestore => {
  const test = testHooks()?.db;
  if (test) {
    installContentionRetry(Object.getPrototypeOf(test) as object);
    return test;
  }
  installQuotaFailFast();
  installContentionRetry();
  return getFirestore(adminApp());
};

/**
 * Round 6 §3.5 (fail closed in plain words): the Admin SDK's runTransaction treats RESOURCE_EXHAUSTED (the Spark daily
 * quota) as retryable and first resets its backoff to the 60-second maximum, so a logged action at the quota would
 * wait 30 to 90 s per attempt, up to 5 attempts, and time out instead of answering the 503 at once. Every write here
 * runs in a transaction, so each attempt is wrapped: a quota error (from a read in the callback or from the commit)
 * becomes ChainError(503, QUOTA_MESSAGE), which has no gRPC code, so the SDK stops retrying and nothing is committed.
 * Contention (ABORTED) and the other retryable errors keep the SDK's own retries. Installed once, on first use.
 */
export function failFastOnQuota<T extends (...args: never[]) => Promise<unknown>>(attempt: T): T {
  return async function (this: unknown, ...args: Parameters<T>) {
    try {
      return await attempt.apply(this, args);
    } catch (err) {
      if (isQuotaError(err) && !(err instanceof ChainError)) {
        logError(err);
        lastQuotaOutage = new Date().toISOString();
        throw new ChainError(503, QUOTA_MESSAGE);
      }
      throw err;
    }
  } as T;
}
let quotaFailFastInstalled = false;
/** Wraps the SDK's one-attempt method once; true when it is in place (false: the SDK changed shape, see the warning). */
export function installQuotaFailFast(): boolean {
  const proto = Transaction.prototype as unknown as { runTransactionOnce?: ((...a: never[]) => Promise<unknown>) & { failFast?: true } };
  if (quotaFailFastInstalled) return proto.runTransactionOnce?.failFast === true;
  quotaFailFastInstalled = true;
  if (typeof proto.runTransactionOnce !== "function") {
    console.warn("[firestore] Transaction.runTransactionOnce not found: a quota error will be retried by the SDK");
    return false;
  }
  proto.runTransactionOnce = Object.assign(failFastOnQuota(proto.runTransactionOnce), { failFast: true as const });
  return true;
}

/**
 * Round 8 (G04/G05, issue #108): every logged change serializes on the activity record's head document, so a Convert's
 * background filing, the four run-output filings after a build and a person's own edit can all race on it. The SDK
 * retries ABORTED five times itself; past that the error escaped runTransaction and the route answered BUSY_MESSAGE
 * although nothing was wrong with the change. This wraps Firestore.runTransaction once: an ABORTED that escapes is run
 * again, up to CONTENTION_RETRY_ROUNDS more rounds, after 80·2^i + random(0..120) ms, each round a fresh transaction
 * (the callback re-reads, so nothing stale is written). Quota errors, the chain's own refusals (ChainError) and
 * HttpError pass through untouched, and the final failure is still BUSY_MESSAGE (errorResponse). Fail closed as
 * before: a round that failed committed nothing.
 */
export const BUSY_MESSAGE = "The database was busy, so nothing was changed. Please try again.";
export const CONTENTION_RETRY_ROUNDS = 3;

/** Firestore's ABORTED (gRPC 10, "Too much contention on these documents"): a transaction that lost to other writers.
 *  Never a ChainError, an HttpError or the daily quota: those are answers, not something to try again. */
export function isContentionError(err: unknown): boolean {
  if (!err || typeof err !== "object" || err instanceof ChainError || err instanceof HttpError || isQuotaError(err)) return false;
  const e = err as { code?: unknown; message?: unknown };
  if (e.code === 10 || e.code === "aborted" || e.code === "ABORTED") return true;
  return typeof e.message === "string" && /\bABORTED\b|contention/i.test(e.message);
}

/** Round i (from 0) waits 80·2^i + random(0..120) ms: 80 to 200, 160 to 280, 320 to 440. */
export const contentionBackoffMs = (round: number, random: () => number = Math.random): number => 80 * 2 ** round + Math.floor(random() * 121);

export interface ContentionRetryCounts {
  /** Retry rounds run (a transaction retried twice counts 2). */
  retries: number;
  /** Transactions that committed on a retry round. */
  rescued: number;
  /** Transactions still refused after the last round (the caller answered BUSY_MESSAGE). */
  exhausted: number;
}
// on globalThis, so every instance of this module (a dev reload evaluates it again) reports the same numbers
const CONTENTION_KEY = Symbol.for("scheduler.contentionRetryCounts");
const contention: ContentionRetryCounts = ((globalThis as Record<symbol, ContentionRetryCounts | undefined>)[CONTENTION_KEY] ??= { retries: 0, rescued: 0, exhausted: 0 });
/** The whole retry, every round included, gives up after this long (round 8 code review: each round re-ran the SDK's
 *  own five attempts, so a busy answer took about 33 s while the tab's queue held its other calls). */
export const CONTENTION_DEADLINE_MS = 12_000;
/** A retry round runs the SDK's loop with at most this many attempts (the first call keeps the SDK's five). */
export const CONTENTION_ROUND_ATTEMPTS = 2;
/** Settings › System: the contention retries this server instance served since it started. Counts only. */
export const contentionRetryStats = (): ContentionRetryCounts => ({ ...contention });

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** `run` (a runTransaction) with the rounds above. `sleep` and `random` are for tests; the installed wrapper uses the
 *  clock. Nothing is logged here: the caller logs the final failure once, as before. */
export function withContentionRetry<T extends (...args: never[]) => Promise<unknown>>(
  run: T,
  opts: { rounds?: number; sleep?: (ms: number) => Promise<void>; random?: () => number; now?: () => number; deadlineMs?: number } = {},
): T {
  const rounds = opts.rounds ?? CONTENTION_RETRY_ROUNDS;
  const sleep = opts.sleep ?? wait;
  const now = opts.now ?? Date.now;
  const deadline = opts.deadlineMs ?? CONTENTION_DEADLINE_MS;
  return async function (this: unknown, ...args: Parameters<T>) {
    const started = now();
    for (let round = 0; ; round++) {
      try {
        // a retry round asks the SDK for fewer attempts of its own (runTransaction(fn, { maxAttempts }))
        const callArgs =
          round === 0 || typeof args[0] !== "function"
            ? args
            : ([args[0], { ...((args[1] as object | undefined) ?? {}), maxAttempts: CONTENTION_ROUND_ATTEMPTS }] as unknown as Parameters<T>);
        const out = await run.apply(this, callArgs);
        if (round > 0) {
          contention.rescued += 1;
          noteContentionRescued(); // 2026-11-09: the owner's Logs, "retried and saved" (at most one per 10 minutes)
        }
        return out;
      } catch (err) {
        if (!isContentionError(err)) throw err;
        if (round >= rounds || now() - started >= deadline) {
          if (round > 0) contention.exhausted += 1;
          throw err;
        }
        contention.retries += 1;
        await sleep(contentionBackoffMs(round, opts.random));
      }
    }
  } as T;
}

type RunTransaction = ((...a: never[]) => Promise<unknown>) & { contentionRetry?: true };
const contentionRetryTried = new WeakSet<object>();
/** Wraps `runTransaction` on a prototype (the Admin SDK's Firestore by default; adminDb passes the test store's) once;
 *  true when it is in place (false: the SDK changed shape, see the warning). */
export function installContentionRetry(target: object = Firestore.prototype, opts: Parameters<typeof withContentionRetry>[1] = {}): boolean {
  const proto = target as { runTransaction?: RunTransaction };
  if (contentionRetryTried.has(target)) return proto.runTransaction?.contentionRetry === true;
  contentionRetryTried.add(target);
  // another instance of this module (a dev reload) may have wrapped the shared prototype already: never twice
  if (proto.runTransaction?.contentionRetry === true) return true;
  if (typeof proto.runTransaction !== "function") {
    console.warn("[firestore] runTransaction not found: contention past the SDK's own retries is answered as busy at once");
    return false;
  }
  proto.runTransaction = Object.assign(withContentionRetry(proto.runTransaction, opts), { contentionRetry: true as const });
  return true;
}

/** The two Auth calls the server makes besides verifying tokens (round 6: owner eligibility and session revocation). */
export const adminAuthLookup = (): Pick<Auth, "getUserByEmail" | "revokeRefreshTokens"> => testHooks()?.auth ?? getAuth(adminApp());

// ---------- HTTP plumbing ----------
/** On a 403 that means the account has no access at all (not a refusal of one term, program or student), so an open
 *  tab locks at once: "access_ended" (an advisor's end date passed), "no_access" (removed, or never added) or, round 6,
 *  "ownership_transferred" (the former App owner, after a completed transfer). "reauth_required" is a 401 asking for a
 *  fresh Google sign-in before an owner-only action. */
export type AccessDeniedCode = "access_ended" | "no_access" | "ownership_transferred" | "reauth_required";
/** Round 9: "confirm_required" (409): demoting or removing a super admin is sent again with `confirm: true` once the page
 *  has asked. Never a denial (access-state.isDenial locks only on the codes above). */
/** Round 2 review (2026-10-31, policy G): "over_capacity" (400): a save would put sections or rooms past their limit
 *  that the person did not confirm; `pushed` names their keys, sent back as `confirmOverCapacity` once shown. */
/** 2026-11-09: "over_room" (400): more students in a room than it has seats at one moment. WITH `pushed` it is a
 *  question: Mark final's (2026-11-19, build plan 8.2: the rooms past their seats) or a person's own save's
 *  (2026-11-20: a hand edit or batch, an undo, a restore, Ask's Apply and Ask's undo; the rooms the save grows). Each
 *  room is named by its label and numbers (roomAcceptKey / roomPushKey) and sent back as `confirmOverRoom` once the
 *  person was shown them. WITHOUT `pushed` it is a refusal: an advisor's edit, an approval, one Ask proposal, a
 *  re-import, a build. A caller tells the two apart by `pushed`, never by the code alone. "master_lock" (400): a save
 *  moves, drops or unlocks a placement the Master sheet locked; `pushed` names the pairs ("aid|course"), sent back as
 *  `confirmMasterLocks` once the person confirmed. */
// PR 4b-1: "stale_room_check": a room decision sent from a room check whose inputs changed since (room-decisions-store.ts)
export type HttpErrorCode = AccessDeniedCode | "confirm_required" | "over_capacity" | "over_room" | "master_lock" | "stale_room_check" | "second_alternative";

export class HttpError extends Error {
  readonly status: number;
  readonly code: HttpErrorCode | null;
  /** Round 2 review: the section keys an "over_capacity" refusal names (sent in the answer as `pushed`); 2026-11-09:
   *  the pairs a "master_lock" refusal names; 2026-11-19: the rooms an "over_room" question names (Mark final's, and since
   *  2026-11-20 a person's own save's: roomAcceptKey / roomPushKey); 2026-11-20: "second_alternative" names
   *  "aid|course|held key" on a save (a refusal: the page offers the switch) and "aid|a+b" at Mark final (a question). */
  readonly pushed: string[] | null;
  constructor(status: number, message: string, code: HttpErrorCode | null = null, pushed: string[] | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.pushed = pushed;
  }
}

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** Logs the error type and stack frames only, never the message. Returns a ref the user can quote. */
export function logError(err: unknown): string {
  const ref = randomBytes(4).toString("hex");
  const name = (err as object | null)?.constructor?.name ?? typeof err;
  const frames = err instanceof Error ? (err.stack ?? "").split("\n").filter((l) => /^\s+at /.test(l)) : [];
  console.error([`[api] ref ${ref}: ${name}`, ...frames].join("\n"));
  return ref;
}

/** Firestore's daily Spark quota (any RESOURCE_EXHAUSTED) is an outage until the reset, not a bug: plain words, 503.
 *  The words live in quota-text.ts, so the browser tells the same answer apart (PR Q). */
export { QUOTA_MESSAGE };

export function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown; details?: unknown };
  if (e.code === 8 || e.code === "resource-exhausted" || e.code === "RESOURCE_EXHAUSTED") return true;
  const text = `${typeof e.message === "string" ? e.message : ""} ${typeof e.details === "string" ? e.details : ""}`;
  return /RESOURCE_EXHAUSTED|Quota exceeded/i.test(text);
}

/** The last daily-quota 503 this server instance answered (Settings › System shows it; null: none since it started). */
let lastQuotaOutage: string | null = null;
export const lastQuotaOutageAt = (): string | null => lastQuotaOutage;

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) return json(err.code ? { error: err.message, code: err.code, ...(err.pushed ? { pushed: err.pushed } : {}) } : { error: err.message }, err.status);
  if (err instanceof ChainError) return json({ error: err.message }, err.status);
  if (isQuotaError(err)) {
    logError(err);
    lastQuotaOutage = new Date().toISOString();
    return json({ error: QUOTA_MESSAGE }, 503);
  }
  // ABORTED (gRPC 10): a transaction that lost to other writers past Firestore's retries and the rounds of
  // installContentionRetry. Nothing was committed, so it is safe to try again; plain words, 503 (round 6: the chain's
  // head serializes every logged change)
  if (isContentionError(err)) {
    logError(err);
    return json({ error: BUSY_MESSAGE }, 503);
  }
  return json({ error: `Something went wrong (ref ${logError(err)}).` }, 500);
}

/** Wraps a route handler: the request context (round 6 §3.2: IP, device, request id, carried to every chain entry),
 *  the Origin check on every non-GET (§7), the awaited params, and every throw turned into `{error}`. Round 10 (F3):
 *  every 5xx it answers, thrown or returned, goes to the error log (error-log.ts: the route's pattern, never its ids or
 *  query; scrubbed, coalesced, written after the answer; the quota's and the busy 503s counted in memory only).
 *  2026-11-09: every 5xx and every 403 also goes to the owner's failure log (failure-log.ts: with who met it and the
 *  term the route names; the quota's and the busy 503s as "database"; a 403 as "auth", its reason code only).
 *  2026-11-19 (review of #136): after any answer, failures that log counted and has not written yet are scheduled once
 *  they are due (flushFailuresIfDue: in memory only, no read), so a burst is not left waiting for the next failure. */
export function route<P = Record<string, string>>(fn: (req: Request, params: P) => Promise<Response>) {
  return async (req: Request, ctx: { params: Promise<P> }): Promise<Response> => {
    let path = "";
    try {
      path = new URL(req.url).pathname;
    } catch {
      path = "";
    }
    const context = requestContextOf(req, path);
    return runWithRequestContext(context, async () => {
      let res: Response;
      let threw = false;
      let thrown: unknown;
      let termId: string | null = null;
      try {
        const foreign = originProblem(req);
        if (foreign) throw new HttpError(403, foreign);
        const params = await ctx.params;
        const t = (params as { termId?: unknown } | null)?.termId;
        termId = isId(t) ? t : null;
        res = await fn(req, params);
      } catch (err) {
        threw = true;
        thrown = err;
        res = errorResponse(err);
      }
      if (res.status >= 500) recordServerError({ status: res.status, threw, err: thrown, path, requestId: context.requestId, role: context.role ?? null });
      if (res.status >= 500 || res.status === 403) recordRouteFailure({ status: res.status, threw, err: thrown, path, termId, quiet: threw ? quietKind(thrown) : null });
      flushFailuresIfDue();
      return res;
    });
  };
}

const MAX_BODY = 1_000_000;

function hasGenderKey(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(hasGenderKey);
  if (v === null || typeof v !== "object") return false;
  return Object.entries(v).some(([k, x]) => /^genders?$/i.test(k) || /^sex$/i.test(k) || hasGenderKey(x));
}

/** JSON object body, ≤ 1 MB (413) unless a route allows more (a 3 MB attachment is ~4 MB of base64). Gender is
 *  never accepted. */
export async function readBody(req: Request, maxBytes = MAX_BODY): Promise<Record<string, unknown>> {
  const tooBig = () => new HttpError(413, `The request is larger than ${Math.round(maxBytes / 1_000_000)} MB.`);
  if (Number(req.headers.get("content-length") ?? 0) > maxBytes) throw tooBig();
  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length > maxBytes) throw tooBig();
  let body: unknown;
  try {
    body = JSON.parse(buf.toString("utf8"));
  } catch {
    throw new HttpError(400, "The request body must be JSON.");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "The request body must be a JSON object.");
  }
  if (hasGenderKey(body)) throw new HttpError(400, "Gender is not used and must not be included.");
  return body as Record<string, unknown>;
}

const ID_RE = /^[A-Za-z0-9]{1,64}$/;
/** An id the routes take (checkId's shape, which every term, run and file id the app makes has). */
export const isId = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v);
export function checkId(v: unknown, what = "id"): string {
  if (!isId(v)) throw new HttpError(400, `Invalid ${what}.`);
  return v;
}

// ---------- Firestore docs -> JSON ----------
/** Timestamps become ISO strings, recursively. */
export function plain(v: unknown): unknown {
  if (v instanceof Timestamp) return v.toDate().toISOString();
  if (Array.isArray(v)) return v.map(plain);
  if (v !== null && typeof v === "object" && !(v instanceof Uint8Array)) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  }
  return v;
}

export function fromSnap<T>(snap: DocumentSnapshot, omit: string[] = []): T {
  const data = { ...snap.data() };
  for (const k of omit) delete data[k];
  return { id: snap.id, ...(plain(data) as object) } as T;
}

// ---------- auth ----------
export interface User {
  uid: string;
  email: string;
  role: Role | null;
  /** role "advisor": the row Erin wrote (programs, terms, end date). null for staff and for everyone else. */
  advisor: AdvisorGrant | null;
  /** role null because an advisor row's end date has passed: every route answers with the date, not "no access". */
  advisorExpiredAt: string | null;
  /** The token's email_verified (Google sign-in always sets it); optional so hand-built test users stay valid. */
  emailVerified?: boolean;
  /** Round 5 sharing permissions, from the same access row as the role (permissions.ts). Optional so hand-built test
   *  users stay valid: missing reads as the role's legacy defaults (permissionsOfUser). */
  permissions?: Permissions;
  /** Round 6: the App owner (system/owner matched by uid, email and Google sub). Role superadmin plus the owner-only
   *  powers. Optional so hand-built test users stay valid. */
  owner?: boolean;
  /** Round 9: a stored super admin row the App owner marked as a co-owner (at most 2): the owner-only powers except
   *  handing the app over (hasOwnerPowers). Optional so hand-built test users stay valid. Never true for the owner. */
  coOwner?: boolean;
  /** The owner doc's generation at the time of this request (the transfer's compare-and-set token). */
  ownerGen?: number;
  /** The owner doc as read for this request (owner only), so /api/me needs no second read for the transfer banner. */
  ownerDoc?: OwnerDoc | null;
  /** The token's auth_time (seconds): owner-only actions need a sign-in at most 5 minutes old (owner.requireFreshSignIn). */
  authTime?: number | null;
  /** The decoded claims the owner checks need (uid, email, verified, provider, Google sub). */
  claims?: OwnerClaims;
  /** role null because this is the former owner after a completed transfer: every route says so, with the code. */
  transferredTo?: { email: string; effectiveAt: number } | null;
  /** role null because the owner's address signed in from a re-created Google account (a different uid or sub). */
  ownerMismatch?: boolean;
  /** Round 10 (F2): the platform operator (operator.ts): role superadmin, admin of every workspace, the owner powers but
   *  never the owner-only ones. Never true for the App owner (checked first). Optional so hand-built test users stay
   *  valid. */
  operator?: boolean;
  /** role null because the operator's address signed in from another Google account than the pinned one. */
  operatorMismatch?: boolean;
  /** role null because the operator's uid isn't pinned yet: only the full /api/me captures it (operator.ts). */
  operatorUnpinned?: boolean;
}

/** The caller's permissions (a hand-built user without them gets its role's legacy defaults). */
export const permissionsOfUser = (user: User): Permissions => user.permissions ?? (user.role ? permissionsOf(user.role, null) : NO_PERMISSIONS);

/** Denied sign-in record, written by GET /api/me only (the first call of every sign-in): one per address per day.
 *  The doc id is an HMAC of the address with a server-only key, so it can't be reversed by hashing guessed Andrew
 *  IDs, and a new Firebase account for the same address (delete, sign in again) still lands on the same doc. */
export async function recordDeniedSignin(user: User): Promise<void> {
  try {
    const key = process.env.SIGNIN_AUDIT_KEY;
    if (!key) throw new Error("SIGNIN_AUDIT_KEY is not set");
    const id = `${createHmac("sha256", key).update(user.email).digest("hex").slice(0, 16)}_${new Date().toISOString().slice(0, 10)}`;
    await adminDb()
      .collection("audit_signin")
      .doc(id)
      .create({ ts: FieldValue.serverTimestamp(), domain: user.email.split("@")[1] ?? "" });
  } catch (err) {
    if ((err as { code?: unknown }).code !== 6) logError(err); // 6 = ALREADY_EXISTS: already recorded today
  }
}

/** "No access" answers, remembered a few seconds so a signed-in outsider can't make every request cost a
 *  Firestore read (the access row AND, round 6, the owner doc). An add/remove on /access forgets the address on this
 *  instance immediately. The owner is never cached here (they have access). The verdict travels with the memo, so
 *  the former owner (and the owner's address from a re-created account) is told the same thing on every request in
 *  the window, not "no access" on the second one. */
const NO_ACCESS_MS = 3_000;
interface NoAccessMemo {
  until: number;
  transferredTo: User["transferredTo"];
  ownerMismatch: boolean;
}
const noAccess = new Map<string, NoAccessMemo>();

/**
 * PR Q (the Spark plan's 50,000 reads a day; approved by the owner, Nov 10): the access row of a person who HAS a role,
 * and their membership of a workspace, are remembered per server instance for up to AUTH_CACHE_MS, so a page's calls
 * cost no access or membership read each. The price: a person removed or demoted on ANOTHER instance (or in the
 * console) keeps what they had for up to a minute there, on the sign-in they had; this instance forgets them at once
 * on its own writes (forgetNoAccess, forgetMembership). "Sign out everywhere" refuses the tokens it revoked on the next
 * request (the Auth check is never cached), but on its own it does not make the cache safe: the person can sign in
 * again at once. So each entry keeps the auth_time of the sign-in that read it, and a token from a LATER sign-in is a
 * miss (review of eb7414b): a removed or demoted person signed out everywhere who signs in again is answered from the
 * rows as they are now. Only a granting answer is remembered: a missing row, an unknown role or no membership is
 * read again (the owner check and the 3-second "no access" memo above stay as they were). Each map belongs to one
 * Firestore (a test's fresh store starts empty).
 */
export const AUTH_CACHE_MS = 60_000;
const AUTH_CACHE_MAX = 10_000;
interface Memo<T> {
  until: number;
  value: T;
  /** The auth_time (seconds) of the sign-in whose request read it; a token signed in later does not use it. */
  authTime: number;
}
/** 2026-11-19 (review of #142): when each address was last forgotten. A read that was already on its way when this
 *  instance cleared the address must not put the old row (or membership) back for a minute on the very instance that
 *  made the change, so the read notes forgottenAt before it starts and keeps its answer only if that has not moved.
 *  `n` counts every forget; a key holds the count at its own last forget, `all` the count when everyone was forgotten
 *  (or the keys were let go to bound memory: every read on its way then counts as forgotten). */
interface Forgotten {
  n: number;
  all: number;
  keys: Map<string, number>;
}
const forgottenAt = (f: Forgotten, key: string): number => Math.max(f.all, f.keys.get(key) ?? 0);
const noteForgotten = (f: Forgotten, key?: string): void => {
  f.n += 1;
  if (key === undefined || f.keys.size >= AUTH_CACHE_MAX) {
    f.all = f.n;
    f.keys.clear();
  } else f.keys.set(key, f.n);
};
interface AuthCache {
  access: Map<string, Memo<Record<string, unknown>>>;
  members: Map<string, Memo<string>>;
  /** By address, for the access rows and for the memberships (a person's memberships are forgotten together). */
  accessForgotten: Forgotten;
  membersForgotten: Forgotten;
}
const authCaches = new WeakMap<object, AuthCache>();
const authCache = () => {
  const db = adminDb();
  let c = authCaches.get(db);
  if (!c) {
    c = { access: new Map(), members: new Map(), accessForgotten: { n: 0, all: 0, keys: new Map() }, membersForgotten: { n: 0, all: 0, keys: new Map() } };
    authCaches.set(db, c);
  }
  return c;
};
/** A token without auth_time counts as the newest sign-in there is: never answered from the cache. */
const signedInAt = (authTime: number | null | undefined) => (typeof authTime === "number" && Number.isFinite(authTime) ? authTime : Infinity);
const fresh = <T,>(m: Map<string, Memo<T>>, key: string, authTime: number | null | undefined): T | undefined => {
  const memo = m.get(key);
  if (memo && memo.until > Date.now() && signedInAt(authTime) <= memo.authTime) return memo.value;
  if (memo) m.delete(key);
  return undefined;
};
const keep = <T,>(m: Map<string, Memo<T>>, key: string, value: T, authTime: number | null | undefined) => {
  const at = signedInAt(authTime);
  if (at === Infinity) return; // nothing to compare a later sign-in with
  if (m.size >= AUTH_CACHE_MAX) m.clear(); // crude bound on memory, as the "no access" memo
  m.set(key, { until: Date.now() + AUTH_CACHE_MS, value, authTime: at });
};
const KNOWN_ROLES = new Set(["superadmin", "admin", "editor", "viewer", "advisor"]);
const memberKey = (workspaceId: string, email: string) => `${workspaceId}
${email}`;

/** This instance changed (or saw a change to) the address's access row: answer from the row itself next time. */
export const forgetNoAccess = (email: string) => {
  noAccess.delete(email);
  const c = authCache();
  c.access.delete(email);
  noteForgotten(c.accessForgotten, email);
};
/** This instance changed the address's workspace memberships (every one of theirs; no address: everyone's). */
export function forgetMembership(email?: string): void {
  const c = authCache();
  noteForgotten(c.membersForgotten, email);
  const m = c.members;
  if (email === undefined) return m.clear();
  for (const key of m.keys()) if (key.endsWith(`
${email}`)) m.delete(key);
}
// a test's env.seed / unseed stands for the world before the request under test, not an edit racing a warm instance:
// it forgets that document here (auth-cache.test.mjs edits the store underneath to show the delay itself)
// (installed whatever NODE_ENV is at import; it does nothing outside a test)
(globalThis as { __schedulerForgetAuth?: (path: string) => void }).__schedulerForgetAuth = (path) => {
  if (process.env.NODE_ENV !== "test") return;
  const parts = path.split("/");
  if (parts[0] === "access" && parts.length === 2) forgetNoAccess(parts[1]);
  if (parts[0] === "workspaces" && parts[2] === "members" && parts.length === 4) authCache().members.delete(memberKey(parts[1], parts[3]));
};
const cacheNoAccess = (email: string, verdict: Omit<NoAccessMemo, "until"> = { transferredTo: null, ownerMismatch: false }) => {
  if (noAccess.size >= 10_000) noAccess.clear(); // ponytail: crude bound on memory; an LRU if it ever matters
  noAccess.set(email, { until: Date.now() + NO_ACCESS_MS, ...verdict });
};
const noAccessCached = (email: string): NoAccessMemo | null => {
  const memo = noAccess.get(email);
  return memo && memo.until > Date.now() ? memo : null;
};

/** The access/{email} doc, read only when it can matter (verified, well-formed, not remembered as "no access"). A
 *  Firestore error throws, so the request fails (500) instead of granting anything: fail closed. The whole doc comes
 *  back (an advisor's expiry lives next to the role); roleFor decides what it is worth. Returns `undefined` when the
 *  read was skipped (unverified, malformed, or cached), null for a missing row.
 *  2026-11-19 (review of #142): `rowChanged` (the caller's open tab saw its own row change: GET /api/me?lite=1&changed=1)
 *  forgets the remembered row first, so the answer is the row as it is now on whichever instance takes the check, and
 *  that fresh row is the one remembered from then on. The 3-second "no access" memo still answers first: someone
 *  without a row can't make every request cost a read by sending the flag. */
async function storedAccess(email: string, verified: boolean, authTime: number | null, rowChanged = false): Promise<Record<string, unknown> | null | undefined> {
  if (!verified || accessEmail(email) !== email) return undefined;
  if (noAccessCached(email)) return undefined;
  const c = authCache();
  if (rowChanged) {
    c.access.delete(email);
    noteForgotten(c.accessForgotten, email);
  }
  const known = fresh(c.access, email, authTime);
  if (known) return known;
  const asOf = forgottenAt(c.accessForgotten, email);
  const row = (await adminDb().collection("access").doc(email).get()).data() ?? null;
  // not when the address was forgotten while this read was on its way: the row read may be the one from before
  if (row && KNOWN_ROLES.has(String(row.role)) && forgottenAt(c.accessForgotten, email) === asOf) keep(c.access, email, row, authTime);
  return row;
}

const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/;

/** Emulator mode accepts unsigned test tokens, so it answers only the developer's own browser: binding to 127.0.0.1
 *  keeps other machines out, and this keeps out a web page that rebinds its DNS name to 127.0.0.1 (its Host header
 *  gives it away). Every route calls verifyUser; /api/engine (a dev rewrite) is checked by the engine itself, which
 *  sees the browser's Host as X-Forwarded-Host. (Not a Next proxy.ts: in Next 16.4 dev it makes pages reload in a
 *  loop.) */
function checkHost(req: Request): void {
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST && !process.env.FIRESTORE_EMULATOR_HOST) return;
  if (!LOOPBACK.test(req.headers.get("host") ?? "")) {
    throw new HttpError(421, "Emulator mode answers only 127.0.0.1 / localhost.");
  }
}

/** A bad, expired, revoked or disabled sign-in (any `auth/*` code) is 401; an Auth outage (`auth/internal-error`)
 *  or anything else is left to errorResponse (500 / 503), never "sign in again". */
export function authErrorStatus(err: unknown): 401 | null {
  const code = String((err as { code?: unknown } | null)?.code ?? "");
  return code.startsWith("auth/") && code !== "auth/internal-error" ? 401 : null;
}

/** Verifies the bearer token, including Firebase's disabled/revoked state (401). Role is null when the email is
 *  unverified or has no access. `rowChanged` (2026-11-19, GET /api/me?lite=1&changed=1 only): read the access row itself
 *  instead of answering from this instance's memory of it (storedAccess). */
export async function verifyUser(req: Request, { rowChanged = false }: { rowChanged?: boolean } = {}): Promise<User> {
  checkHost(req);
  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) throw new HttpError(401, "Sign in first.");
  let decoded;
  try {
    // checkRevoked: a user disabled or signed out everywhere in the Firebase console is refused at once, not when
    // the token expires (up to an hour). One Auth lookup per request.
    const hook = testHooks()?.verifyIdToken;
    decoded = hook ? await hook(token) : await getAuth(adminApp()).verifyIdToken(token, true);
  } catch (err) {
    const status = authErrorStatus(err);
    if (status === 401) throw new HttpError(401, "Your sign-in expired. Please sign in again.");
    throw err;
  }
  const email = (decoded.email ?? "").toLowerCase();
  const verified = decoded.email_verified === true;
  const authTime = typeof decoded.auth_time === "number" ? decoded.auth_time : null;
  const stored = await storedAccess(email, verified, authTime, rowChanged);
  let role = roleFor(email, verified, stored ?? null, serverNow()); // an advisor's end date against the server clock (R6-18)
  let owner = false;
  let ownerGen: number | undefined;
  let ownerDoc: OwnerDoc | null | undefined;
  let transferredTo: User["transferredTo"] = null;
  let ownerMismatch = false;
  let operator = false;
  let operatorMismatch = false;
  let operatorUnpinned = false;
  if (role === null && stored === null) {
    // No row at all (round 6 §2.1): the one case that reads system/owner (1 read, never cached). The read also runs a
    // due transfer's completion and, on an empty system, the bootstrap claim. Anyone who isn't the owner is then
    // remembered as "no access" for a few seconds, like a missing row was before.
    const check = await checkOwner(decoded);
    ownerDoc = check.owner;
    if (check.kind === "owner") {
      role = "superadmin";
      owner = true;
      ownerGen = check.owner.gen;
    } else {
      // round 10 (F2): then the platform operator, which has no row either (the App owner always wins: checked above).
      // No read for anyone but the operator's address; for it, system/operator when no uid is pinned in env (60 s memo).
      // The owner's address from another account stays the round 6 lock, never the operator, whatever the setting
      // names: no verdict, so no capture and no grant (round 10 review)
      const op = check.kind === "mismatch" ? "none" : await operatorVerdict(decoded);
      if (op === "operator") {
        role = "superadmin";
        operator = true;
      } else {
        if (check.kind === "transferred") transferredTo = { email: check.owner.email, effectiveAt: check.owner.since.toMillis() };
        if (check.kind === "mismatch") ownerMismatch = true;
        operatorMismatch = op === "mismatch";
        operatorUnpinned = op === "unpinned";
        // the operator's address is never remembered as "no access": the capture on the full /api/me must see it, and a
        // pin set in env counts on the next request
        if (!isOperatorEmail(email)) cacheNoAccess(email, { transferredTo, ownerMismatch });
      }
    }
  } else if (role === null && stored === undefined) {
    // remembered as "no access" a moment ago: the same verdict (the former owner is still told where ownership went)
    const memo = verified && accessEmail(email) === email ? noAccessCached(email) : null;
    if (memo) {
      transferredTo = memo.transferredTo;
      ownerMismatch = memo.ownerMismatch;
    }
  } else if (role === null && stored !== undefined) {
    // a row with no role the app knows is "no access" for a few seconds, as a missing row is; an advisor row whose end
    // date passed is NOT cached, so every request can still say "Your advisor access ended on …" (and record it once)
    const r = stored?.role;
    if (r !== "admin" && r !== "editor" && r !== "viewer" && r !== "superadmin" && r !== "advisor") cacheNoAccess(email);
  } else if (role !== null && pendingDue()) {
    // a pending transfer this instance knows of is due: any authenticated request completes it (1 read + the
    // transaction, once; the memo clears when it commits). The recipient's own request carries on as the new owner
    // (their row went with the completion; the next request would read system/owner anyway).
    const out = await completeTransferIfDue({ email, uid: decoded.uid, role, kind: "user" });
    if (out.kind === "completed" && out.owner.uid === decoded.uid && tokenMatchesOwner(decoded, out.owner)) {
      role = "superadmin";
      owner = true;
      ownerGen = out.owner.gen;
      ownerDoc = out.owner;
    }
  }
  // An advisor row (brief 4): the grant travels with the user while it is active; once its end date has passed the
  // role is null and only the date is kept, so the answer can say "Your advisor access ended on …".
  const grant = stored?.role === "advisor" ? parseAdvisorDoc(email, stored) : null;
  // "ended" only when the date really passed for a row that would otherwise count (verified .edu address); a row
  // that never counted (a non-.edu address, no date) is plain "no access".
  const ended = role === null && verified && isEduEmail(email) && !!grant?.expiresAt && Date.parse(grant.expiresAt) <= serverNow();
  // round 9: a co-owner is a super admin row (sign-in honours it: role superadmin from that row) with the flag the App
  // owner sets (co-owners.ts); read from the same row as the role, so clearing it takes effect at once on the instance
  // that cleared it and within AUTH_CACHE_MS on the others (PR Q)
  const coOwner = !owner && role === "superadmin" && stored?.role === "superadmin" && stored.coOwner === true;
  // round 10 (F3): who this request turned out to be, for the error log's roles (the role only, never the address)
  const context = currentRequest();
  if (context) context.role = operator ? "operator" : (role ?? "none");
  // 2026-11-09 (Logs): the owner's failure log keeps a staff user's address (failure-log.ts keptWho decides what is kept)
  if (context) context.who = { email, role, owner, coOwner, operator };
  return {
    uid: decoded.uid,
    email,
    role,
    advisor: role === "advisor" ? grant : null,
    advisorExpiredAt: ended ? grant!.expiresAt : null,
    emailVerified: verified,
    permissions: permissionsOf(role, owner ? null : (stored ?? null)),
    owner,
    coOwner,
    ownerGen,
    ownerDoc,
    authTime,
    claims: decoded,
    transferredTo,
    ownerMismatch,
    operator,
    operatorMismatch,
    operatorUnpinned,
  };
}

export type SignedIn = User & { role: Role };
/** A signed-in advisor: role "advisor" and the active grant. */
export type SignedInAdvisor = User & { role: "advisor"; advisor: AdvisorGrant };

const NO_ACCESS = "This account doesn't have access. Ask the person who manages access for this tool to add you.";

/** 403 for whoever has no role: an expired advisor is told the date, the former App owner where ownership went (round
 *  6), the owner's address from a re-created Google account what happened, everyone else the plain "no access". The
 *  code tells an open tab to lock (a scope refusal has none). */
export function noAccessError(user: User): HttpError {
  if (user.transferredTo) return new HttpError(403, transferredMessage(user.transferredTo.email, user.transferredTo.effectiveAt), "ownership_transferred");
  if (user.ownerMismatch) return new HttpError(403, IDENTITY_MISMATCH, "no_access");
  if (user.operatorMismatch) return new HttpError(403, OPERATOR_MISMATCH, "no_access"); // round 10 (F2)
  return user.advisorExpiredAt
    ? new HttpError(403, expiredMessage(user.advisorExpiredAt), "access_ended")
    : new HttpError(403, NO_ACCESS, "no_access");
}

/** The owner-only routes (round 6 §2.1): transfer, Settings › System and secrets, the permanent delete, the integrity
 *  check, "Sign out everywhere" for anyone. A super admin is told so in plain words. */
export async function requireOwner(req: Request): Promise<SignedIn & { owner: true }> {
  return assertOwner(await verifyUser(req));
}

/** The checks requireOwner makes, on a user already verified (a route that has to look at the body first). */
export function assertOwner(user: User): SignedIn & { owner: true } {
  if (!user.role) throw noAccessError(user);
  if (user.role === "advisor") throw new HttpError(403, ADVISOR_NOT_STAFF);
  if (!user.owner) throw new HttpError(403, "Only the App owner can do this.");
  return user as SignedIn & { owner: true };
}

/** Round 9: the App owner or a co-owner (the owner-only powers except handing the app over); round 10 (F2): or the
 *  platform operator, on the same terms as a co-owner (assertOwner stays the App owner's alone). */
export const hasOwnerPowers = (user: Pick<User, "role" | "owner" | "coOwner" | "operator">): boolean =>
  user.role === "superadmin" && (user.owner === true || user.coOwner === true || user.operator === true);

/** The owner-only routes that co-owners share (round 9; the platform operator too, round 10): Settings › System and the
 *  secrets, the integrity check and its alert, the permanent delete. Handing the app over stays requireOwner. A plain
 *  super admin is told so in plain words. */
export async function requireOwnerPowers(req: Request): Promise<SignedIn & { role: "superadmin" }> {
  return assertOwnerPowers(await verifyUser(req));
}

/** The checks requireOwnerPowers makes, on a user already verified. */
export function assertOwnerPowers(user: User): SignedIn & { role: "superadmin" } {
  if (!user.role) throw noAccessError(user);
  if (user.role === "advisor") throw new HttpError(403, ADVISOR_NOT_STAFF);
  if (!hasOwnerPowers(user)) throw new HttpError(403, OWNER_POWERS_ONLY);
  return user as SignedIn & { role: "superadmin" };
}

/** superadmin passes every check, admin passes admin and below, editor passes editor and viewer, viewer passes viewer
 *  (staff reads). `refusal` replaces the staff refusal for a route whose request isn't a change (round 9, QA S4). An advisor passes nothing here: staff routes ask for "viewer" at least, and the answer says so in
 *  plain words (brief 4); a viewer on a write is told their access is read only (round 5). */
export async function requireRole(req: Request, needed: Role, refusal?: string): Promise<SignedIn> {
  const user = await verifyUser(req);
  if (!user.role) throw noAccessError(user);
  if (!hasRole(user.role, needed)) {
    if (user.role === "advisor") throw new HttpError(403, ADVISOR_NOT_STAFF);
    // round 9 (QA S4): a route that isn't a change says what it is ("Only a super admin can download the access
    // review."), for a viewer too, instead of "manage access" or "read only"
    if (refusal) throw new HttpError(403, refusal);
    if (user.role === "viewer") throw new HttpError(403, STAFF_READ_ONLY);
    throw new HttpError(403, needed === "superadmin" ? "Only a super admin can manage access." : "Only an admin can do this.");
  }
  return user as SignedIn;
}

/** Round 10 (F2): the platform operator's own routes (Monitor, stream O). The operator only (403 for everyone else, the
 *  App owner included), from an allowed network when MONITOR_ALLOWED_IPS is set (403), with a sign-in at most `freshS`
 *  old (401 reauth_required: the page asks for a fresh Google sign-in). No read beyond verifyUser's. */
export async function requireOperator(req: Request, { freshS = OPERATOR_FRESH_S }: { freshS?: number } = {}): Promise<SignedIn & { role: "superadmin"; operator: true }> {
  const user = await verifyUser(req);
  if (!user.role) throw noAccessError(user);
  if (user.role === "advisor") throw new HttpError(403, ADVISOR_NOT_STAFF);
  if (user.operator !== true) throw new HttpError(403, OPERATOR_ONLY);
  if (!monitorIpAllowed(currentRequest()?.ip ?? null)) throw new HttpError(403, OPERATOR_NETWORK_REFUSED);
  requireFreshSignIn(user.authTime, freshS);
  return user as SignedIn & { role: "superadmin"; operator: true };
}

/** Every download and export (round 5 §2): 403 with one plain sentence when the caller's "Allow download/export" is off. */
export function requireDownload(user: User): void {
  if (!permissionsOfUser(user).canDownload) throw new HttpError(403, DOWNLOAD_REFUSAL);
}

/** The advisor routes: role "advisor" with an active grant. Staff are sent to their own pages (their view already
 *  covers every program); an expired advisor gets the date; anyone else the plain "no access". */
export async function requireAdvisor(req: Request): Promise<SignedInAdvisor> {
  const user = await verifyUser(req);
  if (user.role === "advisor" && user.advisor) return user as SignedInAdvisor;
  if (isStaffRole(user.role)) throw new HttpError(403, "Staff accounts use the regular pages; the advisor view is for program advisors.");
  throw noAccessError(user);
}

/** Verified email with any staff role, read-only viewers included (staff reads). Writes ask requireRole(req, "editor"). */
export const requireUser = (req: Request) => requireRole(req, "viewer");

/**
 * Signs a person out everywhere once their access is removed or lowered (staff remove, advisor remove, any staff
 * downgrade): Firebase revokes their refresh tokens, so an open tab can't get a new ID token, and verifyUser's
 * checkRevoked answers 401 to every ID token from before now, /api/me included. Called after the access change has
 * committed, and never throws: the row is already gone or lowered (every request re-reads it), so a failed revoke is
 * logged, never a failed removal. Someone who never signed in has no Firebase account, so there is nothing to revoke.
 * One append-only access_log entry records the outcome; an advisor's carries the workspace, so its admins see it.
 */
export async function revokeSessions(
  actor: User,
  email: string,
  entry: { reason: NonNullable<AccessLogEntry["reason"]>; role: Role | null; previousRole: Role | null; workspaceId?: string },
): Promise<void> {
  const result = await revokeByUid(null, email);
  const { workspaceId, ...roles } = entry; // only an advisor's entry has a workspace (no undefined in a write)
  try {
    await adminDb()
      .collection("access_log")
      .doc()
      .create({
        ...(workspaceId ? { workspaceId } : {}),
        ts: FieldValue.serverTimestamp(),
        actor: actor.email,
        action: "sessions_revoked",
        email,
        ...roles,
        result,
      });
  } catch (err) {
    logError(err);
  }
  await recordRevoke(actorOf(actor), email, result, { reason: entry.reason });
}

/** The Firebase side of a revoke: by uid, or by address when the uid isn't known. Never throws. */
async function revokeByUid(uid: string | null, email: string): Promise<NonNullable<AccessLogEntry["result"]>> {
  try {
    const auth = adminAuthLookup();
    await auth.revokeRefreshTokens(uid ?? (await auth.getUserByEmail(email)).uid);
    return "revoked";
  } catch (err) {
    const result = (err as { code?: unknown } | null)?.code === "auth/user-not-found" ? "no user" : "failed";
    if (result === "failed") logError(err);
    return result;
  }
}

/** The chain's `auth.sessions_revoked` entry (round 6 §3.1): the ONLY best-effort entry, written after the change
 *  that caused the revoke was committed with its own entry. A failed write is logged, never fatal. */
async function recordRevoke(actor: AuditActor, email: string, result: NonNullable<AccessLogEntry["result"]>, details: Record<string, unknown>): Promise<void> {
  try {
    await appendAuditNow(actor, { type: "auth.sessions_revoked", target: { email }, details: { ...details, result } });
  } catch (err) {
    logError(err);
  }
}

/** Round 6: sign a person out everywhere by uid (the former owner after a transfer, "Sign out everywhere" on the
 *  Access page). Records the outcome in the chain; never throws. */
export async function revokeSessionsByUid(uid: string | null, email: string, details: Record<string, unknown>, actor: AuditActor = SYSTEM_ACTOR): Promise<NonNullable<AccessLogEntry["result"]>> {
  const result = await revokeByUid(uid, email);
  await recordRevoke(actor, email, result, details);
  return result;
}

// ---------- term guard ----------
/** 409 on a final or archived term. */
export function assertWritable(term: { status: string }): void {
  if (term.status === "final" || term.status === "archived") {
    throw new HttpError(409, `This term is ${term.status}; it can't be changed.`);
  }
}

export { dataModeOf };

/** A term document as a Term, its data mode one this build knows (round 9, QA D4: a missing or unknown mode reads as
 *  "real", so the pages draw no stamp and the files carry no prefix). Every term read goes through this. */
export function termOf(snap: DocumentSnapshot): Term {
  const term = fromSnap<Term>(snap);
  // Legacy exemptions had no account provenance. Keep them out of current term reads.
  delete term.exemptRules;
  delete term.approvedExemptionRules;
  return { ...term, dataMode: dataModeOf(term.dataMode) };
}

/** 404 when missing or deleted (a deleted term is not found). */
export function liveTerm(snap: DocumentSnapshot): Term {
  if (!snap.exists || snap.get("status") === "deleted") throw new HttpError(404, "Term not found.");
  return termOf(snap);
}

/** `allowDeleted` (super admin reads only): a soft-deleted term is still found, so its audit log stays readable. */
export async function requireTerm(termId: string, { forWrite = false, allowDeleted = false } = {}): Promise<Term> {
  const snap = await adminDb().collection("terms").doc(checkId(termId, "term id")).get();
  const term = allowDeleted && snap.exists ? termOf(snap) : liveTerm(snap);
  if (forWrite) assertWritable(term);
  return term;
}

/** Same as requireTerm, then 404 unless the caller is a member of the term's workspace (the platform operator is one of
 *  every workspace, round 10). A read-only staff member (viewer, round 5) passes reads only: `forWrite` (the term must
 *  also be open) or `edit` (a change that is allowed on a final term, like Undo final) needs edit rights, which every
 *  write route has also asked requireRole for. */
export async function requireTermAccess(
  user: User,
  termId: string,
  { forWrite = false, edit = false, allowDeleted = false } = {},
): Promise<Term> {
  if ((forWrite || edit) && !permissionsOfUser(user).canEdit) throw new HttpError(403, STAFF_READ_ONLY);
  const term = await requireTerm(termId, { forWrite, allowDeleted });
  const ws = term.workspaceId;
  if (!ws) throw new HttpError(404, "Term not found.");
  // round 10 (F2): the platform operator is an admin of every workspace (no membership read); round 10 stream O: its
  // views are noted in the activity record, once per term per hour (operator-views.ts)
  if (user.operator === true && user.role === "superadmin") {
    noteOperatorTermView(user, term.id);
    return term;
  }
  // PR Q: a granting membership is remembered up to AUTH_CACHE_MS (see forgetMembership)
  const auth = authCache();
  const members = auth.members;
  const key = memberKey(ws, user.email);
  const cached = fresh(members, key, user.authTime);
  const asOf = forgottenAt(auth.membersForgotten, user.email);
  const role = cached ?? (await adminDb().collection("workspaces").doc(ws).collection("members").doc(user.email).get()).get("role");
  if (role !== "owner" && role !== "admin" && role !== "editor") throw new HttpError(404, "Term not found.");
  // only a real read starts the minute: re-keeping a cached answer would push it out on every request, so an active
  // tab removed elsewhere would keep access for as long as it kept calling (review of 9c1b563). 2026-11-19 (review of
  // #142): and not when the person's memberships were forgotten while this read was on its way (forgottenAt)
  if (cached === undefined && forgottenAt(auth.membersForgotten, user.email) === asOf) keep(members, key, role, user.authTime);
  return term;
}
