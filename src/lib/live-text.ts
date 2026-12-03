// "Who changed what" after a live update (round 5 §4): the toast sentence and the mark on changed cells (the glow
// itself: src/lib/glow.ts).
// Pure text plus a tiny store (no dependency), shared by the staff pages and the advisor term page.
import { useSyncExternalStore } from "react";

export interface LiveEntry {
  actor: string;
  at: string;
  student: string;
  course: string;
  from: string | null;
  to: string | null;
  /** For a switch to an alternative course: the course the student is in now. */
  toCourse?: string;
  /** The version that made it (the server's entries carry it). */
  versionId?: string;
}

const letter = (key: string | null, course: string) => (key ? (key.startsWith(`${course} `) ? key.slice(course.length + 1) : key) : "—");

/** "just now", "2 min ago", "at 3:04 PM" for a change's time. */
export function agoText(at: string, now = Date.now()): string {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return "just now";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `at ${new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(new Date(t))}`;
}

/** "Jane Advisor (BIDA) moved x00000003 95-703 B → C · just now" (an alternative course shows in full). */
export function changeSentence(e: LiveEntry, now = Date.now()): string {
  const verb = e.from && e.to ? "moved" : e.to ? "placed" : "unplaced";
  const to = e.to && !e.to.startsWith(`${e.course} `) ? e.to : letter(e.to, e.course);
  const change = e.from && e.to ? `${letter(e.from, e.course)} → ${to}` : e.to ? `in ${to}` : `(was ${letter(e.from, e.course)})`;
  return `${e.actor} ${verb} ${e.student} ${e.course} ${change} · ${agoText(e.at, now)}`;
}

/** How long the live toast stays (round 6.1: long enough to read and click it; it jumps to the change). */
export const LIVE_TOAST_MS = 12_000;
/** The toast: the newest change as the title, the rest (and the uncounted ones) as the text. null when nothing to say. */
export function liveToast(entries: readonly LiveEntry[], others: number, now = Date.now()): { title: string; text?: string } | null {
  if (!entries.length) return others ? { title: `${others} change${others === 1 ? "" : "s"} by others`, text: "The page shows the latest." } : null;
  const [first, ...rest] = entries;
  const more = [...rest.map((e) => changeSentence(e, now)), ...(others ? [`and ${others} other change${others === 1 ? "" : "s"}`] : [])];
  return { title: changeSentence(first, now), ...(more.length ? { text: more.join(" · ") } : {}) };
}

// ---------- each change announced once per tab ----------
const ANNOUNCED_MS = 10 * 60_000;
const announced = new Map<string, number>();
const ownVersions = new Map<string, number>();
/** This tab saved that version: a live refetch that carries it (the counter can beat the save's own answer) never
 *  announces it as someone else's change. */
export function ownWrite(versionId: string, now = Date.now()): void {
  ownVersions.set(versionId, now);
}
const entryKey = (e: LiveEntry) => `${e.versionId ?? e.at}\u0000${e.student}\u0000${e.course}\u0000${e.to ?? ""}`;
/** The entries this tab hasn't announced yet, now marked announced: two refetch answers (one dropped as older, or an
 *  own write's refresh that also brought someone else's change) can carry the same change, and it is told once. */
export function unannounced<T extends LiveEntry>(entries: readonly T[], now = Date.now()): T[] {
  for (const [k, at] of announced) if (at < now - ANNOUNCED_MS) announced.delete(k);
  for (const [k, at] of ownVersions) if (at < now - ANNOUNCED_MS) ownVersions.delete(k);
  const out = entries.filter((e) => !announced.has(entryKey(e)) && !(e.versionId && ownVersions.has(e.versionId)));
  for (const e of out) announced.set(entryKey(e), now);
  return out;
}

/** A refetch answer older than what the tab already shows (two were in flight and the older one landed last): the
 *  same run at a lower version number. Such an answer is dropped, never shown as the latest. */
export function olderAnswer(shown: { id: string; versionNumber: number } | null | undefined, answer: { id: string; versionNumber: number } | null | undefined): boolean {
  return !!shown && !!answer && shown.id === answer.id && answer.versionNumber < shown.versionNumber;
}

/** What a page shows after a whole-view answer: the answer, unless its schedule is older than the one on screen; then
 *  the schedule on screen stays and only the `fresh` parts (requests, files) are taken from the answer. */
export function viewAfter<T extends { run: { id: string; versionNumber: number } | null }>(shown: T | null, answer: T, fresh: readonly (keyof T)[]): T {
  if (!shown || !olderAnswer(shown.run, answer.run)) return answer;
  const out = { ...shown };
  for (const k of fresh) out[k] = answer[k];
  return out;
}

/** Whose change Review's Undo takes back: Undo of an undo takes back the change before it, so the walk follows undo
 *  versions to the change they copied. null when the list doesn't reach that far yet (the button then says "Undo last
 *  change" until it does: the undo's own author may not be who made that change), or for no version. */
export function undoneActorOf(
  version: { actor: string; kind: string; fromVersionId: string | null } | null,
  versions: readonly { id: string; actor: string; kind: string; fromVersionId: string | null }[],
): string | null {
  let v = version;
  for (let i = 0; v?.kind === "undo" && v.fromVersionId && i < 50; i++) {
    const from = v.fromVersionId;
    const next = versions.find((x) => x.id === from);
    if (!next) return null;
    v = next;
  }
  return v?.actor ?? null;
}

// ---------- the mark: a changed cell stays marked for a minute; the glow itself starts when it is on screen ----------
// Round 6.1 fix 3: the round 5/6 mark lasted 4 s and the glow ran with it, so a cell below the fold (the class calendar
// sits under the program bar's student list) had finished glowing before anyone scrolled to it. Now a change marks its
// cells and sections for MARK_MS; src/lib/glow.ts starts the visible glow (GLOW_MS) the first time a marked element
// is on screen, once per mark generation, so a re-mark (the toast's jump) glows again.
export const MARK_MS = 60_000;
const cellKey = (student: string, course: string) => `${student}\u0000${course}`;
interface Mark {
  until: number;
  gen: number;
}
let changed = new Map<string, Mark>(); // cell or section → until, generation
let generation = 0;
const listeners = new Set<() => void>();
let snapshot: ReadonlySet<string> = new Set();
const emit = () => {
  const now = Date.now();
  snapshot = new Set([...changed].filter(([, m]) => m.until > now).map(([k]) => k));
  listeners.forEach((fn) => fn());
};

/** A whole section that just changed (round 6 §12.4): the one a change moved a student out of or into. */
const SECTION_MARK = "\u0001";

/** Mark these cells as just changed (by someone else, or by this tab's own write). A switch to an alternative course
 *  (`toCourse`) marks both the course it replaced and the one the student is in now; a live entry's `from` and `to`
 *  section keys mark those sections too, so the class calendar glows on the section that lost a seat and the one that
 *  gained it, whichever version of the schedule is on screen. Every call is a new generation: an element that already
 *  glowed for an older mark glows again. */
export function markChanged(
  cells: readonly { student: string; course: string; toCourse?: string | null; from?: string | null; to?: string | null }[],
  now = Date.now(),
): void {
  if (!cells.length) return;
  changed = new Map([...changed].filter(([, m]) => m.until > now));
  const mark = { until: now + MARK_MS, gen: ++generation };
  for (const c of cells) {
    changed.set(cellKey(c.student, c.course), mark);
    if (c.toCourse && c.toCourse !== c.course) changed.set(cellKey(c.student, c.toCourse), mark);
    for (const section of [c.from, c.to]) if (section) changed.set(`${SECTION_MARK}${section}`, mark);
  }
  emit();
  const expiry = setTimeout(emit, MARK_MS + 50);
  // the expiry never holds a Node process open (the test runner would wait the whole minute after its last test)
  (expiry as unknown as { unref?: () => void }).unref?.();
}

/** The newest mark generation (0 before any change). */
export const markGeneration = (): number => generation;
/** The generation of this cell's mark (or of the student's newest cell mark, with no course); 0 when it isn't marked. */
export function markGenOf(student: string, course?: string, now = Date.now()): number {
  let gen = 0;
  for (const [k, m] of changed) {
    if (m.until <= now || m.gen <= gen) continue;
    if (course ? k === cellKey(student, course) : k.startsWith(`${student}\u0000`)) gen = m.gen;
  }
  return gen;
}
/** The generation of a section's mark (a live entry's from/to), 0 when it isn't marked. */
export function sectionGenOf(sectionKey: string, now = Date.now()): number {
  const m = changed.get(`${SECTION_MARK}${sectionKey}`);
  return m && m.until > now ? m.gen : 0;
}

/** The class calendar's glowing sections (§12.4), from a set of changed cells: every section a changed student is in
 *  now (by the schedule on screen: [student, course, section key, …] rows) and every section a change moved someone
 *  out of or into. Pure; the hook below and the tests call it. */
export function changedSections(set: ReadonlySet<string>, assignments: readonly (readonly [string, string, string, ...unknown[]])[]): Set<string> {
  const out = new Set<string>();
  for (const k of set) if (k.startsWith(SECTION_MARK)) out.add(k.slice(SECTION_MARK.length));
  if (set.size) for (const a of assignments) if (set.has(cellKey(a[0], a[1]))) out.add(a[2]);
  return out;
}

const inSet = (set: ReadonlySet<string>, student: string, course?: string) =>
  course ? set.has(cellKey(student, course)) : [...set].some((k) => k.startsWith(`${student}\u0000`));
/** Is this cell (or any cell of this row) marked right now? The hook below reads the same set. */
export const isChangedNow = (student: string, course?: string) => inSet(snapshot, student, course);
/** The marked set right now (for changedSections outside React). */
export const changedNow = (): ReadonlySet<string> => snapshot;

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
/** Something was marked (or a mark ran out): the glow watcher re-checks what it tracks. */
export const subscribeMarks = subscribe;
const EMPTY: ReadonlySet<string> = new Set();
/** The cells changed in the last minute; `isChanged(student, course)` for a row or a cell, `sections(rows)` for
 *  the calendar's section keys (changedSections). A marked element renders the `live-changed` class (and a
 *  data-changed-cell / data-changed-section attribute, src/lib/glow.ts); the glow starts when it is on screen. */
export function useChangedCells(): {
  isChanged: (student: string, course?: string) => boolean;
  sections: (assignments: readonly (readonly [string, string, string, ...unknown[]])[]) => Set<string>;
} {
  const set = useSyncExternalStore(subscribe, () => snapshot, () => EMPTY);
  return {
    isChanged: (student, course) => inSet(set, student, course),
    sections: (assignments) => changedSections(set, assignments),
  };
}
