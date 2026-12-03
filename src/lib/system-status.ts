// Server only (round 10, O2). Settings › System's answer, built in one place for GET /api/owner/system (the App owner,
// co-owners and the platform operator) and the Monitor's summary (the operator), so the two never drift.
//   - The required one-time settings by NAME as set / missing / ignored (never a value), the retired ones still set,
//     the activity record's counts and checkpoint, the last quota 503 and the busy retries of this instance, and the
//     stored secrets' status (round 6 §4.1, unchanged).
//   - Round 10: the OPTIONAL settings (the platform operator's, the Monitor's, Ask's budget, Web Analytics) as set / off
//     / ignored: each feature is off until its setting is set, so "off" is never a setup problem; the operator's pins
//     (env, captured at its first sign-in, or none) with the captured uid for the owner to copy into
//     PLATFORM_OPERATOR_UID; Ask today (this instance's calls, timeouts, failures and budget refusals, and today's
//     spending over the workspaces); the error log (this instance's numbers and the docs kept).
//   - Cost: the chain head and the checkpoint (2), the secrets doc (1, cached 30 s), system/operator (1, only while an
//     operator is configured), today's ask_budget docs (one per workspace that used Ask today; 1 when none), the error
//     log's count (1 per 1,000 docs), system/ask_health (1): about 8 reads.
//   - 2026-11-09: Ask's engine (ask-health.ts askHealthView): which engine answered last and since when something else
//     stands in, why, today's counts by engine and by reason, the key source, and the server's key by its shape only.
//     2026-11-14: the model and its provider are the first key's (Groq or Anthropic), worked out by askHealthView; the
//     server's keys are GROQ_API_KEY and ANTHROPIC_API_KEY, one shape line each (secrets.ts serverKeyShapes).
import type { Firestore } from "firebase-admin/firestore";
import { ASK_BUDGET, ASK_DAILY_CALLS_MAX, askBudgetStatus, askDailyBudgetUsd, askStats } from "./ask-model";
import { askHealthView } from "./ask-health";
import { ASK_LEAST_RESERVE_MICRO } from "./assistant-ask";
import { chainStatus, checkpointStatus, pacificDay } from "./audit-chain";
import { serverIso, serverNow } from "./clock";
import { ERROR_LOG, errorLogStats } from "./error-log";
import { failureLogStats } from "./failure-log";
import { adminDb, contentionRetryStats, lastQuotaOutageAt, logError } from "./firebaseAdmin";
import { parseServiceAccount } from "./gcp-token";
import { OPERATOR_DOC, operatorEmail } from "./operator";
import { bootstrapEnvStillSet } from "./owner";
import { secretsStatus } from "./secrets";
import type { AskTodayView, EnvState, ErrorLogView, OperatorStatusView, OptionalEnvState, SystemStatus } from "./types";

type Env = Record<string, string | undefined>;

/** The retired settings Settings › System asks to remove at handoff. GROQ_API_KEY and ANTHROPIC_API_KEY are not
 *  retired: they are Ask's keys when none is saved under Settings › Model key (secrets.ts SERVER_KEYS). Model_Key is
 *  (2026-11-14): the name the Groq key was first given in Vercel, which nothing reads; its value goes in GROQ_API_KEY. */
export const RETIRED_ENV = ["SUPER_ADMIN_EMAILS", "SMTP_URL", "RESEND_API_KEY", "EMAIL_FROM", "EMAIL_REPLY_TO", "APP_URL", "ASSISTANT_LLM", "NEXT_PUBLIC_ASSISTANT_LLM", "REAL_DATA_APPROVED", "Model_Key"] as const;

/** Round 10 (O2): the optional settings, in the order Settings › System lists them. */
export const OPTIONAL_ENV = [
  "PLATFORM_OPERATOR_EMAIL",
  "PLATFORM_OPERATOR_UID",
  "PLATFORM_OPERATOR_GOOGLE_SUB",
  "MONITOR_ALLOWED_IPS",
  "MONITOR_GCP_SERVICE_ACCOUNT",
  "MONITOR_VERCEL_TOKEN",
  "MONITOR_VERCEL_TEAM_ID",
  "MONITOR_VERCEL_PROJECT_ID",
  "ASK_DAILY_BUDGET_USD",
  "NEXT_PUBLIC_WEB_ANALYTICS",
] as const;

const filled = (v: string | undefined): boolean => !!(v ?? "").trim();

/** Each optional setting as "set", "off" (not set: the feature is off) or "ignored" (set but not usable: a .edu or
 *  malformed operator address, a pin without the operator, a key that isn't a service account key, a budget that isn't
 *  a number ≥ 0, Web Analytics other than "1", a Vercel token without its project). Names only, never a value. */
export function optionalEnvStates(env: Env = process.env): Record<string, OptionalEnvState> {
  const state = (ok: boolean, name: string): OptionalEnvState => (!filled(env[name]) ? "off" : ok ? "set" : "ignored");
  const operator = operatorEmail(env) !== null;
  const budget = Number((env.ASK_DAILY_BUDGET_USD ?? "").trim());
  const vercel = filled(env.MONITOR_VERCEL_TOKEN) && filled(env.MONITOR_VERCEL_PROJECT_ID);
  return {
    PLATFORM_OPERATOR_EMAIL: state(operator, "PLATFORM_OPERATOR_EMAIL"),
    PLATFORM_OPERATOR_UID: state(operator, "PLATFORM_OPERATOR_UID"),
    PLATFORM_OPERATOR_GOOGLE_SUB: state(operator, "PLATFORM_OPERATOR_GOOGLE_SUB"),
    MONITOR_ALLOWED_IPS: state(operator, "MONITOR_ALLOWED_IPS"),
    MONITOR_GCP_SERVICE_ACCOUNT: state(parseServiceAccount(env.MONITOR_GCP_SERVICE_ACCOUNT) !== null, "MONITOR_GCP_SERVICE_ACCOUNT"),
    MONITOR_VERCEL_TOKEN: state(vercel, "MONITOR_VERCEL_TOKEN"),
    MONITOR_VERCEL_TEAM_ID: state(vercel, "MONITOR_VERCEL_TEAM_ID"),
    MONITOR_VERCEL_PROJECT_ID: state(vercel, "MONITOR_VERCEL_PROJECT_ID"),
    ASK_DAILY_BUDGET_USD: state(Number.isFinite(budget) && budget >= 0, "ASK_DAILY_BUDGET_USD"),
    NEXT_PUBLIC_WEB_ANALYTICS: state(env.NEXT_PUBLIC_WEB_ANALYTICS?.trim() === "1", "NEXT_PUBLIC_WEB_ANALYTICS"),
  };
}

/** The platform operator's line (1 read of system/operator, only while one is configured; null when it isn't). */
export async function operatorStatus(db: Firestore, env: Env = process.env): Promise<OperatorStatusView | null> {
  const email = operatorEmail(env);
  if (!email) return null;
  const pin = (await db.doc(OPERATOR_DOC).get()).data() as Record<string, unknown> | undefined;
  const captured = pin && typeof pin.email === "string" && pin.email.toLowerCase() === email && typeof pin.uid === "string" && pin.uid ? pin : null;
  const at = captured?.capturedAt as { toDate?: () => Date } | undefined;
  return {
    email: "set",
    uid: filled(env.PLATFORM_OPERATOR_UID) ? "env" : captured ? "captured" : "none",
    capturedUid: captured ? (captured.uid as string) : null,
    capturedAt: typeof at?.toDate === "function" ? at.toDate().toISOString() : null,
    googleSub: filled(env.PLATFORM_OPERATOR_GOOGLE_SUB) ? "env" : typeof captured?.googleSub === "string" && captured.googleSub ? "captured" : "none",
  };
}

/** Ask today: this instance's counts and today's spending summed over the workspaces (one equality query on the Pacific
 *  day: a read per workspace that used Ask today). null when the query fails (logged; the rest still answers). */
export async function askToday(db: Firestore, now = serverNow()): Promise<AskTodayView | null> {
  const day = pacificDay(now);
  try {
    const snap = await db.collection(ASK_BUDGET).where("day", "==", day).get();
    const days = snap.docs.map((d) => askBudgetStatus(String(d.get("workspaceId") ?? ""), day, d.data(), ASK_LEAST_RESERVE_MICRO));
    return {
      stats: askStats(),
      day,
      budgetUsd: askDailyBudgetUsd(),
      callsMax: ASK_DAILY_CALLS_MAX,
      spentUsd: days.reduce((n, d) => n + d.spentUsd, 0),
      reservedUsd: days.reduce((n, d) => n + d.reservedUsd, 0),
      calls: days.reduce((n, d) => n + d.calls, 0),
      workspaces: days.length,
      exhausted: days.filter((d) => d.exhausted).length,
    };
  } catch (err) {
    logError(err);
    return null;
  }
}

/** The error log: this instance's numbers and the docs kept (a count query, 1 read per 1,000 docs; null when it fails). */
export async function errorLogView(db: Firestore): Promise<ErrorLogView> {
  let docs: number | null = null;
  try {
    docs = (await db.collection(ERROR_LOG).count().get()).data().count;
  } catch (err) {
    logError(err);
  }
  return { stats: errorLogStats(), docs, failures: failureLogStats() };
}

/** The whole Settings › System answer. */
export async function systemStatus(env: Env = process.env): Promise<SystemStatus> {
  const set = (name: string): EnvState => (filled(env[name]) ? "set" : "missing");
  const db = adminDb();
  const [chain, verify, secrets, operator, ask, errorLog, askHealth] = await Promise.all([
    chainStatus(db),
    checkpointStatus(db),
    secretsStatus(),
    operatorStatus(db, env),
    askToday(db),
    errorLogView(db),
    askHealthView().catch((err: unknown) => {
      logError(err);
      return null;
    }),
  ]);
  return {
    serverNow: serverIso(),
    env: {
      FIREBASE_SERVICE_ACCOUNT: env.FIRESTORE_EMULATOR_HOST ? "ignored" : set("FIREBASE_SERVICE_ACCOUNT"),
      SIGNIN_AUDIT_KEY: set("SIGNIN_AUDIT_KEY"),
      AUDIT_HMAC_KEYS: chain.keyConfigured ? "set" : "missing",
      DEVICE_KEY: set("DEVICE_KEY"),
      SETTINGS_KEY: set("SETTINGS_KEY"),
      NEXT_PUBLIC_FIREBASE_API_KEY: set("NEXT_PUBLIC_FIREBASE_API_KEY"),
      NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: set("NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN"),
      NEXT_PUBLIC_FIREBASE_PROJECT_ID: set("NEXT_PUBLIC_FIREBASE_PROJECT_ID"),
      NEXT_PUBLIC_FIREBASE_APP_ID: set("NEXT_PUBLIC_FIREBASE_APP_ID"),
      FIREBASE_STORAGE_BUCKET: set("FIREBASE_STORAGE_BUCKET") === "set" ? "set" : "ignored",
      BOOTSTRAP_OWNER_EMAIL: bootstrapEnvStillSet() ? "ignored" : "missing",
    } satisfies Record<string, EnvState>,
    retiredStillSet: RETIRED_ENV.filter((name) => filled(env[name])),
    bootstrapEnvStillSet: bootstrapEnvStillSet(),
    chain: { ...chain, ...verify },
    lastQuotaOutageAt: lastQuotaOutageAt(),
    contentionRetries: contentionRetryStats(),
    secrets,
    optional: optionalEnvStates(env),
    ...(operator ? { operator } : {}),
    ask,
    askHealth,
    errorLog,
  };
}
