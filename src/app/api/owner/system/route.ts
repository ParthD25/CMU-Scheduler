import { json, requireOwnerPowers, route } from "@/lib/firebaseAdmin";
import { systemStatus } from "@/lib/system-status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Settings › System (round 6 §4.1, the App owner and, round 9, co-owners; round 10, the platform operator): each
 *  one-time env item as set / missing / ignored (never a value), today's chain count and flood status, the estimated
 *  chain size, the last integrity check (from a checkpoint whose signature checks; an unsigned one reads as "not checked
 *  yet", round 6.1 fix 2), when the whole log was last re-checked from the first entry, the last daily-quota 503 this
 *  instance saw, and whether the bootstrap env is still set. Round 10 (O2): the optional settings (set / off / ignored),
 *  the operator's pins, Ask today and the error log. Built by src/lib/system-status.ts (the Monitor shares it). Exact
 *  Firestore usage stays console-only (or the Monitor's GCP panel, once its key is set). */
export const GET = route(async (req) => {
  await requireOwnerPowers(req);
  return json(await systemStatus());
});
