"use client";
// The one wrapper around anything that shows student data to someone without download rights (round 5, §5). While
// `active` it watermarks the data with the viewer, their address as the server saw it (round 6 §6) and the minute,
// stops select / copy / print, and swaps the data for a plain panel when the window loses focus or a capture key is
// pressed (src/lib/protect.ts), and (round 6 §7) while the access check can't get an answer. `active` false leaves the
// children alone, so turning download on lifts all of it at once and turning it off applies it at once.
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { createProtection, HIDDEN_NOTICE, inProtectedData, PRINT_OFF_NOTICE, UNCONFIRMED_NOTICE, watermarkLines, watermarkIp } from "@/lib/protect";
import s from "./ProtectedData.module.css";

const MINUTE = 60_000;

/** Wakes at each minute boundary, for the watermark's time. */
function subscribeMinute(onTick: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const arm = () => {
    timer = setTimeout(() => {
      onTick();
      arm();
    }, MINUTE - (Date.now() % MINUTE) + 50);
  };
  arm();
  return () => clearTimeout(timer);
}
const currentMinute = () => Math.floor(Date.now() / MINUTE) * MINUTE;
/** No time on the server (or while hydrating), so the server's HTML never disagrees with the first client render. */
const noMinute = () => null;

/** Copy / cut after Select all: the selection runs through protected data even though user-select keeps it unlit. */
function selectionTouchesProtected(): boolean {
  const sel = document.getSelection();
  if (!sel || sel.isCollapsed) return false;
  const areas = document.querySelectorAll("[data-protected]");
  for (let i = 0; i < sel.rangeCount; i++) {
    const range = sel.getRangeAt(i);
    for (const el of areas) if (range.intersectsNode(el)) return true;
  }
  return false;
}

const LINE_PX = 17;

/** One watermark tile as an SVG background, so it repeats over any height without adding DOM. Sized to the longest
 *  line so neighbouring tiles don't overlap; a second line (a long IPv6 address, round 6 §6) sits under the first. */
function tileImage(lines: readonly string[]): string {
  const len = Math.ceil(Math.max(...lines.map((l) => l.length)) * 7);
  const w = len + 40;
  const h = Math.ceil(len * 0.4) + 60 + (lines.length - 1) * LINE_PX;
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const first = h / 2 - ((lines.length - 1) * LINE_PX) / 2;
  const spans = lines.map((l, i) => `<tspan x="${w / 2}" y="${first + i * LINE_PX}">${esc(l)}</tspan>`).join("");
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">` +
    `<text text-anchor="middle" dominant-baseline="middle" ` +
    `transform="rotate(-22 ${w / 2} ${h / 2})" font-family="system-ui, sans-serif" font-size="13" ` +
    `fill="#1a1916" fill-opacity="0.16">${spans}</text></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** The tiled watermark. Re-renders on its own once a minute (and when the address changes); the data around it
 *  doesn't. Before hydration only the viewer and the address show, so the server's HTML matches the first render. */
function Watermark({ email, ip }: { email: string; ip: string | null }) {
  const minute = useSyncExternalStore(subscribeMinute, currentMinute, noMinute);
  const lines = minute === null ? [`${email} · ${watermarkIp(ip)}`] : watermarkLines(email, ip, minute);
  return <div className={s.watermark} style={{ backgroundImage: tileImage(lines) }} aria-hidden="true" />;
}

/** Round 9: the viewer the watermark names, for a box under the wrapper that sits outside its box (null while off). */
const WatermarkViewer = createContext<{ email: string; ip: string | null } | null>(null);

/** The watermark again, inside a position: fixed box under <ProtectedData> that the wrapper's own watermark doesn't
 *  cover (round 9: the docked Ask panel, beside the page on a wide screen). The box must be positioned; nothing while
 *  protection is off. */
export function ProtectedWatermark() {
  const viewer = useContext(WatermarkViewer);
  return viewer ? <Watermark email={viewer.email} ip={viewer.ip} /> : null;
}

export function ProtectedData({
  email,
  ip = null,
  active,
  unconfirmed = false,
  label,
  children,
}: {
  /** The viewer, shown in the watermark. */
  email: string;
  /** The viewer's address as the server saw it on the latest access check (round 6 §6); null shows "IP unknown". */
  ip?: string | null;
  /** true for someone without download rights. Follows the live access row. */
  active: boolean;
  /** Round 6 §7: the access check couldn't get an answer twice in a row. Protected data blanks until one does
   *  (someone with downloads keeps what is on screen: `active` is false for them, so this does nothing). */
  unconfirmed?: boolean;
  /** Names the protected area for screen readers. */
  label?: string;
  children: ReactNode;
}) {
  const [blanked, setBlanked] = useState(false);

  useEffect(() => {
    if (!active) return;
    const protection = createProtection({
      win: window,
      doc: document,
      onChange: setBlanked,
      clipboard: navigator.clipboard,
      isProtectedTarget: inProtectedData,
      isProtectedSelection: selectionTouchesProtected,
    });
    return () => protection.stop(); // stop() lifts a blank that is showing
  }, [active]);

  const viewer = useMemo(() => (active ? { email, ip } : null), [active, email, ip]);
  const hidden = active && (blanked || unconfirmed);
  const outer = active ? (hidden ? `${s.protected} ${s.protectedHidden}` : s.protected) : s.passthrough;
  const inner = active ? (hidden ? `${s.content} ${s.contentHidden}` : s.content) : s.passthrough;

  // The tree has the same shape on and off (off, both divs are display: contents and add no box), so the children
  // stay mounted when download is toggled live. While hidden the children stay mounted too, under visibility: hidden
  // with the white panel on top: nothing is painted (a capture gets the panel), and a half-typed form or a scrolled
  // list survives the trip to another window. Unmounting would lose that; the DOM is no barrier anyway (devtools).
  return (
    <WatermarkViewer.Provider value={viewer}>
      <div
        className={outer}
        data-protected={active ? "" : undefined}
        role={active && label ? "region" : undefined}
        aria-label={active ? label : undefined}
      >
        <div className={inner} aria-hidden={hidden || undefined}>
          {children}
        </div>
        {hidden && (
          <div className={s.blank}>
            <p className={s.blankNotice}>{unconfirmed ? UNCONFIRMED_NOTICE : HIDDEN_NOTICE}</p>
          </div>
        )}
        {active && <Watermark email={email} ip={ip} />}
        {active && <p className={s.printNotice}>{PRINT_OFF_NOTICE}</p>}
      </div>
    </WatermarkViewer.Provider>
  );
}
