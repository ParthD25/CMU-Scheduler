// node --test src/lib/ask-undo-words.test.mjs — round 9 wave 2 (QA D10, D11): an Ask undo says plainly that it is a
// new version ("Undone, saved as version 3."), the drawer's chips say the same, and Review shows no second Undo button
// behind the Undo dialog (the header's Undo is hidden from the question on, and comes back if the row goes away).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { undoneLine } = await import("./ask-undo-words.ts");
const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const button = src("../components/AskUndoButton.tsx");
const box = src("../components/AskBox.tsx");
const review = src("../app/(app)/review/page.tsx");

const res = (reverted, left = [], versionNumber = 3) => ({ runId: "r1", versionId: "v", versionNumber, parentVersionId: "p", reverted, alreadyBack: 0, left });

test("QA D10: 'Undone, saved as version 3.' when every row came back; counts only when some stayed", () => {
  assert.equal(undoneLine(res(3), 3), "Undone, saved as version 3.");
  assert.equal(undoneLine(res(1), 1), "Undone, saved as version 3.");
  const left = [{ student: "x00000003", course: "95-703", reason: "changed since by an admin" }];
  assert.equal(undoneLine(res(2, left, 7), 3), "Undone 2 of 3 rows, saved as version 7. 1 left (changed since).");
  assert.equal(undoneLine(res(1, [{ student: "x00000003", course: "95-703", reason: "clashes with 95-891 A now" }], 7), 2), "Undone 1 of 2 rows, saved as version 7. 1 left.");
  assert.equal(undoneLine({ ...res(2, [], 4), alreadyBack: 1 }, 3), "Undone 2 of 3 rows, saved as version 4.", "a row already back is not claimed as undone here");
  for (const line of [undoneLine(res(3), 3), undoneLine(res(2, left, 7), 3)]) assert.ok(!/\bv\d/.test(line), line);
});

test("QA D10: the confirmation, the drawer's chips and the stale card name versions in words", () => {
  assert.match(button, /^export \{ undoneLine \} from "@\/lib\/ask-undo-words";$/m, "the pages keep importing it from the button");
  assert.match(button, /of version \$\{versionNumber\}\. Rows someone changed since stay as they are/);
  assert.match(box, /<Chip tone="outline">Undone, saved as version \{undone\.versionNumber\}/);
  // 2026-10-31: no "What Ask did" list; a typed "undo" shows the same Undo button under Ask's answer
  assert.match(box, /\{t\.undoOffer && !t\.undoOffer\.done && mode === "plans" && \(/);
  assert.match(box, /`Made for \$\{n \? `version \$\{n\}` : "an earlier version"\}; the schedule has moved on\./);
  assert.ok(!/Undone as v|as v\$\{|>v\{i\.number\}</.test(box + button), "no 'as v3' left");
});

test("QA D11: no second Undo behind the dialog: the header's Undo is hidden while an Ask undo asks or works", () => {
  // the button tells its caller and the tab's one count from the question on, and on unmount when it is still busy
  assert.match(button, /const tell = onBusy \?\? null;\s*const end = askUndoBegin\(\);\s*const done = \(\) => \{\s*end\(\);\s*tell\?\.\(false\);\s*\};\s*told\.current = done;\s*tell\?\.\(true\);\s*try \{\s*if \(!\(await confirm\(\{ title: UNDO_ASK_TITLE/);
  assert.match(button, /\} finally \{\s*setBusy\(false\);\s*if \(told\.current === done\) told\.current = null;\s*done\(\);\s*\}/);
  assert.match(button, /useEffect\(\s*\(\) => \(\) => \{\s*const done = told\.current;\s*told\.current = null;\s*done\?\.\(\);\s*\},\s*\[\],\s*\);/);
  // every Ask Undo button is off while any one of them asks or works (no two undos at once)
  assert.match(button, /const anyBusy = useAskUndoBusy\(\);/);
  assert.match(button, /disabled=\{disabled \|\| busy \|\| anyBusy\}/);
  // Review: the header's Undo is not rendered meanwhile, whichever Ask Undo started (round 9 review: the Ask panel's
  // plan card and "What Ask did" sit beside the page, and reported only to the box)
  assert.match(review, /const askUndoing = useAskUndoBusy\(\);/);
  assert.match(review, /\{canEdit && !askUndoing && \(\s*<Button\s*icon=\{Undo2\}/);
  assert.doesNotMatch(review, /setAskUndoing|onAskUndo/, "no page-local flag that only the Versions list sets");
});

test("round 9 review (QA D11): one count for the tab, whichever Undo starts it; ending twice counts once", async () => {
  const { askUndoBegin, askUndoBusy, subscribeAskUndo } = await import("./ask-undo-busy.ts");
  const seen = [];
  const off = subscribeAskUndo(() => seen.push(askUndoBusy()));
  assert.equal(askUndoBusy(), false);
  const fromPanel = askUndoBegin(); // the plan card or "What Ask did" in the Ask panel
  assert.equal(askUndoBusy(), true);
  const fromVersions = askUndoBegin(); // another tab-local start (Review › Versions)
  fromPanel();
  fromPanel(); // unmounted mid-request, then its finally: still one end
  assert.equal(askUndoBusy(), true, "the second undo still counts");
  fromVersions();
  assert.equal(askUndoBusy(), false);
  off();
  askUndoBegin()();
  assert.deepEqual(seen, [true, true, true, false], "listeners hear each change, and nothing after unsubscribing");
});

test("round 9 review (QA D10): CLIENT_GUIDE quotes the undo line and the stale card as the app writes them", () => {
  const guide = src("../../docs/CLIENT_GUIDE.md").replace(/\s+/g, " ");
  const left = [{ student: "x00000003", course: "95-703", reason: "changed since by an admin" }];
  assert.ok(guide.includes(`The result reads "${undoneLine(res(2, left, 12), 3)}"`), "the guide's undo line is not undoneLine's");
  // staleCardText(5), from the template the test above pins in AskBox
  assert.ok(guide.includes('says "Made for version 5; the schedule has moved on. Ask again for a fresh plan."'), "the guide's stale card is not staleCardText's");
  assert.ok(!/rows as v\d|Made for v\d/.test(guide), "the guide still quotes 'as v12' or 'Made for v5'");
});
