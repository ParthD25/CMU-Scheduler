// Screenshot deterrence (round 5, §5) for people without download rights. Best effort, and honest about it: the page
// can't see most captures, so this only raises the bar and leaves a trace. The real controls are the server's (scope,
// permissions, audit). Framework-free so it runs in plain Node with fake EventTargets; <ProtectedData> wires it up.
//   1. Blank on focus loss: window blur, the tab hidden, pagehide. Cmd+Shift+5, the Snipping Tool and most capture apps
//      take focus first, so this catches them. Focus / shown again restores.
//   2. Blank for SHOT_BLANK_MS on the capture keys the page does see (PrintScreen, Meta+Shift+3/4/5/S, Ctrl+Shift+S),
//      and overwrite the clipboard with a short notice. macOS takes Cmd+Shift+3/4 before the page sees them, so that
//      screenshot is usually already taken.
//   3. No copy, cut or context menu inside protected data, and no Ctrl/Cmd+P (the print CSS hides the data as well).

export const SHOT_BLANK_MS = 2_000;
const TZ = "America/New_York";

export const HIDDEN_NOTICE = "Hidden while this window isn't active";
export const PRINT_OFF_NOTICE = "Printing is turned off for your access";
/** What the clipboard holds after a capture key (a PrintScreen copy is replaced by this). */
export const CLIPBOARD_NOTICE = "Screenshots are turned off for your access";
/** Round 6 §7: protected data while the access check can't get an answer (two failed checks in a row). */
export const UNCONFIRMED_NOTICE = "Can't confirm your access right now";
/** Round 6 §6: the watermark never shows a blank where the address goes. */
export const IP_UNKNOWN = "IP unknown";
/** The one line of help shown with protected data. States the limits plainly (round 6 §6: the video copy protection
 *  and the phone-app screenshot block don't apply to a web page; the watermark traces, it doesn't prevent). */
export const PROTECTION_HELP =
  "Screenshots taken outside the browser (like Cmd+Shift+3 or 4 on a Mac), phone photos and screen recorders can't " +
  "be blocked, and browser tools can remove these protections; the copy protection used for videos (DRM) and the " +
  "phone-app screenshot block (FLAG_SECURE) don't work for web pages. The watermark (your address, your network " +
  "address and the time) is for traceability, not prevention; the real controls are on the server: which students " +
  "you can see, what you're allowed to do, and the audit log.";

type Listenable = Pick<EventTarget, "addEventListener" | "removeEventListener">;
type KeyLike = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;

export interface ProtectionOptions {
  win: Listenable;
  doc: Listenable & { readonly visibilityState?: string };
  /** true = swap the data for the hidden panel, false = show it again. Called on changes only. */
  onChange: (blanked: boolean) => void;
  /** navigator.clipboard where there is one. Failures are ignored. */
  clipboard?: { writeText(text: string): Promise<void> | void } | null;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  /** Whether a copy / cut / contextmenu target is inside protected data. Default: an ancestor has data-protected. */
  isProtectedTarget?: (target: EventTarget | null) => boolean;
  /** Copy and cut also stop when the selection touches protected data (Select all, then copy). Optional. */
  isProtectedSelection?: () => boolean;
}

export interface Protection {
  /** Removes every listener and the timer, and lifts a blank that is showing. */
  stop(): void;
  blanked(): boolean;
}

/** "Oct 21, 2026, 7:52 PM ET": the minute in New York. */
function minuteEt(now: number | Date): string {
  const when = new Date(now).toLocaleString("en-US", {
    timeZone: TZ,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return `${when.replace(/\u202f/g, " ")} ET`; // newer ICU puts a narrow no-break space before AM/PM
}

/** The address as the watermark shows it: what the server saw (round 6 \u00a76, from /api/me), or "IP unknown". */
export const watermarkIp = (ip: string | null | undefined): string => (typeof ip === "string" && ip.trim() ? ip.trim() : IP_UNKNOWN);

/** Longer than this (an IPv4 address is at most 15 characters), the address gets a line of its own in the tile. */
export const WATERMARK_IP_INLINE_MAX = 20;

/** The watermark line: the viewer, their address as the server saw it and the minute in New York, e.g.
 *  "ann@example.edu \u00b7 203.0.113.7 \u00b7 Oct 21, 2026, 7:52 PM ET". */
export function watermarkText(email: string, ip: string | null | undefined, now: number | Date): string {
  return `${email} \u00b7 ${watermarkIp(ip)} \u00b7 ${minuteEt(now)}`;
}

/** The tile's lines: one for a short address; a long IPv6 address goes, in full, on a second line of its own. */
export function watermarkLines(email: string, ip: string | null | undefined, now: number | Date): string[] {
  const shown = watermarkIp(ip);
  return shown.length > WATERMARK_IP_INLINE_MAX ? [`${email} \u00b7 ${minuteEt(now)}`, shown] : [watermarkText(email, ip, now)];
}

const SHOT_CODES = new Set(["Digit3", "Digit4", "Digit5", "KeyS"]);
const SHOT_KEYS = new Set(["3", "4", "5", "S"]);

/** PrintScreen, Meta+Shift+3/4/5/S (Win+Shift+S arrives as Meta+Shift+S where the browser sees it), Ctrl+Shift+S. The
 *  physical key counts as well as the character, because Shift turns "4" into "$" on most layouts. */
export function isCaptureKey(e: KeyLike): boolean {
  if (e.key === "PrintScreen" || e.code === "PrintScreen") return true;
  if (!e.shiftKey) return false;
  const hit = SHOT_CODES.has(e.code) || SHOT_KEYS.has(String(e.key).toUpperCase());
  if (e.metaKey) return hit;
  return e.ctrlKey && (e.code === "KeyS" || String(e.key).toUpperCase() === "S");
}

/** Ctrl/Cmd+P, with or without Shift (Chrome's Ctrl+Shift+P prints through the system dialog). */
export function isPrintKey(e: KeyLike): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && (e.code === "KeyP" || String(e.key).toLowerCase() === "p");
}

/** Default isProtectedTarget: the target (or a text node's parent) has an ancestor with data-protected. */
export function inProtectedData(target: EventTarget | null): boolean {
  const node = target as Node | null;
  const el = node?.nodeType === 3 ? node.parentElement : (node as Element | null);
  return typeof el?.closest === "function" && el.closest("[data-protected]") !== null;
}

export function createProtection(opts: ProtectionOptions): Protection {
  const { win, doc, onChange, clipboard } = opts;
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const isProtectedTarget = opts.isProtectedTarget ?? inProtectedData;
  let away = false; // blurred, hidden or leaving
  let shot: unknown = null; // the capture-key timer while it runs
  let shown = false; // what onChange last said

  const sync = () => {
    const next = away || shot !== null;
    if (next === shown) return;
    shown = next;
    onChange(next);
  };
  const setAway = (v: boolean) => {
    away = v;
    sync();
  };

  const overwriteClipboard = () => {
    try {
      void Promise.resolve(clipboard?.writeText(CLIPBOARD_NOTICE)).catch(() => undefined);
    } catch {
      // no clipboard access (not focused, insecure context, permission refused)
    }
  };
  const blankForShot = () => {
    if (shot !== null) clearTimer(shot);
    shot = setTimer(() => {
      shot = null;
      sync();
    }, SHOT_BLANK_MS);
    sync();
    overwriteClipboard();
  };

  const onBlur = () => setAway(true);
  const onFocus = () => setAway(doc.visibilityState === "hidden");
  const onVisibility = () => setAway(doc.visibilityState === "hidden");
  const onKey = (e: Event) => {
    const k = e as KeyboardEvent;
    if (isCaptureKey(k)) {
      e.preventDefault(); // stops browser captures that use these keys (Edge's and Firefox's Ctrl+Shift+S)
      blankForShot();
    } else if (e.type === "keydown" && isPrintKey(k)) {
      e.preventDefault();
    }
  };
  const onCopy = (e: Event) => {
    if (isProtectedTarget(e.target) || opts.isProtectedSelection?.() === true) e.preventDefault();
  };
  const onContextMenu = (e: Event) => {
    if (isProtectedTarget(e.target)) e.preventDefault();
  };

  // Windows often delivers PrintScreen as a keyup only, so keyup is watched as well: too late to blank the capture, in
  // time to replace what it put on the clipboard.
  const winListeners: [string, (e: Event) => void, boolean][] = [
    ["blur", onBlur, false],
    ["focus", onFocus, false],
    ["pagehide", onBlur, false],
    ["keydown", onKey, true],
    ["keyup", onKey, true],
  ];
  const docListeners: [string, (e: Event) => void][] = [
    ["visibilitychange", onVisibility],
    ["copy", onCopy],
    ["cut", onCopy],
    ["contextmenu", onContextMenu],
  ];
  for (const [type, fn, capture] of winListeners) win.addEventListener(type, fn, capture);
  for (const [type, fn] of docListeners) doc.addEventListener(type, fn);

  return {
    stop() {
      for (const [type, fn, capture] of winListeners) win.removeEventListener(type, fn, capture);
      for (const [type, fn] of docListeners) doc.removeEventListener(type, fn);
      if (shot !== null) clearTimer(shot);
      shot = null;
      away = false;
      sync();
    },
    blanked: () => shown,
  };
}
