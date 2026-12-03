// A Firestore document's stored size (2026-11-22, review of PR 170): the documented rules
// (firebase.google.com/docs/firestore/storage-size), so a write past the 1 MiB document limit can be refused with a
// sentence before it is sent, in place of Firestore's INVALID_ARGUMENT. Pure (no Firebase): safe for node:test, the
// browser and the server. Checked byte for byte against the Firestore emulator (tests/live-emulator.test.mjs).
//
// A string is its UTF-8 bytes + 1; a number (whole or not) 8; true, false and null 1; a date or timestamp 8; bytes
// their length; a geographical point 16; a reference its document's name; an array the sum of its values; a map the
// sum of its field names (UTF-8 bytes + 1) and their values; a document its name (each collection and document id in
// its path, UTF-8 bytes + 1, then 16 more) + its fields + 32.
// An empty array or map counts 1 byte: the emulator charges an empty map 1 byte where the rules say 0, so this never
// counts less than either.

/** The most one Firestore document may hold. */
export const FIRESTORE_DOC_LIMIT = 1_048_576;

/** A string's length in UTF-8 bytes (a lone surrogate is sent as U+FFFD, 3 bytes). */
export function utf8Bytes(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

const isTimestamp = (v: object): boolean =>
  v instanceof Date || (typeof (v as { toMillis?: unknown }).toMillis === "function" && typeof (v as { nanoseconds?: unknown }).nanoseconds === "number");
const isGeoPoint = (v: object): boolean =>
  typeof (v as { latitude?: unknown }).latitude === "number" && typeof (v as { longitude?: unknown }).longitude === "number" && typeof (v as { isEqual?: unknown }).isEqual === "function";
/** A DocumentReference (an SDK object, never a plain map that happens to have these fields): its path, never its
 *  fields (they hold the SDK's own objects). */
const referencePath = (v: object): string | null => {
  const r = v as { path?: unknown; id?: unknown; firestore?: unknown };
  const sdk = Object.getPrototypeOf(v) !== Object.prototype && typeof r.firestore === "object" && r.firestore !== null;
  return sdk && typeof r.path === "string" && typeof r.id === "string" ? r.path : null;
};
/** A document's name: each collection and document id in its path, UTF-8 bytes + 1, then 16 more. */
const nameSize = (path: string): number => path.split("/").reduce((n, id) => n + utf8Bytes(id) + 1, 0) + 16;

/** The stored size of one field value. `undefined` counts as null (the Admin SDK refuses it, so it is never less). */
export function firestoreValueSize(value: unknown): number {
  if (value === null || value === undefined || typeof value === "boolean") return 1;
  if (typeof value === "number" || typeof value === "bigint") return 8;
  if (typeof value === "string") return utf8Bytes(value) + 1;
  if (typeof value !== "object") return 1;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (isTimestamp(value)) return 8;
  if (isGeoPoint(value)) return 16;
  const ref = referencePath(value);
  if (ref !== null) return nameSize(ref);
  if (Array.isArray(value)) return Math.max(1, value.reduce((n: number, v) => n + firestoreValueSize(v), 0));
  return Math.max(1, fieldsSize(value as Record<string, unknown>));
}

/** A map's fields, or a document's: each field name (UTF-8 bytes + 1) and its value. */
function fieldsSize(fields: Record<string, unknown>): number {
  let n = 0;
  for (const [name, v] of Object.entries(fields)) n += utf8Bytes(name) + 1 + firestoreValueSize(v);
  return n;
}

/** The stored size of the document at `path` ("terms/t1/choices/sheet") holding `fields`. */
export function firestoreDocSize(path: string, fields: Record<string, unknown>): number {
  return nameSize(path) + fieldsSize(fields) + 32;
}
