// 2026-11-10 (the owner's room rule, PR 2 "room ceiling everywhere"): the server's room gate on a run reads the rooms
// of the dataset the run is stored on. For an engine run that is a dataset the browser derived and saved (the course
// picks, the Rooms page's seats and section rooms, and Erin's room decisions: build-choices.ts), so the gate would
// trust whatever seats and times the page wrote there. This module holds that dataset to the term's own data before
// the gate reads it.
//
// The rule chosen (the simpler sound one of the two the review named): rather than replaying each room move, every
// input of the room gate that a derivation could change is checked against the uploaded files the dataset was derived
// from (DatasetMeta.baseDatasetId) and the workspace's rooms:
//   * each section is one of the files' sections, with the same mini, the same meeting days and times and the same
//     prior enrollment (no derivation changes them; a meeting's ROOM may differ: a room move or a section room);
//   * each room's seats are no more than the term gives that room: a capacity saved on the Rooms page, else the
//     largest the files (a section, a meeting, this term's Room capacity sheet) give it. Another term's
//     `workspaces/{w}.roomSheet` fills only rooms this term has no number for (termSeatsSheet). On a build a saved
//     capacity replaces the files' number, lower or higher. On a restore (PR #154 follow-up) a room with a number in
//     effect now is not checked here at all: the restore's occupancy check reads it as the lower of the stored seats
//     and that number (store.ts seatsNowInTx), so a Rooms change after the build refuses only rows that no longer fit;
//     any other room may claim the files' number or a higher saved capacity (restoreClaimedSeats);
//   * a meeting whose room differs from the files' is in the room saved for its section on the Rooms page
//     (withSectionRoom) or in the room a decision in the run's own record moves it to (PR 4b-1: the engine no longer
//     moves rooms on its own, so "any room with known seats" no longer passes; the record is the server's, never the
//     browser's: store.ts createRun). A run saved between 2026-11-09 and PR 4b-1 also passes the moves its engine made
//     on its own then (Run.roomMoves), on a restore only. A decision or a legacy move never puts it in a placeholder
//     (TBA, REMOTE), which would take the meeting out of every room pool and so past the gate (PR 2 review); the room
//     saved for the section on the Rooms page passes as saved, whatever it names;
//   * a room whose seats the files or the Rooms page know is not left without seats (a room with no known seats
//     gates nothing, so dropping them would hide it).
// A placeholder room never pools (over-max.ts roomOf), so the seats a file gives one ("CMU REMOTE", 99 seats: Set B's
// 94-879 D2) are not a room's and are not checked (PR 2 review: they refused every Set B build).
// A decided move into a real room with its real seats passes; an undecided move, a moved time, an invented room or
// inflated seats are refused.
import { roomOf } from "./over-max";
import { isPlaceholderRoom, normalizeRoom, sectionKeyOf, termRoomSeats } from "./rooms";
import type { Dataset, RoomCap, RoomDecision, RoomMove, RoomSheet, Section, SectionMax, SectionRoom } from "./types";

export { termRoomSeats };

const keyOf = (s: Pick<Section, "course" | "section">) => `${s.course} ${s.section}`;

type Caps = readonly Pick<RoomCap, "key" | "room" | "seats">[];
type SectionMaxes = Readonly<Record<string, Pick<SectionMax, "max">>>;
type SectionRooms = Readonly<Record<string, Pick<SectionRoom, "room">>>;

/** Normalized real room → the seats `sections` give it (the smallest, as over-max.ts roomSeatsOf: what the room gate
 *  reads), placeholders left out. */
function claimedSeats(sections: readonly Section[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of sections) {
    const named: [string | undefined, number | undefined][] = [[s.room, s.roomCapacity], ...s.meetings.map((m): [string | undefined, number | undefined] => [m.room, m.roomCapacity])];
    for (const [name, seats] of named) {
      if (!name || isPlaceholderRoom(name) || !seats || seats <= 0) continue;
      const key = normalizeRoom(name);
      if (key) out.set(key, Math.min(out.get(key) ?? seats, seats));
    }
  }
  return out;
}

const sameTimes = (a: Section, b: Section): boolean =>
  (a.mini ?? "") === (b.mini ?? "") &&
  (a.enrolled ?? 0) === (b.enrolled ?? 0) &&
  a.meetings.length === b.meetings.length &&
  a.meetings.every((m, i) => m.days === b.meetings[i].days && m.start === b.meetings[i].start && m.end === b.meetings[i].end);

/** What a run may have moved: the decisions in its record (PR 4b-1) and, on a restore of a run saved between
 *  2026-11-09 and PR 4b-1, the moves its engine made on its own then (`legacyMoves`, by meeting index).
 *  `restore`: claimed seats are held to the files and rooms on file; a saved capacity only raises or adds (a later
 *  lowering is occupancy's job: withSeatsNow / seatsNowInTx). A new build still uses termRoomSeats (caps replace). */
export interface RunRoomsAllowed {
  decisions?: readonly Pick<RoomDecision, "section" | "days" | "start" | "end" | "mini" | "fromRoom" | "toRoom">[];
  legacyMoves?: readonly RoomMove[];
  restore?: boolean;
  sectionMaxes?: SectionMaxes;
  /** On a restore: the rooms with a number in effect now (rooms.ts seatsNowRooms). Their seats are left to the
   *  restore's occupancy check, which holds them to the lower of the stored seats and that number. */
  heldNow?: ReadonlySet<string>;
}

/** Seats a restore may claim: the files and rooms on file, then a saved capacity only when it is higher or the room
 *  is new. A lowered cap never shrinks this map, so a run stored at the files' number still matches after an
 *  unrelated Rooms change that the rows still fit. */
function restoreClaimedSeats(base: Dataset, caps: Caps, sheet: Pick<RoomSheet, "rooms"> | null | undefined): Map<string, number> {
  const out = termRoomSeats(base, [], sheet);
  for (const c of caps) {
    const key = c.key || normalizeRoom(c.room);
    if (key && !isPlaceholderRoom(c.room) && c.seats > 0) out.set(key, Math.max(out.get(key) ?? 0, c.seats));
  }
  return out;
}

/** The first reason, in plain words, that `run` (the dataset a run is stored on) can't be held to the term's rooms;
 *  null when every room gate input is the term's own. `base` is the uploaded dataset it was derived from;
 *  `sectionRooms` the rooms saved per section on the Rooms page (the term's sectionRoom); `allowed` the room changes
 *  the run's own record accepts (RunRoomsAllowed). */
export function runRoomsProblem(
  run: Dataset,
  base: Dataset,
  caps: Caps,
  sheet: Pick<RoomSheet, "rooms"> | null | undefined,
  sectionRooms: SectionRooms = {},
  allowed: RunRoomsAllowed = {},
): string | null {
  if (run === base) return null;
  const files = new Map(base.sections.map((s) => [keyOf(s), s]));
  // every uploaded section stays (no derivation drops one: PR #139 review, Bugbot): a run without a class that shares a
  // room would read that room's moment as emptier than it is
  const inRun = new Set(run.sections.map(keyOf));
  const dropped = base.sections.find((s) => !inRun.has(keyOf(s)));
  if (dropped) return `${keyOf(dropped)} is in the uploaded files but not in this run, so the rooms it shares can't be checked.`;
  for (const s of run.sections) {
    const b = files.get(keyOf(s));
    if (!b) return `${keyOf(s)} is not a section of the uploaded files, so its room can't be checked.`;
    if (!sameTimes(s, b)) return `${keyOf(s)}'s meeting times or prior enrollment differ from the uploaded files; a build moves rooms only.`;
    // PR #139 LOW 8: a derived dataset may not raise a section's max past both the files' number and the max saved for
    // it on Rooms › Sections (withSectionMax writes that one at every build, up or down). No number on either side is
    // no limit, so a run that sets one only lowers it. A restore skips this: section max is the soft fill target, the
    // run was checked when it was built, and the saved max may have changed since (the #139 MEDIUM again otherwise).
    if (!allowed.restore && s.maxEnrollment !== undefined) {
      const fileMax = b.maxEnrollment && b.maxEnrollment > 0 ? b.maxEnrollment : undefined;
      const saved = allowed.sectionMaxes?.[sectionKeyOf(s)]?.max;
      const savedMax = saved && saved > 0 ? saved : undefined;
      const limit = fileMax === undefined && savedMax === undefined ? undefined : Math.max(fileMax ?? 0, savedMax ?? 0);
      if (limit !== undefined && s.maxEnrollment > limit) {
        return `${keyOf(s)}'s section max is ${s.maxEnrollment} in this run but ${limit} in the uploaded files and on the Rooms page; a run can't raise a section's max.`;
      }
    }
  }
  const most = allowed.restore ? restoreClaimedSeats(base, caps, sheet) : termRoomSeats(base, caps, sheet);
  for (const s of run.sections) {
    const b = files.get(keyOf(s))!;
    const saved = sectionRooms[keyOf(s)]?.room;
    for (const [i, m] of s.meetings.entries()) {
      const room = roomOf(s, m);
      const was = roomOf(b, b.meetings[i]);
      if (room === was) continue;
      const typed = (m.room || s.room || "").trim();
      if (saved !== undefined && normalizeRoom(typed) === normalizeRoom(saved)) continue;
      // PR 4b-1: a decision in the run's record for this meeting (its identity, never its row), from the files' room or
      // the room saved for the section, into this room (a real one: its seats are checked below)
      const from = new Set([was, saved === undefined ? was : normalizeRoom(saved)]);
      const decided = (allowed.decisions ?? []).some(
        (d) =>
          d.section === keyOf(s) && d.days === m.days && d.start === m.start && d.end === m.end && d.mini === s.mini && normalizeRoom(d.toRoom) === room && from.has(normalizeRoom(d.fromRoom)),
      );
      const legacy = (allowed.legacyMoves ?? []).some((x) => x.section === keyOf(s) && x.meeting === i && normalizeRoom(x.toRoom) === room);
      if (room && (decided || legacy)) continue;
      const files = (b.meetings[i].room || b.room || "").trim();
      return `${keyOf(s)} meets in ${typed || "no room"} in this run but in ${files || "no room"} in the uploaded files, and no room decision this run was built on, nor the room saved for it on the Rooms page, puts it there.`;
    }
  }
  const label = new Map<string, string>();
  for (const s of run.sections) for (const m of s.meetings) {
    const r = roomOf(s, m);
    if (r && !label.has(r)) label.set(r, (m.room || s.room || r).trim());
  }
  const claimed = claimedSeats(run.sections);
  // a restore leaves the rooms occupancy holds now to that check (heldNow): a raised cap lowered or cleared since the
  // build, or a cap added to a room the files never numbered, refuses only rows that no longer fit
  const held = (room: string) => allowed.restore === true && (allowed.heldNow?.has(room) ?? false);
  for (const [room, seats] of claimed) {
    if (held(room)) continue;
    const known = most.get(room);
    if (known === undefined) return `${label.get(room) ?? room} is not a room the term's files or the Rooms page know, so a run can't seat students there.`;
    if (seats > known) return `${label.get(room) ?? room} has ${known} seats in the term's files and on the Rooms page, not ${seats}.`;
  }
  // every room whose seats the term knows (the files' sections and meetings, the Room capacity sheet's rows, the
  // rooms on file, the Rooms page): a meeting there must carry them, or the gate reads the room as unknown and lets it
  // fill (PR #139 review, Bugbot: a move into a sheet-only room without its seats passed)
  const seated = new Set(most.keys());
  for (const room of label.keys()) {
    if (seated.has(room) && !claimed.has(room) && !held(room)) return `${label.get(room)}'s seats are missing from this run's sections, so its room can't be checked.`;
  }
  return null;
}
