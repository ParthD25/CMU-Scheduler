// node --test src/lib/ask-hints.test.mjs — round 8 (review of PR 170): the hint that lists Ask's typed forms ends on
// words true of the path it is said on (ask-plan.ts HintPath). Before, every path said "without a model ... the App
// owner adds a model key", untrue after a model read the request, while the model is set up but unavailable, and while
// it is switched off on purpose. The route's own paths are pinned where they run (ask-takeover, ask-model, ask-auto,
// ask-source and ask-staff-route tests); here, each hint's words and the route's choice of path.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const P = await import("./ask-plan.ts");
const CHANGES =
  "move <student> <course> to <section> · move <Andrew ID>, <Andrew ID> from <course> <section> to <section> · move <student> to a different section of <course> · put <student> in <course> <section> · move every <program> student in <section> to <section> · drop <course> for every <program> student · fix all the time conflicts in <program> · set <room> to <seats> seats · add room <room> with <seats> seats · remove room <room>";
const QUESTIONS = "schedule <Andrew ID or name> · sections <course> · who is in <section> · who is in both <course> and <course> · needs attention · full · summary · what rooms do we have · how many seats does <room> have";
const TERMS = "how many <program> students took <course> in <term> · who was in <section> last fall · compare <term> with this year";
const ADD_A_KEY = "For anything else in free words, the App owner adds a model key under Settings › Model key (or sets one on the server).";
const OFF = "Ask's model is switched off, so Ask can't read anything else in free words.";
const NOT_READ = "I couldn't turn that into a change or an answer.";

test("round 8: each hint's words, on each path: no key, switched off, unavailable, read with nothing to show", () => {
  const want = {
    no_key: [`I can do typed changes without a model: ${CHANGES}. ${ADD_A_KEY}`, `I can answer from the stored schedules without a model: ${QUESTIONS} · ${TERMS}. ${ADD_A_KEY}`, `I can answer from the stored schedule without a model: ${QUESTIONS}. ${ADD_A_KEY}`],
    off: [`I can do typed changes without a model: ${CHANGES}. ${OFF}`, `I can answer from the stored schedules without a model: ${QUESTIONS} · ${TERMS}. ${OFF}`, `I can answer from the stored schedule without a model: ${QUESTIONS}. ${OFF}`],
    down: [`I can do typed changes without a model: ${CHANGES}.`, `I can answer from the stored schedules without a model: ${QUESTIONS} · ${TERMS}.`, `I can answer from the stored schedule without a model: ${QUESTIONS}.`],
    read: [`${NOT_READ} These typed changes work: ${CHANGES}.`, `${NOT_READ} These questions work from the stored schedules: ${QUESTIONS} · ${TERMS}.`, `${NOT_READ} These questions work from the stored schedule: ${QUESTIONS}.`],
  };
  for (const [path, [changes, questions, oneTerm]] of Object.entries(want)) {
    assert.deepEqual([P.noModelHint(false, true, path), P.noModelHint(false, false, path), P.noModelHint(true, true, path), P.noModelHint(true, false, path)], [changes, changes, questions, oneTerm], path);
    assert.deepEqual([P.noModelQuestionsHint(true, path), P.noModelQuestionsHint(false, path)], [questions, oneTerm], path);
    // only with no key set up is a key what Ask needs; only before a model read is "without a model" its whole story
    if (path !== "no_key") assert.ok(![changes, questions, oneTerm].some((h) => h.includes("adds a model key")), path);
    if (path === "read") assert.ok(![changes, questions, oneTerm].some((h) => h.includes("without a model")), path);
  }
  // the defaults stay the no-key hints, word for word
  assert.deepEqual([P.noModelHint(false), P.noModelHint(true, true), P.noModelHint(true, false)], [P.NO_MODEL_HINT, P.NO_MODEL_QUESTIONS_HINT, P.NO_MODEL_QUESTIONS_HINT_ONE_TERM]);
  assert.deepEqual(want.no_key, [P.NO_MODEL_HINT, P.NO_MODEL_QUESTIONS_HINT, P.NO_MODEL_QUESTIONS_HINT_ONE_TERM]);
});

test("round 8: the staff Ask route names the path of every hint it says: a read with nothing to show, an outage, the model off", () => {
  const route = readFileSync(new URL("../app/api/assistant/ask/route.ts", import.meta.url), "utf8");
  // after a model read: "read"; an unavailable model: "down"; modelOff picks off, no key or down by what it finds
  assert.equal(route.match(/appSays\(hint\("read"\)\)/g)?.length, 2, "the term on screen: a question and a change the model gave nothing for");
  assert.equal(route.match(/appSays\(noModelQuestionsHint\(true, "read"\)\)/g)?.length, 2, "another term: the same");
  assert.equal(route.match(/downReply\(hint\("down"\)\)/g)?.length, 2, "modelOff's outage and a model call that failed");
  assert.equal(route.match(/downReply\(noModelQuestionsHint\(true, "down"\)\)/g)?.length, 1);
  assert.match(route, /if \(!a\.reason \|\| a\.reason === "off"\) return appSays\(hint\("off"\)\);/);
  assert.match(route, /return a\.reason === "no_key" \? appSays\(hint\("no_key"\)\) : downReply\(hint\("down"\)\);/);
  // and no hint is said without its path
  assert.doesNotMatch(route, /(?:appSays|downReply|reply)\((?:hint|noModelHint\([^)]*\)|noModelQuestionsHint\(true\))\)/);
});
