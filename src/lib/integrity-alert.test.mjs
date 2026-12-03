// node --test src/lib/integrity-alert.test.mjs — security T1.9, the App owner's alert when the activity record fails its
// integrity check, through the REAL [Check now] route (POST /api/owner/audit/verify) and the banner's route (GET
// /api/owner/audit/alert) on the in-memory Firestore, with a tampered chain fixture (an entry edited after it was
// written, as audit-chain.test.mjs tampers). Covers: the banner state is true for the owner and nobody else learns of
// it; a passing whole-record check clears it, and while it is open presses walk from the first entry; the pure
// transitions; what a press costs; the AppShell mount. The app sends no email (2026-10-29), so the alert is the banner
// and Settings › System alone. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetPending } = await import("./owner.ts");
const C = await import("./audit-chain.ts");
const A = await import("./integrity-alert.ts");
const T = await import("./owner-text.ts");
const { chain, meter } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = { verify: await route("owner/audit/verify"), alert: await route("owner/audit/alert"), me: await route("me") };

const OWNER = fx.SUPER; // the App owner: system/owner, no row
const SA = "sa@school.edu"; // a stored super admin: not the owner
const LEAD = "lead@school.edu"; // admin
const EDIT = "editor1@school.edu"; // editor
const ADV = "adv1@school.edu"; // advisor
const OUT = "nobody@school.edu"; // signed in, never added
const STAFF = "staff1@school.edu"; // the actor of the seeded entries (never in an answer or the alert)
const NOW = Date.UTC(2026, 9, 26, 15, 0, 0); // 11 AM Eastern, Oct 26, 2026
const HOUR = 3_600_000;

let env;
function fresh(n = 10) {
  env = installTestFirestore();
  env.clock.set(NOW);
  const staff = (role) => ({ role, name: null, addedBy: OWNER, addedAt: fx.past(10), updatedBy: OWNER, updatedAt: fx.past(10) });
  env.seed("system/owner", fx.ownerDoc());
  env.seed(`access/${SA}`, staff("superadmin"));
  env.seed(`access/${LEAD}`, staff("admin"));
  env.seed(`access/${EDIT}`, staff("editor"));
  env.seed(`access/${ADV}`, fx.advisorDoc(["BIDA"], { addedBy: LEAD, updatedBy: LEAD, expiresAt: fx.future(30) }));
  for (const e of [OWNER, SA, LEAD, EDIT, ADV, OUT]) forgetNoAccess(e);
  forgetPending();
  seedChain(n);
  return env;
}
const entryPath = (seq) => `${C.CHAIN_COLLECTION}/${C.seqId(seq)}`;
/** n entries signed with the env key, as the app writes them, and the head. */
function seedChain(n) {
  const keys = C.chainKeys();
  let prev = C.GENESIS_HASH;
  for (let seq = 1; seq <= n; seq++) {
    const entry = {
      v: 1,
      seq,
      at: new Date(NOW - (n - seq) * 1000).toISOString(),
      type: "schedule.move",
      actor: { email: STAFF, uid: `uid-${STAFF}`, role: "editor", kind: "user" },
      ip: null,
      ipSource: "missing",
      device: { id: null, idStatus: "missing", ua: "", browser: "unknown", browserVersion: "", os: "unknown", deviceType: "other" },
      requestId: `s-${seq}`,
      route: "/api/terms/t1/runs/r1/versions",
      method: "POST",
      target: { termId: "t1", student: "x00000001" },
      details: { i: seq },
      prevHash: prev,
      keyId: keys.signing.id,
    };
    const hash = C.entryHash(entry, keys.signing.key);
    env.db.seed(entryPath(seq), { ...entry, hash });
    prev = hash;
  }
  env.db.seed(C.HEAD_DOC, { seq: n, hash: prev, keyId: keys.signing.id, day: C.chainDay(NOW), dayCount: 0, dayActors: {}, deniedToday: 0 });
}
const MARK = "EDITED-IN-THE-CONSOLE";
/** The first press's own audit.verified entry (#11 after the 10 seeded): after its checkpoint (#10), so the next
 *  ordinary press walks it. An entry at or behind the checkpoint is found by a walk from the first entry only. */
const AFTER = 11;
/** An entry edited in the database console after it was written (a field added to its details; its hash no longer fits). */
const tamper = (seq) => {
  const e = env.db.read(entryPath(seq));
  env.db.seed(entryPath(seq), { ...e, details: { ...e.details, note: MARK } });
};
const press = () => fx.call(R.verify, "POST", { email: OWNER, body: {}, path: "/api/owner/audit/verify" }, env);
const banner = (email = OWNER) => fx.call(R.alert, "GET", { email, path: "/api/owner/audit/alert" }, env);
const alertDoc = () => env.db.read(A.ALERT_DOC);
const verified = () => chain(env).filter((e) => e.type === "audit.verified");
const kinds = (r) => r.json.problems.map((p) => `${p.seq}:${p.kind}`);
// ---------- the pure parts ----------
const fail = (at, problems = [{ seq: 4, kind: "hash" }], chainOk = false, full = false) => ({ ok: false, chainOk, full, lastFullAt: null, problems, at });
const pass = (at, lastFullAt) => ({ ok: true, chainOk: true, full: false, lastFullAt, problems: [], at });
const T1 = "2026-10-26T15:00:00.000Z";
const T2 = "2026-10-26T16:00:00.000Z";
const T3 = "2026-10-26T17:00:00.000Z";

test("failureIdOf: the same problems in any order are one failure; the head's moving number is left out; another entry is another failure", () => {
  const a = A.failureIdOf([{ seq: 3, kind: "hash" }, { seq: 9, kind: "gap" }]);
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.equal(A.failureIdOf([{ seq: 9, kind: "gap" }, { seq: 3, kind: "hash" }]), a);
  assert.equal(A.failureIdOf([{ seq: 11, kind: "head" }]), A.failureIdOf([{ seq: 12, kind: "head" }]), "each press moves the head");
  assert.notEqual(A.failureIdOf([{ seq: 4, kind: "hash" }]), A.failureIdOf([{ seq: 5, kind: "hash" }]));
  assert.notEqual(A.failureIdOf([{ seq: 0, kind: "checkpoint", state: "bad" }]), A.failureIdOf([{ seq: 0, kind: "checkpoint", state: "unsigned" }]));
});

test("nextAlert: opens, keeps when it opened, escalates once, pins the next walk where a problem in the entries was found, and clears only after a whole walk begun at or after the latest failure", () => {
  const opened = A.nextAlert(null, fail(T1));
  assert.deepEqual([opened.change, opened.doc.open, opened.doc.failedAt, opened.doc.lastFailedAt, opened.doc.severity, opened.doc.problems], ["opened", true, T1, T1, "chain", 1]);
  // the same failure again: still open, when it opened kept
  const again = A.nextAlert(opened.doc, fail(T2));
  assert.deepEqual([again.change, again.doc.failedAt, again.doc.lastFailedAt], ["still_open", T1, T2]);
  // a checkpoint-only alert that turns into a problem in the entries: the worst seen while open, never back down
  const cp = A.nextAlert(null, fail(T1, [{ seq: 0, kind: "checkpoint", state: "bad" }], true));
  assert.equal(cp.doc.severity, "checkpoint");
  const worse = A.nextAlert(cp.doc, fail(T2));
  assert.deepEqual([worse.doc.severity, worse.doc.failedAt], ["chain", T1]);
  assert.equal(A.nextAlert(worse.doc, fail(T3, [{ seq: 0, kind: "checkpoint", state: "bad" }], true)).doc.severity, "chain", "the worst seen while open");
  // pinned (security T1.9): a problem in the entries found resuming after the checkpoint pins the next walk
  // there; one found on a walk from the first entry, or a checkpoint-only one (a fresh checkpoint is stored), doesn't
  assert.deepEqual([opened.doc.pinned, again.doc.pinned], [true, true]);
  assert.equal(A.nextAlert(null, fail(T1, undefined, false, true)).doc.pinned, false, "found on a walk from the first entry");
  assert.equal(cp.doc.pinned, false, "the checkpoint alone");
  // the first passing check unpins it (where the failure was found is clean again) and changes nothing else
  const unpinned = A.nextAlert(again.doc, pass(T3, T1));
  assert.deepEqual(unpinned, { doc: { ...again.doc, pinned: false }, change: "none" });
  // clearing: only a passing check whose last whole walk began at or after the latest failure
  const open = unpinned.doc; // lastFailedAt T2
  assert.deepEqual(A.nextAlert(open, pass(T3, T1)), { doc: null, change: "none" }, "a whole walk from before the failure clears nothing");
  assert.deepEqual(A.nextAlert(open, pass(T3, null)), { doc: null, change: "none" });
  const cleared = A.nextAlert(open, pass(T3, T2));
  assert.deepEqual([cleared.change, cleared.doc.open, cleared.doc.clearedAt, cleared.doc.failedAt, cleared.doc.pinned], ["cleared", false, T3, T1, false]);
  assert.deepEqual(A.nextAlert(cleared.doc, pass(T3, T3)), { doc: null, change: "none" }, "nothing to clear");
  // a new failure after a clear is a new alert
  const reopened = A.nextAlert(cleared.doc, fail(T3));
  assert.deepEqual([reopened.change, reopened.doc.failedAt], ["opened", T3]);
  // a hand-edited doc opens nothing; the view carries counts and times only; an older doc's `mail` is ignored
  assert.equal(A.parseAlert({ open: true }), null);
  assert.equal(A.parseAlert(null), null);
  assert.deepEqual(A.alertViewOf(null), { open: false, failedAt: null, lastFailedAt: null, clearedAt: null, problems: 0, severity: null });
  assert.deepEqual(Object.keys(A.alertViewOf(opened.doc)).sort(), ["clearedAt", "failedAt", "lastFailedAt", "open", "problems", "severity"]);
  assert.deepEqual(A.parseAlert(JSON.parse(JSON.stringify(opened.doc))), opened.doc, "what is stored reads back the same");
  assert.deepEqual(A.parseAlert({ ...opened.doc, mail: { state: "sent", failureId: "x", at: T1 } }), opened.doc, "a doc from before the app stopped sending email");
});

test("fullWalkDue with `after` (the open alert's latest failure): a whole walk that began before it is due again; one at or after it is not", () => {
  const at = Date.parse(T2);
  assert.equal(C.fullWalkDue(T2, at + HOUR), false);
  assert.equal(C.fullWalkDue(T1, at + HOUR, T2), true, "began before the failure");
  assert.equal(C.fullWalkDue(T2, at + HOUR, T2), false, "began with it");
  assert.equal(C.fullWalkDue(T3, at + 3 * HOUR, T2), false, "began after it");
  assert.equal(C.fullWalkDue(T1, at + HOUR, null), false, "no alert: only the 7 days");
  assert.equal(C.fullWalkDue(T1, at + HOUR, "not a date"), false);
});

test("the words: the banner is plain, names no entry and no address", () => {
  assert.equal(T.integrityBanner("2026-10-27T03:30:00.000Z"), "The activity record failed its integrity check on Oct 26, 2026. Open Settings › System.", "the Eastern date");
  assert.equal(T.integrityBannerLead(T1), "The activity record failed its integrity check on Oct 26, 2026.");
  assert.ok(!("alertEmailLine" in T) && !("integrityAlertEmail" in T), "no email words remain (the app sends none)");
});

// ---------- through the routes ----------
test("a tampered entry: Check now opens the alert; the owner's banner state is true; everyone else is refused exactly as before and /api/me says nothing", async () => {
  fresh();
  const first = await press();
  assert.equal(first.status, 200, first.text);
  assert.deepEqual([first.json.ok, first.json.alert.open], [true, false]);
  assert.deepEqual((await banner()).json, A.alertViewOf(null), "no alert: the banner state is false");
  const callers = [
    ["signed out", null],
    ["a stored super admin", SA],
    ["an admin", LEAD],
    ["an editor", EDIT],
    ["an advisor", ADV],
    ["an outsider", OUT],
  ];
  const refusals = async () => Promise.all(callers.map(async ([, email]) => {
    const r = await fx.call(R.alert, "GET", { email: email ?? undefined, path: "/api/owner/audit/alert" }, env);
    return [r.status, r.text];
  }));
  const before = await refusals();
  assert.deepEqual(before.map(([s]) => s), [401, 403, 403, 403, 403, 403]);
  assert.equal(JSON.parse(before[1][1]).error, "Only the App owner or a co-owner can do this."); // round 9: shared with co-owners
  tamper(AFTER);
  env.clock.advance(HOUR);
  const r = await press();
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.ok, r.json.chainOk, kinds(r)], [false, false, [`${AFTER}:hash`]]);
  const at = new Date(NOW + HOUR).toISOString();
  assert.deepEqual(r.json.alert, { open: true, failedAt: at, lastFailedAt: at, clearedAt: null, problems: 1, severity: "chain" });
  // the owner's banner state, from the server
  const own = await banner();
  assert.equal(own.status, 200, own.text);
  assert.deepEqual(own.json, r.json.alert);
  assert.equal(own.headers.get("cache-control"), "no-store");
  assert.equal(T.integrityBanner(own.json.failedAt), "The activity record failed its integrity check on Oct 26, 2026. Open Settings › System.");
  // everyone else: the same refusal, word for word, as before the alert existed
  assert.deepEqual(await refusals(), before, "nobody else learns of it");
  for (const email of [SA, LEAD, ADV]) {
    const me = await fx.call(R.me, "GET", { email, path: "/api/me" }, env);
    assert.equal(me.status, 200, me.text);
    assert.ok(!/integrity|audit_alert|"alert"/i.test(me.text), `${email}: /api/me says nothing about it`);
  }
  // the stored alert holds times, counts and an identity: no entry contents, no address from the record
  const stored = JSON.stringify(alertDoc());
  for (const s of [MARK, STAFF, "x00000001", "schedule.move"]) assert.ok(!stored.includes(s), `the alert holds no ${s}`);
  assert.ok(!own.text.includes(MARK) && !own.text.includes(STAFF));
  // the check records what it did to the alert; a second press of the same failure keeps it open
  env.clock.advance(HOUR);
  const again = await press();
  assert.deepEqual([again.json.ok, again.json.alert.open, again.json.alert.failedAt, again.json.alert.lastFailedAt], [false, true, at, new Date(NOW + 2 * HOUR).toISOString()]);
  assert.deepEqual(verified().map((e) => e.details.alert), ["none", "opened", "still_open"]);
});

test("a passing check of the whole record clears the banner; while the alert is open the press after a failure resumes where it was found, and once that passes presses walk from the first entry", async () => {
  fresh();
  const first = await press(); // a walk from #1 over 10 entries; the checkpoint is #10, its own entry #11 comes after
  assert.deepEqual([first.json.ok, first.json.full, first.json.verifiedThrough], [true, true, 10]);
  const original = env.db.read(entryPath(11));
  tamper(11); // after the checkpoint: the next ordinary press walks it
  env.clock.advance(HOUR);
  const found = await press();
  assert.deepEqual([found.json.ok, found.json.full, found.json.from, kinds(found)], [false, false, 10, ["11:hash"]], "an ordinary press from the checkpoint finds it");
  assert.equal((await banner()).json.open, true);
  // still tampered: the next press resumes after the checkpoint again (pinned), finds it again, nothing cleared
  env.clock.advance(HOUR);
  const pinned = await press();
  assert.deepEqual([pinned.json.ok, pinned.json.full, pinned.json.from, kinds(pinned), pinned.json.alert.open], [false, false, 10, ["11:hash"], true]);
  // the entry put back as it was: the next press resumes there, passes and unpins; the banner stays
  env.db.seed(entryPath(11), original);
  env.clock.advance(HOUR);
  const there = await press();
  assert.deepEqual([there.json.ok, there.json.full, there.json.from, there.json.alert.open], [true, false, 10, true]);
  assert.deepEqual([alertDoc().pinned, verified().at(-1).details.alert], [false, "none"]);
  // so the next press walks the whole record from #1, passes, and clears the alert
  env.clock.advance(HOUR);
  const passed = await press();
  assert.deepEqual([passed.json.ok, passed.json.full, passed.json.fullDone, passed.json.from], [true, true, true, 0]);
  const cleared = new Date(NOW + 4 * HOUR).toISOString();
  assert.deepEqual([passed.json.alert.open, passed.json.alert.clearedAt], [false, cleared]);
  const own = await banner();
  assert.deepEqual([own.json.open, own.json.clearedAt], [false, cleared], "the banner state is false again");
  assert.equal(verified().at(-1).details.alert, "cleared");
  // and the next press is an ordinary one again: from the checkpoint, nothing forced
  env.clock.advance(HOUR);
  const quiet = await press();
  assert.deepEqual([quiet.json.ok, quiet.json.full, quiet.json.alert.open, verified().at(-1).details.alert], [true, false, false, "none"]);
});

test("while the alert is open no press answers 'verified' over the entry that failed: a problem past #2,000 found from the checkpoint keeps every later press there, the 7-day re-check included; once it is put right the whole record is walked from #1 and the alert clears", async () => {
  // 3,100 entries, a signed checkpoint at #3,000 whose last whole walk began an hour ago, #3,005 edited
  fresh(3_100);
  const recent = new Date(NOW - HOUR).toISOString();
  env.db.seed(C.VERIFY_DOC, C.signCheckpoint({ seq: 3_000, hash: env.db.read(entryPath(3_000)).hash, at: recent, by: OWNER, lastFullAt: recent, full: null }, C.chainKeys()));
  const original = env.db.read(entryPath(3_005));
  tamper(3_005);
  const shape = (r) => [r.json.ok, r.json.full, r.json.from, kinds(r), r.json.alert.open, T.verifyTone(r.json)];
  const stillWrong = [false, false, 3_000, ["3005:hash"], true, "bad"];
  for (let i = 1; i <= 3; i++) {
    env.clock.advance(HOUR);
    const r = await press();
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(shape(r), stillWrong, `press ${i}: the same entry again, never "verified" for #1-#2,000 instead`);
  }
  // the 7-day re-check falls due while it is still wrong: the press stays where the problem is
  env.clock.set(Date.parse(recent) + C.FULL_WALK_MS + HOUR);
  assert.deepEqual(shape(await press()), stillWrong, "the weekly walk from #1 waits until that entry passes");
  assert.equal((await banner()).json.open, true);
  assert.ok(verified().every((e) => e.details.ok === false), "no audit.verified entry says ok while it is still wrong");
  // put right: the press there passes (the alert stays open), then the whole record from #1 (2 presses) clears it
  env.db.seed(entryPath(3_005), original);
  env.clock.advance(HOUR);
  const there = await press();
  assert.deepEqual([there.json.ok, there.json.full, there.json.from, there.json.alert.open], [true, false, 3_000, true]);
  env.clock.advance(HOUR);
  const start = await press();
  assert.deepEqual([start.json.ok, start.json.full, start.json.from, start.json.more, start.json.alert.open], [true, true, 0, true, true]);
  env.clock.advance(HOUR);
  const done = await press();
  assert.deepEqual([done.json.ok, done.json.full, done.json.from, done.json.fullDone, done.json.alert.open], [true, true, 2_000, true, false]);
  assert.deepEqual(verified().map((e) => e.details.alert), ["opened", "still_open", "still_open", "still_open", "none", "none", "cleared"]);
});

test("what a press costs: a quiet press reads exactly one more document than before (the alert record) and writes nothing more; the banner's ask is 3 reads", async () => {
  fresh();
  assert.equal((await press()).json.ok, true);
  env.clock.advance(HOUR);
  const quiet = await meter(env, () => press());
  // the walk: the head, the checkpoint and the one new entry (3); auth (2); the entry's head read (1); the alert (1)
  assert.deepEqual([quiet.result.json.walked, quiet.reads, quiet.writes], [1, 7, 3]);
  assert.ok(!quiet.written.includes(A.ALERT_DOC), "a quiet press never writes the alert");
  const ask = await meter(env, () => banner());
  assert.deepEqual([ask.reads, ask.writes], [3, 0]);
  tamper(4);
  env.clock.set(NOW + 8 * 24 * HOUR); // the weekly walk from #1 finds it
  const entries = chain(env).length;
  const failing = await meter(env, () => press());
  assert.equal(failing.result.json.ok, false);
  // the walk (the head, the checkpoint, every entry), auth, the entry's head read, and the alert's ALERT_READS_MAX
  assert.ok(failing.reads <= 2 + entries + 2 + 1 + A.ALERT_READS_MAX, `${failing.reads} reads`);
  assert.ok(failing.written.includes(A.ALERT_DOC));
  assert.ok(!failing.written.includes(C.VERIFY_DOC), "a problem still moves no checkpoint");
});

test("what a failing press costs: 2,000 entries walked, 2,007 reads; SECURITY.md and API_CONTRACT say those numbers", async () => {
  // 2,100 entries, a signed checkpoint at #10 whose last whole walk began an hour ago, #500 edited: the press walks
  // #11-#2,010 and finds it
  fresh(2_100);
  const recent = new Date(NOW - HOUR).toISOString();
  env.db.seed(C.VERIFY_DOC, C.signCheckpoint({ seq: 10, hash: env.db.read(entryPath(10)).hash, at: recent, by: OWNER, lastFullAt: recent, full: null }, C.chainKeys()));
  tamper(500);
  const BASE = 2_005; // the walk's 2,002 (the head, the checkpoint, 2,000 entries), auth 2, the entry's head read
  const failing = await meter(env, () => press());
  assert.deepEqual([failing.result.json.walked, kinds(failing.result), failing.result.json.alert.open], [2_000, ["500:hash"], true]);
  assert.equal(failing.reads, BASE + A.ALERT_READS_MAX, "the alert twice");
  assert.equal(env.db.list("email_log").length, 0, "nothing is sent or logged as sent");
  // the docs state the same numbers (whitespace aside: the lines wrap)
  const doc = (p) => readFileSync(new URL(`../../docs/${p}`, import.meta.url), "utf8").replace(/\s+/g, " ");
  const n = (x) => x.toLocaleString("en-US");
  assert.ok(doc("SECURITY.md").includes(`at most ${n(BASE + A.ALERT_READS_MAX)} on a press that can change that alert`), "SECURITY.md: a press that can change the alert");
  assert.ok(doc("API_CONTRACT.md").includes(`at most ${A.ALERT_READS_MAX} on a press that can change it`), "API_CONTRACT: a press that can change the alert");
});

test("the shell mounts the banner for owner powers only (round 9: the App owner and the co-owners), in one line; the banner asks the server and follows Check now; the route files hold handlers only", () => {
  const shell = readFileSync(new URL("../components/AppShell.tsx", import.meta.url), "utf8");
  assert.match(shell, /^import \{ IntegrityBanner \} from "\.\/IntegrityBanner";$/m);
  const mounts = shell.split("\n").filter((l) => l.includes("<IntegrityBanner"));
  assert.equal(mounts.length, 1);
  assert.match(mounts[0], /^\s*\{ownerPowers && <IntegrityBanner \/>/);
  const bannerSrc = readFileSync(new URL("../components/IntegrityBanner.tsx", import.meta.url), "utf8");
  assert.match(bannerSrc, /api\.getIntegrityAlert\(\)/);
  assert.match(bannerSrc, /addEventListener\(INTEGRITY_ALERT_EVENT/);
  assert.match(bannerSrc, /href="\/settings#system"/);
  assert.match(bannerSrc, /if \(!alert\?\.open \|\| !alert\.failedAt\) return null;/);
  const panel = readFileSync(new URL("../app/(app)/settings/SystemPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /window\.dispatchEvent\(new CustomEvent\(INTEGRITY_ALERT_EVENT, \{ detail: r\.alert \}\)\)/);
  const settings = readFileSync(new URL("../app/(app)/settings/page.tsx", import.meta.url), "utf8");
  assert.match(settings, /<div id="system" className="stack">\s*<SystemPanel \/>/, "the banner's link lands on the System panel");
  for (const p of ["owner/audit/verify", "owner/audit/alert"]) {
    const src = readFileSync(new URL(`${p}/route.ts`, API), "utf8");
    assert.match(src, /requireOwnerPowers\(req\)/, p); // round 9: the App owner or a co-owner
    assert.ok(!/adminDb|appendAudit|verifyChain|sendMail|runTransaction/.test(src), `${p}: no logic in the route file`);
  }
});
