// Client. Applying an Ask plan (round 8; extracted 2026-11-20 so the check after a build applies its suggestions the
// same way): the rows that drop a requirement are confirmed first, then ONE batch version is saved via "ask" with the
// plan record (id, request, intents), so the server re-expands the plan on its base version (store.ts createVersion,
// checkAskPlan) and re-runs every gate. A Master-sheet placement moved, a section past its max or a room past its
// seats is confirmed from the server's own answer (api.ts withConfirms). The Class calendar and the Students page then
// light the sections the plan touched (markChanged). null: the person said no, nothing was saved.
import { CONFIRM_TITLE, createVersion, withCitations, withConfirms } from "./api";
import type { AskPlan, AskPlanRow } from "./ask-plan";
import { cutWhole } from "./choices";
import { markChanged } from "./live-text";
import type { CreateVersionBody, Run, VersionData } from "./types";

export type AskConfirm = (o: { title: string; body: string; confirmLabel: string; danger?: boolean }) => Promise<boolean>;

export async function applyAskPlan({
  termId,
  runId,
  plan,
  rows,
  request,
  confirm,
}: {
  termId: string;
  runId: string;
  plan: AskPlan;
  /** the ticked rows, whole and in the plan's order */
  rows: readonly AskPlanRow[];
  /** what the version records as the request (cut to 300 characters) */
  request: string;
  confirm: AskConfirm;
}): Promise<(VersionData & { run: Run }) | null> {
  // round 2 review (2026-10-31, policy G): the rows that drop a requirement are confirmed here; going over a max is
  // confirmed from the server's own refusal below, which names each section the TICKED rows push past its max (the
  // plan's red flags assume every row is applied, so they go stale once a row is unticked)
  const drops = rows.filter((r) => r.red && r.kind === "drop").length;
  if (drops) {
    const ok = await confirm({
      title: "Apply the rows in red too?",
      body: `${drops} student${drops === 1 ? "" : "s"} lose${drops === 1 ? "s" : ""} the course requirement.\nUntick them first if you don't mean that.`,
      confirmLabel: `Apply ${rows.length}`,
      danger: true,
    });
    if (!ok) return null;
  }
  const body = {
    kind: "batch",
    baseVersionId: plan.baseVersionId,
    // round 8: cut before a character, never inside an emoji (store.ts withoutCutHalf keeps an older tab's cut)
    reason: cutWhole(`Ask: ${request}`, 300),
    actions: rows.flatMap((r) => r.actions),
    // round 8: the version records that Ask applied this plan (its id, the request, the intents): undo later
    via: "ask",
    plan: { id: plan.id, request: cutWhole(request, 300), intents: plan.intents },
    // round 6 §3.1: the rows the plan was computed from go with the change to the activity record
    ...withCitations({ citations: rows.flatMap((r) => r.citations) }),
  } satisfies CreateVersionBody;
  // 2026-11-09: a Master-sheet placement the plan moves is confirmed the same way, from the server's own answer
  // ("master_lock", naming each student and section). 2026-11-20: so is a room the ticked rows fill past its
  // seats ("over_room", naming the room and its numbers), under its own title
  const res = await withConfirms(
    (confirms) => createVersion(termId, runId, { ...body, ...confirms }),
    (code, message) => confirm({ title: CONFIRM_TITLE[code], body: message, confirmLabel: `Apply ${rows.length}`, danger: true }),
  );
  if (!res) return null;
  markChanged(rows.map((r) => ({ student: r.student, course: r.course, toCourse: r.kind === "switch" ? (r.to?.split(" ")[0] ?? null) : null, from: r.from, to: r.to })));
  return res;
}
