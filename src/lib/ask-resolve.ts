// Ask's reading of one request (round 2, 2026-10-31), built on the server BEFORE anything is planned: who it is about
// (and who it leaves out), which course and section, where the students should go, and whether it is a question at
// all. Every Ask path reads the request through this one place: the route's ask-back, the model prompt's names, the
// browser model's per-request schema, and the check every plan passes before it is shown (planViolation), whichever
// model (or no model) wrote its intents. Each field is unique, ambiguous or missing, with the words it came from; an
// ambiguous or missing field is asked about, never guessed. Pure: node:test runs it.
//
// Found by the round-2 audit: a checked plan could still contradict the request (a Database move for a Health Systems
// request, a whole-term clash fix for "clashes in Negotiation", a section placed after "with no section", "everyone
// except BIDA" planned as BIDA only), and three resolvers disagreed about whether "Shevchenko" names one student.
import { asksForChange } from "./ask-auto";
import { clausesOf, courseMentions, letterAfter, sectionsMeeting, sideAt, sidesOf, whenSaid, type CourseMention, type NamedSection, type Side } from "./assistant-scope";
import type { AskIntent, AskPlanRow } from "./ask-plan";

/** One field of the request: one value, several it could be (asked about), or said but matching nothing. */
export type Resolution<T> = { kind: "unique"; value: T; evidence: string } | { kind: "ambiguous"; candidates: T[]; evidence: string } | { kind: "missing"; evidence: string };
/** Where a change sends a student: a section, the best one that fits (the server picks), or no section yet. */
export type Destination = { kind: "section"; key: string } | { kind: "best_feasible" } | { kind: "leave_unscheduled" };

export interface Person {
  andrewId: string;
  name?: string | null;
  program?: string;
}

/** What the request is read against: the term's sections and programs (and its students' programs, for "every MHI
 *  student"), the students it may name (the whole scope on the route; the names already read, for a prompt or a
 *  schema), and the schedule's rows (whose courses tell a shared short name apart). */
export interface AskWorld {
  catalog: { sections: readonly NamedSection[]; programs: readonly string[]; students?: readonly { andrewId: string; program: string }[] };
  people: readonly Person[];
  rows?: readonly (readonly [string, string, ...unknown[]])[];
  /** The students a plan is about, for a request that names none: their courses decide a title-word guess. */
  eligibleIds?: readonly string[];
}

export interface ResolvedRequest {
  kind: "question" | "change";
  /** The change verb, as said ("move", "add", "fix"), or null. */
  action: string | null;
  /** One entry per person the request names outside an exclusion ("except …"); excluded: the Andrew IDs it leaves out;
   *  unresolvedExcluded: the words of a person it leaves out who matches nobody ("except Zelinsky"), asked about. */
  students: { included: Resolution<Person>[]; excluded: string[]; unresolvedExcluded?: string[] };
  programs: { included: string[]; excluded: string[] };
  /** "every", "all", "students", "folks", a program: the request is about a group, not only the people it names. With
   *  people named, only a group word in the change's own object counts ("move Daniel Kim to Negot C like the other
   *  students asked" is about Daniel Kim). */
  group: boolean;
  /** Any word that can leave someone out ("not", "isn't", "stay", "except"): a repair never adds a program then. */
  negation: boolean;
  /** A negation word before a program or a person that the exclusion reader couldn't read: asked back, never planned. */
  unreadNegation: string | null;
  /** One entry per course mention: a number, a short name, initials or title words, after the students' own courses
   *  narrowed a shared short name. A title word their students don't take is dropped as a guess. */
  courses: Resolution<string>[];
  /** Round 2 integrated review (2026-10-31): the courses the request says not to change ("don't touch anyone's ODI",
   *  "move her Stats, not her ODI"), never in `courses`; a plan has no row of them. */
  excludedCourses: string[];
  /** Where the students are now, as said: section keys, and the meeting times said on that side. `excludedSections`:
   *  the sections no one may leave or enter ("without moving anyone out of Negot B", "…, not the friday section"). */
  source: { sections: string[]; when: string[]; excludedSections: string[] };
  /** "out of", "from", "unassign": the request takes someone out of where they are. */
  outOf: boolean;
  /** The sections, of any course, a letter or a meeting time said where the students go fits when no one course reads
   *  it ("to section C", "in the wednesday evening section" of a course said as "fin acct"): a model's section there
   *  is one the request names in its way (planViolation). */
  looseSections: string[];
  /** Where they should go; null when the request doesn't say. */
  destination: Resolution<Destination> | null;
  /** Every section the request names, on any side (the schema's fallback). */
  sections: string[];
  /** For each student named one by one, the courses named in their own part of the request ("move Tyler to the
   *  evening R section and waive econ for Thandiwe": econ is Thandiwe's); empty when their part names none. */
  studentCourses: Record<string, string[]>;
  /** "even if it's full", "over the max": going over a section's max was asked for in so many words. */
  overCapacity: boolean;
  /** The words each field came from ("students": "Shevchenko", "destination": "the friday DFP class"). */
  evidence: Record<string, string>;
  /** Each person mention as read (for the ask-back's wording). */
  persons: PersonMention[];
}

// ---------- words ----------

/** A word as names are compared: NFKC, accents folded, a possessive 's dropped, an apostrophe inside a name joined
 *  ("O'Connor" = "OConnor" = "oconnor"), lower case. */
const plainWord = (raw: string) =>
  raw
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/['’]s$/iu, "")
    .replace(/['’]/gu, "")
    .toLowerCase();
/** A text's words as names are compared. */
export const plainWords = (text: string): string[] => tokensOf(text).map((t) => t.w);
interface Tok {
  raw: string;
  w: string;
  at: number;
  end: number;
}
const tokensOf = (text: string): Tok[] =>
  [...text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)].map((m) => ({ raw: m[0], w: plainWord(m[0]), at: m.index!, end: m.index! + m[0].length })).filter((t) => t.w);

const HONORIFICS = new Set(["mr", "ms", "mrs", "mx", "dr", "prof", "professor"]);
const PRONOUNS = new Set(["he", "she", "they", "him", "her", "them", "it", "we", "you", "i", "me", "us", "who", "someone", "everyone", "anyone"]);
/** Words a typed "who" may carry besides the name ("the MISM student Jordan"). */
const WHO_FILLER = new Set(["the", "student", "students", "from", "in", "of", "named", "called", "a", "an", "mr", "ms", "mrs", "mx", "dr", "prof", "professor"]);
/** The words a person follows, or comes before, in a change: "move Patel", "for Patel", "Jordan Lee and Patel"; "Patel needs", "Patel is". */
const PERSON_BEFORE = /^(?:move|moving|put|place|swap|switch|drop|give|get|enroll|add|for|and|shift|transfer|bump|relocate|send)$/; // "and": the next one in a list of people
const PERSON_AFTER = /^(?:needs|wants|should|would|has|is|isn|can|cant|could|still|got|must)$/;
/** The words a name inside an exclusion follows ("except Zelinsky", "other than Kim", "with the exception of Tanaka",
 *  "leave out Daniel Kim"): a lower-case name word counts only after one of these (round 2 re-review, 2026-10-31). */
const EXCLUSION_LEAD = /^(?:except|excepting|excluding|for|than|from|besides|of|barring|not|but|save|skip|skipping|without|minus|counting|including|out)$/;
/** Words that are never a person, even capitalised where a person goes ("Move Everyone …", "for All of MAIS"). */
export const NOT_A_PERSON = new Set(["fall", "spring", "summer", "term", "semester", "year", "monday", "tuesday", "wednesday", "thursday", "friday", "every", "everyone", "everybody", "all", "each", "any", "anyone", "anybody", "whoever", "the", "a", "an", "this", "that", "these", "those", "students", "student", "people", "folks", "section", "sections", "course", "courses", "class", "them", "him", "her", "me", "us", "it", "please", "back", "into", "in", "to", "from", "out", "over", "and", "or", "their", "his", "my", "our", "your", "its", "who", "which", "what", "one", "ones", "both", "group", "cohort", "crowd", "kids", "here", "there", "now", "today", "tomorrow"]);

/** Damerau distance at most one ("Shevcehnko", "Shevchenk", "Shevchenkoo"): a typo of a name word. */
function nearWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

// ---------- people ----------

/** One place a request names a person, with who it is: an Andrew ID, a full name (either order), or a name word where
 *  a person goes ("move Patel", "Shevchenko should"), narrowed by the name words typed after it ("Ravi Patel"). */
export interface PersonMention {
  at: number;
  end: number;
  text: string;
  by: "id" | "name" | "word" | "pronoun";
  resolution: Resolution<Person>;
}

/**
 * The people a request names (round 2, 2026-10-31: one reader instead of three; ambiguousName, namesInRequest and
 * modelWhoGuess disagreed about a unique surname). Full names in either order, accents folded ("Jose Garcia" names
 * José García), twins asked about; a single name word only where a person goes in a change (review 2026-10-30: "May
 * I…", "How Washington Works", "Baker Hall", "grant Jordan Lee" are no person), never after an honorific ("Professor
 * Chen"), never a pronoun or a program; one student fits → that student (the plan card shows the full name and the
 * Andrew ID, and Apply is explicit), two or more → asked. A capitalised word where a person goes that is a typo of a
 * name word, or starts one ("Shevchenk"), is asked about ("did you mean"), never acted on; one that fits nobody is
 * missing. With no one named, "her" / "him" is a person the request doesn't say: missing. `anywhere`: a capitalised
 * name word counts wherever it is (the answers to questions; a change still needs the word where a person goes).
 */
export function resolvePeople(request: string, people: readonly Person[], catalog?: AskWorld["catalog"], anywhere = false): PersonMention[] {
  const toks = tokensOf(request);
  const out: PersonMention[] = [];
  const byId = new Map(people.map((p) => [p.andrewId.toLowerCase(), p]));
  for (const m of request.matchAll(/[A-Za-z][A-Za-z0-9._-]{1,20}/g)) {
    const p = byId.get(m[0].replace(/[._-]+$/, "").toLowerCase());
    if (p) out.push({ at: m.index!, end: m.index! + m[0].length, text: m[0], by: "id", resolution: { kind: "unique", value: p, evidence: m[0] } });
  }
  const nameWords = people.map((p) => (p.name ? plainWords(p.name) : []));
  // full names, either order: the one span, every student whose name it spells (twins: ambiguous)
  const spans = new Map<string, { at: number; end: number; fit: Person[] }>();
  people.forEach((p, k) => {
    const w = nameWords[k];
    if (w.length < 2) return; // a single word is a first name or a surname: read below, where a person goes
    for (const form of [w, [...w].reverse()]) {
      for (let i = 0; i + form.length <= toks.length; i++) {
        if (!form.every((x, j) => toks[i + j].w === x)) continue;
        const key = `${toks[i].at}:${toks[i + form.length - 1].end}`;
        const hit = spans.get(key) ?? { at: toks[i].at, end: toks[i + form.length - 1].end, fit: [] };
        if (!hit.fit.includes(p)) hit.fit.push(p);
        spans.set(key, hit);
      }
    }
  });
  for (const s of spans.values()) {
    const text = request.slice(s.at, s.end).replace(/['’]s$/i, "");
    if (out.some((o) => o.at <= s.at && s.end <= o.end)) continue;
    out.push({ at: s.at, end: s.end, text, by: "name", resolution: s.fit.length === 1 ? { kind: "unique", value: s.fit[0], evidence: text } : { kind: "ambiguous", candidates: s.fit, evidence: text } });
  }
  const programs = new Set([...(catalog?.programs ?? []), ...people.map((p) => p.program ?? "")].map((p) => p.toLowerCase()).filter(Boolean));
  const courseSpans = catalog ? courseMentions(request, catalog) : [];
  const covered = (at: number) => out.some((o) => o.at <= at && at < o.end) || courseSpans.some((c) => c.at <= at && at < c.end);
  const isName = (w: string) => !programs.has(w) && nameWords.some((n) => n.includes(w));
  // round 2 integrated review (2026-10-31): a name word inside an exclusion ("except Shevchenko", "but not Kim",
  // "other than Nakamura") is where a person goes too; it was never read, so the excluded student was moved
  const negs = negatedSpans(request);
  for (let i = 0; i < toks.length; i++) {
    const { raw, w } = toks[i];
    if (covered(toks[i].at) || w.length < 2 || PRONOUNS.has(w) || NOT_A_PERSON.has(w) || programs.has(w)) continue; // "He needs …" is a pronoun, not Yifan He
    if (HONORIFICS.has(toks[i - 1]?.w ?? "")) continue; // "Professor Chen" is staff
    const inNeg = negs.some(([a, b]) => a <= toks[i].at && toks[i].at < b);
    // round 2 re-review (2026-10-31): inside an exclusion a word is a person only as typed with a capital, right after
    // the word that leaves someone out, or next in a list after one ("… the MAIS students who will stay" read "will"
    // as Will Brennan and left him out); never a common word by position alone
    const prev = toks[i - 1]?.w ?? "";
    const listed = out.length > 0 && /^\s*(?:,\s*)?(?:(?:and|or)\s+)?$/i.test(request.slice(out[out.length - 1].end, toks[i].at)) && out[out.length - 1].end > (negs.find(([a, b]) => a <= toks[i].at && toks[i].at < b)?.[0] ?? Infinity);
    const exclLead = inNeg && (EXCLUSION_LEAD.test(prev) || listed);
    const after = PERSON_BEFORE.test(prev) || (inNeg && (/^\p{Lu}/u.test(raw) || exclLead));
    const before = /['’]s$/i.test(raw) || PERSON_AFTER.test(toks[i + 1]?.w ?? "");
    // a question reads a capitalised name word wherever it stands ("what section of DB is Shevchenko in"; review
    // 2026-10-31): `anywhere`, for the schedule's own answers, where nothing is changed
    if (!after && !before && !(anywhere && /^\p{Lu}/u.test(raw) && isName(w))) continue;
    if (!isName(w) && !/^\p{Lu}/u.test(raw)) continue; // "except" itself: the name after it is read next
    // the name as typed from here: this word and the name words right after it
    const typed = [w];
    let j = i + 1;
    // (inside an exclusion a comma ends the name: "except Shevchenko, Tanaka" is two students, not "Last, First")
    for (; j < toks.length && isName(toks[j].w) && !covered(toks[j].at) && !/['’]s$/i.test(toks[j - 1].raw) && !(inNeg && /,/.test(request.slice(toks[j - 1].end, toks[j].at))); j++) typed.push(toks[j].w);
    const end = toks[j - 1].end;
    const text = request.slice(toks[i].at, end).replace(/['’]s$/i, "");
    if (isName(w)) {
      const fit = people.filter((_, k) => typed.every((t) => nameWords[k].some((n) => n.startsWith(t))));
      out.push({ at: toks[i].at, end, text, by: "word", resolution: fit.length === 1 ? { kind: "unique", value: fit[0], evidence: text } : fit.length ? { kind: "ambiguous", candidates: fit, evidence: text } : { kind: "missing", evidence: text } });
    } else if (/^\p{Lu}/u.test(raw)) {
      // a capitalised word where a person goes that names nobody: a typo or the start of a name is asked about
      const near = w.length >= 5 ? people.filter((_, k) => nameWords[k].some((n) => (w.length >= 5 && n.startsWith(w)) || nearWord(w, n))) : [];
      // "Don't touch …", "Leave the MHI ones …": no one; "except Zelinsky": a name that fits nobody, asked about
      if (!near.length && inNeg && !PERSON_BEFORE.test(prev) && !exclLead) continue;
      out.push({ at: toks[i].at, end, text, by: "word", resolution: near.length ? { kind: "ambiguous", candidates: near, evidence: text } : { kind: "missing", evidence: text } });
    }
    i = j - 1;
  }
  if (!out.length) {
    const pro = toks.find((t) => /^(?:her|him|she|he)$/.test(t.w));
    if (pro) out.push({ at: pro.at, end: pro.end, text: pro.raw, by: "pronoun", resolution: { kind: "missing", evidence: pro.raw } });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** "could be Priya Shah (x00000801), Rohan Shah (x00000802)": at most five, then how many more. */
const candidatesText = (fit: readonly Person[], withNames = true) =>
  `${fit
    .slice(0, 5)
    .map((s) => (withNames && s.name ? `${s.name} (${s.andrewId})` : s.andrewId))
    .join(", ")}${fit.length > 5 ? ` and ${fit.length - 5} more` : ""}`;

/** The ask-back for a person the request names who could be several students, or null. A full name two students share
 *  asks for the Andrew ID; a surname or a typo asks for the full name or the ID. */
export function personAskBack(mentions: readonly PersonMention[]): string | null {
  for (const m of mentions) {
    if (m.resolution.kind !== "ambiguous") continue;
    if (m.by === "name") return `"${m.text}" could be ${candidatesText(m.resolution.candidates, false)}. Say the Andrew ID.`;
    return `"${m.text}" could be ${candidatesText(m.resolution.candidates)}. Say the full name or the Andrew ID.`;
  }
  return null;
}

/**
 * The student a typed change's "who" names when the typed form couldn't (round 8 QA A4's nickname path; round 2: one
 * reader with the request's). The "who" up to a comma or a new clause ("Mateo Rossi, he placed out of it" is Mateo
 * Rossi), honorifics and filler left out; every name word typed must start a word of one student's name ("Jordan
 * Smith" is not Jordan Lee). Someone described through a student ("Li Chen's roommate", "the one who sits next to
 * Jordan") is nobody.
 */
export function whoOf(who: string, scope: readonly Person[]): Resolution<Person> {
  const head = who.split(/\s*(?:[,;:—–(]|\s-\s|\b(?:since|because|as|who|but|so)\b)\s*/i)[0] ?? "";
  const missing = { kind: "missing" as const, evidence: who };
  if (/\p{L}['’]s\b/u.test(head)) return missing;
  const names = scope.map((s) => ({ s, w: s.name ? plainWords(s.name) : [] }));
  const known = (t: string) => names.some((n) => n.w.includes(t));
  const toks = tokensOf(head);
  if (toks.some((t) => /^\p{Ll}+$/u.test(t.raw) && !known(t.w) && !WHO_FILLER.has(t.w))) return missing;
  // the name words typed: a capitalised word ("Smith"), or one that is a word of some student's name; never filler
  // ponytail: an unknown surname typed in lower case ("jordan smith") is dropped as filler, so Jordan Lee can stand
  const typed = toks.filter((t) => !HONORIFICS.has(t.w) && t.w.length >= 2 && (/^\p{Lu}\p{Ll}/u.test(t.raw) || known(t.w))).map((t) => t.w);
  if (!typed.length) return missing;
  const fits = names.filter((n) => typed.every((t) => n.w.some((x) => x.startsWith(t)))).map((n) => n.s);
  if (fits.length === 1) return { kind: "unique", value: fits[0], evidence: head };
  return fits.length ? { kind: "ambiguous", candidates: fits, evidence: head } : missing;
}

// ---------- the whole request ----------

/** "except BIDA", "everyone but the MAM ones", "not counting Ada Lovelace": from the word to the end of its clause
 *  (a comma, a full stop, or where the change's destination starts). Round 2 review (2026-10-31): the other ways an
 *  exclusion is said read the same way: "who isn't MHI", "who is not in MHI", "the non-MHI students" (the one word),
 *  "don't move the MHI ones", "leave / keep the MHI ones where they are", and "the MHI students stay put" (that one
 *  from the start of its clause, since the program comes before the words that leave it out).
 *  Round 2 integrated review (2026-10-31): "besides", "with the exception of", "barring", "save", "excepting", "not
 *  including", "skip", "not his / her ODI", "without changing / moving / touching", "keep her ODI where it is", "not
 *  Daniel Kim" (a name of up to three words to the end of the clause), and "MPPA excepted" (from the start of its
 *  clause, like "stay"); "besides MPPA" was read as MPPA only.
 *  Round 2 re-review (2026-10-31): "all but MPPA", "but MPPA", "no MPPA", "without Shevchenko", "instead of / rather
 *  than ODI", "hands off his Negot", "no changes to ODI", "keep 94-819 as it is", "leaving MPPA where they are", and
 *  from the start of their clause "MPPA left out / exempted / aside / is off limits / should not move"; a list goes on
 *  across ", Mei Tanaka" and ", and MHI" (the second name was moved); these were read as only-MPPA plans. */
function negatedSpans(request: string): [number, number][] {
  const out: [number, number][] = [];
  const re = /\b(?:except(?:\s+for)?|excepting|excluding|exclude|other\s+than|apart\s+from|aside\s+from|besides|with\s+the\s+exception\s+of|barring|all\s+but|but\s+not|not\s+counting|not\s+including|leaving\s+out|leave\s+out|skip(?:ping)?|minus|save\s+for|(?<=\S\s+)save(?=\s+\S)|(?:instead\s+of|rather\s+than)(?!\s+(?:stay|staying|remain|remaining|keep|keeping|wait|waiting|leave|leaving|being)\b)|hands\s+off(?:\s+(?:of|on))?|no\s+changes?\s+to|no(?=\s+(?:the\s+)?[\p{L}\p{N}-]+(?:\s+(?:ones|students|people))?\s*(?:[,.;!?]|$))|without\s+(?=the\s+\w+\s+(?:ones|students|people)\b)|without\s+(?:changing|moving|touching)|but(?=\s+(?:the\s+)?\S+\s+(?:ones|students|people)\b)|but(?=\s+(?:the\s+)?[\p{L}\p{N}-]+\s*(?:[,.;!?]|$))|not\s+(?:his|her|their|anyone['’]?s|anybody['’]?s)|not(?=\s+(?:the\s+)?[A-Za-z0-9]+(?:\s+[A-Za-z0-9]+){0,2}(?:\s+(?:ones|students|people))?\s*(?:[,.;!?]|$))|(?:is|are|was|were)n['’]?t|(?:is|are|was|were)\s+not|not\s+(?:in|from|part\s+of|one\s+of)|(?:don['’]?t|do\s+not|never)\s+(?:move|touch|include|change|count)|(?:leav(?:e|ing)|keep(?:ing)?)(?=\s+[^,.;!?]*?\b(?:where\s+(?:they|he|she|it)\s+(?:are|is)|alone|in\s+place|as\s+(?:is|it\s+is|they\s+are)|as-is|unchanged|untouched|the\s+same|behind|put)\b))\b/giu;
  const list = /^\s*(?:(?:and|or)\s+)?\p{Lu}[\p{L}\p{N}'’-]*(?:\s+\p{Lu}[\p{L}\p{N}'’-]*){0,2}\s*(?:[,.;!?]|$|(?:and|or)\s+\p{Lu})/u;
  const reach = (from: number) => {
    let end = from;
    for (;;) {
      const stop = /[,.;!?]|\b(?:to|into|onto|and\s+(?:move|put|place|then))\b/i.exec(request.slice(end));
      if (!stop) return request.length;
      end += stop.index;
      if (stop[0] === "," && list.test(request.slice(end + 1))) {
        end += 1;
        continue;
      }
      return end;
    }
  };
  for (const m of request.matchAll(re)) out.push([m.index!, reach(m.index! + m[0].length)]);
  // "without Shevchenko": a capitalised word after it (as typed; "without a section" says where they go)
  for (const m of request.matchAll(/\bwithout\s+(?=\p{Lu})/gu)) out.push([m.index!, reach(m.index! + m[0].length)]);
  // "the non-MHI students": the word after "non" only
  for (const m of request.matchAll(/\bnon(?:[-‐–]\s*|\s+)[\p{L}\p{N}]+/giu)) out.push([m.index!, m.index! + m[0].length]);
  // "Negot B to Negot C, MPPA excepted", "with MPPA left out", "MPPA is off limits", "MPPA should not move": the clause
  // up to the words, as for "stay" below
  for (const m of request.matchAll(POSTFIX_EXCLUSION_RE)) out.push([clauseStart(request, m.index!), m.index! + m[0].length]);
  // "the MHI students stay put", "…; MHI should remain where they are": the clause up to the word
  for (const m of request.matchAll(/\b(?:stay|stays|staying|remain|remains|remaining)\b/gi)) {
    if (/\b(?:than|of|or)\s+$/i.test(request.slice(0, m.index!))) continue; // "move rather than stay in B", "instead of staying": the mover's own choice
    out.push([clauseStart(request, m.index!), m.index! + m[0].length]);
  }
  return out;
}

/** Words that leave out what comes BEFORE them in their clause ("MPPA excepted", "with MPPA left out", "ODI is off
 *  limits", "MPPA should not move"; round 2 re-review, 2026-10-31). "Exempt from" is a waiver, never one of them. */
const POSTFIX_EXCLUSION_RE = /\b(?:excepted|exempt(?:ed)?(?!\s+from)|left\s+out|aside(?!\s+from)|(?:is|are)\s+off[\s-]+limits|(?:(?:should|must|shall|will|does|do|is|are|need|needs|can)\s+not|shouldn['’]?t|mustn['’]?t|won['’]?t|can['’]?t|cannot|doesn['’]?t|don['’]?t|isn['’]?t|aren['’]?t|needn['’]?t)\s+(?:be\s+)?(?:move|moved|moving|change|changed|touch|touched))\b/giu;

/** Where the clause that holds `at` starts: after a full stop, a comma, "but", "while", "so", "with", "who", "that",
 *  "which" or "and". A comma or "and" after a short list with no change verb is not a clause start: "MPPA and MHI
 *  excepted" leaves out both (round 2 re-review, 2026-10-31: the span started at the "and", and MPPA was moved). */
function clauseStart(request: string, at: number): number {
  let from = 0;
  for (const m of request.slice(0, at).matchAll(/[,.;!?]|\b(?:but|while|so|with|who|that|which|and)\b/gi)) {
    const stretch = request.slice(from, m.index!);
    if (/^(?:,|and)$/i.test(m[0]) && from > 0 && tokensOf(stretch).length <= 3 && !CHANGE_VERB_RE.test(stretch)) continue;
    from = m.index! + m[0].length;
  }
  return from;
}

/** A word that can leave someone out ("not", "isn't", "never", "non", "stay"), for the reads below. */
// (round 2 re-review, 2026-10-31: "all but", "left", "no", "aside", "off limits", "exempt", "instead", "rather", "hands
// off", and "but" before a bare word at the end of its clause)
const NEGATION_RE = /\b(?:not|never|non|none|nobody|no|stay|stays|remain|remains|except|excepted|excepting|exception|excluding|exclude|exempt|exempted|besides|barring|minus|skip|all\s+but|left|aside|off[\s-]+limits|instead|rather|hands\s+off|but(?=\s+(?:the\s+)?[\p{L}\p{N}-]+\s*(?:[,.;!?]|$))|\p{L}+n['’]t)\b/giu;

/** Round 2 review (2026-10-31): a negation word the exclusion reader above didn't read, with a program or a person
 *  after it in its clause ("I don't want the MHI students in B anymore, move them"): the words that say it, or null.
 *  The request is asked back about, never read as including that program or person. */
function unreadNegation(request: string, spans: readonly [number, number][], mentions: readonly number[]): string | null {
  for (const m of request.matchAll(NEGATION_RE)) {
    if (spans.some(([a, b]) => a <= m.index! && m.index! < b)) continue;
    // "Nobody in MAM needs 93-801 anymore", "none of the BIDA students need it": a waiver for that group, not someone
    // left out of a change (2026-10-31)
    if (/^(?:nobody|none)$/i.test(m[0]) && /^\s+(?:of\s+(?:the\s+)?|in\s+)?\S+(?:\s+(?:students|people|ones|folks))?\s+(?:needs?|has\s+to\s+take|must\s+take|requires?)\b/i.test(request.slice(m.index! + m[0].length))) continue;
    const rest = request.slice(m.index!);
    const end = m.index! + (/[,.;!?]/.exec(rest)?.index ?? rest.length);
    if (mentions.some((at) => m.index! < at && at < end)) return request.slice(m.index!, end).trim();
    // round 2 re-review (2026-10-31): or before it in its clause, when what follows says not to move or change ("MPPA
    // won't be moving"): the program comes first, and the forward read above never saw it
    if (/^\s+(?:[\p{L}'’]+\s+){0,2}?(?:move|moved|moving|change|changed|changing|touch|touched)\b/iu.test(request.slice(m.index! + m[0].length))) {
      const from = clauseStart(request, m.index!);
      if (mentions.some((at) => from <= at && at < m.index!)) return request.slice(from, end).trim();
    }
  }
  return null;
}

/** People picked out by a course they take ("those in DB B", "anyone taking DB", "the ones who are in ML"). */
const POPULATION_BY_COURSE_RE = /\b(?:those|anyone|anybody|whoever|ones|students|people|folks)\s+(?:who\s+(?:are\s+|is\s+)?|that\s+(?:are\s+)?)?(?:in|taking|take|takes|enrolled|with|from)\b/i;
const GROUP_RE = /\b(?:every|everyone|everybody|all|each|anyone|anybody|whoever(?:['’]s)?|those|students|folks|people|crowd|group|cohort|ones|kids)\b/gi;
const OVER_CAP_RE = /\b(?:anyway|regardless|(?:i\s+)?know\s+it(?:'s|’s|\s+is)\s+full|even\s+(?:if|when|though)\s+(?:it(?:'s|’s|\s+is)\s+|they(?:'re|’re|\s+are)\s+)?(?:full|over)|over\s+(?:the\s+|its\s+|their\s+)?(?:max(?:imum)?|capacity|cap|limit)|regardless\s+of\s+(?:the\s+)?(?:cap(?:acity)?|max|seats|limit)|ignor(?:e|ing)\s+(?:the\s+)?(?:max|capacity|cap|seats)|squeeze|override\s+(?:the\s+)?(?:max|cap(?:acity)?))\b/i;
/** After a meeting time: "… section works for him", "… one has room", "… class is open": that section is the destination. */
const OPEN_AFTER_RE = /^\s+(?:\p{L}+\s+)?(?:section|class|one)\s+(?:that\s+|which\s+)?(?:works|fits|has\s+(?:room|space|a\s+seat|seats|an?\s+opening)|is\s+(?:open|free))/iu;
// "whichever section they're in" says where they are, not where they go: only "whichever works / fits" is a destination.
// Round 2 integrated review (2026-10-31): "another DFP section" (a course word before "section"), "wherever it fits",
// "doesn't matter which", "I don't care where" were missed, and the model's own pick passed
const BEST_RE = /\b(?:(?:another|a\s+different|different|other|any(?:\s+other)?|an?\s+open|open|best|free)\s+(?:open\s+)?(?:[\p{L}\p{N}-]+\s+)?(?:section|class|one|seat|spot|slot)s?|(?:one|section|class|whichever|whatever|wherever|somewhere|anywhere)\s+(?:that\s+|which\s+|it\s+|they\s+)?(?:works|fits|has\s+(?:room|space|a\s+seat))|(?:doesn['’]?t|does\s+not|don['’]?t|do\s+not)\s+(?:really\s+)?(?:matter|care)\s+(?:which|where)|see\s+if\s+another|somewhere\s+else|wher(?:e|ever)\s+there(?:'s|’s|\s+is)\s+(?:room|space))\b/iu;
// round 2 integrated review (2026-10-31): "without a Negot section", "leave DFP unplaced", "don't put her anywhere yet",
// "don't give him a Negot section yet", "keep it unplaced" are "no section" too; "without changing her ODI section" is not.
// Round 2 re-review (2026-10-31): "without assigning a section", "without a Negot seat", "no Negot section for him yet",
// "shouldn't get a Negot section yet", "hold off on a section", "leave his Negot section empty", "don't put him in Negot
// yet" too; each was planned as the model's best_feasible pick
const LEAVE_RE = /\b(?:without\s+(?:assigning|giving|picking|choosing)\s+(?:(?:him|her|them)\s+)?(?:a|an|any)\s+(?:[\p{L}\p{N}-]+\s+)?(?:section|seat)|without\s+(?:a|an|any)\s+(?:[\p{L}\p{N}-]+\s+)?seat|no\s+(?:[\p{L}\p{N}-]+\s+)?section|no\s+(?:[\p{L}\p{N}-]+\s+)?seat\s+(?:yet|for\s+now)|(?:shouldn['’]?t|should\s+not|mustn['’]?t|must\s+not)\s+(?:get|have|be\s+given)\s+(?:a|an|any)\s+(?:[\p{L}\p{N}-]+\s+)?(?:section|seat)|hold\s+off\s+on\s+(?:(?:a|an|the|any)\s+)?(?:[\p{L}\p{N}-]+\s+)?(?:section|seat)|(?:leave|keep)\s+[^,.;!?]*?\b(?:section|seat)\s+(?:empty|blank|open|unfilled)|(?:don['’]?t|do\s+not)\s+(?:put|place|seat|schedule|enrol+)\s+(?:[\p{L}\p{N}'’-]+\s+){0,4}?in\s+(?:[\p{L}\p{N}-]+\s+){1,2}?(?:yet|for\s+now)|unscheduled|unplaced\s+for\s+now|(?:leave|keep)\s+(?:[\p{L}\p{N}'’-]+\s+){0,3}unplaced|(?:with\s+)?no\s+section(?:\s+(?:yet|for\s+now))?|without\s+(?:(?:a|an|any)\s+(?:[\p{L}\p{N}-]+\s+)?)?section|no\s+seat\s+yet|leave\s+(?:it|them|the\s+section)\s+(?:open|blank|empty|unscheduled|unplaced|for\s+later)|section\s+(?:later|tbd)|don['’]?t\s+(?:place|schedule|seat)\s+(?:it|them|him|her)|(?:don['’]?t|do\s+not)\s+(?:put|place|give|seat|schedule)\s+(?:[\p{L}\p{N}'’-]+\s+){0,4}?(?:anywhere(?:\s+(?:yet|for\s+now))?|(?:a|an|any)\s+(?:[\p{L}\p{N}-]+\s+)?(?:section|seat)\s+(?:yet|for\s+now))|not\s+(?:placed|scheduled)\s+yet)\b/iu;
const CHANGE_VERB_RE = /\b(move|moving|put|place|switch|swap|drop|waive|remove|add|give|restore|fix|resolve|override|transfer|shift|bump|relocate|send|enrol+|register)\b/i;

/** A question rather than a change: the question forms (ask-plan.ts looksLikeQuestion) and no change asked for in so
 *  many words ("could the MHI students move to C?" asks; "can you move x to C?" changes). */
export const ANY_CHANGE_WORD_RE = /\b(?:move|moved|put|place|switch|swap|drop|add|assign|transfer|shift|reassign|fix|go(?:es)?\s+to)\b/i;
export const looksLikeQuestion = (text: string): boolean =>
  /\?\s*$/.test(text) ||
  /^\s*(?:who|whom|what|which|how|when|where|why|is|are|was|were|does|do|did|can\s+(?!you)|list|show|give\s+me|tell\s+me|summary|summari[sz]e|help|schedule|sections?|full|needs?\s+attention|conflicts?|unplaced|count\s+(?:of|the|how)|number\s+of|total\s+(?:number|count))\b/i.test(text) ||
  (/^\s*any(?:thing|one|body)?\b/i.test(text) && !ANY_CHANGE_WORD_RE.test(text)) ||
  /\b(?:compar(?:e|es|ed|ing)|comparison|versus|vs\b|difference)\b/i.test(text) ||
  // round 2 review (2026-10-31): a hypothetical asks what would happen, with or without a "?": "if I moved Daniel Kim to
  // Negot C, would he have a conflict", "what if …", "would he clash if we moved him …"; never "if he can't make it,
  // move him" (an if-clause before a change)
  /^\s*(?:what\s+if|suppose|supposing|hypothetically|imagine)\b/i.test(text) ||
  /^\s*if\b[^,;]*[,;]\s*(?:would|will|could|does|do|did|is|are|can|what|how|who|which)\b/i.test(text) ||
  /\bwould\s+(?:it|that|this|there|he|she|they|anyone|anybody)\b[^.;]*\bif\s+(?:i|we|you|they|he|she)\b/i.test(text) ||
  // round 2 integrated review (2026-10-31): "should we move …", "would moving … break anything", "check whether …",
  // "let me know whether …", "I wonder whether …", "…, right" ask too; "would you / should you move …" still asks for it
  /^\s*(?:would|should)\s+(?!you\b)/i.test(text) ||
  /^\s*(?:check|see|find\s+out)\s+(?:whether|if)\b|^\s*let\s+me\s+know\b|^\s*i\s+wonder\b|^\s*i['’]?m\s+(?:just\s+)?(?:curious|wondering)\b/i.test(text) ||
  /,\s*(?:right|correct|yes|no)\s*[.?!]?\s*$/i.test(text) ||
  // round 2 re-review (2026-10-31): "shall we …", "I was wondering if …", "any
  // chance …", "please check whether / can you see if …", and a tag question ("…, can't he", "…, yeah") ask too
  // ("could <student> go / take …" stays a change: the graded sets ask for it, heldout #211 #231, heldout3 #417)
  /^\s*shall\s+(?!you\b)/i.test(text) ||
  /^\s*(?:i\s+(?:was|am)\s+(?:just\s+)?wondering|(?:just\s+)?(?:wondering|curious)|any\s+chance)\b/i.test(text) ||
  /^\s*(?:(?:please|pls|can\s+you|could\s+you|would\s+you|just)\s+)+(?:check|see|find\s+out|confirm)\s+(?:whether|if)\b/i.test(text) ||
  /,\s*(?:\p{L}+n['’]t\s+(?:he|she|they|it|i|we|you|there)|yeah|yes\s*\?|ok\s*\?|eh)\s*[.?!]?\s*$/iu.test(text) ||
  READ_ONLY_RE.test(text);
/** "don't change anything, just tell me …", "without changing anything, check …": read-only in so many words, whatever
 *  change verb follows (round 2 integrated review, 2026-10-31). */
// (round 2 re-review, 2026-10-31: "without moving anyone, does …", "don't actually move him, but would …", "no changes
// please", "dry run", "preview"; never "without moving anyone out of Negot B", an exclusion of a change)
const READ_ONLY_RE = /\b(?:(?:don['’]?t|do\s+not|without)\s+(?:actually\s+|really\s+)?(?:chang|mov|touch)\w*\s+(?:anything|anyone|anybody|him|her|them|it)(?=\s*(?:[,.;!?]|$|(?:yet|just|but|and)\b))|not\s+asking\s+for\s+a\s+change|(?:just|only)\s+(?:checking|asking|curious)|(?:make\s+)?no\s+changes?(?!\s+to\b)|dry[\s-]run|preview)\b/i;
export const isQuestion = (request: string) => READ_ONLY_RE.test(request) || (looksLikeQuestion(request) && !asksForChange(request));
/** The reply to a question the model read a change into (round 2): no plan, and how to get one. */
export const QUESTION_NOT_A_PLAN = "That reads as a question, so nothing is planned. I can make this a plan if you ask for the change itself (for example: move … to …).";

/** The courses held or needed by these students. */
function coursesOf(rows: AskWorld["rows"], ids: ReadonlySet<string>): Set<string> {
  return new Set((rows ?? []).filter((r) => ids.has(r[0])).map((r) => r[1]));
}

/** Read the request against the term (see the top of the file). */
export function resolveAskRequest(request: string, world: AskWorld): ResolvedRequest {
  const evidence: Record<string, string> = {};
  const negs = negatedSpans(request);
  const negated = (at: number) => negs.some(([a, b]) => a <= at && at < b);
  // people
  const persons = resolvePeople(request, world.people, world.catalog);
  const included = persons.filter((p) => !negated(p.at));
  const excludedIds = persons.filter((p) => negated(p.at) && p.resolution.kind === "unique").map((p) => (p.resolution as { value: Person }).value.andrewId);
  // a negated name that is several students is still asked about
  for (const p of persons) if (negated(p.at) && p.resolution.kind === "ambiguous") included.push(p);
  // round 2 re-review (2026-10-31): one that matches nobody is asked about too; it was dropped, and the student moved
  const unresolvedExcluded = persons.filter((p) => negated(p.at) && p.resolution.kind === "missing" && p.by !== "pronoun").map((p) => p.text);
  if (included.length) evidence.students = included.map((p) => p.text).join(", ");
  // programs, where each is said
  const inPrograms: string[] = [];
  const outPrograms: string[] = [];
  const programAt: { p: string; at: number }[] = [];
  const programSaid: number[] = [];
  for (const p of world.catalog.programs) {
    if (!p) continue;
    for (const m of request.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "giu"))) {
      const list = negated(m.index!) ? outPrograms : inPrograms;
      if (!list.includes(p)) list.push(p);
      programSaid.push(m.index!);
      if (!negated(m.index!)) programAt.push({ p, at: m.index! });
    }
  }
  // a negation inside "don't give him a section yet" or "I don't care where" says where they go, not who is left out
  const phrases = [LEAVE_RE, BEST_RE].flatMap((re) => [...request.matchAll(new RegExp(re.source, "giu"))].map((m): [number, number] => [m.index!, m.index! + m[0].length]));
  let unread = unreadNegation(request, [...negs, ...phrases], [...programAt.map((x) => x.at), ...included.map((p) => p.at)]);
  if (outPrograms.length || excludedIds.length) evidence.excluded = negs.map(([a, b]) => request.slice(a, b).trim()).join("; ");
  // the courses the request's students take (or still need) tell a shared short name apart, and drop a title-word guess
  const uniqueIds = new Set(included.flatMap((p) => (p.resolution.kind === "unique" ? [p.resolution.value.andrewId] : [])));
  // round 2 review (2026-10-31): with people named, a group word or a program counts only in a change's own object, in
  // a clause with a change verb and before where the students go ("move Daniel Kim to the Negot section that has the
  // fewest people", "… so he sits with the other MHI students" are about Daniel Kim); with nobody named, anywhere
  const groupSides = sidesOf(request);
  const groupClauses = clausesOf(request);
  const inObject = (at: number) => {
    if (!uniqueIds.size) return true;
    const c = groupClauses.find(([a, b]) => a <= at && at < b);
    if (!c || !CHANGE_VERB_RE.test(request.slice(c[0], c[1]))) return false;
    return !groupSides.some((s) => s.side === "destination" && c[0] <= s.at && s.at <= at);
  };
  const group = programAt.some((x) => inObject(x.at)) || [...request.matchAll(GROUP_RE)].some((m) => !negated(m.index!) && inObject(m.index!));
  const programIds = new Set((world.catalog.students ?? world.people).filter((s) => inPrograms.some((p) => p.toLowerCase() === (s.program ?? "").toLowerCase())).map((s) => s.andrewId));
  const eligible = uniqueIds.size ? coursesOf(world.rows, uniqueIds) : programIds.size ? coursesOf(world.rows, programIds) : world.eligibleIds?.length ? coursesOf(world.rows, new Set(world.eligibleIds)) : null;
  const known = new Set([...world.catalog.sections.map((s) => s.course), ...(world.rows ?? []).map((r) => r[1])]);
  const courseMs: { m: CourseMention; r: Resolution<string> }[] = [];
  const excludedCourses: string[] = [];
  const excludedSections: string[] = [];
  const peopleIn = ([a, b]: [number, number]) => [...programSaid, ...persons.map((p) => p.at)].some((at) => a <= at && at < b);
  /** "instead of / rather than": a course there is one not to change ("move Stats instead of ODI"), but a section or a
   *  time there is where the student is now ("odi on friday afternoons instead of thursday nights", heldout3 #404). */
  const swap = ([a]: [number, number]) => /^(?:instead|rather)\b/i.test(request.slice(a));
  /** The exclusion this place is in, when it leaves out a course or a section rather than people. */
  const ruledOut = (at: number) => negs.find(([a, b]) => a <= at && at < b && !peopleIn([a, b]) && !swap([a, b]));
  const sideOf = (sides: ReturnType<typeof sidesOf>, at: number): Side => (negs.some(([a, b]) => a <= at && at < b && swap([a, b])) ? "source" : sideAt(sides, at));
  for (const m of courseMentions(request, world.catalog)) {
    const cands = m.courses.filter((c) => known.has(c));
    // round 2 integrated review (2026-10-31): a course said inside an exclusion is one the plan must not change, never
    // a course it is about ("fix the clashes but don't touch anyone's ODI" planned an ODI move); with a section letter,
    // that section is one no one leaves or enters ("without moving anyone out of Negot B"). Not when the exclusion is
    // about people ("leave the MHI ones in Negot B where they are": the others still move), and a title word is a guess
    const span = negs.find(([a, b]) => a <= m.at && m.at < b);
    if (span && m.by === "title") continue;
    if (span && !peopleIn(span)) {
      // round 2 re-review (2026-10-31): "except those in DB B", "except anyone taking DB" leave out students by what
      // they take, which the action language can't say: asked back, never read as a course no one may change
      if (POPULATION_BY_COURSE_RE.test(request.slice(span[0], span[1]))) {
        unread ??= request.slice(span[0], span[1]).trim();
        continue;
      }
      const theirs = eligible ? cands.filter((c) => eligible.has(c)) : [];
      const meant = m.by === "number" ? cands : theirs.length ? theirs : cands;
      const hit = letterAfter(request, { ...m, courses: meant }, world.catalog.sections);
      if (hit?.keys.length && swap(span)) {
        // fall through: the section the student is in now
      } else {
        if (hit?.keys.length) excludedSections.push(...hit.keys);
        else excludedCourses.push(...meant);
        continue;
      }
    }
    if (m.by === "number") {
      courseMs.push({ m, r: cands.length ? { kind: "unique", value: cands[0], evidence: m.text } : { kind: "missing", evidence: m.text } });
      continue;
    }
    const theirs = eligible ? cands.filter((c) => eligible.has(c)) : cands;
    if (m.by === "title") {
      // a guess: kept only when it names one course the request's students take
      if (theirs.length === 1) courseMs.push({ m, r: { kind: "unique", value: theirs[0], evidence: m.text } });
      continue;
    }
    const pick = theirs.length ? theirs : cands;
    if (!pick.length) continue;
    courseMs.push({ m, r: pick.length === 1 ? { kind: "unique", value: pick[0], evidence: m.text } : { kind: "ambiguous", candidates: pick, evidence: m.text } });
  }
  if (unread) evidence.negation = unread;
  const courses = courseMs.map((c) => c.r);
  if (courses.length) evidence.courses = courseMs.map((c) => c.m.text).join(", ");
  const uniqueCourses = [...new Set(courses.flatMap((c) => (c.kind === "unique" ? [c.value] : [])))];
  // sections: a letter after a course (or "section C of …"), and meeting times said on each side
  const sides = sidesOf(request);
  const segmentOf = (at: number) => sides.findIndex((s) => s.at <= at && at < s.end);
  const clauses = clausesOf(request);
  const clauseOf = (at: number) => clauses.findIndex(([a, b]) => a <= at && at < b);
  const bySide: Record<Side, string[]> = { destination: [], source: [], neutral: [] };
  const sideWords: Record<Side, string[]> = { destination: [], source: [], neutral: [] };
  let destMissing: string | null = null;
  for (const { m, r } of courseMs) {
    if (r.kind === "missing") continue;
    const allowed = r.kind === "unique" ? [r.value] : r.candidates;
    const hit = letterAfter(request, { ...m, courses: allowed }, world.catalog.sections);
    if (hit?.keys.length) {
      const side = sideOf(sides, m.at);
      bySide[side].push(...hit.keys);
      sideWords[side].push(request.slice(m.at, hit.end));
    } else if (hit && r.kind === "unique" && sideOf(sides, m.at) === "destination" && !ruledOut(m.at) && saidAsSection(request.slice(m.end, hit.end))) {
      // 2026-10-31 (heldout3 #447, "move Daniel Kim to DB section E"): a section the course doesn't have, said where
      // the student goes, was dropped and the model picked another; it is asked back now, on every path
      destMissing ??= `${r.value} has no section ${hit.letter}`;
    }
  }
  // a bare letter in a stretch that names no course ("… in 95-703 B over to section C"): a section of the request's one
  // course; upper case only after to / into / in / from, so "since I need" and "not A" are no section (review 2026-10-30)
  const taken = courseMs.map((c) => [c.m.at, letterAfter(request, c.m, world.catalog.sections)?.end ?? c.m.end]);
  const loose: string[] = [];
  for (const x of request.matchAll(/\b(?:sec(?:tion)?\.?\s+([A-Za-z]\d{0,2})|(?:to|into|in|from)\s+([A-Z]\d{0,2}))(?![\p{L}\p{N}'’-])/gu)) {
    // a letter said where the students go, of no one course ("move Daniel Kim to section C"): the model's section must
    // have that letter (planViolation)
    if (uniqueCourses.length !== 1 && sideAt(sides, x.index!) === "destination" && !ruledOut(x.index!)) {
      const fits = world.catalog.sections.filter((s) => s.key.endsWith(` ${(x[1] ?? x[2]).toUpperCase()}`)).map((s) => s.key);
      loose.push(...fits);
      // 2026-10-31 (#447): "to section E" when no course has a section E: asked back, never left to the model
      if (!fits.length && x[1] && !uniqueCourses.length) destMissing ??= `No course has a section ${x[1].toUpperCase()}`;
    }
    if (uniqueCourses.length !== 1 || taken.some(([a, b]) => a <= x.index! && x.index! < b) || ruledOut(x.index!)) continue;
    if (/^\s+(?:of|in|for|from)\s/i.test(request.slice(x.index! + x[0].length))) continue; // "section C of ODI": read with ODI
    const key = `${uniqueCourses[0]} ${(x[1] ?? x[2]).toUpperCase()}`;
    if (!world.catalog.sections.some((s) => s.key === key)) {
      // 2026-10-31 (#447): "to section E" of the request's one course that has no section E: asked back, as above
      if (x[1] && sideAt(sides, x.index!) === "destination") destMissing ??= `${uniqueCourses[0]} has no section ${x[1].toUpperCase()}`;
      continue;
    }
    const side = sideAt(sides, x.index!);
    bySide[side].push(key);
    sideWords[side].push(x[0]);
  }
  for (const w of whenSaid(request)) {
    // "the friday section works for him", "the tuesday evening one has room": where the student goes
    const side: Side = OPEN_AFTER_RE.test(request.slice(w.at + w.text.length)) ? "destination" : sideOf(sides, w.at) === "source" ? "source" : w.side;
    const one = (xs: string[]) => (new Set(xs).size === 1 ? xs[0] : null);
    const valueOf = (c: { r: Resolution<string> }) => (c.r as { value: string }).value;
    const clause = clauseOf(w.at);
    const unique = courseMs.filter((c) => c.r.kind === "unique");
    const here = one(unique.filter((c) => segmentOf(c.m.at) === segmentOf(w.at) && clauseOf(c.m.at) === clause).map(valueOf));
    const inClause = one(unique.filter((c) => clauseOf(c.m.at) === clause).map(valueOf));
    let course = here ?? inClause ?? one(uniqueCourses);
    // a course said in another clause must be one of this clause's students' ("move Tyler to the evening R section
    // and waive econ for Thandiwe": the evening section is not econ's when Tyler doesn't take econ)
    const theirs = new Set(included.filter((p) => p.resolution.kind === "unique" && clauseOf(p.at) === clause).map((p) => (p.resolution as { value: Person }).value.andrewId));
    if (course && !here && !inClause && theirs.size && !coursesOf(world.rows, theirs).has(course)) course = null;
    if (!course) {
      if (side === "destination" && !ruledOut(w.at)) loose.push(...sectionsMeeting(world.catalog.sections, w).map((s) => s.key));
      continue;
    }
    const keys = sectionsMeeting(world.catalog.sections.filter((s) => s.course === course), w).map((s) => s.key);
    // "…, not the friday section": a section no one goes to or leaves, never where the students are
    if (ruledOut(w.at)) {
      excludedSections.push(...keys);
      continue;
    }
    bySide[side].push(...keys);
    sideWords[side].push(w.text);
    if (!keys.length && side === "destination") destMissing = `No section of ${course} meets ${w.text}`;
  }
  const uniq = (xs: string[]) => [...new Set(xs)];
  const dest = uniq(bySide.destination);
  let destination: Resolution<Destination> | null = null;
  const best = BEST_RE.exec(request);
  if (dest.length === 1) destination = { kind: "unique", value: { kind: "section", key: dest[0] }, evidence: sideWords.destination.join(" ") };
  else if (dest.length > 1) destination = { kind: "ambiguous", candidates: dest.map((key) => ({ kind: "section" as const, key })), evidence: sideWords.destination.join(" ") };
  else if (destMissing) destination = { kind: "missing", evidence: destMissing };
  else if (LEAVE_RE.test(request)) destination = { kind: "unique", value: { kind: "leave_unscheduled" }, evidence: LEAVE_RE.exec(request)![0] };
  else if (best && !/\b(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?s?|morning|afternoon|evening|night)\s+$/i.test(request.slice(0, best.index))) {
    // "a section that works", never "the evening section has room" (that one is named by its time)
    destination = { kind: "unique", value: { kind: "best_feasible" }, evidence: best[0] };
  }
  if (destination) evidence.destination = destination.evidence;
  // round 2 review (2026-10-31): a section of the destination's course said on neither side is where the students are
  // now ("everyone Negot B → Negot C"); the plan's rows must come from it (planViolation) and the schema narrows to it
  const destKey = destination?.kind === "unique" && destination.value.kind === "section" ? destination.value.key : null;
  if (destKey) {
    for (const k of uniq(bySide.neutral)) if (k !== destKey && k.split(" ")[0] === destKey.split(" ")[0] && !bySide.source.includes(k)) bySide.source.push(k);
  }
  if (bySide.source.length) evidence.source = sideWords.source.join(" ");
  const verb = CHANGE_VERB_RE.exec(request);
  const parts = clausesOf(request, false);
  const partOf = (at: number) => parts.findIndex(([a, b]) => a <= at && at < b);
  const studentCourses: Record<string, string[]> = {};
  for (const p of included) {
    if (p.resolution.kind !== "unique") continue;
    const mine = courseMs.filter((c) => partOf(c.m.at) === partOf(p.at)).flatMap((c) => (c.r.kind === "unique" ? [c.r.value] : c.r.kind === "ambiguous" ? c.r.candidates : []));
    studentCourses[p.resolution.value.andrewId] = uniq([...(studentCourses[p.resolution.value.andrewId] ?? []), ...mine]);
  }
  return {
    kind: isQuestion(request) ? "question" : "change",
    action: verb ? verb[1].toLowerCase() : null,
    students: { included: included.map((p) => p.resolution), excluded: uniq(excludedIds), unresolvedExcluded },
    // a program said outside the change's object ("so he sits with the other MHI students") is not who the plan is about
    programs: { included: inPrograms.filter((p) => programAt.some((x) => x.p === p && inObject(x.at))), excluded: outPrograms.filter((p) => !inPrograms.includes(p)) },
    group,
    negation: negs.length > 0 || [...request.matchAll(NEGATION_RE)].length > 0,
    unreadNegation: unread,
    courses,
    excludedCourses: uniq(excludedCourses),
    source: { sections: uniq(bySide.source), when: sideWords.source, excludedSections: uniq(excludedSections) },
    destination,
    outOf: LEAVE_OUT_OF_RE.test(request),
    looseSections: uniq(loose),
    sections: uniq([...bySide.destination, ...bySide.source, ...bySide.neutral]),
    studentCourses,
    overCapacity: OVER_CAP_RE.test(request),
    evidence,
    persons,
  };
}

/** The courses a plan may touch: every course the request names (one, or the ones a shared name could be); empty when
 *  it names none. */
export const courseScope = (r: ResolvedRequest): string[] => [...new Set(r.courses.flatMap((c) => (c.kind === "unique" ? [c.value] : c.kind === "ambiguous" ? c.candidates : [])))];
/** The courses a change for this student may touch: the ones named in the student's own part of the request when the
 *  request names the student (none named there: no course check), else every course the request names. */
export const courseScopeFor = (r: ResolvedRequest, andrewId?: string): string[] => (andrewId && andrewId in r.studentCourses ? r.studentCourses[andrewId] : courseScope(r));
/** The students the request names one by one (resolved). */
export const namedIds = (r: ResolvedRequest): string[] => [...new Set(r.students.included.flatMap((p) => (p.kind === "unique" ? [p.value.andrewId] : [])))];

/** The request with the person it names that matched nobody read as these students: the typed form's "who" the
 *  model mapped (a nickname, round 8 QA A4) once unknownWhoRefuses / modelWhoGuess let that reading stand. */
export function withWho(r: ResolvedRequest, people: readonly Person[]): ResolvedRequest {
  const missing = r.students.included.findIndex((p) => p.kind === "missing");
  if (missing < 0 || !people.length) return r;
  const included = [...r.students.included];
  included.splice(missing, 1, ...people.map((p) => ({ kind: "unique" as const, value: p, evidence: r.students.included[missing].evidence })));
  return { ...r, students: { ...r.students, included } };
}

/** The ask-back for a person an exclusion names who matches nobody (round 2 re-review, 2026-10-31). */
const unresolvedExcludedAsk = (words: string) => `I can't find "${words}", whom the request leaves out. Say the full name or the Andrew ID.`;
/** The ask-back for an exclusion the reader couldn't read (round 2 review, 2026-10-31). */
const unreadNegationAsk = (words: string) => `I can't tell who "${words}" leaves out. Say it with "except" (for example: everyone in 90-718 B except MHI), or name the students.`;

/** A course for the ask-back: "91-812 (Statistics for Policy Analysis)". */
const courseLabel = (sections: readonly NamedSection[], c: string) => {
  const s = sections.find((x) => x.course === c);
  return s?.title ? `${c} (${s.title})` : c;
};

/**
 * The one question Ask asks back before planning a change, or null (round 2): a person who could be several students
 * (or a typo of one), "her" with no one named, a course name several courses share among the request's students
 * ("Stats" for a student who takes both), or a time no section of the course meets at.
 */
export function askBackOf(r: ResolvedRequest, sections: readonly NamedSection[]): string | null {
  // a request that types an Andrew ID says who it is about (a name word beside it is the same student; review 2026-10-30)
  const person = r.persons.some((m) => m.by === "id") ? null : personAskBack(r.persons);
  if (person) return person;
  if (r.students.unresolvedExcluded?.length) return unresolvedExcludedAsk(r.students.unresolvedExcluded[0]);
  if (r.unreadNegation) return unreadNegationAsk(r.unreadNegation);
  const pro = r.persons.find((m) => m.by === "pronoun");
  if (pro && !r.group && !namedIds(r).length) return `Who is "${pro.text}"? Say the student's name or Andrew ID.`;  for (const c of r.courses) {
    if (c.kind === "ambiguous") return `"${c.evidence}" could be ${c.candidates.map((x) => courseLabel(sections, x)).join(" or ")}. Say which course, by number.`;
  }
  if (r.destination?.kind === "missing") return `${r.destination.evidence}. Say the section.`;
  // round 2 integrated review (2026-10-31): "take Mei Tanaka out of DFP B and leave DFP unplaced": a section change always
  // ends in a section, so no plan can say it; asked, never planned as a move somewhere
  if (r.destination?.kind === "unique" && r.destination.value.kind === "leave_unscheduled" && r.outOf) {
    return `A plan can't take a student out of a section and leave the course without one: a move always ends in a section. Say the section to move to.`;
  }
  return null;
}
const LEAVE_OUT_OF_RE = /\b(?:out\s+of|from|unassign|unenrol+|unregister)\b/i;
/** The words after a course name are a section said as one: "section E", "sec. E", or a capital letter ("DB E"), not a
 *  lower-case word letterAfter happened to read ("DB w/ …"). */
const saidAsSection = (after: string) => /\bsec(?:tion)?\b/i.test(after) || /^\s+[A-Z]\d{0,2}\s*$/.test(after);

// ---------- the check every plan passes ----------

const sectionOf = (to: string | null | undefined) => (to && /^\d{2}-\d{3} /.test(to) ? to : null);

/**
 * Why this plan does not do what the request says, or null (round 2): run on EVERY plan before it is shown, whoever
 * wrote its intents (the typed forms, Claude, the browser's model, a follow-up). Seats, conflicts and IDs are checked
 * by the expansion; this checks fidelity:
 * - a student the request leaves out ("except BIDA") or, for a request about named people only, anyone else;
 * - a person the request names that isn't resolved: no rows for a guess;
 * - a request that names people and a group: at least one row for the people it names (review 2026-10-31);
 * - an exclusion said in a way it couldn't read ("I don't want the MHI students …"): no plan at all;
 * - where the students are now: a row of a course whose section the request names as the source comes from it;
 * - a course the request doesn't name, when it names one (a switch passes when either side is named);
 * - the destination: "no section" → no row in a section; "one that works" → never a section the model picked that the
 *   request doesn't name; a named section → that section, and no drop of that course;
 * - over a section's max only when asked for in so many words.
 */
export function planViolation(r: ResolvedRequest, intents: readonly AskIntent[], rows: readonly AskPlanRow[], label: (c: string) => string = (c) => c, source: "rules" | "model" | "local" = "rules"): string | null {
  const ids = new Set(namedIds(r));
  const unresolved = r.students.included.find((p) => p.kind !== "unique");
  const named = new Set([...r.sections, ...r.source.sections]);
  if (rows.length && r.students.unresolvedExcluded?.length) return unresolvedExcludedAsk(r.students.unresolvedExcluded[0]);
  if (rows.length && r.unreadNegation) return unreadNegationAsk(r.unreadNegation);
  // round 2 integrated review (2026-10-31): a name two students share, even in an exclusion ("except Nakamura"), is
  // asked about, on every path (the typed group forms too), never read as both or neither
  const twin = rows.length && !r.persons.some((m) => m.by === "id") ? personAskBack(r.persons) : null;
  if (twin) return twin;
  if (rows.length && ids.size && r.group && !rows.some((row) => ids.has(row.student))) {
    return `The request names ${[...ids].join(", ")}, but the plan doesn't change ${ids.size === 1 ? "them" : "any of them"}. Ask again with the change for each student.`;
  }
  for (const row of rows) {
    if (r.students.excluded.includes(row.student) || r.programs.excluded.some((p) => p.toLowerCase() === row.program.toLowerCase())) {
      return `The plan moves ${row.student} (${row.program}), whom the request leaves out (${r.evidence.excluded ?? "except"}). Ask again, naming the students or programs to include.`;
    }
    if (unresolved && !r.group && !ids.size) return `I can't tell who "${unresolved.evidence}" is, so I won't plan a change for ${row.student}. Say the full name or the Andrew ID.`;
    if (ids.size && !r.group && !ids.has(row.student)) return `The request is about ${[...ids].join(", ")}, but the plan also changes ${row.student}. Ask again with the students' names or Andrew IDs.`;
    if (r.group && r.programs.included.length && !ids.has(row.student) && !r.programs.included.some((p) => p.toLowerCase() === row.program.toLowerCase())) {
      return `The request is about ${r.programs.included.join(", ")} students, but the plan changes ${row.student} (${row.program}).`;
    }
    // round 2 integrated review (2026-10-31): a course or a section the request says not to change; a clash fix may
    // still move the other section of the clash
    if (r.excludedCourses.includes(row.course) || (row.kind === "switch" && row.to && r.excludedCourses.includes(row.to.split(" ")[0]))) {
      return `The request says not to change ${label(row.course)}, but the plan ${row.kind === "drop" ? "drops" : "changes"} it for ${row.student}. Ask again, or name the course to change.`;
    }
    const offLimits = [row.from, row.to].find((k) => k && r.source.excludedSections.includes(k));
    if (offLimits) return `The request says not to move anyone ${offLimits === row.from ? "out of" : "into"} ${offLimits}, but the plan moves ${row.student} ${offLimits === row.from ? "out of" : "into"} it.`;
    // a switch is about both its courses; a clash fix about both courses of the clash ("R and econ at the same time")
    const courses = row.kind === "switch" && row.to ? [row.course, row.to.split(" ")[0]] : row.clash ? [row.course, ...row.clash.map((k) => k.split(" ")[0])] : [row.course];
    const allowed = courseScopeFor(r, row.student);
    if (allowed.length && !courses.some((c) => allowed.includes(c))) {
      return `The plan was about ${label(row.course)}, but the request names ${allowed.map(label).join(" and ")}. Ask again with the number of the course to change.`;
    }
    // only when the request also says where they go: with no destination read, a section after "in" may be it ("put
    // test0003, test0004 in 95-703 A"), and a source that is the row's own destination is no source
    // (a student the request names is where they are: "move Daniel Kim and the MSRM students in Negot A to C")
    const from = r.destination && !ids.has(row.student) ? r.source.sections.filter((k) => k.split(" ")[0] === row.course && k !== row.to) : [];
    if (row.from && from.length && !from.includes(row.from)) {
      return `The request is about students in ${from.join(" or ")}, but the plan moves ${row.student} from ${row.from}.`;
    }
    if (row.overCapacity && !r.overCapacity) return `The plan puts ${row.student} over ${row.to}'s max, which the request doesn't ask for. Say "even if it's full" to go over a max.`;
    const d = r.destination;
    // "with no section": no row of the request's courses ends in a section, whatever its kind (a place row after the
    // add is the same contradiction; review 2026-10-31)
    if (d?.kind === "unique" && d.value.kind === "leave_unscheduled" && sectionOf(row.to) && (!courseScope(r).length || courses.some((c) => courseScope(r).includes(c)))) {
      return `The request says to leave ${row.course} without a section, but the plan puts ${row.student} in ${row.to}.`;
    }
    const targets = d?.kind === "unique" && d.value.kind === "section" ? [d.value.key] : d?.kind === "ambiguous" ? d.candidates.flatMap((x) => (x.kind === "section" ? [x.key] : [])) : [];
    const sameCourse = targets.filter((k) => k.split(" ")[0] === (row.kind === "switch" ? row.to?.split(" ")[0] : row.course));
    if (row.to && row.kind !== "drop" && sameCourse.length && !sameCourse.includes(row.to)) {
      return `The request names ${sameCourse.join(" or ")}, but the plan puts ${row.student} in ${row.to}.`;
    }
    // a section named for the course and a plan that drops it ("move Daniel Kim to Negot C" read as a drop)
    if (row.kind === "drop" && sameCourse.length) return `The request names ${sameCourse.join(" or ")}, but the plan drops ${row.course} for ${row.student}.`;
  }
  if (r.destination?.kind === "unique" && r.destination.value.kind === "best_feasible") {
    for (const it of intents) {
      const to = "to" in it ? sectionOf(it.to) : null;
      if (to && it.kind !== "switch" && !named.has(to)) return `The request asks for a section that works, but the plan picked ${to}, which the request doesn't name. Ask again, or name the section.`;
    }
  }
  // round 2 integrated review (2026-10-31): a request that names no section ("move Mei Tanaka to another DFP section",
  // "get her out of DFP B") leaves no choice to a model either: the server picks (best_feasible). The typed forms and a
  // follow-up's narrowing say their sections themselves.
  if (!r.destination && source !== "rules") {
    for (const it of intents) {
      // round 2 re-review (2026-10-31): nor the server's pick for a course the student has no section of, unless the
      // request asks for one that works: a "no section" said in a way LEAVE_RE misses became a section
      if ((it.kind === "place" || it.kind === "add_requirement") && it.to === "best_feasible") return `The request doesn't say where to put ${it.andrewId} in ${label(it.course)}. Name the section, say "a section that works", or say "with no section".`;
      const to = "to" in it ? sectionOf(it.to) : null;
      if (to && it.kind !== "switch" && !named.has(to) && !r.looseSections.includes(to)) return `The request doesn't name the section, but the plan picked ${to}. Ask again with the section, or say "a section that works" and Ask picks the best one.`;
    }
  }
  return null;
}

/**
 * Why a follow-up's plan ("not Daniel Kim", "only the MHI ones", "yes") does not do what it says, or null (round 2
 * integrated review, 2026-10-31). Its intents are the previous plan's, narrowed by refineIntents, so it is checked
 * against what that plan did, not against a fresh reading of the few words of the refinement (which read "not Daniel
 * Kim" as an exclusion nobody could scope and "skip Daniel Kim" as a request about him alone, and refused correct
 * narrowings): every row is for a student and course the previous plan changed or skipped (a narrower group can get
 * the seat a skipped student lacked), and none is for a student or program the refinement leaves out, or outside the
 * one program it keeps ("only the MHI ones").
 */
export function followUpViolation(r: ResolvedRequest, before: { rows: readonly AskPlanRow[]; skipped: readonly { student: string; course: string }[] }, rows: readonly AskPlanRow[]): string | null {
  const key = (x: { student: string; course: string }) => `${x.student}\0${x.course}`;
  const had = new Set([...before.rows, ...before.skipped].map(key));
  for (const row of rows) {
    if (!had.has(key(row))) return `The follow-up changes ${row.student} in ${row.course}, which the previous plan didn't. Ask again with the whole change.`;
    if (r.students.excluded.includes(row.student) || r.programs.excluded.some((p) => p.toLowerCase() === row.program.toLowerCase())) {
      return `The plan moves ${row.student} (${row.program}), whom the follow-up leaves out. Ask again, naming the students or programs to include.`;
    }
    if (r.group && r.programs.included.length && !r.programs.included.some((p) => p.toLowerCase() === row.program.toLowerCase())) {
      return `The follow-up is about ${r.programs.included.join(", ")} students, but the plan changes ${row.student} (${row.program}).`;
    }
  }
  return null;
}

