"use client";
// The Access page's helpers that the staff list (page.tsx) and the Advisors tab (AdvisorsManager.tsx) both use: the
// Action column's words for an access log row, a permissions change in words, who may "Sign out everywhere" on a row,
// and the hook that does it. Round 10 (F6): moved out of page.tsx unchanged.
import { useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import * as api from "@/lib/api";
import { accessWords, roleChangeWords } from "@/lib/event-words";
import { errorText } from "@/lib/files";
import { signoutConfirmBody, signoutText } from "@/lib/owner-text";
import { permissionsLabel } from "@/lib/permissions";
import type { AccessLogEntry, Role } from "@/lib/types";

/** Round 9 (QA U17): a staff row's add, change or remove is one plain sentence ("Added as Editor", "Changed from Editor
 *  to Admin", "Removed (was Admin)", "Admin access updated"), never "none → Admin". */
export const ROLE_ACTIONS: ReadonlySet<string> = new Set(["add", "update", "remove"]);
/** A failed revoke says so (the access change stands either way: their next request is refused); a transfer the
 *  system cancelled at the 48-hour mark says why (round 6.1). */
export const actionWord = (l: AccessLogEntry) => {
  if (l.result === "failed") return "Sign-out everywhere failed";
  if (l.action === "ownership_transfer_cancelled" && l.transfer?.cancelledBy === "system:recipient_ineligible") return "App ownership transfer cancelled (the recipient was no longer eligible)";
  if (l.action === "ownership_transfer_cancelled" && l.transfer?.cancelledBy === "system:owner_changed") return "App ownership transfer cancelled (ownership changed in the meantime)";
  if (ROLE_ACTIONS.has(l.action)) return roleChangeWords(l.previousRole, l.role);
  return accessWords(l.action); // round 9 (QA A1, U3): the one set of plain words (event-words.ts)
};
/** "From Read only · download on to Can edit · download off" for a permissions_changed entry (round 5; round 9, QA U17:
 *  no arrow). Round 10 (A6): an advisor's "every term once it's final" turned on or off is said after it. */
export const permissionsChange = (l: AccessLogEntry) => {
  const auto = l.autoPublished !== undefined && l.previousAutoPublished !== undefined && l.autoPublished !== l.previousAutoPublished;
  return `From ${permissionsLabel({ access: l.previousAccess ?? "read", download: l.previousDownload ?? true })} to ${permissionsLabel({ access: l.access ?? "read", download: l.download ?? true })}${auto ? ` · every term once it's final ${l.autoPublished ? "on" : "off"}` : ""}`;
};

/** Round 6 §4.1: who may "Sign out everywhere" on a row: the App owner on every row, a co-owner too (round 9; the owner
 *  isn't a row), a super admin on rows below super admin (the server decides again). */
export const maySignOut = (viewer: { owner: boolean; coOwner?: boolean; role: Role }, rowRole: Role) =>
  viewer.owner || (viewer.role === "superadmin" && (viewer.coOwner === true || rowRole !== "superadmin"));

/** "Sign out everywhere" (round 6 §4.1, a lost or shared computer): confirm, POST /api/access/signout, say what happened,
 *  reload the log. The person's access isn't changed. */
export function useSignOutEverywhere(onDone: () => Promise<void>) {
  const { confirm, dialog } = useConfirm();
  const [signingOut, setSigningOut] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (email: string) => {
    const ok = await confirm({ title: `Sign ${email} out everywhere?`, body: signoutConfirmBody(email), confirmLabel: "Sign out everywhere" });
    if (!ok) return;
    setSigningOut(email);
    setResult(null);
    try {
      const r = await api.signOutEverywhere(email);
      setResult(signoutText(email, r.result));
      await onDone().catch(() => undefined);
    } catch (e) {
      setResult({ ok: false, text: errorText(e) });
    } finally {
      setSigningOut(null);
    }
  };
  return { run, signingOut, result, dialog };
}
