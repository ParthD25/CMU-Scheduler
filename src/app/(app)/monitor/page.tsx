"use client";
// Records · Monitor (round 10, O3; owner decision 8): the platform operator's own page, read only. The app's health and
// activity (src/lib/monitor.ts), the activity record's entries projected without student data, the error log, and the
// Firebase / Google Cloud and Vercel figures through the credentials the App owner added (each off until set). Every
// route answers the operator only, signed in within the hour: an older sign-in is asked to confirm with Google first.
// Refreshed by hand only (a load reads up to about 550 documents from the same daily quota as the app; within a minute,
// about none: the server keeps what it read). A Type change asks for the entries only (round 11).
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "@/components/AppProvider";
import { PageHeader } from "@/components/PageHeader";
import { RuledTable } from "@/components/RuledTable";
import { Button, Chip, Field, Notice, Panel } from "@/components/ui";
import * as api from "@/lib/api";
import { monitorEventWords } from "@/lib/event-words";
import { errorText, when } from "@/lib/files";
import { actorWords, detailWords, EVENT_FILTERS, metricValue, MONITOR_REFRESH_COST, peopleLine, platformLine, runTimeWords, targetWords } from "@/lib/monitor-text";
import { chainLines, integrityLine, quotaLine } from "@/lib/owner-text";
import { askTodayLines, errorLogLines } from "@/lib/system-text";
import type { ErrorLogEntry, MonitorEventList, MonitorPlatform, MonitorSummary } from "@/lib/types";

/** Shown to anyone else who opens /monitor (the nav item is the operator's only; the routes refuse everyone else). */
const MONITOR_OPERATOR_ONLY = "The Monitor is for the platform operator only.";

export default function MonitorPage() {
  const { operator } = useApp();
  return (
    <>
      <PageHeader title="Monitor" eyebrow="Records · platform operator · read only">
        The app&rsquo;s health and activity, the activity record without student data, the error log, and the platform&rsquo;s
        own figures. {MONITOR_REFRESH_COST}
      </PageHeader>
      {operator ? <MonitorView /> : <Notice tone="info">{MONITOR_OPERATOR_ONLY}</Notice>}
    </>
  );
}

interface Loaded {
  summary: MonitorSummary | null;
  events: MonitorEventList | null;
  errors: ErrorLogEntry[] | null;
  gcp: MonitorPlatform | null;
  vercel: MonitorPlatform | null;
}
const EMPTY: Loaded = { summary: null, events: null, errors: null, gcp: null, vercel: null };

function MonitorView() {
  const [data, setData] = useState<Loaded>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [reauth, setReauth] = useState(false);
  const [types, setTypes] = useState("");
  const [ask, setAsk] = useState(0); // a press of Refresh asks again
  const seq = useRef(0); // the newest request; an older one's answer landing later is dropped
  const lastTypes = useRef(types); // which dep changed: Type alone asks for the entries only

  useEffect(() => {
    const mine = ++seq.current;
    const fresh = () => mine === seq.current;
    const typeList = types ? types.split(",") : undefined;
    // round 11: only the Type filter changed: the entries alone (the server answers them from its minute-old slice, so
    // this reads nothing and adds one entry), never the other four calls again
    const loadEvents = async () => {
      setBusy(true);
      let events: MonitorEventList | null = null;
      let failed: unknown = null;
      try {
        events = await api.getMonitorEvents({ types: typeList, limit: 100 });
      } catch (e) {
        failed = e;
      }
      if (!fresh()) return;
      // the full load's notices about the other four parts stay (their panels still show what those notices explain);
      // this call only adds its own
      if (failed !== null) {
        if (api.reauthRequired(failed)) setReauth(true);
        else setProblems((p) => [...new Set([...p, errorText(failed)])]);
      }
      setData((d) => ({ ...d, events }));
      setBusy(false);
    };
    const run = async () => {
      setBusy(true);
      // round 10 (integration): one call after another, not all five at once: each writes a monitor.viewed entry on the
      // activity record's one head, and five transactions racing for it (beside the app's own) waited on each other
      // for seconds, past half a minute on a busy record
      const settle = async <T,>(f: () => Promise<T>): Promise<PromiseSettledResult<T>> => {
        try {
          return { status: "fulfilled", value: await f() };
        } catch (reason) {
          return { status: "rejected", reason };
        }
      };
      const summary = await settle(() => api.getMonitorSummary());
      const events = await settle(() => api.getMonitorEvents({ types: typeList, limit: 100 }));
      const errors = await settle(() => api.getMonitorErrors());
      const gcp = await settle(() => api.getMonitorPlatform("gcp"));
      const vercel = await settle(() => api.getMonitorPlatform("vercel"));
      if (!fresh()) return;
      const parts = [summary, events, errors, gcp, vercel];
      const value = <T,>(p: PromiseSettledResult<T>): T | null => (p.status === "fulfilled" ? p.value : null);
      const failed = parts.filter((p): p is PromiseRejectedResult => p.status === "rejected").map((p) => p.reason as unknown);
      setReauth(failed.some((e) => api.reauthRequired(e)));
      setProblems([...new Set(failed.filter((e) => !api.reauthRequired(e)).map((e) => errorText(e)))]);
      setData({ summary: value(summary), events: value(events), errors: value(errors)?.errors ?? null, gcp: value(gcp), vercel: value(vercel) });
      setBusy(false);
    };
    // decided by the dep that changed, not by ask: React StrictMode (next dev) runs this effect twice on mount with the
    // refs kept, and an ask-based check took the second run for a Type change, leaving four panels at "Loading…"
    const onlyTypes = lastTypes.current !== types;
    lastTypes.current = types;
    if (onlyTypes) void loadEvents();
    else void run();
  }, [ask, types]);

  const refresh = useCallback(() => setAsk((n) => n + 1), []);
  const confirmIt = async () => {
    try {
      await api.reauthenticate();
      refresh();
    } catch (e) {
      setProblems([errorText(e)]);
    }
  };

  const s = data.summary;
  const chain = s?.health.chain ? chainLines(s.health.chain) : null;
  return (
    <div className="stack">
      <div className="cluster">
        <Button icon={RefreshCw} disabled={busy} onClick={refresh}>
          {busy ? "Reading…" : "Refresh"}
        </Button>
        {s && <span className="small muted">Summary as of {when(s.generatedAt)}{s.cached ? " (kept for a minute)" : ""}.</span>}
      </div>
      <div aria-live="polite" className="stack-sm">
        {reauth && (
          <Notice tone="warn" title="Confirm it's you">
            The Monitor needs a sign-in from within the hour.{" "}
            <Button size="sm" onClick={() => void confirmIt()}>
              Confirm with Google
            </Button>
          </Notice>
        )}
        {problems.map((p) => (
          <Notice key={p} tone="bad">
            {p}
          </Notice>
        ))}
        {s?.notes?.map((n) => (
          <Notice key={n} tone="warn">
            {n}
          </Notice>
        ))}
      </div>

      {s && (
        <Panel title="Health" eyebrow="Activity record · integrity · database">
          <div className="stack-sm">
            {chain && (
              <>
                <p className="small">{chain.today}</p>
                <p className="small">{chain.caps}</p>
                <p className="small">{chain.size}</p>
              </>
            )}
            {s.health.chain && <p className="small">{integrityLine(s.health.chain)}</p>}
            {s.health.integrity?.open && <Notice tone="bad">The integrity alert is open: a check found a problem in the activity record.</Notice>}
            <p className="small">{quotaLine(s.health.lastQuotaOutageAt)}</p>
            {s.health.contentionRetries && (
              <p className="small">
                Busy-database retries on this server: {s.health.contentionRetries.retries} ({s.health.contentionRetries.rescued} went through, {s.health.contentionRetries.exhausted} refused).
              </p>
            )}
            <p className="small">Engine calls that ran out of time (504) in the error log: {s.engineTimeouts}.</p>
            {[...askTodayLines(s.askToday), ...errorLogLines(s.errorLog)].map((line) => (
              <p key={line} className="small">
                {line}
              </p>
            ))}
          </div>
        </Panel>
      )}

      {s && (
        <Panel flush title="Limits" eyebrow="Ask's budget per workspace · rate limits at 80% or more">
          <RuledTable
            caption="Ask budgets today"
            rows={s.ask.budgets}
            rowKey={(r) => r.workspaceId}
            empty="No Ask model calls today."
            columns={[
              { key: "ws", header: "Workspace", mono: true, render: (r) => r.workspaceId },
              // round 2 H: settled, held by calls still running, and what is left; a call goes ahead only when its own
              // worst case fits in what is left
              { key: "spent", header: "Spent", num: true, render: (r) => `$${r.spentUsd.toFixed(4)} of $${r.budgetUsd.toFixed(2)}` },
              { key: "reserved", header: "Reserved", num: true, render: (r) => `$${r.reservedUsd.toFixed(4)}` },
              { key: "remaining", header: "Remaining", num: true, render: (r) => `$${r.remainingUsd.toFixed(4)}` },
              { key: "calls", header: "Calls", num: true, render: (r) => `${r.calls} of ${r.callsMax}` },
              { key: "inFlight", header: "In flight", num: true, render: (r) => r.inFlight },
              { key: "state", header: "State", render: (r) => (r.exhausted ? <Chip tone="warn">Used up</Chip> : "—") },
            ]}
          />
          <RuledTable
            caption="Rate limits near full"
            rows={s.rateLimits}
            rowKey={(r) => r.key}
            empty="No rate limit is at 80% or more."
            columns={[
              { key: "key", header: "Limit and person", mono: true, render: (r) => r.key },
              { key: "used", header: "Used this hour", num: true, render: (r) => `${r.used} of ${r.limit}` },
              { key: "reset", header: "Room again", render: (r) => (r.resetsAt ? when(r.resetsAt) : "—") },
            ]}
          />
        </Panel>
      )}

      {s && (
        <Panel flush title="People" eyebrow={peopleLine(s.people.byRole)}>
          <RuledTable
            caption="Advisors whose access ends within 14 days"
            rows={s.people.advisorsEndingSoon}
            rowKey={(r) => r.email}
            empty="No advisor's access ends in the next 14 days."
            columns={[
              { key: "email", header: "Advisor", mono: true, render: (r) => r.email },
              { key: "ws", header: "Workspace", mono: true, render: (r) => r.workspaceId || "—" },
              { key: "ends", header: "Access ends", render: (r) => when(r.expiresAt) },
            ]}
          />
          <RuledTable
            caption="New sign-in accounts with no access row"
            rows={s.people.authWithoutAccess}
            rowKey={(r, i) => `${r.email ?? "none"}-${i}`}
            empty="Every sign-in account of the last 30 days has an access row."
            columns={[
              { key: "email", header: "Google account", mono: true, render: (r) => r.email ?? "—" },
              { key: "created", header: "Created", render: (r) => (r.createdAt ? when(r.createdAt) : "—") },
              { key: "last", header: "Last sign-in", render: (r) => (r.lastSignInAt ? when(r.lastSignInAt) : "—") },
            ]}
          />
        </Panel>
      )}

      {s && (
        <Panel flush title="Recent runs" eyebrow="The last 5 runs of each live term">
          <RuledTable
            caption="Recent runs"
            rows={s.runs.flatMap((t) => t.runs.map((r) => ({ ...r, termName: t.termName, termId: t.termId })))}
            rowKey={(r) => `${r.termId}-${r.id}`}
            empty="No runs yet."
            columns={[
              { key: "term", header: "Term", render: (r) => r.termName },
              { key: "run", header: "Run", num: true, render: (r) => `#${r.number}` },
              { key: "status", header: "Status", render: (r) => r.status },
              { key: "when", header: "Built", render: (r) => `${when(r.createdAt)} · ${r.createdBy}` },
              { key: "time", header: "Build time", render: (r) => runTimeWords(r) },
            ]}
          />
        </Panel>
      )}

      {s && (
        <Panel flush title="Today" eyebrow="Exports made (among the newest 80 entries), per person">
          <RuledTable
            caption="Exports today"
            rows={s.activityToday}
            rowKey={(r) => r.email}
            empty="No exports today."
            columns={[
              { key: "email", header: "Who", mono: true, render: (r) => r.email },
              { key: "exports", header: "Exports", num: true, render: (r) => r.exports },
            ]}
          />
        </Panel>
      )}

      <Panel
        flush
        title="Activity record"
        eyebrow="Newest first · no student data (ids, types and a few plain fields only) · each view is itself recorded · entries may be up to a minute old"
        actions={
          <Field label="Type">
            <select value={types} onChange={(e) => setTypes(e.target.value)} aria-label="Activity type">
              {EVENT_FILTERS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </Field>
        }
      >
        <RuledTable
          caption="Activity record entries"
          rows={data.events?.events ?? []}
          rowKey={(r) => String(r.seq)}
          maxHeight={480}
          empty={data.events ? "No entries of this type among the newest entries." : "Loading…"}
          columns={[
            { key: "seq", header: "#", num: true, render: (r) => r.seq },
            { key: "at", header: "When", mono: true, render: (r) => when(r.at) },
            { key: "type", header: "What", render: (r) => monitorEventWords(r.type) },
            { key: "who", header: "Who", render: (r) => actorWords(r.actor) },
            { key: "ip", header: "IP", mono: true, render: (r) => r.ip ?? "—" },
            { key: "target", header: "About", render: (r) => targetWords(r.target) },
            { key: "details", header: "Details", render: (r) => detailWords(r.details) },
          ]}
        />
        {data.events?.truncated && <p className="tiny muted">Older entries are in the record; the export script reads all of them.</p>}
      </Panel>

      <Panel flush title="Error log" eyebrow="Newest first · scrubbed when written (no addresses, ids or typed text)">
        <RuledTable
          caption="Error log"
          rows={data.errors ?? []}
          rowKey={(r) => r.id}
          maxHeight={420}
          empty={data.errors ? "No errors recorded." : "Loading…"}
          columns={[
            { key: "last", header: "Last", mono: true, render: (r) => (r.lastAt ? when(r.lastAt) : "—") },
            { key: "kind", header: "Where", render: (r) => r.kind },
            { key: "route", header: "Route", mono: true, render: (r) => `${r.route || "—"}${r.status ? ` · ${r.status}` : ""}` },
            { key: "what", header: "Error", render: (r) => `${r.name}${r.message ? `: ${r.message}` : ""}` },
            { key: "count", header: "Count", num: true, render: (r) => r.count },
            { key: "roles", header: "Met by", render: (r) => r.roles.join(", ") || "—" },
          ]}
        />
      </Panel>

      {[data.gcp, data.vercel].map(
        (p) =>
          p && (
            <Panel key={p.part} flush title={p.part === "gcp" ? "Firebase and Google Cloud" : "Vercel"} eyebrow={p.configured ? "Read only, through the credentials the App owner added" : "Off"}>
              <p className="small" style={{ padding: "8px 16px" }}>
                {platformLine(p)}
              </p>
              {p.metrics.length > 0 && (
                <RuledTable
                  caption={`${p.part} figures`}
                  rows={p.metrics}
                  rowKey={(m) => m.key}
                  columns={[
                    { key: "label", header: "Figure", render: (m) => m.label },
                    { key: "value", header: "Value", num: true, render: (m) => metricValue(m) },
                  ]}
                />
              )}
              {Object.entries(p.lists ?? {}).map(([name, rows]) =>
                rows.length ? (
                  <RuledTable
                    key={name}
                    caption={name}
                    rows={rows}
                    rowKey={(_, i) => `${name}-${i}`}
                    columns={Object.keys(rows[0]).map((k) => ({ key: k, header: k, render: (r: Record<string, string | number | boolean | null>) => String(r[k] ?? "—") }))}
                  />
                ) : null,
              )}
            </Panel>
          ),
      )}
    </div>
  );
}
