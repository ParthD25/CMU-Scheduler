import { json, requireOwner, route } from "@/lib/firebaseAdmin";
import { listSchedulingOccurrences, listSchedulingReviewIssues, schedulingReviewWorkspace } from "@/lib/scheduling-review";
import { assertCurrentMember } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req) => {
  const user = await requireOwner(req);
  const params = new URL(req.url).searchParams;
  const workspaceId = await schedulingReviewWorkspace(user, params.get("workspaceId"));
  await assertCurrentMember(user, workspaceId);
  const id = params.get("issueId");
  const cursor = params.get("cursor");
  return json(id === null ? await listSchedulingReviewIssues(workspaceId, cursor) : await listSchedulingOccurrences(workspaceId, id, cursor));
});
