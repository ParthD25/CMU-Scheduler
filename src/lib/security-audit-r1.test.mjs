// node --test src/lib/security-audit-r1.test.mjs — 2026-11-02: regression tests for the security audit's R1 findings
// (.security-audit/FINDINGS.md). SEC-004's route test is in advisor-routes.test.mjs, SEC-010's in deploy-env.test.mjs.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const N = await import("./archive-naming.ts");
const S = await import("./secrets.ts");
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("SEC-001: a name with a path separator is never filed, and a zip entry can't climb out of its folder", () => {
  for (const bad of ["../../x.xlsx", "a/b.xlsx", "a\\b.xlsx", "x\u0000.xlsx", "x\n.csv"]) assert.ok(N.UNSAFE_NAME_RE.test(bad), bad);
  for (const ok of ["BIDA schedule (Run #3 v5).xlsx", "Fall 2026 – MISM.csv", "a..b.pdf"]) assert.ok(!N.UNSAFE_NAME_RE.test(ok), ok);
  for (const raw of ["../../evil.xlsx", "..\\..\\evil.xlsx", "/etc/passwd.csv", "..", "a/../../b.xlsx"]) {
    const part = N.zipPart(raw);
    assert.ok(!part.includes("/") && !part.includes("\\") && !part.startsWith("."), `${raw} -> ${part}`);
  }
  assert.equal(N.zipPart("BIDA schedule (Run #3 v5).xlsx"), "BIDA schedule (Run #3 v5).xlsx", "ordinary names are unchanged");
  assert.equal(N.zipPart("BS/MS", "All programs"), "BS-MS", "a program code with / still files, cleaned");
  const archive = read("./archive.ts");
  // Codex review (2026-11-03): the stored program stays as written ("BS/MS"), since advisor lookups and dedupe use it;
  // only the paths made from it are cleaned
  // round 9 (review of PR 170): cut at 40 before a character, never inside one (choices.ts cutWhole), as given otherwise
  assert.match(archive, /const program = cutWhole\(String\(body\.program \|\| ""\)\.trim\(\), 40\) \|\| ALL_PROGRAMS;/, "the program is kept as given");
  assert.match(archive, /zipPart\(file\.program, "All programs"\)\}\/\$\{zipPart\(file\.filename\)\}/, "zipPath cleans every part");
  assert.match(archive, /safePart\(program\)\}\/\$\{id\}\/\$\{safePart\(filename\)\}/, "and so does the storage path");
});

test("SEC-001 review: names that clean to the same entry each keep their own place in the zip", async () => {
  const X = await import("./xlsx.ts");
  assert.deepEqual(X.uniqueEntryNames(["2026/BIDA/a-b.xlsx", "2026/BIDA/a-b.xlsx", "2026/BIDA/A-B.xlsx", "2026/BIDA/notes"]), [
    "2026/BIDA/a-b.xlsx",
    "2026/BIDA/a-b (2).xlsx",
    "2026/BIDA/A-B (3).xlsx",
    "2026/BIDA/notes",
  ]);
});

test("SEC-002: downloads take their type from the extension and send a header any file name fits", () => {
  assert.equal(N.contentTypeFor("a.xlsx"), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.equal(N.contentTypeFor("a.CSV"), "text/csv; charset=utf-8");
  assert.equal(N.contentTypeFor("evil.html.pdf"), "application/pdf");
  assert.equal(N.contentTypeFor("evil.html"), "application/octet-stream", "never text/html");
  for (const name of ["Cohort \u201cA\u201d \u2014 \u5b66\u751f.xlsx", 'q"uote\\back.csv', "plain.xlsx"]) {
    const h = N.attachmentHeader(name);
    assert.doesNotThrow(() => new Headers({ "content-disposition": h }), name);
    const m = /^attachment; filename="([^"]*)"; filename\*=UTF-8''(\S+)$/.exec(h);
    assert.ok(m, h);
    assert.match(m[1], /^[\x20-\x7e]*$/, "the fallback is printable ASCII");
    assert.ok(!m[1].includes("\\"), "no backslash in the fallback");
    assert.equal(decodeURIComponent(m[2]), N.zipPart(name), "filename* carries the exact name");
  }
  for (const p of ["../app/api/files/[id]/route.ts", "../app/api/advisor/terms/[termId]/files/[program]/route.ts"]) {
    const src = read(p);
    assert.match(src, /attachmentHeader\(file\.filename\)/, p);
    assert.doesNotMatch(src, /filename="\$\{file\.filename/, p);
  }
  assert.match(read("../app/api/files/[id]/route.ts"), /"content-type": contentTypeFor\(file\.filename\)/);
});

test("SEC-003: file list, download and zip re-read the membership row, not the 30-second memo", () => {
  assert.match(read("./workspaces.ts"), /export async function assertCurrentMember[\s\S]*?memberRole\(workspaceId, user\.email\)/);
  assert.match(read("../app/api/files/[id]/route.ts"), /workspaceId: await assertCurrentMember\(user, workspaceId\)/);
  assert.match(read("../app/api/files/zip/route.ts"), /await assertCurrentMember\(user, workspaceId\)/);
  assert.match(read("../app/api/files/route.ts"), /await assertCurrentMember\(user, workspaceId\)/);
  assert.match(read("../app/api/files/route.ts"), /if \(list\.length === 1\) return assertCurrentMember\(user, list\[0\]\.id\)/, "the POST fallback too");
  assert.match(read("../app/api/settings/program-recipients/route.ts"), /if \(workspaceId\) await assertCurrentMember\(user, workspaceId\)/, "and the To/CC list");
});

test("SEC-005: a sealed value opens only with its full 16-byte tag; a truncated real tag is refused", () => {
  const key = randomBytes(32);
  const sealed = S.seal("sk-ant-test-value", key);
  assert.equal(S.open(sealed, key), "sk-ant-test-value");
  const short = { ...sealed, tag: Buffer.from(sealed.tag, "base64").subarray(0, 4).toString("base64") };
  assert.equal(S.open(short, key), null, "4 bytes of the real tag must not open it");
  assert.equal(S.open({ ...sealed, tag: Buffer.alloc(16).toString("base64") }, key), null);
});

test("SEC-006, SEC-008: the project workflow never runs on pull_request_target; no X-Powered-By header", () => {
  const wf = read("../../.github/workflows/add-to-project.yml");
  assert.doesNotMatch(wf.replace(/#.*$/gm, ""), /pull_request_target/);
  assert.match(wf, /^\s+pull_request:\s*$/m);
  assert.match(read("../../next.config.ts"), /poweredByHeader: false/);
});

test("Codex review (2026-11-03): a section matches 'Tuesday evening' only when its Tuesday meeting is in the evening", async () => {
  const S2 = await import("./assistant-scope.ts");
  const split = { key: "95-999 A", course: "95-999", meetings: [{ days: "T", start: 540, end: 620 }, { days: "R", start: 1080, end: 1160 }] };
  const eve = { key: "95-999 B", course: "95-999", meetings: [{ days: "T", start: 1080, end: 1160 }] };
  const tueEvening = S2.whenSaid("move her to the tuesday evening section").find((w) => w.days && w.part);
  assert.ok(tueEvening, "whenSaid reads the day and the part of day");
  assert.deepEqual(S2.sectionsMeeting([split, eve], tueEvening).map((s) => s.key), ["95-999 B"], "Tuesday 9:00 + Thursday 18:00 is not Tuesday evening");
  const tuesday = S2.whenSaid("move her to the tuesday section").find((w) => w.days);
  assert.deepEqual(S2.sectionsMeeting([split, eve], tuesday).map((s) => s.key), ["95-999 A", "95-999 B"], "a day alone still matches both");
});
