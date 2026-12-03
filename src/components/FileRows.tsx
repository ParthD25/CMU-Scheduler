"use client";
// One filed document as a row, and the two actions every list of them needs: the Files page (year > program folders)
// and History's Documents panel (one term) show the same rows. Download needs the signed-in token
// (api.downloadAuthenticated), so the name is a button, not a link; Delete asks first on the in-app confirm dialog.
// What an account may not do is not shown: no download button without download rights, no Delete for read-only staff.
import { Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useApp } from "./AppProvider";
import { useConfirm } from "./ConfirmDialog";
import s from "./FileRows.module.css";
import { Button, Chip } from "./ui";
import * as api from "@/lib/api";
import { FILE_OUT_OF_DATE } from "@/lib/advisor-publish";
import { fileSourceLabel } from "@/lib/archive-naming";
import { errorText, when } from "@/lib/files";
import type { ArchiveFile } from "@/lib/types";

/** The list the rows sit in. */
export function FileList({ children }: { children: ReactNode }) {
  return <ul className={s.list}>{children}</ul>;
}

export function FileRow({
  file,
  latest,
  final = false,
  outOfDate = false,
  showSource = false,
  termName,
  label,
  downloading,
  disabled,
  onDownload,
  onDelete,
}: {
  file: ArchiveFile;
  /** true = the newest of its kind in its folder ("Latest"), false = an older copy; leave out for a list that has no
   *  folders (one term's documents), where every row shows its date. */
  latest?: boolean;
  /** the file belongs to the run that is marked final */
  final?: boolean;
  /** round 10 (A9): a FINAL copy made before an approved advisor request changed the FINAL run */
  outOfDate?: boolean;
  /** say how the document came to be here: original · built · download · added */
  showSource?: boolean;
  /** the term the document belongs to, as a small chip (the Files page when every term is shown) */
  termName?: string | null;
  /** a friendly name to show instead of the file name, which then shows on hover (round 9, QA U16: History) */
  label?: string;
  downloading: boolean;
  disabled: boolean;
  onDownload: () => void;
  onDelete: () => void;
}) {
  const { canEdit, canDownload } = useApp();
  return (
    <li className={s.row}>
      {canDownload ? (
        <button type="button" className={s.name} onClick={onDownload} disabled={disabled} title={label ? file.filename : undefined}>
          <span className={label ? undefined : "mono"}>{downloading ? `Downloading ${label ?? file.filename}…` : (label ?? file.filename)}</span>
        </button>
      ) : (
        <span className={label ? s.name : `mono ${s.name}`} title={label ? file.filename : undefined}>
          {label ?? file.filename}
        </span>
      )}
      {final && <Chip tone="red">FINAL</Chip>}
      {outOfDate && <Chip tone="warn">{FILE_OUT_OF_DATE}</Chip>}
      {termName && <Chip tone="outline">{termName}</Chip>}
      {showSource && <span className={s.source}>{fileSourceLabel(file.source)}</span>}
      {latest === true && <span className={s.latest}>Latest</span>}
      {latest === false && <span className="small muted">older version · {when(file.createdAt)}</span>}
      {file.termStatus === "archived" && <span className="small muted">archived term</span>}
      {file.termStatus === "deleted" && <span className="small muted">deleted term</span>}
      {latest !== false && <span className="small muted">{when(file.createdAt)}</span>}
      <span className="small muted">{(file.size / 1024).toFixed(0)} KB</span>
      {canEdit && (
        <Button size="sm" variant="ghost" icon={Trash2} aria-label={`Delete ${file.filename}`} onClick={onDelete}>
          Delete
        </Button>
      )}
    </li>
  );
}

/** Downloads through the signed-in token, one at a time; `downloading` names the row (or zip) in flight. */
export function useFileDownload(onError: (text: string) => void) {
  const [downloading, setDownloading] = useState<string | null>(null);
  const download = async (path: string, key: string, fallback?: string) => {
    setDownloading(key);
    try {
      await api.downloadAuthenticated(path, fallback);
    } catch (err) {
      onError(errorText(err));
    } finally {
      setDownloading(null);
    }
  };
  const downloadFile = (f: ArchiveFile) => download(api.fileDownloadUrl(f.id), f.id, f.filename);
  return { downloading, download, downloadFile };
}

/** Delete after the in-app confirm ("Delete file" / "This cannot be undone."). Render `dialog` once on the page. */
export function useDeleteFile({
  onDeleted,
  onError,
}: {
  onDeleted: (f: ArchiveFile) => void;
  onError: (text: string) => void;
}) {
  const { confirm, dialog } = useConfirm();
  const [deleting, setDeleting] = useState(false);
  const remove = async (f: ArchiveFile) => {
    const ok = await confirm({
      title: "Delete file",
      body: (
        <>
          Delete <span className="mono">{f.filename}</span>? This cannot be undone.
        </>
      ),
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await api.deleteFile(f.id);
      onDeleted(f);
    } catch (err) {
      onError(errorText(err));
    } finally {
      setDeleting(false);
    }
  };
  return { remove, deleting, dialog };
}
