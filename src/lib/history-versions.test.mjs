// node --test src/lib/history-versions.test.mjs — round 10 (stream V): History reads versions like git. Each version
// shows its own changes against the version it was made from (V1); any version opens read only (V2); the page pins
// below are source checks, like the other page checks in this folder. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { parentRef } = await import("./changelog-workbook.ts");
const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const history = read("../app/(app)/history/page.tsx");

test("parentRef: the version before in the run; a run's v1 points at its source; a first build at nothing", () => {
  const run = { id: "r2", source: { runId: "r1", versionId: "v9" } };
  assert.deepEqual(parentRef(run, { number: 3, parentVersionId: "w2" }), { runId: "r2", versionId: "w2" });
  assert.deepEqual(parentRef(run, { number: 1, parentVersionId: null }), { runId: "r1", versionId: "v9" }, "a rebuild or restore: what it came from");
  assert.equal(parentRef({ id: "r1", source: null }, { number: 1, parentVersionId: null }), null, "the term's first build");
  // a later version with no parent (never written so) is not given its run's source
  assert.equal(parentRef(run, { number: 2, parentVersionId: null }), null);
});

test("V1: every version row has a Changes toggle comparing it with its parent, with the diff download", () => {
  assert.match(history, /aria-label=\{`Changes in version \$\{v\.number\} of Run #\$\{openRun\.number\}`\}/);
  assert.match(history, /aria-expanded=\{changesOf === v\.id\}\s*aria-controls="version-changes"/);
  assert.match(history, /const changesParent = changesV && openRun \? parentRef\(openRun, changesV\) : null;/);
  assert.match(history, /api\.compare\(term\.id, changesParent, \{ runId: openRun\.id, versionId: changesV\.id \}\)/);
  assert.match(history, /caption=\{`Changes in v\$\{changesV\.number\} of Run #\$\{openRun\.number\}`\}/);
  assert.match(history, /The term&apos;s first build has nothing before it to compare with/);
  // the download is the compare's own (claimed first, as diff.xlsx), named with both versions
  assert.match(history, /onClick=\{\(\) => diffCsv\(changes\.data!\)\}>\s*Changes \(\.xlsx\)\s*</);
  assert.match(history, /saveXlsx\(`diff_run\$\{c\.a\.runNumber\}v\$\{c\.a\.versionNumber\}_run\$\{c\.b\.runNumber\}v\$\{c\.b\.versionNumber\}_\$\{slug\(term\.name\)\}\.xlsx`/);
  // a closed run's changes don't stay on screen under another run's versions
  assert.match(history, /setOpenRunId\(openRunId === r\.id \? null : r\.id\);\s*setChangesOf\(null\);/);
});

test("V2: any version opens on Results; an older one says it is read only, with the way back", () => {
  assert.match(history, /aria-label=\{`Open version \$\{v\.number\} of Run #\$\{openRun\.number\}`\}\s*onClick=\{\(\) => openVersion\(openRun\.id, v\.id\)\}/);
  assert.match(history, /const openVersion = \(runIdToOpen: string, versionId: string\) => \{\s*setRun\(runIdToOpen, versionId\);\s*router\.push\("\/results"\);/);
  const shared = read("../app/(app)/results/shared.tsx");
  const notice = shared.slice(shared.indexOf("export function StaleVersionNotice"), shared.indexOf("export function OlderRunNotice"));
  assert.match(notice, /if \(version\.id === head\.headVersionId\) return null;/, "nothing on the latest version");
  assert.match(notice, /title=\{`Viewing version \$\{version\.number\} \(read only\)`\}/);
  assert.match(notice, /onClick=\{\(\) => setRun\(run\.id, head\.headVersionId\)\}>\s*Back to current\s*</);
  assert.match(notice, /Changes and Mark final are made on it/);
  // Results, Grid and Review show it through RunGate, Export on its own
  assert.match(shared, /<StaleVersionNotice term=\{term\} run=\{run\} version=\{version\} \/>/);
  assert.match(read("../app/(app)/exports/page.tsx"), /<StaleVersionNotice term=\{term\} run=\{run\} version=\{version\} \/>/);
});

test("V2 (integration): Results offers no Drop on an older version or a term that isn't open; the server would refuse it", () => {
  const results = read("../app/(app)/results/page.tsx");
  assert.match(results, /const editable = term\.status === "open" && version\.id === latestOf\(term, run\)\.headVersionId;/);
  assert.match(results, /\{editable && \(\s*<IfCanEdit>\s*<Button[\s\S]{0,240}Drop this requirement for all/);
  assert.match(results, /\{editable && dropCourse && \(/, "nor its confirmation");
  // every IfCanEdit on Results sits behind the same rule
  assert.equal((results.match(/<IfCanEdit>/g) ?? []).length, (results.match(/\{editable && \(\s*<IfCanEdit>/g) ?? []).length);
});

test("V2: Export builds every file of the opened version, stamped with its number, and emails none from it", () => {
  const page = read("../app/(app)/exports/page.tsx");
  assert.match(page, /const viewingOlder = version\.id !== latestId;/);
  // the version stamped (F5) is the one on screen, never the run's head
  assert.match(page, /const meta = \{\s*term: term\.name,\s*number: run\.number,\s*version: version\.number,/);
  assert.match(page, /status: run\.status === "final" && version\.id !== latestId \? \("draft" as const\) : run\.status,/, "an older version of a final run is no FINAL file");
  // program files: the FINAL run's (B1.5) unless an older version is open, whose own are built
  assert.match(page, /const files = useMemo\(\(\) => \(viewingOlder \? null : otherFinal\) \?\? \{ run, version, dataset \}, \[viewingOlder, otherFinal, run, version, dataset\]\);/);
  assert.match(page, /version: files\.version\.number, \/\/ round 10 \(F5\)/);
  // round 10 review: the program files' stamp compares with the real head too (a cached FINAL run a newer amendment
  // left behind is no FINAL file), and the panel's FINAL chip says what its files are stamped
  assert.match(page, /status: files\.run\.status === "final" && files\.version\.id !== latestOf\(term, files\.run\)\.headVersionId \? \("draft" as const\) : files\.run\.status,/);
  assert.doesNotMatch(page, /files\.version\.id !== files\.run\.headVersionId/);
  assert.match(page, /\{filesMeta\.status === "final" && <Chip tone="red">FINAL<\/Chip>\}/);
  assert.match(page, /\{otherFinal && !viewingOlder && \(/);
  assert.match(page, /\{!viewingOlder && \(\s*<IfCanEdit>\s*<IfCanDownload>\s*<ProgramMessage/);
  // Mark final still needs the latest version (and the server refuses any other: patchRun's STALE)
  assert.match(page, /: version\.id !== latestId\s*\? "You're looking at an older version of this run; open the latest one to mark it final\."/);
  // a filed copy names the version it was built from
  assert.match(page, /versionId: src\.ref\.versionId,\s*versionNumber: src\.meta\.version,/);
});

test("V4: History's Version log tab: the term's log page by page, filters, Open, and a CSV claimed first", () => {
  assert.match(history, /role="tablist" aria-label="Term activity"/);
  assert.match(history, /role="tab" id="tab-log" aria-selected=\{tab === "log"\} aria-controls="version-log"/);
  assert.match(history, />\s*Version log\s*<\/button>/);
  // read only once its tab is open (not on every History visit), and /history#version-log opens it
  assert.match(history, /if \(tab !== "log"\) return;\s*let live = true;\s*api\.getTermLog\(term\.id\)\.then\(/);
  // round 10 (integration): after mount, never in useState's initializer (the server's render has no hash)
  assert.match(history, /const \[tab, setTab\] = useState<"audit" \| "log">\("audit"\);\s*useEffect\(\(\) => \{[\s\S]{0,160}if \(location\.hash === "#version-log"\) setTab\("log"\);\s*\}, \[\]\);/);
  assert.doesNotMatch(history, /useState[^;]*location\.hash/);
  assert.match(history, /const page = await api\.getTermLog\(term\.id, \{ before: log\.nextBefore \}\);/);
  assert.match(history, /caption=\{`Version log for \$\{term\.name\}`\}/);
  assert.match(history, /aria-label="Filter the version log by who, what or reason"/);
  assert.match(history, /aria-label="Versions of"/);
  assert.match(history, /aria-label=\{`Open version \$\{r\.v\.number\} of Run #\$\{r\.v\.runNumber\}`\} onClick=\{\(\) => openVersion\(r\.v\.runId, r\.v\.id\)\}/);
  assert.match(history, /\{r\.v\.amendsFinal && <span className="tag">\{FINAL_AMENDED\}<\/span>\}/);
  // the CSV: claimed and saved under the same stem (term_log, like change_log), the rows shown, the term's data-mode prefix
  assert.match(history, /record\(\{ \.\.\.auditRef, action: "export", file: "term_log\.csv" \}\),\s*\(\) => saveCsv\(`\$\{DATA_MODE_FILE_PREFIX\[dataModeOf\(term\.dataMode\)\]\}term_log_\$\{slug\(term\.name\)\}\.csv`, LOG_CSV_HEADER, logCsvRows\(logRows\.map\(\(r\) => r\.v\), logRuns, log\.versions\)\)/);
  // the audit log keeps its own controls (the Dashboard's link and the e2e use them)
  assert.match(history, /aria-label="Show events by"/);
  assert.match(history, /<Panel\s*id="audit"/);
});

test("V5: the Version log's Change log (.xlsx): the server records first, the browser builds the five sheets", () => {
  assert.match(history, /const data = await api\.getChangeLog\(term\.id\);\s*await saveXlsx\(`change_log_\$\{slug\(term\.name\)\}\.xlsx`, changeLogSheets\(data\)\);/);
  assert.match(history, /\{busy === "change-log" \? "Making the change log…" : "Change log \(\.xlsx\)"\}/);
  // the page's saveXlsx adds the term's data-mode prefix (DEMO_, TEST_) to every workbook it builds
  assert.match(history, /const saveXlsx = \(name: string, sheets: Parameters<typeof saveWorkbook>\[1\]\) => saveWorkbook\(`\$\{DATA_MODE_FILE_PREFIX\[dataModeOf\(term\.dataMode\)\]\}\$\{name\}`, sheets\);/);
  // History names the term-wide files as the whole term's, not one run's
  assert.match(history, /change = TERM_FILES\.includes\(t\("file"\)\) \? `\$\{t\("file"\)\} · the whole term` : `\$\{t\("file"\)\} · Run \$\{run\}`;/);
});

test("V6: History's words for the settings changes, a new draft from an older version and an amended FINAL", () => {
  const describe = history.slice(history.indexOf("function describe("), history.indexOf("function runStamp("));
  // PR 4b-1: a room decision (accepted, revoked) reads the same way
  assert.match(describe, /case "room_capacity_changed":\s*case "section_max_changed":\s*case "section_room_changed":\s*case "room_decision_accepted":\s*case "room_decision_revoked":\s*case "term_settings_changed": \{\s*const w = settingsChange\(e\);\s*change = w\.change;\s*detail = w\.detail;/);
  assert.match(describe, /m\.fromHead === false && typeof m\.fromVersionNumber === "number" \? ` v\$\{m\.fromVersionNumber\}` : ""/);
  assert.match(describe, /m\.fromHead === false \? "New draft from an older version" : "Restored as a new run"/);
  assert.match(describe, /if \(m\.amendsFinal === true\) detail = `\$\{detail \? `\$\{detail\} · ` : ""\}\$\{FINAL_AMENDED\}`;/);
  // the Settings changes filter, next to who; the version list's FINAL amended tag
  assert.match(history, /\.filter\(\(e\) => which === "all" \|\| isSettingsChange\(e\.action\)\)/);
  assert.match(history, /aria-label="Which events"[\s\S]{0,200}<option value="settings">Settings changes<\/option>/);
  assert.match(history, /\{v\.amendsFinal && <span className="tag">\{FINAL_AMENDED\}<\/span>\}/);
  // the labels stay single words (round 10 contracts) and every settings action has one
  for (const [a, label] of [["room_capacity_changed", "Room capacity"], ["term_settings_changed", "Settings"], ["section_max_changed", "Section max"], ["section_room_changed", "Section room"], ["room_decision_accepted", "Room decision"], ["room_decision_revoked", "Room decision revoked"]])
    assert.match(history, new RegExp(`  ${a}: "${label}",`));
});

test("e2e (integration): the versions block closes its tab and archives its term even when a step fails", () => {
  const e2e = read("../../scripts/e2e.mjs");
  const block = e2e.slice(e2e.indexOf("// round 10 stream V:"), e2e.indexOf("// end of round 10 stream V"));
  assert.match(block, /\n  try \{\n    await step\("round 10 V: API: a term of its own/);
  assert.match(block, /\} finally \{\n    await r10v\.ctx\?\.close\(\)\.catch\(\(\) => undefined\);\n    if \(r10v\.id\) await call\("PATCH", `\/api\/terms\/\$\{r10v\.id\}`, \{ status: "archived" \}\)\.catch\(\(\) => undefined\);\n  \}\n\s*$/);
  assert.equal((block.match(/r10v\.ctx\.close\(\)/g) ?? []).length, 0, "no close inside a step");
  // a second run against the same emulator makes a term of its own (its name carries the run's stamp)
  assert.match(block, /name: `Spring 2002 e2e versions \$\{stamp\}`/);
});
