// node --test src/lib/advisors-tab.test.mjs — round 10 stream A: the Advisors tab and what admins do there. A1: the
// tab (/advisors) and its nav item for admins and above, one line left on Access, and every page and answer naming
// the Advisors tab instead of "Access › Advisors". Source pins on the pages; the server's own checks are tested
// through the real route handlers in advisor-routes.test.mjs and below. Synthetic people only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { NOT_MANAGED } = await import("./advisor-store.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  advisors: await route("access/advisors"),
  queue: await route("access/advisors/requests"),
  requests: await route("advisor/terms/[termId]/requests"),
  staffRequests: await route("terms/[termId]/requests"),
  run: await route("terms/[termId]/runs/[runId]"),
  restore: await route("terms/[termId]/runs/[runId]/restore"),
  term: await route("advisor/terms/[termId]"),
  edit: await route("advisor/terms/[termId]/changes"),
  targets: await route("advisor/terms/[termId]/targets"),
  files: await route("advisor/terms/[termId]/files/[program]"),
  ask: await route("advisor/terms/[termId]/ask"),
};
const ANN = "ann@school.edu";
const WS2ADV = "ws2adv@school.edu";
const EDIE = "edie@school.edu"; // a Can-edit BIDA advisor of t1 (seeded by the tests that need one)
const EMAILS = [ANN, WS2ADV, fx.ERIN, fx.ED, fx.SUPER, "duo@school.edu", "newest@school.edu", "fall26@school.edu", "auto@school.edu", EDIE];
let env;
/** The fixture's world, plus ws2 as a real workspace in which Erin (ws1's owner, a global admin) is `ws2Role`. */
function fresh(ws2Role = "editor") {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed("workspaces/ws2", { name: "second workspace", ownerEmail: "someone@school.edu", createdAt: fx.past(50), createdBy: "someone@school.edu" });
  if (ws2Role) {
    env.seed(`workspaces/ws2/members/${fx.ERIN}`, { role: ws2Role, invitedBy: "someone@school.edu", createdAt: fx.past(50) });
    env.seed(`users/${fx.ERIN}`, { personalWorkspaceId: "ws1", workspaceIds: ["ws1", "ws2"], createdAt: fx.past(100), updatedAt: fx.past(100) });
  }
  for (const e of EMAILS) forgetNoAccess(e);
  forgetWorkspaces();
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const advisorRoute = await route("advisor");
const ymd = (days) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

// ---------- A1: the tab ----------
test("A1: the Advisors nav item sits after Access under Records and only admins and above get it", () => {
  const shell = read("../components/AppShell.tsx");
  assert.match(shell, /import \{ hasRole \} from "@\/lib\/roles";/);
  const access = shell.indexOf('<NavItem href="/access"');
  const advisors = shell.indexOf('<NavItem href="/advisors"');
  const settings = shell.indexOf('<NavItem href="/settings"');
  assert.ok(access > 0 && advisors > access && settings > advisors, "Records: … Access, Advisors, Settings");
  assert.match(shell, /\{hasRole\(role, "admin"\) && \(\s*<li>\s*<NavItem href="\/advisors" active=\{path === "\/advisors"\} icon=\{GraduationCap\}>\s*Advisors\s*<\/NavItem>/);
});

test("A1: /advisors mounts the advisor tools for admins and above; anyone else gets one notice and no fetch", async () => {
  const tab = read("../app/(app)/advisors/page.tsx");
  assert.ok(tab.startsWith('"use client";\n'));
  assert.match(tab, /<PageHeader title="Advisors"/);
  assert.match(tab, /\{hasRole\(role, "admin"\) \? \([\s\S]*<AdvisorRequestsQueue \/>\s*<AdvisorsManager \/>[\s\S]*\) : \(\s*<Notice tone="info">\{ADVISORS_ADMIN_ONLY\}<\/Notice>\s*\)\}/);
  // a page file exports its page only (Next refuses other exports)
  assert.deepEqual([...tab.matchAll(/^export\s+(\w+(?:\s+\w+)?)/gm)].map((m) => m[1]), ["default function"]);
  const { ADVISORS_ADMIN_ONLY, ADVISORS_MOVED } = await import("./access-text.ts");
  assert.equal(ADVISORS_ADMIN_ONLY, "Only admins and super admins manage advisors.");
  assert.equal(ADVISORS_MOVED, "Advisors moved to the Advisors tab.");
  const { hasRole } = await import("./roles.ts");
  for (const [role, sees] of [["superadmin", true], ["admin", true], ["editor", false], ["viewer", false], ["advisor", false]]) {
    assert.equal(hasRole(role, "admin"), sees, `${role} ${sees ? "gets" : "doesn't get"} the tab`);
  }
});

test("A1: the Access page keeps one line pointing to the tab, and no copy of the advisor tools", () => {
  const page = read("../app/(app)/access/page.tsx");
  assert.ok(!page.includes("<AdvisorsManager") && !page.includes("import { AdvisorsManager"), "no second copy (two copies would drift apart)");
  assert.match(page, /\{ADVISORS_MOVED\}\{" "\}\s*<Link href="\/advisors" prefetch=\{false\}>\s*Open Advisors\s*<\/Link>/);
  assert.ok(!page.includes("set under Advisors\n            below"), "the role list no longer says 'below'");
});

test("A1: every page and answer names the Advisors tab, never 'Access › Advisors'", () => {
  for (const rel of [
    "../components/ChangeRequestsCard.tsx",
    "../app/(app)/exports/ProgramMessage.tsx",
    "../app/advisor/AdvisorProvider.tsx",
  ]) {
    const src = read(rel);
    // comments may still say where the code came from; the words people read may not
    const words = src.replace(/^\s*(\/\/|\*|\/\*\*).*$/gm, "");
    assert.ok(!words.includes("Access › Advisors"), `${rel} still says Access › Advisors`);
    assert.ok(/Advisors tab/.test(words), `${rel} names the Advisors tab`);
  }
});

// ---------- A2: workspaces ----------
test("A2: an admin who is only an editor of a workspace doesn't manage its advisors: not listed, 403 on add, 404 on the rest", async () => {
  fresh("editor");
  const list = await call(R.advisors, "GET", { email: fx.ERIN });
  assert.equal(list.status, 200, list.text);
  assert.ok(!list.json.advisors.some((a) => a.email === WS2ADV), "ws2's advisor isn't Erin's to manage");
  assert.deepEqual(list.json.workspaces.map((w) => w.id), ["ws1"], "only the workspace she owns");
  assert.ok(!list.text.includes("Secret WS2 Term"));
  const add = await call(R.advisors, "POST", {
    email: fx.ERIN,
    body: { action: "add", email: "new2@school.edu", programs: ["MAM"], terms: ["tother"], newestTermOnly: false, expiresYmd: ymd(30), workspaceId: "ws2" },
  });
  assert.equal(add.status, 403, add.text);
  assert.equal(add.json.error, NOT_MANAGED);
  assert.equal(env.db.read("access/new2@school.edu"), undefined);
  for (const body of [
    { action: "extend", email: WS2ADV, expiresYmd: ymd(90) },
    { action: "permissions", email: WS2ADV, access: "edit" },
    { action: "remove", email: WS2ADV },
  ]) {
    const r = await call(R.advisors, "POST", { email: fx.ERIN, body });
    assert.equal(r.status, 404, `${body.action}: ${r.text}`);
  }
  assert.equal(env.db.read(`access/${WS2ADV}`).access, undefined, "nothing changed on the row");
  // with no workspace named, an add goes to the one she owns (never the first of her list, which may be an editor's)
  const own = await call(R.advisors, "POST", {
    email: fx.ERIN,
    body: { action: "add", email: "new3@school.edu", programs: ["BIDA"], terms: ["t1"], newestTermOnly: false, expiresYmd: ymd(30) },
  });
  assert.equal(own.status, 201, own.text);
  assert.equal(env.db.read("access/new3@school.edu").workspaceId, "ws1");
});

test("A2: an admin of a second workspace manages its advisors too, and the list names each row's workspace", async () => {
  fresh("admin");
  const list = await call(R.advisors, "GET", { email: fx.ERIN });
  assert.equal(list.status, 200, list.text);
  assert.ok(list.json.advisors.some((a) => a.email === WS2ADV));
  const ws = Object.fromEntries(list.json.workspaces.map((w) => [w.id, w]));
  assert.deepEqual(Object.keys(ws).sort(), ["ws1", "ws2"]);
  assert.equal(ws.ws2.name, "second workspace");
  assert.deepEqual(ws.ws2.terms.map((t) => t.id), ["tother"]);
  // newest first, deleted terms out, each with the program codes its files carry and nothing of its schedule
  assert.deepEqual(ws.ws1.terms.map((t) => t.id), ["t1", "t2", "tpast"]);
  assert.deepEqual(ws.ws1.terms[0].programs, ["BIDA", "MAM"]);
  assert.deepEqual(Object.keys(ws.ws1.terms[0]).sort(), ["createdAt", "dataMode", "headRunId", "id", "name", "past", "programs", "published", "season", "status", "workspaceId", "year"]);
  assert.equal(ws.ws1.terms.find((t) => t.id === "tpast").published, false);
  const add = await call(R.advisors, "POST", {
    email: fx.ERIN,
    body: { action: "add", email: "new2@school.edu", programs: ["MAM"], terms: ["tother"], newestTermOnly: false, expiresYmd: ymd(30), workspaceId: "ws2" },
  });
  assert.equal(add.status, 201, add.text);
  assert.equal(env.db.read("access/new2@school.edu").workspaceId, "ws2");
});

test("A2: a super admin's list holds every workspace with a term or an advisor, by name", async () => {
  fresh(null);
  const list = await call(R.advisors, "GET", { email: fx.SUPER });
  assert.equal(list.status, 200, list.text);
  const names = Object.fromEntries(list.json.workspaces.map((w) => [w.id, w.name]));
  assert.equal(names.ws1, "erin's workspace");
  assert.equal(names.ws2, "second workspace");
  assert.ok(list.json.advisors.some((a) => a.email === WS2ADV) && list.json.advisors.some((a) => a.email === ANN));
});

test("A2: Extend checks new terms against the advisor's own workspace and new programs against the covered files", async () => {
  fresh("admin");
  const ext = (body) => call(R.advisors, "POST", { email: fx.ERIN, body: { action: "extend", email: ANN, ...body } });
  // another workspace's term was stored and silently ignored before: now refused, and nothing is written
  const foreign = await ext({ terms: ["tother"] });
  assert.equal(foreign.status, 400, foreign.text);
  assert.match(foreign.json.error, /^Pick terms from this advisor's workspace/);
  assert.deepEqual(env.db.read(`access/${ANN}`).terms, ["t1"]);
  assert.equal((await ext({ terms: ["t9"] })).status, 400, "a deleted term");
  const unknown = await ext({ programs: ["NOPE"] });
  assert.equal(unknown.status, 400, unknown.text);
  assert.match(unknown.json.error, /^NOPE is not in the covered terms' files/);
  assert.deepEqual(env.db.read(`access/${ANN}`).programs, ["BIDA"]);
  // the advisor's own workspace's term and a program its files carry: saved
  const ok = await ext({ terms: ["t2"], programs: ["MAM"] });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(env.db.read(`access/${ANN}`).terms, ["t1", "t2"]);
  assert.deepEqual(env.db.read(`access/${ANN}`).programs, ["BIDA", "MAM"]);
});

test("A2: the page picks the workspace on Add, names it per row when rows span several, and Extend offers the row's own terms", () => {
  const src = read("../app/(app)/access/AdvisorsManager.tsx");
  assert.match(src, /const managed: AdvisorWorkspace\[\] = data\?\.workspaces \?\? \[\];/);
  assert.match(src, /\{workspaces\.length > 1 && \(\n\s+<Field className=\{s\.span\} label="Workspace"/);
  assert.match(src, /const manyWorkspaces = new Set\(rows\.map\(\(r\) => r\.workspaceId\)\)\.size > 1;/);
  assert.match(src, /\.\.\.\(manyWorkspaces \? \[\{ key: "workspace", header: "Workspace"/);
  assert.match(src, /<ExtendDialog row=\{extending\} live=\{extending \? termsOf\(extending\.workspaceId\) : \[\]\}/);
  assert.ok(!src.includes("workspaceTermsNewestFirst(terms, workspaceId)"), "the Add form's terms come from the server's list");
});

// ---------- A3: admins sign advisors out ----------
test("A3: an admin signs out an advisor of a workspace they manage; never staff, another workspace's advisor or a no-row address", async () => {
  fresh("editor");
  const signout = await route("access/signout");
  for (const e of [ANN, WS2ADV, fx.ED]) env.token(e); // signed in once: a Firebase account to revoke
  const { SIGNOUT_ADMIN_ADVISORS_ONLY } = await import("./advisor-store.ts");
  const out = (email, by = fx.ERIN) => call(signout, "POST", { email: by, body: { email } });
  const ok = await out(ANN);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.result, "revoked");
  const row = env.db.list("access_log").find((e) => e.action === "sessions_revoked" && e.email === ANN);
  assert.equal(row.actor, fx.ERIN);
  assert.equal(row.workspaceId, "ws1", "ws1's admins see it in the advisor log");
  // ws2's advisor (Erin is only an editor there), a staff row, an address with no row: refused, nothing revoked
  for (const target of [WS2ADV, fx.ED, "nobody@school.edu", fx.SUPER]) {
    const r = await out(target);
    assert.deepEqual([r.status, r.json.error], [403, SIGNOUT_ADMIN_ADVISORS_ONLY], target);
  }
  assert.equal(env.db.list("access_log").filter((e) => e.action === "sessions_revoked").length, 1);
  // an editor: the role check, in plain words
  const ed = await out(ANN, fx.ED);
  assert.deepEqual([ed.status, ed.json.error], [403, "Only an admin or a super admin can sign someone out everywhere."]);
  // once Erin is an admin of ws2, its advisor is hers to sign out too
  env.seed(`workspaces/ws2/members/${fx.ERIN}`, { role: "admin", invitedBy: "someone@school.edu", createdAt: fx.past(50) });
  forgetWorkspaces();
  assert.equal((await out(WS2ADV)).status, 200);
  // the page: Sign out everywhere on every advisor row it lists (the rows are the ones the viewer manages)
  const src = read("../app/(app)/access/AdvisorsManager.tsx");
  assert.ok(!src.includes("maySignOut"), "no super-admin-only gate on the Advisors tab");
  assert.match(src, /aria-label=\{`Sign \$\{r\.email\} out everywhere`\} onClick=\{\(\) => void signOut\.run\(r\.email\)\}/);
});

// ---------- A4: the approval queue ----------
const ask = (email, termId, body) => call(R.requests, "POST", { email, params: { termId }, body: { runId: "r1", versionId: "v1", ...body } });

test("A4: the queue holds the pending requests of every live term the admin manages, with the section now; reads stay small", async () => {
  fresh("editor");
  const a = await ask(ANN, "t1", { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" });
  assert.equal(a.status, 201, a.text);
  const b = await ask("duo@school.edu", "t1", { student: "x00000101", course: "95-703", to: "95-703 C", reason: "same day" });
  assert.equal(b.status, 201, b.text);
  // a decided request isn't waiting
  assert.equal((await call(R.staffRequests, "POST", { email: fx.ERIN, params: { termId: "t1" }, body: { id: b.json.request.id, action: "reject" } })).status, 200);
  // a request in ws2's term (Erin is only an editor there) never reaches her queue
  env.seed("terms/tother/change_requests/q1", { ...env.db.read(`terms/t1/change_requests/${a.json.request.id}`), requester: WS2ADV, program: "MAM" });
  env.db.reads = 0;
  const q = await call(R.queue, "GET", { email: fx.ERIN });
  assert.equal(q.status, 200, q.text);
  assert.deepEqual(q.json.terms.map((t) => [t.termId, t.termName, t.final, t.truncated, t.requests.length]), [["t1", "Fall 2027", false, false, 1]]);
  assert.equal(q.json.pending, 1);
  const r = q.json.terms[0].requests[0];
  assert.deepEqual([r.student, r.from, r.to, r.status, r.requesterAccessRemoved], ["x00000003", "95-703 B", "95-703 C", "pending", false]);
  // the access row and her workspace list (memo cleared), ws1's 4 term docs, one query per live term (t1, t2, tpast:
  // empty ones bill 1), then t1's one requester row; the head is cached (immutable docs)
  assert.ok(env.db.reads <= 16, `${env.db.reads} reads`);
  // round 10 review: a super admin sees only the workspaces they belong to (here: neither); an editor gets 403
  const none = await call(R.queue, "GET", { email: fx.SUPER });
  assert.equal(none.status, 200, none.text);
  assert.deepEqual(none.json.terms, []);
  assert.equal((await call(R.queue, "GET", { email: fx.ED })).status, 403);
  assert.equal((await call(R.queue, "GET", { email: ANN })).status, 403);
});

test("A4: a final term's requests are listed and marked final; archived and deleted terms are not", async () => {
  fresh(null);
  const a = await ask(ANN, "t1", { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" });
  assert.equal(a.status, 201, a.text);
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "final", finalRunId: "r1" });
  const q = await call(R.queue, "GET", { email: fx.ERIN });
  assert.deepEqual(q.json.terms.map((t) => [t.termId, t.final]), [["t1", true]]);
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "archived" });
  assert.deepEqual((await call(R.queue, "GET", { email: fx.ERIN })).json.terms, []);
});

test("A4: the Advisors tab shows the queue first; the dashboard keeps the card for editors and gives admins one line", () => {
  const card = read("../components/ChangeRequestsCard.tsx");
  assert.match(card, /export function AdvisorRequestsQueue\(\)/);
  assert.match(card, /api\.listAdvisorRequests\(\)/);
  assert.match(card, /<RequestTable rows=\{t\.requests\} canDecide onDecide=/);
  assert.match(card, /export function AdvisorRequestsLine\(\{ term \}: \{ term: TermWithHead \}\)/);
  assert.match(card, /<Link href="\/advisors" className=\{s\.link\}>\s*Advisor requests: \{pending === null \? "…" : `\$\{pending\} waiting`\} · open Advisors/);
  const dash = read("../app/(app)/page.tsx");
  // round 10 (integration): the line only where the admin manages the workspace (the queue's rule), else the card
  assert.match(dash, /\{decidesOnTab \? <AdvisorRequestsLine term=\{term\} \/> : <ChangeRequestsCard term=\{term\} canDecide=\{canEdit\} onApplied=\{refreshTerms\} \/>\}/);
  assert.match(dash, /const decidesOnTab = managesWorkspace\(role, workspaces, term\.workspaceId\);/);
  assert.match(dash, /const canStart = role === "admin" \|\| role === "superadmin";/);
  const route = read("../app/api/access/advisors/requests/route.ts");
  assert.match(route, /const user = await requireRole\(req, "admin"\);/);
  assert.deepEqual([...route.matchAll(/^export const (\w+)/gm)].map((m) => m[1]), ["runtime", "dynamic", "GET"]);
});

// ---------- A5: Mark final is an admin's ----------
test("A5: an editor can't mark a run final (403, nothing written) but still labels it; an admin marks it final", async () => {
  fresh(null);
  const { MARK_FINAL_ADMIN_ONLY, MARK_FINAL_BY_ADMIN } = await import("./advisor-publish.ts");
  const r1 = { termId: "t1", runId: "r1" };
  const before = env.db.read("terms/t1/runs/r1");
  const ed = await call(R.run, "PATCH", { email: fx.ED, params: r1, body: { status: "final", baseVersionId: "v1" } });
  assert.deepEqual([ed.status, ed.json.error], [403, MARK_FINAL_ADMIN_ONLY]);
  assert.equal(env.db.read("terms/t1").status, "open");
  assert.deepEqual(env.db.read("terms/t1/runs/r1"), before);
  // the label and the finalize in one call: refused whole
  const both = await call(R.run, "PATCH", { email: fx.ED, params: r1, body: { status: "final", baseVersionId: "v1", label: "x" } });
  assert.equal(both.status, 403);
  assert.equal(env.db.read("terms/t1/runs/r1").label, "");
  const label = await call(R.run, "PATCH", { email: fx.ED, params: r1, body: { label: "kept" } });
  assert.equal(label.status, 200, label.text);
  // the fixture's run leaves two BIDA students without 95-891, so the admin's mark reaches the server's own check
  const admin = await call(R.run, "PATCH", { email: fx.ERIN, params: r1, body: { status: "final", baseVersionId: "v1" } });
  assert.notEqual(admin.status, 403, admin.text);
  // the Export page: the button is disabled for an editor with the line that says who marks it
  const page = read("../app/(app)/exports/page.tsx");
  assert.match(page, /: !hasRole\(role, "admin"\)\n\s+\? MARK_FINAL_BY_ADMIN/);
  assert.match(page, /disabled=\{!!busy \|\| !!finalBlock\}/);
  assert.equal(MARK_FINAL_BY_ADMIN, "An admin marks the run final.");
});

// ---------- A6: every term once it's final ----------
test("A6: resolveAdvisorTerms adds published terms (final run, live, real or anonymized, not past) to the picked or newest one", async () => {
  const A = await import("./advisors.ts");
  const T = (id, year, season, extra = {}) => ({ id, year, season, createdAt: `${year - 1}-01-01`, status: "open", workspaceId: "ws1", headRunId: `r-${id}`, finalRunId: null, dataMode: "real", ...extra });
  const terms = [
    T("f27", 2027, "Fall"),
    T("s27", 2027, "Spring", { status: "final", finalRunId: "r" }),
    T("su27", 2027, "Summer", { finalRunId: "r" }), // a draft from FINAL is being revised: still published
    T("f26", 2026, "Fall", { status: "archived", finalRunId: "r" }),
    T("s26", 2026, "Spring", { status: "final", finalRunId: "r", dataMode: "anonymized" }),
    T("demo", 2026, "Fall", { status: "final", finalRunId: "r", dataMode: "synthetic", createdAt: "2026-02-01" }),
    T("test", 2028, "Spring", { status: "final", finalRunId: "r", dataMode: "test" }),
    T("past", 2025, "Fall", { status: "final", finalRunId: "r", past: true }),
    T("gone", 2025, "Spring", { status: "deleted", finalRunId: "r" }),
    T("other", 2027, "Fall", { status: "final", finalRunId: "r", workspaceId: "ws2" }),
  ];
  const ids = (g) => A.resolveAdvisorTerms({ terms: [], newestTermOnly: false, workspaceId: "ws1", ...g }, terms).map((t) => t.id);
  assert.deepEqual(ids({ autoPublished: true }), ["su27", "s27", "s26"], "newest first by year, then season");
  assert.deepEqual(ids({ autoPublished: true, terms: ["f27", "f26"] }), ["f27", "su27", "s27", "f26", "s26"], "picked ∪ published");
  assert.deepEqual(ids({ autoPublished: false, terms: ["f26"] }), ["f26"], "off: as before");
  // the newest term: never a test or past term, nor one with no build yet; Fall comes after Spring and Summer
  const fresh28 = T("f28", 2028, "Fall", { headRunId: null });
  assert.deepEqual(A.resolveAdvisorTerms({ terms: [], newestTermOnly: true, workspaceId: "ws1" }, [...terms, fresh28]).map((t) => t.id), ["f27"]);
  assert.equal(A.newestAdvisorTerm([...terms, fresh28], "ws1").id, "f27");
  for (const t of ["s27", "su27", "s26"]) assert.equal(A.isPublished(terms.find((x) => x.id === t)), true, t);
  for (const t of ["f27", "f26", "demo", "test", "past", "gone"]) assert.equal(A.isPublished(terms.find((x) => x.id === t)), false, t);
  // at most 20, newest first
  const many = Array.from({ length: 30 }, (_, i) => T(`m${i}`, 2000 + i, "Fall", { status: "final", finalRunId: "r" }));
  const got = A.resolveAdvisorTerms({ terms: [], newestTermOnly: false, workspaceId: "ws1", autoPublished: true }, many);
  assert.equal(got.length, A.ADVISOR_MAX_TERMS);
  assert.equal(got[0].id, "m29");
});

test("A6: an auto-only advisor sees nothing while every term is a draft, and a term as soon as a run in it is final", async () => {
  fresh(null);
  const add = await call(R.advisors, "POST", {
    email: fx.ERIN,
    body: { action: "add", email: "auto@school.edu", programs: ["BIDA"], terms: [], newestTermOnly: false, autoPublished: true, expiresYmd: ymd(60), workspaceId: "ws1" },
  });
  assert.equal(add.status, 201, add.text);
  const row = env.db.read("access/auto@school.edu");
  assert.deepEqual([row.autoPublished, row.terms, row.newestTermOnly], [true, [], false]);
  assert.equal(env.db.list("access_log").find((e) => e.action === "advisor_add" && e.email === "auto@school.edu").autoPublished, true);
  const home = (email) => call(advisorRoute, "GET", { email });
  forgetNoAccess("auto@school.edu");
  assert.deepEqual((await home("auto@school.edu")).json.terms, [], "no term is final yet (tpast is a stored past year)");
  // an admin marks Fall 2027 final (the run route's own checks aside): the term doc now names its FINAL run
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "final", finalRunId: "r1" });
  const h = await home("auto@school.edu");
  assert.deepEqual(h.json.terms.map((t) => t.id), ["t1"]);
  assert.equal(h.json.autoPublished, true);
  // a demo (synthetic) or test term is never published to advisors; neither is an archived one
  for (const mode of ["synthetic", "test"]) {
    env.seed("terms/t1", { ...env.db.read("terms/t1"), dataMode: mode });
    assert.deepEqual((await home("auto@school.edu")).json.terms, [], mode);
  }
  env.seed("terms/t1", { ...env.db.read("terms/t1"), dataMode: "real", status: "archived" });
  assert.deepEqual((await home("auto@school.edu")).json.terms, []);
  // Undo final takes it away again (no sticky mark)
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "open", finalRunId: null });
  assert.deepEqual((await home("auto@school.edu")).json.terms, []);
  // an add with no term, no newest term and no "every term once it's final" is refused
  const none = await call(R.advisors, "POST", {
    email: fx.ERIN,
    body: { action: "add", email: "none@school.edu", programs: ["BIDA"], terms: [], newestTermOnly: false, expiresYmd: ymd(60) },
  });
  assert.equal(none.status, 400);
  const { NO_TERM_CHOSEN } = await import("./advisors.ts");
  assert.equal(none.json.error, NO_TERM_CHOSEN);
});

test("A6: Permissions turns 'every term once it's final' on and off, with its chain entry and log row; the same again is refused", async () => {
  fresh(null);
  const perm = (body) => call(R.advisors, "POST", { email: fx.ERIN, body: { action: "permissions", email: ANN, ...body } });
  const on = await perm({ autoPublished: true });
  assert.equal(on.status, 200, on.text);
  assert.equal(env.db.read(`access/${ANN}`).autoPublished, true);
  assert.equal(on.json.advisors.find((a) => a.email === ANN).autoPublished, true);
  const { chain } = await import("./chain-test.mjs");
  const entry = chain(env).filter((e) => e.type === "access.permissions_changed").at(-1);
  assert.deepEqual([entry.details.before.autoPublished, entry.details.after.autoPublished], [false, true]);
  const log = env.db.list("access_log").filter((e) => e.action === "permissions_changed" && e.email === ANN).at(-1);
  assert.deepEqual([log.previousAutoPublished, log.autoPublished], [false, true]);
  assert.equal((await perm({ autoPublished: true })).status, 400, "nothing to change");
  assert.equal((await perm({ autoPublished: "yes" })).status, 400, "on or off only");
  assert.equal((await perm({ autoPublished: false })).status, 200);
  assert.equal(env.db.read(`access/${ANN}`).autoPublished, false);
  // the log's words say it (shared.tsx is the page's: a source pin)
  assert.match(read("../app/(app)/access/shared.tsx"), /\$\{auto \? ` · every term once it's final \$\{l\.autoPublished \? "on" : "off"\}` : ""\}/);
});

test("A6: the invite, the access review, the open tab's row check and the Add form all know 'every term once it's final'", async () => {
  const { advisorInviteText, inviteBlocked } = await import("./access-text.ts");
  const row = { email: "auto@school.edu", programs: ["BIDA"], termNames: [], newestTermOnly: false, autoPublished: true, expiresAt: "2027-01-31T04:59:59.000Z", access: "read", status: "active" };
  assert.equal(inviteBlocked(row), null, "nothing final yet is no reason to hold the invite");
  assert.match(advisorInviteText(row, "https://app.example.edu"), /for BIDA in each term once it's marked final, until/);
  assert.match(advisorInviteText({ ...row, termNames: ["Fall 2027"] }, "https://app.example.edu"), /for BIDA in Fall 2027 and each term once it's marked final/);
  assert.match(read("./access-review.ts"), /\.\.\.\(g\.autoPublished \? \[EVERY_FINAL_TERM\] : \[\]\), \/\/ round 10 \(A6\)/);
  assert.match(read("./access-watch.ts"), /snap\.get\("autoPublished"\) === true \? "auto" : ""/);
  assert.match(read("../app/advisor/AdvisorProvider.tsx"), /was\.autoPublished !== advisor\.autoPublished/);
  assert.match(read("../app/api/me/route.ts"), /autoPublished: advisor\.advisor\.autoPublished === true,/);
  const page = read("../app/(app)/access/AdvisorsManager.tsx");
  assert.match(page, /const \[autoPublished, setAutoPublished\] = useState\(true\);/, "on by default for a new advisor");
  assert.match(page, /const newestTerm = newestAdvisorTerm\(live, workspaceId\);/);
});

// ---------- A7: advisors see the FINAL run ----------
/** t1's r1 marked final, then (History) a new draft r2 started from it, with one staff change on r2: x00000003 in C. */
async function revisingWorld() {
  fresh(null);
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: false }));
  forgetNoAccess(EDIE);
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "final", finalRunId: "r1" });
  env.seed("terms/t1/runs/r1", { ...env.db.read("terms/t1/runs/r1"), status: "final", finalizedBy: fx.ERIN, finalizedAt: fx.past(1) });
  fx.asFinalCopy(env);
  const draft = await call(R.restore, "POST", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { baseRunId: "r1", reason: "New draft from FINAL Run #1" } });
  assert.equal(draft.status, 201, draft.text);
  const r2 = draft.json.run.id;
  const v1 = env.db.read(`terms/t1/runs/${r2}/versions/${draft.json.version.id}`);
  const { gunzipSync, gzipSync } = await import("node:zlib");
  const rows = JSON.parse(gunzipSync(v1.assignments).toString()).map((a) => (a[0] === "x00000003" && a[1] === "95-703" ? [a[0], a[1], "95-703 C", true] : a));
  env.seed(`terms/t1/runs/${r2}/versions/v2`, { ...v1, number: 2, parentVersionId: draft.json.version.id, kind: "move", assignments: gzipSync(Buffer.from(JSON.stringify(rows))) });
  env.seed(`terms/t1/runs/${r2}`, { ...env.db.read(`terms/t1/runs/${r2}`), headVersionId: "v2", versionCounter: 2 });
  const t = env.db.read("terms/t1");
  assert.deepEqual([t.status, t.finalRunId, t.headRunId], ["open", "r1", r2], "the term reopened, FINAL kept");
  return r2;
}
const sectionOf = (view, student, course) => view.assignments.find((a) => a[0] === student && a[1] === course)?.[2];

test("A7: while staff revise a draft from FINAL, advisors see the FINAL run (view, light refetch, targets, Ask), marked revising", async () => {
  const r2 = await revisingWorld();
  const v = await call(R.term, "GET", { email: ANN, params: { termId: "t1" } });
  assert.equal(v.status, 200, v.text);
  assert.deepEqual([v.json.run.id, v.json.run.status, v.json.term.revising, v.json.term.status], ["r1", "final", true, "open"]);
  assert.equal(sectionOf(v.json.view, "x00000003", "95-703"), "95-703 B", "the FINAL run's section, not the draft's");
  // the light refetch the counter (the draft's head) triggers still answers the FINAL run
  const live = await call(R.term, "GET", { email: ANN, params: { termId: "t1" }, path: `/api/x?live=1&run=${r2}&version=v2&since=v1` });
  assert.equal(live.status, 200, live.text);
  assert.deepEqual([live.json.run.id, live.json.run.headVersionId], ["r1", "v1"]);
  assert.equal(sectionOf(live.json.view, "x00000003", "95-703"), "95-703 B");
  const targets = await call(R.targets, "POST", { email: ANN, params: { termId: "t1" }, body: { student: "x00000003", course: "95-703" } });
  assert.equal(targets.json.current, "95-703 B");
  // a staff home view of the same term still has the draft as its head (nothing changed for staff)
  assert.equal(env.db.read("terms/t1").headRunId, r2);
});

test("A7: while revising, a Can-edit advisor's edit and Ask proposal are refused in words; a request is filed on the FINAL run", async () => {
  await revisingWorld();
  const { REVISING_EDIT } = await import("./advisor-store.ts");
  const edit = await call(R.edit, "POST", { email: EDIE, params: { termId: "t1" }, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons", baseVersionId: "v1" } });
  assert.deepEqual([edit.status, edit.json.error], [409, REVISING_EDIT]);
  const auto = await call(R.ask, "POST", { email: EDIE, params: { termId: "t1" }, body: { question: "move x00000003 95-703 to C", auto: true } });
  assert.equal(auto.status, 200, auto.text);
  assert.equal(auto.json.answer, REVISING_EDIT);
  assert.ok(!auto.json.proposals?.length);
  const req = await ask(ANN, "t1", { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" });
  assert.equal(req.status, 201, req.text);
  assert.deepEqual([req.json.request.runId, req.json.request.versionId, req.json.request.from], ["r1", "v1", "95-703 B"]);
});

test("round 10 review: while staff revise, no plain save, restore or undo writes the FINAL run advisors see; the draft still takes edits", async () => {
  const r2 = await revisingWorld();
  const versions = await route("terms/[termId]/runs/[runId]/versions");
  const { FINAL_RUN_FIXED } = await import("./store.ts");
  const before = env.db.read("terms/t1/runs/r1");
  for (const body of [
    { kind: "restore", baseVersionId: "v1", fromVersionId: "v1", reason: "back to v1" },
    { kind: "lock", baseVersionId: "v1", reason: "x", change: { student: "x00000001", course: "95-703" } },
  ]) {
    const no = await call(versions, "POST", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body });
    assert.deepEqual([no.status, no.json.error], [409, FINAL_RUN_FIXED], body.kind);
  }
  assert.deepEqual(env.db.read("terms/t1/runs/r1"), before, "the FINAL run is untouched");
  const ok = await call(versions, "POST", { email: fx.ERIN, params: { termId: "t1", runId: r2 }, body: { kind: "lock", baseVersionId: "v2", reason: "x", change: { student: "x00000001", course: "95-703" } } });
  assert.equal(ok.status, 201, ok.text);
  // History doesn't offer a restore on the FINAL run
  assert.match(read("../app/(app)/history/page.tsx"), /disabled=\{!!busy \|\| !open \|\| openRun\.id === term\.finalRunId\}\s*aria-label=\{`Restore version/);
});

test("round 10 review: while staff revise, the advisor never gets the draft's workbook in place of the FINAL run's", async () => {
  const r2 = await revisingWorld();
  const fileOf = async () => (await call(R.term, "GET", { email: ANN, params: { termId: "t1" } })).json.files.BIDA;
  // the FINAL run's own copy: listed and served
  assert.equal((await fileOf())?.id, "fbida");
  assert.equal((await call(R.files, "GET", { email: ANN, params: { termId: "t1", program: "BIDA" } })).status, 200);
  // the only copy is the draft's export: not listed, and the Download is the plain 404
  env.seed("archives/fbida", { ...env.db.read("archives/fbida"), runId: r2 });
  assert.equal(await fileOf(), null);
  const dl = await call(R.files, "GET", { email: ANN, params: { termId: "t1", program: "BIDA" } });
  assert.equal(dl.status, 404, dl.text);
  assert.match(dl.json.error, /^No BIDA workbook has been produced for /);
});

test("A7: the advisor home and nav call a term being revised FINAL (with 'Staff revising'), and say when every final term is on", () => {
  const home = read("../app/advisor/page.tsx");
  assert.match(home, /\{t\.final \|\| t\.revising \? <Chip tone="red">FINAL<\/Chip>/);
  assert.match(home, /\{t\.revising && <Chip tone="outline">Staff revising<\/Chip>\}/);
  assert.match(home, /\{home\.autoPublished && <span className="small muted"> · and each term once it&apos;s marked final<\/span>\}/);
  assert.match(read("../app/advisor/AdvisorShell.tsx"), /\{t\.final \|\| t\.revising \? " · final" : ""\}/);
});

test("A7: the advisor page keeps FINAL on screen while staff revise (no reload per draft edit) and turns edits off", () => {
  const page = read("../app/advisor/[termId]/page.tsx");
  assert.match(page, /if \(cur\?\.run && cur\.term\.revising && cur\.run\.status === "final" && counter\.headRunId !== cur\.run\.id && diff\.schedule && !diff\.seats && !diff\.requests && !diff\.other\) return;/);
  assert.match(page, /const editable = canEdit && term\.status === "open" && !term\.revising;/);
  assert.match(page, /Staff are working on a revision of it, which you'll see once it is final/);
});

// ---------- A8: finalize wakes advisor tabs; the optional note ----------
/** t1's r1 made final-able: every required course placed (the stored past year's rows), no choice waiting. */
async function finalAble() {
  const { gzipSync } = await import("node:zlib");
  const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
  env.seed("terms/t1/runs/r1/versions/v1", { ...env.db.read("terms/t1/runs/r1/versions/v1"), assignments: gz(fx.pastAssignments()), unplaced: gz([]) });
}
const scopeStamp = (email) => env.db.read(`access/${email}`).scopeChangedAt ?? null;

test("A8: marking final and taking it back stamp the rows of advisors who see every final term (and newest-only ones), nobody else", async () => {
  fresh(null);
  await finalAble();
  env.seed("access/auto@school.edu", fx.advisorDoc(["BIDA"], { terms: [], autoPublished: true }));
  forgetNoAccess("auto@school.edu");
  const fin = await call(R.run, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { status: "final", baseVersionId: "v1" } });
  assert.equal(fin.status, 200, fin.text);
  assert.ok(scopeStamp("auto@school.edu"), "the auto advisor's open tab wakes");
  assert.ok(scopeStamp("newest@school.edu"), "and a newest-only one's");
  assert.equal(scopeStamp(ANN), null, "a picked-terms advisor's row isn't touched");
  assert.equal(scopeStamp(WS2ADV), null, "nor another workspace's");
  // the auto advisor's home has the term now
  assert.deepEqual((await call(advisorRoute, "GET", { email: "auto@school.edu" })).json.terms.map((t) => t.id), ["t1"]);
  const first = scopeStamp("auto@school.edu");
  env.clock?.advance?.(1000);
  const undo = await call(R.run, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { status: "draft" } });
  assert.equal(undo.status, 200, undo.text);
  assert.notDeepEqual(scopeStamp("auto@school.edu"), first, "stamped again on Undo final");
  assert.deepEqual((await call(advisorRoute, "GET", { email: "auto@school.edu" })).json.terms, []);
  // the open tab compares this row field (round 4b's listener)
  assert.match(read("./access-watch.ts"), /expiresAtOf\(snap\.get\("scopeChangedAt"\)\)/);
});

test("round 10 review: a term's first build wakes the newest-only advisors' open tabs; a rebuild doesn't", async () => {
  fresh(null);
  const runs = await route("terms/[termId]/runs");
  const build = (baseRunId) =>
    call(runs, "POST", { email: fx.ERIN, params: { termId: "t1" }, body: { kind: "engine", datasetId: "ds1", settings: {}, programs: [], baseRunId, assignments: fx.assignments(), unplaced: fx.unplaced(), summary: fx.SUMMARY } });
  env.seed("terms/t1", { ...env.db.read("terms/t1"), headRunId: null }); // no build yet: not a newest term for anyone
  assert.equal(scopeStamp("newest@school.edu"), null);
  const first = await build(null);
  assert.equal(first.status, 201, first.text);
  assert.ok(scopeStamp("newest@school.edu"), "the newest-only advisor's open tab wakes");
  assert.equal(scopeStamp(ANN), null, "a picked-terms advisor's row isn't touched");
  env.seed("access/newest@school.edu", { ...env.db.read("access/newest@school.edu"), scopeChangedAt: null });
  const again = await build(first.json.run.id);
  assert.equal(again.status, 201, again.text);
  assert.equal(scopeStamp("newest@school.edu"), null, "a rebuild changes nobody's newest term");
});

// ---------- A9: change requests on FINAL terms ----------
/** t1 final with r1 as its FINAL run (and head), r1 itself final; the BIDA workbook filed from r1 v1 under a test-term
 *  style name (TEST_ first), so FINAL can't come from a "FINAL-" prefix. */
function finalWorld() {
  fresh(null);
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true }));
  forgetNoAccess(EDIE);
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "final", finalRunId: "r1" });
  env.seed("terms/t1/runs/r1", { ...env.db.read("terms/t1/runs/r1"), status: "final", finalizedBy: fx.ERIN, finalizedAt: fx.past(1) });
  env.seed("archives/fbida", { ...env.db.read("archives/fbida"), filename: "TEST_FINAL-Fall-2027-BIDA-advisor_BIDA-r1v1.xlsx", versionId: "v1", versionNumber: 1 });
  fx.asFinalCopy(env);
}
const decide = (email, id, action = "approve", extra = {}) => call(R.staffRequests, "POST", { email, params: { termId: "t1" }, body: { id, action, ...extra } });

test("A9: on a FINAL term an advisor's edit asks for a request; the request is marked finalTerm; Ask proposes nothing", async () => {
  finalWorld();
  const { FINAL_TERM_EDIT } = await import("./advisor-store.ts");
  const edit = await call(R.edit, "POST", { email: EDIE, params: { termId: "t1" }, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons", baseVersionId: "v1" } });
  assert.deepEqual([edit.status, edit.json.error], [409, FINAL_TERM_EDIT]);
  const auto = await call(R.ask, "POST", { email: EDIE, params: { termId: "t1" }, body: { question: "move x00000003 95-703 to C", auto: true } });
  assert.match(auto.json.answer, /^This term is final, so Ask doesn't propose changes\. Send a change request; an admin approves it on the Advisors tab\.$/);
  const req = await ask(EDIE, "t1", { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" });
  assert.equal(req.status, 201, req.text);
  assert.equal(req.json.request.finalTerm, true);
  const { chain } = await import("./chain-test.mjs");
  assert.equal(chain(env).filter((e) => e.type === "request.created").at(-1).details.finalTerm, true);
  // the advisor page says how a final schedule changes
  const { FINAL_TERM_HELP } = await import("./advisor-publish.ts");
  assert.match(FINAL_TERM_HELP, /send a change request; an admin approves it/);
});

test("A9: an admin's approval saves a new version of the FINAL run (final_amended, run and term stay final); an editor gets 403", async () => {
  finalWorld();
  const req = (await ask(ANN, "t1", { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" })).json.request;
  const { FINAL_APPROVE_ADMIN_ONLY } = await import("./advisor-store.ts");
  const ed = await decide(fx.ED, req.id, "approve", { expectFrom: "95-703 B" });
  assert.deepEqual([ed.status, ed.json.error], [403, FINAL_APPROVE_ADMIN_ONLY]);
  assert.equal(env.db.read(`terms/t1/change_requests/${req.id}`).status, "pending");
  const ok = await decide(fx.ERIN, req.id, "approve", { expectFrom: "95-703 B" });
  assert.equal(ok.status, 200, ok.text);
  const { runId, versionId } = ok.json.applied;
  assert.equal(runId, "r1");
  const v = env.db.read(`terms/t1/runs/r1/versions/${versionId}`);
  assert.deepEqual([v.amendsFinal, v.kind, v.number], [true, "move", 2]);
  const run = env.db.read("terms/t1/runs/r1");
  assert.deepEqual([run.status, run.headVersionId], ["final", versionId], "the FINAL run stays final, its head moved");
  const t = env.db.read("terms/t1");
  assert.deepEqual([t.status, t.finalRunId, t.headRunId], ["final", "r1", "r1"]);
  const { chain } = await import("./chain-test.mjs");
  const amended = chain(env).filter((e) => e.type === "schedule.final_amended");
  assert.equal(amended.length, 1);
  assert.deepEqual([amended[0].target.versionId, amended[0].details.kind, amended[0].details.requestId], [versionId, "move", req.id]);
  assert.equal(env.db.read("term_live/t1").headVersionId, versionId, "open tabs get the live bump");
  // round 10 (integration): History's approval row carries the flag its "FINAL amended" note reads
  const approvals = env.db.list("terms/t1/audit").filter((e) => e.action === "change_approved");
  assert.deepEqual(approvals.map((e) => e.meta.amendsFinal), [true]);
  // the advisor sees the change on the FINAL run
  const view = await call(R.term, "GET", { email: ANN, params: { termId: "t1" } });
  assert.equal(sectionOf(view.json.view, "x00000003", "95-703"), "95-703 C");
  assert.equal(view.json.run.status, "final");
});

test("A9: the amend refuses when FINAL isn't the head (409); builds and History restores on a final term stay blocked", async () => {
  finalWorld();
  const req = (await ask(ANN, "t1", { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" })).json.request;
  // a term marked final whose head is another run (an older state): refused, nothing saved
  env.seed("terms/t1", { ...env.db.read("terms/t1"), headRunId: "r0" });
  const { AMEND_FINAL_STALE } = await import("./store.ts");
  const odd = await decide(fx.ERIN, req.id);
  assert.deepEqual([odd.status, odd.json.error], [409, AMEND_FINAL_STALE]);
  env.seed("terms/t1", { ...env.db.read("terms/t1"), headRunId: "r1" });
  // the store's own check inside the transaction: amendFinal on a term that isn't final is refused too
  const { createVersion } = await import("./store.ts");
  const erin = { uid: `uid-${fx.ERIN}`, email: fx.ERIN, role: "admin", advisor: null, advisorExpiredAt: null };
  const open = { id: "t1", ...env.db.read("terms/t1"), status: "open", finalRunId: null };
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "open", finalRunId: null });
  await assert.rejects(createVersion(erin, open, "r1", { kind: "lock", baseVersionId: "v1", reason: "x", change: { student: "x00000001", course: "95-703" } }, { amendFinal: true }), (e) => e.status === 409 && e.message === AMEND_FINAL_STALE);
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "final", finalRunId: "r1" });
  // a History restore of a version (no amendFinal) on the final term: the write lock, as before
  const term = { id: "t1", ...env.db.read("terms/t1") };
  await assert.rejects(createVersion(erin, term, "r1", { kind: "restore", baseVersionId: "v1", fromVersionId: "v1" }), (e) => e.status === 409 && /final/.test(e.message));
  // a build on the final term: refused
  const runs = await route("terms/[termId]/runs");
  const build = await call(runs, "POST", { email: fx.ERIN, params: { termId: "t1" }, body: {} });
  assert.equal(build.status, 409, build.text);
});

test("A9: a filed FINAL copy is FINAL by its run (not its name) and out of date once an approval changed the FINAL run", async () => {
  finalWorld();
  const files = async () => (await call(R.term, "GET", { email: EDIE, params: { termId: "t1" } })).json.files.BIDA;
  let f = await files();
  assert.deepEqual([f.final, f.outOfDate, f.versionId], [true, false, "v1"], "a TEST_ name is still the FINAL run's copy");
  const req = (await ask(ANN, "t1", { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" })).json.request;
  assert.equal((await decide(fx.ERIN, req.id, "approve", { expectFrom: "95-703 B" })).status, 200);
  f = await files();
  assert.deepEqual([f.final, f.outOfDate], [true, true]);
  // round 2 audit (2026-10-31): a copy whose version disagrees with what the server recorded making it from (here: a
  // copy filed before round 10, no version) is not served at all (was: served, never called out of date)
  const fbida = env.db.read("archives/fbida");
  env.seed("archives/fbida", { ...fbida, versionId: null });
  assert.equal(await files(), null);
  env.seed("archives/fbida", fbida);
  // a draft term's copy is not FINAL; round 2 audit: it is out of date all the same once its run moved on (was: only
  // a FINAL run's copy was ever called out of date)
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "open", finalRunId: null });
  f = await files();
  assert.deepEqual([f.final, f.outOfDate], [false, true]);
  const { outOfDateCopy } = await import("./advisor-publish.ts");
  assert.equal(outOfDateCopy({ runId: "r1", versionId: "v1" }, { id: "r1", headVersionId: "v2" }), true);
  assert.equal(outOfDateCopy({ runId: "r1", versionId: "v2" }, { id: "r1", headVersionId: "v2" }), false);
  assert.equal(outOfDateCopy({ runId: "r0", versionId: "v1" }, { id: "r1", headVersionId: "v2" }), false);
  assert.equal(outOfDateCopy({ runId: "r1" }, { id: "r1", headVersionId: "v2" }), false);
  // the pages: the advisor's workbook line and Files
  assert.match(read("../app/advisor/[termId]/page.tsx"), /\{f\.outOfDate && <Chip tone="warn">\{FILE_OUT_OF_DATE\}<\/Chip>\}/);
  assert.match(read("../app/(app)/files/page.tsx"), /const isOutOfDate = \(f: ArchiveFile\) => isFinal\(f\) && outOfDateCopy\(f, finalHeads\.get\(f\.termId\) \?\? null\);/);
  assert.match(read("../components/FileRows.tsx"), /\{outOfDate && <Chip tone="warn">\{FILE_OUT_OF_DATE\}<\/Chip>\}/);
});

test("round 11: on a FINAL term an orphan draft's copy is never the advisor's workbook", async () => {
  finalWorld();
  const files = async () => (await call(R.term, "GET", { email: EDIE, params: { termId: "t1" } })).json.files.BIDA;
  assert.equal((await files()).final, true, "the FINAL run's own copy");
  // a newer copy flagged latest from a run that is neither head nor final (an old draft's export, a restore's), and the
  // FINAL run's copy deleted under Files: the slot's only live copy is the orphan
  env.seed("archives/forphan", { ...env.db.read("archives/fbida"), runId: "r0", latest: true, createdAt: fx.past(0.1) });
  env.seed("archives/fbida", { ...env.db.read("archives/fbida"), deleted: true });
  env.db.reads = 0;
  assert.equal(await files(), null, "no workbook rather than another run's");
  assert.ok(env.db.reads <= 12, `the guard adds no reads (${env.db.reads})`);
  const dl = await call(R.files, "GET", { email: EDIE, params: { termId: "t1", program: "BIDA" } });
  assert.equal(dl.status, 404);
  assert.match(dl.json.error, /No BIDA workbook/);
});

test("A9: the dashboard card on a FINAL term offers editors Reject only; the request is filed with no note sent", async () => {
  const card = read("../components/ChangeRequestsCard.tsx");
  assert.match(card, /<RequestTable rows=\{pending\} canDecide=\{canDecide\} canApprove=\{!finalTerm\}/);
  assert.match(card, /\{canApprove && \(\s*<Button size="sm" variant="primary" icon=\{Check\}/);
  assert.match(card, /This term is final: an admin approves these on the Advisors tab/);
  // the app sends no email (2026-10-29): the request is filed and the card says who decides; no note goes anywhere
  finalWorld();
  assert.equal((await ask(ANN, "t1", { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" })).status, 201);
});

// ---------- A11: Stop on the advisor's Ask ----------
test("A11: the advisor's Ask has a Stop while a question is out; it aborts the call, says so, and the route ends the model call", async () => {
  const page = read("../app/advisor/[termId]/page.tsx");
  assert.match(page, /const inFlight = useRef<AbortController \| null>\(null\);\n\s+useEffect\(\(\) => \(\) => inFlight\.current\?\.abort\(\), \[\]\);/, "leaving the page stops it too");
  assert.match(page, /await api\.advisorAsk\(termId, q, canEdit && auto, \{ signal: stop\.signal \}\)/);
  assert.match(page, /\{busy && \(\s*<Button type="button" variant="ghost" icon=\{Square\} onClick=\{\(\) => inFlight\.current\?\.abort\(\)\}>\s*Stop\s*<\/Button>/);
  assert.match(page, /setError\(api\.stopped\(err\) \? ASK_STOPPED : failure\(err\)\);/);
  // the client: an abort by the caller is code "aborted", told apart from the time limit
  const api = await import("./api.ts");
  const stop = new AbortController();
  const signal = api.requestSignal({ signal: stop.signal, timeoutMs: 60_000 });
  stop.abort();
  const err = api.abortedError(new Error("fetch aborted"), signal);
  assert.equal(api.stopped(err), true);
  assert.equal(api.timedOut(err), false);
  // the route hands the request's signal to the model call (F4), so a closed tab or a Stop ends it there
  assert.match(read("../app/api/advisor/terms/[termId]/ask/route.ts"), /advisorAsk\(user, termId, await readBody\(req\), req\.signal\)/);
});

// ---------- A10: the platform operator's read-only preview of an advisor's view ----------
const OPER = "operator@example.com";
/** The world with the operator configured (env + its captured uid), as the access matrix sets it up. */
async function operatorWorld() {
  process.env.PLATFORM_OPERATOR_EMAIL = OPER;
  delete process.env.PLATFORM_OPERATOR_UID;
  delete process.env.PLATFORM_OPERATOR_GOOGLE_SUB;
  fresh(null);
  env.seed("system/operator", { email: OPER, uid: `uid-${OPER}`, googleSub: `sub-${OPER}`, capturedAt: fx.past(3) });
  const { forgetOperatorPin } = await import("./operator.ts");
  forgetOperatorPin();
  forgetNoAccess(OPER);
}
/** A request with the preview header (and any method), like Next calls the handler. */
async function previewCall(mod, method, { email = OPER, advisor = ANN, params = {}, path = "/api/x", body } = {}) {
  const headers = { authorization: env.token(email), "x-preview-advisor": advisor };
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await mod[method](new Request(`http://localhost${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve(params) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text };
}

test("A10: the operator previews an advisor's home and term (and its light refetch) read only; one logged look per hour, no advisor_view row", async () => {
  await operatorWorld();
  try {
    const { chain } = await import("./chain-test.mjs");
    const home = await previewCall(advisorRoute, "GET");
    assert.equal(home.status, 200, home.text);
    assert.deepEqual([home.json.email, home.json.terms.map((t) => t.id), home.json.programs], [ANN, ["t1"], ["BIDA"]]);
    const term = await previewCall(R.term, "GET", { params: { termId: "t1" } });
    assert.equal(term.status, 200, term.text);
    assert.ok(term.json.view.students.every((st) => st.program === "BIDA"), "exactly the advisor's own scope");
    const live = await previewCall(R.term, "GET", { params: { termId: "t1" }, path: "/api/x?live=1&run=r1&version=v1&since=v1" });
    assert.equal(live.status, 200, live.text);
    assert.equal(env.db.list("terms/t1/audit_advisor").filter((e) => e.action === "advisor_view").length, 0, "the advisor's view record stays theirs");
    const looks = chain(env).filter((e) => e.type === "operator.advisor_preview");
    assert.equal(looks.length, 1, "three reads, one entry this hour");
    assert.deepEqual([looks[0].actor.role, looks[0].target.email, looks[0].target.workspaceId], ["operator", ANN, "ws1"]);
    // another advisor is its own look
    assert.equal((await previewCall(advisorRoute, "GET", { advisor: "duo@school.edu" })).status, 200);
    assert.equal(chain(env).filter((e) => e.type === "operator.advisor_preview").length, 2);
  } finally {
    delete process.env.PLATFORM_OPERATOR_EMAIL;
  }
});

test("A10: anyone but the operator is refused the preview; every write, download and Ask stays 403 for it; an unknown or ended advisor has none", async () => {
  await operatorWorld();
  try {
    const { PREVIEW_OPERATOR_ONLY, PREVIEW_HEADER } = await import("./advisor-store.ts");
    const api = await import("./api.ts");
    assert.equal(PREVIEW_HEADER, api.PREVIEW_ADVISOR_HEADER, "the browser and the server name the same header");
    for (const who of [fx.SUPER, fx.ERIN, fx.ED, "bob@school.edu"]) {
      const r = await previewCall(advisorRoute, "GET", { email: who });
      assert.deepEqual([r.status, r.json.error], [403, PREVIEW_OPERATOR_ONLY], who);
    }
    // the operator's writes, downloads and questions go through requireAdvisor: staff are sent to their own pages
    const files = await route("advisor/terms/[termId]/files/[program]");
    for (const [mod, method, params, body] of [
      [R.requests, "POST", { termId: "t1" }, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons", runId: "r1", versionId: "v1" }],
      [R.edit, "POST", { termId: "t1" }, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons", baseVersionId: "v1" }],
      [R.ask, "POST", { termId: "t1" }, { question: "summary" }],
      [R.targets, "POST", { termId: "t1" }, { student: "x00000003", course: "95-703" }],
      [R.edit, "GET", { termId: "t1" }, undefined],
      [files, "GET", { termId: "t1", program: "BIDA" }, undefined],
    ]) {
      const r = await previewCall(mod, method, { params, body });
      assert.equal(r.status, 403, `${method} ${r.text}`);
    }
    assert.equal(env.db.list("terms/t1/change_requests").length, 0, "nothing written");
    assert.equal((await previewCall(advisorRoute, "GET", { advisor: fx.ED })).status, 404, "staff aren't advisors");
    assert.equal((await previewCall(advisorRoute, "GET", { advisor: "old@school.edu" })).status, 409, "an ended grant has no view");
    // the operator without the header is staff, as before
    assert.equal((await call(advisorRoute, "GET", { email: OPER })).status, 403);
  } finally {
    delete process.env.PLATFORM_OPERATOR_EMAIL;
  }
});

test("A10: the page keeps the address in this tab's sessionStorage (never the URL), shows the banner, and hides every control", async () => {
  const { previewAdvisorOf, setPreviewAdvisor, PREVIEW_STORAGE_KEY, previewBanner } = await import("./advisor-preview.ts");
  const mem = new Map();
  const store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  assert.equal(previewAdvisorOf(store), null);
  assert.equal(setPreviewAdvisor(ANN, store), true);
  assert.equal(mem.get(PREVIEW_STORAGE_KEY), ANN);
  assert.equal(previewAdvisorOf(store), ANN);
  mem.set(PREVIEW_STORAGE_KEY, "not an address");
  assert.equal(previewAdvisorOf(store), null);
  assert.equal(setPreviewAdvisor(null, store), true);
  assert.equal(mem.has(PREVIEW_STORAGE_KEY), false);
  const refusing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); }, removeItem: () => undefined };
  assert.equal(previewAdvisorOf(refusing), null);
  assert.equal(setPreviewAdvisor(ANN, refusing), false);
  assert.match(previewBanner(ANN), /read only/);
  const manager = read("../app/(app)/access/AdvisorsManager.tsx");
  assert.match(manager, /\{operator && r\.status === "active" && \(\s*<Button size="sm" variant="ghost" icon=\{Eye\} aria-label=\{`Preview the view of \$\{r\.email\}`\}/);
  assert.match(manager, /if \(!setPreviewAdvisor\(row\.email\)\) \{[\s\S]*?router\.push\("\/advisor"\);/);
  const provider = read("../app/advisor/AdvisorProvider.tsx");
  assert.match(provider, /const preview = me\.operator === true \? previewAdvisorOf\(\) : null;/);
  assert.match(provider, /api\.getAdvisorHome\(\{ previewAdvisor: preview \}\)/);
  assert.match(provider, /canEdit: gate\.me\.canEdit && !accessUnconfirmed && !gate\.preview,/);
  assert.match(provider, /const email = gate\.kind === "ready" && !gate\.preview \? gate\.me\.email : null;/, "no access watch on someone else's row");
  const page = read("../app/advisor/[termId]/page.tsx");
  assert.match(page, /api\.getAdvisorTerm\(termId, as\)/);
  assert.match(page, /onCell=\{\(st, course\) => \(preview \? undefined : setCell\(/);
  assert.match(page, /\{!preview && \(\s*<AskBox/);
  assert.match(page, /readOnly=\{!!preview\}/);
  const shell = read("../app/advisor/AdvisorShell.tsx");
  assert.match(shell, /\{previewBanner\(preview\)\}/);
  assert.match(shell, /End preview/);
  assert.match(shell, /const watermark = preview \? \(user\.email \?\? email\) : email;/);
});

// ---------- round 10 (integration): the stream A audit's defects ----------
/** Erin (a global admin) only an editor of ws1, where t1 is: what the queue's rule (managedWorkspaces) says. */
function erinEditsWs1() {
  env.seed(`workspaces/ws1/members/${fx.ERIN}`, { role: "editor", invitedBy: "someone@school.edu", createdAt: fx.past(100) });
  forgetWorkspaces();
}

test("integration (audit 1): an admin who only edits in the term's workspace can't mark final there; owner or workspace admin can", async () => {
  fresh(null);
  await finalAble();
  const { MARK_FINAL_NOT_MANAGED } = await import("./advisor-publish.ts");
  erinEditsWs1();
  const r1 = { termId: "t1", runId: "r1" };
  const before = env.db.read("terms/t1/runs/r1");
  const no = await call(R.run, "PATCH", { email: fx.ERIN, params: r1, body: { status: "final", baseVersionId: "v1" } });
  assert.deepEqual([no.status, no.json.error], [403, MARK_FINAL_NOT_MANAGED]);
  assert.equal(env.db.read("terms/t1").status, "open");
  assert.deepEqual(env.db.read("terms/t1/runs/r1"), before, "nothing written");
  // her queue doesn't hold ws1 either: one rule for both
  assert.deepEqual((await call(R.queue, "GET", { email: fx.ERIN })).json.terms, []);
  // a label alone stays an editor's
  assert.equal((await call(R.run, "PATCH", { email: fx.ERIN, params: r1, body: { label: "kept" } })).status, 200);
  // an admin of the workspace marks it final
  env.seed(`workspaces/ws1/members/${fx.ERIN}`, { role: "admin", invitedBy: "someone@school.edu", createdAt: fx.past(100) });
  forgetWorkspaces();
  const ok = await call(R.run, "PATCH", { email: fx.ERIN, params: r1, body: { status: "final", baseVersionId: "v1" } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(env.db.read("terms/t1").status, "final");
});

test("round 10 review: Upload's Store as final on a past term stays an editor's (the A5 gates guard publishing only)", async () => {
  fresh(null);
  await finalAble();
  const { MARK_FINAL_ADMIN_ONLY, MARK_FINAL_BY_ADMIN } = await import("./advisor-publish.ts");
  const r1 = { termId: "t1", runId: "r1" };
  // a current term that publishes: still refused for an editor (A5)
  const cur = await call(R.run, "PATCH", { email: fx.ED, params: r1, body: { status: "final", baseVersionId: "v1" } });
  assert.deepEqual([cur.status, cur.json.error], [403, MARK_FINAL_ADMIN_ONLY]);
  // a past year publishes to no advisor: the editor's "Store as final" baseline is marked final
  env.seed("terms/t1", { ...env.db.read("terms/t1"), past: true });
  const ed = await call(R.run, "PATCH", { email: fx.ED, params: r1, body: { status: "final", baseVersionId: "v1" } });
  assert.equal(ed.status, 200, ed.text);
  assert.equal(env.db.read("terms/t1").status, "final");
  // and an admin who only edits in the workspace may store a past year's too
  assert.equal((await call(R.run, "PATCH", { email: fx.ERIN, params: r1, body: { status: "draft" } })).status, 200);
  erinEditsWs1();
  const erin = await call(R.run, "PATCH", { email: fx.ERIN, params: r1, body: { status: "final", baseVersionId: "v1" } });
  assert.equal(erin.status, 200, erin.text);
  // the panel waits for an admin of the workspace on a term that publishes, before createRun leaves a draft head
  const panel = read("../app/(app)/upload/StoreSchedulePanel.tsx");
  assert.match(panel, /const storeBlocked = !publishesToAdvisors\(term\)\n\s+\? null\n\s+: !hasRole\(role, "admin"\)\n\s+\? MARK_FINAL_BY_ADMIN\n\s+: !managesWorkspace\(role, workspaces, term\.workspaceId\)\n\s+\? MARK_FINAL_NOT_MANAGED/);
  assert.match(panel, /if \(!review \|\| storeBlocked\) return;/);
  assert.match(panel, /disabled=\{busy \|\| !!blocked\}/);
  assert.match(MARK_FINAL_BY_ADMIN, /admin/);
});

test("round 10 review: Undo final needs an admin who manages the term's workspace, like Mark final", async () => {
  fresh(null);
  await finalAble();
  const { MARK_FINAL_NOT_MANAGED } = await import("./advisor-publish.ts");
  const r1 = { termId: "t1", runId: "r1" };
  assert.equal((await call(R.run, "PATCH", { email: fx.ERIN, params: r1, body: { status: "final", baseVersionId: "v1" } })).status, 200);
  erinEditsWs1();
  const before = env.db.read("terms/t1/runs/r1");
  const no = await call(R.run, "PATCH", { email: fx.ERIN, params: r1, body: { status: "draft" } });
  assert.deepEqual([no.status, no.json.error], [403, MARK_FINAL_NOT_MANAGED]);
  assert.equal(env.db.read("terms/t1").status, "final", "the term stays final for its advisors");
  assert.deepEqual(env.db.read("terms/t1/runs/r1"), before, "nothing written");
  env.seed(`workspaces/ws1/members/${fx.ERIN}`, { role: "admin", invitedBy: "someone@school.edu", createdAt: fx.past(100) });
  forgetWorkspaces();
  const ok = await call(R.run, "PATCH", { email: fx.ERIN, params: r1, body: { status: "draft" } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(env.db.read("terms/t1").status, "open");
  // the button is offered only where the server allows it
  assert.match(read("../components/FinalRunActions.tsx"), /const canUndo = managesWorkspace\(role, workspaces, term\.workspaceId\);/);
});

test("integration (audit 1): approving on a FINAL term needs an admin of its workspace; such an admin still rejects", async () => {
  finalWorld();
  const req = (await ask(ANN, "t1", { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" })).json.request;
  const other = (await ask("duo@school.edu", "t1", { student: "x00000101", course: "95-703", to: "95-703 C", reason: "same day" })).json.request;
  const { FINAL_APPROVE_ADMIN_ONLY } = await import("./advisor-store.ts");
  erinEditsWs1();
  const no = await decide(fx.ERIN, req.id, "approve", { expectFrom: "95-703 B" });
  assert.deepEqual([no.status, no.json.error], [403, FINAL_APPROVE_ADMIN_ONLY]);
  assert.equal(env.db.read(`terms/t1/change_requests/${req.id}`).status, "pending");
  assert.equal(env.db.read("terms/t1/runs/r1").headVersionId, "v1", "the FINAL run didn't move");
  assert.equal((await decide(fx.ERIN, other.id, "reject")).status, 200, "rejecting stays anyone's on staff");
  env.seed(`workspaces/ws1/members/${fx.ERIN}`, { role: "owner", invitedBy: fx.ERIN, createdAt: fx.past(100) });
  forgetWorkspaces();
  assert.equal((await decide(fx.ERIN, req.id, "approve", { expectFrom: "95-703 B" })).status, 200);
});

test("integration (audit 1): the Dashboard and Export page offer what the server allows (managesWorkspace)", async () => {
  const { managesWorkspace, MARK_FINAL_NOT_MANAGED } = await import("./advisor-publish.ts");
  const ws = [{ id: "ws1", role: "owner" }, { id: "ws2", role: "editor" }, { id: "ws3", role: "admin" }];
  assert.deepEqual(["ws1", "ws2", "ws3", "ws4"].map((id) => managesWorkspace("admin", ws, id)), [true, false, true, false]);
  assert.equal(managesWorkspace("superadmin", [], "ws9"), true, "a super admin (and the operator) everywhere");
  assert.equal(managesWorkspace("editor", ws, "ws1"), false, "an editor never, whatever the workspace role");
  assert.equal(managesWorkspace("admin", ws, null), false);
  const page = read("../app/(app)/exports/page.tsx");
  assert.match(page, /: !managesWorkspace\(role, workspaces, term\.workspaceId\)\n\s+\? MARK_FINAL_NOT_MANAGED/);
  assert.match(MARK_FINAL_NOT_MANAGED, /^Only an owner or admin of this term's workspace/);
  const route = read("../app/api/terms/[termId]/runs/[runId]/route.ts");
  assert.match(route, /if \(publishing && !\(await managesAdvisorsIn\(user, term\.workspaceId\)\)\) throw new HttpError\(403, MARK_FINAL_NOT_MANAGED\);/);
});

test("integration (audit 2, 3): the note after approving on a FINAL term never says undoable; a Refresh that works clears the error", () => {
  const card = read("../components/ChangeRequestsCard.tsx");
  assert.match(card, /finalTerm\n\s+\? \/\/ [^\n]*\n\s+`Approved: \$\{req\.student\} \$\{describeChange\(req\)\} is saved as a new version of the FINAL run \(it stays final\); filed FINAL files are out of date until they are filed again\.`/);
  assert.match(card, /setNote\(decidedNote\(req, action, decisionNote, term\.status === "final"\)\);/);
  assert.match(card, /setNote\(decidedNote\(req, action, decisionNote, queue\?\.terms\.find\(\(t\) => t\.termId === termId\)\?\.final === true\)\);/);
  // both loads clear an earlier failure once an answer arrives
  assert.match(card, /setQueue\(await api\.listAdvisorRequests\(\)\);\n\s+setError\(null\);/);
  assert.match(card, /setQueue\(r\);\n\s+setError\(null\);/);
  assert.match(card, /\{!!queue\?\.termsLeftOut && \(/);
});

test("integration (audit 3, 4): the queue orders terms by year, then season, then creation, and asks at most QUEUE_TERMS of them", async () => {
  fresh(null);
  const { QUEUE_TERMS } = await import("./advisor-store.ts");
  const a = await ask(ANN, "t1", { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" });
  assert.equal(a.status, 201, a.text);
  const pending = env.db.read(`terms/t1/change_requests/${a.json.request.id}`);
  // a Spring 2027 term created after Fall 2027 is still older (Spring comes first in the year)
  env.seed("terms/tspring", { ...env.db.read("terms/t1"), name: "Spring 2027", season: "Spring", createdAt: fx.past(1) });
  env.seed("terms/tspring/change_requests/s1", { ...pending, termId: "tspring" });
  const q = await call(R.queue, "GET", { email: fx.ERIN });
  assert.equal(q.status, 200, q.text);
  assert.deepEqual(q.json.terms.map((t) => t.termId), ["t1", "tspring"]);
  assert.equal(q.json.termsLeftOut, undefined);
  // QUEUE_TERMS newer live terms push both out of the asked set; the answer counts what it left out
  for (let i = 0; i < QUEUE_TERMS; i++) env.seed(`terms/tn${i}`, { ...env.db.read("terms/t1"), name: `Fall ${2100 + i}`, year: 2100 + i, headRunId: null });
  forgetWorkspaces();
  env.db.reads = 0;
  const capped = await call(R.queue, "GET", { email: fx.ERIN });
  assert.equal(capped.status, 200, capped.text);
  assert.deepEqual(capped.json.terms, []);
  assert.ok(capped.json.termsLeftOut >= 2, JSON.stringify(capped.json.termsLeftOut));
  // the workspace's term docs (QUEUE_TERMS + the fixture's) and one query per asked term, never one per term past it
  assert.ok(env.db.reads <= 2 * QUEUE_TERMS + 20, `${env.db.reads} reads`);
});

test("integration (audit 5): 'the newest term only' skips an archived newest term", async () => {
  const { resolveAdvisorTerms, newestAdvisorTerm, newestEligible } = await import("./advisors.ts");
  const t = (id, year, extra = {}) => ({ id, year, season: "Fall", createdAt: `${year - 1}-01-01T00:00:00.000Z`, status: "open", workspaceId: "ws1", dataMode: "real", headRunId: "r", ...extra });
  const terms = [t("old", 2026), t("arch", 2027, { status: "archived" })];
  assert.equal(newestEligible(terms[1]), false);
  assert.equal(newestAdvisorTerm(terms, "ws1")?.id, "old");
  assert.deepEqual(resolveAdvisorTerms({ terms: [], newestTermOnly: true, workspaceId: "ws1" }, terms).map((x) => x.id), ["old"]);
});

test("integration (audit 6): Mark final says the advisors can see the term only when it publishes; the dialog offers no email (the app sends none)", async () => {
  const { publishesToAdvisors } = await import("./advisor-publish.ts");
  assert.deepEqual(
    [{}, { dataMode: "real" }, { dataMode: "anonymized" }, { dataMode: "test" }, { dataMode: "demo" }, { dataMode: "real", past: true }].map(publishesToAdvisors),
    [true, true, true, false, false, false],
  );
  const page = read("../app/(app)/exports/page.tsx");
  assert.match(page, /const publishes = publishesToAdvisors\(term\);/);
  assert.ok(!page.includes("notifyAdvisors") && !/Email the advisors/.test(page), "no email checkbox on Mark final");
  // the server: marking a test term final writes no notice and sends nothing (there is nothing that sends)
  fresh(null);
  await finalAble();
  env.seed("terms/t1", { ...env.db.read("terms/t1"), dataMode: "test" });
  const fin = await call(R.run, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { status: "final", baseVersionId: "v1" } });
  assert.equal(fin.status, 200, fin.text);
  await env.runAfter();
  assert.equal(env.db.list("advisor_notices").length, 0);
  assert.equal(env.db.list("email_log").length, 0);
});

test("integration (audit 9): the operator's preview asks a sign-in within the hour and an allowed network, as the Monitor does", async () => {
  await operatorWorld();
  try {
    const stale = env.token(OPER, { authTime: Math.floor(Date.now() / 1000) - 2 * 3600 });
    const res = await advisorRoute.GET(new Request("http://localhost/api/advisor", { headers: { authorization: stale, "x-preview-advisor": ANN } }), { params: Promise.resolve({}) });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).code, "reauth_required");
    process.env.MONITOR_ALLOWED_IPS = "10.0.0.0/8";
    assert.equal((await previewCall(advisorRoute, "GET", { advisor: "duo@school.edu" })).status, 403, "the test request has no address on the list");
    delete process.env.MONITOR_ALLOWED_IPS;
    const { chain } = await import("./chain-test.mjs");
    assert.equal(chain(env).filter((e) => e.type === "operator.advisor_preview").length, 0, "a refused look is never logged as one");
    assert.equal((await previewCall(advisorRoute, "GET")).status, 200);
  } finally {
    delete process.env.PLATFORM_OPERATOR_EMAIL;
    delete process.env.MONITOR_ALLOWED_IPS;
  }
});

test("round 10 review: a plain super admin's queue holds only their workspaces' requests; the operator's holds every one", async () => {
  await operatorWorld();
  try {
    const a = await ask(ANN, "t1", { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons" });
    assert.equal(a.status, 201, a.text);
    env.seed("terms/tother/change_requests/q1", { ...env.db.read(`terms/t1/change_requests/${a.json.request.id}`), termId: "tother", requester: WS2ADV, program: "MAM" });
    // the super admin is a member of ws1 only: ws2's pending request (a student id, a reason) never reaches them
    env.seed(`workspaces/ws1/members/${fx.SUPER}`, { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(10) });
    env.seed(`users/${fx.SUPER}`, { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(10), updatedAt: fx.past(10) });
    forgetWorkspaces();
    const q = await call(R.queue, "GET", { email: fx.SUPER });
    assert.equal(q.status, 200, q.text);
    assert.deepEqual(q.json.terms.map((t) => t.termId), ["t1"]);
    assert.ok(!q.text.includes("Secret WS2 Term"));
    // the platform operator is an admin of every workspace: both terms
    const all = await call(R.queue, "GET", { email: OPER });
    assert.equal(all.status, 200, all.text);
    assert.deepEqual(all.json.terms.map((t) => t.termId).sort(), ["t1", "tother"]);
  } finally {
    delete process.env.PLATFORM_OPERATOR_EMAIL;
  }
});

test("integration (audit 7, 10): the e2e cleans up after itself and never demotes the editor; no doc says Access › Advisors", () => {
  const e2e = readFileSync(new URL("../../scripts/e2e.mjs", import.meta.url), "utf8");
  const a = e2e.slice(e2e.indexOf("// round 10 stream A:"), e2e.indexOf("// end round 10 stream A"));
  assert.match(a, /\/\^Fall 2004 e2e advisors \/\.test\(t\.name\) && \(t\.status === "open" \|\| t\.status === "final"\)/);
  assert.match(a, /\/\^e2e-r10a-auto-\/\.test\(a\.email\)/);
  assert.match(a, /if \(!members\.some\(\(m\) => m\.email === "editor@example\.edu"\)\) \{/);
  assert.match(a, /const arch = await call\("PATCH", `\/api\/terms\/\$\{r10a\.termId\}`, \{ status: "archived" \}\);/);
  assert.match(e2e, /await step\("round 10 A10: API: the operator previews an advisor's view read only/);
  for (const rel of ["../../README.md", "../../docs/SECURITY.md", "../../docs/DEPLOYMENT.md"]) {
    assert.ok(!read(rel).includes("Access › Advisors"), rel);
  }
});
