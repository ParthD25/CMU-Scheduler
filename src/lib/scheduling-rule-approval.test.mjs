import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const fx = await import("./advisor-fixture.mjs");
const { chain } = await import("./chain-test.mjs");
const { forgetNoAccess, requireOwner } = await import("./firebaseAdmin.ts");
const { decideSchedulingRule } = await import("./scheduling-rule-approval.ts");
const { personalApprovedExemptionsRef, personalExemptionAnswersRef } = await import("./personal-exemptions.ts");
const { installTestFirestore } = await import("./test-firestore.mjs");
const owner = await import("../app/api/owner/scheduling-rules/route.ts");
const staff = await import("../app/api/terms/[termId]/check/rules/route.ts");

const courses = ["95-703", "95-891"];
const cellKey = "BIDA|95-703;95-891";
const sourceTerm = "terms/t1";
const workspace = "workspaces/ws1";
const route = "/api/owner/scheduling-rules";
const requestId = "11111111-1111-4111-8111-111111111111";
const anotherRequest = "22222222-2222-4222-8222-222222222222";

function fresh() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  for (const email of [fx.SUPER, fx.ERIN, fx.ED]) forgetNoAccess(email);
  env.seed(`${workspace}/members/${fx.SUPER}`, { role: "admin" });
  env.seed("workspaces/ws2", { name: "another workspace" });
  env.seed(`workspaces/ws2/members/${fx.SUPER}`, { role: "admin" });
  env.seed("access/ann@school.edu", fx.advisorDoc(["BIDA"]));
  const datasetPath = `${sourceTerm}/datasets/ds1`;
  env.seed(datasetPath, {
    ...env.db.read(datasetPath),
    blob: gzipSync(JSON.stringify({ ...fx.dataset(), placementGroups: [{ id: "BIDA-pair", program: "BIDA", courses }] })),
  });
  setAnswer(env, "whole");
  return env;
}

function setAnswer(env, rule, email = fx.ED) {
  env.seed(personalExemptionAnswersRef("t1", env.uidOf(email)).path, { exemptRules: { [cellKey]: rule } });
}

const suggest = (env, body = { cellKey, rule: "whole" }, email = fx.ED, termId = "t1") =>
  fx.call(staff, "POST", { email, body: { requestId, ...body }, params: { termId }, path: `/api/terms/${termId}/check/rules` }, env);
const decide = (env, proposalId, action, email = fx.SUPER, workspaceId = "ws1", expectedActiveProposalId = null) =>
  fx.call(owner, "POST", { email, body: { proposalId, action, expectedActiveProposalId }, path: `${route}?workspaceId=${workspaceId}` }, env);
const list = (env, email = fx.SUPER, workspaceId = "ws1") =>
  fx.call(owner, "GET", { email, path: `${route}?workspaceId=${workspaceId}` }, env);
const auditTypes = (env) => chain(env).map(({ type }) => type).filter((type) => type.startsWith("schedule.rule_"));
const active = (env, email = fx.ED) => env.db.read(personalApprovedExemptionsRef("ws1", env.uidOf(email)).path)?.approvedExemptionRules;
const answer = (env, email = fx.ED) => env.db.read(personalExemptionAnswersRef("t1", env.uidOf(email)).path)?.exemptRules;

test("staff can propose the saved answer, while only the App Owner can activate it", async () => {
  const env = fresh();
  const [first, retry] = await Promise.all([suggest(env), suggest(env)]);
  assert.equal(first.status, 200, first.text);
  assert.equal(retry.status, 200, retry.text);
  assert.deepEqual(retry.json, first.json);
  const secondClick = await suggest(env, { cellKey, rule: "whole", requestId: anotherRequest });
  assert.deepEqual(secondClick.json, first.json);
  assert.deepEqual(Object.keys(first.json).sort(), ["cellKey", "id", "proposedAt", "rule", "state", "subjectEmail", "subjectKey", "termId"]);
  assert.equal(first.json.subjectEmail, fx.ED);
  assert.match(first.json.subjectKey, /^[0-9a-f]{64}$/);
  assert.equal(first.json.state, "pending");
  assert.equal(env.db.read(workspace).pendingExemptionRuleCount, 1);
  assert.equal(active(env), undefined);
  const { id } = first.json;
  assert.equal((await list(env, fx.ERIN)).status, 403);
  assert.equal((await decide(env, id, "approve", fx.ERIN)).status, 403);
  assert.deepEqual((await list(env, fx.SUPER, "ws2")).json, { proposals: [] });
  assert.equal((await decide(env, id, "approve", fx.SUPER, "ws2")).status, 404);
  const [approved, repeated] = await Promise.all([decide(env, id, "approve"), decide(env, id, "approve")]);
  assert.equal(approved.status, 200, approved.text);
  assert.equal(repeated.status, 200, repeated.text);
  assert.equal(approved.json.state, "approved");
  assert.deepEqual(active(env), { [cellKey]: { rule: "whole", proposalId: id } });
  assert.equal(env.db.read(workspace).pendingExemptionRuleCount, 0);
  assert.deepEqual(answer(env), { [cellKey]: "whole" });
  assert.deepEqual(auditTypes(env), ["schedule.rule_proposed", "schedule.rule_approved"]);
  assert.deepEqual((await suggest(env, { cellKey, rule: "whole", requestId: anotherRequest })).json, approved.json);
  assert.deepEqual((await list(env)).json.proposals, [approved.json]);
});

test("an approval supersedes the preceding revision and only the active revision can be disabled", async () => {
  const env = fresh();
  const first = (await suggest(env)).json;
  assert.equal((await decide(env, first.id, "approve")).status, 200);
  setAnswer(env, "first_only");
  const next = await suggest(env, { cellKey, rule: "first_only" });
  assert.equal(next.status, 200, next.text);
  assert.notEqual(next.json.id, first.id);
  assert.equal((await decide(env, next.json.id, "approve")).status, 409, "the preview predates the active rule");
  assert.deepEqual(active(env), { [cellKey]: { rule: "whole", proposalId: first.id } });
  assert.equal((await decide(env, next.json.id, "approve", fx.SUPER, "ws1", first.id)).status, 200);
  assert.deepEqual(active(env), { [cellKey]: { rule: "first_only", proposalId: next.json.id } });
  assert.equal((await decide(env, first.id, "disable")).status, 409);
  assert.equal((await decide(env, first.id, "approve")).status, 409);
  const disabled = await decide(env, next.json.id, "disable");
  assert.equal(disabled.status, 200);
  assert.equal(disabled.json.state, "disabled");
  assert.deepEqual(active(env), {});
  assert.deepEqual((await decide(env, next.json.id, "disable")).json, disabled.json);
  assert.equal((await suggest(env, { cellKey, rule: "first_only" })).json.state, "disabled");
  assert.equal((await decide(env, next.json.id, "approve")).status, 409);
  assert.equal((await list(env)).json.proposals.find((item) => item.id === first.id).state, "superseded");
  assert.deepEqual(answer(env), { [cellKey]: "first_only" });
  const resubmitted = await suggest(env, { cellKey, rule: "first_only", requestId: anotherRequest });
  assert.equal(resubmitted.status, 200, resubmitted.text);
  assert.notEqual(resubmitted.json.id, next.json.id);
  assert.equal((await decide(env, resubmitted.json.id, "approve")).json.state, "approved");
});

test("two staff accounts keep independent approvals for the same requirement", async () => {
  const env = fresh();
  assert.equal((await suggest(env, undefined, fx.ERIN)).status, 409, "the editor's saved answer cannot be used by another member");
  setAnswer(env, "first_only", fx.ERIN);
  const editor = (await suggest(env)).json;
  const erin = (await suggest(env, { cellKey, rule: "first_only" }, fx.ERIN)).json;
  assert.notEqual(editor.subjectKey, erin.subjectKey);
  assert.equal(erin.subjectEmail, fx.ERIN);
  assert.equal((await decide(env, editor.id, "approve")).status, 200);
  assert.equal(active(env, fx.ERIN), undefined);
  assert.equal((await decide(env, erin.id, "approve", fx.SUPER, "ws1", editor.id)).status, 409, "a different person's revision cannot be replaced");
  assert.equal((await decide(env, erin.id, "approve")).status, 200);
  assert.equal(active(env)[cellKey].proposalId, editor.id);
  assert.equal(active(env, fx.ERIN)[cellKey].proposalId, erin.id);
  assert.equal((await decide(env, editor.id, "disable")).status, 200);
  assert.deepEqual(active(env), {});
  assert.equal(active(env, fx.ERIN)[cellKey].rule, "first_only");
});

test("an unscoped legacy proposal cannot become a personal approval", async () => {
  const env = fresh();
  const id = "b".repeat(64);
  env.seed(`${workspace}/scheduling_rule_proposals/${id}`, {
    termId: "t1", cellKey, rule: "whole", state: "pending", proposedAt: fx.past(1), datasetId: "ds1",
  });
  const item = (await list(env)).json.proposals[0];
  assert.equal(item.subjectEmail, null);
  assert.equal(item.subjectKey, null);
  assert.equal((await decide(env, id, "approve")).status, 409);
  assert.equal(active(env), undefined);
  assert.equal((await decide(env, id, "reject")).status, 200);
});

test("a re-created account at the same address does not inherit approved revisions", async () => {
  const env = fresh();
  const oldUid = env.uidOf(fx.ED);
  const original = (await suggest(env)).json;
  assert.equal((await decide(env, original.id, "approve")).status, 200);
  env.recreateAccount(fx.ED);
  forgetNoAccess(fx.ED);
  assert.equal((await suggest(env)).status, 409);
  assert.equal(active(env), undefined);
  setAnswer(env, "whole");
  const replacement = (await suggest(env)).json;
  assert.equal(replacement.subjectEmail, original.subjectEmail);
  assert.notEqual(replacement.subjectKey, original.subjectKey);
  assert.notEqual(replacement.id, original.id);
  assert.equal((await decide(env, replacement.id, "approve")).status, 200);
  assert.equal(active(env)[cellKey].proposalId, replacement.id);
  assert.equal(env.db.read(personalApprovedExemptionsRef("ws1", oldUid).path).approvedExemptionRules[cellKey].proposalId, original.id);
});

test("obsolete answers, reordered cells, and stale editor membership do not create proposals", async () => {
  const env = fresh();
  assert.equal((await suggest(env, { cellKey, rule: "first_only" })).status, 409);
  assert.equal((await suggest(env, { cellKey: "BIDA|95-891;95-703", rule: "whole" })).status, 409);
  assert.equal((await suggest(env, { cellKey })).status, 400);
  assert.equal((await suggest(env, { cellKey, rule: "whole", requestId: null })).status, 400);
  assert.equal((await suggest(env, undefined, "ann@school.edu")).status, 403);
  assert.equal((await suggest(env, undefined, fx.ED, "tother")).status, 404);

  env.db._abortOnce = async () => {
    env.seed(sourceTerm, { ...env.db.read(sourceTerm), latestDatasetId: "ds2" });
  };
  assert.equal((await suggest(env)).status, 409);
  env.seed(sourceTerm, { ...env.db.read(sourceTerm), latestDatasetId: "ds1" });
  await env.db.doc(`${workspace}/members/${fx.ED}`).delete();
  assert.equal((await suggest(env)).status, 404);
  assert.equal(env.db.list(`${workspace}/scheduling_rule_proposals`).length, 0);
  assert.deepEqual(auditTypes(env), []);
});

test("rejection remains inactive and replay is harmless after the decision", async () => {
  const env = fresh();
  const { id } = (await suggest(env)).json;
  const rejected = await decide(env, id, "reject");
  assert.equal(rejected.status, 200, rejected.text);
  assert.equal(rejected.json.state, "rejected");
  assert.deepEqual((await decide(env, id, "reject")).json, rejected.json);
  assert.deepEqual((await suggest(env)).json, rejected.json);
  assert.equal((await decide(env, id, "approve")).status, 409);
  assert.equal(active(env), undefined);
  assert.deepEqual(auditTypes(env), ["schedule.rule_proposed", "schedule.rule_rejected"]);
});

test("an ownership change before commit refuses approval and leaves no active pointer", async () => {
  const env = fresh();
  const { id } = (await suggest(env)).json;
  const user = await requireOwner(new Request("http://localhost/api/x", { headers: { authorization: env.token(fx.SUPER) } }));
  env.db._abortOnce = async () => {
    env.seed("system/owner", { ...env.db.read("system/owner"), gen: 2 });
  };
  await assert.rejects(
    decideSchedulingRule(user, "ws1", { proposalId: id, action: "approve", expectedActiveProposalId: null }),
    { status: 409 },
  );
  assert.equal(active(env), undefined);
  assert.equal(env.db.read(`${workspace}/scheduling_rule_proposals/${id}`).state, "pending");
  assert.deepEqual(auditTypes(env), ["schedule.rule_proposed"]);
});

test("a stale source answer can be rejected and a replacement dataset gets a new pending proposal", async () => {
  const env = fresh();
  const original = (await suggest(env)).json;
  setAnswer(env, "first_only");
  assert.equal((await decide(env, original.id, "approve")).status, 409);

  setAnswer(env, "whole");
  env.seed(`${sourceTerm}/datasets/ds2`, env.db.read(`${sourceTerm}/datasets/ds1`));
  env.seed(sourceTerm, { ...env.db.read(sourceTerm), latestDatasetId: "ds2" });
  const update = (await suggest(env, { cellKey, rule: "whole", requestId: anotherRequest })).json;
  assert.notEqual(update.id, original.id);
  assert.equal((await decide(env, original.id, "approve")).status, 409);
  assert.equal((await decide(env, original.id, "reject")).json.state, "rejected");
  assert.equal((await decide(env, update.id, "approve")).json.state, "approved");
  assert.equal(active(env)[cellKey].proposalId, update.id);
});
