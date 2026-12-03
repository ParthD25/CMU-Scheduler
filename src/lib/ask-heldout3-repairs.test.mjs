// node --test src/lib/ask-heldout3-repairs.test.mjs — 2026-10-31: the browser model's misreadings found on heldout3
// (a regression set, never acceptance evidence), each repaired only when the request itself says so, and each with the
// cases where the same repair must not fire. The model outputs are the saved greedy run's
// (docs/round2/benchmark/heldout3-A-greedy.json); accept1 drove none of this.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const AA = await import("./assistant-ask.ts");
const R = await import("./ask-resolve.ts");
const P = await import("./ask-plan.ts");
const H = await import("../../scripts/webgpu-spike/heldout3.mjs");
const { catalogFromDataset } = await import("./assistant-plan.ts");

const ds = H.dataset();
const cat = catalogFromDataset(ds);
const A = H.assignments();
const U = H.unplaced();
const names = (text) => P.namesInRequest(text, ds.students);
const repair = (intents, text) => AA.repairAskIntents(intents, text, cat, A, names(text), U);
const askBack = (text) => R.askBackOf(AA.requestOf(text, cat, names(text), A, U), cat.sections);
const text = (id) => H.CASES.find((c) => c.id === id).text;

test("#447: a section the course doesn't have, said where the student goes, is asked back on every path", () => {
  assert.equal(askBack(text(447)), "95-718 has no section E. Say the section.");
  assert.equal(askBack("move Daniel Kim to section E"), "No course has a section E. Say the section.");
  // a section the course has is still read as the destination, and a lower-case word after the course is no section
  assert.equal(askBack("move Daniel Kim to DB section C"), null);
  assert.equal(AA.requestOf("move Daniel Kim to DB section C", cat, names("move Daniel Kim to DB section C"), A, U).destination?.value?.key, "95-718 C");
  assert.equal(askBack("move Daniel Kim to DB w/ the others"), null);
});

test("R6 (#417, #418): a move into a named section becomes an over-max move only when the request says so", () => {
  const r = repair([{ kind: "move", andrewId: "x00000955", course: "94-819", to: "94-819 A" }], text(417));
  assert.deepEqual(r.intents, [{ kind: "override_capacity", andrewId: "x00000955", course: "94-819", to: "94-819 A" }]);
  assert.equal(r.notes.length, 1);
  const two = repair([{ kind: "move", andrewId: "x00000952", course: "90-718", to: "90-718 B" }, { kind: "move", andrewId: "x00000953", course: "90-718", to: "90-718 B" }], text(418));
  assert.deepEqual(two.intents.map((i) => i.kind), ["override_capacity", "override_capacity"]);
  // no words for going over: unchanged; nor a move to "any section that works"
  const plain = [{ kind: "move", andrewId: "x00000955", course: "94-819", to: "94-819 A" }];
  assert.deepEqual(repair(plain, "Could Bea Lindgren go from ODI B to A?").intents, plain);
  const best = [{ kind: "move", andrewId: "x00000955", course: "94-819", to: "best_feasible" }];
  assert.deepEqual(repair(best, "put Bea Lindgren in any ODI section that works, even if it's full").intents, best);
});

test("R3c (#423): a time-conflict filter the request doesn't mention is removed; one it says stays", () => {
  const sel = (t) => repair([{ kind: "move_group", select: { course: "94-806", section: "94-806 B", flag: "conflict" }, to: "94-806 D" }], t).intents[0].select;
  assert.equal(sel(text(423)).flag, undefined);
  assert.equal(sel("move the MSEP kids with a clash in the tue/thu python section to the monday evening one").flag, "conflict");
});

test("R7 (#408): a switch into a course the request doesn't name becomes a move to the one section it names", () => {
  const r = repair([{ kind: "switch", andrewId: "x00000945", course: "94-806", to: "95-728 B" }], text(408));
  assert.deepEqual(r.intents, [{ kind: "move", andrewId: "x00000945", course: "94-806", to: "94-806 B" }]);
  // a switch whose other course the request names is left alone
  const named = [{ kind: "switch", andrewId: "x00000921", course: "90-718", to: "93-744 B" }];
  assert.deepEqual(repair(named, "switch Adaeze Obi from negotiation to health systems strategy B").intents, named);
});

test("R9 (#435): 'rather X than Y' with a move inside Y becomes a switch to X's section of that letter, never on a shared name", () => {
  const r = repair([{ kind: "move", andrewId: "x00000921", course: "90-718", to: "90-718 B" }], text(435));
  assert.deepEqual(r.intents, [{ kind: "switch", andrewId: "x00000921", course: "90-718", to: "93-744 B" }]);
  // no "rather" / "instead": unchanged
  const plain = [{ kind: "move", andrewId: "x00000921", course: "90-718", to: "90-718 B" }];
  assert.deepEqual(repair(plain, "Adaeze Obi should take health systems strategy and negotiation, put her in section B").intents, plain);
  // the other reading of a shared name is not "the other course" (heldout3 #405's reference stays a Stats move)
  const c405 = H.CASES.find((c) => c.id === 405);
  if (c405.expect.intents) assert.deepEqual(repair(c405.expect.intents, c405.text).intents, c405.expect.intents);
});

test("R8 (#439): a course the student neither holds nor needs, when the request says to add it, becomes an added requirement", () => {
  const r = repair([{ kind: "place", andrewId: "x00000908", course: "91-812", to: "91-812 B" }], text(439));
  assert.deepEqual(r.intents, [{ andrewId: "x00000908", course: "91-812", kind: "add_requirement", to: "91-812 B" }]);
  // no add words ("give her a seat" is a placement): unchanged
  const place = [{ kind: "place", andrewId: "x00000908", course: "91-812", to: "91-812 B" }];
  assert.deepEqual(repair(place, "give Yusuf Demir a seat in policy stats on tue/thu").intents, place);
  // "with no section": never turned into an add with a section, so the plan check still refuses it
  assert.deepEqual(repair(place, "add policy stats for Yusuf Demir with no section").intents, place);
  // into a section other than the one the request names: unchanged
  assert.deepEqual(repair([{ kind: "place", andrewId: "x00000908", course: "91-812", to: "91-812 A" }], text(439)).intents[0].kind, "place");
});

test("#408, #440: the prompt names each course said in words by number, and asks for one intent per named student", () => {
  const p408 = AA.staffAskPrompt(text(408), cat, U, A, "", names(text(408)));
  assert.match(p408, /"python" is 94-806/);
  const p440 = AA.staffAskPrompt(text(440), cat, U, A, "", names(text(440)));
  assert.match(p440, /one intent for each of x00000935 \(94-806\), x00000932 \(94-806\), x00000918 \(90-718\)/);
});

test("R10 (#420): a drop for every program, when the request names one program and nobody, is that program's drop", () => {
  const r = repair([{ kind: "drop_requirement", course: "94-819" }], text(420));
  assert.deepEqual(r.intents, [{ kind: "drop_requirement", course: "94-819", program: "MSRM" }]);
  assert.equal(r.notes.length, 1);
  // a word that can leave someone out: unchanged (the plan check refuses a drop wider than the request)
  const wide = [{ kind: "drop_requirement", course: "94-819" }];
  assert.deepEqual(repair(wide, "take ODI off for everyone, the MSRM ones keep it").intents, wide);
  // no program named, or a named student: unchanged
  assert.deepEqual(repair(wide, "nobody needs ODI this term, take it off").intents, wide);
  const forOne = [{ kind: "drop_requirement", course: "94-819", andrewId: "x00000951" }];
  assert.deepEqual(repair(forOne, text(420)).intents, forOne);
});

test("R3u (#424): 'still waiting' students have no section, so a section the request doesn't name leaves the selection", () => {
  const sel = (t, section = "95-718 C") => repair([{ kind: "move_group", select: { course: "95-718", section, flag: "unplaced" }, to: "best_feasible" }], t).intents[0].select;
  assert.deepEqual(sel(text(424)), { course: "95-718", flag: "unplaced" });
  // the request names the section as where they are: kept (the plan check decides)
  assert.equal(sel("everyone still waiting in DB section C, get them into a section that works").section, "95-718 C");
  // no word for still unplaced: R3 takes the flag instead, and the section stays
  assert.deepEqual(sel("move everyone in DB C to a section that works"), { course: "95-718", section: "95-718 C" });
});

test("heldout2 #327: a clash fix that names a course moves only that course's section, never the student's other course", async () => {
  const H2 = await import("../../scripts/webgpu-spike/heldout2.mjs");
  const d2 = H2.dataset();
  const out = P.expandAskIntents([{ kind: "fix_conflicts", course: "91-801" }], d2, H2.assignments(), H2.unplaced(), d2.students, "v1");
  assert.ok(out.rows.length > 0, "the 91-801 clash that can move is still fixed");
  assert.deepEqual([...new Set(out.rows.map((r) => r.course))], ["91-801"]);
  // the one whose 91-801 section can't move is skipped with the reason, not fixed through 94-842
  for (const s of out.skipped.filter((x) => x.student)) assert.match(s.reason, /no other section of 91-801 fits/);
});

test("R2 and R10 never narrow a change to a program the request says keeps what it has", () => {
  const group = [{ kind: "move_group", select: { course: "95-718", section: "95-718 C" }, to: "95-718 B" }];
  assert.equal(repair(group, "move everyone in DB C to B, the MSRM ones keep their seat").intents[0].select.program, undefined);
  assert.equal(repair(group, "move the MSRM students in DB C to B").intents[0].select.program, "MSRM");
});
