import { advisorTermNames } from "@/lib/advisor-store";
import { clearPrefs, describePrefs, quickChips, readPrefs, validatePrefs } from "@/lib/ask-prefs";
import { HttpError, json, permissionsOfUser, requireTermAccess, route, verifyUser, type SignedInAdvisor, type User } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Staff and advisors can access their own memory using the address and UID from their verified sign-in. */
async function signedIn(req: Request): Promise<User> {
  const user = await verifyUser(req);
  if (!user.role) throw new HttpError(403, user.advisorExpiredAt ? "Your advisor access ended." : "This account doesn't have access.", user.advisorExpiredAt ? "access_ended" : "no_access");
  return user;
}

/**
 * What Ask remembers (round 5 §6a), checked against the caller's CURRENT scope: a term or program they lost is
 * dropped, never suggested. Plus up to 4 quick chips (no model). One read of the prefs doc, plus the scope check: an
 * advisor's granted terms, or the remembered term for staff (term and membership).
 */
export const GET = route(async (req) => {
  const user = await signedIn(req);
  const stored = await readPrefs(user);
  const perms = permissionsOfUser(user);
  let names = new Map<string, string>();
  let programs: readonly string[] | "all" = "all";
  if (user.role === "advisor" && user.advisor) {
    names = await advisorTermNames(user as SignedInAdvisor);
    programs = user.advisor.programs;
  } else if (stored?.defaultTermId) {
    const term = await requireTermAccess(user, stored.defaultTermId).catch(() => null);
    if (term) names.set(term.id, term.name);
  }
  const prefs = validatePrefs(stored, { termIds: [...names.keys()], programs });
  return json({
    prefs,
    defaultTermName: prefs?.defaultTermId ? (names.get(prefs.defaultTermId) ?? null) : null,
    chips: quickChips(prefs, { canEdit: perms.canEdit, programs }),
    remembers: describePrefs(prefs, (id) => names.get(id) ?? null),
  });
});

/** Clear: deletes the caller's doc and records ask_prefs_cleared in access_log. */
export const DELETE = route(async (req) => {
  const user = await signedIn(req);
  await clearPrefs(user);
  return json({ ok: true });
});
