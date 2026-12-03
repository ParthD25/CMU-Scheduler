// Round 9 (QA A1): what advisors did in a term, from the term's audit log (every staff role reads it), so the owner
// sees advisor edits without knowing to look in History. One rule for the Dashboard's "Advisor edits today: N" and
// History's "Who: Advisors" filter (the actor-role filter is applied in the browser; GET …/audit is unchanged).
// Pure: node --test runs it with any clock.
import { endOfDayIn } from "./advisors";
import type { AuditEvent } from "./types";
import { ET } from "./time-text";

/** Actions only an advisor's own session writes (brief 4 and round 5): their views, questions, requests and edits. */
const ADVISOR_ONLY: ReadonlySet<string> = new Set([
  "advisor_view",
  "advisor_asked",
  "change_requested",
  "change_withdrawn",
  "advisor_edit",
  "advisor_edit_reverted",
]);
/** A change to the schedule an advisor can make: a direct edit, its revert, and a change applied (or undone) from Ask. */
const CHANGES: ReadonlySet<string> = new Set(["advisor_edit", "advisor_edit_reverted", "ask_change_applied", "ask_change_undone"]);
const ASK_CHANGES: ReadonlySet<string> = new Set(["ask_change_applied", "ask_change_undone"]);

export type ActorRole = "advisor" | "staff";
export type AuditWho = "all" | ActorRole;

/** Who wrote an audit event. Advisor-only actions are an advisor's. An Ask change is written the same way by staff and
 *  by an advisor: a plan applied by staff carries viaAssistant; otherwise the staff directory (`staff`, lower-case
 *  addresses) decides; with no directory on hand, an advisor's Ask apply is told by the program it names. Everything
 *  else is staff. */
export function actorRoleOf(e: Pick<AuditEvent, "action" | "actor" | "meta">, staff: ReadonlySet<string>): ActorRole {
  if (ADVISOR_ONLY.has(e.action)) return "advisor";
  if (!ASK_CHANGES.has(e.action)) return "staff";
  if (e.meta?.viaAssistant === true) return "staff";
  if (staff.size) return staff.has(e.actor.toLowerCase()) ? "staff" : "advisor";
  return typeof e.meta?.program === "string" ? "advisor" : "staff";
}

/** PR Q (review of eb7414b): whether the event a server write records is an advisor's schedule change, the ones
 *  "Advisor edits today" counts. The writer's own role decides (an access row has one role, so an advisor is never in
 *  the staff directory actorRoleOf consults); a plan applied by staff carries viaAssistant, as actorRoleOf reads it.
 *  store.ts counts these in the same transaction as the event (the term's per-day counter), so the Dashboard reads one
 *  document instead of the term's advisor changes. */
export const isAdvisorChange = (action: string, role: string | null, meta: Record<string, unknown> | undefined): boolean =>
  CHANGES.has(action) && role === "advisor" && (ADVISOR_ONLY.has(action) || meta?.viaAssistant !== true);

/** PR #142 review (Bugbot): an event a live tick brings in that MAY be one "Advisor edits today" counts (the action
 *  alone; the writer's role isn't on a client event), so the Dashboard re-reads the day's counter (one document) only
 *  then. */
export const mayBeAdvisorChange = (action: string): boolean => CHANGES.has(action);

/** History's audit list, narrowed to who wrote each event ("all" keeps every one). */
export const filterByActor = <E extends Pick<AuditEvent, "action" | "actor" | "meta">>(events: readonly E[], who: AuditWho, staff: ReadonlySet<string>): E[] =>
  who === "all" ? [...events] : events.filter((e) => actorRoleOf(e, staff) === who);

/** "2026-10-26": the day in New York (the per-day counter's document id, PR Q). */
export const dayEt = (t: number) => new Date(t).toLocaleDateString("en-CA", { timeZone: ET });

/** The instant the New York day of `now` began (midnight ET; a 23- or 25-hour day included). PR Q: the reads test's
 *  fixed noon starts from it (the counter itself is keyed by dayEt). */
export function startOfEtDay(now: number): number {
  const [y, m, d] = dayEt(now).split("-").map(Number);
  const yesterday = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  return endOfDayIn(yesterday, ET)!.getTime() + 1000; // endOfDayIn answers 23:59:59 of that day
}

/** How many schedule changes advisors made today (New York day): direct edits, reverts and Ask changes. */
export function advisorEditsToday(events: readonly Pick<AuditEvent, "action" | "actor" | "meta" | "ts">[], staff: ReadonlySet<string>, now: number = Date.now()): number {
  const today = dayEt(now);
  return events.filter((e) => CHANGES.has(e.action) && actorRoleOf(e, staff) === "advisor" && dayEt(Date.parse(e.ts)) === today).length;
}

/** The Dashboard's line: "Advisor edits today: 3". */
export const advisorEditsLine = (n: number) => `Advisor edits today: ${n.toLocaleString()}`;

/** Where the line links: History's audit log, showing advisors only. */
export const ADVISOR_AUDIT_HASH = "#audit-advisors";
export const ADVISOR_AUDIT_HREF = `/history${ADVISOR_AUDIT_HASH}`;
