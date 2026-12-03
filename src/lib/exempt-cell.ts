// The exemptions cell reader, the browser's twin of scheduler/school_bundle.py read_exemption_cell (2026-11-20, the
// owner's build plan 3.1): one grammar for the Students tab and every exemptions or placement tab. A cell that starts
// with an exempt word means exempt from that cell's requirement; a course number or a section key places the student;
// "exempt from 90-711" is an exemption, never a placement into 90-711; everything else is asked on Upload. The school
// master export leaves exactly the exempt cells alone. tests/fixtures/exemption_cell_vectors.json holds the cases both
// readers must read the same way (exempt-cell.test.mjs runs them through both). No imports, so `node --test` can load
// this file directly.

export const EXEMPT_WORDS: readonly string[] = ["EXEMPT", "EXEMPTED", "WAIVED", "WAIVER"];

/** Words after an exempt word that make the cell a question: it may not be a plain exemption. */
export const HOLD_WORDS: ReadonlySet<string> = new Set([
  "pending", "see", "note", "notes", "tbd", "tba", "maybe", "unless", "if", "not", "no", "or", "check", "ask",
  "waiting", "until", "placed", "place", "take", "takes", "taking", "instead", "into",
  "denied", "rejected", "revoked", "withdrawn", "expired", "requested", "awaiting", "unapproved",
  // 2026-11-25 review: more words that say the exemption is not (or not yet) in effect
  "declined", "refused", "cancelled", "canceled", "rescinded", "reversed", "void", "voided", "lapsed", "submitted",
  "under", "progress", "outstanding",
]);

/** 2026-11-25 review: an invisible character (a soft hyphen, a zero-width space, a byte-order mark) can split a hold
 *  word in two, and a letter of another script can stand in for a Latin one ("p\u0435nding" with a Cyrillic e), so
 *  HOLD_WORDS never sees the word. An exempt cell with either is asked (read_exemption_cell reads it the same way). */
const HIDDEN_OR_FOREIGN = /\p{Cf}|(?![\x00-\x7F])\p{L}/u;

export type CellKind = "blank" | "exempt" | "placement" | "unreadable";

/** How one cell reads. `course`: the course it exempts or places into; `section`: a placement's letter; `named`: the
 *  course(s) an exempt or unreadable cell names (comma-joined when two); `why`: why a cell is unreadable. */
export interface CellRead {
  kind: CellKind;
  course: string;
  section: string;
  named: string;
  why: string;
}

const CELL_COURSE = /(?<!\d)(\d{2})\s*-?\s*(\d{3})(?!\d)/g;
const SECTION_KEY = /^\s*(\d{2})\s*-?\s*(\d{3})\s+([A-Za-z][A-Za-z0-9]*)\s*$/;
const WHOLE_COURSE = /^(\d{2})\s*-?\s*(\d{3})$/;
const SECTION_LIKE = /^[A-Za-z]\d*$/;
const CELL_DASHES = /[\u2010-\u2015\u2212\ufe63\uff0d]/g;

const read = (kind: CellKind, more: Partial<Omit<CellRead, "kind">> = {}): CellRead => ({
  kind, course: "", section: "", named: "", why: "", ...more,
});

/** One cell, read against its column's (or tab's) course (null: a tab named for no course) and this term's either-or
 *  sets. The same grammar, in the same order, as read_exemption_cell. */
export function readCell(
  value: string | null | undefined,
  cellCourse?: string | null,
  sets: readonly (readonly string[])[] = [],
): CellRead {
  // the engine's collapse_ws: any run of spaces (a non-breaking space too) is one space, trimmed
  // NFKC first (a full-width "９０７１１" is 90711, as in read_exemption_cell), then a dash pasted from Word or email
  // (en dash, minus sign, ...) reads as "-", so "90\u2013711" is 90-711
  const raw = String(value ?? "").normalize("NFKC");
  // read before the spaces are collapsed: \s takes in a byte-order mark here, and Python's does not
  const hidden = HIDDEN_OR_FOREIGN.test(raw);
  const text = raw.replace(/\s+/g, " ").replace(CELL_DASHES, "-").trim();
  if (!text) return read("blank");
  const core = text.replace(/[.,;:! ]+$/, "").trim();
  if (text.includes("?")) return read("unreadable", { why: "question" });
  const named = [...new Set([...core.matchAll(CELL_COURSE)].map((m) => `${m[1]}-${m[2]}`))];
  const words = core.replace(CELL_COURSE, " ").match(/[A-Za-z0-9]+/g) ?? [];
  const joined = named.join(", ");
  if (EXEMPT_WORDS.includes((words[0] ?? "").toUpperCase())) {
    const later = words.slice(1);
    if (hidden || later.some((w) => HOLD_WORDS.has(w.toLowerCase()))) return read("unreadable", { named: joined, why: "words" });
    if (later.some((w) => SECTION_LIKE.test(w) && !/^\d+$/.test(w))) return read("unreadable", { named: joined, why: "section_like" });
    if (named.length >= 2) return read("unreadable", { named: joined, why: "two_courses" });
    const one = named[0] ?? "";
    if (cellCourse) {
      if (!one || one === cellCourse || sets.some((s) => s.includes(one) && s.includes(cellCourse))) {
        // review (2026-11-21): the course named is the one the student is exempt from (read_exemption_cell)
        return read("exempt", { course: one || cellCourse, named: one });
      }
      return read("unreadable", { named: one, why: "other_course" });
    }
    if (one) return read("exempt", { course: one, named: one });
    return read("unreadable", { why: "no_course" });
  }
  const key = SECTION_KEY.exec(core);
  if (key) return read("placement", { course: `${key[1]}-${key[2]}`, section: (key[3] ?? "").toUpperCase() });
  const whole = WHOLE_COURSE.exec(core);
  if (whole) return read("placement", { course: `${whole[1]}-${whole[2]}` });
  if (named.length >= 2) return read("unreadable", { named: joined, why: "two_courses" });
  return read("unreadable", { named: joined, why: "words" });
}

/** A course cell that marks an exemption from its course's requirement. With no course it means "starts like an exempt
 *  cell and has no hold word": the export's leave-alone test for a cell whose column is not known. */
export function isExemptCell(
  value: string | null | undefined,
  course?: string | null,
  sets?: readonly (readonly string[])[],
): boolean {
  const r = readCell(value, course, sets);
  if (r.kind === "exempt") return true;
  // no course: an exempt word with nothing in the way reads as unreadable (no_course); it still starts like one
  return !course && r.kind === "unreadable" && r.why === "no_course";
}
