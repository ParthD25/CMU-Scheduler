import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";
const { ASK_RATE_PER_HOUR, allowAskHits, askLimitText, estimateTokens, hourlyLimitText, inputTokenError } = await import("./assistant-limits.ts");

test("allowAskHits permits 30 per hour and refuses the 31st", () => {
  const now = 1_000_000;
  let hits = [];
  for (let i = 0; i < ASK_RATE_PER_HOUR; i++) {
    const r = allowAskHits(hits, now + i * 1000);
    assert.equal(r.ok, true);
    hits = r.next;
  }
  const blocked = allowAskHits(hits, now + ASK_RATE_PER_HOUR * 1000);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfterSec > 0);
  const later = allowAskHits(hits, now + 60 * 60 * 1000 + 1);
  assert.equal(later.ok, true);
});

test("allowAskHits: with more hits than the limit, the wait is until the count drops below it (round 9 review)", () => {
  const now = 10 * 60 * 60 * 1000;
  const min = 60 * 1000;
  // 30 hits one minute apart, the newest 1 min ago (a staff member's questions), against an advisor limit of 10
  const hits = Array.from({ length: 30 }, (_, i) => now - (30 - i) * min);
  const r = allowAskHits(hits, now, 10);
  assert.equal(r.ok, false);
  // 21 of the 30 must expire to leave 9; the 21st oldest was asked 10 min ago, so it expires in 50 min
  assert.equal(r.retryAfterSec, 50 * 60);
  assert.equal(allowAskHits(hits, now + r.retryAfterSec * 1000 - 1000, 10).ok, false, "a second early: still refused");
  assert.equal(allowAskHits(hits, now + r.retryAfterSec * 1000, 10).ok, true, "at the stated time: allowed");
  // exactly the limit (the usual case): the oldest hit's expiry, as before; unsorted input is fine
  const ten = hits.slice(-10).reverse();
  assert.equal(allowAskHits(ten, now, 10).retryAfterSec, 50 * 60);
});

test("inputTokenError enforces the per-request cap", () => {
  assert.equal(inputTokenError("sys", "short"), null);
  const huge = "x".repeat(40_000);
  assert.match(inputTokenError("sys", huge, 100), /too large for Ask/);
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("abcdefgh"), 2);
});

test("round 9 (QA A12): the advisor's limits say when to try again as a clock time and minutes, never seconds", () => {
  const now = Date.parse("2026-10-26T20:41:00Z"); // 4:41 PM in New York
  assert.equal(askLimitText(10, 3534, now), "You've used this hour's 10 questions. Try again at 5:40 PM (in about 59 min).");
  assert.equal(hourlyLimitText("Workbook downloads", 30, 90, now), "Workbook downloads are limited to 30 an hour. Try again at 4:43 PM (in about 2 min).");
  assert.equal(hourlyLimitText("Direct edits", 60, 20, now), "Direct edits are limited to 60 an hour. Try again at 4:42 PM (in under a minute).");
  assert.doesNotMatch(askLimitText(10, 3534, now), /\d+s\b/);
});
