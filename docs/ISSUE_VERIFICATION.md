# Handoff issue verification

This is the durable checklist for the Claude transcript and the subsequent security scan. Work proceeds one issue
at a time: change, local test, record evidence, then move to the next item. “Local pass” does not mean deployed or
externally approved. User verification boxes intentionally remain unchecked.

| ID | Source / issue | Status | Local evidence / next action | User verified |
|---|---|---|---|---|
| NOTE | Corrected 2026-11-19: retired instructions in this record | Read first | `SUPER_ADMIN_EMAILS` and `REAL_DATA_APPROVED` are retired and read by nothing (`realDataApproved()` always answers true). Do not set either: delete them from Vercel (Settings › System lists either if still set; DEPLOYMENT.md). The App owner is a database record and access is the Firestore access records. So the AUTH-01 and FERPA-80 rows below, and the dated evidence that names these variables, are kept as history, not as steps: for AUTH-01 verify the deployed revision, the access records, SIGNIN_AUDIT_KEY, no emulator variables, rules and IAM. For FERPA-80 there is no code gate: approval is by procedure, recorded in HANDOFF.md. | n/a |
| DEP-02 | Full npm audit: vulnerable braces through Next ESLint | Local pass (2026-10-11) | Version-scoped tinyglobby replacement; actual Next rule discovers both fixture apps. Full npm audit: 0 vulnerabilities; lint, typecheck and build pass. | [ ] |
| UPLOAD-01 | Handoff: Excel PII must be removed before upload | Local pass (2026-10-11) | 6 focused tests, lint and typecheck pass; actual browser validate/re-import payloads inspected and engine accepted both. XLS blocked; ancillary ZIP parts removed. | [ ] |
| CONC-01 | Handoff: two people editing one Firebase run | Local pass (2026-10-11) | 3 parallel runs: 1 created, 2 × 409; 5 parallel versions: 1 created, 4 × 409. Stale finalize refused; audit and parent chains pass. | [ ] |
| SEC-01 | Scan: unbounded timetable allocation | Local pass (2026-10-11) | Python meeting-bound regressions: 7 passed. Timetable/store runtime tests pass; browser rejects invalid upload times. | [ ] |
| SEC-02 | Scan: CSV header complexity | Local pass (2026-10-11) | 3 focused logical-record, multiline and allocation-guard regressions passed. | [ ] |
| SEC-03 | Scan: anonymization must fail closed | Local pass (2026-10-11) | 2 focused tests pass, including missing/ambiguous IDs, nonzero exit and preservation of existing output. | [ ] |
| SEC-04 | Scan: offline CSV formula injection | Local pass (2026-10-11) | 6 formula-prefix cases and actual Streamlit CSV download test pass. | [ ] |
| DEP-01 | Dependabot: uuid via Firebase Admin | Local pass (2026-10-11) | Override 11.1.1; full audit has 0 vulnerabilities and authenticated Firebase emulator workflow passes. | [ ] |
| SEC-05 | Scan: alternate ID columns survive anonymization | Local pass (2026-10-11) | CSV/XLSX upload and re-import byte inspection; offline anonymization tests. | [ ] |
| SEC-06 | Scan: oversized Excel coordinates | Local pass (2026-10-11) | Five malicious references rejected before header allocation; normal files pass. | [ ] |
| SEC-07 | Scan: student-course demand expansion | Local pass (2026-10-11) | Direct JSON, offline and file-validation workload guards; boundary regression. | [ ] |
| SEC-08 | Scan: passwordless offline network access | Local pass (2026-10-11) | Loopback default; unsafe binds blocked before History; configured password gate tested. | [ ] |
| SCAN-01 | Coverage JSON, findings JSON, manifest, Markdown, SARIF, scan artifact | Local pass (2026-10-13) | Sealed artifacts under `~/.codex/.../79370bf…_2ixho7jj/` (coverage, findings, manifest, report.md, SARIF). SEC-05–08 implemented with regressions. Fresh Aikido path scan on auth/upload/engine: one LFI false-positive hardened in `scheduler/ingest.py` (reject `..` / NUL in CSV paths). | [ ] |
| AUTH-01 | Handoff: production access configuration | Pending external verification | Current code uses SUPER_ADMIN_EMAILS and Firestore access records; verify the deployed revision, exact approved addresses, SIGNIN_AUDIT_KEY, REAL_DATA_APPROVED=0, no emulator variables, rules and IAM. | [ ] |
| PR-83 | Handoff: close domain-wide allowlist PR #83 | Pending | Confirm superseding exact-address authorization locally before closing; retain PR link and reason. | [ ] |
| HOST-01 | Handoff: Vercel Deployment Protection Standard | Pending external verification | Inspect current production protection after application access checks pass. | [ ] |
| FIGMA-01 | Handoff: view-only account cannot edit design | External blocker verified (2026-10-11) | Connected account still has Starter/View access; intended file needs edit permission. | [ ] |
| FERPA-80 | Real student data approval #80 | Intentionally gated | Keep REAL_DATA_APPROVED=0 until actual approval; synthetic/anonymized development only. | [ ] |
| ASSIST-01 | Assistant + BYO keys | Local pass (2026-10-13) | Deterministic chat on `/assistant` over run data; exemption paste (Name - id / commas); stages exemptions without inventing electives; optional Anthropic/OpenAI key in `/settings` (session only) via `POST /api/assistant`. Server+client `assistant-guard` grounds every LLM course/ID in the paste (drops invented IDs; refuses unknown courses; strips elective-suggestion notes). | [ ] |
| RELEASE-01 | Review / commit / push / draft PR | Prior draft exists; local work active | PR #84 exists; finish and verify local issues before moving on to release work. | [ ] |

## Evidence

Original scan: `9c0d57bc-5c2f-4f4e-b3af-3f14d1a2cc72`, original revision
`f41850e244b5039c846fc1bfb4cd40022bf6e600`. Sealed artifacts are under:
`/Users/parth/.codex/state/plugins/codex-security/scans/cmu-student-program-scheduler/f41850e244b5039c846fc1bfb4cd40022bf6e600_20261011T151143Z_0tmob772/`.

Existing remediation commits: `df8f3db`, `e05f964`. Draft: https://github.com/ParthD25/CMU-Student-Program-Scheduler/pull/84.
Local tests for this continuation and manual verification steps are recorded below as each issue completes.

### DEP-02 — closed locally

Changed `package.json` and lockfile: only `@next/eslint-plugin-next@16.4.0` receives
`fast-glob: npm:tinyglobby@0.2.17`. Its sole glob consumer needs synchronous directory discovery. The old
`micromatch -> braces` chain is removed; Next and ESLint rules remain enabled. The override is version-scoped
so a future Next plugin update requires a fresh compatibility check.

Passed, in order: `node --test src/lib/lint-dependency.test.mjs` (1 integration test), `npm run lint`,
`npm audit` (0 vulnerabilities including development dependencies), `npm run typecheck`, `npm run build`.
The integration test checks absolute/wildcard/brace/array/Windows-style patterns, excludes files and missing
directories, and confirms Next's actual internal-link rule reports links in both fixture apps.

To verify: run those commands; `npm ls braces micromatch` should show an empty tree (npm exits 1 for no matches).

### UPLOAD-01 — closed locally

`Xlsx.writeUpload()` rebuilds a six-part data-only workbook. Upload uses the first worksheet; re-import uses
`Assignments`. Only cell values and safe date/time formats survive; unused sheets (including hidden ones),
shared-string leftovers, comments, hyperlinks, document properties, macros and formulas are not copied.
Both CSV and Excel re-import remove personal-looking columns. Legacy `.xls` is rejected before the engine request,
with instructions to save as `.xlsx` or `.csv`. Original files remain unchanged on disk.

Passed: `node --test src/lib/upload-privacy.test.mjs src/lib/xlsx.test.mjs` (6 tests), `npm run lint`,
`npm run typecheck`. The actual `buildValidate` and `prepareReimport` functions are exercised, not copies.
openpyxl and the Python importer read the cleaned files; 1900/1904 date epochs and time cells survive.
In the browser workflow, both the student XLSX validation request and edited XLSX re-import request contain
exactly one cleaned sheet and no synthetic PII sentinels; the engine validates and applies the intended change.

To verify manually: on `/upload`, attach a synthetic workbook with Full Name/Email columns, a hidden sheet,
comments and creator metadata. Inspect `/api/engine` request `files.students.data` (base64 ZIP): only `Data`
remains. On `/exports`, re-import a synthetic working copy with extra names and hidden sheets: only `Assignments`
remains in `file.data`. Drop `.xls` into either flow and confirm the conversion message and no engine request.

### CONC-01 — closed locally

`npm run e2e` passed every step against the running loopback Auth/Firestore emulators, using term
`Spring 2001 e2e 202610111803` (left in History for inspection). Three concurrent run creations on the same head
produced one new run and two 409s; five concurrent edits against version 1 produced one version 2 and four 409s.
The counters advanced once, the head followed the winner, parent chains and required audit events remained valid.
A stale finalization returned 409 without changing run/term status. Upload racing with term archival also returned
409 without changing datasets or audit. No production database was used.

To verify: with `npm run dev:local` running, run `npm run e2e`. It creates separate synthetic terms and prints
PASS/FAIL for each race. In History open the recorded term and inspect Run #4's version 1 → 2 chain and audit log.

### SEC-01 through SEC-04 — individually rechecked

Run in this order; every command passed before proceeding:

1. `.venv/bin/python -m pytest -q tests/test_security_regressions.py -k engine_` — 7 passed;
   `node --test src/lib/timetable.test.mjs src/lib/store.test.mjs` — 19 passed.
2. `.venv/bin/python -m pytest -q tests/test_security_regressions.py -k 'csv_logical or multiline'` — 3 passed.
3. `.venv/bin/python -m pytest -q tests/test_security_regressions.py -k anonymize` — 2 passed.
4. `.venv/bin/python -m pytest -q tests/test_security_regressions.py -k assignments_csv` — 6 passed;
   `.venv/bin/python -m pytest -q tests/test_app.py::test_offline_csv_download_escapes_formulas` — 1 passed.

The original finding IDs and implementation details remain in SECURITY_REMEDIATION.md. DEP-01 is also exercised
by the browser's authenticated Firestore transactions; `npm audit` now checks both runtime and developer packages.

### Combined local verification — 2026-10-11

After the individual issue checks: full Python suite **133 passed**, JavaScript suite **33 passed**, lint (no
warnings), typecheck and production build **passed**. Full `npm audit`: **0 vulnerabilities**.
The browser workflow passed **42 steps**, including actual cleaned Excel requests and Firebase races.
Existing remote CI and Semgrep checks on `e05f964` pass; those results do not cover this new local continuation.
These changes remain local until the requested local-first verification is complete.

### SEC-05 — alternate identifiers, closed locally (2026-10-11)

Finding `csf_e612d4885847e7c209ccf5a0`, rule `privacy.alternate-identifiers`.
Upload and re-import remove unselected known ID aliases before transmission; duplicate normalized headers
are rejected. Offline anonymization removes alternate IDs even when retaining other PII intentionally.
Passed before moving on: `node --test src/lib/upload-privacy.test.mjs` (4 tests, including actual CSV/XLSX
preparation and entire output ZIP inspection), Python security regressions `-k anonymize` (4 tests).
User verification [ ]: use synthetic andrew_id/student_id/user_id columns and inspect outbound file bytes.

### Fixed-snapshot scan artifacts

Scan `0732e94f-7bd8-4c82-ba22-ef80ca74bfbe` is sealed against `79370bf`, before SEC-05–08 fixes.
It contains four findings (three medium, one low). Coverage is **partial**: worker usage limits interrupted
exhaustive inventory review. This is not an exhaustive security clearance.
All original artifacts remain unchanged in:
`/Users/parth/.codex/state/plugins/codex-security/scans/cmu-student-program-scheduler/79370bfa1de2c863a59b6e74784d3e865b5025dc_20261011T180651Z_2ixho7jj/`
(`coverage.json`, `findings.json`, `scan-manifest.json`, `report.md`, `exports/results.sarif`, `threatmodel.md`).

### SEC-06 — spreadsheet coordinates, closed locally (2026-10-11)

Finding `csf_e0acb5ef94e3ef69ff573b8d`, rule `xlsx.coordinate-allocation`.
The cell walker rejects columns beyond 200 and invalid/oversized row references before any callback can allocate
header arrays. Parsed row count is limited to 50001 including the header.
Passed before moving on: `node --test src/lib/xlsx.test.mjs src/lib/upload-privacy.test.mjs` — 8 tests.
The regression rewrites ZIP XML references to ZZZZZZ1, GS1, A999999999, A0 and malformed text; each fails safely.
User verification [ ]: run the command; normal workbook dates and privacy stripping still pass.

### SEC-07 — scheduling workload, closed locally (2026-10-11)

Finding `csf_ebbb0dad94de8572d6a5f7a6`, rule `engine.demand-expansion`.
Shared limits cover JSON input, file validation and direct offline engine calls: 50000 students/sections,
100 programs, 100 core courses per program, 20 meetings per section, and 100000 aggregate student-course
requests (conservative, before exemptions). Limits are checked without constructing the Cartesian product.
Passed before moving on: Python security regressions, web API and workflow suites — 63 tests.
A compact 10000×10000 request is rejected; a 1001×100 request fails before required_courses is invoked;
the 100000-request boundary remains accepted. File validation reports the same limit as an error.
User verification [ ]: run `.venv/bin/python -m pytest -q tests/test_security_regressions.py -k demand`.

### SEC-08 — offline access gate, closed locally (2026-10-11)

Finding `csf_b78d81585be35d4e1747b3ad`, rule `offline.network-access`.
Project Streamlit configuration and README launch command bind to 127.0.0.1. The app fails closed before history
or tabs if no password is configured and the effective address is not loopback, including cached authenticated
sessions. Intentional network use still requires the configured password.
Passed before moving on: `.venv/bin/python -m pytest -q tests/test_app.py` — 8 tests, including four unsafe binds,
wrong/correct network passwords, normal local scheduling and formula-safe CSV downloads.
User verification [ ]: normal README launch works; launching with --server.address 0.0.0.0 and no password
shows the blocking message and no History tab.

### External state inspected, not changed (2026-10-11)

Production still points at the older main revision `68e57ba`; its existing ALLOWED_EMAILS contains no domain-wide
entries. SUPER_ADMIN_EMAILS has exact addresses and REAL_DATA_APPROVED is 0, but SIGNIN_AUDIT_KEY is missing.
Keep the old allowlist until the newer authorization code is deployed. Deployment Protection remains
`all_except_custom_domains`; PR #83 remains open. These are release follow-ups, not locally completed fixes.

### Final combined verification after SEC-05–08 — 2026-10-11

- Full Python suite: **143 passed**, including the 607-student/seven-program scale regression.
- All JavaScript tests: **35 passed** (32 library/upload tests plus 3 results tests).
- Lint, typecheck, production build and `git diff --check`: **passed**.
- Full npm audit, including developer dependencies: **0 vulnerabilities**.
- Restarted Auth/Firestore/Python/Next locally after exporting and re-importing emulator state.
- Browser walkthrough: **42 steps passed** against the updated code. The actual CSV-to-XLSX student and re-import
  fixtures now contain alternate-ID sentinels; neither sentinel survives the actual browser POST body.
- Synthetic term **Spring 2001 e2e 202610111934** and its archived guards term remain in local History.

Reproduce: `.venv/bin/python -m pytest -q`; `node --test "src/**/*.test.mjs"`; `npm run lint`;
`npm run typecheck`; `npm run build`; `npm audit`; with the local emulator stack running,
`FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm run e2e`.

User verification [ ]: review SEC-05–08 above and the synthetic term in local History. These local results do not
close the partial-scan coverage gap or external deployment/Figma/approval follow-ups. No production settings,
production data, remote PR state or remote branch were changed during SEC-05–08 remediation.

### AUTH-02 / UI-01 — staff sign-in and local test accounts (2026-10-11)

Replaced the promotional sign-in layout with a compact staff entrance. Emulator mode explicitly says
“Local test workspace” and “Choose a test account”; hosted mode retains “Continue with Google”.
Removed 31 historical local probe accounts after a mode-0600 backup at
`/tmp/cmu-scheduler-auth-probes-backup.json`. The three seeded demo identities remain.
Browser tests now delete only the temporary Auth users they create, including on failure, while retaining term
history. Full 42-step workflow passed on the new entrance; cleanup removed five temporary accounts successfully.
Lint and typecheck passed. User verification [ ]: local sign-in shows the test explanation and the short chooser.

### UI-02 — separate portfolio showcase, closed locally (2026-10-11)

Added `/showcase` outside the authenticated staff workspace. It describes the team project and implemented
workflow, uses a static illustrative timetable, and identifies rollout/real-data approval as pending. No private
meeting notes, student records, or invented impact metrics are included. The school sign-in page has no marketing
section or showcase promotion. The public case study has an explicit staff sign-in link.

Passed: lint, typecheck, build; browser checks at 1440px and 390px for both `/signin` and `/showcase`, no horizontal
overflow or browser exceptions, data-handling toggle and section navigation work. The actual popup contains only
Scheduling Lead, Team Admin and Team Editor. Screenshots: `docs/screens/signin.png`, `signin-mobile.png`,
`showcase.png`, `showcase-mobile.png`. User verification [ ]: review both routes on desktop and mobile.

Direction rechecked against Supernormal on 2026-10-11: client meeting `JWhba0vM` (2026-09-29) and project-management
meeting `bQhA0Vj3` (2026-10-06). The client notes call for BIDA-first, then MISM, manual adjustments, program exports,
re-import and history; management guidance prioritizes one reliable workflow and simple client communication.

### FIREBASE-01 — live readiness checked (2026-10-11)

Live project cmu-scheduler is ACTIVE. Google provider is enabled with a client ID; the production domain is
in authorizedDomains. Firestore (default) is Native in nam5, with deployed deny-all browser rules.
Vercel project/authDomain match Firebase; emulator variables are absent and REAL_DATA_APPROVED=0.
Added and read-back verified a sensitive SIGNIN_AUDIT_KEY for production and preview; it applies to future
 deployments. Actual real-Google login on the new hosted revision remains a post-deployment check.

### UI-03 — real-browser walkthrough finding (2026-10-11)

Clicked through Chrome's actual chooser as Scheduling Lead. Only three demo identities are shown and login reaches
the dashboard. Found an unsupported July 20 appointment countdown (26,580 days for an old 2099 test term).
Removed the invented date and project milestones from staff Key dates; usual June/July timing is labeled as such,
and advisor appointments say To confirm. Reloaded the actual dashboard and verified the countdown is absent.
User verification [ ]. UI-04 remains open: historical test terms clutter the chooser/default dashboard; preserve
history while designing a cleaner demo/test separation. Broader unscripted clicking walkthrough remains ongoing.

### SEC-09 — school First/Last headers, closed locally (2026-10-11)

The supplied master uses `First` and `Last`; the privacy cleaner previously missed both. Added these aliases,
Surname and Given Name in browser and Python cleaners. Regression checks confirm duplicate names retain three
separate student IDs while names are removed before submission. Focused browser-preparation tests 9/9 and
Python security tests 24/24 pass. User verification [ ]: choose the school identity test copy and inspect the
removed-column summary before upload. Hosted verification is pending the new preview.

### DATA-01 — identity-only school acceptance copy (2026-10-11)

`scripts/prepare-school-test-data.py` creates a separate copy, refusing populated identity columns or overwrites.
Local verified output: `real_data/school-acceptance-20261011-v2/`. 666 students, 666 unique synthetic IDs,
1,998 identity cells filled, repeated first names, last names and full names. Original workbooks remain untouched.
Verification compares every non-identity Students XML byte, all other ZIP entries, all non-identity cell values,
and hashes of the other three workbooks. `verification.json` accompanies the ignored local files.
An initial preparation attempt failed its preservation assertion; that intermediate directory is explicitly marked
DO-NOT-USE. Only v2 passed. No source workbook or generated student-level copy is committed.

### ACCEPT-01 — all-school workbook workflow, OPEN

Source coverage: 666 students across 18 track codes, 452 master course rows, 409 EXEMPT cells, conflict-sheet
review sessions, curriculum alternatives and room capacities. The current five-table upload does not yet
interpret the four original school workbooks as a complete bundle. It must not infer that alternatives are all
required, discard embedded exemptions, or silently drop review meetings. Saturday is unsupported by the current
engine/store/grid. Full scheduling acceptance is NOT passed. Preserve school facts and expose unresolved
curriculum choices rather than manufacturing requirements to obtain a green run.

Progress (2026-10-13): engine export `conflict_sheets.xlsx` emits school-layout tabs (Course No…Review End Time)
with shared fills for overlapping sections; Exports UI download wired.

Progress (2026-10-13 b): `scheduler/school_bundle.py` + CLI `school-bundle` + engine op `school_bundle` parse
Conflict Sheets (reviews → second meeting rows; TBA skipped with warning; OR labels recorded), Curriculum map
(definite single-course cores only; multi-course / `or` / `;` cells → `unresolved_choices`, never auto-required),
and Room capacity. Local acceptance copy: sections/programs/rooms CSVs + meta JSON. Full Upload UI drop-zone and
Master-sheet student/EXEMPT ingest remain open — do not mark ACCEPT-01 passed.

Progress (2026-10-13 c): Source folder `~/Downloads/95891 Project` verified — Conflict/Curriculum/Rooms byte-identical
to acceptance copy; Master has blank identity columns + 666 track rows / 3709 placements / 409 EXEMPT. Prepared
`real_data/school-acceptance-20261013/` (synthetic IDs only). Master ingest now emits students.csv + exemptions.csv
(track→program map; blank IDs → synthetic placeholders). Full bundle from Downloads: 122 sections, 666 students,
409 exemptions, 14 unresolved choices. This Master cohort has no BIDA students; Conflict Sheets + curriculum still
include BIDA in the same format used for every other track — parsers are format-generic, not BIDA-required.
Upload UI: School workbooks panel + **Convert on Upload** calls engine `school_bundle`, fills sections/programs/
students/exemptions slots, surfaces unresolved/OR/TBA/synthetic-ID warnings, then re-validates. ACCEPT-01 not passed
(OR choices still human; Saturday unsupported; full scheduling green not claimed).

### AUTH-03 — hosted Google and synthetic workflow VERIFIED; full school acceptance OPEN

Earlier popup-blocked and server-500 failures are retained below as history. After AUTH-05 deployment, the real
CMU Google session opens the stable production app. Created `TEST hosted acceptance 2026-10-11`, uploaded all five
synthetic CSV files through the built-in browser, received zero validation errors/warnings, saved inputs, and ran
BIDA + MISM for 330 students. Run #1 persisted after page reload: 1,586/1,590 requests placed, zero independently
checked time conflicts, zero over-capacity sections, max section spread 1. Four intentionally conflicting bootcamp/AI
requests remain unplaced with explicit reasons; 25 long days and average mini imbalance 3.5 remain soft outcomes.
This verifies the synthetic hosted workflow, not complete original-school-workbook scheduling (ACCEPT-01).
Evidence: `docs/screens/hosted-google-dashboard.png`, `docs/screens/hosted-synthetic-run.png`. User verification [ ].

### UI-05 — new-term setup, closed locally (2026-10-11)

Actual Chrome clicks exposed year 2100 and automatic copying from historical probe terms. New terms now default
 to next calendar year (bounded to 2100), explicitly start empty, and use Create term and upload files (historical: the button now reads **Create term and open Upload**).
Creation waits for the refreshed terms list before selecting the new term and navigating to Upload. A first
walkthrough exposed stale selection; fixed and retested with `New term verified 20261011` in local emulators.
Verified selected new term, anonymized mode, empty file cards, required program input and disabled Continue.
Upload guidance describes supported table layout, unique IDs, exemptions and the original workbook limitation.
E2E script updated for direct navigation. User verification [ ]: create a term and confirm its name on Upload.

### DATA-02 — weekend meetings

Added Saturday/Sunday to day parsing, engine JSON validation, stored dataset validation and timetable geometry.
Timetable adds weekend columns when present. Regression checks preserve Saturday review meetings through JSON
round-trip and detect overlaps. Focused parsing tests 38/38; timetable tests 7/7; typecheck passed.
Real-browser weekend grid acceptance remains open; full school bundle import remains ACCEPT-01, open.

### DEPLOY-01 — branch preview versus stable production URL

Commit 1fcb965 built READY on preview `cmu-scheduler-8z4k1mmxo-parthd25s-projects.vercel.app`.
Authorized that exact hostname in Firebase while retaining all existing domains. Its hosted sign-in renders correctly;
Google popup remains blocked during automated clicks. The stable cmu-scheduler-pi.vercel.app alias serves production,
so a feature-branch push alone does not update that alias. User requested the stable URL for acceptance testing.

DEPLOY-01 update: promotion returned HTTP 422. Rebuilt the same 38786f5 revision with target production;
`dpl_5qG3VBA3X3qrFVWVeV7FhxZ88ekG` reached READY. Reloaded https://cmu-scheduler-pi.vercel.app and visibly
confirmed the new compact `/signin` entrance. Saved `docs/screens/signin-live.png`. Production code is 38786f5.
Local final checks: lint/typecheck/build pass, Python 146/146, JavaScript 34/34. Real Google login remains pending.

### UI-06 — paste course exemptions

Removed the requested FERPA paragraph from Upload; server data-mode enforcement stays active.
Added one-course-at-a-time entry by number or unique exact course title. Whitespace splits IDs; repeated IDs for
one course are deduplicated. Subsequent course lists append to the existing generated CSV. Invalid IDs, ambiguous
course names and incompatible existing files fail without replacing the existing exemption file. A review list
shows each ID and course (first 200 displayed; all validated). Browser clicked 95-703 with spaces/newline/tab and
duplicate ID: 3 added; then 95-796: 2 added. Helper tests pass. Local evidence: screenshots/exemptions-paste.png.
User verification [ ]. EXCEL-01 remains OPEN: import/export must match the supplied master workbook layout;
current Assignments/report workbook is not equivalent. Do not mark full-school round-trip acceptance passed.
UI-06 checks: lint/typecheck and two helper tests pass; Chrome paste/add passed for two courses.
Default Turbopack build hit next/font import-map errors; `npm run build -- --webpack` passes. This change is local,
not deployed. Resolve default-build failure before publishing. The school-format Excel round trip remains unimplemented.

### DEPLOY-01 update — a466699 production verified
Pushed a466699e9ab5264756863375a6df7bb33cebbd04 on feat/hosted-workflow-ui.
Vercel preview dpl_CGXXjtLMRUx8WPKhfQfHYnCwsNHx reached READY.
Rebuilt that revision for production: dpl_CrtFw9q4oYzbRW1z1XSfQWwVYLCT reached READY
and owns cmu-scheduler-pi.vercel.app. Chrome opened the stable URL and reached the staff
Google sign-in page. This does not close AUTH-03: real Google sign-in remains unverified.

### EXCEL-01 update — original-layout export implemented; issue remains OPEN
Exports now accepts a browser-local original master template and updates Students course cells.
It preserves source section notation (95703 A or A), recognizes multiline seminar headers
including the leading zero-unit label, retains EXEMPT cells, and matches unique IDs rather
than names. Names, other worksheets, formatting and existing formulas remain in the copy;
no template content is uploaded. An export audit event is required before download.
Incomplete/mismatched placements fail rather than produce a partial master. Synthetic
exports have a DEMO filename; older versions of final runs remain DRAFT.

Verification: focused regression passes for duplicate full names with different IDs,
changed placements, zero-unit seminar headers, EXEMPT preservation, unchanged styles/formulas
and byte-identical non-Students archive parts. Replaying all 3,709 original placements
against the 666-student synthetic-identity school copy produced byte-identical uncompressed
workbook parts. This is a format round trip, not automatic school scheduling acceptance.
Lint, typecheck and webpack production build passed. Local export panel rendered in Chrome.
The existing working-copy download click displayed a success notice, but retrieving its
file through browser automation timed out. Selecting the new template was blocked by the
Chrome extension's disabled Allow access to file URLs permission; permission unchanged.
New-template download click validation remains pending. Same-format import/re-import and
full-school scheduling acceptance remain OPEN. User verification [ ].

### EXCEL-01 update — built-in browser download VERIFIED locally
Used Codex's built-in browser to select /tmp/cmu-browser-master.xlsx and click
Download in school Excel format. The app displayed “1602 placements downloaded in the
school master layout” and produced DEMO_DRAFT_school_master_authz_B_mv41cq0e_run1.xlsx.
Inspected the downloaded workbook with openpyxl: all 1,602 placements match the selected
run; 330 unique IDs remain separate despite all test names being Alex Chen. The other
worksheet, its formula and all other archive parts remain unchanged. Then selected a
template with a duplicate student ID and clicked Download: the form rejected it with
“Duplicate student ID in the master workbook.” The earlier Chrome file-selection blocker
is resolved by using the built-in browser. Screenshot: docs/screens/school-master-export-verified.png.
Same-format import/re-import and full-school scheduling acceptance remain OPEN.
User verification [ ].

### AUTH-04 — same-tab local test sign-in, VERIFIED locally
Added Use this tab instead to the emulator sign-in page, using Firebase's redirect SDK
and consuming the redirect result on return. This option is limited to emulator mode.
Clicked Sign out, Use this tab instead, then lead@example.edu in the Firebase chooser;
the same tab returned to the dashboard as Scheduling Lead. Hosted sign-in behavior is
unchanged; AUTH-03 still requires real Google authentication acceptance.

### DEPLOY-01 update — school-master export production revision
Production deployment dpl_4cwwTEN6WwPwtvA6RYs8CXAms4vz reached READY at revision
1da0693b9a309f2c890c3eb4bee5098eeeca328c and owns cmu-scheduler-pi.vercel.app.
AUTH-04 validation: lint and typecheck passed. The first webpack build stalled before
compilation and was stopped; a clean retry with NEXT_TELEMETRY_DISABLED=1 completed
successfully. This does not establish telemetry as the cause of the stall.

### AUTH-05 — hosted Google sign-in 500, FIXED and VERIFIED on production
Real Google authentication reached GET /api/me on production, but Vercel failed importing
firebase-admin/auth before request handling. Runtime logs identify ERR_REQUIRE_ESM:
jwks-rsa 4.1.0 synchronously loads ESM-only jose 6 while require(esm) is disabled.
Reproduced locally with node --no-experimental-require-module.

Added an idempotent, version/source-checked postinstall workaround that moves jose imports
to the async JWKS conversion and Passport callback paths. Kept the current dependency
versions and all token verification/access checks. Unknown upstream versions fail installation
and require review rather than silently modifying unfamiliar code. Remove the workaround
when auth0/node-jwks-rsa#507 is fixed upstream.

Verification: fresh npm ci applied the workaround, audit found zero vulnerabilities.
Regression runs in a child process with require(esm) disabled: Firebase Admin loads,
RSA JWKS keys convert, real signatures verify, tampered signatures fail, Passport callbacks
still select keys and reject malformed tokens, and Firebase rejects malformed ID tokens.
Hosted verification passed on revision c0555c69bda8ee810e5532900d9f63503efd4f0b, production deployment
`dpl_CYKgE3PD1nZaN9BKAki34rbxyMPn`, stable URL https://cmu-scheduler-pi.vercel.app/.
Unauthenticated /api/me returns 401; the saved real Google session loads the dashboard and Firebase terms,
and creates/saves/runs a new synthetic term successfully. User verification [ ].
AUTH-05 local checks: all 38 JavaScript tests, lint, typecheck and webpack production build pass.

UI-05 hosted verification (2026-10-11): New term defaults to start empty; explicitly selected synthetic mode,
created `TEST hosted acceptance 2026-10-11`, and reached Upload with that term selected. Five-file bulk upload
auto-sorted the slots; all inputs validated and Continue navigated to Run with the saved versions.
The labelled test term and draft run remain available for user inspection; existing terms were preserved.

### QUAL-01 — reduce days over eight hours; local and production VERIFIED

Added a deterministic, bounded post-placement pass that swaps unlocked same-course sections between in-scope
students. Swaps preserve section loads, capacity totals, assignment coverage and locks, create no conflicts,
reduce combined personal cost and cannot increase either student's count of long mini-days. Search is bounded
at three passes / 100,000 candidate checks; this is an improvement heuristic, not a promise of an optimal schedule.
On the exact hosted synthetic fixture (seed 20261011, BIDA 142 + MISM 188), long-day students fall from 25 to 0;
1,586 assignments / four unplaced requests and section counts are unchanged. Mini imbalance improves to 3.25.
Regression verifies deterministic results, zero conflicts, unchanged requests/loads, locks and out-of-scope MISM.
Old runs remain unchanged; creating a new run applies the new pass. User verification [ ].

### UI-06 — visible result explanations and class calendar; local and production clicks VERIFIED

Unplaced count and its caption now link directly to the exact student/course/blocker table, moved immediately
under the totals. Long-day count expands a table showing student, program, mini/day, first/last class, span and
sections. Verified both count links in the built-in browser on the existing local run, including an 8.8-hour span.
Class calendar is now a visible Results action. Calendar defaults to every program/class and filters by program,
course, section, mini or individual student. Local clicks filtered to 95-891 A (Mon/Wed 9:30–10:50), then changed
program to MISM and verified course/section filters reset. Screenshot: docs/screens/calendar-section-local.png.
Focused day-detail regression covers mini separation, gaps, exact threshold and weekends. User verification [ ].

Hosted QUAL-01/UI-06 verification: production deployment `dpl_DauZKPyxj4h3hxNmDHRfH4r5UFPp`, revision
`2db547d6e98e75765bb69baab63d01c53037126e`, stable alias cmu-scheduler-pi.vercel.app READY.
Using the real CMU Google session, clicked both detail counts on original Run #1: exact blockers and long-day
student times are visible. Created draft Run #2 labelled `Shorter days verification — same synthetic inputs`.
Actual hosted outcome: 330 students, 1,586/1,590 placed, 0 long-day students (was 25), 0 time conflicts,
0 over-capacity sections, spread 1, mini imbalance 3.3 displayed (3.25 raw). Old Run #1 remains in History.
Clicked Class calendar, verified all-program/all-course default, filtered 95-891 A and confirmed Monday
9:30–10:50. Screenshots: docs/screens/hosted-shorter-days.png and docs/screens/hosted-class-calendar.png.
Validation: all 147 Python tests and all 42 JavaScript tests pass; lint, typecheck, webpack production build pass.
Separate 607-student synthetic benchmark: zero long-day students, zero conflicts/capacity excess, 0.66 s locally.
User verification boxes remain unchecked. This is synthetic acceptance; original school import remains open.

### UI-07 — course alternatives together in a calendar row; local clicks verified

User clarified that the class inventory must not treat sections A/B/C of one course as simultaneous student
choices. All-classes view now uses a weekly course calendar: one row per course, weekday columns, every section
and its actual times/mini/seats listed together. Same-time alternatives share a time heading. Weekend columns
appear when needed, and untimed sections are named explicitly. No overlap conflict flag is added for alternatives.
One-student view retains the time grid of actual assignments; scheduling conflict rules remain unchanged.
Local built-in-browser verification: filtered 95-891, saw A/B/C on one row with correct Mon/Wed and Tue/Thu times,
then switched to One student and confirmed the course table is replaced by the student's time grid.
Evidence: docs/screens/course-row-calendar-local.png. Hosted retest pending. User verification [ ].

UI-07 hosted verification passed on production `dpl_97VUp6WpsaCJ5BnAwww6y2qSLMSG`, revision
`0113ace18d0854b51e93039f8b96cab0b1f2eddb`. The live default calendar contains all nine courses on nine rows.
Filtered 95-891 and verified sections A/B/C together in one weekly row, with correct days, minis, times and seats.
Screenshot: docs/screens/course-row-calendar-hosted.png. Local mini and single-section filters also passed.
Lint, typecheck and webpack production build pass. User verification [ ].

### UI-08 — Google Calendar-style timed events and clickable class details

Supersedes the UI-07 course-row list following the user's visual clarification. All-classes view now has weekday
columns, an hour rail, half-hour grid lines and colored events positioned by their real start/end times. Event
labels contain only class name, course number and section. Course hue and section shade stay stable across filters.
Same-course alternatives can overlap visually without adding any student-conflict flag; actual conflict checks
are unchanged. Clickable events open native modal details: all weekly meetings, mini, units, total filled/capacity,
this run's assigned count, other enrollments and available seats. Week repeats; no semester dates are invented.
Local actual clicks: 95-710 B shows Mon/Wed 9:30–10:50, 43/50 filled, 7 remaining. Enter opens the modal, Escape
closes it and returns focus. All-class selection exposes 81 timed event instances. Existing 7 timetable geometry
checks pass; lint, typecheck and webpack production build pass. Screenshots: calendar-events-local.png,
calendar-event-details-local.png under docs/screens. Hosted verification pending. User verification [ ].

UI-08 initial hosted event verification: revision 367f09bf9cc71c7b333399974a4c5984c76784ee, production
`dpl_6yvDY4has1zmf3K6LsrDk2uYTWyQ` READY. Real CMU session sees all 81 events; clicking 95-710 B returns
43/50 filled, 7 remaining, Mini 2 and the correct Mon/Wed meeting times. Captured hosted calendar and popup.
The all-class screenshot exposed overly narrow overlapping labels. Follow-up uses readable lane widths with
horizontal week scrolling; a Fit week checkbox provides the compact overview. Long titles clamp to two lines;
full text remains in accessible button labels, hover text and the popup. Local checkbox clicks verify widths
change from 400px/day to 130px/day and back. Lint, typecheck, webpack build pass after that refinement.

UI-08 final production VERIFIED: `dpl_5SxRCHwSN7tnuEerdQ79mZbUaDwj` READY at stable alias,
revision `2a493ef1aca2792b58a32b841cd28b7f644c8adb`. Real browser clicks confirm readable 400px day columns,
Fit week switches to 130px, and switching back restores readable columns. Filtered Economic Analysis and
clicked Section B again: correct meetings, Mini 2, 6 units, 43/50 filled, 7 available.
All 81 event instances remain visible through the weekly grid's scroll/filter controls. Left all classes open.
Final screenshots: docs/screens/calendar-events-hosted.png, calendar-all-events-hosted.png and
calendar-event-details-hosted.png. UI-07 list layout superseded; scheduling data/rules unchanged. User verification [ ].

## UI09 — Withdrawn (Oct 2026)

UI09 stored an optional gender column. Erin dropped the policy it was meant for, so this was removed entirely:
a gender column in an upload is ignored, and nothing about gender is stored, exported or shown.

## UI10 — Calendar paper layout (2026-10-12)

Print uses a dedicated landscape calendar layout, fixed paper height, full week width, all hours, no scroll
clipping, no navigation or buttons. The print includes term/filter heading, run number, DRAFT/FINAL,
data-mode stamp and mini selection. Smaller-overlap selections use larger type. Browser Print was clicked
and the native print dialog canceled without sending a physical print job.

Actual Chromium PDF output verified for all classes and for filtered Economic Analysis:
- A4 landscape: one page, 841.92 × 595.92 points (297 × 210 mm).
- US Letter landscape: one page, 792 × 612 points (11 × 8.5 inches).
- All five day headings, draft/data stamps and 8 AM–8 PM range present; PDFs rendered and visually inspected.

Evidence: `docs/screens/calendar-a4.pdf`, `calendar-letter.pdf`, `calendar-course-letter.pdf` and matching PNGs.
Dense all-course overviews require small text and may truncate long event titles; use the course/section
filters for readable handouts. No claim of identical physical printer output: browser paper size, margins,
scale and printer settings can override CSS. Reports also repeat table headers, keep rows together and
remove scroll clipping; large rosters intentionally span pages.

## UI11 — Program-wide usability follow-through (OPEN)

Keep separate from the closed calendar work so the remaining checks are verifiable:
- Actual paper/PDF checks for student calendars, results, student adjustment, history/audit and exports,
  including long rosters, weekend/untimed classes, long course names and empty states.
- New-term → upload → map → schedule → review → export → re-import acceptance using the school's complete
  original multi-sheet format remains OPEN (see prior issue entries); do not relabel synthetic acceptance
  as completed school-data acceptance.
- Mobile widths, keyboard navigation, duplicate-name/distinct-ID fixtures, stale edit recovery and failed
  download/retry behavior remain part of the next end-to-end pass; preserve existing issue evidence.

UI09/UI10 validation snapshot: 149 Python tests and 44 JavaScript tests passed; lint, typecheck and webpack
production build passed. Browser evidence and PDF geometry checks above were run locally before pushing.

UI10 additional local paper checks: the individual student calendar also fits on one Letter landscape page
(`student-calendar-letter.pdf` and PNG). Results is a full five-page report for this fixture: all eight
courses and their sections, totals, provenance and warnings present; table headers repeat and no rows are
cut at page boundaries. A trial change to the results grid did not reduce pagination and was discarded;
we do not claim every report fits one page. `results-letter.pdf` preserves the complete output.

### UI10 hosted acceptance — verified 2026-10-12

Stable production alias `https://cmu-scheduler-pi.vercel.app/` is READY on code `34c741d76ace175113d833e7ec99c8e172f227e7`,
deployment `dpl_94j6mr34QwYVgAJ2Q3vn6HusCVgV`. Earlier main feature deployment `e97afef` also passed its build.
GitHub's Vercel connection briefly returned a secondary rate limit; after waiting, the deployment succeeded.

Used the existing real CMU Google session, role SUPER ADMIN. Created isolated synthetic term
`TEST print 2026-10-12` using History → New term → Create term and upload files (historical name; now **Create term and open Upload**). Uploaded all five
synthetic CSVs through the bulk file chooser; two Alex Chen rows have different generated IDs. Browser
removed first_name/last_name and showed zero validation errors/warnings.
Saved to real Firestore, reloaded Run (clearing transient upload memory), then clicked Run scheduler.
Run #1: 320 students, 1,543/1,543 requests placed, zero conflicts, zero over-capacity sections, zero long-day
students, max section spread 1, mean mini imbalance 3.3. It remains a draft; no school originals were modified.

Navigated to Calendar after reload and clicked Economic Analysis B: 45/53 seats, 8 remaining. Hosted A4 and Letter PDFs each have one
landscape page, all weekday headings, draft/data stamps and selected course; see `calendar-hosted-a4.pdf`
and `calendar-hosted-letter.pdf` with matching PNGs.

Downloaded the working XLSX and CSV through actual buttons. Checked XLSX Assignments (1,543 rows) and
Students (320 distinct IDs). No email columns exported. Re-imported that XLSX
through the live file chooser: 1,543 unchanged rows, zero changes/rejections, zero omitted students;
Apply 0 correctly disabled. No unnecessary run was created.

Remaining program-wide checks stay OPEN in UI11. This proves the supported synthetic five-table workflow,
not the pending original multi-sheet school workbook acceptance.

