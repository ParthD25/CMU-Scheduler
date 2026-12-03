# Risk register and failure plan (issue #58)

Likelihood and impact: L = low, M = medium, H = high.

| # | Risk | Likelihood | Impact | Mitigation | Owner |
|---|---|---|---|---|---|
| 1 | Bad input file (wrong sheet, missing column, typo in a time) | H | M | Row-level import errors with the sheet, row and fix; files checked before a build; a wrong file is refused, not guessed | Tool |
| 2 | Wrong output (clash, over a seat limit) | L | H | Clash rule never broken; seat limit broken only when a person allows it; validation re-checks any edited sheet; human review before **Mark final** | Tool + office |
| 3 | The model in Ask or the agent invents a section or a count | M | M | Tools answer from the engine; the agent's grounding check flags any section or ID not in the data; moves are only proposals ([agent/README.md](../../agent/README.md)) | Tool |
| 4 | Instructions hidden in a spreadsheet steer the model (prompt injection) | L | H | Tool output marked as data and scanned; writes need a person; tested in the agent evaluation | Tool |
| 5 | Student data leak | L | H | Google sign-in, per-role server checks, advisors scoped to their program and term, no student data in git, PII columns dropped, activity log ([SECURITY.md](../SECURITY.md)) | Tool + IT |
| 6 | Over-reliance: staff stop checking | M | M | Problems need an explicit override or fix; final sign-off is a person's | Office |
| 7 | The tool or hosting fails in July | L | H | Fall back to the last exported working sheet and the manual process; nothing is written to S3; backups ([BACKUP.md](../BACKUP.md)) | Office |
| 8 | Free-tier quota exhausted mid-day | M | L | Plain "resets at midnight Pacific" message; reads cached; Blaze upgrade path documented | IT |
| 9 | Team leaves after the course | H | M | Handoff guide, client guide, tests and CI; ownership transfer in the app ([HANDOFF.md](../HANDOFF.md)) | Team |

## Where the data is

Hosted: Firestore (Google Cloud, US) behind the app's server routes; browsers never read student records directly.
Offline fallback: everything on the user's computer. The repository holds no student data, real or synthetic.

## What happens when it fails

1. Use the last exported files: S3 rosters and advisor workbooks are ordinary spreadsheets.
2. Continue by hand from the exported working sheet; re-import it later with `python -m scheduler validate`.
3. Report through [INCIDENT_RESPONSE.md](../INCIDENT_RESPONSE.md).
