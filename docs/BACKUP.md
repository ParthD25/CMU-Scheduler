# Backups: the encrypted, read-only copy (security T1.7)

**Short version:** once a week the person who holds the Firebase project runs `scripts/backup-export.mjs` on their own
computer. It reads the app's Firestore with the Admin SDK (no writes), and writes one encrypted file to a folder on an
encrypted disk outside the repository. `--verify` checks the file. There is no restore yet (plan item T3.2), so this
is a copy kept outside Firestore, not a tested recovery.

## Why this and not Google's backups

On the Spark plan, Firestore's managed export (`gcloud firestore export`), scheduled backups and point-in-time recovery
all need billing (Blaze). An Admin SDK walk is the no-cost option. What that means:

- It is a **logical** copy: documents and their fields, with their types (timestamps, bytes). It does not copy indexes
  or rules (those are in git: `firestore.indexes.json`, `firestore.rules`) or Firebase Authentication accounts (people
  sign in with Google again; access is the `access` rows, which are copied).
- Every document read counts toward Spark's **50,000 reads a day for the whole app**. The script prints its estimate
  before the main walk, and working out that estimate already reads every term and run document (below).
- It is evidence that backups are taken (SOC 2 A1.2), not proof of recovery. A restore drill (A1.3) needs the restore
  script (T3.2: create-only, into an empty or emulator project first).

## What it copies

| Set | Collections |
|---|---|
| Default | `terms` with datasets, runs and their versions, choices, personal exemption answers, change requests, and History logs, `access`, `access_log`, `workspaces` with their members, `advisor_activity`, personal exemption approvals and scheduling rule proposals, `users`, `system` (the owner record, a pending transfer, the bootstrap tombstone, the activity log's head and checkpoint) and `purges` |
| On request (`--collections`) | `audit_chain` (the activity log itself), `audit_signin`, `email_log` (legacy, no longer written: the app sends no email since 2026-10-29), `archives` (the Files archive: `archives`, `archive_log`, `archive_failures`, `archive_pending`, and `archive_blobs` with their parts: the filed workbooks themselves) |
| Never | Private scheduling clarification notes and scheduling review records, `app_settings` (the sealed model key), the rate counters, `term_live`, `ask_prefs`, `user_prefs` (the walkthrough flag) |

Scheduling rule proposals carry the exact program, course list, answer and approval state. The backup includes these revisions alongside the workspace’s active pointers so that a later restore can preserve the approval record.

The activity log is not in the default because it grows every day (about 70,000 entries a year at the measured rate)
and already has its own verified, incremental copy: `scripts/audit-export.mjs --out <new file> --since <the last
export>` ([DEPLOYMENT.md](DEPLOYMENT.md#the-admin-sdk-scripts-the-firebase-project-owner)).
Add it with `--collections terms,access,access_log,workspaces,users,system,purges,audit_chain` while it is small.

## The weekly run

On a computer whose disk is encrypted (FileVault on a Mac, BitLocker on Windows, LUKS on Linux), from a checkout of the
repository:

```bash
gcloud auth application-default login             # a Google account that owns the Firebase project
read -rs BACKUP_PASSPHRASE && export BACKUP_PASSPHRASE   # type it, then Enter (or leave it unset to be asked)
FIRESTORE_EMULATOR_HOST= node scripts/backup-export.mjs --project cmu-scheduler \
  --out ~/scheduler-backups/scheduler-2026-11-02.bin
node scripts/backup-export.mjs --verify ~/scheduler-backups/scheduler-2026-11-02.bin
unset BACKUP_PASSPHRASE
```

The command names its database: `--project cmu-scheduler`, with `FIRESTORE_EMULATOR_HOST=` (empty) in front. Without
that prefix, `.env.local` points the scripts at the local emulator; the script then refuses (exit 2, nothing read)
instead of backing up the emulator's synthetic data under a real-looking name.

1. It prints the target and `read estimate: about N database reads … (M of them already spent planning)`. Planning
   reads every term document and every run document in full (they go into the file, so they are never read twice),
   and runs one count query for each collection it will page through (at least 1 read each, 1 per 1,000 documents
   counted): about 11 reads per term plus 2 per run with the default set, plus each workspace document and its four subcollection counts (with `--runs head`,
   1 per older draft run). Up to 5,000 reads in all it goes ahead; above that it stops and asks for `--yes`. Nothing
   was backed up yet, but the planning reads are spent, and spent again on every retry (20 terms of 30 runs each:
   1,420 reads for the terms alone). It refuses above 40,000, because the app needs the rest of the day's quota. To
   make a walk smaller: `--terms <id,id>` (a term's id is in its address in the app) to back up some terms one day
   and the rest another, or `--runs head` to keep every run's record but only the versions of each term's head and
   final runs.
2. It writes the file (readable by you only), then prints the number of documents per collection and the reads it
   used. It never prints a value.
3. `--verify` decrypts the file in memory, checks the authentication tag (a wrong passphrase or any changed byte
   fails) and that the file holds as many documents per collection as its header says. Keep its `ok:` line in your
   own log: one line a week is the evidence the plan asks for (T2.6).

Run it after a quiet day or early in the Pacific quota day (it resets at midnight Pacific, 3:00 AM Eastern), never in
the middle of a scheduling push. Exit status: 0 written or verified, 3 the file doesn't verify, 2 refused (nothing
read, except a refusal at the `--yes` gate or at the 40,000 limit, which comes after the planning reads above, and one
for an unknown `--terms` id, which comes after the reads of the ids named and of any collection planned before terms),
1 failed (no file left behind).

## Where the files live (plan T2.6)

- **On an encrypted disk only.** The file is encrypted, but the disk is the second layer if the passphrase leaks.
- **Keep 4 to 8 copies** (4 to 8 weeks), and delete older ones (empty the trash too). A term deleted for good in the
  app stays in older backups until they age out; that is the retention rule for backups.
- **Never in a shared or cloud-synced folder** (Dropbox, OneDrive, Google Drive, iCloud Drive, Box) **without CMU's
  approval.** The script refuses a folder whose path looks synced; `--synced-folder-approved` is only for after that
  approval. It also refuses any folder inside the repository, so a backup can't be committed by accident.
- **The passphrase** is at least 12 characters, kept in a password manager, never next to the file, never in the
  repository, `.env.local`, a chat or an email. Without it nobody, the project owner included, can open a backup.
- A backup is student data (FERPA): a lost computer or a copied file is an incident; tell the App owner at once
  ([INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md#a-lost-or-stolen-device)).

## The file

`scripts/backup-format.mjs`, version 1. Line 1 is a JSON header: the format and version, when it was written and from
which target, the key derivation (scrypt, N = 2^17, r = 8, p = 1, a random 16-byte salt), the cipher (AES-256-GCM, a
random 12-byte nonce) and the number of documents per collection, never a value or an id. The rest is gzip(JSONL)
encrypted with the key from scrypt(passphrase, salt), then the 16-byte authentication tag; the header's bytes are
authenticated too, so a changed count fails like a changed byte of data. Each JSONL line is one document,
`{"path": "terms/…", "data": {…}}`, with timestamps, bytes and references spelled out so the restore (T3.2) can put
back exactly what was read.

## Trying it locally

With the local stack running (`npm run dev:local`, `npm run seed`), `.env.local` points the scripts at the emulator;
say so with `--emulator` instead of `--project`: `BACKUP_PASSPHRASE='local test passphrase' node
scripts/backup-export.mjs --emulator --out /tmp/local-backup.bin`. The emulator's data is synthetic; a real backup
never goes to `/tmp`. The file's header names the emulator, and `--verify` adds a line saying it is not a backup of a
real project. With the stack stopped it refuses at once (nothing answers at the emulator's address).
