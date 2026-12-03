// node --test src/lib/version-log.test.mjs — round 10 (V4): the term's log, like `git log --all`. One page of the
// term's versions across its newest runs, newest first, with parent links; paged by `nextBefore` with no version
// twice and none skipped; reads pinned near the page size (a lazy merge, never every version of every run); staff
// read only. The pure merge first, then the REAL route on the in-memory Firestore. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Timestamp } from "firebase-admin/firestore";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { meter } = await import("./chain-test.mjs");
const { newestAcross, readTermLog, parseLogQuery, LOG_CHUNK, LOG_LIMIT_MAX, LOG_RUNS } = await import("./version-log.ts");
const { parentRef } = await import("./changelog-workbook.ts");

const logRoute = await import(new URL("../app/api/terms/[termId]/log/route.ts", import.meta.url).href);

/** A fake stream of `times` (ms, newest first) that counts what it was asked for. */
function fake(name, times) {
  let at = 0;
  const s = {
    asked: [],
    left: () => times.length - at,
    read: async (n) => {
      s.asked.push(n);
      const out = times.slice(at, at + n).map((t) => ({ name, t }));
      at += out.length;
      return out;
    },
  };
  return s;
}
const cmp = (a, b) => b.t - a.t || a.name.localeCompare(b.name);

test("the merge: newest first across streams, a stream read only when its next item is needed", async () => {
  const busy = fake("busy", [100, 99, 98, 97, 96, 95, 94, 93, 92, 91, 90, 89]);
  const old = fake("old", [10, 9, 8]);
  const { items, more } = await newestAcross([busy, old], 5, 4, cmp, (x) => x.t);
  assert.deepEqual(items.map((x) => x.t), [100, 99, 98, 97, 96]);
  assert.equal(more, true);
  // each starts on a fair share of the page (5 ÷ 2 runs → 3), and a run that keeps being needed gets twice as many
  assert.deepEqual(busy.asked, [3, 4], "the busy run: its share, then double (up to the chunk)");
  assert.deepEqual(old.asked, [3], "the old run once (no more than it has)");
  // everything fits: no more, and no read past what each stream has
  const a = fake("a", [5, 3]);
  const b = fake("b", [4, 2, 1]);
  const all = await newestAcross([a, b], 10, 4, cmp, (x) => x.t);
  assert.deepEqual(all.items.map((x) => `${x.name}${x.t}`), ["a5", "b4", "a3", "b2", "b1"]);
  assert.equal(all.more, false);
  assert.deepEqual([a.asked, b.asked], [[2], [3]]);
});

test("the merge: a page never ends between two items of the same millisecond", async () => {
  const a = fake("a", [9, 7, 7, 3]);
  const b = fake("b", [8, 7, 2]);
  const { items, more } = await newestAcross([a, b], 3, 2, cmp, (x) => x.t);
  assert.deepEqual(items.map((x) => `${x.name}${x.t}`), ["a9", "b8", "a7", "a7", "b7"], "every item of the last instant goes in");
  assert.equal(more, true);
});

test("?before and ?limit: plain 400s, the default and the cap", () => {
  assert.deepEqual(parseLogQuery(null, null), { before: null, limit: 100 });
  assert.equal(parseLogQuery("2026-10-23T18:00:00.000Z", "200").limit, LOG_LIMIT_MAX);
  assert.equal(parseLogQuery("2026-10-23T18:00:00.000Z", null).before.toMillis(), Date.parse("2026-10-23T18:00:00.000Z"));
  for (const limit of ["0", "201", "1.5", "-1", "ten", " 5"]) assert.throws(() => parseLogQuery(null, limit), (e) => e.status === 400 && /^limit must be a whole number from 1 to 200\.$/.test(e.message), limit);
  assert.throws(() => parseLogQuery("yesterday", null), (e) => e.status === 400 && /^before must be an instant/.test(e.message));
});

// ---------- the route ----------
const T0 = Date.parse("2026-09-01T12:00:00.000Z");
const at = (min) => Timestamp.fromMillis(T0 + min * 60_000);

/** t1 with three runs: r1 (v1..v4, from minute 0), r2 restored from r1 v2 (v1..v3, from minute 10), r3 a rebuild on
 *  r2's head (v1..v2, from minute 20), plus a late History edit on r1 (v5 at minute 30), so the runs interleave. */
function world() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  const run1 = env.db.read("terms/t1/runs/r1");
  const v1 = env.db.read("terms/t1/runs/r1/versions/v1");
  const runs = [
    { id: "r1", number: 1, kind: "engine", source: null, mins: [0, 1, 2, 3, 30] },
    { id: "r2", number: 2, kind: "restore", source: { runId: "r1", versionId: "r1v2" }, mins: [10, 11, 12] },
    { id: "r3", number: 3, kind: "engine", source: { runId: "r2", versionId: "r2v3" }, mins: [20, 21] },
  ];
  for (const r of runs) {
    env.seed(`terms/t1/runs/${r.id}`, { ...run1, number: r.number, kind: r.kind, source: r.source, createdAt: at(r.mins[0]), headVersionId: `${r.id}v${r.mins.length}`, versionCounter: r.mins.length });
    r.mins.forEach((m, i) =>
      env.seed(`terms/t1/runs/${r.id}/versions/${r.id}v${i + 1}`, {
        ...v1,
        number: i + 1,
        parentVersionId: i ? `${r.id}v${i}` : null,
        kind: i ? "move" : r.kind,
        reason: i ? `edit ${i}` : "",
        createdAt: at(m),
        fromVersionId: i === 0 && r.source ? r.source.versionId : null,
        ...(r.id === "r1" && i === 4 ? { amendsFinal: true } : {}),
      }),
    );
  }
  env.db.docs.delete("terms/t1/runs/r1/versions/v1"); // the fixture's own v1: Run #1's versions are the ones above
  env.seed("terms/t1", { ...env.db.read("terms/t1"), headRunId: "r3", runCounter: 3 });
  // a read-only viewer of ws1 and an advisor (as the access matrix seeds them)
  env.seed("access/vera@school.edu", { role: "viewer", name: null, download: true, addedBy: fx.SUPER, addedAt: fx.past(10), updatedBy: fx.SUPER, updatedAt: fx.past(10) });
  env.seed("workspaces/ws1/members/vera@school.edu", { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(5) });
  env.seed("users/vera@school.edu", { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(5), updatedAt: fx.past(5) });
  env.seed("access/rhea@school.edu", fx.advisorDoc(["BIDA"], { access: "read", download: false }));
  for (const e of [fx.ERIN, fx.ED, "vera@school.edu", "rhea@school.edu"]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  return env;
}
const get = (env, path = "/api/x", email = fx.ED) => fx.call(logRoute, "GET", { email, params: { termId: "t1" }, path }, env);
const ids = (log) => log.versions.map((v) => `${v.runId}/v${v.number}`);

test("GET …/log: every run's versions, newest first, with runs, parents and the FINAL-amended mark", async () => {
  const env = world();
  const res = await get(env);
  assert.equal(res.status, 200, res.text);
  const log = res.json;
  assert.deepEqual(ids(log), ["r1/v5", "r3/v2", "r3/v1", "r2/v3", "r2/v2", "r2/v1", "r1/v4", "r1/v3", "r1/v2", "r1/v1"]);
  assert.deepEqual([log.truncated, log.nextBefore], [false, null]);
  assert.deepEqual(log.runs.map((r) => [r.id, r.number, r.kind, r.versionCounter]), [["r3", 3, "engine", 2], ["r2", 2, "restore", 3], ["r1", 1, "engine", 5]]);
  const byId = new Map(log.runs.map((r) => [r.id, r]));
  const v = (k) => log.versions.find((x) => `${x.runId}/v${x.number}` === k);
  // a version's parent is the one before it; a run's v1 points at its source; the first build at nothing
  assert.deepEqual(parentRef(byId.get("r2"), v("r2/v2")), { runId: "r2", versionId: "r2v1" });
  assert.deepEqual(parentRef(byId.get("r2"), v("r2/v1")), { runId: "r1", versionId: "r1v2" });
  assert.equal(parentRef(byId.get("r1"), v("r1/v1")), null);
  assert.equal(v("r1/v5").amendsFinal, true);
  assert.equal(v("r1/v4").amendsFinal, undefined);
  // metadata only: never the placements, the change rows or the summary
  for (const row of log.versions) for (const k of ["assignments", "unplaced", "summary", "change", "changes", "plan"]) assert.ok(!(k in row), k);
  assert.deepEqual(Object.keys(v("r2/v2")).sort(), ["actor", "createdAt", "diffCounts", "fromVersionId", "id", "kind", "number", "parentVersionId", "reason", "runId", "runNumber"]);
});

test("GET …/log pages with nextBefore: no version twice, none skipped, and the reads stay near the page", async () => {
  const env = world();
  const term = env.db.read("terms/t1");
  const seen = [];
  let before = null;
  let pages = 0;
  const reads = [];
  do {
    const m = await meter(env, () => readTermLog({ id: "t1", runCounter: term.runCounter }, before, "4"));
    reads.push(m.reads);
    assert.deepEqual(m.written, [], "a log page writes nothing");
    seen.push(...ids(m.result));
    before = m.result.nextBefore;
    assert.equal(m.result.truncated, before !== null);
    pages++;
  } while (before && pages < 10);
  assert.equal(pages, 3);
  assert.deepEqual(seen, ["r1/v5", "r3/v2", "r3/v1", "r2/v3", "r2/v2", "r2/v1", "r1/v4", "r1/v3", "r1/v2", "r1/v1"]);
  assert.equal(new Set(seen).size, seen.length, "no version twice");
  // the reads, pinned: each page reads the 3 runs, then each run that can have a version before the cursor its fair
  // share of the page (4 ÷ runs, at least 2): page 1 two of each run (3 + 6); page 2 the two runs made before r2 v3,
  // two each, then one look each past the page's end (3 + 4 + 2); page 3 Run #1's last two (3 + 2). Never every
  // version of every run per page.
  assert.ok(LOG_CHUNK >= 4);
  assert.deepEqual(reads, [9, 9, 5]);
});

test("GET …/log: a term with more runs than the log covers says so; staff only; a bad query is a plain 400", async () => {
  const env = world();
  env.seed("terms/t1", { ...env.db.read("terms/t1"), runCounter: LOG_RUNS + 5 });
  assert.equal((await get(env)).json.truncated, true, "older runs left out");
  assert.equal((await get(env, "/api/x?limit=0")).status, 400);
  assert.equal((await get(env, "/api/x?before=soon")).status, 400);
  assert.equal((await get(env, "/api/x", "vera@school.edu")).status, 200, "a read-only viewer reads it");
  assert.equal((await get(env, "/api/x", "rhea@school.edu")).status, 403, "an advisor doesn't");
});

test("GET …/log on a busy term: 30 runs of 20 versions, a 100-version page reads far fewer than the 600 there are", async () => {
  const env = world();
  const run1 = env.db.read("terms/t1/runs/r3");
  const v = env.db.read("terms/t1/runs/r3/versions/r3v1");
  for (let r = 4; r <= 33; r++) {
    env.seed(`terms/t1/runs/b${r}`, { ...run1, number: r, source: null, createdAt: at(100 * r), headVersionId: `b${r}x20`, versionCounter: 20 });
    for (let i = 1; i <= 20; i++) env.seed(`terms/t1/runs/b${r}/versions/b${r}x${i}`, { ...v, number: i, parentVersionId: i > 1 ? `b${r}x${i - 1}` : null, createdAt: at(100 * r + i) });
  }
  env.seed("terms/t1", { ...env.db.read("terms/t1"), runCounter: 33 });
  const m = await meter(env, () => readTermLog({ id: "t1", runCounter: 33 }, null, "100"));
  assert.equal(m.result.versions.length, 100);
  assert.deepEqual(m.result.versions.slice(0, 2).map((x) => `${x.runId}/v${x.number}`), ["b33/v20", "b33/v19"]);
  assert.equal(m.result.runs.length, LOG_RUNS);
  assert.equal(m.result.truncated, true, "older versions and older runs left out");
  // the 30 runs, each run's first share (100 ÷ 30 → 4), and the five busy runs read on to 20: about 230, never 600
  assert.ok(m.reads <= 30 + 30 * 4 + 5 * 16 + 30, `${m.reads} reads for a page of 100`);
});
