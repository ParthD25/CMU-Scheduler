// Shared audit copy for History and per-student Review. Pure, so node --test can load it.
import type { AuditEvent } from "./types";

/** "95-703 C" -> "C" when the course is known. */
export const shortSection = (key: string | null | undefined, course: string | null | undefined) =>
  key && course && key.startsWith(`${course} `) ? key.slice(course.length + 1) : (key ?? "—");

const letter = (key: string | null | undefined) => key?.split(" ")[1] ?? "—";

const conflictsWith = (meta: AuditEvent["meta"] | undefined) =>
  typeof meta?.conflictsWith === "string" && meta.conflictsWith ? meta.conflictsWith : "another section";

const isConflictOverride = (meta: AuditEvent["meta"] | undefined) => meta?.conflictOverride === true;

/** History label + change cell for a move. A move recorded with `conflictOverride` is an old row: before 2026-11-05 a
 *  page's "Save anyway" could keep a Monday-to-Thursday clash. That button, the API flag and the Python op's `force`
 *  are gone (2026-11-10), so no new row carries it; the label says when it happened instead of naming a button. */
export function describeMoveAudit(
  e: Pick<AuditEvent, "course" | "from" | "to" | "meta">,
): { label: string; change: string } {
  const change = `${shortSection(e.from, e.course)} → ${shortSection(e.to, e.course)}`;
  if (!isConflictOverride(e.meta)) return { label: "Move", change };
  return { label: "Move (clash kept under the old rule)", change: `${change} · conflicts with ${conflictsWith(e.meta)}` };
}

/** One-line description for a student's history list (Review). */
export function describeStudentEvent(e: Pick<AuditEvent, "action" | "course" | "from" | "to" | "meta">): string {
  switch (e.action) {
    case "move":
      return isConflictOverride(e.meta)
        ? `Moved ${e.course} ${letter(e.from)} → ${letter(e.to)} (clash kept under the old rule · conflicts with ${conflictsWith(e.meta)})`
        : `Moved ${e.course} ${letter(e.from)} → ${letter(e.to)}`;
    case "add":
      return `Added ${e.course} ${letter(e.to)}`;
    case "swap":
      return `Swapped onto ${e.course} ${letter(e.to)}`;
    case "override":
      return `Overrode exemption: ${e.course} ${letter(e.to)}`;
    case "drop":
      return `Dropped ${e.course} ${letter(e.from)}`;
    case "lock":
      return `Locked ${e.to ?? e.course}`;
    case "unlock":
      return `Unlocked ${e.to ?? e.course}`;
    case "undo":
      return e.course
        ? `Undid ${e.course} ${letter(e.from)} → ${letter(e.to)}`
        : "Undid last change";
    // advisor change requests (brief 4)
    case "change_requested":
    case "change_withdrawn":
    case "change_approved":
    case "change_rejected": {
      const word = { change_requested: "sent", change_withdrawn: "withdrawn", change_approved: "approved", change_rejected: "rejected" }[e.action];
      const to = typeof e.meta?.toCourse === "string" && e.meta.toCourse !== e.course ? (e.to ?? "—") : letter(e.to);
      return `Advisor request ${word}: ${e.course} ${letter(e.from)} → ${to}`;
    }
    default:
      return `${e.action.replace("_", " ")} ${e.course ?? ""}`.trim();
  }
}

/** Compact list of Ask-batch rows for History / audit. */
export function describeBatchChanges(
  changes: unknown,
  extra = 0,
): string {
  if (!Array.isArray(changes) || !changes.length) {
    return extra ? `${extra} change${extra === 1 ? "" : "s"}` : "";
  }
  const shown = changes.slice(0, 8).map((row) => {
    if (!row || typeof row !== "object") return "";
    const c = row as Record<string, unknown>;
    const student = typeof c.student === "string" ? c.student : "";
    const course = typeof c.course === "string" ? c.course : "";
    const from = typeof c.from === "string" ? shortSection(c.from, course) : "—";
    // round 8: an "add" row without a section put the course back as unplaced, not dropped
    const to = typeof c.to === "string" ? shortSection(c.to, course) : c.kind === "add" ? "added back, needs a section" : "dropped";
    return `${student} ${course} ${from} → ${to}`.trim();
  }).filter(Boolean);
  const more = changes.length > 8 ? ` · +${changes.length - 8} more` : "";
  return `${shown.join("; ")}${more}`;
}

/** History table "what changed" cell for an undo. */
export function describeUndoChange(
  e: Pick<AuditEvent, "student" | "course" | "from" | "to" | "meta">,
  runLabel: string,
): string {
  if (e.student && e.course) {
    return `${e.student} · ${e.course} ${shortSection(e.from, e.course)} → ${shortSection(e.to, e.course)}`;
  }
  return `Run ${runLabel} · undo`;
}

/** 2026-11-20: the rooms a person confirmed past their seats on a save (a hand edit or batch, an undo, a restore, an
 *  Ask change or its undo), from the event's own record: "Confirmed past a room's seats: HBH 1002 · 95-703 A 4/3"
 *  (students at that moment / seats). The first three by name, then how many more; "" when the save confirmed none. */
export function overRoomConfirmedLine(meta: AuditEvent["meta"] | undefined): string {
  return roomsLine(meta, "overRoomConfirmed", "Confirmed past a room's seats");
}

/** 2026-11-20: the rooms a build left past their seats because the office's own placements fill them (store.ts
 *  createRun records `overRoomKept`; nobody confirmed them, Mark final asks): "Kept past a room's seats: HBH A301 ·
 *  90-710 A + 90-710 B + 94-804 B1 163/150". "" when the build left none. */
export function overRoomKeptLine(meta: AuditEvent["meta"] | undefined): string {
  return roomsLine(meta, "overRoomKept", "Kept past a room's seats");
}

function roomsLine(meta: AuditEvent["meta"] | undefined, field: "overRoomConfirmed" | "overRoomKept", words: string): string {
  const list = meta?.[field];
  const rooms = Array.isArray(list) ? (list as unknown[]).filter((x): x is string => typeof x === "string") : [];
  if (!rooms.length) return "";
  const shown = rooms.slice(0, 3);
  // `overRoomCount` is how many rooms there were when the record was cut short (store.ts overRoomRecord)
  const total = Math.max(rooms.length, typeof meta?.overRoomCount === "number" ? meta.overRoomCount : 0);
  return `${words}: ${shown.join(", ")}${total > shown.length ? `, and ${total - shown.length} more` : ""}`;
}
