"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import * as api from "@/lib/api";
import { errorText, when } from "@/lib/files";
import { filingState, gapLabel, gapsByTerm, inProgressWords, refileTargets, termDismissedWords, type FilingGap } from "@/lib/filing-notice";
import type { ArchivePending } from "@/lib/types";
import { IfCanEdit } from "./Allowed";
import { useApp } from "./AppProvider";
import { useConfirm } from "./ConfirmDialog";
import { Button, Notice } from "./ui";

/** How often the notice asks again while a filing is in progress (the server says what is still pending). */
export const FILING_POLL_MS = 10_000;

/**
 * What the server knows about a run's filing under Year then Program (2026-11-05, Set B QA): while outputs are still
 * pending it says so and follows them until each is filed (it used to poll for 30 s on a timer while the filing could
 * run five minutes); a Build, Export or Upload that could not be stored, or a filing that did not finish (the page
 * closed or reloaded mid-way), is a gap with "File this run's outputs now" (re-files exactly the missing outputs from
 * the stored run) and, on the Files page (`detailed`), a Dismiss for a gap that will never be re-filed. 2026-11-14: the
 * Files page groups its gaps by term, a term with more than one under its name with "Dismiss all for this term".
 */
export function ArchiveFilingNotice({
  runId,
  termId,
  detailed = false,
  pollMs = FILING_POLL_MS,
}: {
  runId?: string;
  /** Only this term's gaps (the Build page). */
  termId?: string;
  /** The Files page: every gap listed with its reason, grouped by term, a Dismiss on each and "Dismiss all for this
   *  term" on a term with more than one. */
  detailed?: boolean;
  /** The interval while a filing is in progress. */
  pollMs?: number;
}) {
  const [state, setState] = useState<{ gaps: FilingGap[]; inProgress: ArchivePending[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const { confirm, dialog } = useConfirm();
  // round 10 review: the operator owns no workspace, so it names the open term's (the server refuses it none)
  const { operator, currentWorkspaceId, terms } = useApp();
  const named = operator ? (currentWorkspaceId ?? undefined) : undefined;
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    let watching = true; // until a reply says nothing is still being filed
    const load = () =>
      api.listFailures(named).then(
        (r) => {
          if (!live) return;
          const next = filingState(r.failures ?? [], r.pending ?? [], { runId, termId });
          setState(next);
          watching = next.inProgress.length > 0;
          // the server says what is still being filed: ask again until nothing is (or it is overdue: then a gap)
          if (watching && pollMs > 0) timer = window.setTimeout(() => void load(), pollMs);
        },
        () => {
          if (!live) return;
          setState((cur) => cur ?? { gaps: [], inProgress: [] });
          // PR #131 review (Codex): one failed status request must not end the watch while outputs may still be filing;
          // ask again after the same wait (nothing to watch once a reply said so)
          if (watching && pollMs > 0) timer = window.setTimeout(() => void load(), pollMs);
        },
      );
    void load();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [runId, termId, pollMs, named, reloads]);

  const gaps = state?.gaps ?? [];
  const inProgress = state?.inProgress ?? [];
  const termName = (id: string) => terms.find((t) => t.id === id)?.name ?? null;
  // the runs whose missing outputs can be filed again from the stored run: a term this account still sees
  const targets = refileTargets(gaps).filter((t) => terms.some((x) => x.id === t.termId));

  const refile = async () => {
    setBusy("refile");
    setError(null);
    setNote(null);
    try {
      const { refileRunOutputs } = await import("@/lib/auto-archive");
      for (const t of targets) {
        const term = terms.find((x) => x.id === t.termId);
        if (term) await refileRunOutputs({ term, runId: t.runId, only: t.only });
      }
      setNote("Filed what could be filed; anything still missing is listed with why.");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
      setReloads((n) => n + 1);
    }
  };
  const dismiss = async (g: FilingGap) => {
    const ok = await confirm({
      title: "Dismiss this filing gap?",
      body: `${gapLabel(g)} stays unfiled and this line goes. The dismissal is on the activity record.`,
      confirmLabel: "Dismiss",
      danger: true,
    });
    if (!ok) return;
    setBusy(g.id);
    setError(null);
    try {
      await api.dismissFilingFailure(g.id);
      setState((cur) => (cur ? { ...cur, gaps: cur.gaps.filter((x) => x.id !== g.id) } : cur));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  // 2026-11-14: a term's gaps together (the test terms built on previews before PR #132 left dozens each)
  const dismissTerm = async (termId: string, listed: number) => {
    const name = termName(termId) ?? "a term no longer listed";
    const ok = await confirm({
      title: "Dismiss this term's filing gaps?",
      body: `Every filing gap on record for ${name} (${listed} listed here) stays unfiled and its line goes. The dismissal is on the activity record.`,
      confirmLabel: "Dismiss all",
      danger: true,
    });
    if (!ok) return;
    setBusy(`term:${termId}`);
    setError(null);
    setNote(null);
    try {
      const r = await api.dismissTermFilingGaps(termId);
      setNote(termDismissedWords(name, r));
      setState((cur) => (cur ? { ...cur, gaps: cur.gaps.filter((x) => x.termId !== termId) } : cur));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
      setReloads((n) => n + 1); // the list holds the newest 100: the next ones come in
    }
  };

  if (!gaps.length && !inProgress.length && !error && !note) return null;
  const names = [...new Set(gaps.map(gapLabel))].slice(0, 8);
  const extra = gaps.length - names.length;
  const fileNow = targets.length > 0 && (
    <IfCanEdit>
      <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => void refile()}>
        {busy === "refile" ? "Filing…" : "File this run's outputs now"}
      </Button>
    </IfCanEdit>
  );
  return (
    <div className="stack-sm" aria-live="polite">
      {inProgress.length > 0 && (
        <Notice tone="info" title="Filing this run's outputs under Files…">
          {inProgressWords(inProgress.length)}
        </Notice>
      )}
      {error && <Notice tone="bad">{error}</Notice>}
      {note && <Notice tone="ok">{note}</Notice>}
      {gaps.length > 0 && !detailed && (
        <Notice tone="bad" title="Some files were not stored under Files" actions={fileNow || undefined}>
          {names.join(", ")}
          {extra > 0 ? ` and ${extra} more` : ""}. Open <Link href="/files">Files</Link> to see why — a later Build or Export files them under Year then Program, or
          file them again now.
        </Notice>
      )}
      {gaps.length > 0 && detailed && (
        <Notice tone="bad" title="Some files were not stored under Files" actions={fileNow || undefined}>
          <div className="stack-sm" style={{ marginTop: 6 }}>
            {gapsByTerm(gaps).map((group) => (
              <div key={group.termId || "no-term"} className="stack-sm">
                {group.termId && group.gaps.length > 1 && (
                  <div className="cluster" style={{ alignItems: "baseline", gap: 8 }}>
                    <span className="small">
                      <strong>{termName(group.termId) ?? "A term no longer listed"}</strong> · {group.gaps.length} files listed
                    </span>
                    <IfCanEdit>
                      {/* 2026-11-19 (review of #145): the name says which term (every term's button read the same);
                          the visible words stay first, as on the per-gap Dismiss below */}
                      <Button
                        size="sm"
                        variant="ghost"
                        className="push"
                        disabled={!!busy}
                        aria-label={`Dismiss all for this term: ${termName(group.termId) ?? "a term no longer listed"}`}
                        onClick={() => void dismissTerm(group.termId, group.gaps.length)}
                      >
                        {busy === `term:${group.termId}` ? "Dismissing…" : "Dismiss all for this term"}
                      </Button>
                    </IfCanEdit>
                  </div>
                )}
                <ul className="stack-sm" style={{ margin: 0, paddingLeft: 0, listStyle: "none" }}>
                  {group.gaps.map((g) => (
                    <li key={g.id} className="cluster" style={{ alignItems: "baseline", gap: 8 }}>
                      <span>
                        <strong>{gapLabel(g)}</strong>
                        {termName(g.termId) ? <span className="small muted"> · {termName(g.termId)}</span> : g.termId ? <span className="small muted"> · a term no longer listed</span> : null}
                        <span className="small muted"> · {when(g.createdAt)}</span>
                        <br />
                        <span className="small">{g.reason}</span>
                        {g.unlogged && <span className="small muted"> (recorded at the day&apos;s activity limit)</span>}
                      </span>
                      <IfCanEdit>
                        <Button size="sm" variant="ghost" className="push" disabled={!!busy} aria-label={`Dismiss: ${gapLabel(g)}`} onClick={() => void dismiss(g)}>
                          {busy === g.id ? "Dismissing…" : "Dismiss"}
                        </Button>
                      </IfCanEdit>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </Notice>
      )}
      {dialog}
    </div>
  );
}
