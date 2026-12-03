import { advisorHome, requireAdvisorView } from "@/lib/advisor-store";
import { json, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The advisor's grant and the terms it resolves to right now (brief 4). Staff and everyone else: 403; round 10 (A10):
 *  the platform operator previews one advisor's with the x-preview-advisor header (read only). */
export const GET = route(async (req) => {
  const user = await requireAdvisorView(req); // round 10 (A10): or the operator's read-only preview
  return json(await advisorHome(user));
});
