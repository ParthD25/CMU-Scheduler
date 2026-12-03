import { HttpError, json, requireOwner, route } from "@/lib/firebaseAdmin";
import { deleteSchedulingReviewIssue, schedulingReviewWorkspace } from "@/lib/scheduling-review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = route<{ id: string }>(async (req, { id }) => {
  const user = await requireOwner(req);
  const params = new URL(req.url).searchParams;
  const workspaceId = await schedulingReviewWorkspace(user, params.get("workspaceId"));
  const occurrences = Number(params.get("occurrences"));
  const recordKey = params.get("recordKey");
  if (!Number.isSafeInteger(occurrences) || occurrences < 1 || !recordKey || !/^[a-f0-9]{64}$/.test(recordKey)) {
    throw new HttpError(400, "Refresh the scheduling review list before deleting this record.");
  }
  return json(await deleteSchedulingReviewIssue(user, workspaceId, id, occurrences, recordKey));
});
