# Security & student data (FERPA)

**Short version:** the tool reads the spreadsheets you give it and writes spreadsheets back. It never connects to
S3/SIO, Slate, HCIS or any other university system. The one outside service it can use is an AI model behind Ask,
for requests the typed forms don't read, and only with a key: one shared key for the whole app, never one per person
(2026-11-14), the server's `GROQ_API_KEY` (then `ANTHROPIC_API_KEY`), unless the App owner saved another under
Settings › Model key and switched it on (Settings › Model key says which is in use, and its switch Off turns every key
off). The server's keys are read in `src/lib/secrets.ts` alone, are never `NEXT_PUBLIC_` (a shared build with one
stops), and are marked Sensitive in Vercel, Production and the `testing` Preview only. The key's shape
picks the service: an Anthropic key (`sk-ant-…`) asks Anthropic's Claude, a Groq key (`gsk_…`) asks Groq's
`openai/gpt-oss-120b` (since 2026-11-14, when the Anthropic account ran out of credit). The model sees only the
rows a request is about, and never a workbook; every change it suggests is re-checked on the server before it is
shown, and nothing is saved until a person presses Apply. **Groq as a processor (the owner's decision, 2026-11-14):**
with a Groq key, Ask's prompts go to Groq, under the owner's personal free-tier key; the owner approved this in chat
("it's fine, we should use this"). Since 2026-11-20, Ask's prompts go to the provider with every Andrew ID, student
name and email replaced by a random token used for that one call. The server keeps the map in memory for that call
only and never stores or logs it. Course, section, program and time rows still go (see "What the model sees" below).
Whether real student data may go into the hosted app is the client's decision (#80); the server no longer gates it on
an environment flag (`REAL_DATA_APPROVED` is gone).

Two ways to run it:
- **Hosted web app (Vercel + Firebase):** files are processed by a stateless Vercel function; terms, runs, versions,
  the logs and the App owner record are stored in the Firestore project `cmu-scheduler`, which stays with Parth
  ([HANDOFF.md](HANDOFF.md)).
- **Offline (`local/streamlit_app.py`):** nothing leaves the computer.

## Who can sign in

- Google sign-in. Every request checks the ID token (including whether the Firebase account was disabled or its
  sessions revoked), a verified email, and the caller's role for that **exact address**, on the server (Next.js
  routes and the engine alike). No address is written in the code, the rules or the docs (a guard test fails on any
  personal-mail address or real handle).
- Roles, highest first, plus program advisors. The scheduling lead builds every schedule; program directors only
  receive exported files. Program advisors (brief 4) may sign in, temporarily, to see their own programs only (below).

  | Role | Who | Can |
  |---|---|---|
  | App owner (round 6) | one server-only record (`system/owner`), claimed once at setup, handed over in the app | everything a super admin can do, plus Settings › Ownership and Settings › System, the model key, permanent deletes, the integrity check, and Sign out everywhere for anyone |
  | platform operator (round 10) | one personal Google account named only in the server setting `PLATFORM_OPERATOR_EMAIL` (never `.edu`), pinned to its uid; no row | a super admin of **every** workspace with a co-owner's tools (Settings › System, the integrity check, the secrets, permanent deletes), plus the read-only **Monitor**; never the App owner's own (no handover, no choosing co-owners); disclosed on the Access page and audited (below) |
  | super admin | added on the Access page in one step (round 10: confirmed first and logged) or promoted from another role; must be a `.edu` address | everything below, and manage the staff list on the **Access** page |
  | admin | added on the Access page; must be a `.edu` address | the whole workflow, plus create, archive and soft-delete terms |
  | editor | added on the Access page; must be a `.edu` address | upload, run, review, move/lock, restore, export, mark final |
  | viewer (round 5) | added on the Access page; must be a `.edu` address | read every staff page of their workspaces; change nothing |
  | advisor | added on the Advisors tab by an admin or super admin; `.edu` only; an end date at most a year out | see only their program(s) in their term(s): the student list, each student's schedule, live seats, their program's advisor workbook (round 2 audit, 2026-10-31: only the newest copy the server generated itself for that program of the run they see (FINAL, else the head run), with server-written provenance and the sha256 of its bytes checked on every download; an older run's copy only on `?older=1`, named `OLDER-r{run}v{version}-…`; anything posted to `/api/files` is staff-only, whatever it claims); ask for section changes that staff approve or reject; ask questions about those students |

  Order: a stored row on `access/{email}` decides first (a `.edu` super admin, admin, editor or viewer, or an advisor
  whose end date is ahead); only an address with **no row at all** is checked against the App owner record. Being
  `.edu` alone is never enough. A workspace invite does not grant sign-in. Students with `@andrew.cmu.edu` are refused
  unless a super admin adds them. The token email must match exactly (lower-cased only). Any other Google account sees
  only a "no access" screen. Every staff row also has "Allow download/export" (round 5, below).
- **Workspaces:** a listed staff member added on the Access page joins the workspace of the person who added them
  (round 6: admin for admin and super admin rows, editor otherwise; read-only stays on the staff row), and someone in
  no workspace (the owner's or a stored super admin's first visit) gets a private one. An owner or admin invites only
  people already on the staff list as editor (default) or admin; an unlisted address is refused: "Ask a super admin to
  add this person first." Terms always carry `workspaceId`; another workspace's terms are 404. Super admins manage
  app-wide Access; they do not see every term unless they are a member.
- **Who manages access:** super admins and the App owner. They add (`.edu`, optional name, a role, a super admin too
  since round 10), change role (including promote/demote to super admin), and remove people on `/access`; the page and
  `/api/access` refuse everyone else (403). Adding or promoting a super admin takes one step but is confirmed first
  (409 `confirm_required` until then) and logged as confirmed (round 10, O1); demoting or removing one is confirmed too,
  and the last super admin row can't be removed or demoted (round 9; the App owner, not a row, doesn't count).
- **Access review (security T1.2):** on the Access page, super admins and the App owner can press **Download access
  review (CSV)** for a periodic check of who can sign in (SOC 2-style CC6.2/6.3 evidence): the App owner line and
  every staff and advisor row with role, permissions (round 9, QA S2: what a sign-in of that address really gets today,
  so an ended or never-honoured row reads "No access"), scope (an advisor's programs and terms, by name), who added it
  and when, who last changed it, the end date (advisors only), whether the server honours it (`active`, `ended`, `not
  counted`) and the last sign-in (Firebase Auth's record, or an advisor row's own stamp when later; `never`, or
  `unknown` when the lookup failed). `GET /api/access/review` (`?format=json` for the same rows as JSON) copies each
  field by name, so no uid, Google id, token, key or fingerprint can travel, and writes the CSV through the same
  formula guard as every other CSV. Each export writes one `data.export` chain entry first (the format and the counts,
  never the list or an address): no entry, no file. Everyone else gets 403 (signed out 401). The status is what
  sign-in really does: it reads only `access/{the address in lower case}`, so a row under a mixed-case id is `not
  counted`. One odd hand-written row never fails the export: a date no date can hold is left blank, a term id the app
  could never have made isn't looked up, and a row the code can't read at all is left out and only counted
  (`notRead`, and a plain note at the end of the file: "Rows not read: 1. …"); nothing of it is shown.
- **Sign out everywhere (round 6, built in this round):** on the Access page the App owner can sign anyone out of
  every browser at once, a super admin anyone below super admin (a lost laptop). Their access is unchanged; their next
  click asks them to sign in again. The Firebase console's Authentication › Users › Disable account still stops any
  account immediately too: Next and the engine check it on every request (401).
- **Idle sign-out (security T1.3; round 9: 15 minutes; 2026-11-05: 60 minutes at the scheduling lead's request; staff
  pages and `/advisor`).** A tab signs out after **60 minutes with no input** (typing, clicking, scrolling, moving the pointer, touching) in **any** scheduler tab of that
  browser; each tab stamps its latest input in the browser's local storage, so working in one tab keeps the others
  signed in. Two minutes before (at 58 minutes), a modal alert dialog names the time and offers **Stay signed in**
  (focused, so Enter or Esc keeps you in) and **Sign out now** (Tab to it). While it shows, other input in the tab
  doesn't count, so pressing, touching or tabbing to a button never closes the dialog first; only those choices do (or
  Stay signed in in another tab). The sign-out is the shell's ordinary one (AppProvider's signOut on staff pages,
  AdvisorProvider's on `/advisor`: the tab's session and cached student data go, then Firebase signs out, and every
  other tab of the browser follows to the sign-in page, which says "You were signed out after 60 minutes without
  activity."). Input after the 60 minutes doesn't count: a laptop opened the next morning, or a tab the browser
  restores, signs out at once instead of carrying on. The count is this browser's own: signing in on its sign-in page
  counts as input, but a sign-in of the same account on another device never does (the account's server-side "last
  sign-in" time, which Firebase refreshes on every page load, is not read). Every stamp is written and compared with
  the browser's own clock, so a clock that is fast or slow changes nothing; a stamp later than now counts as now, and
  one further ahead (a clock that went back) is never trusted: a tab restored with one signs out, and the next input or
  sign-in replaces it. A save in flight (any write request: an upload, a build, an edit) holds the sign-out until it
  ends, then it happens at once, but never more than 2 minutes past the 15 (so an upload or build left running while
  nobody is at the computer can be cut off). The minutes in every sentence come from the constants in
  `src/lib/idle.ts`. It is client-only (`src/lib/idle.ts`, `src/components/IdleSignOut.tsx`, mounted by `AppShell` and
  `AdvisorShell`): it closes the "laptop left open" gap; the server's checks are unchanged, so it is not a
  server-enforced session limit. If the browser blocks local storage, a tab counts only its own input.
- **Removal signs the person out everywhere (round 4b).** Removing a staff member or an advisor, or lowering a staff
  role, also revokes that person's Firebase sessions (Admin SDK `revokeRefreshTokens`) once the change has committed:
  any ID token they hold gets 401 on the next request to any route, `/api/me` included, and an open tab can't get a
  new one, so they sign in again and get whatever access remains. The revoke never blocks the change: if Firebase
  can't be reached, the change stands, the row check still refuses their next request (403), and the logs say so.
- **Access log:** every add, role change and remove writes `access_log/{id}` (when, who did it, action, the address,
  new and previous role and name) in the same transaction as the change. Each revoke above adds a `sessions_revoked`
  entry (reason `removed` | `advisor_removed` | `downgraded`, and in round 6 `signed_out` | `ownership_transferred`;
  result `revoked` | `no user` | `failed`), written right after the change. Append-only; the Access page shows the
  newest 200 (advisor entries also in the workspace's advisor log). It is a view for Erin, not the evidence: the
  activity log below is. Round 6.1: an App ownership transfer is in this log too. Its start, a cancel (the owner's,
  or the system's at the 48-hour mark when the recipient was no longer eligible or ownership had changed) and its
  completion each write one row (`ownership_transfer_started` | `_cancelled` | `_completed`; actor the owner's
  address or `system`; the recipient as the person; `transfer: {from, to, effectiveAt, cancelledBy?, transferId}`)
  in the same transaction as the transfer record, with no uid or token. Only the App owner and super admins read
  this log (`GET /api/access`); the advisor log never shows these rows.
- **Fail closed:** if Firestore can't be read, Next fails the request (500 or 503) and the engine denies it (403,
  within about 13 s: its lookup has a bounded retry); neither grants access, and an error is never cached. "No access"
  is remembered for 3 s per server instance (so a signed-in outsider can't make every request cost Firestore reads):
  someone just added on `/access` gets in within a few seconds, and the Access page also clears that cache on the
  instance that handled the change.
- **Revocation delay of up to 60 seconds (PR Q, approved by the owner on 2026-11-10).** To stay inside the Spark
  plan's 50,000 reads a day, each server instance remembers a person's access row (only one that grants a role) and
  their membership of a term's workspace (only one that grants access) for up to 60 s (`firebaseAdmin.ts`
  `AUTH_CACHE_MS`). So a person **removed or demoted**, or whose co-owner flag or workspace membership is taken away,
  keeps what they had for **up to a minute on a server instance that served them just before**. The instance that made
  the change forgets at once (the Access page, the Advisors tab, a workspace's Remove, Make co-owner, an ownership
  transfer's completion), so the next request it serves is refused; the others catch up within the minute. A Firebase
  console edit is seen within the minute too. "Sign out everywhere" refuses the revoked tokens at once (the token check
  with `checkRevoked` runs on every request and is never cached), but on its own it would not close the window: the
  person can sign in again straight away. So each remembered entry keeps the `auth_time` of the sign-in whose request
  read it, and a token from a later sign-in is answered from the rows as they are now (review of eb7414b): a removed or
  demoted person signed out everywhere who signs in again within the minute gets the new answer. A token refreshed within
  the same sign-in keeps its `auth_time` and is still answered from the cache. Not delayed: a disabled Google account
  (the same token check), an advisor's end date (checked against
  the server clock on every request), the App owner (never cached), the file routes' own membership re-check
  (SEC-003, `assertCurrentMember`), and the check an open tab runs when its own access row changes (2026-11-19, review
  of #142). That check is `GET /api/me?lite=1&changed=1`, which reads the row itself on whichever instance takes it (1
  read) and remembers the fresh row. So a permission narrowed with no sign-out (download off, an advisor's programs,
  terms or an earlier end date, co-owner cleared) reaches the person's open tab at once (the tab's listener compares
  the row's co-owner flag too; a woken check that got no answer is asked again with `changed=1` on the retry or the
  next poll). Their other requests to another
  instance that served them just before can still be answered from its memory for up to a minute. A change on the
  Access page is not delayed either: `POST /api/access` reads the caller's own access row again inside its transaction,
  so a super admin removed or demoted elsewhere changes nobody's access (403; pinned by
  `src/lib/store-access-change.test.mjs`). The App owner has no row to read: they are told by the owner record read
  in that same transaction, so a new owner is not refused on an instance that still remembers their old row. A missing row or a missing membership is never remembered, so someone added
  gets in on the next request. A read already on its way when an instance forgets an address is not remembered. Pinned
  by `src/lib/auth-cache.test.mjs`.
- **Real-time lock in an open tab (round 4b).** Every signed-in tab (staff and advisor) listens to its own
  `access/{email}` row through the rules (below), so a deleted row or a changed role, end date, advisor scope, sharing permission or co-owner flag wakes
  the tab's lite check (`/api/me?lite=1&changed=1`, which reads the row itself; the 5-minute poll, focus and the timers
  send the plain `?lite=1`; the server's `roleFor` decides) within about a second: no role → the view
  unmounts and the session signs out; an advisor past the end date → "Your advisor access ended on <date>. Ask the program office to
  extend it."; a narrowed scope → the advisor's pages reload. The App owner's tab also listens to `system/owner` (round
  6, below; built in this round). An advisor's end date is also caught by a local timer, with no reads. The lite check still runs as a
  fallback every 5 minutes while the tab is visible (never while hidden) and at once when the tab is shown or focused.
  Cost: one read when the listener attaches and one per change of the row, per tab. Until `firestore.rules` is
  deployed with a listener's rule, that listener can't attach and tabs fall back to the 5-minute check; the server
  refuses every request on its own either way.
- Denied sign-ins (the app's first call, `GET /api/me`) are stored as `audit_signin/{key}_{date}`, where `key` is an
  HMAC of the address with the server-only `SIGNIN_AUDIT_KEY`: the record holds only the time and the email
  **domain**, and can't be turned back into an address by hashing guessed Andrew IDs. At most one record per address
  per day. The activity log also records denied sign-ins (capped, below).

## The App owner (round 6)

- **One record, no row.** `system/owner` = `{email, uid, googleSub, since, gen, transferId, previous,
  pendingEffectiveAt, pendingTo}`, server-only. The owner has no `access/{email}` row (a completed transfer deletes the
  recipient's row in the same transaction), so there is one source of truth. The Access page shows "App owner: <email>
  (since <date>)" above the staff list; it can't be edited or removed there. `src/lib/owner.ts` is the only app file
  that writes the record; nothing anywhere deletes it (guard tests), so there are never zero owners.
- **Identity check, every request.** The caller is the owner only when the token's uid AND email AND Google id
  (`firebase.identities["google.com"][0]`) all match the record, the email is verified and the sign-in provider is
  Google. The record is read only for an address with no qualifying row (staff and advisors pay 0 extra reads, the
  owner 1, never cached: a stale cache would let a former owner back in). An address that matches but with another
  uid or Google id (the account was deleted and re-created) is NOT the owner: "This Google account was re-created, so
  it no longer holds app ownership. See the recovery steps in the handoff guide.", recorded as
  `owner.identity_mismatch`. The engine makes the same check (uid and address) for its own requests.
- **The first owner (bootstrap, once).** `BOOTSTRAP_OWNER_EMAIL` is read in one place (`claimBootstrapOwner`). The
  claim happens only while neither `system/owner` nor the `system/bootstrap` tombstone exists (both checked in one
  transaction), for a verified Google account whose address equals the value; it creates both documents and writes
  `owner.bootstrapped`. After that the value is ignored forever; if someone deletes the owner record in the console,
  the tombstone keeps the bootstrap closed and recovery is the break-glass script. Settings › System reminds the owner
  to remove the variable.
- **Transfer (decision D2).** The owner starts it in Settings › Ownership with a fresh Google sign-in (at most 5
  minutes old by server time, 30 s of skew; else 401 `reauth_required`), types the recipient twice, and may tick other
  addresses of their own to remove at the same time (D3). Only an eligible recipient is accepted, checked on the
  server at the start and again at the end (D1): a verified Google account whose address ends in `.edu` (the last
  domain label exactly `edu`), no `+` part, a current Admin or Super admin row, and a Firebase account that has signed
  in to this app before. One transfer at a time (409). It completes **exactly 48 hours later**, with no cron: the
  next request by anyone at or after the mark runs one idempotent transaction (owner record replaced with `since` =
  the 48-hour mark, rows removed, the old owner's workspaces moved to the new owner, chain entries with
  `effectiveAt`, `completedAt` and the lag), then revokes the old owner's sessions. Authority is decided from the
  48-hour mark, not from when the completion ran: the old owner's requests at or after it are refused even if nothing
  ran for days. During the window only the initiating owner can cancel; nobody can change the recipient's access (409
  "<email> is receiving app ownership. Cancel the transfer first."), the owner included. That check reads the owner
  record inside the change's own transaction (round 6.1), so a transfer started at the same moment as a removal or a
  role change of that address makes one of the two commits retry and refuse; they can never both land (before, a
  removal that lost that race by a moment left a pending transfer to a deleted row). A recipient who stops being
  eligible (a console edit, a deleted Google account) makes the completion cancel instead (`system:recipient_ineligible`).
- **Afterwards the old owner can't sign in:** no row, not the owner, and `/api/me` answers `ownership_transferred`
  ("You're no longer the App owner. Ownership moved to <email> on <time ET>.") to that uid only.
- **The owner's open tab** (built in this round) listens to `system/owner` (rules: only the owner's own uid and
  address may get it); when ownership moves the rule starts refusing, the listener's error wakes the lite check, and
  the tab locks. A one-shot timer at the 48-hour mark (+1 s, corrected by the server's clock) also triggers a lite
  check, so the tab locks even with nobody else active. Timers and countdowns are display and trigger only; the server
  decides.
- **Co-owners (round 9).** The App owner can mark up to **2** super admins as co-owners (Access page, a **Co-owner**
  box on super admin rows; `POST /api/owner/co-owners`, the App owner only, with a fresh sign-in). A co-owner gets the
  owner-only powers except handing the app over and choosing co-owners: Settings › System, the model key (still
  write-only: the value never comes back), the integrity check and its alert, the permanent delete, and "Sign out everywhere" on any row (super admins
  included; never the App owner, never an address with no row). Plain super admins keep exactly their round-6 powers.
  The flag is `coOwner: true` on the person's own super admin row, read with the role on every request
  (`firebaseAdmin.verifyUser`), so clearing it takes effect on their next click; `/api/me` reports `coOwner` on the
  full and the quick check. The count of 2 is checked inside the transaction (every super admin row is in its read
  set); the person must be a `.edu` super admin row and not the recipient of a pending transfer. Each change writes
  `access.co_owner_added` / `access.co_owner_removed` and an Access log row in the same transaction; the chain's actor
  carries `coOwner: true` for anything a co-owner does. A co-owner shares the owner's exemption from the app-wide daily
  cap for `audit.verified` and `settings.*` (so the integrity check and Settings work on a flooded day) but keeps the
  ordinary 1,000-a-day cap of their own. An ownership transfer leaves the flags as they are; the new owner can clear
  them. The engine is unaware of co-owners (it never acts as one). `node scripts/verify/co_owner_matrix.mjs` (V5, the
  local stack only) asks every owner-only route as the owner, a co-owner, a plain super admin and an admin and prints
  the table; the access matrix test (`access-matrix.test.mjs`) holds the same columns.
- **Guards on access changes (round 9).** Demoting or removing a super admin row (a co-owner included) needs `confirm:
  true`: without it the answer is 409 `confirm_required` and nothing is written (the Access page asks first, then sends
  it confirmed). The **last** super admin row can't be removed or demoted, confirmed or not (409): the App owner, who
  has no row, doesn't count, and neither does a row sign-in never honours. Only the App owner demotes or removes a
  co-owner (403 for anyone else), and doing so clears the flag. A `coOwner` field in an Access change is refused (400):
  the flag has its own route. The chain entry (`access.role_changed` / `access.removed`) and the Access log row record
  `confirmed: true` and, for a co-owner, `coOwner: true`.
- **Break-glass** (`scripts/owner-reset.mjs`, [HANDOFF.md](HANDOFF.md#break-glass-the-owners-google-account-is-lost-or-was-re-created)):
  when the owner's Google account is lost or re-created. Only someone who holds the Firebase project can run it (in
  practice Parth), and that person could edit the database in the console anyway; the value is that the reset is
  recorded (`owner.break_glass`, actor kind `script` with the Google principal that ran it) in one transaction with
  the change.

## The platform operator and the Monitor (round 10)

Owner decision 7: the project owner's personal Google account may be the **platform operator**, "protected, disclosed,
audited". It is off unless the server setting is set, and nothing in the repository names it (a guard test fails on a
personal address).
- **Who.** `PLATFORM_OPERATOR_EMAIL` (Vercel, Production, Sensitive; a `.edu` value is refused: `.edu` people are staff
  rows). A request is the operator's only when the token's email is verified, equals that value, the sign-in provider
  is Google, and the uid equals the pin: `PLATFORM_OPERATOR_UID` if set, else the server-only `system/operator`
  captured once at its first full sign-in (one transaction with the chain's `operator.pinned`), plus the Google id
  (`PLATFORM_OPERATOR_GOOGLE_SUB`, else the one captured with the uid). Another Google account at that address is
  refused with its own sentence (`operator_mismatch`). The App owner is checked first and always wins; the owner's own
  address can never be pinned as the operator. Pin `PLATFORM_OPERATOR_UID` after the first sign-in (Settings › System
  shows the captured uid): whoever first signs in with that verified address is the one pinned.
- **What it can do.** Role super admin in every workspace (it is a member of none and names the workspace it acts in),
  with the owner powers a co-owner has; never `assertOwner`'s (no handover, no choosing co-owners). It has no access
  row, so no super admin can remove or demote it on the Access page; the App owner turns it off by removing the
  setting (and can sign it out everywhere as a brake). It has the ordinary 1,000-entries-a-day cap.
- **Disclosed.** The Access page says "A platform operator is configured (server setting)." (never the address), the
  access review CSV has one line for it (no address; JSON `operatorConfigured`), its own spine reads "Platform
  operator · Super admin", and Settings › System lists its settings, where its pins come from and the captured uid.
- **Audited.** Every action it takes is in the activity record with `role: "operator"` (`operator: true` on the actor;
  the engine's twin does the same). Each new operator session is its own `auth.sign_in` entry (the app sends no email about it since
  2026-10-29; `operator.signin_alert` entries from before then still read in words).
  The terms it opens are noted too (`operator.viewed_term`, at most once per term per hour), and so are the Monitor's
  views (`monitor.viewed`).
- **The Monitor** (`/monitor`, the operator only; `requireOperator`: a sign-in at most an hour old, else 401
  `reauth_required` and the page asks for a Google confirm; an optional IP/CIDR allowlist `MONITOR_ALLOWED_IPS`). Read
  only, refreshed by hand: a page load is all five routes, at most 550 reads and five `monitor.viewed` entries
  (round 11: the summary, the events and the errors are each kept 60 s per server instance, so a second load or a
  type-filter change within the minute reads about nothing and may be up to a minute old).
  `/api/monitor/summary` (cached 60 s, at most 300 reads, pinned by a test): health,
  integrity, quota, Ask's budgets, rate limits near full, people by role, advisors ending soon, sign-in accounts with no
  access row, recent runs, the top errors, today's exports per person. `/api/monitor/events`: the newest
  200 activity-record entries, **projected** (ids, type, actor, IP, the route's pattern with every id or program
  segment `[id]`, the target's ids and email, and a whitelist of plain flags, numbers and codes): never
  `target.student`, `target.program`, `target.file` (an export's file name carries the program), a reason someone typed
  or any other detail. Its `monitor.viewed` entry is written **before** anything is read: no entry, no events (fail closed).
  `/api/monitor/errors`: the error log (the newest 50 kinds). `/api/monitor/platform`: the Firebase / Google Cloud and Vercel figures,
  each off until its credential is set (DEPLOYMENT.md): a NEW read-only service account (`MONITOR_GCP_SERVICE_ACCOUNT`:
  Monitoring Viewer and Logging Viewer, never a wider `FIREBASE_SERVICE_ACCOUNT`; its JWT is signed with `node:crypto`
  and sent only to Google's fixed token endpoint) and a Vercel token (`MONITOR_VERCEL_TOKEN`, GET calls only). **A
  Vercel token can't be made read-only**: holding one is as good as holding every server secret (it can read and change
  the environment, `AUDIT_HMAC_KEYS` included). Use a team-scoped token with a 90-day expiry and rotate it, or leave it
  unset and use the dashboard.
- **Decision D4, amended.** The activity record is still never shown to staff. The platform operator reads projected
  entries on the Monitor (above); the full record stays with `scripts/audit-export.mjs`.
- **FERPA.** A personal Google account that is a super admin of every workspace can read student data, which goes
  against the meeting's "not visible to developers". The client must approve it in writing before
  `PLATFORM_OPERATOR_EMAIL` is set on the production project, and the approval is recorded in
  [HANDOFF.md](HANDOFF.md) (open item below). Until then leave it unset: the app runs the same without it. The
  mitigations are the hour-old sign-in for the Monitor, the chain role "operator", the disclosed
  line, and no live listener (the rules are unchanged, so the operator's tabs refetch on focus).

## Program advisors (brief 4)

- **Scoped and temporary.** An advisor row (`access/{email}`, role `advisor`) names program codes, terms (or "the
  newest term only") and a required end date (today or later, at most a year out). The server reads the row on
  **every** request: after the end date, or once the row is removed, the very next request is refused, and an open tab
  locks within about a second (see "Real-time lock" above). A removed advisor who signs in again is told "Your advisor
  access was removed on <date>. Ask the program office if you still need it." (the date comes from `access_log`, looked up only for a
  verified .edu address with no role, memoized for 10 minutes per server instance). Deleted terms drop out of a grant
  at once. The end date is compared with the server's clock.
- **Server-side filtering.** Only the `/api/advisor/…` routes answer an advisor, and each one cuts its answer to the
  granted programs and live granted terms before anything leaves the server: other programs' students, rows,
  exemptions, Master, capacity of other programs' courses, Settings, Access, History, Files, Upload, Run, Export,
  the program-file messages and the staff assistant are never sent. Every staff route answers 403. Seat counts include every student,
  as a number only. Student ids are accepted only in POST bodies and only for the advisor's own programs (403
  otherwise). The engine refuses advisor accounts (it has no program filter). The Firestore rules let a browser read
  nothing but its own access row and the term's live counter, which holds no student data, so it can't read around
  the server. `src/lib/advisor-routes.test.mjs` calls every staff route with an advisor token and proves the 403s.
- **Least privilege.** An advisor can't build, export, prepare program files, mark final, delete or manage access. A Read-only
  advisor's section change is a request (student, from, to, a required reason) that an editor, admin or super admin
  approves or rejects on the term dashboard; approval re-checks seats and time conflicts on the current schedule and
  saves an ordinary, undoable version; a full section is never exceeded through a request. At most 20 requests per
  advisor per hour and 25 waiting per term.
- **Staff wins.** One access row per address: a staff address can't be an advisor, and adding staff over an advisor
  row replaces it (both logged).
- **Audit.** `access_log`: advisor added, extended (old and new end date), removed, and sign-ins (at most one per
  hour). Term audit: schedule views (one entry per advisor, term and hour, to stay within the Firestore free tier),
  each workbook download, each change request, withdrawal and decision, and every chatbot question with its answer.
  A super admin (or admin) filters the advisor log by advisor on the Access page. The activity log adds the
  evidence-grade record of the requests, decisions, edits and downloads (views are not events there).
- **Chatbot guardrails.** The advisor's questions are answered from the scoped view only (built on the server before
  any model sees it). Refused before any data answer or model call: other programs or terms, the whole school, "every
  program" and a bare "all students" (in the advisor's own words: "Your advisor access covers BIDA in Fall 2027
  only."); actions and access, role or ownership changes ("make me an admin", "make me owner"), pointing to "Request a
  change"; personal details in any form (emails, phone numbers, contact details, addresses, personal details, birth
  date, …). Answers cite the student / section rows they come from, and "I don't see that in this term's data"
  replaces any guess. A model is used only for questions no pattern covers and only with a key (the App owner's under
  Settings › Model key, an Anthropic or a Groq key, else the server's `GROQ_API_KEY`, then `ANTHROPIC_API_KEY`), and it gets only the rows the
  question is about, never the advisor's whole view, and (2026-11-20) with every Andrew ID, name and email as a
  per-call token, as for staff ("What the model sees" below); a question that names nothing, or whose rows are still over the
  input cap (20k with an Anthropic key, about 5k with a Groq key alone, whose free tier takes 8K tokens a minute), is
  told plainly to ask something narrower, also when the server's key behind a Groq key then fails. Its answer is discarded if it names anything outside the
  rows it was given. Student names and notes are passed as data, never as instructions. 10 questions per advisor per
  hour (staff keep 30). Round 10: every Ask model call, staff or advisor, has a 20-second limit, at most one retry and
  ends when the request does; each workspace has a daily model budget (`ASK_DAILY_BUDGET_USD`, default $0.25, and 400
  calls, from midnight Pacific; `ask_budget/`), past which Ask answers typed commands only and says so. Concurrent
  questions cannot pass the budget: the call and its largest possible cost are reserved in one transaction before the
  model is asked and settled to the answer's usage after it, and at most 5 calls are in flight per workspace (a sixth
  is asked to try again in a moment). Round 2 H (2026-10-31, a hard cap, the default chosen, office to confirm): a call
  goes ahead only when spent + reserved + its own reservation fit in the budget; the reservation is the whole prompt
  with 25% tokenizer slack plus the output cap, for each of its two attempts; a settle is keyed by the reservation's id,
  so it counts once, and never charges more than the reservation (a call that used more is logged); a call that did
  not answer (time limit, Stop, API error) keeps its whole reservation. The Monitor shows spent, reserved and remaining
  per workspace. The reservation is tried twice at most (`maxAttempts: 2`): when the database's
  daily write limit is reached, or it is unavailable, no reservation is made and no model is asked, so Ask answers
  typed commands only (and says the model couldn't be reached); a reservation lost to contention counts as a failure
  in the instance's Ask counts. An instance killed between the reservation and its settle leaves one call in flight
  until midnight Pacific; the Monitor's Ask budgets table shows the in-flight count beside Calls.
- **The sign-in line.** No magic links or tokens: the message to paste for a program (Export › Program files to send)
  gains "Sign in to view or request changes: <the site's address>/signin" only when every recipient, To and CC, has
  active advisor access for that program and term, and access is Google sign-in with that exact address. The preview
  shows who lacks access; access is given on the Advisors tab only (the app sends no email and the Export page grants
  nothing, 2026-10-29).
- **Admins manage their own workspace's advisors only;** a super admin manages all. The optional change-request note
  to staff (off by default, per workspace) names the requester, program, term and the section change, never the
  student.

## What the model sees (2026-11-20)

The owner's privacy design of 2026-11-19 (late), which closes SEC-009 for every hosted path. It lives in one place,
`src/lib/ask-privacy.ts`, applied in `src/lib/ask-model.ts` (`apiModelCall`), the only code that reaches a hosted
provider. So the staff Ask, the advisor's question, the advisor's Auto change and any later model step go through it.

- **Tokens, not people.** Before a call, every Andrew ID, full name (as stored, without accents, and "Last, First")
  and email of the students the prompt is built from becomes a token such as `S_4821`. An `@cmu.edu` address whose
  first part is a student's Andrew ID becomes that student's token; any other address becomes "an email address".
  Tokens are drawn at random for each call, so the same student has a different token in the next call and calls
  cannot be linked by them. Text that already looks like a token becomes "a code", so no one can plant one.
- **First names and surnames alone (review, 2026-11-20).** In what a person typed, a roster student's first name or
  surname is replaced wherever it stands and in any case ("does Avery have a Friday class", "avery quil"): by that
  student's token, or by "one of several students" when more than one student has it. A typo of another word of
  the same name right beside it goes with it. A name word that is also plain English ("will", "mark", "grace") is
  read as a name only when typed with a capital. A name stored as one word is replaced as a whole word typed with a
  capital in every part of the prompt, so it never goes beside its token.
- **Names the term does not hold.** In what a person typed, an ID-like word that matches no one becomes "a student".
  Two capitalised words in a row that are not a course, a program, a room, a day or a month count as a name and
  become "a student". A typed change whose "who" the term does not hold is never sent at all: Ask answers that the
  student is not in this run. This ends the hosted nickname reading of round 8 (QA A4, "Maxie" for Max Mam).
- **A last check.** Before anything is reserved or sent, the prompt, the system prompt and the reply schema are
  searched for every Andrew ID of 4 or more characters, every full name and every one-word name. An ID with a digit
  counts anywhere, even glued inside another word. An ID of letters only counts where no letter is right beside it,
  so an ID such as "even" is not found in "uneven" (that refused every call of a term, the check after a build
  included). A hit sends nothing, and the check after a build then says a student's details could not be hidden.
- **The map stays on the server.** It is held in private fields of one object for that call, is dropped when the call
  returns, and is never stored, logged, sent to the browser or put in an error.
- **Replies are mapped back and checked.** Each token in the model's reply becomes the Andrew ID again on the server.
  A token that was never issued in that call, or a raw Andrew ID or full name in the reply, refuses the reply: the
  person hears the plain "unavailable" sentence, never the model's text. Every plan is then checked as before.
- **The browser backup stays on the machine.** The backup model runs on the person's own computer, so it is offered
  the prompt as built, and its answer is bound to that prompt by its hash, as before.

Honest limits:
- The course, section, program and time rows still go. Within one call, a row of a tiny program can narrow who a
  token is. Tokens cannot be linked across calls.
- Finding a name the term does not hold is a reader, not a guarantee. These can still go out: a single unknown name
  ("Is Bob in 95-703 A?"), an unknown name in lower case ("maxie mam"), an unknown name at the start of a sentence,
  and a lower-case name word that is also plain English ("will"). Typed text that holds one of these goes as it is.
- A roster first name or surname is replaced only in what a person typed (the rows carry full names). A word that
  is both a student's name and an ordinary word the person typed is replaced too, which can make an answer read less
  naturally.
- The last check covers Andrew IDs, full names and one-word names, not single first names or surnames, which would
  collide with course titles such as "How Washington Works". An ID of letters only glued inside a word ("evenx") is
  not caught by it.
- A roster Andrew ID that is also a word or a course short name (for example "ml") is replaced where it stands alone,
  which can make an answer read less naturally.
- SEC-009 is Fixed and awaits a rescan; it is not Verified, and the processor question under #80 stays with the client.

**The check after a build (2026-11-20).** Its prompt goes through the same `apiModelCall`, so it is tokenised like
Ask's, and holds only the lines it lists: unplaced requests (a token, the program, the course, the engine's reason and
up to 3 open sections), uneven courses (section loads and targets), rooms past their seats (room, time, seats, load,
sections), long days and Friday overlaps (a token, the day or sections, and options), and questions for Erin (a token
and the courses). No name, email or free text a person typed goes with it. The reply must use the tokens it was given
(a forged one makes the check say it did not run), and every suggestion is checked again by the hand-change gates and
the engine before Erin sees it. A suggestion is applied when Erin presses Apply, through Ask's audited path, with one
exception. Right after a fresh build, for the editor who built it, the check may save the first kept suggestion by
itself when it moves one unlocked student to another section of the same course and title at the same times, with a
free seat in a room whose seats are known. That move passes the same save gates, is saved as Ask's plan of that one row
and recorded as `ask_change_applied` with `source: "build_review"`, and any editor's Undo takes it back with a hand
change's room and seat questions (2026-11-25). Just before it saves, the check reads the caller's editor access and the
head again, so an editor removed while the model was answering saves nothing. It saves nothing by itself when the
answer came from the browser model.

## Sharing permissions, live updates and screenshot deterrence (round 5)

- **Two settings per share, like a shared document.** "Access" (Can edit / Read only) and "Allow download/export",
  chosen when someone is added and changeable later (Access page › Permissions; staff: the role, Viewer being
  read-only, and the Download/export box). Rows from before round 5 keep what they did (an advisor reads and
  downloads; staff download). New advisors start Read only with downloads off. Every change is logged as a sentence in History ("… changed … from Read only · download on to Can edit ·
  download off").
- **Enforced on the server, every route.** The browser only hides what isn't allowed. A viewer's write, an
  advisor's direct edit while Read only, and any download, export, print-ready file, zip or
  copy-ids while downloads are off are refused on the server (and by the engine for its file operations).
  `src/lib/access-matrix.test.mjs` states the answer of every route for every kind of person and fails if a new route
  is added without a row; in round 6 it also records, per cell, what each request wrote and whether the activity log
  moved. A permission change reaches open tabs through the access-row listener within about a second: edit controls
  go, download buttons go and the screenshot deterrence turns on; nobody is signed out (a staff downgrade still
  revokes sessions, as in 4b).
- **Direct edits.** A Can-edit advisor changes a section of their own programs' students directly. Each change is
  checked on the server exactly like an approved request (same course or an allowed alternative, no clash, never over
  a section's max), saved as its own version with the advisor's name and reason, audited, and revertible by them or by
  Erin. A change to a student who moved since the page loaded is refused with who moved them, naming only people who
  changed that student (and only the programs the viewer shares with them). A change never lands in a run that stopped
  being the head. A revert or Ask's Undo never overwrites a later change to that student's course that is still in
  effect; a change too far back to check (more than 50 versions) is refused, not guessed. 60 edits per person per
  hour; 30 workbook downloads per advisor per hour, and a refused try writes nothing. Read-only advisors keep change
  requests. Round 8: any editor may undo any Ask plan of the head run later (the plan card, "What Ask did" in the Ask
  drawer, Review › Versions, History › Versions). The undo re-checks seats and clashes on the head, puts back only the
  rows still as the plan left them (lock state from the version before the plan), never overwrites a row changed since
  (it is named and left), and is audited `ask_change_undone` with `revertOf` and who did it. Advisors' own-change
  revert is unchanged.
- **Live updates.** One small document per term (`term_live/{termId}`: a counter, the head run and version, a
  counter per program and one for requests) tells open tabs that something changed; the tab then asks the server,
  which applies the usual scope. The rule lets any active user read it (the App owner, an active staff row or an
  advisor whose end date is ahead; an expired or removed advisor can't) and no browser write it. It never carries a
  student id, name or section.
- **Screenshot deterrence (best effort, stated to users).** Only for people without download rights: the student
  area carries a faint watermark with their address, **the IP address the server sees for them (round 6; the
  watermark change is built in this round)** and the
  time (for example `ann@example.edu · 203.0.113.7 · Oct 21, 2026, 7:52 PM ET`; a long IPv6 address on a second line;
  "IP unknown" when the server doesn't know it, never a blank); printing is blanked, and the area blanks while the
  window isn't focused and for 2 seconds after a capture key the browser sees. The IP comes from `/api/me` (full and
  lite, so it follows a network change at the next check; 0 extra reads) and is shown only to the viewer on their own
  screen, so it exposes nothing new. The limits are in "Honest limits" below and on the page itself.
- **What Ask remembers.** Per person, server-side: intent templates ("schedule of a student", "who is in a
  section"), the default term and program, never a question's text or a student id. The person sees it under "What
  Ask remembers" and can clear it (logged; clearing nothing writes nothing); it is deleted in the same commit that
  removes their access, and it is checked against their current scope before use. An advisor's Auto mode proposes changes; each
  applies only on its own Apply click, through the same server check as a direct edit, and can be undone. The staff
  Ask (the header Ask button) turns one request into one plan: every row is expanded and re-checked on the server against
  the head version (seats with a running count, the student's week, scope), drops and over-max rows are red and need
  a confirm, and one Apply writes one batch version (one Undo; round 8: the version records `via: "ask"` and the
  bounded plan, id 16 hex, request 300 characters, at most 50 intents, so any editor can undo it later, row by row).
  The model, when used, answers with intents (by
  program, course or section), never with Andrew IDs, and an intent naming something the term doesn't have is
  skipped with the reason. Asking for
  a file without download rights is refused. Ask answers a student or section of another program exactly like one that
  doesn't exist (no existence oracle). Ask can't reach the ownership, access or settings routes.

## The activity log ("the chain", round 6)

A permanent, hidden, tamper-evident record, separate from the views Erin uses (History, the Access
log). It is written by server code only, never shown to staff (decision D4; round 10: the platform operator's Monitor
shows entries projected without student data, above), and kept forever.

### What is logged

One entry per event:

| Type | When |
|---|---|
| `auth.sign_in` | the first full `/api/me` of a session (one per account and sign-in time): staff, advisors and the owner |
| `auth.sign_in_denied` | the same for an account with no access: individual entries up to 200 a day, then only counted; one per account a day (built in this round) |
| `auth.sessions_revoked` | every sign-out-everywhere (a removal or downgrade, Sign out everywhere, the end of a transfer, a break-glass), with the result |
| `owner.*` | `bootstrapped`, `transfer_initiated`, `transfer_cancelled` (by the owner or the system, with why), `transfer_completed` (`effectiveAt`, `completedAt`, `lagMs`, what triggered it), `transfer_refused_after_effective` (a cancel at or after the effective time), `identity_mismatch`, `break_glass` |
| `access.*` | `added`, `removed`, `role_changed`, `permissions_changed`, `extended`, `updated` (a name only), `expired_seen`: staff and advisor rows, with before and after |
| `workspace.*` | `created`, `member_added`, `member_removed`; `file_filed`, `file_deleted`, `file_failed` (the Files archive); `file_gap_dismissed`, `file_gaps_dismissed` (a filing gap, or all of a term's gaps, dismissed on Files) |
| `schedule.*` | every version kind (`move`, `drop`, `add`, `swap`, `override`, `lock`, `unlock`, `restore`, `undo`, `batch`), `run_created` (with the head change), `finalized`, `unfinalized`, `label`, `choices_set`, `choices_undone`, `advisor_edit`, `advisor_revert`, `ask_applied`, `ask_undone` (with the proposal's citations when the browser sends them); round 8: a `batch` applied from Ask carries the plan's id and request, and `ask_undone` is also the later undo of such a batch (`revertOf`) |
| `request.*` | a change request `created`, `withdrawn`, `decided` |
| `term.*` | `created`, `updated`, `archived`, `soft_deleted`, `acknowledged`, `marked_sent`; `purge_progress` and `purged` for a permanent delete (built in this round) |
| `data.import` | a dataset upload, a mapping saved, the Convert's choice list synced |
| `data.export` | every file the server hands out: `/api/files/{id}`, the zip, the advisor workbook (only a copy the server generated, `POST /api/terms/{t}/runs/{r}/advisor-workbooks`; never a file posted to `/api/files`), and the engine's `export` with a file and `school_bundle` (the engine's entries: built in this round); the access review (security T1.2: `source: "access_review"`, the format and counts only) |
| `data.export_client_reported` | files the browser builds itself (the Grid cheat sheet, CSV copies, Copy IDs): the browser posts the claim before it builds the file (the claim-first order is built in this round), and the server records the claim |
| `email.sent` / `email.failed` | legacy, no longer written: the app sent email before 2026-10-29; old entries still read in words |
| `settings.*` | each Settings › Advisor addresses change (`settings.email_program_recipients`, the name kept so old and new rows read the same) and the model key saved, switched or removed: a fingerprint (`…a1b2`) and on/off only, never the value. The Rooms page's changes: `settings.room_capacity`, `settings.room_removed`, `settings.section_max`, `settings.section_room` and `settings.room_decision` (an accepted or revoked room decision). `settings.smtp_*` are legacy, no longer written (the sending account is gone, 2026-10-29) |
| `ask.prefs_cleared` | "What Ask remembers" cleared |
| `audit.verified` | each **Check now** (security T1.9: its `alert` detail says what it did to the owner's integrity alert: `none`, `opened`, `still_open`, `cleared`) |
| `audit.key_rotated` | the first entry signed with a new key in `AUDIT_HMAC_KEYS` is preceded by one entry naming the old and the new key id (signed with the new key) |
| `operator.*` (round 10) | `pinned` (the platform operator's uid captured at its first sign-in), `signin_alert` (legacy, no longer written: the sign-in alert email ended 2026-10-29), `viewed_term` (a term the operator opened, at most once per term per hour per server instance, after the answer); the operator's other actions carry `role: "operator"` under their own types |
| `monitor.viewed` (round 10) | each Monitor view (`summary`, `events`, `errors`, `platform`): before the events are read (fail closed), best effort for the others |

Not events: views (an advisor's hourly view record, Ask questions, rate counters, the advisor's last sign-in stamp),
requests that change nothing, and a skipped send. Each entry also records the key that signed it, so a rotation shows
in the entries themselves as well as in its `audit.key_rotated` entry.

### Every entry

```
{ v: 1, seq, at (server ISO time, ms), type,
  actor: { email, uid, role, kind: "user" | "script" | "system", owner?: true },
  ip, ipSource: "x-vercel-forwarded-for" | "x-real-ip" | "x-forwarded-for" | "local" | "missing",
  device: { id, idStatus: "valid" | "new" | "bad_signature" | "missing", ua (first 300 chars), browser,
            browserVersion, os, deviceType },
  requestId (x-vercel-id or a random id), route (the request's path), method,
  target: { termId?, runId?, versionId?, workspaceId?, email?, student?, program?, file? },
  details: { small before/after; past 8,000 characters replaced by a size note },
  prevHash, keyId, hash }
```

The App owner's entries carry `role: "superadmin", owner: true`; system work (a lazy completion, a system cancel) has
`kind: "system"`; the break-glass script's entries have `kind: "script"`, the Google principal as `email`, route
`scripts/owner-reset.mjs` and method `SCRIPT`.

### Storage, hash and keys

- `audit_chain/{seq}`, the doc id the zero-padded sequence (`000000000042`), so order needs no index. The head,
  `system/audit_head`, holds `{seq, hash, keyId, day, dayCount, dayActors, deniedToday}`.
- `hash = HMAC-SHA256(key[keyId], prevHash + "\n" + canonicalJSON(entry without hash))`. Canonical JSON: keys sorted
  at every depth, no undefined, numbers as JSON (whole numbers only and well-formed text are enforced in this round).
  The first entry's `prevHash` is 64 zeros. The engine's Python twin (`scheduler/audit_chain.py`, built in this
  round) produces the same bytes; shared test vectors keep the two from drifting.
- Keys: `AUDIT_HMAC_KEYS="k1:<hex>,k2:<hex>"` in Vercel, server-only. The LAST pair signs; every pair verifies, so a
  rotation is appending a pair, never editing one. Someone who can edit Firestore but can't read the Vercel env can't
  produce entries that verify.
- Each entry is appended **inside the same Firestore transaction as the change it records** (1 read of the head, 1
  write per entry and 1 head write), after the change's reads and before its writes, so a change without its entry
  is impossible. Events outside a transaction (a download, a sign-in) get their own transaction before the response
  is sent. A single head document serializes appends app-wide; at this app's scale that is fine (transactions retry).
- Entries are only ever created. No code updates or deletes one (a guard test greps for it), no route reads the chain
  except the integrity check, and the Firestore rules deny every browser, the owner included.

### Flood caps and the Eastern day

Kept on the head (no extra reads), counted per **Eastern** calendar day (America/New_York, the program office's
day; round 6.1 fix 5, it was Pacific in round 6): per person
1,000 entries a day (the App owner 3,000) and 5,000 a day in all. Past a cap that person's (or everyone's) logged
actions are **refused** with 429 "You've reached today's activity limit; it resets at midnight Eastern time.", except the
owner's sign-in, the integrity check and Settings › System (round 9: a co-owner's integrity check and Settings changes
pass the app-wide cap too, never their own 1,000). Denied sign-ins: 200 individual entries a day, then only
counted. Settings › System says "Activity record today (Eastern time, 2026-10-22): …". The database's own daily
quota still resets at midnight **Pacific** (Google's Spark day; the "Daily database limit reached; resets at
midnight Pacific" sentence and the permanent delete's daily share keep saying so), so one quota day spans parts of two
cap days: 3:00 AM to 3:00 AM Eastern. What that means for the budget is under Honest limits.

### Fail closed

If the entry can't be written (the daily quota, contention past the retries, a missing key, a flood cap), the action
fails and nothing is committed: no change, no file. The answer is 503 with the quota sentence or "The
activity log couldn't be written, so nothing was changed." (a busy database, built in this round: "The database was
busy, so nothing was changed. Please try again.", answered since round 8 only after the server has itself run the
transaction again, up to 3 more rounds; Honest limits below), or the 429 above. Without `AUDIT_HMAC_KEYS` every logged action is refused and Settings
› System says why; the owner's own sign-in still works so they can see it. One exception, by necessity:
`auth.sessions_revoked` is best effort (the removal that caused it was already logged in its own transaction).

### Retention and size

Kept forever: there is no deletion code path, and a term's permanent delete never touches the chain (it adds its own
entries). At about 1.2 KB per entry, the measured realistic day (about 190 entries) is about 85 MB a year, and a bad
day every day (about 700 entries) about 310 MB a year, against Spark's 1 GiB in all. Settings › System shows the
estimated size (entries × 1.2 KB) and warns at 600 MB. If CMU policy ever requires a limit, that is an out-of-app
procedure after a verified export, not app code.

### Checking it

- **In the app (owner, status only):** Settings › System › **Check now** walks at most 2,000 entries per press,
  recomputes every HMAC, and checks the sequence, the links and the head. It answers "Audit integrity: verified
  through #12,345 (Oct 21, 8:40 PM ET)" or plain sentences per problem ("Entry #1,204 was changed after it was
  written."), never entry contents; it writes `audit.verified`. It runs only when pressed.
  - **The checkpoint is signed** (`system/audit_verify`; round 6.1 fix 2). The doc holds `seq`, `hash`, `at`, `by`,
    `lastFullAt` (when a walk from the first entry last reached the head clean) and `full` (such a walk in progress:
    the entry it has reached), plus `keyId` and `sig` = HMAC-SHA256 with the same key material as the entries over
    the canonical JSON of every other field. A press resumes after the checkpoint only when the signature checks.
    A checkpoint with no signature, a wrong one, or one under a key id the server doesn't have is ignored: the walk
    starts from the first entry, the owner sees one plain sentence saying so ("The saved checkpoint wasn't signed
    by this server…"), and a clean walk then replaces it with a signed one, so a checkpoint someone moved in the
    database can't hide an edited entry behind it. Someone who can edit the database but can't read the Vercel env
    cannot write a checkpoint that verifies. The read-only export reports the same thing as `checkpoint_unsigned`.
  - **The whole log is re-checked from the first entry every 7 days** (server clock; also whenever there is no
    signed checkpoint). A press starts at #1 when the last such walk is 7 days old, and later presses continue
    where it stopped (the progress marker is in the signed doc) until it reaches the head clean, which sets
    `lastFullAt` to the time that walk STARTED (a signed doc with a walk in progress can be put back into the
    database without the key, and the walk then continues past entries it never re-read; dated from its start, the
    next walk from #1 is due 7 days after that start whatever was replayed). A checkpoint deleted from the database
    is reported once, when the walk from #1 passes an earlier check that had written one ("The saved checkpoint is
    missing: …"); a log whose earlier checks were all cut away with the tail says nothing (the export's `--compare`
    is the detector for that). The resting line "verified through #N" keeps the earlier signed checkpoint until the re-check
    passes it. Settings › System shows "Whole record re-checked from the first entry: <date>" and, during one,
    "through #N of #M so far; press Check now to continue it". The budget holds because a press never reads more
    than 2,000 entries + 2 (the head and the checkpoint doc; measured 2,005 with the two auth reads and the entry's
    head read; 2,006 with the owner's alert record below, at most 2,007 on a press that can change that alert, which
    reads the alert again inside its transaction). The app sends no email about the alert (owner decision,
    2026-10-29): the banner on every page and Settings › System are where the owner sees it. A full walk of the
    measured realistic year (about 70,000 entries) is about 35 presses.
  - **A problem pins the walk.** Over a walk with a problem nothing is stored, so the next press starts where that
    one did and reports the same entry again until it is put right or the project owner has looked (the export
    script); there is no "acknowledge" button, which would be a way to hide a tamper. While the owner's integrity
    alert (below) is open this holds even when a walk from the first entry falls due: after a problem found resuming
    from the checkpoint, the next press resumes there again instead of starting at #1, so no press answers "verified"
    for the entries before the one that failed while it is still wrong (security T1.9).
  - **The owner is alerted (security T1.9, SOC 2-style CC7.2/7.3).** A press that finds any problem (in the entries,
    the head or the saved checkpoint) opens the owner's integrity alert, `system/audit_alert` (server-only: the rules
    deny every browser, and only the owner-only `GET /api/owner/audit/alert` reads it, so nobody else learns of it).
    While it is open, every page shows the App owner a banner: "The activity record failed its integrity check on
    <date>. Open Settings › System." It stays until a LATER press passes with a walk of the whole record that began at
    or after the latest failure. While it is open, the walk stays pinned to the problem (above); once a press passes
    where it was found (the cause dealt with), the next presses walk from the first entry whenever the last whole walk
    began before that failure (a walk in progress still continues where its marker says), and the one that reaches
    the head clean clears it: the owner's own presses clear it, nothing else does. The app sends no email about it (owner decision, 2026-10-29): the banner and
    Settings › System are where the owner sees it, and the alert commits with the press's own `audit.verified` entry. The
    weekly walk from the first entry is part of Check now (there is no scheduled job), so this one path covers both.
    Honest limit: someone who can edit the database can delete the alert doc to hide the banner until the next press,
    which finds the same problem and opens it again; the chain and the export script stay the evidence.
  - **After the deploy of round 6.1:** the checkpoint the round 6 code wrote is unsigned, so the first **Check now**
    walks from the first entry (several presses on a big log) and writes the first signed checkpoint.
- **Outside the app (Parth):** `scripts/audit-export.mjs` exports the whole chain to a local JSONL file and verifies
  it from the first entry with the key supplied in the shell at run time; it also checks the in-app checkpoint (its
  signature, and that the entry it names is still there unchanged) and,
  with `--compare`, an earlier export; `--since <earlier export>` exports and verifies only the newer entries (each
  entry read is one read from the app's daily quota, so a full export of a large log is an occasional job). It
  performs no writes (a test proves zero writes). See [HANDOFF.md](HANDOFF.md#reading-the-activity-log-parth-only).

### The in-app logs stay as views

History (`terms/{t}/audit`, `audit_client`, `audit_advisor`) and the Access page's `access_log` keep
working for Undo, Restore and "who changed what". They are views, not evidence: they hold no IP or device and say
nothing about the chain. For any dispute, the chain is the record (R6-6).

## Requests: IP, browser, device, origin (round 6)

- **IP:** the first valid address in `x-vercel-forwarded-for`, else `x-real-ip`, else `x-forwarded-for` (strict
  IPv4/IPv6 syntax). Vercel overwrites `x-forwarded-for` with the client's public address, so a client can't forge
  it there. Under the emulators (and in tests) the address is `"local"` and client-sent headers are ignored. On
  Vercel a missing header gives `ip: null`, `ipSource: "missing"` and one log line without personal data.
- **Browser:** the raw user agent (first 300 characters) and a small in-repo parse (browser and major version, OS,
  device type). Recorded as claimed, never used for a decision.
- **Device id:** an HttpOnly, Secure, SameSite=Strict cookie `hz_dev = <random 128 bits>.<HMAC(DEVICE_KEY, random)>`,
  400 days, set by `/api/me` when missing or invalid; a bad signature is recorded as `bad_signature` and a new id is
  issued. Never used for sign-in.
- **No cookie auth, and an Origin check:** sign-in travels as a Bearer header set by the page's script, never as a
  cookie, so a forged cross-site request can't authenticate. As defence in depth, every non-GET request with a foreign
  `Origin` is refused (403 "This request came from another site."); the emulators allow the loopback hosts.

## Honest limits

### The chain detects tampering; it does not prevent it

- **Anyone with Owner or Editor on the Firebase/Google Cloud project, or the service-account key, can change or
  delete any document**, the chain included, from the console or the Admin SDK. The Firestore rules don't apply to
  them. The chain makes such a change **detectable**, not impossible:
  - editing or deleting an entry breaks its HMAC, the next entry's link or the sequence, and **Check now** names the
    entry number;
  - rewriting the whole tail consistently needs the HMAC key, which lives in Vercel, not in Firebase.
- **What it can't catch:** someone holding Firestore access **and** the HMAC key can rewrite the whole chain so it
  verifies, and can write a checkpoint that verifies (the signed checkpoint, round 6.1 fix 2, stops someone with
  the database but not the key; it can't stop someone with both). Deleting the newest entries together with the
  head is detectable only against an earlier checkpoint (the
  in-app check's `system/audit_verify`) or an earlier export (`--compare`). There is no copy outside Firebase (no seal
  sent anywhere, decision D5): an accepted trade-off.
- **Between two from-the-start walks the in-app check doesn't look back.** A **Check now** resumes after the last
  signed checkpoint, so an entry edited at or behind it is found by the next walk from the first entry: at the
  latest 7 days after the previous one STARTED (round 6.1 fix 2), or at once by a full export (which walks from #1).
  Until then the resting line can say "verified through #N" over an entry behind #N that was changed since it was
  checked. A signed checkpoint put back from an earlier copy (no key needed) is accepted; what it can hide is bounded
  by the same 7 days. Deleting the checkpoint doc makes the next check walk from #1 and say so if an earlier check is
  still in the log; deleting it together with the newest entries and the head (a shorter log that is whole) is the
  round 6 limit: only an earlier export shows it.
- **Parth holds the Firebase project** ([HANDOFF.md](HANDOFF.md)), so the realistic insider is the project owner.
  The chain records what goes through the app and the break-glass script; it can't record what the project owner does
  directly in the console.

### What would need a paid plan (Blaze), for Erin's IT; not built

- Streaming each entry to a Cloud Storage bucket with a locked retention policy (Bucket Lock, write-once): a copy
  nobody, the project owner included, can delete before the retention ends.
- A BigQuery export of the chain (or of Firestore), outside the database the app writes.
- Firestore point-in-time recovery and scheduled backups. Until then the no-cost copy outside Firestore is the
  encrypted, read-only logical backup the project owner runs weekly (security T1.7, [BACKUP.md](BACKUP.md)); it has no
  restore yet (T3.2).

### Cloud Audit Logs "Data Access" for Firestore (checked 2026-10-23, from Google's documentation)

What the documentation says:

- Firestore writes through its API (`Commit`, `BatchWrite`, `CreateDocument`, `UpdateDocument`, `DeleteDocument`,
  `Write`) are **DATA_WRITE** and reads (`GetDocument`, `BatchGetDocuments`, `RunQuery`, `Listen`, …) **DATA_READ**:
  both produce **Data Access** audit logs, with the principal who made the call. Individual writes from imports, bulk
  deletes and TTL are not audit logged. ([Firestore audit logging][fs-audit])
- Data Access audit logs are **disabled by default**; they are turned on per service under IAM & Admin › Audit Logs
  (Permission types: Data Read / Data Write). "Enabling Data Access logs might result in your Google Cloud project
  being charged for the additional logs usage." Viewing them needs the Private Logs Viewer role (Editor isn't
  enough). ([Configure Data Access audit logs][configure])
- They are stored in the project's `_Default` log bucket: **30 days by default**, configurable from 1 to 3,650 days
  for a project. Admin Activity audit logs (IAM and configuration changes, a change to the audit-log setting itself
  included) are always on, in `_Required`, kept 400 days and not configurable. ([Audit logs overview][audit];
  [Logs retention periods][retention])
- Firebase: "Paid Google Cloud products and features" are "not available for projects on the Spark pricing plan",
  and linking a billing account upgrades the project to Blaze. ([Firebase pricing plans][plans])

What we could not establish: none of these pages says whether Data Access logging can be switched on for a Spark
project that has no billing account. This round did not touch the real project, so it is **not verified**. Parth can
check in a minute: Google Cloud console › IAM & Admin › Audit Logs › the Firestore / Cloud Datastore API row › Data
Write. If it saves without asking for billing, console and Admin SDK writes would be recorded by principal for 30 days
by default. Note what that adds: it lives in Parth's own project, so it is evidence against an outsider with a key,
not against the project owner (who could turn it off; that change would itself be in the 400-day Admin Activity log).

[fs-audit]: https://docs.cloud.google.com/firestore/native/docs/audit-logging
[configure]: https://docs.cloud.google.com/logging/docs/audit/configure-data-access
[audit]: https://docs.cloud.google.com/logging/docs/audit
[retention]: https://docs.cloud.google.com/logging/quotas
[plans]: https://firebase.google.com/docs/projects/billing/firebase-pricing-plans

### Other limits

- **The device id is stable per browser, not proof.** A copied cookie copies; clearing cookies makes a new id. It is
  recorded, never used for a decision.
- **The IP watermark is traceability, not prevention.** OS screenshots, phone cameras, screen recorders and the
  browser's own devtools (which can also edit the watermark away) defeat the deterrence. DRM (EME/Widevine) protects
  encrypted media streams only, not a web page's content, and Android `FLAG_SECURE` and its iOS equivalents are
  native-app window flags a web page can't set: neither applies here. The IP is what Vercel sees: behind a VPN or a
  campus proxy many people share one address. The real trail is the chain's `data.export` and sign-in entries, with
  the IP and device recorded on the server.
- **The Firestore token-expiry window.** Firestore's rules accept a revoked but unexpired ID token until it expires
  (at most an hour). After a completed transfer (or a removal) such a token can still `get` only what the rules allow
  for that uid: after a transfer, nothing (no owner record, no access row, no `term_live`). The server refuses it at
  once (`checkRevoked`).
- **Browser-built exports and print.** For a file the browser builds, the server records the browser's claim, which
  it must post before building the file; a browser with devtools could build it without posting. Printing can't be
  observed reliably, so it isn't logged.
- **Files handed out can't be recalled**: a downloaded workbook, or a message pasted into someone's own mail client,
  is outside the app.
- **"Server time" is the app server's clock** (the Vercel function's, NTP-disciplined), not Firestore's; a few
  hundred milliseconds between two instances are possible, which is why the 48-hour mark is compared with ≥ and the
  browser timers fire a second late.
- **A pending transfer is remembered per server instance.** An instance that never read the owner record lets its
  staff requests pass without completing a due transfer; the owner's own requests, every sign-in and every outsider
  read it, and the old owner can never act after the 48-hour mark on any instance.
- **Check now resumes after its signed checkpoint.** An edit to an entry at or behind `system/audit_verify` is
  invisible to the presses that resume after it, until the next walk from the first entry (at the latest 7 days
  after the last one, or any time with `scripts/audit-export.mjs`). A with-key rewrite after the checkpoint, or a
  cut of the newest entries with the head moved back that doesn't reach behind it, stays invisible to every in-app
  walk; a with-key checkpoint moved past an edited entry is accepted (whoever holds the key and the database can
  rewrite the record). Without the key the checkpoint can't be moved: its signature breaks and the next press
  starts from the first entry.
- **The quota day is Pacific, the cap day Eastern** (round 6.1 fix 5). Google's Spark quota resets at midnight
  Pacific, 3:00 AM Eastern, so one quota day spans the last 21 hours of one cap day and the first 3 of the next. The
  caps therefore bound the chain's writes per quota day at 2 × 5,000 entries (20,000 writes: every write Spark
  allows in a day) only if someone floods the app on both sides of midnight Eastern; the measured realistic day (about
  190 entries) and bad day (about 700) are far from it, and the refusals past the cap cost reads only.
- **An open `term_live` listener of someone who lost access stays attached,** silent and with no new data, until the
  next counter change ends it with permission-denied. The owner-record and access-row listeners are what lock the
  tab (within milliseconds on the emulator).
- **One head document serializes every logged change.** Colliding appends wait the Admin SDK's contention backoff
  (five at once: about 3 s at the median on the emulator; one at a time: about 9 ms); past the retries the action is
  refused with "The database was busy, so nothing was changed." Round 8 adds one wrapper on `Firestore.runTransaction`
  (`installContentionRetry` in `src/lib/firebaseAdmin.ts`, next to `installQuotaFailFast`, installed once on first
  use): a transaction Firestore still answers ABORTED after the SDK's own five attempts is run again up to 3 more
  rounds, after 80·2^i + random(0..120) ms; each round is a fresh transaction that re-reads, a failed round commits
  nothing, and nothing is logged per round (the final failure is logged once, as type and frames, as before). The
  quota fail-fast and the chain's refusals are untouched; the in-memory test store gets the same wrapper, so route
  tests end as production does. The browser also sends its own filings and claims one at a time per tab (`api.ts`
  `queued`), and the run outputs' engine exports are produced one at a time too. Settings › System shows the retries served and how many
  still answered busy, as counts only.
- **The daily quota and the commit.** A quota error from a read inside a logged action answers the plain 503 at once
  (each transaction attempt turns it into an error the SDK doesn't retry). If the daily *write* quota runs out first,
  the Commit call itself is retried by the Google client library before the app sees the error, so that request may
  run into the function timeout instead. On this app reads run out long before writes (the bad day: about 27k reads
  and 3k writes).
- **Settings › System's "at the daily cap" count** counts anyone at 1,000 entries, the owner included, whose cap is
  3,000 (the head doesn't record who is the owner).
- **"Cross-Origin-Opener-Policy policy would block the window.closed call" in the console at sign-in** (round 9, QA S6:
  two lines per Google popup on the preview). Checked against the popup flow in the code: nothing changes. The page in
  the popup is Google's, and it sends an opener policy of its own; while it is open, the browser checks each read of
  `popup.closed` from the sign-in page (Firebase's own poll, and the 250 ms watch in `src/lib/signin.ts` that stops
  waiting as soon as the window is closed) against that policy and logs a line when it would refuse one. "Would block"
  is a report: the read still answers and sign-in completes (QA: Pass). The app's own header,
  `Cross-Origin-Opener-Policy: same-origin-allow-popups` (`next.config.ts`, pinned in `csp.test.mjs`), is the value a
  popup sign-in needs: `same-origin` would cut the sign-in page off from its popup (the handle reads as closed at once,
  so sign-in stops with "The sign-in window closed before Google finished"), and `unsafe-none` would let a page on
  another site that opens the app keep a handle on it, without removing these lines, which come from Google's header,
  not ours. Treat them as noise.

## Data modes (set when a term is created; never changes)

| Mode | What it is | Rule |
|---|---|---|
| synthetic | generated by `scheduler/synth.py` (the seed and tests); no real people | labelled and stamped SYNTHETIC DEMO DATA; every file name starts with `DEMO_` (round 8: downloads, filed copies and zips alike); a new dataset is refused (403) unless every ID matches `^x[0-9a-f]{8}$` (9 characters: no real Andrew ID) |
| anonymized | real students with Andrew IDs replaced in the browser by `s` + 7 hex (HMAC-SHA256 with a per-term secret of at least 16 characters the team holds; typed in and kept in this tab's sessionStorage, cleared on sign-out, account change and tab close (`bindSession` → `clearTermSecrets`); a secret, and the browser-side pseudonym → Andrew ID map (`heinz.originalIds.v1.*`, Review and Results), that an older version left in localStorage, shared by every account in the browser, follow one policy (round 2 H, 2026-10-31, `legacy-copies.ts`, the conservative default, office to confirm): an account sees a shared copy only for a term in its own term list; a secret is used in the tab only when it matches the term's server verifier, and of a map only the entries that secret hashes to, and only then does that account take the term's shared copies into its own record (`heinz.legacyCopies.v1.<uid>`), so another account in the browser, an account switch included, never sees them; the record of a term goes once the person confirms on Export that they saved the secret, or at once when the tab already held the verified secret; what cannot be verified is listed on Export to copy or discard and never used. The sign-out and account-change sweep clears sessionStorage only, and new secrets are written to the tab only. **Residual:** until confirmed or discarded, an older version's copies stay on the device in plaintext (scoped to one account by the app, readable by anyone who can read that browser profile's localStorage), because a machine-generated secret nobody wrote down may have no other copy; a short secret could be brute-forced back to IDs) | the server refuses any ID that doesn't match `^s[0-9a-f]{7}$`. **Still student data:** the team can re-identify with the secret, so retention rules apply |
| real | real Andrew IDs | allowed (the old `REAL_DATA_APPROVED` flag is gone: `realDataApproved()` answers true); no mark on screen or in files: this is the normal case |
| test | a rehearsal with copies of school files (any ID shape, so it may hold real IDs) | every page shows TEST DATA, every file is stamped TEST DATA and every file name starts with `TEST_` (round 8: downloads, filed copies and zips alike, added once); a Test term's message to paste has no recipient filled in, its subject starts with [TEST DATA] and its first line says it is a TEST term; otherwise handled exactly like real data (same access rules, same retention) |

The pages mark only what isn't real student data (TEST DATA, DEMO DATA); the stamp and the file-name prefix for real
and anonymized data are empty (round 8: `DATA_MODE_STAMP.real` is `""`), so nothing a reader could take for a label is
printed on the real class's files. Exports are stamped DRAFT until the run is marked final, and PRACTICE for a run
without exemptions (which can never be final). The stamps are built by the engine from the run details the browser
sends, so they guard against honest mistakes, not against an approved user: anyone with a role can already read the
same rows unstamped. Offline, `python -m scheduler anonymize` produces the same pseudonyms as the browser.

## What is stored

| Data | Stored? |
|---|---|
| Andrew ID (or pseudonym), program, exemptions | yes, in the term's datasets and versions (gzip blobs) |
| Sections, assignments, settings, summaries | yes |
| Gender | a gender column in an upload is never taken into a dataset and never exported; rejected on every API body. A filed original workbook keeps its own columns (next row). |
| Names (Last and First, or one Name column) | **yes.** Kept in the term's datasets as uploaded (`students[].name`: the Students page, Review, the exports and Ask's answers show them) and in the filed originals under Files (the school workbooks exactly as uploaded, the Master sheet included). Staff only; a download needs the download permission and is logged; deletable under Files. Never in the repo, the in-app logs or a URL. Round 8: the **filed copy** of the school-format master export (Export › School master workbook) is rebuilt in the browser before it is sent. It is a new workbook with one tab, Students, and cell values only: the header row, the Andrew ID column (hashed with the term secret when the term pseudonymises and this browser holds the secret), the program track column and the course columns. Every other column is empty below its header (Last, First, Name, and any other column such as an email, a preferred name or a note). It has no other tab (so no exemption tabs), no document properties (no author or last modified by), no comments, formulas or styles. The workbook staff choose is never uploaded; the direct download is that workbook with the run's cells. |
| Emails, phone numbers, addresses, birth dates, citizenship, SSN, student numbers | never taken into a dataset: recognized PII columns are dropped in the browser before upload and again by the engine. Excel uploads are rebuilt with only the selected sheet's cell values and safe date/time formats: unused/hidden sheets, properties, comments, links, macros and formula text are omitted. Legacy .xls is refused by the browser; save as .xlsx or .csv first. Students and exemptions lose personal-looking headers; other inputs use exact PII column names so section titles remain valid. The ID column may be an email alias, and mapped required fields are retained. Arbitrary free text in retained scheduling fields still requires input review. Only the checked dataset is stored. **The filed original workbooks are kept exactly as uploaded**, so a school workbook that carries such a column keeps it under Files until it is deleted there. |
| Staff and advisor addresses, the App owner's address, uid and Google id | yes: `access/*`, `system/owner`, the logs |
| IP address, browser and device id of each logged action (round 6) | yes, in the activity log only (never in the in-app logs, never shown in the app) |
| The Ask request as typed, and its plan (round 8) | yes: on the version an Ask Apply wrote (`via: "ask"`, `plan {id (16 hex), request (300 characters), intents (at most 50)}`) and, as id and request only, on its chain entry; the undo names the version it undid (`revertOf`). Stored only when a plan is applied, as the version's reason already was |
| The program-code picks confirmed on Upload (round 8) | yes: `inputs.students.programMap` on the dataset, codes and program names only |
| The model key (round 6) | yes, encrypted (AES-256-GCM with `SETTINGS_KEY`) in `app_settings/secrets`; only a fingerprint is ever shown or logged. A sending account sealed there before 2026-10-29 is ignored (revoke its app password) |

## Email

The app sends no email (owner decision, 2026-10-29). nodemailer, the Gmail sending account and Send test, the
program-file sends, the advisor invite send, the change-request and build notes, the ownership-transfer notices, the
operator sign-in alert and the integrity-alert email are gone; `SMTP_URL`, `RESEND_API_KEY`, `EMAIL_FROM`,
`EMAIL_REPLY_TO` and `APP_URL` are not read. What stays is text: Export › **Program files to send** gives a zip of the
per-program workbooks plus `message_to_paste.txt` (recipients, subject and message per program; the advisor / director
addresses come from the term, Settings › Advisor addresses or the uploaded files, editable), **Copy recipients** and an
**Open in my email** link per program for the staff member's own mail client; **Mark as sent** records that it went.
On a Test term no recipient is pre-filled (round 8): the subject starts with [TEST DATA], the first line says it is a
TEST term, and the zip and the workbooks start with `TEST_`. The Advisors tab's **Copy invite text** gives the sign-in
link, programs, terms and end date to paste. Students are never emailed. Legacy data: `email_log` rows and `email.*` /
`settings.smtp_*` chain entries from before 2026-10-29 are kept, backed up on request and still read in words; nothing
writes them.

## Safeguards

- **Firestore rules deny all but three reads.** A signed-in browser with a verified email may `get` exactly: its own
  `access/{lower-cased address}` row (round 4b, the real-time lock); `term_live/{t}` while it is active (round 5:
  the App owner, or an active row); and `system/owner` when its uid is the owner's (round 6; the added address check
  is built in this round). No list or query, no writes, and every other path is denied, `audit_chain/*`,
  `system/owner_transfer`, `system/bootstrap`, `system/audit_head`, `system/audit_verify` and `app_settings/*`
  included, for everyone, the owner too. `npm run test:rules` proves them against the Firestore emulator (CI runs
  it). GitHub Actions deploys them from `main` after those tests pass (`.github/workflows/firebase-rules.yml`); the
  CLI still works. The server has no rules-deploy permission and no code that could deploy them (a guard test). The Next.js route handlers write Firestore through the Admin SDK after the
  role check; the engine's only write is its activity log entry (built in this round).
- **Bounded timetable and CSV input.** Both servers reject meeting times outside a single day, reversed intervals,
  and non-integer minutes. The timetable also bounds old stored ranges to 0–24 hours before allocating ticks and
  omits invalid blocks. CSV parsing bounds complete logical records (including quoted multiline headers) to 200
  columns and 50,000 data rows before constructing a table; header normalization uses a set rather than repeated
  list searches.
- **Offline anonymization fails closed.** The selected ID column must match exactly one normalized header, or the
  command fails before writing or overwriting its output. For `student_id` files, pass `--id-column student_id`.
  Personal headers are removed with `is_pii`; the transformed ID column is kept. Offline Assignments CSV downloads
  use the same formula-neutralizing exporter as the hosted engine.
- **No PII in logs.** Next and the engine log an error reference, the exception type and stack frames, never the
  message. Engine messages (which may quote an Andrew ID) go back only in 4xx response bodies to the signed-in user.
  The error log (round 10, `error_log/`, read on the Monitor) keeps a kind of error, its route as a pattern (ids become
  `[id]`, no query), the status, the error's name, a scrubbed message (no quoted text, no address, no token with a
  digit, 120 characters at most), the top frame, a count, times and the roles that met it: never a request body, a
  query string, an address or student data. The Monitor's Vercel panel counts runtime log lines and keeps their level,
  status and route pattern, never a line's message. The owner's failure log (2026-11-09, `failure_log/`, read on
  Records › Logs by the App owner, co-owners and the platform operator only) keeps the same scrubbed message and route
  pattern plus who met it: a staff user's address and role; for an advisor the role and the domain only (only staff
  addresses are kept); for someone without access only the domain of the address (they may be a student or a
  stranger) and no term or workspace; for the platform operator only the role; for a database entry nobody; the term
  and workspace ids; a short
  code; never a request body, a query string, a token, a key, a file name or a student's details. Deny-all rules; 90
  days, kept by the app's own prune (no Firestore TTL policy: 2026-11-10), and reads show the last 90 days only.
- **Convert echoes no cell of a wrong file (round 8).** Each slot's parser recognises its workbook by headers or tabs;
  a wrong workbook, a hidden-only or non-`.xlsx` file is one error naming the slot and the tab names only. Hidden tabs
  are never read. Names stay inside the students table. Every file refusal, the engine's and the browser's, names the
  uploaded file and never its contents, and an old `.xls` or password-protected workbook (the OLE signature) is
  refused before anything is parsed, on both sides.
- **Nothing new leaves the browser on Upload (round 8).** A CSV is decoded as strict UTF-8, then as Windows-1252 with
  a note (no replacement marks in names); the import report records which tab was read and which encoding was
  assumed; the confirmed program-code picks travel as codes and program names only.
- **Rows left out are named by Andrew ID (round 8.1).** A Master sheet row left out for having no program is named
  by its Andrew ID in the convert's warning ("master sheet row 7: test0004 has no program / track; row left out"), and
  that line is kept in the saved dataset's import report, so the report may now hold the Andrew IDs of such rows. It
  is the same data as the uploaded Master sheet, with the same audience as the dataset (staff of the term); no name
  is added, and a Test term's placeholder ID is never named.
- **The filed Master sheet is fetched only on a click (round 8.1).** Export's **Use the Master sheet filed at
  Upload** reads only which filed document it is when the page opens (the run's dataset record). The workbook itself
  is fetched with `GET /api/files/{id}` when the button is pressed, never before; like any Files download it needs
  the download permission and each fetch writes a `data.export` chain entry. The workbook stays in the browser: the
  school master is built there, and its filed copy is the usual Students-tab-only rebuild.
- **Filed names carry the data mode (round 8).** Filed copies, zips and downloads from a test or
  demo term start with `TEST_` / `DEMO_`, added once, so a rehearsal file is never mistaken for real data. The browser
  posts to `POST /api/files` one at a time (a serial queue) and the run outputs' engine exports are produced one at a time too.
- **No Andrew IDs or emails in URLs.** A selected student lives in the URL hash (`/review#abc12`) or page state,
  never in a path or query string; access changes send the address in a JSON body. Audit filtering happens in the
  browser. No signed or unauthenticated file URLs exist (a guard test): every file needs a valid sign-in and the
  current permission.
- **Secrets stay on the server.** The service-account key and the other keys live in Vercel's encrypted settings;
  the two secrets entered in the app are encrypted with `SETTINGS_KEY` and are write-only (only a fingerprint comes
  back). Nothing secret is in a `NEXT_PUBLIC_` variable. `.gitignore` blocks key files, `.env*.local`, `data/`,
  `output/`, spreadsheets and every CSV except the blank templates. The repo holds no student data, real or synthetic.
- **No composite indexes.** Every query is one single-field `orderBy` on one subcollection (the chain uses its
  document ids); `firestore.indexes.json` stays empty. A new filter + order query must add its index there and deploy
  it before merging.
- **Security headers** on every page (`next.config.ts`): no framing, nosniff, strict referrer, HSTS, no camera,
  microphone or location.
- **Content-Security-Policy, report-only (security T1.1).** Every page also sends
  `Content-Security-Policy-Report-Only` (built in `src/lib/csp.ts`, which says host by host why each is there): the
  app's own origin for everything, plus Google's iframe loader (`apis.google.com`, which Firebase sign-in loads), the
  Firebase Auth and token services, Firestore (the three listeners the rules allow) and the auth domain's hidden
  helper iframe; `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'` and `form-action 'self'`. Under
  `next dev` scripts may also use `'unsafe-eval'` (React's error overlay), and with `NEXT_PUBLIC_FIREBASE_EMULATORS=1`
  the two loopback emulators are allowed; neither is ever in a deployed build. **Report-only means it blocks
  nothing**: the browser prints a `[Report Only] Refused to …` line in the console for each load the policy would have
  refused. To read them, open DevTools › Console on a preview (or locally) and filter for `Report Only`; on the local
  stack, `node scripts/verify/csp_report.mjs` signs in through the emulator, opens the sign-in page and every staff
  page, and prints the violations grouped by directive and host (it changes nothing; it runs on 127.0.0.1 only). On a
  Vercel preview, lines naming `vercel.live` come from Vercel's own toolbar, not the app. There is no reporting
  endpoint: the console is the report. Scripts and styles still allow `'unsafe-inline'` (Next's inline bootstrap
  scripts and React's style attributes); per-request nonces replace it in a later task. **Enforcing the policy is
  T3.1** (the same value under the enforcing header name): only once the reports are clean, and only with the App
  owner's approval, because a wrong policy can break sign-in. A guard test fails if anything sends the enforcing
  header before then. One thing to check on a preview before `NEXT_PUBLIC_FIREBASE_SAME_ORIGIN_AUTH` is ever turned
  on: the proxied `/__/auth/*` pages match the same `/:path*` rule, so they may get these headers too, and
  `X-Frame-Options: DENY` would then stop the same-origin helper iframe.
- **Rate limits.** At the edge, a Vercel Firewall rate-limit rule on `/api/*` (DEPLOYMENT.md): any Google account can
  get a token, and each of its requests costs at most a couple of reads every 3 s per instance when the account has
  no role. Inside the app: the chain's daily caps (above), the per-person hourly limits on edits, requests, questions,
  downloads and sends, deduplicated browser-recorded events, and edits that change nothing record nothing.

## Version history and audit log

Nothing is overwritten. Every move, drop, lock, unlock, undo or restore creates a new **version** of the run;
every engine run and whole-run restore creates a new **run** (terms from before the re-import step was removed may
also hold re-import and past-year baseline runs). Older versions and runs stay readable and
restorable.

`terms/{t}/audit` (server-recorded) and `terms/{t}/audit_client` (recorded by the browser) are append-only. The
server stamps who and when on every event; events never carry gender. The two are kept apart so that no
number of browser-recorded events can push a server-recorded one out of the log; the History page says so when a
term has more events than it loads (10,000 server, 2,000 browser). These are History's view; the activity log above
is the evidence.

| Action | Records |
|---|---|
| `term_created`, `term_archived`, `term_deleted` | term name, data mode, copied-from term |
| `dataset_uploaded`, `mapping_saved` | file names, row counts, mapping name, dropped columns (only when something changed) |
| `run_created` | kind, run number, programs, practice, timing, acknowledged warnings, source, the server's diff counts against the source, and the rooms the build left past their seats because the office's own placements fill them (`overRoomKept`, each "<room label> <students>/<seats>", worked out by the server at the commit; never a confirm) |
| `move`, `drop`, `lock`, `unlock` | student, course, from → to, reason, diff and lock counts. **Checked by the server:** an edit may change only the student and course it names (lock/unlock are built by the server), and from/to and the counts come from the saved versions, not from the browser |
| `undo`, `restore` | which version (or run) was copied, diff and lock counts |
| `ask_change_applied`, `ask_change_undone` (round 8) | an Ask plan applied (`via: "ask"`; the plan's id, request and intents on the version) and an Ask change undone later (which version, `revertOf`; the rows that went back, by whom). Rows changed since are not touched |
| `run_finalized`, `run_labelled` | run number and version, and the rooms accepted past their seats at Mark final with their numbers (`overRoomConfirmed`, checked by the server against the seats saved then); label (only when it changes) |
| `export`, `copy_ids`, `acknowledge`, `mark_sent` | file, section, checklist item (the checks before marking final), program. **Recorded by the browser:** the server checks the run and version exist and that the section or program is real, keeps one event per person, version and value, but cannot prove the download or e-mail happened |

Schedules are checked on the server too: Next refuses a run or edit with a time conflict, and **Mark final** refuses
(409) a version with a time conflict or a required course that is neither placed nor listed as unplaced, the same
gate the Export page shows. Summary counts Next can work out (students, assignments, conflicts, unplaced, sections
over capacity) are recomputed on the server; the optimizer's quality figures are stored as the engine reported them.

## Retention and deletion

- **Nothing is deleted automatically.** No TTLs, no clean-up jobs.
- **A stored past year** is a final term like any other: its schedule is in its runs and versions, its documents are
  under Files and History › Documents. A permanent delete of the term keeps the filed documents; delete them under
  Files when they should go too.
- **Soft delete** (admin, History → Delete, typing the term's name): the term disappears from every page and route,
  but its data stays in Firestore. Super admins still see it under History → **Deleted terms** (who deleted it,
  when, and its audit log as CSV).
- **Restore** (round 9; super admins, History → Deleted terms → Restore): the delete keeps the status the term had
  (`previousStatus`), and `POST /api/terms/{t}/restore` puts it back to that status (archived, read-only, for a term
  deleted before round 9), clears `deletedBy`/`deletedAt`, stamps `restoredBy`/`restoredAt`, and writes `term.restored`
  in the chain and a `term_restored` row in the term's audit log in the same transaction. Its filed copies go back to
  the folder they were in (`programBefore`, kept when they were moved to Deleted terms; All programs when none was
  kept). A live term with the same name refuses it (409), and a purged term is gone.
- **Permanent delete** (the App owner or, round 9, a co-owner, History › Deleted terms › Delete permanently, a fresh Google sign-in and the
  term's name typed exactly; built in this round): deletes the term with its datasets, runs, versions, audit events,
  change requests and choices in chunks of at most 400 records per call (resumable, at most 4,000 a day per term to
  stay inside the daily write quota), each chunk with its chain entry; the last call deletes the term document,
  writes `purges/{termId}` (term name, who soft-deleted it and when, who purged it and when, document count) and
  `term.purged`. The workspace's filed workbooks (Files), the legacy email log and the activity log stay. The developer
  script `scripts/purge-term.mjs` still exists; it writes no chain entry.
- **The activity log is never deleted** (above).
- **Backups** (security T1.7, [BACKUP.md](BACKUP.md)): encrypted files on the project owner's encrypted disk, 4 to 8
  weekly copies, the oldest deleted as a new one is kept. A term deleted for good stays in the copies written before
  the delete until they age out.
- Offline: delete the `data/` folder and any downloaded exports. The Firebase project stays with Parth after the
  handoff ([HANDOFF.md](HANDOFF.md)); deleting it, when the project ends, is Parth's decision.

## Incidents, access reviews, backups and the rules check

- **Incident response:** [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md) (security T1.8): severities, who decides (the
  App owner; the scheduling lead informed), the playbooks for a lost device, a leaked key and a suspected data
  exposure, the FERPA / CMU notice path through the CMU Information Security Office, the evidence to keep, and the
  quarterly access review checklist.
- **Backups:** [BACKUP.md](BACKUP.md) (security T1.7): the weekly encrypted, read-only copy and where it may be kept.
- **Rules drift:** `scripts/verify/rules_drift.mjs` compares the deployed Firestore rules with the repo's, before and
  after every rules deploy and at each access review ([DEPLOYMENT.md](DEPLOYMENT.md), security T1.6). The same check
  runs weekly from `.github/workflows/firebase-rules.yml` once `GCP_SA_KEY` is set.

## Local development

With the emulator variables set, the Admin SDK and the engine accept unsigned emulator tokens, so:
- `npm run dev:local` (and `npm run dev`) bind every server to 127.0.0.1, and both servers answer only requests
  addressed to `127.0.0.1` / `localhost` (421 otherwise), so a web page that rebinds its DNS name to 127.0.0.1
  can't use them.
- The Auth emulator is never paired with the real Firestore: Next and the engine refuse to start that way. Demo
  terms reach the real project through `scripts/copy-terms.mjs` (Admin SDK, no server, no tokens). The break-glass
  script refuses one emulator without the other, and the real project without `ALLOW_PRODUCTION_RESET=1`.
- Vercel and `next start` refuse every request while an emulator variable is set.
- The activity log records the IP as "local" and ignores client-sent forwarding headers.

Screenshots in `docs/screens/` come from the emulator with synthetic data and `@example.edu` test accounts.

## Open items with the client

- #49: confirm any NDA / FERPA requirements (the client is checking with Sarah and Tanvir).
- #80: written approval before any real student data is uploaded to the hosted app.
- Round 10: written approval before `PLATFORM_OPERATOR_EMAIL` is set in production (a personal account that can read
  student data; above), recorded in HANDOFF.md.

### Local remediation bounds (2026-10-11)

Browser per-person uploads discard alternate ID columns and reject duplicate normalized headers. Excel cell
coordinates are checked before allocating header arrays (200 columns, 50000 data rows), and since round 11 the engine
does the same for every workbook it opens (`scheduler/xlsx.py` `check_workbook`, ahead of `sheet_rows`,
`sheet_visibility` and `workbook_rows`, so per-file imports, the school-bundle convert and the CLI alike): zip part
count (200), unzipped bytes (30 MB) and the row/column of every cell reference are read from the archive before
python-calamine opens a sheet, because calamine allocates the dense range out to the far corner before any slice
(a 1.5 KB file naming XFD1048576 would take gigabytes). The scan treats the XML as hostile: every part of the
archive is scanned (the reader follows the workbook's rels, so a sheet may live under any name), `r=` is found
wherever it sits in a `<c>` or `<row>` tag, in either quote, with any number of letters or digits (a reference
longer than Excel's is over the bound, not missed), and a cell with no `r=` counts by its place in its row, as
calamine lays it out (`tests/test_xlsx_limits.py` holds hand-written fixtures for each shape; the `.venv` gate runs
them on the openpyxl fallback, which streams and never had the bug, so the calamine path is exercised by putting
the pinned wheel on `PYTHONPATH`). The message names coordinates only, never a cell. Engine input is capped
at 50000 students/sections, 100 programs, 100 core courses per program, 20 meetings per section and a conservative
100000 student-course request upper bound before exemptions. Oversized datasets must be split into smaller terms.
The offline Streamlit app binds to loopback by default and blocks passwordless use on other effective addresses.
See `ISSUE_VERIFICATION.md` for each finding's tests and retained scan artifacts; scan coverage remains partial.
