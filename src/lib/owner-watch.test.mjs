// node --test src/lib/owner-watch.test.mjs — round 6 §2.4, §2.6, §6, §7: what an open tab does about ownership and about
// access checks that get no answer. The owner-doc watcher runs against a fake onSnapshot, the effective-time timer under
// mocked timers (like advisor-lock.test.mjs), and the providers' rules as pure functions (src/lib/access-state.ts).
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import "./ts-resolve.mjs";

const { createOwnerDocWatcher, watchOwnerDoc, watchDeadline, MAX_TIMEOUT_MS } = await import("./access-watch.ts");
const S = await import("./access-state.ts");
const { IDENTITY_MISMATCH: SERVER_IDENTITY_MISMATCH, transferredMessage } = await import("./owner.ts");
const { ApiError, accessDenied } = await import("./api.ts");

const UID = "uid-owner@example.edu";
const ownerData = (extra = {}) => ({ email: "owner@example.edu", uid: UID, gen: 3, transferId: null, ...extra });

/** A stand-in for Firestore's onSnapshot: the test pushes answers and errors; it records the stop. */
function fakeListener() {
  const l = { next: null, error: null, stopped: 0 };
  l.subscribe = (next, error) => {
    l.next = next;
    l.error = error;
    return () => {
      l.stopped++;
    };
  };
  l.server = (data) => l.next({ fromCache: false, exists: data !== null, data: data ?? undefined });
  l.cache = (data) => l.next({ fromCache: true, exists: true, data });
  return l;
}

describe("the owner-doc watcher (§2.4)", () => {
  test("the server's first answer is the baseline; a later change of generation or transfer runs the check", () => {
    const l = fakeListener();
    let checks = 0;
    const stop = createOwnerDocWatcher(l.subscribe, UID, () => checks++);
    l.server(ownerData());
    assert.equal(checks, 0, "the baseline is not a change");
    l.server(ownerData());
    assert.equal(checks, 0, "the same doc again is nothing");
    l.server(ownerData({ gen: 4, transferId: "t1" })); // a transfer was initiated (another tab of the owner's)
    assert.equal(checks, 1);
    l.server(ownerData({ gen: 5, transferId: "t1" })); // cancelled
    assert.equal(checks, 2);
    stop();
    assert.equal(l.stopped, 1);
  });

  test("answers from the local cache are skipped", () => {
    const l = fakeListener();
    let checks = 0;
    createOwnerDocWatcher(l.subscribe, UID, () => checks++);
    l.cache(ownerData({ gen: 9 }));
    l.server(ownerData());
    l.cache(ownerData({ gen: 10 }));
    assert.equal(checks, 0);
  });

  test("a listener ERROR runs the check (the rules deny the doc once it names someone else); unlike the row listener it is never swallowed, and counts once", () => {
    const l = fakeListener();
    let checks = 0;
    createOwnerDocWatcher(l.subscribe, UID, () => checks++);
    l.server(ownerData());
    l.error(Object.assign(new Error("Missing or insufficient permissions."), { code: "permission-denied" }));
    assert.equal(checks, 1);
    l.error(new Error("again"));
    l.server(ownerData({ gen: 99 }));
    assert.equal(checks, 1, "the listener is over after its error");
  });

  test("a first answer that already isn't this person's (or no doc) runs the check at once", () => {
    for (const first of [ownerData({ uid: "uid-someone-else" }), null]) {
      const l = fakeListener();
      let checks = 0;
      createOwnerDocWatcher(l.subscribe, UID, () => checks++);
      l.server(first);
      assert.equal(checks, 1);
    }
  });

  test("watchOwnerDoc takes the listener seam; after stop nothing runs", () => {
    const l = fakeListener();
    let checks = 0;
    const stop = watchOwnerDoc(UID, () => checks++, l.subscribe);
    l.server(ownerData());
    stop();
    l.server(ownerData({ gen: 7 }));
    l.error(new Error("late"));
    assert.equal(checks, 0);
    assert.equal(l.stopped, 1);
  });
});

describe("the one-shot timer at the effective time (§2.4, §9 rows 8 and 10)", () => {
  const NOW = Date.UTC(2026, 9, 21, 12, 0, 0);
  const iso = (ms) => new Date(ms).toISOString();
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW }));
  afterEach(() => mock.timers.reset());

  test("fires once, a second after effectiveAt by the server's clock", () => {
    let fired = 0;
    watchDeadline(iso(NOW + 24 * 3_600_000), 0, () => fired++);
    mock.timers.tick(24 * 3_600_000);
    assert.equal(fired, 0, "not at the mark itself: the server must agree it passed");
    mock.timers.tick(1_000);
    assert.equal(fired, 1);
    mock.timers.tick(48 * 3_600_000);
    assert.equal(fired, 1, "one shot");
  });

  test("a browser clock 2 h slow or fast fires at the same real moment (the offset corrects it)", () => {
    for (const skew of [-7_200_000, 7_200_000]) {
      mock.timers.reset();
      mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW + skew }); // the browser's (wrong) clock
      let fired = 0;
      // the server says "now" is NOW, so the offset is −skew; the transfer is due one minute after the server's now
      watchDeadline(iso(NOW + 60_000), -skew, () => fired++);
      mock.timers.tick(60_999);
      assert.equal(fired, 0, `skew ${skew}`);
      mock.timers.tick(1);
      assert.equal(fired, 1, `skew ${skew}`);
    }
  });

  test("the recipient's lag: the same timer, that much later", () => {
    let fired = 0;
    watchDeadline(iso(NOW + 60_000), 0, () => fired++, 1_500);
    mock.timers.tick(62_499);
    assert.equal(fired, 0);
    mock.timers.tick(1);
    assert.equal(fired, 1);
  });

  test("an effective time already passed fires at once; a missing one never; stop() cancels", () => {
    let fired = 0;
    watchDeadline(iso(NOW - 5_000), 0, () => fired++);
    mock.timers.tick(0);
    assert.equal(fired, 1);
    watchDeadline(null, 0, () => fired++)();
    const stop = watchDeadline(iso(NOW + 10_000), 0, () => fired++);
    stop();
    mock.timers.tick(60_000);
    assert.equal(fired, 1);
  });

  test("past setTimeout's limit it re-arms instead of firing early", () => {
    let fired = 0;
    watchDeadline(iso(NOW + 3 * MAX_TIMEOUT_MS), 0, () => fired++);
    mock.timers.tick(3 * MAX_TIMEOUT_MS);
    assert.equal(fired, 0);
    mock.timers.tick(1_000);
    assert.equal(fired, 1);
  });
});

describe("the lock screen's words (§2.6)", () => {
  const AT = "2026-10-22T16:00:00.000Z";
  test("the former owner: the same sentence the server sends; a re-created account: owner.ts's sentence, word for word", () => {
    assert.equal(S.IDENTITY_MISMATCH, SERVER_IDENTITY_MISMATCH);
    assert.equal(S.transferredText("erin@example.edu", AT), transferredMessage("erin@example.edu", Date.parse(AT)));
    assert.equal(S.transferredText("erin@example.edu", AT), "You're no longer the App owner. Ownership moved to erin@example.edu on Oct 22, 2026, 12:00 PM ET.");
    assert.equal(S.lockText({ accessCode: "ownership_transferred", ownershipMovedTo: { email: "erin@example.edu", effectiveAt: AT } }), S.transferredText("erin@example.edu", AT));
    assert.equal(S.lockText({ accessCode: "owner_mismatch", ownershipMovedTo: null }), SERVER_IDENTITY_MISMATCH);
  });

  test("a 401 in the owner's tab after a due transfer says only what the tab knows; otherwise no owner sentence", () => {
    const t = { id: "t1", from: "owner@example.edu", to: "erin@example.edu", effectiveAt: AT, serverNow: AT };
    const due = S.lockText({ wasOwner: true, ownerTransfer: t, offsetMs: 0, clientNow: Date.parse(AT) + 1_000 });
    assert.equal(due, S.dueTransferSignedOutText("erin@example.edu", AT));
    assert.match(due, /if it has, this account no longer has access/);
    assert.equal(S.lockText({ wasOwner: true, ownerTransfer: t, offsetMs: 0, clientNow: Date.parse(AT) - 60_000 }), null, "not due yet");
    // the browser's clock says it is not due, the server-time offset says it is
    assert.equal(S.lockText({ wasOwner: true, ownerTransfer: t, offsetMs: 120_000, clientNow: Date.parse(AT) - 60_000 }), due);
    assert.equal(S.lockText({ wasOwner: false, ownerTransfer: t, offsetMs: 0, clientNow: Date.parse(AT) + 1_000 }), null, "the recipient isn't told that");
    assert.equal(S.lockText({}), null, "an ordinary removal: the tab just signs out");
  });
});

describe("ownership as an open tab sees it change", () => {
  const t = { id: "t1", from: "owner@example.edu", to: "erin@example.edu", effectiveAt: "2026-10-22T16:00:00.000Z", serverNow: "2026-10-21T16:00:00.000Z" };
  test("the recipient becomes the owner → the one notice; a cancelled transfer to them → its own notice; otherwise nothing", () => {
    assert.equal(S.ownershipNotice({ owner: false, ownerTransfer: t }, { owner: true, ownerTransfer: null }), "You're now the App owner.");
    assert.equal(S.ownershipNotice({ owner: false, ownerTransfer: t }, { owner: false, ownerTransfer: null }), S.RECIPIENT_TRANSFER_CANCELLED);
    assert.equal(S.ownershipNotice({ owner: true, ownerTransfer: t }, { owner: true, ownerTransfer: null }), null, "the owner cancelled it themselves");
    assert.equal(S.ownershipNotice({ owner: false, ownerTransfer: null }, { owner: false, ownerTransfer: null }), null);
  });
  test("the recipient: a lite answer without the transfer keeps the banner and asks a full answer to confirm (at once at the effective time, else at most every 30 min)", () => {
    const was = { owner: false, ownerTransfer: t };
    const liteWithout = { owner: false, ownerTransfer: null };
    assert.deepEqual(S.recipientLiteView(was, liteWithout, { trigger: "poll", sinceConfirmMs: 60_000 }), { ownerTransfer: t, confirm: false });
    assert.deepEqual(S.recipientLiteView(was, liteWithout, { trigger: "poll", sinceConfirmMs: S.RECIPIENT_CONFIRM_MS }), { ownerTransfer: t, confirm: true });
    assert.deepEqual(S.recipientLiteView(was, liteWithout, { trigger: "transfer", sinceConfirmMs: 0 }), { ownerTransfer: t, confirm: true });
    assert.deepEqual(S.recipientLiteView(was, { owner: false, ownerTransfer: t }, { trigger: "poll", sinceConfirmMs: 0 }), { ownerTransfer: t, confirm: false });
    assert.deepEqual(S.recipientLiteView(was, { owner: false, ownerTransfer: t }, { trigger: "transfer", sinceConfirmMs: 0 }).confirm, true);
    // the owner's own answers always read the doc: taken as they are; becoming the owner is taken at once
    assert.deepEqual(S.recipientLiteView({ owner: true, ownerTransfer: t }, { owner: true, ownerTransfer: null }, { trigger: "poll", sinceConfirmMs: 0 }), { ownerTransfer: null, confirm: false });
    assert.deepEqual(S.recipientLiteView(was, { owner: true, ownerTransfer: null }, { trigger: "row", sinceConfirmMs: 0 }), { ownerTransfer: null, confirm: false });
    assert.deepEqual(S.recipientLiteView(null, liteWithout, { trigger: "poll", sinceConfirmMs: 0 }), { ownerTransfer: null, confirm: false });
  });

  test("the owner and the recipient arm the timer; nobody else", () => {
    assert.equal(S.armsTransferTimer({ ownerTransfer: t }), true);
    assert.equal(S.armsTransferTimer({ ownerTransfer: null }), false);
  });
  test("a 403 coded ownership_transferred locks like no_access; a 401 reauth_required is not a lock", () => {
    assert.equal(accessDenied(new ApiError("You're no longer the App owner.", 403, "ownership_transferred")), true);
    assert.equal(accessDenied(new ApiError("x", 403, "no_access")), true);
    assert.equal(accessDenied(new ApiError("Only the App owner can do this.", 403)), false, "a refusal of one action");
    assert.equal(accessDenied(new ApiError("Confirm it's you", 401, "reauth_required")), false);
    assert.equal(accessDenied(new ApiError("Your sign-in expired.", 401)), true);
  });
});

describe("client fail-closed (§7)", () => {
  test("two checks in a row with no answer (503 or offline) → unconfirmed; one success clears it", () => {
    let s = S.CHECK_START;
    s = S.afterCheck(s, "unavailable");
    assert.deepEqual(s, { failures: 1, unconfirmed: false, retry: true }, "the first failure asks for one confirming retry");
    s = S.afterCheck(s, "unavailable");
    assert.deepEqual(s, { failures: 2, unconfirmed: true, retry: false });
    s = S.afterCheck(s, "unavailable");
    assert.equal(s.unconfirmed, true);
    assert.equal(s.retry, false, "no retry loop: later checks wait for the usual triggers");
    s = S.afterCheck(s, "ok");
    assert.deepEqual(s, { failures: 0, unconfirmed: false, retry: false });
  });

  test("a failure, a success, a failure is not 'twice in a row'; a denial or another refusal leaves the count alone", () => {
    let s = S.afterCheck(S.CHECK_START, "unavailable");
    s = S.afterCheck(s, "ok");
    s = S.afterCheck(s, "unavailable");
    assert.equal(s.unconfirmed, false);
    const before = S.afterCheck(S.CHECK_START, "unavailable");
    assert.deepEqual({ ...S.afterCheck(before, "other"), retry: undefined }, { failures: 1, unconfirmed: false, retry: undefined });
    assert.equal(S.afterCheck(before, "denied").failures, 1);
  });

  test("what counts as no answer: a 503 or any 5xx, or no status at all (a network error, a time limit); a denial is a denial", () => {
    assert.equal(S.classifyCheckError(new ApiError("Daily database limit reached", 503)), "unavailable");
    assert.equal(S.classifyCheckError(new ApiError("Something went wrong", 500)), "unavailable");
    assert.equal(S.classifyCheckError(new TypeError("Failed to fetch")), "unavailable");
    assert.equal(S.classifyCheckError(null), "unavailable");
    // round 10 (F1): a check cut off by its time limit got no answer either (status 0, code "timeout")
    assert.equal(S.classifyCheckError(new ApiError("The server didn't answer in time; it may still have saved. Refresh to check.", 0, "timeout")), "unavailable");
    assert.equal(S.classifyCheckError(new ApiError("Your sign-in expired.", 401)), "denied");
    assert.equal(S.classifyCheckError(new ApiError("x", 403, "ownership_transferred")), "denied");
    assert.equal(S.classifyCheckError(new ApiError("Slow down", 429)), "other");
    assert.ok(S.CONFIRM_RETRY_MS >= 5_000 && S.CONFIRM_RETRY_MS <= 60_000);
  });
});

describe("what every answer refreshes (§6 IP, §2.3 offset)", () => {
  test("each lite answer carries the IP the server saw and the server time; the watermark and the countdowns take both", () => {
    const at = Date.UTC(2026, 9, 21, 23, 52);
    const first = S.liveFieldsOf({ clientIp: "203.0.113.7", serverNow: new Date(at).toISOString() }, at - 1_500);
    assert.deepEqual(first, { clientIp: "203.0.113.7", offsetMs: 1_500 });
    // the person moved to another network: the next check brings the new address
    const next = S.liveFieldsOf({ clientIp: "2001:db8:85a3:0:0:8a2e:370:7334", serverNow: new Date(at + 60_000).toISOString() }, at + 60_000);
    assert.equal(next.clientIp, "2001:db8:85a3:0:0:8a2e:370:7334");
    assert.equal(next.offsetMs, 0);
    assert.equal(S.liveFieldsOf({ clientIp: null, serverNow: "" }).clientIp, null, "unknown stays unknown (the watermark says IP unknown)");
    assert.equal(S.liveFieldsOf({ clientIp: "  ", serverNow: "" }).clientIp, null);
    assert.equal(S.liveFieldsOf({ clientIp: "local", serverNow: "" }).clientIp, "local", "the emulators' address is shown as the server says it");
  });
});
