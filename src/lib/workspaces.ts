// Server only. Each signed-in person gets a private workspace; the owner can add others as members by their email address (no email is sent).
// Terms always carry workspaceId. Membership is checked on every term route.
// Round 6 §3.1: every membership change is one transaction with its chain entry (workspace.member_added /
// workspace.member_removed / workspace.created), so a failed entry leaves nothing written. The Access page's add and
// remove stage their membership writes into the access transaction (store.changeAccess, §12 item 6).
// Round 10 (F2): the platform operator (operator.ts) counts as an admin of every workspace, with no member doc: its
// list is every workspace, assertWorkspaceMember answers "admin", and allowedWorkspaceIds answers "all".
import type { DocumentSnapshot, Transaction } from "firebase-admin/firestore";
import { actorOf } from "./audit-actor";
import { appendAudit, SYSTEM_ACTOR } from "./audit-chain";
import { serverTimestamp } from "./clock";
import { adminDb, fromSnap, forgetMembership, HttpError, checkId, type SignedIn, type User } from "./firebaseAdmin";
import { isOperator } from "./operator";
import { readOwner } from "./owner";
import { accessEmail, inviteError, isEduEmail } from "./roles";
import type { AskProvider } from "./ask-providers";
import type { Workspace, WorkspaceMember, WorkspaceRole } from "./types";

const RANK: Record<WorkspaceRole, number> = { editor: 1, admin: 2, owner: 3 };
export const workspaceHasRole = (have: WorkspaceRole | null, needed: WorkspaceRole) =>
  have !== null && RANK[have] >= RANK[needed];

const workspaces = () => adminDb().collection("workspaces");
const workspaceRef = (id: string) => workspaces().doc(id);
const membersCol = (id: string) => workspaceRef(id).collection("members");
const userRef = (email: string) => adminDb().collection("users").doc(email);
/** users/{email} and workspaces/{id}/members/{email}, for a caller that stages membership writes in its own transaction. */
export const userDocRef = userRef;
export const memberRef = (workspaceId: string, email: string) => membersCol(workspaceId).doc(email);
/** The workspace ids a users/{email} doc lists. */
export const workspaceIdsOf = (snap: DocumentSnapshot): string[] => {
  const ids = snap.get("workspaceIds");
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
};

type MemberWriter = Pick<Transaction, "set" | "update" | "delete">;

/** Stage one membership (member doc + the person's workspace list) into a transaction whose reads are done. `userSnap`
 *  is the users/{email} doc as read in that transaction. */
export function stageMembership(tx: MemberWriter, workspaceId: string, email: string, role: WorkspaceRole, invitedBy: string, userSnap: DocumentSnapshot): void {
  const now = serverTimestamp();
  tx.set(memberRef(workspaceId, email), { role, invitedBy, createdAt: now }, { merge: true });
  const ids = new Set(workspaceIdsOf(userSnap));
  ids.add(workspaceId);
  if (userSnap.exists) tx.update(userRef(email), { workspaceIds: [...ids], updatedAt: now });
  else tx.set(userRef(email), { personalWorkspaceId: role === "owner" ? workspaceId : null, workspaceIds: [...ids], createdAt: now, updatedAt: now });
}

/** Stage the removal of one membership. */
export function stageMembershipRemoval(tx: MemberWriter, workspaceId: string, email: string, userSnap: DocumentSnapshot): void {
  tx.delete(memberRef(workspaceId, email));
  if (userSnap.exists) tx.update(userRef(email), { workspaceIds: workspaceIdsOf(userSnap).filter((id) => id !== workspaceId), updatedAt: serverTimestamp() });
}

/** Stage dropping every membership (`ids`, from workspaceIdsOf(userSnap)) so a removed staff account cannot reopen terms. */
export function stageAllMembershipRemovals(tx: MemberWriter, email: string, ids: readonly string[], userSnap: DocumentSnapshot): void {
  for (const id of ids) tx.delete(memberRef(id, email));
  if (userSnap.exists) tx.update(userRef(email), { workspaceIds: [], personalWorkspaceId: null, updatedAt: serverTimestamp() });
}

/** Ask's open questions: the model key the App owner stored under Settings › Model key (encrypted, secrets.ts), switched
 *  on, or else the server's own keys (2026-11-14: Groq's shared key, then Anthropic's; secrets.modelKeyCandidates
 *  decides, and the switch Off there holds for the server's keys too; no build-time flag). Server-side only; nothing
 *  about it reaches the browser but this yes/no. ASK_DAILY_BUDGET_USD=0 turns it off before the key is read (round 10 review):
 *  every no-model answer applies and no ask_budget doc is read; callAskModel's refusal stays as the backstop.
 *  2026-11-09: a key existing is not enough. While every key is being skipped (ask-health.ts: refused, rate-limited, or
 *  the API down or slow a moment ago) this answers false too, so the browser's backup is warmed and a question without
 *  one gets its plain answer at once instead of waiting out the time limit. 2026-11-14 (re-review 2): `fits`, for a
 *  question, says which keys' providers take it (ask-model.ts askFits / askFitsUnbuilt), as the call's own walk reads
 *  it: a key too small for the question never blocks the keys after it. */
export async function assistantAskEnabled(fits?: (provider: AskProvider) => boolean): Promise<boolean> {
  const [{ askBudgetFits }, { ASK_LEAST_RESERVE_MICRO }] = await Promise.all([import("./ask-model"), import("./assistant-ask")]);
  // admission's own rule (2026-10-31, round 2 H review): a budget that cannot hold the least a call reserves refuses
  // every call, the way a $0 one does
  if (!askBudgetFits(undefined, ASK_LEAST_RESERVE_MICRO)) return false;
  const { askApiAvailability } = await import("./ask-health");
  return (await askApiAvailability(fits)).usable;
}

/** The model in the person's browser may answer Ask (issue #106) unless the owner turned Ask's model off on purpose:
 *  the switch Off under Settings › Model key (with a key saved there or not), or a daily budget of 0. A missing or
 *  failing key is not "off": that is when it helps. */
export async function localModelAllowed(): Promise<boolean> {
  const { askDailyBudgetUsd } = await import("./ask-model");
  if (Math.round(askDailyBudgetUsd() * 1e6) <= 0) return false;
  const { modelKeySource } = await import("./secrets");
  return (await modelKeySource()) !== "off";
}

export async function workspaceIdsFor(email: string): Promise<string[]> {
  const snap = await userRef(email).get();
  const ids = snap.get("workspaceIds");
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
}

export async function isWorkspaceMember(email: string): Promise<boolean> {
  return (await workspaceIdsFor(email)).length > 0;
}

/** Access page / super-admin allowlist: only these people get a personal workspace created on first visit. */
export function canCreatePersonalWorkspace(allowlisted: boolean, workspaceIds: readonly string[]): boolean {
  return allowlisted && workspaceIds.length === 0;
}

export async function isAllowlisted(email: string): Promise<boolean> {
  const role = (await adminDb().collection("access").doc(email).get()).get("role");
  if (role === "superadmin" && isEduEmail(email)) return true;
  if ((role === "admin" || role === "editor" || role === "viewer") && isEduEmail(email)) return true;
  // the App owner (round 6) has no row: one more read, only for an address with no staff row
  return role === undefined && (await readOwner())?.email === email;
}

export async function memberRole(workspaceId: string, email: string): Promise<WorkspaceRole | null> {
  const snap = await membersCol(workspaceId).doc(email).get();
  const role = snap.get("role");
  return role === "owner" || role === "admin" || role === "editor" ? role : null;
}

export async function assertWorkspaceMember(user: User, workspaceId: string, needed: WorkspaceRole = "editor"): Promise<WorkspaceRole> {
  // round 10 (F2): the platform operator is an admin of every workspace that exists (1 read, like a member's check)
  const operator = user.operator === true && user.role === "superadmin";
  const role = operator ? ((await workspaceRef(workspaceId).get()).exists ? "admin" : null) : await memberRole(workspaceId, user.email);
  if (!role || !workspaceHasRole(role, needed)) {
    throw new HttpError(404, "Term not found.");
  }
  return role;
}

/** First visit: create a private workspace named after the person (one transaction with its workspace.created entry;
 *  a second request racing this one finds the doc and creates nothing). */
export async function ensurePersonalWorkspace(user: SignedIn): Promise<Workspace> {
  const ref = workspaces().doc();
  const name = `${user.email.split("@")[0]}'s workspace`;
  return adminDb().runTransaction(async (tx): Promise<Workspace> => {
    const snap = await tx.get(userRef(user.email));
    const existing = snap.get("personalWorkspaceId");
    if (typeof existing === "string" && existing) {
      const ws = await tx.get(workspaceRef(existing));
      if (ws.exists) {
        return {
          id: ws.id,
          name: String(ws.get("name") ?? "My workspace"),
          ownerEmail: String(ws.get("ownerEmail") ?? user.email),
          role: "owner",
          createdAt: String(fromSnap<{ createdAt: string }>(ws).createdAt ?? ""),
        };
      }
    }
    const now = serverTimestamp();
    await appendAudit(tx, actorOf(user), { type: "workspace.created", target: { workspaceId: ref.id, email: user.email }, details: { name, personal: true } });
    tx.set(ref, { name, ownerEmail: user.email, createdAt: now, createdBy: user.email });
    tx.set(memberRef(ref.id, user.email), { role: "owner", invitedBy: user.email, createdAt: now }, { merge: true });
    const ids = new Set(workspaceIdsOf(snap));
    ids.add(ref.id);
    tx.set(userRef(user.email), { personalWorkspaceId: ref.id, workspaceIds: [...ids], ...(snap.exists ? {} : { createdAt: now }), updatedAt: now }, { merge: true });
    return { id: ref.id, name, ownerEmail: user.email, role: "owner", createdAt: now.toDate().toISOString() };
  });
}

/** The workspace a staff member added on the Access page joins (§12 item 6): the adder's own, else their first; null
 *  when they have none. Listing may create the App owner's personal workspace (its own transaction). */
export async function homeWorkspace(user: SignedIn): Promise<Workspace | null> {
  // round 10 review: the operator owns none and its list is everyone's, so its add joins no workspace (and lists none)
  if (isOperator(user)) return null;
  const list = await listWorkspaces(user);
  return list.find((w) => w.role === "owner") ?? list[0] ?? null;
}

/** Per-instance memo of a signed-in person's workspace list (3–5 reads per call otherwise, on every files request).
 *  Forgotten on invite / remove / access removal handled by this instance, and after 30 s anyway. The access-doc
 *  role check (requireRole) is remembered for at most AUTH_CACHE_MS and only for the sign-in that read it (PR Q,
 *  firebaseAdmin.ts), so a removed account is refused at once by the instance that removed it, within the minute
 *  elsewhere, and at once after it signs in again. */
const WORKSPACES_MS = 30_000;
const workspaceMemo = new Map<string, { until: number; list: Workspace[] }>();
export const forgetWorkspaces = (email?: string) => {
  if (email) workspaceMemo.delete(email);
  else workspaceMemo.clear();
  forgetMembership(email); // PR Q: requireTermAccess's remembered membership too
};

export async function listWorkspaces(user: SignedIn): Promise<Workspace[]> {
  const memo = workspaceMemo.get(user.email);
  if (memo && memo.until > Date.now()) return memo.list;
  const list = await listWorkspacesUncached(user);
  if (workspaceMemo.size >= 10_000) workspaceMemo.clear();
  workspaceMemo.set(user.email, { until: Date.now() + WORKSPACES_MS, list });
  return list;
}

/** The platform operator's list reads at most this many workspaces (one per staff member who signed in: a few dozen). */
export const OPERATOR_WORKSPACES_MAX = 500;

async function listWorkspacesUncached(user: SignedIn): Promise<Workspace[]> {
  if (user.operator === true && user.role === "superadmin") {
    // round 10 (F2): every workspace, as an admin, and never a personal workspace of its own. One read per workspace (at
    // most 500), memoized 30 s like anyone's list
    const snaps = await workspaces().limit(OPERATOR_WORKSPACES_MAX).get();
    return snaps.docs
      .map((snap) => {
        const data = fromSnap<{ name: string; ownerEmail: string; createdAt: string }>(snap);
        return { id: snap.id, name: data.name, ownerEmail: data.ownerEmail, role: "admin" as const, createdAt: data.createdAt };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  const ids = await workspaceIdsFor(user.email);
  // A read-only viewer (round 5) gets no empty workspace of their own: it could hold nothing, and as "the workspace
  // they own" it would open before the one they were invited to read.
  if (user.role !== "viewer" && canCreatePersonalWorkspace(await isAllowlisted(user.email), ids)) {
    return [await ensurePersonalWorkspace(user)];
  }
  const snaps = await Promise.all(ids.map((id) => workspaceRef(id).get()));
  const out: Workspace[] = [];
  for (const snap of snaps) {
    if (!snap.exists) continue;
    const role = await memberRole(snap.id, user.email);
    if (!role) continue;
    const data = fromSnap<{ name: string; ownerEmail: string; createdAt: string }>(snap);
    out.push({ id: snap.id, name: data.name, ownerEmail: data.ownerEmail, role, createdAt: data.createdAt });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function listMembers(workspaceId: string): Promise<WorkspaceMember[]> {
  const snaps = await membersCol(workspaceId).get();
  return snaps.docs
    .map((d) => ({ ...fromSnap<WorkspaceMember>(d), email: d.id }))
    .sort((a, b) => a.email.localeCompare(b.email));
}

export async function inviteMember(user: SignedIn, workspaceId: string, emailRaw: unknown, roleRaw: unknown): Promise<WorkspaceMember> {
  await assertWorkspaceMember(user, workspaceId, "admin");
  const email = accessEmail(emailRaw);
  if (!email) throw new HttpError(400, "Enter a complete email address.");
  if (email === user.email) throw new HttpError(400, "You are already in this workspace.");
  const refused = inviteError(email, await isAllowlisted(email));
  if (refused) throw new HttpError(400, refused);
  const role = roleRaw === "admin" || roleRaw === "editor" ? roleRaw : null;
  if (!role) throw new HttpError(400, "Role must be admin or editor.");
  // one transaction: the membership, the person's workspace list and the chain entry (re-read inside it)
  await adminDb().runTransaction(async (tx) => {
    const [member, userSnap] = await tx.getAll(memberRef(workspaceId, email), userRef(email));
    const before = member.get("role");
    if (before === "owner") throw new HttpError(400, "The owner cannot be re-invited.");
    await appendAudit(tx, actorOf(user), {
      type: "workspace.member_added",
      target: { workspaceId, email },
      details: { role, before: before === "admin" || before === "editor" ? before : null, via: "invite", invitedBy: user.email },
    });
    stageMembership(tx, workspaceId, email, role, user.email, userSnap);
  });
  forgetWorkspaces(email);
  const snap = await membersCol(workspaceId).doc(email).get();
  return { ...fromSnap<WorkspaceMember>(snap), email };
}

/** Drop every workspace membership so a removed staff account cannot reopen terms. The Access page's remove stages
 *  this into its own transaction (store.changeAccess); this standalone form (one transaction, system actor) is for a
 *  caller with no request. */
export async function revokeAllWorkspaceAccess(email: string): Promise<void> {
  await adminDb().runTransaction(async (tx) => {
    const userSnap = await tx.get(userRef(email));
    const ids = workspaceIdsOf(userSnap);
    if (!ids.length) return; // nothing to drop: nothing written, nothing logged
    await appendAudit(
      tx,
      SYSTEM_ACTOR,
      ids.map((workspaceId) => ({ type: "workspace.member_removed" as const, target: { workspaceId, email }, details: { via: "access_remove" } })),
    );
    stageAllMembershipRemovals(tx, email, ids, userSnap);
  });
  forgetWorkspaces(email);
}

export async function removeMember(user: SignedIn, workspaceId: string, emailRaw: unknown): Promise<void> {
  await assertWorkspaceMember(user, workspaceId, "admin");
  const email = accessEmail(emailRaw);
  if (!email) throw new HttpError(400, "Enter a complete email address.");
  await adminDb().runTransaction(async (tx) => {
    const [member, userSnap] = await tx.getAll(memberRef(workspaceId, email), userRef(email));
    const role = member.get("role");
    if (role === "owner") throw new HttpError(400, "The owner cannot be removed.");
    if (role !== "admin" && role !== "editor") throw new HttpError(404, "That person is not in this workspace.");
    await appendAudit(tx, actorOf(user), { type: "workspace.member_removed", target: { workspaceId, email }, details: { role, via: "members" } });
    stageMembershipRemoval(tx, workspaceId, email, userSnap);
  });
  forgetWorkspaces(email);
}

/** The workspace a request names (checked against the caller's list), else the caller's own, else their first. Round 10
 *  review: the operator owns none and its list is everyone's, so with none named it is refused (`refusal`, a 400). */
export async function resolveWorkspaceId(user: SignedIn, requested: unknown, refusal = "Choose the workspace for this term."): Promise<string> {
  const named = typeof requested === "string" && requested;
  if (!named && isOperator(user)) throw new HttpError(400, refusal);
  const list = await listWorkspaces(user);
  if (named) {
    const id = checkId(requested, "workspace id");
    if (!list.some((w) => w.id === id)) throw new HttpError(404, "Workspace not found.");
    return id;
  }
  const personal = list.find((w) => w.role === "owner") ?? list[0];
  if (!personal) throw new HttpError(403, "This account doesn't have a workspace yet.");
  return personal.id;
}

/** 2026-11-02 (SEC-003): the workspace a file read is about, re-checked against the membership row itself, not the
 *  30-second list memo: removeMember clears the memo only on the instance that ran it, so a removed member could read
 *  files on another warm instance. One read; the operator (an admin of every workspace) is not re-checked. */
export async function assertCurrentMember(user: SignedIn, workspaceId: string): Promise<string> {
  if (isOperator(user)) return workspaceId;
  if (!(await memberRole(workspaceId, user.email))) {
    workspaceMemo.delete(user.email);
    throw new HttpError(404, "Workspace not found.");
  }
  return workspaceId;
}

/** Round 10 review: the workspace a request with no term acts on (Files, its zip, Email settings): the caller's own,
 *  else their first, else null. The operator owns none, so it gets the one it names (`requested`, checked against its
 *  list) or null, never the first of everyone's. */
export async function defaultWorkspaceId(user: SignedIn, requested: unknown): Promise<string | null> {
  if (isOperator(user)) return typeof requested === "string" && requested ? resolveWorkspaceId(user, requested) : null;
  const list = await listWorkspaces(user);
  return (list.find((w) => w.role === "owner") ?? list[0])?.id ?? null;
}

/** Round 10 (F2): the workspaces whose terms the caller may list (store.listTerms / listTermRefs): the ids on
 *  users/{email} (1 read), or "all" for the platform operator (no read). */
export async function allowedWorkspaceIds(user: Pick<User, "email" | "role" | "operator">): Promise<ReadonlySet<string> | "all"> {
  if (user.operator === true && user.role === "superadmin") return "all";
  return new Set(await workspaceIdsFor(user.email));
}

/** Pure helper for isolation tests: terms the caller may see. */
export function filterTermsByWorkspace<T extends { workspaceId?: string }>(terms: T[], allowed: Iterable<string>): T[] {
  const ok = new Set(allowed);
  return terms.filter((t) => typeof t.workspaceId === "string" && ok.has(t.workspaceId));
}
