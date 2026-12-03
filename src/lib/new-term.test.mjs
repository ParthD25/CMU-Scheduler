// node --test src/lib/new-term.test.mjs  (Node >= 23.6 strips the types from new-term.ts)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { copySourceFor, defaultCopySource, defaultNewTermWorkspace, termOrder } from "./new-term.ts";

const terms = [
  { id: "t-fall-2025", season: "Fall", year: 2025 },
  { id: "t-spring-2026", season: "Spring", year: 2026 },
  { id: "t-fall-2024", season: "Fall", year: 2024 },
];

test("round 8 U12: with nothing chosen, a new term copies from the previous term; Nothing is an explicit choice", () => {
  const target = { season: "Fall", year: 2026 };
  assert.equal(defaultCopySource(terms, target), "t-spring-2026");
  assert.equal(copySourceFor(undefined, terms, target), "t-spring-2026", "not chosen yet: the previous term");
  assert.equal(copySourceFor("", terms, target), "", "the empty option is Nothing: start empty, and stays chosen");
  assert.equal(copySourceFor("t-fall-2024", terms, target), "t-fall-2024");
});

test("a year older than everything on file copies from the oldest term; no terms means nothing to copy", () => {
  assert.equal(defaultCopySource(terms, { season: "Fall", year: 2023 }), "t-fall-2024");
  assert.equal(defaultCopySource([], { season: "Fall", year: 2026 }), "");
  assert.ok(termOrder({ year: 2026, season: "Spring" }) < termOrder({ year: 2026, season: "Summer" }));
  assert.ok(termOrder({ year: 2026, season: "Fall" }) < termOrder({ year: 2027, season: "Spring" }));
});

test("round 9 (QA D6): a test term is never the default copy source; the newest non-test term before the new one is", () => {
  const mixed = [
    { id: "t-fall-2025", season: "Fall", year: 2025, dataMode: "real" },
    { id: "t-spring-2026", season: "Spring", year: 2026, dataMode: "synthetic" },
    { id: "t-qa-wrong-files", season: "Fall", year: 2026, dataMode: "test" },
  ];
  const target = { season: "Spring", year: 2027 };
  assert.equal(defaultCopySource(mixed, target), "t-spring-2026", "the newer test term is skipped");
  assert.equal(copySourceFor(undefined, mixed, target), "t-spring-2026");
  assert.equal(copySourceFor("t-qa-wrong-files", mixed, target), "t-qa-wrong-files", "staff may still choose a test term");
  // only test terms on file: nothing, never a test term
  assert.equal(defaultCopySource([{ id: "t-test", season: "Fall", year: 2026, dataMode: "test" }], target), "");
  // an unknown or missing mode reads as real (dataModeOf), so it can be the source
  assert.equal(defaultCopySource([{ id: "t-odd", season: "Fall", year: 2026, dataMode: "pilot" }], target), "t-odd");
  // a year older than every non-test term: the oldest non-test term
  assert.equal(defaultCopySource(mixed, { season: "Fall", year: 2020 }), "t-fall-2025");
});

test("round 10 review: with more than one workspace a new term goes to the default copy source's workspace (else the current one), and the form sends it", () => {
  const terms = [
    { id: "a-fall-2026", season: "Fall", year: 2026, workspaceId: "wsA" },
    { id: "b-spring-2027", season: "Spring", year: 2027, workspaceId: "wsB" },
    { id: "b-test", season: "Summer", year: 2027, workspaceId: "wsB", dataMode: "test" },
  ];
  assert.equal(defaultNewTermWorkspace(terms, { season: "Fall", year: 2027 }, "wsC"), "wsB", "the newest non-test term before it is wsB's");
  assert.equal(defaultNewTermWorkspace(terms, { season: "Spring", year: 2027 }, "wsC"), "wsA");
  assert.equal(defaultNewTermWorkspace([], { season: "Fall", year: 2027 }, "wsC"), "wsC", "nothing to copy: the current workspace");
  // the form: a Workspace choice with more than one (the platform operator always has), whose terms are the copy
  // choices (a term copies only from its own workspace), and the workspace in the request
  const form = readFileSync(new URL("../components/NewTermForm.tsx", import.meta.url), "utf8");
  assert.match(form, /const pickWorkspace = workspaces\.length > 1;/);
  assert.match(form, /<Field label="Workspace">/);
  assert.match(form, /copySourceFor\(copyFrom, copyChoices, \{ season, year \}\)/);
  assert.match(form, /\.\.\.\(pickWorkspace \? \{ workspaceId \} : \{\}\)/);
});

test("#122: the form's words match what it does (opens Upload, uploads nothing; the copy list is what createTerm copies)", () => {
  const form = readFileSync(new URL("../components/NewTermForm.tsx", import.meta.url), "utf8");
  assert.match(form, /past \? "Add past year and open Upload" : "Create term and open Upload"/);
  assert.doesNotMatch(form, /and upload (its )?files/, "the button creates the term and opens Upload; it uploads nothing");
  assert.match(form, /Create the term, then on Upload drop the four school workbooks and press Build schedule\./);
  assert.match(form, /press Convert only, then Store/, "Upload's button is Convert only");
  // every field createTerm copies from the source is named in the hint (unit targets and To/CC via copiedSettings)
  const store = readFileSync(new URL("./store.ts", import.meta.url), "utf8");
  for (const [field, words] of [
    ["programs", "Programs"],
    ["advisorEmails", "advisor addresses"],
    ["settingsDefaults", "settings defaults"],
    ["savedMappings", "saved column mappings"],
  ]) {
    assert.match(store, new RegExp(`${field}: src\\?\\.get\\("${field}"\\)`), `createTerm copies ${field}`);
    assert.ok(form.includes(words), `the hint names ${field} as "${words}"`);
  }
  assert.match(store, /\["unitTargets", "programRecipients", \.\.\.\(withSectionMax/);
  for (const words of ["unit targets", "the To/CC per program", "the course choices (A or B) with the picks", "Also copy the section maxes set on the Rooms page", "Personal exemption answers stay with the term where you saved them"]) {
    assert.ok(form.includes(words), `the form says "${words}"`);
  }
});
