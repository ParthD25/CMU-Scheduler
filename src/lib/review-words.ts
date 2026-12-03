// Plain words for Review › Students (round 9, QA U10, D9): a version is "Version 5 · Undo · latest", not "v5 UNDO
// Latest", and the Locked filter says what is locked and where the locks came from. Pure, so node --test loads it.
import type { VersionKind } from "./types";

const n = (x: number) => x.toLocaleString("en-US");
const plural = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;

/** What made a version, in a word or two. An Ask batch says so; the batch that undid one says that. */
export const VERSION_WORDS: Record<VersionKind, string> = {
  engine: "Build",
  move: "Move",
  drop: "Drop",
  add: "Add",
  swap: "Swap",
  override: "Override",
  lock: "Lock",
  unlock: "Unlock",
  reimport: "Re-import",
  restore: "Restore",
  undo: "Undo",
  batch: "Change",
  withdrawals: "Withdrawals",
};

/** `words` is the page's own table (History says "Built", "Imported sheet"); an Ask batch reads the same on every page
 *  (round 9 review: History once called every batch, a staff swap or a requirement drop too, "Ask change"). */
export function versionKindWords(
  v: { kind: VersionKind; via?: string | null; revertOf?: string | null },
  words: Record<VersionKind, string> = VERSION_WORDS,
): string {
  if (v.kind === "batch" && v.via === "ask") return v.revertOf ? "Ask change undone" : "Ask change";
  return Object.prototype.hasOwnProperty.call(words, v.kind) ? words[v.kind] : String(v.kind);
}

/** "Version 5 · Undo · latest"; "· viewing" for an older version on screen; neither for the rest (QA U10). */
export function versionLabel(
  v: { number: number; kind: VersionKind; via?: string | null; revertOf?: string | null },
  where: { latest: boolean; viewing: boolean },
): string {
  return [`Version ${v.number}`, versionKindWords(v), where.latest ? "latest" : where.viewing ? "viewing" : null].filter(Boolean).join(" · ");
}

/**
 * The Locked filter in words (QA D9: "Locked 333" alone said neither what was locked nor why). `students` = students
 * with a locked placement (the filter's count), `placements` = locked rows of the version, `fromMaster` = the rows the
 * first build kept from the Master sheet's section letters (run.seededFromMaster.kept; 0 when it kept none). E.g.
 * "333 students have a locked placement (1,667 placements): a re-run keeps them where they are. 1,667 placements were
 * kept from the Master sheet when this schedule was first built."
 */
export function lockedWords(students: number, placements: number, fromMaster: number): string {
  if (!placements) return "No placement is locked: a re-run may move any student.";
  const head = `${plural(students, "student")} ${students === 1 ? "has" : "have"} a locked placement (${plural(placements, "placement")}): a re-run keeps ${placements === 1 ? "it" : "them"} where ${placements === 1 ? "it is" : "they are"}.`;
  if (!fromMaster) return head;
  return `${head} ${plural(fromMaster, "placement")} ${fromMaster === 1 ? "was" : "were"} kept from the Master sheet when this schedule was first built.`;
}
