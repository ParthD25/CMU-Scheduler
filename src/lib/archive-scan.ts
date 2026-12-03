// Scan filed artifacts for names or original Andrew IDs. Used by the Files gate, cleanup, and tests.

import { ANON_ID_RE, SYNTH_ID_RE } from "./types";

export type PrivacyHit = { kind: "name_column" | "raw_id" | "raw_workbook"; detail: string };

const NAME_HEADERS = new Set([
  "name",
  "first",
  "last",
  "surname",
  "given_name",
  "first_name",
  "last_name",
  "full_name",
  "preferred_name",
  "student_name",
  "legal_name",
]);

const ID_HEADERS = new Set([
  "andrew_id",
  "andrewid",
  "andrew",
  "id",
  "student_id",
  "user_id",
  "andrew_email",
]);

function norm(h: string): string {
  return h
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function isStoredId(id: string): boolean {
  const t = id.trim();
  return ANON_ID_RE.test(t) || SYNTH_ID_RE.test(t);
}

export function looksLikeAndrewId(id: string): boolean {
  const t = id.trim();
  if (!t || isStoredId(t)) return false;
  if (/^\d{2}-\d{3}/.test(t)) return false;
  return /^[a-z][a-z0-9._-]{1,20}$/i.test(t);
}

export function isRawWorkbookName(filename: string, kind = ""): boolean {
  const n = `${filename} ${kind}`.toLowerCase();
  return /\bmaster_sheet\b/.test(n) || (/\.xlsx$/i.test(filename) && /master_sheet/i.test(filename));
}

export function scanTable(filename: string, headers: string[], rows: string[][], kind = ""): PrivacyHit[] {
  const hits: PrivacyHit[] = [];
  if (isRawWorkbookName(filename, kind)) {
    hits.push({ kind: "raw_workbook", detail: filename });
    return hits;
  }
  const norms = headers.map(norm);
  for (const [i, h] of norms.entries()) {
    if (!(NAME_HEADERS.has(h) || h === "name" || h.endsWith("_name") || h.startsWith("name_"))) continue;
    if (rows.some((r) => (r[i] ?? "").trim())) hits.push({ kind: "name_column", detail: h });
  }
  const idCols = norms
    .map((h, i) => (ID_HEADERS.has(h) || h === "andrew_id" ? i : -1))
    .filter((i) => i >= 0);
  const seen = new Set<string>();
  for (const row of rows) {
    for (const i of idCols.length ? idCols : [0]) {
      const raw = (row[i] ?? "").trim();
      if (!looksLikeAndrewId(raw) || seen.has(raw.toLowerCase())) continue;
      seen.add(raw.toLowerCase());
      hits.push({ kind: "raw_id", detail: raw });
    }
  }
  return hits;
}

export function scanCsvText(filename: string, text: string, kind = ""): PrivacyHit[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const split = (line: string) => line.split(",").map((c) => c.replace(/^"|"$/g, "").trim());
  const headers = split(lines[0]);
  const rows = lines.slice(1).map(split);
  return scanTable(filename, headers, rows, kind);
}

export function privacyError(hits: PrivacyHit[]): string | null {
  if (!hits.length) return null;
  if (hits.some((h) => h.kind === "raw_workbook")) {
    return "The original Master sheet is not stored. File the sanitized extract instead.";
  }
  if (hits.some((h) => h.kind === "name_column")) {
    return "This file still has name columns. Drop names before filing.";
  }
  return "This file still has original Andrew IDs. Hash IDs in the browser before filing.";
}
