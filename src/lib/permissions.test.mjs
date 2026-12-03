// node --test src/lib/permissions.test.mjs — round 5 §2: sharing permissions. The pure rules (permissions.ts, the advisor
// row parser and the add form check), then the REAL route handlers against the in-memory Firestore
// (test-firestore.mjs): a read-only viewer reads but never writes, every download and export answers one plain
// sentence when download is off, an advisor's two settings are chosen on Add and changed with "Permissions" (audited
// before and after), and nothing written before round 5 changes behaviour.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { advisorAccessOf, downloadOf, permissionsOf, DOWNLOAD_REFUSAL, STAFF_READ_ONLY, NO_PERMISSIONS } = await import("./permissions.ts");
const { advisorAddError, parseAdvisorDoc, permissionsError } = await import("./advisors.ts");
const { hasRole, isStaffRole, roleFor } = await import("./roles.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  me: await route("me"),
  terms: await route("terms"),
  term: await route("terms/[termId]"),
  runs: await route("terms/[termId]/runs"),
  versions: await route("terms/[termId]/runs/[runId]/versions"),
  audit: await route("terms/[termId]/audit"),
  requests: await route("terms/[termId]/requests"),
  files: await route("files"),
  file: await route("files/[id]"),
  zip: await route("files/zip"),
  workspaces: await route("workspaces"),
  access: await route("access"),
  advisors: await route("access/advisors"),
  advisorFile: await route("advisor/terms/[termId]/files/[program]"),
  advisorTerm: await route("advisor/terms/[termId]"),
};

const VIEWER = "vera@school.edu"; // read-only staff, download on
const VIEWER_NODL = "vic@school.edu"; // read-only staff, download off
const EDITOR_NODL = "nod@school.edu"; // editor, download off
const ANN = "ann@school.edu"; // legacy advisor row (no access/download fields)
const EDIT = "edie@school.edu"; // advisor: Can edit, download on
const READ_NODL = "rhea@school.edu"; // advisor: Read only, download off
const EMAILS = [VIEWER, VIEWER_NODL, EDITOR_NODL, ANN, EDIT, READ_NODL, fx.ERIN, fx.ED, fx.SUPER, "new@school.edu", "new2@school.edu"];
const t1 = { termId: "t1" };
const r1 = { termId: "t1", runId: "r1" };

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  const staff = (role, extra = {}) => ({ role, name: null, addedBy: fx.SUPER, addedAt: fx.past(10), updatedBy: fx.SUPER, updatedAt: fx.past(10), ...extra });
  env.seed(`access/${VIEWER}`, staff("viewer", { download: true }));
  env.seed(`access/${VIEWER_NODL}`, staff("viewer", { download: false }));
  env.seed(`access/${EDITOR_NODL}`, staff("editor", { download: false }));
  for (const e of [VIEWER, VIEWER_NODL, EDITOR_NODL]) {
    env.seed(`workspaces/ws1/members/${e}`, { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(5) });
    env.seed(`users/${e}`, { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(5), updatedAt: fx.past(5) });
  }
  env.seed(`access/${EDIT}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true }));
  env.seed(`access/${READ_NODL}`, fx.advisorDoc(["BIDA"], { access: "read", download: false }));
  for (const e of EMAILS) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const log = (action) => env.db.list("access_log").filter((e) => e.action === action);
const ymd = (days) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

// ---------- the pure rules ----------
test("permissionsOf: super admin everything; admin/editor edit; viewer reads; advisor by its row; no role nothing", () => {
  assert.deepEqual(permissionsOf("superadmin", { download: false }), { canEdit: true, canDownload: true });
  assert.deepEqual(permissionsOf("admin", {}), { canEdit: true, canDownload: true });
  assert.deepEqual(permissionsOf("editor", { download: false }), { canEdit: true, canDownload: false });
  assert.deepEqual(permissionsOf("viewer", { download: true }), { canEdit: false, canDownload: true });
  assert.deepEqual(permissionsOf("viewer", { download: false }), { canEdit: false, canDownload: false });
  assert.deepEqual(permissionsOf("advisor", { access: "edit", download: false }), { canEdit: true, canDownload: false });
  assert.deepEqual(permissionsOf("advisor", { access: "read", download: true }), { canEdit: false, canDownload: true });
  assert.deepEqual(permissionsOf(null, { access: "edit", download: true }), NO_PERMISSIONS);
  // a bare role string (older callers) or odd values never widen anything
  assert.deepEqual(permissionsOf("advisor", "advisor"), { canEdit: false, canDownload: true });
  assert.equal(advisorAccessOf({ access: "EDIT" }), "read");
  assert.equal(downloadOf({ download: "yes" }), false);
});

test("legacy rows (no fields) keep today's behaviour: advisor reads and downloads; staff download", () => {
  assert.deepEqual(permissionsOf("advisor", fx.advisorDoc(["BIDA"])), { canEdit: false, canDownload: true });
  assert.deepEqual(permissionsOf("editor", { role: "editor" }), { canEdit: true, canDownload: true });
  const g = parseAdvisorDoc(ANN, fx.advisorDoc(["BIDA"]));
  assert.equal(g.access, "read");
  assert.equal(g.download, true);
  const g2 = parseAdvisorDoc(EDIT, fx.advisorDoc(["BIDA"], { access: "edit", download: false }));
  assert.equal(g2.access, "edit");
  assert.equal(g2.download, false);
});

test("viewer sits between advisor and editor: staff, passes reads, fails writes", () => {
  assert.equal(roleFor(VIEWER, true, { role: "viewer" }), "viewer");
  assert.equal(roleFor("viewer@gmail.example.com", true, { role: "viewer" }), null, "staff need .edu");
  assert.equal(isStaffRole("viewer"), true);
  assert.equal(hasRole("viewer", "viewer"), true);
  assert.equal(hasRole("viewer", "editor"), false);
  assert.equal(hasRole("editor", "viewer"), true);
  assert.equal(hasRole("advisor", "viewer"), false);
});

test("the add form checks the two settings (each may be left out)", () => {
  const base = { email: "new@school.edu", programs: ["BIDA"], terms: ["t1"], newestTermOnly: false, expiresYmd: ymd(30) };
  assert.equal(advisorAddError(base, { staff: false }), null);
  assert.equal(advisorAddError({ ...base, access: "edit", download: true }, { staff: false }), null);
  assert.match(advisorAddError({ ...base, access: "owner" }, { staff: false }), /Can edit/);
  assert.match(advisorAddError({ ...base, download: "true" }, { staff: false }), /on or off/);
  assert.equal(permissionsError({}), null);
});

// ---------- /api/me carries both permissions, the lite answer too ----------
test("/api/me (full and lite) answers canEdit and canDownload for every kind of person", async () => {
  fresh();
  const want = {
    [fx.SUPER]: [true, true],
    [fx.ERIN]: [true, true],
    [fx.ED]: [true, true],
    [EDITOR_NODL]: [true, false],
    [VIEWER]: [false, true],
    [VIEWER_NODL]: [false, false],
    [ANN]: [false, true],
    [EDIT]: [true, true],
    [READ_NODL]: [false, false],
    "old@school.edu": [false, false], // expired advisor
    "nobody@school.edu": [false, false],
  };
  for (const [email, [canEdit, canDownload]] of Object.entries(want)) {
    for (const path of ["/api/me", "/api/me?lite=1"]) {
      const r = await call(R.me, "GET", { email, path });
      assert.equal(r.status, 200, `${email} ${path}`);
      assert.deepEqual([r.json.canEdit, r.json.canDownload], [canEdit, canDownload], `${email} ${path}`);
    }
  }
});

// ---------- read-only staff ----------
test("a viewer reads every staff read (terms, runs, versions, audit, workspaces) and is refused every write", async () => {
  fresh();
  for (const [mod, params] of [[R.terms, {}], [R.term, t1], [R.runs, t1], [R.versions, r1], [R.audit, t1], [R.requests, t1], [R.workspaces, {}], [R.files, {}]]) {
    const r = await call(mod, "GET", { email: VIEWER, params });
    assert.equal(r.status, 200, `GET ${r.text}`);
  }
  const writes = [
    [R.versions, "POST", r1, { kind: "undo", baseVersionId: "v1" }],
    [R.runs, "POST", t1, {}],
    [R.requests, "POST", t1, { id: "x", action: "reject" }],
    [R.term, "PATCH", t1, { advisorEmails: {} }],
    [R.audit, "POST", t1, { action: "acknowledge", runId: "r1", versionId: "v1", item: "practice" }],
    [R.files, "POST", {}, { filename: "a.xlsx", data: "" }],
    [R.file, "DELETE", { id: "fbida" }, undefined],
  ];
  for (const [mod, method, params, body] of writes) {
    const r = await call(mod, method, { email: VIEWER, params, body });
    assert.equal(r.status, 403, `${method} answered ${r.status}: ${r.text}`);
    assert.equal(r.json.error, STAFF_READ_ONLY);
  }
  assert.equal(env.db.read("terms/t1/runs/r1").versionCounter, 1, "nothing was written");
  assert.equal(env.db.read("archives/fbida").deleted, false);
});

test("a viewer gets no empty workspace of their own; an editor still does", async () => {
  fresh();
  env.seed("access/fresh.viewer@school.edu", { role: "viewer", download: true, name: null, addedBy: fx.SUPER, addedAt: fx.past(1), updatedBy: fx.SUPER, updatedAt: fx.past(1) });
  env.seed("access/fresh.editor@school.edu", { role: "editor", name: null, addedBy: fx.SUPER, addedAt: fx.past(1), updatedBy: fx.SUPER, updatedAt: fx.past(1) });
  const v = await call(R.workspaces, "GET", { email: "fresh.viewer@school.edu" });
  assert.deepEqual(v.json.workspaces, []);
  const e = await call(R.workspaces, "GET", { email: "fresh.editor@school.edu" });
  assert.equal(e.json.workspaces.length, 1);
  assert.equal(e.json.workspaces[0].role, "owner");
});

// ---------- download off: one plain sentence on every download and export ----------
test("download off: file download, zip and recording an export answer the one sentence; file details still load", async () => {
  fresh();
  for (const email of [EDITOR_NODL, VIEWER_NODL]) {
    const file = await call(R.file, "GET", { email, params: { id: "fbida" } });
    assert.equal(file.status, 403, file.text);
    assert.equal(file.json.error, DOWNLOAD_REFUSAL);
    const meta = await call(R.file, "GET", { email, params: { id: "fbida" }, path: "/api/files/fbida?meta=1" });
    assert.equal(meta.status, 200, "the details are not a download");
    const zip = await call(R.zip, "GET", { email, path: "/api/files/zip?year=2027" });
    assert.equal(zip.status, 403);
    assert.equal(zip.json.error, DOWNLOAD_REFUSAL);
    const exp = await call(R.audit, "POST", { email, params: t1, body: { action: "export", runId: "r1", versionId: "v1", file: "schedule.xlsx" } });
    assert.equal(exp.status, 403);
    assert.equal(exp.json.error, DOWNLOAD_REFUSAL);
  }
  // the same calls with download on go through
  assert.equal((await call(R.file, "GET", { email: VIEWER, params: { id: "fbida" } })).status, 200);
  assert.equal((await call(R.file, "GET", { email: fx.ED, params: { id: "fbida" } })).status, 200);
  const viewerExport = await call(R.audit, "POST", { email: VIEWER, params: t1, body: { action: "export", runId: "r1", versionId: "v1", file: "schedule.xlsx" } });
  assert.equal(viewerExport.status, 201, "a viewer with download on may record an export");
});

test("an advisor's workbook download follows their row: legacy and download-on get it, download-off is refused", async () => {
  fresh();
  const path = { termId: "t1", program: "BIDA" };
  assert.equal((await call(R.advisorFile, "GET", { email: ANN, params: path })).status, 200, "legacy row keeps the download");
  assert.equal((await call(R.advisorFile, "GET", { email: EDIT, params: path })).status, 200);
  const off = await call(R.advisorFile, "GET", { email: READ_NODL, params: path });
  assert.equal(off.status, 403);
  assert.equal(off.json.error, DOWNLOAD_REFUSAL);
  // the term view itself is not a download
  assert.equal((await call(R.advisorTerm, "GET", { email: READ_NODL, params: t1 })).status, 200);
});

// ---------- advisors: chosen on Add, changed with Permissions, audited ----------
test("Add advisor writes both settings: Read only and download off by default, or what Erin picked; the log says so", async () => {
  fresh();
  const add = (email, extra) =>
    call(R.advisors, "POST", { email: fx.ERIN, body: { action: "add", email, programs: ["BIDA"], terms: ["t1"], newestTermOnly: false, expiresYmd: ymd(30), ...extra } });
  assert.equal((await add("new@school.edu", {})).status, 201);
  const row = env.db.read("access/new@school.edu");
  assert.equal(row.access, "read");
  assert.equal(row.download, false);
  assert.equal((await add("new2@school.edu", { access: "edit", download: true })).status, 201);
  const row2 = env.db.read("access/new2@school.edu");
  assert.equal(row2.access, "edit");
  assert.equal(row2.download, true);
  const entries = log("advisor_add");
  assert.deepEqual(entries.map((e) => [e.email, e.access, e.download]).sort(), [["new2@school.edu", "edit", true], ["new@school.edu", "read", false]]);
  const bad = await add("new3@school.edu", { access: "admin" });
  assert.equal(bad.status, 400);
  // the Advisors list shows the effective values, the legacy row included
  const list = await call(R.advisors, "GET", { email: fx.ERIN });
  const ann = list.json.advisors.find((a) => a.email === ANN);
  assert.deepEqual([ann.access, ann.download], ["read", true]);
});

test("Permissions may narrow as well as widen; each change is one permissions_changed entry, before and after", async () => {
  fresh();
  const set = (email, access, download, actor = fx.ERIN) => call(R.advisors, "POST", { email: actor, body: { action: "permissions", email, access, download } });
  const up = await set(ANN, "edit", true);
  assert.equal(up.status, 200, up.text);
  assert.deepEqual([env.db.read(`access/${ANN}`).access, env.db.read(`access/${ANN}`).download], ["edit", true]);
  const down = await set(ANN, "read", false);
  assert.equal(down.status, 200);
  const entries = log("permissions_changed").filter((e) => e.email === ANN);
  assert.deepEqual(
    entries.map((e) => [e.previousAccess, e.access, e.previousDownload, e.download]),
    [["read", "edit", true, true], ["edit", "read", true, false]],
  );
  assert.ok(entries.every((e) => e.workspaceId === "ws1" && e.role === "advisor" && e.actor === fx.ERIN));
  // shown in the Advisors panel's log
  const list = await call(R.advisors, "GET", { email: fx.ERIN });
  assert.equal(list.json.log.filter((e) => e.action === "permissions_changed").length, 2);
  // nothing to change; not signed out (no sessions_revoked); another workspace's advisor is not theirs; editors can't
  assert.equal((await set(ANN, "read", false)).status, 400);
  assert.equal(log("sessions_revoked").length, 0);
  assert.equal((await set("ws2adv@school.edu", "edit", true)).status, 404);
  assert.equal((await set(ANN, "edit", true, fx.ED)).status, 403);
  assert.equal((await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "permissions", email: ANN } })).status, 400, "one setting at least");
});

test("Permissions sends only what changed: a dialog opened before another admin's change can't write that change back", async () => {
  fresh();
  const perm = (body, actor = fx.ERIN) => call(R.advisors, "POST", { email: actor, body: { action: "permissions", email: EDIT, ...body } });
  // Edie is Can edit · download on. Admin B (the super admin) turns edit off; Erin's dialog, opened before, only unticks
  // download and sends just that: Edie stays Read only.
  assert.equal((await perm({ access: "read" }, fx.SUPER)).status, 200);
  const r = await perm({ download: false });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([env.db.read(`access/${EDIT}`).access, env.db.read(`access/${EDIT}`).download], ["read", false]);
  assert.deepEqual(
    log("permissions_changed").filter((e) => e.email === EDIT).map((e) => [e.previousAccess, e.access, e.previousDownload, e.download]),
    [["edit", "read", true, true], ["read", "read", true, false]],
  );
  assert.equal((await perm({ download: false })).status, 400, "nothing to change");
});

test("the staff Download/export box sends only download: it never writes back a role another super admin changed", async () => {
  fresh();
  // Ed is an editor. Super admin B demotes him to viewer; super admin A's page still lists him as editor and unticks
  // his downloads: the box sends just download, so he stays a viewer.
  assert.equal((await call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: fx.ED, role: "viewer" } })).status, 200);
  const r = await call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: fx.ED, download: false } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([env.db.read(`access/${fx.ED}`).role, env.db.read(`access/${fx.ED}`).download], ["viewer", false]);
  // an update with neither a role nor download is still a bad request
  assert.equal((await call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: fx.ED } })).status, 400);
});

// ---------- staff: viewer role and download on the staff list ----------
test("super admin adds a viewer with download off; changing download alone is permissions_changed and signs nobody out", async () => {
  fresh();
  const add = await call(R.access, "POST", { email: fx.SUPER, body: { action: "add", email: "new@school.edu", role: "viewer", download: false } });
  assert.equal(add.status, 201, add.text);
  const row = env.db.read("access/new@school.edu");
  assert.deepEqual([row.role, row.download], ["viewer", false]);
  const person = add.json.people.find((p) => p.email === "new@school.edu");
  assert.deepEqual([person.role, person.download], ["viewer", false]);
  assert.deepEqual(log("add").map((e) => [e.access, e.download]), [["read", false]]);
  // a staff add without the field keeps downloads on
  await call(R.access, "POST", { email: fx.SUPER, body: { action: "add", email: "new2@school.edu", role: "editor" } });
  assert.equal(env.db.read("access/new2@school.edu").download, true);

  env.token("new@school.edu"); // signed in once: has a Firebase account to revoke
  const dl = await call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: "new@school.edu", role: "viewer", download: true } });
  assert.equal(dl.status, 200);
  const changed = log("permissions_changed");
  assert.deepEqual(changed.map((e) => [e.previousAccess, e.access, e.previousDownload, e.download]), [["read", "read", false, true]]);
  assert.equal(log("sessions_revoked").length, 0, "a permission change is not a removal");
  // a stored super admin keeps downloads whatever is sent; the App owner (round 6) is a line above the list, not a row
  env.seed("access/root@school.edu", { role: "superadmin", name: null, download: false, addedBy: fx.SUPER, addedAt: fx.past(1), updatedBy: fx.SUPER, updatedAt: fx.past(1) });
  const list = await call(R.access, "GET", { email: fx.SUPER });
  assert.equal(list.json.people.find((p) => p.email === "root@school.edu").download, true);
  assert.equal(list.json.people.find((p) => p.email === fx.SUPER), undefined, "the owner has no row");
  assert.equal(list.json.owner.email, fx.SUPER);
});

test("a staff downgrade to viewer still revokes sessions (4b call 45) and logs the access change", async () => {
  fresh();
  const held = env.token(fx.ED);
  const r = await call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: fx.ED, role: "viewer" } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(log("sessions_revoked").map((e) => [e.email, e.reason]), [[fx.ED, "downgraded"]]);
  assert.deepEqual(log("permissions_changed").map((e) => [e.previousAccess, e.access]), [["edit", "read"]]);
  const old = await fx.call(R.me, "GET", { email: "held", path: "/api/me?lite=1" }, { token: () => held });
  assert.equal(old.status, 401);
  const now = await call(R.me, "GET", { email: fx.ED, path: "/api/me?lite=1" });
  assert.deepEqual([now.json.role, now.json.canEdit], ["viewer", false]);
});

test("History's sentence for a permission change: who, whose, before and after", async () => {
  const { permissionsSentence, permissionsLabel } = await import("./permissions.ts");
  assert.equal(permissionsLabel({ access: "edit", download: false }), "Can edit · download off");
  assert.equal(
    permissionsSentence({ actor: fx.ERIN, email: "edie@school.edu", role: "advisor", previousAccess: "read", access: "edit", previousDownload: true, download: false }, (e) => e.split("@")[0]),
    "erin changed edie@school.edu (advisor) from Read only · download on to Can edit · download off",
  );
});
