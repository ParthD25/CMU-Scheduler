// Server only. Every Firestore read and write of the app (docs/API_CONTRACT.md §3–§6); route handlers stay thin.
// Assignment and unplaced lists (and dataset JSON) are stored as gzipped JSON Bytes: Firestore forbids nested arrays.
// Queries: one single-field orderBy per subcollection, never a composite index.
import { randomBytes } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  FieldValue,
  Timestamp,
  type CollectionReference,
  type DocumentData,
  type DocumentReference,
  type DocumentSnapshot,
  type Query,
  type QuerySnapshot,
  type Transaction,
} from "firebase-admin/firestore";
import { parseAdvisorDoc } from "./advisors";
import { expectRunFilings, readRunFilings } from "./archive";
import { expectedRunOutputs } from "./archive-naming";
import { actorOf } from "./audit-actor";
import { appendAudit, type AuditInput, type AuditType } from "./audit-chain";
import { downloadOf, permissionsOf } from "./permissions";
import { adminDb, assertWritable, checkId, fromSnap, HttpError, liveTerm, plain, revokeSessions, termOf, type SignedIn, type User } from "./firebaseAdmin";
import { canonicalJson, datasetIdOf, sha256Hex } from "./hash";
import { accessEmail, accessName, hasRole, isEduEmail, isStaffRole, staffAddError, STAFF_ROLES } from "./roles";
import { isOperator, operatorEmail } from "./operator";
import { pendingRecipientMessage, readOwner, readOwnerIn, rowsLeavingIn, tokenMatchesOwner, type OwnerDoc } from "./owner";
import { RESTORE_PURGE_STARTED } from "./owner-text";
import { applyAssistantActions, assistantBatchReason, assistantReason, catalogFromDataset, parseAssistantActions, type AssistantPreviewRow } from "./assistant-plan";
import { confirmedKeysOf, confirmedRoomsOf, overCapacityMessage } from "./capacity";
import { clashTriples, masterLockMessage, OVER_MAX, OVER_ROOM, overRoomMessage, overRoomQuestion, pairKey, roomPushes, roomPushKey, saveClashes, saveExempt, saveMasterLocks, saveSecondAlternative, saveSeats, secondAlternativeFinalQuestion, secondAlternativePairs, type Reason, type RoomPush } from "./validator";
import { runRoomsProblem, type RunRoomsAllowed } from "./run-rooms";
import { type HeldLockOrigin, masterLockedRows, masterLocksOf, nextLockOrigins } from "./lock-origin";
import { nextRoomConfirmed, protectedRowIds } from "./room-keep";
import { ASK_PLAN_MISMATCH, expandAskIntents, parseAskIntents, selectedActionRows } from "./ask-plan";
import { movedBackNote, restoreBaselineLocks } from "./baseline-locks";
import { type OverMaxSection, overMaxCount, overMaxCountOf, overMaxEvents, overRoomFinalQuestion, roomAcceptKey, sectionGroupLoads, type RoomOverEvent } from "./over-max";
import { roomSheetOf, roomSheetRooms, seatsNowRooms, termSeatsSheet, withLegacyMeetingRooms, withSavedSeatsLowered } from "./rooms";
import { alternatesFor, alternatesLine, courseOfKey } from "./alternates";
import { confirmedRequirementKeys, keepRequirementDrops, reconcileBatch, reconcileRequirements, reconcileTakesOut, withoutDroppedRequirementRows } from "./advisor-scope";
import { rowsBuildMayNotAdd, unfillableMessage } from "./section-kind";
import { tbaAnswerOf, withoutTbaAnswer } from "./tba-question";
import { cleanPreferences, PREFERENCES_CHANGED, preferencesSettingOf } from "./preferences";
import { approvedExemptionRulesOf, cellsNeedingExemptRule, EXEMPT_RULE_CONFLICT, EXEMPT_RULES_CHANGED, exemptionIdentity, exemptionRulesForDataset, replaceExemptionAliases, sameExemptRules } from "./exempt-rule";
import { personalApprovedExemptionsRef, personalExemptionAnswersRef } from "./personal-exemptions";
import { requireClarificationEditor } from "./scheduling-review";
import { readEngine } from "./server-engine";
import { uploadRecordId } from "./dataset-source";
import { clashSentence, EXEMPT_FIRST_ONLY, EXEMPT_WHOLE, finalCheck, finalRefusal, hardConflicts, NEVER_SAVED, pairOf, parseExemptRuleKey, sectionMap } from "./final-check";
import { fireProblemId, isProblemId, unplacedProblemId } from "./problem-id";
import { WARNING_MAX_CHARS } from "./warning-collapse";
import { parseAbout } from "./warning-fold";
import { sideToMove } from "./problems";
import {
  availableOptions,
  cleanItems,
  cleanOrigin,
  cutWhole,
  decisionApplies,
  isOverride,
  isSpecialPick,
  MAX_CHOICE_ITEMS,
  NEITHER,
  splitDecisions,
  type ChoiceDecision,
  type ChoiceItem,
  type ChoiceState,
} from "./choices";
import {
  answerApplies,
  cleanSheetQuestions,
  EMPTY_SHEET,
  hasLoneHalf,
  MAX_SHEET_QUESTIONS,
  pendingSheet,
  sheetTooLarge,
  TOO_MANY_SHEET_QUESTIONS,
  type SheetAnswer,
  type SheetQuestion,
  type SheetState,
} from "./sheet-questions";
import { DATASET_PROGRAMS_MAX, ISSUES_MAX, parseBoundedArray, REQUEST_ARRAY_MAX, SECTION_MEETINGS_MAX } from "./request-schemas";
import { allowedWorkspaceIds, homeWorkspace, listWorkspaces, memberRef, stageAllMembershipRemovals, stageMembership, userDocRef, workspaceIdsOf, forgetWorkspaces } from "./workspaces";
import { parseRecipients, PROGRAM_RECIPIENTS_MAX, type ProgramRecipients } from "./program-message";
import { UNIT_TARGET_MAX } from "./term-autosave";
import { dayEt, isAdvisorChange } from "./advisor-activity";
import { serverNow } from "./clock";
import type { CopiedTermField, FireOut, RoomFlag } from "./types"; // round 10 (stream K); 2026-11-09 the run's room flags
import { ROOM_DECISIONS_MAX, roomDecisionsOf } from "./room-decisions";
import {
  DATA_MODES,
  SETTINGS_BOUNDS,
  SETTINGS_DEFAULTS,
  SYNTH_ID_RE,
  type AccessList,
  type AccessLogEntry,
  type AccessPerson,
  type Role,
  type StaffPerson,
  type AskPlanRecord,
  type Assignment,
  type AuditAction,
  type AuditEvent,
  type Change,
  type CompareResult,
  type CompareSide,
  type Dataset,
  type DatasetFull,
  type DatasetMeta,
  type DiffCounts,
  type FileKind,
  type InputMeta,
  type Issue,
  type RoomSheet,
  type Run,
  type ScheduleRow,
  type SavedMapping,
  type Settings,
  type Summary,
  type Term,
  type TermRef,
  type TermStatus,
  type TermWithHead,
  type Unplaced,
  type Version,
  type VersionChange,
  type VersionData,
  type VersionKind,
  type VersionRef,
  type Workspace,
  type WithdrawalPreview,
} from "./types";

// ---------- small helpers ----------
const bad = (msg: string): never => {
  throw new HttpError(400, msg);
};
const notFound = (what: string): never => {
  throw new HttpError(404, `${what} not found.`);
};
const conflict = (msg: string): never => {
  throw new HttpError(409, msg);
};
export const STALE = "Someone changed this run; reload.";
/** Round 8 (G01): a build on an upload the term has since replaced. */
export const STALE_DATASET = "A newer dataset was saved for this term since this page loaded. Reload, then build again.";
/** 2026-11-20 (review): a build sent with a TBA answer that is not the one the term has saved (a page opened before the
 *  answer changed, or an older page that sends none). */
export const TBA_ANSWER_CHANGED = "The answer about classes with no set time changed. Build again.";
/** 2026-11-20 (review): a build whose dataset carries other exempt answers per (program, either-or cell) than the term
 *  has saved at the commit (an answer changed under 2. Policies while it was building). */
export { EXEMPT_RULES_CHANGED } from "./exempt-rule";

/** The rule and its one exception, as the edit and run refusals (newConflictMessage, runConflictMessage) state it. */
const FRIDAY_RULE = `${NEVER_SAVED}; a Friday overlap is allowed and needs nothing.`;

/** 2026-11-05 (the owner's rule: a Monday-to-Thursday overlap is a hard conflict, never saved): the 400 a save gets
 *  when it would put a student into a NEW time conflict. It names the clash and, with `alternates` (alternatesLine:
 *  the course's other sections that fit the student's week and how each differs), the real choices instead; there is
 *  no "Save anyway" (the owner's direction: refuse, suggest real alternate sections). A batch (Review's swap with
 *  another student, an Ask plan, a hand-posted list) is refused the same way. Conflicts the base version already had
 *  (a stored past year's schedule, a version saved before this rule) are not new and never block a
 *  save. `change.conflictOverride` is still accepted in the body (an old client may send it) but it lets nothing
 *  through (PR #131 review: the owner's rule has no exception) and, since 2026-11-10, is no longer recorded: a save that
 *  passes has no clash to record. Older versions and audit rows may still carry it (audit-text reads those). */
export function newConflictMessage(found: readonly [string, string, string][], override: "edit" | "batch", alternates = ""): string {
  const tail = alternates ? ` ${alternates}` : "";
  return override === "edit"
    ? `This change would put ${clashSentence(found)}. ${FRIDAY_RULE}${tail}`
    : `This change would create ${found.length} time conflict${found.length === 1 ? "" : "s"}: ${clashSentence(found)}. A swap or an Ask change never keeps a time conflict.${tail}`;
}

/** The 400 a run body with a Monday-to-Thursday clash gets (createRun, an engine or reimport run; a baseline run keeps
 *  its clashes as the record of a past year): the count, the first pair, the rule and the real alternates for the
 *  side that is easier to move (sideToMove, the rule the Build pages release by). The Build pages never send one:
 *  they release clashing locked rows before the engine runs and refuse a result that still clashes (the Builder's
 *  decision 1, 2026-11-05: no "Save anyway" anywhere). */
export function runConflictMessage(found: readonly [string, string, string][], ds: Pick<Dataset, "sections">, rows: readonly Assignment[]): string {
  const [aid, a, b] = found[0];
  const course = courseOfKey(sideToMove(ds.sections, a, b));
  const alts = alternatesLine(course, alternatesFor(ds, rows, aid, course));
  return `The schedule has ${found.length} time conflict${found.length === 1 ? "" : "s"}: ${clashSentence(found)}. ${FRIDAY_RULE} ${alts}`;
}

/** The course whose section a refused save moved, for the alternates in its message: of the clashing pair, the key
 *  the student did not hold in the base (both held: the first). */
function movedCourseOf(ds: Pick<Dataset, "sections">, base: readonly Assignment[], aid: string, a: string, b: string): string | null {
  const held = new Set(base.filter((r) => r[0] === aid).map((r) => r[2]));
  const key = !held.has(a) ? a : !held.has(b) ? b : a;
  return sectionMap(ds).get(key)?.course ?? null;
}

const gz = (v: unknown) => gzipSync(Buffer.from(JSON.stringify(v)));
const ungz = <T>(b: Uint8Array): T => JSON.parse(gunzipSync(b).toString("utf8")) as T;

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const obj = (v: unknown, name: string) => (isObj(v) ? v : bad(`${name} must be an object.`));
const list = (v: unknown, name: string, max = REQUEST_ARRAY_MAX) =>
  parseBoundedArray(v, max) ?? bad(`${name} must be a list of at most ${max} items.`);
const str = (v: unknown, name: string, max: number, min = 1): string =>
  typeof v === "string" && v.trim().length >= min && v.length <= max ? v : bad(`${name} must be text of ${min}–${max} characters.`);
const optStr = (v: unknown, name: string, max: number) => (v === undefined || v === null ? null : str(v, name, max, 0));
const num = (v: unknown, name: string): number =>
  typeof v === "number" && Number.isFinite(v) ? v : bad(`${name} must be a number.`);
const strList = (v: unknown, name: string, maxItems: number, maxLen: number): string[] =>
  list(v, name, maxItems).map((s) => str(s, `Each item of ${name}`, maxLen, 0));
const oneOf = <T extends string>(v: unknown, name: string, options: readonly T[]): T =>
  options.includes(v as T) ? (v as T) : bad(`${name} must be one of: ${options.join(", ")}.`);

const SEASONS = ["Fall", "Spring", "Summer"] as const;
const FILE_KINDS = ["sections", "students", "programs", "program_settings", "exemptions"] as const;
const MINIS = ["1", "2", "F"] as const;
const EDIT_KINDS = ["move", "drop", "add", "swap", "override", "lock", "unlock"] as const;
const VERSION_WRITE_KINDS = [...EDIT_KINDS, "restore", "undo", "batch"] as const;
const PREFLIGHT_IDS = ["conflicts", "integrity", "unit_target", "unplaced", "over_capacity", "over_room", "practice", "data_mode"] as const;
const AUDIT_FILES = [
  "school_master.xlsx",
  "s3_rosters.xlsx",
  "schedule.xlsx",
  "assignments.xlsx",
  "cheat_sheet.xlsx",
  "conflict_sheets.xlsx",
  "section_capacity.xlsx",
  "rejected.xlsx",
  "diff.xlsx",
  "audit.xlsx",
  "advisors.zip",
  // round 9: one section's roster, and every section's roster in one zip
  "section_roster.xlsx",
  "section_rosters.zip",
  // round 10 stream V: the term's version log (History's Log tab, V4) and the change-log workbook (V5)
  "term_log.csv",
  "change_log.xlsx",
] as const;

// ---------- refs ----------
const terms = () => adminDb().collection("terms");
const termRef = (t: string) => terms().doc(t);
const runRef = (t: string, r: string) => termRef(t).collection("runs").doc(r);
const versionRef = (t: string, r: string, v: string) => runRef(t, r).collection("versions").doc(v);
const datasetRef = (t: string, id: string) => termRef(t).collection("datasets").doc(id);
/** Server-recorded events. Client-asserted ones (export, copy_ids, acknowledge, mark_sent) live in `audit_client`,
 *  so however many of those a browser posts, they can never push a server event out of the audit log. */
const auditCol = (t: string) => termRef(t).collection("audit");
const clientAuditCol = (t: string) => termRef(t).collection("audit_client");
/** Events an advisor's own actions cause (views, questions, requests, withdrawals; brief 4): their own collection,
 *  merged into the log like audit_client, so advisor activity can never push a staff event out of the 10,000. */
const advisorAuditCol = (t: string) => termRef(t).collection("audit_advisor");
export const advisorAuditRef = (t: string) => advisorAuditCol(t).doc();
/** PR Q (review of eb7414b): terms/{t}/advisor_days/{YYYY-MM-DD, New York}, `{count}`: the advisors' schedule changes
 *  of that day, counted in the same transaction as each one's audit event (countAdvisorChange), so the Dashboard's
 *  "Advisor edits today" is one document read however long the term has run. Server only (firestore.rules deny it). */
const advisorDayRef = (t: string, day: string) => termRef(t).collection("advisor_days").doc(day);

const BLOBS = ["assignments", "unplaced"];
/** The run document's field for its Master-locked rows (lock-origin.ts; gzipped [andrewId, course, sectionKey] rows,
 *  2026-11-09). Server only: left out of the run a page reads. */
const MASTER_LOCKS_FIELD = "masterLocks";
// `masterLocked` (review finding, 2026-11-09): whether the run records Master-sheet locks at all, so the Dashboard's
// "from Master-sheet placements" clause is left out for a run that has none (a reimport, a baseline); the rows stay here
/** PR 4b-1 (Codex review, #144): the run document's field for the fire limit's records (Run.fireLimit), gzipped like
 *  its Master locks, so a build that takes thousands of students out of full rooms keeps every record well inside
 *  Firestore's 1 MiB document limit. A page reads them as Run.fireLimit (toRun); a run saved before this kept them as
 *  a plain `fireLimit` list, read the same. */
const FIRE_LIMIT_FIELD = "fireLimitGz";
const fireLimitOfRun = (s: DocumentSnapshot): FireOut[] => {
  const raw: Uint8Array | undefined = s.get(FIRE_LIMIT_FIELD);
  if (raw) return ungz<FireOut[]>(raw);
  const listed: unknown = s.get("fireLimit");
  return Array.isArray(listed) ? (listed as FireOut[]) : [];
};
const toRun = (s: DocumentSnapshot, opts: { fireLimit?: boolean } = {}) => {
  // a run listing leaves the fire limit's records out (thousands per run would make History's list heavy: review of
  // #144); the Dashboard and Results read them from the head run or the run itself
  const fireLimit = opts.fireLimit === false ? [] : fireLimitOfRun(s);
  return {
    ...fromSnap<Run>(s, [MASTER_LOCKS_FIELD, FIRE_LIMIT_FIELD, "fireLimit"]),
    ...(s.get(MASTER_LOCKS_FIELD) ? { masterLocked: true } : {}),
    ...(fireLimit.length ? { fireLimit } : {}),
  } as Run;
};
/** The run's Master-locked rows as pairKey → section (empty for a run created before they were recorded). */
const masterLocksOfRun = (s: DocumentSnapshot): Map<string, string> => {
  const raw: Uint8Array | undefined = s.get(MASTER_LOCKS_FIELD);
  return masterLocksOf(raw ? ungz<[string, string, string][]>(raw) : []);
};
const toVersion = (s: DocumentSnapshot) => fromSnap<Version>(s, BLOBS);
const versionData = (s: DocumentSnapshot): VersionData => ({
  version: toVersion(s),
  assignments: ungz<Assignment[]>(s.get("assignments")),
  unplaced: ungz<Unplaced[]>(s.get("unplaced")),
});
const must = (s: DocumentSnapshot, what: string) => (s.exists ? s : notFound(what));

// ---------- audit (append-only, server-stamped) ----------
type AuditFields = Partial<Pick<AuditEvent, "runId" | "versionId" | "student" | "course" | "from" | "to" | "reason" | "meta">>;
interface Creator {
  create(ref: DocumentReference, data: DocumentData): unknown;
}
function audit(
  w: Creator,
  termId: string,
  user: User,
  action: AuditAction,
  fields: AuditFields = {},
  ref: DocumentReference = auditCol(termId).doc(),
): DocumentReference {
  w.create(ref, {
    ts: FieldValue.serverTimestamp(),
    actor: user.email,
    action,
    runId: null,
    versionId: null,
    student: null,
    course: null,
    from: null,
    to: null,
    reason: null,
    meta: {},
    ...fields,
  });
  return ref;
}

/** PR Q: the event `audit` just wrote was an advisor's schedule change (isAdvisorChange): the day's counter moves with
 *  it. The day is the server clock's New York day; the event's ts is the commit time a moment later, so a change in the
 *  last instant before midnight can count for the day before (the line resets at midnight either way). */
function countAdvisorChange(tx: Transaction, termId: string, user: User, action: AuditAction, meta: Record<string, unknown> | undefined): void {
  if (!isAdvisorChange(action, user.role, meta)) return;
  tx.set(advisorDayRef(termId, dayEt(serverNow())), { count: FieldValue.increment(1) }, { merge: true });
}

/** The same append-only writer for the advisor routes (advisor-store.ts): one shape for every server event. */
export const writeAudit = audit;

// ---------- ids ----------
/** An id that sorts newest first (a reversed millisecond clock, fixed width, then random characters), so an
 *  equality-only query (no composite index) returns the newest docs first: change requests (round 4b) and versions
 *  (round 5, "My changes"). Docs written before keep their random ids and sort among them. */
export function newestFirstId(now = Date.now()): string {
  const clock = (8e15 - now).toString(36).padStart(11, "0");
  return `${clock}${randomBytes(9).toString("hex")}`;
}

// ---------- live updates (round 5 §4) ----------
interface Setter {
  set(ref: DocumentReference, data: DocumentData, opts: { merge: true }): unknown;
}
export const termLiveRef = (t: string) => adminDb().collection("term_live").doc(t);
/** A key Firestore would refuse or treat specially stays out of the counters. */
const programKey = (p: string) => !!p && p.length <= 40 && !/^__.*__$/.test(p);

/**
 * term_live/{termId}: the change counter open tabs listen to (the only doc besides a person's own access row that
 * firestore.rules lets a browser get), written in the SAME transaction or batch as each event, so a counter never
 * moves without its change or the other way round. Non-sensitive by construction: counters, a time, the head run and
 * version ids (random) and program codes; never an email, Andrew ID, name, section or reason. `programs[P]` moves when
 * the event touches a student of P (an advisor's tab refetches for its own programs only); `requests` moves when a
 * change request is filed, withdrawn or decided (Erin's Advisor changes card refetches only then). PR 4a.1: `seats`
 * moves when the workspace's room capacities change (rooms-store.ts: setRoomCap, setRoomCaps, removeRoom) or a Room
 * capacity workbook is saved as the rooms on file (createDataset), so an open tab reads the seats again (AppProvider)
 * without a reload. Those writers bump it on every live term of the workspace.
 */
export function liveBump(
  w: Setter,
  termId: string,
  e: { headRunId?: string | null; headVersionId?: string | null; programs?: Iterable<string>; requests?: boolean; seats?: boolean; decisions?: boolean },
): void {
  const programs = Object.fromEntries([...new Set(e.programs ?? [])].filter(programKey).map((p) => [p, FieldValue.increment(1)]));
  w.set(
    termLiveRef(termId),
    {
      seq: FieldValue.increment(1),
      at: FieldValue.serverTimestamp(),
      ...(e.headRunId !== undefined ? { headRunId: e.headRunId } : {}),
      ...(e.headVersionId !== undefined ? { headVersionId: e.headVersionId } : {}),
      ...(Object.keys(programs).length ? { programs } : {}),
      ...(e.requests ? { requests: FieldValue.increment(1) } : {}),
      ...(e.seats ? { seats: FieldValue.increment(1) } : {}),
      // PR 4b-1: the term's room decisions changed (room-decisions-store.ts): an open Build page checks its rooms again
      ...(e.decisions ? { decisions: FieldValue.increment(1) } : {}),
    },
    { merge: true },
  );
}

/** Every program code a term knows (its files' programs and its own list): an event that touches everyone. */
export const termProgramCodes = (t: Pick<Term, "programs" | "programsInScope">): string[] => [
  ...new Set([...(t.programs ?? []).map((p) => p.name), ...(t.programsInScope ?? [])]),
];

/** The programs of the students whose rows differ between two states (a version's change, an undo, a restore). */
export function programsTouched(ds: Dataset, a: EditState, b: EditState): string[] {
  const row = (s: EditState) => {
    const m = new Map<string, string>();
    for (const r of s.assignments) m.set(pairOf(r[0], r[1]), `${r[2]}|${r[3]}`);
    for (const u of s.unplaced) m.set(pairOf(u[0], u[1]), m.get(pairOf(u[0], u[1])) ?? "unplaced");
    return m;
  };
  const A = row(a);
  const B = row(b);
  const students = new Set<string>();
  for (const k of new Set([...A.keys(), ...B.keys()])) if (A.get(k) !== B.get(k)) students.add(k.split("\u0000")[0]);
  const programOf = new Map(ds.students.map((s) => [s.andrewId, s.program]));
  return [...new Set([...students].map((id) => programOf.get(id)).filter((p): p is string => !!p))];
}

// ---------- immutable docs, cached per server instance (round 5 §4) ----------
/** A small least-recently-used map. */
class Lru<V> {
  private readonly m = new Map<string, V>();
  private readonly max: number;
  constructor(max: number) {
    this.max = max;
  }
  get(k: string): V | undefined {
    const v = this.m.get(k);
    if (v !== undefined) {
      this.m.delete(k);
      this.m.set(k, v);
    }
    return v;
  }
  set(k: string, v: V): void {
    this.m.delete(k);
    this.m.set(k, v);
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
  }
}
/** Datasets are content-addressed and version docs never change once written, so after a live update a refetch
 *  re-reads only what moved (the access row, the term, the run) and the new version once per server instance, not
 *  once per viewer. Keyed by the Firestore instance (one in production; each test store gets its own). */
const immutableDocs = new WeakMap<
  object,
  { datasets: Lru<DatasetFull>; versions: Lru<VersionData>; runFacts: Lru<RunFacts> }
>();
/** What never changes on a run: its dataset, its number, and whether it is a test run (only createRun sets "test"; a
 *  test run can't be finalized, and a restore makes a new draft run). "final" comes from term.finalRunId. */
export interface RunFacts {
  datasetId: string;
  number: number;
  test: boolean;
}
function cache() {
  const db = adminDb();
  let c = immutableDocs.get(db);
  if (!c) immutableDocs.set(db, (c = { datasets: new Lru(8), versions: new Lru(256), runFacts: new Lru(512) }));
  return c;
}
/** A run's unchanging facts, once any request read the run: a refetch needs no run read for them. */
export const knownRun = (termId: string, runId: string): RunFacts | undefined => cache().runFacts.get(`${termId}/${runId}`);
/** A copy of the cached lists, so a caller that changes them never changes the cache. */
const copyVersion = (v: VersionData): VersionData => ({ version: v.version, assignments: [...v.assignments], unplaced: [...v.unplaced] });

// ---------- data-mode gate (contract §6) ----------
function gateReal(term: Term): void {
  void term;
}
function gateIds(term: Term, ids: Iterable<string>): void {
  // Staff store Andrew IDs as uploaded. Synthetic terms still use the demo-shape check in createDataset.
  void term;
  void ids;
}

// ---------- body validation ----------
/** Round 9: a section's typed Maximum Enrollment. Missing, null or 0 = none (no field); a whole number 1–100,000 is
 *  kept; a whole number above that is none too (a sentinel such as 999999 for "unlimited": the engine warns on its row
 *  and sends none, scheduler/rooms.py MAX_ENROLLMENT_MAX, so an older page's upload is not refused whole either; round 9
 *  review); anything else is refused, so a bad value never reaches a build. */
export const MAX_ENROLLMENT_MAX = 100_000;
/** Round 11: room sheet rows one dataset keeps (a school has far fewer rooms). */
export const DATASET_ROOMS_MAX = 2000;
// Both bounds are copied by value in convert-snapshot.ts (SNAPSHOT_ROOMS_MAX, ROOM_SEATS_MAX): this file is server-only
// (firebase-admin), so the browser cannot import them. Change one, change the other.
function maxEnrollmentOf(v: unknown): { maxEnrollment?: number } {
  if (v === undefined || v === null || v === 0) return {};
  if (typeof v === "number" && Number.isInteger(v) && v > MAX_ENROLLMENT_MAX) return {};
  if (typeof v === "number" && Number.isInteger(v) && v > 0) return { maxEnrollment: v };
  return bad(`Section maxEnrollment must be a whole number of seats from 1 to ${MAX_ENROLLMENT_MAX.toLocaleString("en-US")}, or 0 for none.`);
}
function checkDataset(v: unknown): Dataset {
  const d = obj(v, "dataset");
  if (d.v !== 1) bad("dataset must be dataset JSON v1.");
  const sections = list(d.sections, "dataset.sections").map((x, i) => {
    const s = obj(x, `dataset.sections[${i}]`);
    return {
      course: str(s.course, "Section course", 40),
      section: str(s.section, "Section", 20),
      title: str(s.title, "Section title", 300, 0),
      units: num(s.units, "Section units"),
      mini: oneOf(s.mini, "Section mini", MINIS),
      meetings: list(s.meetings, "Section meetings", SECTION_MEETINGS_MAX).map((y) => {
        const m = obj(y, "Meeting");
        const days = str(m.days, "Meeting days", 5);
        const start = num(m.start, "Meeting start");
        const end = num(m.end, "Meeting end");
        if (!/^[MTWRFSU]+$/.test(days) || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > 1440) {
          bad("Meeting times must be whole minutes within one day (0 ≤ start < end ≤ 1440), on MTWRFSU days.");
        }
        // optional (round 2 review, 2026-10-31, #114): a meeting's own room and its seats, left out when unset so a
        // dataset without them keeps its id
        const room = typeof m.room === "string" && m.room.trim() ? Array.from(m.room.trim()).slice(0, 80).join("") : "";
        const seats = room && typeof m.roomCapacity === "number" && Number.isInteger(m.roomCapacity) && m.roomCapacity > 0 ? m.roomCapacity : 0;
        return { days, start, end, ...(room ? { room } : {}), ...(seats ? { roomCapacity: seats } : {}) };
      }),
      capacity: num(s.capacity, "Section capacity") >= 0 ? (s.capacity as number) : bad("Section capacity must not be negative."),
      enrolled: num(s.enrolled, "Section enrolled") >= 0 ? (s.enrolled as number) : bad("Section enrolled must not be negative."),
      // optional: sections sharing a room at the same time count once toward its max (old datasets have none)
      ...(typeof s.room === "string" && s.room.trim() ? { room: Array.from(s.room.trim()).slice(0, 80).join("") } : {}),
      // optional (round 8): the room's seats; `capacity` stays the section's own limit, and (round 2, #114) these seats are
      // the ceiling of the sections sharing the room at a moment (over-max.ts roomPools)
      ...(typeof s.roomCapacity === "number" && Number.isInteger(s.roomCapacity) && s.roomCapacity > 0 ? { roomCapacity: s.roomCapacity } : {}),
      // optional (round 9): the Maximum Enrollment as typed, a whole number of seats; 0 or missing = none typed and
      // is left out, so a dataset without one keeps its id
      ...maxEnrollmentOf(s.maxEnrollment),
      // optional (2026-10-30): the office's short name for the course, one line, at most 40 characters
      ...(typeof s.shortName === "string" && s.shortName.trim() ? { shortName: Array.from(s.shortName.replace(/\s+/g, " ").trim()).slice(0, 40).join("").trim() } : {}),
    };
  });
  const students = list(d.students, "dataset.students").map((x, i) => {
    const s = obj(x, `dataset.students[${i}]`);
    if (Object.keys(s).some(k => !["andrewId", "program", "name", "track"].includes(k))) {
      bad("Students may contain only andrewId, program, name and track.");
    }
    const name = s.name === undefined || s.name === "" ? "" : str(s.name, "Student name", 120, 0);
    const program = str(s.program, "Student program", 40);
    // optional (round 8): the program code as uploaded, kept only when the mapping changed it
    const track = s.track === undefined || s.track === "" ? "" : str(s.track, "Student track", 40, 0);
    return {
      andrewId: str(s.andrewId, "andrewId", 64),
      program,
      ...(name ? { name } : {}),
      ...(track && track !== program ? { track } : {}),
    };
  });
  const programs = list(d.programs, "dataset.programs", DATASET_PROGRAMS_MAX).map((x, i) => {
    const p = obj(x, `dataset.programs[${i}]`);
    // optional (#111): the office's Conflict Sheets tab; left off when empty so an older dataset keeps its id
    const sheet = p.sheet === undefined || p.sheet === "" ? "" : str(p.sheet, "Program sheet", 40, 0);
    return {
      name: str(p.name, "Program name", 40),
      coreCourses: strList(p.coreCourses, "coreCourses", 100, 40),
      coreUnitTarget: num(p.coreUnitTarget, "coreUnitTarget"),
      electiveUnits: num(p.electiveUnits, "electiveUnits"),
      advisorEmails: str(p.advisorEmails, "advisorEmails", 2000, 0),
      directorEmails: str(p.directorEmails, "directorEmails", 2000, 0),
      ...(sheet ? { sheet } : {}),
    };
  });
  const exemptions = Object.fromEntries(
    Object.entries(obj(d.exemptions, "dataset.exemptions")).map(([id, courses]) => [id, strList(courses, "exemptions", 100, 40)]),
  );
  const rawPl = d.placements === undefined ? {} : obj(d.placements, "dataset.placements");
  const placements: Record<string, Record<string, string>> = {};
  for (const [id, groups] of Object.entries(rawPl)) {
    placements[id] = Object.fromEntries(
      Object.entries(obj(groups, "placement")).map(([g, c]) => [str(g, "placement group", 40), str(c, "placement", 40)]),
    );
  }
  const placementGroups = (d.placementGroups === undefined ? [] : list(d.placementGroups, "dataset.placementGroups", 40)).map((x, i) => {
    const g = obj(x, `placementGroups[${i}]`);
    return {
      id: str(g.id, "placement group id", 40),
      courses: strList(g.courses, "placement courses", 12, 40),
      programs: g.programs === undefined ? [] : strList(g.programs, "placement programs", 20, 40),
    };
  });
  const softConstraints = (d.softConstraints === undefined ? [] : list(d.softConstraints, "dataset.softConstraints", 80)).map((x, i) => {
    const c = obj(x, `softConstraints[${i}]`);
    return {
      kind: oneOf(c.kind, "soft constraint kind", ["avoid_if"] as const),
      avoidSections: strList(c.avoidSections, "avoidSections", 20, 40),
      ifCourses: strList(c.ifCourses, "ifCourses", 20, 40),
      text: str(c.text ?? "", "soft constraint text", 400, 0),
      programs: c.programs === undefined ? [] : strList(c.programs, "soft constraint programs", 20, 40),
    };
  });
  // optional (round 9): the engine's validate read the sections (rooms.ts withRoomCaps); missing = an older upload
  const recordsMax = d.recordsMax === true ? { recordsMax: true as const } : {};
  // optional (round 2 re-review, 2026-10-31): later meetings with no room are in the section's room; without it they
  // are TBA (withLegacyMeetingRooms, the room count's reader)
  const meetingRooms = d.meetingRooms === true ? { meetingRooms: true as const } : {};
  // optional (round 11): the Room capacity sheet's rows, so the Rooms page lists rooms no section uses; left out when
  // missing or empty, so an upload without a sheet keeps its id. Seats are bounded as a typed max is.
  const roomRows = d.rooms === undefined ? [] : list(d.rooms, "dataset.rooms", DATASET_ROOMS_MAX).map((x, i) => {
    const r = obj(x, `dataset.rooms[${i}]`);
    const seats = num(r.seats, "Room seats");
    if (!Number.isInteger(seats) || seats < 1 || seats > MAX_ENROLLMENT_MAX) bad(`Room seats must be a whole number from 1 to ${MAX_ENROLLMENT_MAX.toLocaleString("en-US")}.`);
    return { room: str(r.room, "Room", 80).trim(), seats };
  });
  const rooms = roomRows.length ? { rooms: roomRows } : {};
  // optional (2026-11-20, the build plan 4): the students' preferences the convert read; left out when missing or
  // empty, so every other dataset keeps its id
  let prefs: Record<string, string[]> = {};
  try {
    prefs = d.preferences === undefined ? {} : cleanPreferences(d.preferences);
  } catch (e) {
    bad(e instanceof Error ? e.message : "dataset.preferences is not valid.");
  }
  const preferences = Object.keys(prefs).length ? { preferences: prefs } : {};
  // optional (2026-11-20, either-or exemptions): the saved answer per program and either-or cell, keyed
  // "program|course;course..." (final-check.ts exemptRuleKey). Twin of webapi.exempt_rules_from_json: a key that is not
  // that, or a value that is not text, refuses the dataset; a value that is neither word is dropped (it falls back to
  // "whole"); the field is left off when empty so every other dataset keeps its id
  const exemptRulesRaw = d.exemptRules === undefined ? {} : obj(d.exemptRules, "dataset.exemptRules");
  const exemptRulesClean: Record<string, string> = {};
  for (const [key, value] of Object.entries(exemptRulesRaw)) {
    if (!parseExemptRuleKey(key)) bad("dataset.exemptRules: each key is a program and its either-or cell's courses (program|course;course).");
    if (typeof value !== "string") bad("dataset.exemptRules: each answer is text.");
    if (value === EXEMPT_WHOLE || value === EXEMPT_FIRST_ONLY) exemptRulesClean[key] = value;
  }
  const exemptRules = Object.keys(exemptRulesClean).length ? { exemptRules: exemptRulesClean } : {};
  const approvalIds: Record<string, string> = {};
  const rawIds = d.exemptionApprovalIds === undefined ? {} : obj(d.exemptionApprovalIds, "dataset.exemptionApprovalIds");
  if (Object.keys(rawIds).length > 100) bad("Too many exemption approvals.");
  for (const [key, id] of Object.entries(rawIds)) {
    if (!exemptRulesClean[key] || typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) bad("Invalid exemption approval revision.");
    approvalIds[key] = id as string;
  }
  const pins = Object.keys(approvalIds).length ? { exemptionApprovalIds: approvalIds } : {};
  return withLegacyMeetingRooms({ v: 1, ...recordsMax, ...meetingRooms, ...rooms, sections, students, programs, exemptions, placements, placementGroups, softConstraints, ...preferences, ...exemptRules, ...pins });
}

const issues = (v: unknown, name: string): Issue[] =>
  list(v, name, ISSUES_MAX).map((x) => {
    const i = obj(x, name);
    const about = parseAbout(i.about); // 2026-11-20: display only (warning-fold.ts)
    return {
      file: i.file === null ? null : oneOf(i.file, "Issue file", FILE_KINDS),
      row: i.row === null ? null : num(i.row, "Issue row"),
      message: str(i.message, "Issue message", 2000, 0),
      ...(about ? { about } : {}),
    };
  });

function mappingOf(v: unknown, name: string): Record<string, string> {
  const m = obj(v, name);
  if (Object.keys(m).length > 40) bad(`${name} can have at most 40 entries.`);
  return Object.fromEntries(Object.entries(m).map(([k, x]) => [str(k, `${name} field`, 80), str(x, `${name} column`, 80, 0)]));
}

function checkInputs(v: unknown): Partial<Record<FileKind, InputMeta>> {
  return Object.fromEntries(
    Object.entries(obj(v, "inputs")).map(([kind, x]) => {
      const m = obj(x, `inputs.${oneOf(kind, "inputs kind", FILE_KINDS)}`);
      const meta: InputMeta = {
        filename: str(m.filename, "filename", 255),
        sha256: /^[0-9a-f]{64}$/.test(String(m.sha256)) ? String(m.sha256) : bad("sha256 must be 64 hex characters."),
        rows: num(m.rows, "rows"),
        columns: strList(m.columns, "columns", 300, 200),
        mapping: mappingOf(m.mapping, "mapping"),
        mappingName: optStr(m.mappingName, "mappingName", 60),
        droppedColumns: strList(m.droppedColumns, "droppedColumns", 300, 200),
      };
      // the filed originals this input came from (Files › archives/{id}); only when sent, so older inputs are unchanged
      for (const key of ["fileId", "sourceFileId"] as const) {
        const value = m[key];
        if (value === undefined || value === null) continue;
        meta[key] = typeof value === "string" && /^[A-Za-z0-9]{1,64}$/.test(value) ? value : bad(`${key} must be a file id.`);
      }
      return [kind, meta];
    }),
  );
}

/** 2026-11-10: build settings that no longer exist. An old client, or a term's stored settings defaults, may still send
 *  them; they are accepted and dropped (never a 400), so a new run never records a switch that changed nothing. */
const RETIRED_SETTINGS: readonly string[] = ["allowOverCapacity"];


const checkSettings = (v: unknown): Settings => {
  const s = obj(v, "settings");
  if (Object.keys(s).length > 40) bad("settings has too many keys.");
  for (const [k, x] of Object.entries(s)) {
    const ok = typeof x === "number" || typeof x === "boolean" || (Array.isArray(x) && x.length <= 10 && x.every((y) => typeof y === "string"));
    if (!ok) bad(`settings.${k} has an invalid value.`);
  }
  return Object.fromEntries(Object.entries(s).filter(([k]) => !RETIRED_SETTINGS.includes(k))) as unknown as Settings;
};

/** 2026-11-20: a person's own save (a hand edit or batch, an undo, a restore, Ask's Apply and Ask's undo) that grows
 *  a room past its seats is asked, not refused: 400 "over_room" WITH `pushed`, every room the save grows by its label
 *  and numbers (validator.ts roomPushKey), the confirmed ones too, so the browser's helper (api.ts withConfirms) can
 *  tell a new question from one it already answered. Sent back as `confirmOverRoom`. */
const roomQuestion = (rooms: readonly RoomPush[], what: "change" | "undo" | "restore"): HttpError =>
  new HttpError(400, overRoomQuestion(rooms, what), "over_room", rooms.map(roomPushKey));

/** 2026-11-20 (the build plan 3.6): the refusal for a save that newly places a student in a second course of one
 *  either-or set: 400 "second_alternative", the first one's sentence, how many more, and `pushed` naming each as
 *  "aid|course|held key" so the page can offer the switch. A refusal, never a question (api.ts withConfirms throws it). */
const secondAlternativeRefusal = (two: readonly Reason[], what: "change" | "re-import"): HttpError =>
  new HttpError(
    400,
    two[0].detail + (two.length > 1 ? ` (${two.length - 1} more ${what === "change" ? "in this change" : `row${two.length === 2 ? "" : "s"} in this re-import`}.)` : ""),
    "second_alternative",
    two.map((r) => `${r.andrewId}|${r.course}|${r.keys[1]}`),
  );

/** 2026-11-20: the students in two courses of one requirement a Mark final confirms, each "aid|90-711+90-777". Its
 *  own reader: anything that is not a list of strings confirms nothing; at most 1,000, each at most 300 characters. */
const confirmedPairsOf = (v: unknown): Set<string> =>
  new Set(Array.isArray(v) ? v.slice(0, 1000).filter((k): k is string => typeof k === "string" && k.length <= 300) : []);

/** A save's record of the rooms a person confirmed past their seats (`overRoomConfirmed`), bounded like a finalize's. */
const roomPushRecord = (rooms: readonly RoomPush[]) => overRoomRecord(rooms.map((r) => ({ key: r.label, load: r.load, capacity: r.seats })));

/** 2026-11-10 (PR 2, run-rooms.ts): the dataset a run is stored on, when the browser derived it (picks, Rooms page
 *  edits, Erin's room decisions), is held to the term's own rooms before the room gate reads it: the same sections
 *  and times as the uploaded files it names, and no room with more seats than the files or the Rooms page give it.
 *  400 naming the first problem. An uploaded dataset is the files themselves. `baseDatasetId` missing (a
 *  derived dataset from before round 8) reads `fallbackBase`: the term's latest upload on a new run, none on a restore
 *  (such a run was built on files that may no longer be the latest). PR 4b-1: a meeting in another room than the files'
 *  passes only as the room saved for its section on the Rooms page or by a decision in `allowed.decisions` (the run's
 *  server-side record); `allowed.legacyMoves` (a restore only) are the moves a run saved between 2026-11-09 and PR 4b-1
 *  recorded, when the engine moved rooms on its own. */
async function checkRunRooms(
  term: Term,
  datasetId: string,
  dataset: Dataset,
  fallbackBase: string | null,
  allowed: RunRoomsAllowed = {},
  opts?: { tx?: Transaction; workspace?: DocumentSnapshot },
): Promise<void> {
  const meta = (await getDataset(term.id, datasetId)) as DatasetFull & { derived?: boolean; baseDatasetId?: string };
  if (meta.derived !== true) return;
  const baseId = meta.baseDatasetId ?? fallbackBase;
  if (!baseId || baseId === datasetId) return;
  const base = (await loadDataset(term.id, baseId)) ?? bad("The uploaded files this run's dataset was derived from are gone, so its rooms can't be checked. Build again.");
  // a dynamic import: rooms-store imports this module. A restore reads the workspace inside its transaction.
  // 2026-11-19 (review of #141, LOW 1): and only once: restoreRun hands over the snapshot it read (`opts.workspace`).
  const { getRoomsOnFile, roomCapsOf, sectionMaxOf, sectionRoomOf } = await import("./rooms-store");
  let roomCaps, roomSheet;
  if (opts?.tx) {
    const snap = opts.workspace ?? (await opts.tx.get(adminDb().collection("workspaces").doc(term.workspaceId)));
    roomCaps = roomCapsOf(snap.get("roomCaps"));
    roomSheet = roomSheetOf(snap.get("roomSheet"));
  } else {
    ({ roomCaps, roomSheet } = await getRoomsOnFile(term.workspaceId));
  }
  // a restore: the rooms its occupancy check (seatsNowInTx, from this term's latest files) holds now are left to it
  const heldNow = allowed.restore
    ? seatsNowRooms(roomCaps, termSeatsSheet(term.latestDatasetId ? await loadDataset(term.id, term.latestDatasetId) : null, roomSheet, term.id))
    : undefined;
  const problem = runRoomsProblem(dataset, base, roomCaps, termSeatsSheet(base, roomSheet, term.id), sectionRoomOf(term.sectionRoom), {
    ...allowed,
    sectionMaxes: sectionMaxOf(term.sectionMax),
    ...(heldNow ? { heldNow } : {}),
  });
  if (problem) bad(`This run's rooms don't match the term's: ${problem}${allowed.restore ? "" : " Build again."}`);
}

type SeatsTerm = Pick<Term, "id" | "workspaceId" | "latestDatasetId">;

/** This term's uploaded files (latest dataset): the fallback when no override is saved. Null before the first upload. */
async function termFilesOf(term: SeatsTerm): Promise<Dataset | null> {
  return term.latestDatasetId ? loadDataset(term.id, term.latestDatasetId) : null;
}

/** 2026-11-10 (review finding 5): `ds`, a dataset a run is stored on, with each room's seats the lower of the stored
 *  number and the seats in effect now (a saved override, else this term's file/sheet seats: rooms.ts
 *  withSavedSeatsLowered / termSeatsSheet). Another term's workbook fills only rooms this term has no number for.
 *  What every save on an existing run checks its rooms against, so a room lowered after the build — including a
 *  cleared override that falls back to this term's file seats — is never filled past its new number. */
export async function withSeatsNow(term: SeatsTerm, ds: Dataset): Promise<Dataset> {
  // a dynamic import: rooms-store imports this module. The workspace and this term's latest files in parallel.
  const [onFile, base] = await Promise.all([
    import("./rooms-store").then((m) => m.getRoomsOnFile(term.workspaceId)),
    termFilesOf(term),
  ]);
  return withSavedSeatsLowered(ds, onFile.roomCaps, termSeatsSheet(base, onFile.roomSheet, term.id));
}

/** PR #141 review (Bugbot): the seats in effect read INSIDE a save's transaction (`tx.get` on the workspace for
 *  roomCaps; this term's latest dataset via loadDataset, which is cached and immutable). A capacity lowered after
 *  withSeatsNow's read and before the commit is seen, and a lowering that lands while the save runs makes Firestore
 *  retry it. Lowering only ever lowers, so applying it to a dataset withSeatsNow already lowered gives the lower of
 *  every read. Call it before the transaction's first write. Another term's workbook fills only rooms this term has
 *  no number for. 2026-11-19 (review of #141, LOW 1): `workspace` is the workspace's snapshot when this transaction
 *  already read it (restoreRun), so a restore reads it once. */
async function seatsNowInTx(tx: Transaction, term: SeatsTerm, workspace?: DocumentSnapshot): Promise<(ds: Dataset) => Dataset> {
  const [{ roomCapsOf }, snap, base] = await Promise.all([
    import("./rooms-store"), // a dynamic import: rooms-store imports this module
    workspace ?? tx.get(adminDb().collection("workspaces").doc(term.workspaceId)),
    term.latestDatasetId ? loadDataset(term.id, term.latestDatasetId) : Promise.resolve(null),
  ]);
  const caps = roomCapsOf(snap.get("roomCaps"));
  const sheet = termSeatsSheet(base, roomSheetOf(snap.get("roomSheet")), term.id);
  return (ds) => withSavedSeatsLowered(ds, caps, sheet);
}

/** Test seams for the pure body checks (no Firestore). */
export const checkSettingsForTest = (v: unknown) => checkSettings(v);
export const checkDatasetForTest = (v: unknown) => checkDataset(v);
export const auditFilesForTest = (): readonly string[] => AUDIT_FILES;

const SUMMARY_KEYS = [
  "assignments",
  "hardConflicts",
  "maxSectionSpread",
  "meanMiniImbalanceUnits",
  "overCapacitySections",
  "students",
  "studentsWithLongDays",
  "unplaced",
];
const checkSummary = (v: unknown): Summary => {
  const s = obj(v, "summary");
  // PR 3 (2026-11-10): `spreadMeasure` says what maxSectionSpread measures (spread.ts SPREAD_MEASURE); a client from
  // before PR 3 sends none, and its run keeps none (History reads that as the old measure and never compares across)
  const keys = Object.keys(s).filter((k) => k !== "spreadMeasure").sort().join();
  if (keys !== SUMMARY_KEYS.join()) bad(`summary must have exactly: ${SUMMARY_KEYS.join(", ")} (and spreadMeasure).`);
  for (const [k, x] of Object.entries(s)) num(x, `summary.${k}`);
  return s as unknown as Summary;
};

/** The summary fields Next can work out itself replace the client's. Manual edits may keep flagged time
 *  conflicts (checkAssignments allowConflicts), so hardConflicts is the real count. ponytail:
 *  maxSectionSpread, studentsWithLongDays and meanMiniImbalanceUnits stay as the engine reported them. */
export function serverSummary(client: Summary, ds: Dataset, a: Assignment[], u: Unplaced[], loads?: ReadonlyMap<string, OverMaxSection>): Summary {
  // round 8 (QA A3/F06): the one over-the-max rule, as the engine's summary, the Dashboard and Ask count it. Builder's
  // decision 4 (2026-11-05): one count per event, a section past its own max or a room past its seats (once however
  // many sections meet there), over-max.ts overMaxCount / metrics.over_max_count. `loads`: the rows' loads when the
  // caller already computed them (createVersion: sectionGroupLoads(ds.sections, a), shared with its over-the-max gate)
  return {
    ...client,
    students: ds.students.length,
    assignments: a.length,
    hardConflicts: hardConflicts(ds, a).length,
    unplaced: u.length,
    overCapacitySections: loads ? overMaxCountOf(loads) : overMaxCount(ds.sections, a, ds.recordsMax), // PR #131 review (Codex): the typed max
  };
}

const checkRef = (v: unknown, name: string): VersionRef => {
  const r = obj(v, name);
  return { runId: checkId(r.runId, `${name}.runId`), versionId: checkId(r.versionId, `${name}.versionId`) };
};

// ---------- time conflicts and required courses: src/lib/final-check.ts (shared with the Exports dialog) ----------
export { hardConflicts, missingRequired } from "./final-check";

/** Shape, ≤ 200 KB, data-mode gate, unique (andrewId, course), students and sections of the dataset.
 *  A Monday-to-Thursday clash is refused (runConflictMessage) unless `allowConflicts`: a baseline run (the record of a
 *  past year) and the batch path of createVersion, whose own gate then counts only the clashes the save adds. */
export function checkAssignments(v: unknown, ds: Dataset, term: Term, allowConflicts = false): Assignment[] {
  const rows = list(v, "assignments");
  if (Buffer.byteLength(JSON.stringify(rows)) > 200_000) bad("assignments is larger than 200 KB.");
  for (const r of rows) {
    const ok =
      Array.isArray(r) && r.length === 4 && r.slice(0, 3).every((x) => typeof x === "string") && typeof r[3] === "boolean";
    if (!ok) bad("Each assignment must be [andrewId, course, sectionKey, locked].");
  }
  const out = rows as Assignment[];
  gateIds(term, out.map((r) => r[0]));
  const students = new Set(ds.students.map((s) => s.andrewId));
  const sections = sectionMap(ds);
  const seen = new Set<string>();
  for (const [aid, course, key] of out) {
    const pair = pairOf(aid, course);
    if (seen.has(pair)) bad(`${aid} is assigned to ${course} twice.`);
    seen.add(pair);
    if (!students.has(aid)) bad(`${aid} is not a student in this dataset.`);
    if (sections.get(key)?.course !== course) bad(`${key} is not a section of ${course} in this dataset.`);
  }
  const clashes = hardConflicts(ds, out);
  if (clashes.length && !allowConflicts) bad(runConflictMessage(clashes, ds, out));
  return out;
}

function checkUnplaced(v: unknown, ds: Dataset, term: Term): Unplaced[] {
  const rows = list(v, "unplaced");
  for (const r of rows) {
    if (!(Array.isArray(r) && r.length === 3 && r.every((x) => typeof x === "string"))) {
      bad("Each unplaced row must be [andrewId, course, reason].");
    }
  }
  const out = rows as Unplaced[];
  gateIds(term, out.map((r) => r[0]));
  const students = new Set(ds.students.map((s) => s.andrewId));
  for (const [aid] of out) if (!students.has(aid)) bad(`${aid} is not a student in this dataset.`);
  return out;
}

/** The (student, course) an edit names. Its from/to are worked out by the server (checkEdit), never taken from here. */
function checkChange(
  v: unknown,
  term: Term,
): { student: string; course: string; alsoDrop: string | null; conflictOverride: boolean; conflictsWith: string | null } {
  const c = obj(v, "change");
  const student = str(c.student, "change.student", 64);
  gateIds(term, [student]);
  const alsoDrop = c.alsoDrop === undefined || c.alsoDrop === null ? null : str(c.alsoDrop, "change.alsoDrop", 40);
  const conflictOverride = c.conflictOverride === true;
  const conflictsWith =
    c.conflictsWith === undefined || c.conflictsWith === null ? null : str(c.conflictsWith, "change.conflictsWith", 120);
  return { student, course: str(c.course, "change.course", 40), alsoDrop, conflictOverride, conflictsWith };
}

type EditKind = (typeof EDIT_KINDS)[number];
interface EditState {
  assignments: Assignment[];
  unplaced: Unplaced[];
}

/**
 * What a move/drop/add/swap/override/lock/unlock may change: the (student, course) pair it names, plus one optional
 * also-dropped course on a swap. lock/unlock are built here from the base (the client's blobs are ignored); the
 * others come from the engine and are checked against the base. Returns the state to store and the audit facts.
 */
export function checkEdit(
  kind: EditKind,
  base: EditState,
  student: string,
  course: string,
  next: EditState | null,
  alsoDrop: string | null = null,
  dataset: Dataset | null = null,
  // round 9: the run's answer to the TBA question (run.settings.placeTba; missing reads as yes, as Review's move op reads
  // the run's settings), so a row the reconcile reads as calling a section free that the build does not use goes here too
  placeTba = true,
  dropped: ReadonlySet<string> = new Set(),
) {
  const c = pairOf(student, course);
  const also = alsoDrop ? pairOf(student, alsoDrop) : null;
  const b = base.assignments.find((r) => pairOf(r[0], r[1]) === c);
  if (kind === "lock" || kind === "unlock") {
    const lock = kind === "lock";
    if (!b) return bad(`${student} has no section of ${course} to ${kind}.`);
    if (b[3] === lock) bad(`${student}'s ${course} is already ${lock ? "locked" : "unlocked"}.`);
    return {
      assignments: base.assignments.map((r): Assignment => (r === b ? [r[0], r[1], r[2], lock] : r)),
      unplaced: base.unplaced,
      from: b[2],
      to: b[2],
      unplacedAdded: 0,
      alsoFrom: null as string | null,
    };
  }
  const n = next ?? bad("assignments are required.");
  const mismatch = () => bad(`The edit doesn't match the change: a ${kind} may only change ${course} for ${student}.`);
  const B = new Map(base.assignments.map((r) => [pairOf(r[0], r[1]), r]));
  const N = new Map(n.assignments.map((r) => [pairOf(r[0], r[1]), r]));
  const allowed = new Set([c, ...(also ? [also] : [])]);
  for (const k of new Set([...B.keys(), ...N.keys()])) {
    const x = B.get(k);
    const y = N.get(k);
    if (!allowed.has(k) && (x?.[2] !== y?.[2] || x?.[3] !== y?.[3])) mismatch();
  }
  const nr = N.get(c);
  if (kind === "drop") {
    if (!b || nr) mismatch();
  } else if (kind === "swap") {
    if (!alsoDrop || alsoDrop === course || !B.has(also!) || N.has(also!)) mismatch();
    if (!nr) mismatch(); // the named course is the one added or moved onto
  } else if (kind === "add" || kind === "override") {
    if (!nr || b) mismatch(); // must be a new placement
  } else if (!nr || nr[2] === b?.[2]) {
    mismatch(); // move: same pair, different section (or place an unplaced)
  }
  const before = new Set(base.unplaced.map((u) => pairOf(u[0], u[1])));
  const after = new Set(n.unplaced.map((u) => pairOf(u[0], u[1])));
  // Round 4 (review, 2026-11-22): the move op and applyChange read the named student as Mark final reads them once
  // the change is made (overrides.reconcile_requirements, advisor-scope.ts reconcileRequirements), so a row of that
  // student may also go when the reconcile takes it out (with the run's `dataset`; reconcileTakesOut). Round 5: that is
  // a row that lists only requirements the saved rows give them a course of, a "requirement not met" row that is not
  // true of them now, or a row of a requirement they have no course for under a course Review refuses them now. Round
  // 6: or a row that says they hold a section or course the saved rows do not give them (heldClaim). Round 7: or a row
  // that names as what blocks its course a section the saved rows do not give them (namedBlockers), or a true held row
  // under a course of a requirement they have no course for, or one whose advice Review refuses now (switchRefused).
  // Any other row that goes is refused, as before. Round 8 (review, 2026-11-23): a row of a course no requirement of
  // theirs owes never goes with a change (reconcileTakesOut keeps it, its words read again), so a save that drops one
  // is refused too. Round 9: a row that calls a section free that is not free for them now goes as such a row does
  const reconciled = (u: Unplaced) => !!dataset && u[0] === student && reconcileTakesOut(dataset, n.assignments, student, u, placeTba);
  for (const u of base.unplaced) if (!allowed.has(pairOf(u[0], u[1])) && !after.has(pairOf(u[0], u[1])) && !reconciled(u)) mismatch();
  for (const k of after) if (!before.has(k) && N.has(k)) mismatch(); // a new unplaced row for a placed course
  // round 4: a new row is the named student's own; a hand change lists nobody else (the move op no longer does)
  for (const u of n.unplaced) if (u[0] !== student && !before.has(pairOf(u[0], u[1]))) mismatch();
  const unplaced = dataset ? reconcileRequirements(
    dataset, n.assignments, withoutDroppedRequirementRows(dataset, n.unplaced, student, dropped), student, placeTba, dropped,
  ) : n.unplaced;
  return {
    assignments: n.assignments,
    unplaced,
    from: b?.[2] ?? null,
    to: nr?.[2] ?? null,
    unplacedAdded: new Set(unplaced.map((u) => pairOf(u[0], u[1])).filter((k) => !before.has(k))).size,
    alsoFrom: also ? (B.get(also)?.[2] ?? null) : null,
  };
}

// ---------- diff (TS port of History.diff) ----------
/** a -> b. changed = section differs, added = only in b, removed = only in a. Lock-only changes are not changes. */
export function diffAssignments(a: Assignment[], b: Assignment[]): { changes: Change[]; counts: CompareResult["counts"] } {
  const key = (x: Assignment) => `${x[0]}\u0000${x[1]}`;
  const A = new Map(a.map((x) => [key(x), x]));
  const B = new Map(b.map((x) => [key(x), x]));
  const changes: Change[] = [];
  const counts = { changed: 0, added: 0, removed: 0, studentsChanged: 0, studentsLostCourse: 0, keptLocks: 0 };
  const students = new Set<string>();
  const lost = new Set<string>();
  for (const k of new Set([...A.keys(), ...B.keys()])) {
    const x = A.get(k);
    const y = B.get(k);
    if (x?.[2] === y?.[2]) {
      if (x?.[3] && y?.[3]) counts.keptLocks++;
      continue;
    }
    const [andrewId, course] = (x ?? y) as Assignment;
    changes.push({ andrewId, course, before: x?.[2] ?? null, after: y?.[2] ?? null });
    students.add(andrewId);
    if (!y) {
      counts.removed++;
      lost.add(andrewId);
    } else if (!x) counts.added++;
    else counts.changed++;
  }
  const cmp = (p: string, q: string) => (p < q ? -1 : p > q ? 1 : 0);
  changes.sort((p, q) => cmp(p.andrewId, q.andrewId) || cmp(p.course, q.course));
  counts.studentsChanged = students.size;
  counts.studentsLostCourse = lost.size;
  return { changes, counts };
}

const diffCounts = (a: Assignment[], b: Assignment[]): DiffCounts => {
  const { changed, added, removed } = diffAssignments(a, b).counts;
  return { changed, added, removed };
};

// ---------- terms ----------
async function headRunOf(term: Term): Promise<Run | null> {
  if (!term.headRunId) return null;
  const snap = await runRef(term.id, term.headRunId).get();
  return snap.exists ? toRun(snap) : null;
}

/** Whether a term's workspace is one the caller may see (allowedWorkspaceIds: theirs, or every one for the operator). */
const inAllowed = (allowed: ReadonlySet<string> | "all", t: Term): boolean =>
  typeof t.workspaceId === "string" && (allowed === "all" || allowed.has(t.workspaceId));

/** Live terms the caller can see (workspace membership; round 10, F2: every workspace for the platform operator, with
 *  no users/{email} read). With `deleted`, only soft-deleted ones they belong to. */
export async function listTerms(user: User, { deleted = false } = {}): Promise<TermWithHead[]> {
  const allowed = await allowedWorkspaceIds(user);
  const all = (await terms().get()).docs
    .map(termOf) // round 9 (QA D4): an unknown data mode reads as "real"
    .filter((t) => (t.status === "deleted") === deleted && inAllowed(allowed, t))
    .sort((a, b) => b.year - a.year || b.createdAt.localeCompare(a.createdAt));
  const heads = await Promise.all(all.map(headRunOf));
  return all.map((t, i) => ({ ...t, headRun: heads[i] }));
}

export async function getTermWithHead(user: User, term: Term) {
  const [headRun, answers, approvals] = await Promise.all([
    headRunOf(term),
    personalExemptionAnswersRef(term.id, user.uid).get(),
    personalApprovedExemptionsRef(term.workspaceId, user.uid).get(),
  ]);
  const exemptRules = answers.get("exemptRules") as Term["exemptRules"];
  const rules = approvedExemptionRulesOf(approvals.get("approvedExemptionRules"));
  return { term: { ...term, ...(exemptRules ? { exemptRules } : {}), ...(Object.keys(rules).length ? { approvedExemptionRules: rules } : {}) }, headRun };
}

/** The terms a question can name ("Fall 2025"), memoized per caller for a minute: Ask resolves term words on every
 *  request and the list changes only when a term is created, archived or deleted (createTerm / patchTerm clear it). */
const TERM_REFS_TTL_MS = 60_000;
const termRefsMemo = new Map<string, { at: number; refs: TermRef[] }>();
const forgetTermRefs = () => termRefsMemo.clear();
const termRefOf = (t: Term): TermRef => ({ id: t.id, name: t.name, season: t.season, year: t.year, status: t.status });

/** Live terms the caller can see, as names only (the listTerms filter and order without the head runs). */
export async function listTermRefs(user: User): Promise<TermRef[]> {
  const hit = termRefsMemo.get(user.email);
  if (hit && Date.now() - hit.at < TERM_REFS_TTL_MS) return hit.refs.map((r) => ({ ...r }));
  const allowed = await allowedWorkspaceIds(user);
  const refs = (await terms().get()).docs
    .map(termOf)
    .filter((t) => t.status !== "deleted" && inAllowed(allowed, t))
    .sort((a, b) => b.year - a.year || b.createdAt.localeCompare(a.createdAt))
    .map(termRefOf);
  termRefsMemo.set(user.email, { at: Date.now(), refs });
  return refs.map((r) => ({ ...r }));
}

export async function createTerm(user: User, body: Record<string, unknown>): Promise<Term> {
  if (loneHalfIn(body)) bad(HALF_REFUSAL); // round 7: its name or a program in scope (a raw 500 before)
  const season = oneOf(body.season, "season", SEASONS);
  const year = body.year;
  if (typeof year !== "number" || !Number.isInteger(year) || year < 2000 || year > 2100) bad("year must be a whole number from 2000 to 2100.");
  const name = body.name === undefined ? `${season} ${year}` : str(body.name, "name", 40).trim();
  const dataMode = body.dataMode === undefined ? "real" : oneOf(body.dataMode, "dataMode", DATA_MODES);
  // a past year added for its records: its schedule is stored from the Master sheet, not built
  const past = body.past === undefined ? false : typeof body.past === "boolean" ? body.past : bad("past must be true or false.");
  const scope = body.programsInScope === undefined ? null : strList(body.programsInScope, "programsInScope", 50, 40);
  const copyFrom = body.copyFromTermId === undefined ? null : checkId(body.copyFromTermId, "copyFromTermId");
  // round 10 (K3): the section maxes only when asked (section letters change between terms)
  const copySectionMax = body.copySectionMax === undefined ? false : typeof body.copySectionMax === "boolean" ? body.copySectionMax : bad("copySectionMax must be true or false.");
  const workspaceId = checkId(body.workspaceId, "workspace id");
  const ref = terms().doc();
  return adminDb().runTransaction(async (tx) => {
    const live = (await tx.get(terms())).docs.filter((d) => d.get("status") !== "deleted" && d.get("workspaceId") === workspaceId);
    const src = copyFrom ? (live.find((d) => d.id === copyFrom) ?? notFound("Term to copy from")) : null;
    if (live.some((d) => String(d.get("name")).toLowerCase() === name.toLowerCase())) {
      conflict(`A term named "${name}" already exists in this workspace.`);
    }
    // The copied term also takes the source's "course A or course B" list and overrides (reads before any write).
    const srcItems = src ? await tx.get(choiceItemsRef(src.id)) : null;
    const srcDecisions = src ? await tx.get(choiceDecisionsCol(src.id)) : null;
    // 2026-11-21 (the owner, "Stop applying them"): only the overrides go with it. A pick saved under the retired
    // "which default" question (no override mark) applies nowhere, so the new term never holds it; the record counts it
    const copiedDecisions = (srcDecisions?.docs ?? []).filter((d) => isOverride(d.data() as Pick<ChoiceDecision, "override">));
    const retiredNotCopied = (srcDecisions?.docs.length ?? 0) - copiedDecisions.length;
    const retiredNote = retiredNotCopied ? { retiredChoicesNotCopied: retiredNotCopied } : {};
    // 2026-11-20: and its questions about the exemptions sheet with Erin's answers
    const srcSheet = src ? await tx.get(sheetRef(src.id)) : null;
    const srcSheetAnswers = src ? await tx.get(sheetAnswersCol(src.id)) : null;
    // round 10 (K3): the term's own settings kept with it, copied too (each send is previewed first, so copied To/CC
    // are seen before they are used); which ones are recorded, and Build says so until they are edited
    const kept = src ? copiedSettings(src.data() ?? {}, copySectionMax) : null;
    const data = {
      name,
      year,
      season,
      status: "open",
      workspaceId,
      dataMode,
      programsInScope: scope ?? src?.get("programsInScope") ?? [],
      programs: src?.get("programs") ?? [],
      advisorEmails: src?.get("advisorEmails") ?? {},
      ...(kept?.values ?? {}),
      // round 10 (integration): recorded only when something was copied (a source with none of them set leaves no mark)
      ...(src && kept?.fields.length ? { copiedFrom: { termId: src.id, name: String(src.get("name") ?? ""), fields: kept.fields } } : {}),
      createdBy: user.email,
      createdAt: Timestamp.now(),
      headRunId: null,
      latestDatasetId: null,
      runCounter: 0,
      // 2026-11-20: the TBA answer (placeTba) is a term's own, so a new term asks again (tba-question.ts)
      settingsDefaults: src?.get("settingsDefaults") ? withoutTbaAnswer(src.get("settingsDefaults")) : {},
      savedMappings: src?.get("savedMappings") ?? [],
      finalRunId: null,
      past,
      deletedBy: null,
      deletedAt: null,
    };
    // the chain (round 6 §3.1): after the reads above, before any write
    await appendAudit(tx, actorOf(user), {
      type: "term.created",
      target: { termId: ref.id, workspaceId },
      details: { name, season, year, dataMode, past, copyFromTermId: copyFrom, programsInScope: data.programsInScope, copiedChoices: copiedDecisions.length, ...retiredNote, copiedSheetAnswers: srcSheetAnswers?.docs.length ?? 0, ...(kept ? { copiedFields: kept.fields } : {}) },
    });
    tx.create(ref, data);
    let copiedChoices = 0;
    if (srcItems?.exists) {
      tx.set(choiceItemsRef(ref.id), {
        items: srcItems.get("items") ?? [],
        syncedBy: user.email,
        syncedAt: Timestamp.now(),
        copiedFrom: src!.id,
        lastSync: null,
      });
    }
    for (const d of copiedDecisions) {
      tx.set(choiceDecisionsCol(ref.id).doc(d.id), d.data());
      copiedChoices++;
    }
    if (srcSheet?.exists) {
      tx.set(sheetRef(ref.id), { questions: srcSheet.get("questions") ?? [], syncedBy: user.email, syncedAt: Timestamp.now(), copiedFrom: src!.id, lastSync: null });
    }
    let copiedSheetAnswers = 0;
    for (const d of srcSheetAnswers?.docs ?? []) {
      tx.set(sheetAnswersCol(ref.id).doc(d.id), d.data());
      copiedSheetAnswers++;
    }
    audit(tx, ref.id, user, "term_created", { meta: { name, dataMode, past, copyFromTermId: copyFrom, copiedChoices, ...retiredNote, copiedSheetAnswers, ...(kept ? { copiedFields: kept.fields } : {}) } });
    return { id: ref.id, ...(plain(data) as object), copiedChoices } as unknown as Term;
  }).then(async (created) => {
    forgetTermRefs();
    await touchNewestOnlyAdvisors(created.workspaceId);
    return created;
  });
}

// ---------- round 10 (K3): the settings a new term copies from another term of its workspace ----------
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** The source term's unit targets and its own email To/CC (and its section maxes when `withSectionMax`), as stored:
 *  each checked when it was saved. `fields` names those that hold anything (Build's "copied from" note). */
export function copiedSettings(src: Record<string, unknown>, withSectionMax: boolean): { values: Record<string, unknown>; fields: CopiedTermField[] } {
  const values: Record<string, unknown> = {};
  const fields: CopiedTermField[] = [];
  for (const k of ["unitTargets", "programRecipients", ...(withSectionMax ? (["sectionMax"] as const) : [])] as const) {
    const v = isMap(src[k]) ? src[k] : {};
    if (!Object.keys(v).length) continue; // round 10 (integration): an empty map is not copied (a term holds none until one is set)
    values[k] = v;
    fields.push(k);
  }
  return { values, fields };
}
/** History's term_settings_changed row (round 10, K5): the chain entry's words, except that a To/CC change names its
 *  programs only, never the addresses (round 10, integration): the row outlives the term's own To/CC and goes into
 *  every audit download; the chain keeps the before/after. */
export function settingsAuditMeta(details: Record<string, unknown>): Record<string, unknown> {
  const pr = details.programRecipients;
  if (!isMap(pr)) return details;
  return { ...details, programRecipients: { programs: Array.isArray(pr.programs) ? pr.programs : [] } };
}
/** The record once `edited` fields were changed by hand: they are no longer as copied (null when nothing changes). */
export function copiedAfterEdit(from: Term["copiedFrom"], edited: readonly CopiedTermField[]): Term["copiedFrom"] | null {
  const fields = Array.isArray(from?.fields) ? from.fields : []; // a hand-edited record without its list is no copy
  if (!from || !edited.some((f) => fields.includes(f))) return null;
  return { ...from, fields: fields.filter((f) => !edited.includes(f)) };
}

/** A new, archived or deleted term can change which term a "newest term only" advisor sees without touching their
 *  row; stamping their rows wakes their open tabs' access listener (round 4b), so the term page they lost leaves the
 *  screen within a second. Round 10 (A8): so can a run marked final or taken back for an advisor with "every term once
 *  it's final" (autoPublished): their rows are stamped too, and the term arrives or leaves their open home. Two
 *  equality queries (no composite index), one batch; never fatal for the term change. */
async function touchNewestOnlyAdvisors(workspaceId: string | null | undefined): Promise<void> {
  if (!workspaceId) return;
  try {
    const access = adminDb().collection("access").where("workspaceId", "==", workspaceId);
    const [newest, auto] = await Promise.all([access.where("newestTermOnly", "==", true).get(), access.where("autoPublished", "==", true).get()]);
    const rows = new Map([...newest.docs, ...auto.docs].filter((d) => d.get("role") === "advisor").map((d) => [d.id, d.ref]));
    if (!rows.size) return;
    const batch = adminDb().batch();
    for (const ref of rows.values()) batch.update(ref, { scopeChangedAt: FieldValue.serverTimestamp() });
    await batch.commit();
  } catch {
    // the 5-minute fallback check and any refused request still catch it
  }
}

/** Admin: archive (from open/final) or soft delete (typed name). Editors may update advisor emails or the secret verifier. */
// ---------- round 9 (C1): the term fields autosave writes (Build settings, unit targets, Export To/CC) ----------
/** The editor fields of PATCH /api/terms/{t}: any one of them makes it an editor's patch (the route asks for an
 *  editor, not an admin). The rest of the body (status) is the admin's archive / delete. */
export const EDITOR_TERM_FIELDS = ["advisorEmails", "secretVerifier", "settingsDefaults", "unitTargets", "programRecipients", "exemptRules"] as const;
export const isEditorTermPatch = (body: Record<string, unknown>): boolean =>
  body.status === undefined && EDITOR_TERM_FIELDS.some((k) => body[k] !== undefined);
export { UNIT_TARGET_MAX };
const SETTINGS_KEYS = Object.keys(SETTINGS_DEFAULTS) as (keyof Settings)[];

/** Build settings saved for the term (the next build starts from them): known keys only, each the right type and
 *  within the engine's bounds, so a saved value never makes a later build fail. */
function checkSettingsDefaults(v: unknown): Partial<Settings> {
  const raw = checkSettings(v) as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(raw)) {
    if (!SETTINGS_KEYS.includes(k as keyof Settings)) bad(`settingsDefaults.${k} is not a build setting.`);
    if (typeof x !== typeof SETTINGS_DEFAULTS[k as keyof Settings]) bad(`settingsDefaults.${k} has an invalid value.`);
    const bounds = (SETTINGS_BOUNDS as Record<string, readonly [number, number]>)[k];
    if (bounds && (!Number.isInteger(x) || (x as number) < bounds[0] || (x as number) > bounds[1])) {
      bad(`settingsDefaults.${k} must be a whole number from ${bounds[0]} to ${bounds[1]}.`);
    }
    out[k] = x;
  }
  return out as Partial<Settings>;
}

/** A per-program change: program → value, or null to clear that program. At most PROGRAM_RECIPIENTS_MAX programs. */
function programPatch<T>(v: unknown, name: string, value: (x: unknown, program: string) => T): Record<string, T | null> {
  const raw = obj(v, name);
  const entries = Object.entries(raw);
  if (entries.length > PROGRAM_RECIPIENTS_MAX) bad(`${name} can name at most ${PROGRAM_RECIPIENTS_MAX} programs.`);
  return Object.fromEntries(entries.map(([k, x]) => {
    const program = str(k.trim(), `${name} program`, 40);
    return [program, x === null ? null : value(x, program)];
  }));
}

/** `before` with `patch` on top (null clears a program); the programs whose value changed, with both sides. `noun`
 *  names the keys in the cap's sentence (the exempt answers are kept per program and cell); `max` is the cap. */
function mergePrograms<T>(before: Record<string, T>, patch: Record<string, T | null>, noun = "programs", max = PROGRAM_RECIPIENTS_MAX) {
  const after: Record<string, T> = { ...before };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete after[k];
    else after[k] = v;
  }
  if (Object.keys(after).length > max) bad(`A term keeps at most ${max} ${noun} here.`);
  const changed = Object.keys(patch).filter((k) => canonicalJson(before[k] ?? null) !== canonicalJson(after[k] ?? null)).sort();
  const pick = (m: Record<string, T>) => Object.fromEntries(changed.map((k) => [k, m[k] ?? null]));
  return { after, changed, before: pick(before), afterChanged: pick(after) };
}

const unitTargetOf = (x: unknown, program: string): number =>
  typeof x === "number" && Number.isInteger(x) && x >= 1 && x <= UNIT_TARGET_MAX
    ? x
    : bad(`${program}: a unit target is a whole number from 1 to ${UNIT_TARGET_MAX}, or empty to use the programs file's.`);

// 2026-11-20 (the owner, either-or exemptions): the saved answer per program AND either-or cell (exempt-rule.ts), keyed
// "program|course;course..." (final-check.ts parseExemptRuleKey), one of two words; null clears a cell. At most
// PROGRAM_RECIPIENTS_MAX keys in one patch, each checked before the transaction. Review (2026-11-21): the term keeps at
// most EXEMPT_RULES_MAX in all. An answer for a cell the Curriculum map has since changed stays stored and is copied to
// a new term, and nothing in the app clears one, so the total grows with every change to a shared cell; the program
// cap (100) left a term that could not save a new answer, and every build that asks then failed.
export const EXEMPT_RULES_MAX = 500;
function exemptRulePatch(v: unknown): Record<string, string | null> {
  const raw = obj(v, "exemptRules");
  const entries = Object.entries(raw);
  if (entries.length > PROGRAM_RECIPIENTS_MAX) bad(`exemptRules can name at most ${PROGRAM_RECIPIENTS_MAX} either-or requirements.`);
  const seen = new Set<string>();
  return Object.fromEntries(entries.map(([key, x]) => {
    const cell = parseExemptRuleKey(key) ?? bad(`exemptRules: "${key.slice(0, 80)}" is not a program and its either-or courses (program|course;course).`);
    const identity = exemptionIdentity(key)!;
    if (seen.has(identity)) bad("Save one exemption answer per program and set of courses.");
    seen.add(identity);
    if (x !== null && x !== EXEMPT_WHOLE && x !== EXEMPT_FIRST_ONLY) bad(`${cell.program}: an exempt rule is "${EXEMPT_WHOLE}" or "${EXEMPT_FIRST_ONLY}".`);
    return [key, x as string | null];
  }));
}

const recipientsOf = (x: unknown, program: string): ProgramRecipients => {
  const o = obj(x, `programRecipients.${program}`);
  const to = str(o.to ?? "", `programRecipients.${program}.to`, 2000, 0).trim();
  const cc = str(o.cc ?? "", `programRecipients.${program}.cc`, 2000, 0).trim();
  const wrong = [...parseRecipients(to).bad, ...parseRecipients(cc).bad];
  if (wrong.length) bad(`${program}: not an email address: ${wrong.join(", ")}`);
  return { to, cc };
};

export async function patchTerm(user: User, termId: string, body: Record<string, unknown>): Promise<Term> {
  if (loneHalfIn(body)) bad(HALF_REFUSAL); // round 7: a program named in a unit target, a name (a raw 500 before)
  if (isEditorTermPatch(body)) {
    // round 9: every field is checked before the transaction, so a bad one never half-writes the others
    const settingsDefaults = body.settingsDefaults === undefined ? undefined : checkSettingsDefaults(body.settingsDefaults);
    const unitTargets = body.unitTargets === undefined ? undefined : programPatch(body.unitTargets, "unitTargets", unitTargetOf);
    const programRecipients = body.programRecipients === undefined ? undefined : programPatch(body.programRecipients, "programRecipients", recipientsOf);
    const exemptRules = body.exemptRules === undefined ? undefined : exemptRulePatch(body.exemptRules);
    return adminDb().runTransaction(async (tx) => {
      const term = liveTerm(await tx.get(termRef(termId)));
      // Build settings, unit targets, advisor emails and the secret need an open term; a term's own To/CC (Export ›
      // Program files to send) can still change once it is final (its files go out then), never once it is archived
      if (body.advisorEmails !== undefined || body.secretVerifier !== undefined || settingsDefaults || unitTargets || exemptRules) assertWritable(term);
      else if (term.status === "archived") conflict("This term is archived; it can't be changed.");
      const answersRef = exemptRules ? personalExemptionAnswersRef(termId, user.uid) : null;
      if (answersRef) await requireClarificationEditor(tx, term.workspaceId, user);
      const personalBefore = answersRef ? (await tx.get(answersRef)).get("exemptRules") as Record<string, string> | undefined : undefined;
      const personal = exemptRules
        ? mergePrograms(personalBefore ?? {}, replaceExemptionAliases(personalBefore ?? {}, exemptRules), "either-or requirements", EXEMPT_RULES_MAX)
        : undefined;
      const update: Record<string, unknown> = {};
      const changes: Record<string, unknown> = {};
      if (body.secretVerifier !== undefined) {
        const raw = str(body.secretVerifier, "secretVerifier", 64, 64).toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(raw)) bad("secretVerifier must be 64 hex characters.");
        if (term.secretVerifier && term.secretVerifier !== raw) {
          conflict("This term already has a secret. Enter the original one — it cannot be replaced.");
        }
        if (!term.secretVerifier) update.secretVerifier = raw;
      }
      if (body.advisorEmails !== undefined) {
        const rawEmails = obj(body.advisorEmails, "advisorEmails");
        const advisorEmails: Record<string, string> = {};
        for (const [name, value] of Object.entries(rawEmails)) {
          const program = str(name, "advisorEmails program", 40);
          advisorEmails[program] = str(value, `advisorEmails.${program}`, 2000, 0);
        }
        update.advisorEmails = advisorEmails;
      }
      // round 9: an autosaved field that ends up as it was writes nothing and logs nothing (each person's activity
      // record has a daily limit); no liveBump either, so open tabs don't refetch while someone types
      // round 9 (review): settingsDefaults merge by key, so a tab that changed one setting never puts back another
      // tab's older value for the rest (Build sends only the keys it changed; a whole object still sets them all)
      if (settingsDefaults) {
        const before = term.settingsDefaults ?? {};
        const after = Object.fromEntries(Object.entries({ ...before, ...settingsDefaults }).filter(([k]) => !RETIRED_SETTINGS.includes(k)));
        if (canonicalJson(before) !== canonicalJson(after)) {
          update.settingsDefaults = after;
          changes.settingsDefaults = { before, after };
        }
      }
      if (unitTargets) {
        const m = mergePrograms(term.unitTargets ?? {}, unitTargets);
        if (m.changed.length) {
          update.unitTargets = m.after;
          changes.unitTargets = { programs: m.changed, before: m.before, after: m.afterChanged };
        }
      }
      if (programRecipients) {
        const m = mergePrograms(term.programRecipients ?? {}, programRecipients);
        if (m.changed.length) {
          update.programRecipients = m.after;
          changes.programRecipients = { programs: m.changed, before: m.before, after: m.afterChanged };
        }
      }
      const fields = Object.keys(update);
      // round 10 (K3): a copied setting changed by hand is no longer "copied from" (Build's note goes)
      const copied = copiedAfterEdit(term.copiedFrom, fields.filter((f): f is CopiedTermField => f === "unitTargets" || f === "programRecipients"));
      if (copied) update.copiedFrom = copied;
      const details = {
        fields,
        ...(update.advisorEmails ? { advisorEmailPrograms: Object.keys(update.advisorEmails as Record<string, string>) } : {}),
        ...(update.secretVerifier ? { secretVerifier: "set" } : {}),
        ...changes,
      };
      if (fields.length || personal?.changed.length) {
        // the chain: which fields changed (the advisor emails' programs, never the secret verifier's value; round 9:
        // the autosaved fields with before/after, for their changed programs only)
        await appendAudit(tx, actorOf(user), [
          ...(fields.length ? [{ type: "term.updated" as const, target: { termId }, details }] : []),
          ...(personal?.changed.length ? [{ type: "schedule.personal_exemptions_saved" as const, target: { termId, workspaceId: term.workspaceId }, details: { count: personal.changed.length } }] : []),
        ]);
      }
      if (fields.length) {
        // round 10 (K5): and History's row, the same words (a save that changes nothing writes neither)
        audit(tx, termId, user, "term_settings_changed", { meta: settingsAuditMeta(details) });
        tx.update(termRef(termId), update);
      }
      if (answersRef && personal?.changed.length) tx.set(answersRef, { exemptRules: personal.after });
      return { ...term, ...update, ...(personal ? { exemptRules: personal.after } : {}) } as Term;
    });
  }
  const status = oneOf(body.status, "status", ["archived", "deleted"] as const);
  return adminDb().runTransaction(async (tx) => {
    const term = liveTerm(await tx.get(termRef(termId)));
    let update: Record<string, unknown>;
    if (status === "archived") {
      if (term.status !== "open" && term.status !== "final") conflict("Only an open or final term can be archived.");
      update = { status };
    } else {
      if (body.confirmName !== term.name) bad("Type the term name exactly to delete it.");
      const now = Timestamp.now();
      // round 9: the status it had, so History's Restore puts it back the way it was
      update = { status, deletedBy: user.email, deletedAt: now, previousStatus: term.status };
    }
    await appendAudit(tx, actorOf(user), {
      type: status === "archived" ? "term.archived" : "term.soft_deleted",
      target: { termId, workspaceId: term.workspaceId ?? undefined },
      details: { name: term.name, before: term.status, after: status },
    });
    audit(tx, termId, user, status === "archived" ? "term_archived" : "term_deleted", { meta: { name: term.name } });
    tx.update(termRef(termId), update);
    liveBump(tx, termId, { programs: termProgramCodes(term) }); // archived or deleted: open tabs refetch and see it
    return { ...term, ...(plain(update) as object) } as Term;
  }).then(async (updated) => {
    forgetTermRefs(); // its status changed: the names Ask resolves must say so
    if (updated.workspaceId) {
      const { markTermArchives } = await import("./archive");
      await markTermArchives(updated.workspaceId, termId, status, updated.name);
    }
    await touchNewestOnlyAdvisors(updated.workspaceId);
    return updated;
  });
}

/** Round 9: put a soft-deleted term back (History › Deleted terms › Restore; super admins, which includes the App owner
 *  and co-owners; the route checks). It returns to the status it had before the delete (`previousStatus`), or to
 *  archived (read-only) for a term deleted before round 9, which stored none. A live term of the same name in the
 *  workspace refuses it (409), as a new term would be. One transaction: term.restored in the chain, a term_restored row
 *  in the term's audit log and a live bump (open tabs see it at once); then its filed copies go back to their folders
 *  (archive.restoreTermArchives) and "newest term only" advisors are re-resolved. A purged term is gone (404), and one
 *  whose permanent delete has started is refused (409; round 9 review). */
export async function restoreTerm(user: User, termId: string): Promise<Term> {
  const restored = await adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(termRef(checkId(termId, "term id")));
    if (!snap.exists) notFound("Term");
    const term = termOf(snap);
    if (term.status !== "deleted") conflict("Only a deleted term can be restored.");
    // round 9 review: a permanent delete that has run a chunk (purge.ts leaves its count on the term doc until the last
    // one) has already removed datasets, runs or History, so the term can't come back whole: it can only be finished
    if (snap.get("purge") != null) conflict(RESTORE_PURGE_STARTED);
    const back: Exclude<TermStatus, "deleted"> = term.previousStatus === "open" || term.previousStatus === "final" || term.previousStatus === "archived" ? term.previousStatus : "archived";
    const ws = term.workspaceId;
    const same = ws ? (await tx.get(terms().where("workspaceId", "==", ws))).docs.find((d) => d.id !== termId && d.get("status") !== "deleted" && String(d.get("name")).toLowerCase() === term.name.toLowerCase()) : undefined;
    if (same) conflict(`A term named "${term.name}" already exists in this workspace. Rename or delete it first, then restore this one.`);
    const update = { status: back, deletedBy: null, deletedAt: null, restoredBy: user.email, restoredAt: Timestamp.now() };
    await appendAudit(tx, actorOf(user), {
      type: "term.restored",
      target: { termId, workspaceId: ws ?? undefined },
      details: { name: term.name, before: "deleted", after: back, previousStatusKnown: !!term.previousStatus, deletedBy: term.deletedBy ?? null },
    });
    audit(tx, termId, user, "term_restored", { meta: { name: term.name, status: back } });
    tx.update(termRef(termId), update);
    liveBump(tx, termId, { programs: termProgramCodes(term) }); // open tabs (and advisors) see it again
    return { ...term, ...(plain(update) as object) } as Term;
  });
  forgetTermRefs(); // its status changed: the names Ask resolves must say so
  if (restored.workspaceId) {
    const { restoreTermArchives, forgetArchiveRepair } = await import("./archive");
    // round 9 review: the term is back once the transaction commits, and a second Restore is refused (409), so a failed
    // file move must not answer an error: the next Files load (repairTermArchiveFolders, its hourly mark cleared) moves
    // what is left
    const ws = restored.workspaceId;
    await restoreTermArchives(ws, termId, restored.status as Exclude<TermStatus, "deleted">, restored.name).catch((err) => {
      forgetArchiveRepair(ws);
      console.error(`[restore] term ${termId}: the file move failed; the next Files load finishes it`, err);
    });
  }
  await touchNewestOnlyAdvisors(restored.workspaceId);
  return restored;
}

export async function saveMapping(user: User, termId: string, body: Record<string, unknown>): Promise<SavedMapping[]> {
  if (loneHalfIn(body)) bad(HALF_REFUSAL); // round 7: its name or a column it maps (a raw 500 before)
  const name = str(body.name, "name", 60).trim();
  const kind = oneOf(body.kind, "kind", FILE_KINDS);
  const mapping = mappingOf(body.mapping, "mapping");
  return adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(termRef(termId));
    assertWritable(liveTerm(snap));
    const saved: DocumentData[] = [...(snap.get("savedMappings") ?? [])];
    const entry = { name, kind, mapping, savedBy: user.email, savedAt: Timestamp.now() };
    const i = saved.findIndex((m) => m.name === name && m.kind === kind);
    if (i >= 0 && canonicalJson(saved[i].mapping) === canonicalJson(mapping)) return plain(saved) as SavedMapping[]; // no change
    if (i >= 0) saved[i] = entry;
    else if (saved.length >= 20) bad("A term can keep at most 20 saved mappings.");
    else saved.push(entry);
    await appendAudit(tx, actorOf(user), { type: "data.import", target: { termId }, details: { what: "mapping_saved", name, kind, replaced: i >= 0, fields: Object.keys(mapping).length } });
    tx.update(termRef(termId), { savedMappings: saved });
    audit(tx, termId, user, "mapping_saved", { meta: { name, kind } });
    return plain(saved) as SavedMapping[];
  });
}

// ---------- choices ("course A or course B": Erin picks; nothing is picked for her) ----------
const choiceItemsRef = (t: string) => termRef(t).collection("choices").doc("items");
const choiceDecisionsCol = (t: string) => termRef(t).collection("choice_decisions");
const choiceDocId = (itemId: string) => sha256Hex(itemId).slice(0, 32);

// 2026-11-20 (the build plan 3.1 and 5.1): the questions about the exemptions sheet sit next to the choices: the list
// the latest Convert sent in choices/sheet and Erin's answers in sheet_answers, one doc per question. A choices sync
// never touches them (it deletes the decisions whose item is gone, which would wipe per-student answers).
const sheetRef = (t: string) => termRef(t).collection("choices").doc("sheet");
const sheetAnswersCol = (t: string) => termRef(t).collection("sheet_answers");
const sheetDocId = (questionId: string) => sha256Hex(questionId).slice(0, 32);

function sheetStateOf(doc: DocumentSnapshot, answers: QuerySnapshot): SheetState {
  if (!doc.exists && answers.empty) return { ...EMPTY_SHEET };
  return {
    questions: (doc.get("questions") as SheetQuestion[] | undefined) ?? [],
    answers: answers.docs.map((d) => fromSnap<SheetAnswer>(d)).sort((a, b) => a.questionId.localeCompare(b.questionId)),
    lastSync: (plain(doc.get("lastSync") ?? null) as SheetState["lastSync"]) ?? null,
  };
}

/** The stored picks by item id, split by kind (choices.ts splitDecisions): the overrides and, 2026-11-21, the picks saved
 *  under the retired "which default" question. */
const storedDecisions = (snap: QuerySnapshot) =>
  splitDecisions(snap.docs.map((d) => fromSnap<ChoiceDecision>(d)).sort((a, b) => a.itemId.localeCompare(b.itemId)));

/** 2026-11-21 (the owner, "Stop applying them"): `decisions` holds the overrides only, the one list every page applies
 *  (applyChoices), so a pick saved under the retired "which default" question reaches no build, not even from a page
 *  loaded before this change; Upload shows those under `retired`. */
export async function getChoices(termId: string): Promise<ChoiceState> {
  const [items, decisions, sheet, answers] = await Promise.all([
    choiceItemsRef(termId).get(), choiceDecisionsCol(termId).get(), sheetRef(termId).get(), sheetAnswersCol(termId).get(),
  ]);
  const { live, retired } = storedDecisions(decisions);
  return {
    items: (items.get("items") as ChoiceItem[] | undefined) ?? [],
    decisions: live,
    retired,
    lastSync: (plain(items.get("lastSync") ?? null) as ChoiceState["lastSync"]) ?? null,
    origin: cleanOrigin(items.get("origin")),
    sheet: sheetStateOf(sheet, answers),
  };
}

/** The picks as getChoices reads them, inside a transaction (EGM review, 2026-11-11: the room-decision write works out
 *  the dataset a room check ran on again, picks included, with the term it compares: room-decisions-store.ts). The
 *  overrides only (2026-11-21), as getChoices answers them to the page. */
export async function getChoicesIn(tx: Transaction, termId: string): Promise<Pick<ChoiceState, "items" | "decisions" | "sheet">> {
  const [items, decisions, sheet, answers] = await Promise.all([
    tx.get(choiceItemsRef(termId)), tx.get(choiceDecisionsCol(termId)), tx.get(sheetRef(termId)), tx.get(sheetAnswersCol(termId)),
  ]);
  return {
    items: (items.get("items") as ChoiceItem[] | undefined) ?? [],
    decisions: storedDecisions(decisions).live,
    // 2026-11-20: the answers about the exemptions sheet change the dataset a build uses (and its Master seed)
    sheet: sheetStateOf(sheet, answers),
  };
}

/** Round 7 (review of PR 170): a lone half of a surrogate pair anywhere in a request, in a text or a key, at any depth.
 *  Firestore refuses one in a short text (under 40 UTF-16 units: a raw 500) and stores U+FFFD in place of one in a
 *  longer text, and an id with one names the document of the id with U+FFFD in its place (its sha256 reads the same
 *  UTF-8). So every route that stores a text the request sent, or names a document by one, refuses it in words before
 *  anything is read or written (round 8 adds a run, a dataset, a decision on a request, an advisor or staff row, a
 *  filed copy, the model key and an advisor's question, round 9 a program's recipients, program-recipients.ts;
 *  tests/live-emulator.test.mjs tries each). First, a text an app page cut by UTF-16 unit drops the one lone first half
 *  the cut may leave (withoutCutHalf: a tab opened before round 8 still cuts so). The error log's route stores no text
 *  as sent: its scrub drops a lone half from the message and, since round 9, from each stack line (error-log.ts). A route
 *  that only reads a text answers it as any text it does not know. Walked with a list, not by recursion, so a deeply
 *  nested request is no stack overflow. */
export function loneHalfIn(value: unknown): boolean {
  const todo: unknown[] = [value];
  while (todo.length) {
    const v = todo.pop();
    if (typeof v === "string") {
      if (hasLoneHalf(v)) return true;
    } else if (Array.isArray(v)) {
      for (const x of v) todo.push(x);
    } else if (v !== null && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (hasLoneHalf(k)) return true;
        todo.push(x);
      }
    }
  }
  return false;
}
/** Round 7: the words for a request that holds a lone half (loneHalfIn) where no older words apply: every route that
 *  stores a text the request sent, or names a document by one (a term's name, a run's label or warning, a mapping, a
 *  reason, a room, a student, a decision's note, a person's name or note, a filed copy's name, the model key), where
 *  Firestore refused a short one (a raw 500) and stored a longer one with U+FFFD in its place. */
export const HALF_REFUSAL = "This request holds half of a character (part of an emoji), so nothing was saved.";
/** Round 8: the same for a dataset, whose texts are the files' (a cell, a file or column name, a line of the check). */
export const FILES_HALF_REFUSAL = "These files hold half of a character (part of an emoji), so nothing was saved.";
/** `text` without the one lone first half it may end in: the app's own pages cut some texts by UTF-16 unit (Ask's
 *  reason at 300 or 500 units, its cited rows at 200) and can cut an emoji in two. Such a text is kept up to the emoji,
 *  as sheet-questions.ts cutText keeps one; any other lone half is refused (loneHalfIn). Round 8: the pages cut before a
 *  character now (choices.ts cutWhole), but a tab opened before the deploy runs the old page until it is reloaded, and
 *  the app makes no tab reload, so the drop stays. */
export const withoutCutHalf = (text: string): string => text.replace(/[\uD800-\uDBFF]$/, "");
/** Round 8 (review of PR 170): a list of texts an app page cut by UTF-16 unit (a build's warnings at WARNING_MAX_CHARS,
 *  a re-import's at 300, the convert's lines at 400, which a tab opened before round 8 still cuts so), each without the
 *  one lone first half it may end in (withoutCutHalf); an item that is not a text stays as it came. */
const withoutCutHalves = (list: unknown): unknown => (Array.isArray(list) ? list.map((x) => (typeof x === "string" ? withoutCutHalf(x) : x)) : list);
/** Round 7: a change's body as a write route reads it: the one lone first half each text the app's pages cut may end
 *  in dropped (withoutCutHalf: its `reason`, an Ask plan's `request`, its cited rows), then refused in words before
 *  anything is read or written when any lone half is left (loneHalfIn; in a short text Firestore refuses one, a raw
 *  500). Round 8: each cited row is then trimmed and cut to the 200 UTF-16 units every save keeps of it, before a
 *  character (cutWhole): edits.ts citationsOf cut it by unit, and kept half an emoji. Changes `body` in place and
 *  returns it. */
export function wellCut(body: Record<string, unknown>): Record<string, unknown> {
  if (typeof body.reason === "string") body.reason = withoutCutHalf(body.reason);
  const plan = body.plan;
  if (isObj(plan) && typeof plan.request === "string") plan.request = withoutCutHalf(plan.request);
  if (Array.isArray(body.citations)) body.citations = body.citations.map((c: unknown) => (typeof c === "string" ? cutWhole(withoutCutHalf(c).trim(), 200) : c));
  if (loneHalfIn(body)) bad(HALF_REFUSAL);
  return body;
}
/** The refusals of the choices route's actions for a request that holds a lone half (loneHalfIn): the words each
 *  already says for a list it can't read. */
const CHOICES_NOT_VALID = "choice items are not valid.";
const SHEET_NOT_VALID = "exemption sheet questions are not valid.";

/**
 * Replace the term's list of choices with what the latest Convert found (an empty list clears it, e.g. after a
 * five-table upload). Earlier overrides are kept by item id when the choice is still there and the pick still applies,
 * reopened (kept, but built as if nothing was picked) when their option lost its sections, and deleted when the choice
 * is gone. 2026-11-21: a pick saved under the retired "which default" question is kept while its choice is there
 * (Upload shows it as no longer applied), counted as `retired`, and deleted with its choice.
 */
export async function syncChoices(user: User, termId: string, body: Record<string, unknown>): Promise<ChoiceState> {
  if (loneHalfIn(body)) bad(CHOICES_NOT_VALID); // round 7: before anything is read or written (loneHalfIn)
  const items = cleanItems(body.items) ?? bad(CHOICES_NOT_VALID);
  const origin = cleanOrigin(body.origin); // "from 24 curriculum rows and 9 OR blocks", shown with the list
  await adminDb().runTransaction(async (tx) => {
    assertWritable(liveTerm(await tx.get(termRef(termId))));
    const existing = await tx.get(choiceDecisionsCol(termId));
    const sync = { kept: 0, dropped: 0, reopened: 0, retired: 0, at: new Date().toISOString() };
    const gone: DocumentReference[] = [];
    for (const d of existing.docs) {
      const dec = fromSnap<ChoiceDecision>(d);
      const item = items.find((i) => i.id === dec.itemId);
      if (!item) {
        sync.dropped++;
        gone.push(d.ref);
      } else if (!isOverride(dec)) sync.retired++;
      else if (decisionApplies(item, dec)) sync.kept++;
      else sync.reopened++;
    }
    // the chain, after every read and before any write (the Convert's list of choices is part of the import)
    await appendAudit(tx, actorOf(user), { type: "data.import", target: { termId }, details: { what: "choices_synced", count: items.length, kept: sync.kept, dropped: sync.dropped, reopened: sync.reopened, retired: sync.retired, origin } });
    for (const ref of gone) tx.delete(ref);
    tx.set(choiceItemsRef(termId), { items, origin, syncedBy: user.email, syncedAt: Timestamp.now(), lastSync: sync });
    audit(tx, termId, user, "choices_synced", { meta: { count: items.length, ...sync } });
  });
  return getChoices(termId);
}

/** Record overrides. `scope: "same"` = one pick applied to every listed item that has the same alternatives.
 *  2026-11-21 (the owner): each one is written with `override: true`, set here and never read from the request (only
 *  `itemId` and `pick` are), so a pick saved through this path applies and nothing else can make a stored pick apply.
 *  A pick saved under the retired "which default" question that it replaces is named in the record
 *  (`previousRetired`). */
export async function setChoices(user: User, termId: string, body: Record<string, unknown>): Promise<ChoiceState> {
  if (loneHalfIn(body)) bad(CHOICES_NOT_VALID); // round 7: before anything is read or written (loneHalfIn)
  const scope = oneOf(body.scope === undefined ? "item" : body.scope, "scope", ["item", "same"] as const);
  const picks = list(body.picks, "picks", MAX_CHOICE_ITEMS).map((x, i) => {
    const o = obj(x, `picks[${i}]`);
    return { itemId: str(o.itemId, "itemId", 120), pick: str(o.pick, "pick", 12) };
  });
  if (!picks.length) bad("Choose an option first.");
  await adminDb().runTransaction(async (tx) => {
    assertWritable(liveTerm(await tx.get(termRef(termId))));
    const items = ((await tx.get(choiceItemsRef(termId))).get("items") as ChoiceItem[] | undefined) ?? [];
    const writes = [];
    for (const { itemId, pick } of picks) {
      const item = items.find((i) => i.id === itemId) ?? bad("That choice is not in the latest Convert. Convert the files again.");
      if (!item.courses.includes(pick) && !isSpecialPick(pick)) bad(`${pick} is not one of the options for ${item.program}.`);
      if (pick === NEITHER && availableOptions(item).length) {
        bad(`${availableOptions(item).join(" / ")} has sections this term for ${item.program}; pick one, or "either".`);
      }
      const ref = choiceDecisionsCol(termId).doc(choiceDocId(itemId));
      writes.push({ item, pick, ref, prev: await tx.get(ref) });
    }
    // what each pick replaces: the stored pick, and whether it was saved under the retired question (never applied)
    const replaced = (prev: DocumentSnapshot) => ({
      previous: (prev.get("pick") as string | undefined) ?? null,
      ...(prev.exists && !isOverride(prev.data() as Pick<ChoiceDecision, "override">) ? { previousRetired: true } : {}),
    });
    // one chain entry per request (a "same" pick covers several items): the picks, small
    await appendAudit(tx, actorOf(user), {
      type: "schedule.choices_set",
      target: { termId },
      details: { scope, override: true, picks: writes.map((w) => ({ itemId: w.item.id, program: w.item.program, pick: w.pick, ...replaced(w.prev) })) },
    });
    for (const { item, pick, ref, prev } of writes) {
      tx.set(ref, {
        itemId: item.id,
        program: item.program,
        courses: item.courses,
        pick,
        decidedBy: user.email,
        decidedAt: Timestamp.now(),
        scope,
        override: true,
      });
      audit(tx, termId, user, "choice_set", {
        meta: { itemId: item.id, program: item.program, courses: item.courses, pick, scope, override: true, ...replaced(prev) },
      });
    }
  });
  return getChoices(termId);
}

/** Undo: the override goes and the choice is built as if nothing was picked: its first course for a cell of the
 *  curriculum (2026-11-20: nothing blocks Build; choices.ts choiceDefault for one found on the Conflict Sheets only). The undone
 *  pick stays in the audit log. 2026-11-21: the same call clears a pick saved under the retired "which default"
 *  question (Upload's "Clear the old picks"); it never applied, so nothing a build uses changes, and the record says
 *  so (`retired`). `retiredOnly: true` (that button) leaves an override alone, so one a colleague picked since the page
 *  loaded is never cleared with the old picks. */
export async function undoChoices(user: User, termId: string, body: Record<string, unknown>): Promise<ChoiceState> {
  // round 7: a pick's document is named by the sha256 of its item id's UTF-8, where a lone half reads as U+FFFD, so
  // such an id found the pick of a stored id with U+FFFD in its place, and the activity log's write then failed (a raw
  // 500): refused before anything is read or written (loneHalfIn)
  if (loneHalfIn(body)) bad(CHOICES_NOT_VALID);
  const ids = list(body.itemIds, "itemIds", MAX_CHOICE_ITEMS).map((x) => str(x, "itemId", 120));
  if (!ids.length) bad("Nothing to undo.");
  const retiredOnly = body.retiredOnly === undefined ? false : typeof body.retiredOnly === "boolean" ? body.retiredOnly : bad("retiredOnly must be true or false.");
  await adminDb().runTransaction(async (tx) => {
    assertWritable(liveTerm(await tx.get(termRef(termId))));
    const found = [];
    for (const id of ids) {
      const ref = choiceDecisionsCol(termId).doc(choiceDocId(id));
      found.push({ id, ref, snap: await tx.get(ref) });
    }
    const isOld = (snap: DocumentSnapshot) => !isOverride(snap.data() as Pick<ChoiceDecision, "override">);
    const undone = found.filter((f) => f.snap.exists && (!retiredOnly || isOld(f.snap)));
    if (!undone.length) return; // nothing stored for these ids (with retiredOnly, no old pick): nothing written, nothing logged
    const retiredMark = (snap: DocumentSnapshot) => (isOld(snap) ? { retired: true } : {});
    await appendAudit(tx, actorOf(user), {
      type: "schedule.choices_undone",
      target: { termId },
      details: { items: undone.map((f) => ({ itemId: f.id, program: f.snap.get("program") ?? null, pick: f.snap.get("pick") ?? null, ...retiredMark(f.snap) })) },
    });
    for (const { id, ref, snap } of undone) {
      tx.delete(ref);
      audit(tx, termId, user, "choice_undone", {
        meta: { itemId: id, program: snap.get("program"), courses: snap.get("courses"), pick: snap.get("pick"), ...retiredMark(snap) },
      });
    }
  });
  return getChoices(termId);
}

const SHEET_KINDS = ["unreadable", "disagree", "map"] as const;

/** How many questions about the exemptions sheet have no answer that applies. Build and Mark final are refused while
 *  this is above zero: checked once before the work, then again inside the write's transaction (`tx`, read before any
 *  write), so a question another tab saves in between, or while the transaction is retried, still refuses the write
 *  (review of PR 170). */
export async function pendingSheetCount(termId: string, tx?: Transaction): Promise<number> {
  const [sheet, answers] = tx
    ? [await tx.get(sheetRef(termId)), await tx.get(sheetAnswersCol(termId))]
    : await Promise.all([sheetRef(termId).get(), sheetAnswersCol(termId).get()]);
  const state = sheetStateOf(sheet, answers);
  return pendingSheet(state.questions, state.answers).length;
}

/** Build's refusal (createRun) while `n` questions about the exemptions sheet wait; the same words before and inside
 *  the transaction. */
const sheetBuildRefusal = (n: number) =>
  `${n} question${n === 1 ? " about the exemptions sheet needs" : "s about the exemptions sheet need"} you before building. Answer ${n === 1 ? "it" : "them"} on the Upload page first.`;
/** Mark final's (patchRun), the same way. */
const sheetFinalRefusal = (n: number) =>
  `${n} question${n === 1 ? "" : "s"} about the exemptions sheet still need${n === 1 ? "s" : ""} an answer on the Upload page; mark final after a build with every question answered.`;

/**
 * Replace the term's questions about the exemptions sheet with what the latest Convert found (and the Curriculum map
 * questions its check found). Earlier answers are kept by question id when the cells behind the question are the same
 * and the answer is still one of its options, reopened (kept, but asked again) when they changed, and deleted when the
 * question is gone. The cells' text is never stored (cleanSheetQuestions refuses it).
 */
export async function syncSheetQuestions(user: User, termId: string, body: Record<string, unknown>): Promise<ChoiceState> {
  if (Array.isArray(body.questions) && body.questions.length > MAX_SHEET_QUESTIONS) bad(TOO_MANY_SHEET_QUESTIONS);
  // round 7: a lone half in any text too (cleanSheetQuestions dropped one from a label, a cell's sheet or section, its
  // reason, the course it names, an option's label), before anything is read or written (loneHalfIn)
  if (loneHalfIn(body)) bad(SHEET_NOT_VALID);
  const sent = cleanSheetQuestions(body.questions) ?? bad(SHEET_NOT_VALID);
  // `kinds`: which kinds this sync replaces (the Convert sends the cell questions, the check sends the Curriculum map
  // questions); the stored questions of the other kinds stay as they are. All three when it is not given.
  const kinds = body.kinds === undefined ? SHEET_KINDS : list(body.kinds, "kinds", 3).map((k) => oneOf(k, "kind", SHEET_KINDS));
  if (sent.some((q) => !kinds.includes(q.kind))) bad("exemption sheet questions are not valid.");
  await adminDb().runTransaction(async (tx) => {
    assertWritable(liveTerm(await tx.get(termRef(termId))));
    const stored = ((await tx.get(sheetRef(termId))).get("questions") as SheetQuestion[] | undefined) ?? [];
    const questions = [...stored.filter((q) => !kinds.includes(q.kind)), ...sent];
    if (questions.length > MAX_SHEET_QUESTIONS) bad(TOO_MANY_SHEET_QUESTIONS);
    // 2026-11-22 (review of PR 170): the list is one document, which holds at most 1 MiB, and two requests under the
    // 1 MB request cap can add up to more. Refused before any write, so the stored list and the answers stay as they are
    const tooLarge = sheetTooLarge(questions, kinds);
    if (tooLarge) bad(tooLarge);
    const existing = await tx.get(sheetAnswersCol(termId));
    const sync = { kept: 0, reopened: 0, dropped: 0, at: new Date().toISOString() };
    const gone: DocumentReference[] = [];
    for (const d of existing.docs) {
      const a = fromSnap<SheetAnswer>(d);
      const q = questions.find((x) => x.id === a.questionId);
      if (!q) {
        sync.dropped++;
        gone.push(d.ref);
      } else if (answerApplies(q, a)) sync.kept++;
      else sync.reopened++;
    }
    // the chain, after every read and before any write (the Convert's questions are part of the import)
    await appendAudit(tx, actorOf(user), { type: "data.import", target: { termId }, details: { what: "sheet_questions_synced", kinds: [...kinds], count: questions.length, kept: sync.kept, reopened: sync.reopened, dropped: sync.dropped } });
    for (const ref of gone) tx.delete(ref);
    tx.set(sheetRef(termId), { questions, syncedBy: user.email, syncedAt: Timestamp.now(), lastSync: sync });
    audit(tx, termId, user, "sheet_questions_synced", { meta: { count: questions.length, ...sync } });
  });
  return getChoices(termId);
}

/** Record Erin's answers. `scope: "same"` marks a bulk answer ("Treat all 12 as not on the sheet"): still her pick,
 *  one per question, audited as one request. */
export async function setSheetAnswers(user: User, termId: string, body: Record<string, unknown>): Promise<ChoiceState> {
  if (loneHalfIn(body)) bad(SHEET_NOT_VALID); // round 7: in any field, before anything is read or written (loneHalfIn)
  const scope = oneOf(body.scope === undefined ? "item" : body.scope, "scope", ["item", "same"] as const);
  const picks = list(body.answers, "answers", MAX_SHEET_QUESTIONS).map((x, i) => {
    const o = obj(x, `answers[${i}]`);
    return { questionId: str(o.questionId, "questionId", 160), answer: str(o.answer, "answer", 40) };
  });
  if (!picks.length) bad("Choose an answer first.");
  // round 6 (review of PR 170): an id with a lone half of a surrogate pair is never a stored question's (the sync
  // refuses one), and Firestore refuses to store it: refused in the sync's words, before anything is read or written
  if (picks.some((p) => hasLoneHalf(p.questionId))) bad("exemption sheet questions are not valid.");
  await adminDb().runTransaction(async (tx) => {
    assertWritable(liveTerm(await tx.get(termRef(termId))));
    const questions = ((await tx.get(sheetRef(termId))).get("questions") as SheetQuestion[] | undefined) ?? [];
    const writes = [];
    for (const { questionId, answer } of picks) {
      const q = questions.find((x) => x.id === questionId) ?? bad("That question is not in the latest Convert. Convert the files again.");
      if (!q.options.some((o) => o.id === answer)) bad("That answer is not one of the choices for this question.");
      const ref = sheetAnswersCol(termId).doc(sheetDocId(questionId));
      writes.push({ q, answer, ref, prev: await tx.get(ref) });
    }
    // one chain entry per request (a bulk answer covers several questions)
    await appendAudit(tx, actorOf(user), {
      type: "schedule.sheet_answers_set",
      target: { termId },
      details: { scope, answers: writes.map((w) => ({ questionId: w.q.id, kind: w.q.kind, answer: w.answer, previous: w.prev.get("answer") ?? null })) },
    });
    for (const { q, answer, ref, prev } of writes) {
      tx.set(ref, { questionId: q.id, kind: q.kind, fingerprint: q.fingerprint, answer, decidedBy: user.email, decidedAt: Timestamp.now(), scope });
      audit(tx, termId, user, "sheet_answer_set", { meta: { questionId: q.id, kind: q.kind, answer, scope, previous: prev.get("answer") ?? null } });
    }
  });
  return getChoices(termId);
}

/** Undo: the question goes back to "needs you" (and Build is blocked again). The undone answer stays in the audit log. */
export async function undoSheetAnswers(user: User, termId: string, body: Record<string, unknown>): Promise<ChoiceState> {
  if (loneHalfIn(body)) bad(SHEET_NOT_VALID); // round 7: in any field, before anything is read or written (loneHalfIn)
  const ids = list(body.questionIds, "questionIds", MAX_SHEET_QUESTIONS).map((x) => str(x, "questionId", 160));
  if (!ids.length) bad("Nothing to undo.");
  // round 6 (review of PR 170): an answer's document is named by the sha256 of its id's UTF-8, where a lone half of a
  // surrogate pair reads as U+FFFD, so such an id could find the answer of a stored id with U+FFFD in its place, and
  // the activity log's write then failed (a raw 500). Refused in the sync's words, before anything is read or written
  if (ids.some(hasLoneHalf)) bad("exemption sheet questions are not valid.");
  await adminDb().runTransaction(async (tx) => {
    assertWritable(liveTerm(await tx.get(termRef(termId))));
    const found = [];
    for (const id of ids) {
      const ref = sheetAnswersCol(termId).doc(sheetDocId(id));
      found.push({ id, ref, snap: await tx.get(ref) });
    }
    const undone = found.filter((f) => f.snap.exists);
    if (!undone.length) return; // nothing stored for these ids: nothing written, nothing logged
    await appendAudit(tx, actorOf(user), {
      type: "schedule.sheet_answers_undone",
      target: { termId },
      details: { answers: undone.map((f) => ({ questionId: f.id, kind: f.snap.get("kind") ?? null, answer: f.snap.get("answer") ?? null })) },
    });
    for (const { id, ref, snap } of undone) {
      tx.delete(ref);
      audit(tx, termId, user, "sheet_answer_undone", { meta: { questionId: id, kind: snap.get("kind"), answer: snap.get("answer") } });
    }
  });
  return getChoices(termId);
}

// ---------- datasets ----------
export async function listDatasets(termId: string): Promise<DatasetMeta[]> {
  const snap = await termRef(termId)
    .collection("datasets")
    .orderBy("uploadedAt", "desc")
    .select("importReport", "inputs", "uploadedBy", "uploadedAt", "derived", "baseDatasetId", "sourceUploadId")
    .get();
  return snap.docs.map((d) => fromSnap<DatasetMeta>(d));
}

/** 2026-11-06 (the Builder's live QA, Set B): the Master sheet's section cells one dataset keeps (Set B reads ~3,709;
 *  a row per student and course, so a school five times that size still fits). */
export const MASTER_SEED_MAX = 20_000;
/** The dataset document's field for the gzipped seed (`blob` holds the tables the same way). */
const SEED_FIELD = "seed";
/** `CreateDataset.masterSeed`: a list of [andrewId, course, sectionKey] rows, each three short texts; null when the
 *  body has none. Refused with a 400 otherwise, like the rest of the body. */
function checkMasterSeed(v: unknown): ScheduleRow[] | null {
  if (v === undefined || v === null) return null;
  return list(v, "masterSeed", MASTER_SEED_MAX).map((r, i): ScheduleRow => {
    if (!Array.isArray(r) || r.length !== 3) return bad(`masterSeed[${i}] must be [andrewId, course, sectionKey].`);
    return [str(r[0], `masterSeed[${i}] andrewId`, 40), str(r[1], `masterSeed[${i}] course`, 40), str(r[2], `masterSeed[${i}] sectionKey`, 60)];
  });
}

async function loadDataset(termId: string, id: string): Promise<Dataset | null> {
  const hit = cache().datasets.get(`${termId}/${id}`);
  if (hit) return hit.dataset;
  const snap = await datasetRef(termId, id).get();
  if (!snap.exists) return null;
  const full = datasetOf(snap);
  cache().datasets.set(`${termId}/${id}`, full);
  return full.dataset;
}

/** The dataset document read back: its meta, its tables and the Master seed stored with it (2026-11-06; absent on an
 *  upload from before it and when the convert read no section cells). The two gzipped fields are left out of the meta. */
function datasetOf(snap: DocumentSnapshot): DatasetFull {
  const seed: Uint8Array | undefined = snap.get(SEED_FIELD);
  return {
    ...fromSnap<DatasetMeta>(snap, ["blob", SEED_FIELD]),
    dataset: withLegacyMeetingRooms(ungz<Dataset>(snap.get("blob"))),
    ...(seed ? { masterSeed: ungz<ScheduleRow[]>(seed) } : {}),
  };
}

/** Content-addressed, so cached once read (a refetch after a live update reads no dataset). */
export async function getDataset(termId: string, id: string): Promise<DatasetFull> {
  const key = `${termId}/${checkId(id, "dataset id")}`;
  const hit = cache().datasets.get(key);
  if (hit) return hit;
  const snap = must(await datasetRef(termId, id).get(), "Dataset");
  const full = datasetOf(snap);
  cache().datasets.set(key, full);
  return full;
}

/** Latest files when a term names them: missing (404) is "no files"; any other read error fails closed. */
export async function datasetIfPresent(termId: string, id: string | null | undefined): Promise<DatasetFull | null> {
  if (!id) return null;
  try {
    return await getDataset(termId, id);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return null;
    throw e;
  }
}

/** Content-addressed: never overwrites (created: false when the same dataset was uploaded before). */
export async function createDataset(user: User, term: Term, body: Record<string, unknown>) {
  // round 8 (review of PR 170): a line of the convert the page cut at 400 UTF-16 units (upload-state.ts
  // convertReportIssues; a tab opened before round 8 still cuts it so) may end in half an emoji, kept up to it; any
  // other lone half of a surrogate pair anywhere in the request, a cell of the files too, is refused in words before
  // anything is read or written (in a line of the import report, a file or column name, a program's addresses or a
  // room on file it was a raw 500, and in a long one U+FFFD was stored in its place)
  const sent = body.importReport;
  if (isObj(sent) && Array.isArray(sent.warnings)) {
    sent.warnings = sent.warnings.map((w: unknown) => (isObj(w) && typeof w.message === "string" ? { ...w, message: withoutCutHalf(w.message) } : w));
  }
  if (loneHalfIn(body)) bad(FILES_HALF_REFUSAL);
  gateReal(term);
  const dataset = checkDataset(body.dataset);
  const ids = [...dataset.students.map((s) => s.andrewId), ...Object.keys(dataset.exemptions)];
  gateIds(term, ids);
  // Synthetic terms take generated data only: a real past-year sheet must not be stored under a SYNTHETIC label.
  // (Only here: runs and versions already require the dataset's students, and older seeded datasets stay usable.)
  if (term.dataMode === "synthetic" && !ids.every((id) => SYNTH_ID_RE.test(id))) {
    throw new HttpError(
      403,
      "This term is Synthetic demo data: only generated IDs (x + 8 hex, or test001-style) are allowed. For real Andrew IDs create a new term.",
    );
  }
  const report = obj(body.importReport, "importReport");
  const importReport = { errors: issues(report.errors, "importReport.errors"), warnings: issues(report.warnings, "importReport.warnings") };
  const inputs = checkInputs(body.inputs);
  // A derived dataset (the latest one plus Erin's course picks, built just before a run) is stored for the run but
  // never becomes the term's latest: the next build must start from the checked files, not from earlier picks.
  const derived = body.derived === true;
  if (!derived && dataset.exemptionApprovalIds) bad("Approval revisions belong to a derived build dataset.");
  // round 8 (G01): a derived dataset names the dataset it was built from, so createRun can tell "derived from the
  // latest" from "built from an older upload"; it must be a dataset of this term
  const baseDatasetId = derived && body.baseDatasetId !== undefined && body.baseDatasetId !== null ? checkId(body.baseDatasetId, "baseDatasetId") : null;
  // a page from before round 8 posts a derived dataset with no base: it could build on a replaced upload, so it is
  // told to reload (round 8 code review)
  if (derived && !baseDatasetId) bad("This page is older than the server. Reload it, then build again.");
  const baseSnap = baseDatasetId ? await datasetRef(term.id, baseDatasetId).get() : null;
  if (baseDatasetId && !baseSnap?.exists) bad("Unknown baseDatasetId.");
  // 2026-11-06 (the Builder's live QA, Set B): the Master sheet's section cells are stored with the checked dataset, so
  // a first build from the Build page or the Dashboard locks them too (before, they lived in the Upload page's memory
  // and only its own Build schedule applied them). A derived dataset (the picks written in, built just before a run)
  // takes its base's seed as stored when the body brings none, so the build that follows it still seeds.
  // PR #139 LOW 1: a derived dataset copies its base's Master seed; a client `masterSeed` is ignored (the derived
  // id does not include it, so a posted seed would otherwise overwrite the base's letters on the same id).
  const masterSeed = derived ? null : checkMasterSeed(body.masterSeed);
  const seedBlob: Uint8Array | null = masterSeed?.length ? gz(masterSeed) : derived ? (baseSnap?.get(SEED_FIELD) ?? null) : null;

  // a derived dataset's id names its base too: the same tables derived from another upload are another dataset, so
  // the stored base always says which upload it came from (otherwise a later upload whose tables plus the picks
  // matched an earlier derived dataset kept the old base, and every build was refused as stale: round 8 code review)
  // PR #131 review (Codex): the Master seed is part of the dataset's identity when one is posted, so a corrected section
  // letter with the same tables is a new dataset (and saved) instead of the old id with the old letters locked; a
  // dataset posted without a seed keeps its old id, so stored terms and the "same dataset again" answer are unchanged
  const id = derived
    ? sha256Hex(canonicalJson({ derivedFrom: baseDatasetId, dataset })).slice(0, 32)
    : masterSeed?.length
      ? sha256Hex(canonicalJson({ dataset, masterSeed })).slice(0, 32)
      : datasetIdOf(dataset);
  const blob = gz(dataset);
  const pick = <K extends keyof InputMeta>(k: K) => Object.fromEntries(Object.entries(inputs).map(([kind, m]) => [kind, m[k]]));
  // 2026-11-05 (the owner's upload lifecycle rule): when the dataset's rooms came from a Room capacity workbook in this
  // convert (the body names the file), they become the workspace's rooms on file (workspaces/{w}.roomSheet), so every
  // later term converts and builds with them without the file. Rooms reused from the rooms on file (no `roomSheet` in
  // the body) leave the store alone, so a removal on the Rooms page is never undone by a save.
  const roomSheetFile = body.roomSheet === undefined || body.roomSheet === null ? null : str(obj(body.roomSheet, "roomSheet").filename, "roomSheet.filename", 200);
  const collapsedRooms = !derived && roomSheetFile && dataset.rooms?.length ? roomSheetRooms(dataset.rooms) : [];
  const roomsOnFile = collapsedRooms.length ? collapsedRooms : null;
  // One transaction that re-reads the term: the route's requireTerm ran before the body arrived, and the term may
  // have been finalized, archived or deleted since.
  return adminDb().runTransaction(async (tx) => {
    const t = liveTerm(await tx.get(termRef(term.id)));
    assertWritable(t);
    const created = !(await tx.get(datasetRef(term.id, id))).exists;
    // PR #139 follow-up (a): the tab uses termSeatsSheet (files + this term's sheet + foreign-only rooms), never more
    // seats than occupancy allows. The workspace is read for every non-derived upload, including the same-dataset
    // early return, so a reused id still answers the seats the Rooms tab should show.
    const wsRef = adminDb().collection("workspaces").doc(t.workspaceId);
    const wsSnap = !derived ? await tx.get(wsRef) : null;
    const answered = (made: boolean, sheet: ReturnType<typeof roomSheetOf>) => ({
      datasetId: id,
      created: made,
      ...(!derived ? { termSheet: termSeatsSheet(dataset, sheet, t.id) } : {}),
    });
    if (!created && (derived || t.latestDatasetId === id)) return answered(created, roomSheetOf(wsSnap?.get("roomSheet"))); // the same dataset again: no change
    // the live terms too, so a new Room capacity workbook bumps each term's seats counter in this commit. All reads
    // before the chain's own write (Firestore refuses a read after a write).
    const roomsStore = roomsOnFile && wsSnap?.exists ? await import("./rooms-store") : null;
    const live = roomsStore ? await roomsStore.liveTermsOf(tx, t.workspaceId) : [];
    await appendAudit(tx, actorOf(user), {
      type: "data.import",
      target: { termId: term.id },
      details: {
        what: "dataset_uploaded",
        datasetId: id,
        created,
        derived,
        files: pick("filename"),
        rows: pick("rows"),
        students: dataset.students.length,
        sections: dataset.sections.length,
        programs: dataset.programs.map((p) => p.name),
        errors: importReport.errors.length,
        warnings: importReport.warnings.length,
        ...(masterSeed?.length ? { masterSeedRows: masterSeed.length } : {}),
        ...(roomsOnFile ? { roomsOnFile: roomsOnFile.length, roomSheetFile } : {}),
      },
    });
    if (created) {
      tx.create(datasetRef(term.id, id), {
        blob,
        ...(seedBlob ? { [SEED_FIELD]: seedBlob } : {}),
        importReport,
        inputs,
        derived,
        ...(baseDatasetId ? { baseDatasetId } : {}),
        ...(baseSnap?.get("sourceUploadId") ? { sourceUploadId: baseSnap.get("sourceUploadId") } : {}),
        uploadedBy: user.email,
        uploadedAt: Timestamp.now(),
      });
    }
    if (!derived) tx.update(termRef(term.id), { latestDatasetId: id, programs: dataset.programs, programsInScope: [] });
    let sheetNow = roomSheetOf(wsSnap?.get("roomSheet"));
    if (roomsOnFile && wsSnap?.exists) {
      const roomSheet: RoomSheet = { rooms: roomsOnFile, filename: roomSheetFile!, termId: t.id, termName: t.name, datasetId: id, uploadedBy: user.email, uploadedAt: new Date().toISOString() };
      tx.update(wsRef, { roomSheet });
      roomsStore?.seatsChanged(tx, live);
      sheetNow = roomSheet;
    } else if (!derived) {
      // latestDatasetId changed (a reuse, a dataset without rooms): open tabs re-read this term's file seats
      liveBump(tx, t.id, { seats: true, programs: termProgramCodes(t) });
    }
    audit(tx, term.id, user, "dataset_uploaded", {
      meta: {
        datasetId: id,
        created,
        derived,
        files: pick("filename"),
        rows: pick("rows"),
        mappingNames: pick("mappingName"),
        droppedColumns: pick("droppedColumns"),
        ...(roomsOnFile ? { roomsOnFile: roomsOnFile.length, roomSheetFile } : {}),
      },
    });
    return answered(created, sheetNow);
  });
}

// ---------- runs ----------
export async function listRuns(termId: string): Promise<Run[]> {
  const snap = await termRef(termId).collection("runs").orderBy("number", "desc").limit(200).get();
  return snap.docs.map((s) => toRun(s, { fireLimit: false }));
}

export async function getRun(termId: string, runId: string): Promise<Run> {
  const run = toRun(must(await runRef(termId, checkId(runId, "run id")).get(), "Run"));
  cache().runFacts.set(`${termId}/${runId}`, { datasetId: run.datasetId, number: run.number, test: run.status === "test" });
  return run;
}

// 2026-11-09: the engine's room flags on a run (scheduler/room_moves.py RoomFlag as_dict, camelCase): counts, times and
// room names only, bounded like the warnings that say them in words
const ROOM_FLAGS_MAX = 2000;
const minuteOf = (v: unknown, name: string) => {
  const n = num(v, name);
  return Number.isInteger(n) && n >= 0 && n <= 24 * 60 ? n : bad(`${name} must be a minute of the day.`);
};
const wholeOf = (v: unknown, name: string) => {
  const n = num(v, name);
  return Number.isInteger(n) && n >= 0 && n <= 1_000_000 ? n : bad(`${name} must be a whole number.`);
};
const roomWith = (v: unknown, name: string) =>
  list(v, name, 50).map((x, i) => {
    const w = obj(x, `${name}[${i}]`);
    return { section: str(w.section, `${name}[${i}].section`, 60), students: wholeOf(w.students, `${name}[${i}].students`) };
  });
const roomMoment = (r: Record<string, unknown>, name: string) => ({
  days: str(r.days, `${name}.days`, 7),
  start: minuteOf(r.start, `${name}.start`),
  end: minuteOf(r.end, `${name}.end`),
  mini: oneOf(r.mini, `${name}.mini`, MINIS),
});
function checkRoomFlags(v: unknown): RoomFlag[] {
  return list(v, "roomFlags", ROOM_FLAGS_MAX).map((x, i) => {
    const n = `roomFlags[${i}]`;
    const r = obj(x, n);
    return {
      room: str(r.room, `${n}.room`, 80),
      ...roomMoment(r, n),
      students: wholeOf(r.students, `${n}.students`),
      seats: wholeOf(r.seats, `${n}.seats`),
      seatsNeeded: wholeOf(r.seatsNeeded, `${n}.seatsNeeded`),
      with: roomWith(r.with ?? [], `${n}.with`),
      why: str(r.why, `${n}.why`, WARNING_MAX_CHARS),
    };
  });
}

/** EGM review (2026-11-11): the fire limit's students on an engine run (engine.py FireOut.as_dict, camelCase), every one
 *  (the warning line names a few; the run keeps them all), each checked against the run's own rows: a transferred
 *  student is locked at the section named, a student left out is one of its needs-attention rows. 400 otherwise.
 *  Codex review (#144): one record per student and course (the engine keeps one, where they ended), so the list is
 *  bounded by the run's own rows, never by a fixed count below what a supported build can displace. */
export function checkFireLimit(v: unknown, dataset: Dataset, assignments: readonly Assignment[], unplaced: readonly Unplaced[]): FireOut[] {
  const students = new Set(dataset.students.map((st) => st.andrewId));
  const keys = new Set(dataset.sections.map((x) => `${x.course} ${x.section}`));
  const lockedAt = new Set(assignments.filter((a) => a[3]).map((a) => `${pairKey(a[0], a[1])}|${a[2]}`));
  const left = new Set(unplaced.map((u) => pairKey(u[0], u[1])));
  const seen = new Set<string>();
  return list(v, "fireLimit", Math.max(1, assignments.length + unplaced.length)).map((x, i) => {
    const n = `fireLimit[${i}]`;
    const r = obj(x, n);
    const andrewId = str(r.andrewId, `${n}.andrewId`, 40);
    const course = str(r.course, `${n}.course`, 20);
    if (seen.has(pairKey(andrewId, course))) bad(`${n} lists ${andrewId} in ${course} a second time; send one record per student and course.`);
    seen.add(pairKey(andrewId, course));
    const section = (k: unknown, name: string) => {
      const key = str(k, name, 60);
      return keys.has(key) && key.startsWith(`${course} `) ? key : bad(`${name} must be a section of ${course} in this run's dataset.`);
    };
    const from = section(r.from, `${n}.from`);
    const to = r.to === null || r.to === undefined ? null : section(r.to, `${n}.to`);
    if (!students.has(andrewId)) bad(`${n}.andrewId is not a student of this run's dataset.`);
    if (to !== null ? !lockedAt.has(`${pairKey(andrewId, course)}|${to}`) : !left.has(pairKey(andrewId, course))) {
      bad(`${n} doesn't match this run's rows: ${andrewId} must be ${to ? `locked in ${to}` : `in needs attention for ${course}`}.`);
    }
    const flag = (f: unknown, name: string) => (f === undefined ? false : typeof f === "boolean" ? f : bad(`${name} must be true or false.`));
    return {
      andrewId,
      course,
      from,
      to,
      room: str(r.room, `${n}.room`, 80),
      seats: wholeOf(r.seats, `${n}.seats`),
      ...roomMoment(r, n),
      avoidIf: flag(r.avoidIf, `${n}.avoidIf`),
      friday: flag(r.friday, `${n}.friday`),
      instead: r.instead === undefined || r.instead === null ? null : str(r.instead, `${n}.instead`, 20),
    };
  });
}

/** PR 4b-1: a build named a room decision the term no longer holds as the build read it (revoked, or replaced). */
export const ROOM_DECISION_GONE = "A room decision this build used was revoked or changed while it ran. Build again.";

export async function createRun(user: User, term: Term, body: Record<string, unknown>): Promise<{ run: Run; version: Version }> {
  // round 8 (review of PR 170): a warning the page cut by UTF-16 unit (the build's at WARNING_MAX_CHARS, a re-import's
  // at 300; the acknowledged ones are the convert's lines, cut at 400) may end in half an emoji, kept up to it; any
  // other lone half of a surrogate pair, in any text, is refused in words before anything is read or written (a label,
  // a warning, a setting or a file name with one was a raw 500, and a long one was stored with U+FFFD in its place)
  if (body.warnings !== undefined) body.warnings = withoutCutHalves(body.warnings);
  if (body.acknowledgedWarnings !== undefined) body.acknowledgedWarnings = withoutCutHalves(body.acknowledgedWarnings);
  if (loneHalfIn(body)) bad(HALF_REFUSAL);
  gateReal(term);
  const kind = oneOf(body.kind, "kind", ["engine", "reimport", "baseline"] as const);
  const status = body.status === undefined ? "draft" : oneOf(body.status, "status", ["draft", "test"] as const);
  const datasetId = checkId(body.datasetId, "datasetId");
  const settings = checkSettings(body.settings);
  const programs = strList(body.programs, "programs", 50, 40);
  const label = optStr(body.label, "label", 80) ?? "";
  if (body.baseRunId === undefined) bad("baseRunId is required (null for the first run).");
  const baseRunId = body.baseRunId === null ? null : checkId(body.baseRunId, "baseRunId");
  const source = body.source === undefined || body.source === null ? null : checkRef(body.source, "source");
  const clientSummary = checkSummary(body.summary);
  const timingMs = body.timingMs === undefined || body.timingMs === null ? null : num(body.timingMs, "timingMs");
  // round 10 (L1): the engine reached its time limit in this stage (null: it finished); kept on the run, in the chain
  // and in the activity row, so a less balanced build (or one with requests left) says why
  const stoppedEarly =
    body.stoppedEarly === undefined || body.stoppedEarly === null ? null : oneOf(body.stoppedEarly, "stoppedEarly", ["place", "second_pass", "improve", "balance"] as const);
  // 2026-11-06 (the Builder's live QA): a run's warning is a whole sentence the page shows as written; the engine's
  // room-seat and no-seat lines run to a few thousand characters, and a 300-character cut chopped them mid-word
  const warnings = body.warnings === undefined ? [] : strList(body.warnings, "warnings", 5000, WARNING_MAX_CHARS);
  const acknowledgedWarnings = body.acknowledgedWarnings === undefined ? [] : strList(body.acknowledgedWarnings, "acknowledgedWarnings", 5000, WARNING_MAX_CHARS);
  // round 8: a first build that kept the Master sheet's section letters as locked placements says how many (counts only)
  let seededFromMaster: { kept: number; unknown: number; notInDataset: number } | null = null;
  if (body.seededFromMaster !== undefined && body.seededFromMaster !== null) {
    if (baseRunId !== null) bad("seededFromMaster belongs to a first build only.");
    const sm = obj(body.seededFromMaster, "seededFromMaster");
    const count = (v: unknown, name: string) => {
      const n = num(v, name);
      return Number.isInteger(n) && n >= 0 && n <= 1_000_000 ? n : bad(`${name} must be a whole number of rows.`);
    };
    seededFromMaster = { kept: count(sm.kept, "seededFromMaster.kept"), unknown: count(sm.unknown, "seededFromMaster.unknown"), notInDataset: count(sm.notInDataset, "seededFromMaster.notInDataset") };
  }
  // 2026-11-09 (the owner's room rule): the rooms the engine left past their seats, kept on the run as data so a page
  // or an export can list them without reading the warning wording (review finding); an engine run's only. PR 4b-1:
  // a `roomMoves` in the body is never read: a run's legacy allowance (run-rooms.ts, on a restore) must never be
  // something a browser sent. `roomDecisions`: the ids of the term's decisions the engine applied; the run records the
  // term's own copy of each (read again in the transaction)
  if (kind !== "engine" && (body.roomFlags !== undefined || body.roomDecisions !== undefined || body.fireLimit !== undefined)) {
    bad("roomFlags, roomDecisions and fireLimit belong to an engine run.");
  }
  const roomFlags = body.roomFlags === undefined ? [] : checkRoomFlags(body.roomFlags);
  const decisionIds = body.roomDecisions === undefined ? [] : strList(body.roomDecisions, "roomDecisions", ROOM_DECISIONS_MAX, 200);
  let reimport: { filename: string; applied: number; rejected: number } | null = null;
  if (kind !== "engine" || body.reimport !== undefined) {
    const r = obj(body.reimport, "reimport");
    reimport = { filename: str(r.filename, "reimport.filename", 255), applied: num(r.applied, "reimport.applied"), rejected: num(r.rejected, "reimport.rejected") };
  }

  if (kind === "engine") {
    // 2026-11-20 (the owner): an either-or cell with no office pick takes the first course by default, so an undecided
    // choice no longer blocks a build (no "which default" question). A question about the exemptions sheet still does.
    // 2026-11-20 (the build plan 3.1 and 5.1): the build uses an unclear exemptions cell only once Erin answered. Read
    // again inside the transaction below
    const asked = await pendingSheetCount(term.id);
    if (asked) conflict(sheetBuildRefusal(asked));
  }
  const dataset = (await loadDataset(term.id, datasetId)) ?? bad("Unknown datasetId.");
  // PR #139 LOW 1: empty programs means every student is covered; a named program must be one of the dataset's.
  const knownPrograms = new Set(dataset.programs.map((p) => p.name));
  const unknownProgram = programs.find((p) => !knownPrograms.has(p));
  if (unknownProgram) bad(`This dataset has no program ${unknownProgram}.`);
  // round 8 (G01): a build runs on the term's latest upload, or on a dataset derived from it (the latest plus the
  // course picks, build-choices.ts). An older upload, or a dataset derived from one, means another tab saved a newer
  // workbook since this page loaded. Checked again inside the transaction against the live term. (A derived dataset
  // from before round 8 names no base: it passes, as it did.)
  const datasetMeta = kind === "engine" ? await getDataset(term.id, datasetId) : null;
  // 2026-11-09 (lock-origin.ts): which locked rows are the Master sheet's own, worked out here from the seed stored with
  // the dataset (never from the page): an engine run's locked rows at the section the seed names. A reimport or a
  // baseline is a sheet of its own; its locks are "reimport".
  const freshEnough = (latest: string | null) => {
    if (!datasetMeta || !latest || datasetId === latest) return true;
    const meta = datasetMeta as DatasetMeta & { derived?: boolean; baseDatasetId?: string };
    return meta.derived === true && (meta.baseDatasetId === undefined || meta.baseDatasetId === latest); // no base: an old doc
  };
  if (!freshEnough(term.latestDatasetId)) conflict(STALE_DATASET);
  // A baseline run is a record of a schedule that already happened (a past year's Master sheet): its clashes are kept
  // and counted (serverSummary.hardConflicts), shown and never created, and it is never "practice" (no exemptions file
  // was involved). An engine or reimport run never carries a Monday-to-Thursday clash (the Builder's decision 1,
  // 2026-11-05): checkAssignments refuses one whatever the body says. The old `allowConflicts` flag (the Build
  // dialog's "Save anyway") is no longer read.
  const assignments = checkAssignments(body.assignments, dataset, term, kind === "baseline");
  if (seededFromMaster && seededFromMaster.kept > assignments.filter((a) => a[3]).length) bad("seededFromMaster.kept is more than the locked rows of this run.");
  const masterRows = datasetMeta ? masterLockedRows(assignments, datasetMeta.masterSeed) : [];
  const unplaced = checkUnplaced(body.unplaced, dataset, term);
  const fireLimit = body.fireLimit === undefined ? [] : checkFireLimit(body.fireLimit, dataset, assignments, unplaced);
  const summary = serverSummary(clientSummary, dataset, assignments, unplaced);
  const practice = kind === "baseline" ? false : Object.keys(dataset.exemptions).length === 0;
  let counts: DiffCounts = { changed: 0, added: assignments.length, removed: 0 };
  let sourceOrigins: Record<string, string> | null = null;
  let sourceRows: Assignment[] = [];
  // 2026-11-20 (the owner; room-keep.ts): the room-confirm marker of the version the run is built from (the source,
  // else the head below), read with that version: the rows saved with a room confirm a build keeps past the room
  let againstMap: Record<string, string> | null = null;
  if (source) {
    const src = await versionRef(term.id, source.runId, source.versionId).get();
    if (!src.exists) bad("Unknown source version.");
    sourceRows = ungz<Assignment[]>(src.get("assignments"));
    counts = diffCounts(sourceRows, assignments);
    sourceOrigins = src.get("lockOrigins") ?? null;
    againstMap = src.get("roomConfirmedAt") ?? null;
  }
  // the first version's origins: a lock a rebuild kept where its source version had it keeps that origin; any other
  // lock that is not the Master sheet's is the rebuild's (or the reimport's) own
  const lockOrigins = nextLockOrigins(sourceRows, assignments, sourceOrigins, masterLocksOf(masterRows), kind === "engine" ? "rebuild" : "reimport");
  // EGM review (2026-11-11): a row the fire limit transferred is locked in its new section by the fire limit, not by a
  // rebuild (checkFireLimit matched it to a locked row of this run)
  for (const f of fireLimit) if (f.to && lockOrigins[pairKey(f.andrewId, f.course)]) lockOrigins[pairKey(f.andrewId, f.course)] = "fire";
  // 2026-11-09 (the owner's rule; review finding): a reimport is an edited sheet applied over its source version, so
  // what it adds to a room is held to the room's seats like any save: a moment past its seats that the reimport grows
  // relative to the source is refused (400 over_room). Without a source it is read against the term's head version
  // (the base the page rendered), else against nothing. 2026-11-10 (PR 2): a build is held to the room as well (one
  // room gate for every run kind; below), and a reimport never newly places a student into a course they are exempt
  // from. A baseline is a record of a past year, kept as it was, like its clashes: the one kind this gate skips.
  let against = sourceRows;
  // PR #154 follow-up: the rows a room gate compares against (a moment past its seats is refused only when this run
  // grows it), checked again inside the transaction with the seats in effect at the commit
  let roomGate: { against: readonly Assignment[]; what: "re-import" | "build" } | null = null;
  if (kind !== "baseline" && !source && baseRunId) {
    const headRun = await runRef(term.id, baseRunId).get();
    const hv = headRun.exists ? await versionRef(term.id, baseRunId, headRun.get("headVersionId")).get() : null;
    against = hv?.exists ? ungz<Assignment[]>(hv.get("assignments")) : [];
    againstMap = hv?.exists ? (hv.get("roomConfirmedAt") ?? null) : null;
  }
  // the first version's marker: a row still locked where `against` had it keeps its entry (a confirmed lock stays
  // protected across rebuilds while it stays put); a build confirms nothing, so it adds none
  const roomConfirmedAt = nextRoomConfirmed(against, assignments, againstMap, []);
  if (kind === "reimport") {
    // the dataset it names is held to the term's rooms first, as an engine run's is (PR 2 review): a derived dataset
    // saved with a room's seats raised would otherwise let the reimport's rows past the room
    await checkRunRooms(term, datasetId, dataset, term.latestDatasetId);
    // PR #139 LOW 3: occupancy uses the seats in effect now (a Rooms lowering after the dataset was stored)
    const seated = await withSeatsNow(term, dataset);
    const rooms = roomPushes(sectionGroupLoads(seated.sections, against), sectionGroupLoads(seated.sections, assignments), seated.sections);
    if (rooms.length) throw new HttpError(400, overRoomMessage(rooms, "re-import"), "over_room");
    roomGate = { against, what: "re-import" };
    // only the pairs the reimport adds (saveExempt): a Master row the source already had in an exempt course stays
    const exempt = saveExempt(dataset, against, assignments);
    if (exempt.length) bad(exempt[0].detail + (exempt.length > 1 ? ` (${exempt.length - 1} more row${exempt.length === 2 ? "" : "s"} in this re-import are exempt too.)` : ""));
    // 2026-11-20: and never newly places a student in a second course of one either-or set (the engine's re-import
    // preview refuses the same rows: webapi.op_reimport)
    const two = saveSecondAlternative(dataset, against, assignments);
    if (two.length) throw secondAlternativeRefusal(two, "re-import");
  }
  // 2026-11-10 (PR 2; review finding 5): an engine run is saved from what the browser sends, rows and room-moved
  // dataset alike, so the server holds it to the rooms itself: the dataset to the term's rooms first (checkRunRooms),
  // then a room moment the build fills past its seats is refused unless it was already that full (the baseline below).
  // PR 4b-1: the run's record of the decisions it was built on, from the term's own copy (never the browser's): every id
  // sent must be a saved decision, and the room gate accepts a changed room only from one of them. Checked again
  // against the term inside the transaction below (a decision revoked or changed meanwhile: build again)
  const saved = roomDecisionsOf(term.roomDecisions);
  const roomDecisions = [...new Set(decisionIds)].map((id) => saved[id] ?? conflict(ROOM_DECISION_GONE));
  // 2026-11-20 (the owner's decisions; build plan 8.2): past a room's seats a build keeps ONLY the Master sheet's own
  // placements and rows a person saved with that room confirmed (room-keep.ts; engine.py step 7: the fire limit moves
  // every other locked row out of such a room, or leaves it for a person). The ROOM baseline of an engine run is prior
  // enrollment plus those rows, read from stored data only, never from the page: a row of a student the build covers
  // counts when the run has it LOCKED at the section the dataset's stored Master seed names (masterRows) or the section
  // the room-confirm marker of the version it was built from names (`againstMap`: the source, else the head;
  // protectedRowIds, the same rule as the engine's room_keep.protected_pairs). A row of a student OUTSIDE the build's
  // programs counts when `against` has it at that section, locked or not, or it is a Master row (the engine never moves
  // those). A room moment those rows already fill past its seats is accepted and shown as OVER ROOM. A moment the run
  // fills past its seats beyond them is refused: a refusal means the page sent something the engine did not build (a
  // hand or rebuild lock kept in a full room the fire limit would have moved). A row merely sent as locked is not a
  // kept row.
  if (kind === "engine") {
    await checkRunRooms(term, datasetId, dataset, term.latestDatasetId, { decisions: roomDecisions });
    const rowId = (a: readonly string[] | Assignment) => `${pairKey(a[0], a[1])}|${a[2]}`;
    const inScope = new Set(programs);
    const program = new Map(dataset.students.map((st) => [st.andrewId, st.program]));
    const covered = (aid: string) => inScope.size === 0 || inScope.has(program.get(aid) ?? "");
    const kept = new Set(against.map(rowId));
    const master = new Set(masterRows.map(rowId));
    const protectedIds = protectedRowIds(assignments, datasetMeta?.masterSeed, againstMap);
    const baseline = assignments.filter((a) => (covered(a[0]) ? a[3] && (master.has(rowId(a)) || protectedIds.has(rowId(a))) : kept.has(rowId(a)) || (a[3] && master.has(rowId(a)))));
    const rooms = roomPushes(sectionGroupLoads(dataset.sections, baseline), sectionGroupLoads(dataset.sections, assignments), dataset.sections);
    if (rooms.length) throw new HttpError(400, overRoomMessage(rooms, "build"), "over_room");
    roomGate = { against: baseline, what: "build" };
    // 2026-11-20: the same kept rows are the only ones allowed in a class the build does not use, a Z section or (with
    // the TBA answer "no") a class with no set time (section-kind.ts rowsBuildMayNotAdd; the engine's own check is
    // webapi.rows_the_build_may_not_add). The build's effective answer is include only on an explicit true; false or
    // missing (an old or non-UI client that sent no answer) excludes, so a TBA row with no answer is refused. No read
    const unfillable = rowsBuildMayNotAdd(dataset.sections, assignments, new Set(baseline.map(rowId)), settings.placeTba === true);
    if (unfillable.length) bad(unfillableMessage(unfillable[0]));
  }

  const out = await adminDb().runTransaction(async (tx) => {
    const t = liveTerm(await tx.get(termRef(term.id)));
    assertWritable(t);
    if (t.headRunId !== baseRunId) conflict(STALE);
    if (!freshEnough(t.latestDatasetId)) conflict(STALE_DATASET);
    // 2026-11-20 (review): the TBA answer is the term's, so a build must run with the answer the term has saved at
    // this commit; a run sent with another one is refused. The run's effective answer is include only on an explicit
    // true; false or missing (no answer on the wire) excludes. A term that saved no accepts a no-answer build (they
    // agree); a term that saved yes refuses one. A term that has not answered accepts what the page sent (it saves the
    // answer before it builds)
    const workspace = kind === "engine" ? await tx.get(adminDb().collection("workspaces").doc(t.workspaceId)) : undefined;
    if (kind === "engine") {
      const saved = tbaAnswerOf(t);
      if (saved !== undefined && (settings.placeTba === true) !== saved) conflict(TBA_ANSWER_CHANGED);
      // 2026-11-20 (the build plan 4): the same for the preferences setting (missing reads as off), from the term
      // snapshot read above: no new read, before any write
      if ((settings.usePreferences === true) !== preferencesSettingOf(t)) conflict(PREFERENCES_CHANGED);
      // 2026-11-20 (review): and the exempt answers per (program, cell) the run's dataset was built with
      // (datasetForBuild writes the term's whole cleaned map on it, none when the term has none), from the same snapshot
      const [personal, approved] = await tx.getAll(personalExemptionAnswersRef(t.id, user.uid), personalApprovedExemptionsRef(t.workspaceId, user.uid));
      const approvals = approvedExemptionRulesOf(approved.get("approvedExemptionRules"));
      const upload = t.latestDatasetId ? await loadDataset(t.id, t.latestDatasetId) : null;
      const expected = exemptionRulesForDataset(upload ?? dataset, personal.get("exemptRules") as Term["exemptRules"], approvals);
      if (expected.conflicts.size && cellsNeedingExemptRule(upload ?? dataset, programs, expected.rules).some((cell) => expected.conflicts.has(cell.key))) {
        conflict(EXEMPT_RULE_CONFLICT);
      }
      if (!sameExemptRules(dataset.exemptRules, expected.rules) ||
          canonicalJson(dataset.exemptionApprovalIds ?? {}) !== canonicalJson(expected.pins)) conflict(EXEMPT_RULES_CHANGED);
      // 2026-11-22 (review of PR 170): the questions about the exemptions sheet again, read here before any write: one
      // another tab saved after the check above (or while this transaction was retried) refuses the build the same way
      const askedNow = await pendingSheetCount(term.id, tx);
      if (askedNow) conflict(sheetBuildRefusal(askedNow));
    }
    // PR 4b-1: the record is the term's decisions as they are at this commit (one revoked or changed since the build
    // read them would let the run keep a room nobody decided)
    const decided = roomDecisionsOf(t.roomDecisions);
    if (roomDecisions.some((d) => JSON.stringify(decided[d.id] ?? null) !== JSON.stringify(d))) conflict(ROOM_DECISION_GONE);
    if (source && source.runId === baseRunId) {
      // built from the head run: an edit made to it since would be silently dropped
      const src = toRun(must(await tx.get(runRef(term.id, source.runId)), "Run"));
      if (src.headVersionId !== source.versionId) conflict(STALE);
    }
    // PR #154 follow-up (review finding 8): the room gate again with the seats in effect at this commit (a saved
    // override, else this term's file/sheet seats; read in the transaction, before any write). The uploaded dataset of
    // an engine run is never derived, so checkRunRooms skips it: a cap lowered after the page read the Rooms page is
    // held here, and a lowering that lands while this runs makes Firestore retry it.
    // 2026-11-20: the rooms a build leaves past their seats (its kept rows and prior enrollment; nothing else passes
    // the gate), with the seats at this commit, each "<room label> <students>/<seats>". Recorded as `overRoomKept`,
    // never as `overRoomConfirmed`: nobody confirmed these, Mark final asks. This attempt's own (the callback may
    // run again).
    let overRoomKept: { overRoomKept?: string[]; overRoomCount?: number } = {};
    if (roomGate) {
      const seated = (await seatsNowInTx(tx, t, workspace))(dataset);
      if (seated !== dataset) {
        const rooms = roomPushes(sectionGroupLoads(seated.sections, roomGate.against), sectionGroupLoads(seated.sections, assignments), seated.sections);
        if (rooms.length) throw new HttpError(400, overRoomMessage(rooms, roomGate.what), "over_room");
      }
      if (kind === "engine") {
        const over = overRoomRecord(overMaxEvents(seated.sections, assignments, seated.recordsMax).filter((e): e is RoomOverEvent => e.kind === "room"));
        if (over.overRoomConfirmed) overRoomKept = { overRoomKept: over.overRoomConfirmed, ...(over.overRoomCount ? { overRoomCount: over.overRoomCount } : {}) };
      }
    }
    const number = t.runCounter + 1;
    const rRef = termRef(term.id).collection("runs").doc();
    const vRef = rRef.collection("versions").doc();
    const now = Timestamp.now();
    // the chain (round 6 §3.1): a new run and the term's head change, after the reads, before the writes
    await appendAudit(tx, actorOf(user), {
      type: "schedule.run_created",
      target: { termId: term.id, runId: rRef.id, versionId: vRef.id },
      details: {
        kind,
        status,
        number,
        datasetId,
        programs,
        practice,
        label,
        source,
        baseRunId,
        headRunId: { before: t.headRunId, after: rRef.id },
        // the chain takes whole numbers only (R6-98): the engine's mean mini imbalance is a decimal, so it goes in as
        // text, and the build time is rounded to the millisecond
        summary: Object.fromEntries(Object.entries(summary).map(([k, v]) => [k, typeof v === "number" && !Number.isSafeInteger(v) ? String(v) : v])),
        diffCounts: counts,
        reimport,
        timingMs: timingMs === null ? null : Math.round(timingMs),
        stoppedEarly,
        warnings: warnings.length,
        acknowledgedWarnings: acknowledgedWarnings.length,
        ...overRoomKept,
      },
    });
    const version = {
      number: 1,
      parentVersionId: null,
      kind: (kind === "engine" ? "engine" : "reimport") as VersionKind,
      actor: user.email,
      createdAt: now,
      reason: "",
      summary,
      diffCounts: counts,
      change: null,
      fromVersionId: null,
      undoTargetId: null,
      ...(Object.keys(lockOrigins).length ? { lockOrigins } : {}),
      ...(Object.keys(roomConfirmedAt).length ? { roomConfirmedAt } : {}),
    };
    const run = {
      number,
      kind,
      status,
      datasetId,
      settings,
      programs,
      practice,
      label,
      createdBy: user.email,
      createdAt: now,
      timingMs,
      stoppedEarly,
      summary,
      warnings,
      ...(seededFromMaster ? { seededFromMaster } : {}),
      ...(roomFlags.length ? { roomFlags } : {}),
      ...(roomDecisions.length ? { roomDecisions } : {}),
      headVersionId: vRef.id,
      versionCounter: 1,
      source,
      finalizedBy: null,
      finalizedAt: null,
    };
    tx.create(rRef, {
      ...run,
      ...(masterRows.length ? { [MASTER_LOCKS_FIELD]: gz(masterRows) } : {}),
      ...(fireLimit.length ? { [FIRE_LIMIT_FIELD]: gz(fireLimit) } : {}),
    });
    tx.create(vRef, { ...version, assignments: gz(assignments), unplaced: gz(unplaced) });
    // 2026-11-05 (Set B QA): every output the browser will file for this run is on record as "filing pending" from
    // the moment the run exists (archive.ts; the filing of each deletes it), so a tab closed mid-filing leaves gaps
    // on record, never silence. The same rule as the browser's job list (archive-naming.ts expectedRunOutputs).
    expectRunFilings(tx, {
      workspaceId: term.workspaceId,
      termId: term.id,
      runId: rRef.id,
      versionId: vRef.id,
      year: term.year,
      final: false,
      outputs: expectedRunOutputs(programs, dataset.programs.map((p) => p.name)),
      createdBy: user.email,
      now,
    });
    tx.update(termRef(term.id), { headRunId: rRef.id, runCounter: number });
    liveBump(tx, term.id, { headRunId: rRef.id, headVersionId: vRef.id, programs: [...termProgramCodes(t), ...dataset.students.map((st) => st.program)] });
    audit(tx, term.id, user, "run_created", {
      runId: rRef.id,
      versionId: vRef.id,
      meta: {
        kind,
        number,
        programs,
        practice,
        timingMs,
        stoppedEarly,
        acknowledgedWarnings,
        source,
        diffCounts: counts, // server-computed; `reimport` counts are as the browser reported them
        reimport,
        ...overRoomKept,
      },
    });
    return {
      run: { id: rRef.id, ...(plain(run) as object), ...(fireLimit.length ? { fireLimit } : {}) } as Run,
      version: { id: vRef.id, ...(plain(version) as object) } as Version,
    };
  });
  // round 10 review: a term's first build (the transaction held headRunId === null) can make it the newest term a
  // "newest term only" advisor sees (newestEligible needs a build), so their open tabs wake now, not in 5 minutes
  if (baseRunId === null) await touchNewestOnlyAdvisors(term.workspaceId);
  return out;
}

/**
 * Admin / super admin: take a run back from final. The term opens again, the run is a draft, and its exports carry
 * DRAFT headers and no FINAL label in Files until it is marked final again. The route checks the role.
 */
async function unfinalizeRun(user: User, termId: string, runId: string): Promise<Run> {
  let workspaceId: string | null = null;
  const out = await adminDb().runTransaction(async (tx) => {
    const termSnap = await tx.get(termRef(termId));
    const term = liveTerm(termSnap);
    workspaceId = term.workspaceId;
    if (term.status === "archived") conflict("This term is archived; it can't be changed.");
    const run = toRun(must(await tx.get(runRef(termId, runId)), "Run"));
    if (run.status !== "final") conflict("This run isn't final.");
    const update = { status: "draft", finalizedBy: null, finalizedAt: null };
    const termUpdate: Record<string, unknown> = {};
    if (term.status === "final") termUpdate.status = "open";
    if (termSnap.get("finalRunId") === runId || termSnap.get("finalRunId") === undefined) termUpdate.finalRunId = null;
    // 2026-11-05: the FINAL copies still to be filed are no copies of a draft run (archive.ts); nothing is expected
    // (read with the other reads, deleted after the chain append)
    const stale = await readRunFilings(tx, term.workspaceId, termId, runId);
    await appendAudit(tx, actorOf(user), {
      type: "schedule.unfinalized",
      target: { termId, runId, versionId: run.headVersionId },
      details: { number: run.number, wasFinalizedBy: run.finalizedBy, wasFinalizedAt: run.finalizedAt, termReopened: term.status === "final" },
    });
    for (const ref of stale) tx.delete(ref);
    tx.update(runRef(termId, runId), update);
    if (Object.keys(termUpdate).length) tx.update(termRef(termId), termUpdate);
    liveBump(tx, termId, { programs: termProgramCodes(term) }); // DRAFT again: every program's view says so
    audit(tx, termId, user, "run_unfinalized", {
      runId,
      versionId: run.headVersionId,
      meta: { number: run.number, wasFinalizedBy: run.finalizedBy, wasFinalizedAt: run.finalizedAt },
    });
    return { ...run, ...update } as Run;
  });
  // round 10 (A8): the term leaves the open homes of advisors who saw it only because it was final
  await touchNewestOnlyAdvisors(workspaceId);
  return out;
}

/** How many rooms a finalize records by name (`overRoomConfirmed`), and how many characters they may add up to; past
 *  either, `overRoomCount` says how many there were. The chain replaces details over 8,000 characters with a
 *  truncation note, which would lose the record (and the run number with it); a label may be 300 characters long. */
const OVER_ROOM_RECORD_MAX = 50;
const OVER_ROOM_RECORD_CHARS = 6000;
/** The record of the rooms accepted past their seats (a finalize, and since 2026-11-20 a person's confirmed save):
 *  each by its roomAcceptKey, in the order given, while both bounds hold; `overRoomCount` whenever fewer than all were
 *  recorded by name. Nothing when no room is over. */
export function overRoomRecord(rooms: readonly Pick<RoomOverEvent, "key" | "load" | "capacity">[]): { overRoomConfirmed?: string[]; overRoomCount?: number } {
  if (!rooms.length) return {};
  const named: string[] = [];
  let chars = 0;
  for (const e of rooms) {
    const key = roomAcceptKey(e);
    if (named.length >= OVER_ROOM_RECORD_MAX || chars + key.length > OVER_ROOM_RECORD_CHARS) break;
    named.push(key);
    chars += key.length;
  }
  return { overRoomConfirmed: named, ...(named.length < rooms.length ? { overRoomCount: rooms.length } : {}) };
}

export async function patchRun(user: User, termId: string, runId: string, body: Record<string, unknown>): Promise<Run> {
  checkId(runId, "run id");
  if (loneHalfIn(body)) bad(HALF_REFUSAL); // round 7: its label (a raw 500 before)
  if (body.status === "draft") return unfinalizeRun(user, termId, runId);
  const label = body.label === undefined ? null : str(body.label, "label", 80, 0);
  const finalize = body.status !== undefined;
  if (finalize && body.status !== "final") bad('status can only be "final" (or "draft", by an admin, to undo it).');
  // 2026-11-19 (build plan 8.2): the rooms the person was shown past their seats and accepted, each by its label and
  // the numbers shown ("HBH 1202 · 90-777 A1 50/45", over-max.ts roomAcceptKey), in their own field (never
  // confirmOverCapacity). Read only for Mark final; `true`, a string, a number or a bare label confirms nothing.
  const confirmedRooms = finalize ? confirmedRoomsOf(body.confirmOverRoom) : new Set<string>();
  // 2026-11-20 (the build plan 3.6): the students in two courses of one requirement the person was shown and accepted,
  // each "aid|90-711+90-777" (validator.ts secondAlternativePairs). A confirm, never a block.
  const confirmedTwo = finalize ? confirmedPairsOf(body.confirmSecondAlternative) : new Set<string>();
  const baseVersionId = finalize ? checkId(body.baseVersionId, "baseVersionId") : null;
  if (label === null && !finalize) bad("Nothing to change.");
  let finalPrograms: string[] = [];
  // PR 4a.1: the version being frozen and its dataset, for the room check inside the transaction (a built run only)
  let roomCheck: { dataset: Dataset; assignments: Assignment[] } | null = null;
  // the students in two courses of one requirement in the version being frozen (pure: worked out before the transaction)
  let two: ReturnType<typeof secondAlternativePairs> = [];
  if (finalize) {
    // The gate the Exports page shows, enforced here: no time conflict and no missing required course in the version
    // being frozen (covers versions stored before checkAssignments refused clashes). The transaction below re-checks
    // that baseVersionId is still the head, so what was checked is what becomes final.
    // A baseline run (a past year's schedule stored from the Master sheet) is a record of what happened: its clashes,
    // missing courses and open choices are reported, not fixed, so this gate does not apply; the STALE, head, test and
    // practice checks below still do.
    const run = await getRun(termId, runId);
    // 2026-11-05: the programs the FINAL batch of files covers (archive.ts expectRunFilings below); one cached read
    finalPrograms = ((await loadDataset(termId, run.datasetId)) ?? notFound("Dataset")).programs.map((p) => p.name);
    if (run.kind !== "baseline") {
      const v = must(await versionRef(termId, runId, baseVersionId!).get(), "Version");
      const ds = (await loadDataset(termId, run.datasetId)) ?? notFound("Dataset");
      const a = ungz<Assignment[]>(v.get("assignments"));
      const refusal = finalRefusal(finalCheck(ds, run.programs, a, ungz<Unplaced[]>(v.get("unplaced")), toVersion(v).confirmedRequirementDrops));
      if (refusal) conflict(refusal);
      roomCheck = { dataset: ds, assignments: a };
      two = secondAlternativePairs(ds, a);
      // 2026-11-20 (the owner): an either-or cell with no office pick takes the first course by default, so an undecided
      // choice no longer blocks Mark final. A question about the exemptions sheet still does (read again inside the
      // transaction below)
      const asked = await pendingSheetCount(termId);
      if (asked) conflict(sheetFinalRefusal(asked));
    }
  }

  let workspaceId: string | null = null;
  const out = await adminDb().runTransaction(async (tx) => {
    const termSnap = await tx.get(termRef(termId));
    const tNow = liveTerm(termSnap);
    assertWritable(tNow);
    workspaceId = tNow.workspaceId;
    const run = toRun(must(await tx.get(runRef(termId, runId)), "Run"));
    const previousFinal = typeof termSnap.get("finalRunId") === "string" && termSnap.get("finalRunId") !== runId ? (termSnap.get("finalRunId") as string) : null;
    const previous = previousFinal ? await tx.get(runRef(termId, previousFinal)) : null;
    const update: Record<string, unknown> = {};
    const events: AuditInput[] = [];
    const demote = finalize && !!previous?.exists && previous.get("status") === "final";
    // the rooms accepted past their seats with their numbers ("HBH 1202 · 90-777 A1 50/45"); empty when none is over
    let overRoom: { overRoomConfirmed?: string[]; overRoomCount?: number } = {};
    if (finalize) {
      if (run.practice) conflict("A practice run can't be marked final.");
      if (run.status === "test") conflict("A test run can't be marked final.");
      if (run.headVersionId !== baseVersionId) conflict(STALE);
      if (termSnap.get("headRunId") !== runId) {
        conflict("This run was replaced by a newer one. Open the current run to mark it final.");
      }
      // 2026-11-22 (review of PR 170): the questions about the exemptions sheet again, read in this transaction before
      // any write: one another tab saved after the check above (or while this was retried) refuses it the same way
      if (run.kind !== "baseline") {
        const askedNow = await pendingSheetCount(termId, tx);
        if (askedNow) conflict(sheetFinalRefusal(askedNow));
      }
      // 2026-11-19 (build plan 8.2: the office can approve an overage; the system shows the amount): a room past its
      // seats at any moment is a question, not a refusal. Mark final goes through only when every such room is named
      // in confirmOverRoom by its label and its numbers at this commit (roomAcceptKey), so what is accepted is the
      // amount the person was shown: a room lowered again meanwhile is asked about again. Else 400 over_room with
      // `pushed` naming every one the same way (a hard over_room refusal, as on a save, has no `pushed`). The seats are the Rooms page's now, read in this transaction before any write
      // (a lowering that lands meanwhile makes it retry), as every save reads them, so the rooms and numbers recorded
      // are the ones at the commit. A stored schedule (baseline) is recorded as it was: never asked, nothing recorded.
      if (roomCheck) {
        const seats = await seatsNowInTx(tx, tNow);
        const ds = seats(roomCheck.dataset);
        const rooms = overMaxEvents(ds.sections, roomCheck.assignments, ds.recordsMax).filter((e): e is RoomOverEvent => e.kind === "room");
        if (rooms.some((e) => !confirmedRooms.has(roomAcceptKey(e)))) throw new HttpError(400, overRoomFinalQuestion(rooms), "over_room", rooms.map(roomAcceptKey));
        overRoom = overRoomRecord(rooms);
      }
      // 2026-11-20 (the build plan 3.6): students already in two courses of one requirement are a question, after the
      // rooms': Mark final goes through once every one is named in confirmSecondAlternative (never a block)
      if (two.some((p) => !confirmedTwo.has(p.key))) throw new HttpError(400, secondAlternativeFinalQuestion(two), "second_alternative", two.map((p) => p.key));
      const twoRecord = two.length ? { secondAlternativeConfirmed: two.slice(0, 50).map((p) => p.key), secondAlternativeCount: two.length } : {};
      Object.assign(update, { status: "final", finalizedBy: user.email, finalizedAt: Timestamp.now() });
      events.push({ type: "schedule.finalized", target: { termId, runId, versionId: baseVersionId! }, details: { number: run.number, replaced: demote ? previousFinal : null, ...overRoom, ...twoRecord } });
    }
    if (label !== null && label !== run.label) {
      update.label = label;
      events.push({ type: "schedule.label", target: { termId, runId }, details: { before: run.label, after: label } });
    } else if (!finalize) bad("Nothing to change: the run already has that label.");
    // 2026-11-05: Mark final re-files every output as FINAL (the Export page's archiveRunInBackground): the draft
    // batch's pending records make way for the FINAL batch's (archive.ts), read before any write, deleted after
    const stale = finalize ? await readRunFilings(tx, workspaceId, termId, runId) : [];
    // the chain: every read is done; one append carries both events of a finalize-and-label call
    await appendAudit(tx, actorOf(user), events);
    if (finalize) {
      for (const ref of stale) tx.delete(ref);
      expectRunFilings(tx, {
        workspaceId,
        termId,
        runId,
        versionId: baseVersionId!,
        year: Number(termSnap.get("year")) || 0,
        final: true,
        outputs: expectedRunOutputs(run.programs, finalPrograms),
        createdBy: user.email,
        now: Timestamp.now(),
      });
      // Only one FINAL per term: the previous one (a draft was started from it) goes back to draft, audited.
      if (demote) {
        tx.update(previous!.ref, { status: "draft", finalizedBy: null, finalizedAt: null });
        audit(tx, termId, user, "run_unfinalized", {
          runId: previousFinal,
          versionId: previous!.get("headVersionId") ?? null,
          meta: { number: previous!.get("number"), replacedBy: runId, replacedByNumber: run.number },
        });
      }
      tx.update(termRef(termId), { status: "final", finalRunId: runId });
      liveBump(tx, termId, { programs: termProgramCodes(liveTerm(termSnap)) }); // FINAL: every program's view says so
      audit(tx, termId, user, "run_finalized", {
        runId,
        versionId: baseVersionId,
        meta: { number: run.number, versionId: baseVersionId, replaced: previousFinal, ...overRoom },
      });
    }
    if (update.label !== undefined) audit(tx, termId, user, "run_labelled", { runId, meta: { label } });
    if (Object.keys(update).length) tx.update(runRef(termId, runId), update);
    return { ...run, ...(plain(update) as object) } as Run;
  });
  // round 10 (A8): after the commit, the open tabs of advisors who see every final term wake and pick the term up
  if (finalize) await touchNewestOnlyAdvisors(workspaceId);
  return out;
}

/** History: a new run R′ whose v1 copies R's head. R is untouched. On a final term this is "start a new draft from
 *  the FINAL run": the term opens again, the FINAL run stays final until the draft is marked final in its place.
 *  Round 10 (V3): `fromVersionId` (one of R's versions, else 400) copies that version instead of the head, like a git
 *  branch from an older commit; the chain and the audit row name it, its number and whether it was the head. */
export async function restoreRun(user: User, term: Term, runId: string, body: Record<string, unknown>) {
  gateReal(term);
  checkId(runId, "run id");
  if (loneHalfIn(body)) bad(HALF_REFUSAL); // round 7: its reason (a raw 500 before)
  if (body.baseRunId === undefined) bad("baseRunId is required.");
  const baseRunId = body.baseRunId === null ? null : checkId(body.baseRunId, "baseRunId");
  const reason = optStr(body.reason, "reason", 500) ?? "";
  const fromVersionId = body.fromVersionId === undefined || body.fromVersionId === null ? null : checkId(body.fromVersionId, "fromVersionId");
  // 2026-11-20: the rooms the person confirmed past their seats, each by its label and the numbers shown (roomPushKey).
  // Read once, here: the transaction callback may run again and only reads it.
  const confirmedRooms = confirmedRoomsOf(body.confirmOverRoom);

  return adminDb().runTransaction(async (tx) => {
    const t = liveTerm(await tx.get(termRef(term.id)));
    if (t.status === "archived") conflict("This term is archived; it can't be changed.");
    if (t.headRunId !== baseRunId) conflict(STALE);
    const rSnap = must(await tx.get(runRef(term.id, runId)), "Run");
    const r = toRun(rSnap);
    // round 10 (V3): the version asked for, read under R itself, so one of another run is never found
    const head = await tx.get(versionRef(term.id, runId, fromVersionId ?? r.headVersionId));
    if (!head.exists) return fromVersionId ? bad("fromVersionId must be a version of this run.") : notFound("Version");
    const fromHead = head.id === r.headVersionId;
    const fromNumber = head.get("number") as number;
    // the FINAL schedule is the final run's head; an older version of it is not
    const fromFinal = r.status === "final" && fromHead;
    const restoredDs = await loadDataset(term.id, r.datasetId); // cached (immutable): for the live counters
    let overRoom: ReturnType<typeof overRoomRecord> = {}; // this attempt's own (the callback may run again)
    // 2026-11-20 (the owner; room-keep.ts): the restored rows' room-confirm marker. A row put back locked where the
    // restored version had it keeps that version's entry; a row the term's head had locked at the same section keeps
    // the head's; the rooms this restore confirms mark the locked rows it puts there. This attempt's own
    const restoredRows = ungz<Assignment[]>(head.get("assignments"));
    const back = { assignments: restoredRows, map: head.get("roomConfirmedAt") as Record<string, string> | undefined };
    let roomConfirmedAt = nextRoomConfirmed([], restoredRows, null, [], back);
    // 2026-11-09: what the restored rows add to a room relative to the term's current head is held to the room's seats,
    // read with the restored run's sections. 2026-11-10 (PR 2): every run alike, one built with the old "Allow seats
    // over the max" switch too. 2026-11-20: a room the restore grows past its seats is a question, not a refusal: the
    // restore is saved once `confirmOverRoom` names every such room with the numbers at this commit, and the record
    // says which. Its dataset is held to the term's rooms first, as a new run's is (checkRunRooms): no confirm raises
    // a room's seats.
    // PR 4b-1: held to its own record of decisions, and (a run saved between 2026-11-09 and PR 4b-1) to the room moves
    // the engine made on its own then: the legacy allowance, on a restore only (createRun never stores them now)
    // 2026-11-19 (review of #141, LOW 1): the workspace (saved capacities, sheet) is read once, for both checks below
    const workspace = restoredDs ? await tx.get(adminDb().collection("workspaces").doc(t.workspaceId)) : undefined;
    if (restoredDs) {
      await checkRunRooms(t, r.datasetId, restoredDs, null, { decisions: r.roomDecisions ?? [], legacyMoves: r.roomMoves ?? [], restore: true }, { tx, workspace });
    }
    // the occupancy check runs on every restore (checkRunRooms leaves the rooms held now to it): against the head's
    // rows, or against nothing when the term has no head version
    if (restoredDs) {
      const headRun = baseRunId === null ? null : baseRunId === runId ? rSnap : await tx.get(runRef(term.id, baseRunId));
      const headVersion = headRun?.exists ? await tx.get(versionRef(term.id, baseRunId!, headRun.get("headVersionId"))) : null;
      const against = headVersion?.exists ? ungz<Assignment[]>(headVersion.get("assignments")) : [];
      const at = (await seatsNowInTx(tx, t, workspace))(restoredDs);
      const rooms = roomPushes(sectionGroupLoads(at.sections, against), sectionGroupLoads(at.sections, restoredRows), at.sections);
      if (rooms.some((x) => !confirmedRooms.has(roomPushKey(x)))) throw roomQuestion(rooms, "restore");
      overRoom = roomPushRecord(rooms);
      roomConfirmedAt = nextRoomConfirmed(against, restoredRows, headVersion?.exists ? headVersion.get("roomConfirmedAt") : null, rooms, back);
    }
    const number = t.runCounter + 1;
    const rRef = termRef(term.id).collection("runs").doc();
    const vRef = rRef.collection("versions").doc();
    const now = Timestamp.now();
    const summary = head.get("summary");
    await appendAudit(tx, actorOf(user), {
      type: "schedule.restore",
      target: { termId: term.id, runId: rRef.id, versionId: vRef.id },
      details: { scope: "run", number, fromRunId: runId, fromVersionId: head.id, fromVersionNumber: fromNumber, fromHead, fromFinal, reopenedTerm: t.status === "final", headRunId: { before: t.headRunId, after: rRef.id }, reason, ...overRoom },
    });
    const run = {
      number,
      kind: "restore",
      status: "draft",
      datasetId: r.datasetId,
      settings: r.settings,
      programs: r.programs,
      practice: r.practice,
      label: r.label,
      createdBy: user.email,
      createdAt: now,
      timingMs: null,
      summary,
      warnings: [],
      // PR 4b-1: the record of the decisions it was built on and a legacy run's own moves come forward, so a restore of
      // the restored run is held to the same rooms
      ...(r.roomDecisions?.length ? { roomDecisions: r.roomDecisions } : {}),
      ...(r.roomMoves?.length ? { roomMoves: r.roomMoves } : {}),
      headVersionId: vRef.id,
      versionCounter: 1,
      source: { runId, versionId: head.id },
      finalizedBy: null,
      finalizedAt: null,
    };
    const version = {
      number: 1,
      parentVersionId: null,
      kind: "restore",
      actor: user.email,
      createdAt: now,
      reason,
      summary,
      diffCounts: { changed: 0, added: 0, removed: 0 },
      change: null,
      fromVersionId: head.id,
      undoTargetId: null,
      ...(head.get("lockOrigins") ? { lockOrigins: head.get("lockOrigins") } : {}),
      ...(head.get("confirmedRequirementDrops") ? { confirmedRequirementDrops: head.get("confirmedRequirementDrops") } : {}),
      ...(Object.keys(roomConfirmedAt).length ? { roomConfirmedAt } : {}),
    };
    // the restored run keeps the source run's Master-locked rows (lock-origin.ts), so its Master locks still ask first
    // EGM review: and the fire limit's students, whose transfers the restored rows (and their "fire" lock origins) keep
    // (Codex review, #144: gzipped, as createRun keeps them)
    tx.create(rRef, {
      ...run,
      ...(rSnap.get(MASTER_LOCKS_FIELD) ? { [MASTER_LOCKS_FIELD]: rSnap.get(MASTER_LOCKS_FIELD) } : {}),
      ...(r.fireLimit?.length ? { [FIRE_LIMIT_FIELD]: gz(r.fireLimit) } : {}),
    });
    tx.create(vRef, { ...version, assignments: head.get("assignments"), unplaced: head.get("unplaced") });
    tx.update(termRef(term.id), { headRunId: rRef.id, runCounter: number, ...(t.status === "final" ? { status: "open" } : {}) });
    liveBump(tx, term.id, { headRunId: rRef.id, headVersionId: vRef.id, programs: [...termProgramCodes(t), ...(restoredDs?.students ?? []).map((st) => st.program)] });
    audit(tx, term.id, user, "restore", {
      runId: rRef.id,
      versionId: vRef.id,
      reason: reason || null,
      meta: { scope: "run", fromRunId: runId, fromVersionId: head.id, fromVersionNumber: fromNumber, fromHead, fromFinal, reopenedTerm: t.status === "final", ...overRoom },
    });
    return {
      run: { id: rRef.id, ...(plain(run) as object), ...(r.fireLimit?.length ? { fireLimit: r.fireLimit } : {}) } as Run,
      version: { id: vRef.id, ...(plain(version) as object) } as Version,
      assignments: restoredRows,
      unplaced: ungz<Unplaced[]>(head.get("unplaced")),
    };
  });
}

// ---------- versions ----------
/** A withdrawal changes the roster as well as placements, so it needs a new immutable run and datasets. */
export async function applyWithdrawals(user: User, term: Term, body: Record<string, unknown>, authorization: string, signal: AbortSignal) {
  gateReal(term);
  const source = checkRef(body, "draft");
  const baseUploadId = body.latestDatasetId === null ? null : checkId(body.latestDatasetId, "latestDatasetId");
  const ids = strList(body.withdrawals, "withdrawals", 200, 128);
  if (!ids.length || ids.some((id) => /\s/u.test(id)) || new Set(ids).size !== ids.length) bad("Enter distinct student IDs.");
  const expected: WithdrawalPreview["moves"] = body.moves === undefined ? [] : list(body.moves, "moves").map((value) => {
    const move = obj(value, "move");
    return { andrewId: str(move.andrewId, "student ID", 128), course: str(move.course, "course", 40),
      from: str(move.from, "from section", 60), to: str(move.to, "to section", 60) };
  });
  const checkHead = (t: Term) => {
    assertWritable(t);
    if (t.headRunId !== source.runId || t.latestDatasetId !== baseUploadId) conflict("The draft or roster changed. Open a new preview.");
  };
  const checkRun = (run: Run) => {
    if (run.headVersionId !== source.versionId || run.status === "final" || run.kind === "baseline") {
      conflict("Preview the latest editable draft before applying withdrawals.");
    }
  };
  checkHead(term);
  const baseRun = await getRun(term.id, source.runId);
  checkRun(baseRun);
  const [base, draft, upload] = await Promise.all([
    getVersion(term.id, source.runId, source.versionId),
    getDataset(term.id, baseRun.datasetId),
    baseUploadId ? getDataset(term.id, baseUploadId) : null,
  ]);
  const removed = new Set(ids);
  const scoped = new Set(draft.dataset.students.filter((s) => !baseRun.programs.length || baseRun.programs.includes(s.program)).map((s) => s.andrewId));
  for (const [id] of [...base.assignments, ...base.unplaced]) scoped.add(id);
  if (ids.some((id) => !scoped.has(id))) bad("A student in this preview is outside the draft.");

  const seated = await withSeatsNow(term, draft.dataset);
  if (expected.length) {
    const preview = await readEngine(authorization, "check", {
      mode: "withdrawals", withdrawals: ids, rebalance: true, dataset: seated, programs: baseRun.programs,
      settings: baseRun.settings, assignments: base.assignments, unplaced: base.unplaced,
    }, signal, 15_000);
    if (preview.stoppedEarly !== false || canonicalJson(preview.moves ?? []) !== canonicalJson(expected)) {
      conflict("The balancing preview changed. Run it again or apply withdrawals only.");
    }
  }
  const remaining = base.assignments.filter(([id]) => !removed.has(id));
  const unplaced = base.unplaced.filter(([id]) => !removed.has(id));
  const moves = new Map(expected.map((move) => [pairKey(move.andrewId, move.course), move]));
  const sections = sectionMap(draft.dataset);
  let changed = 0;
  const assignments = remaining.map((row): Assignment => {
    const [id, course, key, locked] = row;
    const move = moves.get(pairKey(id, course));
    if (!move) return row;
    const from = sections.get(key);
    const to = sections.get(move.to);
    if (locked || move.from !== key || !from || !to || to.course !== course || to.units !== from.units ||
        to.mini !== from.mini || move.to === key || rowsBuildMayNotAdd(seated.sections, [[id, course, move.to, false]], new Set(), baseRun.settings.placeTba === true).length) {
      conflict("A proposed move no longer fits. Open a new preview.");
    }
    changed++;
    return [id, course, move.to, false];
  });
  if (changed !== expected.length || moves.size !== expected.length || saveClashes(seated, remaining, assignments).length ||
      saveExempt(seated, remaining, assignments).length || saveSecondAlternative(seated, remaining, assignments).length) {
    conflict("A proposed move no longer fits. Open a new preview.");
  }

  function rosterOf(full: DatasetFull) {
    const { dataset } = full;
    const keep = <V,>(map: Record<string, V>) => Object.fromEntries(Object.entries(map).filter(([id]) => !removed.has(id)));
    const next: Dataset = {
      ...dataset,
      students: dataset.students.filter((s) => !removed.has(s.andrewId)),
      exemptions: keep(dataset.exemptions),
      ...(dataset.placements ? { placements: keep(dataset.placements) } : {}),
      ...(dataset.preferences ? { preferences: keep(dataset.preferences) } : {}),
    };
    const seed = full.masterSeed?.filter(([id]) => !removed.has(id));
    const id = sha256Hex(canonicalJson({ withdrawalRosterFrom: full.id, dataset: next, seed: seed ?? [] })).slice(0, 32);
    return { dataset: next, id, seed, sourceUploadId: uploadRecordId(full), full };
  }
  const revised = rosterOf(draft);
  const incoming = upload?.id === draft.id ? revised : upload && rosterOf(upload);
  const incomingChanged = incoming && incoming.dataset.students.length !== incoming.full.dataset.students.length;
  const latestDatasetId = incomingChanged ? incoming.id : baseUploadId;
  const finalSeated = { ...revised.dataset, sections: seated.sections };
  const reported = await readEngine(authorization, "report", {
    dataset: finalSeated, assignments, unplaced, settings: baseRun.settings, programs: baseRun.programs,
  }, signal, 20_000);
  const calculated = checkSummary(reported.summary);
  return adminDb().runTransaction(async (tx) => {
    const t = liveTerm(await tx.get(termRef(term.id)));
    checkHead(t);
    await requireClarificationEditor(tx, t.workspaceId, user);
    const sourceRun = must(await tx.get(runRef(term.id, source.runId)), "Run");
    checkRun(toRun(sourceRun));
    const liveDataset = (await seatsNowInTx(tx, t))(revised.dataset);
    if (canonicalJson(liveDataset.sections) !== canonicalJson(finalSeated.sections)) {
      conflict("Room seats changed. Open a new preview.");
    }
    if (expected.length && saveSeats(sectionGroupLoads(liveDataset.sections, remaining),
      sectionGroupLoads(liveDataset.sections, assignments), liveDataset.sections).reasons.length) {
      conflict("A section no longer has room. Open a new preview.");
    }
    const candidates = incomingChanged && incoming.id !== revised.id ? [incoming, revised] : [revised];
    const datasets = await tx.getAll(...candidates.map((data) => datasetRef(t.id, data.id)));
    const ref = termRef(t.id).collection("runs").doc();
    const vRef = ref.collection("versions").doc();
    const now = Timestamp.now();
    const number = t.runCounter + 1;
    const counts = diffCounts(base.assignments, assignments);
    const summary = serverSummary(calculated, liveDataset, assignments, unplaced);
    await appendAudit(tx, actorOf(user), {
      type: "schedule.run_created",
      target: { termId: t.id, runId: ref.id, versionId: vRef.id },
      details: { kind: "withdrawals", number, source, withdrawals: ids.length, moves: changed, diffCounts: counts },
    });
    for (const [index, data] of candidates.entries()) {
      if (datasets[index].exists) continue;
      const asLatest = data.id === latestDatasetId;
      tx.create(datasets[index].ref, {
        blob: gz(data.dataset), ...(data.seed?.length ? { [SEED_FIELD]: gz(data.seed) } : {}),
        importReport: data.full.importReport, inputs: data.full.inputs, uploadedBy: user.email, uploadedAt: now,
        sourceUploadId: data.sourceUploadId, derived: !asLatest,
        ...(!asLatest && latestDatasetId ? { baseDatasetId: latestDatasetId } : {}),
      });
    }
    const lockOrigins = nextLockOrigins(base.assignments, assignments, base.version.lockOrigins ?? null, masterLocksOfRun(sourceRun), "rebuild");
    const roomConfirmedAt = nextRoomConfirmed(base.assignments, assignments, base.version.roomConfirmedAt ?? null, []);
    const run = {
      number, kind: "withdrawals" as const, status: baseRun.status, datasetId: revised.id, settings: baseRun.settings,
      programs: baseRun.programs, practice: baseRun.practice, label: "Student withdrawals", createdBy: user.email,
      createdAt: now, timingMs: null, summary, warnings: [], headVersionId: vRef.id, versionCounter: 1, source,
      finalizedBy: null, finalizedAt: null,
      ...(baseRun.roomDecisions?.length ? { roomDecisions: baseRun.roomDecisions } : {}),
      ...(baseRun.roomMoves?.length ? { roomMoves: baseRun.roomMoves } : {}),
    };
    const version = {
      number: 1, parentVersionId: null, kind: "withdrawals" as const, actor: user.email, createdAt: now,
      reason: `${ids.length} student withdrawals and ${changed} section moves`, summary, diffCounts: counts, change: null,
      fromVersionId: base.version.id, undoTargetId: null, lockOrigins, roomConfirmedAt,
      confirmedRequirementDrops: keepRequirementDrops(base.version.confirmedRequirementDrops ?? [], new Set(), removed),
    };
    const rawMaster = sourceRun.get(MASTER_LOCKS_FIELD) as Uint8Array | undefined;
    const masterLocked = rawMaster ? ungz<ScheduleRow[]>(rawMaster).filter(([id]) => !removed.has(id)) : [];
    const fireLimit = (baseRun.fireLimit ?? []).filter((row) => !removed.has(row.andrewId));
    tx.create(ref, { ...run, ...(masterLocked.length ? { [MASTER_LOCKS_FIELD]: gz(masterLocked) } : {}),
      ...(fireLimit.length ? { [FIRE_LIMIT_FIELD]: gz(fireLimit) } : {}) });
    tx.create(vRef, { ...version, assignments: gz(assignments), unplaced: gz(unplaced) });
    expectRunFilings(tx, { workspaceId: t.workspaceId, termId: t.id, runId: ref.id, versionId: vRef.id, year: t.year,
      final: false, outputs: expectedRunOutputs(run.programs, revised.dataset.programs.map((p) => p.name)), createdBy: user.email, now });
    tx.update(termRef(t.id), { headRunId: ref.id, runCounter: number, latestDatasetId });
    liveBump(tx, t.id, { headRunId: ref.id, headVersionId: vRef.id, programs: termProgramCodes(t) });
    audit(tx, t.id, user, "run_created", { runId: ref.id, versionId: vRef.id,
      meta: { kind: "withdrawals", number, source, withdrawals: ids.length, moves: changed, diffCounts: counts } });
    return { run: { id: ref.id, ...(plain(run) as object), ...(masterLocked.length ? { masterLocked: true } : {}),
      ...(fireLimit.length ? { fireLimit } : {}) } as Run,
      version: { id: vRef.id, ...(plain(version) as object) } as Version, dataset: revised.dataset, assignments, unplaced };
  });
}

/** Newest-last. `after` = a version number: only the versions after it (Review's per-edit refresh). */
export async function listVersions(termId: string, runId: string, after: number | null = null): Promise<Version[]> {
  await getRun(termId, runId); // 404 for an unknown run
  const col = runRef(termId, runId).collection("versions");
  const snap = await (after === null ? col : col.where("number", ">", after)) // same field as the orderBy: no index
    .orderBy("number", "asc")
    .select(...VERSION_FIELDS)
    .get();
  return snap.docs.map(toVersion);
}

/** A version's metadata (never its blobs): what the lists read. `revertOf` and `plan` (round 8) tell an Ask change
 *  that was undone later from one that still stands, and name the request it came from. Round 10 (V4, V6): exported
 *  for the term's log and the change log (version-log.ts), with `amendsFinal` (an approved change saved on the FINAL
 *  run, A9) so History tags it. */
export const VERSION_FIELDS = ["number", "parentVersionId", "kind", "actor", "createdAt", "reason", "summary", "diffCounts", "change", "changes", "via", "plan", "revertOf", "amendsFinal", "fromVersionId", "undoTargetId"] as const;

/** Round 8, "What Ask did": the versions of a run applied (or undone) from Ask, newest first. One equality filter
 *  (`via`), no orderBy, so no composite index; sorted here. At most `limit` (the ids sort newest first, so the newest
 *  are the ones kept). Metadata only. */
export async function listAskVersions(termId: string, runId: string, limit = 50): Promise<Version[]> {
  const snap = await runRef(termId, checkId(runId, "run id")).collection("versions").where("via", "==", "ask").limit(limit).select(...VERSION_FIELDS).get();
  return snap.docs.map(toVersion).sort((a, b) => b.number - a.number);
}

/** One person's own versions of a run, newest first (round 5 "My changes" / "Ask changes"): equality filters only (no
 *  composite index); version ids sort newest first (newestFirstId), so the limit keeps the newest. Metadata only. */
export async function listOwnVersions(termId: string, runId: string, actor: string, via: "ask" | null = null, limit = 20): Promise<Version[]> {
  let q = runRef(termId, checkId(runId, "run id")).collection("versions").where("actor", "==", actor);
  if (via) q = q.where("via", "==", via);
  const snap = await q.limit(limit).select(...VERSION_FIELDS).get();
  return snap.docs.map(toVersion).sort((a, b) => b.number - a.number);
}

/** A version never changes once written, so it is read once per server instance (bounded LRU). */
export async function getVersion(termId: string, runId: string, versionId: string): Promise<VersionData> {
  const key = `${termId}/${checkId(runId, "run id")}/${checkId(versionId, "version id")}`;
  const hit = cache().versions.get(key);
  if (hit) return copyVersion(hit);
  const data = versionData(must(await versionRef(termId, runId, versionId).get(), "Version"));
  cache().versions.set(key, data);
  return copyVersion(data);
}

/** Issue #118: a run's first version (the engine build, reimport or restore copy), the baseline a hand move back is
 *  compared with. Immutable, so one read per run per server instance (cached under its own key; `where number == 1`,
 *  the field alone, no index). A run with no first version fails the save: the rule must never be skipped quietly. */
async function firstVersion(termId: string, runId: string): Promise<VersionData> {
  const key = `${termId}/${runId}/first`;
  const hit = cache().versions.get(key);
  if (hit) return copyVersion(hit);
  const snap = await runRef(termId, runId).collection("versions").where("number", "==", 1).limit(1).get();
  const data = versionData(snap.docs[0] ?? conflict("This run has no first version to compare locks with; rebuild or restore the run, then move again."));
  cache().versions.set(key, data);
  return copyVersion(data);
}

/** Pairs in both lists whose lock flag differs (diffAssignments ignores lock-only changes). */
const lockChanges = (a: Assignment[], b: Assignment[]) => {
  const B = new Map(b.map((r) => [pairOf(r[0], r[1]), r[3]]));
  return a.filter((r) => B.has(pairOf(r[0], r[1])) && B.get(pairOf(r[0], r[1])) !== r[3]).length;
};

/** Reverse a stored version.change so Undo audit/history can show student, course, from → to. */
export function reverseVersionChange(raw: unknown): {
  student: string;
  course: string;
  from: string | null;
  to: string | null;
  alsoDrop?: string;
  alsoFrom?: string | null;
} | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as {
    student?: unknown;
    course?: unknown;
    from?: unknown;
    to?: unknown;
    alsoDrop?: unknown;
    alsoFrom?: unknown;
  };
  if (typeof c.student !== "string" || typeof c.course !== "string") return null;
  return {
    student: c.student,
    course: c.course,
    from: typeof c.to === "string" ? c.to : null,
    to: typeof c.from === "string" ? c.from : null,
    ...(typeof c.alsoDrop === "string"
      ? { alsoDrop: c.alsoDrop, alsoFrom: typeof c.alsoFrom === "string" ? c.alsoFrom : null }
      : {}),
  };
}

/** Audit fields for an undo: the reversed change plus the kind that was undone. */
export function undoAuditFrom(raw: unknown, undoneKind: unknown) {
  const reversed = reverseVersionChange(raw);
  const kind = typeof undoneKind === "string" ? undoneKind : null;
  if (!reversed) {
    return { student: null as string | null, course: null as string | null, from: null as string | null, to: null as string | null, meta: { undoneKind: kind } };
  }
  return {
    student: reversed.student,
    course: reversed.course,
    from: reversed.from,
    to: reversed.to,
    meta: {
      undoneKind: kind,
      ...(reversed.alsoDrop ? { alsoDrop: reversed.alsoDrop, alsoFrom: reversed.alsoFrom ?? null } : {}),
    },
  };
}

/** Round 5: who made a version beyond its actor. `via` marks an advisor's direct edit ("advisor") or a change applied
 *  from an Ask proposal ("ask") on the version doc (for "My changes" and "Ask changes"); the audit event then takes
 *  `auditAction` (advisor_edit, ask_change_applied, …) instead of the kind, with the kind in its meta. */
export interface VersionOpts {
  /** Check current workspace and editor authorization in the same transaction as the automatic save. */
  requireLiveEditor?: boolean;
  /** 2026-11-20: a single checked change (an advisor's edit or revert, an approval of a request, one Ask proposal:
   *  edits.ts actOpts and revertOwnVersion). A room it would fill past its seats is refused with no question, whatever
   *  `confirmOverRoom` the body carries. A person's own save leaves it off and is asked. */
  roomsHard?: boolean;
  via?: "advisor" | "ask";
  auditAction?: AuditAction;
  auditMeta?: Record<string, unknown>;
  /** Round 5 edits (direct, Ask, approval, revert): refused as STALE unless `runId` is still the term's head run, so a
   *  change checked on the head never lands in a run a build or restore just replaced. History's edits leave it off. */
  requireHeadRun?: boolean;
  /** Round 5: this version reverts that one (stored on the version; a later revert treats the pair as cancelled). */
  revertOf?: string;
  /** Round 8: the Ask plan a batch applied (id, the request as typed, the intents), stored on the version so the
   *  change can be undone later; the batch's summary event becomes ask_change_applied (its rows keep their kinds). */
  askPlan?: AskPlanRecord;
  /** Round 2 (2026-10-31): the batch's actions came from a client that says they are `askPlan`'s rows (POST …/versions
   *  via "ask", edits.askApplyOpts): refused unless the plan's intents give them again on the base version. */
  checkAskPlan?: boolean;
  /** Round 8: a batch whose state the server computed itself (edits.undoAskVersion): the assignments and unplaced
   *  rows are checked and saved as they are, with these rows as the version's `changes`, instead of applying
   *  `body.actions`. The over-the-max confirmation and the summary still apply. */
  preparedBatch?: { assignments: Assignment[]; unplaced: Unplaced[]; changes: VersionChange[]; restoredDrops?: string[] };
  /** Round 9 (QA A1): more writes in the version's own transaction (the advisor view's activity row), so the row and
   *  the change commit together or not at all. Writes only: every read of the transaction has happened by then. */
  alsoInTx?: (tx: FirebaseFirestore.Transaction, saved: { runId: string; versionId: string; versionNumber: number }) => void;
  /** 2026-11-09: the save's own act already names the student and section it changes (an approved request, an
   *  advisor's or Ask's single checked change, a revert: edits.applyCheckedChange), so a Master-sheet placement it moves
   *  is recorded as confirmed instead of asked about again. Review and Ask's batch Apply never set it. */
  masterLocksByAct?: boolean;
  /** 2026-11-09: the origin a lock this save sets is recorded with (lock-origin.ts); else from `via` ("ask", or
   *  "advisor"), and "hand" for everything else. */
  lockOrigin?: HeldLockOrigin;
  /** 2026-11-09 (review finding): a save that puts rows back (the Ask undo) names the version they come back from; a
   *  lock it puts back at the section that version had keeps the origin recorded there (lock-origin.ts
   *  nextLockOrigins), instead of reading as this save's own. */
  lockOriginsBack?: {
    assignments: readonly Assignment[];
    origins: Readonly<Record<string, string>> | null | undefined;
    /** 2026-11-20 (room-keep.ts): that version's room-confirm marker; a row put back where it had it keeps its entry */
    roomConfirmedAt?: Readonly<Record<string, string>> | null;
  };
  /** Round 10 (A9): an advisor's change request an admin approved on a FINAL term, saved as a new version of the FINAL
   *  run, which stays final. Only while the term is final and `runId` is both its FINAL run and its head (else 409);
   *  only then is the final term's write lock skipped. The version is tagged `amendsFinal` and recorded as
   *  schedule.final_amended. */
  amendFinal?: boolean;
}

/** Round 10 (A9): an amend of the FINAL run when the term is no longer final with that run as its head. */
export const AMEND_FINAL_STALE =
  "This term's FINAL run changed meanwhile (taken back from final, or a new draft started from it), so the request wasn't applied. Open it again and decide on the current schedule.";

/**
 * Move/drop come from the engine and are checked against the base (checkEdit); lock/unlock are built from the base;
 * restore copies `fromVersionId`; undo copies `base.undoTargetId`. The audit event records what was saved: from/to
 * and the counts are worked out by the server.
 * undoTargetId of the new version: edit or restore -> its parent (Undo goes back to just before it);
 * undo of F -> F.undoTargetId (so repeated Undo keeps walking back).
 */
export const FINAL_RUN_FIXED = "The FINAL run changes only through an approved request. To change it, start a new draft from it, or use Undo final.";

export async function createVersion(user: User, term: Term, runId: string, body: Record<string, unknown>, opts: VersionOpts = {}) {
  gateReal(term);
  checkId(runId, "run id");
  const kind = oneOf(body.kind, "kind", VERSION_WRITE_KINDS);
  const baseVersionId = checkId(body.baseVersionId, "baseVersionId");
  const editKind = (EDIT_KINDS as readonly string[]).includes(kind) ? (kind as EditKind) : null;
  // round 8: a batch the server prepared itself (an Ask undo) carries its state; every other batch carries actions
  const prepared = kind === "batch" ? (opts.preparedBatch ?? null) : null;
  const batchActions = kind === "batch" && !prepared ? (parseAssistantActions(body.actions) ?? bad("Ask produced no usable actions.")) : null;
  // a batch a person saved by hand (Review's room fix, swap or dropped requirement; Results' drop): not Ask's Apply
  // (via "ask") and not one the server prepared
  const handBatch = kind === "batch" && !prepared && opts.via !== "ask";
  let reason: string;
  let change: ReturnType<typeof checkChange> | null = null;
  let proposed: (EditState & { summary: Summary }) | null = null; // move/drop only
  let editDataset: Dataset | null = null;
  const restoreId = kind === "restore" ? checkId(body.fromVersionId, "fromVersionId") : null;
  // 2026-11-20: the rooms the person confirmed past their seats, each by its label and the numbers shown (validator.ts
  // roomPushKey). Read once, here: the transaction callback may run again and only reads it. A single checked change
  // (roomsHard) confirms nothing.
  const confirmedRooms: ReadonlySet<string> = opts.roomsHard ? new Set<string>() : confirmedRoomsOf(body.confirmOverRoom);
  // round 7: a hand change's reason or what it changes, and an undo's or a restore's reason (a raw 500 before); a
  // batch's reason and Ask's plan are Ask's own texts, cut by the page at 300 UTF-16 units, so they are read as they were
  if (kind !== "batch" && loneHalfIn([body.reason, body.change])) bad(HALF_REFUSAL);
  if (editKind) {
    reason = str(body.reason, "reason", 500).trim();
    change = checkChange(body.change, term);
    if (editKind && editKind !== "lock" && editKind !== "unlock") {
      // review finding 5: the seats a room has now, if the Rooms page lowered it after the build (withSeatsNow)
      const dataset = await withSeatsNow(term, (await loadDataset(term.id, (await getRun(term.id, runId)).datasetId)) ?? notFound("Dataset"));
      editDataset = dataset;
      const assignments = checkAssignments(body.assignments, dataset, term, true);
      const unplaced = checkUnplaced(body.unplaced, dataset, term);
      proposed = { assignments, unplaced, summary: serverSummary(checkSummary(body.summary), dataset, assignments, unplaced) };
    }
  } else if (kind === "batch") {
    // a prepared batch's reason is the server's own sentence ("Undo Ask v3: …"), kept as it is (round 8: but for the
    // half of an emoji its cut at 300 UTF-16 units may end in, edits.ts undoAskVersion: that half goes)
    // 2026-11-19 (review of #143, LOW 5): a hand batch keeps the person's own words too (trimmed, cut at 300), so
    // History never reads their room fix as the assistant's; only Ask's own batch reads "via assistant: …"
    reason = prepared
      ? withoutCutHalf(optStr(body.reason, "reason", 300) ?? "")
      : handBatch
        ? cutWhole((typeof body.reason === "string" ? body.reason : "").trim(), 300) // round 8: never inside an emoji
        : // round 8: assistantReason keeps 200 UTF-16 units, which can end in half an emoji: that half goes
          withoutCutHalf(assistantReason(typeof body.reason === "string" ? body.reason : ""));
  } else {
    reason = optStr(body.reason, "reason", 500) ?? "";
  }
  const batchDataset =
    kind === "batch"
      ? await withSeatsNow(term, (await loadDataset(term.id, (await getRun(term.id, runId)).datasetId)) ?? notFound("Dataset"))
      : null;
  // an undo or a restore reads the run's rooms with the seats they have now too (withSeatsNow), read before the
  // transaction like the datasets
  const restoreRaw = kind === "undo" || kind === "restore" ? await loadDataset(term.id, (await getRun(term.id, runId)).datasetId) : null;
  const restoreDataset = restoreRaw ? await withSeatsNow(term, restoreRaw) : null;
  // Issue #118: a HAND move (Review's panel incl. its "swap with another student" batch, an advisor's edit or revert,
  // an approval) back to a pair's first-version section restores that version's lock flag. Ask (single Apply and
  // batch plans, via "ask"), a server-prepared batch (Ask undo), lock/unlock, drop, undo and restore keep their own
  // rules, so only these kinds read the baseline (one cached read).
  const baseline =
    (editKind && editKind !== "lock" && editKind !== "unlock" && editKind !== "drop" && opts.via !== "ask") || handBatch ? await firstVersion(term.id, runId) : null;

  return adminDb().runTransaction(async (tx) => {
    const t = liveTerm(await tx.get(termRef(term.id)));
    // round 10 (A9): an approved request amends the FINAL run only while it is the term's FINAL run and its head
    if (opts.amendFinal) {
      if (t.status !== "final" || !t.finalRunId || t.finalRunId !== t.headRunId || t.finalRunId !== runId) conflict(AMEND_FINAL_STALE);
    } else {
      assertWritable(t);
      // round 10 review: while staff revise a draft from FINAL, the FINAL run is what advisors see; it changes only by
      // an approved request (amendFinal above), never by a plain save, restore or undo on it
      if (t.finalRunId && runId === t.finalRunId) conflict(FINAL_RUN_FIXED);
    }
    if (opts.requireHeadRun && t.headRunId !== runId) conflict(STALE);
    if (opts.requireLiveEditor) await requireClarificationEditor(tx, t.workspaceId, user);
    const rRef = runRef(term.id, runId);
    const runSnap = must(await tx.get(rRef), "Run");
    const run = toRun(runSnap);
    if (run.headVersionId !== baseVersionId) conflict(STALE);
    const base = must(await tx.get(versionRef(term.id, runId, baseVersionId)), "Version");
    const baseState = { assignments: ungz<Assignment[]>(base.get("assignments")), unplaced: ungz<Unplaced[]>(base.get("unplaced")) };
    // round 2 (2026-10-31; audit finding 1): an Ask Apply from the drawer is the stored plan's own rows. Its intents are
    // expanded again on this base version, exactly as the Ask route did; the plan id must match and the actions must be
    // some of its rows, whole (the person may untick rows). The version then records what it applied.
    const confirmedDrops = new Set<string>();
    if (opts.checkAskPlan && opts.askPlan && batchActions && batchDataset) {
      const again = expandAskIntents(parseAskIntents(opts.askPlan.intents) ?? [], batchDataset, baseState.assignments, baseState.unplaced, batchDataset.students, baseVersionId);
      const selected = again.id === opts.askPlan.id ? selectedActionRows(again.rows, batchActions) : null;
      if (!selected) return bad(ASK_PLAN_MISMATCH);
      if (body.confirmRequirementDrops === true) {
        for (const row of selected) if (row.kind === "drop" && row.red) confirmedDrops.add(pairOf(row.student, row.course));
      }
    } else if (handBatch && body.confirmRequirementDrops === true && batchActions?.every((act) => act.kind === "drop")) {
      for (const act of batchActions) if (act.kind === "drop") confirmedDrops.add(pairOf(act.andrewId, act.course));
    }
    const restoreFrom: string | null = kind === "undo" ? (base.get("undoTargetId") ?? conflict("Nothing to undo.")) : restoreId;
    const src = restoreFrom ? must(await tx.get(versionRef(term.id, runId, restoreFrom)), "Version") : null;
    const seatsNow = await seatsNowInTx(tx, t);
    const loadedDs = batchDataset ?? editDataset ?? restoreDataset ?? (await loadDataset(term.id, run.datasetId)); // cached: immutable
    const touchedDs = loadedDs ? seatsNow(loadedDs) : null;

    const batch: { ok: true; assignments: Assignment[]; unplaced: Unplaced[]; preview: AssistantPreviewRow[] } | { ok: false; reason: string } | null =
      kind === "batch" && batchDataset
        ? prepared
          ? { ok: true, assignments: prepared.assignments, unplaced: prepared.unplaced, preview: [] }
          : batchActions
            ? applyAssistantActions(baseState.assignments, baseState.unplaced, batchActions, catalogFromDataset(batchDataset))
            : null
        : null;
    if (batch && !batch.ok) bad(batch.reason);

    const savedDrops = toVersion(src ?? base).confirmedRequirementDrops ?? [];
    const requestedDrops = batch?.ok && touchedDs
      ? confirmedRequirementKeys(touchedDs, confirmedDrops, batch.preview.map((row) => row.student))
      : [];
    const previousRequests = new Set(baseState.unplaced.map(([student, course]) => pairOf(student, course)));
    const restoredRequests = new Set((batch?.ok ? batch.unplaced : []).map(([student, course]) => pairOf(student, course))
      .filter((pair) => !previousRequests.has(pair)));
    const editedAssignments = batch?.ok ? batch.assignments : proposed?.assignments ?? [];
    for (const [student, course] of editedAssignments) restoredRequests.add(pairOf(student, course));
    const requirementDrops = new Set(keepRequirementDrops(
      [...new Set([...savedDrops, ...requestedDrops, ...(prepared?.restoredDrops ?? [])])], restoredRequests,
    ));
    const edit = editKind && change ? checkEdit(editKind, baseState, change.student, change.course, proposed, change.alsoDrop, editDataset, run.settings?.placeTba !== false, requirementDrops) : null;
    const saved = batch?.ok
      ? checkAssignments(batch.assignments, batchDataset!, term, true)
      : edit
        ? edit.assignments
        : ungz<Assignment[]>(src!.get("assignments"));
    const { assignments, restored } = baseline && (edit || batch?.ok) ? restoreBaselineLocks(baseline.assignments, baseState.assignments, saved) : { assignments: saved, restored: [] };
    // after str()'s 500 cap on the person's words: the note is never cut and cuts nothing. Kept in this attempt's own
    // names (Firestore re-runs this callback after an aborted commit): added to the outer `reason`, a retry said it twice
    const note = movedBackNote(restored);
    const savedReason = reason + note;
    // round 9 (review, 2026-11-23): a batch's rows are read again for each student it changed (advisor-scope.ts
    // reconcileBatch: a row the batch made false goes, as the move op's reconcile takes it out, and a row of a course no
    // requirement owes is rewritten), on the rows as saved (the first version's locks put back). applyAssistantActions
    // reads no row, so an Ask plan, the check's suggestion and Review's room fix kept a row naming a section the student
    // had left. A server-prepared batch (an Ask undo) puts rows back as they were, as an undo does, and is not read
    const unplaced = batch?.ok
      ? checkUnplaced(prepared ? batch.unplaced : reconcileBatch(
        touchedDs ?? batchDataset!, baseState.assignments, assignments, batch.unplaced,
        run.settings?.placeTba !== false, requirementDrops, batch.preview.map((row) => row.student),
      ), batchDataset!, term)
      : edit
        ? edit.unplaced
        : ungz<Unplaced[]>(src!.get("unplaced"));
    // 2026-11-05: a save never puts a student into a NEW Monday-to-Thursday overlap. The refusal names the clash and
    // the real alternates (the moved course's other sections that fit that student's week, read on the base). A
    // batch is refused the same way. A restore or an undo copies an earlier version, whose conflicts were already
    // decided then. (checkAssignments ran with allowConflicts so the body may carry the base version's accepted
    // clashes; only the pairs this save adds count.) change.conflictOverride is accepted, ignored and not
    // recorded (PR #131 review; PR 2): the owner's rule has no API-only exception.
    if (touchedDs && (edit || batch?.ok)) {
      // the rule is the shared validator's (validator.ts saveClashes: reason code clash_mon_thu); the words are unchanged
      const added = clashTriples(saveClashes(touchedDs, baseState.assignments, assignments, edit && change ? [change.student] : undefined));
      if (added.length) {
        const [aid, a, b] = added[0];
        const course = edit && change ? change.course : movedCourseOf(touchedDs, baseState.assignments, aid, a, b);
        const alts = course ? alternatesLine(course, alternatesFor(touchedDs, baseState.assignments, aid, course)) : "";
        bad(newConflictMessage(added, edit ? "edit" : "batch", alts));
      }
      // 2026-11-09: a save never newly places a student into a course they are exempt from (the uploaded exemptions and
      // the Master sheet's EXEMPT marks: final-check.exemptCourses). Only the pairs this save adds count. No confirmation.
      // A server-prepared batch (Ask undo) puts rows back, like History's Undo, which this check never reads (review
      // finding): a Master row in an exempt course that Ask dropped comes back the same way from either.
      const exempt = prepared ? [] : saveExempt(touchedDs, baseState.assignments, assignments);
      if (exempt.length) bad(exempt[0].detail + (exempt.length > 1 ? ` (${exempt.length - 1} more row${exempt.length === 2 ? "" : "s"} in this change are exempt too.)` : ""));
      // 2026-11-20 (the build plan 3.6: one of, never two): a save never newly places a student in a second course of
      // an either-or set that applies to them (validator.ts saveSecondAlternative). No confirmation: the page offers
      // the switch (the held course dropped in the same change), from `pushed` "aid|course|held key". A hand edit, a
      // hand batch and an Ask batch alike; the Ask undo (prepared) puts rows back, as an undo or a restore does.
      const two = prepared ? [] : saveSecondAlternative(touchedDs, baseState.assignments, assignments);
      if (two.length) throw secondAlternativeRefusal(two, "change");
    }
    // 2026-11-09: a restore or an undo copies an earlier version; whatever it adds to a room relative to the head is held
    // to the room's seats like any save (the clash and max checks are still theirs to skip: those were decided then).
    // 2026-11-20: a person's own undo or restore is asked (roomQuestion) and saved once every room it grows is
    // confirmed with the numbers at this commit; a single checked change's undo (roomsHard: an advisor's revert of
    // the head version, one Ask proposal's undo) is refused with no question. Every run alike, one built with the
    // old "Allow seats over the max" switch too.
    let roomConfirmed: RoomPush[] = []; // this attempt's own (Firestore may run this callback again)
    if (src && touchedDs) {
      const rooms = roomPushes(sectionGroupLoads(touchedDs.sections, baseState.assignments), sectionGroupLoads(touchedDs.sections, assignments), touchedDs.sections);
      if (rooms.some((r) => !confirmedRooms.has(roomPushKey(r)))) {
        const what = kind === "undo" ? "undo" : "restore";
        throw opts.roomsHard ? new HttpError(400, overRoomMessage(rooms, what), "over_room") : roomQuestion(rooms, what);
      }
      roomConfirmed = rooms;
    }
    // A move, swap or Ask batch that pushes a section past its max is saved only after an explicit confirmation. The
    // saved rows' loads are counted once (2026-11-05 cleanup): the batch summary's over-the-max figure and the gate
    // below both read `loads` (a batch's capDataset is its batchDataset).
    const capDataset = batchDataset || editDataset ? seatsNow((batchDataset ?? editDataset)!) : null;
    const loads = capDataset && (edit || batch?.ok) ? sectionGroupLoads(capDataset.sections, assignments, capDataset.recordsMax) : null; // the marker: the summary's figure reads the typed max (PR #131 review, Codex)
    const summary: Summary = batch?.ok
      ? serverSummary(base.get("summary"), batchDataset!, assignments, unplaced, loads ?? undefined)
      : proposed
        ? proposed.summary
        : edit
          ? base.get("summary")
          : src!.get("summary");
    // round 2 review (2026-10-31, policy G): the confirmation covers only the sections and rooms the person was shown,
    // by key (capacity.ts confirmedKeysOf). 2026-11-05 (AI-layer audit): `true` confirms nothing any more, on a
    // hand-posted edit body as on a batch; one blanket flag waived a room past its seats that nobody saw (an unticked
    // Ask row, a racing save's new head). Every page already sends the keys the server's own refusal named.
    // The seat rule is the shared validator's (validator.ts saveSeats: over_max / over_room, confirmed keys are notes).
    const confirmed = confirmedKeysOf(body.confirmOverCapacity);
    const seats = capDataset && loads ? saveSeats(sectionGroupLoads(capDataset.sections, baseState.assignments), loads, capDataset.sections, confirmed, confirmedRooms) : null;
    // 2026-11-09 (the owner's rule): the section-max confirmation never covers a room. 2026-11-20: a room this save
    // fills past its seats at a moment has its own question (code over_room with `pushed`, every room the save grows,
    // by label and numbers: validator.ts roomPushKey), answered in its own field (`confirmOverRoom`). A single checked
    // change (roomsHard) is refused instead, with no `pushed`.
    const rooms = (seats?.reasons ?? []).filter((r) => r.code === OVER_ROOM).map((r) => r.room!);
    const roomNotes = (seats?.notes ?? []).filter((r) => r.code === OVER_ROOM).map((r) => r.room!);
    if (rooms.length) {
      if (opts.roomsHard) throw new HttpError(400, overRoomMessage(rooms), "over_room");
      throw roomQuestion([...rooms, ...roomNotes].sort((a, b) => a.label.localeCompare(b.label)), "change");
    }
    if (roomNotes.length) roomConfirmed = roomNotes;
    const overRoom = roomPushRecord(roomConfirmed);
    // The Master-sheet question comes after the room's (review finding): asking "Move it anyway?" about a save the
    // room then stops would be a question for nothing.
    // 2026-11-09: moving, dropping, swapping, overriding or unlocking a placement the Master sheet locked is a warning the
    // person confirms pair by pair (code "master_lock"; `pushed` names the pairs, sent back as `confirmMasterLocks`).
    // An undo, a restore and a server-prepared batch (Ask undo) put rows back and are not asked; a single checked
    // change (masterLocksByAct) names its student and section itself and is recorded as confirmed.
    const masterLocks = masterLocksOfRun(runSnap);
    const masterCheck = (edit || batch?.ok) && !prepared ? saveMasterLocks(baseState.assignments, assignments, masterLocks, confirmedKeysOf(body.confirmMasterLocks)) : null;
    if (masterCheck?.reasons.length && !opts.masterLocksByAct) {
      throw new HttpError(400, masterLockMessage(masterCheck.reasons), "master_lock", masterCheck.reasons.map((r) => pairKey(r.andrewId, r.course)));
    }
    const masterConfirmed = masterCheck ? [...masterCheck.notes, ...(opts.masterLocksByAct ? masterCheck.reasons : [])].map((r) => r.detail) : [];
    // by OVER_MAX: a room's reason or note (validator.ts saveSeats, `confirmedRooms`) carries `room`, never `pushed`
    const unconfirmed = (seats?.reasons ?? []).filter((r) => r.code === OVER_MAX).map((r) => r.pushed!);
    const pushed = (seats?.notes ?? []).filter((r) => r.code === OVER_MAX).map((r) => r.pushed!); // past the refusal below, every pushed section is a confirmed one
    if (unconfirmed.length) throw new HttpError(400, overCapacityMessage(unconfirmed), "over_capacity", unconfirmed.map((p) => p.key));
    const lockOrigins =
      edit || batch?.ok
        ? nextLockOrigins(baseState.assignments, assignments, base.get("lockOrigins"), masterLocks, opts.lockOrigin ?? (opts.via === "ask" ? "ask" : opts.via === "advisor" ? "advisor" : "hand"), opts.lockOriginsBack)
        : (src!.get("lockOrigins") ?? {});
    // 2026-11-20 (the owner; room-keep.ts): the rows saved with a room confirm, which a build keeps past the room. Every
    // save carries the entries of rows it leaves locked where they were; the rooms this save confirmed (`roomConfirmed`:
    // the undo's or restore's rooms, or the edit's and batch's room notes) mark the locked rows it put there; an undo,
    // a restore and an Ask undo keep the entry of a row they put back where the earlier version had it. A single checked
    // change (roomsHard) confirms no room, so it only carries. Read from the snapshots above: no read, no write
    const back = src
      ? { assignments, map: src.get("roomConfirmedAt") as Record<string, string> | undefined }
      : opts.lockOriginsBack
        ? { assignments: opts.lockOriginsBack.assignments, map: opts.lockOriginsBack.roomConfirmedAt }
        : undefined;
    const roomConfirmedAt = nextRoomConfirmed(baseState.assignments, assignments, base.get("roomConfirmedAt"), roomConfirmed, back);
    const number = run.versionCounter + 1;
    const vRef = rRef.collection("versions").doc(newestFirstId());
    const counts = diffCounts(baseState.assignments, assignments);
    const batchChanges: VersionChange[] = prepared
      ? prepared.changes.map((row) => ({ kind: row.kind, student: row.student, course: row.course, from: row.from, to: row.to }))
      : batch?.ok
        ? batch.preview
            .filter((row) => row.kind !== "map_program")
            .map((row) => ({
              kind: row.kind,
              student: row.student,
              course: row.course,
              from: row.from,
              to: row.to,
            }))
        : [];
    const version = {
      number,
      parentVersionId: baseVersionId,
      kind,
      actor: user.email,
      createdAt: Timestamp.now(),
      reason: savedReason,
      summary,
      diffCounts: counts,
      change: edit && change
        ? { student: change.student, course: change.course, from: edit.from, to: edit.to,
            ...(change.alsoDrop ? { alsoDrop: change.alsoDrop, alsoFrom: edit.alsoFrom } : {}) }
        : kind === "batch" && batchChanges.length === 1
          ? {
              student: batchChanges[0].student,
              course: batchChanges[0].course,
              from: batchChanges[0].from,
              to: batchChanges[0].to,
              kind: batchChanges[0].kind,
            }
        : kind === "undo"
          ? reverseVersionChange(base.get("change"))
          : null,
      ...(kind === "batch" && batchChanges.length ? { changes: batchChanges } : {}),
      ...(opts.via ? { via: opts.via } : {}),
      ...(kind === "batch" && opts.askPlan ? { plan: opts.askPlan } : {}),
      ...(opts.revertOf ? { revertOf: opts.revertOf } : {}),
      ...(opts.amendFinal ? { amendsFinal: true } : {}), // round 10 (A9)
      fromVersionId: restoreFrom,
      undoTargetId: edit || kind === "restore" || kind === "batch" ? baseVersionId : (src!.get("undoTargetId") ?? null),
      ...(Object.keys(lockOrigins).length ? { lockOrigins } : {}),
      ...(Object.keys(roomConfirmedAt).length ? { roomConfirmedAt } : {}),
      ...(requirementDrops.size ? { confirmedRequirementDrops: [...requirementDrops] } : {}),
    };
    // The chain (round 6 §3.1): ONE entry per committed version, in this transaction, after every read and before any
    // write. An advisor's direct edit or revert and a change applied or undone from Ask are named as such (with `via`
    // in the details), everything else by the version's kind; the change is recorded as the version stores it.
    const chainType: AuditType = opts.amendFinal
      ? "schedule.final_amended" // round 10 (A9): the kind stays in the details
      : opts.auditAction === "advisor_edit"
        ? "schedule.advisor_edit"
        : opts.auditAction === "advisor_edit_reverted"
          ? "schedule.advisor_revert"
          : opts.auditAction === "ask_change_applied"
            ? "schedule.ask_applied"
            : opts.auditAction === "ask_change_undone"
              ? "schedule.ask_undone"
              : `schedule.${kind}`;
    const metaProgram = typeof opts.auditMeta?.program === "string" ? opts.auditMeta.program : undefined;
    await appendAudit(tx, actorOf(user), {
      type: chainType,
      target: { termId: term.id, runId, versionId: vRef.id, ...(version.change?.student ? { student: version.change.student } : {}), ...(metaProgram ? { program: metaProgram } : {}) },
      details: {
        kind,
        versionNumber: number,
        parentVersionId: baseVersionId,
        change: version.change,
        ...(batchChanges.length ? { changes: batchChanges } : {}),
        via: opts.via ?? null,
        reason: savedReason,
        diffCounts: counts,
        locksChanged: lockChanges(baseState.assignments, assignments),
        ...(restored.length ? { locksRestored: restored } : {}),
        headVersionId: { before: baseVersionId, after: vRef.id },
        ...(restoreFrom ? { fromVersionId: restoreFrom } : {}),
        ...(opts.revertOf ? { revertOf: opts.revertOf } : {}),
        // round 8: the plan an Ask apply came from (its id and the request as typed; the intents stay on the version)
        ...(kind === "batch" && opts.askPlan ? { plan: { id: opts.askPlan.id, request: cutWhole(opts.askPlan.request, 300) } } : {}),
        ...(pushed.length ? { overCapacityConfirmed: pushed.map((p) => `${p.key} ${p.load}/${p.capacity}`) } : {}),
        ...overRoom,
        ...(masterConfirmed.length ? { masterLocksConfirmed: masterConfirmed } : {}),
        ...(requestedDrops.length ? { confirmedRequirementDrops: requestedDrops } : {}),
        ...opts.auditMeta,
      },
    });
    tx.create(vRef, {
      ...version,
      assignments: edit || batch?.ok ? gz(assignments) : src!.get("assignments"),
      unplaced: edit || batch?.ok ? gz(unplaced) : src!.get("unplaced"),
    });
    const runUpdate = { headVersionId: vRef.id, versionCounter: number, summary };
    tx.update(rRef, runUpdate);
    // live updates: the programs whose students this version touches
    const touched = touchedDs ? programsTouched(touchedDs, baseState, { assignments, unplaced }) : [];
    liveBump(tx, term.id, t.headRunId === runId ? { headRunId: runId, headVersionId: vRef.id, programs: touched } : { programs: touched });
    opts.alsoInTx?.(tx, { runId, versionId: vRef.id, versionNumber: number });
    const ids = { runId, versionId: vRef.id };
    const meta = {
      versionNumber: number,
      diffCounts: counts,
      locksChanged: lockChanges(baseState.assignments, assignments),
      ...(restored.length ? { locksRestored: restored } : {}),
      ...(pushed.length ? { overCapacityConfirmed: pushed.map((p) => `${p.key} ${p.load}/${p.capacity}`) } : {}),
      ...overRoom,
      ...(masterConfirmed.length ? { masterLocksConfirmed: masterConfirmed } : {}),
    };
    if (kind === "batch") {
      // round 6 §3.1: the rows the plan was computed from travel with it (at most 20, 200 characters each; round 8: each
      // cut before a character, never inside an emoji, as every cut of a text the server stores)
      const citations = Array.isArray(body.citations)
        ? body.citations.filter((c): c is string => typeof c === "string" && !!c.trim()).map((c) => cutWhole(c.trim(), 200)).slice(0, 20)
        : [];
      // round 8: a plan applied from Ask (via "ask") is recorded as ask_change_applied, its undo as ask_change_undone
      // (edits.undoAskVersion); a batch from Review's drop or a move panel stays "batch". The rows keep their kinds.
      const summaryAction: AuditAction = opts.auditAction ?? (opts.via === "ask" ? "ask_change_applied" : "batch");
      const summaryMeta = {
        ...meta,
        viaAssistant: true,
        actions: batchChanges.length,
        changes: batchChanges,
        ...(citations.length ? { citations } : {}),
        ...(opts.askPlan ? { planId: opts.askPlan.id, request: opts.askPlan.request } : {}),
        ...(opts.revertOf ? { revertOf: opts.revertOf } : {}),
        ...opts.auditMeta,
      };
      // 2026-11-19 (review of #143, LOW 5): a hand batch's summary row says the person's reason (none sent: how many
      // changes); "N changes via assistant" is for Ask's Apply
      const count = batchChanges.length;
      const summaryReason = prepared ? savedReason : handBatch ? (reason ? savedReason : `${count} change${count === 1 ? "" : "s"}${note}`) : assistantBatchReason(count);
      audit(tx, term.id, user, summaryAction, { ...ids, reason: summaryReason, meta: summaryMeta });
      countAdvisorChange(tx, term.id, user, summaryAction, summaryMeta);
      const AUDIT_KINDS = new Set(["move", "drop", "add", "swap", "override", "lock", "unlock"]);
      for (const row of batchChanges) {
        const action = row.kind === "place" ? "add" : (row.kind ?? "");
        if (!AUDIT_KINDS.has(action)) continue;
        audit(tx, term.id, user, action as AuditAction, {
          ...ids,
          student: row.student,
          course: row.course,
          from: row.from,
          to: row.to,
          reason: savedReason,
          meta: { ...meta, viaAssistant: true, batch: true },
        });
      }
    } else if (edit && change) {
      const action = opts.auditAction ?? (kind as AuditAction);
      const editMeta = { ...meta, unplacedAdded: edit.unplacedAdded,
        ...(change.alsoDrop ? { alsoDrop: change.alsoDrop, alsoFrom: edit.alsoFrom } : {}),
        ...(opts.auditAction ? { kind } : {}),
        ...opts.auditMeta };
      audit(tx, term.id, user, action, { ...ids, student: change.student, course: change.course, from: edit.from, to: edit.to, reason: savedReason, meta: editMeta });
      countAdvisorChange(tx, term.id, user, action, editMeta);
    } else if (kind === "undo") {
      const undone = undoAuditFrom(base.get("change"), base.get("kind"));
      const action = opts.auditAction ?? "undo";
      const undoMeta = { ...meta, fromVersionId: restoreFrom, ...undone.meta, ...(opts.auditAction ? { kind } : {}), ...opts.auditMeta };
      audit(tx, term.id, user, action, { ...ids, student: undone.student, course: undone.course, from: undone.from, to: undone.to, reason: savedReason || null, meta: undoMeta });
      countAdvisorChange(tx, term.id, user, action, undoMeta);
    } else {
      audit(tx, term.id, user, "restore", { ...ids, reason: savedReason || null, meta: { ...meta, scope: "version", fromVersionId: restoreFrom } });
    }
    return {
      run: { ...run, ...(plain(runUpdate) as object) } as Run,
      version: { id: vRef.id, ...(plain(version) as object) } as Version,
      assignments,
      unplaced,
    };
  });
}

// ---------- compare ----------
function parseRef(v: string | null, name: string): VersionRef {
  const [runId, versionId, extra] = (v ?? "").split(":");
  if (extra !== undefined) bad(`${name} must be <runId>:<versionId>.`);
  return { runId: checkId(runId, `${name} run id`), versionId: checkId(versionId, `${name} version id`) };
}

export async function compare(termId: string, a: string | null, b: string | null): Promise<CompareResult> {
  const refs = [parseRef(a, "a"), parseRef(b, "b")];
  const snaps = await adminDb().getAll(
    ...refs.flatMap((r) => [runRef(termId, r.runId), versionRef(termId, r.runId, r.versionId)]),
  );
  const runs = refs.map((_, i) => toRun(must(snaps[2 * i], "Run")));
  // 2026-11-05 cleanup: two versions of one run (History's usual compare) share a dataset, read once
  const datasets = new Map(runs.map((run) => [run.datasetId, loadDataset(termId, run.datasetId)]));
  const sides = await Promise.all(
    refs.map(async (r, i) => {
      const run = runs[i];
      const v = must(snaps[2 * i + 1], "Version");
      const assignments = ungz<Assignment[]>(v.get("assignments"));
      // Builder's decision 4 (2026-11-05): "over the max" is counted again for both sides with today's rule from the
      // version's own rows and the run's dataset (a version saved before counted every section of an over-full room),
      // so History compares like for like; the other figures stay as stored
      const ds = await datasets.get(run.datasetId);
      const stored: Summary = v.get("summary");
      const side: CompareSide = {
        ...r,
        runNumber: run.number,
        versionNumber: v.get("number"),
        label: run.label,
        summary: ds ? { ...stored, overCapacitySections: overMaxCount(ds.sections, assignments, ds.recordsMax) } : stored,
      };
      return { side, assignments };
    }),
  );
  const { changes, counts } = diffAssignments(sides[0].assignments, sides[1].assignments);
  return { a: sides[0].side, b: sides[1].side, changes, counts };
}

// ---------- audit log ----------
const AUDIT_PAGE = 500;
const SERVER_AUDIT_CAP = 10_000;
const CLIENT_AUDIT_CAP = 2_000;
const ADVISOR_AUDIT_CAP = 2_000;

/** Newest first, in pages of 500 (single-field cursor, no composite index), at most `cap`. */
async function newest(col: CollectionReference, cap: number) {
  const out: AuditEvent[] = [];
  let last: DocumentSnapshot | undefined;
  while (out.length < cap) {
    const q = col.orderBy("ts", "desc").limit(AUDIT_PAGE);
    const snap = await (last ? q.startAfter(last) : q).get();
    out.push(...snap.docs.map((d) => fromSnap<AuditEvent>(d)));
    if (snap.size < AUDIT_PAGE) return { events: out, truncated: false };
    last = snap.docs[snap.docs.length - 1];
  }
  return { events: out, truncated: true };
}

/**
 * Server-recorded events (newest 10,000) merged with client-asserted ones (newest 2,000), newest first. The two live
 * in separate collections, so client events can never push a server event out of view. `truncated` says a cap was
 * hit (older events stay in Firestore). ponytail: no paging past the caps; add a `before` cursor if a term needs it.
 * `after` = a server event id: only the server events recorded after it, newest first (Review's per-edit refresh;
 * a doc-snapshot cursor, so events with the same timestamp are not skipped).
 */
/** The three logs the merged list is made of: the staff log, the browser's claims, the advisors' own log. */
const auditCols = (termId: string) => [auditCol(termId), clientAuditCol(termId), advisorAuditCol(termId)];

/** Events of the three logs from `from` on (`>=`, so a caller that already holds the events at that instant drops them
 *  by id), or strictly after it, oldest first per log, merged newest first. 3 reads at least (one empty query each). */
async function auditSince(termId: string, from: Timestamp, inclusive: boolean): Promise<{ events: AuditEvent[]; truncated: boolean; asOf: string }> {
  const asOf = auditAsOf();
  const snaps = await Promise.all(
    auditCols(termId).map((col) =>
      col
        .where("ts", inclusive ? ">=" : ">", from)
        .orderBy("ts", "asc")
        .limit(AUDIT_PAGE)
        .get(),
    ),
  );
  const events = snaps.flatMap((s) => s.docs.map((d) => fromSnap<AuditEvent>(d))).sort((a, b) => b.ts.localeCompare(a.ts));
  return { events, truncated: snaps.some((s) => s.size === AUDIT_PAGE), asOf };
}

/** PR Q: how far before the moment a read starts its `asOf` is set. An event's ts is Firestore's commit time and the
 *  instant is this server's clock, so the margin covers a skew between the two; what a caller already holds comes back
 *  in the overlap and is dropped by id. */
const AS_OF_MARGIN_MS = 10_000;
/** Where a caller's next `?since=` starts, taken before the reads: every event committed before it is in this answer. */
const auditAsOf = () => new Date(serverNow() - AS_OF_MARGIN_MS).toISOString();

/** `since` (an instant, ISO): every event of the three logs at or after it, for the Review page's incremental fetch
 *  (round 6.1: it used to pass the newest event's id as `after`, and that event can be an advisor's, which lives in
 *  `audit_advisor`, so the lookup in the staff log answered 400 "Unknown audit event" after every advisor edit).
 *  `after` (an event id, any of the three logs) still works: the events strictly after that event's instant. */
export async function listAudit(termId: string, after: string | null = null, since: string | null = null): Promise<{ events: AuditEvent[]; truncated: boolean; asOf: string }> {
  if (since !== null) {
    const ms = Date.parse(since);
    if (typeof since !== "string" || !Number.isFinite(ms)) bad("since must be an instant, like 2026-10-23T18:00:00.000Z.");
    return auditSince(termId, Timestamp.fromMillis(ms), true);
  }
  if (after !== null) {
    const id = checkId(after, "after");
    const cursor = (await Promise.all(auditCols(termId).map((col) => col.doc(id).get()))).find((s) => s.exists);
    const ts = cursor?.get("ts");
    if (!(ts instanceof Timestamp)) return bad("Unknown audit event in after.");
    return auditSince(termId, ts, false);
  }
  const asOf = auditAsOf();
  const [server, client, advisor] = await Promise.all([
    newest(auditCol(termId), SERVER_AUDIT_CAP),
    newest(clientAuditCol(termId), CLIENT_AUDIT_CAP),
    newest(advisorAuditCol(termId), ADVISOR_AUDIT_CAP),
  ]);
  const events = [...server.events, ...client.events, ...advisor.events].sort((a, b) => b.ts.localeCompare(a.ts));
  return { events, truncated: server.truncated || client.truncated || advisor.truncated, asOf };
}

/** PR Q: the browser's claims a run's pages read (acknowledgements, exports, marks as sent). */
export const RUN_AUDIT_ACTIONS = ["acknowledge", "export", "mark_sent"] as const;
/** Each scoped query reads at most this many events; `truncated` says one was hit. */
const SCOPED_CAP = 2_000;
/** Recent activity: at most this many of each log. */
export const RECENT_MAX = 50;

/**
 * PR Q (the Spark plan's 50,000 reads a day): what the Dashboard, Results and Exports show, without reading the whole
 * log. Every part is optional; the answer is their events merged newest first, by id:
 *  - `runIds` (at most 2): each run's acknowledge, export and mark_sent events from audit_client, one query per run
 *    and action with two equalities and no orderBy (Firestore answers equalities from its single-field indexes, so no
 *    composite index), sorted here. Unlike the whole log's newest 2,000, it never misses an older acknowledgement;
 *  - `recent`: the newest `recent` events of each of the three logs (orderBy ts, one field), so the newest events
 *    of the merged log are all among them;
 *  - `today`: `advisorEditsToday`, the advisors' schedule changes of this New York day, from the day's counter
 *    (advisorDayRef, 1 read; 0 when no change was counted). Review of eb7414b: an `in` query on action read the term's
 *    advisor changes of every day (its cost grew all term, and at its cap with no order today's could be the ones cut);
 *    a range on ts read every staff event since midnight; action AND ts would need a composite index deployed first.
 *    The counter needs no index and costs the same on the last day of term as on the first.
 * Cost: one read per event a query returns, at least one per query.
 */
export async function scopedAudit(
  termId: string,
  opts: { runIds?: readonly string[]; recent?: number; today?: boolean },
): Promise<{ events: AuditEvent[]; truncated: boolean; asOf: string; advisorEditsToday?: number }> {
  const asOf = auditAsOf();
  const runIds = [...new Set(opts.runIds ?? [])].map((r) => checkId(r, "run id"));
  if (runIds.length > 2) bad("At most 2 runs.");
  const recent = opts.recent ?? 0;
  if (!Number.isInteger(recent) || recent < 0 || recent > RECENT_MAX) bad(`recent must be a whole number from 0 to ${RECENT_MAX}.`);
  const parts: { query: Query; cap: number | null }[] = [];
  for (const r of runIds) {
    for (const action of RUN_AUDIT_ACTIONS) parts.push({ query: clientAuditCol(termId).where("runId", "==", r).where("action", "==", action).limit(SCOPED_CAP), cap: SCOPED_CAP });
  }
  if (recent) for (const col of auditCols(termId)) parts.push({ query: col.orderBy("ts", "desc").limit(recent), cap: null });
  const [snaps, day] = await Promise.all([
    Promise.all(parts.map((p) => p.query.get())),
    opts.today ? advisorDayRef(termId, dayEt(serverNow())).get() : null,
  ]);
  const byId = new Map<string, AuditEvent>();
  for (const snap of snaps) for (const d of snap.docs) byId.set(d.id, fromSnap<AuditEvent>(d));
  const events = [...byId.values()].sort((a, b) => b.ts.localeCompare(a.ts));
  const count = day?.get("count");
  return {
    events,
    truncated: snaps.some((snap, i) => parts[i].cap !== null && snap.size >= parts[i].cap!),
    asOf,
    ...(day ? { advisorEditsToday: typeof count === "number" ? count : 0 } : {}),
  };
}

/**
 * PR Q (review of eb7414b): one student's events, for Review's "History for <student>" (it shows the events whose
 * `student` is that student). One equality per log and no orderBy (a single-field index, no composite), sorted here,
 * newest first: the staff log and the advisors' log. audit_client is not read: every browser claim is written with
 * `student: null` (postAudit), so none would ever match. Every server event has the field (audit() writes it, null
 * when the event names no student), so the equality misses none. Unlike the whole log's newest 10,000, it never misses
 * an older event of the student. Cost: one read per event, at least one per log.
 */
export async function studentAudit(termId: string, student: unknown): Promise<{ events: AuditEvent[]; truncated: boolean; asOf: string }> {
  const aid = str(student, "student", 80);
  if (hasLoneHalf(aid)) bad(HALF_REFUSAL); // round 7: a query by it was a raw 500
  const asOf = auditAsOf();
  const snaps = await Promise.all([auditCol(termId), advisorAuditCol(termId)].map((col) => col.where("student", "==", aid).limit(SCOPED_CAP).get()));
  const events = snaps.flatMap((s) => s.docs.map((d) => fromSnap<AuditEvent>(d))).sort((a, b) => b.ts.localeCompare(a.ts));
  return { events, truncated: snaps.some((s) => s.size >= SCOPED_CAP), asOf };
}

const AUDIT_EXTRA = { export: "file", copy_ids: "sectionKey", acknowledge: "item", mark_sent: "program" } as const;

/**
 * Client-asserted events ("recorded by the browser"); the server stamps actor and ts. Allowed on final terms.
 * Bounded: the value must name something real (a section the version assigns, a program of the run's dataset, a
 * known file or pre-flight item), and the doc id is a hash of (actor, action, run, version, value) written with
 * create(), so a repeat returns the first event instead of adding one.
 */
export async function postAudit(user: User, term: SeatsTerm, body: Record<string, unknown>): Promise<AuditEvent> {
  const termId = term.id;
  const action = oneOf(body.action, "action", Object.keys(AUDIT_EXTRA) as (keyof typeof AUDIT_EXTRA)[]);
  const extra = AUDIT_EXTRA[action];
  for (const k of Object.keys(body)) {
    if (!(["action", "runId", "versionId", extra] as string[]).includes(k)) bad(`Unexpected field "${k}".`);
  }
  const runId = checkId(body.runId, "runId");
  const versionId = checkId(body.versionId, "versionId");
  const x = body[extra];
  const advisor = extra === "file" && typeof x === "string" ? /^advisor_([A-Za-z0-9_-]{1,40})\.xlsx$/.exec(x)?.[1] : undefined;
  const value =
    extra === "file"
      ? advisor
        ? (x as string)
        : oneOf(x, "file", AUDIT_FILES)
      : extra === "item"
        ? isProblemId(x)
          ? x
          : oneOf(x, "item", PREFLIGHT_IDS)
        : str(x, extra, 60);
  // round 7 (review of PR 170): a lone half of a surrogate pair is never what the server stores. In an unplaced line's
  // id (a long reason cut inside an emoji, as problem-id.ts did before round 7) it matched the version's own id, the
  // event was saved with U+FFFD in its place, and the line never showed as acknowledged; in a short text Firestore
  // refuses it (a raw 500). Refused in words, before anything is read or written.
  if (hasLoneHalf(value)) bad(`${extra} holds half of a character (part of an emoji), so it can't be saved. Reload the page, then try again.`);
  const [r, v] = await adminDb().getAll(runRef(termId, runId), versionRef(termId, runId, versionId));
  must(r, "Run");
  must(v, "Version");
  if (extra === "sectionKey" && !ungz<Assignment[]>(v.get("assignments")).some((a) => a[2] === value)) {
    bad("sectionKey must be a section this version assigns students to.");
  }
  // a problem id must name a pattern this version has (as sectionKey must): a clashing pair of its sections in
  // hardConflicts' sorted order, one of its sections, or one of its unplaced rows' course and reason
  if (extra === "item" && isProblemId(value)) {
    const at = value.indexOf(":");
    const kind = value.slice(0, at);
    const rest = value.slice(at + 1);
    const keys = new Set(ungz<Assignment[]>(v.get("assignments")).map((a) => a[2]));
    const real =
      kind === "conflict"
        ? ((parts) => parts.length === 2 && parts[0] < parts[1] && parts.every((k) => keys.has(k)))(rest.split("|"))
        : kind === "over_max"
          ? rest.includes(" · ")
            ? // 2026-11-19 (build plan 8.2): a room is accepted on its own id, the label and the numbers of a room this
              // version has past its seats with the seats now (roomAcceptKey; roomEventLabel's " · ", never a
              // section's key), so an accept names the amount shown. Read before the transaction below: an
              // acknowledgement gates nothing (Mark final checks the rooms itself, by key).
              await (async () => {
                const ds = await withSeatsNow(term, (await loadDataset(termId, r.get("datasetId"))) ?? notFound("Dataset"));
                return overMaxEvents(ds.sections, ungz<Assignment[]>(v.get("assignments")), ds.recordsMax).some((e) => e.kind === "room" && roomAcceptKey(e) === rest);
              })()
            : keys.has(rest)
          : kind === "fire"
            ? // EGM review (2026-11-11): the students the run's fire limit transferred from one section to another
              fireLimitOfRun(r).some((f) => f.to && fireProblemId(f.from, f.to) === value)
            : ungz<Unplaced[]>(v.get("unplaced")).some(([, course, reason]) => unplacedProblemId(course, reason) === value);
    if (!real) bad("item must name a problem this version has.");
  }
  const program = extra === "program" ? value : advisor;
  if (program !== undefined) {
    const ds = (await loadDataset(termId, r.get("datasetId"))) ?? notFound("Dataset");
    if (!ds.programs.some((p) => p.name === program)) bad("That program is not in this run's dataset.");
  }
  const ref = clientAuditCol(termId).doc(sha256Hex([user.email, action, runId, versionId, value].join("\n")).slice(0, 32));
  // One transaction (round 6 §3.1): the browser's claim of a file it built or ids it copied is a chain entry
  // (data.export_client_reported) written together with the audit_client doc; a repeat claim with the same id finds the
  // doc and writes nothing, so it never adds a second entry. Acknowledging a pre-flight item and marking program files
  // as sent are workflow steps, recorded as term.* entries.
  const type: AuditType = extra === "file" || extra === "sectionKey" ? "data.export_client_reported" : action === "acknowledge" ? "term.acknowledged" : "term.marked_sent";
  await adminDb().runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) return;
    await appendAudit(tx, actorOf(user), {
      type,
      target: { termId, runId, versionId, ...(extra === "file" ? { file: value } : {}), ...(program !== undefined ? { program } : {}) },
      details: { action, [extra]: value, claimedBy: "browser" },
    });
    audit(tx, termId, user, action, { runId, versionId, meta: { [extra]: value } }, ref);
  });
  return fromSnap<AuditEvent>(await ref.get());
}

// ---------- access (super admins only; contract §3 "Access") ----------
function personFromDoc(id: string, data: Record<string, unknown>): AccessPerson {
  return {
    email: id,
    name: typeof data.name === "string" ? data.name : null,
    role: data.role === "superadmin" || data.role === "admin" || data.role === "editor" || data.role === "viewer" ? data.role : "editor",
    download: data.role === "superadmin" || downloadOf(data), // effective: a super admin always downloads
    // round 9: only a super admin row can be a co-owner (verifyUser reads it the same way)
    ...(data.role === "superadmin" && data.coOwner === true ? { coOwner: true } : {}),
    addedBy: String(data.addedBy ?? ""),
    addedAt: String(data.addedAt ?? ""),
    updatedBy: String(data.updatedBy ?? ""),
    updatedAt: String(data.updatedAt ?? ""),
  };
}

/** Round 9 review: an advisor's own schedule changes (advisor_edit / advisor_revert / advisor_ask_change, up to 60 an
 *  hour each) go to their workspace's workspaces/{ws}/advisor_activity, not access_log, so they never push a staff,
 *  co-owner or grant row out of the access_log window (like audit_advisor beside a term's audit). Same row shape as an
 *  access_log entry. One subcollection per workspace keeps a single-field orderBy per query (no composite index), and
 *  one busy workspace never crowds another's rows out. */
export const advisorActivityCol = (workspaceId: string) => adminDb().collection("workspaces").doc(workspaceId).collection("advisor_activity");
/** Each list (the staff log, the advisor activity) keeps its own window of this many rows. */
export const ACCESS_LOG_WINDOW = 200;
const newestFirst = (a: { ts: string }, b: { ts: string }) => String(b.ts ?? "").localeCompare(String(a.ts ?? ""));

/** The newest ACCESS_LOG_WINDOW advisor activity rows of these workspaces (null: every workspace), newest first. */
export async function recentAdvisorActivity(workspaceIds: Iterable<string> | null): Promise<AccessLogEntry[]> {
  const ids = workspaceIds === null ? (await adminDb().collection("workspaces").listDocuments()).map((r) => r.id) : [...workspaceIds];
  const lists = await Promise.all(
    ids.map((ws) =>
      advisorActivityCol(ws)
        .orderBy("ts", "desc")
        .limit(ACCESS_LOG_WINDOW)
        .get()
        .then((s) => s.docs.map((d) => fromSnap<AccessLogEntry>(d)))
        .catch(() => [] as AccessLogEntry[]),
    ),
  );
  return lists.flat().sort(newestFirst).slice(0, ACCESS_LOG_WINDOW);
}

/** People with access (sorted by email), the App owner line (round 6: one doc, no row), the newest 200 access_log
 *  entries and (round 9 review) the newest 200 advisor activity rows, merged newest first. Round 10 (O2): whether a
 *  platform operator is configured (the server setting only, never its address; no read). */
export async function listAccess(): Promise<AccessList> {
  const db = adminDb();
  const people = await db.collection("access").get();
  const [log, activity] = await Promise.all([
    db
      .collection("access_log")
      .orderBy("ts", "desc")
      .limit(ACCESS_LOG_WINDOW)
      .get()
      .catch(() => ({ docs: [] as typeof people.docs })),
    recentAdvisorActivity(null),
  ]);
  const owner = await readOwner();
  // Advisor rows (brief 4) live in the same collection but are never staff: the Advisors panel lists them.
  const rows = people.docs
    .filter((d) => d.get("role") !== "advisor")
    .map((d) => personFromDoc(d.id, plain(d.data()) as Record<string, unknown>))
    .sort((a, b) => a.email.localeCompare(b.email));
  return {
    owner: owner ? { email: owner.email, since: owner.since.toDate().toISOString(), pendingTo: owner.pendingTo?.email ?? null } : null,
    people: rows,
    log: [...log.docs.map((d) => fromSnap<AccessLogEntry>(d)), ...activity].sort(newestFirst),
    operatorConfigured: operatorEmail() !== null,
  };
}

/** Listed staff for the workspace invite picker: the `access` docs only (no access log), since this runs on every
 *  sign-in. The App owner is listed too (round 6: they have no row, but can be invited into a workspace). */
export async function listStaffDirectory(owner: { email: string } | null = null): Promise<StaffPerson[]> {
  const people = await adminDb().collection("access").get();
  const rows: StaffPerson[] = people.docs
    .filter((d) => d.get("role") !== "advisor") // advisors are never staff and never invited into a workspace
    .map((d) => {
      const { email, name, role } = personFromDoc(d.id, plain(d.data()) as Record<string, unknown>);
      return { email, name, role };
    });
  if (owner && !rows.some((p) => p.email === owner.email)) rows.push({ email: owner.email, name: null, role: "superadmin" });
  return rows.sort((a, b) => a.email.localeCompare(b.email));
}

/** What a staff add/update/remove did (the route words the answer). */
export interface AccessChange {
  previousRole: Role | null;
  role: Role | null;
  /** Round 6 §12 item 6: the workspace a newly added staff member joined, or why they didn't (add only; null otherwise). */
  workspaceNote: string | null;
}

/** The workspace role a staff role gets when the Access page puts someone into the adder's workspace (§12 item 6):
 *  admins (and super admins) administer it, editors and read-only viewers edit (a viewer's "read only" lives on the
 *  staff row, R5-13, so the membership can't widen it). */
export const workspaceRoleForStaff = (role: Role | null): "admin" | "editor" => (role === "admin" || role === "superadmin" ? "admin" : "editor");

/** The note the Access page shows after an add (plain words; the UI shows it next to the email note). Round 10 review:
 *  "operator" is the platform operator's add, which joins no workspace (it owns none to put them in). */
export const joinedWorkspaceNote = (email: string, workspace: { name: string } | null, outcome: "joined" | "already" | "none" | "operator", role: "admin" | "editor" = "editor"): string =>
  outcome === "none"
    ? `${email} wasn't added to a workspace, because you don't have one yet. Once you do, add them from its Members list.`
    : outcome === "operator"
      ? `${email} wasn't added to a workspace; add them from a workspace's Members list.`
      : outcome === "already"
        ? `${email} is already in ${workspace!.name}.`
        : `${email} joined ${workspace!.name} (${role === "admin" ? "admin" : "can edit"}), so they see its terms.`;

/** Round 9: the guard on demoting or removing a super admin row, inside the change's transaction (reads only):
 *    - the last super admin row can't be removed or demoted: the App owner (no row) doesn't count, and neither does a
 *      row sign-in never honours (not .edu) or one a pending ownership transfer deletes when it completes (round 9
 *      review); the super admin rows are in the transaction's read set, so two removals at the same moment can't
 *      leave none;
 *    - a co-owner can be demoted or removed only by the App owner (and the change clears the flag);
 *    - the page must have asked first: without `confirm: true` the answer is 409 "confirm_required", nothing written.
 *  The order matters: what can't happen at all is said before asking to confirm it. */
export const LAST_SUPER_ADMIN = (email: string) => `${email} is the last super admin. Make someone else a Super admin first.`;
/** Round 9 review: the other super admin rows are all going with the pending ownership transfer (its recipient's, its
 *  list to remove), so they don't count. */
export const LAST_SUPER_ADMIN_PENDING = (email: string) =>
  `${email} is the last super admin once the pending ownership transfer completes (it removes the recipient's row). Make someone else a Super admin first.`;
export const CO_OWNER_OWNER_ONLY = "Only the App owner can demote or remove a co-owner.";
export const confirmSuperAdminLoss = (email: string, kind: "remove" | "demote", coOwner: boolean) =>
  `${email} is a super admin${coOwner ? " and a co-owner" : ""}. Confirm to ${kind === "remove" ? "remove their access" : "change their role"}.`;
async function guardSuperAdminLoss(tx: Transaction, callerIsOwner: boolean, owner: OwnerDoc | null, email: string, kind: "remove" | "demote", coOwner: boolean, confirmed: boolean): Promise<void> {
  const supers = await tx.get(adminDb().collection("access").where("role", "==", "superadmin"));
  const others = supers.docs.filter((d) => d.id !== email && accessEmail(d.id) === d.id && isEduEmail(d.id));
  if (others.length === 0) conflict(LAST_SUPER_ADMIN(email));
  // round 9 review: a pending transfer deletes its recipient's row (and its list's) when it completes; those don't count
  const leaving = await rowsLeavingIn(tx, owner);
  if (others.every((d) => leaving.has(d.id))) conflict(LAST_SUPER_ADMIN_PENDING(email));
  if (coOwner && !callerIsOwner) throw new HttpError(403, CO_OWNER_OWNER_ONLY);
  if (!confirmed) throw new HttpError(409, confirmSuperAdminLoss(email, kind, coOwner), "confirm_required");
}

/** Round 10 (O1, owner decision 2): adding a super admin, or making a row one, takes one step but is confirmed: without
 *  `confirm: true` the answer is 409 "confirm_required" with this sentence, and nothing is written. No cap and no fresh
 *  sign-in (decisions); the chain and the Access log record `confirmed`. */
export const confirmSuperAdminGrant = (email: string) =>
  `${email} would become a super admin, who manages this staff list (other super admins included). Confirm to give them super admin.`;

/** Round 10 (O1): the workspace a staff add names (`workspaceId`, optional): one the caller administers (the owner or an
 *  admin of it, checked like a workspace member add; the platform operator administers every one), else 404. Not
 *  named: the adder's own (homeWorkspace; the operator's: none, so the person joins no workspace). */
async function addWorkspace(user: SignedIn, requested: unknown): Promise<Workspace | null> {
  if (requested === undefined || requested === null || requested === "") return homeWorkspace(user);
  const id = checkId(requested, "workspace id");
  const ws = (await listWorkspaces(user)).find((w) => w.id === id && (w.role === "owner" || w.role === "admin"));
  return ws ?? notFound("That workspace");
}

/** add / update / remove one access/{email} doc plus an append-only access_log entry. Staff must be .edu. The App
 *  owner has no row and can't be given one here (their powers come from system/owner, read only when no row exists).
 *  While an ownership transfer is pending, the recipient's row can't be changed or removed: cancel the transfer.
 *  Round 6: every change writes its chain entries (access.added / role_changed / permissions_changed / updated /
 *  removed) in the same transaction; a new staff member also joins the adder's workspace (the one they own, else their
 *  first) in that transaction, with workspace.member_added (§12 item 6: a removed and re-added person used to come
 *  back to "No terms yet", because the removal dropped every membership and the add wrote only the row); a removal
 *  drops every membership in the transaction too, with workspace.member_removed per workspace. */
export async function changeAccess(user: User, body: Record<string, unknown>): Promise<AccessChange> {
  if (loneHalfIn(body)) bad(HALF_REFUSAL); // round 8: a name with a lone half of a surrogate pair (a raw 500 before)
  const action = oneOf(body.action, "action", ["add", "update", "remove"] as const);
  const email = accessEmail(body.email) ?? bad("Enter one exact email address, like name@andrew.cmu.edu.");
  /** The App owner has no row (add: 400; anything else: 404), and the recipient of a pending transfer is frozen for
   *  every caller (409). Run on the copy read BEFORE the transaction (a plain refusal: nothing written, and this
   *  instance's pending-transfer memo refreshed) and AGAIN on the copy the transaction itself reads (round 6.1 fix 1):
   *  initiate writes system/owner, so a transfer started between the two reads makes this transaction's commit fail
   *  and its callback re-run, and the re-run sees the pending recipient. Before, a remove that lost that race by a
   *  moment deleted the recipient's row under a pending transfer (QA 1.11c). */
  const refuseOwnerRows = (o: OwnerDoc | null): void => {
    if (o?.email === email) {
      if (action === "add") bad("That address is the App owner; it has every power already and needs no row.");
      notFound("That person");
    }
    if (o?.pendingTo?.email === email && action !== "add") conflict(pendingRecipientMessage(email));
  };
  refuseOwnerRows(await readOwner());
  if (action === "add") {
    const err = staffAddError(email);
    if (err) bad(err);
  }
  let role: Role | null = null;
  // round 10 (O1): Add takes any staff role; a super admin only after the page asked (confirmSuperAdminGrant, below)
  if (action === "add") role = oneOf(body.role, "role", STAFF_ROLES);
  // An update without a role keeps the stored one (round 5): the Download/export box sends only `download`, so it can
  // never write back a role another super admin changed after this page loaded.
  else if (action === "update") role = body.role === undefined && typeof body.download === "boolean" ? null : oneOf(body.role, "role", STAFF_ROLES);
  // round 10 (O1): every add and update is a .edu address, a super admin too (the round 2 exemption is gone)
  if (action !== "remove") {
    const err = staffAddError(email);
    if (err) bad(err);
  }
  // round 9: co-owners are chosen with the Co-owner box (POST /api/owner/co-owners, the App owner only), never here
  if (body.coOwner !== undefined) bad("Co-owners are chosen with the Co-owner box, by the App owner only.");
  if (body.confirm !== undefined && typeof body.confirm !== "boolean") bad("confirm must be true or false.");
  const confirmed = body.confirm === true;
  // round 10 (O1): an add as super admin is asked before anything is read in the transaction (a promote, inside it)
  if (action === "add" && role === "superadmin" && !confirmed) throw new HttpError(409, confirmSuperAdminGrant(email), "confirm_required");
  const nameIn = body.name !== undefined ? accessName(body.name) : undefined;
  if (body.name !== undefined && nameIn === undefined) bad("Name is optional and must be at most 80 characters.");
  // "Allow download/export" (round 5): on for staff unless unticked; a super admin always has it.
  if (body.download !== undefined && typeof body.download !== "boolean") bad("Allow download/export must be on or off.");
  const downloadIn = action === "remove" ? undefined : (body.download as boolean | undefined);
  // §12 item 6: the workspace a new staff member joins is the adder's (read before the transaction: listing it may
  // create the App owner's personal workspace, in its own transaction); round 10 (O1): or the one the add names
  if (action !== "add" && body.workspaceId !== undefined) bad("A workspace is named on Add only.");
  const home = action === "add" ? await addWorkspace(user as SignedIn, body.workspaceId) : null;

  const db = adminDb();
  const ref = db.collection("access").doc(email);
  const result = await db.runTransaction(async (tx): Promise<AccessChange> => {
    // round 6.1 fix 1: the owner record is in this transaction's read set (1 read), so the commit can't stand on an
    // older copy than a concurrent initiate / cancel / completion wrote; the checks run on what was read here
    const owner = await readOwnerIn(tx);
    refuseOwnerRows(owner);
    const snap = await tx.get(ref);
    // 2026-11-19 (review of #142): the route let the caller in on a role this instance may remember for up to a minute
    // (firebaseAdmin AUTH_CACHE_MS), so their own row is read here, in the transaction (1 read; none when it is the
    // row being changed): a super admin removed or demoted elsewhere changes nobody's access. The App owner and the
    // operator have no row. The App owner is also told by the owner record read above: a handover that completed on
    // another instance leaves this one remembering the new owner's old row for up to that minute.
    const ownerNow = !!owner && tokenMatchesOwner(user.claims ?? { uid: user.uid }, owner);
    if (!ownerNow && !isOperator(user)) {
      const mine = user.email === email ? snap : await tx.get(db.collection("access").doc(user.email));
      if (mine.get("role") !== "superadmin") throw new HttpError(403, "Only a super admin can manage access.");
    }
    const wasAdvisor = snap.get("role") === "advisor";
    const previousRole = (snap.get("role") as Role | undefined) ?? null;
    // per attempt (Firestore re-runs this callback after an aborted commit): an update without a role keeps the role
    // stored NOW, never one read on an earlier attempt; nothing outside is assigned in here
    const nextRole: Role | null = action === "update" && role === null ? previousRole : role;
    const previousName = typeof snap.get("name") === "string" ? (snap.get("name") as string) : null;
    if (action === "add" && snap.exists && !wasAdvisor) conflict("That person already has access.");
    if (action !== "add" && !snap.exists) notFound("That person");
    // Staff wins (brief 4): changing or removing an advisor row happens under Advisors, not here.
    if (action !== "add" && wasAdvisor) bad("That address is an advisor. Change or remove it under Advisors on this page.");
    // round 9: demoting or removing a super admin (a co-owner included) is guarded, before any write
    const wasCoOwner = previousRole === "superadmin" && snap.get("coOwner") === true;
    const losesSuper = previousRole === "superadmin" && (action === "remove" || (action === "update" && nextRole !== "superadmin"));
    if (losesSuper) await guardSuperAdminLoss(tx, ownerNow, owner, email, action === "remove" ? "remove" : "demote", wasCoOwner, confirmed);
    // round 10 (O1): making a row a super admin is confirmed too (an add was asked before the transaction)
    const grantsSuper = nextRole === "superadmin" && previousRole !== "superadmin" && action !== "remove";
    if (grantsSuper && !confirmed) throw new HttpError(409, confirmSuperAdminGrant(email), "confirm_required");
    /** What the chain and the Access log add for a guarded change (round 9): it was confirmed, and the row was a co-owner;
     *  round 10 (O1): a super admin granted (added or promoted) was confirmed too. */
    const guarded = losesSuper ? { confirmed: true, ...(wasCoOwner ? { coOwner: true } : {}) } : grantsSuper ? { confirmed: true } : {};
    // the workspace reads (Firestore wants every read before any write): the membership to write on an add, the
    // memberships to drop on a remove
    const userSnap = action === "update" ? null : await tx.get(userDocRef(email));
    const member = home ? await tx.get(memberRef(home.id, email)) : null;
    const memberships = action === "remove" && userSnap ? workspaceIdsOf(userSnap) : [];
    const now = FieldValue.serverTimestamp();
    const before = snap.exists && !wasAdvisor ? permissionsOf(previousRole, snap.data()) : null;
    const grant = wasAdvisor ? parseAdvisorDoc(email, snap.data()) : null;
    const events: AuditInput[] = [];
    let workspaceNote: string | null = null;
    let joinRole: "admin" | "editor" | null = null;
    if (action === "add") {
      if (wasAdvisor) {
        events.push({
          type: "access.removed",
          target: { email, ...(grant?.workspaceId ? { workspaceId: grant.workspaceId } : {}) },
          details: { previousRole: "advisor", via: "staff_add", programs: grant?.programs ?? [], terms: grant?.terms ?? [], expiresAt: grant?.expiresAt || null },
        });
      }
      events.push({ type: "access.added", target: { email }, details: { role: nextRole, name: nameIn ?? null, download: downloadIn ?? true, wasAdvisor, ...guarded } });
      if (!home) workspaceNote = joinedWorkspaceNote(email, null, isOperator(user) ? "operator" : "none");
      else if (member && ["owner", "admin", "editor"].includes(String(member.get("role")))) workspaceNote = joinedWorkspaceNote(email, home, "already");
      else {
        joinRole = workspaceRoleForStaff(nextRole);
        events.push({ type: "workspace.member_added", target: { workspaceId: home.id, email }, details: { role: joinRole, via: "access_add", workspace: home.name, invitedBy: user.email } });
        workspaceNote = joinedWorkspaceNote(email, home, "joined", joinRole);
      }
    } else if (action === "update") {
      const after = permissionsOf(nextRole, { download: downloadIn ?? downloadOf(snap.data()) });
      const permissionsChanged = !!before && (before.canEdit !== after.canEdit || before.canDownload !== after.canDownload);
      if (nextRole !== previousRole) events.push({ type: "access.role_changed", target: { email }, details: { before: previousRole, after: nextRole, ...guarded } });
      if (permissionsChanged) events.push({ type: "access.permissions_changed", target: { email }, details: { before, after } });
      if (nextRole === previousRole && !permissionsChanged) {
        events.push({ type: "access.updated", target: { email }, details: { name: { before: previousName, after: nameIn ?? previousName }, download: downloadIn ?? downloadOf(snap.data()) } });
      }
    } else {
      events.push({ type: "access.removed", target: { email }, details: { previousRole, name: previousName, workspaces: memberships, ...guarded } });
      for (const workspaceId of memberships) events.push({ type: "workspace.member_removed", target: { workspaceId, email }, details: { via: "access_remove" } });
    }
    // the chain (round 6 §3.1): once, after every read and before any write
    await appendAudit(tx, actorOf(user), events);
    if (action === "add") {
      const staffRow = { role: nextRole, name: nameIn ?? null, download: downloadIn ?? true, addedBy: user.email, addedAt: now, updatedBy: user.email, updatedAt: now };
      if (wasAdvisor) {
        // Staff wins: the advisor row becomes this staff row (its programs, terms and end date are gone), and the
        // access log records the advisor removal next to the add.
        // Same shape as advisor-store's entries: ISO dates (the row holds a Timestamp) and the workspace, so the
        // owner sees the removal in their advisor log too.
        tx.set(ref, staffRow);
        tx.create(db.collection("access_log").doc(), {
          workspaceId: grant?.workspaceId ?? "",
          ts: now,
          actor: user.email,
          action: "advisor_remove",
          via: "staff_add", // became staff: not "your advisor access was removed" at sign-in (lastAdvisorRemoval)
          email,
          role: null,
          previousRole: "advisor",
          name: previousName,
          previousName,
          programs: grant?.programs ?? [],
          terms: grant?.terms ?? [],
          newestTermOnly: grant?.newestTermOnly === true,
          expiresAt: grant?.expiresAt || null,
          previousExpiresAt: null,
        });
      } else {
        tx.create(ref, staffRow);
      }
      if (home && joinRole && userSnap) stageMembership(tx, home.id, email, joinRole, user.email, userSnap);
    } else if (action === "update") {
      const patch: Record<string, unknown> = { role: nextRole, updatedBy: user.email, updatedAt: now };
      if (wasCoOwner && losesSuper) patch.coOwner = false; // round 9: no longer a super admin, so no longer a co-owner
      if (nameIn !== undefined) patch.name = nameIn;
      if (downloadIn !== undefined) patch.download = downloadIn;
      tx.set(ref, patch, { merge: true });
      // Access (edit / read only) or "Allow download/export" changed: one permissions_changed entry, before and after.
      const after = permissionsOf(nextRole, { download: downloadIn ?? downloadOf(snap.data()) });
      if (before && (before.canEdit !== after.canEdit || before.canDownload !== after.canDownload)) {
        tx.create(db.collection("access_log").doc(), {
          ts: now,
          actor: user.email,
          action: "permissions_changed",
          email,
          role: nextRole,
          previousRole,
          access: after.canEdit ? "edit" : "read",
          previousAccess: before.canEdit ? "edit" : "read",
          download: after.canDownload,
          previousDownload: before.canDownload,
        });
      }
    } else {
      if (snap.exists) tx.delete(ref);
      tx.delete(db.collection("ask_prefs").doc(email)); // what Ask remembered goes with the access, same commit (round 5 §6a)
      tx.delete(db.collection("user_prefs").doc(email)); // round 11: the walkthrough flag goes too
      if (userSnap) stageAllMembershipRemovals(tx, email, memberships, userSnap); // no workspace can be reopened (was a post-commit step)
    }
    tx.create(db.collection("access_log").doc(), {
      ts: now,
      actor: user.email,
      action,
      email,
      role: nextRole,
      previousRole: wasAdvisor ? null : previousRole, // the advisor_remove entry above carries the advisor side
      name: nameIn ?? previousName,
      previousName,
      ...(action === "add" ? { access: nextRole === "viewer" ? "read" : "edit", download: downloadIn ?? true } : {}),
      ...guarded,
    });
    return { previousRole, role: nextRole, workspaceNote };
  });
  const { previousRole: oldRole, role: newRole } = result;
  forgetWorkspaces(email); // this instance lists the joined or dropped workspaces at once
  // Removed or lowered (round 4b): signed out everywhere at once. Last, after the change's Firestore writes, so a slow
  // Firebase Auth call can't hold them up. Never fatal for the change (the revoke has its own best-effort entry).
  if (action === "remove") await revokeSessions(user, email, { reason: "removed", role: null, previousRole: oldRole });
  if (action === "update" && isStaffRole(oldRole) && !hasRole(newRole, oldRole)) {
    await revokeSessions(user, email, { reason: "downgraded", role: newRole, previousRole: oldRole });
  }
  return result;
}
