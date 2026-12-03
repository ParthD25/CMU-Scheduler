// node --test src/lib/advisor-activity.test.mjs — round 9 (QA A1): advisor edits on the Dashboard and the advisor-only
// filter on History's audit log, from the term's audit log. Synthetic addresses only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { actorRoleOf, filterByActor, advisorEditsToday, advisorEditsLine, isAdvisorChange, ADVISOR_AUDIT_HREF } = await import("./advisor-activity.ts");

const STAFF = new Set(["office@school.edu", "lead@school.edu"]);
const ev = (action, actor, ts, meta = {}) => ({ id: `${action}-${actor}-${ts}`, action, actor, ts, meta });
// Oct 26 2026, 4:44 PM ET = 20:44 UTC; 11:30 PM ET on Oct 25 is already Oct 26 in UTC
const NOW = Date.parse("2026-10-26T20:44:00Z");
const events = [
  ev("advisor_edit", "adv.one@school.edu", "2026-10-26T14:00:00Z", { program: "MSPPM" }),
  ev("advisor_edit_reverted", "adv.one@school.edu", "2026-10-26T15:00:00Z"),
  ev("ask_change_applied", "adv.two@school.edu", "2026-10-26T16:00:00Z", { program: "MSISPM" }),
  ev("ask_change_applied", "office@school.edu", "2026-10-26T16:30:00Z", { viaAssistant: true, actions: 3 }),
  ev("ask_change_undone", "lead@school.edu", "2026-10-26T17:00:00Z"),
  ev("advisor_edit", "adv.one@school.edu", "2026-10-26T03:30:00Z"), // Oct 25, 11:30 PM ET: yesterday
  ev("advisor_view", "adv.two@school.edu", "2026-10-26T18:00:00Z"),
  ev("move", "office@school.edu", "2026-10-26T19:00:00Z"),
];

test("actorRoleOf: advisor-only actions, staff Ask plans, the directory, and the fallback without one", () => {
  assert.equal(actorRoleOf(events[0], STAFF), "advisor");
  assert.equal(actorRoleOf(events[6], STAFF), "advisor", "a view is an advisor's");
  assert.equal(actorRoleOf(events[7], STAFF), "staff");
  assert.equal(actorRoleOf(events[2], STAFF), "advisor", "not in the staff directory");
  assert.equal(actorRoleOf(events[3], STAFF), "staff", "a staff Ask plan");
  assert.equal(actorRoleOf(events[4], STAFF), "staff", "a staff Ask undo, in the directory");
  assert.equal(actorRoleOf({ ...events[4], actor: "LEAD@school.edu" }, STAFF), "staff", "case does not matter");
  // no directory on hand: an advisor's Ask apply names its program, a staff undo does not
  assert.equal(actorRoleOf(events[2], new Set()), "advisor");
  assert.equal(actorRoleOf(events[4], new Set()), "staff");
});

test("advisorEditsToday: edits, reverts and Ask changes by advisors, today in New York only", () => {
  assert.equal(advisorEditsToday(events, STAFF, NOW), 3);
  assert.equal(advisorEditsToday(events, STAFF, Date.parse("2026-10-26T03:59:00Z")), 1, "11:59 PM ET Oct 25: only that one");
  assert.equal(advisorEditsToday([], STAFF, NOW), 0);
  assert.equal(advisorEditsLine(3), "Advisor edits today: 3");
});

test("isAdvisorChange (the server's per-day counter, PR Q): the same events advisorEditsToday counts, told by the writer's role", () => {
  // the writer's role as the server knows it: an advisor's address is never in the staff directory
  const roleOf = (e) => (STAFF.has(e.actor) ? "admin" : e.actor.startsWith("adv.") ? "advisor" : "editor");
  const counted = events.filter((e) => isAdvisorChange(e.action, roleOf(e), e.meta));
  const today = events.filter((e) => advisorEditsToday([e], STAFF, Date.parse(e.ts)) === 1);
  assert.deepEqual(counted.map((e) => e.id), today.map((e) => e.id));
  assert.equal(counted.length, 4, "three today and yesterday's");
  assert.equal(isAdvisorChange("ask_change_applied", "advisor", { viaAssistant: true }), false, "a plan applied as a batch reads as staff's, as actorRoleOf says");
  assert.equal(isAdvisorChange("advisor_edit", "advisor", { viaAssistant: true }), true, "an advisor-only action is an advisor's");
  assert.equal(isAdvisorChange("advisor_view", "advisor", {}), false, "a view is not a change");
  assert.equal(isAdvisorChange("ask_change_applied", "admin", { program: "BIDA" }), false, "staff never count");
});

test("filterByActor: Who › Advisors and Who › Staff split the list, Everyone keeps it", () => {
  assert.equal(filterByActor(events, "all", STAFF).length, events.length);
  assert.deepEqual(filterByActor(events, "advisor", STAFF).map((e) => e.action), ["advisor_edit", "advisor_edit_reverted", "ask_change_applied", "advisor_edit", "advisor_view"]);
  assert.deepEqual(filterByActor(events, "staff", STAFF).map((e) => e.action), ["ask_change_applied", "ask_change_undone", "move"]);
});

test("the Dashboard links the line to History's advisor filter; the requests counter says what it counts", () => {
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const dashboard = read("../app/(app)/page.tsx");
  assert.match(dashboard, /settled\(events\)\?\.advisorEditsToday/, "PR Q: the server's count of the day, not the events");
  assert.match(dashboard, /href=\{ADVISOR_AUDIT_HREF\}/);
  assert.equal(ADVISOR_AUDIT_HREF, "/history#audit-advisors");
  const history = read("../app/(app)/history/page.tsx");
  assert.match(history, /filterByActor\(/);
  assert.match(history, /ADVISOR_AUDIT_HASH/);
  const card = read("../components/ChangeRequestsCard.tsx");
  assert.match(card, /Advisor requests waiting/);
  assert.doesNotMatch(card, />\s*Advisor changes\s*</, "not read as 'no advisor activity'");
});
