"use client";
// What a long button press is doing right now (round 8, QA U07): the stage in words, with a "still working" line past
// 45 s. Used by Upload's Build and the Dashboard's Build. Round 9: no seconds counter (no build timer on any page); the
// spinner says it is still going. Round 10 (L2): `onStop`, given by the page only while the engine is building (never
// while the run is being saved), puts a Stop beside the line.
import { CircleStop, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "./ui";

const SLOW_AFTER_MS = 45_000;

export function BuildStatus({
  stage,
  startedAt,
  className,
  onStop,
}: {
  stage: string | null;
  startedAt: number | null;
  className?: string;
  /** Round 10 (L2): stop the build (its AbortController); null or missing: no Stop now. */
  onStop?: (() => void) | null;
}) {
  // only whether it has run long: one timeout, never a ticking clock
  const [slow, setSlow] = useState<number | null>(null);
  useEffect(() => {
    if (!startedAt) return;
    const t = setTimeout(() => setSlow(startedAt), Math.max(0, startedAt + SLOW_AFTER_MS - Date.now()));
    return () => clearTimeout(t);
  }, [startedAt]);
  if (!stage || !startedAt) return null;
  const line = (
    <p className={className ?? "small muted"} role="status" aria-live="polite">
      <LoaderCircle size={14} className="spin" aria-hidden /> {stage}
      {slow === startedAt ? " · still working: a first build warms the engine up and files its outputs" : ""}
    </p>
  );
  if (!onStop) return line;
  return (
    <div className="cluster">
      {line}
      <Button size="sm" icon={CircleStop} onClick={onStop}>
        Stop
      </Button>
    </div>
  );
}
