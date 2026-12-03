// Times the server decides, as the browser shows them (round 6 §2.3, §2.6). Pure, so node:test runs it with any clock.
// The browser decides nothing from these: the countdown and the tab's one-shot timer are display and trigger only;
// the server compares `effectiveAt` with its own clock on every request, whatever the browser's clock says.
import { when, whenWithYear } from "./time-text";

export const ET = "America/New_York";

const parse = (iso: string | number | null | undefined): number | null => {
  const t = typeof iso === "number" ? iso : Date.parse(iso ?? "");
  return Number.isFinite(t) ? t : null;
};

/** The server's clock minus the browser's at an answer (ms): add it to Date.now() to estimate the server's time. 0 when
 *  the answer carried no usable time. Positive when the browser's clock is behind. */
export function serverOffsetMs(serverNowIso: string | null | undefined, clientNow = Date.now()): number {
  const t = parse(serverNowIso);
  return t === null ? 0 : t - clientNow;
}

/** The server's time as this browser estimates it. */
export const serverClock = (offsetMs: number, clientNow = Date.now()): number => clientNow + offsetMs;

/** Milliseconds left until `iso` by the server's clock (never below 0), or null for a missing or bad time. */
export function msUntil(iso: string | null | undefined, offsetMs: number, clientNow = Date.now()): number | null {
  const t = parse(iso);
  return t === null ? null : Math.max(0, t - serverClock(offsetMs, clientNow));
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "23:59:59": hours, minutes and seconds left, rounded up so the last second shows 00:00:01, never a 00:00:00 early. */
export function countdownText(ms: number): string {
  const s = Math.max(0, Math.ceil((Number.isFinite(ms) ? ms : 0) / 1000));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** How long a tab waits before its one access check at an effective time: one second past it, by the server's clock
 *  (so the server agrees the time has passed), plus `lagMs`. null for a missing or bad time; 0 when it has already
 *  passed. */
export function dueDelayMs(iso: string | null | undefined, offsetMs: number, clientNow = Date.now(), lagMs = 0): number | null {
  const t = parse(iso);
  return t === null ? null : Math.max(0, t + 1_000 + lagMs - serverClock(offsetMs, clientNow));
}

/** The recipient's tab checks this much later than the old owner's (round 6 §2.8, measured in the browser): when both
 *  tabs are open, the old owner's check runs the completion alone instead of both colliding on the same records (with
 *  both at +1 s the old owner's lock took about 3.2 s on the emulator instead of 1.1 s). If the old owner has no tab
 *  open, the recipient's own check completes the transfer this much later; the effective time is the server's either
 *  way. */
export const RECIPIENT_LAG_MS = 1_500;

const plainSpaces = (s: string) => s.replace(/[  ]/g, " "); // newer ICU puts a narrow no-break space before AM/PM

/** "Oct 22, 2026, 9:40 PM ET": the words the server's messages use for the same instant (owner.ts formatEt; both are
 *  time-text.ts since round 9, QA U19). */
export function formatEt(at: string | number): string {
  const t = parse(at);
  return t === null ? "an unknown time" : whenWithYear(t);
}

/** "Oct 21, 8:40 PM ET": the same without the year, for a status line about something recent (time-text.ts `when`). */
export function formatEtShort(at: string | number): string {
  const t = parse(at);
  return t === null ? "an unknown time" : when(t);
}

/** "Oct 21, 2026": a date only, in New York. */
export function formatEtDate(at: string | number): string {
  const t = parse(at);
  if (t === null) return "an unknown date";
  return plainSpaces(new Date(t).toLocaleDateString("en-US", { timeZone: ET, month: "short", day: "numeric", year: "numeric" }));
}
