import { createHash, randomBytes } from "node:crypto";
import type { DocumentReference, DocumentSnapshot, Timestamp, Transaction } from "firebase-admin/firestore";
import { afterAnswer } from "./after-answer";
import { actorOf } from "./audit-actor";
import { appendAudit } from "./audit-chain";
import { isCourseNumber } from "./choices";
import { serverNow, serverTimestamp } from "./clock";
import { adminDb, assertWritable, checkId, HttpError, liveTerm, type SignedIn, type User } from "./firebaseAdmin";
import { isOperator } from "./operator";
import { readOwnerIn, tokenMatchesOwner } from "./owner";
import { hasRole, roleFor } from "./roles";
import type { OwnerSchedulingOccurrencePage, OwnerSchedulingReviewIssue, OwnerSchedulingReviewPage, SchedulingClarification, SchedulingReviewFailure, SectionClarification, Term } from "./types";
import { memberRef, userDocRef, workspaceIdsOf } from "./workspaces";

const CODE = "requirement_not_met";
const SECTION_CODE = "section_offering_missing";
type ClarificationCode = typeof CODE | typeof SECTION_CODE;
type ClarificationAnswer = SchedulingClarification | SectionClarification;
const clarificationSource = (code: ClarificationCode) => code === SECTION_CODE ? "offering_history" : "engine";
const PAGE_SIZE = 50;
const DELETE_CHUNK = 200;
const NOTE_MAX = 500;
const STALE_REVIEW = "The schedule changed since this page loaded. Reload, then check again.";
const REVIEW_DELETING = "This scheduling review record is being deleted. Check again later.";
const STALE_RECORD = "This scheduling review record changed. Refresh the list and try again.";

interface ReviewScope {
  workspaceId: string;
  termId: string;
  runId: string | null;
  versionId: string | null;
}
interface SavedReviewScope extends ReviewScope {
  runId: string;
  versionId: string;
}
export interface SchedulingReviewFlagInput extends SavedReviewScope {
  course: string;
}

const issuesCol = (workspaceId: string) =>
  adminDb().collection("workspaces").doc(checkId(workspaceId, "workspace id")).collection("scheduling_review_issues");

const digest = (parts: readonly string[]): string => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

const issueRef = ({ workspaceId, termId, course }: SchedulingReviewFlagInput, code: ClarificationCode = CODE) =>
  issuesCol(workspaceId).doc(digest([workspaceId, termId, code, course]));

const occurrenceRef = (flag: SchedulingReviewFlagInput, code: ClarificationCode = CODE) =>
  issueRef(flag, code).collection("occurrences").doc(digest([flag.runId, flag.versionId]));

const termRef = (termId: string) => adminDb().collection("terms").doc(termId);

const clarificationRef = ({ termId, runId, versionId, course }: SchedulingReviewFlagInput, uid: string, code: ClarificationCode) =>
  termRef(termId).collection("scheduling_clarifications").doc(digest([runId, versionId, course, uid, ...(code === CODE ? [] : [code])]));

function issueId(id: string): string {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new HttpError(400, "Invalid scheduling review issue id.");
  return id;
}

function recordKeyOf(snap: DocumentSnapshot): string {
  const recordKey = snap.get("recordKey") as string | undefined;
  if (recordKey) return recordKey;
  const first = snap.get("firstSeenAt") as Timestamp;
  return digest([snap.id, String(first.seconds), String(first.nanoseconds)]);
}

function issueOf(snap: DocumentSnapshot): OwnerSchedulingReviewIssue {
  const lastStaffAction = snap.get("lastStaffAction") as OwnerSchedulingReviewIssue["lastStaffAction"];
  const lastStaffActionAt = snap.get("lastStaffActionAt") as Timestamp | undefined;
  return {
    id: snap.id,
    recordKey: recordKeyOf(snap),
    termId: snap.get("termId") as string,
    course: (snap.get("course") as string | null) ?? null,
    ...(snap.get("code") === SECTION_CODE ? { sectionOfferingMissing: true } : {}),
    ...(snap.get("failure") ? { failure: snap.get("failure") as SchedulingReviewFailure } : {}),
    state: snap.get("state") as OwnerSchedulingReviewIssue["state"],
    ...(snap.get("deleting") === true ? { deleting: true } : {}),
    occurrences: snap.get("occurrences") as number,
    lastSeenAt: (snap.get("lastSeenAt") as Timestamp).toDate().toISOString(),
    ...(lastStaffAction && lastStaffActionAt ? { lastStaffAction, lastStaffActionAt: lastStaffActionAt.toDate().toISOString() } : {}),
  };
}

/** Selects a workspace without creating one on a read. The operation checks the membership row afterwards. */
export async function schedulingReviewWorkspace(user: SignedIn, requested: string | null): Promise<string> {
  if (requested !== null) return checkId(requested, "workspace id");
  const profile = await userDocRef(user.email).get();
  const ids = workspaceIdsOf(profile);
  const personal = ids.find((id) => id === profile.get("personalWorkspaceId"));
  if (!personal && !ids.length) throw new HttpError(403, "This account doesn't have a workspace yet.");
  return checkId(personal ?? ids[0], "workspace id");
}

/** The caller supplies a snapshot read under the term gate. Re-reading that snapshot is a no-op. */
export async function recordSchedulingReviewFlag(flag: SchedulingReviewFlagInput): Promise<void> {
  await writeReviewOccurrences([courseOccurrence(flag)]);
}

function courseOccurrence(flag: SchedulingReviewFlagInput, code: ClarificationCode = CODE): OccurrenceWrite {
  const { termId, runId, versionId, course } = flag;
  checkId(termId, "term id");
  checkId(runId, "run id");
  checkId(versionId, "version id");
  if (!isCourseNumber(course)) throw new HttpError(400, "Invalid scheduling review course.");
  return {
    issue: issueRef(flag, code), occurrence: occurrenceRef(flag, code), summary: { termId, course, code },
    context: { source: clarificationSource(code), runId, versionId },
  };
}

/** Check live term and editor access in the transaction that records the draft's flags. */
export async function recordSchedulingReviewFlags(scope: SavedReviewScope, courses: readonly string[], user: User, missingOfferings: readonly string[] = []): Promise<void> {
  const entries = [
    ...[...new Set(courses)].map((course) => courseOccurrence({ ...scope, course })),
    ...[...new Set(missingOfferings)].map((course) => courseOccurrence({ ...scope, course }, SECTION_CODE)),
  ];
  const term = termRef(scope.termId);
  const run = term.collection("runs").doc(scope.runId);
  for (let start = 0; start < entries.length; start += 100) {
    await writeReviewOccurrences(entries.slice(start, start + 100), async (tx) => {
      const [termSnap, runSnap] = await tx.getAll(term, run);
      const current = liveTerm(termSnap);
      if (current.workspaceId !== scope.workspaceId) throw new HttpError(404, "Term not found.");
      await requireClarificationEditor(tx, scope.workspaceId, user);
      assertWritable(current);
      if (current.headRunId !== scope.runId || runSnap.get("headVersionId") !== scope.versionId) throw new HttpError(409, STALE_REVIEW);
    });
  }
}

/** One durable record per issue and saved version. Ask without a saved version is grouped by day. */
export function noteSchedulingFailure(scope: ReviewScope, failure: SchedulingReviewFailure): void {
  const day = new Date(serverNow()).toISOString().slice(0, 10);
  afterAnswer(async () => {
    try {
      const { workspaceId, termId, runId, versionId } = scope;
      const issue = issuesCol(workspaceId).doc(digest([workspaceId, termId, failure]));
      const key = versionId ? [runId ?? "", versionId] : [day];
      await writeReviewOccurrences([{
        issue, occurrence: issue.collection("occurrences").doc(digest(key)),
        summary: { termId, course: null, code: failure, failure }, context: { runId, versionId },
      }]);
    } catch {
      // Operational tracking must never change the response or make a draft unavailable.
    }
  });
}

interface OccurrenceWrite {
  issue: DocumentReference;
  occurrence: DocumentReference;
  summary: Record<string, string | null>;
  context: Record<string, string | null>;
}

async function writeReviewOccurrences(entries: OccurrenceWrite[], guard?: (tx: Transaction) => Promise<void>): Promise<void> {
  await adminDb().runTransaction(async (tx) => {
    await guard?.(tx);
    const existing = await tx.getAll(...entries.map(({ occurrence }) => occurrence));
    const pending = entries.filter((_, index) => !existing[index].exists);
    if (!pending.length) return;
    const previous = await tx.getAll(...pending.map(({ issue }) => issue));
    if (previous.some((doc) => doc.get("deleting") === true)) throw new HttpError(409, REVIEW_DELETING);
    const now = serverTimestamp();
    pending.forEach(({ issue, occurrence, summary, context }, index) => {
      const prior = previous[index];
      tx.create(occurrence, { ...context, at: now });
      if (prior.exists) {
        const occurrences = prior.get("occurrences") as number;
        tx.update(issue, { state: "open", occurrences: occurrences + 1, lastSeenAt: now });
      } else {
        tx.create(issue, { ...summary, recordKey: randomBytes(32).toString("hex"), state: "open", occurrences: 1, firstSeenAt: now, lastSeenAt: now });
      }
    });
  });
}

function clarificationOf<T extends ClarificationAnswer>(snap: DocumentSnapshot): T {
  return {
    course: snap.get("course") as string,
    action: snap.get("action") as T["action"],
    note: snap.get("note") as string | null,
  } as T;
}

type ClarificationQuery = SavedReviewScope & { user: User; courses: readonly string[] };

/** Private notes require live scope, even if the caller recently passed the cached term gate. */
export async function listSchedulingClarificationSnapshot({ user, courses, sectionCourses = [], ...snapshot }: ClarificationQuery & {
  sectionCourses?: readonly string[];
}): Promise<{ clarifications: SchedulingClarification[]; sectionClarifications: SectionClarification[] }> {
  const refs = [...new Set(courses)].map((course) => clarificationRef({ ...snapshot, course }, user.uid, CODE));
  const sectionRefs = [...new Set(sectionCourses)].map((course) => clarificationRef({ ...snapshot, course }, user.uid, SECTION_CODE));
  if (!refs.length && !sectionRefs.length) return { clarifications: [], sectionClarifications: [] };
  return adminDb().runTransaction(async (tx) => {
    const term = liveTerm(await tx.get(termRef(snapshot.termId)));
    if (term.workspaceId !== snapshot.workspaceId) throw new HttpError(404, "Term not found.");
    await requireClarificationEditor(tx, snapshot.workspaceId, user);
    assertWritable(term);
    const docs = await tx.getAll(...refs, ...sectionRefs);
    const inWorkspace = (doc: DocumentSnapshot) => doc.exists && doc.get("workspaceId") === snapshot.workspaceId;
    return {
      clarifications: docs.slice(0, refs.length).filter(inWorkspace).map((doc) => clarificationOf<SchedulingClarification>(doc)),
      sectionClarifications: docs.slice(refs.length).filter(inWorkspace).map((doc) => clarificationOf<SectionClarification>(doc)),
    };
  });
}

export async function requireCurrentOwner(tx: Transaction, user: User) {
  const owner = await readOwnerIn(tx);
  if (!owner || !user.claims || !tokenMatchesOwner(user.claims, owner) || owner.gen !== user.ownerGen ||
      (owner.pendingEffectiveAt && owner.pendingEffectiveAt.toMillis() <= serverNow())) {
    throw new HttpError(409, "Ownership changed. Reload and try again.");
  }
  return owner;
}

export async function requireWorkspaceMembership(tx: Transaction, workspaceId: string, user: User): Promise<void> {
  const role = (await tx.get(memberRef(workspaceId, user.email))).get("role");
  if (role !== "owner" && role !== "admin" && role !== "editor") throw new HttpError(404, "Workspace not found.");
}

/** Re-read mutable scope before viewing or saving a private clarification. */
export async function requireClarificationEditor(tx: Transaction, workspaceId: string, user: User): Promise<void> {
  if (isOperator(user)) return; // the existing platform operator scope includes every workspace
  if (user.owner) await requireCurrentOwner(tx, user);
  else {
    const access = await tx.get(adminDb().collection("access").doc(user.email));
    if (!hasRole(roleFor(user.email, user.emailVerified === true, access.data(), serverNow()), "editor")) {
      throw new HttpError(403, "Your access no longer allows scheduling edits.");
    }
  }
  await requireWorkspaceMembership(tx, workspaceId, user);
}

function requestedClarification(body: Record<string, unknown>, code: ClarificationCode): ClarificationAnswer {
  const { course, action } = body;
  if (!isCourseNumber(course)) throw new HttpError(400, "Invalid scheduling review course.");
  if (body.note !== undefined && body.note !== null && typeof body.note !== "string") {
    throw new HttpError(400, "The clarification note must be text.");
  }
  const text = typeof body.note === "string" ? body.note.trim().toWellFormed() : "";
  if (action === "other" && (!text || text.length > NOTE_MAX)) {
    throw new HttpError(400, `Enter a note of 1 to ${NOTE_MAX} characters for Other.`);
  }
  if (action !== "other" && text) throw new HttpError(400, "Choose Other to save a note.");
  if (action === "other" || (code === CODE && action === "keep_unplaced") ||
      (code === SECTION_CODE && (action === "intentional" || action === "correct_upload"))) {
    return { course, action, note: text || null };
  }
  throw new HttpError(400, "Choose how to record this scheduling issue.");
}

/** Record one confirmed response per saved course occurrence. It never changes a placement or the owner issue state. */
export async function saveSchedulingClarification(user: SignedIn, term: Term, body: Record<string, unknown>): Promise<ClarificationAnswer> {
  if (body.kind !== undefined && body.kind !== SECTION_CODE) throw new HttpError(400, "Invalid scheduling review flag.");
  const code = body.kind === SECTION_CODE ? SECTION_CODE : CODE;
  const answer = requestedClarification(body, code);
  const flag: SchedulingReviewFlagInput = {
    workspaceId: term.workspaceId,
    termId: term.id,
    runId: checkId(body.runId, "run id"),
    versionId: checkId(body.versionId, "version id"),
    course: answer.course,
  };
  const termDoc = termRef(flag.termId);
  const run = termDoc.collection("runs").doc(flag.runId);
  const version = run.collection("versions").doc(flag.versionId);
  const response = clarificationRef(flag, user.uid, code);
  const issue = issueRef(flag, code);
  return adminDb().runTransaction(async (tx) => {
    const current = liveTerm(await tx.get(termDoc));
    if (current.workspaceId !== flag.workspaceId) throw new HttpError(404, "Term not found.");
    assertWritable(current);
    await requireClarificationEditor(tx, flag.workspaceId, user);
    if (current.headRunId !== flag.runId || current.finalRunId === flag.runId) throw new HttpError(409, STALE_REVIEW);
    const [head, savedVersion, occurrence, issueDoc, previous] = await tx.getAll(run, version, occurrenceRef(flag, code), issue, response);
    if (!head.exists || head.get("headVersionId") !== flag.versionId || !savedVersion.exists || head.get("status") === "final") {
      throw new HttpError(409, STALE_REVIEW);
    }
    const deletedOccurrence = occurrence.get("deleted") === true;
    if (!deletedOccurrence && (!issueDoc.exists || occurrence.get("source") !== clarificationSource(code))) {
      throw new HttpError(409, "This version has no saved scheduling review entry for that course. Check again.");
    }
    if (previous.exists) {
      const recorded = clarificationOf(previous);
      if (recorded.action === answer.action && recorded.note === answer.note) return recorded;
      throw new HttpError(409, "A clarification has already been saved for this course and version. Reload staff review to see it.");
    }
    const at = serverTimestamp();
    await appendAudit(tx, actorOf(user), {
      type: "schedule.clarification_saved",
      target: { workspaceId: flag.workspaceId, termId: flag.termId, runId: flag.runId, versionId: flag.versionId },
      details: { reasonCode: code, course: answer.course, action: answer.action },
    });
    tx.create(response, { ...answer, workspaceId: flag.workspaceId, runId: flag.runId, versionId: flag.versionId, at });
    if (!deletedOccurrence && issueDoc.get("deleting") !== true) tx.update(issue, { lastStaffAction: answer.action, lastStaffActionAt: at });
    return answer;
  });
}

/** First detection stays fixed when an issue recurs, so recurrence does not move a cursor. */
export async function listSchedulingReviewIssues(workspaceId: string, cursor: string | null): Promise<OwnerSchedulingReviewPage> {
  const col = issuesCol(workspaceId);
  let query = col.orderBy("firstSeenAt", "desc").limit(PAGE_SIZE + 1);
  if (cursor !== null) {
    const before = await col.doc(issueId(cursor)).get();
    if (!before.exists) throw new HttpError(409, "This page changed. Reload the scheduling review list.");
    query = query.startAfter(before);
  }
  const { docs } = await query.get();
  const issues = docs.slice(0, PAGE_SIZE).map(issueOf);
  return { issues, nextCursor: docs.length > PAGE_SIZE ? issues[PAGE_SIZE - 1].id : null };
}

export async function listSchedulingOccurrences(workspaceId: string, id: string, cursor: string | null): Promise<OwnerSchedulingOccurrencePage> {
  const issue = issuesCol(workspaceId).doc(issueId(id));
  const current = await issue.get();
  if (!current.exists || current.get("deleting") === true) throw new HttpError(404, "Scheduling review issue not found.");
  const col = issue.collection("occurrences");
  let query = col.orderBy("at", "desc").limit(PAGE_SIZE + 1);
  if (cursor !== null) {
    const before = await col.doc(issueId(cursor)).get();
    if (!before.get("at")) throw new HttpError(409, "This page changed. Reload the occurrence history.");
    query = query.startAfter(before);
  }
  const { docs } = await query.get();
  const occurrences = docs.slice(0, PAGE_SIZE).map((item) => ({
    id: item.id,
    at: (item.get("at") as Timestamp).toDate().toISOString(),
    runId: (item.get("runId") as string | null) ?? null,
    versionId: (item.get("versionId") as string | null) ?? null,
  }));
  return { occurrences, nextCursor: docs.length > PAGE_SIZE ? occurrences[PAGE_SIZE - 1].id : null };
}

export async function resolveSchedulingReviewIssue(
  user: SignedIn & { owner: true },
  workspaceId: string,
  id: string,
  expectedOccurrences?: number,
  expectedRecordKey?: string,
): Promise<OwnerSchedulingReviewIssue> {
  const issue = issuesCol(workspaceId).doc(issueId(id));
  return adminDb().runTransaction(async (tx) => {
    const owner = await requireCurrentOwner(tx, user);
    await requireWorkspaceMembership(tx, workspaceId, user);
    const current = await tx.get(issue);
    if (!current.exists) throw new HttpError(404, "Scheduling review issue not found.");
    if (current.get("deleting") === true) throw new HttpError(409, REVIEW_DELETING);
    const previous = issueOf(current);
    if (expectedRecordKey !== undefined && previous.recordKey !== expectedRecordKey) throw new HttpError(409, STALE_RECORD);
    if (expectedOccurrences !== undefined && expectedOccurrences !== previous.occurrences) {
      throw new HttpError(409, "This issue has a new occurrence. Refresh the scheduling review list.");
    }
    if (previous.state === "resolved") return previous;
    const at = serverTimestamp();
    tx.create(issue.collection("resolutions").doc(String(previous.occurrences)), { at, ownerGeneration: owner.gen });
    tx.update(issue, { state: "resolved", lastResolvedAt: at });
    return { ...previous, state: "resolved" };
  });
}

export async function deleteSchedulingReviewIssue(
  user: SignedIn & { owner: true },
  workspaceId: string,
  id: string,
  expectedOccurrences: number,
  expectedRecordKey: string,
): Promise<{ done: boolean }> {
  const issue = issuesCol(workspaceId).doc(issueId(id));
  return adminDb().runTransaction(async (tx) => {
    await requireCurrentOwner(tx, user);
    await requireWorkspaceMembership(tx, workspaceId, user);
    const current = await tx.get(issue);
    if (!current.exists) return { done: true };
    if (recordKeyOf(current) !== expectedRecordKey || current.get("occurrences") !== expectedOccurrences) {
      throw new HttpError(409, STALE_RECORD);
    }
    const occurrences = await tx.get(issue.collection("occurrences").orderBy("at").limit(DELETE_CHUNK + 1).select());
    const resolutions = await tx.get(issue.collection("resolutions").limit(DELETE_CHUNK + 1).select());
    const done = occurrences.size <= DELETE_CHUNK && resolutions.size <= DELETE_CHUNK;
    await appendAudit(tx, actorOf(user), {
      type: done ? "schedule.review_deleted" : "schedule.review_delete_progress", target: { workspaceId },
    });
    // Keep only the opaque document ID so checking the same saved version cannot re-create its deleted history.
    for (const doc of occurrences.docs.slice(0, DELETE_CHUNK)) tx.set(doc.ref, { deleted: true });
    for (const doc of resolutions.docs.slice(0, DELETE_CHUNK)) tx.delete(doc.ref);
    if (done) tx.delete(issue);
    else tx.update(issue, { deleting: true });
    return { done };
  });
}
