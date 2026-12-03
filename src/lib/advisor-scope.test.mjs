// node --test src/lib/advisor-scope.test.mjs — brief 4: what an advisor may see and ask for (pure; the routes call it).
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const S = await import("./advisor-scope.ts");
const fx = await import("./advisor-fixture.mjs");

test("scopedView: only the granted program's students and rows; seats count everyone, name no one else", () => {
  const v = S.scopedView(fx.dataset(), fx.assignments(), fx.unplaced(), ["BIDA"]);
  assert.deepEqual(v.students.map((s) => s.andrewId), fx.BIDA);
  assert.deepEqual(v.programs.map((p) => p.name), ["BIDA"]);
  const text = JSON.stringify(v);
  for (const id of fx.MAM) assert.ok(!text.includes(id), id);
  assert.ok(!text.includes("93-801"), "a MAM-only course is not shown");
  assert.equal(v.sections.find((s) => s.key === "95-703 A").load, 3);
  assert.deepEqual(v.unplaced.map((u) => u[0]), ["x00000003", "x00000004"]);
  assert.deepEqual(v.missingPrograms, []);
  assert.deepEqual(S.scopedView(fx.dataset(), fx.assignments(), fx.unplaced(), ["BIDA", "GONE"]).missingPrograms, ["GONE"]);
  assert.deepEqual([...S.scopedStudentIds(fx.dataset(), ["MAM"])], fx.MAM);
});

test("changeTargets: live seats and a verdict for every section of the course", () => {
  const t = S.changeTargets(fx.dataset(), fx.assignments(), "x00000001", "95-703");
  assert.equal(t.current, "95-703 A");
  const by = Object.fromEntries(t.targets.map((x) => [x.key, x]));
  assert.equal(by["95-703 A"].verdict, "current");
  assert.equal(by["95-703 B"].verdict, "full");
  assert.equal(by["95-703 C"].verdict, "conflict");
  assert.deepEqual(by["95-703 C"].conflictsWith, ["95-891 A"]);
  assert.equal(by["95-703 C"].seatsLeft, 1);
  assert.deepEqual(S.changeTargets(fx.dataset(), fx.assignments(), "nobody", "95-703"), { current: null, courses: [], targets: [] });
});

test("checkChangeRequest: every refusal in plain words, and move / add on success", () => {
  const ds = fx.dataset();
  const check = (student, course, to) => S.checkChangeRequest(ds, fx.assignments(), fx.unplaced(), { student, course, to });
  assert.match(check("nobody", "95-703", "95-703 C").reason, /not a student/);
  assert.match(check("x00000003", "95-703", "95-703 Z").reason, /not a section/);
  assert.match(check("x00000003", "93-801", "93-801 A").reason, /not in x00000003's plan/);
  assert.match(check("x00000003", "95-703", "95-703 B").reason, /already in/);
  assert.match(check("x00000001", "95-703", "95-703 C").reason, /clashes with 95-891 A/);
  assert.match(check("x00000003", "95-703", "95-703 A").reason, /full \(3 \/ 3\); a section can't go over its max/);
  assert.match(check("x00000003", "95-703", "95-891 A").reason, /not a section of 95-703 or of an alternative/);
  assert.deepEqual(check("x00000003", "95-703", "95-703 C"), { ok: true, from: "95-703 B", toCourse: "95-703", kind: "move", load: 0, capacity: 1 });
  assert.equal(check("x00000003", "95-891", "95-891 A").kind, "add");
});

test("two requests for the last seat: once the first is applied, the same check refuses the second", () => {
  const ds = fx.dataset();
  const first = S.applyChange(fx.assignments(), fx.unplaced(), { student: "x00000003", course: "95-703", toCourse: "95-703", to: "95-703 C" });
  assert.ok(first.assignments.some((a) => a[0] === "x00000003" && a[2] === "95-703 C" && a[3] === true), "applied changes are locked");
  const second = S.checkChangeRequest(ds, first.assignments, first.unplaced, { student: "x00000004", course: "95-703", to: "95-703 C" });
  assert.equal(second.ok, false);
  assert.match(second.reason, /full \(1 \/ 1\)/);
});

test("alternatives: an applying 'course A or course B' group, minus exempt and already-held courses", () => {
  const ds = fx.dataset();
  ds.programs.push({ name: "PPM", coreCourses: ["90-707", "90-711", "95-703"], coreUnitTarget: 36, electiveUnits: 0, advisorEmails: "", directorEmails: "" });
  ds.placementGroups = [{ id: "stats", courses: ["90-707", "90-711"], programs: ["PPM"] }];
  ds.sections.push(
    { course: "90-707", section: "A", title: "Stats", units: 12, mini: "F", meetings: [{ days: "F", start: 780, end: 900 }], capacity: 5, enrolled: 0 },
    { course: "90-711", section: "A", title: "Stats II", units: 12, mini: "F", meetings: [{ days: "F", start: 960, end: 1080 }], capacity: 5, enrolled: 0 },
  );
  ds.students.push({ andrewId: "x00000201", program: "PPM" });
  const a = [...fx.assignments(), ["x00000201", "90-707", "90-707 A", false], ["x00000201", "95-703", "95-703 B", false]];
  assert.deepEqual(S.alternativeCourses(ds, ds.students.at(-1), "90-707", a), ["90-707", "90-711"]);
  const sw = S.checkChangeRequest(ds, a, [], { student: "x00000201", course: "90-707", to: "90-711 A" });
  assert.equal(sw.ok, true);
  assert.equal(sw.kind, "switch");
  const next = S.applyChange(a, [], { student: "x00000201", course: "90-707", toCourse: sw.toCourse, to: "90-711 A" });
  assert.ok(!next.assignments.some((r) => r[0] === "x00000201" && r[1] === "90-707"), "the original course is dropped");
  assert.ok(next.assignments.some((r) => r[0] === "x00000201" && r[2] === "90-711 A" && r[3]));
  // exempt from the alternative: it is not offered
  ds.exemptions = { x00000201: ["90-711"] };
  assert.deepEqual(S.alternativeCourses(ds, ds.students.at(-1), "90-707", a), ["90-707"]);
  assert.equal(S.checkChangeRequest(ds, a, [], { student: "x00000201", course: "90-707", to: "90-711 A" }).ok, false);
  // a placed-unplaced original: the unplaced row goes with the switch
  ds.exemptions = {};
  const u = S.applyChange([], [["x00000201", "90-707", "no seat"]], { student: "x00000201", course: "90-707", toCourse: "90-711", to: "90-711 A" });
  assert.deepEqual(u.unplaced, []);
});

test("describeChange: short words for lists and the audit log", () => {
  assert.equal(S.describeChange({ course: "95-703", from: "95-703 B", to: "95-703 C" }), "95-703 B → C");
  assert.equal(S.describeChange({ course: "95-891", from: null, to: "95-891 A" }), "95-891 — → A");
  assert.equal(S.describeChange({ course: "90-707", from: "90-707 A", toCourse: "90-711", to: "90-711 A" }), "90-707 A → 90-711 A");
});

// ---------- issue #114: a section sharing its room and time is full when the pair is ----------
test("issue #114: changeTargets reads a shared room as one class: full at the shared max, seats left count the pair, and the refusal names the partner", () => {
  const mw5 = [{ days: "MW", start: 1020, end: 1100 }];
  const ds = fx.dataset();
  ds.sections.push(
    { course: "95-452", section: "A", title: "Small", units: 12, mini: "F", meetings: mw5, capacity: 3, enrolled: 2, room: "HBH 1206" },
    { course: "95-752", section: "A", title: "Big", units: 12, mini: "F", meetings: mw5, capacity: 35, enrolled: 51, room: "HBH 1206" },
  );
  const unplaced = [...fx.unplaced(), ["x00000001", "95-452", "no seat"]];
  const t = S.changeTargets(ds, fx.assignments(), "x00000001", "95-452").targets.find((x) => x.key === "95-452 A");
  // pins the per-section rule: verdict "ok", seatsLeft 1 (2 < 3), and an approvable request
  assert.deepEqual([t.verdict, t.load, t.capacity, t.groupLoad, t.sharedMax, t.sharedWith, t.seatsLeft], ["full", 2, 3, 53, 38, ["95-752 A"], -15]);
  const check = S.checkChangeRequest(ds, fx.assignments(), unplaced, { student: "x00000001", course: "95-452", to: "95-452 A" });
  assert.deepEqual(check, { ok: false, reason: "95-452 A is full (53 / 38, shared with 95-752 A); a section can't go over its max." });
  // with the partner at 30 the pair has 6 seats and the own max 1: the own side binds, today's wording and numbers
  ds.sections[ds.sections.length - 1].enrolled = 30;
  const ok = S.checkChangeRequest(ds, fx.assignments(), unplaced, { student: "x00000001", course: "95-452", to: "95-452 A" });
  assert.deepEqual(ok, { ok: true, from: null, toCourse: "95-452", kind: "add", load: 2, capacity: 3 });
  // a section that shares nothing is unchanged
  const alone = S.changeTargets(ds, fx.assignments(), "x00000001", "95-703").targets.find((x) => x.key === "95-703 B");
  assert.deepEqual([alone.verdict, alone.sharedWith, alone.groupLoad, alone.sharedMax, alone.seatsLeft], ["full", [], 3, 3, 0]);
});

// Round 2 review (2026-10-31, #114): the advisor's view, their Ask and their request form read the same seat rule. The
// view counted each section's own max only (5 left), while the request form refused the section as full (its room).
test("round 2 review: an advisor's view, Ask and request form agree on a section whose room is full", async () => {
  const Q = await import("./advisor-ask.ts");
  const mw9 = [{ days: "MW", start: 540, end: 620 }];
  const sec = (course, section, o) => ({ course, section, title: course, units: 12, mini: "F", meetings: mw9, capacity: 10, enrolled: 5, ...o });
  const ds = {
    v: 1,
    sections: [
      sec("95-703", "A", { room: "HBH 1002", roomCapacity: 10 }),
      sec("95-703", "B", { enrolled: 0, room: "HBH 2001", roomCapacity: 10, meetings: [{ days: "TR", start: 540, end: 620 }] }),
      sec("90-801", "A", { room: "HBH 1002", roomCapacity: 10 }),
    ],
    students: [{ andrewId: "x00000001", program: "BIDA", name: "Test Student" }],
    programs: [{ name: "BIDA", coreCourses: ["95-703"], coreUnitTarget: 12, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    exemptions: {},
    placements: {},
  };
  const asg = [["x00000001", "95-703", "95-703 B", false]];
  const view = S.scopedView(ds, asg, [], ["BIDA"]);
  const a = view.sections.find((s) => s.key === "95-703 A");
  assert.deepEqual([a.load, a.capacity, a.seatsLeft, a.seat, a.roomShared], [5, 10, 0, { load: 10, capacity: 10, sharedWith: [], room: "HBH 1002", roomSeats: 10 }, true]);
  assert.ok(!JSON.stringify(view).includes("90-801"), "a section outside the view is counted, never named");
  const scope = { programs: ["BIDA"], termName: "Fall 2027", season: "Fall", year: 2027, allPrograms: ["BIDA"] };
  assert.equal(Q.answerFromData("how many seats are left in 95-703 A?", view, scope).answer,
    "95-703 A: 0 left this term (10 of 10 seats taken, counted with other sections in its room at the same time).");
  assert.equal(Q.answerFromData("which sections are full?", view, scope).answer,
    "1 section at or over the max:\n95-703 A: 10 / 10 seats taken (with other sections in its room) (0 left) · MW 9:00 AM–10:20 AM · mini F");
  // round 2 re-review (2026-10-31): the roster-style answers count the room too (they said "5 of 10" only)
  for (const q of ["is there any space in 95-703 A?", "how many seats are taken in 95-703 A?"]) {
    assert.equal(Q.answerFromData(q, view, scope).answer,
      "95-703 A (MW 9:00 AM–10:20 AM): 0 of your students. 5 of 10 seats taken in all (5 from outside your programs, not listed here). It is counted with other sections in its room: 10 of 10 seats taken together (0 left).", q);
  }
  const t = S.changeTargets(ds, asg, "x00000001", "95-703").targets.find((x) => x.key === "95-703 A");
  assert.deepEqual([t.verdict, t.seatsLeft, t.groupLoad, t.sharedMax], ["full", 0, 10, 10]);
  // a room-mate the view shows is named
  const both = S.scopedView({ ...ds, programs: [{ ...ds.programs[0], coreCourses: ["95-703", "90-801"] }] }, asg, [], ["BIDA"]);
  assert.deepEqual(both.sections.find((s) => s.key === "95-703 A").seat.sharedWith, ["90-801 A"]);
});
