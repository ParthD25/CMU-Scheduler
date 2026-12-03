import { askApplyOpts } from "@/lib/edits";
import { json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { createVersion, listVersions, wellCut } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { termId: string; runId: string };

/** `?after=<version number>`: only the newer versions. */
export const GET = route<P>(async (req, { termId, runId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId);
  const after = new URL(req.url).searchParams.get("after");
  // Ignore a stale or non-numeric `after` (a leftover query used to 400 in the console).
  const afterNum = after && /^\d{1,6}$/.test(after) ? Number(after) : null;
  return json({ versions: await listVersions(term.id, runId, afterNum) });
});

/** move | drop | lock | unlock | restore | undo | batch; 409 when baseVersionId is not the run's head. A batch from
 *  the Ask drawer (`via: "ask"`, round 8) carries the plan it applied, and the version records it (edits.askApplyOpts). */
export const POST = route<P>(async (req, { termId, runId }) => {
  const user = await requireRole(req, "editor");
  const term = await requireTermAccess(user, termId, { forWrite: true });
  // round 7: Ask's reason and plan, cut by the page at 300 UTF-16 units, its cited rows at 200: a lone half they end in
  // goes; any other lone half of a surrogate pair (a raw 500 in a short text) is refused in words (store.ts wellCut)
  const body = wellCut(await readBody(req));
  return json(await createVersion(user, term, runId, body, askApplyOpts(body)), 201);
});
