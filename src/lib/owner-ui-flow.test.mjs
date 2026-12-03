// node --test src/lib/owner-ui-flow.test.mjs — round 6 §2.4/§2.6 end to end, as the browser sees it: the REAL /api/me
// and owner routes on the in-memory Firestore with the fake server clock, read through the same pure rules the
// providers use (access-state.ts, countdown.ts, owner-text.ts). The old owner's tab timer fires its one lite check at
// effectiveAt + 1 s, that check runs the completion and comes back with the lock sentence; the recipient's next check
// says "You're now the App owner."; a revoked token in the old tab still gets an honest sentence. Prints the measured
// reads and writes of each browser-driven request (in-memory counters).
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const O = await import("./owner.ts");
const S = await import("./access-state.ts");
const C = await import("./countdown.ts");
const T = await import("./owner-text.ts");
const { ApiError } = await import("./api.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = { me: await route("me"), transfer: await route("owner/transfer"), system: await route("owner/system"), verify: await route("owner/audit/verify"), access: await route("access") };

const A = fx.SUPER; // the App owner
const B = fx.ERIN; // admin, the recipient
const SA = "sa@example.edu"; // a stored super admin who is not the owner
const T0 = Date.UTC(2026, 9, 22, 14, 0, 0);
const WINDOW = 48 * 60 * 60 * 1000; // the handoff window (round 9: 48 h, owner-text.ts TRANSFER_WINDOW_HOURS; was 24)

function fresh() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  env.clock.set(T0);
  O.forgetPending();
  forgetWorkspaces();
  env.seed(`access/${SA}`, { role: "superadmin", name: null, download: true, addedBy: A, addedAt: fx.past(10), updatedBy: A, updatedAt: fx.past(10) });
  for (const e of [A, B, SA, fx.ED]) {
    env.token(e); // signed in once (a Firebase account with lastSignInTime: eligibility)
    forgetNoAccess(e);
  }
  return env;
}
const counted = async (env, fn) => {
  const r0 = env.db.reads;
  const w0 = env.db.writes;
  const out = await fn();
  return { out, reads: env.db.reads - r0, writes: env.db.writes - w0 };
};
const call = (env, mod, method, opts) => fx.call(mod, method, { path: "/api/x", ...opts }, env);
const lite = (env, email) => call(env, R.me, "GET", { email, path: "/api/me?lite=1" });
/** A request with a token the tab already holds (no fresh sign-in): how an open tab's next check arrives. */
async function liteWith(token) {
  const req = new Request("http://localhost/api/me?lite=1", { headers: { authorization: token } });
  const res = await R.me.GET(req, { params: Promise.resolve({}) });
  return { status: res.status, json: await res.json() };
}

test("the browser's view of a transfer: countdown and timer from the server's times, the banners, the lock at +1 s, 'You're now the App owner.'", async () => {
  const env = fresh();
  const init = await call(env, R.transfer, "POST", { email: A, body: { action: "initiate", toEmail: B, toEmailConfirm: B } });
  assert.equal(init.status, 201, init.text);
  assert.equal(T.transferScheduled(init.json.transfer.effectiveAt), `Transfer scheduled for ${C.formatEt(T0 + WINDOW)}.`);

  // the owner's open tab: a browser clock 2 h behind still counts down 48 h and arms its timer for 48 h + 1 s (a
  // setTimeout of 172,801,000 ms, well inside its 2^31 - 1 limit)
  const oldTabToken = env.token(A);
  const ownerLite = await counted(env, () => liteWith(oldTabToken));
  const ownerMe = ownerLite.out.json;
  assert.equal(ownerMe.owner, true);
  const browserNow = T0 - 2 * 3_600_000;
  const offset = S.liveFieldsOf(ownerMe, browserNow).offsetMs;
  assert.equal(C.msUntil(ownerMe.ownerTransfer.effectiveAt, offset, browserNow), WINDOW);
  assert.equal(C.dueDelayMs(ownerMe.ownerTransfer.effectiveAt, offset, browserNow), WINDOW + 1_000);
  assert.equal(C.countdownText(C.msUntil(ownerMe.ownerTransfer.effectiveAt, offset, browserNow)), "48:00:00");
  assert.equal(S.armsTransferTimer(ownerMe), true);
  assert.equal(S.liveFieldsOf(ownerMe).clientIp, "local", "the watermark's IP under the emulators/tests");

  // the recipient's banner, and nobody else's
  const recipient = (await lite(env, B)).json;
  assert.equal(T.recipientBanner(recipient.ownerTransfer.from, recipient.ownerTransfer.effectiveAt), `${A} is making you the App owner. This happens automatically at ${C.formatEt(T0 + WINDOW)} unless they cancel.`);
  // on a server instance that hasn't read system/owner (R6-20), the recipient's lite answer leaves the transfer out:
  // the tab keeps its banner and confirms with a full answer, which always reads the doc
  O.forgetPending();
  const coldLite = (await lite(env, B)).json;
  assert.equal(coldLite.ownerTransfer, null, "a cold instance's lite answer is silent about the transfer");
  const view = S.recipientLiteView(recipient, coldLite, { trigger: "poll", sinceConfirmMs: S.RECIPIENT_CONFIRM_MS });
  assert.deepEqual(view, { ownerTransfer: recipient.ownerTransfer, confirm: true });
  const confirm = await counted(env, () => call(env, R.me, "GET", { email: B, path: "/api/me" }));
  const full = confirm.out.json;
  assert.equal(full.ownerTransfer?.id, recipient.ownerTransfer.id, "the full answer confirms it is still pending");
  console.log(`measured: the recipient's confirming full /api/me = ${confirm.reads} reads / ${confirm.writes} writes (at most once per 30 minutes, and once at the effective time)`);
  assert.equal(S.ownershipNotice(recipient, full), null, "so nothing is announced");
  const sa = (await lite(env, SA)).json;
  assert.equal(sa.owner, false);
  assert.equal(sa.ownerTransfer, null, "a super admin who isn't the owner gets no card and no banner (the page doesn't even ask)");

  // the old owner's tab timer fires a second after the mark: its ONE lite check runs the completion and comes back with
  // the lock sentence (no other traffic needed, §9 row 10)
  env.clock.set(T0 + WINDOW + 1_000);
  const atMark = await counted(env, () => liteWith(oldTabToken));
  assert.equal(atMark.out.status, 200);
  assert.equal(atMark.out.json.role, null);
  assert.equal(atMark.out.json.accessCode, "ownership_transferred");
  const lockSentence = S.lockText({ accessCode: atMark.out.json.accessCode, ownershipMovedTo: atMark.out.json.ownershipMovedTo });
  assert.equal(lockSentence, `You're no longer the App owner. Ownership moved to ${B} on ${C.formatEt(T0 + WINDOW)}.`);
  assert.equal(env.db.read("system/owner").email, B);

  // the same old tab's next check: its token was revoked with the completion → 401; the screen still says what it knows
  const revoked = await liteWith(oldTabToken);
  assert.equal(revoked.status, 401);
  const asError = new ApiError(revoked.json.error, revoked.status, revoked.json.code ?? null);
  assert.equal(S.classifyCheckError(asError), "denied");
  assert.equal(
    S.lockText({ wasOwner: true, ownerTransfer: ownerMe.ownerTransfer, offsetMs: 0, clientNow: T0 + WINDOW + 2_000 }),
    S.dueTransferSignedOutText(B, ownerMe.ownerTransfer.effectiveAt),
  );

  // the recipient's next check (their access-row listener fires when the completion deletes the row)
  const recipientAfter = await counted(env, () => lite(env, B));
  assert.equal(recipientAfter.out.json.owner, true);
  assert.equal(S.ownershipNotice(recipient, recipientAfter.out.json), "You're now the App owner.");

  // a fresh sign-in by the old owner: the sign-in page shows the same sentence
  const signIn = (await call(env, R.me, "GET", { email: A, path: "/api/me" })).json;
  assert.equal(S.lockText({ accessCode: signIn.accessCode, ownershipMovedTo: signIn.ownershipMovedTo }), lockSentence);

  console.log(
    `measured: the owner's lite check while pending = ${ownerLite.reads} reads / ${ownerLite.writes} writes; the old owner's timer check at effectiveAt + 1 s (runs the completion) = ${atMark.reads} reads / ${atMark.writes} writes; the recipient's check after = ${recipientAfter.reads} reads / ${recipientAfter.writes} writes`,
  );
});

test("the owner's screens cost what they say: Settings (Ownership + System), the Access page's owner line, [Check now]", async () => {
  const env = fresh();
  // a few chain entries to walk: three access-row changes by the owner
  for (const email of ["one@example.edu", "two@example.edu", "three@example.edu"]) {
    const r = await call(env, R.access, "POST", { email: A, body: { action: "add", email, role: "editor" } });
    assert.equal(r.status, 201, r.text);
  }
  const ownership = await counted(env, () => call(env, R.transfer, "GET", { email: A }));
  assert.equal(ownership.out.status, 200);
  assert.equal(ownership.out.json.owner, true);
  assert.ok(ownership.out.json.candidates.some((c) => c.email === B), "the recipient select lists the eligible admin");
  const system = await counted(env, () => call(env, R.system, "GET", { email: A }));
  assert.equal(system.out.status, 200);
  const sys = system.out.json;
  assert.equal(T.integrityLine(sys.chain).startsWith("Audit integrity: not checked yet"), true);
  // the test env sets the signing and settings keys, and none of the browser's Firebase config: the page says so by name
  const reasons = T.envMissingReasons(sys.env);
  assert.ok(!reasons.some((r) => /AUDIT_HMAC_KEYS|SETTINGS_KEY/.test(r)), reasons.join("\n"));
  assert.ok(reasons.includes("NEXT_PUBLIC_FIREBASE_API_KEY is missing. It's a one-time setup item in the handoff guide."));
  assert.ok(!JSON.stringify(sys).includes(process.env.AUDIT_HMAC_KEYS), "never a value");
  const access = await counted(env, () => call(env, R.access, "GET", { email: A }));
  assert.equal(T.ownerLine(access.out.json.owner.email, access.out.json.owner.since), `App owner: ${A} (since ${C.formatEtDate(access.out.json.owner.since)})`);
  const verify = await counted(env, () => call(env, R.verify, "POST", { email: A, body: {} }));
  assert.equal(verify.out.status, 200, verify.text);
  assert.equal(verify.out.json.ok, true);
  assert.match(T.verifySentence(verify.out.json), /^Audit integrity: verified through #\d+/);
  const after = (await call(env, R.system, "GET", { email: A })).json;
  assert.match(T.integrityLine(after.chain), /^Audit integrity: verified through #/);
  // a super admin who isn't the owner: the owner routes refuse (the page shows none of them)
  assert.equal((await call(env, R.system, "GET", { email: SA })).status, 403);
  assert.equal((await call(env, R.transfer, "GET", { email: SA })).status, 403);
  console.log(
    `measured: Settings as the owner opens with GET /api/owner/transfer = ${ownership.reads} reads (incl. the access list for the candidates; Auth lookups are not Firestore reads) and GET /api/owner/system = ${system.reads} reads; the Access page GET /api/access = ${access.reads} reads; [Check now] over ${verify.out.json.walked} entries = ${verify.reads} reads / ${verify.writes} writes`,
  );
});
