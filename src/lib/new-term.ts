// The "Start a new term" form's pure rules (round 8, QA U12), kept out of the component so `node --test` can run them.
// Type-only imports: Node's type stripping drops them, so the test needs no alias resolution.
import type { Season } from "@/lib/types";

export const SEASONS: Season[] = ["Spring", "Summer", "Fall"];

/** Terms in calendar order: Spring, Summer, Fall of each year. */
export const termOrder = (t: { year: number; season: Season }): number => t.year * 3 + SEASONS.indexOf(t.season);

type TermLike = { id: string; year: number; season: Season; dataMode?: unknown; workspaceId?: string };

/** A test term (a rehearsal with copies of school files) is never a default copy source (round 9, QA D6). An unknown
 *  or missing mode is not "test" (dataModeOf reads it as real). */
const isTestTerm = (t: TermLike) => t.dataMode === "test";

/** The term a new one copies programs and settings from when nobody chose (round 9, QA D6): the newest non-test term
 *  before it; for a year older than every non-test term, the oldest of them; with none, nothing (""). A test term is
 *  never picked by default ("QA wrong files" was); staff can still choose one in the list. */
export function defaultCopySource(terms: readonly TermLike[], target: { year: number; season: Season }): string {
  const byOrder = terms.filter((t) => !isTestTerm(t)).sort((a, b) => termOrder(a) - termOrder(b));
  return byOrder.filter((t) => termOrder(t) < termOrder(target)).at(-1)?.id ?? byOrder[0]?.id ?? "";
}

/** What the "Copy programs and settings from" select shows and the form sends. `undefined` (nothing chosen yet) is the
 *  default above; "" is the explicit "Nothing: start empty" option; anything else is a term id. The form once started
 *  the choice at "", which is not nullish, so a new term showed "Nothing" instead of the previous term (QA U12). */
export function copySourceFor(
  choice: string | undefined,
  terms: readonly TermLike[],
  target: { year: number; season: Season },
): string {
  return choice ?? defaultCopySource(terms, target);
}

/** Round 10 review: the workspace a new term goes to by default when the person has more than one (the platform operator
 *  has every one and owns none, so the server refuses a term with no workspace named): the default copy source's, since
 *  a term copies only from its own workspace, else `current`. */
export function defaultNewTermWorkspace(terms: readonly TermLike[], target: { year: number; season: Season }, current: string): string {
  const source = defaultCopySource(terms, target);
  return terms.find((t) => t.id === source)?.workspaceId || current;
}
