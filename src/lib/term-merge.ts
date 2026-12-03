// Round 9: AppProvider's mergeTerm. An autosave answers the saved term; the tab takes it into its term list in place,
// without refetching every term, and keeps the head run it already holds (a PATCH answer carries none).
import type { Term, TermWithHead } from "./types";

/** `terms` with the entry of the same id replaced by `next` over it (its head run kept; a partial `next` changes only
 *  the fields it names). The same array when no entry has that id, or when the list isn't loaded yet (null), so
 *  nothing re-renders for a term this tab doesn't show. */
export function mergeTermInto(terms: TermWithHead[] | null, next: Pick<Term, "id"> & Partial<Term>): TermWithHead[] | null {
  if (!terms) return terms;
  const i = terms.findIndex((t) => t.id === next.id);
  if (i < 0) return terms;
  const merged: TermWithHead = { ...terms[i], ...next, headRun: terms[i].headRun };
  // The shared term list can outlive an async response from a previous signed-in user.
  delete merged.exemptRules;
  delete merged.approvedExemptionRules;
  return [...terms.slice(0, i), merged, ...terms.slice(i + 1)];
}
