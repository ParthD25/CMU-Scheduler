// A filed document's friendly name (round 9, QA U16): History's Documents listed raw names like
// "TEST_QA-security-2026-10-26-All-programs-school_master-20261026-163552.xlsx". The row now reads "QA security ·
// School master" (the term, then the file type, and the program when it is one program's file), with the full name on
// hover; the row's own date, FINAL chip and source word stay beside it. Pure, so node --test runs it.
import { ALL_PROGRAMS, SHARED_INPUTS } from "./archive-naming";

const words = (s: string) => {
  const t = s.replace(/_+/g, " ").trim();
  return t ? t[0].toUpperCase() + t.slice(1) : "";
};

/** "Fall 2027 · School master", "Fall 2027 · Advisor BIDA", "Fall 2027 · Section roster 95-703-A · BIDA", with
 *  " (.pdf)" for a file that isn't a workbook. A document with no kind (one added by hand before kinds were kept) keeps
 *  its own name. */
export function friendlyFileName(f: { filename: string; kind: string; program: string }, termName: string): string {
  const kind = (f.kind ?? "").trim();
  if (!kind) return f.filename;
  const split = /^([a-z_]+)-(.+)$/i.exec(kind); // "section_roster-95-703-A": the type, then what it is of
  const label = split ? `${words(split[1])} ${split[2]}` : words(kind);
  const program = f.program && f.program !== ALL_PROGRAMS && f.program !== SHARED_INPUTS && !label.includes(f.program) ? ` · ${f.program}` : "";
  const ext = /\.([a-z0-9]+)$/i.exec(f.filename)?.[1]?.toLowerCase();
  return `${termName ? `${termName} · ` : ""}${label}${program}${ext && ext !== "xlsx" ? ` (.${ext})` : ""}`;
}
