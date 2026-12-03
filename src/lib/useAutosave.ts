"use client";
// The autosave hook (round 9, F6; the rules are in src/lib/autosave.ts): a form passes its value and a save function,
// and gets the status for <SaveStatus/> plus retry() for its "Try again". The value the form has when the hook starts
// (or when `key` changes, or `enabled` turns on) is taken as saved; each later value is saved 1.2 s after the last
// change. Pass `enabled: false` until the form's data has loaded, or the load itself would read as an edit.
// Saved at once, with keepalive (the save function gets { keepalive: true } and hands it to its api.ts call):
//   - when the tab is hidden (visibilitychange), since a hidden tab may be closed or frozen without another event;
//   - on pagehide (the tab closes, or the browser leaves or reloads the page);
//   - when the form unmounts, or `key` changes (an edit made just before moving to another page or term).
import { useCallback, useEffect, useRef, useState } from "react";
import { AUTOSAVE_IDLE, createAutosave, type Autosave, type AutosaveState, type SaveFn } from "./autosave";

export interface UseAutosaveOptions {
  /** What the value belongs to (a term id, a room): a new key starts over, with its value as the saved one. */
  key?: string;
  /** false: no saving (data still loading, or read only). */
  enabled?: boolean;
  delayMs?: number;
}

export interface UseAutosave extends AutosaveState {
  retry: () => void;
  flush: () => void;
  /** Round 9 (review): save now and wait until it is saved (resolves at once when nothing is unsaved or saving is off). */
  settle: () => Promise<void>;
}

export function useAutosave<T>(value: T, save: SaveFn<T>, o: UseAutosaveOptions = {}): UseAutosave {
  const enabled = o.enabled ?? true;
  // the state is tagged with what it belongs to, so a new key or a re-enable never shows the old one's "Saved"
  const tag = enabled ? `on:${o.key ?? ""}` : "off";
  const [shown, setShown] = useState<{ tag: string; state: AutosaveState }>({ tag, state: AUTOSAVE_IDLE });
  const ctl = useRef<Autosave<T> | null>(null);
  const latest = useRef({ value, save });
  // first, on every commit: the controller started below reads the value of this render and calls the newest save
  useEffect(() => {
    latest.current = { value, save };
  });

  useEffect(() => {
    if (tag === "off") return;
    const c = createAutosave<T>({
      initial: latest.current.value,
      save: (v, opts) => latest.current.save(v, opts),
      onState: (state) => setShown({ tag, state }),
      delayMs: o.delayMs,
    });
    ctl.current = c;
    return () => {
      c.flush({ keepalive: true }); // an edit still waiting for its 1.2 s goes out before the form is gone
      c.dispose();
      if (ctl.current === c) ctl.current = null;
    };
  }, [tag, o.delayMs]);

  useEffect(() => {
    ctl.current?.change(value);
  }, [value]);

  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden") ctl.current?.flush({ keepalive: true });
    };
    const gone = () => ctl.current?.flush({ keepalive: true });
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", gone);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", gone);
    };
  }, []);

  const retry = useCallback(() => ctl.current?.retry(), []);
  const flush = useCallback(() => ctl.current?.flush(), []);
  const settle = useCallback(() => ctl.current?.settle() ?? Promise.resolve(), []);
  const state = shown.tag === tag ? shown.state : AUTOSAVE_IDLE;
  return { ...state, retry, flush, settle };
}
