"use client";
// One problem table (the owner's direction, 2026-10-29): the groups of one kind, one row per pattern with its student
// count (expandable to the students), the pattern's cells, and two actions, "Override, that's OK" (acknowledge the
// pattern for this run) and "Let me fix" (open Review on the first student). ProblemsDialog shows the same table in a
// native <dialog> (the Dashboard's figures and checklist rows open it).
// 2026-11-19 (build plan 8.2): a room past its seats is a warning the office can accept. Its row keeps its fix, "Move N
// students to another section with space" (Review, pre-filled), or why there is nothing to move and a link to Rooms,
// and gains "Override, that's OK" on the room's own id. An accepted room says who accepted it and "still over": it
// stays in the count and is never greyed out. "Override all" never covers a room: each room is accepted by itself.
import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { overMaxCountWords } from "@/lib/over-max";
import { COLUMNS, KIND_TITLE, type ProblemGroup, type ProblemId, type ProblemKind } from "@/lib/problems";
import { roomFixWords } from "@/lib/room-fix";
import { formatStudent } from "@/lib/student-lookup";
import { when } from "@/lib/time-text";
import s from "./ProblemTable.module.css";
import { RuledTable, type Column } from "./RuledTable";
import { Button } from "./ui";

const local = (email: string) => email.split("@")[0];
const size = (g: ProblemGroup) => g.count ?? g.rows.length;
/** The cells that are a sentence, not a key: shown small. */
const SMALL = new Set(["What overlaps", "Why", "Suggested fix", "Warning"]);

export interface ProblemTableProps {
  /** the kind the table shows (its caption and headers, also when there are no groups) */
  kind: ProblemKind;
  /** the groups of one kind */
  groups: ProblemGroup[];
  onAcknowledge?: (id: ProblemId) => void | Promise<void>;
  /** the page navigates (router.push(group.fixHref)) or saves, then navigates (Upload) */
  onFix: (group: ProblemGroup) => void;
  /** no buttons (viewer, closed term, no run yet) */
  readOnly?: boolean;
  empty?: ReactNode;
}

export function ProblemTable({ kind, groups, onAcknowledge, onFix, readOnly, empty = "Nothing here." }: ProblemTableProps) {
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const open = groups.filter((g) => !g.acknowledged);
  const openCount = open.reduce((n, g) => n + size(g), 0);
  // an accepted room is counted as accepted and stays in `open` too (it is still over)
  const accepted = groups.length - open.length + open.filter((g) => g.roomAccepted).length;
  const canAck = !readOnly && !!onAcknowledge;
  // the rows "Override all" may accept: never a room (each room is accepted on its own row)
  const acceptable = open.filter((g) => !g.room);
  // unplaced groups are keyed by course and reason, so one student with two unplaced courses is two rows
  const unit = kind === "warning" ? "warning" : kind === "unplaced" ? "request" : "student";

  const acknowledge = async (ids: ProblemId[]) => {
    if (!onAcknowledge) return;
    setBusy((b) => new Set([...b, ...ids]));
    try {
      await Promise.all(ids.map((id) => onAcknowledge(id)));
    } finally {
      setBusy((b) => {
        const next = new Set(b);
        for (const id of ids) next.delete(id);
        return next;
      });
    }
  };

  const columns: Column<ProblemGroup>[] = [
    {
      key: "students",
      header: kind === "warning" ? "Count" : "Students",
      num: true,
      render: (g) =>
        g.rows.length ? (
          <details>
            <summary aria-label={`${size(g)} students: ${g.title}`}>{size(g)}</summary>
            <ul className={s.students}>
              {g.rows.map((r, i) => (
                <li key={`${r.andrewId}/${i}`}>
                  <Link href={r.fixHref}>{formatStudent(r.andrewId, r.name)}</Link> · {r.program}
                  {r.note ? <span className="small muted"> · {r.note}</span> : null}
                </li>
              ))}
            </ul>
          </details>
        ) : (
          size(g)
        ),
    },
    ...COLUMNS[kind].map(
      (header, i): Column<ProblemGroup> => ({
        key: header,
        header,
        mono: i === 0 && kind !== "unplaced" && kind !== "warning",
        render: (g) => (SMALL.has(header) ? <span className="small">{g.columns[i]}</span> : g.columns[i]),
      }),
    ),
  ];
  // an accepted row says who and when even to a viewer or on a closed term (grey is never the only sign)
  if (kind !== "warning" && (!readOnly || accepted > 0))
    columns.push({
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      render: (g) =>
        g.acknowledged ? (
          <span className="tiny muted" title={g.acknowledged.by}>
            Accepted by {local(g.acknowledged.by)}, {when(g.acknowledged.at)}
          </span>
        ) : g.room ? (
          <span className={s.actions}>
            {g.roomAccepted ? (
              <span className="tiny muted" title={g.roomAccepted.by}>
                Accepted by {local(g.roomAccepted.by)}, {when(g.roomAccepted.at)}, still over
              </span>
            ) : canAck ? (
              <Button size="sm" variant="ghost" disabled={busy.has(g.id)} aria-label={`Override, that's OK: ${g.title}`} onClick={() => void acknowledge([g.id])}>
                Override, that&apos;s OK
              </Button>
            ) : null}
            <RoomFixCell group={g} readOnly={readOnly} onFix={onFix} />
          </span>
        ) : readOnly ? null : (
          <span className={s.actions}>
            {canAck && (
              <Button size="sm" variant="ghost" disabled={busy.has(g.id)} aria-label={`Override, that's OK: ${g.title}`} onClick={() => void acknowledge([g.id])}>
                Override, that&apos;s OK
              </Button>
            )}
            <Button size="sm" variant="primary" aria-label={`Let me fix: ${g.title}`} onClick={() => onFix(g)}>
              Let me fix
            </Button>
          </span>
        ),
    });

  return (
    <div className={s.table}>
      {groups.length > 0 && (
        <p className={`small ${s.summary}`}>
          <span>
            {kind === "over_max"
              ? overMaxCountWords(open.length) // a row is a section past its own max or a room past its seats (Builder's decision 4)
              : `${openCount} ${openCount === 1 ? unit : `${unit}s`} in ${open.length} ${open.length === 1 ? "pattern" : "patterns"}`}
            {accepted ? ` · ${accepted} accepted` : ""}
          </span>
          {canAck && acceptable.length > 1 && (
            <Button size="sm" aria-label={`Override all ${acceptable.length} patterns, that's OK`} disabled={busy.size > 0} onClick={() => void acknowledge(acceptable.map((g) => g.id))}>
              Override all {acceptable.length}
            </Button>
          )}
        </p>
      )}
      <RuledTable
        caption={KIND_TITLE[kind]}
        rows={groups}
        rowKey={(g) => g.id}
        columns={columns}
        empty={empty}
        rowClassName={(g) => (g.acknowledged ? s.done : undefined)}
      />
    </div>
  );
}

/** A room row's action (PR 4a.1): the moves when there are some ("Let me fix" opens them on Review, pre-filled), else
 *  why not and a link to the Rooms page. Read only: the words alone. */
function RoomFixCell({ group: g, readOnly, onFix }: { group: ProblemGroup; readOnly?: boolean; onFix: (g: ProblemGroup) => void }) {
  const fix = g.roomFix;
  if (!fix) return null;
  const words = roomFixWords(fix);
  if (fix.kind === "move" && !readOnly) {
    return (
      <span className={s.actions}>
        <Button size="sm" variant="primary" aria-label={`${words}: ${g.title}`} onClick={() => onFix(g)}>
          {words}
        </Button>
      </span>
    );
  }
  return (
    <span className="small">
      {words}
      {fix.kind !== "move" && !readOnly ? (
        <>
          {" "}
          <Link href="/rooms">Open Rooms</Link>
        </>
      ) : null}
    </span>
  );
}

/** The table in a native <dialog> (as ConfirmDialog: showModal on open, Esc closes). `footer` adds buttons next to the
 *  close button (`closeLabel`, "Close" unless the dialog is a question); `lead` is a line above the table. */
export function ProblemsDialog({
  open,
  kind,
  groups,
  onClose,
  footer,
  closeLabel = "Close",
  lead,
  ...table
}: ProblemTableProps & { open: boolean; onClose: () => void; footer?: ReactNode; closeLabel?: string; lead?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className={s.dialog} onClose={onClose} aria-labelledby={titleId}>
      {open && (
        <div className="stack-sm">
          <h2 id={titleId} className={s.title}>
            {KIND_TITLE[kind]}
          </h2>
          {lead ? <p className="small">{lead}</p> : null}
          <ProblemTable kind={kind} groups={groups} {...table} />
          <div className={s.footer}>
            <Button type="button" onClick={onClose}>
              {closeLabel}
            </Button>
            {footer}
          </div>
        </div>
      )}
    </dialog>
  );
}
