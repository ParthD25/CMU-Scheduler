// node --test src/lib/ask-privacy.test.mjs: 2026-11-20 (the owner's privacy design of 2026-11-19 late, SEC-009): the
// privacy layer on its own (src/lib/ask-privacy.ts), and the one hosted boundary that uses it (ask-model.ts):
//   - scrubbing: roster Andrew IDs (whole words, any case, inside JSON and schema enums), full names (as stored, accents
//     folded, "Last, First"), emails, token-shaped text a person typed, a name the term does not hold, a shared surname;
//   - the token map: random per call, unique within a call, never shown by JSON.stringify, util.inspect or Object.keys;
//     the last check refuses an ID glued inside another word, and nothing reaches the provider then;
//   - restoring replies: tokens back to Andrew IDs; a token never issued, or a raw roster ID or name, refused, with a
//     message that names no ID or token.
// Synthetic names and IDs only. The model stand-in is local: nothing leaves the machine.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { inspect } from "node:util";
import { after, test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { seedModelKey } = await import("./secrets-fixture.mjs");
const P = await import("./ask-privacy.ts");
const M = await import("./ask-model.ts");
const { asModelReply, assertNoIdentity, tok, fixedTokensOn, randomTokensOn } = await import("./ask-test-tokens.mjs");

const STUDENTS = [
  { andrewId: "zq1001", name: "Avery Quill", program: "MISM" },
  { andrewId: "zq1002", name: "José García", program: "MISM" },
  { andrewId: "zq1003", name: "Rowan Pike", program: "MSPPM" },
  { andrewId: "zq1004", name: "Tess Pike", program: "MSPPM" },
  { andrewId: "zq1005", name: "Okafor, Ngozi", program: "BIDA" },
  // a roster ID that is also a common course short name: replaced as a whole word only
  { andrewId: "ml", name: "Mo Lindqvist", program: "BIDA" },
  // review 2026-11-20: a name stored as one word
  { andrewId: "zq1006", name: "Madonna", program: "MISM" },
];
const CATALOG = {
  sections: [
    { key: "95-703 A", course: "95-703", title: "Database Management", short: "DB", meetings: [{ days: "MW", start: 540, end: 620, room: "HBH 1002" }] },
    { key: "90-718 A", course: "90-718", title: "Strategic Presentation Skills", short: "Negot" },
  ],
  programs: ["MISM", "MSPPM", "BIDA"],
};
const people = (typed = []) => ({ students: STUDENTS, typed, catalog: CATALOG });
const ids = (text) => [...text.matchAll(P.PRIVACY_TOKEN_RE)].map((m) => m[0]);

// ---------- scrubbing ----------
test("Andrew IDs are scrubbed case-insensitively and as whole words, in prose, in JSON and in a schema's enum values", () => {
  const c = P.openPrivacyCall(people());
  const out = c.scrubText('zq1001 and ZQ1003 sit in 95-703 A; {"andrewId":"zq1002"}; zq10010 is not one; zq1001-x neither');
  assert.doesNotMatch(out.replace("zq1001-x", ""), /(?<![\w-])zq100[123](?![\w-])/i, out);
  assert.equal(ids(out).length, 3);
  assert.match(out, /zq10010 is not one/, "a longer word is left alone");
  assert.match(out, /zq1001-x neither/, "a hyphenated word is left alone");
  const schema = c.scrubSchema({ type: "object", properties: { zq1001: { enum: ["zq1001", "zq1003", "BIDA"] } } });
  assert.deepEqual(Object.keys(schema.properties), ["zq1001"], "property names are kept");
  assert.equal(schema.properties.zq1001.enum[2], "BIDA");
  assert.deepEqual(schema.properties.zq1001.enum.slice(0, 2).map((v) => P.PRIVACY_TOKEN_RE.test(v) && ((P.PRIVACY_TOKEN_RE.lastIndex = 0), true)), [true, true]);
  // the same student, the same token, within one call
  assert.equal(c.scrubText("zq1001"), ids(out)[0]);
});

test("over-scrubbing is limited to whole words: a two-letter roster ID ('ml') is replaced where it stands alone, never inside 'html' or 'ML-based'", () => {
  const c = P.openPrivacyCall(people());
  const out = c.scrubText("ml asked about html and ML-based courses; ml.");
  assert.doesNotMatch(out, /^ml /);
  assert.match(out, /html/);
  assert.match(out, /ML-based/);
  assert.equal(ids(out).length, 2, "the stand-alone ID twice (the case of a course short name named in the risks)");
});

test("full names are scrubbed as stored, accent-folded and in 'Last, First' order; a name stored 'Last, First' too", () => {
  const c = P.openPrivacyCall(people());
  const out = c.scrubText("Avery Quill, José García, Jose Garcia, García, José, Quill, Avery, Ngozi Okafor, Okafor, Ngozi");
  assert.doesNotMatch(out, /Avery|Quill|Jos[eé]|Garc[ií]a|Ngozi|Okafor/, out);
  const t = ids(out);
  assert.equal(t.length, 7);
  assert.equal(new Set(t.slice(1, 4)).size, 1, "José García, folded and reversed: one student");
  assert.deepEqual([t[0], t[5]], [t[4], t[6]], "Avery Quill reversed; Ngozi Okafor both ways");
  c.assertClean(out);
});

test("emails: <id>@andrew.cmu.edu becomes the student's token, any other address 'an email address'", () => {
  const c = P.openPrivacyCall(people(["write to zq1001@andrew.cmu.edu or advisor@example.org"]));
  const out = c.scrubText("write to zq1001@andrew.cmu.edu or advisor@example.org; cc zq1003@cmu.edu");
  assert.doesNotMatch(out, /@/);
  assert.match(out, /or an email address/);
  assert.equal(ids(out).length, 2);
  assert.equal(ids(out)[0], c.scrubText("zq1001"));
});

test("token-shaped text a person typed becomes 'a code': no one can plant a token", () => {
  const c = P.openPrivacyCall(people(["move S_4821 and s_123456 to 95-703 A"]));
  const out = c.scrubText("Request:\nmove S_4821 and s_123456 to 95-703 A");
  assert.equal(out, "Request:\nmove a code and a code to 95-703 A");
  assert.throws(() => c.restore("S_4821"), (e) => P.isAskPrivacyError(e) && e.why === "forged_token");
});

test("a name the term does not hold, typed in the request, becomes 'a student', with no fragment of it left, wherever the request is repeated", () => {
  const typed = "Move Maxie Fennimore to 95-703 A and ask Dmitri Volkov why";
  const c = P.openPrivacyCall(people([typed]));
  const out = c.scrubText(`Request:\n${typed}\n\nRead from the request: ${JSON.stringify(typed)} · Maxie Fennimore`);
  assert.doesNotMatch(out, /Maxie|Fennimore|Dmitri|Volkov/, out);
  assert.match(out, /Move a student to 95-703 A and ask a student why/);
  // a course title, a program, a room, a day or a month is no name
  const c2 = P.openPrivacyCall(people(["Who in Database Management meets Monday in HBH 1002 for MISM in December"]));
  assert.equal(c2.scrubText("Who in Database Management meets Monday in HBH 1002 for MISM in December"), "Who in Database Management meets Monday in HBH 1002 for MISM in December");
  // an ID-like word that matches no one in the term
  const c3 = P.openPrivacyCall(people(["move zz9999 to 95-703 A"]));
  assert.equal(c3.scrubText("move zz9999 to 95-703 A"), "move a student to 95-703 A");
});

test("a surname several students share becomes 'one of several students'; a unique one becomes that student's token", () => {
  const c = P.openPrivacyCall(people(["move Pike to 95-703 A", "move Quill to 95-703 A"]));
  assert.equal(c.scrubText("move Pike to 95-703 A"), "move one of several students to 95-703 A");
  assert.equal(c.scrubText("move Quill to 95-703 A"), `move ${c.scrubText("zq1001")} to 95-703 A`);
});

test("review 2026-11-20: a roster student's first name or surname typed alone, in any case, becomes that student's token; a shared one 'one of several students'", () => {
  const typed = ["does Avery have a Friday class", "Why is Quill unplaced?", "how many classes does Pike have", "move avery quil to 95-703 A", "is jose in DB"];
  const c = P.openPrivacyCall(people(typed));
  const t1 = c.scrubText("zq1001");
  assert.equal(c.scrubText(typed[0]), `does ${t1} have a Friday class`);
  assert.equal(c.scrubText(typed[1]), `Why is ${t1} unplaced?`, "'Why' is no name and stays");
  assert.equal(c.scrubText(typed[2]), "how many classes does one of several students have");
  assert.equal(c.scrubText(typed[3]), `move ${t1} to 95-703 A`, "a lower-case first name and a typo of the surname: one token");
  assert.equal(c.scrubText(typed[4]), `is ${c.scrubText("zq1002")} in DB`, "accents folded, lower case");
  // the same word elsewhere in the prompt (the typed text quoted in part) goes too
  assert.doesNotMatch(c.scrubText(`Request: ${typed[0]}\nAbout: Avery`), /Avery/);
  for (const x of typed) c.assertClean(c.scrubText(x));
});

test("review 2026-11-20: a name word that is also plain English is read as a name only when typed with a capital", () => {
  const c = P.openPrivacyCall({ students: [{ andrewId: "zq2001", name: "Mark Ellery", program: "MISM" }], typed: ["mark final when Mark is placed"] });
  assert.equal(c.scrubText("mark final when Mark is placed"), `mark final when ${c.scrubText("zq2001")} is placed`);
});

test("review 2026-11-20: a name stored as one word is replaced as a whole word, never beside its token, and the last check refuses it", () => {
  const c = P.openPrivacyCall(people(["why does madonna have no section"]));
  const t6 = c.scrubText("zq1006");
  assert.equal(c.scrubText('{"andrewId":"zq1006","name":"Madonna","program":"MISM"}'), `{"andrewId":"${t6}","name":"${t6}","program":"MISM"}`);
  assert.equal(c.scrubText("why does madonna have no section"), `why does ${t6} have no section`);
  const c2 = P.openPrivacyCall(people());
  assert.equal(c2.scrubText("Madonnas and madonna-like"), "Madonnas and madonna-like", "only the whole word, typed with a capital, outside typed text");
  assert.throws(() => c.assertClean('{"name":"Madonna"}'), (e) => P.isAskPrivacyError(e) && e.why === "unsent");
  assert.doesNotThrow(() => c.assertClean("Madonnas"));
});

test("review 2026-11-20: an Andrew ID of letters only inside an ordinary word ('even' in 'uneven') does not refuse the call; beside '_' or a digit, or alone, it does", () => {
  const roster = ["even", "seat", "line", "chan", "token"].map((id, i) => ({ andrewId: id, name: `Zed Q${i}` }));
  const c = P.openPrivacyCall({ students: roster });
  const fixed = `${P.PRIVACY_SYSTEM_NOTE}\nE an uneven course; R a room past its seats; one line each; a change.`;
  assert.doesNotThrow(() => c.assertClean(c.scrubText(fixed)));
  for (const bad of ["see notes_even", "even2", "a seat_x", "line"]) assert.throws(() => c.assertClean(bad), (e) => e.why === "unsent", bad);
  // an ID with a digit still counts glued inside a word
  assert.throws(() => P.openPrivacyCall(people()).assertClean("see notes_zq1001x"), (e) => e.why === "unsent");
});

// ---------- the token map ----------
test("tokens are random per call (the test hook off): two calls on the same roster give different tokens; unique within a call", () => {
  randomTokensOn();
  const text = STUDENTS.map((s) => s.andrewId).join(" ");
  const a = ids(P.openPrivacyCall(people()).scrubText(text));
  const b = ids(P.openPrivacyCall(people()).scrubText(text));
  assert.equal(a.length, STUDENTS.length);
  assert.equal(new Set(a).size, a.length, "unique within a call");
  assert.notDeepEqual(a, b, "random per call");
  for (const t of a) assert.match(t, /^S_\d{4}$/, "four digits for a small roster");
  // a roster past 900 students: five digits
  const big = { students: Array.from({ length: 1200 }, (_, i) => ({ andrewId: `zb${String(i).padStart(5, "0")}` })) };
  assert.match(P.openPrivacyCall(big).scrubText("zb00007"), /^S_\d{5}$/);
});

test("the call object shows no map: JSON.stringify, util.inspect and Object.keys", () => {
  randomTokensOn();
  const c = P.openPrivacyCall(people(["move Avery Quill"]));
  const out = c.scrubText("zq1001 Avery Quill zq1002");
  const t = ids(out);
  for (const shown of [JSON.stringify(c), inspect(c, { showHidden: true, depth: 9 }), JSON.stringify(Object.keys(c)), JSON.stringify(Object.getOwnPropertyNames(c))]) {
    assert.doesNotMatch(shown, /zq100|Avery|Quill|S_\d/, shown);
    for (const x of t) assert.ok(!shown.includes(x));
  }
});

test("assertClean refuses an Andrew ID glued inside another word, or a full name, before anything is sent (unsent)", () => {
  const c = P.openPrivacyCall(people());
  assert.throws(() => c.assertClean("see notes_zq1001x"), (e) => P.isAskPrivacyError(e) && e.why === "unsent" && e.message === "A student's details were still in the prompt, so nothing was sent.");
  assert.throws(() => c.assertClean("AVERY  QUILL"), (e) => e.why === "unsent");
  assert.doesNotThrow(() => c.assertClean("ml is too short for the substring check; html stays"));
});

// ---------- restoring replies ----------
test("restore maps tokens back to Andrew IDs, in JSON and in free text, any case", () => {
  fixedTokensOn();
  const c = P.openPrivacyCall(people());
  c.scrubText("zq1001 zq1003");
  const reply = JSON.stringify({ intents: [{ kind: "move", andrewId: tok("zq1001"), to: "95-703 A" }], answer: `${tok("zq1003").toLowerCase()} is in B` });
  assert.deepEqual(JSON.parse(c.restore(reply)), { intents: [{ kind: "move", andrewId: "zq1001", to: "95-703 A" }], answer: "zq1003 is in B" });
  assert.equal(c.restore(asModelReply("zq1001 and zq1003", STUDENTS)), "zq1001 and zq1003");
  randomTokensOn();
});

test("a forged token (never issued in this call) is refused, and the message names no ID or token", () => {
  fixedTokensOn();
  const c = P.openPrivacyCall(people());
  c.scrubText("zq1001");
  for (const forged of ["S_4821", tok("zq1003"), "S_9999999"]) {
    assert.throws(
      () => c.restore(`{"intents":[{"andrewId":"${forged}"}]}`),
      (e) => P.isAskPrivacyError(e) && e.why === "forged_token" && e.message === "The model's answer named a student it was not given." && !/S_\d|zq/.test(e.message),
      forged,
    );
  }
  randomTokensOn();
});

test("a raw roster ID or full name in a reply is refused (raw_identity): the model was never given one", () => {
  const c = P.openPrivacyCall(people());
  c.scrubText("zq1001");
  for (const raw of ["zq1003 is in B", "ZQ1001", "Rowan Pike is in B", "Jose Garcia", "Garcia, Jose"]) {
    assert.throws(() => c.restore(raw), (e) => P.isAskPrivacyError(e) && e.why === "raw_identity" && !/zq|Pike|Garc/.test(e.message), raw);
  }
  assert.equal(c.restore("No student needs a change."), "No student needs a change.");
});

// ---------- the boundary (ask-model.ts) ----------
const model = { bodies: [], reply: "" };
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    model.bodies.push(body);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "msg_test", type: "message", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: model.reply }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } }));
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => server.close());
function fresh() {
  const env = installTestFirestore();
  fixedTokensOn();
  fx.seedWorld(env);
  seedModelKey(env);
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  Object.assign(model, { bodies: [], reply: "" });
  M.forgetAskStats();
  return env;
}
const SYS = "Answer from the rows. Avery Quill asked before.";
const PROMPT = 'Rows: zq1001 95-703 A; zq1002 (José García) 95-703 B; {"andrewId":"zq1003"}; contact zq1004@andrew.cmu.edu';

test("a hosted call without its roster is refused before anything is reserved or sent", async () => {
  const env = fresh();
  await assert.rejects(M.callAskModel({ system: SYS, prompt: PROMPT, workspaceId: "ws1" }), /An Ask model call needs its roster\./);
  assert.equal(model.bodies.length, 0);
  assert.equal(env.db.list("ask_budget").length, 0, "nothing reserved");
});

test("the provider receives tokens only, with the privacy note in front; the reply comes back with the Andrew IDs", async () => {
  fresh();
  model.reply = asModelReply('{"answer":"zq1001 and zq1003 can swap"}', STUDENTS);
  const out = await M.callAskModel({ system: SYS, prompt: PROMPT, workspaceId: "ws1", people: { students: STUDENTS, typed: ["Can zq1001 swap with zq1003?"] } });
  assert.deepEqual(out, { text: '{"answer":"zq1001 and zq1003 can swap"}', source: "model" });
  assert.equal(model.bodies.length, 1);
  assertNoIdentity(model.bodies, STUDENTS);
  const sent = JSON.parse(model.bodies[0]);
  const system = typeof sent.system === "string" ? sent.system : sent.system.map((b) => b.text).join("");
  assert.ok(system.startsWith(`${P.PRIVACY_SYSTEM_NOTE}\n`), "the note first");
  assert.match(JSON.stringify(sent.messages), new RegExp(tok("zq1003")));
});

test("a stand-in that names a token it was never given: refused (no answer read), and the settled charge is kept", async () => {
  const env = fresh();
  model.reply = '{"answer":"S_4821 should move"}';
  await assert.rejects(M.callAskModel({ system: SYS, prompt: PROMPT, workspaceId: "ws1", people: { students: STUDENTS } }), (e) => P.isAskPrivacyError(e) && e.why === "forged_token");
  const day = env.db.list("ask_budget")[0];
  assert.equal(day.calls, 1);
  assert.equal(day.inFlight, 0, "settled");
  // with the browser backup ready, the refusal becomes its offer, with the RAW prompt (it runs on the person's computer)
  const offer = M.localOfferOf(await M.callAskModel({ system: SYS, prompt: PROMPT, workspaceId: "ws1", people: { students: STUDENTS }, localOk: true }).catch((e) => e));
  assert.ok(offer);
  assert.deepEqual([offer.system, offer.prompt], [SYS, PROMPT]);
  assert.equal(M.askPromptHash(offer.system, offer.prompt), M.askPromptHash(SYS, PROMPT));
});

test("a prompt that still holds an ID glued inside a word is never sent (unsent)", async () => {
  const env = fresh();
  await assert.rejects(M.callAskModel({ system: SYS, prompt: "see file_zq1001_notes", workspaceId: "ws1", people: { students: STUDENTS } }), (e) => P.isAskPrivacyError(e) && e.why === "unsent");
  assert.equal(model.bodies.length, 0, "the provider stub receives nothing");
  assert.equal(env.db.list("ask_budget").length, 0, "nothing reserved");
});
