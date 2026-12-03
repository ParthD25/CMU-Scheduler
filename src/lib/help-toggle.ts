// Round 9 (meeting item): the help under each page title (PageHeader's lede) is collapsed by default behind a "Help"
// toggle, and each page remembers whether its help was left open, in this browser's localStorage. Storage is a
// convenience: every access is in try/catch (a private window, blocked site data, a full quota), and an in-memory copy
// keeps the toggle working for the tab when storage can't. Nothing here is student data. Pure apart from the injected
// storage, so node:test drives it; src/components/PageHeader.tsx reads it through useSyncExternalStore.

export const HELP_KEY_PREFIX = "heinz.help.";
/** The key for one page's help, by its path ("/results" → "heinz.help./results"). */
export const helpKey = (path: string): string => `${HELP_KEY_PREFIX}${path || "/"}`;

export interface HelpStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface HelpPrefs {
  /** Is this page's help open? Collapsed (false) unless it was left open. */
  isOpen(path: string): boolean;
  setOpen(path: string, open: boolean): void;
  /** Called after every change in this tab and on a "storage" event from another tab. */
  subscribe(onChange: () => void): () => void;
}

/** `storage` is a getter so a window whose localStorage throws on access is handled at each use. */
export function helpPrefs(storage: () => HelpStorage | null, target: EventTarget | null = null): HelpPrefs {
  const memory = new Map<string, boolean>();
  const listeners = new Set<() => void>();
  const read = (key: string): boolean | null => {
    try {
      const v = storage()?.getItem(key);
      return v === "1" ? true : v === null || v === undefined ? null : false;
    } catch {
      return null;
    }
  };
  return {
    isOpen(path) {
      const key = helpKey(path);
      return memory.get(key) ?? read(key) ?? false;
    },
    setOpen(path, open) {
      const key = helpKey(path);
      memory.set(key, open);
      try {
        const s = storage();
        if (open) s?.setItem(key, "1");
        else s?.removeItem(key);
      } catch {
        /* storage blocked or full: the in-memory copy keeps it for this tab */
      }
      for (const l of listeners) l();
    },
    subscribe(onChange) {
      listeners.add(onChange);
      // another tab changed a page's help: drop this tab's copy of that key so storage decides again
      const onStorage = (e: Event) => {
        const key = (e as StorageEvent).key;
        if (key === null || key === undefined) memory.clear();
        else if (key.startsWith(HELP_KEY_PREFIX)) memory.delete(key);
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

let shared: HelpPrefs | null = null;
/** The browser's one HelpPrefs (localStorage); never called on the server. */
export function browserHelpPrefs(): HelpPrefs {
  shared ??= helpPrefs(() => window.localStorage, window);
  return shared;
}
