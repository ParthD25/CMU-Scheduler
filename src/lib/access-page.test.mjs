// node --test src/lib/access-page.test.mjs — round 9 stream D: the Access page. QA A1: the advisor log lists a Can-edit
// advisor's edits, reverts and Ask changes (the rows the advisor view writes with the change) in plain words, scoped to
// the workspaces the caller manages, through the REAL GET /api/access/advisors on the in-memory Firestore with
// synthetic people only; and the page renders them with event-words, never a raw action id. QA A2: the Add advisor
// form's end date follows the picked term. QA A3: the form keeps what was typed and the first press answers. Round 10
// (F6): the source pins read page.tsx, AdvisorsManager.tsx or shared.tsx, wherever the code now lives.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Timestamp } from "firebase-admin/firestore";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");

const API = new URL("../app/api/", import.meta.url);
const R = {
  advisors: await import(new URL("access/advisors/route.ts", API).href),
  access: await import(new URL("access/route.ts", API).href),
  members: await import(new URL("workspaces/[workspaceId]/members/route.ts", API).href),
};
const page = () => readFileSync(new URL("../app/(app)/access/page.tsx", import.meta.url), "utf8");
// round 10 (F6): Access › Advisors and the helpers both lists share moved out of page.tsx; each pin reads its own file
const advisorsFile = () => readFileSync(new URL("../app/(app)/access/AdvisorsManager.tsx", import.meta.url), "utf8");
const sharedFile = () => readFileSync(new URL("../app/(app)/access/shared.tsx", import.meta.url), "utf8");
const allFiles = () => [page(), advisorsFile(), sharedFile()];

const ANN = "ann@school.edu"; // a BIDA advisor of ws1 (the fixture's)
const WS2 = "ws2adv@school.edu"; // another workspace's advisor

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED, fx.SUPER, ANN, WS2]) forgetNoAccess(e);
  const at = (min) => Timestamp.fromMillis(Date.now() - min * 60_000);
  // the rows the advisor view writes with each change (stream E): the workspace, the term and how many rows it moved;
  // round 9 review: in the workspace's advisor_activity, not access_log
  env.seed("workspaces/ws1/advisor_activity/e1", { workspaceId: "ws1", ts: at(30), actor: ANN, action: "advisor_edit", email: ANN, role: "advisor", previousRole: "advisor", terms: ["t1"], count: 1 });
  env.seed("workspaces/ws1/advisor_activity/e2", { workspaceId: "ws1", ts: at(20), actor: ANN, action: "advisor_revert", email: ANN, role: "advisor", previousRole: "advisor", terms: ["t1"], count: 1 });
  env.seed("workspaces/ws1/advisor_activity/e3", { workspaceId: "ws1", ts: at(10), actor: ANN, action: "advisor_ask_change", email: ANN, role: "advisor", previousRole: "advisor", terms: ["t1"], count: 3 });
  env.seed("workspaces/ws2/advisor_activity/e4", { workspaceId: "ws2", ts: at(5), actor: WS2, action: "advisor_edit", email: WS2, role: "advisor", previousRole: "advisor", terms: ["tother"], count: 2 });
  return env;
}
const list = (email) => fx.call(R.advisors, "GET", { email, path: "/api/access/advisors" }, env);

test("QA A1: the advisor log answers edits, reverts and Ask changes, newest first, for the workspaces the caller manages", async () => {
  fresh();
  const admin = await list(fx.ERIN); // ws1's admin
  assert.equal(admin.status, 200, admin.text);
  const mine = admin.json.log.filter((l) => ["advisor_edit", "advisor_revert", "advisor_ask_change"].includes(l.action));
  assert.deepEqual(
    mine.map((l) => [l.action, l.email, l.count, l.terms]),
    [
      ["advisor_ask_change", ANN, 3, ["t1"]],
      ["advisor_revert", ANN, 1, ["t1"]],
      ["advisor_edit", ANN, 1, ["t1"]],
    ],
  );
  assert.ok(!admin.text.includes(WS2), "another workspace's advisor activity stays out");
  const owner = await list(fx.SUPER); // the App owner manages every workspace
  assert.equal(owner.status, 200, owner.text);
  assert.ok(owner.json.log.some((l) => l.email === WS2 && l.action === "advisor_edit"));
  assert.equal((await list(fx.ED)).status, 403, "an editor manages no advisors");
});

test("round 9 review: a busy week of advisor edits never pushes a staff, co-owner or grant row out of either Access log", async () => {
  fresh();
  const at = (min) => Timestamp.fromMillis(Date.now() - min * 60_000);
  // older than all of the activity below: a co-owner change, a staff demotion and ws1's grant of ANN
  env.seed("access_log/co", { ts: at(6000), actor: fx.SUPER, action: "co_owner_added", email: "co@school.edu", role: "superadmin", previousRole: "superadmin" });
  env.seed("access_log/demote", { ts: at(5990), actor: fx.SUPER, action: "update", email: "sa2@school.edu", role: "admin", previousRole: "superadmin" });
  env.seed("access_log/grant", { workspaceId: "ws1", ts: at(5980), actor: fx.ERIN, action: "advisor_add", email: ANN, role: "advisor", previousRole: null, terms: ["t1"], programs: ["BIDA"] });
  // 250 edits in ws2 and 250 in ws1, all newer than those three rows
  for (let i = 0; i < 250; i++) {
    env.seed(`workspaces/ws2/advisor_activity/b${i}`, { workspaceId: "ws2", ts: at(1000 + i), actor: WS2, action: "advisor_edit", email: WS2, role: "advisor", previousRole: "advisor", terms: ["tother"], count: 1 });
    env.seed(`workspaces/ws1/advisor_activity/a${i}`, { workspaceId: "ws1", ts: at(2000 + i), actor: ANN, action: "advisor_edit", email: ANN, role: "advisor", previousRole: "advisor", terms: ["t1"], count: 1 });
  }
  const staff = await fx.call(R.access, "GET", { email: fx.SUPER, path: "/api/access" }, env);
  assert.equal(staff.status, 200, staff.text);
  for (const id of ["co", "demote", "grant"]) assert.ok(staff.json.log.some((l) => l.id === id), `${id} is still in the staff Access log`);
  assert.ok(staff.json.log.some((l) => l.action === "advisor_edit"), "advisor edits are still listed");
  const ts = staff.json.log.map((l) => l.ts);
  assert.deepEqual(ts, [...ts].sort().reverse(), "newest first");
  // ws1's admin: ws2's busier advisors never crowd ws1's activity or ws1's grant out
  const admin = await list(fx.ERIN);
  assert.equal(admin.status, 200, admin.text);
  assert.ok(admin.json.log.some((l) => l.id === "grant"), "the grant row stays");
  assert.ok(admin.json.log.some((l) => l.id === "e3"), "ws1's newest activity row stays");
  assert.equal(admin.json.log.filter((l) => l.action === "advisor_edit" || l.action === "advisor_revert" || l.action === "advisor_ask_change").length, 200);
  assert.ok(!admin.text.includes(WS2));
});

test("round 10 (F6): Access › Advisors and the shared helpers live in their own files; round 10 (A1): the Advisors tab mounts it", () => {
  const src = page();
  // round 10 (A1): the Access page no longer mounts the advisor tools; one line points admins to the Advisors tab
  assert.ok(!src.includes("<AdvisorsManager"), "the Access page doesn't mount the advisor tools any more");
  assert.match(src, /import \{ actionWord, maySignOut, permissionsChange, ROLE_ACTIONS, useSignOutEverywhere \} from "\.\/shared";/);
  assert.match(src, /const admin = hasRole\(role, "admin"\);[\s\S]*\{admin && \([\s\S]*\{ADVISORS_MOVED\}[\s\S]*<Link href="\/advisors"/);
  const tab = readFileSync(new URL("../app/(app)/advisors/page.tsx", import.meta.url), "utf8");
  assert.match(tab, /import \{ AdvisorsManager \} from "\.\.\/access\/AdvisorsManager";/);
  assert.match(tab, /\{hasRole\(role, "admin"\) \? \([\s\S]*<AdvisorsManager \/>[\s\S]*\) : \(\s*<Notice tone="info">\{ADVISORS_ADMIN_ONLY\}<\/Notice>\s*\)\}/);
  // round 10 (A3): the Advisors tab shows Sign out everywhere on every row it lists (no maySignOut there)
  assert.match(advisorsFile(), /import \{ actionWord, permissionsChange, useSignOutEverywhere \} from "\.\/shared";/);
  for (const f of [advisorsFile(), sharedFile()]) assert.ok(f.startsWith('"use client";\n'), "client modules, like the page");
  // each piece is defined once, in its new home
  const defs = {
    "function AdvisorsManager(": advisorsFile(),
    "function AddAdvisorForm(": advisorsFile(),
    "function ExtendDialog(": advisorsFile(),
    "function PermissionsDialog(": advisorsFile(),
    "function useSignOutEverywhere(": sharedFile(),
    "const maySignOut =": sharedFile(),
    "const actionWord =": sharedFile(),
    "const permissionsChange =": sharedFile(),
    "function AccessManager(": src,
  };
  for (const [def, home] of Object.entries(defs)) {
    assert.ok(home.includes(def), `${def} in its file`);
    assert.equal(allFiles().filter((f) => f.includes(def)).length, 1, `${def} defined once`);
  }
  for (const f of [advisorsFile(), sharedFile()]) assert.ok(!f.includes("downloadAccessReview"), "the access review stays on the staff list");
});

test("QA A1: the page words every advisor log row through event-words, with the change count and term for activity rows", () => {
  const src = page();
  // round 10 (F6): the one import split three ways with the code; the words still come from event-words only
  assert.match(src, /import \{ advisorLogChange, changeCountWords, isAdvisorActivity, ROLE_WORD, roleChangeWords \} from "@\/lib\/event-words";/);
  assert.match(sharedFile(), /import \{ accessWords, roleChangeWords \} from "@\/lib\/event-words";/);
  assert.match(advisorsFile(), /import \{ changeCountWords, isAdvisorActivity \} from "@\/lib\/event-words";/);
  assert.match(sharedFile(), /return accessWords\(l\.action\);/);
  for (const f of allFiles()) assert.ok(!/const ACTION_WORD: Record<AccessLogEntry\["action"\], string>/.test(f), "no second copy of the words on the page");
  // the advisor log's Programs · terms column: "3 changes · Fall 2027"
  assert.match(advisorsFile(), /if \(isAdvisorActivity\(l\.action\)\) return \[changeCountWords\(l\.count\), termsText\(l\)\]\.filter\(Boolean\)\.join\(" · "\) \|\| "—";/);
  // the staff Access log never reads an advisor's edit as a role change ("Advisor → Advisor")
  assert.match(src, /if \(isAdvisorActivity\(l\.action\)\) return changeCountWords\(l\.count\) \?\? "—";/);
});

test("QA A2: Access ends defaults to the picked term's end (the newest live term before a pick), worked out at render", () => {
  const src = advisorsFile();
  assert.match(src, /import \{ cappedTermEnd \} from "@\/lib\/term-calendar";/);
  assert.match(src, /const endFrom = newest \?\? live\[0\] \?\? null;/);
  // round 9 review: never a past day (an ended term defaults to today, the earliest the Add check takes)
  assert.match(src, /const endDefault = cappedTermEnd\(endFrom, maxAdvisorEndYmd\(\), todayYmd\(\)\);/);
  assert.match(src, /const expiresYmd = typedEnd \?\? endDefault\.ymd;/);
  // a typed date wins until the next successful add; a term pick never overwrites it
  assert.match(src, /onChange=\{\(e\) => setTypedEnd\(e\.target\.value\)\}/);
  assert.ok(!src.includes("dateEdited"), "no second flag: typedEnd null means not typed");
  assert.ok(!/useState\(\(\) => defaultAdvisorEnd\(live\[0\]\)\)/.test(src), "the default is not frozen at the first render (an empty term list)");
  // the hint names the term and its end, and says when the year limit cut it
  assert.match(src, /hint=\{advisorEndHint\(endFrom, endDefault\)\}/);
  assert.match(src, /more than a year away, so the default is a year from today \(the most allowed\)/);
  assert.match(src, /if \(d\.ended\) return `At the end of that day\. \$\{term\.name\} ended \$\{ends\}, so the default is today \(the earliest allowed\)/);
});

test("QA A3: the Add advisor form is not remounted when the workspace id settles, and the first press always answers", () => {
  const src = advisorsFile();
  assert.ok(!src.includes("<AddAdvisorForm key="), "no key: a key on the workspace id remounted the form and cleared the address");
  // round 10 (A2): the form waits for the list (with the managed workspaces), and the workspace is picked in it
  assert.match(src, /\{data \? \(\n\s+<AddAdvisorForm\n\s+live=\{live\}\n\s+workspaceId=\{workspaceId\}\n\s+workspaces=\{managed\}\n\s+onWorkspace=\{setChosenWorkspace\}/);
  // a workspace change resets the picks in render (never the typed address)
  assert.match(src, /if \(pickedIn !== workspaceId\) \{\n\s+setPickedIn\(workspaceId\);\n\s+setTermIds\(\[\]\);\n\s+setNewestOnly\(false\);\n\s+setPrograms\(\[\]\);\n\s+\}/);
  // the button isn't disabled by an empty address: the press shows advisorAddError's sentence instead
  assert.match(src, /<Button type="submit" variant="primary" icon=\{UserPlus\} disabled=\{busy \|\| !live\.length\}>\n\s+Add advisor/);
  assert.match(src, /aria-label="Add an advisor" noValidate>/);
});

test("round 9: the Co-owner box is the App owner's (a chip for everyone else), with a fresh sign-in and the limit of 2", () => {
  const src = page();
  assert.match(src, /key: "coOwner",\n\s+header: "Co-owner",/);
  assert.match(src, /await api\.withFreshSignIn\(\(\) => api\.setCoOwner\(\{ email: r\.email, coOwner: next \}\), \{ confirmFirst: true \}\)/);
  assert.match(src, /\(!r\.coOwner && coOwnerCount >= CO_OWNERS_ALLOWED\)/);
  assert.match(src, /<Chip tone="outline">Co-owner<\/Chip>/);
  assert.match(src, /<strong>Co-owner<\/strong> — \{CO_OWNER_ROLE_LINE\.replace\(/);
  // the role line is the meeting's words
  const text = readFileSync(new URL("./owner-text.ts", import.meta.url), "utf8");
  assert.ok(text.includes('"Co-owner — up to two super admins the App owner picks: everything the App owner can do except handing the app over."'));
});

test("round 9: demoting or removing a super admin asks first and sends confirm; a 409 confirm_required from the server is asked and resent", () => {
  const src = page();
  assert.match(src, /const losing = r\.role === "superadmin" && next !== "superadmin";/);
  assert.match(src, /\.\.\.\(losing \|\| gaining \? \{ confirm: true \} : \{\}\)/); // round 10 (O1): a promote is confirmed too
  assert.match(src, /e\.status === 409 && e\.code === "confirm_required"/);
  assert.match(src, /r = await api\.changeAccess\(\{ \.\.\.body, confirm: true \}\);/);
  // the Remove dialog is the confirmation for a super admin, and it says what is lost
  assert.match(src, /\.\.\.\(p\.role === "superadmin" \? \{ confirm: true \} : \{\}\)/);
  assert.match(src, /person\?\.role === "superadmin" && <Notice tone="warn">\{superAdminLossQuestion\(/);
  // a co-owner's role select and Remove are the owner's only
  assert.match(src, /disabled=\{busy \|\| r\.email === data\?\.owner\?\.pendingTo \|\| \(r\.coOwner === true && !owner\)\}/);
  // a co-owner signs out any row (the owner is no row)
  assert.match(sharedFile(), /viewer\.owner \|\| \(viewer\.role === "superadmin" && \(viewer\.coOwner === true \|\| rowRole !== "superadmin"\)\)/);
});

test("round 10 (O1): Add offers Super admin, asks first (danger) and sends confirm; a promote asks the same; a 409 on an add is asked too", () => {
  const src = page();
  const addForm = src.slice(src.indexOf('aria-label="Add a staff member"'), src.indexOf("</form>", src.indexOf('aria-label="Add a staff member"')));
  assert.match(addForm, /<option value="superadmin">Super admin<\/option>\n\s+<option value="admin">Admin<\/option>/);
  assert.match(src, /const \[role, setRole\] = useState<StaffRole>\("admin"\);/);
  assert.match(src, /const grant = role === "superadmin";\n\s+if \(grant && !\(await confirm\(\{ title: `Add \$\{address\} as a super admin\?`, danger: true, confirmLabel: "Add super admin", body: superAdminGrantQuestion\(address\) \}\)\)\) return;/);
  assert.match(src, /\.\.\.\(grant \? \{ confirm: true \} : \{\}\),/);
  assert.match(src, /const gaining = next === "superadmin" && r\.role !== "superadmin";/);
  assert.match(src, /if \(gaining && !\(await confirm\(\{ title: `Make \$\{r\.email\} a super admin\?`, danger: true,/);
  // the server's 409 on an add is asked and resent too (round 9 left adds out)
  assert.doesNotMatch(src, /body\.action !== "add"/);
  // the Download box reads Always while Super admin is picked, as on a super admin's row
  assert.match(addForm, /\{role === "superadmin" \? \(\n\s+<span className="small muted" style=\{\{ alignSelf: "end" \}\}>\n\s+Download\/export: Always/);
  // the notice says adding or making one is confirmed and logged
  assert.match(src, /Adding or making\n\s+one takes one step, confirmed first and logged;/);
});

test("round 10 (O1, O2): the operator's Add form picks any workspace (none: the note), and one line discloses a configured operator", () => {
  const src = page();
  assert.match(src, /\{operator && \(\n\s+<Field label="Workspace" hint="Optional\. With none, they join no workspace: add them from a workspace's Members list\.">/);
  assert.match(src, /\.\.\.\(operator && addTo \? \{ workspaceId: addTo \} : \{\}\),/);
  assert.match(src, /\{data\?\.operatorConfigured && <p className=\{cx\("small muted", s\.reviewHelp\)\}>\{OPERATOR_CONFIGURED_LINE\}<\/p>\}/);
  const text = readFileSync(new URL("./owner-text.ts", import.meta.url), "utf8");
  assert.ok(text.includes('export const OPERATOR_CONFIGURED_LINE = "A platform operator is configured (server setting).";'));
});

test("round 9: Settings shows the shared owner tools to co-owners (ownerPowers); Ownership stays the owner's; History's permanent delete follows", () => {
  const settings = readFileSync(new URL("../app/(app)/settings/page.tsx", import.meta.url), "utf8");
  assert.match(settings, /\{\(owner \|\| ownerTransfer\) && <OwnershipCard \/>\}/, "Ownership: the owner (and a pending recipient) only");
  for (const panel of ['<div id="ask"', '<div id="system"']) {
    const i = settings.indexOf(panel);
    assert.ok(i > 0, panel);
    assert.match(settings.slice(Math.max(0, i - 40), i), /ownerPowers && /, `${panel} behind ownerPowers`);
  }
  assert.match(settings, /if \(!ownerPowers\) return;/, "the secrets status is read for co-owners too");
  const history = readFileSync(new URL("../app/(app)/history/page.tsx", import.meta.url), "utf8");
  assert.match(history, /const \{ ownerPowers, refreshTerms \} = useApp\(\);/);
  assert.match(history, /\.\.\.\(ownerPowers\n\s+\? \[\n\s+\{\n\s+key: "purge",/);
});

test("round 9 (QA U17): the Access log says 'Newest first · entries can't be edited' and writes no arrow or 'none'", async () => {
  // round 10 (F6): the Access log is on page.tsx, the Advisor log in AdvisorsManager.tsx, the Action words in shared.tsx
  const eyebrows = (f) => (f.match(/eyebrow="Newest first · entries can't be edited"/g) ?? []).length;
  assert.deepEqual([eyebrows(page()), eyebrows(advisorsFile())], [1, 1], "the Access log and the Advisor log");
  for (const src of allFiles()) {
    assert.ok(!src.includes("Append-only"), "the old label is gone");
    assert.ok(!src.includes('"none"'), "no 'none → Admin'");
    assert.ok(!src.includes("Before → after"), "the column is Change");
    assert.ok(!/`[^`]*\$\{[^}]+\} → \$\{[^}]+\}[^`]*`/.test(src), "no 'x → y' template on the page");
  }
  assert.match(sharedFile(), /if \(ROLE_ACTIONS\.has\(l\.action\)\) return roleChangeWords\(l\.previousRole, l\.role\);/);
  // the words themselves (event-words.ts, the Foundation's)
  const { roleChangeWords } = await import("./event-words.ts");
  assert.deepEqual(
    [roleChangeWords(null, "admin"), roleChangeWords("editor", "admin"), roleChangeWords("admin", null), roleChangeWords("advisor", "advisor")],
    ["Added as Admin", "Changed from Editor to Admin", "Removed (was Admin)", "Advisor access updated"],
  );
});

test("round 9 (review): an advisor's sign-in changes nothing and an expiry ends access; neither reads as an update or a removal", async () => {
  const src = page();
  assert.match(src, /const advisor = advisorLogChange\(l\.action\);[^\n]*\n\s+if \(advisor\) return advisor;\n\s+if \(l\.action === "sessions_revoked"/);
  const { advisorLogChange, roleChangeWords } = await import("./event-words.ts");
  // what advisor-store writes for these rows: role and previousRole both "advisor" on a sign-in, role null on an expiry
  assert.equal(roleChangeWords("advisor", "advisor"), "Advisor access updated", "what the column said before");
  assert.equal(advisorLogChange("advisor_signin"), "—");
  assert.equal(advisorLogChange("advisor_expired"), "Access ended");
  for (const a of ["advisor_add", "advisor_extend", "advisor_remove", "add", "sessions_revoked"]) assert.equal(advisorLogChange(a), null, a);
});

test("round 9 (QA A9): Super admin and Admin each get their own pill and one line, in the list and on every row", async () => {
  const src = page();
  const { ROLE_PILL, ROLE_LINE } = await import("./access-text.ts");
  assert.notEqual(ROLE_PILL.superadmin, ROLE_PILL.admin, "two different pills");
  assert.notEqual(ROLE_LINE.superadmin, ROLE_LINE.admin);
  for (const role of ["superadmin", "admin", "editor", "viewer", "advisor"]) assert.ok(ROLE_LINE[role] && ROLE_LINE[role].length < 100, `${role}: one short line`);
  assert.match(src, /<Chip tone=\{ROLE_PILL\.superadmin\}>\{ROLE_WORD\.superadmin\}<\/Chip> — \{ROLE_LINE\.superadmin\}/);
  assert.match(src, /<Chip tone=\{ROLE_PILL\.admin\}>\{ROLE_WORD\.admin\}<\/Chip> — \{ROLE_LINE\.admin\}/);
  assert.match(src, /<Chip tone=\{ROLE_PILL\[r\.role\] \?\? "neutral"\}>\{ROLE_WORD\[r\.role\] \?\? r\.role\}<\/Chip>/);
  assert.match(src, /<span className="tiny muted">\{ROLE_LINE\[r\.role\]\}<\/span>/);
});

test("round 9 (QA A8): there is no one-step 'Make advisor instead'; the page explains the two steps where they matter", async () => {
  const src = advisorsFile(); // round 10 (F6): the Advisors help and the Add advisor form
  const { STAFF_TO_ADVISOR } = await import("./access-text.ts");
  // round 10 (A1): said on the Advisors tab, so the staff row's Remove names its own page
  assert.match(STAFF_TO_ADVISOR, /removes their staff row first \(Remove, under People with access on the Access page\), then add them here\.$/);
  for (const f of allFiles()) assert.ok(!/Make advisor instead/.test(f), "no button that would half-do it");
  assert.match(src, /need this: a staff row already covers every program\. \{STAFF_TO_ADVISOR\}/, "in the Advisors help");
  // the Add advisor refusal for a staff address says the steps too
  assert.match(src, /setProblem\(staff\.some\(\(p\) => p\.email === address\) \? `\$\{err\} \$\{STAFF_TO_ADVISOR\}` : err\);/);
});

test("round 9 (QA A4): removing a staff row drops their workspace role, and This workspace reads the list again after a change", async () => {
  fresh();
  const members = (email) => fx.call(R.members, "GET", { email, params: { workspaceId: "ws1" }, path: "/api/workspaces/ws1/members" }, env);
  const before = await members(fx.ERIN);
  assert.equal(before.status, 200, before.text);
  assert.ok(before.json.members.some((m) => m.email === fx.ED && m.role === "editor"), "the editor is listed first");
  const removed = await fx.call(R.access, "POST", { email: fx.SUPER, body: { action: "remove", email: fx.ED }, path: "/api/access" }, env);
  assert.equal(removed.status, 200, removed.text);
  const after = await members(fx.ERIN);
  assert.equal(after.status, 200, after.text);
  assert.ok(!after.json.members.some((m) => m.email === fx.ED), "the removed person no longer shows a workspace role");
  // the page reads the members again whenever the staff list (refreshed after every change on this page) changes
  const src = page();
  assert.match(src, /const staffKey = staff\.map\(\(p\) => `\$\{p\.email\}:\$\{p\.role\}`\)\.join\(","\);/);
  assert.match(src, /\}, \[workspaceId, staffKey\]\);/);
  assert.match(src, /render: \(r\) => WORKSPACE_ROLE_WORD\[r\.role\] \?\? r\.role/, "the role in words");
});
