import { staffAskUndo } from "@/lib/edits";
import { json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { wellCut } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Undo an Ask change (201): `{ versionId, confirmOverCapacity?, confirmOverRoom? }` (2026-11-20: the rooms the undo's
 *  "over_room" question named). An Ask plan of the head run is undone later by any
 *  editor, row by row (round 8: the rows still as the plan left them go back as one version, rows changed since are
 *  named and left); an older single-change Ask version is reverted as in round 5. Audited ask_change_undone. History's
 *  Undo/Restore still covers everything else. */
export const POST = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireRole(req, "editor");
  const term = await requireTermAccess(user, termId, { edit: true });
  // round 7: its cited rows, cut by the page at 200 UTF-16 units, and any other text (store.ts wellCut)
  return json(await staffAskUndo(user, term, wellCut(await readBody(req))), 201);
});
