"use client";

import { useEffect, useState } from "react";
import { useApp } from "@/components/AppProvider";
import { PageHeader } from "@/components/PageHeader";
import { useConfirm } from "@/components/ConfirmDialog";
import { RuledTable } from "@/components/RuledTable";
import { Button, Notice, Panel } from "@/components/ui";
import { decideSchedulingRule, deleteSchedulingReview, getSchedulingOccurrences, getSchedulingReview, getSchedulingRules, resolveSchedulingReview } from "@/lib/api";
import { exemptRuleLabel, parseExemptRuleKey } from "@/lib/exempt-rule";
import { errorText, when } from "@/lib/files";
import { schedulingFailureLabel } from "@/lib/scheduling-flags";
import type { OwnerSchedulingOccurrencePage, OwnerSchedulingReviewIssue, OwnerSchedulingReviewPage, SchedulingRuleProposal } from "@/lib/types";

export default function SchedulingReviewPage() {
  const { owner, currentWorkspaceId, accessUnconfirmed } = useApp();
  return (
    <>
      <PageHeader title="Scheduling review" eyebrow="Records · App owner">
        Review flagged requirements and scheduling failures.
      </PageHeader>
      {owner && currentWorkspaceId ? (
        <>
          <IssueList key={`issues-${currentWorkspaceId}`} workspaceId={currentWorkspaceId} readOnly={accessUnconfirmed} />
          <FutureRules key={`rules-${currentWorkspaceId}`} workspaceId={currentWorkspaceId} readOnly={accessUnconfirmed} />
        </>
      ) : <Notice tone="info">Scheduling review records are available to the App owner in their workspace.</Notice>}
    </>
  );
}

const ruleStatus: Record<SchedulingRuleProposal["state"], string> = {
  pending: "Awaiting approval", approved: "Active", rejected: "Rejected", disabled: "Disabled", superseded: "Superseded",
};
const staffAnswerLabel: Record<NonNullable<OwnerSchedulingReviewIssue["lastStaffAction"]>, string> = {
  keep_unplaced: "Keep unplaced for this version",
  intentional: "Change was intentional",
  correct_upload: "Correct the current upload",
  other: "Other · follow-up needed",
};

function ruleScope(rule: SchedulingRuleProposal): string {
  const cell = parseExemptRuleKey(rule.cellKey);
  return cell ? `${cell.program} · ${cell.courses.join(" → ")}` : rule.cellKey;
}

function FutureRules({ workspaceId, readOnly }: { workspaceId: string; readOnly: boolean }) {
  const { terms } = useApp();
  const { confirm, dialog } = useConfirm();
  const [proposals, setProposals] = useState<SchedulingRuleProposal[]>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    getSchedulingRules(workspaceId).then(
      (result) => { if (live) { setProposals(result.proposals); setProblem(""); } },
      (error: unknown) => { if (live) setProblem(errorText(error)); },
    );
    return () => { live = false; };
  }, [workspaceId, revision]);

  async function decide(row: SchedulingRuleProposal, action: "approve" | "reject" | "disable") {
    const current = row.subjectKey ? proposals?.find((item) => item.subjectKey === row.subjectKey && item.cellKey === row.cellKey && item.state === "approved") : undefined;
    const verb = action === "approve" ? "Approve" : action === "reject" ? "Reject" : "Disable";
    if (!await confirm({
      title: `${verb} this rule?`,
      body: `${ruleScope(row)}. ${exemptRuleLabel(row.rule)}. ${action === "approve" ? `Later builds started by ${row.subjectEmail} in this workspace use this default for an exact match unless they saved an answer for that term.` : action === "disable" ? `Later builds started by ${row.subjectEmail} stop using this personal default.` : "This proposal will be closed."}${action === "approve" && current ? ` Replaces their active answer: ${exemptRuleLabel(current.rule)}.` : ""}`,
      confirmLabel: verb,
    })) return;
    setBusy(true);
    try {
      await decideSchedulingRule(workspaceId, row.id, action, current?.id ?? null);
      setRevision((value) => value + 1);
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Future exemption rules" actions={<Button size="sm" disabled={busy} onClick={() => setRevision((value) => value + 1)}>Refresh rules</Button>}>
      {problem && <Notice tone="warn">{problem}</Notice>}
      {proposals ? <RuledTable caption="Future exemption rules" rows={proposals} rowKey={(row) => row.id} empty="No exemption rule proposals yet."
        columns={[
          { key: "cellKey", header: "Requirement", render: ruleScope },
          { key: "subject", header: "Applies to", render: (row) => row.subjectEmail ?? "Legacy · unassigned" },
          { key: "rule", header: "Exemption behavior", render: (row) => exemptRuleLabel(row.rule) },
          { key: "term", header: "Proposed from", render: (row) => terms.find((term) => term.id === row.termId)?.name ?? row.termId },
          { key: "state", header: "Status", render: (row) => row.state === "approved" && !row.subjectKey ? "Inactive" : ruleStatus[row.state] },
          { key: "actions", header: "Actions", render: (row) => row.state === "pending" ? (
            <>
              {row.subjectKey && <Button size="sm" disabled={busy || readOnly} onClick={() => void decide(row, "approve")}>Approve</Button>}{" "}
              <Button size="sm" disabled={busy || readOnly} onClick={() => void decide(row, "reject")}>Reject</Button>
            </>
          ) : row.state === "approved" && row.subjectKey ? (
            <Button size="sm" disabled={busy || readOnly} onClick={() => void decide(row, "disable")}>Disable</Button>
          ) : null },
        ]} /> : !problem && <p role="status">Loading rule proposals…</p>}
      {dialog}
    </Panel>
  );
}

function IssueList({ workspaceId, readOnly }: { workspaceId: string; readOnly: boolean }) {
  const { terms } = useApp();
  const { confirm, dialog } = useConfirm();
  const [page, setPage] = useState<OwnerSchedulingReviewPage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    getSchedulingReview(workspaceId).then(
      (result) => { if (current) { setPage(result); setProblem(null); } },
      (error: unknown) => { if (current) setProblem(errorText(error)); },
    );
    return () => { current = false; };
  }, [workspaceId, revision]);

  async function older(cursor: string) {
    setBusy(true);
    try {
      const result = await getSchedulingReview(workspaceId, cursor);
      setPage((previous) => ({
        issues: [...(previous?.issues ?? []), ...result.issues.filter((issue) =>
          !previous?.issues.some((row) => row.id === issue.id),
        )],
        nextCursor: result.nextCursor,
      }));
      setProblem(null);
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  async function resolve(issue: OwnerSchedulingReviewIssue) {
    setBusy(true);
    try {
      const updated = await resolveSchedulingReview(workspaceId, issue.id, issue.occurrences, issue.recordKey);
      setPage((previous) => previous && ({
        ...previous,
        issues: previous.issues.map((row) => row.id === updated.id ? updated : row),
      }));
      setProblem(null);
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  async function remove(issue: OwnerSchedulingReviewIssue) {
    if (!issue.deleting && !(await confirm({
      title: "Delete this scheduling review record?",
      body: "This deletes the flag and its occurrence history from Scheduling review. A later occurrence can create a new record.",
      confirmLabel: "Delete record",
      danger: true,
    }))) return;
    setBusy(true);
    setProblem(null);
    setSelected((previous) => previous === issue.id ? null : previous);
    try {
      let result = await deleteSchedulingReview(workspaceId, issue.id, issue.occurrences, issue.recordKey);
      if (!result.done) {
        setPage((previous) => previous && ({
          ...previous,
          issues: previous.issues.map((row) => row.id === issue.id ? { ...row, deleting: true } : row),
        }));
        do {
          result = await deleteSchedulingReview(workspaceId, issue.id, issue.occurrences, issue.recordKey);
        } while (!result.done);
      }
      setPage(null);
      setRevision((value) => value + 1);
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  const nextCursor = page?.nextCursor;
  return (
    <Panel title="Scheduling flags" actions={<Button size="sm" disabled={busy} onClick={() => {
      setPage(null);
      setProblem(null);
      setSelected(null);
      setRevision((value) => value + 1);
    }}>Refresh</Button>}>
      {problem && <Notice tone="warn">{problem}</Notice>}
      {page ? <>
        <RuledTable
          caption="Scheduling review records"
          rows={page.issues}
          rowKey={(row) => row.id}
          empty="No scheduling flags recorded yet."
          columns={[
            { key: "termId", header: "Term", render: (row) => terms.find((term) => term.id === row.termId)?.name ?? row.termId },
            { key: "course", header: "Flag", render: (row) => row.failure ? schedulingFailureLabel[row.failure] : row.sectionOfferingMissing ? `${row.course} · fewer sections than last year` : row.course },
            { key: "state", header: "Status", render: (row) => row.deleting ? "Deletion in progress" : row.state === "open" ? "Open" : "Resolved" },
            { key: "occurrences", header: "Occurrences", render: (row) => row.occurrences, num: true },
            { key: "lastSeenAt", header: "Last seen", render: (row) => when(row.lastSeenAt) },
            { key: "lastStaffAction", header: "Latest staff answer", render: (row) => row.lastStaffAction ? (
              <>
                {staffAnswerLabel[row.lastStaffAction]}
                {row.lastStaffActionAt && <div className="small muted">{when(row.lastStaffActionAt)}</div>}
              </>
            ) : "—" },
            { key: "actions", header: "Actions", render: (row) => (
              <>
                {!row.deleting && <Button size="sm" disabled={busy} aria-expanded={selected === row.id} onClick={() => setSelected(selected === row.id ? null : row.id)}>
                  {selected === row.id ? "Hide history" : "View history"}
                </Button>}{" "}
                {!row.deleting && row.state === "open" && <Button size="sm" disabled={busy || readOnly} onClick={() => void resolve(row)}>Resolve</Button>}{" "}
                <Button size="sm" disabled={busy || readOnly} onClick={() => void remove(row)}>{row.deleting ? "Finish deletion" : "Delete record"}</Button>
              </>
            ) },
          ]}
        />
        {selected && <OccurrenceHistory key={selected} workspaceId={workspaceId} issueId={selected} />}
        {nextCursor && <Button size="sm" disabled={busy} onClick={() => void older(nextCursor)}>Show older</Button>}
      </> : !problem && <p role="status">Loading scheduling review…</p>}
      {dialog}
    </Panel>
  );
}

function OccurrenceHistory({ workspaceId, issueId }: { workspaceId: string; issueId: string }) {
  const [history, setHistory] = useState<OwnerSchedulingOccurrencePage>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    getSchedulingOccurrences(workspaceId, issueId).then(
      (result) => { if (live) setHistory(result); },
      (cause: unknown) => { if (live) setError(errorText(cause)); },
    );
    return () => { live = false; };
  }, [workspaceId, issueId]);

  async function older(cursor: string) {
    setBusy(true);
    setError("");
    try {
      const result = await getSchedulingOccurrences(workspaceId, issueId, cursor);
      setHistory((previous) => ({
        occurrences: [...(previous?.occurrences ?? []), ...result.occurrences],
        nextCursor: result.nextCursor,
      }));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const cursor = history?.nextCursor;
  return (
    <section aria-label="Occurrence history">
      <h3>Occurrence history</h3>
      {error && <Notice tone="warn">{error}</Notice>}
      {history ? (
        <ul>{history.occurrences.map((item) => (
          <li key={item.id}>{when(item.at)} · {item.versionId ? "Saved schedule version" : "Term activity"}</li>
        ))}</ul>
      ) : !error && <p role="status">Loading history…</p>}
      {cursor && <Button size="sm" disabled={busy} onClick={() => void older(cursor)}>Show earlier occurrences</Button>}
    </section>
  );
}
