"use client";
// "Questions about the exemptions sheet" (2026-11-20, the owner's build plan 3.1, 3.5 and 5.1): the Master cells the
// build does not use until Erin answers. Three groups: cells the reader could not read, two tabs (or rows) that disagree, and the
// Curriculum map listing one course of a set while the sheet places students through another. One button per answer;
// a bulk button is still her pick (audited as one request). Answers are kept for the term, audited and can be undone.
// Nothing is answered for her. A cell's text is shown only from this page's own Convert answer (`texts`); after a
// reload the row names the tab and the row.
import { useRef, useState } from "react";
import * as api from "@/lib/api";
import type { ChoiceState } from "@/lib/choices";
import type { Dataset } from "@/lib/types";
import { errorText, when, who } from "@/lib/files";
import {
  answerFor,
  answerLabel,
  cellReason,
  cellSays,
  EMPTY_SHEET,
  exemptOptionLabel,
  exemptOptionNote,
  FOLD_AFTER,
  foldSheetRows,
  pendingSheet,
  reopenedSheet,
  sheetName,
  sheetPendingHeadline,
  type SheetCell,
  type SheetQuestion,
  type SheetState,
} from "@/lib/sheet-questions";
import s from "./ChoicesPanel.module.css";
import { Button, Chip, cx, Notice, Panel } from "./ui";

const GROUPS: { kind: SheetQuestion["kind"]; title: string }[] = [
  { kind: "unreadable", title: "Cells we could not read" },
  { kind: "disagree", title: "Two tabs or two rows disagree" },
  { kind: "map", title: "The Curriculum map lists one course, the sheet another" },
];

const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The answer that keeps one readable cell (the option ids school_bundle.py gives a disagreement). */
function optionOfCell(q: SheetQuestion, c: SheetCell): string | undefined {
  if (c.read === "exempt") return "exempt";
  if (c.read !== "placement") return undefined;
  const id = c.course && c.course !== c.value ? `instead:${c.course}:${c.value}` : `takes:${c.value}`;
  return q.options.some((o) => o.id === id) ? id : undefined;
}

export function SheetQuestionsPanel({
  termId,
  state,
  onChange,
  editable,
  texts,
  dataset,
  onSaving,
}: {
  termId: string;
  state: ChoiceState;
  onChange: (next: ChoiceState) => void;
  editable: boolean;
  /** question id -> the cells' text, from this page's Convert answer (never stored) */
  texts?: ReadonlyMap<string, readonly string[]>;
  /** Review (2026-11-21): the checked dataset, when known, so the "exempt" answer is worded for the student's own
   *  program (exemptOptionLabel, exemptOptionNote) */
  dataset?: Dataset | null;
  /** Told when the first answer starts saving and when the last one lands (the page holds Build until then). */
  onSaving?: (saving: boolean) => void;
}) {
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(0);
  const sheet: SheetState = state.sheet ?? EMPTY_SHEET;
  const { questions, answers } = sheet;
  if (!questions.length) return null;
  const pending = pendingSheet(questions, answers);
  const reopened = new Set(reopenedSheet(questions, answers).map((q) => q.id));
  const answered = questions.filter((q) => !pending.includes(q));

  async function run(keys: string[], fn: () => Promise<ChoiceState>) {
    setBusy((b) => new Set([...b, ...keys]));
    setError(null);
    if (++inFlight.current === 1) onSaving?.(true);
    try {
      onChange(await fn());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy((b) => new Set([...b].filter((k) => !keys.includes(k))));
      if (--inFlight.current === 0) onSaving?.(false);
    }
  }
  const answer = (picks: { q: SheetQuestion; answer: string }[], scope: "item" | "same", key: string) =>
    void run([key, ...picks.map((p) => p.q.id)], () =>
      api.setSheetAnswers(termId, picks.map((p) => ({ questionId: p.q.id, answer: p.answer })), scope),
    );
  const isBusy = (id: string) => busy.has(id);

  const cellLine = (q: SheetQuestion, c: SheetCell, i: number) => {
    const text = texts?.get(q.id)?.[i];
    return (
      <li key={`${c.sheet}-${c.row}-${i}`} className="small">
        {capital(sheetName(c.sheet))}, row {c.row}
        {c.course ? <span className="mono"> ({c.course})</span> : null}:{" "}
        {text !== undefined ? <span className="mono">“{text}”</span> : <span className="muted">Open the Master sheet to see the cell.</span>}
        {c.read === "unreadable" ? <span className="muted"> {cellReason(c)}</span> : <span className="muted"> Reads as {cellSays(c)}.</span>}
      </li>
    );
  };

  const questionText = (q: SheetQuestion) => {
    if (q.kind === "map") {
      const n = q.students?.length ?? 0;
      return q.placed === "EXEMPT"
        ? `${plural(n, `${q.program} student`)} ${n === 1 ? "is" : "are"} marked Exempt under ${q.column}. The ${q.program} Curriculum map lists ${q.listed} only.`
        : `${plural(n, `${q.program} student`)} ${n === 1 ? "has" : "have"} a ${q.placed} placement on the Master sheet. The ${q.program} Curriculum map lists ${q.listed} only, of ${q.courses.join(", ")}.`;
    }
    if (q.kind === "disagree") {
      const said = (q.cells ?? []).filter((c) => c.read !== "unreadable").map((c) => `${capital(sheetName(c.sheet))} (row ${c.row}) says ${cellSays(c)}.`);
      return `${q.andrewId} · ${q.label}: ${said.join(" ")}`;
    }
    return `${q.andrewId} · ${q.label}`;
  };

  const optionText = (q: SheetQuestion, id: string, label: string) => {
    if (q.kind !== "disagree") return id === "exempt" ? exemptOptionLabel(q, label, dataset) : label;
    const c = (q.cells ?? []).find((x) => optionOfCell(q, x) === id);
    return c ? `Use ${sheetName(c.sheet)}: ${cellSays(c)}` : label;
  };

  const pendingRow = (q: SheetQuestion) => (
    <li key={q.id} className={s.item}>
      <strong className="small">{questionText(q)}</strong>
      <div className="stack-sm">
        {q.kind !== "map" && <ul className="plain">{(q.cells ?? []).map((c, i) => cellLine(q, c, i))}</ul>}
        {q.kind === "disagree" && <p className="tiny muted">The build uses neither until you choose.</p>}
        {exemptOptionNote(q, dataset) && <p className="tiny muted">{exemptOptionNote(q, dataset)}</p>}
        {q.kind === "map" && (q.students?.length ?? 0) > 0 && (
          <details>
            <summary className="small">Show the {plural(q.students!.length, "student")}</summary>
            <p className="tiny mono">{q.students!.join(", ")}</p>
          </details>
        )}
        <div className={s.options}>
          {q.options.map((o) => (
            <Button
              key={o.id}
              size="sm"
              variant={o.id === "not_listed" ? "secondary" : "primary"}
              disabled={!editable || isBusy(q.id)}
              aria-label={`${q.andrewId ?? q.program}: ${optionText(q, o.id, o.label)}`}
              onClick={() => answer([{ q, answer: o.id }], "item", `${q.id}:${o.id}`)}
            >
              {busy.has(`${q.id}:${o.id}`) ? "Saving…" : optionText(q, o.id, o.label)}
            </Button>
          ))}
        </div>
        {reopened.has(q.id) && <Chip tone="warn">The cells changed since your answer: answer again</Chip>}
      </div>
    </li>
  );

  /** "Use <tab> for all N" for the disagreements between the same two tabs. */
  const disagreeBulk = (rows: SheetQuestion[]) => {
    const pairs = new Map<string, SheetQuestion[]>();
    for (const q of rows) {
      const tabs = [...new Set((q.cells ?? []).filter((c) => c.read !== "unreadable").map((c) => c.sheet))].sort();
      if (tabs.length === 2) pairs.set(tabs.join("\u0000"), [...(pairs.get(tabs.join("\u0000")) ?? []), q]);
    }
    return [...pairs.entries()]
      .filter(([, qs]) => qs.length > 1)
      .flatMap(([pair, qs]) =>
        pair.split("\u0000").map((tab) => {
          const picks = qs.flatMap((q) => {
            const c = (q.cells ?? []).find((x) => x.sheet === tab && optionOfCell(q, x));
            return c ? [{ q, answer: optionOfCell(q, c)! }] : [];
          });
          const key = `bulk:${pair}:${tab}`;
          return (
            <Button key={key} size="sm" variant="secondary" disabled={!editable || isBusy(key) || picks.length !== qs.length}
              onClick={() => answer(picks, "same", key)}>
              {busy.has(key) ? "Saving…" : `Use ${sheetName(tab)} for all ${qs.length}`}
            </Button>
          );
        }),
      );
  };

  const answeredRow = (q: SheetQuestion) => {
    const a = answerFor(answers, q.id)!;
    return (
      <li key={q.id} className={s.item}>
        <strong className="small">{questionText(q)}</strong>
        <span className="small">
          → <strong>{optionText(q, a.answer, answerLabel(q, a.answer))}</strong>
          <span className="tiny muted" title={a.decidedBy}> · {who(a.decidedBy)} · {when(a.decidedAt)}</span>
        </span>
        <Button size="sm" variant="ghost" disabled={!editable || isBusy(q.id)} aria-label={`Undo the answer for ${q.andrewId ?? q.program}`}
          onClick={() => void run([q.id, `${q.id}:undo`], () => api.undoSheetAnswers(termId, [q.id]))}>
          {busy.has(`${q.id}:undo`) ? "Undoing…" : "Undo"}
        </Button>
      </li>
    );
  };

  const sync = sheet.lastSync;
  return (
    <Panel
      title={pending.length ? sheetPendingHeadline(pending.length) : "Every question about the exemptions sheet is answered"}
      eyebrow="Questions about the exemptions sheet"
      accent={pending.length > 0}
    >
      <div className="stack-sm">
        <p className="small muted">
          The build uses a student&apos;s exemption or placement only when the sheet is clear. Answer each question below.
          Your answer is kept for this term, and you can undo it.
        </p>
        {sync && (sync.kept > 0 || sync.reopened > 0 || sync.dropped > 0) && (
          <p className="small muted" role="status">
            Since the last upload: kept {plural(sync.kept, "earlier answer")}
            {sync.dropped ? `, dropped ${sync.dropped} that no longer apply` : ""}
            {sync.reopened ? `, ${sync.reopened} need${sync.reopened === 1 ? "s" : ""} a new answer` : ""}.
          </p>
        )}
        {error && <Notice tone="bad">{error}</Notice>}
        {GROUPS.map(({ kind, title }) => {
          const rows = pending.filter((q) => q.kind === kind);
          if (!rows.length) return null;
          const unlisted = kind === "unreadable" ? rows.filter((q) => q.options.some((o) => o.id === "not_listed")) : [];
          return (
            <section key={kind} className={s.group} aria-label={title}>
              <div className={s.groupHead}>
                <p className="strong">
                  {title} <span className="small muted">({rows.length})</span>
                </p>
                <div className={s.options}>
                  {unlisted.length > 1 && (
                    <Button size="sm" variant="secondary" disabled={!editable || isBusy("bulk:not_listed")}
                      onClick={() => answer(unlisted.map((q) => ({ q, answer: "not_listed" })), "same", "bulk:not_listed")}>
                      {busy.has("bulk:not_listed") ? "Saving…" : `Treat all ${unlisted.length} as not on the sheet`}
                    </Button>
                  )}
                  {kind === "disagree" && disagreeBulk(rows)}
                </div>
              </div>
              {rows.length <= FOLD_AFTER ? (
                <ul className={s.items}>{rows.map(pendingRow)}</ul>
              ) : (
                foldSheetRows(rows).map((f) => (
                  <details key={f.key} open={f.rows.length <= FOLD_AFTER}>
                    <summary className="small">{f.title}</summary>
                    <ul className={s.items}>{f.rows.map(pendingRow)}</ul>
                  </details>
                ))
              )}
            </section>
          );
        })}
        {answered.length > 0 && (
          <details open={pending.length === 0}>
            <summary>
              {answered.length} answered <Chip tone="ok">Saved per term</Chip>
            </summary>
            <ul className={cx(s.items)}>{answered.map(answeredRow)}</ul>
          </details>
        )}
      </div>
    </Panel>
  );
}

/** question id -> its cells' text, from a Convert answer (`sheetQuestions`): the only place the text is shown from. */
export function sheetTexts(raw: unknown): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const q of Array.isArray(raw) ? raw : []) {
    const o = (q ?? {}) as { id?: unknown; cells?: unknown };
    if (typeof o.id !== "string" || !Array.isArray(o.cells)) continue;
    out.set(o.id, o.cells.map((c) => String((c as { text?: unknown })?.text ?? "")));
  }
  return out;
}
