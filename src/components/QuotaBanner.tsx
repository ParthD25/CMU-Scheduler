"use client";
// PR Q: one line on every page while the daily database limit is reached (the Spark plan's 50,000 reads a day). Any
// API call that meets it raises the line (api.ts request → quota-text.noteFailure), including the reads a page used to
// swallow and then show what it already had; it stays up until midnight Pacific, when the limit resets (a call that
// succeeds meanwhile, the engine say, says nothing about the database's reads). Nothing to press.
import { useSyncExternalStore } from "react";
import { QUOTA_BANNER, QUOTA_BANNER_DETAIL, quotaNow, subscribeQuota } from "@/lib/quota-text";
import { Notice } from "./ui";

export function QuotaBanner() {
  const reached = useSyncExternalStore(subscribeQuota, quotaNow, () => false);
  if (!reached) return null;
  return (
    <div className="shell-banner" role="status">
      <Notice tone="warn" title={QUOTA_BANNER}>
        {QUOTA_BANNER_DETAIL}
      </Notice>
    </div>
  );
}
