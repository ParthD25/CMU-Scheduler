// What the Files archive keeps from Upload. The original Master workbook (names and
// Andrew IDs as uploaded) is filed under Year > Program, or Shared inputs when it covers more than one program.

const SLOT_KEYS = ["students", "exemptions", "sections", "programs", "program_settings"] as const;

export type ArchiveJob = { key: string; file: File };

/** Slot CSVs plus the original school workbooks (Master included). */
export function filesForSchoolArchive(opts: {
  slots?: Partial<Record<string, File | null | undefined>>;
  raw?: Partial<Record<string, File | null | undefined>>;
}): ArchiveJob[] {
  const out: ArchiveJob[] = [];
  const seen = new Set<File>();
  for (const key of SLOT_KEYS) {
    const file = opts.slots?.[key];
    if (file) {
      out.push({ key, file });
      seen.add(file);
    }
  }
  for (const [key, file] of Object.entries(opts.raw ?? {})) {
    if (!file || seen.has(file)) continue;
    out.push({ key, file });
  }
  return out;
}

export const ARCHIVE_PRIVACY_LINE =
  "Files stores Andrew IDs and names as uploaded, including the original Master sheet. Staff only.";
