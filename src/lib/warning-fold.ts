// Pure (no Firebase; node:test and browser). Which warning lines Upload and Results fold behind one closed line (the
// owner, 2026-11-20: Erin does not need notes about classes no program uses).
//
// A line is folded only when all of these hold:
//   * the converter marked it as about one section's inventory (`about`, a kind in INVENTORY_KINDS: TBA, -1 units, a
//     room not on the sheet, no meeting time);
//   * the classes the programs use are known (program-use.ts gives a set, not null);
//   * the class is not one of them. For a room not on the sheet: it names sections, and none is a program class.
// Every other line always shows: an unmarked line (one that names a student, a tab row, a room past its seats, an
// error, a run note, or any line from an older report), and a marked line about a program class. Order is kept.
// Folding hides nothing from a stored count, a download or the build's acknowledged warnings.

import { isProgramSection } from "./program-use";
import { INVENTORY_KINDS, type IssueAbout } from "./types";

export { INVENTORY_KINDS };

/** True when the line is folded (see the rules above). */
export function isFolded(about: IssueAbout | null | undefined, use: ReadonlySet<string> | null): boolean {
  if (!about || use === null) return false;
  if (!(INVENTORY_KINDS as readonly string[]).includes(about.kind)) return false;
  if (about.kind === "room_unknown") {
    const keys = about.sections ?? [];
    return keys.length > 0 && !keys.some((k) => isProgramSection(use, k));
  }
  return !!about.section && !isProgramSection(use, about.section);
}

/** The lines split into those shown and those folded, each in its own order. */
export function foldNotes<T extends { about?: IssueAbout | null }>(
  lines: readonly T[],
  use: ReadonlySet<string> | null,
): { shown: T[]; folded: T[] } {
  const shown: T[] = [];
  const folded: T[] = [];
  for (const line of lines) (isFolded(line.about, use) ? folded : shown).push(line);
  return { shown, folded };
}

/** The closed line's words: "3 more notes are about classes no program uses". */
export function foldSummary(n: number): string {
  return `${n.toLocaleString("en-US")} more ${n === 1 ? "note is" : "notes are"} about classes no program uses`;
}

/** One convert group as Upload's panel 2 shows it (convert-snapshot.ts ConvertWarningGroup), with `marks`: what each
 *  of its `count` lines is about, in order, null for an unmarked line. */
export interface FoldableGroup {
  type: string;
  count: number;
  message: string;
  examples: string[];
  marks?: (IssueAbout | null)[];
}

/** The convert groups the inventory lines land in (scheduler/school_bundle.py group_warnings): TBA lines in "tba", the
 *  rest in "other". No other group ever folds, not even in part. */
const FOLDING_GROUPS: readonly string[] = ["tba", "other"];

/** How a convert group shows once the classes the programs use are known:
 *  - no marks (an older engine, a snapshot that lost them), or nothing folded: as it is;
 *  - every line folded: hidden;
 *  - some lines folded: a "tba" or "other" group gets a message about the lines left and keeps the examples left. Any
 *    other type never folds part of itself (its lines are not inventory lines) and shows as it is. */
export function foldGroup<G extends FoldableGroup>(
  g: G,
  use: ReadonlySet<string> | null,
): { hidden: boolean; count: number; message: string; examples: string[]; folded: number } {
  const marks = g.marks;
  const asIs = { hidden: false, count: g.count, message: g.message, examples: g.examples, folded: 0 };
  if (!marks || marks.length !== g.count || use === null || !FOLDING_GROUPS.includes(g.type)) return asIs;
  const foldedAt = marks.map((m) => isFolded(m, use));
  const folded = foldedAt.filter(Boolean).length;
  if (!folded) return asIs;
  if (folded === g.count) return { hidden: true, count: 0, message: "", examples: [], folded };
  const left = g.count - folded;
  const examples = g.examples.filter((_, i) => !foldedAt[i]);
  if (g.type === "tba") {
    const keys = [...new Set(marks.filter((m, i) => !foldedAt[i] && m?.section).map((m) => m!.section!))];
    const n = keys.length || left;
    const shownKeys = keys.length > 10 ? `${keys.slice(0, 10).join(", ")} and ${keys.length - 10} more` : keys.join(", ");
    const message =
      `${n} ${n === 1 ? "class" : "classes"} your programs use ${n === 1 ? "has" : "have"} no set time (TBA)` +
      `${shownKeys ? `: ${shownKeys}` : ""}. Build asks once whether to place students in them, and the answer is kept for the term on the Build page.`;
    return { hidden: false, count: left, message, examples, folded };
  }
  if (g.type === "other") return { hidden: false, count: left, message: `${left} other note(s).`, examples, folded };
  return asIs;
}

/** A line's `about` read from anything stored or sent (store.ts importReport, a convert snapshot), display only. A
 *  known kind is kept with its strings bounded (a section key up to 60 characters, a room up to 80, at most 50 section
 *  keys); anything else is no `about` at all, and the line simply always shows. A room named by more than 50 sections
 *  keeps its kind and room but no keys, so it is never folded. */
export function parseAbout(v: unknown): IssueAbout | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const a = v as Record<string, unknown>;
  if (typeof a.kind !== "string" || !(INVENTORY_KINDS as readonly string[]).includes(a.kind)) return undefined;
  const text = (x: unknown, max: number) => (typeof x === "string" && x.trim() && x.length <= max ? x : undefined);
  const section = text(a.section, 60);
  const room = text(a.room, 80);
  const keys = Array.isArray(a.sections) ? a.sections.map((k) => text(k, 60)) : [];
  const sections = keys.length && keys.length <= 50 && keys.every((k) => k !== undefined) ? (keys as string[]) : undefined;
  return {
    kind: a.kind as IssueAbout["kind"],
    ...(section ? { section } : {}),
    ...(room ? { room } : {}),
    ...(sections ? { sections } : {}),
  };
}
