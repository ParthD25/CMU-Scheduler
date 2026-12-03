// node --test src/lib/files-workspace.test.mjs — where POST /api/files files a document (Codex audit): through the REAL
// route on the in-memory Firestore, an editor in two workspaces files a term's document in THAT term's workspace (not
// their own), another workspace's term is 404, a file of no term must name one of their workspaces (none named is 400,
// a workspace they are not in is 404), and a one-workspace person's file of no term still lands in their only one.
// Synthetic fixture only.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { adminDb, forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");

const R = { files: await import(new URL("../app/api/files/route.ts", import.meta.url).href) };

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  // Ed (editor of Erin's ws1) also owns wsE, which sorts first: the old "own, else first" rule filed everything there
  env.seed("workspaces/wsE", { name: "ed's workspace", ownerEmail: fx.ED, createdAt: fx.past(50), createdBy: fx.ED });
  env.seed(`workspaces/wsE/members/${fx.ED}`, { role: "owner", invitedBy: fx.ED, createdAt: fx.past(50) });
  env.seed(`users/${fx.ED}`, { personalWorkspaceId: "wsE", workspaceIds: ["ws1", "wsE"], createdAt: fx.past(100), updatedAt: fx.past(5) });
  for (const e of [fx.ERIN, fx.ED]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
}
const post = (email, extra) =>
  fx.call(R.files, "POST", { email, body: { year: 2027, program: "BIDA", filename: "notes.xlsx", data: Buffer.from("PK notes").toString("base64"), source: "manual", ...extra } }, env);

test("a two-workspace editor's term document lands in the term's workspace, whatever workspace the body names", async () => {
  fresh();
  const r = await post(fx.ED, { termId: "t1" });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.file.workspaceId, "ws1"); // was wsE (Ed's own) before the fix
  const forged = await post(fx.ED, { termId: "t1", workspaceId: "wsE" });
  assert.equal(forged.status, 201, forged.text);
  assert.equal(forged.json.file.workspaceId, "ws1", "the term decides, not the body");
});

test("filing under another workspace's term is refused (404, as every term route) and nothing is written", async () => {
  fresh();
  const before = env.db.list("archives").length;
  const r = await post(fx.ED, { termId: "tother" });
  assert.equal(r.status, 404, r.text); // was 201, filed in wsE under ws2's term
  assert.equal(r.json.error, "Term not found.");
  assert.equal(env.db.list("archives").length, before);
});

test("a file of no term: two workspaces must name one of theirs; one workspace files there unasked", async () => {
  fresh();
  const none = await post(fx.ED, {});
  assert.equal(none.status, 400, none.text); // was 201 in wsE, a guess
  assert.equal(none.json.error, "Choose the term or the workspace to file this in.");

  const named = await post(fx.ED, { workspaceId: "ws1" });
  assert.equal(named.status, 201, named.text);
  assert.equal(named.json.file.workspaceId, "ws1");

  const forged = await post(fx.ED, { workspaceId: "ws2" });
  assert.equal(forged.status, 404, forged.text); // was 201 in wsE (the field was ignored)
  assert.equal(forged.json.error, "Workspace not found.");

  const only = await post(fx.ERIN, {});
  assert.equal(only.status, 201, only.text);
  assert.equal(only.json.file.workspaceId, "ws1");
});

test("a member removed on another server instance cannot file a no-term document there (members doc read fresh)", async () => {
  fresh();
  // Ed's workspace list is memoized on this instance (30 s) by a request that lists it
  assert.equal((await post(fx.ED, {})).status, 400);
  // Erin removes Ed from ws1 on ANOTHER instance: this one's memo is not forgotten
  await adminDb().doc(`workspaces/ws1/members/${fx.ED}`).delete();
  env.seed(`users/${fx.ED}`, { personalWorkspaceId: "wsE", workspaceIds: ["wsE"], createdAt: fx.past(100), updatedAt: fx.past(1) });
  const before = env.db.list("archives").length;
  const r = await post(fx.ED, { workspaceId: "ws1" });
  assert.equal(r.status, 404, r.text); // was 201 from the stale memo
  assert.equal(r.json.error, "Workspace not found.");
  assert.equal(env.db.list("archives").length, before);
});

test("who may file and which term ids are taken: viewer and advisor 403, a deleted own term files, odd ids refused", async () => {
  fresh();
  const VI = "vi@school.edu";
  const AD = "adv@school.edu";
  env.seed(`access/${VI}`, { role: "viewer", name: null, addedBy: fx.ERIN, addedAt: fx.past(10), updatedBy: fx.ERIN, updatedAt: fx.past(10) });
  env.seed(`workspaces/ws1/members/${VI}`, { role: "viewer", invitedBy: fx.ERIN, createdAt: fx.past(10) });
  env.seed(`users/${VI}`, { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(10), updatedAt: fx.past(10) });
  env.seed(`access/${AD}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true }));
  const before = env.db.list("archives").length;
  for (const who of [VI, AD]) {
    for (const extra of [{ termId: "t1" }, { workspaceId: "ws1" }]) {
      const r = await post(who, extra);
      assert.equal(r.status, 403, `${who} ${JSON.stringify(extra)}: ${r.text}`);
    }
  }
  assert.equal(env.db.list("archives").length, before, "nothing written for a viewer or an advisor");

  // a ws1 member whose workspace role is viewer (global role editor) cannot file under ws1's term
  env.seed(`workspaces/ws1/members/${fx.ED}`, { role: "viewer", invitedBy: fx.ERIN, createdAt: fx.past(100) });
  const viewerMember = await post(fx.ED, { termId: "t1" });
  assert.equal(viewerMember.status, 404, viewerMember.text);
  env.seed(`workspaces/ws1/members/${fx.ED}`, { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(100) });

  // t9 is ws1's, soft-deleted: its documents still file there (allowDeleted)
  const deleted = await post(fx.ED, { termId: "t9" });
  assert.equal(deleted.status, 201, deleted.text);
  assert.equal(deleted.json.file.workspaceId, "ws1");

  const mid = env.db.list("archives").length;
  for (const termId of [" t1", "t1 ", "T1"]) {
    const r = await post(fx.ED, { termId });
    assert.ok(r.status === 400 || r.status === 404, `${JSON.stringify(termId)}: ${r.status} ${r.text}`);
  }
  // a non-string term id is no term: the named workspace decides, and Ed is not in wsOther
  const arr = await post(fx.ED, { termId: ["t1"], workspaceId: "wsOther" });
  assert.equal(arr.status, 404, arr.text);
  assert.equal(env.db.list("archives").length, mid);
});
