// The changed-cell glow (round 6.1 fix 3). A changed cell, block or row is marked for a minute (src/lib/live-text.ts,
// MARK_MS) and renders the `live-changed` class plus a data-changed-cell="<student>|<course>" or
// data-changed-section="<section key>" attribute. One watcher per page (useGlowWatcher, mounted by <Toasts>) finds
// those elements and starts the visible glow (`live-glow`, GLOW_MS, src/app/globals.css) the first time each one is on
// screen and the tab is in front, once per mark generation: a cell below the fold glows when it is scrolled to, even
// 20 s after the change, and the toast's jump (jumpToChange) re-marks the cell so it glows again on arrival.
// The controller is pure (fake observer and timers in src/lib/glow.test.mjs); the DOM glue is at the bottom.
import { useEffect } from "react";
import { MARK_MS, markChanged, markGenOf, sectionGenOf, subscribeMarks, type LiveEntry } from "./live-text";

export const GLOW_MS = 10_000;
/** A glowing element is in view once this share of it is inside the viewport (and its scroll boxes). */
export const GLOW_VISIBLE_RATIO = 0.25;
export const CELL_ATTR = "data-changed-cell";
export const SECTION_ATTR = "data-changed-section";
/** The value of data-changed-cell for one student's course. */
export const cellAttr = (student: string, course: string) => `${student}|${course}`;
/** data-changed-cell="<student>|<course>" back to its parts (null when it isn't one). */
export function parseCell(value: string | null | undefined): { student: string; course: string } | null {
  const i = value ? value.indexOf("|") : -1;
  return value && i > 0 && i < value.length - 1 ? { student: value.slice(0, i), course: value.slice(i + 1) } : null;
}

// ---------- the controller (pure) ----------
export interface GlowDeps<E> {
  /** Watch an element's visibility; call back with the share of it in view (0 = out of view). Returns the stop. */
  observe: (el: E, onRatio: (ratio: number) => void) => () => void;
  /** The mark generation this element shows right now (0 = not marked any more). */
  genOf: (el: E) => number;
  /** Start or end the visible glow on an element. */
  apply: (el: E, on: boolean) => void;
  /** The tab is hidden: a glow waits until it is shown again. */
  isHidden?: () => boolean;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

interface Tracked {
  ratio: number;
  glowedGen: number;
  timer: unknown;
  stop: () => void;
  /** The mark ran out (or the element left the page) while it was glowing: the glow finishes, then it is dropped. */
  detached: boolean;
}

export function createGlowController<E extends object>(deps: GlowDeps<E>) {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const isHidden = deps.isHidden ?? (() => false);
  const tracked = new Map<E, Tracked>();

  const end = (el: E, t: Tracked) => {
    if (t.timer !== null) clearTimer(t.timer);
    t.timer = null;
    deps.apply(el, false);
  };
  /** Glow now if the element is in view, the tab is in front and this mark generation hasn't glowed on it yet. */
  const check = (el: E) => {
    const t = tracked.get(el);
    if (!t || t.ratio < GLOW_VISIBLE_RATIO || isHidden()) return;
    const gen = deps.genOf(el);
    if (gen <= t.glowedGen) return;
    t.glowedGen = gen;
    if (t.timer !== null) clearTimer(t.timer); // a re-mark mid-glow restarts it (apply(on) on a glowing element restarts)
    deps.apply(el, true);
    t.timer = setTimer(() => {
      t.timer = null;
      deps.apply(el, false);
      if (t.detached) tracked.delete(el);
    }, GLOW_MS);
  };
  const observe = (el: E, t: Tracked) => {
    t.detached = false;
    t.stop = deps.observe(el, (ratio) => {
      t.ratio = ratio;
      check(el);
    });
  };
  return {
    /** A marked element appeared (or got the mark class). */
    track(el: E) {
      const had = tracked.get(el);
      if (had) {
        if (had.detached) observe(el, had); // marked again while its last glow was finishing
        return;
      }
      const t: Tracked = { ratio: 0, glowedGen: 0, timer: null, stop: () => undefined, detached: false };
      tracked.set(el, t);
      observe(el, t);
    },
    /** The element lost its mark or left the page. A glow in progress finishes its GLOW_MS (a mark that ran out at
     *  the end of its minute must not cut a glow that started late); a tracked element that isn't glowing is dropped. */
    untrack(el: E) {
      const t = tracked.get(el);
      if (!t) return;
      t.stop();
      if (t.timer !== null) {
        t.detached = true;
        return;
      }
      tracked.delete(el);
    },
    /** The marks changed (a new change, a re-mark from the toast, or a mark ran out). */
    remark() {
      for (const el of tracked.keys()) check(el);
    },
    /** The tab is in front again: glows that waited start now. */
    shown() {
      for (const el of tracked.keys()) check(el);
    },
    /** Is this element glowing right now? */
    glowing: (el: E) => (tracked.get(el)?.timer ?? null) !== null,
    tracking: (el: E) => tracked.has(el),
    stop() {
      for (const [el, t] of tracked) {
        t.stop();
        end(el, t);
      }
      tracked.clear();
    },
  };
}

// ---------- the toast's jump: where a change is on screen ----------
/** The page that shows a change, and the cell to scroll to. Staff: the Class calendar's week view of that student
 *  (an unplacing has no block there: the Review page's row instead); an advisor: the term's program sheet. */
export function jumpTarget(e: Pick<LiveEntry, "student" | "course" | "to" | "toCourse">, where: "staff" | { advisorTermId: string }): { path: string; cell: string } {
  const course = e.toCourse ?? e.course;
  const cell = cellAttr(e.student, course);
  if (where !== "staff") return { path: `/advisor/${encodeURIComponent(where.advisorTermId)}#${encodeURIComponent(e.student)}/${encodeURIComponent(course)}`, cell };
  if (!e.to) return { path: `/review#${encodeURIComponent(e.student)}`, cell };
  return { path: `/grid#${encodeURIComponent(e.student)}/${encodeURIComponent(course)}`, cell };
}

export interface Jump {
  cell: string;
  student: string;
  course: string;
  seq: number;
  /** The page the jump is for (the target's pathname, no hash); "" = any page. */
  page: string;
  /** When it was asked for: a jump older than the mark it goes with (MARK_MS) is stale and ignored at mount. */
  at: number;
}
let jump: Jump | null = null;
let jumpSeq = 0;
const jumpListeners = new Set<(j: Jump) => void>();
/** Ask the page at `page` that shows this cell to select it and scroll it into view (it survives a client-side
 *  navigation). Only that page acts on it: the page being left (Review, say) may show the same cell and would
 *  otherwise scroll to it and consume the jump before the Class calendar mounts. */
export function requestJump(cell: string, page = ""): void {
  const parts = parseCell(cell);
  if (!parts) return;
  jump = { cell, ...parts, seq: ++jumpSeq, page, at: Date.now() };
  const j = jump;
  jumpListeners.forEach((fn) => fn(j));
}
/** The page acted on this jump. */
export function consumeJump(seq: number): void {
  if (jump?.seq === seq) jump = null;
}
export const pendingJump = () => jump;
/** For a page's effect: `cb` runs for the jump already pending (one that arrived before the page mounted) and for every
 *  later one, when the jump is for this `page` (its pathname; a jump for "" and a watcher with no page match anything);
 *  what it returns (a scroll poll's stop) runs before the next jump and at the stop. */
export function watchJump(cb: (j: Jump) => (() => void) | void, page = ""): () => void {
  let cleanup: (() => void) | void;
  const run = (j: Jump) => {
    if (page && j.page && j.page !== page) return;
    cleanup?.();
    cleanup = cb(j);
  };
  jumpListeners.add(run);
  if (jump && Date.now() - jump.at <= MARK_MS) run(jump);
  return () => {
    jumpListeners.delete(run);
    cleanup?.();
  };
}

/** The toast was clicked: re-mark the change (a new generation, so the cell glows again where it lands), remember the
 *  cell to scroll to, and go to the page that shows it. */
export function jumpToChange(e: LiveEntry, where: "staff" | { advisorTermId: string }, navigate: (path: string) => void): void {
  const target = jumpTarget(e, where);
  markChanged([e]);
  requestJump(target.cell, target.path.split("#")[0]);
  navigate(target.path);
}

/** Scroll the element that carries data-changed-cell=`cell` to the middle of the screen, trying for a while when the
 *  page is still rendering it. Returns the stop; `done` says whether it was found. */
export function scrollToCell(
  cell: string,
  opts: {
    find: (selector: string) => { scrollIntoView: (o: { block: "center"; behavior: "smooth" }) => void } | null;
    done?: (found: boolean) => void;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (t: unknown) => void;
    tries?: number;
    everyMs?: number;
  },
): () => void {
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const selector = `[${CELL_ATTR}="${cell.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]`;
  let left = opts.tries ?? 100; // 10 s at 100 ms: a cold page on a slow connection still gets its scroll
  let timer: unknown = null;
  const attempt = () => {
    timer = null;
    const el = opts.find(selector);
    if (el) {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      opts.done?.(true);
      return;
    }
    if (--left <= 0) {
      opts.done?.(false);
      return;
    }
    timer = setTimer(attempt, opts.everyMs ?? 100);
  };
  attempt();
  return () => {
    if (timer !== null) clearTimer(timer);
  };
}

// ---------- DOM glue ----------
const MARK_CLASS = "live-changed";
export const GLOW_CLASS = "live-glow";

export const ROW_ATTR = "data-changed-row";
/** The mark generation behind one set of attributes: a cell, else a section, else a student's row; 0 when unmarked. */
export function genFromAttrs(cell: string | null, section: string | null, row: string | null): number {
  const c = parseCell(cell);
  if (c) return markGenOf(c.student, c.course);
  if (section) return sectionGenOf(section);
  return row ? markGenOf(row) : 0;
}
/** The mark generation an element shows: its own data-changed-cell / -section / -row, else what it contains (a table
 *  row carries the class; its student cell carries data-changed-row, a course row's first cell data-changed-cell). A
 *  row that holds a data-changed-row takes that over its cells, which name other courses too. */
export function genOfElement(el: Pick<Element, "getAttribute" | "querySelector">): number {
  const own = genFromAttrs(el.getAttribute(CELL_ATTR), el.getAttribute(SECTION_ATTR), el.getAttribute(ROW_ATTR));
  if (own) return own;
  const under = (name: string) => el.querySelector(`[${name}]`)?.getAttribute(name) ?? null;
  const row = under(ROW_ATTR);
  return row ? genFromAttrs(null, null, row) : genFromAttrs(under(CELL_ATTR), under(SECTION_ATTR), null);
}

/** Watch `root` for marked elements and glow them when they come into view. Returns the stop. */
export function startGlowWatcher(root: HTMLElement, doc: Document = root.ownerDocument): () => void {
  if (typeof IntersectionObserver === "undefined" || typeof MutationObserver === "undefined") return () => undefined;
  const ratios = new Map<Element, (ratio: number) => void>();
  const io = new IntersectionObserver(
    (entries) => {
      for (const en of entries) ratios.get(en.target)?.(en.isIntersecting ? Math.max(en.intersectionRatio, 0.001) : 0);
    },
    { threshold: [0, GLOW_VISIBLE_RATIO, 1] },
  );
  const controller = createGlowController<Element>({
    observe: (el, onRatio) => {
      ratios.set(el, onRatio);
      io.observe(el);
      return () => {
        ratios.delete(el);
        io.unobserve(el);
      };
    },
    genOf: genOfElement,
    apply: (el, on) => {
      el.classList.remove(GLOW_CLASS);
      if (on) {
        void (el as HTMLElement).offsetWidth; // restart the animation when it glows again
        el.classList.add(GLOW_CLASS);
      }
    },
    isHidden: () => doc.visibilityState === "hidden",
  });
  const sync = (el: Element) => {
    if (el.classList.contains(MARK_CLASS)) {
      controller.track(el);
      // React rewrote the class list mid-glow (a filter or a selection toggled another class): the glow stays
      if (controller.glowing(el) && !el.classList.contains(GLOW_CLASS)) el.classList.add(GLOW_CLASS);
    } else controller.untrack(el);
  };
  const scan = (node: Node) => {
    if (!(node instanceof Element)) return;
    sync(node);
    node.querySelectorAll(`.${MARK_CLASS}`).forEach((el) => controller.track(el));
  };
  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === "attributes") sync(m.target as Element);
      else {
        m.addedNodes.forEach(scan);
        m.removedNodes.forEach((n) => {
          if (!(n instanceof Element)) return;
          if (controller.tracking(n)) controller.untrack(n);
          n.querySelectorAll(`.${MARK_CLASS}`).forEach((el) => controller.untrack(el));
        });
      }
    }
  });
  mo.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  scan(root);
  const unsubscribe = subscribeMarks(() => controller.remark());
  const onVisibility = () => {
    if (doc.visibilityState !== "hidden") controller.shown();
  };
  doc.addEventListener("visibilitychange", onVisibility);
  return () => {
    doc.removeEventListener("visibilitychange", onVisibility);
    unsubscribe();
    mo.disconnect();
    io.disconnect();
    controller.stop();
  };
}

/** Mount the glow watcher once per page shell. */
export function useGlowWatcher(): void {
  useEffect(() => startGlowWatcher(document.body), []);
}
