// node --test src/lib/production-labels.test.mjs — round 9 wave 2 (stream C): the production label rule on Build,
// Results, the Dashboard, the Class calendar and Settings. Run and version numbers, seeds and lock counts sit behind a
// "Details" toggle (RunDetails); "Draft" is said once, on Export; times come from time-text when(); event names read as
// words. Source pins, like the other page checks in this folder.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
/** The source after the first `<RunDetails>`: whatever a page shows there is for tracing, so it may carry numbers. */
const beforeDetails = (src) => src.split("<RunDetails>")[0];

test("Results (QA U5, U7, D13): 'Review results', no run stamp, numbers under Details, plain figure words", () => {
  const page = read("../app/(app)/results/page.tsx");
  assert.match(page, /title="Review results"/);
  assert.doesNotMatch(page, /Review results · Run/);
  assert.doesNotMatch(page, /RunStamp/, "no 'Run #1 · Draft' stamp");
  assert.match(page, /<RunDetails>/);
  assert.doesNotMatch(beforeDetails(page), /Run #\$\{|`#\$\{run\.number\}`/, "no run number above the toggle");
  assert.match(page, /label="Mini balance"/);
  assert.match(page, /sub="units apart on average \(best is 0\)"/);
  assert.doesNotMatch(page, /Mini imbalance|target 0/);
  assert.match(page, /requestsPlacedLine\(s\.assignments, s\.assignments \+ s\.unplaced\)/);
  assert.doesNotMatch(page, />of \{/, "never a bare 'of 1,756'");
  assert.match(page, /import \{ when \} from "@\/lib\/time-text";/, "one time format");
  assert.doesNotMatch(page, /\bS3\b/);
  assert.doesNotMatch(read("../app/(app)/results/shared.tsx"), /run setup|run the scheduler/, "Build, not run");
  // round 9 (review): a run that isn't the working draft still says so next to the title; Details tells a test or an
  // older run from a draft; a rebuild is "built on" its source, only a restore "copied from" it
  assert.match(page, /stamps=\{run && term && <RunStateStamp run=\{run\} term=\{term\} \/>\}/);
  assert.match(page, /#\{run\.number\} · \{runStateWord\(run, term\.headRunId, version\.id === latestOf\(term, run\)\.headVersionId\)\}/);
  assert.match(page, /in the run it was \$\{sourceVerb\(run\)\}/);
  assert.match(page, /` · \$\{sourceVerb\(run\)\} Run #\$\{source\.number\}`/);
  assert.doesNotMatch(page, /copied from/, "the verb comes from sourceVerb");
});

test("Results, Students and the Class calendar (round 9 review): one header stamp and an older-run notice, no local when()", () => {
  const shared = read("../app/(app)/results/shared.tsx");
  assert.match(shared, /export function RunStateStamp\(\{ run, term \}[^)]*\) \{\s*const word = runStampWord\(run, term\.headRunId\);\s*return word \? <Stamp tone="ink">\{word\}<\/Stamp> : null;/);
  assert.doesNotMatch(shared, /export function RunStamp\b/, "no 'Run #6 · Draft' stamp left to reuse");
  assert.match(shared, /<StaleVersionNotice term=\{term\} run=\{run\} version=\{version\} \/>\s*<OlderRunNotice term=\{term\} run=\{run\} \/>/);
  assert.match(shared, /title="This is an older schedule, not the working draft\."/);
  assert.match(shared, /setRun\(headRunId, term\.headRun\?\.headVersionId \?\? null\)/);
  assert.match(shared, />\s*Open the current schedule\s*</);
  const notice = shared.slice(shared.indexOf("export function OlderRunNotice"), shared.indexOf("function Empty("));
  assert.doesNotMatch(notice, /Run #|run\.number/, "no run number in the notice");
  assert.doesNotMatch(shared, /export const when\b|toLocaleString\(/, "one time format: time-text's when()");
  for (const rel of ["../app/(app)/results/page.tsx", "../app/(app)/review/page.tsx", "../app/(app)/grid/page.tsx"])
    assert.match(read(rel), /stamps=\{run && term && <RunStateStamp run=\{run\} term=\{term\} \/>\}/, rel);
});

test("Section capacity (QA U8, U6): a searchable 'code · title' course filter; '*' explained; no column of dashes", () => {
  const cap = read("../app/(app)/results/SectionCapacity.tsx");
  assert.match(cap, /<input\s+type="search"\s+list=\{listId\}/);
  assert.match(cap, /<option key=\{c\.code\} value=\{c\.label\} \/>/);
  assert.match(cap, /const matches = courseMatcher\(course, courses\);/);
  assert.match(cap, /\* Counted together with another section that meets in the same room at the same time/);
  assert.match(cap, /\.\.\.\(programs\.length\s*\? \[\{ key: "programs"/, "the Programs column only when a section lists one");
  assert.doesNotMatch(cap, /r\.programs\.join\(", "\) \|\| "—"/);
});

test("Dashboard (QA U1, U3, U4, D5, D13, U19): no Draft stamp, 'Status', Final/Draft for previous years, plain events", () => {
  const page = read("../app/(app)/page.tsx");
  assert.doesNotMatch(page, /<Stamp\b/, "'Draft' is said once, on Export");
  assert.doesNotMatch(page, /Status \(Run #/);
  assert.match(page, /header: "Status",/);
  assert.match(page, /scheduleWord\(t, t\.headRun\)/);
  assert.doesNotMatch(page, /howMade\(|`\$\{kind\} · Run #/);
  assert.match(page, /<Panel title=\{`Programs this term · \$\{n\(students\)\} students in \$\{n\(programNames\.length\)\} programs`\} flush>/);
  assert.doesNotMatch(page, /students across/);
  // D5: a program with no students gets "Not in this run", not a review status
  assert.match(page, /\) : outOfRun\(p\) \? \(\s*<span className="faint">Not in this run<\/span>\s*\) : \(\s*<Chip tone=\{statusTone\}>/);
  assert.match(page, /requestsPlacedLine\(sum\.assignments, requests\)/);
  // U3: plain words, no underscores left in, no run numbers in the activity list
  const describe = page.slice(page.indexOf("function describe("));
  assert.match(describe, /auditVerb\(String\(e\.action\)\)/);
  assert.doesNotMatch(describe, /\.replace\("_", " "\)/);
  assert.doesNotMatch(describe, /Run #/);
  // U19: one time format
  assert.match(page, /import \{ when \} from "@\/lib\/time-text";/);
  assert.match(page, /\{when\(e\.ts\)\}/);
  assert.doesNotMatch(page, /hour12: false|toLocaleDateString\(/);
  assert.doesNotMatch(beforeDetails(page), /Run #\{|Run \$\{run\.number\}/, "run numbers only under Details");
  assert.match(page, /Build settings/);
  assert.doesNotMatch(page, /Run settings|\bS3\b/);
});

test("Build (QA U13): one word, Build; run numbers, locks and inputs under Details", () => {
  const page = read("../app/(app)/run/page.tsx");
  assert.match(page, /<PageHeader title="Build the schedule" flowStep=\{2\}>/);
  assert.match(page, /<Panel title="Build">/);
  // PR 4b-1: with room recommendations open, the one primary button accepts them and builds (Erin's click)
  // EGM review (2026-11-11): a check this server can't sign (no signing key) can't be accepted, so the button reads Build
  assert.match(page, /\{running \? "Building…" : accepting \? "Accepting…" : recommendations\.length && !unsigned \? "Accept recommendations and build" : "Build schedule"\}/);
  assert.doesNotMatch(page, /Run scheduler|"Running…"|Save run to history|title="Run"/);
  assert.match(page, /<RunDetails>/);
  const top = beforeDetails(page);
  assert.doesNotMatch(top, /Run #\$\{|plural\(locks, "lock"\)|inputsLine\(/, "numbers, the lock count and the input versions wait for Details");
  assert.doesNotMatch(page, /\bS3\b/);
  assert.match(page, /requestsPlacedLine\(r\.summary\.assignments, r\.summary\.assignments \+ r\.summary\.unplaced\)/);
  // round 9 (review): the Builds on line follows the Keep locked assignments switch
  assert.match(top, /keepLocks\s*\? "The current schedule, with its locked placements kept, except a lock in a room past its seats that is not the Master sheet's and was not saved with the room confirmed"\s*: "The current schedule, with locks cleared for the selected programs"/);
  assert.doesNotMatch(page, /"The current schedule and its locked placements"/);
  // 2026-11-20 (the owner): only the Master sheet's placements and rows saved with the room confirmed stay past a room
  assert.match(page, /The build keeps the Master sheet&apos;s placements and rows saved with this room confirmed where they\s+are\. It moves any other locked placement/);
  assert.doesNotMatch(page, /leaves the office&apos;s placements in such a room/);
  const results = read("../app/(app)/results/page.tsx");
  assert.doesNotMatch(results, /kept unchanged by the next build|leaves the office&apos;s placements where they are/);
  assert.match(results, /"Locked placements are kept by the next build, except a lock in a room past its seats that is not the Master sheet's own and was not saved with the room confirmed\."/);
  // the advanced path from Upload says Build too
  assert.match(read("../app/(app)/upload/page.tsx"), /"Open Build settings"/);
});

test("Class calendar (QA U11): no 'RUN #1 · DRAFT' on the page; the run under Details; the printout keeps DRAFT/FINAL", () => {
  const page = read("../app/(app)/grid/page.tsx");
  assert.doesNotMatch(page, /RunStamp\b/);
  assert.doesNotMatch(page, /`Run \$\{run\.number\}`|"DRAFT"|"FINAL"/);
  // round 9 (review): Details names a test or older run as such, not "Draft"
  assert.match(page, /<RunDetails>\s*Run #\{run\.number\} · version \{version\.number\} · \{runStateWord\(run, term\.headRunId, onLatest\)\}/);
  assert.match(page, /DATA_MODE_SCREEN\[dataModeOf\(term\.dataMode\)\]/, "TEST DATA stays on a Test term's printout");
  // round 9 (review): the print-only stamp says DRAFT or FINAL (no run number), as the cheat sheet's file does
  assert.match(page, /DATA_MODE_SCREEN\[dataModeOf\(term\.dataMode\)\],\s*paperRunWord\(run, onLatest\),/);
  assert.match(page, /status: run\.status === "final" && !onLatest \? "draft" : run\.status,/);
  assert.match(page, /const onLatest = version\.id === latestOf\(term, run\)\.headVersionId;/);
});

test("Settings (QA U18): wide boxes for an address", () => {
  const advisors = read("../app/(app)/settings/AdvisorEmails.tsx");
  assert.match(advisors, /<div key=\{name\} className=\{s\.recipientRow\}>/);
  assert.doesNotMatch(advisors, /className="cluster"/, "no shrink-to-fit row");
  const css = read("../app/(app)/settings/page.module.css");
  assert.match(css, /\.recipientRow \{\s*display: grid;\s*grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, 20rem\), 1fr\)\);/);
  assert.match(css, /\.wide \{\s*max-width: 40rem;/);
});
