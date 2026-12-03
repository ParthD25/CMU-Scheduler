"use client";
// The one Ask, on every staff page. Round 9 (owner's ask): a fixed "Ask" button in the page header (AskHeaderButton,
// in AppShell's .main-bar; accessible name "Open Ask") opens a panel docked on the right (AskLauncher), with the Ask box
// (src/components/AskBox.tsx); there is no floating button. Two modes by the rule in src/lib/ask-launcher.ts: "plans"
// (an editor, an open term, a run that isn't final on screen: a sentence becomes a plan to apply, and questions are
// answered) and "questions" (everyone else, every other term: questions about this term or an earlier one on file,
// nothing to apply). The panel is mounted by AppShell inside <ProtectedData>, so for an account without download rights
// its student data blanks with the rest of the page; it draws the watermark itself (ProtectedWatermark, round 9), as a
// fixed box beside the page on a wide screen sits outside the wrapper's own. It is a native <dialog> opened with show(), so
// it is non-modal: the page stays usable beside it (on a wide screen the page makes room, AppShell's
// .ask-open); it keeps the dialog role, focus moves in on open, Esc closes it and focus returns to the header button.
// Round 8: the box is keyed by the run alone, so an Apply or a live update (a new version) keeps the chat, which also
// lives in a store per run (ask-turns.ts) across closing and opening; with one term on file the words never mention
// other terms. Round 9 (QA D3): the chip names the real run (askRunChip), "Loading…" until it is known.
import { MessageCircle, X } from "lucide-react";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject } from "react";
import { askContextLine, askEyebrow, askLauncherMode, askRunChip, askTitle, type AskLauncherMode, type AskRunChip } from "@/lib/ask-launcher";
import { ASK_WIDTH, askWidthOnServer, askWidthSnapshot, browserAskWidth, clampAskWidth, subscribeAskWidth } from "@/lib/ask-width";
import type { TermStatus } from "@/lib/types";
import { useApp, useRunData } from "./AppProvider";
import { AskBox } from "./AskBox";
import { forgetAskTurnsExcept } from "./ask-turns";
import s from "./AskLauncher.module.css";
import { ProtectedWatermark } from "./ProtectedData";
import { Button, Chip } from "./ui";
import { useAskApplied } from "./useAskApplied";

/** What the header button and the panel need, or null when Ask is not offered (src/lib/ask-launcher.ts says when). */
export interface AskState {
  mode: AskLauncherMode;
  termId: string;
  termName: string;
  termStatus: TermStatus;
  hasOtherTerms: boolean;
  owner: string | null;
  /** The loaded run and version on screen (plans need both; questions need neither). */
  runId: string | null;
  versionId: string | null;
  versionNumber: number | null;
  /** The run the chip names (round 9, QA D3). */
  chip: AskRunChip;
}

/** One call per shell (AppShell): the mode, the run on screen and the chip; forgets other terms' chats on a term change. */
export function useAskState(): AskState | null {
  const { term, terms, user, canEdit, accessUnconfirmed, runId, versionId, currentRun } = useApp();
  const { run, version, loading } = useRunData();
  const hasOtherTerms = !!term && terms.some((t) => t.id !== term.id && t.status !== "deleted");
  // round 10 (integration): an editor's open term with a run on screen that is still loading is going to be plans
  // mode (unless the run turns out final): the panel waits for it rather than offering the questions box first, which
  // the plans box then replaced, dropping a question typed meanwhile (and its answer, or Stop's "back in the box")
  const runPending = loading && !run && canEdit && term?.status === "open" && !accessUnconfirmed && !!runId && !!versionId;
  const mode = runPending ? "plans" : askLauncherMode({
    canEdit,
    termStatus: term?.status ?? null,
    runStatus: run?.status ?? null,
    accessUnconfirmed,
    runId,
    versionId,
    hasOtherTerms,
  });
  // a term change forgets the other terms' chats (the stores die with the tab; sign-out has no hook here)
  const termId = term?.id ?? null;
  useEffect(() => {
    if (termId) forgetAskTurnsExcept(termId);
  }, [termId]);
  if (mode === null || !term) return null;
  // plans need the run and version on screen loaded (Apply writes on top of them); questions need neither
  const loaded = run && version ? { run, version } : null;
  if (mode === "plans" && !loaded && !runPending) return null;
  const chip = askRunChip({
    runId,
    headRunId: term.headRunId,
    loaded: loaded ? { runNumber: loaded.run.number, versionNumber: loaded.version.number } : null,
    known: [currentRun, term.headRun],
    loading,
  });
  return {
    mode,
    termId: term.id,
    termName: term.name,
    termStatus: term.status,
    hasOtherTerms,
    owner: user.uid,
    runId: loaded?.run.id ?? null,
    versionId: loaded?.version.id ?? null,
    versionNumber: loaded?.version.number ?? null,
    chip,
  };
}

/** The fixed "Ask" button in the page header (round 9): opens the panel, or closes it when it is open. */
export function AskHeaderButton({
  ask,
  open,
  onToggle,
  buttonRef,
}: {
  ask: AskState;
  open: boolean;
  onToggle: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <Button
      ref={buttonRef}
      size="sm"
      icon={MessageCircle}
      className={s.headerButton}
      aria-label="Open Ask"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls="ask-panel"
      title={askTitle(ask.mode, ask.hasOtherTerms)}
      onClick={onToggle}
    >
      Ask
    </Button>
  );
}

/** The panel docked on the right (non-modal <dialog>, show()). `onClose` puts focus back on the header button. */
export function AskLauncher({ ask, open, onClose }: { ask: AskState; open: boolean; onClose: () => void }) {
  const { mode, termId, termName, termStatus, hasOtherTerms, owner, runId, versionId, versionNumber, chip } = ask;
  // a request, Apply or Undo in flight keeps the box mounted after the panel closes, so its result reaches the chat
  const [boxBusy, setBoxBusy] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.show(); // non-modal (round 9): the page stays usable beside the panel
    if (!open && d.open) d.close();
  }, [open]);
  const plans = mode === "plans" && runId && versionId && versionNumber !== null ? { runId, versionId, versionNumber } : null;
  return (
    <dialog
      ref={ref}
      id="ask-panel"
      className={s.sheet}
      aria-labelledby={titleId}
      // the panel's own close only (round 9): React passes a confirm's close (Esc on a <dialog> inside the box) up here too
      onClose={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      // a non-modal dialog gets no cancel event from Esc: close it here; not for an Esc meant for a dialog opened inside
      // the box (a confirm), which closes that one only
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented && (e.target as Element).closest("dialog") === e.currentTarget) {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <ResizeHandle />
      <div className={s.inner}>
        <header className={s.head}>
          <div>
            <p className="eyebrow">{askEyebrow(mode, hasOtherTerms)}</p>
            <h2 id={titleId} className={s.title}>
              Ask
            </h2>
            <div className="cluster">
              <Chip tone={termStatus === "open" ? "ok" : "outline"}>
                {termName} · {termStatus}
              </Chip>
              <span className="small muted">{askContextLine(termName, termStatus, chip)}</span>
            </div>
          </div>
          <button type="button" className="btn btn--ghost btn--sm" aria-label="Close Ask" onClick={onClose}>
            <X size={16} aria-hidden />
          </button>
        </header>
        <div className={s.body}>
          {/* A new version keeps the box. A different account or run mounts a new one. */}
          {/* round 10 (integration): plans mode with its run still loading shows no box yet (useAskState) */}
          {mode === "plans" && !plans ? (
            <p className="small muted" role="status">
              Loading the run on screen…
            </p>
          ) : (
            (open || boxBusy) &&
            (plans ? (
              <PlansBox key={`${owner}/${plans.runId}`} termId={termId} runId={plans.runId} versionId={plans.versionId} versionNumber={plans.versionNumber} hasOtherTerms={hasOtherTerms} owner={owner} onBusyChange={setBoxBusy} onShortcut={onClose} />
            ) : (
              <AskBox key={`${owner}/${runId ?? "none"}`} mode="questions" termId={termId} runId={runId} versionId={versionId} hasOtherTerms={hasOtherTerms} owner={owner} bare onBusyChange={setBoxBusy} onShortcut={onClose} />
            ))
          )}
        </div>
      </div>
      <ProtectedWatermark />
    </dialog>
  );
}

/** 2026-10-30 (round 11, "make the chat bigger or smaller"): the drawer's left edge, a window splitter (the ARIA
 *  separator pattern). Drag it, or focus it and press ← wider, → narrower (80px a press), Home narrowest, End widest,
 *  Enter (or a double-click) the default again. Only those keys are taken: Esc still reaches the panel and closes it.
 *  While dragging, the width goes straight onto .app's --ask-width (no React render per move); letting go stores it
 *  (src/lib/ask-width.ts), and AppShell's inline style takes over. Hidden on a narrow screen (the CSS). */
function ResizeHandle() {
  const stored = useSyncExternalStore(subscribeAskWidth, askWidthSnapshot, askWidthOnServer);
  const width = stored ?? ASK_WIDTH.def;
  // the width a drag has reached; null until the pointer moves, so a plain click (or a double-click) stores nothing
  const drag = useRef<{ w: number | null } | null>(null);
  const paint = (w: number | null) => {
    const app = document.querySelector<HTMLElement>(".app");
    if (w === null) app?.style.removeProperty("--ask-width");
    else app?.style.setProperty("--ask-width", `min(${w}px, 100vw)`);
  };
  const commit = (w: number | null) => {
    paint(w);
    browserAskWidth().set(w);
  };
  const endDrag = () => {
    const w = drag.current?.w ?? null;
    drag.current = null;
    if (w !== null) commit(w);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys: Record<string, number | null> = {
      ArrowLeft: width + ASK_WIDTH.step,
      ArrowRight: width - ASK_WIDTH.step,
      Home: ASK_WIDTH.min,
      End: Infinity,
      Enter: null,
    };
    if (!Object.hasOwn(keys, e.key)) return; // not `in`: "toString" is no resize key
    e.preventDefault();
    const next = keys[e.key];
    commit(next === null ? null : clampAskWidth(next, window.innerWidth));
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize Ask"
      aria-valuemin={ASK_WIDTH.min}
      aria-valuemax={ASK_WIDTH.max}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to make Ask wider or narrower; double-click for the default"
      className={s.resize}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault(); // no text selection while dragging
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { w: null };
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        drag.current.w = clampAskWidth(window.innerWidth - e.clientX, window.innerWidth);
        paint(drag.current.w);
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={() => commit(null)}
      onKeyDown={onKeyDown}
    />
  );
}

/** The Ask box in plans mode: what happens after a plan (or its undo) is saved (useAskApplied) is wired here alone. */
function PlansBox({
  termId,
  runId,
  versionId,
  versionNumber,
  hasOtherTerms,
  owner,
  onBusyChange,
  onShortcut,
}: {
  termId: string;
  runId: string;
  versionId: string;
  versionNumber: number;
  hasOtherTerms: boolean;
  owner: string | null;
  onBusyChange: (busy: boolean) => void;
  onShortcut: () => void;
}) {
  const onApplied = useAskApplied({ termId, runId, versionId, versionNumber });
  return <AskBox mode="plans" termId={termId} runId={runId} versionId={versionId} hasOtherTerms={hasOtherTerms} owner={owner} onApplied={onApplied} bare onBusyChange={onBusyChange} onShortcut={onShortcut} />;
}
