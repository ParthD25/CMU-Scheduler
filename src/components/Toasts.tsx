"use client";
import { X } from "lucide-react";
import { useGlowWatcher } from "@/lib/glow";
import { dismissToast, useToasts, type Toast } from "@/lib/toast";
import { Notice } from "./ui";

/** Bottom-right stack of short-lived notices (build finished / failed, a change by someone else). Rendered once, in
 *  each app shell; it also runs the page's changed-cell glow watcher (src/lib/glow.ts, round 6.1). A toast with an
 *  onClick or href is clickable as a whole (the live toast jumps to the change); Dismiss stays its own button. */
export function Toasts() {
  useGlowWatcher();
  const toasts = useToasts();
  if (!toasts.length) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="toast">
          <Notice
            tone={t.tone}
            title={t.onClick || t.href ? undefined : t.title}
            actions={
              <button type="button" className="btn btn--ghost btn--sm" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
                <X size={14} aria-hidden />
              </button>
            }
          >
            {t.onClick || t.href ? <ToastLink t={t} /> : t.text}
          </Notice>
        </div>
      ))}
    </div>
  );
}

function ToastLink({ t }: { t: Toast }) {
  const go = () => {
    dismissToast(t.id);
    t.onClick?.();
  };
  const body = (
    <>
      <span className="notice-title">{t.title}</span>
      {t.text && <span>{t.text}</span>}
      <span className="small muted">Click to see the change</span>
    </>
  );
  return t.href ? (
    <a className="toast-go" href={t.href} onClick={go}>
      {body}
    </a>
  ) : (
    <button type="button" className="toast-go" onClick={go}>
      {body}
    </button>
  );
}
