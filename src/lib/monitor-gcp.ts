// Server only (round 10, O3). The Monitor's Firebase and Google Cloud panel, read only, through the Monitor's own
// service account (MONITOR_GCP_SERVICE_ACCOUNT: Monitoring Viewer and Logging Viewer; gcp-token.ts). Off until set.
//   - Cloud Monitoring v3 (projects.timeSeries.list, GET monitoring.googleapis.com/v3/projects/{p}/timeSeries), today
//     since midnight Pacific (the Spark quota's day), summed into one point per series (ALIGN_SUM over the whole window,
//     REDUCE_SUM across series):
//       firestore.googleapis.com/document/read_ops_count, write_ops_count and delete_ops_count (the billed counts),
//       against the Spark plan's 50,000 reads, 20,000 writes and 20,000 deletes a day;
//       firestore.googleapis.com/rules/evaluation_count grouped by metric.label.result (DENY: someone probing Firestore
//       with the public web config; the app's own reads go through the Admin SDK, which the rules never see);
//       serviceruntime.googleapis.com/api/request_count of the consumed API identitytoolkit.googleapis.com (Firebase
//       Auth: sign-ins, token refreshes), grouped by response_code_class.
//   - Cloud Logging v2 (entries.list, POST logging.googleapis.com/v2/entries:list): the newest 20 Admin Activity audit
//     entries of the last 7 days (IAM changes, new keys, rules deploys): time, service, method, principal and resource.
//   - Every call has 8 seconds; a refused or failed part becomes a plain note and the others still answer. No value from
//     the platform is trusted beyond numbers and short strings. Not verified: whether these APIs answer on a Spark
//     project with no billing account; the note says so when they refuse.
import { gcpAccessToken, parseServiceAccount, type ServiceAccount } from "./gcp-token";
import type { MonitorPlatform } from "./types";

type Env = Record<string, string | undefined>;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export const GCP_CALL_MS = 8_000;
/** The Spark plan's free daily quota (Pacific day). */
export const SPARK_LIMITS = { reads: 50_000, writes: 20_000, deletes: 20_000 } as const;
export const GCP_OFF = "Off: set MONITOR_GCP_SERVICE_ACCOUNT to a read-only service account key (docs/DEPLOYMENT.md) to show Firestore and sign-in figures here.";
export const MONITORING_URL = (project: string) => `https://monitoring.googleapis.com/v3/projects/${encodeURIComponent(project)}/timeSeries`;
export const LOGGING_URL = "https://logging.googleapis.com/v2/entries:list";

/** Midnight Pacific today, as ms (the Spark quota's day starts there): the wall-clock time since midnight taken off now
 *  (on the two daylight-saving days it is an hour off after 2 AM, which a day's count can live with). */
export function pacificMidnight(now: number): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(now));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return now - ((get("hour") % 24) * 3600 + get("minute") * 60 + get("second")) * 1000 - (((now % 1000) + 1000) % 1000);
}

/** The query string of one timeSeries.list call: the filter, the window, everything summed into one point per group. */
export function timeSeriesQuery(filter: string, start: number, end: number, groupBy: readonly string[] = []): string {
  const q = new URLSearchParams({
    filter,
    "interval.startTime": new Date(start).toISOString(),
    "interval.endTime": new Date(end).toISOString(),
    "aggregation.alignmentPeriod": `${Math.max(60, Math.ceil((end - start) / 1000))}s`,
    "aggregation.perSeriesAligner": "ALIGN_SUM",
    "aggregation.crossSeriesReducer": "REDUCE_SUM",
    view: "FULL",
  });
  for (const g of groupBy) q.append("aggregation.groupByFields", g);
  return q.toString();
}

interface Series {
  metric?: { labels?: Record<string, string> };
  points?: { value?: { int64Value?: string | number; doubleValue?: number } }[];
}
const pointSum = (s: Series): number =>
  (s.points ?? []).reduce((n, p) => n + (Number(p.value?.int64Value ?? p.value?.doubleValue ?? 0) || 0), 0);
/** The series summed, all together or by one label's value. */
export function sumSeries(body: { timeSeries?: Series[] } | null, label?: string): { total: number; by: Record<string, number> } {
  const by: Record<string, number> = {};
  let total = 0;
  for (const s of body?.timeSeries ?? []) {
    const v = pointSum(s);
    total += v;
    if (label) {
      const k = String(s.metric?.labels?.[label] ?? "other").slice(0, 40);
      by[k] = (by[k] ?? 0) + v;
    }
  }
  return { total, by };
}

const text = (v: unknown, max = 160): string => (typeof v === "string" ? v.slice(0, max) : "");

/** One Admin Activity entry as a row: when, which service and method, who, on what (short strings only). */
export function adminActivityRow(e: Record<string, unknown>): Record<string, string> {
  const p = (e.protoPayload ?? {}) as Record<string, unknown>;
  const auth = (p.authenticationInfo ?? {}) as Record<string, unknown>;
  return { at: text(e.timestamp, 40), service: text(p.serviceName, 80), method: text(p.methodName, 120), principal: text(auth.principalEmail, 120), resource: text(p.resourceName, 160) };
}

async function getJson(fetchImpl: Fetch, url: string, init: RequestInit): Promise<{ ok: true; body: unknown } | { ok: false; status: number }> {
  const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(GCP_CALL_MS) });
  if (!res.ok) return { ok: false, status: res.status };
  return { ok: true, body: await res.json().catch(() => null) };
}

export const gcpRefused = (what: string, status: number) =>
  `${what}: Google answered HTTP ${status}${status === 403 ? " (the service account needs Monitoring Viewer and Logging Viewer, and the APIs must be on; a Spark project may refuse them)" : ""}.`;

/** The GCP part (module comment). `fetchImpl` is the network; tests pass recorded answers. */
export async function gcpPart({ env = process.env, fetchImpl = fetch as Fetch, now = Date.now() }: { env?: Env; fetchImpl?: Fetch; now?: number } = {}): Promise<MonitorPlatform> {
  const sa: ServiceAccount | null = parseServiceAccount(env.MONITOR_GCP_SERVICE_ACCOUNT);
  if (!sa) return { part: "gcp", configured: false, fetchedAt: null, note: GCP_OFF, metrics: [] };
  const notes: string[] = [];
  let token: string;
  try {
    token = await gcpAccessToken(sa, { fetchImpl, now, signal: AbortSignal.timeout(GCP_CALL_MS) });
  } catch (err) {
    return { part: "gcp", configured: true, fetchedAt: new Date(now).toISOString(), note: err instanceof Error ? err.message : "Google didn't give the Monitor a token.", metrics: [] };
  }
  const headers = { authorization: `Bearer ${token}` };
  const start = pacificMidnight(now);
  const series = async (what: string, filter: string, groupBy: readonly string[] = []) => {
    try {
      const r = await getJson(fetchImpl, `${MONITORING_URL(sa.projectId)}?${timeSeriesQuery(filter, start, now, groupBy)}`, { headers });
      if (!r.ok) {
        notes.push(gcpRefused(what, r.status));
        return null;
      }
      return r.body as { timeSeries?: Series[] };
    } catch {
      notes.push(`${what}: Google didn't answer in time.`);
      return null;
    }
  };
  const fs = (m: string) => `metric.type="firestore.googleapis.com/document/${m}"`;
  const [reads, writes, deletes, rules, auth, activity] = await Promise.all([
    series("Firestore reads", fs("read_ops_count")),
    series("Firestore writes", fs("write_ops_count")),
    series("Firestore deletes", fs("delete_ops_count")),
    series("Security rules", 'metric.type="firestore.googleapis.com/rules/evaluation_count"', ["metric.label.result"]),
    series("Firebase Auth requests", 'metric.type="serviceruntime.googleapis.com/api/request_count" AND resource.type="consumed_api" AND resource.label.service="identitytoolkit.googleapis.com"', ["metric.label.response_code_class"]),
    (async () => {
      try {
        const r = await getJson(fetchImpl, LOGGING_URL, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({
            resourceNames: [`projects/${sa.projectId}`],
            filter: `logName="projects/${sa.projectId}/logs/cloudaudit.googleapis.com%2Factivity" AND timestamp>="${new Date(now - 7 * 86_400_000).toISOString()}"`,
            orderBy: "timestamp desc",
            pageSize: 20,
          }),
        });
        if (!r.ok) {
          notes.push(gcpRefused("Admin Activity", r.status));
          return null;
        }
        return ((r.body as { entries?: Record<string, unknown>[] } | null)?.entries ?? []).slice(0, 20).map(adminActivityRow);
      } catch {
        notes.push("Admin Activity: Google didn't answer in time.");
        return null;
      }
    })(),
  ]);
  const rulesBy = rules ? sumSeries(rules, "result").by : null;
  const authBy = auth ? sumSeries(auth, "response_code_class") : null;
  const metrics: MonitorPlatform["metrics"] = [
    { key: "firestore_reads", label: "Firestore reads today (Pacific day)", value: reads ? sumSeries(reads).total : null, limit: SPARK_LIMITS.reads },
    { key: "firestore_writes", label: "Firestore writes today", value: writes ? sumSeries(writes).total : null, limit: SPARK_LIMITS.writes },
    { key: "firestore_deletes", label: "Firestore deletes today", value: deletes ? sumSeries(deletes).total : null, limit: SPARK_LIMITS.deletes },
    { key: "rules_denied", label: "Security rules denials today (browser requests the rules refused)", value: rulesBy ? (rulesBy.DENY ?? 0) : null },
    { key: "rules_allowed", label: "Security rules allowed today (the live listeners)", value: rulesBy ? (rulesBy.ALLOW ?? 0) : null },
    { key: "auth_requests", label: "Firebase Auth requests today", value: authBy ? authBy.total : null },
    { key: "auth_errors", label: "Firebase Auth requests that failed today (4xx and 5xx)", value: authBy ? (authBy.by["4xx"] ?? 0) + (authBy.by["5xx"] ?? 0) : null },
  ];
  return {
    part: "gcp",
    configured: true,
    fetchedAt: new Date(now).toISOString(),
    note: notes.length ? notes.join(" ") : null,
    metrics,
    lists: { adminActivity: activity ?? [] },
  };
}
