"use client";
// Round 5 sharing permissions in the staff pages: what isn't allowed isn't shown (no disabled buttons that tease).
// Both follow the live access row through AppProvider, so a change shows within about a second. Round 6 §7: both are
// also off while the access can't be confirmed (two checks in a row got no answer); the shell's banner says so.
import type { ReactNode } from "react";
import { useApp } from "./AppProvider";

/** Edit controls: hidden for read-only staff (role viewer). */
export function IfCanEdit({ children }: { children: ReactNode }) {
  return useApp().canEdit ? <>{children}</> : null;
}

/** Downloads, exports, printing and copying IDs: hidden while this account's download is off. */
export function IfCanDownload({ children }: { children: ReactNode }) {
  return useApp().canDownload ? <>{children}</> : null;
}
