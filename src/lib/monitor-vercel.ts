// Server only (round 10, O3). The Monitor's Vercel panel, read only, through MONITOR_VERCEL_TOKEN (a team-scoped token
// with an expiry; Vercel tokens can't be made read-only, so docs/DEPLOYMENT.md says what holding one means),
// MONITOR_VERCEL_PROJECT_ID and the optional MONITOR_VERCEL_TEAM_ID. Off until the token and the project are set. Only
// GET calls, on api.vercel.com (the Vercel REST API):
//   - GET /v7/deployments?projectId&teamId&limit=10: the newest deployments (created, readyState, target, errorCode);
//   - GET /v1/projects/{projectId}/deployments/{id}/runtime-logs: the newest production deployment's runtime log, a
//     stream (application/stream+json, one JSON object a line) read for at most 3 seconds and 200 lines: errors
//     (level error or fatal) and 5xx answers counted, the newest 20 listed as time, level, status, source and the
//     route as its pattern (error-log.routePattern: ids become [id], no query). A log line's MESSAGE is never kept:
//     it can hold anything a library printed;
//   - GET /v1/security/firewall/attack-status?projectId&teamId&since=1: anomalies (attacks) in the last day;
//   - GET /v1/query/web-analytics/visits/count?projectId&teamId&since&until: page views and visitors in the last 24
//     hours (production only; a project without Web Analytics answers so, in the note).
//   - Every call has 8 seconds; a refused or failed part becomes a plain note and the others still answer.
import { routePattern } from "./error-log";
import type { MonitorPlatform } from "./types";

type Env = Record<string, string | undefined>;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export const VERCEL_API = "https://api.vercel.com";
export const VERCEL_CALL_MS = 8_000;
export const LOG_READ_MS = 3_000;
export const LOG_LINES_MAX = 200;
export const VERCEL_OFF = "Off: set MONITOR_VERCEL_TOKEN and MONITOR_VERCEL_PROJECT_ID (a team-scoped token with an expiry; docs/DEPLOYMENT.md says what a token can do) to show deployments, errors, attacks and page views here.";

const text = (v: unknown, max = 120): string => (typeof v === "string" ? v.slice(0, max) : "");
/** A time Vercel gives as epoch ms (or, for some answers, already as text). */
const isoOf = (v: unknown): string => (typeof v === "number" && Number.isFinite(v) ? new Date(v).toISOString() : text(v, 40));

export function vercelConfig(env: Env = process.env): { token: string; projectId: string; teamId: string | null } | null {
  const token = (env.MONITOR_VERCEL_TOKEN ?? "").trim();
  const projectId = (env.MONITOR_VERCEL_PROJECT_ID ?? "").trim();
  const teamId = (env.MONITOR_VERCEL_TEAM_ID ?? "").trim();
  return token && projectId ? { token, projectId, teamId: teamId || null } : null;
}

/** One deployment as a row (no commit message, no author's address). */
export function deploymentRow(d: Record<string, unknown>): Record<string, string> {
  return {
    created: isoOf(d.created ?? d.createdAt),
    state: text(d.readyState ?? d.state, 20),
    target: text(d.target, 20) || "preview",
    error: text(d.errorCode, 60),
    id: text(d.uid ?? d.id, 60),
  };
}

/** The runtime log's lines (newline-delimited JSON) as counts and rows; the message is never kept. */
export function runtimeLogSummary(lines: string[]): { errors: number; serverErrors: number; read: number; rows: Record<string, string | number>[] } {
  let errors = 0;
  let serverErrors = 0;
  let read = 0;
  const rows: Record<string, string | number>[] = [];
  for (const line of lines) {
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    read += 1;
    const level = text(j.level, 10);
    const status = typeof j.responseStatusCode === "number" ? j.responseStatusCode : 0;
    const bad = level === "error" || level === "fatal";
    if (bad) errors += 1;
    if (status >= 500) serverErrors += 1;
    if (bad || status >= 500) rows.push({ at: isoOf(j.timestampInMs), level, status, source: text(j.source, 20), route: routePattern(text(j.requestPath, 300)) });
  }
  return { errors, serverErrors, read, rows: rows.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 20) };
}

/** Up to LOG_LINES_MAX lines of a stream, for at most LOG_READ_MS (a live tail may never end on its own). */
async function readLines(res: Response, ms = LOG_READ_MS): Promise<string[]> {
  if (!res.body) return (await res.text()).split("\n").filter(Boolean).slice(0, LOG_LINES_MAX);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const lines: string[] = [];
  let rest = "";
  const stop = Date.now() + ms;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    while (lines.length < LOG_LINES_MAX && Date.now() < stop) {
      const chunk = await Promise.race([reader.read(), new Promise<"late">((r) => (timer = setTimeout(() => r("late"), Math.max(1, stop - Date.now()))))]);
      clearTimeout(timer);
      if (chunk === "late" || chunk.done) {
        if (chunk !== "late" && rest.trim()) lines.push(rest);
        break;
      }
      const parts = (rest + decoder.decode(chunk.value, { stream: true })).split("\n");
      rest = parts.pop() ?? "";
      lines.push(...parts.filter((l) => l.trim()));
    }
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => undefined);
  }
  return lines.slice(0, LOG_LINES_MAX);
}

export const vercelRefused = (what: string, status: number) =>
  `${what}: Vercel answered HTTP ${status}${status === 401 || status === 403 ? " (check that MONITOR_VERCEL_TOKEN hasn't expired and belongs to the team)" : status === 402 ? " (not on this plan)" : ""}.`;

/** The Vercel part (module comment). `fetchImpl` is the network; tests pass recorded answers. */
export async function vercelPart({ env = process.env, fetchImpl = fetch as Fetch, now = Date.now() }: { env?: Env; fetchImpl?: Fetch; now?: number } = {}): Promise<MonitorPlatform> {
  const cfg = vercelConfig(env);
  if (!cfg) return { part: "vercel", configured: false, fetchedAt: null, note: VERCEL_OFF, metrics: [] };
  const notes: string[] = [];
  const headers = { authorization: `Bearer ${cfg.token}` };
  const url = (path: string, q: Record<string, string>) => {
    const qs = new URLSearchParams({ ...q, ...(cfg.teamId ? { teamId: cfg.teamId } : {}) });
    return `${VERCEL_API}${path}?${qs.toString()}`;
  };
  const call = async (what: string, u: string, timeoutMs = VERCEL_CALL_MS): Promise<Response | null> => {
    try {
      const res = await fetchImpl(u, { headers, signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) {
        notes.push(vercelRefused(what, res.status));
        return null;
      }
      return res;
    } catch {
      notes.push(`${what}: Vercel didn't answer in time.`);
      return null;
    }
  };
  const json = async (res: Response | null): Promise<Record<string, unknown> | null> => (res ? ((await res.json().catch(() => null)) as Record<string, unknown> | null) : null);
  const [deployRes, attackRes, viewsRes] = await Promise.all([
    call("Deployments", url("/v7/deployments", { projectId: cfg.projectId, limit: "10" })),
    call("Firewall", url("/v1/security/firewall/attack-status", { projectId: cfg.projectId, since: "1" })),
    call("Web Analytics", url("/v1/query/web-analytics/visits/count", { projectId: cfg.projectId, since: String(now - 86_400_000), until: String(now) })),
  ]);
  const deployments = ((await json(deployRes))?.deployments as Record<string, unknown>[] | undefined) ?? [];
  const rows = deployments.slice(0, 10).map(deploymentRow);
  const anomalies = ((await json(attackRes))?.anomalies as Record<string, unknown>[] | undefined) ?? [];
  const views = ((await json(viewsRes))?.data ?? null) as { pageviews?: unknown; visitors?: unknown } | null;
  // the newest production deployment that is ready: its runtime log
  const prod = deployments.find((d) => d.target === "production" && (d.readyState ?? d.state) === "READY");
  let log: ReturnType<typeof runtimeLogSummary> | null = null;
  const prodId = text(prod?.uid ?? prod?.id, 80);
  if (prodId) {
    const res = await call("Runtime log", `${VERCEL_API}/v1/projects/${encodeURIComponent(cfg.projectId)}/deployments/${encodeURIComponent(prodId)}/runtime-logs${cfg.teamId ? `?teamId=${encodeURIComponent(cfg.teamId)}` : ""}`);
    if (res) {
      try {
        log = runtimeLogSummary(await readLines(res));
      } catch {
        notes.push("Runtime log: it couldn't be read.");
      }
    }
  }
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    part: "vercel",
    configured: true,
    fetchedAt: new Date(now).toISOString(),
    note: notes.length ? notes.join(" ") : null,
    metrics: [
      { key: "deployments", label: "Deployments listed (newest 10)", value: deployRes ? rows.length : null },
      { key: "runtime_errors", label: "Runtime errors in the production log just read (error or fatal)", value: log ? log.errors : null },
      { key: "runtime_5xx", label: "5xx answers in the production log just read", value: log ? log.serverErrors : null },
      { key: "log_lines", label: "Log lines read (at most 200, for at most 3 seconds)", value: log ? log.read : null },
      { key: "attacks", label: "Attacks the firewall saw in the last day", value: attackRes ? anomalies.length : null },
      { key: "pageviews", label: "Page views in the last 24 hours (Web Analytics)", value: views ? num(views.pageviews) : null },
      { key: "visitors", label: "Visitors in the last 24 hours (Web Analytics)", value: views ? num(views.visitors) : null },
    ],
    lists: {
      deployments: rows,
      runtimeErrors: log?.rows ?? [],
      attacks: anomalies.slice(0, 10).map((a) => ({ start: isoOf(a.startTime), end: isoOf(a.endTime), hosts: a.affectedHostMap && typeof a.affectedHostMap === "object" ? Object.keys(a.affectedHostMap).length : 0 })),
    },
  };
}
