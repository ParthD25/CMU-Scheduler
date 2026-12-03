"use client";
// Shared "Start a new term" form (Dashboard dialog + History).
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useApp } from "@/components/AppProvider";
import { Button, Field, Notice } from "@/components/ui";
import * as api from "@/lib/api";
import { errorText } from "@/lib/files";
import { copySourceFor, defaultNewTermWorkspace, SEASONS } from "@/lib/new-term";
import { suggestNewTerm } from "@/lib/term-calendar";
import { DATA_MODE_CHOICES, type DataMode, type Season } from "@/lib/types";

export function NewTermForm({
  past,
  onDone,
  onCreated,
}: {
  past?: boolean;
  onDone: () => void;
  onCreated?: (termId: string) => void;
}) {
  const { terms, refreshTerms, workspaces, currentWorkspaceId } = useApp();
  // round 9 (QA D7): the next term from today's date (Oct 2026 → Spring 2027), not always the upcoming Fall, whose
  // files tripped Upload's wrong-term warning; a past year stays Fall of the year before the oldest on file
  const [suggested] = useState(() => suggestNewTerm(new Date(), past, terms.map((t) => t.year)));
  const [season, setSeason] = useState<Season>(suggested.season);
  const [year, setYear] = useState(suggested.year);
  const [name, setName] = useState("");
  // What the term holds. Real is the default; a rehearsal with copies of school files is a test term, so every page
  // and file says so instead of claiming real data. Fixed once created (the server refuses a change).
  const [dataMode, setDataMode] = useState<DataMode>("real");
  // Where programs and settings come from: nothing chosen yet (undefined) means the newest non-test term before it
  // (round 9, QA D6: never a test term by default); "" is the explicit "Nothing: start empty" option (round 8, QA U12:
  // the form once started at "", so a new term showed "Nothing").
  const [copyFrom, setCopyFrom] = useState<string | undefined>(undefined);
  // round 10 review: with more than one workspace (the platform operator has every one and owns none) the term's is
  // chosen here and sent; the copy choices are that workspace's terms, the only ones the server copies from
  const [workspaceChoice, setWorkspaceChoice] = useState<string | undefined>(undefined);
  const pickWorkspace = workspaces.length > 1;
  const workspaceId = workspaceChoice ?? defaultNewTermWorkspace(terms, { season, year }, currentWorkspaceId ?? workspaces[0]?.id ?? "");
  const copyChoices = pickWorkspace ? terms.filter((t) => t.workspaceId === workspaceId) : terms;
  // round 10 (K3): the section maxes set on the Rooms page are copied only when ticked (section letters change between
  // terms); unit targets and the term's To/CC for the message to paste always come with the other settings
  const [copySectionMax, setCopySectionMax] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const source = copySourceFor(copyFrom, copyChoices, { season, year });
  const [createdId, setCreatedId] = useState<string | null>(null);
  useEffect(() => {
    if (!createdId || !terms.some((t) => t.id === createdId)) return;
    onCreated?.(createdId);
    onDone();
  }, [createdId, terms, onCreated, onDone]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        const { term } = await api.createTerm({
          season,
          year,
          name: name.trim() || undefined,
          dataMode,
          copyFromTermId: source || undefined,
          ...(source && copySectionMax ? { copySectionMax: true } : {}),
          ...(pickWorkspace ? { workspaceId } : {}),
          ...(past ? { past: true } : {}),
        });
        await refreshTerms();
        if (onCreated) {
          setCreatedId(term.id);
          return;
        }
        onDone();
      } catch (err) {
        setError(errorText(err));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <form className="stack-sm" onSubmit={submit}>
      {error && <Notice tone="bad">{error}</Notice>}
      {!past && (
        <p className="small">
          Create the term, then on Upload drop the four school workbooks and press Build schedule.
        </p>
      )}
      {past && (
        <p className="small">
          A past year is stored as its own term: upload that year&apos;s four school workbooks, press Convert only, then Store
          this year&apos;s schedule. The schedule in the Master sheet&apos;s Students tab becomes a final, read-only run
          next to the current year. Andrew IDs and names stay as uploaded.
        </p>
      )}
      <div className="cluster" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <Field label="Season">
          <select value={season} onChange={(e) => setSeason(e.target.value as Season)}>
            {SEASONS.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </Field>
        <Field label="Year">
          <input
            type="number"
            min={2000}
            max={2100}
            required
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
          />
        </Field>
      </div>
      <Field label="Name" hint="Optional. Defaults to season and year.">
        <input
          value={name}
          maxLength={40}
          placeholder={`${season} ${year}`}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field
        label="Data mode"
        hint={`${DATA_MODE_CHOICES.find((c) => c.value === dataMode)?.detail ?? ""} This can't be changed later.`}
      >
        <select value={dataMode} onChange={(e) => setDataMode(e.target.value as DataMode)}>
          {DATA_MODE_CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </Field>
      {pickWorkspace && (
        <Field label="Workspace">
          <select
            value={workspaceId}
            onChange={(e) => {
              setWorkspaceChoice(e.target.value);
              setCopyFrom(undefined); // another workspace's term is no copy choice
            }}
          >
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field
        label="Copy programs and settings from"
        hint={
          'Programs, unit targets, advisor addresses, the To/CC per program for the message to paste, settings defaults, saved column mappings, and the course choices (A or B) with the picks made in that term as overrides. Personal exemption answers stay with the term where you saved them. Copied To/CC are shown on Export before you paste the message.'
        }
      >
        <select value={source} onChange={(e) => setCopyFrom(e.target.value)}>
          <option value="">Nothing: start empty</option>
          {copyChoices.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
              {t.dataMode === "test" ? " (test term)" : ""}
            </option>
          ))}
        </select>
      </Field>
      {source && (
        <label className="small" style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
          <input type="checkbox" checked={copySectionMax} onChange={(e) => setCopySectionMax(e.target.checked)} />
          <span>
            Also copy the section maxes set on the Rooms page
            <span className="tiny muted" style={{ display: "block" }}>
              Section letters can change between terms: tick this only when the new term keeps the same sections.
            </span>
          </span>
        </label>
      )}
      <div className="cluster">
        <Button className="push" onClick={onDone} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={busy}>
          {/* #122: the button creates the term and opens Upload; the files are uploaded there, not by this button */}
          {busy ? "Creating…" : past ? "Add past year and open Upload" : "Create term and open Upload"}
        </Button>
      </div>
    </form>
  );
}

export function NewTermDialog({
  open,
  title,
  past,
  onClose,
  onCreated,
}: {
  open: boolean;
  title?: string;
  past?: boolean;
  onClose: () => void;
  onCreated?: (termId: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (open && d && !d.open) d.showModal();
    if (!open && d?.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby="new-term-title"
      style={{
        width: "min(480px, calc(100vw - 32px))",
        margin: "auto",
        padding: 0,
        border: "1px solid var(--rule)",
        borderTop: "2px solid var(--ink)",
        borderRadius: "var(--radius)",
        background: "var(--paper-3)",
        color: "var(--ink)",
      }}
    >
      <header style={{ padding: "14px 20px 10px", borderBottom: "1px solid var(--rule)" }}>
        <h2 id="new-term-title" className="panel-title">
          {title ?? (past ? "Add a past year" : "Start a new term")}
        </h2>
      </header>
      <div style={{ padding: "16px 20px 18px" }}>
        <NewTermForm past={past} onDone={onClose} onCreated={onCreated} />
      </div>
    </dialog>
  );
}

