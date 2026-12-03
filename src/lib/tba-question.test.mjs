// node --test src/lib/tba-question.test.mjs — 2026-11-20 (the owner, 2026-11-19 late): the TBA question. Before a build
// the app asks once per term whether to place students in classes with no set time (TBA); the answer is kept in
// term.settingsDefaults.placeTba (missing = not answered: the build reads it as yes, the behaviour before). Pure words
// and the answer's rules (placeTbaFor); the build paths are in build-schedule.test.mjs, the server in
// term-settings.test.mjs and createrun-tba.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { TBA_KEPT, TBA_NO, TBA_NO_LINE, TBA_QUESTION, TBA_TITLE, TBA_YES, TBA_YES_LINE, classList, placeTbaFor, tbaAnswerOf, tbaLead, tbaPolicyWords, withoutTbaAnswer } =
  await import("./tba-question.ts");

const S = (course, section, meetings) => ({ course, section, title: "", units: 12, mini: "F", meetings, capacity: 0, enrolled: 0 });
const DS = {
  sections: [S("90-777", "A", [{ days: "MW", start: 570, end: 650 }]), S("93-861", "A", []), S("94-125", "A", [])],
  programs: [
    { name: "MS-DA", coreCourses: ["90-777", "93-861"] },
    { name: "MSPPM", coreCourses: ["90-777"] },
  ],
  students: [{ andrewId: "s1", program: "MS-DA" }], // needs 93-861 A (no set time), so the build has something to ask about
  exemptions: {},
};

function call(term, { reply, programs = [], ask = true, dataset = DS } = {}) {
  const seen = { asked: [], saved: [] };
  const run = placeTbaFor({
    term,
    dataset,
    programs,
    ...(ask ? { ask: async (q) => (seen.asked.push(q), reply) } : {}),
    save: async (a) => void seen.saved.push(a),
  });
  return { seen, run };
}

test("an answered term builds with its answer, nothing asked or saved", async () => {
  for (const placeTba of [true, false]) {
    const { seen, run } = call({ id: "t1", settingsDefaults: { placeTba } }, { reply: !placeTba });
    assert.equal(await run, placeTba);
    assert.deepEqual([seen.asked, seen.saved], [[], []]);
  }
  assert.equal(tbaAnswerOf({ settingsDefaults: {} }), undefined);
  assert.equal(tbaAnswerOf({ settingsDefaults: { placeTba: false } }), false);
});

test("not answered: asked once with the build's classes, the answer saved first, then returned; Back saves nothing", async () => {
  for (const reply of [true, false]) {
    const { seen, run } = call({ id: "t1", settingsDefaults: { weightBalance: 12 } }, { reply });
    assert.equal(await run, reply);
    assert.deepEqual(seen.asked, [{ classes: ["93-861 A"], termId: "t1" }]);
    assert.deepEqual(seen.saved, [reply]);
  }
  const back = call({ id: "t1", settingsDefaults: {} }, { reply: null });
  assert.equal(await back.run, "back");
  assert.deepEqual(back.seen.saved, []);
});

test("nothing a student needs has no set time: true (moot); but a build with no dialog leaves TBA classes out: false", async () => {
  // MSPPM has no in-scope student here, so there is nothing with no set time to ask about: true, nothing asked or saved
  const none = call({ id: "t1", settingsDefaults: {} }, { reply: false, programs: ["MSPPM"] });
  assert.equal(await none.run, true);
  assert.deepEqual([none.seen.asked, none.seen.saved], [[], []]);
  // a build that cannot show the dialog, with a student who needs 93-861 A: the silent fallback now EXCLUDES (false),
  // and nothing is saved, so the term stays unanswered and the Build page asks next time (2026-11-20 external review)
  const noDialog = call({ id: "t1", settingsDefaults: {} }, { ask: false });
  assert.equal(await noDialog.run, false);
  assert.deepEqual(noDialog.seen.saved, []);
  // a program whose only in-scope student is fully exempt from the TBA core: nothing to ask, nothing saved, true (moot),
  // even with no dialog
  const exemptDs = { ...DS, exemptions: { s1: ["93-861"] } };
  const exempt = call({ id: "t1", settingsDefaults: {} }, { ask: false, dataset: exemptDs });
  assert.equal(await exempt.run, true);
  assert.deepEqual(exempt.seen.saved, []);
});

test("the dialog's words", () => {
  assert.equal(TBA_TITLE, "Classes with no set time");
  assert.equal(tbaLead(["93-861 A"]), "1 class in this build has no set time this term (TBA): 93-861 A.");
  assert.equal(tbaLead(["93-861 A", "94-125 A", "95-700 B"]), "3 classes in this build have no set time this term (TBA): 93-861 A, 94-125 A and 95-700 B.");
  assert.equal(classList(["a", "b", "c", "d", "e", "f", "g"]), "a, b, c, d, e and 2 more");
  assert.equal(classList(["a", "b"]), "a and b");
  assert.equal(TBA_QUESTION, "Place students in classes with no set time?");
  assert.equal(TBA_YES_LINE, "Yes: students are placed in them, as before.");
  assert.equal(TBA_NO_LINE, "No: nobody is placed in them. Needs attention lists each required class left out, so you can see what is missing.");
  assert.equal(TBA_KEPT, "Your answer is kept for this term. You can change it on the Build page under 2. Policies.");
  assert.deepEqual([TBA_YES, TBA_NO], ["Yes, place students", "No, leave them out"]);
  for (const w of [tbaLead(["a"]), TBA_NO_LINE, TBA_KEPT, ...tbaPolicyWords(false, ["a"], true)]) assert.doesNotMatch(w, /—/, "no em dashes");
});

test("the Build page's Policies row says what the answer does", () => {
  assert.deepEqual(tbaPolicyWords(undefined, ["93-861 A"]), ["Not answered yet. The next build asks first.", "Classes with no set time this term: 93-861 A."]);
  assert.deepEqual(tbaPolicyWords(true, []), ["Students can be placed in classes with no set time.", "Every class in this build has a set time."]);
  assert.deepEqual(tbaPolicyWords(false, ["93-861 A"], true), [
    "The build leaves classes with no set time out and lists the students under Needs attention.",
    "Classes with no set time this term: 93-861 A.",
    "This term is closed: the answer is not saved.",
  ]);
  // review: "no" with no class without a set time does not point at a list that is empty
  assert.deepEqual(tbaPolicyWords(false, []), [
    "The build leaves classes with no set time out and lists the students under Needs attention.",
    "Every class in this build has a set time.",
  ]);
  const build = readFileSync(new URL("../app/(app)/run/page.tsx", import.meta.url), "utf8");
  assert.match(build, /<legend className="strong">\{TBA_POLICY_LABEL\}<\/legend>/);
  assert.match(build, /api\.patchTerm\(term\.id, \{ settingsDefaults: \{ placeTba: answer \} \}\)/, "saved on its own");
});

test("a new term copied from another does not take its TBA answer (createTerm), so it asks again", () => {
  assert.deepEqual(withoutTbaAnswer({ weightBalance: 12, placeTba: false }), { weightBalance: 12 });
  assert.deepEqual(withoutTbaAnswer({}), {});
  const store = readFileSync(new URL("./store.ts", import.meta.url), "utf8");
  assert.match(store, /settingsDefaults: src\?\.get\("settingsDefaults"\) \? withoutTbaAnswer\(src\.get\("settingsDefaults"\)\) : \{\},/);
});

test("2026-11-20 (the build plan 4): a new term copied from this one also starts with the preferences setting off", () => {
  assert.deepEqual(withoutTbaAnswer({ weightBalance: 12, placeTba: false, usePreferences: true, rebalance: false }), { weightBalance: 12, rebalance: false });
  assert.deepEqual(withoutTbaAnswer({ usePreferences: false }), {});
});
