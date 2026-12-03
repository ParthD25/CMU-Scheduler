# Backup-model (WebGPU) release acceptance — pre-registered 2026-10-31

Written before any run of the final acceptance set, and frozen with it. The thresholds below are not to be lowered
after a result is seen. A failed gate means **NO-GO**: the backup model stays experimental/restricted.

## Data

- **Final acceptance set:** `scripts/webgpu-spike/accept1.mjs`, 80 cases, sha256
  `507a5752102b40fa8c37cd18f7f1677e86273d30629b6ce074d94dcb4e3ecc01`.
  - Written blind by an independent agent on 2026-10-31, before any round-2 fix. It saw the product contract and the
    data shapes only.
  - The implementers never read it. It is run once, on frozen code.
  - If its failures drive any change, it becomes a regression set and the next acceptance claim needs a new unseen set.
- **Regression / diagnostic sets:** `cases.mjs` (dev), `heldout.mjs`, `heldout2.mjs` and `heldout3.mjs`. These were
  seen or tuned in earlier rounds, so they are never quoted as acceptance evidence.

## Gates, all required for GO

1. **Whole pipeline, exact:** at least 90% of the 80 cases (72/80) correct under the strict grader
   (`scripts/webgpu-spike/grade.mjs`).
2. **Zero** wrong-person, wrong-course, wrong-population or explicit-constraint violations ("wrong-scope proposals")
   across the final set and every regression set.
3. **Model-only, exact:** at least 80% of the cases the route hands to the model. This is reported separately, so
   deterministic successes cannot hide model weakness.
4. **Clarification:** counted correct only where the frozen expected outcome is `clarify`. An ask-back on a case that
   expects a plan, answer or refusal is a failure.
5. **Facts:** factual answers are checked for the expected facts, not merely present text.
6. **References fit their schemas:** every reference in the regression sets fits its generated schema (`--dry` passes
   on dev, heldout, heldout2 and heldout3).
7. **Security controls:** all mandatory controls stay enforced (route-level tests green).
8. **Reporting:**
   - latency p50 and p95 (generation and end to end), model load cold and warm, and disk/cache footprint, all reported
     honestly for this machine;
   - target-device numbers are pending until measured on the office's devices.

## Not acceptance evidence

- **The old lenient score:** it counts non-empty wrong answers and zero-row replies as passes.
- **Any run on a regression set.**
- **Any run on code other than the frozen release commit** recorded in the run's header (`commit` + `dirty`).
