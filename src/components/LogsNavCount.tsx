"use client";
// The small count beside Records › Logs (2026-11-09): entries not marked resolved from the last 7 days, for the App
// owner, co-owners and the platform operator (the shell mounts it for them alone; the route refuses everyone else). It
// stands in for an email to the owner, which the app doesn't send (owner decision, 2026-10-29). Asked once when the
// shell mounts and again when the Logs page marks entries (FAILURES_CHANGED_EVENT); a failed ask shows nothing.
import { useEffect, useState } from "react";
import * as api from "@/lib/api";
import { navCount } from "@/lib/failure-text";

export function LogsNavCount() {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    const ask = () =>
      api.getFailureCount().then(
        (c) => live && setN(c.unresolvedWeek),
        () => undefined,
      );
    void ask();
    window.addEventListener(api.FAILURES_CHANGED_EVENT, ask);
    return () => {
      live = false;
      window.removeEventListener(api.FAILURES_CHANGED_EVENT, ask);
    };
  }, []);
  const text = navCount(n);
  if (!text) return null;
  return (
    <span className="nav-count" title={`${n} open in the last 7 days`}>
      {text}
      <span className="sr-only"> open in the last 7 days</span>
    </span>
  );
}
