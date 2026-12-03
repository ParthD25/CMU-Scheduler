// Pure (no Firebase; node:test, browser and server). The TypeScript twin of scheduler/validator.py: ONE place a save
// asks "may this stand?", answered with the same reason codes the engine's validator returns. The rules themselves
// stay where they already live and are pinned (final-check.ts `clash` / `newConflicts`, over-max.ts `seatSide`,
// capacity.ts `pushedOverCapacityFrom`); this module composes them and names the outcome, so the save gate
// (store.ts createVersion: Review's move / swap / add, an Ask batch) and the later repair search read one verdict.
// src/lib/validator-parity.test.mjs holds the codes and the placement verdicts equal to the Python module's.
//
// What this twin does NOT do (docs/HANDOFF.md, "The validator"): the engine's room raise (a section past its max
// inside a bigger room is the engine's last resort; a person's save past the max asks for a confirmation by section
// key instead).
//
// 2026-11-09 (the owner's rules), what a save may and may not confirm:
//   * over_max (a section past its max, its rooms still holding a seat at every moment it meets) is confirmed by key;
//   * over_room (more students in a room with known seats, at one moment, than it has seats, when the save grows that
//     moment) is confirmed by the room's label and the numbers shown ("HBH 1002 · 95-703 A 4/3": roomPushKey, the
//     spelling Mark final uses), in its own field (`confirmedRooms`, capacity.ts confirmedRoomsOf), never by the
//     section-max keys (2026-11-19, build plan 8.2). 2026-11-20: a person's own save passes it (a hand edit or batch,
//     an undo, a restore, Ask's Apply and Ask's undo: store.ts createVersion and restoreRun, edits.ts undoAskVersion).
//     A single checked change (an advisor's edit or revert, an approval, one Ask proposal) and a re-import pass
//     nothing, so a room they would fill is refused with no question;
//   * a Master-sheet lock moved, dropped or unlocked is confirmed by pair (saveMasterLocks, code locked);
//   * a placement into an exempt course is never saved (saveExempt, code exempt);
//   * 2026-11-20 (the build plan 3.6): a second course of one either-or set that applies to the student (final-check
//     setsFor) is never saved (saveSecondAlternative, code second_alternative): a switch drops the held course in the
//     same change. Mark final lists the students already in two (secondAlternativePairs) and asks once.

import { type CapSection, type PushedSection, pushedOverCapacityFrom } from "./capacity";
import { clash, exemptCourses, fridayOverlap, newConflicts, type SecondAlternative, sectionMap, setsFor } from "./final-check";
import { momentLoad, type OverMaxSection, roomAcceptKey, roomEventLabel, type RoomPool, roomPools, seatSide, sectionGroupLoads } from "./over-max";
import type { Assignment, Dataset } from "./types";

// --- the codes: the same strings as scheduler/validator.py, in the same order -----------------------------------------
export const UNKNOWN_STUDENT = "unknown_student";
export const UNKNOWN_SECTION = "unknown_section";
export const WRONG_COURSE = "wrong_course";
export const CLASH_MON_THU = "clash_mon_thu";
export const OVER_ROOM = "over_room";
export const OVER_MAX = "over_max";
export const LOCKED = "locked";
export const EXEMPT = "exempt";
export const SECOND_ALTERNATIVE = "second_alternative";
export const FRIDAY_OVERLAP = "friday_overlap";
export const TIME_TBA = "time_tba";
export const PAST_MAX_WITHIN_ROOM = "past_max_within_room";

export const BLOCKING = [UNKNOWN_STUDENT, UNKNOWN_SECTION, WRONG_COURSE, CLASH_MON_THU, OVER_ROOM, OVER_MAX, LOCKED, EXEMPT, SECOND_ALTERNATIVE] as const;
export const INFORMATIONAL = [FRIDAY_OVERLAP, TIME_TBA, PAST_MAX_WITHIN_ROOM] as const;
export const CODES = [...BLOCKING, ...INFORMATIONAL] as const;
export type Code = (typeof CODES)[number];

/** One finding. `keys`: the section first, then what it meets (a clash) or shares its room with (a seat). */
export interface Reason {
  code: Code;
  andrewId: string;
  course: string;
  keys: string[];
  detail: string;
  /** a seat reason from a save: the section's numbers, for the confirmation sentence (capacity.ts overCapacityMessage) */
  pushed?: PushedSection;
  /** an over_room reason from a save: the room, the sections in it at that moment and its numbers */
  room?: RoomPush;
}

/** One room+moment a save fills past its seats (2026-11-09): the room as its first section types it, the sections in
 *  it at that moment (the sections' order), the occupancy after and before the save, and the seats. */
export interface RoomPush {
  room: string;
  /** "HBH 1206 · 95-796 D1 + 95-896 A" (over-max.ts roomEventLabel), the figure's own spelling of a room event */
  label: string;
  members: string[];
  load: number;
  before: number;
  seats: number;
}

/** `ok` is "no reasons". `notes` are the permitted findings (a Friday overlap, a time not set, a confirmed seat). */
export interface Verdict {
  ok: boolean;
  reasons: Reason[];
  notes: Reason[];
}

const verdict = (reasons: Reason[], notes: Reason[] = []): Verdict => ({ ok: !reasons.length, reasons, notes });
/** The blocking codes, once each, in the order found (Verdict.codes in Python). */
export const codesOf = (v: Pick<Verdict, "reasons">): Code[] => [...new Set(v.reasons.map((r) => r.code))];
export const noteCodesOf = (v: Pick<Verdict, "notes">): Code[] => [...new Set(v.notes.map((r) => r.code))];
/** The (student, section, section) triples of a verdict's clash reasons, as final-check's messages read them. */
export const clashTriples = (reasons: readonly Reason[]): [string, string, string][] =>
  reasons.filter((r) => r.code === CLASH_MON_THU).map((r) => [r.andrewId, r.keys[0], r.keys[1]]);

/** The fullest moment `key` meets in a room whose seats are KNOWN with no seat for one more student (with `past`:
 *  holding more than its seats); null when every such room has a seat. A room whose seats nobody knows is held to the
 *  sum of its sections' maxes, which is not a room limit: it stays a confirmable over_max. `leaving`: the section the
 *  student moves out of; a moment it is in too holds the same number after the move, so the move does not fill it
 *  (roomPushes' rule: only a moment that grows is refused). Twin: validator.full_room. */
export function fullRoom(pools: readonly RoomPool[], load: ReadonlyMap<string, number>, key: string, past = false, leaving?: string): { load: number; seats: number; others: string[]; room: string } | null {
  let best: { load: number; seats: number; others: string[]; room: string } | null = null;
  for (const p of pools) {
    if (!p.roomSeats || (leaving !== undefined && p.members.includes(leaving))) continue;
    const n = momentLoad(p, load);
    if ((past ? n > p.roomSeats : n >= p.roomSeats) && (!best || n - p.roomSeats > best.load - best.seats)) {
      best = { load: n, seats: p.roomSeats, others: p.members.filter((k) => k !== key), room: p.room };
    }
  }
  return best;
}

/** The one refusal for a placement into an exempt course (2026-11-09). Twin: validator.exempt_message. */
export const exemptMessage = (andrewId: string, course: string): string =>
  `${andrewId} is exempt from ${course} this term, so it can't be placed there. Remove the exemption on Upload first.`;

/** "A", "A and B", "A, B and C" (models.and_join). */
const andJoin = (items: readonly string[]): string => (items.length === 1 ? items[0] : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

/** The one refusal for a second course of one either-or requirement (2026-11-20). Twin:
 *  validator.second_alternative_message. */
export const secondAlternativeMessage = (andrewId: string, course: string, held: string, heldKey: string, courses: readonly string[]): string =>
  `${andrewId} already takes ${held} (${heldKey}). ${andJoin(courses)} are one requirement, so a student takes one of them, not two. To switch, drop ${held} and add ${course} in one change.`;

/** What setsFor reads: the programs, the term's groups, the Master marks and the students. */
export type SetsView = Pick<Dataset, "programs"> & Partial<Pick<Dataset, "placementGroups" | "placements" | "students">>;

/** The other course of an either-or set that applies to the student (final-check setsFor) that `assignments` already
 *  give them, with its section key and the set's courses; null when there is none. The sets in setsFor's order, each
 *  set's courses in its own order: the first one held. Twin: validator.held_alternative. */
export function heldAlternative(ds: SetsView, assignments: readonly Assignment[], andrewId: string, course: string): { course: string; key: string; courses: string[] } | null {
  const week = new Map(assignments.filter((a) => a[0] === andrewId).map((a) => [a[1], a[2]]));
  for (const g of setsFor(ds, andrewId)) {
    if (!g.courses.includes(course)) continue;
    for (const c of g.courses) if (c !== course && week.has(c)) return { course: c, key: week.get(c)!, courses: [...g.courses] };
  }
  return null;
}

// One student in two courses of one either-or set, and the list Mark final reads: final-check.ts (its FinalCheck holds
// the list; this module imports final-check, so the list lives there and is re-exported here).
export { type SecondAlternative, secondAlternativePairs } from "./final-check";

/** The pairs this save ADDS (2026-11-20): a row the save gives a student in a course they did not hold, while their
 *  rows after the save hold another course of an either-or set that applies to them (setsFor). Each (student, set)
 *  once. Never confirmed. A switch (the held course dropped in the same save) adds nothing. Undo and restore are not
 *  checked: they put back an earlier state. `keys`: the new section, then the held one. */
export function saveSecondAlternative(ds: SetsView, before: readonly Assignment[], after: readonly Assignment[]): Reason[] {
  const had = new Set(before.map((a) => pairKey(a[0], a[1])));
  const out: Reason[] = [];
  const seen = new Set<string>();
  for (const [aid, course, key] of after) {
    if (had.has(pairKey(aid, course))) continue;
    const held = heldAlternative(ds, after, aid, course);
    if (!held) continue;
    const id = `${aid}|${[...held.courses].sort().join("+")}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ code: SECOND_ALTERNATIVE, andrewId: aid, course, keys: [key, held.key], detail: secondAlternativeMessage(aid, course, held.course, held.key, held.courses) });
  }
  return out;
}

/** Mark final's question for the students already in two courses of one requirement (never a refusal): the first
 *  five, "and N more", then what to do. */
export function secondAlternativeFinalQuestion(list: readonly SecondAlternative[]): string {
  const n = list.length;
  const named = list.slice(0, 5).map((p) => `${p.andrewId} (${andJoin(p.keys)})`).join(", ");
  const more = n > 5 ? `, and ${n - 5} more` : "";
  return `${n} student${n === 1 ? " is" : "s are"} in two courses of one requirement: ${named}${more}. A student should take one of them. You can fix this in Review, or mark final anyway.`;
}

const loadsOf = (m: ReadonlyMap<string, { load: number }>) => new Map([...m].map(([k, g]) => [k, g.load]));

// --- a save (store.ts createVersion) ----------------------------------------------------------------------------------

/** The Monday-to-Thursday clashes `after` has that `before` did not (final-check.newConflicts), as reasons. Never
 *  overridable: the owner's rule has no "save anyway". A Friday overlap is no reason. */
export function saveClashes(ds: Pick<Dataset, "sections">, before: readonly Assignment[], after: readonly Assignment[], students?: Iterable<string>): Reason[] {
  return newConflicts(ds, before, after, students).map(([andrewId, a, b]) => ({
    code: CLASH_MON_THU,
    andrewId,
    course: "",
    keys: [a, b],
    detail: `${a} conflicts with ${b}`,
  }));
}

/** The rooms (with known seats) this save fills past their seats at some moment AND fills more than before: each
 *  room+moment's occupancy after against before (the same moments, the limits need no loads), one push per grown
 *  moment (2026-11-20: a room confirm names one moment, so every grown moment is asked, confirmed and recorded on its
 *  own; a moment is the room with the sections in it then, as over-max.ts roomEvents counts them). Only what the save adds counts: a room the Master sheet's own rows already put past its seats never blocks a
 *  later save that adds nobody to it, and a swap inside the room adds nobody. 2026-11-09 (the owner's rule: never past
 *  the room). */
export function roomPushes(was: ReadonlyMap<string, { load: number }>, now: ReadonlyMap<string, { load: number }>, sections: readonly CapSection[]): RoomPush[] {
  const [wasLoad, nowLoad] = [loadsOf(was), loadsOf(now)];
  const pushes: RoomPush[] = [];
  const seen = new Set<string>();
  for (const pools of roomPools(sections).values()) {
    for (const p of pools) {
      const id = `${p.roomKey}|${p.members.join("|")}`;
      if (!p.roomSeats || seen.has(id)) continue;
      seen.add(id);
      const [n, b] = [momentLoad(p, nowLoad), momentLoad(p, wasLoad)];
      if (n <= p.roomSeats || n <= b) continue;
      pushes.push({ room: p.room, label: roomEventLabel(p.room, p.members), members: [...p.members], load: n, before: b, seats: p.roomSeats });
    }
  }
  return pushes.sort((a, b) => a.label.localeCompare(b.label));
}

/** "HBH 1206 · 95-796 D1 + 95-896 A, 97 / 60 seats (96 before)": one room push in words. */
export const roomPushText = (r: RoomPush): string => `${r.label}, ${r.load} / ${r.seats} seats (${r.before} before)`;

/** What confirming a room on a save names: its label and the numbers shown, "HBH 1002 · 95-703 A 4/3" (students at
 *  that moment after the save / seats). The same spelling as Mark final's (over-max.ts roomAcceptKey), so a confirm
 *  stands only for the amount the person was shown: one more student, or a seat fewer, and it is asked again. */
export const roomPushKey = (r: Pick<RoomPush, "label" | "load" | "seats">): string => roomAcceptKey({ key: r.label, load: r.load, capacity: r.seats });

/** One room push as a sentence: "HBH 1002 would have 4 students at the same moment and it has 3 seats, 1 over
 *  (95-703 A)." A shared room names the sections that meet there together. */
export function roomPushSentence(r: RoomPush): string {
  const who = r.members.length > 1 ? `${r.members.slice(0, -1).join(", ")} and ${r.members[r.members.length - 1]} meet there together` : r.members.join("");
  return `${r.room} would have ${r.load} student${r.load === 1 ? "" : "s"} at the same moment and it has ${r.seats} seat${r.seats === 1 ? "" : "s"}, ${r.load - r.seats} over (${who}).`;
}

/** 2026-11-20: the question a person's own save is asked when it grows a room past its seats (code over_room WITH
 *  `pushed`, every room by its roomPushKey): the first five rooms, "And N more.", then the closing words. */
export function overRoomQuestion(rooms: readonly RoomPush[], what: "change" | "undo" | "restore" = "change"): string {
  const more = rooms.length > 5 ? [`And ${rooms.length - 5} more.`] : [];
  const close = what === "undo" ? "Undo anyway?" : what === "restore" ? "Restore anyway?" : "Save anyway?";
  return [...rooms.slice(0, 5).map(roomPushSentence), ...more, close].join(" ");
}

/** The hard refusal for a room filled past its seats (code over_room, no `pushed`): a single checked change (an
 *  advisor's edit or revert, an approval, one Ask proposal), a re-import and a build. A person's own save is asked
 *  instead (overRoomQuestion). `what` names the save. */
export function overRoomMessage(rooms: readonly RoomPush[], what = "change"): string {
  const list = rooms.slice(0, 3).map(roomPushText).join("; ");
  const more = rooms.length > 3 ? ` and ${rooms.length - 3} more` : "";
  const one = rooms.length === 1;
  // a build's rows are the engine's, which never adds a student to a full room: the person can only build again
  const tail = what === "build" ? "The build never adds a student to a room that is at or past its seats. Build again." : "Pick another section, or ask the office for a larger room.";
  return `This ${what} would put more students in ${one ? "a room" : "rooms"} than ${one ? "it has" : "they have"} seats at the same moment: ${list}${more}. ${tail}`;
}

/** 2026-11-20: the rooms ONE hand change would fill past their seats, worked out where the person picks (Review's
 *  move panel) by the save gate's own rule (roomPushes on the rows before and after): `andrewId`'s `course` placed in
 *  `to`, and `alsoDrop` (a swap's other course) dropped. The panel shows them (roomPushSentence) beside their own
 *  tick and sends their keys (roomPushKey) as `confirmOverRoom`; when the server's numbers differ it asks again, so
 *  nothing unseen is accepted. */
export function movePushes(ds: Pick<Dataset, "sections">, assignments: readonly Assignment[], andrewId: string, course: string, to: string, alsoDrop?: string | null): RoomPush[] {
  const after: Assignment[] = [...assignments.filter((a) => !(a[0] === andrewId && (a[1] === course || a[1] === alsoDrop))), [andrewId, course, to, true]];
  return roomPushes(sectionGroupLoads(ds.sections, assignments), sectionGroupLoads(ds.sections, after), ds.sections);
}

/** The seat half of a save. A room with known seats that the save fills past its seats at a moment (roomPushes) is
 *  over_room: a reason, unless its label with the numbers (roomPushKey) is in `confirmedRooms`
 *  (capacity.confirmedRoomsOf), then a note with `room` and no `pushed`. A bare label, other numbers or another
 *  room's key confirm nothing. `confirmedRooms` is empty unless a caller passes it: a person's own save does
 *  (2026-11-20), a single checked change and a re-import never do. The section-max keys (`confirmed`) never waive a
 *  room. A confirmed room waives the max only for the sections inside that room at that moment (they get no over_max
 *  reason or note of their own, as in Python); it never waives the max of any other section. Every other section this
 *  save pushes past its max (capacity.pushedOverCapacityFrom: its own max, or a room whose seats nobody knows held to
 *  the sum of the maxes) is over_max, split by the keys the person confirmed (capacity.confirmedKeysOf): unconfirmed
 *  are reasons, confirmed are notes. A section inside a room the save fills past its seats is named by that room's
 *  reason or note alone (the Python twin gives one seat code too). */
export function saveSeats(
  was: ReadonlyMap<string, OverMaxSection>,
  now: ReadonlyMap<string, OverMaxSection>,
  sections: readonly CapSection[],
  confirmed: ReadonlySet<string> = new Set(),
  confirmedRooms: ReadonlySet<string> = new Set(),
): Verdict {
  const reasons: Reason[] = [];
  const notes: Reason[] = [];
  const rooms = roomPushes(was, now, sections);
  for (const room of rooms) {
    (confirmedRooms.has(roomPushKey(room)) ? notes : reasons).push({ code: OVER_ROOM, andrewId: "", course: "", keys: [...room.members], detail: roomPushText(room), room });
  }
  const inRoom = new Set(rooms.flatMap((r) => r.members));
  for (const p of pushedOverCapacityFrom(was, now, sections)) {
    if (inRoom.has(p.key)) continue;
    const r: Reason = { code: OVER_MAX, andrewId: "", course: "", keys: [p.key, ...(p.sharedWith ?? [])], detail: `${p.key}: ${p.load} / ${p.capacity}`, pushed: p };
    (confirmed.has(p.key) ? notes : reasons).push(r);
  }
  return verdict(reasons, notes);
}

/** "aid|course": the one spelling of a pair a person confirms (body.confirmMasterLocks; the 400's `pushed`). */
export const pairKey = (andrewId: string, course: string): string => `${andrewId}|${course}`;

/** The rows this save places a student into a course they are exempt from (final-check.exemptCourses: the uploaded
 *  exemptions and the Master sheet's EXEMPT marks), each a reason: never confirmed (2026-11-09). Only a pair the save
 *  ADDS counts: a row already on the base version (a Master lock into an exempt course, a move within the course) is
 *  not this save's doing. */
export function saveExempt(ds: Pick<Dataset, "exemptions"> & Partial<Pick<Dataset, "placements">>, before: readonly Assignment[], after: readonly Assignment[]): Reason[] {
  const had = new Set(before.map((a) => pairKey(a[0], a[1])));
  return after
    .filter((a) => !had.has(pairKey(a[0], a[1])) && exemptCourses(ds, a[0]).has(a[1]))
    .map((a) => ({ code: EXEMPT, andrewId: a[0], course: a[1], keys: [a[2]], detail: exemptMessage(a[0], a[1]) }));
}

/** The Master-sheet placements this save moves, drops, or unlocks: a base row locked at the section the Master sheet
 *  named (`master`: pairKey → section key, store.ts masterLocksOf) that the save leaves elsewhere, absent or unlocked.
 *  Code locked; a pair the person confirmed (`confirmed`, pairKey) is a note, every other one a reason (2026-11-09:
 *  a warning to confirm, not a block). */
export function saveMasterLocks(before: readonly Assignment[], after: readonly Assignment[], master: ReadonlyMap<string, string>, confirmed: ReadonlySet<string> = new Set()): Verdict {
  const reasons: Reason[] = [];
  const notes: Reason[] = [];
  if (!master.size) return verdict(reasons, notes);
  const now = new Map(after.map((a) => [pairKey(a[0], a[1]), a]));
  for (const [aid, course, key, locked] of before) {
    const p = pairKey(aid, course);
    if (!locked || master.get(p) !== key) continue;
    const a = now.get(p);
    if (a && a[2] === key && a[3]) continue;
    const to = a ? (a[2] === key ? `${key}, unlocked` : a[2]) : "no section";
    const r: Reason = { code: LOCKED, andrewId: aid, course, keys: a && a[2] !== key ? [key, a[2]] : [key], detail: `${aid} ${course}: ${key} → ${to}` };
    (confirmed.has(p) ? notes : reasons).push(r);
  }
  return verdict(reasons, notes);
}

/** The confirmation a master_lock refusal asks for (plain words; the dialog's body). */
export function masterLockMessage(reasons: readonly Reason[]): string {
  const list = reasons.slice(0, 5).map((r) => r.detail).join("; ");
  const more = reasons.length > 5 ? ` and ${reasons.length - 5} more` : "";
  const one = reasons.length === 1;
  return `${one ? "This placement came" : "These placements came"} from the Master sheet: ${list}${more}. Move ${one ? "it" : "them"} anyway?`;
}

/** Both halves of a save in one verdict, for a caller that holds one dataset (the repair search, a preview). */
export function checkSave(
  ds: Pick<Dataset, "sections">,
  before: readonly Assignment[],
  after: readonly Assignment[],
  opts: { students?: Iterable<string>; confirmed?: ReadonlySet<string>; confirmedRooms?: ReadonlySet<string> } = {},
): Verdict {
  const seats = saveSeats(sectionGroupLoads(ds.sections, before), sectionGroupLoads(ds.sections, after), ds.sections, opts.confirmed, opts.confirmedRooms);
  return verdict([...saveClashes(ds, before, after, opts.students), ...seats.reasons], seats.notes);
}

// --- one placement (scheduler/validator.py check_placement, a person's move: staff_policy) -----------------------------

/** May `andrewId` sit in section `key`, given the rows of `assignments`? A move within the course gives the held seat
 *  back first; a placement onto the section already held changes no seat. Seats are read as a save reads them
 *  (seatSide: no room raise), so a seat past the limit is OVER_MAX or OVER_ROOM (a room with known seats full at a
 *  moment the section meets: fullRoom), never PAST_MAX_WITHIN_ROOM. A course the student is exempt from is EXEMPT
 *  when the student holds no section of it yet (the dataset's exemptions, when given). With the dataset's students and
 *  programs, a second course of an either-or set that applies to the student is SECOND_ALTERNATIVE (2026-11-20). */
export function checkPlacement(
  ds: Pick<Dataset, "sections"> & Partial<Pick<Dataset, "exemptions" | "placements" | "students" | "programs" | "placementGroups">>,
  assignments: readonly Assignment[],
  andrewId: string,
  key: string,
  course?: string,
): Verdict {
  const secs = sectionMap(ds);
  const sec = secs.get(key);
  if (!sec) return verdict([{ code: UNKNOWN_SECTION, andrewId, course: course ?? "", keys: [key], detail: `'${key}' is not a section` }]);
  course ??= sec.course;
  if (sec.course !== course) return verdict([{ code: WRONG_COURSE, andrewId, course, keys: [key], detail: `'${key}' is not a section of ${course}` }]);
  const reasons: Reason[] = [];
  const notes: Reason[] = [];
  const mine = assignments.filter((a) => a[0] === andrewId);
  const current = mine.find((a) => a[1] === course)?.[2];
  if (current === undefined && exemptCourses({ exemptions: ds.exemptions ?? {}, placements: ds.placements }, andrewId).has(course)) {
    reasons.push({ code: EXEMPT, andrewId, course, keys: [key], detail: exemptMessage(andrewId, course) });
  }
  // 2026-11-20: a second course of one either-or set that applies to the student (setsFor), when the dataset carries
  // its programs: never waived
  const held = current === undefined && ds.programs ? heldAlternative({ ...ds, programs: ds.programs }, assignments, andrewId, course) : null;
  if (held) reasons.push({ code: SECOND_ALTERNATIVE, andrewId, course, keys: [key, held.key], detail: secondAlternativeMessage(andrewId, course, held.course, held.key, held.courses) });
  for (const [, c, other] of mine) {
    const o = c === course ? undefined : secs.get(other);
    if (o && clash(sec, o)) reasons.push({ code: CLASH_MON_THU, andrewId, course, keys: [key, other], detail: `${key} conflicts with ${other}` });
  }
  for (const [, c, other] of mine) {
    const o = c === course ? undefined : secs.get(other);
    if (o && fridayOverlap(sec, o)) notes.push({ code: FRIDAY_OVERLAP, andrewId, course, keys: [key, other], detail: `${key} overlaps ${other} on a Friday` });
  }
  if (!(sec.meetings ?? []).length) notes.push({ code: TIME_TBA, andrewId, course, keys: [key], detail: `${key} has no meeting time yet` });
  if (current !== key) {
    const without = assignments.filter((a) => !(a[0] === andrewId && a[1] === course));
    const loads = sectionGroupLoads(ds.sections, without);
    const side = seatSide(loads.get(key)!);
    if (side.capacity && side.load >= side.capacity) {
      // 2026-11-09: a full room is the room whatever the max says (a tie used to read as the max), unless every full
      // moment holds the section the student leaves too: the move adds nobody to that room, so the max is what is left
      const room = fullRoom(roomPools(ds.sections).get(key) ?? [], loadsOf(loads), key, false, current);
      reasons.push(
        room
          ? { code: OVER_ROOM, andrewId, course, keys: [key, ...room.others], detail: `${key}: ${room.load} / ${room.seats} seats in ${room.room}` }
          : { code: OVER_MAX, andrewId, course, keys: [key, ...side.sharedWith], detail: `${key}: ${side.load} / ${side.capacity}` },
      );
    }
  }
  return verdict(reasons, notes);
}
