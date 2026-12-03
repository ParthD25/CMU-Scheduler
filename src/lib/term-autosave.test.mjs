// node --test src/lib/term-autosave.test.mjs — round 9 (C2-C4): what the Build page's settings and unit-target boxes
// and the Export panel's To/CC save, and which programs a save sends (the server merges by program). Synthetic data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { parseUnitTarget, unitTargetsValue, unitTargetTexts, fileTargetHint, changedPrograms, changedSettings, recipientsValue, UNIT_TARGET_MAX } = await import("./term-autosave.ts");
const store = await import("./store.ts");

test("parseUnitTarget: empty is the file's (null), whole numbers 1-400, anything else is not valid", () => {
  assert.equal(parseUnitTarget(""), null);
  assert.equal(parseUnitTarget("  "), null);
  assert.equal(parseUnitTarget("36"), 36);
  assert.equal(parseUnitTarget(" 48 "), 48);
  for (const t of ["0", "401", "4.5", "-3", "abc", "3e1"]) assert.equal(parseUnitTarget(t), undefined, t);
  assert.equal(UNIT_TARGET_MAX, store.UNIT_TARGET_MAX, "one bound for the box and the server");
});

test("unit targets: the boxes as they open, the form's value (an invalid box left out), the placeholder", () => {
  assert.deepEqual(unitTargetTexts(["BIDA", "MAM"], { BIDA: 36 }), { BIDA: "36", MAM: "" });
  assert.deepEqual(unitTargetTexts(["BIDA"], undefined), { BIDA: "" });
  assert.deepEqual(unitTargetsValue({ BIDA: "40", MAM: "", PPM: "x" }), { BIDA: 40, MAM: null });
  assert.equal(fileTargetHint(36), "from the programs file: 36");
  assert.equal(fileTargetHint(0), "none in the programs file");
});

test("changedPrograms: only what differs from the saved values; a missing saved value is null; {} when nothing", () => {
  assert.deepEqual(changedPrograms({ BIDA: 40, MAM: null }, { BIDA: 36 }), { BIDA: 40 });
  assert.deepEqual(changedPrograms({ BIDA: null }, { BIDA: 36 }), { BIDA: null }, "clearing a saved target");
  assert.deepEqual(changedPrograms({ BIDA: 36, MAM: null }, { BIDA: 36 }), {});
  const r = { to: "adv.one@school.edu", cc: "" };
  assert.deepEqual(changedPrograms({ BIDA: r }, { BIDA: { ...r } }), {});
  assert.deepEqual(changedPrograms({ BIDA: { ...r, cc: "dir@school.edu" } }, { BIDA: r }), { BIDA: { ...r, cc: "dir@school.edu" } });
});

test("recipientsValue: only rows typed in, trimmed, and only while every address in them is well-formed", () => {
  const rows = {
    BIDA: { to: " adv.one@school.edu ", cc: "" },
    MAM: { to: "adv.two@school.edu", cc: "not-an-address" },
    PPM: { to: "adv.three@school.edu", cc: "" },
  };
  assert.deepEqual(recipientsValue(rows, new Set(["BIDA", "MAM"])), { BIDA: { to: "adv.one@school.edu", cc: "" } });
  assert.deepEqual(recipientsValue(rows, new Set()), {}, "rows filled from Settings or the files are not this term's");
  assert.deepEqual(recipientsValue(rows, new Set(["GONE"])), {});
});

// Review round 9: a row emptied, or typed back to what Settings or the files give, stayed the term's own for good, so
// the program started blank (or frozen) on this term and later Settings changes never reached it.
test("recipientsValue: an emptied row, or one typed back to its fallback, is null and clears the term's row", () => {
  const rows = {
    BIDA: { to: " ", cc: "" },
    MAM: { to: "set.two@school.edu", cc: "dir@school.edu " },
    PPM: { to: "own.three@school.edu", cc: "" },
  };
  const typed = new Set(["BIDA", "MAM", "PPM"]);
  const fallback = { BIDA: { to: "set.one@school.edu", cc: "" }, MAM: { to: "set.two@school.edu", cc: "dir@school.edu" }, PPM: { to: "set.three@school.edu", cc: "" } };
  assert.deepEqual(recipientsValue(rows, typed, fallback), { BIDA: null, MAM: null, PPM: { to: "own.three@school.edu", cc: "" } });
  // before Settings load there is no fallback: only the emptied row clears
  assert.deepEqual(recipientsValue(rows, typed, null), { BIDA: null, MAM: { to: "set.two@school.edu", cc: "dir@school.edu" }, PPM: { to: "own.three@school.edu", cc: "" } });
  // a null against no saved row sends nothing; against a saved row it clears it
  assert.deepEqual(changedPrograms({ BIDA: null }, {}), {});
  assert.deepEqual(changedPrograms({ BIDA: null }, { BIDA: { to: "", cc: "" } }), { BIDA: null });
  const panel = readFileSync(new URL("../app/(app)/exports/ProgramMessage.tsx", import.meta.url), "utf8");
  assert.match(panel, /startingRecipients\(programs\.map\(\(p\) => \(\{ \.\.\.p, termRecipients: null \}\)\), info\.programRecipients, \{ testTerm \}\)/);
  assert.match(panel, /empty both boxes of a row to go back to/);
});

test("Build saves its settings and the unit targets as they change (useAutosave, SaveStatus, patchTerm)", () => {
  const build = readFileSync(new URL("../app/(app)/run/page.tsx", import.meta.url), "utf8");
  assert.match(build, /const patch = changedSettings\(v, savedSettings\.current\);/);
  assert.match(build, /api\.patchTerm\(term\.id, \{ settingsDefaults: patch \}, opts\)/);
  assert.match(build, /\{ key: term\.id, enabled: term\.status === "open" \}/, "a closed term saves nothing");
  assert.match(build, /api\.patchTerm\(term\.id, \{ unitTargets: patch \}, opts\)/);
  assert.match(build, /if \(!Object\.keys\(patch\)\.length\) return;/, "a save that changes nothing sends nothing");
  assert.match(build, /<SaveStatus status=\{settingsSave\.status\} onRetry=\{settingsSave\.retry\} \/>/);
  assert.match(build, /The next build starts from these settings\./);
});

// Review round 9: Build's settings save sent the whole object, so a tab opened earlier put back another tab's older
// value for the settings it never touched.
test("changedSettings: only the settings that differ from the saved ones", () => {
  const saved = { weightBalance: 10, weightMini: 3, rebalance: true };
  assert.deepEqual(changedSettings({ ...saved, weightBalance: 12 }, saved), { weightBalance: 12 });
  assert.deepEqual(changedSettings({ ...saved }, saved), {});
  assert.deepEqual(changedSettings({ ...saved, rebalance: false, weightMini: 5 }, saved), { rebalance: false, weightMini: 5 });
  // 2026-11-20: the TBA answer is saved on its own (the Build page's Policies row, the build's question), never here:
  // a "yes" equals the default and a Reset would write it over a "no"
  assert.deepEqual(changedSettings({ ...saved, placeTba: false }, saved), {});
  assert.deepEqual(changedSettings({ ...saved, placeTba: true }, { ...saved, placeTba: false }), {});
  assert.deepEqual(changedSettings({ ...saved, weightBalance: 12, placeTba: false }, saved), { weightBalance: 12 });
});

// Review round 9 (recheck): after a save the baseline is what this tab sent, not the server's merge. Before, tab B took
// the merged copy (with tab A's newer weightMini) as saved while its form still held the old weightMini, so B's next
// change sent the old value back.
test("two tabs: a tab never sends back a setting it didn't change", () => {
  const build = readFileSync(new URL("../app/(app)/run/page.tsx", import.meta.url), "utf8");
  assert.match(build, /savedSettings\.current = \{ \.\.\.savedSettings\.current, \.\.\.patch \};/);
  assert.doesNotMatch(build, /savedSettings\.current = \{ \.\.\.SETTINGS_DEFAULTS, \.\.\.r\.term\.settingsDefaults \}/);
  // tab B loaded weightMini 3; tab A then saved weightMini 5 on the server. B changes weightBalance twice.
  let server = { weightBalance: 10, weightMini: 5, rebalance: true };
  let baseline = { weightBalance: 10, weightMini: 3, rebalance: true };
  let form = { ...baseline };
  for (const balance of [12, 14]) {
    form = { ...form, weightBalance: balance };
    const patch = changedSettings(form, baseline);
    assert.deepEqual(patch, { weightBalance: balance });
    server = { ...server, ...patch };
    baseline = { ...baseline, ...patch };
  }
  assert.equal(server.weightMini, 5, "tab A's change stays");
});

// Review round 9: a unit target typed less than 1.2 s before Run was not in the build (the build reads the term's
// targets from the server); Run now waits for that save first.
test("Run scheduler waits for the unit-target save before it reads the term's targets", () => {
  const build = readFileSync(new URL("../app/(app)/run/page.tsx", import.meta.url), "utf8");
  const settleAt = build.indexOf("await (targetsSaved.current?.() ?? Promise.resolve())");
  assert.ok(settleAt > 0, "the build awaits the targets' settle()");
  assert.ok(settleAt < build.indexOf("built = await scheduleAndSave(ds, datasetId, head, headRunId,"), "before the first build attempt");
  assert.match(build, /The unit targets did not save, so nothing was built: /);
  assert.match(build, /<UnitTargets term=\{term\} programs=\{programs\} frozen=\{frozen\} settleRef=\{targetsSaved\} \/>/);
  assert.match(build, /settleRef\.current = settle;/);
});

test("Export's email panel saves the rows typed in for this term; the page passes the term's rows to the rule", () => {
  const panel = readFileSync(new URL("../app/(app)/exports/ProgramMessage.tsx", import.meta.url), "utf8");
  assert.match(panel, /recipientsValue\(recipients, typed, fallback\)/);
  assert.match(panel, /api\.patchTerm\(term\.id, \{ programRecipients: patch \}, opts\)/);
  assert.match(panel, /\{ key: term\.id, enabled: term\.status !== "archived" \}/);
  assert.match(panel, /<SaveStatus status=\{termSave\.status\} onRetry=\{termSave\.retry\} \/>/);
  assert.match(panel, /onChange=\{\(e\) => typeRow\(r\.name, \{ to: e\.target\.value/, "typing marks the row as this term's");
  assert.match(panel, /Remember for every term/, "the workspace-wide save stays");
  const page = readFileSync(new URL("../app/(app)/exports/page.tsx", import.meta.url), "utf8");
  assert.match(page, /termRecipients: termRecipients\?\.\[p\.name\] \?\? null/);
});

test("2026-11-20 (the build plan 4): the preferences setting is saved on its own, never by the settings autosave", () => {
  const saved = { weightBalance: 10, rebalance: true };
  assert.deepEqual(changedSettings({ ...saved, usePreferences: true }, saved), {});
  assert.deepEqual(changedSettings({ ...saved, usePreferences: false }, { ...saved, usePreferences: true }), {});
  assert.deepEqual(changedSettings({ ...saved, weightBalance: 12, usePreferences: true }, saved), { weightBalance: 12 });
});
