"use client";
// What happens after Ask saves a change (or its undo), wherever the Ask drawer is open. Lifted from the Review page so
// the one Ask on every page behaves the same: the tab moves to the version Ask made, a live refetch that beats the
// answer never announces the tab's own write as someone else's, an answer older than what the page already reached
// is ignored (two Applies answered out of order), and a change that landed on top of someone else's unseen change
// tells that change like a live update (3 reads, only in that case).
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";
import { useApp } from "@/components/AppProvider";
import { getStaffLive, type StaffAskWrite } from "@/lib/api";
import { jumpToChange } from "@/lib/glow";
import { LIVE_TOAST_MS, liveToast, markChanged, ownWrite, unannounced } from "@/lib/live-text";
import { showToast } from "@/lib/toast";

export function useAskApplied(on: { termId: string; runId: string; versionId: string; versionNumber: number }) {
  const { setRun, refreshTerms } = useApp();
  const router = useRouter();
  // the newest version this tab has shown for the run: a later answer moves it forward, an older one never back
  const onScreen = useRef({ runId: on.runId, id: on.versionId, number: on.versionNumber });
  useEffect(() => {
    const cur = onScreen.current;
    if (cur.runId !== on.runId || on.versionNumber > cur.number) onScreen.current = { runId: on.runId, id: on.versionId, number: on.versionNumber };
  }, [on.runId, on.versionId, on.versionNumber]);

  return useCallback(
    async (r: StaffAskWrite) => {
      ownWrite(r.versionId);
      if (onScreen.current.runId === r.runId && r.versionNumber <= onScreen.current.number) return;
      const was = onScreen.current.runId === r.runId ? onScreen.current.id : on.versionId;
      if (r.runId === on.runId && r.versionNumber > onScreen.current.number) onScreen.current = { runId: r.runId, id: r.versionId, number: r.versionNumber };
      setRun(r.runId, r.versionId); // on the new head first: the live counter then sees this tab already there
      void refreshTerms();
      if (r.parentVersionId && r.parentVersionId !== was) {
        const res = await getStaffLive(on.termId, { run: r.runId, version: r.versionId, since: was }).catch(() => null);
        if (res && !res.newRun) {
          const fresh = unannounced(res.lastChanges.entries);
          markChanged(fresh);
          const toast = liveToast(fresh, res.lastChanges.others);
          if (toast) showToast({ tone: "info", ...toast, onClick: fresh[0] ? () => jumpToChange(fresh[0], "staff", (p) => router.push(p)) : undefined }, LIVE_TOAST_MS);
        }
      }
    },
    [on.termId, on.runId, on.versionId, setRun, refreshTerms, router],
  );
}
