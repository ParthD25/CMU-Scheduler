"use client";
// The one autosave status line (round 9, F6; the rules are in src/lib/autosave.ts, the hook in src/lib/useAutosave.ts):
// "Saving…", "Saved", or "Couldn't save · Try again" with "Try again" a button that saves the newest value now. A
// polite live region that stays mounted (empty while idle), so each change of status is announced once.
import type { AutosaveStatus } from "@/lib/autosave";
import { SAVE_STATUS_TEXT } from "@/lib/autosave";

export function SaveStatus({ status, onRetry, className }: { status: AutosaveStatus; onRetry: () => void; className?: string }) {
  return (
    <p className={className ?? "small muted"} role="status" aria-live="polite">
      {SAVE_STATUS_TEXT[status]}
      {status === "error" && (
        <>
          {" · "}
          <button type="button" className="link" onClick={onRetry}>
            Try again
          </button>
        </>
      )}
    </p>
  );
}
