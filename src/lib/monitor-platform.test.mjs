// node --test src/lib/monitor-platform.test.mjs — round 10 stream O (O3): the Monitor's platform parts on recorded
// answers (src/lib/monitor-fixtures.mjs, shaped after the providers' documented responses); nothing calls the network.
//   - GCP: the token first (Google's fixed endpoint), then Cloud Monitoring's time series for today (the billed Firestore
//     counts against the Spark limits, rules denials, Firebase Auth requests) and Cloud Logging's Admin Activity; a
//     refusal of one part is a note and the rest still answers; a refused token says so.
//   - Vercel: deployments, the newest production deployment's runtime log (counted; its messages never kept; routes as
//     patterns), the firewall's attacks and Web Analytics; GET only, the token as a bearer; refusals as notes.
//   - Each part is off until its setting is set, and the route caches a fetched part for 5 minutes.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import "./ts-resolve.mjs";

const G = await import("./monitor-gcp.ts");
const V = await import("./monitor-vercel.ts");
const { forgetGcpToken } = await import("./gcp-token.ts");
const F = await import("./monitor-fixtures.mjs");

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const KEY = JSON.stringify({ type: "service_account", project_id: "demo-project", private_key: privateKey, client_email: "scheduler-monitor@demo-project.iam.gserviceaccount.com" });
const NOW = Date.UTC(2026, 9, 28, 19, 0, 0); // 12:00 PM Pacific (daylight time)

test("pacificMidnight and the time series query: today since midnight Pacific, summed into one point a group", () => {
  assert.equal(new Date(G.pacificMidnight(NOW)).toISOString(), "2026-10-28T07:00:00.000Z");
  const q = new URLSearchParams(G.timeSeriesQuery('metric.type="x"', G.pacificMidnight(NOW), NOW, ["metric.label.result"]));
  assert.deepEqual(
    [q.get("filter"), q.get("interval.startTime"), q.get("interval.endTime"), q.get("aggregation.alignmentPeriod"), q.get("aggregation.perSeriesAligner"), q.get("aggregation.crossSeriesReducer"), q.getAll("aggregation.groupByFields")],
    ['metric.type="x"', "2026-10-28T07:00:00.000Z", "2026-10-28T19:00:00.000Z", "43200s", "ALIGN_SUM", "REDUCE_SUM", ["metric.label.result"]],
  );
  assert.deepEqual(G.sumSeries(F.grouped("result", { ALLOW: 10, DENY: 3 }), "result"), { total: 13, by: { ALLOW: 10, DENY: 3 } });
  assert.deepEqual(G.sumSeries(null), { total: 0, by: {} });
});

test("GCP: off until MONITOR_GCP_SERVICE_ACCOUNT is a key; then today's figures against the Spark limits and the Admin Activity rows", async () => {
  assert.deepEqual(await G.gcpPart({ env: {}, fetchImpl: () => assert.fail("no call while off"), now: NOW }), { part: "gcp", configured: false, fetchedAt: null, note: G.GCP_OFF, metrics: [] });
  forgetGcpToken();
  const fetchImpl = F.recordedFetch([
    ["oauth2.googleapis.com/token", 200, F.GCP_TOKEN],
    [(u) => u.includes("read_ops_count"), 200, F.series(12_345)],
    [(u) => u.includes("write_ops_count"), 200, F.series(678)],
    [(u) => u.includes("delete_ops_count"), 200, F.series(9)],
    [(u) => u.includes("evaluation_count"), 200, F.grouped("result", { ALLOW: 40, DENY: 7, ERROR: 1 })],
    [(u) => u.includes("identitytoolkit"), 200, F.grouped("response_code_class", { "2xx": 90, "4xx": 4, "5xx": 1 })],
    ["logging.googleapis.com/v2/entries:list", 200, F.ADMIN_ACTIVITY],
  ]);
  const p = await G.gcpPart({ env: { MONITOR_GCP_SERVICE_ACCOUNT: KEY }, fetchImpl, now: NOW });
  assert.equal(p.configured, true);
  assert.equal(p.note, null);
  const m = Object.fromEntries(p.metrics.map((x) => [x.key, [x.value, x.limit ?? null]]));
  assert.deepEqual(m, {
    firestore_reads: [12_345, 50_000],
    firestore_writes: [678, 20_000],
    firestore_deletes: [9, 20_000],
    rules_denied: [7, null],
    rules_allowed: [40, null],
    auth_requests: [95, null],
    auth_errors: [5, null],
  });
  assert.deepEqual(p.lists.adminActivity, [{ at: "2026-10-27T18:04:05.123Z", service: "iam.googleapis.com", method: "google.iam.admin.v1.CreateServiceAccountKey", principal: "deployer@example.com", resource: "projects/-/serviceAccounts/1234567890" }]);
  // the calls: the token once, five time series on the project's endpoint with the bearer, one Logging list
  const urls = fetchImpl.calls.map((c) => c.url);
  assert.equal(urls[0], "https://oauth2.googleapis.com/token");
  assert.equal(urls.filter((u) => u.startsWith("https://monitoring.googleapis.com/v3/projects/demo-project/timeSeries?")).length, 5);
  assert.ok(fetchImpl.calls.slice(1).every((c) => c.init.headers.authorization === "Bearer ya29.recorded-test-token"));
  const logBody = JSON.parse(fetchImpl.calls.find((c) => c.url === G.LOGGING_URL).init.body);
  assert.deepEqual([logBody.resourceNames, logBody.orderBy, logBody.pageSize], [["projects/demo-project"], "timestamp desc", 20]);
  assert.match(logBody.filter, /^logName="projects\/demo-project\/logs\/cloudaudit\.googleapis\.com%2Factivity" AND timestamp>="/);
});

test("GCP: a refused part is a note (the others still answer); a refused token answers its own note and nothing else", async () => {
  forgetGcpToken();
  const partly = F.recordedFetch([
    ["oauth2.googleapis.com/token", 200, F.GCP_TOKEN],
    [(u) => u.includes("evaluation_count"), 403, { error: { code: 403, message: "Permission denied on resource project demo-project." } }],
    [(u) => u.includes("monitoring.googleapis.com"), 200, F.series(5)],
    ["logging.googleapis.com", 200, { entries: [] }],
  ]);
  const p = await G.gcpPart({ env: { MONITOR_GCP_SERVICE_ACCOUNT: KEY }, fetchImpl: partly, now: NOW });
  assert.equal(p.note, G.gcpRefused("Security rules", 403));
  assert.ok(!p.note.includes("Permission denied"), "Google's own words aren't passed on");
  assert.equal(p.metrics.find((x) => x.key === "rules_denied").value, null);
  assert.equal(p.metrics.find((x) => x.key === "firestore_reads").value, 5);
  forgetGcpToken();
  const noToken = F.recordedFetch([["oauth2.googleapis.com/token", 400, { error: "invalid_grant" }]]);
  const q = await G.gcpPart({ env: { MONITOR_GCP_SERVICE_ACCOUNT: KEY }, fetchImpl: noToken, now: NOW });
  assert.deepEqual([q.configured, q.metrics.length, noToken.calls.length], [true, 0, 1]);
  assert.match(q.note, /^Google didn't give the Monitor's service account a token \(HTTP 400\)/);
});

test("Vercel: off until the token and the project are set; then deployments, the production log counted (no message kept), attacks and page views", async () => {
  assert.equal((await V.vercelPart({ env: { MONITOR_VERCEL_TOKEN: "t" }, fetchImpl: () => assert.fail("no call while off") })).configured, false);
  const fetchImpl = F.recordedFetch([
    ["/v7/deployments", 200, F.DEPLOYMENTS],
    ["/v1/security/firewall/attack-status", 200, F.ATTACKS],
    ["/v1/query/web-analytics/visits/count", 200, F.VISITS],
    ["/runtime-logs", 200, F.RUNTIME_LOG],
  ]);
  const env = { MONITOR_VERCEL_TOKEN: "vercel-test-token", MONITOR_VERCEL_PROJECT_ID: "prj_demo", MONITOR_VERCEL_TEAM_ID: "team_demo" };
  const p = await V.vercelPart({ env, fetchImpl, now: NOW });
  assert.equal(p.note, null);
  const m = Object.fromEntries(p.metrics.map((x) => [x.key, x.value]));
  assert.deepEqual(m, { deployments: 2, runtime_errors: 1, runtime_5xx: 2, log_lines: 3, attacks: 1, pageviews: 1234, visitors: 56 });
  assert.deepEqual(p.lists.deployments[0], { created: new Date(1_793_000_000_000).toISOString(), state: "READY", target: "production", error: "", id: "dpl_prod1" });
  assert.equal(p.lists.deployments[1].target, "preview");
  assert.deepEqual(p.lists.runtimeErrors.map((r) => [r.level, r.status, r.route]), [["warning", 504, "/api/terms/[id]"], ["error", 500, "/api/terms/[id]/runs"]]);
  const text = JSON.stringify(p);
  for (const leak of ["x00000003", "TypeError for student", "Fix x00000001", "AbC123xyz", "lite=1"]) assert.ok(!text.includes(leak), `${leak} kept`);
  assert.deepEqual(p.lists.attacks, [{ start: new Date(1_793_000_100_000).toISOString(), end: new Date(1_793_000_400_000).toISOString(), hosts: 1 }]);
  // GET only, with the bearer and the team; the log of the newest READY production deployment
  assert.ok(fetchImpl.calls.every((c) => !c.init.method || c.init.method === "GET"));
  assert.ok(fetchImpl.calls.every((c) => c.init.headers.authorization === "Bearer vercel-test-token"));
  assert.ok(fetchImpl.calls.every((c) => c.url.startsWith("https://api.vercel.com/") && c.url.includes("teamId=team_demo")));
  assert.ok(fetchImpl.calls.some((c) => c.url.startsWith("https://api.vercel.com/v1/projects/prj_demo/deployments/dpl_prod1/runtime-logs")));
  const views = new URL(fetchImpl.calls.find((c) => c.url.includes("visits/count")).url);
  assert.deepEqual([views.searchParams.get("since"), views.searchParams.get("until")], [String(NOW - 86_400_000), String(NOW)]);
});

test("Vercel: refusals are notes (an expired token, Web Analytics off); no production deployment, no log read", async () => {
  const fetchImpl = F.recordedFetch([
    ["/v7/deployments", 200, { deployments: [F.DEPLOYMENTS.deployments[1]], pagination: {} }],
    ["/v1/security/firewall/attack-status", 403, { error: { code: "forbidden", message: "token expired" } }],
    ["/v1/query/web-analytics/visits/count", 402, { error: { code: "payment_required" } }],
  ]);
  const p = await V.vercelPart({ env: { MONITOR_VERCEL_TOKEN: "t", MONITOR_VERCEL_PROJECT_ID: "prj_demo" }, fetchImpl, now: NOW });
  assert.equal(p.note, `${V.vercelRefused("Firewall", 403)} ${V.vercelRefused("Web Analytics", 402)}`);
  assert.deepEqual([p.metrics.find((x) => x.key === "attacks").value, p.metrics.find((x) => x.key === "pageviews").value, p.metrics.find((x) => x.key === "runtime_errors").value], [null, null, null]);
  assert.ok(!fetchImpl.calls.some((c) => c.url.includes("runtime-logs")), "no READY production deployment: no log read");
  assert.ok(!fetchImpl.calls.some((c) => c.url.includes("teamId")), "no team set, no teamId sent");
});

test("runtimeLogSummary: counts errors and 5xx, keeps level, status, source and the route pattern; skips lines that aren't JSON", () => {
  const s = V.runtimeLogSummary([...F.RUNTIME_LOG.split("\n"), "not json", ""]);
  assert.deepEqual([s.errors, s.serverErrors, s.read, s.rows.length], [1, 2, 3, 2]);
  assert.deepEqual(Object.keys(s.rows[0]).sort(), ["at", "level", "route", "source", "status"]);
});
