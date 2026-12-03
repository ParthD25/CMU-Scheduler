import { HttpError, json, requireOwner, route } from "@/lib/firebaseAdmin";
import { resolveSchedulingReviewIssue, schedulingReviewWorkspace } from "@/lib/scheduling-review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route<{ id: string }>(async (req, { id }) => {
  const user = await requireOwner(req);
  const params = new URL(req.url).searchParams;
  const workspaceId = await schedulingReviewWorkspace(user, params.get("workspaceId"));
  const raw = params.get("occurrences");
  const expected = raw === null ? undefined : Number(raw);
  if (expected !== undefined && (!Number.isSafeInteger(expected) || expected < 1)) {
    throw new HttpError(400, "Invalid scheduling review occurrence count.");
  }
  return json(await resolveSchedulingReviewIssue(user, workspaceId, id, expected, params.get("recordKey") ?? undefined));
});
