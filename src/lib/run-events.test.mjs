// node --test src/lib/run-events.test.mjs — PR Q: the tab's run events (run-events.ts), the shell's daily-limit line
// (quota-text.ts), the New York day the Dashboard's "Advisor edits today" reads from (advisor-activity.ts) and when it
// is read again (watchDayChange), and the pages' wiring (source pins): no page of the Dashboard, Results or Exports
// reads the whole log any more.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { runEventStore, mergeEvents, isRunEvent, keepNewer, SINCE_MAX_AGE_MS, watchDayChange, DAY_CHECK_MS } = await import("./run-events.ts");
const Q = await import("./quota-text.ts");
const { startOfEtDay, dayEt } = await import("./advisor-activity.ts");

const ev = (id, action, runId, ts) => ({ id, action, runId, ts, actor: "erin@school.edu", meta: {} });

function fake(scopedAnswer, sinceAnswers, now = () => Date.parse("2026-11-10T11:01:00.000Z")) {
  const calls = [];
  let held = null;
  const store = runEventStore(
    {
      scoped: async (termId, runIds) => (calls.push(["scoped", termId, runIds.join(",")]), scopedAnswer),
      since: async (termId, since) => (calls.push(["since", termId, since]), sinceAnswers.shift()),
    },
    { get: () => held, set: (h) => void (held = h) },
    now,
  );
  return { store, calls, held: () => held };
}

test("first load reads the runs scoped; the next asks since asOf, merges only the runs' claims, and moves asOf on", async () => {
  const a1 = ev("a1", "acknowledge", "r1", "2026-11-10T10:00:00.000Z");
  const x1 = ev("x1", "export", "r1", "2026-11-10T09:00:00.000Z");
  const { store, calls, held } = fake({ events: [a1, x1], truncated: false, asOf: "2026-11-10T11:00:00.000Z" }, [
    {
      events: [ev("m1", "move", "r1", "2026-11-10T12:00:00.000Z"), ev("a2", "acknowledge", "r1", "2026-11-10T12:01:00.000Z"), ev("a3", "acknowledge", "r9", "2026-11-10T12:02:00.000Z"), a1],
      truncated: false,
      asOf: "2026-11-10T12:05:00.000Z",
    },
  ]);
  assert.deepEqual((await store.load("t1", ["r1", null, "r1"])).map((e) => e.id), ["a1", "x1"]);
  assert.deepEqual((await store.load("t1", ["r1"])).map((e) => e.id), ["a2", "a1", "x1"], "the move and another run's claim are not kept; a1 once");
  assert.deepEqual(calls, [
    ["scoped", "t1", "r1"],
    ["since", "t1", "2026-11-10T11:00:00.000Z"],
  ]);
  assert.equal(held().asOf, "2026-11-10T12:05:00.000Z");
});

test("a run not held, another term, `fresh`, or a since-answer cut at its cap: the scoped read again", async () => {
  const empty = { events: [], truncated: false, asOf: "2026-11-10T11:00:00.000Z" };
  const { store, calls } = fake(empty, [{ events: [], truncated: true, asOf: "2026-11-10T12:00:00.000Z" }]);
  await store.load("t1", ["r1"]);
  await store.load("t1", ["r1", "r2"]); // r2 not held
  await store.load("t2", ["r1"]); // another term
  await store.load("t2", ["r1"], { fresh: true });
  await store.load("t2", ["r1"]); // since: truncated → scoped
  assert.deepEqual(calls.map((c) => c[0]), ["scoped", "scoped", "scoped", "scoped", "since", "scoped"]);
  assert.deepEqual(await store.load("t1", []), [], "no run: no call");
});

test("remember and hold: what the tab recorded or the Dashboard read is held at once", async () => {
  const { store, held } = fake({ events: [], truncated: false, asOf: "2026-11-10T11:00:00.000Z" }, []);
  store.hold("t1", ["r1"], { events: [ev("a1", "acknowledge", "r1", "2026-11-10T10:00:00.000Z"), ev("m1", "move", "r1", "2026-11-10T10:30:00.000Z")], truncated: false, asOf: "2026-11-10T11:00:00.000Z" });
  assert.deepEqual(held().events.map((e) => e.id), ["a1"], "the Dashboard's recent activity is not held");
  store.remember("t1", ev("a2", "acknowledge", "r1", "2026-11-10T11:30:00.000Z"));
  store.remember("t2", ev("a3", "acknowledge", "r1", "2026-11-10T11:30:00.000Z")); // another term: ignored
  assert.deepEqual(held().events.map((e) => e.id), ["a2", "a1"]);
  store.hold("t1", ["r1"], { events: [], truncated: true, asOf: "x" });
  assert.deepEqual(held().events.map((e) => e.id), ["a2", "a1"], "a cut answer is never held");
  assert.equal(isRunEvent(ev("c", "copy_ids", "r1", ""), ["r1"]), false);
  assert.deepEqual(mergeEvents([ev("a", "x", "r", "1")], [ev("b", "x", "r", "2"), ev("a", "x", "r", "1")]).map((e) => e.id), ["b", "a"]);
});

test("the race (review of eb7414b): an acknowledgement recorded while a scoped read is on its way is kept, in the store and on the page", async () => {
  const asOf = "2026-11-10T11:00:00.000Z";
  const a1 = ev("a1", "acknowledge", "r1", "2026-11-10T10:00:00.000Z");
  const a2 = ev("a2", "acknowledge", "r1", "2026-11-10T11:30:00.000Z"); // recorded after the read began: not in its answer
  let answer;
  const pending = new Promise((r) => (answer = r));
  let held = null;
  const store = runEventStore(
    { scoped: () => pending, since: async () => assert.fail("no since-query") },
    { get: () => held, set: (h) => void (held = h) },
    () => Date.parse("2026-11-10T11:01:00.000Z"),
  );
  // the Dashboard held r1 a moment ago; the page asks `fresh` (Exports' status reload) and the user acknowledges meanwhile
  store.hold("t1", ["r1"], { events: [a1], truncated: false, asOf });
  const loading = store.load("t1", ["r1"], { fresh: true });
  store.remember("t1", a2);
  answer({ events: [a1], truncated: false, asOf });
  assert.deepEqual((await loading).map((e) => e.id), ["a2", "a1"], "the answer is merged into what is held, not written over it");
  assert.deepEqual(held.events.map((e) => e.id), ["a2", "a1"]);
  store.hold("t1", ["r1"], { events: [a1], truncated: false, asOf }); // the Dashboard's next answer, read before a2 too
  assert.deepEqual(held.events.map((e) => e.id), ["a2", "a1"], "hold merges as well");
  // the page's own state: what it set on the acknowledgement stays when a load answers without it; another run's goes
  const page = [a2, a1, ev("x9", "export", "r9", "2026-11-10T09:00:00.000Z")];
  assert.deepEqual(keepNewer(page, [a1], ["r1"]).map((e) => e.id), ["a2", "a1"]);
  assert.deepEqual(keepNewer([], [a1], ["r1", null]).map((e) => e.id), ["a1"]);
});

test("an answer cut at its cap is shown but never held: the next load reads again instead of trusting it", async () => {
  const asOf = "2026-11-10T11:00:00.000Z";
  const a1 = ev("a1", "acknowledge", "r1", "2026-11-10T10:00:00.000Z");
  const { store, calls, held } = fake({ events: [a1], truncated: true, asOf }, []);
  assert.deepEqual((await store.load("t1", ["r1"])).map((e) => e.id), ["a1"]);
  assert.equal(held(), null, "not held");
  await store.load("t1", ["r1"]);
  assert.deepEqual(calls.map((c) => c[0]), ["scoped", "scoped"], "no since-query from a cut answer's asOf");
});

test("held events older than a few minutes: straight to the scoped read, no since-query over a busy session first", async () => {
  // review of 9c1b563: after hundreds of saves on Review, a since-query over the three logs costs more than the run's
  // scoped read, and when cut at its cap the scoped read follows anyway
  const asOf = "2026-11-10T12:00:00.000Z";
  let t = Date.parse(asOf) + SINCE_MAX_AGE_MS; // exactly the limit: still worth asking since
  const a1 = ev("a1", "acknowledge", "r1", "2026-11-10T11:00:00.000Z");
  const f = fake({ events: [a1], truncated: false, asOf }, [{ events: [], truncated: false, asOf }], () => t);
  f.store.hold("t1", ["r1"], { events: [a1], truncated: false, asOf });
  await f.store.load("t1", ["r1"]);
  assert.deepEqual(f.calls.map((c) => c[0]), ["since"]);
  t += 1; // a moment past it
  assert.deepEqual((await f.store.load("t1", ["r1"])).map((e) => e.id), ["a1"]);
  assert.deepEqual(f.calls.map((c) => c[0]), ["since", "scoped"], "no since-query first");
  assert.equal(SINCE_MAX_AGE_MS, 5 * 60_000);
});

test("2026-11-19 (review of #142, item 3): the slot replaced while a since-query is on its way: its answer is not merged into another run's list", async () => {
  const asOf = "2026-11-10T11:00:00.000Z";
  const a1 = ev("a1", "acknowledge", "rOld", "2026-11-10T10:00:00.000Z");
  const m1 = ev("m1", "mark_sent", "rOld", "2026-11-10T10:10:00.000Z");
  const x1 = ev("x1", "export", "rHead", "2026-11-10T10:50:00.000Z");
  const calls = [];
  let release;
  let held = null;
  const store = runEventStore(
    {
      scoped: async (termId, runIds) => (calls.push(["scoped", runIds.join(",")]), { events: runIds.includes("rOld") ? [m1, a1] : [x1], truncated: false, asOf }),
      since: () => (calls.push(["since"]), new Promise((r) => (release = (events) => r({ events, truncated: false, asOf: "2026-11-10T11:00:30.000Z" })))),
    },
    { get: () => held, set: (h) => void (held = h) },
    () => Date.parse("2026-11-10T11:01:00.000Z"),
  );
  // Results on an older run: the first load holds its events; the next asks only for what is new
  assert.deepEqual((await store.load("t1", ["rOld"])).map((e) => e.id), ["m1", "a1"]);
  const loading = store.load("t1", ["rOld"]);
  // the Dashboard's read of the head run lands meanwhile and replaces the slot: rOld's events are no longer held
  store.hold("t1", ["rHead"], { events: [x1], truncated: false, asOf });
  release([]);
  assert.deepEqual((await loading).map((e) => e.id), ["m1", "a1"], "the acknowledgement and the mark as sent are still in the answer");
  assert.deepEqual(calls, [["scoped", "rOld"], ["since"], ["scoped", "rOld"]], "the slot no longer held rOld: the scoped read answered");
  assert.deepEqual(held.runIds, ["rOld"]);
  // a slot replaced by one that still holds the wanted run (the Dashboard read both): merged as before, no second read
  calls.length = 0;
  const again = store.load("t1", ["rOld"]);
  store.hold("t1", ["rHead", "rOld"], { events: [x1, m1, a1], truncated: false, asOf });
  release([ev("a2", "acknowledge", "rOld", "2026-11-10T11:00:20.000Z")]);
  assert.deepEqual((await again).map((e) => e.id), ["a2", "m1", "a1"]);
  assert.deepEqual(calls, [["since"]]);
  assert.deepEqual(held.runIds, ["rHead", "rOld"]);
  // the Dashboard holds its answer only while the read is the page's own (a stale one would replace the slot the same way)
  const dash = readFileSync(new URL("../app/(app)/page.tsx", import.meta.url), "utf8");
  assert.match(dash, /\.then\(\(r\) => \{\n(\s*\/\/[^\n]*\n)*\s*if \(live\) runEvents\.hold\(term\.id, runs, r\);\n\s*return r;\n\s*\}\)/);
  assert.equal(dash.match(/runEvents\.hold\(/g)?.length, 1, "no other hold on the page");
});

test("2026-11-19 (review of #142, item 4): 'Advisor edits today' is read again once the New York day is over, never while the tab is hidden", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.parse("2026-11-10T04:58:30.000Z") }); // 11:58:30 PM in New York, Nov 9
  const settle = () => new Promise((r) => setImmediate(r));
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const reads = [];
  let answer = async () => true;
  const watch = (day) => watchDayChange({ day, today: () => dayEt(Date.now()), read: (today) => (reads.push(today), answer()), target: win, doc });
  assert.equal(dayEt(Date.now()), "2026-11-09");
  let stop = watch("2026-11-09");
  // the same day: a minute's check and a focus read nothing
  t.mock.timers.tick(DAY_CHECK_MS); // 11:59:30 PM
  win.dispatchEvent(new Event("focus"));
  await settle();
  assert.deepEqual(reads, []);
  // past midnight there: the next check reads the new day's count, once (the page then watches from the new day)
  t.mock.timers.tick(DAY_CHECK_MS); // 12:00:30 AM, Nov 10
  await settle();
  assert.deepEqual(reads, ["2026-11-10"]);
  t.mock.timers.tick(5 * DAY_CHECK_MS);
  win.dispatchEvent(new Event("focus"));
  doc.dispatchEvent(new Event("visibilitychange"));
  await settle();
  assert.deepEqual(reads, ["2026-11-10"], "read once");

  // a hidden tab reads nothing, on the timer or on focus; shown again, it reads at once
  reads.length = 0;
  doc.visibilityState = "hidden";
  stop = watch("2026-11-09");
  t.mock.timers.tick(3 * DAY_CHECK_MS);
  win.dispatchEvent(new Event("focus"));
  await settle();
  assert.deepEqual(reads, [], "nothing while hidden");
  doc.visibilityState = "visible";
  doc.dispatchEvent(new Event("visibilitychange"));
  await settle();
  assert.deepEqual(reads, ["2026-11-10"]);

  // a read that failed (answered false, or threw) is tried again at the next check, one at a time
  reads.length = 0;
  answer = async () => false;
  stop = watch("2026-11-09");
  win.dispatchEvent(new Event("focus"));
  win.dispatchEvent(new Event("focus")); // the first is still on its way: no second read
  await settle();
  assert.deepEqual(reads, ["2026-11-10"]);
  answer = async () => {
    throw new Error("offline");
  };
  t.mock.timers.tick(DAY_CHECK_MS);
  await settle();
  assert.equal(reads.length, 2);
  answer = async () => true;
  t.mock.timers.tick(DAY_CHECK_MS);
  await settle();
  assert.equal(reads.length, 3);
  t.mock.timers.tick(DAY_CHECK_MS);
  await settle();
  assert.equal(reads.length, 3, "read: no more checks");

  // stopped (the page left): no check from the timer, the window or the document
  reads.length = 0;
  stop = watch("2026-11-09");
  stop();
  t.mock.timers.tick(2 * DAY_CHECK_MS);
  win.dispatchEvent(new Event("focus"));
  doc.dispatchEvent(new Event("visibilitychange"));
  await settle();
  assert.deepEqual(reads, []);
  assert.equal(DAY_CHECK_MS, 60_000);

  // the Dashboard keeps the day with the count, watches from it, and reads one document: the day's counter
  const dash = readFileSync(new URL("../app/(app)/page.tsx", import.meta.url), "utf8");
  assert.match(dash, /const day = dayEt\(Date\.now\(\) \+ serverOffsetMs\);[\s\S]*?advisorEditsToday: settled\(events\)\?\.advisorEditsToday \?\? null,\n\s*advisorEditsDay: day,/);
  assert.match(dash, /advisorEditsDay: today === undefined \? d\.advisorEditsDay : day,/, "a live tick's re-read is of its own day");
  assert.match(dash, /watchDayChange\(\{\n\s*day: editsDay,\n\s*today: \(\) => dayEt\(Date\.now\(\) \+ serverOffsetMs\),\n\s*target: window,\n\s*doc: document,\n\s*read: \(today\) =>\n\s*api\.scopedAudit\(term\.id, \{ today: true \}\)\.then\(/);
  assert.match(dash, /\{ \.\.\.d, advisorEditsToday: r\.advisorEditsToday \?\? null, advisorEditsDay: today \}/);
  assert.match(dash, /d && d\.advisorEditsToday !== null \? \{ \.\.\.d, advisorEditsToday: null \} : d/, "a failed read shows —, never yesterday's count");
});

test("review of #157: a browser clock ahead of the server's: the day is told by the server's clock, so the count is not read while the server is still on the old day", async (t) => {
  // the server's clock: 11:58:30 PM in New York, Nov 9. This browser's clock is 90 s ahead (already Nov 10 there).
  const AHEAD_MS = 90_000;
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.parse("2026-11-10T04:58:30.000Z") + AHEAD_MS });
  const settle = () => new Promise((r) => setImmediate(r));
  const serverOffsetMs = -AHEAD_MS; // server − browser, as /api/me gives it
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  assert.equal(dayEt(Date.now()), "2026-11-10", "the browser's own clock says the day is over");
  assert.equal(dayEt(Date.now() + serverOffsetMs), "2026-11-09", "the server still counts Nov 9");
  // the server answers the count of its own day, as GET …/audit/scoped?today=1 does
  const counts = { "2026-11-09": 7, "2026-11-10": 0 };
  const shown = [];
  const stop = watchDayChange({
    day: "2026-11-09",
    today: () => dayEt(Date.now() + serverOffsetMs),
    read: async (today) => (shown.push([today, counts[dayEt(Date.now() + serverOffsetMs)]]), true),
    target: win,
    doc,
  });
  t.mock.timers.tick(DAY_CHECK_MS); // the server: 11:59:30 PM
  win.dispatchEvent(new Event("focus"));
  await settle();
  assert.deepEqual(shown, [], "no read while the server is on the old day: yesterday's 7 is never filed under Nov 10");
  t.mock.timers.tick(DAY_CHECK_MS); // the server: 12:00:30 AM, Nov 10
  await settle();
  assert.deepEqual(shown, [["2026-11-10", 0]], "read once the server's day is over: the new day's count");
  t.mock.timers.tick(3 * DAY_CHECK_MS);
  await settle();
  assert.equal(shown.length, 1, "read once");
  stop();
  // the Dashboard tells the day by that clock in all three places: the first load, a live tick and the watcher
  const dash = readFileSync(new URL("../app/(app)/page.tsx", import.meta.url), "utf8");
  assert.equal(dash.match(/dayEt\(Date\.now\(\) \+ serverOffsetMs\)/g)?.length, 3);
  assert.doesNotMatch(dash, /dayEt\(Date\.now\(\)\)/, "never by the browser's clock alone");
  assert.match(dash, /\}, \[term\.id, editsDay, serverOffsetMs\]\);/);
});

test("the shell's daily-limit line: up on the server's quota answer (wrapped too), and up until midnight Pacific whatever succeeds meanwhile", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-10T20:00:00Z") }); // noon Pacific
  const quota = { status: 503, message: Q.QUOTA_MESSAGE };
  assert.equal(Q.quotaReached(quota), true);
  assert.equal(Q.quotaReached({ status: 503, message: `The file was filed, but ${Q.QUOTA_MESSAGE}` }), true);
  assert.equal(Q.quotaReached({ status: 503, message: "The database was busy, so nothing was changed." }), false);
  assert.equal(Q.quotaReached({ status: 500, message: Q.QUOTA_MESSAGE }), false);
  let told = 0;
  const off = Q.subscribeQuota(() => told++);
  Q.noteFailure({ status: 404, message: "Term not found." });
  assert.equal(Q.quotaNow(), false, "another failure is not the limit");
  Q.noteFailure(quota);
  assert.equal(Q.quotaNow(), true);
  assert.equal(told, 1);
  Q.noteFailure(quota); // a second page's call: still one line
  assert.equal(told, 1);
  // review of 9c1b563: an engine call or a cached version answers after the failed seats read; the line stays
  t.mock.timers.tick(11 * 3_600_000 + 59 * 60_000); // 11:59 PM Pacific
  assert.equal(Q.quotaNow(), true, "still up a minute before the reset");
  assert.equal(told, 1);
  t.mock.timers.tick(60_000); // midnight Pacific: the reset
  assert.equal(Q.quotaNow(), false);
  assert.equal(told, 2, "the page is told when it lifts");
  off();
  assert.match(Q.QUOTA_BANNER, /^Daily database limit reached; it resets at midnight Pacific\.$/);
  // the server's words are these (firebaseAdmin re-exports them)
  const admin = readFileSync(new URL("./firebaseAdmin.ts", import.meta.url), "utf8");
  assert.match(admin, /import \{ QUOTA_MESSAGE \} from "\.\/quota-text";/);
  const api = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
  assert.match(api, /noteFailure\(err\)/);
  assert.doesNotMatch(api, /noteAnswer/, "no success lowers the line");
  assert.match(readFileSync(new URL("../components/AppShell.tsx", import.meta.url), "utf8"), /<QuotaBanner \/>/);
});

test("the next quota reset: midnight Pacific, on an ordinary day and on both daylight-saving days", () => {
  const at = (iso) => new Date(Q.nextQuotaReset(Date.parse(iso))).toISOString();
  assert.equal(at("2026-11-10T20:00:00Z"), "2026-11-11T08:00:00.000Z", "noon PST: the coming midnight");
  assert.equal(at("2026-11-11T07:59:00Z"), "2026-11-11T08:00:00.000Z", "11:59 PM: a minute later");
  assert.equal(at("2026-11-11T08:00:00Z"), "2026-11-12T08:00:00.000Z", "midnight itself: the next day's");
  assert.equal(at("2026-03-08T20:00:00Z"), "2026-03-09T07:00:00.000Z", "spring forward: PDT midnight");
  assert.equal(at("2026-11-01T20:00:00Z"), "2026-11-02T08:00:00.000Z", "fall back: PST midnight");
});

test("midnight New York: an ordinary day, the spring-forward day and the fall-back day", () => {
  assert.equal(new Date(startOfEtDay(Date.parse("2026-11-10T21:00:00Z"))).toISOString(), "2026-11-10T05:00:00.000Z");
  assert.equal(new Date(startOfEtDay(Date.parse("2026-11-10T04:59:00Z"))).toISOString(), "2026-11-09T05:00:00.000Z", "11:59 PM the day before");
  assert.equal(new Date(startOfEtDay(Date.parse("2026-03-08T20:00:00Z"))).toISOString(), "2026-03-08T05:00:00.000Z", "23-hour day: midnight was EST");
  assert.equal(new Date(startOfEtDay(Date.parse("2026-11-01T20:00:00Z"))).toISOString(), "2026-11-01T04:00:00.000Z", "25-hour day: midnight was EDT");
});

test("the pages: no whole-log read on the Dashboard, Results or Exports; History merges since on a reload", () => {
  const page = (p) => readFileSync(new URL(`../app/(app)/${p}`, import.meta.url), "utf8");
  for (const p of ["page.tsx", "results/page.tsx", "exports/page.tsx"]) assert.doesNotMatch(page(p), /listAudit\(term\.id\)/, p);
  assert.match(page("page.tsx"), /api\.scopedAudit\(term\.id, \{ runs, recent: RECENT, today: true \}\)/);
  assert.match(page("results/page.tsx"), /runEvents\.load\(term\.id, \[run\.id\]\)/);
  assert.match(page("exports/page.tsx"), /runEvents\.load\(term\.id, \[run\.id, filesRunId\]\)/);
  assert.match(page("exports/page.tsx"), /runEvents\.load\(term\.id, \[run\.id, files\.run\.id\], \{ fresh: true \}\)/);
  // review of eb7414b: every page merges a load's answer into its own events, never replaces them
  assert.match(page("results/page.tsx"), /setEvents\(\(held\) => keepNewer\(held, es, \[run\.id\]\)\)/);
  assert.equal(page("exports/page.tsx").match(/setEvents\(\(held\) => keepNewer\(/g)?.length, 2, "the load and the status reload");
  assert.match(page("page.tsx"), /events: keepNewer\(prev\?\.events \?\? \[\], settled\(events\)\?\.events \?\? \[\], runs\)/);
  assert.match(page("history/page.tsx"), /api\.listAudit\(term\.id, \{ since: held\.asOf \}\)/);
  // review of eb7414b: Review reads the selected student's events (POST …/audit/scoped), never the whole log
  assert.doesNotMatch(page("review/page.tsx"), /listAudit\(/);
  assert.match(page("review/page.tsx"), /studentAudit\(term\.id, aid\)/);
});

test("PR #142 review: a live tick re-reads today's advisor count when an advisor change arrives; Review never lets an older history answer overwrite a newer one", async () => {
  const { mayBeAdvisorChange } = await import("./advisor-activity.ts");
  // the advisor-change actions (edit, revert, Ask change, undo) may move the count; a staff export or an ack does not
  assert.ok(["advisor_edit", "advisor_revert"].some((a) => mayBeAdvisorChange(a)), "an advisor's edit or revert counts");
  for (const a of ["export", "acknowledge", "mark_sent"]) assert.equal(mayBeAdvisorChange(a), false, a);
  const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const dash = src("../app/(app)/page.tsx");
  assert.match(dash, /mayBeAdvisorChange\(e\.action\)\)\s*\?\s*await api\.scopedAudit\(term\.id, \{ today: true \}\)/);
  assert.match(dash, /advisorEditsToday: today === undefined \? d\.advisorEditsToday : today/);
  const review = src("../app/(app)/review/page.tsx");
  assert.match(review, /const prev = cur\?\.audit\.get\(aid\);\s*if \(prev && prev\.at > head\) return;/);
});
