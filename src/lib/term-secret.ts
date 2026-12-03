// Browser-only term secret. Used to turn Andrew IDs into s + 7 hex on Upload and to match them again on Export.
// Kept in this tab only (sessionStorage) and forgotten on sign-out or an account change (bindSession); the plaintext
// never goes to the server. The server stores only an HMAC verifier so a typed secret can be checked immediately.
// A secret an older build kept on the device (localStorage, shared by every account in the browser): 2026-10-31
// (round 2 H) it is no longer copied into whichever tab reads it. adoptLegacyCopies uses it in the tab only for a term
// in the account's own list and only when it matches the term's server verifier; only then does the account take it
// into its own record (legacy-copies.ts), and it leaves the device once the person confirms they saved it
// (acknowledgeLegacySecret) or this tab already held the verified secret. One that cannot be verified stays where it
// is, listed to the accounts that can open its term to copy or discard, never adopted.
// ponytail: tab-scoped only; add a uid-keyed "remember on this device" toggle if a non-legacy pseudonymised mode returns.
import { pseudonymizer } from "../app/(app)/upload/csv";
import { boundUid, claimLegacyCopies, forgetLegacyCopy, LEGACY_SECRET_PREFIX, legacyCopies } from "./legacy-copies";
import { parseOriginalIds, rememberOriginalIds } from "./original-ids";

/** This tab's key (sessionStorage); an older build used the same name in localStorage (legacy-copies.ts). */
const SECRET_PREFIX = LEGACY_SECRET_PREFIX;
/** This tab's note on a term's secret: "pending" = adopted from an older build's copy, not yet confirmed saved;
 *  "saved" = the person confirmed it. Swept with the secrets. */
const ACK_PREFIX = "heinz.termSecretAck.v1.";
/** HMAC message; the secret is the key. Stored hex is SHA-256, 64 chars. */
export const TERM_SECRET_VERIFIER_MSG = "heinz-term-secret-v1";

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function store(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function ackOf(termId: string): string | null {
  try {
    return store()?.getItem(ACK_PREFIX + termId) ?? null;
  } catch {
    return null;
  }
}

function setAck(termId: string, value: "pending" | "saved"): void {
  try {
    store()?.setItem(ACK_PREFIX + termId, value);
  } catch {
    /* storage blocked */
  }
}

/** This tab's copy only; an older build's copies are used only through adoptLegacyCopies. */
export function readTermSecret(termId: string): string {
  if (!termId) return "";
  try {
    return store()?.getItem(SECRET_PREFIX + termId) ?? "";
  } catch {
    return "";
  }
}

/** True while this tab uses a secret adopted from an older build's copy that the person has not yet confirmed saving
 *  (Export shows a note with "I've saved it"). */
export function adoptedLegacySecret(termId: string): boolean {
  return ackOf(termId) === "pending";
}

export type LegacyAdoption = "adopted" | "removed" | "unverified" | "none";

/** Round 2 H: this account's copies of one term from an older build (legacy-copies.ts). `term` must come from the
 *  account's own term list (the server let it open the term). The secret is copied into this tab only when it matches
 *  the term's verifier, and of the map only the entries that secret hashes to; only then does the account take the
 *  term's shared copies into its own record (a copy that does not verify stays shared). When the tab already held the
 *  verified secret (typed in, or confirmed saved) the device copies go at once. Answers:
 *  "adopted" (in use here, kept on the device until the person confirms saving it), "removed" (the secret is no
 *  longer on the device; map entries it did not verify stay listed), "unverified" (the secret did not match, or the
 *  tab could not hold it: left on the device, listed to copy or discard) or "none". */
export async function adoptLegacyCopies(term: { id: string; secretVerifier?: string | null }): Promise<LegacyAdoption> {
  // 2026-11-02 (SEC-011, Codex review on PR #127): bound to the account that started it. The checks below await
  // WebCrypto; if the tab signs out or changes account meanwhile, nothing is written into the new session, claimed
  // into the new account's record or restored as its ID map. Checked again after every await, before every write.
  const uid = boundUid();
  const moved = () => boundUid() !== uid;
  const mine = term.id && uid ? legacyCopies([term.id]) : [];
  if (!mine.length) return "none";
  // the record's copy first: one taken into custody earlier wins over a shared one an older tab wrote since
  const old = mine.find((c) => c.kind === "secret")?.value ?? "";
  const map = mine.find((c) => c.kind === "ids")?.value ?? "";
  const verifier = term.secretVerifier ?? "";
  const tab = readTermSecret(term.id);
  const tabOk = await secretMatchesVerifier(tab, verifier);
  const oldOk = old === tab ? tabOk : await secretMatchesVerifier(old, verifier);
  const secret = oldOk ? old : tabOk ? tab : "";
  if (moved()) return "none";
  if (!secret) return "unverified";
  if (oldOk && !tabOk) {
    writeTermSecret(term.id, old);
    if (readTermSecret(term.id) !== old) return "unverified"; // storage blocked: nothing adopted, nothing removed
    setAck(term.id, "pending");
  }
  // verified against a term this account can open: the secret that matched, and the map it is checked against, are this
  // account's now; a secret that did not match stays shared
  claimLegacyCopies(term.id, oldOk ? ["secret", "ids"] : ["ids"]);
  // the map's entries this secret hashes to are this term's; the others stay on the device, unverified
  const hash = await pseudonymizer(secret);
  const good: [string, string][] = [];
  const rest: Record<string, string> = {};
  for (const [stored, original] of Object.entries(parseOriginalIds(map))) {
    if ((await hash(original)) === stored) good.push([stored, original]);
    else rest[stored] = original;
  }
  if (moved()) return "none";
  if (good.length) rememberOriginalIds(term.id, good);
  const held = tabOk && ackOf(term.id) !== "pending"; // a verified copy this account already had in this tab
  if (!held) return oldOk ? "adopted" : "unverified";
  if (oldOk) forgetLegacyCopy("secret", term.id);
  if (map) forgetLegacyCopy("ids", term.id, Object.keys(rest).length ? JSON.stringify(rest) : undefined);
  return !old || oldOk ? "removed" : "unverified"; // map entries left unverified stay listed on their own
}

/** The person confirmed they saved the secret this tab adopted from an older build: its device copy goes (with the
 *  map entries it verifies). False, and nothing removed, unless this tab holds that adopted secret and it verifies. */
export async function acknowledgeLegacySecret(term: { id: string; secretVerifier?: string | null }): Promise<boolean> {
  const uid = boundUid();
  if (ackOf(term.id) !== "pending" || !(await secretMatchesVerifier(readTermSecret(term.id), term.secretVerifier ?? ""))) return false;
  if (boundUid() !== uid) return false; // SEC-011: the account changed while the secret was being checked
  setAck(term.id, "saved");
  return (await adoptLegacyCopies(term)) !== "unverified";
}

/** Keep a term secret in this tab only. Empty string forgets it. A secret typed in this tab is the person's own, not
 *  one adopted from an older build (no "pending" note). */
export function writeTermSecret(termId: string, secret: string): void {
  if (!termId) return;
  const s = store();
  if (!s) return;
  try {
    if (secret !== s.getItem(SECRET_PREFIX + termId)) s.removeItem(ACK_PREFIX + termId);
    if (!secret) s.removeItem(SECRET_PREFIX + termId);
    else s.setItem(SECRET_PREFIX + termId, secret);
  } catch {
    /* storage blocked or full */
  }
}

/** This browser's remembered value, or a draft already in hand. */
export function secretForTerm(termId: string, draftSecret = ""): string {
  return draftSecret || readTermSecret(termId);
}

/** Remember the secret in this tab only. */
export function rememberTermSecret(termId: string, secret: string): void {
  writeTermSecret(termId, secret);
}

/** HMAC-SHA256(secret, fixed constant) as hex. Stored on the term; never the plaintext. */
export async function termSecretVerifier(secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(TERM_SECRET_VERIFIER_MSG));
  return hex(new Uint8Array(sig));
}

export async function secretMatchesVerifier(secret: string, verifier: string | null | undefined): Promise<boolean> {
  if (!secret || !verifier) return false;
  return (await termSecretVerifier(secret)) === verifier.toLowerCase();
}

export type LockedSecretStatus = "saved" | "checking" | "mismatch" | "enter";

/** Prefill + verifier: show the saved-secret confirmation instead of “enter the original”. */
export function lockedSecretStatus(secret: string, match: boolean | null, minLength: number): LockedSecretStatus {
  if (match === false) return "mismatch";
  if (secret.trim().length >= minLength) return match === true ? "saved" : "checking";
  return "enter";
}

export function lockedSecretNotice(status: LockedSecretStatus): string {
  if (status === "saved") return "Using this term's saved secret ✓";
  if (status === "checking") return "Checking this term's saved secret…";
  if (status === "mismatch") {
    return "That secret doesn't match this term. Build and Export stay blocked until the original secret is entered.";
  }
  return "This term already has pseudonymized IDs. Enter the original secret — a new one is never generated. Export needs it to match the original master workbook.";
}

/** Anonymized term already has data or a verifier — never invent a new secret for it. */
export function termSecretLocked(term: {
  dataMode?: string;
  latestDatasetId?: string | null;
  secretVerifier?: string | null;
}): boolean {
  return term.dataMode === "anonymized" && !!(term.secretVerifier || term.latestDatasetId);
}

/** Called by bindSession on every account change and sign-out: this tab's copies and notes go. An older build's
 *  copies an account verified are in its own record by then (legacy-copies.ts), out of the next account's reach. */
export function clearTermSecrets(): void {
  const s = store();
  if (!s) return;
  const keys: string[] = [];
  try {
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k && (k.startsWith(SECRET_PREFIX) || k.startsWith(ACK_PREFIX))) keys.push(k);
    }
    for (const k of keys) s.removeItem(k);
  } catch {
    /* storage blocked */
  }
}
