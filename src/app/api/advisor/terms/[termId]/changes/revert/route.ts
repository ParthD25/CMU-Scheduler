import { advisorRevert } from "@/lib/advisor-store";
import { json, readBody, requireAdvisor, route } from "@/lib/firebaseAdmin";
import { wellCut } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Revert one of the advisor's own changes (201): `{ versionId }`, re-checked on the current head (round 5 §3). */
export const POST = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireAdvisor(req);
  // round 7: its cited rows, cut by the page at 200 UTF-16 units, and any other text (store.ts wellCut)
  return json(await advisorRevert(user, termId, wellCut(await readBody(req))), 201);
});
