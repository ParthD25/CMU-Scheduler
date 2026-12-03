"use client";
// The Advisors tab (brief 4): admins and super admins give program advisors a temporary sign-in scoped to their
// program(s) and term(s) (an access/{email} row with role "advisor" and an end date): the Add form, the advisor rows
// with Extend, Permissions, the invite, Sign out everywhere and Remove, and the Advisor log. Round 10 (F6): moved out
// of page.tsx unchanged; round 10 (A1): the Advisors tab (/advisors) mounts it for admins and super admins.
import { CalendarPlus, Copy, Eye, UserPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useApp } from "@/components/AppProvider";
import { useConfirm } from "@/components/ConfirmDialog";
import { RuledTable } from "@/components/RuledTable";
import { Button, Chip, cx, Field, Notice, Panel } from "@/components/ui";
import {
  advisorAddError,
  advisorDateError,
  defaultAdvisorEnd,
  ADVISOR_EXPIRING_SOON_DAYS,
  calendarDaysUntil,
  endsInText,
  longDate,
  maxAdvisorEndYmd,
  newestAdvisorTerm,
  scopeLabel,
  ymdIn,
} from "@/lib/advisors";
import * as api from "@/lib/api";
import { cappedTermEnd } from "@/lib/term-calendar";
import { advisorInviteText, inviteBlocked, STAFF_TO_ADVISOR } from "@/lib/access-text";
import { setPreviewAdvisor } from "@/lib/advisor-preview";
import { changeCountWords, isAdvisorActivity } from "@/lib/event-words";
import { errorText, when, who } from "@/lib/files";
import { permissionsLabel, type AdvisorAccess } from "@/lib/permissions";
import type { AccessLogEntry, AdvisorBody, AdvisorList, AdvisorPickTerm, AdvisorRow, AdvisorWorkspace, StaffPerson } from "@/lib/types";
import dlg from "../results/shared.module.css";
import s from "./page.module.css";
import { actionWord, permissionsChange, useSignOutEverywhere } from "./shared";

type AddAdvisorBody = Extract<AdvisorBody, { action: "add" }>;
type ExtendAdvisorBody = Extract<AdvisorBody, { action: "extend" }>;

/** Round 10 (A6): "every term once it's final", as the Add form, the rows and the log say it. */
const EVERY_FINAL_TERM = "Every term once it's final";

/** The earliest end date Erin may pick: today, Heinz local (access lasts to the end of it; the server agrees). */
const todayYmd = () => ymdIn(new Date());
/** Every program code in these terms' files (round 10, A2: the server's list, its programs plus any "programs in
 *  scope"), once, A–Z. [] while none of them has files yet. */
const programsIn = (picked: readonly AdvisorPickTerm[]) => [...new Set(picked.flatMap((t) => t.programs))].sort((a, b) => a.localeCompare(b));
/** "BIDA, MISM" typed by hand → ["BIDA", "MISM"] (only when the picked terms have no files yet). */
const splitCodes = (text: string) => [...new Set(text.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean))];
/** The "Access ends" hint (round 9, QA A2): which term the default date comes from and its last day, and that it was cut
 *  to a year from today when the term ends later, so the hint and the date shown always agree. */
function advisorEndHint(term: { name: string } | null, d: { end: string | null; capped: boolean; ended: boolean }): string {
  if (!term || !d.end) return "At the end of that day; at most a year from today. Pick a term to default to its end.";
  const ends = longDate(`${d.end}T12:00:00Z`);
  if (d.ended) return `At the end of that day. ${term.name} ended ${ends}, so the default is today (the earliest allowed); at most a year from today.`;
  return d.capped
    ? `At the end of that day. ${term.name} ends ${ends}, more than a year away, so the default is a year from today (the most allowed).`
    : `At the end of that day. Default: the end of ${term.name} (${ends}); at most a year from today.`;
}

/**
 * The Advisors tab: add, extend and remove program advisors (admin or super admin), the advisor rows and the
 * advisor entries of the access log. Terms and programs come from the real term list, never typed by hand (unless a
 * picked term has no files yet). Emails travel in POST bodies, never in a URL.
 */
export function AdvisorsManager() {
  const { terms, currentWorkspaceId, staff, operator } = useApp();
  const router = useRouter();
  const [data, setData] = useState<AdvisorList | null>(null);
  // round 10 (A2): the workspaces the caller manages advisors in come with the list (owner or admin of them; every one
  // for a super admin), each with its live terms: the Add form picks one, and each row's Extend offers its own
  const managed: AdvisorWorkspace[] = data?.workspaces ?? [];
  const [chosenWorkspace, setChosenWorkspace] = useState<string | null>(null);
  const workspaceId = (managed.find((w) => w.id === chosenWorkspace) ?? managed.find((w) => w.id === currentWorkspaceId) ?? managed[0])?.id ?? "";
  const termsOf = (id: string) => managed.find((w) => w.id === id)?.terms ?? [];
  const live = termsOf(workspaceId);
  const signOut = useSignOutEverywhere(useCallback(async () => setData(await api.getAdvisors()), []));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [extending, setExtending] = useState<AdvisorRow | null>(null);
  const [permitting, setPermitting] = useState<AdvisorRow | null>(null);
  const [logFilter, setLogFilter] = useState("");
  const { confirm, dialog } = useConfirm();

  useEffect(() => {
    let alive = true;
    api.getAdvisors().then(
      (r) => {
        if (alive) setData(r);
      },
      (e) => {
        if (alive) setError(errorText(e));
      },
    );
    return () => {
      alive = false;
    };
  }, []);

  async function change(body: AdvisorBody, done: (list: AdvisorList) => string): Promise<boolean> {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const r = await api.changeAdvisors(body);
      setData(r);
      setNote(done(r));
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const rowFor = (list: AdvisorList, email: string) => list.advisors.find((a) => a.email === email);
  const covers = (row: AdvisorRow) => `${scopeLabel(row.programs, row.termNames)} until ${longDate(row.expiresAt)}`;

  const add = (body: AddAdvisorBody) =>
    change(body, (list) => {
      const row = rowFor(list, body.email);
      return row ? `${body.email} can sign in as an advisor for ${covers(row)}.` : `${body.email} added as an advisor.`;
    });

  const extend = (body: ExtendAdvisorBody) =>
    change(body, (list) => {
      const row = rowFor(list, body.email);
      return row ? `${body.email} now has advisor access for ${covers(row)}.` : `${body.email} updated.`;
    });

  /** Round 5: Can edit / Read only and Allow download/export; may narrow as well as widen; never signs them out. Only
   *  the settings changed in the dialog are sent, so one opened before another admin's change can't write it back. */
  const permit = (row: AdvisorRow, changed: PermissionChange) =>
    change({ action: "permissions", email: row.email, ...changed }, (list) => {
      const now = rowFor(list, row.email);
      const auto = now?.autoPublished ? ` · ${EVERY_FINAL_TERM.toLowerCase()}` : "";
      return `${row.email}: ${now ? `${permissionsLabel({ access: now.access, download: now.download })}${auto}` : "permissions saved"}. Their open tab follows within a second.`;
    });

  // round 9 (QA A5): adding an advisor sends nothing, so each row gives the invite to paste (the sign-in link, programs,
  // terms, end date) to paste into their own email (the app sends no email)
  const [inviteText, setInviteText] = useState<{ email: string; text: string } | null>(null);
  const copyInvite = async (row: AdvisorRow) => {
    const text = advisorInviteText(row, location.origin);
    setError(null);
    setNote(null);
    setInviteText(null);
    try {
      await navigator.clipboard.writeText(text);
      setNote(`Invite text for ${row.email} copied. Paste it into an email to them.`);
    } catch {
      setInviteText({ email: row.email, text }); // the browser refused the clipboard: show it to copy by hand
    }
  };


  // round 10 (A10): the platform operator looks at an advisor's view as they see it, read only; the address stays in
  // this tab's sessionStorage (never the URL), and the server records the look
  const preview = (row: AdvisorRow) => {
    setError(null);
    if (!setPreviewAdvisor(row.email)) {
      setError("This browser didn't allow the preview (its session storage is off); try a normal window.");
      return;
    }
    router.push("/advisor");
  };

  const remove = async (row: AdvisorRow) => {
    const ok = await confirm({
      title: "Remove advisor access",
      danger: true,
      confirmLabel: "Remove access",
      body: `${row.email} will be refused on their next request. Any change request they still have open stays listed, marked as coming from someone whose access was removed. The advisor log keeps the record.`,
    });
    if (!ok) return;
    await change({ action: "remove", email: row.email }, () => `${row.email} no longer has advisor access.`);
  };

  const rows = data?.advisors ?? [];
  const log = data?.log ?? [];
  const logEmails = [...new Set([...rows.map((r) => r.email), ...log.map((l) => l.email)])].sort((a, b) => a.localeCompare(b));
  const logRows = logFilter ? log.filter((l) => l.email === logFilter) : log;
  const termName = new Map([...terms, ...managed.flatMap((w) => w.terms)].map((t) => [t.id, t.name]));
  const workspaceName = new Map(managed.map((w) => [w.id, w.name]));
  // round 10 (A2): a Workspace column once the rows span more than one workspace (a super admin sees every one)
  const manyWorkspaces = new Set(rows.map((r) => r.workspaceId)).size > 1;
  const termsText = (l: AccessLogEntry) =>
    [
      l.newestTermOnly ? "newest term only" : l.terms?.length ? l.terms.map((id) => termName.get(id) ?? "a deleted term").join(", ") : null,
      l.autoPublished && l.action !== "permissions_changed" ? EVERY_FINAL_TERM.toLowerCase() : null, // round 10 (A6)
    ]
      .filter(Boolean)
      .join(" + ") || null;
  const scopeText = (l: AccessLogEntry) => {
    if (l.action === "permissions_changed") return permissionsChange(l);
    // round 9 (QA A1): an edit, a revert or a change applied from Ask: how many changes, in which term
    if (isAdvisorActivity(l.action)) return [changeCountWords(l.count), termsText(l)].filter(Boolean).join(" · ") || "—";
    if (l.action === "advisor_add" && l.access) return `${[l.programs?.join(", "), termsText(l)].filter(Boolean).join(" · ")} · ${permissionsLabel({ access: l.access, download: l.download ?? false })}`;
    const parts = [l.programs?.length ? l.programs.join(", ") : null, termsText(l)].filter((x): x is string => !!x);
    return parts.length ? parts.join(" · ") : "—";
  };
  const endsText = (l: AccessLogEntry) => {
    if (!l.expiresAt) return "—";
    const prev = l.action === "advisor_extend" && l.previousExpiresAt && l.previousExpiresAt !== l.expiresAt ? l.previousExpiresAt : null;
    return prev ? `${longDate(l.expiresAt)} (was ${longDate(prev)})` : longDate(l.expiresAt); // round 9 (QA U17): no arrow
  };

  return (
    <section className="stack" aria-labelledby="advisors-title">
      <Panel
        title={<span id="advisors-title">Add an advisor</span>}
        eyebrow="Program advisors · temporary, program-scoped sign-in"
        accent
      >
        <div className="stack-sm">
          <p className="small muted">
            Program advisors sign in with Google using the exact address you enter here. They see only their programs in
            their terms: the schedule sheet, each student&rsquo;s week and live seats. <strong>Read only</strong> (the
            default) advisors ask for section changes, which staff approve or reject on the term dashboard;{" "}
            <strong>Can edit</strong> advisors change sections directly, each change saved as its own version that they
            or you can undo. <strong>Allow download/export</strong> (off by default) gives them their program&rsquo;s
            workbook. Access ends on the date you set (at most a year out) and can be removed at any time. Staff never
            need this: a staff row already covers every program. {STAFF_TO_ADVISOR} Adding an advisor emails nothing:
            on their row, <strong>Copy invite text</strong> gives the sign-in link, programs, terms and end date to paste
            into an email you send yourself (the app sends no email).
          </p>
          <div aria-live="polite" className="stack-sm">
            {error && <Notice tone="bad">{error}</Notice>}
            {note && <Notice tone="ok">{note}</Notice>}
            {signOut.result && <Notice tone={signOut.result.ok ? "ok" : "bad"}>{signOut.result.text}</Notice>}
            {inviteText && (
              <Field label={`Invite text for ${inviteText.email}`} hint="The browser didn't allow copying. Select the text and copy it yourself.">
                <textarea readOnly rows={7} value={inviteText.text} onFocus={(e) => e.currentTarget.select()} />
              </Field>
            )}
          </div>
          {/* round 9 (QA A3): no key on the workspace id: the term list loading after the page (the id going from ""
              to the workspace) remounted the form and cleared what was typed; the form resets its own picks instead.
              Round 10 (A2): drawn once the list (with the managed workspaces and their terms) has arrived */}
          {data ? (
            <AddAdvisorForm
              live={live}
              workspaceId={workspaceId}
              workspaces={managed}
              onWorkspace={setChosenWorkspace}
              staff={staff}
              busy={busy}
              onSubmit={add}
            />
          ) : (
            !error && (
              <p className="small muted" role="status">
                Loading…
              </p>
            )
          )}
        </div>
      </Panel>

      <Panel flush title="People with advisor access">
        <RuledTable
          caption="People with advisor access"
          rows={rows}
          rowKey={(r) => r.email}
          rowClassName={(r) => (r.status === "expired" ? s.expired : undefined)}
          empty={data ? "No advisors yet. Use the form above to add one." : "Loading…"}
          columns={[
            { key: "email", header: "Email", mono: true, render: (r) => r.email },
            ...(manyWorkspaces ? [{ key: "workspace", header: "Workspace", render: (r: AdvisorRow) => workspaceName.get(r.workspaceId) ?? "—" }] : []),
            {
              key: "name",
              header: "Name",
              render: (r) => (
                <div className={s.cell}>
                  <span>{r.name || "—"}</span>
                  {r.note && <span className="tiny muted">{r.note}</span>}
                </div>
              ),
            },
            {
              key: "programs",
              header: "Programs",
              render: (r) => (
                <div className={s.cell}>
                  <span>{r.programs.join(", ") || "—"}</span>
                  {r.missingPrograms.map((p) => (
                    <span key={p} className="tiny tone-warn">
                      {p} is not in {r.termNames.length > 1 ? "these terms' files" : "this term's files"}
                    </span>
                  ))}
                </div>
              ),
            },
            {
              key: "terms",
              header: "Terms",
              render: (r) => (
                <div className={s.cell}>
                  {r.newestTermOnly ? (
                    <>
                      <span>Newest term only</span>
                      {r.termNames[0] && <span className="tiny muted">now {r.termNames[0]}</span>}
                    </>
                  ) : r.autoPublished && !r.terms.length ? null : (
                    <span>{r.termNames.join(", ") || <span className="muted">no live term</span>}</span>
                  )}
                  {/* round 10 (A6): the terms it covers now are in the list above (or here, for an auto-only row) */}
                  {r.autoPublished && (
                    <span className={r.terms.length || r.newestTermOnly ? "tiny muted" : undefined}>
                      {r.terms.length || r.newestTermOnly ? `+ ${EVERY_FINAL_TERM.toLowerCase()}` : EVERY_FINAL_TERM}
                      {!r.terms.length && !r.newestTermOnly && (
                        <span className="tiny muted">{r.termNames.length ? ` · now ${r.termNames.join(", ")}` : " · none final yet"}</span>
                      )}
                    </span>
                  )}
                </div>
              ),
            },
            {
              key: "permissions",
              header: "Permissions",
              render: (r) => <span className="small">{permissionsLabel({ access: r.access, download: r.download })}</span>,
            },
            { key: "expires", header: "Access ends", render: (r) => <Expiry row={r} /> },
            {
              key: "signin",
              header: "Last sign-in",
              render: (r) => (r.lastSignInAt ? when(r.lastSignInAt) : <span className="muted">never</span>),
            },
            {
              key: "actions",
              header: <span className="sr-only">Actions</span>,
              render: (r) => (
                <div className={s.actions}>
                  <Button size="sm" variant="ghost" icon={CalendarPlus} disabled={busy} aria-label={`Extend ${r.email}`} onClick={() => setExtending(r)}>
                    Extend
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} aria-label={`Permissions for ${r.email}`} onClick={() => setPermitting(r)}>
                    Permissions
                  </Button>
                  {/* round 9 (review): no invite for an ended row or one whose terms are all gone ("in no term") */}
                  <Button size="sm" variant="ghost" icon={Copy} disabled={!!inviteBlocked(r)} title={inviteBlocked(r) ?? undefined} aria-label={`Copy invite text for ${r.email}`} onClick={() => void copyInvite(r)}>
                    Copy invite text
                  </Button>
                  {/* round 10 (A3): every row here is one the viewer manages (an admin's own workspaces; every one for a
                      super admin), and the server lets admins sign those advisors out too */}
                  <Button size="sm" variant="ghost" disabled={!!signOut.signingOut} aria-label={`Sign ${r.email} out everywhere`} onClick={() => void signOut.run(r.email)}>
                    {signOut.signingOut === r.email ? "Signing out…" : "Sign out everywhere"}
                  </Button>
                  {operator && r.status === "active" && (
                    <Button size="sm" variant="ghost" icon={Eye} aria-label={`Preview the view of ${r.email}`} onClick={() => preview(r)}>
                      Preview view
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" disabled={busy} aria-label={`Remove ${r.email}`} onClick={() => void remove(r)}>
                    Remove
                  </Button>
                </div>
              ),
            },
          ]}
        />
      </Panel>
      {signOut.dialog}

      <Panel
        flush
        title="Advisor log"
        eyebrow="Newest first · entries can't be edited"
        actions={
          <select
            className={cx("input", s.select)}
            aria-label="Show log entries for"
            value={logFilter}
            onChange={(e) => setLogFilter(e.target.value)}
          >
            <option value="">All advisors</option>
            {logEmails.map((e) => (
              <option key={e} value={e}>
                {e}
              </option>
            ))}
          </select>
        }
      >
        <RuledTable
          caption="Advisor log"
          rows={logRows}
          rowKey={(l) => l.id}
          maxHeight={420}
          empty={data ? (logFilter ? "Nothing logged for this advisor yet." : "Nothing logged yet.") : "Loading…"}
          columns={[
            { key: "ts", header: "When", mono: true, render: (l) => when(l.ts) },
            { key: "actor", header: "Who", render: (l) => <span title={l.actor}>{who(l.actor)}</span> },
            { key: "action", header: "Action", render: actionWord },
            { key: "email", header: "Advisor", mono: true },
            { key: "scope", header: "Programs · terms", render: scopeText },
            { key: "ends", header: "Access ends", render: endsText },
          ]}
        />
      </Panel>

      {/* round 10 (A2): the row's own workspace's terms, never the one the Add form has picked */}
      <ExtendDialog row={extending} live={extending ? termsOf(extending.workspaceId) : []} busy={busy} onClose={() => setExtending(null)} onSubmit={extend} />
      <PermissionsDialog
        row={permitting}
        busy={busy}
        onClose={() => setPermitting(null)}
        onSubmit={async (changed) => {
          if (permitting && (await permit(permitting, changed))) setPermitting(null);
        }}
      />
      {dialog}
    </section>
  );
}

/**
 * "Expires in 45 days" · "Expiring in 3 days" / "Expiring today" (warn, within 14 days) · "Expired Oct 1, 2026" (row
 * greyed). Calendar days in Heinz local time: an end date of tomorrow is "1 day" at any hour today.
 */
function Expiry({ row }: { row: AdvisorRow }) {
  if (row.status === "expired") return <Chip tone="outline">Expired {longDate(row.expiresAt)}</Chip>;
  // counted at render, in New York calendar days: a page left open past midnight doesn't keep yesterday's count
  const days = calendarDaysUntil(Date.parse(row.expiresAt));
  const ends = endsInText(days);
  return (
    <div className={s.cell}>
      {days <= ADVISOR_EXPIRING_SOON_DAYS ? <Chip tone="warn">Expiring {ends}</Chip> : <span>Expires {ends}</span>}
      <span className="tiny muted">{longDate(row.expiresAt)}</span>
    </div>
  );
}

function AddAdvisorForm({
  live,
  workspaceId,
  workspaces,
  onWorkspace,
  staff,
  busy,
  onSubmit,
}: {
  live: AdvisorPickTerm[];
  workspaceId: string;
  /** Round 10 (A2): the workspaces the caller manages; a picker when there is more than one. */
  workspaces: AdvisorWorkspace[];
  onWorkspace: (id: string) => void;
  staff: StaffPerson[];
  busy: boolean;
  onSubmit: (body: AddAdvisorBody) => Promise<boolean>;
}) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [termIds, setTermIds] = useState<string[]>([]);
  const [newestOnly, setNewestOnly] = useState(false);
  // round 10 (A6): on by default: the advisor also sees each term of this workspace once a run in it is marked final
  const [autoPublished, setAutoPublished] = useState(true);
  const [programs, setPrograms] = useState<string[]>([]);
  const [typed, setTyped] = useState(""); // program codes typed by hand, only while the picked terms have no files
  // round 9 (QA A2): null until a date is typed; until then the end date is worked out at render from the term picked
  // (the newest live term before any pick), so it follows each pick and the term list arriving after the page
  const [typedEnd, setTypedEnd] = useState<string | null>(null);
  const [memo, setMemo] = useState("");
  const [access, setAccess] = useState<AdvisorAccess>("read");
  const [download, setDownload] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // round 9 (QA A3): another workspace's terms are no pick here; reset the picks (never the typed address or name)
  // when the workspace changes, in render as React documents, instead of remounting the whole form
  const [pickedIn, setPickedIn] = useState(workspaceId);
  if (pickedIn !== workspaceId) {
    setPickedIn(workspaceId);
    setTermIds([]);
    setNewestOnly(false);
    setPrograms([]);
  }

  // round 10 (A6): the newest term with a schedule (never a test or past term), as the server resolves it
  const newestTerm = newestAdvisorTerm(live, workspaceId);
  const picked = newestOnly ? (newestTerm ? [newestTerm] : []) : live.filter((t) => termIds.includes(t.id)); // newest first
  // round 10 (A6): with no term picked, "every term once it's final" offers the programs of this workspace's terms
  const programSource = picked.length ? picked : autoPublished && !newestOnly ? live : [];
  const known = programsIn(programSource);
  const newest = picked[0] ?? null;
  const endFrom = newest ?? live[0] ?? null; // the term the default end date comes from
  const endDefault = cappedTermEnd(endFrom, maxAdvisorEndYmd(), todayYmd()); // round 9 review: never a past day
  const expiresYmd = typedEnd ?? endDefault.ymd;

  /** A term pick changes the program list (and, through endFrom, the default end date unless one was typed). */
  const applyTerms = (ids: string[], newestOnlyNext: boolean) => {
    setTermIds(ids);
    setNewestOnly(newestOnlyNext);
    const nextPicked = newestOnlyNext ? (newestTerm ? [newestTerm] : []) : live.filter((t) => ids.includes(t.id));
    const nextKnown = programsIn(nextPicked);
    if (nextKnown.length) setPrograms((cur) => cur.filter((p) => nextKnown.includes(p)));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const address = email.trim().toLowerCase();
    const codes = known.length ? programs : splitCodes(typed);
    const err = advisorAddError(
      { email: address, programs: codes, terms: termIds, newestTermOnly: newestOnly, expiresYmd, access, download, autoPublished },
      { staff: staff.some((p) => p.email === address) },
    );
    if (err) {
      // round 9 (QA A8): an address with a staff row is told the two steps, not only that it can't be both
      setProblem(staff.some((p) => p.email === address) ? `${err} ${STAFF_TO_ADVISOR}` : err);
      return;
    }
    setProblem(null);
    const ok = await onSubmit({
      action: "add",
      email: address,
      name: name.trim() || undefined,
      programs: codes,
      terms: newestOnly ? [] : termIds,
      newestTermOnly: newestOnly,
      expiresYmd,
      note: memo.trim() || undefined,
      workspaceId: workspaceId || undefined,
      access,
      download,
      autoPublished,
    });
    if (ok) {
      setEmail("");
      setName("");
      setPrograms([]);
      setTyped("");
      setMemo("");
      setAccess("read");
      setDownload(false);
      setAutoPublished(true);
      setTypedEnd(null);
    }
  };

  return (
    <form className={s.advisorForm} onSubmit={submit} aria-label="Add an advisor" noValidate>
      <Field label="Google account email" hint="Must end in .edu, e.g. name@andrew.cmu.edu. They sign in with exactly this address.">
        <input
          type="email"
          required
          maxLength={254}
          autoComplete="off"
          spellCheck={false}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </Field>
      <Field label="Name" hint="Optional.">
        <input type="text" maxLength={80} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      {workspaces.length > 1 && (
        <Field className={s.span} label="Workspace" hint="The advisor sees terms of this workspace only. Its terms and programs are listed below.">
          <select value={workspaceId} onChange={(e) => onWorkspace(e.target.value)}>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </Field>
      )}

      <fieldset className={cx(s.group, s.span)}>
        <legend className="field-label">Terms</legend>
        {live.length ? (
          <div className={s.checks}>
            <label className={s.check}>
              <input type="checkbox" checked={newestOnly} onChange={(e) => applyTerms(termIds, e.target.checked)} />
              <span>
                The newest term only{" "}
                <span className="tiny muted">
                  (whichever term with a schedule is newest when they sign in; {newestTerm ? `now ${newestTerm.name}` : "none has a schedule yet"})
                </span>
              </span>
            </label>
            {live.map((t) => (
              <label key={t.id} className={s.check}>
                <input
                  type="checkbox"
                  disabled={newestOnly}
                  checked={!newestOnly && termIds.includes(t.id)}
                  onChange={(e) => applyTerms(e.target.checked ? [...termIds, t.id] : termIds.filter((x) => x !== t.id), false)}
                />
                <span>
                  {t.name}
                  {t.status !== "open" && <span className="tiny muted"> ({t.status})</span>}
                </span>
              </label>
            ))}
            {/* round 10 (A6): on by default; the server resolves it on every request (isPublished) */}
            <label className={s.check}>
              <input type="checkbox" checked={autoPublished} onChange={(e) => setAutoPublished(e.target.checked)} />
              <span>
                {EVERY_FINAL_TERM}{" "}
                <span className="tiny muted">(each term of this workspace once an admin marks a run in it final; never a test, demo or past term)</span>
              </span>
            </label>
          </div>
        ) : (
          <p className="field-hint">This workspace has no term yet. Create the term first; advisors are granted per term.</p>
        )}
      </fieldset>

      {known.length ? (
        <fieldset className={cx(s.group, s.span)}>
          <legend className="field-label">Programs</legend>
          <div className={s.checks}>
            {known.map((p) => (
              <label key={p} className={s.check}>
                <input
                  type="checkbox"
                  checked={programs.includes(p)}
                  onChange={(e) => setPrograms(e.target.checked ? [...programs, p] : programs.filter((x) => x !== p))}
                />
                <span>{p}</span>
              </label>
            ))}
          </div>
          <p className="field-hint">
            The programs in the {picked.length ? "picked" : "workspace's"} {programSource.length === 1 ? "term's" : "terms'"} files. The advisor sees only the ones you tick.
          </p>
        </fieldset>
      ) : (
        <Field
          className={s.span}
          label="Program codes"
          hint={
            programSource.length
              ? "The terms have no files yet, so type the codes exactly as they will appear in the files, e.g. BIDA. Separate several with commas."
              : "Pick a term first; its programs appear here."
          }
        >
          <input
            type="text"
            maxLength={200}
            autoComplete="off"
            spellCheck={false}
            disabled={!programSource.length}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </Field>
      )}

      <Field label="Access ends" hint={advisorEndHint(endFrom, endDefault)}>
        <input
          type="date"
          required
          min={todayYmd()}
          max={maxAdvisorEndYmd()}
          value={expiresYmd}
          onChange={(e) => setTypedEnd(e.target.value)}
        />
      </Field>
      <Field label="Note" hint="Optional. The advisor sees it on their page too, so write it for them.">
        <input type="text" maxLength={300} autoComplete="off" value={memo} onChange={(e) => setMemo(e.target.value)} />
      </Field>
      <Field label="Access" hint="Read only: they ask for changes and you approve them. Can edit: they change sections directly (each change is a version you can undo).">
        <select value={access} onChange={(e) => setAccess(e.target.value as AdvisorAccess)}>
          <option value="read">Read only</option>
          <option value="edit">Can edit</option>
        </select>
      </Field>
      <label className={cx("small", s.check)} style={{ alignSelf: "end" }}>
        <input type="checkbox" checked={download} onChange={(e) => setDownload(e.target.checked)} />
        <span>
          Allow download/export <span className="tiny muted">(their program workbook; off also discourages screenshots)</span>
        </span>
      </label>

      {problem && (
        <div className={s.span}>
          <Notice tone="bad">{problem}</Notice>
        </div>
      )}
      <div className={cx("cluster", s.span)}>
        {/* round 9 (QA A3): enabled with an empty address too, so the first press always does something: it adds, or
            the form says what is missing (noValidate: the page's own sentence, not the browser's bubble) */}
        <Button type="submit" variant="primary" icon={UserPlus} disabled={busy || !live.length}>
          Add advisor
        </Button>
      </div>
    </form>
  );
}

/** Extend: a later end date, and/or more programs or terms (the scope only widens; Remove and re-add narrows it). */
function ExtendDialog({
  row,
  live,
  busy,
  onClose,
  onSubmit,
}: {
  row: AdvisorRow | null;
  live: AdvisorPickTerm[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (body: ExtendAdvisorBody) => Promise<boolean>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (row && d && !d.open) d.showModal();
    if (!row && d?.open) d.close();
  }, [row]);
  return (
    <dialog ref={ref} className={cx(dlg.dialog, s.wideDialog)} onClose={onClose} aria-labelledby="extend-title">
      <div className="stack-sm">
        <h2 id="extend-title" className={dlg.dialogTitle}>
          Extend advisor access
        </h2>
        {row && <ExtendForm key={row.email} row={row} live={live} busy={busy} onClose={onClose} onSubmit={onSubmit} />}
      </div>
    </dialog>
  );
}

function ExtendForm({
  row,
  live,
  busy,
  onClose,
  onSubmit,
}: {
  row: AdvisorRow;
  live: AdvisorPickTerm[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (body: ExtendAdvisorBody) => Promise<boolean>;
}) {
  const minYmd = todayYmd();
  const currentYmd = row.expiresAt ? ymdIn(new Date(row.expiresAt)) : "";
  const [expiresYmd, setExpiresYmd] = useState(() => {
    if (currentYmd >= minYmd) return currentYmd; // still active: keep the date unless Erin changes it
    const end = defaultAdvisorEnd(live[0]);
    return end >= minYmd ? end : maxAdvisorEndYmd();
  });
  const [morePrograms, setMorePrograms] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [moreTerms, setMoreTerms] = useState<string[]>([]);
  const [newestOnly, setNewestOnly] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const hasTerm = new Set(row.terms);
  const addableTerms = row.newestTermOnly ? [] : live.filter((t) => !hasTerm.has(t.id));
  const newestTerm = newestAdvisorTerm(live, row.workspaceId); // round 10 (A6): as the server resolves it
  const scopeTerms = row.newestTermOnly || newestOnly ? (newestTerm ? [newestTerm] : []) : live.filter((t) => hasTerm.has(t.id) || moreTerms.includes(t.id));
  const inFiles = programsIn(scopeTerms);
  const has = new Set(row.programs);
  const offered = inFiles.filter((p) => !has.has(p));
  const expired = row.status === "expired";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body: ExtendAdvisorBody = { action: "extend", email: row.email };
    if (expiresYmd && expiresYmd !== currentYmd) body.expiresYmd = expiresYmd;
    const codes = offered.length ? morePrograms : inFiles.length ? [] : splitCodes(typed);
    if (codes.length) body.programs = codes;
    if (moreTerms.length && !newestOnly) body.terms = moreTerms;
    if (newestOnly && !row.newestTermOnly) body.newestTermOnly = true;
    if (!body.expiresYmd && !body.programs && !body.terms && !body.newestTermOnly) {
      setProblem("Nothing to change: pick a new end date, or add programs or terms.");
      return;
    }
    const err = body.expiresYmd ? advisorDateError(body.expiresYmd) : null;
    if (err) {
      setProblem(err);
      return;
    }
    setProblem(null);
    if (await onSubmit(body)) onClose();
  };

  return (
    <form className="stack-sm" onSubmit={submit} aria-label={`Extend ${row.email}`}>
      <p className="small">
        <span className="mono">{row.email}</span> · {scopeLabel(row.programs, row.termNames)}
        {expired ? ` · ended ${longDate(row.expiresAt)}` : ` · ends ${longDate(row.expiresAt)}`}
      </p>
      {expired && (
        <Notice tone="warn">This access has ended. Pick a new end date to restore it; the scope stays as it was unless you add to it.</Notice>
      )}
      <Field label="Access ends" hint="At the end of that day; at most a year from today.">
        <input
          type="date"
          required
          min={minYmd}
          max={maxAdvisorEndYmd()}
          value={expiresYmd}
          onChange={(e) => setExpiresYmd(e.target.value)}
          autoFocus
        />
      </Field>

      {addableTerms.length > 0 || !row.newestTermOnly ? (
        <fieldset className={s.group}>
          <legend className="field-label">Add terms</legend>
          <div className={s.checks}>
            {!row.newestTermOnly && live.length > 0 && (
              <label className={s.check}>
                <input type="checkbox" checked={newestOnly} onChange={(e) => setNewestOnly(e.target.checked)} />
                <span>
                  The newest term only{" "}
                  <span className="tiny muted">(replaces the picked terms; {newestTerm ? `now ${newestTerm.name}` : "none has a schedule yet"})</span>
                </span>
              </label>
            )}
            {addableTerms.map((t) => (
              <label key={t.id} className={s.check}>
                <input
                  type="checkbox"
                  disabled={newestOnly}
                  checked={!newestOnly && moreTerms.includes(t.id)}
                  onChange={(e) => setMoreTerms(e.target.checked ? [...moreTerms, t.id] : moreTerms.filter((x) => x !== t.id))}
                />
                <span>
                  {t.name}
                  {t.status !== "open" && <span className="tiny muted"> ({t.status})</span>}
                </span>
              </label>
            ))}
            {!addableTerms.length && !newestOnly && live.length > 0 && <span className="small muted">Already covers every live term.</span>}
          </div>
        </fieldset>
      ) : (
        <p className="small muted">Covers the newest term, whichever that is when they sign in.</p>
      )}

      {offered.length ? (
        <fieldset className={s.group}>
          <legend className="field-label">Add programs</legend>
          <div className={s.checks}>
            {offered.map((p) => (
              <label key={p} className={s.check}>
                <input
                  type="checkbox"
                  checked={morePrograms.includes(p)}
                  onChange={(e) => setMorePrograms(e.target.checked ? [...morePrograms, p] : morePrograms.filter((x) => x !== p))}
                />
                <span>{p}</span>
              </label>
            ))}
          </div>
          <p className="field-hint">Programs in the covered terms&rsquo; files that this advisor does not have yet.</p>
        </fieldset>
      ) : inFiles.length ? (
        <p className="small muted">Already covers every program in the covered terms&rsquo; files.</p>
      ) : (
        <Field label="Add program codes" hint="The covered terms have no files yet, so type the codes exactly as they will appear in the files, e.g. BIDA. Separate several with commas. Optional.">
          <input type="text" maxLength={200} autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
        </Field>
      )}

      {problem && <Notice tone="bad">{problem}</Notice>}
      <div className="cluster">
        <Button type="button" className="push" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}

/** What the Permissions dialog sends: only the settings that differ from the row it opened on. */
type PermissionChange = { access?: AdvisorAccess; download?: boolean; autoPublished?: boolean };

/** Advisors › Permissions (round 5): the two sharing settings, which may narrow as well as widen (unlike Extend). */
function PermissionsDialog({
  row,
  busy,
  onClose,
  onSubmit,
}: {
  row: AdvisorRow | null;
  busy: boolean;
  onClose: () => void;
  onSubmit: (changed: PermissionChange) => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (row && d && !d.open) d.showModal();
    if (!row && d?.open) d.close();
  }, [row]);
  return (
    <dialog ref={ref} className={dlg.dialog} onClose={onClose} aria-labelledby="permissions-title">
      <div className="stack-sm">
        <h2 id="permissions-title" className={dlg.dialogTitle}>
          Permissions
        </h2>
        {row && <PermissionsForm key={row.email} row={row} busy={busy} onClose={onClose} onSubmit={onSubmit} />}
      </div>
    </dialog>
  );
}

function PermissionsForm({
  row,
  busy,
  onClose,
  onSubmit,
}: {
  row: AdvisorRow;
  busy: boolean;
  onClose: () => void;
  onSubmit: (changed: PermissionChange) => Promise<void>;
}) {
  const [access, setAccess] = useState<AdvisorAccess>(row.access);
  const [download, setDownload] = useState(row.download);
  const wasAuto = row.autoPublished === true;
  const [autoPublished, setAutoPublished] = useState(wasAuto); // round 10 (A6)
  const same = access === row.access && download === row.download && autoPublished === wasAuto;
  return (
    <form
      className="stack-sm"
      aria-label={`Permissions for ${row.email}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (!same) {
          void onSubmit({
            ...(access !== row.access ? { access } : {}),
            ...(download !== row.download ? { download } : {}),
            ...(autoPublished !== wasAuto ? { autoPublished } : {}),
          });
        }
      }}
    >
      <p className="small">
        <span className="mono">{row.email}</span> · now {permissionsLabel({ access: row.access, download: row.download })}. A change reaches their open
        tab within a second; they are not signed out. Pending requests stay with you to decide.
      </p>
      <Field label="Access">
        <select value={access} onChange={(e) => setAccess(e.target.value as AdvisorAccess)} autoFocus>
          <option value="read">Read only</option>
          <option value="edit">Can edit</option>
        </select>
      </Field>
      <label className={cx("small", s.check)}>
        <input type="checkbox" checked={download} onChange={(e) => setDownload(e.target.checked)} />
        <span>Allow download/export</span>
      </label>
      <label className={cx("small", s.check)}>
        <input type="checkbox" checked={autoPublished} onChange={(e) => setAutoPublished(e.target.checked)} />
        <span>
          {EVERY_FINAL_TERM} <span className="tiny muted">(turning it off takes away the terms it gave them)</span>
        </span>
      </label>
      <div className="cluster">
        <Button type="button" className="push" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={busy || same}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}
