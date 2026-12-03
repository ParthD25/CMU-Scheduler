"use client";
// Security T1.9: the App owner's banner on every page while the activity record's integrity alert is open. The server
// decides (GET /api/owner/audit/alert, owner only; the shell mounts this for the owner alone, and the route refuses
// everyone else the same way whether or not an alert is open). It asks once when the shell mounts and takes the alert
// Settings › System's Check now answered (INTEGRITY_ALERT_EVENT), so it appears and clears without a reload. A failed
// ask shows nothing: Check now still reports every problem itself.
import Link from "next/link";
import { useEffect, useState } from "react";
import * as api from "@/lib/api";
import { INTEGRITY_ALERT_EVENT, integrityBannerLead, SYSTEM_PLACE } from "@/lib/owner-text";
import type { IntegrityAlertView } from "@/lib/types";
import { Notice } from "./ui";

export function IntegrityBanner() {
  const [alert, setAlert] = useState<IntegrityAlertView | null>(null);
  useEffect(() => {
    let live = true;
    api.getIntegrityAlert().then(
      (a) => live && setAlert(a),
      () => undefined,
    );
    const fromCheck = (e: Event) => setAlert((e as CustomEvent<IntegrityAlertView | undefined>).detail ?? null);
    window.addEventListener(INTEGRITY_ALERT_EVENT, fromCheck);
    return () => {
      live = false;
      window.removeEventListener(INTEGRITY_ALERT_EVENT, fromCheck);
    };
  }, []);
  if (!alert?.open || !alert.failedAt) return null;
  return (
    <div className="shell-banner" role="status">
      <Notice tone="bad">
        {integrityBannerLead(alert.failedAt)} Open <Link href="/settings#system">{SYSTEM_PLACE}</Link>.
      </Notice>
    </div>
  );
}
