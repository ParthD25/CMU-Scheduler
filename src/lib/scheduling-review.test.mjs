import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const { call, ED, ERIN, past, seedWorld, SUPER } = await import("./advisor-fixture.mjs");
const { forgetNoAccess, requireOwner, requireRole } = await import("./firebaseAdmin.ts");
const { forgetOperatorPin } = await import("./operator.ts");
const { chain } = await import("./chain-test.mjs");
const { listSchedulingClarificationSnapshot, recordSchedulingReviewFlag, resolveSchedulingReviewIssue } = await import("./scheduling-review.ts");
const list = await import("../app/api/owner/scheduling-review/route.ts");
const removeRoute = await import("../app/api/owner/scheduling-review/[id]/route.ts");
const resolve = await import("../app/api/owner/scheduling-review/[id]/resolve/route.ts");
const clarifyRoute = await import("../app/api/terms/[termId]/check/clarifications/route.ts");

const ROUTE = "/api/owner/scheduling-review";
const COLLECTION = "workspaces/ws1/scheduling_review_issues";
const FLAG = { workspaceId: "ws1", termId: "t1", runId: "r1", versionId: "v1", course: "90-711" };
const OPERATOR = "operator@example.com";
const CO_OWNER = "co@school.edu";
const SUPERADMIN = "sa@school.edu";

function fresh() {
  const env = installTestFirestore();
  seedWorld(env);
  env.seed(`users/${SUPER}`, { personalWorkspaceId: "ws1", workspaceIds: ["ws1", "ws2"] });
  env.seed(`workspaces/ws1/members/${SUPER}`, { role: "admin" });
  for (const email of [SUPER, CO_OWNER, OPERATOR, SUPERADMIN, ERIN, ED, "ann@school.edu"]) forgetNoAccess(email);
  return env;
}

const get = (env, email = SUPER, query = "") => call(list, "GET", { email, path: ROUTE + query }, env);
const close = (env, id, email = SUPER, query = "") =>
  call(resolve, "POST", { email, path: `${ROUTE}/${id}/resolve${query}`, params: { id } }, env);
const remove = (env, issue, email = SUPER, workspaceId = "ws1") => call(removeRoute, "DELETE", {
  email, params: { id: issue.id }, path: `${ROUTE}/${issue.id}?${new URLSearchParams({ workspaceId, occurrences: String(issue.occurrences), recordKey: issue.recordKey })}`,
}, env);
const clarify = (env, body, email = ED, termId = "t1") =>
  call(clarifyRoute, "POST", { email, body, path: `/api/terms/${termId}/check/clarifications`, params: { termId } }, env);
const requestFields = { runId: FLAG.runId, versionId: FLAG.versionId, course: FLAG.course };
const unchangedDecision = { ...requestFields, action: "keep_unplaced" };
const staffWrites = (env) => chain(env).filter(({ type }) => type === "schedule.clarification_saved");
const listSchedulingClarifications = async (query) => (await listSchedulingClarificationSnapshot(query)).clarifications;
const editor = (env) => requireRole(new Request("http://localhost/api/x", { headers: { authorization: env.token(ED) } }), "editor");

test("a repeated or concurrent read records one occurrence, and resolve retains separate history", async () => {
  const env = fresh();
  env.clock.set(Date.UTC(2026, 10, 23));
  await Promise.all(Array.from({ length: 4 }, () => recordSchedulingReviewFlag(FLAG)));
  const first = await get(env);
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.nextCursor, null);
  const [issue] = first.json.issues;
  assert.match(issue.id, /^[a-f0-9]{64}$/);
  assert.match(issue.recordKey, /^[a-f0-9]{64}$/);
  assert.deepEqual(issue, { id: issue.id, recordKey: issue.recordKey, termId: "t1", course: "90-711", state: "open", occurrences: 1, lastSeenAt: "2026-11-23T00:00:00.000Z" });
  const key = `${COLLECTION}/${issue.id}`;
  const occurrenceDocs = [...env.db.docs].filter(([path]) => path.startsWith(`${key}/occurrences/`));
  assert.equal(occurrenceDocs.length, 1);
  assert.deepEqual(Object.keys(occurrenceDocs[0][1]).sort(), ["at", "runId", "source", "versionId"]);

  const both = await Promise.all([close(env, issue.id), close(env, issue.id)]);
  assert.ok(both.every((response) => response.status === 200 && response.json.state === "resolved"));
  assert.deepEqual(Object.keys(env.db.read(`${key}/resolutions/1`)).sort(), ["at", "ownerGeneration"]);
  await recordSchedulingReviewFlag(FLAG);
  assert.equal((await get(env)).json.issues[0].state, "resolved", "a retry of the same snapshot stays resolved");

  env.clock.set(Date.UTC(2026, 10, 24));
  await Promise.all([
    recordSchedulingReviewFlag({ ...FLAG, versionId: "v2" }),
    recordSchedulingReviewFlag({ ...FLAG, runId: "r2" }),
  ]);
  const later = (await get(env)).json.issues[0];
  assert.deepEqual(later, { ...issue, state: "open", occurrences: 3, lastSeenAt: "2026-11-24T00:00:00.000Z" });
  assert.equal((await close(env, issue.id, SUPER, "?occurrences=1")).status, 409);
  assert.equal((await close(env, issue.id, SUPER, "?occurrences=3")).status, 200);
  assert.ok(env.db.read(`${key}/resolutions/1`));
  assert.ok(env.db.read(`${key}/resolutions/3`));
  assert.ok(!Object.keys(env.db.read(key)).some((name) => /ttl|expir/.test(name)));
});

test("only the App owner can read or resolve, and a workspace still requires membership", async () => {
  const env = fresh();
  const previous = process.env.PLATFORM_OPERATOR_EMAIL;
  process.env.PLATFORM_OPERATOR_EMAIL = OPERATOR;
  forgetOperatorPin();
  env.seed("system/operator", { email: OPERATOR, uid: `uid-${OPERATOR}`, googleSub: `sub-${OPERATOR}`, capturedAt: past(3) });
  env.seed(`access/${CO_OWNER}`, { role: "superadmin", coOwner: true });
  env.seed(`access/${SUPERADMIN}`, { role: "superadmin" });
  try {
    await recordSchedulingReviewFlag(FLAG);
    await recordSchedulingReviewFlag({ ...FLAG, workspaceId: "ws2", course: "90-710" });
    const result = await get(env);
    assert.equal(result.status, 200, result.text);
    assert.deepEqual(result.json.issues.map(({ course }) => course), ["90-711"]);
    const [issue] = result.json.issues;
    for (const email of [CO_OWNER, OPERATOR, SUPERADMIN, ERIN, ED, "ann@school.edu"]) {
      assert.equal((await get(env, email)).status, 403, email);
      assert.equal((await close(env, issue.id, email)).status, 403, email);
    }
    assert.equal((await call(list, "GET", { path: ROUTE }, env)).status, 401);
    assert.equal((await get(env, SUPER, "?workspaceId=ws2")).status, 404);
    assert.equal((await close(env, issue.id, SUPER, "?workspaceId=ws2")).status, 404);
    env.seed(`workspaces/ws2/members/${SUPER}`, { role: "editor" });
    const alternate = await get(env, SUPER, "?workspaceId=ws2");
    assert.deepEqual(alternate.json.issues.map(({ course }) => course), ["90-710"]);
    assert.equal((await close(env, issue.id, SUPER, "?workspaceId=ws2")).status, 404, "an issue id cannot cross a workspace");
    assert.equal(env.db.read(`${COLLECTION}/${issue.id}`).state, "open");
  } finally {
    if (previous === undefined) delete process.env.PLATFORM_OPERATOR_EMAIL;
    else process.env.PLATFORM_OPERATOR_EMAIL = previous;
    forgetOperatorPin();
  }
});

test("the owner list cursor is workspace-bound and recurrences leave the page order intact", async () => {
  const env = fresh();
  for (let i = 0; i < 51; i++) await recordSchedulingReviewFlag({ ...FLAG, course: `90-${100 + i}` });
  const first = (await get(env)).json;
  assert.equal(first.issues.length, 50);
  assert.equal(first.nextCursor, first.issues.at(-1).id);
  await recordSchedulingReviewFlag({ ...FLAG, course: first.issues.at(-1).course, versionId: "v2" });
  const second = (await get(env, SUPER, `?cursor=${first.nextCursor}`)).json;
  assert.equal(second.issues.length, 1);
  assert.equal(second.nextCursor, null);
  assert.ok(first.issues.every((issue) => issue.id !== second.issues[0].id));
  assert.equal((await get(env, SUPER, "?cursor=invalid")).status, 400);
  assert.equal((await get(env, SUPER, `?cursor=${"a".repeat(64)}`)).status, 409);
});

test("owner deletion removes history, keeps private answers and suppresses old occurrences", async () => {
  const env = fresh();
  await recordSchedulingReviewFlag(FLAG);
  const answer = { course: FLAG.course, action: "other", note: "Private synthetic answer" };
  assert.equal((await clarify(env, { ...requestFields, ...answer })).status, 200);
  const [issue] = (await get(env)).json.issues;
  const root = `${COLLECTION}/${issue.id}`;
  assert.equal((await close(env, issue.id)).status, 200);
  assert.equal((await remove(env, issue, ED)).status, 403);
  assert.equal((await remove(env, issue, SUPER, "ws2")).status, 404);
  const deleted = await remove(env, issue);
  assert.deepEqual([deleted.status, deleted.json], [200, { done: true }]);
  assert.deepEqual((await remove(env, issue)).json, { done: true }, "retry after a lost final response is a no-op");
  assert.equal(env.db.read(root), undefined);
  assert.equal(env.db.read(`${root}/resolutions/1`), undefined);
  const markers = [...env.db.docs].filter(([path]) => path.startsWith(`${root}/occurrences/`)).map(([, doc]) => doc);
  assert.deepEqual(markers, [{ deleted: true }]);
  assert.equal((await get(env, SUPER, `?issueId=${issue.id}`)).status, 404);
  assert.deepEqual(await listSchedulingClarifications({ ...FLAG, user: await editor(env), courses: [FLAG.course] }), [answer]);
  await recordSchedulingReviewFlag(FLAG);
  assert.equal((await clarify(env, unchangedDecision, ERIN)).status, 200, "another editor can still answer privately");
  assert.deepEqual((await get(env)).json.issues, [], "same version and private answer cannot republish deleted history");

  await recordSchedulingReviewFlag({ ...FLAG, versionId: "v2" });
  const [replacement] = (await get(env)).json.issues;
  assert.equal(replacement.occurrences, 1);
  assert.equal(replacement.lastStaffAction, undefined);
  assert.notEqual(replacement.recordKey, issue.recordKey);
  assert.equal((await remove(env, issue)).status, 409, "a stale deletion cannot delete the new record");
  assert.equal((await close(env, issue.id, SUPER, `?occurrences=1&recordKey=${issue.recordKey}`)).status, 409);
  const history = await get(env, SUPER, `?issueId=${issue.id}`);
  assert.deepEqual(history.json.occurrences.map((item) => item.versionId), ["v2"]);
});

test("large owner deletions can resume without retaining visible occurrence history", async () => {
  const env = fresh();
  await recordSchedulingReviewFlag(FLAG);
  const [original] = (await get(env)).json.issues;
  const root = `${COLLECTION}/${original.id}`;
  const { recordKey, ...legacy } = env.db.read(root);
  assert.equal(recordKey, original.recordKey);
  env.seed(root, { ...legacy, occurrences: 201 });
  const [issue] = (await get(env)).json.issues;
  assert.match(issue.recordKey, /^[a-f0-9]{64}$/);
  for (let i = 0; i < 200; i++) {
    env.seed(`${root}/occurrences/${i.toString(16).padStart(64, "0")}`, { at: legacy.lastSeenAt, runId: "r1", versionId: `old${i}` });
  }
  assert.deepEqual((await remove(env, issue)).json, { done: false });
  assert.equal((await get(env)).json.issues[0].deleting, true);
  assert.equal((await get(env, SUPER, `?issueId=${issue.id}`)).status, 404);
  assert.equal((await close(env, issue.id)).status, 409);
  assert.deepEqual((await remove(env, issue)).json, { done: true });
  assert.deepEqual((await get(env)).json.issues, []);
  assert.equal(env.db.read(root), undefined);
  assert.equal([...env.db.docs].filter(([path, row]) => path.startsWith(`${root}/occurrences/`) && row.deleted === true).length, 201);
  assert.deepEqual(chain(env).filter(({ type }) => type.startsWith("schedule.review_delete")).map(({ type, target, details }) => ({ type, target, details })), [
    { type: "schedule.review_delete_progress", target: { workspaceId: "ws1" }, details: {} },
    { type: "schedule.review_deleted", target: { workspaceId: "ws1" }, details: {} },
  ]);
});

test("an authorization that predates an ownership transfer cannot resolve an issue", async () => {
  const env = fresh();
  await recordSchedulingReviewFlag(FLAG);
  const [issue] = (await get(env)).json.issues;
  const req = new Request(`http://localhost${ROUTE}`, { headers: { authorization: env.token(SUPER) } });
  const owner = await requireOwner(req);
  const current = env.db.read("system/owner");
  env.seed("system/owner", { ...current, email: ERIN, uid: `uid-${ERIN}`, googleSub: `sub-${ERIN}`, gen: current.gen + 1 });
  await assert.rejects(resolveSchedulingReviewIssue(owner, FLAG.workspaceId, issue.id), { status: 409 });
  assert.equal(env.db.read(`${COLLECTION}/${issue.id}`).state, "open");
});

test("a clarification is scoped to one version, and its private note stays out of owner and audit records", async () => {
  const env = fresh();
  env.clock.set(Date.UTC(2026, 10, 23));
  await recordSchedulingReviewFlag(FLAG);
  const [issue] = (await get(env)).json.issues;
  const note = "Private synthetic scheduling context";
  const answer = { course: FLAG.course, action: "other", note };
  assert.equal((await close(env, issue.id)).json.state, "resolved");
  const before = env.db.read("terms/t1/runs/r1/versions/v1");
  const writes = await Promise.all([
    clarify(env, { ...requestFields, action: "other", note: `   ${note}\n ` }),
    clarify(env, { ...requestFields, action: "other", note }),
  ]);
  for (const response of writes) assert.deepEqual([response.status, response.json], [200, answer]);
  assert.equal((await clarify(env, unchangedDecision)).status, 409);
  const otherNote = { ...requestFields, action: "other", note: "Superseding text" };
  assert.equal((await clarify(env, otherNote)).status, 409);

  const records = [...env.db.docs].filter(([path]) => path.startsWith("terms/t1/scheduling_clarifications/"));
  assert.equal(records.length, 1);
  assert.equal(records[0][1].note, note);
  const user = await editor(env);
  assert.deepEqual(await listSchedulingClarifications({ ...FLAG, user, courses: [FLAG.course, FLAG.course, "90-710"] }), [answer]);
  assert.deepEqual(await listSchedulingClarifications({ ...FLAG, user, versionId: "v2", courses: [FLAG.course] }), []);
  await assert.rejects(listSchedulingClarifications({ ...FLAG, user, workspaceId: "ws2", courses: [FLAG.course] }), { status: 404 });
  assert.deepEqual((await get(env)).json.issues[0], { ...issue, state: "resolved", lastStaffAction: "other", lastStaffActionAt: "2026-11-23T00:00:00.000Z" });
  assert.ok(!JSON.stringify(env.db.read(`${COLLECTION}/${issue.id}`)).includes(note));
  assert.equal(staffWrites(env).length, 1);
  assert.deepEqual(staffWrites(env)[0].details, { reasonCode: "requirement_not_met", course: FLAG.course, action: "other" });
  assert.deepEqual(env.db.read("terms/t1/runs/r1/versions/v1"), before, "the saved schedule is unmodified");
  await env.db.doc(`workspaces/ws1/members/${ED}`).delete();
  await assert.rejects(listSchedulingClarifications({ ...FLAG, user, courses: [FLAG.course] }), { status: 404 });
});

test("two editors can independently answer the same flag on the same saved version", async () => {
  const env = fresh();
  await recordSchedulingReviewFlag(FLAG);
  const note = "Private first editor answer.";
  assert.equal((await clarify(env, { ...requestFields, action: "other", note })).status, 200);
  const other = await requireRole(new Request("http://localhost/api/x", { headers: { authorization: env.token(ERIN) } }), "editor");
  assert.deepEqual(await listSchedulingClarifications({ ...FLAG, user: other, courses: [FLAG.course] }), []);
  assert.equal((await clarify(env, unchangedDecision, ERIN)).status, 200);
  const first = await editor(env);
  assert.deepEqual(await listSchedulingClarifications({ ...FLAG, user: first, courses: [FLAG.course] }), [
    { course: FLAG.course, action: "other", note },
  ]);
  assert.deepEqual(await listSchedulingClarifications({ ...FLAG, user: other, courses: [FLAG.course] }), [
    { course: FLAG.course, action: "keep_unplaced", note: null },
  ]);
  assert.equal((await get(env)).json.issues[0].occurrences, 1);
});

test("clarification accepts only a recorded course occurrence and bounded notes", async () => {
  const env = fresh();
  assert.equal((await clarify(env, unchangedDecision)).status, 409, "a client cannot invent a recorded course");
  await recordSchedulingReviewFlag(FLAG);
  assert.equal((await clarify(env, { ...unchangedDecision, course: "90-710" })).status, 409);
  for (const body of [
    { ...unchangedDecision, course: "invalid" },
    { ...unchangedDecision, action: "move" },
    { ...unchangedDecision, note: "Choose Other for this" },
    { ...requestFields, action: "other", note: " " },
    { ...requestFields, action: "other", note: 123 },
    { ...requestFields, action: "other", note: "x".repeat(501) },
  ]) assert.equal((await clarify(env, body)).status, 400, JSON.stringify(body).slice(0, 200));
  assert.equal(staffWrites(env).length, 0);
  const kept = await clarify(env, unchangedDecision);
  assert.deepEqual([kept.status, kept.json], [200, { course: FLAG.course, action: "keep_unplaced", note: null }]);
});

test("clarification refuses stale runs and terms, read-only staff, and revoked membership", async () => {
  const env = fresh();
  await recordSchedulingReviewFlag(FLAG);
  env.seed("access/vera@school.edu", { role: "viewer" });
  env.seed("workspaces/ws1/members/vera@school.edu", { role: "editor" });
  forgetNoAccess("vera@school.edu");
  assert.equal((await clarify(env, unchangedDecision, "vera@school.edu")).status, 403);
  assert.equal((await clarify(env, unchangedDecision, ED, "tother")).status, 404);
  assert.equal((await clarify(env, { ...unchangedDecision, runId: "r2" })).status, 409);
  assert.equal((await clarify(env, { ...unchangedDecision, versionId: "v2" })).status, 409);

  const term = env.db.read("terms/t1");
  env.seed("terms/t1", { ...term, status: "final" });
  assert.equal((await clarify(env, unchangedDecision)).status, 409);
  env.seed("terms/t1", term);
  const ref = env.db.doc(`workspaces/ws1/members/${ED}`);
  await ref.delete();
  assert.equal((await clarify(env, unchangedDecision)).status, 404, "a previously cached membership cannot save");
  env.seed(ref.path, { role: "editor" });
  env.seed(`access/${ED}`, { role: "viewer" });
  assert.equal((await clarify(env, unchangedDecision)).status, 403, "a previously cached app role cannot save");
  assert.equal(staffWrites(env).length, 0);
});

test("a head change during the clarification transaction prevents an obsolete response", async () => {
  const env = fresh();
  await recordSchedulingReviewFlag(FLAG);
  const runPath = "terms/t1/runs/r1";
  const transact = env.db.runTransaction.bind(env.db);
  let changed = false;
  env.db.runTransaction = (fn) => transact((tx) => {
    const getAll = tx.getAll.bind(tx);
    tx.getAll = async (...refs) => {
      const docs = await getAll(...refs);
      if (!changed && refs.some((ref) => ref.path === runPath)) {
        changed = true;
        env.seed(runPath, { ...env.db.read(runPath), headVersionId: "v2" });
      }
      return docs;
    };
    return fn(tx);
  });
  assert.equal((await clarify(env, unchangedDecision)).status, 409);
  assert.ok(changed && env.db.aborts > 0);
  assert.equal(staffWrites(env).length, 0);
  assert.deepEqual(await listSchedulingClarifications({ ...FLAG, user: await editor(env), courses: [FLAG.course] }), []);
});
