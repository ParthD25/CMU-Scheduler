// node --test src/lib/term-restore.test.mjs — round 9 (the meeting's "restore deleted terms"): History › Deleted terms ›
// Restore, through the REAL routes on the in-memory Firestore with synthetic terms and files only. A soft delete keeps
// the status the term had; POST /api/terms/{t}/restore (super admins: the App owner, co-owners and stored super admins)
// puts it back to that status (archived for a term deleted before round 9), with term.restored in the chain, a
// term_restored audit row and a live bump, and its filed copies go back to their folders.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { ALL_PROGRAMS, DELETED_TERMS } = await import("./archive-naming.ts");
const T = await import("./owner-text.ts");
const { chain } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = { term: await route("terms/[termId]"), restore: await route("terms/[termId]/restore"), terms: await route("terms") };

const SA = "sa@school.edu";
let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${SA}`, { role: "superadmin", name: null, addedBy: fx.SUPER, addedAt: fx.past(10), updatedBy: fx.SUPER, updatedAt: fx.past(10) });
  // round 9 review: restore needs the workspace too (requireTermAccess), so the App owner and SA are members of ws1
  for (const e of [fx.SUPER, SA]) {
    env.seed(`workspaces/ws1/members/${e}`, { role: "admin", invitedBy: fx.ERIN, createdAt: fx.past(5) });
    env.seed(`users/${e}`, { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(5), updatedAt: fx.past(5) });
  }
  for (const e of [fx.SUPER, fx.ERIN, fx.ED, SA]) forgetNoAccess(e);
  return env;
}
const call = (mod, method, opts) => fx.call(mod, method, { path: "/api/x", ...opts }, env);
const del = (termId, name, as = fx.ERIN) => call(R.term, "PATCH", { email: as, params: { termId }, body: { status: "deleted", confirmName: name } });
const archive = (termId, as = fx.ERIN) => call(R.term, "PATCH", { email: as, params: { termId }, body: { status: "archived" } });
const restore = (termId, as = fx.SUPER) => call(R.restore, "POST", { email: as, params: { termId }, body: {} });
const file = (id) => env.db.read(`archives/${id}`);
const live = (termId) => env.db.read(`term_live/${termId}`)?.seq ?? 0;

test("an open term deleted and restored comes back open, its files back in their program folders, with one chain entry and one audit row", async () => {
  fresh();
  const d = await del("t1", "Fall 2027");
  assert.equal(d.status, 200, d.text);
  const gone = env.db.read("terms/t1");
  assert.deepEqual([gone.status, gone.previousStatus], ["deleted", "open"], "the delete keeps the status it had");
  assert.deepEqual([file("fbida").program, file("fbida").programBefore, file("fbida").termStatus], [DELETED_TERMS, "BIDA", "deleted"]);
  assert.equal(file("fmam").programBefore, "MAM");
  const seq = live("t1");
  const r = await restore("t1");
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.term.status, "open");
  const back = env.db.read("terms/t1");
  assert.deepEqual([back.status, back.deletedBy, back.deletedAt, back.restoredBy], ["open", null, null, fx.SUPER]);
  assert.ok(back.restoredAt, "when it was restored");
  assert.deepEqual([file("fbida").program, file("fbida").termStatus, file("fbida").programBefore], ["BIDA", "open", null]);
  assert.deepEqual([file("fmam").program, file("fmam").termStatus], ["MAM", "open"]);
  const entry = chain(env).filter((e) => e.type === "term.restored");
  assert.equal(entry.length, 1);
  assert.deepEqual(
    [entry[0].target.termId, entry[0].details.before, entry[0].details.after, entry[0].details.previousStatusKnown, entry[0].details.deletedBy, entry[0].actor.email],
    ["t1", "deleted", "open", true, fx.ERIN, fx.SUPER],
  );
  assert.deepEqual(env.db.list("terms/t1/audit").filter((a) => a.action === "term_restored").map((a) => [a.actor, a.meta.status]), [[fx.SUPER, "open"]]);
  assert.equal(live("t1"), seq + 1, "open tabs are told");
  // it is on every page again
  const list = await call(R.terms, "GET", { email: fx.ERIN });
  assert.ok(list.json.terms.some((t) => t.id === "t1"));
});

test("a final term comes back final; an archived one comes back archived, its files in the archived folder", async () => {
  fresh();
  assert.equal((await del("tpast", "Spring 2026")).status, 200);
  assert.equal((await restore("tpast")).json.term.status, "final");
  assert.equal((await archive("t1")).status, 200);
  assert.equal(file("fbida").program, "Archived · Fall 2027");
  assert.equal((await del("t1", "Fall 2027")).status, 200);
  assert.deepEqual([env.db.read("terms/t1").previousStatus, file("fbida").programBefore], ["archived", "BIDA"], "the program from before the archive is kept, not the archived folder");
  const r = await restore("t1", SA);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.term.status, "archived");
  assert.deepEqual([file("fbida").program, file("fbida").termStatus], ["Archived · Fall 2027", "archived"]);
});

test("a term deleted before round 9 (no status kept) comes back archived, and its files go into its Archived folder", async () => {
  fresh();
  env.seed("archives/fold", { ...env.db.read("archives/fmam"), termId: "t9", program: DELETED_TERMS, termStatus: "deleted", filename: "Fall-2028-x.xlsx" });
  const r = await restore("t9");
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.term.status, "archived");
  assert.equal(chain(env).find((e) => e.type === "term.restored").details.previousStatusKnown, false);
  assert.deepEqual([file("fold").program, file("fold").termStatus], ["Archived · Fall 2028", "archived"]);
  // restored as open would have gone to All programs: the rule, on the helper itself
  const { restoreTermArchives } = await import("./archive.ts");
  const rest = { ...file("fold") };
  delete rest.programBefore;
  delete rest.id;
  env.seed("archives/fold2", { ...rest, program: DELETED_TERMS, termStatus: "deleted" });
  await restoreTermArchives("ws1", "t9", "open", "Fall 2028");
  assert.equal(file("fold2").program, ALL_PROGRAMS);
});

test("who may restore, and what refuses: super admins only; a live term 409; a name now taken 409; a purged term 404", async () => {
  fresh();
  assert.equal((await del("t2", "Fall 2026")).status, 200);
  for (const [who, email, status] of [["an admin", fx.ERIN, 403], ["an editor", fx.ED, 403], ["an advisor", "ann@school.edu", 403], ["signed out", null, 401]]) {
    const r = await restore("t2", email);
    assert.equal(r.status, status, `${who}: ${r.text}`);
  }
  assert.equal(env.db.read("terms/t2").status, "deleted", "nothing restored");
  const live = await restore("t1");
  assert.deepEqual([live.status, live.json.error], [409, "Only a deleted term can be restored."]);
  // a new term took the name meanwhile
  const created = await call(R.terms, "POST", { email: fx.ERIN, body: { season: "Fall", year: 2026, workspaceId: "ws1" } });
  assert.equal(created.status, 201, created.text);
  const clash = await restore("t2", SA);
  assert.equal(clash.status, 409);
  assert.match(clash.json.error, /A term named "Fall 2026" already exists in this workspace\. Rename or delete it first/);
  assert.equal((await restore("nosuch")).status, 404);
});

test("the History page offers Restore on every deleted term, asks first and says what comes back; the words are tested", () => {
  const page = readFileSync(new URL("../app/(app)/history/page.tsx", import.meta.url), "utf8");
  assert.match(page, /const \{ term \} = await api\.restoreTerm\(t\.id\);/);
  assert.match(page, /aria-label=\{`Restore \$\{t\.name\}`\}/);
  assert.match(page, /body: restoreQuestion\(t\.name, back, !!t\.previousStatus\),/);
  assert.match(page, /term_restored: "Restored", \/\/ round 9/);
  assert.match(T.restoreQuestion("Fall 2027", "open", true), /^Fall 2027 comes back open, as it was before it was deleted/);
  assert.match(T.restoreQuestion("Fall 2027", "archived", true), /comes back archived \(read-only\)/);
  // round 9 review: an archived term's files go into its Archived folder (restoreTermArchives), never under All programs
  assert.match(T.restoreQuestion("Fall 2024", "archived", false), /deleted before the app kept a term's earlier status, so it comes back archived \(read-only\).*its files go into its Archived folder\./);
  assert.ok(!T.restoreQuestion("Fall 2024", "archived", false).includes("All programs"));
  assert.equal(T.restoredNote("Fall 2027", "final"), "Fall 2027 is back (final). It shows on every page again.");
});

// ---------- round 9 review ----------
const { RESTORE_PURGE_STARTED, PURGE_STARTED_LABEL } = T;

test("round 9 review: a term whose permanent delete has started can't be restored (409), and History offers no Restore for it", async () => {
  fresh();
  // purge.ts leaves its running count on the term doc after every chunk but the last one: datasets and runs are gone
  env.seed("terms/t9", { ...env.db.read("terms/t9"), purge: { deleted: 400, chunks: 1, day: "2026-10-27", dayDeleted: 400, by: fx.SUPER } });
  const seq = live("t9");
  const r = await restore("t9");
  assert.deepEqual([r.status, r.json.error], [409, RESTORE_PURGE_STARTED]);
  assert.equal(env.db.read("terms/t9").status, "deleted", "still deleted, so Delete permanently can finish it");
  assert.equal(chain(env).filter((e) => e.type === "term.restored").length, 0);
  assert.equal(live("t9"), seq, "nothing told");
  // a deleted term no purge has touched still restores
  assert.equal((await del("t2", "Fall 2026")).status, 200);
  assert.equal((await restore("t2")).status, 200);
  const page = readFileSync(new URL("../app/(app)/history/page.tsx", import.meta.url), "utf8");
  assert.match(page, /t\.purge \? \(\s*<span className="small muted" title=\{RESTORE_PURGE_STARTED\}>\s*\{PURGE_STARTED_LABEL\}/);
  assert.equal(PURGE_STARTED_LABEL, "Permanent delete started");
});

test("round 9 review: restore is scoped to the term's workspace like the delete and the Deleted terms list (404 for a non-member)", async () => {
  fresh();
  env.seed("terms/tws2", { ...env.db.read("terms/tother"), status: "deleted", deletedBy: "someone@school.edu", deletedAt: fx.past(1), previousStatus: "open" });
  for (const who of [SA, fx.SUPER]) {
    const r = await restore("tws2", who);
    assert.equal(r.status, 404, `${who}: ${r.text}`);
  }
  assert.equal(env.db.read("terms/tws2").status, "deleted", "nothing restored");
  assert.equal(chain(env).filter((e) => e.type === "term.restored").length, 0);
  const src = readFileSync(new URL("../app/api/terms/[termId]/restore/route.ts", import.meta.url), "utf8");
  assert.match(src, /await requireTermAccess\(user, termId, \{ allowDeleted: true, edit: true \}\);/);
  assert.ok(!/requireTerm\(/.test(src), "no lookup without the membership check");
});

test("round 9 review: a failed file move after the restore commits still answers the term, and the next Files sweep finishes it", async () => {
  fresh();
  assert.equal((await del("t1", "Fall 2027")).status, 200);
  const write = env.db._write;
  env.db._write = function (path, ...rest) {
    if (path.startsWith("archives/")) throw Object.assign(new Error("14 UNAVAILABLE: the files batch failed"), { code: 14 });
    return write.call(this, path, ...rest);
  };
  const logged = [];
  const error = console.error;
  console.error = (...a) => logged.push(a.join(" "));
  let r;
  try {
    r = await restore("t1");
  } finally {
    env.db._write = write;
    console.error = error;
  }
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.term.status, "open", "the term is back");
  assert.equal(logged.length, 1);
  assert.match(logged[0], /\[restore\] term t1: the file move failed/);
  assert.deepEqual([file("fbida").program, file("fbida").termStatus], [DELETED_TERMS, "deleted"], "the move didn't land");
  // a second Restore is still refused; the sweep (its hourly mark cleared by the failure) moves the files instead
  assert.equal((await restore("t1")).status, 409);
  const { repairTermArchiveFolders } = await import("./archive.ts");
  await repairTermArchiveFolders("ws1");
  assert.deepEqual([file("fbida").program, file("fbida").termStatus, file("fbida").programBefore], ["BIDA", "open", null]);
  assert.deepEqual([file("fmam").program, file("fmam").termStatus], ["MAM", "open"]);
});

test("round 9 review: restoreTermArchives moves only what is still in Deleted terms, in batches under Firestore's 500 writes", async () => {
  fresh();
  const base = env.db.read("archives/fmam");
  for (let i = 0; i < 460; i++) env.seed(`archives/many${i}`, { ...base, termId: "t9", program: DELETED_TERMS, termStatus: "deleted", programBefore: "MAM", filename: `Fall-2028-${i}.xlsx` });
  // one already back in its folder (an earlier, partial move): left alone
  env.seed("archives/back", { ...base, termId: "t9", program: "BIDA", termStatus: "open", filename: "Fall-2028-back.xlsx" });
  const sizes = [];
  const batch = env.db.batch.bind(env.db);
  env.db.batch = () => {
    const b = batch();
    const commit = b.commit.bind(b);
    b.commit = async () => {
      sizes.push(b.ops.length);
      return commit();
    };
    return b;
  };
  const { restoreTermArchives } = await import("./archive.ts");
  let moved;
  try {
    moved = await restoreTermArchives("ws1", "t9", "open", "Fall 2028");
  } finally {
    env.db.batch = batch;
  }
  assert.equal(moved, 460);
  assert.deepEqual(sizes, [450, 10]);
  assert.deepEqual([file("many0").program, file("many459").program, file("many459").termStatus], ["MAM", "MAM", "open"]);
  assert.equal(file("back").program, "BIDA");
  assert.equal(await restoreTermArchives("ws1", "t9", "open", "Fall 2028"), 0, "a second run has nothing left to move");
});
