// Pure helpers shared by /results, /review and /grid. One runtime import (units.ts freedCourses, review 2026-11-21);
// logic.test.mjs loads ts-resolve first so Node's type stripping finds it.
import { freedCourses } from "@/lib/units";
import type {
  Assignment,
  Dataset,
  DatasetMeta,
  FileKind,
  Mini,
  Section,
  SectionRow,
  StudentRow,
  Unplaced,
} from "@/lib/types";

export const MINI_SHORT: Record<Mini, string> = { "1": "M1", "2": "M2", F: "Full" };
export const MINI_TONE = { "1": "m1", "2": "m2", F: "full" } as const;

const meetingDays = (m: { days?: string } | null | undefined) => (typeof m?.days === "string" ? m.days : "");
/** Two sections clash when they share a mini (full overlaps both) and overlap in time on a day other than Friday. A
 *  Friday overlap is permitted (the owner's rule, 2026-11-05). Twin of final-check.ts clash (this file takes type-only
 *  imports so its test runs on bare Node). */
export function clash(a: Section, b: Section): boolean {
  if (a.mini !== b.mini && a.mini !== "F" && b.mini !== "F") return false;
  return (a.meetings ?? []).some((m) =>
    (b.meetings ?? []).some(
      (n) => [...meetingDays(m)].some((d) => d !== "F" && meetingDays(n).includes(d)) && m.start < n.end && n.start < m.end,
    ),
  );
}

/** Every clashing pair among one student's sections. */
export function clashes(sections: Section[]): [Section, Section][] {
  const out: [Section, Section][] = [];
  sections.forEach((a, i) => sections.slice(i + 1).forEach((b) => clash(a, b) && out.push([a, b])));
  return out;
}

/** Flagged time-conflict overrides for Results: student, overridden course/section, the other section. */
export function flaggedConflicts(
  sections: Section[],
  assignments: Assignment[],
  preferKeys: Iterable<string> = [],
) {
  const byKey = new Map(sections.map((s) => [`${s.course} ${s.section}`, s]));
  const preferred = new Set(preferKeys);
  const byStudent = new Map<string, string[]>();
  for (const [aid, , key, locked] of assignments) {
    if (!byStudent.has(aid)) byStudent.set(aid, []);
    byStudent.get(aid)!.push(key);
    if (locked) preferred.add(key);
  }
  const rows: { student: string; course: string; section: string; conflictsWith: string }[] = [];
  for (const [student, keys] of byStudent) {
    const mine = keys.map((k) => byKey.get(k)).filter((s): s is Section => !!s);
    for (const [a, b] of clashes(mine)) {
      const aKey = `${a.course} ${a.section}`;
      const bKey = `${b.course} ${b.section}`;
      const flip = preferred.has(bKey) && !preferred.has(aKey);
      const course = flip ? b : a;
      const other = flip ? a : b;
      rows.push({
        student,
        course: course.course,
        section: `${course.course} ${course.section}`,
        conflictsWith: `${other.course} ${other.section}`,
      });
    }
  }
  return rows;
}

/** Contract §3: the version of kind K in dataset D = distinct inputs[K].sha256 among datasets uploaded up to D. */
export function inputVersions(datasets: DatasetMeta[], id: string): [FileKind, number][] {
  const me = datasets.find((d) => d.id === id);
  if (!me) return [];
  const upTo = datasets.filter((d) => d.uploadedAt <= me.uploadedAt);
  return (Object.keys(me.inputs) as FileKind[]).map((k) => [
    k,
    new Set(upTo.map((d) => d.inputs[k]?.sha256).filter(Boolean)).size,
  ]);
}

/** The engine places courses with the fewest sections first, most demand breaking ties (engine.course_order). */
export function scarcest(sections: Section[], assignments: Assignment[], unplaced: Unplaced[]) {
  const n = new Map<string, number>();
  sections.forEach((s) => n.set(s.course, (n.get(s.course) ?? 0) + 1));
  const demand = new Map<string, number>();
  [...assignments, ...unplaced].forEach(([, c]) => demand.set(c, (demand.get(c) ?? 0) + 1));
  return [...demand]
    .filter(([c]) => n.has(c))
    .map(([course, students]) => ({ course, sections: n.get(course)!, students }))
    .sort((a, b) => a.sections - b.sections || b.students - a.students || a.course.localeCompare(b.course));
}

/** Actual first-to-last class span, evaluated separately for each mini and day. */
export function longDayDetails(sections: Section[], limit: number) {
  const out: { mini: string; day: string; start: number; end: number; sections: string[] }[] = [];
  for (const mini of ["1", "2"]) {
    for (const day of "MTWRFSU") {
      const meetings = sections.filter(s => s.mini === "F" || s.mini === mini)
        .flatMap(s => s.meetings.filter(m => m.days.includes(day)).map(m => ({ ...m, key: `${s.course} ${s.section}` })));
      if (!meetings.length) continue;
      const start = Math.min(...meetings.map(m => m.start));
      const end = Math.max(...meetings.map(m => m.end));
      if (end - start > limit) out.push({ mini, day, start, end, sections: [...new Set(meetings.map(m => m.key))] });
    }
  }
  return out;
}

/** Seat counts from the cached run so Results/Grid can paint before the engine report returns. PR 3 (2026-11-10): no
 *  target and no spread here (both null): the engine's (balance.targets / course_gap, by typed max within each room's
 *  reach) are the only ones, shown once its report has arrived; this file's own seats-proportional copy could disagree. */
export function localSectionRows(sections: Section[], assignments: Assignment[]): SectionRow[] {
  const assigned = new Map<string, number>();
  for (const [, , key] of assignments) assigned.set(key, (assigned.get(key) ?? 0) + 1);
  return sections.map((s) => {
    const key = `${s.course} ${s.section}`;
    const n = assigned.get(key) ?? 0;
    const existing = s.enrolled ?? 0;
    const cap = s.capacity || null;
    const total = n + existing;
    return {
      key,
      course: s.course,
      title: s.title,
      section: s.section,
      mini: s.mini,
      times: [...new Set((s.meetings ?? []).map((m) => `${m.days} ${m.start}-${m.end}`))].join("; "), // once per time (round 2 re-review)
      assigned: n,
      existingEnrolled: existing,
      totalLoad: total,
      target: null,
      capacity: cap,
      overCapacity: cap !== null && total > cap,
      courseSpread: null,
    };
  });
}

export interface SpreadCause {
  /** The course with the largest spread. */
  course: string;
  /** Its section furthest above its share ("A1"). */
  section: string;
  /** Locked rows of this run in that section (the 4th field of an assignment): the Master sheet's kept letters, staff
   *  moves, approved requests, Ask applies and rows kept from an earlier run all lock, so it never says which. */
  locked: number;
  /** Seats held there before this run (prior enrollment). */
  prior: number;
}

/** What sits in the worst course's fullest section (round 8.1, B4): for the course with the largest spread, the section
 *  furthest above its share, counting its locked rows and the seats taken there before this run. Information only:
 *  the tile is coloured by SPREAD_OK alone, as on the Dashboard and in History. Null when there are no sections. */
export function spreadCause(rows: readonly SectionRow[], assignments: readonly Assignment[]): SpreadCause | null {
  // PR 3: rows without the engine's report (no target, no spread) have no worst course yet
  const worst = rows.reduce<SectionRow | null>((w, r) => (r.courseSpread !== null && (!w || r.courseSpread > (w.courseSpread ?? -1)) ? r : w), null);
  if (!worst) return null;
  const above = (r: SectionRow) => r.totalLoad - (r.target ?? 0);
  const top = rows.filter((r) => r.course === worst.course).reduce((a, b) => (above(b) > above(a) ? b : a));
  return {
    course: worst.course,
    section: top.section,
    locked: assignments.filter(([, , key, isLocked]) => isLocked && key === top.key).length,
    prior: top.existingEnrolled ?? 0,
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The tail of the Results spread tile: " · in A1: 11 locked rows, 10 seats taken before this run" (either part only
 *  when it is not 0), "" when neither. Worded as what is in that section, not why the spread is what it is (round 8.2,
 *  review §4.4: at a spread of 1, "A1: 3 locked rows, 3 seats" read like a cause); the page shows it only while the
 *  spread is above SPREAD_OK. */
export function spreadNote(cause: Pick<SpreadCause, "section" | "locked" | "prior"> | null): string {
  if (!cause) return "";
  const parts = [
    cause.locked ? plural(cause.locked, "locked row", "locked rows") : "",
    cause.prior ? `${plural(cause.prior, "seat", "seats")} taken before this run` : "",
  ].filter(Boolean);
  return parts.length ? ` · in ${cause.section}: ${parts.join(", ")}` : "";
}

/** Student list from the cached run so the Students page can render while the engine check is in flight. */
export function localStudentRows(
  dataset: Dataset,
  assignments: Assignment[],
  unplaced: Unplaced[],
  maxDaySpanMinutes: number,
): StudentRow[] {
  const byKey = new Map(dataset.sections.map((s) => [`${s.course} ${s.section}`, s]));
  const byStudent = new Map<string, Section[]>();
  for (const [aid, , key] of assignments) {
    const sec = byKey.get(key);
    if (sec) byStudent.set(aid, [...(byStudent.get(aid) ?? []), sec]);
  }
  const unplacedOf = new Map<string, string[]>();
  for (const [aid, course] of unplaced) {
    unplacedOf.set(aid, [...(unplacedOf.get(aid) ?? []), course]);
  }
  const prog = new Map(dataset.programs.map((p) => [p.name, p]));
  return dataset.students.map((st) => {
    const secs = byStudent.get(st.andrewId) ?? [];
    const units = secs.reduce((n, s) => n + (s.units || 0), 0);
    const mini1 = secs.filter((s) => s.mini === "1" || s.mini === "F").reduce((n, s) => n + (s.units || 0), 0);
    const mini2 = secs.filter((s) => s.mini === "2" || s.mini === "F").reduce((n, s) => n + (s.units || 0), 0);
    const p = prog.get(st.program);
    const exemptions = dataset.exemptions[st.andrewId] ?? [];
    // review (2026-11-21): only an exemption that waives its course frees units (units.ts freedCourses)
    const freed = freedCourses(dataset, st.andrewId, st.program).reduce((n, c) => n + (dataset.sections.find((s) => s.course === c)?.units ?? 0), 0);
    // A target of 0 is "no unit target on file" (the school workbooks carry no program settings), not a target of
    // zero units: null, as the engine's student report says None (round 8, QA F17).
    const target = p?.coreUnitTarget || null;
    return {
      andrewId: st.andrewId,
      name: st.name,
      program: st.program,
      scheduledUnits: units,
      coreUnitTarget: target,
      unitsVsTarget: target === null ? null : units + freed - target,
      electiveUnitsOpen: p?.electiveUnits ?? null,
      exemptions: exemptions.join(", "),
      freedUnitsFromExemptions: freed,
      mini1Units: mini1,
      mini2Units: mini2,
      longDays: longDayDetails(secs, maxDaySpanMinutes).length,
      unplacedCourses: (unplacedOf.get(st.andrewId) ?? []).join(", "),
      softCost: 0,
    };
  });
}

/** Whether any student has a unit target on file (round 8, QA F17). When none does, a "units vs target" column has
 *  nothing to say for anyone and the page hides it instead of showing a dash on every row. */
export const hasUnitTargets = (rows: readonly { coreUnitTarget?: number | null }[]): boolean =>
  rows.some((r) => r.coreUnitTarget != null);

export interface ProgramStat {
  name: string;
  students: number;
  placed: number;
  needsAttention: number;
  attentionNote: string;
}

/** "38 students · 0 fully placed · 38 need 93-861 (no sections offered this term)": the one summary line under the
 *  program filter. Never inside a <select> option (shared.tsx ProgramBar). */
export function programSummary(row: { students: number; placed: number; needsAttention: number; attentionNote: string }): string {
  const bits = [`${row.students} student${row.students === 1 ? "" : "s"}`, `${row.placed} fully placed`];
  if (row.needsAttention) bits.push(row.attentionNote || `${row.needsAttention} need attention`);
  return bits.join(" · ");
}

/** The short option label: "MEIM · 38 students". */
export const programOptionLabel = (p: { name: string; students: number }): string =>
  `${p.name} · ${p.students} student${p.students === 1 ? "" : "s"}`;

/** Every program together, for the "All programs" summary. */
export function allProgramsStat(stats: ProgramStat[]): ProgramStat {
  const top = stats
    .filter((p) => p.attentionNote)
    .slice()
    .sort((a, b) => b.needsAttention - a.needsAttention)[0];
  return {
    name: "All programs",
    students: stats.reduce((n, p) => n + p.students, 0),
    placed: stats.reduce((n, p) => n + p.placed, 0),
    needsAttention: stats.reduce((n, p) => n + p.needsAttention, 0),
    attentionNote: top?.attentionNote ?? "",
  };
}

export function attentionNoteFor(unplaced: Unplaced[], studentIds: Iterable<string>): string {
  const want = new Set(studentIds);
  const mine = unplaced.filter((u) => want.has(u[0]));
  if (!mine.length) return "";
  const by = new Map<string, Set<string>>();
  for (const [aid, course, reason] of mine) {
    const key = `${course} (${reason})`;
    const set = by.get(key) ?? new Set();
    set.add(aid);
    by.set(key, set);
  }
  let top: { key: string; n: number } | null = null;
  for (const [key, set] of by) {
    if (!top || set.size > top.n) top = { key, n: set.size };
  }
  return top ? `${top.n} need ${top.key}` : "";
}

/** Per-program counts for the shared picker on Results / Adjust / Grid.
 *  `placed` is fully placed: has at least one assignment and no leftover request. */
export function programStats(
  dataset: Dataset,
  assignments: Assignment[],
  unplaced: Unplaced[],
): ProgramStat[] {
  const byProgram = new Map<string, { students: Set<string>; assigned: Set<string>; attention: Set<string> }>();
  const ensure = (name: string) => {
    let row = byProgram.get(name);
    if (!row) {
      row = { students: new Set(), assigned: new Set(), attention: new Set() };
      byProgram.set(name, row);
    }
    return row;
  };
  for (const p of dataset.programs) ensure(p.name);
  const programOf = new Map(dataset.students.map((s) => [s.andrewId, s.program]));
  for (const st of dataset.students) ensure(st.program).students.add(st.andrewId);
  for (const [aid] of assignments) {
    const prog = programOf.get(aid);
    if (prog) ensure(prog).assigned.add(aid);
  }
  for (const [aid] of unplaced) {
    const prog = programOf.get(aid);
    if (prog) ensure(prog).attention.add(aid);
  }
  return [...byProgram.entries()]
    .map(([name, row]) => {
      const placed = [...row.students].filter((id) => row.assigned.has(id) && !row.attention.has(id)).length;
      return {
        name,
        students: row.students.size,
        placed,
        needsAttention: row.attention.size,
        attentionNote: attentionNoteFor(unplaced, row.attention),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** "95-703 · Database Management": a course as the Results course filter lists it (round 9, QA U8), the code alone when
 *  the sections file gives no title. */
export const courseLabel = (code: string, title?: string | null): string => (title?.trim() ? `${code} · ${title.trim()}` : code);

/** One entry per course for the Results course filter, sorted by code: its code and "code · title". */
export function courseChoices(rows: readonly { course: string; title?: string | null }[]): { code: string; label: string }[] {
  const titles = new Map<string, string>();
  for (const r of rows) if (!titles.get(r.course)) titles.set(r.course, r.title?.trim() ?? "");
  return [...titles].sort(([a], [b]) => a.localeCompare(b)).map(([code, title]) => ({ code, label: courseLabel(code, title) }));
}

/** Round 9 (QA U8): the searchable course filter. Empty matches every row; a picked entry ("95-703 · Database
 *  Management") or a typed code matches that course only; any other text matches a row whose code or title contains it,
 *  ignoring case ("datab", "95-7"), or whose "code · title" label does (a picked entry, partly edited). */
export function courseMatcher(
  query: string,
  choices: readonly { code: string; label: string }[],
): (row: { course: string; title?: string | null }) => boolean {
  const q = query.trim().toLowerCase();
  if (!q) return () => true;
  const exact = choices.find((c) => c.label.toLowerCase() === q || c.code.toLowerCase() === q);
  if (exact) return (row) => row.course === exact.code;
  // round 9 (review): the label's " · " form too, so a picked entry edited down ("95-703 · Database Manage") still finds
  // its course; the space form keeps "703 database" working
  return (row) => `${courseLabel(row.course, row.title)}\n${row.course} ${row.title ?? ""}`.toLowerCase().includes(q);
}
