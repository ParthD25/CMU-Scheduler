"use client";
// Weekly timetable: day columns with a 15-minute grid, blocks placed by lib/timetable lanes() so overlapping
// meetings sit side by side. Mini blocks always carry their pattern (m2 hatch, full-semester dots).
// /grid uses hourPx 48; the Review week preview uses hourPx 24.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { DAY_NAMES, fmtMinutes, lanes, timetableRange, validInterval } from "@/lib/timetable";
import { timetable } from "@/lib/tokens";
import type { Mini } from "@/lib/types";
import { cx } from "./ui";

export interface TimetableBlock {
  id: string; // unique per block (include the day when one section meets on several days)
  day: string; // one letter of "MTWRFSU"
  start: number; // minutes after midnight
  end: number;
  label: string; // "94-700 A1"
  sub?: string; // "M1 · 35/40"
  mini?: Mini; // "1" | "2" | "F"
  /** ghost = proposed (dashed red), struck = current being replaced, over = over capacity */
  variant?: "normal" | "ghost" | "struck" | "over";
  /** Someone just changed a student in this section (round 5 live updates): marked, and it glows for 10 s from the
   *  moment it is on screen (round 6.1, src/lib/glow.ts). */
  changed?: boolean;
  /** One student's week: data-changed-cell="<student>|<course>" (glow.ts cellAttr), where the live toast's jump lands. */
  cell?: string;
}

const MINI_CLASS: Record<Mini, string> = { "1": "tt-block--m1", "2": "tt-block--m2", F: "tt-block--full" };
const VARIANT_WORD = { normal: "", ghost: ", proposed", struck: ", current (being replaced)", over: ", over capacity" };

export function Timetable({
  blocks: inputBlocks,
  hourPx = timetable.hourPx,
  dayStart: requestedStart = timetable.dayStart,
  dayEnd: requestedEnd = timetable.dayEnd,
  days: requestedDays,
  label,
}: {
  blocks: TimetableBlock[];
  hourPx?: number;
  dayStart?: number; // hour
  dayEnd?: number; // hour
  days?: string;
  /** accessible name, e.g. "BIDA core sections, Fall 2027" */
  label: string;
}) {
  const [dayStart, dayEnd] = timetableRange(requestedStart, requestedEnd);
  const blocks = inputBlocks.filter(validInterval);
  const days = requestedDays ?? "MTWRF" + [..."SU"].filter((day) => blocks.some((b) => b.day === day)).join("");
  const place = lanes(blocks, hourPx, dayStart * 60);
  const compact = hourPx < 36;
  // same as RuledTable: the scroll box is a focusable named region only while it actually overflows
  const ref = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScrolls(el.scrollWidth > el.clientWidth + 1));
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [compact]);
  const hours = Array.from({ length: dayEnd - dayStart + 1 }, (_, i) => dayStart + i);
  const style = {
    "--hour": `${hourPx}px`,
    "--tt-height": `${(dayEnd - dayStart) * hourPx}px`,
    "--days": days.length,
  } as CSSProperties;

  const grid = (
    <div className={cx("timetable", compact && "timetable--compact")} style={style} role="group" aria-label={label}>
      <div className="tt-corner" aria-hidden />
      {[...days].map((d) => (
        <div key={d} className="tt-dayname" aria-hidden>
          {compact ? DAY_NAMES[d].slice(0, 3) : DAY_NAMES[d]}
        </div>
      ))}
      <div className="tt-gutter" aria-hidden>
        {hours.map((h) => (
          <span key={h} className="tt-hour" style={{ top: (h - dayStart) * hourPx }}>
            {compact ? `${((h + 11) % 12) + 1}${h < 12 ? "a" : "p"}` : fmtMinutes(h * 60)}
          </span>
        ))}
      </div>
      {[...days].map((d) => (
        <ul key={d} className="tt-day" aria-label={DAY_NAMES[d]}>
          {blocks.map((b, i) => {
            if (b.day !== d) return null;
            const p = place[i];
            const variant = b.variant ?? "normal";
            return (
              <li
                key={b.id}
                className={cx("tt-block", b.mini && MINI_CLASS[b.mini], variant !== "normal" && `tt-block--${variant}`, b.changed && "live-changed")}
                data-changed-section={b.label}
                data-changed-cell={b.cell}
                style={{
                  // 1px gutter around every block so side-by-side lanes stay readable
                  top: p.top + 1,
                  height: Math.max(p.height - 2, 0),
                  left: `calc(${(p.laneIndex / p.laneCount) * 100}% + 1px)`,
                  width: `calc(${100 / p.laneCount}% - 3px)`,
                }}
                title={`${b.label} · ${fmtMinutes(b.start)}–${fmtMinutes(b.end)}${b.sub ? ` · ${b.sub}` : ""}`}
              >
                <span className="sr-only">
                  {fmtMinutes(b.start)} to {fmtMinutes(b.end)}:{" "}
                </span>
                <span className="tt-label">{b.label}</span>
                {b.sub && <span className="tt-sub">{b.sub}</span>}
                {variant !== "normal" && <span className="sr-only">{VARIANT_WORD[variant]}</span>}
              </li>
            );
          })}
        </ul>
      ))}
    </div>
  );
  // the full grid keeps a readable minimum width on narrow screens (components.css) and scrolls sideways there
  return compact ? (
    grid
  ) : (
    <div
      ref={ref}
      className="tt-scroll"
      {...(scrolls && { role: "region", tabIndex: 0, "aria-label": `${label}, scrollable` })}
    >
      {grid}
    </div>
  );
}
