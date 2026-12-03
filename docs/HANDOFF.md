# Handoff guide

**Read this first.** The Firebase/Google Cloud project `cmu-scheduler` (the database, and everything stored in it)
**stays with Parth.** Parth keeps project-level access permanently; the project is **not** part of the handoff. The
**App owner** is a separate role that lives inside the app: handing it over (Settings › Ownership) never touches
Firebase or Google Cloud permissions (IAM), and no transfer ever changes IAM. Because Parth keeps the project, he can
still change data through the Firebase console or the Admin SDK. The app's hidden activity log **detects** such a
change (the integrity check under Settings › System names the entry that was changed or removed) but **cannot stop**
it. [SECURITY.md](SECURITY.md#honest-limits) says exactly what it can and can't catch.

Every step below except step 6 is **Parth's choice**: do it only if Parth decides to. Step 6 is done last.

| Who | Is |
|---|---|
| Parth | the builder; the owner of the Firebase/Google Cloud project (keeps it); the only person who runs the two Admin SDK scripts |
| Builder | Parth's assistant; deploys `firestore.rules` with the Firebase CLI after review, or GitHub Actions on `main` (`.github/workflows/firebase-rules.yml`) once `GCP_SA_KEY` is set |
| The App owner | the one person inside the app with the owner-only powers (transfer, Settings › System, the model key, permanent deletes, the integrity check, Sign out everywhere for anyone) |
| The receiver | whoever takes the app over (for example Erin, or CMU IT on the program office's behalf) |

## The checklist

1. *(Parth's choice)* **Service-account key.** *Who: Parth.* In Firebase console › Project settings › Service
   accounts, generate a new key, paste it into Vercel's `FIREBASE_SERVICE_ACCOUNT`, redeploy, then delete the old key
   (Google Cloud › IAM › Service accounts › Keys) and the downloaded file. Keep the account **without** any
   rules-deploy role (`firebaserules.*`): rules are deployed by Builder, never by the server.
2. *(Parth's choice)* **Vercel project.** *Who: Parth, and the receiver accepts.* Either keep it, or transfer it to the
   receiver's Vercel account or team (Vercel › Settings › Advanced › Transfer project). If it is transferred:
   - rotate `SIGNIN_AUDIT_KEY` and `DEVICE_KEY` (new random values; every browser simply gets a new device id);
   - rotate `SETTINGS_KEY`, then the App owner enters the model key (Settings › Model key) again: the old stored
     value can't be opened with the new key;
   - 2026-11-14: remove or replace the owner's personal `GROQ_API_KEY` (Ask's one shared key; Settings › System names
     it by its fingerprint), redeploy, then revoke that key at Groq (console.groq.com › API Keys);
   - add a new activity-log key: append `,k2:<openssl rand -hex 32>` to `AUDIT_HMAC_KEYS` and **keep the old pair**
     (the last pair signs new entries, every pair still verifies old ones). Give Parth the whole new value, so the
     export script can still verify the log. The first new entry after the deploy is an `audit.key_rotated` entry naming
     both key ids, and every entry records which key signed it;
   - remove `BOOTSTRAP_OWNER_EMAIL` (Settings › System says "still set but ignored" until it's gone);
   - round 10: remove (or replace with the receiver's own, after the client's approval) the platform operator's
     settings `PLATFORM_OPERATOR_EMAIL`, `PLATFORM_OPERATOR_UID`, `PLATFORM_OPERATOR_GOOGLE_SUB` and
     `MONITOR_ALLOWED_IPS`, then delete the `system/operator` document in the Firestore console (the captured pin);
     revoke `MONITOR_VERCEL_TOKEN` in Vercel (Account › Tokens) and remove the three `MONITOR_VERCEL_*` settings;
     delete the `scheduler-monitor` service account (Google Cloud › IAM › Service accounts) and remove
     `MONITOR_GCP_SERVICE_ACCOUNT` (see [The platform operator](#the-platform-operator-round-10));
   - check the Firewall rule (`/api/` rate limit) and Deployment Protection (Standard) are still in place.
   - if `ENGINE_URL` is set, it must name the production address's `/api/engine` (round 2 audit; unset, the server
     uses the production domain itself). A wrong one shows as advisor workbooks failing under Files.
3. *(Parth's choice)* **GitHub repository** `ParthD25/CMU-Student-Program-Scheduler`. *Who: Parth.* Transfer it, add
   the receiver as an admin, or keep it. Then check that the Vercel Git connection still deploys a push.
4. *(Parth's choice)* **The old Gmail account.** *Who: Parth.* The app sends no email since 2026-10-29, so nothing in
   the app depends on it: revoke its app passwords (Google Account › Security › App passwords), then keep or close
   the account.
5. *(Parth's choice)* **Domain and model key.** *Who: Parth (domain), the App owner (model key).*
   - `cmu-scheduler-pi.vercel.app` moves with the Vercel project. A custom domain needs a registrar/DNS change and
     **Parth adding it to Firebase console › Authentication › Settings › Authorized domains**. This is the step the
     sign-in page means when it says "This site address isn't set up for Google sign-in yet. The project owner must
     add it (handoff guide, step 5)."
   - A model key owned by the receiver or CMU goes in Vercel's `GROQ_API_KEY` (Sensitive; Production and the
     `testing` Preview only), then redeploy, or is entered under **Settings › Model key** (and switched on); then
     revoke the old key with its provider.
6. **In the app, last.** *Who: the App owner, then the receiver.*
   1. The receiver must already be on the **Access** page as **Admin** or **Super admin**, with a `.edu` Google
      address (no `+` part), and must have **signed in to the app once**. The app refuses anyone else, on the server.
   2. The App owner opens **Settings › Ownership › Transfer ownership…**, picks the receiver from the list, types the
      address again, optionally ticks the owner's other addresses on the staff list to remove at the same time, and
      confirms with Google (a sign-in at most 5 minutes old).
   3. For 48 hours (round 9; it was 24, and a transfer started before the change keeps the time it was given) the
      App owner can **Cancel transfer**; nobody else can, and the receiver has nothing to accept.
      The receiver sees "<owner> is making you the App owner. This happens automatically at <time ET> unless they
      cancel." Both see the countdown.
   4. At exactly 48 hours ownership moves on its own (the next request to the app by anyone completes it, with the
      effective time recorded as the 48-hour mark). The receiver gets every workspace, term, version, history and
      file the previous owner could reach. The previous owner's access ends: their rows go, their sessions are
      signed out, and they can't sign in again ("You're no longer the App owner. Ownership moved to <receiver> on
      <time ET>.").
   5. The new owner opens **Settings › System**: every server setting "set" (and `BOOTSTRAP_OWNER_EMAIL` gone), then
      **Check now**: "Audit integrity: verified through #…".
   6. The previous owner confirms they can no longer sign in.

What app ownership does **not** move: the Firebase/Google Cloud project and its IAM (they stay with Parth), and the
Vercel project, the GitHub repository, the Gmail account and the domain unless steps 2–5 moved them.

## Co-owners (round 9)

*Who: the App owner.* So the app doesn't depend on one person for its day-to-day owner tools, the App owner can make
up to **two** super admins **co-owners**: Access › People with access › the **Co-owner** box on a super admin row
(Google asks you to confirm it's you). A co-owner can do everything the App owner can except **handing the app over**
(Settings › Ownership) and choosing co-owners: Settings › System and Check now, the model key,
the permanent delete under History › Deleted terms, and Sign out everywhere for anyone but the App owner. Untick the
box to take it back; it takes effect on their next click.

- Demoting or removing a super admin (or a co-owner) asks you to confirm first, and the Access log shows it was
  confirmed. Only the App owner can demote or remove a co-owner.
- The last super admin can't be removed or demoted (the App owner doesn't count): make someone else a Super admin
  first. While a transfer is pending, its recipient's row (and its list to remove) doesn't count either, since the
  transfer deletes them when it completes; a transfer can't list every super admin besides the recipient.
- At handoff, the new owner should look at the co-owner boxes: an ownership transfer keeps them as they were.

## The platform operator (round 10)

*Who: the App owner, after the client's written approval.* The **platform operator** is one personal Google account,
named only in the server setting `PLATFORM_OPERATOR_EMAIL` (never in the repository): a super admin of every
workspace with a co-owner's tools and the read-only **Monitor**, but never the App owner (no handover, no choosing
co-owners). The Access page says an operator is configured (never who), every action it takes is in the activity
record as "operator", each of its sign-ins included (the app sends no email about them). Setting it up and
turning it off are in [DEPLOYMENT.md](DEPLOYMENT.md#vercel-project--settings) (the optional settings).

- **FERPA: the client's approval.** The operator can read student data from a personal account, against the meeting's
  "not visible to developers". Record the client's written approval here before `PLATFORM_OPERATOR_EMAIL` is set in
  production: *approved by ______ on ______ (where the approval is kept: ______).* Until it is recorded, leave the
  setting unset; nothing else in the app depends on it.
- **Pin the account.** After the operator's first sign-in, copy the uid from Settings › System into
  `PLATFORM_OPERATOR_UID` and redeploy, so a re-created account at the same address can't take its place.
- **Turn it off or replace it.** Remove `PLATFORM_OPERATOR_EMAIL` (and the pins) and redeploy: the operator has no
  access at once. Delete `system/operator` in the Firestore console when the account changes; set the new address
  afterwards. As an emergency brake the App owner can also sign it out everywhere, which revokes its sessions but not
  its access.
- **The Monitor's credentials** are the App owner's to add and revoke: the read-only `scheduler-monitor` service account
  (`MONITOR_GCP_SERVICE_ACCOUNT`) and, only if the risk is accepted, a Vercel token (`MONITOR_VERCEL_*`; a Vercel token
  can't be made read-only). At handoff revoke both (checklist item 2).

## Break-glass: the owner's Google account is lost or was re-created

Use this only when the in-app transfer can't be used: the App owner's Google account is lost, or it was deleted and
re-created (the owner then sees "This Google account was re-created, so it no longer holds app ownership. See the
recovery steps in the handoff guide."). *Who: Parth*, as an owner of the Firebase project.

Be clear about what this is: anyone who can run it already holds the Firebase project and could edit the database in
the console. Its value is that the reset is **recorded** in the activity log (`owner.break_glass`, with the Google
account that ran it), not silent.

1. The new owner (the same address with its new Google account, or another person) **signs in to the app once**, so
   Firebase knows the account. They see "no access" for now; that's expected. They must use a `.edu` Google address
   with no `+` part.
2. Parth signs in to Google Cloud for the command line and takes the activity log's key from Vercel
   (`AUDIT_HMAC_KEYS`, the whole value):

   ```bash
   gcloud auth application-default login                    # Parth's Google account (a project owner)
   read -rs AUDIT_HMAC_KEYS && export AUDIT_HMAC_KEYS        # paste the Vercel value, then Enter
   FIRESTORE_EMULATOR_HOST= FIREBASE_AUTH_EMULATOR_HOST= ALLOW_PRODUCTION_RESET=1 \
     node scripts/owner-reset.mjs --confirm "<current owner address>" --to <new owner address>
   ```

   `--confirm` must be the current App owner's address exactly (`--confirm none` only if the owner record was deleted
   in the console). For a re-created account, `--to` is the same address. Without `ALLOW_PRODUCTION_RESET=1` the
   script only talks to the local emulators; without the key it changes nothing.
3. It refuses, changing nothing, when: the address typed doesn't match; `--to` isn't a plain `.edu` address, has no
   Firebase account, isn't a verified Google sign-in or has never signed in; `--to` already is the owner with this
   Google account; the app has no owner yet (that is the one-time bootstrap's job); or a transfer's 48 hours are
   already over (it took effect: let it complete with any sign-in, then reset that owner if still needed). It also
   can't be recorded, and so changes nothing, once the whole app has reached its daily activity limit (run it after
   midnight Eastern time, when that limit resets).
4. Otherwise, in one database transaction (all or nothing), it makes `--to` the App owner (a new record generation,
   "since" now, the previous owner remembered), cancels a pending transfer (cancelled by `system:break_glass`; the
   recipient's countdown goes away and they keep their own access), removes the new owner's own row on the Access page (the owner has none), moves the
   previous owner's workspaces to the new owner when the address changes (as a completed transfer would), and writes
   `owner.break_glass` to the activity log. Then, best effort: the previous Google account is signed out everywhere.
   The app sends no email: tell both people yourself.
5. It prints counts only ("1 pending transfer cancelled; 1 access row(s) removed; …"), never the log's contents. The
   new owner signs in, opens **Settings › System** and presses **Check now**.

## A re-created Google account (identity mismatch)

Google gives a deleted and re-created account a new id, even with the same address.

- **Staff and advisors** are kept by address, so someone whose account was re-created signs in as before; the
  activity log simply shows the new account id from then on.
- **The App owner** is checked by account id, address and Google id together. A re-created owner account is
  therefore **not** the owner: it gets the plain sentence above, the attempt is recorded as `owner.identity_mismatch`,
  and recovery is the break-glass above with `--to` the same address (after the new account has signed in once).

## Reading the activity log (Parth only)

The log is never shown in the app; the App owner sees only its integrity status. For an investigation, Parth exports
it with the read-only script (it writes nothing to the database: no checkpoint, no entry):

```bash
gcloud auth application-default login
read -rs AUDIT_HMAC_KEYS && export AUDIT_HMAC_KEYS
FIRESTORE_EMULATOR_HOST= node scripts/audit-export.mjs --out ~/chain-2026-10-23.jsonl                 # the first, full one
FIRESTORE_EMULATOR_HOST= node scripts/audit-export.mjs --out ~/chain-2026-11-23.jsonl --since ~/chain-2026-10-23.jsonl
```

- **Mind the daily quota.** Every entry the script reads is one read from the same daily allowance the app uses
  (Spark: 50,000 reads a day). A year of the log at the measured realistic rate is about 70,000 entries, so a full
  export after a year would use more than a day's reads and stop the app until midnight Pacific. Do one full export,
  then each later one with `--since <the previous export>`: it reads only the newer entries (plus 3), checks that the
  previous export's last entry is still in the log unchanged, and verifies the new ones from it. The set of files
  together is the whole log. A full export (or `--compare`) is what re-checks old entries.

- The file is new (an existing file is never overwritten), readable by Parth only, one entry per line exactly as
  stored. It holds addresses and IP addresses: keep it off shared drives.
- It prints the entry range, the count, and "ok" or the problems by entry number ("Entry #1,204 was changed after it
  was written."). Exit status 0 = verified, 3 = problems found, 2 = refused, 1 = failed.
- A full export checks what the in-app check does, from the first entry, plus the in-app checkpoint (that it is
  signed by the app's key, and that the entry it names is still there unchanged; "checkpoint_unsigned" means it was
  written before checkpoints were signed or by hand in the database, and the app's next Check now ignores it);
  `--compare` also checks that the last entry of an earlier export is still there unchanged. Keeping each export is
  what makes a later deletion of the newest entries visible.
- **The in-app Check now** resumes after its signed checkpoint and re-checks the whole record from the first entry
  every 7 days (2,000 entries per press, continued across presses). **After the first deploy of round 6.1** the
  checkpoint the earlier code wrote has no signature, so the first Check now starts from the first entry: on a big
  record that is several presses ("Verified through #2,000 of #… so far from the first entry. Press Check now again
  to continue."), each at most 2,000 database reads. Nothing is wrong when that happens once.

## Moving the app to CMU's own accounts, or shutting it down

The app is three ordinary pieces, none of them tied to this team's accounts: a Next.js site (today on Vercel), the
Python engine (today the Vercel function `api/engine.py`, which bundles `scheduler/`), and one Firebase project for
Google sign-in and Firestore (today `cmu-scheduler`). Every term, upload, run, version and log lives in Firestore;
there is no Cloud Storage bucket and no other store.

**Keep it, but under CMU's names (the simplest path).** Transfer the Vercel project (checklist item 2) and the
Firebase project (Firebase console › Project settings › Users and permissions: add the CMU owner, then remove the
team) — the app keeps running and nothing is copied. Rotate the keys listed below.

**Move it to a CMU server.** Needs a CMU-owned Firebase project (Authentication with Google sign-in; Firestore;
`firestore.rules` deployed with the CLI), a host with Node 24 for the site (`package.json` engines) and Python 3.11+
for the engine, and the environment variables listed in [DEPLOYMENT.md](DEPLOYMENT.md#vercel-project--settings) set on
that host.

1. Site: `npm ci && npm run build && npm start` (port 3000).
2. Engine: `.venv/bin/python -m scheduler.devserver --port 8000` from the repo root (the same server
   `scripts/dev-local.mjs` runs; `uv venv && uv pip sync --require-hashes requirements.txt` first: the runtime's
   hashed lock, the same file Vercel installs).
3. `/api/engine` must reach the engine from the site's origin. Today `next.config.ts` rewrites it to `:8000` only in
   `next dev` (on Vercel the function answers that path itself); on any other host either make that rewrite
   unconditional or put a reverse proxy in front that routes `/api/engine` to the engine.
4. Data: Firestore has a managed export/import (`gcloud firestore export gs://<bucket>` from the old project,
   `gcloud firestore import` into the new one; both need a Cloud Storage bucket on the Blaze plan). The activity log
   should also be exported with `scripts/audit-export.mjs` before the move, because the new project's chain starts
   with the imported entries and the export is the proof of what was there. There is no per-term JSON export script
   yet; the managed export covers everything.
5. The App owner: after an import the `system/owner` record still names the old owner's Google id, and
   `BOOTSTRAP_OWNER_EMAIL` only works on an empty system; so either transfer ownership in the app before the move, or
   run the break-glass script above once afterwards.

**Shut it down and delete the data.** In this order: export the activity log and (if wanted) a Firestore export;
delete the Vercel project (Vercel › Settings › Advanced › Delete project), which also ends the deployments and the
environment variables; delete the Firebase project (Firebase console › Project settings › Delete project — Google
keeps it recoverable for about 30 days, then deletes Firestore and the Auth users for good); revoke the model key at
Anthropic; delete the service-account key file and any local exports. The
repository holds no student data (a guard test keeps names, addresses and real IDs out of it).

## The upload lifecycle: first setup, then only what changes (the owner's rule, 2026-11-05)

What Upload asks for depends on what the workspace already holds. The receiver should know the rule, because it is
why a returning term is quiet and a brand-new workspace is strict.

- **First setup of a workspace** (no rooms on file, no core lists on file): every school workbook once: the Master
  sheet, the Conflict Sheets, the Curriculum map and the Room capacity workbook. Upload shows a "First setup"
  checklist and Build stays off until all four are there (`upload-state.ts requiredSchoolSlots`).
- **Every term after that:** the Master sheet (students, the courses tab) and the Conflict Sheets (that term's
  offerings and review meetings) are term-specific and always needed. Nothing is on file for them.
- **Room capacity is uploaded once.** The first dataset saved from a Room capacity workbook makes its rooms the
  workspace's **rooms on file** (`workspaces/{w}.roomSheet`: room names and seats, the file name, the term and who
  uploaded it). A later convert with an empty Room capacity slot sends those rooms to the engine as its room sheet
  (`school_bundle.room_sheet`), so the join, the limits and the drift notice work exactly as with the file, and the
  dataset carries them (`Dataset.rooms`) for the Rooms page and every build. Upload says "Optional: N rooms on file"
  under the empty slot; dropping a workbook again replaces the rooms on file (the file is the whole list). Staff add,
  edit or remove a room on the Rooms page without a file: a saved capacity wins over the rooms on file (as before),
  "Remove" takes a room nothing in this term uses off the rooms on file for every later term (`PATCH /rooms {room,
  remove: true}`, a `settings.room_removed` chain entry and a `room_removed` History row). A term's own datasets are
  never rewritten: a term whose files list a removed room keeps it until its next upload. Capacities saved on the
  Rooms page alone also count as rooms on file for the gate (the engine takes an edited room's seats without a
  sheet), with a note asking for the sheet once so every room's seats are on file.
- **Curriculum / cores stay mandatory whenever a core list is missing.** A new term copies `programs` (each
  program's core list) from the term it was started from, so the Curriculum map is optional while those cover this
  term's Master; it is required when the term has no core lists on file (a workspace's first term, or "Nothing: start
  empty"), and a checked dataset with students in a program that has no core list never builds
  (`programsWithoutCores`; the engine's own check only warned, so a build could silently place nothing for them). The
  term's cores on file are merged into a programs table the convert filled from the Conflict Sheets' seminar cores
  alone (`op_validate` `fallback_programs`; before this, those few rows replaced the term's whole core list). The
  choices go with the cores (Codex review of PR #131): a core list on file holds both alternatives of every "course A
  or course B" cell, so a convert with no Curriculum map in the slot also sends the term's saved choices that a map gave
  (`choices.ts curriculumChoicesOnFile` → `school_bundle.choices_on_file`), and the engine makes them this term's
  placement groups and choice items by the map's own rule (the same item ids, so the overrides on file still apply,
  while a pick saved under the old "which default" question still does not; the panel shows them as "Curriculum map
  on file"). Before this, the convert dropped them and the build required both
  alternatives. A map in the slot replaces them, as it replaces the cores.
- Hand-filled table slots (Advanced) are the escape hatch: they skip the school-workbook checklist, as before.

## The capacity rule (current, 2026-11-09)

One rule, stated once; every other page defers to this section.

- **The order (the owner, 2026-11-09): no room overflow first, then as even as possible, then the section max as the
  planning target.** A room's seats at the moment are a hard ceiling (shared rooms counted together, the seats a
  partner may still fill up to its max kept for it). Within that, a course's students are spread as evenly as the
  rooms allow, counted as whole loads (Master locks and prior enrollment included). Below the max, evenness wins; past
  the max only up to the room. If evening out would push a section past its room's seats at that moment, the extra
  students go to the course's other sections, so each ends within the balance band (2 seats) of its share, never
  40 / 2: 61 students in two sections whose rooms let one hold 31 end 31 / 30. The band is the owner's 2026-11-05 "±1–3
  is fine" (`balance.BALANCE_BAND`, 2), read as the course's gap from target since PR 3 (below).
  Below the max the split is by the sections' typed maxes (equal loads when the maxes are equal).
- **Balancing in the owner's order (PR 3, 2026-11-10; `scheduler/balance.py` holds it once).** Read by the engine's
  balancing passes, the placement's fill cost, the section report, the move preview and the run's warnings.
  - *Weight:* the typed Maximum Enrollment (`Occupancy.own_max`), not `capacity` (the smaller of the max and the room):
    maxes 20 / 40 in rooms of 50 / 30 split 10 / 20, not 12 / 18. A section with no max weighs the smaller of its
    course's average typed max and its room's seats; with neither, an equal share.
  - *Target, two stages that meet at the switch-over:* up to the sum of the caps, weight × λ capped at min(typed max,
    the room's reach at that moment); past it, weight × μ held between that cap and the reach (still by max: 20 / 40
    with 90 students and big enough rooms is 30 / 60, not 45 / 45; reversible default).
  - *Move target:* the engine moves toward the target but never below a section's fixed rows (prior enrollment, locked
    rows, rows of students outside the rebuild); the report shows the plain target.
  - *Gap:* deviation = load − target; a course is even when the largest deviation less the smallest is at most 2.
    `_rebalance` moves until then. 2026-11-19 (review of #140): its sweep over the courses is repeated until a sweep
    moves nobody, 5 sweeps a pass at most (`engine.BALANCE_SWEEPS`), because one course's moves can free a seat in a
    room another course shares. A sweep that brings every section back to counts an earlier sweep of the pass ended
    on also ends the pass: the sweeps were going round in a circle. `_shorten_days` may not widen a gap that is above 2 nor push one past 2 (within 2 a
    long-day move may still shift a seat). It is `course_spread` in the report and `max_section_spread` in the summary,
    one decimal, with `spread_measure` so History compares only like with like (a run saved before reads as 1). 2 was
    the gap over every section; 3 (2026-11-20) is the same gap over the sections a build may fill
    (`models.build_may_fill`: never a Z section, no untimed section with `place_tba` false). `spread.ts
    oldSpreadMeasure` marks every measure but 3 "old measure".
  - *Soft costs no longer veto a balancing move* (Parth, 2026-11-10: "avoid if" notes and Friday overlaps rank below
    evenness). Among the holders of every gap-narrowing pair, one whose day gets no longer moves first, then the
    cheapest. Every student a balancing move puts against an "avoid if" note or into a Friday overlap is named in the
    run's warnings and the section report's note (`Schedule.balance_flags`; a fresh run only, not stored). They are
    read once the schedule is final (`engine._flag_balance_moves`: from each moved student's section before balancing
    to the one they end in), so a later pass that moves the student again is never misnamed. The Build page's **Even
    section sizes** weight now ranks the first placement only.
  - *Untimed sections* (Parth, 2026-11-10): a section with no meeting time (DNM, or TBA; 93-861 A) has no room and no
    time, so it joins its course's split like any section, by its typed max, never clashes, and has no room ceiling.
    In a build its ceiling is lifted (`Occupancy.lift_untimed`): its max still splits the students, and past it the
    section is the last resort a raised room is, so nobody is left "no seat" while it could take them and the
    capacity relief never pulls students back out of it. A seat past its max is still counted over the max, as a
    raised room's is; a person's move in Review still asks to confirm it. Since 2026-11-20 this holds only for an
    untimed section that is not a Z section, while the term places students in classes with no set time (`place_tba`
    true, below).
  - *The TBA question* (the owner, 2026-11-19 late). Before a build the app asks once per term "Place students in
    classes with no set time?" (`tba-question.ts placeTbaFor`, `components/TbaQuestionDialog.tsx`), on the Build page
    and through `buildAndSaveRun`'s `onTbaQuestion` on Upload and the Dashboard. It is asked only while the term has not
    answered and the build's programs use an untimed section (`section-kind.ts tbaClassesInBuild`). The answer is
    stored as `term.settingsDefaults.placeTba` (missing = not answered; a build reads a missing answer as no / exclude, while display and interaction ops keep the neutral include default), saved on its own (never by the
    settings autosave: `term-autosave.ts SAVED_ON_THEIR_OWN`), not copied to a new term, changeable under Build >
    2. Policies, sent as the engine setting `place_tba` and recorded in `run.settings.placeTba`. With false the engine
    reads every chooser's sections through `_State.options` (`models.build_may_fill`), so nobody new goes into an
    untimed section; the kept rows (added from `ds.sections`) stay. A request whose course has only untimed sections
    reads "<course> has no set time this term, and this build does not place students in classes with no time"
    (`engine.TBA_LEFT_OUT`; one text per course, so Needs attention groups it to one line per class), with the fix
    `webapi.TBA_FIX` and one run note (`webapi.tba_note`). The section report, the uneven reasons and the move preview
    read the run's `place_tba`. Three gates agree: the engine's own check (`webapi.rows_the_build_may_not_add`), the
    browser before it saves (`section-kind.ts rowsBuildMayNotAdd` on the start rows the build kept) and `createRun`
    (the same function on the room gate's `baseline`); `section-kind.test.mjs` runs both languages on the same cases.
    The lock release before a build (`clashing_locks_to_release`, `releaseLockedClashes`) does not read the answer:
    an untimed section never clashes, so it never decides a release. The spread is read over the sections the build
    filled (measure 3, with the Z sections below).
  - *Z sections* (the build plan's section 7, 2026-11-20). A section whose letter, trimmed and upper-cased, starts with
    Z is a Z section (`models.is_z_letter` / `Section.z_section`, twin `section-kind.ts isZSection`). It is derived from
    the letter and never stored, so no dataset, hash or run changes shape. Only the letter decides: the room, CMU
    REMOTE and the delivery mode never do, and a remote section with another letter is ordinary. `build_may_fill`
    returns false for it whatever `place_tba` says, so no chooser places, repairs, balances, shortens a day or
    relieves a full section into one, and its seats are never free seats for fill-by-seats or a room's reservation.
    Kept rows there stay (they come from `ds.sections`) and are named in one run note (`webapi.z_kept_note`). A
    required course with only Z sections reads "95-898 has only Z sections this term (Z1), and the scheduler does not
    place students in Z sections" (`models.z_only_reason`), with the fix `overrides.Z_ONLY_FIX`. No suggestion offers
    one: `alternates_for` / `alternatesFor` (so the refused-clash line, the fits note, the needs-attention fix and
    `conflictRowNote`), `suggest_fix`, the room fix (`room-fix.ts`; a Z partner's seats still count in a room's pool),
    Results' over-max "move N students to …", `reasonNow`, Ask's `openSectionsFor` and its conflict fix, and the lock
    release's section count and fits (`clashing_locks_to_release`, `sideToMove`). The move preview still lists a Z
    section with the note "Z section. The scheduler does not place students here. You can still pick it.", never Best
    fit and never in `targets`; a hand move there needs no new confirm. The same three gates as the TBA answer refuse a
    new row in a Z section (always, not only with `place_tba` false). Not changed: the Rooms page still lists a Z
    section with a DNM room under Needs a look.
  - *Time set aside:* every stage but balancing stops `engine.BALANCE_RESERVE_S` (3 s) before the deadline; balancing
    (stage `"balance"` in `stopped_early`) runs to the deadline, so a build that ran out of time still evens out.
  - *Why a course is still uneven* (`balance.uneven_reasons`, from the dataset and the schedule alone): the first that
    holds of "Set by the Master sheet" (the fixed rows alone keep it above 2), the low section's room is full then,
    every student who could leave the fullest section has a Mon-Thu class at the time of every low section with a
    seat, no single move evens it out, the build reached its time limit before balancing finished (any stage in
    `stopped_early`); a schedule the engine did not balance last (a hand move, balancing off) says one move would do. The
    sentence is in the section report's note (`capacity_note`, code in `balance_reason`) and the run says "N courses
    uneven, all explained (…)". 2026-11-19 (review of #140): the groups in the brackets are one fixed label per reason,
    so the line no longer grows with the number of courses; the clash group reads "Students' Mon-Thu classes at the low
    section's time: N". Set B (main d8c7c31 vs PR 3): nothing a student holds moved (3,780 / 9, 3,708 locks, 0
    clashes, the same long days, Friday overlaps and "avoid if" notes); 30 courses above the band, 28 set by the Master
    sheet, 95-896 and 95-703 held by their students' Mon-Thu classes; nobody moved into an untimed section.
- **The section max is the planning and even-fill target, not the last seat.** Until a section is full (the Master
  sheet's locked rows, prior enrollment and the engine's own seats all count), every chooser takes a conflict-free
  seat under a max first and sections fill in proportion to their maxes (equal loads when the maxes are equal). When a
  course has more students than its maxes hold, the targets past the max are as even as each section's room lets it
  reach (`engine.proportional_targets`), and the rebalance may move a student into a section past its max when its room
  has the seat (`engine._rebalance`); Set B's 95-896 went from 54 / 66 / 65 / 63 / 56 to 60 / 63 / 63 / 62 / 56 (E is held
  by its students' clashes). Master-locked rows never move.
- **After that, leftover students may be seated up to the physical room's seats, never past the room.** A student
  with no seat under a max in any section they can take may sit in a full section up to its room's seats. A room
  shared by several sections at one moment is counted as one room (everyone in it at that moment against its seats),
  and a raised section never takes the seats the room's other classes may still fill up to their own maxes. A section
  whose room is unknown, a placeholder or no bigger than its max is not raised: its max holds. Seats past the max
  count as over the max in every figure.
- **There is no "Allow seats over the max" switch** (removed 2026-11-10, PR 2 "room ceiling everywhere"). It was the
  office's escape hatch past the room, and on live Set B it seated 90-777 A1 at 58 in HBH 1202's 50 seats. Past the max
  up to the room is already the default above, so the switch had nothing left to allow but the room, which nothing
  may pass. An old client or a term's stored settings may still send `allow_over_capacity` / `allowOverCapacity`: the
  engine (`Settings.from_dict`, `webapi.settings_from_json`, `RETIRED_SETTINGS`) and the server (`store.ts`
  `RETIRED_SETTINGS`) accept it, whatever its value, and drop it; never a 400. A run stored with it on is held to the
  room like any other (see the save gate below).
- **A room's seats limit how many students are in it at the same moment, not per day** (the owner, 2026-11-09): a
  30-seat room can hold 25 students from 8 to 12 and 30 from 1 to 3. A **moment** is one physical room (each meeting's
  own room, else the section's; spelling and spaces normalized), one day letter, one half of the term (mini 1 or mini
  2; a full-term section meets in both, so it pools with each) and overlapping minutes (a meeting that ends at 10:50
  and one that starts at 10:50 do not overlap). Every section in the room at that moment adds up against the room's
  seats; mini 1 and mini 2 never do. Friday counts for rooms like any other day (a Friday overlap is allowed for a
  student's week, not for a room). Placeholder rooms (TBA, TBD, remote, online) never pool. The one implementation is
  `scheduler/occupancy.py` (`room_moments`, `Occupancy.pools`) and its twin `src/lib/over-max.ts` (`roomMoments`,
  `roomPools`); the engine, `validator.py`, `validator.ts`, the save gate, the Python move op, Ask and the Dashboard all
  read it.
- **A room has its own confirmation, apart from the section max's** (owner's follow-up 2, 2026-11-09: no
  confirmation passed a room; changed 2026-11-20 by build plan 8.2 and 10 and the meeting of 2026-11-17: a person's
  own save asks). A person may confirm a seat past a section's max
  (`over_max`); a save that would put more students in a room with known seats than it has seats at some moment, and
  grows that moment, is `over_room`, with the room, the sections in it then and the numbers named. A person's own
  save is asked about that room and saved once the room is confirmed with the numbers shown (`confirmOverRoom`,
  "HBH 1002 · 95-703 A 4/3"); the confirm is recorded (`overRoomConfirmed`) and the room stays counted. A single
  checked change (an advisor's edit or revert, an approval, one Ask proposal), a re-import and a build are refused
  with no question. No confirm changes a room's seats. That
  includes a section alone in a room smaller than its typed max (its limit is the room's seats; it used to read as
  `over_max`). Only what the save adds counts: a room the base version already holds past its seats (the Master sheet's
  own rows, say) never blocks a later save that adds nobody to it. Undo and restore are held to the same room check
  relative to the head (nothing else gates them), and are asked the same question. A room whose seats nobody knows keeps the old fallback, the sum of
  its sections' maxes, as a confirmable `over_max` ("room seats unknown"). The engine's own room raise works as above;
  no build setting passes a room (2026-11-10).
- **Which seat number binds after a Rooms-page edit** (2026-11-10, review finding 5). A run is built and stored with
  each room's seats as the Rooms page had them then. If a room's capacity is LOWERED on the Rooms page afterwards, every
  save on that run (Review moves, swaps and adds, Ask batches and its undo, an advisor's edit or approval, a version
  undo or restore, Restore run) and the Dashboard's "Over a room's seats" figure read that room as the lower of the two
  numbers: the run's stored seats and the capacity saved now (`rooms.ts withSavedSeatsLowered`; the server's
  `store.ts withSeatsNow`, and `edits.ts headState`, so the plan Ask shows is made with the seats its Apply is checked
  against; in the browser `AppProvider useRunData`, so Results, Exports' problem table and checks, Review's move preview
  and the engine's report, export and move ops get the same dataset; a report is cached per version AND those seats,
  `report-cache.ts reportKey`). So the Dashboard flags
  a room the run now overfills, and a save that adds a student to it is asked about the room with the seats now in
  the key (`over_room`, 2026-11-20; refused before); a save that adds nobody
  to it is not (the before and after of the "grows past" check read the same lowered seats). A RAISED capacity changes
  nothing on an existing run: it stays held to the number it was built with, and only the next build uses the higher
  one. A room the run stored no seats for (before: the sum of its sections' maxes, "room seats unknown") takes the
  saved number, the same hard limit. Placeholder rooms (TBA, REMOTE) are ignored. A capacity saved in this tab is read
  at once (`room-caps-signal.ts`); PR 4a.1: one saved in another tab or by someone else reaches every open tab of every
  live term of the workspace: the save bumps each term's `term_live.seats` counter in its own transaction
  (`rooms-store.ts`), and the provider (`AppProvider`) reads the capacities again when it moves and when the window gets
  focus back. The provider holds them as `{caps, error}`; the Dashboard reads the provider's (no fetch of its own), shows
  "—" until they are read and says why when they can't be (the daily database limit included). The Dashboard is keyed
  by the term and its head run, so a new run never shows the previous run's figures, and Exports by the seats too, so
  its checks run again once they arrive. PR 4a.1 review: every page agrees with the Dashboard while the seats are being
  read or can't be read (`seats-now.ts`): `useRunData`'s dataset is null until they are read, so Results, Students
  (Review, its `#fix-room` view included) and the Class calendar wait ("Reading the rooms' seats…") or say "Room seats
  unknown" with why and Try again, never a room called fine from the run's own seats; Exports shows the run with its own
  seats only for what needs none, its "Room seats" check says "checking" or "unknown", and Mark final and every file
  made there wait. The Dashboard keeps what needs no room seat (students, the per-program table, unit targets) from the
  run's dataset as stored; only the room and section-max figures and the problem lists show "—".
- **A room past its seats is a warning the office can accept** (2026-11-19, the owner's build plan 8.2: "Erin can
  approve an overage"; the amount is shown and nothing is removed silently. It replaces PR 4a.1's "never overridden"
  for Mark final and the problem table. 2026-11-20: a person's own saves ask too: a hand edit and a hand batch, the
  Python move op, undo, restore a version, restore a run, a new draft from FINAL, Ask's Apply and Ask's undo. An
  advisor's edit, an approval, a single Ask proposal and a re-import still refuse a room past its seats. 2026-11-20,
  the same slice: a build keeps the office's own placements in a room they fill past its seats and reports it; the
  owner's later decision that day narrowed it to the Master sheet's own placements and rows saved with the room
  confirmed. The build itself never adds a student to a room at or past its seats, and the server's build gate
  refuses a run that does. See "Past a room a build keeps only the Master sheet's placements and confirmed saves"
  below). A
  course's students are spread across its sections, then each section is checked against its room at that moment; a
  section over its room has students transferred to a section of the course whose room has space.
  - a room row offers "Override, that's OK" on the room's own id (`over_max:<room> · <sections> <students>/<seats>`,
    `over-max.ts roomAcceptKey`; the server takes it only while the seats now put that room over with those numbers).
    The numbers are in the id, so an accept is for the amount shown: more students or fewer seats later, and the row
    reads not accepted again. (A section's accept is per run and has no numbers; that is as before.) Nothing else accepts a room: not one of its sections' ids (a
    pre-2026-11-05 member ack used to stand for the room; no longer), not the whole "Section max" check. An accepted
    room is never hidden: it gets `roomAccepted`, never `acknowledged` (`problems.ts groupProblems`), so every count
    keeps it and the row says "Accepted by …, still over";
  - the room row keeps its fix next to that (`room-fix.ts`): "Move N students to another section with space", the moves of
    unlocked students (a Master-sheet lock or any lock is never moved) to sections of the course whose rooms have free
    seats at that moment and that clash with nothing Monday to Thursday for the student, pre-filled on Review
    (`/review#fix-room/<room event>`) and saved as one batch through every save gate (room, clash, locks; a target past
    its own max asks "Go over the max?" like any move). Nothing to move: the row says why and points to the Rooms page
    (PR 4b's room recommendation later): the course has no other section (named, also beside a course of the same room
    that has one), no other section has space, or the sections with space clash Monday to Thursday for every student
    who could move. Only locked rows and prior enrollment overfilling the room: "From the Master sheet: move the class to
    a larger room or release a lock" when they are Master-sheet locks (the run records Master locks and the version no
    other origin for them: `lock-origin.ts masterLockOnPage`), else "Locked placements fill the room past its seats…",
    and "The students already enrolled fill the room…" when they alone are more than its seats. A section with no
    meeting (TBA) is a target while it is under its own max (no room and no time limit it). Each room's moves are worked
    out apart on the placements on screen, so two rooms may be offered the same free seat: once one is saved, the page
    works the other out again on the new version, and a stale batch that would fill another room is asked about it
    by the save gate (over_room with `pushed`);
  - Export's pre-flight has a "Room seats" check of its own (`over_room`; "Section max" counts the sections only).
    It is yellow, names each room with how far over and a link to its fix, and is cleared by "I've seen this" or by
    accepting each room on the problem table. **Mark final asks on the server** (`store.ts patchRun`): the request
    names each room past its seats by its label and the numbers shown (`confirmOverRoom`, "HBH 1202 · 90-777 A1
    50/45"), the server works the rooms out again with the Rooms page's seats read in its transaction, answers 400
    `over_room` with `pushed` while one is not named with the numbers at the commit, and records the rooms on the
    finalize entry (`overRoomConfirmed`, the same text; at most 50 rooms and 6,000 characters, then `overRoomCount`).
    The Export dialog lists each room and how far over before the person presses Mark final. When the server's rooms
    or numbers differ, a second dialog lists every room the server named and sends exactly those.
    Not done: the Dashboard and Results show "accepted" for an accept on the problem table only. A room accepted in
    the Mark final dialog is on the finalize entry and in History; the pages' audit read does not carry that entry's
    rooms, so the Dashboard of a FINAL run does not say "accepted" for them. Its checklist row no longer says
    "accept it when you mark final" on a FINAL run or a stored past year.
    Since 2026-11-20 a hand save takes a room confirm. The sections inside a confirmed room are recorded only in
    `overRoomConfirmed` (the room with its numbers), not in `overCapacityConfirmed` (Python gives one seat code too).
    Each grown moment of a room is its own question and its own key (`roomPushes`). No seats number
    changes. A stored schedule (baseline) is recorded as it was: listed, never asked;
  - the status OVER ROOM (from the room events, never the binding side) is first and red in the Section capacity
    export, the schedule workbook's Sections sheet, the program workbook's Section loads and Results' Section capacity;
    the advisor workbooks and every auto-filed copy are made with the seats now (fail closed when they can't be read)
    and carry those seats in the filed copy's identity, so a lowered room files a new copy. The identity is one rule
    from the run's stored dataset plus the seats saved now (`rooms.ts runSeats` starts from the stored dataset even
    when it is handed one already lowered: `storedSeatsOf`), so Mark final on the Export page and "File this run's
    outputs now" give one output one identity. The program workbook's "Over max" sheet says OVER ROOM or OVER MAX on
    each row (Status, rooms first) and its Cover counts the two apart ("1 section(s) over the max; 1 section(s) over
    their room's seats"). The advisors' view and its live refresh read the seats too, or say "Seats unknown";
  - an unplaced row's reason on Students, Review and "Needs attention" is worked out again from the seats and
    placements on screen ("A1 full now: 50 / 40 (HBH 1202 has 45 seats)", `reason-now.ts`); the stored text stays its
    id, and is shown with "(at build, Run #N)" when it can't be worked out again. A pattern on "Needs attention" (the
    students unplaced in one course for one stored reason) shows the course's line only (`groupReasonLine`: each
    section full now or with seats free); a student's own clash ("A2 clashes with 95-703 A") is on that student's row
    (`ownClashLine`), never the whole group's Why. One student's own line (Review, Results' peek) keeps both.
- **Room recommendations and decisions (the owner, PR 4b-1, 2026-11-11; `scheduler/room_moves.py`).** The engine never
  moves a room on its own (from 2026-11-09 to PR 4b-1 it did, which broke "no silent automatic moves"). When a room is
  past its seats at some moment (a day, a mini half and a minute, Friday included; Mini 1 and Mini 2 at one clock time
  never meet at once, a full-semester section meets in both), the engine RECOMMENDS moving one meeting to a room with
  enough free seats at every moment of that meeting: a simulation on a scratch copy (`plan_room_moves`), in order, each
  recommendation recording the earlier ones (or saved decisions) it fits only because of. Times never change and every
  student keeps their section (Master locks included): only the meeting's room would. A room fits when its seats less
  every other class there at its full need (the larger of its max and its students) hold the need of what moves. The
  choice: a move that clears the overage first, then the class that needs fewer seats, the smallest room that fits,
  the same building, the name. What moves is a **unit**: the sections of ONE course meeting together in one room at the
  same times (two courses at once are never merged: that is what an over-full room looks like); a partner with no typed
  max is a problem ("set a max for X first"), never a guess. Candidates are every room the term knows with seats (the
  sections' rooms with the Rooms page's capacities, and the Room capacity sheet's rows as the Rooms page has them:
  `rooms.ts withRoomsOnFile`), and a room a saved decision emptied; never a placeholder.
  - **Erin decides.** The Build page runs the engine's `room_check` on its own choices (Keep locks, programs; the same
    dataset as the build: `build-choices.ts datasetForBuild`) and lists the recommendations pre-picked under one primary
    button, **Accept recommendations and build**: her click writes them as room decisions and then builds. Decisions are
    the term's (`Term.roomDecisions`, at most 1,000), keyed by the section and the meeting's identity (days, start,
    end, mini and the room it moves from; never the row index), written by editors and above on open terms through
    `POST /api/terms/{t}/room-decisions`, one `settings.room_decision` chain entry and one `room_decision_accepted` /
    `room_decision_revoked` row each, the term's live counter `decisions` moving with them. The write saves only what
    an engine check SIGNED (a key derived from the activity log's, HMAC(key, "room_check:v1"), never the key itself:
    `audit_chain.sign_room_verdict`; there is no TypeScript copy of the fit rule), compares the check's stamp (the term,
    the latest dataset, the head version, the decisions' and the Rooms page's keys) inside its transaction, and works
    the digest of everything the check ran on out again from Firestore with the page's own pure functions
    (`datasetForBuild`, `lockedStart`, `decisionList`: `room-decisions-store.ts roomCheckInputNow`; the signature
    alone proves only that the engine ran on what the browser sent); 409 `stale_room_check` otherwise. Revoking one
    reopens the decisions that depend on it in the same transaction. Accepting changes only the room; no locked
    student moves.
  - **Every build goes through the recommendations** (EGM review, 2026-11-11). Upload's and the Dashboard's Build run
    the same room check on exactly the request they are about to build (`buildAndSaveRun`; the Build page does too, on
    every attempt, its retry from a newer upload included: `roomsBeforeBuild`, Codex review #144); with a recommendation open
    they build nothing and open the Build page with a toast ("N room recommendations to review"), so Erin's one click
    accepts them there. A room check that fails stops those builds, and on the Build page it keeps Build off with a
    Retry. The Build page asks the clashing-letters question before it accepts anything, says "N room decisions were
    saved" if the build after the accept fails, and with no signing key (a preview or a dev server) builds without
    accepting and says so. A decision that no longer applies has a Revoke button there.
  - **Every build** gives the term's decisions to the engine, which applies each one only while its meeting is still
    in that room and its target still fits beside the decisions kept already (oldest first; after each one kept, the
    earlier ones that did not fit are tried again before any later one) (else "no longer matches the files" /
    "no longer fits; decide again", reported and not applied; a unit stands or falls whole). Applying one is the
    engine's `_moved` rule: the meeting's room, the section's room when none of its meetings is left in the old one,
    and a limit worked out from the room worked out again. The run is saved on a derived dataset with those rooms
    (`datasetWithRoomMoves`) and records the term's own copy of the decisions it used (`Run.roomDecisions`, read again
    inside `createRun`'s transaction). The room gate (`run-rooms.ts`) accepts a changed room only from that record or
    a Rooms-page section room; a run saved between 2026-11-09 and PR 4b-1 keeps a legacy allowance for the moves its
    engine recorded (`Run.roomMoves`), on a restore only; `restoreRun` carries both forward.
  - **Past a room a build keeps only the Master sheet's placements and confirmed saves** (the owner, 2026-11-20,
    after #160 kept every locked row; build plan 8.2). The protected rows are `room_keep.protected_pairs` (TS twin
    `room-keep.ts protectedRowIds`, shared vectors in `tests/fixtures/room_keep_vectors.json`): a base row LOCKED at
    the section the dataset's stored Master seed names (`master_seed` on the wire) or the section the version's
    `roomConfirmedAt` names (`room_confirmed`). The marker is needed because a lock origin says who locked a row, not
    whether that save confirmed a room, and the audit's `overRoomConfirmed` names rooms, not rows. `createVersion`,
    `restoreRun` and `createRun` write it with `nextRoomConfirmed` from snapshots they already read. Protected rows
    and every row of a student outside the build's programs stay in their sections, locked as they were, also in a
    room they fill past its seats. Any other locked row in such a room goes to the **fire limit** (`engine._fire_limit`,
    brought back from before #160 with `keep_past_room`): moved, still locked, to another section of its course with
    space at a time the student is free (never a Z section or a class with no set time after a No, never past a room;
    lock origin `fire`), else released to the placement and left with "…; the room can't be overfilled" when nothing
    fits. The build adds nobody to a room at or past its seats: the placement, the repair, the balancing and the day
    shortening all ask `_has_room`. The run's notes have a "Fire limit:" line (`webapi.fire_limit_note`) ending "To
    keep a student in a full room, place them by hand and confirm the room." Results lists the moves under "Moved by
    the fire limit". An unlocked row is the build's to place again. A version saved before the marker existed has
    none, so a room confirm saved under #160 alone is not protected and the next build may move it.
    The op checks itself (`webapi.rooms_the_build_grew`, read from the base, the result and the protected set): a room
    moment with more students than max(its seats, the protected and outside rows there) adds "The independent check
    found a room this build filled past its seats; do not export it." It never fires on an engine build.
    Set B: a first build's locks are all the Master sheet's own, so its figures do not move (3,761 placed / 9 left,
    three rooms past their seats with nothing accepted). The same locks as hand locks (`scripts/live_setb.py
    --locks-as hand`): 3,747 / 23, 36 moved and kept locked, 14 left for a person, no room past its seats.
  - **Where it shows.** `Schedule.room_flags` lists every room still past its seats, with its students, seats and
    sections. The run's notes have one line for them (`webapi.kept_over_note`: "1 room holds more students than it
    has seats … 163 students in 150 seats, 13 over …"). The rows themselves carry it everywhere else: Results ›
    Section capacity (OVER ROOM), the Dashboard's room figure, Export's "Room seats" item and Mark final's
    question read the stored rows with the seats now. History shows "Kept past a room's seats: …" on the build's
    row. The Build page shows the recommendations, the decisions that no longer apply (with Revoke), the rooms no
    room fits and the units it can't size, above the button.
    No Build setting takes the Master sheet's placements out of a room. To bring one back to its seats: accept a
    recommendation, move the class on the Rooms page, unlock rows and build again, or move students by hand. There
    is no Build page question about it. The owner dropped it on 2026-11-20: the build keeps the protected rows and
    flags the room, and Mark final asks.
  - **The server enforces it**: for an engine run the room gate's baseline is prior enrollment plus the protected
    rows, read from stored data only: a locked row of a student the build covers at the section the dataset's stored
    Master seed names, or the section the `roomConfirmedAt` of the version it was built from names; and the rows of
    students outside its programs. A room those rows already fill past its seats is saved and recorded on the run's entries as
    `overRoomKept` (each "<room label> <students>/<seats>", bounded like `overRoomConfirmed`; nobody confirmed it, so
    it is never written as confirmed). Anything the run adds to a room past its seats is refused (`over_room`, no
    `pushed`). A row the page merely sends as locked is not a kept row.
  - #143's room-row transfers ("Move N students to another section with space") are saved locked, so a rebuild keeps
    them: a default pending Parth's decision 4 (the plan's open question; he has not answered it yet).
  - Set B (`scripts/live_setb.py --accept all|none`): the room check recommends 90-713 A's MW 2:00 meeting from HBH
    1007 (35) to HBH 1214 (40, a sheet-only room) and 95-796 D1's MW 9:30 meeting (Mini 1) from HBH 1206 to HBH A301;
    HBH A301's Friday 11:00 block in Mini 1 (90-710 A 49 + 90-710 B 49 + 94-804 B1 65 = 163 / 150) has no room that
    fits (90-710 A and B are full-semester and HBH 1002, 1206 and 1202 are busy in Mini 2; 94-804 B1's 65 fits no free
    room). Accepting both gives main's rooms and limits exactly, and HBH A301 stays at 163 / 150 with every Master
    row in it (until 2026-11-20 the fire limit left 13 of 94-804 B1's Master rows out of it).
- The older wordings are retired: "a hard limit whenever a placement exists" (to 2026-11-05) and "the max is a hard
  ceiling, the smaller of the typed max and the room's seats" (2026-11-05). `Section.capacity` is still that smaller
  number; it is where the planning target sits, not where seating stops.

Reference term (live Set B, `tests/test_live_setb.py`): 3,780 placed / 9 left with the switch off, 3,788 / 1 with it
on, 0 Monday-to-Thursday conflicts either way, all 3,708 Master locks kept. Since the room moves (2026-11-09): 2 moves
and 1 flagged room off (1 room past its seats, from 3), 3 moves and 2 flagged rooms on (2, from 4). Since PR 4b-1
(2026-11-11; the switch is gone): with both recommendations accepted, 3,767 placed / 22 needs attention / 3,695 Master
locks kept, 0 rooms past their seats (the fire limit's 13); with none accepted, 3,766 / 23 / 3,658 Master locks kept
where they were, still 0 rooms past their seats (the fire limit transfers 24 of 95-896 A's Master rows to 95-896 B, C,
D and E and 12 of 95-796 D1's to 95-796 Z1, the untimed section, under its max, all 36 kept locked there, and leaves
one 90-713 row and the same 13 out). Builds from Upload and the Dashboard no longer reach "none accepted" while a
recommendation is open: they open the Build page instead.

**Current figures (2026-11-20, a build keeps the Master sheet's placements past a room; measured on the final code
and pinned in `tests/test_live_setb.py`; the later figures below, after the exemptions slice, are 3,761 / 9).** With both recommendations accepted: 3,780 placed / 9 left for a person / 3,708 Master
locks kept, nobody taken out, 1 room kept past its seats: HBH A301 on Friday 11:00 in Mini 1 at 163 / 150, 13 over
(90-710 A 49, 90-710 B 49, 94-804 B1 65). 95-896 is 60 / 63 / 63 / 62 / 56, 51 sections are over their max, 0
Monday to Thursday clashes, 42 Friday overlaps, largest spread 27.8. With none accepted: 3,780 / 9 / 3,708, three
rooms kept past their seats: HBH A301 163 / 150 (13 over), HBH 1007 36 / 35 (1 over) and HBH 1206 96 / 60 (36 over);
95-896 is 54 / 66 / 65 / 63 / 56; largest spread 27.8. The synthetic term (`scripts/synth_setb.py`, seed 7, nothing
locked) did not change: 15,794 placed / 166 left, 4 rooms past their seats from prior enrollment alone (SYN 152
66 / 65, SYN 157 43 / 40, SYN 188 46 / 45, SYN 214 36 / 35), largest spread 17.5.

**Figures after Z sections and the TBA question (2026-11-20, later; measured on the final code).** Set B, every
recommendation accepted or none: the totals stay 3,780 / 9 / 3,708 and the rooms as above. 95-796 Z1 is a Z section:
test0561, the released 95-796 D1 row the first placement put there, goes to 95-796 F1, so nobody is in a Z section.
The rows in a section with no set time are the 38 kept Master rows of 93-861 A (39 before). The largest spread is
21.0 (95-702, measure 3; it was 27.8 under measure 2, set by 95-796, whose Z1 kept a target of 26.2 it never held),
and 27 courses are above the band (30 before). With the TBA answer no, nothing more changes on Set B (the 38 are kept
Master rows), and 25 courses are above the band. The synthetic term has 3 timed sections lettered Z (90-100 Z2,
91-101 Z, 91-108 Z): their 165 placements go to the other sections, the totals stay 15,794 / 166 and the spread 17.5
(measure 2 on the same result would read 92.6, because Z2 kept a target with nobody in it). With the TBA answer no,
15,759 / 201: the 32 requests for 94-125 (its only section has no set time) and 3 more in 95-119 go to Needs
attention.

**The prod Dashboard, 2026-11-09.** The card read "52 over the max (51 sections past the max, 1 room past its seats):
90-707 A (41 / 35, +6 over)". 90-707 A is a SECTION event: 39 Master-locked rows plus 2 prior enrollment against a
typed max of 35, in HBH 1002 (63 seats) with nothing else meeting there at its times, so it is within its room. The
card listed only the first two events, and room events sorted after section events, so the real room event was never
shown: HBH 1206, where 95-796 D1 (mini 1, MW 9:30-10:50, 40 Master locks + 2 enrolled, max 44) and 95-896 A (full
term, MW 9:30-10:50, 54 Master locks, max 45) meet at once, 96 in 60 seats (72 in prod after room edits). It is all
Master locks and enrollment; the engine seated nobody there. The owner's manual move (test0001 90-707 B to A, confirmed
"90-707 A 42/35") and its undo caused neither. Since then the Dashboard shows two figures: **Over a room's seats** (a
warning since 2026-11-19, yellow, that stays counted when the room is accepted, with "N accepted" on its line; each
room event with its room, the sections in it at that moment and the numbers, e.g. "HBH 1206 · 95-796 D1
+ 95-896 A (96 / 60 seats, +36)") and **Over the section max** (the planning target, informational, with how many come
from the Master sheet's rows alone: prior enrollment plus the rows locked at their Master section already past the
max). Every one-line list of events (`overMaxLine`) names rooms first. After the PR review: a room event is the room's
real occupancy against its seats (see "Sections over the max" below), so Set B's Dashboard shows 3 rooms over their
seats (HBH A301, HBH 1007, HBH 1206), all the Master sheet's own rows; the section-max figure waits ("—") until the
problem table is ready instead of showing the stored count, which includes rooms; and "from Master-sheet placements"
shows only for a run that records Master locks (`Run.masterLocked`), never for a reimport or a baseline. Results'
figure is "Over the max or a room's seats" (yellow; an accepted room stays in it), and the stored count alone (the Run page, the
finalize dialog) reads "N over the max or a room's seats".

## Notes about classes no program uses (2026-11-20)

Erin does not need notes about classes her programs do not use (the meeting of 2026-11-17). One rule in both
languages says what a class the programs use is: `scheduler/program_use.py` and `src/lib/program-use.ts`, with the
cases both read in `tests/fixtures/program_use_vectors.json`. A course counts when it is on a program's curriculum or
either-or set, when a Master sheet cell places a student into it, or when a row of the term holds it. On Set B that is
42 of 208 courses and 90 of 368 sections (`tests/test_live_setb.py`).

- **What can fold.** Only a line the converter marks with `ImportReport.inventory_note`: TBA, -1 units, a room not on
  the room sheet, no meeting time (`INVENTORY_KINDS`, checked against the TS list by `warning-fold.test.mjs`). The
  convert sends the marks as `inventory`, each group its `members`, and the check puts `about` on its own marked
  lines. `src/lib/warning-fold.ts` folds a marked line only when its class is not a program class. A room line folds
  only when it names sections and none is a program class. A line that names a student or a tab row, an error, a room
  past its seats and a run note are never marked, so they always show. A new reader line that is about one section's
  inventory needs `inventory_note`; any other line must stay a plain `warnings.append`.
- **Where.** Upload's panels 2 and 3 once a check gave a dataset, and the Results Warnings panel for the upload's lines.
  On Set B Upload folds 128 TBA, 82 -1 units and 13 room lines at the convert and 112 TBA lines at the check. Build
  still acknowledges every line, shown lines first, and the import report keeps every line with its `about`. Reports
  stored before this have no `about` and fold nothing.
- **The lists.** Class calendar, Section capacity, Section balance and Rooms › Needs a look show program classes, with a
  **Show every class** switch per list in localStorage (`src/lib/show-every-class.ts`, keys `classes.every.*`). They
  filter after loads and room counts are worked out, and a row past its room's seats always shows. Stored counts,
  downloads, builds and checks never read the rule.

## Students' preferred courses (2026-11-20)

Read and shown; used only with the Build page switch "Use students' preferred courses when nothing else decides"
(term `settingsDefaults.usePreferences`, off until Erin confirms the rule). Code: `scheduler/preferences.py` and its
twin `src/lib/preferences.ts`, pinned by `tests/fixtures/preference_vectors.json`; the Upload panel is
`src/components/PreferencesPanel.tsx`. The Set B fixture has no preferences tab, so 0 rows change there.

## The exemptions cell reader and the questions about the exemptions sheet (2026-11-20)

The build plan (3.1, 3.5, 5.1 and 13): an exemption and a placement are different, and an unclear or conflicting cell
is shown to Erin, never decided by a tab on its own.

- One cell reader, `scheduler/school_bundle.py read_exemption_cell`, reads the Students tab and every exemptions or
  placement tab. Its twin is `src/lib/exempt-cell.ts readCell` (the school master export's leave-alone test).
  `tests/fixtures/exemption_cell_vectors.json` holds the cases; `tests/test_exemption_cells.py` and
  `src/lib/exempt-cell.test.mjs` run both readers on them, and the node test also runs the Python reader.
- The grammar: an exempt word first (Exempt, Exempted, Waived, Waiver; trailing words allowed) is an exemption from
  the cell's requirement; a course number or a section key is a placement; "exempt from <course>" is an exemption
  (never a placement); two courses, a hold word (`HOLD_WORDS`: pending, see, note, or, take, ...), a question mark,
  Exempt with what looks like a section, a blank cell on a row that names the student, and anything else is unreadable.
  Both readers NFKC-normalize the cell and read any Unicode dash as `-` first, and match ASCII digits only.
- `merge_sheet_cells` decides what the build uses, per student and requirement (a term either-or set holding the
  cell's course, overlapping sets joined, else the course alone). An unreadable cell, or two sources that disagree
  (a source is one row of one tab: two tabs, or two rows of one tab), gives no mark and no exemption row for that
  requirement, and a question (`sheet_questions` in the convert answer). The cell's text is in that answer only, never
  in a warning and never stored.
- `applySheetAnswers` (and `scripts/live_setb.py apply_sheet_answers`) write an answer as Master marks. When the
  student's program lists one course L of the set (MS-DA, 90-777), the answer is written against L too: "exempt" marks
  L EXEMPT, and a course B of the set other than L writes `course_L = B`. "exempt" marks the exempt cell's course.
- The school master export takes the dataset's exemptions (`exemptCourses` in its context): an exempt-reading cell is
  a conflict only when the dataset still exempts the student from that column's course; one Erin answered "takes", or
  one naming another course of the either-or cell (`Exempt 90707` under 90711; review, 2026-11-21), is written over.
- Re-import reads the second-course-of-one-set rule on the rows that go through, worked out again with the clashes,
  so a row is never refused for a row that is itself refused.
- validate's `placement_impact` rows that differ with one listed course (MS-DA 90-777 against 90-711 letters) become
  one question per program and pair on Upload (`src/lib/sheet-questions.ts mapQuestions`). An EXEMPT mark under a
  member the program does not list gives such a row too.
- Storage: `terms/{t}/choices/sheet` (the questions, no cell text) and `terms/{t}/sheet_answers/{sha256(id)[:32]}`
  (Erin's answers), next to the choices, through the same route (`sync_sheet`, `set_sheet`, `undo_sheet`). A sync
  names the kinds it replaces: the convert sends the cell questions, the save of the checked data the map questions.
  The questions are one document: a sync whose list (the kept kinds and the sent ones) would not fit in 1 MiB less
  1 KiB by Firestore's size rules (`sheet-questions.ts sheetTooLarge`, `firestore-size.ts`) is refused in words
  before any write, the stored list kept whole (review of PR 170: two requests under the 1 MB cap used to add up to
  more and fail with Firestore's INVALID_ARGUMENT). Its short texts are cut before a character, never inside an
  emoji (`sheet-questions.ts cutText`; a cut inside an emoji used to make the sync a raw 500), and a lone half of a
  surrogate pair anywhere in the request is refused in words (round 7, `store.ts loneHalfIn`; round 6 dropped one
  from a text). Every action of the choices route does the same: an answer or an undo for a question id with a lone
  half, and a course choice's sync, pick or undo, is a 400 before anything is read or written (round 7: the choice
  actions answered a raw 500; and round 6: the answer's document is named by the
  sha256 of the id's UTF-8, which reads the half as U+FFFD, so an undo found the answer of a stored id with U+FFFD in
  that place and its log write failed, a raw 500). Upload's own sync of the map questions after a
  check says a refusal at once, where it says the other sync problems, and so does its time limit (no answer in 90
  seconds: "The server didn't answer in time; it may still have saved. Refresh to check."). Only a request that failed
  with no answer before then (offline, a dropped connection) stays quiet: Build syncs again. An answer is kept while the question's
  fingerprint is the same. Each request writes one chain entry
  (`data.import sheet_questions_synced`, `schedule.sheet_answers_set`, `schedule.sheet_answers_undone`). The answers
  are copied with a term and purged with it. `createRun` (engine) and Mark final are refused while one waits, read
  again inside their write transactions, so one another tab saves meanwhile still refuses them.
- `build-choices.ts datasetForBuild` writes the answers in as Master marks (`applySheetAnswers`) before the program
  picks, so the order is exemption, placement, Erin's answers, then a pick. `scripts/live_setb.py
  apply_sheet_answers` and `map_questions` are the Python mirrors the Set B figures are built with.
- The seed (`build-schedule-seed.ts settledGroups`, mirrored in `live_setb.py master_seed`): a letter whose own
  course's mark names another course is not needed (an answered map question writes `course_90-711 = 90-777`).
- `Dataset.sets_for` is the one definition of "an either-or set that applies to this student": the program's own
  groups plus a set where the program lists one member and the student's marks cross inside it (what an answered map
  question writes). Nothing a build requires reads it.

## Course picks saved under the old "which default" question (2026-11-21)

The owner: "Stop applying them" (the picks) and "Keep as optional override" (the Upload panel). A mark decides, never a
date: `store.ts setChoices` writes `override: true` on every pick it saves (only `itemId` and `pick` are read from the
request), and a stored pick without it was saved under the retired blocking question.

- `choices.ts`: `isOverride`, `splitDecisions`, `retiredItems`, `retiredReason`, `retiredLine`. `decisionApplies` is
  false and `applyChoices` writes nothing for a pick without the mark, whether or not its choice is still listed.
  `listedCourses` (review, 2026-11-21) says what an old pick's choice gives now: its first course when the program's
  curriculum lists two or more of its courses, else the one it lists, else no course (a Conflict-Sheets-only choice;
  decided 2026-11-23: the Curriculum map is the only source of requirements, so such a choice gives a course only with
  a pick on Upload or the cell added to the map, as the client guide says). Round 4: `choiceDefault` turns that into one
  of four kinds (first, one, none, and unknown before the checked data is loaded) for EVERY choice with no pick, and
  every line about such a choice is worded from it: the panel's title (`pendingHeadline` with `pendingCounts`), the
  line on the choice (`noDefaultWords`), `retiredReason` and `reopenReason`. Before, the title, the first paragraph,
  the convert banner, History's "Pick undone" row and the Dashboard's feed said every choice takes its first course,
  which a build does not give a choice found on the Conflict Sheets only. The banner, History and the Dashboard cannot
  tell the kinds apart, so they promise none.
- `store.ts getChoices` answers the overrides in `decisions` and the old picks in `retired`, so every page applies
  only overrides, a tab loaded before the change included; `getChoicesIn` (the room-decision write) reads overrides
  only. `createRun` and Mark final read no pick.
- A sync keeps an old pick while its choice is listed (counted `retired`, never `kept`); `undo` with `retiredOnly`
  (Upload's **Clear the old picks**) clears old picks only; a new term copies the overrides only
  (`term_created.meta.retiredChoicesNotCopied`). History and the dashboard read a `choice_set` row without
  `override: true` as an old pick.
- No Python twin: the engine reads only the placements `applyChoices` writes. Tests: `choices.test.mjs`,
  `build-choices.test.mjs`, `choices-retired-server.test.mjs` (the real routes) and `tests/firestore-rules.test.mjs`
  (a browser can neither read nor write `choice_decisions`).
- A run built before the change keeps the picks it was built with (Mark final checks a run against its own dataset);
  the next build drops them.

## Either-or cells: one requirement per program, and none left unseen (2026-11-22)

Two fixes from the review of PR 169, and one sentence about the saved exempt answer.

- **The saved exemption answer.** A build resolves the initiator's personal answer by program and set of courses,
  then writes it under the current workbook order into the immutable build dataset. A reorder keeps a consistent
  answer. A change in membership can prompt a new question. Conflicting saved answers prompt staff to choose before
  the build can save when an exemption is affected. See QUESTIONS.md, question 6.
- **One requirement per program and set of courses** (`school_bundle._groups_from_choices`). Map cells are matched by
  their order, so two programs that order a cell differently keep a group each. A program whose own map listed the
  same courses again in another order got a second group, and a student with no placement was placed in both courses.
  Now the cell listed first for the program is the requirement, and a later one adds nothing for it, neither a group
  of its own nor a place in another program's group of that order. The convert says so in a warning that names the
  program and both cells (`_same_courses_again`; group `either_or_repeat`, "Either-or requirement listed twice", a
  warning, never a stop). One warning per program and repeated cell. AIM and AIM-16 use their own block's order
  when they list the same courses. Each can use a joint block or inherit a requirement from the other program
  when its own block omits the set. Reconvert older uploads to apply this reading. Round 5 (review, 2026-11-22): it is read the same way
  wherever it is read for a build. `models.Dataset.groups_for` and its twin `final-check.ts groupsFor` give a program
  one group per set of courses, the one listed first, with its order and its programs; a later group with the same set
  is left out for that program only, so nothing is merged across programs (another program that has a group of
  those courses of its own keeps it). The engine, Mark final, the exempt question, the TBA question, preferences,
  units and the advisor's alternatives all read through them, so the build places one course for the cell, not both.
  The groups stay as saved. When the listing left out carries something the first does not, the build says so instead
  of choosing quietly: one warning per program and repeated cell (`models.repeated_groups_notes`, the facts in
  `Dataset.repeated_groups` / `final-check.ts repeatedGroups`) that names the listing read, any student whose pick is
  saved for the other listing only or differs from the first's (not read), and a saved exempt answer for the other
  listing that differs from the first's while a student of the program is exempt in the cell (not read; with none for
  the first, the build's exempt question asks for one). A warning, the way the convert says it, and not a question to
  answer: an answer is saved for the listing read, so the one left out would still differ and the question would
  come back after every answer. Converting the files again lists the cell once and ends the warning. On 12,000
  random terms of three generators, the 11,818 terms where no program reads a set twice build byte for byte as at
  58cdb5d; of the 181 where one does, 80 builds change, all for students of such a program: 11 students lose the
  second course of a repeated set, and 3 gain one, each a student whose pick was saved for the listing left out (the
  warning names it) and whose other cell shares the set's courses, so the build reads them as in questions 2 and 3
  (Mark final asks a person to confirm such a student). Set B and the synthetic school workbooks hold no repeated
  set and build byte for byte as at 58cdb5d. Tests:
  `tests/test_repeated_cell_dataset.py` and `src/lib/repeated-cell.test.mjs` on one stored fixture,
  `tests/fixtures/repeated_cell_dataset.json` (the two orders for one program, another program's own listing, a
  pick for the second listing only, and two saved answers that differ).
- **The build's last step** (`engine._list_unmet`). A cell's first course is held back while another cell is to give
  a course that meets both; the course was then skipped for everything else of the student that owes it, and a cell
  counted as settled by a released lock could be left with nothing. Such a cell ended with no course and no row, and
  Mark final refused the version. The last step lists every requirement that ended that way, under a reason that
  starts `requirement not met` (`engine.UNMET`; a Build page can store a clash in front of it, below), and places
  nothing. A requirement is read as Mark final reads it:
  `models.Dataset.requirements` is the twin of `final-check.ts requirementsOf`, and
  `tests/fixtures/either_or_vectors.json` pins both.
  - **A stopgap, not an answer.** It does what choice B of QUESTIONS.md questions 4 and 5 describes, before the owner
    has chosen. With the row, Mark final counts one unplaced request and no longer refuses such a version. Both
    questions stay open.
  - **The reason states facts only** (`engine.unmet_reason`; round 2). The courses that meet the requirement, that the
    build added none, and what is known for certain about why: which of them are alternatives to a course the
    student holds, so that adding one would be a second course of one requirement (every held alternative is named,
    `engine._taken_alternatives`); a locked row the build released for a clash and did not place again
    (`Schedule.released_locks`); a course the time limit left untried that the asked course was held back for; that
    the build gives only the first course of a cell nothing is decided for; the courses with no section the build may
    fill. It never says what a person can do. The first text did ("A person can add X in Review", "To switch, drop H
    and add X"), from two facts only, and Review refused it for a clash, a full room or a second held alternative.
    Whether a hand change is saved is Review's to say. It states no general rule either: "the build never gives two
    courses of one requirement" has open exceptions (QUESTIONS.md, questions 2 and 3).
  - **One line, one set of words** (round 3; round 4). A reason here is its own student's, and Needs attention
    shows the rows of one line with the first row's words. Two things keep a line true of every student under it.
    - The engine keeps every row whole (round 4). Round 3 cut the `requirement not met` rows of one course to their
      first sentence when their words were not all the same, a row kept from an earlier build included. That hid why
      on every row it cut (on 30,000 random builds, 4,865 of 20,407 such rows), and the table rule below does the job
      alone: on those builds, through `lockedStart`, the schedule op, `markReleasedUnplaced` and `groupProblems`, no
      line showed a student under `requirement not met` words that are not their own and no two lines shared an id.
      The step only adds rows, so a row kept for a student outside a one-program build is never changed (the cut had
      changed 12 such rows on those builds).
    - The Build pages. A locked row they released for a clash that comes back as such a row gets the clash in front
      and nothing after: `"{from} from the Master sheet clashed with {clashWith} ({overlap}) and was not kept; {the
      engine's reason}"` (`build-schedule-seed.ts markReleasedUnplaced`). Before, the page also added "Sections of X
      that fit this student's week: …" after it. That line reads the week and the times only, so it could name a
      section Review refuses as a second course. And the clash in front moved the engine's words about 100
      characters back: two rows that differed at character 140 agreed for 200 once stored, and one line showed the
      second student under the first one's words. Such a row is left out of the warning that counts the released
      rows in needs attention. That warning counts the rows whose line names the sections that fit apart from the
      rows whose line says no other section fits ("…: 2 with the sections that fit named, 1 with no other section
      that fits the student's week"); it had said "with the sections that fit named" of both kinds, and on the
      review's random builds most builds that showed it had no row that names a section (`releasedWarnings`).
    - The table. `problems.ts groupProblems` puts two such rows on one line only when their whole reasons agree.
      A long one's id is its first 188 UTF-16 units (187 when the 188th and 189th are the two halves of one emoji,
      round 7: the id held half of it, Firestore stored U+FFFD there, and the line never showed as acknowledged) and
      a digest of the whole reason (`problem-id.ts unplacedProblemId`), which is also the id the server checks an
      acknowledge against; an acknowledge whose id holds a lone half is refused in words. This is the part that
      holds whatever stands in front: two first sentences can name different courses, past any count of characters.
      Round 6: every reason longer than 200 UTF-16 units gets that id, not only "requirement not met" ones. Two
      released rows of another kind (the clash in front, then the seats) agreed for 223 characters on the review's
      random builds, so they shared an id and a line, one student under another's words, and an acknowledgement of
      one accepted the other. A reason of 200 units or fewer keeps the id it had. A saved run's
      acknowledgement of a long row of another kind, made before this change, names its first 200 characters, so it
      no longer matches the row, and the row asks again once.
  - **The suggested fix is fixed** (`webapi.UNMET_FIX`, "Left for a person. The build adds no course for this
    requirement."; `webapi.UNMET_SAVED_FIX`, "Left for a person. The saved change added no course for this
    requirement.", on a row a saved hand change wrote): no search, and no advice. The search reads seats and clashes
    only, so it could offer a section of a course Review refuses as a second course.
  - **Which course the row is under is a rule, not a promise.** The first course with a section the build may fill
    that is no alternative to a course the student holds; when every such course is one, the first of them; with no
    such section, the first course that is no such alternative, else the first.
  - **A hand change reads the student as Mark final does** (round 4). Once Review's move op has made a change, it
    reads that one student by `Dataset.requirements` (`overrides.reconcile_requirements`; the TS twin
    `advisor-scope.ts reconcileRequirements` runs in `applyChange` for one checked change on the server's own path,
    `edits.ts applyCheckedChange`). A row of the student that lists only requirements they hold a course of goes,
    whatever wrote it; a requirement still with no course and no row gets a row whose first sentence ends "and had
    no course for it when a change was saved." (`engine.unmet_saved_reason`), then only the sentences about held
    alternatives: facts true when the change was saved, and no advice. Every other student's rows go back byte for
    byte (the op used to run `mark_missing_as_unplaced` over the run's whole scope, so one student's change could
    list another student's course). The save gate (`store.ts checkEdit`) takes a row of the named student going
    when the reconcile takes it out (`reconcileTakesOut`) and refuses a new row of anyone else. This ends the two
    known limits pinned before: a row stayed as the build wrote it after a person met its cell with another course
    (Mark final counted it as an unplaced request until the next build), and a hand switch could
    leave another cell the dropped course met with no course and no row (question 4: from 90-819 to 90-713), which
    Mark final refused. `overrides.validate_schedule` and `mark_missing_as_unplaced` read the requirements the same
    way (`overrides._owed`): a cell with a pick is met by any of its courses, so the export pre-flight's
    "Assignments match the dataset" no longer calls a pick missing after a switch to another course of its cell
    (the Export page held Mark final back for it while Mark final found nothing missing). A batch
    (Ask's Apply, Review's room fix and its swap with another student, Results' drop: `assistant-plan.ts
    applyAssistantActions`) is not read this way; until round 9 its rows stayed until the next build or a change to
    that student through the move op (round 9 reads it for the rows it makes untrue, below).
  - **Round 5 (review, 2026-11-22): every "requirement not met" row of the changed student is true, and the rows the
    reconcile writes offer nothing Review refuses.** (The heading said every row of theirs is true and none offers
    what Review refuses. Neither held: a kept row could still name a section they no longer hold, and a kept row's
    search could offer a course Review refuses. Round 6, below, ends the second and part of the first.)
    Two findings of the round 4 review. (1) The reconcile took a row out only when every requirement holding its
    course was met, but a "requirement not met" row's words name one requirement. A change that met that one while
    another requirement holding the course was still owed left the row word for word and false ("still needs 90-713
    or 90-812" of a student holding 90-812; "alternatives to 90-819, which the student already takes" after 90-819 was
    dropped), and the other requirement was named nowhere. Now such a row goes when it is not true of a requirement
    the student has no course for: the courses it says they still need are exactly that requirement's, and its
    sentences about held courses are the ones true now (a build's row keeps what it says after them: a released lock,
    an untried course, the default, a course with no section). Every requirement with no course then gets a row
    naming it, unless a true row names it already or another row (a seat, a clash, the time limit) is under a course
    of it. A student has one row a course, so requirements with fewer courses are read first; when every course of
    one already has a row naming another, none is added and those rows list it (on 12,820 random changes from the
    review's generators, 28 of the 40,699 requirements left with no course; 22 of those 28 could not be named with one
    row a course while the rows kept stay). (2) A drop, move, add or swap that was no switch ran `mark_missing_as_unplaced`
    and wrote "dropped by a manual change" first, each with a search for its fix, which could offer a second course
    of one requirement ("90-706 A has no conflict; assign it in Review") that Review then refused. Now the move op
    writes neither: every row for what a change leaves with no course is the reconcile's, facts only, no search. Any
    other row of a requirement with no course, under a course Review refuses the student now, goes too (its search
    would offer that course); a row the time limit left stays. A revert that takes a placement back (`edits.ts
    unplace`) reads the student the same way. On the same 12,820 changes: 0 false rows, 0 rows under a course Review
    refuses, 0 new rows that are not the reconcile's, and every requirement placed or listed; at 58cdb5d the same
    terms (12,797 changes accepted there) gave 849 false rows, 1,803 rows under a course Review refuses, 7,481 new rows that were not the
    reconcile's, and 1,257 requirements listed only by rows naming others. The TS twin answers the
    Python one on every input (12,820 real and 25,640 mutated), and the save gate takes every one.
  - **Round 6 (review, 2026-11-22): a held row that says the student holds what they no longer hold goes, and no fix
    offers what Review refuses.** (Round 7, below, takes out the other rows that say so: a seat or clash row that
    names as its blocker a section the student no longer holds.) (1) The build's "already has an alternative: H A, an alternative to K in the files, is
    already placed (locked) ... To switch, drop H A and add K in Review." row stayed word for word once a change
    dropped H or moved it to another section, so it was false, and as a row under a course of the cell the change
    left with no course it kept that cell from a row of its own (the review's random changes: 230 such rows, and 2
    of the released row's "the files give this student X"). Now every row whose words say the student holds a section
    or course (those two and the fire limit's "H A ... is already placed (locked); add K by hand only if ...") goes
    once that is not true (`overrides.held_claim`, TS `advisor-scope.ts heldClaim`, read by the save gate too), and
    the add step names the requirement with its facts-only row. Such a row that was still true stayed as it was, word
    for word (until round 7, below: one under a course of a requirement with no course, or with advice Review refuses,
    goes too). (2) A row the reconcile keeps could keep a fix that offers what Review refuses: "96-701 A has no
    conflict; assign it in Review" once the student took 96-702 of the same cell (10 such rows on the review's
    41,666 changes, the same at 58cdb5d). Now a course Review refuses the student whatever the section (exempt from
    it, or a second course of one requirement with a course they hold: `overrides.review_refuses`, the move op's own
    check) gets the plain fix, "No single move frees a section", on every row, built or kept, and so does a row the
    TBA answer left out. On the 49,341 of 58,000 random builds with no repeated cell (the round 5 and round 4 reviews'
    generators and `tests/reconcile_cases.py`; round 5 reads a repeated cell once, on purpose) the only change against
    the same builds before it is in those fixes: 29,863 of them, each on a row whose course Review refuses, now the
    plain fix; assignments, rows and warnings are byte for byte the same. Not every row a change kept was true: a
    build's row about a seat or a clash kept its words, and they could name as the blocker a section the change just
    dropped ("A full (1 / 1), blocked by 90-704 A (locked)" after 90-704 A is dropped), and such a row, or a row about
    a cell marked "neither" or a course with no section, listed a requirement the change left with no course in place
    of a row of its own (a limit in round 6; round 7, below, takes out a row that names a dropped section as its
    blocker). On 10,000 random terms through
    the move op (the review's harness: 14,058 builds, 41,540 changes accepted and 37,851 refused): 0 rows that say the
    student holds what they do not, 0 fixes the move op refuses when it is done (28,959 sections to assign and 20,917
    moves done after changes, 216 and 8,272 after builds), 0 among the 224,670 other fixes that offer their course (an
    unlock, a seat to ask for, a section to place by hand) whose course the move op refuses as exempt or as a second
    course, the fixes that changed (6,825 on builds, 10,847 after changes) each for a course Review refuses, and every
    requirement placed or listed. Kept rows named a section the change dropped as a blocker 16,345 times, and 525
    changes left 584 requirements listed by another row (378 a seat row, 111 a clash row, 30 "neither", 16 a true
    "already has an alternative" row, 15 no section, 28 only by rows of other requirements, 6 by two kinds). The TS
    twin answers the Python one on every input (41,540 real and 83,080 mutated, among them held rows true and false,
    with and without a clash in front), and the save gate takes every change.
  - **Round 7 (review, 2026-11-22): a held row advises only a switch Review takes, a requirement whose only rows are
    held rows about another gets its own row, and a change takes out a row that names a dropped section as what
    blocks it.** (1) The build's held row ended "To switch, drop H and add K in Review." whether or not Review took
    it: on 78,000 random builds of six generators at 039248a, 6,761 of 20,276 such switches done through the move op
    were refused (K a second course of one requirement with a course the build gave the student, or every section of
    K meets one of the rest Monday to Thursday), and so were all 84 of the fire limit's "add K by hand only if this
    student should take both". Now the build reads each held row on its end state (`engine._settle_held_rows`, by
    `validator.switch_refused`, the move op's rules: exempt, a second course of one requirement, a Monday to Thursday
    clash): the switch is written only when Review takes it, and the fire limit's row states its facts. Two held rows under one course (a required course held back and a fire limit
    row of it) are each read. (2) A held row is about the requirement that holds both its course and the course it
    names. On the same builds 11,419 requirements with no course were listed only by held rows about another
    requirement (the review's case: "90-701 was not added: 90-703 A ... is already placed" as the only row of
    (90-701; 90-702)). Now the build's last step gives each such requirement a row of its own, worded as its other
    rows are, under a course of it with no row, or in place of a held row when every course has one
    (`engine._list_unmet`, its second pass); a definite course and a pick of it whose rows say the same words share
    one row. (3) After a change, the reconcile takes out a kept row of the changed student that names, as what blocks
    its course, a section they no longer hold (`overrides.named_blockers`, TS `advisor-scope.ts namedBlockers`: every
    `blocked by` list of a seat or clash row), a true held row under a course of a requirement they have no course
    for (round 5's reading, back), and a held row whose switch Review refuses now; the add step names each requirement
    left with no course. Rows about other students' sections or seat counts are not read: another student's change can
    leave those out of date. The save gate (`store.ts checkEdit`) takes out the same rows. On the same 78,000 builds,
    against the same builds with only the seat fix (below, under Known ceilings): placements are byte for byte the
    same, 5,646 held rows lost a switch Review refused, 78 fire limit rows lost their advice, 4,108 held rows gave way
    to their requirement's own row, 7,246 requirements got a new row, and nothing else changed. Each of the 10,528
    switches a row still names is taken by the move op. No requirement with no course is listed only by held rows
    about another; 2,348 of the 815,957 are listed only by another requirement's "requirement not met" row under a
    course both hold (the last step writes one row a course, so such a row lists both, as since round 4, unchanged),
    and 34 more by such a row and a held row about another. On 12,800 random terms through the move op (fixer E's
    10,000 and the round 6 review's 2,800: 17,972 builds, 53,010 changes accepted and 48,469 refused): 0 held rows
    that advise what Review refuses, after a build or a change (6,278 named switches done through the move op, every
    one taken), 0 kept rows that name as a blocker a section the student no longer holds (16,345 on fixer E's run in
    round 6), every requirement placed or listed (Mark final in both languages), and no other student's row changed. A
    change left 788 requirements with no course and no row of their own, each listed by another row under a course of
    it (302 a seat row, 88 a clash row, 5 both, 19 "neither", 13 no section, 132 another requirement's row, 229 that and
    one of the others; none a held row, 16 in round 6). The TS twin answers the Python one on every input (53,010 real
    changes and 106,020 mutated; `namedBlockers` on 677,602 rows and `switchRefused` on 72,699 switches, each on the
    week it was read on), and the save gate takes every accepted change and each of 6,696 reverts.
  - **Round 8 (review, 2026-11-23): no build row says a student holds what they do not, a change never drops the row of
    a course nobody owes, the Build pages send the rows as they are, and the last step is linear again.** (1) A released
    row ("the files give this student X in the same requirement, so the locked K row (left to the scheduler for a clash)
    was not added") kept its words when the build ended without X (no section, no seat, or a repair took the student off
    it), so it said the student held a course they did not, and the first change took it out (round 6's `held_claim`).
    Now the build reads it on its end state (`engine._released_words`): while the student holds X it stays; else it is
    the own "requirement not met" row of the first requirement with no course whose row would name K among the courses
    it still needs, under K; else it names the course of K's cell the student holds; else it is K's own row, as a
    request of its course (the engine's words for its sections now). K keeps its row in every case, in its place, and
    nothing is placed. Such a requirement row is about its own requirement only (`_State.req_rows`), so another
    requirement whose rows are all about others still gets its own from the second pass of `_list_unmet`, as at be13ce6.
    On 26,000 random builds of eight generators (fixer J's `j2ab.py`: be13ce6's last two steps and this tree's on the
    same state): 918 such false rows are gone, 787 builds differ, and each changed row is one of them in its place (779
    requirement rows, 8 of them the requirement's own row moved there from another course, 133 rows of the request and 6
    that name the course held); no other row changed. The build-time checks of the change harness on 8,408 builds of
    five generators, against be13ce6: 0 new findings, 298 false rows and 146 requirements whose only row was one of them
    gone, and the 7 requirements listed only by another requirement's row and a held row about another the same 7 as
    before (round 7's limit). The round 7 review's `falsecell.py`: every released row names a course the student holds
    (27 and 124 on the held and switch generators; 36 and 250 did not at be13ce6). (2) Round 7's rule 2 took a kept row
    of a course no requirement owes out once the section it named as the blocker was gone, and nothing took its place
    (60 such rows on the round 7 review's changes): an elective the office locked, released for a clash, was then
    neither placed nor listed. Now a change never takes such a row out: once it names a section the student no longer
    holds, says they hold what they do not, or advises a switch Review refuses, it says what the engine writes for that
    request on the week now (`overrides.request_reason`, TS `advisor-scope.ts requestReason`), and the save gate
    (`store.ts checkEdit`) refuses a save that drops one. (3) The Build pages released one of two clashing locked rows
    themselves and sent it unlocked, so the engine took it for an ordinary row: an elective the office locked was
    neither placed nor listed. Now they send every row still locked (`build-schedule-seed.ts lockedStart`); the engine
    releases the same row by the same rule and asks for it as a request of its own course (one in an "either, fill by
    seats" cell is asked for with that cell), and the page puts the clash in front of the row that comes back. The
    sentence after the engine's words states facts only (`fitLine`: "Sections of X that fit this student's week: ..." or
    "No other section of X fits this student's week."; the old "move one of the clashing courses instead" named no move
    Review would take), there is none on a row of a course Review refuses the student, and the engine's own warning
    about the release is not shown next to the page's. A saved change reads the locked row such a row says it clashed
    with as a blocker, and the sentence again on the week it leaves. Against the old path on the same engine (fixer J's
    `j6ab.py`, 2,131 builds with a released row on the held and switch generators): 714 released rows of a course nobody
    owes, neither placed nor listed before, are placed (216) or listed (498); 1,067 of an owed course, neither placed
    nor listed before (another course met their requirement), are placed (189) or listed (878); 22 move between placed
    and listed (17 placed now, 5 listed now, where another released row of their cell is placed first); 336 have no row
    of their own, each in an "either, fill by seats" cell asked for as a whole; and 995 other placements in 333 builds
    differ, as the seats those rows take shift. (4) The save gate does not yet refuse a save that leaves the changed
    student a requirement neither placed nor listed: each save that goes through the move op or `applyChange` lists
    every requirement it leaves with no course (Review's move op, `applyChange` for an approval, an advisor's edit, one
    Ask proposal through the changes route, which no page calls, or a revert's move back, and a revert's unplace;
    fixer J's harness below ran that stricter gate on every one and it refused none). A batch does not (round 9
    review: the staff Ask's Apply, the check's suggestion, Review's room fix and its swap with another student and
    Results' drop post a batch, and `applyAssistantActions` reads no requirement, so an Ask switch can leave the other
    cell of the dropped course neither placed nor listed; the harness ran no batch). And
    three tests post such a save to the versions route the way a client may and pin that it is taken
    (`move-back-lock.test.mjs`, `room-save-question.test.mjs`, `build-keeps-placements.test.mjs`), so that gate waits
    for a decision. (5) The second pass of `_list_unmet` read every row of the build twice for each requirement it
    looked at: 4,500 students and 17,960 rows took 22.65 s, past the build's time limit (0.08 s at 039248a). It reads
    each student's rows once: 0.09 s, with the same rows on 108,000 random builds of eight generators (1,160,591 rows;
    the step took 35.5 s on them in all, 11.7 s now), and `tests/test_list_unmet_work.py` counts its reads. On 4,800
    random terms through the move op (fixer J's harness, five generators: 6,716 builds, 19,413 changes accepted and
    18,630 refused): the save gate takes every accepted change, 3,633 advisor moves and adds, 3,630 advisor switches and
    2,270 reverts; the TS twin answers the Python one on every input (19,413 changes and 38,826 mutated, 255,778 rows,
    96,600 of them with blockers); 0 rows that say the student holds what they do not; 0 kept rows that name a section
    the student no longer holds; every held row's switch done through the move op is taken (1,784 after builds, 2,983
    after changes); 135 rows of a course nobody owes rewritten by a change, each the engine's words for its request, and
    none dropped; on the Build pages' path, 4,853 released rows in 2,551 builds: 1,222 placed again, 3,258 listed and
    373 asked for with their cell, none dropped, and each of the 2,224 sentences after a row true of the week the engine
    left. A change left 411 requirements with no course and no row of their own, each listed by another row under a
    course of it (round 7's limit). Set B builds byte for byte as at be13ce6 (3,761 placed, 9 rows), and the engine
    places as at be13ce6 (7,000 builds of six generators compared one by one: 0 differ in a placement; 254 differ in
    rows, each as above, and 3 in the seat warning, which counts one more request where a released row is now its
    request's own "no seat" row). Left as round 7 wrote it: a change that changes nothing still takes out a true held
    row under a course of a requirement with no course and writes that requirement's own row (on 2,000 builds of the
    held generator: 1,366 held rows and 25 released rows, 2 of them rows that name the course held), as it takes out
    1,666 other build rows by the rules of rounds 4 to 7 (among them 1 released course's own row, under a requirement
    with no course, of a course Review refuses the student), and adds 1,021 rows; it is not decided which reading a
    build should follow.
  - **Round 9 (review, 2026-11-23): a row that calls a section free is read again, a released lock the build never
    tried says so, a batch keeps no row it made untrue, and a change reads the term's TBA answer.** (1) A row of a
    course nobody owes that said "section B is free now" (round 8's rewrite) kept those words after the student's next
    change made B clash or fill (the round 8 review: 53 of 12,843 accepted changes on its adv generator, 11 of 12,516
    on held). Now a change reads such a row again (`overrides._free_now_false`, TS `advisor-scope.ts freeNowFalse`):
    once a section it calls free meets the student's week Monday to Thursday, has no seat or is no section the build
    may fill, a row of a course nobody owes says the engine's words for the request now (`request_reason`), and a row of
    a required course goes, as one that names a gone blocker does, and its requirement gets its own row. The save gate
    takes it the same way. On the round 8 review's end-to-end harness (`e2e2.mjs`: the Build pages' path, then up to six
    move-op changes a build; adv and held, seeds 0 to 2,999, from the head and from the Master sheet): 0 such rows (67
    and 13 before, on 53 and 11 changes), the TS twin and the save gate take every one of the 12,843 and 12,516
    accepted changes, `applyChange` agrees on 7,018 and 6,660, no row of a course nobody owes is dropped (754 and 201
    rewritten), and the released rows are placed, listed or asked for as before (9,238 and 6,210). (2) When the files
    give the student another course X of a released lock K's requirement and X ends unplaced, the build never tried K,
    but round 8's row gave only K's sections ("section C is free now") and the Build pages' warning counted it as
    "could not be placed in another section". Nothing is placed differently: the row now says first "the files give
    this student X in the same requirement, which the build did not place, so the locked K row (left to the scheduler
    for a clash) was not tried in another section; ..." (`engine.released_not_tried_reason`), and the Build pages
    count such rows on a line of their own (`build-schedule-seed.ts releasedWarnings`; `NOT_TRIED` marks them). Whether
    the build should try K is QUESTIONS.md question 15: 229 such rows on 18,000 builds of three generators, and 83 on
    the Build pages' path over 10,142 builds with a released lock, each of which round 8's warning counted as not placed
    in another section; now no warning line miscounts. (3) A batch (the staff Ask's Apply, the check's suggestion,
    Review's room fix or its swap with another student, Results' drop) was saved as `applyAssistantActions` left it,
    and no row was read: a row that named a section the student had left, or a "requirement not met" row of a
    requirement the batch met, stayed. Now the versions route reads each student a batch changed
    (`advisor-scope.ts reconcileBatch`; its Python twin `overrides.reconcile_batch` is what the check's score applies,
    so the score counts the rows the save keeps): a row that is not true now goes as the move op's reconcile takes it
    out (one of a course nobody owes is rewritten), and a requirement such a row listed gets its own row when no other
    row lists it. A true row stays (QUESTIONS.md question 12 asks which reading should win), and no row is written for
    a requirement the batch leaves with no course and no row (question 13). An Ask undo puts rows back and is not read.
    On 10,752 random batches saved on three generators (`batch_h.mjs`: Ask moves, places, drops and switches and swaps
    of two students, through the real `applyAssistantActions` and the server's clash, exemption and second-course
    gates): the old path kept 6,881 untrue rows of the changed students, the new one 0; the Python twin gives the same
    rows on every batch; no requirement the batch's rows listed is left unlisted; no other student's row changes; and
    the batches left 4,138 requirements with no course and no row (3,750 after a drop, 388 after a switch). (4) Round
    8's point (4) said every save of the app lists every requirement it leaves with no course; a batch does not, and
    that sentence is corrected above. (5) The reconcile reads the term's TBA answer (the move op's
    `settings.place_tba`, the save gate's `run.settings.placeTba`), so in a term that answered "no" a row it rewrites
    calls no section with no set time free and names it as not used, as the build does. An advisor's change
    (`edits.ts applyCheckedChange` to `applyChange`) does not pass the answer yet, so on that path such a section is
    still read as one the build may use, and the client guide says so. Placements are as at be13ce6 (7,000 builds of six
    generators compared one by one: 0 differ). Every row that differs from round 8 is a never-tried K with the new
    words in front of the same words (38 rows), and 3 builds' seat note (`webapi.locked_full_note`, which counts rows
    that start "no seat") is back to be13ce6's, since such a row no longer starts that way. Set B builds byte for byte
    as at be13ce6 (3,761 placed, 9 rows). On 2,000 builds of the held generator a change that changes nothing now takes
    out 1,669 other build rows (1,666 at round 8): the 3 more are never-tried rows that call free a section with no set
    time that is full by the move op's count.
- Tests: `tests/test_exemption_edges.py` (section 13 for the last step: the words on each case, the four cases Review
  refuses, the rows of one course whose words differ, a row kept from an earlier build, a held alternative that only
  a crossed Master mark makes one, the switch of question 4 and question 5's row once its cell is met by hand, a
  saved change on its own, a run over random terms that checks every sentence of every row against the build's own
  result and the move op, and one over random hand changes that checks every accepted change as Mark final reads
  it; `tests/reconcile_cases.py` makes those changes; the tests named `…another_order…` and `…aim_and_aim_16…` for
  the convert),
  `tests/fixtures/either_or_vectors.json` (`requirements`, read by both languages),
  `src/lib/unmet-requirement.test.mjs` (the engine's op and the Mark final gate on one case per question, on the
  switch of question 4 by the move op and by `applyChange`, and the Build pages' own steps on a released Master
  letter: `lockedStart`, the op, `lockedOutcome`, `groupProblems` and the move op), `src/lib/reconcile-parity.test.mjs`
  (the same random hand changes read by `final-check.ts`, the TS twin on every input the Python one was given, and
  the save gate), `src/lib/build-schedule-seed.test.mjs` and
  `src/lib/build-schedule.test.mjs` (nothing is put after such a row) and `src/lib/problems.test.mjs` (one line only
  when the whole reasons agree, and the id). Round 6: `tests/test_exemption_edges.py`
  `test_a_held_alternative_row_goes_once_a_change_makes_it_false_and_stays_while_it_is_true`,
  `test_held_claim_reads_each_engine_row_that_says_the_student_holds_a_section_or_course` and
  `test_no_fix_offers_a_course_review_refuses`, and the same held rows in `src/lib/reconcile-parity.test.mjs` with
  the save gate (round 7 changed what those three expect, on purpose: after a change, a true held row under a course
  of a requirement with no course goes, and a row of that requirement's own names it). Round 7:
  `tests/test_exemption_edges.py` `test_a_held_row_writes_its_switch_only_when_review_takes_it`,
  `test_the_fire_limits_held_row_states_its_facts`, `test_two_held_rows_under_one_course_are_each_settled`,
  `test_a_definite_course_and_a_pick_of_it_get_one_row_of_their_own`,
  `test_a_requirement_whose_only_row_is_a_held_row_about_another_gets_its_own`,
  `test_named_blockers_reads_every_blocked_by_list` and
  `test_a_change_takes_out_a_row_that_names_a_section_the_student_no_longer_holds`; `tests/test_engine.py`
  `test_a_repair_that_lands_a_pick_on_a_course_the_student_holds_gives_the_replaced_seat_back` and
  `test_every_ghost_seat_term_builds_with_every_load_the_seats_really_taken` (five random terms in
  `tests/fixtures/ghost_seat_terms.json`, each load checked after every add, remove and restore); and three tests in
  `src/lib/reconcile-parity.test.mjs` (`namedBlockers` on the Python twin's strings, the same change through
  `applyChange` and the save gate, and `switchRefused` / `refusesCourse`). Round 8: `tests/test_exemption_edges.py`
  `test_a_released_row_never_says_the_student_holds_a_course_they_do_not`,
  `test_a_released_row_names_the_course_held_or_becomes_the_requests_own`,
  `test_a_released_row_made_a_requirements_own_row_lists_only_that_requirement`,
  `test_a_change_never_drops_a_row_of_a_course_no_requirement_owes` and
  `test_a_change_reads_a_build_pages_released_row_again`; `tests/test_list_unmet_work.py` (the last step's reads of
  the rows grow with the rows, not faster); two tests in `src/lib/reconcile-parity.test.mjs` (the same two changes
  through the TS twin and the save gate) and two in `src/lib/build-schedule-seed.test.mjs` (nothing after the clash
  on a course Review refuses; the engine gets the released rows locked). Round 8 changed what these expect, on
  purpose: `test_no_fix_offers_a_course_review_refuses`,
  `test_held_claim_reads_each_engine_row_that_says_the_student_holds_a_section_or_course`,
  `test_the_reconcile_keeps_a_true_row_whatever_wrote_it_and_takes_out_one_review_would_refuse` and
  `test_named_blockers_reads_every_blocked_by_list` with their TS cases in `src/lib/reconcile-parity.test.mjs` (a row
  of a course nobody owes stays with true words; a Build page's clash names a blocker), the Build pages' path in
  `src/lib/unmet-requirement.test.mjs`, three tests in `src/lib/build-schedule.test.mjs` (the released letter goes to
  the engine locked) and the lines in `src/lib/build-schedule-seed.test.mjs` (facts only). Round 9:
  `tests/test_exemption_edges.py` `test_a_change_rewrites_a_row_that_calls_a_section_free_once_it_is_not`,
  `test_a_change_reads_the_terms_tba_answer_when_it_writes_a_requests_words`,
  `test_a_released_lock_the_build_never_tried_says_so` and
  `test_a_batch_takes_out_the_rows_it_made_false_and_keeps_every_true_one`; five tests in
  `src/lib/reconcile-parity.test.mjs` (the same cases through the TS twin and the save gate, the batch twin on every
  random change of `tests/reconcile_cases.py`, and a hand batch and Ask's Apply through the real versions route) and
  one in `src/lib/build-schedule-seed.test.mjs` (a never-tried row is counted on its own warning line). Round 9 changed
  what `test_a_released_row_names_the_course_held_or_becomes_the_requests_own` expects, on purpose: the never-tried
  words in front of the row.

## The validator (2026-11-09)

One place answers "may this placement stand?", with a pass / fail and stable reason codes. Every write path asks it;
none keeps its own copy of a rule.

- `scheduler/validator.py` is the authority: `check_placement` (one student into one section) and `check_schedule`
  (a whole schedule), each returning a `Verdict` of `reasons` (blocking) and `notes` (allowed, worth saying). The
  engine's placement, repair and rebalance, `overrides.py` (the Python move ops), `metrics.py` and `exports.py` call
  its primitives (`clash`, `clashing`, `has_seat`, `within_max`, `seat`, `locked`, `exempt`, `section_loads`).
- `src/lib/validator.ts` is its twin for the save gate in `store.ts` `createVersion` (Review's move / swap / add, an
  Ask batch): `saveClashes`, `saveSeats`, `checkSave`, `checkPlacement`. It composes the pinned rules already in
  `final-check.ts`, `over-max.ts` and `capacity.ts`; the API's answers are unchanged.
- `src/lib/validator-parity.test.mjs` runs both on the same cases and fails if the codes or a verdict differ.
  `tests/test_validator.py` has a test per rule and holds the engine's final Set B schedule against `check_schedule`.

| Code | Blocks? | Meaning |
|---|---|---|
| `unknown_student`, `unknown_section`, `wrong_course` | yes | the request names nothing real; the check ends there |
| `clash_mon_thu` | yes, always | a Monday-to-Thursday overlap with another of the student's sections (same half of the term) |
| `over_room` | yes; a person's policy can allow it (`staff_policy(confirm_room=True)`); the move op and a person's own save pass it once the room is confirmed (2026-11-20) | a room with known seats is full at a moment the section meets there (everyone in it then; a tie with the max reads as the room since 2026-11-09), or the room's own seats once a build raised the section to them |
| `over_max` | yes, confirmable | the section max is reached while its rooms still have a seat (or its room's seats are unknown: the sum of the maxes) |
| `locked` | yes | the placement is locked (a Master-sheet row or a person's lock); on a save, a Master-sheet lock moved asks by pair |
| `exempt` | yes, never confirmed | the student is exempt from the course and holds no section of it yet |
| `second_alternative` | yes, never confirmed (2026-11-20) | the student holds no section of the course yet and already takes another course of an either-or set that applies to them (`Dataset.sets_for` / `final-check.ts setsFor`) |
| `friday_overlap` | no | a Friday overlap: allowed, counted |
| `time_tba` | no | the section has no meeting time yet |
| `past_max_within_room` | no | a seat past the max inside the room's seats (the capacity rule above) |

`Policy` says who is asking. `STRICT` (the engine, the later repair search) blocks every blocking code.
`staff_policy()` is a person's own move: their own lock becomes a note, and `confirm_over=True` (a section the person
confirmed by key) turns `over_max` into a note. No person's policy allows `clash_mon_thu` or `exempt` (2026-11-09), or
`second_alternative` (2026-11-20).
`Policy.allow_over_room` is for reading a whole schedule as it stands (`check_schedule` on a build whose Master rows
are already past a room, or a run stored before 2026-11-10 that the old "Allow seats over the max" switch seated past
rooms) and, since 2026-11-19, for a person who confirmed that room: `staff_policy(confirm_room=True)` turns
`over_room` into a note. It is off by default and `confirm_over` never sets it. Since 2026-11-20 the move op passes
it when the request carries `confirm_over_room: true`. The
TypeScript twin is the same: `saveSeats` takes `confirmedRooms` (each room as its label and the numbers shown,
"HBH 1002 · 95-703 A 4/3": `validator.ts roomPushKey`, read by `capacity.confirmedRoomsOf`, up to 300 characters,
never the section-max keys). A person's own save passes it: `store.ts createVersion` (a hand edit or batch, an undo, a
restore, Ask's Apply), `store.ts restoreRun` and `edits.ts undoAskVersion`. A single checked change sets
`VersionOpts.roomsHard` (`edits.ts actOpts` and `revertOwnVersion`) and passes nothing, so it is refused. A
re-import and both build gates still refuse a room past its seats
(`src/lib/validator-parity.test.mjs` holds the two sides equal; `src/lib/room-save-question.test.mjs` and
`src/lib/save-gates.test.mjs` pin each path). `Policy.allow_over_capacity` is the confirmation past a section's max; it is not the
retired build setting of the same name.

The save gate (`store.ts createVersion`), in order: the clash check (`saveClashes`), the exemption check (`saveExempt`:
only pairs the save adds; not for the Ask undo, which puts rows back as undo and restore do), the room check
(`saveSeats`' `over_room`: asked with `pushed` until `confirmOverRoom` names every room with its numbers at the
commit; refused under `roomsHard`), the Master-lock warning (`saveMasterLocks`, 400 `master_lock` with the
pairs until `confirmMasterLocks` names them; undo, restore and the Ask undo are not asked; a single checked change, such
as an approved request, an advisor's own edit or revert, or one Ask proposal, records the pairs as confirmed by its
own act, with no dialog), then `over_max` by key. Right after the exemption check comes the second course of one requirement
(`saveSecondAlternative`, 2026-11-20: only pairs the save adds; a switch adds none; 400 `second_alternative` with
`pushed` "aid|course|held key", never confirmed; not for the Ask undo, an undo or a restore, which put back an
earlier state). A re-import (`createRun`) runs the same check, and so does the Python re-import preview
(`webapi.op_reimport`) and the move op (`op_apply_move`; its preview notes "Already takes 90-711 (90-711 A). Choosing
this switches: 90-711 is dropped." and never rates such a section Best fit). Mark final lists the students already in
two (`secondAlternativePairs`) and asks once (`confirmSecondAlternative`), never a block. The room comes before the Master-sheet question so nobody is asked
"Move it anyway?" about a save the room then stops (PR review). Undo and restore get the room check alone
(`roomPushes`), and so does `restoreRun`, for every run (2026-11-10). A run stored with the old "Allow seats over the
max" switch on (`settings.allowOverCapacity: true`) used to be exempt, then was refused in its own words. Since
2026-11-20 it is asked the same question as any other run ("… Restore anyway?"), and
`validator.ts overRoomOldSwitchMessage` and `store.ts restoreRoomRefusal` are gone.

The browser's one helper for these questions is `api.ts withConfirms`. It saves with nothing confirmed, and when the
server answers with a confirmable code and `pushed` (`over_capacity`, `over_room`, `master_lock`) it shows the
server's own words in a dialog and sends the save again with exactly those keys in that code's field. An answer with
no `pushed` is a refusal and is shown as an error. Review's commit, Ask's Apply, Ask's undo, History's three restore
actions and "Start a new draft" on a FINAL run all go through it. Review's move panel asks before the save instead:
it works the room out with the same rule (`validator.ts movePushes`), shows it with its own tick, and sends the
keys; if the server counts other numbers at the commit, the helper asks again.

**One room gate for every run kind (`createRun`, 2026-11-10).** A `reimport` run is held to the room check against its
source version (else the head), and never newly places a student into a course they are exempt from (`saveExempt`:
pairs it adds only; a Master row already in an exempt course stays). An `engine` run is saved from what the browser
sends, so the server checks it too: a room moment the build fills past its seats is refused (400 `over_room`, "This
build would put …") unless the baseline already had it that full. The baseline is prior enrollment plus the rows of
students OUTSIDE the build's programs kept as they were (unchanged from the version it was built from, its source
else the head, or locked at the section the Master sheet named: `masterLockedRows`, from the seed stored with the
dataset, never the page, on any build whose dataset carries one, rebuilds included). Changed 2026-11-20: the locked rows
of the students the build covers are in the baseline again, when the version it was built from has them locked at the
same section or the stored Master seed names them (from 2026-11-11 they were left out, since the fire limit took them
out of a full room). The engine never adds a student to a room at or past its seats, so a refusal means the page sent
something the engine did not build. A run saved with a room past its seats records it (`overRoomKept`). The room-moved dataset the run is stored on is the browser's
too, so before the gate reads it `store.ts checkRunRooms` (`src/lib/run-rooms.ts`) holds a derived dataset to the
uploaded files it names (`baseDatasetId`) and the workspace's rooms: every section the files have, with the same mini,
meeting days and times and prior enrollment (a meeting's room may differ only as a Rooms-page section room or a room
decision in the run's own record: PR 4b-1), and no room with more seats than a count the files, the Room capacity
sheet or the Rooms page give it, nor a known room left without seats. This is the simpler sound option of the two the
review named: rather than replaying each move, every input of the room gate a derivation could change is checked
against the term's own data. A decided move into a real room with its real seats passes; an undecided move, a moved
time, an invented room or inflated seats are a 400. `restoreRun` checks the restored
run's dataset the same way (with no base on an older derived dataset, it skips). A `baseline` run is a past year kept as
it was, rooms and clashes alike: the one kind the gate skips. The Ask undo (`edits.undoAskVersion`, 400 `over_room` like the rest, asked with `pushed`) and the Python move op
(`webapi.op_apply_move`, which refuses `clash_mon_thu` and `exempt` whatever is confirmed, and `over_room` until `confirm_over_room` is true, whatever `confirm_over_capacity` says;
its old `force` and the `forced` answer are gone, 2026-11-10) read the same
verdicts (a move between two sections of a room that is already past its seats at that moment adds nobody to it, so
both read it as `over_max`: `full_room(..., leaving=)` / `fullRoom(..., leaving)`), and the move preview marks a
section whose room is full (`room_full`; since 2026-11-20 its verdict is `warn`, a person may pick it, and it is never
the best fit). Ask's plan offers an `override_capacity` row ("even if it's full") into a full room with the room and
its numbers on the row (2026-11-20; it was skipped), and Apply is then asked by the server. It skips an
`add_requirement` into an exempt course, so the plan matches what the save will take.

**Where a lock came from** (2026-11-09, `src/lib/lock-origin.ts`). A stored row stays `[andrewId, course, sectionKey,
locked]`. The run document keeps its Master-locked rows (`masterLocks`, gzipped; worked out at `createRun` from the
dataset's Master seed: an engine run's locked rows at the section the seed names; carried by `restoreRun`; never sent
to a page; the run a page reads says `masterLocked: true` when it has them). Each version keeps `lockOrigins`
(`"aid|course"` → `"hand"`, `"ask"`, `"approval"`, `"advisor"`, `"reimport"` or `"rebuild"`) for its other locked
rows, updated by every save that locks, moves or unlocks one; an undo or restore copies the version it copies, and the
Ask undo gives a lock it puts back the origin it had before the Ask. `lockOrigins` is exempt from Firestore indexing
(`firestore.indexes.json` `fieldOverrides`; deploy with `firebase deploy --only firestore:indexes`): one key per locked
row on every version would be thousands of index entries each. `lockOriginOf(row,
masterLocksOf(rows), version.lockOrigins)` answers `"master"`, the recorded origin, or null (a version from before).

What is deliberately not changed (behaviour kept, now named):

- **The room raise belongs to a build.** A section is seated past its max only through an occupancy the build raised
  (`Occupancy.raise_to_room`). A person's move in either language reads the max and asks for a confirmation by
  section key, and since 2026-11-09 stops at the room's seats whatever is confirmed.
- **Review's exempt flag** reads the dataset with `final-check.ts exemptCourses` (the save gate's source: the uploaded
  exemptions and the Master sheet's EXEMPT marks), so a Master EXEMPT mark shows and its course is disabled in "Add a
  course". The student report's `exemptions` column (`metrics.student_report`) is unchanged: the uploaded list, the
  same list its `freed_units_from_exemptions` and `units_vs_target` read, and what the exported Students sheet and the
  advisor workbook show (review finding: widening the column made a row read "exemptions: 90-707" with 0 freed units).

## Scheduling review records

When staff check a saved draft, the check records unmet requirements and surfaces fewer sections for continuing
requirements when there is a comparable finalized schedule from the same season last year. Staff can record an
intentional change, an upload correction, or a private note. If hosted AI is unavailable, the enabled browser model
can suggest changes through the same scheduler checks. A browser suggestion needs staff to apply it.

Records › Scheduling review groups requirement and offering flags by course and term. It also keeps operational
failures for Build, post-build review, withdrawals, and authorized term-scoped Upload and Drive reports.
A repeated check of the same version is deduplicated. A later version that still contains the flag adds an occurrence
and can reopen the issue. Resolve keeps the history. The App Owner can delete a record and its history in their own
workspace. The same occurrence stays dismissed, and a later occurrence can start a new record. Private staff answers
are stored on the term for the account that saved them. Records › Logs has its own retention policy.

## The owner's Logs (failure log, 2026-11-09)

**Records › Logs** lists the failures and system issues anyone met, so the App owner no longer needs the platform's
runtime logs or the operator's Monitor to see what broke. It is for the App owner, co-owners and the platform operator
(`requireOwnerPowers`); the nav item shows for them only, with a small count of entries left open from the last 7 days.

- **Failures only.** What people did stays in History, the Access log and the activity record (`audit_chain`); none of
  those are read or copied here. Areas: Ask (a model call that failed, and how Ask carried on), Engine and build,
  Upload, Google Drive, Files (a 5xx of the files routes; a filing gap by its term only, the gap itself stays on Files),
  Sign-in and permissions (a denied sign-in and every 403, as a reason code), Database (the daily quota, busy answers,
  and a busy transaction the retry saved), Server (any other 5xx) and Page crash (a tab's uncaught error, and the
  error boundaries `src/app/(app)/error.tsx` and `src/app/global-error.tsx`).
- **What it keeps** (`src/lib/failure-log.ts`, the only writer of `failure_log/`): times, a count, the area, a code, the
  status, the message scrubbed like the error log's, the route as a pattern, the request id, the term and workspace
  ids, how the app carried on, and who: a staff user's address and role. An advisor is kept as "advisor" and the
  domain of the address only (advisors aren't staff, and only staff addresses are kept); someone without access as the
  domain only (they may be a student or a stranger), with no term or workspace (a path's id is whatever they typed);
  the platform operator as "operator" only; a Database entry (one per kind, whoever met it) names nobody. Never a request
  body, a query string, a token, a key, a file name or a student's details. The error log (`error_log/`) and its
  no-address rule are unchanged; the Monitor still reads it.
- **Cost.** It shares the Spark daily quota with the app: at most 150 writes per server instance per Pacific day (50 for
  the tabs' reports, 40 for refusals), 10 per answer, one write each (plus a read when a repeat adds to an entry). The
  same person, area, code and term within 10 minutes is one entry with a count. 2026-11-19 (review of #136): counts
  waiting between a kind's writes are written after the next answer of any route once the kind is due, not only after
  its next failure. A repeat is added in one transaction, so an entry marked resolved meanwhile keeps its mark and the
  repeat gets a new entry. A write that lands after its 5-second deadline no longer lifts the pause that deadline set.
  At the quota it stops writing for the
  day; what waits stays in memory and goes in the next day. The writes after one answer have 8 seconds in all (the Ask
  routes have 30 with the model's call), and at most 1,000 kinds wait in memory: when full, kinds whose share is used
  up for the day go first, then refusals and tab reports give way to a server's failure. Settings › System and the
  Monitor show a "Records › Logs on this server" line, including when it has stopped for the day or paused. A page of the Logs costs about 50 reads; the nav count one
  read per 1,000 entries, kept a minute.
- **Retention: the app keeps 90 days itself (no Firestore TTL).** A TTL policy needs billing on, and the project is on
  the free plan, so the owner decided on 2026-11-10 not to use one: `firestore.indexes.json` has no TTL override, and a
  full `firebase deploy --only firestore:indexes` succeeds. (If the CLI offers to delete indexes that aren't in the
  file, answer **No** unless you know they are unused.) Cleanup happens in the app: after a write or when an owner opens
  the Logs, at most once an hour per instance, it deletes up to 50 entries older than 90 days and keeps at most 5,000
  (past that the oldest resolved go first, then the oldest). 2026-11-19 (review of #138): the cleanup an owner's read
  starts runs only after the page was read, not while the log is paused, stopped for today or out of today's writes,
  and within the same 5-second deadline as a write. The Logs and the export show only the last 90 days, so an
  entry waiting for that cleanup is never shown. Entries written before 2026-11-10 still carry an `expireAt` field;
  nothing reads it. If billing is turned on later, a TTL policy can be added back as a second cleanup.
- **No email.** The owner asked for an optional email to the owner; it was not added, because the app sends no email
  (owner decision, 2026-10-29: no mail provider, no SMTP settings). The nav's count beside Logs stands in for it.
- **Reading it.** Filter by area and Open / Resolved / All; **Mark resolved** (or every open entry of the filter) and
  **Reopen**; **Export CSV** (formula-guarded, one `data.export` entry per export). A repeat after an entry was resolved
  starts a new entry, so a resolved one stays as it was marked.
- **Ask.** `logAskFailure({reason, status, recovered, user, termId, workspaceId})` in `src/lib/failure-log.ts` is the
  one call, made by the staff and advisor Ask routes with the reason `ask-model.ts` named at the call (next section).
  When the backup on the person's computer was handed the question, the entry waits for the second POST: "local_backup"
  once the route takes the backup's answer, "fallback_message" when it refuses it (an answer for another prompt) or
  when the chat reports the backup failed, didn't fit, or was stopped (a Stop during the backup's work is the person's,
  but the Anthropic failure before it is still logged). A Stop of Anthropic's own call is nobody's failure and is not
  logged, on the staff and the advisor routes alike. A closed tab after an offer still loses that one entry (its reason
  is counted in Settings › System).
- **Upload and Drive reports** come only from failures no server saw (`api.tabOwnFailure`): a refusal is the person's
  to fix, and a route's or the engine's failures are logged where they happen. Closing or declining Google's consent
  window is not a failure.

## Ask's engine: Anthropic first, the backup takes over (2026-11-09)

Found on production: Ask answered from the backup on staff computers for days. `ANTHROPIC_API_KEY` was set, there was
no key saved under Settings › Model key (no `app_settings/secrets` doc), and `ask_budget/` had no entry after
2026-10-31, so no Anthropic call had been made since then: the fallback happened before any call. The likeliest cause
is a value `secrets.ts` refuses for its shape (quote marks around it, the variable's name in front, a line break), which
reads as "no key". Nothing said so. Settings › System now does.

- **One Ask path.** Anthropic and the backup get the same system prompt (`STAFF_SYSTEM`, with the "Be exact" rules
  written for the backup folded in), the same prompt (`staffAskPrompt`, the compact layout that fits the backup's 8K
  context), the same reply schema (`requestAskSchema`: Anthropic's structured output, the backup's constrained
  decoding; the text is still read tolerantly by `readAskIntents`), the same repairs (`repairAskIntents`, each said on
  the plan card) and the same plan checks. The backup's answer still comes on a second POST bound to the prompt by its
  hash, since it runs in the browser.
- **Claude's readings are repaired now, not refused (a change, for the owner to confirm).** Before this, a Claude
  reading the plan check refused ("The plan moves x00000911 (MPPA), whom the request leaves out"; a destination other
  than the section named; a selection without the section the request names) came back as a refusal. It now goes
  through the backup's repairs first, which bring it back to what the request's reader found (an exclusion added, a
  program filter the request doesn't state removed, the named section set), and it plans, with each repair said on the
  card ("Ask adjusted the model's reading: …"); nothing applies until Apply, and the plan checks still run after. Some of
  those repairs replace the population the model read with the one the request states (MHI-only becomes everyone but
  MHI), which goes past the round 2 audit's P1 ("never invent, widen or substitute populations"); P1 asked only that the
  server-side checks cover Claude's output. Tests that expected Claude's refusal now expect the same plan as the
  backup's (`ask-round2`, `ask-phrasing`).
- **The name check is the backup's.** `modelWhoGuess` (a typed change's unknown "who" stands only for the one student
  the shared reader finds) runs on the backup's reading. Claude's nickname reading (round 8, QA A4: "Move Maxie to
  95-703 C" planned for Max Mam) ended on 2026-11-20 with the owner's privacy design of 2026-11-19 (late): a name the
  term does not hold is never sent to a hosted model, so Ask answers that the student is not in this run.
- **Seats in the prompt** follow the capacity rule: "max N · taken T · room R seats", where taken is everyone placed in
  the section on the run plus the files' enrolled, and the room's seats appear when known and above the max.
- **Takeover.** Every question tries Anthropic first. On a failure (`ask-health.ts` names it: `no_key`, `bad_key` for
  401/403, `rate_limited` for 429, `timeout` past 20 s, `api_down` for a 5xx or no connection, `budget`, `other`) the
  backup takes the question when this computer has it and the prompt fits it. A 429 ends the call at once; the SDK no
  longer sleeps through Anthropic's retry-after inside the 20 seconds. A used-up budget still hands the question to the
  backup, named `budget`, and never starts its background download.
- **Breaker.** So nobody waits 20 seconds a question while the API is down, a key is skipped after a failure: 10 minutes
  after `bad_key` (or until the key changes: a new key has a new fingerprint), the retry-after up to 2 minutes after
  `rate_limited` (1 without one), 1 minute after `api_down` or `timeout`. Its first answer closes it. While every key is
  skipped, `assistantAskEnabled` answers false, so the chat warms the backup and a person without one gets the plain
  sentence at once. It lives in `system/ask_health` with the owner's lines: read at most every 30 s per instance, written
  after the answer (one transaction, 1 read + 1 write). A change of state (a breaker opening or closing, the saved key
  refused or answering again, a takeover starting, ending or changing its reason) is written after that same answer;
  counts alone wait, at most one write a minute per instance, and go with the next write, so an instance recycled
  first loses only counts. 2026-11-19 (review of #137): every answer re-stamps the key's closed breaker, the saved
  key's standing, a cleared server-key refusal and the ended takeover, so another instance's older failure never wins
  the merge. An answering server key is stamped clean under its own variable even when the instance holds no record
  for it (a record held for another value of the variable is left alone). The saved key's standing is one slot for
  whichever key is saved, so an answer from the key saved before can hide a newer key's refusal line until that key
  is next called. `assistantAskEnabled` follows the call's own key rule: a key skipped for being refused (or,
  since 2026-11-14, for no credit) gives way to the next key, and any other open breaker (a limit, a down API) holds
  for every key.
- **Keys.** A key saved under Settings › Model key and switched on still wins (the owner's choice). When its provider
  refuses it (401/403), or since 2026-11-14 says its account has no credit, the next key (the server's, a different
  value) is tried on the same question, the saved key is recorded as refused, and it is skipped after (the breaker). A
  refused key's reservation is handed back (a 401 is never billed). The switch Off still means off: the server's keys
  are never used behind it, with a key saved there or not ("One shared server key" below).
- **When the backup can't stand in**, the reply carries `askDown` and the chat words it for this computer
  (`ask-backup-text.ts`): this computer can't run the backup, it is downloading (and how far, when this tab is the one
  downloading), it will download in the background (only when this computer would start it: not with Save-Data, too
  little free space or the GPU lost in the last day, which read as "download it in Settings"), its download is switched
  off, the question is too big for it, or it failed. "Ready, ask again" is said only when it is true: the backup that
  arrived after the drawer opened is offered on the next question, and one that failed in this drawer is said as failed.
  No codes and no engine names in the chat. The advisor's Ask has no backup; it says the model is unavailable.
- **Settings › System › Ask's engine** (owner powers, `GET /api/owner/system` `askHealth`): "Ask's engine: Anthropic
  (claude-haiku-5-5), last answer …", or "Ask's engine: the backup on staff computers since …, why: …"; today's counts
  by engine and by reason (all instances); which key is in use; each server key variable (2026-11-14: `GROQ_API_KEY`,
  then `ANTHROPIC_API_KEY`) as set, or set but not in its provider's format with its length and the reason (never a
  character of it), or one line when neither is set; a saved key the provider refused (only while it is still the key
  saved and switched on); a server key the provider refused, by its variable (only while it is still that variable's
  value); a key being skipped and until when; and whether `ANTHROPIC_BASE_URL` is set. The chat keeps its quiet "from the model"
  label for both engines. Review of PR 170: only a plan from the model's reading says "checked against the schedule";
  the model's own words, an answer or its `{"error"}`, say "written by the model, not checked against the schedule"
  (`source` `model_words` / `local_words`, `src/lib/ask-source.ts`), and the app's own sentences after a reading that
  gave no plan ("I can't turn that into a change …", a plan the route refused, "That reads as a question …", read-only
  access or an old run for a change the model read; round 7) say "from the app" (`source` `app`).
- **Round 8 (review, 2026-11-23): what the schedule does not record is said so, the hints are true of their path, the
  backup's lock tests wait on the unload, and every text keeps whole characters.** (1) A question about something the
  schedule has no column for (nationality, a GPA, an age, housing, a waitlist, instructors: `src/lib/ask-unrecorded.ts`)
  got a count or a summary of something else from the schedule's own answers ("how many international students are in
  BIDA?" was "BIDA: 30 students this term.", the dorms the term's summary, "how many students are over 30?" a room
  called OVER 30). Now both Asks answer "The schedule does not record nationality or citizenship. It has each
  student's Andrew ID, name, program and sections." in place of that answer and where no model reads the question
  (since round 9 a count's second sentence is "It can count students by program, course or section."); a personal
  detail stays refused first on the advisor's. On 56 such questions and 44 the app answers from the schedule
  (synthetic, both Asks, no key): 101 of the 112 absent rows now say so (the other 11 are the advisor's refusals of
  personal details and two answers that the student named is not in the run; since round 9, 99, as both Asks answer
  "how many women are in MAM?" as be13ce6 did, that MAM is not on file), and the 88 real rows are word for word as at
  be13ce6. With a stand-in model on, the same 25 of the 200 rows reach the model before and after, so a question the
  schedule's answers leave to it still gets its words under "not checked" (QUESTIONS.md question 10; question 11 asks
  what "from the schedule" should mean; nothing is decided and no label changed). The four dry runs pass 235 of 235.
  (2) The hints that list Ask's typed forms end on words true of their path (`HintPath`, `src/lib/ask-plan.ts`): "the
  App owner adds a model key …" only with no key, "Ask's model is switched off …" when it is off, the forms alone in an
  outage, and "I couldn't turn that into a change or an answer. These … work: …" after a model read the request. (3)
  The lifecycle tests of the backup's GPU lock (`src/lib/local-model.test.mjs`) wait on the engine's own unload, then
  one turn, and count the lock let go there, with no time grace: a let-go 1 or 5 ms late fails remove()+load(),
  releaseSoon's timer and the GPU lost while idle on every run, where be13ce6's passed a let-go 35 ms late
  (remove()+load()) and one 5 ms late in 12 of 20 runs (releaseSoon). A new test throws the lost-device error out of a
  generation before WebLLM's own unload and checks the lock is let go at that unload's return. (4) A lone half of a
  surrogate pair in a run's label or warnings, a dataset's import report, file and column names or a program's advisor
  emails, the note on a decided request, an advisor's or a staff member's name or note, a filed copy, the model key
  and an advisor's question is refused in words before anything is read or written (`tests/live-emulator.test.mjs`
  tries each on the emulator; the sweep found 22 raw 500s at be13ce6 and none on what it tried, but it did not try a
  program's recipients, a raw 500 until round 9). The advisor's Ask refuses one before the hourly count and writes its
  `advisor_asked` entry for every question it answers. (5) The pages cut their texts before a character (`cutWhole`:
  the Ask drawer, the advisor page, the run page, the Upload page, a build's warnings, filing, error reports), and so
  does the server where it cuts with `cutWhole` (a hand batch's reason, an Ask plan's request, a change applied from
  Ask, which was refused when its whole reason had an emoji at the cut, cited rows, the advisor's audit; on the
  emulator, of 7 whole requests with an emoji where the server cuts, be13ce6 stored U+FFFD in place of its half for 6
  and refused 1, and none of the 7 now). Until round 9 `cutWhole` cut by code point, so a flag or an emoji with a skin
  tone could lose its second part, and other server cuts were by UTF-16 unit (round 9, below). An Ask plan's reason
  (200 units) and an Ask undo's reason (300) are cut by UTF-16 unit, and the server drops the one first half a text
  cut so may end in (`withoutCutHalf`), as it does for a text a page cut by unit: a tab opened before the deploy keeps
  its old code until it is reloaded, and the app makes no tab reload (`next.config.ts` sets no `deploymentId`, and
  Next's own reload on a new version comes only with a page change,
  `node_modules/next/dist/docs/01-app/02-guides/self-hosting.md`). (6)
  `src/lib/sheet-questions.test.mjs` pins the Upload page's background sync showing a closed term's 409 and the
  server's 500 and 503 in words. Tests: `src/lib/ask-unrecorded.test.mjs`, `src/lib/ask-hints.test.mjs`,
  `src/lib/whole-cuts.test.mjs`, the round 8 test in `tests/live-emulator.test.mjs`, and the new cases in
  `src/lib/local-model.test.mjs` and `src/lib/sheet-questions.test.mjs`.
- **Round 9 (review, 2026-11-23): a count is given only for what the schedule records, the server's cuts keep whole
  characters, and the error log writes what it marks written.** (1) Round 8's word lists missed questions ("how many
  German students are in BIDA?" still got "BIDA: 30 students this term.") and replaced real answers ("what time is
  Health Policy taught?" got that the schedule does not record instructors, and "who is in housing?" with Housing and
  Urban Development on file that it does not record where students live). Now a count or a summary of the schedule's
  own is given only when every qualifier in the question is something the schedule records (a program, course,
  section, room, student, time, day or term); in its place both Asks say what it does not record and "It can count
  students by program, course or section." (of words it does not know, the advisor's Ask says it can't find them among
  their students, courses or sections, since the term may hold them for another program). Any other answer is replaced
  only for a named kind, read outside every recorded name (`src/lib/ask-unrecorded.ts`; the rules are in
  API_CONTRACT's Ask paragraph). On 8,784 questions made from three synthetic worlds' courses (each course by number,
  by full title and by each title word, with time, day, room, section and count words), asked of both Asks with no
  key, round 8 had changed 5,842 of the 17,568 rows from be13ce6 and round 9 changes 118: all on the advisor's Ask,
  each a question naming a course outside their programs that be13ce6 answered with a summary, a program's count or a
  list of conflicts, now "I can't find …". With a stand-in model each of those rows makes the model calls it made at
  be13ce6 (1,433 in all). On 106 questions about what the schedule does not hold (two worlds, both Asks), no count or
  summary of something else is left (240 were), and round 8's 81 real questions answer word for word as at be13ce6,
  with and without the model. The round 4 to 8 Ask matrices (714 TAP lines) and the four dry runs (235 of 235) are
  word for word as at be13ce6. (2) `cutWhole` cuts at a character as it is shown (`Intl.Segmenter`; it cut by code
  point, so a flag or an emoji with a skin tone could lose its second part), and the server now uses it where it cut
  by UTF-16 unit: a change's reason at 500 (`edits.ts`: an advisor's edit, by hand or from their Ask, and a request
  staff approve, each refused when its whole reason had an emoji at the cut), a program's recipients and a Test term's
  message, a filed copy's program, file name and reason, a missing file's program, room names and the room sheet's
  texts, an advisor's note and an error report's stack lines. A program's recipients refuse a lone half in words
  (`program-recipients.ts`). On the emulator, of 175 requests to the routes that store a text (round 8's and these),
  round 8's end gave 2 raw 500s, 13 texts stored with U+FFFD, 3 silent 2xx answers that stored nothing and 16 whole
  requests refused; none now. An Ask plan's reason and an Ask undo's reason are still cut by UTF-16 unit (round 8 (5)
  above). (3) The error log drops a lone half from each stack line, as it did from the message (Firestore refused such
  a frame, so that kind was never written), and a kind whose write fails is no longer marked written, which kept the
  same route and name from being written again for 10 minutes (`src/lib/error-log.ts`). (4) The lifecycle tests of the
  backup's GPU lock also count, in the turn the lock is granted, the reloads started there: a grant handed on 0, 1, 5,
  25 or 150 ms late fails three tests on each of 3 runs, where round 8's file passed every one; 30 runs on a quiet
  machine and 30 on a busy one all pass. (5) The advisor's Ask page says "written by the model, not checked against
  the schedule" under a model answer it kept (one that cites the advisor's rows) and lists those rows under "Rows it
  names:" (`advisorWordsLine`, `src/lib/ask-source.ts`); an answer from the schedule keeps "From:". The model's own
  words when Auto makes no change still show with no line (`advisor-store.ts autoAnswer` passes on
  `translateAssistantRequest`'s `error`; marking them needs a field on `AdvisorAskResult` in `types.ts`). Tests:
  `src/lib/ask-unrecorded.test.mjs`, `src/lib/whole-cuts.test.mjs`, `src/lib/error-log.test.mjs`,
  `src/lib/ask-source.test.mjs`, `src/lib/local-model.test.mjs` and the round 9 test in
  `tests/live-emulator.test.mjs`.
- **Check on pre-prod before relying on it:** structured output was checked against the SDK's request shape
  (`@ai-sdk/anthropic` 4.0.82 lists `claude-haiku-5-5` as supporting it) and a local stand-in, never the real API. Ask
  a large question (a program-wide move) and a small one with the real key: a schema the API refuses comes back as a
  400, named `other`, which opens no breaker, so every question would pay the round trip and fall to the backup;
  Settings › System's counts would show `other` climbing. The schema is narrowed per request, so a compile cost per
  call (inside the 20 seconds) is possible too.

## Ask on Groq (2026-11-14)

The Anthropic account ran out of credit, so every Ask question that needed the model went to the backup or got the
plain sentence. The owner chose Groq's free tier and its best chat model, `openai/gpt-oss-120b` (the largest on the
tier, with JSON Schema output). The plan went through an EGM review first; where they differ, the review's changes
are what was built.

- **The key picks the provider.** Settings › Model key takes an Anthropic key (`sk-ant-…`) or a Groq key (`gsk_…`);
  the prefix picks the provider (`src/lib/ask-providers.ts`), and the panel says whose key is saved. There is no
  setting and no picker. As built in #147 the Groq key was pasted in the app, with no `GROQ_API_KEY`; the owner moved
  it to the server's environment the same day ("One shared server key" below), and a paste there is now the no-deploy
  fix that takes over from it. Each server variable takes its own provider's prefix only: a Groq key in
  `ANTHROPIC_API_KEY` reads as malformed ("it is a Groq key: put it in GROQ_API_KEY"), and the reverse.
- **The call.** `@ai-sdk/groq` 4.0.63, pinned because it shares `@ai-sdk/provider` 4.0.29 and `provider-utils` 5.0.62
  with `@ai-sdk/anthropic` (one copy of each), loaded only when a Groq key is asked. The reply schema goes as
  best-effort `json_schema` (`strictJsonSchema: false`: Groq's SDK is strict by default, and strict mode refuses
  `requestAskSchema`'s root `anyOf`, optional properties, `pattern`, `const` and `minItems`), with `reasoning_effort:
  "low"` and the output cap as `max_tokens`. In tests, Groq calls go to a stand-in through the test hooks
  (`groqBaseUrl`; a local port nothing listens on by default), never an environment variable, since Settings › System
  warns only about `ANTHROPIC_BASE_URL`.
- **The privacy layer (2026-11-20).** Every hosted call goes through `src/lib/ask-privacy.ts` in
  `ask-model.ts` `apiModelCall`: each Andrew ID, student name and email becomes a random per-call token (`S_4821`), a
  name the term does not hold becomes "a student", and the reply is mapped back on the server (a token never issued,
  or a raw ID or name in it, refuses the reply). The map lives in that call's memory only. Size: a token is no longer
  than a typical Andrew ID, and the note put in front of the system prompt adds about 30 tokens, inside Groq's
  300-token framing margin, so the size rule reads the request without it; the reservation counts it. The browser
  backup still gets the raw prompt. See SECURITY.md "What the model sees".
- **One price and one output cap for both.** `ASK_PRICE_USD_PER_MTOK` is $0.15 in and $0.60 out per million tokens,
  at least each provider's list price (Groq's for gpt-oss-120b; Claude Haiku 5.5's is $0.10 and $0.50), so a
  reservation never has to know the key. `ASK_MAX_OUTPUT_TOKENS` is 1,000 (600 before), since gpt-oss counts its
  reasoning inside it. The budget is a ceiling and the free tier costs nothing; the $0.25 day now covers about 57
  worst-case calls instead of 89. A paid `ANTHROPIC_API_KEY` behind the shared Groq key is charged within the same
  budget.
- **One request's size.** Groq counts a request as its prompt plus its output cap against 8K tokens a minute and
  refuses a bigger one with a 413. So a key is skipped before anything is reserved when its provider can't take the
  request in one call: Groq's when ceil((system + prompt + schema, by chars/4) × 1.25) + 1,000 + 300 > 8,000, about
  5,360 estimated tokens less the schema's; Anthropic's over 20K, as before. The skip is named `request_too_large`:
  nothing reserved, no breaker, the next key tried, and the backup takes the question when this computer has it. The
  early check (`askInputCaps`) reads the loosest engine that may answer (the backup's 7,336 when it may stand in),
  worked out from the keys and never the breaker, so a backup offer's prompt hash is the same on both requests. The
  staff Ask drops the other term's block only when that lets the first key answer, or when the whole prompt is over
  every engine (it once went whenever the whole was over the first key's window, so the server's key or the backup got
  a prompt without the term the question was about). The backup alone is offered the prompt without the block when
  the whole is over its 7,336 and that fits (re-review 2: with the server's key out of credit, the whole went nowhere
  and the question read "too broad"), and its answer coming back is matched against that prompt. Program-wide staff
  questions (about 5K tokens plus the schema) will usually not fit Groq and go to the server's key, if there is one,
  or the backup. A question too big for Groq is said to be too broad, as one over the 20K cap is: the advisor's
  question and Auto change always (the Auto change once said "unavailable"), the staff's when no backup takes it, and
  also when the server's key then fails for its own reason (that key's failure is counted and opens its breaker; it
  once won, so the same question read "unavailable" one time and "too broad" the next, as the breaker opened and
  closed). A real 413 (the estimate fit Groq's window, its tokenizer didn't) is the same skip found by asking: the next
  key is tried, where it once ended the call, so a smaller question was refused while a larger one was answered. A
  Groq key too small for the question whose breaker is open as refused (401/403) is skipped under that reason instead:
  a narrower question would meet the refused key, so "too broad" would only lead to "unavailable", unless a later key
  not known refused is too small for it as well (re-review 3: then it is too broad, at the gate and in the call).
- **The model gates read the question's size** (re-review 2). `assistantAskEnabled` (behind every "Ask's model is
  unavailable" said before a call) walked every key's breaker while the call passed over a key too small for the
  question first, so a question too big for Groq read "unavailable" while Groq's breaker was open (a rate limit is
  routine at 8K tokens a minute) and "too broad", or the server key's answer, once it closed. The gate now walks as
  the call does (`askApiAvailability(fits)`): a key passed over for size that isn't known refused makes the question
  usable (the call answers it or says "too broad"). The advisor's question passes its own size. The staff Ask and the
  advisor's Auto change build the prompt later, so before the build every key is taken as one the question may be too
  big for (`askFitsUnbuilt`, re-review 3: taking it as the largest the early check lets through fit a lone Groq key, so
  a question too big for it read "unavailable" while its breaker was open and "too large" once it closed). Only keys
  known refused then hold the gate; a question that fits a key on a rate limit or an outage meets that breaker in the
  call's walk, refused at once without a call or a reservation, the answer the gate gave, and one no key takes is told
  "too large" by the early check. Settings › System and the Ask box's `enabled` keep the plain gate.
- **A typed change with an unknown "who"** (re-review 3) gets the typed plan the shared reader finds whenever the
  model never read it: no model on, the call refused or failed (a rate limit, Groq skipped for size and the server's
  key out of credit), or the request with its schema too large for every engine (a big course is over Groq's window).
  Those once said "not in this run" for a student who is. With the backup offered, the reply it answers behind stays
  "not in this run", since the backup's reading must match; a model that read the request and found no change still
  says it.
- **New reasons, in every list** (`ASK_REASONS`, `ASK_REASON_CODES`, the Logs' words, Settings › System's counts; a
  test keeps them in step): `no_credit` (Anthropic's 400 "credit balance is too low"; the key skipped 10 minutes, as a
  refused one), `request_too_large` (the skip, or a 413; no breaker) and `cut_off` (an answer that stopped at the
  output cap or came back empty: charged at its usage, then the backup takes the question, where before it was taken
  as the answer; each logs its output tokens as `[ask] groq's answer was cut off: …`, to tune the cap). Groq checks a
  structured reply itself, so from Groq a cut-off answer is a 400 `json_validate_failed` whose `failed_generation` says
  the output cap ran out, never a 200 "length": that 400 is `cut_off` too (matched on that fixed text alone; the same
  400 for a reply outside the schema stays `other`), charged as one attempt at its worst case and logged the same way.
- **Unbilled refusals hand their reservation back.** A refused key (401/403), no credit, a 413 or a 429 on the only
  attempt settles to nothing: Groq's 429s are routine at 8K tokens a minute, and an expired key in front of a server
  key with no credit would otherwise hold a reservation per question until the day read "used up", locking out even a
  freshly pasted key until midnight Pacific.
- **No fallback across providers was added, but the walk can cross one.** As built in #147: a saved key refused
  (401/403) gave way to the server's key once, a key too small for the request (by the estimate, or a real 413) gives
  way to the next, and any other failure ended the call. The server's key was then always Anthropic's, so behind a
  saved Groq key both reached Anthropic, which had no credit. Since the shared key ("One shared server key" below) the
  rule is one for every key, at the call and the gate: a key refused or out of credit gives way to the next, whatever
  its source; a rate limit, an outage or a timeout still ends the call for every key. Each answer and failure carries
  its key's provider (re-review, 2026-11-14: the owner's lines named the first key's provider for both, so
  Anthropic's "no credit" read as Groq's).
- **Settings › System** names the provider and model of the first key, worked out when the page is viewed ("Ask's
  engine: Groq (openai/gpt-oss-120b), last answer …"); a skipped key's line names its own provider, and the last answer
  and a takeover's reason name the provider recorded with them ("Ask's engine: Anthropic (claude-haiku-5-5), last
  answer … (Groq's openai/gpt-oss-120b is tried first)"). Re-review 2: a breaker keeps its key's provider, and today's
  counts record whose keys they came from, so a key replaced mid-day keeps its own name: an out-of-credit `sk-ant-` key
  replaced by a `gsk_` one reads "Ask is skipping Anthropic with a key no longer in use … the Anthropic account has no
  credit left" and "Anthropic couldn't be used: 1 no credit left", where both once read as Groq's (the lines filled in
  a missing provider from the keys in use when the page was viewed). Today's counts name a provider only when all of
  them came from its keys ("answered 12 by Groq"), else "the model service". A skipped key's line says questions go to
  the backup only when no key can be asked. The stored engine id stays `anthropic` (it now means the API model), and so
  does `lastAnthropicAt`, so older docs and instances still read; the provider beside each is new, and anything
  recorded without one (by an older build, or an older instance's write in the deploy window, which drops it) reads as
  "the model service", never a guess.
- **Expected capacity (estimates, not measured).** Groq's free tier is per account, not per workspace: 30 requests and
  8K tokens a minute, 1K requests and 200K tokens a day. That is about 1 question a minute and about 40 a day across
  the whole account, shared by every person and by the `testing` Preview (which holds the same `GROQ_API_KEY`), so the
  $0.25 per-workspace budget never binds first. The smoke script takes a key from a separate Groq account for that
  reason (the limits are per account, so a second key of the same account shares the app's quota). A 429 for the daily token limit carries a
  long retry-after, which the 2-minute breaker caps; a longer breaker for it waits until it is seen, since a retry
  after a 429 now costs nothing.
- **The check after a build's token use (2026-11-20, estimates).** One model call per check: a summary of at most
  3,000 estimated tokens (fewer when the first key's provider takes less: `checkSummary` trims to
  `askInputCaps({ schema: CHECK_SCHEMA }).first`), about 450 of system prompt and privacy note and about 350 of
  schema; with Groq's 1.25 slack and the 1,000-token output cap that is about 6.1K of the 8K a minute. Five proposals
  with 140-character reasons are about 400 output tokens. It runs once on its own when Review results opens right
  after a build, and again only on **Check this schedule** (Ask's quota and budget apply). Six checks a day are about
  37K of Groq's 200K a day. A 429 says "the model is busy" and never retries by itself; Ask's own hourly limit says
  so. The whole check has one 50 s deadline (`CHECK_DEADLINE_MS`) inside the route's `maxDuration = 60`: each engine
  call gets at most 25 s of what is left, and the model call keeps 5 s back for the score call. A cold or failing
  engine reads "the schedule engine did not answer". `BUILD_CHECK_MAX` stays 5 until the logs show room.
- **Measure before relying on it.** `scripts/groq-smoke.mjs` sends Ask's own request on the test fixture's world, with
  the key in your own shell, typed at a prompt that doesn't echo it so it never reaches the shell's history file
  (bash: `read -rs GROQ_SMOKE_KEY && export GROQ_SMOKE_KEY`, then `node scripts/groq-smoke.mjs --runs 5 --probe`, then
  `unset GROQ_SMOKE_KEY`; the PowerShell form is in the script's header), and prints only each call's status, finish
  reason, usage and whether the reply parses. Record here, with the date: the real tokenizer slack with the schema
  counted (Ask allows 1.25); whether the schema and `max_tokens` count toward the per-minute window (the probe's 413
  says "Requested N"); whether best-effort json_schema is taken (a 400 whose code isn't `json_validate_failed` means
  `structuredOutputs: false`, json_object, never a second schema; `json_validate_failed` is Groq refusing one
  generated reply, so the script counts it apart and prints only Groq's error code: one cut off at the cap, which
  json_object mode would refuse too, or one outside the schema, which json_object mode, checking no schema, would
  return as a 200 for Ask's tolerant reader, so many of those are a reason to try `structuredOutputs: false`); and the
  95th percentile of output tokens at low reasoning effort (the cut-off 400s counted at the cap), which sets the 1,000
  cap. Not run yet: no number in this section is measured.
- **Rollout (as #147 shipped).** Rebase onto current origin/main just before merging, rerun the tests and the
  typecheck, and confirm production's commit is the merge commit. Then the `gsk_…` key was pasted under Settings ›
  Model key and one question asked: Settings › System should read `openai/gpt-oss-120b` with a fresh answer time;
  `claude-haiku-5-5` means the old build is still serving. For one deploy window, older instances drop the three new
  reasons when they read `system/ask_health`. The shared key's rollout replaces the paste: "One shared server key".
- **Rollback (to before #147).** Remove the saved `gsk_…` key first, then revert: the old build opens a stored key
  without a shape check and would send it to Anthropic.
- **The owner's decisions (2026-11-14):** Groq processing Ask's prompts is approved (decisions, item 3). Groq's answers
  come back as source `model`, so like Claude's they skip the backup's name check (`modelWhoGuess`); that waiver is
  unchanged, and the owner's to revisit (decisions, item 7).

## One shared server key: GROQ_API_KEY (2026-11-14)

The owner's decision, the same day as "Ask on Groq": one shared key for the whole app, never one per person, kept
where `ANTHROPIC_API_KEY` was, in the server's environment. Settings › Model key stays as the second place for that one
key. Ask's preferences and history stay per person, as before. The plan went through an EGM review; its synthesis is
what was built.

- **Where the keys are read.** `src/lib/secrets.ts` alone, from one table in the order Ask tries them (`SERVER_KEYS`):
  `GROQ_API_KEY` (gsk_…), then `ANTHROPIC_API_KEY` (sk-ant-…), each taking its own provider's prefix only. The keys
  Ask walks: the one saved under Settings › Model key (switched on), then `GROQ_API_KEY`, then `ANTHROPIC_API_KEY`,
  never a value twice (the saved entry is kept, so the switch and its refused line still apply). A test holds every
  other file to never reading either variable (by dot or bracket), every `createGroq(` and `createAnthropic(` to
  passing its `apiKey` (the SDKs would otherwise read the variable themselves), and `src` to having no `NEXT_PUBLIC_`
  key name; `scripts/check-deploy-env.mjs` stops a Production or `testing` build with `NEXT_PUBLIC_GROQ_API_KEY`,
  `NEXT_PUBLIC_ANTHROPIC_API_KEY` or `NEXT_PUBLIC_MODEL_KEY` set. Groq's address comes only from the tests' hook; there
  is no `GROQ_BASE_URL`, and none may be added.
- **One give-way rule** (`ask-health.ts keyGivesWay`), for the call and the gate alike: a key refused (401/403) or
  whose account has no credit gives way to the next key, whatever its source; a rate limit, an outage or a timeout ends
  the call for every key, so a Groq 429 never moves a question to Anthropic's quota.
- **The off switch works with no key saved.** Switching Off under Settings › Model key with nothing saved keeps
  `{enabled: false, updatedAt, updatedBy}` in `app_settings/secrets` (nothing sealed, no `SETTINGS_KEY` needed; chain
  entry `settings.model_toggled` with `fp: null`), and the server's keys are not used. On clears it. Removing a saved
  key that is switched off leaves Off in place; removing one that is on says which server key Ask now uses. Switching
  a saved key Off needs no `SETTINGS_KEY` either (only its `enabled` changes), so a missing or malformed
  `SETTINGS_KEY`, which leaves Ask on the server's key behind an unreadable saved one, never blocks Off; switching it
  On does need it.
- **Settings › System** names each variable from the server's answer ("Ask's key: the server's GROQ_API_KEY (Groq).",
  "GROQ_API_KEY is set and in the gsk_… format (…a1b2)."), one line per variable that is set, one line when neither is.
  A server key refused is kept in `system/ask_health` (`serverKeyRefused`, by variable and fingerprint) and said while
  it is still that variable's value: "Groq refused GROQ_API_KEY (…a1b2) at … (HTTP 401): replace it in Vercel and
  redeploy, or paste a key under Settings › Model key." The runtime log gets one line with the name and fingerprint
  only (`[ask] GROQ_API_KEY (…a1b2) refused: HTTP 401`).
- **Rollout.**
  1. Before merging, add `GROQ_API_KEY` in Vercel with the same value as `Model_Key`: **Sensitive**, Production and
     the shared `testing` Preview only, never all previews. Harmless before the merge: main passes its key to the SDK
     and never reads the variable.
  2. Merge; the automatic deploy picks the variable up.
  3. Settings › System should read "GROQ_API_KEY is set and in the gsk_… format (…fp)". While #147's paste is still
     saved, "Ask's key" names it ("the one saved under Settings › Model key.", or "none: Ask's model is switched
     off…" if it is Off), even when it holds the same value: the saved entry is the one kept. That is expected, not a
     deploy that missed the variable.
  4. Under Settings › Model key, check the saved key's fingerprint against that line's (with the saved key On,
     Remove's dialog names the server key's too). If they differ, the paste may be the newer key (free keys expire
     within days): put that key in `GROQ_API_KEY` and redeploy first, so Remove never hands Ask an expired key (a
     saved key is never shown again: without a copy, create a new key at console.groq.com › API Keys, put that one in
     `GROQ_API_KEY`, and revoke the old ones after Remove). Then press Remove, so the one shared key lives in one
     place; Settings › System then reads "Ask's key: the server's GROQ_API_KEY (Groq)." A saved key that was Off
     leaves the switch Off: tick On and Save to hand Ask to `GROQ_API_KEY`.
  5. Keep `ANTHROPIC_API_KEY` readable in the code, but unset it in Vercel while that account has no credit; questions
     too big for Groq then end as "too broad".
  6. Delete `Model_Key` in Vercel (Settings › System lists it under "no longer used" until it is gone).
- **Rollback.** An older build ignores `GROQ_API_KEY`: paste the key under Settings › Model key first. Never move it
  into `ANTHROPIC_API_KEY`, which the old code reads as malformed. An older build also ignores an Off saved with no key
  here (it reads Off only on a saved key), so the backup on staff computers, and `ANTHROPIC_API_KEY` if it is still
  set, answer again, and its Settings › Model key can't switch Off without a key. When rolling back while Off, first
  paste a key (a revoked one will do) with the switch left Off, so the old build stays off. `ASK_DAILY_BUDGET_USD=0`
  reaches the old build only through a redeploy of that deployment (an Instant Rollback keeps the environment it was
  built with), then Promote it: after an Instant Rollback a redeploy is Staged, not served, until promoted. Pasting
  needs a usable `SETTINGS_KEY`.
- **Compatibility.** This build reads `serverKeys` and `serverKeyRefused` with a guard, so its tabs survive a rollback.
  The older `serverKey` field of `GET /api/owner/system`'s `askHealth` is no longer sent (2026-11-19).
- **Rotation.** Replace the key in Vercel and redeploy; a changed fingerprint in Settings › System shows the redeploy
  took. Or paste it under Settings › Model key (no deploy), then Remove the paste once Vercel is updated.
- **Quota.** The key's free-tier limits are shared across the whole app, the `testing` Preview included. For
  `GROQ_SMOKE_KEY` use a key from a separate Groq account: the limits are per account, so a second key of the same
  account shares the app's quota. A longer breaker for Groq's daily cap is deferred.
- **Kill switch.** Settings › Model key › Off. Otherwise set `ASK_DAILY_BUDGET_USD=0` and redeploy.

## Firestore reads and the Spark plan (PR Q, 2026-11-10)

The project stays on the free Spark plan (50,000 document reads a day, reset at midnight Pacific; the owner's call,
Nov 10: no Blaze). Prod reached the limit during QA because the Dashboard, Results and Exports each read the term's
whole audit log on every load (and Results again on every version change). Now:

- **The Dashboard, Results, Exports and Review never read the whole log.** `GET …/audit/scoped` answers the runs'
  acknowledgements, exports and marks as sent, the newest events for Recent activity, and "Advisor edits today"
  (API_CONTRACT §3 "Audit"). Results and Exports hold their runs' events in the tab (`src/lib/run-events.ts`) and ask
  only `?since=` after that, on every page and version change (held events more than 5 minutes old are read scoped
  again instead: after a busy session elsewhere that is cheaper than everything since). An answer is merged into what
  the tab and the page hold, never written over it, so an acknowledgement made while a read is on its way stays; an
  answer cut at a cap is shown but never held. 2026-11-19 (review of #142): a `?since=` answer is merged only if the
  tab still holds those runs when it arrives (another page's read can replace them meanwhile); otherwise the scoped
  read answers. The Dashboard holds its answer only while that read is still the page's own. Review reads only the selected student's events
  (`POST …/audit/scoped {student}`), held per student in the tab. History reads the whole log once when it opens, then
  only what is new after a change on its page.
- **"Advisor edits today" is a counter**, `terms/{t}/advisor_days/{New York day}`, moved in the same transaction as
  each advisor's schedule change (`store.ts countAdvisorChange`), so the Dashboard reads one document however long the
  term has run. It starts with the deploy: advisor changes made earlier on the day this ships are not in that day's
  count (the next day is right). A change in the last instant before midnight can count for the day it was sent on.
  2026-11-19 (review of #142): the Dashboard reads it again once the New York day is over: on window focus, when the
  tab is shown again, and each minute while shown (`run-events.ts watchDayChange`); a failed read shows a dash and is
  tried again.
- **Each server instance remembers an access row and a workspace membership for up to 60 s** (two reads fewer on
  every call). A removal or demotion counts at once on the instance that made it and within a minute elsewhere
  (SECURITY.md "Revocation delay").
- **At the limit** every page shows "Daily database limit reached; it resets at midnight Pacific." at the top (any call
  that meets it raises the line, `src/components/QuotaBanner.tsx`, and it stays up until midnight Pacific: a call
  that needs no database read, the engine say, succeeds meanwhile and says nothing about the limit); the
  Dashboard shows "—" for its room and section-max figures rather than seats it couldn't check (the students and the
  per-program table stay, from the run's own dataset), Results, Students and the Class calendar say the rooms' seats are
  unknown, Exports holds Mark final and its files, and Results says when its accepted problems couldn't be read.
- **What the pages cost**, on a term with about 1,500 events (`src/lib/firestore-reads.test.mjs` pins upper bounds):

| Action | Before (main 7c37cb7) | After |
|---|---:|---:|
| Dashboard load (head and FINAL run) | 1,529 | 58 |
| Dashboard load, 2,500 older advisor changes and 1,500 staff moves today | 5,524 | 53 (the count: 2, as on a quiet term) |
| Results load, fresh tab | 1,511 | 27 |
| Results load after the Dashboard | 1,511 | 6 |
| Exports load (head and FINAL run) | 1,522 | 38 |
| Review first load (a student with 5 events) | 1,513 | 9 |
| History first page | 1,512 | 1,508 |
| History after a change on its page | 1,512 | 6 |
| One save (a move) | 12 | 10 |
| A version change with Results open | 1,509 | 4 |

- **Not changed, on purpose:** the save still reads the room capacities before its transaction (dropping it would bring
  back Ask's plan mismatch). PR 4a.1 since moved the Dashboard onto the app shell's capacities (no `GET …/rooms` of its
  own), read again when the term's `seats` counter moves or the window gets focus back.

## Known ceilings

- **PR 4a.1 follow-ups (confirmed, not built).** (1) A room change that changes something reads every term of the
  workspace inside its transaction (`rooms-store.ts liveTermsOf`: unbounded) to bump each live term's `seats` counter.
  2026-11-19: a save that changes nothing (a list where every room already has that number or is skipped by `expect`,
  a remove of a room neither saved nor on file) reads none of them, and `firestore-reads.test.mjs` bounds it
  (`ROOMS_NOOP_MAX`). (2) The seats key (`rooms.ts runSeats`) lists every saved room once any room is lowered, so a
  change to an unrelated room remounts Exports and computes Results' report again; and the provider's re-read of the
  seats on focus (at most every 10 s) still runs even while live updates are on (pr143-fu2b, running it only with
  them off, was tried and withdrawn on 2026-11-19: it could leave a lowered room unread in an open tab). Built since,
  2026-11-19: an advisor viewing the FINAL run while staff revise a newer draft gets the light refetch on a seats-only
  change (`advisor/[termId]/page.tsx` onLive), not a full reload.

- **A course with no max counts as infinitely roomy.** "Either: fill by seats" splits students by free seats
  (`scheduler/engine.py`, `_free_seats`); a course whose sections have no max (a blank Max Enrollment) is treated as
  open, so every student is sent there first and it piles up. Issue #115 made the repair able to switch such a pick
  when it blocks a required course, which hides the symptom; the seat-split rule itself is unchanged. The switch can
  land on a course the student holds, the course the repair is placing among them (`engine._try_repair`): the new
  seat takes the place of theirs (`_State.add` keeps one section a course), so one course then meets both cells.
  Round 6 (review, 2026-11-22): when such a repair then failed, its rollback took that course out twice, or a
  second-level probe had put its alternate there and taken the course out, so the build failed with a KeyError in
  `_undo` (on main too: seed 284 of `tests/reconcile_cases.py`, `tests/fixtures/repair_held_course_term.json`, and 8
  more random terms, `tests/fixtures/repair_held_course_terms.json`). Round 5 had stopped every switch onto a course
  the student holds, which also changed repairs that worked: 14 of 20,000 random terms built differently from
  58cdb5d, 9 of them with one more request unplaced and one with a student in two courses of one cell. That rule is
  gone. Now the rollback puts back placed, `schedule.assignments`, the loads and the alternatives exactly as they were
  before the repair: a seat an add replaced comes back where it was, so does one a probe replaced and took out, and
  the switches are undone last one first (undone first one first, a chain of two switches also failed with a
  KeyError, `('s1', '90-703')`, on a case built for it in `tests/test_engine.py`). On 58,000 random terms (20,000 and
  8,000 from the round 5 review's generators, 10,000 from each of the round 4 review's two, 10,000 from
  `tests/reconcile_cases.py`) and the fixtures, with 039248a's `engine.py` alone put on 58cdb5d's other files (what
  was measured: not round 5's one reading of a repeated cell, in `models.py`, nor round 6's plain fix, in
  `webapi.py`), every term that builds at 58cdb5d builds byte for byte the same (assignments, rows, fixes, warnings),
  the 9 that failed there build, and none gains a student with two courses of one cell
  (`validator.second_alternative_pairs`). At 58cdb5d no rollback outside those 9 left the state other than it found
  it, so no term differs for that reason (0). The whole tree at 039248a builds those terms differently (the round 7
  review; the five generators in the order above). A term that reads no repeated cell differs only in its fixes
  (round 6's plain fix: 9,409, 6, 3,456, 2,854 and 3,110 terms). Of those that read one, 595, 7,587, 245, 0 and 232
  differ, each in its warnings and 362, 4,557, 58, 0 and 46 in placements, and 161 gain an engine-made pair (169
  pairs), each with a course of the pair in another cell of the student (the client guide's first exception; questions
  2 and 3). Round 7 adds its rows (the build's last step, above) and the seat fix that follows.
  Round 7 (review, 2026-11-22): when the switch that works landed on a course the student held, the seat it replaced
  kept its load, a seat counted for nobody (17 of those 58,000 builds at 039248a, 19 with its `engine.py` alone, and
  398 of the round 6 review's 20,000; 732 counts in rows said a section was full with that seat counted,
  "C full (2 / 2)" with one student in it). Now `_State.add` gives that seat back, and a rollback that puts the seat
  back takes it again (`_State.restore`), so a section's load is always its prior enrollment plus the students placed
  in it. On all 78,000 terms no load is wrong after any add, remove or restore, each of the 2,417,660 failed repairs
  (and each failed probe) leaves placed, `schedule.assignments`, the loads and the alternatives as it found them, and
  each of the 806,363 counts in rows is the seats really taken, while 415 builds still reach the case (457 repairs
  that work onto a held course). Placements change in 77 builds against 039248a, each
  from such a seat: c4 9695 (s4 gets 90-701 B, refused before for that seat: one more request placed), c4 11734
  (s3 gets 90-704 A, refused before for that seat, in place of 90-703 A: it meets both of s3's cells, (90-703; 90-704) and
  (90-706; 90-704), and the second had no course before) and 75 of the review's 20,000 (12 place one more request; 2 one
  fewer, where one course now meets the cells two met; 61 the same number, in another section or another course of
  the cell, chosen with the seats now free). None puts a student past a room or a max or makes a Monday to Thursday
  clash, and the 13 pairs they gain (11 builds) are all of cells that share a course. c4 3371, which fixer E's probe
  changed, reads a repeated cell: read once, as at 039248a, no repair there lands on a course the student holds, so
  it builds as before.
- **A shared room whose seats nobody knows is held to the sum of its sections' maxes.** Sections sharing a room and
  time are held against the room's seats when the room is on file (`occupancy.py` `shared_max`, `over-max.ts`
  `roomSeats || sharedMaxOf(...)`); only a room with no known seats falls back to the sum of the maxes (issue #114;
  no shared limit when a section there has no max). Each section alone is still held to its own limit, the smaller of
  its max and its room's seats, except where the room-seat rule below raises it.
- **On a Master-seeded first build the ceiling cannot lower what the Master already overfilled.** The live F26 Set B files (`tests/fixtures/setb_f26`, synthetic;
  `scripts/live_setb.py` builds them as Upload does, `tests/test_live_setb.py` pins the figures): 3,708 of the 3,789
  requests arrive as the Master sheet's locked letters, and those letters alone put 95-896 (54, 53, 52, 56, 56 in 45-seat
  sections), 95-703 (48, 49, 49, 48, 44 in 40-seat sections) and 90-777 (39 + 1 in 40) past or at their maxes. Before the
  room-seat rule below, a hard ceiling left the students whose only option was one of those courses as `no seat` rows
  (figures superseded; the current ones are in the Reference term paragraph above); with the old "Allow seats over the max" switch
  on (removed 2026-11-10) they were seated as the office did (3,788 / 3,789; the one left is BIDA 95-703's Mon–Thu
  deadlock), flagged. The afternoon figure of 2026-11-05
  (`90fa8bcc`, 3,788 / 1) was the old over-max fallback, not the Friday or TBA work; the build's warnings now say so
  (`webapi.locked_full_note`) and name the ways out. The Builder's decision (2026-11-06): the **room-seat rule**: a
  section whose max is full, whoever filled it, takes students with no seat under a max anywhere up to its physical
  room's seats, never past the room or a shared moment, and never into the seats the room's other classes keep up to
  their own maxes (`occupancy.raise_to_room` / `room_ceiling_for`; the max stays the planning target: every chooser
  takes a seat under the max first, `engine._under_max` (PR #131 review, Codex), and fill-by-seats counts seats under
  the max only). Broadened the same day from "the office's own rows filled the max" after 90-777 A1 (39 office rows +
  1 of 40, 50 seats in HBH 1202) left 18 students unplaced. Live Set B then (2026-11-06, before PR 4b-1's room
  recommendations; the current figures are in the Reference term paragraphs above): 3,780 / 3,789, 9 unplaced
  (8 MS-DA: 90-777 A1 at the room's 50; the BIDA deadlock), 0 Mon–Thu conflicts, 42 Friday overlaps, 39 TBA kept;
  95-896 A is not raised: HBH 1206's 60 seats less 95-796 D1's max of 44 leave 16, under its own max (a partner's whole
  max is kept for it, so a raised section never takes a seat a class under its max had a right to). Synthetic Set B
  unchanged at 15,794 / 166 (two more sections past their max to their rooms).
- **A full shared room is never the engine's fallback.** Nothing is seated past a room (the capacity rule above; the
  "Allow seats over the max" switch that once was a fallback is gone, 2026-11-10): a student with no seat left in any
  section they could take is a `no seat` needs-attention row naming the room ("150 / 150 in HBH A301 (150 seats)").
  Second engine pass
  (2026-11-05): the room's open seats are shared during the placement pass by what each course needs from the room
  (`engine._pool_reservations`), so the course placed first no longer takes the whole room; a shortage is split by
  need (two courses needing 80 of 150 seats get 75 each), and a course that fits elsewhere reserves nothing.
- **"Sections over the max" counts one event per physical overage** (Builder's decision 4, 2026-11-05; before, it
  counted every section of an over-full shared room). `metrics.over_max_events` / `over-max.ts overMaxEvents`: each
  section past its own Maximum Enrollment, plus each room holding more students than its seats at a moment, once
  however many sections meet there (a room whose seats nobody knows has only section events). 2026-11-09 (owner's
  rule; PR review): the room's test is its real occupancy, the save gate's (`validator.ts roomPushes`). It used to hold
  every section in it to its own max first, so a room over only because a class in it was past its max showed no room
  event: the Dashboard said no room was over its seats while every save into it was refused. Such a room is now both
  events (the section past its max and the room). On Set B this shows two more rooms the Master sheet's own rows fill
  past their seats: HBH A301 (90-710 A + 90-710 B + 94-804 B1, 163 / 150) and HBH 1007 (90-713 A, 36 / 35), beside
  HBH 1206; 51 + 3 = 54 events with the switch off, 51 + 4 = 55 with it on (90-777 A1 in HBH 1202, 58 / 50). The
  max read is the TYPED Maximum Enrollment (`Section.max_enrollment` / `maxEnrollment`) when the dataset records one
  (`records_max` / `recordsMax`, or any section carrying it), never `capacity`, which is the limit (the smaller of the
  max and the room's seats): read at the limit, a section in a room smaller than its max counted as "over its max" at
  the room's size and a room past its seats counted twice, with Results asking to raise a max nobody had reached (PR
  #131 review, Codex; `Occupancy.own_max` / `OverMaxSection.ownMax`); a section with no typed max in such a dataset has
  no max to be over, and a dataset from before the typed max was recorded reads the limit as before. The gates keep
  reading the limit, so what a seat decision refuses did not move. Set B stays at 52 (51 sections past their typed
  max, 1 room): only 95-719 A2's room (35 seats) is smaller than its max (40), and it is within both. The
  figure, `Summary.over_capacity_sections` / `overCapacitySections` (recounted on every version write), the preflight,
  Results' warnings and Problems (a room event is one row, with the students of every section in it), the export
  confirmation and Ask's "N is over its own max" all read it; History's run compare recounts both runs with it, its
  term compare shows the stored head-run figures and says so. The per-section `over_capacity` / `over_by` (what a gate
  refuses) stay for the Section capacity table and the advisor "Over max" sheet. Five of Set B's 54 were one Friday
  block in HBH A301 (163 / 150): one event now.
- **The spread target counts the seats a shared room leaves a section** (second engine pass, 2026-11-05; it counted
  each section's own max before, so two 58-seat sections with one in a full 150-seat pool read 58 / 3 as spread 28).
  `proportional_targets` now holds a section at what its room leaves it (`engine.effective_seats`) when its share is
  more than that, and shares the rest over its siblings. What still reads as spread the engine cannot remove: a section
  the Master already filled past its max (its load counts, its share is its max), and students whose other courses
  clash with every under-target sibling (the Results tile's cause note is where to say so).
- **The balance band is 2 seats** (`balance.BALANCE_BAND`, 2026-11-05; since PR 3 the course's gap from target, not
  each section's own distance; pinned in `tests/test_invariants.py`), the Build
  page's "within 2 seats of each section's share" and the owner's "generally even, ±1–3 is fine". Measured on the
  3,765-student synthetic term (`scripts/synth_setb.py`) against the half-seat band it replaced: long days 830 → 638,
  students with a long day 394 → 303, mean spread 1.8 → 2.2 seats, Mon–Thu conflicts 0 → 0, sections over max 6 → 6
  (all prior enrollment), placed +1.
- **A blocker whose alternate is full is not repaired by moving a sibling out of it.** The second repair level moves
  the student's own third course; moving ANOTHER student out of a full alternate (an ejection chain) is not searched.
  On the synthetic term 2 of 42 two-section Monday-to-Thursday rows needed it; the rest that remain (27) are deeper
  or capacity-bound. The needs-attention row's suggested swap (the app side) is where those are offered to a person.

## Decisions still open for Parth and Erin

Questions, not policy. Each names what the app does today; nothing here is decided in the repository.

1. **Retention and deletion.** How long are student data (datasets, runs, versions), the filed workbooks (Files) and
   the activity log kept, and who deletes them? Today nothing is deleted automatically: a term's deletion purges its
   datasets and runs, but the workspace's filed workbooks and the activity log stay (SECURITY.md, "term.purged").
2. **Real student data and FERPA.** Has the institution approved real Andrew IDs and schedules in this app, and who
   is the data steward? Unresolved in the repository: the `anonymized` mode exists, but nothing records an approval.
3. **The AI provider.** Decided 2026-11-14 (the owner, in chat: "it's fine, we should use this"): Ask may send its
   prompts, which hold the Andrew IDs and schedule rows a request is about, to Groq (`openai/gpt-oss-120b`), under the
   owner's personal free-tier key, as it did to Anthropic. Still open: whether the calls should move to CMU's AI Gateway
   instead of a direct key, and the institution's approval of real data (item 2). Today Ask uses one shared key for
   the whole app, the server's `GROQ_API_KEY`, unless the App owner saves another under Settings › Model key
   (Anthropic's or Groq's by its shape; "One shared server key" above).
4. **The Firebase plan.** Spark (free, daily quotas: the Ask budget and the write limits are sized to them) or
   Blaze (billed; needed for a Cloud Storage bucket and the managed Firestore export above)? Today: Spark.
5. **The platform operator and the Monitor.** Who holds `PLATFORM_OPERATOR_EMAIL`, and who holds and rotates the
   Monitor's `MONITOR_GCP_SERVICE_ACCOUNT` and `MONITOR_VERCEL_TOKEN`? Today: Parth, on his accounts.
6. **Conflict Sheets tab order (#111).** The exported Conflict Sheets keep the office's tab names but are ordered by
   program code (AIM, ARMY, BIDA, DA, HCAIT, …), not the office's own order (HCAIT first). Ask Erin if she wants her
   order.
7. **The name check for the API model's answers (settled 2026-11-20).** A typed change's unknown "who" is never sent
   to a hosted model since the owner's privacy design of 2026-11-19 (late), so Ask answers "I don't see Maxie in …"
   for a nickname the term does not hold. The browser backup is not offered such a question either (an offer is made
   only after a hosted call fails), so the check (`modelWhoGuess`) stands only as a guard.

## Keys at a glance

| Key (Vercel) | If it is changed |
|---|---|
| `AUDIT_HMAC_KEYS` | only ever **append** a pair; removing an old pair makes the entries it signed fail the check ("signed with a key this server doesn't have") |
| `SETTINGS_KEY` | the App owner enters the model key again (only a key saved under Settings › Model key; `GROQ_API_KEY` is unaffected) |
| `GROQ_API_KEY` | redeploy; Settings › System shows the new fingerprint once the deploy took. Then revoke the old key at Groq |
| `SIGNIN_AUDIT_KEY` | denied sign-in records start new ids; nothing else |
| `DEVICE_KEY` | every browser gets a new device id once |
| `FIREBASE_SERVICE_ACCOUNT` | redeploy; delete the old key in Google Cloud |
| `BOOTSTRAP_OWNER_EMAIL` | only used once, on an empty system; remove it |
| `PLATFORM_OPERATOR_EMAIL` (round 10) | the operator changes or is off at once; delete `system/operator` when the account changes |
| `MONITOR_GCP_SERVICE_ACCOUNT`, `MONITOR_VERCEL_TOKEN` (round 10) | the Monitor's panels use the new credential within 5 minutes; delete the old key and revoke the old token |

## Push review

The Push review workflow (`.github/workflows/push-review.yml`) runs on every branch push, main included. It calls CI
and Trivy, audits Python runtime dependencies, and checks 32 fixed and 128 commit-seeded synthetic schedules
(`scripts/review-scheduling.py`). In each case every room has its own seats and a random number of students from
outside the build (sometimes none), so any room can fill: each room is held to its seats at every time it is in use,
on the schedule and again on the exported section rosters. Three cases in four also list an either-or requirement a
second time, with the same courses in the same order or in the other order. That is still one requirement: a student
gets one of its courses, never two. The run lists each failing seed with every rule it broke; `--seed N --cases 1`
runs that case again.
`tests/test_review_scheduling.py` breaks each of the checker's rules on purpose. On 2026-11-25, of 70 faults planted in
the checker one at a time (a one-off local run; the faults are not in the repo), it caught 67 and the 32 fixed cases
caught the other 3. Push review posts its results to the open PRs from that branch at that exact head, or to the commit
when no open PR is at that head (a push to main, a branch with no PR, or one that has moved on). Test jobs have
read-only repository permissions. The comment job has its own token and does not check out or execute branch code.

Claude and a person can push under the same GitHub account, so the trigger covers every branch push. CI and Trivy have
no push trigger of their own (2026-11-25): pull requests run them directly, and a push runs them inside Push review,
so a push to main runs them once. No branch rule requires any of these checks.

`src/lib/ci-deps.test.mjs` holds every workflow to one policy (2026-11-25):

- The five jobs that write or hold a secret are pinned whole by a hash: Push review's comment and Codex jobs, the
  Firestore rules deploy and drift jobs, and Add to project. A change to one fails the test until its hash is updated,
  after a review of the change. Action commit bumps alone keep the hash, so check the release a bump brings to
  the actions these jobs hand a secret to.
- Each workflow's name, triggers, token, env and concurrency are written out exactly.
- Every other job names no secret, no `github.token` and not the whole `github` context, keeps a read-only token
  (actions still get it through their default inputs), uses known actions at a full commit SHA with a version
  annotation, and runs every declared step in order. The policy checks the setup action inputs and Graphify's two
  required outputs. The npm script bodies retain their separate fetch checks.
- Every `run:` line that names an installer or downloader on the test's list (pip, uv, npm, npx, curl, wget, apt,
  docker, gh and the rest), alone or at the end of a path (such as `/usr/bin/curl`), in a job that is not pinned or an
  npm script one runs, is listed exactly. A pinned job's lines are fixed by its hash. The fetcher list defines the
  scope of this check inside npm scripts.

It reads YAML, not shell, and guards against mistakes: anyone who can push can change a workflow. A self-test plants
a break of each rule and checks that it is caught.

**A branch picks the workflow up only after it merges main.** GitHub reads a push's workflows from the pushed commit.
A branch made before this workflow reached main (2026-11-24) runs no Push review until it merges main.

**No hosted run has executed a step of it.** GitHub Actions is blocked by billing on this repository. Since
2026-10-17 22:04Z every job is refused before it starts ("The job was not started because recent account payments
have failed or your spending limit needs to be increased"). The Push review runs of PR 171's commits
(44984544323, 44984722799 and 44984768156, 2026-11-22) have 0 steps in every job. Every result so far is a local run,
not a CI result.

The fixed cases pass on main's engine since PR 170 merged (2026-11-24): PR 170's engine reads an either-or
requirement listed a second time, in either order, once. Before it, 15 of the 32 failed.

**The browser E2E (`scripts/e2e.mjs`) is not part of it**, because it does not pass on this branch. On 2026-11-23 it
ran on synthetic data against the Auth and Firestore emulators with the preinstalled Chromium and stopped at its
tenth step: after the edits it waits for Review to read the term's audit log with `?since=`, but since PR #142
(2026-11-10) Review reads one student's history instead (`POST …/audit/scoped`). With that one wait left out in a
scratch copy, 29 steps passed and the 30th stopped: Build now asks first whether to place students in classes with no
set time (2026-11-20), and the script never answers. The script was last changed on 2026-11-06. It also needs the
default local ports (the browser code connects to the emulators at 127.0.0.1:9099 and 8080, and `next dev` sends
`/api/engine` to port 8000), so it ran here only in a copy with those ports changed and Chromium set to
`/opt/pw-browsers/chromium`. Bringing the script up to date is a change of its own; once it passes as committed, it can
be a job of this workflow. The newer Review smoke test (`npm run e2e:scheduling-review`) is not part of it either: it
needs `npm run dev:local` running (the emulators, the engine and `next dev`) and Chromium, so it would be a job of its
own.

For the optional read-only Codex review, set the repository Actions variable `CODEX_PUSH_REVIEW=true` and
configure the `OPENAI_API_KEY` Actions secret. Enable this only for a provider account approved for repository code.
The job reviews the checked-out source. Review feedback and test data should use synthetic records.
