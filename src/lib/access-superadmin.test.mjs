// node --test src/lib/access-superadmin.test.mjs — round 10 stream O (O1, O2): a super admin is added in one step, or a
// row made one, after a confirm (409 confirm_required until then, nothing written), logged as confirmed in the chain and
// the Access log; every staff add is .edu, a super admin's too; the platform operator's add joins the workspace it names
// (checked like a workspace member add) or none; GET /api/access says whether an operator is configured, never who.
// Through the REAL route handlers on the in-memory Firestore, synthetic people only.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { forgetOperatorPin } = await import("./operator.ts");
const ST = await import("./store.ts");
const { chain, seqOf } = await import("./chain-test.mjs");

const access = await import(new URL("../app/api/access/route.ts", import.meta.url).href);

const OWNER = fx.SUPER; // the App owner (system/owner, no row), owner of ws0
const SA = "sa@school.edu"; // a stored super admin, admin of ws1
const OPER = "operator@example.com"; // the platform operator (env + captured uid, no row)
const NEW = "new.super@school.edu";
const staff = (role, extra = {}) => ({ role, name: null, download: true, addedBy: OWNER, addedAt: fx.past(10), updatedBy: OWNER, updatedAt: fx.past(10), ...extra });

let env;
function fresh({ operator = true } = {}) {
  if (operator) process.env.PLATFORM_OPERATOR_EMAIL = OPER;
  else delete process.env.PLATFORM_OPERATOR_EMAIL;
  delete process.env.PLATFORM_OPERATOR_UID;
  delete process.env.PLATFORM_OPERATOR_GOOGLE_SUB;
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed("system/operator", { email: OPER, uid: `uid-${OPER}`, googleSub: `sub-${OPER}`, capturedAt: fx.past(3) });
  forgetOperatorPin();
  env.seed(`users/${OWNER}`, { personalWorkspaceId: "ws0", workspaceIds: ["ws0"], createdAt: fx.past(100), updatedAt: fx.past(100) });
  env.seed("workspaces/ws0", { name: "owner's workspace", ownerEmail: OWNER, createdAt: fx.past(100), createdBy: OWNER });
  env.seed(`workspaces/ws0/members/${OWNER}`, { role: "owner", invitedBy: OWNER, createdAt: fx.past(100) });
  env.seed(`access/${SA}`, staff("superadmin"));
  env.seed(`workspaces/ws1/members/${SA}`, { role: "admin", invitedBy: OWNER, createdAt: fx.past(5) });
  env.seed(`users/${SA}`, { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(5), updatedAt: fx.past(5) });
  forgetWorkspaces();
  for (const e of [OWNER, SA, OPER, fx.ERIN, NEW, "ann@school.edu"]) forgetNoAccess(e);
  return env;
}
const post = (body, email = OWNER) => fx.call(access, "POST", { email, body }, env);

test("O1: adding a super admin without confirm is 409 confirm_required in plain words, and writes nothing", async () => {
  fresh();
  const seq = seqOf(env);
  const r = await post({ action: "add", email: NEW, role: "superadmin" });
  assert.deepEqual([r.status, r.json.code, r.json.error], [409, "confirm_required", ST.confirmSuperAdminGrant(NEW)]);
  assert.equal(env.db.read(`access/${NEW}`), undefined);
  assert.equal(seqOf(env), seq, "no chain entry");
  assert.ok(!env.db.list("access_log").some((l) => l.email === NEW), "no Access log row");
});

test("O1: with confirm, one step: a super admin row, access.added (role, confirmed), the Access log row, and admin of the adder's workspace", async () => {
  fresh();
  const r = await post({ action: "add", email: NEW, role: "superadmin", confirm: true });
  assert.equal(r.status, 201, r.text);
  assert.equal(env.db.read(`access/${NEW}`).role, "superadmin");
  assert.equal(env.db.read(`access/${NEW}`).download, true);
  const added = chain(env).find((e) => e.type === "access.added" && e.target.email === NEW);
  assert.deepEqual([added.details.role, added.details.confirmed], ["superadmin", true]);
  const joined = chain(env).find((e) => e.type === "workspace.member_added" && e.target.email === NEW);
  assert.deepEqual([joined.target.workspaceId, joined.details.role], ["ws0", "admin"]);
  assert.equal(env.db.read(`workspaces/ws0/members/${NEW}`).role, "admin");
  const row = env.db.list("access_log").find((l) => l.action === "add" && l.email === NEW);
  assert.deepEqual([row.role, row.confirmed], ["superadmin", true]);
  assert.match(r.json.workspaceNote, /joined owner's workspace \(admin\)/);
  // they sign in as a super admin at once
  assert.equal((await fx.call(await import(new URL("../app/api/me/route.ts", import.meta.url).href), "GET", { email: NEW, path: "/api/me?lite=1" }, env)).json.role, "superadmin");
});

test("O1: a plain stored super admin adds one too (no cap, no fresh sign-in); an admin is refused; .edu only; no co-owner here", async () => {
  fresh();
  assert.equal((await post({ action: "add", email: NEW, role: "superadmin", confirm: true }, SA)).status, 201);
  const admin = await post({ action: "add", email: "x.super@school.edu", role: "superadmin", confirm: true }, fx.ERIN);
  assert.equal(admin.status, 403);
  assert.equal(env.db.read("access/x.super@school.edu"), undefined);
  const gmail = await post({ action: "add", email: "someone@example.com", role: "superadmin", confirm: true });
  assert.deepEqual([gmail.status, gmail.json.error], [400, "Staff accounts must end in .edu (for example name@andrew.cmu.edu)."]);
  const promoteGmail = await post({ action: "update", email: "personal.advisor@example.com", role: "superadmin", confirm: true });
  assert.equal(promoteGmail.status, 400, "a promote is .edu only too (the round 2 exemption is gone)");
  const coOwner = await post({ action: "add", email: "y.super@school.edu", role: "superadmin", confirm: true, coOwner: true });
  assert.equal(coOwner.status, 400);
  assert.equal(env.db.read("access/y.super@school.edu"), undefined);
});

test("O1: adding a super admin over an advisor row: staff wins, the advisor removal is logged next to the add", async () => {
  fresh();
  const r = await post({ action: "add", email: "ann@school.edu", role: "superadmin", confirm: true });
  assert.equal(r.status, 201, r.text);
  assert.equal(env.db.read("access/ann@school.edu").role, "superadmin");
  assert.ok(env.db.list("access_log").some((l) => l.action === "advisor_remove" && l.email === "ann@school.edu" && l.via === "staff_add"));
  const types = chain(env).filter((e) => e.target.email === "ann@school.edu").map((e) => e.type);
  assert.deepEqual(types.slice(0, 2), ["access.removed", "access.added"]);
});

test("O1: making a row a super admin asks first (409, nothing written) and is logged as confirmed", async () => {
  fresh();
  const seq = seqOf(env);
  const ask = await post({ action: "update", email: fx.ED, role: "superadmin" });
  assert.deepEqual([ask.status, ask.json.code, ask.json.error], [409, "confirm_required", ST.confirmSuperAdminGrant(fx.ED)]);
  assert.equal(env.db.read(`access/${fx.ED}`).role, "editor");
  assert.equal(seqOf(env), seq);
  const ok = await post({ action: "update", email: fx.ED, role: "superadmin", confirm: true });
  assert.equal(ok.status, 200, ok.text);
  const entry = chain(env).filter((e) => e.type === "access.role_changed").at(-1);
  assert.deepEqual([entry.details.before, entry.details.after, entry.details.confirmed], ["editor", "superadmin", true]);
  assert.equal(env.db.list("access_log").find((l) => l.action === "update" && l.email === fx.ED).confirmed, true);
  // a super admin's other changes (name, downloads) aren't a grant: no question
  assert.equal((await post({ action: "update", email: fx.ED, role: "superadmin", name: "Ed" })).status, 200);
});

test("O1: the operator's add joins the workspace it names (any; checked like a member add), else none with the note", async () => {
  fresh();
  const none = await post({ action: "add", email: "none@school.edu", role: "editor" }, OPER);
  assert.equal(none.status, 201, none.text);
  assert.equal(none.json.workspaceNote, ST.joinedWorkspaceNote("none@school.edu", null, "operator"));
  assert.ok(!chain(env).some((e) => e.type === "workspace.member_added" && e.target.email === "none@school.edu"));
  const into = await post({ action: "add", email: "into@school.edu", role: "editor", workspaceId: "ws1" }, OPER);
  assert.equal(into.status, 201, into.text);
  assert.equal(env.db.read("workspaces/ws1/members/into@school.edu").role, "editor");
  assert.deepEqual(env.db.read("users/into@school.edu").workspaceIds, ["ws1"]);
  const entry = chain(env).find((e) => e.type === "workspace.member_added" && e.target.email === "into@school.edu");
  assert.deepEqual([entry.actor.role, entry.actor.operator, entry.target.workspaceId, entry.details.via], ["operator", true, "ws1", "access_add"]);
  assert.equal(into.json.workspaceNote, "into@school.edu joined erin's workspace (can edit), so they see its terms.");
  // a super admin added by the operator into a workspace administers it
  assert.equal((await post({ action: "add", email: NEW, role: "superadmin", confirm: true, workspaceId: "ws0" }, OPER)).status, 201);
  assert.equal(env.db.read(`workspaces/ws0/members/${NEW}`).role, "admin");
  // a workspace that doesn't exist: 404, nothing written
  const ghost = await post({ action: "add", email: "ghost@school.edu", role: "editor", workspaceId: "wsnope" }, OPER);
  assert.equal(ghost.status, 404);
  assert.equal(env.db.read("access/ghost@school.edu"), undefined);
});

test("O1: anyone else may name only a workspace they own or administer; a workspace is named on Add only", async () => {
  fresh();
  // SA administers ws1 but not ws0
  const foreign = await post({ action: "add", email: "f@school.edu", role: "editor", workspaceId: "ws0" }, SA);
  assert.equal(foreign.status, 404);
  assert.equal(env.db.read("access/f@school.edu"), undefined);
  const own = await post({ action: "add", email: "g@school.edu", role: "viewer", workspaceId: "ws1" }, SA);
  assert.equal(own.status, 201, own.text);
  assert.equal(env.db.read("workspaces/ws1/members/g@school.edu").role, "editor");
  const bad = await post({ action: "add", email: "h@school.edu", role: "viewer", workspaceId: "../x" }, SA);
  assert.equal(bad.status, 400);
  const onUpdate = await post({ action: "update", email: fx.ED, name: "Ed", workspaceId: "ws1" });
  assert.equal(onUpdate.status, 400);
});

test("O2: GET /api/access says whether a platform operator is configured, never its address; the operator is no row", async () => {
  fresh();
  const on = await fx.call(access, "GET", { email: OWNER }, env);
  assert.equal(on.json.operatorConfigured, true);
  assert.ok(!on.text.includes(OPER), "the operator's address is not in the answer");
  assert.ok(!on.json.people.some((p) => p.email === OPER));
  fresh({ operator: false });
  const off = await fx.call(access, "GET", { email: OWNER }, env);
  assert.equal(off.json.operatorConfigured, false);
  // a .edu value is refused, so it isn't "configured"
  process.env.PLATFORM_OPERATOR_EMAIL = "ops@school.edu";
  assert.equal((await fx.call(access, "GET", { email: OWNER }, env)).json.operatorConfigured, false);
  process.env.PLATFORM_OPERATOR_EMAIL = OPER;
});
