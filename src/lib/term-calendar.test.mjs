import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";
import { suggestNewTermYear, upcomingFallYear } from "./term-calendar.ts";

test("upcoming fall after this fall's start is next year (Oct 2026 → 2027)", () => {
  assert.equal(upcomingFallYear(new Date(2026, 9, 17)), 2027);
  assert.equal(upcomingFallYear(new Date(2026, 7, 1)), 2027);
  assert.equal(upcomingFallYear(new Date(2026, 6, 31)), 2026);
  assert.equal(upcomingFallYear(new Date(2027, 0, 15)), 2027);
});

test("new-term year is the upcoming Fall even if that Fall is already taken (Oct 2026 → 2027)", () => {
  assert.equal(suggestNewTermYear(["Fall-2027"], new Date(2026, 9, 17)), 2027);
  assert.equal(suggestNewTermYear(["Fall-2026", "Fall-2027"], new Date(2026, 9, 17)), 2027);
  assert.equal(suggestNewTermYear([], new Date(2026, 9, 17)), 2027);
  assert.equal(suggestNewTermYear([], new Date(2026, 2, 1)), 2026);
  assert.equal(suggestNewTermYear(new Set(), new Date(2026, 9, 17), true, [2027, 2026]), 2025);
});

test("round 9 (QA A2): termEnd is a term's last day, and cappedTermEnd cuts it to the most allowed and says so", async () => {
  const C = await import("./term-calendar.ts");
  const A = await import("./advisors.ts");
  assert.equal(C.termEnd("Spring", 2027), "2027-05-31");
  assert.equal(C.termEnd("Summer", 2027), "2027-08-31");
  assert.equal(C.termEnd("Fall", 2026), "2026-12-31");
  assert.equal(C.termEnd("Fall", 999), "0999-12-31");
  assert.equal(A.termEndYmd("Summer", 2030), C.termEnd("Summer", 2030), "advisors.ts reads the one rule");
  const max = "2027-10-27"; // a year from Oct 26, 2026
  assert.deepEqual(C.cappedTermEnd({ season: "Spring", year: 2027 }, max), { ymd: "2027-05-31", end: "2027-05-31", capped: false, ended: false });
  // QA A2: a Fall 2027 term ends after the one-year limit, so the date is the limit and the hint says why
  assert.deepEqual(C.cappedTermEnd({ season: "Fall", year: 2027 }, max), { ymd: max, end: "2027-12-31", capped: true, ended: false });
  assert.deepEqual(C.cappedTermEnd(null, max), { ymd: max, end: null, capped: false, ended: false });
  assert.deepEqual(C.cappedTermEnd({ season: "Fall", year: 2026 }, "2026-12-31"), { ymd: "2026-12-31", end: "2026-12-31", capped: false, ended: false }, "the last allowed day itself is not cut");
  // round 9 review: a term that has ended defaults to today (a past day is refused on the first Add), and says so
  const today = "2026-10-26";
  assert.deepEqual(C.cappedTermEnd({ season: "Summer", year: 2026 }, max, today), { ymd: today, end: "2026-08-31", capped: false, ended: true });
  assert.deepEqual(C.cappedTermEnd({ season: "Spring", year: 2001 }, max, today), { ymd: today, end: "2001-05-31", capped: false, ended: true });
  assert.deepEqual(C.cappedTermEnd({ season: "Fall", year: 2026 }, max, today), { ymd: "2026-12-31", end: "2026-12-31", capped: false, ended: false });
  assert.equal(C.cappedTermEnd({ season: "Fall", year: 2026 }, "2027-10-27", "2026-12-31").ended, false, "the last day itself has not ended");
  assert.equal(A.advisorDateError(C.cappedTermEnd({ season: "Summer", year: 2026 }, max, today).ymd, new Date("2026-10-26T16:00:00Z")), null, "the default passes the Add check");
});

test("round 9 (QA D7): a new term defaults to the next term from today, not always the upcoming Fall", async () => {
  const C = await import("./term-calendar.ts");
  // QA's day: Oct 27, 2026 suggested Fall 2027, which tripped Upload's wrong-term warning; the next term is Spring 2027
  assert.deepEqual(C.nextTermFrom(new Date(2026, 9, 27)), { season: "Spring", year: 2027 });
  assert.deepEqual(C.nextTermFrom(new Date(2026, 11, 31)), { season: "Spring", year: 2027 });
  assert.deepEqual(C.nextTermFrom(new Date(2026, 7, 1)), { season: "Spring", year: 2027 }, "Fall starts 1 August");
  assert.deepEqual(C.nextTermFrom(new Date(2026, 6, 31)), { season: "Fall", year: 2026 });
  assert.deepEqual(C.nextTermFrom(new Date(2026, 5, 1)), { season: "Fall", year: 2026 }, "Summer starts 1 June");
  assert.deepEqual(C.nextTermFrom(new Date(2026, 4, 31)), { season: "Summer", year: 2026 });
  assert.deepEqual(C.nextTermFrom(new Date(2026, 0, 1)), { season: "Summer", year: 2026 }, "Spring starts 1 January");
  assert.deepEqual(C.suggestNewTerm(new Date(2026, 9, 27)), { season: "Spring", year: 2027 });
  // a past year is unchanged: Fall of the year before the oldest on file
  assert.deepEqual(C.suggestNewTerm(new Date(2026, 9, 27), true, [2027, 2026]), { season: "Fall", year: 2025 });
  assert.deepEqual(C.suggestNewTerm(new Date(2100, 9, 27)), { season: "Spring", year: 2100 }, "never past the form's max year");
  // the form reads it
  const { readFileSync } = await import("node:fs");
  const form = readFileSync(new URL("../components/NewTermForm.tsx", import.meta.url), "utf8");
  assert.match(form, /suggestNewTerm\(new Date\(\), past, terms\.map\(\(t\) => t\.year\)\)/);
  assert.match(form, /useState<Season>\(suggested\.season\)/);
  assert.ok(!/useState<Season>\("Fall"\)/.test(form), "the season is no longer always Fall");
});
