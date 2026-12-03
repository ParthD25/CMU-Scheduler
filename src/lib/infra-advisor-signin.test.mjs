// node --test src/lib/infra-advisor-signin.test.mjs — 2026-11-19 (review of #142): an advisor's hourly sign-in entry
// (advisor-store.ts recordAdvisorSignIn) is written once however many server instances see the sign-in. Each instance
// remembers the access row up to a minute (firebaseAdmin AUTH_CACHE_MS), so two of them can both hold the row from
// before the sign-in and both decide to log it; the entry's id is now the address, the grant (when it was added) and the
// clock hour, so the second create fails and its batch with it. Review of #157: the grant is in the id so an advisor
// removed and added again in the same hour gets the new grant's first sign-in logged. Through the REAL GET /api/me on the in-memory Firestore. Synthetic addresses.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const AS = await import("./advisor-store.ts");
const { SIGNIN_LOG_EVERY_MS, parseAdvisorDoc } = await import("./advisors.ts");
const ADV = await import(new URL("../app/api/access/advisors/route.ts", import.meta.url).href);
const { Timestamp } = await import("firebase-admin/firestore");
const ME = await import(new URL("../app/api/me/route.ts", import.meta.url).href);

const SIGNER = "signer@school.edu";
const HALF_PAST = Date.UTC(2026, 9, 27, 19, 30); // the middle of a clock hour, so no step of a test crosses one

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${SIGNER}`, fx.advisorDoc(["BIDA"]));
  env.clock.set(HALF_PAST);
  forgetNoAccess(SIGNER);
}
const me = (lite = false) => fx.call(ME, "GET", { email: SIGNER, path: lite ? "/api/me?lite=1" : "/api/me" }, env);
/** The row's own addedAt, as the server reads it (the grant's part of the entry id). */
const addedAt = () => parseAdvisorDoc(SIGNER, env.db.read(`access/${SIGNER}`)).addedAt;
const idAt = (now) => AS.advisorSignInLogId(SIGNER, now, addedAt());
const signIns = () => env.db.list("access_log").filter((e) => e.action === "advisor_signin" && e.email === SIGNER);

test("the entry's id: the address, the grant and the clock hour, nothing readable", () => {
  const id = AS.advisorSignInLogId(SIGNER, HALF_PAST);
  assert.match(id, /^signin_[0-9a-f]{24}$/);
  assert.equal(AS.advisorSignInLogId(SIGNER, HALF_PAST + 29 * 60_000), id, "the same hour: the same entry");
  assert.notEqual(AS.advisorSignInLogId(SIGNER, HALF_PAST + SIGNIN_LOG_EVERY_MS), id, "the next hour: its own");
  assert.notEqual(AS.advisorSignInLogId("other@school.edu", HALF_PAST), id, "another address: its own");
  const first = AS.advisorSignInLogId(SIGNER, HALF_PAST, "2026-10-27T19:10:00.000Z");
  assert.match(first, /^signin_[0-9a-f]{24}$/);
  assert.equal(AS.advisorSignInLogId(SIGNER, HALF_PAST + 60_000, "2026-10-27T19:10:00.000Z"), first, "the same grant, the same hour: the same entry");
  assert.notEqual(AS.advisorSignInLogId(SIGNER, HALF_PAST, "2026-10-27T19:40:00.000Z"), first, "added again in the same hour: its own");
});

test("two requests that both read the row before either wrote (two instances at the same moment) log the sign-in once", async () => {
  fresh();
  const [a, b] = await Promise.all([me(), me()]);
  assert.deepEqual([a.status, b.status, a.json.role, b.json.role], [200, 200, "advisor", "advisor"], "never fatal for a sign-in");
  assert.equal(signIns().length, 1);
  assert.equal(signIns()[0].id, idAt(HALF_PAST));
  assert.ok(env.db.read(`access/${SIGNER}`).lastSignInAt);
});

test("an instance still holding the row from before another instance logged the sign-in adds no second entry", async () => {
  fresh();
  assert.equal((await me(true)).json.role, "advisor"); // the lite check: this instance now remembers the row, no lastSignInAt
  assert.equal(signIns().length, 0, "the lite check logs nothing");
  // another instance takes the full /api/me: the row's lastSignInAt and the hour's entry, written underneath
  env.db.docs.set(`access/${SIGNER}`, { ...env.db.read(`access/${SIGNER}`), lastSignInAt: Timestamp.now() });
  env.db.docs.set(`access_log/${idAt(HALF_PAST)}`, { action: "advisor_signin", email: SIGNER, actor: SIGNER, ts: Timestamp.now() });
  const full = await me();
  assert.deepEqual([full.status, full.json.role], [200, "advisor"]);
  assert.equal(signIns().length, 1, "the full call here, on the remembered row, does not log it again");
});

test("an hour on, the next sign-in is logged again under the next hour's id", async () => {
  fresh();
  await me();
  assert.equal(signIns().length, 1);
  await me();
  assert.equal(signIns().length, 1, "within the hour: nothing more");
  // the hour is over: the row's last sign-in is more than an hour old and the clock is in the next hour
  env.db.docs.set(`access/${SIGNER}`, { ...env.db.read(`access/${SIGNER}`), lastSignInAt: Timestamp.fromMillis(Date.now() - SIGNIN_LOG_EVERY_MS - 60_000) });
  forgetNoAccess(SIGNER);
  env.clock.advance(SIGNIN_LOG_EVERY_MS);
  await me();
  assert.deepEqual(signIns().map((e) => e.id).sort(), [idAt(HALF_PAST), idAt(HALF_PAST + SIGNIN_LOG_EVERY_MS)].sort());
});

test("removed and added again in the same clock hour as a logged sign-in: the new grant's first sign-in is logged and stamped", async () => {
  fresh();
  const YMD = new Date(HALF_PAST + 30 * 86_400_000).toISOString().slice(0, 10);
  const advisors = (body) => fx.call(ADV, "POST", { email: fx.ERIN, body: { email: SIGNER, ...body }, path: "/api/access/advisors" }, env);
  await me();
  assert.equal(signIns().length, 1, "the first grant's sign-in");
  assert.equal((await advisors({ action: "remove" })).status, 200);
  env.clock.advance(60_000);
  const added = await advisors({ action: "add", programs: ["BIDA"], terms: ["t1"], newestTermOnly: false, expiresYmd: YMD });
  assert.equal(added.status, 201, added.text);
  assert.equal(env.db.read(`access/${SIGNER}`).lastSignInAt, null, "a new row: no sign-in yet");
  env.clock.advance(5 * 60_000); // still the same clock hour
  const again = await me();
  assert.deepEqual([again.status, again.json.role], [200, "advisor"]);
  assert.equal(signIns().length, 2, "the new grant's sign-in has its own entry");
  assert.ok(env.db.read(`access/${SIGNER}`).lastSignInAt, "and the new row is stamped");
  await me();
  assert.equal(signIns().length, 2, "within the hour: nothing more");
});
