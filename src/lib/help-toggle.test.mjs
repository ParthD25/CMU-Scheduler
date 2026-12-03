// node --test src/lib/help-toggle.test.mjs — round 9: the help under each page title is collapsed by default behind a
// "Help" toggle and each page remembers its choice in this browser (src/lib/help-toggle.ts); storage that throws never
// breaks the toggle. Then source pins on PageHeader: the toggle, the hidden help, the step rail kept, and QA U1 (the
// default eyebrow is the term's name only).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const H = await import("./help-toggle.ts");

function memoryStorage(map = new Map()) {
  return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => void map.set(k, String(v)), removeItem: (k) => void map.delete(k) };
}

test("collapsed by default; each page remembers its own choice, in storage, and tells its listeners", () => {
  const store = memoryStorage();
  const prefs = H.helpPrefs(() => store);
  let changes = 0;
  const off = prefs.subscribe(() => changes++);
  assert.equal(prefs.isOpen("/results"), false, "collapsed by default");
  prefs.setOpen("/results", true);
  assert.equal(prefs.isOpen("/results"), true);
  assert.equal(prefs.isOpen("/review"), false, "per page");
  assert.equal(store.map.get("heinz.help./results"), "1");
  assert.equal(changes, 1);
  // a new tab (a fresh HelpPrefs) reads the same storage
  assert.equal(H.helpPrefs(() => store).isOpen("/results"), true);
  prefs.setOpen("/results", false);
  assert.equal(store.map.has("heinz.help./results"), false, "closed again: nothing stored");
  assert.equal(H.helpPrefs(() => store).isOpen("/results"), false);
  off();
  prefs.setOpen("/results", true);
  assert.equal(changes, 2, "unsubscribed");
  assert.equal(H.helpKey(""), "heinz.help./");
});

test("storage that throws (a private window, blocked site data, a full quota): no throw, and the toggle still works in the tab", () => {
  const blocked = () => {
    throw new Error("blocked");
  };
  const prefs = H.helpPrefs(blocked);
  assert.equal(prefs.isOpen("/run"), false);
  assert.doesNotThrow(() => prefs.setOpen("/run", true));
  assert.equal(prefs.isOpen("/run"), true, "kept in memory for this tab");
  const full = { getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); }, removeItem: () => undefined };
  const p2 = H.helpPrefs(() => full);
  p2.setOpen("/run", true);
  assert.equal(p2.isOpen("/run"), true);
  const odd = H.helpPrefs(() => memoryStorage(new Map([["heinz.help./run", "yes"]])));
  assert.equal(odd.isOpen("/run"), false, "only \"1\" means open");
});

test("another tab's change to a page's help: this tab drops its copy and storage decides again", () => {
  const store = memoryStorage();
  const target = new EventTarget();
  const prefs = H.helpPrefs(() => store, target);
  let changes = 0;
  prefs.subscribe(() => changes++);
  prefs.setOpen("/grid", true);
  store.map.delete("heinz.help./grid"); // the other tab closed it
  target.dispatchEvent(Object.assign(new Event("storage"), { key: "heinz.help./grid" }));
  assert.equal(prefs.isOpen("/grid"), false);
  assert.equal(changes, 2);
  target.dispatchEvent(Object.assign(new Event("storage"), { key: "heinz.idle.lastActive" }));
  assert.equal(changes, 2, "other keys are not ours");
});

test("PageHeader: a Help toggle (collapsed by default, aria-expanded) over the hidden help; the step rail stays; QA U1 eyebrow", () => {
  const ph = readFileSync(new URL("../components/PageHeader.tsx", import.meta.url), "utf8");
  assert.match(ph, /useSyncExternalStore\(subscribe, \(\) => browserHelpPrefs\(\)\.isOpen\(path\), collapsedOnServer\)/);
  assert.match(ph, /const collapsedOnServer = \(\) => false;/, "collapsed by default, and on the server");
  assert.match(ph, /aria-expanded=\{helpOpen\} aria-controls=\{helpId\} onClick=\{toggleHelp\}>\s*Help\s*<\/Button>/);
  assert.match(ph, /<div id=\{helpId\} className="ph-lede" hidden=\{!helpOpen\}>/);
  // round 11: Help on every staff page (the tour line at least); an advisor page (no AppProvider) only with its own lede
  assert.match(ph, /const tour = app !== null;\s*const hasHelp = tour \|\| !!children;/);
  assert.match(ph, /\{hasHelp && \(\s*<Button/);
  assert.match(ph, /\{tour && \([\s\S]*Take the tour/);
  assert.match(ph, /\{flowStep !== undefined && <StepRail current=\{flowStep\} \/>\}/, "the step numbers stay");
  assert.ok(!/localStorage/.test(ph), "storage only through help-toggle.ts (try/catch)");
  // QA U1: the term's name only, no programs, run or version
  assert.match(ph, /const auto = app\?\.term\?\.name \?\? null;/);
  assert.ok(!/latest schedule|Run \$\{|programsInScope|join\(" \+ "\)/.test(ph), "no programs, run or version in the default eyebrow");
  const lib = readFileSync(new URL("./help-toggle.ts", import.meta.url), "utf8");
  assert.equal(lib.match(/window\.localStorage/g)?.length, 1);
  assert.equal(lib.match(/try \{/g)?.length, 2, "every storage access is in try/catch");
});
