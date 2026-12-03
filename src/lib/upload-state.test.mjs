// node --test src/lib/upload-state.test.mjs: the Upload page's pure file-state rules (round 8, QA U13-U20).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import "./ts-resolve.mjs";

const {
  buildBlockedReason,
  canBuildFrom,
  canOpenRunSettings,
  choicesStepStop,
  PICK_SAVING_NOTE,
  capList,
  capListsInText,
  CONVERT_STALE_MESSAGE,
  convertGate,
  convertSignature,
  CONVERT_STATE_CLEARED,
  convertStillCurrent,
  fileSignature,
  filesLocked,
  invalidateConvert,
  isOleFile,
  leftOutQuestion,
  leftOutRow,
  leftOutStopCount,
  MISSING_PROGRAM,
  offersDemoWorkbooks,
  OLE_MESSAGE,
  replaceDatasetBody,
  REPORT_WORTHY,
  sameInputHashes,
  schoolFileChanged,
} = await import("../app/(app)/upload/upload-state.ts");

const file = (name, size = 10, lastModified = 1) => ({ name, size, lastModified });

describe("file signatures", () => {
  it("is name, size and lastModified: the same file again matches, a re-saved one does not", () => {
    assert.equal(fileSignature(file("Master sheet.xlsx", 2048, 5)), "Master sheet.xlsx|2048|5");
    assert.equal(schoolFileChanged(file("a.xlsx"), file("a.xlsx")), false);
    assert.equal(schoolFileChanged(file("a.xlsx", 10, 1), file("a.xlsx", 10, 2)), true);
    assert.equal(schoolFileChanged(file("a.xlsx"), file("b.xlsx")), true);
    assert.equal(schoolFileChanged(undefined, file("a.xlsx")), true);
    assert.equal(schoolFileChanged(file("a.xlsx"), null), true);
    assert.equal(schoolFileChanged(undefined, null), false);
  });

  it("joins the staged set in slot order, so the order files were chosen in does not matter", () => {
    const a = convertSignature({ master_sheet: file("m.xlsx"), conflict_sheets: file("c.xlsx") });
    const b = convertSignature({ conflict_sheets: file("c.xlsx"), master_sheet: file("m.xlsx") });
    assert.equal(a, b);
    assert.equal(a, "conflict_sheets=c.xlsx|10|1;master_sheet=m.xlsx|10|1");
    assert.notEqual(a, convertSignature({ conflict_sheets: file("c.xlsx") }));
    assert.equal(convertSignature({}), "");
  });

  it("a convert whose workbooks were replaced or removed while it ran is not used", () => {
    const started = { master_sheet: file("Master X.xlsx"), curriculum_map: file("c.xlsx") };
    assert.equal(convertStillCurrent(started, { curriculum_map: file("c.xlsx"), master_sheet: file("Master X.xlsx") }), true);
    assert.equal(convertStillCurrent(started, { master_sheet: file("Master Y.xlsx"), curriculum_map: file("c.xlsx") }), false);
    assert.equal(convertStillCurrent(started, { curriculum_map: file("c.xlsx") }), false);
    assert.match(CONVERT_STALE_MESSAGE, /changed during the convert, so its result was not used/);
  });

  it("the file pickers wait while a convert, a build or a save runs, not while a check runs", () => {
    for (const busy of ["build", "convert", "save", "store"]) assert.equal(filesLocked(busy), true, busy);
    assert.equal(filesLocked("validate"), false);
    assert.equal(filesLocked(null), false);
  });
});

describe("invalidateConvert", () => {
  it("empties exactly the slots the convert filled and forgets everything derived from them", () => {
    const uploaded = new Map([
      ["sections", "csv"],
      ["students", "csv"],
      ["programs", "csv"],
      ["exemptions", "pasted list"],
    ]);
    const mem = {
      validate: { ok: true },
      bundleExtras: { placements: {} },
      convertSnapshot: { termId: "t1" },
      convertRawStudents: "andrew_id,program\n",
      convertedFrom: "master_sheet=m.xlsx|10|1",
      convertedKinds: ["sections", "students", "programs"],
      convertFailed: true,
      leftOutStop: 2,
      leftOutAckFor: "master_sheet=m.xlsx|10|1",
      termHintAckFor: "master_sheet=m.xlsx|10|1",
    };
    const removed = invalidateConvert(mem, uploaded);
    assert.deepEqual(removed, ["sections", "students", "programs"]);
    assert.deepEqual([...uploaded.keys()], ["exemptions"], "a pasted exemptions list is not the convert's");
    assert.deepEqual(mem, {
      validate: null,
      bundleExtras: null,
      convertSnapshot: null,
      convertRawStudents: null,
      convertedFrom: null,
      convertedKinds: [],
      convertFailed: false,
      leftOutStop: 0, // the count "Fix the Master sheet first" stopped at was the old workbooks'
      leftOutAckFor: null, // "Build without them" was said for the old workbooks, not the new ones
      termHintAckFor: null, // so was "Build anyway"
    });
    // the page clears these alongside; the confirmed program-code picks are not on the list
    assert.ok(CONVERT_STATE_CLEARED.includes("bundleGroups"));
    assert.ok(CONVERT_STATE_CLEARED.includes("programMap"));
    assert.ok(CONVERT_STATE_CLEARED.includes("result"));
    assert.ok(!CONVERT_STATE_CLEARED.includes("picks"));
  });
});

describe("canBuildFrom", () => {
  const ok = {
    termOpen: true,
    canValidate: false,
    hasSchoolStaged: true,
    hasSavedDataset: false,
    slotsFilled: false,
    convertFailed: false,
    programCodesPending: 0,
    resultFailed: false,
    modeBlock: false,
    choicesSaving: false,
  };
  it("builds from staged workbooks, checked slots, or a saved dataset when nothing is staged", () => {
    assert.equal(canBuildFrom(ok), true);
    assert.equal(canBuildFrom({ ...ok, hasSchoolStaged: false, canValidate: true }), true);
    assert.equal(canBuildFrom({ ...ok, hasSchoolStaged: false, hasSavedDataset: true }), true);
    assert.equal(canBuildFrom({ ...ok, hasSchoolStaged: false }), false);
    assert.equal(canBuildFrom({ ...ok, hasSchoolStaged: false, hasSavedDataset: true, slotsFilled: true }), false);
  });
  it("stays off after a failed convert, with codes waiting, a failed check, a closed term or a mode block", () => {
    assert.equal(canBuildFrom({ ...ok, convertFailed: true }), false);
    assert.equal(canBuildFrom({ ...ok, programCodesPending: 1 }), false);
    // 2026-11-20 (the owner): an either-or cell with no office pick takes the first course by default, so an undecided
    // choice no longer stops Build (no "which default" question; no choicesBlock field any more)
    assert.equal(canBuildFrom({ ...ok, resultFailed: true }), false);
    assert.equal(canBuildFrom({ ...ok, termOpen: false }), false);
    assert.equal(canBuildFrom({ ...ok, modeBlock: true }), false);
  });
  it("holds both Build buttons while a course-choice pick is saving", () => {
    assert.equal(canBuildFrom({ ...ok, choicesSaving: true }), false);
    assert.equal(canBuildFrom({ ...ok, hasSchoolStaged: false, canValidate: true, choicesSaving: true }), false);
  });
  it("rows left out and not agreed to: Build stays on until the convert asks, off after \"Fix the Master sheet first\"", () => {
    // staged workbooks not converted yet: pressing Build converts and asks the question (round 8.1, B1)
    assert.equal(canBuildFrom(ok), true);
    assert.equal(buildBlockedReason(ok), null);
    // the person chose to fix the sheet: the convert is blocked as before, and the buttons say why
    const stopped = { ...ok, convertFailed: true, leftOut: 2 };
    assert.equal(canBuildFrom(stopped), false);
    assert.equal(
      buildBlockedReason(stopped),
      "2 students have no program on the Master sheet. Fill it in, save the file and choose it again.",
    );
    assert.equal(
      buildBlockedReason({ ...stopped, leftOut: 1 }),
      "1 student has no program on the Master sheet. Fill it in, save the file and choose it again.",
    );
  });
});

describe("buildBlockedReason", () => {
  const ok = {
    termOpen: true,
    canValidate: false,
    hasSchoolStaged: true,
    hasSavedDataset: false,
    slotsFilled: false,
    convertFailed: false,
    programCodesPending: 0,
    resultFailed: false,
    modeBlock: false,
    choicesSaving: false,
  };
  it("says nothing when Build can run, and one plain sentence for each reason it cannot", () => {
    assert.equal(buildBlockedReason(ok), null);
    assert.match(buildBlockedReason({ ...ok, termOpen: false }), /^This term is closed/);
    assert.equal(buildBlockedReason({ ...ok, choicesSaving: true }), "Saving your picks…");
    assert.equal(
      buildBlockedReason({ ...ok, convertFailed: true, problemsShown: true }),
      "The last convert found problems (listed above). Fix the file, then choose it again.",
    );
    assert.equal(buildBlockedReason({ ...ok, programCodesPending: 2 }), "2 program codes need your pick under What the files say.");
    assert.equal(buildBlockedReason({ ...ok, programCodesPending: 1 }), "1 program code needs your pick under What the files say.");
    // 2026-11-20 (the owner): an undecided either-or cell is not a block (no "which default" question), so there is no
    // "course choices need your pick" reason any more. A question about the exemptions sheet still blocks.
    assert.equal(canBuildFrom({ ...ok, sheetBlock: true }), false);
    assert.equal(buildBlockedReason({ ...ok, sheetBlock: true }), "Answer the questions about the exemptions sheet in the panel above.");
    assert.equal(buildBlockedReason({ ...ok, modeBlock: true }), "Fix the data-mode mismatch before building.");
    assert.equal(buildBlockedReason({ ...ok, resultFailed: true }), "Fix errors before building.");
    // after a blocked convert the slots are empty: no longer "Add files above" with the workbooks still staged
    assert.equal(buildBlockedReason({ ...ok, hasSchoolStaged: false }), "Add files above, then Build schedule.");
  });
  it("points at a list only while one is on the page (round 8.1 review)", () => {
    // after a page change, or Dismiss, the failed convert's error and groups are gone: nothing is "listed above"
    const failed = { ...ok, convertFailed: true, leftOut: 0, problemsShown: false };
    assert.equal(
      buildBlockedReason(failed),
      "The last convert of these files found problems. Press Convert only to see them again, or choose a fixed file.",
    );
    assert.doesNotMatch(buildBlockedReason({ ...ok, convertFailed: true }), /listed above/);
    assert.match(buildBlockedReason({ ...failed, problemsShown: true }), /\(listed above\)/);
    // a left-out count says how many, whether or not the list is still there
    assert.match(buildBlockedReason({ ...failed, leftOut: 2 }), /^2 students have no program on the Master sheet\./);
  });
});

describe("the students \"Fix the Master sheet first\" stopped at (round 8.1 review)", () => {
  const leftOut = { type: MISSING_PROGRAM, label: "Rows without a program", count: 3, message: "", examples: [], level: "error" };
  const wrong = { type: "error", label: "Wrong file", count: 1, message: "This is not the Master sheet.", examples: [], level: "error" };
  const gate = {
    termOpen: true,
    canValidate: false,
    hasSchoolStaged: true,
    hasSavedDataset: false,
    slotsFilled: false,
    convertFailed: true,
    programCodesPending: 0,
    resultFailed: false,
    modeBlock: false,
    choicesSaving: false,
  };
  it("comes from the groups on the page, else from session memory, and is 0 for any other failure", () => {
    assert.equal(leftOutStopCount(true, [leftOut], 0), 3);
    assert.equal(leftOutStopCount(true, [leftOut], 7), 3, "the groups on the page win");
    assert.equal(leftOutStopCount(true, [], 2), 2, "after a page change the groups are gone");
    assert.equal(leftOutStopCount(true, [wrong, leftOut], 2), 0, "a wrong file is not a left-out stop");
    assert.equal(leftOutStopCount(false, [leftOut], 2), 0);
  });
  it("survives a page change: the declined convert saves no snapshot, the count stays in memory", async () => {
    const { forgetConvert, markConvertFailed, rememberConvert } = await import("../app/(app)/upload/prepare.ts");
    const { clearConvertSnapshot, clearSession, loadConvertSnapshot, memory } = await import("./session.ts");
    forgetConvert(); // a workbook was staged (stageSchoolFile)
    clearConvertSnapshot();
    markConvertFailed(2); // the convert asked, and the answer was "Fix the Master sheet first"
    // the page opens again: no snapshot, so no groups and no error box
    const groups = loadConvertSnapshot("test0004-term")?.groups ?? [];
    assert.deepEqual(groups, []);
    const leftOutNow = leftOutStopCount(memory.convertFailed, groups, memory.leftOutStop);
    assert.equal(
      buildBlockedReason({ ...gate, convertFailed: memory.convertFailed, leftOut: leftOutNow, problemsShown: false }),
      "2 students have no program on the Master sheet. Fill it in, save the file and choose it again.",
    );
    markConvertFailed(); // a later convert failed for another reason: no count
    assert.equal(memory.leftOutStop, 0);
    markConvertFailed(2);
    rememberConvert("master_sheet=m.xlsx|10|2", []); // a convert went through
    assert.equal(memory.leftOutStop, 0);
    markConvertFailed(2);
    forgetConvert(); // a workbook changed
    assert.equal(memory.leftOutStop, 0);
    markConvertFailed(2);
    clearSession(); // sign-out and term change
    assert.equal(memory.leftOutStop, 0);
  });
});

describe("convertGate (round 8.1, B1)", () => {
  const sig = "master_sheet=Master.xlsx|10|1";
  const leftOut = {
    type: "missing_program",
    label: "Rows without a program",
    count: 2,
    message: "2 student rows have no program/track and were left out (rows 3, 5)",
    examples: [
      "master sheet row 3: test0002 has no program / track; row left out",
      "master sheet row 5: test0004 has no program / track; row left out",
    ],
    level: "error",
  };
  const tba = { type: "tba", label: "TBA meeting skipped", count: 1, message: "1 TBA meeting(s) skipped; not invented.", examples: [], level: "warn" };
  it("engine errors block as before, whatever else the convert found", () => {
    const errors = ["Master sheet: no Students tab found"];
    const g = convertGate({ errors, warningGroups: [{ type: "error", label: "Errors", count: 1, message: "1 error(s)", examples: errors, level: "error" }, leftOut] }, null, sig);
    assert.deepEqual(g, { block: errors, ask: null });
  });
  it("another error-level group blocks with its message", () => {
    const wrong = { type: "error", label: "Wrong file", count: 1, message: "This is not the Master sheet.", examples: [], level: "error" };
    assert.deepEqual(convertGate({ errors: [], warningGroups: [wrong, leftOut] }, null, sig), { block: ["This is not the Master sheet."], ask: null });
  });
  it("rows without a program are asked about, not blocked", () => {
    assert.deepEqual(convertGate({ errors: [], warningGroups: [tba, leftOut] }, null, sig), { block: null, ask: leftOut });
  });
  it("once agreed for these workbooks it goes on; a changed workbook asks again", () => {
    assert.deepEqual(convertGate({ errors: [], warningGroups: [leftOut] }, sig, sig), { block: null, ask: null });
    assert.deepEqual(convertGate({ errors: [], warningGroups: [leftOut] }, sig, "master_sheet=Master.xlsx|10|2"), { block: null, ask: leftOut });
  });
  it("a convert with warnings only goes on without a question", () => {
    assert.deepEqual(convertGate({ errors: [], warningGroups: [tba] }, null, sig), { block: null, ask: null });
    assert.deepEqual(convertGate({ errors: [] }, null, sig), { block: null, ask: null });
  });
  it("the question names the students by row and ID, capped, with the two answers", () => {
    assert.deepEqual(leftOutQuestion(leftOut), {
      title: "2 students have no program",
      body: "They will be left out of this schedule.\nRow 3: test0002\nRow 5: test0004",
      confirmLabel: "Build without them",
      cancelLabel: "Fix the Master sheet first",
    });
    const many = {
      count: 9,
      message: "",
      examples: [2, 3, 4, 5, 6].map((n) => `master sheet row ${n}: test00${n}0 has no program / track; row left out`),
    };
    const q = leftOutQuestion(many);
    assert.equal(q.title, "9 students have no program");
    assert.equal(q.body.split("\n").length, 7);
    assert.match(q.body, /Row 6: test0060\nand 4 more$/);
    assert.equal(leftOutQuestion({ count: 1, message: "", examples: ["master sheet row 4: no program / track; row left out"] }).title, "1 student has no program");
    assert.equal(leftOutRow("master sheet row 4: no program / track; row left out"), "Row 4"); // a placeholder row
    assert.equal(leftOutRow("something else"), "something else");
  });
  it("the left-out lines are kept in the dataset's import report, so Results shows them", () => {
    assert.ok(REPORT_WORTHY.test("master sheet row 3: test0002 has no program / track; row left out"));
    assert.ok(REPORT_WORTHY.test("unknown section 10-601 A (student placement; not invented)"));
    assert.ok(!REPORT_WORTHY.test("Room capacity: 11 room(s) joined onto section seat limits."));
  });
});

describe("Build's course-choice step (2026-11-20: no 'which default' question)", () => {
  it("goes on when no pick is saving: an undecided either-or cell takes the first course by default", () => {
    assert.equal(choicesStepStop(false), null);
  });
  it("waits only for an optional override pick that is still saving, so the pick reaches this build", () => {
    assert.deepEqual(choicesStepStop(true), { note: PICK_SAVING_NOTE, replacePanel: false });
    assert.equal(PICK_SAVING_NOTE, "A course choice is still saving. Press Build schedule again once it is saved.");
  });
});

describe("canOpenRunSettings", () => {
  const ready = {
    resultOk: true,
    modeBlock: false,
    choicesSaving: false,
    programCodesPending: 0,
    convertFailed: false,
    needsConvert: false,
  };
  it("opens once the check passed and nothing waits", () => {
    assert.equal(canOpenRunSettings(ready), true);
  });
  it("waits for the program codes, a failed or out-of-date convert, a sheet question and a pick still saving, as Build does (an undecided choice no longer waits)", () => {
    assert.equal(canOpenRunSettings({ ...ready, programCodesPending: 1 }), false);
    assert.equal(canOpenRunSettings({ ...ready, sheetPending: true }), false);
    assert.equal(canOpenRunSettings({ ...ready, convertFailed: true }), false);
    assert.equal(canOpenRunSettings({ ...ready, needsConvert: true }), false);
    assert.equal(canOpenRunSettings({ ...ready, choicesSaving: true }), false);
    assert.equal(canOpenRunSettings({ ...ready, modeBlock: true }), false);
    assert.equal(canOpenRunSettings({ ...ready, resultOk: false }), false);
  });
});

describe("list caps", () => {
  it("spells out at most ten items", () => {
    const items = Array.from({ length: 12 }, (_, i) => `h${i}`);
    assert.equal(capList(items.slice(0, 3)), "h0, h1, h2");
    assert.equal(capList(items), "h0, h1, h2, h3, h4, h5, h6, h7, h8, h9 and 2 more");
  });
  it("caps a long list inside a sentence and keeps the words around it", () => {
    const headers = Array.from({ length: 70 }, (_, i) => `col_${i}`);
    const text = `Students tab: no Andrew ID column among ${headers.join(", ")}. Expected andrew_id or email.`;
    const capped = capListsInText(text);
    assert.match(capped, /^Students tab: no Andrew ID column among col_0, col_1/);
    assert.match(capped, / col_9 and 60 more\. Expected andrew_id or email\.$/);
    assert.ok(!capped.includes("col_10,"));
    const short = "Found the tabs courses, Students and EXEMPT.";
    assert.equal(capListsInText(short), short);
  });
});

describe("replace dialog", () => {
  const meta = (...shas) => ({ inputs: Object.fromEntries(shas.map((s, i) => [`k${i}`, { sha256: s }])) });
  it("skips the question only when the checked files are the ones on file", () => {
    const prepared = [
      { kind: "sections", sha256: "aaa" },
      { kind: "students", sha256: "bbb" },
    ];
    assert.equal(sameInputHashes(prepared, meta("bbb", "aaa")), true);
    assert.equal(sameInputHashes(prepared, meta("aaa", "ccc")), false);
    assert.equal(sameInputHashes(prepared, meta("aaa")), false);
    assert.equal(sameInputHashes(prepared, undefined), false);
    assert.equal(sameInputHashes([], meta("aaa")), false);
  });
  it("says what is on file against what the new files hold", () => {
    assert.equal(
      replaceDatasetBody({ students: 600, sections: 80, programs: 9 }, { students: 612, sections: 80, programs: 9 }),
      "Saved: 600 students · 80 sections · 9 programs → New: 612 · 80 · 9. Existing runs are kept.",
    );
  });
});

describe("OLE files", () => {
  it("recognises a password-protected workbook or an old .xls by its first bytes", () => {
    assert.equal(isOleFile(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])), true);
    assert.equal(isOleFile(Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0])), false);
    assert.equal(isOleFile(Uint8Array.from([0xd0, 0xcf])), false);
    assert.match(OLE_MESSAGE, /password-protected or an old \.xls/);
  });
});

describe("the left-out answer in session memory (round 8.1, B1)", () => {
  it("is kept for one set of workbooks and forgotten when a workbook changes or the session is cleared", async () => {
    const { acknowledgeLeftOut, acknowledgeTermHints, forgetConvert } = await import("../app/(app)/upload/prepare.ts");
    const { clearSession, memory } = await import("./session.ts");
    const sig = convertSignature({ master_sheet: file("m.xlsx") });
    acknowledgeLeftOut(sig);
    acknowledgeTermHints(sig);
    assert.equal(memory.leftOutAckFor, sig);
    assert.equal(memory.termHintAckFor, sig);
    forgetConvert(); // a school workbook changed (stageSchoolFile)
    assert.equal(memory.leftOutAckFor, null);
    assert.equal(memory.termHintAckFor, null);
    acknowledgeLeftOut(sig);
    acknowledgeTermHints(sig);
    clearSession(); // sign-out and term change
    assert.equal(memory.leftOutAckFor, null);
    assert.equal(memory.termHintAckFor, null);
  });
});

describe("the fake demo workbooks (round 9, QA D8)", () => {
  it("are offered only on a Test term or a demo-data term; a real, legacy or unknown mode hides them", () => {
    assert.equal(offersDemoWorkbooks("test"), true);
    assert.equal(offersDemoWorkbooks("synthetic"), true);
    for (const mode of ["real", "anonymized", undefined, null, "", "practice"]) assert.equal(offersDemoWorkbooks(mode), false, String(mode));
  });
  it("the Upload page draws the button and runs the loader only when offered", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync(new URL("../app/(app)/upload/page.tsx", import.meta.url), "utf8");
    assert.match(page, /\{offersDemoWorkbooks\(term\.dataMode\) && \(\s*<p className="small">\s*<Button[^>]*onClick=\{\(\) => void loadFakeSchoolFiles\(\)\}>\s*Load fake demo workbooks/);
    assert.match(page, /async function loadFakeSchoolFiles\(\) \{\s*if \(!offersDemoWorkbooks\(term\.dataMode\)\) return;/);
    assert.equal(page.match(/Load fake demo workbooks/g)?.length, 1, "one button, inside the gate");
  });
});

// ---------- 2026-11-08 (PR #131 test report): Convert only, then 02 Build ----------
// 2026-11-14 (PR #132 review): one model (session.ts): the check notes what the save would send createDataset, what
// was saved or kept is remembered apart, errors and empty slots read as unsaved, an engine failure keeps what was known
describe("files on Upload but not saved", () => {
  it("is noted by every check, resolved by a save or a Cancel, and read by Build and the Dashboard reactively and at the click", () => {
    const page = readFileSync(new URL("../app/(app)/upload/page.tsx", import.meta.url), "utf8");
    assert.match(page, /memory\.validate = res;\s+if \(!res\.ok \|\| !res\.dataset\) noteUnchecked\(term\.id\);\s+else \{\s+const fingerprint = await saveFingerprint\(res\.dataset, term\.id\);[^\n]*\n\s+if \(isLatest\(mine\)\) noteChecked\(term\.id, fingerprint\);/, "a check with errors is unsaved; one with none is noted as the save would send it");
    assert.match(page, /function saveFingerprint\(dataset: Dataset, termId: string\): Promise<string> \{\s+const rooms = memory\.convertedFrom \? loadConvertSnapshot\(termId\)\?\.rooms : undefined;\s+return datasetFingerprint\(\{ dataset: rooms \? \{ \.\.\.dataset, rooms \} : dataset, masterSeed: scheduleMemoryFor\(termId\)\?\.rows \}\);/, "the convert's rooms and the Master letters, as createDataset receives them");
    assert.equal(page.match(/datasetFingerprint\(/g)?.length, 1, "one place makes the fingerprint for the check and the save");
    assert.match(page, /memory\.validate = null;\s+(\/\/[^\n]*\n\s+)?if \(uploadedFiles\.size\) noteUnchecked\(term\.id\);\s+else forgetCheck\(\);/, "a slot still empty is unsaved; nothing staged warns of nothing");
    assert.match(page, /asked = true;\s+const res = await api\.engine\("validate", req\);/);
    // 2026-11-14 (PR #132 re-review): an edit's check makes the files unsaved before it asks; only a re-check of the
    // same files keeps what was known through an engine or network failure
    assert.match(page, /const recheck = opts\?\.recheck === true;\s+const mine = nextRequest\(\);\s+if \(!recheck && uploadedFiles\.size\) noteUnchecked\(term\.id\);/, "an edit: unsaved until its check answers");
    assert.match(page, /setError\(message\(e\)\);\s+setCheckFailed\(asked\);\s+(\/\/[^\n]*\n\s+)*const pending = memory\.checkedData\?\.termId === term\.id && memory\.checkedData\.fingerprint === null;\s+if \(!asked \|\| !recheck \|\| pending\) \{\s+noteUnchecked\(term\.id\);\s+(\/\/[^\n]*\n\s+)*setResult\(null\);\s+setPrepared\(\[\]\);\s+memory\.validate = null;\s+\}\s+\}/, "a file that could not be read, an edit's check that failed, or a re-check that replaced one still running is unsaved and its old result goes; a re-check's engine failure keeps what was known only when the last check answered for the same files");
    // 2026-11-14 (PR #132 fourth review): one rule for every input change: unsaved, and no stored result of the files
    // before it, from the moment it is made; the result Open Build settings saves is the record's, read at the click
    assert.match(page, /if \(!recheck && uploadedFiles\.size\) noteUnchecked\(term\.id\);\s+(\/\/[^\n]*\n\s+)*if \(!recheck\) memory\.validate = null;/, "Upload opened again mid-check starts with no result of the files before the edit");
    assert.match(page, /rememberConvert\(signature, filled\);\s+noteUnchecked\(term\.id\);[^\n]*\n\s+(\/\/[^\n]*\n\s+)*setResult\(null\);\s+setPrepared\(\[\]\);/, "a convert drops the result of the slots before it");
    assert.match(page, /async function proceedToRun\(\) \{\s+(\/\/[^\n]*\n\s+)*if \(!canOpenRun [^\n]*\n\s+(\/\/[^\n]*\n\s+)*const rec = memory\.checkedData;\s+if \(rec\?\.termId !== term\.id \|\| rec\.fingerprint === null\) \{\s+setError\([^\n]*\n\s+return;\s+\}\s+setBusy\("save"\);/, "Open Build settings saves only a result the record says is the last answer for the files on screen");
    assert.match(page, /const doneBusy = \(\) => setBusy\(\(b\) => \(b === "validate" \? null : b\)\);/, "a re-check never clears a build's, a save's or a store's busy");
    assert.match(page, /if \(manageBusy\) setBusy\(\(b\) => b \?\? "validate"\);/, "nor replaces it");
    assert.match(page, /const canRetryCheck = checkFailed && !hasSchoolStaged && canValidate\(term\);/);
    assert.match(page, /: canRetryCheck\s+\? <>[\s\S]{0,200}<Button size="sm" variant="ghost" onClick=\{\(\) => void validate\(\{ recheck: true \}\)\} disabled=\{busy !== null\}>\s+Check again/, "a failed check is offered again, the same files");
    assert.match(page, /void validate\(\{ recheck: true \}\);[^\n]*\n\s+\}, \[validate\]\);/, "Upload opened again re-checks the files as they were left");
    assert.match(page, /const programsKey = JSON\.stringify\(term\.programs\);[\s\S]{0,8000}\n\s+\[term\.id, term\.dataMode, programsKey\],\n\s+\);/, "only the term fields the check reads start a re-check: a save or a build refreshing the term list does not");
    assert.equal(page.match(/validate\(\{ manageBusy: false, recheck: true \}\)/g)?.length, 2, "Build's own check and the Store panel's re-check the same files");
    assert.equal(page.match(/recheck: true/g)?.length, 5, "no edit passes recheck (Check again re-checks the same files)");
    // 2026-11-14 (PR #132 third review): the last workbook removed re-checks the slots left, so saved files read as saved
    assert.match(page, /stageSchoolFile\(key, file\);\s+if \(previous && file\) setNote\([^\n]*\n\s+(\/\/[^\n]*\n\s+)*if \(!file && !schoolWorkbookFiles\.size && canValidate\(term\)\) void validate\(\{ recheck: true \}\);/, "the slots left checked again once no workbook is staged");
    assert.doesNotMatch(page, /memory\.checkedData = /, "the page writes the record only through session.ts, which tells Build and the Dashboard");
    assert.match(page, /rememberConvert\(signature, filled\);\s+noteUnchecked\(term\.id\);/, "a convert's slots are unsaved until their check answers");
    assert.match(page, /const seedRows = scheduleMemoryFor\(term\.id\)\?\.rows;\s+const \{ datasetId \} = await api\.createDataset\(term\.id, \{\s+dataset,[\s\S]{0,200}\.\.\.\(seedRows\?\.length \? \{ masterSeed: seedRows \} : \{\}\),/, "the seed the fingerprint reads is the one saved");
    assert.match(page, /if \(!ok\) \{\s+(\/\/[^\n]*\n\s+)*noteResolved\(term\.id, await saveFingerprint\(validated\.dataset, term\.id\), term\.latestDatasetId, true\);\s+throw new Error\("Upload cancelled/, "Cancel at Replace keeps the saved dataset on purpose, beside what was saved and the latest dataset it kept");
    assert.match(page, /noteResolved\(term\.id, await saveFingerprint\(validated\.dataset, term\.id\), datasetId\);[^\n]*\n\s+(\/\/[^\n]*\n\s+)*mergeTerm\(\{ id: term\.id, latestDatasetId: datasetId, programs: dataset\.programs, programsInScope: \[\] \}\);[^\n]*\n\s+await refreshTerms\(\);\s+return \{ datasetId, dataset, sheetWaiting \};/, "a save resolves what createDataset received, as the dataset it returned, and this tab's term says it is the latest");
    assert.doesNotMatch(page, /await saveDatasetFrom\([^\n]*\n\s+await refreshTerms\(\);/, "every caller gets the term from the save (the Store panel too), not each its own refresh");
    const prep = readFileSync(new URL("../app/(app)/upload/prepare.ts", import.meta.url), "utf8");
    assert.match(prep, /memory\.validate = null;\s+forgetCheck\(\);/, "a failed convert: the workbooks still staged read as unsaved");
    assert.match(prep, /const fromConvert = memory\.convertedFrom !== null \|\| memory\.bundleExtras !== null \|\| memory\.convertFailed;\s+const removed = invalidateConvert\(memory, uploadedFiles\);/, "what the check read from a convert, before it goes");
    assert.match(prep, /nextRequest\(\);\s+(\/\/[^\n]*\n\s+)*if \(!uploadedFiles\.size \|\| !draft\.termId\) forgetCheck\(\);\s+else if \(fromConvert \|\| removed\.length\) noteUnchecked\(draft\.termId\);\s+return removed;/, "a changed workbook: slots filled by hand are unsaved when the convert's slots, rooms or seed went; nothing staged warns of nothing");
    assert.match(prep, /export \{ isLatest, nextRequest \};/, "one request sequence, session.ts's");
    const session = readFileSync(new URL("./session.ts", import.meta.url), "utf8");
    assert.match(session, /memory\.validate = null;\s+memory\.checkedData = null;\s+resolvedChecks\.clear\(\);/, "sign-out and a term change forget it");
    assert.match(session, /\n  requestSeq\+\+;[^\n]*\n  uploadedFiles\.clear\(\);/, "and drop a check still running for the term or account forgotten");
    const run = readFileSync(new URL("../app/(app)/run/page.tsx", import.meta.url), "utf8");
    assert.match(run, /const unsaved = useCheckedButUnsaved\(term\.id, term\.latestDatasetId\);/, "a check that lands after the page drew counts at once, against the dataset Build builds from");
    assert.match(run, /if \(!ds \|\| !datasetId\) return;\s+(\/\/[^\n]*\n\s+)?if \(checkedButUnsaved\(term\.id, term\.latestDatasetId\)\) \{\s+router\.push\("\/upload"\);\s+return;\s+\}/, "read again at the click");
    assert.match(run, /title="Files on Upload not saved yet"/);
    assert.match(run, /\{!datasetId && !unsaved && \(\s*<Notice/, "one notice at a time");
    assert.match(run, /disabled=\{!ds \|\| unsaved \|\|/, "Build never runs on the older dataset");
    assert.match(run, /if \(!latest \|\| latest === datasetId\) throw e;\s+(\/\/[^\n]*\n\s+)*result = undefined;\s+setPhase\(\{ kind: "run" \}\);\s+(\/\/[^\n]*\n\s+)*if \(checkedButUnsaved\(term\.id, latest\)\) \{\s+showToast\([^\n]*\n\s+setPhase\(\{ kind: "idle" \}\);\s+router\.push\("\/upload"\);\s+return;\s+\}/, "a newer dataset saved during the build is read again before it is built from");
    assert.match(run, /are not it\. No run was saved\$\{opts\.accepted \? ` \(the \$\{plural\(opts\.accepted, "room decision"\)\} you accepted/, "and the room decisions accepted before it were saved, as every other stop says");
    const dash = readFileSync(new URL("../app/(app)/page.tsx", import.meta.url), "utf8");
    assert.match(dash, /const unsavedHere = useCheckedButUnsaved\(term\.id, term\.latestDatasetId\);\s+const unsavedCheck = term\.status === "open" && unsavedHere;/, "the hook on every render");
    assert.match(dash, /const readyToBuild = term\.status === "open" && !!term\.latestDatasetId && !run && !unsavedCheck;/, "no one-click Build from the older dataset");
    assert.match(dash, /unsavedCheck\s+\? \["Save the files on Upload", "\/upload"\]/);
    assert.match(dash, /if \(!latest \|\| latest === term\.latestDatasetId\) throw e;\s+(\/\/[^\n]*\n\s+)*if \(checkedButUnsaved\(term\.id, latest\)\) \{\s+showToast\([^\n]*\n\s+setBuilding\(false\);\s+setStage\(null\);\s+setBuildStartedAt\(null\);\s+router\.push\("\/upload"\);\s+return;\s+\}/, "and on the Dashboard");
    assert.match(dash, /async function buildScheduleNow\(\) \{\s+(\/\/[^\n]*\n\s+)?if \(!term\.latestDatasetId \|\| checkedButUnsaved\(term\.id, term\.latestDatasetId\)\) \{\s+router\.push\("\/upload"\);/, "read again at the click");
    assert.match(page, /if \(!latest \|\| latest === datasetId\) throw e;\s+(\/\/[^\n]*\n\s+)*if \(checkedButUnsaved\(term\.id, latest\)\) \{\s+setNote\(null\);[^\n]*\n\s+await refreshTerms\(\);[^\n]*\n\s+throw new Error\(/, "and on Upload: no run on the newer dataset while this page's files are not it");
  });
  // 2026-11-14 (PR #132 re-review): forgetConvert cleared the record even with slots filled by hand still staged
  it("a workbook staged and removed leaves the slots filled by hand unsaved, never as nothing staged", async () => {
    const { forgetConvert } = await import("../app/(app)/upload/prepare.ts");
    const S = await import("./session.ts");
    S.clearSession();
    S.memory.draft.termId = "t1";
    S.uploadedFiles.set("sections", { name: "sections.csv" }); // dropped straight into the slots
    S.uploadedFiles.set("students", { name: "students.csv" });
    S.noteChecked("t1", "fp-hand");
    S.noteResolved("t1", "fp-saved", "d1");
    assert.equal(S.checkedButUnsaved("t1", "d1"), true, "checked, not saved");
    forgetConvert(); // stageSchoolFile: a Room capacity workbook staged
    S.schoolWorkbookFiles.set("room_capacity", { name: "Rooms.xlsx" });
    assert.equal(S.checkedButUnsaved("t1", "d1"), true);
    forgetConvert(); // and removed again (the page then checks the slots left again; forgetConvert alone does not)
    S.schoolWorkbookFiles.delete("room_capacity");
    assert.equal(S.checkedButUnsaved("t1", "d1"), true, "the hand-filled slots are still not the saved data");
    assert.deepEqual([...S.uploadedFiles.keys()], ["sections", "students"], "no slot of a convert to empty");
    S.uploadedFiles.clear();
    forgetConvert();
    assert.equal(S.checkedButUnsaved("t1", "d1"), false, "nothing staged: nothing to warn about");
    S.clearSession();
  });
  // 2026-11-14 (PR #132 third review): forgetConvert made saved hand-filled slots unsaved though no convert had run
  it("a workbook staged and removed with no convert leaves saved files saved; a convert's slots, rooms or seed going makes them unsaved", async () => {
    const { forgetConvert, markConvertFailed } = await import("../app/(app)/upload/prepare.ts");
    const S = await import("./session.ts");
    S.clearSession();
    S.memory.draft.termId = "t1";
    for (const kind of ["sections", "students", "programs"]) S.uploadedFiles.set(kind, { name: `${kind}.csv` }); // by hand
    S.noteChecked("t1", "fp-A");
    S.noteResolved("t1", "fp-A", "dA"); // Open Build settings saved them
    assert.equal(S.checkedButUnsaved("t1", "dA"), false);
    forgetConvert(); // a stray workbook staged
    S.schoolWorkbookFiles.set("room_capacity", { name: "Rooms.xlsx" });
    assert.equal(S.checkedButUnsaved("t1", "dA"), true, "staged and not converted: Build would use the files saved before");
    forgetConvert(); // and removed without converting
    S.schoolWorkbookFiles.delete("room_capacity");
    assert.equal(S.checkedButUnsaved("t1", "dA"), false, "nothing the check reads changed: still the saved data");
    S.memory.convertedFrom = "room_capacity=Rooms.xlsx|1|1"; // a convert ran: its rooms ride on the save
    forgetConvert();
    assert.equal(S.checkedButUnsaved("t1", "dA"), true, "the convert's rooms went: unsaved until a check answers");
    S.noteChecked("t1", "fp-A");
    S.memory.bundleExtras = { seed: true }; // the convert's Master seed rides on the save
    forgetConvert();
    assert.equal(S.checkedButUnsaved("t1", "dA"), true, "the convert's seed went");
    S.noteChecked("t1", "fp-A");
    S.memory.convertedKinds = ["programs"]; // a slot the convert filled
    forgetConvert();
    assert.deepEqual([...S.uploadedFiles.keys()], ["sections", "students"]);
    assert.equal(S.checkedButUnsaved("t1", "dA"), true, "the convert's slot went");
    S.uploadedFiles.set("programs", { name: "programs.csv" });
    S.noteChecked("t1", "fp-A");
    S.schoolWorkbookFiles.set("master_sheet", { name: "Master.xlsx" });
    markConvertFailed();
    assert.equal(S.checkedButUnsaved("t1", "dA"), true, "a failed convert with its workbook still staged");
    forgetConvert(); // the workbook removed
    S.schoolWorkbookFiles.delete("master_sheet");
    assert.equal(S.checkedButUnsaved("t1", "dA"), true, "after a failed convert the record was forgotten: unsaved until a check answers");
    S.clearSession();
  });
  // 2026-11-14 (PR #132 final verify): a check that read the hand-filled slots answered after Build's convert, and
  // Open Build settings saved it as the convert's files
  it("a convert drops the answer of a check still running on the slots before it", async () => {
    const { isLatest, nextRequest, rememberConvert } = await import("../app/(app)/upload/prepare.ts");
    const S = await import("./session.ts");
    S.clearSession();
    const mine = nextRequest(); // a check started (the term list refreshed during Build's convert)
    rememberConvert("master_sheet=m.xlsx|10|2", ["sections", "students"]);
    assert.equal(isLatest(mine), false, "its answer is not the latest");
    S.clearSession();
  });
});

// 2026-11-20 (the owner: Erin does not need notes about classes no program uses)
describe("the convert's inventory marks and the build's acknowledged warnings", async () => {
  const { convertLineAbouts, convertReportIssues, groupsWithMarks, shownFirst } = await import("../app/(app)/upload/upload-state.ts");
  const TBA = "master courses row 8: 90-700 A is TBA; kept with no meeting time (placeable; never a time conflict; listed as TBA)";
  const OURS = "master courses row 113: 93-861 A is TBA; kept with no meeting time (placeable; never a time conflict; listed as TBA)";
  const UNKNOWN = "unknown section 10-601 A (student placement; not invented)";
  const res = {
    warnings: [TBA, UNKNOWN, OURS],
    inventory: [
      { message: TBA, kind: "tba", section: "90-700 A", room: "", sections: [] },
      { message: OURS, kind: "tba", section: "93-861 A", room: "", sections: [] },
      { message: "not a line", kind: "student", section: "x" },
    ],
    warningGroups: [
      { type: "error", label: "Errors", count: 1, message: "1 error(s)", examples: ["e"], level: "error" },
      { type: "unknown_section", label: "Unknown section", count: 1, message: "m", examples: [UNKNOWN], level: "warn", members: [1] },
      { type: "tba", label: "Meeting time TBA", count: 2, message: "2 offering(s)", examples: [TBA, OURS], level: "warn", members: [0, 2] },
    ],
  };
  it("each convert line gets its mark, matched on the line as shown; the rest none", () => {
    assert.deepEqual(convertLineAbouts(res, ["Room note", TBA, UNKNOWN, OURS]), [null, { kind: "tba", section: "90-700 A" }, null, { kind: "tba", section: "93-861 A" }]);
    assert.deepEqual(convertLineAbouts({}, [TBA]), [null], "an older engine sends no marks");
  });
  it("each group carries one mark per line; the Errors group and a group with no members get none", () => {
    const groups = groupsWithMarks(res);
    assert.equal(groups[0].marks, undefined);
    assert.deepEqual(groups[1].marks, [null]);
    assert.deepEqual(groups[2].marks, [{ kind: "tba", section: "90-700 A" }, { kind: "tba", section: "93-861 A" }]);
    assert.ok(groups.every((g) => !("members" in g)));
    assert.deepEqual(groupsWithMarks({ ...res, inventory: undefined })[2].marks, undefined);
  });
  it("the import report keeps every worthy convert line with its mark, and the build acknowledges every line", () => {
    const lines = ["Room note", TBA, UNKNOWN, OURS];
    const issues = convertReportIssues(lines, convertLineAbouts(res, lines));
    assert.deepEqual(issues.map((i) => i.message), [TBA, UNKNOWN, OURS]);
    assert.deepEqual(issues[0].about, { kind: "tba", section: "90-700 A" });
    assert.equal("about" in issues[1], false);
    const use = new Set(["93-861", "10-601"]);
    const checked = [{ file: "sections", row: 8, message: "90-700 A has no meeting time yet (TBA); kept, never a time conflict", about: { kind: "tba", section: "90-700 A" } }];
    const all = shownFirst([...checked, ...issues], use);
    assert.equal(all.length, 4, "nothing is dropped");
    assert.deepEqual(all.map((i) => i.message), [UNKNOWN, OURS, checked[0].message, TBA], "the lines shown come first");
    assert.deepEqual(shownFirst([...checked, ...issues], null), [...checked, ...issues], "no programs: the order as before");
  });
});

describe("Upload folds only after a check, and counts what it shows", () => {
  const page = readFileSync(new URL("../app/(app)/upload/page.tsx", import.meta.url), "utf8");
  it("the classes the programs use come from the checked dataset and the Master rows; before a check nothing folds", () => {
    assert.match(page, /const programUse = result\?\.dataset \? programCourses\(result\.dataset, schedule\?\.rows \?\? \[\]\) : null;/);
  });
  it("panel 3 groups and counts the lines shown, with the folded ones in one closed row and every line acknowledged", () => {
    assert.match(page, /collapseWarnings\(checkFold\.shown\.map\(\(w\) => w\.message\)\)/);
    assert.match(page, /const warnings = checkFold\.shown\.length;/);
    assert.match(page, /of them about classes no program uses/);
    assert.match(page, /shownFirst\(\s*\[\.\.\.validated\.warnings, \.\.\.browserNotes, \.\.\.convertNotes\]/);
  });
  it("panel 2 hides a group whose every line folds and lists the folded lines behind one closed line", () => {
    assert.match(page, /foldGroup\(g, programUse\)/);
    assert.match(page, /\.filter\(\(\{ f \}\) => !f\.hidden\)/);
    assert.match(page, /foldSummary\(bundleFold\.folded\.length\)/);
  });
});
