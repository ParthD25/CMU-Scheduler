import { advisorTermLive, advisorTermView, requireAdvisorView } from "@/lib/advisor-store";
import { json, route } from "@/lib/firebaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One term as the advisor sees it: their programs' students, schedules, sections with seats, their requests, their
 *  program files. Another term: 403 with the advisor's scope. The view is audited once per advisor, term and hour.
 *  `?live=1&run=&version=&since=` (round 5): the light refetch after a live update (the schedule and what changed). */
export const GET = route<{ termId: string }>(async (req, { termId }) => {
  const user = await requireAdvisorView(req); // round 10 (A10): or the operator's read-only preview
  const q = new URL(req.url).searchParams;
  if (q.get("live") === "1") {
    const id = (k: string) => {
      const v = q.get(k);
      return v && /^[A-Za-z0-9]{1,64}$/.test(v) ? v : null;
    };
    return json(await advisorTermLive(user, termId, { run: id("run"), version: id("version"), since: id("since") }));
  }
  return json(await advisorTermView(user, termId));
});
