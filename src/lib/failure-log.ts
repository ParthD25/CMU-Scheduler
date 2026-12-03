// Server only (2026-11-09). The owner's failure log: failure_log/{id}, one doc per failure a person met (or a run of
// the same one), for Records › Logs (the App owner, co-owners and the platform operator only). Failures and system
// issues only, never the activity record (audit_chain, access_log, terms/*/audit, History).
//   - Areas: ask (a model call that failed, and how Ask carried on), engine (the engine's 500, 502, 504 or time limit as
//     a tab saw it, and a 5xx of the runs routes), upload and drive (a tab's Convert, an unreadable workbook, a Drive
//     import, and a 5xx of the datasets routes), files (a 5xx of the files routes, and each filing gap, by its id only:
//     the gap itself is on Files), auth (a denied sign-in on the full /api/me, and every 403 a route answers: a reason
//     code only), database (the daily quota's and the busy 503s, and a busy transaction the retry saved), api (any
//     other route's 5xx) and client (a tab's uncaught error, or a crash the error boundaries caught).
//   - Kept: the time of the first and the latest, how many, the area, a code, the status, the message scrubbed
//     (error-log.ts scrub: no quoted text, no address, no token with a digit), the route as its pattern, the request id,
//     who (a staff user's address and role; for an advisor, and for someone without access, only the domain of the
//     address: an advisor isn't staff, and someone without access may be a student or a stranger; for the platform
//     operator only the role, its address stays a server setting; for the database's entries nobody, as they are one
//     per kind whoever met it), the workspace and term ids (never for someone without a role: a term id they typed is
//     theirs, not one on file), how the app carried on (recovered), and the resolved state. Never a request body, a
//     query string, a token, a key or a student's details. termName is looked up when the log is read.
//   - Coalesced: the same person, area, code and term (the database's: the area and code only) within 10 minutes of
//     the latest entry adds to its count and lastAt (a resolved one gets a new entry). In memory first, then written
//     after the answer (afterAnswer): a kind at most once a minute per instance (the database's once per 10 minutes),
//     what comes between is counted and carried by its next write. 2026-11-19 (review of #136): that next write no
//     longer waits for another failure. Once a waiting kind is due, any answer of this instance schedules it
//     (flushFailuresIfDue, called by firebaseAdmin.route).
//   - Cost (the Spark quota is shared with the app): at most 150 writes per instance per Pacific day, of which a tab's
//     reports may take 50 and the auth refusals 40; at most 10 per answer; a write is 1 doc write, plus 1 read when it
//     adds to an earlier entry. Each write has 5 seconds and the whole flush 8 (an Ask answer has 30 in all): a late
//     write pauses the log (10 minutes, doubling up to 4 hours), one the quota refuses stops it until the Pacific day
//     rolls over. What waits stays in memory, at most 1,000 kinds: when that is full, what can't be written today
//     (a used-up share) goes first, then, for a server's failure, the oldest refusal or tab's report.
//   - Retention: 90 days, kept by the app itself (2026-11-10, owner's decision: no Firestore TTL policy, which needs
//     billing on). At most once an hour per instance, after a write or when an owner opens the Logs, the app deletes up
//     to 50 docs older than 90 days, then, past FAILURE_MAX_DOCS (5,000, counted with count()), the oldest resolved
//     ones and then the oldest. Reads show only the last 90 days, so an entry waiting for the prune is never shown.
//   - Never throws and never delays an answer: logFailure only counts in memory.
// This is the ONLY file that writes failure_log/.
import { createHash } from "node:crypto";
import { FieldValue, Timestamp, type DocumentSnapshot, type Query } from "firebase-admin/firestore";
import { afterAnswer } from "./after-answer";
import { pacificDay } from "./audit-chain";
import { serverNow } from "./clock";
import { csvText, type CsvValue } from "./csv";
import { cleanName, clientName, engineWords, quietKind, routePattern, scrub } from "./error-log";
import { AREA_LABELS, codeWords, isFailureArea, isRecovered, recoveredWords, roleWords, userWords } from "./failure-text";
import { adminDb, HttpError, logError } from "./firebaseAdmin";
import { currentRequest } from "./request-context";
import { whenWithYear } from "./time-text";
import type {
  AskFailureReason,
  ErrorReportBody,
  FailureArea,
  FailureEntry,
  FailureList,
  FailureLogStatsView,
  FailureRecovered,
  FailureResolveAnswer,
  FailureResolvedFilter,
} from "./types";

export const FAILURE_LOG = "failure_log";
export const FAILURE_RETENTION_DAYS = 90;
const DAY_MS = 86_400_000;
export const FAILURE_RETENTION_MS = FAILURE_RETENTION_DAYS * DAY_MS;
/** Repeats within this long of the latest entry add to it. */
export const FAILURE_COALESCE_MS = 10 * 60_000;
/** A kind is written at most once per this long per instance (the database's: FAILURE_DATABASE_GAP_MS). */
export const FAILURE_KEY_GAP_MS = 60_000;
export const FAILURE_DATABASE_GAP_MS = 10 * 60_000;
export const FAILURE_WRITES_PER_DAY = 150;
export const FAILURE_REPORT_WRITES_PER_DAY = 50;
export const FAILURE_AUTH_WRITES_PER_DAY = 40;
export const FAILURE_WRITES_PER_ANSWER = 10;
export const FAILURE_WRITE_DEADLINE_MS = 5_000;
/** The whole flush after one answer (its writes and the prune): the Ask routes have 30 s in all, the model's call
 *  included, so the log never holds after() past this. */
export const FAILURE_FLUSH_BUDGET_MS = 8_000;
export const FAILURE_PAUSE_MS = 10 * 60_000;
export const FAILURE_PAUSE_MAX_MS = 4 * 60 * 60_000;
export const FAILURE_MAX_DOCS = 5_000;
export const FAILURE_PRUNE_EVERY_MS = 60 * 60_000;
export const FAILURE_PRUNE_BATCH = 50;
/** A page of the Logs, and the most an export or a "resolve the filtered set" touches in one call. */
export const FAILURE_PAGE = 50;
export const FAILURE_EXPORT_MAX = 2_000;
export const FAILURE_RESOLVE_MAX = 200;
/** Kinds held in memory per instance (written ones with nothing new are let go first; exported for tests). */
export const FAILURE_PENDING_MAX = 1_000;
const CODE_RE = /^[a-z][a-z0-9_]{0,39}$/;
const ID_RE = /^[A-Za-z0-9]{1,64}$/;
const REF_RE = /^[\w:.-]{1,120}$/;
const EMAIL_RE = /^[^@\s"<>]{1,64}@[a-z0-9.-]{1,190}$/;

// ---------- who ----------
/** Who met a failure, as a route knows it (a User) or the request context does (verifyUser fills it). */
export interface FailureUser {
  email?: string | null;
  role?: string | null;
  owner?: boolean;
  coOwner?: boolean;
  operator?: boolean;
}

const STAFF_ROLES = new Set(["superadmin", "admin", "editor", "viewer"]);
/** The roles kept without a term or workspace: someone without access, or not signed in. */
const NO_TERM_ROLES = new Set(["none", "unknown"]);

/** What is kept of a person (pure, tested in node): a staff user's address and role; for an advisor the domain and
 *  the role (an advisor isn't staff, and only staff addresses are kept); for someone without access only the domain;
 *  for the platform operator only the role. */
export function keptWho(u: FailureUser | null | undefined): { email: string | null; domain: string | null; role: string } {
  if (!u) return { email: null, domain: null, role: "unknown" };
  const address = typeof u.email === "string" ? u.email.trim().toLowerCase() : "";
  const valid = EMAIL_RE.test(address);
  if (u.operator === true) return { email: null, domain: null, role: "operator" };
  const domain = valid ? address.split("@")[1].slice(0, 120) : null;
  if (u.role === "advisor") return { email: null, domain, role: "advisor" };
  const role = typeof u.role === "string" && STAFF_ROLES.has(u.role) ? u.role : null;
  if (!role) return { email: null, domain, role: "none" };
  const label = u.owner === true ? "owner" : u.coOwner === true ? "co-owner" : role;
  return { email: valid ? address : null, domain: null, role: label };
}

// ---------- in memory, per instance ----------
interface Kept {
  area: FailureArea;
  code: string;
  status: number | null;
  message: string;
  route: string | null;
  ref: string | null;
  email: string | null;
  domain: string | null;
  role: string;
  workspaceId: string | null;
  termId: string | null;
  recovered: FailureRecovered | null;
}
interface Pending extends Kept {
  key: string;
  /** Counted since the last write, and when the first and the latest of those were. */
  count: number;
  firstAt: number;
  lastAt: number;
  /** A tab's report (POST /api/errors): counted against FAILURE_REPORT_WRITES_PER_DAY. */
  report: boolean;
  /** The entry the last write made or added to, and the latest time written into it. */
  docId: string | null;
  docLastAt: number | null;
  writtenAt: number | null;
  writing: boolean;
}

/** types.ts FailureLogStatsView: stoppedForToday (the quota refused a write: nothing more until the Pacific day rolls
 *  over), pausedUntil (writes were late: none until then, ISO; else null). */
export type FailureLogStats = FailureLogStatsView;

interface State {
  /** Tests only (forgetFailureLog({ off: true })): nothing is counted. */
  off: boolean;
  pending: Map<string, Pending>;
  queuedAt: number | null;
  day: string;
  writesToday: number;
  reportWritesToday: number;
  authWritesToday: number;
  pausedUntil: number;
  pauseMs: number;
  prunedAt: number;
  stats: Omit<FailureLogStats, "writesToday" | "waiting" | "stoppedForToday" | "pausedUntil">;
  /** The Pacific day the quota refused a write on (stopForToday). */
  stoppedDay: string | null;
  /** The nav's count, kept a minute (null: none yet). */
  weekCount: { at: number; n: number | null } | null;
  termNames: Map<string, { at: number; name: string | null }>;
}
const fresh = (): State => ({
  off: false,
  pending: new Map(),
  queuedAt: null,
  day: "",
  writesToday: 0,
  reportWritesToday: 0,
  authWritesToday: 0,
  pausedUntil: 0,
  pauseMs: 0,
  prunedAt: 0,
  stoppedDay: null,
  stats: { since: new Date(serverNow()).toISOString(), recorded: 0, written: 0, failed: 0, pruned: 0, dropped: 0 },
  weekCount: null,
  termNames: new Map(),
});
// on globalThis, so every instance of this module (a dev reload evaluates it again) shares one log
const STATE_KEY = Symbol.for("scheduler.failureLog");
const state = (): State => ((globalThis as Record<symbol, State | undefined>)[STATE_KEY] ??= fresh());

/** Forget this instance's counts, waits and limits (tests). `off`: count nothing until the next forget, for the tests
 *  of another log that count what runs after an answer (error-log.test.mjs). */
export const forgetFailureLog = ({ off = false }: { off?: boolean } = {}): void => {
  (globalThis as Record<symbol, State | undefined>)[STATE_KEY] = { ...fresh(), off };
};

export function failureLogStats(): FailureLogStats {
  const s = state();
  const now = serverNow();
  const today = s.day === pacificDay(now);
  const waiting = [...s.pending.values()].reduce((n, e) => n + e.count, 0);
  return {
    ...s.stats,
    writesToday: today ? s.writesToday : 0,
    waiting,
    stoppedForToday: today && s.stoppedDay === s.day,
    pausedUntil: now < s.pausedUntil ? new Date(s.pausedUntil).toISOString() : null,
  };
}

const gapOf = (e: Pick<Pending, "area">): number => (e.area === "database" ? FAILURE_DATABASE_GAP_MS : FAILURE_KEY_GAP_MS);
const isDue = (e: Pending, now: number): boolean => e.count > 0 && !e.writing && (e.writtenAt === null || now - e.writtenAt >= gapOf(e));

function writesLeft(s: State, now: number): number {
  const day = pacificDay(now);
  if (s.day !== day) {
    s.day = day;
    s.writesToday = 0;
    s.reportWritesToday = 0;
    s.authWritesToday = 0;
  }
  if (now < s.pausedUntil) return 0;
  return FAILURE_WRITES_PER_DAY - s.writesToday;
}
/** The kind's share of today's writes (a tab's reports', the refusals') is used up (writesLeft has rolled the day). */
const shareFull = (s: State, e: Pick<Pending, "report" | "area">): boolean =>
  (e.report && s.reportWritesToday >= FAILURE_REPORT_WRITES_PER_DAY) || (e.area === "auth" && s.authWritesToday >= FAILURE_AUTH_WRITES_PER_DAY);
const mayWrite = (s: State, e: Pending, now: number): boolean => writesLeft(s, now) > 0 && !shareFull(s, e);
/** A refusal or a tab's report: what gives way to a server's failure when memory is full. */
const lowPriority = (e: Pick<Pending, "report" | "area">): boolean => e.report || e.area === "auth";

/** Room for one more kind (FAILURE_PENDING_MAX): first the written kinds with nothing new go; then the oldest kind
 *  that can't be written today (its share is used up); then, for a newcomer that isn't itself a refusal or a report,
 *  the oldest refusal or report. The one let go has its count dropped. False: no room, and the newcomer is dropped.
 *  Without this, a flood of refusals (each a kind of its own) would hold every place, and a server's 500 the same
 *  day would never be kept. */
function makeRoom(s: State, incoming: Pick<Pending, "report" | "area">, now: number): boolean {
  if (s.pending.size < FAILURE_PENDING_MAX) return true;
  for (const [id, p] of s.pending) if (p.count === 0 && !p.writing) s.pending.delete(id);
  if (s.pending.size < FAILURE_PENDING_MAX) return true;
  writesLeft(s, now); // the day's shares, rolled over if the day has
  let victim: Pending | null = null;
  let victimFull = false;
  for (const p of s.pending.values()) {
    if (p.writing) continue;
    const full = shareFull(s, p);
    if (!full && (lowPriority(incoming) || !lowPriority(p))) continue;
    if (!victim || (full && !victimFull) || (full === victimFull && p.lastAt < victim.lastAt)) {
      victim = p;
      victimFull = full;
    }
  }
  if (!victim) return false;
  s.stats.dropped += victim.count;
  s.pending.delete(victim.key);
  return true;
}

/** 16 hex of sha256 over the area, the code, the person and the term (the database's: the area and code only, so a
 *  busy database is one entry per kind whoever met it). Without an address, the person is the role at the domain. */
export function failureFingerprint(k: Pick<Kept, "area" | "code" | "email" | "domain" | "role" | "termId">): string {
  const who = k.area === "database" ? "" : (k.email ?? (k.domain ? `${k.role}@${k.domain}` : k.role));
  const term = k.area === "database" ? "" : (k.termId ?? "");
  return createHash("sha256").update(JSON.stringify([k.area, k.code, who, term])).digest("hex").slice(0, 16);
}

export interface FailureInput {
  /** A short code, lower case ("http_500", "timeout"); anything else is kept as "other". */
  code: string;
  status?: number | null;
  /** Plain words; scrubbed before it is kept. Without one, an Error's name and message (scrubbed). */
  message?: string | null;
  err?: unknown;
  /** Who met it; without one, the request's own (verifyUser filled it). */
  user?: FailureUser | null;
  workspaceId?: string | null;
  termId?: string | null;
  recovered?: FailureRecovered | null;
  /** A path or a pattern (made a pattern here); without one, the request's own. */
  route?: string | null;
  /** The request id; without one, the request's own. */
  ref?: string | null;
}

const idOrNull = (v: unknown): string | null => (typeof v === "string" && ID_RE.test(v) ? v : null);

/** Who a database entry names: nobody. It is one entry per kind whoever met it, so the first caller's address would
 *  read as if that one person had met them all. */
const DATABASE_WHO = { email: null, domain: null, role: "anyone" } as const;

/** What a failure keeps (pure but for the request context, tested in node): every field bounded and scrubbed. */
export function keptOf(area: FailureArea, o: FailureInput): Kept {
  const ctx = currentRequest();
  const shared = area === "database";
  const who = shared ? DATABASE_WHO : keptWho(o.user ?? ctx?.who ?? null);
  // a term (and workspace) only for someone with a role (staff, advisor, operator): a stranger's path names whatever id they typed (each a
  // kind of its own, and a read when the Logs look its name up), and a database entry is nobody's
  const scoped = !shared && !NO_TERM_ROLES.has(who.role);
  const err = o.err;
  const errText = err instanceof Error ? `${cleanName(err.name || err.constructor?.name)}: ${err.message}` : "";
  const status = typeof o.status === "number" && Number.isInteger(o.status) && o.status >= 0 && o.status <= 999 ? o.status : null;
  const route = typeof o.route === "string" && o.route ? routePattern(o.route) : ctx?.route ? routePattern(ctx.route) : null;
  const ref = typeof o.ref === "string" ? o.ref : (ctx?.requestId ?? null);
  return {
    area,
    code: typeof o.code === "string" && CODE_RE.test(o.code) ? o.code : "other",
    status,
    message: scrub(typeof o.message === "string" && o.message ? o.message : errText),
    route,
    ref: ref && REF_RE.test(ref) ? ref : null,
    ...who,
    workspaceId: scoped ? idOrNull(o.workspaceId) : null,
    termId: scoped ? idOrNull(o.termId) : null,
    recovered: isRecovered(o.recovered) ? o.recovered : null,
  };
}

/** Count one failure (or `times` of the same one, a tab's "3 files failed"); when it is due and today's writes are not
 *  used up, a write of everything due is scheduled after the answer. Never throws, never waits. */
export function logFailure(area: FailureArea, o: FailureInput, opts: { report?: boolean; times?: number } = {}): void {
  try {
    const s = state();
    if (s.off || !isFailureArea(area)) return;
    const now = serverNow();
    const k = keptOf(area, o);
    const key = failureFingerprint(k);
    let e = s.pending.get(key);
    if (!e) {
      if (!makeRoom(s, { report: opts.report === true, area }, now)) {
        s.stats.dropped += 1;
        return;
      }
      e = { ...k, key, count: 0, firstAt: now, lastAt: now, report: opts.report === true, docId: null, docLastAt: null, writtenAt: null, writing: false };
      s.pending.set(key, e);
    }
    if (e.count === 0) e.firstAt = now;
    e.count += Math.max(1, Math.min(50, Math.floor(opts.times ?? 1)));
    e.lastAt = now;
    // the latest one's details: its status, words, request, workspace and how it ended
    Object.assign(e, { status: k.status, message: k.message, route: k.route, ref: k.ref, workspaceId: k.workspaceId ?? e.workspaceId, recovered: k.recovered });
    s.stats.recorded += 1;
    const queued = s.queuedAt !== null && now - s.queuedAt < 60_000;
    if (!queued && isDue(e, now) && mayWrite(s, e, now)) {
      s.queuedAt = now;
      afterAnswer(writeDue);
    }
  } catch {
    // the failure log never breaks an answer
  }
}

/** firebaseAdmin.route, after every answer (2026-11-19, review of #136): what was counted between a kind's writes
 *  waited for that kind's next failure, so a burst and then nothing stayed under-counted until the instance went.
 *  When a waiting kind is due and may be written, the same write is scheduled after this answer. In memory only (no
 *  read), and at most one flush is queued a minute, as in logFailure. Never throws, never waits. */
export function flushFailuresIfDue(): void {
  try {
    const s = state();
    if (s.off || s.pending.size === 0) return;
    const now = serverNow();
    if (s.queuedAt !== null && now - s.queuedAt < 60_000) return;
    let left: number | null = null;
    for (const e of s.pending.values()) {
      if (!isDue(e, now)) continue;
      left ??= writesLeft(s, now); // once per answer, and only when something waits
      if (left <= 0) return; // paused, stopped for today or used up: nothing may be written
      if (shareFull(s, e)) continue;
      s.queuedAt = now;
      afterAnswer(writeDue);
      return;
    }
  } catch {
    // the failure log never breaks an answer
  }
}

/** After an answer: every due kind, at most FAILURE_WRITES_PER_ANSWER and today's writes left; then, at most once an
 *  hour, the retention prune; all within FAILURE_FLUSH_BUDGET_MS (what is left waits for a later answer). Never
 *  throws. */
async function writeDue(): Promise<void> {
  const s = state();
  s.queuedAt = null;
  const now = serverNow();
  const flush = timer(FAILURE_FLUSH_BUDGET_MS);
  try {
    // only kinds that may take a write: a full share (the reports', the refusals') never crowds out the others
    const due = [...s.pending.values()].filter((e) => isDue(e, now) && mayWrite(s, e, now)).slice(0, FAILURE_WRITES_PER_ANSWER);
    let wrote = 0;
    for (const e of due) {
      if (!isDue(e, now)) continue;
      if (writesLeft(s, now) <= 0) break;
      if (!mayWrite(s, e, now)) continue;
      s.writesToday += 1;
      if (e.report) s.reportWritesToday += 1;
      if (e.area === "auth") s.authWritesToday += 1;
      wrote += 1;
      if ((await writeOne(s, e, now, flush.late)) !== "done") break;
    }
    if (wrote && !flush.over() && now - s.prunedAt >= FAILURE_PRUNE_EVERY_MS && writesLeft(s, now) > 0) {
      s.prunedAt = now;
      await withDeadline(s, pruneFailureLog(now).then((n) => void (s.stats.pruned += n)), flush.late);
    }
  } catch (err) {
    logError(err);
  } finally {
    flush.clear();
  }
}

/** A timer as a promise ("late" after `ms`), whether it has fired, and its clear. */
function timer(ms: number): { late: Promise<"late">; over: () => boolean; clear: () => void } {
  let fired = false;
  let handle: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    handle = setTimeout(() => {
      fired = true;
      resolve("late");
    }, ms);
  });
  return { late, over: () => fired, clear: () => clearTimeout(handle) };
}

function stopForToday(s: State): void {
  writesLeft(s, serverNow());
  s.writesToday = FAILURE_WRITES_PER_DAY;
  s.stoppedDay = s.day;
}
function pauseWrites(s: State): void {
  s.pauseMs = s.pauseMs ? Math.min(s.pauseMs * 2, FAILURE_PAUSE_MAX_MS) : FAILURE_PAUSE_MS;
  s.pausedUntil = serverNow() + s.pauseMs;
}

/** Wait for `work` at most FAILURE_WRITE_DEADLINE_MS (the SDK retries a commit on the quota for minutes, which would
 *  hold the answer's after() open) and no longer than the flush's budget (`flushLate`). A write past its 5 s pauses
 *  the log and a quota refusal stops it for the day; the budget running out pauses nothing (each write was in time,
 *  and what is left waits). "done" when the work settled in time. 2026-11-19 (review of #136): only work that landed
 *  in time lifts a pause. Before, a write landing after its deadline cleared the pause that deadline had just set, so
 *  with a slow database the pause never held and never doubled. */
async function withDeadline(s: State, work: Promise<unknown>, flushLate: Promise<"late">): Promise<"done" | "late" | "budget"> {
  let landed = false;
  const settled = work.then(
    () => {
      landed = true;
    },
    (err: unknown) => {
      // the quota's own error, or the ChainError a transaction's fail-fast makes of it (firebaseAdmin failFastOnQuota)
      if (quietKind(err) === "quota") stopForToday(s);
      logError(err);
    },
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), FAILURE_WRITE_DEADLINE_MS);
  });
  try {
    const first = await Promise.race([settled.then(() => "done" as const), late, flushLate.then(() => "budget" as const)]);
    if (first === "late") pauseWrites(s);
    else if (first === "done" && landed) {
      s.pauseMs = 0;
      s.pausedUntil = 0;
    }
    return first;
  } finally {
    clearTimeout(timer);
  }
}

interface Take extends Kept {
  count: number;
  firstAt: number;
  lastAt: number;
}

async function writeOne(s: State, e: Pending, now: number, flushLate: Promise<"late">): Promise<"done" | "late" | "budget"> {
  const take: Take = { ...pick(e), count: e.count, firstAt: e.firstAt, lastAt: e.lastAt };
  e.count = 0;
  e.writing = true;
  e.writtenAt = now;
  // the write settles in its own time, past the deadline too: the kind stays "writing" until then and gets its count
  // back only if the write fails, so a commit landing late is never counted twice
  const write = upsert(e, take)
    .then(
      (id) => {
        s.stats.written += 1;
        e.docId = id;
        e.docLastAt = take.lastAt;
      },
      (err: unknown) => {
        e.count += take.count;
        e.firstAt = Math.min(e.firstAt, take.firstAt);
        s.stats.failed += 1;
        throw err;
      },
    )
    .finally(() => {
      e.writing = false;
    });
  return withDeadline(s, write, flushLate);
}

const pick = (e: Pending): Kept => ({
  area: e.area,
  code: e.code,
  status: e.status,
  message: e.message,
  route: e.route,
  ref: e.ref,
  email: e.email,
  domain: e.domain,
  role: e.role,
  workspaceId: e.workspaceId,
  termId: e.termId,
  recovered: e.recovered,
});

/** The doc a new entry is (every field present: the reads and the queries rely on it). */
export function failureDoc(k: Kept, at: number, lastAt: number, count: number, fingerprint: string): Record<string, unknown> {
  return {
    at: Timestamp.fromMillis(at),
    lastAt: Timestamp.fromMillis(lastAt),
    count,
    ...k,
    resolved: false,
    resolvedAt: null,
    resolvedBy: null,
    fingerprint,
  };
}

/** Adds to the entry the last write made when that one's latest is within 10 minutes and it isn't resolved (1 read,
 *  1 write); else a new entry (1 write). The entry's id. 2026-11-19 (review of #136): the read, the resolved check
 *  and the increment are one transaction, so a Mark resolved that lands between them is seen: the entry keeps the
 *  owner's mark and its count, and the repeat gets a new entry (as one that is gone does). */
async function upsert(e: Pending, take: Take): Promise<string> {
  const db = adminDb();
  const col = db.collection(FAILURE_LOG);
  if (e.docId && e.docLastAt !== null && take.firstAt - e.docLastAt < FAILURE_COALESCE_MS) {
    const ref = col.doc(e.docId);
    const added = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.get("resolved") === true) return false;
      tx.update(ref, {
        count: FieldValue.increment(take.count),
        lastAt: Timestamp.fromMillis(take.lastAt),
        status: take.status,
        message: take.message,
        route: take.route,
        ref: take.ref,
        recovered: take.recovered,
      });
      return true;
    });
    if (added) return e.docId;
  }
  const ref = col.doc();
  const { count, firstAt, lastAt, ...kept } = take;
  await ref.create(failureDoc(kept, firstAt, lastAt, count, e.key));
  return ref.id;
}

/** The retention (after a write or an owner's read, at most once an hour per instance; exported for tests): up to
 *  FAILURE_PRUNE_BATCH docs older than 90 days, then, past FAILURE_MAX_DOCS, the oldest resolved and then the oldest,
 *  within the same batch. The number deleted. The app is the only thing that deletes entries (no TTL policy). */
export async function pruneFailureLog(now = serverNow()): Promise<number> {
  const db = adminDb();
  const col = db.collection(FAILURE_LOG);
  let left = FAILURE_PRUNE_BATCH;
  let deleted = 0;
  const drop = async (q: Query) => {
    if (left <= 0) return;
    const snap = await q.limit(left).get();
    if (snap.empty) return;
    const batch = db.batch();
    for (const d of snap.docs) batch.delete(d.ref);
    await batch.commit();
    left -= snap.size;
    deleted += snap.size;
  };
  await drop(col.where("at", "<", Timestamp.fromMillis(now - FAILURE_RETENTION_MS)).orderBy("at"));
  if (left > 0) {
    const over = (await col.count().get()).data().count - FAILURE_MAX_DOCS;
    if (over > 0) {
      left = Math.min(left, over);
      await drop(col.where("resolved", "==", true).orderBy("at"));
      await drop(col.orderBy("at"));
    }
  }
  return deleted;
}

// ---------- the call sites' helpers ----------
const HTTP_403_CODES: readonly [RegExp, string][] = [
  [/^Only the App owner/, "owner_only"], // the owner's, and OWNER_POWERS_ONLY ("…or a co-owner…")
  [/^Only the platform operator/, "operator_only"],
  [/networks the server allows/, "network_refused"],
  [/^Only a super admin|^Only an admin/, "role_too_low"],
  [/\bRead only\b/i, "read_only"],
  [/^Advisor access covers only/, "advisor_not_staff"],
  [/^Staff accounts use the regular pages/, "advisor_only"],
  [/doesn't include downloads/, "downloads_off"],
  [/came from another site/, "other_site"],
];

/** A 403's reason code (an HttpError's own code, or one read from its fixed sentence); never its words. */
export function refusalCode(err: unknown): string {
  const e = err as { code?: unknown; message?: unknown } | null;
  if (e && typeof e.code === "string" && CODE_RE.test(e.code)) return e.code;
  const text = typeof e?.message === "string" ? e.message : "";
  for (const [re, code] of HTTP_403_CODES) if (re.test(text)) return code;
  return "refused";
}

/** The area a route's 5xx belongs to, by its pattern: the files, runs, datasets and Ask routes have their own. */
export function areaOfRoute(pattern: string): FailureArea {
  if (/\/files(\/|$)/.test(pattern)) return "files";
  if (/\/(runs|engine)(\/|$)/.test(pattern)) return "engine";
  if (/\/datasets(\/|$)/.test(pattern)) return "upload";
  if (/\/ask(\/|$)/.test(pattern)) return "ask";
  return "api";
}

/** firebaseAdmin.route, after every answer: a 5xx (the quota's and the busy ones as "database", the rest by the
 *  route's area) and a 403 (as "auth", the reason code only). `quiet` is error-log's quietKind of the throw. Never
 *  throws. */
export function recordRouteFailure(o: { status: number; threw: boolean; err?: unknown; path: string; termId?: string | null; quiet: "quota" | "busy" | null }): void {
  try {
    const route = routePattern(o.path);
    if (o.status >= 500) {
      if (o.quiet) return logFailure("database", { code: o.quiet, status: o.status, message: o.quiet === "quota" ? "Daily database limit reached." : "The database was busy, so nothing was changed.", route, termId: o.termId });
      const err = o.threw ? o.err : undefined;
      return logFailure(areaOfRoute(route), { code: `http_${o.status}`, status: o.status, err, route, termId: o.termId });
    }
    if (o.status === 403 && o.threw) logFailure("auth", { code: refusalCode(o.err), status: 403, message: "", route, termId: o.termId });
  } catch {
    // never
  }
}

/** withContentionRetry: a transaction the retry rounds saved ("retried and saved"). */
export const noteContentionRescued = (): void => logFailure("database", { code: "contention", message: "The database was busy; the change went through on a retry.", recovered: "retry" });

/** A POST /api/errors report the route accepted (error-log.ts acceptErrorReport checked it), for the signed-in
 *  person: a client error or crash, an engine failure, an Upload or a Drive failure. Never throws. */
export function logReportedFailure(report: ErrorReportBody, user: FailureUser): void {
  try {
    // a report carries no request id of its own worth keeping (ref ""): the tab's request is not the one that failed
    const route = routePattern(report.route);
    const termId = report.termId ?? null;
    if (report.kind === "client") {
      const code = report.crash ? `${report.crash}_crash` : "uncaught_error";
      return logFailure("client", { code, message: `${clientName(report.name)}: ${report.message}`, route, termId, user, ref: "" }, { report: true });
    }
    if (report.kind === "engine") {
      const code = `${report.op}_${report.status === 0 ? "timeout" : report.status}`;
      return logFailure("engine", { code, status: report.status || null, message: engineWords(report.status), route, termId, user, ref: "" }, { report: true });
    }
    logFailure(report.kind, { code: report.code, status: report.status ?? null, message: codeWords(report.code, report.kind), route, termId, user, ref: "" }, { report: true, times: report.count ?? 1 });
  } catch {
    // never
  }
}

// ---------- Ask (the staff and advisor Ask routes call logAskFailure; ask-model.ts names the reason) ----------
/** One Ask model call that failed, and how Ask carried on (recovered: the browser's model took the prompt, the
 *  schedule's own answer stood in, or the person was told in plain words). Never throws. */
export function logAskFailure(o: {
  reason: AskFailureReason;
  status?: number | null;
  recovered?: FailureRecovered | null;
  user?: FailureUser | null;
  termId?: string | null;
  workspaceId?: string | null;
}): void {
  logFailure("ask", { code: o.reason, status: o.status ?? null, message: codeWords(o.reason, "ask"), user: o.user, termId: o.termId, workspaceId: o.workspaceId, recovered: o.recovered ?? null });
}

/** The HTTP status in an Ask failure (ask-health.ts AskApiError's, the AI SDK's APICallError statusCode, a
 *  RetryError's last one), else null. */
export function askFailureStatus(err: unknown): number | null {
  const e = err as { statusCode?: unknown; status?: unknown; lastError?: { statusCode?: unknown } } | null;
  const s = e?.statusCode ?? e?.lastError?.statusCode ?? e?.status;
  return typeof s === "number" && Number.isInteger(s) ? s : null;
}

/** Every AskFailureReason (2026-11-14: no_credit, request_too_large and cut_off added; a test keeps this in step with
 *  ask-health.ts ASK_REASONS). */
export const ASK_REASON_CODES: ReadonlySet<string> = new Set<string>(["no_key", "bad_key", "no_credit", "rate_limited", "timeout", "api_down", "request_too_large", "cut_off", "budget", "other"]);
/** Why an Ask call failed: the reason ask-model.ts named at the call (an AskApiError, code "ask_api"), else the best
 *  that can be read from the error itself. */
export function askFailureReason(err: unknown): AskFailureReason {
  const e = err as { code?: unknown; name?: unknown; message?: unknown; reason?: unknown } | null;
  if (e?.code === "ask_api" && typeof e.reason === "string" && ASK_REASON_CODES.has(e.reason)) return e.reason as AskFailureReason;
  if (e?.code === "ask_budget") return "budget";
  const message = typeof e?.message === "string" ? e.message : "";
  if (message === "Ask is not configured.") return "no_key"; // ask-model.ts ASK_NOT_CONFIGURED (not imported: a cycle)
  const status = askFailureStatus(err);
  if (status === 401 || status === 403) return "bad_key";
  if (status === 429) return "rate_limited";
  if (status === 413) return "request_too_large"; // Groq's "Request too large" (2026-11-14)
  if (status === 400 && /credit balance is too low/i.test(message)) return "no_credit";
  if (e?.name === "TimeoutError" || e?.name === "AbortError" || /timed? ?out|timeout/i.test(message)) return "timeout";
  if ((status !== null && status >= 500) || /fetch failed|ECONNREFUSED|ENOTFOUND|ECONNRESET|network/i.test(message)) return "api_down";
  return "other";
}

// ---------- reading (the owner's routes) ----------
const iso = (v: unknown): string | null => (v instanceof Timestamp ? v.toDate().toISOString() : typeof v === "string" ? v : null);
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

function entryOf(snap: DocumentSnapshot, names: Map<string, string | null>): FailureEntry {
  const d = snap.data() ?? {};
  const termId = strOrNull(d.termId);
  return {
    id: snap.id,
    at: iso(d.at) ?? "",
    lastAt: iso(d.lastAt) ?? iso(d.at) ?? "",
    count: typeof d.count === "number" ? d.count : 1,
    area: isFailureArea(d.area) ? d.area : "api",
    code: typeof d.code === "string" ? d.code : "other",
    status: typeof d.status === "number" ? d.status : null,
    message: typeof d.message === "string" ? d.message : "",
    route: strOrNull(d.route),
    ref: strOrNull(d.ref),
    email: strOrNull(d.email),
    domain: strOrNull(d.domain),
    role: typeof d.role === "string" ? d.role : "unknown",
    workspaceId: strOrNull(d.workspaceId),
    termId,
    termName: termId ? (names.get(termId) ?? null) : null,
    recovered: isRecovered(d.recovered) ? d.recovered : null,
    resolved: d.resolved === true,
    resolvedAt: iso(d.resolvedAt),
    resolvedBy: strOrNull(d.resolvedBy),
  };
}

const TERM_NAME_MS = 10 * 60_000;
/** The terms' names (kept 10 minutes per instance; 1 read each otherwise). A deleted or missing term says so. */
async function termNames(ids: string[]): Promise<Map<string, string | null>> {
  const s = state();
  const now = serverNow();
  const out = new Map<string, string | null>();
  const missing: string[] = [];
  for (const id of new Set(ids)) {
    const hit = s.termNames.get(id);
    if (hit && now - hit.at < TERM_NAME_MS) out.set(id, hit.name);
    else missing.push(id);
  }
  if (missing.length) {
    const db = adminDb();
    const snaps = await db.getAll(...missing.map((id) => db.collection("terms").doc(id)));
    if (s.termNames.size > 2_000) s.termNames.clear();
    for (const snap of snaps) {
      const name = snap.exists ? `${String(snap.get("name") ?? "")}${snap.get("status") === "deleted" ? " (deleted)" : ""}` : "(term no longer on file)";
      s.termNames.set(snap.id, { at: now, name });
      out.set(snap.id, name);
    }
  }
  return out;
}

export interface FailureFilter {
  area: FailureArea | null;
  resolved: FailureResolvedFilter;
}

/** ?area=&resolved= as a filter (400 for one the page never sends). */
export function failureFilterOf(params: URLSearchParams): FailureFilter {
  const area = params.get("area");
  const resolved = params.get("resolved") || "open";
  if (area && !isFailureArea(area)) throw new HttpError(400, "That isn't one of the Logs' areas.");
  if (resolved !== "open" && resolved !== "resolved" && resolved !== "all") throw new HttpError(400, 'resolved must be "open", "resolved" or "all".');
  return { area: area ? (area as FailureArea) : null, resolved };
}

function filtered(f: FailureFilter): Query {
  let q: Query = adminDb().collection(FAILURE_LOG);
  if (f.area) q = q.where("area", "==", f.area);
  if (f.resolved !== "all") q = q.where("resolved", "==", f.resolved === "resolved");
  // the last 90 days only (2026-11-10): an entry past retention that the prune hasn't reached yet is never shown or
  // exported. The composite indexes (area / resolved, at desc) already cover a range on `at`.
  return q.where("at", ">=", Timestamp.fromMillis(serverNow() - FAILURE_RETENTION_MS)).orderBy("at", "desc");
}

/** An owner opening the Logs runs the retention too, after the answer and through the same hourly throttle as a write
 *  (2026-11-10): with no new failures, nothing else would ever prune. Never throws, never delays the page.
 *  2026-11-19 (review of #138): under the write path's guards too. Not while the log is paused, stopped for today or
 *  out of today's writes (writesLeft), and within the same deadline and budget as a write's prune (withDeadline), so a
 *  slow database never holds after() open. */
function pruneAfterRead(): void {
  const s = state();
  const now = serverNow();
  if (now - s.prunedAt < FAILURE_PRUNE_EVERY_MS || writesLeft(s, now) <= 0) return;
  s.prunedAt = now;
  afterAnswer(async () => {
    const flush = timer(FAILURE_FLUSH_BUDGET_MS);
    try {
      await withDeadline(s, pruneFailureLog(now).then((n) => void (s.stats.pruned += n)), flush.late);
    } catch (err) {
      logError(err);
    } finally {
      flush.clear();
    }
  });
}

/** "Show older" asked to go on after an entry that is gone (the 90-day prune or the cap took it). */
export const FAILURE_PAGE_GONE = "The Logs changed since this page was read. Refresh to see the latest.";

/** GET /api/owner/logs: newest first, FAILURE_PAGE at a time (`before`: the last id of the page before; 1 read more).
 *  A `before` no longer on file is a 409: going on from the first page would repeat the rows already shown. */
export async function listFailures(f: FailureFilter, before: string | null): Promise<FailureList> {
  let q = filtered(f);
  if (before) {
    if (!ID_RE.test(before)) throw new HttpError(400, "Invalid page.");
    const cursor = await adminDb().collection(FAILURE_LOG).doc(before).get();
    if (!cursor.exists) throw new HttpError(409, FAILURE_PAGE_GONE);
    q = q.startAfter(cursor);
  }
  const snap = await q.limit(FAILURE_PAGE + 1).get();
  pruneAfterRead(); // 2026-11-19 (review of #138): only once the page was read, so a refused read takes no hourly slot
  const docs = snap.docs.slice(0, FAILURE_PAGE);
  const names = await termNames(docs.flatMap((d) => (typeof d.get("termId") === "string" && d.get("termId") ? [d.get("termId") as string] : [])));
  return { entries: docs.map((d) => entryOf(d, names)), next: snap.size > FAILURE_PAGE ? docs[docs.length - 1].id : null };
}

/** The nav's count: entries not resolved from the last 7 days (1 read per 1,000; kept a minute per instance). Null
 *  when it couldn't be counted. */
export async function unresolvedWeek(): Promise<number | null> {
  const s = state();
  const now = serverNow();
  if (s.weekCount && now - s.weekCount.at < 60_000) return s.weekCount.n;
  let n: number | null = null;
  try {
    const q = adminDb().collection(FAILURE_LOG).where("resolved", "==", false).where("at", ">=", Timestamp.fromMillis(now - 7 * DAY_MS));
    n = (await q.count().get()).data().count;
  } catch (err) {
    logError(err);
  }
  s.weekCount = { at: now, n };
  return n;
}

/** Who resolved it, as the entry keeps it: the address, or "Platform operator" (its address stays a server setting). */
const resolverOf = (user: FailureUser): string => (user.operator === true ? "Platform operator" : String(user.email ?? "").toLowerCase());

/** POST /api/owner/logs/resolve: mark entries resolved (or open again). By ids (at most 200, those on file), or `all`
 *  of a filter's entries not yet in that state, 200 at a time. One batch; no activity-record entry (the Logs are not
 *  the record). */
export async function setFailuresResolved(user: FailureUser, body: Record<string, unknown>): Promise<FailureResolveAnswer> {
  if (typeof body.resolved !== "boolean") throw new HttpError(400, "Say whether the entries are resolved.");
  const resolved = body.resolved;
  const db = adminDb();
  const col = db.collection(FAILURE_LOG);
  let snaps: DocumentSnapshot[];
  let more = false;
  if (body.all === true) {
    const area = body.area ?? null;
    if (area !== null && !isFailureArea(area)) throw new HttpError(400, "That isn't one of the Logs' areas.");
    // the same entries the page and the export show (the last 90 days; PR #138 review, Bugbot): the entries not yet in
    // the asked state, so the count and the "still open" note match what the owner sees
    const got = await filtered({ area: area as FailureArea | null, resolved: resolved ? "open" : "resolved" }).limit(FAILURE_RESOLVE_MAX).get();
    snaps = got.docs;
    more = got.size >= FAILURE_RESOLVE_MAX;
  } else {
    const ids = Array.isArray(body.ids) ? body.ids : null;
    if (!ids || !ids.length || ids.length > FAILURE_RESOLVE_MAX || !ids.every((id) => typeof id === "string" && ID_RE.test(id))) {
      throw new HttpError(400, `Name 1 to ${FAILURE_RESOLVE_MAX} entries.`);
    }
    snaps = (await db.getAll(...[...new Set(ids as string[])].map((id) => col.doc(id)))).filter((d) => d.exists && d.get("resolved") !== resolved);
  }
  if (snaps.length) {
    const batch = db.batch();
    const change = resolved ? { resolved: true, resolvedAt: FieldValue.serverTimestamp(), resolvedBy: resolverOf(user) } : { resolved: false, resolvedAt: null, resolvedBy: null };
    for (const d of snaps) batch.update(d.ref, change);
    await batch.commit();
  }
  state().weekCount = null; // the nav's count on this instance follows at once
  return { changed: snaps.length, more };
}

export const FAILURE_CSV_COLUMNS = [
  "First seen (ET)",
  "Last seen (ET)",
  "Count",
  "User",
  "Role",
  "Area",
  "What failed",
  "Code",
  "Status",
  "Message",
  "Route",
  "Request id",
  "Term",
  "Recovered",
  "Resolved",
  "Resolved by",
  "Resolved at (ET)",
] as const;

/** One entry as a CSV row (csv.ts writes it with the formula guard on every text cell). */
export function failureCsvRow(e: FailureEntry): CsvValue[] {
  return [
    whenWithYear(e.at),
    whenWithYear(e.lastAt),
    e.count,
    userWords(e),
    roleWords(e.role),
    AREA_LABELS[e.area],
    codeWords(e.code, e.area),
    e.code,
    e.status,
    e.message,
    e.route,
    e.ref,
    e.termName ?? e.termId,
    recoveredWords(e.recovered),
    e.resolved ? "Yes" : "No",
    e.resolvedBy,
    e.resolvedAt ? whenWithYear(e.resolvedAt) : "",
  ];
}

/** GET /api/owner/logs/export: the filter's entries, newest first, at most FAILURE_EXPORT_MAX (a note says so). */
export async function failuresCsv(f: FailureFilter): Promise<{ text: string; rows: number; truncated: boolean }> {
  const snap = await filtered(f).limit(FAILURE_EXPORT_MAX + 1).get();
  const docs = snap.docs.slice(0, FAILURE_EXPORT_MAX);
  const names = await termNames(docs.flatMap((d) => (typeof d.get("termId") === "string" && d.get("termId") ? [d.get("termId") as string] : [])));
  const rows = docs.map((d) => failureCsvRow(entryOf(d, names)));
  const truncated = snap.size > FAILURE_EXPORT_MAX;
  if (truncated) rows.push([`Only the newest ${FAILURE_EXPORT_MAX} entries are in this file; filter by area for the rest.`, ...FAILURE_CSV_COLUMNS.slice(1).map(() => "")]);
  return { text: csvText(FAILURE_CSV_COLUMNS, rows), rows: docs.length, truncated };
}
