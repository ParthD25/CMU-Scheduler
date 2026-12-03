import { exportAccessReview } from "@/lib/access-review";
import { ACCESS_REVIEW_REFUSAL } from "@/lib/access-text";
import { requireRole, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Security T1.2: the access review, for super admins and the App owner only (everyone else 403, signed out 401). CSV
 *  by default, `?format=json` for the same rows as JSON. One chain entry per export (counts only), written before the
 *  answer goes out: no entry, no file. src/lib/access-review.ts does the work. Round 9 (QA S4): a refusal says it's the
 *  download, not "manage access". */
export const GET = route(async (req) =>
  exportAccessReview(await requireRole(req, "superadmin", ACCESS_REVIEW_REFUSAL), new URL(req.url).searchParams.get("format")),
);
