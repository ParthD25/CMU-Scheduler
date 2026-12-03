// Pure (no Firebase; node:test, browser and server). Which locked rows a room past its seats keeps (the owner,
// 2026-11-20). Python twin: scheduler/room_keep.py.
//
// Past a room's seats a build keeps ONLY two kinds of locked row:
//   * the Master sheet's own placements: locked at the section the dataset's stored Master seed names;
//   * a row a person saved with that room confirmed: locked at the section the version's `roomConfirmedAt` marker names
//     for that student and course.
// Every other locked row in a room past its seats goes to the engine's fire limit (engine.py step 7): moved to another
// section of its course with space, or left for a person. The engine (the schedule op's `master_seed` and
// `room_confirmed`) and the server's build gate (store.ts createRun) read the same rule, and
// tests/fixtures/room_keep_vectors.json holds the cases both must agree on.
//
// Why a marker: a lock origin says who locked a row ("hand", "ask", ...), not whether that save confirmed a room, and
// the audit's overRoomConfirmed names rooms, not rows. So a save whose room confirm covered a row records the row's
// section in `roomConfirmedAt` (nextRoomConfirmed), and every later save carries it while the row stays locked there.

import type { Assignment, ScheduleRow } from "./types";
import type { RoomPush } from "./validator";

/** "aid|course": the pair's one spelling (lock-origin.ts, validator.ts pairKey). */
const keyOf = (andrewId: string, course: string) => `${andrewId}|${course}`;

/** "aid|course|sectionKey": a row's id in the protected set. */
export const keptRowId = (andrewId: string, course: string, key: string): string => `${keyOf(andrewId, course)}|${key}`;

/** The ids ("aid|course|sectionKey") of the rows a room past its seats keeps: locked, at the section the Master seed or
 *  the room-confirm marker names for that pair. Unlocked, at another section or absent: not kept. */
export function protectedRowIds(
  rows: readonly Assignment[],
  masterSeed: readonly (readonly [string, string, string])[] | null | undefined,
  roomConfirmed: Readonly<Record<string, string>> | null | undefined,
): Set<string> {
  const named = new Set((masterSeed ?? []).map(([aid, course, key]) => keptRowId(aid, course, key)));
  for (const [pair, key] of Object.entries(roomConfirmed ?? {})) named.add(`${pair}|${key}`);
  const out = new Set<string>();
  for (const a of rows) {
    const id = keptRowId(a[0], a[1], a[2]);
    if (a[3] && named.has(id)) out.add(id);
  }
  return out;
}

/** A save's `roomConfirmedAt` (pairKey -> section key).
 *  - Carry: a row still locked at the section `before` had it locked in, whose entry in `baseMap` names that section,
 *    keeps its entry.
 *  - Add: for each room the save confirmed (`confirmed`, the rooms the person was asked about and accepted), every row
 *    of `after` that is locked in one of the room's sections and is new, moved or newly locked against `before` gets
 *    its section.
 *  - `back` (an undo or a restore puts rows back): a row put back locked at the section `back.assignments` had it
 *    locked in keeps the entry `back.map` recorded for it.
 *  A Master row needs no entry (the seed protects it), but one does no harm. Entries of rows that moved, were unlocked
 *  or dropped are gone. */
export function nextRoomConfirmed(
  before: readonly Assignment[],
  after: readonly Assignment[],
  baseMap: Readonly<Record<string, string>> | null | undefined,
  confirmed: readonly Pick<RoomPush, "members">[],
  back?: { assignments: readonly Assignment[]; map: Readonly<Record<string, string>> | null | undefined },
): Record<string, string> {
  const was = new Map(before.map((a) => [keyOf(a[0], a[1]), a]));
  const then = new Map((back?.assignments ?? []).map((a) => [keyOf(a[0], a[1]), a]));
  const inRoom = new Set(confirmed.flatMap((r) => r.members));
  const out: Record<string, string> = {};
  for (const a of after) {
    if (!a[3]) continue;
    const p = keyOf(a[0], a[1]);
    const b = was.get(p);
    const same = !!b && b[3] && b[2] === a[2];
    if (same && baseMap?.[p] === a[2]) {
      out[p] = a[2];
      continue;
    }
    const t = then.get(p);
    if (t && t[3] && t[2] === a[2] && back?.map?.[p] === a[2]) {
      out[p] = a[2];
      continue;
    }
    if (!same && inRoom.has(a[2])) out[p] = a[2];
  }
  return out;
}

/** The marker as the schedule op reads it (`room_confirmed`): [andrewId, course, sectionKey] rows. */
export function roomConfirmedWire(map: Readonly<Record<string, string>> | null | undefined): ScheduleRow[] {
  return Object.entries(map ?? {}).flatMap(([pair, key]): ScheduleRow[] => {
    const at = pair.indexOf("|");
    return at > 0 ? [[pair.slice(0, at), pair.slice(at + 1), key]] : [];
  });
}
