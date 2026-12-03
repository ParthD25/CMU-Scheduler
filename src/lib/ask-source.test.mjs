// node --test src/lib/ask-source.test.mjs — review of PR 170 (2026-11-22): the line under a staff Ask answer says where
// it came from, and only a reading the route checked says "checked against the schedule" (a sentence of the app's own, with
// no plan, says "from the app"). A roster question is answered
// from the schedule's own records; an open question's reply is the model's own words, which nothing checks, so it may
// state a count the schedule contradicts: its line says it was not checked. Through the REAL staff Ask route on the
// in-memory Firestore, with a local stand-in for the hosted model (no key leaves the machine) and the backup's
// offer and reply as the browser sends them. Synthetic data (advisor-fixture.mjs).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
const { ASK_SOURCE_LABEL, askSourceOf, wordsSource } = await import("./ask-source.ts");
const { noModelHint, noModelQuestionsHint } = await import("./ask-plan.ts");
const route = await import(new URL("../app/api/assistant/ask/route.ts", import.meta.url).href);
const ROSTER = fx.dataset().students;

const CHECKED = "from the model, checked against the schedule";
const NOT_CHECKED = "written by the model, not checked against the schedule";
const APP = "from the app";
/** The line AskBox draws under a reply (its sourceOf, then ASK_SOURCE_LABEL). */
const lineOf = (r) => ASK_SOURCE_LABEL[askSourceOf(r.source)];

// ---------- the stand-in for the hosted model: one canned text ----------
const model = { reply: "", calls: 0 };
const server = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    model.calls++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: asModelReply(model.reply, ROSTER) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 900, output_tokens: 40 } }));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => {
  server.close();
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_BASE_URL;
});

let env;
/** The fixture world (term t1, run r1, version v1: 95-703 A holds x00000001, x00000002 and x00000101). `key`: a saved
 *  model key, so the stand-in answers; without one, only the backup on the person's computer can. */
function fresh({ key }) {
  env = installTestFirestore();
  fixedTokensOn();
  fx.seedWorld(env);
  forgetNoAccess(fx.ERIN);
  delete process.env.ANTHROPIC_API_KEY;
  if (key) seedModelKey(env, { key: "sk-ant-stored-key-0000000000" });
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  Object.assign(model, { reply: "", calls: 0 });
  M.forgetAskStats();
  S.forgetSecrets();
}
const post = async (body, email = fx.ERIN) => {
  env.db.unseed(`ask_rate/${email}`); // the hourly quota is not what these tests are about
  const r = await fx.call(route, "POST", { email, body: { termId: "t1", runId: "r1", versionId: "v1", ...body } }, env);
  assert.equal(r.status, 200, r.text);
  return r.json;
};
/** The backup's path: the first reply carries the offer; `text` goes back as the backup's answer to it. */
async function viaBackup(request, text, body = {}, email = fx.ERIN) {
  const first = await post({ request, localModel: true, ...body }, email);
  assert.ok(first.localModel, `${request}: the backup is offered the question`);
  return { first, final: await post({ request, localModel: true, localAnswer: { text, promptHash: first.localModel.promptHash }, ...body }, email) };
}

const ROSTER_Q = "how many students are in 95-703 A";
const OPEN_Q = "What should we prioritize for Ada Lovelace and Alan Turing? Turing asked me.";
// the model's reply to the open question, contradicting the schedule (95-703 A holds 3 students)
const WRONG = JSON.stringify({ answer: "95-703 A has 12 students in it, so it is well over its 3 seats." });
// a change in free words the typed forms don't read, and the model's reading of it (a plan the route checks)
const CHANGE = "x00000003 would do better in the afternoon section of 95-703, don't you think";
const CHANGE_READ = JSON.stringify({ intents: [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "best_feasible" }] });
const OWN_ERROR = JSON.stringify({ error: "95-703 A has 12 students, so nobody can move in." });

test("the lines: the schedule's own answer, a reading checked against it, the model's own words, which nothing checked, and the app's own sentences", () => {
  assert.deepEqual(ASK_SOURCE_LABEL, { rules: "from the schedule", model: CHECKED, local: CHECKED, model_words: NOT_CHECKED, local_words: NOT_CHECKED, app: APP });
  for (const s of ["rules", "model", "local", "model_words", "local_words", "app"]) assert.equal(askSourceOf(s), s);
  for (const s of [undefined, null, "", "toString", "data", 3]) assert.equal(askSourceOf(s), "rules", String(s));
  assert.deepEqual([wordsSource("model"), wordsSource("local")], ["model_words", "local_words"]);
  // AskBox draws the shared lines from ask-source.ts and keeps no wording of its own
  const box = readFileSync(new URL("../components/AskBox.tsx", import.meta.url), "utf8");
  assert.match(box, /const sourceOf = \(r: AskReply\): AskSource => askSourceOf\(r\.source\);/);
  assert.match(box, /\{ASK_SOURCE_LABEL\[t\.source\]\}/);
  assert.doesNotMatch(box, /checked against the schedule"/);
});

test("the hosted model: a roster question gives the recorded count from the schedule; an open question's words that contradict it say they were not checked; a plan from its reading is checked", async () => {
  fresh({ key: true });
  const roster = await post({ request: ROSTER_Q });
  assert.match(roster.answer, /95-703 A: 3 students/);
  assert.deepEqual([roster.source, roster.plan, lineOf(roster)], ["rules", null, "from the schedule"]);
  assert.equal(model.calls, 0, "a roster question never reaches the model");
  // the open question: the stand-in states 12 students where the schedule has 3
  model.reply = WRONG;
  const open = await post({ request: OPEN_Q });
  assert.equal(model.calls, 1);
  assert.equal(open.answer, "95-703 A has 12 students in it, so it is well over its 3 seats.");
  assert.deepEqual([open.source, open.plan, open.error, lineOf(open)], ["model_words", null, null, NOT_CHECKED]);
  // a change the model read: its plan's every row is checked, so its line still says so
  model.reply = CHANGE_READ;
  const change = await post({ request: CHANGE });
  assert.ok(change.plan?.rows.length, change.answer);
  assert.deepEqual([change.source, lineOf(change)], ["model", CHECKED]);
  // the model's own {"error"} words are its words too
  model.reply = OWN_ERROR;
  const own = await post({ request: CHANGE });
  assert.deepEqual([own.answer, own.plan, own.source, lineOf(own)], ["95-703 A has 12 students, so nobody can move in.", null, "model_words", NOT_CHECKED]);
  // an app sentence about the model's reading (a plan about a course the request doesn't name) is the app's, not the
  // model's words, and no plan: its line says it is the app's (review of PR 170: it said "checked against the schedule")
  model.reply = JSON.stringify({ intents: [{ kind: "move", andrewId: "x00000003", course: "95-891", to: "95-891 A" }] });
  const stray = await post({ request: CHANGE });
  assert.match(stray.answer, /^The model's plan was about 95-891/);
  assert.deepEqual([stray.plan, stray.source, lineOf(stray)], [null, "app", APP]);
});

// review of PR 170: the app's own sentences after a model read the request, with no plan to show, said "from the
// model, checked against the schedule". Each now says it is the app's; every reply with a plan keeps the checked line
// (a plan with nothing to apply too: its reading was checked against the schedule, which found nothing to do)
const APP_SENTENCES = [
  // the model's reply is no JSON the app can read, or JSON with nothing to plan in it
  ["a reply the app can't read", "sure thing!", /^I can't turn that into a change\. I can propose: /],
  ["an error with an empty plan", JSON.stringify({ error: "MODELWORDS nobody can move", intents: [] }), /^I can't turn that into a change\. I can propose: /],
  // a plan the app can't make
  ["a plan the app can't make", JSON.stringify({ intents: [{ kind: "bogus" }], answer: "MODELWORDS" }), /^Ask came back with a plan the app can't make; say it another way\.$/],
  // a plan the route refuses: the afternoon section of 95-703 is B, and the plan picked C
  ["a plan the route refuses", JSON.stringify({ intents: [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 C" }] }), /^The request doesn't name the section, but the plan picked 95-703 C\./],
];
const PLANS = [
  ["a plan", CHANGE_READ, 1, /^Here is the plan: 1 move\./],
  ["a plan with nothing to apply", JSON.stringify({ intents: [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 B" }] }), 0, /^Nothing to apply: x00000003 is already in 95-703 B\./],
];

test("review of PR 170: the app's own sentences after a model's reading say they are the app's, on both model paths; a plan keeps the checked line", async () => {
  for (const path of ["hosted", "backup"]) {
    for (const [what, text, says] of APP_SENTENCES) {
      fresh({ key: path === "hosted" });
      model.reply = text;
      const r = path === "hosted" ? await post({ request: CHANGE }) : (await viaBackup(CHANGE, text)).final;
      assert.match(r.answer, says, `${path}, ${what}`);
      assert.doesNotMatch(r.answer, /MODELWORDS/, `${path}, ${what}: none of the model's own words`);
      assert.deepEqual([r.plan, r.error, r.source, lineOf(r)], [null, null, "app", APP], `${path}, ${what}`);
    }
    for (const [what, text, rows, says] of PLANS) {
      fresh({ key: path === "hosted" });
      model.reply = text;
      const r = path === "hosted" ? await post({ request: CHANGE }) : (await viaBackup(CHANGE, text)).final;
      assert.match(r.answer, says, `${path}, ${what}`);
      assert.equal(r.plan?.rows.length, rows, `${path}, ${what}`);
      assert.deepEqual([r.source, lineOf(r)], [path === "hosted" ? "model" : "local", CHECKED], `${path}, ${what}`);
    }
  }
});

// round 6 (review of PR 170): a fact the app reads from the term's own data before any model is asked
// (assistant-scope.ts askRefusal) said "from the app" when a change or a "could …" question reached the model's step,
// while the same fact on the other paths said "from the schedule". No model read these, so they are the schedule's.
const FACTS = [
  ["a section the term doesn't have", "x00000003 would do better in 95-703 Z, don't you think", "95-703 Z isn't a section this term"],
  ["a course the term doesn't have", "x00000003 would do better in 99-999, don't you think", "99-999 isn't a course this term"],
  ["a student the term doesn't have", "x99999999 would do better in 95-703 C, don't you think", "x99999999 isn't in this term"],
  ["a course the student doesn't take", "x00000003 would do better in 93-801 A, don't you think", "x00000003 isn't enrolled in 93-801 this term"],
  ["a question about one", "could x00000003 move to 93-801 A?", "x00000003 isn't enrolled in 93-801 this term"],
];

test("round 6: a fact read from the term before any model is asked says it is the schedule's, on both model paths, and asks no model", async () => {
  for (const path of ["hosted", "backup"]) {
    for (const [what, request, says] of FACTS) {
      fresh({ key: path === "hosted" });
      model.reply = JSON.stringify({ answer: "MODELWORDS" });
      const r = await post({ request, ...(path === "backup" ? { localModel: true } : {}) });
      assert.deepEqual([r.answer, r.plan, r.error, r.source, lineOf(r)], [says, null, null, "rules", "from the schedule"], `${path}, ${what}`);
      assert.equal(r.localModel, undefined, `${path}, ${what}: nothing is offered to the backup`);
      assert.equal(model.calls, 0, `${path}, ${what}: no model is asked`);
    }
  }
  // the same kind of fact on the analysis path, answered from the schedule's own data, says the same
  fresh({ key: true });
  const why = await post({ request: "why is 95-703 Z so full?" });
  assert.match(why.answer, /95-703 Z is not a section on file this term/);
  assert.deepEqual([why.source, lineOf(why), model.calls], ["rules", "from the schedule", 0]);
});

// round 7 (review of PR 170): after a model read a change into the request, the app's own sentence that shows no plan
// said "from the schedule": "That reads as a question", another term, read-only access, an old run or version, a term
// that isn't open, and the hint when a question that wants reasons got no answer. Each is the app's, on both model
// paths; the same sentence said before any model read the request (a typed change) stays the schedule's.
const VERA = "vera@school.edu"; // Read only for the whole app, a member of ws1
function viewer() {
  env.seed(`access/${VERA}`, { role: "viewer", name: "Vera Viewer", addedBy: fx.SUPER, addedAt: fx.past(100), updatedBy: fx.SUPER, updatedAt: fx.past(100) });
  env.seed(`workspaces/ws1/members/${VERA}`, { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(100) });
  env.seed(`users/${VERA}`, { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(100), updatedAt: fx.past(100) });
  forgetNoAccess(VERA);
}
const termIs = (status) => env.seed("terms/t1", { ...env.db.read("terms/t1"), status, finalRunId: "r1" });
// the stored past year (Fall 2025), asked about by Ed: the terms a request can name are kept a minute per person
// (store.ts listTermRefs), and Erin's list, read by the tests above, has no Fall 2025
const pastTerm = () => fx.seedPastTerm(env);
const none = () => {};
// [what, request, the world, the request's runId / versionId, who asks, the app's sentence]
const AFTER_A_READING = [
  ["a question", "could x00000003 move to a different section of 95-703?", none, {}, fx.ERIN, "That reads as a question, so nothing is planned. I can make this a plan if you ask for the change itself (for example: move … to …)."],
  ["another term", "what do you make of the BIDA students in Fall 2025", pastTerm, {}, fx.ED, "Changes are made on the term on screen (Fall 2027); Fall 2025 is final."],
  ["read-only access", CHANGE, viewer, {}, VERA, "You have read-only access, so Ask can't propose changes. Ask an editor to make this one."],
  ["a run that is not the working run", CHANGE, none, { runId: "r0" }, fx.ERIN, "Plans are made on the working run; the run on screen is not it. Open the working run first."],
  ["an older version", CHANGE, none, { versionId: "v0" }, fx.ERIN, "Plans are made on the latest version, v1; this page shows an older one. Reload the page, then ask again."],
  ["a final term", CHANGE, () => termIs("final"), {}, fx.ERIN, "This term is final, so Ask doesn't propose changes. An admin can take it back from final first with Undo final (admin) on Export."],
  ["an archived term", CHANGE, () => termIs("archived"), {}, fx.ERIN, "This term is archived, so Ask doesn't propose changes."],
  // round 8: the hint after a model read says neither "without a model" nor "adds a model key" (ask-plan.ts HintPath "read")
  ["a question that wants reasons, the schedule can't answer", "what are my options for the BIDA students?", none, {}, fx.ERIN, noModelHint(false, true, "read")],
  ["one about another term", "why are the BIDA students in Fall 2025 placed like that?", pastTerm, {}, fx.ED, noModelQuestionsHint(true, "read")],
];

test("round 7: the app's own sentence after a model read a change into the request, with no plan, says it is the app's, on both model paths", async () => {
  for (const path of ["hosted", "backup"]) {
    for (const [what, request, world, body, email, says] of AFTER_A_READING) {
      fresh({ key: path === "hosted" });
      world();
      model.reply = CHANGE_READ;
      const r = path === "hosted" ? await post({ request, ...body }, email) : (await viaBackup(request, CHANGE_READ, body, email)).final;
      if (typeof says === "string") assert.equal(r.answer, says, `${path}, ${what}`);
      else assert.match(r.answer, says, `${path}, ${what}`);
      assert.deepEqual([r.plan, r.error, r.source, lineOf(r)], [null, null, "app", APP], `${path}, ${what}`);
      assert.equal(model.calls, path === "hosted" ? 1 : 0, `${path}, ${what}: the model read it`);
    }
  }
});

// the same sentences said before any model read the request: a typed change, refused by its own gates
const TYPED = "move x00000003 95-703 to 95-703 B";
const BEFORE_A_READING = [
  ["another term", `${TYPED} in Fall 2025`, pastTerm, {}, fx.ED, "Changes are made on the term on screen (Fall 2027); Fall 2025 is final."],
  ["read-only access", TYPED, viewer, {}, VERA, "You have read-only access, so Ask can't propose changes. Ask an editor to make this one."],
  ["a run that is not the working run", TYPED, none, { runId: "r0" }, fx.ERIN, "Plans are made on the working run; the run on screen is not it. Open the working run first."],
  ["an older version", TYPED, none, { versionId: "v0" }, fx.ERIN, "Plans are made on the latest version, v1; this page shows an older one. Reload the page, then ask again."],
  ["a final term", TYPED, () => termIs("final"), {}, fx.ERIN, "This term is final, so Ask doesn't propose changes. An admin can take it back from final first with Undo final (admin) on Export."],
];

test("round 7: the same sentences said before any model read the request (a typed change) say they are from the app and ask no model", async () => {
  for (const local of [false, true]) {
    for (const [what, request, world, body, email, says] of BEFORE_A_READING) {
      fresh({ key: !local });
      world();
      model.reply = CHANGE_READ;
      const r = await post({ request, ...body, ...(local ? { localModel: true } : {}) }, email);
      assert.deepEqual([r.answer, r.plan, r.error, r.source, lineOf(r)], [says, null, null, "app", APP], `${local ? "backup" : "hosted"}, ${what}`);
      assert.equal(r.localModel, undefined, `${what}: nothing is offered to the backup`);
      assert.equal(model.calls, 0, `${what}: no model is asked`);
    }
  }
});

test("round 6: translateAskIntents marks what it says before any model read the request (unread), and never a sentence about a model's reading", async () => {
  const AA = await import("./assistant-ask.ts");
  const { OPEN_UNAVAILABLE } = await import("./ask-auto.ts");
  const catalog = { students: [{ andrewId: "x00000001", program: "BIDA" }], sections: [{ key: "95-703 A", course: "95-703", section: "A", capacity: 30 }], programs: ["BIDA"] };
  const ask = (request, context = "") => AA.translateAskIntents(request, catalog, [], [["x00000001", "95-703", "95-703 A", false]], context, [], null, { workspaceId: "ws1", localOk: false, people: { students: catalog.students } });
  fresh({ key: false });
  const noKey = await ask("how full is 95-703 A");
  assert.deepEqual([noKey.error, noKey.unread], [M.ASK_NOT_CONFIGURED, true], "no key");
  fresh({ key: true });
  const fact = await ask("move x00000001 to 95-703 Z");
  assert.deepEqual([fact.error, fact.unread], ["95-703 Z isn't a section this term", true], "a fact read from the term");
  const big = await ask("how full is 95-703 A", "x".repeat(4 * 21_000));
  assert.match(big.error ?? "", /^That request is too large for Ask/);
  assert.deepEqual([big.tooLarge, big.unread], [true, true], "too large to send");
  // an ID glued inside a word is still in the prompt, so the privacy layer sends nothing (ask-privacy.ts "unsent")
  const unsent = await ask("how full is 95-703 A", "see file_x00000001_notes");
  assert.deepEqual([unsent.error, unsent.unread], [OPEN_UNAVAILABLE, true], "a prompt the privacy layer would not send");
  assert.equal(model.calls, 0, "none of these reached the model");
  // what a model read is never unread: its own words, a reply the app can't read, a plan the app can't make
  for (const [what, reply] of [["its own words", JSON.stringify({ error: "MODELWORDS" })], ["a reply the app can't read", "sure thing!"], ["a plan the app can't make", JSON.stringify({ intents: [{ kind: "bogus" }] })]]) {
    model.reply = reply;
    const r = await ask("how full is 95-703 A");
    assert.ok(r.error, what);
    assert.equal(r.unread, undefined, what);
  }
  assert.equal(model.calls, 3, "each of those was read by the model");
});

test("the backup on the person's computer: the same lines for its answer, its plan and its own words", async () => {
  fresh({ key: false });
  // the roster question needs no model at all
  const roster = await post({ request: ROSTER_Q, localModel: true });
  assert.deepEqual([roster.source, roster.localModel, lineOf(roster)], ["rules", undefined, "from the schedule"]);
  // the open question: offered to the backup, whose answer contradicts the schedule
  const open = await viaBackup(OPEN_Q, WRONG);
  assert.equal(open.first.source, "app", "the reply shown while the backup works is app guidance");
  assert.equal(open.final.answer, "95-703 A has 12 students in it, so it is well over its 3 seats.");
  assert.deepEqual([open.final.source, open.final.plan, lineOf(open.final)], ["local_words", null, NOT_CHECKED]);
  // its plan is checked like Ask's own model's
  const change = await viaBackup(CHANGE, CHANGE_READ);
  assert.ok(change.final.plan?.rows.length, change.final.answer);
  assert.deepEqual([change.final.source, lineOf(change.final)], ["local", CHECKED]);
  // and its own {"error"} words are its words
  const own = await viaBackup(CHANGE, OWN_ERROR);
  assert.deepEqual([own.final.answer, own.final.source, lineOf(own.final)], ["95-703 A has 12 students, so nobody can move in.", "local_words", NOT_CHECKED]);
});

test("round 9 (review of round 8): the advisor's Ask page says which answers the model wrote, in staff Ask's words, and keeps the schedule's own answers as they were", async () => {
  const { advisorWordsLine } = await import("./ask-source.ts");
  const advisorRoute = await import(new URL("../app/api/advisor/terms/[termId]/ask/route.ts", import.meta.url).href);
  const ANN = "ann@school.edu"; // a BIDA advisor of the fixture world
  const ask = async (question) => {
    forgetNoAccess(ANN);
    const r = await fx.call(advisorRoute, "POST", { email: ANN, params: { termId: "t1" }, body: { question } }, env);
    assert.equal(r.status, 200, r.text);
    return r.json;
  };
  // an open question the schedule's answers leave to the model: its answer names rows the advisor was sent (so it is
  // kept), and a count the schedule contradicts (95-703 A holds 3 of 3): the model wrote it, nothing checked it
  fresh({ key: true });
  model.reply = JSON.stringify({ answer: "95-703 A has 9 students and 0 free seats; x00000001 is one of them." });
  let a = await ask("which of my students has the earliest class on Monday?");
  assert.deepEqual([a.source, a.citations, model.calls], ["model", ["95-703 A", "x00000001"], 1]);
  assert.equal(advisorWordsLine(a), NOT_CHECKED);
  // the schedule's own answer: no such line, its rows as before ("From: …")
  fresh({ key: true });
  a = await ask("who is in 95-703 A");
  assert.deepEqual([a.source, advisorWordsLine(a), model.calls], ["data", null, 0]);
  assert.ok(a.citations.length > 0);
  // a model's answer that cites no row is not kept: the app's own sentence, no line
  fresh({ key: true });
  model.reply = JSON.stringify({ answer: "About a dozen of them." });
  a = await ask("which of my students has the earliest class on Monday?");
  assert.deepEqual([a.source, a.citations, advisorWordsLine(a)], ["model", [], null]);
  // a change the model proposed is checked as a typed one is: no line
  assert.equal(advisorWordsLine({ source: "model", citations: [], proposals: [{}] }), null);
  // the page draws it, and names the model's rows as the rows it names, not where the answer is from
  const page = readFileSync(new URL("../app/advisor/[termId]/page.tsx", import.meta.url), "utf8");
  assert.match(page, /\{advisorWordsLine\(a\) && <p className="tiny muted">\{advisorWordsLine\(a\)\}<\/p>\}/);
  assert.match(page, /\{advisorWordsLine\(a\) \? "Rows it names: " : "From: "\}/);
});
