"use client";
// 07 · Schedule grid: one program's core sections (or one student's week) on a Mon–Fri timetable, mini filter,
// cheat-sheet XLSX from the engine (audited; one program's core sections, or every section for all programs), and Print
// via the browser.
// Round 9 wave 2 (QA U11): no "RUN #1 · DRAFT" stamp on the calendar; the run and version are under the filters' Details
// toggle ("Draft" is said once on screen, on Export). TEST DATA stays on a Test term's printout. Round 9 (review): the
// header still says when the run isn't the working draft (Final, Test run, Older run), and the printout keeps DRAFT or
// FINAL (no run number), as the cheat sheet's file does: paper leaves the app.
import { IfCanDownload } from "@/components/Allowed";
import { Download, Printer } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useApp } from "@/components/AppProvider";
import { PageHeader } from "@/components/PageHeader";
import { RunDetails } from "@/components/RunDetails";
import { Timetable, type TimetableBlock } from "@/components/Timetable";
import { Button, Notice, Panel } from "@/components/ui";
import { claimThenBuild, engine, postAudit } from "@/lib/api";
import { exportProgramArg } from "@/lib/archive-naming";
import { saveBase64 } from "@/lib/files";
import { cellAttr, consumeJump, scrollToCell, watchJump } from "@/lib/glow";
import { useChangedCells } from "@/lib/live-text";
import { paperRunWord, runStateWord } from "@/lib/run-words";
import { distinctTimes } from "@/lib/timetable";
import { DATA_MODE_SCREEN, dataModeOf, sectionKey } from "@/lib/types";
import { localSectionRows, MINI_SHORT } from "../results/logic";
import { errorText, FindStudent, latestOf, RunGate, RunStateStamp, useProgramFilter, useRunReport, type Loaded } from "../results/shared";
import { programStats } from "../results/logic";
import styles from "./page.module.css";
import { CourseCalendar } from "./CourseCalendar";
import { ShowEveryClass, useShowEveryClass } from "@/components/ShowEveryClass";
import { isProgramCourse, programCourses } from "@/lib/program-use";

const MINIS = [
  ["both", "Both minis"],
  ["1", "Mini 1"],
  ["2", "Mini 2"],
] as const;
const VIEWS = [
  ["all", "All classes & sections"],
  ["student", "One student"],
] as const;

// The URL hash (#<student>/<course>) opens that student's week: the live toast's jump lands here (src/lib/glow.ts), and
// a reload keeps the student. Same shape as Adjust students' hash.
const subscribeHash = (fn: () => void) => {
  window.addEventListener("hashchange", fn);
  return () => window.removeEventListener("hashchange", fn);
};
const readHash = () => decodeURIComponent(window.location.hash.slice(1));

export default function GridPage() {
  const state = useRunReport();
  const { term } = useApp();
  const { run } = state;
  return (
    <>
      <PageHeader title="Class calendar" flowStep={3} stamps={run && term && <RunStateStamp run={run} term={term} />}>
        Every section&apos;s meeting times on one weekly calendar, or one student&apos;s week. Click a class for its
        seats and who is in it.
      </PageHeader>
      <RunGate state={state}>{(d) => <Grid {...d} />}</RunGate>
    </>
  );
}

function Grid({ term, run, version, dataset, report }: Loaded) {
  // the run's latest version: an older version of a final run is not the final schedule (Details, the printout, the file)
  const onLatest = version.id === latestOf(term, run).headVersionId;
  const stats = programStats(dataset, version.assignments, version.unplaced);
  const { program, setProgram } = useProgramFilter(stats);
  const [course, setCourse] = useState("");
  const [section, setSection] = useState("");
  const [mini, setMini] = useState<(typeof MINIS)[number][0]>("both");
  const hash = useSyncExternalStore(subscribeHash, readHash, () => "");
  const hashStudent = hash.split("/")[0];
  const [view, setView] = useState<(typeof VIEWS)[number][0]>(hashStudent ? "student" : "all");
  const students = useMemo(
    () =>
      dataset.students
        .filter((s) => !program || s.program === program)
        .map((s) => s.andrewId)
        .sort(),
    [dataset, program],
  );
  const [picked, setPicked] = useState(hashStudent);
  const student = students.includes(picked) ? picked : (students[0] ?? "");
  // the live toast's jump (round 6.1): show that student's week, with the program filter widened if it hides them, and
  // scroll the changed block to the middle of the screen (it glows again there: the click re-marked it)
  const filter = useRef({ students, setProgram });
  useEffect(() => {
    filter.current = { students, setProgram };
  });
  useEffect(
    () =>
      watchJump((j) => {
        setView("student");
        setPicked(j.student);
        if (!filter.current.students.includes(j.student)) filter.current.setProgram("");
        return scrollToCell(j.cell, { find: (sel) => document.querySelector(sel), done: (found) => found && consumeJump(j.seq) });
      }, "/grid"),
    [],
  );
  const sectionRows = report?.sectionReport ?? localSectionRows(dataset.sections, version.assignments);
  const rowOf = useMemo(() => new Map(sectionRows.map((r) => [r.key, r])), [sectionRows]);

  // 2026-11-20 (the owner: Erin does not need notes about classes no program uses): with no program picked the calendar
  // draws the classes the programs use (program-use.ts), unless "Show every class" is on. rowOf and the loads above
  // stay worked out over every section, so a drawn class's seats still count the classes it shares a room with. A class
  // with a section in a room past its seats is always drawn, as Section balance keeps it.
  const [every, setEvery] = useShowEveryClass("calendar");
  const use = useMemo(() => programCourses(dataset, [...version.assignments, ...version.unplaced]), [dataset, version.assignments, version.unplaced]);
  const overRoomCourses = useMemo(() => new Set(sectionRows.filter((r) => r.roomEvent).map((r) => r.course)), [sectionRows]);
  const allCourses = dataset.sections.map(s => s.course);
  const core = program
    ? dataset.programs.find((p) => p.name === program)?.coreCourses ?? []
    : every
      ? allCourses
      : allCourses.filter((c) => overRoomCourses.has(c) || isProgramCourse(use, c));
  const hiddenClasses = program || every ? 0 : new Set(allCourses).size - new Set(core).size;
  const courseOptions = [...new Set(core)].sort();
  const sectionOptions = dataset.sections.filter(s => core.includes(s.course) && (!course || s.course === course));
  const keys = new Set(
    view === "all"
      ? dataset.sections.filter((s) => core.includes(s.course)).map(sectionKey)
      : version.assignments.filter((a) => a[0] === student).map((a) => a[2]),
  );
  const sections = dataset.sections.filter(
    (s) => keys.has(sectionKey(s)) && (mini === "both" || s.mini === mini || s.mini === "F") && (!course || s.course === course) && (!section || sectionKey(s) === section),
  );
  const untimed = sections.filter((s) => !s.meetings.length).length;
  // a live change (round 5): the section a just-changed student is in now glows for a few seconds; round 6 §12.4: so do
  // the sections a change moved someone out of and into (an advisor's edit included), whichever version is on screen
  const { sections: changedSectionsOf } = useChangedCells();
  const changedKeys = changedSectionsOf(version.assignments);
  const blocks: TimetableBlock[] = sections.flatMap((s) => {
    const key = sectionKey(s);
    const r = rowOf.get(key);
    const sub = `${MINI_SHORT[s.mini]} · ${r?.totalLoad ?? "?"}/${r?.capacity ?? "—"}`;
    return distinctTimes(s.meetings).flatMap((m, j) =>
      [...(typeof m.days === "string" ? m.days : "")].map((d) => ({
        id: `${key}-${j}-${d}`,
        day: d,
        start: m.start,
        end: m.end,
        label: key,
        sub,
        mini: s.mini,
        variant: r?.overCapacity ? ("over" as const) : ("normal" as const),
        changed: changedKeys.has(key),
        cell: view === "student" ? cellAttr(student, s.course) : undefined,
      })),
    );
  });
  const dayStart = Math.min(8, ...blocks.map((b) => Math.floor(b.start / 60)));
  const dayEnd = Math.max(20, ...blocks.map((b) => Math.ceil(b.end / 60)));

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const cheatSheet = async () => {
    setBusy(true);
    setMsg(null);
    try {
      // round 6 §3.1: the download is recorded FIRST; if the record can't be written, the file isn't made
      const res = await claimThenBuild(
        () => postAudit(term.id, { action: "export", runId: run.id, versionId: version.id, file: "cheat_sheet.xlsx" }),
        () =>
          engine("export", {
            dataset,
            assignments: version.assignments,
            unplaced: version.unplaced,
            settings: run.settings,
            programs: run.programs,
            file: "cheat_sheet.xlsx",
            // "" (All programs / classes) sends no program: the engine then builds every section
            program: exportProgramArg("cheat_sheet.xlsx", program),
            run: {
              term: term.name,
              number: run.number,
              version: version.number, // round 10 (F5): "Run #3 v5" on the Cover
              // an older version of a final run is not the final schedule: keep its DRAFT stamp
              status: run.status === "final" && !onLatest ? "draft" : run.status,
              practice: run.practice,
              dataMode: term.dataMode,
            },
          }),
      );
      if (!res.file) throw new Error("The engine returned no file.");
      saveBase64(res.file.name, res.file.contentType, res.file.data);
      setMsg({ ok: true, text: `Downloaded ${res.file.name}; the download is recorded in the audit log.` });
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Panel className={styles.noPrint}>
        <div className={styles.filters}>
          <label className={styles.inline}>
            <span className="field-label">Program</span>
            <select className="input" value={program} onChange={(e) => { setProgram(e.target.value); setCourse(""); setSection(""); }}>
              <option value="">All programs / classes</option>
              {stats.map((p) => (
                <option key={p.name} value={p.name}>{p.name}</option>
              ))}
            </select>
          </label>
          <label className={styles.inline}><span className="field-label">Course</span>
            <select className="input" value={course} onChange={e => { setCourse(e.target.value); setSection(""); }}>
              <option value="">All courses</option>{courseOptions.map(c => <option key={c} value={c}>{c} · {dataset.sections.find(s => s.course === c)?.title}</option>)}
            </select></label>
          <label className={styles.inline}><span className="field-label">Section</span>
            <select className="input" value={section} onChange={e => setSection(e.target.value)}>
              <option value="">All sections</option>{sectionOptions.map(s => <option key={sectionKey(s)}>{sectionKey(s)}</option>)}
            </select></label>
          <div className="segmented" role="radiogroup" aria-label="Minis">
            {MINIS.map(([v, l]) => (
              <label key={v}>
                <input type="radio" name="mini" value={v} checked={mini === v} onChange={() => setMini(v)} />
                <span>{l}</span>
              </label>
            ))}
          </div>
          <div className="segmented" role="radiogroup" aria-label="View">
            {VIEWS.map(([v, l]) => (
              <label key={v}>
                <input
                  type="radio"
                  name="view"
                  value={v}
                  checked={view === v}
                  onChange={() => {
                    setView(v);
                    if (v === "student") {
                      setCourse("");
                      setSection("");
                    }
                  }}
                />
                <span>{l}</span>
              </label>
            ))}
          </div>
          {view === "student" && (
            <>
              <label className={styles.inline}>
                <span className="field-label">Student</span>
                <select className="input mono" value={student} onChange={(e) => setPicked(e.target.value)}>
                  {students.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
              <FindStudent
                students={dataset.students}
                onFound={(aid) => {
                  if (!students.includes(aid)) setProgram("");
                  setPicked(aid);
                }}
              />
            </>
          )}
          {!program && <ShowEveryClass on={every} onChange={setEvery} hidden={use === null} />}
          {view === "all" ? <p className="small muted">Course colors · Section shades · Minis in event details</p> : <ul className={`legend ${styles.legend}`} aria-label="Legend">
            <li>
              <span className="swatch swatch--full" aria-hidden />
              Full semester
            </li>
            <li>
              <span className="swatch swatch--m1" aria-hidden />
              Mini 1 (M1)
            </li>
            <li>
              <span className="swatch swatch--m2" aria-hidden />
              Mini 2 (M2)
            </li>
            <li>
              <span className="swatch swatch--over" aria-hidden />
              Over capacity
            </li>
          </ul>}
        </div>
        <RunDetails>
          Run #{run.number} · version {version.number} · {runStateWord(run, term.headRunId, onLatest)}
        </RunDetails>
      </Panel>

      {msg && (
        <div className={styles.noPrint}>
          <Notice tone={msg.ok ? "ok" : "bad"}>{msg.text}</Notice>
        </div>
      )}

      {program && courseOptions.length === 0 && (
        <div className={styles.noPrint}>
          <Notice tone="info">
            No core courses are on file for {program} this term, so there is nothing to draw. Pick another program, or
            All programs / classes.
          </Notice>
        </div>
      )}
      <Panel className={styles.printCalendar}
        title={
          view === "all" ? (
            ["Weekly class calendar", program || "All programs", course || null, section || null, term.name].filter(Boolean).join(" · ")
          ) : (
            <>
              Week of <span className="mono">{student}</span> · {term.name}
            </>
          )
        }
        actions={
          <div className={`cluster ${styles.noPrint}`}>
            <span className="small muted">Click a class for meeting times and seat details</span>
            {/* downloads off (round 5): no cheat sheet and no Print */}
            <IfCanDownload>
              <Button icon={Download} onClick={cheatSheet} disabled={busy}>
                {busy ? "Preparing…" : `Cheat sheet · ${program || "all programs"} (XLSX)`}
              </Button>
              <span className="small muted">Print: landscape A4 or Letter · dense schedules are clearer with a course filter</span>
              <Button icon={Printer} onClick={() => window.print()}>
                Print
              </Button>
            </IfCanDownload>
          </div>
        }
      >
        <p className={styles.paperStamp}>
          {[
            DATA_MODE_SCREEN[dataModeOf(term.dataMode)],
            paperRunWord(run, onLatest),
            mini === "both" ? "Both minis" : `Mini ${mini}`,
            "Weekly recurring classes",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {view === "all" && hiddenClasses > 0 && (
          <p className="small muted">{hiddenClasses.toLocaleString("en-US")} more {hiddenClasses === 1 ? "class on the Master sheet is" : "classes on the Master sheet are"} not used by any program.</p>
        )}
        {view === "all" ? (
          <CourseCalendar sections={sections} reports={sectionRows} students={dataset.students} assignments={version.assignments} changed={changedKeys} />
        ) : blocks.length ? (
          <Timetable
            blocks={blocks}
            hourPx={48}
            dayStart={dayStart}
            dayEnd={dayEnd}
            label={`Week of ${student}, ${term.name}`}
          />
        ) : (
          <p className="muted">Nothing meets in this selection.</p>
        )}
        {view === "student" && untimed > 0 && (
          <p className="small muted">
            {untimed} {untimed === 1 ? "section has" : "sections have"} no meeting time and{" "}
            {untimed === 1 ? "isn't" : "aren't"} shown.
          </p>
        )}
      </Panel>
    </>
  );
}
