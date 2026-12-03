"use client";
// Add a file by hand (editors): the Files page's "Add a file" panel and History's Documents panel, fixed to one term.
// The file is stored verbatim under Files (source "manual", the term on screen when there is one); the year and
// program are guessed from the filename and the term, and confirmed in the form before "File it".
import { Upload } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import s from "./AddFileForm.module.css";
import { useApp } from "./AppProvider";
import { Button, cx, Field, Notice } from "./ui";
import * as api from "@/lib/api";
import { ALL_PROGRAMS, ARCHIVE_ACCEPT, ARCHIVE_MAX_BYTES, suggestArchiveFolder } from "@/lib/archive-naming";
import { errorText, readBase64 } from "@/lib/files";
import type { ArchiveFile, TermWithHead } from "@/lib/types";

export function AddFileForm({
  term,
  programs,
  onFiled,
  compact = false,
}: {
  /** the term the file belongs to (its id is stored on the document); null before any term exists */
  term: TermWithHead | null;
  /** the folder choices: All programs, Shared inputs and the programs on file */
  programs: string[];
  onFiled: (f: ArchiveFile) => void;
  /** fixed to the term: its year, no Year field, one line (History › Documents) */
  compact?: boolean;
}) {
  const [year, setYear] = useState(() => term?.year ?? new Date().getFullYear());
  const [program, setProgram] = useState(ALL_PROGRAMS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // a file of no term names the workspace on screen (the server refuses to guess for someone in two or more)
  const { currentWorkspaceId } = useApp();
  const fixedYear = compact && term ? term.year : null;

  const suggest = (file: File) =>
    suggestArchiveFolder({
      filename: file.name,
      termYear: term?.year,
      termName: term?.name,
      programs: term?.programs.map((p) => p.name) ?? [],
    });

  async function upload(e: FormEvent) {
    e.preventDefault();
    const file = inputRef.current?.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const useYear = fixedYear ?? year;
      const useProgram = program;
      const data = await readBase64(file);
      const { file: saved } = await api.uploadFile({
        year: useYear,
        program: useProgram,
        filename: file.name,
        contentType: file.type,
        data,
        source: "manual",
        termId: term?.id,
        workspaceId: term ? undefined : (currentWorkspaceId ?? undefined),
      });
      if (!saved) throw new Error("The file was not stored. Try again.");
      onFiled(saved);
      setNote(`Filed ${saved.filename} under ${useYear} / ${useProgram}.`);
      if (inputRef.current) inputRef.current.value = "";
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={cx(s.add, compact && s.compact)} onSubmit={upload} aria-label="Upload a file">
      <Field
        label="File"
        hint={compact ? `${ARCHIVE_ACCEPT.join(", ")} · ${ARCHIVE_MAX_BYTES / (1024 * 1024)} MB max · filed under ${term?.year ?? year}` : `${ARCHIVE_ACCEPT.join(", ")} · ${ARCHIVE_MAX_BYTES / (1024 * 1024)} MB max.`}
      >
        <input
          ref={inputRef}
          type="file"
          accept={ARCHIVE_ACCEPT.join(",")}
          required
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const guess = suggest(file);
            if (guess.year && fixedYear === null) setYear(guess.year);
            if (guess.program) setProgram(guess.program);
            setNote(
              fixedYear === null
                ? "Suggested year and program from the filename. Confirm them, then press File it."
                : "Suggested a program from the filename. Confirm it, then press File it.",
            );
          }}
        />
      </Field>
      {fixedYear === null && (
        <Field label="Year">
          <input type="number" min={2000} max={2100} value={year} disabled={busy} onChange={(e) => setYear(Number(e.target.value))} />
        </Field>
      )}
      <Field label="Program">
        <select value={program} disabled={busy} onChange={(e) => setProgram(e.target.value)}>
          {programs.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      </Field>
      <Button type="submit" variant="primary" icon={Upload} disabled={busy}>
        {busy ? "Filing…" : "File it"}
      </Button>
      <div aria-live="polite" className={cx("stack-sm", s.notes)}>
        {error && <Notice tone="bad">{error}</Notice>}
        {note && <Notice tone="ok">{note}</Notice>}
      </div>
    </form>
  );
}
