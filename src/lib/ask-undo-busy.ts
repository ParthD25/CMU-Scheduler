// Is an Ask change's Undo asking or working anywhere on screen (round 9, QA D11, from the review)? The Undo can start
// on the plan card or under "What Ask did" in the Ask panel, which sits beside Review without covering it, as well as
// under Review › Versions; Review's own "Undo last change" is hidden and the other Ask Undo buttons are off while any
// of them is busy, so no second Undo sits behind the dialog or runs alongside it. One count for the tab, kept outside
// React so the panel and the page read the same one (AskUndoButton's useAskUndoBusy); pure, so node --test runs it.

let count = 0;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

/** One Ask undo starts asking; the returned `end` says it is over (declined, landed, failed or unmounted). Calling
 *  `end` twice counts once, so a button that unmounts mid-request and then finishes never takes another one's turn. */
export function askUndoBegin(): () => void {
  count += 1;
  emit();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    count -= 1;
    emit();
  };
}

export const askUndoBusy = (): boolean => count > 0;

export function subscribeAskUndo(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
