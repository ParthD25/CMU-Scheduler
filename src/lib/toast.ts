// In-app toasts (a build finished or failed while Erin was on another tab). Tiny store, no dependency.
import { useSyncExternalStore } from "react";

export interface Toast {
  id: number;
  tone: "ok" | "bad" | "info";
  title: string;
  text?: string;
  /** Clicking the toast's text runs this (the live toast jumps to the change) and dismisses it; Dismiss stays. */
  onClick?: () => void;
  /** Or: the toast's text is a link to this page. */
  href?: string;
}

let toasts: Toast[] = [];
let next = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

export function showToast(t: Omit<Toast, "id">, ms = 12_000): void {
  const id = next++;
  toasts = [...toasts, { ...t, id }];
  emit();
  if (ms > 0) setTimeout(() => dismissToast(id), ms);
  // the tab title flashes the news too, for a tab that is not in front
  if (typeof document !== "undefined" && document.hidden) {
    const was = document.title;
    document.title = `${t.title} · ${was}`;
    const back = () => {
      document.title = was;
      document.removeEventListener("visibilitychange", back);
    };
    document.addEventListener("visibilitychange", back);
  }
}

export function dismissToast(id: number): void {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
const EMPTY: Toast[] = [];
export const useToasts = () => useSyncExternalStore(subscribe, () => toasts, () => EMPTY);
/** The toasts on screen right now (for tests). */
export const currentToasts = (): readonly Toast[] => toasts;
