# Issue dispositions drafted 2026-10-31 (research only; nothing posted to GitHub yet)

Recommended action, what's missing, and a draft comment per issue. Verify against the final release commit before posting.

## #8 — keep-open

**Acceptance criteria:** (1) One reliable end-to-end workflow shipped; (2) validated on BIDA and MISM; (3) late-October checkpoint demo with the scheduling lead; (4) 12/3 poster presentation; (5) a validation plan that covers real-world constraints and access controls; sub-issues #40-#46, #51 closed.

**Evidence found:** Sub-issues 6 of 7 closed (#40 tests, #41 CI, #42 validation plan, #43 client guide, #44 checkpoint demo, #46, plus #51 build); #45 poster open. docs/VALIDATION.md has metrics, automated/edge-case checks and access/data-handling checks (#42). Local runs: agent/ offline suite 15 passed; memory notes record e2e 106/106 on the emulator and a synthetic baseline build. Round-2 audit notes #44 closed the checkpoint milestone, not hosted acceptance, and #69 says runnable CI is still to be restored.

**Missing:** #45 poster/12/3 presentation; VALIDATION.md step 4 (real anonymized BIDA and MISM pilot compared with the office's finished schedule) is not done, so it's only validated on synthetic/blank-ID data; step 5 timing/confusion record and the December success criteria ('minutes instead of days', lead works unaided) are unmeasured (#56, #61 open); hosted end-to-end acceptance (#117) and CI health (#69) are open.

**Draft comment:**

Keeping this epic open. Done: tests (#40), CI workflow (#41), validation plan (`docs/VALIDATION.md`, #42), client guide (#43), October checkpoint (#44) and the pilot build (#51).

Still to do:
- #45: poster and the 12/3 presentation (team)
- `docs/VALIDATION.md` step 4: an anonymized real-data run for BIDA and MISM, compared with the office's finished schedule. So far validation uses synthetic and blank-ID workbooks only, and real data waits on #80.
- Step 5 and the December success criteria: measured timing and a moderated walk-through with the scheduling lead (#56, #61). A plan is not a measurement.
- Hosted sign-in acceptance (#117) and CI health (#69)

Close after the 12/3 presentation and once these have recorded results on the release commit.

## #9 — keep-open

**Acceptance criteria:** Goal: get the real artifacts and decisions from the scheduling lead so the pilot runs on real (anonymized) data. Concretely: (1) sub-issues done (#47, #48, #49, #50); (2) real anonymized artifacts received and the pilot run on them; (3) requirement decisions signed off by the client.

**Evidence found:** Sub-issues 2 of 4 closed (#48 evening-class policy, #50 progress meeting scheduled); #47 and #49 open. Four office workbooks were received (outside repo). docs/HANDOFF.md 'Decisions still open for Parth and Erin' lists six unresolved decisions (retention/deletion, real-data/FERPA approval with no recorded approval, AI provider approval, Firebase plan, operator/Monitor credential holders, Conflict Sheets tab order). README.md still lists Master-vs-Curriculum precedence (#119) as open. docs/ISSUE_VERIFICATION.md FERPA-80: 'Intentionally gated... Keep REAL_DATA_APPROVED=0 until actual approval.' No client sign-off record in the repo.

**Missing:** #47 disposition, #49 requirement close-out, #80 written real-data/provider approval, #119 office precedence decision, the HANDOFF open decisions, and a real (anonymized) pilot run compared with the office's finished schedule (VALIDATION.md step 4). All require the client/institution, not code. Meeting summaries are context, not sign-off.

**Draft comment:**

Keeping this epic open. Done: #48, #50, and the office's four workbooks were received and are read by the upload flow.

Still open, all needing the scheduling lead or the institution:
- #47: confirm the follow-up request was sent, or close it as superseded
- #49: close out the remaining requirement questions one by one
- #80: written approval for real data and the AI provider (`REAL_DATA_APPROVED` stays off until then)
- #119: which file wins when the Master sheet and the Curriculum map disagree
- The six decisions listed in `docs/HANDOFF.md` ("Decisions still open")
- The real-data (anonymized) pilot in `docs/VALIDATION.md` step 4

Close when each of these has a recorded decision or approval.

## #45 — keep-open

**Acceptance criteria:** (1) The poster is built; (2) the scheduling lead is invited to the 12/3 presentation via a calendar invite; (implicit) the presentation takes place on 12/3.

**Evidence found:** None. git grep for 'poster', '12/3', 'December 3' across the repo returns no poster file or plan; no git commit mentions a poster or calendar invite; issue has 0 comments. Today is 2026-10-31, so the 12/3 event has not occurred. README 'Project report' section and docs/course/ exist but are not a poster.

**Missing:** Poster file (or link), evidence the calendar invite was sent to the scheduling lead, and the presentation itself on 12/3. Sending the invite is a person's action; code cannot do it.

**Draft comment:**

Still open. No poster artifact exists in the repository yet and there is no record of a calendar invite to the scheduling lead. The 12/3 date has not passed.

Remaining (team): build the poster (source material: the `README.md` project report section and `docs/course/`), send the scheduling lead a calendar invite for 12/3, and present. Close after the presentation, with a link to the poster and a note of the invite date.

## #47 — needs-owner-decision

**Acceptance criteria:** (1) A follow-up email was sent to the scheduling lead requesting: BIDA first-semester curriculum map, program cheat sheets, Tableau export (days/times/enrollments/room capacities), registration query, conflict sheet, anonymized master spreadsheet; (2) the same set for MISM.

**Evidence found:** No sent-email evidence anywhere: issue has 0 comments; git log (all branches) has no commit mentioning a follow-up email/pilot artifacts/#47; docs/VALIDATION.md step 4 still reads 'Real-data pilot (once anonymized files arrive, #47)'. Artifacts that were received exist only outside the repo (/Users/parth/Downloads/95891 Project: Conflict Sheets.xlsx, Curriculum map.xlsx, Master sheet.xlsx, Room capacity.xlsx, originals with blank IDs/names), and the app ingests those four workbook types (docs/CLIENT_GUIDE.md, docs/DATA_FORMATS.md). Receipt of files does not prove the requested email was sent.

**Missing:** Proof the email was sent (date/sender/recipient), or a team decision to supersede it. Of the requested list, no evidence of program cheat sheets, a Tableau export as such, or the registration query being received; no MISM-specific set distinguished. Audit (scheduler-round2-review.md) agrees: 'Artifacts received, but no evidence the requested email was sent.'

**Draft comment:**

Status check against the request in this issue.

Received and used: the office's Conflict Sheets, Curriculum map, Master sheet and Room capacity workbooks (IDs/names blank), which the upload flow reads (see `docs/CLIENT_GUIDE.md`, `docs/DATA_FORMATS.md`). These are kept outside the repository; development stays on synthetic data.

Not evidenced: that the follow-up email itself was sent, and receipt of the program cheat sheets, a Tableau export, the registration query, or a separate MISM set. `docs/VALIDATION.md` step 4 (real-data pilot) still waits on this.

Next step (team, @ParthD25): either record when the email was sent and what came back, or close this as superseded by the workbooks above and drop the remaining items. Not closing as completed without that record.

## #49 — keep-open

**Acceptance criteria:** Client answers recorded for each open question: (a) term volume and peak period; (b) output format (full timetable vs course plan); (c) hard rules: prerequisites, credit limits, track rules; (d) FT/PT and international factors; (e) a sample finished schedule and its inputs; (f) NDA/FERPA (check with Sarah and Tanvir); (g) success criteria for December; (h) other stakeholders/testers; (i) best contact and turnaround.

**Evidence found:** The 2026-10-25 issue comment (owner) says the preview's behavior answers (b) output format, part of (c) (no clashes, seat limits) and (g) (the Export page's 'Before you mark this run final' checklist as a working definition). It lists (a), prerequisites/credit/track rules, (d), (e), (f), (h) and (i) as still open. docs/SECURITY.md:904 still lists NDA/FERPA as pending with the client. docs/ISSUE_VERIFICATION.md:26 keeps REAL_DATA_APPROVED=0 until #80 approval. docs/course/SCOPE.md records some office answers (exemption source, meaning of 'even', A-or-B picks, room limits) with no dates or sources. The four workbooks in the additional directory are the office's file templates and filled synthetic samples, not a client-provided finished schedule with its inputs.

**Missing:** No dated client answer is recorded for any of (a), (c) prerequisites/credit limits/track rules, (d), (e), (f), (h), (i). For (b) and (g), what the tool does is the team's own working definition: code and owner comments cannot stand in for the client confirming the output format or the December success criteria. (f) depends on the institutional NDA/FERPA decision (#80), which only the office/university can give.

**Draft comment:**

Status check against base e5fee5a. Nothing here can be closed on code alone.

Working answers the tool now assumes, which still need the client to confirm:
- Output format: a full timetable per program, plus advisor workbooks and S3 rosters.
- Hard rules the engine enforces: no time clashes, seat limits.
- December success: the Export page's 'Before you mark this run final' checklist.

No client answer is recorded for:
- term volume and peak period
- prerequisites, credit limits, track rules (the engine has none today)
- FT/PT and international factors
- a sample finished schedule with its inputs
- NDA/FERPA (with Sarah and Tanvir; tied to #80; `REAL_DATA_APPROVED` stays 0)
- other stakeholders and testers
- best contact and turnaround

Suggested next step: a team member sends these as one short list to the scheduling office. Record each answer here with its date, and tick off answered questions one at a time. Leave NDA/FERPA to #80. Meeting summaries are useful context but don't count as answers. Neither do owner comments.

Who acts: the team sends the questions; the scheduling office and the university (for NDA/FERPA) answer.

On #52's evaluation: `python -m pytest -q agent` runs offline with no key (15 passed locally). It includes an end-to-end eval run with a stubbed model and stubbed grader. That checks the harness only, not model behavior. The measured guarded-vs-unguarded comparison (`python -m agent eval --repeats N`, which writes `agent/results.md`) needs Anthropic credentials and paid model calls for both the agent and the grader. No `agent/results.md` exists yet.

## #52 — keep-open

**Acceptance criteria:** One task per row of the instructor's 10/6 rubric slide: (1) problem statement and scope, (2) problem decomposition, (3) business case covering revenue, cost, risks and control, (4) an explainer of how the AI works and how it was trained, (5) risk register and failure plan (data, tool failure, hallucination), (6) deployment decision, (7) integration map, (8) usability test, (9) a baseline with measured time savings, (10) a feedback loop after the checkpoint. A later comment (2026-10-31) adds: measured evaluation output, course evidence mapping, team contributions and final presentation deliverables.

**Evidence found:** Checked at e5fee5a. Documents exist: docs/course/SCOPE.md (scope, decomposition, what we asked and learned), docs/course/BUSINESS_CASE.md, docs/course/RISK_REGISTER.md, docs/course/INTEGRATION_MAP.md, docs/DEPLOYMENT.md, and a README 'Project report' section ('Where the AI is', Responsible AI, two cited papers). agent/ has eight tools (tools.py), a skill (agent/skill/SKILL.md plus templates/answer.md), code guardrails (guardrails.py) and an evaluation harness (evaluate.py: 12 cases, guardrails on and off, code checks plus a model grader). I ran `env -u ANTHROPIC_API_KEY .venv/bin/python -m pytest -q -p no:cacheprovider agent` and got 15 passed in 4.2s (anthropic 2.3.0 installed). Commit 9a90ea9 says outright that 'the live evaluation needs an Anthropic key and has not been run.'

**Missing:** (a) No measured evaluation: agent/results.md does not exist, and no provider-backed guarded vs unguarded numbers are anywhere in the repo. (b) The README Team table is an empty row, so there are no member names or contributions. (c) #56 timing, #61 usability and #62 client/instructor feedback all have no results (see those issues). (d) No final poster or presentation (#45, Dec 3). (e) No document maps each rubric row to its evidence. What can run offline: `python -m pytest -q agent` runs all 15 tests with no key and no spend. One of them, test_eval_runs_end_to_end_offline, drives evaluate.main with a stub client and a stub judge that always passes. That only proves the harness and report are wired up; its numbers mean nothing. `python -m agent eval` has no offline or dry-run flag. It always builds anthropic.Anthropic() and uses the model grader, so every real run makes model calls: 24 agent runs per repeat, up to 12 tool rounds each, plus 24 grader calls. Warning: this shell has 3 ANTHROPIC_* variables set, so running `python -m agent eval` here would probably spend money. I did not run it. A real result needs an owner-approved key and budget.

**Draft comment:**

Status check at e5fee5a (read-only).

Done, with documents in the repo: scope and decomposition (docs/course/SCOPE.md), business case (docs/course/BUSINESS_CASE.md), risk register and failure plan (docs/course/RISK_REGISTER.md), integration map (docs/course/INTEGRATION_MAP.md), deployment (docs/DEPLOYMENT.md), how the AI works (README 'Project report' and docs/HOW_IT_WORKS.md), and the agent demo in agent/ (eight tools, skill, guardrails, eval harness). The 15 offline agent tests pass without a key (`python -m pytest -q agent`).

Still missing:
- No measured guarded/unguarded result yet. agent/results.md does not exist, and the live run has not happened (commit 9a90ea9 says so). The offline test uses a stub model and a stub grader that always passes, so it checks the plumbing, not quality. `python -m agent eval` always calls the model: 24 agent runs plus 24 grader calls per repeat. Owner: approve a key and a budget, then run `python -m agent eval --repeats 3` and commit agent/results.md.
- The README Team table is empty. Team: add names and contributions.
- Timing (#56), usability (#61) and client/instructor feedback (#62) have no results. These need sessions with the office.
- Final poster and presentation (#45, Dec 3).
- A short table mapping each rubric row to its evidence file.

Keeping this open.

## #53 — keep-open

**Acceptance criteria:** Epic with no checklist of its own. Its stated aims: (1) prove how close to optimal the engine is (#66, #64), (2) show it scales to all ~607 students, (3) harden the stack for real use (e.g. #69, #67).

**Evidence found:** Partial on hardening only: hashed Python locks (requirements-ci.txt, requirements.txt via uv), SHA-pinned Actions, .github/dependabot.yml (commit 003ea20). The engine runs on the 607-student synthetic term in agent/ offline tests (15 passed locally, no API key). No optimality evidence (#66, #64 not started). No recorded 607-student runtime or quality benchmark. #69 and #67 are still open.

**Missing:** Optimality proof or reporting (#66/#64); a measured 607-student scale result recorded against a commit; closure of the hardening children (#69 Ruff/CI, #67 profiling).

**Draft comment:**

Status check at e5fee5a. Hardening has partly landed: hashed uv locks for Python, SHA-pinned workflow actions and a Dependabot config (003ea20). The rest of #69 and #67 is still open. The optimality goals have not started: no lower bounds (#66), no CP-SAT benchmark (#64). There is no recorded 607-student runtime or quality measurement either. The engine does build the 607-student synthetic term in agent/'s offline tests, but no timing is recorded. Keep this open as the deferred research epic. It should not take priority over correctness and acceptance work. Next: the owner decides whether #64/#66 run after the pilot, and someone records one timed 607-student synthetic build on the release commit.

## #54 — keep-open

**Acceptance criteria:** (1) Concrete scope: user = scheduling lead; pain = week 1 conflict resolution plus week 2 S3 entry. (2) In scope: first-semester core, BIDA then MISM. (3) Out of scope: electives, Spring/CS alignment, writing to S3. (4) The questions asked and what was learned. Done when: (5) reviewed by the team AND (6) shared with the client.

**Evidence found:** docs/course/SCOPE.md (9a90ea9, on origin/main) covers criteria 1-4. User = scheduling lead. Week 1 conflict resolution and week 2 S3 entry are described. In-scope table: first-semester core, 'started with BIDA, then MISM, now all programs'. Out of scope: electives, spring term, other schools' timetables, writing to S3, sending email. A 'What we asked and what we learned' table with six rows, plus the open question #119. docs/ISSUE_VERIFICATION.md:203-205 says direction was rechecked against the 2026-09-29 client meeting and 2026-10-06 project-management meeting summaries.

**Missing:** Both Done-when conditions lack evidence. No team review is recorded (no review comment or approval) and there is no record the page was shared with the client. Meeting summaries are context, not proof of review or approval. The 'what we learned' rows have no dates or sources, and one row comes from the project owner, which is not client feedback. 'CS alignment' is paraphrased as 'other schools' course timetables' and is not named. The page uses the same 607 x 30 min = week 1 figure, which conflicts with BUSINESS_CASE.md (#55).

**Draft comment:**

Status check against base e5fee5a.

The content is done: `docs/course/SCOPE.md` names the user (scheduling lead) and the two-week pain (conflict resolution, then S3 entry). It lists in-scope work (first-semester core, BIDA then MISM, now every program in the files) and out-of-scope work (electives, spring term, other schools' timetables, writing to S3, sending email). It also lists the questions asked and what was learned.

This issue's own Done-when is not met yet:
- Team review: nothing records a review. Each teammate should leave a review comment or approval here or on the PR.
- Shared with the client: nothing shows the page reached the scheduling office. The repo can't prove this. A team member has to share it and note the date here.

Small fixes while reviewing: add a date and source to each 'what we learned' row, and mark which rows came from the project owner rather than the office. Name CS alignment explicitly in the out-of-scope list. Use the same hours breakdown as #55.

Who acts: the team (review), then a team member (share with the client and record the date).

## #55 — keep-open

**Acceptance criteria:** (1) Cost today: about 2 weeks of staff time each July including weekends (~607 students x ~30 min ~ 300 h) plus advisor delays. (2) Cost of the tool. (3) Risks: wrong section, data leak, over-reliance. (4) Controls: human review, locks, audit log, read-only to S3. (5) Revenue/experience angle: fewer registration problems for incoming students.

**Evidence found:** docs/course/BUSINESS_CASE.md (9a90ea9, on origin/main) has a cost-today table (300 h placement, about one more week for S3 entry, advisor wait) labelled 'estimates, not measurements' and pointing to EVALUATION_PLAN.md / #56. It has a tool-cost table (Vercel hobby + Firebase Spark at $0, pay-per-use Ask model, upkeep via HANDOFF.md), a value section (fewer registration problems, same-day advisor workbooks, change history) and a risk/control table covering wrong section, data leak, over-reliance and an outage in July. Controls are in the doc: human review, lock, Mark final, nothing written to S3. The audit log is in docs/SECURITY.md (tamper-evident chain). docs/DEPLOYMENT.md:135-136 and docs/HANDOFF.md:266-267 confirm the project is on Spark and list the Spark/Blaze trade-off.

**Missing:** The time figures do not add up. The issue puts the whole 2 weeks (S3 entry included) at ~300 h. BUSINESS_CASE.md puts 300 h on placement alone and adds a week of S3 entry. SCOPE.md puts all 300 h in week 1, which is about 7.5 full-time weeks for one lead in one week. The source line ('The client's estimate, as recorded in issue #55') is circular, because the issue text was generated and is not a client statement. Hosting cost is not checked: no evidence that $0 holds at July peak against Spark's daily quotas, no check that Vercel Hobby terms fit university office use, and no dollar estimate or cap for the Ask model. 'Same-day' advisor workbooks and any hours saved are not measured (#56). Nobody outside the team has reviewed the case.

**Draft comment:**

Status check against base e5fee5a.

Done: `docs/course/BUSINESS_CASE.md` covers cost today, cost of the tool, the value for incoming students, and a risk/control table. That table covers wrong section, data leak, over-reliance and an outage in July. The controls listed are human review, locks, Mark final and no writes to S3. The audit log is in `docs/SECURITY.md`. The doc already says its hour figures are estimates, not measurements.

Still to do before closing:
- Make the time estimate consistent. This issue says ~300 h for the whole two weeks. BUSINESS_CASE.md puts 300 h on placement and adds another week for S3. `docs/course/SCOPE.md` puts all 300 h in week 1. Choose one breakdown and cite where it came from: a dated office statement, not this issue's text.
- Check the hosting-cost assumptions. Show peak-July Firestore reads/writes against the Spark quotas (`docs/DEPLOYMENT.md`, `docs/HANDOFF.md`). Confirm the Vercel plan suits office use. Give a capped dollar figure for Ask, or state that Ask is off.
- Don't promise zero cost or measured savings. Hours saved and same-day advisor workbooks stay estimates until the timed trial in #56 reports.

Who acts: the team, for the arithmetic and the cost checks. The scheduling office, to confirm the baseline hours. #56, for measured figures.

## #56 — keep-open

**Acceptance criteria:** (1) A baseline of the client's real hours for last July, split into planning and S3 entry. (2) A timed trial in which the client runs BIDA end to end with the tool (load, run, fix, export). (3) A report of time saved, conflicts caught, and section balance before and after. Done when the numbers are on the poster with their method.

**Evidence found:** docs/course/EVALUATION_PLAN.md section 1 sets out the method: baseline from calendar or timesheets, a trial measured by screen recording, and time saved = 1 - trial/baseline. Every result cell in its table is '_pending_', and the file says 'No figure in this file is estimated by the team.' docs/course/BUSINESS_CASE.md has '~300 staff hours', labelled as the client's estimate from #55, which is not a measured baseline. The engine can produce spread metrics. No issue comments. No commits record a timing session.

**Missing:** All three criteria. There is no measured baseline from the office's records, no timed client trial, no before/after figures, and nothing on a poster. A written plan is not a measurement, and the 300-hour figure is an estimate. The office (scheduling lead) has to supply the baseline hours and run the trial, and the team has to record the results with their method.

**Draft comment:**

Status check at e5fee5a (read-only).

The method is written down in docs/course/EVALUATION_PLAN.md section 1 (baseline source, trial steps, screen-recorded minutes, time saved = 1 - trial/baseline). Every result cell is still _pending_. The '~300 staff hours' in docs/course/BUSINESS_CASE.md is the client's estimate (#55), not a measured baseline, and we should not present it as measured savings.

Still missing:
1. Baseline: the office's actual hours for last July, split into placement and S3 entry, from their calendar or timesheets. Office to provide.
2. Timed trial: the scheduling lead runs BIDA upload → build → fix → export on a Test term with simulated students, recorded. The team moderates, the office runs it.
3. Results: time saved, conflicts caught, section spread before and after, entered in EVALUATION_PLAN.md and on the poster with the method.

Keeping this open until the numbers come from that session.

## #60 — keep-open

**Acceptance criteria:** (1) Diagram of data flowing Tableau/S3 -> sections, Slate -> HCIS -> students, exemption portal -> exemptions, into the tool, and out to S3 rosters and advisor workbooks. (2) Every link marked file-based and read-only. (3) List possible future integrations, HCIS export automation by name, and what each would need (API access, IT approval).

**Evidence found:** docs/course/INTEGRATION_MAP.md (commit 9a90ea9, on origin/main) has a mermaid flowchart, a link table with 'Automated? No' on every row, the line 'Every link is a file a person moves', and a future-integrations table (records-system pull needs an API or scheduled export plus IT approval; S3 push; SSO). Outputs to S3 rosters and advisor workbooks are drawn. The named systems do appear elsewhere: docs/DATA_FORMATS.md:17-18 ('S3/SIO or the Tableau query', 'Slate -> HCIS accepted-student list') and docs/CLIENT_GUIDE.md:13 (nothing written back to S3, Slate or HCIS).

**Missing:** The diagram uses generic labels ('Course schedule reports', 'Admissions and student records', 'Placement exam results') instead of the Tableau/S3, Slate -> HCIS and exemption-portal lineage the issue names. The exemption portal is missing; the map shows exemptions as exam results typed into the Master sheet, and nothing reconciles that with the issue. No connection is marked verified or unverified. 'Read-only' is said once in the diagram but does not appear per link in the table. The table has no rows for the Curriculum map input or the section capacity report output. 'HCIS export automation' is not named as such. No office or IT confirmation that these really are the source systems.

**Draft comment:**

Status check against base e5fee5a.

Done: `docs/course/INTEGRATION_MAP.md` has a file-only flow diagram, a link table (every link manual, nothing automated), and a future-integrations table that says what each would need (API or scheduled export, IT approval for a service account). `docs/DATA_FORMATS.md` already records sections as coming from S3/SIO or the Tableau query, and students from the Slate -> HCIS accepted-student list.

Still to do before closing:
- Replace the generic source labels with the named lineage this issue asks for: Tableau/S3 -> sections, Slate -> HCIS -> students, exemption portal -> exemptions.
- Square the exemption source with the office's process. The map says exam results are typed into the Master sheet. The issue names an exemption portal.
- Mark each connection 'confirmed by the office' or 'unverified' in the table. Today nothing is labelled, and none of it has been confirmed.
- Put 'file-based, read-only' on every row. Add the Curriculum map input and the section capacity report output.
- Name 'HCIS export automation' as a future integration that needs API access and IT approval.

Who acts: the team edits the doc. The scheduling office confirms which systems the files actually come from. Until then, mark those links unverified.

## #61 — keep-open

**Acceptance criteria:** A 30-minute moderated session with the scheduling lead at the checkpoint, covering 5 tasks: load files, run BIDA, fix one unplaced student, export S3 rosters, and a fifth task. The 2026-10-25 comment replaced the original fifth task ('re-import an edited sheet') with 'change several students at once with Ask'. Measure completion, time and errors, plus a SUS questionnaire, on a Test term. Log every friction point as an issue.

**Evidence found:** docs/course/EVALUATION_PLAN.md section 2 has the protocol (think-aloud, Test term, simulated students, a per-task success definition, 10-item SUS). Its results table reads '1–5 | _pending_' and 'SUS score | _pending_'. No commits record a usability session. No friction-point issues trace back to a session.

**Missing:** The session has not happened: no completion, time or error data, no SUS score, no friction issues filed. The protocol is also out of date. EVALUATION_PLAN.md task 5 still says 'Re-import an edited sheet', which the 2026-10-25 comment says was removed in 7300a5b and replaced with a bulk change through Ask. The protocol should be fixed before the session. The scheduling lead has to take part and the team has to moderate.

**Draft comment:**

Status check at e5fee5a (read-only).

The protocol is in docs/course/EVALUATION_PLAN.md section 2. The results table and the SUS score are still _pending_, and nothing in the repo shows a session has taken place.

Before the session:
- Fix task 5 in EVALUATION_PLAN.md. It still says 'Re-import an edited sheet'. Per the 2026-10-25 comment, the task is now 'change several students at once with Ask' (Ask → sentence → Apply). Team to fix.

Still missing:
- A 30-minute moderated session with the scheduling lead on a Test term with simulated students, recording completion, time and errors for each of the 5 tasks, plus the 10-item SUS. The office takes part, the team moderates.
- Each friction point filed as an issue and linked here.

Keeping this open.

## #62 — keep-open

**Acceptance criteria:** After the #44 checkpoint: (1) collect client feedback and instructor feedback, (2) triage it into issues, (3) re-prioritise for November, (4) document what changed and why, to feed the poster's 'iterate and improve' section.

**Evidence found:** docs/course/EVALUATION_PLAN.md section 3 has a feedback table with two rows, both dated 2026-10-29 with 'Who' = 'Project owner': no email from the app (commit d5561c2), and every problem count opens its list (round 11). docs/course/SCOPE.md records what was asked of the office and what was learned. docs/ISSUE_VERIFICATION.md mentions a direction recheck against Supernormal meeting summaries on 2026-10-11. No issue comments.

**Missing:** Owner feedback is not client feedback, and there is no instructor feedback at all. Supernormal summaries give context; they do not record feedback that has been triaged and agreed. Nothing maps feedback to November priorities, and the poster section does not exist. The team has to collect and record feedback from the office (client) and the instructor after the checkpoint, link each point to an issue, and write down the November re-prioritisation.

**Draft comment:**

Status check at e5fee5a (read-only).

The feedback table is in docs/course/EVALUATION_PLAN.md section 3. Its two entries, both 2026-10-29, come from the project owner (email removed in d5561c2; problem counts open their tables in round 11). Owner feedback is useful, but it does not meet this issue, which asks for client and instructor feedback.

Still missing:
1. Client (program office) feedback after the #44 checkpoint, one row per point with date, source, linked issue and what changed.
2. Instructor feedback, same format.
3. A short November priority list showing which issues moved and why.
4. The poster's 'iterate and improve' text, drawn from 1–3.

The team has to collect these from the office and the instructor. Keeping this open.

## #64 — needs-owner-decision

**Acceptance criteria:** (1) An OR-Tools CP-SAT model: one boolean per (student, eligible section), exactly one section per required course, no-overlap per student, min-max section load, weighted soft terms. (2) Warm-start from the greedy solution (AddHint), 30-60 s limit, 8 workers. (3) Compare on sample data and the 607-student scale data: runtime, max spread, mini imbalance, long days, objective gap. (4) Apply the decision rule: adopt as an optional 'optimize further' step only if quality improves measurably within 60 s; greedy stays the default and fallback.

**Evidence found:** None. No ortools/CP-SAT code or dependency (requirements.in pins only pandas, openpyxl, python-calamine, firebase-admin). No benchmark script, results table or commit. A 607-student synthetic generator exists (scheduler/synth.py, used by agent/), so scale data could be built.

**Missing:** The model, the warm start, the benchmark run and its measured results, and the recorded adopt/reject decision. A plan or issue text is not a measurement.

**Draft comment:**

Status check at e5fee5a: not started. The repo has no CP-SAT model, no OR-Tools dependency and no benchmark results. The 607-student synthetic term from scheduler/synth.py (the one agent/ uses) could serve as the scale input. The audit suggests this is worth doing only if the course or client gets something from it, and it should not replace the greedy engine without measured evidence. Owner decision needed: (a) defer past the pilot, or (b) run a time-boxed spike on synthetic data only, in a separate script that adds no runtime dependency to api/, and record runtime, max spread, mini imbalance, long days and objective gap for greedy vs CP-SAT, then apply the 60 s decision rule. If neither is wanted, close as not planned.

## #66 — needs-owner-decision

**Acceptance criteria:** (1) Compute a lower bound on max section spread (e.g. ceil/floor of demand / sections per course). (2) Report the CP-SAT bound when one is available. (3) Show it in the Run summary as 'within X of optimal'.

**Evidence found:** None in code, tests, docs or git log at e5fee5a. `git grep -i 'lower bound|optimal|cp-sat|ortools'` finds only docs/ISSUE_VERIFICATION.md:411 (QUAL-01), which says the long-day swap pass is 'an improvement heuristic, not a promise of an optimal schedule'. No lower-bound computation in scheduler/, no Run-summary field, no OR-Tools dependency in requirements.in.

**Missing:** All three criteria: no bound computation, no CP-SAT bound (depends on #64, which is not started), no 'within X of optimal' text in the Run summary, no test.

**Draft comment:**

Status check at e5fee5a: not started. No lower-bound code, no CP-SAT bound (#64 not started either) and no 'within X of optimal' line in the Run summary. The only related text is docs/ISSUE_VERIFICATION.md (QUAL-01), which says the balancing passes are heuristics, not an optimality promise. For the pilot, correctness and acceptance work (#106, #114, #119) comes first. Owner decision needed: defer this to after the pilot, or close as not planned. Nobody should say the tool reports optimality until a bound is computed and tested. If it is kept, the smallest useful piece is a per-course demand/sections lower bound on max spread, shown next to the actual spread, with a unit test. That needs no new solver.

## #69 — keep-open

**Acceptance criteria:** (1) Pin exact versions with a lockfile (pip-tools or uv) for reproducible installs. (2) Enable Dependabot alongside Socket. (3) Add ruff lint/format to CI. Per the 31 Oct comment: compatible remediation of the npm audit advisories, and a CI run that executes on the exact release commit.

**Evidence found:** (1) Met: requirements.in/requirements-dev.txt hold exact pins, compiled with uv into hashed requirements-ci.txt and requirements.txt. CI uses `uv pip sync --require-hashes`. src/lib/python-pins.test.mjs keeps the files in step. package-lock.json exists and CI uses npm ci. (2) Partly met: .github/dependabot.yml (003ea20) has weekly npm/pip/actions updates. Its own header says Dependabot security updates are a repository-settings console step, with no evidence that step was done. Socket is not configured anywhere in the repo. (3) Not met: no ruff in any requirements file, no ruff config, no ruff step in .github/workflows/ci.yml. npm audit locally reports 6 moderate (production: gaxios, gcp-metadata, glob, google-gax, minimatch, rimraf), still unremediated. The 31 Oct comment records GitHub CI run 41155320062 blocked by the account's billing/spending limit, so no executed CI run is evidenced.

**Missing:** Ruff added to the dev pins and CI, with lint/format passing; Socket set up, or a recorded decision to drop it; Dependabot security updates switched on in repo settings (owner console step); compatible upgrades or narrowly validated overrides for the glob/minimatch advisory chain; CI billing restored and a green run on the exact release SHA.

**Draft comment:**

Status check at e5fee5a. Pinning is done: exact pins in requirements.in and requirements-dev.txt, compiled by uv into hashed requirements-ci.txt and requirements.txt, installed with `--require-hashes`, and kept in step by src/lib/python-pins.test.mjs. npm installs from package-lock.json. The Dependabot config is in .github/dependabot.yml (003ea20). Still open: (1) Ruff is not in the pins, has no config and has no CI step. (2) Socket is not configured in the repo; set it up or record a decision to drop it. (3) Dependabot security updates need the repository-settings toggle, which the owner must switch on. (4) `npm audit` still shows the moderate glob/minimatch-rooted chain (6 production entries locally). Fix it with compatible upgrades or validated overrides, not the suggested ESLint downgrade. (5) CI did not execute because of the account's billing limit. The owner must restore billing, then rerun CI on the exact release commit.

## #80 — keep-open

**Acceptance criteria:** (1) Written OK from the client (and Sarah/Tanvir per #49) to store student data in the team's Google project for the MVP, or a CMU-owned Google project from Heinz IT. Per the 25 Oct comment, the approval must cover names and Andrew IDs as uploaded, in Firestore (and Cloud Storage if configured). (2) Until approved, only anonymized/test data is used.

**Evidence found:** Only procedure and placeholders. docs/SECURITY.md:905 lists #80 as pending. docs/HANDOFF.md:103-104 has an empty approval record ('approved by ______ on ______'). docs/HANDOFF.md:262 lists real-data/FERPA approval as an open question. The Real/Test/Demo data modes exist. No written approval is recorded anywhere in the repo. Also: commit 91df60d removed the technical real-data gate (API_CONTRACT.md:2256, `realDataApproved()` always true), so the 'until approved' condition is enforced only by procedure. docs/ISSUE_VERIFICATION.md:26 is stale: it still says 'Keep REAL_DATA_APPROVED=0', a variable the code ignores.

**Missing:** The written approval itself (institutional, from the client / FERPA contacts or Heinz IT), recorded with who, when and where it is kept. Code cannot produce this. Minor doc fix: ISSUE_VERIFICATION.md:26 should no longer describe an env-flag gate.

**Draft comment:**

Status check at e5fee5a: still blocked on written approval. The repo has the procedure but not the approval. docs/HANDOFF.md has an empty record line ('approved by ___ on ___'), and docs/SECURITY.md lists #80 as pending. Since 91df60d no code gate blocks real data, so until approval only Test/Demo terms with anonymized or blanked files may be used, by team practice. Separately, docs/ISSUE_VERIFICATION.md (FERPA-80 row) still says 'Keep REAL_DATA_APPROVED=0'. The code ignores that variable, so the row should be corrected. Who acts: the client, with the FERPA contacts named in #49, or Heinz IT for a CMU-owned project, must give written approval. It must cover names and Andrew IDs in Firestore in the team's Google project. Then the App owner records it in docs/HANDOFF.md. Generated meeting summaries do not count as this approval.

## #117 — keep-open

**Acceptance criteria:** (1) Reproduce on a deployed preview: pop-up blockers, third-party-cookie settings, a slow /api/me, a pop-up closed by hand. (2) Find which step stalls: pop-up result, token hand-off to /api/me, or redirect into the app. (3) Fix the cause, e.g. fall back to redirect sign-in when the pop-up does not return, keeping the reload line as a backstop. (4) Add an e2e step for the fallback when the emulator allows it.

**Evidence found:** Mitigations only. src/app/signin/page.tsx has the round-8 'slow' state (653d0c7: the button comes back after 8 s with a reload line), detection of a pop-up closed by hand (racePopupClosed / watchOpenedPopup, unit-tested in src/lib/signin.test.mjs and idle.test.mjs), and a getRedirectResult handler. The redirect path (signInHere, 'Use this tab') is shown only when isFirebaseEmulator (page.tsx:189), so there is no production fallback to redirect. No record of a hosted-preview reproduction, no root-cause finding, and no e2e step for the fallback.

**Missing:** Hosted reproduction across the four scenarios and the identified stalling step; a root-cause fix (e.g. an automatic or offered redirect fallback outside the emulator); an e2e or emulator test of the fallback; hosted acceptance on the release SHA. Local emulator sign-in does not resolve this.

**Draft comment:**

Status check at e5fee5a. The mitigations are in place: the button returns after 8 s with a reload line (653d0c7), and a pop-up closed by hand is detected and reported (src/lib/signin.ts, unit tests in src/lib/signin.test.mjs). The stall itself is not shown fixed. There is no hosted reproduction of the four scenarios (blocked pop-up, third-party cookies, slow /api/me, pop-up closed by hand), so the stalling step is unknown. The redirect fallback (`signInWithRedirect`, 'Use this tab' in src/app/signin/page.tsx) only appears with the emulator, so production has no fallback. There is no e2e step for it. Remaining: a team member reproduces on a deployed preview and identifies the step; the fix offers or falls back to redirect sign-in outside the emulator; an emulator test covers the fallback; then hosted acceptance on the release SHA.
