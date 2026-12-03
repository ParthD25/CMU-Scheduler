import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (err) {
      if (/^\.\.?\//.test(spec)) return next(`${spec}.ts`, ctx);
      throw err;
    }
  },
});

const storage = (mem) => ({
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => void mem.set(k, String(v)),
  removeItem: (k) => void mem.delete(k),
  clear: () => mem.clear(),
  get length() {
    return mem.size;
  },
  key: (i) => [...mem.keys()][i] ?? null,
});
globalThis.sessionStorage = storage(new Map());
globalThis.localStorage = storage(new Map());

const { bindSession } = await import("./session.ts");
const { readTermSecret, rememberTermSecret } = await import("./term-secret.ts");
const { originalIdOf, rememberOriginalId } = await import("./original-ids.ts");
const SECRET = "alpha-secret-0123456789";

// 2026-10-31 (round 2 H): this test once asserted the device copies were adopted, unverified, by whoever signed in
// next in the tab; they now go to the first signed-in account that verifies them against its own term
test("a fresh tab: an older build's device copies go to the signed-in account that verifies them; sign-out and the next account never see them", async () => {
  // a new tab, a browser restart or a deploy: sessionStorage is empty, the secret is still where the older build left it
  sessionStorage.clear();
  const { pseudonymizer } = await import("../app/(app)/upload/csv.ts");
  const { adoptLegacyCopies, termSecretVerifier } = await import("./term-secret.ts");
  const stored = await (await pseudonymizer(SECRET))("alovelace");
  localStorage.setItem("heinz.termSecret.v1.termA", SECRET);
  localStorage.setItem("heinz.originalIds.v1.termA", JSON.stringify({ [stored]: "alovelace" }));
  bindSession("u1"); // the gate's first onAuthStateChanged, before any page renders
  assert.equal(readTermSecret("termA"), "", "not used before it is checked");
  assert.equal(localStorage.getItem("heinz.termSecret.v1.termA"), SECRET, "reading moves nothing");
  assert.equal(await adoptLegacyCopies({ id: "termA", secretVerifier: await termSecretVerifier(SECRET) }), "adopted");
  assert.equal(localStorage.getItem("heinz.termSecret.v1.termA"), null, "out of the shared keys once verified");
  assert.equal(localStorage.getItem("heinz.originalIds.v1.termA"), null);
  assert.equal(readTermSecret("termA"), SECRET, "copied into the tab once it matches");
  assert.equal(originalIdOf("termA", stored), "alovelace");
  bindSession(null); // sign-out
  assert.equal(sessionStorage.getItem("heinz.termSecret.v1.termA"), null, "this tab's copy is gone");
  assert.equal(sessionStorage.getItem("heinz.originalIds.v1.termA"), null);
  assert.ok(localStorage.getItem("heinz.legacyCopies.v1.u1").includes(SECRET), "kept for u1 alone: it may be the only copy");
  bindSession("u2"); // the next account in this tab
  assert.equal(readTermSecret("termA"), "");
  assert.equal(await adoptLegacyCopies({ id: "termA", secretVerifier: await termSecretVerifier(SECRET) }), "none");
  assert.equal(originalIdOf("termA", stored), null);
  bindSession(null);
  localStorage.clear();
  sessionStorage.clear();
});

test("bindSession forgets the term secret on sign-out and on an account change, not on a reload", () => {
  bindSession("u1");
  rememberTermSecret("termA", SECRET);
  bindSession(null); // sign-out
  assert.equal(readTermSecret("termA"), "");

  bindSession("u1");
  rememberTermSecret("termA", SECRET);
  rememberOriginalId("termA", "s0000001", "alovelace");
  bindSession("u2"); // another account in the same tab
  assert.equal(readTermSecret("termA"), "");
  assert.equal(originalIdOf("termA", "s0000001"), null, "the original-ID map goes with it");

  bindSession("u1");
  rememberTermSecret("termA", SECRET);
  bindSession("u1"); // the same person after a reload
  assert.equal(readTermSecret("termA"), SECRET);
});

// ---------- 2026-11-08 (PR #131 test report): checked on Upload but not saved ----------
test("a check with no errors is unsaved until this tab saves it or keeps the saved dataset on purpose", async () => {
  const S = await import("./session.ts");
  S.clearSession();
  const a = await S.datasetFingerprint({ dataset: { students: [1], sections: [] }, masterSeed: [] });
  const b = await S.datasetFingerprint({ dataset: { students: [2], sections: [] }, masterSeed: [] });
  assert.equal(a, await S.datasetFingerprint({ dataset: { students: [1], sections: [] }, masterSeed: [] }), "the same dataset reads the same");
  assert.notEqual(a, b);
  assert.equal(S.checkedButUnsaved("t1", "d1"), false, "nothing checked");
  S.noteChecked("t1", a);
  assert.equal(S.checkedButUnsaved("t1", "d1"), true, "Convert only: checked, not saved");
  assert.equal(S.checkedButUnsaved("t2", "d1"), false, "another term");
  S.noteResolved("t2", a, "d1");
  assert.equal(S.checkedButUnsaved("t1", "d1"), true, "another term's save resolves nothing");
  S.noteResolved("t1", a, "d1");
  assert.equal(S.checkedButUnsaved("t1", "d1"), false, "saved (Open Build settings) or kept (Cancel)");
  S.noteChecked("t1", a);
  assert.equal(S.checkedButUnsaved("t1", "d1"), false, "the same check again (Upload re-checks on return) stays saved");
  S.noteChecked("t1", b);
  assert.equal(S.checkedButUnsaved("t1", "d1"), true, "different files, a mapping or a fix: a new dataset, not saved");
  S.noteChecked("t2", b);
  assert.equal(S.checkedButUnsaved("t2", "d1"), true, "a check of another term starts unsaved");
  S.clearSession();
  assert.equal(S.checkedButUnsaved("t2", "d1"), false, "sign-out and a term change forget it");
});

// ---------- 2026-11-14 (PR #132 review): one model for files on Upload not saved ----------
const seed = (letter) => [{ studentId: "s1", section: `95-703 ${letter}` }];

test("the fingerprint is what Upload's save sends createDataset: the same tables with another Master letter or room are new", async () => {
  const S = await import("./session.ts");
  const tables = { students: [1], sections: [{ id: "95-703 A" }] };
  const a = await S.datasetFingerprint({ dataset: tables, masterSeed: seed("A") });
  assert.equal(a, await S.datasetFingerprint({ dataset: { ...tables }, masterSeed: seed("A") }), "the same save reads the same");
  assert.notEqual(a, await S.datasetFingerprint({ dataset: tables, masterSeed: seed("B") }), "a corrected letter, same tables: a new dataset");
  assert.notEqual(a, await S.datasetFingerprint({ dataset: { ...tables, rooms: [{ room: "HBH 1202", seats: 50 }] }, masterSeed: seed("A") }), "a room from the convert: a new dataset");
  assert.equal(await S.datasetFingerprint({ dataset: tables, masterSeed: undefined }), await S.datasetFingerprint({ dataset: tables, masterSeed: [] }), "no seed reads as an empty one");
  S.clearSession();
  S.noteChecked("t1", a);
  S.noteResolved("t1", a, "d1");
  S.noteChecked("t1", await S.datasetFingerprint({ dataset: tables, masterSeed: seed("B") }));
  assert.equal(S.checkedButUnsaved("t1", "d1"), true, "the letter fixed after the save: Build would lock the old letters");
  S.clearSession();
});

test("what this tab saved is kept apart from the check: a cleared or failed check never forgets it", async () => {
  const S = await import("./session.ts");
  S.clearSession();
  const a = await S.datasetFingerprint({ dataset: { students: [1] }, masterSeed: [] });
  const b = await S.datasetFingerprint({ dataset: { students: [2] }, masterSeed: [] });
  S.noteChecked("t1", a);
  S.noteResolved("t1", a, "d1");
  S.forgetCheck(); // a file removed from its slot (nothing staged)
  assert.equal(S.checkedButUnsaved("t1", "d1"), false, "nothing staged: nothing to warn about");
  S.noteChecked("t1", a); // the same file put back
  assert.equal(S.checkedButUnsaved("t1", "d1"), false, "the same files after a clear stay saved");
  S.noteUnchecked("t1"); // a wrong column: the check found errors
  S.noteChecked("t1", a); // the column put back
  assert.equal(S.checkedButUnsaved("t1", "d1"), false, "the same files after a failed check stay saved");
  S.noteChecked("t1", b);
  assert.equal(S.checkedButUnsaved("t1", "d1"), true, "other files are not saved");
  S.noteResolved("t2", b, "d1");
  assert.equal(S.checkedButUnsaved("t1", "d1"), true, "another term's save resolves nothing here");
  S.clearSession();
  S.noteChecked("t1", a);
  assert.equal(S.checkedButUnsaved("t1", "d1"), true, "sign-out and a term change forget what was saved too");
  S.clearSession();
});

test("files on Upload: none staged, staged with errors, a failed convert, an engine failure, workbooks not converted", async () => {
  const S = await import("./session.ts");
  S.clearSession();
  const a = await S.datasetFingerprint({ dataset: { students: [1] }, masterSeed: [] });
  S.noteChecked("t1", a);
  S.noteResolved("t1", a, "d1");
  assert.equal(S.checkedButUnsaved("t1", "d1"), false);
  // no files staged: nothing to warn about
  S.forgetCheck();
  assert.equal(S.checkedButUnsaved("t1", "d1"), false, "nothing staged");
  // files staged whose check found errors (or a slot still empty, or a convert's slots before their check answers)
  S.noteUnchecked("t1");
  assert.equal(S.checkedButUnsaved("t1", "d1"), true, "staged with errors: not the saved data, whatever they are");
  assert.equal(S.checkedButUnsaved("t2", "d1"), false, "another term");
  // an engine or network failure of a re-check notes nothing: the previous state stands (the page leaves the record)
  S.noteChecked("t1", a);
  assert.equal(S.checkedButUnsaved("t1", "d1"), false, "the saved files checked again, then an engine failure: still saved");
  // 2026-11-14 (re-review): an edit's check (a file, a mapping, a fix, a pick): the page makes the files unsaved before
  // it asks the engine, and a failure notes nothing more
  S.noteUnchecked("t1");
  assert.equal(S.checkedButUnsaved("t1", "d1"), true, "an edit whose check failed at the engine: not the saved data");
  S.noteChecked("t1", a);
  assert.equal(S.checkedButUnsaved("t1", "d1"), false, "the edit undone and checked: the saved data again");
  // workbooks staged but not converted, or whose convert failed: both leave convertedFrom null
  S.memory.draft.termId = "t1";
  S.schoolWorkbookFiles.set("master_sheet", { name: "Master.xlsx" });
  S.memory.convertedFrom = null;
  assert.equal(S.checkedButUnsaved("t1", "d1"), true, "a workbook staged and not converted: Build would use the files saved before");
  assert.equal(S.checkedButUnsaved("t2", "d1"), false, "the staged workbooks are this term's");
  S.forgetCheck(); // a failed convert empties the slots it filled (markConvertFailed)
  assert.equal(S.checkedButUnsaved("t1", "d1"), true, "a failed convert with its workbooks still staged");
  S.memory.convertedFrom = "master_sheet=Master.xlsx|1|1";
  assert.equal(S.checkedButUnsaved("t1", "d1"), false, "converted, the check not noted: the record decides");
  S.noteUnchecked("t1");
  assert.equal(S.checkedButUnsaved("t1", "d1"), true, "converted, its check not answered yet");
  S.clearSession();
  assert.equal(S.checkedButUnsaved("t1", "d1"), false, "sign-out and a term change forget the staged workbooks");
});

// 2026-11-14 (PR #132 re-review): a Cancel at "Replace the saved dataset?" overwrote what was saved
test("a Cancel at Replace is kept beside what was saved, never in its place; the next save replaces both", async () => {
  const S = await import("./session.ts");
  S.clearSession();
  const fp = (n) => S.datasetFingerprint({ dataset: { students: [n] }, masterSeed: [] });
  const [a, b, c] = await Promise.all([fp(1), fp(2), fp(3)]);
  S.noteChecked("t1", a);
  S.noteResolved("t1", a, "d1"); // saved A
  S.noteChecked("t1", b);
  assert.equal(S.checkedButUnsaved("t1", "d1"), true, "B staged: not saved");
  S.noteResolved("t1", b, "d1", true); // Cancel at Replace with B staged
  assert.equal(S.checkedButUnsaved("t1", "d1"), false, "B kept unsaved on purpose");
  S.noteChecked("t1", a);
  assert.equal(S.checkedButUnsaved("t1", "d1"), false, "the saved files put back after a Cancel still read as saved");
  S.noteChecked("t1", b);
  assert.equal(S.checkedButUnsaved("t1", "d1"), false, "the files kept on purpose too");
  S.noteChecked("t1", c);
  S.noteResolved("t1", c, "d3"); // saved C: the term's latest dataset is d3 now
  assert.equal(S.checkedButUnsaved("t1", "d3"), false, "C saved");
  S.noteChecked("t1", b);
  assert.equal(S.checkedButUnsaved("t1", "d3"), true, "kept before a later save: not the saved data any more");
  S.noteChecked("t1", a);
  assert.equal(S.checkedButUnsaved("t1", "d3"), true, "saved before a later save: not the saved data any more");
  S.noteResolved("t2", a, "d3", true);
  assert.equal(S.checkedButUnsaved("t1", "d3"), true, "another term's Cancel keeps nothing here");
  S.noteChecked("t1", b);
  S.noteResolved("t1", b, "d1", true); // a Cancel beside a dataset that is no longer the one saved here
  S.noteChecked("t1", c);
  assert.equal(S.checkedButUnsaved("t1", "d1"), true, "a Cancel beside another dataset replaces what was saved, never adds to it");
  S.clearSession();
});

// 2026-11-14 (PR #132 third review): the tab read "saved" from its own memory and never against the term's latest dataset
test("files saved or kept beside a dataset that is no longer the term's latest are not the saved data", async () => {
  const S = await import("./session.ts");
  S.clearSession();
  const fp = (n) => S.datasetFingerprint({ dataset: { students: [n] }, masterSeed: [] });
  const [a, b] = await Promise.all([fp(1), fp(2)]);
  S.noteChecked("t1", a);
  S.noteResolved("t1", a, "dA"); // saved A from Upload; A stays staged
  assert.equal(S.checkedButUnsaved("t1", "dA"), false, "A is the term's latest dataset");
  assert.equal(S.checkedButUnsaved("t1", "dC"), true, "another tab or a colleague saved C: Build would build C, not the A on Upload");
  assert.equal(S.checkedButUnsaved("t1", null), true, "no latest dataset: A is not saved");
  S.noteChecked("t1", b);
  S.noteResolved("t1", b, "dC", true); // Cancel at Replace once the latest moved to C: B kept beside C
  assert.equal(S.checkedButUnsaved("t1", "dC"), false, "kept beside the latest dataset");
  S.noteChecked("t1", a);
  assert.equal(S.checkedButUnsaved("t1", "dC"), true, "A was saved as dA, which is not the latest any more");
  S.clearSession();
  // a save that committed but whose answer was lost: noteResolved never ran for B
  S.noteChecked("t1", a);
  S.noteResolved("t1", a, "dA");
  S.noteChecked("t1", b);
  S.noteChecked("t1", a); // A put back
  assert.equal(S.checkedButUnsaved("t1", "dB"), true, "the term's latest is B: A put back is not the saved data");
  assert.equal(S.checkedButUnsaved("t1", "dA"), false);
  S.clearSession();
});

test("sign-out and a term change drop a check still running, so its answer notes nothing", async () => {
  const S = await import("./session.ts");
  const running = S.nextRequest();
  assert.equal(S.isLatest(running), true);
  S.clearSession();
  assert.equal(S.isLatest(running), false, "the check of the term or account just forgotten is no longer the latest");
  assert.equal(S.isLatest(S.nextRequest()), true, "the next check is");
});

test("the notes tell the session's listeners, so Build and the Dashboard redraw when a check lands after they drew", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("./session.ts", import.meta.url), "utf8");
  for (const fn of ["noteChecked", "noteUnchecked", "forgetCheck", "noteResolved"]) {
    const body = src.slice(src.indexOf(`export function ${fn}(`)).split("\n}\n")[0];
    assert.match(body, /\n  notify\(\);$/, `${fn} notifies`);
  }
  assert.match(src, /export function useCheckedButUnsaved\(termId: string, latestDatasetId: string \| null\): boolean \{\s+return useSyncExternalStore\(subscribe, \(\) => checkedButUnsaved\(termId, latestDatasetId\), \(\) => false\);/);
});
