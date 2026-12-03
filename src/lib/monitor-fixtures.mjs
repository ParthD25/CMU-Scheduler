// Recorded answers for the Monitor's platform parts (round 10, O3), shaped after the providers' documented responses
// (Cloud Monitoring v3 projects.timeSeries.list, Cloud Logging v2 entries.list, Google's OAuth token endpoint; the
// Vercel REST API's GET /v7/deployments, /v1/security/firewall/attack-status, /v1/query/web-analytics/visits/count and
// the runtime-logs stream), with synthetic values only. Tests hand these to the parts through `fetchImpl`: nothing calls
// the network.

export const GCP_TOKEN = { access_token: "ya29.recorded-test-token", expires_in: 3599, token_type: "Bearer" };

/** timeSeries.list, one series summed over the day (int64 values arrive as strings). */
export const series = (value, labels = {}) => ({
  timeSeries: [
    {
      metric: { type: "firestore.googleapis.com/document/read_ops_count", labels },
      resource: { type: "firestore.googleapis.com/Database", labels: { project_id: "demo-project", database_id: "(default)", location: "nam5" } },
      metricKind: "DELTA",
      valueType: "INT64",
      points: [{ interval: { startTime: "2026-10-28T07:00:00Z", endTime: "2026-10-28T19:00:00Z" }, value: { int64Value: String(value) } }],
    },
  ],
  unit: "1",
});
/** timeSeries.list grouped by a label: one series per value. */
export const grouped = (label, values) => ({
  timeSeries: Object.entries(values).map(([k, v]) => ({
    metric: { type: "x", labels: { [label]: k } },
    resource: { type: "y", labels: {} },
    metricKind: "DELTA",
    valueType: "INT64",
    points: [{ interval: { startTime: "2026-10-28T07:00:00Z", endTime: "2026-10-28T19:00:00Z" }, value: { int64Value: String(v) } }],
  })),
});
/** entries.list of the Admin Activity audit log. */
export const ADMIN_ACTIVITY = {
  entries: [
    {
      logName: "projects/demo-project/logs/cloudaudit.googleapis.com%2Factivity",
      resource: { type: "service_account", labels: { email_id: "scheduler-monitor@demo-project.iam.gserviceaccount.com", project_id: "demo-project" } },
      timestamp: "2026-10-27T18:04:05.123Z",
      severity: "NOTICE",
      insertId: "abc123",
      protoPayload: {
        "@type": "type.googleapis.com/google.cloud.audit.AuditLog",
        serviceName: "iam.googleapis.com",
        methodName: "google.iam.admin.v1.CreateServiceAccountKey",
        resourceName: "projects/-/serviceAccounts/1234567890",
        authenticationInfo: { principalEmail: "deployer@example.com" },
        status: {},
      },
    },
  ],
};

export const DEPLOYMENTS = {
  deployments: [
    { uid: "dpl_prod1", name: "scheduler", url: "scheduler-abc.vercel.app", created: 1_793_000_000_000, createdAt: 1_793_000_000_000, readyState: "READY", target: "production", creator: { uid: "u1", username: "deployer" }, meta: { githubCommitMessage: "Fix x00000001's section" }, projectId: "prj_demo", type: "LAMBDAS", inspectorUrl: null },
    { uid: "dpl_prev1", name: "scheduler", url: "scheduler-def.vercel.app", created: 1_792_990_000_000, createdAt: 1_792_990_000_000, readyState: "ERROR", target: null, errorCode: "BUILD_FAILED", creator: { uid: "u1" }, projectId: "prj_demo", type: "LAMBDAS", inspectorUrl: null },
  ],
  pagination: { count: 2, next: null, prev: null },
};
export const ATTACKS = { anomalies: [{ projectId: "prj_demo", ownerId: "team_demo", startTime: 1_793_000_100_000, endTime: 1_793_000_400_000, atMinute: 1_793_000_100_000, affectedHostMap: { "scheduler.example.edu": {} } }] };
export const VISITS = { data: { pageviews: 1234, visitors: 56 }, query: { since: "2026-10-27T19:00:00.000Z", until: "2026-10-28T19:00:00.000Z" }, version: 1 };
/** The runtime-logs stream: one JSON object a line. The messages carry text that must never be kept. */
export const RUNTIME_LOG = [
  { domain: "scheduler.example.edu", level: "info", message: "ok", messageTruncated: false, requestMethod: "GET", requestPath: "/api/me?lite=1", responseStatusCode: 200, rowId: "r1", source: "serverless", timestampInMs: 1_793_000_001_000 },
  { domain: "scheduler.example.edu", level: "error", message: "[api] ref 1a2b3c4d: TypeError for student x00000003", messageTruncated: false, requestMethod: "POST", requestPath: "/api/terms/AbC123xyz/runs", responseStatusCode: 500, rowId: "r2", source: "serverless", timestampInMs: 1_793_000_002_000 },
  { domain: "scheduler.example.edu", level: "warning", message: "slow", messageTruncated: false, requestMethod: "GET", requestPath: "/api/terms/AbC123xyz", responseStatusCode: 504, rowId: "r3", source: "serverless", timestampInMs: 1_793_000_003_000 },
]
  .map((l) => JSON.stringify(l))
  .join("\n");

/** A fetch that answers from a table of [match, status, body] (the first whose match the URL contains); records calls. */
export function recordedFetch(table) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    const hit = table.find(([match]) => (typeof match === "function" ? match(url, init) : url.includes(match)));
    if (!hit) return new Response(JSON.stringify({ error: { message: "no recorded answer" } }), { status: 404 });
    const [, status, body] = hit;
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
  fn.calls = calls;
  return fn;
}
