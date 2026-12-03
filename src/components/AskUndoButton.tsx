"use client";
// Undo an Ask change later (round 8): the one button behind the plan card's Undo, "What Ask did" in the Ask drawer,
// Review › Versions and History › Versions. It asks first, calls POST /api/terms/{t}/changes/revert (api.askUndo), and
// when the server answers that a row can only come back by going over a section's max, or past a room's seats
// (2026-11-20), asks once more per question and tries again with exactly the keys the server named (api.ts
// withConfirms). The rows that went back, were already back or were left (changed since) come back to the
// caller in the result; the pages decide how to show them.
import { Undo2 } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { askUndo, CONFIRM_TITLE, withConfirms, type ConfirmCode } from "@/lib/api";
import { askUndoBegin, askUndoBusy, subscribeAskUndo } from "@/lib/ask-undo-busy";
import { errorText } from "@/lib/files";
import type { AskUndoResult } from "@/lib/types";
import { useConfirm } from "./ConfirmDialog";
import { Button, Notice } from "./ui";

export const UNDO_ASK_TITLE = "Undo this Ask change?";
export const undoAskBody = (rows: number, versionNumber: number) =>
  `Undo ${rows} row${rows === 1 ? "" : "s"} of version ${versionNumber}. Rows someone changed since stay as they are; you'll see which.`;
export const OVER_MAX_TITLE = "Go over the max?";
/** The second question's button, by what the server asked about (the title is CONFIRM_TITLE's). */
export const UNDO_CONFIRM_LABEL: Record<ConfirmCode, string> = {
  over_capacity: "Undo and go over the max",
  over_room: "Undo and go past the room's seats",
  master_lock: "Undo anyway",
};
/** The one-line result (round 9, QA D10), pure so node --test runs it; re-exported for the pages that import it here. */
export { undoneLine } from "@/lib/ask-undo-words";

/** Whether any Ask undo on screen is asking or working (round 9 review, QA D11): from the Ask panel's plan card or
 *  "What Ask did" as much as from a page's Versions list. Review hides its "Undo last change" meanwhile. */
export function useAskUndoBusy(): boolean {
  return useSyncExternalStore(subscribeAskUndo, askUndoBusy, () => false);
}

export function AskUndoButton({
  termId,
  versionId,
  versionNumber,
  rows,
  label = "Undo",
  variant = "ghost",
  disabled = false,
  citations,
  onBusy,
  onDone,
  onError,
}: {
  termId: string;
  /** The Ask version to undo, its number and how many rows it changed (for the confirmation). */
  versionId: string;
  versionNumber: number;
  rows: number;
  label?: string;
  variant?: "ghost" | "secondary" | "primary";
  disabled?: boolean;
  /** The rows the plan was computed from, when the caller still has them (round 6: they travel to the activity record). */
  citations?: readonly string[];
  /** The caller may disable or hide its other controls while this one works: from the question on (round 9, QA D11:
   *  no second Undo button behind the dialog) until the undo lands, is declined or fails. Every button also reports to
   *  the tab's one count (useAskUndoBusy), onBusy or not, and is off while another one is busy (round 9 review). */
  onBusy?: (busy: boolean) => void;
  /** The undo was saved: the page moves to the new version and shows what came back and what was left. */
  onDone: (res: AskUndoResult) => void | Promise<void>;
  /** When given, the caller shows the error (the drawer adds a turn); otherwise a notice shows under the button. */
  onError?: (text: string) => void;
}) {
  const { confirm, dialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const anyBusy = useAskUndoBusy(); // this one too, from its question on
  // the "busy" said and not yet taken back (the onBusy and the tab's count): taken back on unmount too (a live update
  // can take the row away while its question is open), so nothing keeps its controls hidden for good
  const told = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      const done = told.current;
      told.current = null;
      done?.();
    },
    [],
  );
  const run = async () => {
    const tell = onBusy ?? null;
    const end = askUndoBegin();
    const done = () => {
      end();
      tell?.(false);
    };
    told.current = done;
    tell?.(true);
    try {
      if (!(await confirm({ title: UNDO_ASK_TITLE, body: undoAskBody(rows, versionNumber), confirmLabel: "Undo" }))) return;
      setBusy(true);
      setError(null);
      // rows that could only come back past a section's max, or past a room's seats, need a second yes, for exactly the
      // sections or rooms the server named (policy G: `pushed`), never a blanket flag. 2026-11-20: both questions go
      // through the one helper (api.ts withConfirms), each with its own title and button; a room is asked first
      const res = await withConfirms(
        (confirms) => askUndo(termId, { versionId, ...confirms, ...(citations?.length ? { citations } : {}) }),
        (code, message) => confirm({ title: code === "over_capacity" ? OVER_MAX_TITLE : CONFIRM_TITLE[code], body: message, confirmLabel: UNDO_CONFIRM_LABEL[code], danger: true }),
      );
      if (!res) return; // the person said no: nothing was saved
      await onDone(res);
    } catch (e) {
      const text = errorText(e);
      if (onError) onError(text);
      else setError(text);
    } finally {
      setBusy(false);
      if (told.current === done) told.current = null;
      done();
    }
  };
  return (
    <>
      <Button size="sm" variant={variant} icon={Undo2} disabled={disabled || busy || anyBusy} aria-label={`${label}: version ${versionNumber}`} onClick={() => void run()}>
        {busy ? "Undoing…" : label}
      </Button>
      {error && <Notice tone="bad">{error}</Notice>}
      {dialog}
    </>
  );
}
