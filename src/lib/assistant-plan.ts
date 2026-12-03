// Translate-only assistant: the model never writes a schedule. It returns existing actions;
// this module checks every ID / section / program against the term and applies them locally.

import { z } from "zod";
import { pushedOverCapacity } from "./capacity";

export type AssistantAction =
  | { kind: "move"; andrewId: string; course: string; to: string }
  | { kind: "place"; andrewId: string; course: string; to: string }
  | { kind: "drop"; andrewId: string; course: string }
  | { kind: "swap"; andrewId: string; otherAndrewId: string; course: string }
  | { kind: "lock"; andrewId: string; course: string }
  | { kind: "override"; andrewId: string; course: string; to: string }
  /** Round 8 (QA A10): a course put back into a student's plan after a drop: into `to`, locked, when a section is
   *  named; else as an unplaced row ("added from Ask") that needs a section. */
  | { kind: "add"; andrewId: string; course: string; to?: string }
  | { kind: "map_program"; from: string; to: string };

export type Assignment = [string, string, string, boolean];
export type Unplaced = [string, string, string];

export type AssistantCatalog = {
  students: { andrewId: string; program: string }[];
  /** room, mini and meetings (issue #114): so the impact check can pool sections sharing a room and time; title
   *  (2026-10-30): so Ask can read a course named in words ("python", "data viz") */
  sections: { key: string; course: string; section: string; capacity: number; enrolled?: number; room?: string; roomCapacity?: number; mini?: string; meetings?: { days: string; start: number; end: number; room?: string; roomCapacity?: number }[]; title?: string; short?: string }[];
  programs: string[];
  /** 2026-11-05 (AI-layer audit): the programs' core courses, so an add back without a section (an unplaced row that
   *  needs a seat) may name a core with no sections this term and nothing else; the same rule as ask-plan.ts
   *  expandAskIntents. Never sent to the model (assistant-ask.ts picks its fields). */
  coreCourses?: string[];
};

export type AssistantPreviewRow = {
  kind: AssistantAction["kind"];
  student: string;
  course: string;
  from: string | null;
  to: string | null;
  note: string;
};

export type AssistantImpact = {
  hardConflicts: number;
  overCapacity: { key: string; load: number; capacity: number }[];
};

export type AssistantApplyResult =
  | {
      ok: true;
      assignments: Assignment[];
      unplaced: Unplaced[];
      preview: AssistantPreviewRow[];
      impact: AssistantImpact;
      programMaps: { from: string; to: string; students: number }[];
    }
  | { ok: false; reason: string };

const KINDS = new Set<AssistantAction["kind"]>([
  "move",
  "place",
  "drop",
  "swap",
  "lock",
  "override",
  "add",
  "map_program",
]);
/** The unplaced row's reason when Ask puts a course back without a section. */
export const ADDED_FROM_ASK = "added from Ask";

const assistantActionsSchema = z.array(z.unknown()).max(2_000);

export function parseAssistantActions(raw: unknown): AssistantAction[] | null {
  const parsed = assistantActionsSchema.safeParse(raw);
  if (!parsed.success) return null;
  const out: AssistantAction[] = [];
  for (const row of parsed.data) {
    if (!row || typeof row !== "object") return null;
    const a = row as Record<string, unknown>;
    const kind = a.kind;
    if (typeof kind !== "string" || !KINDS.has(kind as AssistantAction["kind"])) return null;
    const str = (k: string) => (typeof a[k] === "string" ? (a[k] as string).trim() : "");
    if (kind === "map_program") {
      const from = str("from");
      const to = str("to");
      if (!from || !to) return null;
      out.push({ kind, from, to });
      continue;
    }
    const andrewId = str("andrewId");
    const course = str("course");
    if (!andrewId || !course) return null;
    if (kind === "drop" || kind === "lock") {
      out.push({ kind, andrewId, course });
      continue;
    }
    if (kind === "swap") {
      const otherAndrewId = str("otherAndrewId");
      if (!otherAndrewId) return null;
      out.push({ kind, andrewId, otherAndrewId, course });
      continue;
    }
    if (kind === "add") {
      const to = str("to");
      out.push(to ? { kind, andrewId, course, to } : { kind, andrewId, course });
      continue;
    }
    const to = str("to");
    if (!to) return null;
    out.push({ kind, andrewId, course, to } as AssistantAction);
  }
  return out;
}

export function applyAssistantActions(
  assignments: Assignment[],
  unplaced: Unplaced[],
  actions: AssistantAction[],
  catalog: AssistantCatalog,
): AssistantApplyResult {
  const students = new Set(catalog.students.map((s) => s.andrewId));
  const programOf = new Map(catalog.students.map((s) => [s.andrewId, s.program]));
  const programs = new Set(catalog.programs);
  for (const s of catalog.students) programs.add(s.program);
  const sectionKeys = new Set(catalog.sections.map((s) => s.key));
  const courses = new Set(catalog.sections.map((s) => s.course));
  const cores = new Set(catalog.coreCourses ?? []);
  const nextA = assignments.map((r) => [...r] as Assignment);
  const nextU = unplaced.map((r) => [...r] as Unplaced);
  const preview: AssistantPreviewRow[] = [];
  const programMaps: { from: string; to: string; students: number }[] = [];

  const findA = (id: string, course: string) => nextA.findIndex((r) => r[0] === id && r[1] === course);
  const findU = (id: string, course: string) => nextU.findIndex((r) => r[0] === id && r[1] === course);

  for (const act of actions) {
    if (act.kind === "map_program") {
      if (!programs.has(act.from)) return { ok: false, reason: `Program ${act.from} is not in this term.` };
      if (!programs.has(act.to)) return { ok: false, reason: `Program ${act.to} is not in this term.` };
      const n = catalog.students.filter((s) => s.program === act.from).length;
      programMaps.push({ from: act.from, to: act.to, students: n });
      preview.push({
        kind: "map_program",
        student: "",
        course: "",
        from: act.from,
        to: act.to,
        note: `${n} student${n === 1 ? "" : "s"} · confirm this mapping on Upload, then rebuild`,
      });
      continue;
    }
    if (!students.has(act.andrewId)) {
      return { ok: false, reason: `Student ${act.andrewId} is not in this term.` };
    }
    // a drop may name a course with no sections this term (its pair must exist, below); an add back without a section
    // may too, but only a program's core course: a hand-posted batch used to store an unplaced row for any string here
    // (2026-11-05, AI-layer audit; an Ask Apply was already re-derived from its plan, store.ts checkAskPlan)
    if (!courses.has(act.course) && act.kind !== "drop" && !(act.kind === "add" && !act.to && cores.has(act.course))) {
      return { ok: false, reason: `Course ${act.course} is not in this term.` };
    }
    if (act.kind === "add") {
      const i = findA(act.andrewId, act.course);
      const u = findU(act.andrewId, act.course);
      if (i >= 0) return { ok: false, reason: `${act.andrewId} is already placed in ${act.course}.` };
      if (act.to) {
        if (!sectionKeys.has(act.to)) return { ok: false, reason: `Section ${act.to} is not in this term.` };
        if (!act.to.startsWith(`${act.course} `)) return { ok: false, reason: `Section ${act.to} is not a section of ${act.course}.` };
        nextA.push([act.andrewId, act.course, act.to, true]);
        if (u >= 0) nextU.splice(u, 1);
      } else if (u < 0) {
        nextU.push([act.andrewId, act.course, ADDED_FROM_ASK]);
      }
      preview.push({ kind: "add", student: act.andrewId, course: act.course, from: null, to: act.to ?? null, note: act.to ? "added back and locked" : "added back; needs a section" });
      continue;
    }
    if (act.kind === "swap") {
      if (!students.has(act.otherAndrewId)) {
        return { ok: false, reason: `Student ${act.otherAndrewId} is not in this term.` };
      }
      const i = findA(act.andrewId, act.course);
      const j = findA(act.otherAndrewId, act.course);
      if (i < 0 || j < 0) {
        return { ok: false, reason: `Both students must already be in ${act.course} to swap.` };
      }
      const fromA = nextA[i][2];
      const fromB = nextA[j][2];
      nextA[i] = [nextA[i][0], nextA[i][1], fromB, nextA[i][3]];
      nextA[j] = [nextA[j][0], nextA[j][1], fromA, nextA[j][3]];
      preview.push({
        kind: "swap",
        student: act.andrewId,
        course: act.course,
        from: fromA,
        to: fromB,
        note: `swap with ${act.otherAndrewId}`,
      });
      preview.push({
        kind: "swap",
        student: act.otherAndrewId,
        course: act.course,
        from: fromB,
        to: fromA,
        note: `swap with ${act.andrewId}`,
      });
      continue;
    }
    if (act.kind === "drop") {
      const i = findA(act.andrewId, act.course);
      const u = findU(act.andrewId, act.course);
      if (i < 0 && u < 0) return { ok: false, reason: `${act.andrewId} has no ${act.course} request or placement to drop.` };
      const from = i >= 0 ? nextA[i][2] : null;
      if (i >= 0) nextA.splice(i, 1);
      if (u >= 0) nextU.splice(u, 1);
      preview.push({
        kind: "drop",
        student: act.andrewId,
        course: act.course,
        from,
        to: null,
        note: from ? programOf.get(act.andrewId) ?? "" : "drop requirement (no sections)",
      });
      continue;
    }
    if (act.kind === "lock") {
      const i = findA(act.andrewId, act.course);
      if (i < 0) return { ok: false, reason: `${act.andrewId} has no section of ${act.course} to lock.` };
      nextA[i] = [nextA[i][0], nextA[i][1], nextA[i][2], true];
      preview.push({
        kind: "lock",
        student: act.andrewId,
        course: act.course,
        from: nextA[i][2],
        to: nextA[i][2],
        note: "lock",
      });
      continue;
    }
    if (!sectionKeys.has(act.to)) {
      return { ok: false, reason: `Section ${act.to} is not in this term.` };
    }
    if (!act.to.startsWith(`${act.course} `)) {
      return { ok: false, reason: `Section ${act.to} is not a section of ${act.course}.` };
    }
    const i = findA(act.andrewId, act.course);
    const u = findU(act.andrewId, act.course);
    if (act.kind === "place" || act.kind === "override") {
      if (i >= 0 && act.kind === "place") {
        return { ok: false, reason: `${act.andrewId} is already placed in ${act.course}. Use move or override.` };
      }
      const from = i >= 0 ? nextA[i][2] : null;
      if (i >= 0) nextA[i] = [act.andrewId, act.course, act.to, true];
      else nextA.push([act.andrewId, act.course, act.to, true]);
      if (u >= 0) nextU.splice(u, 1);
      preview.push({
        kind: act.kind,
        student: act.andrewId,
        course: act.course,
        from,
        to: act.to,
        note: act.kind === "override" ? "override" : "place",
      });
      continue;
    }
    // move
    if (i < 0 && u < 0) {
      return { ok: false, reason: `${act.andrewId} has no ${act.course} request or placement to move.` };
    }
    const from = i >= 0 ? nextA[i][2] : null;
    if (i >= 0) nextA[i] = [act.andrewId, act.course, act.to, nextA[i][3]];
    else nextA.push([act.andrewId, act.course, act.to, false]);
    if (u >= 0) nextU.splice(u, 1);
    preview.push({ kind: "move", student: act.andrewId, course: act.course, from, to: act.to, note: programOf.get(act.andrewId) ?? "" });
  }

  return {
    ok: true,
    assignments: nextA,
    unplaced: nextU,
    preview,
    impact: impactOf(assignments, nextA, catalog),
    programMaps,
  };
}

/** `overCapacity` = sections this batch pushes past their max (new students into a full section). It needs the
 *  user's explicit confirmation before the batch is saved (the server refuses it otherwise). */
function impactOf(before: Assignment[], after: Assignment[], catalog: AssistantCatalog): AssistantImpact {
  // Time clashes need meeting data the catalog may not have; the UI shows engine conflicts after apply.
  // hardConflicts stays 0 so the preview table always has an impact line.
  return { hardConflicts: 0, overCapacity: pushedOverCapacity(before, after, catalog.sections) };
}

export function assistantReason(request: string): string {
  const clipped = request
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^via assistant:\s*/i, "")
    .slice(0, 200);
  return clipped ? `via assistant: ${clipped}` : "via assistant";
}

export function assistantBatchReason(n: number): string {
  return `${n} change${n === 1 ? "" : "s"} via assistant`;
}

/** The first n characters by code point (Python's [:n]): never half an emoji. */
const cut = (text: string | undefined, n: number) => (text === undefined ? undefined : Array.from(text).slice(0, n).join("").trim());

/** The office's short name ("DB", "ML") as Ask reads and shows it: one line, at most 40 characters, no brackets (it is
 *  shown in them) and no "·" (the compact prompt's separator). The model catalog and (round 2) the scoped view that the
 *  schedule's own answers read both use it. */
export const shortNameOf = (raw: string | undefined): string | undefined => cut(raw?.replace(/[\s\u0000-\u001f\u007f·()[\]{}]+/g, " ").trim(), 40) || undefined;

export function catalogFromDataset(
  dataset: {
    students: { andrewId: string; program: string }[];
    sections: { course: string; section: string; capacity?: number; enrolled?: number; room?: string; roomCapacity?: number; mini?: string; meetings?: { days: string; start: number; end: number; room?: string; roomCapacity?: number }[]; title?: string; shortName?: string }[];
    programs: { name: string; coreCourses?: readonly string[] }[];
  },
): AssistantCatalog {
  return {
    students: dataset.students.map((s) => ({ andrewId: s.andrewId, program: s.program })),
    sections: dataset.sections.map((s) => ({
      key: `${s.course} ${s.section}`,
      course: s.course,
      section: s.section,
      capacity: s.capacity ?? 0,
      enrolled: s.enrolled ?? 0,
      room: s.room,
      ...(s.roomCapacity ? { roomCapacity: s.roomCapacity } : {}), // round 2 (#114): the room's seats are its pooled limit
      mini: s.mini,
      meetings: s.meetings,
      // one line, at most 120 characters: a title goes into the model's prompt (review 2026-10-30: a cell with line
      // breaks could fake a prompt section)
      // ("·" too: the compact prompt's field separator, so a title can't add a field)
      title: cut(s.title?.replace(/[\s\u0000-\u001f\u007f·]+/g, " ").trim(), 120) || undefined,
      short: shortNameOf(s.shortName),
    })),
    programs: dataset.programs.map((p) => p.name),
    coreCourses: [...new Set(dataset.programs.flatMap((p) => p.coreCourses ?? []))],
  };
}
