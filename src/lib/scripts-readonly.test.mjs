// node --test src/lib/scripts-readonly.test.mjs — round 6 §3.6 and §2.7: the two Admin SDK scripts' cores, run
// against the in-memory Firestore (test-firestore.mjs) the way the CLI runs them against the real one.
//   scripts/audit-export.mjs  read-only: zero writes, every entry exported as stored, the same problems the owner's
//                             [Check now] finds, plus what only an outside copy can tell (the checkpoint, an earlier
//                             export); refuses without --out, over an existing file, and without the key.
//   scripts/owner-reset.mjs   the break-glass: every refusal changes nothing; a reset is one transaction with its
//                             owner.break_glass entry, removes the new owner's row, moves the old owner's workspaces,
//                             cancels a pending transfer, and the app then treats the new account as the owner.
//   scripts/backup-export.mjs read-only (security T1.7): zero writes and an unchanged store; the read estimate is
//                             what the walk reads; the encrypted file decrypts to exactly the stored documents of the
//                             chosen collections; --runs head and --terms narrow it; a large walk needs --yes. Its
//                             file format and command line: backup-export.test.mjs.
// Synthetic addresses only (example.edu / example.org / school.edu, as in the fixture).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { assertChainOk, chain, head, meter, snapshot, assertUnchanged } = await import("./chain-test.mjs");
const C = await import("./audit-chain.ts");
const O = await import("./owner.ts");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { runWithRequestContext } = await import("./request-context.ts");
const { personalApprovedExemptionsRef, personalExemptionAnswersRef } = await import("./personal-exemptions.ts");
const EXPORT = await import("../../scripts/audit-export.mjs");
const RESET = await import("../../scripts/owner-reset.mjs");
const BACKUP = await import("../../scripts/backup-export.mjs");
const BFMT = await import("../../scripts/backup-format.mjs");
const { Refusal, scriptContext } = await import("../../scripts/admin-target.mjs");

const API = new URL("../app/api/", import.meta.url);
const R = {
  me: await import(new URL("me/route.ts", API).href),
  transfer: await import(new URL("owner/transfer/route.ts", API).href),
  terms: await import(new URL("terms/route.ts", API).href),
};
const SCRIPTS = fileURLToPath(new URL("../../scripts/", import.meta.url));

const T0 = Date.UTC(2026, 9, 23, 15, 0, 0); // Oct 23, 2026, 11:00 AM ET
const H = 60 * 60 * 1000;
const OWNER = fx.SUPER; // owner@example.edu
const ERIN = fx.ERIN; // erin@school.edu: admin, owns ws1
const NEXT = "successor@example.edu"; // signed in once, no row
const SCRIPT_ACTOR = { email: "project-owner@example.org", uid: "", role: null, kind: "script" };

let env;
const keys = () => C.parseChainKeys(process.env.AUDIT_HMAC_KEYS);
const call = (mod, method, opts) => fx.call(mod, method, opts, env);

/** The fixture plus the owner's own workspace (wsO, which they own) and a few chain entries from real sign-ins. */
async function fresh({ signIns = true } = {}) {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.clock.set(T0);
  O.forgetPending();
  forgetWorkspaces();
  env.seed("workspaces/wsO", { name: "owner's workspace", ownerEmail: OWNER, createdAt: fx.past(100), createdBy: OWNER });
  env.seed(`workspaces/wsO/members/${OWNER}`, { role: "owner", invitedBy: OWNER, createdAt: fx.past(100) });
  env.seed(`workspaces/ws1/members/${OWNER}`, { role: "admin", invitedBy: ERIN, createdAt: fx.past(50) }); // a member, not the owner
  env.seed(`users/${OWNER}`, { personalWorkspaceId: "wsO", workspaceIds: ["wsO", "ws1"], createdAt: fx.past(100), updatedAt: fx.past(100) });
  for (const e of [OWNER, ERIN, fx.ED, NEXT]) {
    env.token(e); // a Firebase account that has signed in
    forgetNoAccess(e);
  }
  if (signIns) {
    for (const e of [OWNER, ERIN, fx.ED]) {
      const r = await call(R.me, "GET", { email: e, path: "/api/me" });
      assert.equal(r.status, 200, r.text);
    }
  }
}

/** Some entries straight through the chain module (the app's own append), so a test controls how many there are. */
async function appendSome(n) {
  for (let i = 0; i < n; i++) await C.appendAuditNow(SCRIPT_ACTOR, { type: "data.export", target: { file: `f${i}.xlsx` }, details: { i } });
}

/** Run the export core, collecting the JSONL text. */
async function runExport(opts = {}) {
  let text = "";
  const m = await meter(env, () => EXPORT.exportChain({ db: env.db, keys: keys(), write: (t) => (text += t), pageSize: 4, ...opts }));
  return { ...m.result, text, measuredReads: m.reads, measuredWrites: m.writes };
}

const kinds = (problems) => problems.map((p) => `${p.seq}:${p.kind}`).sort();

// ---------- scripts/audit-export.mjs ----------
test("audit-export: the whole chain, as stored, in sequence order, verified, with ZERO database writes", async () => {
  await fresh();
  await appendSome(10);
  const entries = assertChainOk(env, "before the export");
  const before = snapshot(env);
  const r = await runExport();
  assert.equal(r.measuredWrites, 0, "the export writes nothing");
  assertUnchanged(before, env, "after the export");
  assert.equal(r.ok, true, JSON.stringify(r.problems));
  assert.equal(r.count, entries.length);
  assert.equal(r.first, 1);
  assert.equal(r.last, entries.length);
  assert.equal(r.headSeq, entries.length);
  const lines = r.text.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, entries.length);
  lines.forEach((line, i) => {
    const { id, ...stored } = entries[i];
    assert.equal(id, C.seqId(line.seq));
    assert.deepEqual(line, stored, `entry #${i + 1} exported exactly as stored`);
  });
  // reads: the checkpoint, every entry (pages of 4, the last one short), the head
  assert.equal(r.reads, r.measuredReads);
  assert.equal(r.reads, 1 + entries.length + 1);
  console.log(`# measured: audit-export of ${entries.length} entries in pages of 4: ${r.reads} reads, ${r.measuredWrites} writes (per entry 1 read; +2 for the checkpoint and the head)`);
  // the summary names counts and entry numbers only
  const summary = EXPORT.summaryLines(r, "/tmp/chain.jsonl").join("\n");
  assert.match(summary, /13 entries \(#1 to #13\)/);
  assert.match(summary, /0 writes/);
  for (const e of [OWNER, ERIN, fx.ED, "f1.xlsx", "auth.sign_in"]) assert.ok(!summary.includes(e), `the summary never shows ${e}`);
});

test("audit-export finds what the owner's [Check now] finds (an edited entry, a deleted entry, a swapped order), still writing nothing", async () => {
  const cases = {
    "an edited field": (es) => env.seed(`audit_chain/${es[4].id}`, { ...strip(es[4]), details: { i: 99 } }),
    "a deleted entry": (es) => env.db.unseed(`audit_chain/${es[6].id}`),
    "a swapped order": (es) => {
      env.seed(`audit_chain/${es[7].id}`, { ...strip(es[8]), seq: es[7].seq });
      env.seed(`audit_chain/${es[8].id}`, { ...strip(es[7]), seq: es[8].seq });
    },
    "a tail rewritten without the key": (es) => {
      const forged = C.parseChainKeys(`t1:${"ef".repeat(32)}`); // the right key id, the wrong key
      let prev = es[9].hash;
      for (const e of es.slice(10)) {
        const entry = { ...strip(e), prevHash: prev, details: { forged: true } };
        delete entry.hash;
        const hash = C.entryHash(entry, forged.signing.key);
        env.seed(`audit_chain/${e.id}`, { ...entry, hash });
        prev = hash;
      }
      env.seed(C.HEAD_DOC, { ...env.db.read(C.HEAD_DOC), hash: prev });
    },
  };
  for (const [what, tamper] of Object.entries(cases)) {
    await fresh();
    await appendSome(10);
    tamper(chain(env));
    const r = await runExport();
    assert.equal(r.measuredWrites, 0, `${what}: no writes`);
    assert.equal(r.ok, false, `${what}: found`);
    const inApp = await C.verifyChain(env.db, keys(), { checkpoint: null, max: 10_000 });
    assert.deepEqual(kinds(r.problems), kinds(inApp.problems), `${what}: the same problems as verifyChain`);
    for (const p of r.problems) assert.match(EXPORT.exportProblemSentence(p), /^(Entry #|The newest entries)/);
  }
});

test("audit-export: deleting the newest entries with the head is invisible to a walk, and shows against the checkpoint or an earlier export", async () => {
  await fresh();
  await appendSome(10);
  let earlier = "";
  await EXPORT.exportChain({ db: env.db, keys: keys(), write: (t) => (earlier += t) });
  const es = chain(env);
  const keep = es[es.length - 3]; // drop the last two entries and point the head at what's left (no key needed)
  for (const e of es.slice(-2)) env.db.unseed(`audit_chain/${e.id}`);
  env.seed(C.HEAD_DOC, { ...env.db.read(C.HEAD_DOC), seq: keep.seq, hash: keep.hash });
  const plain = await runExport();
  assert.equal(plain.ok, true, "a consistent tail deletion is not detectable by a walk alone (the honest limit)");
  // against an earlier export
  const compareWith = EXPORT.lastOfExport(earlier);
  assert.equal(compareWith.seq, es[es.length - 1].seq);
  const vs = await runExport({ compareWith });
  assert.deepEqual(kinds(vs.problems), [`${compareWith.seq}:export`]);
  assert.equal(vs.measuredWrites, 0);
  // against the in-app checkpoint (the owner's [Check now] had verified through the old last entry; signed, as the
  // route writes it since round 6.1 fix 2)
  const last = es[es.length - 1];
  env.seed(C.VERIFY_DOC, signedCheckpoint(last.seq, last.hash));
  const vsCp = await runExport();
  assert.deepEqual(kinds(vsCp.problems), [`${last.seq}:checkpoint`]);
  assert.match(EXPORT.exportProblemSentence(vsCp.problems[0]), /where the last in-app check stopped/);
  // and an intact chain with a checkpoint that matches is fine
  await fresh();
  await appendSome(3);
  const h = head(env);
  env.seed(C.VERIFY_DOC, signedCheckpoint(h.seq, h.hash));
  const fine = await runExport();
  assert.equal(fine.ok, true, JSON.stringify(fine.problems));
  assert.equal(fine.checkpoint.seq, h.seq);
  assert.equal(fine.checkpoint.state, "valid");
  assert.match(EXPORT.summaryLines(fine, "/tmp/fine.jsonl").join("\n"), /The in-app checkpoint is at #\d+ \(signed\)\./);
});

/** A checkpoint as the route stores it (round 6.1 fix 2): every field signed with the app's key. */
const signedCheckpoint = (seq, hash, extra = {}) => C.signCheckpoint({ seq, hash, at: new Date(T0).toISOString(), by: OWNER, lastFullAt: new Date(T0).toISOString(), full: null, ...extra }, keys());

test("audit-export: an in-app checkpoint the app's key didn't sign (the round 6 doc, a wrong signature, an unknown key id) is reported plainly as checkpoint_unsigned, still with zero writes", async () => {
  await fresh();
  await appendSome(4);
  const h = head(env);
  const body = { seq: h.seq, hash: h.hash, at: new Date(T0).toISOString(), by: OWNER, lastFullAt: null, full: null };
  for (const [doc, state, why] of [
    [{ seq: h.seq, hash: h.hash, at: body.at, by: OWNER }, "unsigned", /it has no signature/],
    [{ ...C.signCheckpoint(body, keys()), sig: "ab".repeat(32) }, "bad", /its signature doesn't match/],
    [C.signCheckpoint(body, C.parseChainKeys(`zz:${"cd".repeat(32)}`)), "unknown_key", /a key not in AUDIT_HMAC_KEYS/],
  ]) {
    env.seed(C.VERIFY_DOC, doc);
    const before = snapshot(env);
    const r = await runExport();
    assert.equal(r.measuredWrites, 0, `${state}: no writes`);
    assertUnchanged(before, env, state);
    assert.equal(r.ok, false, state);
    assert.deepEqual(kinds(r.problems), [`${h.seq}:checkpoint_unsigned`], state);
    assert.equal(r.problems[0].state, state);
    assert.equal(r.checkpoint.state, state);
    const sentence = EXPORT.exportProblemSentence(r.problems[0]);
    assert.match(sentence, /^The in-app checkpoint \(at entry #\d+\) isn't signed by the app's key: /, state);
    assert.match(sentence, why, state);
    assert.match(sentence, /the app's next Check now ignores it and starts from the first entry\.$/);
    assert.match(EXPORT.summaryLines(r, "/tmp/x.jsonl").join("\n"), /The in-app checkpoint is at #\d+ \(NOT signed by the app's key\)\./);
    for (const secret of [OWNER, h.hash]) assert.ok(!sentence.includes(secret), `never ${secret}`);
  }
  // an unsigned checkpoint whose entry was ALSO changed since reports both
  env.seed(C.VERIFY_DOC, { seq: h.seq, hash: "f".repeat(64), at: body.at, by: OWNER });
  const both = await runExport();
  assert.deepEqual(kinds(both.problems), [`${h.seq}:checkpoint`, `${h.seq}:checkpoint_unsigned`]);
  assert.equal(both.measuredWrites, 0);
  // and the signed one the route writes while a re-check from the first entry is in progress is fine
  env.seed(C.VERIFY_DOC, signedCheckpoint(h.seq, h.hash, { full: { seq: 2, hash: chain(env)[1].hash, startedAt: body.at } }));
  const walking = await runExport();
  assert.equal(walking.ok, true, JSON.stringify(walking.problems));
});

test("audit-export --since: only the entries after an earlier export, linked from its last entry, for a few reads", async () => {
  await fresh();
  await appendSome(6);
  let earlier = "";
  await EXPORT.exportChain({ db: env.db, keys: keys(), write: (t) => (earlier += t) });
  const since = EXPORT.lastOfExport(earlier);
  await appendSome(5);
  const r = await runExport({ since });
  assert.equal(r.measuredWrites, 0);
  assert.equal(r.ok, true, JSON.stringify(r.problems));
  assert.equal(r.count, 5);
  assert.equal(r.first, since.seq + 1);
  assert.equal(r.last, head(env).seq);
  assert.equal(r.reads, 1 + 1 + 5 + 1, "the checkpoint, the earlier export's last entry, the 5 new entries, the head");
  console.log(`# measured: audit-export --since with 5 new entries: ${r.reads} reads, ${r.measuredWrites} writes (a full export of the same chain: ${head(env).seq + 2})`);
  assert.match(EXPORT.summaryLines(r, "/tmp/new.jsonl")[0], new RegExp(`^5 entries after #${since.seq} `));
  // the two files together are the whole chain, in order
  const all = `${earlier}${r.text}`.trim().split("\n").map((l) => JSON.parse(l).seq);
  assert.deepEqual(all, Array.from({ length: head(env).seq }, (_, i) => i + 1));
  // the earlier export's last entry changed since, or a new entry tampered: both found
  const es = chain(env);
  env.seed(`audit_chain/${es[since.seq - 1].id}`, { ...strip(es[since.seq - 1]), details: { i: -1 } });
  env.seed(`audit_chain/${es[since.seq + 1].id}`, { ...strip(es[since.seq + 1]), details: { i: -2 } });
  const bad = await runExport({ since });
  assert.deepEqual(kinds(bad.problems), [`${since.seq + 2}:hash`, `${since.seq}:hash`].sort());
  env.seed(`audit_chain/${es[since.seq - 1].id}`, { ...strip(es[since.seq - 1]), hash: "f".repeat(64) });
  const moved = await runExport({ since });
  assert.ok(kinds(moved.problems).includes(`${since.seq}:export`), JSON.stringify(moved.problems));
  assert.throws(() => EXPORT.parseExportArgs(["--out", "x.jsonl", "--since", "a.jsonl", "--compare", "b.jsonl"]), /not both/);
});

test("audit-export: a missing key is a problem for every entry (nothing verifies without it); entries the app writes during the export are walked too", async () => {
  await fresh();
  await appendSome(2);
  const n = head(env).seq;
  const noKey = await runExport({ keys: null });
  assert.equal(noKey.problems.filter((p) => p.kind === "key").length, n);
  // the app keeps appending while the export runs: the head check is against the newest head, not a false alarm
  await fresh();
  await appendSome(5);
  let appended = false;
  let text = "";
  const r = await EXPORT.exportChain({
    db: env.db,
    keys: keys(),
    pageSize: 4,
    write: async (t) => {
      text += t;
      if (!appended) {
        appended = true;
        await appendSome(6); // a burst of downloads mid-export
      }
    },
  });
  assert.equal(r.ok, true, JSON.stringify(r.problems));
  assert.equal(r.count, head(env).seq);
  assert.equal(text.trim().split("\n").length, head(env).seq);
});

test("audit-export command line: refuses without --out, over an existing file and without AUDIT_HMAC_KEYS in the shell (before connecting anywhere)", () => {
  assert.throws(() => EXPORT.parseExportArgs([]), (err) => err instanceof Refusal && /--out <file> is required/.test(err.message));
  assert.throws(() => EXPORT.parseExportArgs(["--out"]), Refusal);
  assert.throws(() => EXPORT.parseExportArgs(["--out", "x.jsonl", "--force"]), Refusal);
  assert.deepEqual(EXPORT.parseExportArgs(["--out", " x.jsonl ", "--compare", "old.jsonl"]), { help: false, out: "x.jsonl", compare: "old.jsonl", since: null });
  assert.throws(() => EXPORT.lastOfExport(""), Refusal);
  assert.throws(() => EXPORT.lastOfExport("not json\n"), Refusal);
  assert.deepEqual(EXPORT.lastOfExport(`${JSON.stringify({ seq: 1, hash: "a" })}\n${JSON.stringify({ seq: 2, hash: "b" })}\n\n`), { seq: 2, hash: "b", count: 2 });
  const dir = mkdtempSync(join(tmpdir(), "audit-export-"));
  const existing = join(dir, "already.jsonl");
  writeFileSync(existing, "");
  const run = (args, extraEnv = {}) =>
    spawnSync(process.execPath, [join(SCRIPTS, "audit-export.mjs"), ...args], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, ...extraEnv }, timeout: 60_000 });
  const noOut = run([]);
  assert.equal(noOut.status, 2, noOut.stderr);
  assert.match(noOut.stderr, /--out <file> is required/);
  const over = run(["--out", existing], { AUDIT_HMAC_KEYS: process.env.AUDIT_HMAC_KEYS });
  assert.equal(over.status, 2, over.stderr);
  assert.match(over.stderr, /already exists/);
  const noKey = run(["--out", join(dir, "new.jsonl")]);
  assert.equal(noKey.status, 2, noKey.stderr);
  assert.match(noKey.stderr, /set AUDIT_HMAC_KEYS in this shell/);
  const help = run(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Writes nothing to the database/);
});

// ---------- scripts/owner-reset.mjs ----------
const reset = (opts) => RESET.resetOwner({ db: env.db, auth: env.auth, actor: SCRIPT_ACTOR, keys: keys(), now: env.clock.now(), ...opts });

async function refused(opts, pattern, what) {
  const before = snapshot(env);
  const writes = env.db.writes;
  await assert.rejects(reset(opts), (err) => err instanceof Refusal && pattern.test(err.message), what);
  assert.equal(env.db.writes - writes, 0, `${what}: nothing written`);
  assertUnchanged(before, env, what);
}

test("owner-reset refuses, changing nothing: a wrong --confirm, an ineligible --to, no Auth user, unverified, not Google, the same account, no key", async () => {
  await fresh();
  await refused({ confirm: ERIN, to: ERIN }, /--confirm doesn't match the current App owner/, "confirm names someone else");
  await refused({ confirm: "", to: ERIN }, /--confirm doesn't match/, "an empty confirm");
  await refused({ confirm: OWNER, to: "someone@example.com" }, /\.edu Google account/, "not .edu");
  await refused({ confirm: OWNER, to: "x@school.edu.example.com" }, /\.edu Google account/, "a .edu label that isn't the last one");
  await refused({ confirm: OWNER, to: "erin+owner@school.edu" }, /plain address/, "a plus alias");
  await refused({ confirm: OWNER, to: "never@school.edu" }, /signed in to this app before/, "no Firebase Auth user");
  env.token("unverified@school.edu");
  env.authUser("unverified@school.edu", { emailVerified: false });
  await refused({ confirm: OWNER, to: "unverified@school.edu" }, /verified Google account/, "unverified");
  env.token("password@school.edu");
  env.authUser("password@school.edu", { providerData: [{ providerId: "password", uid: "password@school.edu" }] });
  await refused({ confirm: OWNER, to: "password@school.edu" }, /verified Google account/, "not a Google sign-in");
  env.token("never.signed@school.edu");
  env.authUser("never.signed@school.edu", { metadata: { lastSignInTime: null } });
  await refused({ confirm: OWNER, to: "never.signed@school.edu" }, /signed in to this app before/, "an account that never signed in");
  await refused({ confirm: OWNER, to: OWNER }, /already the App owner with this Google account/, "the same account");
  await refused({ confirm: OWNER, to: ERIN, keys: null }, /set AUDIT_HMAC_KEYS/, "no signing key");
});

test("owner-reset refuses on an empty system (that is the bootstrap's job), asks for --confirm none when the record was deleted, and won't undo a transfer that already took effect", async () => {
  await fresh();
  env.db.unseed("system/owner");
  env.db.unseed("system/bootstrap");
  await refused({ confirm: "none", to: ERIN }, /no owner yet: the first owner is set by the one-time bootstrap/, "an empty system");
  await fresh();
  env.db.unseed("system/owner"); // deleted in the console; the tombstone stays
  await refused({ confirm: OWNER, to: ERIN }, /run again with --confirm none/, "a missing record with the old address typed");
  const r = await reset({ confirm: "None", to: ERIN });
  assert.equal(r.newOwner.email, ERIN);
  assert.equal(r.newOwner.previous, null);
  assert.equal(r.newOwner.gen, 1);
  assert.equal(chain(env).at(-2).details.ownerRecordMissing, true);
  assertChainOk(env, "after a reset of a deleted record");
  // a pending transfer whose 48 hours (round 9) are over
  await fresh();
  const init = await call(R.transfer, "POST", { email: OWNER, path: "/api/owner/transfer", body: { action: "initiate", toEmail: ERIN, toEmailConfirm: ERIN } });
  assert.equal(init.status, 201, init.text);
  env.clock.advance(48 * H);
  await refused({ confirm: OWNER, to: NEXT }, /took effect at .*Let it complete/, "a due transfer");
});

test("owner-reset: one transaction makes --to the owner (the row goes, the old owner's workspaces move, owner.break_glass is in the chain) and the app agrees", async () => {
  await fresh();
  const seqBefore = head(env).seq;
  const m = await meter(env, () => runWithRequestContext(scriptContext("scripts/owner-reset.mjs"), () => reset({ confirm: " Owner@Example.EDU ", to: ERIN })));
  const r = m.result;
  console.log(`# measured: owner-reset to a staff admin who gets the old owner's 2 workspaces: ${m.reads} reads, ${m.writes} writes in one transaction (${r.entries} chain entries)`);
  const owner = env.db.read("system/owner");
  assert.equal(owner.email, ERIN);
  assert.equal(owner.uid, env.uidOf(ERIN));
  assert.equal(owner.googleSub, `sub-${ERIN}`);
  assert.equal(owner.gen, 2);
  assert.equal(owner.since.toMillis(), T0);
  assert.deepEqual(owner.previous, { email: OWNER, uid: `uid-${OWNER}` });
  assert.equal(owner.transferId, null);
  assert.equal(owner.pendingEffectiveAt, null);
  assert.equal(owner.pendingTo, null);
  assert.equal(env.db.read(`access/${ERIN}`), undefined, "the new owner has no access row");
  // workspaces: wsO (the old owner's) now belongs to Erin; the old owner is in none; Erin keeps ws1
  assert.equal(env.db.read("workspaces/wsO").ownerEmail, ERIN);
  assert.equal(env.db.read(`workspaces/wsO/members/${ERIN}`).role, "owner");
  assert.equal(env.db.read(`workspaces/wsO/members/${OWNER}`), undefined);
  assert.equal(env.db.read(`workspaces/ws1/members/${OWNER}`), undefined);
  assert.equal(env.db.read(`workspaces/ws1/members/${ERIN}`).role, "owner", "an existing membership is never downgraded");
  assert.deepEqual(env.db.read(`users/${OWNER}`).workspaceIds, []);
  assert.deepEqual(env.db.read(`users/${ERIN}`).workspaceIds.sort(), ["ws1", "wsO"]);
  assert.equal(env.db.read(`users/${ERIN}`).personalWorkspaceId, "ws1", "Erin's own workspace stays her personal one");
  // the chain: break_glass then the removed row, by the script, with the script's route
  const entries = assertChainOk(env, "after the reset").filter((e) => e.seq > seqBefore);
  assert.deepEqual(entries.map((e) => e.type), ["owner.break_glass", "access.removed"]);
  const [bg, removed] = entries;
  assert.deepEqual(bg.actor, SCRIPT_ACTOR);
  assert.equal(bg.route, "scripts/owner-reset.mjs");
  assert.equal(bg.method, "SCRIPT");
  assert.equal(bg.ip, null);
  assert.deepEqual(bg.target, { email: ERIN });
  assert.equal(bg.details.from, OWNER);
  assert.equal(bg.details.gen, 2);
  assert.deepEqual(bg.details.workspacesMoved, ["wsO"]);
  assert.deepEqual(removed.target, { email: ERIN });
  assert.equal(removed.details.previousRole, "admin");
  assert.equal(removed.details.via, "break_glass");
  // the app: Erin is the owner (the owner record matched by uid, address and Google sub), the old owner is told where it went
  forgetNoAccess(ERIN);
  forgetNoAccess(OWNER);
  const erin = await call(R.me, "GET", { email: ERIN, path: "/api/me" });
  assert.equal(erin.status, 200, erin.text);
  assert.equal(erin.json.owner, true);
  assert.equal(erin.json.role, "superadmin");
  const terms = await call(R.terms, "GET", { email: ERIN, path: "/api/terms" });
  assert.equal(terms.status, 200, terms.text);
  const old = await call(R.me, "GET", { email: OWNER, path: "/api/me" });
  assert.equal(old.json.role, null);
  assert.equal(old.json.accessCode, "ownership_transferred");
  assert.equal(old.json.ownershipMovedTo.email, ERIN);
  // after the commit: the old account is signed out everywhere (its token from before is refused), logged
  const oldToken = env.token(OWNER);
  const revoked = await RESET.revokeOld({ db: env.db, auth: env.auth, actor: SCRIPT_ACTOR, keys: keys(), previous: owner.previous, newUid: owner.uid });
  assert.equal(revoked, "revoked");
  const res = await R.me.GET(new Request("http://localhost/api/me", { headers: { authorization: oldToken } }), { params: Promise.resolve({}) });
  assert.equal(res.status, 401);
  assert.equal(chain(env).filter((e) => e.type === "auth.sessions_revoked").at(-1).details.reason, "break_glass");
  // the app sends no email (2026-10-29): the script tells nobody and has nothing to send
  assert.equal("notifyReset" in RESET, false);
  assertChainOk(env, "at the end");
  // and a second run with the old address typed is refused
  await refused({ confirm: OWNER, to: ERIN }, /--confirm doesn't match/, "the old owner's address after the reset");
});

test("owner-reset for a re-created Google account (same address, new uid): the new account becomes the owner, nothing else moves", async () => {
  await fresh();
  env.recreateAccount(OWNER);
  forgetNoAccess(OWNER);
  const mismatch = await call(R.me, "GET", { email: OWNER, path: "/api/me" });
  assert.equal(mismatch.json.role, null, "the re-created account is not the owner");
  assert.equal(mismatch.json.accessCode, "owner_mismatch");
  const before = snapshot(env);
  const m = await meter(env, () => reset({ confirm: OWNER, to: OWNER }));
  const r = m.result;
  assert.equal(m.writes, 3, "the owner record, the entry and the head");
  console.log(`# measured: owner-reset for a re-created account (same address): ${m.reads} reads, ${m.writes} writes (1 chain entry)`);
  assert.equal(r.newOwner.uid, env.uidOf(OWNER));
  assert.notEqual(r.newOwner.uid, `uid-${OWNER}`);
  assert.deepEqual(r.newOwner.previous, { email: OWNER, uid: `uid-${OWNER}` });
  assert.equal(chain(env).at(-1).details.sameAddress, true);
  assertUnchanged(before, env, "a same-address reset", (p) => p === "system/owner" || p === C.HEAD_DOC || p.startsWith(`${C.CHAIN_COLLECTION}/`));
  forgetNoAccess(OWNER);
  const me = await call(R.me, "GET", { email: OWNER, path: "/api/me" });
  assert.equal(me.json.owner, true, me.text);
  assert.equal(await RESET.revokeOld({ db: env.db, auth: env.auth, actor: SCRIPT_ACTOR, keys: keys(), previous: r.newOwner.previous, newUid: r.newOwner.uid }), "revoked");
  assertChainOk(env, "after a same-address reset");
});

test("owner-reset during a transfer's 24 hours cancels it (system:break_glass), and the 24-hour mark then completes nothing", async () => {
  await fresh();
  const init = await call(R.transfer, "POST", { email: OWNER, path: "/api/owner/transfer", body: { action: "initiate", toEmail: ERIN, toEmailConfirm: ERIN } });
  assert.equal(init.status, 201, init.text);
  env.clock.advance(2 * H);
  const m = await meter(env, () => reset({ confirm: OWNER, to: NEXT }));
  const r = m.result;
  console.log(`# measured: owner-reset during a pending transfer, to a new address with no row: ${m.reads} reads, ${m.writes} writes (1 chain entry)`);
  assert.equal(r.pending.id, init.json.transfer.id);
  const t = env.db.read("system/owner_transfer");
  assert.equal(t.status, "cancelled");
  assert.equal(t.cancelledBy, RESET.BREAK_GLASS);
  assert.equal(t.cancelledAt.toMillis(), T0 + 2 * H);
  assert.equal(chain(env).at(-1).details.cancelledTransferId, init.json.transfer.id);
  const owner = env.db.read("system/owner");
  assert.equal(owner.email, NEXT);
  assert.equal(owner.gen, 3, "initiate moved the generation to 2; the reset to 3");
  // past the old effective time: requests complete nothing, the reset owner stays
  env.clock.advance(23 * H);
  forgetNoAccess(ERIN);
  const erin = await call(R.me, "GET", { email: ERIN, path: "/api/me" });
  assert.equal(erin.json.role, "admin", "the cancelled recipient keeps her row");
  forgetNoAccess(NEXT);
  const next = await call(R.me, "GET", { email: NEXT, path: "/api/me" });
  assert.equal(next.json.owner, true, next.text);
  assert.equal(env.db.read("system/owner").email, NEXT);
  assert.equal(env.db.read("system/owner_transfer").status, "cancelled");
  assertChainOk(env, "after the reset and the old mark");
});

test("owner-reset command line: both flags required; no key in the shell refuses before connecting", () => {
  assert.throws(() => RESET.parseResetArgs([]), (err) => err instanceof Refusal && /--confirm and --to are both required/.test(err.message));
  assert.throws(() => RESET.parseResetArgs(["--to", ERIN]), Refusal);
  assert.throws(() => RESET.parseResetArgs(["--confirm", OWNER, "--to", ERIN, "extra"]), Refusal);
  assert.deepEqual(RESET.parseResetArgs(["--confirm", OWNER, "--to", ERIN]), { help: false, confirm: OWNER, to: ERIN });
  const dir = mkdtempSync(join(tmpdir(), "owner-reset-"));
  const run = (args) => spawnSync(process.execPath, [join(SCRIPTS, "owner-reset.mjs"), ...args], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH }, timeout: 60_000 });
  const none = run([]);
  assert.equal(none.status, 2, none.stderr);
  assert.match(none.stderr, /both required/);
  const noKey = run(["--confirm", OWNER, "--to", ERIN]);
  assert.equal(noKey.status, 2, noKey.stderr);
  assert.match(noKey.stderr, /set AUDIT_HMAC_KEYS in this shell/);
  assert.match(noKey.stderr, /nothing was changed/);
});

test("the scripts never take AUDIT_HMAC_KEYS from .env.local", async () => {
  const { loadEnvLocal } = await import("../../scripts/admin-target.mjs");
  const dir = mkdtempSync(join(tmpdir(), "env-local-"));
  const file = join(dir, ".env.local");
  writeFileSync(file, "AUDIT_HMAC_KEYS=local:00\nFIRESTORE_EMULATOR_HOST=127.0.0.1:8080\nALREADY=file\n");
  const target = { ALREADY: "shell" };
  const loaded = loadEnvLocal({ skip: ["AUDIT_HMAC_KEYS"], file, env: target });
  assert.deepEqual(loaded, ["FIRESTORE_EMULATOR_HOST"]);
  assert.deepEqual(target, { ALREADY: "shell", FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" });
});

// ---------- scripts/backup-export.mjs (security T1.7) ----------
const PASS = "test-only passphrase, long enough";
const FAST_KDF = { name: "scrypt", N: 2 ** 14, r: 8, p: 1 }; // the smallest the format accepts: the tests run fast
const TERM_TREE = ["terms"];
const LEAD = "lead@example.edu"; // who made the older run below (any synthetic address)
/** The fixture's workspace admin, read from the store (the owner of workspace ws1). */
const ADMIN = () => env.db.read("workspaces/ws1").ownerEmail;

/** Every document of the store under these top-level collections, by path. */
const storePaths = (tops) => [...env.db.docs.keys()].filter((p) => tops.includes(p.split("/")[0])).sort();

/** Run the backup core against the in-memory store (pages of 3, so paging and the empty last page are exercised). */
async function runBackup(opts = {}) {
  const planned = [];
  const m = await meter(env, () =>
    BACKUP.exportBackup({ db: env.db, passphrase: PASS, kdf: FAST_KDF, pageSize: 3, now: new Date(T0), target: "in-memory test store", onPlan: (p) => planned.push(p), ...opts }),
  );
  return { ...m.result, plan: planned[0], measuredReads: m.reads, measuredWrites: m.writes };
}

/** Decrypt a backup in memory: its header and its documents (path → decoded data). */
async function backupDocs(bytes, passphrase = PASS) {
  const { header, jsonl } = await BFMT.openBackup(bytes, passphrase);
  const lines = jsonl.toString("utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { header, docs: new Map(lines.map((d) => [d.path, BFMT.decodeValue(d.data)])), lines };
}

/** A term with an older draft run (two versions) beside its head run, for --runs head. */
function seedOlderRun() {
  env.seed("terms/t1/runs/r0", { number: 0, kind: "engine", status: "draft", datasetId: "ds1", createdBy: LEAD, createdAt: fx.past(9), headVersionId: "va" });
  env.seed("terms/t1/runs/r0/versions/va", { number: 1, kind: "engine", actor: LEAD, createdAt: fx.past(9), assignments: Buffer.from("x00000001 old"), unplaced: Buffer.from("") });
  env.seed("terms/t1/runs/r0/versions/vb", { number: 2, kind: "move", actor: LEAD, createdAt: fx.past(8), assignments: Buffer.from("x00000002 old"), unplaced: Buffer.from("") });
}

test("backup-export: the default walk (terms with runs, versions, datasets and their logs; access, access_log, workspaces, users, system, purges) with ZERO writes; the estimate is the reads; the file decrypts to exactly the stored documents", async () => {
  await fresh();
  fx.seedPastTerm(env);
  seedOlderRun();
  await appendSome(4); // chain entries: not in the default set
  env.seed("purges/tgone", { termName: "Spring 2020", purgedBy: OWNER, purgedAt: fx.past(30), docCount: 12 });
  // round 9 review: an advisor's edit row lives under its workspace, and is backed up like access_log was
  env.seed("workspaces/ws1/advisor_activity/a1", { workspaceId: "ws1", ts: fx.past(2), action: "advisor_edit", terms: ["t1"], count: 1 });
  const proposalId = "a".repeat(64);
  const cellKey = "BIDA|95-703;95-891";
  const proposalPath = `workspaces/ws1/scheduling_rule_proposals/${proposalId}`;
  const subjectUid = `uid-${fx.ED}`;
  const approvalPath = personalApprovedExemptionsRef("ws1", subjectUid).path;
  const answerPath = personalExemptionAnswersRef("t1", subjectUid).path;
  env.seed(approvalPath, { approvedExemptionRules: { [cellKey]: { proposalId, rule: "first_only" } } });
  env.seed(answerPath, { exemptRules: { [cellKey]: "first_only" } });
  env.seed(proposalPath, { termId: "t1", cellKey, rule: "first_only", state: "approved", subjectUid, proposedAt: fx.past(2), decidedAt: fx.past(1) });
  env.seed("app_settings/secrets", { smtp: { enc: "sealed", fp: "…a1b2" } }); // never backed up
  env.seed("ask_rate/x@school.edu", { n: 1 });
  const privateNote = "terms/t1/scheduling_clarifications/staff-answer";
  env.seed(privateNote, { note: "Private synthetic staff note." });
  const before = snapshot(env);
  const r = await runBackup();
  assert.equal(r.measuredWrites, 0, "the backup writes nothing");
  assertUnchanged(before, env, "after the backup");
  assert.equal(r.reads, r.measuredReads, "the script's own read count is the store's");
  assert.equal(r.estimate, r.measuredReads, "the estimate printed first is exactly what the walk read (nothing changed in between)");
  console.log(`# measured: backup of the fixture (${r.documents} documents, pages of 3): ${r.measuredReads} reads (estimated ${r.estimate}), ${r.measuredWrites} writes`);
  const { header, docs } = await backupDocs(r.bytes);
  // The selected documents are copied as stored, including timestamps and bytes.
  const want = storePaths(BACKUP.DEFAULT_COLLECTIONS).filter((path) => path !== privateNote);
  assert.ok(!docs.has(privateNote), "the private note stays in Firestore");
  const pinned = docs.get(approvalPath).approvedExemptionRules[cellKey];
  assert.deepEqual(pinned, { proposalId, rule: "first_only" });
  assert.equal(docs.get(proposalPath).rule, pinned.rule);
  assert.equal(docs.get(proposalPath).state, "approved");
  assert.equal(docs.get(proposalPath).subjectUid, subjectUid);
  assert.equal(docs.get(answerPath).exemptRules[cellKey], "first_only");
  assert.deepEqual([...docs.keys()].sort(), want);
  for (const p of want) assert.deepEqual(docs.get(p), env.db.read(p), p);
  for (const p of ["terms/t1/runs/r1/versions/v1", "terms/t3/runs/r3/versions/v3", "terms/t1/datasets/ds1", "system/owner", "system/audit_head", `access/${ADMIN()}`, `workspaces/ws1/members/${ADMIN()}`, "workspaces/ws1/advisor_activity/a1", "purges/tgone"]) {
    assert.ok(docs.has(p), `${p} is in the backup`);
  }
  assert.ok(Buffer.isBuffer(docs.get("terms/t1/datasets/ds1").blob), "a dataset's gzip blob comes back as bytes");
  for (const p of docs.keys()) assert.ok(!/^(audit_chain|app_settings|ask_rate|term_live|archives|archive_blobs)\//.test(p), `${p} is not in the default set`);
  // the header: counts only, matching the file
  assert.equal(header.documents, want.length);
  assert.equal(header.counts["terms/*/runs/*/versions"], 4);
  assert.equal(header.counts.terms, storePaths(TERM_TREE).filter((p) => p.split("/").length === 2).length);
  assert.deepEqual(header.options, { collections: BACKUP.DEFAULT_COLLECTIONS, terms: "all", runs: "all" });
  const v = await BFMT.verifyBackup(r.bytes, PASS);
  assert.equal(v.ok, true, v.problems.join("\n"));
  // nothing in the file or the printed lines is a stored value in plain text
  const printed = [...BACKUP.estimateLines(r.plan), ...BACKUP.summaryLines({ ...r, out: "/tmp/backup.bin" })].join("\n");
  const bytesText = r.bytes.toString("latin1");
  for (const value of ["x00000001", ADMIN(), OWNER, env.db.read("terms/t1").name, env.db.read("workspaces/ws1").name, "Spring 2020", "BIDA"]) {
    assert.ok(!bytesText.includes(value), `the file never holds ${value} in plain text`);
    assert.ok(!printed.includes(value), `the output never shows ${value}`);
  }
  assert.ok(!bytesText.includes(PASS), "nor the passphrase");
  assert.match(printed, /^read estimate: about \d+ database reads for about \d+ documents/m);
  assert.match(printed, /terms\/\*\/runs\/\*\/versions: 4/);
  assert.match(printed, /0 writes/);
});

test("backup-export --runs head keeps every run record but only the head and final runs' versions; --terms limits the walk; an unknown term is refused before any walk", async () => {
  await fresh();
  fx.seedPastTerm(env);
  seedOlderRun();
  const head = await runBackup({ runs: "head" });
  assert.equal(head.measuredWrites, 0);
  assert.equal(head.estimate, head.measuredReads);
  assert.equal(head.plan.skippedRuns, 1);
  assert.match(BACKUP.estimateLines(head.plan).join("\n"), /the versions of 1 older draft runs are left out/);
  const h = await backupDocs(head.bytes);
  assert.ok(h.docs.has("terms/t1/runs/r0"), "the older run's own record is kept");
  assert.ok(!h.docs.has("terms/t1/runs/r0/versions/va") && !h.docs.has("terms/t1/runs/r0/versions/vb"), "its versions are not");
  assert.ok(h.docs.has("terms/t1/runs/r1/versions/v1"), "the head run's are");
  assert.ok(h.docs.has("terms/t3/runs/r3/versions/v3"), "a final run's are");
  const all = await runBackup();
  assert.ok(head.measuredReads < all.measuredReads, `--runs head reads less (${head.measuredReads} vs ${all.measuredReads})`);
  // --terms t3, terms only: that term's tree and nothing else
  const one = await runBackup({ collections: ["terms"], terms: ["t3"] });
  assert.equal(one.measuredWrites, 0);
  assert.equal(one.estimate, one.measuredReads);
  const o = await backupDocs(one.bytes);
  assert.deepEqual([...o.docs.keys()].sort(), storePaths(TERM_TREE).filter((p) => p === "terms/t3" || p.startsWith("terms/t3/")));
  assert.equal(o.header.options.terms, 1, "the header says how many terms, never which");
  const before = snapshot(env);
  await assert.rejects(runBackup({ collections: ["terms"], terms: ["t3", "nosuchterm"] }), (e) => e instanceof Refusal && /no term with the id nosuchterm/.test(e.message));
  assertUnchanged(before, env, "an unknown term");
});

test("backup-export: the optional collections (the activity log, the Files archive with its chunks) come back exactly, still with zero writes", async () => {
  await fresh();
  await appendSome(5);
  const r = await runBackup({ collections: [C.CHAIN_COLLECTION, "archives"] });
  assert.equal(r.measuredWrites, 0);
  assert.equal(r.estimate, r.measuredReads);
  const { docs, header } = await backupDocs(r.bytes);
  const want = storePaths([C.CHAIN_COLLECTION, "archives", "archive_blobs", "archive_log", "archive_failures", "archive_pending"]);
  assert.deepEqual([...docs.keys()].sort(), want);
  for (const p of want) assert.deepEqual(docs.get(p), env.db.read(p), p);
  assert.equal(header.counts[C.CHAIN_COLLECTION], head(env).seq);
  assert.equal(header.counts["archive_blobs/*/parts"], 1);
  // the chain as backed up still verifies entry by entry with the app's key (nothing was re-encoded on the way)
  for (const e of chain(env)) assert.equal(C.entryHash(docs.get(`${C.CHAIN_COLLECTION}/${e.id}`), keys().all.get(e.keyId)), e.hash);
});

test("backup-export: a walk above 5,000 reads stops after the estimate unless --yes (no document read, nothing written); above 40,000 it is refused even with --yes", async () => {
  await fresh({ signIns: false });
  for (let i = 0; i < 5_100; i++) env.seed(`access_log/e${String(i).padStart(5, "0")}`, { action: "advisor_signin", email: `a${i}@school.edu`, ts: fx.past(1) });
  const before = snapshot(env);
  const reads = env.db.reads;
  const planned = [];
  await assert.rejects(
    BACKUP.exportBackup({ db: env.db, passphrase: PASS, kdf: FAST_KDF, collections: ["access_log"], onPlan: (p) => planned.push(p) }),
    (e) => e instanceof Refusal && /more than 5,000: run again with --yes to go ahead \(nothing was backed up\)/.test(e.message),
  );
  assert.equal(env.db.reads - reads, 6, "only the count query was billed (one read per 1,000 counted)");
  assert.equal(planned[0].estimate, 6 + 5_100 + 0, "the estimate was there to print first");
  assertUnchanged(before, env, "a refused large walk");
  const yes = await meter(env, () => BACKUP.exportBackup({ db: env.db, passphrase: PASS, kdf: FAST_KDF, collections: ["access_log"], yes: true }));
  assert.equal(yes.writes, 0);
  assert.equal(yes.result.documents, 5_100);
  assert.equal(yes.reads, yes.result.estimate);
  // the hard ceiling and the threshold, on the plan alone
  assert.throws(() => BACKUP.gate({ estimate: 40_001 }, { yes: true }), (e) => e instanceof Refusal && /more than 40,000 .*--terms.*--runs head/.test(e.message));
  assert.doesNotThrow(() => BACKUP.gate({ estimate: 40_000 }, { yes: true }));
  assert.doesNotThrow(() => BACKUP.gate({ estimate: 5_000 }, { yes: false }));
  assert.throws(() => BACKUP.gate({ estimate: 5_001 }, { yes: false }), /--yes/);
});

/** A store holding only `terms` terms, each with `runs` runs of `versions` versions (synthetic, nothing else). */
function termTree(terms, runs, versions) {
  env = installTestFirestore();
  env.clock.set(T0);
  for (let t = 0; t < terms; t++) {
    env.seed(`terms/t${t}`, { name: `Term ${t}`, headRunId: "r0" });
    for (let r = 0; r < runs; r++) {
      env.seed(`terms/t${t}/runs/r${r}`, { number: r, status: "draft" });
      for (let v = 0; v < versions; v++) env.seed(`terms/t${t}/runs/r${r}/versions/v${v}`, { number: v });
    }
  }
}

test("backup-export: what is read before the --yes gate is what BACKUP.md and the script say: every term and run document plus a count per collection, about 11 reads per term plus 2 per run, spent even when the gate refuses", async () => {
  // the review's tree: 20 terms x 30 runs x 5 versions (3,620 documents); the old docs said planning cost "about one
  // read per 1,000 documents" (about 4 here) and that a refusal read nothing
  termTree(20, 30, 5);
  const plan = await meter(env, () => BACKUP.planBackup({ db: env.db, collections: ["terms"] }));
  assert.equal(plan.result.planReads, plan.reads, "the plan's own count is the store's");
  assert.equal(plan.reads, 1_420, "measured on the store");
  assert.equal(plan.reads, 11 * 20 + 2 * 20 * 30, "11 per term (the term and 10 counts) plus 2 per run (the run and its versions' count)");
  assert.equal(plan.writes, 0);
  // 8 versions a run: more than 5,000 in all, so the gate refuses, after the plan's reads (and again on a retry)
  termTree(20, 30, 8);
  for (let attempt = 0; attempt < 2; attempt++) {
    const refused = await meter(env, () =>
      BACKUP.exportBackup({ db: env.db, passphrase: PASS, kdf: FAST_KDF, collections: ["terms"] }).then(
        () => assert.fail("the gate lets it through"),
        (e) => e,
      ),
    );
    assert.ok(refused.result instanceof Refusal && /run again with --yes/.test(refused.result.message), String(refused.result));
    assert.equal(refused.reads, 1_420, `attempt ${attempt + 1}: the planning reads are spent though nothing was backed up`);
    assert.equal(refused.writes, 0);
  }
  // --runs head: a skipped run costs its own document only
  termTree(4, 10, 2);
  const head = await meter(env, () => BACKUP.planBackup({ db: env.db, collections: ["terms"], runs: "head" }));
  assert.equal(head.result.skippedRuns, 4 * 9);
  assert.equal(head.reads, 11 * 4 + 2 * 4 + 1 * 4 * 9, "2 for each head run, 1 for each older draft run");
  // what the docs and the script header say, in so many words; never the old claims
  const flat = (rel) => readFileSync(join(SCRIPTS, "..", rel), "utf8").replace(/\s+/g, " ").replace(/ ?\/\/ ?/g, " ");
  const doc = flat("docs/BACKUP.md");
  const header = flat("scripts/backup-export.mjs").slice(0, 3_000);
  for (const text of [doc, header]) {
    assert.ok(text.includes("about 11 reads per term plus 2 per run with the default set"), "the planning cost");
    assert.match(text, /Planning reads every term (?:document )?and (?:every )?run document in full/);
    assert.match(text, /the planning reads are spent/);
    assert.doesNotMatch(text, /Before reading any document|only the counting was spent|before it reads any document/, "the old claims");
  }
  assert.ok(doc.includes("1,420 reads for the terms alone"), "the worked example is the measured one");
  assert.doesNotMatch(doc, /2 refused \(nothing read\)/, "a refusal at the gate has read the plan");
  // the gate and the 40,000 limit come after every planning read; an unknown --terms id only after the reads of the
  // ids named (and of any collection planned before terms)
  const exit = doc.replace(/\s+/g, " ");
  assert.match(exit, /2 refused \(nothing read, except a refusal at the `--yes` gate or at the 40,000 limit, which comes after the planning reads above, and one for an unknown `--terms` id, which comes after the reads of the ids named and of any collection planned before terms\)/);
});

/** A stored entry without the doc id that test-firestore's list() adds. */
function strip(e) {
  const rest = { ...e };
  delete rest.id;
  return rest;
}
