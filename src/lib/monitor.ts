// Server only (round 10, O3). The platform operator's Monitor (owner decision 8: the operator only, read only): the
// app's own health and activity in counts, times and addresses, the activity record's entries projected without
// student data, and the error log. The platform parts (Firebase and Google Cloud, Vercel) are monitor-gcp.ts and
// monitor-vercel.ts. Every route is requireOperator (sign-in at most an hour old, the optional IP allowlist).
//   - Summary (GET /api/monitor/summary): cached 60 s per instance; a best-effort monitor.viewed entry per view (the
//     counts stay readable when the record can't be written, which is when they matter). What it reads, each part
//     capped, so a view costs at most SUMMARY_READS_MAX reads (a test pins it): the chain head, the checkpoint and the
//     integrity alert (3); today's ask_budget docs (≤ 20); the rate-limit docs touched in the last hour, the most
//     recently hit first (≤ 10 per limit, 4 limits) and, for an Ask counter near an advisor's limit, those people's
//     access rows (≤ 10); people by role as five count queries (5) and the App owner (1); advisors whose access ends
//     within 14 days (≤ 20); the newest sign-in accounts with no access row (Firebase Auth's list, up to 5 pages of
//     1,000, not Firestore; their access rows, ≤ 20); the live terms (≤ 20) and the last 5 runs of the newest 10
//     (≤ 50); the top 10 errors, the 504s (≤ 20) and the error log's count (1); the newest 80 activity entries for
//     today's exports: at most about 300 reads.
//   - Events (GET /api/monitor/events?types=&limit=): monitor.viewed is written BEFORE anything is read (fail closed:
//     no entry, no events), then the newest 200 entries, kept 60 s per instance like the summary (round 11: the slice
//     is cached unfiltered, so a type-filter change within the minute reads nothing; within that minute the answer can
//     be up to a minute old and misses the view's own entry; `cached` says so), filtered by type in memory, at most
//     200 answered. Each entry
//     is projected (projectEvent): the seq, time, type, actor (address, role, kind, operator), IP, the route's pattern
//     (every id or program segment "[id]", as the error log keeps it), method, the target's ids and email, and only the
//     WHITELISTED detail fields whose values are plain flags, numbers or codes. Never target.student, target.program,
//     target.file (an export's file name carries the program; a client-reported one is whatever the browser sent) or
//     any other detail (a reason typed by staff, an edit's student, a label), so neither student data nor a program
//     reaches the page (D4 amended: the operator reads projected entries).
//   - Errors (GET /api/monitor/errors): the newest 50 error_log docs (already scrubbed: error-log.ts), kept 60 s per
//     instance too; best-effort monitor.viewed.
//   - Platform (GET /api/monitor/platform?part=gcp|vercel): monitor-gcp.ts or monitor-vercel.ts, each off until its
//     setting is set, cached 5 minutes per part per instance (no Firestore read); best-effort monitor.viewed.
//   - One page load (Refresh) calls all five: at most MONITOR_PAGE_READS_MAX reads (the summary's 300, the events'
//     200, the errors' 50) on a cold instance, about none within the minute, plus five monitor.viewed entries (a few
//     reads and writes each), cached or not.
import { getAuth } from "firebase-admin/auth";
import { Timestamp, type DocumentSnapshot, type Firestore } from "firebase-admin/firestore";
import { ADVISOR_ASK_PER_HOUR, CHANGE_REQUESTS_PER_HOUR, DOWNLOADS_PER_HOUR, EDITS_PER_HOUR } from "./advisors";
import { ASK_BUDGET, ASK_DAILY_CALLS_MAX, askBudgetStatus, askDailyBudgetUsd, askStats } from "./ask-model";
import { ASK_LEAST_RESERVE_MICRO } from "./assistant-ask";
import { actorOf } from "./audit-actor";
import { appendAuditNow, chainDay, chainStatus, checkpointStatus, pacificDay, type AuditEntry } from "./audit-chain";
import { ASK_RATE_PER_HOUR, ASK_WINDOW_MS } from "./assistant-limits";
import { serverNow } from "./clock";
import { ERROR_LOG, routePattern } from "./error-log";
import { adminApp, adminDb, contentionRetryStats, HttpError, lastQuotaOutageAt, logError, type SignedIn } from "./firebaseAdmin";
import { integrityAlert } from "./integrity-alert";
import { newestChainEntries } from "./monitor-chain";
import { gcpPart } from "./monitor-gcp";
import { vercelPart } from "./monitor-vercel";
import { operatorEmail } from "./operator";
import { readOwner } from "./owner";
import { expiresAtOf } from "./roles";
import { errorLogView } from "./system-status";
import type { ErrorLogEntry, MonitorEvent, MonitorEventList, MonitorPlatform, MonitorPlatformPart, MonitorSummary, Role, RunStatus, StoppedEarly } from "./types";

export const SUMMARY_CACHE_MS = 60_000;
export const PLATFORM_CACHE_MS = 5 * 60_000;
/** The most reads one summary view costs (the parts' caps added up; a test pins it on a world past every cap). */
export const SUMMARY_READS_MAX = 300;
/** The newest entries kept for the events route (EVENTS_LIMIT_MAX, so an unfiltered page still fills; a filtered one
 *  shrinks and `truncated` says so). */
export const EVENTS_SCAN = 200;
export const EVENTS_LIMIT_MAX = 200;
export const EVENTS_TYPES_MAX = 20;
export const ERRORS_LIMIT = 50;
/** The most reads one Monitor page load costs, its five calls together, before the five monitor.viewed entries. */
export const MONITOR_PAGE_READS_MAX = SUMMARY_READS_MAX + EVENTS_SCAN + ERRORS_LIMIT;
export const ENDING_SOON_DAYS = 14;
export const NEW_ACCOUNT_DAYS = 30;
const BUDGETS_MAX = 20;
const RATE_DOCS_MAX = 10;
const PEOPLE_LIST_MAX = 20;
/** Pages of Firebase Auth's account list looked through for new accounts (1,000 each, uid order). */
export const AUTH_PAGES_MAX = 5;
const LIVE_TERMS_READ = 20;
const LIVE_TERMS_SHOWN = 10;
const RUNS_PER_TERM = 5;
const TOP_ERRORS = 10;
const TIMEOUT_DOCS_MAX = 20;
const EXPORT_SCAN = 80;
const DAY_MS = 86_400_000;

export const MONITOR_TYPES_INVALID = "types must be up to 20 activity types or areas, like auth.sign_in or access.";

// ---------- the activity record's entries, projected ----------
/** The detail fields an entry may show, and only when the value is a flag, a number or a code (no spaces). */
export const EVENT_DETAIL_KEYS: ReadonlySet<string> = new Set([
  "role",
  "previousRole",
  "via",
  "domain",
  "confirmed",
  "coOwner",
  "download",
  "wasAdvisor",
  "source",
  "format",
  "rows",
  "count",
  "status",
  "kind",
  "view",
  "operator",
  "timingMs",
  "stoppedEarly",
  "number",
  "runNumber",
  "versionNumber",
  "provider",
  "cached",
]);
/** A code-like string: letters, digits and . _ : @ - only (an address or an id, never words a person typed). */
const CODE = /^[A-Za-z0-9._:@-]{1,80}$/;
/** auth.sign_in_denied's reason is a code the server chose ("no_access"); anywhere else a reason is typed by staff. */
const REASON_CODE = /^[a-z_]{1,40}$/;

function detailValue(v: unknown): string | number | boolean | null | undefined {
  if (v === null || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string") return CODE.test(v) ? v : undefined;
  return undefined;
}

/** One chain entry as the Monitor shows it: ids, the type and the whitelisted details only (module comment). */
export function projectEvent(e: Partial<AuditEntry>): MonitorEvent {
  const actor = (e.actor ?? {}) as Partial<AuditEntry["actor"]>;
  const t = (e.target ?? {}) as Record<string, unknown>;
  const target: MonitorEvent["target"] = {};
  for (const k of ["termId", "runId", "versionId", "workspaceId", "email"] as const) if (typeof t[k] === "string" && t[k]) target[k] = (t[k] as string).slice(0, 200);
  const details: MonitorEvent["details"] = {};
  const d = (e.details ?? {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(d)) {
    if (!EVENT_DETAIL_KEYS.has(k)) continue;
    const out = detailValue(v);
    if (out !== undefined) details[k] = out;
  }
  if (e.type === "auth.sign_in_denied" && typeof d.reason === "string" && REASON_CODE.test(d.reason)) details.reason = d.reason;
  const kind = actor.kind === "script" || actor.kind === "system" ? actor.kind : "user";
  return {
    seq: typeof e.seq === "number" ? e.seq : 0,
    at: typeof e.at === "string" ? e.at : "",
    type: typeof e.type === "string" ? e.type : "",
    actor: { email: typeof actor.email === "string" ? actor.email : "", role: typeof actor.role === "string" ? actor.role : null, kind, ...(actor.operator ? { operator: true } : {}) },
    ip: typeof e.ip === "string" ? e.ip : null,
    // the route's pattern (error-log.ts), never its segments: /api/advisor/terms/{t}/files/{program} names a program
    route: typeof e.route === "string" && e.route ? routePattern(e.route) : "",
    method: typeof e.method === "string" ? e.method : "",
    target,
    details,
  };
}

/** `types` as the route takes it ("auth.sign_in,access."): exact types, an area ("access") or a prefix ending in ".";
 *  400 in plain words for anything else. Empty: every type. */
export function parseTypes(raw: string | null): string[] {
  if (!raw) return [];
  const list = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.length > EVENTS_TYPES_MAX || !list.every((t) => /^[a-z_]{1,40}(\.[a-z_.]{0,60})?$/.test(t))) throw new HttpError(400, MONITOR_TYPES_INVALID);
  return list;
}
export const typeMatches = (type: string, wanted: readonly string[]): boolean =>
  !wanted.length || wanted.some((w) => type === w || (w.endsWith(".") ? type.startsWith(w) : !w.includes(".") && type.startsWith(`${w}.`)));

/** A monitor.viewed entry for the operator's view (`failClosed`: a refused write throws, so nothing is answered). */
async function recordView(user: SignedIn, view: string, details: Record<string, unknown>, failClosed: boolean): Promise<void> {
  try {
    await appendAuditNow(actorOf(user), { type: "monitor.viewed", details: { view, ...details } });
  } catch (err) {
    if (failClosed) throw err;
    logError(err);
  }
}

// This instance's caches, each kept SUMMARY_CACHE_MS (round 11: the events and errors too, so the Monitor's type filter
// and a second Refresh within the minute read nothing). The events slice is kept unfiltered; the filter runs in memory.
let cache: { at: number; summary: MonitorSummary } | null = null;
let eventsCache: { at: number; entries: Partial<AuditEntry>[]; size: number } | null = null;
let errorsCache: { at: number; errors: ErrorLogEntry[] } | null = null;
const platformCache = new Map<MonitorPlatformPart, { at: number; data: MonitorPlatform }>();
/** Forget this instance's cached summary, events, errors and platform parts (tests). */
export const forgetMonitorCache = (): void => {
  cache = null;
  eventsCache = null;
  errorsCache = null;
  platformCache.clear();
};

/** GET /api/monitor/events: the entry first (fail closed), then the newest EVENTS_SCAN entries (this instance's, when
 *  it read them within the minute), filtered, projected. */
export async function monitorEvents(user: SignedIn, url: URL): Promise<MonitorEventList> {
  const types = parseTypes(url.searchParams.get("types"));
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null || rawLimit === "" ? 100 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > EVENTS_LIMIT_MAX) throw new HttpError(400, `limit must be a whole number from 1 to ${EVENTS_LIMIT_MAX}.`);
  const now = serverNow();
  const hit = eventsCache && now - eventsCache.at < SUMMARY_CACHE_MS ? eventsCache : null;
  await recordView(user, "events", { count: limit, cached: !!hit, ...(types.length ? { kind: types.length === 1 ? types[0] : "several" } : {}) }, true);
  const got = hit ?? (await newestChainEntries(adminDb(), EVENTS_SCAN));
  if (!hit) eventsCache = { at: now, ...got };
  const matched = got.entries.filter((e) => typeMatches(String(e.type ?? ""), types));
  return { events: matched.slice(0, limit).map(projectEvent), truncated: matched.length > limit || got.size >= EVENTS_SCAN, cached: !!hit };
}

// ---------- the error log ----------
const iso = (v: unknown): string => {
  const t = expiresAtOf(v);
  return t === null ? "" : new Date(t).toISOString();
};
export function errorEntryOf(snap: DocumentSnapshot): ErrorLogEntry {
  const d = (snap.data() ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    id: snap.id,
    kind: d.kind === "client" || d.kind === "engine" ? d.kind : "server",
    route: str(d.route),
    status: typeof d.status === "number" ? d.status : null,
    name: str(d.name),
    message: str(d.message),
    frame: typeof d.frame === "string" ? d.frame : null,
    count: typeof d.count === "number" ? d.count : 0,
    firstAt: iso(d.firstAt),
    lastAt: iso(d.lastAt),
    lastRef: typeof d.lastRef === "string" ? d.lastRef : null,
    roles: Array.isArray(d.roles) ? d.roles.filter((r): r is string => typeof r === "string") : [],
  };
}

/** GET /api/monitor/errors: the newest ERRORS_LIMIT kinds of error, kept a minute per instance (best-effort entry). */
export async function monitorErrors(user: SignedIn): Promise<{ errors: ErrorLogEntry[]; cached: boolean }> {
  const now = serverNow();
  const hit = errorsCache && now - errorsCache.at < SUMMARY_CACHE_MS ? errorsCache : null;
  await recordView(user, "errors", { cached: !!hit }, false);
  if (hit) return { errors: hit.errors, cached: true };
  const snap = await adminDb().collection(ERROR_LOG).orderBy("lastAt", "desc").limit(ERRORS_LIMIT).get();
  const errors = snap.docs.map(errorEntryOf);
  errorsCache = { at: now, errors };
  return { errors, cached: false };
}

// ---------- the summary ----------
type ListUsers = (max: number, pageToken?: string) => Promise<{ users: { email?: string; metadata?: { creationTime?: string; lastSignInTime?: string } }[]; pageToken?: string }>;
type Hooks = { auth?: { listUsers?: ListUsers } };
const hooks = (): Hooks | undefined =>
  process.env.NODE_ENV === "test" ? (globalThis as { __schedulerTestHooks?: Hooks }).__schedulerTestHooks : undefined;
/** Firebase Auth's account list (not Firestore reads): the test seam's when it has one, else the Admin SDK's. */
function listUsers(): ListUsers | null {
  if (process.env.NODE_ENV === "test") return hooks()?.auth?.listUsers ?? null;
  const auth = getAuth(adminApp());
  return (max, pageToken) => auth.listUsers(max, pageToken);
}

const RATE_LIMITS = [
  ["ask_rate", ASK_RATE_PER_HOUR],
  ["advisor_request_rate", CHANGE_REQUESTS_PER_HOUR],
  ["edit_rate", EDITS_PER_HOUR],
  ["advisor_download_rate", DOWNLOADS_PER_HOUR],
] as const;
const STAFF_ROLES_COUNTED: readonly Role[] = ["superadmin", "admin", "editor", "viewer", "advisor"];

async function rateLimitsNear(db: Firestore, now: number): Promise<MonitorSummary["rateLimits"]> {
  const out: MonitorSummary["rateLimits"] = [];
  const askAdvisorCandidates: { email: string; used: number; resetsAt: string | null }[] = [];
  await Promise.all(
    RATE_LIMITS.map(async ([col, limit]) => {
      // the most recently hit first: a counter near its limit was hit within the last minutes, so it isn't crowded out
      // by quieter ones touched earlier in the hour (the docs keep no count to order by)
      const snap = await db.collection(col).where("updatedAt", ">=", now - ASK_WINDOW_MS).orderBy("updatedAt", "desc").limit(RATE_DOCS_MAX).get();
      for (const d of snap.docs) {
        const hits = (Array.isArray(d.get("hits")) ? (d.get("hits") as unknown[]) : []).filter((n): n is number => typeof n === "number" && n > now - ASK_WINDOW_MS);
        const resetsAt = hits.length ? new Date(Math.min(...hits) + ASK_WINDOW_MS).toISOString() : null;
        if (hits.length >= 0.8 * limit) out.push({ key: `${col}/${d.id}`, used: hits.length, limit, resetsAt });
        // an advisor's Ask limit is lower (ADVISOR_ASK_PER_HOUR): checked against their access row below
        else if (col === "ask_rate" && hits.length >= 0.8 * ADVISOR_ASK_PER_HOUR) askAdvisorCandidates.push({ email: d.id, used: hits.length, resetsAt });
      }
    }),
  );
  if (askAdvisorCandidates.length) {
    const rows = await db.getAll(...askAdvisorCandidates.map((c) => db.collection("access").doc(c.email)));
    rows.forEach((r, i) => {
      if (r.get("role") === "advisor") out.push({ key: `ask_rate/${askAdvisorCandidates[i].email}`, used: askAdvisorCandidates[i].used, limit: ADVISOR_ASK_PER_HOUR, resetsAt: askAdvisorCandidates[i].resetsAt });
    });
  }
  return out.sort((a, b) => b.used / b.limit - a.used / a.limit);
}

async function people(db: Firestore, now: number, notes: string[]): Promise<MonitorSummary["people"]> {
  const access = db.collection("access");
  const [counts, owner, ending] = await Promise.all([
    Promise.all(STAFF_ROLES_COUNTED.map(async (r) => [r, (await access.where("role", "==", r).count().get()).data().count] as const)),
    readOwner(),
    access.where("expiresAt", ">=", Timestamp.fromMillis(now)).where("expiresAt", "<=", Timestamp.fromMillis(now + ENDING_SOON_DAYS * DAY_MS)).limit(PEOPLE_LIST_MAX).get(),
  ]);
  const byRole: MonitorSummary["people"]["byRole"] = Object.fromEntries(counts);
  byRole.owner = owner ? 1 : 0;
  byRole.operator = operatorEmail() ? 1 : 0;
  const advisorsEndingSoon = ending.docs
    .filter((d) => d.get("role") === "advisor")
    .map((d) => ({ email: d.id, workspaceId: String(d.get("workspaceId") ?? ""), expiresAt: iso(d.get("expiresAt")) }))
    .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
  // the newest sign-in accounts (Firebase Auth) that have no access row: new or stray Google accounts
  let authWithoutAccess: MonitorSummary["people"]["authWithoutAccess"] = [];
  const list = listUsers();
  if (!list) notes.push("Sign-in accounts couldn't be listed here.");
  else {
    try {
      const skip = new Set([owner?.email, operatorEmail()].filter((e): e is string => !!e));
      // Firebase Auth lists accounts by uid, not by creation, so the newest can be on any page: up to AUTH_PAGES_MAX
      // pages of 1,000 (Auth API calls, not Firestore reads)
      const users: Awaited<ReturnType<ListUsers>>["users"] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < AUTH_PAGES_MAX; page++) {
        const got = await list(1000, pageToken);
        users.push(...got.users);
        pageToken = got.pageToken;
        if (!pageToken) break;
      }
      if (pageToken) notes.push(`Sign-in accounts: only the first ${AUTH_PAGES_MAX * 1000} were looked through.`);
      const recent = users
        .map((u) => ({ email: (u.email ?? "").toLowerCase() || null, createdAt: iso(u.metadata?.creationTime) || null, lastSignInAt: iso(u.metadata?.lastSignInTime) || null }))
        .filter((u) => u.email && !skip.has(u.email) && u.createdAt && Date.parse(u.createdAt) >= now - NEW_ACCOUNT_DAYS * DAY_MS)
        .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))
        .slice(0, PEOPLE_LIST_MAX);
      if (recent.length) {
        const rows = await db.getAll(...recent.map((u) => access.doc(u.email!)));
        authWithoutAccess = recent.filter((_, i) => !rows[i].exists);
      }
    } catch (err) {
      logError(err);
      notes.push("Sign-in accounts couldn't be listed just now.");
    }
  }
  return { byRole, advisorsEndingSoon, authWithoutAccess };
}

async function recentRuns(db: Firestore): Promise<MonitorSummary["runs"]> {
  const terms = await db.collection("terms").where("status", "in", ["open", "final"]).limit(LIVE_TERMS_READ).get();
  const newest = terms.docs.sort((a, b) => iso(b.get("createdAt")).localeCompare(iso(a.get("createdAt")))).slice(0, LIVE_TERMS_SHOWN);
  return Promise.all(
    newest.map(async (t) => {
      const runs = await t.ref.collection("runs").orderBy("createdAt", "desc").limit(RUNS_PER_TERM).get();
      return {
        termId: t.id,
        termName: String(t.get("name") ?? t.id),
        runs: runs.docs.map((r) => ({
          id: r.id,
          number: typeof r.get("number") === "number" ? (r.get("number") as number) : 0,
          status: (["draft", "final", "test"].includes(r.get("status")) ? r.get("status") : "draft") as RunStatus,
          createdAt: iso(r.get("createdAt")),
          createdBy: String(r.get("createdBy") ?? ""),
          timingMs: typeof r.get("timingMs") === "number" ? (r.get("timingMs") as number) : null,
          stoppedEarly: (["place", "second_pass", "improve", "balance"].includes(r.get("stoppedEarly")) ? r.get("stoppedEarly") : null) as StoppedEarly | null,
        })),
      };
    }),
  );
}

/** Exports made today, per person (the app sends no email, so nothing else counts here). */
async function activityToday(db: Firestore, now: number): Promise<MonitorSummary["activityToday"]> {
  const chain = await newestChainEntries(db, EXPORT_SCAN);
  const rows = new Map<string, { email: string; exports: number }>();
  const row = (email: string) => rows.get(email) ?? rows.set(email, { email, exports: 0 }).get(email)!;
  const today = chainDay(now);
  for (const e of chain.entries) {
    if ((e.type === "data.export" || e.type === "data.export_client_reported") && typeof e.at === "string" && chainDay(Date.parse(e.at)) === today) row(e.actor?.email || "system").exports += 1;
  }
  return [...rows.values()].sort((a, b) => b.exports - a.exports || a.email.localeCompare(b.email));
}

/** The summary as of now (no cache, no entry). Each part that fails is left empty and named in `notes`. */
export async function buildMonitorSummary(now = serverNow()): Promise<MonitorSummary> {
  const db = adminDb();
  const notes: string[] = [];
  const part = async <T>(what: string, fn: () => Promise<T>, empty: T): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      logError(err);
      notes.push(`${what} couldn't be read just now.`);
      return empty;
    }
  };
  const day = pacificDay(now);
  const [chain, verify, integrity, budgets, rateLimits, who, runs, topErrors, timeouts, activity, errorLog] = await Promise.all([
    part("The activity record's counts", () => chainStatus(db, now), null),
    part("The integrity checkpoint", () => checkpointStatus(db), null),
    part("The integrity alert", () => integrityAlert(db), null),
    part("Ask's budgets", async () => (await db.collection(ASK_BUDGET).where("day", "==", day).limit(BUDGETS_MAX).get()).docs.map((d) => askBudgetStatus(String(d.get("workspaceId") ?? ""), day, d.data(), ASK_LEAST_RESERVE_MICRO)), []),
    part("The rate limits", () => rateLimitsNear(db, now), []),
    part("People", () => people(db, now, notes), { byRole: {}, advisorsEndingSoon: [], authWithoutAccess: [] }),
    part("Recent runs", () => recentRuns(db), []),
    part("The top errors", async () => (await db.collection(ERROR_LOG).orderBy("count", "desc").limit(TOP_ERRORS).get()).docs.map(errorEntryOf), []),
    part("The engine's time limits", async () => (await db.collection(ERROR_LOG).where("status", "==", 504).limit(TIMEOUT_DOCS_MAX).get()).docs.reduce((n, d) => n + (Number(d.get("count")) || 0), 0), 0),
    part("Today's exports", () => activityToday(db, now), []),
    errorLogView(db),
  ]);
  const stats = askStats();
  return {
    generatedAt: new Date(now).toISOString(),
    health: {
      chain: chain && verify ? { ...chain, ...verify } : null,
      integrity,
      lastQuotaOutageAt: lastQuotaOutageAt(),
      contentionRetries: contentionRetryStats(),
    },
    ask: { budgets: budgets.sort((a, b) => b.spentUsd - a.spentUsd), stats },
    askToday: {
      stats,
      day,
      budgetUsd: askDailyBudgetUsd(),
      callsMax: ASK_DAILY_CALLS_MAX,
      spentUsd: budgets.reduce((t, b) => t + b.spentUsd, 0),
      reservedUsd: budgets.reduce((t, b) => t + b.reservedUsd, 0),
      calls: budgets.reduce((t, b) => t + b.calls, 0),
      workspaces: budgets.length,
      exhausted: budgets.filter((b) => b.exhausted).length,
    },
    rateLimits,
    people: who,
    runs,
    engineTimeouts: timeouts,
    topErrors,
    activityToday: activity,
    errorLog,
    cached: false,
    notes,
  };
}

/** GET /api/monitor/summary: the cached summary (60 s per instance) or a fresh one, with a best-effort entry. */
export async function monitorSummary(user: SignedIn, now = serverNow()): Promise<MonitorSummary> {
  const hit = cache && now - cache.at < SUMMARY_CACHE_MS ? cache.summary : null;
  const summary = hit ? { ...hit, cached: true } : await buildMonitorSummary(now);
  if (!hit) cache = { at: now, summary };
  await recordView(user, "summary", { cached: !!hit }, false);
  return summary;
}

// ---------- the platform parts ----------
export const PLATFORM_PART_INVALID = 'part must be "gcp" or "vercel".';
type PartFetch = (url: string, init: RequestInit) => Promise<Response>;

/** GET /api/monitor/platform?part=: the part (cached 5 minutes), with a best-effort entry. `fetchImpl`: tests only. */
export async function monitorPlatform(user: SignedIn, raw: string | null, { now = Date.now(), fetchImpl }: { now?: number; fetchImpl?: PartFetch } = {}): Promise<MonitorPlatform> {
  if (raw !== "gcp" && raw !== "vercel") throw new HttpError(400, PLATFORM_PART_INVALID);
  const part: MonitorPlatformPart = raw;
  const hit = platformCache.get(part);
  let data: MonitorPlatform;
  if (hit && now - hit.at < PLATFORM_CACHE_MS) data = hit.data;
  else {
    data = part === "gcp" ? await gcpPart({ now, ...(fetchImpl ? { fetchImpl } : {}) }) : await vercelPart({ now, ...(fetchImpl ? { fetchImpl } : {}) });
    // an off part is answered again at once once its setting is set (only a fetched one is kept)
    if (data.configured) platformCache.set(part, { at: now, data });
  }
  await recordView(user, "platform", { kind: part, cached: !!hit && data === hit.data }, false);
  return data;
}
