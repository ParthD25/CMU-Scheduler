// node --test src/lib/ui2-filing-notice-label.test.mjs — 2026-11-19 (review of #145): on the Files page every term's
// "Dismiss all for this term" button had the same accessible name, so a screen reader listed several identical
// buttons. Each one now names its term. The visible words stay first in the name, so a voice command that says them
// still finds the button (the per-gap Dismiss two lines below follows the same rule).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const notice = readFileSync(new URL("../components/ArchiveFilingNotice.tsx", import.meta.url), "utf8");
/** The opening tag of the Button whose text ends with `words` (the JSX after its "Dismissing…" branch). */
const buttonWith = (words) => {
  const at = notice.indexOf(`? "Dismissing…" : ${words}}`);
  assert.ok(at > 0, `the notice has a button reading ${words}`);
  const open = notice.lastIndexOf("<Button", at);
  return notice.slice(open, notice.indexOf(">\n", open) + 1);
};

test("each term's Dismiss all button names its term after the visible words", () => {
  const button = buttonWith('"Dismiss all for this term"');
  assert.match(button, /onClick=\{\(\) => void dismissTerm\(group\.termId, group\.gaps\.length\)\}/, "the per-term button");
  assert.match(button, /aria-label=\{`Dismiss all for this term: \$\{termName\(group\.termId\) \?\? "a term no longer listed"\}`\}/);
  // the name starts with the words on the button, as the per-gap Dismiss does
  assert.match(buttonWith('"Dismiss"'), /aria-label=\{`Dismiss: \$\{gapLabel\(g\)\}`\}/);
});
