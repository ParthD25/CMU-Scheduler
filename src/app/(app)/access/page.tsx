"use client";
// Records · who can sign in. Staff list: super admins only (contract §3 "Access"). The App owner (round 6) is a line
// above the list, not a row: it can't be edited or removed here (Settings › Ownership transfers it). Staff must be a
// .edu address. Workspace invites only pick people already on this list.
// Advisors (brief 4): admins and super admins give program advisors a temporary sign-in scoped to their program(s) and
// term(s) (an access/{email} row with role "advisor" and an end date). The server refuses them everywhere else.
// Round 10 (F6): the Advisors tab lives in AdvisorsManager.tsx and the helpers both lists use in shared.tsx; round 10
// (A1): it is mounted on its own Advisors tab (/advisors), and this page keeps one line pointing there.
// Round 10 (O1): a super admin is added in one step, or a row made one, after a confirm (logged as confirmed); (O2) one
// line says when a platform operator is configured (a server setting, never a row), and the operator's Add form can put
// the new person into any workspace.
import { Download, Plus } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useApp } from "@/components/AppProvider";
import { useConfirm } from "@/components/ConfirmDialog";
import { PageHeader } from "@/components/PageHeader";
import { RuledTable } from "@/components/RuledTable";
import { Button, Chip, cx, Field, Notice, Panel } from "@/components/ui";
import * as api from "@/lib/api";
import { ACCESS_REVIEW_HELP, ADVISORS_MOVED, ROLE_LINE, ROLE_PILL, STAFF_TO_ADVISOR } from "@/lib/access-text";
import { advisorLogChange, changeCountWords, isAdvisorActivity, ROLE_WORD, roleChangeWords } from "@/lib/event-words";
import { errorText, when, who } from "@/lib/files";
import { CO_OWNER_ROLE_LINE, CO_OWNERS_ALLOWED, OPERATOR_CONFIGURED_LINE, ownerLine, ownerPendingNote, superAdminGrantQuestion, superAdminLossQuestion } from "@/lib/owner-text";
import { hasRole } from "@/lib/roles";
import type { AccessAddBody, AccessBody, AccessList, AccessLogEntry, AccessPerson, Role, StaffPerson, StaffRole } from "@/lib/types";
import dlg from "../results/shared.module.css";
import s from "./page.module.css";
import { actionWord, maySignOut, permissionsChange, ROLE_ACTIONS, useSignOutEverywhere } from "./shared";

/** The Access log's Change column (round 9, QA U17: plain words, no arrows). A staff add, change or remove says it all in
 *  the Action column; a sign-out everywhere says whether the role changed with it. */
const changeWords = (l: AccessLogEntry): string => {
  if (l.transfer) return `From ${l.transfer.from} to ${l.transfer.to}`; // an ownership transfer (round 6.1)
  if (l.action === "permissions_changed") return permissionsChange(l);
  if (l.action === "ask_prefs_cleared" || l.action === "co_owner_added" || l.action === "co_owner_removed" || ROLE_ACTIONS.has(l.action)) return "—";
  if (isAdvisorActivity(l.action)) return changeCountWords(l.count) ?? "—"; // round 9 (QA A1): an advisor's edit, not a role change
  const advisor = advisorLogChange(l.action); // round 9 (review): a sign-in or an expiry, not "Advisor access updated"
  if (advisor) return advisor;
  if (l.action === "sessions_revoked" && l.role && l.role === l.previousRole) return `Still ${ROLE_WORD[l.role] ?? l.role}`;
  return roleChangeWords(l.previousRole, l.role);
};

export default function AccessPage() {
  const { role } = useApp();
  const admin = hasRole(role, "admin");
  return (
    <>
      <PageHeader title="Access" eyebrow="Records · staff and advisors who can sign in">
        Who can sign in and what they can do: staff who run the schedule, and advisors who see only their own
        programs for a set time.
      </PageHeader>
      {role === "superadmin" ? (
        <AccessManager />
      ) : (
        <Notice tone="info">
          Admins invite colleagues who are already on the staff list. Only a super admin can add someone new.
        </Notice>
      )}
      <TeamInvite />
      {/* round 10 (A1): the advisor tools have their own tab; one line here says where they went */}
      {admin && (
        <p className="small">
          {ADVISORS_MOVED}{" "}
          <Link href="/advisors" prefetch={false}>
            Open Advisors
          </Link>
        </p>
      )}
    </>
  );
}

function TeamInvite() {
  const { workspaces, currentWorkspaceId, staff } = useApp();
  const [workspaceId, setWorkspaceId] = useState(currentWorkspaceId ?? workspaces[0]?.id ?? "");
  const [members, setMembers] = useState<import("@/lib/types").WorkspaceMember[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "editor">("editor");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const mine = workspaces.find((w) => w.id === workspaceId);
  const canInvite = mine?.role === "owner" || mine?.role === "admin";
  const listed = new Set(staff.map((p) => p.email));
  const invitees = staff.filter((p) => p.email && !members.some((m) => m.email === p.email));
  // round 9 (QA A4): the members list is read again whenever the staff list changes (an add, a role change or a remove
  // on this page refreshes it), from the same server list, so a removed person's old role never lingers here
  const staffKey = staff.map((p) => `${p.email}:${p.role}`).join(",");

  useEffect(() => {
    if (!workspaceId) return;
    let live = true;
    api.listWorkspaceMembers(workspaceId).then(
      (r) => live && setMembers(r.members),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [workspaceId, staffKey]);

  const invite = async (e: FormEvent) => {
    e.preventDefault();
    const address = email.trim().toLowerCase();
    setBusy(true);
    setError(null);
    setNote(null);
    if (!listed.has(address)) {
      setError("Ask a super admin to add this person first.");
      setBusy(false);
      return;
    }
    try {
      await api.inviteWorkspaceMember(workspaceId, { email: address, role });
      setMembers((await api.listWorkspaceMembers(workspaceId)).members);
      setNote(`${address} can now open this workspace.`);
      setEmail("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (!workspaces.length) return null;
  return (
    <Panel title="This workspace" accent>
      <p className="small muted">
        Invite only people already on the staff list. Terms stay inside this workspace.
      </p>
      {workspaces.length > 1 && (
        <Field label="Workspace">
          <select value={workspaceId} onChange={(e) => setWorkspaceId(e.target.value)}>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} ({WORKSPACE_ROLE_WORD[w.role] ?? w.role})
              </option>
            ))}
          </select>
        </Field>
      )}
      <div aria-live="polite" className="stack-sm">
        {error && <Notice tone="bad">{error}</Notice>}
        {note && <Notice tone="ok">{note}</Notice>}
      </div>
      {canInvite && (
        invitees.length ? (
          <form className={s.addForm} onSubmit={invite} aria-label="Invite to workspace">
            <Field label="Staff member" hint="Only people already on the staff list. A super admin adds new addresses above.">
              <select required value={email} onChange={(e) => setEmail(e.target.value)}>
                <option value="">Choose someone…</option>
                {invitees.map((p) => (
                  <option key={p.email} value={p.email}>
                    {labelStaff(p)}
                  </option>
                ))}
              </select>
            </Field>
            <span />
            <Field label="Workspace role">
              <select value={role} onChange={(e) => setRole(e.target.value as "admin" | "editor")}>
                <option value="editor">Editor</option>
                <option value="admin">Admin</option>
              </select>
            </Field>
            <Button type="submit" variant="primary" icon={Plus} disabled={busy || !email.trim()}>
              Invite
            </Button>
          </form>
        ) : (
          <Notice tone="info">
            Everyone on the staff list is already in this workspace. A super admin can add someone above first.
          </Notice>
        )
      )}
      <RuledTable
        caption="People in this workspace"
        rows={members}
        rowKey={(r) => r.email}
        empty="Loading…"
        columns={[
          { key: "email", header: "Email", mono: true, render: (r) => r.email },
          { key: "role", header: "Role", render: (r) => WORKSPACE_ROLE_WORD[r.role] ?? r.role },
        ]}
      />
    </Panel>
  );
}

/** A workspace role in words (round 9, QA U17: "Admin", never "admin"). */
const WORKSPACE_ROLE_WORD: Record<string, string> = { owner: "Owner", admin: "Admin", editor: "Editor", viewer: "Viewer" };

function labelStaff(p: StaffPerson) {
  return p.name ? `${p.name} (${p.email})` : p.email;
}

function AccessManager() {
  const { refreshMe, owner, coOwner: iAmCoOwner, operator, role: myRole, ownerTransfer, workspaces } = useApp();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [data, setData] = useState<AccessList | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<StaffRole>("admin");
  const [download, setDownload] = useState(true);
  // round 10 (O1): the operator owns no workspace, so its add names one (or none: they join no workspace)
  const [addTo, setAddTo] = useState("");
  const [removing, setRemoving] = useState<AccessPerson | null>(null);
  const [reviewing, setReviewing] = useState(false);

  // The list is set by the page's first load, a reload and every change's answer. A newer answer always wins: the
  // first load can come back after a quick add (a cold server), and would otherwise put back the list from before it
  // ("Nobody has been added yet" right under "added as Editor").
  const answer = useRef(0);
  const latest = useCallback((r: AccessList, mine: number) => {
    if (mine === answer.current) setData(r);
  }, []);
  const reload = useCallback(async () => {
    const mine = ++answer.current;
    latest(await api.getAccess(), mine);
  }, [latest]);
  const signOut = useSignOutEverywhere(reload);

  // security T1.2: who has access, for a periodic review (super admins and the App owner, like this whole panel); the
  // server records the download before it sends the file
  const downloadReview = async () => {
    setReviewing(true);
    setError(null);
    setNote(null);
    try {
      await api.downloadAccessReview();
      setNote("Access review downloaded: everyone who can sign in, with role, scope, who added them, end date and last sign-in.");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setReviewing(false);
    }
  };

  useEffect(() => {
    let live = true;
    const mine = ++answer.current;
    const load = (again = false): Promise<void> =>
      api.getAccess().then(
        (r) => {
          if (live) latest(r, mine);
        },
        (e) => {
          if (!again && e instanceof api.ApiError && e.status === 400) return load(true);
          if (live) setError(errorText(e));
        },
      );
    void load();
    return () => {
      live = false;
    };
  }, [latest]);

  async function change(body: AccessBody, done: string) {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      let r: Awaited<ReturnType<typeof api.changeAccess>>;
      try {
        r = await api.changeAccess(body);
      } catch (e) {
        // round 9: the server asks before a super admin is demoted or removed (a row that became one since this page
        // loaded, or another tab); round 10 (O1): and before one is added or made, if this page didn't; ask here with
        // its sentence and send it again confirmed
        if (!(e instanceof api.ApiError && e.status === 409 && e.code === "confirm_required")) throw e;
        if (!(await confirm({ title: "Confirm this change", danger: true, confirmLabel: "Confirm", body: e.message }))) return false;
        r = await api.changeAccess({ ...body, confirm: true });
      }
      latest(r, ++answer.current);
      await refreshMe();
      // round 6 §12.6: an add says which workspace the person joined (so they see its terms); the app sends no email,
      // so the super admin tells the person themselves
      setNote([done, r.workspaceNote].filter(Boolean).join(" "));
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Round 9: a super admin's role is lowered only after the page asks (and the server checks again); round 10 (O1): so
   *  is a row made a super admin. */
  const changeRole = async (r: AccessPerson, next: Role) => {
    const losing = r.role === "superadmin" && next !== "superadmin";
    const gaining = next === "superadmin" && r.role !== "superadmin";
    if (losing && !(await confirm({ title: `Change ${r.email}'s role?`, danger: true, confirmLabel: `Make them ${ROLE_WORD[next]}`, body: superAdminLossQuestion(r.email, "demote", r.coOwner === true) }))) return;
    if (gaining && !(await confirm({ title: `Make ${r.email} a super admin?`, danger: true, confirmLabel: "Make them Super admin", body: superAdminGrantQuestion(r.email) }))) return;
    await change({ action: "update", email: r.email, role: next, ...(losing || gaining ? { confirm: true } : {}) }, `${r.email} is now ${ROLE_WORD[next]}.`);
  };

  /** Round 9: the App owner marks a super admin as a co-owner (at most two) or clears it, after a fresh sign-in. */
  const setCoOwner = async (r: AccessPerson, next: boolean) => {
    if (next && !(await confirm({ title: `Make ${r.email} a co-owner?`, confirmLabel: "Make co-owner", body: `${CO_OWNER_ROLE_LINE} You'll confirm with Google first.` }))) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const after = await api.withFreshSignIn(() => api.setCoOwner({ email: r.email, coOwner: next }), { confirmFirst: true });
      latest(after, ++answer.current);
      setNote(next ? `${r.email} is now a co-owner.` : `${r.email} is no longer a co-owner; they stay a super admin.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const coOwnerCount = (data?.people ?? []).filter((p) => p.coOwner).length;

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const address = email.trim().toLowerCase();
    // round 10 (O1): one step, after a danger confirm that says what a super admin can do (the server asks too)
    const grant = role === "superadmin";
    if (grant && !(await confirm({ title: `Add ${address} as a super admin?`, danger: true, confirmLabel: "Add super admin", body: superAdminGrantQuestion(address) }))) return;
    const body: AccessAddBody = {
      action: "add",
      email: address,
      role,
      name: name.trim() || undefined,
      download: grant || download,
      ...(grant ? { confirm: true } : {}),
      ...(operator && addTo ? { workspaceId: addTo } : {}),
    };
    if (await change(body, `${address} added as ${ROLE_WORD[role]}${grant || download ? "" : ", downloads off"}.`)) {
      setEmail("");
      setName("");
      setDownload(true);
    }
  };

  const rows: AccessPerson[] = data?.people ?? [];

  return (
    <>
      <Notice title="Who can sign in">
        <ul className={s.roles}>
          <li>
            <strong>App owner</strong> — one account that holds the app: everything a super admin can do, plus Settings
            › System, Ownership (handing the app over) and permanent deletes. Not a row on this list.
          </li>
          <li>
            <strong>Co-owner</strong> — {CO_OWNER_ROLE_LINE.replace(/^Co-owner — /, "")} Only the App owner sets it, on a
            super admin row below.
          </li>
          {/* round 9 (QA A9): Super admin and Admin each have their own pill (the same on every row) and line */}
          <li>
            <Chip tone={ROLE_PILL.superadmin}>{ROLE_WORD.superadmin}</Chip> — {ROLE_LINE.superadmin} Adding or making
            one takes one step, confirmed first and logged; so is demoting or removing one, and the last super admin
            can&rsquo;t be removed or demoted.
          </li>
          <li>
            <Chip tone={ROLE_PILL.admin}>{ROLE_WORD.admin}</Chip> — {ROLE_LINE.admin}
          </li>
          <li>
            <strong>Editor</strong> — runs the workflow but cannot create, archive or delete terms.
          </li>
          <li>
            <strong>Viewer (read only)</strong> — sees every page of the workspaces they are invited to, but changes
            nothing.
          </li>
          <li>
            <strong>Advisor</strong> — sees only their own programs and terms until an end date, set on the
            Advisors tab; can ask for section changes, which staff approve or reject on the term dashboard; cannot build,
            export, email or manage anything. {STAFF_TO_ADVISOR.replace(/ here\.$/, " on the Advisors tab.")}
          </li>
        </ul>
        <strong>Allow download/export</strong> (on unless you untick it) lets someone download files, print and email
        program files; with it off, the pages also discourage screenshots. Changing it takes effect in their open tab
        within a second, without signing them out. Only listed staff with a .edu address can sign in. Students with @andrew.cmu.edu are refused unless they are
        added here. The App owner is shown above the list and is not a row; everyone else is an ordinary staff row.
      </Notice>
      <div aria-live="polite" className="stack-sm">
        {error && <Notice tone="bad">{error}</Notice>}
        {note && <Notice tone="ok">{note}</Notice>}
        {signOut.result && <Notice tone={signOut.result.ok ? "ok" : "bad"}>{signOut.result.text}</Notice>}
      </div>

      <Panel title="Add a staff member" accent>
        <form className={s.addForm} onSubmit={add} aria-label="Add a staff member">
          <Field label="Google account email" hint="Must end in .edu, e.g. name@andrew.cmu.edu.">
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
          <Field label="Role">
            <select value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>
              <option value="superadmin">Super admin</option>
              <option value="admin">Admin</option>
              <option value="editor">Editor</option>
              <option value="viewer">Viewer (read only)</option>
            </select>
          </Field>
          {/* round 10 (O1): a super admin always has downloads, as on their row */}
          {role === "superadmin" ? (
            <span className="small muted" style={{ alignSelf: "end" }}>
              Download/export: Always
            </span>
          ) : (
            <label className="small cluster" style={{ gap: 6, alignSelf: "end" }}>
              <input type="checkbox" checked={download} onChange={(e) => setDownload(e.target.checked)} />
              Allow download/export
            </label>
          )}
          {operator && (
            <Field label="Workspace" hint="Optional. With none, they join no workspace: add them from a workspace's Members list.">
              <select value={addTo} onChange={(e) => setAddTo(e.target.value)}>
                <option value="">None</option>
                {workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Button type="submit" variant="primary" icon={Plus} disabled={busy || !email.trim()}>
            Add
          </Button>
        </form>
      </Panel>

      <Panel
        flush
        title="People with access"
        actions={
          <Button size="sm" variant="ghost" icon={Download} disabled={reviewing} onClick={() => void downloadReview()}>
            {reviewing ? "Preparing…" : "Download access review (CSV)"}
          </Button>
        }
      >
        {/* round 9 (QA S5): what the access review button gives, under it */}
        <p className={cx("tiny muted", s.reviewHelp)}>{ACCESS_REVIEW_HELP}</p>
        {/* Round 6: the App owner is one record, not a row: shown here, never editable or removable (Settings ›
            Ownership hands it over). */}
        {data?.owner && (
          <div className={s.ownerLine}>
            <p className="small strong">{ownerLine(data.owner.email, data.owner.since)}</p>
            {data.owner.pendingTo && (
              <p className="small tone-warn">
                {ownerPendingNote(data.owner.pendingTo, ownerTransfer?.to === data.owner.pendingTo ? ownerTransfer.effectiveAt : null)}
              </p>
            )}
          </div>
        )}
        {/* round 10 (O2): the platform operator is disclosed in one line, never as a row (it has none: nobody here can
            remove or demote it, and its address stays on the server) */}
        {data?.operatorConfigured && <p className={cx("small muted", s.reviewHelp)}>{OPERATOR_CONFIGURED_LINE}</p>}
        <RuledTable
          caption="People with access"
          rows={rows}
          rowKey={(r) => r.email}
          empty={data ? "Nobody has been added yet. Use Add a staff member above." : "Loading…"}
          columns={[
            { key: "email", header: "Email", mono: true, render: (r) => r.email },
            { key: "name", header: "Name", render: (r) => r.name || "—" },
            {
              key: "role",
              header: "Role",
              // round 9 (QA A9): the pill and the line say what the role can do; the select changes it
              render: (r) => (
                <div className={s.cell}>
                  <span className={s.rolePill}>
                    <Chip tone={ROLE_PILL[r.role] ?? "neutral"}>{ROLE_WORD[r.role] ?? r.role}</Chip>
                  </span>
                  <select
                    className={cx("input", s.select)}
                    aria-label={`Role for ${r.email}`}
                    value={r.role}
                    // round 9: only the App owner changes a co-owner's role (the server refuses anyone else)
                    disabled={busy || r.email === data?.owner?.pendingTo || (r.coOwner === true && !owner)}
                    title={r.coOwner && !owner ? "Only the App owner can change a co-owner's role." : undefined}
                    onChange={(e) => void changeRole(r, e.target.value as Role)}
                  >
                    <option value="superadmin">Super admin</option>
                    <option value="admin">Admin</option>
                    <option value="editor">Editor</option>
                    <option value="viewer">Viewer (read only)</option>
                  </select>
                  <span className="tiny muted">{ROLE_LINE[r.role]}</span>
                </div>
              ),
            },
            {
              // round 9: the App owner ticks up to two super admins; everyone else sees a chip
              key: "coOwner",
              header: "Co-owner",
              render: (r) =>
                r.role !== "superadmin" ? (
                  <span className="small muted">—</span>
                ) : owner ? (
                  <label className="small cluster" style={{ gap: 6 }}>
                    <input
                      type="checkbox"
                      aria-label={`Co-owner: ${r.email}`}
                      checked={r.coOwner === true}
                      disabled={busy || r.email === data?.owner?.pendingTo || (!r.coOwner && coOwnerCount >= CO_OWNERS_ALLOWED)}
                      title={!r.coOwner && coOwnerCount >= CO_OWNERS_ALLOWED ? `There can be at most ${CO_OWNERS_ALLOWED} co-owners. Clear one first.` : undefined}
                      onChange={(e) => void setCoOwner(r, e.target.checked)}
                    />
                    {r.coOwner ? "Yes" : "No"}
                  </label>
                ) : r.coOwner ? (
                  <Chip tone="outline">Co-owner</Chip>
                ) : (
                  <span className="small muted">—</span>
                ),
            },
            {
              key: "download",
              header: "Download/export",
              render: (r) =>
                r.role === "superadmin" ? (
                  <span className="small muted">Always</span>
                ) : (
                  <label className="small cluster" style={{ gap: 6 }}>
                    <input
                      type="checkbox"
                      aria-label={`Allow download/export for ${r.email}`}
                      checked={r.download}
                      disabled={busy || r.email === data?.owner?.pendingTo}
                      onChange={(e) => {
                        const next = e.target.checked;
                        // only the download flag: the role stays whatever it is now on the server (another super admin
                        // may have changed it since this page loaded)
                        void change({ action: "update", email: r.email, download: next }, `${r.email}: downloads ${next ? "on" : "off"}.`);
                      }}
                    />
                    {r.download ? "On" : "Off"}
                  </label>
                ),
            },
            {
              key: "added",
              header: "Added",
              render: (r) => (
                <span title={r.addedBy}>
                  {who(r.addedBy)} · {when(r.addedAt)}
                </span>
              ),
            },
            {
              key: "actions",
              header: <span className="sr-only">Actions</span>,
              render: (r) => (
                <div className={s.actions}>
                  {maySignOut({ owner, coOwner: iAmCoOwner, role: myRole }, r.role) && (
                    <Button size="sm" variant="ghost" disabled={!!signOut.signingOut} aria-label={`Sign ${r.email} out everywhere`} onClick={() => void signOut.run(r.email)}>
                      {signOut.signingOut === r.email ? "Signing out…" : "Sign out everywhere"}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy || r.email === data?.owner?.pendingTo || (r.coOwner === true && !owner)}
                    title={
                      r.email === data?.owner?.pendingTo
                        ? "This person is receiving app ownership. Cancel the transfer first."
                        : r.coOwner && !owner
                          ? "Only the App owner can remove a co-owner."
                          : undefined
                    }
                    aria-label={`Remove ${r.email}`}
                    onClick={() => setRemoving(r)}
                  >
                    Remove
                  </Button>
                </div>
              ),
            },
          ]}
        />
      </Panel>
      {signOut.dialog}
      {confirmDialog}

      <Panel flush title="Access log" eyebrow="Newest first · entries can't be edited">
        <RuledTable
          caption="Access log"
          rows={data?.log ?? []}
          rowKey={(l) => l.id}
          maxHeight={420}
          empty="No changes yet."
          columns={[
            { key: "ts", header: "When", mono: true, render: (l) => when(l.ts) },
            { key: "actor", header: "Who", render: (l) => <span title={l.actor}>{who(l.actor)}</span> },
            { key: "action", header: "Action", render: actionWord },
            { key: "email", header: "Person", mono: true },
            { key: "change", header: "Change", render: changeWords },
          ]}
        />
      </Panel>

      <RemoveDialog
        person={removing}
        busy={busy}
        onClose={() => setRemoving(null)}
        onConfirm={async (p) => {
          // round 9: this dialog is the confirmation, so a super admin's removal is sent confirmed
          const body: AccessBody = { action: "remove", email: p.email, ...(p.role === "superadmin" ? { confirm: true } : {}) };
          if (await change(body, `${p.email} no longer has access.`)) setRemoving(null);
        }}
      />
    </>
  );
}

function RemoveDialog({
  person,
  busy,
  onClose,
  onConfirm,
}: {
  person: AccessPerson | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: (p: AccessPerson) => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (person && d && !d.open) d.showModal();
    if (!person && d?.open) d.close();
  }, [person]);
  return (
    <dialog ref={ref} className={dlg.dialog} onClose={onClose} aria-labelledby="remove-title">
      <div className="stack-sm">
        <h2 id="remove-title" className={dlg.dialogTitle}>
          Remove access
        </h2>
        <p>
          <span className="mono">{person?.email}</span> will be refused on their next request and lose workspace access.
          The access log keeps the record.
        </p>
        {person?.role === "superadmin" && <Notice tone="warn">{superAdminLossQuestion(person.email, "remove", person.coOwner === true)}</Notice>}
        <div className="cluster">
          <Button className="push" onClick={onClose} disabled={busy} autoFocus>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => person && void onConfirm(person)} disabled={busy}>
            {busy ? "Removing…" : "Remove access"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
