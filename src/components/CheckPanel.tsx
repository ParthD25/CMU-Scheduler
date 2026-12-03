"use client";
// The check after a build (2026-11-20; build-check.ts), on Review results for an editor on an open term. The rules
// placed everyone; the check suggests a few small changes, each one already through the gates a hand change
// passes and measured by the engine (a figure better, none worse). A qualifying first-build move can be saved automatically. For other suggestions, the
// suggestions are saved together as ONE Ask version (ask-apply.ts, via "ask": the server re-expands the plan on its base
// version and asks the same confirms), which Undo takes back whole (api.askUndo, also in History and "What Ask did").
// All or none (review 2026-11-20): the engine measures each suggestion on top of the ones above it, so a set with one
// left out was never measured and could make a figure worse. Suggestions live in this component until applied.
// Requirement flags are recorded separately by the server. 2026-11-23 (check-panel.ts): once the panel saved a version (an automatic correction, an Apply, an Undo), it
// keeps no suggestion made before it, says how many the automatic correction cleared, and offers Check again, which
// reads the saved version even while the page is still on the one before.
import { Check, RefreshCw, Sparkles } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useApp } from "@/components/AppProvider";
import * as api from "@/lib/api";
import { applyAskPlan } from "@/lib/ask-apply";
import {
  appliedText,
  applyLabel,
  CHECK_AGAIN,
  CHECK_BODY,
  CHECK_BUTTON,
  CHECK_NONE,
  CHECK_RUNNING,
  CHECK_STALE,
  checkDropped,
  checkTitle,
  didNotRun,
  notKeptText,
  planRequest,
} from "@/lib/build-check-text";
import { afterCheck, checkedVersion, type CheckPanelState, type VersionRef } from "@/lib/check-panel";
import { errorText } from "@/lib/files";
import type { AskUndoResult } from "@/lib/types";
import { AskUndoButton } from "./AskUndoButton";
import { useConfirm } from "./ConfirmDialog";
import { Button, Notice, Panel } from "./ui";
import { SchedulingClarifications } from "./SchedulingClarifications";
import { useAskApplied } from "./useAskApplied";
import s from "./CheckPanel.module.css";

type State = CheckPanelState;

export function CheckPanel({
  termId,
  runId,
  versionId,
  versionNumber,
  autoStart = false,
  onAutoStart,
}: {
  termId: string;
  runId: string;
  /** the head version on screen */
  versionId: string;
  versionNumber: number;
  /** Review results opened right after a build: run the check once on its own */
  autoStart?: boolean;
  /** told once the automatic check has started, so the page turns autoStart off and a later mount never runs it again */
  onAutoStart?: () => void;
}) {
  const { user } = useApp();
  const [state, setState] = useState<State>({ kind: "idle" });
  const [busy, setBusy] = useState(false);
  const { confirm, dialog } = useConfirm();
  const applied = useAskApplied({ termId, runId, versionId, versionNumber });
  const started = useRef(false);
  const live = useRef(true);
  const checking = useRef<AbortController | null>(null);
  /** The version this panel saved last (an automatic correction, an Apply, an Undo): a check reads it until the page
   *  is on it (check-panel.ts checkedVersion). */
  const [saved, setSaved] = useState<VersionRef | null>(null);
  const target = checkedVersion(saved, { id: versionId, number: versionNumber });
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      if (checking.current) {
        // React can replay mount effects during development after cancelling the first automatic check.
        checking.current.abort();
        started.current = false;
      }
    };
  }, []);

  const run = async (afterBuild = false) => {
    const check = new AbortController();
    checking.current?.abort();
    checking.current = check;
    const current = () => live.current && !check.signal.aborted;
    setState({ kind: "running" });
    try {
      const lm = await import("@/lib/local-model").catch(() => null);
      const modelId = lm?.chosenModel();
      const localModel = !!lm && !!modelId && await lm.isDownloaded(modelId);
      if (!current()) return;
      const snapshot = { runId, versionId: target };
      const request = { signal: check.signal, accountUid: user.uid };
      let result = await api.buildCheck(termId, { ...snapshot, afterBuild, localModel }, request);
      if (!current()) return;
      if (!result.ran && ["no_key", "busy", "unreachable", "unreadable"].includes(result.why)) lm?.noteApiTrouble();
      if (!result.ran && result.localModel && lm && modelId && localModel) {
        const offer = result.localModel;
        const token = { offerToken: offer.offerToken, promptHash: offer.promptHash };
        let text: string | null = null;
        try {
          await lm.load(modelId, () => undefined, check.signal);
          if (current()) text = await lm.answer(offer, check.signal);
        } catch {
          // Keep the server's fallback response if this device cannot answer.
        } finally {
          lm.releaseSoon();
        }
        if (!current()) return;
        if (text === null) {
          void api.buildCheck(termId, { ...snapshot, localFailed: token }, request).catch(() => undefined);
        } else {
          result = await api.buildCheck(termId, { ...snapshot, localAnswer: { ...token, text } }, request);
        }
      }
      if (!current()) return;
      const a = result.ran ? result.applied : undefined;
      if (a) setSaved({ id: a.versionId, number: a.versionNumber });
      setState(afterCheck(result, target));
      if (a) await applied({ runId, versionId: a.versionId, versionNumber: a.versionNumber, parentVersionId: a.parentVersionId, change: null });
    } catch (e) {
      if (current()) setState({ kind: "error", text: errorText(e) });
    } finally {
      if (checking.current === check) checking.current = null;
    }
  };
  useEffect(() => {
    if (!autoStart || started.current) return;
    started.current = true;
    onAutoStart?.();
    void run(versionNumber === 1);
    // run once per mount, for the version the page opened on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart]);

  const stale = state.kind === "ran" && state.versionId !== target;

  const apply = async () => {
    if (state.kind !== "ran" || !state.result.plan) return;
    const plan = state.result.plan;
    const proposals = state.result.proposals;
    const ids = new Set(proposals.flatMap((p) => p.rowIds));
    const rows = plan.rows.filter((r) => ids.has(r.id));
    if (!rows.length) return;
    setBusy(true);
    try {
      const res = await applyAskPlan({ termId, runId, plan, rows, request: planRequest(proposals.length), confirm });
      if (!res) return; // the person said no: nothing was saved
      if (res.run.id === runId) setSaved({ id: res.version.id, number: res.version.number });
      setState({ kind: "applied", versionId: res.version.id, versionNumber: res.version.number, changes: proposals.length, rows: res.version.changes?.length || rows.length });
      await applied({ runId: res.run.id, versionId: res.version.id, versionNumber: res.version.number, parentVersionId: res.version.parentVersionId, change: null });
    } catch (e) {
      setState({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const undone = async (res: AskUndoResult) => {
    if (res.runId === runId) setSaved({ id: res.versionId, number: res.versionNumber });
    setState({ kind: "idle" });
    await applied({ runId: res.runId, versionId: res.versionId, versionNumber: res.versionNumber, parentVersionId: res.parentVersionId, change: null });
  };

  const again = (
    <Button size="sm" icon={RefreshCw} disabled={busy} onClick={() => void run()}>
      {state.kind === "idle" ? CHECK_BUTTON : CHECK_AGAIN}
    </Button>
  );

  let body: ReactNode;
  if (state.kind === "idle") body = <p className={s.lead}>{CHECK_BODY}</p>;
  else if (state.kind === "running")
    body = (
      <p className={s.lead} role="status">
        {CHECK_RUNNING}
      </p>
    );
  else if (state.kind === "not_run")
    body = (
      <Notice tone="info" actions={again}>
        {didNotRun(state.result.why, state.result.review?.versionId === target)}
      </Notice>
    );
  else if (state.kind === "error") body = <Notice tone="warn" actions={again}>{state.text}</Notice>;
  else if (state.kind === "applied")
    body = (
      <div className={s.row}>
        <p className={s.lead} role="status">
          {state.text && <>Automatic correction. {state.text} </>}{appliedText(state.changes, state.versionNumber)}
          {state.notKept ? <> {notKeptText(state.notKept, state.versionNumber)}</> : null}
        </p>
        <AskUndoButton termId={termId} versionId={state.versionId} versionNumber={state.versionNumber} rows={state.rows} onDone={undone} />
        {again}
      </div>
    );
  else if (stale) body = <Notice tone="info" actions={again}>{CHECK_STALE}</Notice>;
  else {
    const { proposals, dropped } = state.result;
    const k = proposals.length;
    body = proposals.length ? (
      <>
        <p className={s.lead}>{CHECK_BODY}</p>
        <ul className={s.list} aria-label="Suggested changes">
          {proposals.map((p) => (
            <li key={p.id} className={s.item}>
              <p className={s.text}>{p.text}</p>
              {p.fixes && <p className={s.fixes}>{p.fixes}</p>}
            </li>
          ))}
        </ul>
        {dropped > 0 && <p className={s.muted}>{checkDropped(dropped)}</p>}
        <div className={s.row}>
          <Button variant="primary" size="sm" icon={Check} disabled={busy || !k} onClick={() => void apply()}>
            {busy ? "Applying…" : applyLabel(k)}
          </Button>
          {again}
        </div>
      </>
    ) : (
      <>
        <p className={s.lead}>{CHECK_NONE}</p>
        {dropped > 0 && <p className={s.muted}>{checkDropped(dropped)}</p>}
        <div className={s.row}>{again}</div>
      </>
    );
  }

  const title = state.kind === "ran" && !stale && state.result.proposals.length ? checkTitle(state.result.proposals.length) : "The check after a build";
  const idleActions = state.kind === "idle" ? again : null;
  const review = state.kind === "ran" || state.kind === "not_run" ? state.result.review : undefined;
  const sectionChanges = review?.versionId === target ? review.sectionChanges : undefined;
  // an automatic correction's own review, of the version it corrected (check-panel.ts)
  const unmet = review?.versionId === target ? review : state.kind === "applied" && state.versionId === target ? state.review : undefined;
  return (
    <Panel title={title} eyebrow={<Sparkles size={14} aria-hidden />} actions={idleActions}>
      <div className={s.body}>
        {unmet && unmet.unmetCourses.length > 0 && (
          <Notice tone={unmet.recorded ? "info" : "warn"}>
            Requirements need staff review for {unmet.unmetCourses.join(", ")}.{" "}
            <a href="#staff-requirements">Open staff review in Needs Attention</a>.
          </Notice>
        )}
        {sectionChanges && (
          <Notice tone="warn" title={`Fewer sections than ${sectionChanges.priorTermName}`}>
            <ul className={s.list}>
              {sectionChanges.courses.map(({ course, programs, missingSections, currentSections }) => (
                <li key={course} className={s.item}>
                  <p className={s.text}>{course} · {programs.join(", ")}</p>
                  <p className={s.fixes}>Previously listed {missingSections.join(", ")}. This draft lists {currentSections.length ? currentSections.join(", ") : "no non-Z sections"}.</p>
                </li>
              ))}
            </ul>
            <p>Was the change intentional, or do the school files need correcting? <Link href="/upload">Open Upload</Link> to update the files if needed.</p>
            {!review?.recorded && <p>Couldn&apos;t save these flags to Scheduling review. Select Check again to retry.</p>}
            {review?.clarificationsUnavailable && <p>Saved answers could not be loaded. Select Check again to retry.</p>}
            {review?.recorded && !review.clarificationsUnavailable && (
              <SchedulingClarifications key={review.versionId} termId={termId} runId={runId} review={review} sectionOfferings />
            )}
          </Notice>
        )}
        {body}
      </div>
      {dialog}
    </Panel>
  );
}
