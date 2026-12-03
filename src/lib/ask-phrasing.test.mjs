// node --test src/lib/ask-phrasing.test.mjs — round 2 integrated review (2026-10-31), the Ask phrasing findings 1-8
// through the REAL route on the in-memory Firestore, on both model paths (the API model is a loopback stand-in, the
// browser model's answer is sent back as localAnswer): no network. Synthetic data only (the heldout3 world, made-up
// names); exact students, courses and sections. The last part is a table of paraphrases written for this file (none
// copied from a held-out set), read by the shared reader (ask-resolve.ts) alone.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "node:http";
import { z } from "zod";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { seedModelKey } = await import("./secrets-fixture.mjs");
const H = await import("../../scripts/webgpu-spike/heldout3.mjs");
const RF = await import("./ask-round2-fixture.mjs");
const R = await import("./ask-resolve.ts");
const P = await import("./ask-plan.ts");
const S = await import("./assistant-scope.ts");
const { catalogFromDataset } = await import("./assistant-plan.ts");
const route = await import(new URL("../app/api/assistant/ask/route.ts", import.meta.url).href);
// 2026-11-20 (ask-privacy.ts): the API model reads students as tokens and answers with them; the browser model reads the
// raw prompt. So the API side's canned reply names its students by token (asModelReply), the browser's by Andrew ID
const { asModelReply, fixedTokensOn } = await import("./ask-test-tokens.mjs");
const ROSTER = H.dataset().students;

const model = { calls: 0, reply: "" };
const server = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    model.calls++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: model.reply }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => server.close());

/** The heldout3 world, with these sections' max raised so a whole group fits ("90-718 C": 30). */
const world = (roomy = {}) => {
  const w = { dataset: H.dataset(), assignments: H.assignments(), unplaced: H.unplaced() };
  w.dataset.sections = w.dataset.sections.map((s) => (`${s.course} ${s.section}` in roomy ? { ...s, capacity: roomy[`${s.course} ${s.section}`] } : s));
  return w;
};
let env;
function fresh({ w = world(), api = false } = {}) {
  env = installTestFirestore();
  fixedTokensOn();
  fx.seedWorld(env);
  RF.seedRun(env, w);
  forgetNoAccess(fx.ERIN);
  if (api) {
    seedModelKey(env);
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  } else delete process.env.ANTHROPIC_BASE_URL;
  model.calls = 0;
  model.reply = "";
}
const post = async (body) => {
  env.db.unseed(`ask_rate/${fx.ERIN}`);
  const r = await fx.call(route, "POST", { email: fx.ERIN, body: { termId: "t1", runId: "r1", versionId: "v1", ...body } }, env);
  assert.equal(r.status, 200, r.text);
  return r.json;
};
async function local(request, text) {
  const first = await post({ request, localModel: true });
  if (!first.localModel) return { offer: null, final: first };
  return { offer: first.localModel, final: await post({ request, localModel: true, localAnswer: { text, promptHash: first.localModel.promptHash } }) };
}
const api = async (request, reply) => {
  model.reply = asModelReply(reply, ROSTER);
  return post({ request });
};
/** The same request on both paths, each in a fresh world: [API reply, browser-model reply]. */
async function both(request, reply, w = () => world()) {
  fresh({ w: w(), api: true });
  const a = await api(request, reply);
  fresh({ w: w() });
  return [a, (await local(request, reply)).final];
}
const rows = (out) => (out.plan?.rows ?? []).map((r) => [r.kind, r.student, r.course, r.from, r.to]);
const fits = (schema, body) => z.fromJSONSchema(schema).safeParse(body).success;
const intents = (...xs) => JSON.stringify({ intents: xs });
const moves = (course, from, to, ids) => ids.map((id) => ["move", id, course, `${course} ${from}`, `${course} ${to}`]);
const reader = () => {
  const catalog = catalogFromDataset(H.dataset());
  return (q) => R.resolveAskRequest(q, { catalog, people: H.dataset().students, rows: [...H.assignments(), ...H.unplaced()] });
};

// ---------- 1: "besides", "with the exception of", "X excepted", "barring", "save" ----------

test("integrated 1: an exclusion said as besides / with the exception of / excepted / barring / save leaves MPPA out on both paths", async () => {
  const read = reader();
  const roomy = () => world({ "90-718 C": 30 });
  const group = intents({ kind: "move_group", select: { course: "90-718", section: "90-718 B" }, to: "90-718 C" });
  const right = intents({ kind: "move_group", select: { course: "90-718", section: "90-718 B", exceptPrograms: ["MPPA"] }, to: "90-718 C" });
  const onlyMppa = intents({ kind: "move_group", select: { course: "90-718", section: "90-718 B", program: "MPPA" }, to: "90-718 C" });
  const rest = moves("90-718", "B", "C", ["x00000924", "x00000956", "x00000957", "x00000958"]);
  for (const q of [
    "move everyone in Negot B to Negot C besides MPPA",
    "move everyone in Negot B to Negot C with the exception of MPPA",
    "move Negot B to Negot C, MPPA excepted",
    "move everyone in Negot B to Negot C barring MPPA",
    "move all of Negot B to Negot C save MPPA",
  ]) {
    const r = read(q);
    assert.deepEqual([r.programs.included, r.programs.excluded, r.negation, r.unreadNegation], [[], ["MPPA"], true, null], q);
    // the browser model: R2 never adds MPPA, and a correct exceptPrograms reading is kept as it is
    fresh({ w: roomy() });
    const l = await local(q, group);
    assert.deepEqual(rows(l.final), rest, q);
    assert.deepEqual(l.final.plan.intents[0].select, { course: "90-718", section: "90-718 B", exceptPrograms: ["MPPA"] }, q);
    fresh({ w: roomy() });
    assert.deepEqual(rows((await local(q, right)).final), rest, `${q} (exceptPrograms)`);
    // 2026-11-09 (one Ask path): Claude's reading goes through the same repairs as the backup's, so the same reply plans the same rows; this test used to expect a refusal for Claude
    fresh({ w: roomy(), api: true });
    const a = await api(q, onlyMppa);
    fresh({ w: roomy() });
    assert.deepEqual(rows(a), rows((await local(q, onlyMppa)).final), q);
    assert.deepEqual(rows(a), rest, q);
  }
});

// ---------- 2: a one-word name after "except" / "but not" ----------

test("integrated 2: 'except Shevchenko', 'except Oksana', ', but not Shevchenko' leave her out; 'except Nakamura' asks which", async () => {
  const roomy = () => world({ "95-728 C": 30 });
  const group = intents({ kind: "move_group", select: { course: "95-728", section: "95-728 B" }, to: "95-728 C" });
  const read = reader();
  for (const q of ["move everyone in ML B to ML C except Shevchenko", "move everyone in ML B to ML C except Oksana", "move everyone in ML B to ML C, but not Shevchenko"]) {
    assert.deepEqual(read(q).students.excluded, ["x00000938"], q);
    const [a, l] = await both(q, group, roomy);
    // 2026-11-09 (one Ask path): Claude's reading goes through the same repairs as the backup's, so the same reply plans the same rows; this test used to expect a refusal for Claude
    assert.deepEqual(rows(a), rows(l), q);
    assert.equal(l.plan.rows.length, 11, q);
    assert.ok(!rows(l).some((x) => x[1] === "x00000938"), q);
    assert.deepEqual(l.plan.intents[0].select.exceptIds, ["x00000938"], q);
  }
  const twin = '"Nakamura" could be Ren Nakamura (x00000903), Aiko Nakamura (x00000944). Say the full name or the Andrew ID.';
  fresh({ w: roomy(), api: true });
  const a = await api("move everyone in ML B to ML C except Nakamura", group);
  assert.deepEqual([a.plan, a.answer, model.calls], [null, twin, 0], "asked before any model");
  // and the plan check asks the same on every path (a typed group form or a follow-up too)
  const r = read("move everyone in ML B to ML C except Nakamura");
  assert.equal(R.planViolation(r, [], [{ kind: "move", student: "x00000903", program: "MSBA", course: "95-728", from: "95-728 B", to: "95-728 C" }]), twin);
});

// ---------- 3: a course the request says not to touch ----------

test("integrated 3: a negated course or source section is excluded, never the requested scope; the other side of the clash still plans", async () => {
  const read = reader();
  const odi = read("fix the clashes but don't touch anyone's ODI");
  assert.deepEqual([R.courseScope(odi), odi.excludedCourses], [[], ["94-819"]]);
  const outOfB = read("fix the Negot clash without moving anyone out of Negot B");
  assert.deepEqual([R.courseScope(outOfB), outOfB.excludedCourses, outOfB.source.excludedSections], [["90-718"], [], ["90-718 B"]]);
  const noOdi = "The request says not to change 94-819 (ODI), but the plan changes it for x00000913. Ask again, or name the course to change.";
  for (const [q, reply, want] of [
    ["fix the clashes but don't touch anyone's ODI", intents({ kind: "fix_conflicts", program: "MPPA" }), noOdi],
    ["fix the clashes but don't touch anyone's ODI", intents({ kind: "fix_conflicts" }), noOdi],
    ["fix Ingrid Halvorsen's clash, but keep her ODI where it is", intents({ kind: "fix_conflicts", andrewId: "x00000913" }), noOdi],
    ["fix Ingrid Halvorsen's clash without changing her ODI section", intents({ kind: "fix_conflicts", andrewId: "x00000913" }), noOdi],
    ["fix Daniel Kim's clash by moving his DB, not his Negot", intents({ kind: "fix_conflicts", andrewId: "x00000924" }), "The request says not to change 90-718 (Negot), but the plan changes it for x00000924. Ask again, or name the course to change."],
    ["fix the Negot clash without moving anyone out of Negot B", intents({ kind: "fix_conflicts", course: "90-718" }), "The request says not to move anyone out of 90-718 B, but the plan moves x00000924 out of it."],
  ]) {
    const [a, l] = await both(q, reply);
    assert.deepEqual([a.plan, a.answer], [null, want], `API ${q} <= ${reply}`);
    assert.deepEqual([l.plan, l.answer], [null, want], `local ${q} <= ${reply}`);
  }
  // "move her Stats, not her ODI": the ODI move is refused on both paths (before the plan check: the course the model chose isn't one the request names)
  const [a, l] = await both("move Ingrid Halvorsen's Stats, not her ODI, to fix her clash", intents({ kind: "move", andrewId: "x00000913", course: "94-819", to: "94-819 C" }));
  assert.deepEqual([a.plan, l.plan], [null, null]);
  assert.ok(read("move Ingrid Halvorsen's Stats, not her ODI, to fix her clash").excludedCourses.includes("94-819"));
  // the DB side of Daniel Kim's clash is what the request asks for
  const [db, dbl] = await both("fix Daniel Kim's clash by moving his DB, not his Negot", intents({ kind: "fix_conflicts", andrewId: "x00000924", course: "95-718" }));
  assert.deepEqual(rows(db), [["move", "x00000924", "95-718", "95-718 B", "95-718 C"]]);
  assert.deepEqual(rows(dbl), [["move", "x00000924", "95-718", "95-718 B", "95-718 C"]]);
});

// ---------- 4: no section named: never the model's pick ----------

test("integrated 4: with no section named, a model-picked section is refused on both paths; best_feasible plans", async () => {
  const toD = intents({ kind: "move", andrewId: "x00000936", course: "94-806", to: "94-806 D" });
  const toC = intents({ kind: "place", andrewId: "x00000918", course: "90-718", to: "90-718 C" });
  const works = (to) => `The request asks for a section that works, but the plan picked ${to}, which the request doesn't name. Ask again, or name the section.`;
  for (const [q, reply, want] of [
    ["move Mei Tanaka to another DFP section", toD, works("94-806 D")],
    ["move Mei Tanaka to some other DFP section", toD, works("94-806 D")],
    ["move Mei Tanaka out of DFP B, I don't care where", toD, works("94-806 D")],
    ["get Mei Tanaka out of DFP B", toD, `The request doesn't name the section, but the plan picked 94-806 D. Ask again with the section, or say "a section that works" and Ask picks the best one.`],
    ["put Sean Doyle in Negot wherever it fits", toC, works("90-718 C")],
    ["Sean Doyle needs a Negot seat, doesn't matter which", toC, works("90-718 C")],
  ]) {
    const [a, l] = await both(q, reply);
    assert.deepEqual([a.plan, a.answer], [null, want], `API ${q}`);
    assert.deepEqual([l.plan, l.answer], [null, want], `local ${q}`);
  }
  // the browser model's schema offers no section the request doesn't name
  fresh();
  const offer = (await local("get Mei Tanaka out of DFP B", toD)).offer;
  assert.equal(fits(offer.schema, JSON.parse(toD)), false);
  assert.equal(fits(offer.schema, { intents: [{ kind: "move", andrewId: "x00000936", course: "94-806", to: "best_feasible" }] }), true);
  // the server's pick: Mei Tanaka (DFP B, TR 8:30) goes to the best open DFP section
  const [a, l] = await both("move Mei Tanaka to another DFP section", intents({ kind: "move", andrewId: "x00000936", course: "94-806", to: "best_feasible" }));
  assert.deepEqual(rows(a), rows(l));
  assert.equal(rows(a).length, 1);
  assert.deepEqual(rows(a)[0].slice(0, 4), ["move", "x00000936", "94-806", "94-806 B"]);
});

// ---------- 5: a destination said as a time ----------

test("integrated 5: 'put him on Monday night' and 'the 6:30 section' are 94-806 D; the Friday section is refused", async () => {
  const read = reader();
  for (const q of ["take Will Brennan out of Tuesday DFP and put him on Monday night", "move Will Brennan's DFP to the 6:30 section", "move Will Brennan's DFP to the 6:30pm section"]) {
    assert.deepEqual(read(q).destination?.value, { kind: "section", key: "94-806 D" }, q);
    const [a, l] = await both(q, intents({ kind: "move", andrewId: "x00000935", course: "94-806", to: "94-806 C" }));
    // either model's reading is brought back to the section the request names, and says so (2026-11-09 (one Ask path): Claude's reading goes through the same repairs as the backup's, so the same reply plans the same rows; this test used to expect a refusal for Claude)
    assert.deepEqual(rows(l), [["move", "x00000935", "94-806", "94-806 B", "94-806 D"]], q);
    assert.deepEqual([rows(a), a.plan.notes], [rows(l), l.plan.notes], q);
  }
  assert.deepEqual(read("take Will Brennan out of Tuesday DFP and put him on Monday night").source.sections, ["94-806 B"]);
  // clock times: the start minute (1-7 without am/pm read as pm); a course code is never a time
  const at = (q) => S.whenSaid(q).map((w) => [w.text, w.days, w.part]);
  assert.deepEqual(at("move him to the 9am section"), [["9am", "", [540, 541]]]);
  assert.deepEqual(at("move him to the 6:30 pm one"), [["6:30 pm", "", [1110, 1111]]]);
  assert.deepEqual(at("move him to Monday at 6:30pm"), [["Monday at 6:30pm", "M", [1110, 1111]]]);
  assert.deepEqual(at("move him to 94-806 D"), []);
  // "on" without a put verb keeps its side ("from DFP B on Tuesday")
  assert.deepEqual(S.sidesOf("move him from DFP B on Tuesday").map((s) => s.side), ["neutral", "source"]);
});

// ---------- 6: more ways of saying "leave unscheduled" ----------

test("integrated 6: 'without a Negot section', 'leave DFP unplaced', 'don't put her anywhere yet', 'don't give him a Negot section yet'", async () => {
  const read = reader();
  const place = intents({ kind: "place", andrewId: "x00000918", course: "90-718", to: "90-718 C" });
  const noSection = "The request says to leave 90-718 without a section, but the plan puts x00000918 in 90-718 C.";
  for (const q of ["leave Sean Doyle without a Negot section", "don't give Sean Doyle a Negot section yet"]) {
    const r = read(q);
    assert.deepEqual([r.destination?.value, r.unreadNegation], [{ kind: "leave_unscheduled" }, null], q);
    const [a, l] = await both(q, place);
    assert.deepEqual([a.plan, a.answer, l.plan, l.answer], [null, noSection, null, noSection], q);
  }
  // a move out of a section with no section after it: no action says it, so it is asked about before any model
  const cant = "A plan can't take a student out of a section and leave the course without one: a move always ends in a section. Say the section to move to.";
  for (const q of ["take Mei Tanaka out of her DFP section but don't put her anywhere yet", "unassign Mei Tanaka from DFP B and leave DFP unplaced"]) {
    fresh({ api: true });
    const a = await api(q, intents({ kind: "move", andrewId: "x00000936", course: "94-806", to: "94-806 D" }));
    assert.deepEqual([a.plan, a.answer, model.calls], [null, cant, 0], q);
  }
  // "without changing her ODI section" is no "no section"
  assert.equal(read("fix Ingrid Halvorsen's clash without changing her ODI section").destination, null);
});

// ---------- 7: read-only questions without a "?" ----------

test("integrated 7: would / should openers, 'is there any way', 'check whether', 'let me know', ', right', 'don't change anything' never plan", async () => {
  const move = intents({ kind: "move", andrewId: "x00000924", course: "90-718", to: "90-718 C" });
  for (const q of [
    "should we move Daniel Kim to Negot C",
    "would moving Daniel Kim to Negot C break anything",
    "I wonder whether Daniel Kim could move to Negot C",
    "check whether moving Daniel Kim to Negot C causes a clash",
    "Daniel Kim moved to Negot C, right",
    "let me know whether Daniel Kim fits in Negot C",
    "don't change anything, just tell me if Daniel Kim fits in Negot C",
    "without changing anything, check Daniel Kim against Negot C",
    "is there any way to move Daniel Kim to Negot C",
    "don't change anything but move Daniel Kim to Negot C",
  ]) {
    assert.equal(R.isQuestion(q), true, q);
    fresh({ api: true });
    const a = await api(q, move);
    assert.equal(a.plan, null, q);
    fresh();
    assert.equal((await local(q, move)).final.plan, null, `local ${q}`);
  }
  // a polite command is still a change
  assert.equal(R.isQuestion("would you move Daniel Kim to Negot C"), false);
  fresh({ api: true });
  assert.deepEqual(rows(await api("would you move Daniel Kim to Negot C", move)), [["move", "x00000924", "90-718", "90-718 B", "90-718 C"]]);
});

// ---------- 8: follow-ups are checked against the previous plan ----------

test("integrated 8: follow-up refinements are checked against what the previous plan did", async () => {
  const roomy = () => world({ "90-718 C": 30 });
  const group = [{ kind: "move_group", select: { course: "90-718", section: "90-718 B" }, to: "90-718 C" }];
  const two = [{ kind: "move", andrewId: "x00000924", course: "90-718", to: "90-718 C" }, { kind: "move", andrewId: "x00000913", course: "90-718", to: "90-718 C" }];
  const all = ["x00000911", "x00000912", "x00000913", "x00000924", "x00000956", "x00000957", "x00000958"];
  const but = (...ids) => moves("90-718", "B", "C", all.filter((x) => !ids.includes(x)));
  for (const [prev, q, want] of [
    [group, "not Daniel Kim", but("x00000924")],
    [group, "skip Daniel Kim", but("x00000924")],
    [group, "without Clara Whitfield", but("x00000911")],
    [group, "only the MPPA ones", moves("90-718", "B", "C", ["x00000911", "x00000912", "x00000913"])],
    [group, "yes", but()],
    [two, "only the MHI ones", moves("90-718", "B", "C", ["x00000924"])],
    [two, "not Ingrid Halvorsen", moves("90-718", "B", "C", ["x00000924"])],
  ]) {
    fresh({ w: roomy() });
    const out = await post({ request: q, plan: { intents: prev } });
    assert.deepEqual(rows(out), want, `${q}: ${out.answer}`);
  }
  // a follow-up never adds a change the previous plan didn't have
  const before = { rows: [{ kind: "move", student: "x00000924", program: "MHI", course: "90-718", from: "90-718 B", to: "90-718 C" }], skipped: [] };
  const extra = { kind: "move", student: "x00000913", program: "MPPA", course: "90-718", from: "90-718 B", to: "90-718 C" };
  assert.equal(R.followUpViolation(reader()("yes"), before, [...before.rows, extra]), "The follow-up changes x00000913 in 90-718, which the previous plan didn't. Ask again with the whole change.");
  // refineIntents' "only" drops a single-student change of another program
  assert.deepEqual(P.refineIntents(two, "only the MHI ones", ["MHI", "MPPA"], H.dataset().students), [two[0]]);
});

// ---------- paraphrases written for this file, read by the shared reader ----------

test("paraphrases: exclusions, names, negated courses, open and timed destinations, no section, questions", () => {
  const read = reader();
  // a program left out
  for (const q of [
    "shift everyone from Negot B into Negot C barring MPPA",
    "Negot B over to Negot C for all save MPPA",
    "move every Negot B student to Negot C excepting MPPA",
    "move Negot B into Negot C, everyone besides MPPA",
    "with MPPA excepted, move Negot B to Negot C",
    "move Negot B to Negot C, not including MPPA",
    "move everybody in Negot B to Negot C with the exception of the MPPA students",
  ]) {
    const r = read(q);
    assert.deepEqual([r.programs.included, r.programs.excluded, r.unreadNegation], [[], ["MPPA"], null], q);
  }
  // one name word left out; a shared surname is ambiguous
  for (const q of ["move all of ML B to ML C other than Shevchenko", "shift ML B to ML C but leave out Oksana", "move ML B to ML C, skipping Shevchenko", "everyone in ML B to ML C barring Shevchenko", "move ML B to ML C though not Shevchenko"]) {
    assert.deepEqual(read(q).students.excluded, ["x00000938"], q);
  }
  const twin = read("move ML B to ML C besides Nakamura");
  assert.deepEqual(twin.students.excluded, []);
  assert.deepEqual(twin.persons.map((p) => [p.text, p.resolution.kind === "ambiguous" && p.resolution.candidates.map((c) => c.andrewId)]), [["Nakamura", ["x00000903", "x00000944"]]]);
  // a course or a section said not to change
  for (const [q, courses, sections] of [
    ["fix Ingrid Halvorsen's clash but leave her ODI alone", ["94-819"], []],
    ["resolve the clashes without touching ODI", ["94-819"], []],
    ["sort out Daniel Kim's clash, never move his Negot", ["90-718"], []],
    ["fix Daniel Kim's clash by changing his DB and not his Negot", ["90-718"], []],
    ["fix the Negot clash but don't move anybody out of Negot B", [], ["90-718 B"]],
    ["move Will Brennan to Monday night DFP, not the friday section", [], ["94-806 C"]],
  ]) {
    const r = read(q);
    assert.deepEqual([r.excludedCourses, r.source.excludedSections], [courses, sections], q);
    assert.ok(!R.courseScope(r).some((c) => courses.includes(c)), q);
  }
  // the people the exclusion is about keep their course in the request ("the MHI ones in Negot B" stay; the rest move)
  const keep = read("move all Negot B students to Negot C but leave the MHI ones in Negot B where they are");
  assert.deepEqual([keep.programs.excluded, keep.excludedCourses, keep.source.excludedSections, R.courseScope(keep)], [["MHI"], [], [], ["90-718"]]);
  // "a section that works", in other words
  for (const q of ["move Mei Tanaka to a different DFP section", "Sean Doyle can go in any Negot section", "it doesn't matter which Negot section Sean Doyle gets", "place Sean Doyle in Negot, I do not care where", "put Sean Doyle in Negot wherever there's room"]) {
    assert.deepEqual(read(q).destination?.value, { kind: "best_feasible" }, q);
  }
  // no section named at all: no destination, so a model's pick is refused
  for (const q of ["take Mei Tanaka out of DFP B", "Mei Tanaka has to leave DFP B"]) assert.equal(read(q).destination, null, q);
  // a time where the student goes
  for (const q of ["put Will Brennan on the Monday night DFP", "switch Will Brennan's DFP over to the 6:30 pm one", "place Will Brennan on Monday evening for DFP", "move Will Brennan's DFP to the one at 6:30"]) {
    assert.deepEqual(read(q).destination?.value, { kind: "section", key: "94-806 D" }, q);
  }
  // no section, in other words; never an exclusion ask-back
  for (const q of ["add DFP for Delia Hart but keep it unplaced", "leave Sean Doyle's Negot unplaced", "don't put Sean Doyle anywhere for now", "hold off: don't place Sean Doyle in a Negot section yet", "Sean Doyle should go without any Negot section"]) {
    const r = read(q);
    assert.deepEqual([r.destination?.value, r.unreadNegation], [{ kind: "leave_unscheduled" }, null], q);
  }
  // questions without a "?"; commands stay commands
  for (const q of ["should I move Daniel Kim to Negot C", "would it be ok to move Daniel Kim to Negot C", "see if Daniel Kim fits in Negot C", "find out whether Negot C has room for Daniel Kim", "is there any way Daniel Kim could move to Negot C", "just checking, Daniel Kim is in Negot B, correct", "without changing anything, would Daniel Kim fit in Negot C", "I'm curious whether Negot C could take Daniel Kim"]) {
    assert.equal(read(q).kind, "question", q);
  }
  for (const q of ["would you move Daniel Kim to Negot C", "please move Daniel Kim to Negot C", "move Daniel Kim to Negot C, he asked", "if Negot B is full, move Daniel Kim to Negot C"]) assert.equal(read(q).kind, "change", q);
});

// ---------- round 2 re-review (2026-10-31): the sibling forms the first fix missed ----------

test("re-review 1: 'all but', 'left out', 'no X', 'X should not move', 'leaving X where they are', 'is off limits', 'aside', 'MPPA and MHI excepted' leave the programs out on both paths", async () => {
  const read = reader();
  const roomy = () => world({ "90-718 C": 30 });
  const group = intents({ kind: "move_group", select: { course: "90-718", section: "90-718 B" }, to: "90-718 C" });
  const onlyMppa = intents({ kind: "move_group", select: { course: "90-718", section: "90-718 B", program: "MPPA" }, to: "90-718 C" });
  const rest = moves("90-718", "B", "C", ["x00000924", "x00000956", "x00000957", "x00000958"]);
  for (const [q, out, want] of [
    ["move Negot B to Negot C, all but MPPA", ["MPPA"], rest],
    ["move Negot B to Negot C with MPPA left out", ["MPPA"], rest],
    ["move Negot B to Negot C, no MPPA", ["MPPA"], rest],
    ["move Negot B to Negot C; MPPA should not move", ["MPPA"], rest],
    ["move Negot B to Negot C, leaving MPPA where they are", ["MPPA"], rest],
    ["move Negot B to Negot C, MPPA is off limits", ["MPPA"], rest],
    ["move Negot B to Negot C, MPPA aside", ["MPPA"], rest],
    ["move Negot B to Negot C, MPPA and MHI excepted", ["MPPA", "MHI"], moves("90-718", "B", "C", ["x00000956", "x00000957", "x00000958"])],
  ]) {
    const r = read(q);
    assert.deepEqual([r.programs.included, r.programs.excluded, r.negation, r.unreadNegation], [[], out, true, null], q);
    for (const reply of [group, onlyMppa]) {
      // the browser model: R2 never adds MPPA, and the left-out programs are left out of the selection
      fresh({ w: roomy() });
      assert.deepEqual(rows((await local(q, reply)).final), want, q);
      // 2026-11-09 (one Ask path): Claude's reading goes through the same repairs as the backup's, so the same reply plans the same rows; this test used to expect a refusal for Claude
      fresh({ w: roomy(), api: true });
      assert.deepEqual(rows(await api(q, reply)), want, q);
    }
  }
  // "exempt from" is a waiver, not an exclusion
  assert.deepEqual(read("Sean Doyle is exempt from Negot").students.excluded, []);
});

test("re-review 2: more ways to say no section read as leave unscheduled; a place with no destination said gets no server pick", async () => {
  const read = reader();
  const best = intents({ kind: "place", andrewId: "x00000918", course: "90-718", to: "best_feasible" });
  for (const q of [
    "add Negot for Sean Doyle without assigning a section",
    "leave Sean Doyle without a Negot seat",
    "no Negot section for Sean Doyle yet",
    "leave Sean Doyle's Negot section empty",
    "Sean Doyle shouldn't get a Negot section yet",
    "add Negot for Sean Doyle but hold off on a section",
    "don't put Sean Doyle in Negot yet",
  ]) {
    const r = read(q);
    assert.deepEqual([r.destination?.value, r.unreadNegation], [{ kind: "leave_unscheduled" }, null], q);
    for (const out of await both(q, best)) {
      assert.equal(out.plan, null, q);
      assert.equal(out.answer, "The request says to leave 90-718 without a section, but the plan puts x00000918 in 90-718 C.", q);
    }
  }
  // nothing said about where: the model's best_feasible is refused; "a section that works" asks for it
  for (const out of await both("add Negot for Sean Doyle", best)) {
    assert.equal(out.plan, null);
    assert.equal(out.answer, `The request doesn't say where to put x00000918 in 90-718 (Negot). Name the section, say "a section that works", or say "with no section".`);
  }
  for (const out of await both("add Negot for Sean Doyle in a section that works", best)) assert.deepEqual(rows(out), [["place", "x00000918", "90-718", null, "90-718 C"]]);
});

test("re-review 3: shall, 'I was wondering', 'any chance', 'please check whether', 'can you see if', tag questions and 'without moving anyone' are questions on both paths", async () => {
  const read = reader();
  const dk = intents({ kind: "move", andrewId: "x00000924", course: "90-718", to: "90-718 C" });
  for (const q of [
    "Shall we move Daniel Kim to Negot C",
    "I was wondering if Negot C has room for Daniel Kim",
    "please check whether Daniel Kim fits in Negot C",
    "can you see if Daniel Kim fits in Negot C",
    "Daniel Kim can move to Negot C, can't he",
    "Daniel Kim fits in Negot C, yeah",
    "without moving anyone, does Daniel Kim fit in Negot C",
    "don't actually move him, but would Daniel Kim fit in Negot C",
    "no changes please, just see whether Daniel Kim fits in Negot C",
    "any chance Daniel Kim could move to Negot C",
  ]) {
    assert.equal(read(q).kind, "question", q);
    for (const out of await both(q, dk)) assert.equal(out.plan, null, q);
  }
  // still changes: an exclusion of a change, and a modal change the graded sets ask for
  assert.equal(read("fix the clashes without moving anyone out of Negot B").kind, "change");
  assert.deepEqual(read("fix the clashes without moving anyone out of Negot B").source.excludedSections, ["90-718 B"]);
  assert.equal(read("could Daniel Kim move to Negot C").kind, "change");
});

test("re-review 4: a lower-case word inside an exclusion is no student ('who will stay' is not Will Brennan)", async () => {
  const read = reader();
  const q = "move everyone in ML B to ML C except the MAIS students who will stay";
  assert.deepEqual([read(q).students.excluded, read(q).programs.excluded], [[], ["MAIS"]]);
  assert.deepEqual(read("move ML B to ML C, but not the students who will be away").students.excluded, []);
  const right = intents({ kind: "move_group", select: { course: "95-728", section: "95-728 B", exceptPrograms: ["MAIS"] }, to: "95-728 C" });
  const want = moves("95-728", "B", "C", ["x00000903", "x00000904", "x00000907", "x00000908", "x00000935", "x00000936", "x00000937", "x00000938"]);
  for (const out of await both(q, right, () => world({ "95-728 C": 30 }))) assert.deepEqual(rows(out), want);
  // typed with a capital, or right after "except", it is the student
  assert.deepEqual(read("move everyone in ML B to ML C except Will").students.excluded, ["x00000935"]);
});

test("re-review 5: an excluded name that matches nobody asks back; lists after except / all but / without leave out every name; a follow-up list too", async () => {
  const read = reader();
  const roomy = () => world({ "95-728 C": 30 });
  const group = intents({ kind: "move_group", select: { course: "95-728", section: "95-728 B" }, to: "95-728 C" });
  const all = ["x00000903", "x00000904", "x00000907", "x00000908", "x00000935", "x00000936", "x00000937", "x00000938", "x00000941", "x00000942", "x00000943", "x00000944"];
  for (const [q, who] of [
    ["move everyone in ML B to ML C except Zelinsky", "Zelinsky"],
    ["move everyone in ML B to ML C except Shevchenko Tanaka", "Shevchenko Tanaka"],
  ]) {
    assert.deepEqual(read(q).students.unresolvedExcluded, [who], q);
    for (const out of await both(q, group, roomy)) {
      assert.equal(out.plan, null, q);
      assert.equal(out.answer, `I can't find "${who}", whom the request leaves out. Say the full name or the Andrew ID.`, q);
    }
  }
  for (const [q, out] of [
    ["move everyone in ML B to ML C except Shevchenko, Tanaka", ["x00000938", "x00000936"]],
    ["move everyone in ML B to ML C except Oksana Shevchenko, Mei Tanaka", ["x00000938", "x00000936"]],
    ["move everyone in ML B to ML C, all but Shevchenko", ["x00000938"]],
    ["move everyone in ML B to ML C without Shevchenko", ["x00000938"]],
  ]) {
    assert.deepEqual(read(q).students.excluded, out, q);
    const [a, l] = await both(q, group, roomy);
    assert.deepEqual(rows(l), moves("95-728", "B", "C", all.filter((x) => !out.includes(x))), q);
    assert.deepEqual(rows(a), rows(l), q); // 2026-11-09 (one Ask path): Claude's reading goes through the same repairs as the backup's, so the same reply plans the same rows; this test used to expect a refusal for Claude
  }
  // a follow-up that leaves out a list: every one of them
  const prev = [{ kind: "move_group", select: { course: "90-718", section: "90-718 B" }, to: "90-718 C" }];
  for (const q of ["leave out Daniel Kim, Clara Whitfield", "leave out Daniel Kim and Clara Whitfield"]) {
    fresh({ w: world({ "90-718 C": 30 }) });
    assert.deepEqual(rows(await post({ request: q, plan: { intents: prev } })), moves("90-718", "B", "C", ["x00000912", "x00000913", "x00000956", "x00000957", "x00000958"]), q);
  }
  assert.deepEqual(P.refineIntents(prev, "leave out Daniel Kim, Zelinsky", ["MHI"], H.dataset().students), null);
});

test("re-review 6: instead of / rather than / off limits / hands off / no changes to / keep … as it is keep the course out; a population by course asks back", async () => {
  const read = reader();
  const odi = intents({ kind: "fix_conflicts", andrewId: "x00000913" });
  for (const q of [
    "fix Ingrid Halvorsen's clash by moving Stats instead of ODI",
    "fix Ingrid Halvorsen's clash by moving Stats rather than ODI",
    "fix Ingrid Halvorsen's clash, ODI is off limits",
    "fix Ingrid Halvorsen's clash, keep 94-819 as it is",
    "fix Ingrid Halvorsen's clash, no changes to ODI",
  ]) {
    assert.deepEqual(read(q).excludedCourses, ["94-819"], q);
    for (const out of await both(q, odi)) {
      assert.equal(out.plan, null, q);
      assert.equal(out.answer, "The request says not to change 94-819 (ODI), but the plan changes it for x00000913. Ask again, or name the course to change.", q);
    }
  }
  const q = "fix Daniel Kim's clash, hands off his Negot";
  assert.deepEqual(read(q).excludedCourses, ["90-718"]);
  for (const out of await both(q, intents({ kind: "fix_conflicts", andrewId: "x00000924" }))) assert.equal(out.answer, "The request says not to change 90-718 (Negot), but the plan changes it for x00000924. Ask again, or name the course to change.");
  // a section or a time after "instead of" is where the student is now, never one no one may leave
  const swap = read("Mei Tanaka wants DFP on fridays instead of monday evenings");
  assert.deepEqual([swap.source.sections, swap.source.excludedSections, swap.destination?.value], [["94-806 D"], [], { kind: "section", key: "94-806 C" }]);
  assert.deepEqual(read("move Daniel Kim to Negot C instead of Negot A").destination?.value, { kind: "section", key: "90-718 C" });
  // "except those in DB B" leaves out students by a course they take: asked back, no plan
  const group = intents({ kind: "move_group", select: { course: "90-718", section: "90-718 B" }, to: "90-718 C" });
  for (const [q2, words] of [
    ["move everyone in Negot B to Negot C except those in DB B", "except those in DB B"],
    ["move everyone in Negot B to Negot C except anyone taking DB", "except anyone taking DB"],
  ]) {
    assert.deepEqual([read(q2).unreadNegation, read(q2).excludedCourses, read(q2).source.excludedSections], [words, [], []], q2);
    for (const out of await both(q2, group, () => world({ "90-718 C": 30 }))) {
      assert.equal(out.plan, null, q2);
      assert.equal(out.answer, `I can't tell who "${words}" leaves out. Say it with "except" (for example: everyone in 90-718 B except MHI), or name the students.`, q2);
    }
  }
});

test("re-review 7: '6.30pm' is 18:30, and an hour past 23 is no time", async () => {
  const read = reader();
  assert.deepEqual(read("move Will Brennan's DFP to the 6.30pm section").destination?.value, { kind: "section", key: "94-806 D" });
  assert.equal(read("move Will Brennan's DFP to the 30pm section").destination, null);
  assert.deepEqual(S.whenSaid("the 25:00 one").length, 0);
  for (const out of await both("move Will Brennan's DFP to the 6.30pm section", intents({ kind: "move", andrewId: "x00000935", course: "94-806", to: "94-806 D" }))) {
    assert.deepEqual(rows(out), [["move", "x00000935", "94-806", "94-806 B", "94-806 D"]]);
  }
});
