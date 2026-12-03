"use client";
// The production rule for run and version numbers (round 9, QA U5): "Run #1", "v5", seeds and lock counts are for
// whoever is tracing a problem, not for the page's reader, so each page keeps them behind one "Details" toggle. The
// numbers are the children; they stay hidden until the toggle opens them.
import { useId, useState, type ReactNode } from "react";

export function RunDetails({ label = "Details", children }: { label?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="stack-sm">
      <button type="button" className="link tiny" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {label}
      </button>
      <div id={id} className="small faint mono" hidden={!open}>
        {children}
      </div>
    </div>
  );
}
