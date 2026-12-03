import { json, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { getDataset } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route<{ termId: string; datasetId: string }>(async (req, { termId, datasetId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId);
  return json(await getDataset(term.id, datasetId));
});
