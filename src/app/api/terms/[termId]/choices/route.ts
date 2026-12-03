import { HttpError, json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { getChoices, setChoices, setSheetAnswers, syncChoices, syncSheetQuestions, undoChoices, undoSheetAnswers } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { termId: string };

/** { items, decisions, sheet }: the choices the latest Convert found and the picks made so far, with the questions about
 *  the exemptions sheet and their answers (`sheet`). */
export const GET = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId);
  return json(await getChoices(term.id));
});

/** { action: "sync", items } | { action: "set", picks, scope } | { action: "undo", itemIds } | { action: "sync_sheet",
 *  questions } | { action: "set_sheet", answers, scope } | { action: "undo_sheet", questionIds }. */
export const POST = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "editor");
  const term = await requireTermAccess(user, termId, { forWrite: true });
  const body = await readBody(req);
  switch (body.action) {
    case "sync":
      return json(await syncChoices(user, term.id, body));
    case "set":
      return json(await setChoices(user, term.id, body));
    case "undo":
      return json(await undoChoices(user, term.id, body));
    case "sync_sheet":
      return json(await syncSheetQuestions(user, term.id, body));
    case "set_sheet":
      return json(await setSheetAnswers(user, term.id, body));
    case "undo_sheet":
      return json(await undoSheetAnswers(user, term.id, body));
    default:
      throw new HttpError(400, 'action must be "sync", "set", "undo", "sync_sheet", "set_sheet" or "undo_sheet".');
  }
});
