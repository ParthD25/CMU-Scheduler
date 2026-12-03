// One way to show a time (round 9, QA U19): 12-hour, New York time, with the zone, e.g. "Oct 26, 4:44 PM ET", on every
// page and in the server's messages alike. Pure, so node --test runs it with any clock and the server can use it too.
// files.ts `when`, owner.ts and countdown.ts `formatEt` are thin wrappers over these.

export const ET = "America/New_York";

const plainSpaces = (s: string) => s.replace(/[  ]/g, " "); // newer ICU puts a narrow no-break space before AM/PM

/** The instant in ms, or null for a missing or bad time. */
const parse = (d: string | number | Date | null | undefined): number | null => {
  if (d === null || d === undefined || d === "") return null;
  const t = d instanceof Date ? d.getTime() : typeof d === "number" ? d : Date.parse(d);
  return Number.isFinite(t) ? t : null;
};

const fmt = (t: number, opts: Intl.DateTimeFormatOptions) => plainSpaces(new Date(t).toLocaleString("en-US", { timeZone: ET, ...opts }));

/** "Oct 26, 4:44 PM ET"; "—" for a missing or bad time (a table cell). */
export function when(d: string | number | Date | null | undefined): string {
  const t = parse(d);
  return t === null ? "—" : `${fmt(t, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} ET`;
}

/** "Oct 22, 2026, 9:40 PM ET": the same with the year, for a time that may be far off (an ownership transfer, an
 *  email). "—" for a missing or bad time. */
export function whenWithYear(d: string | number | Date | null | undefined): string {
  const t = parse(d);
  return t === null ? "—" : `${fmt(t, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })} ET`;
}

/** "5:40 PM": the clock time only, in New York. */
const clock = (t: number) => fmt(t, { hour: "numeric", minute: "2-digit" });
/** "2026-10-26": the day in New York, to tell whether two instants fall on the same day there. */
const dayEt = (t: number) => new Date(t).toLocaleDateString("en-CA", { timeZone: ET });

/** "about 59 min", "about 1 hr 5 min", "under a minute". */
function roughly(ms: number): string {
  if (ms < 60_000) return "under a minute";
  const mins = Math.ceil(ms / 60_000);
  if (mins < 60) return `about ${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `about ${h} hr${m ? ` ${m} min` : ""}`;
}

/** A rate limit's wait in words (round 9, QA A12): "Try again at 5:40 PM (in about 59 min)" instead of "Try again in
 *  3534s". `ms` is the wait the server worked out; the clock time is rounded UP to the minute so trying at the time
 *  shown never lands a few seconds early. Another day in New York adds the date: "Try again at Oct 27, 12:05 AM (…)". */
export function retryText(ms: number, now: number = Date.now()): string {
  const wait = Math.max(0, Number.isFinite(ms) ? ms : 0);
  const at = Math.ceil((now + wait) / 60_000) * 60_000;
  const time = dayEt(at) === dayEt(now) ? clock(at) : fmt(at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return `Try again at ${time} (in ${roughly(wait)})`;
}
