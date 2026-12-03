"use client";
// Settings › System (round 6 §4.1, §3.5, §3.7, App owner only): each one-time server setting by NAME as "set / missing /
// still set but ignored" (never a value), what a missing one stops, today's activity-record count and daily limits, the
// estimated size (warning at 600 MB), the last "daily database limit" error this server saw, the bootstrap reminder,
// and the integrity line with [Check now]. Problems come back as plain sentences, never an entry's contents (D4).
// Exact Firestore usage stays in the Firebase console (said on the page). Round 10 (O2): the optional settings (off until
// set), the platform operator's pins (disclosed: owner decision 7), Ask today and the error log; the platform operator
// sees this panel too (it has the owner powers, never the owner's own). 2026-11-09: Ask's engine, here and never in the
// chat: which engine answered and why, today's counts, the key in use and each server key by its shape, named by its
// variable as the server's answer gives it (system-text.ts; 2026-11-14: the shared Groq key, then Anthropic's).
import { useCallback, useEffect, useState } from "react";
import { Button, Notice, Panel } from "@/components/ui";
import * as api from "@/lib/api";
import { errorText } from "@/lib/files";
import {
  BOOTSTRAP_REMINDER,
  chainLines,
  envMissingReasons,
  envWords,
  fullWalkLine,
  INTEGRITY_ALERT_EVENT,
  integrityLine,
  quotaLine,
  verifySentence,
  verifyTone,
} from "@/lib/owner-text";
import { askHealthLines, askTodayLines, errorLogLines, operatorLines, optionalEnvWords } from "@/lib/system-text";
import type { SystemStatus, VerifyAnswer } from "@/lib/types";
import s from "./page.module.css";

/** Round 8 (G04/G05): the busy-database retries this server served (firebaseAdmin.contentionRetryStats), once
 *  /api/owner/system sends them as `contentionRetries`; until then the line is left out. Counts only. */
interface ContentionRetries {
  retries: number;
  rescued: number;
  exhausted: number;
}
export function contentionLine(data: SystemStatus): string | null {
  const c = (data as SystemStatus & { contentionRetries?: ContentionRetries }).contentionRetries;
  if (!c) return null;
  if (!c.retries) return "No change had to be retried for a busy database since this server started.";
  return `Changes retried for a busy database since this server started: ${c.retries} ${c.retries === 1 ? "retry" : "retries"}; ${c.rescued} then went through, ${c.exhausted} ${c.exhausted === 1 ? "was" : "were"} still refused after the last retry.`;
}

export function SystemPanel() {
  const [data, setData] = useState<SystemStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<VerifyAnswer | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  const [reloads, setReloads] = useState(0);
  const load = useCallback(async () => setReloads((n) => n + 1), []);
  useEffect(() => {
    let live = true;
    api.getSystemStatus().then(
      (r) => {
        if (!live) return;
        setData(r);
        setError(null);
      },
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [reloads]);

  const checkNow = async () => {
    setChecking(true);
    setCheckError(null);
    try {
      const r = await api.verifyAudit();
      setResult(r);
      // security T1.9: the banner on every page takes the alert as this check left it (opened, still open or cleared)
      window.dispatchEvent(new CustomEvent(INTEGRITY_ALERT_EVENT, { detail: r.alert }));
      await load(); // the checkpoint moved (the resting line follows)
    } catch (e) {
      setCheckError(errorText(e));
    } finally {
      setChecking(false);
    }
  };

  const lines = data ? chainLines(data.chain) : null;
  const reasons = data ? envMissingReasons(data.env) : [];
  return (
    <Panel title="System" eyebrow="App owner, co-owners and the platform operator · server settings and the activity record">
      <div className="stack-sm">
        {error && <Notice tone="bad">{error}</Notice>}
        {!data && !error && (
          <p className="small muted" role="status">
            Loading…
          </p>
        )}
        {data && (
          <>
            {data.bootstrapEnvStillSet && <Notice tone="warn">{BOOTSTRAP_REMINDER}</Notice>}
            {reasons.map((r) => (
              <Notice key={r} tone="bad">
                {r}
              </Notice>
            ))}
            <div className="stack-sm">
              <p className="small strong">Audit integrity</p>
              <p className="small">{integrityLine(data.chain)}</p>
              <p className="small">{fullWalkLine(data.chain)}</p>
              <div className="cluster">
                <Button size="sm" disabled={checking} onClick={() => void checkNow()}>
                  {checking ? "Checking…" : "Check now"}
                </Button>
                <span className="tiny muted">Checks up to 2,000 entries per press; nothing in the record is changed.</span>
              </div>
              <div aria-live="polite" className="stack-sm">
                {checkError && <Notice tone="bad">{checkError}</Notice>}
                {result && (
                  <Notice tone={verifyTone(result)} title={verifySentence(result)}>
                    {result.problems.length > 0 && (
                      <ul className={s.problems}>
                        {result.problems.map((p) => (
                          <li key={`${p.kind}-${p.seq}`}>{p.text}</li>
                        ))}
                      </ul>
                    )}
                  </Notice>
                )}
              </div>
            </div>
            {lines && (
              <div className="stack-sm">
                <p className="small strong">Activity record</p>
                <p className="small">{lines.today}</p>
                <Notice tone={lines.capTone === "ok" ? "info" : lines.capTone}>{lines.caps}</Notice>
                <Notice tone={lines.sizeTone === "ok" ? "info" : lines.sizeTone}>{lines.size}</Notice>
              </div>
            )}
            <p className="small">{quotaLine(data.lastQuotaOutageAt)} Exact database usage is in the Firebase console.</p>
            {contentionLine(data) && <p className="small">{contentionLine(data)}</p>}
            {data.askHealth !== undefined && (
              <div className="stack-sm">
                <p className="small strong">Ask&apos;s engine</p>
                {askHealthLines(data.askHealth).map((l) =>
                  l.tone === "bad" || l.tone === "warn" ? (
                    <Notice key={l.text} tone={l.tone}>
                      {l.text}
                    </Notice>
                  ) : (
                    <p key={l.text} className="small">
                      {l.text}
                    </p>
                  ),
                )}
              </div>
            )}
            {/* round 10 (O2): Ask's spending today and this server's model calls; the error log */}
            {[...askTodayLines(data.ask), ...errorLogLines(data.errorLog)].map((line) => (
              <p key={line} className="small">
                {line}
              </p>
            ))}
            {data.operator && (
              <div className="stack-sm">
                <p className="small strong">Platform operator</p>
                {operatorLines(data.operator).map((l) =>
                  l.tone === "warn" ? (
                    <Notice key={l.text} tone="warn">
                      {l.text}
                    </Notice>
                  ) : (
                    <p key={l.text} className="small">
                      {l.text}
                    </p>
                  ),
                )}
              </div>
            )}
            <div className="stack-sm">
              <p className="small strong">Server settings (names only; values are never shown)</p>
              <dl className={s.envTable}>
                {Object.entries(data.env).map(([name, state]) => {
                  const w = envWords(name, state);
                  return (
                    <div key={name} style={{ display: "contents" }}>
                      <dt>{name}</dt>
                      <dd className={w.tone === "bad" ? "tone-bad" : w.tone === "warn" ? "tone-warn" : undefined}>{w.words}</dd>
                    </div>
                  );
                })}
              </dl>
              {data.optional && (
                <>
                  <p className="small strong">Optional server settings (each feature is off until its setting is set)</p>
                  <dl className={s.envTable}>
                    {Object.entries(data.optional).map(([name, state]) => {
                      const w = optionalEnvWords(name, state);
                      return (
                        <div key={name} style={{ display: "contents" }}>
                          <dt>{name}</dt>
                          <dd className={w.tone === "warn" ? "tone-warn" : undefined}>{w.words}</dd>
                        </div>
                      );
                    })}
                  </dl>
                </>
              )}
              {data.retiredStillSet.length > 0 && (
                <Notice tone="warn">
                  Still set on the server but no longer used (remove them at handoff): {data.retiredStillSet.join(", ")}.
                </Notice>
              )}
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}
