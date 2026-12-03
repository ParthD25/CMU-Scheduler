// Hash or restore Andrew IDs in filed CSV text. Browser hashing uses the term secret.

import { ANON_ID_RE } from "./types";

const ID_HEADERS = new Set(["andrew_id", "andrewid", "andrew", "id", "student_id", "user_id", "email", "andrew_email"]);

function norm(h: string): string {
  return h
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const end = () => {
    row.push(cell);
    if (row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[i++];
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      end();
    } else cell += c;
  }
  if (cell !== "" || row.length) end();
  return rows;
}

const quote = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const toCsv = (rows: string[][]) => rows.map((r) => r.map(quote).join(",")).join("\n") + (rows.length ? "\n" : "");

export async function hashCsvAndrewIds(
  text: string,
  hash: (id: string) => Promise<string>,
): Promise<{ text: string; pairs: [string, string][] }> {
  const rows = parseCsv(text);
  if (!rows.length) return { text, pairs: [] };
  const headers = rows[0].map(norm);
  const idCols = headers.map((h, i) => (ID_HEADERS.has(h) ? i : -1)).filter((i) => i >= 0);
  if (!idCols.length) return { text, pairs: [] };
  const pairs: [string, string][] = [];
  const next = [rows[0]];
  for (const row of rows.slice(1)) {
    const copy = row.slice();
    for (const i of idCols) {
      const raw = (copy[i] ?? "").trim();
      if (!raw || ANON_ID_RE.test(raw)) continue;
      const stored = await hash(raw);
      if (stored !== raw) pairs.push([stored, raw]);
      copy[i] = stored;
    }
    next.push(copy);
  }
  return { text: toCsv(next), pairs };
}

export function restoreCsvAndrewIds(text: string, map: Record<string, string>): string {
  if (!Object.keys(map).length) return text;
  let out = text;
  for (const [stored, original] of Object.entries(map)) {
    if (!stored || !original || stored === original) continue;
    out = out.split(stored).join(original);
  }
  return out;
}
