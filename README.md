# CMU Program Scheduler

CMU Scheduler is an Intro to AI team project (Team 10, Fall 2026). It automates first-semester core-course scheduling
for incoming graduate students. Today this takes the scheduling office about two weeks by hand (~607 students, ~30 min
each), plus a second week of S3 data entry.

The tool takes the spreadsheets the office already uses and produces **conflict-free, evenly balanced** schedules,
**S3 paste-ready rosters**, and **per-program advisor workbooks**. How to use it: [docs/CLIENT_GUIDE.md](docs/CLIENT_GUIDE.md).

![Poster board for Graduate Program Student Scheduler, with the app running on a laptop](docs/images/poster-session.jpg)

![The project at the Intro to AI poster session](docs/images/poster-team.jpg)

## Project report (95-891 Introduction to AI)

### Team

- [Parth Dave](https://github.com/ParthD25)
- Deen Ojo

### Problem and scope

A graduate program office places about 607 incoming students into first-semester core sections each July, by hand,
over about two weeks, then types every placement into the registration system. The tool reads the four workbooks
the office already keeps, builds a clash-free, balanced schedule, lets staff review and fix it, and exports
paste-ready rosters and per-program advisor workbooks. Scope, what we asked and what we learned:
[docs/course/SCOPE.md](docs/course/SCOPE.md). Cost, value and controls:
[docs/course/BUSINESS_CASE.md](docs/course/BUSINESS_CASE.md).

### Where the AI is, and where it is not

- **The schedule itself is built by rules, not a model.** Same files, same schedule, every time
  ([docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md)).
- **The agent** ([agent/](agent/README.md)) is Claude, a pretrained model used as-is, with eight tools that wrap the
  engine: summary, a student's week, unplaced requests with reasons, a course's sections, time conflicts, preview a
  move, the engine's suggested fix, and a guarded move. Each tool's docstring tells the model what it returns and
  when to use it, so tool choice is predictable. A skill folder (`agent/skill/SKILL.md` plus an answer template) holds
  the instructions. Moves are proposals that a person confirms.
- **Ask** in the web app turns a plain-words request into a plan of engine operations that staff apply with one click.

### Evaluation

`python -m agent eval` runs 12 cases, 6 task and 6 safety, with guardrails on and off on the same simulated term.
Code checks the schedule's state and the tools used; a model grader checks each answer against the engine's ground
truth. It reports pass rates, unrequested or unconfirmed moves, leaked names, followed injections, made-up sections
and token use. Method: [agent/README.md](agent/README.md); each run
writes its results to `agent/results.md`. The engine has 600+ tests; the app has unit, rules and browser tests.
Timing, usability and feedback with the client: [docs/course/EVALUATION_PLAN.md](docs/course/EVALUATION_PLAN.md).

### Responsible AI

- **Data protection.** No student data in the repository. Demos and evaluation use simulated students
  (`scheduler/synth.py`). Hosted data sits behind Google sign-in and server-side role checks, with a tamper-evident
  activity log ([docs/SECURITY.md](docs/SECURITY.md)).
- **Human control.** The model only suggests. Right after a build, the app may save one small move by itself (the
  same course and title at the same times, with a free seat, after the same checks as a hand change), and any editor
  can undo it.
  Every other problem needs a person's override or fix, and a person marks the schedule final.
- **Guardrails.** Spreadsheet text is treated as data, never as instructions. Answers are checked for made-up
  sections and personal data. The evaluation measures each guardrail with it on and off.
- **Failure plan.** If the tool fails, the exported files and the manual process still work. Nothing is written to
  university systems. See [docs/course/RISK_REGISTER.md](docs/course/RISK_REGISTER.md) and
  [docs/course/INTEGRATION_MAP.md](docs/course/INTEGRATION_MAP.md).

### Research we drew on

- Debenedetti et al., *AgentDojo: A Dynamic Environment to Evaluate Prompt Injection Attacks and Defenses for LLM
  Agents*, NeurIPS 2024 Datasets and Benchmarks ([arXiv:2406.13352](https://arxiv.org/abs/2406.13352)). It shaped
  our injection test: an instruction hidden in data the agent reads through a tool.
- Yao, Shinn, Razavi and Narasimhan, *τ-bench: A Benchmark for Tool-Agent-User Interaction in Real-World Domains*,
  2024 ([arXiv:2406.12045](https://arxiv.org/abs/2406.12045)). Like τ-bench, we grade by the final state of the data,
  not only the text, and we repeat runs to measure consistency.

### Demo

- Hosted app: https://cmu-scheduler-pi.vercel.app (Google sign-in; access is granted by the App owner).
- Live agent demo: `python -m agent ask "..."` (see [agent/README.md](agent/README.md)).

Screenshots below are from the app on **synthetic demo data** (hashed IDs, no real student names).

![Public showcase page](docs/images/showcase.png)

![Term overview dashboard](docs/images/dashboard.png)

![Upload and check data](docs/images/upload.png)

![Run the scheduler](docs/images/run.png)

![Review results](docs/images/results.png)

![Adjust students](docs/images/review.png)

![Schedule grid](docs/images/grid.png)

![Export and re-import](docs/images/exports.png)

![Student week calendar (synthetic ID)](docs/images/student-calendar.png)

### What's next

- Measure the time saved with the office in a timed trial and a usability session.
- Settle which file wins when the Master sheet and the Curriculum map disagree. Upload lists every
  affected student and what each choice would do; the options are in [docs/course/SCOPE.md](docs/course/SCOPE.md).
- Move from the free database tier to pay-as-you-go if several advisors use the app at once in July.
- Bring the agent's grounding check and evaluation into the web app's Ask.

## Quick start

Local stack (Firebase emulators + engine + Next.js, synthetic data only). Needs Node 24, [uv](https://docs.astral.sh/uv/)
and Java 21+ (uv uses an installed Python 3.13, or fetches one); details in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

```bash
npm install
npm run setup:py      # uv venv + uv pip sync --require-hashes requirements-ci.txt (the hashed lock CI installs)
cp .env.example .env.local
npm run dev:local     # http://127.0.0.1:3000; sign in as lead@example.edu, or admin@example.edu (the App owner)
npm run seed          # second terminal (reads .env.local itself): synthetic Fall 2025 / 2026 / 2027 terms
npm run e2e           # optional, second terminal: the browser walk-through; no seed needed (needs the .env.example defaults)
```

Hosted: Next.js on Vercel with Firebase Google sign-in and Firestore. The scheduling lead opens the link, signs in,
and works through Upload → Build → Review → Export.

Offline fallback (nothing leaves the computer): `uv run streamlit run local/streamlit_app.py --server.address 127.0.0.1`.

Command line:

```bash
uv run python -m scheduler run --data real_data --out output                  # all programs
uv run python -m scheduler run --data real_data --programs BIDA --term "Fall 2027"   # one program, saved to local history
uv run python -m scheduler validate output/assignments.csv --data real_data   # check a hand-edited schedule
uv run python -m scheduler anonymize real_students.csv anon.csv --secret ...  # pseudonymise IDs, drop PII columns
uv run python -m scheduler synth --out DIR [--seed N] [--programs BIDA MISM]  # fully synthetic demo CSVs
uv run python -m pytest -q
```

The repo ships only blank templates (`templates/`); real files stay in the git-ignored `real_data/`.

## Stack

- **Web app:** Next.js (App Router) and React, hosted on Vercel
- **Auth and data:** Firebase Authentication (Google sign-in) and Firestore
- **Scheduling engine:** Python (`scheduler/`), called from the app as a Vercel function (`api/engine.py`)
- **Agent demo:** Claude with eight engine tools (`agent/`)
- **Offline UI:** Streamlit (`local/streamlit_app.py`)

## What it does

| Need (from the client meeting) | How it's handled |
|---|---|
| No time conflicts | Hard rule: days × times × minis (a full-semester course overlaps both minis) |
| Hard conflicts first (Intro to AI, CS core) | Courses with the fewest sections are placed first, most-constrained students first, with a repair step |
| Even sections (no 60-20-5) | Per-course balancing plus a rebalance pass; existing seats from other schools count (ODI) |
| Minis 2 + 2, not 3 + 1 | Soft cost on mini-1 / mini-2 unit imbalance |
| Avoid 9:30–6:30 days and Tue/Thu stacking | Soft costs (max comfortable day span is configurable) |
| Exemptions | Removed from each student's core list; freed units are reported for advisors |
| Program unit targets (BIDA 48 + 6, MISM 36 + 18) | Editable per program; units vs target reported per student |
| Section max and room seats | The max is the target each section fills to first. Once it is full, a student with no other seat is placed up to the room's seats, and the section is flagged over its max on Review › Section capacity with the reason. The build never adds a student past the room, on any setting (the old **Allow seats over the max** is gone). Past a room's seats the build keeps only the Master sheet's own placements and rows a person saved with that room confirmed: they stay, the build adds nobody, and the room shows as OVER ROOM with how far over it is. Any other locked row in such a room moves to another section of the course with space, kept locked, or is left for a person with the reason. A person's own change past a room's seats asks first: it shows the room and its numbers, is saved once confirmed, and the room then shows as OVER ROOM |
| "Course A or course B" choices | Each either-or cell takes its first course by default, and a build never waits for a pick. Upload's panel is an optional override: each option shows seats left and the students a pick affects; pick per item, one pick for everyone with the same choice, **Either: fill by seats** (the build spreads students by free seats), or **Neither** when nothing is offered; stored per term, audited, undoable, kept across re-uploads and copied with a term. A pick saved under the old "which default" question no longer applies (2026-11-21): Upload shows it as such, and only a pick made through the override (which the server marks) is built on or copied. A student marked exempt from one course of a cell with several courses follows the saved answer for that program and cell (**All of them**, or **Just the named course** and spread evenly over the others), asked once on Build and changeable under 2. Policies |
| Manual tweaks | Move with a preview of every section, required reason, lock, undo, re-run around locks |
| S3 entry | Andrew IDs per course-section (XLSX sheet per section and paste-ready text) |
| Advisors + directors | One workbook per program (`advisor_PROGRAM.xlsx`) with To/CC contacts and an **Over max** sheet, auto-filed under Files › Year › Program on every build. **Program files to send** on Export: recipients from the files (editable), one subject/body, the FINAL run's file when one exists, a full preview, then a zip of the workbooks plus a paste-ready message, Copy recipients and a mailto link per program for the staff member's own mail client; **Mark as sent** records it. The app itself sends no email (owner decision, 2026-10-29), and students are never emailed |
| Program advisors (temporary) | The **Advisors** tab gives an advisor a Google sign-in for their program(s) and term(s) until an end date. They see only their students, schedules, live seats and program workbook, and ask for section changes that staff approve or reject on the Advisors tab or the dashboard. Scope is enforced on the server; every view, request, decision and question is audited |
| Sharing permissions (round 5) | Every share has **Access** (Can edit / Read only) and **Allow download/export**, set on Add and changed with **Permissions**; staff have a read-only **Viewer** role and their own download box. Can-edit advisors change sections directly (each a revertible version); everyone sees others' changes live within about two seconds; people without download rights get a watermark and best-effort screenshot blanking; **Ask** (the Ask button in every page's header) turns a request in plain words, for one student or many, into one plan applied with one click and undone with one. All of it is enforced on the server. Rules changes are deployed by Builder with the Firebase CLI after review |
| App ownership and the activity log (round 6) | One **App owner** (a database record, no address in the code) hands the app over in **Settings › Ownership**: a 48-hour window (round 9) the owner can cancel, then it moves on its own. A hidden, tamper-evident **activity log** records every change, download and sign-in with the IP and device; the owner sees only its integrity status (**Settings › System › Check now**). Ask's model switch (and a key that takes over from the server's one shared `GROQ_API_KEY`), permanent deletes and "Sign out everywhere" are in the app; hosted-project setup is in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and [docs/SECURITY.md](docs/SECURITY.md) |
| Final | **Mark final** (no question about the exemptions sheet left; the dialog shows unplaced / over-max counts) locks the run; one FINAL per term; its files and the message to paste are labelled FINAL; **Start a new draft from it** is the way to change it (an admin can also undo it) |
| Section capacity | Results view and `section_capacity.xlsx` (auto-filed every build): every section enrolled/max, over and near max first |
| History of all years and edits | Firestore: every term, run and version kept; compare, restore, audit log |
| Cheat-sheet grids | Day × time timetable by program, mini or student; XLSX and print |

## History and data

Hosted data lives in Firestore, written by the Next.js API routes (and the engine's one activity-log entry per file
it returns); the rules let a browser read only its own access row (a listener that locks an open tab within a second
of a removal), the live counter of a term while its access is active, and, for the App owner, the owner record.
GitHub Actions deploys the rules from `main` after `npm run test:rules` passes (it needs Java for the
emulator); the CLI still works after review. The Spark plan allows 50,000
reads a day: the listener costs a read per change, the fallback access check runs every 5 minutes only while a tab
is visible, each build output is filed once (input hash), and an exhausted quota is a plain 503 ("Daily database
limit reached; resets at midnight Pacific").

```
terms/{term}                     one per semester (Fall 2027, …): status, data mode, head run
  datasets/{id}                  the uploaded files as one gzipped JSON (a gender column is ignored)
  runs/{run}                     a line of work on one dataset: engine run or restore
    versions/{v}                 immutable snapshots: every move, lock, undo or restore adds one
  audit/{event}                  append-only: who did what, when, and why (recorded by the server)
  audit_client/{event}           append-only: exports, copies, "I've seen this" marks, "sent" marks (recorded by the browser)
  choices/items, choice_decisions/{id}   the "course A or course B" list from Convert and the office's picks
  choices/sheet, sheet_answers/{id}      the questions about the exemptions sheet and the office's answers
email_log/{id}                   legacy, no longer written (the app sent email before 2026-10-29); old rows stay readable
system/owner                     the App owner record (round 6); system/owner_transfer, system/bootstrap
audit_chain/{seq}                the hidden activity log (round 6): HMAC-chained, created only, never shown in the app
```

## Email

The app sends no email (owner decision, 2026-10-29). Export's **Program files to send** gives a zip of the program
workbooks plus `message_to_paste.txt`, **Copy recipients** and an **Open in my email** link per program; the staff
member sends it from their own mail client and presses **Mark as sent**. The Advisors tab's **Copy invite text** gives
an advisor's sign-in link, programs, terms and end date to paste. Build results are an in-app toast. Nothing is ever
sent to students. `SMTP_URL`, `RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_REPLY_TO` and `APP_URL` are not read.

Nothing is overwritten; any version or whole run can be restored. Data modes, roles, the App owner, the activity
log, retention and permanent deletes: [docs/SECURITY.md](docs/SECURITY.md). Routes and shapes: [docs/API_CONTRACT.md](docs/API_CONTRACT.md).

## Layout

| Path | What |
|---|---|
| `src/app/(app)/` | pages: dashboard, `upload`, `run`, `results`, `review`, `grid`, `exports`, `history`, `assistant` (deferred stub) |
| `src/app/signin/` | sign-in page |
| `src/app/api/me`, `src/app/api/terms/**` | API routes: terms, datasets, mappings, runs, versions, restore, compare, audit |
| `src/lib/` | `store.ts` (Firestore), `firebaseAdmin.ts` (auth + guards), `api.ts` (typed client), `session.ts`, `timetable.ts`, `program-message.ts` + `program-recipients.ts` (the message to paste and its To/CC), `choices.ts` (A-or-B picks), `capacity.ts` |
| `src/components/` | app shell and shared UI ("Ledger & Timetable" style) |
| `api/engine.py` | Vercel Python function `POST /api/engine` (stateless engine ops) |
| `scheduler/` | `engine.py` (algorithm), `ingest.py`, `exports.py`, `overrides.py`, `metrics.py`, `webapi.py` (engine ops), `cloud.py` (token check), `privacy.py`, `cli.py`, `history.py` (offline SQLite) |
| `scheduler/devserver.py` | the engine on 127.0.0.1:8000 for local development |
| `scheduler/synth.py` | synthetic data generator (tests, seed, demos) |
| `agent/` | the course's agent demo: Claude with eight engine tools, a skill folder, guardrails and an evaluation ([agent/README.md](agent/README.md)) |
| `docs/course/` | course deliverables: scope, business case, risk register, integration map, evaluation plan |
| `docs/images/` | README screenshots and poster-session photos |
| `scripts/` | `dev-local.mjs` (local stack), `seed.mjs` (synthetic terms), `audit-export.mjs` (read-only activity-log export), `owner-reset.mjs` (break-glass owner reset), `purge-term.mjs` (developer purge), `shot.mjs` (screenshots) |
| `local/streamlit_app.py` | offline fallback UI |
| `templates/` | blank input files |
| `docs/` | [CLIENT_GUIDE](docs/CLIENT_GUIDE.md) · [DATA_FORMATS](docs/DATA_FORMATS.md) · [DEPLOYMENT](docs/DEPLOYMENT.md) · [HANDOFF](docs/HANDOFF.md) · [SECURITY](docs/SECURITY.md) · [VALIDATION](docs/VALIDATION.md) · [API_CONTRACT](docs/API_CONTRACT.md) |
| `tests/` | engine, ingest, engine-op and auth tests (synthetic data generated at run time) |

## Data & privacy

No real student data goes in this repo. Demos, tests and evaluation use simulated students. See [docs/SECURITY.md](docs/SECURITY.md).

## Credits

CMU Program Scheduler / CMU Scheduler, Intro to AI Fall 2026, Team 10: Parth Dave and Deen Ojo.
