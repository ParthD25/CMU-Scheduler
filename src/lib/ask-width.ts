// The Ask drawer's width (2026-10-30, round 11: "make the chat bigger or smaller"). The drawer reads one CSS variable,
// --ask-width (components.css on .app; the page padding and the toasts read it too), so a stored width is set inline on
// .app by AppShell and nothing stored means the CSS default. The cap leaves at least 480px of page beside the drawer and
// never more than 720px of drawer, so on a wide screen (where the page makes room, ≥1200px) the page stays usable.
// A per-browser convenience in localStorage, like help-toggle.ts: every access is in try/catch and garbage reads as
// nothing stored. Pure apart from the injected storage, so node:test drives it; AppShell and AskLauncher read it
// through useSyncExternalStore (null on the server, so the first paint matches the CSS default and hydration agrees).

export const ASK_WIDTH = { min: 360, max: 720, def: 460, step: 80 } as const;
export const ASK_WIDTH_KEY = "heinz.askWidth";

/** A width in px that fits this viewport: 360..720 and at most viewport − 480, but never under 360 on a narrow screen
 *  (there the handle is hidden and the CSS caps the drawer at 100vw). NaN gives the default. */
export function clampAskWidth(px: number, viewport: number): number {
  const w = Number.isNaN(px) ? ASK_WIDTH.def : px;
  const room = Number.isNaN(viewport) ? Infinity : viewport - 480;
  const cap = Math.max(ASK_WIDTH.min, Math.min(ASK_WIDTH.max, room));
  return Math.round(Math.min(Math.max(w, ASK_WIDTH.min), cap));
}

export interface WidthStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The stored width, or null (nothing stored, garbage, storage blocked). */
export function readAskWidth(storage: () => WidthStorage | null): number | null {
  try {
    const v = storage()?.getItem(ASK_WIDTH_KEY);
    if (!v || !/^\s*\d+(\.\d+)?\s*$/.test(v)) return null;
    return Number(v);
  } catch {
    return null;
  }
}

/** Store a width, or null to forget it (the CSS default again). Never throws. */
export function writeAskWidth(storage: () => WidthStorage | null, px: number | null): void {
  try {
    const s = storage();
    if (px === null) s?.removeItem(ASK_WIDTH_KEY);
    else s?.setItem(ASK_WIDTH_KEY, String(Math.round(px)));
  } catch {
    /* storage blocked or full: the store's in-memory copy keeps it for this tab */
  }
}

export interface AskWidthStore {
  /** The width to use at this viewport, or null for the CSS default: a number or null, so a stable snapshot. */
  get(viewport: number): number | null;
  set(px: number | null): void;
  /** Called after every change here, on a "storage" event from another tab, and on a window resize (re-clamp). */
  subscribe(onChange: () => void): () => void;
}

/** `storage` is a getter so a window whose localStorage throws on access is handled at each use. */
export function askWidthStore(storage: () => WidthStorage | null, target: EventTarget | null = null): AskWidthStore {
  // undefined: not set in this tab, storage decides; null: reset in this tab
  let memory: number | null | undefined;
  const listeners = new Set<() => void>();
  return {
    get(viewport) {
      const w = memory === undefined ? readAskWidth(storage) : memory;
      return w === null ? null : clampAskWidth(w, viewport);
    },
    set(px) {
      memory = px;
      writeAskWidth(storage, px);
      for (const l of listeners) l();
    },
    subscribe(onChange) {
      listeners.add(onChange);
      // another tab changed it: storage decides again
      const onStorage = (e: Event) => {
        const key = (e as StorageEvent).key;
        if (key !== null && key !== undefined && key !== ASK_WIDTH_KEY) return;
        memory = undefined;
        onChange();
      };
      target?.addEventListener("storage", onStorage);
      // a width saved on a big monitor must not hide the page on a laptop: the snapshot re-clamps at the new width
      target?.addEventListener("resize", onChange);
      return () => {
        listeners.delete(onChange);
        target?.removeEventListener("storage", onStorage);
        target?.removeEventListener("resize", onChange);
      };
    },
  };
}

let shared: AskWidthStore | null = null;
/** The browser's one store (localStorage, window events); never called on the server. */
export function browserAskWidth(): AskWidthStore {
  shared ??= askWidthStore(() => window.localStorage, window);
  return shared;
}

/** For useSyncExternalStore: subscribe, the snapshot at this window's width, and null on the server. */
export const subscribeAskWidth = (cb: () => void) => browserAskWidth().subscribe(cb);
export const askWidthSnapshot = () => browserAskWidth().get(window.innerWidth);
export const askWidthOnServer = () => null;
