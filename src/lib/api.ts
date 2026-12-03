// Typed client for docs/API_CONTRACT.md. Browser only (uses the Firebase client SDK for the bearer token).
import { GoogleAuthProvider, reauthenticateWithPopup } from "firebase/auth";
import { isDenial } from "./access-state";
import { fetchWithTokenRetry } from "./auth-retry";
import { reportEngineFailure } from "./client-errors";
import { datedFileName, filenameFromDisposition } from "./file-download";
import { firebaseAuth } from "./firebase";
import { trackBusy } from "./idle";
import { noteFailure } from "./quota-text";
import { roomCapsSaved } from "./room-caps-signal";
import { cutWhole, type ChoiceItem, type ChoiceOrigin, type ChoiceState } from "./choices";
import type { SheetQuestion, SheetQuestionKind } from "./sheet-questions";
import type { ProgramRecipients } from "./program-message";
import type * as T from "./types";
export { fileDownloadPath as fileDownloadUrl, filesZipPath as filesZipUrl } from "./file-download";

export class ApiError extends Error {
  readonly status: number;
  /** "access_ended" | "no_access" | "ownership_transferred" on a 403 that means the account has no access at all
   *  (firebaseAdmin.noAccessError); "reauth_required" on a 401 asking for a fresh Google sign-in (round 6). */
  readonly code: string | null;
  /** Round 2 review (2026-10-31): on code "over_capacity", the section keys the message names (to confirm by key);
   *  on "master_lock" the pairs; on "over_room" the rooms asked about (none: the room is a refusal, not a question). */
  readonly pushed: string[] | null;
  constructor(message: string, status: number, code: string | null = null, pushed: string[] | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.pushed = pushed;
  }
}

/** The sign-in or the access itself is gone (not one term, program or student refused): any 401, or a 403 the server
 *  coded "access_ended", "no_access" or (round 6, the former App owner) "ownership_transferred". An open tab locks on it.
 *  A 401 "reauth_required" is not a lock: the owner-only call that got it asks for a fresh sign-in (withFreshSignIn). */
export const accessDenied = (e: unknown): e is ApiError =>
  e instanceof ApiError && !reauthRequired(e) && isDenial(e.status, e.code);

/** The server wants a sign-in at most 5 minutes old before an owner-only action (transfer, secrets, permanent delete). */
export const reauthRequired = (e: unknown): boolean => e instanceof ApiError && e.status === 401 && e.code === "reauth_required";

/** "Confirm it's you": Google sign-in again for the signed-in account (the account picker opens on it), then a fresh
 *  ID token, so the server sees a new auth_time. Run it from a click (browsers block pop-ups that aren't). */
export async function reauthenticate(): Promise<void> {
  const auth = firebaseAuth();
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) throw new ApiError("Sign in first.", 401);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account", login_hint: user.email ?? "" });
  try {
    await reauthenticateWithPopup(user, provider);
  } catch (e) {
    const code = String((e as { code?: unknown } | null)?.code ?? "");
    if (code === "auth/user-mismatch") throw new ApiError(`That was a different Google account. Choose ${user.email ?? "your own account"} to confirm it's you.`, 400);
    if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") throw new ApiError("The Google window closed before you confirmed. Nothing was changed.", 400);
    if (code === "auth/popup-blocked") throw new ApiError("The Google window was blocked. Allow pop-ups for this site and try again.", 400);
    throw new ApiError("Google couldn't confirm it's you. Nothing was changed; try again.", 400);
  }
  await user.getIdToken(true);
}

/** Run an owner-only call; if the server answers 401 "reauth_required", confirm it's you (`reauth`) and retry ONCE. A
 *  second refusal is returned as it is. Pure apart from the two callbacks (tested in node). */
export async function retryAfterReauth<R>(call: () => Promise<R>, reauth: () => Promise<void>): Promise<R> {
  try {
    return await call();
  } catch (e) {
    if (!reauthRequired(e)) throw e;
  }
  await reauth();
  return call();
}

/** The owner-only actions' one way in: `confirmFirst` (the transfer and the permanent delete, whose dialogs say "sign in
 *  again") opens Google first; otherwise only when the server asks. Either way at most one retry. */
export async function withFreshSignIn<R>(call: () => Promise<R>, { confirmFirst = false } = {}): Promise<R> {
  if (confirmFirst) await reauthenticate();
  return retryAfterReauth(call, reauthenticate);
}

/** A file the BROWSER builds (round 6 §3.1 `data.export_client_reported`): the claim is posted first, and only once the
 *  server has recorded it is the file built. A failed claim (503: the activity record couldn't be written, or the
 *  daily limit) means no file, and a plain sentence says why. */
export async function claimThenBuild<R>(claim: () => Promise<unknown>, build: () => Promise<R> | R): Promise<R> {
  try {
    await claim();
  } catch (e) {
    const why = e instanceof Error && e.message ? e.message : "the server didn't answer";
    throw new ApiError(`The file wasn't made, because the download couldn't be recorded: ${why.replace(/\.$/, "")}.`, e instanceof ApiError ? e.status : 503, e instanceof ApiError ? e.code : null);
  }
  return build();
}

/** Copy IDs the same way: claim first, copy only once it is recorded. Where the browser can (ClipboardItem), the copy
 *  starts inside the click with its text waiting for the claim, so Safari's "only from a click" rule still holds; a
 *  failed claim fails the copy, and nothing reaches the clipboard. */
export async function copyAfterClaim(claim: () => Promise<unknown>, text: () => string): Promise<void> {
  const clip = navigator.clipboard;
  if (typeof ClipboardItem !== "undefined" && typeof clip?.write === "function") {
    const claimed = claim();
    const writing = clip.write([new ClipboardItem({ "text/plain": claimed.then(() => new Blob([text()], { type: "text/plain" })) })]);
    writing.catch(() => undefined); // a failed claim is reported below, once
    await claimThenBuild(() => claimed, () => writing);
    return;
  }
  await claimThenBuild(claim, () => clip.writeText(text()));
}

const errorCode = (data: unknown): string | null => {
  const code = (data as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
};
const pushedOf = (data: unknown): string[] | null => {
  const p = (data as { pushed?: unknown } | null)?.pushed;
  return Array.isArray(p) && p.every((k) => typeof k === "string") ? p : null;
};

/** Round 9: `keepalive` lets an autosave sent as the page is hidden or closed finish after the tab is gone (the
 *  browser caps such a body at 64 KB; a settings save is far smaller).
 *  Round 10 (F1): `signal` is the caller's Stop (an AbortController's signal), `timeoutMs` how long the call waits for
 *  its answer (REQUEST_TIMEOUT_MS unless the wrapper or the caller says otherwise), and `previewAdvisor` (A10: the
 *  platform operator's read-only preview of one advisor's view) names that advisor in a header on a GET, so the
 *  address never lands in a URL or a log line. */
export interface RequestOptions {
  keepalive?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  previewAdvisor?: string;
  accountUid?: string;
}

// ---------- round 10 (F1): every call has a time limit, and its caller may stop it ----------
/** How long a call waits for its answer. The engine stops itself at 60 seconds, so an engine call cut off here has lost
 *  its answer rather than run slowly, and any other call this long is stuck. A write cut off may still have been
 *  saved, and the words say so. */
export const REQUEST_TIMEOUT_MS = 90_000;
export const ENGINE_TIMEOUT_MS = 75_000;
export const ASK_TIMEOUT_MS = 40_000;
/** A filed workbook or a dataset can be a few MB on a slow connection. */
export const UPLOAD_TIMEOUT_MS = 120_000;
export const TIMEOUT_MESSAGE = "The server didn't answer in time; it may still have saved. Refresh to check.";
/** The caller stopped the call itself (Build's or Ask's Stop); the caller says what that means in its own words. */
export const ABORTED_MESSAGE = "Stopped.";
/** The header of the operator's advisor preview (A10: requireAdvisorView reads it, on a GET only). */
export const PREVIEW_ADVISOR_HEADER = "x-preview-advisor";

/** A call cut off by its time limit (code "timeout") or stopped by its caller (code "aborted"). */
export const timedOut = (e: unknown): e is ApiError => e instanceof ApiError && e.code === "timeout";
export const stopped = (e: unknown): e is ApiError => e instanceof ApiError && e.code === "aborted";

/** A signal that aborts after `ms` with a "TimeoutError" reason (AbortSignal.timeout, or the same by hand). */
function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const c = new AbortController();
  setTimeout(() => c.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
  return c.signal;
}

/** A signal that aborts as soon as one of `signals` does, with its reason: AbortSignal.any, or the same by hand on a
 *  browser without it (Safari before 17.4, Chrome before 116). */
function anySignal(signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
  const c = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      c.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => c.abort(s.reason), { once: true });
  }
  return c.signal;
}

/** The one signal of a call (pure, tested in node): the caller's Stop, if any, merged with the time limit. Whichever
 *  comes first aborts the fetch, and the signal's reason says which (abortedError). */
export function requestSignal(opts: RequestOptions = {}): AbortSignal {
  const ms = typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : REQUEST_TIMEOUT_MS;
  const limit = timeoutSignal(ms);
  return opts.signal ? anySignal([opts.signal, limit]) : limit;
}

/** What a call failed with, once its own signal has cut it off (pure, tested in node): the time limit becomes
 *  ApiError code "timeout", anything else that aborted it (the caller's Stop) code "aborted", both status 0, since no
 *  answer came. Any other failure, and every answer the server gave, is returned as it is. */
export function abortedError(e: unknown, signal: AbortSignal): unknown {
  if (e instanceof ApiError || !signal.aborted) return e;
  const reason = signal.reason as { name?: unknown } | null | undefined;
  return reason?.name === "TimeoutError" ? new ApiError(TIMEOUT_MESSAGE, 0, "timeout") : new ApiError(ABORTED_MESSAGE, 0, "aborted");
}

/** `opts` with `ms` as its time limit, unless the caller set one. */
const withLimit = (opts: RequestOptions | undefined, ms: number): RequestOptions => ({ ...opts, timeoutMs: opts?.timeoutMs ?? ms });

/** The fetch options of one call (pure, tested in node): the bearer token, JSON when there is a body, never cached,
 *  and `keepalive`, the signal and the preview header (a GET only) only when given. */
export function requestInit(method: string, token: string, body?: unknown, opts: RequestOptions = {}): RequestInit {
  return {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(method === "GET" && opts.previewAdvisor ? { [PREVIEW_ADVISOR_HEADER]: opts.previewAdvisor } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
    ...(opts.keepalive ? { keepalive: true } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  };
}

async function request<R>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown, callOpts: RequestOptions = {}): Promise<R> {
  const auth = firebaseAuth();
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) throw new ApiError("Sign in first.", 401);
  const requireSameAccount = () => {
    if (callOpts.accountUid && auth.currentUser?.uid !== callOpts.accountUid) {
      throw new ApiError("The signed-in account changed. Open the preview again.", 409);
    }
  };
  requireSameAccount();
  // round 10 (F1): one signal for the whole call (the token refresh's second try and reading the answer included)
  const opts = { ...callOpts, signal: requestSignal(callOpts) };
  try {
    // A 401 on a stale token refreshes the token once (getIdToken(true)) and retries; the server never answers 500 for
    // an expired or revoked sign-in.
    const sending = fetchWithTokenRetry(
      (token) => {
        requireSameAccount();
        return fetch(path, requestInit(method, token, body, opts));
      },
      (force) => user.getIdToken(force),
    );
    // security T1.3: a write in flight (an upload, a build, an edit) holds the idle sign-out until it ends (idle.ts)
    const res = await (method === "GET" ? sending : trackBusy(sending));
    const data = await res.json().catch(() => null);
    requireSameAccount();
    // cut off while the answer was being read: no answer, not an empty one
    if (data === null && opts.signal.aborted) throw opts.signal.reason;
    if (!res.ok) {
      const err = new ApiError(data?.error ?? `Request failed (${res.status}).`, res.status, errorCode(data), pushedOf(data));
      noteFailure(err); // PR Q: the daily limit raises the shell's line until the reset, whoever swallows this failure
      throw err;
    }
    return data as R;
  } catch (e) {
    throw abortedError(e, opts.signal);
  }
}

// ---------- round 8 (G04/G05, issue #108): one tab's own activity-record calls run one at a time ----------
let queueTail: Promise<unknown> = Promise.resolve();
/** Every logged change is serialized on the activity record's head document on the server, so a tab's background
 *  filings (the four run outputs after a build, the school workbooks after Convert) and its claims used to contend
 *  with each other, and with the person's own edit, until the server answered "busy". `queued(fn)` runs `fn` once the
 *  previous queued call has settled (success or failure), in call order, so a tab never races itself; what is left
 *  the server retries (firebaseAdmin.installContentionRetry). `fn`'s result and failure are the caller's as before;
 *  one failure never holds up the calls behind it. `fn` must not itself await a queued call. */
export function queued<R>(fn: () => Promise<R>): Promise<R> {
  const next = queueTail.then(fn);
  queueTail = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

// ---------- engine (snake_case on the wire; contract §0 "Casing") ----------
export { camelKeys, mapKeys, snakeKeys } from "./wire-keys";
import { camelKeys, snakeKeys } from "./wire-keys";

async function engineOnce<O extends T.EngineOp>(op: O, body: T.EngineOps[O]["req"], opts?: RequestOptions): Promise<T.EngineOps[O]["res"]> {
  return camelKeys(await request("POST", "/api/engine", snakeKeys({ op, ...body }), withLimit(opts, ENGINE_TIMEOUT_MS))) as T.EngineOps[O]["res"];
}

/** Round 10 (F1): a 504 comes from the platform, not the engine (it stopped the engine at its time limit), so it has no
 *  sentence of its own. */
export const ENGINE_TIMEOUT_TEXT = "The scheduling engine ran out of time before it answered, so nothing came back. Try again in a moment.";
export const ENGINE_RETRY_WAIT_MS = 700;

/** Round 10 (F1): whether engine() tries a failed call once more. Only a 502 or a 503: a cold start or a busy moment
 *  (the engine answers 503 only when its activity record couldn't be written, before any work). Never a 500 (a fault
 *  the retry would repeat), a 504 (the engine ran to its time limit: a retry runs it all again, and an export would be
 *  recorded twice), a time limit or a Stop here, a refusal, or a failure with no answer. */
export const engineRetryable = (e: unknown): boolean => e instanceof ApiError && (e.status === 502 || e.status === 503);

const engineError = (e: unknown): unknown => (e instanceof ApiError && e.status === 504 ? new ApiError(ENGINE_TIMEOUT_TEXT, 504, e.code) : e);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** engine()'s retry (pure apart from the two callbacks, tested in node): ONE more try, ENGINE_RETRY_WAIT_MS later,
 *  after a 502 or 503 only; a 504 is put in plain words. Never a loop. */
export async function withEngineRetry<R>(call: () => Promise<R>, wait: (ms: number) => Promise<void> = sleep): Promise<R> {
  try {
    return await call();
  } catch (e) {
    if (!engineRetryable(e)) throw engineError(e);
  }
  await wait(ENGINE_RETRY_WAIT_MS);
  try {
    return await call();
  } catch (e) {
    throw engineError(e);
  }
}

/** `p`, unless `signal` aborts first: then the call's own words for it at once (pure, tested in node; the warm-up ping
 *  isn't the caller's to stop, so it runs on in the background). */
export function unlessStopped<R>(p: Promise<R>, signal?: AbortSignal): Promise<R> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(abortedError(signal.reason, signal));
  return new Promise<R>((resolve, reject) => {
    const stop = () => reject(abortedError(signal.reason, signal));
    signal.addEventListener("abort", stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** Round 10 (F3): what engine() sends to the error log for a call that failed (pure, tested in node): a 500 (the
 *  engine's own crash: api/engine.py only prints its ref and frames to the platform's log, and no route wrapper sees
 *  it; round 10 review), a 502 (the engine didn't start), a 504 (the platform stopped it at its limit) or this tab's
 *  time limit (status 0, code "timeout"). Null for anything else: a refusal, a Stop, or a 503 (the activity log's or
 *  the quota's, kept out of the log on purpose). */
export function engineFailure(e: unknown): { status: number; code: string | null } | null {
  if (timedOut(e)) return { status: 0, code: "timeout" };
  if (e instanceof ApiError && (e.status === 500 || e.status === 502 || e.status === 504)) return { status: e.status, code: e.code };
  return null;
}

/** 2026-11-09 (the owner's Logs): whether a failure of Upload's Convert or Drive import is the tab's own to report.
 *  Only one no server saw: an error of the tab's own code (a workbook it couldn't turn into inputs) or a request that
 *  never got an answer ("Failed to fetch"). Never an ApiError: a refusal (400, 422) is the person's to fix, a route's
 *  5xx and 403 are logged by the route itself (firebaseAdmin.route), the engine's 500, 502, 504 and time limit by
 *  engine(), and a Stop is the person's choice. Pure, tested in node. */
export function tabOwnFailure(e: unknown): boolean {
  if (e instanceof ApiError) return false;
  const name = (e as { name?: unknown } | null)?.name;
  return e != null && name !== "AbortError";
}

/** One engine op: a cold start is warmed first, then the op, with one retry after a 502 or 503 (withEngineRetry; the
 *  first zip click used to 500). `opts.signal` (round 10): the caller's Stop, e.g. Build's; a stopped call fails with
 *  ApiError code "aborted" at once, warm-up included. Each try has ENGINE_TIMEOUT_MS. Round 10 (F3): a final 500, 502,
 *  504 or time limit is reported to the error log (kind "engine"); the caller still gets the error. */
export async function engine<O extends T.EngineOp>(op: O, body: T.EngineOps[O]["req"], opts?: RequestOptions & { reportTermId?: string }): Promise<T.EngineOps[O]["res"]> {
  if (op !== "ping") await unlessStopped(warmEngine(), opts?.signal);
  try {
    return await withEngineRetry(() => engineOnce(op, body, opts));
  } catch (e) {
    const failure = engineFailure(e);
    if (failure) reportEngineFailure(op, failure, opts?.reportTermId);
    throw e;
  }
}

let warming: Promise<void> | null = null;

/** Single no-retry ping so a cold Python start happens before validate/schedule/report. Failures are swallowed. */
export function warmEngine(): Promise<void> {
  if (!warming) {
    warming = engineOnce("ping", {} as T.EngineOps["ping"]["req"]).then(
      () => undefined,
      () => undefined,
    );
  }
  return warming;
}

// ---------- Next routes (camelCase, no conversion) ----------
const enc = encodeURIComponent;
const term = (t: string) => `/api/terms/${enc(t)}`;
const run = (t: string, r: string) => `${term(t)}/runs/${enc(r)}`;

/** `lite`: token + role only (the periodic access check); the full answer also lists workspaces and staff. */
export const getMe = (opts?: { lite?: boolean; changed?: boolean }) => request<T.Me>("GET", opts?.lite ? (opts.changed ? "/api/me?lite=1&changed=1" : "/api/me?lite=1") : "/api/me"); // changed (2026-11-19): the tab's listener saw its row change, so the server reads it
/** Round 11: the walkthrough was finished or dismissed (one merged write to user_prefs/{email}; idempotent). */
export const markTourDone = () => request<{ ok: true; tourDone: true }>("POST", "/api/me/tour");

export const listWorkspaces = () => request<{ workspaces: T.Workspace[] }>("GET", "/api/workspaces");
export const listWorkspaceMembers = (id: string) =>
  request<{ members: T.WorkspaceMember[] }>("GET", `/api/workspaces/${enc(id)}/members`);
export const inviteWorkspaceMember = (id: string, body: { email: string; role: "admin" | "editor" }) =>
  request<{ member: T.WorkspaceMember }>("POST", `/api/workspaces/${enc(id)}/members`, body);
export const removeWorkspaceMember = (id: string, email: string) =>
  request<{ members: T.WorkspaceMember[] }>("POST", `/api/workspaces/${enc(id)}/members`, { action: "remove", email });

export const listTerms = () => request<{ terms: T.TermWithHead[] }>("GET", "/api/terms");
/** Super admin: the soft-deleted terms (deletedBy/At); their audit logs stay readable with listAudit. */
export const listDeletedTerms = () => request<{ terms: T.TermWithHead[] }>("GET", "/api/terms?deleted=1");
export const createTerm = (body: T.CreateTermBody) => request<{ term: T.Term }>("POST", "/api/terms", body);
export const getTerm = (t: string) => request<{ term: T.Term; headRun: T.Run | null }>("GET", term(t));
/** `opts.keepalive` (round 9): an autosave flushed as the page is hidden. */
export const patchTerm = (t: string, body: T.PatchTermBody, opts?: RequestOptions) => request<{ term: T.Term }>("PATCH", term(t), body, opts);
/** Round 9: put a deleted term back (super admins; History › Restore), with the status it had before the delete. */
export const restoreTerm = (t: string) => request<{ term: T.Term }>("POST", `${term(t)}/restore`, {});
/** PR 4a review: a capacity save's answer is told to the run data in this tab (room-caps-signal.ts), which reads each
 *  room's seats as the lower of the run's and these. */
const told = <R extends T.RoomCapsAnswer>(t: string, p: Promise<R>): Promise<R> =>
  p.then((r) => {
    // a caps-only PATCH has no termSheet: omit it so the tab keeps the files it already has
    if (Array.isArray(r?.roomCaps)) roomCapsSaved(t, r.roomCaps);
    return r;
  });
/** Round 9: room capacities edited in the app (stored per workspace; any staff member who can read the term) and one
 *  room's change (admins and above; `seats: null` goes back to the room sheet's number). */
export const getRoomCaps = (t: string) => request<T.RoomCapsAnswer>("GET", `${term(t)}/rooms`);
export const setRoomCap = (t: string, body: { room: string; seats: number | null }, opts?: RequestOptions) =>
  told(t, request<T.RoomCapsAnswer>("PATCH", `${term(t)}/rooms`, body, opts));
/** 2026-11-05 (the owner's upload lifecycle rule): take one room off the workspace's rooms on file and clear its saved
 *  capacity (admins with edit access); the answer carries both lists (`roomCaps`, `roomSheet`) as they now are. */
export const removeRoom = (t: string, room: string, opts?: RequestOptions) =>
  told(t, request<T.RoomCapsAnswer>("PATCH", `${term(t)}/rooms`, { room, remove: true }, opts));
/** 2026-10-30 (Ask's Room capacity workbook): many rooms' capacities in one transaction (admins with edit access; at
 *  most 200). A room whose saved seats are no longer `expect` is skipped and named in `skipped`; the rest are saved. */
export const setRoomCaps = (t: string, rooms: T.RoomCapChange[], via?: "ask", opts?: RequestOptions) =>
  told(t, request<T.RoomCapsAnswer & T.RoomCapsBatchAnswer>("PATCH", `${term(t)}/rooms`, { rooms, ...(via ? { via } : {}) }, opts));
/** 2026-10-30: read a Room capacity workbook (the engine's `room_sheet`): its rows, errors and warnings; nothing saved. */
export const roomSheet = (file: T.FileSpec, opts?: RequestOptions) => engine("room_sheet", { file }, opts);
/** Round 10 (K4): one section's Max Enrollment in this term (admins, open terms; `max: null` goes back to the uploaded
 *  one). The same route as a room's capacity; the body says which. */
export const setSectionMax = (t: string, body: { section: string; max: number | null }, opts?: RequestOptions) =>
  request<T.RoomCapsAnswer>("PATCH", `${term(t)}/rooms`, body, opts);
/** Round 11: move one section to another room in this term (admins, open terms; `room: null` goes back to the
 *  uploaded room). The same route again; the body says which. */
export const setSectionRoom = (t: string, body: { section: string; room: string | null }, opts?: RequestOptions) =>
  request<T.RoomCapsAnswer>("PATCH", `${term(t)}/rooms`, body, opts);
/** PR 4b-1: the term's room decisions. Accept saves recommendations from a signed room check (the engine's
 *  `room_check` verdict, sent back as it came); revoke takes decisions out with every decision that depends on them
 *  and says how many went (`revoked`, 2026-11-19). Editors and above, open terms only (409 stale_room_check when the
 *  rooms changed since the check). */
export const getRoomDecisions = (t: string) => request<T.RoomDecisionsAnswer>("GET", `${term(t)}/room-decisions`);
export const acceptRoomDecisions = (t: string, verdict: T.RoomVerdict, accept: { id: string; toRoom?: string }[], opts?: RequestOptions) =>
  request<T.RoomDecisionsAnswer>("POST", `${term(t)}/room-decisions`, { action: "accept", verdict, accept }, opts);
export const revokeRoomDecisions = (t: string, ids: string[], opts?: RequestOptions) =>
  request<T.RoomDecisionsAnswer>("POST", `${term(t)}/room-decisions`, { action: "revoke", revoke: ids }, opts);
export const saveMapping = (t: string, body: T.SaveMappingBody) =>
  request<{ savedMappings: T.SavedMapping[] }>("POST", `${term(t)}/mappings`, body);

/** "Course A or course B" choices from Convert and the overrides so far (a cell with none takes its first course; nothing
 *  waits on a pick). 2026-11-21: `retired`, the picks saved under the old "which default" question, never applied. */
export const getChoices = (t: string) => request<ChoiceState>("GET", `${term(t)}/choices`);
export const syncChoices = (t: string, items: ChoiceItem[], origin?: ChoiceOrigin | null) =>
  request<ChoiceState>("POST", `${term(t)}/choices`, { action: "sync", items, ...(origin ? { origin } : {}) });
export const setChoices = (t: string, picks: { itemId: string; pick: string }[], scope: "item" | "same") =>
  request<ChoiceState>("POST", `${term(t)}/choices`, { action: "set", picks, scope });
/** 2026-11-21: `retiredOnly` clears only picks saved under the old "which default" question (an override stays). */
export const undoChoices = (t: string, itemIds: string[], opts: { retiredOnly?: boolean } = {}) =>
  request<ChoiceState>("POST", `${term(t)}/choices`, { action: "undo", itemIds, ...(opts.retiredOnly ? { retiredOnly: true } : {}) });
/** 2026-11-20: the questions about the exemptions sheet (sheet-questions.ts), stored next to the choices. Build and Mark
 *  final are refused while any has no answer. The cells' text is never sent. */
export const syncSheetQuestions = (t: string, questions: SheetQuestion[], kinds?: SheetQuestionKind[]) =>
  request<ChoiceState>("POST", `${term(t)}/choices`, { action: "sync_sheet", questions, ...(kinds ? { kinds } : {}) });
export const setSheetAnswers = (t: string, answers: { questionId: string; answer: string }[], scope: "item" | "same") =>
  request<ChoiceState>("POST", `${term(t)}/choices`, { action: "set_sheet", answers, scope });
export const undoSheetAnswers = (t: string, questionIds: string[]) =>
  request<ChoiceState>("POST", `${term(t)}/choices`, { action: "undo_sheet", questionIds });

export const listDatasets = (t: string) => request<{ datasets: T.DatasetMeta[] }>("GET", `${term(t)}/datasets`);
/** An upload's time limit (round 10): a dataset can be a few MB. PR #153: a Room capacity workbook in this save is
 *  told to the run data in this tab (room-caps-signal.ts) so an open run falls back to the new sheet without waiting
 *  for focus; the server also bumps term_live seats for other open terms. */
export const createDataset = (t: string, body: T.CreateDatasetBody) =>
  request<{ datasetId: string; created: boolean; termSheet?: T.RoomSheet | Pick<T.RoomSheet, "rooms"> | null }>(
    "POST",
    `${term(t)}/datasets`,
    body,
    { timeoutMs: UPLOAD_TIMEOUT_MS },
  ).then((r) => {
    // PR #153: the server's file seats (trimmed), including null when this upload named no real room
    if (r.termSheet !== undefined) roomCapsSaved(t, undefined, r.termSheet);
    return r;
  });
/** The dataset's meta and tables, with the Master seed stored at its upload (`masterSeed`, 2026-11-06). */
export const getDataset = (t: string, id: string) => request<T.DatasetFull>("GET", `${term(t)}/datasets/${enc(id)}`);

export const listRuns = (t: string) => request<{ runs: T.Run[] }>("GET", `${term(t)}/runs`);
export const createRun = (t: string, body: T.CreateRunBody) =>
  request<{ run: T.Run; version: T.Version }>("POST", `${term(t)}/runs`, body);
export const applyWithdrawals = (t: string, body: T.ApplyWithdrawalsBody, opts: RequestOptions) =>
  request<T.VersionData & { run: T.Run; dataset: T.Dataset }>("POST", `${term(t)}/withdrawals`, body, opts);
export const getRun = (t: string, r: string) => request<{ run: T.Run }>("GET", run(t, r));
export const patchRun = (t: string, r: string, body: T.PatchRunBody) => request<{ run: T.Run }>("PATCH", run(t, r), body);
/** A new draft from the run's head, or (round 10, V3) from `body.fromVersionId`, one of its versions. */
export const restoreRun = (t: string, r: string, body: T.RestoreRunBody) =>
  request<T.VersionData & { run: T.Run }>("POST", `${run(t, r)}/restore`, body);

/** `after` = a version number: only the newer versions. */
export const listVersions = (t: string, r: string, after?: number) => {
  const q = Number.isInteger(after) && (after as number) >= 0 && (after as number) <= 999999 ? `?after=${after}` : "";
  return request<{ versions: T.Version[] }>("GET", `${run(t, r)}/versions${q}`);
};
/** What a save may be sent again with once the person said yes (2026-11-09): the sections past their max
 *  ("over_capacity") and the Master-sheet placements it moves ("master_lock"), each by the keys the server named.
 *  2026-11-20: and the rooms it fills past their seats ("over_room"), each by its label and numbers. */
export interface SaveConfirms {
  confirmOverCapacity?: string[];
  confirmOverRoom?: string[];
  confirmMasterLocks?: string[];
}
export type ConfirmCode = "over_capacity" | "over_room" | "master_lock";
const CONFIRM_FIELD: Record<ConfirmCode, keyof SaveConfirms> = { over_capacity: "confirmOverCapacity", over_room: "confirmOverRoom", master_lock: "confirmMasterLocks" };
const isConfirmCode = (code: string | null): code is ConfirmCode => code === "over_capacity" || code === "over_room" || code === "master_lock";

/** Round 2 review (2026-10-31, policy G), generalised 2026-11-09: save with no confirmation first; when the server
 *  answers with a confirmable code ("over_capacity": each section the save pushes past its max; "master_lock": each
 *  Master-sheet placement it moves, drops or unlocks; 2026-11-20 "over_room": each room it fills past its seats),
 *  show that message and, on yes, save again confirming exactly those keys, adding to what was confirmed already (a
 *  save may need more than one). An answer with no `pushed` is a refusal and is thrown: that is how a room refused
 *  outright (an advisor's edit, an approval, one Ask proposal, a build) differs from a room asked about. null: the
 *  person said no. An answer naming only keys already confirmed is thrown too (the head moved under the save; asking
 *  again would loop). */
export async function withConfirms<R>(save: (confirms: SaveConfirms) => Promise<R>, ask: (code: ConfirmCode, message: string) => Promise<boolean>): Promise<R | null> {
  const confirms: SaveConfirms = {};
  for (;;) {
    try {
      return await save({ ...confirms });
    } catch (e) {
      const code = e instanceof ApiError && isConfirmCode(e.code) ? e.code : null;
      if (!code || !(e as ApiError).pushed?.length) throw e;
      const field = CONFIRM_FIELD[code];
      const had = confirms[field] ?? [];
      const keys = (e as ApiError).pushed!;
      if (keys.every((k) => had.includes(k))) throw e;
      if (!(await ask(code, (e as ApiError).message))) return null;
      // a room's key carries its numbers: the keys of this answer replace the earlier ones (a room asked about again at
      // new numbers must not keep the old key forever); the other codes add up
      confirms[field] = code === "over_room" ? [...keys] : [...new Set([...had, ...keys])];
    }
  }
}

/** The confirm dialog's title for each confirmable answer (Review, Ask, History). */
export const CONFIRM_TITLE: Record<ConfirmCode, string> = { over_capacity: "Go over the max?", over_room: "Go past the room's seats?", master_lock: "Move a Master-sheet placement?" };
export const createVersion = (t: string, r: string, body: T.CreateVersionBody) =>
  request<T.VersionData & { run: T.Run }>("POST", `${run(t, r)}/versions`, body);
export const getVersion = (t: string, r: string, v: string) =>
  request<T.VersionData>("GET", `${run(t, r)}/versions/${enc(v)}`);

const ref = (v: T.VersionRef) => enc(`${v.runId}:${v.versionId}`);
export const compare = (t: string, a: T.VersionRef, b: T.VersionRef) =>
  request<T.CompareResult>("GET", `${term(t)}/compare?a=${ref(a)}&b=${ref(b)}`);

/** `after` = a server event id: only the server events recorded after it. */
/** The term's merged audit log; `since` (an event's `ts`) fetches only what is at or after that instant, across the
 *  staff, browser and advisor logs (the caller drops the events it already holds, by id). */
export const listAudit = (t: string, opts: { since?: string } = {}) =>
  request<T.AuditList>("GET", `${term(t)}/audit${opts.since === undefined ? "" : `?since=${enc(opts.since)}`}`);
/** PR Q: the parts of the term's log a page shows (GET …/audit/scoped): `runs` (at most 2), their acknowledge, export
 *  and mark_sent events; `recent`, the newest n of each log; `today`, the advisors' schedule changes since midnight
 *  New York. Never the whole log. */
export const scopedAudit = (t: string, opts: { runs?: readonly string[]; recent?: number; today?: boolean }) => {
  const q = new URLSearchParams();
  if (opts.runs?.length) q.set("runs", opts.runs.join(","));
  if (opts.recent) q.set("recent", String(opts.recent));
  if (opts.today) q.set("today", "1");
  return request<T.AuditList>("GET", `${term(t)}/audit/scoped?${q}`);
};
/** PR Q: one student's events (POST …/audit/scoped; the Andrew ID in the body): Review's student history. */
export const studentAudit = (t: string, student: string) => request<T.AuditList>("POST", `${term(t)}/audit/scoped`, { student });
/** A browser-side record (a download's claim, a copied list): queued, so it never races this tab's own filings. */
export const postAudit = (t: string, body: T.PostAuditBody) =>
  queued(() => request<{ event: T.AuditEvent }>("POST", `${term(t)}/audit`, body));
/** Round 10 (V4): the term's runs and versions, newest first; `before` (the answer's `nextBefore`) asks for the page
 *  before, `limit` for at most that many versions (the server keeps it to 200). */
export const getTermLog = (t: string, opts: { before?: string; limit?: number } = {}) => {
  const q = new URLSearchParams();
  if (opts.before) q.set("before", opts.before);
  if (Number.isInteger(opts.limit) && (opts.limit as number) > 0) q.set("limit", String(opts.limit));
  const qs = q.toString();
  return request<T.TermLog>("GET", `${term(t)}/log${qs ? `?${qs}` : ""}`);
};
/** Round 10 (V5): what the change-log workbook is built from (Allow download/export). The server records the export
 *  before it answers, so a refused record means no data and no file; the browser builds change_log.xlsx. */
export const getChangeLog = (t: string) => request<T.ChangeLogData>("GET", `${term(t)}/changelog`);

export const getAccess = () => request<T.AccessList>("GET", "/api/access");
/** An add answers `workspaceNote` (round 6 §12.6: which workspace the new staff member joined). */
export const changeAccess = (body: T.AccessBody) => request<T.AccessList & { workspaceNote?: string | null }>("POST", "/api/access", body);
/** Round 6: "Sign out everywhere" for one person (the owner: anyone; a super admin: rows below super admin). */
export const signOutEverywhere = (email: string) => request<T.SignoutAnswer>("POST", "/api/access/signout", { email });
/** Security T1.2: the access review as a CSV file (super admins and the App owner); the server records the export
 *  before it answers, so a refused record means no file. */
export const ACCESS_REVIEW_PATH = "/api/access/review";
/** The fallback name (no Content-Disposition) is dated like the server's own (round 9, QA N5). */
export const downloadAccessReview = () => downloadAuthenticated(ACCESS_REVIEW_PATH, datedFileName("access_review", "csv"));

// ---------- round 6: the App owner ----------
/** Settings › Ownership: the owner gets the latest transfer and the eligible recipients; a pending recipient the
 *  pending transfer; everyone else 403 (the page asks only when /api/me says owner or recipient). */
export const getOwnerTransfer = () => request<T.OwnerTransferAnswer>("GET", "/api/owner/transfer");
/** Initiate needs a fresh sign-in (withFreshSignIn); cancel doesn't. */
export const postOwnerTransfer = (body: T.TransferBody) => request<{ transfer: T.TransferView }>("POST", "/api/owner/transfer", body);
/** Round 9: the App owner marks a super admin as a co-owner (at most 2) or clears it; needs a fresh sign-in
 *  (withFreshSignIn). Answers the Access list as it now stands. */
export const setCoOwner = (body: T.CoOwnerBody) => request<T.AccessList>("POST", "/api/owner/co-owners", body);
export const getSystemStatus = () => request<T.SystemStatus>("GET", "/api/owner/system");
export const verifyAudit = () => request<T.VerifyAnswer>("POST", "/api/owner/audit/verify", {});
/** Security T1.9: the owner's integrity alert (the banner on every page asks once per shell mount). */
export const getIntegrityAlert = () => request<T.IntegrityAlertView>("GET", "/api/owner/audit/alert");
export const getSecrets = () => request<T.SecretsStatus>("GET", "/api/settings/secrets");
export const saveSecret = (body: T.SecretsBody) => request<T.SecretsAnswer>("POST", "/api/settings/secrets", body);
/** One chunk of a permanent delete (owner, fresh sign-in): call again until `done`. */
export const purgeTerm = (t: string, confirmName: string) => request<T.PurgeAnswer>("POST", `${term(t)}/purge`, { confirmName });

// ---------- round 10: the error log and the platform operator's Monitor ----------
/** Round 10 (F3): an error this tab met (client-errors.ts; engine()'s 500s, 502s, 504s and time limits), for the error
 *  log. Sent with keepalive so it survives the page closing, with a short limit; a failure is dropped, never reported
 *  in turn and never thrown. */
export const sendErrorReport = (body: T.ErrorReportBody) =>
  request<null>("POST", "/api/errors", body, { keepalive: true, timeoutMs: 10_000 }).then(
    () => undefined,
    () => undefined,
  );
// ---------- 2026-11-09: Records › Logs (the App owner, co-owners and the platform operator) ----------
export const getSchedulingReview = (workspaceId: string, cursor?: string | null) => {
  const query = new URLSearchParams({ workspaceId });
  if (cursor) query.set("cursor", cursor);
  return request<T.OwnerSchedulingReviewPage>("GET", `/api/owner/scheduling-review?${query}`);
};
export const resolveSchedulingReview = (workspaceId: string, id: string, occurrences: number, recordKey?: string) =>
  request<T.OwnerSchedulingReviewIssue>("POST", `/api/owner/scheduling-review/${encodeURIComponent(id)}/resolve?${new URLSearchParams({ workspaceId, occurrences: String(occurrences), ...(recordKey ? { recordKey } : {}) })}`, {});
export const deleteSchedulingReview = (workspaceId: string, id: string, occurrences: number, recordKey: string) =>
  request<{ done: boolean }>("DELETE", `/api/owner/scheduling-review/${encodeURIComponent(id)}?${new URLSearchParams({ workspaceId, occurrences: String(occurrences), recordKey })}`);

export function getSchedulingOccurrences(workspaceId: string, issueId: string, cursor?: string) {
  const query = new URLSearchParams({ workspaceId, issueId });
  if (cursor) query.set("cursor", cursor);
  return request<T.OwnerSchedulingOccurrencePage>("GET", `/api/owner/scheduling-review?${query}`);
}

export const getSchedulingRules = (workspaceId: string) =>
  request<{ proposals: T.SchedulingRuleProposal[] }>("GET", `/api/owner/scheduling-rules?${new URLSearchParams({ workspaceId })}`);

export const decideSchedulingRule = (workspaceId: string, proposalId: string, action: "approve" | "reject" | "disable", expectedActiveProposalId: string | null) =>
  request<T.SchedulingRuleProposal>("POST", `/api/owner/scheduling-rules?${new URLSearchParams({ workspaceId })}`, { proposalId, action, expectedActiveProposalId });

const logsQuery = (f: { area?: T.FailureArea | null; resolved?: T.FailureResolvedFilter; before?: string | null }) => {
  const q = new URLSearchParams();
  if (f.area) q.set("area", f.area);
  if (f.resolved) q.set("resolved", f.resolved);
  if (f.before) q.set("before", f.before);
  const s = q.toString();
  return s ? `?${s}` : "";
};
/** The failure log, newest first, a page at a time. */
export const getFailures = (f: { area?: T.FailureArea | null; resolved?: T.FailureResolvedFilter; before?: string | null } = {}) =>
  request<T.FailureList>("GET", `/api/owner/logs${logsQuery(f)}`);
/** The nav's count: entries not resolved from the last 7 days. */
export const getFailureCount = () => request<T.FailureCount>("GET", "/api/owner/logs/count");
export const resolveFailures = (body: T.FailureResolveBody) => request<T.FailureResolveAnswer>("POST", "/api/owner/logs/resolve", body);
/** The CSV export's path (downloadAuthenticated fetches it with the sign-in). */
export const failureExportPath = (f: { area?: T.FailureArea | null; resolved?: T.FailureResolvedFilter }) => `/api/owner/logs/export${logsQuery(f)}`;
/** Fired on window after entries are marked resolved or open, so the nav's count follows at once. */
export const FAILURES_CHANGED_EVENT = "scheduler:failures-changed";

/** Round 10 (O3): the Monitor's panels (the platform operator only, signed in within the hour; refreshed by hand). */
export const getMonitorSummary = () => request<T.MonitorSummary>("GET", "/api/monitor/summary");
/** The newest activity-record entries as the Monitor projects them; `types` keeps those types only. */
export const getMonitorEvents = (opts: { types?: string[]; limit?: number } = {}) => {
  const q = new URLSearchParams();
  if (opts.types?.length) q.set("types", opts.types.join(","));
  if (Number.isInteger(opts.limit) && (opts.limit as number) > 0) q.set("limit", String(opts.limit));
  const qs = q.toString();
  return request<T.MonitorEventList>("GET", `/api/monitor/events${qs ? `?${qs}` : ""}`);
};
export const getMonitorErrors = () => request<{ errors: T.ErrorLogEntry[] }>("GET", "/api/monitor/errors");
export const getMonitorPlatform = (part: T.MonitorPlatformPart) => request<T.MonitorPlatform>("GET", `/api/monitor/platform?part=${enc(part)}`);

// ---------- advisors (brief 4) ----------
/** The Advisors tab (admin or super admin). */
export const getAdvisors = () => request<T.AdvisorList>("GET", "/api/access/advisors");
export const changeAdvisors = (body: T.AdvisorBody) => request<T.AdvisorList>("POST", "/api/access/advisors", body);
/** Export's message preview: which To addresses have active advisor access for this program and term (addresses in the body). */
export const checkAdvisors = (body: T.AdvisorCheckBody) => request<{ checks: T.AdvisorCheck[]; site: string }>("POST", "/api/access/advisors/check", body);
/** Staff: the term's advisor change requests (dashboard card) and Erin's decision on one. */
export const listChangeRequests = (t: string) => request<T.ChangeRequestList>("GET", `${term(t)}/requests`);
/** Round 10 (A4): the Advisors tab's queue, the pending requests of every live term the caller manages (admin and
 *  above); each is decided with decideChangeRequest on its own term. */
export const listAdvisorRequests = () => request<T.AdvisorRequestsAcrossTerms>("GET", "/api/access/advisors/requests");
export const decideChangeRequest = (t: string, body: T.DecideChangeBody) =>
  request<{ request: T.ChangeRequest; applied: T.VersionRef | null }>("POST", `${term(t)}/requests`, body);
/** The advisor's own routes (role "advisor"; staff get 403 and use the regular pages). Round 10 (A10): the three reads
 *  below also take `previewAdvisor`, the platform operator's read-only look at one advisor's view (GET only). */
const advisorTerm = (t: string) => `/api/advisor/terms/${enc(t)}`;
type PreviewOptions = Pick<RequestOptions, "previewAdvisor">;
const preview = (opts?: PreviewOptions): RequestOptions => (opts?.previewAdvisor ? { previewAdvisor: opts.previewAdvisor } : {});
export const getAdvisorHome = (opts?: PreviewOptions) => request<T.AdvisorHome>("GET", "/api/advisor", undefined, preview(opts));
export const getAdvisorTerm = (t: string, opts?: PreviewOptions) => request<T.AdvisorTermView>("GET", advisorTerm(t), undefined, preview(opts));
export const advisorTargets = (t: string, body: { student: string; course: string }) =>
  request<T.AdvisorTargets>("POST", `${advisorTerm(t)}/targets`, body);
export const createChangeRequest = (t: string, body: Extract<T.ChangeRequestBody, { student: string }>) =>
  request<{ request: T.ChangeRequest }>("POST", `${advisorTerm(t)}/requests`, body);
export const withdrawChangeRequest = (t: string, id: string) =>
  request<{ request: T.ChangeRequest }>("POST", `${advisorTerm(t)}/requests`, { action: "withdraw", id });
/** `auto` (round 5, Can edit only): a change is answered with proposals, each applied with advisorEdit(via "ask").
 *  Round 10: Ask's time limit, and `opts.signal` for its Stop (A11). */
export const advisorAsk = (t: string, question: string, auto = false, opts?: RequestOptions) =>
  request<T.AdvisorAskResult>("POST", `${advisorTerm(t)}/ask`, auto ? { question, auto } : { question }, withLimit(opts, ASK_TIMEOUT_MS));
/** Round 5 §3: a Can-edit advisor's direct edit (or an Ask proposal applied, via "ask"), and its one-click revert. */
export interface EditResult {
  runId: string;
  versionId: string;
  versionNumber: number;
  change: { student: string; course: string; from: string | null; to: string | null; toCourse: string };
  seats: { before: number; after: number; capacity: number } | null;
}
/** `citations` (round 6): an Ask proposal's cited rows, recorded with the change in the activity record. */
export const advisorEdit = (
  t: string,
  body: { student: string; course: string; to: string; reason: string; baseVersionId: string; via?: "ask"; citations?: string[] },
) => request<EditResult>("POST", `${advisorTerm(t)}/changes`, withCitations(body));
export const advisorRevert = (t: string, versionId: string, citations?: readonly string[]) =>
  request<EditResult>("POST", `${advisorTerm(t)}/changes/revert`, withCitations({ versionId, citations }));
export interface OwnChange {
  id: string;
  number: number;
  createdAt: string;
  kind: T.VersionKind;
  via: "advisor" | "ask" | null;
  change: T.VersionChange | null;
  reason: string;
  revertible: boolean;
}
/** "My changes" (or, with via "ask", "Ask changes"): the caller's own versions of the term's head run. */
export const advisorChanges = (t: string, via?: "ask") =>
  request<{ changes: OwnChange[]; canEdit: boolean }>("GET", `${advisorTerm(t)}/changes${via ? "?via=ask" : ""}`);
/** Round 5 §4: the light refetch after the term's live counter moved (ids from the counter doc). */
export interface LiveChanges {
  entries: { actor: string; at: string; student: string; course: string; from: string | null; to: string | null; toCourse?: string; versionId?: string }[];
  others: number;
}
const liveQuery = (q: { run: string | null; version: string | null; since: string | null }) =>
  Object.entries(q)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${enc(v as string)}`)
    .join("&");
export const getAdvisorTermLive = (t: string, q: { run: string | null; version: string | null; since: string | null }, opts?: PreviewOptions) =>
  request<{ term: T.AdvisorTermSummary; run: T.AdvisorTermView["run"]; view: T.AdvisorTermView["view"]; lastChanges: LiveChanges }>(
    "GET",
    `${advisorTerm(t)}?live=1&${liveQuery(q)}`,
    undefined,
    preview(opts),
  );
export const getStaffLive = (t: string, q: { run: string | null; version: string | null; since: string | null }) =>
  request<
    | { newRun: true; headRunId: string | null }
    | { newRun: false; headRunId: string; version: T.Version & { assignments: T.Assignment[]; unplaced: T.Unplaced[] }; lastChanges: LiveChanges }
  >("GET", `${term(t)}/live?${liveQuery(q)}`);
/** Fetch with downloadAuthenticated: the latest filed workbook of one granted program. */
export const advisorFilePath = (t: string, program: string) => `${advisorTerm(t)}/files/${enc(program)}`;

// ---------- the advisor / director addresses per program (text for the ready-to-paste message; the app sends no email) ----------
/** Settings › Advisor addresses, remembered per workspace and used before the files' addresses (startingRecipients).
 *  Round 10 review: `workspaceId` names the workspace, which the platform operator must (it owns none). */
export const getProgramRecipients = (workspaceId?: string) =>
  request<{ programRecipients: Record<string, ProgramRecipients> }>("GET", workspaceId ? `/api/settings/program-recipients?workspaceId=${enc(workspaceId)}` : "/api/settings/program-recipients");
export const patchProgramRecipients = (
  body: {
    programRecipients?: Record<string, ProgramRecipients>;
    /** Round 9 (C5): Settings › Advisor addresses saves by row: these programs only, merged on the server (null clears). */
    programRecipientsPatch?: Record<string, ProgramRecipients | null>;
    workspaceId?: string;
  },
  opts?: RequestOptions,
) => request<{ programRecipients: Record<string, ProgramRecipients> }>("PATCH", "/api/settings/program-recipients", body, opts);

/** Every file of the workspace, or with `termId` one term's documents only (no failures, no folder sweep). Round 10
 *  review: `workspaceId` names the workspace, which the platform operator must (it owns none). */
export const listFiles = (opts?: { termId?: string; workspaceId?: string }) =>
  request<{
    files: T.ArchiveFile[];
    failures?: T.ArchiveFailure[];
    workspaceId: string | null;
    scrubbed?: string[];
  }>("GET", opts?.termId ? `/api/files?termId=${enc(opts.termId)}` : opts?.workspaceId ? `/api/files?workspaceId=${enc(opts.workspaceId)}` : "/api/files");
/** Filing failures and (2026-11-05) the run outputs still pending, each saying whether its filing is overdue (two
 *  small queries): what the post-build notice polls while a filing is in progress (`workspaceId`: as for listFiles). */
export const listFailures = (workspaceId?: string) =>
  request<{ files: T.ArchiveFile[]; failures?: T.ArchiveFailure[]; pending?: T.ArchivePending[]; workspaceId: string | null }>(
    "GET",
    `/api/files?failures=1${workspaceId ? `&workspaceId=${enc(workspaceId)}` : ""}`,
  );
/** 2026-11-05: dismiss a filing gap or an overdue pending record that will never be re-filed (editor or above, a current
 *  member of its workspace; on the chain). */
export const dismissFilingFailure = (id: string) => request<{ id: string; pending: boolean }>("DELETE", `/api/files/failures/${enc(id)}`);
/** 2026-11-14: every filing gap of one term at once (the Files page's "Dismiss all for this term"). */
export const dismissTermFilingGaps = (termId: string) =>
  request<T.TermGapsDismissed>("DELETE", `/api/files/failures?termId=${enc(termId)}`);
export const uploadFile = (body: {
  year: number;
  program: string;
  filename: string;
  contentType?: string;
  data: string;
  source?: T.ArchiveFile["source"];
  termId?: string;
  /** a file of no term: the workspace to file it in (the server ignores it when termId is set) */
  workspaceId?: string;
  runId?: string;
  kind?: string;
  /** sha256 hex of the export inputs: the server files identical inputs once (auto-filing). */
  inputHash?: string;
  /** 2026-11-05: a run output made while the run was FINAL (clears the FINAL batch's pending record). */
  final?: boolean;
  /** Round 10 (F5): the version of `runId` the file was made from (its stamp reads "Run #3 v5"). */
  versionId?: string;
  versionNumber?: number;
}) =>
  queued(() =>
    request<{ file?: T.ArchiveFile; filed?: boolean; unchanged?: boolean; error?: string; failure?: T.ArchiveFailure }>(
      "POST",
      "/api/files",
      body,
      { timeoutMs: UPLOAD_TIMEOUT_MS },
    ),
  );
/** Round 2 audit (2026-10-31): the server makes and files these programs' advisor workbooks from the run at its head
 *  version (the only copies advisors are served); a program it could not make comes back with `error`. */
export const fileAdvisorWorkbooks = (termId: string, runId: string, programs: string[]) =>
  queued(() =>
    request<{ files: { program: string; file?: T.ArchiveFile; unchanged?: boolean; error?: string }[] }>(
      "POST",
      `/api/terms/${enc(termId)}/runs/${enc(runId)}/advisor-workbooks`,
      { programs },
      { timeoutMs: ENGINE_TIMEOUT_MS + UPLOAD_TIMEOUT_MS },
    ),
  );
/** An output could not even be produced (the engine export failed): record it so Files shows what is missing. */
export const reportFilingFailure = (body: {
  year: number;
  program: string;
  filename: string;
  source: T.ArchiveFile["source"];
  termId?: string;
  runId?: string;
  kind?: string;
  /** PR #131 review (Codex): the batch of "filing pending" records the gap answers for (true: the FINAL batch's). */
  final?: boolean;
  reason: string;
}) => queued(() => request<{ filed: false; error: string; failure: T.ArchiveFailure | null }>("POST", "/api/files", { ...body, failure: true }));
export const deleteFile = (id: string) => request<{ ok: true }>("DELETE", `/api/files/${enc(id)}`);

/** Fetch an archive path with the signed-in Firebase ID token and save it as a file. With no name from the server and
 *  none from the caller, the file is "download_2026-10-26.xlsx" (round 9, QA N5). */
export async function downloadAuthenticated(
  path: string,
  fallbackName = datedFileName("download", "xlsx"),
  restoreIds?: Record<string, string>,
): Promise<void> {
  const auth = firebaseAuth();
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) throw new ApiError("Sign in first.", 401);
  const res = await fetchWithTokenRetry(
    (token) => fetch(path, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" }),
    (force) => user.getIdToken(force),
  );
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(data?.error ?? `Download failed (${res.status}).`, res.status, errorCode(data));
  }
  const name = filenameFromDisposition(res.headers.get("content-disposition"), fallbackName);
  let blob = await res.blob();
  if (restoreIds && Object.keys(restoreIds).length && /\.csv$/i.test(name)) {
    const { restoreCsvAndrewIds } = await import("./archive-ids");
    const text = restoreCsvAndrewIds(await blob.text(), restoreIds);
    blob = new Blob([text], { type: blob.type || "text/csv" });
  }
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Fetch an archive path with the signed-in Firebase ID token and answer its bytes, file name and type; nothing is
 *  saved (Export's "Use the Master sheet filed at Upload" reads the filed workbook this way). Like a download, each
 *  fetch of a filed document is recorded by the server. */
export async function fetchAuthenticatedBytes(
  path: string,
  fallbackName = "download",
): Promise<{ name: string; contentType: string; bytes: Uint8Array<ArrayBuffer> }> {
  const auth = firebaseAuth();
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) throw new ApiError("Sign in first.", 401);
  const res = await fetchWithTokenRetry(
    (token) => fetch(path, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" }),
    (force) => user.getIdToken(force),
  );
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(data?.error ?? `Download failed (${res.status}).`, res.status, errorCode(data));
  }
  return {
    name: filenameFromDisposition(res.headers.get("content-disposition"), fallbackName),
    contentType: res.headers.get("content-type") ?? "",
    bytes: new Uint8Array(await res.arrayBuffer()),
  };
}

/** Whether the Ask box can use the model (the App owner's key under Settings › Model key, switched on). */
export const assistantAskStatus = () => request<{ enabled: boolean; local?: boolean }>("GET", "/api/assistant/ask");
/** The staff Ask (the round button): one request → one plan to apply with one click, or an answer. A follow-up
 *  carries the previous plan's intents so "only the MISM ones" narrows it. The run and version on screen go along when
 *  the page has them; a question (any term, a final one included) needs only the term. Round 10: Ask's time limit,
 *  and `opts.signal` for its Stop (L3). */
export const assistantAsk = (
  body: {
    request: string;
    termId: string;
    runId?: string;
    versionId?: string;
    plan?: { id: string; intents: import("./ask-plan").AskIntent[] };
    /** Issue #106: this browser has a model ready; and its answer to the server's offer. */
    localModel?: boolean;
    localAnswer?: { text: string; promptHash: string };
    /** 2026-11-09: that model couldn't answer the offer; the server writes the owner's Logs entry, nothing more. */
    localFailed?: { promptHash: string; why: "error" | "too_large" | "stopped" };
  },
  opts?: RequestOptions,
) =>
  request<{
    error: string | null;
    answer: string | null;
    plan: import("./ask-plan").AskPlan | null;
    source?: "rules" | "model" | "local" | "app";
    shortcut?: import("./ask-launcher").AskShortcut;
    /** The API model is off or failed: the prompt for the model in this browser (the answer above stands until it replies). */
    localModel?: import("./local-model").LocalOffer;
    /** A typed "undo" (2026-10-31): the newest Ask change still in effect, for the Undo button under the answer. */
    undo?: { versionId: string; versionNumber: number; rows: number };
    /** A room edit (2026-11-05, "set HBH 1002 to 40 seats"): the card Apply saves through PATCH …/rooms (via "ask"). */
    roomPlan?: import("./ask-rooms").RoomPlan;
    /** Ask's own model failed or couldn't be reached on this request (2026-10-31): the backup model may download. */
    modelTrouble?: boolean;
    /** 2026-11-09: the answer is Ask's "model unavailable" sentence ending on `hint`; the chat says it for this
     *  computer's backup (ask-backup-text.ts askDownText). too_large: the backup can't read this question at once. */
    askDown?: { why: "message" | "too_large"; hint: string };
  }>(
    "POST",
    "/api/assistant/ask",
    body,
    withLimit(opts, ASK_TIMEOUT_MS),
  );
/** A staff Ask write; `parentVersionId` is the version it was saved on top of (someone else's, when one landed first). */
export interface StaffAskWrite {
  runId: string;
  versionId: string;
  versionNumber: number;
  parentVersionId: string | null;
  change: T.VersionChange | null;
}
export const staffAskApply = (t: string, body: { student: string; course: string; to: string; reason: string; baseVersionId: string; citations?: string[] }) =>
  request<StaffAskWrite>("POST", `${term(t)}/changes`, withCitations(body));
export const staffAskUndo = (t: string, versionId: string, citations?: readonly string[]) =>
  request<StaffAskWrite>("POST", `${term(t)}/changes/revert`, withCitations({ versionId, citations }));
export const staffAskChanges = (t: string) => request<{ changes: OwnChange[] }>("GET", `${term(t)}/changes`);
/** Round 8: undo an Ask plan later (any editor, the head run): the rows still as the plan left them go back, rows changed
 *  since are named and left; one new version. `confirmOverCapacity` (the keys the 409's `pushed` named, policy G) lets a
 *  row return to a section that is full now; `confirmOverRoom` (2026-11-20, the rooms the 400's `pushed` named) lets
 *  rows return to a room that is past its seats with them. */
export const askUndo = (t: string, body: { versionId: string; confirmOverCapacity?: readonly string[]; confirmOverRoom?: readonly string[]; citations?: readonly string[] }) =>
  request<T.AskUndoResult>("POST", `${term(t)}/changes/revert`, withCitations(body));

/** 2026-11-20: the check after a build on the head the page loaded (build-check.ts): suggestions for Erin to apply.
 *  With `afterBuild` on version 1 it may save one move by itself (`applied`). Two engine calls and one model call, so
 *  a minute at most. */
export const buildCheck = (t: string, body: T.BuildCheckRequest, opts?: RequestOptions) =>
  request<T.BuildCheckResult>("POST", `${term(t)}/check`, body, withLimit(opts, 60_000));

export const saveSchedulingClarification = (t: string, body: {
  runId: string;
  versionId: string;
  course: string;
  action: T.SchedulingClarificationAction;
  note?: string;
}, opts?: RequestOptions) => request<T.SchedulingClarification>("POST", `${term(t)}/check/clarifications`, body, opts);
export const saveSectionClarification = (t: string, body: {
  runId: string; versionId: string; course: string; action: T.SectionClarificationAction; note?: string;
}, opts?: RequestOptions) => request<T.SectionClarification>("POST", `${term(t)}/check/clarifications`, { ...body, kind: "section_offering_missing" }, opts);

export const proposeSchedulingRule = (t: string, cellKey: string, rule: T.ExemptionRule, requestId: string) =>
  request<T.SchedulingRuleProposal>("POST", `${term(t)}/check/rules`, { cellKey, rule, requestId });

/** The server keeps at most 20 citations of at most 200 characters (edits.citationsOf); the same cut here, and no
 *  field at all when there are none. Round 8: cut before a character, never inside an emoji (a cut by UTF-16 unit
 *  sent half of one; store.ts withoutCutHalf keeps such a row from an older tab up to the emoji). */
export function withCitations<B extends { citations?: readonly string[] }>(body: B): Omit<B, "citations"> & { citations?: string[] } {
  const { citations, ...rest } = body;
  const kept = (citations ?? []).filter((c) => typeof c === "string" && c.trim()).map((c) => cutWhole(c.trim(), 200)).slice(0, 20);
  return kept.length ? { ...rest, citations: kept } : rest;
}

