import { json, requireDownload, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { exportChangeLog } from "@/lib/version-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Up to 100 versions are diffed from their placements: more than a plain read takes. */
export const maxDuration = 60;

/** Round 10 (V5): what the browser builds change_log.xlsx from (Versions, Changes, Uploads, Settings, About). Staff
 *  with Allow download/export only; the export is recorded (a data.export chain entry, and the term's export row)
 *  before the answer goes out, so a refused record means no data (503). src/lib/version-log.ts does the work. */
export const GET = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireRole(req, "viewer");
  requireDownload(user);
  const term = await requireTermAccess(user, termId);
  return json(await exportChangeLog(user, term));
});
