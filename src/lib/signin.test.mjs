import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NAVIGATION_WAIT_MS,
  navigationSlowMessage,
  popupClosedError,
  racePopupClosed,
  signInPopupMessage,
  signInWaitMessage,
  watchNavigation,
  watchOpenedPopup,
  withTimeout,
} from "./signin.ts";
import { resolveAuthDomain } from "./firebase.ts";

test("authDomain stays on the Firebase host unless the same-origin flag is on", () => {
  assert.equal(
    resolveAuthDomain({
      envDomain: "cmu-scheduler.firebaseapp.com",
      hostname: "cmu-scheduler-pi.vercel.app",
      sameOrigin: false,
    }),
    "cmu-scheduler.firebaseapp.com",
  );
  assert.equal(
    resolveAuthDomain({
      envDomain: "cmu-scheduler.firebaseapp.com",
      hostname: "cmu-scheduler-pi.vercel.app",
      sameOrigin: true,
    }),
    "cmu-scheduler-pi.vercel.app",
  );
});

test("popup close and timeout have a readable message", () => {
  assert.match(signInPopupMessage("auth/popup-closed-by-user"), /closed/i);
  assert.equal(signInPopupMessage("auth/timeout"), signInWaitMessage());
  assert.match(signInWaitMessage(), /too long/i);
});

test("round 6 §4.1: a site address Google sign-in doesn't know yet says who adds it, and where in the handoff guide", () => {
  assert.equal(
    signInPopupMessage("auth/unauthorized-domain"),
    "This site address isn't set up for Google sign-in yet. The project owner must add it (handoff guide, step 5).",
  );
  assert.equal(signInPopupMessage("auth/internal-error"), "Google sign-in could not complete. Try again.");
});

test("withTimeout rejects when the popup never returns", async () => {
  await assert.rejects(
    withTimeout(new Promise(() => {}), 10, "timed out"),
    /timed out/,
  );
  assert.equal(await withTimeout(Promise.resolve("ok"), 50), "ok");
});

test("watchOpenedPopup waits until the window opened, then closed", async () => {
  const popup = { closed: true };
  const pending = [];
  const wait = (ms) => new Promise((resolve) => pending.push({ ms, resolve }));
  const watch = watchOpenedPopup(() => popup, { pollMs: 10, graceMs: 5, wait });
  await Promise.resolve();
  assert.equal(pending[0]?.ms, 10);
  popup.closed = false;
  pending.shift().resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(pending[0]?.ms, 10);
  popup.closed = true;
  pending.shift().resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(pending[0]?.ms, 5);
  pending.shift().resolve();
  await watch.closed;
  watch.stop();
});

test("racePopupClosed rejects about a second after close and still honors the 60s cap", async () => {
  const closed = Promise.resolve();
  await assert.rejects(racePopupClosed(new Promise(() => {}), closed, 200), (e) => {
    assert.equal(e.code, "auth/popup-closed-by-user");
    return /closed/i.test(e.message);
  });
  assert.equal(await racePopupClosed(Promise.resolve("ok"), new Promise(() => {}), 200), "ok");
  assert.equal(popupClosedError().code, "auth/popup-closed-by-user");
});

test("round 8 U01: after the handoff to the app, busy clears with a line to reload if the page is still here past the wait", async () => {
  const pending = [];
  const wait = (ms) => new Promise((resolve) => pending.push({ ms, resolve }));
  let slow = 0;
  watchNavigation(() => slow++, { wait });
  assert.equal(pending[0]?.ms, NAVIGATION_WAIT_MS);
  assert.equal(NAVIGATION_WAIT_MS, 8_000);
  pending.shift().resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(slow, 1, "the page is still here after the wait: busy clears and the line shows");
  // a finished navigation unmounts the page, which cancels the watch: no stale line, no state change on a gone page
  const cancel = watchNavigation(() => slow++, { wait });
  cancel();
  pending.shift().resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(slow, 1);
  assert.equal(navigationSlowMessage(), "Taking longer than usual… reload this page.");
});
