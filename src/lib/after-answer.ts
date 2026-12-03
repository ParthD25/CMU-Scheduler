// Server only. Run a task once the answer has gone: next/server after() (Vercel keeps the function alive for it); under
// NODE_ENV=test the hook globalThis.__schedulerTestHooks.after (test-firestore.mjs holds the tasks until env.runAfter());
// outside a request (never on a route) it runs now, detached. `task` must never throw. One copy for every module that
// writes after the answer (round 11; it was pasted into each before).
import { after } from "next/server";

type Hooks = { after?: (task: () => Promise<void>) => void };

export function afterAnswer(task: () => Promise<void>): void {
  const hook = process.env.NODE_ENV === "test" ? (globalThis as { __schedulerTestHooks?: Hooks }).__schedulerTestHooks?.after : undefined;
  if (hook) return hook(task);
  try {
    after(task);
  } catch {
    void task();
  }
}
