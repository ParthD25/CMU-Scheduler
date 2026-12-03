# Incident response and the quarterly access review (security T1.8)

**Short version:** when something may have gone wrong with access, keys or student data, the **App owner** decides
what happens, the **scheduling lead** is told, and anything that may have exposed student records goes to the **CMU
Information Security Office** the same day. Contain first, keep the evidence, then fix. Once a quarter the App owner
reviews who has access, with the checklist at the end.

This is a runbook for a small app, not a compliance claim. The security model it relies on is in
[SECURITY.md](SECURITY.md); the scripts it uses are in [DEPLOYMENT.md](DEPLOYMENT.md) and [BACKUP.md](BACKUP.md).

## Who does what

| Role | In an incident |
|---|---|
| **The App owner** (the one account in Settings › Ownership) | Decides: the severity, what to contain and how, when it is over, and whether and when to report. Keeps the incident record. |
| **The scheduling lead** | Informed of every Severity 1 or 2 incident the same day, and of the outcome. Says which terms, programs and deadlines are affected. |
| **The project owner** (holds the Firebase project, the Vercel project and the GitHub repository; may be the same person as the App owner) | Does the console steps: keys, environment variables, rules, deployments, Google Cloud logs. |
| **The CMU Information Security Office** | Told of any suspected exposure of student records (below). CMU decides whether it is a reportable disclosure and who is notified. |

If the App owner can't be reached within an hour during a Severity 1 incident, the project owner may take the
containment steps below (sign people out, rotate keys, roll back a deployment), writes down what was done and why,
and leaves every reporting decision to the App owner and the CMU Information Security Office.

## Severities

| Severity | What it means | Examples | Start |
|---|---|---|---|
| **1 Critical** | Student records were, or may have been, seen or copied by someone not allowed to; or someone who shouldn't is inside now | the service-account key leaked; a downloaded workbook, a backup or an activity-log export copied off its encrypted disk, or lost on an unencrypted one; Check now reports an edited or missing entry; an admin's Google account taken over | at once; contain within the hour; report to the CMU Information Security Office the same day |
| **2 High** | Something that could expose records was lost or leaked, with no sign yet that it was used | a staff laptop lost (disk encrypted); `AUDIT_HMAC_KEYS`, `SETTINGS_KEY` or an old Gmail app password leaked; the rules drift check finds a difference | the same day |
| **3 Medium** | A control is weaker for a while, no exposure | CI or the Trivy scan not running; a dependency with a known fix not yet deployed; the daily database limit reached; a backup week missed | within a week |
| **4 Low** | Housekeeping | a stale access row, an advisor end date further out than needed, found in the quarterly review | at the next review |

When unsure, pick the higher severity; it can be lowered once the facts are in.

## The first hour, whatever happened

1. **Start the incident record** (template below): the time, what was seen, who saw it.
2. **Keep the evidence.** Don't delete logs, don't redeploy the rules before the drift check has saved its diff,
   don't wipe a recovered device before writing down what was on it, don't press "remove" on rows you will need to
   look at. Nobody can change the activity log from the app, but the Firebase console can, so take an export early
   ([the commands below](#taking-an-activity-log-export)).
3. **Pick a severity** and tell the scheduling lead (Severity 1 or 2).
4. **Contain** with the playbook that fits, then look at what happened, then fix.

### Taking an activity-log export

The project owner runs `scripts/audit-export.mjs` from a checkout of the repository, with the activity log's key from
Vercel in this shell only and `FIRESTORE_EMULATOR_HOST=` (empty) in front (`.env.local` points the scripts at the
local emulator). The file names are examples: `--out` is always a new file, and `--since` or `--compare` names the
newest export you already have.

```bash
gcloud auth application-default login                  # a Google account that owns the Firebase project
read -rs AUDIT_HMAC_KEYS && export AUDIT_HMAC_KEYS      # paste the Vercel value, then Enter (it isn't shown)
FIRESTORE_EMULATOR_HOST= node scripts/audit-export.mjs --out ~/chain-2026-11-23.jsonl --since ~/chain-2026-10-23.jsonl
FIRESTORE_EMULATOR_HOST= node scripts/audit-export.mjs --out ~/chain-2026-11-23-full.jsonl --compare ~/chain-2026-10-23.jsonl
unset AUDIT_HMAC_KEYS
```

- `--since` is the everyday one: it reads only the entries after the earlier export's last entry, checks that this
  entry is still there unchanged, and verifies the new ones from its hash. Keep both files: together they are the
  whole log.
- `--compare` reads and verifies the whole log from entry #1 and names each entry that fails a check (changed,
  missing, out of order, signed with an unknown key; the first 50). It also checks that the earlier export's last
  entry is still there with the same hash: if not, entries up to that one were rewritten, even by someone with the
  key. That says *whether*, not *which*: to find the first rewritten entry, compare the new file entry by entry with
  the last *full* export plus every `--since` file taken after it (together they are the whole log); the first `seq`
  whose `hash` differs is where the rewrite starts. Compared with one `--since` file alone, a rewrite that began
  before that file's first entry would show up only at that first entry. A full walk is one read per entry from the day's
  quota (about 70,000 a year).
- Exit status 0 verified, 3 problems found, 2 refused (no `--out`, no key, an existing file), 1 failed.

## Playbooks

### A lost or stolen device

The laptop or phone of someone with access (staff, an advisor, the App owner, the project owner).

1. **Sign the person out everywhere:** Access › the person's row › **Sign out everywhere** (the App owner can do it
   for anyone; a super admin for rows below super admin). It revokes their Firebase sessions: every request checks
   the token with `checkRevoked`, so the device's tab gets 401 at its next request and can't get a new token. Their
   access stays; they sign in again on another device.
2. If they should not keep access (they left, or the account itself is in doubt): remove the row or lower the role
   on the Access page. That also revokes their sessions and is logged.
3. The person signs the lost device out of their Google account (Google Account › Security › Your devices) and
   changes the password; for a CMU account, CMU's own process applies (report it to the CMU Information Security
   Office).
4. **What was on it?** Downloads are in the activity log: every file the server handed out is a `data.export` entry
   with the person, the IP and the device. Take an export (`scripts/audit-export.mjs --out <new file> --since <the
   last export>`, [as above](#taking-an-activity-log-export)) and look for that person's entries. A downloaded
   workbook, a backup file or an activity-log export on a disk that was **not** encrypted makes it Severity 1
   (student records may be exposed).
5. **The App owner's or the project owner's device** also held keys: treat every secret that was on it (a
   `.env.local` with real values, a service-account key file, Application Default Credentials, a backup
   passphrase in a file) as leaked and follow the next playbook. Revoke the Google Cloud sign-in of that computer
   from the Google Account's security page.

### A leaked key or secret

First rotate, then check that nothing was done with it. After any rotation: Settings › System lists every server
setting as "set", then **Check now**, then an activity-log export compared with the last one.

| Secret | Severity | What to do |
|---|---|---|
| `FIREBASE_SERVICE_ACCOUNT` (the service-account key) | 1: it reads and writes the whole database | Google Cloud console › IAM › Service accounts › the account › Keys: add a new key, put it in Vercel (Sensitive), redeploy, then **disable** the leaked key (delete it once the incident is closed). Check the Admin Activity audit log (kept 400 days) for what the key did, and Data Access logs if they were turned on (SECURITY.md, Honest limits). Run the drift check: the key must not have changed the rules. |
| `AUDIT_HMAC_KEYS` (the activity log's keys) | 2 (1 if the database may also have been edited) | Rotate as the docs say: **append** a new pair, `k1:<old>,k2:<openssl rand -hex 32>`, and **keep `k1`**: the last pair signs, every pair verifies, so the old entries still check. Redeploy. The first entry signed with `k2` is preceded by an `audit.key_rotated` entry. Then Check now (it verifies across both keys) and `scripts/audit-export.mjs --out <new file> --compare <the last export from before the leak>` ([how](#taking-an-activity-log-export)): someone with the old key and the database could have rewritten entries, and only an export from before can show it. |
| `SETTINGS_KEY` | 2 | Set a new value in Vercel and redeploy, then enter the model key again (Settings › Model key). Change the model key at its provider too: whoever had the old key could decrypt the stored one. |
| A Gmail app password from before 2026-10-29 (the app sends no email now; a stored sending account is ignored) | 2 | Google Account › Security › App passwords: revoke it. Nothing to save in the app. The legacy `email_log` rows show what was sent back then. |
| The model key (`GROQ_API_KEY`, the app's one shared key since 2026-11-14; `ANTHROPIC_API_KEY`; or one saved under Settings › Model key) | 3 | First switch Ask's model off under Settings › Model key (it works with no key saved there, and holds for the server's keys), or set `ASK_DAILY_BUDGET_USD=0` and redeploy. Revoke the key in the provider's console (console.groq.com › API Keys for a `gsk_…` key) and create a new one. A server key: replace it in Vercel (Sensitive; Production and the `testing` Preview only) and redeploy; Settings › System shows the new fingerprint once the deploy took. A saved key: save the new one under Settings › Model key. Then switch the model back on. A key found under a `NEXT_PUBLIC_` name was shipped to every browser: revoke it at once (the build stops on one, `scripts/check-deploy-env.mjs`). |
| `SIGNIN_AUDIT_KEY`, `DEVICE_KEY` | 3 | New random values in Vercel, redeploy. Denied sign-ins are keyed anew; every browser gets a new device id once (recorded as `bad_signature`). |
| `BACKUP_PASSPHRASE` | 2 (1 if a backup file may be exposed too) | Use a new passphrase from the next backup on; once enough new copies exist, delete the old ones (BACKUP.md: 4 to 8 copies). |
| A person's Google account | 1 for super admins and the App owner, else 2 | Sign out everywhere (above); remove or lower the row until the person has secured the account. |
| A Vercel, GitHub or Google Cloud sign-in of the project owner | 1 | Sign out all sessions in that service, change the password, check 2-step verification, check recent deployments, environment variables, collaborators and IAM members for changes. |

### A suspected data exposure

Someone saw, received or downloaded student records they should not have (a message pasted to the wrong address, a bug that showed
another program's students, a file shared by mistake, a lost unencrypted export). Severity 1 until shown otherwise.

1. **Contain:** remove or narrow the person's access, turn their download box off (Access page › Permissions), Sign out
   everywhere. If the app itself is the cause: switch the feature off where it can be (Settings › Model key off for
   Ask's model, with a key saved there or not; or `ASK_DAILY_BUDGET_USD=0` and a redeploy) or roll back the deployment (Vercel › Deployments › the previous one › Instant Rollback; on Hobby only
   the previous deployment can be reached), and tell the scheduling lead to pause that work. A rollback to #147 or
   older drops an Off saved with no key: save a key there switched Off before rolling back (HANDOFF.md, "One shared
   server key", Rollback).
2. **Scope it, with counts, not copies:** which terms and programs, how many students, which fields (IDs, names,
   sections), who received it and when. The activity log's `data.export` entries name every file handed out (and,
   from before 2026-10-29, `email.sent` names every email the app sent then); History and Export's Mark as sent say
   the same in plain words.
3. **Ask for it back or deleted** from the person who received it, and record their answer.
4. **Report** it to the CMU Information Security Office (below) the same day.

### An integrity alert: Check now or the drift check finds a problem

- **Check now names an entry** ("Entry #1,204 was changed after it was written."): the database was edited outside
  the app, by someone with console or service-account access. Don't press it again to make it go away (the walk keeps
  reporting the same entry until someone has looked, by design). Run `scripts/audit-export.mjs --out <new file>
  --compare <the last export>` ([how](#taking-an-activity-log-export)): it names each entry that fails a check and
  says whether the log was rewritten up to the last export's final entry; then compare it entry by entry with the last
  full export and the `--since` files after it to find the first entry that differs. Treat it as a leaked service-account key or console access (Severity 1).
- **The rules drift check says `drift`** (`node scripts/verify/rules_drift.mjs --project cmu-scheduler`, exit 1):
  save its diff first. Look in Google Cloud's Admin Activity audit log (Logging, kept 400 days) for the rules
  release and the account that made it. Then deploy the reviewed
  `firestore.rules` and run the check again until it says `match`. A drift that opened a rule is Severity 1.

## FERPA and the CMU notice path

The rows this app stores are student education records under FERPA. CMU, not this project, decides whether an
incident is a reportable disclosure, and who is told and how.

- For any Severity 1 incident, or any suspected exposure of student records, the App owner reports to **the CMU
  Information Security Office** the same day, with the incident record. The scheduling lead is informed.
- **Open item: confirm the contact.** The CMU Information Security Office's reporting address, phone number or form
  is to be confirmed with CMU and written here. Until then, use CMU's published security incident reporting route.
- Don't notify students, schools or anyone outside CMU directly before CMU says how.
- Never put student data in the report or in an email about the incident: say which terms and programs, how many
  students and which fields, and point to the activity log's entry numbers.

## Evidence to keep

- **The incident record:** a timeline (times in Eastern), what was seen, the severity and why, every decision and who
  made it, who was told and when, what was rotated or changed, when it was closed.
- **Activity-log exports** from before and after (`scripts/audit-export.mjs`), and the output of `--compare`.
- **The drift check's output** (the diff, if any) and **the latest backup's `--verify` line.**
- **Screenshots of Settings › System** (the integrity line, the server settings).
- **Outside the app:** the Vercel deployment id(s) involved, Google Cloud Admin Activity log entries (export them:
  they expire after 400 days), the access review file of the time.
- Keep the record with the quarterly reviews, readable by the App owner only, for as long as CMU's records rules
  require (confirm with the CMU Information Security Office). No student data in it.

### Template

```
Incident:            <short title>                   Severity: <1-4>   Status: open | contained | closed
Started / found:     <date time ET> / <date time ET> by <role>
What was seen:       <plain words; counts, no student data>
Decisions:           <time> <decision> (<who: the App owner / the project owner>)
Told:                scheduling lead <time>; CMU Information Security Office <time / not needed because ...>
Contained by:        <sign-outs, removals, rotations, rollback, with times>
Evidence kept:       <file names of exports, diffs, screenshots>
Closed:              <date> by the App owner; follow-ups: <items>
```

## The quarterly access review

Once a quarter (January, April, July, October), the App owner, with the scheduling lead informed of the result. About
half an hour.

1. **Download the access review:** Access › **Download access review (CSV)** (owner and super admins; built with
   security T1.2, `GET /api/access/review`): every staff and advisor row with role, scope, who added it and when, end
   date and last sign-in. The download itself is recorded in the activity log. Keep the file with the review record,
   readable by you only (it lists addresses, not student data).
2. **Staff:** is each person still in the job and does each still need that role? Prefer Viewer for read-only work and
   the download box off where downloads aren't needed. No sign-in for 90 days: ask, or remove the row.
3. **Advisors:** is each end date still needed, and are the programs and terms right? Remove those who left.
4. **Super admins:** as few as possible. The App owner shown on the Access page is right, and Settings › Ownership
   shows no transfer you didn't start.
5. **Make the changes on the Access page** (each one is logged; removing a row or lowering a role signs the person
   out everywhere by itself).
6. **Settings › System:** every server setting "set" and none "still set but ignored"; **Check now** says verified;
   the whole record was re-checked from the first entry within the last 7 days.
7. **Rules:** `node scripts/verify/rules_drift.mjs --project cmu-scheduler` says `match` (the project owner, with a
   read-only role).
8. **Backups:** this week's `--verify` line says ok, there are 4 to 8 copies, the oldest beyond that are deleted
   ([BACKUP.md](BACKUP.md)).
9. **Outside the app** (the project owner): Firebase Authentication › Authorized domains has no stale preview hosts;
   Google Cloud IAM lists only the people and service account that need the project, the service account without any
   rules role; Vercel team members and environment variables; GitHub collaborators and branch protection; 2-step
   verification on every one of these accounts.
10. **Record it:** the date, who reviewed, what changed, and the names of the files kept.
