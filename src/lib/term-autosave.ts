// Round 9 (C2-C4): the pure parts of the forms that save a term's own values as you type: unit targets per program on
// Build, and this term's To/CC per program on Export. The controller is autosave.ts; these say what a form's value is
// and which programs a save sends (PATCH /api/terms/{t} merges by program, null clears one). Pure: node --test.
import { parseRecipients, type ProgramRecipients } from "./program-message";
import type { Settings } from "./types";
import { UNIT_TARGET_MAX } from "./units";

export { UNIT_TARGET_MAX }; // one bound for the boxes and the server (store.ts), from units.ts

/** A unit-target box: "" → null (use the programs file's), a whole number 1–400 → it, anything else → undefined (not
 *  valid: shown as an error and not saved). */
export function parseUnitTarget(text: string): number | null | undefined {
  const t = text.trim();
  if (!t) return null;
  if (!/^\d+$/.test(t)) return undefined;
  const n = Number(t);
  return n >= 1 && n <= UNIT_TARGET_MAX ? n : undefined;
}

/** The unit-target form's value: every program whose box holds something valid (an invalid box keeps what was saved
 *  for it, so it is simply left out). */
export function unitTargetsValue(texts: Readonly<Record<string, string>>): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const [program, text] of Object.entries(texts)) {
    const v = parseUnitTarget(text);
    if (v !== undefined) out[program] = v;
  }
  return out;
}

/** The boxes as the page opens: the term's saved targets, "" for the rest. */
export const unitTargetTexts = (programs: readonly string[], saved: Readonly<Record<string, number>> | undefined): Record<string, string> =>
  Object.fromEntries(programs.map((p) => [p, saved?.[p] ? String(saved[p]) : ""]));

/** "from the programs file: 36" / "none in the programs file": the placeholder that says what an empty box uses. */
export const fileTargetHint = (fileTarget: number | null | undefined): string =>
  fileTarget ? `from the programs file: ${fileTarget}` : "none in the programs file";

/** What a save sends: each program of `next` whose value differs from the saved one (a missing saved value is null).
 *  {} when nothing changed (the form then sends nothing). */
export function changedPrograms<V>(next: Readonly<Record<string, V | null>>, saved: Readonly<Record<string, V>> | undefined): Record<string, V | null> {
  const out: Record<string, V | null> = {};
  for (const [k, v] of Object.entries(next)) {
    if (JSON.stringify(v ?? null) !== JSON.stringify(saved?.[k] ?? null)) out[k] = v;
  }
  return out;
}

/** What a Build settings save sends (round 9 review): only the settings that differ from the saved ones, which the
 *  server merges by key, so a tab opened earlier never puts back another tab's older value for the rest. {} when
 *  nothing changed (the form then sends nothing). */
export const changedSettings = (next: Settings, saved: Partial<Settings>): Partial<Settings> =>
  Object.fromEntries(
    Object.entries(next).filter(([k, v]) => !SAVED_ON_THEIR_OWN.includes(k as keyof Settings) && v !== saved[k as keyof Settings]),
  ) as Partial<Settings>;

/** 2026-11-20: the settings a Build settings save never sends. The TBA answer (placeTba) is saved on its own when a
 *  person answers it (tba-question.ts, the Build page's Policies row): the default is true, so a "yes" never differs
 *  from the defaults the form starts from and would never be written, and Reset would write true over a "no". The
 *  preferences switch (usePreferences, the build plan 4) is saved on its own too, from the same Policies panel. */
export const SAVED_ON_THEIR_OWN: readonly (keyof Settings)[] = ["placeTba", "usePreferences"];

/** The Export panel's To/CC value for this term: the rows typed in (`typed`), as written, each only while both of its
 *  fields are well-formed addresses (a row with a bad address keeps what was saved until it is fixed). Round 9: a typed
 *  row left with both fields empty, or typed back to what the term starts with without a row of its own (`fallback`:
 *  Settings › Advisor emails or the files; null until they load), is null, which clears the term's row, so that program
 *  follows Settings and the files again instead of keeping a blank or a frozen copy for good. */
export function recipientsValue(
  rows: Readonly<Record<string, ProgramRecipients>>,
  typed: ReadonlySet<string>,
  fallback?: Readonly<Record<string, ProgramRecipients>> | null,
): Record<string, ProgramRecipients | null> {
  const out: Record<string, ProgramRecipients | null> = {};
  for (const name of typed) {
    const r = rows[name];
    if (!r) continue;
    const to = r.to.trim();
    const cc = r.cc.trim();
    if (parseRecipients(to).bad.length || parseRecipients(cc).bad.length) continue;
    const f = fallback?.[name];
    out[name] = (!to && !cc) || (f && f.to.trim() === to && f.cc.trim() === cc) ? null : { to, cc };
  }
  return out;
}
