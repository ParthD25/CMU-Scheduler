// Round 2 H (2026-10-31): what builds before round 10 left on the device in plaintext, shared by every account in this
// browser: a term's secret (localStorage heinz.termSecret.v1.<term>) and its stored ID → Andrew ID map
// (heinz.originalIds.v1.<term>). One policy for both (the conservative default, office to confirm):
//   - reach: an account sees a shared copy only for a term in its own term list (one the server let it open); the
//     rest stay in the shared keys, untouched and never listed to it;
//   - adoption and custody (term-secret.ts adoptLegacyCopies): a copy is used in this tab only when its secret matches
//     the term's server verifier (of a map, only the entries that secret hashes to), and only then does the account
//     take that term's shared copies into its own record (heinz.legacyCopies.v1.<uid>), so no other account in this
//     browser sees them, an account switch included. 2026-10-31 (round 2 H review): custody was once taken on the
//     first read, of every term's copies, so an account that could not open a term held (and was shown) its secret
//     and the account that could open it never got it;
//   - removal: a term's copies leave the record once the secret is held elsewhere: when the person says they saved it
//     (acknowledgeLegacySecret), or at once when this tab already held the verified secret (typed in, not adopted);
//   - a copy that cannot be verified (no match, or a term with no verifier) is never adopted and stays where it is,
//     listed (legacyCopies) to the accounts that can open its term, to copy somewhere safe or discard. It may be a
//     machine-generated secret with no other copy, so it is never swept.
// Nothing leaves before it is in another copy: the record is written and read back before a shared key goes, so a
// migration cut off half way leaves both and the next read finishes it. Storage that throws leaves everything as it was.

export const LEGACY_SECRET_PREFIX = "heinz.termSecret.v1.";
export const LEGACY_IDS_PREFIX = "heinz.originalIds.v1.";
const RECORD_PREFIX = "heinz.legacyCopies.v1.";

export type LegacyKind = "secret" | "ids";
type Record_ = Record<LegacyKind, Record<string, string>>;
export interface LegacyCopy {
  kind: LegacyKind;
  termId: string;
  /** The secret, or the map as the older build stored it (JSON). */
  value: string;
  /** Still in the shared key (not verified yet), rather than in this account's record. */
  shared: boolean;
}

function device(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** The account this tab belongs to: session.ts bindSession keeps it under "uid" (null before sign-in). */
export function boundUid(): string | null {
  try {
    return globalThis.sessionStorage?.getItem("uid") || null;
  } catch {
    return null;
  }
}

const strings = (v: unknown): Record<string, string> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1]))
    : {};

/** The account's record; null when it is there but unreadable (left alone rather than overwritten). */
function readRecord(s: Storage, uid: string): Record_ | null {
  const raw = s.getItem(RECORD_PREFIX + uid);
  if (!raw) return { secret: {}, ids: {} };
  try {
    const v = JSON.parse(raw) as { secret?: unknown; ids?: unknown } | null;
    return { secret: strings(v?.secret), ids: strings(v?.ids) };
  } catch {
    return null;
  }
}

function writeRecord(s: Storage, uid: string, rec: Record_): void {
  if (!Object.keys(rec.secret).length && !Object.keys(rec.ids).length) s.removeItem(RECORD_PREFIX + uid);
  else s.setItem(RECORD_PREFIX + uid, JSON.stringify(rec));
}

/** The shared copies an older build left for one term (localStorage heinz.termSecret.v1.<term> and
 *  heinz.originalIds.v1.<term>). */
function sharedOf(s: Storage, termId: string): { kind: LegacyKind; key: string; value: string }[] {
  return ([["secret", LEGACY_SECRET_PREFIX], ["ids", LEGACY_IDS_PREFIX]] as const).flatMap(([kind, prefix]) => {
    const value = s.getItem(prefix + termId);
    return value ? [{ kind, key: prefix + termId, value }] : [];
  });
}

/** This account's copies of the terms `termIds` (its own term list): those in its record, then those still in the
 *  shared keys. Nothing when no one is signed in in this tab, or storage throws. */
export function legacyCopies(termIds: Iterable<string>): LegacyCopy[] {
  const uid = boundUid();
  const s = device();
  if (!uid || !s) return [];
  try {
    const rec = readRecord(s, uid) ?? { secret: {}, ids: {} }; // an unreadable record: its copies are not listed
    const ids = new Set([...termIds].filter(Boolean));
    const mine = (["secret", "ids"] as const).flatMap((kind) =>
      Object.entries(rec[kind]).filter(([termId]) => ids.has(termId)).map(([termId, value]) => ({ kind, termId, value, shared: false })),
    );
    const shared = [...ids].flatMap((termId) => sharedOf(s, termId).map(({ kind, value }) => ({ kind, termId, value, shared: true })));
    return [...mine, ...shared];
  } catch {
    return [];
  }
}

/** Takes one term's shared copies of `kinds` into the signed-in account's record. Only term-secret.ts
 *  adoptLegacyCopies calls it, once a secret has matched that term's verifier (see the top of this file). */
export function claimLegacyCopies(termId: string, kinds: readonly LegacyKind[]): void {
  const uid = boundUid();
  const s = device();
  if (!uid || !s || !termId) return;
  try {
    const found = sharedOf(s, termId).filter((f) => kinds.includes(f.kind));
    if (!found.length) return;
    const rec = readRecord(s, uid);
    if (!rec) return;
    // a copy already in the record wins; a different one for the same term stays where it is (never overwritten)
    for (const f of found) rec[f.kind][termId] ??= f.value;
    writeRecord(s, uid, rec);
    const back = readRecord(s, uid);
    for (const f of found) if (back?.[f.kind][termId] === f.value) s.removeItem(f.key);
  } catch {
    /* storage blocked or full: everything stays where it was */
  }
}

/** Drops this account's copy of `kind` for a term from its record (`keep` replaces it instead: a map's entries not yet
 *  verified). A copy now held elsewhere (term-secret.ts), or the person's own Discard. */
export function forgetLegacyCopy(kind: LegacyKind, termId: string, keep?: string): void {
  const uid = boundUid();
  const s = device();
  if (!uid || !s) return;
  try {
    const rec = readRecord(s, uid);
    if (!rec) return;
    if (keep) rec[kind][termId] = keep;
    else delete rec[kind][termId];
    writeRecord(s, uid, rec);
  } catch {
    /* storage blocked: the copy stays, the conservative side */
  }
}

/** The person's Discard of a listed copy (LegacyCopiesNotice, only ever shown copies of terms it can open). A shared
 *  one goes only while it is still the value listed (an older build open in another tab may have written another). */
export function discardLegacyCopy(c: LegacyCopy): void {
  if (!c.shared) return forgetLegacyCopy(c.kind, c.termId);
  const s = boundUid() ? device() : null;
  const key = (c.kind === "secret" ? LEGACY_SECRET_PREFIX : LEGACY_IDS_PREFIX) + c.termId;
  try {
    if (s?.getItem(key) === c.value) s.removeItem(key);
  } catch {
    /* storage blocked: the copy stays */
  }
}
