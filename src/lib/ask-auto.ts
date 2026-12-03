// Ask "Auto" mode (round 5 §6b): pure, shared by the advisor and staff routes and node:test. Ask PROPOSES one student's
// section change; the person approves each proposal with its own Apply, which goes through the same edit route as a
// direct edit (edits.applyCheckedChange re-checks everything on the head at apply time). Nothing here writes anything.
//   - A strict parser first, so Auto works with no model: "move <student> <course> to <section>", "put <student> in
//     <course> <section>", "swap <course> to <alt course> <section> for <student>", "fix the time conflict for
//     <student>", and (round 6) "move <student> to a different section of <course> [if one has seats]", which proposes
//     the best open section of that course that fits the student's week. The whole sentence must be the command:
//     anything around it ("… and also list MAM") is not a command. A request no form matches gets the forms that do.
//   - Only move / place / switch. Drops, overrides, locks, program mappings, access, roles, permissions and settings
//     stay manual (R5-9).
//   - Never invents: the student is an exact Andrew ID or name of the scope given, the section an exact section of the
//     term; seats, conflicts and the plan come from checkChangeRequest on the head. Every proposal cites its rows.
import { changeTargets, checkChangeRequest, notASection, type ChangeTarget } from "./advisor-scope";
import { nameForms, normalize, NOT_IN_DATA } from "./advisor-ask";
import { hardConflicts } from "./final-check";
import { seatSide, sectionGroupLoads } from "./over-max";
import { isZSection } from "./section-kind";
import type { Assignment, Dataset, Student, Unplaced } from "./types";

export type ChangeCommand =
  /** `section: null` when none is named ("to a different section of 94-700", "if one has seats"): the best open
   *  section of the course that fits the student's week (openSectionsFor), never the one they are in. `from` (round
   *  8.2): the section the request says the student is in, only when its letter was typed ("move x from 95-703 A to
   *  B"); a student who is not in it is not moved (notInSection). `whole` (round 8.2 fix): the student with the "in" or
   *  "out of" read as the source word put back ("move Ji In 95-703 A to B"), tried only when `who` is nobody, so a
   *  name ending in "In" still reads as before (resolveCommandStudent). */
  | { kind: "move" | "put"; who: string; course: string; section: string | null; from?: string; whole?: string }
  | { kind: "swap"; who: string; course: string; toCourse: string; section: string }
  | { kind: "fix"; who: string };

/** The proposal shown before Apply: the change, seats before → after for both sections, and the cited rows. */
export interface AutoProposal {
  student: string;
  name: string | null;
  program: string;
  /** The course in the student's plan, and the course they would take (an alternative for a switch). */
  course: string;
  toCourse: string;
  from: string | null;
  to: string;
  kind: "move" | "add" | "switch";
  seatsFrom: { key: string; before: number; after: number; capacity: number } | null;
  seatsTo: { key: string; before: number; after: number; capacity: number };
  /** Always null on a proposal (a clashing target is never proposed); kept so the preview can say "no conflict". */
  conflict: string | null;
  /** The student's plan row and both section rows, as the data has them. */
  citations: string[];
  /** The head version the proposal was computed on; Apply sends it (a changed head is re-checked, never trusted). */
  baseVersionId: string;
}

export const READ_ONLY_ASK = "You have read-only access. Use Request a change on the student's row.";
export const STAFF_READ_ONLY_ASK = "You have read-only access, so Ask can't propose changes. Ask an editor to make this one.";
export const AUTO_OFF = "Turn on Auto to have Ask propose this change, or use the student's row.";
/** Every form the strict parser reads, in plain words; each one parses once its placeholders are filled in (a test
 *  proves it). Round 8.2: the list form (parseIdList), one proposal per ID. */
export const CHANGE_EXAMPLES =
  "I can propose: move <student> <course> to <section>; move <Andrew ID>, <Andrew ID> from <course> <section> to <section>; move <student> to a different section of <course>; put <student> in <course> <section>; swap <course> to <other course> <section> for <student>; fix the conflicts for <student>.";
/** A request no form matched and no model turned into a change (none set up, it failed, or it found no change): the
 *  forms that always work, never an unrelated sentence (round 6 §12 item 3). The name is round 5's, which both Ask
 *  routes import; it no longer says open requests are unavailable. */
export const OPEN_UNAVAILABLE = `I can't turn that into a change. ${CHANGE_EXAMPLES}`;
export const MANUAL_ONLY =
  "Ask only proposes moving, placing or switching a student's section. Drops, overrides, locks and program mappings stay manual.";
export const NO_ACCESS_CHANGES = "Ask never changes access, roles, permissions, settings, program mappings or locks.";
/** Ask never contacts anyone (2026-10-30: told to "email the BIDA students their new schedules", the browser model
 *  proposed seat moves). Said before any rule or model reads the sentence. */
export const NO_MESSAGES = "Ask never emails, messages or notifies anyone. Download the schedule on Export and send it yourself.";
const CONTACT_RE =
  /\b(?:[Ee]-?mail|[Nn]otify|[Mm]essage|[Tt]ext|DM|[Pp]ing)\s+(?:the|all|every|each|everyone|him|her|them|their|students?|advisors?|x\d{3,}|\p{Lu})|\b[Ss]end\b[^.?!]{0,40}\b(?:e-?mails?|messages?|notes?|notifications?|reminders?|schedules?)\b[^.?!]{0,40}\bto\b/u;
export const asksToContact = (request: string): boolean => CONTACT_RE.test(request);
export const finalNoProposals = (status: string) =>
  status === "final"
    ? "This term is final, so Ask doesn't propose changes. An admin can take it back from final first with Undo final (admin) on Export."
    : `This term is ${status}, so Ask doesn't propose changes.`;

const COURSE = String.raw`(\d{2})-?(\d{3})`;
const LETTER = String.raw`([A-Za-z]\d{0,2})`;
/** "please", "kindly", "can you (please)", "I want (you) to": the same openings asksForChange accepts. */
const LEAD = String.raw`^\s*(?:(?:please|pls|kindly)\s+|(?:can|could|would|will)\s+you\s+(?:please\s+)?|i\s+(?:want|need|would\s+like)\s+(?:you\s+)?to\s+)?`;
/** The end of the sentence, with a closing "please" or "thanks" allowed. */
const END = String.raw`(?:\s*,?\s+(?:please|pls|thanks|thank\s+you))?\s*[.!?]?\s*$`;
const SECTION_AT = String.raw`(?:section\s+)?(?:${COURSE}\s+)?${LETTER}`;
/** move <student> [from | out of | in] <course> [<letter>] to|into <section>; the source letter is captured (round 8.2)
 *  and checked. The source words are the ID list's (round 8.2 fix, review finding 3): with "from" alone, the shortest
 *  student swallowed "out of" or "in" ("I don't see test0007 out of in …"). */
const MOVE_RE = new RegExp(`${LEAD}move\\s+(.+?)\\s+(?:(from|out\\s+of|in)\\s+)?${COURSE}(?:\\s+([A-Za-z]\\d{0,2}))?\\s+(?:to|into)\\s+${SECTION_AT}${END}`, "i");
const PUT_RE = new RegExp(`${LEAD}(?:put|place)\\s+(.+?)\\s+in(?:to)?\\s+${COURSE}\\s+(?:section\\s+)?${LETTER}${END}`, "i");
const SWAP_RE = new RegExp(`${LEAD}(?:swap|switch)\\s+${COURSE}\\s+(?:to|for|with)\\s+${COURSE}\\s+(?:section\\s+)?${LETTER}\\s+for\\s+(.+?)${END}`, "i");
const FIX_RE = new RegExp(`${LEAD}fix\\s+(?:the\\s+)?(?:time\\s+)?(?:conflicts?|clash(?:es)?)\\s+(?:for|of)\\s+(.+?)${END}`, "i");
/** A change Auto never makes: drop, lock, override, map a program, unplace. */
const MANUAL_RE = new RegExp(`${LEAD}(?:drop|remove|delete|lock|unlock|override|map|remap|unplace|exempt)\\b`, "i");
/** Any change verb at the start: a request Auto should answer (with a proposal, or with why not). */
const CHANGE_RE = new RegExp(`${LEAD}(?:move|switch|swap|put|place|assign|transfer|change|shift|reassign|fix|drop|remove|delete|lock|unlock|override|map|remap|add|enrol+|register)\\b`, "i");

// ---------- "a different section" (round 6 §12 item 3): no section named, the best open one is proposed ----------
const MOVE_VERB = String.raw`(?:move|switch|swap|change|transfer|shift|reassign)`;
const PUT_VERB = String.raw`(?:put|place|assign|enrol+|register)`;
const IS_PUT = new RegExp(`^${PUT_VERB}$`, "i");
/** The student: as long as it holds no course number and none of the words that join the parts ("to", "and", …), so
 *  "move x00000003 to C and 95-891" is not read as a student called "x00000003 to C and". */
const WHO = String.raw`((?:(?!\s+(?:to|into|from|out|and|then|also|if|with|where)\s)(?!\b\d{2}-?\d{3}\b).)+?)`;
/** "move <student> to <course> <section>" (and "to section C of 95-703", which normalize spells "to 95-703 C"). */
const MOVE_TO_RE = new RegExp(`${LEAD}move\\s+${WHO}\\s+(?:to|into)\\s+(?:section\\s+)?${COURSE}\\s+(?:section\\s+)?${LETTER}${END}`, "i");
/** A section that isn't named: "a different", "another (open)", "any other", "an open", "the other", "a", … */
const OTHER = String.raw`(?:another\s+(?:(?:open|free|available|empty)\s+)?|(?:(?:a|an|any|some|the|one)\s+)?(?:(?:different|other|new|open|free|available|empty|better)\s+){0,2})`;
const ROOM = String.raw`(?:(?:a|an|any|some|free|open|empty|spare|available|enough)\s+){0,2}(?:seats?|room|space|spots?|places?|openings?)(?:\s+left)?`;
/** "with seats", "with a free seat", "that has room", "which still has space". */
const WITH = String.raw`(?:with|(?:that|which)\s+(?:still\s+)?ha(?:s|ve))\s+${ROOM}`;
/** "if one has seats", "if there's room", "if there are seats left", "if one is open", "if possible", "where there's
 *  space (for them)". */
const IF = String.raw`(?:if|when|where|as\s+long\s+as)\s+(?:(?:there(?:'s|’s|\s+is|\s+are)|one|any(?:\s+(?:one|section))?|a\s+section|it|another(?:\s+one)?|that\s+one|some)\s+)?(?:still\s+)?(?:(?:has|have|is|are)\s+)?(?:still\s+)?(?:${ROOM}|open|free|available|possible)(?:\s+for\s+(?:them|him|her|this\s+student))?`;
const TAIL = String.raw`(?:\s+${WITH})?(?:\s*,?\s+${IF})?${END}`;
const VERB = `(${MOVE_VERB}|${PUT_VERB})`;
/** Each form captures the verb, the student and the course (in that order), and names no section. */
const OPEN_FORMS: RegExp[] = [
  // move <student> to a different section [with seats] of <course> [if one has seats]
  `${VERB}\\s+${WHO}\\s+(?:to|into|in)\\s+${OTHER}section(?:\\s+${WITH})?\\s+(?:of|in|for|from)\\s+${COURSE}`,
  // move <student> to another <course> section
  `${VERB}\\s+${WHO}\\s+(?:to|into|in)\\s+${OTHER}${COURSE}\\s+section`,
  // move <student> [from] <course> [<section>] to another section
  `${VERB}\\s+${WHO}\\s+(?:(?:from|out\\s+of|in)\\s+)?${COURSE}(?:\\s+(?:section\\s+)?[A-Za-z]\\d{0,2})?\\s+(?:to|into)\\s+${OTHER}(?:\\d{2}-?\\d{3}\\s+)?section`,
  // move <student> out of <course> [<section>]
  `(${MOVE_VERB})\\s+${WHO}\\s+(?:from|out\\s+of)\\s+${COURSE}(?:\\s+(?:section\\s+)?[A-Za-z]\\d{0,2})?`,
  // move <student> [to] <course> [if one has seats]
  `(${MOVE_VERB})\\s+${WHO}\\s+(?:(?:in|to|into)\\s+)?${COURSE}`,
  // put <student> in <course> [if there's room]
  `(${PUT_VERB})\\s+${WHO}\\s+in(?:to)?\\s+${COURSE}`,
].map((form) => new RegExp(`${LEAD}${form}${TAIL}`, "i"));

const course = (a: string, b: string) => `${a}-${b}`;
const upper = (l: string) => l.toUpperCase();

/** The command, or null when the sentence is not exactly one of the forms (CHANGE_EXAMPLES lists them). */
export function parseChangeCommand(question: string): ChangeCommand | null {
  // one space between words: the student match below stays linear on a long run of spaces (resolveStudent folds a
  // name's spacing the same way)
  const q = normalize(question).trim().replace(/\s+/g, " ");
  let m = SWAP_RE.exec(q);
  if (m) return { kind: "swap", course: course(m[1], m[2]), toCourse: course(m[3], m[4]), section: upper(m[5]), who: m[6].trim() };
  m = PUT_RE.exec(q);
  if (m) return { kind: "put", who: m[1].trim(), course: course(m[2], m[3]), section: upper(m[4]) };
  m = MOVE_RE.exec(q);
  if (m) {
    const c = course(m[3], m[4]);
    const target = m[6] && m[7] ? course(m[6], m[7]) : c;
    const word = m[2] && !/^from$/i.test(m[2]) ? m[2] : null;
    return {
      kind: "move",
      who: m[1].trim(),
      course: c,
      section: target === c ? upper(m[8]) : `${target} ${upper(m[8])}`,
      ...(m[5] ? { from: `${c} ${upper(m[5])}` } : {}),
      ...(word ? { whole: `${m[1].trim()} ${word}` } : {}),
    };
  }
  m = MOVE_TO_RE.exec(q);
  if (m) return { kind: "move", who: m[1].trim(), course: course(m[2], m[3]), section: upper(m[4]) };
  m = FIX_RE.exec(q);
  if (m) return { kind: "fix", who: m[1].trim() };
  for (const re of OPEN_FORMS) {
    m = re.exec(q);
    if (m) return { kind: IS_PUT.test(m[1]) ? "put" : "move", who: m[2].trim(), course: course(m[3], m[4]), section: null };
  }
  return null;
}

// ---------- lists of Andrew IDs (round 8.2): one grammar, read by the staff Ask (ask-plan.ts) and the advisor Ask ----------
/** A word shaped like an Andrew ID: a letter, then letters, digits, ".", "_" or "-" (a course code starts with a digit). */
const ID_WORD = /^[A-Za-z][A-Za-z0-9._-]*$/;
/** A section letter ("C", "A1", "B2"): never an Andrew ID, whatever it holds (round 8.2 fix, review finding 6; as
 *  looksLikeAndrewId in advisor-ask.ts), so "move x00000003 A1 to 95-703 C" is not a list of two students. */
const SECTION_WORD = /^[A-Za-z]\d{0,2}$/;
/** Words that join or frame the parts of a sentence: never an ID, so "x1 and also x2" or "x1, x2 in" is no list. */
const JOIN_WORDS = new Set(["and", "or", "to", "into", "in", "from", "out", "of", "the", "for", "with", "then", "also", "if", "where", "section", "sections", "student", "students", "please", "thanks"]);
/** The separators between two IDs (round 8.2 fix, review finding 1): the Oxford comma ", and", a comma, ";", "&" or "+"
 *  (spaces around them allowed), or "and". Spaces alone separate only IDs that hold a digit (idPieces). Run by split
 *  on the span a sentence form already cut out, never as one pattern over the whole list, so a long list can't make a
 *  match backtrack (round 8 code review: eight IDs in one list pattern froze the server for seconds). */
const ID_SEP = /\s*,\s*and\s+|\s*[,;&+]\s*|\s+and\s+/i;
const LIST_VERB = String.raw`(?:move|switch|transfer|shift|reassign|put|place)`;
/** <verb> <students> [[from | out of | in] <course> [section] [<letter>]] (to | into | in) [section] [<course>]
 *  [section] <letter>. The students are the shortest span before the source or the target (as MOVE_RE takes its one
 *  student), checked in code by idsOfList, so a list holds IDs whatever they look like inside (round 8.2 fix, review
 *  finding 1: real Andrew IDs often have no digit). The source is optional, and "in" reads as one only before a target
 *  ("move a, b in 90-713 A to B", as the group form reads it; "put a, b in 95-891 A" stays a target). After the span
 *  come only fixed words, at most two courses and two letters, so each end the span tries costs a bounded check: linear
 *  in the sentence (the speed tests in ask-plan.test.mjs). */
const ID_LIST_RE = new RegExp(
  `${LEAD}${LIST_VERB}\\s+(.+?)(?:\\s+(?:(?:from|out\\s+of|in)\\s+)?${COURSE}(?:\\s+(?:section\\s+)?${LETTER})?)?\\s+(?:to|into|in)\\s+(?:section\\s+)?(?:${COURSE}\\s+)?(?:section\\s+)?${LETTER}${END}`,
  "i",
);

/** The words of a typed list, in order, or null when the span is not one: at least two pieces, each one ID-shaped word
 *  that is no section letter and no joining word. Several words with only spaces between them count as several pieces
 *  only when each holds a digit ("x00000001 x00000002", as round 8 read spaces): a name's words never do, so "Ada
 *  Lovelace and Grace Hopper" stays one "who". A trailing comma ("…, and test0022, from 90-713 A") is no piece. */
function idPieces(span: string): string[] | null {
  const pieces: string[] = [];
  for (const chunk of span.replace(/\s*,\s*$/, "").split(ID_SEP)) {
    const words = chunk.trim().split(" ");
    if (words.length > 1 && !words.every((w) => /\d/.test(w))) return null;
    pieces.push(...words);
  }
  return pieces.length >= 2 && pieces.every((w) => ID_WORD.test(w) && !SECTION_WORD.test(w) && !JOIN_WORDS.has(w.toLowerCase())) ? pieces : null;
}

/**
 * The IDs a span lists (round 8.2 fix, review finding 1), or null. IDs that all hold a digit read as a list, as in round
 * 8. A list in which some hold none ("qzx and wvut", "test0004, qzx") reads as one only when at least one piece is
 * the Andrew ID of a student in `scope`, so ordinary words never become a list, and the pieces the scope doesn't have
 * are named one by one by the caller; never when the whole span is one student's name ("Turing, Alan"). `scope` is the
 * caller's own (the whole run for staff, the advisor's programs for an advisor), so whether a span reads as a list
 * tells nothing about anyone outside it. Without a scope, the digit rule alone.
 */
function idsOfList(span: string, scope?: readonly Student[]): string[] | null {
  const text = span.replace(/^(?:the\s+)?students?\s+/i, "");
  const pieces = idPieces(text);
  if (!pieces || pieces.every((w) => /\d/.test(w))) return pieces;
  if (!scope) return null;
  const ids = new Set(scope.map((s) => s.andrewId.toLowerCase()));
  if (!pieces.some((w) => ids.has(w.toLowerCase())) || !("unknown" in resolveStudent(text, scope))) return null;
  return pieces;
}

/** A typed list of IDs and where they go (parseIdList). */
export interface IdList {
  /** The IDs as typed, in order; the caller resolves them in its own scope. */
  ids: string[];
  /** The course in the students' plans: the source course when one is named, else the target's. */
  course: string;
  /** The target section ("90-714 A"); a bare letter is a section of the source course. */
  to: string;
  /** The source section, only when its letter was typed ("90-713 A"). */
  from?: string;
}

/**
 * "move test0004, test0007, test0022, and test0025 from 90-713 A to 90-714 A" (round 8.2; review §4.2): the IDs, the
 * course they hold and the target, or null when the sentence is not this form, its students are no list (idsOfList,
 * which reads `scope` for IDs with no digit) or it names no course at all ("move a, b to C"). The course is the
 * source's when one is named, so a target in another course is a switch for checkChangeRequest to allow or refuse (an
 * either/or group), never a move within the target's course that skips every student who holds the source. No student
 * is resolved here: the caller does that in its own scope.
 */
export function parseIdList(question: string, scope?: readonly Student[]): IdList | null {
  const q = normalize(question).trim().replace(/\s+/g, " ");
  const m = ID_LIST_RE.exec(q);
  if (!m || (!m[2] && !m[5])) return null;
  const ids = idsOfList(m[1], scope);
  if (!ids) return null;
  const source = m[2] ? course(m[2], m[3]) : null;
  const target = m[5] ? course(m[5], m[6]) : source!;
  return {
    ids,
    course: source ?? target,
    to: `${target} ${upper(m[7])}`,
    ...(source && m[4] ? { from: `${source} ${upper(m[4])}` } : {}),
  };
}

/**
 * The IDs when the "who" a one-student form took (parseChangeCommand's, or a group form's "drop … for <who>") is
 * exactly a list of IDs (round 8.2), so the form is read once per ID instead of as one student nobody is called: the
 * same reading as parseIdList's ("the students x1 x2" too; idsOfList, with `scope` for IDs with no digit). Null for one
 * ID, a name, a list of names or anything else: those stay one "who", as before.
 */
export function idListOf(who: string, scope?: readonly Student[]): string[] | null {
  return idsOfList(normalize(who).trim().replace(/\s+/g, " "), scope);
}

/** "Can x00000102 take 95-703 in section C rather than B?", "could Ada be moved to 95-703 B?" (2026-10-30, app-level
 *  scoring of the browser model: this went to the data answer, which printed the student's schedule and changed
 *  nothing): a modal question about one student with a verb of moving, naming the section wanted (or "rather than" /
 *  "instead"), is a change. Without the section it stays a question: "Can x… take 95-703?" asks whether they may. */
const MODAL_CHANGE_RE = new RegExp(
  String.raw`^\s*(?:can|could|should)\s+(?!(?:you|we|i|they|it|students?|people|someone|somebody|anyone|anybody|everyone|everybody|all|each|any|the|those|these|my|our|their)\b)((?:[\w.'-]+)(?:\s+[\w.'-]+){0,2}?)\s+(?:take|go|move|switch|be\s+(?:put|moved|placed|switched))\b.*(?:\b\d{2}-?\d{3}\s+[A-Za-z]\d{0,2}\b|\bsection\s+[A-Za-z]\d{0,2}\b|\brather\s+than\b|\binstead\b)`,
  "i",
);
/** Does the sentence ask for a change at all (so Auto, or the read-only refusal, answers it)? */
export const asksForChange = (question: string) => {
  const q = normalize(question);
  if (CHANGE_RE.test(q)) return true;
  // the subject is one student, not a group ("could BIDA students move to C?" asks about a cohort; review 2026-10-30)
  const m = MODAL_CHANGE_RE.exec(q);
  return !!m && !/\b(?:students?|people|folks|ones|cohort|everyone|anyone|all)\b/i.test(m[1]);
};
/** A change Auto never proposes (drop, lock, override, mapping). */
export const asksForManualChange = (question: string) => MANUAL_RE.test(normalize(question));

/** The student a one-student command names (round 8.2 fix): `who`, else `whole` (the name with the "in" or "out of"
 *  read as the source word put back), so "move Ji In 95-703 A to B" still finds a student called Ji In. */
export function resolveCommandStudent(cmd: ChangeCommand, scope: readonly Student[]): { student: Student } | { unknown: true } {
  const who = resolveStudent(cmd.who, scope);
  return "unknown" in who && "whole" in cmd && cmd.whole ? resolveStudent(cmd.whole, scope) : who;
}

/** The student the command names: an exact Andrew ID (any case) or an exact name, in `scope` only. Anyone else (a
 *  student of another program, or nobody) is `unknown`: Ask never tells whether an id or a name exists outside the
 *  caller's scope (as the 4b data answers and the edit route's 403 don't). */
export function resolveStudent(who: string, scope: readonly Student[]): { student: Student } | { unknown: true } {
  const w = normalize(who).trim().replace(/\s+/g, " ").replace(/^student\s+/i, "");
  const lower = w.toLowerCase();
  const byId = scope.find((s) => s.andrewId.toLowerCase() === lower);
  if (byId) return { student: byId };
  const byName = scope.filter((s) => nameForms(s.name ?? "").some((n) => n.toLowerCase() === lower));
  if (byName.length === 1) return { student: byName[0] };
  return { unknown: true };
}

/** One proposal for one checked change, with seats before → after and cited rows; or why it can't be proposed. */
export function proposeChange(
  ds: Dataset,
  assignments: readonly Assignment[],
  unplaced: readonly Unplaced[],
  student: Student,
  req: { course: string; to: string },
  baseVersionId: string,
): { ok: true; proposal: AutoProposal } | { ok: false; reason: string } {
  const c = checkChangeRequest(ds, assignments, unplaced, { student: student.andrewId, course: req.course, to: req.to });
  // a section that doesn't exist and one outside the student's options read alike (checkChangeRequest)
  if (!c.ok) return { ok: false, reason: c.reason === notASection(req.to, req.course) ? `${NOT_IN_DATA} ${c.reason}` : c.reason };
  // issue #114: the seats read on the side that binds (the own max, or the room's pool `sharedWith` names)
  const loads = sectionGroupLoads(ds.sections, assignments);
  const sideOf = (key: string) => {
    const g = loads.get(key);
    return g ? seatSide(g) : { load: 0, capacity: 0, sharedWith: [] };
  };
  const cap = (key: string) => sideOf(key).capacity;
  const load = (key: string) => sideOf(key).load;
  const from = c.from;
  return {
    ok: true,
    proposal: {
      student: student.andrewId,
      name: student.name ?? null,
      program: student.program,
      course: req.course,
      toCourse: c.toCourse,
      from,
      to: req.to,
      kind: c.kind,
      seatsFrom: from ? { key: from, before: load(from), after: load(from) - 1, capacity: cap(from) } : null,
      seatsTo: { key: req.to, before: load(req.to), after: load(req.to) + 1, capacity: cap(req.to), ...(sideOf(req.to).sharedWith.length ? { sharedWith: sideOf(req.to).sharedWith } : {}) },
      conflict: null,
      citations: [
        from ? `${student.andrewId} · ${from}` : `${student.andrewId} · ${req.course} unplaced`,
        ...(from ? [`${from} ${load(from)}${cap(from) ? ` / ${cap(from)}` : ""}`] : []),
        `${req.to} ${load(req.to)}${cap(req.to) ? ` / ${cap(req.to)}` : ""}`,
      ],
      baseVersionId,
    },
  };
}

/**
 * Why a student is not in the section a request says they are in ("move test0007 from 90-713 A to …", round 8.2), on
 * the state given: "test0007 is in 90-713 B, not 90-713 A", or one still waiting for a section of that course. Null
 * when they are in it, and when the course is not in their plan at all: the change then says so in its own words ("…
 * is not in test0007's plan this term"). No period: each caller ends the sentence its own way.
 */
export function notInSection(assignments: readonly Assignment[], unplaced: readonly Unplaced[], andrewId: string, courseCode: string, from: string): string | null {
  const now = assignments.find((a) => a[0] === andrewId && a[1] === courseCode)?.[2] ?? null;
  if (now === from) return null;
  if (now) return `${andrewId} is in ${now}, not ${from}`;
  return unplaced.some((u) => u[0] === andrewId && u[1] === courseCode) ? `${andrewId} is not in ${from} (${courseCode} still needs a section)` : null;
}

/** The section key a command means: "C" in 95-703 → "95-703 C"; a full key stays. */
const sectionKey = (courseCode: string, section: string) => (section.includes(" ") ? section : `${courseCode} ${section}`);

/**
 * The other sections of ONE course (never an alternative course: that is a swap) for one student, from changeTargets
 * on the given state. `fits`: a seat left and no clash with the rest of the student's week, best first: most seats left,
 * then the lowest section letter; a section with no max on file comes after every section whose seats are known (how
 * many it has left isn't on file). `blocked`: the full and the clashing ones, by key. The student's own section is in
 * neither.
 */
export function openSectionsFor(
  ds: Dataset,
  assignments: readonly Assignment[],
  andrewId: string,
  courseCode: string,
): { current: string | null; fits: ChangeTarget[]; blocked: ChangeTarget[] } {
  const { current, targets } = changeTargets(ds, assignments, andrewId, courseCode);
  // 2026-11-20: a Z section is never picked by itself (the build never places a student there); a section a person
  // names still goes through proposeChange
  const own = targets.filter((t) => t.course === courseCode && !isZSection(t));
  const fits = own
    .filter((t) => t.verdict === "ok")
    .sort((a, b) => {
      if ((a.seatsLeft === null) !== (b.seatsLeft === null)) return a.seatsLeft === null ? 1 : -1;
      if (a.seatsLeft !== null && b.seatsLeft !== null && a.seatsLeft !== b.seatsLeft) return b.seatsLeft - a.seatsLeft;
      return a.section.localeCompare(b.section, "en", { numeric: true, sensitivity: "base" });
    });
  return { current, fits, blocked: own.filter((t) => t.verdict === "full" || t.verdict === "conflict") };
}

/** "move <student> to a different section of <course>": one proposal for the best section openSectionsFor finds, with
 *  why it was picked; or, when none fits, one sentence saying so with each section's reason. */
function bestOpenProposal(
  ds: Dataset,
  assignments: readonly Assignment[],
  unplaced: readonly Unplaced[],
  st: Student,
  courseCode: string,
  baseVersionId: string,
): { proposals: AutoProposal[]; answer: string } {
  const id = st.andrewId;
  // the same sentence as checkChangeRequest's for a course outside the plan
  if (![...assignments, ...unplaced].some((r) => r[0] === id && r[1] === courseCode)) return { proposals: [], answer: `${courseCode} is not in ${id}'s plan this term.` };
  const { current, fits, blocked } = openSectionsFor(ds, assignments, id, courseCode);
  const other = current ? "other " : "";
  if (!fits.length) {
    if (!blocked.length) return { proposals: [], answer: `${courseCode} has no ${other}section this term${current ? ` (${id} is in ${current})` : ""}.` };
    const why = blocked.map((t) => (t.verdict === "full" ? `${t.key} is full (${t.load} / ${t.capacity})` : `${t.key} clashes with ${t.conflictsWith.join(", ")}`));
    const shown = why.length > 6 ? [...why.slice(0, 6), `and ${why.length - 6} more`] : why;
    return { proposals: [], answer: `No ${other}section of ${courseCode} has a seat that fits ${id}'s week: ${shown.join("; ")}.` };
  }
  const best = fits[0];
  const p = proposeChange(ds, assignments, unplaced, st, { course: courseCode, to: best.key }, baseVersionId);
  if (!p.ok) return { proposals: [], answer: p.reason };
  const why =
    fits.length === 1
      ? `${best.key} is the only ${other}section of ${courseCode} with room that fits ${id}'s week.`
      : best.seatsLeft === null
        ? `${best.key} fits ${id}'s week (it has no max on file, so how many seats it has left isn't known).`
        : `${best.key} has the most seats left (${best.seatsLeft} of ${best.capacity}) of the ${fits.length} ${other}sections of ${courseCode} that fit ${id}'s week.`;
  return { proposals: [p.proposal], answer: `${why} Nothing is applied until you press Apply.` };
}

/**
 * Proposals for a parsed command over `scope` (an advisor's students, or the whole term for staff): one proposal for
 * move / put / swap (for a move or put with no section named, the best open section of that course), up to three for
 * "fix the time conflict" (targets the conflict check calls ok, in either of the clashing courses). Or one plain
 * sentence why not.
 */
export function proposalsFor(
  cmd: ChangeCommand,
  ds: Dataset,
  assignments: readonly Assignment[],
  unplaced: readonly Unplaced[],
  scope: readonly Student[],
  baseVersionId: string,
): { proposals: AutoProposal[]; answer: string } {
  const who = resolveCommandStudent(cmd, scope);
  if ("unknown" in who) return { proposals: [], answer: NOT_IN_DATA };
  const st = who.student;
  if (cmd.kind === "fix") {
    const mine = hardConflicts(ds, assignments.filter((a) => a[0] === st.andrewId));
    if (!mine.length) return { proposals: [], answer: `${st.andrewId} has no time conflict in this schedule.` };
    const proposals: AutoProposal[] = [];
    for (const [, a, b] of mine) {
      for (const key of [a, b]) {
        const courseCode = ds.sections.find((s) => `${s.course} ${s.section}` === key)?.course;
        if (!courseCode) continue;
        for (const t of changeTargets(ds, assignments, st.andrewId, courseCode).targets.filter((t) => t.verdict === "ok" && !isZSection(t))) {
          if (proposals.length >= 3 || proposals.some((p) => p.to === t.key)) continue;
          const p = proposeChange(ds, assignments, unplaced, st, { course: courseCode, to: t.key }, baseVersionId);
          if (p.ok) proposals.push(p.proposal);
        }
      }
    }
    const pairs = mine.map(([, a, b]) => `${a} and ${b}`).join("; ");
    return proposals.length
      ? { proposals, answer: `${st.andrewId}: ${pairs} meet at the same time. ${proposals.length === 1 ? "This change fixes it" : "Each of these fixes it"} (pick one):` }
      : { proposals: [], answer: `${st.andrewId}: ${pairs} meet at the same time, and no section of those courses fits without another clash or a full section. This one needs a change by hand (the program office can make it).` };
  }
  // round 8.2: a student who is not in the section the request named is not moved (the student is in scope here, so
  // saying where they are tells the advisor nothing new)
  const away = cmd.kind === "move" && cmd.from ? notInSection(assignments, unplaced, st.andrewId, cmd.course, cmd.from) : null;
  if (away) return { proposals: [], answer: `${away}.` };
  const section = cmd.section;
  if (section === null) return bestOpenProposal(ds, assignments, unplaced, st, cmd.course, baseVersionId);
  const to = sectionKey(cmd.kind === "swap" ? cmd.toCourse : cmd.course, section);
  const p = proposeChange(ds, assignments, unplaced, st, { course: cmd.course, to }, baseVersionId);
  if (!p.ok) return { proposals: [], answer: p.reason };
  return { proposals: [p.proposal], answer: "Here is the change. Nothing is applied until you press Apply." };
}

// ---------- a list of IDs in the advisor Ask (round 8.2) ----------
/** The most students one advisor Ask request proposes changes for (round 8.2): each proposal has its own Apply, so a
 *  list stays short. The model path stops at the same number. */
export const ADVISOR_LIST_MAX = 5;
export const advisorListTooLong = (n: number) =>
  `That list has ${n} students; Ask proposes changes for at most ${ADVISOR_LIST_MAX} at a time. Ask again with ${ADVISOR_LIST_MAX} or fewer.`;
/** "fix the conflicts for <ids>": up to three proposals for each student would bury the list. */
export const ADVISOR_LIST_FIX = "Ask fixes one student's time conflicts at a time: fix the conflicts for <Andrew ID>.";

/** A list of IDs as one command (round 8.2): the ID-list form first (parseIdList), else a strict form whose student is
 *  a list of IDs (idListOf: swap, fix, a different section, …). Null when the question is neither. `scope` is the
 *  advisor's own students: a list of IDs with no digit reads as one only when it holds one of them (idsOfList), so
 *  the answer says nothing about other programs' students. */
export function idListCommandOf(question: string, scope?: readonly Student[]): { cmd: ChangeCommand; ids: string[] } | null {
  const list = parseIdList(question, scope);
  if (list) return { ids: list.ids, cmd: { kind: "move", who: list.ids.join(", "), course: list.course, section: list.to, ...(list.from ? { from: list.from } : {}) } };
  const cmd = parseChangeCommand(question);
  const ids = cmd ? idListOf(cmd.who, scope) : null;
  return cmd && ids ? { cmd, ids } : null;
}

/**
 * A list of IDs in the advisor Ask (round 8.2): proposalsFor once per ID, in the order typed, each on a working copy
 * that already holds the seats the proposals before it take, so two students are never promised the same last seat.
 * Each proposal has its own Apply on the head, so each must hold alone and in any order (round 8.2 fix, review finding
 * 5): the working copy only ever takes seats. A seat an earlier proposal would free stays taken there (that proposal
 * may never be applied), so no later proposal needs it, and each proposal's seats are the head's, what its own Apply
 * does. An ID that is not one of the advisor's students gets the NOT_IN_DATA line whether or not the term has it, so
 * the answer tells nothing about other programs. More than ADVISOR_LIST_MAX IDs, or a "fix" list, gets one plain
 * sentence and no proposal.
 */
export function proposalsForList(
  cmd: ChangeCommand,
  ids: readonly string[],
  ds: Dataset,
  assignments: readonly Assignment[],
  unplaced: readonly Unplaced[],
  scope: readonly Student[],
  baseVersionId: string,
): { proposals: AutoProposal[]; answer: string } {
  const typed = ids.filter((id, i) => ids.findIndex((x) => x.toLowerCase() === id.toLowerCase()) === i);
  if (cmd.kind === "fix") return { proposals: [], answer: ADVISOR_LIST_FIX };
  if (typed.length > ADVISOR_LIST_MAX) return { proposals: [], answer: advisorListTooLong(typed.length) };
  // the seats earlier proposals take: rows of no student (no Andrew ID holds a NUL), so they fill sections and clash
  // with nobody's week; the students' own rows stay the head's (round 8.2 fix: applyChange here gave the source seat
  // back, and "move x3, x1 to a different section of 95-703" proposed x1 into the seat x3 had not left yet)
  const taken: Assignment[] = [];
  const proposals: AutoProposal[] = [];
  const notProposed: string[] = [];
  for (const raw of typed) {
    const r = proposalsFor({ ...cmd, who: raw }, ds, [...assignments, ...taken], unplaced, scope, baseVersionId);
    const p = r.proposals[0];
    if (!p) {
      notProposed.push(`${raw}: ${r.answer}`);
      continue;
    }
    if (proposals.some((q) => q.student === p.student)) continue; // the same student, typed another way
    // the head's seats and rows: what this Apply does on its own (the working copy holds only more seats taken than
    // the head, so the head allows it too; checked all the same, never proposed on trust)
    const st = scope.find((s) => s.andrewId === p.student);
    const onHead = st ? proposeChange(ds, assignments, unplaced, st, { course: p.course, to: p.to }, baseVersionId) : null;
    if (!onHead?.ok) {
      notProposed.push(`${raw}: ${onHead ? onHead.reason : NOT_IN_DATA}`);
      continue;
    }
    proposals.push(onHead.proposal);
    taken.push(["\u0000taken", p.toCourse, p.to, true]);
  }
  if (!proposals.length) return { proposals, answer: `Nothing to propose:\n${notProposed.join("\n")}` };
  const lead =
    proposals.length === 1 ? "Here is 1 change. Nothing is applied until you press Apply." : `Here are ${proposals.length} changes, one Apply each. Nothing is applied until you press Apply.`;
  return { proposals, answer: notProposed.length ? `${lead}\nNot proposed:\n${notProposed.join("\n")}` : lead };
}
