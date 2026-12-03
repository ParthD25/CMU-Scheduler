// Every problem count in the app opens one table grouped by pattern (the owner's direction, 2026-10-29): one row per
// distinct pattern with its student count, the students behind it, and two actions, "Override, that's OK" and
// "Let me fix". This file is the pure part: the groups, their ids, the words, and the acknowledgement reading. Pure
// (no React, no Firebase): browser, server and node:test. Imports only from the other pure libs.
import { conflictRowNote, courseOfKey as courseOf } from "./alternates";
import { hardConflicts, sectionMap } from "./final-check";
import { isZSection } from "./section-kind";
import { eventText, overMaxFigure, overMaxText, parseRoomAcceptKey, roomAcceptKey, sectionGroupLoads } from "./over-max";
import { groupReasonLine, isSeatReason, ownClashLine } from "./reason-now";
import { roomFix, roomFixHref, type RoomFix, type RoomFixLocks } from "./room-fix";
import { fmtMinutes, meets } from "./timetable";
import type { Assignment, AuditEvent, Dataset, FireOut, Section, SuggestFix, Unplaced } from "./types";
import { collapseWarnings, collapsedWarningLine } from "./warning-collapse";

import { fireProblemId, isProblemId, unplacedProblemId, type ProblemId, type ProblemKind } from "./problem-id";

export { isProblemId, unplacedProblemId, type ProblemId, type ProblemKind };
export interface ProblemStudent {
  andrewId: string;
  name?: string;
  program: string;
}
/** One student (or request) behind a pattern. `note` is what differs per student: their own suggested fix, and (PR 4a.1
 *  review) for an unplaced request their own clash with a section that has a seat. */
export interface ProblemRow extends ProblemStudent {
  note?: string;
  fixHref: string;
}
export interface ProblemAck {
  by: string;
  at: string;
}
export interface ProblemGroup {
  /** stable: kind + canonical pattern */
  id: ProblemId;
  kind: ProblemKind;
  /** one line for the summary / activity text, e.g. "94-879 D2 and 95-891 B" */
  title: string;
  /** the pattern's cell values, aligned with COLUMNS[kind] */
  columns: string[];
  /** one per student/request; rows.length is the count shown */
  rows: ProblemRow[];
  /** distinct students of rows, same order */
  students: ProblemStudent[];
  /** Review hash for the first student (rows[0].fixHref) */
  fixHref: string;
  acknowledged?: ProblemAck;
  /** warning groups only: the collapsed count (no students behind them) */
  count?: number;
  /** over_max groups only (2026-11-09): a room past its seats at one moment, not a section past its max; the
   *  Dashboard keeps the two apart (roomGroups / sectionMaxGroups). Never `acknowledged`, so it never leaves a count;
   *  accepted is `roomAccepted` */
  room?: true;
  /** room groups only (2026-11-19, build plan 8.2): who accepted this room past its seats, on its own id
   *  (`over_max:<room> · <sections> <students>/<seats>`: the numbers are in the id, so an accept stands only while
   *  the room holds what was shown). The room is still counted and still shown everywhere; the pages add the word
   *  "accepted". Never set from a section's acknowledgement or a whole-kind one. */
  roomAccepted?: ProblemAck;
  /** room groups only (PR 4a.1): the fix the row offers instead of an override (room-fix.ts) */
  roomFix?: RoomFix;
}

/** Column headers after "Students". */
export const COLUMNS: Record<ProblemKind, string[]> = {
  conflict: ["Section A", "Section B", "What overlaps"],
  unplaced: ["Course", "Why", "Suggested fix"],
  fire: ["Moved from", "Moved to", "Why"],
  over_max: ["Section", "Enrolled / Max", "Why"],
  warning: ["Warning"],
};
export const KIND_TITLE: Record<ProblemKind, string> = {
  conflict: "Time conflicts",
  unplaced: "Needs attention",
  fire: "Moved by the fire limit",
  over_max: "Sections over the max",
  warning: "Warnings",
};
/** The PreflightCheckIds Exports and the old Dashboard wrote: a whole-kind acknowledgement. */
const LEGACY_ITEM: Record<ProblemKind, string> = { conflict: "conflicts", unplaced: "unplaced", fire: "", over_max: "over_capacity", warning: "" };

const MINI_WORD = { "1": "mini 1", "2": "mini 2", F: "full semester" } as const;
/** "95-703 A" → "95-703" (the text before the first space, as over-max.ts does). */

/** "94-879 D2 (Operationalizing AI, mini 2, TR 5:00–6:20 PM)". Unknown key → the key alone. */
export function sectionLabel(sec: Section | undefined, key: string): string {
  if (!sec) return key;
  const parts = [sec.title?.trim(), MINI_WORD[sec.mini] ?? sec.mini, meets({ meetings: sec.meetings ?? [] }).join(", ")].filter(Boolean);
  return `${key} (${parts.join(", ")})`;
}

/** "both meet F 3:30–4:50 PM", "mini 2 only: both meet TR 5:00–6:20 PM and F 3:30–4:50 PM", or "same time". Two
 *  sections in different minis (mini 1 and mini 2) never meet at once, whatever the clock says (the owner's rule). */
export function describeOverlap(a: Section, b: Section): string {
  if (a.mini !== b.mini && a.mini !== "F" && b.mini !== "F") return "different minis: never at once";
  const spans: string[] = [];
  for (const x of a.meetings ?? []) {
    for (const y of b.meetings ?? []) {
      const days = [...(x.days ?? "")].filter((d) => (y.days ?? "").includes(d)).join("");
      if (!days || !(x.start < y.end && y.start < x.end)) continue;
      const span = `${days} ${fmtMinutes(Math.max(x.start, y.start))}–${fmtMinutes(Math.min(x.end, y.end))}`;
      if (!spans.includes(span)) spans.push(span);
    }
  }
  if (!spans.length) return "same time";
  const mini = a.mini !== b.mini ? (a.mini === "F" ? b.mini : b.mini === "F" ? a.mini : null) : null;
  return `${mini ? `mini ${mini} only: ` : ""}both meet ${spans.join(" and ")}`;
}

/** Of a clashing pair, the key whose course has more other sections this term (easier to move); tie → the later key.
 *  2026-11-20: a Z section is not counted (the build never places a student there); twin of the engine's
 *  clashing_locks_to_release. */
export function sideToMove(sections: readonly Pick<Section, "course" | "section">[], keyA: string, keyB: string): string {
  const count = (key: string) => sections.filter((s) => s.course === courseOf(key) && !isZSection(s)).length;
  const a = count(keyA);
  const b = count(keyB);
  if (a !== b) return a > b ? keyA : keyB;
  return keyA > keyB ? keyA : keyB;
}

export interface ProblemInput {
  /** `recordsMax` (PR #131 review, Codex): the marker that the typed max is on file, so the over-max groups read it */
  dataset: Pick<Dataset, "sections" | "students" | "recordsMax">;
  assignments: readonly Assignment[];
  unplaced: readonly Unplaced[];
  /** Reports.suggestFix, aligned with `unplaced` (Results has it; the Dashboard passes nothing). */
  suggestFix?: readonly SuggestFix[];
  /** run.warnings etc., already collected the way Results' Warnings panel collects them. */
  warnings?: readonly string[];
  acks?: ReadonlyMap<string, ProblemAck>;
  /** PR 4a.1 (GAP 3): the run's number, for "(at build, Run #N)" after a reason that can't be worked out again */
  runNumber?: number | null;
  /** PR 4a.1 review: the run's Master-lock flag and the version's lock origins, so a room filled by locks says "From the
   *  Master sheet" only when they are Master-sheet locks (room-fix.ts) */
  locks?: RoomFixLocks;
  /** EGM review (2026-11-11): the run's fire limit (Run.fireLimit): each student it transferred is a flagged row of the
   *  "fire" kind while the version still has them in that section (a student moved since has left the flag) */
  fireLimit?: readonly FireOut[] | null;
  /** 2026-11-20 (review): the run's TBA answer (run.settings.placeTba; missing reads as yes). With "no", a section with
   *  no set time is never shown as a place to go in a Why */
  placeTba?: boolean;
}

const KIND_ORDER: ProblemKind[] = ["conflict", "unplaced", "fire", "over_max", "warning"];
/** An unplaced group's "Suggested fix" when its students' own fixes are not all the same (each row has its own, shown
 *  in the list the Students count opens). */
const FIX_DIFFERS = "Differs by student. Open the student list to see each fix.";

/** "F 11:00 AM-12:20 PM (Mini 1)": the moment a fire-limit room was full, for the Why column. */
const fireWhen = (f: Pick<FireOut, "days" | "start" | "end" | "mini">) =>
  `${f.days} ${fmtMinutes(f.start)}-${fmtMinutes(f.end)}${f.mini === "F" ? "" : ` (Mini ${f.mini})`}`;

/** The groups of every kind: conflict, unplaced, over_max, warning; inside a kind the larger groups first, then by id. */
export function groupProblems(input: ProblemInput): ProblemGroup[] {
  const { dataset, assignments, unplaced, suggestFix, warnings, acks, runNumber, locks, fireLimit } = input;
  const placeTba = input.placeTba !== false;
  const byKey = sectionMap(dataset);
  const studentOf = new Map(dataset.students.map((s) => [s.andrewId, s]));
  const titleOf = new Map(dataset.sections.map((s) => [s.course, s.title]));
  const student = (andrewId: string): ProblemStudent => {
    const s = studentOf.get(andrewId);
    return { andrewId, program: s?.program ?? "—", ...(s?.name ? { name: s.name } : {}) };
  };
  // one group per `key`: the id, except for an unplaced row (below), which is keyed by its whole reason too
  const groups = new Map<string, ProblemGroup>();
  const add = (id: ProblemId, kind: ProblemKind, title: string, columns: string[], row: ProblemRow | null, key: string = id) => {
    let g = groups.get(key);
    if (!g) {
      g = { id, kind, title, columns, rows: [], students: [], fixHref: row?.fixHref ?? "/results" };
      groups.set(key, g);
    }
    if (row) {
      g.rows.push(row);
      if (!g.students.some((s) => s.andrewId === row.andrewId)) g.students.push(student(row.andrewId));
    }
    return g;
  };

  for (const [aid, keyA, keyB] of hardConflicts(dataset, assignments)) {
    const A = byKey.get(keyA);
    const B = byKey.get(keyB);
    const overlap = A && B ? describeOverlap(A, B) : "same time";
    const move = sideToMove(dataset.sections, keyA, keyB);
    add(`conflict:${keyA}|${keyB}`, "conflict", `${keyA} and ${keyB}`, [sectionLabel(A, keyA), sectionLabel(B, keyB), overlap], {
      ...student(aid),
      // 2026-11-05 (the owner's direction): the row names the real alternates for this student, the side to move
      // first ("Instead: 94-879 A (mini 1 instead of mini 2)"); Review's panel offers the same ones
      note: conflictRowNote(dataset, assignments, aid, move, move === keyA ? keyB : keyA),
      fixHref: `/review#${aid}/${courseOf(move)}`,
    });
  }

  // PR 4a.1 (GAP 3): the Why shown is worked out again from the seats and placements on screen; the stored reason
  // stays the group's id and title (an acknowledgement names it). PR 4a.1 review (MAJOR 3): the group's Why is the
  // course's alone (each section full now or with seats free), never its first student's own week; a student whose own
  // other sections clash with a section that has a seat has it on their row ("A2 clashes with 95-703 A")
  const loads = unplaced.length ? sectionGroupLoads(dataset.sections, assignments, dataset.recordsMax) : undefined;
  // 2026-11-19 (review of #143): the group's Suggested fix is a student's own only when every student with a fix has
  // the same one; otherwise the group says they differ and each row keeps its own (it used to show the first student's)
  const fixTexts = new Map<ProblemGroup, Set<string>>();
  unplaced.forEach(([aid, course, reason], i) => {
    const fix = suggestFix?.[i];
    const real = fix && fix.kind !== "none" ? fix : undefined;
    const fixHref = real?.move
      ? `/review#${real.move.andrewId}/${real.move.course}/${encodeURIComponent(real.move.to)}`
      : `/review#${aid}`;
    const own = isSeatReason(reason) ? ownClashLine(dataset, assignments, course, aid, loads, placeTba) : null;
    const note = [own, real?.text].filter(Boolean).join(" · ");
    // 2026-11-22 (review of #170): a reason is one student's own words (the courses they hold, their own week, their
    // released row's clash), and the line shows the first row's. Two rows are one line only when their WHOLE reasons
    // agree: a long reason's id carries a digest of the whole text (unplacedProblemId; round 6: every long reason, not
    // only "requirement not met"), and the group is keyed by the text itself as well, so no two different reasons are
    // ever shown as one, whatever the digest gives
    const id = unplacedProblemId(course, reason);
    const g = add(
      id,
      "unplaced",
      `${course}: ${reason}`,
      [`${course} ${titleOf.get(course) ?? ""}`.trim(), groupReasonLine(dataset, assignments, course, reason, runNumber, loads, placeTba), "—"],
      { ...student(aid), ...(note ? { note } : {}), fixHref },
      `${id}\u0000${reason}`,
    );
    if (real) fixTexts.set(g, (fixTexts.get(g) ?? new Set<string>()).add(real.text));
  });
  for (const [g, texts] of fixTexts) g.columns[2] = texts.size === 1 ? [...texts][0] : FIX_DIFFERS;

  // EGM review (2026-11-11): the fire limit kept a room at its seats by transferring students to another section of the
  // course, where they stay locked. Each transfer is the admin's to know about (Parth: "mark as flagged and let Erin
  // know"), not a problem with the room, so it is a flagged row they may accept, one group per pair of sections, while
  // the version still has the student there
  const at = new Map(assignments.map((a) => [`${a[0]}|${a[1]}`, a[2]]));
  for (const f of fireLimit ?? []) {
    if (!f.to || at.get(`${f.andrewId}|${f.course}`) !== f.to) continue;
    const notes = [f.friday ? "into a Friday overlap" : "", f.avoidIf ? "against an 'avoid if' note" : ""].filter(Boolean);
    add(
      fireProblemId(f.from, f.to),
      "fire",
      `${f.from} to ${f.to}`,
      [
        sectionLabel(byKey.get(f.from), f.from),
        sectionLabel(byKey.get(f.to), f.to),
        `${f.room} was full on ${fireWhen(f)} (${f.seats} seats): the build of that day moved this student to a section of the course with space and kept them locked there`,
      ],
      { ...student(f.andrewId), ...(notes.length ? { note: notes.join(" and ") } : {}), fixHref: `/review#${f.andrewId}/${f.course}` },
    );
  }

  // Builder's decision 4 (2026-11-05): one group per event of the figure, a section past its own max (its students) or
  // a room past its seats (once, with the students of every section in it); a suspect shared max stays its own "check
  // the data" group, unless that section is past its own max too (then its event is the group)
  const seat = (g: ProblemGroup, keys: readonly string[]) => {
    const here = assignments.filter((r) => keys.includes(r[2]));
    for (const [aid, course] of [...here.filter((r) => !r[3]), ...here.filter((r) => r[3])]) {
      g.rows.push({ ...student(aid), fixHref: `/review#${aid}/${course}` });
      if (!g.students.some((x) => x.andrewId === aid)) g.students.push(student(aid));
    }
    g.fixHref = g.rows[0]?.fixHref ?? "/results";
  };
  const f = overMaxFigure(dataset.sections, assignments, dataset.recordsMax); // PR #131 review (Codex): the typed max, never the room-sized limit
  for (const e of f.over) {
    if (e.kind === "section") {
      seat(add(`over_max:${e.key}`, "over_max", e.key, [sectionLabel(byKey.get(e.key), e.key), eventText(e), `+${e.overBy} over the max`], null), [e.key]);
    } else {
      // the room's id carries its numbers (roomAcceptKey): an accept recorded at 47 / 45 does not stand at 60 / 45
      const g = add(`over_max:${roomAcceptKey(e)}`, "over_max", e.key, [`${e.room} (${e.capacity} seats): ${e.members.join(", ")}`, eventText(e), `+${e.overBy} over the room's seats`], null);
      g.room = true;
      seat(g, e.members);
      // PR 4a.1 (Parth's rule, 2026-11-10): a room row offers its fix, never an override: the moves to sections of the
      // course with space (pre-filled on Review, each checked by the save gates), else the Rooms page
      g.roomFix = roomFix(dataset, assignments, e, locks);
      g.fixHref = g.roomFix.kind === "move" ? roomFixHref(e.key) : "/rooms";
    }
  }
  for (const s of f.checkData) {
    if (groups.has(`over_max:${s.key}`)) continue;
    seat(add(`over_max:${s.key}`, "over_max", s.key, [sectionLabel(byKey.get(s.key), s.key), overMaxText(s), CHECK_DATA_WHY], null), [s.key]);
  }

  for (const w of collapseWarnings(warnings ?? [])) {
    const g = add(`warning:${w.key}`, "warning", w.label, [collapsedWarningLine(w)], null);
    g.count = w.count;
  }

  const out = [...groups.values()];
  for (const g of out) {
    // 2026-11-19 (build plan 8.2: the office can approve an overage, and it stays visible): a room is accepted on its
    // own id only, and that sets `roomAccepted`, never `acknowledged`, so every count that reads `!g.acknowledged` (the
    // Dashboard's figure, openCount, the table's heading) keeps the room. Nothing else accepts it: not an ack on one
    // of its sections (one recorded before 2026-11-05 used to stand for the room), not the whole-kind "over capacity"
    // check, not Export's "Room seats" item (over_room: that says the list was seen, not that a room is accepted).
    if (g.room) {
      const own = acks?.get(g.id);
      if (own) g.roomAccepted = own;
      continue;
    }
    const ack = acks?.get(g.id) ?? (LEGACY_ITEM[g.kind] ? acks?.get(LEGACY_ITEM[g.kind]) : undefined);
    if (ack) g.acknowledged = ack;
  }
  const size = (g: ProblemGroup) => g.count ?? g.rows.length;
  return out.sort(
    (a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || size(b) - size(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** The newest "acknowledge" event per item of ONE run (events of other runs never count). */
export function acksFromEvents(
  events: readonly Pick<AuditEvent, "action" | "runId" | "ts" | "actor" | "meta">[],
  runId: string | null,
): Map<string, ProblemAck> {
  const out = new Map<string, ProblemAck>();
  if (!runId) return out;
  const mine = events.filter((e) => e.action === "acknowledge" && e.runId === runId).sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
  for (const e of mine) {
    const item = e.meta?.item;
    if (typeof item === "string" && !out.has(item)) out.set(item, { by: e.actor, at: e.ts });
  }
  return out;
}

export const ofKind = (groups: readonly ProblemGroup[], kind: ProblemKind): ProblemGroup[] => groups.filter((g) => g.kind === kind);
/** The Why column of an over-max group that is a suspect shared max ("check the data"), never counted in the figure. */
export const CHECK_DATA_WHY = "Shared max looks wrong — check the sections file";
export const isCheckDataGroup = (g: Pick<ProblemGroup, "kind" | "columns">): boolean => g.kind === "over_max" && g.columns[2] === CHECK_DATA_WHY;
/** The over-max groups that are the figure's events (a section past its own max, a room past its seats), without the
 *  "check the data" rows: the count the Results heading shows next to the figure (2026-11-06, the Builder's live QA:
 *  the heading said 54 against a figure of 52, the two being suspect shared maxes listed apart). */
export const overMaxEventGroups = (groups: readonly ProblemGroup[]): ProblemGroup[] => ofKind(groups, "over_max").filter((g) => !isCheckDataGroup(g));
/** 2026-11-09: the over-max events split as the Dashboard shows them: a room past its seats (a real problem) and a
 *  section past its max (the planning target, informational); never one under the other. */
export const roomGroups = (groups: readonly ProblemGroup[]): ProblemGroup[] => overMaxEventGroups(groups).filter((g) => g.room);
/** The rooms past their seats a person accepted on the room's own row (still counted by roomGroups and openCount). */
export const roomsAccepted = (groups: readonly ProblemGroup[]): ProblemGroup[] => roomGroups(groups).filter((g) => g.roomAccepted);
export const sectionMaxGroups = (groups: readonly ProblemGroup[]): ProblemGroup[] => overMaxEventGroups(groups).filter((g) => !g.room);
/** What is still open: the figure the Dashboard shows (acknowledged groups are subtracted). For "over the max" the
 *  figure counts EVENTS (one group each: a section past its own max, a room past its seats; Builder's decision 4), as
 *  the engine's summary does; for the other kinds it counts rows (clashing pairs, unplaced requests, warning lines). */
export const openCount = (groups: readonly ProblemGroup[], kind: ProblemKind): number => {
  const open = ofKind(groups, kind).filter((g) => !g.acknowledged);
  return kind === "over_max" ? open.length : open.reduce((n, g) => n + (g.count ?? g.rows.length), 0);
};
/** Every group of the kind is acknowledged (and there is at least one). */
export const allAcknowledged = (groups: readonly ProblemGroup[], kind: ProblemKind): boolean => {
  const mine = ofKind(groups, kind);
  return mine.length > 0 && mine.every((g) => !!g.acknowledged);
};

/** Activity words for an "acknowledge" item: "the time conflict 94-879 D2 · 95-891 B", "the 93-861 request",
 *  "section 95-703 A over the max", "the warning", legacy "the unplaced check". */
export function ackItemWords(item: string): string {
  if (item.startsWith("warning:")) return "the warning"; // never written (warnings are not acknowledged); type-only
  if (!isProblemId(item)) return `the ${item.replace(/_/g, " ")} check`;
  const at = item.indexOf(":");
  const kind = item.slice(0, at) as ProblemKind;
  const rest = item.slice(at + 1);
  if (kind === "conflict") return `the time conflict ${rest.split("|").join(" · ")}`;
  if (kind === "unplaced") return `the ${rest.slice(0, rest.indexOf("|") < 0 ? rest.length : rest.indexOf("|"))} request`;
  if (kind === "fire") return `the students the fire limit moved from ${rest.split("|").join(" to ")}`;
  if (kind === "over_max") {
    if (!rest.includes(" · ")) return `section ${rest} over the max`; // roomEventLabel's " · " is a room
    const shown = parseRoomAcceptKey(rest);
    return shown ? `room ${shown.label} over its seats (${shown.load} / ${shown.capacity} seats)` : `room ${rest} over its seats`;
  }
  return "the warning";
}
