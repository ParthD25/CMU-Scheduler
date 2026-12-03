// The suggested-swap words (the owner's direction, 2026-11-05): a refused Monday-to-Thursday clash, a needs-attention
// row and the move preview all offer the REAL alternates for one (student, course): the course's other sections that
// fit the student's week, each with how it differs from the section they hold ("A3 → A4 (same days, different time)",
// "MW → TR", "once a week (R) instead of MW", "mini 2 instead of mini 1, same days and time"), grounded in the meeting
// pattern on the Master / Conflict Sheets. Nothing is ever forced into an overlap and there is no "Save anyway".
// Pure (no React, no Firebase): browser, server and node:test. Twin of scheduler/overrides.py pattern_phrase,
// alternates_for, alternate_words, alternates_line and fits_note; alternates.test.mjs runs both on the same cases.
import { clash, sectionMap } from "./final-check";
import { hasSeat, seatSide, sectionGroupLoads, type OverMaxSection } from "./over-max";
import { isTbaSection, isZSection } from "./section-kind";
import { distinctTimes } from "./timetable";
import type { Assignment, Dataset, Mini, Section, SuggestedAlternate } from "./types";

type Sec = Pick<Section, "course" | "section" | "mini" | "meetings">;
export const MINI_WORDS: Record<Mini, string> = { "1": "mini 1", "2": "mini 2", F: "the full semester" };
const keyOf = (s: Pick<Section, "course" | "section">) => `${s.course} ${s.section}`;
/** The course of a section key: "95-703 A" → "95-703" (one rule for problems.ts and Review's panel). */
export const courseOfKey = (key: string): string => key.slice(0, key.indexOf(" ") < 0 ? key.length : key.indexOf(" "));

/** 570 → "9:30AM": the engine's clock (timeparse.fmt_time), so a phrase reads the same from either side. */
export function engineClock(m: number): string {
  const h = Math.floor(m / 60);
  return `${h % 12 || 12}:${String(m % 60).padStart(2, "0")}${h < 12 ? "AM" : "PM"}`;
}

/** models.Section.describe_times: "MW 9:30AM-10:50AM; F 9:00AM-11:50AM", each distinct time once; "TBA" with none. */
export const describeTimes = (s: Pick<Sec, "meetings">): string =>
  distinctTimes(s.meetings ?? [])
    .map((m) => `${m.days} ${engineClock(m.start)}-${engineClock(m.end)}`)
    .join("; ") || "TBA";

const daysOf = (s: Pick<Sec, "meetings">) => [...new Set(distinctTimes(s.meetings ?? []).map((m) => m.days))];
const slotsOf = (s: Pick<Sec, "meetings">) => [...new Set(distinctTimes(s.meetings ?? []).map((m) => `${m.start}-${m.end}`))];
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const isTba = isTbaSection; // one rule for "no set time" (section-kind.ts)

/** overrides.pattern_phrase: how `to` differs from `from`, the section the student would leave; `to`'s own pattern
 *  when they hold none ("MW 9:30AM-10:50AM, mini 2"). */
export function patternPhrase(from: Pick<Sec, "mini" | "meetings"> | null, to: Pick<Sec, "mini" | "meetings">): string {
  if (isTba(to)) return "no meeting time yet (TBA)";
  if (!from || isTba(from)) return describeTimes(to) + (to.mini === "F" ? "" : `, ${MINI_WORDS[to.mini]}`);
  const parts: string[] = [];
  if (from.mini !== to.mini) parts.push(`${MINI_WORDS[to.mini]} instead of ${MINI_WORDS[from.mini]}`);
  const dFrom = daysOf(from);
  const dTo = daysOf(to);
  const sameDays = same(dFrom, dTo);
  const sameTimes = same(slotsOf(from), slotsOf(to));
  if (sameDays && sameTimes) parts.push("same days and time");
  else if (sameDays) parts.push("same days, different time");
  else {
    const onceFrom = dFrom.length === 1 && dFrom[0].length === 1;
    const onceTo = dTo.length === 1 && dTo[0].length === 1;
    const a = dFrom.join("/");
    const b = dTo.join("/");
    const words = onceTo && !onceFrom ? `once a week (${b}) instead of ${a}` : onceFrom && !onceTo ? `${b} instead of once a week (${a})` : `${a} → ${b}`;
    parts.push(sameTimes ? words : `${words}, different time`);
  }
  return parts.join(", ");
}

/** overrides.alternates_for: every other section of `course` for the student, read against their week (final-check
 *  clash: a Friday overlap or a different mini never blocks) and the seat rule (over-max hasSeat, with the seat they
 *  hold in the course given back). Fitting sections with a seat first, then fitting but full, then clashing; by key.
 *
 *  `loads`: sectionGroupLoads already computed for the rows the seats are read against, when one caller asks for many
 *  students at once (build-schedule-seed: one count for the whole pass instead of one per student, which on a Master-
 *  seeded first build is ~16,000 rows each time). The seats are then read as given (the student's own seat is not
 *  given back) and `assignments` only needs the student's own rows.
 *  2026-11-20: a Z section is never an alternate (isZSection); a person can still pick one by hand in Review. */
export function alternatesFor(
  ds: Pick<Dataset, "sections">,
  assignments: readonly Assignment[],
  andrewId: string,
  course: string,
  loads?: ReadonlyMap<string, OverMaxSection>,
): SuggestedAlternate[] {
  const byKey = sectionMap(ds); // one map, not a find() per assignment (PR #131 review)
  const mine = assignments.filter((a) => a[0] === andrewId);
  const current = mine.find((a) => a[1] === course)?.[2] ?? null;
  const others = mine.filter((a) => a[1] !== course).map((a) => byKey.get(a[2])).filter((s): s is Section => !!s);
  loads ??= sectionGroupLoads(ds.sections, current ? assignments.filter((a) => !(a[0] === andrewId && a[1] === course)) : assignments);
  const from = current ? (byKey.get(current) ?? null) : null;
  const out: SuggestedAlternate[] = [];
  for (const s of ds.sections) {
    const key = keyOf(s);
    if (s.course !== course || key === current || isZSection(s)) continue;
    const conflicts = others.filter((o) => clash(s, o)).map(keyOf).sort();
    const g = loads.get(key);
    const side = g ? seatSide(g) : null;
    out.push({
      key,
      section: s.section,
      from: current,
      times: describeTimes(s),
      mini: s.mini,
      fits: conflicts.length === 0,
      conflicts,
      seat: g ? hasSeat(g) : true,
      seats: side?.capacity ? `${side.load} / ${side.capacity}` : "",
      phrase: patternPhrase(from, s),
    });
  }
  return out.sort((a, b) => Number(!a.fits) - Number(!b.fits) || Number(!a.seat) - Number(!b.seat) || a.key.localeCompare(b.key));
}

/** overrides.alternate_words: "A → B (same days, different time)", "; full, 3 / 3" when it has no seat. */
export function alternateWords(a: SuggestedAlternate): string {
  const from = a.from ? a.from.split(" ").slice(1).join(" ") : "";
  const tail = a.seat ? "" : a.seats ? `; full, ${a.seats}` : "; full";
  return `${from ? `${from} → ` : ""}${a.section} (${a.phrase}${tail})`;
}

/** overrides.alternates_line: the sentence a refused clash ends with. */
export function alternatesLine(course: string, alts: readonly SuggestedAlternate[], limit = 3): string {
  const fit = alts.filter((a) => a.fits);
  if (!fit.length) return `No other section of ${course} fits this student's week; move one of the clashing courses instead.`;
  const shown = fit.slice(0, limit).map(alternateWords).join(", ") + (fit.length > limit ? ` and ${fit.length - limit} more` : "");
  return `Sections of ${course} that fit this student's week: ${shown}.`;
}

/** overrides.fits_note: the move preview's note on a blocked section. */
export function fitsNote(course: string, alts: readonly SuggestedAlternate[]): string {
  const fit = alts.filter((a) => a.fits);
  if (!fit.length) return `No other section of ${course} fits this week`;
  return `Fits instead: ${fit.slice(0, 3).map((a) => `${a.section} (${a.phrase}${a.seat ? "" : "; full"})`).join(", ")}${fit.length > 3 ? ` and ${fit.length - 3} more` : ""}`;
}

/** The "Instead" note on a time-conflict row (problems.ts): the fitting sections of the side to move, else of the
 *  other side, else that neither course has one. `keyA` / `keyB` are the clashing pair; `move` is the key to move. */
export function conflictRowNote(ds: Pick<Dataset, "sections">, assignments: readonly Assignment[], andrewId: string, move: string, other: string): string {
  for (const key of [move, other]) {
    const fit = alternatesFor(ds, assignments, andrewId, courseOfKey(key)).filter((a) => a.fits);
    if (fit.length) return `Instead: ${fit.slice(0, 3).map((a) => `${a.key} (${a.phrase}${a.seat ? "" : "; full"})`).join(", ")}${fit.length > 3 ? ` and ${fit.length - 3} more` : ""}`;
  }
  return "No other section of either course fits this student's week";
}
