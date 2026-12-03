import { HttpError, json, readBody, requireOwnerPowers, route } from "@/lib/firebaseAdmin";
import { requireFreshSignIn } from "@/lib/owner";
import { applySecretsChange, needsSettingsKey, parseSecretsChange, secretsStatus, settingsKey, SETTINGS_KEY_MISSING } from "@/lib/secrets";
import { HALF_REFUSAL, loneHalfIn } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Settings › Model key (round 6 §4.3, the App owner and, round 9, co-owners): the fingerprint and who saved it when,
 *  never a value. */
export const GET = route(async (req) => {
  await requireOwnerPowers(req);
  return json(await secretsStatus());
});

/**
 * Save, switch or remove the model key (App owner or co-owner, a sign-in at most 5 minutes old: 401 reauth_required
 * otherwise). Bodies: {kind:"model", key, enabled} | {kind:"model", enabled} | {kind:"model", action:"remove"}. One transaction with its settings.* chain entry
 * (fingerprint and on/off only). Without SETTINGS_KEY nothing can be stored: 503, code "settings_key_missing"
 * (removing still works, and since 2026-11-14 so do the switch alone with no key saved and switching a saved key Off,
 * which open and seal nothing, so Ask can always be switched off). Answers {status, note}: the new status and one plain
 * sentence.
 */
export const POST = route(async (req) => {
  const user = await requireOwnerPowers(req);
  requireFreshSignIn(user.authTime);
  const body = await readBody(req);
  // round 8 (review of PR 170): a key with a lone half of a surrogate pair was sealed with U+FFFD in its place, so the
  // key saved was not the one typed: refused in words before anything is read or written
  if (loneHalfIn(body)) throw new HttpError(400, HALF_REFUSAL);
  const change = parseSecretsChange(body);
  if (!settingsKey() && (await needsSettingsKey(change))) return json({ error: SETTINGS_KEY_MISSING, code: "settings_key_missing" }, 503);
  return json(await applySecretsChange(user, change));
});
