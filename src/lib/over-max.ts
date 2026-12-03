// One rule for "over the max", shared by Ask, the Dashboard, the stored summary and Results (round 8, QA A3/F06).
// A section's load is the seats taken outside the run (`enrolled`) plus the students this schedule places. Sections
// that meet in the same physical room at the same time (cross-listed) are one class, so their loads add up against the
// max, as the engine's section report does (metrics.shared_room_groups). A placeholder room (TBA, remote, online) is no
// room at all. Capacity 0 / missing means "no max on file": never over. Pure: no Firebase, safe for node:test.
// Round 9 (QA D1, D2): the group's load is held against the shared max, the sum of the group's maxes (no shared max
// when any of them has none), never against one section's max ("33 / 2"); a shared max under SHARED_MAX_MIN reads as
// "check the data"; only a section over by more than 0 is listed; overMaxText is the one way to write a section.
// Round 2 (2026-10-31, #114, audit section 7): a room is a physical room, counted apart from section enrollment. The
// sections in one room (normalizeRoom) that meet at the same moment (a day and a mini in common, overlapping times:
// pairwise, not an identical time signature) add up, each held to its busiest moment, against the ROOM'S SEATS when
// any of them knows them (the smaller when they disagree); round 9's shared max (the sum of the maxes) is only the
// fallback for a room whose seats nobody knows, and a confirmation then says "room seats unknown". Python twin:
// scheduler/occupancy.py. Conservative defaults, office to confirm (docs/CLIENT_GUIDE.md, "Shared rooms").
// Round 2 review (2026-10-31): the room is per MEETING (meetings[].room, a row naming another room than the
// section's; else the section's room), so a section whose rows name two rooms pools each meeting only in its own room.
//
// The FIGURE ("Sections over the max": the Dashboard, Results, the stored summary, the export confirmation, Ask's "N is
// over its own max"; Builder's decision 4, 2026-11-05): one count per physical over-capacity event, never once per
// co-enrolled section (overMaxEvents / overMaxCount / overMaxFigure):
//   * a SECTION event for every section whose own load is past its own Maximum Enrollment (ownOverBy > 0), one each;
//   * a ROOM event for every room+moment (a room and the sections in it at once, roomMoments) whose occupancy is past
//     the room's seats even with every section in it held to its own max, counted ONCE however many sections meet
//     there. The test takes each section's own overage off first (the clamped load, sum of min(load, own max)), so a
//     room over its seats only because one class in it is over its own max is that class's event, not a second one
//     (moving those students out fixes both); a room too small for the classes booked into it even at their maxes is
//     its own event with its own fix (a larger room, or lower maxes). A room whose seats nobody knows is held to the sum
//     of its sections' maxes, which the clamped load never passes: its overages are section events only. A suspect
//     shared max ("check the data") never counts; it is listed apart, as before.
// PR #131 review (Codex): the max the figure reads is the TYPED Maximum Enrollment (`maxEnrollment`) when the dataset
// records one (recordsMax, or any section carrying one), not `capacity`, which is the LIMIT (rooms.ts limitOf: the
// smaller of the max and the room's seats). Read at the limit, a section in a room smaller than its max was "over its
// max" at the room's size, so a room past its seats counted twice (41 + 1 in 40 seats with maxes of 60: a section event
// and a room event) and Results asked to raise a max nobody had reached. Now that is the room's event alone; a section
// with no typed max in such a dataset has no max to be over (its known-seat room is the event). A dataset from before
// the typed max was recorded reads the limit as before (ownMaxOf). The seat GATES keep reading `capacity`.
// The per-section overBy / overMaxSections / seatSide (the side that binds, what a gate refuses) stay for the capacity
// tables, the "Over max" export sheet and the gates. Python twin: scheduler/occupancy.py (over_max_events).
import { normalizeRoom } from "./rooms";
import { isZSection } from "./section-kind";

export interface OverMaxSectionInput {
  course: string;
  section: string;
  /** the LIMIT a gate reads: the smaller of the typed max and the room's seats (rooms.ts limitOf); 0 / missing = none */
  capacity?: number;
  /** the Maximum Enrollment as typed (Section.maxEnrollment); missing = none typed. The figure's section event reads
   *  it when the dataset records the typed max (PR #131 review, Codex) */
  maxEnrollment?: number;
  enrolled?: number;
  room?: string;
  /** the room's seats when known (round 2: the pooled limit of the sections meeting there at once); 0 / missing = unknown */
  roomCapacity?: number;
  mini?: string;
  meetings?: readonly { days: string; start: number; end: number; room?: string; roomCapacity?: number }[];
}
type Row = readonly [string, string, string, ...unknown[]]; // [andrewId, course, sectionKey, ...]

export interface OverMaxSection {
  key: string;
  /** this section alone: enrolled + placed */
  load: number;
  /** the load counted against the max: this section plus the sections it shares its room and time with */
  groupLoad: number;
  /** this section's own max (0 = none on file) */
  capacity: number;
  /** round 9 (QA D1): the max `groupLoad` is counted against: `capacity` when the section has its room to itself, else
   *  the sum of the group's maxes; 0 when any of them has none on file (no max: never over). Round 2 (#114): the
   *  room's seats instead when known, at the section's tightest moment in the room */
  sharedMax: number;
  /** issue #114: seats past the side that binds (seatSide: the own max, or the pool when it is tighter); 0 when
   *  within it or when there is no max; a suspect shared max ("check the data") keeps the pool's overage */
  overBy: number;
  /** round 9 (QA D1): a shared room whose maxes add up to under SHARED_MAX_MIN: "check the data", not "Over by N" */
  checkData: boolean;
  /** the other sections counted with it (empty when it has a room of its own) */
  sharedWith: string[];
  /** round 2: the room as typed when it shares it ("" when not), and the room's seats (0 = unknown: the pool falls
   *  back to the sum of the maxes) */
  room: string;
  roomSeats: number;
  /** PR #131 review (Codex): the max the figure's section event reads: the typed Maximum Enrollment when the dataset
   *  records one (0 = none typed), else `capacity` (ownMaxOf). Twin: Occupancy.own_max. */
  ownMax: number;
  /** Builder's decision 4 (2026-11-05): seats past this section's OWN Maximum Enrollment (`ownMax`; 0 within it, or
   *  with no max), whatever its room holds: the figure's section event. Twin: Occupancy.own_over_by. */
  ownOverBy: number;
  /** the figure's room events this section is in (roomOverEvents; usually none or one), each counted once */
  roomEvents: RoomOverEvent[];
}

/** The figure's two kinds of event (Builder's decision 4): `key` is the section key, or the room event's label
 *  (roomEventLabel); `load` / `capacity` / `overBy` are the section's own numbers, or the room's occupancy, seats and
 *  seats past them. Python twin: occupancy.SectionEvent / RoomEvent. */
export interface SectionOverEvent {
  kind: "section";
  key: string;
  load: number;
  capacity: number;
  overBy: number;
}
export interface RoomOverEvent {
  kind: "room";
  /** "HBH 1002 · 94-704 A + 94-804 A" (roomEventLabel) */
  key: string;
  /** the room as the first section in it types it */
  room: string;
  /** the sections in the room at that moment, in the sections' order */
  members: string[];
  /** the room's occupancy, its seats, and the seats past them (2026-11-05 cleanup: `capacity` IS the room's seats; the
   *  `roomSeats` copy went) */
  load: number;
  capacity: number;
  overBy: number;
}
export type OverMaxEvent = SectionOverEvent | RoomOverEvent;

/** "HBH 1002 · 94-704 A + 94-804 A": the one spelling of a room event (problem ids, the preflight, the report's
 *  room_event column). Twin: RoomEvent.label. */
export const roomEventLabel = (room: string, members: readonly string[]): string => `${room} · ${members.join(" + ")}`;

/** Seats past the section's OWN max (0 within it, or with no max). Twin: Occupancy.own_over_by. */
export const ownOverBy = (g: { load: number; capacity: number }): number => (g.capacity ? Math.max(0, g.load - g.capacity) : 0);

/** PR #131 review (Codex): whether the typed Maximum Enrollment is on file for these sections: the dataset's marker
 *  (`recordsMax`, Dataset.recordsMax) or any section carrying `maxEnrollment` (rooms.ts recordsMaxOf's rule). Twin:
 *  Occupancy.__init__ (records_max / max_enrollment). */
export const typedMaxOnFile = (sections: readonly OverMaxSectionInput[], recordsMax?: boolean): boolean =>
  recordsMax === true || sections.some((s) => s.maxEnrollment !== undefined);

/** The max the figure reads for one section: its typed Maximum Enrollment when the typed max is on file (`typed`; 0 =
 *  none typed, never over), else its limit (`capacity`), the only max a dataset from before round 9 carries. */
export const ownMaxOf = (s: Pick<OverMaxSectionInput, "capacity" | "maxEnrollment">, typed: boolean): number =>
  typed ? (s.maxEnrollment ?? 0) : (s.capacity ?? 0);

/** Round 9 (QA D1): a shared max under this looks like bad cross-list data (a max of 2 or 3 on one side). */
export const SHARED_MAX_MIN = 5;

/** ", shared with 95-752 A": the one spelling for a pooled section's partners, after its numbers (issue #114 wording);
 *  "" for a section that shares nothing, so its text stays as it was. */
export const sharedSuffix = (sharedWith: readonly string[] | undefined): string => (sharedWith?.length ? `, shared with ${sharedWith.join(", ")}` : "");

/** Round 9 (QA D1): the max a section's load is counted against. Alone: its own. Sharing a room and time: the sum of
 *  every max in the group, or 0 (no shared max) when any of them has none on file. Python twin: metrics.shared_max. */
export function sharedMaxOf(capacityOf: (key: string) => number | null | undefined, key: string, sharedWith: readonly string[]): number {
  const caps = [key, ...sharedWith].map((k) => capacityOf(k) ?? 0);
  return caps.every((c) => c > 0) ? caps.reduce((sum, c) => sum + c, 0) : 0;
}

/** Round 9 (QA D1): a shared room whose shared max is under SHARED_MAX_MIN (Python twin: occupancy.shared_max_suspect).
 *  Round 2: a room whose seats are known is never suspect; its seats are the limit. */
export const sharedMaxSuspect = (sharedMax: number, sharedWith: readonly string[], roomSeats = 0): boolean =>
  sharedWith.length > 0 && !roomSeats && sharedMax > 0 && sharedMax < SHARED_MAX_MIN;

const PLACEHOLDER_ROOM = /\b(TBA|TBD|REMOTE|ONLINE)\b/i;
/** "TBA", "CMU REMOTE", "ONLINE": not a physical room, so sections listed there never share a max. */
export const isPlaceholderRoom = (room: string | undefined): boolean => !room?.trim() || PLACEHOLDER_ROOM.test(room);

const keyOf = (s: { course: string; section: string }) => `${s.course} ${s.section}`;

const halves = (mini: string | undefined): string[] => (mini === "1" || mini === "2" ? [mini] : ["1", "2"]);
type InputMeeting = NonNullable<OverMaxSectionInput["meetings"]>[number];
/** Round 2 review (2026-10-31, #114): the normalized physical room one meeting is in (its own room, else the
 *  section's); "" for none or a placeholder. Per meeting, so a section whose rows name two rooms pools each meeting in
 *  its own room (it was the first row's room for every meeting: false pools, and real ones missed). */
export const roomOf = (s: OverMaxSectionInput, m: InputMeeting): string => {
  const room = m.room || s.room;
  return room && !isPlaceholderRoom(room) ? normalizeRoom(room) : "";
};

/** One moment a section shares a room: the normalized room and every section there then (itself included). */
export interface RoomMoment {
  room: string;
  members: string[];
}

/** Round 2 (#114): section key → every distinct moment it shares a room while it meets there (sets of two or more
 *  only), keys in the sections' order. A moment is a room, a day, a mini half and a minute; occupancy only rises at a
 *  start time, so the sets are read at the section's own start and at each other start inside its meetings. Round 2
 *  review: per meeting room. Twin: occupancy.room_moments. */
export function roomMoments(sections: readonly OverMaxSectionInput[]): Map<string, RoomMoment[]> {
  const rooms = new Map<string, Map<string, { s: OverMaxSectionInput; ms: InputMeeting[] }>>(); // room → key → its meetings there
  for (const s of sections) {
    for (const m of s.meetings ?? []) {
      const name = roomOf(s, m);
      if (!name) continue;
      const here = rooms.get(name) ?? new Map<string, { s: OverMaxSectionInput; ms: InputMeeting[] }>();
      rooms.set(name, here);
      const k = keyOf(s);
      if (!here.has(k)) here.set(k, { s, ms: [] });
      here.get(k)!.ms.push(m);
    }
  }
  const out = new Map<string, RoomMoment[]>();
  for (const [room, all] of rooms) {
    if (all.size < 2) continue;
    for (const [key, { s, ms: mine }] of all) {
      const seen = out.get(key) ?? [];
      for (const half of halves(s.mini)) {
        const here = [...all.values()].filter((o) => halves(o.s.mini).includes(half));
        for (const m of mine) {
          for (const d of m.days) {
            const points = new Set([m.start]);
            for (const o of here) for (const om of o.ms) if (om.days.includes(d) && m.start < om.start && om.start < m.end) points.add(om.start);
            for (const t of [...points].sort((x, y) => x - y)) {
              const at = here.filter((o) => o.ms.some((om) => om.days.includes(d) && om.start <= t && t < om.end)).map((o) => keyOf(o.s));
              if (at.length > 1 && !seen.some((x) => x.room === room && x.members.join("|") === at.join("|"))) seen.push({ room, members: at });
            }
          }
        }
      }
      if (seen.length) out.set(key, seen);
    }
  }
  return out;
}

/** section key → the other sections in its room at some moment it meets (cross-listed offerings, or two classes
 *  booked into one room at overlapping times), in the sections' order. Twin: occupancy.shared_room_groups. */
export function sharedRoomGroups(sections: readonly OverMaxSectionInput[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [k, moments] of roomMoments(sections)) {
    const members = new Set(moments.flatMap((m) => m.members));
    out.set(k, sections.map(keyOf).filter((o) => o !== k && members.has(o)));
  }
  return out;
}

/** One moment a section shares a room: every section there then (itself included), the others, and the limit they
 *  are held to together (the room's seats, else the sum of their maxes); `gates` is false when that limit does not
 *  decide a seat (no max on file, or "check the data"). Round 2 review (2026-10-31): `room` (as this section types
 *  it) and `roomSeats` (0 = unknown) are that moment's room, since a section's meetings may be in different rooms. */
export interface RoomPool {
  members: string[];
  sharedWith: string[];
  sharedMax: number;
  gates: boolean;
  room: string;
  roomSeats: number;
  /** the normalized room (normalizeRoom): with `members`, the identity of a room moment across the sections in it */
  roomKey: string;
}

/** Normalized room → its seats when a section (or a meeting naming its own room) there knows them; the smaller when
 *  two disagree. Twin: occupancy.room_seats. */
export function roomSeatsOf(sections: readonly OverMaxSectionInput[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of sections) {
    const named: [string | undefined, number | undefined][] = [[s.room, s.roomCapacity], ...(s.meetings ?? []).filter((m) => m.room).map((m): [string | undefined, number | undefined] => [m.room, m.roomCapacity])];
    for (const [name, seats] of named) {
      const key = name ? normalizeRoom(name) : "";
      if (key && seats && seats > 0) out.set(key, Math.min(out.get(key) ?? seats, seats));
    }
  }
  return out;
}

/** Round 2 review (2026-10-31): section key → each moment it shares a room (roomMoments) with that moment's room and
 *  limit, plus (round 2 review, Codex P2) a solo moment for every room whose seats are known, so a section meeting
 *  alone there is held to those seats too. The limits need no loads, so the save gate reads the same moments before
 *  and after an edit (pushedOverCapacity) and sectionGroupLoads picks the tightest. */
export function roomPools(sections: readonly OverMaxSectionInput[]): Map<string, RoomPool[]> {
  const moments = roomMoments(sections);
  const capacity = new Map<string, number>(sections.map((s) => [keyOf(s), s.capacity ?? 0]));
  const seatsOf = roomSeatsOf(sections);
  const out = new Map<string, RoomPool[]>();
  for (const s of sections) {
    const key = keyOf(s);
    const typed = new Map<string, string>(); // normalized room → as this section types it (its first meeting there)
    for (const m of s.meetings ?? []) {
      const name = roomOf(s, m);
      if (name && !typed.has(name)) typed.set(name, (m.room || s.room || "").trim());
    }
    const shared = (moments.get(key) ?? []).map(({ room, members }): RoomPool => {
      const sharedWith = members.filter((k) => k !== key);
      const roomSeats = seatsOf.get(room) ?? 0;
      const sharedMax = roomSeats || sharedMaxOf((k) => capacity.get(k), key, sharedWith);
      return { members, sharedWith, sharedMax, gates: sharedMax > 0 && !sharedMaxSuspect(sharedMax, sharedWith, roomSeats), room: typed.get(room) ?? "", roomSeats, roomKey: room };
    });
    // Round 2 review (2026-10-31, Codex P2): a section meeting in a room whose seats are known is held to them even
    // when no other section is there at that moment, so a later meeting in a smaller room cannot skip its limit.
    const solo = [...typed].flatMap(([room, label]): RoomPool[] => {
      const roomSeats = seatsOf.get(room) ?? 0;
      return roomSeats > 0 ? [{ members: [key], sharedWith: [], sharedMax: roomSeats, gates: true, room: label, roomSeats, roomKey: room }] : [];
    });
    out.set(key, [...shared, ...solo]);
  }
  return out;
}

/** The seats a moment holds: the sum of its sections' loads. */
export const momentLoad = (p: Pick<RoomPool, "members">, load: ReadonlyMap<string, number>): number =>
  p.members.reduce((sum, k) => sum + (load.get(k) ?? 0), 0);

/** Every section's load and group load, keyed by section key (sections with no max included, for the capacity views).
 *  Round 2: `groupLoad` / `sharedMax` / `sharedWith` are the section's tightest moment in its room (the one a seat
 *  decision reads); a moment whose limit does not gate (no max, or "check the data") only when none does.
 *  `recordsMax` (PR #131 review, Codex): the dataset's marker that the typed max is on file (Dataset.recordsMax), so
 *  the figure's `ownMax` / `ownOverBy` / room events read the typed Maximum Enrollment (typedMaxOnFile); the gates'
 *  side never changes with it. */
export function sectionGroupLoads(sections: readonly OverMaxSectionInput[], assignments: readonly Row[], recordsMax?: boolean): Map<string, OverMaxSection> {
  const load = new Map<string, number>(sections.map((s) => [keyOf(s), s.enrolled ?? 0]));
  for (const row of assignments) if (load.has(row[2])) load.set(row[2], (load.get(row[2]) ?? 0) + 1);
  const pooled = roomPools(sections);
  const capacity = new Map<string, number>(sections.map((s) => [keyOf(s), s.capacity ?? 0]));
  const typed = typedMaxOnFile(sections, recordsMax);
  const ownMax = new Map<string, number>(sections.map((s) => [keyOf(s), ownMaxOf(s, typed)]));
  type Pool = Pick<OverMaxSection, "groupLoad" | "sharedMax" | "sharedWith" | "room" | "roomSeats">;
  const tightest = (ps: readonly Pool[]): Pool | null =>
    ps.reduce<Pool | null>((b, p) => (!b || p.sharedMax - p.groupLoad < b.sharedMax - b.groupLoad ? p : b), null);
  const out = new Map<string, OverMaxSection>();
  for (const s of sections) {
    const key = keyOf(s);
    const own = load.get(key) ?? 0;
    const pools: (Pool & { gates: boolean })[] = pooled.get(key)!.map((m) => ({ groupLoad: momentLoad(m, load), sharedMax: m.sharedMax, sharedWith: m.sharedWith, gates: m.gates, room: m.room, roomSeats: m.roomSeats }));
    const p = tightest(pools.filter((x) => x.gates)) ??
      tightest(pools) ?? { groupLoad: own, sharedMax: sharedMaxOf((k) => capacity.get(k), key, []), sharedWith: [], room: "", roomSeats: 0 };
    const g: OverMaxSection = {
      key, load: own, groupLoad: p.groupLoad, capacity: s.capacity ?? 0, sharedMax: p.sharedMax, overBy: 0,
      checkData: sharedMaxSuspect(p.sharedMax, p.sharedWith, p.roomSeats), sharedWith: p.sharedWith, room: p.room, roomSeats: p.roomSeats,
      // PR #131 review (Codex): the figure's own overage is against the typed max, not the limit a gate reads
      ownMax: ownMax.get(key) ?? 0, ownOverBy: ownOverBy({ load: own, capacity: ownMax.get(key) ?? 0 }), roomEvents: [],
    };
    // issue #114: over is either side over, the own max or the pool (the gates' rule, seatSide); a suspect shared max
    // keeps round 9's "check the data" reading whole (pooled numbers and overage), as the gate ignores that pool anyway
    const side = g.checkData ? { load: g.groupLoad, capacity: g.sharedMax } : seatSide(g);
    g.overBy = side.capacity ? Math.max(0, side.load - side.capacity) : 0;
    out.set(key, g);
  }
  // Builder's decision 4 (2026-11-05): the figure's room events, once per room+moment (roomKey + members), on every
  // member. Only a room whose seats are known can be one. 2026-11-09 (owner's rule; review finding): the test is the
  // room's real occupancy against its seats, the save gate's (validator.ts roomPushes); a section in it past its own
  // max is its own section event as well. Each member used to be held to its own max first, so a room over only
  // because a section in it was past its max showed no room event while every save into it was refused.
  // Twin: Occupancy.room_events.
  const seen = new Set<string>();
  for (const s of sections) {
    const pools = pooled.get(keyOf(s))!;
    // PR #131 review (Bugbot): the one-section pool a room with known seats adds for the gate is skipped when the section
    // shares that room at some moment (the shared moment's event is the room's; a section whose second meeting is in a
    // smaller shared room keeps its main room's limit and would otherwise count twice). Twin: Occupancy.room_events.
    const sharedRooms = new Set(pools.filter((q) => q.members.length > 1).map((q) => q.roomKey));
    for (const p of pools) {
      if (!p.gates || !p.roomSeats || (p.members.length === 1 && sharedRooms.has(p.roomKey))) continue;
      const id = `${p.roomKey}|${p.members.join("|")}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const n = momentLoad(p, load);
      if (n <= p.roomSeats) continue;
      const e: RoomOverEvent = { kind: "room", key: roomEventLabel(p.room, p.members), room: p.room, members: [...p.members], load: n, capacity: p.roomSeats, overBy: n - p.roomSeats };
      for (const m of p.members) out.get(m)?.roomEvents.push(e);
    }
  }
  return out;
}

/** The figure's events of one computed map (sectionGroupLoads): the sections past their own max by key, then the
 *  distinct room events by label. Twin: Occupancy.over_max_events. */
export function eventsOf(all: readonly OverMaxSection[]): OverMaxEvent[] {
  const byKey = (a: { key: string }, b: { key: string }) => a.key.localeCompare(b.key);
  const secs: OverMaxEvent[] = all
    .filter((g) => g.ownOverBy > 0)
    .sort(byKey)
    .map((g) => ({ kind: "section", key: g.key, load: g.load, capacity: g.ownMax, overBy: g.ownOverBy })); // the typed max's numbers (PR #131 review, Codex)
  const rooms = new Map<string, RoomOverEvent>();
  for (const g of all) for (const e of g.roomEvents) if (!rooms.has(e.key)) rooms.set(e.key, e);
  return [...secs, ...[...rooms.values()].sort(byKey)];
}

/** "Sections over the max" as a list of events (Builder's decision 4, 2026-11-05): every section past its own max, one
 *  each, then every room past its seats, once per room+moment. Its length is the figure (overMaxCount), the stored
 *  summary's overCapacitySections, the Dashboard's and Results' number and the preflight's. */
export const overMaxEvents = (sections: readonly OverMaxSectionInput[], assignments: readonly Row[], recordsMax?: boolean): OverMaxEvent[] =>
  eventsOf([...sectionGroupLoads(sections, assignments, recordsMax).values()]);

/** The figure's number: section events + room events. Twin: metrics.over_max_count / Summary.over_capacity_sections. */
export const overMaxCount = (sections: readonly OverMaxSectionInput[], assignments: readonly Row[], recordsMax?: boolean): number =>
  overMaxEvents(sections, assignments, recordsMax).length;

/** overMaxCount on a map already computed (sectionGroupLoads), for a caller that reads the same rows' loads for more
 *  than the figure (store.ts createVersion: the summary's figure and the over-the-max gate from one count). */
export const overMaxCountOf = (loads: ReadonlyMap<string, OverMaxSection>): number => eventsOf([...loads.values()]).length;

/** The one way to write an event's numbers: "41 / 40, +1 over" for a section, "41 / 40 seats, +1 over" for a room. */
export const eventText = (e: OverMaxEvent): string => `${e.load} / ${e.capacity}${e.kind === "room" ? " seats" : ""}, +${e.overBy} over`;

/** "2 sections over the max" / "1 room past its seats" / "3 over the max (2 sections past the max, 1 room past its
 *  seats)": the figure's headline, by what its events are. With no events given (the stored figure alone, whose
 *  breakdown is not known), "N over the max or a room's seats" (2026-11-09, review finding: the count holds both, and
 *  the room is the limit, so "N over the max" alone hid it on the Run page and the finalize dialog). */
export function overMaxCountWords(count: number, events?: readonly OverMaxEvent[]): string {
  if (!events) return `${count} over the max or a room's seats`;
  const rooms = events.filter((e) => e.kind === "room").length;
  const secs = count - rooms;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const its = rooms === 1 ? "its" : "their";
  if (!rooms) return `${plural(secs, "section")} over the max`;
  if (!secs) return `${plural(rooms, "room")} past ${its} seats`;
  return `${count} over the max (${plural(secs, "section")} past the max, ${plural(rooms, "room")} past ${its} seats)`;
}

// ---------- Issue #114: the one seat rule for every gate (Python twin: scheduler/occupancy.py) ----------
// A section has a seat only when BOTH hold: its own load is under its own max (when it has one), AND, when it shares
// its room and time, the pooled occupancy is under the pooled limit. "Over" is either side over; "seats left" is the
// smaller remainder. The pooled side does not gate when the group has no shared max (a member with no max) or the
// shared max is suspect ("check the data"): then the own max alone decides, as before, while the REPORT above keeps
// saying "check the data". Used by the version write, Review, advisor requests and approvals and Ask, and by the
// reports above (sectionGroupLoads overBy, overMaxText), so the Dashboard counts what a gate refuses.
type SeatInput = Pick<OverMaxSection, "load" | "capacity" | "groupLoad" | "sharedMax" | "sharedWith"> & Partial<Pick<OverMaxSection, "room" | "roomSeats">>;
export interface SeatSide {
  load: number;
  /** 0: no max on either side */
  capacity: number;
  /** the partners counted with it when the pool is the side that binds; empty when the own max is */
  sharedWith: string[];
  /** round 2: the room and its seats (0 = unknown) when the pool binds */
  room?: string;
  roomSeats?: number;
}

/** Round 2 (#114): ", shared with 90-801 A1 in HBH 1002 (10 seats)" when the room binds: the room is named when its
 *  seats are known, and with `unknown` (a confirmation) also as "(room seats unknown)"; sharedSuffix otherwise. */
export const poolSuffix = (side: SeatSide, unknown = false): string => {
  if (!side.room || !(side.roomSeats || unknown)) return sharedSuffix(side.sharedWith);
  const seats = side.roomSeats ? `${side.roomSeats} seats` : "room seats unknown";
  // round 2 review (Codex P2): a section alone in a known-seat room has no partners to list, only the room
  return side.sharedWith.length ? `${sharedSuffix(side.sharedWith)} in ${side.room} (${seats})` : `, in ${side.room} (${seats})`;
};

/** The side a seat decision reads: the own max, or the pool when it is the tighter side (a tie reads as the own max,
 *  today's wording for a section that shares nothing). Twin: Occupancy.binding. */
export function seatSide(g: SeatInput): SeatSide {
  // round 2 review (Codex P2): a room whose seats are known gates even with nobody else in it at that moment
  const poolGates = (g.sharedWith.length > 0 || (g.roomSeats ?? 0) > 0) && g.sharedMax > 0 && !sharedMaxSuspect(g.sharedMax, g.sharedWith, g.roomSeats);
  const own = g.capacity ? g.capacity - g.load : Infinity;
  const pooled = poolGates ? g.sharedMax - g.groupLoad : Infinity;
  if (!(pooled < own)) return { load: g.load, capacity: g.capacity, sharedWith: [] };
  return { load: g.groupLoad, capacity: g.sharedMax, sharedWith: g.sharedWith, ...(g.room ? { room: g.room, roomSeats: g.roomSeats ?? 0 } : {}) };
}

/** Has a seat: the binding side is under its limit (or there is no max). Twin: Occupancy.has_seat. */
export function hasSeat(g: SeatInput): boolean {
  const s = seatSide(g);
  return !s.capacity || s.load < s.capacity;
}

/** Seats left on the binding side; null with no max. Twin: Occupancy.seats_left. */
export function seatsLeftOf(g: SeatInput): number | null {
  const s = seatSide(g);
  return s.capacity ? s.capacity - s.load : null;
}

/** The numbers a seat refusal prints: "3 / 3" (own max, today's text), or "53 / 38, shared with 95-752 A" when the
 *  pool binds. */
export function seatText(g: SeatInput): string {
  const s = seatSide(g);
  return `${s.load} / ${s.capacity}${poolSuffix(s)}`;
}

/** The sections over their max (issue #114: their own max, or the pool when it binds), sorted by key. Only an overage
 *  above 0 is listed (QA D2); a section with no max on either side is never over. */
export function overMaxSections(sections: readonly OverMaxSectionInput[], assignments: readonly Row[], recordsMax?: boolean): OverMaxSection[] {
  return [...sectionGroupLoads(sections, assignments, recordsMax).values()]
    .filter((s) => s.overBy > 0)
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** Round 9 (QA D2): the one way to write a section's load against its max, for Results, the Dashboard and Ask:
 *  "10 / 3, +7 over", "53 / 38, +15 over, shared with 95-752 A" (the pool binds), "4 / 3, +1 over" (its own max binds
 *  inside a roomy pool: no suffix), "38 / 40", "12 / no max"; a shared max under SHARED_MAX_MIN is
 *  "Shared max of 4 looks wrong — check the data: 10 / 4, shared with 90-901 A1" (QA D1), never "+6 over". */
export function overMaxText(s: SeatInput & Pick<OverMaxSection, "overBy" | "checkData">): string {
  if (s.checkData) return `Shared max of ${s.sharedMax} looks wrong — check the data: ${s.groupLoad} / ${s.sharedMax}${sharedSuffix(s.sharedWith)}`;
  // issue #114: the side that binds (seatSide), ", shared with …" only when it is the pool
  const b = seatSide(s);
  if (!b.capacity) return `${b.load} / no max`;
  return `${b.load} / ${b.capacity}${s.overBy > 0 ? `, +${s.overBy} over` : ""}${poolSuffix(b)}`;
}

/** One line for a page: "2 over the max (1 section past the max, 1 room past its seats): HBH 1002 · 94-704 A +
 *  94-804 A (41 / 40 seats, +1 over), 95-703 A (41 / 40, +1 over)" (the headline by overMaxCountWords, each event by
 *  eventText). 2026-11-09: the rooms are listed first. A room past its seats is the real problem (the max is the
 *  planning target), and listed after 51 sections it was never on screen (the prod Dashboard named 90-707 A, a section
 *  event, under "1 room past its seats"). */
export function overMaxLine(over: readonly OverMaxEvent[], limit = 5): string {
  if (!over.length) return "No section is over its max and no room is over its seats.";
  const ordered = [...over.filter((e) => e.kind === "room"), ...over.filter((e) => e.kind === "section")];
  const parts = ordered.slice(0, limit).map((e) => `${e.key} (${eventText(e)})`);
  const more = over.length > limit ? ` and ${over.length - limit} more` : "";
  return `${overMaxCountWords(over.length, over)}: ${parts.join(", ")}${more}`;
}

/** Round 9 (QA D1, D2): the "Sections over the max" figure on Results and the Dashboard, in one place. `over`: the
 *  figure's events (Builder's decision 4: sections past their own max, rooms past their seats once each; its length is
 *  the number shown); `checkData`: one section per shared room whose shared max is under SHARED_MAX_MIN (the first key
 *  of its group), shown as "check the data", never counted as over. */
export interface OverMaxFigure {
  over: OverMaxEvent[];
  checkData: OverMaxSection[];
}
export function overMaxFigure(sections: readonly OverMaxSectionInput[], assignments: readonly Row[], recordsMax?: boolean): OverMaxFigure {
  const all = [...sectionGroupLoads(sections, assignments, recordsMax).values()].sort((a, b) => a.key.localeCompare(b.key));
  return {
    over: eventsOf(all),
    checkData: all.filter((s) => s.checkData && s.sharedWith.every((k) => k.localeCompare(s.key) > 0)),
  };
}

/** The figure's line: overMaxLine for the sections over, then "Check the data: 94-431 B2 (Shared max of 4 looks wrong
 *  — check the data: 3 / 4, shared with 94-834 B2)" for each suspect shared room (each written by overMaxText). */
export function overMaxFigureLine(f: OverMaxFigure, limit = 5): string {
  return `${overMaxLine(f.over, limit)}${checkDataLine(f.checkData, limit)}`;
}

/** " Check the data: 94-431 B2 (Shared max of 4 looks wrong — check the data: 3 / 4, shared with 94-834 B2)." for the
 *  suspect shared rooms (each by overMaxText), "" when there are none: the tail of overMaxFigureLine, and of the
 *  Dashboard's "Over the section max" figure. */
export function checkDataLine(checkData: readonly OverMaxSection[], limit = 5): string {
  if (!checkData.length) return "";
  const shown = checkData.slice(0, limit).map((s) => `${s.key} (${overMaxText(s)})`);
  const more = checkData.length > limit ? ` and ${checkData.length - limit} more` : "";
  return ` Check the data: ${shown.join(", ")}${more}.`;
}

// ---------- 2026-11-09: the Dashboard's two figures (the owner's rule: the max is a target, the room is the limit) ----------

/** "HBH 1206 · 95-796 D1 + 95-896 A (96 / 60 seats, +36)": one room event, its room, the sections in it at that moment
 *  and the numbers. */
export const roomEventLine = (e: RoomOverEvent): string => `${e.key} (${e.load} / ${e.capacity} seats, +${e.overBy})`;

/** 2026-11-19 (build plan 8.2): one room past its seats as a sentence, for Mark final's question and the Export dialog:
 *  "HBH 1202 has 50 students at the same moment and it has 45 seats, 5 over (90-777 A1)." A shared room names the
 *  sections that meet there together. */
export function roomOverSentence(e: RoomOverEvent): string {
  const who = e.members.length > 1 ? `${e.members.slice(0, -1).join(", ")} and ${e.members[e.members.length - 1]} meet there together` : e.members.join("");
  return `${e.room} has ${e.load} student${e.load === 1 ? "" : "s"} at the same moment and it has ${e.capacity} seat${e.capacity === 1 ? "" : "s"}, ${e.overBy} over (${who}).`;
}

/** What accepting a room names: the room's label and the numbers the person was shown, "HBH 1202 · 90-777 A1 50/45"
 *  (students at that moment / seats). Mark final's confirm (`confirmOverRoom`, store.ts patchRun), its `pushed`, the
 *  finalize record (`overRoomConfirmed`) and a room's problem id (`over_max:<this>`) are all this one string, so an
 *  accept stands only for the amount shown: more students in the room, or fewer seats, and it has to be asked again. */
export const roomAcceptKey = (e: Pick<RoomOverEvent, "key" | "load" | "capacity">): string => `${e.key} ${e.load}/${e.capacity}`;

/** The label and the numbers of a roomAcceptKey, or null when the text is not one. */
export function parseRoomAcceptKey(key: string): { label: string; load: number; capacity: number } | null {
  const m = /^(.+) (\d+)\/(\d+)$/.exec(key);
  return m ? { label: m[1], load: Number(m[2]), capacity: Number(m[3]) } : null;
}

/** One roomAcceptKey as a line for a person (the Export page's second Mark final dialog, which names every room the
 *  server asked about): "HBH 1202 · 90-777 A1: 50 students at the same moment, 30 seats, 20 over." */
export function roomAcceptLine(key: string): string {
  const p = parseRoomAcceptKey(key);
  if (!p) return key;
  return `${p.label}: ${p.load} student${p.load === 1 ? "" : "s"} at the same moment, ${p.capacity} seat${p.capacity === 1 ? "" : "s"}, ${p.load - p.capacity} over.`;
}

/** Mark final's question while a room is past its seats (store.ts patchRun's 400): the first five rooms, "And N
 *  more.", then the closing words. The answer's `pushed` names every room, and the Export page's second dialog lists
 *  every one of them (roomAcceptLine), so nothing is accepted that was not shown. */
export function overRoomFinalQuestion(rooms: readonly RoomOverEvent[]): string {
  const more = rooms.length > 5 ? [`And ${rooms.length - 5} more.`] : [];
  return [...rooms.slice(0, 5).map(roomOverSentence), ...more, "Mark final anyway? The files still say OVER ROOM."].join(" ");
}

/** "Over a room's seats": "HBH 1206 · 95-796 D1 + 95-896 A (96 / 60 seats, +36)", the first `limit` and how many more;
 *  only room events, never a section's. */
export function roomSeatsLine(rooms: readonly RoomOverEvent[], limit = 2): string {
  if (!rooms.length) return "No room holds more students than its seats at any moment.";
  const more = rooms.length > limit ? ` and ${rooms.length - limit} more` : "";
  return `${rooms.slice(0, limit).map(roomEventLine).join(", ")}${more}`;
}

/** "Over the section max": "51 sections over the max (planning target), 49 of them from Master-sheet placements";
 *  `fromMaster` null when the Master seed is not on hand (the clause is left out). Only section events. */
export function sectionMaxWords(sections: number, fromMaster: number | null = null): string {
  if (!sections) return "No section over its max (planning target)";
  const head = `${sections} section${sections === 1 ? "" : "s"} over the max (planning target)`;
  if (fromMaster === null || !fromMaster) return head;
  return `${head}, ${fromMaster === sections ? (sections === 1 ? "" : "all of them ") : `${fromMaster} of them `}from Master-sheet placements`;
}

/** The section events whose load past the max the Master sheet's own rows explain: prior enrollment plus the rows locked
 *  at the section the Master seed names (store.ts records the same rows on the run as its Master locks) already pass
 *  the max, whatever the engine or a person added. */
export function fromMasterCount(
  events: readonly OverMaxEvent[],
  sections: readonly OverMaxSectionInput[],
  assignments: readonly (readonly [string, string, string, boolean?])[],
  masterSeed: readonly (readonly [string, string, string])[] | null | undefined,
): number | null {
  if (!masterSeed) return null;
  const seed = new Set(masterSeed.map(([aid, course, key]) => `${aid}|${course}|${key}`));
  const master = new Map<string, number>();
  for (const a of assignments) if (a[3] && seed.has(`${a[0]}|${a[1]}|${a[2]}`)) master.set(a[2], (master.get(a[2]) ?? 0) + 1);
  const enrolled = new Map(sections.map((s) => [keyOf(s), s.enrolled ?? 0]));
  return events.filter((e) => e.kind === "section" && (enrolled.get(e.key) ?? 0) + (master.get(e.key) ?? 0) > e.capacity).length;
}

/** Results' warnings, one per event of the figure (round 9 review: a room's overage is written once, never once per
 *  section in it; Builder's decision 4: the events are already one per section past its own max and one per room past
 *  its seats). A section's line offers its own course's free seats and the max; a room's line offers the free seats in
 *  the other sections of the room's courses and a larger room. */
export function overMaxWarnings(
  over: readonly OverMaxEvent[],
  rows: readonly { key: string; course: string; section: string; capacity?: number | null; totalLoad: number }[],
): string[] {
  const out: string[] = [];
  for (const e of over) {
    const group = new Set(e.kind === "room" ? e.members : [e.key]);
    const courses = new Set([...group].map((k) => k.slice(0, k.indexOf(" "))));
    const free = rows
      // 2026-11-20: a Z section is never offered (the build never places a student there)
      .filter((x) => courses.has(x.course) && !group.has(x.key) && !isZSection(x) && x.capacity && x.totalLoad < x.capacity)
      .map((x) => `${courses.size > 1 ? x.key : x.section} (${(x.capacity ?? 0) - x.totalLoad} free)`);
    const move = `move ${e.overBy} ${e.overBy === 1 ? "student" : "students"} to ${free.join(", ")}`;
    if (e.kind === "section") {
      out.push(
        `${e.key} is over its max (${eventText(e)}). Ask to raise the max in the Student Services Suite` + // round 9 wave 2 (QA U7): no "S3"
          (free.length ? `, or ${move}.` : "; the other sections are full too."),
      );
    } else {
      out.push(`${e.key} is over the room's seats (${eventText(e)}). ${free.length ? `${move[0].toUpperCase()}${move.slice(1)}, or ask` : "The other sections are full too; ask"} for a larger room.`);
    }
  }
  return out;
}
