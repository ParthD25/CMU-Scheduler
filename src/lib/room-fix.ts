// PR 4a.1 (Parth's rule, 2026-11-10): a room's seats are never overridden. A course's students are spread across its
// sections, then each section is checked against its room at that moment; a section over its room has students
// transferred to a section of the course whose room has space. This is the pure part of that fix, shared by the problem
// table's room row (problems.ts: its button and its words) and Review's "Suggested moves" panel (the moves pre-filled,
// each one still checked by the normal save gates: the room, the Monday-to-Thursday clash and the locks).
//   * never a locked row (a Master-sheet placement or any other lock): the person releases a lock themselves;
//   * never a target whose room would go past its seats at any moment it meets (the room's pools, over-max.ts);
//   * never a target that clashes Monday to Thursday with the student's other sections (final-check.ts clash);
//   * a target still under its own max is preferred; past it is allowed (the section max may be overridden: the save
//     asks "Go over the max?" as for any move), then the one with the most free seats in its room;
//   * a target with no meeting (TBA) has no room and no time (Parth's earlier rule: a section with no meeting has no room
//     or time limits), so it is allowed while it is under its own max, the only limit it has.
// Each room event's moves are worked out on the placements on screen, apart from the others: two rooms past their
// seats may be offered the same free seat. Review saves one room's moves at a time and the page then works the other
// out again on the new version (it finds no space then); a stale batch that would fill another room past its seats is
// asked about that room by the save gate (over_room with `pushed`, 2026-11-20), never saved in silence.
// PR 4a.1 review: the row says why when there is nothing to move, in the case it is: the class has no other section,
// the other sections with space clash Monday to Thursday, none has space, or the room is past its seats from locked
// rows ("From the Master sheet" only when they are Master-sheet locks: lock-origin.ts masterLockOnPage) or students
// already enrolled.
// Pure: no Firebase, no React (browser, server and node:test).
import { clash, sectionMap } from "./final-check";
import { masterLockOnPage } from "./lock-origin";
import { momentLoad, ownMaxOf, roomPools, typedMaxOnFile, type RoomOverEvent } from "./over-max";
import { isZSection } from "./section-kind";
import type { Assignment, Dataset } from "./types";

export interface RoomMove {
  andrewId: string;
  course: string;
  from: string;
  to: string;
}

/** What the room row offers. `move`: the moves found (`short` students still past the seats once they are made, 0 when
 *  they fix the room); `one_section`: none of the room's courses has another section; `no_space`: no other section of
 *  `courses` has space for a student who can move (`alone`: the room's courses with no other section); `clash`: the
 *  other sections of `courses` with space clash Monday to Thursday with every movable student's other sections;
 *  `locked`: the locked rows and prior enrollment alone fill the room past its seats, `by` the Master sheet's locks,
 *  other locks, or the students already enrolled (more than the seats on their own). */
export type RoomFix =
  | { kind: "move"; moves: RoomMove[]; short: number }
  | { kind: "one_section"; courses: string[] }
  | { kind: "no_space"; courses: string[]; alone: string[] }
  | { kind: "clash"; courses: string[]; alone: string[] }
  | { kind: "locked"; by: "master" | "locks" | "enrolled" };

/** How a page tells a Master-sheet lock from another (lock-origin.ts masterLockOnPage): the run's and version's own. */
export interface RoomFixLocks {
  masterLocked?: boolean;
  origins?: Readonly<Record<string, string>> | null;
}

const courseOf = (key: string) => key.slice(0, key.indexOf(" "));

/** The fix for one room event on these placements and seats (the dataset as every save reads it: store.ts
 *  withSeatsNow, AppProvider's run data). */
export function roomFix(
  ds: Pick<Dataset, "sections" | "recordsMax">,
  assignments: readonly Assignment[],
  e: Pick<RoomOverEvent, "members" | "capacity" | "overBy">,
  locks?: RoomFixLocks,
): RoomFix {
  const members = new Set(e.members);
  const secs = sectionMap(ds);
  const keyOf = (s: { course: string; section: string }) => `${s.course} ${s.section}`;
  // the rows a fix may not move: prior enrollment and every locked row in the room's sections
  const enrolled = e.members.reduce((n, k) => n + (secs.get(k)?.enrolled ?? 0), 0);
  const locked = assignments.filter((r) => members.has(r[2]) && r[3]);
  if (enrolled + locked.length > e.capacity) {
    const master = locked.every((r) => masterLockOnPage(r, locks?.masterLocked, locks?.origins));
    return { kind: "locked", by: enrolled > e.capacity || !locked.length ? "enrolled" : master ? "master" : "locks" };
  }
  const courses = [...new Set(e.members.map(courseOf))];
  // 2026-11-20: a Z section is never a target (isZSection); its seats still count in a room's pool below
  const others = new Map(courses.map((c) => [c, ds.sections.filter((s) => s.course === c && !members.has(keyOf(s)) && !isZSection(s))]));
  const alone = courses.filter((c) => !others.get(c)!.length);
  if (alone.length === courses.length) return { kind: "one_section", courses };

  const typed = typedMaxOnFile(ds.sections, ds.recordsMax);
  const pools = roomPools(ds.sections);
  const load = new Map<string, number>(ds.sections.map((s) => [keyOf(s), s.enrolled ?? 0]));
  for (const r of assignments) if (load.has(r[2])) load.set(r[2], load.get(r[2])! + 1);
  const work = assignments.map((r) => [...r] as Assignment);
  // a target has space when, with the student in it (and out of `from`), no moment of it in a room with known seats
  // holds more than those seats; with no known seats anywhere it meets (no meeting at all: TBA, a placeholder room, a
  // room with no seats on file), its own max (when it has one) is the limit, and with none it takes the student
  const fits = (from: string, to: string): { ok: boolean; underMax: boolean; free: number } => {
    const after = new Map(load).set(from, load.get(from)! - 1).set(to, (load.get(to) ?? 0) + 1);
    const seated = (pools.get(to) ?? []).filter((p) => p.gates && p.roomSeats > 0);
    const max = ownMaxOf(secs.get(to)!, typed);
    const underMax = !max || after.get(to)! <= max;
    if (!seated.length) return { ok: underMax, underMax, free: max ? max - after.get(to)! : 0 };
    const free = Math.min(...seated.map((p) => p.roomSeats - momentLoad(p, after)));
    return { ok: free >= 0, underMax, free };
  };
  const moves: RoomMove[] = [];
  // a section with space that a movable student could not take only because it clashes Monday to Thursday with their
  // other sections (a Friday overlap and another mini are no clash: final-check.ts clash)
  let clashOnly = false;
  // unlocked rows of the room's sections, the newest placement (last in the list) first: the engine's own fill order
  const movable = work.filter((r) => members.has(r[2]) && !r[3]).reverse();
  for (const row of movable) {
    if (moves.length >= e.overBy) break;
    const [aid, course, from] = row;
    const week = work.filter((r) => r[0] === aid && r[1] !== course).map((r) => secs.get(r[2])).filter((s): s is NonNullable<typeof s> => !!s);
    const open = others
      .get(course)!
      .map((t) => ({ t, key: keyOf(t), ...fits(from, keyOf(t)) }))
      .filter((t) => t.ok);
    const best = open
      .filter(({ t }) => !week.some((w) => clash(t, w)))
      .sort((a, b) => Number(b.underMax) - Number(a.underMax) || b.free - a.free || a.key.localeCompare(b.key))[0];
    if (!best) {
      if (open.length) clashOnly = true;
      continue;
    }
    moves.push({ andrewId: aid, course, from, to: best.key });
    row[2] = best.key;
    load.set(from, load.get(from)! - 1).set(best.key, (load.get(best.key) ?? 0) + 1);
  }
  if (!moves.length) return { kind: clashOnly ? "clash" : "no_space", courses: courses.filter((c) => !alone.includes(c)), alone };
  return { kind: "move", moves, short: e.overBy - moves.length };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const LARGER_ROOM = "move the class to a larger room (Rooms page)";
/** "90-777 has no other section", "90-777, 90-888 have no other section". */
const noOther = (courses: readonly string[]) => `${courses.join(", ")} ${courses.length === 1 ? "has" : "have"} no other section`;
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** The room row's button, or its line when there is nothing to move: why, in the case it is (PR 4a.1 review). */
export function roomFixWords(fix: RoomFix): string {
  if (fix.kind === "move") {
    const head = `Move ${plural(fix.moves.length, "student")} to another section with space`;
    return fix.short ? `${head} (${fix.short} more need a larger room)` : head;
  }
  if (fix.kind === "locked") {
    if (fix.by === "master") return "From the Master sheet: move the class to a larger room or release a lock";
    if (fix.by === "locks") return "Locked placements fill the room past its seats: move the class to a larger room or release a lock";
    return `The students already enrolled fill the room past its seats: ${LARGER_ROOM}`;
  }
  if (fix.kind === "one_section") return `${noOther(fix.courses)}: ${LARGER_ROOM}`;
  const list = fix.courses.join(", ");
  const why =
    fix.kind === "clash"
      ? `the other sections of ${list} with space clash Monday to Thursday with these students' other classes`
      : `no other section of ${list} has space`;
  return fix.alone.length ? `${noOther(fix.alone)}; ${why}: ${LARGER_ROOM}` : `${capital(why)}: ${LARGER_ROOM}`;
}

/** Review's hash for the suggested moves of one room event (its label, over-max.ts roomEventLabel). */
export const roomFixHref = (eventKey: string): string => `/review#fix-room/${encodeURIComponent(eventKey)}`;
/** The batch the suggested moves are saved as (POST …/versions kind "batch": every save gate applies). PR 4b-1: each
 *  moved student is saved LOCKED in the section they moved to, so a rebuild (after a room decision, say) keeps the
 *  transfer instead of placing the student again. A default pending Parth's decision 4 (plan-4b.md, still open): he may
 *  rule that such a transfer is saved unlocked. */
export const roomFixActions = (moves: readonly RoomMove[]) =>
  moves.flatMap((m) => [
    { kind: "move" as const, andrewId: m.andrewId, course: m.course, to: m.to },
    { kind: "lock" as const, andrewId: m.andrewId, course: m.course },
  ]);
