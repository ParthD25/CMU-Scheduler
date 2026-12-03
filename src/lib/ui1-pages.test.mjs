// node --test src/lib/ui1-pages.test.mjs — 2026-11-19, review findings on the pages (source pins, like the other page
// checks in this folder, and the advisor page's live handler run as written):
//   #140 LOW 2/3: "Max section spread" says what it measures now, and a spread saved under the old measure is marked;
//   #143 LOW 2: Exports does not fetch the FINAL run again each time the rooms' seats are read;
//   #143 follow-up 3: an advisor on the FINAL run gets the light refetch when only the rooms' seats changed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { oldSpreadMeasure, spreadMeasureOf, OLD_MEASURE, OLD_MEASURE_TITLE, SPREAD_MEASURE } = await import("./spread.ts");
const { runSeats, storedSeatsOf } = await import("./rooms.ts");
const { olderAnswer } = await import("./live-text.ts");

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const dashboard = read("../app/(app)/page.tsx");
const results = read("../app/(app)/results/page.tsx");
const history = read("../app/(app)/history/page.tsx");
const exportsPage = read("../app/(app)/exports/page.tsx");
const advisor = read("../app/advisor/[termId]/page.tsx");

test("#140 LOW 2: the spread tile's title says the measure since 2026-11-10, on the Dashboard and on Results", () => {
  const title = /label=\{<span title="largest gap between a course's sections, each measured from its target by section max">Max section spread<\/span>\}/;
  assert.match(dashboard, title);
  assert.match(results, title);
  for (const [name, src] of Object.entries({ dashboard, results, spread: read("./spread.ts") })) {
    assert.doesNotMatch(src, /seats-proportional/, name);
    assert.doesNotMatch(src, /largest deviation from/, name);
  }
  assert.match(read("./spread.ts"), /the largest gap between a course's sections, each measured\s+(?:\/\/\s+)?from its target by section max/);
});

test("#140 LOW 3: a spread saved under the old measure is marked in every table, and never coloured", () => {
  // a summary saved before 2026-11-10 carries no measure (1); one saved since says 2; no summary is not "old"
  assert.equal(oldSpreadMeasure({ maxSectionSpread: 6 }), true);
  assert.equal(oldSpreadMeasure({ maxSectionSpread: 6, spreadMeasure: 1 }), true);
  assert.equal(oldSpreadMeasure({ maxSectionSpread: 6, spreadMeasure: SPREAD_MEASURE }), false);
  // 2026-11-20: measure 3 reads the spread over the sections a build may fill (no Z section), so a run of measure 2
  // is old too
  assert.equal(SPREAD_MEASURE, 3);
  assert.equal(oldSpreadMeasure({ maxSectionSpread: 6, spreadMeasure: 2 }), true);
  assert.equal(oldSpreadMeasure(undefined), false, "a term with no run has no spread to mark");
  assert.equal(oldSpreadMeasure(null), false);
  assert.equal(spreadMeasureOf(undefined), 1, "the compare still reads no summary as the old measure");
  assert.equal(OLD_MEASURE, "old measure");
  assert.equal(OLD_MEASURE_TITLE, "Measured another way before; not comparable with newer runs");
  // History: one marker for the three tables, faint, with the title
  assert.match(history, /const oldMeasureMark = \(sm: Summary \| null \| undefined\) =>\n\s*oldSpreadMeasure\(sm\) \? \([\s\S]*?<span className="faint tiny" title=\{OLD_MEASURE_TITLE\}>\s*\{OLD_MEASURE\}\s*<\/span>[\s\S]*?\) : null;/);
  // the terms table and the runs table: no warn tone on an old-measure figure, and the marker beside it
  assert.match(history, /<span className=\{cx\(!oldSpreadMeasure\(sm\) && v > SPREAD_OK && "tone-warn strong"\)\}>\{v\}<\/span>\s*\{oldMeasureMark\(sm\)\}/);
  assert.match(history, /<span className=\{cx\(!oldSpreadMeasure\(r\.summary\) && r\.summary\.maxSectionSpread > SPREAD_OK && "tone-warn strong"\)\}>\s*\{r\.summary\.maxSectionSpread\}\s*<\/span>\s*\{oldMeasureMark\(r\.summary\)\}/);
  // the versions table (never coloured): the marker beside the figure
  assert.match(history, /\{v\.summary\.maxSectionSpread\}\s*\{oldMeasureMark\(v\.summary\)\}/);
  assert.equal(history.match(/oldMeasureMark\(/g)?.length, 3, "the terms, runs and versions tables");
  // the Dashboard's Previous years
  assert.match(dashboard, /const old = oldSpreadMeasure\(t\.headRun\?\.summary\);/);
  assert.match(dashboard, /<span className=\{!old && v > SPREAD_OK \? "tone-warn strong" : undefined\}>\{n\(v\)\}<\/span>\s*\{old && \([\s\S]*?<span className="faint tiny" title=\{OLD_MEASURE_TITLE\}>\s*\{OLD_MEASURE\}\s*<\/span>/);
  // History's compare keeps its own words for two runs of different measures
  assert.match(history, /sameSpreadMeasure\(a, b\)\) return <span className="faint" title="The two runs measure the spread differently/);
  // review: the title holds for any two measures (a measure 2 and a measure 3 run both use the gap from target)
  assert.match(history, /title="The two runs measure the spread differently, so the figures are not comparable">not comparable</);
  assert.doesNotMatch(history, /one was saved before the gap from target/);
});

test("review of #157: the Dashboard's spread tile marks a head run saved under the old measure, and never colours it", () => {
  const tile = dashboard.match(/<LedgerFigure\n\s*label=\{<span title="largest gap between[^\n]*\n([\s\S]*?)\n\s*\/>/)?.[1];
  assert.ok(tile, "the tile is still a LedgerFigure with the title of the measure now");
  // the marker in place of the line that describes the measure now, with the same title as the tables
  assert.match(tile, /sub=\{\s*oldSpreadMeasure\(sum\) \? \(\s*<span className="faint" title=\{OLD_MEASURE_TITLE\}>\s*\{OLD_MEASURE\}\s*<\/span>\s*\) : \(\s*"Seats off its share of the course, worst section"\s*\)\s*\}/);
  // the old measure is tested before the threshold: no warn and no ok tone on a figure the threshold is not of
  assert.match(tile, /tone=\{sum && !oldSpreadMeasure\(sum\) \? \(sum\.maxSectionSpread > SPREAD_OK \? "warn" : "ok"\) : undefined\}/);
  assert.doesNotMatch(tile, /tone=\{sum \? \(/);
});

test("the Dashboard: the comment of a line that is gone stays gone (the dataset is kept as stored; the seats now are read below)", () => {
  assert.doesNotMatch(dashboard, /none\s*\/\/ saved, or unreadable: the run's/);
  assert.doesNotMatch(dashboard, /unreadable: the run's\)/);
  assert.match(dashboard, /head: settled\(head\),\n(?:\s*\/\/[^\n]*\n)*\s*dataset: settled\(dataset\),/);
});

test("#143 LOW 2: Exports reads the FINAL run once, whatever the seats' re-reads make of the dataset on screen", () => {
  // each read of the seats makes a new lowered copy of the run's dataset; the stored one behind it is the same object
  const stored = {
    students: [],
    sections: [{ course: "95-703", section: "A", room: "HBH 1002", roomCapacity: 60, meetings: [] }],
  };
  const capsOnce = [{ key: "HBH1002", room: "HBH 1002", seats: 45 }];
  const capsAgain = [{ key: "HBH1002", room: "HBH 1002", seats: 45 }]; // the same seats, read again (a focus)
  const one = runSeats(stored, capsOnce);
  const two = runSeats(stored, capsAgain);
  assert.equal(one.dataset.sections[0].roomCapacity, 45);
  assert.equal(one.key, two.key, "the same seats: the page is not remounted");
  assert.notEqual(one.dataset, two.dataset, "a new copy each read: an effect that depends on it runs again");
  assert.equal(storedSeatsOf(one.dataset), stored);
  assert.equal(storedSeatsOf(two.dataset), stored, "the stored dataset is the same object, so an effect on it does not");
  assert.equal(storedSeatsOf(stored), stored);
  // the hook depends on the stored one; the seats now are still applied to the FINAL run it loaded
  assert.match(exportsPage, /const currentDataset = storedSeatsOf\(current\.dataset\);/);
  assert.doesNotMatch(exportsPage, /const currentDataset = current\.dataset;/);
  assert.match(exportsPage, /\}, \[term\.id, wanted, currentDatasetId, currentDataset\]\);/);
  assert.match(exportsPage, /dataset: runSeats\(got\.dataset, caps, sheet\)\.dataset \?\? got\.dataset/);
});

// ---------- #143 follow-up 3: the advisor page's live handler, run as it is written ----------
// The handler's own source (the page itself needs React and a browser), given stand-ins for what it closes over and
// loaded as a module, the way local-model.test.mjs loads its source.
const HANDLER = advisor.match(/const onLive = useCallback\(\n(\s+async \(diff: LiveDiff, counter: LiveCounter\) => \{\n[\s\S]*?\n\s+\}),\n\s+\[[^\]]*\],\n/);
// Not found: each test below that runs the handler fails by name (in page()), not the whole file.
const MODULE =
  HANDLER &&
  stripTypeScriptTypes(
    `export const makeOnLive = (shown, api, setData, setError, setChangesTick, load, olderAnswer, failure, tell, termId, as) =>\n${HANDLER[1]};\n`,
  );
const makeOnLive = MODULE ? (await import("data:text/javascript;base64," + Buffer.from(MODULE).toString("base64"))).makeOnLive : null;
const DIFF = { schedule: false, requests: false, seats: false, decisions: false, other: false };
const FINAL_RUN = { id: "r1", number: 1, status: "final", headVersionId: "v3", versionNumber: 3 };
const REVISING = { id: "t1", final: true, revising: true };
/** The page with `run` on screen; `answer` is what the light refetch answers (a function, or an Error to throw). */
function page({ run = FINAL_RUN, term = REVISING, answer }) {
  assert.ok(makeOnLive, "the advisor page's onLive is still a useCallback of (diff, counter)");
  const calls = [];
  let data = { term, run, view: { seats: "before" }, requests: ["req"], files: ["file"] };
  const shown = { current: { get data() { return data; }, cell: null } };
  const api = {
    getAdvisorTermLive: async (termId, q) => {
      calls.push(["light", q.run, q.version, q.since]);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  const setData = (next) => void (data = typeof next === "function" ? next(data) : next);
  const onLive = makeOnLive(shown, api, setData, (e) => calls.push(["error", e]), () => calls.push(["my changes"]), async () => void calls.push(["full"]), olderAnswer, (e) => e.message, () => calls.push(["tell"]), "t1", undefined);
  return { onLive, calls, data: () => data };
}
const lightAnswer = (run, seats = "after") => ({ term: REVISING, run, view: { seats }, lastChanges: { entries: [], others: 0 } });
const DRAFT_HEAD = { seq: 9, headRunId: "r2", headVersionId: "v1", programs: {}, requests: 0, seats: 2, decisions: 0 };

test("#143 follow-up 3: the FINAL run on screen while staff revise, and only the rooms' seats changed: the light refetch, not the full view", async () => {
  const p = page({ answer: lightAnswer(FINAL_RUN) });
  await p.onLive({ ...DIFF, seats: true }, DRAFT_HEAD);
  assert.deepEqual(p.calls, [["light", "r1", "v3", "v3"]], "the run and version on screen; no full view, My changes not reloaded");
  assert.deepEqual(p.data().view, { seats: "after" }, "its seats left are read with the new seats");
  assert.deepEqual([p.data().requests, p.data().files], [["req"], ["file"]]);
});

test("#143 follow-up 3: the light answer for another run (the draft was marked final in the same moment), or none: the full view, as before", async () => {
  const other = page({ answer: lightAnswer({ id: "r2", number: 2, status: "final", headVersionId: "v1", versionNumber: 1 }) });
  await other.onLive({ ...DIFF, seats: true }, DRAFT_HEAD);
  assert.deepEqual(other.calls, [["light", "r1", "v3", "v3"], ["full"], ["my changes"]]);
  assert.deepEqual(other.data().view, { seats: "before" }, "another run's schedule is never patched in");
  const failed = page({ answer: new Error("offline") });
  await failed.onLive({ ...DIFF, seats: true }, DRAFT_HEAD);
  assert.deepEqual(failed.calls, [["light", "r1", "v3", "v3"], ["full"], ["my changes"]], "load() says why, and clears a term that left the grant");
});

test("#143 follow-up 3: the other live branches are as they were", async () => {
  // A7: the draft's own edits are not this advisor's to see
  const draftEdit = page({ answer: lightAnswer(FINAL_RUN) });
  await draftEdit.onLive({ ...DIFF, schedule: true }, DRAFT_HEAD);
  assert.deepEqual(draftEdit.calls, []);
  // review of #157: a seats change merged into the same tick as a draft edit is not dropped by A7: the light refetch
  // of the FINAL run and version on screen, never the draft
  const draftEditAndSeats = page({ answer: lightAnswer(FINAL_RUN) });
  await draftEditAndSeats.onLive({ ...DIFF, schedule: true, seats: true }, DRAFT_HEAD);
  assert.deepEqual(draftEditAndSeats.calls, [["light", "r1", "v3", "v3"]]);
  assert.deepEqual(draftEditAndSeats.data().view, { seats: "after" });
  // a request decided, or a final or undo final: the full view, with or without a seats change beside it
  for (const diff of [{ ...DIFF, requests: true }, { ...DIFF, other: true }, { ...DIFF, seats: true, requests: true }, { ...DIFF, seats: true, other: true }]) {
    const p = page({ answer: lightAnswer(FINAL_RUN) });
    await p.onLive(diff, DRAFT_HEAD);
    assert.deepEqual(p.calls, [["full"], ["my changes"]], JSON.stringify(diff));
  }
  // not revising on screen yet (the draft is new to this tab): the full view, which says so
  const newDraft = page({ term: { id: "t1", final: true }, answer: lightAnswer(FINAL_RUN) });
  await newDraft.onLive({ ...DIFF, seats: true }, DRAFT_HEAD);
  assert.deepEqual(newDraft.calls, [["full"], ["my changes"]]);
  // the head run on screen (PR 4a.1): the light refetch of the version on screen, as before
  const head = { id: "r2", number: 2, status: "draft", headVersionId: "v1", versionNumber: 1 };
  const onHead = page({ run: head, term: { id: "t1", final: false }, answer: lightAnswer(head) });
  await onHead.onLive({ ...DIFF, seats: true }, DRAFT_HEAD);
  assert.deepEqual(onHead.calls, [["light", "r2", "v1", "v1"]]);
  assert.deepEqual(onHead.data().view, { seats: "after" });
  // the order in the source: after the A7 return, before the test that reloads the full view for another run
  const a7 = advisor.indexOf('counter.headRunId !== cur.run.id && diff.schedule && !diff.seats && !diff.requests && !diff.other) return;');
  const seats = advisor.indexOf('counter.headRunId !== cur.run.id && diff.seats && !diff.requests && !diff.other) {');
  const full = advisor.indexOf("if (!cur?.run || diff.requests || diff.other || counter.headRunId !== cur.run.id) {");
  assert.ok(a7 > 0 && a7 < seats && seats < full, "A7, then the seats-only refetch, then the full view");
});
