"use client";
// The /showcase scene's only script: one IntersectionObserver sets data-stage (1-5) from five scroll markers, and the
// sheets' leaders are measured when stage 2 begins. Everything that moves is CSS (WeekScene.module.css). Under
// reduced motion, and at 379 px and narrower, the observer never starts and the CSS lays the scene out flat.
import { useEffect, useRef, useState, type ReactNode } from "react";
import s from "./WeekScene.module.css";

/** Keep in step with the static-layout @media rule in WeekScene.module.css. */
export const STATIC_QUERY = "(prefers-reduced-motion: reduce), (max-width: 379px)";
const STAGES = 5;

export function WeekScene({ copy, children }: { copy: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const [stage, setStage] = useState(1);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const mq = matchMedia(STATIC_QUERY);
    let io: IntersectionObserver | null = null;
    const start = () => {
      io?.disconnect();
      io = null;
      if (mq.matches) return; // flat layout: nothing to drive
      // a marker is "on" while it covers the middle of the viewport; the latest wins
      io = new IntersectionObserver(
        (entries) => {
          for (const e of entries) if (e.isIntersecting) setStage(Number((e.target as HTMLElement).dataset.marker));
        },
        { rootMargin: "-50% 0px -50% 0px" },
      );
      root.querySelectorAll("[data-marker]").forEach((m) => io!.observe(m));
    };
    start();
    mq.addEventListener("change", start);
    return () => {
      io?.disconnect();
      mq.removeEventListener("change", start);
    };
  }, []);

  // stage 2: each label sits level with its sheet's corner, and its leader runs from that corner to the label
  useEffect(() => {
    const root = ref.current;
    if (stage !== 2 || !root) return;
    const measure = () => {
      const panels = root.querySelector<HTMLElement>("[data-panels]");
      if (!panels) return;
      const box = panels.getBoundingClientRect();
      // every corner is read before any label is written, so a frame lays out once
      const corners = Array.from(root.querySelectorAll<HTMLElement>("[data-anchor]"), (a) => [a.dataset.anchor, a.getBoundingClientRect()] as const);
      for (const [n, r] of corners) {
        const label = root.querySelector<HTMLElement>(`[data-label="${n}"]`);
        if (!label) continue;
        label.style.setProperty("--y", `${Math.round(r.top + r.height / 2 - box.top)}px`);
        // less the 10px gap between the leader and its label (.leader's right: calc(100% + 10px)), so the dot is on the corner
        label.style.setProperty("--len", `${Math.max(0, Math.round(box.left - 10 - (r.left + r.width / 2)))}px`);
      }
    };
    // 2026-11-14: again every frame for 800 ms, so the labels follow the rig while it turns back from stage 5 (700 ms,
    // when the scroll jumped there). One re-measure at 800 ms came after label 04 starts drawing at 520 ms, so it drew
    // at the stale corner and then jumped. A resize restarts the same 800 ms: across a breakpoint --k rescales the rig
    // over that 700 ms, and a single measure read the old scale and left the dots off their corners. One loop at a time,
    // so a drag-resize ends 800 ms after its last event.
    let frame = 0;
    const follow = () => {
      cancelAnimationFrame(frame);
      measure();
      const end = performance.now() + 800;
      frame = requestAnimationFrame(function tick(now) {
        measure();
        if (now < end) frame = requestAnimationFrame(tick);
      });
    };
    follow();
    addEventListener("resize", follow);
    return () => {
      cancelAnimationFrame(frame);
      removeEventListener("resize", follow);
    };
  }, [stage]);

  return (
    <section ref={ref} className={s.scene} data-stage={stage} aria-label="How a term is built">
      <div className={s.stage}>
        <div className={s.copy}>{copy}</div>
        <div className={s.visual} aria-hidden>
          {children}
        </div>
      </div>
      {Array.from({ length: STAGES }, (_, i) => (
        <div key={i} className={s.marker} data-marker={i + 1} style={{ top: `${i * 100}vh` }} />
      ))}
    </section>
  );
}
