// Season / year defaults for "Start a new term". Fall starts on 1 August for this helper; round 9 (QA D7): the form's
// default is the next term from today (suggestNewTerm), not always the upcoming Fall. Round 9 (QA A2): the last day
// of a term, the one place the Access page's advisor end date and advisors.ts read it from.

/** Next upcoming Fall year. After this fall has started (1 Aug), that is next calendar year. */
export function upcomingFallYear(now: Date = new Date()): number {
  const year = now.getFullYear();
  const month = now.getMonth(); // 0 = Jan, 7 = Aug
  return month >= 7 ? year + 1 : year;
}

/**
 * Year for "Start a new term". Upcoming Fall, even if that Fall already exists — staff pick another year
 * themselves. `taken` is unused on this path (kept so callers do not have to change).
 */
export function suggestNewTermYear(
  _taken: Iterable<string>,
  now: Date = new Date(),
  past = false,
  existingYears: Iterable<number> = [],
): number {
  if (past) {
    const oldest = Math.min(now.getFullYear(), ...existingYears);
    return Math.max(2000, oldest - 1);
  }
  return Math.min(2100, upcomingFallYear(now));
}

/** The term after today's (round 9, QA D7), as "Start a new term" suggests it: Spring runs from 1 January, Summer from 1
 *  June (the day after Spring's last, termEnd below), Fall from 1 August (upcomingFallYear), so Jan–May suggests that
 *  year's Summer, Jun–Jul that year's Fall, and Aug–Dec next year's Spring. Oct 2026 → Spring 2027, never Fall 2027,
 *  whose files would trip Upload's "This file may be for another term" warning. Local time, like upcomingFallYear. */
export function nextTermFrom(now: Date = new Date()): { season: "Spring" | "Summer" | "Fall"; year: number } {
  const year = now.getFullYear();
  const month = now.getMonth(); // 0 = Jan, 5 = Jun, 7 = Aug
  if (month < 5) return { season: "Summer", year };
  if (month < 7) return { season: "Fall", year };
  return { season: "Spring", year: year + 1 };
}

/** Season and year for "Start a new term" (round 9, QA D7): the next term from today (nextTermFrom), even if it already
 *  exists (staff pick another themselves); a past year stays Fall of the year before the oldest on file. 2000–2100. */
export function suggestNewTerm(
  now: Date = new Date(),
  past = false,
  existingYears: Iterable<number> = [],
): { season: "Spring" | "Summer" | "Fall"; year: number } {
  if (past) return { season: "Fall", year: suggestNewTermYear([], now, true, existingYears) };
  const next = nextTermFrom(now);
  return { season: next.season, year: Math.max(2000, Math.min(2100, next.year)) };
}

/** The last day of a term as "YYYY-MM-DD" (round 9, QA A2): Spring → May 31, Summer → Aug 31, Fall (and anything else) →
 *  Dec 31. The Add advisor form's "Access ends" defaults to it for the term picked, recalculated when the pick changes. */
export function termEnd(season: string, year: number): string {
  const y = String(year).padStart(4, "0");
  if (season === "Spring") return `${y}-05-31`;
  if (season === "Summer") return `${y}-08-31`;
  return `${y}-12-31`;
}

/** A default end date from a term (round 9, QA A2): the term's last day, cut to `maxYmd` (an advisor's access lasts at
 *  most a year) and said so, so the form's hint matches the date it shows. Round 9 review: and raised to `minYmd`
 *  (today) for a term that has already ended, said so too (`ended`), since a past date is refused on the first Add. No
 *  term: `maxYmd`, with no term end. */
export function cappedTermEnd(
  term: { season: string; year: number } | null | undefined,
  maxYmd: string,
  minYmd = "",
): { ymd: string; end: string | null; capped: boolean; ended: boolean } {
  if (!term) return { ymd: maxYmd, end: null, capped: false, ended: false };
  const end = termEnd(term.season, term.year);
  if (end > maxYmd) return { ymd: maxYmd, end, capped: true, ended: false };
  if (end < minYmd) return { ymd: minYmd, end, capped: false, ended: true };
  return { ymd: end, end, capped: false, ended: false };
}
