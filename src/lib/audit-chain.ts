// Server only (round 6 §3). The permanent, hidden, tamper-evident activity log: "the chain".
//   - One entry per event, written by server code only, as audit_chain/{seq} with the zero-padded sequence as the doc
//     id (order needs no index). The head lives in system/audit_head.
//   - `appendAudit(tx, actor, events)` runs INSIDE the transaction of the change it records: one read of the head,
//     then one create per entry and one set of the head. A change without its entry is impossible, and a failed
//     append (quota, a missing key, a flood cap) fails the change: nothing is committed (fail closed, R6-10). Firestore
//     wants every read before any write, so call it after the business reads and before the business writes.
//   - `hash = HMAC-SHA256(key[keyId], prevHash + "\n" + canonicalJSON(entry without hash))`. Canonical JSON: keys
//     sorted by UTF-16 code units at every depth, no undefined, numbers as JSON. Numbers are whole numbers only
//     (assertIntegersOnly refuses anything else) and text is well-formed (a lone surrogate becomes U+FFFD, as
//     Firestore would store it), so the Python twin, scheduler/audit_chain.py, produces the same bytes;
//     tests/fixtures/audit_vectors.json keeps the two from drifting. Genesis prevHash is 64 zeros. The keys come
//     from AUDIT_HMAC_KEYS="k1:<hex>,k2:<hex>" (Vercel env, server only): the LAST entry signs, every entry
//     verifies. Someone who can edit Firestore but can't read the Vercel env can't produce a chain that verifies
//     (§3.8 says what that does and doesn't catch).
//   - Flood caps live on the head (no extra reads): per actor 1,000 entries a day (the owner 3,000), 5,000 a day in
//     all, 200 individual denied sign-ins a day (then only a counter; one per account per day, so a repeat writes
//     nothing). Days are Eastern (America/New_York, where the program office is; round 6.1 fix 5). The Spark quota
//     itself resets at midnight Pacific (pacificDay below), so one quota day spans parts of two cap days.
//     Past a cap the action is REFUSED (429), except the owner's sign-in, the integrity check and Settings › System.
//   - Nothing here updates or deletes an entry; entries are created, only ever. A guard test greps for it (§3.4).
//   - The only thing that reads the chain is the owner's integrity check (verifyChain), which returns counts and
//     problems, never entries. The read-only export script (scripts/audit-export.mjs) is for the project owner.
//   - The check's checkpoint (system/audit_verify) is SIGNED with the same key material (round 6.1 fix 2): a
//     checkpoint without a valid signature is ignored and the walk starts from the first entry, and every 7 days a
//     press starts a from-the-start re-check anyway, continued across presses (2,000 entries per press).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { DocumentReference, Firestore, Transaction } from "firebase-admin/firestore";
import { serverIso, serverNow } from "./clock";
import { adminDb, isQuotaError, logError } from "./firebaseAdmin";
import { canonicalJson } from "./hash";
import { currentRequest, type DeviceInfo, type IpSource } from "./request-context";
import type { Role } from "./types";

export const CHAIN_COLLECTION = "audit_chain";
export const HEAD_DOC = "system/audit_head";
export const VERIFY_DOC = "system/audit_verify";
export const GENESIS_HASH = "0".repeat(64);
export const SEQ_WIDTH = 12;
/** The flood caps' day: the program office's calendar day (Pittsburgh), not the Spark quota's. */
export const CHAIN_TZ = "America/New_York";
/** Google's Spark quota day: it really does reset at midnight Pacific (firebaseAdmin.ts QUOTA_MESSAGE and
 *  purge.ts's daily share keep saying so). Only the flood caps moved to Eastern time. */
export const SPARK_TZ = "America/Los_Angeles";

export const ACTOR_DAILY_CAP = 1_000;
export const OWNER_DAILY_CAP = 3_000;
export const GLOBAL_DAILY_CAP = 5_000;
export const DENIED_DAILY_CAP = 200;
export const DAY_ACTORS_MAX = 500;
export const VERIFY_BATCH = 2_000;
/** A press starts a from-the-start re-check when the last one is this old (or there was none). */
export const FULL_WALK_DAYS = 7;
export const FULL_WALK_MS = FULL_WALK_DAYS * 86_400_000;
/** About what one entry costs in Firestore (§3.5): the size estimate shown under Settings › System. */
export const ENTRY_BYTES_ESTIMATE = 1_200;
export const CHAIN_SIZE_WARN_BYTES = 600 * 1024 * 1024;

export const FLOOD_MESSAGE = "You've reached today's activity limit; it resets at midnight Eastern time.";
export const CHAIN_WRITE_FAILED = "The activity log couldn't be written, so nothing was changed.";
export const CHAIN_KEY_MISSING = "The activity log has no signing key (AUDIT_HMAC_KEYS), so nothing can be changed until it is set.";

export type AuditType =
  | "auth.sign_in"
  | "auth.sign_in_denied"
  | "auth.sessions_revoked"
  | `schedule.${string}`
  | `request.${string}`
  | `access.${string}`
  | `workspace.${string}`
  | `owner.${string}`
  // round 10 (F2, F7): the platform operator's own entries (operator.pinned in operator.ts; the sign-in alert, advisor
  // preview and term view later) and the operator's Monitor views (monitor.viewed); their words are event-words.ts
  // CHAIN_WORDS
  | `operator.${string}`
  | `monitor.${string}`
  | "data.import"
  | "data.export"
  | "data.export_client_reported"
  | "email.sent"
  | "email.failed"
  | `settings.${string}`
  | `term.${string}`
  | "ask.prefs_cleared"
  | "audit.verified"
  | "audit.key_rotated";

export interface AuditActor {
  email: string;
  uid: string;
  /** Round 10 (F2): "operator" for the platform operator (role superadmin in the app, named as itself here). */
  role: Role | "operator" | null;
  kind: "user" | "script" | "system";
  /** The App owner (round 6 §2): role superadmin plus the owner-only powers. */
  owner?: boolean;
  /** Round 9: a co-owner (a super admin the App owner picked): the owner's exemptions from the app-wide cap for
   *  settings.* and audit.verified, but the ordinary 1,000-a-day cap of their own. */
  coOwner?: boolean;
  /** Round 10 (F2): the platform operator (operator.ts): a co-owner's exemptions from the app-wide cap and the ordinary
   *  1,000-a-day cap of its own. */
  operator?: boolean;
}

export const SYSTEM_ACTOR: AuditActor = { email: "", uid: "", role: null, kind: "system" };

export interface AuditTarget {
  termId?: string;
  runId?: string;
  versionId?: string;
  workspaceId?: string;
  email?: string;
  student?: string;
  program?: string;
  file?: string;
}

export interface AuditInput {
  type: AuditType;
  target?: AuditTarget;
  details?: Record<string, unknown>;
  /** auth.sign_in only: the token's auth_time (seconds), so one session is logged once. */
  authTime?: number;
  /** auth.sign_in_denied only: over the daily cap the event is counted, not written. */
  countOnly?: boolean;
}

export interface AuditEntry {
  v: 1;
  seq: number;
  at: string;
  type: AuditType;
  actor: AuditActor;
  ip: string | null;
  ipSource: IpSource;
  device: DeviceInfo;
  requestId: string;
  route: string;
  method: string;
  target: AuditTarget;
  details: Record<string, unknown>;
  prevHash: string;
  keyId: string;
  hash: string;
}

export interface AuditHead {
  seq: number;
  hash: string;
  keyId: string;
  day: string;
  dayCount: number;
  /** Per person today: entries written, the auth_time last logged (sign-in dedupe), and whether a denied sign-in is
   *  already on record (one per account per day). */
  dayActors: Record<string, { n: number; lastAuthTime: number | null; denied?: true }>;
  deniedToday: number;
}

/** Thrown by the chain: the status and message the route answers with (firebaseAdmin.errorResponse maps it). */
export class ChainError extends Error {
  readonly status: 429 | 503;
  constructor(status: 429 | 503, message: string) {
    super(message);
    this.status = status;
  }
}

// ---------- keys ----------
export interface ChainKeys {
  signing: { id: string; key: Buffer };
  all: Map<string, Buffer>;
}

/** AUDIT_HMAC_KEYS="k1:<hex>,k2:<hex>": every well-formed entry verifies; the last one signs. null when none. */
export function parseChainKeys(raw: string | undefined): ChainKeys | null {
  const all = new Map<string, Buffer>();
  let last: { id: string; key: Buffer } | null = null;
  for (const part of (raw ?? "").split(",")) {
    const m = /^\s*([A-Za-z0-9_-]{1,32})\s*:\s*([0-9a-fA-F]{32,128})\s*$/.exec(part);
    if (!m) continue;
    const key = Buffer.from(m[2], "hex");
    all.set(m[1], key);
    last = { id: m[1], key };
  }
  return last ? { signing: last, all } : null;
}

export const chainKeys = (env: Record<string, string | undefined> = process.env): ChainKeys | null => parseChainKeys(env.AUDIT_HMAC_KEYS);

// ---------- hashing ----------
export const seqId = (seq: number): string => String(seq).padStart(SEQ_WIDTH, "0");

/** The hash of an entry (its own `hash` field left out), over prevHash + "\n" + canonical JSON. */
export function entryHash(entry: Omit<AuditEntry, "hash"> | AuditEntry, key: Buffer): string {
  const rest: Record<string, unknown> = { ...entry };
  delete rest.hash;
  return createHmac("sha256", key).update(`${entry.prevHash}\n${canonicalJson(rest)}`).digest("hex");
}

const dayIn = (tz: string, ms: number): string => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));

/** The chain's calendar day of an instant, "YYYY-MM-DD", in Eastern time (the flood caps, the head's `day`). */
export const chainDay = (ms: number): string => dayIn(CHAIN_TZ, ms);

/** The Spark quota's calendar day of an instant (Pacific): purge.ts's daily share of deletes is counted on it,
 *  because that share exists to stay inside Google's daily write quota, which resets at midnight Pacific. */
export const pacificDay = (ms: number): string => dayIn(SPARK_TZ, ms);

const EMPTY_DEVICE: DeviceInfo = { id: null, idStatus: "missing", ua: "", browser: "unknown", browserVersion: "", os: "unknown", deviceType: "other" };

const headOf = (data: Record<string, unknown> | undefined): AuditHead => ({
  seq: typeof data?.seq === "number" ? data.seq : 0,
  hash: typeof data?.hash === "string" ? data.hash : GENESIS_HASH,
  keyId: typeof data?.keyId === "string" ? data.keyId : "",
  day: typeof data?.day === "string" ? data.day : "",
  dayCount: typeof data?.dayCount === "number" ? data.dayCount : 0,
  dayActors: data?.dayActors && typeof data.dayActors === "object" ? { ...(data.dayActors as AuditHead["dayActors"]) } : {},
  deniedToday: typeof data?.deniedToday === "number" ? data.deniedToday : 0,
});

/** Entries that may still be written when the day's caps are reached (§3.5): the owner's sign-in, the integrity check
 *  and the owner's own Settings changes. Settings entries by anyone else (an editor's program recipients, a build-note
 *  opt-in) count like every other action, so they can't be used to write past the caps. */
const exemptFromGlobalCap = (actor: AuditActor, e: AuditInput): boolean =>
  (actor.owner === true && (e.type === "auth.sign_in" || e.type === "audit.verified" || e.type.startsWith("settings."))) ||
  // round 9: a co-owner shares the integrity check and Settings with the owner, so those still work at the app-wide
  // cap; not their sign-in, and never past their own daily cap (below). The engine (audit_chain.py) never writes as a
  // co-owner, so its twin of this rule stays owner-only. Round 10 (F2): the platform operator shares the co-owner's
  // exemptions; the engine writes only data.export, so the twin needs no operator rule either.
  ((actor.coOwner === true || actor.operator === true) && (e.type === "audit.verified" || e.type.startsWith("settings.")));

const DETAILS_MAX = 8_000;

/** Numbers in an entry are whole numbers in the safe range, nothing else: `1.0` is "1" here and "1.0" in Python, a
 *  float's shortest form differs between the two, and an integer past 2^53 loses digits in JS only. A caller that
 *  passes a decimal has a bug, so the append throws (the action fails, nothing is committed) instead of writing a
 *  hash the Python twin could never reproduce. */
export class AuditDetailsError extends TypeError {}

export function assertIntegersOnly(value: unknown, path = "details"): void {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new AuditDetailsError(`Chain entries take whole numbers only (${path} is ${String(value)}); round or stringify it first.`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((x, i) => assertIntegersOnly(x, `${path}[${i}]`));
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [k, x] of Object.entries(value as Record<string, unknown>)) if (x !== undefined) assertIntegersOnly(x, `${path}.${k}`);
  }
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Every string well-formed, at every depth: a lone surrogate (half an emoji cut by a `.slice`) becomes U+FFFD. The
 *  hash must be over what Firestore stores, and Firestore stores UTF-8, where a lone surrogate can only be U+FFFD;
 *  without this the entry would read back changed and verify as tampered. The Python twin does the same. */
export function wellFormed<T>(value: T): T {
  if (typeof value === "string") return value.replace(LONE_SURROGATE, "�") as T;
  if (Array.isArray(value)) return value.map(wellFormed) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, x]) => [wellFormed(k), wellFormed(x)])) as T;
  }
  return value;
}

/** A value as it will be stored and hashed: whole numbers only (else AuditDetailsError), undefined dropped, plain
 *  JSON (a Timestamp or Date is whatever its canonical JSON says). */
function plainValue(value: Record<string, unknown> | undefined, path: string): Record<string, unknown> {
  const v = value ?? {};
  assertIntegersOnly(v, path);
  return JSON.parse(canonicalJson(v)) as Record<string, unknown>;
}

/** Details are kept small: a value whose canonical JSON passes the cap is replaced by a note, never the chain refused.
 *  A non-integer number anywhere in them is refused (assertIntegersOnly). */
function boundedDetails(details: Record<string, unknown> | undefined): Record<string, unknown> {
  const d = plainValue(details, "details");
  const text = canonicalJson(d);
  return text.length <= DETAILS_MAX ? d : { truncated: true, bytes: text.length };
}

/** What `appendAudit` did: the entries written (deduped sign-ins and counted-only denials write none). */
export interface AppendResult {
  entries: AuditEntry[];
  head: AuditHead;
}

type ChainDb = Pick<Firestore, "collection" | "doc">;
type ChainTx = Pick<Transaction, "get" | "create" | "set">;

/**
 * Append entries inside `tx`. Call it once per transaction, after the business reads and before the business writes
 * (Firestore refuses a read after a write). 1 read (the head) + 1 write per entry + 1 head write; a call that changes
 * nothing (a sign-in already logged for this session) writes nothing. Throws ChainError (429 on a flood cap, 503
 * without a key), AuditDetailsError (a decimal in the details: a caller's bug) and lets a Firestore error through:
 * the caller's transaction then fails, so its change is never committed without its entry.
 */
export async function appendAudit(
  tx: ChainTx,
  actor: AuditActor,
  events: AuditInput | AuditInput[],
  opts: { db?: ChainDb; keys?: ChainKeys | null; now?: number } = {},
): Promise<AppendResult> {
  const db = opts.db ?? adminDb();
  const keys = opts.keys === undefined ? chainKeys() : opts.keys;
  const list = Array.isArray(events) ? events : [events];
  const headRef = db.doc(HEAD_DOC) as DocumentReference;
  const snap = await tx.get(headRef);
  if (!keys) throw new ChainError(503, CHAIN_KEY_MISSING);
  const now = opts.now ?? serverNow();
  const head = headOf(snap.data() as Record<string, unknown> | undefined);
  const day = chainDay(now);
  let changed = false; // the head is written only when this call changed it (an entry, a count, a new day)
  if (head.day !== day) {
    head.day = day;
    head.dayCount = 0;
    head.dayActors = {};
    head.deniedToday = 0;
    changed = true;
  }
  const ctx = currentRequest();
  const actorKey = actor.kind === "user" ? actor.uid || actor.email : "";
  const entries: AuditEntry[] = [];
  /** One entry: hashed onto the head, created in `tx`, the head moved on. */
  const write = (e: AuditInput, who: AuditActor): void => {
    const seq = head.seq + 1;
    const entry: Omit<AuditEntry, "hash"> = wellFormed({
      v: 1 as const,
      seq,
      at: new Date(now).toISOString(),
      type: e.type,
      actor: {
        email: who.email,
        uid: who.uid,
        role: who.role,
        kind: who.kind,
        ...(who.owner ? { owner: true } : {}),
        ...(who.coOwner ? { coOwner: true } : {}),
        ...(who.operator ? { operator: true } : {}),
      },
      ip: ctx?.ip ?? null,
      ipSource: ctx?.ipSource ?? "missing",
      device: ctx?.device ?? EMPTY_DEVICE,
      requestId: ctx?.requestId ?? `s-${randomBytes(6).toString("hex")}`,
      route: ctx?.route ?? "",
      method: ctx?.method ?? "",
      target: plainValue(e.target as Record<string, unknown> | undefined, "target") as AuditTarget,
      details: boundedDetails(e.details),
      prevHash: head.hash,
      keyId: keys.signing.id,
    });
    const hash = entryHash(entry, keys.signing.key);
    const full: AuditEntry = { ...entry, hash };
    tx.create(db.collection(CHAIN_COLLECTION).doc(seqId(seq)) as DocumentReference, full);
    entries.push(full);
    changed = true;
    head.seq = seq;
    head.hash = hash;
    head.keyId = keys.signing.id;
    head.dayCount += 1;
  };
  for (const e of list) {
    // sign-in dedupe (§3.4): the same auth_time is the same session, logged once
    if (e.type === "auth.sign_in" && actorKey && typeof e.authTime === "number") {
      const seen = head.dayActors[actorKey]?.lastAuthTime;
      if (seen === e.authTime) continue;
    }
    const denied = e.type === "auth.sign_in_denied";
    if (denied) {
      // one denied sign-in per account per day (like audit_signin's per-address dedupe): a repeat changes nothing and
      // writes nothing, so one outsider calling /api/me in a loop can't spend the day's write quota
      if (actorKey && head.dayActors[actorKey]?.denied) continue;
      changed = true;
      head.deniedToday += 1;
      // past 200 a day, or past the global cap, a denied sign-in is only counted: it is denied either way, so there is
      // nothing to refuse, and a flood of them can't push out the entries that matter
      if (e.countOnly || head.deniedToday > DENIED_DAILY_CAP || head.dayCount >= GLOBAL_DAILY_CAP) {
        noteActor(head, actorKey, 0, null, true);
        continue;
      }
    }
    const exempt = exemptFromGlobalCap(actor, e);
    if (head.dayCount >= GLOBAL_DAILY_CAP && !exempt) throw new ChainError(429, FLOOD_MESSAGE);
    if (actorKey) {
      const cap = actor.owner ? OWNER_DAILY_CAP : ACTOR_DAILY_CAP;
      const mine = head.dayActors[actorKey];
      // round 9: a co-owner's exemption is from the app-wide cap only; their own cap still holds
      if (mine && mine.n >= cap && !(exempt && actor.owner === true)) throw new ChainError(429, FLOOD_MESSAGE);
    }
    // a new signing key (§5 step 2: a pair appended to AUDIT_HMAC_KEYS): the first entry it signs is preceded by one
    // audit.key_rotated entry, so the rotation is on the record where it happened (the older key still verifies)
    if (head.seq > 0 && head.keyId && head.keyId !== keys.signing.id) {
      write({ type: "audit.key_rotated", details: { from: head.keyId, to: keys.signing.id } }, SYSTEM_ACTOR);
    }
    write(e, actor);
    noteActor(head, actorKey, 1, e.type === "auth.sign_in" && typeof e.authTime === "number" ? e.authTime : null, denied);
  }
  if (changed) tx.set(headRef, head);
  return { entries, head };
}

/** Today's tally for one person on the head (§3.4–3.5): entries, the session last logged, a denied sign-in on record.
 *  At most 500 people a day; past that only the day's total counts, and nobody is refused for it. */
function noteActor(head: AuditHead, actorKey: string, entries: number, authTime: number | null, denied: boolean): void {
  if (!actorKey) return;
  let mine = head.dayActors[actorKey];
  if (!mine) {
    if (Object.keys(head.dayActors).length >= DAY_ACTORS_MAX) return;
    mine = head.dayActors[actorKey] = { n: 0, lastAuthTime: null };
  }
  mine.n += entries;
  if (authTime !== null) mine.lastAuthTime = authTime;
  if (denied) mine.denied = true;
}

/** For events that don't already run in a transaction (downloads, sign-ins, email): their own transaction, before the
 *  response is sent or the message goes out. Same refusals as appendAudit. A flood cap, a missing key and the daily
 *  quota pass through unchanged (the route answers 429 / 503 in their own words), and so does a decimal in the
 *  details (a bug: 500 with a ref). Any other failure (contention past the retries, an outage) is logged and becomes
 *  ChainError 503 "The activity log couldn't be written, so nothing was changed." Fail closed either way. */
export async function appendAuditNow(
  actor: AuditActor,
  events: AuditInput | AuditInput[],
  opts: { db?: Firestore; keys?: ChainKeys | null; now?: number } = {},
): Promise<AppendResult> {
  const db = opts.db ?? adminDb();
  try {
    return await db.runTransaction((tx) => appendAudit(tx, actor, events, { db, keys: opts.keys, now: opts.now }));
  } catch (err) {
    if (err instanceof ChainError || err instanceof AuditDetailsError || isQuotaError(err)) throw err;
    logError(err);
    throw new ChainError(503, CHAIN_WRITE_FAILED);
  }
}

/** `at` for the entry that a transaction will write: the same clock as the entries. */
export const auditNowIso = serverIso;

// ---------- status (Settings › System, owner only; counts, never entries) ----------
export interface ChainStatus {
  seq: number;
  day: string;
  dayCount: number;
  deniedToday: number;
  /** Actors at their daily cap right now (uids are not shown; the count is). */
  actorsAtCap: number;
  globalCapReached: boolean;
  estimatedBytes: number;
  sizeWarning: boolean;
  keyConfigured: boolean;
  signingKeyId: string | null;
}

export async function chainStatus(db: Firestore, now = serverNow()): Promise<ChainStatus> {
  const head = headOf((await db.doc(HEAD_DOC).get()).data() as Record<string, unknown> | undefined);
  const today = head.day === chainDay(now);
  const keys = chainKeys();
  const atCap = today ? Object.values(head.dayActors).filter((a) => a.n >= ACTOR_DAILY_CAP).length : 0;
  return {
    seq: head.seq,
    day: chainDay(now),
    dayCount: today ? head.dayCount : 0,
    deniedToday: today ? head.deniedToday : 0,
    actorsAtCap: atCap,
    globalCapReached: today && head.dayCount >= GLOBAL_DAILY_CAP,
    estimatedBytes: head.seq * ENTRY_BYTES_ESTIMATE,
    sizeWarning: head.seq * ENTRY_BYTES_ESTIMATE >= CHAIN_SIZE_WARN_BYTES,
    keyConfigured: !!keys,
    signingKeyId: keys?.signing.id ?? null,
  };
}

// ---------- the checkpoint (§3.7; signed since round 6.1 fix 2) ----------
export type CheckpointState = "valid" | "none" | "unsigned" | "bad" | "unknown_key";

/** Where the integrity check stands, as system/audit_verify stores it. `seq`/`hash` is the last entry a clean walk
 *  reached (the next press resumes after it) with `at`/`by` of that walk; `lastFullAt` is when a walk from the first
 *  entry last reached the head clean; `full` is such a walk in progress across presses (the next press continues
 *  after it). Every field is signed (SignedCheckpoint), so none of them can be moved without the key. */
export interface Checkpoint {
  seq: number;
  hash: string;
  at: string;
  by: string;
  lastFullAt: string | null;
  full: { seq: number; hash: string; startedAt: string } | null;
}
export interface SignedCheckpoint extends Checkpoint {
  keyId: string;
  sig: string;
}

/** What the signature covers: the canonical JSON (the same as the entries') of every field but keyId and sig. */
export const checkpointBody = (cp: Checkpoint): string => canonicalJson({ seq: cp.seq, hash: cp.hash, at: cp.at, by: cp.by, lastFullAt: cp.lastFullAt, full: cp.full });

/** HMAC-SHA256(key[keyId], checkpointBody), hex: someone who can edit Firestore but can't read the Vercel env can't
 *  move the checkpoint past an edited entry, postpone the from-the-start re-check, or move its progress marker, and
 *  keep the doc valid. The Python twin is audit_chain.checkpoint_sig; tests/fixtures/audit_checkpoint_vectors.json
 *  keeps the two from drifting. */
export function checkpointSig(cp: Checkpoint, key: Buffer): string {
  return createHmac("sha256", key).update(checkpointBody(cp)).digest("hex");
}

export const signCheckpoint = (cp: Checkpoint, keys: ChainKeys): SignedCheckpoint => ({ ...cp, keyId: keys.signing.id, sig: checkpointSig(cp, keys.signing.key) });

const seqOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);

/** Read a stored checkpoint doc: its state and, when it has the shape at all, its fields (trusted only when "valid").
 *  "none": no doc, or no seq/hash. "unsigned": a doc with no signature (the round 6 code before fix 2 wrote those;
 *  so does anyone with database access and no key). "unknown_key": signed with a key id this server doesn't have.
 *  "bad": the signature doesn't match. "valid": it does. */
export function checkCheckpoint(data: unknown, keys: ChainKeys | null): { state: CheckpointState; checkpoint: Checkpoint | null } {
  const d = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  const seq = seqOrNull(d?.seq);
  if (!d || seq === null || typeof d.hash !== "string") return { state: "none", checkpoint: null };
  const f = d.full && typeof d.full === "object" ? (d.full as Record<string, unknown>) : null;
  const fullSeq = seqOrNull(f?.seq);
  const checkpoint: Checkpoint = {
    seq,
    hash: d.hash,
    at: typeof d.at === "string" ? d.at : "",
    by: typeof d.by === "string" ? d.by : "",
    lastFullAt: typeof d.lastFullAt === "string" ? d.lastFullAt : null,
    full: f && fullSeq !== null && typeof f.hash === "string" ? { seq: fullSeq, hash: f.hash, startedAt: typeof f.startedAt === "string" ? f.startedAt : "" } : null,
  };
  if (typeof d.sig !== "string" || typeof d.keyId !== "string") return { state: "unsigned", checkpoint };
  const key = keys?.all.get(d.keyId);
  if (!key) return { state: "unknown_key", checkpoint };
  const want = Buffer.from(checkpointSig(checkpoint, key), "hex");
  const got = /^[0-9a-f]{64}$/.test(d.sig) ? Buffer.from(d.sig, "hex") : Buffer.alloc(0);
  return { state: got.length === want.length && timingSafeEqual(got, want) ? "valid" : "bad", checkpoint };
}

/** What Settings › System says about the check (1 read): nothing from a checkpoint that isn't valid, so an
 *  unsigned or tampered one reads as "not checked yet". */
export interface CheckpointStatus {
  checkpoint: CheckpointState;
  lastVerifiedSeq: number;
  lastVerifiedAt: string | null;
  /** When a walk from the first entry last reached the head clean. */
  lastFullAt: string | null;
  /** A walk from the first entry in progress across presses: the entry it has reached, else null. */
  fullWalkSeq: number | null;
}

export async function checkpointStatus(db: Firestore, keys: ChainKeys | null = chainKeys()): Promise<CheckpointStatus> {
  const { state, checkpoint } = checkCheckpoint((await db.doc(VERIFY_DOC).get()).data(), keys);
  const cp = state === "valid" ? checkpoint : null;
  return { checkpoint: state, lastVerifiedSeq: cp?.seq ?? 0, lastVerifiedAt: cp?.at || null, lastFullAt: cp?.lastFullAt ?? null, fullWalkSeq: cp?.full?.seq ?? null };
}

/** A from-the-start walk is due when none has ever reached the head, or the last one is 7 days old, or (security T1.9:
 *  `after`, while the owner's integrity alert is open, the time of the latest check that found a problem) the last one
 *  started before `after`: only a walk of the whole record begun after the failure may clear the alert. */
export const fullWalkDue = (lastFullAt: string | null, now: number, after: string | null = null): boolean => {
  const at = lastFullAt ? Date.parse(lastFullAt) : NaN;
  if (Number.isNaN(at) || now - at >= FULL_WALK_MS) return true;
  const since = after ? Date.parse(after) : NaN;
  return !Number.isNaN(since) && at < since;
};

// ---------- verification (§3.7) ----------
export type ProblemKind = "gap" | "hash" | "link" | "head" | "key" | "checkpoint";
export interface VerifyProblem {
  seq: number;
  kind: ProblemKind;
  /** "checkpoint" only: why the stored checkpoint wasn't trusted; "missing": there is none although the entry at
   *  `seq` is an earlier check that had written one (deleted from the database); "rolled_back": the stored one is
   *  older than the one the check at `seq` wrote (put back from an earlier copy). */
  state?: CheckpointState | "missing" | "rolled_back";
}
export interface VerifyResult {
  /** No problem of any kind: the walked entries, the head, and the stored checkpoint. */
  ok: boolean;
  /** The walked entries and the head (when the walk reached it) had no problem; the checkpoint may still have had
   *  one. The route stores a fresh signed checkpoint over such a walk, so a tampered one isn't reported forever. */
  chainOk: boolean;
  /** The last sequence that verified in this walk (0 before any entry), and its hash (the next checkpoint). */
  verifiedThrough: number;
  verifiedHash: string;
  /** The sequence the walk started after (the checkpoint, or the re-check's progress marker, or 0), for the report. */
  from: number;
  walked: number;
  /** True when more entries remain past this call's 2,000. */
  more: boolean;
  headSeq: number;
  problems: VerifyProblem[];
  reads: number;
  /** The stored checkpoint's state when this walk started ("valid" / "none" when the caller gave one). */
  checkpoint: CheckpointState;
  /** This walk is (part of) a walk from the first entry, and whether that walk reached the head clean in this call. */
  full: boolean;
  fullDone: boolean;
  /** When a walk from the first entry last reached the head clean, this call included. */
  lastFullAt: string | null;
  /** What the route stores (signed) after this walk; null when nothing should change. */
  next: Checkpoint | null;
}

/**
 * Walk at most `max` entries, recomputing each HMAC and every link, and check the head against the last entry when
 * the walk reaches it. Where it starts (reads: the head, the checkpoint doc, then one per entry, at most 2,002):
 *   - a walk from the first entry in progress (the checkpoint's `full` marker) continues after the marker;
 *   - no valid checkpoint (none, unsigned, a bad signature, an unknown key) starts from the first entry, and an
 *     invalid one is reported as a "checkpoint" problem;
 *   - a valid checkpoint whose last from-the-start walk is 7 days old (or never happened) starts from the first entry;
 *   - otherwise the walk resumes after the checkpoint.
 * Pure over `db`: no writes. `next` says what the route should store. A caller's own `opts.checkpoint` (a test, the
 * export's comparisons) is taken as given: no stored doc is read and no re-check is scheduled. `opts.fullWalkAfter`
 * (security T1.9, the open integrity alert's latest failure) also makes a walk from the first entry due when the last
 * one started before it; a walk in progress still continues where its marker says. `opts.pinned` (security T1.9: that
 * failure was found resuming after the checkpoint, and no press has passed since) starts no walk from the first entry,
 * neither the 7-day one nor the alert's: the press resumes after the checkpoint again, as the failing one did, so it
 * walks the same entries and reports the same problem instead of answering "verified" for entries before it.
 */
export async function verifyChain(
  db: Firestore,
  keys: ChainKeys | null,
  opts: { max?: number; checkpoint?: { seq: number; hash: string } | null; now?: number; by?: string; fullWalkAfter?: string | null; pinned?: boolean } = {},
): Promise<VerifyResult> {
  const max = opts.max ?? VERIFY_BATCH;
  const now = opts.now ?? serverNow();
  const nowIso = new Date(now).toISOString();
  let reads = 0;
  const headSnap = await db.doc(HEAD_DOC).get();
  reads += 1;
  const head = headOf(headSnap.data() as Record<string, unknown> | undefined);
  const problems: VerifyProblem[] = [];
  let state: CheckpointState;
  let stored: Checkpoint | null; // the checkpoint this walk trusts: the stored one when its signature checks, or the caller's
  let scheduled = false; // whether the 7-day re-check applies (only to the stored doc)
  if (opts.checkpoint === undefined) {
    const read = checkCheckpoint((await db.doc(VERIFY_DOC).get()).data(), keys);
    reads += 1;
    state = read.state;
    stored = state === "valid" ? read.checkpoint : null;
    scheduled = true;
    if (state !== "valid" && state !== "none") problems.push({ seq: read.checkpoint?.seq ?? 0, kind: "checkpoint", state });
  } else {
    state = opts.checkpoint ? "valid" : "none";
    stored = opts.checkpoint ? { seq: opts.checkpoint.seq, hash: opts.checkpoint.hash, at: "", by: "", lastFullAt: null, full: null } : null;
  }
  let full = false;
  let start = { seq: 0, hash: GENESIS_HASH };
  if (stored?.full) {
    full = true;
    start = { seq: stored.full.seq, hash: stored.full.hash };
  } else if (!stored || (scheduled && !opts.pinned && fullWalkDue(stored.lastFullAt, now, opts.fullWalkAfter ?? null))) {
    full = true;
  } else {
    start = { seq: stored.seq, hash: stored.hash };
  }
  let prevSeq = start.seq;
  let prevHash = start.hash;
  let verifiedThrough = prevSeq;
  let verifiedHash = prevHash;
  let earlierCheckAt = 0; // the first audit.verified entry this walk passes whose check wrote a checkpoint
  let rolledBackAt = 0; // the first such entry whose checkpoint lies past the stored one: the stored doc is an older copy
  const col = db.collection(CHAIN_COLLECTION);
  // ids are zero-padded sequences, so the collection's natural (id) order is the chain's order
  let query = col.orderBy("__name__").limit(max);
  if (prevSeq > 0) query = query.startAfter(seqId(prevSeq));
  const snap = await query.get();
  reads += Math.max(1, snap.size);
  let walked = 0;
  const chainProblems = () => problems.filter((p) => p.kind !== "checkpoint").length;
  for (const doc of snap.docs) {
    walked += 1;
    const entry = doc.data() as AuditEntry;
    const seq = Number(doc.id);
    if (seq !== prevSeq + 1 || entry.seq !== seq) {
      problems.push({ seq, kind: "gap" });
      prevSeq = seq;
      prevHash = typeof entry.hash === "string" ? entry.hash : prevHash;
      continue;
    }
    if (entry.prevHash !== prevHash) problems.push({ seq, kind: "link" });
    const key = keys?.all.get(entry.keyId);
    if (!key) problems.push({ seq, kind: "key" });
    else if (entryHash(entry, key) !== entry.hash) problems.push({ seq, kind: "hash" });
    else if (entry.prevHash === prevHash && chainProblems() === 0) {
      verifiedThrough = seq;
      verifiedHash = entry.hash;
    }
    if (entry.type === "audit.verified") {
      const d = entry.details as { chainOk?: unknown; storedSeq?: unknown } | undefined;
      if (!earlierCheckAt && d?.chainOk === true) earlierCheckAt = seq;
      if (!rolledBackAt && stored && typeof d?.storedSeq === "number" && d.storedSeq > stored.seq) rolledBackAt = seq;
    }
    prevSeq = seq;
    prevHash = entry.hash;
  }
  const more = walked === max && prevSeq < head.seq;
  if (!more && (head.seq !== prevSeq || head.hash !== prevHash)) problems.push({ seq: head.seq, kind: "head" });
  // no checkpoint at all, yet the walk passed a check that had written one: it was deleted from the database (a
  // walk from #1 is what a deletion buys; this says so once, and the route writes a fresh signed doc over a clean walk)
  if (state === "none" && scheduled && earlierCheckAt) problems.push({ seq: earlierCheckAt, kind: "checkpoint", state: "missing" });
  // the stored doc verifies but a check recorded after it had written a newer one: someone put an earlier copy back
  // (no key needed). Said once; the fresh doc below carries no lastFullAt, so the next press walks from the first
  // entry (what the replay was meant to avoid)
  if (scheduled && rolledBackAt) problems.push({ seq: rolledBackAt, kind: "checkpoint", state: "rolled_back" });
  const chainOk = chainProblems() === 0;
  const fullDone = full && chainOk && !more;
  const by = opts.by ?? "";
  // a finished walk from the first entry is dated from its START, not its end: a signed doc with a walk in progress
  // can be put back into the database (a replay needs no key), and the walk then continues past entries it never
  // re-read; dated from the start, the next from-the-start walk is due 7 days after that start whatever was replayed
  const fullStartedAt = stored?.full?.startedAt || nowIso;
  let next: Checkpoint | null = null;
  if (chainOk) {
    if (fullDone) next = { seq: verifiedThrough, hash: verifiedHash, at: nowIso, by, lastFullAt: fullStartedAt, full: null };
    else if (full) {
      // more to come next press: the progress marker is kept apart from a valid checkpoint, which stays "verified
      // through" until the walk passes it; past it (and with no valid checkpoint at all) the progress so far is the
      // best "verified through" there is
      const base = stored && stored.seq > verifiedThrough ? { seq: stored.seq, hash: stored.hash, at: stored.at, by: stored.by } : { seq: verifiedThrough, hash: verifiedHash, at: nowIso, by };
      next = { ...base, lastFullAt: stored?.lastFullAt ?? null, full: { seq: verifiedThrough, hash: verifiedHash, startedAt: stored?.full?.startedAt || nowIso } };
    } else if (walked > 0) next = { seq: verifiedThrough, hash: verifiedHash, at: nowIso, by, lastFullAt: stored?.lastFullAt ?? null, full: null };
    if (next && rolledBackAt) next = { ...next, lastFullAt: null, full: null };
  }
  return {
    ok: problems.length === 0,
    chainOk,
    verifiedThrough,
    verifiedHash,
    from: start.seq,
    walked,
    more,
    headSeq: head.seq,
    problems,
    reads,
    checkpoint: state,
    full,
    fullDone,
    lastFullAt: fullDone ? fullStartedAt : (stored?.lastFullAt ?? null),
    next,
  };
}

/** Plain sentences for the owner (§3.7): never entry contents. */
export function problemSentence(p: VerifyProblem): string {
  const n = p.seq.toLocaleString("en-US");
  switch (p.kind) {
    case "gap":
      return `Entry #${n} is missing or out of order: an entry before it was removed.`;
    case "link":
      return `Entry #${n} no longer follows the entry before it: one of them was changed or removed after it was written.`;
    case "hash":
      return `Entry #${n} was changed after it was written.`;
    case "key":
      return `Entry #${n} was signed with a key this server doesn't have (AUDIT_HMAC_KEYS is missing an older key).`;
    case "head":
      return `The newest entries don't match the log's head: entries after #${n} were removed, or the head was changed.`;
    case "checkpoint":
      if (p.state === "rolled_back") return `The saved checkpoint is older than the one the check recorded at entry #${n} had written: it was put back from an earlier copy, so the next check starts from the first entry.`;
      if (p.state === "missing") return `The saved checkpoint is missing: the check recorded at entry #${n} had written one, so it was deleted from the database; the whole log was checked again from the first entry.`;
      if (p.state === "bad") return "The saved checkpoint's signature doesn't match: it was changed in the database after it was written, so the whole log is checked again from the first entry.";
      if (p.state === "unknown_key") return "The saved checkpoint was signed with a key this server doesn't have (AUDIT_HMAC_KEYS is missing an older key), so the whole log is checked again from the first entry.";
      return "The saved checkpoint wasn't signed by this server (it was written before checkpoints were signed, or by hand in the database), so the whole log is checked again from the first entry.";
  }
}
