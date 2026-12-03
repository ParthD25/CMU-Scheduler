// Pure capacity helpers (no Firebase, safe for node:test and the browser).
// A section's load is the seats already taken outside this run (`enrolled`) plus the students this schedule places.
// Capacity 0 / missing means "no max on file": never over. Issue #114: a section sharing its room and time is also
// held against the pool (over-max.ts seatSide); a caller whose sections carry no room data is checked one by one.

import { type OverMaxSection, type OverMaxSectionInput, momentLoad, poolSuffix, roomPools, seatSide, sectionGroupLoads, sharedMaxOf, sharedMaxSuspect } from "./over-max";
import { isProgramCourse } from "./program-use";

export type CapSection = OverMaxSectionInput;
type Row = readonly [string, string, string, ...unknown[]]; // [andrewId, course, sectionKey, ...]

export const sectionKeyOf = (s: { course: string; section: string }) => `${s.course} ${s.section}`;

/** Each section's own load (enrolled + placed), a view of sectionGroupLoads for the tests and the capacity views. */
export const sectionLoads = (assignments: readonly Row[], sections: readonly CapSection[]): Map<string, number> =>
  new Map([...sectionGroupLoads(sections, assignments)].map(([k, g]) => [k, g.load]));

export interface PushedSection {
  key: string;
  /** the load and max of the side that binds: the section's own, or its room's pool (then `sharedWith` is set) */
  load: number;
  capacity: number;
  sharedWith?: string[];
  /** round 2 (#114): the room and its seats (0 = unknown) when the room is the side over */
  room?: string;
  roomSeats?: number;
}

/**
 * Sections that `after` leaves over their max AND holds more students in than `before` did. A section that was
 * already over and did not get a new student is not "pushed" (it is flagged in the capacity view, not by this edit).
 * Issue #114: "over" is the section's own max or its room's pooled limit; only the section whose own load grew is
 * listed, so a pair reads once, not once per member, and when the pool is the side over, only if a moment past the
 * room's limit holds more than the same sections did (a swap inside the room adds nobody to it).
 * Round 2 review (2026-10-31): that is read moment by moment (roomPools), not by comparing the tightest moment's sum:
 * a move can leave the tightest moment at the same count while a different moment newly goes past the seats (A+C on
 * Wednesday 11 before, A+B on Monday 10 → 11 after). Python twin: op_apply_move refuses the same move.
 */
export function pushedOverCapacity(
  before: readonly Row[],
  after: readonly Row[],
  sections: readonly CapSection[],
): PushedSection[] {
  return pushedOverCapacityFrom(sectionGroupLoads(sections, before), sectionGroupLoads(sections, after), sections);
}

/** pushedOverCapacity on the two load maps already computed (sectionGroupLoads of `before` and of `after`), for a
 *  caller that counts the saved rows once for this gate and the summary's figure (store.ts createVersion). */
export function pushedOverCapacityFrom(
  was: ReadonlyMap<string, OverMaxSection>,
  now: ReadonlyMap<string, OverMaxSection>,
  sections: readonly CapSection[],
): PushedSection[] {
  const loadOf = (m: ReadonlyMap<string, { load: number }>) => new Map([...m].map(([k, g]) => [k, g.load]));
  const [wasLoad, nowLoad] = [loadOf(was), loadOf(now)];
  const pooled = roomPools(sections);
  const out: PushedSection[] = [];
  for (const g of now.values()) {
    if (g.load <= (wasLoad.get(g.key) ?? 0)) continue;
    const side = seatSide(g);
    if (!side.capacity || side.load <= side.capacity) continue;
    const pools = pooled.get(g.key)!;
    // the moments past the room's limit that hold more than before; the fullest one is what the message names
    // round 2 review (Codex P2): read the same way for a section alone in a known-seat room (its binding side is the room)
    const grown = side.sharedWith.length || side.room
      ? pools
          .filter((p) => p.gates && momentLoad(p, nowLoad) > p.sharedMax && momentLoad(p, nowLoad) > momentLoad(p, wasLoad))
          .sort((a, b) => momentLoad(b, nowLoad) - b.sharedMax - (momentLoad(a, nowLoad) - a.sharedMax))
      : [];
    if (grown.length) {
      const p = grown[0];
      // the room of that moment (round 2 review, 2026-10-31: a section's meetings may be in different rooms)
      out.push({ key: g.key, load: momentLoad(p, nowLoad), capacity: p.sharedMax, sharedWith: p.sharedWith, ...(p.room ? { room: p.room, roomSeats: p.roomSeats } : {}) });
    } else if (!side.sharedWith.length || (g.capacity && g.load > g.capacity)) {
      // its own max is the side over, or the room did not grow but the section went past its own max (a swap inside it)
      out.push({ key: g.key, load: g.load, capacity: g.capacity });
    }
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

/** Round 2 (#114): a room past its seats needs the same confirmation as a section max, and the message names the room
 *  and its seats ("90-401 A1 (11 / 10, shared with 90-801 A1 in HBH 1002 (10 seats))"); office to confirm whether a
 *  room's seats should be a hard block instead (docs/CLIENT_GUIDE.md, "Shared rooms"). */
export const pushedText = (p: PushedSection): string => `${p.load} / ${p.capacity}${poolSuffix({ ...p, sharedWith: p.sharedWith ?? [] }, true)}`;

/** Policy G (round 2 review, 2026-10-31; closed 2026-11-05, AI-layer audit): the section keys a save's
 *  `confirmOverCapacity` names, each confirming itself alone. Anything else (`true`, a string, a number) confirms
 *  NOTHING: one blanket flag used to waive a room past its seats that nobody had seen (an unticked Ask row, a racing
 *  save's new head), and a hand-posted edit body could carry it. The same reader gates POST …/versions (store.ts
 *  createVersion) and the Ask undo (edits.ts undoAskVersion). */
export const confirmedKeysOf = (v: unknown): Set<string> =>
  new Set(Array.isArray(v) ? v.slice(0, 1000).filter((k): k is string => typeof k === "string" && k.length <= 80) : []);

/** 2026-11-19 (build plan 8.2): the room labels a `confirmOverRoom` names ("HBH 1206 · 95-796 D1 + 95-896 A", over-max.ts
 *  roomEventLabel; Mark final's entries carry the numbers shown too, roomAcceptKey), each confirming that room alone. Its own field and its own reader on purpose: a section-max tick
 *  (`confirmOverCapacity`, confirmedKeysOf) must never waive a room, and a room label is longer than a section key
 *  (up to 300 characters here; the 80 above stays). Anything that is not a list of strings confirms nothing. */
export const confirmedRoomsOf = (v: unknown): Set<string> =>
  new Set(Array.isArray(v) ? v.slice(0, 1000).filter((k): k is string => typeof k === "string" && k.length <= 300) : []);

export function overCapacityMessage(pushed: readonly PushedSection[]): string {
  const list = pushed
    .slice(0, 3)
    .map((p) => `${p.key} (${pushedText(p)})`)
    .join(", ");
  const more = pushed.length > 3 ? ` and ${pushed.length - 3} more` : "";
  const what = pushed.some((p) => p.roomSeats) ? "over the section max or the room's seats" : "over the section max";
  return `This change would put ${list}${more} ${what}. Confirm that you want to go over the max.`;
}

// ---------- Results > Section capacity view ----------
/** "check" (round 9 review): a shared room whose shared max is under SHARED_MAX_MIN, "check the data" as on the
 *  "Sections over the max" figure (overMaxFigure), never counted or painted as over. */
/** PR 4a.1 (GAP 2): "over_room", a section in a room past its seats at some moment (the engine's room events, the
 *  report's roomEvent: the Dashboard's rule, never the binding side), ranked first. */
export type CapacityStatus = "over_room" | "over" | "check" | "full" | "near" | "ok" | "unknown";
/** "Near max" starts at 90% full. Same rule as scheduler/metrics.py. */
export const NEAR_CAPACITY = 0.9;

export function capacityStatus(load: number, capacity: number | null | undefined): CapacityStatus {
  if (!capacity) return "unknown";
  if (load > capacity) return "over";
  if (load === capacity) return "full";
  return load >= NEAR_CAPACITY * capacity ? "near" : "ok";
}

export const STATUS_LABEL: Record<CapacityStatus, string> = {
  over_room: "Over room",
  over: "Over max",
  check: "Check the data",
  full: "At max",
  near: "Near max",
  ok: "OK",
  unknown: "Max unknown",
};
const RANK: Record<CapacityStatus, number> = { over_room: 0, over: 1, check: 2, full: 3, near: 4, ok: 5, unknown: 6 };
/** The statuses painted red and listed first (most over first). */
export const isOverStatus = (s: CapacityStatus): boolean => s === "over_room" || s === "over";

export interface CapacityRow {
  key: string;
  course: string;
  title: string;
  section: string;
  times: string;
  programs: string[];
  load: number; // enrolled elsewhere + placed by this run (with the sections sharing its room when the pool binds)
  existing: number; // seats taken elsewhere (the Master's actual enrollment), counted once
  placed: number; // students this run placed here
  sharedWith: string; // sections meeting in the same room at the same time, counted together
  /** the max `load` is counted against: the section's own, or the shared max (round 2: the room's seats when known,
   *  else the sum of the group's maxes) when the
   *  pool is the side that binds (issue #114, over-max.ts seatSide); null when there is none */
  capacity: number | null;
  seatsLeft: number | null;
  /** round 9 (QA D1): a shared max under SHARED_MAX_MIN, "check the data" rather than "Over by N" */
  checkData: boolean;
  status: CapacityStatus;
  /** 2026-11-20: the report gave this row a room event (a room past its seats), whatever `status` shows ("check" wins
   *  when the shared max looks wrong); filterCapacity never hides such a row */
  overRoom?: boolean;
  note: string;
}

interface ReportedSection {
  key: string;
  course: string;
  title: string;
  section: string;
  times: string;
  totalLoad: number;
  existingEnrolled?: number;
  assigned?: number;
  groupLoad?: number;
  sharedWith?: string;
  capacity: number | null;
  /** round 9 (QA D1): the engine's shared max for a section sharing its room (null: the group has none) */
  sharedMax?: number | null;
  /** the engine's "check the data" (round 2: never for a room whose seats are known, whatever their number) */
  checkData?: boolean;
  capacityNote?: string;
  /** PR 4a.1: the engine's room event(s) this section is in ("" for none): the row is OVER ROOM when set */
  roomEvent?: string;
}

/** Round 2 (2026-10-31, docs review): the Results wording for a row's pool. A pool is the sections in one room at an
 *  overlapping moment held against the room's seats, no longer "the same room and time", so the tooltip and the Why
 *  column say it once, here. */
export function loadTitle(r: CapacityRow): string {
  return `${r.existing} taken elsewhere + ${r.placed} placed by this run${r.sharedWith ? `, with ${r.sharedWith} (in the same room at the same time)` : ""}`;
}
export function capacityWhy(r: CapacityRow): string {
  // PR 4a.1: the engine's own words, "OVER ROOM: 50 / 45 in HBH 1202 (+5); also over the max 50 / 40 (+10)"
  if (r.status === "over_room") return r.note || "Past the room's seats at the same moment.";
  if (r.status === "over") return r.note || "Placed past the max because no other seat fit.";
  if (r.status === "check") return `Shared max of ${r.capacity} looks wrong — check the data (in the same room at the same time as ${r.sharedWith}).`;
  // PR 3 (2026-11-10): a section within its max may still carry a note, why its course is uneven (the engine's
  // balance.uneven_reasons) or that balancing moved a student there against a note; it follows the shared-room line,
  // never replaces it
  const shared = r.sharedWith ? `* counted together with ${r.sharedWith} (in the same room at the same time).` : "";
  return [shared, r.note].filter(Boolean).join(" ");
}

/** programs of the students this run placed in each section ("95-891 A" -> ["BIDA", "MISM"]) */
export function programsBySection(
  assignments: readonly Row[],
  programOf: ReadonlyMap<string, string>,
): Map<string, string[]> {
  const found = new Map<string, Set<string>>();
  for (const [aid, , key] of assignments) {
    const p = programOf.get(aid);
    if (p) found.set(key, (found.get(key) ?? new Set()).add(p));
  }
  return new Map([...found].map(([k, v]) => [k, [...v].sort()]));
}

/** Every section with enrolled/max; over-max first (most over first), then at max, near max, the rest by fullness. */
export function capacityRows(sections: readonly ReportedSection[], programs: ReadonlyMap<string, string[]>): CapacityRow[] {
  const capOf = new Map(sections.map((r) => [r.key, r.capacity]));
  return sections
    .map((r): CapacityRow => {
      const shared = r.sharedWith ?? "";
      // round 9 (QA D1): a shared room is held against the shared max (the engine's, or the same rule over these rows
      // for a report from before round 9); issue #114: the row shows the side that binds, the own max or the pool
      const partners = shared ? shared.split(", ") : [];
      const pooledMax = !shared ? 0 : r.sharedMax !== undefined ? (r.sharedMax ?? 0) : sharedMaxOf((k) => capOf.get(k), r.key, partners);
      const checkData = r.checkData ?? sharedMaxSuspect(pooledMax, partners);
      // round 2: a pool the engine reads as sound gates even when small (a 4-seat room), so its seats count as known
      const side = seatSide({ load: r.totalLoad, capacity: r.capacity ?? 0, groupLoad: r.groupLoad ?? r.totalLoad, sharedMax: pooledMax, sharedWith: partners, roomSeats: r.checkData === false ? pooledMax : 0 });
      const load = checkData ? (r.groupLoad ?? r.totalLoad) : side.load;
      const limit = checkData ? pooledMax : side.capacity;
      return {
        key: r.key,
        course: r.course,
        title: r.title,
        section: r.section,
        times: r.times,
        programs: programs.get(r.key) ?? [],
        load,
        existing: r.existingEnrolled ?? 0,
        placed: r.assigned ?? Math.max(0, r.totalLoad - (r.existingEnrolled ?? 0)),
        sharedWith: shared,
        capacity: limit || null,
        seatsLeft: limit ? limit - load : null,
        checkData,
        // PR 4a.1: a room event makes the row OVER ROOM whatever side binds (two pooled sections within the room's seats
        // but past the sum of their maxes are no room event, so never OVER ROOM)
        status: checkData ? "check" : r.roomEvent ? "over_room" : capacityStatus(load, limit),
        overRoom: !!r.roomEvent,
        note: r.capacityNote ?? "",
      };
    })
    .sort(
      (a, b) =>
        RANK[a.status] - RANK[b.status] ||
        (isOverStatus(a.status) ? (b.load - (b.capacity ?? 0)) - (a.load - (a.capacity ?? 0)) : 0) ||
        (b.capacity ? b.load / b.capacity : 0) - (a.capacity ? a.load / a.capacity : 0) ||
        a.course.localeCompare(b.course) ||
        a.section.localeCompare(b.section),
    );
}

/** `course` / `program` empty = all. 2026-11-20: `use` (program-use.ts programCourses; null or missing = every class)
 *  keeps the classes the programs use, and always a row OVER ROOM. It runs on rows capacityRows has already worked out,
 *  so a load and a shared room still count every section, a hidden one too. */
export function filterCapacity(
  rows: readonly CapacityRow[],
  f: { course: string; program: string; use?: ReadonlySet<string> | null },
): CapacityRow[] {
  return rows.filter(
    (r) =>
      (!f.course || r.course === f.course) &&
      (!f.program || r.programs.includes(f.program)) &&
      (r.overRoom || r.status === "over_room" || isProgramCourse(f.use ?? null, r.course)),
  );
}
