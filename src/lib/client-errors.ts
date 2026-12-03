// Browser (round 10, F3). The errors this tab meets, sent to POST /api/errors for the error log (error-log.ts):
//   - window "error" (an uncaught throw in this site's own scripts) and "unhandledrejection" (a promise nobody caught),
//     while AppProvider or AdvisorProvider has someone with a role signed in (installClientErrors; the route wants a
//     role). An answer from the server (an ApiError: it has a status; the server logs its own 5xx, and api.engine
//     reports the engine's), a Stop, a browser extension's error and the browser's detail-less "Script error." are not
//     this tab's bugs, and aren't sent.
//   - An engine call that failed with a 500, a 502, a 504 or its time limit (api.engine → reportEngineFailure), kind
//     "engine". The engine's own 500 counts (round 10 review): api/engine.py only prints it to the platform's log.
//   - 2026-11-09 (the owner's Logs): a crash an error boundary caught (reportCrash: src/app/(app)/error.tsx "page",
//     src/app/global-error.tsx "app"), and an Upload or Google Drive failure (reportFailure: a code from a fixed list
//     and how many files, never a file name or the browser's words). Each may carry the term on screen (its id).
// Each kind of error is sent once per tab, at most 10 reports per tab per hour, with keepalive (api.sendErrorReport), so
// a report survives the page closing; a failed send is dropped, never reported in turn. The page's path goes as a
// pattern (no query, no hash, ids as [id]); the server scrubs the message and keeps only the top frame of the stack.
// No window access at import (api.ts imports this; node tests load both).
import { cutWhole } from "./choices";
import type { ErrorReportBody } from "./types";

export const CLIENT_ERRORS_PER_HOUR = 10;
const HOUR_MS = 3_600_000;
/** What a report carries at most (the route takes 4 KB; the server keeps 120 characters of the message). */
export const CLIENT_MESSAGE_MAX = 500;
export const CLIENT_STACK_MAX = 2_000;
/** Kinds remembered per tab for the dedupe. */
const SEEN_MAX = 200;

/** The page's path as a pattern (pure, tested in node): no query or hash, at most 10 segments, and a segment that isn't
 *  a lower-case word is [id] ("/advisor/AbC123?x=1" → "/advisor/[id]"). The server applies its own, stricter list. */
export function pathPattern(pathname: string): string {
  const bare = String(pathname ?? "").split(/[?#]/)[0] ?? "";
  const parts = bare
    .split("/")
    .filter(Boolean)
    .slice(0, 10)
    .map((s) => (/^[a-z][a-z-]{0,23}$/.test(s) ? s : "[id]"));
  return `/${parts.join("/")}`;
}

/** One tab's sender (pure apart from `send`, tested in node): each kind of error once (dedupe), at most `perHour` an
 *  hour. True when the report went to `send`. A throw or a failure from `send` is dropped. */
export function createReporter(send: (body: ErrorReportBody) => unknown, now: () => number = Date.now, perHour = CLIENT_ERRORS_PER_HOUR) {
  const seen = new Set<string>();
  let sent: number[] = [];
  /** `via`: another sender for this one report (an error boundary's, which may run while no provider is mounted). */
  return (body: ErrorReportBody, via?: (body: ErrorReportBody) => unknown): boolean => {
    const t = now();
    const key =
      body.kind === "client"
        ? `client|${body.route}|${body.name}|${body.message}|${body.crash ?? ""}`
        : body.kind === "engine"
          ? body.op === "schedule" && body.termId
            ? `engine|schedule|${body.termId}|${body.status}|${Math.floor(t / 86_400_000)}`
            : `engine|${body.route}|${body.op}|${body.status}`
          : `${body.kind}|${body.route}|${body.code}`;
    if (seen.has(key)) return false;
    sent = sent.filter((at) => at > t - HOUR_MS);
    if (sent.length >= perHour) return false;
    if (seen.size >= SEEN_MAX) seen.clear();
    seen.add(key);
    sent.push(t);
    try {
      void Promise.resolve((via ?? send)(body)).catch(() => undefined);
    } catch {
      // a report that couldn't be sent is dropped
    }
    return true;
  };
}

/** An answer from the server (api.ApiError: a status and a code), or a Stop: not this tab's bug. Duck-typed, so this
 *  module needs nothing from api.ts (which imports it). */
const notABug = (reason: unknown): boolean => {
  const r = reason as { status?: unknown; code?: unknown; name?: unknown } | null;
  return !!r && typeof r === "object" && ((typeof r.status === "number" && "code" in r) || r.name === "AbortError");
};

/** The report for what window "error" or "unhandledrejection" carried (pure, tested in node), or null when there is
 *  nothing of this tab's to send. `fallback` is the event's own message (an ErrorEvent's), for a throw of no Error. */
export function clientReport(reason: unknown, fallback: string, route: string): ErrorReportBody | null {
  if (notABug(reason)) return null;
  const err = reason instanceof Error ? reason : null;
  // round 8: each cut before a character, never inside an emoji (the server drops a lone half from a message)
  const message = cutWhole(err ? err.message : typeof reason === "string" ? reason : fallback || "", CLIENT_MESSAGE_MAX);
  if (!err && !message) return null;
  if (/^(?:Uncaught )?Script error\.?$/.test(message) || /ResizeObserver loop/.test(message)) return null;
  const name = cutWhole(err?.name || "Error", 60);
  const stack = typeof err?.stack === "string" ? cutWhole(err.stack, CLIENT_STACK_MAX) : undefined;
  return { kind: "client", route, name, message, ...(stack ? { stack } : {}) };
}

let sender: ((body: ErrorReportBody) => unknown) | null = null;
let installs = 0;
const report = createReporter((body) => sender?.(body));
const here = () => pathPattern(window.location.pathname);

/** Listen for this tab's errors and send them with `send` (api.sendErrorReport) until the returned function is called.
 *  AppProvider and AdvisorProvider call it once someone with a role is signed in. The dedupe and the hourly count
 *  belong to the tab, so a provider mounted again starts from where they were. */
export function installClientErrors(send: (body: ErrorReportBody) => unknown): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onError = (ev: ErrorEvent) => {
    // another origin's script (an extension, an embed): not this site's code
    if (ev.filename && !ev.filename.startsWith(window.location.origin)) return;
    const body = clientReport(ev.error, ev.message, here());
    if (body) report({ ...body, ...termOf(currentTermId) });
  };
  const onRejection = (ev: PromiseRejectionEvent) => {
    const body = clientReport(ev.reason, "", here());
    if (body) report({ ...body, ...termOf(currentTermId) });
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  sender = send;
  installs += 1;
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
    installs -= 1;
    if (installs <= 0) {
      installs = 0;
      sender = null;
    }
  };
}

/** api.engine: a call that failed with a 500, a 502, a 504 or the tab's time limit (status 0, code "timeout";
 *  api.engineFailure decides), as kind "engine". Nothing is sent while no provider has installed the sender (no one
 *  signed in). */
export function reportEngineFailure(op: string, failure: { status: number; code: string | null }, termId = currentTermId): void {
  if (typeof window === "undefined" || !sender) return;
  report({ kind: "engine", route: here(), op, status: failure.status, code: failure.code, ...termOf(termId) });
}

// ---------- 2026-11-09: the owner's Logs ----------
/** The term on screen (AppProvider says which, setReportTerm), sent with each report as an id only. */
let currentTermId: string | null = null;
const termOf = (id: string | null | undefined): { termId?: string } => (id && /^[A-Za-z0-9]{1,64}$/.test(id) ? { termId: id } : {});
export function setReportTerm(id: string | null): void {
  currentTermId = id;
}

/** The body for a crash an error boundary caught (pure, tested in node), or null when it is no bug of this tab's. */
export function crashReport(error: unknown, crash: "page" | "app", route: string, termId?: string | null): ErrorReportBody | null {
  const body = clientReport(error, "", route);
  return body && body.kind === "client" ? { ...body, crash, ...termOf(termId ?? currentTermId) } : null;
}

/** An error boundary caught a crash: sent once (the dedupe), through `send` when given (global-error.tsx runs after the
 *  providers are gone), else the installed sender. */
export function reportCrash(error: unknown, crash: "page" | "app", send?: (body: ErrorReportBody) => unknown): void {
  if (typeof window === "undefined") return;
  const body = crashReport(error, crash, here());
  const via = send ?? sender;
  if (body && via) report(body, via);
}

/** An Upload or Google Drive failure (codes: failure-text.ts FAILURE_REPORT_CODES), with its status when the server
 *  answered one and how many files (1 to 50). Never the file names or the problem's words: those may name students. */
export function reportFailure(kind: "upload" | "drive", code: string, opts: { status?: number | null; count?: number } = {}): void {
  if (typeof window === "undefined" || !sender) return;
  const count = opts.count && opts.count > 1 ? { count: Math.min(50, Math.floor(opts.count)) } : {};
  const status = typeof opts.status === "number" && Number.isInteger(opts.status) && opts.status >= 0 && opts.status <= 599 ? { status: opts.status } : {};
  report({ kind, route: here(), code, ...status, ...count, ...termOf(currentTermId) });
}
