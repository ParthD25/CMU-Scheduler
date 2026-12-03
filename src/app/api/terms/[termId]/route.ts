import { json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { getTermWithHead, isEditorTermPatch, patchTerm } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { termId: string };

export const GET = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "viewer");
  return json(await getTermWithHead(user, await requireTermAccess(user, termId, { allowDeleted: user.role === "superadmin" })));
});

/** Admin: archive or soft delete. Editor: advisor emails, the secret verifier (never the plaintext), and round 9's
 *  autosaved Build settings, unit targets and this term's own email To/CC (store.isEditorTermPatch). */
export const PATCH = route<P>(async (req, { termId }) => {
  const body = await readBody(req);
  const user = await requireRole(req, isEditorTermPatch(body) ? "editor" : "admin");
  const term = await requireTermAccess(user, termId, { edit: true });
  return json({ term: await patchTerm(user, term.id, body) });
});
