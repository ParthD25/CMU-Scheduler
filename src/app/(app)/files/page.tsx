"use client";
import { IfCanDownload, IfCanEdit } from "@/components/Allowed";
import { Download } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AddFileForm } from "@/components/AddFileForm";
import { useApp } from "@/components/AppProvider";
import { ArchiveFilingNotice } from "@/components/ArchiveFilingNotice";
import { FileList, FileRow, useDeleteFile, useFileDownload } from "@/components/FileRows";
import { PageHeader } from "@/components/PageHeader";
import { Button, cx, Notice, Panel } from "@/components/ui";
import * as api from "@/lib/api";
import { outOfDateCopy } from "@/lib/advisor-publish";
import { ARCHIVE_PRIVACY_LINE } from "@/lib/archive-privacy";
import {
  ALL_PROGRAMS,
  ARCHIVE_MAX_BYTES,
  DELETED_TERMS,
  NO_TERM_FILTER,
  SHARED_INPUTS,
  finalRunIdOf,
  isDeletedTermsFolder,
  markLatest,
  matchesTermFilter,
} from "@/lib/archive-naming";
import { errorText } from "@/lib/files";
import type { ArchiveFile } from "@/lib/types";
import s from "./page.module.css";

const n = (x: number) => x.toLocaleString();

export default function FilesPage() {
  const { term, terms, operator, currentWorkspaceId } = useApp();
  // round 10 review: the operator owns no workspace, so it names the open term's (the server refuses it none)
  const named = operator ? (currentWorkspaceId ?? undefined) : undefined;
  const [files, setFiles] = useState<ArchiveFile[] | null>(null);
  // the workspace the list above is of: a file filed into another (the open term's) is not shown until it is listed
  const [listedWorkspaceId, setListedWorkspaceId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // "" = every term, NO_TERM_FILTER = rows filed with no term, else one term's id
  const [termFilter, setTermFilter] = useState("");
  const { downloading, download, downloadFile } = useFileDownload(setError);
  const { remove, dialog: deleteDialog } = useDeleteFile({
    onDeleted: (f) => {
      setFiles((cur) => (cur ?? []).filter((x) => x.id !== f.id));
      setError(null);
      setNote(`Deleted ${f.filename}.`);
    },
    onError: setError,
  });

  const programs = useMemo(() => {
    const fromTerms = terms.flatMap((t) => t.programs.map((p) => p.name));
    return [...new Set([ALL_PROGRAMS, SHARED_INPUTS, ...fromTerms])].sort((a, b) => a.localeCompare(b));
  }, [terms]);

  useEffect(() => {
    let live = true;
    api.listFiles({ workspaceId: named }).then(
      (r) => {
        if (!live) return;
        setFiles(r.files);
        setListedWorkspaceId(r.workspaceId ?? null);
      },
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [named]);

  // Files of a run that is marked final carry a FINAL label; undoing final (admin) removes it.
  const finalRuns = useMemo(() => {
    const out = new Set<string>();
    for (const t of terms) {
      const id = finalRunIdOf(t);
      if (id) out.add(`${t.id}/${id}`);
    }
    return out;
  }, [terms]);
  const isFinal = (f: ArchiveFile) => !!f.runId && finalRuns.has(`${f.termId}/${f.runId}`);
  // round 10 (A9): a FINAL copy made before an approved request changed the FINAL run (the head run, on a final term)
  const finalHeads = useMemo(() => {
    const out = new Map<string, { id: string; headVersionId: string }>();
    for (const t of terms) if (t.headRun && finalRunIdOf(t) === t.headRun.id) out.set(t.id, { id: t.headRun.id, headVersionId: t.headRun.headVersionId });
    return out;
  }, [terms]);
  const isOutOfDate = (f: ArchiveFile) => isFinal(f) && outOfDateCopy(f, finalHeads.get(f.termId) ?? null);
  const termNames = useMemo(() => new Map(terms.map((t) => [t.id, t.name])), [terms]);
  // with every term shown, each row names its term; a term picked above says it once in the select
  const termChip = (f: ArchiveFile) => (termFilter ? null : (termNames.get(f.termId) ?? null));

  const allLive = useMemo(() => (files ?? []).filter((f) => !isDeletedTermsFolder(f.program, f.termStatus)), [files]);
  const hasNoTermRows = useMemo(() => allLive.some((f) => !f.termId), [allLive]);
  const liveFiles = useMemo(() => allLive.filter((f) => matchesTermFilter(f, termFilter)), [allLive, termFilter]);
  const latest = useMemo(() => markLatest(liveFiles), [liveFiles]);
  const deletedFiles = useMemo(
    () => (files ?? []).filter((f) => isDeletedTermsFolder(f.program, f.termStatus) && matchesTermFilter(f, termFilter)),
    [files, termFilter],
  );
  const years = useMemo(() => {
    const ys = new Set(liveFiles.map((f) => f.year));
    if (term?.year && !termFilter) ys.add(term.year);
    return [...ys].sort((a, b) => b - a);
  }, [liveFiles, term, termFilter]);

  const byYear = useMemo(() => {
    const map = new Map<number, Map<string, ArchiveFile[]>>();
    for (const f of liveFiles) {
      const y = map.get(f.year) ?? new Map();
      y.set(f.program, [...(y.get(f.program) ?? []), f]);
      map.set(f.year, y);
    }
    return map;
  }, [liveFiles]);

  const filterName =
    termFilter === NO_TERM_FILTER ? "no term" : termFilter ? (termNames.get(termFilter) ?? "this term") : null;

  return (
    <>
      <PageHeader title="Files" eyebrow="Records · year then program">
        Everything the app has built and everything you uploaded, filed by year and program, ready to download again.
      </PageHeader>
      <Notice title="Automatic filing">
        Every Build and Export is saved here under the term year and program. School workbooks, including the
        original Master sheet, go under Year then Program — or Shared inputs when they cover more than one
        program. You do not need to pick a folder for those. {ARCHIVE_PRIVACY_LINE}
      </Notice>
      <ArchiveFilingNotice detailed />
      <p className="small muted">
        Excel, CSV or PDF · up to {ARCHIVE_MAX_BYTES / (1024 * 1024)} MB. Past runs stay visible by year.
      </p>
      <div aria-live="polite" className="stack-sm">
        {error && <Notice tone="bad">{error}</Notice>}
        {note && <Notice tone="ok">{note}</Notice>}
      </div>

      <IfCanEdit>
        <Panel title="Add a file" accent>
          <AddFileForm
            term={term}
            programs={programs}
            onFiled={(saved) => {
              if (!listedWorkspaceId || saved.workspaceId === listedWorkspaceId) setFiles((cur) => [saved, ...(cur ?? [])]);
              else setNote(`Filed ${saved.filename} under ${term?.name ?? "the open term"}, in that term's workspace.`);
              setError(null);
            }}
          />
        </Panel>
      </IfCanEdit>

      <div className={cx("cluster", s.filters)}>
        <label className="small" htmlFor="term-filter">
          Term
        </label>
        <select
          id="term-filter"
          className={cx("input", s.select)}
          value={termFilter}
          onChange={(e) => setTermFilter(e.target.value)}
        >
          <option value="">All terms</option>
          {terms.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
          {hasNoTermRows && <option value={NO_TERM_FILTER}>No term</option>}
        </select>
        <IfCanDownload>
          <Button
            size="sm"
            variant="secondary"
            icon={Download}
            className="push"
            disabled={!!downloading}
            onClick={() => void download(api.filesZipUrl(undefined, undefined, named), "all", "all-files.zip")}
          >
            {downloading === "all" ? "Downloading…" : "Download everything"}
          </Button>
        </IfCanDownload>
      </div>

      {!files && <p className="small muted">Loading files…</p>}
      {files && !files.length && <Notice tone="info">No files yet. They appear here after a Build or Export.</Notice>}
      {files && files.length > 0 && filterName && !liveFiles.length && !deletedFiles.length && (
        <Notice tone="info">No files for {filterName} yet.</Notice>
      )}

      {deletedFiles.length > 0 && (
        <Panel title={DELETED_TERMS} actions={<span className="small muted">{deletedFiles.length} file{deletedFiles.length === 1 ? "" : "s"} from deleted terms</span>}>
          <FileList>
            {deletedFiles
              .slice()
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
              .map((f) => (
                <FileRow
                  key={f.id}
                  file={f}
                  latest={false}
                  final={isFinal(f)}
                  outOfDate={isOutOfDate(f)}
                  downloading={downloading === f.id}
                  disabled={!!downloading}
                  onDownload={() => void downloadFile(f)}
                  onDelete={() => void remove(f)}
                />
              ))}
          </FileList>
        </Panel>
      )}

      {years.map((y) => {
        const folders = byYear.get(y);
        if (!folders) return null;
        const programsInYear = [...folders.keys()].sort((a, b) => a.localeCompare(b));
        return (
          <Panel key={y} title={String(y)} actions={
            <IfCanDownload>
              <Button
                size="sm"
                variant="ghost"
                disabled={!!downloading}
                onClick={() => void download(api.filesZipUrl(y, undefined, named), `year-${y}`, `${y}.zip`)}
              >
                {downloading === `year-${y}` ? "Downloading…" : "Download year"}
              </Button>
            </IfCanDownload>
          }>
            {programsInYear.map((prog) => {
              const rows = (folders.get(prog) ?? []).slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
              const older = rows.filter((r) => !latest.has(r.id));
              return (
                <details key={prog} className={s.folder} open>
                  <summary>
                    <strong>{prog}</strong>
                    <span className="small muted">
                      {n(rows.length)} file{rows.length === 1 ? "" : "s"}
                    </span>
                    <IfCanDownload>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={!!downloading}
                        onClick={(e) => {
                          e.preventDefault();
                          void download(api.filesZipUrl(y, prog, named), `folder-${y}-${prog}`, `${y}-${prog}.zip`);
                        }}
                      >
                        {downloading === `folder-${y}-${prog}` ? "Downloading…" : "Download folder"}
                      </Button>
                    </IfCanDownload>
                  </summary>
                  <FileList>
                    {rows.filter((r) => latest.has(r.id) || older.length < 2).map((f) => (
                      <FileRow
                        key={f.id}
                        file={f}
                        latest={latest.has(f.id)}
                        final={isFinal(f)}
                        outOfDate={isOutOfDate(f)}
                        termName={termChip(f)}
                        downloading={downloading === f.id}
                        disabled={!!downloading}
                        onDownload={() => void downloadFile(f)}
                        onDelete={() => void remove(f)}
                      />
                    ))}
                  </FileList>
                  {older.length > 1 && (
                    <details className={s.older}>
                      <summary className="small muted">{older.length} earlier run{older.length === 1 ? "" : "s"}</summary>
                      <FileList>
                        {older.map((f) => (
                          <FileRow
                            key={f.id}
                            file={f}
                            latest={false}
                            final={isFinal(f)}
                            outOfDate={isOutOfDate(f)}
                            termName={termChip(f)}
                            downloading={downloading === f.id}
                            disabled={!!downloading}
                            onDownload={() => void downloadFile(f)}
                            onDelete={() => void remove(f)}
                          />
                        ))}
                      </FileList>
                    </details>
                  )}
                </details>
              );
            })}
          </Panel>
        );
      })}

      {deleteDialog}
    </>
  );
}
