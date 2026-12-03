// node --test src/lib/advisor-ask-dedupe.test.mjs — round 9 (QA A7): duplicate Ask proposals (the same student, course,
// from and to) are sent and drawn once; after one Apply succeeds, the same move elsewhere on the page and any other move
// of that student's course turn their Apply off until it is undone (round 9 review: only answers asked before the Apply,
// and only while the change is still on the schedule on screen). The REAL advisor Ask route on the in-memory
// Firestore, with a local stand-in for the model that names the same move three times (nothing leaves the machine).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { after, test } from "node:test";
import "./ts-resolve.mjs";

const Q = await import("./advisor-ask.ts");
const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { seedModelKey } = await import("./secrets-fixture.mjs");
const ask = await import(new URL("../app/api/advisor/terms/[termId]/ask/route.ts", import.meta.url).href);
// 2026-11-20 (ask-privacy.ts): the hosted model reads the term's students as tokens and answers with them, so the
// stand-in's canned text names them by token
const { asModelReply, fixedTokensOn } = await import("./ask-test-tokens.mjs");

const MOVE = { kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 C" };
const model = { calls: 0, text: JSON.stringify({ actions: [MOVE, MOVE, { ...MOVE }] }) };
const server = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    model.calls++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "stand-in",
        content: [{ type: "text", text: asModelReply(model.text, fx.dataset().students) }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => server.close());

const p = (over = {}) => ({ student: "x00000003", course: "95-703", from: "95-703 B", to: "95-703 C", ...over });

test("proposalKey and dedupeProposals: the same student, course, from and to is one proposal; the first is kept, in order", () => {
  assert.equal(Q.proposalKey(p()), Q.proposalKey({ ...p(), citations: ["other"] }));
  assert.notEqual(Q.proposalKey(p()), Q.proposalKey(p({ to: "95-703 A" })));
  assert.notEqual(Q.proposalKey(p()), Q.proposalKey(p({ from: null })));
  const list = [p({ n: 1 }), p({ to: "95-703 A", n: 2 }), p({ n: 3 }), p({ student: "x00000004", n: 4 }), p({ to: "95-703 A", n: 5 })];
  assert.deepEqual(Q.dedupeProposals(list).map((x) => x.n), [1, 2, 4]);
  assert.deepEqual(Q.dedupeProposals([]), []);
});

test("appliedElsewhere: the same move says already applied; another move of that course says it just changed", () => {
  const applied = new Map([["x00000003 95-703", { key: Q.proposalKey(p()), versionNumber: 4, at: 5 }]]);
  const asked = 3; // the answer was asked before the Apply (at 5)
  assert.equal(Q.appliedElsewhere(p(), asked, applied), "Already applied (version 4).");
  assert.equal(Q.appliedElsewhere(p({ to: "95-703 A" }), asked, applied), "x00000003's 95-703 was just changed (version 4); ask again for a new proposal.");
  assert.equal(Q.appliedElsewhere(p({ student: "x00000004" }), asked, applied), null, "another student's move is untouched");
  assert.equal(Q.appliedElsewhere(p({ course: "95-891" }), asked, applied), null, "another course of the same student too");
  assert.equal(Q.appliedElsewhere(p(), asked, new Map()), null);
});

test("round 9 review: asking again after an Apply gives an Apply: the new answer was worked out on the changed schedule", () => {
  // applied B → C at 5; the advisor then asks to move the student on to A (asked at 6): from C, a fresh proposal
  const applied = new Map([["x00000003 95-703", { key: Q.proposalKey(p()), versionNumber: 4, at: 5 }]]);
  assert.equal(Q.appliedElsewhere(p({ from: "95-703 C", to: "95-703 A" }), 6, applied), null);
  // the answers asked before it keep their stale moves held back
  assert.match(Q.appliedElsewhere(p({ to: "95-703 A" }), 4, applied), /was just changed/);
});

test("round 9 review: stillApplied drops a move undone anywhere, or replaced by a new build; keeps one the screen hasn't caught up with", () => {
  const move = { key: Q.proposalKey(p()), student: "x00000003", to: "95-703 C", runId: "r1", versionId: "v4", versionNumber: 4, at: 5 };
  const applied = new Map([["x00000003 95-703", move]]);
  const rows = (section) => [["x00000003", "95-703", section, false], ["x00000004", "95-703", "95-703 C", false]];
  assert.equal(Q.stillApplied(applied, { runId: "r1", versionNumber: 4, assignments: rows("95-703 C") }).size, 1, "still where it put them");
  assert.equal(Q.stillApplied(applied, { runId: "r1", versionNumber: 5, assignments: rows("95-703 B") }).size, 0, "reverted under My changes or by staff");
  assert.equal(Q.stillApplied(applied, { runId: "r2", versionNumber: 9, assignments: rows("95-703 C") }).size, 0, "a new build replaced the run");
  assert.equal(Q.stillApplied(applied, { runId: "r1", versionNumber: 3, assignments: rows("95-703 B") }).size, 1, "the refetch after the Apply isn't in yet");
  assert.equal(Q.stillApplied(applied, null).size, 0, "no schedule on screen");
  // a switch to another course's section: still in effect while the student holds that section
  const sw = new Map([["x00000003 95-703", { ...move, to: "95-891 A" }]]);
  assert.equal(Q.stillApplied(sw, { runId: "r1", versionNumber: 4, assignments: [["x00000003", "95-891", "95-891 A", false]] }).size, 1);
});

test("the route sends a move the model named three times as ONE proposal", async () => {
  const env = installTestFirestore();
  fixedTokensOn();
  fx.seedWorld(env);
  env.seed("access/edie@school.edu", fx.advisorDoc(["BIDA"], { access: "edit", download: false }));
  forgetNoAccess("edie@school.edu");
  seedModelKey(env);
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  const r = await fx.call(ask, "POST", { email: "edie@school.edu", params: { termId: "t1" }, body: { question: "move x00000003 into an afternoon section of 95-703 please", auto: true } }, env);
  assert.equal(r.status, 200, r.text);
  assert.equal(model.calls, 1, "the open request went to the stand-in");
  assert.equal(r.json.proposals?.length, 1, JSON.stringify(r.json));
  assert.deepEqual([r.json.proposals[0].student, r.json.proposals[0].course, r.json.proposals[0].from, r.json.proposals[0].to], ["x00000003", "95-703", "95-703 B", "95-703 C"]);
  assert.equal(new Set(r.json.citations).size, r.json.citations.length, "the cited rows once each");
});

test("round 9 review: a move the model repeats five times never pushes a different one out of the five places", async () => {
  const env = installTestFirestore();
  fixedTokensOn();
  fx.seedWorld(env);
  env.seed("access/edie@school.edu", fx.advisorDoc(["BIDA"], { access: "edit", download: false }));
  forgetNoAccess("edie@school.edu");
  seedModelKey(env);
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  const other = { kind: "move", andrewId: "x00000004", course: "95-891", to: "95-891 A" };
  model.text = JSON.stringify({ actions: [MOVE, MOVE, MOVE, MOVE, MOVE, other] });
  try {
    // 2026-11-20 (ask-privacy.ts): the request names both students, so the model is given both (a student it was not
    // given, as a token never issued, refuses the reply)
    const r = await fx.call(ask, "POST", { email: "edie@school.edu", params: { termId: "t1" }, body: { question: "move x00000003 into an afternoon section of 95-703 and x00000004 into 95-891 A please", auto: true } }, env);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.proposals?.map((x) => [x.student, x.course, x.to]), [["x00000003", "95-703", "95-703 C"], ["x00000004", "95-891", "95-891 A"]], JSON.stringify(r.json));
  } finally {
    model.text = JSON.stringify({ actions: [MOVE, MOVE, { ...MOVE }] });
  }
});

test("the page and <Proposals> wire it: one row per move, Apply off with the reason, back on after an undo", () => {
  const comp = readFileSync(new URL("../components/AskAuto.tsx", import.meta.url), "utf8");
  assert.match(comp, /const list = dedupeProposals\(proposals\);/);
  assert.match(comp, /disabled=\{st\.busy \|\| !!blocked\}/);
  assert.match(comp, /onApplied\?\.\(p, r\);/);
  assert.match(comp, /onUndone\?\.\(p\);/);
  const page = readFileSync(new URL("../app/advisor/[termId]/page.tsx", import.meta.url), "utf8");
  assert.match(page, /blockedBy=\{\(p\) => appliedElsewhere\(p, id, inEffect\)\}/);
  // round 9 review: the moves still on the schedule on screen, and each answer keyed by when it was asked (never its index)
  assert.match(page, /const inEffect = stillApplied\(applied, shown\);/);
  assert.match(page, /shown=\{run && view \? \{ runId: run\.id, versionNumber: run\.versionNumber, assignments: view\.assignments \} : null\}/);
  assert.match(page, /const id = \+\+clock\.current;/);
  assert.match(page, /<div key=\{id\} className=\{s\.answer\}>/);
  assert.doesNotMatch(page, /key=\{`\$\{i\}-\$\{q\}`\}/);
  assert.match(page, /onApplied=\{markApplied\}/);
  assert.match(page, /forgetApplied\(versionId\);/, "an undo under Ask changes turns them back on too");
});
