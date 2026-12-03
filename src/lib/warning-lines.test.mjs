// node --test src/lib/warning-lines.test.mjs — 2026-11-20 (the owner: Erin does not need notes about classes no
// program uses): on Results only the upload's lines the converter marked can fold; the run's notes, the room lines,
// the over-the-max lines and the practice line always show, and an older report with no `about` folds nothing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { foldWarningLines, runLine, uploadLines } = await import("./warning-lines.ts");

const use = new Set(["93-861", "95-703"]);
const TBA = { file: "sections", row: 8, message: "90-700 A has no meeting time yet (TBA); kept, never a time conflict", about: { kind: "tba", section: "90-700 A" } };
const OURS = { file: "sections", row: 102, message: "93-861 A has no meeting time yet (TBA); kept, never a time conflict", about: { kind: "tba", section: "93-861 A" } };
const OLD = { file: "sections", row: 8, message: "90-700 A has no meeting time yet (TBA); kept, never a time conflict" };

test("only an upload line about a class no program uses folds", () => {
  const room = "HBH A301 · 90-710 A + 90-710 B + 94-804 B1: 163 / 150. The office's own placements were kept past the room's seats.";
  const lines = [runLine(room), runLine("Fire limit: 1 row moved"), ...uploadLines([TBA, OURS, OLD]), runLine("Practice run: no exemptions file was uploaded, so this run can't be marked final.")];
  const { shown, folded } = foldWarningLines(lines, use);
  assert.deepEqual(folded.map((l) => l.text), [TBA.message]);
  assert.deepEqual(shown.map((l) => l.text), [room, "Fire limit: 1 row moved", OURS.message, OLD.message, lines.at(-1).text]);
  assert.equal(foldWarningLines(lines, null).folded.length, 0);
});

test("a run line never folds, even one carrying a mark", () => {
  const forged = { ...runLine(TBA.message), about: TBA.about };
  assert.deepEqual(foldWarningLines([forged], use).folded, []);
});

test("uploadLines keeps the message and the mark, and nothing else", () => {
  assert.deepEqual(uploadLines([TBA, OLD]), [
    { text: TBA.message, fromUpload: true, about: TBA.about },
    { text: OLD.message, fromUpload: true },
  ]);
});

test("Results counts and groups only the lines shown, and lists the folded ones behind one closed line", () => {
  const page = readFileSync(new URL("../app/(app)/results/page.tsx", import.meta.url), "utf8");
  assert.match(page, /foldWarningLines\(warningLines\(run, rows, overFigure, datasets, dataset\), programUse\)/);
  assert.match(page, /warningFold\.shown\.map\(\(l\) => l\.text\)/);
  assert.match(page, /<Warnings groups=\{ofKind\(problems, "warning"\)\} folded=\{warningFold\.folded\} \/>/);
  assert.match(page, /foldSummary\(folded\.length\)/);
});
