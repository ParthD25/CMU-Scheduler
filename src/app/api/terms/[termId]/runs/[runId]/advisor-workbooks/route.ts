import { fileAdvisorWorkbooks } from "@/lib/advisor-workbooks";
import { checkId, json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Round 2 audit (2026-10-31): the server makes and files the run's advisor workbooks at its head version (`programs`,
 *  else every program the run covers), the only copies advisors are ever served. Nothing in the body but the programs:
 *  the schedule, version and labels are the server's own. */
export const POST = route<{ termId: string; runId: string }>(async (req, { termId, runId }) => {
  const user = await requireRole(req, "editor");
  const term = await requireTermAccess(user, termId, { edit: true });
  const body = await readBody(req);
  const files = await fileAdvisorWorkbooks(user, term, checkId(runId, "run id"), body.programs, req.headers.get("authorization") ?? "");
  return json({ files });
});
