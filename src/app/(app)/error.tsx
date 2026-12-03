"use client";
// The staff pages' error boundary (2026-11-09; Next 16 error.js): a page that throws while rendering shows this inside
// the shell (the nav and the term picker stay), the crash goes to the owner's Logs as a page crash (client-errors.ts
// reportCrash: the scrubbed message and the page's pattern, never the page's data), and Try again re-renders the page.
import { useEffect } from "react";
import { Button, Notice } from "@/components/ui";
import { reportCrash } from "@/lib/client-errors";

export default function PageError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    reportCrash(error, "page");
  }, [error]);
  return (
    <div className="stack">
      <Notice
        tone="bad"
        title="Something went wrong"
        actions={
          <Button size="sm" onClick={() => retry()}>
            Try again
          </Button>
        }
      >
        This page stopped working. What you saved before is still saved. Try again, or open another page from the menu.
        The app owner can see that it happened.
      </Notice>
    </div>
  );
}
