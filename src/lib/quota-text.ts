// The Spark plan's daily database limit (50,000 reads a day; it resets at midnight Pacific), in words both sides use.
// The server answers 503 with QUOTA_MESSAGE (firebaseAdmin.errorResponse, or "…, but <QUOTA_MESSAGE>" after work that
// was done). PR Q: the browser notices that answer on ANY call, including the ones a page used to swallow and then show
// what it had (the run's own seats, no acknowledgements), and the shell says so in one line until the reset. Pure apart
// from the tiny store (no React here: the server imports QUOTA_MESSAGE); node --test runs it.

export const QUOTA_MESSAGE = "Daily database limit reached; resets at midnight Pacific. Try again after the reset.";

/** The shell's line while the limit is reached. */
export const QUOTA_BANNER = "Daily database limit reached; it resets at midnight Pacific.";
export const QUOTA_BANNER_DETAIL = "Until then figures that need the database show — or may be out of date, and changes can't be saved.";

/** Whether an API failure is the daily limit: a 503 whose words are, or end a sentence with, QUOTA_MESSAGE. */
export function quotaReached(e: unknown): boolean {
  const x = e as { status?: unknown; message?: unknown } | null;
  return !!x && x.status === 503 && typeof x.message === "string" && x.message.includes("Daily database limit reached");
}

const DAY_MS = 86_400_000;
/** Midnight Pacific at or before `now` (the wall-clock time since midnight taken off; an hour off after 2 AM on the two
 *  daylight-saving days, as monitor-gcp.ts pacificMidnight, which lives server-side). */
function pacificMidnight(now: number): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(now));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return now - ((get("hour") % 24) * 3600 + get("minute") * 60 + get("second")) * 1000 - (((now % 1000) + 1000) % 1000);
}
/** When the daily limit next resets: the next midnight Pacific (25 hours on from today's lands before 2 AM of the next
 *  day, where the wall clock is exact, a 23- or 25-hour day included). */
export const nextQuotaReset = (now: number): number => pacificMidnight(pacificMidnight(now) + DAY_MS + 3_600_000);

/** Until when the line is up (0: never raised). */
let until = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((fn) => fn());
/**
 * A failed API call: a quota 503 raises the line until the next reset. A later success does NOT lower it (review of
 * 9c1b563): a call that needs no Firestore read (the engine, a version the server holds in memory, a warm auth cache)
 * succeeds all day while every read is still refused, and on a page whose calls answer in any order it hid the line
 * while the figures it explains showed "—". The quota is daily, so nothing before midnight Pacific can lift it.
 */
export function noteFailure(e: unknown): void {
  if (!quotaReached(e)) return;
  const now = Date.now();
  const was = now < until;
  until = Math.max(until, nextQuotaReset(now));
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    tell();
  }, until - now);
  if (!was) tell();
}
export const subscribeQuota = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export const quotaNow = (): boolean => Date.now() < until;
