// node --test src/lib/ask-width.test.mjs — 2026-10-30 (round 11): the Ask drawer can be made bigger or smaller
// (src/lib/ask-width.ts). The width stays in 360..720 and leaves the page 480px; NaN gives the default; storage that
// throws or holds garbage reads as nothing stored (the CSS default), and never breaks the drawer.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const W = await import("./ask-width.ts");

function memoryStorage(map = new Map()) {
  return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => void map.set(k, String(v)), removeItem: (k) => void map.delete(k) };
}
const throwing = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("full"); }, removeItem() { throw new Error("blocked"); } };

test("clamp: 360..720 on a wide screen, rounded; NaN gives the default", () => {
  assert.equal(W.clampAskWidth(100, 2000), 360);
  assert.equal(W.clampAskWidth(5000, 2000), 720);
  assert.equal(W.clampAskWidth(Infinity, 2000), 720);
  assert.equal(W.clampAskWidth(540.6, 2000), 541);
  assert.equal(W.clampAskWidth(NaN, 2000), 460);
});

test("clamp: the page keeps 480px of the viewport, and a narrow screen still gets a sane 360", () => {
  assert.equal(W.clampAskWidth(700, 1100), 620);
  assert.equal(W.clampAskWidth(700, 600), 360);
  assert.equal(W.clampAskWidth(700, 0), 360);
  assert.equal(W.clampAskWidth(500, NaN), 500);
});

test("read and write: a number round-trips; nothing or garbage reads as null; null forgets it", () => {
  const s = memoryStorage();
  assert.equal(W.readAskWidth(() => s), null);
  W.writeAskWidth(() => s, 540.4);
  assert.equal(s.map.get("heinz.askWidth"), "540");
  assert.equal(W.readAskWidth(() => s), 540);
  for (const junk of ["wide", "", "12px", "-400", "NaN", "Infinity", "1e9x"]) {
    s.map.set("heinz.askWidth", junk);
    assert.equal(W.readAskWidth(() => s), null, junk);
  }
  W.writeAskWidth(() => s, null);
  assert.equal(s.map.has("heinz.askWidth"), false);
  assert.equal(W.readAskWidth(() => null), null, "no storage at all");
});

test("a throwing storage never throws: null on read, the store keeps the width in memory for this tab", () => {
  assert.equal(W.readAskWidth(() => throwing), null);
  assert.doesNotThrow(() => W.writeAskWidth(() => throwing, 500));
  assert.equal(W.readAskWidth(() => { throw new Error("SecurityError"); }), null, "the getter itself throwing");
  const store = W.askWidthStore(() => throwing);
  assert.equal(store.get(2000), null);
  store.set(600);
  assert.equal(store.get(2000), 600);
});

test("the store: null until set, re-clamps at the viewport it is asked for, tells listeners, and resize/storage events", () => {
  const s = memoryStorage();
  const target = new EventTarget();
  const store = W.askWidthStore(() => s, target);
  let changes = 0;
  const off = store.subscribe(() => changes++);
  assert.equal(store.get(2000), null, "the CSS default");
  store.set(700);
  assert.equal(changes, 1);
  assert.equal(store.get(2000), 700);
  assert.equal(store.get(1000), 520, "a smaller window re-clamps without forgetting the stored width");
  target.dispatchEvent(new Event("resize"));
  assert.equal(changes, 2);
  // another tab: storage decides again
  s.map.set("heinz.askWidth", "400");
  const e = new Event("storage");
  e.key = "heinz.askWidth";
  target.dispatchEvent(e);
  assert.equal(changes, 3);
  assert.equal(store.get(2000), 400);
  const other = new Event("storage");
  other.key = "heinz.help./results";
  target.dispatchEvent(other);
  assert.equal(changes, 3, "another key is not ours");
  store.set(null);
  assert.equal(store.get(2000), null, "reset: the CSS default again");
  off();
  target.dispatchEvent(new Event("resize"));
  assert.equal(changes, 4);
});
