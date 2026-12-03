// Authenticated archive downloads. The Files API requires a Firebase ID token; a plain <a href>
// opens `{"error":"Sign in first."}`. Fetch as a blob and save with the server's filename.

export function filenameFromDisposition(header: string | null | undefined, fallback = "download"): string {
  if (!header) return fallback;
  const star = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"(.*)"$/, "$1"));
    } catch {
      /* keep looking */
    }
  }
  const quoted = /filename="([^"]+)"/i.exec(header);
  if (quoted) return quoted[1];
  const plain = /filename=([^;]+)/i.exec(header);
  if (plain) return plain[1].trim().replace(/^"(.*)"$/, "$1");
  return fallback;
}

/** "access_review_2026-10-26.csv": a download's own name when the server sent none, dated like the server's names
 *  (the program office's Eastern date, as advisors.ymdIn and access-review.accessReviewFileName give it) (round 9,
 *  QA N5). Kept free of imports so this file still loads in node without the TypeScript resolver. */
export function datedFileName(base: string, ext: string, at: Date = new Date()): string {
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  return `${base}_${ymd}.${ext}`;
}

/** Round 10 review: `workspaceId` names the workspace, which the platform operator must (it owns none). */
export function filesZipPath(year?: number, program?: string, workspaceId?: string): string {
  const q = new URLSearchParams();
  if (year !== undefined) q.set("year", String(year));
  if (program) q.set("program", program);
  if (workspaceId) q.set("workspaceId", workspaceId);
  const qs = q.toString();
  return qs ? `/api/files/zip?${qs}` : "/api/files/zip";
}

export function fileDownloadPath(id: string): string {
  return `/api/files/${encodeURIComponent(id)}`;
}

/** Every Files download level Erin can click. */
export function filesDownloadLevels(opts: { fileId: string; year: number; program: string }): {
  file: string;
  program: string;
  yearProgram: string;
  year: string;
  everything: string;
} {
  return {
    file: fileDownloadPath(opts.fileId),
    program: filesZipPath(undefined, opts.program),
    yearProgram: filesZipPath(opts.year, opts.program),
    year: filesZipPath(opts.year),
    everything: filesZipPath(),
  };
}
