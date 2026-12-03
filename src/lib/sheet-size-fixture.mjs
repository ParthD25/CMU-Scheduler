// Synthetic questions about the exemptions sheet of an exact stored size (2026-11-22, review of PR 170), for the tests of
// the one-document limit (sheet-questions.test.mjs, sheet-store.test.mjs, tests/live-emulator.test.mjs). Synthetic ids
// only. Load it after ts-resolve.mjs.
const { sheetBytes } = await import("./sheet-questions.ts");

const STATS = ["90-707", "90-711", "90-777"];
const sid = (n) => `x${String(n).padStart(8, "0")}`;
const program = (p) => `P${String(p).padStart(4, "0")}`;

/** A cell question for student number `i` with `cells` cells, as a Convert sends it (no cell text). */
export const cellQuestion = (i, cells = 6) => ({
  id: `${sid(i)}|90-707+90-711+90-777`,
  kind: "unreadable",
  andrewId: sid(i),
  courses: STATS,
  label: "Statistics",
  cells: Array.from({ length: cells }, (_, c) => ({ sheet: `9071${c} exemptions, synthetic tab ${c}`, row: 7 + c, course: "90-711", read: "unreadable", value: "", section: "", why: "two_courses", named: "90-707, 90-777" })),
  options: [
    { id: "exempt", label: "Exempt from Statistics" },
    { id: "takes:90-707", label: "Takes 90-707" },
    { id: "takes:90-711", label: "Takes 90-711" },
    { id: "not_listed", label: "Not on the sheet" },
  ],
  fingerprint: "0123456789abcdef",
});

/** A Curriculum map question for program number `p` (1 to 9999) with `students` students (1 to 500). */
export const mapQuestion = (p, students, label = "") => ({
  id: `map|${program(p)}|90-711|90-777`,
  kind: "map",
  program: program(p),
  courses: STATS,
  label,
  placed: "90-711",
  listed: "90-777",
  column: "",
  students: Array.from({ length: students }, (_, s) => sid(p * 1000 + s)),
  options: [{ id: "sheet", label: "They take 90-711 instead of 90-777" }, { id: "map", label: "They take 90-777. The 90-711 placements are not used." }],
  fingerprint: "a1b2c3d4",
});

/** Map questions for programs `first`, `first` + 1, … whose stored size (sheetBytes) is exactly `bytes`: each student
 *  adds 10 bytes and each label letter 1, so every question is sized to its share, down to the byte. */
export function mapQuestionsOfBytes(bytes, first = 1) {
  const base = sheetBytes([mapQuestion(first, 1)]) - 10; // a question with no student and an empty label
  const most = base + 500 * 10 + 120; // 500 students and a 120-letter label: the most cleanSheetQuestions keeps
  const n = Math.ceil(bytes / most);
  const out = [];
  for (let i = 0; i < n; i++) {
    const share = Math.floor(bytes / n) + (i < bytes % n ? 1 : 0);
    const students = Math.min(500, Math.floor((share - base) / 10));
    const letters = share - base - students * 10;
    if (students < 1 || letters < 0 || letters > 120) throw new Error(`can't size a question at ${share} bytes`);
    out.push(mapQuestion(first + i, students, "L".repeat(letters)));
  }
  if (sheetBytes(out) !== bytes) throw new Error(`sized ${sheetBytes(out)} bytes, not ${bytes}`);
  return out;
}
