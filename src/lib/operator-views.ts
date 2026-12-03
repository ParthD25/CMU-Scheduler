// Server only (round 10; the plan's Risks 1, a mitigation of the operator reading student data). The platform operator's
// term views in the activity record: one operator.viewed_term entry per term per hour per server instance, written
// after the answer (next/server after()), so the record shows which terms the operator opened, and when, without an
// entry for every click. Best effort: a failed write is logged (type and frames only) and tried again on the next view.
// firebaseAdmin.requireTermAccess calls it for the operator only; nobody else pays anything.
import { afterAnswer } from "./after-answer";
import { actorOf } from "./audit-actor";
import { appendAuditNow } from "./audit-chain";
import { serverNow } from "./clock";
import { logError, type User } from "./firebaseAdmin";

export const OPERATOR_VIEW_WINDOW_MS = 3_600_000;
const SEEN_MAX = 5_000;
const seen = new Map<string, number>();
/** Forget this instance's views (tests). */
export const forgetOperatorViews = (): void => seen.clear();

/** Note that the operator opened `termId` (at most once an hour per term on this instance). Never throws. */
export function noteOperatorTermView(user: Pick<User, "email" | "uid" | "role" | "owner" | "coOwner" | "operator">, termId: string): void {
  const key = `${user.uid}|${termId}`;
  const now = serverNow();
  const last = seen.get(key);
  if (last !== undefined && now - last < OPERATOR_VIEW_WINDOW_MS) return;
  if (seen.size >= SEEN_MAX) seen.clear();
  seen.set(key, now);
  const actor = actorOf(user);
  afterAnswer(async () => {
    try {
      await appendAuditNow(actor, { type: "operator.viewed_term", target: { termId } });
    } catch (err) {
      seen.delete(key);
      logError(err);
    }
  });
}
