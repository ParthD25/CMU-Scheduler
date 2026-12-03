// node --test src/lib/advisor-view-labels.test.mjs — round 9 wave 2, the advisor's term page: the schedule's search by
// Andrew ID or name (QA A11), the one line when downloads are off (QA A10), and the production label rule (run and
// version numbers behind Details, "Draft" said once by the download, notes in words). Synthetic students only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const S = await import("./advisor-scope.ts");
const page = readFileSync(new URL("../app/advisor/[termId]/page.tsx", import.meta.url), "utf8");

const st = (andrewId, name) => ({ andrewId, program: "P", name });

test("matchesStudent: by Andrew ID or name, any case, every word typed, empty finds all (QA A11)", () => {
  const a = st("x00000001", "Test Student 001");
  const b = st("x00000002", "Sample Person 002");
  const nameless = st("x00000003");
  const find = (q) => [a, b, nameless].filter((x) => S.matchesStudent(x, q)).map((x) => x.andrewId);
  assert.deepEqual(find(""), ["x00000001", "x00000002", "x00000003"]);
  assert.deepEqual(find("   "), ["x00000001", "x00000002", "x00000003"]);
  assert.deepEqual(find("x00000002"), ["x00000002"]);
  assert.deepEqual(find("X0000000"), ["x00000001", "x00000002", "x00000003"], "part of an ID, any case");
  assert.deepEqual(find("student"), ["x00000001"]);
  assert.deepEqual(find("001 test"), ["x00000001"], "the words in any order");
  assert.deepEqual(find("  sample   002 "), ["x00000002"], "extra spaces ignored");
  assert.deepEqual(find("test 002"), [], "every word must match");
  assert.deepEqual(find("x00000003"), ["x00000003"], "a student with no name is found by ID");
});

test("the schedule's search box filters the rows and says so in the title; a live jump clears it (QA A11)", () => {
  assert.match(page, /aria-label="Search the schedule by Andrew ID or name"/);
  assert.match(page, /type="search"/);
  assert.match(page, /const rows = view\.students\.filter\(\(st\) => \(!onlyBelow \|\| !below \|\| belowIds\.has\(st\.andrewId\)\) && matchesStudent\(st, q\)\);/);
  assert.match(page, /q \? `matching “\$\{q\}”` : ""/);
  assert.match(page, /`Schedule \(\$\{rows\.length\} of \$\{view\.students\.length\} students, \$\{cuts\.join\(", "\)\}\)`/);
  assert.match(page, /empty=\{scheduleEmptyText\(view\.students, q, onlyBelow && below > 0\)\}/);
  assert.match(page, /watchJump\(\(j\) => \{\s*setSearch\(""\);\s*setSelected\(j\.student\);/, "the jumped-to row is on the sheet");
});

test("the empty schedule says which filter hid the student: the search or 'Show only these' (round 9 review)", () => {
  const students = [st("x00000001", "Test Student 001"), st("x00000002", "Sample Person 002")];
  assert.equal(S.scheduleEmptyText(students, "", false), "No students in your programs this term.");
  assert.equal(S.scheduleEmptyText(students, "  ", true), "No students in your programs this term.");
  assert.equal(S.scheduleEmptyText(students, "zz-nobody", false), "No student's Andrew ID or name matches “zz-nobody”.");
  assert.equal(S.scheduleEmptyText(students, "zz-nobody", true), "No student's Andrew ID or name matches “zz-nobody”.", "no one matches at all");
  // x00000001 exists but is not below the target: the below filter hid them, not the search
  assert.equal(S.scheduleEmptyText(students, " x00000001 ", true), "No student below the unit target matches “x00000001”. Choose “Show all students” to see the rest.");
  assert.equal(S.scheduleEmptyText(students, "x00000001", false), "No student's Andrew ID or name matches “x00000001”.");
});

test("downloads off: one line where the workbook would be, not while the access can't be confirmed (QA A10)", () => {
  assert.equal(S.DOWNLOADS_OFF, "Downloads are off for your access. Ask the scheduling team if you need a file.");
  // round 10 (A10): nothing at all in the operator's read-only preview
  assert.match(page, /\{canDownload \? \(\s*<ProgramFiles termId=\{term\.id\} files=\{files\} \/>\s*\) : preview \? null : \(/);
  assert.match(page, /!accessUnconfirmed && \(\s*<p className="small muted" data-downloads-off>\s*\{DOWNLOADS_OFF\}/);
});

test("production label rule: run and version behind Details, 'Draft' once by the download, notes in words", () => {
  // the eyebrow names the programs only; the numbers are RunDetails' children
  assert.match(page, /eyebrow=\{`Advisor view · \$\{term\.programs\.join\(" \+ "\) \|\| "your programs"\}`\}/);
  assert.doesNotMatch(page, /eyebrow=\{`[^`]*Run \$\{run\.number\}/);
  assert.match(page, /<RunDetails>\s*Run \{run\.number\} · version \{run\.versionNumber\}\s*<\/RunDetails>/);
  // no DRAFT stamp in the header (FINAL stays); the one "Draft" is by the workbook's download
  assert.doesNotMatch(page, /"DRAFT"/);
  assert.match(page, /stamps=\{run\?\.status === "final" \? <Stamp tone="red">FINAL<\/Stamp> : undefined\}/);
  assert.match(page, /\{f\.final \? "Final · " : "Draft · "\}/);
  assert.equal((page.match(/"Draft · "/g) ?? []).length, 1);
  // notes and My changes say the change, not "version N" / "v5"
  assert.doesNotMatch(page, /Saved as version \$\{/);
  assert.doesNotMatch(page, /Reverted version \$\{/);
  assert.doesNotMatch(page, /render: \(r\) => `v\$\{r\.number\}`/);
  assert.match(page, /setNote\(`Saved: \$\{r\.change\.student\} /);
  assert.match(page, /onReverted\(`Reverted your change: \$\{text\(c\)\}\.`, r\)/);
  assert.match(page, /if \(!ch\) return plainWords\(c\.kind\);/, "a row with no change reads as a word, not a raw kind id");
});
