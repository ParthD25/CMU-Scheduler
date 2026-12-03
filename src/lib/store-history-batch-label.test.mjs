// node --test src/lib/store-history-batch-label.test.mjs — 2026-11-19 (review of #157): a batch a person saved by hand
// (Review's room fix, a swap, a dropped requirement) is stored with action "batch" and the person's own reason
// (store.ts createVersion; store-batch-reason.test.mjs). History's audit tab and the audit workbook tagged that row
// "Ask". They now say "Change", the word the versions table and the change log already use. Ask's own rows keep
// "Ask change" / "Ask undo". Source pins: the page is a client component and is not run here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const page = read("../app/(app)/history/page.tsx");

test("History tags a hand batch's row 'Change', not 'Ask'", () => {
  assert.match(page, /\n\s*batch: "Change",/);
  assert.ok(!/\n\s*batch: "Ask/.test(page), "a person's own batch is not Ask's");
  assert.ok(!/Ask change\(s\)/.test(page), "nor is its fallback detail");
  // Ask's own rows are told apart by their action, and keep their words
  assert.match(page, /ask_change_applied: "Ask change"/);
  assert.match(page, /ask_change_undone: "Ask undo"/);
  // the same word as the versions table and the change log workbook
  assert.match(read("./review-words.ts"), /\n\s*batch: "Change",/);
  assert.match(read("./changelog-workbook.ts"), /\n\s*batch: "Change",/);
});
