# Issue #76: uploaded files per term (verification, 2026-10-31)

Scope: verify the storage that already exists. Nothing was rebuilt. Regression test:
`src/lib/term-files-retention.test.mjs` (real routes, in-memory Firestore, synthetic bytes, no Storage bucket, so the
Firestore-chunk backend is used).

## What holds

| Claim | Evidence |
|---|---|
| An upload persists across sessions | `POST /api/files` (source `upload`, 1.75 MB) writes `archives/{id}` + `archive_blobs/{id}` (`chunkCount: 3`) + `parts/0..2`; a later `GET /api/files/{id}` with fresh caches returns the same bytes |
| No re-upload of the same file | The same bytes posted again answer 200 `unchanged: true` with the same id; the `archive_blobs` doc count does not change |
| Provenance is recorded | `createdBy`, `createdAt`, `workspaceId`, `termId`, `year`, `program`, `kind`, `source`, `inputHash` (sha256 of the bytes), `backend`, `size`, `storagePath`; plus a `workspace.file_filed` chain entry. A dataset's `inputs.<kind>.fileId` / `sourceFileId` link back to the filed original (already covered by `past-term.test.mjs`) |
| Soft delete | `PATCH /api/terms/{t} {status:"deleted"}` moves the term's files to the Deleted terms folder (`termStatus: "deleted"`). The bytes are not touched |
| Permanent delete (purge) | Every doc under `terms/{t}`, plus `term_live/{t}` and the term doc, is removed; `purges/{t}` is written. Already covered in depth by `purge.test.mjs`, which also has a guard that every term subcollection is in the purge list |
| Files delete | `DELETE /api/files/{id}` removes `archive_blobs/{id}` and every part. Only the `archives/{id}` tombstone stays (`deleted: true`, `deletedBy`, `deletedAt`), and a download then answers 404 |

## What a purge leaves, and why

Purge removes the term's records, not the workspace's filed copies. After a purge the term's uploaded originals and
build outputs (`archives/*`, `archive_blobs/*/parts/*`) are **still stored and downloadable** from Files › Deleted terms,
until someone deletes them there. This is deliberate (`purge.ts` header, and the `ARCHIVES_KEPT` note shown at the end of
a purge). The workspace-level logs that name the term also stay: `archive_log`, `archive_failures`, the email log and the
chain. **Purge creates no orphans**: every chunk it keeps still has a live `archives/{id}` doc, so it can be reached and
deleted from Files.

## Gaps (reported, not fixed: `archive.ts` belongs to another stream)

1. **A failed chunk delete leaves orphans, with no error and no retry.** `deleteBytes` (`src/lib/archive.ts`) swallows a
   failed batch commit (`.catch(() => undefined)`). The file is marked deleted, but its blob and parts stay, and nothing
   points at them any more. The third test pins this behaviour: after a failed blob write there are 4 orphan docs. The
   root fix belongs in `deleteBytes`: retry it, or record the blob id for a sweep. The Storage backend's delete is best
   effort in the same way.
2. **A crash between the two writes leaves orphan chunks.** `createArchiveFile` writes the chunks before the metadata
   transaction. A thrown error cleans up after itself, but a process killed in between leaves chunks with no
   `archives/{id}` doc.
3. **No retention policy.** Nothing deletes inputs "N days after the term is final". It would need a decision from the
   project owner on whether to build it. Today, removal is manual: delete the files in Files, and delete or purge the
   term under History.
4. **Purge does not offer to delete the term's files.** If "delete this term's data" should also mean its filed
   documents, purge would need to delete `archives` where `termId == t` (each file's chunks too). That touches
   `archive.ts` selection, so it was not done here.
