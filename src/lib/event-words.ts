// Plain words for what the audit and the access log record (round 9, QA U3, U17): no underscores, no arrows, e.g.
// "Change undone", "Advisor edit", "Added as Admin". Pure, so node --test loads it and every page can share it. Round 10
// (F7): the chain's event types too ("Final schedule amended", "Monitor viewed"), never a dot or an underscore.
import type { AuditType } from "./audit-chain";
import type { AccessLogEntry, AuditAction, Role } from "./types";

export const ROLE_WORD: Record<Role, string> = { superadmin: "Super admin", admin: "Admin", editor: "Editor", viewer: "Viewer (read only)", advisor: "Advisor" };

/** A label for each audit action (History's Action column, a dashboard row's tag). */
export const AUDIT_WORDS: Record<AuditAction, string> = {
  term_created: "Term created",
  term_archived: "Term archived",
  term_deleted: "Term deleted",
  term_restored: "Term restored",
  dataset_uploaded: "File uploaded",
  mapping_saved: "Column mapping saved",
  choices_synced: "Choices synced",
  choice_set: "Choice set",
  choice_undone: "Choice undone",
  sheet_questions_synced: "Exemptions sheet questions found",
  sheet_answer_set: "Exemptions sheet answer",
  sheet_answer_undone: "Exemptions sheet answer undone",
  run_created: "Schedule built",
  move: "Move",
  drop: "Drop",
  add: "Add",
  swap: "Swap",
  override: "Exemption overridden",
  lock: "Lock",
  unlock: "Unlock",
  undo: "Undo",
  batch: "Change applied",
  run_finalized: "Marked final",
  run_unfinalized: "Final mark removed",
  run_labelled: "Run named",
  restore: "Restored",
  export: "Export",
  copy_ids: "IDs copied",
  acknowledge: "Check acknowledged",
  mark_sent: "Marked sent",
  advisor_view: "Advisor view",
  advisor_asked: "Advisor asked",
  change_requested: "Change requested",
  change_withdrawn: "Request withdrawn",
  change_approved: "Request approved",
  change_rejected: "Request rejected",
  advisor_edit: "Advisor edit",
  advisor_edit_reverted: "Edit reverted",
  ask_change_applied: "Change applied",
  ask_change_undone: "Change undone",
  // round 10 (F1): the settings edits stream K records (K5)
  room_capacity_changed: "Room capacity changed",
  term_settings_changed: "Term settings changed",
  section_max_changed: "Section max changed",
  section_room_changed: "Section room changed",
  // 2026-11-05 (the owner's upload lifecycle rule): a room taken off the workspace's rooms on file
  room_removed: "Room removed",
  // PR 4b-1: a room recommendation accepted, or a decision revoked (or reopened with one it depended on)
  room_decision_accepted: "Room decision accepted",
  room_decision_revoked: "Room decision revoked",
};

/** What someone did, to follow their name in a sentence ("<who> reverted an edit"), for the actions that read badly as a
 *  bare label (QA U3). The rest use the label in lower case. */
const AUDIT_VERBS: Partial<Record<AuditAction, string>> = {
  advisor_edit: "changed a section",
  advisor_edit_reverted: "reverted an edit",
  ask_change_applied: "applied a change",
  ask_change_undone: "undid a change",
  batch: "applied a change",
  change_requested: "requested a change",
  change_withdrawn: "withdrew a request",
  change_approved: "approved a request",
  change_rejected: "rejected a request",
  choice_undone: "undid a choice",
  undo: "undid a change",
  // round 10 (F7): "<who> changed a room's capacity", not "<who> room capacity changed"
  room_capacity_changed: "changed a room's capacity",
  term_settings_changed: "changed the term's settings",
  section_max_changed: "changed a section's max enrollment",
  section_room_changed: "moved a section to another room",
  room_removed: "took a room off the rooms on file",
  room_decision_accepted: "accepted a room recommendation",
  room_decision_revoked: "revoked a room decision",
};

/** A label for each access-log action (the Access page's log). */
export const ACCESS_WORDS: Record<AccessLogEntry["action"], string> = {
  add: "Added",
  update: "Changed",
  remove: "Removed",
  advisor_add: "Advisor added",
  advisor_extend: "Advisor extended",
  advisor_remove: "Advisor removed",
  advisor_expired: "Advisor expired",
  advisor_signin: "Advisor signed in",
  advisor_edit: "Advisor edit",
  advisor_revert: "Advisor undid a change",
  advisor_ask_change: "Advisor applied a change from Ask",
  sessions_revoked: "Signed out everywhere",
  permissions_changed: "Permissions changed",
  ask_prefs_cleared: "Cleared what Ask remembers",
  ownership_transfer_started: "App ownership transfer started",
  ownership_transfer_cancelled: "App ownership transfer cancelled",
  ownership_transfer_completed: "App ownership moved",
  co_owner_added: "Made a co-owner",
  co_owner_removed: "No longer a co-owner",
};

/** Round 9 (QA A1): what a Can-edit advisor did in the advisor view, written by the advisor routes with the change
 *  itself; the Access page's advisor log shows them next to the grants, so the owner sees edits without opening History. */
export const ADVISOR_ACTIVITY: readonly AccessLogEntry["action"][] = ["advisor_edit", "advisor_revert", "advisor_ask_change"];
export const isAdvisorActivity = (action: string): boolean => (ADVISOR_ACTIVITY as readonly string[]).includes(action);

/** "1 change", "3 changes" for an advisor_edit / advisor_revert / advisor_ask_change row's count; null when the row
 *  carries none (a whole number of at least 1). */
export const changeCountWords = (count: unknown): string | null =>
  typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? `${count.toLocaleString("en-US")} change${count === 1 ? "" : "s"}` : null;

/** "edit_reverted" -> "Edit reverted": any name the maps above don't know yet still reads as words. */
export const plainWords = (name: string): string => {
  const s = name.replace(/_+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : "—";
};

const known = <K extends string>(map: Record<K, string>, name: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(map, name) ? map[name as K] : undefined;

/** The label for an audit action; an unknown one in plain words. */
export const auditWords = (action: string): string => known(AUDIT_WORDS, action) ?? plainWords(action);

/** "reverted an edit": the audit action as a verb phrase, lower case, for "<who> <did what>". */
export const auditVerb = (action: string): string => {
  const verb = known(AUDIT_VERBS as Record<AuditAction, string>, action);
  return verb ?? auditWords(action).toLowerCase();
};

/** The label for an access-log action; an unknown one in plain words. */
export const accessWords = (action: string): string => known(ACCESS_WORDS, action) ?? plainWords(action);

/** Round 10 (F7): a label for each chain event type round 10 adds (audit-chain.ts AuditType), for the operator's
 *  Monitor events list and anything else that shows a chain entry. The types from earlier rounds read through
 *  chainWords' "<Area>: <words>" ("access.co_owner_added" is "Access: co owner added"). */
export const CHAIN_WORDS: Partial<Record<AuditType, string>> = {
  // an admin approved a change request on a FINAL term: a new version of the FINAL run (stream A, A9)
  "schedule.final_amended": "Final schedule amended",
  // a section's Max Enrollment override set or cleared (stream K, K4)
  "settings.section_max": "Section max changed",
  // a section moved to another room in the app (round 11)
  "settings.section_room": "Section room changed",
  // a room recommendation accepted, or a decision revoked or reopened (PR 4b-1)
  "settings.room_decision": "Room decision changed",
  // the operator's uid pinned at its first verified Google sign-in (F2, operator.ts)
  "operator.pinned": "Operator account pinned",
  // the App owner (copy to the operator) told of an operator sign-in (stream O, O4)
  "operator.signin_alert": "Operator sign-in alert sent",
  // the operator opened an advisor's view, read only; one per advisor per hour (stream A, A10)
  "operator.advisor_preview": "Operator previewed an advisor's view",
  // the operator opened a term; one per term per hour (the plan's Risks 1)
  "operator.viewed_term": "Operator viewed a term",
  // the operator opened Monitor (stream O, O3)
  "monitor.viewed": "Monitor viewed",
};

/** The label for a chain event type; one the map doesn't know as "<Area>: <words>" ("auth.sign_in_denied" is
 *  "Auth: sign in denied"), never a dot or an underscore. */
export const chainWords = (type: string): string => {
  const word = known(CHAIN_WORDS as Record<string, string>, type);
  if (word) return word;
  const dot = type.indexOf(".");
  const area = plainWords(type.slice(0, dot));
  const tail = type.slice(dot + 1).replace(/[._]+/g, " ").trim();
  return dot > 0 && area !== "—" && tail ? `${area}: ${tail}` : plainWords(type.replace(/\./g, " "));
};

const roleWord = (r: Role | null | undefined) => (r ? (known(ROLE_WORD, r) ?? plainWords(r)) : null);

/** The Access log's Change column for an advisor's sign-in or expiry (round 9 review), or null for any other action: a
 *  sign-in changes nothing, and an expiry ends the access while the row stays listed (greyed), so neither is "Advisor
 *  access updated" or "Removed (was Advisor)". */
export function advisorLogChange(action: string): string | null {
  if (action === "advisor_signin") return "—";
  if (action === "advisor_expired") return "Access ended";
  return null;
}

/** A role change in words (QA U17), never "none -> Admin": "Added as Admin", "Removed (was Editor)", "Changed from Editor
 *  to Admin", and "Advisor access updated" when the role stayed the same (a new end date, a new name). */
export function roleChangeWords(previousRole: Role | null | undefined, role: Role | null | undefined): string {
  const before = roleWord(previousRole);
  const after = roleWord(role);
  if (!before && !after) return "—";
  if (!before) return `Added as ${after}`;
  if (!after) return `Removed (was ${before})`;
  if (before === after) return `${after} access updated`;
  return `Changed from ${before} to ${after}`;
}

// round 10 stream O: the Monitor's labels for the activity record's security-relevant types from earlier rounds (the
// rest read through chainWords' "<Area>: <words>"); CHAIN_WORDS (round 10's own types) wins where both name one
/** Labels the Monitor's events list uses for the older types a security review reads most (round 10, O3). */
export const MONITOR_EVENT_WORDS: Readonly<Record<string, string>> = {
  "auth.sign_in": "Signed in",
  "auth.sign_in_denied": "Sign-in refused",
  "auth.sessions_revoked": "Signed out everywhere",
  "access.added": "Access added",
  "access.removed": "Access removed",
  "access.role_changed": "Role changed",
  "access.permissions_changed": "Permissions changed",
  "access.updated": "Access row updated",
  "access.extended": "Advisor access extended",
  "access.expired_seen": "Advisor access ended",
  "owner.bootstrapped": "App owner claimed (first sign-in)",
  "owner.identity_mismatch": "App owner's address from another account",
  "owner.transfer_initiated": "Ownership transfer started",
  "owner.transfer_cancelled": "Ownership transfer cancelled",
  "owner.transfer_completed": "Ownership transfer completed",
  "data.export": "Download or export",
  "data.export_client_reported": "File made in the browser",
  "data.import": "Upload",
  // legacy, no longer written (the app sends no email since 2026-10-29); production holds such rows
  "email.sent": "Email sent",
  "email.failed": "Email failed",
  "audit.verified": "Integrity check",
  "audit.key_rotated": "Signing key rotated",
  "workspace.created": "Workspace created",
  "workspace.member_added": "Added to a workspace",
  "workspace.member_removed": "Removed from a workspace",
  // legacy, no longer written (the sending account is gone)
  "settings.smtp_saved": "Sending account saved",
  "settings.smtp_removed": "Sending account removed",
  "settings.model_saved": "Model key saved",
  "settings.model_removed": "Model key removed",
  "settings.model_toggled": "Model key turned on or off",
  "term.purged": "Term deleted for good",
};
/** The Monitor's label for an entry's type: round 10's own words, then the ones above, then chainWords' fallback. */
export const monitorEventWords = (type: string): string =>
  Object.prototype.hasOwnProperty.call(CHAIN_WORDS, type) ? chainWords(type) : (known(MONITOR_EVENT_WORDS, type) ?? chainWords(type));
// end round 10 stream O
