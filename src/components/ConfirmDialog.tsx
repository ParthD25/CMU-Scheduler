"use client";
// In-app "Are you sure?" on a native <dialog> (focus moves in, Esc cancels). Replaces window.confirm(), which some
// browsers and automation auto-dismiss, and which cannot show a list. `useConfirm()` gives a promise-based
// `confirm(...)`; render `dialog` once in the component that uses it.
import { useCallback, useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from "react";
import s from "./ConfirmDialog.module.css";
import { Button } from "./ui";

export interface ConfirmRequest {
  title: string;
  /** Plain text (line breaks kept) or any element, e.g. a list of addresses. */
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

/** A question dialog's plumbing, shared by every yes/no dialog (ConfirmDialog, ClashingLettersDialog; PR #131 review:
 *  one copy): the native <dialog> opens as a modal while `open`, closes when not, and answers ONCE (Esc, the backdrop
 *  and both buttons go through `answer`). `T`: the answer's type (TbaQuestionDialog has three: Yes, No and Back). */
export function useQuestionDialog<T = boolean>(open: boolean, onClose: (ok: T) => void): { ref: React.RefObject<HTMLDialogElement | null>; titleId: string; answer: (ok: T) => void } {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const answered = useRef(false);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      answered.current = false;
      d.showModal();
    }
    if (!open && d.open) d.close();
  }, [open]);
  const answer = (ok: T) => {
    if (answered.current) return;
    answered.current = true;
    onClose(ok);
  };
  return { ref, titleId, answer };
}

export function ConfirmDialog({
  request,
  onClose,
}: {
  request: ConfirmRequest | null;
  /** true = confirmed. Called once per request (Esc, backdrop or Cancel give false). */
  onClose: (ok: boolean) => void;
}) {
  const { ref, titleId, answer } = useQuestionDialog(!!request, onClose);
  if (!request) return null;
  return (
    <dialog ref={ref} className={s.dialog} onClose={() => answer(false)} aria-labelledby={titleId}>
      <div className="stack-sm">
        <h2 id={titleId} className={s.title}>
          {request.title}
        </h2>
        {request.body !== undefined && (typeof request.body === "string" ? <p className={`small ${s.body}`}>{request.body}</p> : <div className={`small ${s.body}`}>{request.body}</div>)}
        <div className={s.actions}>
          <Button type="button" onClick={() => answer(false)} autoFocus>
            {request.cancelLabel ?? "Cancel"}
          </Button>
          <Button type="button" variant={request.danger ? "danger" : "primary"} onClick={() => answer(true)}>
            {request.confirmLabel ?? "OK"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}

/** A promise-based question on any yes/no dialog component: `ask(request)` resolves true/false once the person answers
 *  (a second question replaces the first, which resolves false); render `dialog` once. useConfirm and
 *  useClashingLetters are this with their dialog. */
export function useAsk<Q>(Dialog: ComponentType<{ request: Q | null; onClose: (ok: boolean) => void }>): { ask: (req: Q) => Promise<boolean>; dialog: ReactNode } {
  const [request, setRequest] = useState<Q | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const ask = useCallback((req: Q) => {
    resolver.current?.(false); // a second question replaces the first
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
      setRequest(req);
    });
  }, []);
  const onClose = useCallback((ok: boolean) => {
    const r = resolver.current;
    resolver.current = null;
    setRequest(null);
    r?.(ok);
  }, []);
  return { ask, dialog: <Dialog request={request} onClose={onClose} /> };
}

/** `const { confirm, dialog } = useConfirm(); if (!(await confirm({ title: "…" }))) return;` */
export function useConfirm(): { confirm: (req: ConfirmRequest) => Promise<boolean>; dialog: ReactNode } {
  const { ask, dialog } = useAsk<ConfirmRequest>(ConfirmDialog);
  return { confirm: ask, dialog };
}
