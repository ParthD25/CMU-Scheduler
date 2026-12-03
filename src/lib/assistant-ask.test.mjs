import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const { ASK_MAX_INPUT_TOKENS, inputTokenError } = await import("./assistant-limits.ts");
const { askPrompt, translateAssistantRequest } = await import("./assistant-ask.ts");
const { seedModelKey } = await import("./secrets-fixture.mjs");

const catalog = {
  students: [{ andrewId: "sabc1234", program: "MEIM" }],
  sections: [{ key: "93-870 A", course: "93-870", section: "A", capacity: 40 }],
  programs: ["MEIM"],
};

// Round 6: the key is the one stored under Settings › Ask (app_settings/secrets), not an env var.
function withStoredKey(opts) {
  const env = installTestFirestore();
  seedModelKey(env, opts);
  return env;
}

test("Ask refuses to run when no model key is stored, or the stored one is switched off", async () => {
  installTestFirestore();
  let r = await translateAssistantRequest("how many MEIM students still need 93-870?", catalog, []);
  assert.deepEqual(r.actions, []);
  assert.match(r.error ?? "", /not configured/);
  withStoredKey({ enabled: false });
  r = await translateAssistantRequest("how many MEIM students still need 93-870?", catalog, []);
  assert.match(r.error ?? "", /not configured/);
  // the server's own key is the fallback, but never behind a stored key the owner switched off
  process.env.ANTHROPIC_API_KEY = "sk-ant-test-fallback-0000000000";
  delete process.env.GROQ_API_KEY;
  try {
    r = await translateAssistantRequest("how many MEIM students still need 93-870?", catalog, []);
    assert.match(r.error ?? "", /not configured/, "stored and switched off wins over the server's key");
    installTestFirestore(); // no stored key at all: the server's key is used (secrets.modelKey)
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-fallback-0000000000"; // installTestFirestore clears it
    const { forgetSecrets, modelKey, modelKeySource } = await import("./secrets.ts");
    forgetSecrets(); // the memo still holds the previous store's switched-off key
    assert.equal(await modelKey(), "sk-ant-test-fallback-0000000000");
    assert.equal(await modelKeySource(), "server");
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GROQ_API_KEY;
  }
});

test("Ask refuses an unknown Andrew ID without calling the model", async () => {
  withStoredKey();
  const r = await translateAssistantRequest("move zzstu999 into 93-870 A", catalog, []);
  assert.deepEqual(r.actions, []);
  assert.match(r.error ?? "", /zzstu999 isn't in this term/);
});

test("Ask refuses a request that exceeds the per-request token cap", async () => {
  withStoredKey();
  const huge = {
    students: Array.from({ length: 40_000 }, (_, i) => ({ andrewId: `s${i.toString().padStart(7, "0")}`, program: "MEIM" })),
    sections: catalog.sections,
    programs: ["MEIM"],
  };
  const prompt = askPrompt("place everyone", huge, []);
  assert.ok(inputTokenError("x", prompt, ASK_MAX_INPUT_TOKENS));
  const r = await translateAssistantRequest("move all MEIM students needing 93-870 into 93-870 A", huge, []);
  assert.deepEqual(r.actions, []);
  assert.match(r.error ?? "", /too large for Ask/);
});

test("Ask uses the Anthropic and Groq providers directly, not the Gateway, with the key secrets.modelKey chooses (never the env var itself)", () => {
  const src = readFileSync(new URL("./assistant-ask.ts", import.meta.url), "utf8");
  // round 10 (F4): the call itself (the provider) moved to ask-model.ts, the one place that calls the model
  const call = readFileSync(new URL("./ask-model.ts", import.meta.url), "utf8");
  assert.ok(call.includes("@ai-sdk/anthropic"));
  assert.ok(call.includes("createAnthropic"));
  // 2026-11-14: Groq beside it, the provider picked by the key's shape; the model ids live in ask-providers.ts
  assert.ok(call.includes("@ai-sdk/groq"));
  assert.ok(call.includes("createGroq"));
  const providers = readFileSync(new URL("./ask-providers.ts", import.meta.url), "utf8");
  assert.ok(providers.includes('model: "claude-haiku-5-5"'));
  assert.ok(providers.includes('model: "openai/gpt-oss-120b"'));
  assert.ok(src.includes("export const ASK_MODEL = ASK_PROVIDERS.anthropic.model;"));
  assert.ok(!call.includes("GROQ_API_KEY") && !providers.includes("GROQ_API_KEY"), "GROQ_API_KEY is read in secrets.ts alone (2026-11-14): the call and the provider rows only ever see the key secrets.ts chose");
  assert.ok(!call.includes("process.env.GROQ"), "nor Groq's address");
  assert.ok(src.includes("await modelKey()"), "the key comes from secrets.modelKey (Settings › Ask, else the server's)");
  // 2026-11-09: ask-model.ts takes the keys in secrets' order (the saved one, then the server's when Anthropic refuses it)
  assert.ok(call.includes("await modelKeyCandidates()"), "and ask-model.ts reads them from secrets.ts when the caller hasn't");
  for (const s of [src, call]) {
    assert.ok(!s.includes("process.env.ANTHROPIC_API_KEY"));
    assert.ok(!s.includes("AI_GATEWAY"));
    assert.ok(!s.includes("anthropic-workspace-id"));
    assert.ok(!s.includes("NEXT_PUBLIC_ANTHROPIC"));
  }
});

// ---------- round 6 §12 item 3: the staff Review › Ask route, no model set up ----------
test("staff Ask route: 'move <student> to a different section of <course>' plans the best open section; an unmatched request with no model lists the forms", async () => {
  const { installTestFirestore } = await import("./test-firestore.mjs");
  const fx = await import("./advisor-fixture.mjs");
  const { forgetNoAccess } = await import("./firebaseAdmin.ts");
  const { NO_ACCESS_CHANGES } = await import("./ask-auto.ts");
  const { NO_MODEL_HINT } = await import("./ask-plan.ts");
  const route = await import(new URL("../app/api/assistant/ask/route.ts", import.meta.url).href);
  const prev = process.env.ANTHROPIC_API_KEY;
  const prevGroq = process.env.GROQ_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.GROQ_API_KEY;
  try {
    const env = installTestFirestore();
    fx.seedWorld(env);
    forgetNoAccess(fx.ERIN);
    const staffAsk = async (request) => {
      const r = await fx.call(route, "POST", { email: fx.ERIN, body: { request, termId: "t1", runId: "r1", versionId: "v1" } }, env);
      assert.equal(r.status, 200, `${request}: ${r.text}`);
      return r.json;
    };
    // the fixture: x00000003 is in 95-703 B; A is full (3 / 3); C has one seat (TR 9:00) and fits x00000003's week
    const before = [env.db.reads, env.db.writes];
    const r = await staffAsk("can you move x00000003 to another section of 95-703 if there's room?");
    const cost = [env.db.reads - before[0], env.db.writes - before[1]];
    assert.equal(r.error, null);
    assert.equal(r.answer, "Here is the plan: 1 move. Nothing changes until you press Apply.");
    assert.deepEqual(
      r.plan.rows.map((p) => [p.student, p.program, p.course, p.from, p.to, p.kind, p.seatsFrom, p.seatsTo, p.note, p.red, p.citations, p.actions]),
      [["x00000003", "BIDA", "95-703", "95-703 B", "95-703 C", "move", { key: "95-703 B", before: 3, after: 2, capacity: 3 }, { key: "95-703 C", before: 0, after: 1, capacity: 1 }, "no conflict", false, ["x00000003 · 95-703 B", "95-703 B 3 / 3", "95-703 C 0 / 1"], [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 C" }]]],
    );
    assert.deepEqual([r.plan.baseVersionId, r.plan.skipped, r.plan.summary], ["v1", [], "1 move"]);
    assert.deepEqual(r.plan.intents, [{ kind: "move", andrewId: "x00000003", course: "95-703", to: null }]);
    // staff see every program: a MAM student in B gets the same kind of plan (their week is 93-801 A on Fridays)
    const mam = await staffAsk("move x00000102 to a different section of 95-703");
    assert.deepEqual(mam.plan.rows.map((p) => [p.student, p.from, p.to]), [["x00000102", "95-703 B", "95-703 C"]]);
    // nothing fits: an empty plan with each section's reason
    const none = await staffAsk("move x00000001 to another section of 95-703");
    assert.deepEqual(none.plan.rows, []);
    assert.deepEqual(none.plan.skipped, [{ student: "x00000001", course: "95-703", reason: "no other section fits: 95-703 B is full (3 / 3); 95-703 C clashes with 95-891 A" }]);
    assert.equal(none.answer, "Nothing to apply: no other section fits: 95-703 B is full (3 / 3); 95-703 C clashes with 95-891 A.");
    // an unmatched change with no model: the forms that work (no model call: no key)
    const before2 = [env.db.reads, env.db.writes];
    const open = await staffAsk("can you move x00000003 somewhere with free afternoons");
    const openCost = [env.db.reads - before2[0], env.db.writes - before2[1]];
    assert.deepEqual([open.answer, open.plan], [NO_MODEL_HINT, null]);
    // ownership is an access request, not an open one
    assert.equal((await staffAsk("transfer ownership to x@example.edu")).answer, NO_ACCESS_CHANGES);
    assert.equal(env.db.read("terms/t1/runs/r1").headVersionId, "v1", "a plan is not a change");
    console.log(`measured: staff Ask 'a different section' plan ${cost[0]} reads / ${cost[1]} writes; unmatched change (no model) ${openCost[0]} / ${openCost[1]}`);
  } finally {
    if (prev === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prev;
    if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroq;
  }
});

test("2026-10-30: unplacedGroupLines groups by course and reason (without the per-student detail), largest first, capped", async () => {
  const A2 = await import("./assistant-ask.ts");
  const rows = [
    ...Array.from({ length: 38 }, () => ({ course: "93-861", reason: "no sections offered this term", program: "MEIM" })),
    ...["x1", "x2", "x3"].map(() => ({ course: "90-777", reason: "none of the 1 section fit around this student's other courses — A1 blocked by 90-711 A (locked)", program: "MS-DA" })),
    { course: "90-777", reason: "none of the 1 section fit around this student's other courses — A1 blocked by 95-703 B", program: "BIDA" },
  ];
  assert.deepEqual(A2.unplacedGroupLines(rows), [
    "Unplaced 93-861: 38 requests (MEIM) · no sections offered this term",
    "Unplaced 90-777: 4 requests (BIDA, MS-DA) · none of the 1 section fit around this student's other courses",
  ]);
  const many = Array.from({ length: 15 }, (_, i) => ({ course: `95-${700 + i}`, reason: "no seat", program: "BIDA" }));
  const lines = A2.unplacedGroupLines(many);
  assert.equal(lines.length, 13);
  assert.equal(lines.at(-1), "Unplaced: 3 more course/reason groups not listed");
  assert.deepEqual(A2.unplacedGroupLines([]), []);
});
