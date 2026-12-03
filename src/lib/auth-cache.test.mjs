// node --test src/lib/auth-cache.test.mjs — PR Q item 3 (approved by the owner, Nov 10): a server instance remembers
// a person's access row and their workspace membership for up to a minute (firebaseAdmin AUTH_CACHE_MS), so a page's
// calls stop paying 2 reads each. What it costs and what it never does, through the REAL routes on the in-memory
// Firestore: a removal or demotion made on THIS instance counts on the next request; one made elsewhere (here: the
// store edited underneath, as another instance or the console would) counts within the minute; a missing row or a
// missing membership is never remembered; "Sign out everywhere" is never delayed. Synthetic addresses only.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { AUTH_CACHE_MS, forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  term: await route("terms/[termId]"),
  access: await route("access"),
  members: await route("workspaces/[workspaceId]/members"),
  audit: await route("terms/[termId]/audit"),
};
const t1 = { termId: "t1" };

let env;
function world() {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED, fx.SUPER, "new@school.edu"]) forgetNoAccess(e);
  forgetWorkspaces();
}
const get = (email = fx.ED) => fx.call(R.term, "GET", { email, params: t1 }, env);
/** Reads one call costs. */
async function cost(fn) {
  const before = env.db.reads;
  const out = await fn();
  return { out, reads: env.db.reads - before };
}
/** The server clock the cache reads (Date.now) moved past the minute, then back. */
async function laterBy(ms, fn) {
  const real = Date.now;
  Date.now = () => real() + ms;
  try {
    return await fn();
  } finally {
    Date.now = real;
  }
}

test("a warm instance reads neither the access row nor the membership: 2 reads fewer per call", async () => {
  world();
  const cold = await cost(() => get());
  const warm = await cost(() => get());
  assert.equal(cold.out.status, 200);
  assert.equal(warm.out.status, 200);
  assert.equal(cold.reads - warm.reads, 2, `cold ${cold.reads}, warm ${warm.reads}`);
  assert.equal(AUTH_CACHE_MS, 60_000, "the delay SECURITY.md states");
  const later = await laterBy(AUTH_CACHE_MS + 1, () => cost(() => get()));
  assert.equal(later.reads, cold.reads, "after the minute both are read again");
});

test("removed elsewhere: refused within the minute; removed here (the Access page): refused on the next request", async () => {
  world();
  assert.equal((await get()).status, 200);
  env.db.docs.delete("access/ed@school.edu"); // another instance (or the console) removed the row
  assert.equal((await get()).status, 200, "this instance still remembers the grant, inside the minute");
  const after = await laterBy(AUTH_CACHE_MS + 1, () => get());
  assert.equal(after.status, 403, "refused once the minute is over");

  world();
  assert.equal((await get()).status, 200);
  const removed = await fx.call(R.access, "POST", { email: fx.SUPER, body: { action: "remove", email: fx.ED } }, env);
  assert.equal(removed.status, 200, removed.text);
  assert.equal((await get()).status, 403, "the instance that removed forgets at once");
});

test("demoted here: a write is refused on the next request; demoted elsewhere: within the minute", async () => {
  world();
  // an acknowledgement: a workflow step, editors and up (a viewer is refused, 403)
  let n = 0;
  const write = () => fx.call(R.audit, "POST", { email: fx.ED, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item: ["practice", "data_mode", "conflicts", "unplaced"][n++ % 4] } }, env);
  assert.equal((await get()).status, 200);
  const demoted = await fx.call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: fx.ED, role: "viewer" } }, env);
  assert.equal(demoted.status, 200, demoted.text);
  assert.equal((await write()).status, 403, "the demoting instance answers the new role at once");

  world();
  assert.equal((await get()).status, 200);
  env.db.docs.set("access/ed@school.edu", { ...env.db.read("access/ed@school.edu"), role: "viewer" });
  const inside = await write();
  assert.equal(inside.status, 201, `inside the minute the remembered role still answers: ${inside.text}`);
  const outside = await laterBy(AUTH_CACHE_MS + 1, () => write());
  assert.equal(outside.status, 403);
});

test("a membership: removed elsewhere within the minute; removed here at once; a missing one is never remembered", async () => {
  world();
  assert.equal((await get()).status, 200);
  env.db.docs.delete("workspaces/ws1/members/ed@school.edu");
  assert.equal((await get()).status, 200, "remembered inside the minute");
  assert.equal((await laterBy(AUTH_CACHE_MS + 1, () => get())).status, 404, "Term not found once the minute is over");

  world();
  assert.equal((await get()).status, 200);
  const out = await fx.call(R.members, "POST", { email: fx.ERIN, params: { workspaceId: "ws1" }, body: { action: "remove", email: fx.ED } }, env);
  assert.equal(out.status, 200, out.text);
  assert.equal((await get()).status, 404, "the instance that removed forgets at once");

  // no membership (or no row) is read again every time: added elsewhere, it counts on the next request
  world();
  env.db.docs.delete("workspaces/ws1/members/ed@school.edu");
  assert.equal((await get()).status, 404);
  env.db.docs.set("workspaces/ws1/members/ed@school.edu", { role: "editor", invitedBy: fx.ERIN });
  assert.equal((await get()).status, 200);
});

test("'Sign out everywhere' is never delayed: a revoked token is refused on a warm instance", async () => {
  world();
  assert.equal((await get()).status, 200);
  await env.auth.revokeRefreshTokens(env.uidOf(fx.ED));
  const req = new Request("http://localhost/api/x", { headers: { authorization: "Bearer test:ed@school.edu:t1" } });
  const res = await R.term.GET(req, { params: Promise.resolve(t1) });
  assert.equal(res.status, 401);
});

test("a sign-in after the row was remembered is answered from the rows: removed or demoted, signed out everywhere, signed in again within the minute", async () => {
  // review of eb7414b: "Sign out everywhere" refuses the old tokens, but the person can sign in again at once; the
  // remembered row and membership belong to the sign-in that read them, and a later sign-in reads them again
  const again = (fn) =>
    laterBy(2_000, async () => {
      await env.auth.revokeRefreshTokens(env.uidOf(fx.ED)); // signed out everywhere
      env.signInAgain(fx.ED); // and straight back in: a new auth_time
      return fn();
    });
  let n = 0;
  const write = () => fx.call(R.audit, "POST", { email: fx.ED, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item: ["practice", "data_mode", "conflicts", "unplaced"][n++ % 4] } }, env);

  world(); // removed elsewhere
  assert.equal((await get()).status, 200);
  env.db.docs.delete("access/ed@school.edu");
  assert.equal((await again(() => get())).status, 403, "the new sign-in reads the (missing) row: no access");

  world(); // demoted elsewhere
  assert.equal((await write()).status, 201);
  env.db.docs.set("access/ed@school.edu", { ...env.db.read("access/ed@school.edu"), role: "viewer" });
  assert.equal((await again(() => write())).status, 403, "the new sign-in is a viewer");

  world(); // taken out of the workspace elsewhere
  assert.equal((await get()).status, 200);
  env.db.docs.delete("workspaces/ws1/members/ed@school.edu");
  assert.equal((await again(() => get())).status, 404, "the new sign-in reads the membership: Term not found");

  // the same sign-in's next token (a refresh: the same auth_time) still uses the minute, as before
  world();
  assert.equal((await get()).status, 200);
  const warm = await cost(() => get());
  assert.equal(warm.out.status, 200);
  const cold = await cost(() => laterBy(2_000, () => (env.signInAgain(fx.ED), get())));
  assert.equal(cold.reads - warm.reads, 2, "a new sign-in reads the row and the membership once");
  const warmAgain = await cost(() => laterBy(2_000, () => get()));
  assert.equal(warmAgain.reads, warm.reads, "and is remembered from then on");
});

test("an active tab does not stretch the minute: calls every 50 s after a removal elsewhere are refused by 60 s", async () => {
  // review of 9c1b563: a cached answer re-kept on every request pushed the membership's minute out for as long as the
  // tab kept calling. Only a real read starts the minute, for the membership as for the access row.
  const real = Date.now;
  let offset = 0;
  Date.now = () => real() + offset;
  try {
    for (const removeElsewhere of [
      () => env.db.docs.delete("workspaces/ws1/members/ed@school.edu"),
      () => env.db.docs.delete("access/ed@school.edu"),
    ]) {
      world();
      offset = 0;
      assert.equal((await get()).status, 200);
      removeElsewhere();
      const seen = [];
      for (let i = 1; i <= 6; i++) {
        offset = i * 50_000;
        seen.push((await get()).status);
      }
      assert.equal(seen[0], 200, "50 s in: still inside the minute that the real read started");
      assert.ok(seen.slice(1).every((s) => s !== 200), `refused from 100 s on, whatever the tab does: ${seen}`);
    }
  } finally {
    Date.now = real;
  }
});

// ---------- review of #142 (2026-11-19) ----------
const ME = await route("me");
const lite = (email = fx.ED, changed = false) => fx.call(ME, "GET", { email, path: changed ? "/api/me?lite=1&changed=1" : "/api/me?lite=1" }, env);
const untickDownload = () => env.db.docs.set("access/ed@school.edu", { ...env.db.read("access/ed@school.edu"), download: false });

test("a check the tab's own row listener woke (?lite=1&changed=1) reads the row itself; the plain check may be a minute behind", async () => {
  world();
  assert.equal((await lite()).json.canDownload, true);
  untickDownload(); // "Allow download" unticked on another instance (or in the console): no sign-out goes with it
  const plain = await cost(() => lite());
  assert.deepEqual([plain.out.json.canDownload, plain.reads], [true, 0], "the plain check is answered from this instance's memory, inside the minute");
  const woke = await cost(() => lite(fx.ED, true));
  assert.deepEqual([woke.out.json.canDownload, woke.reads], [false, 1], "the listener's check reads the row as it is now: 1 read");
  const next = await cost(() => lite());
  assert.deepEqual([next.out.json.canDownload, next.reads], [false, 0], "and that fresh row is the one remembered from then on");
  // the full /api/me takes no such flag (it is the first call of a sign-in, which reads the row anyway)
  world();
  assert.equal((await lite()).json.canDownload, true);
  untickDownload();
  assert.equal((await fx.call(ME, "GET", { email: fx.ED, path: "/api/me?changed=1" }, env)).json.canDownload, true);
  // someone without a row can't make every request cost a read with the flag: the 3-second "no access" memo answers first
  world();
  assert.equal((await lite("new@school.edu", true)).json.role, null);
  assert.equal((await cost(() => lite("new@school.edu", true))).reads, 0);
});

/** Hold the next read of one document: it is taken now (the document as it is) and handed over when the test says. */
function holdRead(path) {
  const proto = Object.getPrototypeOf(env.db.doc("x/y"));
  const original = proto.get;
  let hand = null;
  let taken = false;
  proto.get = function () {
    if (this.path !== path || taken) return original.call(this);
    taken = true;
    const read = original.call(this);
    return new Promise((resolve) => (hand = () => resolve(read)));
  };
  return {
    /** Wait until a request is parked on the read. */
    async parked() {
      for (let i = 0; i < 200 && !hand; i++) await new Promise((r) => setImmediate(r));
      assert.ok(hand, `a request reached the read of ${path}`);
    },
    release: () => hand(),
    restore: () => void (proto.get = original),
  };
}

test("a read already on its way when this instance cleared the address does not put the old row, or the old membership, back", async () => {
  // the access row: a check of Ed's is reading his row while the Access page (this instance) unticks "Allow download"
  world();
  let hold = holdRead("access/ed@school.edu");
  try {
    const onItsWay = lite();
    await hold.parked();
    const off = await fx.call(R.access, "POST", { email: fx.SUPER, body: { action: "update", email: fx.ED, download: false } }, env);
    assert.equal(off.status, 200, off.text);
    hold.release();
    assert.equal((await onItsWay).json.canDownload, true, "the request on its way saw the row from before the change");
    const next = await cost(() => lite());
    assert.deepEqual([next.out.json.canDownload, next.reads], [false, 1], "the next one reads the row: the old one was not remembered");
    assert.equal((await cost(() => lite())).reads, 0, "and the row read after the change is remembered as before");
  } finally {
    hold.restore();
  }
  // the membership: a page of Ed's is reading his membership while the workspace's owner (this instance) removes him
  world();
  hold = holdRead("workspaces/ws1/members/ed@school.edu");
  try {
    const onItsWay = get();
    await hold.parked();
    const out = await fx.call(R.members, "POST", { email: fx.ERIN, params: { workspaceId: "ws1" }, body: { action: "remove", email: fx.ED } }, env);
    assert.equal(out.status, 200, out.text);
    hold.release();
    assert.equal((await onItsWay).status, 200, "the request on its way read the membership from before the removal");
    assert.equal((await get()).status, 404, "the next one is refused: the old membership was not remembered");
  } finally {
    hold.restore();
  }
  // a read that nothing interrupted is remembered as before (the first test's 2 reads fewer still hold)
  world();
  await get();
  const warm = await cost(() => get());
  env.db.docs.delete("workspaces/ws1/members/ed@school.edu");
  assert.equal((await get()).status, 200);
  assert.equal((await cost(() => get())).reads, warm.reads);
});
