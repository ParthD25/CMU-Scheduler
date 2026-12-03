"use client";
// A live hh:mm:ss countdown to a time the server decided (round 6 §2.3: a pending ownership transfer), by the SERVER's
// clock: `offsetMs` (server − browser, from /api/me) corrects this browser's clock. Display only; the server decides.
import { useSyncExternalStore } from "react";
import { countdownText, msUntil } from "@/lib/countdown";

/** Wakes once a second (only while a countdown is on screen). */
function subscribeSecond(onTick: () => void): () => void {
  const timer = setInterval(onTick, 1_000);
  return () => clearInterval(timer);
}
const currentSecond = () => Math.floor(Date.now() / 1_000);
/** No time on the server (or while hydrating), so the server's HTML never disagrees with the first client render. */
const noSecond = () => null;

export function Countdown({ until, offsetMs }: { until: string; offsetMs: number }) {
  const second = useSyncExternalStore(subscribeSecond, currentSecond, noSecond);
  if (second === null) return <span className="mono">--:--:--</span>;
  const left = msUntil(until, offsetMs, second * 1_000) ?? 0;
  return (
    <span className="mono" role="timer" aria-live="off">
      {countdownText(left)}
    </span>
  );
}
