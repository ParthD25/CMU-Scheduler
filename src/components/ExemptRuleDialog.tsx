"use client";
// 2026-11-20 (the owner, either-or defaults and exemptions; "how the saved exempt answer is decided"): asked before a
// build, once per (program, either-or cell) that lists several courses, has at least one student marked exempt from a
// course of it, and has no saved answer for that cell's exact course list. One question per cell, naming the real
// courses and the course(s) the exemptions name: "MSISPM students marked exempt from 90-707 in the requirement (90-707;
// 90-711; 90-777): exempt from all three, or just 90-707?" Two answers: "All of them" (no course from the requirement)
// and "Just the named course" (moved to one of the others). The answers are saved to the term by key by the caller
// (exempt-rule.ts exemptRulesForBuild) and reused on later builds and a new term; "Back" (null) builds nothing (Esc and
// the backdrop too). The Build page, Upload and the Dashboard render `dialog` once and pass `ask`.
import { useCallback, useRef, useState, type ReactNode } from "react";
import {
  EXEMPT_FIRST_ONLY,
  EXEMPT_RULE_BACK,
  EXEMPT_RULE_BUILD,
  EXEMPT_RULE_CONFLICT,
  EXEMPT_RULE_FIRST_ONLY,
  EXEMPT_RULE_INTRO,
  EXEMPT_RULE_KEPT,
  EXEMPT_RULE_TITLE,
  EXEMPT_RULE_WHOLE,
  EXEMPT_WHOLE,
  earlierExemptLine,
  exemptCountsLine,
  exemptRuleFirstOnlyLine,
  exemptRuleQuestionLine,
  exemptRuleWholeLine,
  isExemptRule,
  type ExemptRuleQuestion,
} from "@/lib/exempt-rule";
import { useQuestionDialog } from "./ConfirmDialog";
import s from "./ProblemTable.module.css";
import { Button } from "./ui";

export function ExemptRuleDialog({
  request,
  onClose,
}: {
  request: ExemptRuleQuestion | null;
  onClose: (answers: Record<string, string> | null) => void;
}) {
  const { ref, titleId, answer } = useQuestionDialog<Record<string, string> | null>(!!request, onClose);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  // a new request clears the earlier page's selections (state adjusted during render, not a ref)
  const [seen, setSeen] = useState(request);
  if (request !== seen) {
    setSeen(request);
    setChosen({});
  }
  if (!request) return null;
  const allAnswered = request.cells.every((c) => isExemptRule(chosen[c.key]));
  const pick = (key: string, rule: string) => setChosen((c) => ({ ...c, [key]: rule }));
  return (
    <dialog ref={ref} className={s.dialog} onClose={() => answer(null)} aria-labelledby={titleId}>
      <div className="stack-sm">
        <h2 id={titleId} className={s.title}>
          {EXEMPT_RULE_TITLE}
        </h2>
        <p className="small">{EXEMPT_RULE_INTRO}</p>
        {request.cells.map((cell, i) => {
          const name = `exempt-rule-${i}`;
          const counts = exemptCountsLine(cell.named);
          return (
            <fieldset key={cell.key} className={s.group}>
              <legend className="strong">{exemptRuleQuestionLine(cell)}</legend>
              {counts && <p className="small muted">{counts}</p>}
              {cell.conflicting && <p className="small">{EXEMPT_RULE_CONFLICT}</p>}
              {cell.earlier && <p className="small muted">{earlierExemptLine(cell.earlier, cell.courses)}</p>}
              <label className="small">
                <input type="radio" name={name} checked={chosen[cell.key] === EXEMPT_WHOLE} onChange={() => pick(cell.key, EXEMPT_WHOLE)} />{" "}
                <strong>{EXEMPT_RULE_WHOLE}</strong>. {exemptRuleWholeLine()}
              </label>
              <label className="small">
                <input type="radio" name={name} checked={chosen[cell.key] === EXEMPT_FIRST_ONLY} onChange={() => pick(cell.key, EXEMPT_FIRST_ONLY)} />{" "}
                <strong>{EXEMPT_RULE_FIRST_ONLY}</strong>. {exemptRuleFirstOnlyLine(cell, request.usePreferences)}
              </label>
            </fieldset>
          );
        })}
        <p className="small muted">{EXEMPT_RULE_KEPT}</p>
        <div className={s.footer}>
          <Button type="button" onClick={() => answer(null)} autoFocus>
            {EXEMPT_RULE_BACK}
          </Button>
          <Button type="button" variant="primary" disabled={!allAnswered} onClick={() => answer({ ...chosen })}>
            {EXEMPT_RULE_BUILD}
          </Button>
        </div>
      </div>
    </dialog>
  );
}

/** `const { ask, dialog } = useExemptRuleQuestion();` then pass `ask` and render `dialog` once. An answer is remembered
 *  per term and cell key for the page's life (`q.termId`), so a retry from a newer upload is not asked twice. */
export function useExemptRuleQuestion(): {
  ask: (q: ExemptRuleQuestion) => Promise<Record<string, string> | null>;
  dialog: ReactNode;
} {
  const [request, setRequest] = useState<ExemptRuleQuestion | null>(null);
  const resolver = useRef<((answers: Record<string, string> | null) => void) | null>(null);
  const answers = useRef(new Map<string, Record<string, string>>());
  const ask = useCallback((q: ExemptRuleQuestion) => {
    const known = q.termId === undefined ? undefined : answers.current.get(q.termId);
    // every cell the retry asks about is already answered: reuse, no second dialog
    if (known && q.cells.every((c) => isExemptRule(known[c.key]))) {
      return Promise.resolve(q.cells.reduce<Record<string, string>>((o, c) => ({ ...o, [c.key]: known[c.key] }), {}));
    }
    resolver.current?.(null); // a second question replaces the first
    return new Promise<Record<string, string> | null>((resolve) => {
      resolver.current = (a) => {
        if (a !== null && q.termId !== undefined) answers.current.set(q.termId, { ...answers.current.get(q.termId), ...a });
        resolve(a);
      };
      setRequest(q);
    });
  }, []);
  const onClose = useCallback((a: Record<string, string> | null) => {
    const r = resolver.current;
    resolver.current = null;
    setRequest(null);
    r?.(a);
  }, []);
  return { ask, dialog: <ExemptRuleDialog request={request} onClose={onClose} /> };
}
