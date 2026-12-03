// Sharing permissions (round 5 §2): two settings on every share, chosen when the person is added and changeable later,
// like a shared document: "Access" (can edit, or read only) and "Allow download/export". One place per kind of person,
// so the access-row listener (access-watch.ts) carries every change to an open tab:
//   advisors  access/{email} with role "advisor": `access: "edit" | "read"`, `download: boolean`
//   staff     access/{email}: role "viewer" is read-only staff (admin, editor and super admin can edit), `download`
// Rows written before round 5 have neither field and keep exactly what they did: an advisor reads (change requests)
// and downloads their workbook; staff download. Pure, shared by the routes, the browser and node:test. The server
// decides with permissionsOf on every request; the browser only hides what isn't allowed.
import type { Role } from "./types";

export interface Permissions {
  /** Staff: may change schedules (editor and up). Advisors: "Can edit" applies changes directly (§3). */
  canEdit: boolean;
  /** Downloads, exports, printing and emailing files; off also turns on the screenshot deterrence (§5). */
  canDownload: boolean;
}

export const NO_PERMISSIONS: Permissions = { canEdit: false, canDownload: false };

export type AdvisorAccess = "edit" | "read";

/** The one sentence every download or export route answers with when the caller's download is off. */
export const DOWNLOAD_REFUSAL = "Your access doesn't include downloads. Ask the program office if you need the file.";
/** A read-only advisor on the direct-edit route. */
export const ADVISOR_READ_ONLY = "Your access is Read only. Use Request a change.";
/** A read-only staff member (role viewer) on a write. */
export const STAFF_READ_ONLY = "Your access is Read only. Ask a super admin if you need to make changes.";
/** What an open edit dialog says when the access listener turns edit off under it. */
export const ACCESS_NOW_READ_ONLY = "Your access changed to Read only.";

const field = (row: unknown, key: string): unknown => (row && typeof row === "object" ? (row as Record<string, unknown>)[key] : undefined);

/** An advisor row's access: "edit" only when written so; a legacy row (no field) reads. */
export const advisorAccessOf = (row: unknown): AdvisorAccess => (field(row, "access") === "edit" ? "edit" : "read");

/** A row's download flag: a legacy row (no field) keeps downloads on; otherwise exactly what was written. */
export const downloadOf = (row: unknown): boolean => {
  const v = field(row, "download");
  return v === undefined || v === null ? true : v === true;
};

/**
 * What `role` (already decided by roles.roleFor from the same row) may do. The super admin always may do everything
 * (their own row, if any, can't take it away: they manage every row). `row` is the access/{email} doc, or a bare
 * role string from older callers (no fields: the legacy defaults).
 */
export function permissionsOf(role: Role | null | undefined, row: unknown): Permissions {
  switch (role) {
    case "superadmin":
      return { canEdit: true, canDownload: true };
    case "admin":
    case "editor":
      return { canEdit: true, canDownload: downloadOf(row) };
    case "viewer":
      return { canEdit: false, canDownload: downloadOf(row) };
    case "advisor":
      return { canEdit: advisorAccessOf(row) === "edit", canDownload: downloadOf(row) };
    default:
      return NO_PERMISSIONS;
  }
}

/** "Can edit · download on" for the Access page and the log. */
export function permissionsLabel(p: { access: AdvisorAccess | "edit" | "read"; download: boolean }): string {
  return `${p.access === "edit" ? "Can edit" : "Read only"} · ${p.download ? "download on" : "download off"}`;
}

/** History's sentence for a permissions_changed entry (round 5): "erin changed edie@school.edu (advisor) from Read only
 *  · download on to Can edit · download off". `who` shortens the actor the way the page does. */
export function permissionsSentence(
  e: { actor: string; email: string; role?: string | null; access?: "edit" | "read"; previousAccess?: "edit" | "read" | null; download?: boolean; previousDownload?: boolean | null },
  who: (email: string) => string = (x) => x,
): string {
  const before = permissionsLabel({ access: e.previousAccess ?? "read", download: e.previousDownload ?? true });
  const after = permissionsLabel({ access: e.access ?? "read", download: e.download ?? true });
  return `${who(e.actor)} changed ${e.email}${e.role === "advisor" ? " (advisor)" : e.role ? ` (${e.role})` : ""} from ${before} to ${after}`;
}
