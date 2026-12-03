import { json, readBody, requireOwner, route } from "@/lib/firebaseAdmin";
import { schedulingReviewWorkspace } from "@/lib/scheduling-review";
import { decideSchedulingRule, listSchedulingRules } from "@/lib/scheduling-rule-approval";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req) => {
  const user = await requireOwner(req);
  const workspaceId = await schedulingReviewWorkspace(user, new URL(req.url).searchParams.get("workspaceId"));
  return json(await listSchedulingRules(user, workspaceId));
});

export const POST = route(async (req) => {
  const user = await requireOwner(req);
  const workspaceId = await schedulingReviewWorkspace(user, new URL(req.url).searchParams.get("workspaceId"));
  return json(await decideSchedulingRule(user, workspaceId, await readBody(req, 1_000)));
});
