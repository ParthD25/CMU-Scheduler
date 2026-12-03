// The scene's drawing (server-rendered; WeekScene only moves it): the week slab, the four workbook sheets, the
// clash beat, and the right-hand panels for each stage. All of it is decorative (aria-hidden by WeekScene); the
// page's "In words" section says the same thing as text.
import { LockKeyhole } from "lucide-react";
import { Timetable } from "@/components/Timetable";
import { CLASH, FIGURES_SOURCE, FIGURE_ROWS, SHEETS, WEEK, WEEK_BLOCKS } from "./scene-data";
import s from "./WeekScene.module.css";

const W = 560; // the sheets' drawing width; the week slab is the same footprint
const fmt = (n: number) => n.toLocaleString("en-US");

function Rows({ n, y0 = 44, h = 32, children }: { n: number; y0?: number; h?: number; children: (y: number, i: number) => React.ReactNode }) {
  return <>{Array.from({ length: n }, (_, i) => <g key={i}>{children(y0 + i * h, i)}</g>)}</>;
}

/** One workbook, drawn as a small spreadsheet. */
function SheetArt({ i }: { i: number }) {
  const { n, name } = SHEETS[i];
  return (
    <svg viewBox={`0 0 ${W} 280`} className={s.art} aria-hidden focusable="false">
      <rect x="0" y="0" width={W} height="28" className={s.band} />
      <text x="14" y="18" className={s.tNum}>{n}</text>
      <text x="40" y="18" className={s.tHead}>{name}</text>
      <text x={W - 14} y="18" className={s.tDim} textAnchor="end">F26 · synthetic</text>
      {i === 0 && <>
        {["ID", "PROG", "94-700", "95-703", "90-777", "90-819"].map((h, c) => <text key={h} x={14 + c * 90} y="46" className={s.tDim}>{h}</text>)}
        <Rows n={7} y0={56} h={30}>{(y, r) => <>
          <line x1="0" x2={W} y1={y} y2={y} className={s.hair} />
          <rect x="14" y={y + 10} width={52 + (r % 3) * 8} height="9" className={s.bar} />
          <rect x="104" y={y + 10} width={30 + (r % 2) * 10} height="9" className={s.bar} />
          {[["A1", "A", "A1", "A"], ["B1", "B", "A1", "B"], ["A1", "A", "B1", "A"], ["C1", "B", "A1", "EXEMPT"], ["A1", "C", "B1", "B"], ["B1", "A", "A1", "A"], ["A2", "B", "B1", "A"]][r].map((v, c) =>
            <text key={c} x={284 + c * 90 - 90} y={y + 19} className={v === "EXEMPT" ? s.tAccent : s.t}>{v}</text>)}
        </>}</Rows>
      </>}
      {i === 1 && <>
        {["M", "T", "W", "R", "F"].map((d, c) => <text key={d} x={150 + c * 82} y="46" className={s.tDim}>{d}</text>)}
        <Rows n={7} y0={56} h={30}>{(y, r) => {
          const slots = [[0, 2], [1, 3], [0, 2], [1, 3], [4], [1], [0, 2]][r];
          const x = [0.2, 0.45, 0.3, 0.1, 0.55, 0.62, 0.05][r];
          return <>
            <line x1="0" x2={W} y1={y} y2={y} className={s.hair} />
            <text x="14" y={y + 19} className={s.t}>{["94-700 A1", "95-703 A", "95-796 B", "90-777 A1", "94-806 C", "90-819 A", "90-819 B"][r]}</text>
            {slots.map((c) => <rect key={c} x={140 + c * 82 + x * 30} y={y + 9} width="44" height="11" className={s.bar} />)}
          </>;
        }}</Rows>
        {/* an either/or group: two rows joined by an OR bracket */}
        <path d="M 530 214 h 10 v 30 h -10" className={s.accentLine} />
        <text x="520" y="233" className={s.tAccent} textAnchor="end">OR</text>
      </>}
      {i === 2 && <>
        {/* one column per program: the programs come from the term's files, so the drawing names none */}
        {[1, 2, 3, 4].map((c) => <text key={c} x={196 + (c - 1) * 92} y="46" className={s.tDim}>PROG {c}</text>)}
        <Rows n={7} y0={56} h={30}>{(y, r) => <>
          <line x1="0" x2={W} y1={y} y2={y} className={s.hair} />
          <text x="14" y={y + 19} className={s.t}>{["94-700 Stats", "95-703 Database", "95-796 Statistics", "90-777 Policy", "90-819 Python", "95-888 Data focus", "94-806 Privacy"][r]}</text>
          {[[1, 1, 1, 0], [1, 1, 0, 0], [0, 1, 0, 0], [0, 0, 1, 1], [1, 0, 1, 0], [0, 1, 1, 0], [1, 1, 0, 1]][r].map((on, c) =>
            on ? <circle key={c} cx={212 + c * 92} cy={y + 15} r="4.5" className={s.dot} /> : <line key={c} x1={206 + c * 92} x2={218 + c * 92} y1={y + 15} y2={y + 15} className={s.hair} />)}
        </>}</Rows>
      </>}
      {i === 3 && <>
        {["ROOM", "SEATS"].map((h, c) => <text key={h} x={14 + c * 140} y="46" className={s.tDim}>{h}</text>)}
        <Rows n={7} y0={56} h={30}>{(y, r) => {
          const seats = [50, 60, 150, 44, 72, 36, 90][r];
          return <>
            <line x1="0" x2={W} y1={y} y2={y} className={s.hair} />
            <text x="14" y={y + 19} className={s.t}>{["HBH 1202", "HBH 1206", "HBH A301", "HBH 2008", "HBH 1002", "HBH 2009", "HBH 1305"][r]}</text>
            <text x="154" y={y + 19} className={s.t}>{seats}</text>
            <rect x="200" y={y + 9} width={seats * 2.2} height="11" className={s.bar} />
          </>;
        }}</Rows>
      </>}
    </svg>
  );
}

/** Where the scene draws a block on the compact week (1px border, 28px gutter, 26px day row, five day columns). */
type Slot = { day: number; start: number; end: number };
const left = (b: Slot) => `${29 + b.day * 106 + 2}px`;
const top = (b: Slot) => `${27 + ((b.start - WEEK.dayStart * 60) / 60) * WEEK.hourPx + 1}px`;
/** `to`: where the block moves (the clash beat). */
function blockStyle(b: Slot, to?: Slot) {
  return {
    "--x": left(b),
    "--y": top(b),
    "--h": `${((b.end - b.start) / 60) * WEEK.hourPx - 2}px`,
    ...(to && { "--tx": left(to), "--ty": top(to) }),
  } as React.CSSProperties;
}

export function SceneArt() {
  // exploded order, top first: the week, then sheets 01 to 04
  return (
    <>
      <div className={s.rig}>
        <div className={s.floor} />
        {SHEETS.map((sheet, i) => (
          <div key={sheet.n} className={s.sheet} style={{ "--i": i + 1 } as React.CSSProperties} data-sheet={i}>
            <SheetArt i={i} />
          </div>
        ))}
        {/* where each sheet's corner sits when the stack is apart: WeekScene measures these for the leaders, so the
            labels can draw as each sheet lands */}
        {SHEETS.map((sheet, i) => <span key={sheet.n} className={s.anchor} data-anchor={i} style={{ "--i": i + 1 } as React.CSSProperties} />)}
        <div className={s.week} style={{ "--i": 0 } as React.CSSProperties}>
          <Timetable blocks={WEEK_BLOCKS} hourPx={WEEK.hourPx} dayStart={WEEK.dayStart} dayEnd={WEEK.dayEnd} days="MTWRF" label="A synthetic first-semester week" />
          {/* the compact modifier only (2026-11-14): the overlay sits beside the grid, not in it, and this gives its
              blocks the same padding and label size as the grid's */}
          <div className={`timetable--compact ${s.overlay}`}>
            <div className={`tt-block tt-block--struck tt-block--over ${s.clash}`} style={blockStyle(CLASH.from, CLASH.to)}>
              <span className="tt-label">{CLASH.from.label}</span>
            </div>
            <div className={`tt-block tt-block--ghost ${s.ghost}`} style={blockStyle(CLASH.to)}>
              <span className="tt-label">{CLASH.to.label}</span>
            </div>
            <div className={`tt-block tt-block--m2 ${s.placed}`} style={blockStyle(CLASH.to)}>
              <span className="tt-label">{CLASH.to.label}</span>
            </div>
            {/* stands up off the week, facing the reader, when the block lifts in stage 5 */}
            <span className={s.chip} style={blockStyle(CLASH.to)}><LockKeyhole size={11} strokeWidth={2.2} /> Locked · v3 · restore</span>
          </div>
          <div className={s.slabFoot}>
            <span>Fall 2026 · one program · synthetic</span>
            <span className={s.friday}>Friday: overlaps allowed</span>
          </div>
        </div>
      </div>

      <div className={s.panels} data-panels>
        <div className={`${s.panel} ${s.p1}`}>
          <p className={s.eyebrow}>The week</p>
          <p className={s.say}>Scroll to take a term apart.</p>
        </div>
        <ol className={`${s.panel} ${s.p2}`}>
          {SHEETS.map((sheet, i) => (
            <li key={sheet.n} className={s.label} data-label={i} style={{ "--i": i } as React.CSSProperties}>
              <span className={s.leader} />
              <span className={s.mask}>
                <span className={s.rise}>
                  <span className={s.num}>{sheet.n}</span> <span className={s.name}>{sheet.name}</span>
                  <span className={s.spec}>{sheet.spec}</span>
                </span>
              </span>
            </li>
          ))}
        </ol>
        <div className={`${s.panel} ${s.p3}`}>
          <p className={s.eyebrow}>Monday–Thursday stays hard</p>
          <p className={s.say}>{CLASH.from.label} clashes on Tuesday. The student moves to its sibling section, {CLASH.to.label}, on Thursday.</p>
        </div>
        <div className={`${s.panel} ${s.p4}`}>
          <div className={s.figures}>
            {FIGURE_ROWS.map((f, i) => (
              <span key={f.label} className={s.mask} style={{ "--i": i } as React.CSSProperties}>
                <span className={s.rise}>
                  <span className={s.figure}>{fmt(f.value)}</span>
                  <span className={s.figLabel}>{f.label}</span>
                </span>
              </span>
            ))}
          </div>
          <p className={s.source}>{FIGURES_SOURCE}</p>
        </div>
        <div className={`${s.panel} ${s.p5}`}>
          <p className={s.eyebrow}>Nothing is final until you say so</p>
          <p className={s.say}>Every placement can be moved, locked or restored. Each change is kept as a version.</p>
        </div>
      </div>
    </>
  );
}
