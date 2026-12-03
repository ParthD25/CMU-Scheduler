// npm run test:rules — firestore.rules against the Firestore emulator (needs Java). `firebase emulators:exec` starts
// the emulator with the repo's rules and sets FIRESTORE_EMULATOR_HOST; this file is outside the src/**/*.test.mjs glob
// CI runs because of that. The rules deny every browser read and write but two: a signed-in user with a verified email
// may `get` their OWN access/{email} row (doc id = the lower-cased address), which an open tab listens to so it locks
// the moment the row goes (round 4b B1, src/lib/access-watch.ts); and any ACTIVE user may `get` a term_live/{termId}
// change counter (round 5 §4, src/lib/live-watch.ts), which holds no student data; and (round 6 §2.4) the App owner
// may `get` the one owner record, system/owner, while its uid AND address are theirs. These tests prove that nobody can
// read anyone else's row, list rows, write their own, read a counter without active access, list or write counters,
// or read any other collection, and that the listeners react as they should. Round 6 adds: the owner record is the
// owner's alone (never a re-created account, an unverified or email-less token, never listed or written); every
// server-only doc (the transfer, the bootstrap tombstone, the chain's head and checkpoint, the encrypted settings, the
// chain itself) is denied to every kind of person, the owner included (§3.4, §9.21); the owner reads term_live with no
// row; the owner-doc listener's error callback fires when a transfer completes (§2.4, measured); and the former owner's
// still-valid token reads nothing afterwards (§9.12), nor does a re-created account (§9.13).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { deleteApp as deleteAdminApp, initializeApp as initializeAdminApp } from "firebase-admin/app";
import { getFirestore as getAdminFirestore, Timestamp } from "firebase-admin/firestore";
import { deleteApp, initializeApp } from "firebase/app";
import {
  collection,
  collectionGroup,
  connectFirestoreEmulator,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  setDoc,
  setLogLevel,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import "../src/lib/ts-resolve.mjs";

const { watchAccessRow } = await import("../src/lib/access-watch.ts");

const PROJECT = "demo-cmu-scheduler";
const EMULATOR = process.env.FIRESTORE_EMULATOR_HOST ?? "";
assert.ok(EMULATOR, "Run with `npm run test:rules` (firebase emulators:exec sets FIRESTORE_EMULATOR_HOST).");
const [HOST, PORT] = EMULATOR.split(":");
setLogLevel("silent"); // the SDK logs every expected PERMISSION_DENIED as a warning

const ANN = "ann@school.edu"; // advisor
const BOB = "bob@school.edu"; // advisor
const ERIN = "erin@school.edu"; // admin
const SUPER = "owner@example.edu"; // the App owner (round 6): system/owner, no access row at all
const VERA = "vera@school.edu"; // read-only staff (viewer)
const ED = "ed@school.edu"; // editor
const EDIE = "edie@school.edu"; // advisor with Can edit and downloads
const OLD = "old@school.edu"; // advisor whose end date passed
const NONEDU = "boss@example.com"; // a hand-written admin row on a non-.edu address: never counts
const SA = "sa@school.edu"; // a stored super admin row (not the owner)
const RAE = "rae@school.edu"; // admin: the recipient of the pending transfer in system/owner_transfer
const OUTSIDER = "outsider@example.com"; // signed in, never added
const DAY = 86_400_000;
const OWNER_UID = `uid-${SUPER}`;
const RECREATED_UID = `uid2-${SUPER}`; // the owner's address after the Google account was deleted and re-created

/** The owner record as src/lib/owner.ts writes it (the uid the `as()` tokens carry). */
const ownerRecord = (email = SUPER, extra = {}) => ({
  email,
  uid: `uid-${email}`,
  googleSub: `sub-${email}`,
  since: Timestamp.fromMillis(Date.now() - 200 * DAY),
  gen: 1,
  transferId: null,
  previous: null,
  pendingEffectiveAt: null,
  pendingTo: null,
  ...extra,
});
/** The owner record after a completed transfer to `to` (owner.ts applyCompletion step 4). */
const transferredRecord = (to = RAE) =>
  ownerRecord(to, { gen: 3, transferId: "f".repeat(32), previous: { email: SUPER, uid: OWNER_UID }, since: Timestamp.now() });

/** The server-only documents (round 6): written by the Admin SDK only, readable by nobody from a browser. */
const SERVER_ONLY = {
  "system/owner_transfer": {
    id: "f".repeat(32),
    status: "pending",
    from: { email: SUPER, uid: OWNER_UID },
    to: { email: RAE, uid: `uid-${RAE}` },
    ownerGen: 2,
    alsoRemove: [],
    initiatedAt: Timestamp.fromMillis(Date.now() - 3_600_000),
    effectiveAt: Timestamp.fromMillis(Date.now() + 20 * 3_600_000),
    completedAt: null,
    cancelledAt: null,
    cancelledBy: null,
  },
  "system/bootstrap": { claimedAt: Timestamp.fromMillis(Date.now() - 200 * DAY), by: { email: SUPER, uid: OWNER_UID } },
  "system/audit_head": { seq: 3, hash: "c".repeat(64), keyId: "k1", day: "2026-10-22", dayCount: 3, dayActors: { [OWNER_UID]: { n: 3, lastAuthTime: 1 } }, deniedToday: 0 },
  "system/audit_verify": { seq: 2, hash: "b".repeat(64), at: "2026-10-22T12:00:00.000Z", by: SUPER },
  // security T1.9: the owner's integrity alert (server-only like the checkpoint: the owner reads it through the server)
  "system/audit_alert": { open: true, failureId: "0123456789abcdef", severity: "chain", failedAt: "2026-10-22T12:00:00.000Z", lastFailedAt: "2026-10-22T12:00:00.000Z", problems: 1, clearedAt: null, mail: null },
  "app_settings/secrets": { smtp: { user: "sender@example.org", enc: "c2VhbGVk", iv: "aXY=", tag: "dGFn", fp: "…a1b2", updatedAt: "2026-10-22T12:00:00.000Z", updatedBy: SUPER } },
  ...Object.fromEntries(
    [1, 2, 3].map((seq) => [
      `audit_chain/${String(seq).padStart(12, "0")}`,
      { v: 1, seq, at: "2026-10-22T12:00:00.000Z", type: seq === 1 ? "owner.bootstrapped" : "auth.sign_in", actor: { email: SUPER, uid: OWNER_UID, role: "superadmin", kind: "user", owner: true }, ip: "local", ipSource: "local", target: {}, details: {}, prevHash: (seq === 1 ? "0" : String.fromCharCode(96 + seq - 1)).repeat(64), keyId: "k1", hash: String.fromCharCode(96 + seq).repeat(64) },
    ]),
  ),
};

const adminApp = initializeAdminApp({ projectId: PROJECT }, "seed");
const admin = getAdminFirestore(adminApp); // the Admin SDK bypasses the rules, like the app's server
const browsers = [];

/** A browser's Firestore client signed in with this (unsigned, emulator-only) token; no token = signed out. */
function browser(token) {
  const app = initializeApp({ projectId: PROJECT, apiKey: "demo-key" }, `browser-${browsers.length}`);
  browsers.push(app);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, HOST, Number(PORT), token ? { mockUserToken: token } : {});
  return db;
}
const as = (email, claims = {}) => browser({ sub: `uid-${email}`, email, email_verified: true, ...claims });

const denied = (promise, what) =>
  assert.rejects(promise, (e) => e?.code === "permission-denied", `${what} should be PERMISSION_DENIED`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check, what, ms = 5_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) if (check()) return;
  assert.fail(`timed out waiting for ${what}`);
}
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** A raw SDK listener on one doc, as an open tab attaches it: every snapshot (with fromCache) and the error, timed. */
function listen(db, path) {
  const rec = { snaps: [], error: null };
  rec.stop = onSnapshot(
    doc(db, path),
    { includeMetadataChanges: true },
    (s) => rec.snaps.push({ exists: s.exists(), data: s.data(), fromCache: s.metadata.fromCache, at: Date.now() }),
    (e) => (rec.error = { code: e.code, at: Date.now() }),
  );
  rec.server = () => rec.snaps.filter((s) => !s.fromCache);
  return rec;
}

/** The documents the rules engine looked up with get() so far, by path ("system/owner", "access/<email>") and how many
 *  times, from the emulator's rule coverage report (the `get(/databases/…)` path expressions of activeRow and isOwner). */
async function ruleLookups() {
  const res = await fetch(`http://${EMULATOR}/emulator/v1/projects/${PROJECT}:ruleCoverage`);
  const { rules, report } = await res.json();
  const content = rules.files[0].content;
  const counts = new Map();
  const walk = (node) => {
    const p = node.sourcePosition;
    // the path expression inside each get(): its values are the document paths the engine asked for
    if (p && content.startsWith("/databases/$(database)/documents/", p.currentOffset)) {
      for (const v of node.values ?? []) {
        const segments = v.value?.pathValue?.segments?.map((s) => s.simple) ?? [];
        if (segments.length > 3) counts.set(segments.slice(3).join("/"), (counts.get(segments.slice(3).join("/")) ?? 0) + v.count);
      }
    }
    for (const c of node.children ?? []) walk(c);
  };
  report.forEach(walk);
  return counts;
}
/** The lookups `fn` caused: { path: times }. */
async function lookupsDuring(fn) {
  const before = await ruleLookups();
  await fn();
  const after = await ruleLookups();
  return Object.fromEntries([...after].map(([p, n]) => [p, n - (before.get(p) ?? 0)]).filter(([, n]) => n > 0));
}

const advisorRow = (programs, extra = {}) => ({
  role: "advisor",
  name: null,
  programs,
  terms: ["t1"],
  newestTermOnly: false,
  workspaceId: "ws1",
  expiresAt: Timestamp.fromMillis(Date.now() + 30 * DAY),
  note: null,
  addedBy: ERIN,
  addedAt: Timestamp.now(),
  updatedBy: ERIN,
  updatedAt: Timestamp.now(),
  lastSignInAt: null,
  ...extra,
});

before(async () => {
  // start from an empty database (emulators:exec starts fresh; this keeps a re-run against a live emulator honest)
  await fetch(`http://${EMULATOR}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
  const seed = (path, data) => admin.doc(path).set(data);
  await Promise.all([
    seed(`access/${ANN}`, advisorRow(["BIDA"])),
    seed(`access/${BOB}`, advisorRow(["MAM"])),
    seed("system/owner", ownerRecord()),
    ...Object.entries(SERVER_ONLY).map(([path, data]) => seed(path, data)),
    seed(`access/${SA}`, { role: "superadmin", name: null, addedBy: SUPER, updatedBy: SUPER }),
    seed(`access/${RAE}`, { role: "admin", name: "Rae", addedBy: SUPER, updatedBy: SUPER }),
    seed(`access/${ERIN}`, { role: "admin", name: "Erin", addedBy: SUPER, updatedBy: SUPER }),
    seed(`access/${VERA}`, { role: "viewer", download: false, name: null, addedBy: SUPER, updatedBy: SUPER }),
    seed(`access/${ED}`, { role: "editor", name: null, addedBy: SUPER, updatedBy: SUPER }),
    seed(`access/${EDIE}`, advisorRow(["BIDA"], { access: "edit", download: true })),
    seed(`access/${OLD}`, advisorRow(["BIDA"], { expiresAt: Timestamp.fromMillis(Date.now() - DAY) })),
    seed(`access/${NONEDU}`, { role: "admin", name: null, addedBy: SUPER, updatedBy: SUPER }),
    seed("term_live/t1", { seq: 3, at: Timestamp.now(), headRunId: "r1", headVersionId: "v3", programs: { BIDA: 2, MAM: 1 }, requests: 1 }),
    seed("terms/t1/runs/r1", { number: 1, headVersionId: "v3" }),
    seed("terms/t1/runs/r1/versions/v3", { number: 3, actor: ERIN }),
    seed("terms/t1/audit/e1", { action: "move", actor: ERIN }),
    seed("terms/t1/audit_client/e2", { action: "export", actor: ERIN }),
    seed("terms/t1/audit_advisor/e3", { action: "advisor_view", actor: ANN }),
    seed(`ask_prefs/${EDIE}`, { defaultTermId: "t1", intents: { "full sections": 2 } }),
    seed("terms/t1", { name: "Fall 2027", status: "open", workspaceId: "ws1" }),
    seed("terms/t1/change_requests/c1", { requester: ANN, student: "x00000001", status: "pending" }),
    seed("terms/t1/datasets/d1", { uploadedBy: ERIN }),
    seed("access_log/l1", { action: "advisor_add", email: ANN, actor: ERIN }),
    seed("audit_signin/s1", { domain: "school.edu" }),
    seed("workspaces/ws1", { name: "erin's workspace", ownerEmail: ERIN }),
    seed(`workspaces/ws1/members/${ERIN}`, { role: "owner" }),
    seed(`users/${ANN}`, { personalWorkspaceId: null, workspaceIds: [] }),
    seed("archives/a1", { program: "BIDA", termId: "t1" }),
  ]);
});

after(async () => {
  await Promise.all(browsers.map((app) => deleteApp(app)));
  await deleteAdminApp(adminApp);
});

// ---------- the one exception: your own access row ----------
test("a signed-in user with a verified email can get their own access row", async () => {
  const snap = await getDoc(doc(as(ANN), "access", ANN));
  assert.equal(snap.exists(), true);
  assert.equal(snap.get("role"), "advisor");
  assert.deepEqual(snap.get("programs"), ["BIDA"]);
  const staff = await getDoc(doc(as(ERIN), "access", ERIN));
  assert.equal(staff.get("role"), "admin");
});

test("the match ignores case in the token's email (doc ids are the lower-cased address)", async () => {
  const snap = await getDoc(doc(as("Ann@School.EDU"), "access", ANN));
  assert.equal(snap.get("role"), "advisor");
});

test("a user without a row (the App owner) gets 'missing', not an error", async () => {
  const snap = await getDoc(doc(as(SUPER), "access", SUPER));
  assert.equal(snap.exists(), false);
});

// ---------- everyone else's rows: denied ----------
test("another user's row is denied, whether it exists or not (no way to probe who has access)", async () => {
  const ann = as(ANN);
  await denied(getDoc(doc(ann, "access", BOB)), "ann → bob's row");
  await denied(getDoc(doc(ann, "access", ERIN)), "ann → erin's staff row");
  await denied(getDoc(doc(ann, "access", "nobody@school.edu")), "ann → a row that doesn't exist");
  await denied(getDoc(doc(ann, "access", "Ann@School.edu")), "ann → a differently-cased doc id");
});

test("listing or querying access is denied, even a query that would only match your own row", async () => {
  const ann = as(ANN);
  await denied(getDocs(collection(ann, "access")), "list access");
  await denied(getDocs(query(collection(ann, "access"), where("role", "==", "advisor"))), "query access by role");
  await denied(getDocs(query(collection(ann, "access"), where(documentId(), "==", ANN))), "query for your own id");
});

test("an unverified email, a token without an email, and a signed-out browser are denied", async () => {
  await denied(getDoc(doc(as(ANN, { email_verified: false }), "access", ANN)), "unverified email");
  await denied(getDoc(doc(browser({ sub: "uid-no-email-claim" }), "access", ANN)), "email claim missing");
  await denied(getDoc(doc(browser({ sub: "uid-x", email: ANN }), "access", ANN)), "email_verified missing");
  await denied(getDoc(doc(browser(null), "access", ANN)), "signed out");
});

test("no writes, not even to your own row: no create, overwrite, update or delete", async () => {
  const ann = as(ANN);
  await denied(setDoc(doc(ann, "access", ANN), { role: "advisor", programs: ["BIDA", "MAM"], terms: ["t1"] }), "overwrite own row");
  await denied(updateDoc(doc(ann, "access", ANN), { programs: ["MAM"] }), "widen own programs");
  await denied(updateDoc(doc(ann, "access", ANN), { role: "superadmin" }), "promote self");
  await denied(deleteDoc(doc(ann, "access", ANN)), "delete own row");
  await denied(setDoc(doc(as("new@school.edu"), "access", "new@school.edu"), { role: "admin" }), "create own row");
  const row = (await admin.doc(`access/${ANN}`).get()).data();
  assert.deepEqual(row.programs, ["BIDA"]);
  assert.equal(row.role, "advisor");
});

test("every other collection stays denied, including your own users/{email} doc", async () => {
  const ann = as(ANN);
  for (const path of [
    "terms/t1",
    "terms/t1/change_requests/c1",
    "terms/t1/datasets/d1",
    "access_log/l1",
    "audit_signin/s1",
    "workspaces/ws1",
    `workspaces/ws1/members/${ERIN}`,
    `users/${ANN}`,
    "archives/a1",
  ]) {
    await denied(getDoc(doc(ann, path)), `get ${path}`);
  }
  await denied(getDocs(collection(ann, "terms")), "list terms");
  await denied(getDocs(collection(ann, "terms/t1/change_requests")), "list change requests");
  await denied(setDoc(doc(ann, "terms/t1/change_requests/c2"), { requester: ANN }), "write a change request");
  // staff get nothing either: the server reads everything for them
  await denied(getDoc(doc(as(ERIN), "terms/t1")), "staff → terms/t1");
});

test("scheduling clarification notes, owner flags and future rules are server-only", async () => {
  const notes = "terms/t1/scheduling_clarifications";
  const flags = "workspaces/ws1/scheduling_review_issues";
  const proposals = "workspaces/ws1/scheduling_rule_proposals";
  const answers = "terms/t1/exemption_answers/editor1";
  const defaults = "workspaces/ws1/approved_exemption_rules/editor1";
  await admin.doc(`${notes}/answer1`).set({ note: "Synthetic staff clarification" });
  await admin.doc(`${flags}/flag1`).set({ course: "95-891" });
  await admin.doc(`${proposals}/proposal1`).set({ state: "pending" });
  await admin.doc(answers).set({ exemptRules: {} });
  await admin.doc(defaults).set({ approvedExemptionRules: {} });
  for (const email of [ERIN, SUPER, ANN]) {
    const db = as(email);
    await denied(getDoc(doc(db, `${notes}/answer1`)), `${email} reads a clarification`);
    await denied(getDocs(collection(db, notes)), `${email} lists clarifications`);
    await denied(setDoc(doc(db, `${notes}/answer1`), { note: "Overwrite" }), `${email} overwrites a clarification`);
    await denied(getDoc(doc(db, `${flags}/flag1`)), `${email} reads an owner flag`);
    await denied(getDoc(doc(db, `${proposals}/proposal1`)), `${email} reads a rule proposal`);
    await denied(updateDoc(doc(db, `${proposals}/proposal1`), { state: "approved" }), `${email} approves a rule directly`);
    await denied(getDoc(doc(db, answers)), `${email} reads a personal answer directly`);
    await denied(getDoc(doc(db, defaults)), `${email} reads a personal default directly`);
  }
});

// ---------- term_live: any ACTIVE user may get a counter; nothing else (round 5 §4) ----------
test("an active super admin, admin, editor, viewer or advisor can get a term_live counter", async () => {
  for (const email of [SUPER, ERIN, ED, VERA, ANN, EDIE, "Edie@School.EDU"]) {
    const snap = await getDoc(doc(as(email), "term_live", "t1"));
    assert.equal(snap.get("seq"), 3, email);
  }
  // a counter that doesn't exist yet is just missing, for an active user
  assert.equal((await getDoc(doc(as(ERIN), "term_live", "never"))).exists(), false);
});

test("an expired advisor, a removed user, a non-.edu row, an unverified email or a signed-out browser can't get it", async () => {
  await denied(getDoc(doc(as(OLD), "term_live", "t1")), "expired advisor");
  await denied(getDoc(doc(as("removed@school.edu"), "term_live", "t1")), "no row (removed)");
  await denied(getDoc(doc(as(NONEDU), "term_live", "t1")), "non-.edu admin row");
  await denied(getDoc(doc(as(ERIN, { email_verified: false }), "term_live", "t1")), "unverified email");
  await denied(getDoc(doc(as(SUPER, { email_verified: false }), "term_live", "t1")), "unverified owner address");
  await denied(getDoc(doc(as(SUPER, { sub: "uid-someone-else" }), "term_live", "t1")), "the owner's address from another uid (a re-created account)");
  await denied(getDoc(doc(browser(null), "term_live", "t1")), "signed out");
  await denied(getDoc(doc(browser({ sub: "uid-no-email" }), "term_live", "t1")), "token without an email");
  // an advisor whose row has no usable end date never counts
  await admin.doc("access/nodate@school.edu").set(advisorRow(["BIDA"], { expiresAt: "2099-01-01" }));
  await denied(getDoc(doc(as("nodate@school.edu"), "term_live", "t1")), "advisor with a string end date");
});

test("nobody lists term_live or writes it, not even the super admin", async () => {
  for (const email of [SUPER, ERIN, EDIE]) {
    const db = as(email);
    await denied(getDocs(collection(db, "term_live")), `${email} list`);
    await denied(setDoc(doc(db, "term_live", "t1"), { seq: 99 }), `${email} overwrite`);
    await denied(updateDoc(doc(db, "term_live", "t1"), { seq: 4 }), `${email} update`);
    await denied(setDoc(doc(db, "term_live", "t9"), { seq: 1 }), `${email} create`);
    await denied(deleteDoc(doc(db, "term_live", "t1")), `${email} delete`);
  }
  assert.equal((await admin.doc("term_live/t1").get()).get("seq"), 3);
});

test("2026-11-21: no browser can set the override mark on a course pick (or read one): every choice_decisions read and write is the server's", async () => {
  // a pick saved under the retired "which default" question has no `override` mark and never applies; only the server's
  // save path (store.ts setChoices, after the role check, audited) writes `override: true`
  const old = { itemId: "BIDA|95-703+95-704", program: "BIDA", courses: ["95-703", "95-704"], pick: "95-703", decidedBy: ERIN, scope: "item" };
  await admin.doc("terms/t1/choice_decisions/k1").set(old);
  for (const email of [ED, ERIN, SA, EDIE, SUPER]) {
    const db = as(email);
    await denied(getDoc(doc(db, "terms/t1/choice_decisions/k1")), `${email} gets a pick`);
    await denied(getDocs(collection(db, "terms/t1/choice_decisions")), `${email} lists the picks`);
    await denied(updateDoc(doc(db, "terms/t1/choice_decisions/k1"), { override: true }), `${email} marks an old pick`);
    await denied(setDoc(doc(db, "terms/t1/choice_decisions/k1"), { ...old, override: true }), `${email} overwrites it as an override`);
    await denied(setDoc(doc(db, "terms/t1/choice_decisions/k2"), { ...old, itemId: "BIDA|90-819+95-888", override: true }), `${email} creates an override`);
    await denied(deleteDoc(doc(db, "terms/t1/choice_decisions/k1")), `${email} deletes it`);
  }
  const stored = await admin.doc("terms/t1/choice_decisions/k1").get();
  assert.equal(stored.get("override"), undefined, "still unmarked");
  assert.equal((await admin.doc("terms/t1/choice_decisions/k2").get()).exists, false);
});

test("schedule data, logs and Ask prefs stay denied for everyone, an editor advisor and the super admin included", async () => {
  const paths = [
    "terms/t1",
    "terms/t1/runs/r1",
    "terms/t1/runs/r1/versions/v3",
    "terms/t1/datasets/d1",
    "terms/t1/change_requests/c1",
    "terms/t1/audit/e1",
    "terms/t1/audit_client/e2",
    "terms/t1/audit_advisor/e3",
    "access_log/l1",
    `ask_prefs/${EDIE}`,
  ];
  for (const email of [EDIE, ERIN, VERA, SUPER]) {
    const db = as(email);
    for (const path of paths) await denied(getDoc(doc(db, path)), `${email} → ${path}`);
    await denied(getDocs(collection(db, "terms/t1/runs/r1/versions")), `${email} lists versions`);
    await denied(getDocs(collection(db, "ask_prefs")), `${email} lists ask_prefs`);
  }
});

// ---------- the listener an open tab attaches (src/lib/access-watch.ts) ----------
test("the access-row listener calls back on delete and on role, end-date, scope or permission changes; never on other edits", async () => {
  const email = "carol@school.edu";
  await admin.doc(`access/${email}`).set(advisorRow(["BIDA"]));
  const db = as(email);
  let changes = 0;
  const stop = watchAccessRow(db, "Carol@School.edu", () => changes++);
  // wait for the server's first answer (the baseline) through a second listener on the same client
  await new Promise((resolve) => {
    const off = onSnapshot(doc(db, "access", email), { includeMetadataChanges: true }, (s) => {
      if (!s.metadata.fromCache) {
        off();
        resolve();
      }
    });
  });
  await sleep(100);
  assert.equal(changes, 0, "the first answer is the baseline");

  await admin.doc(`access/${email}`).update({ note: "Fall advising", lastSignInAt: Timestamp.now() });
  await sleep(400);
  assert.equal(changes, 0, "a note or a sign-in stamp is not a signal");

  await admin.doc(`access/${email}`).update({ programs: ["BIDA", "MAM"] });
  await waitFor(() => changes === 1, "programs change");
  // Extend's "newest term only" narrows the terms without touching the role or the end date
  await admin.doc(`access/${email}`).update({ newestTermOnly: true, terms: [] });
  await waitFor(() => changes === 2, "newest-term-only narrowing");
  await admin.doc(`access/${email}`).update({ expiresAt: Timestamp.fromMillis(Date.now() + 60 * DAY) });
  await waitFor(() => changes === 3, "end-date change");
  // a term of the workspace created, archived or deleted: the server stamps newest-term-only rows
  await admin.doc(`access/${email}`).update({ scopeChangedAt: Timestamp.now() });
  await waitFor(() => changes === 4, "scopeChangedAt stamp");
  // round 5: the two sharing settings (Can edit / Read only, Allow download/export)
  await admin.doc(`access/${email}`).update({ access: "edit" });
  await waitFor(() => changes === 5, "access change");
  await admin.doc(`access/${email}`).update({ download: false });
  await waitFor(() => changes === 6, "download change");
  await admin.doc(`access/${email}`).update({ role: "editor" });
  await waitFor(() => changes === 7, "role change");
  await admin.doc(`access/${email}`).delete();
  await waitFor(() => changes === 8, "delete");
  stop();
  await admin.doc(`access/${email}`).set(advisorRow(["BIDA"]));
  await sleep(300);
  assert.equal(changes, 8, "stopped");
});

test("the listener: no row at attach asks once (a removal may have just landed); another user's row fails quietly", async () => {
  let superChanges = 0;
  const stopSuper = watchAccessRow(as(SUPER), SUPER, () => superChanges++);
  let otherChanges = 0;
  const stopOther = watchAccessRow(as(ANN), BOB, () => otherChanges++); // denied: the error ends the listener
  await sleep(500);
  await admin.doc(`access/${BOB}`).delete();
  await sleep(300);
  assert.equal(superChanges, 1, "one lite check, which a super admin without a row simply passes");
  assert.equal(otherChanges, 0);
  stopSuper();
  stopOther();
});

// ---------- round 6 §2.4: system/owner, the owner's own record ----------
test("system/owner: the owner's own uid and address get it; the owner's address from a re-created account, an unverified token, a token without an email, the owner's uid with another address and everyone else are denied", async () => {
  const snap = await getDoc(doc(as(SUPER), "system", "owner"));
  assert.equal(snap.exists(), true);
  assert.equal(snap.get("email"), SUPER);
  assert.equal(snap.get("uid"), OWNER_UID);
  // the token's address folds like the server folds it (Firebase stores it lower-cased anyway)
  assert.equal((await getDoc(doc(as("Owner@Example.EDU", { sub: OWNER_UID }), "system", "owner"))).get("email"), SUPER);

  await denied(getDoc(doc(as(SUPER, { sub: RECREATED_UID }), "system", "owner")), "the owner's address from a re-created account (new uid)");
  await denied(getDoc(doc(as(SUPER, { email_verified: false }), "system", "owner")), "the owner's uid, unverified email");
  await denied(getDoc(doc(browser({ sub: OWNER_UID }), "system", "owner")), "the owner's uid, no email and no email_verified");
  // round 6 fix (R6-H1): `email_verified: true` with no email claim used to pass on the uid alone
  await denied(getDoc(doc(browser({ sub: OWNER_UID, email_verified: true }), "system", "owner")), "the owner's uid, verified claim but no email");
  await denied(getDoc(doc(browser({ sub: OWNER_UID, email: "imposter@school.edu", email_verified: true }), "system", "owner")), "the owner's uid with another address");
  await denied(getDoc(doc(browser(null), "system", "owner")), "signed out");
  for (const email of [SA, ERIN, RAE, ED, VERA, ANN, EDIE, OLD, NONEDU, OUTSIDER]) {
    await denied(getDoc(doc(as(email), "system", "owner")), `${email} → system/owner`);
  }
});

test("the owner can never list `system`, nor create, overwrite, update or delete system/owner", async () => {
  const owner = as(SUPER);
  await denied(getDocs(collection(owner, "system")), "list system");
  await denied(getDocs(query(collection(owner, "system"), where(documentId(), "==", "owner"))), "a query for exactly system/owner");
  await denied(getDocs(query(collection(owner, "system"), where("uid", "==", OWNER_UID))), "a query on the owner's own uid");
  await denied(getDocs(collectionGroup(owner, "system")), "a collection-group query");
  await denied(setDoc(doc(owner, "system", "owner"), { email: SUPER, uid: OWNER_UID, googleSub: `sub-${SUPER}`, gen: 99 }), "overwrite the owner record");
  await denied(updateDoc(doc(owner, "system", "owner"), { gen: 99 }), "move the generation");
  await denied(updateDoc(doc(owner, "system", "owner"), { uid: "uid-someone-else", email: RAE }), "hand it over from the browser");
  await denied(updateDoc(doc(owner, "system", "owner"), { pendingEffectiveAt: null, pendingTo: null }), "clear a pending transfer");
  await denied(deleteDoc(doc(owner, "system", "owner")), "delete the owner record (never zero owners)");
  await denied(setDoc(doc(owner, "system", "owner2"), { email: SUPER, uid: OWNER_UID, gen: 1 }), "create a second owner record");
  const stored = (await admin.doc("system/owner").get()).data();
  assert.equal(stored.gen, 1);
  assert.equal(stored.uid, OWNER_UID);
  assert.equal(stored.email, SUPER);
  assert.equal((await admin.doc("system/owner2").get()).exists, false);
});

// ---------- round 6 §3.4 / §9.21: the server-only documents and the chain ----------
test("server-only docs (the transfer, the bootstrap tombstone, the chain head and checkpoint, the encrypted settings, the chain): get, list, create, update and delete are denied for every kind of person, the owner included", async () => {
  const people = [
    ["the App owner", as(SUPER)],
    ["a stored super admin", as(SA)],
    ["an admin", as(ERIN)],
    ["the pending transfer's recipient", as(RAE)],
    ["an editor", as(ED)],
    ["a viewer", as(VERA)],
    ["an advisor with edit and download", as(EDIE)],
    ["an expired advisor", as(OLD)],
    ["an outsider", as(OUTSIDER)],
    ["the owner's address from a re-created account", as(SUPER, { sub: RECREATED_UID })],
    ["the owner's uid, unverified", as(SUPER, { email_verified: false })],
    ["the owner's uid, no email claim", browser({ sub: OWNER_UID, email_verified: true })],
    ["signed out", browser(null)],
  ];
  const paths = Object.keys(SERVER_ONLY);
  const before = new Map(await Promise.all(paths.map(async (p) => [p, JSON.stringify((await admin.doc(p).get()).data())])));
  const entry = { v: 1, seq: 4, type: "auth.sign_in", prevHash: "c".repeat(64), keyId: "k1", hash: "d".repeat(64) };
  let refusals = 0;
  for (const [who, db] of people) {
    const ops = [];
    for (const path of paths) {
      ops.push([`get ${path}`, getDoc(doc(db, path))]);
      ops.push([`overwrite ${path}`, setDoc(doc(db, path), { forged: true })]);
      ops.push([`merge into ${path}`, setDoc(doc(db, path), { forged: true }, { merge: true })]);
      ops.push([`update ${path}`, updateDoc(doc(db, path), { forged: true })]);
      ops.push([`delete ${path}`, deleteDoc(doc(db, path))]);
    }
    for (const coll of ["system", "app_settings", "audit_chain"]) {
      ops.push([`list ${coll}`, getDocs(collection(db, coll))]);
      ops.push([`collection-group ${coll}`, getDocs(collectionGroup(db, coll))]);
    }
    ops.push(["query the chain in order", getDocs(query(collection(db, "audit_chain"), orderBy(documentId()), limit(1)))]);
    ops.push(["query the chain by type", getDocs(query(collection(db, "audit_chain"), where("type", "==", "auth.sign_in")))]);
    ops.push(["append an entry", setDoc(doc(db, "audit_chain", "000000000004"), entry)]);
    ops.push(["create another system doc", setDoc(doc(db, "system", "audit_head2"), { seq: 0 })]);
    ops.push(["create another settings doc", setDoc(doc(db, "app_settings", "public"), { smtp: null })]);
    // what an attacker's script would try: append an entry and move the head together, in a batch or a transaction
    ops.push(["a batch that appends and moves the head", writeBatch(db).set(doc(db, "audit_chain", "000000000004"), entry).set(doc(db, "system", "audit_head"), { seq: 4, hash: entry.hash }).commit()]);
    ops.push([
      "a transaction that reads the head and appends",
      runTransaction(db, async (tx) => {
        const h = await tx.get(doc(db, "system", "audit_head"));
        tx.set(doc(db, "audit_chain", "000000000004"), { ...entry, prevHash: h.get("hash") });
        tx.set(doc(db, "system", "audit_head"), { seq: 4, hash: entry.hash });
      }),
    ]);
    await Promise.all(ops.map(([what, p]) => denied(p, `${who}: ${what}`)));
    refusals += ops.length;
  }
  for (const p of paths) assert.equal(JSON.stringify((await admin.doc(p).get()).data()), before.get(p), `${p} unchanged`);
  assert.deepEqual((await admin.collection("audit_chain").get()).docs.map((d) => d.id), ["000000000001", "000000000002", "000000000003"], "no entry added");
  assert.deepEqual((await admin.collection("system").get()).docs.map((d) => d.id).sort(), ["audit_alert", "audit_head", "audit_verify", "bootstrap", "owner", "owner_transfer"]);
  assert.deepEqual((await admin.collection("app_settings").get()).docs.map((d) => d.id), ["secrets"]);
  console.log(`# rules: ${refusals} browser requests on the server-only docs, every one PERMISSION_DENIED (${people.length} kinds of person)`);
});

// ---------- round 6 §2.4: term_live for the owner, who has no row ----------
test("term_live: the owner with no access row gets it (a missing row on the right of the || doesn't error); an outsider is denied; an active row still counts; the owner's address from another uid, the owner's uid without an email or with another address are denied; with no owner doc at all, staff still get it", async () => {
  assert.equal((await admin.doc(`access/${SUPER}`).get()).exists, false, "the owner has no row");
  assert.equal((await getDoc(doc(as(SUPER), "term_live", "t1"))).get("seq"), 3, "owner, no row");
  await denied(getDoc(doc(as(OUTSIDER), "term_live", "t1")), "an outsider: no row, not the owner");
  await denied(getDoc(doc(as("nobody@school.edu"), "term_live", "t1")), "a .edu address with no row, not the owner");
  assert.equal((await getDoc(doc(as(ERIN), "term_live", "t1"))).get("seq"), 3, "an active staff row");
  assert.equal((await getDoc(doc(as(ANN), "term_live", "t1"))).get("seq"), 3, "an active advisor row");
  await denied(getDoc(doc(as(SUPER, { sub: RECREATED_UID }), "term_live", "t1")), "the owner's address from another uid");
  await denied(getDoc(doc(browser({ sub: OWNER_UID, email_verified: true }), "term_live", "t1")), "the owner's uid with no email claim (R6-H1)");
  await denied(getDoc(doc(browser({ sub: OWNER_UID, email: "imposter@school.edu", email_verified: true }), "term_live", "t1")), "the owner's uid with another address");

  // an empty system (before the bootstrap claim, or the owner doc deleted in the console): the owner side is an error,
  // and the row side still decides
  await admin.doc("system/owner").delete();
  try {
    assert.equal((await getDoc(doc(as(ERIN), "term_live", "t1"))).get("seq"), 3, "staff, no owner doc");
    assert.equal((await getDoc(doc(as(EDIE), "term_live", "t1"))).get("seq"), 3, "advisor, no owner doc");
    await denied(getDoc(doc(as(SUPER), "term_live", "t1")), "the former owner address, no owner doc and no row");
  } finally {
    await admin.doc("system/owner").set(ownerRecord());
  }
});

test("term_live listener cost: every attach and every delivered change looks up the owner doc and the caller's own access row (measured from the emulator's rule coverage)", async () => {
  const measured = {};
  // the outsider is a .edu address with no row (a non-.edu address stops at isEdu() before its row is looked up)
  for (const [who, email] of [["owner", SUPER], ["staff", ERIN], ["advisor", ANN], ["outsider", "nobody@school.edu"]]) {
    const db = as(email);
    let rec;
    const attach = await lookupsDuring(async () => {
      rec = listen(db, "term_live/t1");
      await waitFor(() => rec.server().length === 1 || rec.error, `${who}'s first answer`);
    });
    const docs = Object.keys(attach).sort();
    // never any doc but these two: the owner record first; the caller's own row only when the owner side is false
    assert.ok(docs.includes("system/owner"), `${who}: the attach looks up the owner record (${docs})`);
    assert.ok(docs.every((p) => p === "system/owner" || p === `access/${email}`), `${who}: and nothing but the caller's own row (${docs})`);
    if (who !== "owner") assert.deepEqual(docs, [`access/${email}`, "system/owner"].sort(), `${who}: the owner side is false, so the row decides`);
    if (who === "outsider") {
      assert.equal(rec.error?.code, "permission-denied");
      measured[who] = { attach, change: "the listener ended at attach" };
      continue;
    }
    assert.equal(rec.error, null, `${who} listens`);
    const change = await lookupsDuring(async () => {
      await admin.doc("term_live/t1").update({ at: Timestamp.now() });
      await waitFor(() => rec.server().length === 2, `${who} hears the change`);
    });
    assert.deepEqual(Object.keys(change).sort(), docs, `${who}: each delivered change re-runs the rule with the same two lookups`);
    measured[who] = { attach, change };
    rec.stop();
  }
  console.log(`# measured: term_live rule lookups (path: evaluations, emulator rule coverage) per listener attach / per delivered change: ${JSON.stringify(measured)}`);
});

// ---------- round 6 §2.4: the owner-doc listener, the contract for the tab's watcher ----------
test("the owner-doc listener: first snapshot, then the uid change of a completed transfer reaches the ERROR callback with permission-denied (median of 3, ms); the error ends the listener; the same person's access-row listener is unaffected", async () => {
  const runs = [];
  try {
    for (let run = 0; run < 3; run++) {
      await admin.doc("system/owner").set(ownerRecord());
      const db = as(SUPER);
      const t0 = Date.now();
      const owner = listen(db, "system/owner");
      const row = listen(db, `access/${SUPER}`);
      await waitFor(() => owner.server().length === 1 && row.server().length >= 1, "both first answers");
      assert.equal(owner.server()[0].data.uid, OWNER_UID, "the owner sees their own record");
      assert.equal(row.server()[0].exists, false, "the owner has no row: the row listener sees 'missing', not an error");
      const firstMs = owner.server()[0].at - t0;

      const t1 = Date.now();
      await admin.doc("system/owner").set(transferredRecord()); // owner.ts writes the new owner (Admin SDK)
      await waitFor(() => owner.error, "the owner-doc listener's error callback", 5_000);
      assert.equal(owner.error.code, "permission-denied");
      assert.equal(owner.server().length, 1, "no snapshot of the new owner's record reaches the old owner");
      runs.push({ errorMs: owner.error.at - t1, firstMs });

      // the error is final: putting the record back doesn't revive this listener (the tab attaches a new one after
      // its lite check says it is still the owner)
      await admin.doc("system/owner").set(ownerRecord());
      await sleep(300);
      assert.equal(owner.server().length, 1, "the errored listener stays ended");

      // the access-row listener on the same client: no error, and still live
      assert.equal(row.error, null, "the access-row listener is unaffected");
      if (run === 0) {
        const n = row.server().length;
        await admin.doc(`access/${SUPER}`).set({ role: "viewer", name: null, addedBy: ERIN, updatedBy: ERIN });
        await waitFor(() => row.server().length > n && row.server().at(-1).exists, "the row listener still hears its row");
        await admin.doc(`access/${SUPER}`).delete();
        await waitFor(() => !row.server().at(-1).exists, "the row listener hears the delete");
        assert.equal(row.error, null);
      }
      owner.stop();
      row.stop();
    }
  } finally {
    await admin.doc("system/owner").set(ownerRecord());
  }
  const errors = runs.map((r) => r.errorMs);
  console.log(`# measured: owner-doc listener, Admin SDK uid change → error callback (permission-denied): ${errors.join(", ")} ms, median ${median(errors)} ms; attach → first snapshot ${runs.map((r) => r.firstMs).join(", ")} ms`);
  assert.ok(median(errors) < 1_000, `the error arrives within about a second (median ${median(errors)} ms)`);
});

// ---------- round 6 §9.12: the former owner's unexpired token after a completed transfer ----------
test("§9.12: after a completed transfer the former owner's still-valid token reads nothing: not system/owner, not the recipient's row, not term_live (a get, or the next change on a listener it had open); its own address's row is simply gone", async () => {
  const ALT = "alt@school.edu"; // the former owner's other staff address, removed with the transfer (alsoRemove, D3)
  await admin.doc(`access/${ALT}`).set({ role: "admin", name: null, addedBy: SUPER, updatedBy: SUPER });
  const former = as(SUPER);
  const alt = as(ALT);
  const formerLive = listen(former, "term_live/t1");
  const altLive = listen(alt, "term_live/t1");
  const formerOwner = listen(former, "system/owner");
  try {
    await waitFor(() => formerLive.server().length === 1 && altLive.server().length === 1 && formerOwner.server().length === 1, "the tabs' first answers");

    // the completion, as owner.ts commits it (the Admin SDK; rules don't apply to the server): the new owner record,
    // the recipient's row and every alsoRemove row deleted, in one commit
    const batch = admin.batch();
    batch.set(admin.doc("system/owner"), transferredRecord(RAE));
    batch.delete(admin.doc(`access/${RAE}`));
    batch.delete(admin.doc(`access/${ALT}`));
    await batch.commit();

    await waitFor(() => formerOwner.error, "the former owner's owner-doc listener");
    assert.equal(formerOwner.error.code, "permission-denied");
    // the same tokens on fresh clients (a client with a listener still open on a doc answers getDoc from that
    // listener's view, without asking the server; the listener itself is checked below)
    for (const [who, db, email] of [["the former owner", as(SUPER), SUPER], ["the removed alsoRemove address", as(ALT), ALT]]) {
      await denied(getDoc(doc(db, "system", "owner")), `${who} → system/owner`);
      await denied(getDoc(doc(db, "access", RAE)), `${who} → the recipient's (deleted) row`);
      await denied(getDoc(doc(db, "term_live", "t1")), `${who} → term_live`);
      // the rule lets a person ask for the row with their own address; there is nothing there to read
      assert.equal((await getDoc(doc(db, "access", email))).exists(), false, `${who}: own row gone`);
    }
    // a counter listener opened before the transfer: the owner record is only a dependency of its rule, so nothing
    // re-runs the rule until the counter itself changes; that change is refused
    await sleep(500);
    const quietUntilChange = formerLive.error === null;
    await admin.doc("term_live/t1").update({ seq: 4 });
    await waitFor(() => formerLive.error && altLive.error, "the counter listeners' errors");
    assert.equal(formerLive.error.code, "permission-denied");
    assert.equal(altLive.error.code, "permission-denied");
    assert.equal(formerLive.server().length, 1, "the former owner never sees the new counter");
    assert.equal(altLive.server().length, 1);
    console.log(`# rules: the former owner's open term_live listener ${quietUntilChange ? "stayed attached until the next counter change, which ended it with permission-denied" : "ended as soon as the owner record changed"}`);

    // the new owner, who no longer has a row either, reads both through the owner record
    const newOwner = as(RAE);
    assert.equal((await getDoc(doc(newOwner, "system", "owner"))).get("email"), RAE);
    assert.equal((await getDoc(doc(newOwner, "term_live", "t1"))).get("seq"), 4);
    assert.equal((await getDoc(doc(newOwner, "access", RAE))).exists(), false);
  } finally {
    formerLive.stop();
    altLive.stop();
    formerOwner.stop();
    await Promise.all([
      admin.doc("system/owner").set(ownerRecord()),
      admin.doc(`access/${RAE}`).set({ role: "admin", name: "Rae", addedBy: SUPER, updatedBy: SUPER }),
      admin.doc(`access/${ALT}`).delete(),
      admin.doc("term_live/t1").update({ seq: 3 }),
    ]);
  }
});

// ---------- round 6 §9.13: a Google account deleted and re-created with the same address ----------
test("§9.13: the owner's address from a re-created Google account (a new uid) gets neither the owner record nor term_live; a re-created staff account still reads its own row and the counter (rows are keyed by address)", async () => {
  const recreatedOwner = as(SUPER, { sub: RECREATED_UID });
  await denied(getDoc(doc(recreatedOwner, "system", "owner")), "re-created owner → system/owner");
  await denied(getDoc(doc(recreatedOwner, "term_live", "t1")), "re-created owner → term_live");
  assert.equal((await getDoc(doc(recreatedOwner, "access", SUPER))).exists(), false, "no row to fall back on");
  const owner = listen(recreatedOwner, "system/owner");
  await waitFor(() => owner.error, "the re-created account's owner-doc listener");
  assert.equal(owner.error.code, "permission-denied");

  const erin2 = as(ERIN, { sub: `uid2-${ERIN}` });
  assert.equal((await getDoc(doc(erin2, "access", ERIN))).get("role"), "admin", "the row follows the address");
  assert.equal((await getDoc(doc(erin2, "term_live", "t1"))).get("seq"), 3);
  await denied(getDoc(doc(erin2, "system", "owner")), "a re-created staff account is still not the owner");
});
