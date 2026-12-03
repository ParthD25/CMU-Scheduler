// The legacy Ask memory API reads and clears template counts from the server-only ask_prefs/{email} document.
// An address locates the document for access cleanup. Only a matching Firebase UID can read or clear it as their own.
// Unattributed documents stay hidden. Ask no longer writes memory, and access removal still deletes the document.
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { parseChangeCommand } from "./ask-auto";
import { normalize } from "./advisor-ask";
import { actorOf } from "./audit-actor";
import { appendAudit } from "./audit-chain";
import { adminDb, plain, type User } from "./firebaseAdmin";

export const ASK_INTENTS = [
  "schedule <student>",
  "who is in <section>",
  "sections <course>",
  "full sections",
  "needs attention",
  "conflicts",
  "summary",
  "move <student> <course> to <section>",
  "put <student> in <course> <section>",
  "swap <course> to <alt course> <section> for <student>",
  "fix the time conflict for <student>",
] as const;
export type AskIntent = (typeof ASK_INTENTS)[number];
/** The most intents kept; the template list is shorter, so this only guards a hand-edited doc. */
export const MAX_INTENTS = 20;

const askPrefs = () => adminDb().collection("ask_prefs");
/** The person's prefs doc, for a removal to delete in its own transaction (round 5 §6a: they go with the access). */
export const prefsRef = (email: string) => askPrefs().doc(email);
const SECTION = /\b\d{2}-?\d{3}\s+[A-Za-z]\d{0,2}\b/;
const COURSE = /\b\d{2}-?\d{3}\b/;

/** The template a question is an instance of, or null (an open question is not remembered at all). */
export function intentOf(question: string): AskIntent | null {
  const cmd = parseChangeCommand(question);
  if (cmd) {
    return cmd.kind === "move"
      ? "move <student> <course> to <section>"
      : cmd.kind === "put"
        ? "put <student> in <course> <section>"
        : cmd.kind === "swap"
          ? "swap <course> to <alt course> <section> for <student>"
          : "fix the time conflict for <student>";
  }
  const q = normalize(question).toLowerCase();
  if (/\b(full|over[\s-]*(?:the\s+)?(?:max|capacity))\b/.test(q)) return "full sections";
  if (/\b(unplaced|not placed|needs? attention|missing)\b/.test(q)) return "needs attention";
  if (/\b(conflicts?|clash(?:es)?|overlap)\b/.test(q)) return "conflicts";
  if (/\b(summary|how many|overview|totals?)\b/.test(q)) return "summary";
  if (SECTION.test(q) && /\b(who|which students|list|roster)\b/.test(q)) return "who is in <section>";
  if (/\b(schedule|classes|taking)\b/.test(q)) return "schedule <student>";
  if (COURSE.test(q)) return "sections <course>";
  return null;
}

export interface AskPrefs {
  defaultTermId: string | null;
  defaultProgram: string | null;
  intents: Record<string, number>;
  updatedAt: string | null;
}

/** Only preferences attributable to the signed-in account are returned. */
export async function readPrefs(user: Pick<User, "uid" | "email">): Promise<AskPrefs | null> {
  const d = (await prefsRef(user.email).get()).data();
  if (!d || !user.uid || d.uid !== user.uid) return null;
  const intents: Record<string, number> = {};
  for (const [k, v] of Object.entries((d.intents ?? {}) as Record<string, unknown>)) {
    if ((ASK_INTENTS as readonly string[]).includes(k) && typeof v === "number" && v > 0) intents[k] = v;
  }
  return {
    defaultTermId: typeof d.defaultTermId === "string" ? d.defaultTermId : null,
    defaultProgram: typeof d.defaultProgram === "string" ? d.defaultProgram : null,
    intents,
    updatedAt: d.updatedAt instanceof Timestamp ? (plain(d.updatedAt) as string) : null,
  };
}

/** The prefs as they may be used now: a term or program outside the current scope is dropped silently; intents are the
 *  most used MAX_INTENTS (ties by template order, so the oldest templates go last). */
export function validatePrefs(p: AskPrefs | null, scope: { termIds: readonly string[]; programs: readonly string[] | "all" }): AskPrefs | null {
  if (!p) return null;
  const top = Object.entries(p.intents)
    .sort((a, b) => b[1] - a[1] || ASK_INTENTS.indexOf(a[0] as AskIntent) - ASK_INTENTS.indexOf(b[0] as AskIntent))
    .slice(0, MAX_INTENTS);
  return {
    defaultTermId: p.defaultTermId && scope.termIds.includes(p.defaultTermId) ? p.defaultTermId : null,
    defaultProgram: p.defaultProgram && (scope.programs === "all" || scope.programs.includes(p.defaultProgram)) ? p.defaultProgram : null,
    intents: Object.fromEntries(top),
    updatedAt: p.updatedAt,
  };
}

export interface QuickChip {
  label: string;
  /** What the chip puts in the question box. */
  text: string;
  /** A complete question (asked at once); otherwise the text is a start the person finishes. */
  complete: boolean;
}

const START: Record<AskIntent, string> = {
  "schedule <student>": "schedule ",
  "who is in <section>": "who is in ",
  "sections <course>": "sections ",
  "full sections": "full sections",
  "needs attention": "needs attention",
  conflicts: "conflicts",
  summary: "summary",
  "move <student> <course> to <section>": "move ",
  "put <student> in <course> <section>": "put ",
  "swap <course> to <alt course> <section> for <student>": "swap ",
  "fix the time conflict for <student>": "fix the time conflict for ",
};

/** Up to 4 chips: the most used intents, deterministic (no model). The default program fills "needs attention" for an
 *  advisor of several programs; a change template is offered only to someone who may edit. */
export function quickChips(p: AskPrefs | null, opts: { canEdit: boolean; programs: readonly string[] | "all" }): QuickChip[] {
  if (!p) return [];
  const change = (i: string) => /^(move|put|swap|fix)\b/.test(i);
  return Object.entries(p.intents)
    .sort((a, b) => b[1] - a[1] || ASK_INTENTS.indexOf(a[0] as AskIntent) - ASK_INTENTS.indexOf(b[0] as AskIntent))
    .map(([i]) => i as AskIntent)
    .filter((i) => opts.canEdit || !change(i))
    .slice(0, 4)
    .map((i) => {
      const fill = i === "needs attention" && p.defaultProgram && opts.programs !== "all" && opts.programs.length > 1 ? ` ${p.defaultProgram}` : "";
      const text = `${START[i]}${fill}`;
      return { label: `${i.replace(/<[^>]+>/g, "…")}${fill}`, text, complete: !text.endsWith(" ") };
    });
}

/** "What Ask remembers", in plain words. */
export function describePrefs(p: AskPrefs | null, termName: (id: string) => string | null): string[] {
  if (!p || (!p.defaultTermId && !p.defaultProgram && !Object.keys(p.intents).length)) return ["Nothing yet."];
  const out: string[] = [];
  const name = p.defaultTermId ? termName(p.defaultTermId) : null;
  if (name) out.push(`The term you asked about last: ${name}.`);
  if (p.defaultProgram) out.push(`The program you asked about last: ${p.defaultProgram}.`);
  const top = Object.entries(p.intents).sort((a, b) => b[1] - a[1]);
  if (top.length) out.push(`The kinds of questions you ask most: ${top.map(([i, n]) => `“${i}” (${n})`).join(", ")}.`);
  out.push("Ask never keeps your questions, Andrew IDs or names; only these counts.");
  return out;
}

/** Clear the account's document and audit it (an advisor's entry carries their workspace).
 *  An empty, unrelated, or repeated Clear writes nothing. True when it cleared. */
export async function clearPrefs(user: User): Promise<boolean> {
  const ref = prefsRef(user.email);
  return adminDb().runTransaction(async (tx) => {
    const stored = await tx.get(ref);
    if (!stored.exists || !user.uid || stored.get("uid") !== user.uid) return false;
    // the chain's ask.prefs_cleared (round 6 §3.1), in this transaction: the templates' counts, never a question
    await appendAudit(tx, actorOf(user), {
      type: "ask.prefs_cleared",
      target: { email: user.email, ...(user.advisor?.workspaceId ? { workspaceId: user.advisor.workspaceId } : {}) },
      details: { intents: Object.keys((stored.get("intents") as Record<string, unknown> | undefined) ?? {}).length, hadTerm: typeof stored.get("defaultTermId") === "string" },
    });
    tx.delete(ref);
    tx.create(adminDb().collection("access_log").doc(), {
      ...(user.advisor?.workspaceId ? { workspaceId: user.advisor.workspaceId } : {}),
      ts: FieldValue.serverTimestamp(),
      actor: user.email,
      action: "ask_prefs_cleared",
      email: user.email,
      role: user.role,
      previousRole: user.role,
    });
    return true;
  });
}
