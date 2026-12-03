// node --test src/lib/schedule-sheet.test.mjs — a stored year's schedule as the sheet `reimport` reads (plan A5) and the
// two other shapes a schedule sheet may come in, a long table with a column pick and S3-style rosters (plan A6).
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const {
  ASSIGNMENTS_HEADER,
  assignmentsCsv,
  groupRejected,
  normalizeAndrewId,
  normalizeCourse,
  rosterSectionKey,
  scheduleCsvName,
  scheduleRowsFromRosters,
  scheduleRowsFromTable,
  sectionKeyFor,
  suggestScheduleMapping,
} = await import("./schedule-sheet.ts");

test("assignmentsCsv: the header the engine requires, then the rows in sheet order, a full key in the section column", () => {
  assert.deepEqual([...ASSIGNMENTS_HEADER], ["andrew_id", "course", "section"]);
  const csv = assignmentsCsv([
    ["test002", "95-703", "95-703 B"],
    ["test001", "90-711", "90-711 A"],
    ["test001", "95-703", "95-703 A"],
  ]);
  assert.equal(csv, "andrew_id,course,section\ntest002,95-703,95-703 B\ntest001,90-711,90-711 A\ntest001,95-703,95-703 A\n");
  assert.equal(assignmentsCsv([]), "andrew_id,course,section\n", "no rows: the header alone");
});

test("assignmentsCsv quotes a cell with a comma, a quote or a line break (RFC 4180) and nothing else", () => {
  const csv = assignmentsCsv([
    ["a,b", "95-703", "95-703 A"],
    ["test001", 'he said "hi"', "95-703 A"],
    ["test002", "95-703", "95-703\nA"],
  ]);
  assert.equal(
    csv,
    'andrew_id,course,section\n"a,b",95-703,95-703 A\ntest001,"he said ""hi""",95-703 A\ntest002,95-703,"95-703\nA"\n',
  );
  assert.ok(!/"test001"/.test(csv), "a plain cell is not quoted");
});

test("scheduleCsvName: the Master workbook's stem plus -schedule.csv, a fallback without a name, never over 255", () => {
  assert.equal(scheduleCsvName("Master_sheet.xlsx"), "Master_sheet-schedule.csv");
  assert.equal(scheduleCsvName("Fall 2025 master.xlsm"), "Fall 2025 master-schedule.csv");
  assert.equal(scheduleCsvName(null), "master-sheet-schedule.csv");
  assert.equal(scheduleCsvName(""), "master-sheet-schedule.csv");
  assert.equal(scheduleCsvName(".xlsx"), "master-sheet-schedule.csv");
  const long = scheduleCsvName(`${"m".repeat(400)}.xlsx`);
  assert.ok(long.length <= 255 && long.endsWith("-schedule.csv"));
});

test("groupRejected: the engine's reasons grouped by their fixed phrase, largest first, rows kept in order", () => {
  const row = (n, reason) => ({ row: n, andrewId: `test${n}`, course: "95-703", sectionKey: "95-703 Z", reason });
  const groups = groupRejected([
    row(2, "unknown section 95-703 Z"),
    row(3, "unknown student test3"),
    row(4, "unknown section 10-601 A"),
    row(5, "duplicate row for test5 95-703"),
    row(6, "unknown section 95-703 Z"),
    row(7, "something odd happened here"),
    // this reason names the row's key first: one group, whatever the key (a course code with a space in it)
    row(8, "ABC DEF X is not a section of ABC"),
    row(9, "ABC GHI Y is not a section of ABC"),
  ]);
  assert.deepEqual(
    groups.map((g) => [g.reason, g.label, g.rows.map((r) => r.row)]),
    [
      ["unknown section", "Section not on the courses tab", [2, 4, 6]],
      ["not a section of", "Section of another course", [8, 9]],
      ["unknown student", "Student not in the Students tab", [3]],
      ["duplicate row", "A second row for the same student and course", [5]],
      ["something odd", "something odd", [7]],
    ],
  );
  assert.deepEqual(groupRejected([]), []);
});

// ---------- the other two shapes (plan A6) ----------

test("suggestScheduleMapping: exact aliases, header spelling normalised as ingest.py does, the better alias first, null without a match", () => {
  assert.deepEqual(suggestScheduleMapping(["andrew_id", "course", "section"]), { andrewId: 0, course: 1, section: 2 });
  assert.deepEqual(suggestScheduleMapping(["Name", "Andrew ID", "Course #", "Class Section"]), { andrewId: 1, course: 2, section: 3 });
  assert.deepEqual(suggestScheduleMapping(["ID", "Student ID", "Sec.", "COURSE-CODE"]), { andrewId: 1, course: 3, section: 2 }, "student_id beats id");
  assert.deepEqual(suggestScheduleMapping(["Last", "First", "Program"]), { andrewId: null, course: null, section: null });
  assert.deepEqual(suggestScheduleMapping([]), { andrewId: null, course: null, section: null });
  // the app's own Assignments sheet (exports.py ASSIGNMENT_COLUMNS)
  assert.deepEqual(
    suggestScheduleMapping(["andrew_id", "name", "program", "course", "title", "section", "mini", "units", "times", "locked"]),
    { andrewId: 0, course: 3, section: 5 },
  );
});

test("normalizeCourse, normalizeAndrewId and sectionKeyFor follow ingest.py and import_rows", () => {
  for (const raw of ["95703", "95-703", "95 703", " 95-703 ", "95703.0"]) assert.equal(normalizeCourse(raw), "95-703", raw);
  assert.equal(normalizeCourse("abc"), "ABC");
  assert.equal(normalizeCourse(""), "");
  assert.equal(normalizeAndrewId(" JDoe@andrew.cmu.edu "), "jdoe");
  assert.equal(normalizeAndrewId(""), "");
  assert.equal(sectionKeyFor("95-703", "a"), "95-703 A", "a bare letter is joined to the course");
  assert.equal(sectionKeyFor("95-703", "B1"), "95-703 B1");
  assert.equal(sectionKeyFor("95-703", "95-703 A"), "95-703 A", "a full key is the key");
  assert.equal(sectionKeyFor("95-703", "95703A"), "95-703 A");
  assert.equal(sectionKeyFor("95-703", "95 703  a2"), "95-703 A2");
  assert.equal(sectionKeyFor("95-703", "90-711 A"), "90-711 A", "a key naming another course is kept as it is");
  assert.equal(sectionKeyFor("95-703", "95-703 LEC 1"), "95-703 LEC 1", "an odd section that starts with the course is a key");
  assert.equal(sectionKeyFor("95-703", "  "), "");
});

test("scheduleRowsFromTable: bare letter joined, full key kept, 95703 normalised, a blank cell skipped and counted, a duplicate keeps the first", () => {
  const headers = ["Andrew ID", "Name", "Course", "Section"];
  const rows = [
    ["test001", "A Person", "95-703", "A"], // bare letter
    ["test002", "", "95703", "95-703 B"], // full key; the course spelt without the dash
    ["TEST003@andrew.cmu.edu", "", "95 703", "b1"], // the ID lower-cased and cut at @, the section upper-cased
    ["test004", "", "", "A"], // blank course: skipped and counted
    ["", "", "95-703", "A"], // blank ID: skipped and counted
    ["test005", "", "95-703", ""], // blank section: skipped and counted
    ["test007", "", "95-703"], // a short row (no section cell): skipped and counted
    ["", "", "", ""], // an empty line: skipped, not counted
    ["test001", "", "95703", "C"], // a second row for the same student and course: the first wins, counted
    ["test001", "", "90-711", "90711A"], // the same student in another course: kept
    ["test006", "", "95-703", "90-711 A"], // a full key naming another course: the key names the row's course
  ];
  const map = suggestScheduleMapping(headers);
  assert.deepEqual(map, { andrewId: 0, course: 2, section: 3 });
  const read = scheduleRowsFromTable(headers, rows, map);
  assert.deepEqual(read.rows, [
    ["test001", "95-703", "95-703 A"],
    ["test002", "95-703", "95-703 B"],
    ["test003", "95-703", "95-703 B1"],
    ["test001", "90-711", "90-711 A"],
    ["test006", "90-711", "90-711 A"],
  ]);
  assert.equal(read.skipped, 5);
  assert.deepEqual(scheduleRowsFromTable(headers, [], map), { rows: [], skipped: 0 });
  assert.throws(
    () => scheduleRowsFromTable(headers, rows, { andrewId: 0, course: null, section: 3 }),
    /^Error: Pick the Andrew ID, course and section columns first\.$/,
  );
  assert.throws(() => scheduleRowsFromTable(headers, rows, { andrewId: 0, course: 2, section: 9 }), /not in the header row/);
});

test("rosterSectionKey: the key a sheet name spells, in any of its spellings; null for every other sheet", () => {
  assert.equal(rosterSectionKey("95-703 A"), "95-703 A");
  assert.equal(rosterSectionKey("95703A"), "95-703 A");
  assert.equal(rosterSectionKey(" 95-703a2 "), "95-703 A2");
  assert.equal(rosterSectionKey("90711 B1"), "90-711 B1");
  for (const name of ["Index", "Cover", "Assignments", "95-703", "95-703 ABC", "9-703 A", "95-7030 A", "courses", "Students", ""]) {
    assert.equal(rosterSectionKey(name), null, JSON.stringify(name));
  }
});

test("scheduleRowsFromRosters: a sheet per section by its name, the ID column by alias else the first, other sheets skipped by name", () => {
  const read = scheduleRowsFromRosters([
    { name: "Cover", headers: [""], rows: [["Fall 2025 · Run 1 · FINAL"]] },
    { name: "Index", headers: ["section", "students"], rows: [["95-703 A", "2"], ["90-711 B1", "2"]] },
    // the app's own s3_rosters.xlsx: andrew_id, name; a blank row and a repeated ID add nothing
    { name: "95-703 A", headers: ["andrew_id", "name"], rows: [["test001", "A Person"], ["test002", "B Person"], ["", ""], ["test001", "again"]] },
    // a hand-made roster: no alias in the header, so the first column is the ID; the other column is never read
    { name: "90711B1", headers: ["Student", "Last, First"], rows: [["TEST003@andrew.cmu.edu", "x"], ["test001", "y"]] },
    { name: "Notes", headers: ["andrew_id"], rows: [["test009"]] },
  ]);
  assert.deepEqual(read.rows, [
    ["test001", "95-703", "95-703 A"],
    ["test002", "95-703", "95-703 A"],
    ["test003", "90-711", "90-711 B1"],
    ["test001", "90-711", "90-711 B1"],
  ]);
  assert.deepEqual(read.skipped, ["Cover", "Index", "Notes"]);
  const byAlias = scheduleRowsFromRosters([{ name: "95-703 B", headers: ["Name", "Andrew ID"], rows: [["A Person", "test004"]] }]);
  assert.deepEqual(byAlias.rows, [["test004", "95-703", "95-703 B"]], "the ID alias wins over the first column");
  assert.deepEqual(scheduleRowsFromRosters([]), { rows: [], skipped: [] });
});

test("the three shapes give the same CSV for the same schedule (assignmentsCsv unchanged)", () => {
  const fromGrid = [
    ["test001", "95-703", "95-703 A"],
    ["test002", "95-703", "95-703 A"],
  ];
  const fromTable = scheduleRowsFromTable(
    ["id", "course", "section"],
    [
      ["test001", "95703", "A"],
      ["test002", "95-703", "95-703 A"],
    ],
    { andrewId: 0, course: 1, section: 2 },
  ).rows;
  const fromRosters = scheduleRowsFromRosters([{ name: "95-703 A", headers: ["andrew_id"], rows: [["test001"], ["test002"]] }]).rows;
  const csv = "andrew_id,course,section\ntest001,95-703,95-703 A\ntest002,95-703,95-703 A\n";
  assert.equal(assignmentsCsv(fromGrid), csv);
  assert.equal(assignmentsCsv(fromTable), csv);
  assert.equal(assignmentsCsv(fromRosters), csv);
});
