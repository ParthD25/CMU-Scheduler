// The ready-to-paste message for program files: pure helpers (no Firebase) shared by the browser, the routes and
// node:test. The app sends no email (owner decision, 2026-10-29): these build the To / CC, subject and body a staff
// member copies into their own mail client, and remember the per-program addresses. Nothing here sends.

import { when } from "./time-text";
import { cutWhole } from "./choices";

export const EMAIL_SUBJECT_MAX = 200;
export const EMAIL_BODY_MAX = 20_000;

const ADDRESS_RE = /^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
export const isEmailAddress = (s: string) => s.length <= 254 && ADDRESS_RE.test(s);
/** "a@x.edu, b@x.edu; c@y.org" (commas, semicolons, spaces or new lines) → lower-cased unique addresses + rejects. */
export function parseRecipients(text: string): { ok: string[]; bad: string[] } {
  const ok: string[] = [];
  const bad: string[] = [];
  for (const raw of text.split(/[,;\s]+/)) {
    const e = raw.trim().replace(/^<|>$/g, "").toLowerCase();
    if (!e) continue;
    if (!isEmailAddress(e)) bad.push(raw.trim());
    else if (!ok.includes(e)) ok.push(e);
  }
  return { ok, bad };
}

// ---------- recipients: Settings (remembered per workspace) > the files; a term's own override from older versions wins ----------
export interface ProgramRecipients {
  to: string; // advisors
  cc: string; // program directors
}
export const PROGRAM_RECIPIENTS_MAX = 100;

/** Keep only well-formed entries: program -> {to, cc} strings (bounded). null when nothing valid is left. */
export function cleanProgramRecipients(raw: unknown): Record<string, ProgramRecipients> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, ProgramRecipients> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, PROGRAM_RECIPIENTS_MAX)) {
    // round 9 (review of round 8): each cut before a character (choices.ts cutWhole); a cut by UTF-16 unit kept half of
    // an emoji, which Firestore stored as U+FFFD
    const program = cutWhole(k.trim(), 40);
    if (!program || !v || typeof v !== "object") continue;
    const o = v as { to?: unknown; cc?: unknown };
    out[program] = { to: cutWhole(String(o.to ?? "").trim(), 2000), cc: cutWhole(String(o.cc ?? "").trim(), 2000) };
  }
  return out;
}

export type RecipientSource = "term" | "settings" | "files" | "none";

/** The To / CC a program's message starts with, and where they came from. Round 9 (C4): this term's own row
 *  (`program.termRecipients`, what was typed on Export for this term, saved as typed) comes first, on a Test term too,
 *  since it was typed for that term. Otherwise, on a Test term (`testTerm`) nothing is filled in: a rehearsal must not
 *  reach the real advisors by a slip of the hand, so Settings and the files never fill it. */
export function recipientsFor(
  program: { name: string; advisorEmails: string; directorEmails: string; termRecipients?: ProgramRecipients | null },
  settings: Record<string, ProgramRecipients> | null | undefined,
  termOverride?: string | null,
  options: { testTerm?: boolean } = {},
): { to: string; cc: string; source: RecipientSource } {
  const own = program.termRecipients;
  // round 9: a stored row with no address at all is no row (older saves kept a cleared row as {to:'', cc:''})
  if (own && (own.to.trim() || own.cc.trim())) return { to: own.to.trim(), cc: own.cc.trim(), source: "term" };
  if (options.testTerm) return { to: "", cc: "", source: "none" };
  const remembered = settings?.[program.name];
  const cc = (remembered?.cc || program.directorEmails || "").trim();
  if (termOverride?.trim()) return { to: termOverride.trim(), cc, source: "term" };
  if (remembered?.to?.trim()) return { to: remembered.to.trim(), cc, source: "settings" };
  if (program.advisorEmails.trim()) return { to: program.advisorEmails.trim(), cc, source: "files" };
  return { to: "", cc, source: "none" };
}

type RecipientProgram = { name: string; advisorEmails: string; directorEmails: string; termAdvisorEmails?: string; termRecipients?: ProgramRecipients | null };

/** The To / CC each program starts with on Export: one rule for the Program files table and for the message panel,
 *  recipientsFor (this term's own To/CC, else the older per-term advisor emails, else Settings › Advisor
 *  addresses, else the files; on a Test term only its own).
 *  `settings` is null until Settings › Advisor addresses has loaded. */
export function startingRecipients(
  programs: readonly RecipientProgram[],
  settings: Record<string, ProgramRecipients> | null | undefined,
  options: { testTerm?: boolean } = {},
): Record<string, ProgramRecipients> {
  return Object.fromEntries(
    programs.map((p) => {
      const r = recipientsFor(p, settings, p.termAdvisorEmails, options);
      return [p.name, { to: r.to, cc: r.cc }];
    }),
  );
}

/** The message panel's rows when the starting recipients change (Settings › Advisor addresses loaded, or saved again): a
 *  field still holding what it was filled with takes the new starting value; a field typed in since keeps the typing. */
export function refreshedRecipients(
  current: Record<string, ProgramRecipients>,
  filled: Record<string, ProgramRecipients>,
  next: Record<string, ProgramRecipients>,
): Record<string, ProgramRecipients> {
  const out = { ...current };
  for (const [name, want] of Object.entries(next)) {
    const cur = current[name] ?? { to: "", cc: "" };
    const was = filled[name] ?? { to: "", cc: "" };
    out[name] = { to: cur.to === was.to ? want.to : cur.to, cc: cur.cc === was.cc ? want.cc : cur.cc };
  }
  return out;
}

/** What "Remember for every term" saves: only the typed rows, sent as programRecipientsPatch so the server merges
 *  them into the map it holds at that moment (round 9: a full map built from what the page loaded dropped programs
 *  added under Settings since). A row whose To and CC are both empty is left out, so a blank row never wipes a saved
 *  entry (the panel offers no Remember on a Test term). */
export function rememberedRecipients(
  rows: readonly { name: string; to: string; cc: string }[],
): Record<string, ProgramRecipients> {
  const out: Record<string, ProgramRecipients> = {};
  for (const r of rows) {
    const to = r.to.trim();
    const cc = r.cc.trim();
    if (to || cc) out[r.name] = { to, cc };
  }
  return out;
}

// ---------- Export › Program files: who acknowledged what, and where each program's workbook stands ----------
/** The fields of an audit event (types.ts AuditEvent) these helpers read. */
export interface AuditLike {
  ts: string;
  actor: string;
  action: string;
  runId: string | null;
  versionId: string | null;
  meta: Record<string, unknown>;
}

/** The newest event of `action` per value of meta[field], in one run (and one version when given). On Export the
 *  acknowledgements are read from the run on screen (a draft) and the downloads from the run the program files come
 *  from (the FINAL run when a newer draft is open), so each is asked for with its own run. */
export function latestEventBy<E extends AuditLike>(
  events: readonly E[],
  action: string,
  field: string,
  scope: { runId: string; versionId?: string },
): Map<string, E> {
  const out = new Map<string, E>();
  for (const e of [...events].sort((a, b) => b.ts.localeCompare(a.ts))) {
    if (e.action !== action || e.runId !== scope.runId) continue;
    if (scope.versionId !== undefined && e.versionId !== scope.versionId) continue;
    const key = String(e.meta[field]);
    if (!out.has(key)) out.set(key, e);
  }
  return out;
}

export type ProgramFileState = "marked_sent" | "downloaded" | "not_sent";
export interface ProgramFileStatus {
  state: ProgramFileState;
  /** The chip: "Marked sent", "Downloaded, not sent", "Not sent yet". */
  label: string;
  /** For a mark, who and when: "lead · Oct 19, 2:10 PM ET"; "" when there is nothing to add. */
  detail: string;
  /** The whole line: "Marked sent lead · Oct 19, 2:10 PM ET", "Downloaded, not sent". */
  text: string;
  /** Who did it (the full address, for a tooltip), or null. */
  actor: string | null;
}

const localPart = (email: string) => email.split("@")[0];

/** A program workbook's status on Export, for the run the program files come from. In this order: marked as sent by
 *  someone (a mark_sent event; with `versionId`, the files' version, a mark of that version first), else downloaded (its
 *  advisor_X.xlsx or the advisors.zip export) but not sent, else not sent yet. The app sends no email, so the staff
 *  member who sent the file from their own mail client marks it sent. */
export function programFileStatus(program: string, runId: string, events: readonly AuditLike[], versionId?: string): ProgramFileStatus {
  const line = (state: ProgramFileState, label: string, detail: string, actor: string | null): ProgramFileStatus => ({ state, label, detail, text: detail ? `${label} ${detail}` : label, actor });
  const markedHere = versionId === undefined ? undefined : latestEventBy(events, "mark_sent", "program", { runId, versionId }).get(program);
  const marked = markedHere ?? latestEventBy(events, "mark_sent", "program", { runId }).get(program);
  if (marked) return line("marked_sent", "Marked sent", `${localPart(marked.actor)} · ${when(marked.ts)}`, marked.actor);
  const exports = latestEventBy(events, "export", "file", { runId });
  const downloaded = [exports.get(`advisor_${program}.xlsx`), exports.get("advisors.zip")].filter((e) => e).sort((a, b) => b!.ts.localeCompare(a!.ts))[0];
  if (downloaded) return line("downloaded", "Downloaded, not sent", "", downloaded.actor);
  return line("not_sent", "Not sent yet", "", null);
}

export const DEFAULT_SUBJECT = "Heads-up: incoming {PROGRAM} schedules for {TERM} ({STATUS})";
export const DEFAULT_BODY = `Hello,

Attached is the {STATUS} first-semester schedule workbook for the incoming {PROGRAM} students, {TERM}.

Students may contact you before SIO shows their schedules; until then this workbook is the reference. The "Needs attention" sheet lists anything still open, and the "Over max" sheet lists sections that are over their room max: please don't promise a seat there.

Thank you,
{SENDER}`;

export interface TemplateVars {
  PROGRAM: string;
  TERM: string;
  STATUS: string; // "FINAL" | "DRAFT"
  SENDER: string;
}

export function fillTemplate(text: string, vars: TemplateVars): string {
  return text.replace(/\{(PROGRAM|TERM|STATUS|SENDER)\}/g, (_, k: keyof TemplateVars) => vars[k]);
}

export const statusWord = (final: boolean) => (final ? "FINAL" : "DRAFT");

// ---------- Test terms: every message says so, in the subject and in the first line of the body ----------
export const TEST_TERM_SUBJECT_PREFIX = "[TEST DATA] ";
export const TEST_TERM_BODY_LINE = "This is a TEST term, not the real class.";
export const TEST_TERM_RECIPIENTS_NOTE = "Test term: recipients are not filled in; every file says TEST DATA";

/** A filled subject and body for a Test term: the prefix first, the line first; never added twice. Other terms pass
 *  through unchanged. */
export function markTestTerm(message: { subject: string; body: string }, testTerm: boolean): { subject: string; body: string } {
  if (!testTerm) return message;
  const subject = message.subject.startsWith(TEST_TERM_SUBJECT_PREFIX) ? message.subject : `${TEST_TERM_SUBJECT_PREFIX}${message.subject}`;
  const body = message.body.startsWith(TEST_TERM_BODY_LINE) ? message.body : `${TEST_TERM_BODY_LINE}\n\n${message.body}`;
  return { subject: cutWhole(subject, EMAIL_SUBJECT_MAX), body: cutWhole(body, EMAIL_BODY_MAX) }; // round 9: whole characters
}

/** Why the message panel's Copy recipients is off: no program's row has a To address (round 8.2, review §4.3; the
 *  button had no reason, and on a Test term it is always off until an address is typed). A Test term starts every To
 *  empty on purpose (startingRecipients), so it says that instead of pointing at Settings, which it never reads. Shown
 *  as the button's title and in a line under it. null once a row has a To address, and (round 8.2, review 8.2 #10)
 *  when there is no row at all: no program has students in the files' run, so there is no To field to fill and
 *  "add one … or type it here" can't help. The panel keeps the button off then, like its others, and the main
 *  button's line already says "No program has students in this run, so there is nothing to download." */
export function copyRecipientsWhy(testTerm: boolean, rows: readonly { to: { ok: readonly string[] } }[]): string | null {
  if (!rows.length || rows.some((r) => r.to.ok.length)) return null;
  return testTerm
    ? "No To address yet. On a Test term the To fields start empty; type an address to copy it."
    : "No To address yet · add one under Settings › Advisor addresses or type it here.";
}

/** The ready-to-paste message (one block per program), as message_to_paste.txt in the zip. */
export function pasteMessage(
  programs: { program: string; to: string[]; cc: string[]; subject: string; body: string; attachmentName: string }[],
): string {
  return programs
    .map(
      (p) =>
        `=== ${p.program} ===\nTo: ${p.to.join(", ") || "(add recipient)"}\nCC: ${p.cc.join(", ") || "—"}\nSubject: ${p.subject}\nAttach: ${p.attachmentName}\n\n${p.body}\n`,
    )
    .join("\n");
}

/** mailto: link with the subject and body filled (attachments can't travel in a link). */
export function mailtoLink(to: string[], cc: string[], subject: string, body: string): string {
  const q = new URLSearchParams();
  if (cc.length) q.set("cc", cc.join(","));
  q.set("subject", subject);
  q.set("body", body);
  return `mailto:${to.join(",")}?${q.toString().replace(/\+/g, "%20")}`;
}

// ---------- advisor sign-in line (brief 4) ----------
/** The one line an advisor with sign-in access gets: no token, no magic link, just where to sign in with Google. */
export const advisorSignInLine = (site: string) => `Sign in to view or request changes: ${site.replace(/\/+$/, "")}/signin`;

/**
 * Append the sign-in line only when EVERY recipient (the caller passes To and CC) has active advisor access for this
 * program and term (one message goes to all of them, so a mixed list gets no line: the preview says who lacks access).
 * The line is never added twice.
 */
export function withAdvisorSignInLine(text: string, site: string, toAddresses: readonly string[], hasAccess: ReadonlySet<string>): string {
  if (!toAddresses.length || !toAddresses.every((a) => hasAccess.has(a.toLowerCase()))) return text;
  const line = advisorSignInLine(site);
  if (text.includes(line)) return text;
  return `${text.replace(/\s+$/, "")}\n\n${line}\n`;
}

// ---------- /exports › "Preview the full message" ----------
export type PreviewRow = { name: string; to: { ok: string[] }; cc: { ok: string[] }; subject: string; body: string };

/** The program the preview shows: the one Erin picked, else the first with a To address. */
export const previewProgram = <T extends PreviewRow>(rows: readonly T[], picked: string | null): T | undefined =>
  rows.find((r) => r.name === picked) ?? rows.find((r) => r.to.ok.length) ?? rows[0];

/** One program's message as it reads when pasted; `hasAccess` (null while unknown) decides the sign-in line. */
export function previewMessage(row: PreviewRow, site: string, hasAccess: ReadonlySet<string> | null): string {
  const everyone = [...row.to.ok, ...row.cc.ok];
  const body = hasAccess ? withAdvisorSignInLine(row.body, site, everyone, hasAccess) : row.body;
  return [`To: ${row.to.ok.join(", ") || "—"}`, ...(row.cc.ok.length ? [`CC: ${row.cc.ok.join(", ")}`] : []), `Subject: ${row.subject}`, "", body].join("\n");
}
