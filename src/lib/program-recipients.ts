// Server only. Settings › Advisor addresses: the advisor (To) and program director (CC) addresses per program, remembered
// for every term of a workspace. They are text the Export page puts into the ready-to-paste message and the
// Program files table; the app sends no email (owner decision, 2026-10-29). Every change is one transaction with its
// settings.email_program_recipients chain entry (the changed programs, before/after; the type name is kept so older
// History rows and new ones read alike).
import type { DocumentReference } from "firebase-admin/firestore";
import { actorOf } from "./audit-actor";
import { appendAudit } from "./audit-chain";
import { adminDb, HttpError, type SignedIn } from "./firebaseAdmin";
import { cleanProgramRecipients, parseRecipients, PROGRAM_RECIPIENTS_MAX, type ProgramRecipients } from "./program-message";
import { isOperator } from "./operator";
import { cutWhole } from "./choices";
import { HALF_REFUSAL, loneHalfIn } from "./store";
import { memberRole } from "./workspaces";

export interface ProgramRecipientsSettings {
  programRecipients: Record<string, ProgramRecipients>;
}

export async function getProgramRecipients(workspaceId: string | null): Promise<ProgramRecipientsSettings> {
  const ws = workspaceId ? await adminDb().collection("workspaces").doc(workspaceId).get() : null;
  return { programRecipients: cleanProgramRecipients(ws?.get("programRecipients")) ?? {} };
}

/** The programs whose {to, cc} differ between two maps, with both sides (bounded by the 100-program cap). */
function changedPrograms(before: Record<string, ProgramRecipients>, after: Record<string, ProgramRecipients>) {
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const changed = names.filter((n) => before[n]?.to !== after[n]?.to || before[n]?.cc !== after[n]?.cc);
  const pick = (m: Record<string, ProgramRecipients>) => Object.fromEntries(changed.map((n) => [n, m[n] ?? null]));
  return { changed, before: pick(before), after: pick(after) };
}

const checkRows = (rows: Record<string, ProgramRecipients>) => {
  for (const [program, r] of Object.entries(rows)) {
    const bad = [...parseRecipients(r.to).bad, ...parseRecipients(r.cc).bad];
    if (bad.length) throw new HttpError(400, `${program}: not an email address: ${bad.join(", ")}`);
  }
};

/**
 * Change the remembered addresses: `programRecipients` (the whole map) or `programRecipientsPatch` (these programs
 * only, merged into the saved map; null clears one), by any member of the workspace (Erin fills them in once; every
 * term's Export page reads them). Checked before anything is written; ONE transaction reads the workspace doc, appends
 * the chain entry for the programs that really change and updates the doc (a program cleared is really gone). A save
 * that changes nothing writes nothing and logs nothing.
 */
export async function patchProgramRecipients(user: SignedIn, workspaceId: string | null, body: Record<string, unknown>): Promise<ProgramRecipientsSettings> {
  // round 9 (review of round 8): a program or an address with a lone half of a surrogate pair was a raw 500 (Firestore
  // refuses one): refused in words before anything is read or written, as every route that stores a text does
  if (loneHalfIn(body)) throw new HttpError(400, HALF_REFUSAL);
  let whole: Record<string, ProgramRecipients> | undefined;
  let patch: Record<string, ProgramRecipients | null> | undefined;
  if (body.programRecipients !== undefined) {
    const next = cleanProgramRecipients(body.programRecipients);
    if (!next) throw new HttpError(400, "programRecipients must map each program to {to, cc}.");
    checkRows(next);
    whole = next;
  }
  if (body.programRecipientsPatch !== undefined) {
    if (whole !== undefined) throw new HttpError(400, "Send programRecipients or programRecipientsPatch, not both.");
    const raw = body.programRecipientsPatch;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "programRecipientsPatch must map each program to {to, cc} or null.");
    const entries = Object.entries(raw as Record<string, unknown>);
    if (entries.length > PROGRAM_RECIPIENTS_MAX) throw new HttpError(400, `programRecipientsPatch can name at most ${PROGRAM_RECIPIENTS_MAX} programs.`);
    const kept = entries.filter(([, v]) => v !== null);
    const rows = cleanProgramRecipients(Object.fromEntries(kept)) ?? {};
    checkRows(rows);
    if (Object.keys(rows).length !== kept.length) throw new HttpError(400, "programRecipientsPatch must map each program to {to, cc} or null.");
    // a program cleared is named as cleanProgramRecipients names a kept one (cut before a character)
    patch = { ...rows, ...Object.fromEntries(entries.filter(([, v]) => v === null).map(([k]) => [cutWhole(k.trim(), 40), null])) };
  }
  if (whole === undefined && patch === undefined) return getProgramRecipients(workspaceId);
  // round 10 review: the operator owns no workspace, so a workspace setting needs the one it names (the route's)
  if (!workspaceId && isOperator(user)) throw new HttpError(400, "Choose the workspace for these settings.");
  if (!workspaceId) throw new HttpError(403, "This account doesn't have a workspace yet.");
  // round 10 (F2): the platform operator is an admin of every workspace, with no member doc to read
  const role = user.operator === true ? "admin" : await memberRole(workspaceId, user.email);
  if (!role && user.role !== "superadmin") throw new HttpError(403, "You are not a member of this workspace.");
  const db = adminDb();
  const wsRef: DocumentReference = db.collection("workspaces").doc(workspaceId);
  await db.runTransaction(async (tx) => {
    const wsSnap = await tx.get(wsRef);
    const saved = cleanProgramRecipients(wsSnap.get("programRecipients")) ?? {};
    let next = whole ?? { ...saved };
    if (patch) {
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) delete next[k];
        else next[k] = v;
      }
      if (Object.keys(next).length > PROGRAM_RECIPIENTS_MAX) throw new HttpError(400, `A workspace keeps at most ${PROGRAM_RECIPIENTS_MAX} programs here.`);
    }
    next = { ...next };
    const diff = changedPrograms(saved, next);
    if (!diff.changed.length) return; // nothing changes: nothing written, nothing logged
    await appendAudit(tx, actorOf(user), { type: "settings.email_program_recipients", target: { workspaceId }, details: { programs: diff.changed, before: diff.before, after: diff.after } });
    // an existing workspace doc is updated, so a program cleared from the map is really gone (a merge would keep it)
    if (wsSnap.exists) tx.update(wsRef, { programRecipients: next });
    else tx.set(wsRef, { programRecipients: next }, { merge: true });
  });
  return getProgramRecipients(workspaceId);
}
