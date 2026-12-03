// node --test src/lib/data-mode.test.mjs — the four data modes agree with each other: the page mark, the file stamp,
// the file-name prefix and the choices offered when a term is created. Real student data is the quiet default (no
// mark on screen, no prefix); anything that isn't real says so everywhere.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { DATA_MODE_CHOICES, DATA_MODE_FILE_PREFIX, DATA_MODE_SCREEN, DATA_MODE_STAMP, DATA_MODES, dataModeOf } = await import("./types.ts");
const { liveTerm, termOf, dataModeOf: adminDataModeOf } = await import("./firebaseAdmin.ts");
const { archiveFilename, programFilesZipName, withDataModePrefix } = await import("./archive-naming.ts");
const { masterDocDescription } = await import("./school-master.ts");

const MODES = ["synthetic", "anonymized", "real", "test"];

test("every mode has a page mark decision, a file stamp and a prefix", () => {
  for (const m of MODES) {
    assert.ok(m in DATA_MODE_SCREEN, `${m} screen`);
    assert.equal(typeof DATA_MODE_STAMP[m], "string", `${m} stamp`);
    assert.equal(typeof DATA_MODE_FILE_PREFIX[m], "string", `${m} prefix`);
  }
});

test("real data carries no mark and no prefix; test and demo data are marked everywhere", () => {
  assert.equal(DATA_MODE_SCREEN.real, null);
  assert.equal(DATA_MODE_FILE_PREFIX.real, "");
  assert.equal(DATA_MODE_STAMP.real, "", "G03: no stamp on a real term's files");
  assert.equal(DATA_MODE_STAMP.anonymized, "");
  assert.equal(DATA_MODE_FILE_PREFIX.anonymized, "");
  assert.equal(DATA_MODE_SCREEN.test, "TEST DATA");
  assert.equal(DATA_MODE_STAMP.test, "TEST DATA");
  assert.equal(DATA_MODE_FILE_PREFIX.test, "TEST_");
  assert.equal(DATA_MODE_SCREEN.synthetic, "DEMO DATA");
  assert.equal(DATA_MODE_FILE_PREFIX.synthetic, "DEMO_");
});

test("the new-term form offers real, test and demo (not the legacy anonymized mode), real first", () => {
  assert.deepEqual(
    DATA_MODE_CHOICES.map((c) => c.value),
    ["real", "test", "synthetic"],
  );
  for (const c of DATA_MODE_CHOICES) {
    assert.ok(c.label.length > 0 && c.detail.length > 0, c.value);
    assert.ok(!/synthetic/i.test(c.label), `${c.value}: plain words, not "synthetic"`);
  }
});

// ---------- round 9 (QA D4): a mode this build doesn't know ----------
// Production ran an older build against a database a newer preview had written a new mode into, and drew an empty red
// box. A missing or unknown mode now reads as "real": no mark, no stamp, no prefix, and nothing throws.
const ODD = [undefined, null, "", "rehearsal", "TEST", "constructor", "__proto__", "toString", 7, ["test"], {}];

test("dataModeOf keeps the four known modes and reads anything else as real", () => {
  assert.deepEqual([...DATA_MODES], MODES);
  for (const m of MODES) assert.equal(dataModeOf(m), m);
  for (const v of ODD) assert.equal(dataModeOf(v), "real", String(v));
  assert.equal(adminDataModeOf, dataModeOf, "firebaseAdmin hands on the same helper");
});

test("an unknown mode draws no page mark, no file stamp and no file-name prefix", () => {
  for (const v of ODD) {
    const m = dataModeOf(v);
    assert.equal(DATA_MODE_SCREEN[m], null, String(v));
    assert.equal(DATA_MODE_STAMP[m], "", String(v));
    assert.equal(DATA_MODE_FILE_PREFIX[m], "", String(v));
    assert.equal(withDataModePrefix("schedule.xlsx", v), "schedule.xlsx", String(v));
    assert.equal(masterDocDescription({ dataMode: v, status: "final", runNumber: 2, versionNumber: 1 }), "", String(v));
  }
  assert.equal(programFilesZipName({ dataMode: "rehearsal" }, true, 3), "program_files_FINAL_run3.zip");
  assert.ok(!archiveFilename({ termName: "Fall 2027", program: "BIDA", kind: "sections", originalName: "s.xlsx", dataMode: "rehearsal" }).startsWith("undefined"));
  assert.equal(withDataModePrefix("schedule.xlsx", "test"), "TEST_schedule.xlsx", "a known mode still gets its prefix");
});

const snapOf = (id, data) => ({ id, exists: data !== null, data: () => data ?? undefined, get: (k) => data?.[k] });

test("termOf: every term read carries a known data mode", () => {
  const base = { name: "Fall 2027", season: "Fall", year: 2027, status: "open", workspaceId: "w1" };
  assert.equal(termOf(snapOf("t1", { ...base, dataMode: "test" })).dataMode, "test");
  assert.equal(termOf(snapOf("t2", { ...base, dataMode: "rehearsal" })).dataMode, "real");
  const missing = termOf(snapOf("t3", base));
  assert.equal(missing.dataMode, "real");
  assert.equal(missing.id, "t3");
  assert.equal(missing.name, "Fall 2027");
  assert.equal(liveTerm(snapOf("t4", { ...base, dataMode: 42 })).dataMode, "real");
  assert.throws(() => liveTerm(snapOf("t5", null)), /Term not found/);
  assert.throws(() => liveTerm(snapOf("t6", { ...base, status: "deleted" })), /Term not found/);
});

test("every server term read goes through termOf, and every page lookup through dataModeOf", () => {
  const src = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const admin = src("./firebaseAdmin.ts");
  assert.match(admin, /export function liveTerm[\s\S]*?return termOf\(snap\);/);
  assert.match(admin, /allowDeleted && snap\.exists \? termOf\(snap\) : liveTerm\(snap\)/);
  assert.equal(admin.match(/fromSnap<Term>/g)?.length, 1, "only termOf itself");
  for (const file of ["./store.ts", "./advisor-store.ts"]) {
    assert.doesNotMatch(src(file), /fromSnap<Term>/, `${file}: term reads use termOf`);
  }
  const store = src("./store.ts");
  assert.equal(store.match(/\.map\(termOf\)/g)?.length, 2, "listTerms and listTermRefs");
  // round 10 (A4): one more, the Advisors tab's queue (a super admin's live terms)
  assert.equal(src("./advisor-store.ts").match(/termOf\((?:snap)?\)|map\(termOf\)/g)?.length, 5);
  assert.match(src("../components/ui.tsx"), /DATA_MODE_SCREEN\[dataModeOf\(mode\)\]/);
  // no page indexes a DATA_MODE_* table with a raw term mode
  for (const file of [
    "../components/AppShell.tsx",
    "../app/(app)/grid/page.tsx",
    "../app/(app)/history/page.tsx",
    "../app/(app)/exports/page.tsx",
    "../app/(app)/run/page.tsx",
    "./school-master.ts",
    "./archive-naming.ts",
  ]) {
    assert.doesNotMatch(src(file), /(DATA_MODE_[A-Z_]+|MODE_WORDS)\[(?!dataModeOf\()/, file);
  }
});
