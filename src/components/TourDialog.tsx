"use client";
// Round 11: the first-time walkthrough, seven steps on a native <dialog> (focus stays inside, Esc closes), opened by
// AppShell once per sign-in and from Help › "Take the tour" on every staff page. The steps are src/lib/tour.ts; the
// content mounts only while open, so every opening starts at step 1. Any close path (Esc, Skip, Done, a page link)
// calls onClose once.
import { useEffect, useId, useRef, useState } from "react";
import { LINK_LABEL, tourSteps, type TourStep } from "@/lib/tour";
import s from "./TourDialog.module.css";
import { Button, ButtonLink, StepRail } from "./ui";

export function TourDialog({ open, onClose, canEdit, canSeeAdvisors }: { open: boolean; onClose: () => void; canEdit: boolean; canSeeAdvisors: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const answered = useRef(false);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      answered.current = false;
      d.showModal();
      // the dialog is display:none while React commits, so autoFocus would land on the first focusable child; Next/Done
      // is the control the spec names
      d.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);
  const close = () => {
    if (answered.current) return;
    answered.current = true;
    onClose();
  };
  return (
    <dialog ref={ref} className={s.dialog} onClose={close} aria-labelledby={titleId}>
      {open && <Steps steps={tourSteps({ canEdit, canSeeAdvisors })} titleId={titleId} onClose={close} />}
    </dialog>
  );
}

function Steps({ steps, titleId, onClose }: { steps: TourStep[]; titleId: string; onClose: () => void }) {
  const [i, setI] = useState(0);
  const step = steps[i];
  const last = i === steps.length - 1;
  return (
    <div className="stack-sm">
      {/* the counter is announced as it changes; the title is the dialog's label */}
      <p className="eyebrow" aria-live="polite">
        {i + 1} of {steps.length}
      </p>
      <h2 id={titleId} className={s.title}>
        {step.title}
      </h2>
      {/* an illustration of the rail: inert, so its links can't leave the page under the open dialog */}
      {step.id === "order" && (
        <div inert>
          <StepRail current={1} flush />
        </div>
      )}
      <p className="small">{step.body}</p>
      {step.href && (
        <p>
          <ButtonLink href={step.href} size="sm" prefetch={false} onClick={onClose}>
            {LINK_LABEL[step.href]}
          </ButtonLink>
        </p>
      )}
      <div className={s.actions}>
        {!last && (
          <Button variant="ghost" className={s.skip} onClick={onClose}>
            Skip the tour
          </Button>
        )}
        <Button onClick={() => setI(i - 1)} disabled={i === 0}>
          Back
        </Button>
        <Button variant="primary" onClick={last ? onClose : () => setI(i + 1)} data-autofocus>
          {last ? "Done" : "Next"}
        </Button>
      </div>
    </div>
  );
}
