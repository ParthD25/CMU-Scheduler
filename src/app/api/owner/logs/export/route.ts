import { actorOf } from "@/lib/audit-actor";
import { appendAuditNow } from "@/lib/audit-chain";
import { ymdIn } from "@/lib/advisors";
import { serverNow } from "@/lib/clock";
import { failureFilterOf, failuresCsv } from "@/lib/failure-log";
import { requireDownload, requireOwnerPowers, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Records › Logs › Export (2026-11-09): the filter's entries as CSV (csv.ts, the formula guard on every text cell),
 *  newest first, at most 2,000. The App owner, co-owners and the platform operator, with downloads on. The file names
 *  staff users, so it is an export like any other: one data.export entry (counts only) before the answer goes out. */
export const GET = route(async (req) => {
  const user = await requireOwnerPowers(req);
  requireDownload(user);
  const filter = failureFilterOf(new URL(req.url).searchParams);
  const csv = await failuresCsv(filter);
  const file = `failure_log_${ymdIn(new Date(serverNow()))}.csv`;
  await appendAuditNow(actorOf(user), {
    type: "data.export",
    target: { file },
    details: { source: "failure_log", format: "csv", rows: csv.rows, truncated: csv.truncated, area: filter.area ?? "all", resolved: filter.resolved },
  });
  return new Response(csv.text, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${file}"`, "cache-control": "no-store" },
  });
});
