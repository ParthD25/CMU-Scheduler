"use client";
// 2026-11-20 (the owner, either-or defaults and exemptions): Upload's "Exemptions read" panel - how each exemption in
// the checked files was read and how the build applies it (exempt-reading.ts). A single-course requirement is exempt =
// no course; a member of a multi-course either-or cell follows the saved answer for that cell ("All of them": none of
// the courses; "Just the named course": moved to one of the others), or says "not answered yet" when the build still
// has to ask (also when the Curriculum map changed the cell's courses since it was answered). Reads the checked dataset and
// the term's saved answers per program and cell (exempt-rule.ts); quiet when there are no exemptions.
import { useEffect, useState } from "react";
import { getTerm } from "@/lib/api";
import { exemptReadCount, exemptReadHeadline, exemptReadLine, exemptReadingRows, exemptReadRowKey, type ExemptReadDataset } from "@/lib/exempt-reading";
import { exemptionRulesForDataset } from "@/lib/exempt-rule";
import { FOLD_AFTER } from "@/lib/sheet-questions";
import type { ApprovedExemptionRules } from "@/lib/types";
import { Panel } from "./ui";

export function ExemptReadingPanel({
  dataset,
  rules,
  termId,
  usePreferences = false,
}: {
  dataset: ExemptReadDataset | null;
  rules: Record<string, string>;
  termId: string;
  /** the term's "Use students' preferred courses" setting: a preference is promised only while it is on */
  usePreferences?: boolean;
}) {
  const [workspace, setWorkspace] = useState<{ termId: string; rules?: ApprovedExemptionRules; answers?: Record<string, string>; unavailable?: boolean }>();
  const scope = dataset ? termId : null;
  useEffect(() => {
    if (!scope) return;
    let live = true;
    getTerm(scope).then(
      ({ term }) => { if (live) setWorkspace({ termId: scope, rules: term.approvedExemptionRules, answers: term.exemptRules }); },
      () => { if (live) setWorkspace({ termId: scope, unavailable: true }); },
    );
    return () => { live = false; };
  }, [scope]);
  if (!dataset) return null;
  const current = workspace?.termId === termId ? workspace : undefined;
  const rows = exemptReadingRows(dataset, exemptionRulesForDataset(dataset, current?.answers ?? rules, current?.rules).rules);
  if (!rows.length) return null;
  const list = (
    <ul className="small stack-sm" aria-label="How each exemption was read">
      {rows.map((r) => (
        <li key={exemptReadRowKey(r)}>
          <strong>{r.program}</strong> · {exemptReadLine(r, usePreferences)}
        </li>
      ))}
    </ul>
  );
  return (
    <Panel title="Exemptions read" eyebrow="How each exemption is applied">
      <div className="stack-sm">
        {!current && <p className="small muted" role="status">Checking your saved answers…</p>}
        {current?.unavailable && <p className="small muted">Your saved answers could not be checked.</p>}
        <p className="small">{exemptReadHeadline(rows, exemptReadCount(dataset))}</p>
        {rows.length <= FOLD_AFTER ? (
          list
        ) : (
          <details>
            <summary className="small">{rows.length} groups. Show each.</summary>
            {list}
          </details>
        )}
      </div>
    </Panel>
  );
}
