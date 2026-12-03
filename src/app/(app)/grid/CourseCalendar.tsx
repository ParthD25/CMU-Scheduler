"use client";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui";
import { DAY_NAMES, distinctTimes, fmtMinutes, lanes, validInterval } from "@/lib/timetable";
import type { Assignment, Student, Section, SectionRow } from "@/lib/types";
import { MINI_SHORT } from "../results/logic";
import styles from "./page.module.css";

/** Weekly event inventory; alternative sections may overlap without being student conflicts. */
export function CourseCalendar({ sections, reports, assignments, changed }: { sections: Section[]; reports: SectionRow[]; students?: Student[]; assignments?: Assignment[]; changed?: ReadonlySet<string> }) {
  const [fitWeek, setFitWeek] = useState(false);
  const [selected, setSelected] = useState<Section | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (selected) dialog.current?.showModal(); }, [selected]);
  const days = "MTWRF" + [..."SU"].filter(d => sections.some(s => s.meetings.some(m => (m.days ?? "").includes(d)))).join("");
  const events = sections.flatMap(s => distinctTimes(s.meetings).flatMap((m, i) => [...(m.days ?? "")].map(day => ({ ...m, day, s, id: `${s.course}/${s.section}/${i}/${day}` })))).filter(validInterval);
  const startHour = Math.min(8, ...events.map(e => Math.floor(e.start / 60)));
  const endHour = Math.max(20, ...events.map(e => Math.ceil(e.end / 60)));
  const hourPx = 76;
  const placements = lanes(events, hourPx, startHour * 60);
  const dayWidth = fitWeek ? 130 : Math.max(130, ...placements.map(p => p.laneCount * 100));
  const hours = Array.from({ length: endHour - startHour + 1 }, (_, i) => startHour + i);
  const r = selected ? reports.find(r => r.key === `${selected.course} ${selected.section}`) : undefined;
  // Stable course hue and section shade: changing a filter never changes an event's identity.
  const color = (s: Section) => {
    const hash = (value: string) => [...value].reduce((n,c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0);
    const hues = [210, 155, 28, 270, 188, 335, 80];
    const hue = hues[hash(s.course) % hues.length];
    return { "--event-bg": `hsl(${hue} 70% ${85 + hash(s.section) % 3 * 4}%)`, "--event-ink": `hsl(${hue} 75% 20%)`, "--event-edge": `hsl(${hue} 55% 44%)` } as CSSProperties;
  };
  return <>
    <div className={styles.weekToolbar}><strong>Weekly timetable</strong><span>Classes repeat each week · Click an event for details</span><label className={styles.fitWeek}><input type="checkbox" checked={fitWeek} onChange={e => setFitWeek(e.target.checked)} /> Fit week</label></div>
    <div className={styles.weekScroll} role="region" aria-label="Weekly class calendar, scroll for all days and times" tabIndex={0}>
      <div className={styles.weekGrid} style={{ "--week-days": days.length, "--week-day-width": `${dayWidth}px`, "--week-height": `${(endHour-startHour)*hourPx}px`, "--week-hour": `${hourPx}px`, "--week-hours": endHour-startHour, "--print-event-font": `${Math.max(0, ...placements.map(p => p.laneCount)) <= 2 ? 9 : 6}pt` } as CSSProperties} role="group" aria-label="Weekly class calendar">
        <div className={styles.timeCorner}>Time</div>
        {[...days].map(day => <div className={styles.weekDayName} key={day}>{DAY_NAMES[day]}</div>)}
        <div className={styles.hourRail}>{hours.map(h => <span key={h} style={{ top: `${(h-startHour)/(endHour-startHour)*100}%` }}>{fmtMinutes(h*60)}</span>)}</div>
        {[...days].map(day => <div className={styles.weekDay} key={day} role="group" aria-label={DAY_NAMES[day]}>
          {events.map((event,i) => {
            if (event.day !== day) return null;
            const p = placements[i];
            const { s } = event;
            const label = `${s.title} · ${s.course} Section ${s.section} · ${DAY_NAMES[day]} ${fmtMinutes(event.start)}–${fmtMinutes(event.end)} · ${MINI_SHORT[s.mini]}`;
            return <button key={event.id} type="button" className={changed?.has(`${s.course} ${s.section}`) ? `${styles.classEvent} live-changed` : styles.classEvent} data-changed-section={`${s.course} ${s.section}`} onClick={() => setSelected(s)} aria-label={label} title={label}
              style={{ ...color(s), top: `calc(${p.top/((endHour-startHour)*hourPx)*100}% + 2px)`, height: `calc(${p.height/((endHour-startHour)*hourPx)*100}% - 4px)`, left: `calc(${p.laneIndex/p.laneCount*100}% + 2px)`, width: `calc(${100/p.laneCount}% - 4px)` }}>
              <strong>{s.title}</strong><span>{s.course} · Section {s.section}</span>
            </button>;
          })}
        </div>)}
      </div>
    </div>
    {!events.length && <p className={styles.calendarHint}>No timed classes in this selection.</p>}
    {sections.some(s => !s.meetings.length) && <p className={styles.calendarHint}>No meeting time provided: {sections.filter(s => !s.meetings.length).map(s => `${s.title} (${s.course} Section ${s.section})`).join(", ")}.</p>}
    <dialog ref={dialog} className={styles.eventDialog} onClose={() => setSelected(null)} aria-labelledby="class-event-title">
      {selected && <>
        <div className={styles.eventDialogHead}><div><span className="field-label">{selected.course} · Section {selected.section}</span><h2 id="class-event-title">{selected.title}</h2></div><Button variant="ghost" size="sm" aria-label="Close class details" onClick={() => dialog.current?.close()} icon={X}>Close</Button></div>
        <dl className={styles.eventDetails}>
          <dt>Meetings</dt><dd>{distinctTimes(selected.meetings).map((m,i) => <div key={i}>{[...(m.days ?? "")].map(d => DAY_NAMES[d]).join(", ")} · {fmtMinutes(m.start)}–{fmtMinutes(m.end)}</div>)}</dd>
          <dt>Term pattern</dt><dd>{selected.mini === "F" ? "Full semester" : `Mini ${selected.mini}`}</dd>
          <dt>Units</dt><dd>{selected.units}</dd>
          <dt>Seats filled</dt><dd>{r ? `${r.totalLoad} / ${r.capacity ?? "capacity not provided"}` : "Not available"}{r?.overCapacity && " · Over capacity"}</dd>
          <dt>This schedule</dt><dd>{r?.assigned ?? "Not available"} assigned</dd>
          <dt>Other enrollments</dt><dd>{r?.existingEnrolled ?? selected.enrolled} seats held outside this schedule</dd>
          <dt>Seats remaining</dt><dd>{r?.capacity ? Math.max(0,r.capacity-r.totalLoad) : "Capacity not provided"}</dd>
        </dl>
        {assignments && (
          <div className="stack-sm" style={{ marginTop: 12 }}>
            <p className="small strong">Students in this section</p>
            {assignments.filter((a) => a[2] === `${selected.course} ${selected.section}`).length ? (
              <ul className="stack-sm">
                {assignments
                  .filter((a) => a[2] === `${selected.course} ${selected.section}`)
                  .sort((a, b) => a[0].localeCompare(b[0]))
                  .map((a) => (
                    <li key={`${a[0]}-${a[1]}`} className="cluster">
                      <span className="mono">{a[0]}</span>
                      <a className="small" href={`/review#${encodeURIComponent(`${a[0]}/${a[1]}/${a[2]}`).replaceAll("%2F", "/")}`}>
                        Adjust
                      </a>
                    </li>
                  ))}
              </ul>
            ) : (
              <p className="small muted">No one from this run is in this section.</p>
            )}
          </div>
        )}
      </>}
    </dialog>
  </>;
}
