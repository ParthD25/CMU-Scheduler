// Server only (security T1.2; SOC 2-style CC6.2 / CC6.3). The access review: one list of everyone the app lets sign
// in, for the App owner and super admins to download (Access › People with access › Download access review) and keep
// as the evidence of a periodic review. GET /api/access/review answers it; the route only checks the role.
//   - Access (round 9, QA S2): what the person can really do TODAY, never what the row's role alone would allow: the role a
//     verified sign-in of the address is granted (roles.roleFor, the rule verifyUser applies on every request) with the
//     row's own settings (permissions.permissionsOf). A row sign-in never honours (an advisor past the end date, a
//     non-.edu address, a role the app doesn't know, an id sign-in never reads) is "No access" with downloads off. The
//     CSV says it per role: "Can edit · manages access" for a super admin, "Read only" for a viewer, and so on.
//   - Rows: the App owner line (system/owner; not a row on the Access page either), every staff row and every advisor
//     row of `access`, odd hand-written rows included (marked "not counted": the server never honours them, and a
//     review should still see them; that includes a row whose id isn't the address as sign-in reads it, lower case,
//     since sign-in only ever reads access/{the signed-in address}). A row the code can't read at all is left out and
//     counted (`notRead`, and a plain note at the end), never shown, so one odd row can't fail the whole review
//     (security T1.2). Each with role, scope (an advisor's programs and terms, by name), who added it
//     and when, who last changed it, the end date (advisors only: staff rows don't expire, plan T3.3) and the last
//     sign-in. Fields are copied ONE BY ONE from the stored doc, never spread, so nothing else a row may carry travels:
//     no uid, Google id, token, key or fingerprint (the owner record's uid and Google sub stay behind too).
//   - Last sign-in: Firebase Auth's own record (metadata.lastSignInTime: one Auth lookup per person, 5 at a time; Auth
//     lookups are not Firestore reads), or an advisor row's lastSignInAt (stamped at most hourly by /api/me) when that
//     is later. "never": no Firebase account yet. "unknown": the lookup failed; the export still goes, and the failure is
//     logged once as its type and frames (never the message: it can hold an address).
//   - Every export appends ONE chain entry BEFORE the answer leaves (data.export, source "access_review", the format
//     and the counts only, never the list or an address), so no entry means no file: a 503 in the chain's own words
//     (fail closed, like every other download). CSV goes through csv.ts, the formula guard the browser's CSVs use (a
//     name like "=HYPERLINK(…)" is written as text); ?format=json answers the same rows as JSON. Both no-store.
//   - Round 10 (O2): when a platform operator is configured (PLATFORM_OPERATOR_EMAIL, a server setting) the review says
//     so on one line of its own, never its address: it has no row, every workspace and the owner powers, so a review
//     that left it out would not be the whole list of who can sign in. JSON: `operatorConfigured`.
//   - Cost: the access rows (one read each), the owner record (1) and the advisors' picked terms (one each, by id),
//     plus the chain entry's transaction.
import { actorOf } from "./audit-actor";
import { appendAuditNow } from "./audit-chain";
import { ymdIn, parseAdvisorDoc } from "./advisors";
import { serverNow } from "./clock";
import { csvText, type CsvValue } from "./csv";
import { adminAuthLookup, adminDb, HttpError, isId, json, logError, type SignedIn } from "./firebaseAdmin";
import { operatorEmail } from "./operator";
import { readOwner, type OwnerDoc } from "./owner";
import { permissionsOf, type Permissions } from "./permissions";
import { accessEmail, expiresAtOf, isEduEmail, isStaffRole, roleFor } from "./roles";
import type { AccessReview, AccessReviewCounts, AccessReviewRow, Role, StaffRole } from "./types";

/** Firebase Auth lookups in flight at once (a few hundred rows stay well inside Auth's own rate). */
export const LOOKUPS_AT_ONCE = 5;
/** At most this many term docs are read to name the advisors' terms (each advisor picks at most 20). */
export const TERM_NAMES_MAX = 300;
export const NEWEST_TERM_ONLY = "Newest term only";
/** Round 10 (A6): an advisor who also sees every term of their workspace once a run in it is marked final. */
export const EVERY_FINAL_TERM = "Every term once it's final";

const ROLE_WORD: Record<string, string> = { superadmin: "Super admin", admin: "Admin", editor: "Editor", viewer: "Viewer (read only)", advisor: "Advisor" };
const KIND_WORD: Record<AccessReviewRow["kind"], string> = { owner: "Owner", staff: "Staff", advisor: "Advisor" };

/** The CSV's columns, in order (the JSON rows carry the same facts under their field names). */
export const ACCESS_REVIEW_COLUMNS = [
  "Kind",
  "Email",
  "Name",
  "Role",
  "Access",
  "Download/export",
  "Programs",
  "Terms",
  "Added by",
  "Added at",
  "Last changed by",
  "Last changed at",
  "End date",
  "Status",
  "Last sign-in",
] as const;

/** Any stored instant (a Timestamp, an ISO string, epoch ms, an Auth "Mon, 26 Oct 2026 14:00:00 GMT") as ISO, else null. */
const isoOf = (v: unknown): string | null => {
  const t = expiresAtOf(v);
  return t === null ? null : new Date(t).toISOString();
};
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const later = (a: string | null, b: string | null): string | null => (!a ? b : !b ? a : a >= b ? a : b);

/** "edit" / "read" from what the person may do today, "none" when sign-in grants them nothing (round 9, QA S2). */
const accessOf = (p: Permissions | null): AccessReviewRow["access"] => (!p ? "none" : p.canEdit ? "edit" : "read");

/** The role word of a staff row: a super admin the App owner made a co-owner says so (round 9). */
const staffRoleWord = (role: StaffRole, data: Record<string, unknown>): string =>
  role === "superadmin" && data.coOwner === true ? `${ROLE_WORD.superadmin} · co-owner` : ROLE_WORD[role];

/** One access/{email} doc as a review row, before its last sign-in is known. `termNames` names an advisor's picked
 *  terms by id (a term that is gone says so). `now` decides an advisor's status, as roles.roleFor does per request.
 *  null: a row the code can't read (round 9, QA N4: counted as notRead by the caller, never shown). */
export function reviewRowOf(email: string, data: Record<string, unknown>, termNames: ReadonlyMap<string, string>, now: number): AccessReviewRow | null {
  // sign-in reads access/{the token's address in lower case} and only when that is a whole address
  // (firebaseAdmin.storedAccess), so a row under any other id ("Boss@School.edu") is never read, whatever it holds
  const read = accessEmail(email) === email;
  const counted = read ? roleFor(email, true, data, now) : null; // what a verified sign-in of this address is granted today
  if (data.role === "advisor") {
    const g = parseAdvisorDoc(email, data);
    if (!g) return null; // round 9 (QA N4): an explicit check, not a `!` that throws its way to the count
    // round 9 (QA S2): the row's settings only while sign-in honours it (an ended or non-.edu advisor can do nothing)
    const p = counted === "advisor" ? permissionsOf("advisor", data) : null;
    return {
      kind: "advisor",
      email,
      name: g.name,
      role: ROLE_WORD.advisor,
      access: accessOf(p),
      download: p?.canDownload ?? false,
      programs: g.programs,
      terms: [
        ...(g.newestTermOnly ? [NEWEST_TERM_ONLY] : g.terms.map((id) => termNames.get(id) ?? `${id} (no longer exists)`)),
        ...(g.autoPublished ? [EVERY_FINAL_TERM] : []), // round 10 (A6)
      ],
      addedBy: g.addedBy,
      addedAt: g.addedAt || null,
      changedBy: g.updatedBy,
      changedAt: g.updatedAt || null,
      endsAt: g.expiresAt || null,
      status: counted === "advisor" ? "active" : read && isEduEmail(email) && g.expiresAt ? "ended" : "not counted",
      lastSignInAt: g.lastSignInAt,
      lastSignIn: g.lastSignInAt ? "recorded" : "never",
    };
  }
  const role: StaffRole | null = isStaffRole(data.role as Role | null) ? (data.role as StaffRole) : null;
  // round 9 (QA S2): the permissions of the role sign-in grants today (not of the stored role: a non-.edu or mixed-case
  // row grants nothing), with the row's own download setting
  const p = isStaffRole(counted) ? permissionsOf(counted, data) : null;
  return {
    kind: "staff",
    email,
    name: typeof data.name === "string" && data.name.trim() ? data.name.trim() : null,
    // an odd hand-written row shows what it holds (bounded), so the review can see and fix it
    role: role ? staffRoleWord(role, data) : `Unknown role (${String(data.role ?? "none").slice(0, 40)})`,
    access: accessOf(p),
    download: p?.canDownload ?? false,
    programs: [],
    terms: [],
    addedBy: text(data.addedBy),
    addedAt: isoOf(data.addedAt),
    changedBy: text(data.updatedBy),
    changedAt: isoOf(data.updatedAt),
    endsAt: null,
    status: counted && counted !== "advisor" ? "active" : "not counted",
    lastSignInAt: null,
    lastSignIn: "never",
  };
}

/** The App owner's line: role superadmin plus the owner-only powers; no end date. "Added by" is the owner it was
 *  handed over from (blank for the first owner, claimed at setup). */
export function ownerRowOf(owner: Pick<OwnerDoc, "email" | "since" | "previous">): AccessReviewRow {
  return {
    kind: "owner",
    email: owner.email,
    name: null,
    role: "App owner",
    access: "edit",
    download: true,
    programs: [],
    terms: [],
    addedBy: owner.previous?.email ?? "",
    addedAt: isoOf(owner.since),
    changedBy: "",
    changedAt: null,
    endsAt: null,
    status: "active",
    lastSignInAt: null,
    lastSignIn: "never",
  };
}

type SignInLookup = { at: string | null; known: boolean };

/** Firebase Auth's last sign-in per address (LOOKUPS_AT_ONCE at a time). No account: known, never. A failed lookup:
 *  unknown (logged once, type and frames only). */
async function authSignIns(emails: readonly string[]): Promise<Map<string, SignInLookup>> {
  const auth = adminAuthLookup();
  const out = new Map<string, SignInLookup>();
  const queue = [...emails];
  let logged = false;
  const worker = async () => {
    for (let email = queue.shift(); email !== undefined; email = queue.shift()) {
      try {
        const u = (await auth.getUserByEmail(email)) as { metadata?: { lastSignInTime?: string | null } };
        out.set(email, { at: isoOf(u.metadata?.lastSignInTime ?? null), known: true });
      } catch (err) {
        if ((err as { code?: unknown } | null)?.code === "auth/user-not-found") out.set(email, { at: null, known: true });
        else {
          if (!logged) logError(err);
          logged = true;
          out.set(email, { at: null, known: false });
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(LOOKUPS_AT_ONCE, emails.length) }, worker));
  return out;
}

/** The row with its last sign-in: the later of Auth's record and the row's own stamp. */
export function withSignIn(row: AccessReviewRow, lookup: SignInLookup | undefined): AccessReviewRow {
  const at = later(row.lastSignInAt, lookup?.at ?? null);
  return { ...row, lastSignInAt: at, lastSignIn: at ? "recorded" : lookup && !lookup.known ? "unknown" : "never" };
}

/** The review's plain note when rows were left out: how many, never what they hold (anything typed in the console). */
export function rowsNotReadNote(notRead: number): string | null {
  if (!notRead) return null;
  const one = notRead === 1;
  return `Rows not read: ${notRead}. ${one ? "One row" : `${notRead} rows`} of the access list couldn't be read, so ${one ? "it is" : "they are"} left out of this review and ${one ? "its" : "their"} contents aren't shown. Fix or remove ${one ? "it" : "them"} in the Firebase console (Firestore, the access collection), then download the review again.`;
}

export function reviewCounts(rows: readonly AccessReviewRow[], notRead = 0): AccessReviewCounts {
  // a co-owner is a super admin ("Super admin · co-owner", round 9)
  const staffRole = (word: string) => rows.filter((r) => r.kind === "staff" && (r.role === word || r.role.startsWith(`${word} · `))).length;
  return {
    rows: rows.length,
    notRead,
    owner: rows.filter((r) => r.kind === "owner").length,
    staff: rows.filter((r) => r.kind === "staff").length,
    advisors: rows.filter((r) => r.kind === "advisor").length,
    superadmins: staffRole(ROLE_WORD.superadmin),
    admins: staffRole(ROLE_WORD.admin),
    editors: staffRole(ROLE_WORD.editor),
    viewers: staffRole(ROLE_WORD.viewer),
    active: rows.filter((r) => r.status === "active").length,
    ended: rows.filter((r) => r.status === "ended").length,
    notCounted: rows.filter((r) => r.status === "not counted").length,
    neverSignedIn: rows.filter((r) => r.lastSignIn === "never").length,
    signInUnknown: rows.filter((r) => r.lastSignIn === "unknown").length,
  };
}

/** An advisor row's picked term ids worth looking up: ids of the routes' own shape only, since doc() throws on one
 *  with a "/" (a hand-written "a/b") and that would fail the whole review; any other id is no term the app made. */
function pickedTermIds(email: string, data: Record<string, unknown>): string[] {
  if (data.role !== "advisor" || data.newestTermOnly === true) return [];
  try {
    return (parseAdvisorDoc(email, data)?.terms ?? []).filter(isId);
  } catch {
    return []; // the row itself is left out below, and counted
  }
}

/** The review as of now: the owner first, then staff, then advisors, each by address. Reads only. */
export async function buildAccessReview(by: string, now = serverNow()): Promise<AccessReview> {
  const db = adminDb();
  const [people, owner] = await Promise.all([db.collection("access").get(), readOwner()]);
  const docs = people.docs.map((d) => ({ email: d.id, data: (d.data() ?? {}) as Record<string, unknown> }));
  // name the advisors' picked terms (by id; a deleted term says so); "newest term only" needs none
  const termIds = [...new Set(docs.flatMap(({ email, data }) => pickedTermIds(email, data)))].slice(0, TERM_NAMES_MAX);
  const termNames = new Map<string, string>();
  if (termIds.length) {
    const snaps = await db.getAll(...termIds.map((id) => db.collection("terms").doc(id)));
    for (const s of snaps) {
      if (!s.exists) continue;
      const name = text(s.get("name")) || s.id;
      termNames.set(s.id, s.get("status") === "deleted" ? `${name} (deleted)` : name);
    }
  }
  // one row the code can't read must not cost everyone the review: it is left out and counted, logged once as its type
  // and frames (never the message or the row: either can hold an address)
  const read: AccessReviewRow[] = [];
  let notRead = 0;
  for (const { email, data } of docs) {
    try {
      const row = reviewRowOf(email, data, termNames, now);
      if (row) read.push(row);
      else notRead += 1; // round 9 (QA N4): counted like a row that threw, nothing of it shown
    } catch (err) {
      if (!notRead) logError(err);
      notRead += 1;
    }
  }
  const order = { owner: 0, staff: 1, advisor: 2 } as const;
  const rows = [...(owner ? [ownerRowOf(owner)] : []), ...read].sort((a, b) => order[a.kind] - order[b.kind] || a.email.localeCompare(b.email));
  const signIns = await authSignIns(rows.map((r) => r.email));
  const done = rows.map((r) => withSignIn(r, signIns.get(r.email)));
  return {
    generatedAt: new Date(now).toISOString(),
    generatedBy: by,
    counts: reviewCounts(done, notRead),
    rows: done,
    note: rowsNotReadNote(notRead),
    operatorConfigured: operatorEmail() !== null,
  };
}

/** The Access cell (round 9, QA S2): what this person can really do, in words that start with "Can edit", "Read only"
 *  or "No access" (a spreadsheet filter on the first words still works), then what the role adds. */
export function reviewAccessText(r: Pick<AccessReviewRow, "kind" | "role" | "access">): string {
  if (r.access === "none") return "No access";
  if (r.kind === "owner") return "Can edit · manages access · App owner settings and handing the app over";
  if (r.kind === "advisor") return r.access === "edit" ? "Can edit (their programs only)" : "Read only (asks for changes)";
  if (r.access === "read") return "Read only";
  if (r.role === `${ROLE_WORD.superadmin} · co-owner`) return "Can edit · manages access · App owner settings (not handing the app over)";
  if (r.role === ROLE_WORD.superadmin) return "Can edit · manages access";
  if (r.role === ROLE_WORD.admin) return "Can edit · creates and deletes terms · manages advisors";
  return "Can edit";
}

/** The CSV cells of one row, in ACCESS_REVIEW_COLUMNS order. Plain words; dates as ISO (UTC) so a sort works. */
export function reviewCsvRow(r: AccessReviewRow): CsvValue[] {
  const staff = r.kind !== "advisor"; // staff and the owner see every program and term of the workspaces they're in
  return [
    KIND_WORD[r.kind],
    r.email,
    r.name ?? "",
    r.role,
    reviewAccessText(r),
    r.download ? "On" : "Off",
    staff ? "All programs in their workspaces" : r.programs.join("; "),
    staff ? "All terms in their workspaces" : r.terms.join("; "),
    r.addedBy,
    r.addedAt ?? "",
    r.changedBy,
    r.changedAt ?? "",
    r.endsAt ?? (r.kind === "advisor" ? "" : "No end date"),
    r.status,
    r.lastSignInAt ?? r.lastSignIn,
  ];
}

/** Round 10 (O2): the review's line about the platform operator, in the first columns and with no address (it lives in
 *  the server's settings only). */
export const OPERATOR_REVIEW_LINE = [
  "Platform operator",
  "(server setting; address not shown)",
  "",
  "Platform operator · Super admin",
  "Can edit · manages access · every workspace · App owner settings (not handing the app over)",
] as const;

/** The whole CSV (csv.ts: RFC 4180, the formula guard on every text cell); the operator's line (round 10, O2) after the
 *  rows when one is configured; the note, when rows were left out, is the last line, in the first column, so whoever
 *  keeps the file sees the review is short. */
export function accessReviewCsv(review: AccessReview): string {
  const rows = review.rows.map(reviewCsvRow);
  const blank = (n: number) => ACCESS_REVIEW_COLUMNS.slice(n).map(() => "");
  if (review.operatorConfigured) rows.push([...OPERATOR_REVIEW_LINE, ...blank(OPERATOR_REVIEW_LINE.length)]);
  if (review.note) rows.push([review.note, ...blank(1)]);
  return csvText(ACCESS_REVIEW_COLUMNS, rows);
}

/** "access_review_2026-10-26.csv": the program office's (Eastern) date of the export. */
export const accessReviewFileName = (at: string, format: "csv" | "json"): string => `access_review_${ymdIn(new Date(at))}.${format}`;

/** GET /api/access/review for a caller the route already checked (super admin or the App owner): build, record, answer.
 *  The chain entry is written before anything is sent; a failed one throws (the route answers 503, no file). */
export async function exportAccessReview(user: SignedIn, format: string | null): Promise<Response> {
  const fmt = format === null || format === "" || format === "csv" ? "csv" : format === "json" ? "json" : null;
  if (!fmt) throw new HttpError(400, 'format must be "csv" or "json".');
  const review = await buildAccessReview(user.email);
  const file = accessReviewFileName(review.generatedAt, fmt);
  await appendAuditNow(actorOf(user), { type: "data.export", target: { file }, details: { source: "access_review", format: fmt, ...review.counts } });
  if (fmt === "json") return json(review);
  return new Response(accessReviewCsv(review), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${file}"`,
      "cache-control": "no-store",
    },
  });
}
