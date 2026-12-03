// Round 10 (O2): Settings › System's round 10 lines in plain words (the browser's; pure, so a test pins each): the
// optional settings, the platform operator's pins, Ask today and the error log. Names only, never a value; the
// operator's address never appears (the uid the owner copies into PLATFORM_OPERATOR_UID does).
import { formatEt } from "./countdown";
import { ASK_PROVIDERS, type AskProvider } from "./ask-providers";
import type { AskEngine, AskFailureReason, AskHealthView, AskTodayView, ErrorLogView, FailureLogStatsView, OperatorStatusView, OptionalEnvState } from "./types";

type Tone = "ok" | "warn" | "bad" | "info";

/** One optional setting: off until set, so "off" is never a problem. */
export function optionalEnvWords(name: string, state: OptionalEnvState): { words: string; tone: Tone } {
  if (state === "set") return { words: "set", tone: "ok" };
  if (state === "off") return { words: "off (not set)", tone: "info" };
  if (name === "PLATFORM_OPERATOR_EMAIL") return { words: "set but ignored (a .edu address, or not one exact address)", tone: "warn" };
  if (name.startsWith("PLATFORM_OPERATOR_") || name === "MONITOR_ALLOWED_IPS") return { words: "set but ignored (no platform operator is configured)", tone: "warn" };
  if (name === "MONITOR_GCP_SERVICE_ACCOUNT") return { words: "set but ignored (not a service account key)", tone: "warn" };
  if (name.startsWith("MONITOR_VERCEL_")) return { words: "set but ignored (the panel needs MONITOR_VERCEL_TOKEN and MONITOR_VERCEL_PROJECT_ID)", tone: "warn" };
  if (name === "ASK_DAILY_BUDGET_USD") return { words: "set but ignored (not a number of dollars; the default applies)", tone: "warn" };
  if (name === "NEXT_PUBLIC_WEB_ANALYTICS") return { words: "set but ignored (only 1 turns it on)", tone: "warn" };
  return { words: "set but ignored", tone: "warn" };
}

/** The platform operator's lines: where the uid pin comes from (and what to do), the Google id pin. */
export function operatorLines(op: OperatorStatusView): { text: string; tone: Tone }[] {
  const lines: { text: string; tone: Tone }[] = [];
  if (op.uid === "env") lines.push({ text: "A platform operator is configured, and its account is pinned by PLATFORM_OPERATOR_UID.", tone: "ok" });
  else if (op.uid === "captured")
    lines.push({
      text: `A platform operator is configured. Its account was pinned at its first sign-in${op.capturedAt ? ` (${formatEt(op.capturedAt)})` : ""}: uid ${op.capturedUid}. Set PLATFORM_OPERATOR_UID to this uid to pin it for good.`,
      tone: "warn",
    });
  else lines.push({ text: "A platform operator is configured but hasn't signed in yet; its account is pinned at its first verified Google sign-in (the activity record and the Monitor show it).", tone: "info" });
  lines.push({
    text:
      op.googleSub === "env"
        ? "Its Google account id is pinned by PLATFORM_OPERATOR_GOOGLE_SUB."
        : op.googleSub === "captured"
          ? "Its Google account id was pinned with the uid."
          : "Its Google account id isn't pinned yet.",
    tone: "info",
  });
  return lines;
}

const usd = (n: number): string => `$${n.toFixed(n > 0 && n < 0.01 ? 4 : 2)}`;
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** Ask today: spending over the workspaces (what calls settled to, and what calls still running hold: both count
 *  against the budget, round 2 H), then this server's own counts since it started. */
export function askTodayLines(ask: AskTodayView | null | undefined): string[] {
  if (!ask) return ["Ask today: couldn't be read just now."];
  const held = ask.reservedUsd > 0 ? ` spent and ${usd(ask.reservedUsd)} held by calls still running` : "";
  const spend =
    ask.workspaces === 0
      ? `Ask today: no model calls yet (budget ${usd(ask.budgetUsd)} and ${count(ask.callsMax, "call")} per workspace, reset at midnight Pacific).`
      : `Ask today: ${usd(ask.spentUsd)}${held} over ${count(ask.calls, "model call")} in ${count(ask.workspaces, "workspace")} (budget ${usd(ask.budgetUsd)} and ${count(ask.callsMax, "call")} per workspace)${ask.exhausted ? `; used up in ${count(ask.exhausted, "workspace")}` : ""}.`;
  const s = ask.stats;
  return [spend, `This server since ${formatEt(s.since)}: ${count(s.calls, "model call")}, ${s.timeouts} timed out, ${s.failures} failed, ${count(s.budgetRefusals, "refusal")} for the budget.`];
}

/** The error log: the kinds kept, then this server's numbers since it started. */
export function errorLogLines(log: ErrorLogView | undefined): string[] {
  if (!log) return [];
  const s = log.stats;
  const kept = log.docs === null ? "Error log: the count couldn't be read just now." : `Error log: ${count(log.docs, "kind")} of error kept; each failure, with who met it and when, is under Records › Logs.`;
  const extra = [s.waiting ? `${s.waiting} waiting to be written` : "", s.quota || s.busy ? `${s.quota + s.busy} quota or busy answers counted here only` : "", s.failed ? `${s.failed} writes failed` : ""].filter(Boolean);
  return [kept, `This server since ${formatEt(s.since)}: ${count(s.recorded, "error")} recorded, ${s.writesToday} of 200 writes used today${extra.length ? `; ${extra.join("; ")}` : ""}.`, ...failureLogLines(log.failures)];
}

/** 2026-11-09: the owner's failure log on this server (Records › Logs): its writes today, and, when it has stopped for
 *  the day (the quota) or paused (late writes), that new failures are counted here and written later. */
export function failureLogLines(f: FailureLogStatsView | undefined): string[] {
  if (!f) return [];
  const why = f.stoppedForToday
    ? "stopped for today: the database's daily limit refused a write; it writes again after midnight Pacific"
    : f.pausedUntil
      ? `paused until ${formatEt(f.pausedUntil)}: its writes were slow`
      : "";
  const extra = [f.waiting ? `${f.waiting} waiting to be written` : "", f.failed ? `${f.failed} writes failed` : "", f.dropped ? `${f.dropped} let go (memory full)` : ""].filter(Boolean);
  return [`Records › Logs on this server: ${count(f.recorded, "failure")} recorded, ${f.writesToday} of 150 writes used today${why ? `; ${why}` : ""}${extra.length ? `; ${extra.join("; ")}` : ""}.`];
}

// ---------- Ask's engine (2026-11-09) ----------
// 2026-11-14: the API model's engine is stored as "anthropic" whichever provider answers; the lines name the provider
// of the first key (AskHealthView.provider: Groq or Anthropic), and a skipped key's own. Re-review, the same day: the
// walk can cross providers (a saved key, then each server key in turn), so the last answer and a takeover's reason
// name the provider recorded with them. Re-review 2: so do a skipped key and today's counts (one provider's name only
// when all of them came from its keys), and nothing recorded without one is named after the keys in use now: a key
// replaced mid-day left its no-credit counts and breaker read as the new Groq key's. Unknown is "the model service".
// The server keys' variable names come from the view (AskHealthView.serverKeys, skipping[].envKey), never from here.
const ENGINE_NAME: Record<AskEngine, (who: string) => string> = {
  anthropic: (who) => who,
  local_backup: () => "the backup on staff computers",
  data_answer: () => "the schedule's own answers (no model)",
  fallback_message: () => "none (typed commands and the schedule's own answers only)",
};
const ENGINE_COUNT: Record<AskEngine, (who: string) => string> = { anthropic: (who) => `by ${who}`, local_backup: () => "by the backup", data_answer: () => "by the schedule's own answers", fallback_message: () => "with the message only" };
const REASON_COUNT: Record<AskFailureReason, string> = {
  no_key: "no usable key",
  bad_key: "key refused",
  no_credit: "no credit left",
  rate_limited: "rate limit",
  timeout: "timed out",
  api_down: "API down",
  request_too_large: "too large for one call",
  cut_off: "answer cut off",
  budget: "budget used up",
  other: "other error",
};

/** "X isn't set", "neither X nor Y is set", "none of X, Y, Z is set": the variables as the view names them. */
function unsetWords(names: string[]): string {
  if (names.length === 1) return `${names[0]} isn't set`;
  if (names.length === 2) return `neither ${names[0]} nor ${names[1]} is set`;
  return `none of ${names.join(", ")} is set`;
}

/** Why the API model couldn't answer, in plain words, naming `provider` (the view's own by default; null: not known,
 *  said as the model service); the server keys described by their shape, never their characters. */
export function askReasonWords(reason: AskFailureReason | null, status: number | null, h: Pick<AskHealthView, "keySource" | "serverKeys" | "provider">, provider: AskProvider | null = h.provider): string {
  const code = status ? ` (HTTP ${status})` : "";
  const who = provider ? ASK_PROVIDERS[provider].name : "the model service";
  switch (reason) {
    case "no_key": {
      const keys = h.serverKeys ?? []; // an older server's answer has none
      const bad = keys.find((k) => k.state === "malformed");
      if (bad?.state === "malformed") return `the server's ${bad.envKey} isn't in the expected ${ASK_PROVIDERS[bad.provider].prefix}… format: ${bad.problem}`;
      const unset = keys.filter((k) => k.state === "not_set").map((k) => k.envKey);
      if (h.keySource === "none" && unset.length) return `no model key is set: none is saved under Settings › Model key, and ${unsetWords(unset)}`;
      return "no model key could be used";
    }
    case "bad_key":
      return `${who} refused the key${code}`;
    case "no_credit":
      return provider ? `the ${who} account has no credit left${code}` : `the model service's account has no credit left${code}`;
    case "rate_limited":
      return `${who}'s rate limit was reached (HTTP 429)`;
    case "timeout":
      return `${who} didn't answer within 20 seconds`;
    case "api_down":
      return `${who}'s API couldn't be reached${status ? code : " (no connection)"}`;
    case "request_too_large":
      return `the question was larger than ${who} takes in one call${code}`;
    case "cut_off":
      return `${who}'s answer was cut off at the output limit`;
    case "budget":
      return "the workspace's daily Ask budget was used up";
    case "other":
      return `${who} answered with an error the app doesn't name${code}`;
    default:
      return "not recorded";
  }
}

/** Settings › System's Ask engine lines: which engine answers and why, today's counts, the key in use and the server's
 *  key by its shape, a saved key the provider refused, and a key Ask is skipping for now. Never a key character. */
export function askHealthLines(h: AskHealthView | null | undefined): { text: string; tone: Tone }[] {
  if (h === null) return [{ text: "Ask's engine: couldn't be read just now.", tone: "warn" }];
  if (!h) return [];
  // an older server's answer (this build's tab after a rollback) has neither: no line for them, never a crash
  const serverKeys = h.serverKeys ?? [];
  const serverKeyRefused = h.serverKeyRefused ?? [];
  const lines: { text: string; tone: Tone }[] = [];
  const who = ASK_PROVIDERS[h.provider].name;
  // whose key an answer, a failure or a count came from: only as recorded with it (null: the model service)
  const noun = (p: AskProvider | null | undefined): string => (p ? ASK_PROVIDERS[p].name : "model service");
  const named = (p: AskProvider | null | undefined): string => (p ? ASK_PROVIDERS[p].name : "the model service");
  const lastApi = h.lastAnthropicAt ? `last ${noun(h.lastApiProvider)} answer ${formatEt(h.lastAnthropicAt)}` : `no ${noun(null)} answer recorded`;
  if (h.takeover) {
    const engine = h.last && h.last.engine !== "anthropic" ? h.last.engine : "fallback_message";
    lines.push({ text: `Ask's engine: ${ENGINE_NAME[engine](who)} since ${formatEt(h.takeover.since)}, why: ${askReasonWords(h.takeover.reason, h.takeover.status, h, h.takeover.provider ?? null)} (${lastApi}).`, tone: "warn" });
  } else if (h.last?.engine === "anthropic") {
    const p = h.last.provider ?? null;
    const engine = !p ? "the model service" : p === h.provider ? `${who} (${h.model})` : `${ASK_PROVIDERS[p].name} (${ASK_PROVIDERS[p].model})`;
    lines.push({ text: `Ask's engine: ${engine}, last answer ${formatEt(h.last.at)}${p === h.provider ? "" : ` (${who}'s ${h.model} is tried first)`}.`, tone: "ok" });
  } else lines.push({ text: `Ask's engine: no answer recorded yet (${who}'s ${h.model} is tried first).`, tone: "info" });
  // today's counts are pooled over every key used today: named by the one provider they came from, as recorded
  const by = h.today.providers;
  const e = h.today.engines;
  const answered = (Object.keys(ENGINE_COUNT) as AskEngine[]).filter((k) => e[k] > 0).map((k) => `${e[k].toLocaleString("en-US")} ${ENGINE_COUNT[k](named(by?.engines))}`);
  const r = h.today.reasons;
  const why = (Object.keys(REASON_COUNT) as AskFailureReason[]).filter((k) => r[k] > 0).map((k) => `${r[k].toLocaleString("en-US")} ${REASON_COUNT[k]}`);
  lines.push({
    text: `Ask today (all servers, Pacific day): ${answered.length ? `answered ${answered.join(", ")}` : "no answers yet"}${why.length ? `; ${named(by?.reasons)} couldn't be used: ${why.join(", ")}` : ""}.`,
    tone: "info",
  });
  // the server key Ask uses when none is saved: the first usable one, in the order Ask tries them
  const inUse = serverKeys.find((k) => k.state === "ok");
  const source = {
    stored: "the one saved under Settings › Model key",
    server: inUse ? `the server's ${inUse.envKey} (${ASK_PROVIDERS[inUse.provider].name})` : "the server's",
    off: "none: Ask's model is switched off under Settings › Model key, and the server's keys aren't used behind it",
    none: "none usable",
  }[h.keySource];
  lines.push({ text: `Ask's key: ${source}.`, tone: "info" });
  // one line for each server key variable that is set; one line when none is
  const set = serverKeys.filter((k) => k.state !== "not_set");
  if (!set.length && serverKeys.length) {
    const none = unsetWords(serverKeys.map((k) => k.envKey));
    lines.push({ text: `${none[0].toUpperCase()}${none.slice(1)} on the server.`, tone: "info" });
  }
  for (const k of set) {
    const shape = `${ASK_PROVIDERS[k.provider].prefix}… format`;
    if (k.state === "ok") lines.push({ text: `${k.envKey} is set and in the ${shape} (${k.fp}).`, tone: "info" });
    else if (k.state === "malformed") lines.push({ text: `${k.envKey} is set but not in the ${shape} (${k.length} characters; ${k.problem}), so Ask can't use it. Correct it in the server's settings.`, tone: "bad" });
  }
  if (h.baseUrlSet) lines.push({ text: "ANTHROPIC_BASE_URL is set on the server, so Ask's calls to Anthropic go to that address instead of Anthropic's. Remove it unless that is meant.", tone: "warn" });
  if (h.storedKeyRefused) {
    // the refused key is still the saved one (askHealthView checks), so the first key: the view's provider
    const r2 = h.storedKeyRefused;
    // a server key that is another key (the saved one may hold a server variable's own value): the one tried instead.
    // 2026-11-19 (review of #149): never one that gave way too, a key refused or skipped for being refused or out of
    // credit (ask-health.ts keyGivesWay): Ask passes over it as well, so the line named a refused variable as the one
    // tried. A key skipped for a rate limit or an outage holds every key after it, so it is still the one named
    const gaveWay = new Set([...serverKeyRefused.map((r) => r.fp), ...h.skipping.filter((s) => s.reason === "bad_key" || s.reason === "no_credit").map((s) => s.fp)]);
    const alt = serverKeys.find((k) => k.state === "ok" && k.fp !== r2.fp && !gaveWay.has(k.fp));
    lines.push({
      text: `${who} refused the key saved under Settings › Model key (${r2.fp}) at ${formatEt(r2.at)}${r2.status ? ` (HTTP ${r2.status})` : ""}; ${alt ? `Ask tries ${alt.envKey} instead` : "there is no server key to try instead"}. Save a new key there, or remove it${alt ? ` to use ${alt.envKey}` : ""}.`,
      tone: "bad",
    });
  }
  // 2026-11-14 (EGM item 5): a server key the provider refused, while it is still that variable's value
  for (const r of serverKeyRefused) {
    const row = serverKeys.find((k) => k.envKey === r.envKey);
    lines.push({
      text: `${row ? ASK_PROVIDERS[row.provider].name : "The model service"} refused ${r.envKey} (${r.fp}) at ${formatEt(r.at)}${r.status ? ` (HTTP ${r.status})` : ""}: replace it in Vercel and redeploy, or paste a key under Settings › Model key.`,
      tone: "bad",
    });
  }
  // where questions go while a key is skipped: the saved key when it is in use and not skipped, else the first usable
  // server key not skipped, by its variable
  const skippedFps = new Set(h.skipping.map((s) => s.fp));
  const nextServer = serverKeys.find((k) => k.state === "ok" && !skippedFps.has(k.fp));
  const next = h.keySource === "stored" && !h.skipping.some((s) => s.source === "stored") ? "the saved key" : nextServer ? `the server's ${nextServer.envKey}` : "the other key";
  for (const s of h.skipping) {
    const whose = s.source === "stored" ? "the saved key" : s.source === "server" ? (s.envKey ? `the server's ${s.envKey}` : "the server's key") : "a key no longer in use";
    // the provider the key or its breaker recorded, never the keys in use now (re-review 2: an Anthropic key replaced by
    // a Groq one read "skipping Groq … the Groq account has no credit left")
    const name = s.provider ? `${ASK_PROVIDERS[s.provider].name} with ` : "";
    // where questions go meanwhile: another key while one can be asked (a refused key, or one with no credit, gives way
    // to the next; a server key skipped behind a saved one that works), else the backup (re-review of 2026-11-14).
    // Nothing for a key no longer in use, which Ask doesn't try anyway
    const meanwhile = !s.source ? "" : h.usable ? ` Ask still asks ${next}.` : " Questions meanwhile go to the backup, or get the plain answer.";
    lines.push({ text: `Ask is skipping ${name}${whose} (${s.fp}) until ${formatEt(s.until)}: ${askReasonWords(s.reason, s.status, h, s.provider)}.${meanwhile}`, tone: "warn" });
  }
  return lines;
}
