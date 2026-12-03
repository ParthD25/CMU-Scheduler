// Browser-side file helpers for /exports, /history and /grid: save a download, build a CSV (formula-injection guard),
// read an upload as base64, and the short date/actor formats used in their tables.
import { csvText, type CsvValue } from "./csv";
import { when as whenEt } from "./time-text";

function save(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const fromBase64 = (data: string) => Uint8Array.from(atob(data), (c) => c.charCodeAt(0));

export const saveBase64 = (name: string, type: string, data: string) =>
  save(name, new Blob([fromBase64(data) as BlobPart], { type }));

/** One zip of already-built files (advisor workbooks). */
export async function saveZip(name: string, files: { name: string; data: Uint8Array }[]) {
  const { writeZipOfFiles } = await import("./xlsx");
  save(name, new Blob([await writeZipOfFiles(files) as BlobPart], { type: "application/zip" }));
}

/** RFC 4180 CSV. Cells that a spreadsheet would run as a formula get a leading apostrophe (csv.ts: the same guard
 *  the server's own CSV answers use, security T1.2). */
export function saveCsv(name: string, header: string[], rows: CsvValue[][]) {
  save(name, new Blob([csvText(header, rows)], { type: "text/csv;charset=utf-8" }));
}

/** One-sheet or multi-sheet .xlsx download (headers + rows). */
export async function saveXlsx(
  name: string,
  sheets: { name: string; header: string[]; rows: (string | number | boolean | null | undefined)[][] }[],
) {
  const { writeSimpleXlsx } = await import("./xlsx");
  const bytes = await writeSimpleXlsx(sheets.map((s) => ({ name: s.name, rows: [s.header, ...s.rows] })));
  save(name, new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
}

export const readBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(new Error("Couldn't read that file."));
    r.readAsDataURL(file);
  });

/** "Oct 28, 10:51 AM ET", "—" for none: the one time format (round 9, QA U19, time-text.ts). */
export const when = (iso: string | null | undefined) => whenEt(iso);

/** "lead@example.edu" -> "lead" (the full address goes in a title). */
export const who = (email: string | null | undefined) => (email ? email.split("@")[0] : "—");

export const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");

/** "Term name" -> "Term_name" for file names. */
export const slug = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
