"use client";
// Upload's "Preferences" panel (2026-11-20, the build plan 4): how many students' preferences the Master sheet's
// preferences tabs gave, which rows are not used and why (an exemption or a placement always stands), and a tab whose
// columns could not be read. The notes come from this page's own Convert answer and are never stored; after a reload
// the panel shows the count on file and asks to convert again. Whether the build uses them is the Build page's policy
// (2. Policies), off until Erin confirms the rule.
import { FOLD_AFTER } from "@/lib/sheet-questions";
import {
  ifMovedLine,
  noteWhy,
  storedHeadline,
  tabNotRead,
  UPLOAD_OFF_LINE,
  UPLOAD_RELOAD_LINE,
  uploadHeadline,
  type PreferenceNote,
} from "@/lib/preferences";
import s from "./ChoicesPanel.module.css";
import { RuledTable, type Column } from "./RuledTable";
import { Panel } from "./ui";

export interface PreferencesView {
  notes: PreferenceNote[];
  tabs: string[];
  notRead: { sheet: string; why: string }[];
}

export function PreferencesPanel({
  view,
  stored,
  on,
}: {
  /** this page's Convert answer; null after a reload */
  view: PreferencesView | null;
  /** the preferences on file in the term's dataset (shown when there is no Convert answer on this page) */
  stored: number;
  /** the term's setting (Build page, 2. Policies) */
  on: boolean;
}) {
  const fresh = !!view && (view.notes.length > 0 || view.tabs.length > 0 || view.notRead.length > 0);
  if (!fresh && stored === 0) return null;
  const notes = view?.notes ?? [];
  // review (2026-11-21): a row kept for a student moved off an exempt course ("if_moved") can be used too, on that answer
  const usable = (n: PreferenceNote) => n.why === "used" || n.why === "if_moved";
  const used = notes.filter(usable).length;
  const ifMoved = notes.filter((n) => n.why === "if_moved").length;
  const unused = notes.filter((n) => !usable(n));
  const columns: Column<PreferenceNote>[] = [
    { key: "andrewId", header: "Student", mono: true },
    { key: "where", header: "Tab and row", render: (n) => `${n.sheet} row ${n.row}` },
    { key: "value", header: "Prefers", mono: true, render: (n) => n.value || "Not read" },
    { key: "why", header: "Why not used", render: (n) => noteWhy(n) },
  ];
  const table = (rows: PreferenceNote[]) => (
    <RuledTable columns={columns} rows={rows} rowKey={(n, i) => `${n.sheet}|${n.row}|${i}`} caption="Preferences not used" tight />
  );
  return (
    <Panel title="Preferences" eyebrow="Students' preferred courses">
      <div className="stack-sm">
        {fresh ? (
          <p className="small">{view!.tabs.length ? uploadHeadline(notes.length, used, view!.tabs) : "Preferences: none read."}</p>
        ) : (
          <p className="small">
            {storedHeadline(stored)} {UPLOAD_RELOAD_LINE}
          </p>
        )}
        {fresh && ifMoved > 0 && <p className="small muted">{ifMovedLine(ifMoved)}</p>}
        {!on && <p className="small muted">{UPLOAD_OFF_LINE}</p>}
        {(view?.notRead ?? []).map((t) => (
          <p key={t.sheet} className="small" role="status">
            {tabNotRead(t.sheet)}
          </p>
        ))}
        {unused.length > 0 && (
          <section className={s.group} aria-label="Preferences not used">
            {unused.length <= FOLD_AFTER ? (
              table(unused)
            ) : (
              <details>
                <summary className="small">
                  {unused.length} not used. Show each row.
                </summary>
                {table(unused)}
              </details>
            )}
          </section>
        )}
      </div>
    </Panel>
  );
}
