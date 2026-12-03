// Server only (brief 4). Advisor rows (access/{email} with role "advisor"), the scope they resolve to right now, the
// advisor view of a run, change requests and their decisions, the advisor chatbot and the advisor audit trail: every
// Firestore read and write the advisor feature needs, so the routes stay thin. Every student-scoped answer is cut to
// the advisor's programs HERE (advisor-scope.ts), never only in the browser: an advisor for BIDA gets a 403 for MAM
// data, for a term outside the grant, and for every staff route (firebaseAdmin.requireRole).
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { outOfDateCopy } from "./advisor-publish";
import { latestTermArchiveFile, readAdvisorWorkbook, XLSX_TYPE } from "./archive";
import { actorOf } from "./audit-actor";
import { appendAudit, appendAuditNow } from "./audit-chain";
import { serverNow } from "./clock";
import {
  advisorModelPrompt,
  ADVISOR_ASK_SYSTEM,
  answerFromData,
  checkModelAnswer,
  dedupeProposals,
  proposalKey,
  emptySelectionAnswer,
  EXPORT_RE,
  asksForAccess,
  refusalFor,
  MODEL_OFF_INTRO,
  MODEL_UNAVAILABLE,
  NO_ROWS_INTRO,
  NOT_IN_DATA,
  selectRows,
  TOO_BROAD,
  withHelp,
  type AskScope,
} from "./advisor-ask";
import { changeTargets, checkChangeRequest, scopedStudentIds, scopedView, withSeatsUnknown, type ScopedView } from "./advisor-scope";
import {
  ADVISOR_ASK_PER_HOUR,
  ADVISOR_QUESTION_MAX,
  advisorAddError,
  advisorCovers,
  advisorDateError,
  advisorStatus,
  permissionsError,
  CHANGE_REQUESTS_PER_HOUR,
  DOWNLOADS_PER_HOUR,
  EDITS_PER_HOUR,
  endOfDayIn,
  longDate,
  parseAdvisorDoc,
  PENDING_REQUESTS_MAX,
  reasonError,
  resolveAdvisorTerms,
  scopeRefusal,
  shouldLogSignIn,
  shouldLogView,
  SIGNIN_LOG_EVERY_MS,
  termsNewestFirst,
  workspaceTermsNewestFirst,
  type AdvisorGrant,
} from "./advisors";
import {
  ADVISOR_LIST_MAX,
  asksForChange,
  asksForManualChange,
  asksToContact,
  AUTO_OFF,
  CHANGE_EXAMPLES,
  finalNoProposals,
  idListCommandOf,
  MANUAL_ONLY,
  NO_ACCESS_CHANGES,
  NO_MESSAGES,
  OPEN_UNAVAILABLE,
  parseChangeCommand,
  proposalsFor,
  proposalsForList,
  proposeChange,
  READ_ONLY_ASK,
  type AutoProposal,
} from "./ask-auto";
import { prefsRef } from "./ask-prefs";
import { userPrefsRef } from "./user-prefs";
import { ASK_NOT_CONFIGURED, askFits, askFitsUnbuilt, askInputCaps, callAskModel, isAskBudgetError } from "./ask-model";
import { catalogFromDataset } from "./assistant-plan";
import { advisorChangeDown } from "./ask-backup-text";
import { askApiAvailability, askApiErrorOf, noteApiFailure, noteTakeover } from "./ask-health";
import type { AskProvider } from "./ask-providers";
import { answerOrPlain, asksForCount, COUNT_HELP, notRecordedAnswer, scheduleMetric } from "./ask-unrecorded";
import { askFailureReason, askFailureStatus, logAskFailure } from "./failure-log";
import { askLimitText, askQuestionError, estimateTokens, hourlyLimitText, inputTokenError } from "./assistant-limits";
import { consumeAskQuota, consumeQuota } from "./assistant-rate";
import { applyCheckedChange, changesSince, citationsOf, headState, ownChanges, refuseIfSectionMoved, refuseIfStudentMoved, revertOwnVersion, seatsNowOrUnknown, withStaleWording, type HeadState, type SeatsOpt, type LiveChange } from "./edits";
import { pairOf } from "./final-check";
import {
  adminDb,
  checkId,
  forgetNoAccess,
  fromSnap,
  HttpError,
  permissionsOfUser,
  plain,
  requireAdvisor,
  revokeSessions,
  termOf,
  verifyUser,
  type SignedIn,
  type SignedInAdvisor,
  type User,
} from "./firebaseAdmin";
import { sha256Hex } from "./hash";
import { isOperator, monitorIpAllowed, OPERATOR_FRESH_S, OPERATOR_NETWORK_REFUSED } from "./operator";
import { readOwner, requireFreshSignIn } from "./owner";
import { currentRequest } from "./request-context";
import { ADVISOR_READ_ONLY, DOWNLOAD_REFUSAL, permissionsOf, type AdvisorAccess } from "./permissions";
import { accessEmail, expiresAtOf, hasRole, isEduEmail, isStaffRole } from "./roles";
import { ACCESS_LOG_WINDOW, AMEND_FINAL_STALE, advisorActivityCol, advisorAuditRef, getDataset, getRun, getVersion, HALF_REFUSAL, knownRun, liveBump, loneHalfIn, newestFirstId, recentAdvisorActivity, withSeatsNow, writeAudit, type VersionOpts } from "./store";
import { cutWhole } from "./choices";
import type {
  AccessLogEntry,
  AdvisorAskResult,
  AdvisorCheck,
  AdvisorHome,
  AdvisorList,
  AdvisorPickTerm,
  AdvisorRequestsAcrossTerms,
  AdvisorRow,
  AdvisorTargets,
  AdvisorTermSummary,
  AdvisorTermView,
  ChangeRequest,
  ChangeRequestList,
  Assignment,
  Dataset,
  Unplaced,
  Term,
  Workspace,
  AdvisorWorkspace,
} from "./types";
import { assistantAskEnabled, listWorkspaces, memberRole, resolveWorkspaceId } from "./workspaces";

const bad = (msg: string): never => {
  throw new HttpError(400, msg);
};
const accessCol = () => adminDb().collection("access");
const accessLog = () => adminDb().collection("access_log");
const termsCol = () => adminDb().collection("terms");
const requestsCol = (t: string) => termsCol().doc(t).collection("change_requests");
const strList = (v: unknown, name: string, max: number): string[] => {
  if (!Array.isArray(v) || v.length > max) bad(`${name} must be a list of at most ${max} items.`);
  return (v as unknown[]).map((x) => (typeof x === "string" && x.trim() && x.length <= 40 ? x.trim() : bad(`Each ${name} entry must be text of at most 40 characters.`)));
};
const termPrograms = (t: Term) => new Set([...(t.programs ?? []).map((p) => p.name), ...(t.programsInScope ?? [])]);

// ---------- terms a grant resolves to ----------
// Every term read here goes through termOf (round 9, QA D4): an unknown data mode reads as "real", never a throw.
async function workspaceTerms(workspaceId: string): Promise<Term[]> {
  if (!workspaceId) return [];
  const snap = await termsCol().where("workspaceId", "==", workspaceId).get();
  return snap.docs.map(termOf);
}

function termSummary(t: Term, granted: readonly string[]): AdvisorTermSummary {
  const have = termPrograms(t);
  return {
    id: t.id,
    name: t.name,
    year: t.year,
    season: t.season,
    status: t.status,
    programs: granted.filter((p) => have.has(p)),
    headRunNumber: t.headRunId ? t.runCounter : null,
    final: t.status === "final",
    revising: revising(t), // round 10 (A7)
  };
}

// ---------- round 10 (A7): the run advisors see ----------
/** The run advisors see: the FINAL run when one of the term's runs is marked final (also while staff work on a newer
 *  draft started from it), else the head run. */
export const advisorRunId = (t: Pick<Term, "finalRunId" | "headRunId">): string | null => t.finalRunId || t.headRunId || null;
/** Staff are revising: a run is final, but a newer draft is the head (History › New draft from FINAL). Advisors keep
 *  seeing the FINAL run; their edits are off then and their requests stay on. */
export const revising = (t: Pick<Term, "finalRunId" | "headRunId">): boolean => !!t.finalRunId && !!t.headRunId && t.headRunId !== t.finalRunId;
/** headState for the run advisors see (advisorRunId): its head version and dataset, all cached once read. A FINAL run
 *  that can't be read (never in practice) falls back to the head. PR 4a.1: the seats a save reads, failing closed (an
 *  advisor's target list, edit or answer never reads the run's own seats when the saved ones can't be read). */
export async function advisorRun(term: Term, opts: SeatsOpt = {}): Promise<HeadState | null> {
  const strict = { failClosed: true, ...opts };
  if (!term.finalRunId || term.finalRunId === term.headRunId) return headState(term, strict);
  const run = await getRun(term.id, term.finalRunId).catch(() => null);
  if (!run) return headState(term, strict);
  const [version, ds] = await Promise.all([getVersion(term.id, run.id, run.headVersionId), getDataset(term.id, run.datasetId)]);
  // the seats headState reads (PR 4a review)
  return { run, version, dataset: opts.seatsNow === false ? ds.dataset : await withSeatsNow(term, ds.dataset) };
}

/** PR 4a.1: the advisors' view of a run with the seats a save reads, or "seats unknown" when they can't be read (the
 *  one rule of edits.ts seatsNowOrUnknown): every seat count withheld, said on the page. */
async function viewWithSeats(term: Term, dataset: Dataset, assignments: readonly Assignment[], unplaced: readonly Unplaced[], programs: readonly string[]): Promise<ScopedView> {
  const seats = await seatsNowOrUnknown(term, dataset);
  const view = scopedView(seats.dataset, assignments, unplaced, programs);
  return seats.seatsUnknown ? withSeatsUnknown(view) : view;
}

/** Picked term docs by id (getAll; ids checkId would refuse, from a hand-written row, just drop out). */
async function termDocs(ids: readonly string[]): Promise<Term[]> {
  const ok = ids.filter((id) => /^[A-Za-z0-9]{1,64}$/.test(id));
  if (!ok.length) return [];
  const snaps = await adminDb().getAll(...ok.map((id) => termsCol().doc(id)));
  return snaps.filter((s) => s.exists).map(termOf);
}

/** One advisor request's terms, keyed by the user object verifyUser builds per request (dropped with it). */
const requestScope = new WeakMap<SignedInAdvisor, Promise<Term[]>>();

/**
 * The live terms the advisor's grant covers right now (deleted terms have dropped out), newest first, read once per
 * request: requireAdvisorTerm, the advisor's request list and the home share it. Picked terms read only those docs
 * (at most 20), so the cost doesn't grow with every term the workspace keeps; "newest term only" and (round 10, A6)
 * "every term once it's final" need the workspace's whole list (one equality query).
 */
function advisorScope(user: SignedInAdvisor): Promise<Term[]> {
  let scope = requestScope.get(user);
  if (!scope) {
    const g = user.advisor;
    scope = (g.newestTermOnly || g.autoPublished ? workspaceTerms(g.workspaceId) : termDocs(g.terms)).then((all) => resolveAdvisorTerms(g, all));
    requestScope.set(user, scope);
  }
  return scope;
}

/** The terms an advisor may ask about right now (id → name), for what Ask remembers (round 5 §6a). */
export async function advisorTermNames(user: SignedInAdvisor): Promise<Map<string, string>> {
  return new Map((await advisorScope(user)).map((t) => [t.id, t.name]));
}

/** Granted programs that none of the resolved terms' files have (renamed or removed); only judged once some term has files. */
function missingPrograms(grant: AdvisorGrant, terms: readonly Term[]): string[] {
  const withFiles = terms.filter((t) => termPrograms(t).size > 0);
  if (!withFiles.length) return [];
  return grant.programs.filter((p) => !withFiles.some((t) => termPrograms(t).has(p)));
}

function rowOf(grant: AdvisorGrant, all: Term[]): AdvisorRow {
  const terms = resolveAdvisorTerms(grant, all);
  return { ...grant, ...advisorStatus(grant), termNames: terms.map((t) => t.name), missingPrograms: missingPrograms(grant, terms) };
}

// ---------- The Advisors tab (admin or super admin) ----------
/** Round 10 (A2): a workspace whose advisors its member manages: they are its owner or an admin of it (an editor there
 *  runs the schedule, not who else may see it). */
const managesIn = (w: Pick<Workspace, "role">) => w.role === "owner" || w.role === "admin";
/** The workspaces whose advisors this caller manages: every one for a super admin and the platform operator (null);
 *  round 10 (A2): else only those they own or are an admin of (listWorkspaces is memoized: no read most of the time). */
async function managedWorkspaces(user: SignedIn): Promise<Set<string> | null> {
  if (user.role === "superadmin") return null;
  return new Set((await listWorkspaces(user)).filter(managesIn).map((w) => w.id));
}
const manages = (mine: Set<string> | null, workspaceId: string) => mine === null || mine.has(workspaceId);
/** Round 10 (A2): an admin's add into a workspace where they are only an editor. */
export const NOT_MANAGED = "You manage advisors only in workspaces you own or are an admin of. Ask that workspace's owner or a super admin.";
/** Round 10 (A3): an admin's "Sign out everywhere" on anything but an advisor of a workspace they manage. */
export const SIGNOUT_ADMIN_ADVISORS_ONLY =
  "An admin can sign out everywhere only the advisors of workspaces they own or are an admin of. A super admin signs staff out.";
/** Round 10 (A3): does this caller manage the advisors of `workspaceId` (POST /api/access/signout for an admin)? */
export async function managesAdvisorsIn(user: SignedIn, workspaceId: string): Promise<boolean> {
  return !!workspaceId && manages(await managedWorkspaces(user), workspaceId);
}

/** One term as the Advisors tab picks it (round 10, A2): no schedule, no settings. */
const pickTerm = (t: Term): AdvisorPickTerm => ({
  id: t.id,
  name: t.name,
  year: t.year,
  season: t.season,
  status: t.status,
  createdAt: t.createdAt,
  workspaceId: t.workspaceId,
  programs: [...termPrograms(t)].sort((a, b) => a.localeCompare(b)),
  dataMode: t.dataMode,
  past: t.past === true,
  headRunId: t.headRunId ?? null,
  published: !!t.finalRunId,
});

/** Round 10 (A2): the workspaces the caller manages advisors in, each with its live terms newest first, for the Add
 *  form's picker and each row's Extend. An admin's come from their own list (memoized); a super admin's and the
 *  operator's are every workspace that has a term or an advisor, plus their own, named from one getAll of those it
 *  isn't a member of. `terms` are the term docs listAdvisors already read (no read here for them). */
async function advisorWorkspaces(user: SignedIn, mine: Set<string> | null, terms: readonly Term[], grants: readonly AdvisorGrant[]): Promise<AdvisorWorkspace[]> {
  const own = await listWorkspaces(user);
  const names = new Map(own.map((w) => [w.id, w.name]));
  let ids = mine ? own.filter(managesIn).map((w) => w.id) : [...new Set([...own.map((w) => w.id), ...terms.map((t) => t.workspaceId), ...grants.map((g) => g.workspaceId)])].filter(Boolean);
  const unnamed = ids.filter((id) => !names.has(id)).slice(0, 200);
  if (unnamed.length) {
    const snaps = await adminDb().getAll(...unnamed.map((id) => adminDb().collection("workspaces").doc(id)));
    for (const snap of snaps) if (snap.exists) names.set(snap.id, String(snap.get("name") ?? "Workspace"));
  }
  ids = ids.filter((id) => names.has(id));
  return ids
    .map((id) => ({ id, name: names.get(id)!, terms: workspaceTermsNewestFirst(terms, id).map(pickTerm) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The Advisors tab: the advisors of the caller's workspaces (all for a super admin) and their log entries, plus
 *  (round 9 review) their workspaces' newest advisor activity rows, each list in its own window. */
export async function listAdvisors(user: SignedIn): Promise<AdvisorList> {
  const mine = await managedWorkspaces(user);
  const [docs, log, terms, activity] = await Promise.all([
    accessCol().where("role", "==", "advisor").get(),
    accessLog().orderBy("ts", "desc").limit(400).get().catch(() => null),
    termsCol().get(),
    recentAdvisorActivity(mine),
  ]);
  const all = terms.docs.map(termOf).filter((t) => manages(mine, t.workspaceId));
  const grants = docs.docs.map((d) => parseAdvisorDoc(d.id, d.data())).filter((g): g is AdvisorGrant => g !== null && manages(mine, g.workspaceId));
  const advisors = grants
    .map((g) => rowOf(g, all))
    .sort((a, b) => Number(a.status === "expired") - Number(b.status === "expired") || a.email.localeCompare(b.email));
  const entries = (log?.docs ?? [])
    .map((d) => fromSnap<AccessLogEntry & { workspaceId?: string }>(d))
    // the advisor_* entries, the sign-out everywhere that follows an advisor removal (round 4b) and an advisor's
    // permission changes (round 5); round 10 (A3, integration): and an advisor signed out everywhere from this tab
    // (the signout route stamps the row's workspace on it for these admins)
    .filter(
      (e) =>
        (String(e.action).startsWith("advisor_") ||
          e.reason === "advisor_removed" ||
          (e.action === "permissions_changed" && e.role === "advisor") ||
          (e.action === "sessions_revoked" && e.reason === "signed_out" && e.role === "advisor")) &&
        manages(mine, e.workspaceId ?? ""),
    );
  const merged = [...entries.slice(0, ACCESS_LOG_WINDOW), ...activity].sort((a, b) => String(b.ts ?? "").localeCompare(String(a.ts ?? "")));
  return { advisors, log: merged, workspaces: await advisorWorkspaces(user, mine, all, grants) };
}

/** An admin's default workspace for an add (round 10, A2): the one they own, else the first they are an admin of. */
async function firstManaged(user: SignedIn): Promise<string | undefined> {
  const list = (await listWorkspaces(user)).filter(managesIn);
  return (list.find((w) => w.role === "owner") ?? list[0])?.id;
}

async function existingStaff(email: string): Promise<boolean> {
  const snap = await accessCol().doc(email).get();
  if (isStaffRole(snap.get("role"))) return true;
  return !snap.exists && (await readOwner())?.email === email; // the App owner has no row (round 6)
}

function advisorLogEntry(user: User, action: AccessLogEntry["action"], email: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    workspaceId: typeof data.workspaceId === "string" ? data.workspaceId : "", // who may read the entry (Access page)
    ts: FieldValue.serverTimestamp(),
    actor: user.email,
    action,
    email,
    role: action === "advisor_remove" || action === "advisor_expired" ? null : "advisor",
    previousRole: action === "advisor_add" ? null : "advisor",
    name: data.name ?? null,
    previousName: data.name ?? null,
    programs: Array.isArray(data.programs) ? data.programs : [],
    terms: Array.isArray(data.terms) ? data.terms : [],
    newestTermOnly: data.newestTermOnly === true,
    autoPublished: data.autoPublished === true, // round 10 (A6)
    expiresAt: data.expiresAt ?? null,
    previousExpiresAt: null,
    ...extra,
  };
}

/** The programs the picked terms really have (their files' program codes); [] while no picked term has files yet. */
function knownPrograms(picked: readonly Term[]): Set<string> {
  const out = new Set<string>();
  for (const t of picked) for (const p of termPrograms(t)) out.add(p);
  return out;
}


/** When this address's advisor row was last removed, for "Your advisor access was removed on <date>" at sign-in (the
 *  row itself is deleted on remove, so only access_log remembers): the newest `advisor_remove` entry. Equality filters
 *  only (no composite index), newest picked here. Asked only by GET /api/me for a verified .edu address with no role,
 *  and memoized per server instance for 10 minutes (kept current by this instance's removes and adds), so a signed-in
 *  outsider calling /api/me in a loop costs a query every 10 minutes at most, not one per call. */
const REMOVAL_MEMO_MS = 10 * 60_000;
// Keyed by the Firestore instance: one in production; the tests' in-memory stores each get their own.
const removalMemo = new WeakMap<object, Map<string, { until: number; at: string | null }>>();
function removalsMemo(): Map<string, { until: number; at: string | null }> {
  const db = adminDb();
  let memo = removalMemo.get(db);
  if (!memo) removalMemo.set(db, (memo = new Map()));
  return memo;
}
export async function lastAdvisorRemoval(email: string): Promise<string | null> {
  const removals = removalsMemo();
  const memo = removals.get(email);
  if (memo && memo.until > Date.now()) return memo.at;
  // Only a removal on the Advisors tab counts (not the row turning into staff), and only when no staff removal of
  // this address came after it (a former advisor who became staff and was then removed as staff isn't told "advisor").
  const [advisorRemovals, staffRemovals] = await Promise.all([
    accessLog().where("email", "==", email).where("action", "==", "advisor_remove").limit(20).get(),
    accessLog().where("email", "==", email).where("action", "==", "remove").limit(20).get(),
  ]);
  const newestOf = (docs: FirebaseFirestore.QueryDocumentSnapshot[]) => Math.max(0, ...docs.map((d) => expiresAtOf(d.get("ts")) ?? 0));
  const newest = newestOf(advisorRemovals.docs.filter((d) => d.get("via") !== "staff_add"));
  const at = newest && newest > newestOf(staffRemovals.docs) ? new Date(newest).toISOString() : null;
  if (removals.size >= 10_000) removals.clear(); // crude bound on memory, like firebaseAdmin's noAccess map
  removals.set(email, { until: Date.now() + REMOVAL_MEMO_MS, at });
  return at;
}

/** add / extend / permissions / remove one advisor row plus its access_log entry (one transaction each). */
export async function changeAdvisors(user: SignedIn, body: Record<string, unknown>): Promise<AdvisorList> {
  // round 8 (review of PR 170): a name or a note with a lone half of a surrogate pair was a raw 500 (a long one was
  // stored with U+FFFD in its place): refused in words before anything is read or written
  if (loneHalfIn(body)) bad(HALF_REFUSAL);
  const action = body.action;
  if (action !== "add" && action !== "extend" && action !== "permissions" && action !== "remove") bad("action must be add, extend, permissions or remove.");
  const email = accessEmail(body.email) ?? bad("Enter one exact email address, like name@andrew.cmu.edu.");
  const ref = accessCol().doc(email);
  const now = FieldValue.serverTimestamp();

  if (action === "add") {
    const mine = await managedWorkspaces(user);
    const staff = await existingStaff(email);
    const err = advisorAddError(
      {
        email: body.email,
        programs: body.programs,
        terms: body.terms ?? [],
        newestTermOnly: body.newestTermOnly,
        expiresYmd: body.expiresYmd,
        access: body.access,
        download: body.download,
        autoPublished: body.autoPublished,
      },
      { staff },
    );
    if (err) bad(err);
    // round 10 review: the operator owns no workspace, so its add names one (the Advisors tab sends the one on screen);
    // round 10 (A2): an admin adds only in a workspace they own or are an admin of (with none named, the first of those)
    const named = typeof body.workspaceId === "string" && body.workspaceId ? body.workspaceId : mine ? (await firstManaged(user)) : undefined;
    const workspaceId = await resolveWorkspaceId(user, named, "Choose the workspace for this advisor.");
    if (!manages(mine, workspaceId)) throw new HttpError(403, NOT_MANAGED);
    const newestTermOnly = body.newestTermOnly === true;
    // round 10 (A6): "every term once it's final" (the page ticks it by default; an API call without it keeps it off)
    const autoPublished = body.autoPublished === true;
    const terms = newestTermOnly || body.terms === undefined ? [] : strList(body.terms, "terms", 20).map((id) => checkId(id, "term id"));
    const live = (await workspaceTerms(workspaceId)).filter((t) => t.status !== "deleted");
    const picked = terms.map((id) => live.find((t) => t.id === id) ?? bad("Pick terms from the current list; one of them is gone."));
    if (newestTermOnly && !live.length) bad("This workspace has no term yet.");
    if (!newestTermOnly && !autoPublished && !picked.length) bad("Pick at least one term.");
    const programs = [...new Set(strList(body.programs, "programs", 20))];
    // the picked terms' files; else what the grant resolves to now; else (nothing built or final yet) every live term's
    const scope = resolveAdvisorTerms({ terms, newestTermOnly, workspaceId, autoPublished }, live);
    const known = knownPrograms(picked.length ? picked : scope.length ? scope : live);
    const unknown = known.size ? programs.filter((p) => !known.has(p)) : [];
    if (unknown.length) bad(`${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} not in the picked term's files. Pick programs from the list.`);
    const expiresAt = endOfDayIn(String(body.expiresYmd)) ?? bad("Choose an end date.");
    // round 8: cut before a character, never inside an emoji (a cut by UTF-16 unit kept half of one, stored as U+FFFD)
    const name = typeof body.name === "string" && body.name.trim() ? cutWhole(body.name.trim(), 80) : null;
    const note = typeof body.note === "string" && body.note.trim() ? cutWhole(body.note.trim(), 300) : null;
    // Round 5: written on every new row, so nothing is implicit: Read only and download off unless Erin chose otherwise.
    const access: AdvisorAccess = body.access === "edit" ? "edit" : "read";
    const download = body.download === true;
    const data = {
      role: "advisor",
      name,
      programs,
      terms,
      newestTermOnly,
      autoPublished,
      workspaceId,
      expiresAt: Timestamp.fromDate(expiresAt),
      note,
      access,
      download,
      addedBy: user.email,
      addedAt: now,
      updatedBy: user.email,
      updatedAt: now,
      lastSignInAt: null,
    };
    await adminDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists) {
        if (snap.get("role") !== "advisor") throw new HttpError(409, "That address already has staff access.");
        throw new HttpError(
          409,
          manages(mine, String(snap.get("workspaceId") ?? ""))
            ? "That address is already an advisor. Use Extend to change the end date or widen the scope."
            : "That address already has advisor access managed in another workspace; ask a super admin.",
        );
      }
      // the chain (round 6 §3.1): after the read, before the writes
      await appendAudit(tx, actorOf(user), {
        type: "access.added",
        target: { email, workspaceId },
        details: { role: "advisor", name, programs, terms, newestTermOnly, autoPublished, expiresAt: expiresAt.toISOString(), access, download, via: "access_advisors" },
      });
      tx.create(ref, data);
      tx.create(accessLog().doc(), advisorLogEntry(user, "advisor_add", email, { ...data, expiresAt: expiresAt.toISOString() }, { access, download }));
    });
    forgetNoAccess(email);
    removalsMemo().delete(email);
    return listAdvisors(user);
  }

  const mine = await managedWorkspaces(user);
  const notMine = () => new HttpError(404, "That address is not an advisor in your workspace.");

  if (action === "permissions") {
    // Round 5: the two sharing settings, which (unlike Extend) may narrow as well as widen. A change of permission is
    // not a removal: nobody is signed out; the row listener carries it to an open tab within about a second.
    // Only the settings sent change; the other stays as stored (a dialog opened before another admin's change must not
    // write that change back). Round 10 (A6): and "every term once it's final" (autoPublished), on or off.
    const err = permissionsError({ access: body.access, download: body.download });
    if (!err && body.autoPublished !== undefined && typeof body.autoPublished !== "boolean") bad("Every term once it's final must be on or off.");
    if (err || (body.access === undefined && body.download === undefined && body.autoPublished === undefined)) {
      bad(err ?? "Choose the access, whether downloads are allowed, or every term once it's final.");
    }
    await adminDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const grant = parseAdvisorDoc(email, snap.data());
      if (!snap.exists || !grant) throw new HttpError(404, "That address is not an advisor.");
      if (!manages(mine, grant.workspaceId)) throw notMine();
      const access = (body.access as AdvisorAccess | undefined) ?? grant.access;
      const download = (body.download as boolean | undefined) ?? grant.download;
      const wasAuto = grant.autoPublished === true;
      const autoPublished = (body.autoPublished as boolean | undefined) ?? wasAuto;
      if (grant.access === access && grant.download === download && wasAuto === autoPublished) {
        bad("Nothing to change: those are already this advisor's permissions.");
      }
      await appendAudit(tx, actorOf(user), {
        type: "access.permissions_changed",
        target: { email, workspaceId: grant.workspaceId },
        // round 10 (A6): "every term once it's final" is recorded when it was part of the change
        details: {
          role: "advisor",
          before: { access: grant.access, download: grant.download, ...(body.autoPublished !== undefined ? { autoPublished: wasAuto } : {}) },
          after: { access, download, ...(body.autoPublished !== undefined ? { autoPublished } : {}) },
        },
      });
      tx.set(ref, { access, download, autoPublished, updatedBy: user.email, updatedAt: now }, { merge: true });
      tx.create(accessLog().doc(), {
        workspaceId: grant.workspaceId,
        ts: now,
        actor: user.email,
        action: "permissions_changed",
        email,
        role: "advisor",
        previousRole: "advisor",
        access,
        previousAccess: grant.access,
        download,
        previousDownload: grant.download,
        autoPublished,
        previousAutoPublished: wasAuto,
      });
    });
    forgetNoAccess(email);
    return listAdvisors(user);
  }

  if (action === "extend") {
    const ymd = body.expiresYmd === undefined ? null : String(body.expiresYmd);
    if (ymd !== null) {
      const err = advisorDateError(ymd);
      if (err) bad(err);
    }
    const morePrograms = body.programs === undefined ? [] : strList(body.programs, "programs", 20);
    const moreTerms = body.terms === undefined ? [] : strList(body.terms, "terms", 20).map((id) => checkId(id, "term id"));
    const newestTermOnly = body.newestTermOnly === true ? true : null;
    if (ymd === null && !morePrograms.length && !moreTerms.length && newestTermOnly === null) bad("Nothing to change: pick a new end date, or add programs or terms.");
    await adminDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const grant = parseAdvisorDoc(email, snap.data());
      if (!snap.exists || !grant) throw new HttpError(404, "That address is not an advisor.");
      if (!manages(mine, grant.workspaceId)) throw notMine();
      const update: Record<string, unknown> = { updatedBy: user.email, updatedAt: now };
      const programs = [...new Set([...grant.programs, ...morePrograms])];
      const terms = [...new Set([...grant.terms, ...moreTerms])];
      if (programs.length > 20) bad("At most 20 programs per advisor.");
      if (terms.length > 20) bad("At most 20 terms per advisor.");
      if (moreTerms.length || morePrograms.length) {
        // round 10 (A2): checked as Add checks: a new term is a live term of the advisor's own workspace (another
        // workspace's id was stored and silently ignored before), a new program one the covered terms' files carry.
        // The workspace's term list is a plain query (it only checks), read only when the scope widens.
        const live = (await workspaceTerms(grant.workspaceId)).filter((t) => t.status !== "deleted");
        if (moreTerms.some((id) => !live.some((t) => t.id === id))) bad("Pick terms from this advisor's workspace; one of them isn't in it or is gone.");
        const covered = resolveAdvisorTerms({ ...grant, terms, newestTermOnly: newestTermOnly ?? grant.newestTermOnly }, live);
        const known = knownPrograms(covered);
        const unknown = known.size ? morePrograms.filter((p) => !known.has(p)) : [];
        if (unknown.length) bad(`${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} not in the covered terms' files. Pick programs from the list.`);
      }
      if (morePrograms.length) update.programs = programs;
      if (moreTerms.length) update.terms = terms;
      if (newestTermOnly) update.newestTermOnly = true;
      const expiresAt = ymd ? endOfDayIn(ymd) : null;
      if (expiresAt) update.expiresAt = Timestamp.fromDate(expiresAt);
      await appendAudit(tx, actorOf(user), {
        type: "access.extended",
        target: { email, workspaceId: grant.workspaceId },
        details: {
          role: "advisor",
          before: { expiresAt: grant.expiresAt || null, programs: grant.programs, terms: grant.terms, newestTermOnly: grant.newestTermOnly },
          after: { expiresAt: expiresAt ? expiresAt.toISOString() : grant.expiresAt || null, programs, terms, newestTermOnly: newestTermOnly ?? grant.newestTermOnly },
        },
      });
      tx.set(ref, update, { merge: true });
      tx.create(
        accessLog().doc(),
        advisorLogEntry(
          user,
          "advisor_extend",
          email,
          { name: grant.name, programs, terms, newestTermOnly: newestTermOnly ?? grant.newestTermOnly, workspaceId: grant.workspaceId, expiresAt: expiresAt ? expiresAt.toISOString() : grant.expiresAt },
          { previousExpiresAt: grant.expiresAt || null },
        ),
      );
    });
    forgetNoAccess(email);
    return listAdvisors(user);
  }

  const removed = await adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const grant = parseAdvisorDoc(email, snap.data());
    if (!snap.exists || !grant) throw new HttpError(404, "That address is not an advisor.");
    if (!manages(mine, grant.workspaceId)) throw notMine();
    await appendAudit(tx, actorOf(user), {
      type: "access.removed",
      target: { email, workspaceId: grant.workspaceId },
      details: { previousRole: "advisor", name: grant.name, programs: grant.programs, terms: grant.terms, expiresAt: grant.expiresAt || null, via: "access_advisors" },
    });
    tx.delete(ref);
    tx.delete(prefsRef(email)); // what Ask remembered goes with the access, in the same commit (round 5 §6a)
    tx.delete(userPrefsRef(email)); // round 11: a staff row this address once had may have left a walkthrough flag
    tx.create(accessLog().doc(), advisorLogEntry(user, "advisor_remove", email, { ...grant }, { previousExpiresAt: grant.expiresAt || null }));
    return grant;
  });
  forgetNoAccess(email);
  removalsMemo().set(email, { until: Date.now() + REMOVAL_MEMO_MS, at: new Date().toISOString() });
  // Signed out everywhere at once (round 4b), after the removal committed and never fatal for it.
  await revokeSessions(user, email, { reason: "advisor_removed", role: null, previousRole: "advisor", workspaceId: removed.workspaceId });
  return listAdvisors(user);
}

/** Export's message preview (the sign-in line): which of these addresses have active advisor access covering this program and term. */
export async function checkAdvisorAccess(emails: readonly string[], program: string, term: Pick<Term, "id" | "workspaceId">): Promise<AdvisorCheck[]> {
  const clean = [...new Set(emails.map((e) => accessEmail(e)).filter((e): e is string => !!e))].slice(0, 40);
  if (!clean.length) return [];
  const snaps = await adminDb().getAll(...clean.map((e) => accessCol().doc(e)));
  const owner = snaps.some((s) => !s.exists) ? await readOwner() : null; // only an address with no row can be the owner
  let terms: Term[] | null = null;
  const out: AdvisorCheck[] = [];
  for (const snap of snaps) {
    const email = snap.id;
    const role = snap.get("role");
    // 2026-11-02 (SEC-004): staff only for a member of this term's own workspace, so an editor can't use the preview
    // to test whether any address is staff elsewhere or the App owner (one read, only for a staff row or the owner)
    const staffAnywhere = isStaffRole(role) || (!snap.exists && owner?.email === email);
    const staff = staffAnywhere && (await memberRole(term.workspaceId, email)) !== null;
    const grant = parseAdvisorDoc(email, snap.data());
    let advisor: AdvisorCheck["advisor"] = null;
    // A grant of another workspace is reported as no advisor access: its programs are none of this caller's business.
    if (grant && grant.workspaceId === term.workspaceId) {
      terms ??= await workspaceTerms(term.workspaceId);
      const ids = resolveAdvisorTerms(grant, terms).map((t) => t.id);
      advisor = { programs: grant.programs, expiresAt: grant.expiresAt, status: advisorStatus(grant).status, covers: advisorCovers(grant, ids, program, term.id) };
    }
    out.push({ email, edu: isEduEmail(email), staff, advisor });
  }
  return out;
}

// ---------- the advisor's own routes ----------
/** The access_log id of an advisor's hourly sign-in entry: the address, when the grant was added and the clock hour
 *  (2026-11-19, review of #142). Two server instances can both hold the row from before the sign-in (each remembers it
 *  up to a minute), and both would log it under a random id; under this one the second create fails, and its batch
 *  with it. `addedAt` is the row's own, the same on every instance. An advisor removed and added again in the same
 *  hour is a new grant, so its first sign-in gets its own entry (review of #157). */
export const advisorSignInLogId = (email: string, now = serverNow(), addedAt = "") =>
  `signin_${sha256Hex(`${email}\n${addedAt}\n${Math.floor(now / SIGNIN_LOG_EVERY_MS)}`).slice(0, 24)}`;

/** GET /api/me for an advisor: at most one sign-in audit entry per hour (lastSignInAt on the row + access_log). */
export async function recordAdvisorSignIn(user: SignedInAdvisor): Promise<void> {
  if (!shouldLogSignIn(user.advisor.lastSignInAt)) return;
  const now = FieldValue.serverTimestamp();
  const batch = adminDb().batch();
  // update(), not set-merge: a row removed between verifyUser and here fails the batch instead of coming back as a
  // ghost row holding only lastSignInAt (and the sign-in entry goes with it, which is right: they had no access).
  batch.update(accessCol().doc(user.email), { lastSignInAt: now });
  // create() under the grant's id for this hour: the entry another instance already wrote fails this batch quietly
  batch.create(accessLog().doc(advisorSignInLogId(user.email, serverNow(), user.advisor.addedAt)), advisorLogEntry(user, "advisor_signin", user.email, { ...user.advisor }));
  await batch.commit().catch(() => undefined); // never fatal for a sign-in
  // PR Q: the row this instance remembers (firebaseAdmin's auth cache) has no lastSignInAt yet; read it again, or the
  // next request here would log the sign-in a second time
  forgetNoAccess(user.email);
}

/** The access_log id of a grant's one `advisor_expired` entry: the address and the end date, so a repeat sign-in or
 *  two tabs at once cannot write a second one, and a grant extended and then lapsed again gets its own. */
export const advisorExpiredLogId = (email: string, expiresAt: string) => `expired_${sha256Hex(`${email}\n${expiresAt}`).slice(0, 24)}`;

/** `advisor_expired` (brief 4 §6), written once per grant the first time the advisor signs in after the end date
 *  (GET /api/me, the first call of every sign-in). No job sweeps rows that lapse quietly: an advisor who never comes
 *  back gets no entry, and the Access page still shows their row greyed with "Expired <date>" from the row itself.
 *  Never fatal: the answer is the same "Your advisor access ended on …" either way. */
export async function recordAdvisorExpiry(user: User): Promise<void> {
  if (!user.advisorExpiredAt) return;
  const ref = accessLog().doc(advisorExpiredLogId(user.email, user.advisorExpiredAt));
  try {
    // one transaction: the chain's access.expired_seen (round 6 §3.1) and the log entry, or neither
    await adminDb().runTransaction(async (tx) => {
      const [seen, row] = await tx.getAll(ref, accessCol().doc(user.email));
      if (seen.exists) return;
      const grant = parseAdvisorDoc(user.email, row.data());
      if (!grant || grant.expiresAt !== user.advisorExpiredAt) return; // extended or removed meanwhile
      await appendAudit(tx, actorOf(user), {
        type: "access.expired_seen",
        target: { email: user.email, workspaceId: grant.workspaceId },
        details: { role: "advisor", expiresAt: grant.expiresAt, programs: grant.programs, terms: grant.terms },
      });
      tx.create(ref, advisorLogEntry(user, "advisor_expired", user.email, { ...grant }, { actor: "system" }));
    });
  } catch {
    // ALREADY_EXISTS from a second tab, or Firestore unavailable: the entry is a record, not a gate
  }
}

export async function advisorHome(user: SignedInAdvisor): Promise<AdvisorHome> {
  const g = user.advisor;
  const terms = await advisorScope(user);
  const status = advisorStatus(g);
  return {
    email: g.email,
    programs: g.programs,
    expiresAt: g.expiresAt,
    expiresInDays: status.expiresInDays,
    note: g.note,
    newestTermOnly: g.newestTermOnly,
    autoPublished: g.autoPublished === true, // round 10 (A6)
    terms: terms.map((t) => termSummary(t, g.programs)),
  };
}

/** 404 for an unknown or deleted term, 403 (the advisor's scope in plain words) for a live term outside the grant. */
async function requireAdvisorTerm(user: SignedInAdvisor, termId: string): Promise<{ term: Term; scoped: Term[] }> {
  checkId(termId, "term id");
  const scoped = await advisorScope(user);
  const term = scoped.find((t) => t.id === termId);
  if (term) return { term, scoped };
  const anywhere = await termsCol().doc(termId).get();
  if (!anywhere.exists || anywhere.get("status") === "deleted") throw new HttpError(404, "Term not found.");
  throw new HttpError(403, scopeRefusal(user.advisor.programs, scoped.map((t) => t.name)));
}

/** One student id the advisor may act on, else 403 without saying whether the id exists elsewhere. */
function requireScopedStudent(user: SignedInAdvisor, dataset: Dataset, student: unknown): string {
  const id = typeof student === "string" && student.trim() && student.length <= 64 ? student.trim() : bad("student is required.");
  if (!scopedStudentIds(dataset, user.advisor.programs).has(id)) {
    throw new HttpError(403, `${id} is not a student in your programs (${user.advisor.programs.join(" + ")}).`);
  }
  return id;
}

/** Each granted program's latest filed workbook: only that program's advisor_{P}.xlsx copies of the run the advisor
 *  sees are read (round 10, A7), never every filed document of the term. `shown` is that run as the view loaded it (no
 *  extra read). Round 2 audit (2026-10-31): only a copy the server generated for that run counts (archive.ts
 *  advisorCopyOk), so a FINAL term serves nothing but the FINAL run's own copy and a draft term nothing but its head
 *  run's. */
async function latestAdvisorFiles(term: Term, programs: readonly string[], shown?: HeadState | null): Promise<AdvisorTermView["files"]> {
  const runId = advisorRunId(term);
  const run = shown && shown.run.id === runId ? shown.run : null;
  const found = await Promise.all(
    programs.map((p) => (term.workspaceId ? latestTermArchiveFile(term.workspaceId, term.id, p, `advisor_${p}.xlsx`, runId, { run }).catch(() => null) : null)),
  );
  const out: AdvisorTermView["files"] = {};
  programs.forEach((p, i) => {
    const f = found[i];
    // round 10 (F5): the version the copy was made from; round 10 (A9): FINAL from the stored run, and out of date once
    // the run has a newer version than the copy's (round 2 audit: on a draft run too, wherever the run is known)
    out[p] = f ? { id: f.id, filename: f.filename, createdAt: f.createdAt, ...fileState(term, f, run), versionId: f.versionId ?? null } : null;
  });
  return out;
}

/** Round 10 (A9): a filed copy is FINAL when it was made from the term's FINAL run. Round 2 audit (2026-10-31): out of
 *  date when its run (as loaded) has a newer version than the one it was made from, on a draft run too (was: FINAL
 *  only, so a draft term's advisor saw an older version's workbook as current). A copy with no versionId is never
 *  called out of date: nobody can tell. */
export function fileState(term: Pick<Term, "finalRunId">, f: { runId?: string | null; versionId?: string | null }, run?: { id: string; headVersionId: string } | null): { final: boolean; outOfDate: boolean } {
  const final = !!term.finalRunId && f.runId === term.finalRunId;
  return { final, outOfDate: outOfDateCopy(f, run && run.id === f.runId ? { id: run.id, headVersionId: run.headVersionId } : null) };
}

/** One `advisor_view` audit entry per advisor, term and hour (the full view and the light refetch alike); a write, no read.
 *  Round 10 (A10): never for the platform operator's preview (its own chain entry records it instead). */
async function auditView(user: SignedInAdvisor, termId: string, runId: string, versionId: string, view: NonNullable<AdvisorTermView["view"]>): Promise<void> {
  if (previews.has(user) || !shouldLogView(user.email, termId)) return;
  const batch = adminDb().batch();
  writeAudit(
    batch,
    termId,
    user,
    "advisor_view",
    { runId, versionId, meta: { programs: view.programs.map((p) => p.name), students: view.students.length, batched: "one entry per advisor, term and hour" } },
    advisorAuditRef(termId),
  );
  await batch.commit().catch(() => undefined);
}

export async function advisorTermView(user: SignedInAdvisor, termId: string): Promise<AdvisorTermView> {
  const { term } = await requireAdvisorTerm(user, termId);
  const programs = user.advisor.programs;
  // round 10 (A7): the FINAL run once one is marked final. PR 4a.1: its stored seats here; the view below reads the
  // saved ones, or says "seats unknown" (viewWithSeats)
  const loading = advisorRun(term, { seatsNow: false });
  const [head, requests, files] = await Promise.all([loading, listChangeRequests(term, user, loading), loading.then((h) => latestAdvisorFiles(term, programs, h))]);
  const summary = termSummary(term, programs);
  if (!head) return { term: summary, run: null, view: null, requests: requests.requests, files };
  // round 9 (review): the unit targets the run was built with (Build applies the term's), the same as the workbook the
  // advisor downloads from this run; a target changed since reaches the view with the next build
  const view = await viewWithSeats(term, head.dataset, head.version.assignments, head.version.unplaced, programs);
  await auditView(user, term.id, head.run.id, head.version.version.id, view);
  return {
    term: summary,
    run: { id: head.run.id, number: head.run.number, status: head.run.status, headVersionId: head.run.headVersionId, versionNumber: head.version.version.number },
    view,
    requests: requests.requests,
    files,
  };
}

/** The term for a light refetch: picked terms need only this term's doc (the grant lists it); "newest term only", or a
 *  term the grant doesn't list, takes the full path (the workspace's term list, or the scope refusal). */
async function requireAdvisorTermLight(user: SignedInAdvisor, termId: string): Promise<Term> {
  const g = user.advisor;
  if (g.newestTermOnly || !g.terms.includes(checkId(termId, "term id"))) return (await requireAdvisorTerm(user, termId)).term;
  const snap = await termsCol().doc(termId).get();
  if (!snap.exists || snap.get("status") === "deleted") throw new HttpError(404, "Term not found.");
  const term = termOf(snap);
  return term.workspaceId === g.workspaceId ? term : (await requireAdvisorTerm(user, termId)).term;
}

export interface AdvisorTermLive {
  term: AdvisorTermSummary;
  run: AdvisorTermView["run"];
  view: AdvisorTermView["view"];
  /** What changed since the version the tab showed, in the advisor's programs only (others are only counted). */
  lastChanges: { entries: LiveChange[]; others: number };
}

/**
 * GET /api/advisor/terms/{t}?live=1 (round 5 §4): the light refetch after the term's counter moved for one of the
 * advisor's programs: the head schedule the advisor may see and what changed, without the requests, the files or the
 * other granted terms. `run`/`version` come from the counter doc; while `run` is the head run neither the run doc nor
 * (cached, immutable) the version or the dataset is read again. Reads: the access row and the term, plus the version
 * on a cache miss.
 */
export async function advisorTermLive(user: SignedInAdvisor, termId: string, q: { run: string | null; version: string | null; since: string | null }): Promise<AdvisorTermLive> {
  const term = await requireAdvisorTermLight(user, termId);
  const programs = user.advisor.programs;
  const summary = termSummary(term, programs);
  const none = { entries: [], others: 0 };
  // round 10 (A7): the run the advisor sees (the FINAL one once a run is marked final); the counter names the head, so
  // while staff revise a newer draft the counter's version is never taken for the FINAL run's (`known` is unset then)
  const runId = advisorRunId(term);
  if (!runId) return { term: summary, run: null, view: null, lastChanges: none };
  const known = q.run === runId && q.version ? knownRun(term.id, runId) : undefined;
  const run = known ? null : await getRun(term.id, runId);
  // the version the counter named: tied to the head run by its path (another run's or an unknown id is 404) and cut to
  // the advisor's scope below; confirming it is still the head would cost the run read this path saves (R5-24)
  const versionId = run ? run.headVersionId : q.version!;
  const [data, ds] = await Promise.all([getVersion(term.id, runId, versionId), getDataset(term.id, run ? run.datasetId : known!.datasetId)]);
  // PR 4a.1 (EGM review): the live refresh reads the seats a save reads too, or says "seats unknown"
  const view = await viewWithSeats(term, ds.dataset, data.assignments, data.unplaced, programs);
  await auditView(user, term.id, runId, versionId, view);
  const mine = new Set(view.students.map((st) => st.andrewId));
  const lastChanges = await changesSince(term.id, runId, data.version, q.since, (student) => mine.has(student), programs, user.email);
  return {
    term: summary,
    run: {
      id: runId,
      number: run?.number ?? known!.number,
      status: run?.status ?? (term.finalRunId === runId ? "final" : known!.test ? "test" : "draft"),
      headVersionId: versionId,
      versionNumber: data.version.number,
    },
    view,
    lastChanges,
  };
}

/** The sections one of the advisor's students may be asked into, with live seats (POST: the id travels in the body). */
export async function advisorTargets(user: SignedInAdvisor, termId: string, body: Record<string, unknown>): Promise<AdvisorTargets> {
  const { term } = await requireAdvisorTerm(user, termId);
  const head = (await advisorRun(term)) ?? bad("This term has no schedule yet."); // round 10 (A7)
  const student = requireScopedStudent(user, head.dataset, body.student);
  const course = typeof body.course === "string" && body.course.trim() && body.course.length <= 40 ? body.course.trim() : bad("course is required.");
  // Only a course of this student's plan: anything else would hand out another program's timetable and seats.
  const inPlan = [...head.version.assignments, ...head.version.unplaced].some((r) => r[0] === student && r[1] === course);
  if (!inPlan) bad(`${course} is not in ${student}'s plan this term.`);
  return changeTargets(head.dataset, head.version.assignments, student, course);
}

/** The latest filed advisor workbook of one granted program; downloads are audited one by one, and limited per hour
 *  (round 5) so a loop can't flood Erin's advisor audit or burn reads on the workbook's chunks. Round 2 audit
 *  (2026-10-31): the copy the server generated for the run the advisor sees, its bytes checked against the digest it
 *  stored (readAdvisorWorkbook), always sent as an xlsx; none yet is the 404 "not produced yet". Another run's copy
 *  only with `older` (?older=1), and then its name starts OLDER-r{run}v{version}- and `older` says which. */
export async function advisorFile(user: SignedInAdvisor, termId: string, program: string, older = false): Promise<{ filename: string; contentType: string; bytes: Buffer; older: string | null }> {
  const { term } = await requireAdvisorTerm(user, termId);
  if (!user.advisor.programs.includes(program)) throw new HttpError(403, scopeRefusal(user.advisor.programs, [term.name]));
  const rate = await consumeQuota("advisor_download_rate", user.email, Date.now(), DOWNLOADS_PER_HOUR);
  if (!rate.ok) throw new HttpError(429, hourlyLimitText("Workbook downloads", DOWNLOADS_PER_HOUR, rate.retryAfterSec));
  // not latestAdvisorFiles: a run read that fails is an error here (fail closed), never "not produced yet"
  const f = term.workspaceId ? await latestTermArchiveFile(term.workspaceId, term.id, program, `advisor_${program}.xlsx`, advisorRunId(term), { older }) : null;
  if (!f) throw new HttpError(404, `No ${program} workbook has been produced for ${term.name} yet. Ask the program office to build or export it.`);
  const { file, bytes } = await readAdvisorWorkbook(term.workspaceId, f.id);
  const olderTag = f.older ? `r${file.generated?.runNumber ?? "?"}v${file.versionNumber ?? "?"}` : null;
  // the chain's data.export (round 6 §3.1), BEFORE the bytes go out: a failed entry means no file (503)
  await appendAuditNow(actorOf(user), {
    type: "data.export",
    target: { termId: term.id, ...(file.runId ? { runId: file.runId } : {}), workspaceId: term.workspaceId, program, file: file.filename },
    details: { source: "advisor_workbook", fileId: file.id, size: bytes.length, contentType: XLSX_TYPE, ...(olderTag ? { older: olderTag } : {}) },
  });
  const batch = adminDb().batch();
  writeAudit(batch, term.id, user, "advisor_view", { runId: file.runId || null, meta: { file: file.filename, program } }, advisorAuditRef(term.id));
  await batch.commit().catch(() => undefined);
  return { filename: olderTag ? `OLDER-${olderTag}-${file.filename}` : file.filename, contentType: XLSX_TYPE, bytes, older: olderTag };
}

// ---------- change requests ----------
const toRequest = (d: FirebaseFirestore.DocumentSnapshot): ChangeRequest => fromSnap<ChangeRequest>(d);

/** How many of an advisor's own requests their term page lists (besides every pending one). */
const OWN_REQUESTS = 20;

/** A change request's id sorts newest first (store.newestFirstId), so an equality-only query on the requester returns
 *  their newest requests first with no composite index (round 4b). Requests filed before keep their random ids. */
export const changeRequestId = newestFirstId;

/**
 * Staff: every pending request of the term plus the newest 200 decided ones, newest first. An advisor (`own`): their
 * newest OWN_REQUESTS (ids sort newest first) and every pending one, for programs they still hold (a re-added advisor
 * never sees an old request for another program).
 * `requesterAccessRemoved` is worked out at read time: the requester's row no longer covers that program and term
 * (removed, expired, or narrowed), so nothing has to be written per request when access changes.
 * `head`: the term's head state when the caller already loads it (the advisor view); else it is read once, only
 * when something is pending.
 */
export async function listChangeRequests(term: Term, own?: SignedInAdvisor, head?: Promise<HeadState | null>): Promise<ChangeRequestList> {
  const col = requestsCol(term.id);
  let rows: ChangeRequest[];
  if (own) {
    // Their newest OWN_REQUESTS (one read each, on every page view; doc-id order is newest first, changeRequestId).
    // Equality filters only: an orderBy on createdAt would need a composite index. A full page could still leave out an
    // older pending request, so only then are their pending ones (at most PENDING_REQUESTS_MAX) read as well.
    const any = await col.where("requester", "==", own.email).limit(OWN_REQUESTS).get();
    const pending =
      any.size < OWN_REQUESTS ? null : await col.where("requester", "==", own.email).where("status", "==", "pending").limit(PENDING_REQUESTS_MAX + 1).get();
    const byId = new Map<string, ChangeRequest>();
    for (const d of [...(pending?.docs ?? []), ...any.docs]) byId.set(d.id, toRequest(d));
    rows = [...byId.values()].filter((r) => own.advisor.programs.includes(r.program));
  } else {
    const [pending, recent] = await Promise.all([col.where("status", "==", "pending").limit(500).get(), col.orderBy("createdAt", "desc").limit(200).get()]);
    const byId = new Map<string, ChangeRequest>();
    for (const d of [...pending.docs, ...recent.docs]) byId.set(d.id, toRequest(d));
    rows = [...byId.values()];
  }
  const requests = await withLiveState(term, rows, own, head);
  return { requests, pending: requests.filter((r) => r.status === "pending").length };
}

/** Round 10 (A4, from listChangeRequests): the rows newest first, each pending one with the student's section NOW and
 *  whether its requester still covers it; decided ones as recorded. Reads: the requesters' rows (staff), the
 *  workspace's terms (unless `known` holds them) and the head, only when something is pending. */
async function withLiveState(term: Term, rows: ChangeRequest[], own?: SignedInAdvisor, head?: Promise<HeadState | null>, known?: readonly Term[]): Promise<ChangeRequest[]> {
  rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const requesters = [...new Set(rows.filter((r) => r.status === "pending").map((r) => r.requester))];
  const covers = new Map<string, (program: string) => boolean>();
  if (own && requesters.length) {
    // the caller's own row was read for this request (verifyUser) and its terms resolved: nothing to read again
    const ids = (await advisorScope(own)).map((t) => t.id);
    covers.set(own.email, (program) => advisorCovers(own.advisor, ids, program, term.id));
  } else if (requesters.length) {
    const docs = await adminDb().getAll(...requesters.map((e) => accessCol().doc(e)));
    let terms: Term[] | null = null;
    for (const d of docs) {
      if (isStaffRole(d.get("role"))) {
        covers.set(d.id, () => true);
        continue;
      }
      const g = parseAdvisorDoc(d.id, d.data());
      if (!g || g.workspaceId !== term.workspaceId) continue;
      terms ??= known ? known.filter((t) => t.workspaceId === term.workspaceId) : await workspaceTerms(term.workspaceId);
      const ids = resolveAdvisorTerms(g, terms).map((t) => t.id);
      covers.set(d.id, (program) => advisorCovers(g, ids, program, term.id));
    }
  }
  // A pending request shows the student's section NOW, from the head version: other approvals or Erin's edits may
  // have moved them since they asked. Decided requests keep their record.
  // An advisor sees the live section only for a student still in their programs in that head (a student re-mapped to
  // another program keeps the section stored when they asked: where an out-of-scope student sits now is not theirs).
  // round 10 (A7): an advisor's own list against the run they see; staff's against the head
  // only where students are: the run's stored seats (no capacities read)
  const current = requesters.length ? await (head ?? (own ? advisorRun(term, { seatsNow: false }) : headState(term, { seatsNow: false }))).catch(() => null) : null;
  const placed = current ? new Map(current.version.assignments.map((a) => [pairOf(a[0], a[1]), a[2]])) : null;
  const inScope = own && current ? scopedStudentIds(current.dataset, own.advisor.programs) : null;
  const liveFrom = (r: ChangeRequest) => (placed && (!inScope || inScope.has(r.student)) ? (placed.get(pairOf(r.student, r.course)) ?? null) : r.from);
  return rows.map((r) =>
    r.status === "pending"
      ? { ...r, from: liveFrom(r), requesterAccessRemoved: !(covers.get(r.requester)?.(r.program) ?? false) }
      : { ...r, requesterAccessRemoved: r.requesterAccessRemoved === true },
  );
}

/** The Advisors tab's queue: at most this many pending requests of one term (`truncated` past it). */
export const QUEUE_PER_TERM = 50;
/** Round 10 (integration): the queue asks at most this many live terms, newest first (one query each); a super admin's
 *  list of every workspace's live terms reads at most QUEUE_TERMS_READ term docs. */
export const QUEUE_TERMS = 100;
export const QUEUE_TERMS_READ = 500;

/**
 * GET /api/access/advisors/requests (round 10, A4; admin and above): the pending change requests of every live (open
 * or final) term in the workspaces the caller manages advisors in (owner or admin of; for a super admin, every one they
 * are a member of; every one for the operator), newest term first, each with the student's section now as the dashboard card shows it. One equality
 * query per term (at most QUEUE_PER_TERM + 1 docs) for the newest QUEUE_TERMS terms, then the requesters' rows and the
 * head only for a term with something pending. Reads only.
 */
export async function advisorRequestsAcrossTerms(user: SignedIn): Promise<AdvisorRequestsAcrossTerms> {
  const managed = await managedWorkspaces(user);
  // round 10 review: a plain super admin's queue holds only the workspaces they belong to (requireTermAccess 404s the
  // rest); only the platform operator's holds every workspace's live terms
  const mine = managed === null && !isOperator(user) ? new Set((await listWorkspaces(user)).map((w) => w.id)) : managed;
  // round 10 (integration): a super admin's term list is bounded too (QUEUE_TERMS_READ docs at most)
  const all =
    mine === null
      ? (await termsCol().where("status", "in", ["open", "final"]).limit(QUEUE_TERMS_READ).get()).docs.map(termOf)
      : (await Promise.all([...mine].map((ws) => workspaceTerms(ws)))).flat();
  // newest first by year, season and creation (advisors.termsNewestFirst, as the advisors' own term lists); round 10
  // (integration): at most QUEUE_TERMS of them are asked, the rest counted in `termsLeftOut`
  const everyLive = termsNewestFirst(all.filter((t) => t.status === "open" || t.status === "final"));
  const live = everyLive.slice(0, QUEUE_TERMS);
  const termsLeftOut = everyLive.length - live.length;
  const terms = await Promise.all(
    live.map(async (t) => {
      const snap = await requestsCol(t.id).where("status", "==", "pending").limit(QUEUE_PER_TERM + 1).get();
      if (snap.empty) return null;
      // a super admin's term list is the live terms only: a requester's picked archived term needs its full list
      const requests = await withLiveState(t, snap.docs.slice(0, QUEUE_PER_TERM).map(toRequest), undefined, undefined, mine === null ? undefined : all);
      return { termId: t.id, termName: t.name, workspaceId: t.workspaceId, final: t.status === "final", requests, truncated: snap.size > QUEUE_PER_TERM };
    }),
  );
  const waiting = terms.filter((t): t is NonNullable<typeof t> => t !== null);
  return { terms: waiting, pending: waiting.reduce((n, t) => n + t.requests.length, 0), ...(termsLeftOut > 0 ? { termsLeftOut } : {}) };
}

export async function createChangeRequest(user: SignedInAdvisor, termId: string, body: Record<string, unknown>): Promise<ChangeRequest> {
  const { term } = await requireAdvisorTerm(user, termId);
  if (term.status === "archived") throw new HttpError(409, "This term is archived; it can't be changed.");
  const rate = await consumeQuota("advisor_request_rate", user.email, Date.now(), CHANGE_REQUESTS_PER_HOUR);
  if (!rate.ok) throw new HttpError(429, hourlyLimitText("Change requests and withdrawals", CHANGE_REQUESTS_PER_HOUR, rate.retryAfterSec));
  const reasonErr = reasonError(body.reason);
  if (reasonErr) bad(reasonErr);
  const reason = String(body.reason).trim();
  const to = typeof body.to === "string" && body.to.trim() && body.to.length <= 60 ? body.to.trim() : bad("to (a section) is required.");
  const course = typeof body.course === "string" && body.course.trim() && body.course.length <= 40 ? body.course.trim() : bad("course is required.");
  // round 10 (A7): checked on the run the advisor sees (the FINAL one while staff revise; approval re-checks the head)
  const head = (await advisorRun(term)) ?? bad("This term has no schedule yet.");
  const student = requireScopedStudent(user, head.dataset, body.student);
  const check = checkChangeRequest(head.dataset, head.version.assignments, head.version.unplaced, { student, course, to });
  if (!check.ok) throw new HttpError(400, check.reason);
  // Only this advisor's pending requests are read (two equality filters, no composite index), at most 26.
  const pendingSnap = await requestsCol(term.id).where("requester", "==", user.email).where("status", "==", "pending").limit(PENDING_REQUESTS_MAX + 1).get();
  const pending = pendingSnap.docs.map(toRequest);
  if (pending.length >= PENDING_REQUESTS_MAX) throw new HttpError(429, `You have ${pending.length} requests waiting for staff; wait for a decision before asking for more.`);
  if (pending.some((r) => r.student === student && r.course === course && r.to === to)) {
    throw new HttpError(409, "You already asked for this change; it's waiting for staff.");
  }
  const program = head.dataset.students.find((s) => s.andrewId === student)?.program ?? user.advisor.programs[0];
  const ref = requestsCol(term.id).doc(changeRequestId());
  const now = Timestamp.now();
  const data = {
    status: "pending",
    requester: user.email,
    program,
    student,
    course,
    from: check.from,
    to,
    toCourse: check.toCourse,
    kind: check.kind,
    reason,
    runId: head.run.id,
    versionId: head.version.version.id,
    seats: { load: check.load, capacity: check.capacity },
    createdAt: now,
    updatedAt: now,
    decidedBy: null,
    decidedAt: null,
    decisionNote: null,
    appliedRunId: null,
    appliedVersionId: null,
    requesterAccessRemoved: false,
    // round 10 (A9): filed on a FINAL term: an admin approves it, as a new version of the FINAL run
    ...(term.status === "final" ? { finalTerm: true } : {}),
  };
  // one transaction (was a batch): the chain's request.created (round 6 §3.1), the request, its audit entry and the
  // live counter, or none of them
  await adminDb().runTransaction(async (tx) => {
    await appendAudit(tx, actorOf(user), {
      type: "request.created",
      target: { termId: term.id, runId: head.run.id, versionId: head.version.version.id, email: user.email, student, program },
      details: { requestId: ref.id, course, from: check.from, to, toCourse: check.toCourse, kind: check.kind, seats: data.seats, reason, ...(data.finalTerm ? { finalTerm: true } : {}) },
    });
    tx.create(ref, data);
    writeAudit(
      tx,
      term.id,
      user,
      "change_requested",
      {
        runId: head.run.id,
        versionId: head.version.version.id,
        student,
        course,
        from: check.from,
        to,
        reason,
        meta: { requestId: ref.id, program, kind: check.kind, toCourse: check.toCourse, seats: data.seats },
      },
      advisorAuditRef(term.id),
    );
    liveBump(tx, term.id, { programs: [program], requests: true }); // Erin's Advisor changes card updates live
  });
  const request = { id: ref.id, ...(plain(data) as object) } as ChangeRequest;
  return request;
}

/** A decision in progress holds the request for this long: withdraw and a second decision wait it out. */
export const CLAIM_MS = 60_000;
const claimed = (snap: FirebaseFirestore.DocumentSnapshot, now = Date.now()) => {
  const c = snap.get("claim") as { at?: unknown } | null | undefined;
  return !!c && typeof c.at === "number" && now - c.at < CLAIM_MS;
};
const BUSY = "Staff are deciding this request right now; try again in a minute.";

export async function withdrawChangeRequest(user: SignedInAdvisor, termId: string, body: Record<string, unknown>): Promise<ChangeRequest> {
  const { term } = await requireAdvisorTerm(user, termId);
  const id = checkId(body.id, "request id");
  // Withdrawals count against the same hourly limit as requests, so request → withdraw can't loop.
  const rate = await consumeQuota("advisor_request_rate", user.email, Date.now(), CHANGE_REQUESTS_PER_HOUR);
  if (!rate.ok) throw new HttpError(429, hourlyLimitText("Change requests and withdrawals", CHANGE_REQUESTS_PER_HOUR, rate.retryAfterSec));
  const ref = requestsCol(term.id).doc(id);
  return adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get("requester") !== user.email) throw new HttpError(404, "Request not found.");
    if (snap.get("status") !== "pending") throw new HttpError(409, "Staff already decided this request.");
    if (claimed(snap)) throw new HttpError(409, BUSY);
    const update = { status: "withdrawn", updatedAt: Timestamp.now() };
    await appendAudit(tx, actorOf(user), {
      type: "request.withdrawn",
      target: { termId: term.id, ...(snap.get("runId") ? { runId: String(snap.get("runId")) } : {}), email: user.email, student: String(snap.get("student") ?? ""), program: String(snap.get("program") ?? "") },
      details: { requestId: id, course: snap.get("course") ?? null, from: snap.get("from") ?? null, to: snap.get("to") ?? null, before: "pending", after: "withdrawn" },
    });
    tx.update(ref, update);
    liveBump(tx, term.id, { programs: [String(snap.get("program") ?? "")], requests: true });
    writeAudit(
      tx,
      term.id,
      user,
      "change_withdrawn",
      {
        runId: snap.get("runId") ?? null,
        versionId: snap.get("versionId") ?? null,
        student: snap.get("student"),
        course: snap.get("course"),
        from: snap.get("from") ?? null,
        to: snap.get("to"),
        meta: { requestId: id, program: snap.get("program") },
      },
      advisorAuditRef(term.id),
    );
    return { ...toRequest(snap), ...(plain(update) as object) } as ChangeRequest;
  });
}

/** Round 10 (A9): an advisor's direct edit (or Ask proposal) on a final term: it goes through a change request now. */
export const FINAL_TERM_EDIT = "This term is final. Send a change request; an admin approves it on the Advisors tab.";
/** Round 10 (A9): an editor approving a request on a final term (an approval changes the FINAL run). */
export const FINAL_APPROVE_ADMIN_ONLY =
  "This term is final: only an admin of its workspace approves a request on it (on the Advisors tab), as a new version of the FINAL run. You can still reject it.";

/**
 * Erin's decision (editor, admin or super admin). Reject is one transaction. Approve first CLAIMS the pending request
 * in a transaction (a withdraw or a second decision is refused while the claim is fresh), re-runs the same seat /
 * conflict / alternative check against the CURRENT head version (two advisors asking for the same last seat: the
 * second approval is refused), saves the change as an ordinary version through createVersion (checked, audited,
 * undoable), then marks the request approved; any failure releases the claim. An archived term is refused. Round 10
 * (A9): on a final term only an admin approves (403 for an editor), and the change is saved as a new version of the
 * FINAL run (createVersion's amendFinal: the run and the term stay final; 409 when the FINAL run isn't the head).
 */
export async function decideChangeRequest(user: SignedIn, term: Term, body: Record<string, unknown>): Promise<{ request: ChangeRequest; applied: { runId: string; versionId: string } | null }> {
  // round 8 (review of PR 170): a decision note with a lone half of a surrogate pair was a raw 500 (a long one was stored
  // with U+FFFD in its place), and an approval applied the change before the note's write failed, leaving the request
  // pending: refused in words before anything is read or written
  if (loneHalfIn(body)) bad(HALF_REFUSAL);
  const id = checkId(body.id, "request id");
  const action = body.action === "approve" || body.action === "reject" ? body.action : bad("action must be approve or reject.");
  const note = body.note === undefined || body.note === null ? null : typeof body.note === "string" && body.note.length <= 300 ? body.note.trim() || null : bad("note is at most 300 characters.");
  // the section Erin's card showed as the student's current one (round 5): approving over a later change is refused
  const expectFrom = !("expectFrom" in body) ? undefined : body.expectFrom === null ? null : typeof body.expectFrom === "string" && body.expectFrom.length <= 60 ? body.expectFrom : bad("expectFrom must be a section or null.");
  const ref = requestsCol(term.id).doc(id);
  const now = Timestamp.now();
  const pendingOrThrow = (snap: FirebaseFirestore.DocumentSnapshot) => {
    if (!snap.exists) throw new HttpError(404, "Request not found.");
    const status = snap.get("status");
    if (status !== "pending") throw new HttpError(409, `This request was already ${status}.`);
    if (claimed(snap)) throw new HttpError(409, BUSY);
    return toRequest(snap);
  };

  const decided = (req: ChangeRequest, decision: "approved" | "rejected", applied: { runId: string; versionId: string } | null) => ({
    type: "request.decided" as const,
    target: { termId: term.id, ...(applied ?? { runId: req.runId, versionId: req.versionId }), email: req.requester, student: req.student, program: req.program },
    details: { requestId: id, decision, note, course: req.course, from: req.from, to: req.to, requester: req.requester, ...(applied ? { applied } : {}) },
  });

  if (action === "reject") {
    return adminDb().runTransaction(async (tx) => {
      const req = pendingOrThrow(await tx.get(ref));
      const update = { status: "rejected", decidedBy: user.email, decidedAt: now, decisionNote: note, updatedAt: now, claim: null };
      await appendAudit(tx, actorOf(user), decided(req, "rejected", null));
      tx.update(ref, update);
      liveBump(tx, term.id, { programs: [req.program], requests: true });
      writeAudit(tx, term.id, user, "change_rejected", {
        runId: req.runId,
        versionId: req.versionId,
        student: req.student,
        course: req.course,
        from: req.from,
        to: req.to,
        reason: note,
        meta: { requestId: id, requester: req.requester, program: req.program, requesterReason: req.reason },
      });
      return { request: { ...req, ...(plain(update) as object) } as ChangeRequest, applied: null };
    });
  }

  if (term.status === "archived") throw new HttpError(409, "This term is archived; it can't be changed.");
  // round 10 (A9): a final term's request amends its FINAL run, an admin's decision; the store re-checks the term
  const amendFinal = term.status === "final";
  // round 10 (integration): and an admin of this workspace (or its owner, or a super admin): who decides on a FINAL term
  // is who sees it in the Advisors tab's queue (managedWorkspaces), never a global admin who only edits here
  if (amendFinal && (!hasRole(user.role, "admin") || !(await managesAdvisorsIn(user, term.workspaceId)))) throw new HttpError(403, FINAL_APPROVE_ADMIN_ONLY);
  if (amendFinal && (!term.finalRunId || term.finalRunId !== term.headRunId)) throw new HttpError(409, AMEND_FINAL_STALE);
  const claimAt = Date.now();
  const req = await adminDb().runTransaction(async (tx) => {
    const r = pendingOrThrow(await tx.get(ref));
    tx.update(ref, { claim: { by: user.email, at: claimAt } });
    return r;
  });
  const release = () => ref.update({ claim: null }).catch(() => undefined);
  let applied: { runId: string; versionId: string };
  let check: Awaited<ReturnType<typeof applyCheckedChange>>["check"];
  try {
    const head = (await headState(term)) ?? bad("This term has no schedule to apply the change to.");
    // without `expectFrom` (a caller other than the dashboard) the approval applies on the current head, as in round 4
    if (expectFrom !== undefined) await refuseIfSectionMoved(term, head, req.student, req.course, expectFrom, req.versionId);
    // the same check-apply-save path as an advisor's direct edit and Ask (edits.ts); a save to another student meanwhile
    // is retried on the new head (this student's section is then still what the card showed)
    const done = await withStaleWording(term, head, req.student, (h) =>
      applyCheckedChange(
        user,
        term,
        h,
        { student: req.student, course: req.course, to: req.to },
        `Advisor request (${req.requester}): ${req.reason}`,
        (why) => `Can't apply this request now: ${why}`,
        // the version's chain entry (schedule.<kind>, or schedule.final_amended) names the request it applies
        { auditMeta: { requestId: id, requester: req.requester, program: req.program, via: "request" }, ...(amendFinal ? { amendFinal: true } : {}) },
      ),
    );
    check = done.check;
    applied = { runId: done.saved.run.id, versionId: done.saved.version.id };
  } catch (err) {
    await release();
    throw err;
  }
  // `from`: the section the change really moved the student from (it may have changed since they asked)
  const update = { status: "approved", decidedBy: user.email, decidedAt: now, decisionNote: note, from: check.from, appliedRunId: applied.runId, appliedVersionId: applied.versionId, updatedAt: now, claim: null };
  await adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    // The claim kept withdraw and other decisions out; the version exists, so the request is marked approved (with
    // its request.decided entry; the version itself was recorded by createVersion's own transaction).
    await appendAudit(tx, actorOf(user), decided({ ...req, from: check.from }, "approved", applied));
    tx.update(ref, update);
    liveBump(tx, term.id, { programs: [req.program], requests: true });
    writeAudit(tx, term.id, user, "change_approved", {
      ...applied,
      student: req.student,
      course: req.course,
      from: check.from,
      to: req.to,
      reason: note,
      meta: { requestId: id, requester: req.requester, program: req.program, requesterReason: req.reason, kind: check.kind, toCourse: check.toCourse, claimedAt: claimAt, wasClaimedBy: (snap.get("claim") as { by?: string } | null)?.by ?? null,
        // round 10 (integration): History's approval row says "FINAL amended" (V6 reads it) when it was saved on the FINAL run
        ...(amendFinal ? { amendsFinal: true } : {}) },
    });
  }).catch(async (err: unknown) => {
    // the change is saved (its own transaction, with its entry); the request stays pending and unclaimed, and the
    // answer says the log couldn't be written (fail closed for the decision). A second Approve re-checks the head: the
    // student is already in the asked section, so it is refused, never applied twice.
    await release();
    throw err;
  });
  return { request: { ...req, ...(plain(update) as object) } as ChangeRequest, applied };
}

// ---------- direct edits (round 5 §3: "Can edit" advisors) ----------
/** What a direct edit (or a change applied from Ask) answers: the new head and the change, for "My changes" and the
 *  live counter check (the tab skips the refetch its own write already caused). */
export interface EditResult {
  runId: string;
  versionId: string;
  versionNumber: number;
  change: { student: string; course: string; from: string | null; to: string | null; toCourse: string };
  seats: { before: number; after: number; capacity: number } | null;
}

/** Round 10 (A7): a Can-edit advisor's edit while staff revise a newer draft of a FINAL run. */
export const REVISING_EDIT = "Staff are revising this term's FINAL schedule, so edits are off until it is final again. Send a change request instead.";

/** A final term can't take a direct edit (round 10, A9: a change request instead, which an admin approves); an archived
 *  one can't change at all; round 10 (A7): nor a term whose FINAL run is being revised (the advisor sees the FINAL run,
 *  staff work on a draft). */
function editableTerm(term: Term): void {
  if (term.status === "final") throw new HttpError(409, FINAL_TERM_EDIT);
  if (term.status === "archived") throw new HttpError(409, "This term is archived; it can't be changed.");
  if (revising(term)) throw new HttpError(409, REVISING_EDIT);
}

/** Edit rights first (a read-only advisor files change requests instead), then the term, the quota and the head. */
async function editGate(user: SignedInAdvisor, termId: string): Promise<{ term: Term; head: HeadState }> {
  if (!permissionsOfUser(user).canEdit) throw new HttpError(403, ADVISOR_READ_ONLY);
  const { term } = await requireAdvisorTerm(user, termId);
  editableTerm(term);
  const rate = await consumeQuota("edit_rate", user.email, Date.now(), EDITS_PER_HOUR);
  if (!rate.ok) throw new HttpError(429, hourlyLimitText("Direct edits", EDITS_PER_HOUR, rate.retryAfterSec));
  const head = (await advisorRun(term)) ?? (() => {
    throw new HttpError(409, `${term.name} has no schedule yet.`);
  })();
  return { term, head };
}

/**
 * Round 9 (QA A1): the log row of an advisor's own change (advisor_edit, advisor_revert, advisor_ask_change), so
 * the owner sees it on the Advisors tab without opening History. It is written in the version's own transaction
 * (VersionOpts.alsoInTx): the change and its row commit together, or neither does. One change per version, so `count`
 * is 1; the term id goes in `terms` (the Access page names it) and the workspace decides who may read the row.
 * Round 9 review: it goes to the term's workspace's advisor_activity (store.advisorActivityCol), not access_log, so a
 * busy week of edits never pushes a staff or grant row out of the Access logs.
 */
function advisorActivity(user: SignedInAdvisor, term: Term, action: "advisor_edit" | "advisor_revert" | "advisor_ask_change", program: string | null): NonNullable<VersionOpts["alsoInTx"]> {
  return (tx, saved) => {
    tx.create(
      advisorActivityCol(term.workspaceId).doc(),
      advisorLogEntry(
        user,
        action,
        user.email,
        { name: user.advisor.name, programs: program ? [program] : user.advisor.programs, terms: [term.id], workspaceId: term.workspaceId, expiresAt: user.advisor.expiresAt || null },
        { count: 1, runId: saved.runId, versionId: saved.versionId },
      ),
    );
  };
}

const editResult = (saved: Awaited<ReturnType<typeof applyCheckedChange>>["saved"], fallbackCourse: string): EditResult => {
  const c = saved.version.change;
  return {
    runId: saved.run.id,
    versionId: saved.version.id,
    versionNumber: saved.version.number,
    change: { student: c?.student ?? "", course: c?.alsoDrop ?? c?.course ?? fallbackCourse, from: c?.alsoDrop ? (c.alsoFrom ?? null) : (c?.from ?? null), to: c?.to ?? null, toCourse: c?.course ?? fallbackCourse },
    seats: null,
  };
};

/**
 * POST /api/advisor/terms/{t}/changes: a "Can edit" advisor changes one of their students' sections at once, as its
 * own version (revertible in one click from "My changes"; Erin keeps History's Undo/Restore). The same checks as a
 * change request and Erin's approval, on the current head: seats, the section's max, time conflicts, the student's
 * plan and the engine's alternatives. `via: "ask"` marks a change applied from an Ask proposal (audited
 * ask_change_applied instead of advisor_edit). The Andrew ID is in the body, never the URL.
 */
export async function advisorEdit(user: SignedInAdvisor, termId: string, body: Record<string, unknown>): Promise<EditResult> {
  const { term, head } = await editGate(user, termId);
  const reasonErr = reasonError(body.reason);
  if (reasonErr) bad(reasonErr);
  const to = typeof body.to === "string" && body.to.trim() && body.to.length <= 60 ? body.to.trim() : bad("to (a section) is required.");
  const course = typeof body.course === "string" && body.course.trim() && body.course.length <= 40 ? body.course.trim() : bad("course is required.");
  const baseVersionId = checkId(body.baseVersionId, "baseVersionId");
  const student = requireScopedStudent(user, head.dataset, body.student);
  const programs = user.advisor.programs;
  await refuseIfStudentMoved(term, head, baseVersionId, student, programs);
  const viaAsk = body.via === "ask";
  const program = head.dataset.students.find((st) => st.andrewId === student)?.program ?? null;
  const citations = viaAsk ? citationsOf(body) : undefined; // the proposal's cited rows, for the chain (round 6 §3.1)
  const { check, saved } = await withStaleWording(
    term,
    head,
    student,
    (h) =>
      applyCheckedChange(user, term, h, { student, course, to }, `${viaAsk ? "Ask" : "Advisor"} edit (${user.email}): ${String(body.reason).trim()}`, undefined, {
        via: viaAsk ? "ask" : "advisor",
        auditAction: viaAsk ? "ask_change_applied" : "advisor_edit",
        auditMeta: { program, ...(citations ? { citations } : {}) },
        alsoInTx: advisorActivity(user, term, viaAsk ? "advisor_ask_change" : "advisor_edit", program),
      }),
    programs,
  );
  return { ...editResult(saved, course), seats: { before: check.load, after: check.load + 1, capacity: check.capacity } };
}

/** POST /api/advisor/terms/{t}/changes/revert: undo one of the advisor's OWN changes in this term's head run, for a
 *  student still in their programs, re-checked like a new edit (edits.revertOwnVersion). Audited
 *  advisor_edit_reverted, or ask_change_undone for a change applied from Ask. */
export async function advisorRevert(user: SignedInAdvisor, termId: string, body: Record<string, unknown>): Promise<EditResult> {
  const { term, head } = await editGate(user, termId);
  const versionId = checkId(body.versionId, "version id");
  const viaAsk = (await headVersionVia(term, head, versionId)) === "ask";
  const citations = viaAsk ? citationsOf(body) : undefined;
  const { saved } = await revertOwnVersion(
    user,
    term,
    head,
    versionId,
    (student) => void requireScopedStudent(user, head.dataset, student),
    {
      via: viaAsk ? "ask" : "advisor",
      auditAction: viaAsk ? "ask_change_undone" : "advisor_edit_reverted",
      ...(citations ? { auditMeta: { citations } } : {}),
      // round 9 (QA A1): an undo of an Ask change is a revert too
      alsoInTx: advisorActivity(user, term, "advisor_revert", null),
    },
    user.advisor.programs,
  );
  return editResult(saved, "");
}

/** The `via` of a version of the head run (cached read), for the revert's audit wording; null when it isn't there. */
async function headVersionVia(term: Term, head: HeadState, versionId: string): Promise<string | null> {
  return (await getVersion(term.id, head.run.id, versionId).catch(() => null))?.version.via ?? null;
}

/** GET /api/advisor/terms/{t}/changes: "My changes" (or, with ?via=ask, "Ask changes"): the caller's OWN versions of
 *  this term's head run, newest 20, for students still in their programs (a re-added advisor never sees an old change
 *  for another program, as with change requests). Not a log: never anyone else's change, never another term. */
export async function myAdvisorChanges(user: SignedInAdvisor, termId: string, via: "ask" | null) {
  const { term } = await requireAdvisorTerm(user, termId);
  const head = await advisorRun(term); // round 10 (A7): the run on their screen
  const mine = head ? scopedStudentIds(head.dataset, user.advisor.programs) : new Set<string>();
  const shown = { ...term, headRunId: advisorRunId(term) };
  const changes = (await ownChanges(shown, user, via, (student) => mine.has(student))).filter((c) => !!c.change?.student && mine.has(c.change.student));
  return { changes, canEdit: permissionsOfUser(user).canEdit };
}

// ---------- the advisor chatbot ----------
// round 10 (F4): `signal` is the request's (a closed tab or a Stop ends the model call); a model call is charged to the
// term's workspace's daily Ask budget
/** 2026-11-09: an advisor's Ask model call that failed, for the owner's Logs and Settings › System. The advisor's Ask
 *  has no backup on the computer: it carried on with a plain sentence (none for a used-up budget, said as itself). A
 *  Stop or a closed tab (`signal` aborted) is the advisor's own doing and is not logged, as on the staff route (review
 *  of PR 2: the SDK's AbortError read as a timeout, so a Stop was logged as one and Settings › System said so). */
function noteAdvisorFailure(e: unknown, user: SignedInAdvisor, term: Term, signal?: AbortSignal): void {
  if (signal?.aborted) return;
  const reason = askFailureReason(e);
  const status = askFailureStatus(e);
  logAskFailure({ reason, status, recovered: isAskBudgetError(e) ? null : "fallback_message", user, termId: term.id, workspaceId: term.workspaceId });
  // 2026-11-14 (re-review): with whose key the reason came from (the walk can reach the server's Anthropic key)
  noteTakeover("fallback_message", reason, status, askApiErrorOf(e)?.provider ?? null);
}

/** 2026-11-09: Ask's model is off for an advisor's question: why, logged unless it is on purpose (a key the owner
 *  switched off, a budget of 0). True for an outage (every key skipped for now: refused, rate-limited, the API down),
 *  which the advisor is told as such; false for no key or off on purpose. `fits`: the gate's own (assistantAskEnabled). */
async function noteAdvisorModelOff(user: SignedInAdvisor, term: Term, fits: (provider: AskProvider) => boolean): Promise<boolean> {
  const a = await askApiAvailability(fits);
  if (!a.reason || a.reason === "off") return false;
  noteApiFailure(null, { reason: a.reason, status: null, retryAfterMs: null, skipped: true, provider: a.provider });
  logAskFailure({ reason: a.reason, recovered: "fallback_message", user, termId: term.id, workspaceId: term.workspaceId });
  noteTakeover("fallback_message", a.reason, null, a.provider);
  return a.reason !== "no_key";
}

/** Round 8 (review of PR 170): a question with a lone half of a surrogate pair. */
export const QUESTION_HALF = "This question holds half of a character (part of an emoji), so it was not asked. Type it again.";

export async function advisorAsk(user: SignedInAdvisor, termId: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<AdvisorAskResult> {
  // round 8 (review of PR 170): a question with a lone half was answered, and its advisor_asked entry, which Firestore
  // refused, was left out without a word: refused in words before anything is read, the hourly count included
  if (loneHalfIn(body)) bad(QUESTION_HALF);
  const { term } = await requireAdvisorTerm(user, termId);
  const question = typeof body.question === "string" ? body.question.trim() : "";
  // round 9 (QA A6): empty or under 3 characters is refused here, BEFORE the hourly counter below
  const questionErr = askQuestionError(question, ADVISOR_QUESTION_MAX);
  if (questionErr) bad(questionErr);
  const quota = await consumeAskQuota(user.email, Date.now(), ADVISOR_ASK_PER_HOUR);
  // round 9 (QA A12): the wait as a clock time and minutes, here and for the other advisor limits (hourlyLimitText)
  if (!quota.ok) throw new HttpError(429, askLimitText(ADVISOR_ASK_PER_HOUR, quota.retryAfterSec));
  const head = await advisorRun(term); // round 10 (A7): answers come from the run the advisor sees
  const scope: AskScope = { programs: user.advisor.programs, termName: term.name, season: term.season, year: term.year, allPrograms: [...termPrograms(term)] };
  const perms = permissionsOfUser(user);
  const auto = body.auto === true;
  let out: AdvisorAskResult;
  let runId: string | null = null;
  let versionId: string | null = null;
  if (!head) {
    out = { answer: `${term.name} has no schedule yet, so there is nothing to look at. ${NOT_IN_DATA}`, refused: false, citations: [], source: "data" };
  } else {
    runId = head.run.id;
    versionId = head.version.version.id;
    const view = scopedView(head.dataset, head.version.assignments, head.version.unplaced, user.advisor.programs);
    // every code the term knows: its files' programs, its students' programs and the term's own lists
    scope.allPrograms = [...new Set([...(scope.allPrograms ?? []), ...head.dataset.programs.map((p) => p.name), ...head.dataset.students.map((st) => st.program)])];
    const data = answerFromData(question, view, scope);
    // round 8 (the owner's review of 039248a): a question about something the schedule does not record (nationality, a
    // GPA, an age, housing, a waitlist: ask-unrecorded.ts) is said so, in place of the data answer that read only "how
    // many" and a program ("BIDA: 30 students this term.") and wherever no model is asked; a refusal stays, and a
    // question the data answers leave to the model still goes there when one is on (QUESTIONS.md question 10). Round 9
    // (review of round 8): a count or a summary only when every qualifier of the question is recorded; any other data
    // answer stays unless the question names a kind of thing the schedule does not record outside every recorded name
    const more = { rooms: head.dataset.sections.flatMap((x) => (x.room ? [x.room] : [])) };
    const unrecorded = notRecordedAnswer(question, view, scope, more, true); // where no data answer is given: strong words only
    const own = data.handled && !data.refused ? answerOrPlain(question, data, asksForCount(question) || !!data.facts, view, scope, more) : null;
    const metric = !data.refused ? scheduleMetric(question, view, scope, more) : null;
    out = own?.plain
      ? { answer: own.answer, refused: false, citations: [], source: "data" }
      : { answer: data.answer, refused: data.refused, citations: data.citations, source: "data" };
    const refusal = refusalFor(question, scope);
    const no = (answer: string): AdvisorAskResult => ({ answer, refused: true, citations: [], source: "data" });
    if (refusal) {
      out = no(refusal); // another program, term or all of them, or personal details: before anything else (Auto too)
    } else if (!perms.canDownload && EXPORT_RE.test(question)) {
      out = no(DOWNLOAD_REFUSAL); // downloads off: no export of answers either (round 5 §6b)
    } else if (auto && asksForAccess(question)) {
      out = no(NO_ACCESS_CHANGES);
    } else if (asksToContact(question)) {
      out = no(NO_MESSAGES); // Ask never contacts anyone (2026-10-30)
    } else if (!asksForAccess(question) && (asksForChange(question) || parseChangeCommand(question))) {
      // a change (round 5 §6b): a proposal for a Can-edit advisor in Auto, never applied here (Apply is its own call)
      out = await autoAnswer(user, term, head, view, question, { auto, canEdit: perms.canEdit, signal });
    } else if (metric || (!data.handled && !data.refused && asksForCount(question))) {
      out = { answer: metric?.answer ?? unrecorded ?? COUNT_HELP, refused: false, citations: [], source: "data" };
    } else if (!data.handled && !data.refused) {
      // Only the rows the question is about go to the model (a big program's whole view is over the cap). A question it
      // understands with nothing to show ("any conflicts?" when there are none) is answered "none", with or without a
      // model; one that names nothing to pick rows by is told so with the commands that work; with no model set up,
      // open questions are said to be unavailable; rows still over the cap → "too broad". Never a silent fallback.
      const picked = selectRows(question, view);
      const prompt = picked ? advisorModelPrompt(question, picked, scope) : "";
      // 2026-11-14 (re-review 2): the gate reads this question's size as the call does, so a key too small for it never
      // blocks the server's key behind it, and a question no key takes passes the gate to be told it is too broad below
      const fits = askFits(estimateTokens(ADVISOR_ASK_SYSTEM) + estimateTokens(prompt));
      // round 8: where no model is asked (no rows to send, none set up or off, too many rows), a question about
      // something the schedule does not record gets that plain answer, not the help; an outage keeps its words
      if (!picked) {
        out = { answer: unrecorded ?? emptySelectionAnswer(question, scope) ?? withHelp(NO_ROWS_INTRO), refused: false, citations: [], source: "data" };
      } else if (!(await assistantAskEnabled(fits))) {
        // 2026-11-09: an outage (every key skipped for now) is said as one; no key, or Ask's model off on purpose, as off
        out = (await noteAdvisorModelOff(user, term, fits)) ? { answer: MODEL_UNAVAILABLE, refused: false, citations: [], source: "data" } : { answer: unrecorded ?? withHelp(MODEL_OFF_INTRO), refused: false, citations: [], source: "data" };
      } else if (inputTokenError(ADVISOR_ASK_SYSTEM, prompt, (await askInputCaps({})).loosest)) {
        // 2026-11-14: the most any key's provider takes (Groq's window is far under Anthropic's 20K)
        out = { answer: unrecorded ?? TOO_BROAD, refused: false, citations: [], source: "data" };
      } else {
        try {
          // the key stored under Settings › Model key (round 6), else the server's; round 10 (F4): bounded and budgeted
          // 2026-11-20 (ask-privacy.ts, SEC-009): the term's students and the question are tokenised before the call
          const { text } = await callAskModel({ system: ADVISOR_ASK_SYSTEM, prompt, workspaceId: term.workspaceId, signal, people: { students: head.dataset.students, typed: [question], catalog: catalogFromDataset(head.dataset) } });
          // the term's other students by name: the answer may not name any of them
          const mine = new Set(view.students.map((s) => s.andrewId));
          const outsideNames = head.dataset.students.flatMap((s) => (s.name && !mine.has(s.andrewId) ? [s.name] : []));
          const checked = checkModelAnswer(text, picked, scope, outsideNames, question);
          out = { answer: checked.answer, refused: false, citations: checked.citations, source: "model" };
        } catch (e) {
          // the model couldn't be reached or failed: say so, never the help text as if it were an answer; round 10
          // (F4): the workspace's daily Ask budget used up is said as such; 2026-11-14: rows too many for the key's
          // provider in one call (Groq's window) are the question being too broad, as over the cap above
          // 2026-11-20: a reply the privacy layer refused (ask-privacy.ts) is MODEL_UNAVAILABLE, the fallback here
          out = { answer: isAskBudgetError(e) ? e.message : askApiErrorOf(e)?.reason === "request_too_large" ? TOO_BROAD : MODEL_UNAVAILABLE, refused: false, citations: [], source: "data" };
          // 2026-11-09: the owner's Logs and Settings › System (ask-model.ts names the reason); the advisor was told
          noteAdvisorFailure(e, user, term, signal);
        }
      }
    }
  }
  // the audit entry (2026-10-31: Ask no longer remembers questions or habits, so nothing else is written here). Round 8:
  // both cut before a character, never inside an emoji (a cut by UTF-16 unit kept half of one, stored as U+FFFD)
  await adminDb().runTransaction(async (tx) => {
    writeAudit(tx, term.id, user, "advisor_asked", {
      runId,
      versionId,
      meta: {
        question: cutWhole(question, 300),
        answer: cutWhole(out.answer, 500),
        refused: out.refused,
        source: out.source,
        programs: user.advisor.programs,
        ...(auto ? { auto: true, proposals: out.proposals?.length ?? 0 } : {}),
      },
    }, advisorAuditRef(term.id));
  }).catch(() => undefined);
  return out;
}

/**
 * A change asked of the advisor Ask (round 5 §6b). Read only: the read-only answer, no proposal. Can edit without Auto:
 * how to get one. A final or archived term: one sentence. Drops, locks, overrides, mappings: manual. Then the strict
 * parser over the advisor's own students (works with no model; round 8.2: a list of IDs gets one proposal per ID, at
 * most ADVISOR_LIST_MAX, proposalsForList); an open request goes to the model only when it is set
 * up, fed the scoped view, and every action it returns is checked like a typed command; if the model fails, the plain
 * "open requests aren't available" answer, never a silent fallback.
 */
async function autoAnswer(
  user: SignedInAdvisor,
  term: Term,
  head: HeadState,
  view: NonNullable<AdvisorTermView["view"]>,
  question: string,
  opts: { auto: boolean; canEdit: boolean; signal?: AbortSignal },
): Promise<AdvisorAskResult> {
  const no = (answer: string, refused = true): AdvisorAskResult => ({ answer, refused, citations: [], source: "data" });
  if (!opts.canEdit) return no(READ_ONLY_ASK);
  if (!opts.auto) return no(AUTO_OFF);
  // round 10 (A9): on a final term, the way in is a change request (an admin approves it)
  if (term.status === "final") return no(`This term is final, so Ask doesn't propose changes. ${FINAL_TERM_EDIT.replace("This term is final. ", "")}`, false);
  if (term.status === "archived") return no(finalNoProposals(term.status), false);
  if (revising(term)) return no(REVISING_EDIT, false); // round 10 (A7): the FINAL run is on screen, staff revise a draft
  if (asksForManualChange(question)) return no(MANUAL_ONLY);
  const { assignments, unplaced } = head.version;
  // round 8.2: a list of IDs ("move x1, x2 and x3 from 95-703 B to C", or a strict form's student), one proposal per
  // ID on a running count, at most ADVISOR_LIST_MAX; an ID outside the advisor's programs reads like nobody. IDs with
  // no digit read as a list only when one of them is the advisor's own student (round 8.2 fix): no existence oracle
  const list = idListCommandOf(question, view.students);
  if (list) {
    const r = proposalsForList(list.cmd, list.ids, head.dataset, assignments, unplaced, view.students, head.version.version.id);
    return withProposals(r.answer, "data", r.proposals);
  }
  const cmd = parseChangeCommand(question);
  if (cmd) {
    // a student outside the advisor's programs answers like nobody (NOT_IN_DATA): no existence oracle
    const r = proposalsFor(cmd, head.dataset, assignments, unplaced, view.students, head.version.version.id);
    return withProposals(r.answer, "data", r.proposals);
  }
  // 2026-11-14 (re-review 3): the prompt is built later (translateAssistantRequest), so its size isn't known here and
  // only keys known refused hold the gate (askFitsUnbuilt): a limit or an outage is the call's to say (the catch below),
  // after the early check has said "too large" to a change no key takes
  if (!(await assistantAskEnabled(askFitsUnbuilt))) {
    // 2026-11-09: no key at all, or every key refused (not a key the owner switched off, which is on purpose): the
    // owner's Logs hear of it; an outage is said as one
    return no((await noteAdvisorModelOff(user, term, askFitsUnbuilt)) ? advisorChangeDown(CHANGE_EXAMPLES) : OPEN_UNAVAILABLE, false);
  }
  try {
    const { translateAssistantRequest } = await import("./assistant-ask");
    // the model sees the advisor's own students and the sections they can use, nothing else
    const catalog = {
      students: view.students.map((st) => ({ andrewId: st.andrewId, program: st.program })),
      sections: view.sections.map((x) => ({ key: x.key, course: x.course, section: x.section, capacity: x.capacity })),
      programs: user.advisor.programs,
    };
    // 2026-11-20 (ask-privacy.ts, SEC-009): the term's students and the question are tokenised before the call
    const t = await translateAssistantRequest(question, catalog, view.unplaced, view.assignments, { workspaceId: term.workspaceId, signal: opts.signal, people: { students: head.dataset.students, typed: [question], catalog: catalogFromDataset(head.dataset) } });
    // 2026-11-09: a key gone since the check above is answered, not thrown: the owner's Logs hear of it here too
    if (t.error === ASK_NOT_CONFIGURED) noteAdvisorFailure(new Error(ASK_NOT_CONFIGURED), user, term);
    if (t.error || !t.actions.length) return no(t.error && t.error !== ASK_NOT_CONFIGURED ? t.error : OPEN_UNAVAILABLE, false);
    const proposals: AutoProposal[] = [];
    const seen = new Set<string>(); // round 9 review: a repeated move never takes one of the ADVISOR_LIST_MAX places
    for (const a of t.actions) {
      if ((a.kind !== "move" && a.kind !== "place") || proposals.length >= ADVISOR_LIST_MAX) continue;
      const st = view.students.find((x) => x.andrewId === a.andrewId);
      if (!st) continue; // never anyone outside the scope, whatever the model said
      const p = proposeChange(head.dataset, assignments, unplaced, st, { course: a.course, to: a.to }, head.version.version.id);
      if (!p.ok || seen.has(proposalKey(p.proposal))) continue;
      seen.add(proposalKey(p.proposal));
      proposals.push(p.proposal);
    }
    if (!proposals.length) return no(`${NOT_IN_DATA} ${CHANGE_EXAMPLES}`, false);
    return withProposals("Here is what I'd change. Nothing is applied until you press Apply.", "model", proposals);
  } catch (e) {
    // 2026-11-09: the owner's Logs, as for the advisor's question above (the advisor is told in plain words: the
    // model is unavailable, not "I can't turn that into a change", which read as if the words were the trouble).
    // Round 10 (F4): the day's budget, as itself. 2026-11-14 (re-review 2): a change too large for every key that could
    // take it in one call (Groq's window, a real 413, or Groq skipped and the server's key failing too) is the request
    // being too broad, as on the advisor's question: "unavailable" told the advisor to wait, where narrowing it works
    noteAdvisorFailure(e, user, term, opts.signal);
    return no(isAskBudgetError(e) ? e.message : askApiErrorOf(e)?.reason === "request_too_large" ? TOO_BROAD : advisorChangeDown(CHANGE_EXAMPLES), false);
  }
}

/** An answer carrying proposals: each move once (round 9, QA A7: a repeated ID or a model naming the same move twice
 *  drew two Apply buttons for it), with the cited rows of the moves kept. */
function withProposals(answer: string, source: AdvisorAskResult["source"], all: readonly AutoProposal[]): AdvisorAskResult {
  const proposals = dedupeProposals(all);
  return { answer, refused: false, citations: proposals.flatMap((p) => p.citations), source, proposals };
}

export const EXPIRED_LABEL = (expiresAt: string) => `Expired ${longDate(expiresAt)}`;

// ---------- round 10 (A10): the platform operator's read-only preview of one advisor's view ----------
/** The header the operator's tab names the advisor in (api.PREVIEW_ADVISOR_HEADER; a test keeps the two equal). */
export const PREVIEW_HEADER = "x-preview-advisor";
/** One operator.advisor_preview entry per operator, advisor and hour (per server instance), like advisor_view's. */
export const PREVIEW_LOG_EVERY_MS = 60 * 60 * 1000;
export const PREVIEW_OPERATOR_ONLY = "Only the platform operator can preview an advisor's view.";
export const PREVIEW_READ_ONLY = "A preview of an advisor's view only reads; nothing can be changed from it.";
const previewLogged = new Map<string, number>();
/** The advisor-shaped users requireAdvisorView builds for a preview (dropped with the request). */
const previews = new WeakSet<object>();

/**
 * GET /api/advisor and GET /api/advisor/terms/{t} (with its light refetch): the advisor themself (requireAdvisor), or
 * (round 10, A10) the platform operator naming an active advisor in the x-preview-advisor header: the answer is that
 * advisor's own view, read only (no edits, no downloads). The operator only (403 for everyone else, the App owner
 * included), on a GET only (every write, download and Ask route stays requireAdvisor, so 403); no advisor_view row is
 * written for it. One chain entry operator.advisor_preview per advisor per hour is written FIRST: a failed entry means
 * no preview (503). Reads: the operator's own check, the advisor's row.
 */
export async function requireAdvisorView(req: Request): Promise<SignedInAdvisor> {
  const named = req.headers.get(PREVIEW_HEADER);
  if (named === null) return requireAdvisor(req);
  if (req.method !== "GET") throw new HttpError(403, PREVIEW_READ_ONLY);
  const user = await verifyUser(req);
  if (!isOperator(user)) throw new HttpError(403, PREVIEW_OPERATOR_ONLY);
  // round 10 (integration): the operator's own checks, as on the Monitor (requireOperator): an allowed network, a sign-in
  // within the hour (401 reauth_required)
  if (!monitorIpAllowed(currentRequest()?.ip ?? null)) throw new HttpError(403, OPERATOR_NETWORK_REFUSED);
  requireFreshSignIn(user.authTime, OPERATOR_FRESH_S);
  const email = accessEmail(named) ?? bad("Name the advisor to preview by their full email address.");
  const snap = await accessCol().doc(email).get();
  const grant = parseAdvisorDoc(email, snap.data());
  if (!grant) throw new HttpError(404, "That address is not an advisor.");
  if (advisorStatus(grant).status !== "active") throw new HttpError(409, `${email}'s advisor access ended on ${longDate(grant.expiresAt)}, so there is no view to preview.`);
  const key = `${user.email}\u0000${email}`;
  const now = Date.now();
  if (now - (previewLogged.get(key) ?? 0) >= PREVIEW_LOG_EVERY_MS) {
    await appendAuditNow(actorOf(user), {
      type: "operator.advisor_preview",
      target: { email, workspaceId: grant.workspaceId },
      details: { programs: grant.programs, terms: grant.terms, newestTermOnly: grant.newestTermOnly, autoPublished: grant.autoPublished === true, batched: "one entry per advisor and hour" },
    });
    if (previewLogged.size > 10_000) previewLogged.clear();
    previewLogged.set(key, now);
  }
  // the advisor's own view, read only: the operator's uid stays (no session is the advisor's), nothing can be changed
  const viewer: SignedInAdvisor = {
    uid: user.uid,
    email,
    role: "advisor",
    advisor: grant,
    advisorExpiredAt: null,
    emailVerified: true,
    permissions: { ...permissionsOf("advisor", snap.data() ?? null), canEdit: false, canDownload: false },
  };
  previews.add(viewer);
  return viewer;
}
