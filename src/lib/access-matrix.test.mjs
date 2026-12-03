// node --test src/lib/access-matrix.test.mjs — round 5 §7.2: the access matrix. Every route in src/app/api/** (the
// engine is covered by pytest) against every kind of person, through the REAL route handlers on the in-memory Firestore,
// each cell in a fresh world. ONE table states the expected answer of every cell:
//   ok   = the route let them through (a 2xx, or a 400 / 404 / 409 / 429 from the route's own checks; never a 5xx)
//   403  = refused for who they are (role, permission, scope or no access); 401 likewise where the table says so
//   404  = the term belongs to another workspace (staff see no such term, rather than a 403 that confirms it exists)
// A guard below fails when a route (or a method of one) is not in the table, so a new route can't skip the check.
// Round 10 (F2): the OPERATOR column, the platform operator (PLATFORM_OPERATOR_EMAIL, its uid captured in
// system/operator); each stream appends its own rows in a marked `// round 10 stream X` block.
// Round 6 §3.9 "Route matrix": every cell also records what the request wrote and whether the chain moved (the head's
// seq), and asserts: a refused answer wrote nothing (the hourly counters charged before the checks aside); a 2xx that
// wrote a business doc or returned a file carries at least one chain entry from that request; a read-only route never
// writes. Each route is classified below (READ_ONLY / VIEW_ONLY / FILE / ERROR_LOG_ONLY; everything else writes with an
// entry). Round 10 (F3): what a route leaves for after its answer (the error log's writes) runs inside each cell, and
// only an error report (POST /api/errors) may write error_log/, never anything else and never the chain. 2026-11-09: the
// owner's failure log (failure_log/) is written by a refused cell (its "auth" entry: a reason code, never the words),
// a denied sign-in on GET me, an error report and Logs' own resolve (FAILURE_LOG_ONLY); never by any other answer.
import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { forgetOperatorPin } = await import("./operator.ts");
const { forgetErrorLog } = await import("./error-log.ts");
const { forgetFailureLog } = await import("./failure-log.ts");
const { HEAD_DOC } = await import("./audit-chain.ts");
const { meter, seqOf, chain } = await import("./chain-test.mjs");
fx.stubEngine(); // round 2 audit: the advisor-workbooks route's engine call, answered here (no network)

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);

// ---------- who ----------
const WHO = [
  ["SUPER", fx.SUPER], //                         the App owner (system/owner, no row; round 6)
  ["SA", "sa@school.edu"], //                     round 9: a plain stored super admin
  ["CO_OWNER", "co@school.edu"], //               round 9: a stored super admin the App owner made a co-owner
  ["OPERATOR", "operator@example.com"], //        round 10 (F2): the platform operator (env + captured uid, no row)
  ["ADMIN", fx.ERIN], //                          admin, owner of ws1
  ["EDITOR", fx.ED], //                           editor, downloads on (a legacy row: no field)
  ["EDITOR_NODL", "nod@school.edu"], //           editor, downloads off
  ["VIEWER", "vera@school.edu"], //               read-only staff, downloads on
  ["VIEWER_NODL", "vic@school.edu"], //           read-only staff, downloads off
  ["ADV_EDIT_DL", "edie@school.edu"], //          advisor (BIDA, t1): Can edit, downloads on
  ["ADV_EDIT", "eddy@school.edu"], //             advisor: Can edit, downloads off
  ["ADV_READ_DL", "ann@school.edu"], //           advisor: Read only, downloads on (a legacy row: no fields)
  ["ADV_READ", "rhea@school.edu"], //             advisor: Read only, downloads off
  ["EXPIRED", "old@school.edu"], //               advisor whose end date passed
  ["REMOVED", "removed@school.edu"], //           an advisor who was removed (no row any more)
  ["OUTSIDER", "nobody@school.edu"], //           signed in, never added
];

// round 10 (F2): the platform operator is configured for the whole matrix (a server setting; synthetic address)
process.env.PLATFORM_OPERATOR_EMAIL = "operator@example.com";
delete process.env.PLATFORM_OPERATOR_UID;
delete process.env.PLATFORM_OPERATOR_GOOGLE_SUB;
delete process.env.MONITOR_ALLOWED_IPS;

function fresh() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  // its uid as the full /api/me captured it (operator.test.mjs runs the capture itself)
  env.seed("system/operator", { email: "operator@example.com", uid: "uid-operator@example.com", googleSub: "sub-operator@example.com", capturedAt: fx.past(3) });
  forgetOperatorPin();
  forgetErrorLog(); // round 10 (F3): each cell's error report is written as if it were the instance's first
  forgetFailureLog(); // 2026-11-09: so is each cell's failure-log entry
  // the App owner already has a workspace (round 6: a first-ever visit creates one with its own chain entry; here the
  // read-only routes must stay read-only for the owner too)
  env.seed(`users/${fx.SUPER}`, { personalWorkspaceId: "ws0", workspaceIds: ["ws0"], createdAt: fx.past(100), updatedAt: fx.past(100) });
  env.seed("workspaces/ws0", { name: "owner's workspace", ownerEmail: fx.SUPER, createdAt: fx.past(100), createdBy: fx.SUPER });
  env.seed(`workspaces/ws0/members/${fx.SUPER}`, { role: "owner", invitedBy: fx.SUPER, createdAt: fx.past(100) });
  const staff = (role, extra = {}) => ({ role, name: null, addedBy: fx.SUPER, addedAt: fx.past(10), updatedBy: fx.SUPER, updatedAt: fx.past(10), ...extra });
  // round 9: a plain super admin and a co-owner, both admins of ws1 (a super admin is added into the adder's workspace)
  env.seed("access/sa@school.edu", staff("superadmin"));
  env.seed("access/co@school.edu", staff("superadmin", { coOwner: true }));
  for (const e of ["sa@school.edu", "co@school.edu"]) {
    env.seed(`workspaces/ws1/members/${e}`, { role: "admin", invitedBy: fx.SUPER, createdAt: fx.past(5) });
    env.seed(`users/${e}`, { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(5), updatedAt: fx.past(5) });
  }
  // 2026-11-05: a filing gap of ws1 for DELETE files/failures/[id] (the dismissal is a change: a chain entry)
  env.seed("archive_failures/gap1", { year: 2027, program: "BIDA", filename: "cs.xlsx", source: "run", kind: "cheat_sheet.xlsx", termId: "t1", runId: "r1", workspaceId: "ws1", reason: "the engine export failed", createdBy: fx.ERIN, createdAt: fx.past(1) });
  env.seed("access/nod@school.edu", staff("editor", { download: false }));
  env.seed("access/vera@school.edu", staff("viewer", { download: true }));
  env.seed("access/vic@school.edu", staff("viewer", { download: false }));
  for (const e of ["nod@school.edu", "vera@school.edu", "vic@school.edu"]) {
    env.seed(`workspaces/ws1/members/${e}`, { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(5) });
    env.seed(`users/${e}`, { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(5), updatedAt: fx.past(5) });
  }
  env.seed("access/edie@school.edu", fx.advisorDoc(["BIDA"], { access: "edit", download: true }));
  env.seed("access/eddy@school.edu", fx.advisorDoc(["BIDA"], { access: "edit", download: false }));
  env.seed("access/rhea@school.edu", fx.advisorDoc(["BIDA"], { access: "read", download: false }));
  env.seed("access_log/rm1", { workspaceId: "ws1", ts: fx.past(1), actor: fx.ERIN, action: "advisor_remove", email: "removed@school.edu", role: null, previousRole: "advisor" });
  for (const [, e] of WHO) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  return env;
}

// ---------- the table ----------
const t1 = { termId: "t1" };
const r1 = { termId: "t1", runId: "r1" };
const COLS = WHO.map(([k]) => k);
//                                                                    SUPER SA CO_OWNER OPERATOR ADMIN EDITOR ED_NODL VIEWER VW_NODL | A_ED_DL A_ED A_RD_DL A_RD | EXPIRED REMOVED OUTSIDER
const STAFF_READ = "ok ok ok ok ok ok ok ok ok | 403 403 403 403 | 403 403 403";
const STAFF_WRITE = "ok ok ok ok ok ok ok 403 403 | 403 403 403 403 | 403 403 403";
const STAFF_DOWNLOAD = "ok ok ok ok ok ok 403 ok 403 | 403 403 403 403 | 403 403 403";
const ADMIN_ONLY = "ok ok ok ok ok 403 403 403 403 | 403 403 403 403 | 403 403 403";
const SUPER_ONLY = "ok ok ok ok 403 403 403 403 403 | 403 403 403 403 | 403 403 403";
const ADVISOR = "403 403 403 403 403 403 403 403 403 | ok ok ok ok | 403 403 403";
const ADVISOR_EDIT = "403 403 403 403 403 403 403 403 403 | ok ok 403 403 | 403 403 403";
const ADVISOR_DOWNLOAD = "403 403 403 403 403 403 403 403 403 | ok 403 ok 403 | 403 403 403";
const NOBODY_ADVISOR = "403 403 403 403 403 403 403 403 403 | 403 403 403 403 | 403 403 403";
const ANY_ROLE = "ok ok ok ok ok ok ok ok ok | ok ok ok ok | 403 403 403";
const ANYONE = "ok ok ok ok ok ok ok ok ok | ok ok ok ok | ok ok ok";
// round 9: handing the app over (and choosing co-owners) is the App owner's alone; System, the integrity check, the
// secrets and the permanent delete are shared with co-owners, never with a plain super admin. Round 10 (F2): the
// OPERATOR column is a co-owner's, except that every workspace's terms are its own and OWNER_ONLY is 403
const OWNER_ONLY = "ok 403 403 403 403 403 403 403 403 | 403 403 403 403 | 403 403 403";
const OWNER_POWERS = "ok 403 ok ok 403 403 403 403 403 | 403 403 403 403 | 403 403 403";
const STAFF_OTHER_WS = "ok 404 404 ok 404 404 404 404 404 | 403 403 403 403 | 403 403 403"; // a term of another workspace

/** [method, route path, params, expected per person, body?, url path?] */
const TABLE = [
  ["GET", "me", {}, ANYONE],
  ["GET", "firebase-init", {}, ANYONE],
  ["GET", "ask/prefs", {}, ANY_ROLE],
  ["DELETE", "ask/prefs", {}, ANY_ROLE],
  // round 11: the walkthrough was closed: every staff role (viewers too), never an advisor; a view write, no entry
  ["POST", "me/tour", {}, STAFF_READ],
  // round 10 (F3): an error a tab met, for the error log: anyone with a role, advisors too (204)
  ["POST", "errors", {}, ANY_ROLE, { kind: "client", route: "/results", name: "TypeError", message: "Cannot read properties of undefined (reading 'x')" }],
  // staff: workspaces, terms, runs, versions
  ["GET", "workspaces", {}, STAFF_READ],
  ["GET", "workspaces/[workspaceId]/members", { workspaceId: "ws1" }, STAFF_READ],
  ["POST", "workspaces/[workspaceId]/members", { workspaceId: "ws1" }, STAFF_WRITE],
  ["GET", "terms", {}, STAFF_READ],
  ["POST", "terms", {}, ADMIN_ONLY],
  ["GET", "terms/[termId]", t1, STAFF_READ],
  ["GET", "terms/[termId]", { termId: "tother" }, STAFF_OTHER_WS, undefined, "/api/x", "another workspace's term"],
  ["PATCH", "terms/[termId]", t1, STAFF_WRITE, { advisorEmails: {} }],
  ["PATCH", "terms/[termId]", t1, ADMIN_ONLY, { status: "archived" }, "/api/x", "archive"],
  // round 9 (C1): the autosaved term fields are an editor's, like the advisor emails
  ["PATCH", "terms/[termId]", t1, STAFF_WRITE, { settingsDefaults: { weightBalance: 12 } }, "/api/x", "Build settings"],
  ["PATCH", "terms/[termId]", t1, STAFF_WRITE, { unitTargets: { BIDA: 36 } }, "/api/x", "unit targets"],
  ["PATCH", "terms/[termId]", t1, STAFF_WRITE, { programRecipients: { BIDA: { to: "adv.one@school.edu", cc: "" } } }, "/api/x", "this term's To/CC"],
  ["GET", "terms/[termId]/runs", t1, STAFF_READ],
  ["POST", "terms/[termId]/runs", t1, STAFF_WRITE],
  ["GET", "terms/[termId]/runs/[runId]", r1, STAFF_READ],
  ["PATCH", "terms/[termId]/runs/[runId]", r1, STAFF_WRITE, { label: "x" }],
  ["POST", "terms/[termId]/runs/[runId]/restore", r1, STAFF_WRITE],
  // round 2 audit (2026-10-31): the server makes and files the run's advisor workbooks (the engine call is stubbed below)
  ["POST", "terms/[termId]/runs/[runId]/advisor-workbooks", r1, STAFF_WRITE, { programs: ["BIDA"] }],
  ["GET", "terms/[termId]/runs/[runId]/versions", r1, STAFF_READ],
  ["POST", "terms/[termId]/runs/[runId]/versions", r1, STAFF_WRITE],
  ["GET", "terms/[termId]/runs/[runId]/versions/[versionId]", { ...r1, versionId: "v1" }, STAFF_READ],
  ["GET", "terms/[termId]/compare", t1, STAFF_READ, undefined, "/api/x?a=r1:v1&b=r1:v1"],
  // round 10 stream V: the term's version log (V4: staff, read only) and the change log's data (V5: downloads; the
  // export's chain entry and the term's export row written before the answer)
  ["GET", "terms/[termId]/log", t1, STAFF_READ],
  ["GET", "terms/[termId]/changelog", t1, STAFF_DOWNLOAD],
  // end round 10 stream V
  ["GET", "terms/[termId]/datasets", t1, STAFF_READ],
  ["POST", "terms/[termId]/datasets", t1, STAFF_WRITE],
  ["GET", "terms/[termId]/datasets/[datasetId]", { termId: "t1", datasetId: "ds1" }, STAFF_READ],
  ["GET", "terms/[termId]/choices", t1, STAFF_READ],
  ["POST", "terms/[termId]/choices", t1, STAFF_WRITE],
  ["POST", "terms/[termId]/mappings", t1, STAFF_WRITE],
  ["GET", "terms/[termId]/audit", t1, STAFF_READ],
  ["GET", "terms/[termId]/audit/scoped", t1, STAFF_READ, undefined, "/api/x?runs=r1&recent=6&today=1"], // PR Q
  ["POST", "terms/[termId]/audit/scoped", t1, STAFF_READ, { student: "x00000001" }], // PR Q: Review's student history
  ["POST", "terms/[termId]/audit", t1, STAFF_DOWNLOAD, { action: "export", runId: "r1", versionId: "v1", file: "schedule.xlsx" }, "/api/x", "an export"],
  ["POST", "terms/[termId]/audit", t1, STAFF_WRITE, { action: "acknowledge", runId: "r1", versionId: "v1", item: "practice" }, "/api/x", "acknowledge"],
  ["GET", "terms/[termId]/requests", t1, STAFF_READ],
  ["POST", "terms/[termId]/requests", t1, STAFF_WRITE],
  ["GET", "terms/[termId]/live", t1, STAFF_READ],
  ["GET", "terms/[termId]/changes", t1, STAFF_READ],
  ["POST", "terms/[termId]/changes", t1, STAFF_WRITE],
  ["POST", "terms/[termId]/changes/revert", t1, STAFF_WRITE],
  // 2026-11-20: the check after a build (suggestions, and on version 1 at most one move it saves by itself). Editors
  // and above, an open term
  ["POST", "terms/[termId]/check", t1, STAFF_WRITE],
  ["POST", "terms/[termId]/check/clarifications", t1, STAFF_WRITE],
  ["POST", "terms/[termId]/check/rules", t1, STAFF_WRITE],
  ["POST", "terms/[termId]/withdrawals", t1, STAFF_WRITE],
  // round 9: room capacities edited in the app (per workspace): staff read, admins and above change, with an entry
  ["GET", "terms/[termId]/rooms", t1, STAFF_READ],
  ["PATCH", "terms/[termId]/rooms", t1, ADMIN_ONLY, { room: "HBH 1006", seats: 30 }],
  // PR 4b-1: the term's room decisions: staff read, editors and above accept or revoke (Parth's answer 1)
  ["GET", "terms/[termId]/room-decisions", t1, STAFF_READ],
  ["POST", "terms/[termId]/room-decisions", t1, STAFF_WRITE, { action: "revoke", revoke: ["95-703 A|MW|540|620|F|HBH1006"] }],
  // staff: files (downloads), the advisor addresses, Ask, access
  ["GET", "files", {}, STAFF_READ],
  ["POST", "files", {}, STAFF_WRITE],
  ["GET", "files/[id]", { id: "fbida" }, STAFF_DOWNLOAD],
  ["GET", "files/[id]", { id: "fbida" }, STAFF_READ, undefined, "/api/files/fbida?meta=1", "details only"],
  ["DELETE", "files/[id]", { id: "fbida" }, STAFF_WRITE],
  // 2026-11-05 (Set B QA): a filing gap dismissed, guarded like the file delete (the gap seeded in fresh(); the App
  // owner's own workspace is ws0, so for the owner it is 404, counted as through, like the file's delete)
  ["DELETE", "files/failures/[id]", { id: "gap1" }, STAFF_WRITE],
  // 2026-11-14: every gap of one term dismissed at once, guarded the same way (gap1 is t1's)
  ["DELETE", "files/failures", {}, STAFF_WRITE, undefined, "/api/x?termId=t1"],
  ["GET", "files/zip", {}, STAFF_DOWNLOAD, undefined, "/api/x?year=2027"],
  ["GET", "settings/program-recipients", {}, STAFF_READ],
  ["PATCH", "settings/program-recipients", {}, STAFF_WRITE],
  ["GET", "assistant/ask", {}, STAFF_READ],
  ["POST", "assistant/ask", {}, STAFF_READ], // a viewer gets one sentence (200), no plan
  ["GET", "access", {}, SUPER_ONLY],
  ["POST", "access", {}, SUPER_ONLY],
  // security T1.2: the access review (a stored super admin may too: access-review.test), a file with its entry
  ["GET", "access/review", {}, SUPER_ONLY],
  ["GET", "access/review", {}, SUPER_ONLY, undefined, "/api/x?format=json", "JSON"],
  // round 6: owner-only routes (the SUPER column is the App owner); round 9: SA and CO_OWNER columns
  ["GET", "owner/transfer", {}, OWNER_ONLY],
  ["POST", "owner/transfer", {}, OWNER_ONLY, { action: "cancel", id: "nosuch" }],
  ["POST", "owner/co-owners", {}, OWNER_ONLY], // round 9: the App owner chooses co-owners
  ["POST", "owner/audit/verify", {}, OWNER_POWERS],
  ["GET", "owner/audit/alert", {}, OWNER_POWERS], // security T1.9: the owner's integrity alert (the banner)
  ["GET", "owner/system", {}, OWNER_POWERS],
  // 2026-11-09: the owner's Logs (the failure log): the App owner, co-owners and the platform operator
  ["GET", "owner/logs", {}, OWNER_POWERS],
  ["GET", "owner/logs/count", {}, OWNER_POWERS],
  ["POST", "owner/logs/resolve", {}, OWNER_POWERS, { resolved: true, all: true }],
  ["GET", "owner/logs/export", {}, OWNER_POWERS],
  ["GET", "owner/scheduling-review", {}, OWNER_ONLY],
  ["GET", "owner/scheduling-rules", {}, OWNER_ONLY],
  ["POST", "owner/scheduling-rules", {}, OWNER_ONLY],
  ["POST", "owner/scheduling-review/[id]/resolve", { id: "a".repeat(64) }, OWNER_ONLY.replace(/^ok/, "404")],
  ["DELETE", "owner/scheduling-review/[id]", { id: "a".repeat(64) }, OWNER_ONLY, undefined, `/api/x?occurrences=1&recordKey=${"b".repeat(64)}`],
  // round 6 §4 (agent D): the stored secrets, the permanent delete, "Sign out everywhere"
  ["GET", "settings/secrets", {}, OWNER_POWERS],
  ["POST", "settings/secrets", {}, OWNER_POWERS, { kind: "model", key: "sk-ant-matrix-key-000000000", enabled: true }],
  ["POST", "terms/[termId]/purge", { termId: "t9" }, OWNER_POWERS, { confirmName: "Fall 2028" }],
  ["POST", "terms/[termId]/restore", { termId: "t9" }, SUPER_ONLY], // round 9: History › Deleted terms › Restore
  // round 9 review: restore checks the workspace like every other term route (a stored super admin of ws1 gets 404)
  ["POST", "terms/[termId]/restore", { termId: "tother" }, "ok 404 404 ok 403 403 403 403 403 | 403 403 403 403 | 403 403 403", undefined, "/api/x", "another workspace's term"],
  ["POST", "access/signout", {}, SUPER_ONLY, { email: "ed@school.edu" }], // a stored super admin may too (signout.test)
  ["GET", "access/advisors", {}, ADMIN_ONLY],
  ["POST", "access/advisors", {}, ADMIN_ONLY],
  ["POST", "access/advisors/check", {}, STAFF_WRITE],
  // advisors: their grant, their term, its scope
  ["GET", "advisor", {}, ADVISOR],
  ["GET", "advisor/terms/[termId]", t1, ADVISOR],
  ["GET", "advisor/terms/[termId]", { termId: "t2" }, NOBODY_ADVISOR, undefined, "/api/x", "a term outside the grant"],
  ["GET", "advisor/terms/[termId]", t1, ADVISOR, undefined, "/api/x?live=1&run=r1&version=v1&since=v1", "the light refetch"],
  ["POST", "advisor/terms/[termId]/targets", t1, ADVISOR, { student: "x00000003", course: "95-703" }],
  ["POST", "advisor/terms/[termId]/targets", t1, NOBODY_ADVISOR, { student: "x00000101", course: "95-703" }, "/api/x", "a MAM student"],
  ["POST", "advisor/terms/[termId]/requests", t1, ADVISOR],
  ["POST", "advisor/terms/[termId]/ask", t1, ADVISOR, { question: "summary" }],
  ["GET", "advisor/terms/[termId]/changes", t1, ADVISOR],
  ["GET", "advisor/terms/[termId]/changes", { termId: "t2" }, NOBODY_ADVISOR, undefined, "/api/x", "a term outside the grant"],
  ["POST", "advisor/terms/[termId]/changes", t1, ADVISOR_EDIT, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoons", baseVersionId: "v1" }],
  ["POST", "advisor/terms/[termId]/changes", t1, "403 403 403 403 403 403 403 403 403 | 403 403 403 403 | 403 403 403", { student: "x00000101", course: "95-703", to: "95-703 C", reason: "x y z", baseVersionId: "v1" }, "/api/x", "a MAM student"],
  ["POST", "advisor/terms/[termId]/changes/revert", t1, ADVISOR_EDIT, { versionId: "nosuch" }],
  ["GET", "advisor/terms/[termId]/files/[program]", { termId: "t1", program: "BIDA" }, ADVISOR_DOWNLOAD],
  ["GET", "advisor/terms/[termId]/files/[program]", { termId: "t1", program: "MAM" }, NOBODY_ADVISOR, undefined, "/api/x", "another program's workbook"],
  // round 10 stream K: a section's max (Rooms › Sections): admins and above, the same route as a room's capacity
  ["PATCH", "terms/[termId]/rooms", t1, ADMIN_ONLY, { section: "95-703 A", max: 2 }, "/api/x", "a section's max"],
  // end round 10 stream K
  // round 10 stream A
  // A3: an admin signs out the advisors of a workspace they manage (Erin owns ws1); another workspace's advisor stays a
  // super admin's
  ["POST", "access/signout", {}, ADMIN_ONLY, { email: "rhea@school.edu" }, "/api/x", "an advisor of ws1"],
  ["POST", "access/signout", {}, SUPER_ONLY, { email: "ws2adv@school.edu" }, "/api/x", "another workspace's advisor"],
  // A4: the Advisors tab's queue of pending requests across the live terms the caller manages (reads only)
  ["GET", "access/advisors/requests", {}, ADMIN_ONLY],
  // A5: marking a run final is an admin's (it shows the term to advisors); a label alone stays an editor's (above)
  ["PATCH", "terms/[termId]/runs/[runId]", r1, ADMIN_ONLY, { status: "final", baseVersionId: "v1" }, "/api/x", "mark final"],
  // end round 10 stream A
];

// round 10 stream O: the Monitor's routes are the platform operator's alone (the App owner and co-owners included get
// 403); a super admin added in one step (confirmed) by anyone who manages access; an add into a named workspace (a
// workspace the caller doesn't administer is the route's own 404, so "ok")
const OPERATOR_ONLY = "403 403 403 ok 403 403 403 403 403 | 403 403 403 403 | 403 403 403";
TABLE.push(
  ["GET", "monitor/summary", {}, OPERATOR_ONLY],
  ["GET", "monitor/events", {}, OPERATOR_ONLY],
  ["GET", "monitor/events", {}, OPERATOR_ONLY, undefined, "/api/x?types=auth.,access&limit=50", "filtered"],
  ["GET", "monitor/errors", {}, OPERATOR_ONLY],
  ["GET", "monitor/platform", {}, OPERATOR_ONLY, undefined, "/api/x?part=gcp", "Google Cloud, off"],
  ["GET", "monitor/platform", {}, OPERATOR_ONLY, undefined, "/api/x?part=vercel", "Vercel, off"],
  ["POST", "access", {}, SUPER_ONLY, { action: "add", email: "new.super@school.edu", role: "superadmin", confirm: true }, "/api/x", "a super admin, confirmed"],
  ["POST", "access", {}, SUPER_ONLY, { action: "add", email: "new.editor@school.edu", role: "editor", workspaceId: "ws1" }, "/api/x", "into a named workspace"],
);
// end round 10 stream O

const expected = (row) => row.replaceAll("|", " ").split(/\s+/).filter(Boolean);
for (const [, , , want] of TABLE) assert.equal(expected(want).length, WHO.length, `a row has ${expected(want).length} cells`);

// ---------- what each route may write (round 6 §3.9) ----------
const rowKey = (method, path, note) => `${method} ${path}${note ? ` (${note})` : ""}`;
/** Reads only: no write on any answer. */
const READ_ONLY = new Set([
  "GET firebase-init",
  "GET ask/prefs",
  "GET workspaces",
  "GET workspaces/[workspaceId]/members",
  "GET terms",
  "GET terms/[termId]",
  "GET terms/[termId] (another workspace's term)",
  "GET terms/[termId]/runs",
  "GET terms/[termId]/runs/[runId]",
  "GET terms/[termId]/runs/[runId]/versions",
  "GET terms/[termId]/runs/[runId]/versions/[versionId]",
  "GET terms/[termId]/compare",
  // round 10 stream V
  "GET terms/[termId]/log",
  "GET terms/[termId]/datasets",
  "GET terms/[termId]/datasets/[datasetId]",
  "GET terms/[termId]/choices",
  "GET terms/[termId]/audit",
  "GET terms/[termId]/audit/scoped",
  "POST terms/[termId]/audit/scoped",
  "GET terms/[termId]/requests",
  "GET terms/[termId]/live",
  "GET terms/[termId]/changes",
  "GET terms/[termId]/rooms",
  "GET terms/[termId]/room-decisions",
  "GET files",
  "GET files/[id] (details only)",
  "GET settings/program-recipients",
  "GET assistant/ask",
  "GET access",
  "GET owner/transfer",
  "GET owner/system",
  "GET owner/logs",
  "GET owner/logs/count",
  "GET owner/scheduling-review",
  "GET owner/scheduling-rules",
  "GET owner/audit/alert",
  "GET settings/secrets",
  "GET access/advisors",
  "POST access/advisors/check",
  "GET advisor",
  "POST advisor/terms/[termId]/targets",
  "POST advisor/terms/[termId]/targets (a MAM student)",
  "GET advisor/terms/[termId]/changes",
  "GET advisor/terms/[termId]/changes (a term outside the grant)",
]);
// round 10 stream A: its read-only routes
for (const key of ["GET access/advisors/requests"]) READ_ONLY.add(key);
// end round 10 stream A
/** Writes only views of activity (an advisor's hourly view record, what Ask remembers): no chain entry. */
const VIEW_ONLY = new Set(["GET advisor/terms/[termId]", "GET advisor/terms/[termId] (the light refetch)", "POST advisor/terms/[termId]/ask", "POST assistant/ask", "POST me/tour"]);
/** A 2xx is a file: the bytes, with a data.export entry written first. */
const FILE = new Set(["GET files/[id]", "GET files/zip", "GET advisor/terms/[termId]/files/[program]", "GET access/review", "GET owner/logs/export"]);
/** Round 10 (F3): writes error_log/ only (after the answer), never a business doc or a chain entry. */
const ERROR_LOG_ONLY = new Set(["POST errors"]);
const ERROR_LOG_DOC = /^error_log\//;
/** 2026-11-09: writes failure_log/ only (Logs' resolve), never a business doc or a chain entry. */
const FAILURE_LOG_ONLY = new Set(["POST owner/logs/resolve"]);
const FAILURE_LOG_DOC = /^failure_log\//;
/** Besides a refused answer, the 2xx answers that write a failure-log entry: a denied sign-in, an error report. */
const LOGS_A_FAILURE = new Set(["GET me", "POST errors"]);
/** The hourly counters (round 5) are charged before a request's own checks, so a refused request may have written one;
 *  round 10 (F4): Ask's daily budget per workspace (ask_budget/) is charged after each model call, like them. */
const COUNTER = /^(ask_rate|advisor_request_rate|edit_rate|advisor_download_rate|ask_budget)\//;
const VIEW = /^(terms\/[^/]+\/audit_advisor\/|ask_prefs\/|user_prefs\/)/;
const kindOf = (key) =>
  READ_ONLY.has(key) ? "read" : VIEW_ONLY.has(key) ? "view" : FILE.has(key) ? "file" : ERROR_LOG_ONLY.has(key) ? "errorlog" : FAILURE_LOG_ONLY.has(key) ? "failurelog" : "entry";

/** The round-6 rules for one cell: what it wrote (the counters aside), whether the chain moved, what came back. */
function writeProblem(kind, status, written, seqMoved, isFile, lastType) {
  const business = written.filter((p) => !COUNTER.test(p));
  const refused = status >= 400;
  if (refused) return business.length ? `refused (${status}) but wrote ${business.join(", ")}` : null;
  // round 10 (F3): the error log is written by an error report (and a 5xx, which no cell may answer) only
  if (kind === "errorlog") {
    const other = written.filter((p) => !ERROR_LOG_DOC.test(p));
    if (other.length) return `an error report may write error_log/ only, but wrote ${other.join(", ")}`;
    return seqMoved ? "an error report moved the chain" : null;
  }
  const log = written.filter((p) => ERROR_LOG_DOC.test(p));
  if (log.length) return `wrote the error log without a 5xx: ${log.join(", ")}`;
  if (kind === "read") return written.length ? `read-only but wrote ${written.join(", ")}` : null;
  // 2026-11-09: Logs' resolve writes failure_log/ only (the caller took those out of `written`), and moves no chain
  if (kind === "failurelog") return written.length ? `Logs' resolve may write failure_log/ only, but wrote ${written.join(", ")}` : seqMoved ? "Logs' resolve moved the chain" : null;
  if (kind === "view") {
    const other = business.filter((p) => !VIEW.test(p));
    return other.length ? `view-only but wrote ${other.join(", ")}` : null;
  }
  if (kind === "file") {
    if (!isFile) return "a file route answered JSON";
    if (!seqMoved || lastType !== "data.export") return `a file went out without its data.export entry (${lastType ?? "none"})`;
    return null;
  }
  // "entry": any business write carries an entry from this request
  return business.length && !seqMoved ? `wrote ${business.join(", ")} without a chain entry` : null;
}

test("the access matrix: every route × every kind of person answers as the table says, and every write carries a chain entry", async () => {
  const wrong = [];
  const seen = {};
  const kinds = {};
  let entries = 0;
  let errorLogCells = 0;
  let failureLogCells = 0;
  for (const [method, path, params, want, body, url = "/api/x", note] of TABLE) {
    const mod = await route(path);
    const cells = expected(want);
    const kind = kindOf(rowKey(method, path, note));
    kinds[kind] = (kinds[kind] ?? 0) + 1;
    for (let i = 0; i < WHO.length; i++) {
      const env = fresh();
      const [who, email] = WHO[i];
      const since = seqOf(env);
      // round 10 (F3): what the route left for after its answer (the error log's write) counts as the cell's own
      const m = await meter(env, async () => {
        const out = await fx.call(mod, method, { email, params, body: method === "GET" ? undefined : (body ?? {}), path: url }, env);
        await env.runAfter();
        return out;
      });
      const r = m.result;
      seen[r.status] = (seen[r.status] ?? 0) + 1;
      const got =
        r.status >= 500 ? `a ${r.status}` : r.status === 401 || r.status === 403 ? String(r.status) : r.status === 404 && cells[i] === "404" ? "404" : "ok";
      const label = `${rowKey(method, path, note)} as ${who}`;
      if (got !== cells[i]) wrong.push(`${label}: expected ${cells[i]}, got ${r.status} ${r.text.slice(0, 120)}`);
      // round 6: the writes and the chain
      const seqMoved = seqOf(env) > since;
      if (seqMoved) entries += seqOf(env) - since;
      if (m.written.some((p) => ERROR_LOG_DOC.test(p))) errorLogCells += 1;
      // 2026-11-09: the owner's failure log: a refused cell's one "auth" entry (a reason code, no words; an address only
      // for someone with a role), a denied sign-in, an error report, Logs' resolve; no other answer writes it
      const failures = m.written.filter((p) => FAILURE_LOG_DOC.test(p));
      if (failures.length) {
        failureLogCells += 1;
        const docs = env.db.list("failure_log");
        if (r.status === 403) {
          for (const d of docs) {
            if (d.area !== "auth" || d.code === "other" || d.message !== "") wrong.push(`${label}: a refusal's failure-log entry is ${d.area}/${d.code} "${d.message}"`);
            if (d.email && d.role === "none") wrong.push(`${label}: kept the address of someone without access`);
          }
        } else if (!(kind === "failurelog" || LOGS_A_FAILURE.has(rowKey(method, path, note)))) {
          wrong.push(`${label}: answered ${r.status} and wrote the failure log: ${failures.join(", ")}`);
        }
        if (docs.some((d) => d.email === "operator@example.com")) wrong.push(`${label}: the failure log kept the operator's address`);
      }
      const problem =
        r.status < 500
          ? writeProblem(kind, r.status, m.written.filter((p) => !p.startsWith("audit_chain/") && p !== HEAD_DOC && !FAILURE_LOG_DOC.test(p)), seqMoved, r.json === null, chain(env).at(-1)?.type)
          : null;
      if (problem) wrong.push(`${label} (${kind}): ${problem}`);
      if (seqMoved) {
        // every entry of this request names this person (the sign-in of an outsider is theirs too)
        for (const e of chain(env).filter((e) => e.seq > since)) if (e.actor.email !== email && e.actor.kind === "user") wrong.push(`${label}: entry ${e.seq} (${e.type}) names ${e.actor.email}`);
      }
    }
  }
  assert.deepEqual(wrong, [], `\n${wrong.join("\n")}`);
  // Both kinds of answer occur in quantity (a matrix of all-403 or all-200 would pass a loose table), and the chain
  // moved for the writes and files that got through.
  assert.ok(seen[200] > 200 && seen[403] > 400, JSON.stringify(seen));
  assert.ok(entries >= 30, `${entries} chain entries across the matrix (the sign-ins, the claims, the labels, the archives, the deletes that got through)`);
  // round 10 (F3): every report that got through was written (the 13 people with a role), so the class isn't empty
  assert.equal(errorLogCells, 13, `${errorLogCells} cells wrote error_log/`);
  // 2026-11-09: every 403 cell wrote its auth entry, and the denied sign-ins and the reports theirs
  assert.ok(failureLogCells >= seen[403], `${failureLogCells} cells wrote failure_log/ (${seen[403]} refusals)`);
  console.log(`access matrix: ${TABLE.length} rows × ${WHO.length} people = ${TABLE.length * WHO.length} cells; statuses ${JSON.stringify(seen)}; routes by kind ${JSON.stringify(kinds)}; chain entries ${entries}`);
});

test("every classified route is in the table (no stale READ_ONLY / VIEW_ONLY / FILE / ERROR_LOG_ONLY keys), and the kinds don't overlap", () => {
  const keys = new Set(TABLE.map(([m, p, , , , , note]) => rowKey(m, p, note)));
  for (const set of [READ_ONLY, VIEW_ONLY, FILE, ERROR_LOG_ONLY, FAILURE_LOG_ONLY, LOGS_A_FAILURE]) for (const k of set) assert.ok(keys.has(k), `${k} is classified but not in the table`);
  for (const k of FAILURE_LOG_ONLY) assert.ok(!READ_ONLY.has(k) && !VIEW_ONLY.has(k) && !FILE.has(k) && !ERROR_LOG_ONLY.has(k), k);
  for (const k of READ_ONLY) assert.ok(!VIEW_ONLY.has(k) && !FILE.has(k) && !ERROR_LOG_ONLY.has(k), k);
  for (const k of VIEW_ONLY) assert.ok(!FILE.has(k) && !ERROR_LOG_ONLY.has(k), k);
  for (const k of FILE) assert.ok(!ERROR_LOG_ONLY.has(k), k);
  assert.equal(keys.size, TABLE.length, "every row has its own key (method, path, note)");
});

test("the matrix covers every route and every method it exports (a new route can't skip the check)", async () => {
  const root = fileURLToPath(API);
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name === "route.ts") found.push(relative(root, dir).split("\\").join("/"));
    }
  };
  walk(root);
  const covered = new Set(TABLE.map(([m, p]) => `${m} ${p}`));
  const missing = [];
  for (const path of found) {
    const mod = await route(path);
    for (const m of ["GET", "POST", "PATCH", "PUT", "DELETE"]) if (typeof mod[m] === "function" && !covered.has(`${m} ${path}`)) missing.push(`${m} ${path}`);
  }
  assert.deepEqual(missing, [], `add these to the access matrix: ${missing.join(", ")}`);
  assert.equal(COLS.length, 16);
});
