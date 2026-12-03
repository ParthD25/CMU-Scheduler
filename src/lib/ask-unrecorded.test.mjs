// node --test src/lib/ask-unrecorded.test.mjs — round 8 (the owner's review of 039248a): a question about something the
// schedule does not record gets a plain answer that says so, never a count or the summary of something else. The
// owner's blind probe asked for a statistic the synthetic data has no column for; the schedule's own answers read only
// "how many" and a program: "how many international students are in BIDA?" was answered "BIDA: 4 students this term.",
// the dorms and a waitlist got the term's summary, "how many students are over 30?" a room called OVER 30, "who
// teaches 95-703?" the course's seats, all labelled from the schedule. Through the REAL staff and advisor Ask routes on
// the in-memory Firestore (synthetic data, advisor-fixture.mjs), with a local stand-in for the hosted model where one
// is on. The answers that read recorded facts stay word for word; a question the schedule's own answers leave to the
// model still goes to the model when one is on (whether its prose may state numbers is QUESTIONS.md question 10).
// Round 9 (review of round 8): the round 8 words took real answers ("what time is Health Policy taught?" read as
// instructors, "who is in housing?" for Housing and Urban Development) and missed others ("how many German students are
// in BIDA?" still got "BIDA: 4 students this term."). A count or a summary is now given only when every qualifier is
// recorded, and says what it can count otherwise; any other answer of the schedule's stays as be13ce6 gave it.
import { gzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { seedModelKey } = await import("./secrets-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const M = await import("./ask-model.ts");
const S = await import("./secrets.ts");
const { asModelReply, fixedTokensOn } = await import("./ask-test-tokens.mjs");
const { parseRoomCommand } = await import("./ask-rooms.ts");
const { scopedView } = await import("./advisor-scope.ts");
const staffRoute = await import(new URL("../app/api/assistant/ask/route.ts", import.meta.url).href);
const advisorRoute = await import(new URL("../app/api/advisor/terms/[termId]/ask/route.ts", import.meta.url).href);
const ROSTER = fx.dataset().students;
// the module is new this round: imported where it is used, so the route tests below fail on their own words before it
const unrecorded = () => import("./ask-unrecorded.ts");

const HAS = "It has each student's Andrew ID, name, program and sections.";
const plain = (what) => `The schedule does not record ${what}. ${HAS}`;
// round 9: where a count or a summary would be
const counted = (what) => `The schedule does not record ${what}. It can count students by program, course or section.`;
const notFound = (words) => `I can't find ${words} among your students, their courses or their sections this term. I can count your students by program, course or section.`;

// ---------- the stand-in for the hosted model: one canned answer, counted ----------
const MODEL_WORDS = "There are 12 of them.";
const model = { calls: 0 };
const server = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    model.calls++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: asModelReply(JSON.stringify({ answer: MODEL_WORDS }), ROSTER) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 900, output_tokens: 40 } }));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => {
  server.close();
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_BASE_URL;
});

const ANN = "ann@school.edu"; // a BIDA advisor
let env;
function fresh({ key = false } = {}) {
  env = installTestFirestore();
  fixedTokensOn();
  fx.seedWorld(env);
  // round 9: the stored past year too ("Fall 2025"), in every world, since Ask keeps the term list for a minute
  fx.seedPastTerm(env);
  for (const e of [fx.ERIN, ANN]) forgetNoAccess(e);
  delete process.env.ANTHROPIC_API_KEY;
  if (key) seedModelKey(env, { key: "sk-ant-stored-key-0000000000" });
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  model.calls = 0;
  M.forgetAskStats();
  S.forgetSecrets();
}
async function staff(request, options = {}) {
  const r = await fx.call(staffRoute, "POST", { email: fx.ERIN, body: { request, termId: "t1", runId: "r1", versionId: "v1", ...options } }, env);
  assert.equal(r.status, 200, r.text);
  return r.json;
}
async function advisor(question) {
  const r = await fx.call(advisorRoute, "POST", { email: ANN, params: { termId: "t1" }, body: { question } }, env);
  assert.equal(r.status, 200, r.text);
  return r.json;
}

test("round 8: staff Ask with no model says what the schedule does not record, never a count or summary of something else; the answers that read recorded facts stay word for word", async () => {
  // Counts of missing data get app guidance. Recorded counts below keep the schedule label.
  const cases = [
    ["how many international students are in BIDA?", counted("nationality or citizenship")], // "BIDA: 4 students this term."
    ["how many students live in the dorms?", counted("where students live")], // the term's summary
    ["how many students are on the waitlist for 95-703?", counted("waitlists")], // the term's summary
    ["how many students are over 30?", counted("age")], // "I don't see a room called OVER 30 …"
    ["how old is x00000001?", plain("age")], // x00000001's schedule
    ["who teaches 95-703?", plain("instructors")], // 95-703's sections and seats
    ["what's the average GPA of BIDA students?", counted("grades or GPAs")], // the hint
    ["what percentage of students are international?", counted("nationality or citizenship")], // the hint
  ];
  for (const [q, answer] of cases) {
    fresh();
    const r = await staff(q);
    assert.deepEqual([r.answer, r.source, r.plan], [answer, "app", null], q);
  }
  const kept = [
    ["how many BIDA students are there?", "BIDA: 4 students this term."],
    ["summary", "Fall 2027 · BIDA: 4 students · MAM: 2 students · 10 placements · 2 unplaced."],
    ["who is in 95-703 A", "95-703 A (MW 9:00 AM–10:20 AM): 3 students — x00000001 (Ada Lovelace), x00000002 (Grace Hopper), x00000101 (Mary Mam). 3 of 3 seats taken in all."],
    ["how many students took 95-703?", "Fall 2027 · 95-703: 6 students (BIDA 4, MAM 2)\n95-703 A: 3 seats taken · BIDA 2, MAM 1\n95-703 B: 3 seats taken · BIDA 2, MAM 1\n95-703 C: 0 seats taken"],
    ["how many seats are left in 95-703 A?", "95-703 A: 0 left this term (3 of 3 seats taken)."],
    ["schedule x00000001", "x00000001 (Ada Lovelace) · BIDA\n  95-703 → 95-703 A (MW 9:00 AM–10:20 AM)\n  95-891 → 95-891 A (TR 9:00 AM–10:20 AM)"],
    ["how many seats does HBH 1002 have", 'I don\'t see a room called HBH 1002 in this term\'s files or the saved rooms. Say "what rooms do we have" for the list.'],
  ];
  for (const [q, answer] of kept) {
    fresh();
    const r = await staff(q);
    assert.deepEqual([r.answer, r.source], [answer, "rules"], q);
  }
});

test("round 8: counts and shares of missing data stay in the app even with a model on", async () => {
  // the schedule's own answers spoke here before the model: they still do, with the plain answer, and no call is made
  fresh({ key: true });
  let r = await staff("how many international students are in BIDA?");
  assert.deepEqual([r.answer, r.source, model.calls], [counted("nationality or citizenship"), "app", 0]);
  fresh({ key: true });
  r = await staff("what percentage of students are international?");
  assert.deepEqual([r.answer, r.source, model.calls], [counted("nationality or citizenship"), "app", 0]);
});

test("average and placement share use the current viewer's roster and never offer a model", async () => {
  const average = "What is the average number of scheduled courses per student?";
  const percent = "What percentage of students have at least one placement?";
  for (const key of [false, true]) {
    fresh({ key });
    const a = await staff(average, { localModel: true });
    assert.deepEqual([a.answer, a.source, a.localModel], [
      "1.67 scheduled courses per student (10 course placements across 6 students), including students with zero placements.",
      "rules", undefined,
    ]);
    const p = await staff(percent, { localModel: true });
    assert.deepEqual([p.answer, p.source, p.localModel], [
      "100% of students in this view have at least one placement (6 of 6).", "rules", undefined,
    ]);
    const scoped = await advisor(average);
    assert.equal(scoped.answer, "1.5 scheduled courses per student (6 course placements across 4 students), including students with zero placements.");
    const unsupported = await staff("What percentage of BIDA students take 95-703?", { localModel: true });
    assert.match(unsupported.answer, /^I can count students/);
    assert.deepEqual([unsupported.source, unsupported.localModel, model.calls], ["app", undefined, 0]);
  }
});

test("round 8: the advisor's Ask says the same; a personal detail stays refused, and the advisor's own answers stay", async () => {
  fresh();
  let r = await advisor("how many international students are in BIDA?"); // be13ce6: "BIDA: 4 students this term."
  assert.deepEqual([r.answer, r.refused, r.source], [counted("nationality or citizenship"), false, "data"]);
  fresh();
  r = await advisor("how many female students are there?"); // be13ce6: the term's summary
  assert.deepEqual([r.answer, r.refused, r.source], [counted("gender"), false, "data"]);
  // no rows to send a model (be13ce6: "I can't tell which of your students' rows …" and the commands)
  fresh();
  r = await advisor("what percentage of students are international?");
  assert.deepEqual([r.answer, r.refused, r.source], [counted("nationality or citizenship"), false, "data"]);
  // the advisor's audit entry keeps the plain answer
  const asked = env.db.list("terms/t1/audit_advisor").filter((e) => e.action === "advisor_asked");
  assert.equal(asked.length, 1);
  assert.equal(asked[0].meta.answer, counted("nationality or citizenship"));
  // a personal detail is still refused in the advisor's own words (checked first, it says more)
  fresh();
  r = await advisor("what is the average gpa?");
  assert.equal(r.refused, true);
  assert.match(r.answer, /^I only have Andrew IDs, names, programs and section placements for your students/);
  fresh();
  r = await advisor("how many BIDA students are there?");
  assert.deepEqual([r.answer, r.refused], ["BIDA: 4 students this term.", false]);
});

test("round 8: a sentence about students over an age is no room", () => {
  assert.equal(parseRoomCommand("how many students are over 30?"), null);
  assert.equal(parseRoomCommand("how many students are under 25"), null);
  assert.deepEqual(parseRoomCommand("how many seats does HBH 1002 have"), { kind: "room_seats", room: "HBH 1002" });
  assert.deepEqual(parseRoomCommand("how many students are in HBH 1002"), { kind: "room_seats", room: "HBH 1002" });
});

test("round 8: the words read as things the schedule does not record, and the questions it answers", async () => {
  const U = await unrecorded();
  assert.equal(U.notRecorded("gender"), `The schedule does not record gender. ${HAS}`);
  const absent = {
    "how many international students are there?": "nationality or citizenship",
    "how many Indian students are in BIDA?": "nationality or citizenship",
    "is x00000001 international?": "nationality or citizenship",
    "what nationalities are in BIDA?": "nationality or citizenship",
    "how many students are from India?": "where students are from",
    "where are the BIDA students from?": "where students are from",
    "how many students are on a visa?": "visa or immigration status",
    "average QPA for BIDA": "grades or GPAs",
    "how many students got an A in 95-703?": "grades or GPAs",
    "how many students failed 95-703?": "grades or GPAs",
    "what is the gender split in BIDA?": "gender",
    "is Ada Lovelace female?": "gender",
    "how many women are in MAM?": "gender",
    "what is the average age of BIDA students?": "age",
    "who is the youngest student in BIDA?": "age",
    "how many students are under 25?": "age",
    "how many students are in campus housing?": "where students live",
    "how many students are waitlisted?": "waitlists",
    "how many students have a scholarship?": "scholarships, aid or tuition",
    "is x00000001 a veteran?": "military service",
    "how many first generation students are there?": "first-generation status",
    "what is the ethnicity breakdown of BIDA?": "race or ethnicity",
    "how many students are married?": "marital or family status",
    "what's the attendance rate in 95-703?": "attendance",
    "how many students are part time?": "part-time or full-time status",
    "what is the median salary of BIDA graduates?": "jobs or pay",
    "how many students graduated last year?": "graduation",
    "how many students speak Spanish?": "languages",
    "how many students have a disability?": "disability or health",
    "which professor teaches 95-703 A?": "instructors",
    "what's the course rating of 95-703?": "course ratings",
  };
  for (const [q, what] of Object.entries(absent)) assert.equal(U.unrecordedOf(q), what, q);
  const recorded = [
    "how many BIDA students are there?",
    "how many students are in 95-703 A?",
    "who is in 95-703 B",
    "summary",
    "which sections are full",
    "how many students are unplaced?",
    "how many sections does 95-703 have?",
    "schedule x00000003",
    "how many units is x00000001 taking?",
    "how many sections have over 30 seats?",
    "how many graduate students are in BIDA?",
    "how many students from BIDA are in 95-703 A?",
    "how many students from Fall 2025 took 95-703?",
    "which sections meet on Monday?",
    "how many students are exempt from 95-703?",
    "the MSPPM kids who dont have stats yet, put them in 90-711 C",
    "what's the oldest version of this run?",
  ];
  for (const q of recorded) assert.equal(U.unrecordedOf(q), null, q);
});

test("round 8: a word inside a course's name is the course's; a word that is no whole word of a title is not (round 9: one whole title word is the course's)", async () => {
  const U = await unrecorded();
  const ds = fx.dataset();
  const at = ds.sections[4];
  ds.sections.push({ ...at, course: "90-777", section: "A", title: "Gender and Public Policy" });
  ds.sections.push({ ...at, course: "94-842", section: "A", title: "Data Visualization" });
  ds.sections.push({ ...at, course: "90-999", section: "A", title: "International Trade" });
  const view = scopedView(ds, fx.assignments(), fx.unplaced(), ["BIDA", "MAM"], { allSections: true });
  const scope = { programs: ["BIDA", "MAM"], termName: "Fall 2027", allPrograms: ["BIDA", "MAM"], staff: true };
  const read = (q) => U.unrecordedOf(q, view, scope);
  assert.equal(read("who is in Gender and Public Policy A?"), null);
  assert.equal(read("how many students are in gender and public policy?"), null);
  assert.equal(read("how many students are in International Trade?"), null);
  assert.equal(read("how many students from Data Visualization are unplaced?"), null);
  // round 9: one whole word of a title names the course, as the schedule's own answers read it ("who is in housing?")
  assert.equal(read("who is in gender?"), null);
  assert.equal(read("who is in Gender A?"), null);
  // a gender split is no course; "visa" (a guess at Visualization), "international students": what the schedule does
  // not record
  assert.equal(read("what is the gender split in BIDA?"), "gender");
  assert.equal(read("how many students are on a visa?"), "visa or immigration status");
  assert.equal(read("how many international students are in BIDA?"), "nationality or citizenship");
  // the same words with no view: every word is read
  assert.equal(U.unrecordedOf("who is in Gender and Public Policy A?"), "gender");
});

// ---------- round 9 (review of round 8) ----------

/** The fixture with four titled sections, a BIDA student placed in each (x00000001 … x00000004). */
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
const titled = (course, title, days, start) => ({ course, section: "A", title, units: 12, mini: "F", meetings: [{ days, start, end: start + 80 }], capacity: 40, enrolled: 0 });
const TITLED = [titled("90-836", "Health Policy", "TR", 900), titled("90-725", "Housing and Urban Development", "MW", 960), titled("90-760", "Program Evaluation", "MW", 840), titled("94-870", "Teaching with Data", "F", 600)];
function freshTitled() {
  fresh();
  const ds = fx.dataset();
  ds.sections.push(...TITLED);
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds) });
  env.seed("terms/t1/runs/r1/versions/v1", { ...env.db.read("terms/t1/runs/r1/versions/v1"), assignments: gz([...fx.assignments(), ...TITLED.map((s, i) => [`x0000000${i + 1}`, s.course, `${s.course} A`, false])]) });
}
const SECTIONS_703 = "95-703 A: 3 / 3 seats taken (0 left) · MW 9:00 AM–10:20 AM · mini F\n95-703 B: 3 / 3 seats taken (0 left) · MW 1:00 PM–2:20 PM · mini F\n95-703 C: 0 / 1 seats taken (1 left) · TR 9:00 AM–10:20 AM · mini F";

test("round 9: a time, a day, a room or a section said with \"taught\", a course named by one whole title word, and a whole title typed as is keep the schedule's own answer (be13ce6's, word for word)", async () => {
  // round 8 answered each of these "The schedule does not record instructors / where students live / course ratings /
  // marital or family status"
  const both = [
    ["what time is Health Policy taught?", "90-836 this term:\n90-836 A: 1 / 40 seats taken (39 left) · TR 3:00 PM–4:20 PM · mini F"],
    ["how many sections of 95-703 are taught this term?", `95-703 has 3 sections this term: 95-703 A, 95-703 B, 95-703 C.\n${SECTIONS_703}`],
    ["is 95-703 taught on Friday?", `95-703 this term:\n${SECTIONS_703}`],
    ["who is in housing?", "90-725 this term:\n90-725 A: 1 / 40 seats taken (39 left) · MW 4:00 PM–5:20 PM · mini F"],
    ["who is in evaluation?", "90-760 this term:\n90-760 A: 1 / 40 seats taken (39 left) · MW 2:00 PM–3:20 PM · mini F"],
    ["who is in teaching?", "94-870 this term:\n94-870 A: 1 / 40 seats taken (39 left) · F 10:00 AM–11:20 AM · mini F"],
    ["which courses are dependent on 95-703?", `95-703 this term:\n${SECTIONS_703}`],
  ];
  for (const [q, answer] of both) {
    freshTitled();
    assert.deepEqual([(await staff(q)).answer, (await advisor(q)).answer], [answer, answer], q);
  }
  freshTitled();
  assert.equal((await staff("what room is 95-703 A taught in?")).answer, "95-703 A (MW 9:00 AM–10:20 AM): 3 students — x00000001 (Ada Lovelace), x00000002 (Grace Hopper), x00000101 (Mary Mam). 3 of 3 seats taken in all.");
  freshTitled();
  assert.match((await staff("is the schedule live on the advisor page?")).answer, /^I can do typed changes without a model: /);
  freshTitled();
  assert.match((await advisor("is the schedule live on the advisor page?")).answer, /^I can't tell which of your students' rows that question is about\./);
  // a whole title typed as is: the schedule's own answer could not read it at be13ce6 either, and says so
  freshTitled();
  assert.equal((await staff("which students are in Teaching with Data?")).answer, 'I can\'t find "Data" this term: it is no course, section or student on file. Use the course number (95-703), the section (95-703 A) or the Andrew ID.');
  const U = await unrecorded();
  const ds = fx.dataset();
  ds.sections.push(...TITLED);
  const view = scopedView(ds, fx.assignments(), fx.unplaced(), ["BIDA", "MAM"], { allSections: true });
  const scope = { programs: ["BIDA", "MAM"], termName: "Fall 2027", allPrograms: ["BIDA", "MAM"], staff: true };
  assert.equal(U.unrecordedOf("who is in Teaching with Data?", view, scope), null);
  assert.deepEqual(U.unrecordedWords("how many students are in Teaching with Data?", view, scope), []);
});

test("round 9: a count or a summary is given only when every qualifier of the question is recorded, and says what the schedule can count otherwise", async () => {
  // each got "BIDA: 4 students this term." or the term's summary at be13ce6 and in round 8, from the schedule
  const staffCases = [
    ["how many German students are in BIDA?", counted('"German"')],
    ["how many students are from the US?", counted("where students are from")],
    ["how many students come from abroad?", counted("where students are from")],
    ["how many first-year students are in BIDA?", counted("year of study")],
    ["how many graduating students are in BIDA?", counted('"graduating"')],
    ["how many PhD students are in BIDA?", counted('"PhD"')],
    ["how many Muslim students are in BIDA?", counted('"Muslim"')],
    ["how many students are retaking 95-703?", counted('"retaking"')],
    ["how many students have jobs?", counted('"jobs"')],
    ["how many students have kids?", counted("marital or family status")],
  ];
  for (const [q, answer] of staffCases) {
    fresh();
    const r = await staff(q);
    assert.deepEqual([r.answer, r.source, r.plan], [answer, "app", null], q);
  }
  // the advisor's view holds their programs only: a word it does not hold is one it can't find (the term may hold it
  // for another program, and an advisor is never told whether it does)
  const advisorCases = [
    ["how many German students are in BIDA?", notFound('"German"')],
    ["how many students are from the US?", counted("where students are from")],
    ["how many students have jobs?", notFound('"jobs"')],
    ["how many BIDA students are in Management Accounting?", notFound('"Management Accounting"')], // be13ce6: "BIDA: 4 students this term."
  ];
  for (const [q, answer] of advisorCases) {
    fresh();
    const r = await advisor(q);
    assert.deepEqual([r.answer, r.refused, r.source], [answer, false, "data"], q);
  }
  // every qualifier recorded: the schedule's own count, word for word
  const kept = [
    ["how many BIDA students are there?", "BIDA: 4 students this term."],
    ["how many graduate students are in BIDA?", "BIDA: 4 students this term."],
    ["how many students are in BIDA this term?", "BIDA: 4 students this term."],
    ["summary", "Fall 2027 · BIDA: 4 students · MAM: 2 students · 10 placements · 2 unplaced."],
    ["how many students are there in total?", "Fall 2027 · BIDA: 4 students · MAM: 2 students · 10 placements · 2 unplaced."],
  ];
  for (const [q, answer] of kept) {
    fresh();
    assert.equal((await staff(q)).answer, answer, q);
  }
  fresh();
  assert.equal((await staff("how many BIDA students are in Management Accounting?")).answer, "Fall 2027 · 93-801: 0 BIDA students\n93-801 A: 0 BIDA (2 seats taken in all)");
});

test("round 9 (Bugbot on 5a40bf5): a course only another term holds is that term's course, and \"students from the Master\" is the Master sheet", async () => {
  fresh();
  // Fall 2025 (t3) also holds 90-861 Gender and Public Policy, two BIDA students placed in it; round 8 read "gender"
  // against the term on screen and said "The schedule does not record gender."
  const ds = fx.dataset();
  ds.sections.push(titled("90-861", "Gender and Public Policy", "F", 780));
  env.seed("terms/t3/datasets/ds3", { ...env.db.read("terms/t3/datasets/ds3"), blob: gz(ds) });
  env.seed("terms/t3/runs/r3/versions/v3", { ...env.db.read("terms/t3/runs/r3/versions/v3"), assignments: gz([...fx.assignments(), ["x00000001", "90-861", "90-861 A", false], ["x00000002", "90-861", "90-861 A", false]]) });
  assert.equal((await staff("how many students were in Gender and Public Policy in Fall 2025?")).answer, "Fall 2025 · 90-861: 2 students (BIDA 2)\n90-861 A: 2 seats taken · BIDA 2");
  // round 8 read "the Master" as a place students come from
  fresh();
  assert.equal((await staff("how many students from the Master are in BIDA?")).answer, "BIDA: 4 students this term.");
  fresh();
  assert.equal((await advisor("how many students from the Master are in BIDA?")).answer, "BIDA: 4 students this term.");
});

test("round 9: the words a count reads as qualifiers the schedule does not record", async () => {
  const U = await unrecorded();
  const view = scopedView(fx.dataset(), fx.assignments(), fx.unplaced(), ["BIDA", "MAM"], { allSections: true });
  const scope = { programs: ["BIDA", "MAM"], termName: "Fall 2027", allPrograms: ["BIDA", "MAM"], staff: true };
  const words = (q) => U.unrecordedWords(q, view, scope, { rooms: ["HBH 1002"], terms: ["Fall 2027", "Fall 2025"] });
  assert.deepEqual(words("how many German students are in BIDA?"), ["German"]);
  assert.deepEqual(words("how many German PhD students take 95-703?"), ["German PhD"]);
  assert.deepEqual(words("how many students are taking Basket Weaving and have jobs?"), ["Basket Weaving", "jobs"]);
  for (const q of [
    "how many students are in 95-703 A?",
    "how many MAM students took 95-703 in Fall 2025?",
    "how many seats are left in Database Management B on Monday at 9am?",
    "how many students meet in HBH 1002 on TR?",
    "how many students does x00000001 share 95-891 A with?",
    "how many students named Ada Lovelace are in Python?",
    "how many unplaced requests are there in total?",
    "how many ppl still need python?",
  ])
    assert.deepEqual(words(q), [], q);
  // a count question, worded for a count; any other worded as before
  assert.equal(U.notCountedAnswer("how many German students are in BIDA?", view, scope), counted('"German"'));
  assert.equal(U.notCountedAnswer("how many German students are in BIDA?", view, { ...scope, staff: undefined }), notFound('"German"'));
  assert.equal(U.notCountedAnswer("how many students are in BIDA?", view, scope), null);
  assert.equal(U.notRecordedAnswer("who teaches 95-703?", view, scope), plain("instructors"));
  assert.equal(U.notRecordedAnswer("how many students have a GPA above 3.5?", view, scope), counted("grades or GPAs"));
});

test("round 9: with a model on, a count or ranking with an unrecorded qualifier calls no model", async () => {
  fresh({ key: true });
  let r = await staff("how many German students are in BIDA?");
  assert.deepEqual([r.answer, r.source, model.calls], [counted('"German"'), "app", 0]);
  fresh({ key: true });
  r = await advisor("how many German students are in BIDA?");
  assert.deepEqual([r.answer, r.source, model.calls], [notFound('"German"'), "data", 0]);
  fresh({ key: true });
  r = await staff("which program has the most international students?");
  assert.deepEqual([r.answer, r.source, model.calls], [counted("nationality or citizenship"), "app", 0]);
});
