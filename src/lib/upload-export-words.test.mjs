// node --test src/lib/upload-export-words.test.mjs — round 9 wave 2 (stream B): the words on Upload and Export that QA
// asked for, read from the page sources (the parts a unit test can't reach without a browser).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "./ts-resolve.mjs"; // program-message.ts imports ./time-text without an extension (round 9)

const SRC = fileURLToPath(new URL("../", import.meta.url));
const read = (...p) => readFileSync(join(SRC, ...p), "utf8");
const upload = read("app", "(app)", "upload", "page.tsx");
const exportsPage = read("app", "(app)", "exports", "page.tsx");

test("QA U12: Upload and Export say what a run without exemptions can't do, not a second label next to Test term", () => {
  for (const [name, src] of [["upload", upload], ["exports", exportsPage]]) {
    assert.doesNotMatch(src, /marked Practice|Practice run|<Stamp>PRACTICE<\/Stamp>|<strong>Practice<\/strong>/, name);
  }
  assert.match(upload, /text: "None yet: the run can't be marked final"/);
  assert.match(upload, /Without any, the run can't be marked final: build now, add them, build again\./);
  assert.match(exportsPage, /"No exemptions file was uploaded, so this run can't be marked final\."/);
  assert.match(exportsPage, /\{run\.practice && \(\s*<span title="[^"]*PRACTICE[^"]*">\s*<Chip tone="warn">No exemptions<\/Chip>/, "the files' stamp named on hover only");
});

test("QA U7: Upload and Export name the Student Services Suite, never 'S3', in what the page shows", async () => {
  const store = read("app", "(app)", "upload", "StoreSchedulePanel.tsx");
  // the words a person reads: JSX text and string literals, with comments taken out
  const shown = (src) => src.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [name, src] of [["upload", upload], ["store", store], ["exports", exportsPage]]) {
    assert.doesNotMatch(shown(src).replace(/s3_rosters\.xlsx/g, ""), /\bS3\b/, name);
  }
  assert.match(upload, /source: "Student Services Suite file \/ Tableau export"/);
  assert.match(exportsPage, /Rosters for the Student Services Suite\{" "\}/);
  assert.match(exportsPage, />\s*Rosters for Student Services Suite \(Excel\)\s*</, "the button the e2e and export verifier click");
  assert.ok(exportsPage.includes('get("s3_rosters.xlsx")'), "the file keeps its name");
  const { noSectionAdvice } = await import("./no-section-drops.ts");
  assert.equal(noSectionAdvice("93-861", 2), "Add 93-861 sections to the course list (the Student Services Suite file) and re-upload, or drop the requirement for these 2 students.");
});

test("QA U15: the message panel shows a filled example, says 'Select Prepare preview', and no Draft chip of its own", async () => {
  const panel = read("app", "(app)", "exports", "ProgramMessage.tsx");
  // no raw placeholder in the words around the form (the editable subject and body still hold them, as templates)
  assert.doesNotMatch(panel, /<span className="mono">\{"\{(PROGRAM|TERM|STATUS|SENDER)\}"\}<\/span>/);
  assert.match(panel, /with that program&apos;s name, the term,\s+DRAFT or FINAL and your name filled in/);
  // the example is the program the preview shows (never a hard-coded first row), as it goes out
  assert.match(panel, /label="Subject \(every program\)"\s+hint=\{\s+preview \? \(\s+<>\s+For \{preview\.name\} it reads: <q>\{preview\.subject\}<\/q>/);
  assert.doesNotMatch(panel, /Press Prepare preview/);
  assert.match(panel, /"Select Prepare preview to see the files"|>Select Prepare preview to see the files</);
  assert.match(panel, /Select Prepare preview to see the files before you download\./);
  // "Draft" once on Export: a draft gets no chip on this panel; FINAL keeps its chip
  assert.match(panel, /Program files to send \{final && <Chip tone="red">FINAL run<\/Chip>\}/);
  assert.doesNotMatch(panel, /`Draft · Run #/);
  // the filled example reads like the message that goes out
  const { DEFAULT_SUBJECT, fillTemplate, markTestTerm } = await import("./program-message.ts");
  const vars = { PROGRAM: "BIDA", TERM: "Fall 2031", STATUS: "DRAFT", SENDER: "Scheduling Office" };
  assert.equal(fillTemplate(DEFAULT_SUBJECT, vars), "Heads-up: incoming BIDA schedules for Fall 2031 (DRAFT)");
  assert.equal(markTestTerm({ subject: fillTemplate(DEFAULT_SUBJECT, vars), body: "" }, true).subject, "[TEST DATA] Heads-up: incoming BIDA schedules for Fall 2031 (DRAFT)");
});

test("production label rule on Export: run and version numbers under Details, one 'Draft', next to Mark final", () => {
  assert.match(exportsPage, /import \{ RunDetails \} from "@\/components\/RunDetails";/);
  // the one Draft label: the stamp on the Mark final panel, with no number
  assert.match(exportsPage, /\{isFinal \? "FINAL" : run\.status === "test" \? "TEST" : "DRAFT"\}/);
  assert.equal((exportsPage.match(/"DRAFT"/g) ?? []).length, 2, "the stamp and the school master's file name only");
  assert.match(exportsPage, /\{busy === "final" \? "Marking final…" : "Mark this run as final"\}/);
  assert.match(exportsPage, /title: "Mark this run as FINAL\?",/);
  assert.match(exportsPage, /<Chip tone="red">FINAL<\/Chip>/);
  assert.match(exportsPage, /title="Program files and the message come from the FINAL run"/);
  assert.match(exportsPage, /<RunDetails>\s*Run #\{run\.number\} · v\{version\.number\}/);
  // no run number left in what the page draws outside Details (file names, the engine's meta and comments aside)
  const outside = exportsPage.replace(/<RunDetails>[\s\S]*?<\/RunDetails>/g, "");
  assert.doesNotMatch(outside, /Run #\$\{|Run #\{|RUN #\$\{|\(v\$\{version\.number\}\)/);
});

test("production label rule on Upload: no file version on the cards, one Details line for them; no run number", () => {
  const store = read("app", "(app)", "upload", "StoreSchedulePanel.tsx");
  assert.match(upload, /import \{ RunDetails \} from "@\/components\/RunDetails";/);
  const meta = /function cardMeta\(kind: FileKind\): string \{([\s\S]*?)\n  \}\n/.exec(upload)?.[1] ?? "";
  assert.ok(meta, "cardMeta found");
  assert.doesNotMatch(meta, /inputVersion|` · v/, "no version on a card");
  assert.match(upload, /\{KINDS\.some\(\(k\) => fileVersion\(k\)\) && \(\s*<RunDetails>\s*File versions:/);
  assert.match(upload, /Preview: \{cardMeta\(selected\)\}/);
  assert.doesNotMatch(store, /Run #\{/);
  assert.match(store, /the schedule is stored as a new run, marked final/);
});

test("Upload flows top to bottom: school files, what they say, check and build, then the Advanced fold", () => {
  const at = (needle) => {
    const i = upload.indexOf(needle);
    assert.ok(i >= 0, `found: ${needle}`);
    return i;
  };
  const files = at('title="1 · Your school files"');
  const say = at('title="2 · What the files say"');
  const build = at('title="3 · Check and build"');
  const advanced = at("<details className={s.advanced}");
  assert.ok(files < say && say < build && build < advanced, "panel order");
  assert.doesNotMatch(upload, /title="Build the schedule"|s\.steps|s\.cols/, "no second Build panel or two-column layout");
  assert.equal(upload.match(/\{building \? "Building…" : "Build schedule"\}/g)?.length, 1, "one Build button");
  assert.match(upload, /<summary>Advanced: the converted tables and column mapping<\/summary>/);
  // the Program settings card is folded away unless a settings file was dropped (unit targets live on Build settings)
  assert.match(upload, /KINDS\.filter\(\(kind\) => kind !== "program_settings" \|\| uploadedFiles\.has\(kind\)\)\.map/);
  // the choices picker and the synthetic-ID warning sit at panel level, not under the convert banner
  const choices = at("<ChoicesPanel");
  const banner = at("{convertBanner ? (");
  const bannerEnd = at('Drop the four files and press Build schedule or Convert only to see what they say.</p>\n        )}');
  assert.ok(choices > bannerEnd && banner < bannerEnd, "ChoicesPanel outside the convert-banner branch");
  assert.ok(at('term.dataMode === "synthetic" && (convertBanner || uploadedFiles.has("students"))') > bannerEnd);
});

test("2026-10-31: a pasted exemption list counts in words: 1 exemption, the pasted ID; never '1 exemptions' or 'All 1'", () => {
  assert.match(upload, /\$\{plural\(next\.added, "exemption"\)\} added for \$\{next\.course\}\./);
  // 2026-11-05: one box may name several courses, so the line says "is exempt from" this course or each of them
  assert.match(upload, /next\.count === 1 \? "The pasted ID is" : `All \$\{next\.count\} pasted IDs are`/);
  assert.doesNotMatch(upload, /\$\{next\.added\} exemptions added/);
  assert.match(upload, /exemption \{exemptPreview\.length === 1 \? "entry" : "entries"\} · review list/);
});

test("2026-10-31: pasted exemptions on a term with files on file say why the school files are asked for, and how to build as it was", () => {
  assert.match(upload, /uploadedFiles\.size === 1 && uploadedFiles\.has\("exemptions"\) && term\.latestDatasetId/);
  assert.match(upload, /"Pasted exemptions are checked together with the school files: drop the four files again and press Build schedule\. To build with the files on file as they are, remove the exemptions file under Advanced\."/);
});
