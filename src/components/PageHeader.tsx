"use client";
// Ledger page header: mono eyebrow (the term's name by default; round 9, QA U1: no programs, run or version numbers),
// display-face title, stamps, actions, double hairline rule, and the workflow StepRail when `flowStep` is set (its step
// numbers stay). Round 9 (meeting item): the help under the title (`children`) is collapsed by default behind a "Help"
// toggle, and each page remembers whether its help was left open (src/lib/help-toggle.ts, this browser only). The
// term's data-mode stamp is drawn by AppShell (in the header bar), so pages never repeat it. Round 11: on every staff
// page (inside AppProvider) Help is always there and its lede ends with "Take the tour", which opens the walkthrough
// AppShell renders; advisor pages (no provider, no dialog) keep Help only when they pass a lede.
import { CircleHelp } from "lucide-react";
import { usePathname } from "next/navigation";
import { useCallback, useId, useSyncExternalStore, type ReactNode } from "react";
import { browserHelpPrefs } from "@/lib/help-toggle";
import { browserTour } from "@/lib/tour";
import { useAppMaybe } from "./AppProvider";
import { Button, StepRail } from "./ui";

const noSubscribe = () => () => undefined;
/** Collapsed on the server and while hydrating, so the server's HTML matches the first render; then this page's choice. */
const collapsedOnServer = () => false;

/** This page's help: open or not, and the toggle. Storage is read only in the browser (useSyncExternalStore). */
function useHelpOpen(path: string): [boolean, () => void] {
  const subscribe = useCallback((cb: () => void) => (typeof window === "undefined" ? noSubscribe() : browserHelpPrefs().subscribe(cb)), []);
  const open = useSyncExternalStore(subscribe, () => browserHelpPrefs().isOpen(path), collapsedOnServer);
  const toggle = useCallback(() => browserHelpPrefs().setOpen(path, !browserHelpPrefs().isOpen(path)), [path]);
  return [open, toggle];
}

export function PageHeader({
  title,
  eyebrow,
  stamps,
  actions,
  flowStep,
  children,
}: {
  title: ReactNode;
  /** overrides the default: the term's name */
  eyebrow?: ReactNode;
  /** e.g. <Stamp>DRAFT</Stamp> next to the title */
  stamps?: ReactNode;
  /** buttons, right-aligned on the title line */
  actions?: ReactNode;
  /** 1-5, or [4, 5] on /exports */
  flowStep?: number | number[];
  /** the page's help, a line or two under the title: behind the "Help" toggle (round 9) */
  children?: ReactNode;
}) {
  const app = useAppMaybe();
  const path = usePathname() ?? "/";
  const [helpOpen, toggleHelp] = useHelpOpen(path);
  const helpId = useId();
  // QA U1: the term's name only (the programs, run and version read like developer text on every page)
  const auto = app?.term?.name ?? null;
  const top = eyebrow ?? auto;
  // round 11: staff pages always have Help (the tour line at least); an advisor page only with a lede of its own
  const tour = app !== null;
  const hasHelp = tour || !!children;
  return (
    <header className="page-header">
      <div className="ph-top">{top && <p className="eyebrow">{top}</p>}</div>
      <div className="ph-row">
        <div className="ph-titles">
          <h1 className="ph-title">{title}</h1>
          {stamps && <div className="ph-stamps">{stamps}</div>}
        </div>
        {(actions || hasHelp) && (
          <div className="ph-actions">
            {hasHelp && (
              <Button size="sm" variant="ghost" icon={CircleHelp} className="ph-help-toggle" aria-expanded={helpOpen} aria-controls={helpId} onClick={toggleHelp}>
                Help
              </Button>
            )}
            {actions}
          </div>
        )}
      </div>
      {hasHelp && (
        <div id={helpId} className="ph-lede" hidden={!helpOpen}>
          {children}
          {tour && (
            <p className="small">
              <Button size="sm" variant="ghost" icon={CircleHelp} onClick={() => browserTour().open()}>
                Take the tour
              </Button>{" "}
              What the app does, the order of work and where problems show up.
            </p>
          )}
        </div>
      )}
      <hr className="double-rule" />
      {flowStep !== undefined && <StepRail current={flowStep} />}
    </header>
  );
}
