// PR 4b-1 (the owner's rules, Parth, 2026-11-11): a room changes only by Erin's decision. The engine recommends a move
// for a room past its seats (scheduler/room_moves.py, a simulation that changes nothing); the Build page offers the
// recommendations pre-picked under one button, and her click writes them as decisions (room-decisions-store.ts), which
// every later build gives to the engine. This module is the pure part, shared by the browser, the server and node:test:
//   * a decision is keyed by its section and the meeting's identity: days, start, end, the section's mini and the room
//     it moves from (never the row index), so a re-upload that moves the meeting leaves it "no longer matches the files";
//   * the fit check is never here: the engine re-checks every decision at every room check and build, and the write
//     saves only what an engine check it signed recommended (room-decisions-store.ts).
// Pure: no Firebase, no React.
import { normalizeRoom } from "./rooms";
import { fmtMinutes } from "./timetable";
import type { Mini, RoomDecision, RoomDecisionWire } from "./types";

/** Decisions one term keeps (the engine's ROOM_DECISIONS_MAX, webapi.py). */
export const ROOM_DECISIONS_MAX = 1000;
/** Decisions one accept saves (room-decisions-store.ts): each is a chain entry and an audit row in one transaction, and
 *  Firestore takes 500 writes in one. The Build page accepts more in batches of this size, with a fresh check between
 *  them (build-schedule.ts acceptThenBuild; Codex review of #144: 201 recommendations could never be accepted). */
export const ACCEPT_DECISIONS_MAX = 200;

/** The key of one meeting's decision (twin of room_moves.py decision_id): "95-796 D1|MW|570|650|1|HBH1206". */
export const roomDecisionId = (section: string, days: string, start: number, end: number, mini: string, fromRoom: string): string =>
  `${section}|${days}|${start}|${end}|${mini}|${normalizeRoom(fromRoom)}`;

const MINIS: readonly string[] = ["1", "2", "F"];
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && v.length <= max ? v : null);
const minute = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1440 ? v : null);
const ids = (v: unknown): string[] | undefined =>
  Array.isArray(v) && v.length && v.every((x) => typeof x === "string" && x.length <= 200) ? (v as string[]).slice(0, 50) : undefined;

/** The stored map as the app reads it (Term.roomDecisions), skipping anything that isn't a whole decision; each id is
 *  worked out again from its fields, so a stored key never disagrees with what it moves. */
export function roomDecisionsOf(raw: unknown): Record<string, RoomDecision> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, RoomDecision> = {};
  for (const v of Object.values(raw as Record<string, unknown>)) {
    if (!v || typeof v !== "object") continue;
    const r = v as Record<string, unknown>;
    const section = text(r.section, 60);
    const days = typeof r.days === "string" && /^[MTWRFSU]{1,7}$/.test(r.days) ? r.days : null;
    const start = minute(r.start);
    const end = minute(r.end);
    const mini = typeof r.mini === "string" && MINIS.includes(r.mini) ? (r.mini as Mini) : null;
    const fromRoom = text(r.fromRoom, 80);
    const toRoom = text(r.toRoom, 80);
    if (!section || !days || start === null || end === null || start >= end || !mini || !fromRoom || !toRoom) continue;
    if (!normalizeRoom(fromRoom) || !normalizeRoom(toRoom)) continue;
    const id = roomDecisionId(section, days, start, end, mini, fromRoom);
    const unit = ids(r.unit);
    const dependsOn = ids(r.dependsOn);
    out[id] = {
      id,
      section,
      days,
      start,
      end,
      mini,
      fromRoom,
      toRoom,
      ...(unit && unit.length > 1 ? { unit } : {}),
      ...(dependsOn ? { dependsOn } : {}),
      acceptedBy: typeof r.acceptedBy === "string" ? r.acceptedBy : "",
      acceptedAt: typeof r.acceptedAt === "string" ? r.acceptedAt : "",
    };
  }
  return out;
}

/** Code-unit order, Python's own string order (localeCompare puts "|" before letters, Python after: review of #144). */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The decisions in the order the engine applies them: the oldest accepted first (the engine keeps each that fits
 *  beside the ones kept before it, so a later decision never pushes out an earlier one, and one that no longer fits
 *  never pushes out a later one: room_moves.py apply_decisions), then by id, in the order the engine's own check of
 *  its recommendations uses (room_moves.py recommend). */
export const decisionList = (map: Readonly<Record<string, RoomDecision>> | null | undefined): RoomDecision[] =>
  Object.values(map ?? {}).sort((a, b) => byCodeUnit(a.acceptedAt, b.acceptedAt) || byCodeUnit(a.id, b.id));

/** What the engine reads of a decision (ScheduleRequest.roomDecisions). */
export const decisionWire = (d: RoomDecisionWire): RoomDecisionWire => ({
  section: d.section,
  days: d.days,
  start: d.start,
  end: d.end,
  mini: d.mini,
  fromRoom: d.fromRoom,
  toRoom: d.toRoom,
  ...(d.unit && d.unit.length > 1 ? { unit: d.unit } : {}),
});

/** The decisions a revoke takes out: the ones named, every member of their units, and (transitively) every decision
 *  that depends on one of those (it fit only because that move was taken: the plan's "revoking one others depend on
 *  reopens them"). Sorted. */
export function revokeClosure(map: Readonly<Record<string, RoomDecision>>, named: readonly string[]): string[] {
  const out = new Set(named.filter((id) => map[id]));
  for (let grew = true; grew; ) {
    grew = false;
    for (const d of Object.values(map)) {
      if (out.has(d.id)) {
        for (const u of d.unit ?? []) {
          if (!map[u] || out.has(u)) continue;
          out.add(u);
          grew = true;
        }
      } else if ((d.dependsOn ?? []).some((x) => out.has(x))) {
        out.add(d.id);
        grew = true;
      }
    }
  }
  return [...out].sort();
}

/** "95-796 D1's MW 9:30 AM-10:50 AM (Mini 1) meeting": a decision's meeting for a sentence or an audit row. */
export const meetingWords = (d: Pick<RoomDecisionWire, "section" | "days" | "start" | "end" | "mini">): string =>
  `${d.section}'s ${d.days} ${fmtMinutes(d.start)}-${fmtMinutes(d.end)}${d.mini === "F" ? "" : ` (Mini ${d.mini})`} meeting`;
