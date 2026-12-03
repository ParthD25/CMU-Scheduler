// node --test src/lib/export-rosters.test.mjs — round 9: per-section rosters for professors on the Export page. One
// section's roster (the picked section) is filed under Files › All programs with its section in the name; the zip of
// every section's roster is downloaded, recorded and not filed. Source pins for the page, pure checks for the names.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { ALL_PROGRAMS, exportArchiveKind, folderForExport, archiveFilename } = await import("./archive-naming.ts");
const { auditFilesForTest } = await import("./store.ts");

const page = readFileSync(new URL("../app/(app)/exports/page.tsx", import.meta.url), "utf8");
const autoArchive = readFileSync(new URL("./auto-archive.ts", import.meta.url), "utf8");

test("roster files go under All programs; one section's roster names its section in the filed copy", () => {
  assert.equal(folderForExport("section_roster.xlsx"), ALL_PROGRAMS);
  assert.equal(folderForExport("section_rosters.zip"), ALL_PROGRAMS);
  assert.equal(exportArchiveKind("section_roster.xlsx", "95-703 A"), "section_roster-95-703-A");
  assert.equal(exportArchiveKind("section_roster.xlsx"), "section_roster");
  assert.equal(exportArchiveKind("schedule.xlsx", "95-703 A"), "schedule", "only a roster takes a section");
  const name = archiveFilename({ termName: "Fall 2027", program: ALL_PROGRAMS, kind: exportArchiveKind("section_roster.xlsx", "95-703 A"), dataMode: "test", at: new Date(Date.UTC(2026, 9, 26, 16)) });
  assert.match(name, /^TEST_Fall-2027-All-programs-section_roster-95-703-A-20261026-\d{6}\.xlsx$/);
  assert.match(autoArchive, /kind: exportArchiveKind\(opts\.file, opts\.section\),/);
  for (const f of ["section_roster.xlsx", "section_rosters.zip"]) assert.ok(auditFilesForTest().includes(f), f);
});

test("the Export page: Download roster for the picked section, All sections (zip), the zip not filed", () => {
  assert.match(page, /const getRoster = \(key: string\) => act\("section_roster\.xlsx", async \(\) => `Downloaded \$\{await download\("section_roster\.xlsx", false, key\)\}\.`\);/);
  assert.match(page, /onClick=\{\(\) => getRoster\(selKey\)\}/);
  assert.match(page, /"Download roster \(Excel\)"/);
  assert.match(page, /"All sections \(zip\)"/);
  assert.match(page, /const r = await api\.engine\("export", \{ \.\.\.src\.state, file, run: src\.meta, \.\.\.\(section \? \{ section \} : \{\}\) \}\);/);
  assert.match(page, /if \(file !== "section_rosters\.zip"\)\s+void import\("@\/lib\/auto-archive"\)/);
  assert.match(page, /\.\.\.\(section \? \{ section \} : \{\}\),\s+\}\)\.catch/);
  // both inside the download gate, like every other file on the page
  const roster = page.indexOf('"Download roster (Excel)"');
  assert.ok(page.lastIndexOf("<IfCanDownload>", roster) > page.lastIndexOf("</IfCanDownload>", roster));
  const zip = page.indexOf('"All sections (zip)"');
  assert.ok(page.lastIndexOf("<IfCanDownload>", zip) > page.lastIndexOf("</IfCanDownload>", zip));
});
