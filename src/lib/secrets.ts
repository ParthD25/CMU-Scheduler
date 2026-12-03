// Server only (round 6 §4.3). Ask's model keys. Two places hold the app's one shared key (2026-11-14, the owner's
// decision: one key for the whole app, never one per person):
//   - the server's environment: GROQ_API_KEY, then ANTHROPIC_API_KEY (SERVER_KEYS below, read here and nowhere else);
//   - Settings › Model key: a key the App owner pastes in the app, which takes over from the server's (the no-deploy fix
//     for an expired key). Kept in the app_settings collection, encrypted (AES-256-GCM) with SETTINGS_KEY (env,
//     one-time, 32 bytes as hex). Write-only from the UI: after a save only a fingerprint (the last 4 hex of a SHA-256)
//     and "Saved <date> by <who>" come back, never the value. A missing SETTINGS_KEY means nothing can be saved there.
// The On/Off switch there covers both places: Off is kept even with no key saved (the doc's model field then holds the
// switch alone), so the server's keys can be switched off from the app. Every change runs in one Firestore transaction
// with its chain entry (settings.*), which carries the fingerprint and the on/off state only. The app sends no email
// (owner decision, 2026-10-29): the sending account that lived here as `smtp` is gone; a doc that still holds one is
// ignored (the owner's stored row stays sealed and unread).
// This is the only file that reads or writes app_settings/secrets (Ask and Settings › System go through it).
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import { actorOf } from "./audit-actor";
import { appendAudit } from "./audit-chain";
import { serverIso } from "./clock";
import { adminDb, HttpError, type User } from "./firebaseAdmin";
import { ASK_PROVIDERS, providerOfKey, type AskProvider } from "./ask-providers";

export const SECRETS_DOC = "app_settings/secrets";
export const SETTINGS_KEY_MISSING = "SETTINGS_KEY isn't set on the server, so this can't be stored. It's a one-time setup item (handoff guide).";

export type SecretKind = "model";

interface Sealed {
  enc: string;
  iv: string;
  tag: string;
}

export interface ModelStored extends Sealed {
  fp: string;
  enabled: boolean;
  updatedAt: string;
  updatedBy: string;
}

export interface SecretsStatus {
  keyConfigured: boolean;
  /** Which key Ask's open questions use right now (modelKeySource). */
  modelSource: "stored" | "server" | "off" | "none";
  /** The server's key Ask uses when none is saved here (the first usable one of SERVER_KEYS), by its provider and
   *  fingerprint; null when the server has none (2026-11-14: Settings › Model key says which one). */
  server: { provider: AskProvider; fp: string } | null;
  /** `readable` is false when the stored value no longer opens with this server's SETTINGS_KEY (the key was changed):
   *  the owner enters it again. `provider`: whose key it is, by its shape (2026-11-14: a Groq key expires within days,
   *  so Settings › Model key says which one is saved); null when it doesn't open. */
  model: { fp: string; enabled: boolean; updatedAt: string; updatedBy: string; readable: boolean; provider: AskProvider | null } | null;
}

/** SETTINGS_KEY as 32 bytes, or null when missing or malformed. */
export function settingsKey(env: Record<string, string | undefined> = process.env): Buffer | null {
  const raw = (env.SETTINGS_KEY ?? "").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) return null;
  return Buffer.from(raw, "hex");
}

export function seal(plain: string, key: Buffer): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return { enc: enc.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

/** The plaintext, or null when the key doesn't fit (a rotated SETTINGS_KEY: the owner re-enters the value). */
export function open(sealed: Sealed, key: Buffer): string | null {
  try {
    // 2026-11-02 (SEC-005): a full 16-byte tag only; without authTagLength Node accepts a truncated tag (4 bytes up)
    const tag = Buffer.from(sealed.tag, "base64");
    if (tag.length !== 16) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64"), { authTagLength: 16 });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(sealed.enc, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** "…a1b2": the last 4 hex characters of a SHA-256 of the value. Enough to tell two values apart, nothing more. */
export const fingerprint = (value: string): string => `…${createHash("sha256").update(value).digest("hex").slice(-4)}`;

const docRef = () => adminDb().doc(SECRETS_DOC);

// ---------- what the owner types (plain words back when it doesn't fit) ----------
export const MODEL_KEY_PROBLEM = `The model key starts with ${ASK_PROVIDERS.anthropic.prefix} (Anthropic) or ${ASK_PROVIDERS.groq.prefix} (Groq) and is 20 to 200 characters.`;

/** `raw` trimmed when it starts with one of `prefixes`, is 20 to 200 characters and has no whitespace inside. */
function keyShaped(raw: unknown, prefixes: readonly string[]): string | null {
  const v = typeof raw === "string" ? raw.trim() : "";
  return prefixes.some((p) => v.startsWith(p)) && v.length >= 20 && v.length <= 200 && !/\s/.test(v) ? v : null;
}
/** A key the owner may save under Settings › Model key: Anthropic's (sk-ant-…) or, since 2026-11-14, Groq's (gsk_…),
 *  20 to 200 characters, no whitespace inside. The prefix picks the provider (ask-providers.ts providerOfKey). */
export function modelKeyOf(raw: unknown): string | null {
  return keyShaped(raw, Object.values(ASK_PROVIDERS).map((p) => p.prefix));
}

// ---------- a short per-instance memo (every Ask call would read the doc otherwise) ----------
// Keyed by the database handle too, so a test's fresh in-memory store never sees an earlier one's doc. A save on this
// instance forgets it at once; another instance sees the change within MEMO_MS.
export const MEMO_MS = 30_000;
let memo: { db: Firestore; until: number; data: Record<string, unknown> | undefined } | null = null;
export const forgetSecrets = (): void => {
  memo = null;
};

async function readDoc(): Promise<Record<string, unknown> | undefined> {
  const db = adminDb();
  if (memo && memo.db === db && memo.until > Date.now()) return memo.data;
  const data = (await docRef().get()).data() as Record<string, unknown> | undefined;
  memo = { db, until: Date.now() + MEMO_MS, data };
  return data;
}

const isSealed = (v: unknown): v is Sealed =>
  !!v && typeof v === "object" && typeof (v as Sealed).enc === "string" && typeof (v as Sealed).iv === "string" && typeof (v as Sealed).tag === "string";

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Why a secret can't be used: no SETTINGS_KEY on the server, nothing stored, or a stored value the key no longer opens. */
export type SecretProblem = "no_key" | "none" | "unreadable";

type Env = Record<string, string | undefined>;
/** The environment variables that may hold a server model key. */
export type ServerKeyEnv = "GROQ_API_KEY" | "ANTHROPIC_API_KEY";
/** The server's model keys, in the order Ask tries them after a saved key that is on (2026-11-14): GROQ_API_KEY, the
 *  app's one shared key (Groq's free tier), then ANTHROPIC_API_KEY, still read for when that account has credit again.
 *  Each takes its own provider's prefix only. The only place either variable is read (secrets.test.mjs holds every
 *  other file to it; the SDKs' own fallback to the variable is never reached, since every call passes its key). */
const SERVER_KEYS: readonly { envKey: ServerKeyEnv; provider: AskProvider; raw: (env: Env) => string | undefined }[] = [
  { envKey: "GROQ_API_KEY", provider: "groq", raw: (env) => env.GROQ_API_KEY },
  { envKey: "ANTHROPIC_API_KEY", provider: "anthropic", raw: (env) => env.ANTHROPIC_API_KEY },
];

/** One of SERVER_KEYS' variable names (a name read back from system/ask_health). */
export const isServerKeyEnv = (v: unknown): v is ServerKeyEnv => SERVER_KEYS.some((r) => r.envKey === v);

/** One server key that is set and well-formed, and the variable it came from. */
export interface ServerModelKey {
  provider: AskProvider;
  envKey: ServerKeyEnv;
  key: string;
}
/** The server's usable keys, in SERVER_KEYS' order: the fallback for an office that never saves a key in the app. */
export function serverModelKeys(env: Env = process.env): ServerModelKey[] {
  return SERVER_KEYS.flatMap((row) => {
    const key = keyShaped(row.raw(env), [ASK_PROVIDERS[row.provider].prefix]);
    return key ? [{ provider: row.provider, envKey: row.envKey, key }] : [];
  });
}

type Shape = { state: "ok"; fp: string } | { state: "not_set" } | { state: "malformed"; length: number; problem: string };
/** What Settings › System may say about each server key without showing any of it (2026-11-09: prod answered from the
 *  backup with the variable set, and nothing said why), one per variable in SERVER_KEYS' order. "ok": usable, with its
 *  fingerprint; "not_set"; "malformed": set but not in its provider's shape, with the length and the plain reason.
 *  Never a character of the value: the reason names a shape ("wrapped in quote marks", "has a variable's name in
 *  front", "is a Groq key"), not what the value holds. */
export type ServerKeyShape = { envKey: ServerKeyEnv; provider: AskProvider } & Shape;
export function serverKeyShapes(env: Env = process.env): ServerKeyShape[] {
  return SERVER_KEYS.map((row) => ({ envKey: row.envKey, provider: row.provider, ...shapeOf(row, env) }));
}
function shapeOf(row: (typeof SERVER_KEYS)[number], env: Env): Shape {
  const raw = row.raw(env);
  if (raw === undefined || raw.trim() === "") return { state: "not_set" };
  const prefix = ASK_PROVIDERS[row.provider].prefix;
  const key = keyShaped(raw, [prefix]);
  if (key) return { state: "ok", fp: fingerprint(key) };
  const v = raw.trim();
  // another provider's key under this name: the variable that takes it
  const other = SERVER_KEYS.find((r) => r.provider !== row.provider && v.startsWith(ASK_PROVIDERS[r.provider].prefix));
  const otherName = other ? ASK_PROVIDERS[other.provider].name : "";
  const problem = /^["'`]/.test(v)
    ? "it is wrapped in quote marks"
    : /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(v)
      ? "it has a variable's name and an equals sign in front"
      : /\s/.test(v)
        ? "it has a space or a line break inside"
        : other
          ? `it is ${/^[AEIOU]/.test(otherName) ? "an" : "a"} ${otherName} key: put it in ${other.envKey}`
          : !v.startsWith(prefix)
            ? `it doesn't start with ${prefix} (it starts with ${/^[a-z]/i.test(v) ? "another letter" : /^\d/.test(v) ? "a digit" : "a symbol"})`
            : v.length < 20
              ? "it is shorter than 20 characters"
              : "it is longer than 200 characters";
  return { state: "malformed", length: v.length, problem };
}

/** A model key Ask may try, in order (2026-11-09): the stored one first (the owner's choice), then the server's that
 *  are different keys, so a key that is refused or has no credit can be stood in for (ask-model.ts). `fp` is
 *  fingerprint(). `provider` (2026-11-14): whose key it is, by its shape. `envKey` (2026-11-14): the variable a server
 *  key came from, so every line can name it; null for the saved key and for a key passed in as it is. */
export interface ModelKeyCandidate {
  key: string;
  source: "stored" | "server";
  fp: string;
  provider: AskProvider;
  envKey: ServerKeyEnv | null;
}
/** The doc's model field holding the switch Off: a saved key switched off, or (2026-11-14) the switch alone,
 *  {enabled: false} with nothing sealed, so the server's keys can be switched off too. null or no field: no switch. */
const switchedOff = (v: unknown): boolean => !!v && typeof v === "object" && (v as { enabled?: unknown }).enabled === false;

/** The keys in that order: the saved key (switched on), then GROQ_API_KEY, then ANTHROPIC_API_KEY, never a value twice
 *  (the saved entry is the one kept, so the switch and the saved key's refused line still apply to it); [] when the
 *  owner switched Ask's model off (the server's keys are never used behind their back) or nothing is usable. */
export async function modelKeyCandidates(): Promise<ModelKeyCandidate[]> {
  const raw = (await readDoc())?.model;
  if (switchedOff(raw)) return [];
  const out: ModelKeyCandidate[] = [];
  if (isSealed(raw)) {
    if ((raw as ModelStored).enabled !== true) return [];
    const key = settingsKey();
    const opened = key ? open(raw, key) : null;
    // a stored key is opened without a shape check, as before; one of neither shape (none is saved that way since
    // round 6 checks a save) goes to Anthropic, as it always did
    if (opened) out.push({ key: opened, source: "stored", fp: fingerprint(opened), provider: providerOfKey(opened) ?? "anthropic", envKey: null });
  }
  for (const s of serverModelKeys()) if (!out.some((c) => c.key === s.key)) out.push({ key: s.key, source: "server", fp: fingerprint(s.key), provider: s.provider, envKey: s.envKey });
  return out;
}

/** Where Ask's model key comes from right now. "stored": the key the App owner saved under Settings › Model key, switched
 *  on. "server": no usable stored key, so one of the server's. "off": the owner switched Ask's model off (a saved key
 *  switched off, or the switch alone: the server's keys are not used behind it). "none": nothing usable; Ask answers
 *  typed commands only. */
export async function modelKeySource(): Promise<"stored" | "server" | "off" | "none"> {
  const raw = (await readDoc())?.model;
  if (switchedOff(raw)) return "off";
  if (isSealed(raw)) {
    if ((raw as ModelStored).enabled !== true) return "off";
    const key = settingsKey();
    if (key && open(raw, key)) return "stored";
    // stored but unreadable (SETTINGS_KEY missing or changed): the server's keys stand in until it is entered again
  }
  return serverModelKeys().length ? "server" : "none";
}

/** The model key Ask uses: the stored one (switched on), else the server's first; null when the owner switched Ask's
 *  model off or nothing is usable. */
export async function modelKey(): Promise<string | null> {
  return (await modelKeyCandidates())[0]?.key ?? null;
}

/** What Settings shows: fingerprints and who saved when, never a value. */
export async function secretsStatus(): Promise<SecretsStatus> {
  const data = await readDoc();
  const key = settingsKey();
  const model = data?.model as ModelStored | undefined;
  const opened = isSealed(model) && key ? open(model, key) : null;
  const server = serverModelKeys()[0];
  return {
    keyConfigured: !!key,
    modelSource: await modelKeySource(),
    server: server ? { provider: server.provider, fp: fingerprint(server.key) } : null,
    model: isSealed(model)
      ? { fp: str(model.fp), enabled: model.enabled === true, updatedAt: str(model.updatedAt), updatedBy: str(model.updatedBy), readable: opened !== null, provider: opened === null ? null : (providerOfKey(opened) ?? "anthropic") }
      : null,
  };
}

/** Seal one value for the doc. Throws (plain words, 503) without SETTINGS_KEY. */
export function sealForStore(kind: "model", value: { key: string; enabled: boolean }, by: string, at: string): { field: "model"; data: ModelStored; fp: string } {
  const key = settingsKey();
  if (!key) throw new HttpError(503, SETTINGS_KEY_MISSING);
  const fp = fingerprint(value.key);
  return { field: kind, data: { ...seal(value.key, key), fp, enabled: value.enabled === true, updatedAt: at, updatedBy: by }, fp };
}

// ---------- the changes Settings makes (POST /api/settings/secrets; the route has checked the owner and the fresh sign-in) ----------
export type SecretsChange =
  | { kind: "model"; action: "save"; key: string; enabled: boolean }
  | { kind: "model"; action: "toggle"; enabled: boolean }
  | { kind: "model"; action: "remove" };

/** The request body, checked: `{kind:"model", key, enabled}`, `{kind:"model", enabled}` (the switch alone: keeps the
 *  stored key, or with none saved switches the server's keys on or off) or `{kind:"model", action:"remove"}`. 400
 *  otherwise (the sending account, kind "smtp", is gone with the app's email). */
export function parseSecretsChange(body: Record<string, unknown>): SecretsChange {
  const kind = body.kind;
  if (kind !== "model") throw new HttpError(400, 'kind must be "model" (the model key).');
  if (body.action === "remove") return { kind, action: "remove" };
  if (body.action !== undefined) throw new HttpError(400, 'action, when given, must be "remove".');
  if (typeof body.enabled !== "boolean") throw new HttpError(400, "enabled must be true or false.");
  if (body.key === undefined || body.key === null || body.key === "") return { kind, action: "toggle", enabled: body.enabled };
  const key = modelKeyOf(body.key);
  if (!key) throw new HttpError(400, MODEL_KEY_PROBLEM);
  return { kind, action: "save", key, enabled: body.enabled };
}

/** Whether this change needs SETTINGS_KEY (the route's 503 before the transaction): a save, which seals, or switching
 *  a saved key On (one SETTINGS_KEY can't open would be on for nothing). A remove, the switch alone with no key saved,
 *  and switching a saved key Off (2026-11-14: only its `enabled` changes, nothing is opened or sealed) need none, so
 *  Ask can always be switched off, even while a missing or malformed SETTINGS_KEY leaves it on the server's key. At
 *  most the memo's 1 read, and only when SETTINGS_KEY is missing. */
export async function needsSettingsKey(change: SecretsChange): Promise<boolean> {
  if (change.action === "save") return true;
  if (change.action === "remove") return false;
  return change.enabled && isSealed((await readDoc())?.model);
}

export interface SecretsAnswer {
  status: SecretsStatus;
  note: string;
}

const savedNote = (fp: string) => `Saved. Only a fingerprint is kept: ${fp}`;

/** `lead`, then which key Ask uses now that nothing is saved here (a remove, or the switch alone turned on). */
function serverNote(lead: string, status: SecretsStatus): string {
  if (status.modelSource === "server" && status.server) return `${lead} Ask now uses the ${ASK_PROVIDERS[status.server.provider].name} key set on the server (${status.server.fp}).`;
  if (status.modelSource === "none") return `${lead} No key is set on the server either, so Ask answers typed commands only.`;
  return lead;
}

/**
 * Apply one change: one transaction that reads the doc, appends the chain entry (settings.model_saved / model_toggled /
 * model_removed: the fingerprint, null with no key saved, and the on/off state only, never a value)
 * and writes the doc's model field whole. A removed value is written as null, so nothing stays decryptable; a key removed while
 * switched off leaves the switch Off behind it (2026-11-14), so Ask stays off. With no key saved the switch alone is
 * kept: Off as {enabled: false, updatedAt, updatedBy} with nothing sealed, On as null. A save, or switching a saved
 * key On, needs SETTINGS_KEY (503 without it); a remove, the switch alone and switching a saved key Off open and seal
 * nothing and work without it, so a stale value can always be cleared and Ask can always be switched off. A change
 * that changes nothing (removing what isn't stored, switching to the state it is in) writes nothing and logs nothing.
 * Cost: 1 read + 1 doc write + the chain's 1 read and 2 writes (a no-op: 1 read + the chain's head read, 0 writes).
 */
export async function applySecretsChange(user: User, change: SecretsChange): Promise<SecretsAnswer> {
  const db = adminDb();
  const at = serverIso();
  if (change.action === "save" && !settingsKey()) throw new HttpError(503, SETTINGS_KEY_MISSING);
  // `note` null: worded once the change is written, from the server's key Ask then uses (serverNote after `lead`)
  const done = await db.runTransaction(async (tx): Promise<{ note: string | null; lead: string }> => {
    const snap = await tx.get(docRef());
    const data = (snap.data() ?? {}) as Record<string, unknown>;
    const current = data[change.kind];
    const stored = isSealed(current);
    const currentFp = stored ? str((current as ModelStored).fp) : null;
    const offSwitch = { enabled: false, updatedAt: at, updatedBy: user.email };
    let field: Record<string, unknown>;
    let entry: { type: `settings.${string}`; details: Record<string, unknown> };
    let note: string | null;
    let lead = "";
    if (change.action === "save") {
      const sealed = sealForStore("model", { key: change.key, enabled: change.enabled }, user.email, at);
      field = { model: sealed.data };
      entry = { type: "settings.model_saved", details: { fp: sealed.fp, enabled: change.enabled } };
      note = `${savedNote(sealed.fp)}. Ask's open questions are ${change.enabled ? "on" : "off"}.`;
    } else if (change.action === "toggle") {
      const was = !switchedOff(current) && (!stored || (current as ModelStored).enabled === true);
      if (was === change.enabled) {
        // nothing saved here and nothing on the server: there is nothing to switch on
        if (change.enabled && !stored && !serverModelKeys().length) throw new HttpError(400, "No model key is stored. Enter one first.");
        return { note: change.enabled ? "Ask's open questions are already on." : "Ask's open questions are already off.", lead };
      }
      if (stored) {
        // Off copies the sealed fields with a new `enabled` and opens nothing, so it needs no SETTINGS_KEY
        if (change.enabled && !settingsKey()) throw new HttpError(503, SETTINGS_KEY_MISSING);
        field = { model: { ...(current as ModelStored), enabled: change.enabled, updatedAt: at, updatedBy: user.email } };
        note = change.enabled ? "Ask's open questions are on." : "Ask's open questions are off. The key is kept.";
      } else {
        // the switch alone (2026-11-14, EGM item 2): the key lives in the server's environment, its switch here
        field = { model: change.enabled ? null : offSwitch };
        note = change.enabled ? null : "Ask's open questions are off: the server's keys aren't used until it is switched on again.";
        lead = "Ask's open questions are on.";
      }
      entry = { type: "settings.model_toggled", details: { fp: currentFp, enabled: change.enabled } };
    } else {
      if (!stored) return { note: "No model key was stored.", lead };
      const on = (current as ModelStored).enabled === true;
      field = { model: on ? null : offSwitch };
      entry = { type: "settings.model_removed", details: { fp: currentFp } };
      note = on ? null : "The model key was removed. Ask's open questions stay off until the switch is turned on.";
      lead = "The model key was removed.";
    }
    await appendAudit(tx, actorOf(user), entry);
    // the model field is replaced whole, never merged into: a key removed while switched off leaves {enabled: false}
    // with no sealed field kept behind it. The doc's other fields (an old smtp row) stay
    if (snap.exists) tx.update(docRef(), field);
    else tx.set(docRef(), field);
    return { note, lead };
  });
  forgetSecrets();
  const status = await secretsStatus();
  return { status, note: done.note ?? serverNote(done.lead, status) };
}
