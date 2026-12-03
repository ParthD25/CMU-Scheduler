// node --test src/lib/tour.test.mjs — round 11: the first-time walkthrough. The step texts (seven steps, the order the
// decisions fixed, no stale words from before this round, every link a real page under src/app/(app)), the "done"
// test, the tab's store, and the route's role gate through the REAL handlers on the in-memory Firestore: staff mark it
// done (one merged write, idempotent), advisors and strangers are refused, and the full GET /api/me answers tourDone
// false then true while the lite call pays nothing. Every address is synthetic.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const T = await import("./tour.ts");
const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { ADVISOR_NOT_STAFF } = await import("./advisors.ts");
const ME = await import("../app/api/me/route.ts");
const TOUR = await import("../app/api/me/tour/route.ts");

const ROLES = [
  { canEdit: true, canSeeAdvisors: true },
  { canEdit: true, canSeeAdvisors: false },
  { canEdit: false, canSeeAdvisors: false },
];
/** Words the app no longer uses (email is gone this round; "Run" is "Build schedule"; nobody's name). */
const STALE = [/\be-?mail/i, /\bRun\b/, /\bsend\b/i, /\bResults page\b/, /\bErin\b/, /\bParth\b/];

test("seven steps in the decided order, for every role mix; no stale words; every link is a real page", () => {
  const app = new URL("../app/(app)/", import.meta.url);
  for (const role of ROLES) {
    const steps = T.tourSteps(role);
    assert.deepEqual(
      steps.map((s) => s.id),
      ["what", "order", "term", "files", "problems", "advisors", "help"],
    );
    for (const s of steps) {
      assert.ok(s.title.length > 0 && s.body.length > 0 && s.body.length <= 460, `${s.id}: a title and a short body (${s.body.length})`);
      for (const re of STALE) assert.ok(!re.test(s.body) && !re.test(s.title), `${s.id}: ${re} is stale`);
      if (s.href) {
        assert.ok(s.href in T.LINK_LABEL, `${s.id}: a labelled link`);
        assert.ok(existsSync(new URL(s.href === "/" ? "page.tsx" : `.${s.href}/page.tsx`, app)), `${s.id}: ${s.href} is a page`);
      }
    }
  }
  // the two conditional sentences, and nothing else differs
  const admin = T.tourSteps(ROLES[0]);
  const editor = T.tourSteps(ROLES[1]);
  const viewer = T.tourSteps(ROLES[2]);
  assert.match(viewer[1].body, /read only/);
  assert.ok(!/read only/.test(editor[1].body));
  assert.match(admin[5].body, /Advisors tab/);
  assert.equal(admin[5].href, "/advisors");
  assert.equal(editor[5].href, undefined);
  assert.equal(editor[3].href, "/upload");
  assert.equal(viewer[3].href, undefined, "a viewer has no Upload");
  // the words the pages use
  assert.match(admin[1].body, /Upload the school files, Build the schedule, Review what came out, Export the files/);
  assert.match(admin[3].body, /Conflict Sheets, Curriculum map, Room capacity and Master sheet/);
  assert.match(admin[3].body, /Convert only/);
  assert.match(admin[4].body, /Time conflicts, Needs attention, Sections over the max, Below unit target/);
  assert.match(admin[4].body, /Override, that's OK/);
  assert.match(admin[4].body, /Let me fix/);
  assert.match(admin[2].body, /copies programs and settings from the newest term/);
  assert.match(admin[5].body, /once it is marked final/);
  assert.match(admin[6].body, /Help button/);
  assert.match(admin[6].body, /client guide/);
});

test("tourDoneOf: a missing doc or field, a string, or an older version is not done; the current or a newer one is", () => {
  for (const stored of [null, undefined, {}, { tourDoneVersion: "1" }, { tourDoneVersion: T.TOUR_VERSION - 1 }]) assert.equal(T.tourDoneOf(stored), false);
  assert.equal(T.tourDoneOf({ tourDoneVersion: T.TOUR_VERSION }), true);
  assert.equal(T.tourDoneOf({ tourDoneVersion: T.TOUR_VERSION + 1 }), true);
});

test("the tab's store: closed by default, open and close notify once each, the latch flips once, reset clears both", () => {
  const store = T.tourStore();
  let changes = 0;
  const off = store.subscribe(() => changes++);
  assert.equal(store.isOpen(), false);
  store.open();
  store.open();
  assert.deepEqual([store.isOpen(), changes], [true, 1], "a second open is no change");
  store.close();
  assert.deepEqual([store.isOpen(), changes], [false, 2]);
  assert.equal(store.autoShown(), false);
  store.markAutoShown();
  assert.equal(store.autoShown(), true);
  store.open();
  store.reset();
  assert.deepEqual([store.isOpen(), store.autoShown(), changes], [false, false, 4]);
  off();
  store.open();
  assert.equal(changes, 4, "unsubscribed");
  assert.equal(T.browserTour(), T.browserTour(), "one per tab");
});

test("POST /api/me/tour: staff mark it done (one merged write, idempotent); an advisor and a stranger are refused; /api/me follows", async () => {
  const env = installTestFirestore();
  fx.seedWorld(env);
  forgetWorkspaces();
  const me = (email, lite = false) => fx.call(ME, "GET", { email, path: lite ? "/api/me?lite=1" : "/api/me" }, env);
  const mark = (email) => fx.call(TOUR, "POST", { email, path: "/api/me/tour" }, env);

  const before = await me(fx.ED);
  assert.deepEqual([before.status, before.json.role, before.json.tourDone], [200, "editor", false], "no doc yet: not done");
  assert.equal((await me(fx.ED, true)).json.tourDone, true, "the lite check never asks for the tour");
  let r0 = env.db.reads;
  await me(fx.ED, true);
  // PR Q: this instance remembers the editor's access row from the calls above (firebaseAdmin's auth cache)
  assert.equal(env.db.reads - r0, 0, "the lite check costs staff no read once the row is remembered");
  // the flag is one doc get beside the workspace and directory reads: d5561c2's full call cost this editor FULL_BEFORE
  // reads on this fixture, the access row included, so the walkthrough is exactly the +1 the contract promises (a second
  // lookup would show here); the access row is remembered now (PR Q), one read fewer
  const FULL_BEFORE = 14;
  r0 = env.db.reads;
  await me(fx.ED);
  assert.equal(env.db.reads - r0, FULL_BEFORE - 1 + 1, "the full call pays one read for the flag, no more");

  const ok = await mark(fx.ED);
  assert.deepEqual([ok.status, ok.json], [200, { ok: true, tourDone: true }]);
  const doc = env.db.read(`user_prefs/${fx.ED}`);
  assert.equal(doc.tourDoneVersion, T.TOUR_VERSION);
  assert.equal(doc.updatedBy, fx.ED);
  assert.ok(doc.tourDoneAt, "when");
  assert.equal((await mark(fx.ED)).status, 200, "idempotent");
  assert.equal((await me(fx.ED)).json.tourDone, true, "done at the next sign-in");
  assert.equal((await me(fx.SUPER)).json.tourDone, false, "the App owner (no access row) gets one too");

  const advisor = await mark("ann@school.edu");
  assert.deepEqual([advisor.status, advisor.json.error], [403, ADVISOR_NOT_STAFF]);
  assert.equal((await me("ann@school.edu")).json.tourDone, true, "an advisor never sees it");
  const stranger = await mark("nobody@school.edu");
  assert.equal(stranger.status, 403);
  assert.equal(env.db.read("user_prefs/ann@school.edu"), undefined);
  assert.equal(env.db.read("user_prefs/nobody@school.edu"), undefined);
  assert.ok(!env.db.list("audit_chain").some((e) => /tour/i.test(e.type ?? "")), "not in the audit chain");
});
