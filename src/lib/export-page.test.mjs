// node --test src/lib/export-page.test.mjs — round 8.1 stream C: source checks on the Export page, the Class calendar
// and the message panel (the parts a unit test can't reach without a browser).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const SRC = fileURLToPath(new URL("../", import.meta.url));
const read = (...p) => readFileSync(join(SRC, ...p), "utf8");
const exportsPage = read("app", "(app)", "exports", "page.tsx");
const grid = read("app", "(app)", "grid", "page.tsx");

const emailPanel = read("app", "(app)", "exports", "ProgramMessage.tsx");
const dashboard = read("app", "(app)", "page.tsx");

test("C3: Program files read Settings › Advisor addresses with the message panel's rule, and say why an address is missing", () => {
  assert.match(exportsPage, /api\.getProgramRecipients\(operator \? term\.workspaceId : undefined\)\.then\(\s*\(r\) => live && setEmailInfo\(r\),/, "loaded once with the page");
  // review F2: one helper, the same inputs (program-message.test.mjs checks that the two give the same recipients)
  assert.match(exportsPage, /const starting = startingRecipients\(programs, emailInfo\?\.programRecipients \?\? null, \{ testTerm \}\);/);
  assert.match(emailPanel, /useState<Recipients>\(\(\) => startingRecipients\(programs, null, \{ testTerm \}\)\)/, "the panel's rows before Settings load");
  assert.match(emailPanel, /const want = startingRecipients\(programs, r\.programRecipients, \{ testTerm \}\);/, "and once they do");
  assert.match(emailPanel, /setRecipients\(\(prev\) => refreshedRecipients\(prev, was, want\)\);/, "a typed field kept, the rest follow");
  for (const src of [exportsPage, emailPanel]) assert.doesNotMatch(src, /recipientsFor\(/, "no rule of its own");
  assert.match(exportsPage, /const testTerm = term\.dataMode === "test";/);
  assert.match(exportsPage, /"Not filled on a Test term"/);
  assert.match(exportsPage, /No address yet · add under <Link href="\/settings">Settings › Advisor addresses<\/Link>/);
  assert.match(exportsPage, /render: \(p\) => emails\(recipientsOf\(p\)\.to, noAddress\)/);
  assert.match(exportsPage, /render: \(p\) => emails\(recipientsOf\(p\)\.cc, noAddress\)/);
  assert.ok(!/: "—";/.test(exportsPage), "no bare dash for an empty address");
  // Status: one helper, for the run the files come from (and the files' version); the panel tells the page when it zipped
  assert.match(exportsPage, /programFileStatus\(p\.name, files\.run\.id, events \?\? \[\], files\.version\.id\)/);
  assert.match(exportsPage, /const done = st\.state === "marked_sent";/);
  assert.match(exportsPage, /const warn = st\.state === "downloaded";/);
  assert.match(exportsPage, /onChanged=\{reloadStatus\}/);
  assert.match(emailPanel, /await load\(\);\s*onChanged\?\.\(\);/);
});

test("F5: Remember for every term tells the page, so the Program files table shows the saved addresses", () => {
  const remember = /const rememberRecipients = \(\) =>\s*act\("remember", async \(\) => \{([\s\S]*?)\n    \}\);/.exec(emailPanel)?.[1] ?? "";
  assert.ok(remember, "rememberRecipients found");
  assert.match(remember, /await api\.patchProgramRecipients\([\s\S]*?\);\s*await load\(\);[\s\S]*?onChanged\?\.\(\);\s*return /, "after the save and the panel's own reload");
  // the page's onChanged reads Settings › Advisor addresses again, which the To / CC columns use
  assert.match(exportsPage, /const reloadStatus = \(\) => \{\s*api\.getProgramRecipients\(operator \? term\.workspaceId : undefined\)\.then\(setEmailInfo, \(\) => undefined\);/);
});

test("F3: a macro-enabled master downloads as .xlsm; the filed copy is a plain .xlsx", () => {
  assert.match(exportsPage, /const type = masterDownloadType\(out\.macroEnabled\);\s*saveBase64\(`\$\{base\}\$\{type\.extension\}`, type\.contentType, b64\(out\.bytes\)\);/);
  assert.match(exportsPage, /file: "school_master\.xlsx",\s*\/\/[^\n]*\n\s*name: `\$\{base\}\.xlsx`,\s*contentType: XLSX_TYPE,/);
  assert.doesNotMatch(exportsPage, /_v\$\{version\.number\}\.xlsx`/, "no fixed .xlsx on the download name");
  assert.match(exportsPage, /<input type="file" accept="\.xlsx,\.xlsm" onChange=/, "the file input takes what Upload files");
});

test("C3: the Dashboard's advisor workbook column says why there is no status", () => {
  // "Not in this run" from the files run's placements (round 8.1 review F6, run-programs.test.mjs)
  assert.match(dashboard, /!run \? \(\s*<span className="faint">No run yet<\/span>\s*\) : notInRun\(p\) \? \(\s*<span className="faint">Not in this run<\/span>/);
});

test("C4: with a FINAL run and a newer draft, acknowledgements are the draft's and 'sent' is the files run's", () => {
  assert.match(exportsPage, /const acks = latestEventBy\(events \?\? \[\], "acknowledge", "item", \{ runId: run\.id, versionId: version\.id \}\);/);
  assert.match(exportsPage, /onClick=\{\(\) => act\(`ack-\$\{c\.id\}`, \(\) => record\(\{ \.\.\.ref, action: "acknowledge", item: c\.id \}\)\)\}/, "recorded against the run on screen");
  assert.match(exportsPage, /await record\(\{ \.\.\.filesRef, action: "mark_sent", program: p\.name \}\);/, "Mark as sent records against the files run");
  assert.ok(!/record\(\{ \.\.\.ref, action: "mark_sent"/.test(exportsPage), "never against the draft on screen");
  assert.ok(!/e\.runId === files\.run\.id/.test(exportsPage), "no filter that keeps only the files run's events for everything");
});

test("C5: the school master download explains why it is off, and can use the Master sheet filed at Upload", () => {
  // a reason line under the button, linked to it (the "final-why" pattern)
  // secretReason: a pseudonymised (anonymized) term needs its secret in this tab, or the filed copy would carry real IDs
  assert.match(exportsPage, /disabled=\{!masterTemplate \|\| !!busy \|\| !!masterReason \|\| !!secretReason\} aria-describedby="master-why"/);
  assert.match(exportsPage, /"Enter this term's secret above to export the school master\."/);
  assert.match(exportsPage, /<p id="master-why" className="small muted">\s*\{masterWhy \?\? /);
  assert.match(exportsPage, /const masterWhy = !masterTemplate\s*\?/);
  assert.match(exportsPage, /"Choose the original master workbook above first\."/);
  // the filed copy: its id from the run's dataset (a page call of its own), its bytes fetched only on the click
  assert.match(exportsPage, /\.getDataset\(term\.id, run\.datasetId\)[\s\S]{0,240}?\(r\) => live && setFiledMasterId\(r\.inputs\.students\?\.sourceFileId \?\? null\),/);
  assert.match(exportsPage, /Use the Master sheet filed at Upload/);
  const take = /const takeFiledMaster = \(\) =>\s*act\("filed-master", async \(\) => \{([\s\S]*?)\n    \}\);/.exec(exportsPage);
  assert.ok(take, "takeFiledMaster runs from the click");
  assert.match(take[1], /await api\.fetchAuthenticatedBytes\(api\.fileDownloadUrl\(filedMasterId\), "master_sheet\.xlsx"\)/);
  assert.match(take[1], /await chooseMaster\(new File\(\[got\.bytes\], got\.name, \{ type: got\.contentType \|\| XLSX_TYPE \}\)\)/, "the same preview path, a File named like the filed copy");
  assert.match(exportsPage, /onChange=\{\(e\) => void chooseMaster\(e\.target\.files\?\.\[0\] \?\? null\)\}/);
  assert.match(exportsPage, /const out = await previewMaster\(file\);/);
  // the byte helper saves nothing and lives next to downloadAuthenticated
  const api = read("lib", "api.ts");
  const helper = /export async function fetchAuthenticatedBytes\([\s\S]*?\n\}/.exec(api)?.[0] ?? "";
  assert.ok(helper, "api.fetchAuthenticatedBytes exists");
  assert.ok(!/createElement|createObjectURL|\.click\(\)/.test(helper), "it returns the bytes and saves nothing");
  assert.match(helper, /bytes: new Uint8Array\(await res\.arrayBuffer\(\)\)/);
});

test("C5: the zip + message download prepares missing workbooks before its claim, and the main button says why it is off", () => {
  const zip = /const downloadBundle = \(\) =>\s*act\("zip", async \(\) => \{([\s\S]*?)\n    \}\);/.exec(emailPanel)?.[1] ?? "";
  assert.ok(zip, "downloadBundle found");
  const prep = zip.indexOf("await workbooks(missing)");
  const claim = zip.indexOf("api.claimThenBuild(");
  assert.ok(prep > 0 && claim > prep, "the missing workbooks are prepared BEFORE the claim");
  assert.match(zip, /claimThenBuild\(\s*\(\) => api\.postAudit\(term\.id, \{ runId: source\.run\.id, versionId: source\.version\.id, action: "export", file: "advisors\.zip" \}\),\s*\(\) => saveZip\(/);
  assert.match(emailPanel, /disabled=\{!!busy \|\| !programs\.length\} aria-describedby="zip-why" onClick=\{downloadBundle\}/, "no longer off until Prepare preview");
  assert.match(emailPanel, /<p id="zip-why" className="small muted">/);
  assert.match(emailPanel, /"The zip prepares each program's workbook first\. Select Prepare preview to see the files before you download\."/); // round 9, QA U15
  // the labels the export verifier clicks stay as they are
  for (const label of ["Prepare preview", "Prepare again", "Download zip + message"]) assert.ok(emailPanel.includes(`"${label}"`), label);
  assert.ok(exportsPage.includes('"Download in school Excel format"'));
});

test("round 8.2: Copy recipients says why it is off, as the main button does", () => {
  // off only while a step runs, there is no program row, or no row has a To address; the last reason is the button's
  // title and a line under it (copyRecipientsWhy reads the rows: program-message.test.mjs)
  assert.match(emailPanel, /const copyWhy = copyRecipientsWhy\(testTerm, rows\);/);
  // review 8.2 #10: with no program row there is no copy reason (no field to type into); the button is off like the
  // others and described by the main button's "No program has students in this run" line
  assert.match(
    emailPanel,
    /<Button\s+icon=\{Copy\}\s+disabled=\{!!busy \|\| !programs\.length \|\| !!copyWhy\}\s+title=\{copyWhy \?\? undefined\}\s+aria-describedby=\{copyWhy \? "copy-why" : programs\.length \? undefined : "zip-why"\}\s+onClick=\{copyRecipients\}\s*>\s*Copy recipients\s*<\/Button>/,
  );
  assert.match(emailPanel, /: !programs\.length\s*\?\s*"No program has students in this run, so there is nothing to download\."/, "the line it points at");
  assert.match(emailPanel, /empty="No program has students in this run\."/, "next to the table's own message");
  assert.match(emailPanel, /\{copyWhy && \(\s*<p id="copy-why" className="small muted">\s*\{copyWhy\}\s*<\/p>\s*\)\}/, "shown only while it is off for that reason");
  assert.ok(emailPanel.indexOf('id="copy-why"') > emailPanel.indexOf('id="zip-why"'), "next to the main button's line");
  assert.doesNotMatch(emailPanel, /!rows\.some\(\(r\) => r\.to\.ok\.length\)\}/, "no reasonless rule left");
});

test("C2: the Class calendar's cheat sheet works for all programs: off only while busy, the scope in its label", () => {
  assert.match(grid, /import \{ exportProgramArg \} from "@\/lib\/archive-naming";/);
  assert.match(grid, /program: exportProgramArg\("cheat_sheet\.xlsx", program\),/, "All programs sends no program (the engine builds every section)");
  assert.match(grid, /<Button icon=\{Download\} onClick=\{cheatSheet\} disabled=\{busy\}>/);
  assert.ok(!/disabled=\{busy \|\| !program\}/.test(grid), "not disabled when no program is picked");
  assert.ok(!/Pick a program first/.test(grid), "no 'Pick a program first' hint left");
  assert.match(grid, /`Cheat sheet · \$\{program \|\| "all programs"\} \(XLSX\)`/);
  // the claim still comes first (owner-text.test.mjs pins the exact call)
  assert.match(grid, /claimThenBuild\(\s*\(\) => postAudit\(term\.id, \{ action: "export", runId: run\.id, versionId: version\.id, file: "cheat_sheet\.xlsx" \}\),/);
});

test("C1: the school master has a 'Highlight what this run changed' box and its note counts the cells", () => {
  assert.match(exportsPage, /Highlight what this run changed/);
  // the preview and the download share one path, so both carry the choice (a FINAL master too)
  assert.match(exportsPage, /mark: \{ dataMode: term\.dataMode, status: meta\.status, runNumber: run\.number, versionNumber: version\.number \},\s*\/\/[^\n]*\n\s*highlight,/);
  assert.match(exportsPage, /changed cell\$\{out\.highlighted === 1 \? "" : "s"\} highlighted in light yellow\./);
  assert.match(exportsPage, /out\.highlightSkipped/);
});

test("round 8.2: the highlight box is ticked by default for a draft or test run, unticked for the FINAL master", () => {
  // one default, from the status the master is built with (meta.status: an older version of a FINAL run reads draft);
  // school-master.test.mjs checks highlightByDefault itself
  assert.match(exportsPage, /import \{[^}]*\bhighlightByDefault\b[^}]*\} from "@\/lib\/school-master";/);
  assert.match(exportsPage, /const \[highlightPick, setHighlightPick\] = useState<\{ status: RunStatus; on: boolean \} \| null>\(null\);/);
  assert.match(exportsPage, /const highlight = highlightPick\?\.status === meta\.status \? highlightPick\.on : highlightByDefault\(meta\.status\);/);
  assert.ok(exportsPage.indexOf("const highlight = ") > exportsPage.indexOf("const meta = {"), "derived after meta, on every render");
  assert.doesNotMatch(exportsPage, /useState\(true\)|setHighlight\(/, "no ticked-for-everyone state left");
  // a tick or untick is kept with the status it was made under, so Mark final / Undo final (no remount) start over
  assert.match(exportsPage, /<input type="checkbox" checked=\{highlight\} onChange=\{\(e\) => setHighlightPick\(\{ status: meta\.status, on: e\.target\.checked \}\)\} \/>/);
  // the words under the box, and no claim that the FINAL master follows the draft's choice
  assert.match(exportsPage, /On by default\s+for a draft or test run; off by default for the FINAL master, so the copy you send is plain\. Tick or\s+untick it for this download\./);
  assert.doesNotMatch(exportsPage, /The FINAL master follows the same choice|draft or FINAL alike/);
  // the download note says so when nothing is highlighted
  assert.match(exportsPage, /const lit = !highlight\s*\?\s*" No cells highlighted\."\s*:\s*out\.highlightSkipped/);
});

test("the Dashboard reads Mark as sent from the run the program files come from, as Export records it", () => {
  assert.match(dashboard, /const filesRunId = term\.finalRunId \?\? term\.headRunId;/);
  assert.match(dashboard, /e\.runId === filesRunId && e\.action === "mark_sent"/);
  assert.doesNotMatch(dashboard, /headEvents\s*\.filter\(\(e\) => e\.action === "mark_sent"\)/, "not only the newest draft's events");
});

// Round 9 (review): the Status column uses the one time format and keeps run / version numbers off the visible line.
test("round 9: Status on Export: one time format, no run number on the line", () => {
  assert.match(exportsPage, /title=\{st\.actor \?\? undefined\}/);
  const emailLog = read("lib", "program-message.ts");
  assert.match(emailLog, /import \{ when \} from "\.\/time-text";/);
  assert.doesNotMatch(emailLog, /toLocaleString\(/, "no time format of its own");
});

// 2026-11-05 (Set B QA, finding 3): the checks' engine call can fail (the engine down, a time limit); "Checking this
// run…" used to stand as the Mark-final reason for ever. Now the failure has its own words and a Try again.
test("2026-11-05: a failed pre-flight shows its error with Try again, and the Mark-final reason says the checks could not run", () => {
  assert.match(exportsPage, /const \[preflightError, setPreflightError\] = useState<string \| null>\(null\);/);
  assert.match(exportsPage, /api\.engine\("export", \{ \.\.\.state, run: meta \}\)\.then\(\s*\(r\) => live && setPreflight\(r\.preflight\),\s*\(e\) => live && setPreflightError\(errorText\(e\)\),\s*\);/, "the failure goes to its own state, not the page's error line");
  assert.match(exportsPage, /\}, \[preflightTry\]\);/, "Try again re-runs the checks");
  assert.match(exportsPage, /const retryPreflight = \(\) => \{\s*setPreflightError\(null\);\s*setPreflight\(null\);\s*setPreflightTry\(\(n\) => n \+ 1\);\s*\};/);
  assert.match(exportsPage, /\? preflightError\s*\? `The checks could not run: \$\{preflightError\} Use Try again above\.`\s*: "Checking this run…"/);
  assert.match(exportsPage, /\) : preflightError \? \(\s*<Notice\s+tone="bad"\s+title="The checks could not run"\s+actions=\{\s*<Button size="sm" variant="secondary" onClick=\{retryPreflight\}>\s*Try again\s*<\/Button>\s*\}\s*>\s*\{preflightError\}\s*<\/Notice>/);
});
