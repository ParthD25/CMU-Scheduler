// Ask across terms (past years on file, plan C): pure, shared by the Ask route and node:test. It turns the term words a
// request types ("Fall 2025", "2025 Fall", "fall of 2025", a term's own name, "last fall", "last year", "two years ago",
// "the previous term", "this term") into the terms on file, says plainly when a term is not on file, and answers the
// questions that reach past the term on screen from each term's own scoped view: how many students of a program took a
// course (per section), the same data answers advisor-ask.ts gives but worded for that term, and a comparison of two
// terms as labelled lines where every number names its term. It never changes anything: changes stay on the term on
// screen (OTHER_TERM_READ_ONLY). Nothing here reads the database; the route loads each term's head state and passes
// the views in.
import { answerFromData, CONFLICT_RE, normalize, withCourseCodes, type AskScope, type GroupLoad, type Unread } from "./advisor-ask";
import { scopedView, type ScopedSection, type ScopedView } from "./advisor-scope";
import { askContextLines } from "./assistant-ask";
import { hardConflicts } from "./final-check";
import { sectionGroupLoads } from "./over-max";
import type { AdvisorAskResult, Assignment, Dataset, TermRef, Unplaced } from "./types";

export type { TermRef } from "./types";

/** A term with its scoped view (the staff view: every program and every section of the term). */
export interface TermView {
  term: TermRef;
  view: ScopedView;
  /** Round 8.1: every section's load counted the way the Dashboard counts it (over-max.ts sectionGroupLoads: sections
   *  sharing a room and time add up against the max), so "full" in a named term counts shared rooms as the term on
   *  screen does. Missing on a view built by hand (the per-section loads are used). */
  groupLoads?: ReadonlyMap<string, GroupLoad>;
  /** Round 8.1: the number of the run the view comes from (the term's head run), so a refusal names it. */
  run?: number;
}

/** Every program the term knows: the programs of the files plus any a student row names. */
export const programsOfDataset = (ds: Dataset): string[] => [...new Set([...ds.programs.map((p) => p.name), ...ds.students.map((s) => s.program)])];

/**
 * One term's staff view, the same for the term on screen and a term a question names: every program, every section of
 * the term (a section no program lists can still be over its max, round 8.1), the loads the Dashboard counts, and the
 * number of the run it comes from when given.
 */
export function staffTermView(term: TermRef, ds: Dataset, assignments: readonly Assignment[], unplaced: readonly Unplaced[], run?: number): TermView {
  return {
    term,
    view: scopedView(ds, assignments, unplaced, programsOfDataset(ds), { allSections: true }),
    groupLoads: sectionGroupLoads(ds.sections, assignments, ds.recordsMax), // the marker: Ask's event count reads the typed max (PR #131 review, Codex)
    ...(run !== undefined ? { run } : {}),
  };
}

export interface TermMention {
  term: TermRef;
  /** The words that named it, as typed ("last fall", "Fall 2025"). */
  text: string;
  /** Where in the request, so the first two mentions are the first two typed. */
  at: number;
}

export interface TermsInRequest {
  /** The terms the request names, in the order typed, each once, at most two (the term on screen included). */
  mentions: TermMention[];
  /** The mentioned terms that are not the term on screen. */
  others: TermRef[];
  /** The term on screen is named ("this term", its name, its season and year). */
  current: boolean;
  /** A term the request names that is not on file ("Fall 2019"), or null. */
  unknown: string | null;
  /** A term word that fits more than one term on file ("Fall 2027" with two Fall 2027 terms; "last fall" when two
   *  terms share that season and year; one name in two workspaces), or null. Never a mention: the route asks which
   *  one before it reads anything (issue #120). */
  ambiguous: { text: string; terms: TermRef[] } | null;
  /** The request compares terms: vs / versus / compared to / against / difference between, or two terms named. */
  comparison: boolean;
}

/** Newest first: by year, then Fall before Summer before Spring, then by name. */
const SEASON_RANK: Record<string, number> = { Spring: 0, Summer: 1, Fall: 2 };
export const termOrder = (a: TermRef, b: TermRef): number =>
  b.year - a.year || (SEASON_RANK[b.season] ?? -1) - (SEASON_RANK[a.season] ?? -1) || a.name.localeCompare(b.name);

export const OTHER_TERM_READ_ONLY = (current: string, other: string | TermRef): string => {
  const name = typeof other === "string" ? other : other.name;
  const status = typeof other === "string" ? "final" : other.status;
  const state = status === "final" || status === "archived" ? `is ${status}` : "is read-only from here; open it to change it";
  return `Changes are made on the term on screen (${current}); ${name} ${state}.`;
};

const MAX_LISTED = 8;
/** "Fall 2019 isn't on file. Terms on file: Fall 2027 (open), Fall 2026 (open), Spring 2026 (final)." */
export function termNotOnFile(word: string, terms: readonly TermRef[]): string {
  const live = terms.filter((t) => t.status !== "deleted").sort(termOrder);
  const listed = live.slice(0, MAX_LISTED).map((t) => `${t.name} (${t.status})`);
  const more = live.length > MAX_LISTED ? ", …" : "";
  const head = `${word.charAt(0).toUpperCase()}${word.slice(1)} isn't on file.`;
  return listed.length ? `${head} Terms on file: ${listed.join(", ")}${more}.` : `${head} No term is on file.`;
}

/** '"Fall 2027" fits 2 terms: Fall 2027 (Adelaide) (open), Fall 2027 (Pittsburgh) (open). Say which one …' (#120;
 *  the terms in termOrder: newest first, then by name). */
export function termChoice(text: string, terms: readonly TermRef[]): string {
  const listed = [...terms].sort(termOrder).map((t) => `${t.name} (${t.status})`);
  return `"${text}" fits ${terms.length} terms: ${listed.join(", ")}. Say which one by its full name, or "this term" for the one on screen.`;
}

const SEASON_WORD = "(fall|spring|summer)";
/** "Fall 2025", "fall of 2025", "2025 Fall". */
const EXPLICIT_RE = new RegExp(`\\b(?:${SEASON_WORD}\\s+(?:of\\s+)?(\\d{4})|(\\d{4})\\s+${SEASON_WORD})\\b`, "gi");
/** "this term", "this year", "this semester", "the current term", "current year". */
const THIS_RE = /\b(?:this|the\s+current|the\s+present|current)\s+(?:term|year|semester)\b/gi;
/** "last fall", "this spring", "the previous summer". */
const SEASON_REL_RE = new RegExp(`\\b(last|this|the\\s+previous|previous|the\\s+last)\\s+${SEASON_WORD}\\b`, "gi");
/** "last year", "a year ago", "two years ago", "3 years ago". */
const YEARS_AGO_RE = /\b(?:last\s+year|(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})\s+years?\s+(?:ago|back))\b/gi;
/** "the previous term", "prior semester", "last term", "the term before (this one)". */
const PREVIOUS_RE = /\b(?:(?:the\s+)?(?:previous|prior|last|preceding)\s+(?:term|semester)|the\s+(?:term|semester)\s+before(?:\s+(?:this|that)(?:\s+one)?)?)\b/gi;
const COMPARE_RE = /\b(?:compar(?:e|es|ed|ing)|comparison|versus|vs\b\.?|against|differences?\s+(?:between|from|with|to)|differ(?:s|ent)?\s+from)/i;
const COURSE_RE = /\b(\d{2})\s*-?\s*(\d{3})\b/;
const NUMBER_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const titleSeason = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1).toLowerCase()}`;
/** A date at the end of a term's name: "(2026-08-25)", "- 8/25/2026", "Aug 25, 2026", however it is joined on. */
const DATE_SUFFIX_RE = /[\s,;:\-–—(\[]*(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/.]\d{1,2}[/.]\d{2,4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?)[)\]]?\s*$/i;

/** The spellings a term's name is found by (round 8, QA A5): the whole name, the name without a trailing date, and
 *  every prefix of two or more words of either ("Fall 2026 cohort (2026-08-25)" → also "Fall 2026 cohort", "Fall 2026").
 *  One word alone is never enough (it would catch "fall" in a sentence). */
export function nameForms(name: string): string[] {
  const whole = name.trim().replace(/\s+/g, " ");
  if (whole.length < 2) return [];
  const out = new Set<string>([whole]);
  const noDate = whole.replace(DATE_SUFFIX_RE, "").trim();
  if (noDate.length >= 2 && noDate !== whole) out.add(noDate);
  // prefixes of the name without its date (a prefix never ends in a joiner such as "-")
  const w = noDate.split(" ");
  for (let n = 2; n < w.length; n++) if (/[\p{L}\p{N}]/u.test(w[n - 1])) out.add(w.slice(0, n).join(" "));
  return [...out].filter((f) => f.length >= 2);
}

/** A span of the request that names a term (or a season and year not on file), before overlaps are settled. */
interface Candidate {
  start: number;
  end: number;
  /** Explicit season + year first, then a term's own name, then a relative word (the tie-break for equal spans). */
  rank: 0 | 1 | 2;
  term: TermRef | null;
  /** issue #120: the tied terms a word fits equally (the route asks which; a span that is exactly one of their
   *  names resolves to it) */
  ambiguous: TermRef[] | null;
  unknown: string | null;
  text: string;
}

/** One term, the tied ones (same season and year, so neither is "newer"), or null (issue #120). The tie is never
 *  broken by name order or by the term on screen: "this term" and the full name already say which. */
type Pick = TermRef | TermRef[] | null;
const pickOne = (hits: readonly TermRef[]): Pick => {
  if (!hits.length) return null;
  const s = [...hits].sort(termOrder);
  const top = s.filter((t) => t.year === s[0].year && t.season === s[0].season);
  return top.length === 1 ? top[0] : top;
};
const sameTerm = (a: TermRef, b: TermRef) => a.year === b.year && a.season === b.season;

/** The term(s) on file for a season and year. */
const bySeasonYear = (terms: readonly TermRef[], season: string, year: number): Pick =>
  pickOne(terms.filter((t) => t.season.toLowerCase() === season.toLowerCase() && t.year === year));

/** The newest term of a season older than the term on screen ("last fall"); "this fall" is the term on screen when its
 *  season matches, else the newest older one. A twin of the term on screen (same season and year) is not "older". */
function seasonBefore(terms: readonly TermRef[], current: TermRef, season: string, includeCurrent: boolean): Pick {
  if (includeCurrent && current.season.toLowerCase() === season.toLowerCase()) return current;
  return pickOne(terms.filter((t) => t.season.toLowerCase() === season.toLowerCase() && !sameTerm(t, current) && termOrder(t, current) > 0));
}

/** The term `n` years before the term on screen: the same season when it is on file, else the newest of that year. */
function yearsAgo(terms: readonly TermRef[], current: TermRef, n: number): Pick {
  const year = current.year - n;
  return pickOne(terms.filter((t) => t.year === year && t.season === current.season)) ?? pickOne(terms.filter((t) => t.year === year));
}

/** The term right before the term on screen, newest first (never its twin). */
const previousTerm = (terms: readonly TermRef[], current: TermRef): Pick => pickOne(terms.filter((t) => !sameTerm(t, current) && termOrder(t, current) > 0));

/**
 * The terms a request names, resolved against the terms on file (deleted ones never count) and the term on screen.
 * Precedence: an explicit season and year ("Fall 2025", "2025 Fall", "fall of 2025"), a term's own name as whole
 * words ("Fall 2027 (Pittsburgh)", longest first), then the relative words ("this term", "last fall", "last year",
 * "two years ago", "the previous term"); when spans overlap the longest wins, then that order. At most two mentions,
 * the first two typed, each term once. A season and year no term has is `unknown` ("Fall 2019") and never a mention.
 */
export function termsInRequest(request: string, terms: readonly TermRef[], current: TermRef): TermsInRequest {
  const text = normalize(request);
  const live = terms.filter((t) => t.status !== "deleted");
  const found: Candidate[] = [];
  const add = (m: RegExpMatchArray, rank: Candidate["rank"], pick: Pick, unknown: string | null = null) => {
    const start = m.index ?? 0;
    const tie = Array.isArray(pick);
    found.push({ start, end: start + m[0].length, rank, term: tie ? null : pick, ambiguous: tie ? pick : null, unknown: pick ? null : unknown, text: m[0] });
  };

  for (const m of text.matchAll(EXPLICIT_RE)) {
    const season = titleSeason(m[1] ?? m[4]);
    const year = Number(m[2] ?? m[3]);
    add(m, 0, bySeasonYear(live, season, year), `${season} ${year}`);
  }
  // a term's own name, the name without a date suffix, and any prefix of two or more words (round 8, QA A5: "Fall
  // 2026 cohort" finds "Fall 2026 cohort (2026-08-25)"); longest first, so the overlap rule keeps the fullest match.
  // Issue #120: one candidate per spelling, with every term spelled that way (two terms sharing a prefix, or one
  // name in two workspaces), so a tie is asked about instead of the first-listed term winning.
  const byForm = new Map<string, TermRef[]>();
  for (const t of new Map([...live, current].map((t) => [t.id, t])).values())
    for (const form of nameForms(t.name)) byForm.set(form, [...(byForm.get(form) ?? []), live.find((x) => x.id === t.id) ?? t]);
  for (const [form, ts] of [...byForm].sort((a, b) => b[0].length - a[0].length || a[0].localeCompare(b[0]))) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(form)}(?![\\p{L}\\p{N}])`, "giu");
    for (const m of text.matchAll(re)) add(m, 1, ts.length === 1 ? ts[0] : ts);
  }
  for (const m of text.matchAll(THIS_RE)) add(m, 2, current);
  for (const m of text.matchAll(SEASON_REL_RE)) {
    const season = titleSeason(m[2]);
    add(m, 2, seasonBefore(live, current, season, /^this$/i.test(m[1])), `${/^this$/i.test(m[1]) ? "this" : "last"} ${season.toLowerCase()}`);
  }
  for (const m of text.matchAll(YEARS_AGO_RE)) {
    const n = m[1] === undefined ? 1 : (NUMBER_WORDS[m[1].toLowerCase()] ?? Number(m[1]));
    add(m, 2, Number.isFinite(n) && n > 0 ? yearsAgo(live, current, n) : null, `${current.season} ${current.year - n}`);
  }
  for (const m of text.matchAll(PREVIOUS_RE)) add(m, 2, previousTerm(live, current), `the term before ${current.name}`);

  // overlaps: the longest span wins, then explicit > name > relative, then the earlier one
  const accepted: Candidate[] = [];
  for (const c of [...found].sort((a, b) => b.end - b.start - (a.end - a.start) || a.rank - b.rank || a.start - b.start)) {
    if (accepted.every((x) => c.end <= x.start || c.start >= x.end)) accepted.push(c);
  }
  accepted.sort((a, b) => a.start - b.start);

  const mentions: TermMention[] = [];
  let unknown: string | null = null;
  let ambiguous: TermsInRequest["ambiguous"] = null;
  const spelled = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  for (const c of accepted) {
    // issue #120: a span that is exactly one tied term's full name (or its name without a trailing date, round 8 A5)
    // is that term ("Fall 2026" beside "Fall 2026 test" stays reachable); a shared prefix, or one name in two
    // workspaces, is asked about
    const exact = c.ambiguous?.filter((t) => [t.name, t.name.replace(DATE_SUFFIX_RE, "")].some((n) => spelled(n) === spelled(c.text)));
    const term = c.term ?? (exact?.length === 1 ? exact[0] : null);
    if (term) {
      if (!mentions.some((x) => x.term.id === term.id)) mentions.push({ term, text: c.text, at: c.start });
    } else if (c.ambiguous && ambiguous === null) ambiguous = { text: c.text, terms: c.ambiguous };
    else if (c.unknown && unknown === null) unknown = c.unknown;
  }
  const first = mentions.slice(0, 2);
  return {
    mentions: first,
    others: first.filter((m) => m.term.id !== current.id).map((m) => m.term),
    current: first.some((m) => m.term.id === current.id),
    unknown,
    ambiguous,
    comparison: COMPARE_RE.test(text) || first.length >= 2,
  };
}

// ---------- answers over one or two terms' scoped views ----------

function result(answer: string, opts: Partial<AdvisorAskResult> = {}): AdvisorAskResult & { handled: boolean } {
  return { answer, refused: false, citations: [], source: "data", handled: true, ...opts };
}
/** Round 9: what a count could not read (a word that is no program, a course or section not on file): no count, so
 *  the routes never put the plain "does not record" answer in its place (advisor-ask.ts Unread). */
const unreadResult = (answer: string): AdvisorAskResult & { handled: boolean } & Unread => ({ ...result(answer), unread: true });

/** Every program the view knows: the programs of the files plus any a student row names. */
export const programsOf = (view: ScopedView): string[] => [...new Set([...view.programs.map((p) => p.name), ...view.students.map((s) => s.program)])];

const conflictsOf = (view: ScopedView) => hardConflicts({ sections: view.sections } as unknown as Dataset, view.assignments).length;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "how many (<program>) students (took|take|taking|had|were in|are in|enrolled in|…) <course>( <section>)?" */
const COUNT_RE =
  /\bhow\s+many\s+(?:of\s+(?:the|our|my)\s+)?(?:([A-Za-z][A-Za-z0-9._-]*)\s+)?students?\s+(?:(?:are|were|is|was|got)\s+)?(?:took|take|takes|taking|had|have|has|in|into|enrolled\s+in|placed\s+in|sit(?:ting)?\s+in|sat\s+in|ended\s+up\s+in|signed\s+up\s+for)\s+(?:the\s+)?(?:course\s+)?(\d{2})\s*-?\s*(\d{3})(?:\s+([A-Z]\d{0,2}|[A-Za-z]\d{1,2}))?\b/i;
/** The same count without "students" (2026-10-30, the short form CLIENT_GUIDE uses): "how many took 95-703", "how many
 *  MISM took 95-703 A", "how many people enrolled in 95-703". Only verbs a person does, so "how many sections in 95-703"
 *  or "how many seats has 95-703" is never read as a count of students. */
const COUNT_SHORT_RE =
  /\bhow\s+many\s+(?:of\s+(?:the|our|my)\s+)?(?:([A-Za-z][A-Za-z0-9._-]*)\s+)?(?:(?:are|were|is|was|got)\s+)?(?:took|take|takes|taking|enrolled\s+in|placed\s+in|signed\s+up\s+for|registered\s+(?:in|for))\s+(?:the\s+)?(?:course\s+)?(\d{2})\s*-?\s*(\d{3})(?:\s+([A-Z]\d{0,2}|[A-Za-z]\d{1,2}))?\b/i;
/** "how many BIDA students still need a seat in 95-891", "how many students are waiting on 95-891" (2026-10-30, found
 *  by app-level scoring: this got 95-891's seat counts, which answer another question); round 2: "how many ppl still
 *  need python" too (people, ppl, folks). */
const NEED_RE =
  /\bhow\s+many\s+(?:of\s+(?:the|our|my)\s+)?(?:([A-Za-z][A-Za-z0-9._-]*)\s+)?(?:students?|people|ppl|folks)\s+(?:are\s+|is\s+)?(?:still\s+)?(?:need|needs|needing|waiting\s+(?:for|on)|missing|lacking|without|(?:do|does)\s+not\s+have|(?:don'?t|doesn'?t)\s+have)\s+(?:(?:a|any)\s+(?:seat|section|spot|place)\s+(?:in|of|for)\s+)?(?:the\s+)?(?:course\s+)?(\d{2})\s*-?\s*(\d{3})\b/i;
/** At most this many IDs in a count's answer; the rest are counted. */
const IDS_SHOWN = 40;
const idList = (ids: string[]) => {
  const sorted = [...ids].sort();
  return sorted.slice(0, IDS_SHOWN).join(", ") + (sorted.length > IDS_SHOWN ? ` and ${sorted.length - IDS_SHOWN} more` : "");
};

/** The students (of one program, or every program) still unplaced in a course, by ID. */
function stillNeedCount(m: RegExpExecArray, tv: TermView): AdvisorAskResult & { handled: boolean } & Unread {
  const { term, view } = tv;
  const course = `${m[2]}-${m[3]}`;
  const programs = programsOf(view);
  const word = m[1];
  const program = word ? (programs.find((p) => (p.length <= 2 ? p === word : p.toLowerCase() === word.toLowerCase())) ?? null) : null;
  if (word && !program && !FILLER.has(word.toLowerCase())) return unreadResult(`${word} is not a program in ${term.name}. Programs on file there: ${programs.join(", ") || "none"}.`);
  const known = view.sections.some((s) => s.course === course) || view.unplaced.some((u) => u[1] === course);
  if (!known) return unreadResult(`${course} is not a course in ${term.name}.`);
  const programOf = new Map(view.students.map((s) => [s.andrewId, s.program]));
  const ids = [...new Set(view.unplaced.filter((u) => u[1] === course && (!program || programOf.get(u[0]) === program)).map((u) => u[0]))];
  const who = plural(ids.length, program ? `${program} student` : "student");
  return result(`${term.name} · ${course}: ${who} still ${ids.length === 1 ? "needs" : "need"} a seat${ids.length ? `: ${idList(ids)}` : ""}`, {
    citations: view.sections.filter((s) => s.course === course).map((s) => s.key),
  });
}

/** Ordinary words before "students" that name no program: "how many more students took 95-703" is every program. */
const FILLER = new Set(["more", "fewer", "total", "other", "new", "such", "these", "those", "different", "distinct", "unique", "individual", "actual", "remaining", "additional", "the", "our", "my", "all", "many", "returning", "first", "incoming"]);

/**
 * "how many MISM students took 95-703", "how many students are in 95-703 B", "how many bida students enrolled in
 * 95-703 in Fall 2025": the count of students (of one program, or of every program with a breakdown) placed in a course
 * or one of its sections, per section with the seats taken in all. The program word is matched against the view's
 * programs (a two-letter code exactly, longer ones in any case); a word that is no program of the term is said so,
 * except an ordinary word before "students" ("more", "total"), which means every program. Null when the request is
 * not this question; the caller then tries the other data answers.
 */
export function courseProgramCount(request: string, tv: TermView, alsoNames: readonly ScopedSection[] = []): (AdvisorAskResult & { handled: boolean } & Unread) | null {
  // round 2 (2026-10-31): a course said in words reads as its number ("how many MSRM students are in ODI?"); one it
  // can't tell apart or doesn't have is answerFromData's to say (the same reader, the same words)
  const coded = withCourseCodes(normalize(request), tv.view, { ...scopeForTerm(tv), alsoNames });
  if (coded.answer) return null;
  const q = normalize(coded.text);
  // a clash question is answerFromData's ("how many students in Negot B have a clash?" is not the roster's count)
  if (CONFLICT_RE.test(q.toLowerCase())) return null;
  // two sections ("ODI C and ODI B") or two courses ("DB but not ML") are answerFromData's too, each read; this count
  // reads one (review 2026-10-31: it answered the first alone)
  if (new Set([...q.matchAll(/\b(\d{2})\s*-?\s*(\d{3})\b/g)].map((x) => `${x[1]}-${x[2]}`)).size > 1 || [...q.matchAll(/\b\d{2}-\d{3}\s+[A-Za-z]\d{0,2}\b/g)].length > 1) return null;
  const need = NEED_RE.exec(q);
  if (need) return stillNeedCount(need, tv);
  const long = COUNT_RE.exec(q);
  const m = long ?? COUNT_SHORT_RE.exec(q);
  if (!m) return null;
  const { term, view } = tv;
  const word = m[1];
  const course = `${m[2]}-${m[3]}`;
  const section = m[4] ? `${course} ${m[4].toUpperCase()}` : null;
  const programs = programsOf(view);
  let program: string | null = null;
  if (word) {
    program = programs.find((p) => (p.length <= 2 ? p === word : p.toLowerCase() === word.toLowerCase())) ?? null;
    // the short form ("how many usually took 95-703") has no "students" to anchor the word: only a program name counts
    if (!program && long && !FILLER.has(word.toLowerCase())) {
      return unreadResult(`${word} is not a program in ${term.name}. Programs on file there: ${programs.join(", ") || "none"}.`);
    }
  }
  const secs = view.sections.filter((s) => s.course === course).sort((a, b) => a.key.localeCompare(b.key));
  if (!secs.length) return unreadResult(`${course} is not a course in ${term.name}.`);
  if (section && !secs.some((s) => s.key === section)) return unreadResult(`${section} is not a section in ${term.name}. Its sections: ${secs.map((s) => s.key).join(", ")}.`);
  const programOf = new Map(view.students.map((s) => [s.andrewId, s.program]));
  const counted = (id: string) => (program ? programOf.get(id) === program : true);
  const rows = view.assignments.filter((a) => a[1] === course && (!section || a[2] === section) && counted(a[0]));
  const who = new Set(rows.map((a) => a[0]));
  const open = view.unplaced.filter((u) => u[1] === course && counted(u[0]));
  const shown = section ? secs.filter((s) => s.key === section) : secs;
  const lines: string[] = [];
  for (const sec of shown) {
    const inSec = rows.filter((a) => a[2] === sec.key);
    if (program) {
      lines.push(`${sec.key}: ${inSec.length} ${program}${sec.load !== inSec.length ? ` (${sec.load} seats taken in all)` : ""}`);
    } else {
      const by = new Map<string, number>();
      for (const a of inSec) {
        const p = programOf.get(a[0]) ?? "other";
        by.set(p, (by.get(p) ?? 0) + 1);
      }
      const parts = [...by].sort((a, b) => a[0].localeCompare(b[0])).map(([p, n]) => `${p} ${n}`);
      lines.push(`${sec.key}: ${sec.load} seats taken${parts.length ? ` · ${parts.join(", ")}` : ""}`);
    }
  }
  let head: string;
  if (program) {
    // "how many BIDA students in 95-703 B" (2026-10-30, app-level scoring): one program in one section is a short list,
    // so it names them, not only the count
    head = `${term.name} · ${section ?? course}: ${plural(who.size, `${program} student`)}${section && who.size ? `: ${idList([...who])}` : ""}`;
  } else {
    const by = new Map<string, number>();
    for (const id of who) {
      const p = programOf.get(id) ?? "other";
      by.set(p, (by.get(p) ?? 0) + 1);
    }
    const parts = [...by].sort((a, b) => a[0].localeCompare(b[0])).map(([p, n]) => `${p} ${n}`);
    head = `${term.name} · ${section ?? course}: ${plural(who.size, "student")}${parts.length ? ` (${parts.join(", ")})` : ""}`;
  }
  if (open.length) head += ` · ${open.length} unplaced`;
  return result(`${head}\n${lines.join("\n")}`, { citations: shown.map((s) => s.key) });
}

const perProgram = (view: ScopedView) => {
  const by = new Map<string, number>();
  for (const s of view.students) by.set(s.program, (by.get(s.program) ?? 0) + 1);
  for (const p of view.missingPrograms) if (!by.has(p)) by.set(p, 0);
  return [...by].sort((a, b) => a[0].localeCompare(b[0])).map(([p, n]) => `${p} ${n}`).join(", ") || "none";
};
const courseLoads = (view: ScopedView, course: string) => {
  const secs = view.sections.filter((s) => s.course === course).sort((a, b) => a.key.localeCompare(b.key));
  if (!secs.length) return "not offered";
  return secs.map((s) => `${s.section} ${s.load}${s.capacity ? ` / ${s.capacity}` : ""}`).join(", ");
};

/**
 * Two terms side by side as labelled lines; every number names its term, so nothing is mixed: students per program,
 * placements, unplaced requests, time conflicts (hardConflicts over each view's own sections), and, when the request
 * names a course, its sections' seats taken / max in each term.
 */
export function compareTerms(a: TermView, b: TermView, course?: string | null): AdvisorAskResult & { handled: boolean } {
  const pair = (f: (tv: TermView) => string) => `${a.term.name} — ${f(a)} · ${b.term.name} — ${f(b)}`;
  const lines = [
    `${a.term.name} (${a.term.status}) compared with ${b.term.name} (${b.term.status})`,
    `Students per program: ${pair((tv) => perProgram(tv.view))}`,
    `Placements: ${pair((tv) => String(tv.view.assignments.length))}`,
    `Unplaced: ${pair((tv) => String(tv.view.unplaced.length))}`,
    `Time conflicts: ${pair((tv) => String(conflictsOf(tv.view)))}`,
  ];
  const citations = [...new Set([...programsOf(a.view), ...programsOf(b.view)])].map((p) => `program ${p}`);
  if (course) {
    lines.push(`${course} seats taken / max: ${pair((tv) => courseLoads(tv.view, course))}`);
    for (const tv of [a, b]) for (const s of tv.view.sections) if (s.course === course && !citations.includes(s.key)) citations.push(s.key);
  }
  return result(lines.join("\n"), { citations });
}

/** The scope answerFromData reads for another term: every program of that term, worded "in <term>", with the term's
 *  shared-room loads when the view carries them (staffTermView), so its "full" answer counts as the Dashboard does. */
export function scopeForTerm(tv: TermView): AskScope {
  const programs = programsOf(tv.view);
  // staff only (the advisor answers never cross terms): the words never say "your students"
  return {
    programs,
    termName: tv.term.name,
    season: tv.term.season,
    year: tv.term.year,
    allPrograms: programs,
    termLabel: `in ${tv.term.name}`,
    staff: true,
    ...(tv.groupLoads ? { groupLoads: tv.groupLoads } : {}),
    ...(tv.run !== undefined ? { runNumber: tv.run } : {}),
  };
}

/**
 * A question that names other terms, answered from their views: a comparison (the two terms as typed, or the term on
 * screen against the one named) → compareTerms; one other term → courseProgramCount, then the same data answers the
 * term on screen gets, worded for that term; anything else is not handled (the caller may ask the model with each
 * term's context lines). `others` are the views of `mention.others`, in that order.
 */
export function answerAcrossTerms(request: string, current: TermView, others: readonly TermView[], mention: TermsInRequest): AdvisorAskResult & { handled: boolean } {
  const viewOf = (id: string) => (id === current.term.id ? current : others.find((tv) => tv.term.id === id));
  const named = mention.mentions.map((m) => viewOf(m.term.id)).filter((tv): tv is TermView => !!tv);
  if (mention.comparison && named.length) {
    const [a, b] = named.length >= 2 ? [named[0], named[1]] : [current, named[0]];
    if (a.term.id !== b.term.id) {
      const c = COURSE_RE.exec(normalize(request));
      return compareTerms(a, b, c ? `${c[1]}-${c[2]}` : null);
    }
  }
  const other = others.length === 1 ? others[0] : null;
  // round 2: the term on screen's course names read too ("DB in Fall 2025", when Fall 2025's files carry none)
  if (other) return courseProgramCount(request, other, current.view.sections) ?? answerFromData(request, other.view, { ...scopeForTerm(other), alsoNames: current.view.sections });
  return { ...result("I can answer about one other term at a time, or compare two terms."), handled: false };
}

/** The staff Ask's context lines for one term (assistant-ask.ts askContextLines), each prefixed with the term's name
 *  so the model can say which term a number belongs to. */
export function termContextLines(tv: TermView): string {
  const { term, view } = tv;
  const programs = programsOf(view).map((name) => {
    const ids = new Set(view.students.filter((s) => s.program === name).map((s) => s.andrewId));
    const rows = view.unplaced.filter((u) => ids.has(u[0]));
    const open = new Set(rows.map((u) => u[0]));
    return { name, students: ids.size, placed: ids.size - open.size, unplaced: rows.length };
  });
  const programOf = new Map(view.students.map((s) => [s.andrewId, s.program]));
  const unplaced = view.unplaced.map((u) => ({ course: u[1], reason: u[2], program: programOf.get(u[0]) ?? "other" }));
  return askContextLines({ programs, conflicts: conflictsOf(view), unplaced })
    .split("\n")
    .map((line) => `${term.name} · ${line}`)
    .join("\n");
}

