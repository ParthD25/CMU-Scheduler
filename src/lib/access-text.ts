// The Access page's words (round 9 wave 2, stream D): the role pills and their one-line descriptions (QA A9), the access
// review's help line and refusal (QA S4, S5), turning a staff member into an advisor (QA A8), and an advisor's invite
// text (QA A5), which the page copies for the admin to paste into their own email (the app sends no email, 2026-10-29). Pure (no Firebase), so the browser,
// the route and node --test share one copy.
import { longDate, scopeLabel } from "./advisors";
import type { ChipTone } from "../components/ui";
import type { Role } from "./types";

// ---------- roles (QA A9: "Super admin" and "Admin" looked alike) ----------
/** Each role's pill: Super admin red (it manages access), Admin blue, the rest plain, so the two never look alike. */
export const ROLE_PILL: Record<Role, ChipTone> = { superadmin: "red", admin: "info", editor: "outline", viewer: "neutral", advisor: "outline" };
/** One line on what each role can do, under its pill and under each row's role. */
export const ROLE_LINE: Record<Role, string> = {
  superadmin: "Manages this staff list, plus everything an Admin does.",
  admin: "Runs the whole workflow, creates, archives and deletes terms, and adds advisors.",
  editor: "Runs the workflow, but can't create, archive or delete terms.",
  viewer: "Sees every page of their workspaces and changes nothing.",
  advisor: "Sees only their own programs and terms, until an end date.",
};

// ---------- the access review (security T1.2) ----------
/** The refusal for anyone below super admin (QA S4): the request is a download, not a change to access. */
export const ACCESS_REVIEW_REFUSAL = "Only a super admin can download the access review.";
/** The line under the Download access review button (QA S5): who is listed, what the columns mean, and that it's logged. */
export const ACCESS_REVIEW_HELP =
  "A CSV of everyone who can sign in: the App owner, each staff member and each advisor, one row each. It shows their role, what they can actually do today, downloads, an advisor's programs, terms and end date, who added or last changed them, and their last sign-in. Each download is recorded in the activity log.";

// ---------- staff and advisors (QA A8) ----------
/** There is no one-step "Make advisor instead": a staff row already covers every program, so it goes first. Round 10
 *  (A1): said on the Advisors tab, so the staff row's Remove is named on its own page. */
export const STAFF_TO_ADVISOR =
  "To make a staff member an advisor instead, a super admin removes their staff row first (Remove, under People with access on the Access page), then add them here.";

// ---------- the Advisors tab (round 10, A1) ----------
/** /advisors for an editor or a viewer who opens it by its address (the nav item is for admins and above). */
export const ADVISORS_ADMIN_ONLY = "Only admins and super admins manage advisors.";
/** The one line left on the Access page where the advisor tools used to be. */
export const ADVISORS_MOVED = "Advisors moved to the Advisors tab.";

// ---------- an advisor's invite (QA A5) ----------
export const ADVISOR_INVITE_SUBJECT = "Your advisor access to the Heinz Program Scheduler";

export interface InviteRow {
  email: string;
  programs: readonly string[];
  termNames: readonly string[];
  newestTermOnly: boolean;
  /** Round 10 (A6): every term of the workspace once a run in it is marked final. */
  autoPublished?: boolean;
  expiresAt: string;
  access: "edit" | "read";
}

/** Why no invite can go to this advisor row yet, or null (round 9 review): an ended grant, or a grant whose picked terms
 *  have all been deleted, whose invite would read "for BIDA in no term". The page greys the Copy invite text button
 *  with it as the hover text. A newest-term grant always has a term to name. */
export function inviteBlocked(row: Pick<InviteRow, "email" | "termNames" | "newestTermOnly" | "autoPublished"> & { status: "active" | "expired" }): string | null {
  if (row.status === "expired") return `${row.email}'s advisor access has ended. Extend it first, then copy the invite text.`;
  // round 10 (A6): "every term once it's final" always has something to say, even before the first final term
  if (!row.newestTermOnly && !row.autoPublished && !row.termNames.length) return `None of ${row.email}'s terms is live any more. Use Extend to add a term, then copy the invite text.`;
  return null;
}

/** The invite, as plain text for the admin to paste into their own email (QA A5): the sign-in link, the program(s), the term(s), the
 *  end date and what they can do. No personal name: the address is the one they must sign in with. */
export function advisorInviteText(row: InviteRow, site: string): string {
  const named = row.newestTermOnly ? [`the newest term${row.termNames[0] ? ` (now ${row.termNames[0]})` : ""}`] : row.termNames;
  // round 10 (A6): the terms it covers now, and the ones it will once a run in them is marked final
  const terms = row.autoPublished ? [...named, "each term once it's marked final"] : named;
  const can =
    row.access === "edit"
      ? "You can change your students' sections directly; each change is saved as a version the scheduling team can undo."
      : "You can see your students' schedules and ask for section changes, which the scheduling team approves.";
  return [
    `You have advisor access to the Heinz Program Scheduler for ${scopeLabel(row.programs, terms)}, until the end of ${longDate(row.expiresAt)}.`,
    `To sign in, open ${site.replace(/\/+$/, "")} and sign in with Google using this address: ${row.email}. Any other address is refused.`,
    can,
    "If you weren't expecting this, reply to this message.",
  ].join("\n\n");
}
