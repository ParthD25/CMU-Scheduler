"use client";
// Term dashboard › "Advisor requests waiting" (brief 4; named so in round 9): every section change an advisor asked
// for in this term, the count of those still waiting, and Approve / Reject for staff. Approve re-checks seats and
// conflicts on the current schedule and saves an ordinary, undoable version; on a final term the server answers with
// the way back in.
// Round 10 (A4): the Advisors tab's queue (AdvisorRequestsQueue) lists what is waiting in every live term the admin
// manages, with the same table and dialog; the dashboard keeps this card for editors, and admins get one line there
// (AdvisorRequestsLine) with the count and the way to the tab.
import { ArrowRight, Check, RefreshCw, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { describeChange } from "@/lib/advisor-scope";
import * as api from "@/lib/api";
import { ownWrite } from "@/lib/live-text";
import { useApp } from "./AppProvider";
import { errorText, when, who } from "@/lib/files";
import type { AdvisorRequestsAcrossTerms, ChangeRequest, ChangeRequestList, ChangeRequestStatus, TermWithHead } from "@/lib/types";
import { RuledTable } from "./RuledTable";
import { Button, ButtonLink, Chip, Field, Notice, Panel, type ChipTone } from "./ui";
import s from "./ChangeRequestsCard.module.css";

const STATUS: Record<ChangeRequestStatus, { tone: ChipTone; word: string }> = {
  pending: { tone: "warn", word: "Waiting" },
  approved: { tone: "ok", word: "Approved" },
  rejected: { tone: "bad", word: "Rejected" },
  withdrawn: { tone: "outline", word: "Withdrawn" },
};
const SHOWN_DECIDED = 10;

export function ChangeRequestsCard({
  term,
  canDecide,
  onApplied,
}: {
  term: TermWithHead;
  canDecide: boolean;
  /** An approval saved a new version: the dashboard refreshes the term (head run, counts). */
  onApplied?: () => Promise<void> | void;
}) {
  const [list, setList] = useState<ChangeRequestList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<{ req: ChangeRequest; action: "approve" | "reject" } | null>(null);
  const [allDecided, setAllDecided] = useState(false);

  const load = useCallback(async () => {
    try {
      setList(await api.listChangeRequests(term.id));
    } catch (e) {
      setError(errorText(e));
    }
  }, [term.id]);
  // again whenever the term's change requests changed (round 5: the live counter's `requests`, so an advisor's new
  // request, a withdrawal or another staff member's decision shows here without a refresh)
  const { requestsTick } = useApp();
  useEffect(() => {
    let live = true;
    api.listChangeRequests(term.id).then(
      (r) => live && setList(r),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [term.id, requestsTick]);

  const decide = async (req: ChangeRequest, action: "approve" | "reject", decisionNote: string) => {
    setError(null);
    setNote(null);
    try {
      // approve sends the section this card shows as the student's current one: if someone changed it since the card
      // loaded, the server refuses (409, naming who) and the reload below shows the latest
      const r = await api.decideChangeRequest(term.id, {
        id: req.id,
        action,
        ...(decisionNote ? { note: decisionNote } : {}),
        ...(action === "approve" ? { expectFrom: req.from } : {}),
      });
      if (r.applied) ownWrite(r.applied.versionId); // the live update after it is this tab's own approval: not announced
      setNote(decidedNote(req, action, decisionNote, term.status === "final"));
      await load();
      if (r.applied) await onApplied?.();
      return true;
    } catch (e) {
      setError(errorText(e));
      await load();
      return false;
    }
  };

  const requests = list?.requests ?? [];
  const pending = requests.filter((r) => r.status === "pending");
  const decided = requests.filter((r) => r.status !== "pending");
  const shownDecided = allDecided ? decided : decided.slice(0, SHOWN_DECIDED);
  const finalTerm = term.status === "final";

  return (
    <Panel
      title={
        <span className={s.title}>
          {/* round 9 (QA A1): requests only; advisors' direct edits are counted on their own line above the card */}
          Advisor requests waiting <Chip tone={pending.length ? "warn" : "outline"}>{list ? pending.length : "…"}</Chip>
        </span>
      }
      eyebrow="Section changes program advisors asked for"
    >
      <div className="stack-sm">
        {error && (
          <Notice
            tone="bad"
            actions={
              finalTerm ? (
                <ButtonLink href="/history" size="sm">
                  Open History
                </ButtonLink>
              ) : undefined
            }
          >
            {error}
          </Notice>
        )}
        {note && <Notice tone="ok">{note}</Notice>}
        {finalTerm && pending.length > 0 && (
          <p className="small muted">
            {/* round 10 (A9): an approval on a FINAL term amends the FINAL run, an admin's decision */}
            This term is final: an admin approves these on the Advisors tab, each as a new version of the FINAL run (it stays
            final). Rejecting works here as is.
          </p>
        )}
        {!list ? (
          <p className="small muted" role="status">
            Loading…
          </p>
        ) : !requests.length ? (
          <p className="small muted">Nothing waiting. Advisors you add on the Advisors tab can ask for section changes here.</p>
        ) : (
          <>
            {pending.length > 0 ? (
              <RequestTable rows={pending} canDecide={canDecide} canApprove={!finalTerm} onDecide={(req, action) => setDeciding({ req, action })} />
            ) : (
              <p className="small muted">Nothing waiting.</p>
            )}
            {decided.length > 0 && (
              <details className={s.details}>
                <summary className="small">Decided and withdrawn ({decided.length})</summary>
                <RequestTable rows={shownDecided} canDecide={false} onDecide={() => undefined} />
                {decided.length > SHOWN_DECIDED && !allDecided && (
                  <Button size="sm" variant="ghost" onClick={() => setAllDecided(true)}>
                    Show all {decided.length}
                  </Button>
                )}
              </details>
            )}
          </>
        )}
      </div>
      <DecideDialog
        target={deciding}
        onClose={() => setDeciding(null)}
        onSubmit={async (decisionNote) => {
          if (!deciding) return;
          await decide(deciding.req, deciding.action, decisionNote); // success or not, the card shows the outcome
          setDeciding(null);
        }}
      />
    </Panel>
  );
}

function RequestTable({
  rows,
  canDecide,
  canApprove = true,
  onDecide,
}: {
  rows: ChangeRequest[];
  canDecide: boolean;
  /** Round 10 (A9): false on the dashboard card of a FINAL term (an admin approves those on the Advisors tab). */
  canApprove?: boolean;
  onDecide: (req: ChangeRequest, action: "approve" | "reject") => void;
}) {
  return (
    <RuledTable
      caption="Advisor change requests"
      rows={rows}
      rowKey={(r) => r.id}
      tight
      columns={[
        { key: "when", header: "When", mono: true, render: (r) => when(r.createdAt) },
        {
          key: "who",
          header: "Advisor",
          render: (r) => (
            <span className={s.cell}>
              <span title={r.requester}>{who(r.requester)}</span>
              {r.requesterAccessRemoved && <Chip tone="outline">requester access removed</Chip>}
            </span>
          ),
        },
        { key: "program", header: "Program", render: (r) => r.program },
        { key: "student", header: "Student", mono: true, render: (r) => r.student },
        {
          key: "change",
          header: "Change",
          render: (r) => (
            <span className={s.cell}>
              <span className="mono">{describeChange(r)}</span>
              <span className="tiny muted">
                seats when asked {r.seats.load}
                {r.seats.capacity ? ` / ${r.seats.capacity}` : ""}
              </span>
            </span>
          ),
        },
        { key: "reason", header: "Reason", render: (r) => r.reason },
        {
          key: "status",
          header: "Status",
          render: (r) => (
            <span className={s.cell}>
              <Chip tone={STATUS[r.status].tone}>{STATUS[r.status].word}</Chip>
              {r.decidedBy && (
                <span className="tiny muted">
                  {who(r.decidedBy)} · {when(r.decidedAt)}
                  {r.decisionNote ? ` · “${r.decisionNote}”` : ""}
                </span>
              )}
            </span>
          ),
        },
        ...(canDecide
          ? [
              {
                key: "act",
                header: <span className="sr-only">Decide</span>,
                render: (r: ChangeRequest) => (
                  <span className={s.actions}>
                    {canApprove && (
                      <Button size="sm" variant="primary" icon={Check} onClick={() => onDecide(r, "approve")} aria-label={`Approve ${r.student} ${describeChange(r)}`}>
                        Approve
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" icon={X} onClick={() => onDecide(r, "reject")} aria-label={`Reject ${r.student} ${describeChange(r)}`}>
                      Reject
                    </Button>
                  </span>
                ),
              },
            ]
          : []),
      ]}
    />
  );
}

function DecideDialog({
  target,
  onClose,
  onSubmit,
}: {
  target: { req: ChangeRequest; action: "approve" | "reject" } | null;
  onClose: () => void;
  onSubmit: (note: string) => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (target && d && !d.open) d.showModal();
    if (!target && d?.open) d.close();
  }, [target]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await onSubmit(text.trim());
      setText("");
    } finally {
      setBusy(false);
    }
  };
  const approve = target?.action === "approve";
  return (
    <dialog ref={ref} className={s.dialog} onClose={onClose} aria-labelledby="decide-title">
      {target && (
        <form className="stack-sm" onSubmit={submit}>
          <h2 id="decide-title" className={s.dialogTitle}>
            {approve ? "Approve" : "Reject"} this change?
          </h2>
          <p className="small">
            <span className="mono">{target.req.student}</span> · <span className="mono">{describeChange(target.req)}</span> · asked by{" "}
            {target.req.requester}: “{target.req.reason}”
          </p>
          <p className="small muted">
            {approve
              ? "Seats and time conflicts are checked again on the current schedule. If it still fits, it is saved as a new version you can undo on Review; if not, nothing changes and you see why."
              : "The advisor sees that it was rejected, with your note if you add one."}
          </p>
          <Field label={approve ? "Note to the advisor (optional)" : "Why (recommended)"} hint="At most 300 characters. No personal details.">
            <textarea rows={2} maxLength={300} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
          </Field>
          <div className="cluster">
            <Button type="button" className="push" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant={approve ? "primary" : "danger"} disabled={busy}>
              {busy ? "Saving…" : approve ? "Approve and apply" : "Reject"}
            </Button>
          </div>
        </form>
      )}
    </dialog>
  );
}

/** "Approved: x123 95-703 A to B is saved …" / "Rejected: …", the one note both lists show after a decision. */
const decidedNote = (req: ChangeRequest, action: "approve" | "reject", decisionNote: string, finalTerm = false) =>
  action === "approve"
    ? finalTerm
      ? // round 10 (integration): on a FINAL term the change can't be undone on Review (the term is read only there)
        `Approved: ${req.student} ${describeChange(req)} is saved as a new version of the FINAL run (it stays final); filed FINAL files are out of date until they are filed again.`
      : `Approved: ${req.student} ${describeChange(req)} is saved as a new version (undoable on Review).`
    : `Rejected: ${req.student} ${describeChange(req)}. The advisor sees the decision${decisionNote ? " and your note" : ""}.`;

/**
 * Round 10 (A4): Advisors › "Requests waiting": the pending advisor requests of every live term in the workspaces the
 * admin manages (GET /api/access/advisors/requests), newest term first, each term with the same table and decide
 * dialog as the dashboard card. Read again after each decision, on Refresh, and when the open term's requests move.
 */
export function AdvisorRequestsQueue() {
  const { term: openTerm, requestsTick, refreshTerms } = useApp();
  const [queue, setQueue] = useState<AdvisorRequestsAcrossTerms | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [deciding, setDeciding] = useState<{ termId: string; req: ChangeRequest; action: "approve" | "reject" } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setQueue(await api.listAdvisorRequests());
      setError(null); // round 10 (integration): a Refresh that worked clears the last failure
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    let live = true;
    api.listAdvisorRequests().then(
      (r) => {
        if (!live) return;
        setQueue(r);
        setError(null);
      },
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [requestsTick]);

  const decide = async (termId: string, req: ChangeRequest, action: "approve" | "reject", decisionNote: string) => {
    setError(null);
    setNote(null);
    try {
      const r = await api.decideChangeRequest(termId, {
        id: req.id,
        action,
        ...(decisionNote ? { note: decisionNote } : {}),
        ...(action === "approve" ? { expectFrom: req.from } : {}),
      });
      if (r.applied) ownWrite(r.applied.versionId);
      setNote(decidedNote(req, action, decisionNote, queue?.terms.find((t) => t.termId === termId)?.final === true));
      if (r.applied && termId === openTerm?.id) await refreshTerms();
    } catch (e) {
      setError(errorText(e));
    }
    await load();
  };

  return (
    <Panel
      title={
        <span className={s.title}>
          Requests waiting <Chip tone={queue?.pending ? "warn" : "outline"}>{queue ? queue.pending : "…"}</Chip>
        </span>
      }
      eyebrow="Section changes advisors asked for, in every live term you manage"
      actions={
        <Button size="sm" variant="ghost" icon={RefreshCw} disabled={loading} onClick={() => void load()}>
          {loading ? "Refreshing…" : "Refresh"}
        </Button>
      }
    >
      <div className="stack-sm" aria-live="polite">
        {error && <Notice tone="bad">{error}</Notice>}
        {note && <Notice tone="ok">{note}</Notice>}
        {!queue ? (
          !error && (
            <p className="small muted" role="status">
              Loading…
            </p>
          )
        ) : !queue.terms.length ? (
          <p className="small muted">Nothing waiting in any live term you manage.</p>
        ) : (
          queue.terms.map((t) => (
            <section key={t.termId} className="stack-sm" aria-label={`Requests waiting in ${t.termName}`}>
              <h3 className={s.termHead}>
                {t.termName} {t.final && <Chip tone="bad">FINAL</Chip>} <Chip tone="warn">{t.requests.length}</Chip>
              </h3>
              {t.final && (
                <p className="small muted">
                  This term is final: an approval saves a new version of the FINAL run (it stays final), and its filed FINAL files
                  are marked out of date until they are filed again.
                </p>
              )}
              <RequestTable rows={t.requests} canDecide onDecide={(req, action) => setDeciding({ termId: t.termId, req, action })} />
              {t.truncated && <p className="tiny muted">Showing the first {t.requests.length}; decide some to see the rest.</p>}
            </section>
          ))
        )}
        {/* round 10 (integration): the queue asks the newest live terms only; it says how many more there are */}
        {!!queue?.termsLeftOut && (
          <p className="tiny muted">
            {queue.termsLeftOut} older live term{queue.termsLeftOut === 1 ? " isn't" : "s aren't"} checked here; open one on the
            Dashboard to see its requests, or archive the terms that are done.
          </p>
        )}
      </div>
      <DecideDialog
        target={deciding}
        onClose={() => setDeciding(null)}
        onSubmit={async (decisionNote) => {
          if (!deciding) return;
          await decide(deciding.termId, deciding.req, deciding.action, decisionNote);
          setDeciding(null);
        }}
      />
    </Panel>
  );
}

/** Round 10 (A4): the dashboard's line for admins and above: how many requests wait in this term, and the way to the
 *  Advisors tab, where they decide them (with every other live term's). */
export function AdvisorRequestsLine({ term }: { term: TermWithHead }) {
  const { requestsTick } = useApp();
  const [pending, setPending] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    api.listChangeRequests(term.id).then(
      (r) => live && setPending(r.pending),
      () => live && setPending(null),
    );
    return () => {
      live = false;
    };
  }, [term.id, requestsTick]);
  return (
    <p className="small">
      <Link href="/advisors" className={s.link}>
        Advisor requests: {pending === null ? "…" : `${pending} waiting`} · open Advisors <ArrowRight size={14} aria-hidden />
      </Link>
    </p>
  );
}
