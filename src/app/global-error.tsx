"use client";
// The whole app's error boundary (2026-11-09; Next 16 global-error.js): when the root layout itself fails, this replaces
// it, so it brings its own <html>, <body> and styles (the app's stylesheets don't load here). The crash goes to the
// owner's Logs as an app crash through the API directly (the providers that install the reporter are gone by now);
// Try again re-renders the app.
import { useEffect } from "react";
import * as api from "@/lib/api";
import { reportCrash } from "@/lib/client-errors";

export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    reportCrash(error, "app", api.sendErrorReport);
  }, [error]);
  return (
    <html lang="en">
      <body style={{ margin: 0, background: "#f6f3ec", color: "#1f1b16", fontFamily: "system-ui, sans-serif" }}>
        <title>Something went wrong</title>
        <main style={{ maxWidth: 560, margin: "15vh auto", padding: "0 24px", lineHeight: 1.5 }}>
          <h1 style={{ fontSize: 22, fontWeight: 600, margin: "0 0 8px" }}>Something went wrong</h1>
          <p style={{ margin: "0 0 16px" }}>
            The app stopped working in this tab. What you saved before is still saved. Try again, or reload the page.
          </p>
          <button
            type="button"
            onClick={() => retry()}
            style={{ padding: "6px 14px", border: "1px solid #1f1b16", borderRadius: 4, background: "#fff", font: "inherit", cursor: "pointer" }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
