// Server only (round 5 §3, §6b). The one check-apply-save path for a single student's section change, and its revert,
// shared by Erin's approval of a change request, an advisor's direct edit ("Can edit") and a change applied from an Ask
// proposal (advisors and staff). Seats, time conflicts, the student's plan and the engine's alternatives are checked on
// the CURRENT head every time (checkChangeRequest), and every change is an ordinary version saved through
// createVersion: the run's STALE check, the audit event, History's Undo/Restore, and the live counter in the same
// transaction.
import { applyChange, checkChangeRequest, reconcileRequirements, requirementDropsForRows, type ChangeCheck } from "./advisor-scope";
import { EDITS_PER_HOUR } from "./advisors";
import { parseAskPlanRecord } from "./ask-plan";
import { cutWhole } from "./choices";
import { consumeQuota } from "./assistant-rate";
import { confirmedKeysOf, confirmedRoomsOf, pushedText } from "./capacity";
import { OVER_MAX, OVER_ROOM, overRoomQuestion, roomPushKey, saveSeats } from "./validator";
import { sectionGroupLoads } from "./over-max";
import { hardConflicts, pairOf } from "./final-check";
import { adminDb, HttpError, requireTerm, type User } from "./firebaseAdmin";
import { createVersion, getDataset, getRun, getVersion, listAskVersions, listOwnVersions, serverSummary, STALE, withSeatsNow, type VersionOpts } from "./store";
import type { AskHistoryItem, AskUndoResult, Assignment, Dataset, Term, Unplaced, Version, VersionChange, VersionData, VersionKind } from "./types";

export interface HeadState {
  run: Awaited<ReturnType<typeof getRun>>;
  version: Awaited<ReturnType<typeof getVersion>>;
  dataset: Dataset;
}

/** The term's head run, its head version and dataset (both cached once read: immutable), or null before any run. The
 *  dataset's room seats are the ones every save on the run is held to (store.ts withSeatsNow: the lower of the run's
 *  and the Rooms page's now), so a plan Ask makes, a checked change and its summary read the seats the save re-checks
 *  them against (PR 4a review finding 1: a plan made from the stored seats was refused as ASK_PLAN_MISMATCH on Apply,
 *  every time, once its room was lowered). `seatsNow: false`: the stored seats, for a reader that only looks up where
 *  students are (one workspace read fewer). */
export async function headState(term: Term, opts: SeatsOpt = {}): Promise<HeadState | null> {
  if (!term.headRunId) return null;
  const run = await getRun(term.id, term.headRunId);
  const [version, ds] = await Promise.all([getVersion(term.id, run.id, run.headVersionId), getDataset(term.id, run.datasetId)]);
  return { run, version, dataset: opts.seatsNow === false ? ds.dataset : opts.failClosed ? await withSeatsNow(term, ds.dataset) : await seatsNowOr(term, ds.dataset) };
}
export interface SeatsOpt {
  /** false: the run's stored room seats (no capacities read); default: the seats a save reads (withSeatsNow). */
  seatsNow?: boolean;
  /** PR 4a.1: when the saved seats can't be read, fail (the advisors' reads: advisor-store.ts advisorRun) instead of
   *  falling back to the run's own seats, which can be higher than a room's now */
  failClosed?: boolean;
}

/** PR 4a.1 (the one rule for a read that SHOWS seats, the advisors' view and its live refresh): the seats a save reads
 *  (withSeatsNow), or, when the saved seats can't be read, the run's dataset with `seatsUnknown`: the page then shows
 *  "seats unknown" (no seat count), never the run's own, which can be higher than a room's now. */
export async function seatsNowOrUnknown(term: Pick<Term, "id" | "workspaceId" | "latestDatasetId">, ds: Dataset): Promise<{ dataset: Dataset; seatsUnknown: boolean }> {
  try {
    return { dataset: await withSeatsNow(term, ds), seatsUnknown: false };
  } catch {
    return { dataset: ds, seatsUnknown: true };
  }
}

/** `ds` with the seats a save reads (withSeatsNow); the stored dataset when the saved capacities can't be read (a save
 *  reads them again itself and fails closed, so a read here never lets a save through). */
export const seatsNowOr = (term: Pick<Term, "id" | "workspaceId" | "latestDatasetId">, ds: Dataset): Promise<Dataset> => withSeatsNow(term, ds).catch(() => ds);

export type ChangeOk = Extract<ChangeCheck, { ok: true }>;
export type Saved = Awaited<ReturnType<typeof createVersion>>;

/**
 * Check one section change on the head and save it as a version. Same course: a move (placed before) or an add (was
 * unplaced). An alternative course: a swap when the original was placed, else an add that also drops the original's
 * unplaced row (checkEdit allows exactly that pair). The new placement is locked, so a re-run keeps it. A refused
 * check is a 409 worded by `refused` (the state doesn't allow it now; the same request may pass later).
 */
export async function applyCheckedChange(
  user: User,
  term: Term,
  head: HeadState,
  req: { student: string; course: string; to: string },
  reason: string,
  refused: (why: string) => string = (why) => why,
  opts: VersionOpts = {},
): Promise<{ check: ChangeOk; saved: Saved }> {
  const c = checkChangeRequest(head.dataset, head.version.assignments, head.version.unplaced, req);
  if (!c.ok) throw new HttpError(409, refused(c.reason));
  // round 4 (review, 2026-11-22): with the dataset, the student's requirement rows are read as Mark final reads them
  // (advisor-scope.ts reconcileRequirements), as Review's move op does (overrides.reconcile_requirements)
  const next = applyChange(head.version.assignments as Assignment[], head.version.unplaced as Unplaced[], { student: req.student, course: req.course, toCourse: c.toCourse, to: req.to }, head.dataset);
  const summary = serverSummary(head.version.version.summary, head.dataset, next.assignments, next.unplaced);
  const kind: VersionKind = c.kind === "switch" ? (c.from ? "swap" : "add") : c.kind === "add" ? "add" : "move";
  const change = c.kind === "switch" ? { student: req.student, course: c.toCourse, alsoDrop: req.course } : { student: req.student, course: req.course };
  const saved = await createVersion(
    user,
    term,
    head.run.id,
    // round 9 (review of round 8): the composed reason ("Advisor edit (<email>): …", "Advisor request (<email>): …") is
    // cut before a character (choices.ts cutWhole): a cut at 500 UTF-16 units kept half of an emoji, and createVersion
    // refused the edit, the Ask apply or the approval in words, the request left pending
    { kind, baseVersionId: head.run.headVersionId, reason: cutWhole(reason, 500), assignments: next.assignments, unplaced: next.unplaced, summary, change },
    { ...actOpts(opts), requireHeadRun: true },
  );
  return { check: c, saved };
}

/** 2026-11-09: a single checked change names its student and section itself (an approved request, an advisor's or
 *  Ask's one change, a revert), so a Master-sheet placement it moves is recorded as confirmed by that act; the lock it
 *  sets is recorded as Ask's, an advisor's own edit's, or an approval's (lock-origin.ts). 2026-11-20: and a room it
 *  would fill past its seats is refused with no question (`roomsHard`): only a person's own save in Review, History or
 *  Ask's batch is asked about a room. */
const actOpts = (opts: VersionOpts): VersionOpts => ({
  masterLocksByAct: true,
  roomsHard: true,
  lockOrigin: opts.via === "ask" ? "ask" : opts.via === "advisor" ? "advisor" : "approval",
  ...opts,
});

/** One student's rows (course and section; locks aside), optionally only for some courses, as a comparable string. */
const studentRows = (v: { assignments: readonly Assignment[]; unplaced: readonly Unplaced[] }, student: string, courses?: ReadonlySet<string>) =>
  JSON.stringify([
    ...v.assignments.filter((a) => a[0] === student && (!courses || courses.has(a[1]))).map((a) => `${a[1]}|${a[2]}`).sort(),
    ...v.unplaced.filter((u) => u[0] === student && (!courses || courses.has(u[1]))).map((u) => `${u[1]}|-`).sort(),
  ]);

/** The programs a viewer may see named: an advisor's grant, or null for staff (everything). */
export type Viewer = readonly string[] | null;

/**
 * The newest version that changed this student's rows (only `courses`, when given) on the way from the head back to
 * `sinceId`: each version is compared with its parent (cached reads, the same chain the walk always read), so a
 * restore, an undo or a batch counts too, and nobody is named for a version that changed someone else. null when no
 * version on the way (at most 25) changed them.
 */
async function lastChangeOf(termId: string, head: HeadState, sinceId: string, student: string, courses?: ReadonlySet<string>): Promise<Version | null> {
  let cur = head.version;
  for (let i = 0; cur.version.id !== sinceId && cur.version.parentVersionId && i < 25; i++) {
    const parent = await getVersion(termId, head.run.id, cur.version.parentVersionId).catch(() => null);
    if (!parent) return null;
    if (studentRows(cur, student, courses) !== studentRows(parent, student, courses)) return cur.version;
    cur = parent;
  }
  return null;
}
const lastChangerOf = async (termId: string, head: HeadState, sinceId: string, student: string, courses?: ReadonlySet<string>) =>
  (await lastChangeOf(termId, head, sinceId, student, courses))?.actor ?? null;

/** How far back (in versions, anyone's) a revert can check what changed since: further back, it is refused. */
export const REVERT_WALK = 50;

/**
 * The newest change after `since` to this student's rows in `courses` that is still in effect, walking from the head
 * back to `since`. A change that was taken back doesn't count: an undo copies an earlier version exactly, so the walk
 * jumps from it to the version it copied, and a revert (`revertOf`) cancels the change it reverted. Any other version
 * that changed those rows counts (a restore, or a move back to the same section: what it decided is on screen now).
 * `known: false` when the walk can't reach `since` (more than REVERT_WALK steps, or a version it can't read): then
 * nobody can tell, and the caller refuses. Versions are cached once read, so a walk over versions already seen costs
 * no reads.
 */
async function laterChangeOf(termId: string, head: HeadState, since: Version, student: string, courses: ReadonlySet<string>): Promise<{ known: boolean; by: Version | null }> {
  const read = (id: string) => getVersion(termId, head.run.id, id).catch(() => null);
  const cancelled = new Set<string>();
  let cur = head.version;
  for (let i = 0; i <= REVERT_WALK; i++) { // reaches a change exactly REVERT_WALK versions back
    const v = cur.version;
    if (v.id === since.id) return { known: true, by: null };
    if (v.kind === "undo" && v.fromVersionId) {
      const from = await read(v.fromVersionId);
      if (!from) return { known: false, by: null };
      if (from.version.number < since.number) return { known: true, by: v }; // it took this change back too
      cur = from;
      continue;
    }
    if (!v.parentVersionId) return { known: false, by: null };
    const parent = await read(v.parentVersionId);
    if (!parent) return { known: false, by: null };
    if (studentRows(cur, student, courses) !== studentRows(parent, student, courses) && !cancelled.has(v.id)) {
      const reverted = v.revertOf ? await read(v.revertOf) : null;
      if (!reverted || reverted.version.number <= since.number) return { known: true, by: v };
      cancelled.add(reverted.version.id); // a revert of a later change: the pair cancels out
    }
    cur = parent;
  }
  return { known: false, by: null };
}

export const staleEditMessage = (actor: string) => `The schedule just changed (by ${actor}). Here's the latest; try again.`;

/** The proposal's cited rows, as the Ask panel sends them with Apply or Undo (round 6 §3.1: the chain's
 *  schedule.ask_applied / ask_undone carry them). Bounded and text only; absent or malformed means none. */
export function citationsOf(body: Record<string, unknown>): string[] | undefined {
  const raw = body.citations;
  if (!Array.isArray(raw)) return undefined;
  const out = raw.filter((c): c is string => typeof c === "string" && c.trim().length > 0).map((c) => c.trim().slice(0, 200));
  return out.length ? out.slice(0, 20) : undefined;
}

/**
 * STALE per student, not per term (round 5): the page's version (`baseVersionId`) may be behind the head because
 * someone changed ANOTHER student (an edit to a MAM student must not refuse a BIDA advisor's edit). Only when this
 * student's own rows differ between that version and the head, or that version isn't in the head run any more (a new
 * build or restore), is the edit refused, naming who changed them. Seats are re-checked on the head anyway.
 */
export async function refuseIfStudentMoved(term: Term, head: HeadState, baseVersionId: string, student: string, viewer: Viewer = null): Promise<void> {
  if (baseVersionId === head.run.headVersionId) return;
  const base = await getVersion(term.id, head.run.id, baseVersionId).catch(() => null);
  if (base && studentRows(base, student) === studentRows(head.version, student)) return;
  const actor = base ? await lastChangerOf(term.id, head, baseVersionId, student) : head.run.createdBy;
  throw new HttpError(409, staleEditMessage(await actorLabel(actor ?? "someone", viewer)));
}

/**
 * Erin's approval of a change request: her card showed `expectFrom` as the student's section of `course` (4b: a pending
 * request's `from` is the current one when listed). If the head no longer has it, someone changed that course since
 * the card loaded (the card refetches on request events only): refuse, naming who, instead of silently overwriting it.
 * `sinceId` bounds the walk for the name (the version the request was filed on).
 */
export async function refuseIfSectionMoved(term: Term, head: HeadState, student: string, course: string, expectFrom: string | null, sinceId: string): Promise<void> {
  const now = head.version.assignments.find((a) => a[0] === student && a[1] === course)?.[2] ?? null;
  if (now === expectFrom) return;
  const actor = await lastChangerOf(term.id, head, sinceId, student, new Set([course])).catch(() => null);
  throw new HttpError(409, staleEditMessage(await actorLabel(actor ?? "someone")));
}

const isStale = (err: unknown) => err instanceof HttpError && err.status === 409 && err.message === STALE;

/**
 * createVersion's own STALE (someone saved between our read and the save). Per student, like refuseIfStudentMoved:
 * when that save didn't touch this student, `fn` runs once more on the new head (a MAM save must not refuse a BIDA
 * edit); otherwise the same plain words, naming only someone who changed this student ("someone" when it can't be
 * told). `fn` gets the head to work on.
 */
export async function withStaleWording<T>(term: Term, head: HeadState, student: string, fn: (head: HeadState) => Promise<T>, viewer: Viewer = null): Promise<T> {
  // the term is read again: `term` is the request's snapshot, and a build or restore may have made a new head run since
  const fresh = async () => {
    const live = await requireTerm(term.id).catch(() => null);
    return live ? await headState(live).catch(() => null) : null;
  };
  try {
    return await fn(head);
  } catch (err) {
    if (!isStale(err)) throw err;
    const now = await fresh();
    if (now && now.run.id === head.run.id && studentRows(now.version, student) === studentRows(head.version, student)) {
      try {
        return await fn(now);
      } catch (again) {
        if (!isStale(again)) throw again;
      }
    }
    const latest = await fresh();
    const actor = latest && latest.run.id === head.run.id ? await lastChangerOf(term.id, latest, head.run.headVersionId, student).catch(() => null) : (latest?.run.createdBy ?? null);
    throw new HttpError(409, staleEditMessage(await actorLabel(actor ?? "someone", viewer)));
  }
}

/**
 * Revert one of the caller's OWN versions of the head run (round 5 §3; Ask's Undo, §6b). The head version is undone
 * (kind "undo", back to just before it). An older one is reversed like a new edit, re-checked on the head: moved back to
 * the section it left (seats may be gone: 409 with the reason), switched back to the course it replaced, or, when it
 * placed a course that had no section, unplaced again. `inScope` refuses a student the caller no longer covers.
 */
export async function revertOwnVersion(
  user: User,
  term: Term,
  head: HeadState,
  versionId: string,
  inScope: (student: string) => void,
  opts: VersionOpts,
  viewer: Viewer = null,
): Promise<{ saved: Saved; reverted: Version }> {
  const target = await getVersion(term.id, head.run.id, versionId).catch(() => null);
  if (!target) throw new HttpError(404, "That change isn't in the current schedule (a newer run replaced it). If it's still needed, set the section by hand.");
  const v = target.version;
  if (v.actor !== user.email) throw new HttpError(403, "You can only revert changes you made yourself.");
  const c = v.change;
  if (!c?.student || !c.course || v.kind === "undo") throw new HttpError(409, "This change can't be reverted here. Set the section by hand instead.");
  inScope(c.student);
  const reason = `Revert of version ${v.number} by ${user.email}`;
  // roomsHard here too (2026-11-20): the undo of the head version below goes straight to createVersion, not through
  // actOpts, and an advisor's revert or one Ask proposal's undo is never asked about a room
  const revertOpts: VersionOpts = { ...opts, roomsHard: true, requireHeadRun: true, revertOf: v.id, auditMeta: { ...opts.auditMeta, revertOf: v.id, revertOfNumber: v.number } };
  return withStaleWording(
    term,
    head,
    c.student,
    async (h) => {
      if (v.id === h.run.headVersionId) {
        const saved = await createVersion(user, term, h.run.id, { kind: "undo", baseVersionId: v.id, reason }, revertOpts);
        return { saved, reverted: v };
      }
      const refused = (why: string) => `Can't revert this change now: ${why}`;
      // Only while nobody (the caller included) has changed what it changed since: the inverse starts from the section
      // this change put the student in. Otherwise reverting would silently overwrite that later change, even one that
      // put the student back in the same section (decided on top of this change). An undo of a later change doesn't count.
      const courses = new Set([c.course, ...(c.alsoDrop ? [c.alsoDrop] : [])]);
      const what = `${c.student}'s ${c.alsoDrop ?? c.course}`;
      // already where it was before this change (reverted once, or undone): say so, nothing to do
      const before = v.parentVersionId ? await getVersion(term.id, h.run.id, v.parentVersionId).catch(() => null) : null;
      if (before && studentRows(before, c.student, courses) === studentRows(h.version, c.student, courses)) {
        throw new HttpError(409, refused(`${what} is already back where it was before this change.`));
      }
      const later = await laterChangeOf(term.id, h, v, c.student, courses);
      // too far back to tell what changed since (comparing only the sections would miss a move back to the same one)
      if (!later.known) throw new HttpError(409, refused(`it is too far back to check what changed since. Set the section by hand instead.`));
      if (later.by) {
        const by = later.by;
        const ownRevertible = by?.actor === user.email && by.kind !== "undo" && by.kind !== "restore" && !!by.change?.student;
        throw new HttpError(
          409,
          refused(ownRevertible ? `you changed ${what} again after it; revert the newer change first.` : `${what} was changed again after it (by ${await actorLabel(by?.actor ?? "someone", viewer)}).`),
        );
      }
      const back = (to: string, course: string) => applyCheckedChange(user, term, h, { student: c.student, course, to }, reason, refused, revertOpts);
      if (c.alsoDrop && c.alsoFrom) return { saved: (await back(c.alsoFrom, c.course)).saved, reverted: v };
      if (!c.alsoDrop && c.from) return { saved: (await back(c.from, c.course)).saved, reverted: v };
      return { saved: await unplace(user, term, h, c, reason, revertOpts), reverted: v };
    },
    viewer,
  );
}

/** Undo a placement that had no section before: the course loses its section and needs attention again (for a switch,
 *  the course it replaced comes back as needing attention). */
async function unplace(user: User, term: Term, head: HeadState, c: VersionChange, reason: string, opts: VersionOpts): Promise<Saved> {
  const pair = pairOf(c.student, c.course);
  if (!head.version.assignments.some((a) => pairOf(a[0], a[1]) === pair)) {
    throw new HttpError(409, `Nothing to revert: ${c.student} no longer has a section of ${c.course}.`);
  }
  const assignments = head.version.assignments.filter((a) => pairOf(a[0], a[1]) !== pair) as Assignment[];
  const back = c.alsoDrop ?? c.course;
  // round 5 (review, 2026-11-22): then the student's rows are read as Mark final reads them, as after every other
  // change (advisor-scope.ts reconcileRequirements): the reverted row stays unless the reconcile takes it out (every
  // requirement it lists has a course of theirs, or its course is one Review refuses them now), and a requirement the
  // revert leaves with no course gets a "requirement not met" row
  const reverted = [...head.version.unplaced.filter((u) => pairOf(u[0], u[1]) !== pairOf(c.student, back)), [c.student, back, "placement reverted"]] as Unplaced[];
  const unplaced = reconcileRequirements(head.dataset, assignments, reverted, c.student);
  const summary = serverSummary(head.version.version.summary, head.dataset, assignments, unplaced);
  return createVersion(
    user,
    term,
    head.run.id,
    { kind: "drop", baseVersionId: head.run.headVersionId, reason, assignments, unplaced, summary, change: { student: c.student, course: c.course } },
    { ...actOpts(opts), requireHeadRun: true },
  );
}

/** "My changes" / "Ask changes": the caller's own versions of the head run, newest 20, each with whether it can still be
 *  reverted here (a student still in scope; an undo is not reverted again). */
export async function ownChanges(
  term: Term,
  user: User,
  via: "ask" | null,
  inScope: (student: string) => boolean,
): Promise<{ id: string; number: number; createdAt: string; kind: VersionKind; via: Version["via"] | null; change: VersionChange | null; reason: string; revertible: boolean }[]> {
  if (!term.headRunId) return [];
  const versions = await listOwnVersions(term.id, term.headRunId, user.email, via);
  return versions.map((v) => ({
    id: v.id,
    number: v.number,
    createdAt: v.createdAt,
    kind: v.kind,
    via: v.via ?? null,
    change: v.change,
    reason: v.reason,
    revertible: v.kind !== "undo" && !!v.change?.student && inScope(v.change.student),
  }));
}

// ---------- undo an Ask change later (round 8) ----------
export const ASK_UNDO_NOT_IN_RUN = "That Ask change isn't in the current run; a newer build or restore replaced it.";
export const ASK_UNDO_NOTHING = "Nothing to undo: every row of this Ask change was changed since or is already back.";
export const ASK_UNDO_NOT_ASK = "This version isn't an Ask change. Undo last change on Review and Restore on History cover it.";
export const ASK_UNDO_IS_UNDO = "This version already undoes an Ask change. To take that back, use Undo last change on Review while it is the latest version, or restore an earlier version.";
export const ASK_UNDO_NO_PARENT = "The version before this Ask change can't be read, so it can't be undone here. Restore an earlier version instead.";
/** The rows that would come back put a section over its max: nothing is written until the person confirms those very
 *  sections (policy G: the 409 carries code "over_capacity" and their keys as `pushed`; the keys sent back as
 *  `confirmOverCapacity` confirm them, and only them); then every row goes back, the over-max ones included. */
export const askUndoOverMax = (full: readonly string[]) => `This undo would go over the max: ${full.join("; ")}. Confirm to go over the max.`;
/** No row could go back. Rows changed since (or already back) keep the plain sentence; any other reason (a clash, a
 *  section gone) is named, row by row, so the person learns why. */
export function askUndoNothing(left: AskUndoResult["left"]): string {
  if (left.every((l) => l.reason.startsWith("changed since by "))) return ASK_UNDO_NOTHING;
  const rows = left.slice(0, 5).map((l) => `${l.student} ${l.course}: ${l.reason}`);
  return `Nothing to undo: ${rows.join("; ")}${left.length > 5 ? `; and ${left.length - 5} more` : ""}.`;
}

/** The rows an Ask version touched: a plan's rows (a switch lists both courses), or the one row of an older single-change
 *  Ask version (with the course it replaced, for a switch). */
export function askRowsOf(v: Version): VersionChange[] {
  if (v.changes?.length) return v.changes;
  const c = v.change;
  if (!c?.student || !c.course) return [];
  return c.alsoDrop ? [c, { student: c.student, course: c.alsoDrop, from: c.alsoFrom ?? null, to: null }] : [c];
}

/** The request an Ask version answered: the stored plan's, else the reason without its "via assistant: " / "Ask: " lead-in. */
export const askRequestOf = (v: Version): string => v.plan?.request ?? v.reason.replace(/^via assistant:\s*/i, "").replace(/^Ask:\s*/i, "");

type RowState = { kind: "placed"; key: string; locked: boolean } | { kind: "unplaced"; reason: string } | { kind: "absent" };
function rowStateOf(v: { assignments: readonly Assignment[]; unplaced: readonly Unplaced[] }, student: string, course: string): RowState {
  const a = v.assignments.find((r) => r[0] === student && r[1] === course);
  if (a) return { kind: "placed", key: a[2], locked: a[3] };
  const u = v.unplaced.find((r) => r[0] === student && r[1] === course);
  if (u) return { kind: "unplaced", reason: u[2] };
  return { kind: "absent" };
}
/** The same section, or both unplaced, or both absent (locks and reasons aside, as the revert walk compares rows). */
const sameRow = (a: RowState, b: RowState) => a.kind === b.kind && (a.kind !== "placed" || b.kind !== "placed" || a.key === b.key);

/**
 * Undo an Ask change later (round 8): any editor, any Ask version of the head run, however many versions since (the
 * latest one too). Every (student, course) pair it touched is looked at on its own: `before` is the row of the
 * version's parent (lock flag included), `asLeft` the row as the Ask version left it, `now` the row on the head. A row
 * already back is counted. A row someone changed since stays as it is, naming who; so does a row that looks as the Ask
 * left it when a later change still in effect put it there (moved away and back, or the change was undone and the row
 * set again by hand: laterChangeOf; past REVERT_WALK versions nobody can tell and the row is treated as untouched). A
 * return that would clash with the student's week now, or to a section gone from the term, stays too. The rows that go
 * back are judged for seats together on the final state (a swap or a chain of moves frees the seat it takes): when they
 * would push a section over its max, nothing is written until `confirmOverCapacity` names those sections' keys (409
 * with code "over_capacity" and `pushed`, as a save's 400 does; `true` confirms nothing), then every row goes back.
 * 2026-11-20: rows that would fill a room past its seats are asked about first, in their own field (400 "over_room"
 * with `pushed`, every room by its label and numbers; sent back as `confirmOverRoom`), and the undo records them.
 * They are saved as ONE version (kind batch, via ask, `revertOf` this version, audited ask_change_undone, reason
 * "Undo Ask v{n}: {request}"), whose `undoTargetId` is the version before it, so Review's Undo last change undoes the
 * undo. 409 when no row can go back, with the reasons when they are not "changed since".
 */
export async function undoAskVersion(
  user: User,
  term: Term,
  head: HeadState,
  target: VersionData,
  opts: { confirmOverCapacity?: readonly string[]; confirmOverRoom?: readonly string[]; citations?: string[]; viewer?: Viewer } = {},
): Promise<AskUndoResult> {
  const v = target.version;
  const rows = askRowsOf(v);
  if (v.via !== "ask" || !rows.length) throw new HttpError(409, ASK_UNDO_NOT_ASK);
  if (v.revertOf) throw new HttpError(409, ASK_UNDO_IS_UNDO);
  const reason = `Undo Ask v${v.number}: ${askRequestOf(v)}`.slice(0, 300);
  const citations = opts.citations;
  const common: VersionOpts = {
    via: "ask",
    revertOf: v.id,
    auditAction: "ask_change_undone",
    requireHeadRun: true,
    auditMeta: { revertOf: v.id, revertOfNumber: v.number, ...(citations ? { citations } : {}) },
  };
  const result = (saved: Saved, reverted: number, alreadyBack: number, left: AskUndoResult["left"]): AskUndoResult => ({
    runId: saved.run.id,
    versionId: saved.version.id,
    versionNumber: saved.version.number,
    parentVersionId: saved.version.parentVersionId,
    reverted,
    alreadyBack,
    left,
  });
  const parent = v.parentVersionId ? await getVersion(term.id, head.run.id, v.parentVersionId).catch(() => null) : null;
  if (!parent) throw new HttpError(409, ASK_UNDO_NO_PARENT);
  // review finding 5: each room's seats as createVersion reads them (headState already read them: the lower of the run's
  // and the Rooms page's now)
  const ds = head.dataset;
  const pairs = [...new Map(rows.map((r) => [pairOf(r.student, r.course), { student: r.student, course: r.course }])).values()];
  const working = { assignments: head.version.assignments.map((a) => [...a] as Assignment), unplaced: head.version.unplaced.map((u) => [...u] as Unplaced) };
  const changes: VersionChange[] = [];
  const left: AskUndoResult["left"] = [];
  let alreadyBack = 0;
  const removePair = (student: string, course: string) => {
    working.assignments = working.assignments.filter((a) => !(a[0] === student && a[1] === course));
    working.unplaced = working.unplaced.filter((u) => !(u[0] === student && u[1] === course));
  };
  const states = pairs.map((p) => ({
    ...p,
    before: rowStateOf(parent, p.student, p.course),
    asLeft: rowStateOf(target, p.student, p.course),
    now: rowStateOf(head.version, p.student, p.course),
  }));
  // the rows that leave a section go first, so a switch's return to the course it left sees the alternative gone
  const order = (s: (typeof states)[number]) => (s.before.kind === "placed" ? 1 : 0);
  for (const s of [...states].sort((a, b) => order(a) - order(b))) {
    const { student, course, before, asLeft, now } = s;
    if (!sameRow(now, asLeft)) {
      if (sameRow(now, before)) {
        alreadyBack++;
        continue;
      }
      const later = await laterChangeOf(term.id, head, v, student, new Set([course])).catch(() => ({ known: false, by: null }));
      const who = later.by ? await actorLabel(later.by.actor, opts.viewer ?? null) : "someone";
      left.push({ student, course, reason: `changed since by ${who}` });
      continue;
    }
    // as the Ask left it, but a later change still in effect may have put it there: that change stays (round 5's rule)
    if (v.id !== head.run.headVersionId) {
      const later = await laterChangeOf(term.id, head, v, student, new Set([course])).catch(() => ({ known: false, by: null }));
      if (later.by) {
        left.push({ student, course, reason: `changed since by ${await actorLabel(later.by.actor, opts.viewer ?? null)}` });
        continue;
      }
    }
    const from = now.kind === "placed" ? now.key : null;
    if (before.kind === "placed") {
      if (!ds.sections.some((x) => `${x.course} ${x.section}` === before.key)) {
        left.push({ student, course, reason: `${before.key} is not a section this term any more` });
        continue;
      }
      const week = working.assignments.filter((a) => a[0] === student && a[1] !== course);
      const clash = hardConflicts(ds, [...week, [student, course, before.key, before.locked]])
        .filter(([, a, b]) => a === before.key || b === before.key)
        .map(([, a, b]) => (a === before.key ? b : a));
      if (clash.length) {
        left.push({ student, course, reason: `clashes with ${clash.join(", ")} now` });
        continue;
      }
      removePair(student, course);
      working.assignments.push([student, course, before.key, before.locked]);
      changes.push({ kind: from ? "move" : "place", student, course, from, to: before.key });
    } else {
      removePair(student, course);
      if (before.kind === "unplaced") working.unplaced.push([student, course, before.reason]);
      changes.push({ kind: "drop", student, course, from, to: null });
    }
  }
  // QA D10 (round 9): the rows are worked in seat order above, but the version and the answer list them in the Ask
  // change's own order, so the undo reads like the change it takes back
  const at = new Map(pairs.map((p, i) => [pairOf(p.student, p.course), i]));
  const byAsk = (a: { student: string; course: string }, b: { student: string; course: string }) =>
    (at.get(pairOf(a.student, a.course)) ?? 0) - (at.get(pairOf(b.student, b.course)) ?? 0);
  changes.sort(byAsk);
  left.sort(byAsk);
  if (!changes.length) throw new HttpError(409, askUndoNothing(left));
  // seats on the final state, as createVersion counts them (validator.ts saveSeats): a student who never left the
  // section, or a seat freed by another row of the same undo, is not counted twice
  // policy G here too (2026-11-05, AI-layer audit): only the keys the person was shown confirm, so a section pushed on
  // a head that moved since they were asked is refused again, never waived by a blanket flag; createVersion runs the
  // same reader on the same keys inside its transaction
  const confirmed = confirmedKeysOf(opts.confirmOverCapacity);
  const confirmedRooms = confirmedRoomsOf(opts.confirmOverRoom);
  const seats = saveSeats(sectionGroupLoads(ds.sections, head.version.assignments), sectionGroupLoads(ds.sections, working.assignments), ds.sections, confirmed, confirmedRooms);
  // 2026-11-20: an undo that would fill a room past its seats at a moment is asked about that room, by its label and
  // numbers (its own field, never the section-max keys); `pushed` names every room the undo grows, the confirmed too
  const rooms = seats.reasons.filter((r) => r.code === OVER_ROOM).map((r) => r.room!);
  // 400, as every other over_room answer (store.ts createVersion, restoreRun): one code, one status (review finding)
  if (rooms.length) {
    const all = [...rooms, ...seats.notes.filter((r) => r.code === OVER_ROOM).map((r) => r.room!)].sort((a, b) => a.label.localeCompare(b.label));
    throw new HttpError(400, overRoomQuestion(all, "undo"), "over_room", all.map(roomPushKey));
  }
  // by OVER_MAX: a room's reason carries `room`, never `pushed` (validator.ts saveSeats)
  const unconfirmed = seats.reasons.filter((r) => r.code === OVER_MAX).map((r) => r.pushed!);
  if (unconfirmed.length) {
    throw new HttpError(409, askUndoOverMax(unconfirmed.map((p) => `${p.key} would hold ${pushedText(p).replace(" / ", " of ")}`)), "over_capacity", unconfirmed.map((p) => p.key));
  }
  const saved = await createVersion(
    user,
    term,
    head.run.id,
    // the same keys again: createVersion's gate reads them inside its transaction, on the head at the commit
    { kind: "batch", baseVersionId: head.run.headVersionId, reason, confirmOverCapacity: [...confirmed], confirmOverRoom: [...confirmedRooms], ...(citations ? { citations } : {}) },
    // the locks it puts back keep the origin they had on the version the Ask was applied to (review finding)
    {
      ...common,
      preparedBatch: {
        assignments: working.assignments, unplaced: working.unplaced, changes,
        restoredDrops: requirementDropsForRows(parent.version.confirmedRequirementDrops ?? [],
          new Set(changes.map(({ student, course }) => pairOf(student, course)))),
      },
      lockOriginsBack: { assignments: parent.assignments, origins: parent.version.lockOrigins, roomConfirmedAt: parent.version.roomConfirmedAt },
    },
  );
  return result(saved, changes.length, alreadyBack, left);
}

/**
 * "What Ask did" (round 8): the head run's versions applied or undone from Ask, newest first, at most 50. An apply is
 * `revertible` while nothing undid it, the term is open and the caller can edit; `undoneBy` names the version that
 * undid it. An undo's `rows` are the rows it took back (the whole change when it undid the head).
 */
export async function listAskHistory(term: Term, canEdit: boolean): Promise<AskHistoryItem[]> {
  if (!term.headRunId) return [];
  const versions = await listAskVersions(term.id, term.headRunId);
  const byId = new Map(versions.map((v) => [v.id, v]));
  const undoneBy = new Map<string, string>();
  for (const v of versions) if (v.revertOf && !undoneBy.has(v.revertOf)) undoneBy.set(v.revertOf, v.id); // newest first
  return versions.map((v) => {
    const undone = v.revertOf ? byId.get(v.revertOf) : undefined;
    const rows = v.kind === "undo" && undone ? askRowsOf(undone).length : askRowsOf(v).length;
    return {
      id: v.id,
      number: v.number,
      createdAt: v.createdAt,
      actor: v.actor,
      request: askRequestOf(v),
      rows,
      kind: v.revertOf ? "undo" : "apply",
      undoneBy: undoneBy.get(v.id) ?? null,
      revertible: !v.revertOf && !undoneBy.has(v.id) && !!v.changes?.length && term.status === "open" && canEdit,
    };
  });
}

const rowWords = (r: RowState) => (r.kind === "placed" ? `now ${r.key}` : r.kind === "unplaced" ? "now unplaced" : "now dropped");
const askLabel = (v: Version, rows: number) => `Version ${v.number} (Ask: "${askRequestOf(v)}", ${rows} row${rows === 1 ? "" : "s"})`;

/**
 * "verify the changes", "did my edits go through?" (2026-10-30, found on production: the owner applied a 38-row Ask
 * change and asked Ask to verify it; Ask didn't understand). The newest Ask apply on the working run, compared row by
 * row, as the revert walk compares rows, with the run's latest version: in effect, partly changed since (the first
 * five named), or undone. Rules only, no model.
 */
export async function askChangeStatus(term: Term, latest: { number: number; assignments: readonly Assignment[]; unplaced: readonly Unplaced[] }): Promise<string> {
  const none = "No Ask change on the working run yet.";
  if (!term.headRunId) return none;
  const versions = await listAskVersions(term.id, term.headRunId);
  const v = versions.find((x) => !x.revertOf);
  if (!v) return none;
  const rows = askRowsOf(v);
  const label = askLabel(v, rows.length);
  const undo = versions.filter((x) => x.revertOf === v.id).sort((a, b) => a.number - b.number)[0];
  if (undo) return `${label} was undone as version ${undo.number}.`;
  const asLeft = await getVersion(term.id, term.headRunId, v.id);
  const changed = rows.filter((r) => !sameRow(rowStateOf(asLeft, r.student, r.course), rowStateOf(latest, r.student, r.course)));
  const at = `the working run's latest version (v${latest.number})`;
  if (!changed.length) return `${label} is in effect: ${rows.length === 1 ? "its row is as it left it" : `all ${rows.length} rows are as it left them`} in ${at}.`;
  const named = changed.slice(0, 5).map((r) => `${r.student} · ${r.course} ${rowWords(rowStateOf(latest, r.student, r.course))}`);
  const more = changed.length > 5 ? `; and ${changed.length - 5} more` : "";
  return `${label}: ${rows.length - changed.length} of ${rows.length} rows are as it left them in ${at}; changed since: ${named.join("; ")}${more}.`;
}


// ---------- who changed it, in plain words ----------
const LABEL_MS = 10 * 60_000;
const labels = new WeakMap<object, Map<string, { until: number; name: string; programs: string[] }>>();
/**
 * "Erin" for staff with a name on their row, "Jane Advisor (BIDA)" for an advisor, else the address's first part
 * ("jsmith"). An advisor viewer (`viewer` = their programs) sees only the programs they share with that advisor
 * ("Duo Advisor (BIDA)", never "(BIDA + MAM)"). Read once per address per server instance every 10 minutes (one access
 * read on a miss).
 */
export async function actorLabel(email: string, viewer: Viewer = null): Promise<string> {
  if (!email.includes("@")) return email;
  const db = adminDb();
  let memo = labels.get(db);
  if (!memo) labels.set(db, (memo = new Map()));
  let hit = memo.get(email);
  if (!hit || hit.until <= Date.now()) {
    const row = (await db.collection("access").doc(email).get().catch(() => null))?.data() ?? null;
    const name = typeof row?.name === "string" && row.name.trim() ? row.name.trim() : email.split("@")[0];
    const programs = row?.role === "advisor" && Array.isArray(row.programs) ? (row.programs as string[]).filter((p) => typeof p === "string") : [];
    if (memo.size >= 2_000) memo.clear();
    hit = { until: Date.now() + LABEL_MS, name, programs };
    memo.set(email, hit);
  }
  const shown = viewer ? hit.programs.filter((p) => viewer.includes(p)) : hit.programs;
  return shown.length ? `${hit.name} (${shown.join(" + ")})` : hit.name;
}

// ---------- "who changed what" after a live update (round 5 §4) ----------
export interface LiveChange {
  actor: string;
  at: string;
  student: string;
  /** The course the change is about (for a switch, the one it replaced)… */
  course: string;
  from: string | null;
  to: string | null;
  /** …and the course the student is in now (differs from `course` for a switch to an alternative). */
  toCourse: string;
  /** The version that made it: a tab tells its own write from someone else's change to the same cell by this. */
  versionId: string;
}

/**
 * The changes from version `since` (what the tab shows) up to `head`, newest first: at most 5 entries, built from the
 * versions themselves (cached once read, so each new version is read once per server instance, not once per viewer).
 * `include` keeps a student the caller may see (an advisor's scope); everything else, and anything past 5, is only
 * counted ("and 3 other changes"). Walks at most 20 versions back.
 */
export async function changesSince(
  termId: string,
  runId: string,
  head: Version,
  since: string | null,
  include: (student: string) => boolean,
  viewer: Viewer = null,
  self: string | null = null,
): Promise<{ entries: LiveChange[]; others: number }> {
  const entries: LiveChange[] = [];
  let others = 0;
  if (!since || since === head.id) return { entries, others };
  let v: Version | null = head;
  for (let i = 0; v && v.id !== since && i < 20; i++) {
    const rows = v.changes?.length ? v.changes : v.change ? [v.change] : [];
    const mine = !!self && v.actor === self; // the caller's own version is never "a change by others"
    if (!rows.length && !mine) others++; // a restore: no single student to name
    for (const c of rows) {
      if (!c.student || !include(c.student)) others += mine ? 0 : 1;
      else if (entries.length >= 5) others += mine ? 0 : 1;
      else {
        const course = c.alsoDrop ?? c.course;
        entries.push({ actor: await actorLabel(v.actor, viewer), at: v.createdAt, student: c.student, course, from: c.alsoDrop ? (c.alsoFrom ?? null) : c.from, to: c.to, toCourse: c.course, versionId: v.id });
      }
    }
    v = v.parentVersionId ? ((await getVersion(termId, runId, v.parentVersionId).catch(() => null))?.version ?? null) : null;
  }
  return { entries, others };
}

/**
 * GET /api/terms/{t}/live (staff, round 5 §4): after the term's counter moved, the head version and what changed
 * since `since`. `run`/`version` come from the counter doc: when `run` is still the head run, the version is read from
 * the cache (or once) and the run doc is not read at all (the tab patches its cached run with the new head, summary
 * and count); a new head run answers `{ newRun: true }` and the tab loads it the usual way. Reads: the access row,
 * the term and the membership (the route's guards), plus the version on a cache miss.
 */
export async function staffLive(term: Term, q: { run: string | null; version: string | null; since: string | null }, self: string | null = null) {
  if (!term.headRunId || q.run !== term.headRunId || !q.version) return { newRun: true as const, headRunId: term.headRunId };
  const data = await getVersion(term.id, term.headRunId, q.version).catch(() => null);
  if (!data) return { newRun: true as const, headRunId: term.headRunId };
  const lastChanges = await changesSince(term.id, term.headRunId, data.version, q.since, () => true, null, self);
  return { newRun: false as const, headRunId: term.headRunId, version: { ...data.version, assignments: data.assignments, unplaced: data.unplaced }, lastChanges };
}

// ---------- the Ask drawer's Apply (round 8): the version records what Ask did ----------
/**
 * POST …/versions: a batch that says it came from Ask (`via: "ask"`) must carry the plan it applied, so the version
 * records it (createVersion stores `via` and `plan` and audits ask_change_applied) and it can be undone later. Any
 * other body passes with no options: Review's drop and the move panels write plain batches.
 */
export function askApplyOpts(body: Record<string, unknown>): VersionOpts {
  if (body.kind !== "batch" || body.via !== "ask") return {};
  const plan = parseAskPlanRecord(body.plan);
  if (!plan) throw new HttpError(400, "The plan this Apply names is malformed. Ask again, then apply the new plan.");
  // round 2 (2026-10-31): the actions must be the plan's own rows on the base version (store.ts createVersion checks)
  return { via: "ask", askPlan: plan, checkAskPlan: true };
}

// ---------- Review › Ask: one proposal at a time (staff, round 5 §6b) ----------
/** A final term can't take a change from Ask (the approval's words); an archived one can't change at all. */
export function editableTerm(term: Term): void {
  if (term.status === "final") {
    throw new HttpError(409, "This term is final. Take the run back from final with Undo final (admin) on Export, or start a new draft from the FINAL run (History › Restore), then apply.");
  }
  if (term.status === "archived") throw new HttpError(409, "This term is archived; it can't be changed.");
}

async function staffGate(user: User, term: Term): Promise<HeadState> {
  editableTerm(term);
  const rate = await consumeQuota("edit_rate", user.email, Date.now(), EDITS_PER_HOUR);
  if (!rate.ok) throw new HttpError(429, `Changes from Ask are limited to ${EDITS_PER_HOUR} an hour. Try again in ${rate.retryAfterSec}s.`);
  const head = await headState(term);
  if (!head) throw new HttpError(409, `${term.name} has no schedule yet.`);
  return head;
}

/** Apply one Ask proposal: the same check-apply-save path as an advisor's edit, with the per-student STALE check. */
export async function staffAskApply(user: User, term: Term, body: Record<string, unknown>) {
  const head = await staffGate(user, term);
  const text = (v: unknown, what: string, max: number) => {
    if (typeof v !== "string" || !v.trim() || v.length > max) throw new HttpError(400, `${what} is required.`);
    return v.trim();
  };
  const student = text(body.student, "student", 64);
  const course = text(body.course, "course", 40);
  const to = text(body.to, "to (a section)", 60);
  const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim().slice(0, 300) : "Applied from Ask";
  const baseVersionId = typeof body.baseVersionId === "string" && /^[A-Za-z0-9]{1,64}$/.test(body.baseVersionId) ? body.baseVersionId : head.run.headVersionId;
  if (!head.dataset.students.some((s) => s.andrewId === student)) throw new HttpError(400, `${student} is not a student in this run.`);
  await refuseIfStudentMoved(term, head, baseVersionId, student);
  const citations = citationsOf(body);
  const { check, saved } = await withStaleWording(term, head, student, (h) =>
    applyCheckedChange(user, term, h, { student, course, to }, `Ask (${user.email}): ${reason}`, undefined, {
      via: "ask",
      auditAction: "ask_change_applied",
      ...(citations ? { auditMeta: { citations } } : {}),
    }),
  );
  return {
    runId: saved.run.id,
    versionId: saved.version.id,
    versionNumber: saved.version.number,
    parentVersionId: saved.version.parentVersionId,
    change: saved.version.change,
    seats: { before: check.load, after: check.load + 1, capacity: check.capacity },
  };
}

/**
 * POST /api/terms/{t}/changes/revert. An Ask plan of the head run (via "ask" with its rows on the version) is undone
 * later by any editor, row by row (undoAskVersion, round 8; `confirmOverCapacity`, the keys the 409 named, lets a row
 * return to a section that is full now; 2026-11-20: `confirmOverRoom`, the rooms the 400 named, lets rows return to a
 * room that is past its seats with them). An older single-change Ask version keeps round 5's own-change revert (an
 * undo when it is the head, else the re-checked inverse), which is never asked about a room: it is refused.
 */
export async function staffAskUndo(user: User, term: Term, body: Record<string, unknown>) {
  const head = await staffGate(user, term);
  const versionId = typeof body.versionId === "string" && /^[A-Za-z0-9]{1,64}$/.test(body.versionId) ? body.versionId : null;
  if (!versionId) throw new HttpError(400, "Invalid version id.");
  const citations = citationsOf(body);
  const target = await getVersion(term.id, head.run.id, versionId).catch(() => null);
  if (!target) throw new HttpError(404, ASK_UNDO_NOT_IN_RUN);
  // only Ask's own changes come back here: a plain Review or History version has Undo last change and Restore, and an
  // undo is taken back with Undo last change (never recorded as a new Ask undo)
  if (target.version.via !== "ask") throw new HttpError(409, ASK_UNDO_NOT_ASK);
  if (target.version.revertOf) throw new HttpError(409, ASK_UNDO_IS_UNDO);
  if (target.version.changes?.length) {
    return undoAskVersion(user, term, head, target, { confirmOverCapacity: [...confirmedKeysOf(body.confirmOverCapacity)], confirmOverRoom: [...confirmedRoomsOf(body.confirmOverRoom)], ...(citations ? { citations } : {}) });
  }
  const { saved } = await revertOwnVersion(user, term, head, versionId, () => undefined, { via: "ask", auditAction: "ask_change_undone", ...(citations ? { auditMeta: { citations } } : {}) });
  return { runId: saved.run.id, versionId: saved.version.id, versionNumber: saved.version.number, parentVersionId: saved.version.parentVersionId, change: saved.version.change };
}
