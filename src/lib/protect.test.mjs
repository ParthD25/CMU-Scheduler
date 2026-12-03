// node --test src/lib/protect.test.mjs — round 5 §5: screenshot deterrence. Focus-loss and capture-key blanking, the
// clipboard notice, no copy / context menu / Ctrl+P inside protected data, the watermark text and the print CSS.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const P = await import("./protect.ts");

/** An EventTarget that remembers which listeners are attached, so a test can see stop() remove every one. */
class Target extends EventTarget {
  attached = new Map(); // "type|capture" → Set of listeners
  addEventListener(type, fn, opts) {
    const key = `${type}|${opts === true || opts?.capture === true}`;
    if (!this.attached.has(key)) this.attached.set(key, new Set());
    this.attached.get(key).add(fn);
    super.addEventListener(type, fn, opts);
  }
  removeEventListener(type, fn, opts) {
    this.attached.get(`${type}|${opts === true || opts?.capture === true}`)?.delete(fn);
    super.removeEventListener(type, fn, opts);
  }
  count() {
    return [...this.attached.values()].reduce((n, set) => n + set.size, 0);
  }
}

/** A fake window + document, a fake clock for the capture-key timer, and the protection under test. */
function rig(extra = {}) {
  const win = new Target();
  const doc = new Target();
  doc.visibilityState = "visible";
  const changes = [];
  let now = 0;
  let nextId = 1;
  const timers = new Map(); // id → { fn, at }
  const clock = {
    advance(ms) {
      now += ms;
      for (const [id, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at > now || !timers.has(id)) continue;
        timers.delete(id);
        t.fn();
      }
    },
  };
  const protection = P.createProtection({
    win,
    doc,
    onChange: (b) => changes.push(b),
    setTimer: (fn, ms) => {
      timers.set(nextId, { fn, at: now + ms });
      return nextId++;
    },
    clearTimer: (id) => timers.delete(id),
    ...extra,
  });
  return { win, doc, changes, timers, clock, protection };
}

const key = (type, props) =>
  Object.assign(new Event(type, { cancelable: true }), {
    key: "",
    code: "",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...props,
  });
/** An event whose target is a fake DOM node (Node's EventTarget has no tree to bubble through). */
const fromNode = (type, node) => {
  const e = new Event(type, { cancelable: true });
  Object.defineProperty(e, "target", { value: node });
  return e;
};
/** A fake element; closest("[data-protected]") finds an ancestor only when it is inside protected data. */
const el = (inside) => ({ nodeType: 1, closest: (sel) => (sel === "[data-protected]" && inside ? {} : null) });
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("window blur blanks, focus restores; repeats don't call onChange again", () => {
  const { win, changes, protection } = rig();
  win.dispatchEvent(new Event("blur"));
  assert.deepEqual(changes, [true]);
  assert.equal(protection.blanked(), true);
  win.dispatchEvent(new Event("blur"));
  assert.deepEqual(changes, [true], "already blank");
  win.dispatchEvent(new Event("focus"));
  assert.deepEqual(changes, [true, false]);
  assert.equal(protection.blanked(), false);
});

test("visibilitychange: hidden blanks, visible restores; pagehide blanks", () => {
  const { win, doc, changes } = rig();
  doc.visibilityState = "hidden";
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(changes, [true]);
  doc.visibilityState = "visible";
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(changes, [true, false]);
  win.dispatchEvent(new Event("pagehide"));
  assert.deepEqual(changes, [true, false, true]);
});

test("a focus event while the tab is still hidden doesn't restore", () => {
  const { win, doc, changes } = rig();
  doc.visibilityState = "hidden";
  doc.dispatchEvent(new Event("visibilitychange"));
  win.dispatchEvent(new Event("focus"));
  assert.deepEqual(changes, [true]);
});

test("PrintScreen blanks for exactly SHOT_BLANK_MS (2 s), then restores", () => {
  assert.equal(P.SHOT_BLANK_MS, 2000);
  const { win, changes, clock, timers } = rig();
  const e = key("keydown", { key: "PrintScreen", code: "PrintScreen" });
  win.dispatchEvent(e);
  assert.deepEqual(changes, [true]);
  assert.equal(e.defaultPrevented, true);
  clock.advance(1999);
  assert.deepEqual(changes, [true], "still blank at 1.999 s");
  clock.advance(1);
  assert.deepEqual(changes, [true, false], "restored at 2 s");
  assert.equal(timers.size, 0);
});

test("a second capture key restarts the 2 s; focus doesn't cut a capture blank short", () => {
  const { win, changes, clock } = rig();
  win.dispatchEvent(key("keydown", { key: "PrintScreen" }));
  clock.advance(1500);
  win.dispatchEvent(key("keydown", { key: "$", code: "Digit4", metaKey: true, shiftKey: true }));
  clock.advance(1000);
  assert.deepEqual(changes, [true], "2 s from the second key, not the first");
  win.dispatchEvent(new Event("blur"));
  win.dispatchEvent(new Event("focus"));
  assert.deepEqual(changes, [true], "focus came back while the capture blank runs");
  clock.advance(1000);
  assert.deepEqual(changes, [true, false]);
});

test("the capture blank ends but focus loss keeps the data hidden", () => {
  const { win, changes, clock } = rig();
  win.dispatchEvent(key("keydown", { key: "PrintScreen" }));
  win.dispatchEvent(new Event("blur")); // the capture tool took focus
  clock.advance(2000);
  assert.deepEqual(changes, [true], "still away");
  win.dispatchEvent(new Event("focus"));
  assert.deepEqual(changes, [true, false]);
});

test("Windows: PrintScreen seen only on keyup still blanks and replaces the clipboard", async () => {
  const writes = [];
  const { win, changes } = rig({ clipboard: { writeText: async (t) => void writes.push(t) } });
  win.dispatchEvent(key("keyup", { key: "PrintScreen", code: "PrintScreen" }));
  await tick();
  assert.deepEqual(changes, [true]);
  assert.deepEqual(writes, [P.CLIPBOARD_NOTICE]);
});

test("Meta+Shift+4 blanks for 2 s and overwrites the clipboard with the notice", async () => {
  const writes = [];
  const { win, changes, clock } = rig({ clipboard: { writeText: async (t) => void writes.push(t) } });
  const e = key("keydown", { key: "$", code: "Digit4", metaKey: true, shiftKey: true });
  win.dispatchEvent(e);
  await tick();
  assert.deepEqual(changes, [true]);
  assert.equal(e.defaultPrevented, true);
  assert.deepEqual(writes, [P.CLIPBOARD_NOTICE]);
  assert.ok(P.CLIPBOARD_NOTICE.length > 0 && P.CLIPBOARD_NOTICE.length < 80);
  clock.advance(2000);
  assert.deepEqual(changes, [true, false]);
});

test("a clipboard that throws, rejects or is missing breaks nothing", async () => {
  const rejected = [];
  const onRejection = (err) => rejected.push(err);
  process.on("unhandledRejection", onRejection);
  try {
    const clipboards = [
      {
        writeText: () => {
          throw new Error("denied");
        },
      },
      { writeText: () => Promise.reject(new Error("NotAllowedError")) },
      null,
      undefined,
    ];
    for (const clipboard of clipboards) {
      const { win, changes, clock } = rig({ clipboard });
      win.dispatchEvent(key("keydown", { key: "PrintScreen" }));
      await tick();
      assert.deepEqual(changes, [true], String(clipboard));
      clock.advance(2000);
      assert.deepEqual(changes, [true, false]);
    }
    await tick();
    assert.deepEqual(rejected, [], "no unhandled rejection");
  } finally {
    process.off("unhandledRejection", onRejection);
  }
});

test("every capture combo the page can see blanks; ordinary typing and shortcuts don't", () => {
  const combos = [
    { key: "PrintScreen" },
    { code: "PrintScreen" },
    { key: "#", code: "Digit3", metaKey: true, shiftKey: true },
    { key: "4", metaKey: true, shiftKey: true }, // no code (some keyboards / browsers)
    { key: "%", code: "Digit5", metaKey: true, shiftKey: true },
    { key: "S", code: "KeyS", metaKey: true, shiftKey: true }, // Win+Shift+S as the browser sees it
    { key: "S", code: "KeyS", ctrlKey: true, shiftKey: true },
    { key: "s", ctrlKey: true, shiftKey: true },
  ];
  for (const props of combos) {
    const { win, changes } = rig();
    win.dispatchEvent(key("keydown", props));
    assert.deepEqual(changes, [true], JSON.stringify(props));
  }
  const ordinary = [
    { key: "$", code: "Digit4", shiftKey: true }, // typing "$"
    { key: "4", code: "Digit4", metaKey: true }, // Cmd+4 switches tabs
    { key: "s", code: "KeyS", ctrlKey: true }, // Ctrl+S
    { key: "$", code: "Digit4", ctrlKey: true, shiftKey: true },
    { key: "6", code: "Digit6", metaKey: true, shiftKey: true },
    { key: "a", code: "KeyA" },
  ];
  for (const props of ordinary) {
    const { win, changes } = rig();
    const e = key("keydown", props);
    win.dispatchEvent(e);
    assert.deepEqual(changes, [], JSON.stringify(props));
    assert.equal(e.defaultPrevented, false, JSON.stringify(props));
  }
});

test("Ctrl/Cmd+P is intercepted (printing is off) without blanking; a plain p is not", () => {
  for (const props of [
    { key: "p", code: "KeyP", ctrlKey: true },
    { key: "p", code: "KeyP", metaKey: true },
    { key: "P", code: "KeyP", ctrlKey: true, shiftKey: true },
  ]) {
    const { win, changes } = rig();
    const e = key("keydown", props);
    win.dispatchEvent(e);
    assert.equal(e.defaultPrevented, true, JSON.stringify(props));
    assert.deepEqual(changes, []);
  }
  const { win } = rig();
  const plain = key("keydown", { key: "p", code: "KeyP" });
  win.dispatchEvent(plain);
  assert.equal(plain.defaultPrevented, false);
});

test("copy, cut and the context menu are stopped inside protected data, not outside it", () => {
  const { doc } = rig(); // the default check: an ancestor with data-protected
  for (const type of ["copy", "cut", "contextmenu"]) {
    const inside = fromNode(type, el(true));
    doc.dispatchEvent(inside);
    assert.equal(inside.defaultPrevented, true, `${type} inside`);
    const outside = fromNode(type, el(false)); // e.g. a search box elsewhere on the page
    doc.dispatchEvent(outside);
    assert.equal(outside.defaultPrevented, false, `${type} outside`);
  }
  const text = fromNode("copy", { nodeType: 3, parentElement: el(true) }); // a text node inside the data
  doc.dispatchEvent(text);
  assert.equal(text.defaultPrevented, true);
  const noTarget = fromNode("copy", null);
  doc.dispatchEvent(noTarget);
  assert.equal(noTarget.defaultPrevented, false);
});

test("a custom isProtectedTarget is used; a selection through protected data stops copy and cut only", () => {
  const box = { nodeType: 1 };
  const { doc } = rig({ isProtectedTarget: (t) => t === box, isProtectedSelection: () => true });
  const copy = fromNode("copy", { nodeType: 1 });
  doc.dispatchEvent(copy);
  assert.equal(copy.defaultPrevented, true, "Select all, then copy");
  const menu = fromNode("contextmenu", { nodeType: 1 });
  doc.dispatchEvent(menu);
  assert.equal(menu.defaultPrevented, false, "the selection doesn't matter to the context menu");
  const menuInside = fromNode("contextmenu", box);
  doc.dispatchEvent(menuInside);
  assert.equal(menuInside.defaultPrevented, true);
});

test("inProtectedData: elements, text nodes, and things that aren't nodes", () => {
  assert.equal(P.inProtectedData(el(true)), true);
  assert.equal(P.inProtectedData(el(false)), false);
  assert.equal(P.inProtectedData({ nodeType: 3, parentElement: el(true) }), true);
  assert.equal(P.inProtectedData({ nodeType: 3, parentElement: null }), false);
  assert.equal(P.inProtectedData(null), false);
  assert.equal(P.inProtectedData(new EventTarget()), false, "window / document");
});

test("stop() removes every listener, clears the timer and lifts a blank", () => {
  const { win, doc, changes, timers, protection } = rig();
  assert.equal(win.count(), 5, "blur, focus, pagehide, keydown, keyup");
  assert.equal(doc.count(), 4, "visibilitychange, copy, cut, contextmenu");
  assert.ok(win.attached.get("keydown|true")?.size === 1, "keydown listens in the capture phase");
  win.dispatchEvent(key("keydown", { key: "PrintScreen" }));
  assert.equal(timers.size, 1);
  protection.stop();
  assert.equal(win.count(), 0);
  assert.equal(doc.count(), 0);
  assert.equal(timers.size, 0);
  assert.deepEqual(changes, [true, false], "stopping lifts the blank");
  assert.equal(protection.blanked(), false);
  win.dispatchEvent(new Event("blur"));
  const copy = fromNode("copy", el(true));
  doc.dispatchEvent(copy);
  assert.deepEqual(changes, [true, false], "nothing after stop");
  assert.equal(copy.defaultPrevented, false);
});

test("watermark: the viewer's email, the IP the server saw and the minute in New York (EDT and EST)", () => {
  const oct = P.watermarkText("ann@example.edu", "203.0.113.7", Date.UTC(2026, 9, 21, 23, 52, 30));
  assert.equal(oct, "ann@example.edu · 203.0.113.7 · Oct 21, 2026, 7:52 PM ET");
  const jan = P.watermarkText("ann@example.edu", "198.51.100.23", new Date(Date.UTC(2027, 0, 15, 17, 5)));
  assert.equal(jan, "ann@example.edu · 198.51.100.23 · Jan 15, 2027, 12:05 PM ET");
  assert.ok(!/\u202f/.test(jan), "plain spaces only");
});

test("watermark (round 6 §6): an unknown IP says 'IP unknown', never a blank", () => {
  const at = Date.UTC(2026, 9, 21, 23, 52);
  for (const ip of [null, undefined, "", "   "]) {
    assert.equal(P.watermarkText("ann@example.edu", ip, at), "ann@example.edu · IP unknown · Oct 21, 2026, 7:52 PM ET");
    assert.deepEqual(P.watermarkLines("ann@example.edu", ip, at), ["ann@example.edu · IP unknown · Oct 21, 2026, 7:52 PM ET"]);
  }
  assert.equal(P.IP_UNKNOWN, "IP unknown");
  assert.equal(P.watermarkText("ann@example.edu", "local", at), "ann@example.edu · local · Oct 21, 2026, 7:52 PM ET", "under the emulators");
});

test("watermark tile: an IPv4 (or a short IPv6) stays on one line; a long IPv6 gets a second line, in full", () => {
  const at = Date.UTC(2026, 9, 21, 23, 52);
  assert.deepEqual(P.watermarkLines("ann@example.edu", "203.0.113.255", at), ["ann@example.edu · 203.0.113.255 · Oct 21, 2026, 7:52 PM ET"]);
  assert.deepEqual(P.watermarkLines("ann@example.edu", "2001:db8::1", at), ["ann@example.edu · 2001:db8::1 · Oct 21, 2026, 7:52 PM ET"]);
  const long = "2001:0db8:85a3:0000:0000:8a2e:0370:7334";
  assert.deepEqual(P.watermarkLines("ann@example.edu", long, at), ["ann@example.edu · Oct 21, 2026, 7:52 PM ET", long]);
  assert.ok(long.length > P.WATERMARK_IP_INLINE_MAX && "255.255.255.255".length <= P.WATERMARK_IP_INLINE_MAX);
  // the component draws one <tspan> per line of watermarkLines (so the second line is really in the tile)
  const tsx = readFileSync(new URL("../components/ProtectedData.tsx", import.meta.url), "utf8");
  assert.match(tsx, /watermarkLines\(email, ip, minute\)/);
  assert.match(tsx, /lines\.map\(\(l, i\) => `<tspan/);
});

test("the notices and the one line of help say what they should", () => {
  assert.equal(P.PRINT_OFF_NOTICE, "Printing is turned off for your access");
  assert.equal(P.HIDDEN_NOTICE, "Hidden while this window isn't active");
  assert.equal(P.UNCONFIRMED_NOTICE, "Can't confirm your access right now");
  const help = P.PROTECTION_HELP;
  assert.ok(!help.includes("\n"), "one line");
  assert.ok(help.length < 520, `short (${help.length})`);
  for (const part of ["Cmd+Shift+3", "phone photos", "screen recorders", "browser tools", "watermark", "server"]) {
    assert.ok(help.includes(part), part);
  }
  // round 6 §6: the two honest-limit clauses
  for (const part of ["DRM", "FLAG_SECURE", "don't work for web pages", "traceability, not prevention", "network address"]) {
    assert.ok(help.includes(part), part);
  }
});

test("round 6 §7: protected data blanks with its own notice while the access can't be confirmed", () => {
  const tsx = readFileSync(new URL("../components/ProtectedData.tsx", import.meta.url), "utf8");
  assert.match(tsx, /const hidden = active && \(blanked \|\| unconfirmed\)/, "only for someone without downloads (active)");
  assert.match(tsx, /unconfirmed \? UNCONFIRMED_NOTICE : HIDDEN_NOTICE/);
});

/** The rules inside the first `@media print { … }` block (or outside every @media block), as [selectors, body]. */
function cssRules(css, { print }) {
  const at = css.indexOf("@media print");
  let text = css;
  if (print) {
    assert.ok(at >= 0, "has an @media print block");
    let depth = 0;
    const open = css.indexOf("{", at);
    let end = open;
    for (let i = open; i < css.length; i++) {
      if (css[i] === "{") depth++;
      if (css[i] === "}" && --depth === 0) {
        end = i;
        break;
      }
    }
    text = css.slice(open + 1, end);
  } else {
    text = css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, "");
  }
  text = text.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].split(",").map((x) => x.trim()), m[2]]);
}
const declares = (rules, selector, prop, value) =>
  rules.some(([sels, body]) => sels.includes(selector) && new RegExp(`${prop}\\s*:\\s*${value}\\b`).test(body));

test("print CSS hides the protected data and prints the one-line notice instead", () => {
  const css = readFileSync(new URL("../components/ProtectedData.module.css", import.meta.url), "utf8");
  const print = cssRules(css, { print: true });
  for (const sel of [".content", ".blank", ".watermark"]) assert.ok(declares(print, sel, "display", "none"), sel);
  assert.ok(declares(print, ".printNotice", "display", "block"), "the notice prints");
  const screen = cssRules(css, { print: false });
  assert.ok(declares(screen, ".printNotice", "display", "none"), "the notice is print-only");
  assert.ok(declares(screen, ".protected", "user-select", "none"));
  assert.ok(declares(screen, ".watermark", "pointer-events", "none"));
  assert.ok(declares(screen, ".contentHidden", "visibility", "hidden"));
  assert.ok(declares(screen, ".passthrough", "display", "contents"));

  // ...and the component puts the children in that container and the notice in that paragraph.
  const tsx = readFileSync(new URL("../components/ProtectedData.tsx", import.meta.url), "utf8");
  assert.match(tsx, /const inner = active \? \(hidden \? `\$\{s\.content\} \$\{s\.contentHidden\}` : s\.content\)/);
  assert.match(tsx, /<div className=\{inner\}[^>]*>\s*\{children\}\s*<\/div>/);
  assert.match(tsx, /data-protected=\{active \? "" : undefined\}/);
  assert.match(tsx, /<p className=\{s\.printNotice\}>\{PRINT_OFF_NOTICE\}<\/p>/);
  assert.match(tsx, /<p className=\{s\.blankNotice\}>\{unconfirmed \? UNCONFIRMED_NOTICE : HIDDEN_NOTICE\}<\/p>/);
});
