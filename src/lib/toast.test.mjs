// node --test src/lib/toast.test.mjs — the toast store, and (round 6.1 fix 3) a toast that can be clicked.
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import "./ts-resolve.mjs";

const { showToast, dismissToast, currentToasts } = await import("./toast.ts");
const snapshot = { get: currentToasts };

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

test("a toast keeps its click handler and link, and goes when dismissed or after its time", () => {
  const onClick = mock.fn();
  const before = snapshot.get().length;
  showToast({ tone: "info", title: "Ada Advisor (BIDA) moved x00000003 95-703 B → C · just now", onClick }, 12_000);
  showToast({ tone: "ok", title: "Build finished", href: "/results" }, 0);
  const list = snapshot.get();
  assert.equal(list.length, before + 2);
  const live = list.find((t) => t.onClick === onClick);
  assert.ok(live, "the live toast carries onClick");
  assert.equal(list.find((t) => t.href === "/results")?.title, "Build finished");
  live.onClick();
  assert.equal(onClick.mock.callCount(), 1);
  mock.timers.tick(12_000);
  assert.equal(snapshot.get().some((t) => t.id === live.id), false, "gone after 12 s");
  const kept = snapshot.get().find((t) => t.href === "/results");
  assert.ok(kept, "ms = 0 stays until dismissed");
  dismissToast(kept.id);
  assert.equal(snapshot.get().some((t) => t.id === kept.id), false);
});
