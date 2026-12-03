import { json, requireOperator, route } from "@/lib/firebaseAdmin";
import { monitorErrors } from "@/lib/monitor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Round 10 (O3): the newest ERRORS_LIMIT (50) kinds of error in the error log (scrubbed when written: error-log.ts),
 *  kept 60 s per instance, for the platform operator only; a best-effort monitor.viewed entry. */
export const GET = route(async (req) => json(await monitorErrors(await requireOperator(req))));
