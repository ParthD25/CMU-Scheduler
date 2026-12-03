// node --test src/lib/audit-delta.test.mjs — round 6.1: the Review page's incremental audit fetch. The merged log is
// three collections (the staff log, the browser's claims, the advisors' own log). The page used to pass the newest
// event's id as `after`, and listAudit looked it up in the staff log only, so after an advisor's view, question or
// request (newest, in audit_advisor) every refetch answered 400 "Unknown audit event in after." and the page showed
// "Couldn't load the version list or audit log". Now `since=<instant>` answers every log's events at or after it, and
// `after=<id>` finds the id in any of the three.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { Timestamp } = await import("firebase-admin/firestore");
const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const R = await import("../app/api/terms/[termId]/audit/route.ts");

const T0 = Date.UTC(2026, 9, 23, 18, 0, 0);
const at = (s) => Timestamp.fromMillis(T0 + s * 1_000);
const iso = (s) => new Date(T0 + s * 1_000).toISOString();
const base = (over) => ({ actor: fx.ERIN, runId: "r1", versionId: "v1", student: null, course: null, from: null, to: null, reason: null, meta: {}, ...over });

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  // the three logs, interleaved in time: staff s1 (0 s), advisor a1 (10 s), browser c1 (20 s), staff s2 (30 s), advisor a2 (40 s)
  env.seed("terms/t1/audit/s1", base({ ts: at(0), action: "version_created", student: "x00000003", course: "95-703" }));
  env.seed("terms/t1/audit_advisor/a1", base({ ts: at(10), actor: "adv@school.edu", action: "advisor_view", meta: { program: "BIDA" } }));
  env.seed("terms/t1/audit_client/c1", base({ ts: at(20), action: "export", meta: { file: "schedule.xlsx" } }));
  env.seed("terms/t1/audit/s2", base({ ts: at(30), action: "advisor_edit", actor: "adv@school.edu", student: "x00000003", course: "95-703", from: "95-703 A", to: "95-703 C" }));
  env.seed("terms/t1/audit_advisor/a2", base({ ts: at(40), actor: "adv@school.edu", action: "advisor_asked", meta: { kind: "schedule" } }));
  return env;
}
const get = (query) => fx.call(R, "GET", { email: fx.ERIN, params: { termId: "t1" }, path: `/api/terms/t1/audit${query}` }, env);
const ids = (r) => r.json.events.map((e) => e.id);

test("since: every log's events at or after the instant, newest first; the page drops what it holds by id", async () => {
  fresh();
  const r0 = env.db.reads;
  const r = await get(`?since=${encodeURIComponent(iso(20))}`);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(ids(r), ["a2", "s2", "c1"], "c1 is at the instant itself (inclusive), a2 and s2 after it");
  assert.equal(r.json.truncated, false);
  assert.equal(env.db.reads - r0, 3 + 3, "auth 1, the term 1, the membership 1, then one query per log (an empty one costs 1)");
  const none = await get(`?since=${encodeURIComponent(iso(41))}`);
  assert.deepEqual(ids(none), []);
  const bad = await get("?since=yesterday");
  assert.equal(bad.status, 400);
});

test("after an advisor's event id (the newest on the page) is found in the advisors' log, not 400", async () => {
  fresh();
  const r = await get("?after=a1");
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(ids(r), ["a2", "s2", "c1"], "strictly after a1's instant, from every log");
  const staff = await get("?after=s2");
  assert.deepEqual(ids(staff), ["a2"]);
  const client = await get("?after=c1");
  assert.deepEqual(ids(client), ["a2", "s2"]);
  assert.equal((await get("?after=nope")).status, 400);
});

test("the full list is unchanged: all three logs, newest first", async () => {
  fresh();
  const r = await get("");
  assert.deepEqual(ids(r), ["a2", "s2", "c1", "a1", "s1"]);
});
