// 2026-11-20: the one-shot flag that starts the check after a build (build-check.ts) when Review results opens right
// after a build saved. A build saved on any page (Build, Upload, Dashboard: build-schedule.ts saveBuilt) marks the term
// with its run; Review results takes the mark once, and starts the check only when the run is still the head. Per tab
// (sessionStorage), and never a reason for a build to fail: storage that can't be read or written is ignored.
const KEY = (termId: string) => `check-after-build:${termId}`;

/** Mark that `runId` was just built for `termId`. Never throws. */
export function markCheckAfterBuild(termId: string, runId: string): void {
  try {
    sessionStorage.setItem(KEY(termId), runId);
  } catch {
    /* storage blocked: the check is still one button away on Review results */
  }
}

/** The run marked for `termId`, cleared as it is read (null when none, or storage is blocked). Never throws. */
export function takeCheckAfterBuild(termId: string): string | null {
  try {
    const runId = sessionStorage.getItem(KEY(termId));
    if (runId !== null) sessionStorage.removeItem(KEY(termId));
    return runId;
  } catch {
    return null;
  }
}
