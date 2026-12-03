"use client";
// Results > Section capacity: every section with enrolled / max, over- and near-max first, over-max rows in red.
// Erin uses the Master mainly to check that no course section goes over its max; this is that check, in one place.
// Round 9 (QA U8): the course filter lists "code · title" and is searchable (type part of a code or a title); (QA U6)
// a footnote says what "*" means, and the Programs column is left out when no section lists a program.
import { useId, useMemo, useState } from "react";
import { Chip, Field, Panel } from "@/components/ui";
import { ShowEveryClass, useShowEveryClass } from "@/components/ShowEveryClass";
import { RuledTable } from "@/components/RuledTable";
import {
  capacityRows,
  capacityWhy,
  filterCapacity,
  isOverStatus,
  loadTitle,
  programsBySection,
  STATUS_LABEL,
  type CapacityRow,
  type CapacityStatus,
} from "@/lib/capacity";
import type { Assignment, Dataset, SectionRow } from "@/lib/types";
import { courseChoices, courseMatcher } from "./logic";
import styles from "./page.module.css";

const TONE: Record<CapacityStatus, "bad" | "warn" | "ok" | "outline"> = {
  over_room: "bad",
  over: "bad",
  check: "warn",
  full: "warn",
  near: "warn",
  ok: "ok",
  unknown: "outline",
};

export function SectionCapacity({
  rows,
  dataset,
  assignments,
  use,
}: {
  rows: SectionRow[];
  dataset: Dataset;
  assignments: Assignment[];
  /** 2026-11-20: the classes the programs use (program-use.ts); null = every class */
  use: ReadonlySet<string> | null;
}) {
  const [course, setCourse] = useState("");
  const [program, setProgram] = useState("");
  const [every, setEvery] = useShowEveryClass("capacity");
  const all = useMemo(() => {
    const programOf = new Map(dataset.students.map((st) => [st.andrewId, st.program]));
    return capacityRows(rows, programsBySection(assignments, programOf));
  }, [rows, dataset.students, assignments]);
  const courses = useMemo(() => courseChoices(all), [all]);
  const programs = useMemo(() => [...new Set(all.flatMap((r) => r.programs))].sort(), [all]);
  const matches = courseMatcher(course, courses);
  // 2026-11-20: the classes the programs use unless "Show every class" is on, filtered after the rows are worked out
  // (a hidden section still counts in its room); a row OVER ROOM always shows, and the chips count every row
  const listed = filterCapacity(all, { course: "", program, use: every ? null : use });
  const shown = listed.filter(matches);
  const hiddenClasses = filterCapacity(all, { course: "", program }).length - listed.length;
  const listId = useId();
  // QA U6: "*" marks a section counted with another in the same room; no programs anywhere means no column of dashes
  const starred = all.some((r) => r.sharedWith);
  // round 9 (review): a shared max under 5 is "check the data", as on the figure above, never counted as over
  // PR 4a.1: a section in a room past its seats (OVER ROOM, first and red) is counted apart from one past its max
  const overRoom = all.filter((r) => r.status === "over_room").length;
  const over = all.filter((r) => r.status === "over").length;
  const check = all.filter((r) => r.status === "check").length;
  const near = all.filter((r) => r.status === "full" || r.status === "near").length;

  return (
    <section id="capacity" aria-label="Section capacity" className={styles.detailSection}>
      <Panel
        flush
        title={
          <>
            Section capacity{" "}
            {overRoom > 0 && (
              <>
                <Chip tone="bad">{overRoom} over the room&apos;s seats</Chip>
                <span className="muted"> · </span>
              </>
            )}
            <Chip tone={over ? "bad" : "ok"}>{over ? `${over} over the max` : "None over the max"}</Chip>
            {check > 0 && (
              <>
                <span className="muted"> · </span>
                <Chip tone="warn">{check} to check the data</Chip>
              </>
            )}
            {near > 0 && (
              <>
                <span className="muted"> · </span>
                <Chip tone="warn">{near} at or near the max</Chip>
              </>
            )}
          </>
        }
        actions={<p className="small muted">Enrolled = seats taken elsewhere + students placed by this run, each counted once.</p>}
      >
        <div className={styles.capFilters}>
          <Field label="Course" hint="Type a code or part of a title, or pick one">
            <input
              type="search"
              list={listId}
              value={course}
              placeholder="All courses"
              autoComplete="off"
              onChange={(e) => setCourse(e.target.value)}
            />
          </Field>
          <datalist id={listId}>
            {courses.map((c) => (
              <option key={c.code} value={c.label} />
            ))}
          </datalist>
          <Field label="Program">
            <select className="input" value={program} onChange={(e) => setProgram(e.target.value)}>
              <option value="">All programs</option>
              {programs.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </Field>
          <p className="small muted" role="status">
            {shown.length} of {all.length} sections
          </p>
          <ShowEveryClass on={every} onChange={setEvery} hidden={use === null} />
        </div>
        {hiddenClasses > 0 && (
          <p className={`small muted ${styles.foot}`}>{hiddenClasses.toLocaleString("en-US")} more sections are classes no program uses.</p>
        )}
        <RuledTable<CapacityRow>
          caption="Section capacity: every section, over or near its max first"
          rows={shown}
          rowKey={(r) => r.key}
          maxHeight={520}
          tight
          rowClassName={(r) => (isOverStatus(r.status) ? styles.capOver : r.status === "check" || r.status === "full" || r.status === "near" ? styles.capNear : undefined)}
          empty="No section matches these filters."
          columns={[
            { key: "section", header: "Section", mono: true, render: (r) => <strong>{r.key}</strong> },
            { key: "title", header: "Title", render: (r) => r.title || "—" },
            ...(programs.length
              ? [{ key: "programs", header: "Programs", render: (r: CapacityRow) => r.programs.join(", ") || <span className="faint" title="No student of this run is placed here">none placed</span> }]
              : []),
            {
              key: "load",
              header: "Enrolled / max",
              num: true,
              mono: true,
              render: (r) => (
                <span title={loadTitle(r)}>
                  {r.capacity ? `${r.load} / ${r.capacity}` : `${r.load} / —`}
                </span>
              ),
            },
            {
              key: "split",
              header: "Elsewhere + placed",
              num: true,
              mono: true,
              render: (r) => `${r.existing} + ${r.placed}${r.sharedWith ? " *" : ""}`,
            },
            {
              key: "left",
              header: "Seats left",
              num: true,
              mono: true,
              render: (r) => (r.seatsLeft === null || r.status === "check" ? "—" : r.seatsLeft),
            },
            {
              key: "status",
              header: "Status",
              render: (r) => <Chip tone={TONE[r.status]}>{r.status === "over" ? `Over by ${-(r.seatsLeft ?? 0)}` : STATUS_LABEL[r.status]}</Chip>,
            },
            {
              key: "why",
              header: "Why",
              className: styles.capNote,
              render: capacityWhy,
            },
          ]}
        />
        {(starred || programs.length > 0) && (
          <p className={`small muted ${styles.foot}`}>
            {starred && "* Counted together with another section that meets in the same room at the same time (the Why column names it): their seats share one max. "}
            {programs.length > 0 && "Programs: the programs of the students this run placed in the section."}
          </p>
        )}
      </Panel>
    </section>
  );
}
