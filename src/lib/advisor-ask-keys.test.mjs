// node --test src/lib/advisor-ask-keys.test.mjs — round 9 (QA A6): the advisor Ask box sends on Enter only, never on
// Tab and never on the Enter that confirms an input method's composition; an empty or under-3-character question is
// refused before the hourly counter, in the browser and on the server (the REAL route on the in-memory Firestore).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const L = await import("./assistant-limits.ts");
const { ADVISOR_QUESTION_MAX, ADVISOR_ASK_PER_HOUR } = await import("./advisors.ts");
const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const ask = await import(new URL("../app/api/advisor/terms/[termId]/ask/route.ts", import.meta.url).href);

test("sendsOnKey: Enter sends; Shift+Enter, Tab, other keys and IME composition don't", () => {
  assert.equal(L.sendsOnKey({ key: "Enter" }), true);
  assert.equal(L.sendsOnKey({ key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 }), true);
  assert.equal(L.sendsOnKey({ key: "Enter", shiftKey: true }), false, "Shift+Enter is a new line");
  assert.equal(L.sendsOnKey({ key: "Tab" }), false, "Tab never sends");
  assert.equal(L.sendsOnKey({ key: "Tab", keyCode: 9 }), false);
  assert.equal(L.sendsOnKey({ key: "a" }), false);
  assert.equal(L.sendsOnKey({ key: "Enter", isComposing: true }), false, "composing");
  assert.equal(L.sendsOnKey({ key: "Enter", keyCode: 229 }), false, "keyCode 229 (composition in some browsers)");
  assert.equal(L.sendsOnKey({ key: "Process", keyCode: 229 }), false);
});

test("askQuestionError: empty, under 3 characters and over the max are refused; 3 characters pass", () => {
  assert.equal(L.ASK_QUESTION_MIN, 3);
  assert.equal(L.askQuestionError("", 500), "Type a question first.");
  assert.equal(L.askQuestionError("   \n ", 500), "Type a question first.");
  assert.equal(L.askQuestionError("ab", 500), "Type a question of at least 3 characters.");
  assert.equal(L.askQuestionError("  ab  ", 500), "Type a question of at least 3 characters.", "trimmed first");
  assert.equal(L.askQuestionError("abc", 500), null);
  assert.equal(L.askQuestionError("x".repeat(11), 10), "Type a question of at most 10 characters.");
});

test("the route refuses an empty or 2-character question with 400 before the hourly counter moves", async () => {
  const env = installTestFirestore();
  fx.seedWorld(env);
  forgetNoAccess("ann@school.edu");
  const post = (question) => fx.call(ask, "POST", { email: "ann@school.edu", params: { termId: "t1" }, body: { question } }, env);
  for (const q of ["", "  ", "ab", "?"]) {
    const r = await post(q);
    assert.equal(r.status, 400, `${JSON.stringify(q)}: ${r.text}`);
    assert.match(r.json.error, /Type a question/);
  }
  assert.equal(env.db.read("ask_rate/ann@school.edu"), undefined, "no hit was counted");
  const ok = await post("summary");
  assert.equal(ok.status, 200, ok.text);
  assert.equal(env.db.read("ask_rate/ann@school.edu").hits.length, 1, "a real question counts once");
  // the limit still bites at ADVISOR_ASK_PER_HOUR, short sends in between change nothing
  for (let i = 1; i < ADVISOR_ASK_PER_HOUR; i++) assert.equal((await post("summary")).status, 200);
  assert.equal((await post("ab")).status, 400, "still a 400, not a 429");
  assert.equal((await post("summary")).status, 429);
  assert.ok(ADVISOR_QUESTION_MAX > L.ASK_QUESTION_MIN);
});

test("the advisor page sends on Enter through sendsOnKey and checks the length before calling the server", () => {
  const src = readFileSync(new URL("../app/advisor/[termId]/page.tsx", import.meta.url), "utf8");
  assert.match(src, /onKeyDown=\{onKey\}/);
  assert.match(src, /sendsOnKey\(\{ key: e\.key, shiftKey: e\.shiftKey, isComposing: e\.nativeEvent\.isComposing, keyCode: e\.keyCode \}\)/);
  const send = src.slice(src.indexOf("const send = async (q: string)"), src.indexOf("const ask = (e: FormEvent)"));
  assert.ok(send.indexOf("askQuestionError(q, ADVISOR_QUESTION_MAX)") < send.indexOf("api.advisorAsk("), "checked before the call");
  assert.match(src, /disabled=\{busy \|\| question\.trim\(\)\.length < ASK_QUESTION_MIN\}/);
  assert.match(src, /Enter sends; Shift\+Enter starts a new line\./);
});
