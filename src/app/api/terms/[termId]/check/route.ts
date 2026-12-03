import { runBuildCheck } from "@/lib/build-check";
import { json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// two engine calls (25 s each at most) and one model call (20 s) in one request
export const maxDuration = 60;

type P = { termId: string };

/** The check after a build (2026-11-20; build-check.ts): `{ runId, versionId, afterBuild? }`, the head the page
 *  loaded. Answers BuildCheckResult: the suggestions that passed the hand-change gates and the engine's figures, as one
 *  Ask plan, or `{ ran: false, why }`. Erin applies the plan through POST …/versions (via "ask"). One move can be saved
 *  here by itself (runBuildCheck, canAutoMove): with `afterBuild` on the run's version 1, from the editor who built it,
 *  when the first kept suggestion moves one unlocked student to another section of the same course at the same times.
 *  It is saved as version 2 through createVersion (via "ask", audited) and named in `applied`, with no plan.
 *  `reviewOnly` reads the saved version for deterministic staff review. `localModel` opts into a browser offer; its
 *  answer is checked against a single-use offer tied to this editor and version. Browser answers require manual Apply. */
export const POST = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "editor");
  const term = await requireTermAccess(user, termId, { forWrite: true });
  const body = await readBody(req);
  return json(await runBuildCheck(user, term, body, req.headers.get("authorization") ?? "", req.signal));
});
