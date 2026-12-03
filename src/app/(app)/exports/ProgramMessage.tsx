"use client";
// Program files with a ready-to-paste message: the one step Erin does after a build. The app sends no email (owner
// decision, 2026-10-29): this panel prepares each program's advisor workbook (from the FINAL run when one exists), the
// To / CC per program (Settings › Advisor addresses, remembered for every term of the workspace, or the files when they
// carry addresses; editable here), and one subject and body for every program, then gives a zip of the workbooks plus
// message_to_paste.txt, Copy recipients and an "Open in my email" link per program for Erin's own mail client.
import { Copy, Download, Save } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useApp, type VersionWithData } from "@/components/AppProvider";
import { Button, Chip, Field, Notice, Panel } from "@/components/ui";
import { RuledTable } from "@/components/RuledTable";
import { SaveStatus } from "@/components/SaveStatus";
import * as api from "@/lib/api";
import {
  copyRecipientsWhy,
  DEFAULT_BODY,
  DEFAULT_SUBJECT,
  fillTemplate,
  mailtoLink,
  markTestTerm,
  parseRecipients,
  pasteMessage,
  previewMessage,
  previewProgram,
  refreshedRecipients,
  rememberedRecipients,
  startingRecipients,
  statusWord,
  TEST_TERM_RECIPIENTS_NOTE,
  type PreviewRow,
  type ProgramRecipients,
} from "@/lib/program-message";
import { changedPrograms, recipientsValue } from "@/lib/term-autosave";
import { useAutosave } from "@/lib/useAutosave";
import { longDate } from "@/lib/advisors";
import { programFilesZipName, withDataModePrefix } from "@/lib/archive-naming";
import { errorText, fromBase64, saveZip, who } from "@/lib/files";
import type { AdvisorCheck, Dataset, ExportFile, Run, RunStatus, TermWithHead } from "@/lib/types";
import s from "./page.module.css";

export interface MessageProgram {
  name: string;
  count: number;
  /** Advisor / director addresses as found in the files ("" when the files carry none). */
  advisorEmails: string;
  directorEmails: string;
  /** A per-term override saved by an earlier version of Settings (wins for this term). */
  termAdvisorEmails?: string;
  /** Round 9 (C4): this term's own To/CC, typed in this panel and saved for the term (wins over everything). */
  termRecipients?: ProgramRecipients | null;
}
interface Attachment {
  name: string;
  contentType: string;
  data: string;
  size: number;
}
type Info = Awaited<ReturnType<typeof api.getProgramRecipients>>;
type Recipients = Record<string, { to: string; cc: string }>;

/** Why an address gets no "Sign in to view or request changes" line (brief 4), or null when it has advisor access. */
function lacksAccess(c: AdvisorCheck): string | null {
  if (c.advisor?.covers) return null;
  if (!c.edu) return "not a .edu address (can't be given access)";
  if (c.staff) return "staff account (signs in already)";
  if (c.advisor?.status === "expired") return `advisor access ended ${longDate(c.advisor.expiresAt)} (extend it on the Advisors tab)`;
  if (c.advisor) return "advisor for other programs or terms (widen it on the Advisors tab)";
  return "no advisor access";
}
/** The preview box: the picked program's message as it reads when pasted, and whether it carries the sign-in line and why. */
function MessagePreview({
  rows,
  row,
  termName,
  check,
  onPick,
}: {
  rows: PreviewRow[];
  row: PreviewRow;
  termName: string;
  /** The access check for exactly these recipients, and the site the sign-in line links to; null while it runs. */
  check: { checks: AdvisorCheck[] | null; site?: string } | null;
  onPick: (name: string) => void;
}) {
  const scope = `${row.name} in ${termName}`;
  const lacking = (check?.checks ?? []).map((c) => ({ c, why: lacksAccess(c) })).filter((x) => x.why);
  const hasAccess = check?.checks ? new Set(check.checks.filter((c) => c.advisor?.covers).map((c) => c.email)) : null;
  // the server's link (the site the sender is on); this page's address only until the check answers
  const site = check?.site || (typeof window === "undefined" ? "" : window.location.origin);
  return (
    <div className="stack-sm">
      <Field label="Program">
        <select value={row.name} onChange={(e) => onPick(e.target.value)}>
          {rows.map((r) => (
            <option key={r.name} value={r.name}>
              {r.name}
              {r.to.ok.length ? "" : " (no recipient yet)"}
            </option>
          ))}
        </select>
      </Field>
      <pre className="roster-pre" aria-label="Message preview">
        {previewMessage(row, site, hasAccess)}
      </pre>
      <p className="tiny muted">
        {!row.to.ok.length
          ? `No To address for ${row.name} yet.`
          : !check
            ? "Checking who has advisor access…"
            : !check.checks
              ? `The sign-in line is added only when every recipient, To and CC, has advisor access for ${scope}.`
              : lacking.length
                ? `No sign-in line: ${lacking.map(({ c, why }) => `${c.email} (${why})`).join(", ")}. It goes only when every recipient, To and CC, has advisor access for ${scope}.`
                : `Includes the sign-in line: every recipient, To and CC, has advisor access for ${scope}.`}
      </p>
    </div>
  );
}
const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function ProgramMessage({
  term,
  source,
  programs,
  emptyPrograms,
  sender,
  onChanged,
  hold,
}: {
  term: TermWithHead;
  /** The run the files come from: the FINAL run when one exists, else the current one. */
  source: { run: Run; version: VersionWithData; dataset: Dataset; meta: { term: string; number: number; status: RunStatus; practice: boolean; dataMode: TermWithHead["dataMode"] } };
  programs: MessageProgram[];
  emptyPrograms: string[];
  sender: string;
  /** After the zip or Remember for every term: the page reads Settings › Advisor addresses and its audit events again
   *  (its To, CC and Status columns). */
  onChanged?: () => void;
  /** PR 4a.1 review (MAJOR 1): why no workbook is made yet (the rooms' seats still being read, or unreadable:
   *  seats-now.ts seatsWait), so none shows a room as within its seats from the run's own; null: they are read. */
  hold?: string | null;
}) {
  const { mergeTerm, operator } = useApp();
  const final = source.run.status === "final";
  // a Test term is a rehearsal: no address is filled in for it, and every message says TEST in the subject and body
  const testTerm = term.dataMode === "test";
  const vars = (program: string) => ({ PROGRAM: program, TERM: term.name, STATUS: statusWord(final), SENDER: who(sender) });
  const [info, setInfo] = useState<Info | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  // the Program files table's rule and helper (startingRecipients); Settings › Advisor addresses join once they load
  const [recipients, setRecipients] = useState<Recipients>(() => startingRecipients(programs, null, { testTerm }));
  /** What the rows were last filled with: a field still holding it was not typed in, so the next fill replaces it. */
  const filled = useRef<Recipients | null>(null);
  // round 9 (C4): the rows typed in here are this term's own To/CC, saved as typed (only those rows, and a row only
  // while its addresses are well-formed); a row filled from Settings or the files is not saved for the term
  const [typed, setTyped] = useState<ReadonlySet<string>>(() => new Set());
  const savedForTerm = useRef<Record<string, ProgramRecipients>>(term.programRecipients ?? {});
  // round 9: what each row starts with without a row of its own; a row typed back to it (or emptied) clears the term's
  const fallback = useMemo(
    () => (info ? startingRecipients(programs.map((p) => ({ ...p, termRecipients: null })), info.programRecipients, { testTerm }) : null),
    [info, programs, testTerm],
  );
  const termSave = useAutosave(
    recipientsValue(recipients, typed, fallback),
    async (v, opts) => {
      const patch = changedPrograms(v, savedForTerm.current);
      if (!Object.keys(patch).length) return;
      const r = await api.patchTerm(term.id, { programRecipients: patch }, opts);
      savedForTerm.current = r.term.programRecipients ?? {};
      mergeTerm(r.term);
    },
    { key: term.id, enabled: term.status !== "archived" },
  );
  const typeRow = (name: string, next: { to: string; cc: string }) => {
    setTyped((cur) => (cur.has(name) ? cur : new Set([...cur, name])));
    setRecipients((prev) => ({ ...prev, [name]: next }));
  };
  const [subject, setSubject] = useState(DEFAULT_SUBJECT);
  const [body, setBody] = useState(DEFAULT_BODY);
  const [attachments, setAttachments] = useState<Record<string, Attachment>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [previewName, setPreviewName] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  /** Who has advisor access for the previewed program (`checks` null when the check failed), keyed by its recipients. */
  const [previewCheck, setPreviewCheck] = useState<{ key: string; checks: AdvisorCheck[] | null; site?: string } | null>(null);

  const load = () =>
    // round 10 review: the operator owns no workspace, so it names this term's
    api.getProgramRecipients(operator ? term.workspaceId : undefined).then(
      (r) => {
        setInfo(r);
        setInfoError(null);
        // the same starting To / CC as the Program files table (a term's own, else Settings › Advisor addresses, else the
        // files); a field typed in is never replaced
        const want = startingRecipients(programs, r.programRecipients, { testTerm });
        const was = filled.current ?? startingRecipients(programs, null, { testTerm });
        filled.current = want;
        setRecipients((prev) => refreshedRecipients(prev, was, want));
      },
      (e) => setInfoError(errorText(e)),
    );
  useEffect(() => {
    void load();
    // once per term / source version
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term.id, source.version.id]);

  const ready = programs.length > 0 && programs.every((p) => attachments[p.name]);
  const filesHaveAddresses = programs.some((p) => p.advisorEmails.trim() || p.directorEmails.trim());
  const rows = programs.map((p) => {
    const to = parseRecipients(recipients[p.name]?.to ?? "");
    const cc = parseRecipients(recipients[p.name]?.cc ?? "");
    const message = markTestTerm({ subject: fillTemplate(subject, vars(p.name)), body: fillTemplate(body, vars(p.name)) }, testTerm);
    return {
      ...p,
      to,
      cc,
      subject: message.subject,
      body: message.body,
      attachment: attachments[p.name],
    };
  });
  const badAddresses = rows.flatMap((r) => [...r.to.bad, ...r.cc.bad]);
  const missing = rows.filter((r) => !r.to.ok.length).map((r) => r.name);
  const preview = previewProgram(rows, previewName);
  const previewKey = preview ? `${preview.name}|${preview.to.ok.join(",")}|${preview.cc.ok.join(",")}` : "";

  // The preview's sign-in line: checked while the preview is open, once per program and recipient list (debounced).
  useEffect(() => {
    if (!previewOpen || !preview?.to.ok.length) return;
    const key = previewKey;
    const timer = setTimeout(() => {
      api.checkAdvisors({ emails: [...preview.to.ok, ...preview.cc.ok], program: preview.name, termId: term.id }).then(
        (x) => setPreviewCheck({ key, checks: x.checks, site: x.site }),
        () => setPreviewCheck({ key, checks: null }),
      );
    }, 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewOpen, previewKey, term.id]);

  async function act(name: string, fn: () => Promise<string | void>) {
    setBusy(name);
    setError(null);
    setNote(null);
    try {
      const msg = await fn();
      if (msg) setNote(msg);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
      setProgress(null);
    }
  }

  const exportState = {
    dataset: source.dataset,
    assignments: source.version.assignments,
    unplaced: source.version.unplaced,
    settings: source.run.settings,
    programs: source.run.programs,
    run: source.meta,
  };

  async function workbookFor(p: MessageProgram): Promise<Attachment> {
    if (hold) throw new Error(hold);
    const r = await api.engine("export", { ...exportState, file: `advisor_${p.name}.xlsx` as ExportFile });
    if (!r.file) throw new Error(`No workbook for ${p.name}.`);
    // the attachment name says TEST_ / DEMO_ like every other file of such a term (once, even when the engine already did)
    return { name: withDataModePrefix(r.file.name, term.dataMode), contentType: r.file.contentType, data: r.file.data, size: fromBase64(r.file.data).length };
  }

  /** These programs' workbooks: one engine export per program, three at a time. */
  async function workbooks(list: MessageProgram[]): Promise<Record<string, Attachment>> {
    const out: Record<string, Attachment> = {};
    let i = 0;
    const workers = Array.from({ length: Math.min(3, list.length) }, async () => {
      while (i < list.length) {
        const p = list[i++];
        setProgress(`Preparing ${p.name}…`);
        out[p.name] = await workbookFor(p);
      }
    });
    await Promise.all(workers);
    return out;
  }

  /** The attachments, so the preview can show names and sizes. */
  const prepare = () =>
    act("prepare", async () => {
      const out = await workbooks(programs);
      setAttachments(out);
      return `${Object.keys(out).length} program file${Object.keys(out).length === 1 ? "" : "s"} ready to preview.`;
    });

  const rememberRecipients = () =>
    act("remember", async () => {
      if (testTerm) throw new Error("A Test term does not save addresses.");
      if (badAddresses.length) throw new Error(`Fix these addresses first: ${badAddresses.join(", ")}`);
      // round 9: only these rows, merged on the server into what Settings holds then, so a program added there
      // since this page loaded is kept
      const typed = rows.map((r) => ({ name: r.name, to: r.to.ok.join(", "), cc: r.cc.ok.join(", ") }));
      const saved = typed.filter((r) => r.to || r.cc).length;
      // round 10 review: the operator owns no workspace, so it names this term's (the server refuses it none)
      await api.patchProgramRecipients({ programRecipientsPatch: rememberedRecipients(typed), workspaceId: operator ? term.workspaceId : undefined });
      await load();
      onChanged?.();
      return `Saved the addresses of ${saved} program${saved === 1 ? "" : "s"} under Settings › Advisor addresses, for every term of this workspace.${saved < typed.length ? " Empty rows were not saved." : ""}`;
    });

  const copyRecipients = () =>
    act("copy", async () => {
      const all = [...new Set(rows.flatMap((r) => [...r.to.ok, ...r.cc.ok]))];
      await navigator.clipboard.writeText(all.join(", "));
      return `Copied ${all.length} addresses.`;
    });
  const downloadBundle = () =>
    act("zip", async () => {
      // a workbook not prepared yet is prepared now, before the download is recorded, so the zip
      // always holds every program's file
      const missing = programs.filter((p) => !attachments[p.name]);
      const prepared = missing.length ? { ...attachments, ...(await workbooks(missing)) } : attachments;
      if (missing.length) setAttachments(prepared);
      const list = rows.map((r) => ({ ...r, attachment: prepared[r.name] }));
      const files = list.filter((r) => r.attachment).map((r) => ({ name: r.attachment!.name, data: fromBase64(r.attachment!.data) }));
      const text = pasteMessage(list.map((r) => ({ program: r.name, to: r.to.ok, cc: r.cc.ok, subject: r.subject, body: r.body, attachmentName: r.attachment?.name ?? "" })));
      files.push({ name: "message_to_paste.txt", data: new TextEncoder().encode(text) });
      // round 6 §3.1: the browser builds this zip, so the claim is recorded first; no record, no zip
      await api.claimThenBuild(
        () => api.postAudit(term.id, { runId: source.run.id, versionId: source.version.id, action: "export", file: "advisors.zip" }),
        () => saveZip(programFilesZipName(term, final, source.run.number), files),
      );
      onChanged?.();
      return "Zip downloaded: the program files plus message_to_paste.txt with recipients, subject and body per program.";
    });

  // why the zip button is off, in a line under it (null: it is on)
  const zipWhy = busy ? "Wait for the step that is running to finish." : !programs.length ? "No program has students in this run, so there is nothing to download." : null;
  // why Copy recipients is off (round 8.2): no row has a To address yet (always so on a Test term until one is typed).
  // With no program row (review 8.2 #10) there is no reason of its own: no field to type into, so the button is off
  // like Prepare preview and the main button, and described by the main button's "No program has students" line.
  const copyWhy = copyRecipientsWhy(testTerm, rows);

  return (
    <Panel
      id="message"
      title={
        <>
          {/* round 9, QA U15: "Draft" shows once on Export (next to Mark final), so a draft gets no chip here */}
          Program files to send {final && <Chip tone="red">FINAL run</Chip>}
        </>
      }
      eyebrow="Advisors and directors · the workbook and a message to paste into your own email"
      actions={
        <Button size="sm" icon={Download} disabled={!!busy || !programs.length} onClick={prepare}>
          {busy === "prepare" ? progress ?? "Preparing…" : ready ? "Prepare again" : "Prepare preview"}
        </Button>
      }
    >
      <div className="stack-sm">
        <p className="small muted">
          {/* round 9, QA U15: plain words and a filled example (under Subject), not the raw {PROGRAM} placeholders */}
          One message per program: the advisor (To) and director (CC) addresses from Settings › Advisor addresses or from
          the files (edit them here), one subject and body for every program with that program&apos;s name, the term,
          DRAFT or FINAL and your name filled in, and that program&apos;s advisor workbook from{" "}
          {final ? "the FINAL run" : "this draft"}. The app sends no email: download the zip and paste each program&apos;s
          message into your own email, or open a pre-filled draft per program. Students are never emailed.
        </p>
        {infoError && <Notice tone="bad">{infoError}</Notice>}
        {testTerm && (
          <Notice tone="info" title="Test term">
            {TEST_TERM_RECIPIENTS_NOTE}. Type an address only if you mean to send this rehearsal (it is kept for this Test
            term only); the subject starts with [TEST DATA] and the message says it is not the real class.
          </Notice>
        )}
        {/* round 10 (K3, integration): To/CC copied with the term are named until one is changed here */}
        {!testTerm && term.copiedFrom?.fields?.includes("programRecipients") && (
          <p className="small muted">
            This term&apos;s own To/CC were copied from {term.copiedFrom.name} when it was started. Check them in the table
            before you paste the message.
          </p>
        )}
        {/* not on a Test term: nothing is filled in there, and its addresses are never saved */}
        {info && !testTerm && !filesHaveAddresses && programs.length > 0 && (
          <Notice tone={missing.length ? "warn" : "info"} title="The files carry no advisor or director addresses">
            None of the four workbooks has an email column, so nothing was found for {programs.length} program{programs.length === 1 ? "" : "s"}.
            {missing.length
              ? ` Type the addresses in the table (${missing.length} still empty) and press Remember for every term, or fill them in once under Settings › Advisor addresses.`
              : " The addresses below come from Settings › Advisor addresses."}
          </Notice>
        )}
        {error && <Notice tone="bad">{error}</Notice>}
        {note && <Notice tone="ok">{note}</Notice>}
        {emptyPrograms.length > 0 && (
          <p className="small muted">
            No file and no message for {emptyPrograms.join(", ")}: 0 students in this run.
          </p>
        )}
        <div className={s.messageForm}>
          <Field
            label="Subject (every program)"
            hint={
              preview ? (
                <>
                  For {preview.name} it reads: <q>{preview.subject}</q>
                </>
              ) : (
                "Each program's name, the term, DRAFT or FINAL and your name are filled in."
              )
            }
          >
            <input value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} />
          </Field>
          <Field label="Message (every program)" hint="Edit it once; it applies to each program with its own name and file.">
            <textarea rows={7} value={body} maxLength={20000} onChange={(e) => setBody(e.target.value)} />
          </Field>
        </div>
        <RuledTable
          caption="Message per program"
          rows={rows}
          rowKey={(r) => r.name}
          empty="No program has students in this run."
          columns={[
            { key: "program", header: "Program", render: (r) => <strong>{r.name}</strong> },
            {
              key: "to",
              header: "To (advisors)",
              className: s.emails,
              render: (r) => (
                <>
                  <textarea
                    rows={2}
                    aria-label={`${r.name} recipients`}
                    className={s.recipients}
                    value={recipients[r.name]?.to ?? ""}
                    placeholder="No recipient yet — add one"
                    onChange={(e) => typeRow(r.name, { to: e.target.value, cc: recipients[r.name]?.cc ?? "" })}
                  />
                  {!r.to.ok.length && <Chip tone="warn">add recipient</Chip>}
                  {r.to.bad.length > 0 && <Chip tone="bad">not an address: {r.to.bad.join(", ")}</Chip>}
                </>
              ),
            },
            {
              key: "cc",
              header: "CC (directors)",
              className: s.emails,
              render: (r) => (
                <textarea
                  rows={2}
                  aria-label={`${r.name} CC`}
                  className={s.recipients}
                  value={recipients[r.name]?.cc ?? ""}
                  onChange={(e) => typeRow(r.name, { to: recipients[r.name]?.to ?? "", cc: e.target.value })}
                />
              ),
            },
            {
              key: "file",
              header: "Attachment",
              render: (r) => (r.attachment ? <span className="mono small">{r.attachment.name} · {kb(r.attachment.size)}</span> : <span className="muted small">Select Prepare preview to see the files</span>),
            },
            {
              key: "open",
              header: "Your email",
              render: (r) =>
                r.to.ok.length > 0 ? (
                  <a className="small" href={mailtoLink(r.to.ok, r.cc.ok, r.subject, r.body)}>
                    Open in my email
                  </a>
                ) : (
                  <span className="tiny muted">Add a To address first</span>
                ),
            },
          ]}
        />
        <p className="small muted">
          To and CC you type here are kept for {term.name} and come back next time; empty both boxes of a row to go back to
          Settings › Advisor addresses and the files. Remember for every term also saves them under Settings › Advisor addresses.
        </p>
        <SaveStatus status={termSave.status} onRetry={termSave.retry} />
        <details onToggle={(e) => setPreviewOpen(e.currentTarget.open)}>
          <summary className="small">Preview the full message for one program</summary>
          {preview && (
            <MessagePreview rows={rows} row={preview} termName={term.name} check={previewCheck?.key === previewKey ? previewCheck : null} onPick={setPreviewName} />
          )}
        </details>
        <div className="cluster">
          <Button variant="primary" icon={Download} disabled={!!busy || !programs.length} aria-describedby="zip-why" onClick={downloadBundle}>
            {busy === "zip" ? progress ?? "Preparing zip…" : "Download zip + message"}
          </Button>
          {!testTerm && (
            <Button icon={Save} disabled={!!busy || !info || !rows.some((r) => r.to.ok.length || r.cc.ok.length)} onClick={rememberRecipients} title="Saves the To / CC of every program that has an address under Settings › Advisor addresses, for every term of this workspace. Empty rows are not saved.">
              {busy === "remember" ? "Saving…" : "Remember for every term"}
            </Button>
          )}
          <Button
            icon={Copy}
            disabled={!!busy || !programs.length || !!copyWhy}
            title={copyWhy ?? undefined}
            aria-describedby={copyWhy ? "copy-why" : programs.length ? undefined : "zip-why"}
            onClick={copyRecipients}
          >
            Copy recipients
          </Button>
        </div>
        <p id="zip-why" className="small muted">
          {zipWhy ??
            (ready
              ? "The zip holds each program's workbook and message_to_paste.txt with the recipients, subject and message."
              : "The zip prepares each program's workbook first. Select Prepare preview to see the files before you download.")}
        </p>
        {copyWhy && (
          <p id="copy-why" className="small muted">
            {copyWhy}
          </p>
        )}
      </div>
    </Panel>
  );
}
