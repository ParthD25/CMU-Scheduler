import { json, requireOperator, route } from "@/lib/firebaseAdmin";
import { monitorEvents } from "@/lib/monitor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Round 10 (O3): the newest activity-record entries, projected without student data (`?types=` keeps those types or
 *  areas, `?limit=` at most 200), for the platform operator only. The monitor.viewed entry is written first: no entry,
 *  no events (fail closed). src/lib/monitor.ts does the work. */
export const GET = route(async (req) => json(await monitorEvents(await requireOperator(req), new URL(req.url))));
