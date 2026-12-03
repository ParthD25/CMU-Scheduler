// Round 8 (the owner's review of 039248a, K9): a question about something the schedule does not hold is said so
// plainly. The owner's blind probe asked Ask for a statistic the synthetic data has no column for, and the schedule's
// own answers read only the words they knew ("how many", a program): "how many international students are in BIDA?"
// got "BIDA: 30 students this term.", "how many students live in the dorms?" the term's summary, both labelled from the
// schedule.
//
// Round 9 (review of round 8): the round 8 word lists both missed such questions ("how many German students are in
// BIDA?", "how many students have jobs?") and took real ones ("what time is Health Policy taught?", "who is in
// housing?" for Housing and Urban Development). Two readers now, each for its own kind of answer:
//   - A count or summary answer (a question with "how many", "count", "total", "summary", a share or an average; the
//     staff count of a course; a comparison of two terms) is given only when every qualifier in the question is
//     something the schedule records: a program, course, section, room, student, time, day or term. Every word left
//     once those and the schedule's own words ("students", "seats", "taught", "this term") are read is a qualifier the
//     schedule does not record (unrecordedWords), and the answer says so in place of the count: `notCounted`.
//   - Any other answer of the schedule's own (a roster, a schedule, a section list), and the hint said where no model
//     reads the question, is replaced only for a named kind of thing the schedule does not record (nationality, a GPA,
//     an age, where a student lives, an instructor: unrecordedOf), read outside every recorded name.
// What the schedule holds: for each student the Andrew ID, the name, the program (and the track it was read from) and
// the course rows (placed, not placed with the reason, exempt); for each section its course, title, units, mini, times,
// room and seats; for each program its cores and unit targets. Nothing else about a person (an upload with a gender
// column is refused: store.ts readBody), and nothing about grades, waitlists, housing, instructors or money.
//
// A recorded name is read as the schedule's own answers read it (advisor-ask.ts withCourseCodes): a course number, a
// section, the office's short name, capital initials, two or more title words, a whole title typed as is ("Teaching with
// Data"), or ONE title word that is a whole word of the title ("housing" for Housing and Urban Development; "visa" is
// no word of Data Visualization, so "on a visa" stays a visa). A program, a student's Andrew ID or name, a room, a
// time, a day and a term are recorded too.
//
// Where the routes say it: in place of the schedule's own answer (answerFromData, courseProgramCount,
// answerAcrossTerms), and in place of the hint wherever no model reads the question (no key or Ask's model switched
// off; the advisor's question with no rows to send, or too many). Numeric questions use a recorded answer or help.
//
// Pure: node:test and the server.
import { mentionedStudents, normalize, type AskScope } from "./advisor-ask";
import type { ScopedSection, ScopedView } from "./advisor-scope";
import { courseMentions, letterAfter, type NamedSection } from "./assistant-scope";

/** The plain answer where any other answer would be: what the schedule does not record, then what it has. */
export const notRecorded = (what: string): string => `The schedule does not record ${what}. It has each student's Andrew ID, name, program and sections.`;
/** The plain answer where a count or a summary would be (round 9): what it does not record, then what it can count. */
export const notCounted = (what: string): string => `The schedule does not record ${what}. It can count students by program, course or section.`;
/** The same for an advisor whose question holds words their view does not (round 9): said in their own scope's words,
 *  as their Ask says what it can't find, since the term may hold the words for another program and an advisor is
 *  never told whether it does. */
export const notFoundCounted = (words: string, termLabel = "this term"): string =>
  `I can't find ${words} among your students, their courses or their sections ${termLabel}. I can count your students by program, course or section.`;

/** A question for a number: a count, a total, a summary, a share or an average. */
// Stats and Statistics also name courses, so treat them as requests for a summary only at the start.
const COUNT_RE = /^\s*(?:stats|statistics)(?:\s+(?:for|of|on|about)\b|\s*[?.!]?\s*$)|\b(?:how\s+many|how\s+much|count|counts|counted|counting|number\s+of|numbers\s+of|total|totals|summary|summaries|overview|percentage|percentages|percent|proportion|proportions|ratio|ratios|fraction|average|averages|median|tally|breakdown|headcount)\b|%/i;
export const asksForCount = (question: string): boolean => COUNT_RE.test(normalize(question));

export const COUNT_HELP = "I can count students by program, course or section. I can also report the average number of scheduled courses per student or the percentage of students with at least one placement in this view.";

/** Metrics have their own path so a section list or roster count cannot answer a different question by accident. */
export function scheduleMetric(question: string, view: ScopedView | null, scope: AskScope | null, more: MoreNames = {}): { answer: string; fromSchedule: boolean } | null {
  const words = normalize(question).trim().replace(/[?.!]$/, "").toLowerCase();
  if (!/\b(?:percentage|percent|proportion|ratio|fraction|average|mean|median|share of)\b|%|\b(?:what|which)\b.*\b(?:most|fewest|least|highest|lowest)\b/.test(words)) return null;
  const unknown = unrecordedOf(question, view, scope, more, true);
  if (unknown) return { answer: notCounted(unknown), fromSchedule: false };
  const average = /^(?:(?:what is|what's) the )?(?:average|mean) number of scheduled courses per student$/.test(words);
  const percent = /^(?:what (?:percentage|percent) of students (?:have|has)|(?:percentage|percent) of students with) at least one placement$/.test(words);
  if (!view || (!average && !percent)) return { answer: COUNT_HELP, fromSchedule: false };
  const loads = new Map(view.students.map((student) => [student.andrewId, new Set<string>()]));
  for (const [student, course] of view.assignments) loads.get(student)?.add(course);
  if (!loads.size) return { answer: "There are no students in this view, so this statistic is unavailable.", fromSchedule: true };
  const numerator = [...loads.values()].reduce((sum, courses) => sum + (average ? courses.size : Number(courses.size > 0)), 0);
  const value = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(numerator * (average ? 1 : 100) / loads.size);
  const answer = average
    ? `${value} scheduled courses per student (${numerator} course placements across ${loads.size} students), including students with zero placements.`
    : `${value}% of students in this view have at least one placement (${numerator} of ${loads.size}).`;
  return { answer, fromSchedule: true };
}

const NATIONALITY = "nationality or citizenship";
const FROM = "where students are from";
const GENDER = "gender";
const RACE = "race or ethnicity";
const GRADES = "grades or GPAs";

/** Kinds of student the files never say, before "students" or after "is" / "are". */
const KINDS: [string, string][] = [
  ["international|domestic|foreign|overseas|american|canadian|mexican|brazilian|chinese|indian|korean|japanese|taiwanese|vietnamese|pakistani|nigerian|turkish|british|european|african", NATIONALITY],
  ["out[\\s-]of[\\s-]state|in[\\s-]state", FROM],
  ["female|male|women|men|woman|man|non[\\s-]?binary|trans(?:gender)?", GENDER],
  ["hispanic|latin[oax]s?|asian|black|white|minority|underrepresented|bipoc", RACE],
  ["first[\\s-]?gen(?:eration)?", "first-generation status"],
  ["part[\\s-]?time|full[\\s-]?time", "part-time or full-time status"],
  ["married|divorced|widowed", "marital or family status"],
  ["veterans?|military", "military service"],
  ["disabled", "disability or health"],
  // round 9: a year of study ("first-year", "second year"): the files say nothing of it
  ["(?:first|second|third|1st|2nd|3rd|final)[\\s-]?years?|freshm[ae]n|sophomores?", "year of study"],
];
const WHO = String.raw`(?:students?|people|persons|ones|kids|grads?|graduates|advisees|members|folks|individuals)`;
const SUBJECT = String.raw`(?:students?|people|persons|ones|kids|advisees|folks|they|he|she|who|anyone|anybody|everyone|which\s+(?:ones|students?|of\s+(?:them|these|those|my\s+students|the\s+students))|[a-z]+\d+)`;

/** Read in the words as typed: a kind of student, an age, a grade. Each with what the schedule does not record. */
const TYPED: [RegExp, string][] = [
  ...KINDS.flatMap(([words, what]): [RegExp, string][] => [
    [new RegExp(String.raw`\b(?:${words})\s+${WHO}\b`, "i"), what],
    [new RegExp(String.raw`\b${SUBJECT}\s+(?:is|are|was|were)\s+(?:not\s+)?(?:an?\s+)?(?:${words})\b`, "i"), what],
    // "is x00000001 a veteran", "is Test Student 001 female", "are any students international" (never "is the section
    // for women …": an article, a preposition or a course word before the kind is no student)
    [new RegExp(String.raw`^\s*(?:is|are|was|were)\s+(?:(?!(?:the|a|an|this|that|there|sections?|courses?|class(?:es)?|rooms?|for|in|of|to|on|at|with)\b)[\w.'-]+\s+){1,3}(?:an?\s+)?(?:${words})\b`, "i"), what],
  ]),
  [/\bhow\s+old\b|\b(?:years?|yrs?)\s+old\b|\b(?:older|younger)\s+than\b|\b(?:oldest|youngest)\s+(?:students?|advisees?|ones?|persons?|people|of\s+(?:them|my|the|our|these|those))\b/i, "age"],
  [/\bages?\s+(?:of|group|groups|range|ranges|split|breakdown|distribution|gap|bracket|brackets)\b|\b(?:average|mean|median|typical|minimum|maximum)\s+(?:student\s+)?ages?\b|\bby\s+age\b|\b(?:their|his|her|students'?|student's)\s+ages?\b|\bwhat\s+ages?\b|\bages\b/i, "age"],
  // "how many students are over 30" (an age); "over 30 seats", "over 30 units" and the like are not
  [/\b(?:students?|people|ones|advisees)\s+(?:who\s+are\s+|that\s+are\s+|are\s+|aged\s+)(?:over|under|above|below|older\s+than|younger\s+than)\s+(?:the\s+age\s+of\s+)?\d{1,2}\b(?!\s*(?:[\d.,]|units?|credits?|seats?|students?|sections?|courses?|classes|hours?|hrs?|minutes?|mins?|%|percent|people|spots?|places?))/i, "age"],
  [/\bbirth\s*(?:days?|dates?|years?|places?)\b|\bdates?\s+of\s+birth\b|\bdob\b|\bborn\s+(?:in|on|after|before|between)\b/i, "dates of birth"],
  // a letter grade, a course failed or passed
  [/\bgot\s+(?:an?\s+)?[a-f][+-]?\s+(?:in|on|for)\b/i, GRADES],
  [/\b(?:fail(?:ed|s|ing)?|flunk(?:ed|s|ing)?|pass(?:ed|es|ing)?)\s+(?:the\s+)?(?:\d{2}-?\d{3}|courses?|class(?:es)?|exams?|tests?|midterms?|finals?|quiz(?:zes)?)\b/i, GRADES],
  [new RegExp(String.raw`\bwhere\s+(?:are|is|do|does|did|were|was)\s+(?:(?:the|my|our|these|those|all|each|every|most)\s+)?(?:[\w-]+\s+){0,2}?${SUBJECT}\s+(?:originally\s+)?(?:come\s+|coming\s+|came\s+)?from\b`, "i"), FROM],
  // round 9: who teaches a course (the verbs alone are the schedule's: "what time is Health Policy taught?")
  [/\bwho\s+(?:is\s+|was\s+|will\s+be\s+)?(?:teach(?:es|ing)?|taught|lectur(?:es|ing))\b|\btaught\s+by\b/i, "instructors"],
  // round 9: where a student lives ("is the schedule live on the advisor page" is no home)
  [new RegExp(String.raw`\b(?:live|lives|living|reside|resides|residing)\s+(?:on|off)[\s-]?campus\b|\b${SUBJECT}\s+(?:still\s+|currently\s+|all\s+)?(?:live|lives|living|reside|resides|residing)\b|\bliving\s+(?:situations?|arrangements?)\b|\bwhere\s+(?:do|does|did)\s+(?:\S+\s+){1,4}?(?:live|reside)\b`, "i"), "where students live"],
  // round 9: children ("which courses are dependent on 95-703?" asks about courses)
  [/\b(?:have|has|having|with)\s+(?:any\s+|a\s+)?(?:kids|children|a\s+child|dependents?)\b/i, "marital or family status"],
  [/\bfrom\s+(?:abroad|overseas|out\s+of\s+(?:state|town|the\s+country))\b/i, FROM],
];

/** Words that name something the files have no column for, anywhere but inside a recorded name. Round 9: in two
 *  lists. STRONG words name no course (a GPA, a dorm, a waitlist, an instructor, a language spoken): read wherever the
 *  question names one, also where the schedule's answer only says what it could not read. Other words can be part of
 *  a course's name ("Women in Leadership", "Housing and Urban Development", "Program Evaluation"): read where the
 *  schedule read the rest of the question, never in place of its "I can't find …". */
const STRONG_WORDS: [RegExp, string][] = [
  [/\b(?:nationalit(?:y|ies)|citizenships?|countr(?:y|ies)\s+of\s+(?:origin|birth|citizenship)|home\s+countr(?:y|ies)|(?:which|what|how\s+many)\s+countries)\b/i, NATIONALITY],
  [/\b(?:hometowns?|home\s+(?:states?|towns?|cit(?:y|ies))|zip\s*codes?|states?\s+of\s+residence)\b/i, FROM],
  [/\b(?:visas?|green\s+cards?|work\s+permits?|work\s+authori[sz]ations?)\b/i, "visa or immigration status"],
  [/\b(?:gpas?|qpas?|grade\s+points?|grades?|letter\s+grades?|transcripts?|gre|gmat|toefl|ielts|dean'?s\s+list|academic\s+(?:probation|standing)|probation)\b/i, GRADES],
  [/\b(?:pronouns|gender\s+(?:split|breakdown|ratio|balance|mix|makeup|distribution)|by\s+gender)\b/i, GENDER],
  [/\b(?:ethnicit(?:y|ies))\b/i, RACE],
  [/\b(?:dorms?|dormitor(?:y|ies)|roommates?)\b/i, "where students live"],
  [/\b(?:wait[\s-]?list(?:s|ed|ing)?|waiting\s+lists?)\b/i, "waitlists"],
  [/\b(?:scholarships?|financial\s+aid|stipends?|tuition|loans?|assistantships?)\b/i, "scholarships, aid or tuition"],
  [/\b(?:veterans?|armed\s+forces|active\s+duty|gi\s+bill|rotc)\b/i, "military service"],
  [/\bfirst[\s-]?gen(?:eration)?\b/i, "first-generation status"],
  [/\b(?:married|marital|spouses?|husbands?|wives|wife|pregnan\w*)\b/i, "marital or family status"],
  [/\b(?:attendance|absent|absences?|tardy|tardies|missed\s+(?:class|classes|lectures?|sessions?)|skipp(?:ed|ing)\s+(?:class|classes|lectures?))\b/i, "attendance"],
  [/\b(?:salar(?:y|ies)|wages?|unemploy(?:ed|ment)|job\s+offers?|internships?|hired|career\s+outcomes?)\b/i, "jobs or pay"],
  [/\b(?:what\s+languages?|languages?\s+(?:spoken|they\s+speak|(?:the\s+)?students\s+speak|do\s+(?:they|students)\s+speak)|native\s+(?:language|speakers?|tongue)|english\s+proficiency|bilingual|multilingual|(?:speaks?|speaking|fluent\s+in)\s+(?:english|spanish|mandarin|chinese|hindi|french|german|arabic|korean|japanese|portuguese|russian))\b/i, "languages"],
  [/\bgraduat(?:ion|ed)\b/i, "graduation"],
  [/\b(?:disabilit(?:y|ies)|disabled|illness(?:es)?|sick)\b/i, "disability or health"],
  [/\b(?:religions?|religious)\b/i, "religion"],
  // round 9: the nouns only; "taught" and "teaching" are the schedule's own words (a time, a day, a room)
  [/\b(?:instructors?|professors?|profs?|teachers?|faculty|lecturers?)\b/i, "instructors"],
  [/\b(?:fces?|course\s+evaluations?)\b/i, "course ratings"],
];
const WORDS: [RegExp, string][] = [
  [/\b(?:citizens?)\b/i, NATIONALITY],
  [/\b(?:immigration)\b/i, "visa or immigration status"],
  [/\b(?:scores?)\b/i, GRADES],
  [/\b(?:genders?|sex|women|men|woman|girls?|boys?)\b/i, GENDER],
  [/\b(?:ethnic|races?|racial)\b/i, RACE],
  [/\b(?:housing|residence\s+halls?|commut(?:e|es|ing|ers?))\b/i, "where students live"],
  [/\b(?:fellowships?|funding|fees?)\b/i, "scholarships, aid or tuition"],
  [/\b(?:military)\b/i, "military service"],
  // round 9: "dependents" as people (a course "dependent on" another is no family)
  [/\b(?:children|dependents)\b/i, "marital or family status"],
  [/\b(?:part[\s-]?time|full[\s-]?time)\b/i, "part-time or full-time status"],
  [/\b(?:income|employ(?:ed|ment|ers?))\b/i, "jobs or pay"],
  [/\b(?:accommodations?|medical|health\s+(?:conditions?|issues?|records?|status))\b/i, "disability or health"],
  [/\b(?:ratings?|evaluations?|satisfaction)\b/i, "course ratings"],
];

/** The schedule's own words and the words any question is made of: never a qualifier (round 9). A word outside this
 *  list and outside every recorded name, in a question for a count, is one the schedule does not record. */
const SCHEDULE_WORDS = new Set(
  `a an the this that these those there here it its they them their theirs he him his she her hers we us our ours you
  your yours i me my mine myself who whom whose which what whats when where why how whether if than then as so such also
  too very really just only even still yet already now currently presently today tonight right ever else overall
  altogether together approximately roughly about around exactly almost nearly at in on of for to from by with without
  into onto out over under above below across among between within during per via up down off through after before
  since until till and or but nor not no none any all each every both either neither some many much more most fewer few
  less least lot lots other others another same different distinct unique individual actual additional extra own one
  ones is are was were be been being am do does did done doing have has had having can could will would shall should
  may might must let lets please pls plz thanks thank kindly hi hello hey ok okay yes tell show give list find get gets
  got getting see know want wants need needs needed needing like look check display name names say mean means s t re
  ve ll d m isnt arent wasnt werent dont doesnt didnt cant cannot wont theres thats whos whats wheres hows its lets
  im ive youre theyre
  how many much number numbers count counts counted counting total totals totaled sum tally summary summaries summarize
  overview stats statistics breakdown percentage percentages percent proportion proportions share ratio ratios fraction
  average averages median figure figures size sizes headcount amount altogether overall
  student students person persons people ppl folks folk everyone everybody anyone anybody someone somebody nobody
  advisee advisees grad grads graduate master masters section sections sec secs course courses class classes seat seats
  spot spots place places room rooms capacity capacities max maximum maxes limit limits cap caps load loads schedule
  schedules timetable program programs programme programmes track tracks term terms semester semesters mini minis
  placement placements plan plans row rows request requests unit units credit credits conflict conflicts clash clashes
  overlap overlaps time times day days week weeks weekly slot slots hour hours minute minutes roster rosters enrollment
  enrollments enrolment enrolments registration core cores requirement requirements elective electives exemption
  exemptions exempt exempted waiver waivers waived version versions run runs build builds lecture lectures recitation
  recitations lab labs meeting meetings session sessions data info information attention problem problems issue issues
  reason reasons year years fall spring summer winter morning mornings afternoon afternoons evening evenings night nights
  noon midday am pm weekday weekdays weekend weekends building buildings hall halls mon tue tues wed thu thur thurs fri
  sat sun monday tuesday wednesday thursday friday saturday sunday mondays tuesdays wednesdays thursdays fridays
  saturdays sundays last next previous past prior earlier later ago half status kid kids
  placed unplaced place placing enrolled enroll enrolls registered register registers take takes taking took taken sit
  sits sitting sat attend attends attending attended missing miss waiting wait left open opened free available remaining
  remain remains empty full filled fill fills booked overbooked overenrolled oversubscribed taught teach teaches teaching
  offered offer offers offering meet meets met held hold holds given give scheduled running ran start starts starting
  begin begins end ends ending finish finishes assigned assign put locked lock unlocked fixed conflicting clashing
  overlapping double shared sharing shares located location happen happens happening planned listed contain contains
  include includes included belong belongs part apply applies exist exists appear appears signed sign currently
  compare compared comparison versus vs between change changed difference differ
  ref refs reference re fyi btw ps asap thx ty hmm um uh quick quickly question questions actually basically simply
  wondering wonder curious help named called titled`
    .split(/\s+/)
    .filter(Boolean),
);

/** Capitalised words after "from" that name no place: the calendar's, the school's and the app's own. */
const NOT_A_PLACE = new Set(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december", "fall", "spring", "summer", "winter", "heinz", "carnegie", "mellon", "run", "version", "ask", "andrew", "section", "course", "room", "program", "term", "semester", "mini", "last", "this", "next", "both",
  // round 9 (Bugbot on 5a40bf5): the office's files and the app's pages ("students from the Master")
  "master", "curriculum", "conflict", "conflicts", "sheet", "sheets", "map", "file", "files", "upload", "uploads", "workbook", "excel", "csv", "export", "exports", "import", "drive", "google", "dashboard", "review", "results", "page", "tab", "app", "office", "staff", "advisor", "advisors", "admin", "rooms", "build", "list", "lists", "data", "schedule", "the"]);

/** Capitals that are the schedule's own words, not a name the question gives (round 9): an all-caps word is read as
 *  typed ("US" is no "us"), except these. */
const CAPS_WORDS = new Set(["AM", "PM", "TBA", "TBD", "ID", "IDS", "OK", "MW", "TR", "MWF", "TTH", "I", "A"]);

const asNamed = (x: ScopedSection): NamedSection => ({ key: x.key, course: x.course, title: x.title, short: x.shortName, meetings: x.meetings });
const wordsOf = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What else a question may name: the other terms' views it reads (round 9, Bugbot on 5a40bf5: a course only another
 *  term has is that term's course) and the names of the terms on file. */
export interface MoreNames {
  views?: readonly ScopedView[];
  terms?: readonly string[];
  /** The rooms of the term's files (a view's sections carry none). */
  rooms?: readonly string[];
}

/** The recorded names a question is read against (round 9): `spans` where the question names one, as [at, end) on the
 *  question as read; `words`: every word of a recorded name (a title word, a short name, a program, a room, a student's
 *  Andrew ID and names, a term), which no count reads as a qualifier. */
interface Recorded {
  spans: [number, number][];
  words: Set<string>;
  /** The title words alone, so a course said in words around an unknown one is quoted whole ("Data Focused Python"). */
  titles: Set<string>;
}

/** Where the question names something the schedule records: a course as the schedule's own answers read one
 *  (advisor-ask.ts withCourseCodes: a number, a short name, initials, two or more title words, one whole title word of
 *  every course it may be, or a title word with a section letter after it), a whole title typed as is ("Teaching with
 *  Data"), a section, a program, a room, a student's Andrew ID or full name, a term. */
function recordedOf(text: string, view: ScopedView | null, scope: AskScope | null, more: MoreNames): Recorded {
  const views = [...(view ? [view] : []), ...(more.views ?? [])];
  const seen = new Set<string>();
  const sections: NamedSection[] = [];
  for (const s of [...views.flatMap((v) => v.sections), ...(scope?.alsoNames ?? [])]) {
    if (seen.has(s.key)) continue;
    seen.add(s.key);
    sections.push(asNamed(s));
  }
  const programs = [...new Set([...views.flatMap((v) => [...v.programs.map((p) => p.name), ...v.students.map((st) => st.program)]), ...(scope?.programs ?? []), ...(scope?.allPrograms ?? [])])];
  const terms = [...(scope?.termName ? [scope.termName] : []), ...(more.terms ?? [])];
  const spans: [number, number][] = [];
  const words = new Set<string>();
  const titles = new Set(sections.flatMap((s) => wordsOf(s.title ?? "")));
  const phrase = (p: string) => {
    if (!p.trim()) return;
    for (const w of wordsOf(p)) words.add(w);
    for (const m of text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(p.trim())}(?![\\p{L}\\p{N}])`, "giu"))) spans.push([m.index, m.index + m[0].length]);
  };
  for (const m of text.matchAll(/\b\d{2}\s*-?\s*\d{3}(?:\s+(?:sec(?:tion)?\.?\s+)?[A-Za-z]\d{0,2}(?![\p{L}\p{N}]))?/gu)) spans.push([m.index, m.index + m[0].length]);
  const titleWords = (c: string) => new Set(sections.filter((s) => s.course === c).flatMap((s) => wordsOf(s.title ?? "")));
  for (const m of courseMentions(text, { sections, programs })) {
    const said = wordsOf(m.text);
    if (m.by !== "title" || said.length >= 2 || m.courses.every((c) => titleWords(c).has(said[0])) || !!letterAfter(text, m, sections)?.keys.length) spans.push([m.at, m.end]);
  }
  for (const s of sections) {
    if (s.title) phrase(s.title);
    if (s.short) phrase(s.short);
  }
  for (const p of [...programs, ...terms]) phrase(p);
  for (const r of new Set([...(more.rooms ?? []), ...views.flatMap((v) => v.sections.map((s) => s.seat?.room ?? ""))])) phrase(r);
  for (const v of views) {
    for (const st of v.students) {
      words.add(st.andrewId.toLowerCase());
      for (const w of wordsOf(st.name ?? "")) words.add(w);
    }
  }
  // a student by Andrew ID or full name, as the schedule's answers find one (advisor-ask.ts mentionedStudents)
  const students = views.flatMap((v) => v.students);
  if (students.length) for (const st of mentionedStudents(text, students).found) for (const n of [st.andrewId, st.name ?? ""]) if (n.length >= 4) phrase(n);
  return { spans, words, titles };
}

const inside = (spans: readonly [number, number][], at: number, end: number) => spans.some(([a, b]) => a <= at && end <= b);

/** Whether `re` matches `text` anywhere outside a recorded name. */
function outsideNames(re: RegExp, text: string, spans: readonly [number, number][]): boolean {
  for (const m of text.matchAll(new RegExp(re.source, `${re.flags.replace("g", "")}g`))) if (!inside(spans, m.index, m.index + m[0].length)) return true;
  return false;
}

/** "how many students are from India", "which of my students come from Texas", "how many are from the US": a place said
 *  after "from", near a word for students, that is no recorded name, no word of the schedule's and no word of the
 *  calendar, the school or the app (round 9, Bugbot on 5a40bf5: "students from the Master" is the Master sheet). */
function fromPlace(text: string, rec: Recorded): boolean {
  for (const m of text.matchAll(/\bfrom\s+(?:the\s+)?([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?|[A-Z]{2,3}(?![\p{L}\p{N}]))/gu)) {
    const at = m.index + m[0].length - m[1].length;
    if (rec.spans.some(([a, b]) => a <= at && at < b)) continue;
    const before = text.slice(Math.max(0, m.index - 48), m.index).toLowerCase();
    if (!/\b(?:students?|advisees?|people|ones|who|anyone|anybody|many|they)\b/.test(before)) continue;
    const words = m[1].toLowerCase().split(/\s+/);
    const caps = /^[A-Z]{2,3}$/.test(m[1]); // "from the US": an all-caps word is no pronoun
    if (words.some((w) => NOT_A_PLACE.has(w) || (!caps && SCHEDULE_WORDS.has(w)) || rec.words.has(w) || (caps && CAPS_WORDS.has(m[1])))) continue;
    return true;
  }
  return false;
}

/** The question as the readers read it: the section forms rewritten ("95-703 section A" is "95-703 A"), quotes plain. */
const typedOf = (question: string) => normalize(question).replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();

/** What the question asks about that the schedule does not record, by name ("nationality or citizenship"), or null.
 *  `view` and `scope` (the view the question is answered from; `more`: the other terms' views it reads) let a recorded
 *  name read as the schedule's; without them every word is read. */
export function unrecordedOf(question: string, view: ScopedView | null = null, scope: AskScope | null = null, more: MoreNames = {}, strong = false): string | null {
  const typed = typedOf(question);
  if (!typed) return null;
  const rec = recordedOf(typed, view, scope, more);
  for (const [re, what] of [...TYPED, ...STRONG_WORDS]) if (outsideNames(re, typed, rec.spans)) return what;
  if (fromPlace(typed, rec)) return FROM;
  // `strong`: never a word that can be part of a course's name the schedule could not read ("Program Evaluation" in
  // a term without it gets "I can't find …", not "course ratings")
  if (strong) return null;
  for (const [re, what] of WORDS) if (outsideNames(re, typed, rec.spans)) return what;
  return null;
}

/** Round 9: the words of the question that are no recorded name and no word of the schedule's own, as typed and in
 *  order ("how many German students are in BIDA?" → ["German"]). A number is recorded (a count, a time, units, a year),
 *  and so is a single letter (a section, a day). */
export function unrecordedWords(question: string, view: ScopedView | null = null, scope: AskScope | null = null, more: MoreNames = {}): string[] {
  const typed = typedOf(question);
  const rec = recordedOf(typed, view, scope, more);
  const tokens = [...typed.matchAll(/[\p{L}][\p{L}\p{N}'-]*|\p{N}[\p{L}\p{N}:.'-]*/gu)].map((m) => {
    const word = m[0].replace(/['-]+$/, "");
    const bare = word.toLowerCase().replace(/'s$/, "").replace(/'/g, "");
    // an all-caps word is read as typed ("from the US" is no "us"), but for the schedule's own capitals ("AM", "TR")
    const caps = /^\p{Lu}{2,}$/u.test(word) && !CAPS_WORDS.has(word);
    // a number (a count, a time, units, a year), one letter (a section, a day), a section with its digits ("B1") or an
    // Andrew ID's shape, days in letters ("MW", "TR"), the schedule's own words and every word of a recorded name
    const known =
      inside(rec.spans, m.index, m.index + m[0].length) ||
      !bare ||
      /^\p{N}/u.test(bare) ||
      bare.length === 1 ||
      /^[a-z]\d{1,2}$/.test(bare) ||
      /^[a-z]{1,8}\d{1,8}$/.test(bare) ||
      /^(?:[mtwrfsu]{2,5}|tth|th)$/.test(bare) ||
      (!caps && SCHEDULE_WORDS.has(bare)) ||
      rec.words.has(bare) ||
      (!caps && wordsOf(bare).every((w) => SCHEDULE_WORDS.has(w) || rec.words.has(w)));
    return { word, at: m.index, end: m.index + word.length, known, title: /^\p{Lu}/u.test(word) && rec.titles.has(bare) };
  });
  // an unknown word with the capitalised title words next to it, said as one ("Management Accounting" when only
  // "Accounting" is unknown here)
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].known) continue;
    let a = i;
    let b = i;
    const next = (x: number, y: number) => /^\s+$/.test(typed.slice(tokens[x].end, tokens[y].at));
    while (a > 0 && next(a - 1, a) && (tokens[a - 1].title || !tokens[a - 1].known)) a--;
    while (b + 1 < tokens.length && next(b, b + 1) && (tokens[b + 1].title || !tokens[b + 1].known)) b++;
    const phrase = typed.slice(tokens[a].at, tokens[b].end);
    if (!out.includes(phrase)) out.push(phrase);
    i = b;
  }
  return out;
}

const quoted = (words: readonly string[]) => {
  const shown = words.slice(0, 3).map((w) => `"${w}"`);
  return shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(", ")} or ${shown[shown.length - 1]}`;
};

/** The plain answer for a question about something the schedule does not record, by name, or null: in place of an
 *  answer that is no count, and of the hint where no model reads the question. Worded for a count when the question
 *  asks for one. */
export function notRecordedAnswer(question: string, view: ScopedView | null = null, scope: AskScope | null = null, more: MoreNames = {}, strong = false): string | null {
  const what = unrecordedOf(question, view, scope, more, strong);
  return what ? (asksForCount(question) ? notCounted(what) : notRecorded(what)) : null;
}

/** Round 9 (K2-2): the plain answer in place of a count or a summary of the schedule's own, or null when every qualifier
 *  in the question is something the schedule records: a named kind of thing it does not record, else the words it does
 *  not know ("German", "jobs", "retaking"). */
export function notCountedAnswer(question: string, view: ScopedView | null = null, scope: AskScope | null = null, more: MoreNames = {}): string | null {
  const what = unrecordedOf(question, view, scope, more);
  if (what) return notCounted(what);
  const words = unrecordedWords(question, view, scope, more);
  if (!words.length) return null;
  // an advisor's view holds their programs only: the words are ones it can't find, not ones no file holds
  return scope && !scope.staff ? notFoundCounted(quoted(words), scope.termLabel) : notCounted(quoted(words));
}

/** The schedule's own answer to a question, or the plain answer in its place (round 9): a count or a summary (`count`)
 *  only when every qualifier is recorded; any other answer only when nothing the schedule does not record is named. An
 *  answer that gives no data (`unread`: an ask-back, "I can't find …", "isn't a course your programs use") stays, unless
 *  the words as typed name such a thing ("how many students are from India?": "I can't find "India"" read a course). */
export function answerOrPlain(question: string, own: { answer: string; unread?: true }, count: boolean, view: ScopedView | null, scope: AskScope | null, more: MoreNames = {}): { answer: string; plain: boolean } {
  const plain = own.unread ? notRecordedAnswer(question, view, scope, more, true) : count ? notCountedAnswer(question, view, scope, more) : notRecordedAnswer(question, view, scope, more);
  return plain ? { answer: plain, plain: true } : { answer: own.answer, plain: false };
}
