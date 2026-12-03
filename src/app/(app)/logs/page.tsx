"use client";
// Records › Logs (2026-11-09): the failures and system issues anyone met (src/lib/failure-log.ts), for the App owner,
// co-owners and the platform operator; the nav item is theirs only and the routes refuse everyone else. Failures only:
// what people did is History, Access and the activity record. Newest first, filtered by area and by resolved, marked
// resolved per row or for the whole filter (and opened again), exported as CSV. Times are Eastern.
import { Download, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "@/components/AppProvider";
import { PageHeader } from "@/components/PageHeader";
import { RuledTable } from "@/components/RuledTable";
import { Button, Notice, Panel } from "@/components/ui";
import * as api from "@/lib/api";
import { AREA_LABELS, codeWords, FAILURE_AREAS, markAllNote, recoveredWords, roleWords, userWords } from "@/lib/failure-text";
import { datedFileName } from "@/lib/file-download";
import { errorText, when } from "@/lib/files";
import type { FailureArea, FailureEntry, FailureResolvedFilter } from "@/lib/types";
import s from "./page.module.css";

/** Shown to anyone else who opens /logs. */
const LOGS_OWNER_ONLY = "The Logs are for the App owner, co-owners and the platform operator.";
/** The most rounds one "Mark all resolved" press takes (200 entries each on the server). */
const MARK_ALL_ROUNDS = 10;
const RESOLVED_FILTERS: { value: FailureResolvedFilter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "All" },
];

export default function LogsPage() {
  const { ownerPowers } = useApp();
  return (
    <>
      <PageHeader title="Logs" eyebrow="Records · App owner, co-owners and the platform operator">
        Failures and system issues anyone met, newest first: what failed, for whom, in which term, and whether the app
        carried on. What people did is under History and Access. Times are Eastern; entries go after 90 days.
      </PageHeader>
      {ownerPowers ? <LogsView /> : <Notice tone="info">{LOGS_OWNER_ONLY}</Notice>}
    </>
  );
}

function LogsView() {
  const [area, setArea] = useState<FailureArea | null>(null);
  const [resolved, setResolved] = useState<FailureResolvedFilter>("open");
  const [entries, setEntries] = useState<FailureEntry[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [ask, setAsk] = useState(0); // Refresh, and a change of state, ask again
  const seq = useRef(0); // the newest request; an older one's answer landing later is dropped

  useEffect(() => {
    const mine = ++seq.current;
    const load = async () => {
      setBusy(true);
      try {
        const list = await api.getFailures({ area, resolved });
        if (mine !== seq.current) return;
        setEntries(list.entries);
        setNext(list.next);
        setProblem(null);
      } catch (e) {
        if (mine === seq.current) setProblem(errorText(e));
      } finally {
        if (mine === seq.current) setBusy(false);
      }
    };
    void load();
  }, [area, resolved, ask]);

  const refresh = useCallback(() => setAsk((n) => n + 1), []);
  const changed = () => {
    window.dispatchEvent(new Event(api.FAILURES_CHANGED_EVENT));
    refresh();
  };

  const older = async () => {
    if (!next) return;
    const mine = ++seq.current;
    setBusy(true);
    try {
      const list = await api.getFailures({ area, resolved, before: next });
      if (mine !== seq.current) return;
      setEntries((cur) => [...(cur ?? []), ...list.entries]);
      setNext(list.next);
      setProblem(null); // an earlier failed Show older is over (PR #136 review, Bugbot)
    } catch (e) {
      if (mine !== seq.current) return;
      setProblem(errorText(e));
      // a 409: the entry this page went on from is gone (PR #136 review, Bugbot); the same cursor would only fail again,
      // so Show older goes away until Refresh reads the latest
      if (e instanceof api.ApiError && e.status === 409) setNext(null);
    } finally {
      if (mine === seq.current) setBusy(false);
    }
  };

  const markOne = async (row: FailureEntry, to: boolean) => {
    setBusy(true);
    setNote(null);
    try {
      await api.resolveFailures({ ids: [row.id], resolved: to });
      changed();
    } catch (e) {
      setProblem(errorText(e));
      setBusy(false);
    }
  };

  // the whole filter, 200 at a time on the server (at most MARK_ALL_ROUNDS rounds here: 2,000 entries); past that the
  // note says some are still open, so the press is never read as having cleared them all
  const markAll = async () => {
    setBusy(true);
    setNote(null);
    let total = 0;
    let more = false;
    try {
      for (let round = 0; round < MARK_ALL_ROUNDS; round++) {
        const out = await api.resolveFailures({ all: true, area, resolved: true });
        total += out.changed;
        more = out.more;
        if (!more) break;
      }
      setNote(markAllNote(total, more));
      changed();
    } catch (e) {
      setProblem(errorText(e));
      setBusy(false);
    }
  };

  const exportCsv = async () => {
    setNote(null);
    try {
      await api.downloadAuthenticated(api.failureExportPath({ area, resolved }), datedFileName("failure_log", "csv"));
    } catch (e) {
      setProblem(errorText(e));
    }
  };

  const openShown = (entries ?? []).some((r) => !r.resolved);
  const scope = area ? AREA_LABELS[area] : "every area";
  return (
    <div className="stack">
      <div className={s.filterBar}>
        <div className={s.filters} role="group" aria-label="Area">
          <button type="button" className={s.filter} aria-pressed={area === null} onClick={() => setArea(null)}>
            All areas
          </button>
          {FAILURE_AREAS.map((a) => (
            <button key={a} type="button" className={s.filter} aria-pressed={area === a} onClick={() => setArea(a)}>
              {AREA_LABELS[a]}
            </button>
          ))}
        </div>
        <div className={s.filters} role="group" aria-label="Resolved">
          {RESOLVED_FILTERS.map((f) => (
            <button key={f.value} type="button" className={s.filter} aria-pressed={resolved === f.value} onClick={() => setResolved(f.value)}>
              {f.label}
            </button>
          ))}
        </div>
      </div>
      <div className="cluster">
        <Button icon={RefreshCw} disabled={busy} onClick={refresh}>
          {busy ? "Reading…" : "Refresh"}
        </Button>
        <Button icon={Download} disabled={busy} onClick={() => void exportCsv()}>
          Export CSV
        </Button>
        {resolved !== "resolved" && openShown && (
          <Button disabled={busy} onClick={() => void markAll()}>
            Mark all open in {scope} resolved
          </Button>
        )}
      </div>
      <div aria-live="polite" className="stack-sm">
        {problem && <Notice tone="bad">{problem}</Notice>}
        {note && <Notice tone="ok">{note}</Notice>}
      </div>
      <Panel flush title="Failures" eyebrow="Newest first · repeats within 10 minutes are counted on one line">
        <RuledTable
          caption="Failures"
          rows={entries ?? []}
          rowKey={(r) => r.id}
          empty={entries ? (resolved === "open" ? "Nothing open. No failures need a look." : "No entries for this filter.") : problem && !busy ? "The Logs couldn't be read. Press Refresh to try again." : "Loading…"}
          columns={[
            {
              key: "at",
              header: "Time (ET)",
              mono: true,
              render: (r) => (
                <>
                  {when(r.at)}
                  {r.count > 1 && (
                    <div className="tiny muted">
                      {r.count} times, last {when(r.lastAt)}
                    </div>
                  )}
                </>
              ),
            },
            {
              key: "user",
              header: "User",
              render: (r) => (
                <>
                  <span className={r.email ? "mono" : undefined}>{userWords(r)}</span>
                  {r.email && <div className="tiny muted">{roleWords(r.role)}</div>}
                </>
              ),
            },
            { key: "area", header: "Area", render: (r) => AREA_LABELS[r.area] },
            { key: "what", header: "What failed", render: (r) => codeWords(r.code, r.area) },
            {
              key: "code",
              header: "Code / message",
              render: (r) => (
                <>
                  <span className="mono" title={r.ref ? `Request id ${r.ref}` : undefined}>
                    {r.code}
                    {r.status ? ` · ${r.status}` : ""}
                  </span>
                  {r.message && <div className="tiny muted">{r.message}</div>}
                  {r.route && <div className="tiny muted mono">{r.route}</div>}
                </>
              ),
            },
            { key: "term", header: "Term", render: (r) => r.termName ?? "—" },
            { key: "recovered", header: "Recovered", render: (r) => recoveredWords(r.recovered) || "—" },
            {
              key: "resolved",
              header: "Resolved",
              render: (r) =>
                r.resolved ? (
                  <>
                    <span>Resolved</span>
                    <div className="tiny muted">
                      {r.resolvedBy ?? ""}
                      {r.resolvedAt ? ` · ${when(r.resolvedAt)}` : ""}
                    </div>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void markOne(r, false)}>
                      Reopen
                    </Button>
                  </>
                ) : (
                  <Button size="sm" disabled={busy} onClick={() => void markOne(r, true)}>
                    Mark resolved
                  </Button>
                ),
            },
          ]}
        />
        {next && (
          <div className={s.more}>
            <Button size="sm" disabled={busy} onClick={() => void older()}>
              Show older
            </Button>
          </div>
        )}
      </Panel>
    </div>
  );
}
