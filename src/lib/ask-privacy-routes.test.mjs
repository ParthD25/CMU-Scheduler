// node --test src/lib/ask-privacy-routes.test.mjs: 2026-11-20 (the owner's privacy design of 2026-11-19 late, SEC-009):
// every hosted Ask path, through the REAL routes on the in-memory Firestore, against recording stand-ins for Groq (the
// test hooks' groqBaseUrl) and Anthropic (ANTHROPIC_BASE_URL): nothing leaves the machine.
//   - the staff Ask's change, its question about another term, its analysis question, a typed change with an unknown
//     "who", the advisor's open question and the advisor's Auto change: no raw Andrew ID, name or email reaches either
//     provider (assertNoIdentity over every request body);
//   - what the person sees carries the real Andrew IDs (the reply mapped back on the server);
//   - a stand-in that answers with a token it was never given: the staff Ask says OPEN_UNAVAILABLE, the advisor
//     MODEL_UNAVAILABLE;
//   - the prompt offered to the browser backup is the raw prompt, and its hash binds that raw prompt.
//   - the build check (build-check.ts, the second part of this design): its summary goes as tokens, the suggestions come
//     back with the real Andrew IDs, and a forged token answers why "unreadable".
// Synthetic fixture data only.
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
const AA = await import("./assistant-ask.ts");
const Q = await import("./advisor-ask.ts");
const P = await import("./ask-plan.ts");
const { OPEN_UNAVAILABLE } = await import("./ask-auto.ts");
const { asModelReply, assertNoIdentity, tok, fixedTokensOn } = await import("./ask-test-tokens.mjs");
const route = await import(new URL("../app/api/assistant/ask/route.ts", import.meta.url).href);
const advisorRoute = await import(new URL("../app/api/advisor/terms/[termId]/ask/route.ts", import.meta.url).href);
const checkRoute = await import(new URL("../app/api/terms/[termId]/check/route.ts", import.meta.url).href);

const ROSTER = fx.dataset().students;
const GROQ = `gsk_${"p9Q8r7S6".repeat(6)}0000`;
const ANTHROPIC = "sk-ant-privacy-test-key-0000000000";
const EDIE = "edie@school.edu"; // advisor, BIDA, Can edit
const ANN = "ann@school.edu"; // advisor, BIDA, read only

// ---------- the stand-ins: every body recorded as text, one canned reply each ----------
const stub = { bodies: [], reply: "", status: 200 };
const groqServer = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    stub.bodies.push(body);
    if (stub.status !== 200) {
      res.writeHead(stub.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "stand-in", type: "server_error" } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "chatcmpl-test", object: "chat.completion", created: 1, model: "openai/gpt-oss-120b", choices: [{ index: 0, message: { role: "assistant", content: stub.reply }, finish_reason: "stop" }], usage: { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940 } }));
  });
});
const anthropicServer = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    stub.bodies.push(body);
    if (stub.status !== 200) {
      res.writeHead(stub.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "stand-in" } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: stub.reply }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 900, output_tokens: 40 } }));
  });
});
// the engine's op "check" for the build check: the two unplaced 95-891 requests, and every candidate kept
const engineServer = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const b = JSON.parse(body);
    const fig = { unplaced: 2, clashes: 0, uneven: 0, room_over: 0, max_over: 0, long_days: 0, friday: 0 };
    res.writeHead(200, { "content-type": "application/json" });
    if (b.mode === "facts") {
      const options = [{ key: "95-891 A", times: "TR 9:00AM-10:20AM", free: 8 }];
      const unplaced = ["x00000003", "x00000004"].map((andrew_id) => ({ andrew_id, course: "95-891", reason: "no seat", options }));
      res.end(JSON.stringify({ figures: fig, facts: { unplaced, uneven: [], rooms: [], long_days: [], friday: [], questions: [], totals: { unplaced: 2 } } }));
      return;
    }
    res.end(JSON.stringify({ base: fig, accepted: b.candidates.map((c) => ({ id: c.id, before: fig, after: { ...fig, unplaced: 1 }, gaps: [], rooms: [] })), rejected: [] }));
  });
});
for (const s of [groqServer, anthropicServer, engineServer]) await new Promise((resolve) => s.listen(0, "127.0.0.1", resolve));
after(() => {
  groqServer.close();
  anthropicServer.close();
  engineServer.close();
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ENGINE_URL;
});

let env;
/** The fixture world (and its past term, for a question about another term) with one model key: Groq's or Anthropic's. */
function fresh(provider) {
  env = installTestFirestore();
  fixedTokensOn();
  fx.seedWorld(env);
  fx.seedPastTerm(env);
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: false, name: "Edie Advisor" }));
  for (const e of [fx.ERIN, EDIE, ANN]) forgetNoAccess(e);
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.GROQ_API_KEY;
  if (provider === "groq") seedModelKey(env, { key: GROQ });
  else process.env.ANTHROPIC_API_KEY = ANTHROPIC;
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${anthropicServer.address().port}/v1`;
  globalThis.__schedulerTestHooks.groqBaseUrl = `http://127.0.0.1:${groqServer.address().port}/openai/v1`;
  process.env.ENGINE_URL = `http://127.0.0.1:${engineServer.address().port}/api/engine`;
  Object.assign(stub, { bodies: [], reply: "", status: 200 });
  M.forgetAskStats();
  S.forgetSecrets();
}
const staff = async (request, extra = {}) => {
  env.db.unseed(`ask_rate/${fx.ERIN}`);
  const r = await fx.call(route, "POST", { email: fx.ERIN, body: { request, termId: "t1", runId: "r1", versionId: "v1", ...extra } }, env);
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const advisor = async (email, question, auto = false) => {
  env.db.unseed(`ask_rate/${email}`);
  const r = await fx.call(advisorRoute, "POST", { email, params: { termId: "t1" }, body: { question, auto } }, env);
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const buildCheck = async () => {
  env.db.unseed(`ask_rate/${fx.ERIN}`);
  const r = await fx.call(checkRoute, "POST", { email: fx.ERIN, params: { termId: "t1" }, body: { runId: "r1", versionId: "v1" } }, env);
  assert.equal(r.status, 200, r.text);
  return r.json;
};
/** The canned reply as a model would write it: the students by token. */
const says = (text) => (stub.reply = asModelReply(text, ROSTER));

const CHANGE = "x00000003 would do better in the afternoon section of 95-703, don't you think";
const CHANGE_REPLY = JSON.stringify({ intents: [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "best_feasible" }] });

for (const provider of ["groq", "anthropic"]) {
  test(`${provider}: every staff and advisor path sends tokens only, and the person sees the real Andrew IDs`, async () => {
    fresh(provider);
    // the staff Ask's change: a free-words request the typed forms don't read
    says(CHANGE_REPLY);
    const change = await staff(CHANGE);
    assert.equal(change.source, "model", change.answer);
    assert.deepEqual(change.plan.rows.map((r) => r.student), ["x00000003"], "the plan carries the real Andrew ID");
    // a question about another term (its rows go too)
    says(JSON.stringify({ answer: "x00000003 sat in 95-891 A in Fall 2025." }));
    const other = await staff("how was Fall 2025 different for x00000003@andrew.cmu.edu and Ada Lovelace");
    assert.equal(other.answer, "x00000003 sat in 95-891 A in Fall 2025.");
    // an analysis question
    says(JSON.stringify({ answer: "x00000003 and x00000004 have no seat in 95-891." }));
    const why = await staff("What should we prioritize for BIDA?");
    assert.equal(why.answer, "x00000003 and x00000004 have no seat in 95-891.");
    // a typed change whose "who" the term doesn't hold: never sent
    const before = stub.bodies.length;
    const maxie = await staff("Move Maxie to 95-703 C");
    assert.equal(maxie.answer, P.NOT_IN_TERM("Maxie", { term: "Fall 2027", run: 1 }));
    assert.equal(stub.bodies.length, before, "no request for an unknown who");
    // the advisor's open question
    says("Yes: both are in 95-703 A. Rows: x00000001 95-703 A, x00000002 95-703 A");
    const q = await advisor(ANN, "Do Ada Lovelace and Grace Hopper share a class?");
    assert.equal(q.source, "model", q.answer);
    assert.equal(q.answer, "Yes: both are in 95-703 A. Rows: x00000001 95-703 A, x00000002 95-703 A");
    // the advisor's Auto change
    says(JSON.stringify({ actions: [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 C" }] }));
    const auto = await advisor(EDIE, "move x00000003 into an afternoon section of 95-703 please", true);
    assert.deepEqual(auto.proposals?.map((p) => [p.student, p.to]), [["x00000003", "95-703 C"]], JSON.stringify(auto));
    // what every provider request held: tokens, never an ID, a name (the fixture's names include a prompt injection
    // stored as a name, which goes as a token too) or an email
    assert.equal(stub.bodies.length, 5);
    assertNoIdentity(stub.bodies, ROSTER);
    assert.ok(!stub.bodies.some((b) => b.includes("Maxie")), "'Maxie' is in no recorded body");
    assert.ok(stub.bodies.some((b) => b.includes(tok("x00000003"))), "the students go as tokens");
    assert.ok(stub.bodies.every((b) => b.includes("Students appear only as tokens like S_4821")), "the note on every call");
  });

  test(`${provider}: the build check sends its summary as tokens and shows the real Andrew IDs; a forged token is unreadable`, async () => {
    fresh(provider);
    says(JSON.stringify({ proposals: [{ kind: "place", student: "x00000004", course: "95-891", to: "95-891 A", reason: "x00000004 fits there." }] }));
    const ok = await buildCheck();
    assert.equal(ok.ran, true, JSON.stringify(ok));
    assert.deepEqual(ok.proposals.map((p) => p.text), ["Place Alan Turing (x00000004) in 95-891 A."]);
    assert.equal(ok.proposals[0].reason, "", "the model’s explanation is withheld");
    assert.doesNotMatch(JSON.stringify(ok.proposals), /fits there/);
    assert.equal(stub.bodies.length, 1);
    assertNoIdentity(stub.bodies, ROSTER);
    assert.ok(stub.bodies[0].includes(tok("x00000004")));
    stub.reply = JSON.stringify({ proposals: [{ kind: "place", student: "S_4821", course: "95-891", to: "95-891 A", reason: "r" }] });
    assert.deepEqual(await buildCheck(), { ran: false, why: "unreadable" });
    assertNoIdentity(stub.bodies, ROSTER);
  });

  test(`${provider}: a reply naming a token it was never given is refused: OPEN_UNAVAILABLE for staff, MODEL_UNAVAILABLE for the advisor`, async () => {
    fresh(provider);
    stub.reply = JSON.stringify({ intents: [{ kind: "move", andrewId: "S_4821", course: "95-703", to: "best_feasible" }] });
    const change = await staff(CHANGE);
    assert.equal(change.plan, null);
    assert.equal(change.answer, OPEN_UNAVAILABLE);
    stub.reply = JSON.stringify({ actions: [{ kind: "move", andrewId: "S_4821", course: "95-703", to: "95-703 C" }] });
    const auto = await advisor(EDIE, "move x00000003 into an afternoon section of 95-703 please", true);
    assert.equal(auto.proposals, undefined);
    assert.equal(auto.answer, OPEN_UNAVAILABLE);
    stub.reply = "S_4821 shares a class with S_1234. Rows: S_4821 95-703 A";
    const q = await advisor(ANN, "Do Ada Lovelace and Grace Hopper share a class?");
    assert.equal(q.answer, Q.MODEL_UNAVAILABLE);
    for (const r of [change, auto, q]) assert.doesNotMatch(JSON.stringify(r), /S_4821|S_1234/, "no token in what the person sees");
  });
}

test("review 2026-11-20: a question naming a student by first name or surname alone, in any case, sends that student as a token, never the name (the advisor's question and the staff analysis question)", async () => {
  fresh("anthropic");
  const asked = [
    ...["Do Ada Lovelace and Alan Turing share a class, or does Ada meet alone?", "Do Ada Lovelace and Alan Turing share a class? lovelace asked me", "Do Ada Lovelace and Alan Turing share a class? ada lovelac wrote in"].map((q) => [q, () => advisor(ANN, q), "model"]),
    ["What should we prioritize for Ada Lovelace and Alan Turing? Turing asked me.", () => staff("What should we prioritize for Ada Lovelace and Alan Turing? Turing asked me."), "model_words"],
  ];
  for (const [question, send, source] of asked) {
    says(JSON.stringify({ answer: "x00000001 is in 95-703 A and 95-891 A." }));
    const before = stub.bodies.length;
    const r = await send();
    assert.equal(stub.bodies.length, before + 1, `${question}: the model was asked`);
    assert.equal(r.source, source, question);
    assert.doesNotMatch(stub.bodies[before], /\bada\b|lovelac|turing/i, question);
  }
  assertNoIdentity(stub.bodies, ROSTER);
});

test("the prompt offered to the browser backup is the raw prompt, and its hash binds that raw prompt", async () => {
  fresh("anthropic");
  stub.status = 500; // the hosted model fails, so the backup is offered the question
  const first = await staff(CHANGE, { localModel: true });
  assert.ok(first.localModel, JSON.stringify(first));
  assert.equal(first.localModel.system, AA.STAFF_SYSTEM, "no privacy note: it runs on the person's computer");
  assert.match(first.localModel.prompt, /x00000003/, "the raw Andrew IDs");
  assert.equal(first.localModel.promptHash, M.askPromptHash(AA.STAFF_SYSTEM, first.localModel.prompt));
  // what the hosted provider was sent held tokens only
  assert.ok(stub.bodies.length >= 1);
  assertNoIdentity(stub.bodies, ROSTER);
  // the backup's answer, in Andrew IDs, comes back and plans
  const final = await staff(CHANGE, { localModel: true, localAnswer: { text: CHANGE_REPLY, promptHash: first.localModel.promptHash } });
  assert.equal(final.source, "local", final.answer);
  assert.deepEqual(final.plan.rows.map((r) => r.student), ["x00000003"]);
});
