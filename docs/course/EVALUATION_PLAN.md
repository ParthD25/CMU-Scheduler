# Measuring the value: timing trial, usability test, feedback loop (issues #56, #61, #62)

These three need the office. The method is fixed here; the results stay blank until the sessions happen. No figure
in this file is estimated by the team.

## 1. Baseline vs tool timing (#56)

| Step | How |
|---|---|
| Baseline | The office's hours for last July, split into placement and S3 entry, from their calendar or timesheets |
| Trial | The scheduling lead runs one program end to end with the tool: upload → build → fix problems → export |
| Measure | Wall-clock minutes per step (screen recording), problems caught, section spread before and after |
| Report | Time saved = 1 − trial / baseline, scaled by student count; method stated next to every figure |

| Result | Baseline | With the tool |
|---|---|---|
| Hours for one program | _pending_ | _pending_ |
| Hours scaled to all programs | _pending_ | _pending_ |
| Time conflicts caught | n/a | _pending_ |
| Largest section spread | _pending_ | _pending_ |

## 2. Usability test with the scheduling lead (#61)

30-minute moderated session, think-aloud, on a Test term with simulated students.

| # | Task | Success when |
|---|---|---|
| 1 | Load the four workbooks | Convert finishes with no unexplained error |
| 2 | Build one program | A run exists with its problem counts |
| 3 | Fix one unplaced student | The student is placed or the reason is overridden |
| 4 | Export the S3 rosters | The zip is downloaded |
| 5 | Re-import an edited sheet | Validation reports the edits |

Per task record completion, time and errors; then the 10-item System Usability Scale (SUS). Every friction point
becomes an issue.

Before the session, run `npm run e2e:scheduling-review` against `npm run dev:local`. It uses only generated
students and checks the missing-section question, the private answer, owner record deletion, Ask navigation,
withdrawal confirmation, and the draft Excel contents. It leaves its synthetic terms in the local emulator.

On a WebGPU-capable device, repeat the post-build check with a synthetic draft and the browser model enabled.
Confirm the local suggestion is displayed for review and the draft changes only after staff apply it.

### Workbook decisions for Erin

Both supplied Master sheet variants converted and passed raw table validation in local test mode. Each contained
666 roster rows. The raw validation returned 316 warning entries, including a summary row covering 182 additional
cross-file warnings. Review the remaining warnings again after confirming the track mappings.

| Item | Confirmation needed |
|---|---|
| Track codes | The app suggests MSPPM for MS (28 rows), MS-DC (17), and MS3 (1). Confirm each mapping on Upload. |
| 95-888 B1 and 94-804 B1 | The Master courses tab says MW at 9:30 AM and 5:00 PM, respectively. Conflict Sheets says MW at 11:00 AM for both. Confirm the intended times. |
| Room HBH A301 | The Room capacity workbook lists 150. Confirm the current official limit. |
| Rooms below the listed max | HBH 1202 has 50 seats for 90-710 A (max 60). HBH 1007 has 35 seats for 95-719 A2 (max 40). Confirm the room assignment or section max before export. |
| Course choices | The files contain 14 distinct program/course-set entries. Review those affecting students after the track mappings are confirmed. |

| Task | Completed | Time | Errors | Notes |
|---|---|---|---|---|
| 1–5 | _pending_ | | | |
| SUS score | _pending_ | | | |

## 3. Feedback loop (#62)

After each demo: collect client and instructor feedback, file each point as an issue, re-prioritise, and record the
change here.

| Date | Who | Feedback | Issue | What changed |
|---|---|---|---|---|
| 2026-10-29 | Project owner | No email from the app | email removal commit d5561c2 | All outgoing email removed; copy-and-paste text instead |
| 2026-10-29 | Project owner | Every problem count should open the list behind it | round 11 | Problem tables with "Override" and "Let me fix" |
