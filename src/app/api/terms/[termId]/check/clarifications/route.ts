import { json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { saveSchedulingClarification } from "@/lib/scheduling-review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireRole(req, "editor");
  const term = await requireTermAccess(user, termId, { forWrite: true });
  return json(await saveSchedulingClarification(user, term, await readBody(req, 4096)));
});
