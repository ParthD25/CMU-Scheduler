"use client";
// Settings › Advisor addresses (moved out of the Settings page in round 9): one row per program, the advisors (To) and
// program directors (CC) Export's ready-to-paste message starts from, saved once for the whole workspace (text fields:
// the app sends no email). Round 9 (C5): each row saves as you type (1.2 s after the last change; only the rows that
// changed, and a row only while every address in it is well-formed), through PATCH /api/settings/program-recipients
// {programRecipientsPatch}, merged on the server.
// Round 9 wave 2 (QA U18): the To and CC boxes share each row in two wide columns, so an address and the placeholder
// fit, and wrap to one column on a narrow screen.
import { useEffect, useRef, useState } from "react";
import { useApp } from "@/components/AppProvider";
import { SaveStatus } from "@/components/SaveStatus";
import { Field, Notice } from "@/components/ui";
import * as api from "@/lib/api";
import { parseRecipients, type ProgramRecipients } from "@/lib/program-message";
import { errorText } from "@/lib/files";
import { changedPrograms, recipientsValue } from "@/lib/term-autosave";
import type { TermWithHead } from "@/lib/types";
import { useAutosave } from "@/lib/useAutosave";
import s from "./page.module.css";

export function AdvisorEmailsForm({ term, canEdit }: { term: TermWithHead; canEdit: boolean }) {
  const [saved, setSaved] = useState<Record<string, ProgramRecipients> | null>(null);
  const [edits, setEdits] = useState<Record<string, ProgramRecipients>>({});
  const [error, setError] = useState<string | null>(null);
  // what the server holds: each save sends only the rows that differ from it
  const held = useRef<Record<string, ProgramRecipients>>({});
  // round 10 review: the operator owns no workspace, so it names this term's (the server refuses it none)
  const { operator } = useApp();
  const workspaceId = operator ? term.workspaceId : undefined;
  useEffect(() => {
    let live = true;
    api.getProgramRecipients(workspaceId).then(
      (r) => {
        if (!live) return;
        held.current = r.programRecipients ?? {};
        setSaved(r.programRecipients ?? {});
      },
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [workspaceId]);
  // every program of this term plus any program remembered earlier (another term's programs stay editable)
  const names = [...new Set([...term.programs.map((p) => p.name), ...Object.keys(saved ?? {})])].sort((a, b) => a.localeCompare(b));
  const valueOf = (name: string): ProgramRecipients => {
    const files = term.programs.find((p) => p.name === name);
    // a per-term override saved by an earlier version still wins for this term; shown here so it is not a surprise
    const legacy = term.advisorEmails?.[name] ?? "";
    return edits[name] ?? saved?.[name] ?? { to: legacy || files?.advisorEmails || "", cc: files?.directorEmails || "" };
  };
  const status = useAutosave(
    recipientsValue(edits, new Set(Object.keys(edits))),
    async (v, opts) => {
      const patch = changedPrograms(v, held.current);
      if (!Object.keys(patch).length) return;
      const r = await api.patchProgramRecipients({ programRecipientsPatch: patch, workspaceId }, opts);
      held.current = r.programRecipients ?? {};
    },
    { key: term.id, enabled: canEdit && saved !== null },
  );
  const edit = (name: string, next: ProgramRecipients) => setEdits((prev) => ({ ...prev, [name]: next }));
  const badOf = (text: string) => parseRecipients(text).bad;

  return (
    <div className={`${s.form} ${s.wideRows}`}>
      {names.map((name) => {
        const row = valueOf(name);
        const badTo = badOf(row.to);
        const badCc = badOf(row.cc);
        return (
          <div key={name} className={s.recipientRow}>
            <Field label={`${name} · To (advisors)`} error={badTo.length ? `Not an email address: ${badTo.join(", ")}` : null}>
              <input
                type="text"
                value={row.to}
                onChange={(e) => edit(name, { ...row, to: e.target.value })}
                placeholder="advisor@andrew.cmu.edu, second.advisor@andrew.cmu.edu"
                disabled={!canEdit || saved === null}
              />
            </Field>
            <Field label={`${name} · CC (program directors)`} error={badCc.length ? `Not an email address: ${badCc.join(", ")}` : null}>
              <input
                type="text"
                value={row.cc}
                onChange={(e) => edit(name, { ...row, cc: e.target.value })}
                placeholder="director@andrew.cmu.edu"
                disabled={!canEdit || saved === null}
              />
            </Field>
          </div>
        );
      })}
      {canEdit && (
        <>
          <p className="small muted">Saved for every term of this workspace as you type. Export › Program files to send uses them.</p>
          <SaveStatus status={status.status} onRetry={status.retry} />
        </>
      )}
      {error && <Notice tone="bad">{error}</Notice>}
    </div>
  );
}
