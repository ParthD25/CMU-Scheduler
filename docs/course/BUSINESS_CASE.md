# Business case: cost, risk and control (issue #55)

## Cost today

| Item | Estimate | Source |
|---|---|---|
| Placement by hand | ~607 students × ~30 min ≈ **300 staff hours** each July | The client's estimate, as recorded in issue #55 |
| S3 data entry | about one more week | The client's estimate |
| Advisor wait | advisors cannot finalise plans until placement ends | Office |

These are the office's estimates, not measurements. [EVALUATION_PLAN.md](EVALUATION_PLAN.md) describes the timed
trial that replaces them with measured figures (issue #56).

## Cost of the tool

| Item | Cost |
|---|---|
| Hosting (Vercel hobby tier + Firebase Spark free tier) | $0 at the office's volume; Spark's 50,000 reads a day is the ceiling |
| The optional Ask assistant | Pay-per-use model API; capped per user per hour; can be switched off |
| Upkeep | Handoff guide ([HANDOFF.md](../HANDOFF.md)); open source, no licence fee |

## Value beyond hours

- Fewer registration problems for incoming students: no clashes, even sections, a reason for every unplaced course.
- Advisors get their program's workbook the same day instead of after two weeks.
- Every change is recorded with who and why, which the office could not show before.

## Risks and controls

| Risk | Control |
|---|---|
| A student is put in the wrong section | The engine never breaks the clash rule; a person reviews, locks and signs off with **Mark final** |
| Student data leaks | Google sign-in, server-side role checks, no student data in the repo, tamper-evident activity log ([SECURITY.md](../SECURITY.md)) |
| Staff rely on the tool without checking | Every problem is listed with a reason and needs a person's override or fix, except one small move the app may save by itself right after a build (same course, same times, a free seat, the same checks as a hand change), which Undo takes back; the model only suggests |
| The tool is down in July | The exported working sheet and the manual process still work; nothing is written to S3 |

Full register: [RISK_REGISTER.md](RISK_REGISTER.md).
