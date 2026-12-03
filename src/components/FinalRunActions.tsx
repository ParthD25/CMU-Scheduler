"use client";
// A FINAL run is read-only. The default way to change it is a new draft copied from it (the FINAL stays until the
// draft is marked final in its place); Undo final (admin) is the other way. Used on Exports and Review.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { managesWorkspace } from "@/lib/advisor-publish";
import * as api from "@/lib/api";
import { errorText, when } from "@/lib/files";
import type { Run } from "@/lib/types";
import { useApp } from "./AppProvider";
import { useConfirm } from "./ConfirmDialog";
import { Button, Notice } from "./ui";

export function FinalRunActions({ run, onChanged }: { run: Run; onChanged?: () => void }) {
  const { term, role, workspaces, setRun, refreshTerms, canEdit } = useApp();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();
  if (!term || run.status !== "final") return null;
  // round 10 review: Undo final hides the term from its advisors, so it takes an admin who manages the workspace (as the server asks)
  const canUndo = managesWorkspace(role, workspaces, term.workspaceId);

  const newDraft = async () => {
    const ok = await confirm({
      title: `Start a new draft from Run #${run.number}?`,
      body: `Run #${run.number} stays FINAL (its files and message keep the FINAL label) until the new draft is marked final in its place.`,
      confirmLabel: "Start the draft",
    });
    if (!ok) return;
    setBusy("draft");
    setError(null);
    try {
      // 2026-11-20: a draft whose rows would put a room past its seats now (the room was lowered since, or the term's
      // working run holds fewer there) is a question with a button, from the server's own "over_room" answer
      const created = await api.withConfirms(
        (confirms) => api.restoreRun(term.id, run.id, { baseRunId: term.headRunId, reason: `New draft from FINAL Run #${run.number}`, ...confirms }),
        (code, message) => confirm({ title: api.CONFIRM_TITLE[code], body: message, confirmLabel: "Start the draft anyway", danger: true }),
      );
      if (!created) return; // the person said no: nothing was saved
      await refreshTerms();
      setRun(created.run.id, created.version.id);
      onChanged?.();
      router.push("/review");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const undoFinal = async () => {
    const ok = await confirm({
      title: `Take Run #${run.number} back from final?`,
      body: "It becomes a draft again and its files lose the FINAL label.",
      confirmLabel: "Undo final",
      danger: true,
    });
    if (!ok) return;
    setBusy("undo");
    setError(null);
    try {
      await api.patchRun(term.id, run.id, { status: "draft" });
      await refreshTerms();
      onChanged?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Notice tone="info" title={`Run #${run.number} is FINAL`}>
      <p className="small">
        Marked by {run.finalizedBy ?? "—"} · {when(run.finalizedAt)}. It can be read and exported but not changed. To make a
        change, start a new draft from it: Run #{run.number} stays FINAL until the draft is marked final in its place.
      </p>
      {error && <p className="small" style={{ color: "var(--danger)" }}>{error}</p>}
      <div className="cluster" style={{ marginTop: 8 }}>
        {canEdit && (
          <Button variant="primary" size="sm" disabled={!!busy || term.status === "archived"} onClick={() => void newDraft()}>
            {busy === "draft" ? "Creating the draft…" : `Start a new draft from Run #${run.number}`}
          </Button>
        )}
        {canUndo && canEdit && (
          <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => void undoFinal()}>
            {busy === "undo" ? "Undoing…" : "Undo final (admin)"}
          </Button>
        )}
      </div>
      {dialog}
    </Notice>
  );
}
