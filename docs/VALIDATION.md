# Validation plan: BIDA + MISM pilot

## Metrics (computed on every run)

| Metric | Target | Where |
|---|---|---|
| Time conflicts | **0** (hard rule) | Results page, export pre-flight, CI |
| Unplaced course requests | 0, or each one listed with a reason and a suggested fix | Results → Needs attention |
| Max section spread (fullest − emptiest, per course) | ≤ 2 seats | Results → section loads |
| Over-capacity sections | 0 past a room's seats beyond what the office's own rows put there; a section past its max up to its room is flagged red with the reason | Results, pre-flight |
| Students with a long day (> 8 h span) | as few as possible | Results → students |
| Mini imbalance (avg \|mini1 − mini2\| units) | as low as possible (2 + 2, not 3 + 1) | Results → students |
| Units vs program target | 0 gap for every student without exemptions | pre-flight, advisor workbooks |

The export pre-flight re-checks the schedule against the stored dataset on its own (`validate_schedule` and
`hard_conflicts`), independent of the optimizer.

## Checks

1. **Automated (every push, CI):** `pytest` (engine, ingest, every engine op, auth) plus typecheck, lint and build.
   Synthetic data comes from `scheduler/synth.py` at test time; nothing is stored in the repo. A scale test runs
   607 students × 7 programs and must finish in under 10 s with zero conflicts.
2. **Edge cases (tests):** a single fixed-time CS section forcing other choices; every section blocked (reason
   given); a course not offered; exemptions; capacity overflow (listed under Needs attention with the full sections named, never seated past a room); A-or-B choices with no pick (the first course of the cell since 2026-11-20; before then left unplaced, never picked); seats held by other schools; locks surviving a
   re-run; a one-program run not touching the others; Tableau-style headers; re-import
   rejecting unknown sections and conflicts with row numbers.
3. **Local walk-through:** `npm run dev:local` + `npm run seed` gives three synthetic terms with runs, edits,
   restores and audit events to click through (see [DEPLOYMENT.md](DEPLOYMENT.md)).
4. **Real-data pilot (once anonymized files arrive, #47):** load the BIDA curriculum map, Tableau export and
   exemptions into an *anonymized* term; compare with the client's finished schedule for the same term (conflicts,
   section loads, mini balance, long days); repeat for MISM.
5. **Walk-through with the scheduling lead (#44):** upload → run → fix one student → export S3 rosters and advisor
   workbooks → re-import an edited sheet. Record the time taken and any confusion.
6. **Access and data handling:** an address nobody added is refused; only a super admin can open Access; an editor
   can't create or delete terms; a gender column in an upload is ignored (see [SECURITY.md](SECURITY.md)).
7. **Security regressions:** [SECURITY_REMEDIATION.md](SECURITY_REMEDIATION.md) maps the four 2026-10-11 scan findings
   to fixes and runtime tests. The emulator browser workflow tests direct Firestore denial, concurrent edits and
   invalid meeting times; Python tests cover multiline CSV limits, fail-closed anonymization and offline CSV exports.

## Success criteria for December

- A full BIDA + MISM schedule in minutes instead of days, with zero conflicts and balanced sections.
- S3 entry becomes paste-from-roster instead of filter-and-copy.
- The scheduling lead can make, track and undo manual changes without help.
