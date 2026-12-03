# Engine profile (issue #67)

Measured 2026-10-31 on base `e5fee5a`, Apple M2, Python 3.14.8, synthetic data only. Reproduce with
`.venv/bin/python scripts/profile_engine.py --repeat 3 --json docs/perf/engine-profile-e5fee5a.json`. The raw numbers
(including the top-15 hot spots of every build) are in [`engine-profile-e5fee5a.json`](engine-profile-e5fee5a.json).

Every step goes through `scheduler.webapi.dispatch`, the same entry `api/engine.py` calls. Times are wall-clock
medians of 3 runs, in milliseconds.

- **school-N**: the fake Erin-format workbooks (`scheduler.school_synth`) at N students, run as the browser runs them
  (`scripts/compare_fill_by_seats.py`): convert (`school_bundle`), validate, every choice "fill by seats", build.
  45 sections.
- **synth-N**: `scheduler.synth`'s seven-program CSVs scaled to N students (607 is its default, 666 is the real
  term's size, 1332 is a 2x stress point). 55 sections; tighter seats, so the build does more repair work.

## Wall time per workflow step (ms)

| step | school-200 | school-666 | synth-607 | synth-666 | synth-1332 |
|---|---:|---:|---:|---:|---:|
| convert (school_bundle) | 124 | 249 | n/a | n/a | n/a |
| validate (+ apply picks) | 133 | 288 | 8 | 10 | 12 |
| **build (schedule op)** | **52** | **173** | **607** | **762** | **2,422** |
| report | 15 | 41 | 30 | 34 | 69 |
| export preflight | 17 | 82 | 58 | 69 | 341 |
| export schedule.xlsx | 163 | 498 | 396 | 436 | 962 |
| export assignments.xlsx | 123 | 404 | 364 | 342 | 795 |
| export s3_rosters.xlsx | 75 | 184 | 157 | 198 | 400 |
| export section_capacity.xlsx | 28 | 98 | 69 | 86 | 231 |
| export conflict_sheets.xlsx | 36 | 99 | 90 | 106 | 253 |
| export section_rosters.zip | 275 | 582 | 529 | 485 | 928 |

Results: 0 hard conflicts in every build; unplaced rows 0 / 0 / 4 / 4 / 4.

Engine stages for the build (ms, from the op's own `timings`):

| stage | school-200 | school-666 | synth-607 | synth-666 | synth-1332 |
|---|---:|---:|---:|---:|---:|
| inputs | 2.8 | 10.9 | 2.5 | 3.3 | 5.9 |
| place | 26.4 | 83.9 | 269.7 | 311.6 | 604.0 |
| second_pass | 0.0 | 0.0 | 0.3 | 0.3 | 0.4 |
| rebalance (+ relieve + shorten days) | 3.7 | 23.2 | 294.3 | 403.9 | 1,571.7 |
| verify | 2.2 | 7.1 | 3.8 | 4.4 | 9.2 |
| reports | 14.2 | 36.4 | 28.2 | 33.4 | 57.6 |

## Hot spots in the build (cProfile, 666 students)

cProfile inflates times about 3x (synth-666: 762 ms wall, 2,472 ms profiled), so read the shares, not the absolutes.

| function | school-666 cum / self (ms) | synth-666 cum / self (ms) | share of the profiled build |
|---|---:|---:|---|
| `engine._personal_cost` | 201 / 105 (9,626 calls) | 1,191 / 613 (64,086 calls) | 35-48% cum, 18-25% self |
| `engine._shorten_days` (its `quality`) | 41 | 1,330 (`quality` 1,045) | 7% / 54% |
| `engine._State.cost` (placement) | 220 | 816 | 38% / 33% |
| `engine._State.conflicts` -> `Section.conflicts_with` | 79 | 355 | 14% |
| `Dataset.sections_for` | 23 (8,516 calls) | 91 (17,986 calls) | 4% |
| `engine._rebalance` | 3.3 | 0.3 | under 1% |

The three spots the issue named: `sections_for` is about 4% of a build, `_rebalance` is under 1%, and
`_personal_cost` is the largest single function but under half of the build, split between placement (`cost`) and
the day-shortening pass (`quality`).

## Decision: nothing optimized

- At the real term's size the build takes 0.17 s (school-format) to 0.76 s (tight synth) against the 40 s
  `ENGINE_BUDGET_S`. Even the 2x stress point (1,333 students) builds in 2.4 s.
- No single function dominates: `_personal_cost` is the biggest at about 25% self time, and it is split across two
  callers.
- The safe local fixes (indexing `sections_for`, a section-to-students index in `_rebalance`) would save at most about
  4% and under 1% of a build, i.e. under 30 ms at 666 students.
- The fix that would matter (an incremental `_personal_cost` delta) changes the floating-point arithmetic of the costs
  that `min(..., key=(cost, key))` compares, so tie-breaks and therefore assignments could change. That breaks the
  "never change scheduling results" rule unless it is proven bit-identical, which a small local change cannot promise.
- The exports cost as much as the build: one `schedule.xlsx` (436-498 ms) or `section_rosters.zip` (485-582 ms) is
  slower than a whole build at 666 students. If the hosted workflow ever feels slow, start there (openpyxl workbook
  writing), not in the engine.

Revisit when a real term's build reports above about 10 s in the op's `timings`, or before CP-SAT preprocessing
(#64) reuses these cost functions in a loop.

Update 2026-11-19 (issue #67): `Dataset.sections_for` now reads an index built on its first call
(`scheduler/models.py`). It answers the same sections in the same order, so no result changes. Everything above was
measured before that, on 2026-10-31.
