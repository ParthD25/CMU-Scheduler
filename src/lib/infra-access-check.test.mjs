// node --test src/lib/infra-access-check.test.mjs — 2026-11-19 (review of #142): a permission narrowed with no sign-out
// (download off, an advisor's programs, terms or end date, co-owner cleared) reaches the person's open tab with the
// check its own listener wakes, on whichever server instance takes it. The tab side: which triggers ask the server to
// read the row itself (access-watch.ts sawChange) and that both providers and the client send it as
// GET /api/me?lite=1&changed=1. The server side (the read, the cost, what the flag never does) is auth-cache.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { createChangeOwed, rowKey, sawChange } = await import("./access-watch.ts");
const src = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("only a check a listener woke asks for the row itself: the row or the owner doc changed; the poll, the timers and the retry keep the plain check", () => {
  assert.deepEqual(["row", "owner", "expiry", "poll", "transfer", "retry"].map(sawChange), [true, true, false, false, false, false]);
});

test("the client sends it as ?lite=1&changed=1, and only on the lite check", () => {
  const api = src("./api.ts");
  assert.ok(api.includes('opts?.lite ? (opts.changed ? "/api/me?lite=1&changed=1" : "/api/me?lite=1") : "/api/me"'));
});

test("both providers pass what woke the check: the staff tab its row and owner-doc listeners, the advisor tab its row listener", () => {
  const staff = src("../components/AppProvider.tsx");
  // review of #157: through createChangeOwed, so a woken check with no answer stays owed for the retry and the poll
  assert.ok(staff.includes("const owed = changeOwed.begin(sawChange(why));\n      me = await api.getMe({ lite: true, changed: owed.changed });\n      changeOwed.done(owed.mark);"));
  assert.match(staff, /return watchAccess\(email, \(why\) => void recheck\(why\)\);/);
  assert.match(staff, /return watchOwnerDoc\(ownerUid, \(\) => void recheck\("owner"\)\);/);
  const advisor = src("../app/advisor/AdvisorProvider.tsx");
  assert.ok(advisor.includes('const owed = changeOwed.begin(why === "row");\n      me = await api.getMe({ lite: true, changed: owed.changed });\n      changeOwed.done(owed.mark);'));
  assert.match(advisor, /return watchAccess\(email, \(why\) => void recheck\(why\)\);/);
  // the listener's own trigger is "row" (the poll beside it stays "poll")
  const watch = src("./access-watch.ts");
  assert.match(watch, /row = watchAccessRow\(firebaseDb\(\), email, \(\) => onChange\("row"\)\);/);
  assert.match(watch, /const poll = pollAccess\(\(\) => onChange\("poll"\)\);/);
});

test("the route honours the flag on the lite check only, and the comment on the Access route says a minute, not a few seconds", () => {
  const me = src("../app/api/me/route.ts");
  assert.ok(me.includes('const user = await verifyUser(req, { rowChanged: lite && query.get("changed") === "1" });'));
  const access = src("../app/api/access/route.ts");
  assert.doesNotMatch(access, /within a few seconds/);
  assert.match(access, /another instance within a minute \(firebaseAdmin AUTH_CACHE_MS\)/);
});

// Review of #157. The retry itself is still not a listener's trigger (the first test), but it carries the flag while a
// woken check has no answer: the listener's baseline has moved, so nothing else would ask for the row again.
test("a woken check that got no answer stays owed: the retry and the poll after it ask for the row too, until one is answered", () => {
  const owed = createChangeOwed();
  assert.equal(owed.begin(false).changed, false, "a plain poll with nothing owed stays plain");
  const woke = owed.begin(sawChange("row"));
  assert.equal(woke.changed, true);
  // no answer (a 503): done() is never called for it
  const retry = owed.begin(sawChange("retry"));
  assert.equal(retry.changed, true, "the retry carries the flag");
  assert.equal(owed.begin(sawChange("poll")).changed, true, "so does a poll while it is still owed");
  owed.done(retry.mark);
  assert.equal(owed.begin(sawChange("poll")).changed, false, "answered: plain checks again");
  assert.equal(owed.begin(sawChange("retry")).changed, false);
});

test("a change that woke a second check while the first was in flight is still owed after the first answer", () => {
  const owed = createChangeOwed();
  const first = owed.begin(true);
  const second = owed.begin(true); // the row changed again before the first answer came back
  owed.done(first.mark); // the first answer may be from before the second change
  assert.equal(owed.begin(false).changed, true, "the second change is still owed");
  owed.done(second.mark);
  assert.equal(owed.begin(false).changed, false);
  owed.done(first.mark); // a late answer never takes it back
  assert.equal(owed.begin(false).changed, false);
});

// Review of #157: setCoOwner writes only coOwner (and who, when) and signs nobody out, so the row listener is the one
// thing that can tell the open tab at once.
test("the row listener counts the co-owner flag: set or cleared wakes the check; who saved it and when does not", () => {
  const snap = (data) => ({ exists: () => data !== null, get: (f) => data?.[f] });
  const row = { role: "superadmin", updatedBy: "owner@example.edu", updatedAt: 1 };
  const plain = rowKey(snap(row));
  const co = rowKey(snap({ ...row, coOwner: true }));
  assert.notEqual(co, plain, "co-owner set");
  assert.equal(rowKey(snap({ ...row, coOwner: false, updatedAt: 2 })), plain, "cleared reads as never set");
  assert.equal(rowKey(snap({ ...row, coOwner: true, updatedBy: "other@example.edu", updatedAt: 3 })), co, "the stamps alone are not a change");
  assert.equal(rowKey(snap(null)), "missing");
  assert.match(src("./access-watch.ts"), /const key = rowKey\(snap\);\n\s+if \(baseline === null \? key === "missing" : key !== baseline\) onChange\(\);/);
});
