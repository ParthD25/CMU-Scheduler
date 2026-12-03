// node --test src/lib/problem-pages.test.mjs — the problem tables (the owner's direction, 2026-10-29): every problem
// count opens a table grouped by pattern with "Override, that's OK" and "Let me fix". 2026-11-05 (the Builder's
// decision 1): a build never saves a Monday-to-Thursday clash; kept Master letters that clash are a question before
// the engine runs ("Section letters that clash": Build / Back), one side is left to the scheduler, and there is no
// "Save anyway, I accept these" anywhere. Source pins on the pages (production-labels style) plus the column headers
// the owner specified.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const count = (src, re) => (src.match(new RegExp(re.source, "g")) ?? []).length;

test("Dashboard: figures and checklist rows open the table, acknowledgements are read by run, activity says what was acknowledged", () => {
  const page = read("../app/(app)/page.tsx");
  assert.match(page, /setOpen\("conflict"\)|setOpen\(kind\)/);
  assert.match(page, /figureValue\("conflict", conflictsOpen/);
  assert.match(page, /figureValue\("unplaced", unplacedOpen/);
  // 2026-11-09: two figures, rooms past their seats apart from sections past their max (both open the over-max table)
  assert.match(page, /figureValue\("over_max", roomsOpen, "rooms over their seats"\)/);
  assert.match(page, /figureValue\("over_max", sectionsOpen, "sections over the max"\)/);
  assert.match(page, /<ProblemsDialog/);
  assert.match(page, /\{clashingLettersDialog\}/);
  assert.match(page, /onClashingLetters: askClashingLetters,/);
  assert.match(page, /e instanceof BuildBackedOut/);
  assert.doesNotMatch(page, /ConflictsPending|Save anyway/);
  assert.match(page, /acksFromEvents\(events, headRunId\)/);
  assert.doesNotMatch(page, /e\.versionId === headVersionId/, "acknowledgements belong to the run, not one version");
  assert.doesNotMatch(page, /Fix each one in Review before exporting/, "no dead end: the list opens");
  assert.match(page, /Open the list to fix each one or accept it/);
  assert.match(page, /openCount\(/);
  assert.match(page, /allAcknowledged\(problems, "conflict"\)/);
  assert.match(page, /acknowledged \{ackItemWords\(str\(m\.item\)\)\}/);
  assert.match(page, /item: id \}\)/, "the ack posts the pattern's id");
  // the pinned literals of the other page checks stay (over-max-figure.test.mjs, production-labels.test.mjs)
  assert.match(page, /overMaxFigure\(ds\.sections, head\.assignments, ds\.recordsMax\)/); // with the marker: the typed max (PR #131 review, Codex)
  assert.match(page, /id: "check-data"/);
});

test("Results: the anchors stay, three problem tables, the audit log is read once, the over-max table is linked from the figure's sub", () => {
  const page = read("../app/(app)/results/page.tsx");
  assert.match(page, /<section id="overrides" aria-label="Flagged overrides"/);
  assert.match(page, /<section id="unplaced" aria-label="Needs attention details"/);
  assert.match(page, /<section id="over-max" aria-label="Over the max or a room's seats"/);
  assert.ok(count(page, /<ProblemTable /) >= 4, "conflicts, unplaced, over the max and warnings");
  assert.match(page, /runEvents\.load\(term\.id, \[run\.id\]\)/); // PR Q: the run's own events, never the whole log
  assert.match(page, /acksFromEvents\(events, run\.id\)/);
  assert.match(page, /empty="Every request was placed\."/);
  for (const kind of ["conflict", "unplaced", "over_max", "warning"]) assert.match(page, new RegExp(`<ProblemTable kind="${kind}"`), "the table knows its kind when empty");
  assert.match(page, /value=\{overFigure\.over\.length\}/, "the over-max figure counts what it lists (over-max-figure.test.mjs)");
  assert.match(page, /<a href="#over-max">/);
  assert.match(page, /<a href="#overrides"/);
  assert.doesNotMatch(page, /flaggedConflicts|function Fix\(/, "the row rules live in lib/problems.ts");
});

test("Upload and the Dashboard: clashing locked letters are a question before the engine runs (Build / Back); no Save anyway anywhere", () => {
  const upload = read("../app/(app)/upload/page.tsx");
  assert.match(upload, /onClashingLetters: askClashingLetters,/);
  assert.match(upload, /\{clashingLettersDialog\}/);
  assert.match(upload, /e instanceof BuildBackedOut/);
  assert.doesNotMatch(upload, /ConflictsPending|Save anyway/);
  const dialog = read("../components/ClashingLettersDialog.tsx");
  assert.match(dialog, /Section letters that clash/);
  assert.match(dialog, />\s*Build\s*<\/Button>/);
  assert.match(dialog, />\s*Back\s*<\/Button>/);
  for (const header of ["Students", "Left to the scheduler", "Stays locked", "What overlaps", "Fits elsewhere"]) assert.match(dialog, new RegExp(`header: "${header}"`));
  assert.match(dialog, /Nothing is built yet, and a time conflict is never saved\./);
  assert.match(dialog, /\{r\.alternates\}/, "each student's line names the sections of the course that fit");
  assert.match(dialog, /export function useClashingLetters\(\)/);
  assert.doesNotMatch(dialog, /I accept these|saveBuilt|postAudit|allowConflicts|Let me fix|Override/, "an informative question, not a conflicts table");
  assert.doesNotMatch(dialog.replace(/^\/\/.*$/gm, ""), /Save anyway/, "no Save anyway outside the comment that says there is none");
  assert.doesNotMatch(dialog, /Run #|run\.number/, "no run numbers in the dialog");
  assert.throws(() => read("../components/ConflictsPendingDialog.tsx"), "the old dialog is gone");
  // the Run page releases a head's clashing locks the same way and says so in the run's warnings, through the steps
  // buildAndSaveRun uses (build-schedule.ts lockedStart / confirmReleased / lockedOutcome)
  const run = read("../app/(app)/run/page.tsx");
  assert.match(run, /const start = lockedStart\(\{ seed, head: base, keepLocks, dataset: runDs, programs: enginePrograms \}\);/);
  // EGM review (2026-11-11): the question is asked once; "Accept recommendations and build" asks it before the accept
  // (acceptThenBuild's confirm), so the build after it does not ask again (a retry from a newer upload does)
  assert.match(run, /await confirmReleased\(start, runDs, asked \? undefined : askClashingLetters\);/);
  assert.match(run, /await confirmReleased\(start, inputs\.dataset, askClashingLetters\);/);
  assert.match(run, /const locked = lockedOutcome\(start, answer, runDs\);/);
  assert.match(run, /\.\.\.locked\.warnings\]/);
  assert.match(run, /assignments: start\.assignments,\s+unplaced: start\.unplaced,/);
  // Results: the flagged-overrides panel no longer speaks of a Save anyway
  assert.doesNotMatch(read("../app/(app)/results/page.tsx"), /Save anyway/);
});

test("the Run page seeds a first build from the Master letters stored with the dataset and asks about clashing letters like the Dashboard (2026-11-06, the Builder's live QA, Set B)", () => {
  const run = read("../app/(app)/run/page.tsx");
  // the seed comes with the dataset (GET …/datasets/{id} masterSeed), kept in the page's data
  // 2026-11-20 (review): the page also keeps Erin's answers on Upload (`choices`) for 2. Policies
  assert.match(run, /setData\(\{ dataset: d\.dataset, masterSeed: masterSeedOf\(d\), datasets: list\.datasets, head, choices \}\)/);
  // a first build with Keep locked assignments on seeds from it; off, the letters are ignored; a rebuild never re-seeds
  assert.match(run, /built = await scheduleAndSave\(ds, datasetId, head, headRunId, keepLocks \? \(data\?\.masterSeed \?\? null\) : null\);/);
  assert.match(run, /keepLocks \? masterSeedOf\(freshData\) : null\);/, "the G01 retry seeds from the newer upload's own letters");
  // the counts of a seeded first build are posted like Upload's, and the toast says how many were kept
  assert.match(run, /\.\.\.\(locked\.seededFromMaster \? \{ seededFromMaster: locked\.seededFromMaster \} : \{\}\),/);
  assert.match(run, /kept: locked\.seeded \? locked\.kept : undefined/);
  assert.match(run, /reportBuildOutcome\(\{ ok: true, termName: term\.name, run, summary: run\.summary, \.\.\.\(built\.kept === undefined \? \{\} : \{ kept: built\.kept \}\) \}\);/);
  // the clashing-letters question, wired like the Dashboard: Back saves nothing and is treated like a Stop
  assert.match(run, /const \{ ask: askClashingLetters, dialog: clashingLettersDialog \} = useClashingLetters\(\);/);
  assert.match(run, /\{clashingLettersDialog\}/);
  assert.match(run, /if \(api\.stopped\(e\) \|\| e instanceof BuildBackedOut\) \{/);
  assert.doesNotMatch(run, /ConflictsPending|Save anyway|allowConflicts/);
  // the note mirrors Upload's: the Master letters will be locked on this first build
  assert.match(run, /read from the Master sheet's Students tab will be locked on this first build \(the office's own placements\); a rebuild keeps its own locks\./);
  assert.match(run, /are ignored: a fresh build\./);
  assert.match(run, /Nothing yet: first build, with the Master sheet's section letters locked/);
  assert.match(run, /\$\{plural\(masterRows, "Master sheet letter"\)\} \$\{keepLocks \? "locked" : "ignored"\}/);
  // the Dashboard and Upload's build of the saved dataset pass the stored seed too
  assert.match(read("../app/(app)/page.tsx"), /seed: head \? null : masterSeedOf\(saved\),/);
  const upload = read("../app/(app)/upload/page.tsx");
  assert.match(upload, /\.\.\.\(seedRows\?\.length \? \{ masterSeed: seedRows \} : \{\}\),/, "Upload posts the seed with the checked dataset");
  assert.match(upload, /memory\.prefilledPolicy === "keep" \? masterSeedOf\(saved\) : null\)/);
  // Results: the flagged-overrides panel no longer speaks of a Save anyway
  assert.doesNotMatch(read("../app/(app)/results/page.tsx"), /Save anyway/);
});

test("Review's move panel: the clash check reads the week after the chosen 'Also drop' (PR #131 review, Codex), never the raw preview", () => {
  const panel = read("../app/(app)/review/MovePanel.tsx");
  assert.match(panel, /const afterDrop = \(conflicts: readonly string\[\]\) => \(alsoDrop \? conflicts\.filter\(\(k\) => courseOfKey\(k\) !== alsoDrop\) : \[\.\.\.conflicts\]\);/);
  assert.match(panel, /const chosenConflicts = chosen \? afterDrop\(chosen\.conflicts\) : \[\];/);
  assert.match(panel, /const blocked = chosenConflicts\.length > 0;/);
  assert.doesNotMatch(panel, /verdict === "blocked";/, "blocked is never the unchanged preview's verdict");
  assert.match(panel, /const conflicts = afterDrop\(c\.conflicts\);\s*const isBlocked = conflicts\.length > 0;/, "each section row is rated after the drop too");
  assert.match(panel, /conflicts with \$\{chosenConflicts\.join\(", "\)\}/, "the refusal names the clashes that remain");
  // 2026-11-09: an exempt course is never saved either (the owner's rule). 2026-11-20 (re-pinned once; build plan 8.2
  // and 10): a full room is no longer in that list. It has its own tick, apart from the section-max tick, with the
  // room and its numbers shown before the save; Save waits for the tick, and the placement stays locked
  assert.match(panel, /if \(!dropping && !swapWith && \(blocked \|\| exemptBlocked\)\) return;/, "a remaining clash is still never saved");
  assert.match(panel, /if \(roomFull && !roomOk\) return;/, "a room past its seats is never saved without its own tick");
  assert.match(panel, /const risky = !dropping && !!chosen && overCap && !blocked && !roomFull;/, "the section-max tick is never shown for a room");
  assert.match(panel, /const pickedKey = !dropping && !swapWith && chosen \? chosen\.sectionKey : null;/);
  assert.match(panel, /const roomPushed = pickedKey \? movePushes\(dataset, version\.assignments, aid, course, pickedKey, alsoDrop \|\| null\) : \[\];/, "the rows as they would be saved, Also drop applied");
  assert.match(panel, /<input type="checkbox" checked=\{roomOk\} onChange=\{\(e\) => setRoomOk\(e\.target\.checked\)\} disabled=\{!editable\} \/>\s*Yes, go past this room&apos;s seats/);
  assert.match(panel, /<input type="checkbox" checked=\{overOk\} onChange=\{\(e\) => setOverOk\(e\.target\.checked\)\} disabled=\{!editable\} \/>\s*Yes, put this section over its max/, "two ticks, two states");
  assert.match(panel, /title="This would put the room past its seats"/);
  assert.match(panel, /roomPushed\.map\(roomPushSentence\)\.join\(" "\)/, "the room and its numbers, before the save");
  assert.match(panel, /You can still save\. The room will show as OVER ROOM, and Mark final will ask about it\./);
  assert.match(panel, /This placement stays locked, so the next build keeps it\./);
  assert.match(panel, /const lockOn = lock \|\| \(roomFull && roomOk\);/);
  assert.match(panel, /lock: dropping \? false : lockOn,/);
  // each confirm in its own field: the engine op's flag and the server's keys for the room never ride on the max's
  assert.match(panel, /confirmOverCapacity: !dropping && overCap && overOk,\s*\/\/[^\n]*\n\s*confirmOverRoom: roomFull && roomOk,/);
  assert.match(panel, /\.\.\.\(roomFull && roomOk && roomPushed\.length \? \{ confirmOverRoom: roomPushed\.map\(roomPushKey\) \} : \{\}\),/);
  assert.match(panel, /\|\| \(risky && !overOk\) \|\| \(roomFull && !roomOk\)\}/, "the Save button waits for the room's tick");
  assert.match(panel, /`\$\{roomFull \? "Save past the room's seats to" : risky \? "Save over the max to" : verb\} section \$\{letter\}`/);
  assert.doesNotMatch(panel, /can't be confirmed away/);
  // Review's commit merges each confirm with its own field and has a button for the room's question
  const review = read("../app/(app)/review/page.tsx");
  assert.match(review, /over_room: "Save past the room's seats"/);
  assert.match(review, /const room = merge\(has\.confirmOverRoom, c\.confirmOverRoom\);/);
  assert.doesNotMatch(panel.replace(/^\s*\/\/.*$/gm, ""), /Save anyway/);
});

test("build-schedule.ts: a result that still clashes is refused before the save, released rows reach the warnings, a stopped build says so", () => {
  const src = read("./build-schedule.ts");
  assert.match(src, /const clashes = hardConflicts\(dataset, result\.assignments\);\s+if \(clashes\.length\) throw new Error\(clashingResultMessage\(clashes, \{ dataset, programs \}\)\);/);
  assert.match(src, /seedWarnings\(\{ \.\.\.seeded, kept \}, released, attention\) : releasedWarnings\(released, attention\)/);
  assert.match(src, /markReleasedUnplaced\(released, result, dataset, source\)/);
  assert.match(src, /if \(!go\) throw new BuildBackedOut\(\);/);
  assert.doesNotMatch(src, /allowConflicts|ConflictsPending|restoreUnplacedReleases/);
  assert.match(src, /The build stopped at its time limit while \$\{STOPPED_WORDS\[result\.stoppedEarly\]\}/);
  assert.match(src, /!\(e instanceof BuildBackedOut\) && !\(e instanceof RoomRecommendationsOpen\)\) \{\s+reportBuildOutcome/, "no failure toast when the user chose Back, nor when the Build page has recommendations to accept");
});

test("store.ts and types.ts: only a baseline run keeps its conflicts, allowConflicts is no longer read; a pattern id is an acknowledge item", () => {
  const store = read("./store.ts");
  assert.match(store, /checkAssignments\(body\.assignments, dataset, term, kind === "baseline"\)/);
  assert.doesNotMatch(store, /body\.allowConflicts/, "the flag is neither honoured nor recorded");
  assert.match(store, /if \(clashes\.length && !allowConflicts\) bad\(runConflictMessage\(clashes, ds, out\)\);/);
  assert.match(store, /isProblemId\(x\)/);
  const types = read("./types.ts");
  const createRun = types.slice(types.indexOf("export interface CreateRunBody"), types.indexOf("export type PatchRunBody"));
  assert.doesNotMatch(createRun, /allowConflicts\?: boolean;/, "allowConflicts is no longer a CreateRunBody field");
  assert.match(types, /item: PreflightCheckId \| ProblemId/);
});

test("ProblemTable: real buttons named by the pattern, students behind a <details>, accepted rows say so in words", () => {
  const src = read("../components/ProblemTable.tsx");
  assert.match(src, /aria-label=\{`Override, that's OK: \$\{g\.title\}`\}/);
  assert.match(src, /aria-label=\{`Let me fix: \$\{g\.title\}`\}/);
  assert.match(src, /<details>/);
  assert.match(src, /Accepted by \{local\(g\.acknowledged\.by\)\}, \{when\(g\.acknowledged\.at\)\}/, "one time format");
  // PR 4a.1: "Override all" covers the rows an override may accept, never a room
  assert.match(src, /const acceptable = open\.filter\(\(g\) => !g\.room\);/);
  assert.match(src, /Override all \{acceptable\.length\}/);
  // 2026-11-19 (build plan 8.2): a room row offers the override on the room's own id AND its fix; an accepted room
  // says who accepted it and that it is still over, and is still an open row (never greyed, never out of the count)
  const roomCell = src.slice(src.indexOf(") : g.room ? ("), src.indexOf(") : readOnly ? null : ("));
  assert.match(roomCell, /\{g\.roomAccepted \? \(/);
  assert.match(roomCell, /Accepted by \{local\(g\.roomAccepted\.by\)\}, \{when\(g\.roomAccepted\.at\)\}, still over/);
  assert.match(roomCell, /\) : canAck \? \(\n\s+<Button size="sm" variant="ghost" disabled=\{busy\.has\(g\.id\)\} aria-label=\{`Override, that's OK: \$\{g\.title\}`\} onClick=\{\(\) => void acknowledge\(\[g\.id\]\)\}>/, "the room's own id");
  assert.match(roomCell, /<RoomFixCell group=\{g\} readOnly=\{readOnly\} onFix=\{onFix\} \/>/, "the fix stays next to it, accepted or not");
  assert.match(src, /const open = groups\.filter\(\(g\) => !g\.acknowledged\);/, "an accepted room stays open: roomAccepted is not acknowledged");
  assert.match(src, /const accepted = groups\.length - open\.length \+ open\.filter\(\(g\) => g\.roomAccepted\)\.length;/);
  assert.doesNotMatch(src, /roomAccepted \? s\.done/, "an accepted room is not greyed");
  assert.match(src, /rowClassName=\{\(g\) => \(g\.acknowledged \? s\.done : undefined\)\}/);
  assert.match(src, /kind !== "warning" && \(!readOnly \|\| accepted > 0\)/, "a viewer still reads who accepted a row");
  assert.match(src, /kind === "unplaced" \? "request" : "student"/);
  assert.doesNotMatch(src, /toLocaleString\(|toLocaleDateString\(/);
});

test("Exports: a check whose every pattern was accepted by run shows Seen; the version-scoped lines stay", () => {
  const page = read("../app/(app)/exports/page.tsx");
  assert.match(page, /const acks = latestEventBy\(events \?\? \[\], "acknowledge", "item", \{ runId: run\.id, versionId: version\.id \}\);/);
  assert.match(page, /acksFromEvents\(events \?\? \[\], run\.id\)/);
  // "Section max" is the sections only; a room is its own check, accepted on its own row
  assert.match(page, /return kind \? ofKind\(problems, kind\)\.filter\(\(g\) => !g\.room\) : \[\];/);
  assert.match(page, /if \(!groups\.length \|\| !groups\.every\(\(g\) => g\.acknowledged\)\) return null;/);
  assert.match(page, /Seen · \{who\(accepted\.by\)\}/);
  assert.match(page, /const unacked = warns\.filter\(\(c\) => !\(stored && c\.id === "over_room"\) && !seenBy\(c\)\);/, "a built run clears Room seats like any warning; a stored schedule never has to");
  // 2026-11-19 (build plan 8.2): Room seats is seen when every room is accepted on its own row; partly says N of M
  assert.match(page, /if \(!roomsOver\.length \|\| !roomsOver\.every\(\(g\) => g\.roomAccepted\)\) return null;/);
  assert.match(page, /const groups = checkId === "over_room" \? roomsOver : checkGroups\(checkId\);/);
  // the engine's old "bad" for a room is shown as the warning it now is, on every run
  assert.match(page, /c\.status === "bad" && \(c\.id === "over_room" \|\| \(stored && c\.id === "conflicts"\)\) \? \{ \.\.\.c, status: "warn" as const \} : c;/);
  // "Mark final asks you to accept each room." is the engine's closing sentence (webapi.py). A stored past year is
  // never asked and a FINAL run was asked already, so neither is told it will be
  assert.match(page, /const ROOMS_ASKED = " Mark final asks you to accept each room\.";/);
  assert.match(read("../../scheduler/webapi.py"), /'' if run_meta\['status'\] == 'final' else ' Mark final asks you to accept each room\.'/);
  assert.match(page, /c\.id === "over_room" && \(stored \|\| run\.status === "final"\) \? \{ \.\.\.shown, detail: shown\.detail\.replace\(ROOMS_ASKED, stored \? " Recorded as it was\." : ""\) \} : shown;/);
  // Mark final names each room and how far over, and sends the labels; a stored schedule sends none
  assert.match(page, /const rooms = stored \? \[\] : overMaxEvents\(dataset\.sections, version\.assignments, dataset\.recordsMax\)\.filter\(\(e\): e is RoomOverEvent => e\.kind === "room"\);/);
  assert.match(page, /Rooms past their seats:\\n\$\{rooms\.map\(roomOverSentence\)\.join\("\\n"\)\}\\nMarking final accepts these rooms as they are\. The files still say OVER ROOM\./);
  assert.match(page, /\.\.\.\(keys\.length \? \{ confirmOverRoom: keys \} : \{\}\)/);
  // re-pinned 2026-11-20 (the build plan 3.6): one send loop for the room question and the question about students in
  // two courses of one requirement, each asked once more at most
  assert.match(page, /let keys = stored \? \[\] : rooms\.map\(roomAcceptKey\);/, "only a built run sends the keys, each with the numbers shown");
  assert.match(page, /await send\(keys, pairs\);/);
  // the server's rooms or numbers differ from the page's: asked once more, EVERY room it sent named with its numbers
  // (the server's own message lists five), and resent with exactly those keys
  assert.match(page, /if \(!\(e instanceof api\.ApiError && e\.pushed\?\.length && \(e\.code === "over_room" \|\| e\.code === "second_alternative"\)\) \|\| asked\.has\(e\.code!\)\) throw e;/);
  assert.match(page, /title: "Go past the room's seats\?",\s+body: `The rooms changed while you were looking\. Rooms past their seats now:\\n\$\{e\.pushed\.map\(roomAcceptLine\)\.join\("\\n"\)\}\\nMark final anyway\? The files still say OVER ROOM\.`,/);
  assert.doesNotMatch(page, /body: e\.message/, "never the server's shortened list for rooms that are all being accepted");
  assert.match(page, /if \(e\.code === "over_room"\) keys = e\.pushed;/);
  // Review's fix-room view no longer says a room can't be overridden (its row offers the override)
  assert.doesNotMatch(read("../app/(app)/review/page.tsx"), /can&apos;t be overridden|can't be overridden/);
  assert.match(read("../app/(app)/review/page.tsx"), /<p className="small">\s+These moves take students to sections of the same course whose rooms have space at that time;/);
  assert.doesNotMatch(page, /A room's seats can't be overridden/);
  assert.match(read("./store.ts"), /const PREFLIGHT_IDS = \[[^\]]*"over_room"[^\]]*\] as const;/, "Export's Room seats item is an acknowledge item");
});

test("the column headers are the owner's", async () => {
  const { COLUMNS, KIND_TITLE } = await import("./problems.ts");
  assert.deepEqual(COLUMNS.conflict, ["Section A", "Section B", "What overlaps"]);
  assert.deepEqual(COLUMNS.unplaced, ["Course", "Why", "Suggested fix"]);
  assert.deepEqual(COLUMNS.over_max, ["Section", "Enrolled / Max", "Why"]);
  assert.equal(KIND_TITLE.conflict, "Time conflicts");
});

test("EGM review (2026-11-11): the Build page accepts through acceptThenBuild, says saved decisions on a failure, keeps Build off on a failed room check, and Upload and the Dashboard send open recommendations to it", () => {
  const run = read("../app/(app)/run/page.tsx");
  assert.match(run, /await acceptThenBuild\(check, \{/);
  assert.match(run, /const failed = buildFailureText\(message\(e\), opts\.accepted\);/, "a failed build after the accept says the decisions were saved");
  assert.match(run, /reportBuildOutcome\(\{ ok: false, termName: term\.name, error: failed \}\);/);
  assert.match(run, /\(roomsFailed && !frozen\)/, "a failed room check keeps Build off");
  assert.match(run, /<Button size="sm" onClick=\{onRetry\}>\s*Retry\s*<\/Button>/);
  assert.doesNotMatch(run, /The build checks them again itself/);
  assert.match(run, /aria-label=\{`Revoke the room decision for \$\{d\.section\}`\}/, "a decision that no longer applies can be revoked");
  for (const page of ["../app/(app)/upload/page.tsx", "../app/(app)/page.tsx"]) {
    const src = read(page);
    assert.match(src, /e instanceof RoomRecommendationsOpen/);
    assert.match(src, /router\.push\(ROOM_RECOMMENDATIONS_HREF\);/);
  }
});
