import { advisorAsk } from "@/lib/advisor-store";
import { json, readBody, requireAdvisor, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// round 10 (F4): the model call has its own 20-second limit (ask-model.ts); this bounds the whole request
export const maxDuration = 30;

/** The advisor chatbot: one question, answered from the advisor's own programs in this term only (brief 4 §9).
 *  Every question and answer is audited; advisors get a lower hourly limit than staff. */
export const POST = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireAdvisor(req);
  return json(await advisorAsk(user, termId, await readBody(req), req.signal));
});
