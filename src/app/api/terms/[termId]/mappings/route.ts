import { json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { saveMapping } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireRole(req, "editor");
  const term = await requireTermAccess(user, termId, { forWrite: true });
  return json({ savedMappings: await saveMapping(user, term.id, await readBody(req)) });
});
