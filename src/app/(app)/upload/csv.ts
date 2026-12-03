// Pure helpers for the Upload page (no imports, so `node --test csv.test.mjs` can load this file directly).

// scheduler/privacy.py PII_COLUMNS and the Andrew ID aliases of scheduler/ingest.py (same order).
export const PII = new Set([
  "name",
  "first",
  "last",
  "surname",
  "given_name",
  "first_name",
  "last_name",
  "full_name",
  "preferred_name",
  "email",
  "phone",
  "address",
  "dob",
  "date_of_birth",
  "citizenship",
  "ssn",
  "student_number",
  "gender",
  "sex",
]);
/** scheduler/privacy.py PII_TOKENS / is_pii: a personal word in a header (students and exemptions files only). */
export const PII_TOKENS = ["name", "email", "mail", "birth", "dob", "phone", "address", "ssn", "citizenship", "gender", "sex"];
export const isPii = (h: string) => PII.has(h) || PII_TOKENS.some((t) => h.split("_").includes(t) || h.startsWith(t));
/** Name / First / Last stay on the students file so Results and exports can show them. */
export const NAME_HEADERS = new Set([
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
  "family_name",
]);
const NAME_KEEP_TOKENS = ["name", "first", "last", "surname", "given"];
export const isNameHeader = (h: string) =>
  NAME_HEADERS.has(h) || NAME_KEEP_TOKENS.some((t) => h.split("_").includes(t) || h.startsWith(t));
/** scheduler/privacy.py MIN_SECRET: shorter term secrets let pseudonyms be brute-forced back to Andrew IDs. */
export const MIN_SECRET = 16;
export const ID_ALIASES = ["andrew_id", "andrewid", "andrew", "id", "student_id", "user_id", "email", "andrew_email"];
/** Export columns the engine splits into several fields (scheduler/ingest.py DERIVED_SOURCES). */
export const DERIVED_SOURCES: Record<string, string[]> = {
  course: ["subject", "catalog_nbr", "catalog_number"],
  days: ["mtg_pattern", "meeting_pattern"],
  time: ["mtg_pattern", "meeting_pattern"],
};

/** Same as scheduler/ingest._norm_header. */
export const normHeader = (h: string) =>
  h
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

/** RFC 4180 CSV -> rows (blank lines skipped, like pandas). */
export function parseCsv(text: string): string[][] {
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
export const toCsv = (rows: string[][]) => rows.map((r) => r.map(quote).join(",")).join("\n") + "\n";

export const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
export const b64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/** privacy.pseudonym: "s" + hex(HMAC-SHA256(secret, id.trim().toLowerCase()))[0:7]. */
export async function pseudonymizer(secret: string): Promise<(id: string) => Promise<string>> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return async (id) => {
    const msg = id.trim().toLowerCase();
    return msg ? "s" + hex(await crypto.subtle.sign("HMAC", key, enc.encode(msg))).slice(0, 7) : id;
  };
}

/** Reject ambiguous names before selecting or transforming a per-person ID column. */
export function assertUniqueHeaders(headers: string[]): void {
  const seen = new Set<string>();
  for (const h of headers) {
    if (h && seen.has(h)) throw new Error("Duplicate column headers: give each column a unique name before uploading.");
    if (h) seen.add(h);
  }
}
