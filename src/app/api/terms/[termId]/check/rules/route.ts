import { json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { proposeSchedulingRule } from "@/lib/scheduling-rule-approval";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireRole(req, "editor");
  const term = await requireTermAccess(user, termId, { forWrite: true });
  const { cellKey, rule, requestId } = await readBody(req, 1_000);
  return json(await proposeSchedulingRule(user, term, cellKey, rule, requestId));
});
