// node --test src/lib/operator-docs.test.mjs — round 10 stream O (O6): the docs say what the platform operator is and
// isn't, that the client approves it in writing first (FERPA), that the error log keeps no personal data, what a Vercel
// token can do, and how to remove it all at handoff. Doc pins (whitespace folded), like the other doc checks here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const doc = (name) => readFileSync(new URL(`../../docs/${name}`, import.meta.url), "utf8").replace(/\s+/g, " ");
const SECURITY = doc("SECURITY.md");
const DEPLOYMENT = doc("DEPLOYMENT.md");
const HANDOFF = doc("HANDOFF.md");
const CONTRACT = doc("API_CONTRACT.md");
const GUIDE = doc("CLIENT_GUIDE.md");

test("SECURITY: the operator's row in the roles table, its own section, the FERPA approval, D4 amended, the new chain types", () => {
  assert.match(SECURITY, /\| platform operator \(round 10\) \| one personal Google account named only in the server setting `PLATFORM_OPERATOR_EMAIL`/);
  assert.match(SECURITY, /## The platform operator and the Monitor \(round 10\)/);
  assert.match(SECURITY, /never the App owner's own \(no handover, no choosing co-owners\)/);
  assert.match(SECURITY, /\*\*FERPA\.\*\* A personal Google account that is a super admin of every workspace can read student data/);
  assert.match(SECURITY, /The client must approve it in writing before `PLATFORM_OPERATOR_EMAIL` is set on the production project/);
  assert.match(SECURITY, /\*\*Decision D4, amended\.\*\*/);
  assert.match(SECURITY, /\*\*A Vercel token can't be made read-only\*\*/);
  assert.match(SECURITY, /\| `operator\.\*` \(round 10\) \|/);
  assert.match(SECURITY, /\| `monitor\.viewed` \(round 10\) \|/);
  assert.match(SECURITY, /Round 10: written approval before `PLATFORM_OPERATOR_EMAIL` is set in production/);
});

test("SECURITY: No PII in logs covers the error log and the Monitor's runtime log", () => {
  assert.match(SECURITY, /\*\*No PII in logs\.\*\*.*The error log \(round 10, `error_log\/`, read on the Monitor\).*never a request body, a query string, an address or student data\./);
  assert.match(SECURITY, /The Monitor's Vercel panel counts runtime log lines and keeps their level, status and route pattern, never a line's message\./);
});

test("DEPLOYMENT and HANDOFF: the optional settings, the owner's steps, the token risk, and removing it all at handoff", () => {
  for (const name of ["PLATFORM_OPERATOR_EMAIL", "PLATFORM_OPERATOR_UID", "PLATFORM_OPERATOR_GOOGLE_SUB", "MONITOR_ALLOWED_IPS", "MONITOR_GCP_SERVICE_ACCOUNT", "MONITOR_VERCEL_TOKEN", "ASK_DAILY_BUDGET_USD", "NEXT_PUBLIC_WEB_ANALYTICS"]) {
    assert.ok(DEPLOYMENT.includes(`| \`${name}\``) || DEPLOYMENT.includes(`\`${name}\`,`), `DEPLOYMENT lists ${name}`);
  }
  assert.match(DEPLOYMENT, /\*\*The Vercel token risk\.\*\* A Vercel token can't be made read-only/);
  assert.match(DEPLOYMENT, /Monitoring Viewer\*\* \(`roles\/monitoring\.viewer`\) and \*\*Logging Viewer\*\* \(`roles\/logging\.viewer`\)/);
  assert.match(DEPLOYMENT, /\*\*The platform operator, step by step \(the App owner\)\.\*\* \(1\) Get the client's written approval/);
  assert.match(HANDOFF, /## The platform operator \(round 10\)/);
  assert.match(HANDOFF, /approved by ______ on ______/);
  assert.match(HANDOFF, /then delete the `system\/operator` document in the Firestore console/);
  assert.match(HANDOFF, /revoke `MONITOR_VERCEL_TOKEN` in Vercel/);
  assert.match(HANDOFF, /delete the `scheduler-monitor` service account/);
});

test("API_CONTRACT and CLIENT_GUIDE: the Monitor routes, the one-step super admin, the disclosure", () => {
  for (const r of ["summary", "events", "errors", "platform"]) assert.match(CONTRACT, new RegExp(`\\| \`GET /api/monitor/${r}\` \\(round 10, O3\\) \\| the platform operator only`));
  assert.match(CONTRACT, /### The platform operator's Monitor \(round 10, O3\)/);
  assert.match(CONTRACT, /confirm\?: boolean, \/\/ round 10 \(O1\): required to add a super admin/);
  assert.match(CONTRACT, /operatorConfigured\?: boolean \} \/\/ round 10 \(O2\)/);
  assert.match(GUIDE, /\*\*Adding a super admin\*\* \(round 10;/);
  assert.match(GUIDE, /"A platform operator is configured \(server setting\)\."/);
});

// Round 2 docs review (2026-10-31): the SectionRow schema still described the round 9 pool and "display only" room
// seats, DEPLOYMENT named the old Upload → Convert button, and the ask_budget entry called the settle one write.
test("round 2: SectionRow pools by moment against room seats, Convert only, the settle is 1 read + 1 write", () => {
  assert.match(CONTRACT, /shared_with: string, \/\/ round 2: the load with, and the names of, the \/\/ sections in its normalized room at its tightest overlapping moment/);
  assert.match(CONTRACT, /shared_max: number \| null, \/\/ round 2: that moment's limit, the room's seats when known, else the \/\/ sum of the maxes \(default; office to confirm\)/);
  assert.match(CONTRACT, /room_capacity: number \| null, \/\/ the room's seats \("Room seats"\), the ceiling of the room's pools/);
  assert.doesNotMatch(CONTRACT, /the room's seats, display only \("Room seats"\)|the pool's limit \(the sum of the room's maxes\)/);
  assert.match(CONTRACT, /one transaction \(1 read \+ 1 write\) after it settles that reservation id to the answer's usage, never above what it holds;/);
  assert.doesNotMatch(CONTRACT, /one write after it settles/);
  assert.match(DEPLOYMENT, /that year's four school workbooks on Upload → \*\*Convert only\*\*, then \*\*Store this year's schedule\*\*/);
  assert.doesNotMatch(DEPLOYMENT, /Upload → \*\*Convert\*\*,/);
});
