// Timetable geometry shared by /grid (hourPx 48) and the Review week preview (hourPx 24).
// No imports on purpose: src/lib/timetable.test.mjs runs this file directly with Node's type stripping.

export interface Interval {
  day: string; // one letter of "MTWRFSU"
  start: number; // minutes after midnight
  end: number;
}

export interface Placement {
  top: number; // px from the top of the day column
  height: number;
  laneIndex: number; // 0-based column inside an overlapping cluster
  laneCount: number; // columns in that cluster; width = 1 / laneCount
}

export const toPx = (minutes: number, hourPx: number) => (minutes / 60) * hourPx;

/** Bound old or malformed stored ranges before the renderer allocates hour ticks or computes its height. */
export function timetableRange(start: number, end: number): [number, number] {
  const safeStart = Number.isFinite(start) ? Math.max(0, Math.min(23, Math.floor(start))) : 8;
  const safeEnd = Number.isFinite(end) ? Math.max(safeStart + 1, Math.min(24, Math.ceil(end))) : Math.max(safeStart + 1, 21);
  return [safeStart, safeEnd];
}

export const validInterval = (b: Interval) => /^[MTWRFSU]$/.test(b.day) &&
  Number.isInteger(b.start) && Number.isInteger(b.end) && 0 <= b.start && b.start < b.end && b.end <= 1440;

/**
 * Interval partitioning per day: blocks that overlap (directly or through a chain) form a cluster and sit side by
 * side in the fewest lanes. Returns one placement per block, in input order. Touching blocks (end === start) don't
 * overlap.
 */
export function lanes(blocks: readonly Interval[], hourPx: number, dayStartMinutes: number): Placement[] {
  const out: Placement[] = blocks.map((b) => ({
    top: toPx(b.start - dayStartMinutes, hourPx),
    height: toPx(b.end - b.start, hourPx),
    laneIndex: 0,
    laneCount: 1,
  }));
  const byDay = new Map<string, number[]>();
  blocks.forEach((b, i) => byDay.set(b.day, [...(byDay.get(b.day) ?? []), i]));

  for (const idx of byDay.values()) {
    idx.sort((a, b) => blocks[a].start - blocks[b].start || blocks[a].end - blocks[b].end);
    let laneEnds: number[] = [];
    let members: number[] = [];
    let clusterEnd = -Infinity;
    const close = () => {
      for (const i of members) out[i].laneCount = laneEnds.length;
      laneEnds = [];
      members = [];
    };
    for (const i of idx) {
      const { start, end } = blocks[i];
      if (start >= clusterEnd) close();
      let lane = laneEnds.findIndex((e) => e <= start);
      if (lane === -1) lane = laneEnds.push(end) - 1;
      else laneEnds[lane] = end;
      out[i].laneIndex = lane;
      members.push(i);
      clusterEnd = Math.max(clusterEnd, end);
    }
    close();
  }
  return out;
}

/** 570 -> "9:30 AM" */
export function fmtMinutes(m: number): string {
  const h = Math.floor(m / 60);
  return `${((h + 11) % 12) + 1}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** A section's meetings once per time (round 2 re-review, 2026-10-31, #114): two rows at one time in two rooms are two
 *  meetings for the room count but one time on screen, in exports and on the timetable. Twin: models.Section.times. */
export const distinctTimes = <M extends { days: string; start: number; end: number }>(meetings: readonly M[]): M[] =>
  meetings.filter((m, i) => meetings.findIndex((o) => o.days === m.days && o.start === m.start && o.end === m.end) === i);

/** A section's meetings as "MW 11:00 AM–12:20 PM" lines (the course table and the move panel). */
export const meets = (s: { meetings: { days: string; start: number; end: number }[] }) =>
  s.meetings.length
    ? distinctTimes(s.meetings).map((m) => `${m.days} ${fmtMinutes(m.start)}–${fmtMinutes(m.end)}`)
    : ["No meeting time"];

export const DAY_NAMES: Record<string, string> = {
  M: "Monday",
  T: "Tuesday",
  W: "Wednesday",
  R: "Thursday",
  F: "Friday",
  S: "Saturday",
  U: "Sunday",
};
