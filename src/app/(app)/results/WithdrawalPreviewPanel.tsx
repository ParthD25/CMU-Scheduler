"use client";

import { useEffect, useRef, useState } from "react";
import { primeRunData, useApp } from "@/components/AppProvider";
import { useConfirm } from "@/components/ConfirmDialog";
import { Button, Field, Notice } from "@/components/ui";
import { applyWithdrawals, engine } from "@/lib/api";
import { archiveRunInBackground } from "@/lib/auto-archive";
import { originalIdOf } from "@/lib/original-ids";
import { readTermSecret } from "@/lib/term-secret";
import type { Dataset, WithdrawalPreview } from "@/lib/types";
import { pseudonymizer } from "../upload/csv";
import { errorText, type Loaded } from "./shared";

const MAX_IDS = 200;

export function WithdrawalPreviewPanel({ term, run, version, dataset }: Omit<Loaded, "report">) {
  const { user, refreshTerms, setRun } = useApp();
  const confirmation = useConfirm();
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{ dataset: Dataset; latestDatasetId: string | null; result: WithdrawalPreview; rebalanced: boolean } | null>(null);
  const request = useRef<AbortController | null>(null);
  const panel = useRef<HTMLDetailsElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const reveal = () => {
      if (window.location.hash === "#withdrawals" && panel.current) panel.current.open = true;
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => {
      mounted.current = false;
      request.current?.abort();
      window.removeEventListener("hashchange", reveal);
    };
  }, []);

  async function showPreview(rebalance: boolean) {
    const values = [...new Set(input.trim().toLowerCase().split(/[\s,;]+/).filter(Boolean))];
    setPreview(null);
    if (!values.length || values.length > MAX_IDS || values.some((id) => id.length > 128)) {
      setError(`Enter 1 to ${MAX_IDS} student IDs of up to 128 characters each.`);
      return;
    }

    const active = new AbortController();
    request.current?.abort();
    request.current = active;
    setError("");
    setBusy(true);
    try {
      const exact = new Map(dataset.students.map(({ andrewId }) => [andrewId.toLowerCase(), andrewId]));
      const secret = term.dataMode === "anonymized" ? readTermSecret(term.id) : "";
      const hash = secret ? await pseudonymizer(secret) : null;
      const resolved = await Promise.all(values.map(async (id) => {
        const direct = exact.get(id);
        const pseudonym = hash ? exact.get(await hash(id)) : undefined;
        if (direct && pseudonym && direct !== pseudonym) {
          throw new Error(`${id} matches two students. Use a different identifier for the intended student.`);
        }
        return { input: id, stored: direct ?? pseudonym };
      }));
      const withdrawals = [...new Set(resolved.flatMap(({ stored }) => stored === undefined ? [] : [stored]))];
      if (!withdrawals.length) throw new Error(term.dataMode === "anonymized"
        ? "No IDs matched. Use the student IDs shown in the draft or unlock the term secret."
        : "No IDs matched. Check the list against the draft roster.");
      const result = await engine("check", {
        mode: "withdrawals", dataset, assignments: version.assignments, unplaced: version.unplaced,
        settings: run.settings, programs: run.programs, withdrawals, rebalance,
      }, { signal: active.signal, reportTermId: term.id, accountUid: user.uid });
      if (!("matched" in result)) throw new Error("The engine didn't return a withdrawal preview. Try again.");
      const absent = new Set(result.unmatched);
      const unmatched = resolved.filter(({ stored }) => stored === undefined || absent.has(stored)).map(({ input }) => input);
      if (!active.signal.aborted) setPreview({ dataset, latestDatasetId: term.latestDatasetId, result: { ...result, unmatched }, rebalanced: rebalance });
    } catch (e) {
      if (!active.signal.aborted) setError(errorText(e));
    } finally {
      if (request.current === active && !active.signal.aborted) setBusy(false);
    }
  }

  const shown = preview?.dataset === dataset && preview.latestDatasetId === term.latestDatasetId ? preview : null;
  const result = shown?.result;
  async function save(includeMoves: boolean) {
    if (!shown?.result.matched.length) return;
    const { result, latestDatasetId } = shown;
    const moves = includeMoves ? result.moves : [];
    if (!await confirmation.confirm({
      title: "Save student withdrawals?",
      body: `The new draft will withdraw ${result.matched.length} students and apply ${moves.length} section moves. The previous draft stays in History.`,
      confirmLabel: "Save new draft",
    }) || !mounted.current) return;
    setBusy(true);
    setError("");
    try {
      const saved = await applyWithdrawals(term.id, {
        runId: run.id, versionId: version.id, latestDatasetId, withdrawals: result.matched, moves,
      }, { accountUid: user.uid });
      if (!mounted.current) return;
      primeRunData(`${term.id}/${saved.run.id}/${saved.version.id}`, {
        run: saved.run, version: { ...saved.version, assignments: saved.assignments, unplaced: saved.unplaced }, dataset: saved.dataset,
      });
      await refreshTerms();
      if (!mounted.current) return;
      setRun(saved.run.id, saved.version.id);
      archiveRunInBackground({
        term, dataset: saved.dataset, datasetId: saved.run.datasetId, runId: saved.run.id,
        versionId: saved.version.id, assignments: saved.assignments, unplaced: saved.unplaced,
        settings: saved.run.settings, programs: saved.run.programs,
        runMeta: { term: term.name, number: saved.run.number, version: saved.version.number, status: saved.run.status,
          practice: saved.run.practice, dataMode: term.dataMode },
      });
    } catch (e) {
      if (mounted.current) setError(errorText(e));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <details ref={panel} id="withdrawals" className="panel-body">
      <summary>Preview student withdrawals</summary>
      <form className="stack" onSubmit={(event) => { event.preventDefault(); void showPreview(false); }}>
        <p className="small muted">Paste student IDs to see how withdrawals would affect this draft. A preview saves nothing.</p>
        <Field label="Student IDs" hint="Separate IDs with commas, spaces, or new lines.">
          <textarea maxLength={26_000} rows={3} value={input} disabled={busy} onChange={(event) => {
            setInput(event.target.value);
            setPreview(null);
            setError("");
          }} />
        </Field>
        <div className="cluster">
          <Button type="submit" variant="secondary" disabled={busy || !input.trim()}>Preview removals</Button>
          <Button type="button" variant="secondary" disabled={busy || !input.trim()} onClick={() => void showPreview(true)}>Preview with rebalancing</Button>
          {busy && <span role="status">Working…</span>}
        </div>
      </form>
      {error && <Notice tone="bad">{error}</Notice>}
      {result && (
        <div className="stack" aria-live="polite">
          <p>{result.matched.length} matched · {result.removedAssignments} placements removed · {result.removedRequests} open requests removed</p>
          {result.unmatched.length > 0 && <Notice tone="warn" title="IDs outside this draft"><p>{result.unmatched.join(", ")}</p></Notice>}
          {shown.rebalanced && <p>{result.moves.length
            ? `${result.moves.length} proposed section ${result.moves.length === 1 ? "move" : "moves"}`
            : "No eligible balancing moves found."}</p>}
          {result.stoppedEarly && <Notice tone="warn">The preview reached its time limit. These are the moves found so far.</Notice>}
          {result.matched.length > 0 && (
            <details>
              <summary>Matched student IDs</summary>
              <p>{result.matched.map((id) => originalIdOf(term.id, id) ?? id).join(", ")}</p>
            </details>
          )}
          <p>Room overages · {result.roomsOver[0]} before · {result.roomsOver[1]} after removals{shown.rebalanced && ` · ${result.roomsOver[2]} after rebalancing`}</p>
          {result.sections.length > 0 && (
            <table aria-label="Section enrollment preview">
              <thead><tr><th scope="col">Section</th><th scope="col">Before</th><th scope="col">After removals</th>{shown.rebalanced && <th scope="col">After rebalancing</th>}</tr></thead>
              <tbody>{result.sections.map((section) => (
                <tr key={section.key}><th scope="row">{section.key}</th><td>{section.before}</td><td>{section.afterRemoval}</td>{shown.rebalanced && <td>{section.afterRebalance}</td>}</tr>
              ))}</tbody>
            </table>
          )}
          {result.moves.length > 0 && (
            <ul>{result.moves.map((move) => (
              <li key={`${move.andrewId}/${move.course}`}>{originalIdOf(term.id, move.andrewId) ?? move.andrewId} · {move.from} → {move.to}</li>
            ))}</ul>
          )}
          {result.matched.length > 0 && (
            <div className="cluster">
              <Button type="button" variant="secondary" disabled={busy} onClick={() => void save(false)}>Apply withdrawals only</Button>
              {result.moves.length > 0 && !result.stoppedEarly && (
                <Button type="button" disabled={busy} onClick={() => void save(true)}>Apply withdrawals and moves</Button>
              )}
            </div>
          )}
        </div>
      )}
      {confirmation.dialog}
    </details>
  );
}
