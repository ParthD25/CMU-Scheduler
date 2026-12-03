// Shrink Ask context so a 666-student term stays well under the token cap.

import type { AssistantCatalog } from "./assistant-plan";
import type { Assignment, Unplaced } from "./types";

const COURSE_RE = /\b(\d{2})\s*-?\s*(\d{3})\b/g;
const SECTION_RE = /\b(\d{2})\s*-?\s*(\d{3})\s+([A-Za-z]\d{0,2})\b/g;
const TOKEN_RE = /[A-Za-z][A-Za-z0-9._-]{1,20}/g;
const ASK_STOP = new Set([
  "move",
  "place",
  "drop",
  "swap",
  "lock",
  "all",
  "the",
  "to",
  "into",
  "from",
  "and",
  "or",
  "a",
  "an",
  "of",
  "in",
  "for",
  "with",
  "who",
  "how",
  "many",
  "still",
  "need",
  "needs",
  "needing",
  "students",
  "student",
  "section",
  "sections",
  "course",
  "another",
  "override",
  "this",
  "term",
  "preview",
  "apply",
]);

/** Words a course title shares with too many others to name one ("Intro to …", "… Management"). */
const TITLE_STOP = new Set(["intro", "introduction", "and", "for", "the", "with", "into", "from", "advanced", "applied", "principles", "foundations", "topics", "special", "management", "analysis", "analytics", "data", "systems", "section", "course"]);

/** Request words that are never a course's nickname (days, times, pronouns, the verbs of a change). */
const NOT_A_COURSE = new Set(["get", "got", "give", "gave", "did", "does", "done", "not", "few", "want", "wanted", "change", "changes", "changed", "current", "currently", "building", "noon", "moves", "moved", "make", "help", "keep", "new", "old", "next", "last", "first", "second", "later", "earlier", "better", "best", "open", "room", "seat", "spot", "work", "plan", "schedule", "day", "days", "please", "pls", "thanks", "sure", "also", "only", "just", "some", "each", "every", "everyone", "anyone", "whoever", "what", "which", "where", "when", "why", "there", "here", "now", "yet", "people", "folks", "kids", "mon", "monday", "tue", "tues", "tuesday", "wed", "wednesday", "thu", "thur", "thurs", "thursday", "fri", "friday", "morning", "mornings", "afternoon", "afternoons", "evening", "evenings", "night", "week", "her", "him", "his", "she", "they", "them", "their", "can", "could", "would", "should", "any", "one", "that", "fits", "works", "class", "put", "take", "off", "back", "over", "instead", "rather", "than", "wants", "full", "even", "limit", "max", "seats", "time", "clash", "conflict"]);

/** A request word names a title word: equal, or a short form of it with the same first two letters whose letters come
 *  in order ("stats" / "statistics", "viz" / "visualization", "acct" / "accounting", "econ" / "economics"). */
function wordMatch(said: string, title: string): boolean {
  if (said === title) return true;
  if (said.length < 3 || said.length >= title.length || !title.startsWith(said.slice(0, 2))) return false;
  let i = 0;
  for (const ch of title) if (ch === said[i]) i++;
  return i === said.length;
}

/** A section as the course resolver reads it (round 2, 2026-10-31): the model catalog's (`short`) and the scoped
 *  view's (advisor-scope.ts, which carries the same cleaned short name) alike. */
export interface NamedSection {
  key: string;
  course: string;
  title?: string;
  short?: string;
  meetings?: readonly { days: string; start: number; end: number; room?: string; roomCapacity?: number }[];
}
type Named = { sections: readonly NamedSection[]; programs: readonly string[] };

/** A course's title words worth matching: 3+ letters, not the generic ones. */
function titleWordsOf(sections: readonly NamedSection[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const s of sections) {
    if (!s.title) continue;
    const set = out.get(s.course) ?? new Set<string>();
    for (const w of s.title.toLowerCase().match(/[a-z]+/g) ?? []) if (w.length >= 3 && !TITLE_STOP.has(w)) set.add(w);
    out.set(s.course, set);
  }
  return out;
}

/** A request word that could name a course: not Ask's own words, days, common verbs, or a program's name. */
const couldNameACourse = (w: string, programs: ReadonlySet<string>) => w.length >= 3 && !TITLE_STOP.has(w) && !ASK_STOP.has(w) && !NOT_A_COURSE.has(w) && !programs.has(w);

/**
 * Where the request says each course's short name (the office's own: "DB", "ML", "Intro Python"; the Master sheet's
 * Students headers, 2026-10-30): [course, start, end]. Any case ("db", "ml"), and any spacing or punctuation between its
 * parts ("data eng" for "Data Eng.", "acct and fin" for "Acct&Fin"), except a short name that is also a common short
 * English word ("PM", "IT", "ART": only as typed) or one letter ("R": only as typed, before class / course / section);
 * "AM" / "PM" never (a time), nor a one-word short name that is one of Ask's own or generic words ("Seminar", "section";
 * review 2026-10-30). A match inside a longer one is dropped ("Python" inside "Intro Python"), and so is a one-word
 * match whose neighbouring word belongs to another course that shares the word ("intro to python" is Intro Python, not
 * Python; "intermediate db" is Inter DB, not DB): that course is named instead.
 */
function shortNameHits(request: string, sections: readonly NamedSection[]): [string, number, number][] {
  const shorts = new Map<string, string>();
  for (const s of sections) if (s.short && !shorts.has(s.course)) shorts.set(s.course, s.short);
  const words = (t: string) => (t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !SMALL_WORDS.has(w));
  const nameWords = new Map<string, string[]>(); // course -> the words of its short name and title, small words left out
  for (const s of sections) nameWords.set(s.course, [...new Set([...(nameWords.get(s.course) ?? []), ...words(`${s.short ?? ""} ${s.title ?? ""}`)])]);
  const said = request.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const near = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));
  const hits: [string, number, number][] = [];
  for (const [course, short] of shorts) {
    const one = !/[\s&/.,-]/.test(short.trim());
    const k = short.toLowerCase();
    if (/^(?:am|pm)$/.test(k)) continue;
    if (one && (GENERIC_SHORT.has(k) || ASK_STOP.has(k) || TITLE_STOP.has(k) || NOT_A_COURSE.has(k))) continue;
    const exact = short.length === 1 || COMMON_SHORT.has(k);
    const pat = short
      .split("&")
      .map((part) => (part.match(/[\p{L}\p{N}]+/gu) ?? []).map(escapeRe).join("[\\s\\p{P}]*"))
      .filter(Boolean)
      .join("[\\s\\p{P}]*(?:and[\\s\\p{P}]*)?"); // "&" is punctuation already: one way to split (no backtracking blow-up)
    if (!pat) continue;
    const tail = short.length === 1 ? "(?=\\s+(?:class|course|section)s?\\b)" : "";
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${pat}(?![\\p{L}\\p{N}])${tail}`, exact ? "gu" : "giu");
    for (const m of request.matchAll(re)) {
      if (one) {
        // the words right before and after it ("intro to python", "intermediate db"), small words skipped
        const at = (request.slice(0, m.index).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).length;
        // (small words such as "for" / "with" never count: "stats for it managers" stays Stats; review 2026-10-30)
        const around = [said[at - 1], said[at - 2], said[at + 1]].filter((w): w is string => !!w && !SMALL_WORDS.has(w));
        // another course that has the word too ("Inter DB"), or shares this course's real title words ("Advanced
        // Relational Database Management" for DB's "Database"), and has the neighbour word ("advanced db")
        const own = (nameWords.get(course) ?? []).filter((x) => x !== k && x.length >= 4 && !TITLE_STOP.has(x));
        const others = [...nameWords].filter(([c, w]) => c !== course && (w.includes(k) || own.some((x) => w.includes(x))) && around.some((a) => w.some((x) => x !== k && !own.includes(x) && x.length >= 3 && near(a, x))));
        if (others.length) {
          for (const [c] of others) hits.push([c, m.index!, m.index! + m[0].length]);
          continue;
        }
      }
      hits.push([course, m.index!, m.index! + m[0].length]);
    }
  }
  return hits.filter(([, a, b]) => !hits.some(([, c, d]) => c <= a && b <= d && d - c > b - a));
}

/** Small words that say nothing about which course: never a neighbour that points to another course. */
const SMALL_WORDS = new Set(["to", "the", "a", "an", "in", "of", "for", "with", "and", "from", "into", "on", "at", "my", "her", "his", "their", "its", "so", "or", "by"]);

/** Words that name no one course on their own ("Seminar" is thirteen of them). */
const GENERIC_SHORT = new Set(["seminar", "lab", "course", "courses", "class", "classes", "section", "sections", "student", "students", "recitation", "workshop", "project", "capstone", "practicum", "intro", "elective", "studio"]);

/** Short English words a short name can collide with ("PM", "IT"): such a short name counts only as typed. */
const COMMON_SHORT = new Set("am pm it or an as at be by do go he if in is me my no of on so to up us we and are art can for has her him his its may new not now one our out put see she the two use was way who why you all any day get how man old own say too end few set ask big far let men run try yes yet act add age ago air arm bad bed bit box boy car cut eat eye fit fly fun hit hot job key kid lay leg lie lot low map mix net oil pay per red sea sit six son sun tax ten top war win".split(" "));

/** A title's initials, the office's own short names ("ODI", "ABA", "GIS"): every word but the small ones. */
const initialsOf = (title: string) =>
  (title.match(/\p{L}+/gu) ?? [])
    .filter((w) => !/^(?:and|of|the|for|in|to|with|a|an|on)$/i.test(w))
    .map((w) => w[0].toLowerCase())
    .join("");

/**
 * One place a request names a course (round 2, 2026-10-31: the one course reader every Ask path shares — the prompt's
 * scope, the per-request schema, the plan check, the ask-back and the schedule's own answers). `courses` are the
 * courses it can mean: one for a number, a short name of one course or a distinctive title word; several for a short
 * name or title word they share ("Stats"), which the caller narrows by the students' own courses or asks about. `by`
 * says how strong it is: a number, a short name or capital initials ("ODI") are what the person typed; a title word
 * ("python", "the databse one") is a guess the caller may drop when the students it is about don't take it.
 */
export interface CourseMention {
  at: number;
  end: number;
  text: string;
  courses: string[];
  by: "number" | "short" | "initials" | "title";
}

export function courseMentions(request: string, catalog: Named): CourseMention[] {
  const out: CourseMention[] = [];
  for (const m of request.matchAll(COURSE_RE)) out.push({ at: m.index!, end: m.index! + m[0].length, text: m[0], courses: [`${m[1]}-${m[2]}`], by: "number" });
  const spans = new Map<string, CourseMention>();
  for (const [course, a, b] of shortNameHits(request, catalog.sections)) {
    const hit = spans.get(`${a}:${b}`) ?? { at: a, end: b, text: request.slice(a, b), courses: [], by: "short" as const };
    if (!hit.courses.includes(course)) hit.courses.push(course);
    spans.set(`${a}:${b}`, hit);
  }
  out.push(...spans.values());
  const initials = new Map<string, string[]>();
  const add = (k: string, course: string) => {
    if (k.length >= 2 && !(initials.get(k) ?? []).includes(course)) initials.set(k, [...(initials.get(k) ?? []), course]);
  };
  for (const s of catalog.sections) {
    if (!s.title) continue;
    const k = initialsOf(s.title);
    // the title's first words too ("ML" for Machine Learning for Problem Solving; 2026-10-31): a short form the office
    // types when the file has no short name; one several titles start with names each of them (asked back)
    for (let n = 2; n <= k.length; n++) add(k.slice(0, n), s.course);
  }
  for (const m of request.matchAll(/\b[A-Z]{2,6}\b/g)) {
    const cs = /^(?:AM|PM)$/.test(m[0]) ? undefined : initials.get(m[0].toLowerCase());
    if (cs) out.push({ at: m.index!, end: m.index! + m[0].length, text: m[0], courses: [...cs], by: "initials" });
  }
  // a one-letter title word typed as a capital ("R" in Programming in R for Analytics; 2026-10-31), never "A" / "I"
  // and never right after a course number or "section" (a section letter)
  const letters = new Map<string, string[]>();
  for (const s of catalog.sections) {
    for (const w of s.title?.match(/(?<![\p{L}\p{N}])[B-HJ-Z](?![\p{L}\p{N}])/gu) ?? []) if (!(letters.get(w) ?? []).includes(s.course)) letters.set(w, [...(letters.get(w) ?? []), s.course]);
  }
  for (const m of request.matchAll(/(?<![\p{L}\p{N}])[B-HJ-Z](?![\p{L}\p{N}&'’])/gu)) {
    const cs = letters.get(m[0]);
    if (cs && !/(?:\d{2}-?\d{3}|section|sec)\s*$/i.test(request.slice(0, m.index))) out.push({ at: m.index!, end: m.index! + 1, text: m[0], courses: [...cs], by: "initials" });
  }
  const titles = titleWordsOf(catalog.sections);
  const programs = new Set(catalog.programs.map((p) => p.toLowerCase()));
  for (const m of request.matchAll(/[A-Za-z]+/g)) {
    const w = m[0].toLowerCase();
    if (!couldNameACourse(w, programs)) continue;
    const hits = [...titles].filter(([, words]) => [...words].some((t) => wordMatch(w, t))).map(([course]) => course);
    if (hits.length) out.push({ at: m.index!, end: m.index! + m[0].length, text: m[0], courses: hits, by: "title" });
  }
  // the longest wins where two overlap ("Python" inside "Intro Python"); title words next to each other are one name
  // when they share a course ("Organizational Design and Implementation", "health systems")
  const kept = out.filter((x) => !out.some((y) => y !== x && y.at <= x.at && x.end <= y.end && y.end - y.at > x.end - x.at)).sort((a, b) => a.at - b.at || b.end - a.end);
  const merged: CourseMention[] = [];
  for (const x of kept) {
    const last = merged[merged.length - 1];
    const both = last && last.by === "title" && x.by === "title" ? last.courses.filter((c) => x.courses.includes(c)) : [];
    if (last && both.length && /^(?:[\s\p{P}]|\b(?:and|of|the|for|with|in)\b)*$/u.test(request.slice(last.end, x.at))) {
      merged[merged.length - 1] = { at: last.at, end: x.end, text: request.slice(last.at, x.end), courses: both, by: "title" };
    } else if (!(last && last.at === x.at && last.end === x.end)) merged.push(x);
  }
  // a title word's neighbours that are words of the same title belong to the name too, generic ones included ("health
  // systems B" is Health Systems Strategy's section B, "data focused python")
  for (const x of merged) {
    if (x.by !== "title") continue;
    const own = new Set(catalog.sections.filter((s) => x.courses.includes(s.course)).flatMap((s) => (s.title?.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => !SMALL_WORDS.has(w))));
    for (let m = /^\s+([A-Za-z]+)\b/.exec(request.slice(x.end)); m && own.has(m[1].toLowerCase()); m = /^\s+([A-Za-z]+)\b/.exec(request.slice(x.end))) x.end += m[0].length;
    for (let m = /\b([A-Za-z]+)\s+$/.exec(request.slice(0, x.at)); m && own.has(m[1].toLowerCase()); m = /\b([A-Za-z]+)\s+$/.exec(request.slice(0, x.at))) x.at -= m[0].length;
    x.text = request.slice(x.at, x.end);
  }
  // two title words grown into the same name ("Health Systems" + "Strategy") are one mention: a second copy rewrote the
  // span twice and lost the section letter after it ("Health Systems Strategy B" answered all of 93-744; review 2026-10-31)
  return merged.filter((x, i) => !merged.some((y, j) => (j !== i && y.at <= x.at && x.end <= y.end && y.end - y.at > x.end - x.at) || (j < i && y.at === x.at && y.end === x.end)));
}

/**
 * The courses a request names in words (2026-10-30: "python", "data viz", "stats", "management accounting", "DB",
 * "ODI"): its short names (one several courses share names each of them, for the student's own courses to tell
 * apart), capital initials, and title words no other course's title matches, so "data" alone names nothing and "viz"
 * names Data Visualization. Course numbers are read by extractAskMentions.
 * ponytail: a title word is letters in order, so a stray word can name a course ("his" / "history"); the callers treat
 * a title word as a guess (ask-resolve.ts drops it when the request's students don't take it).
 */
/** Whether the request names this course at all: by number, short name, initials or any title word (one other titles
 *  share counts too). Diagnostics and tests read it; the plan checks read courseMentions through ask-resolve.ts. */
export const courseMentioned = (course: string, request: string, catalog: Named): boolean => courseMentions(request, catalog).some((m) => m.courses.includes(course));

export function coursesNamedInWords(request: string, catalog: Named): string[] {
  return [...new Set(courseMentions(request, catalog).filter((m) => m.by !== "number" && (m.by !== "title" || m.courses.length === 1)).flatMap((m) => m.courses))];
}

// ---------- sections said in words (round 2, 2026-10-31) ----------

const DAY_OF: Record<string, string> = { mon: "M", monday: "M", tue: "T", tues: "T", tuesday: "T", wed: "W", wednesday: "W", thu: "R", thur: "R", thurs: "R", thursday: "R", fri: "F", friday: "F", sat: "S", saturday: "S", sun: "U", sunday: "U" };
const PART_OF: Record<string, [number, number]> = { morning: [0, 720], afternoon: [720, 1020], evening: [1020, 1440], night: [1020, 1440] };
/** A meeting time said in words: days ("friday", "tue/thu", "MW") and a part of the day ("morning", "night"). */
export interface WhenWords {
  days: string;
  part: [number, number] | null;
  text: string;
}
/** Which side of a change a phrase is on: where the students go, where they are, or not said (a question). */
export type Side = "destination" | "source" | "neutral";

/** Each stretch of the request with the side it is on: "to" / "into" / "onto" (and "in" / "on" after put / place / a
 *  seat: "put him on Monday night", round 2 integrated review 2026-10-31) start a destination, "from" / "out of" / "in" start a source, a comma or a new clause ends either. "Want to",
 *  "need to", "has to" and the like are not a destination. */
/** Where a new clause starts: a comma or semicolon, "but", "then", "so", or "and" before a new change ("… to the
 *  evening R section and waive econ for …"). */
const CLAUSE_RE = /[,;]|\b(?:and\s+then|but|then|so)\b|\band\s+(?=(?:also\s+)?(?:move|put|place|waive|drop|add|give|switch|swap|fix|shift|transfer|remove|take|let|have)\b)/gi;
/** The request's clauses, as [start, end); `commas` false keeps a list ("Jordan Lee, Ada Lovelace and …") in one. */
export function clausesOf(request: string, commas = true): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  for (const m of request.matchAll(CLAUSE_RE)) {
    if (!commas && m[0] === ",") continue;
    out.push([from, m.index!]);
    from = m.index! + m[0].length;
  }
  out.push([from, request.length]);
  return out;
}

export function sidesOf(request: string): { at: number; end: number; side: Side }[] {
  const out: { at: number; end: number; side: Side }[] = [];
  let side: Side = "neutral";
  let from = 0;
  let putVerb = false;
  const re = /(?:->|→|[,;]|\b(?:and\s+then|but|then|so)\b|\band\s+(?=(?:also\s+)?(?:move|put|place|waive|drop|add|give|switch|swap|fix|shift|transfer|remove|take|let|have)\b)|\b(?:over\s+to|across\s+to|on\s+to|into|onto|to|towards?|end(?:s|ed)?\s+up\s+in|land\s+in|be\s+in)\b|\b(?:out\s+of|from|in|on)\b|\b(?:put|place|seat|spot|enrol+|register|give|add|get|squeeze|slot|want|wants|wanted|prefers?)\b)/gi;
  for (const m of request.matchAll(re)) {
    const w = m[0].toLowerCase().trim();
    const before = request.slice(0, m.index).toLowerCase();
    let next: Side | null = null;
    if (/^(?:,|;|and then|but|then|so|and)$/.test(w)) {
      next = "neutral";
      putVerb = false;
    } else if (/^(?:want|wants|wanted|prefers?)$/.test(w)) {
      next = "destination"; // "both want the monday night DFP class"
    } else if (/^(?:put|place|seat|spot|enrol+|register|give|add|get|squeeze|slot)$/.test(w)) {
      putVerb = true;
      continue;
    } else if (/^(?:->|→|over\s+to|across\s+to|on\s+to|into|onto|to|towards?|end(?:s|ed)?\s+up\s+in|land\s+in|be\s+in)$/.test(w)) {
      if (w === "to" && /\b(?:want|wants|wanted|need|needs|needed|has|have|had|going|like|able|ought|used|due|next|up|according|trying|try|tries|refer|close)\s+$/.test(before)) continue;
      next = "destination";
    } else if (w === "in") {
      next = putVerb ? "destination" : "source";
    } else if (w === "on") {
      // "from X on Tuesday" keeps its side; only "put … on" says where they go
      if (!putVerb) continue;
      next = "destination";
    } else next = "source";
    if (m.index! > from) out.push({ at: from, end: m.index!, side });
    side = next;
    from = m.index!;
  }
  out.push({ at: from, end: request.length, side });
  return out;
}
export const sideAt = (sides: readonly { at: number; end: number; side: Side }[], at: number): Side => sides.find((s) => s.at <= at && at < s.end)?.side ?? "neutral";

/** The meeting times a request says, each with where it is ("from Friday to Tuesday morning" is two). */
export function whenSaid(request: string): (WhenWords & { at: number; side: Side })[] {
  const sides = sidesOf(request);
  const out: (WhenWords & { at: number; side: Side })[] = [];
  // day and part-of-day words in any case; day letters ("MW", "TR") only as typed in capitals
  const words = /\b(?:mon(?:day)?|tues?(?:day)?|wed(?:nesday)?|thu(?:rs?)?(?:day)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)s?\b|\b(?:morning|afternoon|evening|night)s?\b/gi;
  // round 2 integrated review (2026-10-31): a clock time ("the 6:30 section", "9am", "6:30 pm") is the minute a meeting
  // starts; a bare number only with ":MM" or am/pm (never a course code), and 1-7 without am/pm read as pm. Round 2
  // re-review (2026-10-31): "6.30pm" too (it read "30pm"); an hour past 23 (past 12 with am/pm) is no time
  const clock = /\b(\d{1,2})(?:[:.]([0-5]\d))?\s*(am|pm|a\.m\.|p\.m\.)(?![\p{L}])|\b(\d{1,2})[:.]([0-5]\d)\b/giu;
  const found = [...request.matchAll(words), ...request.matchAll(/\b[MTWRF]{2,3}\b/g), ...request.matchAll(clock)].sort((x, y) => x.index! - y.index!);
  for (const m of found) {
    const raw = m[0];
    const w = raw.toLowerCase().replace(/s$/, "");
    const side = sideAt(sides, m.index!);
    const last = out[out.length - 1];
    // "tue/thu", "monday and wednesday", "monday night", "monday at 6:30pm": one time when only small words or a slash
    // come between
    const joined = last && last.side === side && /^[\s/&,+-]*(?:and\s+|at\s+)?$/i.test(request.slice(last.at + last.text.length, m.index));
    const days = /^[MTWRF]{2,3}$/.test(raw) ? raw : (DAY_OF[w] ?? DAY_OF[w.replace(/day$/, "")] ?? "");
    const hour = m[1] ?? m[4];
    if (hour !== undefined && Number(hour) > (m[3] ? 12 : 23)) continue;
    const at = hour === undefined ? null : ((h: number, mm: number, ap: string) => (ap.startsWith("p") ? (h % 12) + 12 : ap.startsWith("a") ? h % 12 : h >= 1 && h <= 7 ? h + 12 : h) * 60 + mm)(Number(hour), Number(m[2] ?? m[5] ?? 0), (m[3] ?? "").toLowerCase());
    const part: [number, number] | null = at !== null ? [at, at + 1] : (PART_OF[w] ?? null);
    if (!days && !part) continue;
    if (joined) {
      last.days = [...new Set(`${last.days}${days}`)].join("");
      last.part = part ?? last.part;
      last.text = request.slice(last.at, m.index! + raw.length);
    } else out.push({ days, part, text: raw, at: m.index!, side });
  }
  return out;
}

/** The sections of these that meet as said: on every day named, starting in the part of the day named. */
export function sectionsMeeting(sections: readonly NamedSection[], when: WhenWords): NamedSection[] {
  return sections.filter((s) => {
    const ms = s.meetings ?? [];
    if (!ms.length) return false;
    // 2026-11-03 (Codex review, PR #127): day and time on the SAME meeting; a section meeting Tuesday 9:00 and
    // Thursday 18:00 is no "Tuesday evening" section (the two checks were made on different meetings)
    const inPart = (x: { start: number }) => !when.part || (x.start >= when.part[0] && x.start < when.part[1]);
    if (when.days) return [...when.days].every((d) => ms.some((x) => x.days.includes(d) && inPart(x)));
    return !when.part || ms.some(inPart);
  });
}

/**
 * The sections a request names after a course mention: its letter ("ODI C", "dfp b", "ODI section C", "94-806 C"),
 * or before it ("section C of ODI"); one key per course the mention can mean, only keys the catalog has. A lone
 * lower-case "a" or "i" after a short name is an English word, not a letter.
 */
export function letterAfter(request: string, m: CourseMention, sections: readonly NamedSection[]): { keys: string[]; letter: string; end: number } | null {
  const keys = new Set(sections.map((s) => s.key));
  const after = /^\s+(?:sec(?:tion)?\.?\s+)?([A-Za-z]\d{0,2})(?![\p{L}\p{N}'’-])/u.exec(request.slice(m.end));
  const before = /\bsec(?:tion)?\.?\s+([A-Za-z]\d{0,2})\s+(?:of|in|for|from)\s+(?:the\s+)?$/i.exec(request.slice(0, m.at));
  const hit = after && !(m.by !== "number" && /^[ai]$/.test(after[1]) && !/^\s+sec/i.test(request.slice(m.end))) && !(/^I$/.test(after[1]) && /^\s+I\s+[a-z]/.test(request.slice(m.end))) ? after : before;
  if (!hit) return null;
  const letter = hit[1].toUpperCase();
  const found = m.courses.map((c) => `${c} ${letter}`).filter((k) => keys.has(k));
  return found.length ? { keys: found, letter, end: hit === after ? m.end + after[0].length : m.end } : { keys: [], letter, end: hit === after ? m.end + after[0].length : m.end };
}

export function extractAskMentions(
  request: string,
  catalog: AssistantCatalog,
): { ids: string[]; programs: string[]; courses: string[]; sections: string[] } {
  const text = request.trim();
  const courses = new Set<string>();
  const sections = new Set<string>();
  for (const m of text.matchAll(SECTION_RE)) {
    const course = `${m[1]}-${m[2]}`;
    courses.add(course);
    sections.add(`${course} ${m[3]}`);
  }
  for (const m of text.matchAll(COURSE_RE)) courses.add(`${m[1]}-${m[2]}`);
  const programs = catalog.programs.filter((p) => p && new RegExp(`\\b${escapeRe(p)}\\b`, "i").test(text));
  const known = new Set(catalog.students.map((s) => s.andrewId.toLowerCase()));
  const ids: string[] = [];
  for (const tok of text.match(TOKEN_RE) ?? []) {
    if (known.has(tok.toLowerCase())) ids.push(catalog.students.find((s) => s.andrewId.toLowerCase() === tok.toLowerCase())!.andrewId);
  }
  return { ids: [...new Set(ids)], programs, courses: [...courses], sections: [...sections] };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function looksLikeAndrewId(tok: string): boolean {
  return /[0-9]/.test(tok) && /^[A-Za-z][A-Za-z0-9._-]{1,20}$/.test(tok);
}

/** Plain-text refusal when a typed student, course, or section is not in this term. */
export function askRefusal(
  request: string,
  catalog: AssistantCatalog,
  unplaced: Unplaced[],
  assignments: Assignment[] = [],
): string | null {
  const mentions = extractAskMentions(request, catalog);
  const knownIds = new Set(catalog.students.map((s) => s.andrewId.toLowerCase()));
  const knownCourses = new Set([
    ...catalog.sections.map((s) => s.course),
    ...unplaced.map((u) => u[1]),
    ...assignments.map((a) => a[1]),
  ]);
  const knownSections = new Set(catalog.sections.map((s) => s.key.toLowerCase()));

  SECTION_RE.lastIndex = 0;
  for (const m of request.matchAll(SECTION_RE)) {
    const key = `${m[1]}-${m[2]} ${m[3]}`;
    if (!knownSections.has(key.toLowerCase())) return `${key} isn't a section this term`;
  }
  for (const course of mentions.courses) {
    if (!knownCourses.has(course)) return `${course} isn't a course this term`;
  }
  TOKEN_RE.lastIndex = 0;
  for (const tok of request.match(TOKEN_RE) ?? []) {
    if (ASK_STOP.has(tok.toLowerCase())) continue;
    if (catalog.programs.some((p) => p.toLowerCase() === tok.toLowerCase())) continue;
    if (!looksLikeAndrewId(tok)) continue;
    if (!knownIds.has(tok.toLowerCase())) return `${tok} isn't in this term`;
  }
  if (mentions.ids.length && mentions.courses.length) {
    const enrolled = new Set<string>();
    for (const [id, course] of assignments) enrolled.add(`${id}\0${course}`);
    for (const [id, course] of unplaced) enrolled.add(`${id}\0${course}`);
    for (const id of mentions.ids) {
      for (const course of mentions.courses) {
        if (!enrolled.has(`${id}\0${course}`)) return `${id} isn't enrolled in ${course} this term`;
      }
    }
  }
  return null;
}

export function scopeAskCatalog(
  request: string,
  catalog: AssistantCatalog,
  unplaced: Unplaced[],
  assignments: Assignment[] = [],
  /** students the request names by name (ask-plan.ts namesInRequest): added to the scope with their courses (2026-10-30) */
  named: readonly { andrewId: string }[] = [],
): { catalog: AssistantCatalog; unplaced: Unplaced[]; placed: { andrewId: string; course: string; key: string }[] } {
  const mentions = extractAskMentions(request, catalog);
  // names and courses said in words only ever add (review 2026-10-30): a name never replaces a typed program ("MSAISM
  // students … not counting Tomas Tanaka"), and a word guess ("was" / How Washington Works) picks no students
  const namedIds = named.map((n) => n.andrewId).filter((id) => catalog.students.some((s) => s.andrewId === id) && !mentions.ids.includes(id));
  const worded = coursesNamedInWords(request, catalog);
  const programOf = new Map(catalog.students.map((s) => [s.andrewId, s.program]));
  let students = catalog.students;
  if (mentions.ids.length) {
    students = catalog.students.filter((s) => mentions.ids.includes(s.andrewId));
  } else if (mentions.programs.length) {
    const want = new Set(mentions.programs.map((p) => p.toLowerCase()));
    students = catalog.students.filter((s) => want.has(s.program.toLowerCase()));
  } else if (mentions.courses.length) {
    const courses = new Set(mentions.courses);
    const needed = new Set<string>();
    for (const [id, course] of unplaced) if (courses.has(course)) needed.add(id);
    for (const [id, course] of assignments) if (courses.has(course)) needed.add(id);
    students = catalog.students.filter((s) => needed.has(s.andrewId));
  } else {
    students = [];
  }

  const namesOnly = !students.length;
  let scopedUnplaced = unplaced.filter((u) => students.some((s) => s.andrewId === u[0]));
  if (mentions.courses.length) {
    const courses = new Set(mentions.courses);
    scopedUnplaced = scopedUnplaced.filter((u) => courses.has(u[1]));
    if (!scopedUnplaced.length && mentions.programs.length) {
      scopedUnplaced = unplaced.filter((u) => courses.has(u[1]) && mentions.programs.includes(programOf.get(u[0]) ?? ""));
    }
  }

  const courseNeed = new Set(mentions.courses);
  for (const u of scopedUnplaced) courseNeed.add(u[1]);
  for (const s of mentions.sections) courseNeed.add(s.split(" ")[0]);
  // the students the request names by name are added after: their courses narrow the sections only when something
  // already does, or the names are the whole scope ("every MISM16 student … except Morgan Khan" keeps every section,
  // even when Morgan has an unplaced row; review 2026-10-30)
  const narrowed = courseNeed.size > 0 || namesOnly;
  if (namedIds.length) {
    students = [...students, ...catalog.students.filter((s) => namedIds.includes(s.andrewId) && !students.includes(s))];
    const theirs = unplaced.filter((u) => namedIds.includes(u[0]) && (!mentions.courses.length || mentions.courses.includes(u[1])));
    scopedUnplaced = [...scopedUnplaced, ...theirs.filter((u) => !scopedUnplaced.includes(u))];
  }
  const studentIds = new Set(students.map((s) => s.andrewId));
  const ids = narrowed ? [...mentions.ids, ...namedIds] : mentions.ids;
  if (ids.length) {
    for (const [id, course] of [...unplaced, ...assignments.map((a) => [a[0], a[1]] as const)]) {
      if (ids.includes(id)) courseNeed.add(course);
    }
  }
  const shown = new Set([...courseNeed, ...worded]);

  let sections = catalog.sections;
  if (courseNeed.size) sections = catalog.sections.filter((s) => shown.has(s.course));
  else if (students.length) sections = catalog.sections;
  else sections = [...catalog.sections.slice(0, 40), ...catalog.sections.slice(40).filter((s) => shown.has(s.course))];

  const placed = assignments
    .filter((a) => studentIds.has(a[0]) && (!courseNeed.size || shown.has(a[1])))
    .map((a) => ({ andrewId: a[0], course: a[1], key: a[2] }));

  return {
    catalog: { students, sections, programs: catalog.programs },
    unplaced: scopedUnplaced,
    placed,
  };
}
