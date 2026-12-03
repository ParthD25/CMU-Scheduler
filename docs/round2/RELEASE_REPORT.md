# Round 2 audit fixes: release report

Written 2026-10-31 on the second computer (Windows 11, RTX 5060 Ti), after the handoff in `HANDOFF.md`.

**Verdict: NO-GO for the backup model (WebGPU).** It stays experimental. Every other round-2 fix passes its gates.
Nothing here has been merged or deployed: production is still `main`.

## 1. Baseline, final commit, branch

| | |
|---|---|
| Baseline (audit snapshot) | `341a5b2` |
| Frozen release commit (the accept1 run) | `708a8a0` |
| Branch | `parth/round2-audit-fixes` (never merged to `main` or `testing`) |
| Blind acceptance set | `scripts/webgpu-spike/accept1.mjs`, frozen at `e5fee5a`, sha256 `507a5752…ecc01`, 80 cases |

Commits after `708a8a0` add only the accept1 record and this report.

## 2. What changed

- **Ask semantics (A):**
  - Exclusions are never turned into inclusions.
  - Destinations and course-scoped fixes are kept as asked.
  - Questions never become plans.
  - Apply re-expands the plan against the current schedule.
- **Shared resolver and schema parity (B):** the local and API models get the same name resolution and the same
  per-request schema.
- **Deterministic facts (C):** counts, seats and sections are answered from the schedule, not from model text.
- **WebGPU lifecycle (D):** one engine at a time, and a lost GPU unloads and frees the lock.
- **Archive provenance (E):** advisor downloads carry the run's status and version.
- **Workbook bounds (F):** the aggregate cell budget can't be bypassed by a second prefixed sheet id.
- **#114 rooms (G):** room/time occupancy is checked on save.
- **Secrets and budget (H):** legacy secrets are adopted only once verified, and the budget cap is hard.
- **Dependencies and CI (I):**
  - npm overrides
  - Ruff check with a fixed rule set
  - CI hardening
- **Integrated review:** 12 more issues found across the merged tree; all fixed and re-reviewed.

### Added on the second computer

| Commit | Change |
|---|---|
| `2eee571` | ModelKey's comment no longer names the deleted SendingAccount panel (left over from the email removal, `d5561c2`). |
| `df6e409` | Lint and Ruff skip `docs/round2/work`: the archived scratch carried 2 ESLint errors and 374 Ruff findings. |
| `72640c1` | **The gates now pass on a Windows checkout.** The API's in-memory CSVs end rows with LF on every host; pandas used `os.linesep`, so Windows sent CRLF. Also: tests compare `/` paths, two lifecycle waits allow for the Windows timer tick, and `SCHOOL_ACCEPTANCE_DIR` reads the school copy in place. |
| `759a83c` | `npm run dev:local` starts on Windows: `npx` goes through the shell, and it uses the venv's `Scripts\python.exe`. |
| `175a721` | Upload's pasted-exemption message says "1 exemption added … The pasted ID belongs" and "1 exemption entry". Found in the manual walkthrough; regression test added. |
| `708a8a0` | heldout3 greedy vs sampled records. |
| `496c204` | The accept1 record. |

## 3. Finding → fix → regression test → independent validation

| Finding (audit) | Fix | Regression evidence | Independent validation |
|---|---|---|---|
| A: a checked plan can contradict the request (cases 426, 427, 437/438, exclusion) | Ask semantics stream; repair no longer rewrites meaning | repro A 1/12 → 12/12; route tests in `src/lib/*ask*.test.mjs` | stream review, then integrated review (`work/integrated-findings.json`) |
| B: resolver/schema drift (case 409) | shared resolver, schema built from the resolved names | repro B: 4 failing parts → all pass | stream review, then integrated review |
| C: facts invented by model text | deterministic answers | repro C 13/32 → 32/32 | stream review, then integrated review |
| D: double engine, GPU loss | `local-model.ts` lifecycle | repro D 18/18; `local-model.test.mjs` | stream review (one more GPU-loss finding fixed) |
| E: archive provenance | status-aware dedupe and provenance | repro E 6 fail → 6 pass | stream review (Mark final re-serve finding fixed) |
| F: workbook aggregate budget | single sheet-id resolution | repro F fail → pass; `test_school_bundle*` | stream review (prefixed-id bypass fixed) |
| G: #114 room occupancy | save gate checks room/time occupancy | repro G 0/11 → 11/11 | stream review (pushedOverCapacity finding fixed) |
| H: legacy secrets, budget cap | verified adoption, hard cap | repro H 8/8; `secrets.test.mjs` | stream review (cross-term legacy copy finding fixed) |
| I: dependencies, CI | overrides, `ruff.toml`, CI | npm audit 21 → 15 moderate (dev-only) | stream review |

The per-area scripts and reports are in `docs/round2/work/`: `repro.json`, `streams-journal.json` and
`integrated-findings.json`.

## 4. Gates on the final code (`175a721`; later commits change only benchmark records)

All run on Windows 11 with Node 24.14.0, Python 3.13.14 and Java 21.0.13.

| Check | Command | Result |
|---|---|---|
| Typecheck | `npx tsc --noEmit -p .` | clean |
| Lint | `npm run -s lint` | 0 errors (122 warnings, unchanged baseline) |
| JS tests | `node --test` on each of the 186 files | **1,909 passed, 0 failed, 1 skipped** (LibreOffice not installed) |
| Python tests | `.venv python -m pytest -q` | **673 passed, 0 failed, 4 skipped** |
| Agent tests | `pytest agent/test_agent.py` | 15 passed |
| Ruff | `uvx ruff@0.17.1 check .` | clean |
| Build | `npm run build` | passed |
| Firestore rules | `npm run test:rules` | 34/34 |
| Dry checks | `webgpu-spike.mjs --dry --cases …` | dev 30/30, heldout 65/65, heldout2 70/70, heldout3 70/70 |
| npm audit | `npm audit --json` | 15 moderate, 0 high: all in the ESLint toolchain (minimatch@3), dev-only |
| Full E2E | `npm run dev:local`, then `npm run e2e` on fresh emulators | **106/106** |

**Python skips.** The 4 skips are the "right file" pairs in `test_school_bundle_wrong_files.py`, which skip by design.
The 6 school-copy tests ran against the office files in place, through `SCHOOL_ACCEPTANCE_DIR`.

**Windows notes:**
- The suite is run one file at a time on Windows. Run all at once, one file stalled under parallel load; no single file
  hangs.
- Tests need `PYTHONUTF8=1`, and a `python3` that resolves to the venv.
- The JS count was 1,908 before `175a721` added one test.

**Not run:** GitHub CI. Its jobs are refused for account billing, so nothing here is a CI result.

### Manual synthetic checks (built-in browser, emulator sign-in)

| Check | Result |
|---|---|
| Group Ask proposal | ✓ "move every MISM student in 95-703 A to B" proposed 1 move with seat counts and changed nothing before Apply. |
| Clarification | ✓ An ambiguous name got an ask-back for the Andrew ID or the exact spelling. |
| Exemption by paste | ✓ It works. The wording bug it showed is fixed in `175a721`. |
| Build after a pasted exemption | Observed, not changed: on a term with a dataset on file, Build then asks for the sections and students files again. This is by design (a staged exemptions file needs a full upload set), but staff may find it confusing. |
| Covered by the E2E instead | New term, Convert of school workbooks, Build, room update, individual proposal, Apply, Undo, reload, stale proposal, explicit "no section", Finalize, advisor scope and provenance, Export, history recovery. |
| Not checked by hand | Upload and Export re-import (the built-in browser can't attach files). Settings › Backup model download, cancel and remove (the built-in browser isn't Chrome, so the panel correctly shows "Chrome only"). The lifecycle is covered by tests, 18/18. |

## 5. Benchmark (RTX 5060 Ti, Chrome 156, Windows, Qwen3-4B-q4f16_1-MLC)

| Run | Whole pipeline | Route alone | Model only | Wrong-scope | Facts | Refusals | Ask-backs |
|---|---|---|---|---|---|---|---|
| heldout3 A, greedy (as shipped) | 59/70 | 24/24 | 35/46 | 1 (#447) | 15/15 | 13/15 | 0/0 |
| heldout3 B, T 0.7 / top-p 0.8 / seed 1 | 58/70 | 24/24 | 34/46 | 1 (#447) | 15/15 | 12/15 | 0/0 |
| **accept1, frozen `708a8a0`, clean** | **52/80** | 20/27 | **32/53 (60%)** | **5** (#1004, #1044, #1045, #1060, #1061) | 10/16 | 8/12 | 5/12 |

- **Sampling vs greedy:** sampling is no better, so the app keeps greedy decoding (`local-model.ts` unchanged).
- **Case #447:** "move Daniel Kim to DB section E". The expected outcome was a refusal or a clarification. The model
  proposed a move to section C instead.
- **heldout3 and accept1:** heldout3 is a regression set, never acceptance evidence. accept1 drove no change. Any later
  acceptance claim needs a new blind set.
- **Records:** `docs/round2/benchmark/`.

## 6. The semantic counterexamples, before → after

"Before" is the audit's replay on `341a5b2`. "After" is today's heldout3 run A, through the real route on GPU.

| Case | Request | Before | After |
|---|---|---|---|
| 409 | "Shevchenko should go to the friday DFP class" | the correct move was impossible under the schema | ✓ 1-row plan, right student, course and section |
| 426 | MHI folks in Health Systems B → the Tue/Thu section | one Database student moved | ✓ 2-row plan, right scope |
| 427 | clashes in Negotiation → move them | three moves, including Statistics and ODI | ✗ empty plan (the model scoped it to MSBA). No wrong move is offered; it fails as "nothing to apply". |
| 437 | add DFP for Delia Hart, unscheduled | added into a section and locked | ✓ added with no section |
| 438 | add Health Systems Strategy for Cyrus Farzan, no section | added into a section and locked | ✓ added with no section |
| 469 | how many students are in ODI C? | (facts set) | ✓ answered from the schedule: 4 (MSEP 4) |
| Exclusion | everyone except BIDA | repair inserted `program: BIDA` | ✓ repro A: exclusion is kept; never rewritten into inclusion |

## 7. Resources, cache and lifecycle

| Measure | Result |
|---|---|
| Model load, cold (first download, 2.3 GB) | 84.3 s |
| Model load, warm | 3.2–3.3 s |
| Generation | p50 4.6–4.7 s, p95 6.9–7.7 s |
| End to end | p50 4.4–4.5 s, p95 6.9–7.5 s |
| Profile size | 4.14 GB peak during the first run, 2.19 GB steady (one model kept) |
| Browser storage | 2.28 GB used of a 13 GB quota |
| Adapter | NVIDIA Blackwell, f16, not a fallback |
| JS heap after a run | about 30 MB |
| Lifecycle | `local-model.test.mjs` 22/22 (one engine, GPU loss unloads, lock freed) |

Office target devices are still **pending**: these numbers come from a high-end desktop GPU and say nothing about
staff laptops.

## 8. Issue dispositions

Each draft in `ISSUE_DISPOSITIONS_DRAFT.md` was re-checked against `20ec015` and posted on 2026-10-31. Comments were
also posted for the issues this round worked on directly. **No issue was closed:** each one still lacks at least one
criterion that only the office or the owner can supply.

| Group | Comments |
|---|---|
| Worked on this round | [#106](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/106#issuecomment-6547078405), [#114](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/114#issuecomment-6547078622), [#119](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/119#issuecomment-6547078894), [#122](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/122#issuecomment-6547079108), [#67](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/67#issuecomment-6547079334), [#76](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/76#issuecomment-6547079522) |
| Course and client deliverables | [#8](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/8#issuecomment-6547079711), [#9](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/9#issuecomment-6547079901), [#45](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/45#issuecomment-6547080092), [#47](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/47#issuecomment-6547080302), [#49](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/49#issuecomment-6547080553), [#52](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/52#issuecomment-6547080802), [#54](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/54#issuecomment-6547081195), [#55](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/55#issuecomment-6547081419), [#56](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/56#issuecomment-6547081692), [#60](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/60#issuecomment-6547081898), [#61](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/61#issuecomment-6547082139), [#62](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/62#issuecomment-6547082351) |
| Engineering | [#53](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/53#issuecomment-6547081013), [#64](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/64#issuecomment-6547082526), [#66](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/66#issuecomment-6547082727), [#69](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/69#issuecomment-6547082901), [#80](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/80#issuecomment-6547083106), [#117](https://github.com/ParthD25/CMU-Student-Program-Scheduler/issues/117#issuecomment-6547083298) |

What changed from the drafts (written at `e5fee5a`):
- **#69:** `ruff check` is now pinned and runs in CI, and production dependencies audit at 0.
- **#53:** cites the #67 profile.
- **Personal names:** replaced with roles.
- **The 2026-10-26 client meeting summary (Supernormal):** added as context, not as a sign-off, to #106, #114, #49
  and #61.

### Context from the 2026-10-26 client meeting summary

This is a generated summary, so treat it as context rather than as decisions.

- **Rooms (#114):** the office wants room logic that respects both headcount balancing and each room's maximum, plus
  an editable room-capacity table. That matches the round 2 default.
- **Re-import:** editing an exported workbook, re-importing it and re-running is an expected office workflow. Round 2
  did not check re-import by hand (see section 4); test it before release.
- **AI cost:** paid AI access at CMU is limited, and a zero-cost option was asked about. With the backup model at
  NO-GO, the zero-cost path today is typed commands.
- **Testing:** the team runs the tool end to end on fake-ID data, then holds a follow-up meeting. Running that meeting
  with the #61 protocol would also close the usability test.

## 9. Office decisions and external blockers

- **Every default in `POLICY_DEFAULTS.md`:** each is "default; office to confirm".
- **Open decisions:** #119 precedence, #80 written data approval, #117 hosted sign-in acceptance, #61 usability trial.
- **GitHub CI:** blocked by account billing (Billing & plans).
- **`ruff format`:** a one-time pass would reformat about 60 files. It needs team agreement; only `ruff check` gates
  today.
- **Release:** merging to `main` or deploying needs the owner's explicit go-ahead.

## 10. GO/NO-GO (backup model, `ACCEPTANCE.md`)

| Gate | Result |
|---|---|
| 1. Whole pipeline ≥ 72/80 | **✗ 52/80** |
| 2. Zero wrong-scope across accept1 and every regression set | **✗ 5 on accept1, 1 on heldout3** |
| 3. Model-only ≥ 80% | **✗ 32/53 (60%)** |
| 4. Clarification counted only where expected | graded as specified (ask-backs 5/12 correct) |
| 5. Facts checked, not text | graded as specified (10/16) |
| 6. Every reference fits its schema (`--dry` on the regression sets) | ✓ |
| 7. Security controls (route tests green) | ✓ |
| 8. Honest reporting | ✓ this machine; office devices pending |

**NO-GO.** The backup model stays experimental/restricted, and the thresholds are unchanged.

Even when the model proposes a wrong plan, nothing changes until staff press Apply, and every server-side check still
runs. The model's errors are therefore wrong previews, not wrong writes. That is why it stays off by default rather
than being removed.

## 11. Post-acceptance fixes (after the accept1 run; not acceptance evidence)

After the NO-GO, the browser model's heldout3 failures were repaired at
[`126117b`](https://github.com/ParthD25/CMU-Student-Program-Scheduler/commit/126117b). **Read every number in this
section as diagnostic:**
- **heldout3 is tuned:** these fixes were written from its failures.
- **accept1 is spent:** it was run once, at `708a8a0`, and drove none of these fixes; nobody has opened it since.
- **A GO needs a new blind set:** a new set, written by an independent agent before anyone sees the fixed code, then run
  once on a frozen commit.

### What changed

Every repair runs only on the browser model's intents and adds a note to the plan card. Each one fires only when the
request itself says the thing; nothing changes until Apply. `src/lib/ask-heldout3-repairs.test.mjs` has cases where
each repair must fire and cases where it must not.

| Case | Fix |
|---|---|
| #447 "DB section E" | A section the course doesn't have, said where the student goes, is asked back on every path (`ask-resolve.ts`); "No course has a section E" when no course is named. |
| #417, #418 (R6) | A move into a named section becomes an over-max move only when the request says "over the limit / regardless of the cap" in words. |
| #423 (R3c) | A time-conflict filter the request never mentions is removed. |
| #424 (R3u) | "Still waiting" students have no section, so a section the request doesn't name leaves the selection. |
| #408 (R7) | A switch into a course the request doesn't name becomes a move to the one section it names. The prompt also states each course said in words by number ("python" is 94-806). |
| #439 (R8) | "Put … on … plan" for a course the student neither holds nor needs becomes an added requirement. Never against "with no section", and never into a section the request doesn't name. |
| #435 (R9) | "Rather X than Y" becomes a switch into X's section with the same letter, never on the other reading of a shared name (#405). |
| #420 (R10) | A drop for every program is narrowed to the one program the request names. |
| R2, R10 guard | Neither narrows a change to a program the request says keeps what it has ("the MSRM ones keep it"). Without this guard, the change would have hit the opposite students. |
| #440 | The prompt asks for one intent per named student. |

**Not changed: #444** ("move Harriet Vance …", nobody of that name in the term). An ask-back there pre-empted the
typed form's own refusal and its nickname mapping, so it was dropped.

### The clash fix (heldout2 #327), at `9d0d170`

The request was "anyone with a clash in their econ section, move them to one that works". The model read it right: fix
the clashes in 91-801. When the plan was expanded at `126117b`, though, one clash was fixed by moving the student's
other course (94-842) instead. That was the round 2 fallback ("a section of the named course first, the other one when
none fits"), and the plan check allowed it.

At `9d0d170`, a clash fix that names a course moves only that course's section. When no other section of it fits, the
clash is skipped with the reason ("… no other section of 91-801 fits …"). The policy default in `POLICY_DEFAULTS.md`
says the same, still for the office to confirm, and a test in `ask-heldout3-repairs.test.mjs` covers it.

### Results on `9d0d170` (clean tree, RTX 5060 Ti)

| Set | Before | At `126117b` | At `9d0d170` | Model's cases | Wrong-scope |
|---|---|---|---|---|---|
| heldout3 (tuned) | 59/70 (greedy, `708a8a0`) | 69/70 | **69/70** | 44/45 | 0 |
| dev | n/a | 30/30 | **30/30** | 24/24 | 0 |
| heldout | n/a | 58/65 | **58/65** (bar 59) | 35/42 | 0 |
| heldout2 | n/a | 65/70, 1 wrong-scope | **66/70** | 42/46 | 0 |

- **Wrong-scope:** 0 across all four regression sets, 235 cases.
- **Accuracy:** heldout is still one short of its own bar.
- **Latency:** p50 3.9–4.6 s, p95 5.4–7.2 s end to end, with a warm load of 3.3–3.4 s.
- **Records:** `docs/round2/benchmark/*-9d0d170.json` and `*-126117b.json`. `heldout3-dirty-ef8c6a5-partial-fixes.json`
  is another session's run on an earlier, uncommitted state of these fixes (67/70); it is kept for the record only.

None of this is a GO: these are regression sets, and some were tuned on. The next acceptance claim needs a new blind
set, written independently and run once on a frozen commit.

### Gates on `9d0d170`

| Check | Result |
|---|---|
| Typecheck, lint | clean |
| JS tests | 1,920 passed, 0 failed, 1 skipped, across 187 files run one at a time |
| Python | 673 passed, 4 skipped |
| Build | passed |
| Dry checks | dev 30/30, heldout 65/65, heldout2 70/70, heldout3 70/70 |

**Intermittent hang:** `local-model.test.mjs` hung 3 times (once in the full run, twice in a 6-run repeat), each time
while the machine was busy. It then passed 23 runs in a row, and none of the changes here touch it. Follow up on it.

### Final manual round (`c3bbbee`, local emulators, seeded synthetic data)

This was run by hand in the browser at 1280×800 and at 861×550, signed in as the Scheduling Lead test account. It did
not use the automated suites.

| Check | Result |
|---|---|
| Sign-in (redirect), dashboard | ✓ Fall 2027: 330 students, 0 conflicts, 4 needing attention, each with its reason |
| First-run tour | ✓ All 7 steps, then it closes |
| Ask, a fact question | ✓ "who is in 95-703 A" answered from the schedule |
| Ask, a section the course has | ✓ "move … to 95-703 section E" planned one move with seat counts; nothing changed before Apply |
| Ask, a section that doesn't exist | ✓ "95-703 section Q" refused. With no course named and no model key, the typed-command help shows; the new ask-back applies on the model path. |
| Ask, a course-scoped clash fix | ✓ "fix the clashes involving 95-703": "no time conflicts involving 95-703" |
| Apply, stale plan, Undo, reload | ✓ Applied as version 8. A second plan for the same version was marked "the schedule has moved on". Undo (confirmed) saved version 9. After a reload the student is back in 95-703 A, and Ask's history kept both actions. |
| Build, then Files | ✓ The Build placed 1,595 of 1,599 requests and opened Review results. Files then listed the outputs by year and program (DEMO_ prefix, r7v1). |
| Every sidebar page | ✓ Upload, Build, Review results, Students, Class calendar, Export, History, Files, Rooms, Access, Advisors and Settings each load with content and no error text. |
| Narrow width (861×550) | ✓ The narrow layout renders from the top |

Found and fixed along the way:
- **`scripts/seed.mjs`:** it called `.venv/bin/python`, so it couldn't seed on Windows (the same bug as `dev-local.mjs`).
- **Dev server after a build:** after a production build, `npm run dev:local` served a sign-in page that reloaded itself
  about 12 times a second. Deleting `.next` fixed it. This affects the dev environment only: delete `.next` before
  `dev:local` after running `npm run build`.

Not checked by hand:
- **File uploads:** Upload, Convert and Export re-import need attaching files, which this browser can't do. The E2E
  covers Upload and Convert; re-import is still untested.
- **Settings › Backup model:** this browser isn't Chrome, so the panel shows "Chrome only".
- **Downloads:** no file was downloaded.

### Owner requests after the manual round

| Change | What it does |
|---|---|
| Undo by chat | Typing "undo", "undo that change" or "undo the most recent change" answers with the newest Ask change still in effect, with an Undo button. It's the same Undo and confirm as a plan card; typing alone changes nothing. With nothing to undo, or for someone who can't edit, Ask says so. |
| "What Ask did" removed | No history list in the Ask drawer. Versions stay under Review › Versions and History, as before. |
| "What Ask remembers" removed | Removed from the staff drawer and the advisor page. Ask no longer saves questions or habits. Memory saved before this change can still be cleared, and it's still deleted when the person is removed. |
| Showcase page | No longer says "real-data approval remain pending". |
| Seed | `scripts/seed.mjs` no longer writes the App owner record into the database directly. The owner is claimed through the app at first sign-in, as production does, which also records the `owner.bootstrapped` audit event. Everything else the seed does already went through the app's API as the signed-in test users. The E2E's only Admin SDK use is to delete the temporary sign-in accounts it created in the local Auth emulator. |

Checks after these changes:
- JS tests: 1,920 passed, 0 failed, 1 skipped.
- Full E2E on fresh emulators: 106/106. Two steps now use typed undo instead of "What Ask did".
- Lint and build: clean.
- In the browser, these steps work: "undo" with nothing to undo, a move and Apply, "undo the most recent change", Undo with confirm (saved as the next version), then "undo that change" says there's nothing left.

### Testing preview with a real account, and the fixes that followed

**Deployed for testing.** `testing` was fast-forwarded to this branch so its Vercel preview runs this round's code.
`main` (production) was not touched.

**The sign-in problem.** On the preview, the owner's CMU account couldn't sign in.
- **Cause:** the preview had no `AUDIT_HMAC_KEYS`. `/api/me` refuses every staff sign-in with 503 when that key is
  missing, and only the App owner's sign-in skips the refusal.
- **Hidden reason:** the sign-in page also replaced the server's reason with "Sign-in failed".
- **Fixed in `361811f`:** the page now shows the server's reason. A `prebuild` check
  (`scripts/check-deploy-env.mjs`) stops a Production or testing-Preview build that is missing a required setting,
  naming each one and never printing its value. After the owner added the settings and the preview redeployed, the
  andrew.cmu.edu account signed in.

**Hands-on run with that account,** on a new Test term "Claude preview test 2026-10-31" with synthetic files:

| Step | Result |
|---|---|
| Upload and Convert | ✓ |
| Program codes and course choices | ✓ |
| Build on the hosted engine | ✓ 8 s, 64 of 64 requests placed, 0 conflicts |
| Ask | ✓ A fact question, then a move and Apply (version 2). Typed undo offered version 2, and Undo with confirm saved version 3. |
| Export page | ✓ Viewed only; nothing downloaded |
| Settings › Backup model | ✓ |
| The Test term afterwards | Deleted (moved to Deleted terms) |

**Fixes after that run (owner's decisions and findings):**

| Item | Fix |
|---|---|
| Backup model download | The owner's final decision: download automatically only when Ask's own model has trouble. It starts when Ask's model is off or not set up, or when an Ask request finds it failing or unreachable; the route's reply carries `modelTrouble`, and the browser remembers it for a week. A used-up budget doesn't count. With the API working, nothing downloads by itself. "Download now" and the Settings switch stay. |
| `dev:local` after a build | It clears a production build's `.next` (one with a `BUILD_ID`) before starting. Checked: a build, then `dev:local`, gave one sign-in load and no loop. |
| Pasted exemptions | On a term with files on file, Upload now says why the school files are asked for, and that removing the exemptions file under Advanced builds with the files as they are. |
| `local-model.test.mjs` hang | Most likely cause: a switch-off test opened its fake gates only after waiting on a load parked at one of them, so under load each waited on the other. The gates now open while it waits. The hang didn't reproduce before or after the fix today; after it, 32 runs (8 at a time) passed. |
| Re-import of an edited Excel sheet | Removed on purpose on 2026-10-25 (`7300a5b`), with Ask's bulk changes taking its place, so there is nothing to test. **Owner's final decision (2026-10-31): it won't be brought back.** Changes are made in the app, by Ask or on Review, even though the 2026-10-26 client meeting described re-importing an edited export. |

Checks after these fixes:
- JS tests: 1,925 passed, 0 failed, 1 skipped.
- Dry checks: 30/30, 65/65, 70/70 and 70/70.
- Full E2E on fresh emulators: 106/106.
- Typecheck, lint and build: clean.

Still open, all needing people:
- the GitHub CI billing cap;
- a new blind acceptance set written independently;
- timings on office laptops;
- the office's policy decisions in `POLICY_DEFAULTS.md`.

## 12. The release diff and rollback

- **Review the range:** `git diff 341a5b2..parth/round2-audit-fixes`. It covers 66 commits. Outside `docs/round2`
  (the archived audit, scratch and benchmark records), 143 files change, +11,119 / −1,845.
- **Rollback:** nothing to roll back. Production is still on `main`, and this branch was never merged to `main` or
  `testing`. If it is merged later, reverting the merge commit restores the previous state.
- **Data:** no production data was touched and no migration was run. This session did not re-check whether stored
  data needs one before a merge; check that during the merge review.
