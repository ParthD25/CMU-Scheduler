// node --test src/lib/countdown.test.mjs — round 6 §2.3/§2.6: the times the server decides, as the browser shows them.
// The countdown and the tab's timer are display/trigger only; these pin the arithmetic and the words.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const C = await import("./countdown.ts");
const { formatEt: serverFormatEt } = await import("./owner.ts");

const BROWSER_NOW = Date.UTC(2026, 9, 21, 23, 52, 0); // the browser's clock
const iso = (ms) => new Date(ms).toISOString();

test("server offset: serverNow − the browser's clock at the answer; 0 for a missing or bad time", () => {
  assert.equal(C.serverOffsetMs(iso(BROWSER_NOW + 7_200_000), BROWSER_NOW), 7_200_000, "a browser 2 h slow");
  assert.equal(C.serverOffsetMs(iso(BROWSER_NOW - 7_200_000), BROWSER_NOW), -7_200_000, "a browser 2 h fast");
  assert.equal(C.serverOffsetMs(null, BROWSER_NOW), 0);
  assert.equal(C.serverOffsetMs("not a time", BROWSER_NOW), 0);
  assert.equal(C.serverClock(5_000, BROWSER_NOW), BROWSER_NOW + 5_000);
});

test("time left is counted on the server's clock, whatever the browser's clock says (§9 row 8)", () => {
  const effectiveAt = iso(BROWSER_NOW + 3_600_000); // 1 h ahead by the server's clock (offset 0)
  assert.equal(C.msUntil(effectiveAt, 0, BROWSER_NOW), 3_600_000);
  // the same moment seen from a browser whose clock is 2 h behind: the offset corrects it, the answer is the same
  const slowBrowser = BROWSER_NOW - 7_200_000;
  assert.equal(C.msUntil(effectiveAt, C.serverOffsetMs(iso(BROWSER_NOW), slowBrowser), slowBrowser), 3_600_000);
  const fastBrowser = BROWSER_NOW + 7_200_000;
  assert.equal(C.msUntil(effectiveAt, C.serverOffsetMs(iso(BROWSER_NOW), fastBrowser), fastBrowser), 3_600_000);
  assert.equal(C.msUntil(iso(BROWSER_NOW - 1), 0, BROWSER_NOW), 0, "never below zero");
  assert.equal(C.msUntil(null, 0, BROWSER_NOW), null);
});

test("the countdown text: hh:mm:ss, rounded up so the last second is 00:00:01", () => {
  assert.equal(C.countdownText(24 * 3_600_000), "24:00:00");
  assert.equal(C.countdownText(23 * 3_600_000 + 59 * 60_000 + 59_000), "23:59:59");
  assert.equal(C.countdownText(61_000), "00:01:01");
  assert.equal(C.countdownText(1), "00:00:01");
  assert.equal(C.countdownText(0), "00:00:00");
  assert.equal(C.countdownText(-5_000), "00:00:00");
  assert.equal(C.countdownText(Number.NaN), "00:00:00");
});

test("the tab's one check waits until a second past the effective time, by the server's clock", () => {
  const effectiveAt = iso(BROWSER_NOW + 60_000);
  assert.equal(C.dueDelayMs(effectiveAt, 0, BROWSER_NOW), 61_000);
  // a browser 2 h behind the server: same wait (the offset is added), never 2 h late
  assert.equal(C.dueDelayMs(effectiveAt, 7_200_000, BROWSER_NOW - 7_200_000), 61_000);
  assert.equal(C.dueDelayMs(iso(BROWSER_NOW - 10_000), 0, BROWSER_NOW), 0, "already past: check at once");
  assert.equal(C.dueDelayMs("", 0, BROWSER_NOW), null);
  // the recipient's tab: the same wait plus its lag, so the old owner's tab completes the transfer alone
  assert.equal(C.dueDelayMs(effectiveAt, 0, BROWSER_NOW, C.RECIPIENT_LAG_MS), 61_000 + C.RECIPIENT_LAG_MS);
  assert.ok(C.RECIPIENT_LAG_MS >= 1_000 && C.RECIPIENT_LAG_MS <= 5_000);
});

test("ET words match the server's own (owner.ts formatEt), in EDT and EST, with plain spaces", () => {
  for (const ms of [Date.UTC(2026, 9, 22, 1, 40), Date.UTC(2027, 0, 15, 17, 5), Date.UTC(2026, 10, 1, 6, 30)]) {
    assert.equal(C.formatEt(ms), serverFormatEt(ms));
    assert.equal(C.formatEt(iso(ms)), serverFormatEt(ms), "an ISO string reads the same");
  }
  assert.equal(C.formatEt(Date.UTC(2026, 9, 22, 1, 40)), "Oct 21, 2026, 9:40 PM ET");
  assert.ok(!/[  ]/.test(C.formatEt(Date.UTC(2026, 9, 22, 1, 40))));
  assert.equal(C.formatEtShort(Date.UTC(2026, 9, 22, 0, 40)), "Oct 21, 8:40 PM ET");
  assert.equal(C.formatEtDate("2026-10-22T01:40:00.000Z"), "Oct 21, 2026");
  assert.equal(C.formatEt("nonsense"), "an unknown time");
});
