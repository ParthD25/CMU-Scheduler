"use client";
// Ask's round 5 pieces, shared by the advisor Ask and Review › Ask:
//   <Proposals>  each proposed change with seats before → after for both sections, "no conflict", the cited rows and its
//                own Apply; once applied, one Undo. There is no "apply all" (R5-10): nothing changes without a click.
import { Check, Undo2 } from "lucide-react";
import { useEffect, useState } from "react";
import { dedupeProposals } from "@/lib/advisor-ask";
import * as api from "@/lib/api";
import type { AutoProposal } from "@/lib/ask-auto";
import { Button, Chip, Notice } from "./ui";

const letter = (key: string | null, course: string) => (key ? (key.startsWith(`${course} `) ? key.slice(course.length + 1) : key) : "—");
const seats = (s: { key: string; before: number; after: number; capacity: number }) =>
  `${s.key} ${s.before}${s.capacity ? `/${s.capacity}` : ""} → ${s.after}${s.capacity ? `/${s.capacity}` : ""}`;

type RowState = { applied?: { versionId: string; versionNumber: number }; undone?: boolean; busy?: boolean; error?: string };

export function Proposals({
  proposals,
  apply,
  undo,
  canApply = true,
  blockedBy,
  onApplied,
  onUndone,
}: {
  proposals: AutoProposal[];
  /** One proposal through the edit route (via "ask"); resolves with the version it made (and its run, round 9 review). */
  apply: (p: AutoProposal) => Promise<{ runId: string; versionId: string; versionNumber: number }>;
  /** Undo of an applied proposal; `p` is that proposal (round 6: its citations go with the undo to the activity record). */
  undo: (versionId: string, p: AutoProposal) => Promise<void>;
  /** false hides Apply (the access just turned Read only); the list stays for reference. */
  canApply?: boolean;
  /** Round 9 (QA A7): why this Apply is off because another proposal on the page was applied (null: it can be). */
  blockedBy?: (p: AutoProposal) => string | null;
  /** Round 9 (QA A7): an Apply or its Undo succeeded, so the page can turn the other Apply buttons off or on again. */
  onApplied?: (p: AutoProposal, r: { runId: string; versionId: string; versionNumber: number }) => void;
  onUndone?: (p: AutoProposal) => void;
}) {
  const [rows, setRows] = useState<Record<number, RowState>>({});
  const set = (i: number, patch: RowState) => setRows((r) => ({ ...r, [i]: { ...r[i], ...patch } }));
  // round 9 (QA A7): one row (and one Apply) per move, whatever the answer carried
  const list = dedupeProposals(proposals);
  if (!list.length) return null;
  return (
    <ul className="stack-sm" style={{ listStyle: "none", padding: 0, margin: 0 }} aria-label="Proposed changes">
      {list.map((p, i) => {
        const st = rows[i] ?? {};
        const blocked = st.applied || st.undone ? null : (blockedBy?.(p) ?? null);
        const to = p.toCourse !== p.course ? p.to : letter(p.to, p.course);
        return (
          <li key={`${p.student}-${p.course}-${p.to}`} className="stack-sm" style={{ borderTop: "1px solid var(--rule)", paddingTop: 8 }}>
            <p className="small">
              <strong className="mono">{p.student}</strong>
              {p.name ? ` · ${p.name}` : ""} · {p.program}: <span className="mono">{p.course} {letter(p.from, p.course)} → {to}</span>
            </p>
            <p className="tiny muted mono">
              {p.seatsFrom ? `${seats(p.seatsFrom)} · ` : ""}
              {seats(p.seatsTo)} · {p.conflict ? `conflict with ${p.conflict}` : "no conflict"}
            </p>
            <p className="tiny muted mono">From: {p.citations.join(" · ")}</p>
            {st.error && <Notice tone="bad">{st.error}</Notice>}
            <div className="cluster">
              {st.applied && !st.undone ? (
                <>
                  <Chip tone="ok">
                    <Check size={12} aria-hidden /> Applied (version {st.applied.versionNumber})
                  </Chip>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={Undo2}
                    disabled={st.busy}
                    onClick={async () => {
                      set(i, { busy: true, error: undefined });
                      try {
                        await undo(st.applied!.versionId, p);
                        set(i, { undone: true, busy: false });
                        onUndone?.(p);
                      } catch (e) {
                        set(i, { busy: false, error: e instanceof Error ? e.message : "Undo failed." });
                      }
                    }}
                  >
                    {st.busy ? "Undoing…" : "Undo"}
                  </Button>
                </>
              ) : st.undone ? (
                <Chip tone="outline">Undone</Chip>
              ) : canApply ? (
                <>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={st.busy || !!blocked}
                    title={blocked ?? undefined}
                    aria-label={`Apply: ${p.student} ${p.course} to ${p.to}`}
                    onClick={async () => {
                      set(i, { busy: true, error: undefined });
                      try {
                        const r = await apply(p);
                        set(i, { applied: r, busy: false });
                        onApplied?.(p, r);
                      } catch (e) {
                        set(i, { busy: false, error: e instanceof Error ? e.message : "That change wasn't applied." });
                      }
                    }}
                  >
                    {st.busy ? "Applying…" : "Apply"}
                  </Button>
                  {blocked && <span className="tiny muted">{blocked}</span>}
                </>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function AskChanges({
  load,
  revert,
  tick,
}: {
  load: () => Promise<api.OwnChange[]>;
  revert: (versionId: string) => Promise<void>;
  /** Moves after an apply or undo, so the list reloads. */
  tick: number;
}) {
  const [changes, setChanges] = useState<api.OwnChange[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    let live = true;
    load().then(
      (c) => live && setChanges(c),
      (e) => live && setError(e instanceof Error ? e.message : "Couldn't load your Ask changes."),
    );
    return () => {
      live = false;
    };
  }, [load, tick, reloads]);
  if (!changes?.length && !error) return null;
  return (
    <details>
      <summary className="small">Ask changes ({changes?.length ?? 0})</summary>
      {error && <Notice tone="bad">{error}</Notice>}
      <ul className="small" style={{ margin: "6px 0", paddingLeft: 18 }}>
        {(changes ?? []).map((c) => (
          <li key={c.id}>
            <span className="mono">
              v{c.number} · {c.change?.student} {c.change?.alsoDrop ?? c.change?.course} {letter(c.change?.alsoDrop ? (c.change.alsoFrom ?? null) : (c.change?.from ?? null), c.change?.alsoDrop ?? c.change?.course ?? "")} →{" "}
              {letter(c.change?.to ?? null, c.change?.course ?? "")}
            </span>{" "}
            {c.revertible && (
              <Button
                size="sm"
                variant="ghost"
                icon={Undo2}
                disabled={busy === c.id}
                onClick={async () => {
                  setBusy(c.id);
                  setError(null);
                  try {
                    await revert(c.id);
                    setReloads((n) => n + 1);
                  } catch (e) {
                    setError(e instanceof Error ? e.message : "Revert failed.");
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                Revert
              </Button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
