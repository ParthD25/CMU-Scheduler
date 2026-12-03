import { acceptErrorReport } from "@/lib/error-log";
import { logReportedFailure } from "@/lib/failure-log";
import { noAccessError, requireTermAccess, route, verifyUser } from "@/lib/firebaseAdmin";
import { noteSchedulingFailure } from "@/lib/scheduling-review";
import type { SchedulingReviewFailure } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Round 10 (F3): an error a tab met (client-errors.ts: an uncaught error, or an engine call that failed with a 500, a
 *  502, a 504 or its time limit), for the error log. Anyone signed in with a role, advisors included; at most 4 KB; 30
 *  an hour per person on this instance (429 past that); 204. The report is counted in memory and error_log/ is written
 *  after the answer (error-log.ts). A schedule build failure also checks the reported term before keeping a durable flag.
 *  Term-scoped scheduling failures also leave a redacted durable owner record. */
export const POST = route(async (req) => {
  const user = await verifyUser(req);
  if (!user.role) throw noAccessError(user);
  const report = await acceptErrorReport(req, user);
  logReportedFailure(report, user);
  const failure: SchedulingReviewFailure | null =
    report.kind === "engine" ? report.op === "schedule" ? "engine_build_report" : report.op === "check" ? "withdrawal_preview" : null
      : report.kind === "upload" ? report.code === "convert_failed" ? "upload_convert" : "upload_workbook"
        : report.kind === "drive" ? report.code === "import_failed" ? "drive_import" : "drive_download" : null;
  if (failure && report.termId) {
    const term = await requireTermAccess(user, report.termId, { forWrite: true }).catch(() => null);
    if (term) noteSchedulingFailure({ termId: term.id, workspaceId: term.workspaceId, runId: null, versionId: null }, failure);
  }
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
});
