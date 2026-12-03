import { HttpError, json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { noteSchedulingFailure } from "@/lib/scheduling-review";
import { applyWithdrawals } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireRole(req, "editor");
  const term = await requireTermAccess(user, termId, { forWrite: true });
  const body = await readBody(req);
  try {
    return json(await applyWithdrawals(user, term, body, req.headers.get("authorization") ?? "", req.signal), 201);
  } catch (error) {
    if (!req.signal.aborted && (!(error instanceof HttpError) || error.status >= 500)) {
      noteSchedulingFailure({ termId, workspaceId: term.workspaceId, runId: null, versionId: null }, "withdrawal_save");
    }
    throw error;
  }
});
