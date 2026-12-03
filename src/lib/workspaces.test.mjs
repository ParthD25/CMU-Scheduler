import assert from "node:assert/strict";
import { test } from "node:test";
import { registerHooks } from "node:module";

registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (err) {
      if (/^\.\.?\//.test(spec)) return next(`${spec}.ts`, ctx);
      // round 10 (F3): "next/server" (firebaseAdmin → error-log's after()), a package subpath with no exports map entry
      if (/^next\/[\w-]+$/.test(spec)) return next(`${spec}.js`, ctx);
      throw err;
    }
  },
});

const { assistantAskEnabled, canCreatePersonalWorkspace, filterTermsByWorkspace } = await import("./workspaces.ts");
const { inviteError, UNLISTED_INVITE_MESSAGE } = await import("./roles.ts");

test("filterTermsByWorkspace hides another workspace's terms (user A cannot see user B)", () => {
  const terms = [
    { id: "t1", name: "Fall 2026", workspaceId: "ws-a" },
    { id: "t2", name: "Fall 2026", workspaceId: "ws-b" },
    { id: "t3", name: "orphan" },
  ];
  const a = filterTermsByWorkspace(terms, ["ws-a"]);
  const b = filterTermsByWorkspace(terms, ["ws-b"]);
  assert.deepEqual(a.map((t) => t.id), ["t1"]);
  assert.deepEqual(b.map((t) => t.id), ["t2"]);
  assert.equal(filterTermsByWorkspace(terms, []).length, 0);
  assert.ok(!a.some((t) => t.workspaceId === "ws-b"));
});

test("invite-only editors do not get a personal workspace created", () => {
  assert.equal(canCreatePersonalWorkspace(true, []), true); // allowlisted, first visit
  assert.equal(canCreatePersonalWorkspace(true, ["ws-1"]), false); // already has one
  assert.equal(canCreatePersonalWorkspace(false, ["ws-lead"]), false); // invite only
  assert.equal(canCreatePersonalWorkspace(false, []), false); // no access, no invite
});

test("Ask's open questions are on with a stored key switched on, or the server's key when none is stored; off beats the server's key", async () => {
  await import("./ts-resolve.mjs");
  const { installTestFirestore } = await import("./test-firestore.mjs");
  const { seedModelKey } = await import("./secrets-fixture.mjs");
  const env = installTestFirestore();
  process.env.NEXT_PUBLIC_ANTHROPIC_API_KEY = "should-not-count";
  process.env.NEXT_PUBLIC_GROQ_API_KEY = `gsk_${"0".repeat(48)}`; // well-formed, and still never counted
  process.env.ANTHROPIC_API_KEY = "not-a-key";
  process.env.GROQ_API_KEY = `sk-ant-${"0".repeat(26)}`; // malformed: an Anthropic key's shape under Groq's name
  try {
    assert.equal(await assistantAskEnabled(), false, "a malformed server key counts for nothing; a public one never");
    // 2026-11-14: GROQ_API_KEY well-formed is the server's key too
    process.env.GROQ_API_KEY = `gsk_${"1".repeat(48)}`;
    assert.equal(await assistantAskEnabled(), true, "GROQ_API_KEY alone");
    delete process.env.GROQ_API_KEY;
    process.env.ANTHROPIC_API_KEY = "sk-ant-server-key-0000000000";
    assert.equal(await assistantAskEnabled(), true, "the server's key is the fallback");
    seedModelKey(env, { enabled: false });
    assert.equal(await assistantAskEnabled(), false, "stored but switched off: not even the server's key");
    seedModelKey(env, { enabled: true });
    assert.equal(await assistantAskEnabled(), true);
    delete process.env.ANTHROPIC_API_KEY;
    assert.equal(await assistantAskEnabled(), true, "the stored key needs no server key");
    // 2026-10-31 (round 2 H review): a budget below the least a charged call reserves refuses every call: off
    const { ASK_LEAST_RESERVE_MICRO } = await import("./assistant-ask.ts");
    process.env.ASK_DAILY_BUDGET_USD = String((ASK_LEAST_RESERVE_MICRO - 1) / 1e6);
    assert.equal(await assistantAskEnabled(), false);
    process.env.ASK_DAILY_BUDGET_USD = String(ASK_LEAST_RESERVE_MICRO / 1e6);
    assert.equal(await assistantAskEnabled(), true, "exactly one smallest call fits");
  } finally {
    delete process.env.ASK_DAILY_BUDGET_USD;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.NEXT_PUBLIC_ANTHROPIC_API_KEY;
    delete process.env.NEXT_PUBLIC_GROQ_API_KEY;
  }
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./workspaces.ts", import.meta.url), "utf8");
  // 2026-11-09: a key that exists and isn't being skipped (ask-health.ts reads secrets.modelKeyCandidates); 2026-11-14
  // (re-review 2): for a question, the keys its size lets the call reach
  assert.ok(src.includes("askApiAvailability(fits)"));
  assert.ok(!src.includes("ANTHROPIC_API_KEY") && !src.includes("GROQ_API_KEY") && !src.includes("ASSISTANT_LLM"));
  assert.ok(!src.includes("NEXT_PUBLIC_ANTHROPIC") && !src.includes("NEXT_PUBLIC_GROQ"));
  assert.ok(!src.includes("AI_GATEWAY_API_KEY"));
});

test("unlisted invite is refused with the staff-list message", async () => {
  assert.equal(UNLISTED_INVITE_MESSAGE, "Ask a super admin to add this person first.");
  assert.equal(inviteError("student@andrew.cmu.edu", false), UNLISTED_INVITE_MESSAGE);
  assert.equal(inviteError("lead@andrew.cmu.edu", true), null);
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./workspaces.ts", import.meta.url), "utf8");
  assert.ok(src.includes("inviteError"));
  assert.ok(src.includes("isAllowlisted"));
});
