// The owner's Logs in words (2026-11-09): the areas, what each code means, how the app carried on, and who met it.
// Pure, no DOM and no Node, so the Logs page, the CSV export (failure-log.ts) and node --test share one copy.
import type { FailureArea, FailureEntry, FailureRecovered } from "./types";

/** Every area, in the order the page's filter shows them. */
export const FAILURE_AREAS: readonly FailureArea[] = ["ask", "engine", "upload", "drive", "files", "auth", "database", "api", "client"];

export const AREA_LABELS: Readonly<Record<FailureArea, string>> = {
  ask: "Ask",
  engine: "Engine and build",
  upload: "Upload",
  drive: "Google Drive",
  files: "Files",
  auth: "Sign-in and permissions",
  database: "Database",
  api: "Server",
  client: "Page crash",
};

export const isFailureArea = (v: unknown): v is FailureArea => typeof v === "string" && (FAILURE_AREAS as readonly string[]).includes(v);

export const RECOVERED_CODES: readonly FailureRecovered[] = ["local_backup", "retry", "data_answer", "fallback_message"];
export const RECOVERED_WORDS: Readonly<Record<FailureRecovered, string>> = {
  local_backup: "Local backup took over",
  retry: "Retried and saved",
  data_answer: "Answered from the schedule's data",
  fallback_message: "Told the person in plain words",
};
export const isRecovered = (v: unknown): v is FailureRecovered => typeof v === "string" && (RECOVERED_CODES as readonly string[]).includes(v);

/** The codes a tab may send for the two report kinds that only the Logs keep (POST /api/errors kinds "upload" and
 *  "drive"); anything else is refused (400). */
export const FAILURE_REPORT_CODES: Readonly<Record<"upload" | "drive", readonly string[]>> = {
  upload: ["convert_failed", "workbook_unreadable"],
  drive: ["import_failed", "download_failed"],
};

/** What a code means, for the "What failed" column. Codes not listed read as their own words. */
const CODE_WORDS: Readonly<Record<string, string>> = {
  // Ask (logAskFailure's reasons)
  no_key: "Ask has no model key",
  bad_key: "The model key was refused",
  no_credit: "The model account has no credit left",
  rate_limited: "The model service said too many requests",
  timeout: "No answer in time",
  api_down: "The model service couldn't be reached",
  request_too_large: "The question was too large for the model service in one call",
  cut_off: "The model's answer was cut off at the output limit",
  budget: "Ask's daily budget was used up",
  // the database
  quota: "The daily database limit was reached",
  busy: "The database was busy and nothing was changed",
  contention: "The database was busy; the change was retried",
  // sign-in and permissions
  no_access: "Signed in without access",
  access_ended: "Signed in after their advisor access ended",
  ownership_transferred: "The former App owner signed in",
  identity_mismatch: "The owner's address from another Google account",
  operator_mismatch: "The operator's address from another Google account",
  role_too_low: "Refused: the role doesn't allow it",
  read_only: "Refused: read-only access",
  owner_only: "Refused: App owner only",
  operator_only: "Refused: platform operator only",
  network_refused: "Refused: not from a network the server allows",
  advisor_only: "Staff opened the advisor view",
  advisor_not_staff: "An advisor tried a staff page",
  downloads_off: "Refused: downloads are off for this person",
  other_site: "Refused: the request came from another site",
  reauth_required: "Asked to sign in again first",
  refused: "Refused",
  // files
  filing_gap: "A document couldn't be filed under Files",
  // the tab's reports
  uncaught_error: "An error in the page",
  page_crash: "The page crashed and showed Something went wrong",
  app_crash: "The whole app crashed and showed Something went wrong",
  convert_failed: "Convert didn't finish",
  workbook_unreadable: "A workbook couldn't be read",
  import_failed: "The Google Drive import didn't finish",
  download_failed: "Google Drive files couldn't be downloaded",
};

/** "http_500" → "The server answered 500"; an engine op's "validate_504" → "Engine (validate) answered 504". "other"
 *  (keptOf's code for one it couldn't keep, in any area) reads by its area: only Ask's is a model call. */
export function codeWords(code: string, area?: FailureArea): string {
  if (code === "other") return area === "ask" ? "Ask's model call failed" : "Another failure (its code wasn't one the Logs keep)";
  if (CODE_WORDS[code]) return CODE_WORDS[code];
  const http = /^http_(\d{3})$/.exec(code);
  if (http) return `The server answered ${http[1]}`;
  if (area === "engine") {
    const op = /^([a-z_]+?)_(timeout|\d{3})$/.exec(code);
    if (op) return op[2] === "timeout" ? `Engine (${op[1]}) ran past the page's time limit` : `Engine (${op[1]}) answered ${op[2]}`;
  }
  return code.replace(/_/g, " ");
}

const ROLE_WORDS: Readonly<Record<string, string>> = {
  owner: "App owner",
  "co-owner": "Co-owner",
  operator: "Platform operator",
  superadmin: "Super admin",
  admin: "Admin",
  editor: "Editor",
  viewer: "Viewer",
  advisor: "Advisor",
  none: "No access",
  anyone: "Anyone (not kept for the database)",
  unknown: "Not signed in",
};
export const roleWords = (role: string): string => ROLE_WORDS[role] ?? role;

/** Who met it: the address (staff), "An advisor at school.edu" or "Someone at school.edu" (an advisor, someone
 *  without access: only the domain is kept), or the role. */
export function userWords(e: Pick<FailureEntry, "email" | "domain" | "role">): string {
  if (e.email) return e.email;
  if (e.role === "operator") return "Platform operator";
  if (e.domain) return `${e.role === "advisor" ? "An advisor" : "Someone"} at ${e.domain}`;
  return roleWords(e.role);
}

export const recoveredWords = (r: FailureRecovered | null): string => (r ? RECOVERED_WORDS[r] : "");

/** The nav's small count (no number past 99). */
export const navCount = (n: number | null | undefined): string => (!n || n < 0 ? "" : n > 99 ? "99+" : String(n));

/** The note after "Mark all open … resolved": how many, and, when the press stopped short of the whole filter (its
 *  rounds used up), that some are still open. */
export function markAllNote(total: number, more: boolean): string {
  const done = total === 1 ? "1 entry marked resolved." : `${total.toLocaleString("en-US")} entries marked resolved.`;
  return more ? `${done} More are still open; press the button again.` : done;
}
