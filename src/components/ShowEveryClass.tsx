"use client";
// 2026-11-20 (the owner: Erin does not need notes about classes no program uses): the "Show every class" switch of a
// list that shows the classes the programs use by default (src/lib/show-every-class.ts, this browser only). Off on the
// server and while hydrating, so the server's HTML matches the first render; then the list's remembered choice.
import { useCallback, useSyncExternalStore } from "react";
import { browserEveryClassPrefs, type EveryClassList } from "@/lib/show-every-class";

const noSubscribe = () => () => undefined;
const offOnServer = () => false;

/** Is "Show every class" on for this list, and the setter. Storage is read only in the browser. */
export function useShowEveryClass(list: EveryClassList): [boolean, (on: boolean) => void] {
  const subscribe = useCallback((cb: () => void) => (typeof window === "undefined" ? noSubscribe() : browserEveryClassPrefs().subscribe(cb)), []);
  const on = useSyncExternalStore(subscribe, () => browserEveryClassPrefs().isOn(list), offOnServer);
  const set = useCallback((next: boolean) => browserEveryClassPrefs().setOn(list, next), [list]);
  return [on, set];
}

/** The checkbox. Not drawn when every class is a program class anyway (`hidden`: the programs are not known). */
export function ShowEveryClass({ on, onChange, hidden }: { on: boolean; onChange: (on: boolean) => void; hidden?: boolean }) {
  if (hidden) return null;
  return (
    <label className="small">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} /> Show every class
    </label>
  );
}
