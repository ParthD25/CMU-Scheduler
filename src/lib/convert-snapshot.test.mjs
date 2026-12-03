import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CONVERT_LINE_CAP,
  convertNote,
  datasetConvertNote,
  isErrorGroup,
  parseConvertSnapshot,
  RELOAD_BANNER,
  SNAPSHOT_ROOMS_MAX,
  snapshotFromDataset,
  summaryFromInputs,
} from "./convert-snapshot.ts";

describe("parseConvertSnapshot", () => {
  const base = {
    termId: "term1",
    summary: "12 section row(s) · 9 student(s)",
    quiet: false,
    lines: ["TBA meeting"],
    groups: [{ type: "tba", label: "TBA", count: 1, message: "Times missing", examples: ["95-703"] }],
    detectedPrograms: ["BIDA: 4 students in this file"],
    programMap: { MS: "MSPPM" },
    unknownTracks: ["ZZ"],
    programOptions: ["BIDA", "MSPPM"],
  };

  it("keeps a matching term snapshot and drops extra fields", () => {
    const parsed = parseConvertSnapshot({ ...base, studentsCsv: "andrew_id\npdave" }, "term1");
    assert.ok(parsed);
    assert.equal(parsed.summary, base.summary);
    assert.equal(parsed.programMap.MS, "MSPPM");
    assert.equal("studentsCsv" in parsed, false);
  });

  it("rejects the wrong term or an empty summary", () => {
    assert.equal(parseConvertSnapshot(base, "other"), null);
    assert.equal(parseConvertSnapshot({ ...base, summary: "" }, "term1"), null);
    assert.equal(parseConvertSnapshot(null, "term1"), null);
  });

  it("caps warning lines", () => {
    const parsed = parseConvertSnapshot(
      { ...base, lines: Array.from({ length: CONVERT_LINE_CAP + 20 }, (_, i) => `w${i}`) },
      "term1",
    );
    assert.equal(parsed?.lines.length, CONVERT_LINE_CAP);
  });

  it("keeps the error level of a group, which is shown red and blocks Build (W10)", () => {
    const parsed = parseConvertSnapshot(
      {
        ...base,
        groups: [
          { type: "missing_program", label: "No program", count: 3, message: "3 rows left out", examples: [], level: "error" },
          { type: "error", label: "Wrong file", count: 1, message: "", examples: [] },
          { type: "tba", label: "TBA", count: 1, message: "Times missing", examples: [] },
        ],
      },
      "term1",
    );
    assert.deepEqual(parsed.groups.map((g) => g.level), ["error", "error", undefined]);
    assert.deepEqual(parsed.groups.map(isErrorGroup), [true, true, false]);
  });

  it("keeps the room sheet's rows, bounded like Dataset.rooms, so Build after a page change still saves them (round 11)", () => {
    const rooms = [{ room: "HBH 1004", seats: 40 }, { room: "HBH 1202", seats: 25 }];
    const parsed = parseConvertSnapshot(JSON.parse(JSON.stringify({ ...base, rooms })), "term1");
    assert.deepEqual(parsed.rooms, rooms);
    assert.equal("rooms" in parseConvertSnapshot(base, "term1"), false, "a convert without a sheet keeps no key");
    const messy = parseConvertSnapshot(
      {
        ...base,
        rooms: [
          { room: " HBH 1004 ", seats: 40 },
          { room: "", seats: 10 },
          { room: "no seats" },
          { room: "zero", seats: 0 },
          { room: "fraction", seats: 1.5 },
          { room: "too many", seats: 100_001 },
          { room: "text", seats: "40" },
          "junk",
          null,
          ...Array.from({ length: SNAPSHOT_ROOMS_MAX + 5 }, (_, i) => ({ room: `R${i}`, seats: 1 })),
        ],
      },
      "term1",
    );
    assert.equal(messy.rooms.length, SNAPSHOT_ROOMS_MAX);
    assert.deepEqual(messy.rooms[0], { room: "HBH 1004", seats: 40 }, "trimmed; the bad rows are dropped");
    assert.deepEqual(messy.rooms[1], { room: "R0", seats: 1 });
    assert.equal("rooms" in parseConvertSnapshot({ ...base, rooms: [{ room: "x", seats: 0 }] }, "term1"), false, "nothing left: no key");
  });

  it("keeps the term words and where they came from, so the notice and Build's question survive a reopen (round 8.1, B2)", () => {
    const termHints = [
      { source: "Master sheet file name", text: "Spring 2025" },
      { source: "Curriculum map", text: "Fall 2026" },
    ];
    const parsed = parseConvertSnapshot(JSON.parse(JSON.stringify({ ...base, termHints })), "term1");
    assert.deepEqual(parsed.termHints, termHints);
    // junk is dropped, the list is capped, and an old snapshot without the field reads as none
    const messy = parseConvertSnapshot(
      { ...base, termHints: [{ source: "Master sheet file name" }, "Fall 2025", null, { source: "x", text: "y", extra: 1 }, ...Array(30).fill(termHints[0])] },
      "term1",
    );
    assert.deepEqual(messy.termHints[0], { source: "x", text: "y" });
    assert.equal(messy.termHints.length, 20);
    assert.deepEqual(parseConvertSnapshot(base, "term1").termHints, []);
    assert.deepEqual(parseConvertSnapshot({ ...base, termHints: "Spring 2025" }, "term1").termHints, []);
  });
});

describe("convert notes", () => {
  const snap = {
    termId: "term1",
    summary: "2 section row(s) · 3 student(s)",
    quiet: false,
    lines: [],
    groups: [],
    detectedPrograms: [],
    programMap: {},
    unknownTracks: [],
    programOptions: [],
  };

  it("says slots are filled when the files are still in this tab", () => {
    assert.match(convertNote(snap, true), /Press Build schedule, or read the notes below first/);
    assert.equal(convertNote({ ...snap, quiet: true }, true), "Converted: 2 section row(s) · 3 student(s).");
  });

  it("after a reload the words come back, the files do not: the banner says to choose them again (U21)", () => {
    assert.equal(RELOAD_BANNER, "Files from before the reload are gone; choose them again to build.");
    assert.equal(convertNote(snap, false), `Last convert: 2 section row(s) · 3 student(s). ${RELOAD_BANNER}`);
    assert.doesNotMatch(convertNote(snap, false), /slots below are filled/);
  });

  it("rebuilds a summary from the saved dataset inputs", () => {
    const summary = summaryFromInputs({
      sections: { filename: "sections.csv", sha256: "", rows: 12, columns: [], mapping: {}, mappingName: null, droppedColumns: [] },
      students: { filename: "students.csv", sha256: "", rows: 9, columns: [], mapping: {}, mappingName: null, droppedColumns: [] },
    });
    assert.equal(summary, "12 section row(s) · 9 student(s)");
    const fromDs = snapshotFromDataset("term1", {
      id: "ds1",
      importReport: { errors: [], warnings: [] },
      inputs: {
        sections: { filename: "sections.csv", sha256: "", rows: 12, columns: [], mapping: {}, mappingName: null, droppedColumns: [] },
      },
      uploadedBy: "a@andrew.cmu.edu",
      uploadedAt: "2026-10-19T00:00:00Z",
    });
    assert.equal(fromDs?.summary, "12 section row(s)");
    assert.deepEqual(fromDs?.termHints, []);
    assert.match(datasetConvertNote(fromDs), /Last saved dataset is on file/);
  });
});

// 2026-11-20 (the owner: Erin does not need notes about classes no program uses)
describe("the convert snapshot keeps what each line and each group's line is about", () => {
  const snap = {
    termId: "term1",
    summary: "s",
    lines: ["90-700 A is TBA", "unknown section 10-601 A", "", "93-861 A is TBA"],
    lineAbout: [{ kind: "tba", section: "90-700 A" }, null, null, { kind: "tba", section: "93-861 A", junk: 1 }],
    groups: [
      { type: "tba", label: "TBA", count: 2, message: "m", examples: [], marks: [{ kind: "tba", section: "90-700 A" }, { kind: "student" }] },
      { type: "other", label: "Other", count: 2, message: "m", examples: [], marks: [null] },
    ],
  };
  it("one mark per line, kept beside the lines it was saved with (an empty line dropped with its mark)", () => {
    const parsed = parseConvertSnapshot(snap, "term1");
    assert.deepEqual(parsed.lines, ["90-700 A is TBA", "unknown section 10-601 A", "93-861 A is TBA"]);
    assert.deepEqual(parsed.lineAbout, [{ kind: "tba", section: "90-700 A" }, null, { kind: "tba", section: "93-861 A" }]);
  });
  it("a group keeps its marks only when there is one per line; an unknown kind reads as no mark", () => {
    const parsed = parseConvertSnapshot(snap, "term1");
    assert.deepEqual(parsed.groups[0].marks, [{ kind: "tba", section: "90-700 A" }, null]);
    assert.equal("marks" in parsed.groups[1], false);
  });
  it("marks of another length than the lines, or none, keep none", () => {
    assert.equal("lineAbout" in parseConvertSnapshot({ ...snap, lineAbout: [null] }, "term1"), false);
    assert.equal("lineAbout" in parseConvertSnapshot({ ...snap, lineAbout: undefined }, "term1"), false);
  });
  it("the lines cut at the cap keep the marks of the lines kept", () => {
    const lines = Array.from({ length: CONVERT_LINE_CAP + 5 }, (_, i) => `line ${i}`);
    const lineAbout = lines.map((_, i) => (i % 2 ? { kind: "units", section: `90-${i} A` } : null));
    const parsed = parseConvertSnapshot({ ...snap, lines, lineAbout }, "term1");
    assert.equal(parsed.lines.length, CONVERT_LINE_CAP);
    assert.equal(parsed.lineAbout.length, CONVERT_LINE_CAP);
    assert.deepEqual(parsed.lineAbout[1], { kind: "units", section: "90-1 A" });
  });
});
