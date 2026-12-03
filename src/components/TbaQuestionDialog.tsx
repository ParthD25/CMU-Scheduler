"use client";
// The TBA question (the owner, 2026-11-19 late), asked once per term before a build whose programs use a class with no
// set time: place students in those classes, yes or no. Three answers: "Yes, place students" (true), "No, leave them
// out" (false) and "Back" (null: nothing is built; Esc and the backdrop too). The answer is saved to the term by the
// caller (tba-question.ts placeTbaFor). The Build page, Upload and the Dashboard render `dialog` once and pass `ask`
// (the Build page to placeTbaFor, the other two as buildAndSaveRun's onTbaQuestion).
import { useCallback, useRef, useState, type ReactNode } from "react";
import {
  TBA_BACK,
  TBA_KEPT,
  TBA_NO,
  TBA_NO_LINE,
  TBA_QUESTION,
  TBA_TITLE,
  TBA_YES,
  TBA_YES_LINE,
  tbaLead,
  type TbaQuestion,
} from "@/lib/tba-question";
import { useQuestionDialog } from "./ConfirmDialog";
import s from "./ProblemTable.module.css";
import { Button } from "./ui";

export function TbaQuestionDialog({ request, onClose }: { request: TbaQuestion | null; onClose: (answer: boolean | null) => void }) {
  const { ref, titleId, answer } = useQuestionDialog<boolean | null>(!!request, onClose);
  if (!request) return null;
  return (
    <dialog ref={ref} className={s.dialog} onClose={() => answer(null)} aria-labelledby={titleId}>
      <div className="stack-sm">
        <h2 id={titleId} className={s.title}>
          {TBA_TITLE}
        </h2>
        <p className="small">{tbaLead(request.classes)}</p>
        <p>
          <strong>{TBA_QUESTION}</strong>
        </p>
        <ul className="small">
          <li>{TBA_YES_LINE}</li>
          <li>{TBA_NO_LINE}</li>
        </ul>
        <p className="small muted">{TBA_KEPT}</p>
        <div className={s.footer}>
          <Button type="button" onClick={() => answer(null)} autoFocus>
            {TBA_BACK}
          </Button>
          <Button type="button" onClick={() => answer(false)}>
            {TBA_NO}
          </Button>
          <Button type="button" variant="primary" onClick={() => answer(true)}>
            {TBA_YES}
          </Button>
        </div>
      </div>
    </dialog>
  );
}

/** `const { ask, dialog } = useTbaQuestion();` then pass `ask` and render `dialog` once. An answer is remembered per
 *  term for the page's life (`q.termId`), so a retry from a newer upload, which still holds the term as it was before
 *  the answer, is not asked twice. */
export function useTbaQuestion(): { ask: (q: TbaQuestion) => Promise<boolean | null>; dialog: ReactNode } {
  const [request, setRequest] = useState<TbaQuestion | null>(null);
  const resolver = useRef<((answer: boolean | null) => void) | null>(null);
  const answers = useRef(new Map<string, boolean>());
  const ask = useCallback((q: TbaQuestion) => {
    const known = q.termId === undefined ? undefined : answers.current.get(q.termId);
    if (known !== undefined) return Promise.resolve(known);
    resolver.current?.(null); // a second question replaces the first
    return new Promise<boolean | null>((resolve) => {
      resolver.current = (a) => {
        if (a !== null && q.termId !== undefined) answers.current.set(q.termId, a);
        resolve(a);
      };
      setRequest(q);
    });
  }, []);
  const onClose = useCallback((a: boolean | null) => {
    const r = resolver.current;
    resolver.current = null;
    setRequest(null);
    r?.(a);
  }, []);
  return { ask, dialog: <TbaQuestionDialog request={request} onClose={onClose} /> };
}
