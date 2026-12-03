import { json, requireOwnerPowers, route } from "@/lib/firebaseAdmin";
import { checkNow } from "@/lib/integrity-alert";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The owner's integrity check (round 6 §3.7, round 6.1 fix 2): walks at most 2,000 entries per press, recomputing
 *  every HMAC and link, and checks the head. It resumes after the last SIGNED checkpoint; a checkpoint that isn't
 *  signed by this server's key (none, unsigned, a bad signature, an unknown key) is ignored and reported once, and
 *  the walk starts from the first entry. Every 7 days a press starts from the first entry anyway and later presses
 *  continue that walk (the checkpoint keeps its progress) until it reaches the head clean. It writes `audit.verified`
 *  and, over a clean walk, a fresh signed checkpoint (a problem in the entries keeps it where it was, so the next
 *  press sees the problem again). Security T1.9: a problem opens the owner's alert (the banner on every page) until a
 *  later walk of the whole record passes. Answers counts and plain
 *  sentences only, never entry contents. Runs only when the owner (or, round 9, a co-owner) presses [Check now]; src/lib/integrity-alert.ts
 *  does the work. */
export const POST = route(async (req) => json(await checkNow(await requireOwnerPowers(req))));
