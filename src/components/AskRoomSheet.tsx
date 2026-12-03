"use client";
// A Room capacity workbook attached in Ask (2026-10-30, the owner: "upload the new room capacity doc and ask the agent
// to update the numbers"): no model is involved. The engine reads the sheet (room_sheet: the same size, type and
// workbook checks as Upload), the preview compares it with the rooms in effect for this term (rooms.ts roomSheetPlan,
// the Rooms page's own rule for section limits), and nothing changes until the person presses Apply: one save for the
// rooms ticked (admins with edit access, audited, "via Ask"), and one Undo that puts the rooms back unless someone
// changed them since (they are named).
// 2026-11-05: a typed room edit ("set HBH 1002 to 40 seats", "add room HBH 2008 with 35 seats", "remove room HBH 2008";
// ask-rooms.ts) comes back from the server as the same kind of card (RoomChangesCard, shared with the sheet): the
// row, Apply through the Rooms page's own route (PATCH …/rooms, via "ask"), and Undo. The words after Apply name the
// room, the seats before and after, and say the next Build uses it.
import { useEffect, useState, type ReactNode } from "react";
import * as api from "@/lib/api";
import { savedLine, undoneLine, type RoomChangeRow, type RoomPlan } from "@/lib/ask-rooms";
import { errorText, readBase64 } from "@/lib/files";
import { ROOM_CAPS_BATCH_MAX } from "@/lib/request-schemas";
import { normalizeRoom, ROOM_CAPS_MEANING, roomSheetPlan, type RoomSheetPlan } from "@/lib/rooms";
import type { RoomCap } from "@/lib/types";
import { Button, Notice } from "./ui";

export interface RoomSheetOutcome {
  applied?: { room: string; before: number | null; after: number | null }[];
  skipped?: { room: string; now: number | null }[];
  undone?: boolean;
}

/** The sheet as it reaches the engine (base64), read once per attached file. */
export async function roomSheetFile(file: File): Promise<{ name: string; data: string }> {
  return { name: file.name, data: await readBase64(file) };
}

/** One row's words: "HBH 1006: 38 → 40 seats · 95-703 A limit 38 → 40". */
function rowWords(r: RoomChangeRow): string {
  const seats = (n: number | null) => (n === null ? "no seats known" : `${n} seats`);
  const limits = r.sections
    .filter((x) => x.limitBefore !== x.limitAfter)
    .map((x) => ` · ${x.key} limit ${x.limitBefore} → ${x.limitAfter}${x.limitAfter > 0 && x.enrolled > x.limitAfter ? ` (${x.enrolled} enrolled)` : ""}`)
    .join("");
  return `: ${seats(r.before)} → ${r.after === null ? (r.onFile ? "taken off the rooms on file" : "removed from the list") : seats(r.after)}${r.isNew ? " (a room this term doesn't have yet)" : ""}${limits}`;
}

/**
 * The rows a room change saves, with Apply and Undo (shared by the sheet card and a typed room edit). Apply sends the
 * ticked rows to PATCH …/rooms as one batch (via "ask", each with the saved seats it saw, so a room someone changed
 * since is skipped and named); Undo sends the saved values back the same way. `lead` is the sentence above the rows
 * (the sheet's; a typed edit's is the answer the server already said), `extras` anything under them, `confirmApply` a
 * question asked before a save (a removal, seats below a section's count): nothing is saved when it is refused.
 */
export function RoomChangesCard({
  termId,
  rows,
  lead,
  extras,
  canApply,
  outcome,
  onOutcome,
  confirmApply,
  tickable = true,
}: {
  termId: string;
  rows: RoomChangeRow[];
  lead?: ReactNode;
  extras?: ReactNode;
  canApply: boolean;
  outcome: RoomSheetOutcome;
  onOutcome: (o: RoomSheetOutcome) => void;
  confirmApply?: (rows: RoomChangeRow[]) => Promise<boolean>;
  /** The sheet's rows are unticked one by one; a typed edit has one row and no boxes. */
  tickable?: boolean;
}) {
  /** An Apply or Undo that failed: said under the buttons; the preview and the Undo stay. */
  const [actionError, setActionError] = useState<string | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const on = rows.filter((r) => !off.has(r.key));

  /** Saved ROOM_CAPS_BATCH_MAX rooms at a time (the route's limit; each batch its own transaction), answers merged. */
  async function save(list: { room: string; seats: number | null; expect: number | null }[]) {
    const changed: NonNullable<RoomSheetOutcome["applied"]> = [];
    const skipped: NonNullable<RoomSheetOutcome["skipped"]> = [];
    for (let i = 0; i < list.length; i += ROOM_CAPS_BATCH_MAX) {
      const res = await api.setRoomCaps(termId, list.slice(i, i + ROOM_CAPS_BATCH_MAX), "ask");
      changed.push(...res.changed);
      skipped.push(...res.skipped);
    }
    return { changed, skipped };
  }
  /** A typed removal of a room on file (one row, `onFile`): the Rooms page's own Remove (api.removeRoom: off the
   *  workspace's rooms on file, its saved capacity with it; the same admin gate, chain entry and audit row), not a
   *  capacity save; nothing puts a room back on file, so no Undo (PR #131 review, Codex). */
  const offFile = rows.length === 1 && !!rows[0].onFile;
  async function apply() {
    if (confirmApply && !(await confirmApply(on))) return;
    setBusy(true);
    setActionError(null);
    try {
      if (offFile) {
        await api.removeRoom(termId, rows[0].room);
        onOutcome({ applied: [{ room: rows[0].room, before: rows[0].before, after: null }], skipped: [] });
        return;
      }
      const res = await save(on.map((r) => ({ room: r.room, seats: r.action, expect: r.expect })));
      onOutcome({ applied: res.changed, skipped: res.skipped });
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function undo() {
    if (!outcome.applied?.length) return;
    setBusy(true);
    setActionError(null);
    try {
      const res = await save(outcome.applied.map((c) => ({ room: c.room, seats: c.before, expect: c.after })));
      onOutcome({ ...outcome, undone: true, skipped: res.skipped });
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  /** What a settled card says: one row names the room, its seats before and after, and that the next Build uses it
   *  (ask-rooms.ts savedLine / undoneLine); many rows are counted. Rooms skipped because someone changed them since
   *  the preview are named with the seats they have now. */
  const settledWords = (): string => {
    const applied = outcome.applied ?? [];
    const one = rows.length === 1 && applied.length === 1 ? rows[0] : null;
    if (outcome.undone) return one ? undoneLine(one) : "Undone: the rooms are back as they were.";
    if (one) return savedLine(one);
    return applied.length ? `Saved ${applied.length} room${applied.length === 1 ? "" : "s"}. The next Build uses them.` : "Nothing saved.";
  };
  const skippedWords = outcome.skipped?.length ? ` Left as they are (changed since): ${outcome.skipped.map((s) => `${s.room}${s.now === null ? " (no saved capacity now)" : ` (${s.now} seats now)`}`).join(", ")}.` : "";

  return (
    <div className="stack">
      {lead}
      {rows.length > 0 && (
        <ul className="small">
          {rows.map((r) => (
            <li key={r.key} className={r.red ? "bad" : undefined}>
              <label className="cluster">
                {tickable && canApply && !outcome.applied && (
                  <input
                    type="checkbox"
                    checked={!off.has(r.key)}
                    onChange={() =>
                      setOff((o) => {
                        const n = new Set(o);
                        if (n.has(r.key)) n.delete(r.key);
                        else n.add(r.key);
                        return n;
                      })
                    }
                  />
                )}
                <span>
                  <span className="mono">{r.room}</span>
                  {rowWords(r)}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {extras}
      <p className="tiny muted">{ROOM_CAPS_MEANING}</p>
      {actionError && <Notice tone="bad">{actionError}</Notice>}
      {outcome.applied ? (
        <div className="stack">
          <p className="small">
            {settledWords()}
            {skippedWords}
          </p>
          {!outcome.undone && canApply && outcome.applied.length > 0 && !offFile && (
            <Button type="button" disabled={busy} onClick={() => void undo()}>
              Undo
            </Button>
          )}
        </div>
      ) : canApply ? (
        rows.length > 0 && (
          <Button type="button" variant="primary" disabled={busy || !on.length} onClick={() => void apply()}>
            {rows.length === 1 ? (rows[0].after === null ? "Remove the room" : "Apply") : `Apply ${on.length} room${on.length === 1 ? "" : "s"}`}
          </Button>
        )
      ) : (
        <p className="tiny muted">Room capacities are changed by admins.</p>
      )}
    </div>
  );
}

/** A typed room edit's card (2026-11-05): the server's plan as RoomChangesCard rows. The answer above the card already
 *  says the room, the seats before and after, and the limits that move; the card shows the row and the buttons. */
export function RoomPlanCard({
  termId,
  plan,
  canApply,
  outcome,
  onOutcome,
  confirmApply,
}: {
  termId: string;
  plan: RoomPlan;
  canApply: boolean;
  outcome: RoomSheetOutcome;
  onOutcome: (o: RoomSheetOutcome) => void;
  confirmApply?: (rows: RoomChangeRow[]) => Promise<boolean>;
}) {
  return <RoomChangesCard termId={termId} rows={plan.rows} canApply={canApply && plan.canApply} outcome={outcome} onOutcome={onOutcome} confirmApply={confirmApply} tickable={false} />;
}

export function RoomSheetCard({
  termId,
  datasetId,
  sheet,
  canApply,
  outcome,
  onOutcome,
}: {
  termId: string;
  datasetId: string | null;
  sheet: { name: string; data: string };
  canApply: boolean;
  outcome: RoomSheetOutcome;
  onOutcome: (o: RoomSheetOutcome) => void;
}) {
  const [plan, setPlan] = useState<RoomSheetPlan | null>(null);
  const [caps, setCaps] = useState<RoomCap[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const read = await api.roomSheet(sheet);
        if (read.errors.length) throw new Error(read.errors.join(" "));
        const [r, d] = await Promise.all([api.getRoomCaps(termId), datasetId ? api.getDataset(termId, datasetId) : Promise.resolve(null)]);
        if (!live) return;
        setCaps(r.roomCaps);
        setNotes(read.warnings);
        setPlan(roomSheetPlan(d?.dataset ?? null, r.roomCaps, read.rooms, { maxes: r.sectionMax, rooms: r.sectionRoom, termSheet: r.termSheet }));
      } catch (e) {
        if (live) setError(`${errorText(e)} Ask reads a Room capacity workbook here; other files go on Upload.`);
      }
    })();
    return () => {
      live = false;
    };
    // the file only: an Apply or Undo gives the turn a new object, which must not read the sheet again (review 2026-10-30)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [termId, datasetId, sheet.name, sheet.data]);

  if (error) return <Notice tone="bad">{error}</Notice>;
  if (!plan) return <p className="small muted" role="status">Reading {sheet.name}…</p>;
  // by the room's normalized key, as the server matches it ("HBH-1006" saved, "HBH 1006" on the sheet; review 2026-10-30)
  const savedOf = (key: string) => caps.find((c) => (c.key || normalizeRoom(c.room)) === key)?.seats ?? null;
  const rows: RoomChangeRow[] = plan.rows.map((r) => ({ ...r, expect: savedOf(r.key) }));

  return (
    <RoomChangesCard
      termId={termId}
      rows={rows}
      canApply={canApply}
      outcome={outcome}
      onOutcome={onOutcome}
      lead={
        <p className="small">
          {plan.rows.length
            ? `${sheet.name}: ${plan.rows.length} room${plan.rows.length === 1 ? "" : "s"} would change${plan.unchanged ? ` (${plan.unchanged} already match)` : ""}. Nothing changes until you press Apply.`
            : `${sheet.name}: every room already matches; nothing to change.`}
        </p>
      }
      extras={
        <>
          {plan.cannotSave.length > 0 && <p className="tiny">Not saved (too many seats): {plan.cannotSave.map((c) => `${c.room} ${c.seats}`).join(", ")}.</p>}
          {notes.length > 0 && <p className="tiny muted">{notes.join(" ")}</p>}
          {plan.notInFile.length > 0 && (
            <details>
              <summary className="tiny">{plan.notInFile.length} rooms not in this file, left as they are</summary>
              <p className="tiny muted">{plan.notInFile.map((n) => n.room).join(", ")}</p>
            </details>
          )}
        </>
      }
    />
  );
}
