// PR Q (the Spark plan's 50,000 reads a day): the browser's claims of a run that Results and Exports show
// (acknowledgements, exports, marks as sent), kept in the tab. The first page that needs a run reads its events with one
// scoped query per action (GET …/audit/scoped?runs=); after that, every page and every version change asks only for
// what was recorded since (GET …/audit?since=, as Review already does) and merges it by id. A since-answer that hit its
// page cap, or a run the tab does not hold yet, reads the scoped events again. Never the whole log.
// The held events live in session.ts `memory` (cleared on sign-out and term change); the calls are passed in, so
// node --test runs this without a browser. At the end: when the Dashboard reads that route's count of the day again.
import type { AuditEvent, AuditList } from "./types";

/** The actions a run's pages read (store.ts RUN_AUDIT_ACTIONS). */
export const RUN_EVENT_ACTIONS: ReadonlySet<string> = new Set(["acknowledge", "export", "mark_sent"]);

export interface HeldRunEvents {
  termId: string;
  /** The runs whose events are all held. */
  runIds: string[];
  /** Newest first. */
  events: AuditEvent[];
  /** Where the next since-query starts. */
  asOf: string;
}

export interface RunEventCalls {
  scoped: (termId: string, runIds: string[]) => Promise<AuditList>;
  since: (termId: string, since: string) => Promise<AuditList>;
}

export const isRunEvent = (e: Pick<AuditEvent, "action" | "runId">, runIds: readonly string[]): boolean =>
  RUN_EVENT_ACTIONS.has(e.action) && typeof e.runId === "string" && runIds.includes(e.runId);

/** `held` with `more` merged in: one event per id (the newer copy wins), newest first. */
export function mergeEvents(held: readonly AuditEvent[], more: readonly AuditEvent[]): AuditEvent[] {
  const byId = new Map(held.map((e) => [e.id, e]));
  for (const e of more) byId.set(e.id, e);
  return [...byId.values()].sort((a, b) => b.ts.localeCompare(a.ts));
}

/** A page's events after a load answered `loaded` for `runIds`: the page's own events of those runs (one it recorded
 *  while the read was on its way, say) merged with the answer, never dropped (review of eb7414b). Another run's go. */
export const keepNewer = (held: readonly AuditEvent[], loaded: readonly AuditEvent[], runIds: readonly (string | null | undefined)[]): AuditEvent[] => {
  const want = runIds.filter((r): r is string => !!r);
  return mergeEvents(held.filter((e) => isRunEvent(e, want)), loaded);
};

/**
 * How old the held `asOf` may be for a since-query to be worth it (review of 9c1b563). A since-query reads every event
 * of the three logs recorded after it (3 reads plus one per event, up to 500 per log), while the scoped read of a run is
 * about two dozen; after a long session elsewhere (hundreds of saves on Review) the since-query costs more, and when
 * it is cut at its cap the scoped read follows anyway. Past this age the store goes straight to the scoped read.
 */
export const SINCE_MAX_AGE_MS = 5 * 60_000;

/** The later of two instants (ISO text). */
const later = (a: string, b: string) => (a > b ? a : b);

/**
 * The tab's store of run events over a slot (`get`/`set`, session.ts memory in the app). `load(termId, runIds)` gives
 * those runs' events, newest first:
 *  - every run already held, `asOf` no older than SINCE_MAX_AGE_MS: one since-query from it, its run events merged (3
 *    reads plus what is new);
 *  - otherwise, or `fresh`, or the since-answer was cut at its cap, or the slot no longer holds every one of these runs
 *    when it arrives: the scoped read of exactly these runs.
 * Events are only ever added (the log is append-only), so an answer is merged into what the slot holds when it ARRIVES,
 * never written over it: an acknowledgement this tab recorded while a read was on its way (remember) stays (review of
 * eb7414b). An answer cut at a cap is returned, never held: the next load reads again instead of trusting it.
 */
export function runEventStore(
  calls: RunEventCalls,
  slot: { get: () => HeldRunEvents | null; set: (h: HeldRunEvents | null) => void },
  now: () => number = Date.now,
) {
  const pick = (h: HeldRunEvents, runIds: readonly string[]) => h.events.filter((e) => isRunEvent(e, runIds));
  return {
    async load(termId: string, runIds: readonly (string | null | undefined)[], { fresh = false } = {}): Promise<AuditEvent[]> {
      const want = [...new Set(runIds.filter((r): r is string => !!r))].sort();
      if (!want.length) return [];
      const held = slot.get();
      const recent = !!held && now() - Date.parse(held.asOf) <= SINCE_MAX_AGE_MS;
      if (!fresh && held && recent && held.termId === termId && want.every((r) => held.runIds.includes(r))) {
        const delta = await calls.since(termId, held.asOf);
        const now = slot.get();
        // 2026-11-19 (review of #142): merged only while the slot still holds every wanted run. Another page's read can
        // replace the slot during the wait (hold, or a scoped load of other runs), and the delta says nothing of what
        // these runs recorded before it; merged there, an acknowledgement or a mark as sent would be gone from the
        // answer. The scoped read below answers then.
        if (!delta.truncated && delta.asOf && now && now.termId === termId && want.every((r) => now.runIds.includes(r))) {
          const next = {
            ...now,
            events: mergeEvents(now.events, delta.events.filter((e) => isRunEvent(e, now.runIds))),
            asOf: later(now.asOf, delta.asOf),
          };
          slot.set(next);
          return pick(next, want);
        }
      }
      const got = await calls.scoped(termId, want);
      // what the slot holds now for these runs (an event remembered while the read was on its way included)
      const cur = slot.get();
      const kept = cur && cur.termId === termId ? pick(cur, want) : [];
      const events = mergeEvents(kept, got.events.filter((e) => isRunEvent(e, want)));
      if (!got.truncated && got.asOf) slot.set({ termId, runIds: want, events, asOf: got.asOf });
      return events;
    },
    /** An event this tab just recorded (POST …/audit answered it): held at once, so no page waits for a read. */
    remember(termId: string, e: AuditEvent): void {
      const held = slot.get();
      if (held && held.termId === termId && isRunEvent(e, held.runIds)) slot.set({ ...held, events: mergeEvents(held.events, [e]) });
    },
    /** What a page read itself with the scoped route (the Dashboard): the runs' events, held for the next page. */
    hold(termId: string, runIds: readonly string[], list: AuditList): void {
      if (!list.asOf || list.truncated) return;
      const want = [...new Set(runIds)].sort();
      const cur = slot.get();
      const kept = cur && cur.termId === termId ? pick(cur, want) : [];
      slot.set({ termId, runIds: want, events: mergeEvents(kept, list.events.filter((e) => isRunEvent(e, want))), asOf: list.asOf });
    },
  };
}

// ---------- "Advisor edits today": the same scoped route's count of one New York day ----------

/** How often a shown tab checks whether the day is over. */
export const DAY_CHECK_MS = 60_000;

/**
 * 2026-11-19 (review of #142): the Dashboard's "Advisor edits today" is the count of one New York day (GET
 * …/audit/scoped?today=1), so a tab left open past midnight there went on showing yesterday's count as today's. This
 * asks the page to read the count again (`read`, one document) once the day is no longer `day`, the one its count was
 * read for. It checks when the window gets focus, when the tab is shown again, and each minute while it is shown;
 * never while it is hidden, and never while a read is on its way. `read` answers whether the count was read: once it
 * was, this stops (the page watches from the new day); a read that failed (a laptop just awake, not online yet) is
 * asked again at the next check. The clock, the window and the document are passed in, so node --test runs this
 * without a browser. Returns the stop.
 */
export function watchDayChange(o: {
  day: string;
  /** The New York day now (advisor-activity.ts dayEt). */
  today: () => string;
  read: (today: string) => Promise<boolean>;
  /** window: "focus". */
  target: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  /** document: "visibilitychange", and whether the tab is hidden. */
  doc: Pick<EventTarget, "addEventListener" | "removeEventListener"> & { visibilityState?: string };
}): () => void {
  let done = false;
  let reading = false;
  const check = () => {
    if (done || reading || o.doc.visibilityState === "hidden") return;
    const today = o.today();
    if (today === o.day) return;
    reading = true;
    void o.read(today).then(
      (wasRead) => {
        reading = false;
        if (wasRead) stop();
      },
      () => {
        reading = false;
      },
    );
  };
  const timer = setInterval(check, DAY_CHECK_MS);
  o.target.addEventListener("focus", check);
  o.doc.addEventListener("visibilitychange", check);
  function stop() {
    done = true;
    clearInterval(timer);
    o.target.removeEventListener("focus", check);
    o.doc.removeEventListener("visibilitychange", check);
  }
  return stop;
}
