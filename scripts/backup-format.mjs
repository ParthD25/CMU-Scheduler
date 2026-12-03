// The encrypted backup file (security T1.7), shared by scripts/backup-export.mjs (which writes it and checks it with
// --verify) and, later, the restore (T3.2, not built). No database, no network: src/lib/backup-export.test.mjs runs it
// on its own. FERPA data: the plain text exists only in memory; what reaches the disk is encrypted.
//
// The file, version 1:
//   line 1   a JSON header, then "\n". Never data: the format and version, when, from which target, the key
//            derivation (scrypt with its N, r, p and a random 16-byte salt), the cipher (AES-256-GCM with a random
//            12-byte nonce), and the number of documents per collection ("terms/*/runs/*/versions": 120, ...).
//   the rest the ciphertext of gzip(JSONL), then the 16-byte GCM authentication tag. One JSONL line per document:
//            {"path": "terms/t1/runs/r1", "data": {...}} with Firestore's own types spelled out ({"$type":
//            "timestamp", "seconds", "nanos"}, "bytes" as base64, "ref", "geo"; a map that has its own "$type" key is
//            wrapped as {"$type": "map", "value"}), so a restore can put back exactly what was read.
// The header's exact bytes are the cipher's additional authenticated data: changing a count, the salt, the nonce or
// anything else in it fails the tag just as a changed byte of the ciphertext does. The key is
// scrypt(passphrase in Unicode NFC, salt) with N = 2^17, r = 8, p = 1 (128 MiB, about half a second): a stolen file
// costs an attacker that much per guess. The passphrase is at least 12 characters and comes from the person running
// the script (BACKUP_PASSPHRASE or a hidden prompt); it is never stored, printed or written into the file.
import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb } from "node:crypto";
import { promisify } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { DocumentReference, GeoPoint, Timestamp } from "firebase-admin/firestore";
import { Refusal } from "./admin-target.mjs";

const scrypt = promisify(scryptCb);

export const FORMAT = "cmu-scheduler-backup";
export const VERSION = 1;
export const MIN_PASSPHRASE = 12;
/** The key derivation every new file uses. Tests pass a smaller N (still within KDF_LIMITS) to run fast. */
export const KDF = Object.freeze({ name: "scrypt", N: 2 ** 17, r: 8, p: 1 });
/** What a header may ask for on --verify: a crafted header can't make the check allocate gigabytes or spin for minutes
 *  (at most N = 2^18 with r = 8: 256 MiB). */
export const KDF_LIMITS = Object.freeze({ minN: 2 ** 14, maxN: 2 ** 18, minR: 8, maxR: 8, minP: 1, maxP: 2 });
const SALT_BYTES = 16;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_MAX = 64 * 1024;

/** The file can't be opened or doesn't hold what its header says (exit status 3 for --verify): a wrong passphrase, a
 *  changed byte, a truncated or foreign file. Its message never quotes the file's contents. */
export class BackupError extends Error {}

/** The passphrase as used: refused when missing or shorter than 12 characters (counted as characters, not bytes). */
export function checkPassphrase(passphrase) {
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    throw new Refusal("no passphrase: set BACKUP_PASSPHRASE in this shell (`read -rs BACKUP_PASSPHRASE && export BACKUP_PASSPHRASE`) or run the script in a terminal to be asked for it.");
  }
  if ([...passphrase.normalize("NFC")].length < MIN_PASSPHRASE) throw new Refusal(`the passphrase must be at least ${MIN_PASSPHRASE} characters.`);
  return passphrase.normalize("NFC");
}

// ---------- Firestore values <-> JSON ----------
const isPlain = (v) => v !== null && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype;

/** One Firestore value as JSON, its type kept. Throws BackupError for a type it doesn't know (never silently lossy). */
export function encodeValue(v) {
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : { $type: "number", value: String(v) };
  if (v instanceof Timestamp) return { $type: "timestamp", seconds: v.seconds, nanos: v.nanoseconds };
  if (v instanceof Uint8Array) return { $type: "bytes", base64: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64") };
  if (v instanceof GeoPoint) return { $type: "geo", latitude: v.latitude, longitude: v.longitude };
  if (v instanceof DocumentReference) return { $type: "ref", path: v.path };
  if (Array.isArray(v)) return v.map(encodeValue);
  if (isPlain(v)) {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = encodeValue(x);
    return Object.hasOwn(v, "$type") ? { $type: "map", value: out } : out;
  }
  throw new BackupError(`a value of an unsupported type (${v?.constructor?.name ?? typeof v}) was read; nothing was written.`);
}

/** The inverse of encodeValue. `ref(path)` makes a document reference (a restore passes db.doc); without it a ref
 *  stays {$type: "ref", path}. */
export function decodeValue(v, { ref = null } = {}) {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => decodeValue(x, { ref }));
  switch (v.$type) {
    case "timestamp":
      return new Timestamp(v.seconds, v.nanos);
    case "bytes":
      return Buffer.from(v.base64, "base64");
    case "geo":
      return new GeoPoint(v.latitude, v.longitude);
    case "ref":
      return ref ? ref(v.path) : { $type: "ref", path: v.path };
    case "number":
      return Number(v.value);
    case "map":
      return Object.fromEntries(Object.entries(v.value).map(([k, x]) => [k, decodeValue(x, { ref })]));
    default:
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decodeValue(x, { ref })]));
  }
}

// A document's collection with every document id replaced by "*": the version terms/t1/runs/r1/versions/v3 is counted
// under terms/*/runs/*/versions. The header counts by these names, so it says how many, never which.
export function groupOf(docPath) {
  const parts = String(docPath).split("/");
  return parts
    .slice(0, -1)
    .map((p, i) => (i % 2 === 1 ? "*" : p))
    .join("/");
}

/** One JSONL line for a document. */
export const lineOf = (path, data) => `${JSON.stringify({ path, data: encodeValue(data ?? {}) })}\n`;

// ---------- the file ----------
async function deriveKey(passphrase, kdf, salt) {
  return scrypt(passphrase.normalize("NFC"), salt, 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 256 * kdf.N * kdf.r + 16 * 1024 * 1024 });
}

/**
 * Encrypt a backup: gzip the JSONL, derive the key, seal with AES-256-GCM, the header as additional data.
 * `counts` ({group: n}) and `meta` ({createdAt, target, options}) go into the header; nothing else does.
 * Returns {header (the object), bytes (the whole file)}.
 */
export async function sealBackup({ jsonl, counts, meta = {}, passphrase, kdf = KDF }) {
  const pass = checkPassphrase(passphrase);
  const salt = randomBytes(SALT_BYTES);
  const nonce = randomBytes(NONCE_BYTES);
  const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const header = {
    format: FORMAT,
    v: VERSION,
    createdAt: meta.createdAt ?? new Date().toISOString(),
    target: meta.target ?? null,
    options: meta.options ?? null,
    kdf: { name: "scrypt", N: kdf.N, r: kdf.r, p: kdf.p, salt: salt.toString("base64") },
    cipher: { name: "aes-256-gcm", nonce: nonce.toString("base64"), tagBytes: TAG_BYTES },
    content: "gzip(jsonl)",
    documents: Object.values(sorted).reduce((a, b) => a + b, 0),
    counts: sorted,
  };
  checkHeader(header);
  const headerBytes = Buffer.from(JSON.stringify(header), "utf8");
  const key = await deriveKey(pass, header.kdf, salt);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(headerBytes);
  const body = Buffer.concat([cipher.update(gzipSync(Buffer.isBuffer(jsonl) ? jsonl : Buffer.from(jsonl, "utf8"))), cipher.final(), cipher.getAuthTag()]);
  return { header, bytes: Buffer.concat([headerBytes, Buffer.from("\n"), body]) };
}

/** The header's shape, or BackupError: a file that isn't a backup, a later version, a KDF outside the limits. */
function checkHeader(h) {
  const bad = (why) => {
    throw new BackupError(`this isn't a backup file this script can open (${why}).`);
  };
  if (!h || typeof h !== "object" || h.format !== FORMAT) bad("no backup header");
  if (h.v !== VERSION) bad(`format version ${String(h.v)}, this script reads ${VERSION}`);
  const k = h.kdf ?? {};
  const L = KDF_LIMITS;
  const pow2 = Number.isInteger(k.N) && k.N > 0 && (k.N & (k.N - 1)) === 0;
  if (k.name !== "scrypt" || !pow2 || k.N < L.minN || k.N > L.maxN || !Number.isInteger(k.r) || k.r < L.minR || k.r > L.maxR || !Number.isInteger(k.p) || k.p < L.minP || k.p > L.maxP) {
    bad("key derivation settings outside the limits");
  }
  if (Buffer.from(String(k.salt ?? ""), "base64").length !== SALT_BYTES) bad("salt");
  const c = h.cipher ?? {};
  if (c.name !== "aes-256-gcm" || c.tagBytes !== TAG_BYTES || Buffer.from(String(c.nonce ?? ""), "base64").length !== NONCE_BYTES) bad("cipher");
  if (!h.counts || typeof h.counts !== "object" || Object.values(h.counts).some((n) => !Number.isSafeInteger(n) || n < 0)) bad("counts");
  if (!Number.isSafeInteger(h.documents) || h.documents !== Object.values(h.counts).reduce((a, b) => a + b, 0)) bad("document total");
}

/** Split a file into its header (object and exact bytes) and its encrypted body. BackupError when it isn't one. */
export function readHeader(file) {
  const nl = file.indexOf(0x0a);
  if (nl <= 0 || nl > HEADER_MAX) throw new BackupError("this isn't a backup file this script can open (no backup header).");
  const headerBytes = file.subarray(0, nl);
  let header;
  try {
    header = JSON.parse(headerBytes.toString("utf8"));
  } catch {
    throw new BackupError("this isn't a backup file this script can open (no backup header).");
  }
  checkHeader(header);
  const body = file.subarray(nl + 1);
  if (body.length < TAG_BYTES) throw new BackupError("the file is cut short: the authentication tag is missing.");
  return { header, headerBytes, body };
}

/** Decrypt a backup: {header, jsonl (Buffer, plain text: keep it in memory)}. BackupError for a wrong passphrase or any
 *  changed byte, header included (GCM checks both before anything is decompressed). */
export async function openBackup(file, passphrase) {
  const pass = checkPassphrase(passphrase);
  const { header, headerBytes, body } = readHeader(file);
  const key = await deriveKey(pass, header.kdf, Buffer.from(header.kdf.salt, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(header.cipher.nonce, "base64"), { authTagLength: TAG_BYTES });
  decipher.setAAD(headerBytes);
  decipher.setAuthTag(body.subarray(body.length - TAG_BYTES));
  let gz;
  try {
    gz = Buffer.concat([decipher.update(body.subarray(0, body.length - TAG_BYTES)), decipher.final()]);
  } catch {
    throw new BackupError("the passphrase is wrong, or the file was changed after it was written (the authentication tag doesn't match). Nothing was decrypted.");
  }
  try {
    return { header, jsonl: gunzipSync(gz) };
  } catch {
    throw new BackupError("the file decrypts but its contents aren't a backup (gzip).");
  }
}

/**
 * --verify: decrypt, parse every line, count the documents per collection and compare with the header.
 * {ok, header, documents, counts, problems: [sentence]}; the contents are never returned or printed.
 */
export async function verifyBackup(file, passphrase) {
  const { header, jsonl } = await openBackup(file, passphrase);
  const counts = {};
  const problems = [];
  let documents = 0;
  let bad = 0;
  const seen = new Set();
  let dupes = 0;
  for (const line of jsonl.toString("utf8").split("\n")) {
    if (!line) continue;
    let doc;
    try {
      doc = JSON.parse(line);
    } catch {
      doc = null;
    }
    if (!doc || typeof doc.path !== "string" || doc.path.split("/").length % 2 !== 0 || !doc.data || typeof doc.data !== "object") {
      bad++;
      continue;
    }
    if (seen.has(doc.path)) dupes++;
    seen.add(doc.path);
    documents++;
    const g = groupOf(doc.path);
    counts[g] = (counts[g] ?? 0) + 1;
  }
  if (bad) problems.push(`${bad.toLocaleString("en-US")} lines aren't documents.`);
  if (dupes) problems.push(`${dupes.toLocaleString("en-US")} documents appear more than once.`);
  for (const g of new Set([...Object.keys(header.counts), ...Object.keys(counts)])) {
    const want = header.counts[g] ?? 0;
    const got = counts[g] ?? 0;
    if (want !== got) problems.push(`${g}: the header says ${want.toLocaleString("en-US")} documents, the file holds ${got.toLocaleString("en-US")}.`);
  }
  if (documents !== header.documents) problems.push(`the header says ${header.documents.toLocaleString("en-US")} documents in all, the file holds ${documents.toLocaleString("en-US")}.`);
  return { ok: problems.length === 0, header, documents, counts, problems };
}
