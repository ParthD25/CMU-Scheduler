// Client-only map of stored (hashed) ID → the Andrew ID Erin typed or uploaded. It re-identifies students without
// the secret, so it lives like the secret (term-secret.ts): this tab only (sessionStorage), swept on sign-out and an
// account change (bindSession → clearOriginalIds). Never the server. A map an older build kept on the device
// (localStorage, shared by every account in the browser) follows the secret's policy (2026-10-31, round 2 H,
// legacy-copies.ts): only the entries the term's verified secret hashes to are adopted into the tab, for a term in the
// account's own list, and only then is the map that account's (term-secret.ts adoptLegacyCopies).
import { LEGACY_IDS_PREFIX } from "./legacy-copies";

/** This tab's key (sessionStorage); an older build used the same name in localStorage (legacy-copies.ts). */
const PREFIX = LEGACY_IDS_PREFIX;

function store(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** A stored map (this tab's, or an older build's): JSON of stored ID → Andrew ID, anything else dropped. */
export function parseOriginalIds(raw: string | null | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).filter(
        (e): e is [string, string] => typeof e[0] === "string" && typeof e[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

function load(termId: string): Record<string, string> {
  if (!termId) return {};
  try {
    return parseOriginalIds(store()?.getItem(PREFIX + termId));
  } catch {
    return {};
  }
}

function save(termId: string, map: Record<string, string>): void {
  if (!termId) return;
  try {
    store()?.setItem(PREFIX + termId, JSON.stringify(map));
  } catch {
    /* storage blocked or full */
  }
}

export function rememberOriginalIds(termId: string, pairs: Iterable<readonly [string, string]>): void {
  if (!termId) return;
  const map = load(termId);
  for (const [stored, original] of pairs) {
    const s = stored.trim();
    const o = original.trim();
    if (s && o && s.toLowerCase() !== o.toLowerCase()) map[s] = o;
  }
  save(termId, map);
}

export function rememberOriginalId(termId: string, stored: string, original: string): void {
  rememberOriginalIds(termId, [[stored, original]]);
}

export function originalIdOf(termId: string, stored: string): string | null {
  if (!termId || !stored) return null;
  return load(termId)[stored] ?? null;
}

export function originalIdMap(termId: string): Record<string, string> {
  return load(termId);
}

/** Called by bindSession when a known account leaves this tab: this tab's maps go. An older build's copies an account
 *  verified are in its own record by then (legacy-copies.ts), out of the next account's reach. */
export function clearOriginalIds(): void {
  const s = store();
  if (!s) return;
  const keys: string[] = [];
  try {
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k?.startsWith(PREFIX)) keys.push(k);
    }
    for (const k of keys) s.removeItem(k);
  } catch {
    /* storage blocked */
  }
}
