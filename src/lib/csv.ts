// Pure CSV writing, shared by the browser's downloads (files.ts saveCsv) and the server's own CSV answers (the access
// review, security T1.2), so the formula-injection guard lives in one place: a text cell that a spreadsheet would run
// as a formula (it starts with =, +, -, @, a tab or a carriage return: "=HYPERLINK(…)", "@SUM(…)") is written with a
// leading apostrophe, which every spreadsheet shows as text. Numbers and booleans are written as they are. No DOM, no
// Node: safe to import from a route and from a page.

export type CsvValue = string | number | boolean | null | undefined;

const FORMULA_START = /^[=+\-@\t\r]/;

/** One RFC 4180 cell: empty for null / undefined; a formula-looking text cell gets a leading apostrophe; quoted (with
 *  its quotes doubled) when it holds a comma, a quote or a line break. */
export function csvCell(v: CsvValue): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (typeof v === "string" && FORMULA_START.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The whole file: the header row, then the rows, CRLF between lines and after the last (RFC 4180). */
export const csvText = (header: readonly string[], rows: readonly (readonly CsvValue[])[]): string =>
  [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
