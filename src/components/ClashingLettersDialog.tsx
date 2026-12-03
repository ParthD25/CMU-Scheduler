"use client";
// Locked rows that clash, before the engine runs (the Builder's decision 1, 2026-11-05): the Master sheet's letters on
// a first build (or the current schedule's locks on a rebuild) put a student in two sections that meet at once Monday
// to Thursday. A time conflict is never built or saved, so there is no "Save anyway": the dialog says which letter of
// each pair is left to the scheduler and why, which students have no other section that fits (needs attention, with
// the sections of the course named), then "Build" goes on and "Back" builds nothing. Upload and the Dashboard render
// `dialog` once and pass `ask` as buildAndSaveRun's onClashingLetters.
import type { ReactNode } from "react";
import Link from "next/link";
import type { ClashingLetters } from "@/lib/build-schedule";
import { releasePatterns, type ReleasePattern } from "@/lib/build-schedule-seed";
import { sectionLabel } from "@/lib/problems";
import { formatStudent } from "@/lib/student-lookup";
import { sectionMap } from "@/lib/final-check";
import { useAsk, useQuestionDialog } from "./ConfirmDialog";
import s from "./ProblemTable.module.css";
import { RuledTable, type Column } from "./RuledTable";
import { Button } from "./ui";

// The table has one row per release pattern (build-schedule-seed releasePatterns: the same grouping and order the
// run's warnings use).

/** The lead line: how many rows clashed and what the build does with them. Pure (tests). */
export function clashingLettersLead(info: Pick<ClashingLetters, "source" | "released">): string {
  const n = info.released.length;
  const what = info.source === "master" ? "of the Master sheet's letters" : "locked placements of the current schedule";
  const attention = info.released.filter((r) => !r.fits).length;
  return (
    `${n} ${what} put a student in two sections that meet at once Monday to Thursday. Nothing is built yet, and a time conflict is never saved. ` +
    `For each pair the letter that is easier to move is left to the scheduler (the other stays locked): it goes into a section that fits the student's week, ` +
    (attention
      ? `and the ${attention} ${attention === 1 ? "student" : "students"} with no other section that fits ${attention === 1 ? "goes" : "go"} to needs attention with the course's sections named, unless the scheduler can move another of their courses to make room.`
      : "with a seat where there is one.")
  );
}

/** "3 of 4 fit elsewhere", "all 4 fit elsewhere", "none fits: needs attention". */
export function fitWords(g: Pick<ReleasePattern, "rows" | "fit">): string {
  const n = g.rows.length;
  if (g.fit === 0) return n === 1 ? "no other section fits: needs attention" : "none fit elsewhere: needs attention";
  if (g.fit === n) return n === 1 ? "another section fits" : `all ${n} fit elsewhere`;
  return `${g.fit} of ${n} fit elsewhere`;
}

export function ClashingLettersDialog({
  request: info,
  onClose,
}: {
  request: ClashingLetters | null;
  /** true = Build. Called once per question (Esc, backdrop or Back give false). */
  onClose: (build: boolean) => void;
}) {
  // the dialog plumbing is ConfirmDialog's (useQuestionDialog): one copy of the open/close effect and the answer-once guard
  const { ref, titleId, answer } = useQuestionDialog(!!info, onClose);
  if (!info) return null;
  const byKey = sectionMap(info.dataset);
  const studentOf = new Map(info.dataset.students.map((st) => [st.andrewId, st]));
  const patterns = releasePatterns(info.released);
  const columns: Column<ReleasePattern>[] = [
    {
      key: "students",
      header: "Students",
      num: true,
      render: (g) => (
        <details>
          <summary aria-label={`${g.rows.length} students: ${g.from} and ${g.clashWith}`}>{g.rows.length}</summary>
          <ul className={s.students}>
            {g.rows.map((r) => {
              const st = studentOf.get(r.andrewId);
              return (
                <li key={r.andrewId}>
                  <Link href={`/review#${r.andrewId}/${r.course}`}>{formatStudent(r.andrewId, st?.name)}</Link> · {st?.program ?? "—"}
                  <span className="small muted"> · {r.alternates}</span>
                </li>
              );
            })}
          </ul>
        </details>
      ),
    },
    { key: "from", header: "Left to the scheduler", mono: true, render: (g) => sectionLabel(byKey.get(g.from), g.from) },
    { key: "clashWith", header: "Stays locked", mono: true, render: (g) => sectionLabel(byKey.get(g.clashWith), g.clashWith) },
    { key: "overlap", header: "What overlaps", render: (g) => <span className="small">{g.overlap}</span> },
    { key: "fit", header: "Fits elsewhere", render: (g) => <span className="small">{fitWords(g)}</span> },
  ];
  return (
    <dialog ref={ref} className={s.dialog} onClose={() => answer(false)} aria-labelledby={titleId}>
      <div className="stack-sm">
        <h2 id={titleId} className={s.title}>
          Section letters that clash
        </h2>
        <p className="small">{clashingLettersLead(info)}</p>
        <div className={s.table}>
          <RuledTable caption="Section letters that clash" rows={patterns} rowKey={(g) => g.id} columns={columns} empty="Nothing here." />
        </div>
        <div className={s.footer}>
          <Button type="button" onClick={() => answer(false)} autoFocus>
            Back
          </Button>
          <Button type="button" variant="primary" onClick={() => answer(true)}>
            Build
          </Button>
        </div>
      </div>
    </dialog>
  );
}

/** `const { ask, dialog } = useClashingLetters();` then `buildAndSaveRun({ …, onClashingLetters: ask })` and render
 *  `dialog` once: useConfirm's hook (useAsk) on this dialog. */
export function useClashingLetters(): { ask: (info: ClashingLetters) => Promise<boolean>; dialog: ReactNode } {
  return useAsk<ClashingLetters>(ClashingLettersDialog);
}
