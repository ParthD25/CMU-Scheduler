// Server only (round 10, F3). The error log: one Firestore doc per kind of error, error_log/{fingerprint}, counted, so
// the platform operator's Monitor (stream O) can see what broke without the platform's runtime logs.
//   - Kinds: "server" (any route's 5xx: firebaseAdmin.route calls recordServerError), "client" (an uncaught error in a
//     tab) and "engine" (an engine call the tab saw fail with a 500, a 502, a 504 or its time limit); the last two
//     arrive by POST /api/errors (acceptErrorReport) from src/lib/client-errors.ts.
//   - Kept: the kind; the route as its pattern (routePattern: every segment that isn't one of the app's own path words
//     is [id]); the status; the error's name; its message scrubbed (scrub: no quoted text, no address, no token with a
//     digit, at most 120 characters); the top stack frame (a code location, no host or query); the count; the first and
//     the latest time; the request id of the latest (server only) and the roles that met it. Never a request body, a
//     query string, an address or student data.
//   - Fingerprint: sha256 over the kind, the route pattern, the status, the name and the top 3 frames (line numbers
//     and file hashes left out of their locations), first 16 hex. A client error's (round 10 review): the route
//     pattern and the name only, a standard one or "Error" (clientName), since a tab can send any frames and names.
//   - Coalesced in memory, written after the answer (next/server after()): a fingerprint at most once per 10 minutes per
//     instance (what comes in between is counted and carried by its next write), at most 200 writes per instance per
//     Pacific day (the Spark quota's day; past that the counts stay in memory and errorLogStats says so), at most 20
//     per answer. A write costs 1 read (the doc) and 1 write; a new fingerprint 1 more read (the count of its kind's
//     docs). The log keeps at most 1,000 docs, shared out by kind (round 10 review: 700 server, 200 client, 100
//     engine, so a tab's reports never take a server error's place, and a kind's count is under 1,000 entries, 1
//     read); past its kind's share a new kind is counted on error_log/overflow_<kind>, 1 read more the first time.
//     So at most 3 reads a write, 600 reads and 200 writes a day per instance, and none on a day with no 5xx.
//   - The daily quota's 503s and the busy 503s (contention, the activity log's failed write) are counted in memory only:
//     a write then would fail too, or add to the load.
//   - Each write has 5 seconds (round 10 review): the SDK retries a plain write's commit on the quota for up to 10
//     minutes, which would hold the answer's after() open. A write still running then, or one that fails on the quota,
//     stops this instance's writes until the Pacific day rolls over; the counts wait in memory.
// This is the ONLY file that writes error_log/.
import { createHash } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { afterAnswer } from "./after-answer";
import { allowAskHits, ASK_WINDOW_MS } from "./assistant-limits";
import { ChainError, CHAIN_WRITE_FAILED, pacificDay } from "./audit-chain";
import { cutWhole } from "./choices";
import { serverNow } from "./clock";
import { adminDb, HttpError, isContentionError, isQuotaError, logError, QUOTA_MESSAGE, readBody, type User } from "./firebaseAdmin";
import type { ErrorLogKind, ErrorReportBody } from "./types";

export const ERROR_LOG = "error_log";
export const ERROR_LOG_MAX_DOCS = 1_000;
/** ERROR_LOG_MAX_DOCS shared out by kind (round 10 review): the reports any signed-in tab can send (client, engine)
 *  can't fill a server error's place, and each kind's count, its overflow doc included, stays under 1,000 entries. */
export const ERROR_LOG_KIND_MAX: Readonly<Record<ErrorLogKind, number>> = { server: 700, client: 200, engine: 100 };
/** The doc that counts a kind's errors past its share (never a fingerprint: those are 16 hex). */
export const errorLogOverflowId = (kind: ErrorLogKind): string => `overflow_${kind}`;
/** A fingerprint is written at most once per this long per instance. */
export const ERROR_WRITE_WINDOW_MS = 10 * 60_000;
/** Writes per instance per Pacific day (each one 1 to 3 reads and 1 write). */
export const ERROR_WRITES_PER_DAY = 200;
/** Of those, at most this many for the reports a tab sends (client, engine), so a signed-in reporter can never use up
 *  the day's writes that a server error needs (round 10 review). */
export const ERROR_REPORT_WRITES_PER_DAY = 60;
/** Writes per answer (one after() call), so a burst of new kinds never holds a function open for long. */
export const ERROR_WRITES_PER_ANSWER = 20;
/** How long one write (its reads and its commit) may hold the answer's after() (round 10 review). A plain write's
 *  commit is retried by the SDK on RESOURCE_EXHAUSTED (and UNAVAILABLE) for up to 10 minutes, so one still running
 *  past this may be the daily quota's, or only a slow connection: the log pauses (10 minutes, doubling up to 4 hours
 *  while writes stay late; a write that lands resets it). A write the quota refuses stops it for the day. */
export const ERROR_WRITE_DEADLINE_MS = 5_000;
export const ERROR_WRITE_PAUSE_MS = 10 * 60_000;
export const ERROR_WRITE_PAUSE_MAX_MS = 4 * 60 * 60_000;
export const ERROR_MESSAGE_MAX = 120;
export const ERROR_FRAMES = 3;
const FRAME_MAX = 160;
const NAME_MAX = 60;
const ROUTE_MAX = 120;
/** Kinds held in memory per instance (written ones with nothing new are let go first). */
const PENDING_MAX = 2_000;
/** POST /api/errors: the body at most 4 KB, 30 reports an hour per person per instance (in memory). */
export const ERROR_REPORT_MAX_BYTES = 4_096;
export const ERROR_REPORTS_PER_HOUR = 30;
export const ERROR_REPORT_TOO_BIG = "The error report is larger than 4 KB.";
export const ERROR_REPORTS_LIMITED = "Too many error reports from this account; they are taken again within the hour.";
export const ERROR_REPORT_INVALID = "That isn't an error report.";
/** The engine statuses a tab reports (api.engineFailure): its time limit (0), a 500 (the engine's own crash, which only
 *  the platform's log has otherwise; round 10 review), a 502 and a 504. */
export const ENGINE_REPORT_STATUSES: readonly number[] = [0, 500, 502, 504];

// ---------- what is kept (pure, tested in node) ----------
/** The app's own path words: src/app's page and route folders (a test walks src/app, so a new folder can't be missed)
 *  and the routes round 10's streams add. Any other segment of a path is an id, a program or an address: [id]. */
export const ROUTE_WORDS: ReadonlySet<string> = new Set([
  // pages
  "access", "advisor", "advisors", "exports", "files", "grid", "history", "monitor", "results", "review", "rooms", "run",
  "settings", "showcase", "signin", "upload", "withdrawals",
  // routes (and the engine's /api/engine)
  "alert", "api", "ask", "assistant", "audit", "changelog", "changes", "check", "choices", "co-owners", "compare",
  "datasets", "email", "engine", "errors", "events", "firebase-init", "invite", "live", "log", "mappings", "me",
  "members", "notify", "owner", "platform", "prefs", "program-recipients", "purge", "requests", "restore", "revert", "runs", "secrets",
  "signout", "summary", "system", "targets", "terms", "test", "tour", "transfer", "verify", "versions", "workspaces", "zip",
  "advisor-workbooks", // round 2 audit (2026-10-31)
  "failures", // 2026-11-05 (Set B QA): DELETE /api/files/failures/[id], a filing gap dismissed
  "logs", "resolve", "export", "count", "scheduling-review", "clarifications", "scheduling-rules", "rules",
  "scoped", // PR Q: GET /api/terms/[termId]/audit/scoped
  "room-decisions", // PR 4b-1: GET and POST /api/terms/[termId]/room-decisions
]);

/** A path as its pattern: no query or hash, at most 10 segments, and every segment that isn't one of ROUTE_WORDS is
 *  [id] ("/api/terms/AbC123/runs?x=1" → "/api/terms/[id]/runs"). */
export function routePattern(path: string): string {
  const bare = String(path ?? "").split(/[?#]/)[0] ?? "";
  const parts = bare
    .split("/")
    .filter(Boolean)
    .slice(0, 10)
    .map((s) => (ROUTE_WORDS.has(s) ? s : "[id]"));
  return `/${parts.join("/")}`.slice(0, ROUTE_MAX);
}

const QUOTED = [/(^|[^\p{L}\p{N}])"[^"\n]*"/gu, /(^|[^\p{L}\p{N}])'[^'\n]*'/gu, /(^|[^\p{L}\p{N}])`[^`\n]*`/gu, /“[^”\n]*”/gu, /‘[^’\n]*’/gu];
/** A token that may carry an id, an address, a path or a query: a digit, @, a slash, ?, =, & or %. */
const RISKY_TOKEN = /[\p{N}@/\\?=&%]/u;

/** A message with nothing a person typed or an id in it, as far as words can tell: quoted text, addresses, and any
 *  token with a digit, a slash or a query character become "…"; control characters go; at most 120 characters.
 *  Round 8 (review of PR 170): a lone half of a surrogate pair goes too, and the cut falls before a character, never
 *  inside an emoji (Firestore refused a message with a lone half, so its kind was never written to the log). */
export function scrub(message: unknown): string {
  let text = typeof message === "string" ? message : "";
  text = text.replace(/[\p{Cc}\p{Cf}\p{Cs}]+/gu, " ");
  for (const re of QUOTED) text = text.replace(re, (m, lead: string | undefined) => `${typeof lead === "string" ? lead : ""}…`);
  const words = text
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (RISKY_TOKEN.test(w) ? "…" : w));
  const out = words.filter((w, i) => !(w === "…" && words[i - 1] === "…")).join(" ");
  return out.length > ERROR_MESSAGE_MAX ? `${cutWhole(out, ERROR_MESSAGE_MAX - 1)}…` : out;
}

/** Where the app's own files start in a location (the folders above them, a home directory included, are dropped). */
const ROOT_MARKERS = ["/_next/", "/.next/", "/node_modules/", "/src/"];
/** A location ends in :line:col (or :line); V8 also writes "native", "<anonymous>" and "index N". */
const LOCATION = /^\S+:\d+(?::\d+)?$/;
const V8_SPECIAL = /^(?:native|<anonymous>|index \d+)$/;

/** One stack line as a code location only: "fn (file:line:col)", without the host, a query string or the folders
 *  above the app's own (Node and Chrome "at fn (loc)", Firefox and Safari "fn@loc"); null for a line that isn't a frame
 *  (a message line is never one, so no text of the message gets in here). A location that isn't a script file (an
 *  inline script on a page whose path holds an id) is "(page)". Round 9 (review of round 8): a lone half of a surrogate
 *  pair goes, as scrub() drops one from a message (Firestore refused the frame, so its kind was never written), and the
 *  cut falls before a character. */
export function frameOf(line: string): string | null {
  const raw = String(line ?? "").replace(/\p{Cs}/gu, "").trim();
  let fn = "";
  let loc: string;
  const v8 = /^at\s+(.*)$/.exec(raw);
  if (v8) {
    const paren = /^(.*?)\s*\((.*)\)$/.exec(v8[1]);
    if (paren) [fn, loc] = [paren[1], paren[2]];
    else loc = v8[1].replace(/^async\s+/, ""); // "at async /path/file.js:6:1"
    if (!LOCATION.test(loc) && !V8_SPECIAL.test(loc)) return null;
  } else {
    // Firefox and Safari: the location is always a URL (so "someone@school.edu:12" in a message is no frame)
    const at = /^([^@]*)@(\S+)$/.exec(raw);
    if (!at || !LOCATION.test(at[2]) || !/^[a-z][a-z0-9+.-]*:\/\//i.test(at[2])) return null;
    [fn, loc] = [at[1], at[2]];
  }
  if (!V8_SPECIAL.test(loc)) {
    loc = loc
      .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "") // scheme and host
      .replace(/[?#][^:]*/g, "") // query and hash
      .replace(/\\/g, "/");
    const cut = Math.max(...ROOT_MARKERS.map((m) => loc.lastIndexOf(m)));
    if (cut >= 0) loc = loc.slice(cut + 1);
    else if (!loc.startsWith("node:")) {
      const file = loc.slice(loc.lastIndexOf("/") + 1);
      loc = /^[\w.-]+\.(?:[cm]?js|tsx?):\d+(?::\d+)?$/.test(file) ? file : "(page)";
    }
  }
  fn = fn.replace(/[^\w$.<>[\] ]/g, "").trim().slice(0, 80);
  const frame = fn ? `${fn} (${loc})` : loc;
  return cutWhole(frame, FRAME_MAX);
}

/** The top frames of a stack (frameOf each line that is one). */
export function topFrames(stack: unknown, n = ERROR_FRAMES): string[] {
  if (typeof stack !== "string") return [];
  const out: string[] = [];
  for (const line of stack.split("\n")) {
    const frame = frameOf(line);
    if (frame) out.push(frame);
    if (out.length >= n) break;
  }
  return out;
}

/** An error's name as a plain identifier ("TypeError", "HttpError"), else "Error". */
export function cleanName(name: unknown): string {
  return typeof name === "string" && /^[A-Za-z_$][\w$.]*$/.test(name) ? name.slice(0, NAME_MAX) : "Error";
}

/** The names a client error keeps (round 10 review): the language's own and the browser's usual ones. */
const CLIENT_NAMES: ReadonlySet<string> = new Set([
  "Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "EvalError", "URIError", "AggregateError",
  "InternalError", "ChunkLoadError", "NotFoundError", "NotAllowedError", "NotSupportedError", "InvalidStateError",
  "SecurityError", "QuotaExceededError", "DataCloneError", "NetworkError", "TimeoutError",
]);

/** A client error's name: one of CLIENT_NAMES, else "Error" (a minified class's name, or anything a script sends,
 *  can't make a new kind of error). */
export const clientName = (name: unknown): string => {
  const n = cleanName(name);
  return CLIENT_NAMES.has(n) ? n : "Error";
};

export interface ErrorShape {
  kind: ErrorLogKind;
  /** A pattern (routePattern), never a path with its ids. */
  route: string;
  status: number | null;
  name: string;
  frames: string[];
}

/** A frame as the fingerprint sees it: the function's name as it is; in its location, every run of hex with a digit in
 *  it left out (a line moved or a file renamed by a deploy, "page-1a2b.js:3:9", is the same place). */
const stableFrame = (frame: string): string => {
  const unhash = (loc: string) => loc.replace(/[0-9a-f]*\d[0-9a-f]*/gi, "");
  const m = /^(.*) \((.*)\)$/.exec(frame);
  return m ? `${m[1]} (${unhash(m[2])})` : unhash(frame);
};

/** 16 hex of sha256 over the kind, route pattern, status, name and top frames (stableFrame). A client error's frames
 *  are left out (round 10 review): a tab can send any, and each deploy renames the minified functions and the chunk
 *  files; its route pattern and name (clientName) are what it is told apart by, and the doc still shows its frame. */
export function fingerprint(e: ErrorShape): string {
  const frames = e.kind === "client" ? [] : e.frames.slice(0, ERROR_FRAMES).map(stableFrame);
  return createHash("sha256")
    .update(JSON.stringify([e.kind, e.route, e.status, e.name, frames]))
    .digest("hex")
    .slice(0, 16);
}

// ---------- in memory, per instance ----------
interface Pending extends ErrorShape {
  id: string;
  message: string;
  count: number;
  firstAt: number;
  lastAt: number;
  ref: string | null;
  roles: Set<string>;
  /** When this instance last wrote it (null: never). */
  writtenAt: number | null;
  writing: boolean;
  /** Counted on error_log/overflow_<kind> (its kind's share of the log was full when it was first written). */
  overflow: boolean;
}

/** This instance's error-log numbers since it started (Settings › System and the Monitor; counts only). */
export interface ErrorLogStats {
  since: string;
  /** Errors recorded for a doc (the quota's and the busy 503s aside). */
  recorded: number;
  /** Docs written (created or updated), and writes that failed (their counts are kept for the next one). */
  written: number;
  failed: number;
  /** Today's writes (Pacific day) against ERROR_WRITES_PER_DAY. */
  writesToday: number;
  /** Counted but not written yet: within the 10 minutes, past the day's writes, or waiting for the next error. */
  waiting: number;
  /** The daily quota's 503s and the busy 503s: counted here only. */
  quota: number;
  busy: number;
  /** Reports refused for the hourly limit, and errors not kept because memory already held PENDING_MAX kinds. */
  refused: number;
  dropped: number;
}

interface State {
  pending: Map<string, Pending>;
  /** When a write was scheduled after an answer and hasn't started yet (null: none), so a second isn't queued behind
   *  it. Two answers' writes can still run at once; each skips a kind the other took (writeDue). */
  queuedAt: number | null;
  day: string;
  writesToday: number;
  /** Today's writes for the reports a tab sends, against ERROR_REPORT_WRITES_PER_DAY. */
  reportWritesToday: number;
  /** No writes before this (a late write's pause), and the next pause's length (0: none since a write landed). */
  pausedUntil: number;
  pauseMs: number;
  hits: Map<string, number[]>;
  stats: Omit<ErrorLogStats, "writesToday" | "waiting">;
}
const fresh = (): State => ({
  pending: new Map(),
  queuedAt: null,
  day: "",
  writesToday: 0,
  reportWritesToday: 0,
  pausedUntil: 0,
  pauseMs: 0,
  hits: new Map(),
  stats: { since: new Date(serverNow()).toISOString(), recorded: 0, written: 0, failed: 0, quota: 0, busy: 0, refused: 0, dropped: 0 },
});
// on globalThis, so every instance of this module (a dev reload evaluates it again) shares one log
const STATE_KEY = Symbol.for("scheduler.errorLog");
const state = (): State => ((globalThis as Record<symbol, State | undefined>)[STATE_KEY] ??= fresh());

/** Forget this instance's counts, waits and limits (tests). */
export const forgetErrorLog = (): void => {
  (globalThis as Record<symbol, State | undefined>)[STATE_KEY] = fresh();
};

export function errorLogStats(): ErrorLogStats {
  const s = state();
  const waiting = [...s.pending.values()].reduce((n, e) => n + e.count, 0);
  return { ...s.stats, writesToday: s.day === pacificDay(serverNow()) ? s.writesToday : 0, waiting };
}

const isDue = (e: Pending, now: number): boolean => e.count > 0 && !e.writing && (e.writtenAt === null || now - e.writtenAt >= ERROR_WRITE_WINDOW_MS);

/** Writes left today (Pacific day), the day rolled over when it changed; none during a late write's pause. */
function writesLeft(s: State, now: number): number {
  const day = pacificDay(now);
  if (s.day !== day) {
    s.day = day;
    s.writesToday = 0;
    s.reportWritesToday = 0;
  }
  if (now < s.pausedUntil) return 0;
  return ERROR_WRITES_PER_DAY - s.writesToday;
}

const isReport = (e: Pick<Pending, "kind">): boolean => e.kind !== "server";
/** A kind may take one of today's writes: any left, and for a tab's report, any left of the reports' share. */
const mayWrite = (s: State, e: Pending, now: number): boolean =>
  writesLeft(s, now) > 0 && (!isReport(e) || s.reportWritesToday < ERROR_REPORT_WRITES_PER_DAY);

interface Occurrence extends ErrorShape {
  message: string;
  ref: string | null;
  role: string;
}

/** Count one error; when its fingerprint is due (never written here, or not for 10 minutes) and today's writes are not
 *  used up, a write of everything due is scheduled after the answer (one at a time per instance). Never throws. */
function record(o: Occurrence): void {
  const s = state();
  const now = serverNow();
  const id = fingerprint(o);
  let e = s.pending.get(id);
  if (!e) {
    if (s.pending.size >= PENDING_MAX) for (const [k, p] of s.pending) if (p.count === 0 && !p.writing) s.pending.delete(k);
    if (s.pending.size >= PENDING_MAX) {
      s.stats.dropped += 1;
      return;
    }
    e = {
      id,
      kind: o.kind,
      route: o.route,
      status: o.status,
      name: o.name,
      frames: o.frames.slice(0, ERROR_FRAMES),
      message: o.message,
      count: 0,
      firstAt: now,
      lastAt: now,
      ref: null,
      roles: new Set(),
      writtenAt: null,
      writing: false,
      overflow: false,
    };
    s.pending.set(id, e);
  }
  e.count += 1;
  e.lastAt = now;
  e.message = o.message;
  if (o.frames.length) e.frames = o.frames.slice(0, ERROR_FRAMES);
  if (o.ref) e.ref = o.ref;
  if (e.roles.size < 10) e.roles.add(o.role);
  s.stats.recorded += 1;
  // a write scheduled a minute ago that never started (an answer whose after() didn't run) doesn't block the next one
  const queued = s.queuedAt !== null && now - s.queuedAt < 60_000;
  if (!queued && isDue(e, now) && mayWrite(s, e, now)) {
    s.queuedAt = now;
    afterAnswer(writeDue);
  }
}

/** After an answer: every due kind, at most ERROR_WRITES_PER_ANSWER and today's writes left. Never throws. */
async function writeDue(): Promise<void> {
  const s = state();
  s.queuedAt = null;
  const now = serverNow();
  const due = [...s.pending.values()].filter((e) => isDue(e, now)).slice(0, ERROR_WRITES_PER_ANSWER);
  for (const e of due) {
    // another answer's writeDue, started while this one waited on Firestore, may have taken it since (round 10 review)
    if (!isDue(e, now)) continue;
    if (writesLeft(s, now) <= 0) break;
    if (!mayWrite(s, e, now)) continue; // the reports' share is used up; a server kind after it still writes
    s.writesToday += 1;
    if (isReport(e)) s.reportWritesToday += 1;
    await writeOne(s, e, now);
  }
}

const OVERFLOW_MESSAGE = "More kinds of error than the log keeps; the newer kinds are counted here.";

/** No more writes until the Pacific day rolls over (round 10 review): the daily quota is out, so a write would fail,
 *  or hang in the SDK's retries. */
function stopForToday(s: State): void {
  writesLeft(s, serverNow());
  s.writesToday = ERROR_WRITES_PER_DAY;
}

/** A write still running at the deadline: no writes for a while (round 10 review), 10 minutes, then twice as long
 *  each time one is late again, up to 4 hours. Not the rest of the day: a slow connect looks the same as the quota. */
function pauseWrites(s: State): void {
  s.pauseMs = s.pauseMs ? Math.min(s.pauseMs * 2, ERROR_WRITE_PAUSE_MAX_MS) : ERROR_WRITE_PAUSE_MS;
  s.pausedUntil = serverNow() + s.pauseMs;
}

async function writeOne(s: State, e: Pending, now: number): Promise<void> {
  const take = { count: e.count, roles: [...e.roles].sort(), lastAt: e.lastAt, ref: e.ref, message: e.message, frame: e.frames[0] ?? null };
  // round 9 (review of round 8): the kind is written when its write lands; one that fails is not (it was marked written
  // all the same, so the same route and name were not written again for 10 minutes)
  const wasWrittenAt = e.writtenAt;
  e.count = 0;
  e.roles.clear();
  e.writing = true;
  e.writtenAt = now;
  // the write settles in its own time, past the deadline too: the kind stays "writing" until then and gets its counts
  // back only if the write fails, so a commit the SDK lands late is never counted twice
  const write = upsert(e, take)
    .then(
      () => {
        s.stats.written += 1;
        // it landed (late too): the connection works, so no pause
        s.pauseMs = 0;
        s.pausedUntil = 0;
      },
      (err: unknown) => {
        // kept for the next write; logged with its type and frames only
        e.count += take.count;
        for (const r of take.roles) e.roles.add(r);
        e.writtenAt = wasWrittenAt;
        s.stats.failed += 1;
        if (isQuotaError(err)) stopForToday(s);
        logError(err);
      },
    )
    .finally(() => {
      e.writing = false;
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), ERROR_WRITE_DEADLINE_MS);
  });
  try {
    if ((await Promise.race([write, late])) === "late") pauseWrites(s);
  } finally {
    clearTimeout(timer);
  }
}

type Take = { count: number; roles: string[]; lastAt: number; ref: string | null; message: string; frame: string | null };

/** 1 read (the doc), then 1 write; a new kind 1 more read (its kind's count: under 1,000 entries, 1 read) and, once its
 *  kind's share is full, 1 more (its overflow doc). A create that lost a race to another instance becomes an update. */
async function upsert(e: Pending, take: Take): Promise<void> {
  const col = adminDb().collection(ERROR_LOG);
  const update = (overflow: boolean) => ({
    ...(overflow ? {} : { message: take.message, frame: take.frame }),
    count: FieldValue.increment(take.count),
    lastAt: Timestamp.fromMillis(take.lastAt),
    lastRef: take.ref,
    ...(take.roles.length ? { roles: FieldValue.arrayUnion(...take.roles) } : {}),
  });
  const create = (overflow: boolean) => ({
    kind: e.kind,
    route: overflow ? "" : e.route,
    status: overflow ? null : e.status,
    name: overflow ? "overflow" : e.name,
    message: overflow ? OVERFLOW_MESSAGE : take.message,
    frame: overflow ? null : take.frame,
    count: take.count,
    firstAt: Timestamp.fromMillis(e.firstAt),
    lastAt: Timestamp.fromMillis(take.lastAt),
    lastRef: take.ref,
    roles: take.roles,
  });
  const write = async (id: string, overflow: boolean, exists?: boolean) => {
    const ref = col.doc(id);
    if (exists ?? (await ref.get()).exists) return void (await ref.update(update(overflow)));
    try {
      await ref.create(create(overflow));
    } catch (err) {
      if ((err as { code?: unknown } | null)?.code !== 6) throw err; // 6 = ALREADY_EXISTS: another instance made it
      await ref.update(update(overflow));
    }
  };
  // round 10 review: counted and capped per kind, so a tab's reports can't send a new server error to overflow
  const overflowId = errorLogOverflowId(e.kind);
  if (e.overflow) return write(overflowId, true);
  if ((await col.doc(e.id).get()).exists) return write(e.id, false, true);
  if ((await col.where("kind", "==", e.kind).count().get()).data().count >= ERROR_LOG_KIND_MAX[e.kind]) {
    e.overflow = true;
    return write(overflowId, true);
  }
  return write(e.id, false, false);
}

// ---------- the server's own 5xx ----------
/** The 503s counted in memory only: the daily quota's, and busy ones (contention past the retries, the activity log's
 *  failed write). Round 10 review: also the HttpError 503 a route makes of them once its own work is done ("…, but
 *  <QUOTA_MESSAGE | CHAIN_WRITE_FAILED>", with more words after it). */
export function quietKind(err: unknown): "quota" | "busy" | null {
  const wrapped = err instanceof HttpError && err.status === 503 ? err.message : "";
  if (isQuotaError(err) || (err instanceof ChainError && err.message === QUOTA_MESSAGE) || wrapped.includes(QUOTA_MESSAGE)) return "quota";
  if (isContentionError(err) || (err instanceof ChainError && err.message === CHAIN_WRITE_FAILED) || wrapped.includes(CHAIN_WRITE_FAILED)) return "busy";
  return null;
}

/** firebaseAdmin.route: a 5xx it answered, thrown (`threw`, with `err`) or returned by the handler. The path becomes its
 *  pattern; the request id and the role come from the request context. Never throws, never delays the answer. */
export function recordServerError(o: { status: number; threw: boolean; err?: unknown; path: string; requestId?: string | null; role?: string | null }): void {
  try {
    if (!(o.status >= 500)) return;
    const quiet = o.threw ? quietKind(o.err) : null;
    if (quiet) {
      state().stats[quiet] += 1;
      return;
    }
    const err = o.err;
    const name = o.threw ? cleanName((err as object | null)?.constructor?.name ?? typeof err) : "Response";
    record({
      kind: "server",
      route: routePattern(o.path),
      status: o.status,
      name,
      message: o.threw && err instanceof Error ? scrub(err.message) : "",
      frames: o.threw && err instanceof Error ? topFrames(err.stack) : [],
      ref: typeof o.requestId === "string" && o.requestId ? o.requestId.slice(0, 120) : null,
      role: o.role || "unknown",
    });
  } catch {
    // the error log never breaks an answer
  }
}

// ---------- POST /api/errors ----------
const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max ? v : null);

/** The codes the two Logs-only report kinds take (the same list as failure-text.ts FAILURE_REPORT_CODES; a test keeps
 *  them equal, so this file needs nothing of the failure log's). */
export const LOGS_REPORT_CODES: Readonly<Record<"upload" | "drive", readonly string[]>> = {
  upload: ["convert_failed", "workbook_unreadable"],
  drive: ["import_failed", "download_failed"],
};

/** A POST /api/errors body, checked (pure, tested in node): a client error or an engine failure with every field
 *  bounded, else null (400). The browser can't report a "server" error. 2026-11-09 (Logs): an optional term id on
 *  each; a client error's `crash` ("page" or "app": an error boundary caught it); and the two kinds only the owner's
 *  Logs keep, "upload" and "drive": a code from a fixed list, an optional status and a count of files (1 to 50). */
export function parseErrorReport(body: Record<string, unknown>): ErrorReportBody | null {
  const route = str(body.route, 500);
  if (route === null) return null;
  const termId = body.termId === undefined || body.termId === null ? undefined : typeof body.termId === "string" && /^[A-Za-z0-9]{1,64}$/.test(body.termId) ? body.termId : null;
  if (termId === null) return null;
  const term = termId === undefined ? {} : { termId };
  if (body.kind === "client") {
    const name = str(body.name, 200);
    const message = str(body.message, 2_000);
    const stack = body.stack === undefined ? undefined : str(body.stack, 3_500);
    const crash = body.crash === undefined ? undefined : body.crash === "page" || body.crash === "app" ? body.crash : null;
    if (name === null || message === null || stack === null || crash === null) return null;
    return { kind: "client", route, name, message, ...(stack === undefined ? {} : { stack }), ...(crash === undefined ? {} : { crash }), ...term };
  }
  if (body.kind === "engine") {
    const op = typeof body.op === "string" && /^[a-z][a-z_]{0,31}$/.test(body.op) ? body.op : null;
    const status = typeof body.status === "number" && ENGINE_REPORT_STATUSES.includes(body.status) ? body.status : null;
    const code = body.code === undefined || body.code === null ? null : typeof body.code === "string" && /^[a-z_]{1,40}$/.test(body.code) ? body.code : undefined;
    if (op === null || status === null || code === undefined) return null;
    return { kind: "engine", route, op, status, code, ...term };
  }
  if (body.kind === "upload" || body.kind === "drive") {
    const code = typeof body.code === "string" && LOGS_REPORT_CODES[body.kind].includes(body.code) ? body.code : null;
    const status = body.status === undefined || body.status === null ? undefined : Number.isInteger(body.status) && (body.status as number) >= 0 && (body.status as number) <= 599 ? (body.status as number) : null;
    const count = body.count === undefined ? undefined : Number.isInteger(body.count) && (body.count as number) >= 1 && (body.count as number) <= 50 ? (body.count as number) : null;
    if (code === null || status === null || count === null) return null;
    return { kind: body.kind, route, code, ...(status === undefined ? {} : { status }), ...(count === undefined ? {} : { count }), ...term };
  }
  return null;
}

/** What an engine failure's doc says (the status is in the doc as well). */
export function engineWords(status: number): string {
  if (status === 500) return "The engine failed with an unexpected error (the engine's log has it by its ref).";
  if (status === 502) return "The engine didn't start (bad gateway).";
  if (status === 504) return "The engine ran out of time (gateway timeout).";
  return "No answer within the tab's time limit.";
}

/** The role a report is counted under: "operator" for the platform operator, else the role. */
export const reportRole = (user: Pick<User, "role" | "operator">): string => (user.operator === true ? "operator" : (user.role ?? "none"));

/** POST /api/errors for a signed-in person with a role (the route checks that): one hit of this instance's hourly limit
 *  (in memory; a refused report costs no read), the body (≤ 4 KB), then the report counted like a server error. No
 *  chain entry: what it writes is error_log/ only, after the answer. 2026-11-09: the report is answered, for the owner's
 *  failure log (the route hands it on); an "upload" or a "drive" one is that log's alone, never error_log's. */
export async function acceptErrorReport(req: Request, user: User): Promise<ErrorReportBody> {
  const s = state();
  const now = serverNow();
  const hit = allowAskHits(s.hits.get(user.email) ?? [], now, ERROR_REPORTS_PER_HOUR, ASK_WINDOW_MS);
  s.hits.set(user.email, hit.next);
  if (s.hits.size > 10_000) s.hits.clear();
  if (!hit.ok) {
    s.stats.refused += 1;
    throw new HttpError(429, ERROR_REPORTS_LIMITED);
  }
  const body = await readBody(req, ERROR_REPORT_MAX_BYTES).catch((err: unknown) => {
    throw err instanceof HttpError && err.status === 413 ? new HttpError(413, ERROR_REPORT_TOO_BIG) : err;
  });
  const report = parseErrorReport(body);
  if (!report) throw new HttpError(400, ERROR_REPORT_INVALID);
  const role = reportRole(user);
  const route = routePattern(report.route);
  if (report.kind === "client") {
    record({ kind: "client", route, status: null, name: clientName(report.name), message: scrub(report.message), frames: topFrames(report.stack), ref: null, role });
  } else if (report.kind === "engine") {
    record({ kind: "engine", route, status: report.status, name: report.op, message: engineWords(report.status), frames: [], ref: null, role });
  }
  return report;
}
