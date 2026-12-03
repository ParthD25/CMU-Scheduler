// node --test src/lib/archive-naming.test.mjs (archive-naming.ts imports ./types, so it loads through the resolve hook)
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import "./ts-resolve.mjs";

const {
  ALL_PROGRAMS,
  ARCHIVE_MAX_BYTES,
  SHARED_INPUTS,
  archiveFilename,
  archiveSizeError,
  exportProgramArg,
  folderForExport,
  folderForSchoolInput,
  folderForTableInput,
  isAllowedArchiveName,
  archivedFolderName,
  markLatest,
  programFilesZipName,
  suggestArchiveFolder,
  withDataModePrefix,
} = await import("./archive-naming.ts");

describe("archive naming", () => {
  test("names include term, program, kind, and an America/New_York timestamp", () => {
    const name = archiveFilename({
      termName: "Fall 2027",
      program: "BIDA",
      kind: "schedule",
      originalName: "schedule.xlsx",
      at: new Date("2026-10-18T12:00:00Z"),
    });
    assert.match(name, /^Fall-2027-BIDA-schedule-20261018-080000\.xlsx$/);
    const evening = archiveFilename({
      termName: "Fall 2027",
      program: "AIM",
      kind: "master_sheet",
      originalName: "master.xlsx",
      at: new Date("2026-10-18T00:24:08Z"),
    });
    assert.match(evening, /^Fall-2027-AIM-master_sheet-20261017-202408\.xlsx$/);
  });

  test("school-wide exports go under All programs; advisor files stay per program", () => {
    assert.equal(folderForExport("schedule.xlsx"), ALL_PROGRAMS);
    assert.equal(folderForExport("s3_rosters.xlsx"), ALL_PROGRAMS);
    assert.equal(folderForExport("advisor_BIDA.xlsx", "BIDA"), "BIDA");
    assert.equal(folderForExport("advisor_BIDA.xlsx"), "BIDA");
    assert.equal(folderForExport("cheat_sheet.xlsx", "MSPPM"), "MSPPM");
  });

  test("shared school inputs cover several programs", () => {
    assert.equal(folderForSchoolInput("master_sheet", ["BIDA", "MSPPM"]), SHARED_INPUTS);
    assert.equal(folderForSchoolInput("master_sheet", ["BIDA"]), "BIDA");
    assert.equal(folderForSchoolInput("curriculum_map", ["BIDA"]), SHARED_INPUTS);
  });

  test("a direct table upload goes under its one program, else Shared inputs (past years on file, B)", () => {
    for (const kind of ["students", "sections", "programs", "program_settings", "exemptions"]) {
      assert.equal(folderForTableInput(kind, ["BIDA"]), "BIDA", kind);
      assert.equal(folderForTableInput(kind, ["BIDA", "MAM"]), SHARED_INPUTS, kind);
      assert.equal(folderForTableInput(kind, []), SHARED_INPUTS, kind);
    }
    assert.equal(folderForTableInput("students", ["", "MAM"]), "MAM", "an empty program name does not count");
    // the same rule names the file: the folder and the kind are both in it
    const name = archiveFilename({
      termName: "Fall 2025",
      program: folderForTableInput("students", ["BIDA"]),
      kind: "students",
      originalName: "students.csv",
      at: new Date("2026-10-18T12:00:00Z"),
    });
    assert.equal(name, "Fall-2025-BIDA-students-20261018-080000.csv");
  });

  test("suggests year and program from the filename when it can", () => {
    const hit = suggestArchiveFolder({
      filename: "Fall-2027-BIDA-schedule.xlsx",
      programs: ["BIDA", "MSPPM"],
    });
    assert.equal(hit.year, 2027);
    assert.equal(hit.program, "BIDA");
    const ask = suggestArchiveFolder({ filename: "notes.pdf" });
    assert.equal(ask.year, null);
    assert.equal(ask.program, null);
  });

  test("rejects oversize and odd types", () => {
    assert.equal(isAllowedArchiveName("a.xlsx"), true);
    assert.equal(isAllowedArchiveName("a.exe"), false);
    assert.match(archiveSizeError(ARCHIVE_MAX_BYTES + 1) ?? "", /3 MB/);
    assert.equal(archiveSizeError(100), null);
  });

  test("only the newest file of each kind is Latest", () => {
    const ids = markLatest([
      { id: "old-a", year: 2027, program: "BIDA", createdAt: "2026-01-01T00:00:00Z", kind: "schedule.xlsx" },
      { id: "old-b", year: 2027, program: "BIDA", createdAt: "2026-01-01T00:00:01Z", kind: "assignments.xlsx" },
      { id: "new-a", year: 2027, program: "BIDA", createdAt: "2026-02-01T00:00:00Z", kind: "schedule.xlsx" },
      { id: "new-b", year: 2027, program: "BIDA", createdAt: "2026-02-01T00:00:01Z", kind: "assignments.xlsx" },
      { id: "upload", year: 2027, program: "BIDA", createdAt: "2026-03-01T00:00:00Z", kind: "students" },
      { id: "other", year: 2027, program: ALL_PROGRAMS, createdAt: "2026-02-01T00:00:00Z", kind: "schedule.xlsx" },
    ]);
    assert.deepEqual([...ids].sort(), ["new-a", "new-b", "other", "upload"]);
    assert.equal(archivedFolderName("archived", "Fall 2027"), "Archived · Fall 2027");
    assert.equal(archivedFolderName("deleted", "Fall 2027"), "Deleted-terms");
  });
});

describe("engine export request for auto-filing (the 12x HTTP 400 after a build)", () => {
  test("program is sent only with cheat_sheet.xlsx; advisor and school-wide files never carry it", () => {
    // The engine answers 400 "'program' is only for cheat_sheet.xlsx" for anything else.
    assert.equal(exportProgramArg("advisor_BIDA.xlsx", "BIDA"), undefined);
    assert.equal(exportProgramArg("schedule.xlsx", ALL_PROGRAMS), undefined);
    assert.equal(exportProgramArg("s3_rosters.xlsx", "BIDA"), undefined);
    assert.equal(exportProgramArg("section_capacity.xlsx"), undefined);
    assert.equal(exportProgramArg("cheat_sheet.xlsx", "MSPPM"), "MSPPM");
    assert.equal(exportProgramArg("cheat_sheet.xlsx", ALL_PROGRAMS), undefined);
    assert.equal(exportProgramArg("cheat_sheet.xlsx"), undefined);
  });

  test("section_capacity.xlsx is filed under All programs", () => {
    assert.equal(folderForExport("section_capacity.xlsx"), ALL_PROGRAMS);
  });
});

describe("FINAL files", () => {
  test("a run marked final files its outputs with a FINAL- prefix", () => {
    const at = new Date("2026-10-18T12:00:00Z");
    const draft = archiveFilename({ termName: "Fall 2027", program: "BIDA", kind: "advisor_BIDA", originalName: "x.xlsx", at });
    const fin = archiveFilename({ termName: "Fall 2027", program: "BIDA", kind: "advisor_BIDA", originalName: "x.xlsx", at, final: true });
    assert.equal(fin, `FINAL-${draft}`);
    assert.match(fin, /^FINAL-Fall-2027-BIDA-advisor_BIDA-20261018-080000\.xlsx$/);
  });
});

describe("data-mode prefixes on file names (round 8, QA F10 to F13)", () => {
  const at = new Date("2026-10-18T12:00:00Z");
  const base = { termName: "Fall 2027", program: "BIDA", kind: "advisor_BIDA", originalName: "x.xlsx", at };
  test("filed copies from a test or demo term are prefixed once; real data is not", () => {
    assert.equal(archiveFilename({ ...base, dataMode: "test" }), "TEST_Fall-2027-BIDA-advisor_BIDA-20261018-080000.xlsx");
    assert.equal(archiveFilename({ ...base, dataMode: "test", final: true }), "TEST_FINAL-Fall-2027-BIDA-advisor_BIDA-20261018-080000.xlsx");
    assert.equal(archiveFilename({ ...base, dataMode: "synthetic" }), "DEMO_Fall-2027-BIDA-advisor_BIDA-20261018-080000.xlsx");
    assert.equal(archiveFilename({ ...base, dataMode: "real" }), "Fall-2027-BIDA-advisor_BIDA-20261018-080000.xlsx");
    assert.equal(archiveFilename({ ...base, dataMode: "anonymized" }), archiveFilename(base));
  });
  test("one rule names the zip of program files for the Export page and the email panel", () => {
    assert.equal(programFilesZipName({ dataMode: "test" }, true, 3), "TEST_program_files_FINAL_run3.zip");
    assert.equal(programFilesZipName({ dataMode: "test" }, false, 3), "TEST_program_files_DRAFT_run3.zip");
    assert.equal(programFilesZipName({ dataMode: "synthetic" }, false, 1), "DEMO_program_files_DRAFT_run1.zip");
    assert.equal(programFilesZipName({ dataMode: "real" }, true, 12), "program_files_FINAL_run12.zip");
  });
  test("withDataModePrefix never doubles a prefix the engine already put there", () => {
    assert.equal(withDataModePrefix("advisor_BIDA.xlsx", "test"), "TEST_advisor_BIDA.xlsx");
    assert.equal(withDataModePrefix("TEST_advisor_BIDA.xlsx", "test"), "TEST_advisor_BIDA.xlsx");
    assert.equal(withDataModePrefix("advisor_BIDA.xlsx", "synthetic"), "DEMO_advisor_BIDA.xlsx");
    assert.equal(withDataModePrefix("advisor_BIDA.xlsx", "real"), "advisor_BIDA.xlsx");
    assert.equal(withDataModePrefix("advisor_BIDA.xlsx", undefined), "advisor_BIDA.xlsx");
  });
});

test("archiveInputKey: the same export inputs give the same key, any change gives another (P0-1 d)", async () => {
  const { archiveInputKey } = await import("./archive-naming.ts");
  const base = {
    datasetId: "abc",
    dataset: { v: 1 },
    assignments: [["x00000001", "95-703", "95-703 A", false]],
    unplaced: [],
    settings: { seed: 7 },
    programs: ["BIDA", "MISM"],
    file: "advisor_BIDA.xlsx",
    program: "BIDA",
    runStatus: "draft",
    practice: false,
    termName: "Fall 2027",
    versionId: "v1",
  };
  assert.equal(archiveInputKey(base), archiveInputKey({ ...base, programs: ["MISM", "BIDA"] }));
  // round 10 review: the version is in it (the file is stamped and named for it); the same version is the same key
  assert.notEqual(archiveInputKey(base), archiveInputKey({ ...base, versionId: "v2" }), "another version is filed anew");
  assert.equal(archiveInputKey(base), archiveInputKey({ ...base }));
  assert.notEqual(archiveInputKey(base), archiveInputKey({ ...base, runStatus: "final" })); // FINAL is re-filed
  assert.notEqual(archiveInputKey(base), archiveInputKey({ ...base, assignments: [] }));
  assert.notEqual(archiveInputKey(base), archiveInputKey({ ...base, program: "MISM" }));
  assert.ok(!archiveInputKey(base).includes('"v":1'), "a known dataset id stands in for the dataset JSON");
  assert.ok(archiveInputKey({ ...base, datasetId: null }).includes('"v":1'));
});

describe("one term's documents (History › Documents, the Files page's Term filter)", () => {
  test("a document's source is one plain word: original, built, download, added", async () => {
    const { fileSourceLabel } = await import("./archive-naming.ts");
    assert.equal(fileSourceLabel("upload"), "original");
    assert.equal(fileSourceLabel("run"), "built");
    assert.equal(fileSourceLabel("export"), "download");
    assert.equal(fileSourceLabel("manual"), "added");
    assert.equal(fileSourceLabel("something-else"), "filed", "an unknown source still gets a word, never the raw value");
  });

  test("the Term filter: every term, one term, or the rows filed with no term", async () => {
    const { NO_TERM_FILTER, matchesTermFilter } = await import("./archive-naming.ts");
    const inT1 = { termId: "t1" };
    const inT2 = { termId: "t2" };
    const noTerm = { termId: "" };
    const missing = {};
    assert.ok([inT1, inT2, noTerm, missing].every((f) => matchesTermFilter(f, "")), '"" keeps every row');
    assert.deepEqual([inT1, inT2, noTerm, missing].map((f) => matchesTermFilter(f, "t1")), [true, false, false, false]);
    assert.deepEqual([inT1, inT2, noTerm, missing].map((f) => matchesTermFilter(f, NO_TERM_FILTER)), [false, false, true, true]);
    assert.doesNotMatch(NO_TERM_FILTER, /^[A-Za-z0-9]{1,64}$/, "the no-term value can never be a term id");
  });

  test("the run whose files are FINAL: the stored finalRunId first, else a final head run, else none", async () => {
    const { finalRunIdOf } = await import("./archive-naming.ts");
    assert.equal(finalRunIdOf({ finalRunId: "r3", headRun: { id: "r3", status: "final" } }), "r3");
    assert.equal(finalRunIdOf({ finalRunId: "r2", headRun: { id: "r3", status: "draft" } }), "r2", "the stored id wins over the head");
    assert.equal(finalRunIdOf({ headRun: { id: "r1", status: "final" } }), "r1", "a term marked final before finalRunId existed");
    assert.equal(finalRunIdOf({ finalRunId: null, headRun: { id: "r1", status: "draft" } }), null);
    assert.equal(finalRunIdOf({ finalRunId: null, headRun: null }), null);
    assert.equal(finalRunIdOf({}), null);
  });
});

describe("version identity on every filed copy (round 10, F5)", () => {
  const at = new Date("2026-10-18T12:00:00Z");
  const base = { termName: "Fall 2027", program: "BIDA", kind: "advisor_BIDA", originalName: "advisor_BIDA_Fall_2027_run3.xlsx", at };

  test("a run's output names its run and version (-r{n}v{m}) between the kind and the timestamp", async () => {
    const { runVersionTag } = await import("./archive-naming.ts");
    assert.equal(archiveFilename({ ...base, runNumber: 3, versionNumber: 5 }), "Fall-2027-BIDA-advisor_BIDA-r3v5-20261018-080000.xlsx");
    assert.equal(
      archiveFilename({ ...base, runNumber: 3, versionNumber: 5, final: true, dataMode: "test" }),
      "TEST_FINAL-Fall-2027-BIDA-advisor_BIDA-r3v5-20261018-080000.xlsx",
      "the data-mode prefix and FINAL- stay in front",
    );
    // both or neither: an upload, a person's own file, or a caller that knows only the run gets the old name
    assert.equal(archiveFilename(base), "Fall-2027-BIDA-advisor_BIDA-20261018-080000.xlsx");
    for (const [runNumber, versionNumber] of [[3, undefined], [undefined, 5], [3, null], [0, 5], [3, 0], [3, 1.5], [Number.NaN, 2], [-1, 2]]) {
      assert.equal(runVersionTag(runNumber, versionNumber), "", `${runNumber}/${versionNumber}`);
      assert.equal(archiveFilename({ ...base, runNumber, versionNumber }), archiveFilename(base), `${runNumber}/${versionNumber}`);
    }
    assert.equal(runVersionTag(12, 140), "-r12v140");
  });

  test("a filed name is at most 180 characters: the term, program and kind are shortened, never the version, time or extension", async () => {
    const { ARCHIVE_NAME_MAX } = await import("./archive-naming.ts");
    assert.equal(ARCHIVE_NAME_MAX, 180);
    const long = {
      termName: "Fall 2027 rehearsal of the whole school with every program and every section ".repeat(2),
      program: "Master of Information Systems Management, the long programme name".repeat(2),
      kind: "section_roster-95-703-A-and-a-very-long-kind-name-indeed".repeat(2),
      originalName: "x.xlsx",
      at,
      runNumber: 123,
      versionNumber: 4567,
      final: true,
      dataMode: "synthetic",
    };
    const name = archiveFilename(long);
    assert.ok(name.length <= ARCHIVE_NAME_MAX, `${name.length}: ${name}`);
    assert.ok(name.length >= ARCHIVE_NAME_MAX - 1, "shortened only as far as it has to be");
    assert.match(name, /^DEMO_FINAL-.+-r123v4567-20261018-080000\.xlsx$/);
    assert.doesNotMatch(name, /--/, "no empty part or doubled hyphen where a part was cut");
    // the three parts each keep a share: no part is cut to nothing
    const [term, program, kind] = name.replace(/^DEMO_FINAL-/, "").replace(/-r123v4567-20261018-080000\.xlsx$/, "").split(/-(?=Master|section)/);
    for (const part of [term, program, kind]) assert.ok(part && part.length >= 40, `${part}`);
    // the server keeps this many characters, so the extension is never cut off (an .xlsx stays an Excel file)
    assert.equal(isAllowedArchiveName(name.slice(0, ARCHIVE_NAME_MAX)), true);
    // a name under the limit is never touched, however long one of its parts is
    const roomy = archiveFilename({ ...base, termName: "T".repeat(60), runNumber: 3, versionNumber: 5 });
    assert.equal(roomy, `${"T".repeat(60)}-BIDA-advisor_BIDA-r3v5-20261018-080000.xlsx`);
    // without a version too: before round 10, DEMO_ + FINAL- + three 60-character parts passed the limit and the
    // server's cut took the extension with it (the copy was then refused as not an Excel file)
    const unversioned = archiveFilename({ ...long, runNumber: undefined });
    assert.ok(unversioned.length <= ARCHIVE_NAME_MAX && unversioned.endsWith("-20261018-080000.xlsx"), unversioned);
  });

  test("a copy with no stored kind is still grouped by its kind past the -r{n}v{m} tag (Latest)", () => {
    const ids = markLatest([
      { id: "v1", year: 2027, program: "BIDA", createdAt: "2026-01-01T00:00:00Z", filename: "Fall-2027-BIDA-advisor_BIDA-r1v1-20260101-000000.xlsx" },
      { id: "v2", year: 2027, program: "BIDA", createdAt: "2026-01-02T00:00:00Z", filename: "Fall-2027-BIDA-advisor_BIDA-r1v2-20260102-000000.xlsx" },
      { id: "old", year: 2027, program: "BIDA", createdAt: "2025-12-01T00:00:00Z", filename: "Fall-2027-BIDA-advisor_BIDA-20251201-000000.xlsx" },
      { id: "sched", year: 2027, program: "BIDA", createdAt: "2025-12-01T00:00:00Z", filename: "Fall-2027-BIDA-schedule-r1v1-20251201-000000.xlsx" },
    ]);
    assert.deepEqual([...ids].sort(), ["sched", "v2"]);
  });

  test("POST /api/files keeps a version only with a run, a plain id and a whole number, both or neither", async () => {
    const { fileVersion } = await import("./archive-naming.ts");
    const none = { versionId: null, versionNumber: null };
    assert.deepEqual(fileVersion({ runId: "r1", versionId: "v1", versionNumber: 1 }), { versionId: "v1", versionNumber: 1 });
    assert.deepEqual(fileVersion({ runId: "r1", versionId: "AbC123", versionNumber: 40 }), { versionId: "AbC123", versionNumber: 40 });
    for (const odd of [
      { versionId: "v1", versionNumber: 1 }, // no run: an upload or a person's own file
      { runId: "", versionId: "v1", versionNumber: 1 },
      { runId: "r1", versionNumber: 1 },
      { runId: "r1", versionId: "v1" },
      { runId: "r1", versionId: "v/1", versionNumber: 1 },
      { runId: "r1", versionId: "x".repeat(65), versionNumber: 1 },
      { runId: "r1", versionId: 7, versionNumber: 1 },
      { runId: "r1", versionId: "v1", versionNumber: 0 },
      { runId: "r1", versionId: "v1", versionNumber: 1.5 },
      { runId: "r1", versionId: "v1", versionNumber: "1" },
      { runId: "r1", versionId: "v1", versionNumber: 1_000_001 },
    ]) {
      assert.deepEqual(fileVersion(odd), none, JSON.stringify(odd));
    }
  });

  test("every caller hands the version on: auto-filing, the Export page, the files route, the advisor view", async () => {
    const { readFileSync } = await import("node:fs");
    const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
    const auto = src("./auto-archive.ts");
    // the run outputs: the engine stamps "Run #3 v5" (runMeta.version), and the filed name and doc carry it
    assert.match(auto, /    version: number;\n    status: "draft" \| "final" \| "test";/, "runMeta.version is required");
    assert.match(auto, /runNumber: opts\.runMeta\.number,\n        versionNumber: opts\.runMeta\.version,/);
    assert.match(auto, /versionId: opts\.versionId,\n      versionNumber: opts\.runMeta\.version,/);
    // round 10 review: the dedup key carries the version too (archiveInputKey's only caller)
    // PR 4a.1: and per the room seats it was made with
    assert.match(auto, /termName: opts\.runMeta\.term,\n        versionId: opts\.versionId,\n        seatsKey: seats\.key,\n      \}\),/, "the input hash is per version and seats");
    assert.equal((auto.match(/archiveInputKey\(/g) ?? []).length, 1);
    assert.match(auto, /runNumber: opts\.runNumber,\n\s+versionNumber: opts\.versionNumber,/, "a download's filed copy");
    for (const [file, line] of [
      ["../lib/build-schedule.ts", /version: version\.number, \/\/ round 10 \(F5\)/],
      ["../app/(app)/run/page.tsx", /version: version\.number, \/\/ round 10 \(F5\)/],
      ["../app/(app)/upload/StoreSchedulePanel.tsx", /runMeta: \{ term: term\.name, number: run\.number, version: version\.number,/],
      ["../app/(app)/grid/page.tsx", /version: version\.number, \/\/ round 10 \(F5\)/],
    ]) {
      assert.match(src(file), line, file);
    }
    const exportsPage = src("../app/(app)/exports/page.tsx");
    assert.match(exportsPage, /number: run\.number,\n    version: version\.number,/, "the run on screen");
    assert.match(exportsPage, /number: files\.run\.number,\n    version: files\.version\.number,/, "program files and emails");
    assert.equal((exportsPage.match(/versionNumber: (src\.meta\.version|files\.version\.number|version\.number),/g) ?? []).length, 3, "the three filed downloads");
    assert.match(exportsPage, /runMeta: \{ \.\.\.meta, status: "final" \}/, "Mark final re-files with the meta that carries the version");
    const filesRoute = src("../app/api/files/route.ts");
    assert.match(filesRoute, /versionId: typeof body\.versionId === "string" \? body\.versionId : undefined,/);
    assert.match(filesRoute, /versionNumber: typeof body\.versionNumber === "number" \? body\.versionNumber : undefined,/);
    const archive = src("./archive.ts");
    assert.match(archive, /const \{ versionId, versionNumber \} = fileVersion\(body\);/);
    // round 9 (review of PR 170): cut before a character, never inside one (choices.ts cutWhole), at the one named limit
    assert.match(archive, /const filename = cutWhole\(String\(body\.filename \|\| ""\)\.trim\(\), ARCHIVE_NAME_MAX\);/);
    assert.doesNotMatch(archive, /slice\(0, 180\)|, 180\)/, "one limit, named once");
    assert.match(src("./advisor-store.ts"), /versionId: f\.versionId \?\? null \}/, "latestAdvisorFiles");
  });
});
