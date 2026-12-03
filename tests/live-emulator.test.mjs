// npm run test:rules (second file) — round 5 §7.3: real time, end to end, against the Firestore emulator. The REAL Next
// route handlers write to the emulator (through the NODE_ENV=test seam, with the emulator's Admin SDK as the database and
// a test token checker), and browser-SDK listeners signed in as each person react: Erin and a BIDA advisor each see a
// change the other made, a MAM change doesn't wake the BIDA advisor, a downgrade to Read only refuses the edit route at
// once while the access listener fires, download off refuses the workbook while the listener fires, a removal locks.
// Round 6 on the real emulator: the chain under contention (20 parallel appends: contiguous seq, one head, no fork, a
// chain that verifies; latency measured, §3.3 / §9.25), console tampering found by the integrity check (§9.22), a
// re-created owner account (§9.13), and the lazy ownership completion end to end: the old owner's owner-doc listener
// errors the moment the transfer commits, the new owner's /api/me says owner, the old token is refused and a fresh
// sign-in is told where ownership went (§2.3, §2.4, §9.10–9.12); the old owner's open tab at the 48 h mark (median of 3).
// Review of PR 170: the questions about the exemptions sheet are one document; two sync requests that add up to more
// than it holds are refused in words with the stored document whole, and firestore-size.ts measures as the emulator does.
// A question's short text cut at an emoji is stored up to it, never half of it (a raw 500 before); and a question
// another tab saves after Build's or Mark final's first check still refuses the write, read again in its transaction.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { after, before, test } from "node:test";
import { deleteApp as deleteAdminApp, initializeApp as initializeAdminApp } from "firebase-admin/app";
import { getFirestore as getAdminFirestore, Timestamp } from "firebase-admin/firestore";
import { deleteApp, initializeApp } from "firebase/app";
import { connectFirestoreEmulator, doc, getDoc, getFirestore, onSnapshot, setLogLevel } from "firebase/firestore";
import "../src/lib/ts-resolve.mjs";

const PROJECT = "demo-cmu-scheduler";
const EMULATOR = process.env.FIRESTORE_EMULATOR_HOST ?? "";
assert.ok(EMULATOR, "Run with `npm run test:rules` (firebase emulators:exec sets FIRESTORE_EMULATOR_HOST).");
const [HOST, PORT] = EMULATOR.split(":");
setLogLevel("silent");

const adminApp = initializeAdminApp({ projectId: PROJECT }, "server");
const db = getAdminFirestore(adminApp);
// the server code's seam: this emulator database, a token checker, the Auth calls (owner eligibility and session
// revocation), and the server clock (src/lib/clock.ts)
process.env.NODE_ENV = "test";
process.env.AUDIT_HMAC_KEYS = "t1:" + "ab".repeat(32); // the chain signs every logged action (round 6 §3); test key
process.env.DEVICE_KEY = "test-only-device-key";
process.env.SIGNIN_AUDIT_KEY = "test-only-key"; // denied sign-ins are recorded (audit_signin), as in production
delete process.env.BOOTSTRAP_OWNER_EMAIL;
// 2026-11-14: a developer's own model keys never reach these tests (no model is asked here)
delete process.env.GROQ_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
/** Firebase Auth as the server sees it. A token is "test:<email>" (issued before anything else) or "test:<email>:t<n>"
 *  (signIn(): a fresh sign-in, n counting up); revoking a uid refuses every token issued up to then
 *  (verifyIdToken(token, true)). A re-created Google account (recreate()) keeps the address with a new uid and sub. */
let issued = 0;
const revokedUpTo = new Map(); // uid -> the last token number revoked
const recreated = new Set(); // addresses whose Google account was deleted and re-created
const uidOf = (email) => (recreated.has(email) ? `uid2-${email}` : `uid-${email}`);
const subOf = (email) => (recreated.has(email) ? `sub2-${email}` : `sub-${email}`);
let clockOffsetMs = 0; // the server clock's distance from the real one (the 'now' hook)
const serverClock = () => Date.now() + clockOffsetMs;
const signIn = (email) => `test:${email}:t${++issued}`;
globalThis.__schedulerTestHooks = {
  db,
  now: serverClock,
  async verifyIdToken(token) {
    const m = /^test:([^:]+)(?::t(\d+))?$/.exec(token);
    if (!m) throw Object.assign(new Error("bad token"), { code: "auth/argument-error" });
    const email = m[1];
    const uid = uidOf(email);
    if (Number(m[2] ?? 0) <= (revokedUpTo.get(uid) ?? -1)) throw Object.assign(new Error("revoked"), { code: "auth/id-token-revoked" });
    return { uid, email, email_verified: true, auth_time: Math.floor(serverClock() / 1000), firebase: { sign_in_provider: "google.com", identities: { "google.com": [subOf(email)] } } };
  },
  auth: {
    async getUserByEmail(email) {
      return {
        uid: uidOf(email),
        email,
        emailVerified: true,
        providerData: [{ providerId: "google.com", uid: subOf(email) }],
        metadata: { lastSignInTime: new Date(serverClock() - 3_600_000).toUTCString() },
      };
    },
    async revokeRefreshTokens(uid) {
      revokedUpTo.set(uid, issued);
    },
  },
};

const fx = await import("../src/lib/advisor-fixture.mjs");
const { forgetNoAccess } = await import("../src/lib/firebaseAdmin.ts");
const { watchTermLive } = await import("../src/lib/live-watch.ts");
const { watchAccessRow } = await import("../src/lib/access-watch.ts");
const { ADVISOR_READ_ONLY, DOWNLOAD_REFUSAL } = await import("../src/lib/permissions.ts");
const { appendAudit, entryHash, GENESIS_HASH, HEAD_DOC, parseChainKeys, seqId, VERIFY_DOC, verifyChain } = await import("../src/lib/audit-chain.ts");
const { ALERT_DOC } = await import("../src/lib/integrity-alert.ts");
const O = await import("../src/lib/owner.ts");
const { forgetWorkspaces } = await import("../src/lib/workspaces.ts");
const { recordSchedulingReviewFlag } = await import("../src/lib/scheduling-review.ts");

const API = new URL("../src/app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  me: await route("me"),
  changes: await route("advisor/terms/[termId]/changes"),
  file: await route("advisor/terms/[termId]/files/[program]"),
  versions: await route("terms/[termId]/runs/[runId]/versions"),
  advisors: await route("access/advisors"),
  transfer: await route("owner/transfer"),
  verify: await route("owner/audit/verify"),
  terms: await route("terms"),
  access: await route("access"),
  clarification: await route("terms/[termId]/check/clarifications"),
};

const EDIE = "edie@school.edu"; // BIDA, Can edit, downloads
const MAMA = "mama@school.edu"; // MAM, Read only
const OWNER = fx.SUPER; // owner@example.edu: the App owner (system/owner, no row)
const RECIP = "rae@school.edu"; // admin in ws1: the recipient of the transfers below
const WINDOW = O.TRANSFER_WINDOW_MS; // round 9: the handoff waits 48 hours (TRANSFER_WINDOW_HOURS)
const t1 = { termId: "t1" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check, what, ms = 8_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (check()) return;
  assert.fail(`timed out waiting for ${what}`);
}
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
/** The p-th percentile (nearest rank). */
const pct = (xs, p) => [...xs].sort((a, b) => a - b)[Math.max(0, Math.ceil((p / 100) * xs.length) - 1)];
const iso = (ms) => new Date(ms).toISOString();
const denied = (promise, what) => assert.rejects(promise, (e) => e?.code === "permission-denied", `${what} should be PERMISSION_DENIED`);

/** A route call as Next makes it (127.0.0.1: emulator mode answers loopback only). `token` defaults to the address's
 *  first token ("test:<email>"); pass signIn(email) for a fresh sign-in. */
async function call(mod, method, { email, token, body, params = {}, path = "/api/x" } = {}) {
  const headers = { host: "127.0.0.1:3000", authorization: `Bearer ${token ?? `test:${email}`}` };
  if (body !== undefined) headers["content-type"] = "application/json";
  const req = new Request(`http://127.0.0.1:3000${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await mod[method](req, { params: Promise.resolve(params) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* a file */
  }
  return { status: res.status, json, text };
}

const browsers = [];
/** A browser's Firestore client signed in as `email` (the emulator takes an unsigned token; uid = the Auth uid). */
function as(email, claims = {}) {
  const app = initializeApp({ projectId: PROJECT, apiKey: "demo-key" }, `live-${browsers.length}`);
  browsers.push(app);
  const client = getFirestore(app);
  connectFirestoreEmulator(client, HOST, Number(PORT), { mockUserToken: { sub: uidOf(email), email, email_verified: true, ...claims } });
  return client;
}
/** A raw SDK listener on one doc, as an open tab attaches it: every server snapshot and the error, timed. */
function listen(client, path) {
  const rec = { snaps: [], error: null };
  rec.stop = onSnapshot(
    doc(client, path),
    { includeMetadataChanges: true },
    (s) => {
      if (!s.metadata.fromCache) rec.snaps.push({ exists: s.exists(), data: s.data(), at: Date.now() });
    },
    (e) => (rec.error = { code: e.code, at: Date.now() }),
  );
  return rec;
}
const head = async () => (await db.doc("terms/t1/runs/r1").get()).get("headVersionId");
/** The whole chain, in order (doc ids are the zero-padded seq), and its head. */
const chainEntries = async () => (await db.collection("audit_chain").orderBy("__name__").get()).docs.map((d) => ({ id: d.id, ...d.data() }));
const chainHead = async () => (await db.doc(HEAD_DOC).get()).data() ?? { seq: 0, hash: GENESIS_HASH };
const entriesAfter = async (seq) => (await chainEntries()).filter((e) => e.seq > seq);
const KEYS = parseChainKeys(process.env.AUDIT_HMAC_KEYS);

before(async () => {
  await fetch(`http://${EMULATOR}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
  const writes = [];
  fx.seedWorld({ seed: (path, data) => writes.push(db.doc(path).set(data)) });
  writes.push(db.doc(`access/${EDIE}`).set(fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Edie Advisor" })));
  writes.push(db.doc(`access/${MAMA}`).set(fx.advisorDoc(["MAM"], { access: "read", download: false })));
  await Promise.all(writes);
  for (const e of [EDIE, MAMA, fx.ERIN, fx.ED]) forgetNoAccess(e);
});

after(async () => {
  await Promise.all(browsers.map((app) => deleteApp(app)));
  await deleteAdminApp(adminApp);
});

test("concurrent staff retries save one clarification and one audit entry on real Firestore", async () => {
  const versionId = await head();
  const flag = { workspaceId: "ws1", termId: "t1", runId: "r1", versionId, course: "95-891" };
  await recordSchedulingReviewFlag(flag);
  const note = "Ask whether the extra section was canceled.";
  const request = {
    email: fx.ERIN, params: t1, path: "/api/terms/t1/check/clarifications",
    body: { runId: flag.runId, versionId, course: flag.course, action: "other", note },
  };
  const since = (await chainHead()).seq;
  const replies = await Promise.all([call(R.clarification, "POST", request), call(R.clarification, "POST", request)]);
  const expected = { course: flag.course, action: "other", note };
  for (const reply of replies) assert.deepEqual([reply.status, reply.json], [200, expected], reply.text);
  const rejected = await call(R.clarification, "POST", { ...request, body: { ...request.body, note: "Different answer" } });
  assert.equal(rejected.status, 409, rejected.text);
  const stored = await db.collection("terms/t1/scheduling_clarifications").get();
  assert.deepEqual(stored.docs.map((doc) => doc.get("note")), [note]);
  const entries = (await entriesAfter(since)).filter((entry) => entry.type === "schedule.clarification_saved");
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0].details, { reasonCode: "requirement_not_met", course: flag.course, action: "other" });
  assert.equal(await head(), versionId);
});

test("Erin and a BIDA advisor each see a change the other made; a MAM change doesn't wake the BIDA advisor", async () => {
  const seen = { erin: [], edie: [], mama: [] };
  const stops = [
    watchTermLive("t1", "all", (d, c) => seen.erin.push({ d, c, at: Date.now() }), () => assert.fail("Erin's listener failed"), as(fx.ERIN)),
    watchTermLive("t1", ["BIDA"], (d, c) => seen.edie.push({ d, c, at: Date.now() }), () => assert.fail("Edie's listener failed"), as(EDIE)),
    watchTermLive("t1", ["MAM"], (d, c) => seen.mama.push({ d, c, at: Date.now() }), () => assert.fail("the MAM listener failed"), as(MAMA)),
  ];
  await sleep(1_500); // the baselines (no counter yet: the empty counter)

  // 1. the advisor edits a BIDA student → Erin's tab hears it
  let t0 = Date.now();
  const e1 = await call(R.changes, "POST", { email: EDIE, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "afternoon job", baseVersionId: await head() } });
  assert.equal(e1.status, 201, e1.text);
  await waitFor(() => seen.erin.length === 1, "Erin hears the advisor's edit");
  const erinMs = seen.erin[0].at - t0;
  assert.equal(seen.erin[0].d.schedule, true);
  assert.equal(seen.erin[0].c.headVersionId, e1.json.versionId, "the counter names the new head (the tab loads exactly it)");

  // 2. Erin changes a BIDA student → the advisor's tab hears it (its own edit came first: the caller skips that one)
  await waitFor(() => seen.edie.length === 1, "Edie's own edit");
  t0 = Date.now();
  const lock = await call(R.versions, "POST", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { kind: "lock", baseVersionId: await head(), reason: "keep it", change: { student: "x00000001", course: "95-703" } } });
  assert.equal(lock.status, 201, lock.text);
  await waitFor(() => seen.edie.length === 2, "Edie hears Erin's edit");
  const edieMs = seen.edie[1].at - t0;

  // 3. Erin changes a MAM student → only the MAM advisor wakes
  const mamLock = await call(R.versions, "POST", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { kind: "lock", baseVersionId: await head(), reason: "keep it", change: { student: "x00000101", course: "93-801" } } });
  assert.equal(mamLock.status, 201, mamLock.text);
  await waitFor(() => seen.mama.length === 1, "the MAM advisor hears the MAM change");
  await sleep(2_000);
  assert.equal(seen.edie.length, 2, "the BIDA advisor did not wake for the MAM change");
  assert.equal(seen.mama.length, 1, "the MAM advisor never woke for the two BIDA changes");
  assert.equal(seen.erin.length, 3);
  console.log(`# live: advisor edit → Erin's listener ${erinMs} ms; Erin's edit → advisor's listener ${edieMs} ms (1.5 s coalescing included)`);
  stops.forEach((s) => s());
});

test("downgrade Can edit → Read only: the access listener fires and the edit route refuses at once; not signed out", async () => {
  let fired = 0;
  const stop = watchAccessRow(as(EDIE), EDIE, () => fired++);
  await sleep(1_000);
  const down = await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "permissions", email: EDIE, access: "read", download: true } });
  assert.equal(down.status, 200, down.text);
  await waitFor(() => fired === 1, "the access-row listener");
  const edit = await call(R.changes, "POST", { email: EDIE, params: t1, body: { student: "x00000004", course: "95-891", to: "95-891 A", reason: "needs python", baseVersionId: await head() } });
  assert.equal(edit.status, 403);
  assert.equal(edit.json.error, ADVISOR_READ_ONLY);
  const me = await call(R.me, "GET", { email: EDIE, path: "/api/me?lite=1" });
  assert.deepEqual([me.json.role, me.json.canEdit, me.json.canDownload], ["advisor", false, true], "still signed in, still an advisor");
  stop();
});

test("download off: the access listener fires and the workbook route answers the one sentence", async () => {
  assert.equal((await call(R.file, "GET", { email: EDIE, params: { termId: "t1", program: "BIDA" } })).status, 200);
  let fired = 0;
  const stop = watchAccessRow(as(EDIE), EDIE, () => fired++);
  await sleep(1_000);
  const off = await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "permissions", email: EDIE, access: "read", download: false } });
  assert.equal(off.status, 200, off.text);
  await waitFor(() => fired === 1, "the access-row listener");
  const file = await call(R.file, "GET", { email: EDIE, params: { termId: "t1", program: "BIDA" } });
  assert.equal(file.status, 403);
  assert.equal(file.json.error, DOWNLOAD_REFUSAL);
  stop();
});

test("removal still locks (4b regression): the listener fires and the old sign-in is refused", async () => {
  let fired = 0;
  const stop = watchAccessRow(as(EDIE), EDIE, () => fired++);
  await sleep(1_000);
  const rm = await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "remove", email: EDIE } });
  assert.equal(rm.status, 200, rm.text);
  await waitFor(() => fired === 1, "the access-row listener");
  const me = await call(R.me, "GET", { email: EDIE, path: "/api/me?lite=1" });
  assert.equal(me.status, 401, "sessions revoked");
  stop();
});

// ---------- round 6 §3.3 / §9.25: the chain head under contention ----------
/** One append in its own transaction, exactly as appendAuditNow runs it (db.runTransaction over appendAudit), timed,
 *  with the attempts the Admin SDK made (it re-runs a transaction aborted by contention: 5 attempts by default). */
async function appendTimed(actor, event) {
  let attempts = 0;
  const t = performance.now();
  try {
    await db.runTransaction(async (tx) => {
      attempts += 1;
      await appendAudit(tx, actor, event, { db });
    });
    return { ok: true, ms: performance.now() - t, attempts };
  } catch (err) {
    return { ok: false, ms: performance.now() - t, attempts, code: err?.code };
  }
}

test("chain head contention (§3.3, §9.25): 20 appends at once commit with contiguous seq, one head, no fork, and a chain verifyChain reports whole; latency measured against one at a time and five at once", async () => {
  const actor = { email: "burst@school.edu", uid: "uid-burst@school.edu", role: "admin", kind: "user" };
  const download = (phase, n) => ({ type: "data.export", target: { termId: "t1", file: `${phase}-${n}.xlsx` }, details: { phase, n } });
  const start = (await chainHead()).seq;
  assert.ok(start > 0, "the requests above already wrote entries (edits, access changes, revocations)");
  const sequential = [];
  for (let n = 0; n < 20; n++) sequential.push(await appendTimed(actor, download("sequential", n)));
  const five = await Promise.all(Array.from({ length: 5 }, (_, n) => appendTimed(actor, download("five", n))));
  const t0 = performance.now();
  const burst = await Promise.all(Array.from({ length: 20 }, (_, n) => appendTimed(actor, download("burst", n))));
  const burstMs = performance.now() - t0;

  const phases = { sequential, five, burst };
  for (const [phase, runs] of Object.entries(phases)) {
    for (const r of runs) assert.ok(r.ok || r.code === 10, `${phase}: an append commits, or is refused ABORTED once the retries run out (fail closed), nothing else (${r.code})`);
  }
  const entries = await chainEntries();
  const mine = entries.filter((e) => e.seq > start);
  const committed = Object.values(phases).flat().filter((r) => r.ok).length;
  assert.equal(mine.length, committed, "exactly one entry per committed append, and none for a refused one");
  mine.forEach((e, i) => {
    assert.equal(e.seq, start + 1 + i, "seq contiguous");
    assert.equal(e.id, seqId(e.seq), "doc id = the zero-padded seq");
  });
  for (const [phase, runs] of Object.entries(phases)) {
    const want = runs.map((r, n) => (r.ok ? n : -1)).filter((n) => n >= 0);
    const got = mine.filter((e) => e.details.phase === phase).map((e) => e.details.n).sort((a, b) => a - b);
    assert.deepEqual(got, want, `${phase}: each committed append landed exactly once`);
  }
  // no fork: every entry links to the one before it, so no two entries share a predecessor
  assert.equal(entries[0].prevHash, GENESIS_HASH);
  for (let i = 1; i < entries.length; i++) assert.equal(entries[i].prevHash, entries[i - 1].hash, `entry ${entries[i].seq} links to ${entries[i - 1].seq}`);
  assert.equal(new Set(entries.map((e) => e.prevHash)).size, entries.length, "no two entries share a predecessor");
  // one head, naming the last entry
  assert.deepEqual((await db.collection("system").listDocuments()).map((d) => d.id).filter((id) => id.startsWith("audit_head")), ["audit_head"]);
  const h = await chainHead();
  assert.equal(h.seq, entries.at(-1).seq);
  assert.equal(h.hash, entries.at(-1).hash);
  const v = await verifyChain(db, KEYS, { checkpoint: null });
  assert.equal(v.ok, true, JSON.stringify(v.problems));
  assert.equal(v.verifiedThrough, h.seq);
  assert.ok(burst.some((r) => r.ok), "the burst commits");

  const stat = (runs) => {
    const ms = runs.filter((r) => r.ok).map((r) => Math.round(r.ms));
    return `p50 ${pct(ms, 50)} ms / p95 ${pct(ms, 95)} ms (max ${Math.max(...ms)} ms), ${runs.reduce((s, r) => s + r.attempts, 0)} attempts for ${runs.length}, ${runs.filter((r) => !r.ok).length} aborted`;
  };
  console.log(
    `# measured: chain appends on the emulator — one at a time: ${stat(sequential)}; five at once: ${stat(five)}; twenty at once: ${stat(burst)}, the whole burst ${Math.round(burstMs)} ms; the chain is ${h.seq} entries, whole (verifyChain: ${v.reads} reads)`,
  );
});

// ---------- round 6 §9.22: console tampering, found by the integrity check ----------
async function saveChain() {
  const entries = (await db.collection("audit_chain").get()).docs.map((d) => [d.id, d.data()]);
  // security T1.9: the owner's integrity alert too, so one tamper's open alert doesn't make the next [Check now] walk
  // from the first entry (an open alert forces that) and see what an ordinary press from the checkpoint wouldn't
  return { entries, head: (await db.doc(HEAD_DOC).get()).data(), verify: (await db.doc(VERIFY_DOC).get()).data() ?? null, alert: (await db.doc(ALERT_DOC).get()).data() ?? null };
}
async function restoreChain(saved) {
  const keep = new Set(saved.entries.map(([id]) => id));
  const batch = db.batch();
  for (const d of (await db.collection("audit_chain").get()).docs) if (!keep.has(d.id)) batch.delete(d.ref);
  for (const [id, data] of saved.entries) batch.set(db.collection("audit_chain").doc(id), data);
  batch.set(db.doc(HEAD_DOC), saved.head);
  if (saved.verify) batch.set(db.doc(VERIFY_DOC), saved.verify);
  else batch.delete(db.doc(VERIFY_DOC));
  if (saved.alert) batch.set(db.doc(ALERT_DOC), saved.alert);
  else batch.delete(db.doc(ALERT_DOC));
  await batch.commit();
}
/** Rewrite every entry from `seq` on (with `edit` applied to the first), re-linked and re-signed with `key`, and the
 *  head: what someone with console access does to hide an edit. */
async function rewriteFrom(seq, key, edit) {
  const entries = await chainEntries();
  let prevHash = entries.find((e) => e.seq === seq - 1)?.hash ?? GENESIS_HASH;
  const batch = db.batch();
  for (const { id, ...entry } of entries.filter((e) => e.seq >= seq)) {
    const next = { ...(entry.seq === seq ? edit(entry) : entry), prevHash };
    delete next.hash;
    const hash = entryHash(next, key);
    batch.set(db.collection("audit_chain").doc(id), { ...next, hash });
    prevHash = hash;
  }
  batch.set(db.doc(HEAD_DOC), { ...(await chainHead()), hash: prevHash });
  await batch.commit();
}

test("§9.22: an edited entry, a deleted one, a removed newest entry and a tail rewritten without the key are found at the right entry; a rewrite WITH the key, or a tail cut together with the head, is found only against an earlier checkpoint; [Check now] answers plain sentences, never entry contents", async () => {
  const { problemSentence } = await import("../src/lib/audit-chain.ts");
  const checkNow = () => call(R.verify, "POST", { email: OWNER, body: {} });
  const fullWalk = () => verifyChain(db, KEYS, { checkpoint: null }); // what scripts/audit-export.mjs walks: everything
  const kinds = (problems) => problems.map((p) => `${p.kind}@${p.seq}`);
  const first = await checkNow();
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.ok, true, first.text);
  const C = (await db.doc(VERIFY_DOC).get()).get("seq"); // [Check now]'s checkpoint: the next check resumes after it
  assert.equal(C, first.json.verifiedThrough);
  const actor = { email: "tamper@school.edu", uid: "uid-tamper@school.edu", role: "admin", kind: "user" };
  for (let n = 0; n < 4; n++) assert.ok((await appendTimed(actor, { type: "data.export", target: { file: `after-checkpoint-${n}.xlsx` }, details: { n } })).ok);
  const saved = await saveChain();
  const N = (await chainHead()).seq;
  const after = C + 2; // an entry the next [Check now] walks
  const behind = 2; // an entry the checkpoint already covers
  assert.ok(N > after && C > behind);
  const MARK = "EDITED-IN-THE-CONSOLE";
  const WRONG_KEY = Buffer.from("cd".repeat(32), "hex");
  const edit = (e) => ({ ...e, target: { ...e.target, file: MARK } });
  const seen = [];
  const run = async (what, tamper, expectFull, expectCheck) => {
    try {
      await tamper();
      const full = await fullWalk();
      const check = await checkNow();
      assert.equal(check.status, 200, check.text);
      assert.deepEqual(kinds(full.problems), expectFull, `${what}: the full walk`);
      assert.deepEqual(kinds(check.json.problems), expectCheck, `${what}: [Check now] from the checkpoint`);
      assert.equal(check.json.ok, expectCheck.length === 0, what);
      for (const p of check.json.problems) assert.equal(p.text, problemSentence(p), `${what}: a plain sentence`);
      for (const secret of [MARK, "tamper@school.edu", "burst@school.edu", "after-checkpoint", "prevHash"]) {
        assert.ok(!check.text.includes(secret), `${what}: the answer holds no entry contents (${secret})`);
      }
      seen.push(`${what}: full walk [${kinds(full.problems)}], [Check now] [${kinds(check.json.problems)}]`);
    } finally {
      await restoreChain(saved);
    }
  };
  const range = (from, to, kind) => Array.from({ length: to - from + 1 }, (_, i) => `${kind}@${from + i}`);

  await run("an entry after the checkpoint edited", () => db.doc(`audit_chain/${seqId(after)}`).update({ "target.file": MARK }), [`hash@${after}`], [`hash@${after}`]);
  // [Check now] resumes after its checkpoint: an edit behind it needs the full walk (the export script)
  await run("an entry behind the checkpoint edited", () => db.doc(`audit_chain/${seqId(behind)}`).update({ "target.file": MARK }), [`hash@${behind}`], []);
  await run("an entry deleted", () => db.doc(`audit_chain/${seqId(after)}`).delete(), [`gap@${after + 1}`], [`gap@${after + 1}`]);
  await run("the newest entry deleted, the head left as it was", () => db.doc(`audit_chain/${seqId(N)}`).delete(), [`head@${N}`], [`head@${N}`]);
  await run(
    "the newest entry deleted and the head moved back with it",
    async () => {
      const prev = (await db.doc(`audit_chain/${seqId(N - 1)}`).get()).data();
      await db.doc(`audit_chain/${seqId(N)}`).delete();
      await db.doc(HEAD_DOC).set({ ...saved.head, seq: N - 1, hash: prev.hash });
    },
    [],
    [],
  );
  await run(
    "the tail cut back behind the checkpoint, the head moved with it",
    async () => {
      const prev = (await db.doc(`audit_chain/${seqId(C - 1)}`).get()).data();
      for (let s = C; s <= N; s++) await db.doc(`audit_chain/${seqId(s)}`).delete();
      await db.doc(HEAD_DOC).set({ ...saved.head, seq: C - 1, hash: prev.hash });
    },
    [],
    [`head@${C - 1}`],
  );
  await run("the tail rewritten without the key", () => rewriteFrom(after, WRONG_KEY, edit), range(after, N, "hash"), range(after, N, "hash"));
  // §3.8, the honest limit: Firestore access AND the HMAC key rewrite the tail undetectably...
  await run("the tail rewritten WITH the key from an entry after the checkpoint", () => rewriteFrom(after, KEYS.signing.key, edit), [], []);
  // ...unless the rewrite reaches behind an earlier checkpoint
  await run("the tail rewritten WITH the key from an entry behind the checkpoint", () => rewriteFrom(behind, KEYS.signing.key, edit), [], [`link@${C + 1}`]);

  const whole = await fullWalk();
  assert.equal(whole.ok, true, "restored");
  console.log(`# §9.22 on the emulator (checkpoint #${C}, head #${N}): ${seen.join("; ")}`);
});

// ---------- round 6 §9.13: a Google account deleted and re-created with the same address ----------
test("§9.13 on the emulator: the owner's address from a re-created Google account is not the owner (/api/me owner_mismatch, owner.identity_mismatch with the new uid, owner-only routes refuse, the rules refuse its reads); a re-created staff account keeps its row and the chain shows its new uid", async () => {
  const start = (await chainHead()).seq;
  recreated.add(OWNER);
  forgetNoAccess(OWNER);
  try {
    const me = await call(R.me, "GET", { token: signIn(OWNER), path: "/api/me" });
    assert.equal(me.status, 200, me.text);
    assert.deepEqual([me.json.role, me.json.owner, me.json.accessCode], [null, false, "owner_mismatch"]);
    const verify = await call(R.verify, "POST", { token: signIn(OWNER), body: {} });
    assert.equal(verify.status, 403, verify.text);
    assert.equal(verify.json.error, O.IDENTITY_MISMATCH);
    const mismatch = (await entriesAfter(start)).filter((e) => e.type === "owner.identity_mismatch");
    assert.equal(mismatch.length, 1, "logged once, by the sign-in");
    assert.equal(mismatch[0].actor.uid, `uid2-${OWNER}`, "the chain shows the new uid");
    assert.equal(mismatch[0].target.email, OWNER);
    assert.equal((await db.doc("system/owner").get()).get("uid"), `uid-${OWNER}`, "the owner record is untouched");
    const browser = as(OWNER); // the new uid
    await denied(getDoc(doc(browser, "system", "owner")), "the re-created account → system/owner");
    await denied(getDoc(doc(browser, "term_live", "t1")), "the re-created account → term_live");

    recreated.add(fx.ERIN);
    forgetNoAccess(fx.ERIN);
    const erin = await call(R.me, "GET", { token: signIn(fx.ERIN), path: "/api/me" });
    assert.equal(erin.json.role, "admin", "a staff row is keyed by the address (documented)");
    const erinSignIn = (await entriesAfter(start)).filter((e) => e.type === "auth.sign_in" && e.actor.email === fx.ERIN).at(-1);
    assert.equal(erinSignIn.actor.uid, `uid2-${fx.ERIN}`, "the chain shows the new uid");
    assert.equal((await getDoc(doc(as(fx.ERIN), "term_live", "t1"))).exists(), true, "and the rules follow the address too");
  } finally {
    recreated.delete(OWNER);
    recreated.delete(fx.ERIN);
    forgetNoAccess(OWNER);
    forgetNoAccess(fx.ERIN);
  }
  const back = await call(R.me, "GET", { token: signIn(OWNER), path: "/api/me?lite=1" });
  assert.equal(back.json.owner, true, "the real account is still the owner");
});

// ---------- round 6 §2.3 / §2.4: the lazy completion, end to end on the emulator ----------
const staffRow = (role) => ({ role, name: "Rae", download: true, addedBy: OWNER, addedAt: fx.past(30), updatedBy: OWNER, updatedAt: fx.past(30) });
/** OWNER owns the app (gen 2, nothing pending) and a workspace wsO with a term tO; RECIP is an admin in ws1. The
 *  per-instance memos are cleared (a server instance that never read system/owner). */
async function resetOwnership() {
  O.forgetPending();
  forgetWorkspaces();
  for (const e of [OWNER, RECIP]) forgetNoAccess(e);
  const t2 = (await db.doc("terms/t2").get()).data();
  const batch = db.batch();
  batch.set(db.doc("system/owner"), fx.ownerDoc(OWNER, { gen: 2 }));
  batch.delete(db.doc(O.TRANSFER_DOC));
  batch.set(db.doc(`access/${RECIP}`), staffRow("admin"));
  batch.set(db.doc(`workspaces/ws1/members/${RECIP}`), { role: "admin", invitedBy: fx.ERIN, createdAt: fx.past(30) });
  batch.set(db.doc(`users/${RECIP}`), { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(30), updatedAt: fx.past(30) });
  batch.set(db.doc("workspaces/wsO"), { name: "owner's workspace", ownerEmail: OWNER, createdAt: fx.past(90), createdBy: OWNER });
  batch.set(db.doc(`workspaces/wsO/members/${OWNER}`), { role: "owner", invitedBy: OWNER, createdAt: fx.past(90) });
  batch.delete(db.doc(`workspaces/wsO/members/${RECIP}`));
  batch.set(db.doc(`users/${OWNER}`), { personalWorkspaceId: "wsO", workspaceIds: ["wsO"], createdAt: fx.past(90), updatedAt: fx.past(90) });
  batch.set(db.doc("terms/tO"), { ...t2, name: "Owner Fall 2027", workspaceId: "wsO" });
  await batch.commit();
}
/** A pending transfer OWNER → RECIP that takes effect at `effectiveAtMs` (server time), as initiate writes it. */
async function seedTransfer(effectiveAtMs, id) {
  await resetOwnership();
  const to = { email: RECIP, uid: uidOf(RECIP) };
  const eff = Timestamp.fromMillis(effectiveAtMs);
  const batch = db.batch();
  batch.set(db.doc("system/owner"), fx.ownerDoc(OWNER, { gen: 2, transferId: id, pendingEffectiveAt: eff, pendingTo: to }));
  batch.set(db.doc(O.TRANSFER_DOC), { id, status: "pending", from: { email: OWNER, uid: uidOf(OWNER) }, to, ownerGen: 2, alsoRemove: [], initiatedAt: Timestamp.fromMillis(effectiveAtMs - WINDOW), effectiveAt: eff, completedAt: null, cancelledAt: null, cancelledBy: null });
  await batch.commit();
}
const ownerRecord = async () => (await db.doc("system/owner").get()).data();
const transferRecord = async () => (await db.doc(O.TRANSFER_DOC).get()).data();

test("initiate on the emulator, then the server clock passes the 48 h mark: still pending at 47:59, and the recipient's next request completes it with since = effectiveAt (the 'now' hook moves only the server's clock)", async () => {
  await resetOwnership();
  const start = (await chainHead()).seq;
  try {
    const init = await call(R.transfer, "POST", { token: signIn(OWNER), body: { action: "initiate", toEmail: RECIP, toEmailConfirm: RECIP } });
    assert.equal(init.status, 201, init.text);
    const t = await transferRecord();
    assert.equal(t.status, "pending");
    assert.equal(t.effectiveAt.toMillis() - t.initiatedAt.toMillis(), WINDOW, "exactly 48 h");
    assert.equal((await ownerRecord()).pendingEffectiveAt.toMillis(), t.effectiveAt.toMillis());

    clockOffsetMs = WINDOW - 60_000; // 47 h 59 min later
    const early = await call(R.me, "GET", { token: signIn(RECIP), path: "/api/me?lite=1" });
    assert.deepEqual([early.json.role, early.json.owner, early.json.ownerTransfer?.effectiveAt], ["admin", false, iso(t.effectiveAt.toMillis())]);
    assert.equal((await transferRecord()).status, "pending");

    clockOffsetMs = WINDOW + 60_000; // a minute past the mark
    const me = await call(R.me, "GET", { token: signIn(RECIP), path: "/api/me" });
    assert.equal(me.status, 200, me.text);
    assert.deepEqual([me.json.role, me.json.owner, me.json.ownerTransfer], ["superadmin", true, null]);
    const done = await transferRecord();
    assert.equal(done.status, "completed");
    const owner = await ownerRecord();
    assert.deepEqual([owner.email, owner.uid, owner.googleSub, owner.gen], [RECIP, uidOf(RECIP), subOf(RECIP), 4]);
    assert.equal(owner.since.toMillis(), t.effectiveAt.toMillis(), "since = effectiveAt, not the time the completion ran");
    const completed = (await entriesAfter(start)).find((e) => e.type === "owner.transfer_completed");
    assert.ok(completed.details.lagMs >= 59_000 && completed.details.lagMs < 120_000, `lagMs ${completed.details.lagMs}`);
    assert.equal(completed.details.trigger, RECIP);
    assert.equal((await verifyChain(db, KEYS, { checkpoint: null })).ok, true);
  } finally {
    clockOffsetMs = 0;
    await resetOwnership();
  }
});

test("lazy completion on the emulator (§2.3, §2.4, §9.10d, §9.11, §9.12): a due transfer and the recipient's sign-in on a server instance that never read the owner doc → it completes; the old owner's owner-doc listener errors at once; the new owner's /api/me says owner; the old token is refused; a fresh sign-in is told where ownership went; the old owner's still-valid browser token reads nothing", async () => {
  const eff = serverClock() - 60_000; // the mark passed a minute ago and nobody was here
  await seedTransfer(eff, "b".repeat(32));
  const start = (await chainHead()).seq;
  try {
    // the old owner's open tab: its session, its owner-doc and counter listeners; the recipient's tab: its row listener
    const oldSession = signIn(OWNER);
    const oldTab = as(OWNER);
    const ownerL = listen(oldTab, "system/owner");
    const liveL = listen(oldTab, "term_live/t1");
    const rowL = listen(as(RECIP), `access/${RECIP}`);
    await waitFor(() => ownerL.snaps.length === 1 && liveL.snaps.length === 1 && rowL.snaps.length === 1, "the tabs' first answers");

    // the recipient signs in (full /api/me); this instance hasn't read system/owner since it started (R6-20)
    let completedOn = 0;
    let completingAt = 0;
    let me = null;
    for (let n = 1; n <= 2 && completedOn === 0; n++) {
      completingAt = Date.now();
      me = await call(R.me, "GET", { token: signIn(RECIP), path: "/api/me" });
      assert.equal(me.status, 200, me.text);
      if (me.json.owner) completedOn = n;
      else {
        // the request read the owner doc only after its own access check: it shows the banner, and the instance now
        // knows; its next request completes the transfer
        assert.equal(me.json.role, "admin");
        assert.equal(me.json.ownerTransfer?.effectiveAt, iso(eff));
        assert.equal((await transferRecord()).status, "pending");
      }
    }
    assert.ok(completedOn > 0, "the recipient's sign-in completed the transfer");
    assert.deepEqual([me.json.role, me.json.owner, me.json.ownerTransfer], ["superadmin", true, null]);

    // the old owner's tab: the error callback (the contract for the watcher: on error → lite check)
    await waitFor(() => ownerL.error, "the old owner's owner-doc listener error", 5_000);
    assert.equal(ownerL.error.code, "permission-denied");
    const listenerMs = ownerL.error.at - completingAt;
    // the recipient's row went with the completion: their row listener hears it (their tab's lite check says owner)
    await waitFor(() => rowL.snaps.at(-1)?.exists === false, "the recipient's row listener");
    assert.equal(rowL.error, null);

    // the records
    const owner = await ownerRecord();
    assert.deepEqual([owner.email, owner.uid, owner.gen, owner.previous], [RECIP, uidOf(RECIP), 3, { email: OWNER, uid: uidOf(OWNER) }]);
    assert.equal(owner.since.toMillis(), eff);
    assert.equal(owner.pendingEffectiveAt, null);
    const done = await transferRecord();
    assert.equal(done.status, "completed");
    assert.ok(done.completedAt.toMillis() >= eff + 60_000);
    assert.equal((await db.doc(`access/${RECIP}`).get()).exists, false, "the new owner needs no row");
    assert.equal((await db.doc("workspaces/wsO").get()).get("ownerEmail"), RECIP, "the old owner's workspace has the new owner");
    assert.equal((await db.doc(`workspaces/wsO/members/${RECIP}`).get()).get("role"), "owner");
    assert.equal((await db.doc(`workspaces/wsO/members/${OWNER}`).get()).exists, false);
    assert.deepEqual((await db.doc(`users/${OWNER}`).get()).get("workspaceIds"), []);
    const terms = await call(R.terms, "GET", { token: signIn(RECIP) });
    assert.ok(terms.json.terms.some((t) => t.id === "tO"), "the new owner reads the old owner's term");
    const entries = await entriesAfter(start);
    const completed = entries.find((e) => e.type === "owner.transfer_completed");
    assert.equal(completed.details.effectiveAt, iso(eff));
    assert.ok(completed.details.lagMs >= 60_000, `lagMs ${completed.details.lagMs}`);
    assert.equal(completed.details.trigger, RECIP);
    assert.ok(entries.some((e) => e.type === "access.removed" && e.target.email === RECIP && e.details.via === "ownership_transfer"));
    const revoke = entries.find((e) => e.type === "auth.sessions_revoked" && e.target.email === OWNER);
    assert.equal(revoke.details.result, "revoked");
    assert.equal((await verifyChain(db, KEYS, { checkpoint: null })).ok, true);

    // §9.11: the old ID token is refused at once (checkRevoked); a fresh sign-in is told where ownership went
    assert.equal((await call(R.me, "GET", { token: oldSession, path: "/api/me?lite=1" })).status, 401);
    assert.equal((await call(R.verify, "POST", { token: oldSession, body: {} })).status, 401);
    const fresh = await call(R.me, "GET", { token: signIn(OWNER), path: "/api/me" });
    assert.deepEqual([fresh.json.role, fresh.json.owner, fresh.json.accessCode], [null, false, "ownership_transferred"]);
    assert.deepEqual(fresh.json.ownershipMovedTo, { email: RECIP, effectiveAt: iso(eff) });
    const action = await call(R.verify, "POST", { token: signIn(OWNER), body: {} });
    assert.equal(action.status, 403);
    assert.equal(action.json.code, "ownership_transferred");

    // §9.12: the old owner's browser token is still valid to Firestore (≤ 1 h), and reads nothing
    const oldBrowser = as(OWNER);
    await denied(getDoc(doc(oldBrowser, "system", "owner")), "old owner → system/owner");
    await denied(getDoc(doc(oldBrowser, "term_live", "t1")), "old owner → term_live");
    await denied(getDoc(doc(oldBrowser, "access", RECIP)), "old owner → the recipient's row");
    assert.equal((await getDoc(doc(oldBrowser, "access", OWNER))).exists(), false, "old owner: no row of their own");
    // its open counter listener is refused at the next change
    await db.doc("term_live/t1").set({ at: Timestamp.now() }, { merge: true });
    await waitFor(() => liveL.error, "the old owner's counter listener");
    assert.equal(liveL.error.code, "permission-denied");
    // the new owner's browser reads the owner record and the counter (no row needed)
    const newBrowser = as(RECIP);
    assert.equal((await getDoc(doc(newBrowser, "system", "owner"))).get("email"), RECIP);
    assert.equal((await getDoc(doc(newBrowser, "term_live", "t1"))).exists(), true);
    // what the completing /api/me listed (the per-instance workspace memo may still hold the list from before)
    const shown = me.json.workspaces.map((w) => w.id);
    forgetWorkspaces(RECIP);
    const relisted = (await call(R.me, "GET", { token: signIn(RECIP), path: "/api/me" })).json.workspaces.map((w) => w.id);
    assert.ok(relisted.includes("wsO"), "the new owner's workspace list has the old owner's workspace");
    console.log(
      `# measured: lazy completion on the emulator — the recipient's sign-in completed it on call ${completedOn} of a cold instance; the completing request → the old owner's listener error ${listenerMs} ms; workspaces in the completing /api/me [${shown}], after the memo [${relisted}]`,
    );
    for (const l of [ownerL, liveL, rowL]) l.stop();
  } finally {
    await resetOwnership();
  }
});

test("§9.10 on the emulator: the old owner's open tab at the 48 h mark with no other traffic — the tab's one-shot timer (effectiveAt + 1 s) sends its lite check, an owner-only action or a late cancel; each completes the transfer, is refused, and the owner-doc listener errors (median of 3)", async () => {
  const runs = [];
  try {
    for (const [i, trigger] of ["lite check", "owner-only action", "cancel"].entries()) {
      const id = String(i + 1).repeat(32);
      const eff = serverClock() + 1_500;
      await seedTransfer(eff, id);
      const session = signIn(OWNER);
      const ownerL = listen(as(OWNER), "system/owner");
      await waitFor(() => ownerL.snaps.length === 1, "the tab's owner-doc listener");
      const pre = await call(R.me, "GET", { token: session, path: "/api/me?lite=1" });
      assert.deepEqual([pre.json.owner, pre.json.ownerTransfer?.effectiveAt], [true, iso(eff)], "before the mark: the owner, with the countdown");
      await sleep(Math.max(0, eff + 1_000 - Date.now())); // the tab's timer
      const fired = Date.now();
      const res =
        trigger === "lite check"
          ? await call(R.me, "GET", { token: session, path: "/api/me?lite=1" })
          : trigger === "owner-only action"
            ? await call(R.verify, "POST", { token: session, body: {} })
            : await call(R.transfer, "POST", { token: session, body: { action: "cancel", id } });
      const answeredMs = Date.now() - fired;
      if (trigger === "lite check") assert.deepEqual([res.status, res.json.role, res.json.owner, res.json.accessCode], [200, null, false, "ownership_transferred"]);
      else if (trigger === "owner-only action") assert.deepEqual([res.status, res.json.code], [403, "ownership_transferred"]);
      else assert.deepEqual([res.status, res.json.error], [409, O.tooLateMessage(eff)]);
      await waitFor(() => ownerL.error, "the owner-doc listener's error", 5_000);
      assert.equal(ownerL.error.code, "permission-denied");
      assert.equal((await transferRecord()).status, "completed");
      assert.equal((await ownerRecord()).email, RECIP);
      assert.equal((await ownerRecord()).since.toMillis(), eff);
      assert.equal((await call(R.me, "GET", { token: session, path: "/api/me?lite=1" })).status, 401, "the tab's next request: signed out everywhere");
      runs.push({ trigger, lockMs: ownerL.error.at - eff, errorAfterTimerMs: ownerL.error.at - fired, answeredMs });
      ownerL.stop();
    }
  } finally {
    await resetOwnership();
  }
  const locks = runs.map((r) => r.lockMs);
  console.log(
    `# measured: the old owner's open tab at the mark (timer at effectiveAt + 1 s): effectiveAt → owner-doc listener error ${locks.join(", ")} ms, median ${median(locks)} ms; timer → error ${runs.map((r) => r.errorAfterTimerMs).join(", ")} ms; timer → answer ${runs.map((r) => `${r.trigger} ${r.answeredMs} ms`).join(", ")}`,
  );
  assert.ok(median(locks) < 3_000, `the tab locks about a second after the mark (median ${median(locks)} ms)`);
});

test("§9.10c on the emulator: the recipient's row deleted in the console during the window → at the mark the completion re-checks and cancels (system:recipient_ineligible); the old owner stays the owner, and the owner-doc listener gets a new snapshot, not an error", async () => {
  const eff = serverClock() + 1_000;
  await seedTransfer(eff, "c".repeat(32));
  const start = (await chainHead()).seq;
  try {
    const ownerL = listen(as(OWNER), "system/owner");
    await waitFor(() => ownerL.snaps.length === 1, "the owner-doc listener");
    await db.doc(`access/${RECIP}`).delete(); // a console edit: the app itself refuses this during the window
    await sleep(Math.max(0, eff + 200 - Date.now()));
    const me = await call(R.me, "GET", { token: signIn(OWNER), path: "/api/me?lite=1" });
    assert.deepEqual([me.json.role, me.json.owner, me.json.ownerTransfer], ["superadmin", true, null], me.text);
    const t = await transferRecord();
    assert.deepEqual([t.status, t.cancelledBy], ["cancelled", "system:recipient_ineligible"]);
    const owner = await ownerRecord();
    assert.deepEqual([owner.email, owner.uid, owner.pendingEffectiveAt, owner.gen], [OWNER, uidOf(OWNER), null, 3]);
    await waitFor(() => ownerL.snaps.length === 2, "the owner-doc listener's snapshot of the cleared transfer");
    assert.equal(ownerL.error, null, "still the owner: no error");
    assert.equal(ownerL.snaps[1].data.pendingTo, null);
    const cancelled = (await entriesAfter(start)).find((e) => e.type === "owner.transfer_cancelled");
    assert.equal(cancelled.details.by, "system:recipient_ineligible");
    assert.equal(cancelled.actor.kind, "system");
    ownerL.stop();
  } finally {
    await resetOwnership();
  }
});

// ---------- round 6.1 fix 1 (QA 1.11c): initiate and remove at the same moment, on the real emulator ----------
test("round 6.1 fix 1 on the emulator: 'transfer ownership to R' and 'remove R' at the same moment, 15 runs — every run ends in exactly one outcome (the transfer pending with the row kept and remove 409, or the row gone with nothing pending and initiate 400 / 409), never both, no transfer_initiated entry next to a removed row, and the chain verifies", async () => {
  const RUNS = 15;
  const counts = { transfer: 0, removed: 0 };
  const problems = [];
  const jitter = () => sleep(Math.floor(Math.random() * 6)); // 0–5 ms before each request (timing only; the emulator's own latency varies the commits)
  try {
    for (let n = 1; n <= RUNS; n++) {
      await resetOwnership();
      const start = (await chainHead()).seq;
      const [init, rm] = await Promise.all([
        jitter().then(() => call(R.transfer, "POST", { token: signIn(OWNER), body: { action: "initiate", toEmail: RECIP, toEmailConfirm: RECIP } })),
        jitter().then(() => call(R.access, "POST", { token: signIn(OWNER), body: { action: "remove", email: RECIP } })), // the owner's other tab
      ]);
      const t = await transferRecord();
      const owner = await ownerRecord();
      const row = (await db.doc(`access/${RECIP}`).get()).exists;
      const pending = t?.status === "pending";
      const entries = await entriesAfter(start);
      const initiated = entries.filter((e) => e.type === "owner.transfer_initiated").length;
      const removed = entries.filter((e) => e.type === "access.removed" && e.target?.email === RECIP).length;
      const wrong = [];
      if (pending) {
        counts.transfer += 1;
        if (!row) wrong.push("a pending transfer to a deleted row");
        if (owner.pendingTo?.email !== RECIP) wrong.push("the owner record doesn't name the recipient");
        if (init.status !== 201) wrong.push(`initiate ${init.status} ${init.text}`);
        if (rm.status !== 409 || rm.json?.error !== O.pendingRecipientMessage(RECIP)) wrong.push(`remove ${rm.status} ${rm.text}`);
        if (initiated !== 1 || removed !== 0) wrong.push(`chain: ${initiated} transfer_initiated, ${removed} access.removed`);
      } else {
        counts.removed += 1;
        if (row) wrong.push("neither won: the row is still there and nothing is pending");
        if (owner.pendingTo) wrong.push("nothing pending, but the owner record names a recipient");
        if (rm.status !== 200) wrong.push(`remove ${rm.status} ${rm.text}`);
        if (!(init.status === 400 && init.json?.error === O.NOT_ELIGIBLE_ROLE) && init.status !== 409) wrong.push(`initiate ${init.status} ${init.text}`);
        if (initiated !== 0 || removed !== 1) wrong.push(`chain: ${initiated} transfer_initiated next to a removed row, ${removed} access.removed`);
      }
      const v = await verifyChain(db, KEYS, { checkpoint: null });
      if (!v.ok) wrong.push(`the chain: ${JSON.stringify(v.problems)}`);
      if (wrong.length) problems.push(`run ${n} (${pending ? "transfer" : "removed"}): ${wrong.join("; ")}`);
    }
  } finally {
    await resetOwnership();
  }
  console.log(`# measured: initiate vs remove on the emulator, ${RUNS} runs — the transfer won ${counts.transfer}, the remove won ${counts.removed}, inconsistent ${problems.length}`);
  assert.deepEqual(problems, [], `\n${problems.join("\n")}`);
  assert.equal(counts.transfer + counts.removed, RUNS);
});

test("review of PR 170 on the emulator: two sync requests whose questions add up to more than one document holds; the second is refused in plain words and the stored document stays whole; at exactly the most the emulator stores it, and a term copied from it too; the server's size is the emulator's own, to the byte", async () => {
  const F = await import("../src/lib/sheet-size-fixture.mjs");
  const Q = await import("../src/lib/sheet-questions.ts");
  const { FIRESTORE_DOC_LIMIT, firestoreDocSize } = await import("../src/lib/firestore-size.ts");
  const choices = await route("terms/[termId]/choices");
  const SHEET = "terms/t2/choices/sheet";
  const PROBE = "terms/t2/choices/size_probe";
  const post = (body) => call(choices, "POST", { email: fx.ERIN, params: { termId: "t2" }, body });
  const answersNow = async () => (await db.collection("terms/t2/sheet_answers").get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const tail = " The questions saved before stay as they are. Fix the Master sheet or the Curriculum map so fewer questions come up, then convert again.";
  let copiedId = null;
  try {
    // 1. the Convert's cell questions, and one answer
    const cells = Array.from({ length: 300 }, (_, i) => F.cellQuestion(i + 1));
    const first = await post({ action: "sync_sheet", questions: cells, kinds: ["unreadable", "disagree"] });
    assert.equal(first.status, 200, first.text.slice(0, 300));
    const answered = await post({ action: "set_sheet", answers: [{ questionId: cells[0].id, answer: "exempt" }] });
    assert.equal(answered.status, 200, answered.text.slice(0, 300));
    const room = Q.MAX_SHEET_BYTES - Q.sheetBytes(Q.cleanSheetQuestions(cells));
    const before = (await db.doc(SHEET).get()).data();
    const answers = await answersNow();
    const head0 = await chainHead();

    // 2. the check's map questions in a request under the 1 MB cap, adding up to well over the 1 MiB document. Before
    // the fix the write failed with the emulator's INVALID_ARGUMENT ("maximum entity size is 1048576 bytes") and the
    // page saw a 500; then one byte more than the room left
    for (const extra of [40_000, 1]) {
      const sent = F.mapQuestionsOfBytes(room + extra);
      assert.ok(JSON.stringify({ action: "sync_sheet", questions: sent, kinds: ["map"] }).length < 1_000_000, "the request itself is under the cap");
      const over = await post({ action: "sync_sheet", questions: sent, kinds: ["map"] });
      assert.equal(over.status, 400, `${extra} bytes over: ${over.text.slice(0, 300)}`);
      assert.equal(over.json.error, `The ${sent.length} Curriculum map questions and the 300 questions about exemptions sheet cells already saved are too large to save together.${tail}`);
      assert.deepEqual((await db.doc(SHEET).get()).data(), before, "the stored document is whole and unchanged");
      assert.deepEqual(await answersNow(), answers, "and so are the answers");
      assert.deepEqual(await chainHead(), head0, "a refused sync writes no chain entry");
    }

    // 3. exactly the room left: the route stores the list whole and the emulator takes the document
    const fitting = F.mapQuestionsOfBytes(room);
    const fits = await post({ action: "sync_sheet", questions: fitting, kinds: ["map"] });
    assert.equal(fits.status, 200, fits.text.slice(0, 300));
    const stored = (await db.doc(SHEET).get()).data();
    assert.equal(stored.questions.length, 300 + fitting.length);
    assert.equal(Q.sheetBytes(stored.questions), Q.MAX_SHEET_BYTES);
    assert.equal((await answersNow()).length, 1, "the answer is kept");
    const size = firestoreDocSize(SHEET, stored);
    assert.ok(size <= FIRESTORE_DOC_LIMIT && size > FIRESTORE_DOC_LIMIT - 1024, `the stored document is ${size} bytes`);

    // 4. the size firestore-size.ts works out is the emulator's own: that document (its timestamp, maps and arrays as
    // read back) padded to 1,048,576 bytes is written, and one byte more is refused
    const padded = (n) => ({ ...stored, pad: "p".repeat(n) });
    const k = FIRESTORE_DOC_LIMIT - firestoreDocSize(PROBE, padded(0));
    assert.equal(firestoreDocSize(PROBE, padded(k)), FIRESTORE_DOC_LIMIT);
    await db.doc(PROBE).set(padded(k));
    await assert.rejects(db.doc(PROBE).set(padded(k + 1)), (e) => e?.code === 3 && /maximum entity size/.test(String(e.message)), "one byte more: INVALID_ARGUMENT");

    // 5. a new term copied from this one takes the list whole: the 1 KiB left holds the copy's own fields too
    const copy = await call(R.terms, "POST", { email: fx.ERIN, body: { name: "Sheet size copy", season: "Spring", year: 2029, dataMode: "real", copyFromTermId: "t2" } });
    assert.equal(copy.status, 201, copy.text.slice(0, 300));
    copiedId = copy.json.term.id;
    const copied = (await db.doc(`terms/${copiedId}/choices/sheet`).get()).data();
    assert.equal(Q.sheetBytes(copied.questions), Q.MAX_SHEET_BYTES);
    assert.equal((await db.collection(`terms/${copiedId}/sheet_answers`).get()).size, 1);
  } finally {
    const batch = db.batch();
    for (const t of ["t2", copiedId].filter(Boolean)) {
      for (const d of (await db.collection(`terms/${t}/sheet_answers`).get()).docs) batch.delete(d.ref);
      batch.delete(db.doc(`terms/${t}/choices/sheet`));
    }
    if (copiedId) batch.delete(db.doc(`terms/${copiedId}`));
    batch.delete(db.doc(PROBE));
    await batch.commit();
  }
});

// Review of PR 170: the server cut a question's short texts by UTF-16 unit, so a cut could land inside an emoji and
// leave half of it, a lone surrogate, which Firestore refuses: the sync answered a raw 500. A text is now cut before
// the emoji, and a lone half is never stored: a crafted request is refused in words (round 7: in a text too, where
// round 6 dropped it and stored the rest).
test("review of PR 170 on the emulator: a question's text cut at an emoji is stored up to it, a lone half of one is refused in a text (round 7) and in a name, and no sync answers a raw error", async () => {
  const F = await import("../src/lib/sheet-size-fixture.mjs");
  const choices = await route("terms/[termId]/choices");
  const SHEET = "terms/t2/choices/sheet";
  const post = (body) => call(choices, "POST", { email: fx.ERIN, params: { termId: "t2" }, body });
  const sync = (questions, kinds = ["unreadable", "disagree"]) => post({ action: "sync_sheet", questions, kinds });
  const storedNow = async () => (await db.doc(SHEET).get()).data()?.questions ?? [];
  const NOT_VALID = "exemption sheet questions are not valid.";
  try {
    // 1. each short text, one character past its most, the last character an emoji (2 UTF-16 units): cut before it
    const q = F.cellQuestion(1);
    const atEmoji = {
      ...q,
      label: `${"a".repeat(119)}😀`,
      cells: q.cells.map((c) => ({ ...c, sheet: `${"s".repeat(59)}📘`, section: "ABCDEFG😀", why: `${"w".repeat(19)}😀`, named: `${"n".repeat(39)}😀` })),
      options: q.options.map((o, i) => (i ? o : { ...o, label: `${"o".repeat(119)}😀` })),
    };
    const cut = await sync([atEmoji]);
    assert.equal(cut.status, 200, cut.text.slice(0, 300));
    const [one] = await storedNow();
    assert.deepEqual(
      [one.label, one.options[0].label, one.cells[0].sheet, one.cells[0].section, one.cells[0].why, one.cells[0].named],
      ["a".repeat(119), "o".repeat(119), "s".repeat(59), "ABCDEFG", "w".repeat(19), "n".repeat(39)],
    );
    // an emoji that fits is kept whole
    const fits = { ...q, label: `${"a".repeat(118)}😀`, cells: q.cells.map((c) => ({ ...c, section: "ABCDEF😀" })) };
    assert.equal((await sync([fits])).status, 200);
    const [two] = await storedNow();
    assert.deepEqual([two.label, two.cells[0].section], [`${"a".repeat(118)}😀`, "ABCDEF😀"]);
    // 2. a lone half of an emoji sent inside a text (a crafted request): round 7, refused in words as one in a name
    // is, the stored list as it was (round 6 dropped it and stored the rest)
    const halves = { ...q, label: "Stat\ud83distics", cells: q.cells.map((c) => ({ ...c, section: "A\udc00", named: "\ud800" })), options: q.options.map((o, i) => (i ? o : { ...o, label: "Exempt\udfff" })) };
    const kept = await storedNow();
    const crafted = await sync([halves]);
    assert.deepEqual([crafted.status, crafted.json?.error], [400, NOT_VALID], crafted.text.slice(0, 200));
    assert.deepEqual(await storedNow(), kept, "nothing stored");
    // 3. a lone half in what names a question, a student or a program: refused in words, the stored list as it was
    const before = await storedNow();
    const m = F.mapQuestion(1, 2);
    for (const [what, bad, kinds] of [
      ["the question's id", { ...q, id: "x00000001\ud800|90-707+90-711+90-777" }],
      ["the Andrew ID", { ...q, andrewId: "x0000000\udc01" }],
      ["a map question's student", { ...m, students: ["x\ud800", "y"] }, ["map"]],
      ["a map question's program", { ...m, program: "P\ud8000001" }, ["map"]],
    ]) {
      const r = await sync([bad], kinds);
      assert.deepEqual([r.status, r.json?.error], [400, NOT_VALID], `${what}: ${r.text.slice(0, 200)}`);
      assert.deepEqual(await storedNow(), before, `${what}: nothing stored`);
    }
  } finally {
    const batch = db.batch();
    for (const d of (await db.collection("terms/t2/sheet_answers").get()).docs) batch.delete(d.ref);
    batch.delete(db.doc(SHEET));
    await batch.commit();
  }
});

// Round 6 (review of PR 170): an answer's document is named by the sha256 of its question id's UTF-8, where a lone half
// of a surrogate pair reads as U+FFFD. So undo_sheet with an id holding a lone half where a stored id holds U+FFFD found
// that answer, and its activity-log write then failed: a raw 500. set_sheet and undo_sheet now refuse an id with a lone
// half in the sync's words, before they read or write anything.
test("round 6 on the emulator: set_sheet and undo_sheet refuse a question id with a lone half in words, and nothing is written; the stored id with U+FFFD in its place still undoes its answer", async () => {
  const choices = await route("terms/[termId]/choices");
  const SHEET = "terms/t2/choices/sheet";
  const post = (body) => call(choices, "POST", { email: fx.ERIN, params: { termId: "t2" }, body });
  const NOT_VALID = "exemption sheet questions are not valid.";
  const STATS = ["90-707", "90-711", "90-777"];
  const q = (aid) => ({
    id: `${aid}|90-707+90-711+90-777`,
    kind: "unreadable",
    andrewId: aid,
    courses: STATS,
    label: "Statistics",
    cells: [{ sheet: "Students", row: 7, course: "90-711", read: "unreadable", value: "", section: "", why: "two_courses", named: "90-707, 90-777" }],
    options: [{ id: "exempt", label: "Exempt from Statistics" }, { id: "not_listed", label: "Not on the sheet" }],
    fingerprint: "0123456789abcdef",
  });
  // what a request could leave behind: the questions, their answers, the term's activity entries and the chain
  const stateNow = async () => ({
    sheet: (await db.doc(SHEET).get()).data()?.questions ?? [],
    answers: (await db.collection("terms/t2/sheet_answers").get()).docs.map((d) => [d.id, d.data().questionId, d.data().answer]),
    audit: (await db.collection("terms/t2/audit").get()).size,
    head: await chainHead(),
  });
  try {
    // a stored question whose Andrew ID holds U+FFFD (a whole character, which Firestore stores), answered
    const stored = q("x�0000001");
    assert.equal((await post({ action: "sync_sheet", questions: [stored], kinds: ["unreadable", "disagree"] })).status, 200);
    const answered = await post({ action: "set_sheet", answers: [{ questionId: stored.id, answer: "exempt" }] });
    assert.equal(answered.status, 200, answered.text.slice(0, 300));
    const before = await stateNow();
    assert.equal(before.answers.length, 1);
    // the same id with a lone half where U+FFFD is: high or low, its UTF-8 (and so its answer's document) is the stored one's
    for (const crafted of ["x\ud8000000001|90-707+90-711+90-777", "x\udc000000001|90-707+90-711+90-777"]) {
      for (const [what, body] of [
        ["undo_sheet", { action: "undo_sheet", questionIds: [crafted] }],
        ["undo_sheet after the stored id", { action: "undo_sheet", questionIds: [stored.id, crafted] }],
        ["set_sheet", { action: "set_sheet", answers: [{ questionId: crafted, answer: "not_listed" }] }],
        ["set_sheet after the stored id", { action: "set_sheet", answers: [{ questionId: stored.id, answer: "not_listed" }, { questionId: crafted, answer: "not_listed" }], scope: "same" }],
      ]) {
        const r = await post(body);
        assert.deepEqual([r.status, r.json?.error], [400, NOT_VALID], `${what}: ${r.text.slice(0, 300)}`);
        assert.deepEqual(await stateNow(), before, `${what}: nothing written`);
      }
    }
    // the stored id itself, U+FFFD and all, still undoes its answer
    const undone = await post({ action: "undo_sheet", questionIds: [stored.id] });
    assert.equal(undone.status, 200, undone.text.slice(0, 300));
    assert.deepEqual((await stateNow()).answers, []);
  } finally {
    const batch = db.batch();
    for (const d of (await db.collection("terms/t2/sheet_answers").get()).docs) batch.delete(d.ref);
    batch.delete(db.doc(SHEET));
    await batch.commit();
  }
});

// Round 7 (review of PR 170): Firestore refuses a lone half of a surrogate pair in a short text (the gRPC write fails,
// a raw 500) and stores U+FFFD in place of one in a long text. "sync" took an item whose program held one (cleanItems
// checked only its length), and "undo" found a pick by the sha256 of an id with one where the stored id holds U+FFFD,
// then its activity-log write failed: both raw 500s. Every action of the choices route now refuses a lone half in any
// of its texts in words, before anything is read or written; and a choice's texts are cut before an emoji, never
// inside it (a cut there stored U+FFFD).
test("round 7 on the emulator: the choice actions refuse a lone half of a surrogate pair in words, nothing is written and none answers a raw error; the stored id with U+FFFD still undoes its pick; a choice's texts cut at an emoji are stored up to it", async () => {
  const choices = await route("terms/[termId]/choices");
  const post = (body) => call(choices, "POST", { email: fx.ERIN, params: { termId: "t2" }, body });
  const { sameChoiceKey } = await import("../src/lib/choices.ts");
  const NOT_VALID = "choice items are not valid.";
  const KEY = sameChoiceKey(["90-707", "90-711"]);
  const item = (program, extra = {}) => ({
    id: `${program}|${KEY}`,
    program,
    courses: ["90-707", "90-711"],
    options: [{ course: "90-707", title: "Stats A" }, { course: "90-711", title: "Stats B" }],
    sources: [{ file: "curriculum.xlsx", sheet: "Map", rows: [3], label: "Stats" }],
    ...extra,
  });
  const stateNow = async () => ({
    items: (await db.doc("terms/t2/choices/items").get()).data()?.items ?? null,
    picks: (await db.collection("terms/t2/choice_decisions").get()).docs.map((d) => [d.id, d.data().itemId, d.data().pick]),
    audit: (await db.collection("terms/t2/audit").get()).size,
    head: await chainHead(),
  });
  try {
    // a stored item whose program holds U+FFFD (a whole character, which Firestore stores), picked
    const stored = item("B�DA");
    assert.equal((await post({ action: "sync", items: [stored] })).status, 200);
    assert.equal((await post({ action: "set", picks: [{ itemId: stored.id, pick: "90-707" }] })).status, 200);
    const before = await stateNow();
    assert.equal(before.picks.length, 1);
    for (const [what, body] of [
      ["sync: a program with a lone half (a raw 500 before)", { action: "sync", items: [item("B\ud800DA")] }],
      ["sync: a title with a lone half", { action: "sync", items: [item("BIDA", { options: [{ course: "90-707", title: "\udc00" }, { course: "90-711", title: "B" }] })] }],
      ["sync: a source's file with a lone half", { action: "sync", items: [item("BIDA", { sources: [{ file: "c\ud83d.xlsx", sheet: "Map", rows: [3], label: "Stats" }] })] }],
      ["set: an id with a lone half where the stored one has U+FFFD", { action: "set", picks: [{ itemId: stored.id.replace("�", "\ud800"), pick: "90-711" }] }],
      ["set: a pick with a lone half", { action: "set", picks: [{ itemId: stored.id, pick: "90-711\ud800" }] }],
      ["undo: an id with a lone half where the stored one has U+FFFD (a raw 500 before)", { action: "undo", itemIds: [stored.id.replace("�", "\ud800")] }],
      ["undo: the stored id and a high half", { action: "undo", itemIds: [stored.id, stored.id.replace("�", "\udbff")] }],
    ]) {
      const r = await post(body);
      assert.deepEqual([r.status, r.json?.error], [400, NOT_VALID], `${what}: ${r.text.slice(0, 200)}`);
      assert.deepEqual(await stateNow(), before, `${what}: nothing written`);
    }
    // the stored id, U+FFFD and all, still undoes its pick
    const undone = await post({ action: "undo", itemIds: [stored.id] });
    assert.equal(undone.status, 200, undone.text.slice(0, 300));
    assert.deepEqual((await stateNow()).picks, []);
    // each text one unit past its most, its last character an emoji (two units): stored up to it, never U+FFFD
    const atEmoji = item("BIDA", {
      options: [{ course: "90-707", title: `${"t".repeat(119)}😀` }, { course: "90-711", title: `${"u".repeat(118)}😀` }],
      sources: [{ file: `${"f".repeat(39)}😀`, sheet: `${"s".repeat(59)}📘`, rows: [3], label: `${"l".repeat(159)}😀` }],
    });
    const cut = await post({ action: "sync", items: [atEmoji] });
    assert.equal(cut.status, 200, cut.text.slice(0, 300));
    const [one] = (await stateNow()).items;
    assert.deepEqual(
      [one.options[0].title, one.options[1].title, one.sources[0].file, one.sources[0].sheet, one.sources[0].label],
      ["t".repeat(119), `${"u".repeat(118)}😀`, "f".repeat(39), "s".repeat(59), "l".repeat(159)],
    );
  } finally {
    const batch = db.batch();
    for (const d of (await db.collection("terms/t2/choice_decisions").get()).docs) batch.delete(d.ref);
    batch.delete(db.doc("terms/t2/choices/items"));
    await batch.commit();
  }
});

// Round 7 (review of PR 170), the sweep of every route that writes or looks up a short text the request sent: each of
// these answered a raw 500 with a lone half of a surrogate pair in it (Firestore refuses one in a text under 40 units)
// and now refuses it in words before anything is read or written, so the chain does not move.
test("round 7 on the emulator: every route that wrote or looked up a short text with a lone half of a surrogate pair refuses it in words, and nothing is written", async () => {
  const H = "\ud800";
  const HALF = "This request holds half of a character (part of an emoji), so nothing was saved.";
  // a BIDA advisor who can edit, of this test alone (an earlier test removes Edie)
  const ADV = "ava.adv@school.edu";
  await db.doc(`access/${ADV}`).set(fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Ava Advisor" }));
  forgetNoAccess(ADV);
  const CASES = [
    ["terms", "POST", {}, fx.ERIN, { name: `Fall ${H}`, season: "Fall", year: 2031, workspaceId: "ws1" }],
    ["terms", "POST", {}, fx.ERIN, { season: "Fall", year: 2032, workspaceId: "ws1", programsInScope: [`B${H}`] }],
    ["terms/[termId]", "PATCH", { termId: "t2" }, fx.ERIN, { unitTargets: { [`B${H}`]: 36 } }],
    ["terms/[termId]/runs/[runId]", "PATCH", { termId: "t1", runId: "r1" }, fx.ERIN, { label: `L${H}` }],
    ["terms/[termId]/mappings", "POST", t1, fx.ERIN, { name: `Reg${H}`, kind: "sections", mapping: { course: "Course", section: "Sec" } }],
    ["terms/[termId]/mappings", "POST", t1, fx.ERIN, { name: "Registrar", kind: "sections", mapping: { course: `Course${H}`, section: "Sec" } }],
    ["terms/[termId]/audit/scoped", "POST", t1, fx.ERIN, { student: `x${H}` }],
    ["terms/[termId]/rooms", "PATCH", t1, fx.ERIN, { room: `HBH ${H}`, seats: 30 }],
    ["terms/[termId]/rooms", "PATCH", t1, fx.ERIN, { rooms: [{ room: `HBH ${H}`, seats: 30 }] }],
    ["terms/[termId]/rooms", "PATCH", t1, fx.ERIN, { section: "95-703 A", room: `HBH ${H}` }],
    ["terms/[termId]/runs/[runId]/restore", "POST", { termId: "t1", runId: "r1" }, fx.ERIN, { baseRunId: "r1", reason: `R${H}` }],
    ["terms/[termId]/runs/[runId]/versions", "POST", { termId: "t1", runId: "r1" }, fx.ERIN, { kind: "lock", baseVersionId: "v1", reason: `R${H}x`, change: { student: "x00000003", course: "95-703" } }],
    ["terms/[termId]/runs/[runId]/versions", "POST", { termId: "t1", runId: "r1" }, fx.ERIN, { kind: "batch", baseVersionId: "v1", reason: `ha${H}nd`, actions: [{ kind: "lock", andrewId: "x00000003", course: "95-703" }] }],
    ["terms/[termId]/changes", "POST", t1, fx.ERIN, { student: "x00000003", course: "95-703", to: "95-703 C", reason: `R${H}x`, baseVersionId: "v1" }],
    ["terms/[termId]/changes", "POST", t1, fx.ERIN, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "R", baseVersionId: "v1", citations: [`c${H}x`] }],
    ["advisor/terms/[termId]/changes", "POST", t1, ADV, { student: "x00000003", course: "95-703", to: "95-703 C", reason: `af${H}ter`, baseVersionId: "v1" }],
    ["advisor/terms/[termId]/changes", "POST", t1, ADV, { student: "x00000003", course: "95-703", to: "95-703 C", reason: "after", baseVersionId: "v1", via: "ask", citations: [`c${H}x`] }],
    ["advisor/terms/[termId]/requests", "POST", t1, ADV, { student: "x00000003", course: "95-703", to: "95-703 C", reason: `after${H}` }],
  ];
  try {
    const before = { head: await chainHead(), rooms: (await db.doc("workspaces/ws1").get()).data()?.roomCaps ?? null, version: await head() };
    for (const [p, method, params, email, body] of CASES) {
      const r = await call(await route(p), method, { email, params, body });
      assert.deepEqual([r.status, r.json?.error], [400, HALF], `${method} ${p} ${JSON.stringify(body)}: ${r.text.slice(0, 200)}`);
    }
    assert.deepEqual({ head: await chainHead(), rooms: (await db.doc("workspaces/ws1").get()).data()?.roomCaps ?? null, version: await head() }, before, "nothing written");
  } finally {
    await db.doc(`access/${ADV}`).delete();
    forgetNoAccess(ADV);
  }
});

// Round 7 (review of PR 170): an unplaced line's id keeps the first 188 UTF-16 units of a long reason. With an emoji
// across units 188 and 189 it kept the first half: the server accepted the acknowledgement (its own id for the row was
// the same), Firestore stored U+FFFD in that place, and the page never found the acknowledgement for the line. The id
// now ends one unit earlier there, and an item with a lone half is refused in words before anything is read.
test("round 7 on the emulator: an acknowledgement of a long reason with an emoji across its 188th and 189th units is stored exactly and shows as acknowledged; an item with a lone half is refused in words and nothing is written", async () => {
  const { gunzipSync, gzipSync } = await import("node:zlib");
  const { unplacedProblemId } = await import("../src/lib/problem-id.ts");
  const { acksFromEvents, groupProblems } = await import("../src/lib/problems.ts");
  const audit = await route("terms/[termId]/audit");
  const scoped = await route("terms/[termId]/audit/scoped");
  const V = "terms/t1/runs/r1/versions/v1";
  const prior = (await db.doc(V).get()).data();
  const lead = "no seat for this student in 95-891: room ";
  const reason = `${lead}${"r".repeat(187 - lead.length)}\u{1F393} (10 seats) full (10 / 10); B blocked by 95-703 A (locked). No other section of 95-891 fits this student's week.`;
  const id = unplacedProblemId("95-891", reason);
  const kept = id.slice("unplaced:95-891|".length, id.lastIndexOf("~"));
  assert.equal(kept, reason.slice(0, 187), "the id ends before the emoji");
  // the id 039248a's problem-id.ts made for this reason: its first 188 units, the emoji's first half last
  const halfId = `unplaced:95-891|${reason.slice(0, 188)}~${id.slice(-11)}`;
  const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  assert.ok(!LONE.test(id) && LONE.test(halfId));
  const acksNow = async () => (await db.collection("terms/t1/audit_client").get()).docs.filter((d) => d.data().action === "acknowledge");
  try {
    const rows = JSON.parse(gunzipSync(prior.unplaced).toString());
    const unplaced = [...rows, ["x00000004", "95-891", reason]];
    await db.doc(V).update({ unplaced: gzipSync(Buffer.from(JSON.stringify(unplaced))) });
    const ack = (item) => call(audit, "POST", { email: fx.ERIN, params: t1, body: { action: "acknowledge", runId: "r1", versionId: "v1", item } });
    // an item with a lone half: refused in words, before anything is read or written
    const headBefore = await chainHead();
    const half = await ack(halfId);
    assert.deepEqual([half.status, half.json?.error], [400, "item holds half of a character (part of an emoji), so it can't be saved. Reload the page, then try again."], half.text.slice(0, 300));
    assert.equal((await acksNow()).length, 0, "nothing stored");
    assert.deepEqual(await chainHead(), headBefore, "nothing logged");
    // the id as it is now: stored exactly, in the event and in its chain entry
    const r = await ack(id);
    assert.equal(r.status, 201, r.text.slice(0, 300));
    const docs = await acksNow();
    assert.deepEqual(docs.map((d) => d.data().meta?.item), [id]);
    const entries = await entriesAfter(headBefore.seq);
    assert.deepEqual(entries.map((e) => [e.type, e.details?.item]), [["term.acknowledged", id]]);
    // and the line shows as acknowledged: the run's events as the page reads them, then the page's own grouping
    const events = await call(scoped, "GET", { email: fx.ERIN, params: t1, path: "/api/x?runs=r1" });
    assert.equal(events.status, 200, events.text.slice(0, 300));
    const acks = acksFromEvents(events.json.events, "r1");
    const groups = groupProblems({ dataset: fx.dataset(), assignments: JSON.parse(gunzipSync(prior.assignments).toString()), unplaced, acks });
    // the line of this row (its Why column is the reason as it reads now, so it is found by the id the page made)
    const line = groups.find((g) => g.kind === "unplaced" && g.id === unplacedProblemId("95-891", reason));
    assert.deepEqual([line?.id, line?.students.map((st) => st.andrewId)], [id, ["x00000004"]]);
    assert.ok(line.acknowledged, "the line shows as acknowledged");
  } finally {
    await db.doc(V).set(prior);
    const batch = db.batch();
    for (const d of await acksNow()) batch.delete(d.ref);
    await batch.commit();
  }
});

// Review of PR 170: Build (createRun) and Mark final (patchRun) refuse while a question about the exemptions sheet has
// no answer. The first check runs before the write's transaction; a question another tab saves after it must still
// refuse the write, so the transaction reads the questions again, before any write.
test("review of PR 170 on the emulator: a question about the exemptions sheet another tab saves after Build's or Mark final's first check, before its transaction, still refuses the write, in the same words, and nothing is written", async () => {
  const Q = await import("../src/lib/sheet-questions.ts");
  const choices = await route("terms/[termId]/choices");
  const runs = await route("terms/[termId]/runs");
  const runRoute = await route("terms/[termId]/runs/[runId]");
  const STATS = ["90-707", "90-711", "90-777"];
  const cellQ = (aid) => ({
    id: `${aid}|90-707+90-711+90-777`,
    kind: "unreadable",
    andrewId: aid,
    courses: STATS,
    label: "Statistics",
    cells: [{ sheet: "Students", row: 7, course: "90-711", read: "unreadable", value: "", section: "", why: "two_courses", named: "90-707, 90-777" }],
    options: [{ id: "exempt", label: "Exempt from Statistics" }, { id: "takes:90-711", label: "Takes 90-711" }, { id: "not_listed", label: "Not on the sheet" }],
    fingerprint: "0123456789abcdef",
  });
  const post = (body) => call(choices, "POST", { email: fx.ERIN, params: t1, body });
  const sync = (questions) => post({ action: "sync_sheet", questions, kinds: ["unreadable", "disagree"] });
  const pendingNow = async () => {
    const questions = (await db.doc("terms/t1/choices/sheet").get()).get("questions") ?? [];
    const answers = (await db.collection("terms/t1/sheet_answers").get()).docs.map((d) => d.data());
    return Q.pendingSheet(questions, answers).length;
  };
  // the seam: when the named store function opens its transaction (its first check is behind it), another tab saves a
  // question through the real route first. Every other transaction, the other tab's own included, runs as it is
  const proto = Object.getPrototypeOf(db);
  let between = null; // { in: "createRun" | "patchRun", run: () => Promise<void> }
  db.runTransaction = function (fn, opts) {
    const hook = between;
    if (hook && new RegExp(`\\bat (?:async )?${hook.in} \\(`).test(String(new Error().stack))) {
      between = null;
      return hook.run().then(() => proto.runTransaction.call(this, fn, opts));
    }
    return proto.runTransaction.call(this, fn, opts);
  };
  const termNow = async () => {
    const t = (await db.doc("terms/t1").get()).data();
    return { status: t.status, headRunId: t.headRunId, runCounter: t.runCounter, finalRunId: t.finalRunId ?? null };
  };
  const runsNow = async () => (await db.collection("terms/t1/runs").get()).docs.map((d) => [d.id, d.get("status")]).sort();
  try {
    assert.equal(await pendingNow(), 0, "nothing is asked when the requests start");
    const term0 = await termNow();
    const runs0 = await runsNow();

    // 1. Build: the first check finds nothing to ask; then the other tab's Convert saves a question
    let afterSync = null;
    between = {
      in: "createRun",
      run: async () => {
        assert.equal((await sync([cellQ("x00000001")])).status, 200);
        assert.equal(await pendingNow(), 1);
        afterSync = await chainHead();
      },
    };
    const build = await call(runs, "POST", {
      email: fx.ERIN,
      params: t1,
      body: { kind: "engine", datasetId: "ds1", settings: {}, programs: [], baseRunId: term0.headRunId, assignments: fx.assignments(), unplaced: fx.unplaced(), summary: fx.SUMMARY },
    });
    assert.equal(between, null, "the other tab's sync ran between the first check and the transaction");
    assert.equal(build.status, 409, build.text.slice(0, 300));
    assert.equal(build.json.error, "1 question about the exemptions sheet needs you before building. Answer it on the Upload page first.");
    assert.deepEqual(await termNow(), term0, "no run was made: the head and the run counter are as they were");
    assert.deepEqual(await runsNow(), runs0);
    assert.deepEqual(await chainHead(), afterSync, "a refused build writes no chain entry");

    // 2. Mark final: the question is answered, so the first check finds nothing to ask; then the other tab saves a
    // second question
    assert.equal((await post({ action: "set_sheet", answers: [{ questionId: cellQ("x00000001").id, answer: "exempt" }] })).status, 200);
    assert.equal(await pendingNow(), 0);
    between = {
      in: "patchRun",
      run: async () => {
        assert.equal((await sync([cellQ("x00000001"), cellQ("x00000002")])).status, 200);
        assert.equal(await pendingNow(), 1);
        afterSync = await chainHead();
      },
    };
    const headVersion = (await db.doc(`terms/t1/runs/${term0.headRunId}`).get()).get("headVersionId");
    const final = await call(runRoute, "PATCH", { email: fx.ERIN, params: { termId: "t1", runId: term0.headRunId }, body: { status: "final", baseVersionId: headVersion } });
    assert.equal(between, null, "the other tab's sync ran between the first check and the transaction");
    assert.equal(final.status, 409, final.text.slice(0, 300));
    assert.equal(final.json.error, "1 question about the exemptions sheet still needs an answer on the Upload page; mark final after a build with every question answered.");
    assert.deepEqual(await termNow(), term0, "the term is not final");
    assert.deepEqual(await runsNow(), runs0, "the run is still a draft");
    assert.deepEqual(await chainHead(), afterSync, "a refused Mark final writes no chain entry");
  } finally {
    delete db.runTransaction;
    const batch = db.batch();
    for (const d of (await db.collection("terms/t1/sheet_answers").get()).docs) batch.delete(d.ref);
    batch.delete(db.doc("terms/t1/choices/sheet"));
    await batch.commit();
  }
});

// Round 8 (review of PR 170): the routes round 7 did not reach answered a valid body with a lone half of a surrogate
// pair in a short text (under 40 UTF-16 units) with a raw 500, and stored a longer one with U+FFFD in its place: a
// run's label, warnings or settings; a dataset's report lines, file and column names, programs' addresses or a cell;
// a decision's note (an approval applied the change before the note's write failed, and the request stayed pending);
// an advisor's or staff member's name or note; a filed copy; the model key (sealed with U+FFFD in its place). An
// advisor's question was answered and its advisor_asked entry left out without a word. Each is refused in words now,
// before anything is read or written; and a cut the server makes falls before a character, never inside an emoji.
test("round 8 on the emulator: a run, a dataset, a decision's note, an advisor or staff row, a filed copy, the model key and an advisor's question refuse a lone half of a surrogate pair in words, and nothing is written; the server's own cuts keep whole characters", async () => {
  const H = "\ud800";
  const EMOJI = "\u{1F393}"; // two UTF-16 units
  const HALF = "This request holds half of a character (part of an emoji), so nothing was saved.";
  const FILES = "These files hold half of a character (part of an emoji), so nothing was saved.";
  const QUESTION = "This question holds half of a character (part of an emoji), so it was not asked. Type it again.";
  const ADV = "kay.adv@school.edu"; // a BIDA advisor who can edit, of this test alone (an earlier test removes Edie)
  const NEW_ADV = "nia.adv@school.edu";
  const NEW_STAFF = "nora.staff@school.edu";
  const REQ = "terms/t1/change_requests/kreq8";
  const { SECRETS_DOC, forgetSecrets } = await import("../src/lib/secrets.ts");
  const savedKey = process.env.SETTINGS_KEY;
  process.env.SETTINGS_KEY = "ab".repeat(32); // so a model key would be sealed (test only)
  await db.doc(`access/${ADV}`).set(fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Kay Advisor" }));
  forgetNoAccess(ADV);
  // a pending request of Kay's to decide on, written here (so it doesn't hang on what earlier tests did to the head)
  const stamp = Timestamp.now();
  await db.doc(REQ).set({
    status: "pending", requester: ADV, program: "BIDA", student: "x00000003", course: "95-703", from: "95-703 B", to: "95-703 C", toCourse: "95-703", kind: "move",
    reason: "after the swap", runId: "r1", versionId: "v1", seats: { load: 0, capacity: 1 }, createdAt: stamp, updatedAt: stamp, decidedBy: null, decidedAt: null,
    decisionNote: null, appliedRunId: null, appliedVersionId: null, requesterAccessRemoved: false,
  });
  const term = (await db.doc("terms/t1").get()).data();
  const ds2 = (edit = (d) => d) => {
    const d = fx.dataset();
    d.sections[2].capacity = 2; // another dataset than ds1, so an upload that passed would write
    return edit(d);
  };
  const dsBody = (extra = {}, edit) => ({ dataset: ds2(edit), importReport: { errors: [], warnings: [] }, inputs: {}, ...extra });
  const input = (over = {}) => ({ filename: "Sections.xlsx", sha256: "a".repeat(64), rows: 5, columns: ["Course", "Section"], mapping: {}, mappingName: null, droppedColumns: [], ...over });
  const runBody = (extra = {}) => ({ kind: "engine", datasetId: "ds1", settings: {}, programs: [], baseRunId: term.headRunId, assignments: fx.assignments(), unplaced: fx.unplaced(), summary: fx.SUMMARY, ...extra });
  const ymd = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
  const advAdd = (over = {}) => ({ action: "add", email: NEW_ADV, programs: ["BIDA"], newestTermOnly: true, expiresYmd: ymd, access: "read", download: false, ...over });
  const fileBody = (over = {}) => ({ termId: "t1", year: 2027, program: "BIDA", filename: "Fall-2027-BIDA-notes.csv", source: "export", contentType: "text/csv", data: Buffer.from("a,b\n1,2\n").toString("base64"), ...over });
  const gap = (over = {}) => ({ ...fileBody({ source: "run", runId: term.headRunId, kind: "summary.xlsx", filename: "Fall-2027-summary.xlsx" }), failure: true, ...over });
  const CASES = [
    ["terms/[termId]/runs", "POST", t1, fx.ERIN, runBody({ label: `L${H}` }), HALF],
    ["terms/[termId]/runs", "POST", t1, fx.ERIN, runBody({ warnings: [`w${H}x`] }), HALF],
    ["terms/[termId]/runs", "POST", t1, fx.ERIN, runBody({ acknowledgedWarnings: [`a${H}x`] }), HALF],
    ["terms/[termId]/runs", "POST", t1, fx.ERIN, runBody({ settings: { extra: [`s${H}`] } }), HALF],
    ["terms/[termId]/datasets", "POST", t1, fx.ERIN, dsBody({ importReport: { errors: [], warnings: [{ file: null, row: null, message: `w${H}x` }] } }), FILES],
    ["terms/[termId]/datasets", "POST", t1, fx.ERIN, dsBody({ inputs: { sections: input({ filename: `S${H}.xlsx` }) } }), FILES],
    ["terms/[termId]/datasets", "POST", t1, fx.ERIN, dsBody({ inputs: { sections: input({ columns: [`C${H}`] }) } }), FILES],
    ["terms/[termId]/datasets", "POST", t1, fx.ERIN, dsBody({}, (d) => ((d.programs[0].advisorEmails = `a${H}`), d)), FILES],
    ["terms/[termId]/datasets", "POST", t1, fx.ERIN, dsBody({}, (d) => ((d.students[0].name = `Ada${H}`), d)), FILES],
    ["terms/[termId]/requests", "POST", t1, fx.ERIN, { id: "kreq8", action: "reject", note: `n${H}` }, HALF],
    ["terms/[termId]/requests", "POST", t1, fx.ERIN, { id: "kreq8", action: "approve", note: `n${H}` }, HALF],
    ["access/advisors", "POST", {}, fx.ERIN, advAdd({ name: `N${H}` }), HALF],
    ["access/advisors", "POST", {}, fx.ERIN, advAdd({ note: `n${H}` }), HALF],
    ["access", "POST", {}, OWNER, { action: "add", email: NEW_STAFF, role: "editor", name: `N${H}` }, HALF],
    ["access", "POST", {}, OWNER, { action: "update", email: fx.ED, role: "editor", name: `E${H}` }, HALF],
    ["files", "POST", {}, fx.ERIN, fileBody({ program: `B${H}` }), HALF],
    ["files", "POST", {}, fx.ERIN, gap({ reason: `r${H}x` }), HALF],
    ["settings/secrets", "POST", {}, OWNER, { kind: "model", key: `gsk_${"a".repeat(24)}${H}`, enabled: true }, HALF],
    ["advisor/terms/[termId]/ask", "POST", t1, ADV, { question: `summary ${H}` }, QUESTION],
  ];
  const asked = async () => (await db.collection("terms/t1/audit_advisor").get()).docs.filter((d) => d.get("action") === "advisor_asked" && d.get("actor") === ADV);
  const world = async () => ({
    head: await chainHead(),
    term: (({ headRunId, runCounter, latestDatasetId, programs }) => ({ headRunId, runCounter, latestDatasetId, programs }))((await db.doc("terms/t1").get()).data()),
    runs: (await db.collection("terms/t1/runs").get()).size,
    versions: (await db.collection(`terms/t1/runs/${term.headRunId}/versions`).get()).size,
    datasets: (await db.collection("terms/t1/datasets").get()).size,
    request: (({ status, decisionNote, claim }) => ({ status, decisionNote, claim: claim ?? null }))((await db.doc(REQ).get()).data()),
    rows: await Promise.all([NEW_ADV, NEW_STAFF, fx.ED].map(async (e) => (await db.doc(`access/${e}`).get()).data()?.name ?? null)),
    archives: (await db.collection("archives").get()).size,
    gaps: (await db.collection("archive_failures").get()).size,
    secrets: (await db.doc(SECRETS_DOC).get()).data()?.model ?? null,
    asked: (await asked()).length,
  });
  try {
    const before = await world();
    for (const [p, method, params, email, body, words] of CASES) {
      // the owner signs in afresh (earlier tests revoke the owner's first token)
      const r = await call(await route(p), method, { email, ...(email === OWNER ? { token: signIn(OWNER) } : {}), params, body });
      assert.deepEqual([r.status, r.json?.error], [400, words], `${method} ${p} ${JSON.stringify(body).slice(0, 160)}: ${r.text.slice(0, 200)}`);
    }
    forgetSecrets();
    assert.deepEqual(await world(), before, "nothing written");

    // the server's own cuts: an advisor's name at 80 UTF-16 units and note at 300, and the question an advisor_asked
    // entry keeps at 300, each with an emoji across the cut: stored up to it (they kept its first half, stored as U+FFFD)
    const added = await call(R.advisors, "POST", { email: fx.ERIN, body: advAdd({ name: `${"N".repeat(79)}${EMOJI}`, note: `${"n".repeat(299)}${EMOJI}` }) });
    assert.equal(added.status, 201, added.text.slice(0, 200));
    const stored = (await db.doc(`access/${NEW_ADV}`).get()).data();
    assert.deepEqual([stored.name, stored.note], ["N".repeat(79), "n".repeat(299)]);
    const question = `summary ${"q".repeat(291)}${EMOJI} more`; // the emoji is the 300th and 301st units
    const r = await call(await route("advisor/terms/[termId]/ask"), "POST", { email: ADV, params: t1, body: { question } });
    assert.equal(r.status, 200, r.text.slice(0, 200));
    const entries = await asked();
    assert.deepEqual(entries.map((d) => d.get("meta")?.question), [`summary ${"q".repeat(291)}`], "the entry is written, its question cut before the emoji");
  } finally {
    if (savedKey === undefined) delete process.env.SETTINGS_KEY;
    else process.env.SETTINGS_KEY = savedKey;
    forgetSecrets();
    const batch = db.batch();
    for (const d of await asked()) batch.delete(d.ref);
    for (const d of (await db.collection("access_log").where("email", "==", NEW_ADV).get()).docs) batch.delete(d.ref);
    batch.delete(db.doc(`access/${NEW_ADV}`));
    batch.delete(db.doc(`access/${ADV}`));
    batch.delete(db.doc(REQ));
    await batch.commit();
    for (const e of [ADV, NEW_ADV]) forgetNoAccess(e);
  }
});

test("round 9 on the emulator: Settings › Advisor addresses refuses a lone half in words and keeps a program whole; a filed copy's program, an advisor's edit and an approved request keep whole characters at their cuts; a report whose stack frame held a lone half is written", async () => {
  // a fresh seeded world (this test changes the head run): the one `before` seeds
  await fetch(`http://${EMULATOR}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
  const writes = [];
  fx.seedWorld({ seed: (path, data) => writes.push(db.doc(path).set(data)) });
  writes.push(db.doc(`access/${EDIE}`).set(fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Edie Advisor" })));
  await Promise.all(writes);
  for (const e of [EDIE, fx.ERIN]) forgetNoAccess(e);
  forgetWorkspaces();
  // each call signs in afresh (earlier tests revoke Edie's and Erin's first tokens)
  const H = "\ud800";
  const FLAG = "\u{1F1FA}\u{1F1F8}"; // two code points, four UTF-16 units
  const HALF = "This request holds half of a character (part of an emoji), so nothing was saved.";
  const fffd = (v) => JSON.stringify(v ?? null).includes("\\ufffd") || JSON.stringify(v ?? null).includes("�");
  // Settings › Advisor addresses: a lone half in a program (round 8: a raw 500, Firestore refusing the write)
  const recipients = await route("settings/program-recipients");
  const head0 = await chainHead();
  for (const body of [{ programRecipientsPatch: { [`BIDA${H}`]: { to: "adv@school.edu", cc: "" } } }, { programRecipients: { [`B${H}`]: { to: "adv@school.edu", cc: "" } } }]) {
    const r = await call(recipients, "PATCH", { email: fx.ERIN, token: signIn(fx.ERIN), body: { workspaceId: "ws1", ...body } });
    assert.deepEqual([r.status, r.json?.error], [400, HALF], r.text.slice(0, 200));
  }
  assert.equal((await chainHead()).seq, head0.seq, "nothing written, nothing logged");
  // a program of 41 units with a flag across its 40th: kept up to the flag (round 8 stored U+FFFD in its place)
  let r = await call(recipients, "PATCH", { email: fx.ERIN, token: signIn(fx.ERIN), body: { workspaceId: "ws1", programRecipientsPatch: { [`${"P".repeat(37)}${FLAG}`]: { to: "adv@school.edu", cc: "" } } } });
  assert.equal(r.status, 200, r.text.slice(0, 200));
  assert.deepEqual(Object.keys((await db.doc("workspaces/ws1").get()).get("programRecipients")), ["P".repeat(37)]);
  // a filed copy's program, cut at 40 units: stored and answered whole
  r = await call(await route("files"), "POST", { email: fx.ERIN, token: signIn(fx.ERIN), body: { termId: "t1", year: 2027, program: `${"P".repeat(37)}${FLAG}`, filename: "Fall-2027-notes.csv", source: "export", contentType: "text/csv", data: Buffer.from("a,b\n1,2\n").toString("base64") } });
  assert.equal(r.status, 201, r.text.slice(0, 200));
  assert.equal(r.json.file.program, "P".repeat(37));
  const archives = (await db.collection("archives").get()).docs.map((d) => d.get("program"));
  assert.ok(archives.includes("P".repeat(37)) && !archives.some(fffd), JSON.stringify(archives));
  // an advisor's edit: "Ask edit (<email>): <reason>", cut at 500 units with a flag across the cut (round 8 refused it)
  const pre = `Ask edit (${EDIE}): `;
  r = await call(R.changes, "POST", { email: EDIE, token: signIn(EDIE), params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: `${"a".repeat(497 - pre.length)}${FLAG}tail`, baseVersionId: "v1", via: "ask", citations: [] } });
  assert.equal(r.status, 201, r.text.slice(0, 200));
  const versions = async () => (await db.collection("terms/t1/runs/r1/versions").get()).docs.filter((d) => d.id !== "v1");
  assert.deepEqual((await versions()).map((v) => v.get("reason")), [`${pre}${"a".repeat(497 - pre.length)}`]);
  // the approval of an advisor's request: "Advisor request (<email>): <reason>" at 500 (round 8 refused every approval of
  // it, and the request stayed pending)
  const back = await call(R.changes, "POST", { email: EDIE, token: signIn(EDIE), params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 B", reason: "back", baseVersionId: await head(), citations: [] } });
  assert.equal(back.status, 201, back.text.slice(0, 200));
  const reqPre = `Advisor request (${EDIE}): `;
  const filed = await call(await route("advisor/terms/[termId]/requests"), "POST", { email: EDIE, token: signIn(EDIE), params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: `${"a".repeat(499 - reqPre.length)}${FLAG}` } });
  assert.equal(filed.status, 201, filed.text.slice(0, 200));
  r = await call(await route("terms/[termId]/requests"), "POST", { email: fx.ERIN, token: signIn(fx.ERIN), params: t1, body: { id: filed.json.request.id, action: "approve" } });
  assert.equal(r.status, 200, r.text.slice(0, 200));
  assert.equal((await db.doc(`terms/t1/change_requests/${filed.json.request.id}`).get()).get("status"), "approved");
  const approved = (await versions()).map((v) => v.get("reason")).filter((x) => x.startsWith(reqPre));
  assert.deepEqual(approved, [`${reqPre}${"a".repeat(499 - reqPre.length)}`]);
  // the error log: a report whose stack frame held a lone half is written, the half gone (round 8: Firestore refused the
  // write and the kind was marked written, so 10 minutes of its reports were dropped)
  const { forgetErrorLog } = await import("../src/lib/error-log.ts");
  forgetErrorLog();
  r = await call(await route("errors"), "POST", { email: fx.ERIN, token: signIn(fx.ERIN), body: { kind: "client", route: "/exports", name: "TypeError", message: "frame broke", stack: `TypeError: x\n    at f (https://h.example/_next/static/chunks/a${H}.js:1:2)` } });
  assert.equal(r.status, 204);
  let logged = [];
  for (const end = Date.now() + 5_000; Date.now() < end && !logged.length; await sleep(50)) logged = (await db.collection("error_log").get()).docs.map((d) => [d.get("route"), d.get("frame")]);
  assert.deepEqual(logged, [["/exports", "f (_next/static/chunks/a.js:1:2)"]]);
});
