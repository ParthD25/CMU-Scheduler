import { createHash } from "node:crypto";
import type { DocumentSnapshot, Timestamp } from "firebase-admin/firestore";
import { actorOf } from "./audit-actor";
import { appendAudit } from "./audit-chain";
import { serverTimestamp } from "./clock";
import { approvedExemptionRulesOf, isExemptRule, multiCourseCells, parseExemptRuleKey, savedExemptRule } from "./exempt-rule";
import { adminDb, assertWritable, checkId, HttpError, liveTerm, type User } from "./firebaseAdmin";
import { personalApprovedExemptionsRef, personalExemptionAnswersRef } from "./personal-exemptions";
import { requireClarificationEditor, requireCurrentOwner, requireWorkspaceMembership } from "./scheduling-review";
import { datasetIfPresent } from "./store";
import type { SchedulingRuleProposal, Term } from "./types";

const MAX_PENDING = 100;
const MAX_ACTIVE = 100;
const MAX_REQUEST_ALIASES = 10;
const RECENT_HISTORY = 50;
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Decision = "approve" | "reject" | "disable";

const workspaceRef = (workspaceId: string) => adminDb().collection("workspaces").doc(checkId(workspaceId, "workspace id"));
const PROPOSALS = "scheduling_rule_proposals";
const digest = (parts: readonly (string | null)[]): string => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

function proposalOf(snapshot: DocumentSnapshot): SchedulingRuleProposal {
  const uid = snapshot.get("subjectUid") as string | undefined;
  return {
    id: snapshot.id,
    termId: snapshot.get("termId") as string,
    cellKey: snapshot.get("cellKey") as string,
    rule: snapshot.get("rule") as SchedulingRuleProposal["rule"],
    state: snapshot.get("state") as SchedulingRuleProposal["state"],
    proposedAt: (snapshot.get("proposedAt") as Timestamp).toDate().toISOString(),
    subjectEmail: uid ? (snapshot.get("subjectEmail") as string) : null,
    subjectKey: uid ? digest(["subject", uid]) : null,
  };
}

function pendingCount(snapshot: DocumentSnapshot): number {
  return (snapshot.get("pendingExemptionRuleCount") as number | undefined) ?? 0;
}

/** A proposal records the current saved term answer for one exact curriculum cell. */
export async function proposeSchedulingRule(user: User, term: Term, cellKey: unknown, expectedRule: unknown, requestId: unknown): Promise<SchedulingRuleProposal> {
  const cell = parseExemptRuleKey(cellKey);
  if (!cell || typeof cellKey !== "string") throw new HttpError(400, "Choose an either-or requirement.");
  if (!isExemptRule(expectedRule)) throw new HttpError(400, "Choose an exemption answer.");
  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) throw new HttpError(400, "Invalid rule proposal request id.");
  const latest = await datasetIfPresent(term.id, term.latestDatasetId);
  const present = latest && multiCourseCells(latest.dataset, [cell.program]).some((item) => item.key === cellKey);

  const termRef = adminDb().collection("terms").doc(term.id);
  const workspace = workspaceRef(term.workspaceId);
  const identity = [term.workspaceId, user.uid, term.id, cellKey, expectedRule];
  const id = digest([...identity, requestId.toLowerCase()]);
  const scopeKey = digest([...identity, term.latestDatasetId]);
  const collection = workspace.collection(PROPOSALS);
  const ref = collection.doc(id);
  return adminDb().runTransaction(async (tx) => {
    const current = liveTerm(await tx.get(termRef));
    if (current.workspaceId !== term.workspaceId) throw new HttpError(404, "Term not found.");
    await requireClarificationEditor(tx, term.workspaceId, user);
    assertWritable(current);
    const [existing, workspaceSnap, savedAnswers] = await tx.getAll(ref, workspace, personalExemptionAnswersRef(term.id, user.uid));
    if (!workspaceSnap.exists) throw new HttpError(404, "Workspace not found.");
    if (existing.exists) return proposalOf(existing);
    const coalesced = (await tx.get(collection.where("requestAliases", "array-contains", id).limit(1))).docs[0];
    if (coalesced) return proposalOf(coalesced);
    if (current.latestDatasetId !== term.latestDatasetId) throw new HttpError(409, "The Curriculum map changed. Reload and try again.");
    if (!present) throw new HttpError(409, "This requirement is absent from the current Curriculum map.");
    const rule = savedExemptRule(savedAnswers.get("exemptRules"), cell.program, cell.courses);
    if (!isExemptRule(rule)) throw new HttpError(409, "Save an answer for this term before proposing a rule.");
    if (rule !== expectedRule) throw new HttpError(409, "The saved answer changed. Reload and try again.");

    const matching = await tx.get(collection.where("scopeKey", "==", scopeKey).where("state", "==", "pending").limit(1));
    const pending = matching.docs[0];
    if (pending) {
      // Anchor a coalesced request too, so its retry still returns this proposal after the owner acts.
      const aliases = (pending.get("requestAliases") as string[] | undefined) ?? [];
      if (aliases.length >= MAX_REQUEST_ALIASES) throw new HttpError(409, "This rule is already waiting for review.");
      tx.update(pending.ref, { requestAliases: [...aliases, id] });
      return proposalOf(pending);
    }
    const count = pendingCount(workspaceSnap);
    if (count >= MAX_PENDING) throw new HttpError(409, "The App Owner needs to review pending rules before more can be proposed.");

    const proposedAt = serverTimestamp();
    const proposal = { termId: term.id, cellKey, rule: rule as SchedulingRuleProposal["rule"], state: "pending" as const, subjectEmail: user.email };
    await appendAudit(tx, actorOf(user), {
      type: "schedule.rule_proposed", target: { workspaceId: term.workspaceId, termId: term.id },
      details: { proposalId: id, cellKey, rule },
    });
    tx.create(ref, { ...proposal, subjectUid: user.uid, proposedAt, scopeKey, datasetId: current.latestDatasetId });
    tx.update(workspace, { pendingExemptionRuleCount: count + 1 });
    return { id, ...proposal, proposedAt: proposedAt.toDate().toISOString(), subjectKey: digest(["subject", user.uid]) };
  });
}

export async function listSchedulingRules(user: User, workspaceId: string): Promise<{ proposals: SchedulingRuleProposal[] }> {
  const collection = workspaceRef(workspaceId).collection(PROPOSALS);
  return adminDb().runTransaction(async (tx) => {
    await requireCurrentOwner(tx, user);
    await requireWorkspaceMembership(tx, workspaceId, user);
    const [pending, active, recent] = await Promise.all([
      tx.get(collection.where("state", "==", "pending").limit(MAX_PENDING)),
      tx.get(collection.where("state", "==", "approved").limit(MAX_ACTIVE * 2)),
      tx.get(collection.orderBy("proposedAt", "desc").limit(RECENT_HISTORY)),
    ]);
    const unique = new Map([...pending.docs, ...active.docs, ...recent.docs].map((doc) => [doc.id, proposalOf(doc)]));
    return { proposals: [...unique.values()].sort((a, b) => b.proposedAt.localeCompare(a.proposedAt) || a.id.localeCompare(b.id)) };
  });
}

function requestDecision(body: Record<string, unknown>): { proposalId: string; action: Decision; expectedActiveProposalId: string | null } {
  const { proposalId, action, expectedActiveProposalId } = body;
  if (typeof proposalId !== "string" || !/^[a-f0-9]{64}$/.test(proposalId)) throw new HttpError(400, "Invalid rule proposal id.");
  if (action !== "approve" && action !== "reject" && action !== "disable") throw new HttpError(400, "Choose approve, reject, or disable.");
  if (action === "approve" && expectedActiveProposalId !== null &&
      (typeof expectedActiveProposalId !== "string" || !/^[a-f0-9]{64}$/.test(expectedActiveProposalId))) {
    throw new HttpError(400, "Name the active revision shown in the rule list.");
  }
  return { proposalId, action, expectedActiveProposalId: typeof expectedActiveProposalId === "string" ? expectedActiveProposalId : null };
}

const states = { approve: "approved", reject: "rejected", disable: "disabled" } as const;

/** The owner's decision and the author's personal default change in the same audited transaction. */
export async function decideSchedulingRule(user: User, workspaceId: string, body: Record<string, unknown>): Promise<SchedulingRuleProposal> {
  const { proposalId, action, expectedActiveProposalId } = requestDecision(body);
  const workspace = workspaceRef(workspaceId);
  const collection = workspace.collection(PROPOSALS);
  const ref = collection.doc(proposalId);
  return adminDb().runTransaction(async (tx) => {
    await requireCurrentOwner(tx, user);
    await requireWorkspaceMembership(tx, workspaceId, user);
    const [snap, workspaceSnap] = await tx.getAll(ref, workspace);
    if (!snap.exists || !workspaceSnap.exists) throw new HttpError(404, "Rule proposal not found.");
    const proposal = proposalOf(snap);
    const subjectUid = snap.get("subjectUid") as string | undefined;
    if (!subjectUid && action !== "reject") {
      throw new HttpError(409, "This legacy proposal has no staff account. Ask staff to submit it again.");
    }
    const activeRef = subjectUid && action !== "reject" ? personalApprovedExemptionsRef(workspaceId, subjectUid) : null;
    const active = approvedExemptionRulesOf(activeRef ? (await tx.get(activeRef)).get("approvedExemptionRules") : undefined);
    const prior = active[proposal.cellKey];
    const state = states[action];
    if (proposal.state === state) {
      if (action !== "approve" || prior?.proposalId === proposalId) return proposal;
      throw new HttpError(409, "This approval is no longer active. Refresh the list.");
    }
    if (action === "disable" ? proposal.state !== "approved" || prior?.proposalId !== proposalId : proposal.state !== "pending") {
      throw new HttpError(409, "This rule proposal has changed. Refresh the list.");
    }

    let replaced: DocumentSnapshot | null = null;
    let activeCount = (workspaceSnap.get("activePersonalExemptionRuleCount") as number | undefined) ?? 0;
    if (action === "approve" && subjectUid) {
      if ((prior?.proposalId ?? null) !== expectedActiveProposalId) {
        throw new HttpError(409, "The active rule changed. Refresh the list before approving.");
      }
      const [source, savedAnswers] = await tx.getAll(
        adminDb().collection("terms").doc(proposal.termId),
        personalExemptionAnswersRef(proposal.termId, subjectUid),
      );
      const cell = parseExemptRuleKey(proposal.cellKey);
      if (!source.exists || source.get("status") === "deleted" || source.get("workspaceId") !== workspaceId ||
          source.get("latestDatasetId") !== snap.get("datasetId") ||
          !cell || savedExemptRule(savedAnswers.get("exemptRules"), cell.program, cell.courses) !== proposal.rule) {
        throw new HttpError(409, "The source exemption answer or Curriculum map changed. Ask staff to submit a current proposal.");
      }
      if (!prior && activeCount >= MAX_ACTIVE) throw new HttpError(409, "Disable a rule before approving another.");
      replaced = prior ? await tx.get(collection.doc(prior.proposalId)) : null;
      if (prior && (!replaced?.exists || replaced.get("state") !== "approved" || replaced.get("cellKey") !== proposal.cellKey ||
          replaced.get("subjectUid") !== subjectUid)) {
        throw new HttpError(409, "The active rule could not be verified.");
      }
      active[proposal.cellKey] = { rule: proposal.rule, proposalId };
      if (!prior) activeCount += 1;
    } else if (action === "disable") {
      delete active[proposal.cellKey];
      activeCount = Math.max(0, activeCount - 1);
    }

    const decidedAt = serverTimestamp();
    await appendAudit(tx, actorOf(user), {
      type: `schedule.rule_${state}`, target: { workspaceId, termId: proposal.termId },
      details: { proposalId, cellKey: proposal.cellKey, rule: proposal.rule, ...(replaced ? { supersededId: replaced.id } : {}) },
    });
    tx.update(ref, { state, decidedAt });
    if (replaced) tx.update(replaced.ref, { state: "superseded", supersededAt: decidedAt });
    if (activeRef) tx.set(activeRef, { approvedExemptionRules: active });
    tx.update(workspace, {
      ...(activeRef ? { activePersonalExemptionRuleCount: activeCount } : {}),
      ...(action !== "disable" ? { pendingExemptionRuleCount: Math.max(0, pendingCount(workspaceSnap) - 1) } : {}),
    });
    return { ...proposal, state };
  });
}
