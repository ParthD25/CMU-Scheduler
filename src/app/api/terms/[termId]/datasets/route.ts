import { json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { createDataset, listDatasets } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { termId: string };

export const GET = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId);
  return json({ datasets: await listDatasets(term.id) });
});

export const POST = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "editor");
  const term = await requireTermAccess(user, termId, { forWrite: true });
  return json(await createDataset(user, term, await readBody(req)), 201);
});
