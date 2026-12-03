import { json, requireOperator, route } from "@/lib/firebaseAdmin";
import { monitorPlatform } from "@/lib/monitor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** The platform calls have 8 seconds each (a token, then the parts at once; the runtime log is read for 3 more). */
export const maxDuration = 30;

/** Round 10 (O3): `?part=gcp` (Firestore and Firebase Auth figures, Admin Activity) or `?part=vercel` (deployments,
 *  runtime errors, attacks, page views), read only through the credentials the App owner added; each part is off until
 *  its setting is set. The platform operator only; cached 5 minutes; a best-effort monitor.viewed entry. */
export const GET = route(async (req) => json(await monitorPlatform(await requireOperator(req), new URL(req.url).searchParams.get("part"))));
