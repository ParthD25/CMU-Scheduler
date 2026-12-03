// node --test src/lib/review-words.test.mjs — round 9 wave 2 (QA U10, D9): Review › Students in plain words. A version
// reads "Version 5 · Undo · latest"; the Locked filter says what is locked and where the locks came from; the run
// label, its number, the seed and the lock count sit behind Details; the student list uses the page's height.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const W = await import("./review-words.ts");
const review = readFileSync(new URL("../app/(app)/review/page.tsx", import.meta.url), "utf8");

test("QA U10: a version is 'Version 5 · Undo · latest', with the kind in words", () => {
  assert.equal(W.versionLabel({ number: 5, kind: "undo" }, { latest: true, viewing: true }), "Version 5 · Undo · latest");
  assert.equal(W.versionLabel({ number: 3, kind: "move" }, { latest: false, viewing: true }), "Version 3 · Move · viewing");
  assert.equal(W.versionLabel({ number: 1, kind: "engine" }, { latest: false, viewing: false }), "Version 1 · Build");
  assert.equal(W.versionLabel({ number: 7, kind: "batch", via: "ask" }, { latest: false, viewing: false }), "Version 7 · Ask change");
  assert.equal(W.versionLabel({ number: 8, kind: "batch", via: "ask", revertOf: "v7" }, { latest: true, viewing: false }), "Version 8 · Ask change undone · latest");
  assert.equal(W.versionLabel({ number: 9, kind: "batch" }, { latest: false, viewing: false }), "Version 9 · Change");
  for (const [kind, word] of Object.entries(W.VERSION_WORDS)) {
    assert.ok(!/_/.test(word) && word[0] === word[0].toUpperCase(), `${kind}: "${word}"`);
  }
});

test("round 9 (review): History's own words go through versionKindWords, so only Ask's batches say Ask", () => {
  const words = { ...W.VERSION_WORDS, engine: "Built", batch: "Change" };
  assert.equal(W.versionKindWords({ kind: "batch" }, words), "Change", "a staff swap or a requirement drop");
  assert.equal(W.versionKindWords({ kind: "batch", via: "advisor" }, words), "Change");
  assert.equal(W.versionKindWords({ kind: "batch", via: "ask" }, words), "Ask change");
  assert.equal(W.versionKindWords({ kind: "batch", via: "ask", revertOf: "v7" }, words), "Ask change undone");
  assert.equal(W.versionKindWords({ kind: "engine" }, words), "Built", "the page's own word");
  assert.equal(W.versionKindWords({ kind: "engine" }), "Build", "Review's by default");
});

test("QA D9: the Locked filter in words, with the Master sheet's share when the first build kept letters", () => {
  assert.equal(
    W.lockedWords(333, 1667, 1667),
    "333 students have a locked placement (1,667 placements): a re-run keeps them where they are. 1,667 placements were kept from the Master sheet when this schedule was first built.",
  );
  assert.equal(W.lockedWords(2, 3, 0), "2 students have a locked placement (3 placements): a re-run keeps them where they are.");
  assert.equal(W.lockedWords(1, 1, 1), "1 student has a locked placement (1 placement): a re-run keeps it where it is. 1 placement was kept from the Master sheet when this schedule was first built.");
  assert.equal(W.lockedWords(0, 0, 0), "No placement is locked: a re-run may move any student.");
});

test("Review applies the words: no run stamp for the working draft, Details for the numbers, the list at page height", () => {
  assert.ok(!/RunStamp/.test(review), "no 'Run #1 · Draft' stamp on Review");
  // round 9 (review): the stamp Results and the Class calendar share (Final, Test run, Older run; nothing for the draft)
  assert.match(review, /stamps=\{run && term && <RunStateStamp run=\{run\} term=\{term\} \/>\}/);
  assert.ok(!/function ReviewStamp/.test(review));
  // round 9 (review, QA U19): Review's times in the one format, with ET, not results/shared's local-time copy
  assert.match(review, /import \{ when \} from "@\/lib\/time-text";/);
  assert.match(review, /\{v\.actor\} · \{when\(v\.createdAt\)\}/);
  assert.match(review, /<Panel title="Versions">/, "no 'Run #1' eyebrow on the Versions panel");
  assert.match(review, /<p className="strong" data-kind=\{v\.kind\}>\s*\{versionLabel\(v, \{ latest: v\.id === run\.headVersionId, viewing: v\.id === version\.id \}\)\}/);
  assert.ok(!/<span className="mono strong">v\{v\.number\}<\/span>/.test(review), "no 'v5' heading");
  const details = review.slice(review.indexOf("<RunDetails>"), review.indexOf("</RunDetails>"));
  assert.match(details, /Run #\{run\.number\}/);
  assert.match(details, /seed \{run\.settings\.seed\}/);
  assert.match(details, /locked \{lockedRows === 1 \? "placement" : "placements"\}/);
  // outside Details, no run number is printed (the restore dialog names the version only)
  const outside = review.replace(details, "");
  assert.ok(!/Run #\$\{run\.number\}|Run #\{run\.number\}/.test(outside), "a run number outside Details");
  assert.match(review, /title=\{restoreTarget \? `Restore version \$\{restoreTarget\.number\}` : ""\}/);
  assert.match(review, /maxHeight="max\(360px, calc\(100vh - 230px\)\)"/, "the student list uses the page's height");
  assert.ok(!/maxHeight=\{540\}/.test(review));
  assert.match(review, /title=\{f\.id === "locked" \? lockedLine : f\.hint\}/);
  assert.match(review, /const lockedLine = lockedWords\(counts\.locked, lockedRows, run\.seededFromMaster\?\.kept \?\? 0\);/);
  assert.match(review, /\{flags\.has\("locked"\) && <p className="tiny muted">\{lockedLine\}<\/p>\}/);
});
