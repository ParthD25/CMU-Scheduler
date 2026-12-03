// node --test src/lib/show-every-class.test.mjs — 2026-11-20 (the owner: Erin does not need notes about classes no
// program uses): each list's "Show every class" switch is off by default, remembered in this browser, and keeps
// working for the tab when storage throws.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { EVERY_CLASS_KEYS, everyClassPrefs } = await import("./show-every-class.ts");

const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), m };
};

test("off by default, remembered per list, and an off switch leaves no key", () => {
  const store = memoryStorage();
  const prefs = everyClassPrefs(() => store);
  for (const list of ["calendar", "capacity", "balance", "rooms"]) assert.equal(prefs.isOn(list), false);
  prefs.setOn("capacity", true);
  assert.equal(store.m.get("classes.every.capacity"), "1");
  assert.equal(everyClassPrefs(() => store).isOn("capacity"), true, "a new page reads it back");
  assert.equal(everyClassPrefs(() => store).isOn("rooms"), false, "another list is its own");
  prefs.setOn("capacity", false);
  assert.equal(store.m.has("classes.every.capacity"), false);
  assert.deepEqual(Object.values(EVERY_CLASS_KEYS), ["classes.every.calendar", "classes.every.capacity", "classes.every.balance", "classes.every.rooms"]);
});

test("storage that throws: off to start, and the switch still works for the tab", () => {
  const boom = () => {
    throw new Error("blocked");
  };
  const prefs = everyClassPrefs(() => ({ getItem: boom, setItem: boom, removeItem: boom }));
  assert.equal(prefs.isOn("balance"), false);
  let heard = 0;
  const stop = prefs.subscribe(() => heard++);
  prefs.setOn("balance", true);
  assert.equal(prefs.isOn("balance"), true);
  assert.equal(heard, 1);
  stop();
  assert.equal(everyClassPrefs(boom).isOn("balance"), false, "no storage at all");
});

test("another tab's change is read again", () => {
  const store = memoryStorage();
  const target = new EventTarget();
  const prefs = everyClassPrefs(() => store, target);
  prefs.setOn("rooms", true);
  store.m.delete("classes.every.rooms");
  let heard = 0;
  prefs.subscribe(() => heard++);
  const e = new Event("storage");
  e.key = "classes.every.rooms";
  target.dispatchEvent(e);
  assert.equal(heard, 1);
  assert.equal(prefs.isOn("rooms"), false);
});

test("the four lists use the switch, and none filters before its loads are worked out", () => {
  const read = (...p) => readFileSync(new URL(`../app/(app)/${p.join("/")}`, import.meta.url), "utf8");
  const grid = read("grid", "page.tsx");
  assert.match(grid, /useShowEveryClass\("calendar"\)/);
  // the loads (rowOf) come from every section's report, before the calendar's classes are picked
  assert.ok(grid.indexOf("const rowOf = useMemo") < grid.indexOf('useShowEveryClass("calendar")'));
  // a class with a section in a room past its seats is always drawn, as Section balance keeps it
  assert.match(grid, /const overRoomCourses = useMemo\(\(\) => new Set\(sectionRows\.filter\(\(r\) => r\.roomEvent\)\.map\(\(r\) => r\.course\)\)/);
  assert.match(grid, /allCourses\.filter\(\(c\) => overRoomCourses\.has\(c\) \|\| isProgramCourse\(use, c\)\)/);
  assert.match(read("results", "SectionCapacity.tsx"), /useShowEveryClass\("capacity"\)/);
  assert.match(read("results", "SectionCapacity.tsx"), /filterCapacity\(all, \{ course: "", program, use: every \? null : use \}\)/);
  assert.match(read("results", "page.tsx"), /useShowEveryClass\("balance"\)/);
  assert.match(read("rooms", "page.tsx"), /useShowEveryClass\("rooms"\)/);
  assert.match(read("rooms", "page.tsx"), /flaggedSectionRows\(found, every \? null : use\)/);
});
