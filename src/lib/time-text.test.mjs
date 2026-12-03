// node --test src/lib/time-text.test.mjs — round 9 (QA U19, A12): one time format, 12-hour New York time with the zone,
// and a rate limit's wait as a clock time. The old formatters (files.ts when, owner.ts and countdown.ts formatEt) are
// thin wrappers over it, so they say the same words.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const T = await import("./time-text.ts");
const files = await import("./files.ts");
const { formatEt: serverFormatEt } = await import("./owner.ts");
const C = await import("./countdown.ts");

const src = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("when: 'Oct 26, 4:44 PM ET', in EDT and EST, with plain spaces; '—' for none", () => {
  assert.equal(T.when(Date.UTC(2026, 9, 26, 20, 44)), "Oct 26, 4:44 PM ET"); // EDT, UTC-4
  assert.equal(T.when("2026-10-26T20:44:00.000Z"), "Oct 26, 4:44 PM ET", "an ISO string reads the same");
  assert.equal(T.when(new Date(Date.UTC(2026, 9, 26, 20, 44))), "Oct 26, 4:44 PM ET", "so does a Date");
  assert.equal(T.when(Date.UTC(2027, 0, 15, 17, 5)), "Jan 15, 12:05 PM ET"); // EST, UTC-5
  assert.equal(T.when(Date.UTC(2026, 9, 27, 2, 30)), "Oct 26, 10:30 PM ET", "the day is New York's, not UTC's");
  assert.ok(!/[  ]/.test(T.when(Date.UTC(2026, 9, 26, 20, 44))));
  for (const bad of [null, undefined, "", "nonsense", Number.NaN]) assert.equal(T.when(bad), "—");
});

test("whenWithYear: 'Oct 21, 2026, 9:40 PM ET'; '—' for none", () => {
  assert.equal(T.whenWithYear(Date.UTC(2026, 9, 22, 1, 40)), "Oct 21, 2026, 9:40 PM ET");
  assert.equal(T.whenWithYear("nonsense"), "—");
});

test("the old formatters are wrappers and say the same words", () => {
  const ms = Date.UTC(2026, 9, 26, 20, 44);
  assert.equal(files.when(new Date(ms).toISOString()), "Oct 26, 4:44 PM ET", "files.ts when gains the zone (U19)");
  assert.equal(files.when(null), "—");
  assert.equal(serverFormatEt(ms), T.whenWithYear(ms));
  assert.equal(C.formatEt(ms), T.whenWithYear(ms));
  assert.equal(C.formatEtShort(ms), T.when(ms));
  assert.equal(C.formatEt("nonsense"), "an unknown time", "a sentence keeps its own words for a bad time");
  // no second copy of the format: each wrapper calls time-text.ts
  for (const file of ["./files.ts", "./owner.ts", "./countdown.ts"]) {
    assert.match(src(file), /from "\.\/time-text"/, `${file} imports time-text.ts`);
  }
  assert.ok(!/toLocaleString/.test(src("./files.ts")), "files.ts formats no time itself");
  assert.ok(!/toLocaleString/.test(src("./owner.ts")), "owner.ts formats no time itself");
});

// 4:41:06 PM EDT on Oct 26, 2026, plus the server's 3534 s, is 5:40 PM (the case QA A12 saw as "Try again in 3534s")
const NOW = Date.UTC(2026, 9, 26, 20, 41, 6);

test("retryText: a clock time and a rough wait instead of seconds (A12)", () => {
  assert.equal(T.retryText(3_534_000, NOW), "Try again at 5:40 PM (in about 59 min)");
  assert.equal(T.retryText(5 * 60_000, NOW), "Try again at 4:47 PM (in about 5 min)", "the clock rounds up to the minute");
  assert.equal(T.retryText(20_000, NOW), "Try again at 4:42 PM (in under a minute)");
  assert.equal(T.retryText(0, NOW), "Try again at 4:42 PM (in under a minute)");
  assert.equal(T.retryText(-5, NOW), "Try again at 4:42 PM (in under a minute)", "never a time in the past");
  assert.equal(T.retryText(Number.NaN, NOW), "Try again at 4:42 PM (in under a minute)");
  assert.equal(T.retryText(65 * 60_000, NOW), "Try again at 5:47 PM (in about 1 hr 5 min)");
  assert.equal(T.retryText(2 * 3_600_000, NOW), "Try again at 6:42 PM (in about 2 hr)");
  assert.ok(!/\d+s\b/.test(T.retryText(3_534_000, NOW)), "no raw seconds");
});

test("retryText: a wait past midnight in New York names the day", () => {
  const late = Date.UTC(2026, 9, 27, 3, 50); // 11:50 PM EDT on Oct 26
  assert.equal(T.retryText(15 * 60_000, late), "Try again at Oct 27, 12:05 AM (in about 15 min)");
  assert.equal(T.retryText(5 * 60_000, late), "Try again at 11:55 PM (in about 5 min)");
});
