// node --test src/lib/round10-contracts.test.mjs — round 10 (F1): the shared contracts the streams build on, with no
// behaviour of their own yet. Every new type field is optional, so answers and documents from before round 10 still
// read; Add takes any staff role (the add-only role type is retired); an advisor row reads autoPublished false unless it
// says true; the client wrappers call the routes the plan names (some routes come later, with their stream).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { parseAdvisorDoc } = await import("./advisors.ts");

const src = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const types = src("./types.ts");
const api = src("./api.ts");

test("the new contract fields are all optional", () => {
  for (const field of [
    "operator?: boolean;", // Me
    "revising?: boolean;", // AdvisorTermSummary
    "finalTerm?: boolean;", // ChangeRequest
    "amendsFinal?: boolean;", // Version
    "stoppedEarly?: StoppedEarly | null;", // Run, CreateRunBody, ScheduleResult
    "versionId?: string | null;", // ArchiveFile
    "versionNumber?: number | null;",
    "fromVersionId?: string;", // RestoreRunBody
    "sectionMax?: Record<string, SectionMax>;", // Term, RoomCapsAnswer
    "copiedFrom?: { termId: string; name: string; fields: CopiedTermField[] };",
    "autoPublished?: boolean;", // AdvisorBody add
  ]) {
    assert.ok(types.includes(field), field);
  }
  assert.equal((types.match(/stoppedEarly\?: StoppedEarly \| null;/g) ?? []).length, 3, "Run, CreateRunBody and the engine's schedule result");
  assert.equal((types.match(/sectionMax\?: Record<string, SectionMax>;/g) ?? []).length, 2, "Term and the rooms answer");
  // PR 3 (2026-11-10): "balance", the step with the last seconds of the time limit to itself
  assert.match(types, /export type StoppedEarly = "place" \| "second_pass" \| "improve" \| "balance";/);
  // 2026-11-19 (build plan 8.2): Mark final's room confirm, optional like the rest
  // re-pinned 2026-11-20 (the build plan 3.6): Mark final's confirm for students in two courses of one requirement
  assert.match(types, /export type PatchRunBody = \{ label\?: string; status\?: "final"; baseVersionId\?: string; confirmOverRoom\?: OverRoomConfirm; confirmSecondAlternative\?: string\[\] \} \| \{ status: "draft" \};/);
  assert.match(types, /export type OverRoomConfirm = string\[\];/);
  assert.match(types, /\| \{ action: "permissions"; email: string; access\?: "edit" \| "read"; download\?: boolean; autoPublished\?: boolean \};/);
  // round 10 (F5): the filed workbook's versionId sits before A9's outOfDate
  assert.match(types, /files: Record<string, \{ id: string; filename: string; createdAt: string; final: boolean; versionId\?: string \| null; outOfDate\?: boolean \} \| null>;/);
  assert.match(src("./advisors.ts"), /  autoPublished\?: boolean;\n/, "AdvisorGrant");
  // the round 9 fields are still there, unchanged
  assert.match(types, /timingMs\?: number;/);
});

test("Add takes any staff role, with a confirm; the add-only role type is retired", () => {
  assert.match(types, /\| \{ action: "add"; email: string; role: StaffRole; name\?: string; download\?: boolean; confirm\?: boolean \}/);
  assert.doesNotMatch(types, /\bAccessRole\b/);
  for (const f of ["./roles.ts", "./store.ts", "../app/(app)/access/page.tsx", "../app/(app)/access/AdvisorsManager.tsx", "../app/(app)/access/shared.tsx"]) assert.doesNotMatch(src(f), /\bAccessRole\b/, f);
  // round 10 (O1): Add takes the staff roles, a super admin too (after a confirm); the add-only list is gone
  assert.doesNotMatch(src("./roles.ts"), /ACCESS_ROLES/);
  assert.match(src("./store.ts"), /if \(action === "add"\) role = oneOf\(body\.role, "role", STAFF_ROLES\);/);
});

test("the three settings actions are audit actions, each with a label on History and in the shared words", () => {
  const union = /export type AuditAction =([^;]*);/.exec(types)?.[1] ?? "";
  for (const a of ["room_capacity_changed", "term_settings_changed", "section_max_changed"]) {
    assert.match(union, new RegExp(`\\| "${a}"`), a);
    assert.match(src("./event-words.ts"), new RegExp(`  ${a}: "[A-Z][a-z ]+",`), `event-words: ${a}`);
    assert.match(src("../app/(app)/history/page.tsx"), new RegExp(`  ${a}: "[A-Z][a-z ]+",`), `History: ${a}`);
  }
});

test("the new answer types are declared", () => {
  for (const name of [
    "interface TermLog ",
    "interface TermLogVersion",
    "type TermLogRun =",
    "interface ChangeLogData ",
    "interface ChangeLogRow ",
    "interface ChangeLogUpload ",
    "interface MonitorSummary ",
    "interface MonitorEvent ",
    "interface MonitorEventList ",
    "interface MonitorPlatform ",
    "type MonitorPlatformPart =",
    "interface ErrorLogEntry ",
    "type ErrorReportBody =",
    "interface AskBudgetStatus ",
    "interface AskStats ",
    "interface AdvisorRequestsAcrossTerms ",
    "interface SectionMax ",
  ]) {
    assert.ok(types.includes(`export ${name}`), name);
  }
  // the Monitor's activity entries never carry a student or a program
  const ev = /export interface MonitorEvent \{[\s\S]*?\n\}/.exec(types)?.[0] ?? "";
  assert.ok(ev);
  assert.doesNotMatch(ev, /student|program/);
  // the error log keeps no request body, query string or address: only its own fields
  const err = /export interface ErrorLogEntry \{[\s\S]*?\n\}/.exec(types)?.[0] ?? "";
  assert.doesNotMatch(err.replace(/\/\*\*[\s\S]*?\*\//g, ""), /body|query|email|student/);
});

test("an advisor row reads autoPublished false unless it says true (rows from before round 10 included)", () => {
  const base = { role: "advisor", programs: ["BIDA"], terms: ["t1"], workspaceId: "ws1", expiresAt: "2027-01-01T00:00:00.000Z" };
  assert.equal(parseAdvisorDoc("adv@example.edu", base).autoPublished, false);
  assert.equal(parseAdvisorDoc("adv@example.edu", { ...base, autoPublished: true }).autoPublished, true);
  for (const odd of [false, "true", 1, null, {}]) assert.equal(parseAdvisorDoc("adv@example.edu", { ...base, autoPublished: odd }).autoPublished, false, String(odd));
});

test("the client wrappers call the routes the plan names, typed", () => {
  const pins = [
    // V4, V5: the term's log and the change-log data
    /export const getTermLog = \(t: string, opts: \{ before\?: string; limit\?: number \} = \{\}\) => \{[\s\S]*?return request<T\.TermLog>\("GET", `\$\{term\(t\)\}\/log\$\{qs \? `\?\$\{qs\}` : ""\}`\);/,
    /export const getChangeLog = \(t: string\) => request<T\.ChangeLogData>\("GET", `\$\{term\(t\)\}\/changelog`\);/,
    // O3: the Monitor
    /export const getMonitorSummary = \(\) => request<T\.MonitorSummary>\("GET", "\/api\/monitor\/summary"\);/,
    /return request<T\.MonitorEventList>\("GET", `\/api\/monitor\/events\$\{qs \? `\?\$\{qs\}` : ""\}`\);/,
    /export const getMonitorErrors = \(\) => request<\{ errors: T\.ErrorLogEntry\[\] \}>\("GET", "\/api\/monitor\/errors"\);/,
    /export const getMonitorPlatform = \(part: T\.MonitorPlatformPart\) => request<T\.MonitorPlatform>\("GET", `\/api\/monitor\/platform\?part=\$\{enc\(part\)\}`\);/,
    // F3: the error report (keepalive, a short limit, never throws)
    /export const sendErrorReport = \(body: T\.ErrorReportBody\) =>\n\s+request<null>\("POST", "\/api\/errors", body, \{ keepalive: true, timeoutMs: 10_000 \}\)\.then\(\n\s+\(\) => undefined,\n\s+\(\) => undefined,\n\s+\);/,
    // K4: a section's max, on the rooms route
    /export const setSectionMax = \(t: string, body: \{ section: string; max: number \| null \}, opts\?: RequestOptions\) =>\n\s+request<T\.RoomCapsAnswer>\("PATCH", `\$\{term\(t\)\}\/rooms`, body, opts\);/,
    // A4: the Advisors tab's queue
    /export const listAdvisorRequests = \(\) => request<T\.AdvisorRequestsAcrossTerms>\("GET", "\/api\/access\/advisors\/requests"\);/,
    // V3 rides on the existing routes: its body carries fromVersionId
    /export const restoreRun = \(t: string, r: string, body: T\.RestoreRunBody\) =>\n\s+request<T\.VersionData & \{ run: T\.Run \}>\("POST", `\$\{run\(t, r\)\}\/restore`, body\);/,
    /export const patchRun = \(t: string, r: string, body: T\.PatchRunBody\) => request<\{ run: T\.Run \}>\("PATCH", run\(t, r\), body\);/,
    // A10: the operator's preview on the advisor's three reads, in a header
    /export const getAdvisorHome = \(opts\?: PreviewOptions\) => request<T\.AdvisorHome>\("GET", "\/api\/advisor", undefined, preview\(opts\)\);/,
    /export const getAdvisorTerm = \(t: string, opts\?: PreviewOptions\) => request<T\.AdvisorTermView>\("GET", advisorTerm\(t\), undefined, preview\(opts\)\);/,
    /export const getAdvisorTermLive = \(t: string, q: [^\n]*, opts\?: PreviewOptions\) =>\n[\s\S]*?`\$\{advisorTerm\(t\)\}\?live=1&\$\{liveQuery\(q\)\}`,\n\s+undefined,\n\s+preview\(opts\),/,
  ];
  for (const re of pins) assert.match(api, re);
  // the preview never travels in a URL
  assert.doesNotMatch(api, /[?&]preview/);
  // F5: the upload carries the version a file was made from
  assert.match(api, /inputHash\?: string;\n(?:.*\n)*?  versionId\?: string;\n  versionNumber\?: number;\n\}\) =>\n\s+queued\(/);
});
