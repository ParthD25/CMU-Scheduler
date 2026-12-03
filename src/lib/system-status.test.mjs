// node --test src/lib/system-status.test.mjs — round 10 stream O (O2): Settings › System's round 10 rows. The optional
// settings (set / off / ignored, names only), the platform operator's pins with the captured uid (never its address),
// Ask today over the workspaces, the error log's count, the reads one view costs; the words the page shows for each; the
// operator's label in the spine. Through the REAL route on the in-memory Firestore, synthetic people only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { Timestamp } from "firebase-admin/firestore";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetOperatorPin } = await import("./operator.ts");
const { forgetAskStats } = await import("./ask-model.ts");
const { forgetErrorLog } = await import("./error-log.ts");
const { pacificDay } = await import("./audit-chain.ts");
const SS = await import("./system-status.ts");
const TX = await import("./system-text.ts");
const { meter } = await import("./chain-test.mjs");
const system = await import(new URL("../app/api/owner/system/route.ts", import.meta.url).href);

const OWNER = fx.SUPER;
const OPER = "operator@example.com";

let env;
function fresh({ pin = true } = {}) {
  process.env.PLATFORM_OPERATOR_EMAIL = OPER;
  delete process.env.PLATFORM_OPERATOR_UID;
  delete process.env.PLATFORM_OPERATOR_GOOGLE_SUB;
  env = installTestFirestore();
  fx.seedWorld(env);
  if (pin) env.seed("system/operator", { email: OPER, uid: `uid-${OPER}`, googleSub: `sub-${OPER}`, capturedAt: Timestamp.fromMillis(Date.UTC(2026, 9, 20, 15, 0)) });
  forgetOperatorPin();
  forgetAskStats();
  forgetErrorLog();
  for (const e of [OWNER, OPER, fx.ERIN]) forgetNoAccess(e);
  return env;
}
const get = (email) => fx.call(system, "GET", { email, path: "/api/owner/system" }, env);

test("optional settings: off until set, set when usable, ignored when set but unusable (names only)", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const key = JSON.stringify({ type: "service_account", client_email: "scheduler-monitor@demo-project.iam.gserviceaccount.com", private_key: privateKey, project_id: "demo-project" });
  assert.deepEqual(Object.keys(SS.optionalEnvStates({})), [...SS.OPTIONAL_ENV]);
  assert.ok(Object.values(SS.optionalEnvStates({})).every((s) => s === "off"));
  const on = SS.optionalEnvStates({
    PLATFORM_OPERATOR_EMAIL: OPER,
    PLATFORM_OPERATOR_UID: "u1",
    PLATFORM_OPERATOR_GOOGLE_SUB: "s1",
    MONITOR_ALLOWED_IPS: "10.0.0.0/8",
    MONITOR_GCP_SERVICE_ACCOUNT: Buffer.from(key).toString("base64"),
    MONITOR_VERCEL_TOKEN: "t",
    MONITOR_VERCEL_TEAM_ID: "team_x",
    MONITOR_VERCEL_PROJECT_ID: "prj_x",
    ASK_DAILY_BUDGET_USD: "0.5",
    NEXT_PUBLIC_WEB_ANALYTICS: "1",
  });
  assert.ok(Object.values(on).every((s) => s === "set"), JSON.stringify(on));
  const odd = SS.optionalEnvStates({
    PLATFORM_OPERATOR_EMAIL: "ops@school.edu", // a .edu address is staff, never the operator
    PLATFORM_OPERATOR_UID: "u1", // a pin without an operator
    MONITOR_GCP_SERVICE_ACCOUNT: '{"type":"authorized_user"}',
    MONITOR_VERCEL_TOKEN: "t", // no project
    ASK_DAILY_BUDGET_USD: "lots",
    NEXT_PUBLIC_WEB_ANALYTICS: "yes",
  });
  for (const k of ["PLATFORM_OPERATOR_EMAIL", "PLATFORM_OPERATOR_UID", "MONITOR_GCP_SERVICE_ACCOUNT", "MONITOR_VERCEL_TOKEN", "ASK_DAILY_BUDGET_USD", "NEXT_PUBLIC_WEB_ANALYTICS"]) assert.equal(odd[k], "ignored", k);
  assert.equal(odd.MONITOR_VERCEL_PROJECT_ID, "off");
  assert.equal(SS.optionalEnvStates({ ASK_DAILY_BUDGET_USD: "0" }).ASK_DAILY_BUDGET_USD, "set", "0 turns the model off: a usable value");
});

test("GET /api/owner/system: the operator's pins (the captured uid, never the address), Ask today, the error log; the operator opens it too", async () => {
  fresh();
  const day = pacificDay(Date.now());
  // round 2 H: ws1 has a call running that holds 2,000 micro-USD of its 12,000
  env.seed(`ask_budget/ws1_${day}`, { workspaceId: "ws1", day, microUsd: 12_000, reservations: { a: 2_000, b: 0 }, calls: 7 });
  env.seed(`ask_budget/ws2_${day}`, { workspaceId: "ws2", day, microUsd: 250_000, calls: 30 });
  env.seed("ask_budget/ws1_2026-01-01", { workspaceId: "ws1", day: "2026-01-01", microUsd: 999_999, calls: 400 }); // another day
  for (const id of ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb", "overflow_client"]) env.seed(`error_log/${id}`, { kind: "server", route: "/api/x", count: 1 });
  const m = await meter(env, () => get(OWNER));
  const r = m.result;
  assert.equal(r.status, 200, r.text);
  // never the operator's address (the test world's uids are "uid-<address>", so the uid itself is left out of this look)
  assert.ok(!JSON.stringify({ ...r.json, operator: { ...r.json.operator, capturedUid: null } }).includes(OPER), "never the operator's address");
  assert.deepEqual(r.json.operator, { email: "set", uid: "captured", capturedUid: `uid-${OPER}`, capturedAt: "2026-10-20T15:00:00.000Z", googleSub: "captured" });
  assert.equal(r.json.optional.PLATFORM_OPERATOR_EMAIL, "set");
  assert.deepEqual(
    [r.json.ask.day, r.json.ask.spentUsd, r.json.ask.reservedUsd, r.json.ask.calls, r.json.ask.workspaces, r.json.ask.exhausted, r.json.ask.budgetUsd],
    [day, 0.26, 0.002, 37, 2, 1, 0.25],
  );
  assert.deepEqual(r.json.ask.stats.calls, 0);
  assert.equal(r.json.errorLog.docs, 3);
  assert.equal(typeof r.json.errorLog.stats.writesToday, "number");
  assert.equal(m.writes, 0);
  // auth (the owner doc), the head, the checkpoint, the secrets, system/operator, two ask_budget docs, the error log's
  // count
  assert.ok(m.reads <= 10, `${m.reads} reads`);
  console.log(`# measured: GET /api/owner/system = ${m.reads} reads with an operator, 2 workspaces on Ask today and 3 error kinds`);
  // the operator has the owner powers, so it reads the panel that discloses it
  env.token(OPER);
  assert.equal((await get(OPER)).status, 200);
  // a plain admin doesn't
  assert.equal((await get(fx.ERIN)).status, 403);
});

test("GET /api/owner/system: an env uid pin reads 'env'; no capture yet reads 'none'; no operator: no line, no read of system/operator", async () => {
  fresh();
  process.env.PLATFORM_OPERATOR_UID = `uid-${OPER}`;
  process.env.PLATFORM_OPERATOR_GOOGLE_SUB = `sub-${OPER}`;
  let r = await get(OWNER);
  assert.deepEqual([r.json.operator.uid, r.json.operator.googleSub], ["env", "env"]);
  fresh({ pin: false });
  r = await get(OWNER);
  assert.deepEqual([r.json.operator.uid, r.json.operator.capturedUid, r.json.operator.googleSub], ["none", null, "none"]);
  fresh();
  delete process.env.PLATFORM_OPERATOR_EMAIL;
  const reads = [];
  const original = env.db.doc.bind(env.db);
  env.db.doc = (path) => {
    reads.push(path);
    return original(path);
  };
  r = await get(OWNER);
  env.db.doc = original;
  assert.equal(r.json.operator, undefined);
  assert.ok(!reads.includes("system/operator"), "the pin is read only while an operator is configured");
  assert.equal(r.json.optional.PLATFORM_OPERATOR_EMAIL, "off");
  process.env.PLATFORM_OPERATOR_EMAIL = OPER;
});

test("the words: optional settings, the operator's pins, Ask today, the error log", () => {
  assert.deepEqual(TX.optionalEnvWords("MONITOR_VERCEL_TOKEN", "off"), { words: "off (not set)", tone: "info" });
  assert.deepEqual(TX.optionalEnvWords("ASK_DAILY_BUDGET_USD", "set"), { words: "set", tone: "ok" });
  assert.match(TX.optionalEnvWords("PLATFORM_OPERATOR_EMAIL", "ignored").words, /a \.edu address/);
  assert.match(TX.optionalEnvWords("PLATFORM_OPERATOR_UID", "ignored").words, /no platform operator is configured/);
  const captured = TX.operatorLines({ email: "set", uid: "captured", capturedUid: "u-123", capturedAt: "2026-10-20T15:00:00.000Z", googleSub: "captured" });
  assert.match(captured[0].text, /^A platform operator is configured\. Its account was pinned at its first sign-in \(.+\): uid u-123\. Set PLATFORM_OPERATOR_UID to this uid to pin it for good\.$/);
  assert.equal(captured[0].tone, "warn");
  assert.ok(!captured.some((l) => /email/i.test(l.text)), "no email line: the app sends none");
  const pinned = TX.operatorLines({ email: "set", uid: "env", capturedUid: null, capturedAt: null, googleSub: "env" });
  assert.deepEqual(pinned.map((l) => l.tone), ["ok", "info"]);
  const stats = { calls: 3, timeouts: 1, failures: 0, budgetRefusals: 2, since: "2026-10-28T12:00:00.000Z" };
  const [spend, mine] = TX.askTodayLines({ stats, day: "2026-10-28", budgetUsd: 0.25, callsMax: 400, spentUsd: 0.262, reservedUsd: 0, calls: 37, workspaces: 2, exhausted: 1 });
  assert.equal(spend, "Ask today: $0.26 over 37 model calls in 2 workspaces (budget $0.25 and 400 calls per workspace); used up in 1 workspace.");
  // round 2 H: what calls still running hold is said apart from what was spent (both count against the budget)
  assert.equal(
    TX.askTodayLines({ stats, day: "2026-10-28", budgetUsd: 0.25, callsMax: 400, spentUsd: 0.01, reservedUsd: 0.0056, calls: 9, workspaces: 1, exhausted: 0 })[0],
    "Ask today: $0.01 spent and $0.0056 held by calls still running over 9 model calls in 1 workspace (budget $0.25 and 400 calls per workspace).",
  );
  assert.match(mine, /^This server since .+: 3 model calls, 1 timed out, 0 failed, 2 refusals for the budget\.$/);
  assert.match(TX.askTodayLines({ stats, day: "d", budgetUsd: 0.25, callsMax: 400, spentUsd: 0, reservedUsd: 0, calls: 0, workspaces: 0, exhausted: 0 })[0], /^Ask today: no model calls yet/);
  assert.deepEqual(TX.askTodayLines(null), ["Ask today: couldn't be read just now."]);
  const log = TX.errorLogLines({ docs: 3, stats: { since: "2026-10-28T12:00:00.000Z", recorded: 5, written: 3, failed: 0, writesToday: 3, waiting: 2, quota: 1, busy: 0, refused: 0, dropped: 0 } });
  assert.equal(log[0], "Error log: 3 kinds of error kept; each failure, with who met it and when, is under Records › Logs.");
  assert.match(log[1], /5 errors recorded, 3 of 200 writes used today; 2 waiting to be written; 1 quota or busy answers counted here only\.$/);
});

test("the page: System lists the optional settings, the operator's lines, Ask today and the error log; the spine names the operator", () => {
  const panel = readFileSync(new URL("../app/(app)/settings/SystemPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /\{\[\.\.\.askTodayLines\(data\.ask\), \.\.\.errorLogLines\(data\.errorLog\)\]\.map\(/);
  assert.match(panel, /\{data\.operator && \(/);
  assert.match(panel, /Optional server settings \(each feature is off until its setting is set\)/);
  const shell = readFileSync(new URL("../components/AppShell.tsx", import.meta.url), "utf8");
  assert.match(shell, /owner \? "App owner · Super admin" : coOwner \? "Co-owner · Super admin" : operator \? "Platform operator · Super admin" : ROLE_LABEL\[role\]/);
  // Settings' header names the operator's share of the owner tools (never the owner's own)
  const settings = readFileSync(new URL("../app/(app)/settings/page.tsx", import.meta.url), "utf8");
  assert.match(settings, /: operator\n\s+\? ", and the App owner's tools the platform operator shares: the Ask model key and the system checks\."/);
  // the route only answers what the shared builder builds (the Monitor uses the same one)
  const route = readFileSync(new URL("../app/api/owner/system/route.ts", import.meta.url), "utf8");
  assert.match(route, /return json\(await systemStatus\(\)\);/);
});
