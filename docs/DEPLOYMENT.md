# Running the app: operating, one-time setup, local development

| Piece | Local (`npm run dev:local`) | Hosted |
|---|---|---|
| Web pages + API routes (`src/app`) | `next dev` on http://127.0.0.1:3000 | Vercel, Next.js preset |
| Engine (`api/engine.py` + `scheduler/`) | `scheduler/devserver.py` on 127.0.0.1:8000; `next.config.ts` proxies `/api/engine` to it | Vercel Python function `POST /api/engine` |
| Sign-in | Firebase Auth emulator (127.0.0.1:9099) | Firebase Authentication, Google provider |
| Terms, datasets, runs, versions, logs, the App owner record, the activity log | Firestore emulator (127.0.0.1:8080) | Cloud Firestore, project `cmu-scheduler` |

The Next.js route handlers are the main Firestore writer (Admin SDK). The engine reads `access/{email}` (and, for the
App owner, `system/owner`) to check the caller; its only write is the activity-log entry it adds before it hands
back a file (round 6, built in this round by the engine's half of the log, `scheduler/audit_chain.py`). Routes and
shapes: [API_CONTRACT.md](API_CONTRACT.md). Security model: [SECURITY.md](SECURITY.md). The handoff checklist:
[HANDOFF.md](HANDOFF.md).

## Operating (everything is in the app)

Day-to-day work needs no console, no dashboard and no script. Who can do what:

| Task | Where in the app | Who |
|---|---|---|
| Add, remove or change staff (Admin, Editor, Viewer, Super admin) and their download box | **Access** | super admins and the App owner |
| Add, extend, change or remove program advisors | the **Advisors** tab | admins of that workspace, super admins, the App owner |
| Sign a person out of every browser (a lost laptop) | **Access**, the person's row › **Sign out everywhere** | the App owner (anyone); a super admin (rows below super admin) |
| Hand the app over to someone else | **Settings › Ownership** › Transfer ownership (moves after 48 hours unless cancelled) | the App owner |
| The To/CC addresses per program for Export's message to paste | **Settings › Advisor addresses** | editors and above |
| Ask's on/off switch (it holds for the server's `GROQ_API_KEY` too), and a model key that takes over from the server's (an Anthropic `sk-ant-…` or a Groq `gsk_…` key; the key picks the provider) | **Settings › Model key** | the App owner |
| Permanently delete a soft-deleted term (type its name, confirm with Google) | **History › Deleted terms › Delete permanently** | the App owner |
| Check that the hidden activity log is intact | **Settings › System › Check now** (status only, never the entries) | the App owner |
| See which server settings are set (names only, never a value), today's activity count and limits, the log's estimated size, the last "daily database limit" error this server instance saw | **Settings › System** | the App owner |

**Ask's model (2026-11-14).** One shared key for the whole app, never one per person. It lives in the server's
environment as `GROQ_API_KEY`, a Groq `gsk_…` key that asks Groq's `openai/gpt-oss-120b`; `ANTHROPIC_API_KEY`, an
`sk-ant-…` key that asks `claude-haiku-5-5`, is still read after it. A key saved under Settings › Model key takes
over from both (the key's shape picks the provider; it is sealed with `SETTINGS_KEY` and only its fingerprint is
shown), and the switch there turns Ask's model off for every key, saved or not. Ask runs on the owner's Groq
free-tier key: 30 requests and 8K tokens a minute, 1K requests and 200K tokens a day for the whole account, shared by
every person and by the `testing` Preview (about 1 question a minute and 40 a day), and a request over 8K tokens with
its output cap is refused, so a big program-wide question goes to `ANTHROPIC_API_KEY` when one is set, else to the
backup on staff computers. The free key expires within days: replace `GROQ_API_KEY` in Vercel and redeploy (Settings
› System shows the new fingerprint once the deploy took), or paste the new key under Settings › Model key, which
needs no deploy, and remove the paste once Vercel holds the new one. Never put a key in a `NEXT_PUBLIC_` variable
(the build stops, `scripts/check-deploy-env.mjs`) or a chat. Before relying on a new key or model, run
`scripts/groq-smoke.mjs` in your own shell with a key from a separate Groq account (the limits are per account, so a
second key of the same account shares the app's quota; HANDOFF.md, "Ask on Groq"). To roll back to the build
before this change (#147), paste the key under Settings › Model key first, since that build doesn't read
`GROQ_API_KEY`; never move it into `ANTHROPIC_API_KEY`, which reads a Groq key as malformed. That build also ignores an
Off saved with no key (it reads Off only on a saved key): while Off, paste a key (a revoked one will do) with the switch
left Off before rolling back, or, when no key can be saved (no usable `SETTINGS_KEY`), set `ASK_DAILY_BUDGET_USD=0`,
Redeploy #147's deployment and Promote the redeploy (an Instant Rollback keeps the environment it was built with, and
after one a redeploy stays Staged until promoted). Ask's prompts hold the
Andrew IDs and schedule rows a request is about, and go to Groq as a processor (the owner's decision, 2026-11-14;
SECURITY.md).

Exact Firestore usage (reads and writes per day) stays in the Firebase console (Firestore › Usage): the app can only
show what it counts itself. Items marked "built in this round" in [API_CONTRACT.md](API_CONTRACT.md) (the sending
account and model key, the permanent delete, Sign out everywhere) are being merged from parallel work; their routes
are described there.

What stays outside the app, on purpose:

- **One-time setup and handoff** (below and in [HANDOFF.md](HANDOFF.md)): Vercel environment variables, the
  firewall rule, deployment protection, Firebase sign-in settings, the authorized domains. Secrets can't be set from
  the app without giving it a Vercel token, which it never gets.
- **Firestore rules deploys:** GitHub Actions (`.github/workflows/firebase-rules.yml`) deploys `firestore.rules` and
  `firestore.indexes.json` on push to `main` after the emulator tests pass. Until the `GCP_SA_KEY` secret is set, the
  deploy step skips. The CLI still works for a manual deploy (below). There is no in-app rules deploy and the
  server's service account has no rules-deploy permission (decision D6; a guard test fails if the server code ever
  names a rules-deploy API).
- **Deploying new code:** GitHub → Vercel, as maintenance, not normal operation.
- **The two Admin SDK scripts** run by the Firebase project owner (Parth): the read-only activity-log export and the
  break-glass owner reset (below).

## One-time setup

### Vercel (Project → Settings)

- Framework preset **Next.js**, Root Directory `./`, Node 24, other build settings at their defaults. The engine is
  the single Python function `api/engine.py` (`vercel.json`: 60 s max, bundles `scheduler/**`, skips `tests/**`).
  `.python-version` pins Python 3.13; dependencies come from `requirements.txt` (security T1.4). That file is
  compiled, not written by hand: every package the engine needs, dependencies included, at an exact version with its
  sha256, taken from CI's hashed lock `requirements-ci.txt` (which CI installs with `uv pip sync --require-hashes`;
  round 10: uv everywhere, pip is no longer used). So a deploy installs the versions CI tested, and uv refuses a
  download whose hash doesn't match. **Hashes on
  Vercel (round 9, QA S9):** Vercel's Python build installs with uv (0.13.5 in the build log), not
  `pip --require-hashes`. What uv does was checked locally with uv 0.11.32 (not 0.13.5): a package whose hash doesn't
  match is refused; a package listed WITHOUT a hash is installed anyway (unlike pip, a hash on one line doesn't turn on
  hash-checking mode for the file), unless `--require-hashes` or the environment variable `UV_REQUIRE_HASHES=1` is set,
  in which case it refuses ("all requirements must have a hash"). Today that gap is closed by the file itself:
  `requirements.txt` is compiled with every dependency listed and hashed, and `src/lib/python-pins.test.mjs` fails if
  any package lacks one. Not verified from here: whether Vercel's build passes `--require-hashes`, or hands a project
  environment variable such as `UV_REQUIRE_HASHES` to its uv step (no Vercel build documentation or builder is
  installed in the repo). If you want uv to enforce hashes on its own, add `UV_REQUIRE_HASHES=1` to the Vercel
  environment and check the next build log for the install line; if the build ignores it, nothing changes. The four
  hand-chosen runtime pins are in `requirements.in` (with a fifth, `opentelemetry-api`, a dependency of theirs held at
  its patched release for GHSA-mf5v-w3w3-f6cg until `google-api-core` requires it), the dev tools in
  `requirements-dev.txt`. After changing a pin,
  regenerate `requirements-ci.txt` and then `requirements.txt`, in that order, with `npm run lock:py` (the
  `uv pip compile …` command in each one's header; `src/lib/python-pins.test.mjs` fails until the three agree).
- **Environment Variables** (Production and Preview; the model keys, `GROQ_API_KEY` and `ANTHROPIC_API_KEY`, in
  Production and the shared `testing` Preview only, never every preview, and marked **Sensitive**). Settings › System
  lists each one as "set", "missing" or "still set but ignored", never a value.

  | Name | What | Read by |
  |---|---|---|
  | `NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID`, `NEXT_PUBLIC_FIREBASE_APP_ID` | Firebase console → Project settings → Your apps → Web app. Public by design (the only `NEXT_PUBLIC_` values; never a secret) | browser; `PROJECT_ID` also the Admin SDK |
  | `FIREBASE_SERVICE_ACCOUNT` | service-account JSON (raw or base64). **Sensitive.** The account needs Firestore and Auth access, and **no** rules-deploy role | Next and the engine |
  | `FIREBASE_PROJECT_ID` | `cmu-scheduler` (optional with a service account) | engine |
  | `SIGNIN_AUDIT_KEY` | random secret (`openssl rand -hex 32`); keys the denied sign-in records (`audit_signin`) | Next |
  | `AUDIT_HMAC_KEYS` | the activity log's signing keys, `k1:<openssl rand -hex 32>`. The LAST pair signs, every pair verifies; to rotate, append `,k2:<hex>` and keep the old pair. **Required:** without it every logged action is refused. **Sensitive**, never in Firebase | Next and the engine (the engine's entries are built in this round) |
  | `DEVICE_KEY` | `openssl rand -hex 32`; signs the per-browser device cookie the activity log records (never used for sign-in) | Next (the engine checks the cookie too, built in this round) |
  | `SETTINGS_KEY` | `openssl rand -hex 32` (64 hex characters); encrypts the model key stored from the app. Without it no key can be saved there (the server's `GROQ_API_KEY` still works). Rotating it means entering the key again in the app | Next |
  | `BOOTSTRAP_OWNER_EMAIL` | **one time only:** the address whose first sign-in claims app ownership on an empty system (below). Ignored once claimed; remove it at handoff | Next (`src/lib/owner.ts` only) |
  | `GROQ_API_KEY` | optional (2026-11-14): the app's one shared model key, a Groq `gsk_…` key. **Sensitive**; Production and the `testing` Preview only. Ask tries it after a key saved under Settings › Model key (a saved key wins) and before `ANTHROPIC_API_KEY`; the switch Off there turns it off too, saved key or not. An `sk-ant-…` key here reads as malformed in Settings › System ("put it in ANTHROPIC_API_KEY"). Its free-tier quota is shared by everyone, the `testing` Preview included; `scripts/groq-smoke.mjs` takes a key from another Groq account (`GROQ_SMOKE_KEY`, in your shell only). Never `NEXT_PUBLIC_` (the build stops) | Next (`src/lib/secrets.ts` only) |
  | `ANTHROPIC_API_KEY` | optional: an Anthropic `sk-ant-…` key, tried after `GROQ_API_KEY`. Leave it unset while that account has no credit: a question too big for Groq then ends as "too broad". A `gsk_…` key here reads as malformed ("put it in GROQ_API_KEY"). Without any key, Ask answers typed commands only | Next (`src/lib/secrets.ts` only) |
  | `FIREBASE_STORAGE_BUCKET` | optional: a Cloud Storage bucket for filed workbooks. On the Spark plan there is none and files are kept in Firestore in chunks; Settings › System then shows "not used here" | Next (`src/lib/archive.ts`) |

  **Optional (round 10; Production only, Sensitive; each feature stays off until its variable is set).** Settings ›
  System lists them under "Optional server settings" as "set", "off (not set)" or "set but ignored", never a value.

  | Name | What | Read by |
  |---|---|---|
  | `PLATFORM_OPERATOR_EMAIL` | the platform operator's personal Google address (never `.edu`; a `.edu` value is ignored). **Only after the client's written approval** (SECURITY.md, FERPA). Unset: no operator | Next (`src/lib/operator.ts`) and the engine |
  | `PLATFORM_OPERATOR_UID` | optional, recommended: the operator's Firebase uid. Unset, it is captured at the operator's first verified Google sign-in (`system/operator`) and logged; copy it from Settings › System into this variable, then redeploy | Next and the engine |
  | `PLATFORM_OPERATOR_GOOGLE_SUB` | optional: the operator's Google account id, pinned too | Next |
  | `MONITOR_ALLOWED_IPS` | optional: comma-separated IPs or CIDR ranges (IPv4 or IPv6) the Monitor answers from; unset, any | Next (`requireOperator`) |
  | `MONITOR_GCP_SERVICE_ACCOUNT` | the JSON key (raw or base64) of a NEW read-only service account for the Monitor's Firebase / Google Cloud panel (below). Never widen `FIREBASE_SERVICE_ACCOUNT` instead | Next (`src/lib/gcp-token.ts`) |
  | `MONITOR_VERCEL_TOKEN`, `MONITOR_VERCEL_PROJECT_ID`, `MONITOR_VERCEL_TEAM_ID` | the Monitor's Vercel panel: a team-scoped token with a 90-day expiry, the project id (Project → Settings → General) and the team id. **Read the token risk below first** | Next (`src/lib/monitor-vercel.ts`) |
  | `ENGINE_URL` | optional (round 2 audit, 2026-10-31): where the Next server calls the engine to generate advisor workbooks (`src/lib/advisor-workbooks.ts`). Unset: `https://$VERCEL_PROJECT_PRODUCTION_URL/api/engine` on Vercel production (the production domain, which Standard Protection leaves open), `https://$VERCEL_URL/api/engine` on a preview, else `http://127.0.0.1:8000/api/engine`. A preview deployment is behind Vercel sign-in under Standard Protection, so its workbooks fail ("The engine answered 401 …") unless this names an open address | Next |
  | `ASK_DAILY_BUDGET_USD` | Ask's model budget per workspace per Pacific day (default 0.25; 400 calls also end it; 0 turns the model off) | Next (`src/lib/ask-model.ts`) |
  | `NEXT_PUBLIC_WEB_ANALYTICS` | `1` turns on cookieless Vercel Web Analytics (below); also turn Web Analytics on in the project | browser (build time) |

  **The platform operator, step by step (the App owner).** (1) Get the client's written approval and record it in
  HANDOFF.md. (2) Set `PLATFORM_OPERATOR_EMAIL` and redeploy. (3) The operator signs in once: its uid is captured
  and Settings › System shows it (the app sends no email about it). (4) Set `PLATFORM_OPERATOR_UID`
  to that uid and redeploy. (5) The operator opens **Monitor** in the spine (a sign-in at most an hour old). To turn
  it off, remove `PLATFORM_OPERATOR_EMAIL` and redeploy; delete `system/operator` in the Firestore console if the
  account changes.

  **The Monitor's Firebase / Google Cloud panel.** In the Google Cloud console for the project: IAM → Service
  accounts → Create `scheduler-monitor` with only **Monitoring Viewer** (`roles/monitoring.viewer`) and **Logging
  Viewer** (`roles/logging.viewer`); APIs & Services → enable the **Cloud Monitoring API** and the **Cloud Logging
  API**; Keys → Add key → JSON, paste it into `MONITOR_GCP_SERVICE_ACCOUNT`, then delete the downloaded file. The
  panel shows today's Firestore reads, writes and deletes against the Spark limits, security-rules denials, Firebase
  Auth requests and the newest Admin Activity entries. Not verified: whether these APIs answer on a Spark project with
  no billing account; if they refuse, the panel says so in plain words.

  **The Vercel token risk.** A Vercel token can't be made read-only: it can redeploy and read or change environment
  variables, so whoever holds it holds every server secret (`AUDIT_HMAC_KEYS` included). The app only makes GET calls
  with it (deployments, the production runtime log, firewall attacks, Web Analytics), but the token itself can do more.
  If you add one, make it team-scoped with a 90-day expiry and rotate it; otherwise leave it unset and use the Vercel
  dashboard.

  **Gone (delete them from Vercel if still set; Settings › System lists any that are):** `SUPER_ADMIN_EMAILS`,
  `SMTP_URL`, `RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_REPLY_TO`, `APP_URL`, `ASSISTANT_LLM`,
  `NEXT_PUBLIC_ASSISTANT_LLM`, `REAL_DATA_APPROVED`, `Model_Key` (2026-11-14: the name the Groq key was first given;
  nothing reads it, and its value belongs in `GROQ_API_KEY`) (also the older `ADMIN_EMAILS` and `ALLOWED_EMAILS`). The
  app sends no email (owner decision, 2026-10-29); the model key lives in `GROQ_API_KEY`, and a key saved in the app
  (encrypted with `SETTINGS_KEY`) takes over from it; the site link is the request's own address; the App owner is a
  database record, not an address list.
- **Deployment Protection → Standard Protection.** The production domain (`cmu-scheduler-pi.vercel.app`) then opens
  for the program office, who have no Vercel account; preview URLs stay behind Vercel sign-in. The app's own Google
  sign-in and roles protect the data.
- **Firewall → Rate limiting:** a rule for paths starting with `/api/` (it covers `/api/engine` too), e.g. 300
  requests per minute per IP, action Deny. Any Google account can get a token, so this bounds how many requests (and
  Firestore reads) one caller can make. On the Firebase **Spark** plan an exhausted daily quota is an outage until
  midnight Pacific; on **Blaze** it is a bill. The project is on Spark.
- Function logs show an error reference, type and stack frames only, never the message.
- **Once, after deploying the round 2 audit (2026-10-31): re-file the advisor workbooks.** Advisors are served only
  workbooks the server generated itself; the copies the browser filed before are no longer served, so each open or
  final term's advisors see "not produced yet" until it is re-filed. For each such term: open **Export** (its program
  files come from the FINAL run when there is one) and press **Download all**; each program's workbook is generated
  and filed by the server. Then sign in as an advisor (or ask one) and check a workbook downloads. Building or marking
  final does the same for that run.

### Google Drive import (optional, 2026-11-05)

Upload's **Import from Google Drive** lets the scheduling lead pick the school workbooks in Drive instead of downloading
each one and uploading it again. A Google Sheet comes in as an Excel workbook (every tab kept); an Excel or CSV file in
Drive comes in as it is. The files then go through Upload exactly like dropped files. The button shows only when all
three settings below are set; with them unset nothing changes, and the CSP doesn't list the Google hosts.

In the Google Cloud console (the Firebase project `cmu-scheduler`, or a project the school owns):

1. **APIs & Services → Library:** enable the **Google Drive API** and the **Google Picker API**.
2. **APIs & Services → OAuth consent screen:** add the scope `https://www.googleapis.com/auth/drive.file` (non-sensitive:
   the app reads only the files a person picks). An **Internal** app in the school's Google Workspace needs no Google
   review; otherwise add the testers while it is in testing.
3. **Credentials → Create credentials → OAuth client ID → Web application:** under **Authorized JavaScript origins**
   add each site the app runs on (production, the `testing` preview, `http://localhost:3000`). No redirect URI is
   needed. Its client ID is `NEXT_PUBLIC_GOOGLE_DRIVE_CLIENT_ID`.
4. **Credentials → Create credentials → API key:** restrict it to the **Google Picker API** and to the same sites
   (HTTP referrers). It is `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY`.
5. **IAM & Admin → Settings:** the **Project number** (digits, not the project ID) is
   `NEXT_PUBLIC_GOOGLE_CLOUD_PROJECT_NUMBER`.
6. Set the three in Vercel (Production and the `testing` Preview), then redeploy: `NEXT_PUBLIC_` values are built into
   the page.

If CMU's Google Workspace restricts third-party apps, its admin has to allow this OAuth client before staff with
@andrew.cmu.edu accounts can grant access. Each import asks for access once and the app revokes it as soon as the files
are downloaded, so Google may show its consent window on every import; nothing about Drive is stored on the server.

### Firebase console (project `cmu-scheduler`; Parth keeps it, see HANDOFF.md)

1. **Authentication → Sign-in method → Google → Enable.**
2. **Authentication → Settings → Authorized domains:** `cmu-scheduler-pi.vercel.app` and any other address the app
   is opened on (a custom domain, preview domains). A sign-in from an address that isn't listed shows "This site
   address isn't set up for Google sign-in yet. The project owner must add it (handoff guide, step 5)."
3. **Firestore:** the `(default)` database exists. The index file stays empty (the activity log is read in document-id
   order, which needs no index).
4. **Project settings → Service accounts → Generate new private key:** paste it into Vercel
   `FIREBASE_SERVICE_ACCOUNT`, then delete the downloaded file. In **IAM**, keep that account without any
   `firebaserules.*` role (rules are deployed by Builder, never by the server).

No longer used: Remote Config, Google Analytics, Performance Monitoring (and Speed Insights). The app loads only
Firebase Auth; leave those products off. Round 10 (O5): Vercel **Web Analytics** (cookieless page views) is optional:
set `NEXT_PUBLIC_WEB_ANALYTICS=1` in Vercel (Production) and turn Web Analytics on for the project (Analytics →
Enable), then redeploy. The app loads Vercel's own script from its own origin (`/_vercel/insights/script.js`, no
package), and every page view leaves without its query string or `#` part. Unset, nothing is loaded.

### Firestore rules and indexes

`firebase.json` maps deploys to `firestore.rules` and `firestore.indexes.json` for project `cmu-scheduler`
(`.firebaserc`). The rules let a browser `get` exactly three things: its own `access/{email}` row, `term_live/{t}`
while it is active (the App owner or an active row), and `system/owner` when it is the owner (uid and address).
Everything else, `audit_chain/*`, the rest of `system/*` and `app_settings/*` included, is denied to every browser.
Until a rules change is deployed, the listeners it adds can't attach (pages say "Live updates are off"; the owner's
tab falls back to its periodic check); the server refuses everything on its own either way. `npm run test:rules`
proves the rules against the emulator (it needs Java; the emulator compiles the file as it starts).

**GitHub Actions (`.github/workflows/firebase-rules.yml`).** A pull request that touches `firestore.rules`,
`firestore.indexes.json`, `firebase.json` or `.firebaserc` compiles the config and runs `npm run test:rules`; it
never deploys. A push to `main` that touches those files (or a manual **Run workflow**) runs the same tests, then
`firebase deploy --only firestore:rules,firestore:indexes --project cmu-scheduler`, then the drift check so the
deploy is verified. A weekly job compares the released rules with the repo on its own (`scripts/verify/rules_drift.mjs`),
without waiting on a deploy. If the deploy secret is missing, deploy and the drift check skip with a notice; they do
not fail. GitHub Actions is currently blocked by account billing, so none of this runs until that is lifted.

**One-time setup (Parth).** Use a dedicated service account, never Vercel's `FIREBASE_SERVICE_ACCOUNT` (that key
must keep **no** `firebaserules.*` role, D6).

1. In Google Cloud for `cmu-scheduler`: IAM → Service accounts → Create `scheduler-rules-deploy`.
2. Grant it **Firebase Rules Admin** (`roles/firebaserules.admin`) and **Cloud Datastore Index Admin**
   (`roles/datastore.indexAdmin`). **Firebase Admin** (`roles/firebase.admin`) also works and is broader; prefer the
   two narrower roles. The weekly drift check only needs to read rules, which Rules Admin already includes.
3. Keys → Add key → JSON. In the GitHub repo: Settings → Secrets and variables → Actions → New repository secret
   named **`GCP_SA_KEY`**, paste the raw JSON (not base64), then delete the downloaded file. `FIREBASE_SERVICE_ACCOUNT`
   is accepted as a fallback secret name; do not put the Vercel app key there.
4. Once GitHub billing lets Actions start, run the workflow from the Actions tab (**Run workflow**) on `main`. The
   first run deploys whatever is on `main` and should print `match` from the drift check.

Workload Identity Federation is not set up; the workflow authenticates with the JSON key through
`google-github-actions/auth`. Switching later means adding a workload identity provider and changing the auth step;
the IAM roles on the service account stay the same.

**Manual deploy (the CLI, after review).** Needs Java for the tests, and an account that may write rules and
indexes (the project owner, or the `scheduler-rules-deploy` account above). Do not pass `--force`: in
non-interactive mode the CLI will not delete indexes that are missing from the file.

```bash
npm run test:rules
gcloud auth application-default login          # or GOOGLE_APPLICATION_CREDENTIALS pointing at the deploy key
npx firebase-tools@15.33.0 deploy --only firestore:rules,firestore:indexes --project cmu-scheduler --non-interactive
```

**Drift check, before and after every rules deploy (security T1.6).** `scripts/verify/rules_drift.mjs` compares the
rules the project enforces with the repo's `firestore.rules`, read-only: two GETs on the Firebase Rules API (the
`cloud.firestore` release, then its ruleset), then a line-by-line compare that forgives only line ends and trailing
whitespace. The weekly workflow job runs the same check. The person who deploys the rules by hand still runs it:

- **before** a deploy: it must say `match` against the commit that was last deployed. A drift there means someone
  changed the rules outside the repo (the console, another CLI): stop and treat it as an incident
  ([INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md#an-integrity-alert-check-now-or-the-drift-check-finds-a-problem))
  before overwriting the evidence with a deploy;
- **after** a deploy: it must say `match` against the commit just deployed (the deploy took, on the right project);
- and at each quarterly access review.

```bash
gcloud auth application-default login          # an account that may READ the project's rules
node scripts/verify/rules_drift.mjs --project cmu-scheduler
```

Exit status 0 `match`, 1 `drift` (a unified diff, deployed `-` → repo `+`, is printed), 2 refused or failed (no
`--project`, no credentials, an HTTP error, which it names by status only). It needs a **read** permission on rules,
not a write one: `firebaserules.releases.get` and `firebaserules.rulesets.get`, which the Firebase Rules Viewer role
(`roles/firebaserules.viewer`) grants; the project owner's account has them too. Credentials come from where the
Admin SDK scripts take them: `FIREBASE_SERVICE_ACCOUNT` in the shell, else Application Default Credentials (the
`gcloud auth application-default login` sign-in, or a service-account key file named by
`GOOGLE_APPLICATION_CREDENTIALS`, such as one for an account that has only the Rules Viewer role); without either it
refuses before any network call. It never prints a credential, a token or a response body, and it does not
read `.env.local` (the emulators have no deployed rules).

**Its OAuth scope (round 9, QA N2): still the broad `cloud-platform`, on purpose for now.** The narrower
`https://www.googleapis.com/auth/firebase.readonly` would match the script's read-only claim, but whether the Rules
API's two GETs (`projects.releases.get`, `projects.rulesets.get`) accept that scope could not be checked from the repo:
no discovery document or client library for the Rules API is installed here, and the script was not run against the
real project. What actually limits the script today is the account's IAM role (Rules Viewer reads rules and writes
nothing, whatever the scope). To narrow it: in `scripts/verify/rules_drift.mjs` set `SCOPE` to `firebase.readonly`
(and the two scope lines in `src/lib/rules-drift.test.mjs`), run it once against the project, and keep it if it says
`match`; a 403 naming insufficient scopes means the API wants `cloud-platform` (or `firebase`), so put it back.

### The first App owner (the bootstrap, once)

1. Set `BOOTSTRAP_OWNER_EMAIL` on Vercel to the first owner's Google address (in the Vercel environment only: no
   address is ever written in the repo).
2. Deploy.
3. Check that the address has no access row of its own: in the Firebase console, Firestore › `access` › the owner's
   address must not exist. The App owner has no row, and the owner record is read only for an address with no row,
   so with a row the sign-in reads the row and never reaches the claim. If the document is there (a round-5 env
   extra wrote rows like it), delete that one document now; this version never writes it again.
4. Sign in once with that account (a verified Google account). That sign-in creates `system/owner` (uid, address,
   Google id) and the `system/bootstrap` tombstone, and writes the activity log's first entry, `owner.bootstrapped`.
   The claim happens only while neither document exists; afterwards the variable is ignored forever, and if the
   owner record were ever deleted in the console the tombstone keeps the bootstrap closed (recovery is the break-glass
   script below).
5. Open **Settings › System**: every item "set", then **Check now** under Audit integrity.
6. At handoff, remove `BOOTSTRAP_OWNER_EMAIL` (Settings › System says "still set but ignored" until you do).

Ownership then changes hands only in the app (Settings › Ownership) or, if the owner's Google account is lost, with
the break-glass script.

### The Admin SDK scripts (the Firebase project owner)

They load `.env.local` like `npm run dev:local`, so by default they target the local emulators. For the real project:
`gcloud auth application-default login` with a Google account that is an owner of the Firebase project (Parth), then
run with the emulator variables set to empty, as shown. If Google reports a missing quota project, run
`gcloud auth application-default set-quota-project cmu-scheduler`. Both need Node 24. The activity log's key comes
from your shell for the one command, never from a file; `read -rs AUDIT_HMAC_KEYS && export AUDIT_HMAC_KEYS` keeps it
out of the shell history.

| Script | What | Writes |
|---|---|---|
| `scripts/audit-export.mjs --out <file>` | exports the activity log to a new local JSONL file and verifies it from the first entry to the head; `--compare <earlier export>` also checks that an earlier export's last entry is still there unchanged; `--since <earlier export>` exports only what came after it. Prints counts and entry numbers only. Each entry read is one read from the app's daily quota: use `--since` after the first full export | nothing (a test proves zero writes) |
| `scripts/owner-reset.mjs --confirm "<owner address>" --to <new owner>` | break-glass when the owner's Google account is lost or re-created ([HANDOFF.md](HANDOFF.md#break-glass-the-owners-google-account-is-lost-or-was-re-created)) | one transaction, recorded as `owner.break_glass`; needs `ALLOW_PRODUCTION_RESET=1` for the real project |
| `scripts/purge-term.mjs` | the old developer purge of a soft-deleted term; the normal way is History › Delete permanently, which also records `term.purged` | yes (no activity-log entry); `ALLOW_PRODUCTION_PURGE=1` for the real project |
| `scripts/copy-terms.mjs` | copies synthetic demo terms from the emulator to the real project (below) | create-only |
| `scripts/backup-export.mjs --out <file>` | the weekly encrypted backup (security T1.7): the terms with everything under them, access, the logs and the system records, gzip and AES-256-GCM with a key from your passphrase (`BACKUP_PASSPHRASE` or a hidden prompt), to a new file outside the repository; prints the read estimate first and needs `--yes` above 5,000 reads; `--verify <file>` checks one. The real project also needs `--project cmu-scheduler` with `FIRESTORE_EMULATOR_HOST=` (empty) in front (it refuses `--project` while that points at the emulator; `--emulator` backs up the local one). How to run it and where the files may live: [BACKUP.md](BACKUP.md) | nothing (a test proves zero writes) |

```bash
read -rs AUDIT_HMAC_KEYS && export AUDIT_HMAC_KEYS          # paste the Vercel value, then Enter
FIRESTORE_EMULATOR_HOST= node scripts/audit-export.mjs --out ~/chain-2026-10-23.jsonl      # the first, full one
FIRESTORE_EMULATOR_HOST= node scripts/audit-export.mjs --out ~/chain-2026-11-23.jsonl --since ~/chain-2026-10-23.jsonl
FIRESTORE_EMULATOR_HOST= FIREBASE_AUTH_EMULATOR_HOST= ALLOW_PRODUCTION_RESET=1 \
  node scripts/owner-reset.mjs --confirm "old.owner@example.edu" --to new.owner@example.edu
```

The export file holds addresses and IP addresses: it is created readable by you only; keep it off shared drives.

## Local development (start here)

Prerequisites: Node 24, [uv](https://docs.astral.sh/uv/) (`curl -LsSf https://astral.sh/uv/install.sh | sh`), Java 21+
(the Firebase emulators need it). Python 3.13 is optional: uv uses an installed one (`.python-version`) or fetches it;
CI also runs 3.11 and 3.12.

```bash
npm install
npm run setup:py              # uv venv + uv pip sync --require-hashes requirements-ci.txt (the hashed lock CI installs)
cp .env.example .env.local    # emulator settings and local-only keys; works as is
npm run dev:local             # emulators + engine + next dev; Ctrl+C stops all three
npm run seed                  # in a second terminal: synthetic Fall 2025, Fall 2026 and Fall 2027
```

Open http://127.0.0.1:3000 and sign in. The Google button opens the Auth emulator: choose **Add new account** and
enter `admin@example.edu` (the App owner: everything, plus Access, Settings › Ownership and Settings › System),
`lead@example.edu` (admin: the whole workflow, plus create, archive and delete terms) or `editor@example.edu`
(editor). The seed writes the owner record and the bootstrap tombstone for `admin@example.edu` straight into the
emulator (Admin SDK, emulator only) and adds the other two on the Access page; before it runs, the first sign-in of
`admin@example.edu` claims ownership through `BOOTSTRAP_OWNER_EMAIL` in `.env.local`. Emulator UI:
http://127.0.0.1:4000. Emulator data lives in memory, so it is gone when you stop the stack; run `npm run seed` again
(it refuses to run twice against the same data). After a seed the emulator holds a short activity log that
**Settings › System › Check now** reports as verified.

To try the scripts locally, give them the key from `.env.local` for that one command:

```bash
AUDIT_HMAC_KEYS="$(grep '^AUDIT_HMAC_KEYS=' .env.local | cut -d= -f2-)" node scripts/audit-export.mjs --out /tmp/chain.jsonl
```

Everything binds to 127.0.0.1 on purpose, and both servers answer only requests addressed to 127.0.0.1 / localhost:
with the emulator variables set, the Admin SDK accepts unsigned tokens. In emulator mode the activity log records
the IP as "local" and ignores any `X-Forwarded-For` a client sends.

Checks before a pull request (CI runs them):

```bash
npm run typecheck && npm run lint && npm run build
.venv/bin/python -m pytest -q
node --test "src/**/*.test.mjs"
npm run test:rules            # the rules against the Firestore emulator (needs Java)
.venv/bin/ruff check .        # round 2 (2026-10-31): Ruff at the pinned 0.17.1, rules in ruff.toml
npm audit --omit=dev --audit-level=moderate
for s in dev heldout heldout2 heldout3; do node scripts/webgpu-spike.mjs --dry --cases "$s" || exit 1; done
```

Until GitHub's billing lets CI jobs start again (SECURITY_REMEDIATION.md, CI), these pass locally only, and a local
pass is not a CI result.

A `.venv` made earlier with pip still works with `npm run setup:py` (uv syncs it to the lock and removes anything
else). If uv refuses it, start fresh with `uv venv --clear && npm run setup:py`. Run Python commands with
`.venv/bin/python …` or `uv run python …`.

## Seeding the real Firestore (synthetic data only)

Seed the local emulator stack, then copy its synthetic terms across with the Admin SDK. No server runs against the
real project and no test token ever reaches it (Next and the engine refuse the Auth emulator paired with real
Firestore).

```bash
npm run dev:local                                             # terminal 1
npm run seed                                                  # terminal 2: Fall 2025 / 2026 / 2027 in the emulator
node scripts/copy-terms.mjs export /tmp/demo-terms.json       # live synthetic terms, with their runs and audit
gcloud auth application-default login                         # a Google account with access to cmu-scheduler
FIRESTORE_EMULATOR_HOST= node scripts/copy-terms.mjs import /tmp/demo-terms.json
rm /tmp/demo-terms.json
```

Import is create-only and writes nothing if a live term with the same name exists. Only the `terms` subtrees are
copied: the emulator's test accounts, owner record and activity log never reach the real project.

Real past years are not seeded: an admin stores each one in the app with History → **Add a past year** (a new term
with the past flag), that year's four school workbooks on Upload → **Convert only**, then **Store this year's schedule**:
the section letters in the Master sheet's Students tab become Run #1 of kind `baseline` (time conflicts and courses
without a section recorded as they were), marked final on the same panel; the originals are filed under Files. A
schedule kept in a separate sheet (a long table with Andrew ID, course and section columns, or S3-style roster sheets
named by section key) goes through **Or use a schedule sheet** on the same panel into the same `reimport` call. The
seed makes the same calls for Fall 2025 and Fall 2026 from an exported assignments sheet. A Test term accepts a
Students tab whose Andrew IDs are blank by giving each row a placeholder (`row0002`, …), so a blanked copy of a
Master sheet can be rehearsed with.

## Removing a term for good

Soft-delete it in the app first (History → Delete, admin), then the App owner opens **History › Deleted terms ›
Delete permanently**, types the term's name and confirms with Google. It deletes in chunks of at most 400 records per
call (resumable, with progress), keeps `purges/{termId}`, and records `term.purged` in the activity log; the
workspace's filed workbooks, the legacy email log and the activity log stay. What is kept and why:
[SECURITY.md](SECURITY.md#retention-and-deletion).
