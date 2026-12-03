import { json, requireOperator, route } from "@/lib/firebaseAdmin";
import { monitorSummary } from "@/lib/monitor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Round 10 (O3): the Monitor's summary, for the platform operator only (signed in within the hour, from an allowed
 *  network when MONITOR_ALLOWED_IPS is set): health, Ask, rate limits, people, runs, errors and
 *  exports, in counts, times and addresses, never student data. Cached 60 s; a best-effort monitor.viewed entry.
 *  src/lib/monitor.ts does the work. */
export const GET = route(async (req) => json(await monitorSummary(await requireOperator(req))));
