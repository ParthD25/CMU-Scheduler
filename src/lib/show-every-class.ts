// 2026-11-20 (the owner: Erin does not need notes about classes no program uses). The lists that showed every class
// (Class calendar, Section capacity, Section balance, Rooms › Needs a look) show the classes the programs use by
// default (program-use.ts), with a "Show every class" switch. Each list remembers its switch in this browser's
// localStorage. Storage is a convenience: every access is in try/catch (a private window, blocked site data, a full
// quota), and an in-memory copy keeps the switch working for the tab when storage can't. Nothing here is student data.
// Pure apart from the injected storage, so node:test drives it; src/components/ShowEveryClass.tsx reads it through
// useSyncExternalStore. The switch only changes what a list shows: loads, room counts, stored counts and downloads are
// worked out over every class first.

export const EVERY_CLASS_KEYS = {
  calendar: "classes.every.calendar",
  capacity: "classes.every.capacity",
  balance: "classes.every.balance",
  rooms: "classes.every.rooms",
} as const;
export type EveryClassList = keyof typeof EVERY_CLASS_KEYS;

export interface EveryClassStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface EveryClassPrefs {
  /** Is "Show every class" on for this list? Off unless it was turned on. */
  isOn(list: EveryClassList): boolean;
  setOn(list: EveryClassList, on: boolean): void;
  /** Called after every change in this tab and on a "storage" event from another tab. */
  subscribe(onChange: () => void): () => void;
}

/** `storage` is a getter so a window whose localStorage throws on access is handled at each use. */
export function everyClassPrefs(storage: () => EveryClassStorage | null, target: EventTarget | null = null): EveryClassPrefs {
  const memory = new Map<string, boolean>();
  const listeners = new Set<() => void>();
  const keys = new Set<string>(Object.values(EVERY_CLASS_KEYS));
  const read = (key: string): boolean | null => {
    try {
      const v = storage()?.getItem(key);
      return v === "1" ? true : v === null || v === undefined ? null : false;
    } catch {
      return null;
    }
  };
  return {
    isOn(list) {
      const key = EVERY_CLASS_KEYS[list];
      return memory.get(key) ?? read(key) ?? false;
    },
    setOn(list, on) {
      const key = EVERY_CLASS_KEYS[list];
      memory.set(key, on);
      try {
        const s = storage();
        if (on) s?.setItem(key, "1");
        else s?.removeItem(key);
      } catch {
        /* storage blocked or full: the in-memory copy keeps it for this tab */
      }
      for (const l of listeners) l();
    },
    subscribe(onChange) {
      listeners.add(onChange);
      const onStorage = (e: Event) => {
        const key = (e as StorageEvent).key;
        if (key === null || key === undefined) memory.clear();
        else if (keys.has(key)) memory.delete(key);
        else return;
        onChange();
      };
      target?.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(onChange);
        target?.removeEventListener("storage", onStorage);
      };
    },
  };
}

let shared: EveryClassPrefs | null = null;
/** The browser's one EveryClassPrefs (localStorage); never called on the server. */
export function browserEveryClassPrefs(): EveryClassPrefs {
  shared ??= everyClassPrefs(() => window.localStorage, window);
  return shared;
}
