// School workbook → five-table bridge for Upload. Engine `school_bundle` parses Conflict Sheets /
// Curriculum / Rooms / Master. OR / placement cells become exactly-one groups, not all-required cores.
import type { FileKind, SchoolBundleResult, SchoolWorkbookKey, Season } from "@/lib/types";
import { parseCsv, toCsv } from "./csv";

export const SCHOOL_KEYS: SchoolWorkbookKey[] = [
  "conflict_sheets",
  "curriculum_map",
  "room_capacity",
  "master_sheet",
];

export const SCHOOL_SLOTS: Record<SchoolWorkbookKey, { label: string; source: string }> = {
  conflict_sheets: { label: "Conflict Sheets", source: "Offerings + review meetings" },
  curriculum_map: { label: "Curriculum map", source: "Merged program blocks; OR cells are exactly-one placement groups" },
  room_capacity: { label: "Room capacity", source: "Joined onto sections via Building Id + Room Number" },
  master_sheet: { label: "Master sheet", source: "courses tab + Students (Andrew ID, Name or Last+First, track) + exemption tabs" },
};

/** The words of a file name that name a slot (2026-11-05, Set B QA: routing is deterministic). Whole words only
 *  ("Classroom", "Headmaster" and "Mastercard" name no slot), split on anything that is not a letter or digit, so
 *  "Room_Capacity_F26", "Room capacity" and "rooms" all read the same. */
const NAME_WORDS: Record<SchoolWorkbookKey, readonly string[]> = {
  conflict_sheets: ["conflict", "conflicts"],
  curriculum_map: ["curriculum", "curric"],
  room_capacity: ["room", "rooms", "capacity", "capacities"],
  master_sheet: ["master"],
};

/** The slots a file name names: one when the name is unambiguous ("Master_F26_synthetic"), several when words of two
 *  slots are in it ("Master sheet (rooms updated)"), none when it says nothing ("Book1"). */
export function slotsNamedBy(name: string): SchoolWorkbookKey[] {
  const words = new Set(name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  return SCHOOL_KEYS.filter((key) => NAME_WORDS[key].some((w) => words.has(w)));
}

/** The one slot a file name names, or null when it names none or more than one (an ambiguous name asks instead of
 *  going to whichever slot was checked first). */
export function guessSchoolKey(name: string): SchoolWorkbookKey | null {
  const named = slotsNamedBy(name);
  return named.length === 1 ? named[0] : null;
}

/** How sure the tab names make the guess: "sure" when the tabs name exactly one slot (courses + Students, Curriculum,
 *  Room capacity, Conflict), "likely" from the shape alone (several short code-like tabs, the shape of Conflict
 *  Sheets: a suggestion for the picker, never a slot on its own), "none" when they name no slot or more than one. */
export type SheetGuessConfidence = "sure" | "likely" | "none";
export interface SheetGuess {
  key: SchoolWorkbookKey | null;
  confidence: SheetGuessConfidence;
  /** Every slot the tabs name (two or more: the workbook is not one slot's, so it asks). */
  candidates: SchoolWorkbookKey[];
}

/** A generic tab Excel makes ("Sheet1", "Sheet 2", "Tabelle1"): says nothing about the slot. */
const GENERIC_TAB = /^(sheet|tabelle|feuil|hoja|foglio|planilha)\s*\d*$/i;
/** A short code-like tab name, the shape of a Conflict Sheets program tab ("BIDA", "MS,MS3,MS-DC", "AIM-16"); no
 *  program names are listed here (the files decide what the programs are). */
const CODE_TAB = /^[A-Za-z][A-Za-z0-9 ,&/\-]{0,15}$/;

/** The slots a workbook's tabs name (none, one, or several). */
export function slotsNamedByTabs(sheetNames: string[]): SchoolWorkbookKey[] {
  const names = sheetNames.map((n) => n.toLowerCase().trim());
  const has = (re: RegExp) => names.some((n) => re.test(n));
  const hasCourses = names.some((n) => n === "courses" || n === "course");
  const hasStudents = names.some((n) => n === "students" || n === "student");
  const hasExempt = has(/exempt/);
  const out: SchoolWorkbookKey[] = [];
  if ((hasCourses && hasStudents) || (hasStudents && hasExempt) || (hasCourses && hasExempt)) out.push("master_sheet");
  if (has(/curric/)) out.push("curriculum_map");
  if (has(/^rooms?$/) || has(/room cap/) || has(/capacit/)) out.push("room_capacity");
  if (has(/conflict/)) out.push("conflict_sheets");
  return out;
}

/** Classify from worksheet names (Conflict Sheets / Curriculum map / Room capacity / Master sheet). */
export function guessSchoolKeyFromSheets(sheetNames: string[]): SheetGuess {
  const candidates = slotsNamedByTabs(sheetNames);
  if (candidates.length === 1) return { key: candidates[0], confidence: "sure", candidates };
  if (candidates.length > 1) return { key: null, confidence: "none", candidates };
  // Conflict Sheets by shape only: three or more short code-like tabs and nothing that names another slot. A
  // suggestion for the picker (the person confirms it), never a slot of its own.
  const tabs = sheetNames.map((n) => n.trim()).filter(Boolean);
  const codeLike = tabs.length >= 3 && tabs.every((n) => CODE_TAB.test(n) && !GENERIC_TAB.test(n));
  if (codeLike) return { key: "conflict_sheets", confidence: "likely", candidates };
  return { key: null, confidence: "none", candidates };
}

/** What a workbook's name and tabs say together: `key` only on a confident match (the name names one slot and the
 *  tabs agree or say nothing; or the tabs name one slot and the name says nothing). Otherwise null, with `suggested`
 *  (the one slot the evidence leans to, for the picker to preselect) and `why` (one sentence for the picker). */
export interface SchoolFileClassification {
  key: SchoolWorkbookKey | null;
  suggested: SchoolWorkbookKey | null;
  why: string | null;
}

const label = (key: SchoolWorkbookKey) => SCHOOL_SLOTS[key].label;
const labels = (keys: readonly SchoolWorkbookKey[]) => keys.map(label).join(" and ");

export function classifySchoolFileDetail(name: string, sheetNames?: string[]): SchoolFileClassification {
  const named = slotsNamedBy(name);
  const tabs = sheetNames?.length ? guessSchoolKeyFromSheets(sheetNames) : { key: null, confidence: "none" as const, candidates: [] as SchoolWorkbookKey[] };
  const sureTabs = tabs.confidence === "sure" ? tabs.key : null;
  const likelyTabs = tabs.confidence === "likely" ? tabs.key : null;
  if (named.length > 1) {
    return { key: null, suggested: sureTabs ?? likelyTabs, why: `Its name mentions both ${labels(named)}.` };
  }
  if (tabs.candidates.length > 1) {
    return { key: null, suggested: named[0] ?? null, why: `Its tabs name both ${labels(tabs.candidates)}.` };
  }
  const byName = named[0] ?? null;
  if (byName && sureTabs && byName !== sureTabs) {
    return { key: null, suggested: null, why: `Its name says ${label(byName)}; its tabs say ${label(sureTabs)}.` };
  }
  if (byName && likelyTabs && byName !== likelyTabs) {
    return { key: null, suggested: byName, why: `Its name says ${label(byName)}; its tabs look like ${label(likelyTabs)}.` };
  }
  if (byName) return { key: byName, suggested: byName, why: null };
  if (sureTabs) return { key: sureTabs, suggested: sureTabs, why: null };
  if (likelyTabs) return { key: null, suggested: likelyTabs, why: `Its name says nothing; its tabs look like ${label(likelyTabs)}.` };
  return { key: null, suggested: null, why: "Neither its name nor its tabs name a slot." };
}

export function classifySchoolFile(name: string, sheetNames?: string[]): SchoolWorkbookKey | null {
  return classifySchoolFileDetail(name, sheetNames).key;
}

/** The card error when a workbook's name or tabs say it belongs in another slot (QA U16; 2026-11-05: the name counts
 *  too, so Room_Capacity_F26.xlsx dropped on the Master sheet card is questioned even when its tabs say nothing):
 *  null when they agree with the slot or say nothing. The page offers "keep it here anyway" next to it. */
export function wrongSlotMessage(slot: SchoolWorkbookKey, sheetNames: string[], fileName = ""): string | null {
  const byTabs = guessSchoolKeyFromSheets(sheetNames);
  const byName = guessSchoolKey(fileName);
  const other = byTabs.confidence === "sure" && byTabs.key !== slot ? byTabs.key : byName && byName !== slot ? byName : null;
  if (!other) return null;
  const evidence =
    byTabs.confidence === "sure" && byTabs.key === other
      ? `tabs: ${sheetNames.slice(0, 6).join(", ")}${sheetNames.length > 6 ? ", …" : ""}`
      : "its name says so";
  return `This looks like the ${label(other)} workbook (${evidence}). Choose it in the ${label(other)} slot, or keep it here anyway.`;
}

export type SchoolRouteResult = {
  assigned: Partial<Record<SchoolWorkbookKey, number>>;
  /** The files that need a pick, in drop order. */
  unsure: number[];
  /** For a file in `unsure`: the slot the evidence leans to (the picker preselects it; the person confirms). */
  suggested: Partial<Record<number, SchoolWorkbookKey>>;
  /** For a file in `unsure`: why it was not routed, one sentence. */
  why: Partial<Record<number, string>>;
};

/** Route a multi-file drop. A file goes to a slot only on a confident match (classifySchoolFileDetail); an ambiguous
 *  name, a name and tabs that disagree, tabs that only look like a slot, and two files claiming one slot all go to
 *  `unsure` (the slot picker), each with why and, when there is one, a suggestion. Never two files in one slot. */
export function routeSchoolFiles(files: { name: string; sheets?: string[] }[]): SchoolRouteResult {
  const classified = files.map((f, index) => ({ index, ...classifySchoolFileDetail(f.name, f.sheets) }));
  const assigned: Partial<Record<SchoolWorkbookKey, number>> = {};
  const claims = new Map<SchoolWorkbookKey, number[]>();
  const unsure: number[] = [];
  const suggested: Partial<Record<number, SchoolWorkbookKey>> = {};
  const why: Partial<Record<number, string>> = {};
  for (const c of classified) {
    if (c.key) claims.set(c.key, [...(claims.get(c.key) ?? []), c.index]);
  }
  for (const c of classified) {
    const rivals = c.key ? claims.get(c.key) ?? [] : [];
    if (c.key && rivals.length === 1) {
      assigned[c.key] = c.index;
      continue;
    }
    unsure.push(c.index);
    if (c.key) {
      suggested[c.index] = c.key;
      const others = rivals.filter((i) => i !== c.index).map((i) => files[i].name);
      why[c.index] = `${others.length === 1 ? "Another file" : `${others.length} other files`} in this drop also look${others.length === 1 ? "s" : ""} like the ${label(c.key)} workbook (${others.join(", ")}).`;
    } else {
      if (c.suggested) suggested[c.index] = c.suggested;
      if (c.why) why[c.index] = c.why;
    }
  }
  return { assigned, unsure, suggested, why };
}

/** The picker's checks before its picks are applied (2026-11-05): two files given the same slot is refused with the
 *  files named, so a pick never silently replaces another pick of the same drop. Null when the picks are fine. */
export function slotPickProblem(picks: readonly { file: { name: string }; key: SchoolWorkbookKey | "" }[]): string | null {
  const bySlot = new Map<SchoolWorkbookKey, string[]>();
  for (const p of picks) if (p.key) bySlot.set(p.key, [...(bySlot.get(p.key) ?? []), p.file.name]);
  const clashes = [...bySlot.entries()].filter(([, names]) => names.length > 1);
  if (!clashes.length) return null;
  return clashes.map(([key, names]) => `${names.join(" and ")} were both given the ${label(key)} slot; a slot takes one file.`).join(" ");
}

export function csvAsFile(name: string, csv: string): File | null {
  if (!csv.trim()) return null;
  return new File([csv], name, { type: "text/csv" });
}

/** Map engine CSVs into the five upload slots (rooms stay informational). */
export function bundleSlotFiles(res: SchoolBundleResult): Partial<Record<FileKind, File>> {
  const out: Partial<Record<FileKind, File>> = {};
  const sections = csvAsFile("sections.csv", res.sectionsCsv);
  const programs = csvAsFile("programs.csv", res.programsCsv);
  const students = csvAsFile("students.csv", res.studentsCsv);
  const exemptions = csvAsFile("exemptions.csv", res.exemptionsCsv);
  const settings = csvAsFile("program_settings.csv", res.programSettingsCsv ?? ""); // #112: unit targets from the map
  if (sections) out.sections = sections;
  if (programs) out.programs = programs;
  if (settings) out.program_settings = settings;
  if (students) out.students = students;
  if (exemptions) out.exemptions = exemptions;
  return out;
}

/** Human-readable convert warnings: unresolved OR/choices, TBA, synthetic IDs, room count. The errors are not
 *  repeated here (they are shown once, under Build); a placement group or OR block the converter already warned
 *  about is not re-added in other words (QA F18). */
export function bundleWarningLines(res: SchoolBundleResult): string[] {
  const lines: string[] = [];
  for (const w of res.warnings) lines.push(w);
  const warned = (...needles: string[]) => res.warnings.some((w) => needles.every((n) => w.includes(n)));
  for (const c of res.unresolvedChoices) {
    if (warned(`[${c.program}]`, "exactly one", ...c.courses)) continue;
    lines.push(
      `Placement group [${c.program}]: exactly one of ${c.courses.join(" / ")} (${c.label})`,
    );
  }
  for (const g of res.orGroups) {
    if (warned(`[${g.sheet}]`, "OR group", ...g.members)) continue;
    lines.push(
      `Conflict Sheets OR [${g.sheet}] ${g.label}: ${g.members.join(", ")} (exactly one alternative)`,
    );
  }
  for (const n of res.notes ?? []) lines.push(n);
  for (const c of res.softConstraints ?? []) {
    lines.push(`Soft constraint (${c.kind}): prefer not ${c.avoidSections.join(", ")} if in ${c.ifCourses.join(", ")}`);
  }
  if (res.summary.rooms > 0) {
    lines.push(`Room capacity: ${res.summary.rooms} room(s) joined onto section seat limits.`);
  }
  // De-dupe while keeping order (engine already warns on OR/unresolved; we may repeat for clarity).
  const seen = new Set<string>();
  return lines.filter((l) => {
    if (seen.has(l)) return false;
    seen.add(l);
    return true;
  });
}

export function bundleSummaryLine(res: SchoolBundleResult): string {
  const s = res.summary;
  const sectionBit =
    s.distinctSections && s.distinctSections !== s.sections
      ? `${s.sections} section row(s) (${s.distinctSections} distinct)`
      : `${s.sections} section row(s)`;
  const parts = [
    sectionBit,
    `${s.programCoreRows} program-core row(s)`,
    `${s.students} student(s)`,
    `${s.exemptions} exemption(s)`,
  ];
  // One number Erin can act on: the panel lists one item per program and set of alternatives, merging the
  // curriculum rows and the Conflict Sheets OR blocks, so it is smaller than the two raw counts.
  const items = s.choiceItems ?? res.choiceItems?.length ?? 0;
  if (items || s.unresolvedChoices || s.orGroups) {
    const from = [
      s.unresolvedChoices ? `${s.unresolvedChoices} curriculum row(s)` : "",
      s.orGroups ? `${s.orGroups} Conflict Sheets OR block(s)` : "",
    ]
      .filter(Boolean)
      .join(" and ");
    parts.push(
      // review (2026-11-21): nothing waits on them. Round 4: this line is written from the convert alone, before the
      // check says which choices are requirements of their program, so it promises no first course (a choice found on
      // the Conflict Sheets only may add no course); the panel below says what each takes with no pick
      `${items} either-or choice(s), listed below with what each takes if you pick nothing (from ${from || "the files"}; the same choice on several rows or in both files is listed once)`,
    );
  }
  if (s.rooms) parts.push(`${s.rooms} room(s)`);
  // 2026-11-20 (the build plan 4): the preferences the build may use (Upload's Preferences panel says the rest)
  const prefs = s.preferences ?? 0;
  if (prefs > 0) parts.push(`${prefs} preference${prefs === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

/** The "Programs in this file" notice: one line per program with students, led (#121, QA U04) by how many of the
 *  programs the Curriculum map and Conflict Sheets name have students here and which have none. The named programs
 *  are the `program` column of the convert's programs table (already mapped), so a halved Master reads "6 of 12
 *  programs have students in this file; no students for: AIM, …". No programs table (an older engine, no Curriculum
 *  map or Conflict Sheets): the per-program lines only; no students at all (no Master yet): no lines. Codes only, so the line stays under the snapshot's clip. */
export function detectedProgramLines(res: Pick<SchoolBundleResult, "studentsByProgram" | "programsCsv">): string[] {
  const counts = res.studentsByProgram ?? {};
  const lines = Object.entries(counts)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, n]) => `${name}: ${n} student${n === 1 ? "" : "s"} in this file`);
  if (!lines.length) return lines; // no Master read (or no students in it): no notice, as before
  const rows = res.programsCsv?.trim() ? parseCsv(res.programsCsv) : [];
  const col = rows[0]?.findIndex((h) => /^program$/i.test(h.trim())) ?? -1;
  if (col < 0) return lines;
  const named = [...new Set(rows.slice(1).map((r) => (r[col] ?? "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (!named.length) return lines;
  const without = named.filter((p) => !counts[p]);
  const have = named.length - without.length;
  const lead = without.length
    ? `${have} of ${named.length} programs have students in this file; no students for: ${without.join(", ")}`
    : `All ${named.length} programs the files name have students in this file`;
  return [lead, ...lines];
}

/** Short / ambiguous Master codes that must be confirmed (MS, MS-DC, MS3 → MSPPM). */
export const GUESSED_PROGRAM_CODES = new Set(["MS", "MS3", "MS-DC", "MSDC"]);

export function isGuessedProgramCode(code: string): boolean {
  return GUESSED_PROGRAM_CODES.has(code.trim().toUpperCase());
}

export type CodeConfidence = "exact" | "guessed" | "unknown";

/** How sure the converter is of each program-code mapping, one place for the switch (QA U02): the engine's own
 *  `programMapConfidence` when it sends one; until then its guessedTracks / unknownTracks and the fixed list above.
 *  Only "exact" codes are applied without a pick. */
export function programCodeConfidence(
  res: Pick<SchoolBundleResult, "programMap" | "programMapConfidence" | "guessedTracks" | "unknownTracks">,
): Record<string, CodeConfidence> {
  const out: Record<string, CodeConfidence> = {};
  const map = res.programMap ?? {};
  const guessed = new Set(res.guessedTracks ?? []);
  const unknown = new Set(res.unknownTracks ?? []);
  for (const code of Object.keys(map)) {
    const sent = res.programMapConfidence?.[code];
    if (sent) out[code] = sent;
    else if (!map[code] || unknown.has(code)) out[code] = "unknown";
    else if (guessed.has(code) || isGuessedProgramCode(code)) out[code] = "guessed";
    else out[code] = "exact";
  }
  for (const code of unknown) out[code] ??= "unknown";
  return out;
}

/** The confidence restored with a saved convert (the page opened again from the sidebar, or a reload): what the
 *  convert recorded for each code. A code whose confidence was not recorded counts as guessed, never exact, so it
 *  waits for a pick again instead of being applied as the engine guessed it. */
export function restoredCodeConfidence(snap: {
  programMap: Record<string, string>;
  unknownTracks: readonly string[];
  programMapConfidence?: Record<string, CodeConfidence>;
}): Record<string, CodeConfidence> {
  const unknown = new Set(snap.unknownTracks);
  const recorded: Record<string, CodeConfidence> = {};
  for (const code of Object.keys(snap.programMap)) {
    recorded[code] = snap.programMapConfidence?.[code] ?? (!snap.programMap[code] || unknown.has(code) ? "unknown" : "guessed");
  }
  return programCodeConfidence({ programMap: snap.programMap, unknownTracks: [...snap.unknownTracks], programMapConfidence: recorded });
}

/** The map applied to the students CSV: exact codes as the engine mapped them; a guessed or unknown code only once
 *  it has a confirmed pick. A pick always wins over the engine's guess. A code with no known confidence counts as
 *  guessed. */
export function effectiveProgramMap(
  map: Record<string, string>,
  confidence: Record<string, CodeConfidence>,
  picks: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const code of new Set([...Object.keys(confidence), ...Object.keys(map)])) {
    const pick = picks[code];
    if (pick) out[code] = pick;
    else if (confidence[code] === "exact" && map[code]) out[code] = map[code];
  }
  return out;
}

/** Guessed or unknown codes with no pick yet: Build waits for them (QA U03). */
export function pendingProgramCodes(confidence: Record<string, CodeConfidence>, picks: Record<string, string>): string[] {
  return Object.keys(confidence)
    .filter((code) => confidence[code] !== "exact" && !picks[code])
    .sort((a, b) => a.localeCompare(b));
}

export function programCodeCounts(
  confidence: Record<string, CodeConfidence>,
  picks: Record<string, string>,
): { confirmed: number; pending: number } {
  const pending = pendingProgramCodes(confidence, picks).length;
  return { confirmed: Object.keys(confidence).length - pending, pending };
}

export const programCodesTitle = (counts: { confirmed: number; pending: number }): string =>
  `Program codes · ${counts.confirmed} confirmed · ${counts.pending} need you`;

/** Picks worth keeping: those for codes the converter still lists (an old code's pick is dropped). */
export function picksForCodes(picks: Record<string, string>, codes: readonly string[]): Record<string, string> {
  const keep = new Set(codes);
  return Object.fromEntries(Object.entries(picks).filter(([code, pick]) => pick && keep.has(code)));
}

const SEASON_WORD: Record<string, Season> = { fall: "Fall", autumn: "Fall", spring: "Spring", summer: "Summer" };
const SEASON_SHORT: Record<string, Season> = { f: "Fall", fa: "Fall", s: "Spring", sp: "Spring", su: "Summer" };

/** "Fall 2025", "Spring '26" or "F26" → the season and year it names; null when the text names no term. */
export function parseTermHint(text: string): { season: Season; year: number } | null {
  const year = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
  const word = /\b(fall|autumn|spring|summer)\s*[-'’]?\s*(\d{4}|\d{2})\b/i.exec(text);
  if (word) return { season: SEASON_WORD[word[1].toLowerCase()], year: year(word[2]) };
  const short = /\b(FA|SP|SU|F|S)[-']?(\d{2}|\d{4})\b/.exec(text);
  if (short) return { season: SEASON_SHORT[short[1].toLowerCase()], year: year(short[2]) };
  return null;
}

/** One line per other term the files name (QA W12): "The Curriculum map says Fall 2025; this term is Fall 2026." */
export function termHintNotices(
  hints: readonly { source: string; text: string }[] | undefined,
  term: { season: Season; year: number },
): string[] {
  if (!hints?.length) return [];
  const bySaid = new Map<string, string[]>();
  for (const h of hints) {
    const parsed = parseTermHint(h.text);
    if (!parsed || (parsed.season === term.season && parsed.year === term.year)) continue;
    const said = `${parsed.season} ${parsed.year}`;
    const source = SCHOOL_SLOTS[h.source as SchoolWorkbookKey]?.label ?? h.source;
    const list = bySaid.get(said) ?? [];
    if (!list.includes(source)) list.push(source);
    bySaid.set(said, list);
  }
  return [...bySaid.entries()].map(([said, sources]) => {
    const who = sources.length === 1 ? `The ${sources[0]} says` : `The ${sources.join(" and the ")} say`;
    return `${who} ${said}; this term is ${term.season} ${term.year}.`;
  });
}

/** The source of a hint read from a file name ("Master sheet file name"), as the converter names it. */
export const isFileNameHint = (h: { source: string }): boolean => / file name$/.test(h.source);

/** Build's one question when a workbook's file name names another term (round 8.1, B2): "The Master sheet file name
 *  says Spring 2025; this term is Fall 2026. Build anyway?". Null when no file name disagrees with the term. A term
 *  word inside a sheet (a Curriculum map banner) stays a notice only. */
export function termHintQuestion(
  hints: readonly { source: string; text: string }[] | undefined,
  term: { season: Season; year: number },
): { title: string; body: string; confirmLabel: string; cancelLabel: string } | null {
  const named = (hints ?? []).filter(isFileNameHint);
  const lines = termHintNotices(named, term);
  if (!lines.length) return null;
  // the title counts the files whose names disagree, not the sentences (two files can say one term, one file two)
  const files = new Set(
    named
      .filter((h) => {
        const said = parseTermHint(h.text);
        return !!said && (said.season !== term.season || said.year !== term.year);
      })
      .map((h) => h.source),
  );
  return {
    title: files.size === 1 ? "This file may be for another term" : "These files may be for another term",
    body: `${lines.join("\n")} Build anyway?`,
    confirmLabel: "Build anyway",
    cancelLabel: "Go back",
  };
}

/** Rewrite only the program column. Parsed as real CSV: a quoted name with a comma ("Doe, Jane") used to shift the
 *  columns, so that student kept the raw track code. */
export function applyProgramMap(studentsCsv: string, map: Record<string, string>): string {
  if (!studentsCsv.trim()) return studentsCsv;
  const [header, ...rows] = parseCsv(studentsCsv);
  const pi = (header ?? []).findIndex((h) => /^program$/i.test(h.trim()));
  if (pi < 0) return studentsCsv;
  // the code as uploaded stays on the row (the engine's `track` column) when a pick changes the program
  const ti = (header ?? []).findIndex((h) => /^track$/i.test(h.trim()));
  for (const cols of rows) {
    const raw = (cols[pi] ?? "").trim();
    if (map[raw] && map[raw] !== raw) {
      if (ti >= 0 && !(cols[ti] ?? "").trim()) cols[ti] = raw;
      cols[pi] = map[raw];
    }
  }
  return toCsv([header, ...rows]);
}
