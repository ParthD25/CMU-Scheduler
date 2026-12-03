// PR 4a.1 (GAP 3): the engine writes an unplaced row's reason at build time ("no seat: every section of 90-777 is full
// — A1 full (50 / 50 in HBH 1202 (50 seats))"). The text stays the row's id (problem-id.ts unplacedProblemId: an
// acknowledgement names it), but a room lowered on the Rooms page, or a later save, makes its numbers stale. The line
// a page SHOWS is worked out again from the seats and placements on screen ("A1 full now: 50 / 40 (HBH 1202 has 45
// seats)"); when that can't be done, the stored text with "(at build, Run #N)" after it. Only a reason about seats and
// fit is recomputed: "choice needed", "no sections offered this term", "added from Ask" and the like don't go stale.
// PR 4a.1 review (MAJOR 3): a group of students (the problem table's row, keyed by course and stored reason) is shown
// the course's line only (groupReasonLine: each section full now or with seats free, never one student's clashes);
// each student's own clash goes on that student's row (ownClashLine). One student's line (Review, Results' peek) keeps
// both (reasonLine).
// Pure: no Firebase, no React (Students/Review, Results' "Needs attention", the Dashboard's table, node:test).
import { clash, sectionMap } from "./final-check";
import { hasSeat, sectionGroupLoads, seatsLeftOf, type OverMaxSection } from "./over-max";
import { buildMayFill } from "./section-kind";
import type { Assignment, Dataset, Section } from "./types";

/** The engine's seat and fit reasons (engine._unplaced_reason): "no seat…", "none of the N sections fit…",
 *  "section(s) X are free now". EGM review (2026-11-11): never the fire limit's ("no seat: HBH A301 is full on … (150
 *  seats); the room can't be overfilled"): it names the room and the moment the build kept at its seats, which the
 *  sections' seats on screen don't say, so it is shown as it is. */
const SEAT_REASON = /^(no seat\b|none of the \d+ sections? fit\b|sections? .+ (?:is|are) free now$)/;
/** engine.py FIRE_REASON: the words of a row the fire limit left out of a full room. */
const FIRE_REASON = "the room can't be overfilled";
export const isSeatReason = (reason: string): boolean => SEAT_REASON.test(reason) && !reason.includes(FIRE_REASON);

/** engine.LEFT_OUT_HEAD: the stored reason's own note of the sections the build did not use (" (not used by this
 *  build: B has no set time)"), kept after a recomputed line so the person still sees why those sections are not
 *  offered (review, 2026-11-20). "" when the stored reason has none. */
const LEFT_OUT_HEAD = " (not used by this build: ";
const leftOutClause = (stored: string): string => {
  const i = stored.lastIndexOf(LEFT_OUT_HEAD);
  return i >= 0 && stored.endsWith(")") ? stored.slice(i) : "";
};

/** The sections in `week` that clash Monday to Thursday with `s`, as "95-703 A". */
const clashesOf = (s: Section, week: readonly Section[]): string[] =>
  week.filter((w) => clash(s, w)).map((w) => `${w.course} ${w.section}`);

/** What each section of `course` is now, for `andrewId` when given (the sections that clash with their other courses
 *  are named), joined by "; ". null when the course has no section in this dataset. `loads` when the caller has them. */
export function reasonNow(
  ds: Pick<Dataset, "sections" | "recordsMax">,
  assignments: readonly Assignment[],
  course: string,
  andrewId?: string,
  loads?: ReadonlyMap<string, OverMaxSection>,
  placeTba = true,
): string | null {
  // 2026-11-20: a Z section is never named as a place to go (the build never places a student there); a course with
  // only Z sections keeps its stored reason. Review: with the run's TBA answer "no" (`placeTba` false), nor is a
  // section with no set time (buildMayFill)
  const options = ds.sections.filter((s) => s.course === course && buildMayFill(s, placeTba));
  if (!options.length) return null;
  const all = loads ?? sectionGroupLoads(ds.sections, assignments, ds.recordsMax);
  const secs = sectionMap(ds);
  const week = andrewId ? assignments.filter((r) => r[0] === andrewId && r[1] !== course).map((r) => secs.get(r[2])).filter((s): s is NonNullable<typeof s> => !!s) : [];
  const parts = options.map((s) => {
    const g = all.get(`${s.course} ${s.section}`);
    if (!g) return null;
    if (!hasSeat(g)) {
      const max = g.ownMax || g.capacity;
      const room = g.roomSeats ? ` (${g.room} has ${g.roomSeats} seats${g.sharedWith.length ? `, shared with ${g.sharedWith.join(", ")}` : ""})` : "";
      return `${s.section} full now: ${g.load} / ${max || "no max"}${room}`;
    }
    const blockers = clashesOf(s, week);
    if (blockers.length) return `${s.section} clashes with ${blockers.join(", ")}`;
    const left = seatsLeftOf(g);
    return `${s.section} has ${left === null ? "a seat" : `${left} seat${left === 1 ? "" : "s"}`} free now`;
  });
  return parts.every((p) => p !== null) ? parts.join("; ") : null;
}

/** One student's own clash for an unplaced `course` (PR 4a.1 review, MAJOR 3): the sections of the course with a seat
 *  now that clash with that student's other sections, "A2 clashes with 95-703 A" (joined by "; "). null when none does,
 *  or the course has no section here. The problem table's row note: the group's Why is the course's only. */
export function ownClashLine(
  ds: Pick<Dataset, "sections" | "recordsMax">,
  assignments: readonly Assignment[],
  course: string,
  andrewId: string,
  loads?: ReadonlyMap<string, OverMaxSection>,
  placeTba = true,
): string | null {
  const all = loads ?? sectionGroupLoads(ds.sections, assignments, ds.recordsMax);
  const secs = sectionMap(ds);
  const week = assignments.filter((r) => r[0] === andrewId && r[1] !== course).map((r) => secs.get(r[2])).filter((s): s is NonNullable<typeof s> => !!s);
  const parts = ds.sections
    .filter((s) => s.course === course && buildMayFill(s, placeTba))
    .flatMap((s) => {
      const g = all.get(`${s.course} ${s.section}`);
      const blockers = g && hasSeat(g) ? clashesOf(s, week) : [];
      return blockers.length ? [`${s.section} clashes with ${blockers.join(", ")}`] : [];
    });
  return parts.length ? parts.join("; ") : null;
}

/** The line a page shows for ONE student's stored reason: recomputed when it is a seat or fit reason and can be (with
 *  that student's clashes), else the stored text, with "(at build, Run #N)" after a seat reason that could not be
 *  worked out again. A group of students reads groupReasonLine. */
export function reasonLine(
  ds: Pick<Dataset, "sections" | "recordsMax"> | null,
  assignments: readonly Assignment[],
  row: readonly [string, string, string],
  runNumber?: number | null,
  loads?: ReadonlyMap<string, OverMaxSection>,
  placeTba = true,
): string {
  const [aid, course, stored] = row;
  if (!isSeatReason(stored)) return stored;
  const now = ds ? reasonNow(ds, assignments, course, aid, loads, placeTba) : null;
  return now ? now + leftOutClause(stored) : `${stored} (at build${runNumber ? `, Run #${runNumber}` : ""})`;
}

/** The Why of a group of students unplaced in `course` for the same stored reason (the problem table's row, PR 4a.1
 *  review MAJOR 3): the course's line only, each section full now or with seats free, never one student's clashes
 *  (those go on the student's own row: ownClashLine); else as reasonLine. */
export function groupReasonLine(
  ds: Pick<Dataset, "sections" | "recordsMax"> | null,
  assignments: readonly Assignment[],
  course: string,
  stored: string,
  runNumber?: number | null,
  loads?: ReadonlyMap<string, OverMaxSection>,
  placeTba = true,
): string {
  if (!isSeatReason(stored)) return stored;
  const now = ds ? reasonNow(ds, assignments, course, undefined, loads, placeTba) : null;
  return now ? now + leftOutClause(stored) : `${stored} (at build${runNumber ? `, Run #${runNumber}` : ""})`;
}
