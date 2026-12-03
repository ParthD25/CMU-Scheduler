// node --test src/lib/round9-contracts.test.mjs — round 9 (F3): the shared contracts the streams build on, with no
// behaviour of their own yet. A saved term merges into the tab's list in place (its head run kept); the owner-only
// powers are the App owner's or a co-owner's; a write can ask for keepalive (an autosave as the page is hidden); the
// client wrappers call the routes the plan names; every new type field is optional, so older answers still read.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { mergeTermInto } = await import("./term-merge.ts");
const { requestInit } = await import("./api.ts");

const src = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

const term = (id, extra = {}) => ({
  id,
  name: `Fall ${id}`,
  year: 2026,
  season: "Fall",
  status: "open",
  workspaceId: "w1",
  dataMode: "test",
  programsInScope: [],
  programs: [],
  createdBy: "a@school.edu",
  createdAt: "2026-10-01T00:00:00.000Z",
  headRunId: "r1",
  latestDatasetId: null,
  runCounter: 1,
  settingsDefaults: {},
  savedMappings: [],
  deletedBy: null,
  deletedAt: null,
  ...extra,
});

test("mergeTerm: the saved term replaces its entry in place, keeping the head run; anything else is left as it is", () => {
  const headRun = { id: "r1", number: 1 };
  const list = [{ ...term("t1"), headRun }, { ...term("t2"), headRun: null }];
  const saved = term("t1", { unitTargets: { BIDA: 36 }, settingsDefaults: { seed: 9 } });
  const out = mergeTermInto(list, saved);
  assert.notEqual(out, list, "a new array, so the tab re-renders");
  assert.equal(out.length, 2);
  assert.deepEqual(out[0].unitTargets, { BIDA: 36 });
  assert.deepEqual(out[0].settingsDefaults, { seed: 9 });
  assert.equal(out[0].headRun, headRun, "the PATCH answer carries no head run; the one held stays");
  assert.equal(out[1], list[1], "the other term is the same object");
  assert.deepEqual(list[0].settingsDefaults, {}, "the old list is not changed");
  // an answer that does carry a head run doesn't replace the one the tab loaded with the run data
  assert.equal(mergeTermInto(list, { ...saved, headRun: null })[0].headRun, headRun);
  assert.equal(mergeTermInto(list, term("t9")), list, "a term this tab doesn't list: the same array");
  assert.equal(mergeTermInto(null, saved), null, "terms not loaded yet");
});

test("personal policy fields never enter the shared term cache", () => {
  const data = term("t1", { exemptRules: { "BIDA|95-703;95-891": "whole" }, approvedExemptionRules: { "BIDA|95-703;95-891": { rule: "first_only", proposalId: "a".repeat(64) } } });
  const [merged] = mergeTermInto([{ ...data, headRun: null }], data);
  assert.equal(merged.exemptRules, undefined);
  assert.equal(merged.approvedExemptionRules, undefined);
});

test("AppProvider exposes coOwner, ownerPowers (owner or co-owner) and mergeTerm; a lite check follows a co-owner change", () => {
  const p = src("../components/AppProvider.tsx");
  assert.match(p, /coOwner: gate\.me\.coOwner === true,/);
  // round 10 (F2): and the platform operator
  assert.match(p, /ownerPowers: gate\.me\.owner === true \|\| gate\.me\.coOwner === true \|\| gate\.me\.operator === true,/);
  assert.match(p, /const mergeTerm = useCallback\(\(next: Pick<Term, "id"> & Partial<Term>\) => setTerms\(\(ts\) => mergeTermInto\(ts, next\)\), \[\]\);/);
  assert.match(p, /\(g\.me\.coOwner === true\) !== coOwner \|\|/, "the lite answer's flag is compared like owner");
  assert.match(p, /me: \{ \.\.\.g\.me, role, canEdit, canDownload, owner, coOwner, operator, ownerTransfer, clientIp \}/);
  for (const k of ["coOwner: boolean;", "ownerPowers: boolean;", 'mergeTerm: (term: Pick<Term, "id"> & Partial<Term>) => void;']) assert.ok(p.includes(k), k);
  // round 9 stream A: the shell reads them (the co-owner label, the integrity banner for owner powers); handing the
  // app over stays `owner` only (the Ownership banner keeps gating on `owner`)
  const shell = src("../components/AppShell.tsx");
  assert.match(shell, /\{ownerPowers && <IntegrityBanner \/>/);
  assert.match(shell, /\{ownerTransfer && owner && \(/);
});

test("a write may ask for keepalive; nothing else changes in what fetch is given", () => {
  const plain = requestInit("PATCH", "tok", { seed: 9 });
  assert.deepEqual(plain, {
    method: "PATCH",
    headers: { authorization: "Bearer tok", "content-type": "application/json" },
    body: '{"seed":9}',
    cache: "no-store",
  });
  assert.ok(!("keepalive" in plain), "no keepalive unless asked");
  assert.equal(requestInit("PATCH", "tok", { seed: 9 }, { keepalive: true }).keepalive, true);
  assert.ok(!("keepalive" in requestInit("PATCH", "tok", {}, { keepalive: false })));
  const get = requestInit("GET", "tok");
  assert.deepEqual(get.headers, { authorization: "Bearer tok" }, "no content type without a body");
  assert.equal(get.body, undefined);
});

test("the client wrappers call the routes the plan names, typed, with keepalive on the autosave writes", () => {
  const a = src("./api.ts");
  assert.match(a, /export const patchTerm = \(t: string, body: T\.PatchTermBody, opts\?: RequestOptions\) => request<\{ term: T\.Term \}>\("PATCH", term\(t\), body, opts\);/);
  assert.match(a, /export const restoreTerm = \(t: string\) => request<\{ term: T\.Term \}>\("POST", `\$\{term\(t\)\}\/restore`, \{\}\);/);
  assert.match(a, /export const getRoomCaps = \(t: string\) => request<T\.RoomCapsAnswer>\("GET", `\$\{term\(t\)\}\/rooms`\);/);
  assert.match(a, /request<T\.RoomCapsAnswer>\("PATCH", `\$\{term\(t\)\}\/rooms`, body, opts\)/);
  assert.match(a, /export const setCoOwner = \(body: T\.CoOwnerBody\) => request<T\.AccessList>\("POST", "\/api\/owner\/co-owners", body\);/);
  assert.match(a, /\("PATCH", "\/api\/settings\/program-recipients", body, opts\)/);
  assert.match(a, /fetch\(path, requestInit\(method, token, body, opts\)\)/, "every call goes through requestInit");
});

test("the new contract fields are all optional, so answers and documents from before round 9 still read", () => {
  const t = src("./types.ts");
  for (const field of [
    "maxEnrollment?: number;",
    "coOwner?: boolean;",
    "unitTargets?: Record<string, number>;",
    "programRecipients?: Record<string, ProgramRecipients>;",
    'previousStatus?: Exclude<TermStatus, "deleted">;',
    "section?: string; // section_roster.xlsx only",
    "count?: number;",
    "confirmed?: boolean;",
  ]) {
    assert.ok(t.includes(field), field);
  }
  assert.match(t, /\| \{ action: "update"; email: string; role\?: Role; name\?: string; download\?: boolean; confirm\?: boolean \}/);
  assert.match(t, /\| \{ action: "remove"; email: string; confirm\?: boolean \}/);
  assert.match(t, /export type CoOwnerLogAction = "co_owner_added" \| "co_owner_removed";/);
  for (const a of ["advisor_edit", "advisor_revert", "advisor_ask_change"]) assert.match(t, new RegExp(`\\| "${a}"`), a);
  assert.match(t, /export interface RoomCap \{\n(?:.*\n)*?  key: string;\n(?:.*\n)*?  room: string;\n  seats: number;\n  updatedBy: string;\n  updatedAt: string;\n\}/);
  // the Access log names every new action in words (no raw action id on screen): through event-words.ts since round 9
  // stream D (QA A1), so the page keeps no second copy of the words
  const access = src("../app/(app)/access/shared.tsx"); // round 10 (F6): the Action words moved out of page.tsx
  const words = src("./event-words.ts");
  for (const a of ["advisor_edit", "advisor_revert", "advisor_ask_change", "co_owner_added", "co_owner_removed"]) assert.match(words, new RegExp(`  ${a}: "`), a);
  assert.match(access, /return accessWords\(l\.action\);/);
});
