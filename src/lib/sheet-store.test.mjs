// node --test src/lib/sheet-store.test.mjs: the questions about the exemptions sheet through the REAL choices route on
// the in-memory Firestore (2026-11-20, the build plan 3.1 and 5.1): a sync keeps, reopens and drops answers; an answer
// is one of the question's options; each request writes its chain entry; Build and Mark final wait for every answer;
// a copied term takes the answers with it. The fake Firestore refuses a read after a write in a transaction, so every
// call that passes here read everything before it wrote.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { assertChainOk, chain, entriesAfter, seqOf } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  choices: await route("terms/[termId]/choices"),
  runs: await route("terms/[termId]/runs"),
  run: await route("terms/[termId]/runs/[runId]"),
  terms: await route("terms"),
};
const t1 = { termId: "t1" };

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const ok = (r, status = 200) => assert.equal(r.status, status, `${r.status} ${r.text.slice(0, 200)}`);
const post = (body, email = fx.ERIN) => call(R.choices, "POST", { email, params: t1, body });

const STATS = ["90-707", "90-711", "90-777"];
const cellQ = (aid, fingerprint = "0123456789abcdef") => ({
  id: `${aid}|90-707+90-711+90-777`,
  kind: "unreadable",
  andrewId: aid,
  courses: STATS,
  label: "Statistics",
  cells: [{ sheet: "Students", row: 7, course: "90-711", read: "unreadable", value: "", section: "", why: "two_courses", named: "90-707, 90-777" }],
  options: [{ id: "exempt", label: "Exempt from Statistics" }, { id: "takes:90-711", label: "Takes 90-711" }, { id: "not_listed", label: "Not on the sheet" }],
  fingerprint,
});
const mapQ = {
  id: "map|BIDA|90-711|90-777",
  kind: "map",
  program: "BIDA",
  courses: STATS,
  label: "BIDA",
  placed: "90-711",
  listed: "90-777",
  column: "",
  students: ["x00000001", "x00000002"],
  options: [{ id: "sheet", label: "They take 90-711 instead of 90-777" }, { id: "map", label: "They take 90-777." }],
  fingerprint: "a1b2c3d4",
};
const headOf = () => env.db.read(`terms/t1/runs/${env.db.read("terms/t1").headRunId}`).headVersionId;

test("a sync, an answer and an undo each write one chain entry; an answer must be one of the question's options", async () => {
  fresh();
  let since = seqOf(env);
  const sync = await post({ action: "sync_sheet", questions: [cellQ("x00000001"), cellQ("x00000002")], kinds: ["unreadable", "disagree"] });
  ok(sync);
  assert.equal(sync.json.sheet.questions.length, 2);
  let [entry] = entriesAfter(env, since);
  assert.deepEqual([entry.type, entry.details.what, entry.details.count, entry.details.kept], ["data.import", "sheet_questions_synced", 2, 0]);
  since = seqOf(env);
  const set = await post({ action: "set_sheet", answers: [{ questionId: cellQ("x00000001").id, answer: "takes:90-711" }] });
  ok(set);
  [entry] = entriesAfter(env, since);
  assert.deepEqual([entry.type, entry.details.answers], ["schedule.sheet_answers_set", [{ questionId: cellQ("x00000001").id, kind: "unreadable", answer: "takes:90-711", previous: null }]]);
  assert.equal(set.json.sheet.answers[0].answer, "takes:90-711");
  // refused with the exact sentences, nothing written
  since = seqOf(env);
  const unknown = await post({ action: "set_sheet", answers: [{ questionId: "nobody|90-711", answer: "exempt" }] });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.error, "That question is not in the latest Convert. Convert the files again.");
  const notOption = await post({ action: "set_sheet", answers: [{ questionId: cellQ("x00000002").id, answer: "takes:95-703" }] });
  assert.equal(notOption.status, 400);
  assert.equal(notOption.json.error, "That answer is not one of the choices for this question.");
  assert.equal(seqOf(env), since, "a refused answer writes nothing");
  // the Curriculum map questions are synced on their own: the cell questions and their answers stay
  ok(await post({ action: "sync_sheet", questions: [mapQ], kinds: ["map"] }));
  const both = await post({ action: "set_sheet", answers: [{ questionId: mapQ.id, answer: "map" }], scope: "item" });
  ok(both);
  assert.deepEqual(both.json.sheet.questions.map((q) => q.id).sort(), [cellQ("x00000001").id, cellQ("x00000002").id, mapQ.id].sort());
  since = seqOf(env);
  const undo = await post({ action: "undo_sheet", questionIds: [mapQ.id] });
  ok(undo);
  [entry] = entriesAfter(env, since);
  assert.deepEqual([entry.type, entry.details.answers], ["schedule.sheet_answers_undone", [{ questionId: mapQ.id, kind: "map", answer: "map" }]]);
  assert.deepEqual(undo.json.sheet.answers.map((a) => a.questionId), [cellQ("x00000001").id]);
  since = seqOf(env);
  ok(await post({ action: "undo_sheet", questionIds: [mapQ.id] }));
  assert.equal(seqOf(env), since, "nothing to undo: nothing written, nothing logged");
  assertChainOk(env);
});

test("a later convert keeps an answer whose cells are the same, reopens one whose cells changed and drops one that is gone", async () => {
  fresh();
  ok(await post({ action: "sync_sheet", questions: [cellQ("x00000001"), cellQ("x00000002"), cellQ("x00000003")] }));
  ok(await post({ action: "set_sheet", scope: "same", answers: ["x00000001", "x00000002", "x00000003"].map((a) => ({ questionId: cellQ(a).id, answer: "not_listed" })) }));
  const since = seqOf(env);
  const again = await post({ action: "sync_sheet", questions: [cellQ("x00000001"), cellQ("x00000002", "fedcba9876543210")], kinds: ["unreadable", "disagree"] });
  ok(again);
  const [entry] = entriesAfter(env, since);
  assert.deepEqual([entry.details.kept, entry.details.reopened, entry.details.dropped], [1, 1, 1]);
  assert.deepEqual([again.json.sheet.lastSync.kept, again.json.sheet.lastSync.reopened, again.json.sheet.lastSync.dropped], [1, 1, 1]);
  assert.deepEqual(again.json.sheet.answers.map((a) => a.questionId).sort(), [cellQ("x00000001").id, cellQ("x00000002").id].sort());
});

test("the server never stores a cell's text, a malformed list or more than 1,000 questions", async () => {
  fresh();
  const withText = { ...cellQ("x00000001"), cells: [{ ...cellQ("x00000001").cells[0], text: "90707 or 90777" }] };
  const r = await post({ action: "sync_sheet", questions: [withText] });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, "exemption sheet questions are not valid.");
  const many = Array.from({ length: 1001 }, (_, i) => cellQ(`s${i}`));
  const big = await post({ action: "sync_sheet", questions: many });
  assert.equal(big.status, 400);
  assert.equal(big.json.error, "More than 1,000 cells need an answer. Fix the Master sheet first, then convert again.");
  const bad = await post({ action: "nope" });
  assert.equal(bad.json.error, 'action must be "sync", "set", "undo", "sync_sheet", "set_sheet" or "undo_sheet".');
  assert.equal(env.db.read("terms/t1/choices/sheet"), undefined);
  // a viewer reads them; only an editor writes
  ok(await call(R.choices, "GET", { email: fx.ED, params: t1 }));
});

test("Build and Mark final wait for every answer, with the server's sentences", async () => {
  fresh();
  ok(await post({ action: "sync_sheet", questions: [cellQ("x00000001"), cellQ("x00000002")] }));
  const build = () => call(R.runs, "POST", { email: fx.ERIN, params: t1, body: { kind: "engine", datasetId: "ds1", settings: {}, programs: [], baseRunId: "r1", assignments: fx.assignments(), unplaced: fx.unplaced(), summary: fx.SUMMARY } });
  const refused = await build();
  assert.equal(refused.status, 409);
  assert.equal(refused.json.error, "2 questions about the exemptions sheet need you before building. Answer them on the Upload page first.");
  ok(await post({ action: "set_sheet", answers: [{ questionId: cellQ("x00000001").id, answer: "exempt" }] }));
  const one = await build();
  assert.equal(one.json.error, "1 question about the exemptions sheet needs you before building. Answer it on the Upload page first.");
  const final = await call(R.run, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { status: "final", baseVersionId: headOf() } });
  assert.equal(final.status, 409);
  assert.equal(final.json.error, "1 question about the exemptions sheet still needs an answer on the Upload page; mark final after a build with every question answered.");
  ok(await post({ action: "set_sheet", answers: [{ questionId: cellQ("x00000002").id, answer: "not_listed" }] }));
  ok(await build(), 201);
});

test("a term copied from another takes its questions and answers, and says how many answers", async () => {
  fresh();
  ok(await post({ action: "sync_sheet", questions: [cellQ("x00000001"), mapQ] }));
  ok(await post({ action: "set_sheet", answers: [{ questionId: mapQ.id, answer: "sheet" }] }));
  const since = seqOf(env);
  const r = await call(R.terms, "POST", { email: fx.ERIN, body: { season: "Spring", year: 2028, dataMode: "real", copyFromTermId: "t1" } });
  ok(r, 201);
  const id = r.json.term.id;
  assert.deepEqual(env.db.read(`terms/${id}/choices/sheet`).questions.map((q) => q.id), [cellQ("x00000001").id, mapQ.id]);
  const answers = env.db.list(`terms/${id}/sheet_answers`);
  assert.deepEqual(answers.map((a) => [a.questionId, a.answer]), [[mapQ.id, "sheet"]]);
  const created = chain(env).filter((e) => e.seq > since && e.type === "term.created");
  assert.equal(created[0].details.copiedSheetAnswers, 1);
});

test("review of PR 170: two syncs that add up to more than one document holds: the second is refused in words, and the stored list, its answers and the chain stay as they were", async () => {
  fresh();
  const F = await import("./sheet-size-fixture.mjs");
  const { cleanSheetQuestions, MAX_SHEET_BYTES, sheetBytes } = await import("./sheet-questions.ts");
  const tail = " The questions saved before stay as they are. Fix the Master sheet or the Curriculum map so fewer questions come up, then convert again.";
  const cells = Array.from({ length: 300 }, (_, i) => F.cellQuestion(i + 1));
  ok(await post({ action: "sync_sheet", questions: cells, kinds: ["unreadable", "disagree"] }));
  ok(await post({ action: "set_sheet", answers: [{ questionId: cells[0].id, answer: "exempt" }] }));
  const room = MAX_SHEET_BYTES - sheetBytes(cleanSheetQuestions(cells)); // what the map questions may take
  const stored = () => env.db.read("terms/t1/choices/sheet");
  const before = stored();
  const answers = env.db.list("terms/t1/sheet_answers");
  let since = seqOf(env);
  // the check's map questions, each request under the 1 MB cap, one byte more than the room left
  const overBy1 = F.mapQuestionsOfBytes(room + 1);
  const over = await post({ action: "sync_sheet", questions: overBy1, kinds: ["map"] });
  assert.equal(over.status, 400, over.text.slice(0, 200));
  assert.equal(over.json.error, `The ${overBy1.length} Curriculum map questions and the 300 questions about exemptions sheet cells already saved are too large to save together.${tail}`);
  assert.deepEqual(stored(), before, "the stored list is untouched");
  assert.deepEqual(env.db.list("terms/t1/sheet_answers"), answers, "and so are the answers");
  assert.equal(seqOf(env), since, "a refused sync writes no chain entry");
  // exactly the room left: stored whole
  const fitting = F.mapQuestionsOfBytes(room);
  const fits = await post({ action: "sync_sheet", questions: fitting, kinds: ["map"] });
  ok(fits);
  assert.equal(fits.json.sheet.questions.length, 300 + fitting.length);
  assert.equal(sheetBytes(stored().questions), MAX_SHEET_BYTES);
  assert.equal(fits.json.sheet.answers.length, 1, "the answer is kept");
  // the other way round: a convert's cell questions that no longer fit next to the saved map questions
  since = seqOf(env);
  const kept = stored();
  const more = await post({ action: "sync_sheet", questions: [...cells, F.cellQuestion(301)], kinds: ["unreadable", "disagree"] });
  assert.equal(more.status, 400);
  assert.equal(more.json.error, `The 301 questions about exemptions sheet cells and the ${fitting.length} Curriculum map questions already saved are too large to save together.${tail}`);
  assert.deepEqual(stored(), kept);
  assert.equal(seqOf(env), since);
  // a term copied from this one takes the list whole (the 1 KiB left covers the copy's own fields)
  const copy = await call(R.terms, "POST", { email: fx.ERIN, body: { season: "Spring", year: 2028, dataMode: "real", copyFromTermId: "t1" } });
  ok(copy, 201);
  assert.equal(sheetBytes(env.db.read(`terms/${copy.json.term.id}/choices/sheet`).questions), MAX_SHEET_BYTES);
  assertChainOk(env);
});

test("round 6 (review of PR 170): an answer or an undo for a question id with a lone half of a surrogate pair is refused in the sync's words before anything is read or written", async () => {
  fresh();
  // a stored question whose Andrew ID holds U+FFFD, answered: an id with a lone half in its place names the same
  // answer document (sha256 of UTF-8 reads the half as U+FFFD), and Firestore refuses to store the half (a raw 500)
  const stored = cellQ("x�0000001");
  ok(await post({ action: "sync_sheet", questions: [stored], kinds: ["unreadable", "disagree"] }));
  ok(await post({ action: "set_sheet", answers: [{ questionId: stored.id, answer: "exempt" }] }));
  const answers = env.db.list("terms/t1/sheet_answers");
  const since = seqOf(env);
  /** A request's status, words, and the reads and writes it made. */
  const counted = async (body) => {
    const [reads, writes] = [env.db.reads, env.db.writes];
    const r = await post(body);
    return { status: r.status, error: r.json?.error, reads: env.db.reads - reads, writes: env.db.writes - writes };
  };
  for (const crafted of ["x\ud8000000001|90-707+90-711+90-777", "x\udc000000001|90-707+90-711+90-777"]) {
    for (const [body, before] of [
      [{ action: "undo_sheet", questionIds: [stored.id, crafted] }, { action: "undo_sheet", questionIds: [] }],
      [{ action: "set_sheet", answers: [{ questionId: crafted, answer: "not_listed" }] }, { action: "set_sheet", answers: [] }],
    ]) {
      // the reads of a request refused before its transaction (the route's own: who asks, and the term)
      const early = await counted(before);
      assert.equal(early.status, 400);
      assert.deepEqual(await counted(body), { status: 400, error: "exemption sheet questions are not valid.", reads: early.reads, writes: 0 }, `${body.action} ${JSON.stringify(crafted)}`);
    }
  }
  assert.deepEqual(env.db.list("terms/t1/sheet_answers"), answers, "the answer stays");
  assert.equal(seqOf(env), since, "nothing logged");
  // the stored id itself still undoes it
  ok(await post({ action: "undo_sheet", questionIds: [stored.id] }));
  assert.deepEqual(env.db.list("terms/t1/sheet_answers"), []);
  assertChainOk(env);
});

// round 7 (review of PR 170): "sync" took an item whose program held a lone half (cleanItems checked only its length)
// and "undo" found a pick by the sha256 of an id with a lone half where the stored id has U+FFFD; both ended in a raw
// 500 on the emulator (tests/live-emulator.test.mjs). Every string field of every action of the choices route with a
// lone half is now refused in the action's words, before anything is read or written.
test("round 7: every action of the choices route refuses a lone half of a surrogate pair in any of its texts, in words, before anything is read or written", async () => {
  fresh();
  const { sameChoiceKey } = await import("./choices.ts");
  const item = (over = {}) => ({
    id: `BIDA|${sameChoiceKey(["90-707", "90-711"])}`,
    program: "BIDA",
    courses: ["90-707", "90-711"],
    options: [{ course: "90-707", title: "Stats A" }, { course: "90-711", title: "Stats B" }],
    sources: [{ file: "curriculum.xlsx", sheet: "Map", rows: [3], label: "Stats" }],
    ...over,
  });
  // a stored choice with a pick, and a stored question with an answer, for the set and undo actions to find
  ok(await post({ action: "sync", items: [item()] }));
  ok(await post({ action: "set", picks: [{ itemId: item().id, pick: "90-707" }] }));
  const q = cellQ("x00000001");
  ok(await post({ action: "sync_sheet", questions: [q], kinds: ["unreadable", "disagree"] }));
  ok(await post({ action: "set_sheet", answers: [{ questionId: q.id, answer: "exempt" }] }));
  const stored = () => ({ choices: env.db.read("terms/t1/choices/items"), picks: env.db.list("terms/t1/choice_decisions"), sheet: env.db.read("terms/t1/choices/sheet"), answers: env.db.list("terms/t1/sheet_answers") });
  const before = stored();
  const since = seqOf(env);
  const counted = async (body) => {
    const [reads, writes] = [env.db.reads, env.db.writes];
    const r = await post(body);
    return { status: r.status, error: r.json?.error, reads: env.db.reads - reads, writes: env.db.writes - writes };
  };
  const CHOICES = "choice items are not valid.";
  const SHEET = "exemption sheet questions are not valid.";
  const opt = (over) => q.options.map((o, i) => (i ? o : { ...o, ...over }));
  const cell = (over) => q.cells.map((c) => ({ ...c, ...over }));
  // [what, the request, a request of the same action refused before its transaction (its reads are the route's own), the words]
  const CASES = [
    ["sync: an item's program", { action: "sync", items: [item({ program: "B\ud800DA", id: `B\ud800DA|${sameChoiceKey(["90-707", "90-711"])}` })] }, { action: "sync", items: "none" }, CHOICES],
    ["sync: an option's title", { action: "sync", items: [item({ options: [{ course: "90-707", title: "Stats\udc00" }, { course: "90-711", title: "B" }] })] }, { action: "sync", items: "none" }, CHOICES],
    ["sync: a source's label", { action: "sync", items: [item({ sources: [{ file: "c.xlsx", sheet: "Map", rows: [3], label: "\ud83d" }] })] }, { action: "sync", items: "none" }, CHOICES],
    ["sync: the origin", { action: "sync", items: [item()], origin: { rows: 24, blocks: 9, note: "x\ud800" } }, { action: "sync", items: "none" }, CHOICES],
    ["set: an item id", { action: "set", picks: [{ itemId: `B\ud800DA|${sameChoiceKey(["90-707", "90-711"])}`, pick: "90-707" }] }, { action: "set", picks: [] }, CHOICES],
    ["set: a pick", { action: "set", picks: [{ itemId: item().id, pick: "90-707\ud800" }] }, { action: "set", picks: [] }, CHOICES],
    ["set: the scope", { action: "set", picks: [{ itemId: item().id, pick: "90-711" }], scope: "same\ud800" }, { action: "set", picks: [] }, CHOICES],
    ["undo: an item id", { action: "undo", itemIds: [item().id, `BIDA\udc00|${sameChoiceKey(["90-707", "90-711"])}`] }, { action: "undo", itemIds: [] }, CHOICES],
    ["sync_sheet: a label", { action: "sync_sheet", questions: [{ ...q, label: "Stat\ud83distics" }], kinds: ["unreadable", "disagree"] }, { action: "sync_sheet", questions: "none" }, SHEET],
    ["sync_sheet: an option's label", { action: "sync_sheet", questions: [{ ...q, options: opt({ label: "Exempt\udfff" }) }], kinds: ["unreadable", "disagree"] }, { action: "sync_sheet", questions: "none" }, SHEET],
    ["sync_sheet: a cell's section", { action: "sync_sheet", questions: [{ ...q, cells: cell({ section: "A\udc00" }) }], kinds: ["unreadable", "disagree"] }, { action: "sync_sheet", questions: "none" }, SHEET],
    ["sync_sheet: a cell's sheet", { action: "sync_sheet", questions: [{ ...q, cells: cell({ sheet: "S\ud800" }) }], kinds: ["unreadable", "disagree"] }, { action: "sync_sheet", questions: "none" }, SHEET],
    ["sync_sheet: what a cell names", { action: "sync_sheet", questions: [{ ...q, cells: cell({ named: "\ud800" }) }], kinds: ["unreadable", "disagree"] }, { action: "sync_sheet", questions: "none" }, SHEET],
    ["sync_sheet: a kind", { action: "sync_sheet", questions: [q], kinds: ["unreadable\ud800"] }, { action: "sync_sheet", questions: "none" }, SHEET],
    ["set_sheet: an answer", { action: "set_sheet", answers: [{ questionId: q.id, answer: "exempt\ud800" }] }, { action: "set_sheet", answers: [] }, SHEET],
    ["set_sheet: the scope", { action: "set_sheet", answers: [{ questionId: q.id, answer: "not_listed" }], scope: "same\ud800" }, { action: "set_sheet", answers: [] }, SHEET],
    ["undo_sheet: a question id", { action: "undo_sheet", questionIds: [q.id, "x00000001\udc00|90-707+90-711+90-777"] }, { action: "undo_sheet", questionIds: [] }, SHEET],
  ];
  for (const [what, body, early, words] of CASES) {
    const refused = await counted(early);
    assert.equal(refused.status, 400, `${what}: ${refused.error}`);
    assert.deepEqual(await counted(body), { status: 400, error: words, reads: refused.reads, writes: 0 }, what);
  }
  assert.deepEqual(stored(), before, "nothing stored changed");
  assert.equal(seqOf(env), since, "nothing logged");
  // the same requests without the half still work
  ok(await post({ action: "set", picks: [{ itemId: item().id, pick: "90-711" }] }));
  ok(await post({ action: "undo_sheet", questionIds: [q.id] }));
  assertChainOk(env);
});
