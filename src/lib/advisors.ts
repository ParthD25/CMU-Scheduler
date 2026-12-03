// Advisor access (brief 4): pure helpers shared by the browser, the routes and node:test. No Firebase here.
// An advisor is an access/{email} row with role "advisor": the program(s) and term(s) Erin picked, a required end
// date (at most a year out), a .edu address. Expiry is checked on every request (roles.roleFor), never only at
// sign-in, so a removed or expired advisor is refused on their next call.
import { SEASONS } from "./new-term";
import { advisorAccessOf, downloadOf, type AdvisorAccess } from "./permissions";
import { accessEmail, expiresAtOf, isEduEmail } from "./roles";
import { termEnd } from "./term-calendar";
import { cutWhole } from "./choices";

export const ADVISOR_MAX_DAYS = 366; // "max 1 year out"
export const ADVISOR_EXPIRING_SOON_DAYS = 14;
export const ADVISOR_MAX_PROGRAMS = 20;
export const ADVISOR_MAX_TERMS = 20;
export const ADVISOR_NOTE_MAX = 300;
export const HEINZ_TZ = "America/New_York";

/** One advisor row (access/{email} with role "advisor"), timestamps as ISO strings. */
export interface AdvisorGrant {
  email: string;
  name: string | null;
  /** Program codes as they appear in the data (BIDA, MISM, …). */
  programs: string[];
  /** Term ids Erin picked; ignored when `newestTermOnly`. Deleted terms drop out when the scope is resolved. */
  terms: string[];
  /** "The newest term only": the newest live term of `workspaceId` with a schedule (round 10, A6: never a test or past
   *  term, nor one with no build yet, in season order), resolved on every request. */
  newestTermOnly: boolean;
  /** Round 10 (A6): also every term of `workspaceId` with a run marked final. parseAdvisorDoc always sets it (a row
   *  written before round 10 reads false); optional so an answer from before still reads. */
  autoPublished?: boolean;
  /** The workspace whose terms were picked (advisors are never workspace members). */
  workspaceId: string;
  expiresAt: string;
  note: string | null;
  /** Round 5: "edit" applies changes directly, "read" files change requests. A row written before reads. */
  access: AdvisorAccess;
  /** Round 5: the workbook download (and every export); a row written before keeps it on. */
  download: boolean;
  addedBy: string;
  addedAt: string;
  updatedBy: string;
  updatedAt: string;
  lastSignInAt: string | null;
}

/** `expiresInDays` counts calendar days in Heinz local time: 0 = access ends today, 1 = tomorrow (negative once over). */
export type AdvisorStatus = { status: "active" | "expired"; expiresInDays: number; expiringSoon: boolean };

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

export { expiresAtOf };

/** The expiry of a stored access doc (object form only: a bare role string has none, so it is never active). */
export function storedExpiry(stored: unknown): number | null {
  if (!stored || typeof stored !== "object") return null;
  return expiresAtOf((stored as { expiresAt?: unknown }).expiresAt);
}

export const isAdvisorActive = (stored: unknown, now = Date.now()): boolean => {
  const exp = storedExpiry(stored);
  return exp !== null && exp > now;
};

const strList = (v: unknown, max: number): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()).slice(0, max) : [];

const iso = (v: unknown): string => {
  const t = expiresAtOf(v);
  return t === null ? "" : new Date(t).toISOString();
};

/** access/{email} data → AdvisorGrant, or null when the doc is not an advisor row. Never throws on odd data. */
export function parseAdvisorDoc(email: string, data: Record<string, unknown> | undefined | null): AdvisorGrant | null {
  if (!data || data.role !== "advisor") return null;
  const exp = expiresAtOf(data.expiresAt);
  return {
    email,
    name: typeof data.name === "string" && data.name.trim() ? data.name.trim() : null,
    programs: strList(data.programs, ADVISOR_MAX_PROGRAMS),
    terms: strList(data.terms, ADVISOR_MAX_TERMS),
    newestTermOnly: data.newestTermOnly === true,
    autoPublished: data.autoPublished === true,
    workspaceId: typeof data.workspaceId === "string" ? data.workspaceId : "",
    expiresAt: exp === null ? "" : new Date(exp).toISOString(),
    // round 9: shown cut before a character, never inside one (choices.ts cutWhole)
    note: typeof data.note === "string" && data.note.trim() ? cutWhole(data.note.trim(), ADVISOR_NOTE_MAX) : null,
    access: advisorAccessOf(data),
    download: downloadOf(data),
    addedBy: String(data.addedBy ?? ""),
    addedAt: iso(data.addedAt),
    updatedBy: String(data.updatedBy ?? ""),
    updatedAt: iso(data.updatedAt),
    lastSignInAt: data.lastSignInAt ? iso(data.lastSignInAt) || null : null,
  };
}

export function advisorStatus(grant: Pick<AdvisorGrant, "expiresAt">, now = Date.now()): AdvisorStatus {
  const exp = expiresAtOf(grant.expiresAt) ?? 0;
  const days = calendarDaysUntil(exp, now);
  const active = exp > now;
  return { status: active ? "active" : "expired", expiresInDays: days, expiringSoon: active && days <= ADVISOR_EXPIRING_SOON_DAYS };
}

/** "today", "in 1 day", "in 12 days": when access ends, from advisorStatus().expiresInDays. */
export const endsInText = (days: number) => (days <= 0 ? "today" : `in ${days} ${days === 1 ? "day" : "days"}`);

// ---------- dates (Heinz local time) ----------
function tzOffsetMinutes(date: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return Math.round((asUtc - date.getTime()) / 60_000);
}

/** "2026-12-31" → the instant that day ends (23:59:59) in Heinz local time. null for a malformed date. */
export function endOfDayIn(ymd: string, tz = HEINZ_TZ): Date | null {
  const m = YMD.exec(ymd);
  if (!m) return null;
  const guess = new Date(`${ymd}T23:59:59Z`);
  if (!Number.isFinite(guess.getTime()) || guess.getUTCMonth() + 1 !== Number(m[2]) || guess.getUTCDate() !== Number(m[3])) return null;
  const off = tzOffsetMinutes(guess, tz);
  const utc = new Date(guess.getTime() - off * 60_000);
  const off2 = tzOffsetMinutes(utc, tz); // a DST switch between the guess and the answer: one more pass
  return off2 === off ? utc : new Date(guess.getTime() - off2 * 60_000);
}

/** "2026-10-21" for an instant, in Heinz local time. */
export function ymdIn(date: Date, tz = HEINZ_TZ): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

/**
 * Calendar days in Heinz local time from the day of `now` to the day of `then`: 0 = the same day, 1 = the next day.
 * Counted on the dates, not on elapsed milliseconds, so an end of tomorrow 23:59:59 is 1 day at any hour today.
 */
export function calendarDaysUntil(then: number, now = Date.now(), tz = HEINZ_TZ): number {
  const dayNumber = (t: number) => {
    const [y, m, d] = ymdIn(new Date(t), tz).split("-").map(Number);
    return Date.UTC(y, m - 1, d) / DAY_MS;
  };
  return dayNumber(then) - dayNumber(now);
}

/** "Oct 21, 2026" in Heinz local time (the date an advisor's access ends). */
export function longDate(isoOrMs: string | number, tz = HEINZ_TZ): string {
  const t = expiresAtOf(isoOrMs);
  if (t === null) return "—";
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric" }).format(new Date(t));
}

/** The last day of a term: Fall → Dec 31, Spring → May 31, Summer → Aug 31 (term-calendar.ts holds it, round 9 QA A2). */
export const termEndYmd = (season: string, year: number): string => termEnd(season, year);

/** The latest end date Erin may set: a year from today (Heinz local). */
export function maxAdvisorEndYmd(now = new Date()): string {
  return ymdIn(new Date(now.getTime() + ADVISOR_MAX_DAYS * DAY_MS));
}

/** Default end date for a new advisor: the term's end, clamped to a year from today. */
export function defaultAdvisorEnd(term: { season: string; year: number } | null | undefined, now = new Date()): string {
  const max = maxAdvisorEndYmd(now);
  if (!term) return max;
  const end = termEndYmd(term.season, term.year);
  return end > max ? max : end;
}

/** null when `ymd` is a valid end date: a real date, today or later (access lasts to the end of it), at most a year out. */
export function advisorDateError(ymd: unknown, now = new Date()): string | null {
  if (typeof ymd !== "string" || !YMD.test(ymd)) return "Choose an end date (YYYY-MM-DD).";
  if (!endOfDayIn(ymd)) return "That is not a real date.";
  if (ymd < ymdIn(now)) return "The end date can't be before today.";
  if (ymd > maxAdvisorEndYmd(now)) return `The end date can be at most a year out (${longDate(maxAdvisorEndYmd(now) + "T12:00:00Z")}).`;
  return null;
}

export const expiredMessage = (expiresAt: string | number) => `Your advisor access ended on ${longDate(expiresAt)}. Ask the program office to extend it.`;
export const removedMessage = (removedAt: string | number) => `Your advisor access was removed on ${longDate(removedAt)}. Ask the program office if you still need it.`;

export const ADVISOR_NOT_STAFF = "Advisor access covers only the advisor view (your programs and terms).";

/** The first problem with an Add advisor form, or null. `staff` = the address already has a staff or super-admin row. */
export function advisorAddError(
  input: { email: unknown; programs: unknown; terms: unknown; newestTermOnly: unknown; expiresYmd: unknown; access?: unknown; download?: unknown; autoPublished?: unknown },
  opts: { staff: boolean; now?: Date },
): string | null {
  const email = accessEmail(input.email);
  if (!email) return "Enter one exact email address, like name@andrew.cmu.edu.";
  if (!isEduEmail(email)) return "Advisors must sign in with a .edu address (for example name@andrew.cmu.edu).";
  if (opts.staff) return "That address already has staff access, which covers every program; it can't also be an advisor.";
  const programs = strList(input.programs, ADVISOR_MAX_PROGRAMS + 1);
  if (!programs.length) return "Pick at least one program.";
  if (programs.length > ADVISOR_MAX_PROGRAMS) return `At most ${ADVISOR_MAX_PROGRAMS} programs per advisor.`;
  if (programs.some((p) => p.length > 40)) return "A program code is at most 40 characters.";
  const terms = strList(input.terms, ADVISOR_MAX_TERMS + 1);
  // round 10 (A6): "every term once it's final" is a scope of its own
  if (input.newestTermOnly !== true && input.autoPublished !== true && !terms.length) return NO_TERM_CHOSEN;
  if (terms.length > ADVISOR_MAX_TERMS) return `At most ${ADVISOR_MAX_TERMS} terms per advisor.`;
  return advisorDateError(input.expiresYmd, opts.now) ?? permissionsError(input);
}

/** Round 10 (A6): an Add with no term, no newest term and no "every term once it's final". */
export const NO_TERM_CHOSEN = "Pick at least one term, choose the newest term only, or every term once it's final.";

/** null when the two sharing settings are well-formed (each may be left out: Read only, download off). */
export function permissionsError(input: { access?: unknown; download?: unknown }): string | null {
  if (input.access !== undefined && input.access !== "edit" && input.access !== "read") return 'Access must be "Can edit" or "Read only".';
  if (input.download !== undefined && typeof input.download !== "boolean") return "Allow download/export must be on or off.";
  return null;
}

// ---------- term scope ----------
export interface TermForScope {
  id: string;
  year: number;
  createdAt: string;
  status: string;
  workspaceId?: string;
  /** Round 10 (A6): the season orders terms of one year (Spring, Summer, Fall); missing sorts by creation only. */
  season?: string;
  /** Round 10 (A6): what the newest term and "every term once it's final" leave out: test and synthetic data, a past
   *  year's record, a term with no build yet; and whether a run in it is marked final. */
  dataMode?: string;
  past?: boolean;
  headRunId?: string | null;
  finalRunId?: string | null;
}

/** Spring 0, Summer 1, Fall 2 (new-term.SEASONS, calendar order); -1 when missing. */
const seasonRank = (t: Pick<TermForScope, "season">) => (SEASONS as readonly string[]).indexOf(t.season ?? "");
/** Live terms of the advisor's workspace, newest first: by year, then (round 10, A6) by season, then by creation. */
export function workspaceTermsNewestFirst<T extends TermForScope>(terms: readonly T[], workspaceId: string): T[] {
  return termsNewestFirst(terms.filter((t) => t.status !== "deleted" && t.workspaceId === workspaceId));
}
/** Terms newest first (a copy): by year, then by season, then by creation. Round 10 (integration): the Advisors tab's
 *  queue orders its terms the same way. */
export function termsNewestFirst<T extends Pick<TermForScope, "year" | "season" | "createdAt">>(terms: readonly T[]): T[] {
  return [...terms].sort((a, b) => b.year - a.year || seasonRank(b) - seasonRank(a) || b.createdAt.localeCompare(a.createdAt));
}

/** Round 10 (A6): a term "the newest term only" may resolve to: real school data or a stand-in (never a test term), not a
 *  past year's record, and built at least once (creating next term no longer strands advisors on an empty one); round 10
 *  (integration): never an archived term either (an archived newest term no longer hides the live one before it). */
export const newestEligible = (t: TermForScope): boolean => t.dataMode !== "test" && t.past !== true && !!t.headRunId && t.status !== "archived";

/** Round 10 (A6): a term published to advisors with `autoPublished`: a run in it is marked final (finalRunId; Undo final
 *  clears it), it is live (not archived or deleted), it holds real or anonymized data (a demo or test term never
 *  reaches an advisor this way), and it is not a past year's record. */
export function isPublished(t: TermForScope): boolean {
  const mode = t.dataMode ?? "real";
  return !!t.finalRunId && t.status !== "archived" && t.status !== "deleted" && (mode === "real" || mode === "anonymized") && t.past !== true;
}

/** The newest term a "newest term only" grant resolves to, or null (round 10, A6: also what the Add form shows). */
export function newestAdvisorTerm<T extends TermForScope>(terms: readonly T[], workspaceId: string): T | null {
  return workspaceTermsNewestFirst(terms, workspaceId).find(newestEligible) ?? null;
}

/**
 * The term ids an advisor may see right now, newest first, at most ADVISOR_MAX_TERMS: the newest live term of their
 * workspace when `newestTermOnly`, else the picked ids that are still live and in that workspace; round 10 (A6): plus,
 * with `autoPublished`, every published term of that workspace (isPublished). Deleted or purged terms drop out.
 */
export function resolveAdvisorTerms<T extends TermForScope>(
  grant: Pick<AdvisorGrant, "terms" | "newestTermOnly" | "workspaceId"> & { autoPublished?: boolean },
  terms: readonly T[],
): T[] {
  const live = workspaceTermsNewestFirst(terms, grant.workspaceId);
  const keep = new Set<string>();
  if (grant.newestTermOnly) {
    const newest = live.find(newestEligible);
    if (newest) keep.add(newest.id);
  } else {
    for (const id of grant.terms) keep.add(id);
  }
  if (grant.autoPublished) for (const t of live) if (isPublished(t)) keep.add(t.id);
  return live.filter((t) => keep.has(t.id)).slice(0, ADVISOR_MAX_TERMS);
}

/** "BIDA + MISM in Fall 2027 and Fall 2026" for notices and refusals. */
export function scopeLabel(programs: readonly string[], termNames: readonly string[]): string {
  const p = programs.length ? programs.join(" + ") : "no program";
  const t = termNames.length ? termNames.join(" and ") : "no term";
  return `${p} in ${t}`;
}

/** The last word of the advisor sign-in audit: at most one `advisor_signin` entry per hour per advisor. */
export const SIGNIN_LOG_EVERY_MS = 60 * 60 * 1000;

export function shouldLogSignIn(lastSignInAt: string | null, now = Date.now()): boolean {
  const last = lastSignInAt ? expiresAtOf(lastSignInAt) : null;
  return last === null || now - last >= SIGNIN_LOG_EVERY_MS;
}

// ---------- bounds (brief 4 §7: rate-limit change requests; §9: lower Ask limits for advisors) ----------
export const CHANGE_REQUESTS_PER_HOUR = 20;
export const PENDING_REQUESTS_MAX = 25; // open requests one advisor may have in one term
export const CHANGE_REASON_MAX = 500;
export const CHANGE_REASON_MIN = 3;
export const ADVISOR_ASK_PER_HOUR = 10; // staff keep ASK_RATE_PER_HOUR (60)
/** Direct edits and reverts (round 5 §3), per person per hour; changes applied from Ask count here too. */
export const EDITS_PER_HOUR = 60;
/** Advisor workbook downloads per person per hour (round 5): each one reads the filed workbook and is audited. */
export const DOWNLOADS_PER_HOUR = 30;
export const ADVISOR_QUESTION_MAX = 1_000;
/** Views of student schedules are audited once per advisor, term and hour (batched per session), not per click. */
export const VIEW_LOG_EVERY_MS = 60 * 60 * 1000;

/** Does an active grant cover `program` in `termId`? `termIds` = the ids resolveAdvisorTerms gave right now. */
export function advisorCovers(grant: Pick<AdvisorGrant, "programs" | "expiresAt">, termIds: readonly string[], program: string, termId: string, now = Date.now()): boolean {
  return isAdvisorActive(grant, now) && grant.programs.includes(program) && termIds.includes(termId);
}

/** `null` when a change-request reason is acceptable: plain text, 3–500 characters. */
export function reasonError(v: unknown): string | null {
  if (typeof v !== "string" || v.trim().length < CHANGE_REASON_MIN) return "Say why in a few words (the reason is required).";
  if (v.length > CHANGE_REASON_MAX) return `The reason is at most ${CHANGE_REASON_MAX} characters.`;
  return null;
}

/** "You can only see BIDA in Fall 2027." — the one refusal every scoped route and the chatbot use. */
export function scopeRefusal(programs: readonly string[], termNames: readonly string[]): string {
  return `Your advisor access covers ${scopeLabel(programs, termNames)} only.`;
}

// ---------- audit batching (per instance; the change-request limit is persisted: assistant-rate.consumeQuota) ----------
const viewLogged = new Map<string, number>();
/** True once per advisor, term and hour: the caller then writes one `advisor_view` audit event. */
export function shouldLogView(email: string, termId: string, now = Date.now()): boolean {
  const key = `${email}\u0000${termId}`;
  const last = viewLogged.get(key) ?? 0;
  if (now - last < VIEW_LOG_EVERY_MS) return false;
  if (viewLogged.size > 10_000) viewLogged.clear();
  viewLogged.set(key, now);
  return true;
}
