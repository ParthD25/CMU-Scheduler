// Collapse repeated warning types so Upload / Results show one line + a count, not 100 clones.

export type CollapsedWarning = {
  key: string;
  label: string;
  count: number;
  items: string[];
};

/** Group identical types. Exemption-not-core lines share a type even when the student id differs. */
export function collapseWarnings(messages: readonly string[]): CollapsedWarning[] {
  const groups = new Map<string, { label: string; items: string[] }>();
  for (const raw of messages) {
    const msg = String(raw ?? "").trim();
    if (!msg) continue;
    const { key, label } = warningType(msg);
    const g = groups.get(key) ?? { label, items: [] };
    g.items.push(msg);
    groups.set(key, g);
  }
  return [...groups.values()].map((g) => ({
    key: g.label,
    label: g.label,
    count: g.items.length,
    items: g.items,
  }));
}

/** The most characters one run warning keeps, on the client that saves it and the server that checks it (store.ts
 *  createRun). 2026-11-06 (the Builder's live QA): it was 300, which cut the engine's room-seat and no-seat lines
 *  mid-word ("… HBH 1202 has"); the longest line (six courses, five sections each, a reason per section) fits here. */
export const WARNING_MAX_CHARS = 4000;

export function warningType(message: string): { key: string; label: string } {
  const exemption = message.match(/^exemption\s+\S+:\s+(.*)$/i);
  if (exemption) {
    const rest = exemption[1];
    return { key: `exemption:${rest.toLowerCase()}`, label: `exemption …: ${rest}` };
  }
  return { key: `exact:${message}`, label: message };
}

export function collapsedWarningLine(g: CollapsedWarning): string {
  return g.count === 1 ? g.label : `${g.count}× ${g.label}`;
}

/**
 * Round 9 (the owner's "list of classes above the chat"): Review › Students showed one warning per course with no
 * sections this term, a stack of them. Now one summary line, with the courses in a details list underneath:
 * "3 courses have no sections this term (12 students)", or for one course "93-861: no sections this term (4 students)".
 * Students are counted once even when they need more than one of the courses. null when there is none.
 */
export function noSectionSummary(groups: readonly { course: string; students: readonly string[] }[]): string | null {
  if (!groups.length) return null;
  const students = new Set(groups.flatMap((g) => g.students)).size;
  const who = `${students} ${students === 1 ? "student" : "students"}`;
  if (groups.length === 1) return `${groups[0].course}: no sections this term (${who})`;
  return `${groups.length} courses have no sections this term (${who})`;
}
