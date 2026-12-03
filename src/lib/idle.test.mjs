// node --test src/lib/idle.test.mjs — security T1.3: idle sign-out after 60 minutes (2026-11-05; round 9 had 15) with no input in
// any scheduler tab of the browser, a warning 2 minutes before (at 13) with "Stay signed in", through the shell's one
// sign-out path; a save in flight holds it 2 minutes at most. The times below come from the module's constants (IDLE,
// WARN_AT, GRACE), pinned once. The state machine and the controller run under node:test's mock timers (setInterval and
// Date); two controllers sharing one in-memory store stand in for two tabs of one browser. Then source pins: AppShell
// and AdvisorShell (round 9, QA S1) each render the warning once, it signs out through the shell's signOut, every write
// request holds the sign-out while it runs, and the sign-in page says why. Synthetic times only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "./ts-resolve.mjs";

const I = await import("./idle.ts");
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (p) => readFileSync(`${ROOT}${p}`, "utf8");

const MIN = 60_000;
/** Minutes: the sign-out, the warning, when the warning starts and the longest a save holds the sign-out. */
const IDLE = I.IDLE_MS / MIN;
const WARN = I.WARN_MS / MIN;
const WARN_AT = IDLE - WARN;
const GRACE = I.BUSY_GRACE_MS / MIN;
const T0 = Date.UTC(2026, 9, 26, 14, 0, 0); // Oct 26, 2026, 10:00 AM ET

/** One browser's localStorage, shared by the "tabs" (controllers) given it. */
function memoryStore(map = new Map()) {
  return { map, ok: true, get: (k) => map.get(k) ?? null, set: (k, v) => void map.set(k, v), remove: (k) => void map.delete(k) };
}
/** A tab: its own window (EventTarget), the shared store, and what it showed and did. `more` goes to watchIdle as is. */
function tab(store, { busy = () => false, now, ...more } = {}) {
  const target = new EventTarget();
  const doc = new EventTarget();
  const seen = { views: [], signOuts: 0 };
  const w = I.watchIdle({ store, target, doc, busy, now, ...more, onView: (v) => seen.views.push(v), onSignOut: () => seen.signOuts++ });
  return {
    w,
    seen,
    input: (type = "keydown") => target.dispatchEvent(new Event(type)),
    /** what the browser does in the OTHER tabs when one writes the stamp */
    storageEvent: (key = I.ACTIVITY_KEY) => target.dispatchEvent(Object.assign(new Event("storage"), { key })),
    phase: () => seen.views.at(-1)?.phase,
  };
}
const fake = (t) => t.mock.timers.enable({ apis: ["setInterval", "Date"], now: T0 });
const at = (t, minutes) => t.mock.timers.tick(minutes * MIN - (Date.now() - T0)); // advance the clock TO T0 + minutes

test("the state machine: active, the warning from 58 minutes, sign-out at 60; a save holds it at most 2 minutes more", () => {
  // 2026-11-05 (the scheduling lead's request; round 9 had 15): 60 minutes, the warning 2 minutes before, a hold of at most 2
  assert.deepEqual([I.IDLE_MS, I.WARN_MS, I.BUSY_GRACE_MS].map((ms) => ms / MIN), [60, 2, 2]);
  assert.deepEqual([IDLE, WARN_AT, GRACE, I.IDLE_MINUTES], [60, 58, 2, 60]);
  const v = (min, busy = false) => I.idleView(T0, T0 + min * MIN, busy);
  assert.deepEqual(v(0), { phase: "active", signOutAt: T0 + IDLE * MIN, msLeft: IDLE * MIN });
  assert.equal(v(WARN_AT - 0.01).phase, "active");
  assert.deepEqual(v(WARN_AT), { phase: "warn", signOutAt: T0 + IDLE * MIN, msLeft: WARN * MIN });
  assert.deepEqual(v(IDLE - 0.5), { phase: "warn", signOutAt: T0 + IDLE * MIN, msLeft: 0.5 * MIN });
  assert.deepEqual(v(IDLE), { phase: "signout", signOutAt: T0 + IDLE * MIN, msLeft: 0 });
  assert.equal(v(IDLE, true).phase, "busy", "a save in flight holds the sign-out");
  assert.equal(v(IDLE + GRACE - 0.01, true).phase, "busy");
  assert.equal(v(IDLE + GRACE, true).phase, "signout", "never more than 2 minutes past the deadline");
  assert.equal(v(IDLE - 1, true).phase, "warn", "before the deadline a save changes nothing");
});

test("stamps: plain numbers only; one far ahead is ignored and one just ahead counts as now; where a tab starts counting", () => {
  const now = T0;
  assert.equal(I.parseStamp(String(T0 - MIN), now), T0 - MIN);
  assert.equal(I.parseStamp(` ${T0} `, now), T0);
  assert.equal(I.parseStamp(String(T0 + 30_000), now), T0, "another tab's clock read a moment later");
  assert.equal(I.parseStamp(String(T0 + 2 * MIN), now), null, "never postpones the deadline");
  for (const bad of [null, undefined, "", "abc", "-5", "1e12", "12.5", "9".repeat(17)]) assert.equal(I.parseStamp(bad, now), null, String(bad));
  const start = (o) => I.startingActivity({ raw: null, now, storageOk: true, ...o });
  assert.equal(start({ storageOk: false, raw: String(T0 - 120 * MIN) }), now, "storage blocked: the load counts");
  assert.equal(start({}), now, "no stamp yet (the first load with this feature): the load counts");
  assert.equal(start({ raw: String(T0 - 2 * MIN) }), T0 - 2 * MIN, "the stamp: this browser's newest input, a sign-in here included");
  assert.equal(start({ raw: String(T0 - 120 * MIN) }), T0 - 120 * MIN, "a restored tab of an idle session: the load is not input");
  assert.equal(start({ raw: String(T0 + 30_000) }), now, "a stamp just ahead counts as now");
  assert.equal(start({ raw: String(T0 + 3 * 60 * MIN) }), -Infinity, "one far ahead vouches for no input, and isn't 'no stamp'");
  assert.equal(start({ raw: "soon" }), -Infinity, "nor does one that isn't a time");
  const s = memoryStore(new Map([[I.ACTIVITY_KEY, String(T0 - 120 * MIN)]]));
  I.markSignedIn(s, T0);
  assert.equal(s.get(I.ACTIVITY_KEY), String(T0), "a sign-in on this browser's sign-in page is stamped as input");
});

test("the sign-in page's sentence for 10 minutes after an idle sign-out; the countdown text", () => {
  assert.equal(I.idleNotice(String(T0 - 9 * MIN), T0), "You were signed out after 60 minutes without activity. Sign in again to continue.");
  assert.equal(I.idleNotice(String(T0 - 10 * MIN), T0), null);
  assert.equal(I.idleNotice(null, T0), null);
  assert.equal(I.idleNotice("soon", T0), null);
  assert.deepEqual([5 * MIN, 4 * MIN + 5_000, 1, 0, -3].map(I.countdownShort), ["5:00", "4:05", "0:01", "0:00", "0:00"]);
});

test("one tab, no input: the warning at 13 minutes counts down each second, then one sign-out at 15 with the stamp", (t) => {
  fake(t);
  const store = memoryStore();
  const a = tab(store);
  assert.equal(a.phase(), "active");
  assert.equal(store.get(I.ACTIVITY_KEY), String(T0), "the load is stamped for the other tabs (no stamp yet)");
  at(t, WARN_AT - 1);
  assert.equal(a.seen.views.length, 1, "nothing new while active");
  at(t, WARN_AT);
  assert.deepEqual(a.seen.views.at(-1), { phase: "warn", signOutAt: T0 + IDLE * MIN, msLeft: WARN * MIN });
  for (let s = 0; s < 60; s++) t.mock.timers.tick(1_000); // second by second (one long tick sees only its end time)
  assert.equal(a.seen.views.length, 2 + 60, "one view per second of the countdown");
  assert.equal(a.seen.views.at(-1).msLeft, (WARN - 1) * MIN);
  assert.equal(a.seen.signOuts, 0);
  at(t, IDLE);
  assert.equal(a.seen.signOuts, 1);
  assert.equal(a.phase(), "signout");
  assert.equal(store.get(I.SIGNED_OUT_KEY), String(T0 + IDLE * MIN), "the sign-in page's sentence");
  at(t, IDLE + 15);
  assert.equal(a.seen.signOuts, 1, "once");
  a.input();
  assert.equal(a.seen.signOuts, 1, "and input afterwards does nothing");
});

test("input before the warning moves the deadline; Stay signed in closes the warning and is stamped at once", (t) => {
  fake(t);
  const store = memoryStore();
  const a = tab(store);
  const moved = 5; // input at 5 minutes
  at(t, moved);
  a.input("pointermove");
  at(t, moved + WARN_AT - 1);
  assert.equal(a.phase(), "active", "5 + 13 is the new warning time");
  assert.equal(store.get(I.ACTIVITY_KEY), String(T0 + moved * MIN), "flushed by the next tick");
  at(t, moved + WARN_AT);
  assert.equal(a.phase(), "warn");
  a.w.stay();
  const stayed = moved + WARN_AT;
  assert.equal(a.phase(), "active", "closed at once, not at the next tick");
  assert.equal(store.get(I.ACTIVITY_KEY), String(T0 + stayed * MIN), "Stay signed in is stamped at once (the other tabs' warnings close)");
  at(t, stayed + IDLE - 1);
  assert.equal(a.phase(), "warn");
  assert.equal(a.seen.signOuts, 0);
  at(t, stayed + IDLE);
  assert.equal(a.seen.signOuts, 1);
});

/** The warning as IdleSignOut renders it: open while the phase is warn or busy, its buttons there only while it is open
 *  (Stay signed in not while waiting for a save). As in the browser, every input reaches the tab's window capture
 *  listeners (watchIdle) first, and the dialog only after, if it is still open. Keyboard: focus starts on the first
 *  button, Tab moves between them, Enter or Space presses the focused one (a button's click), Esc is the dialog's
 *  cancel (Stay signed in; nothing while waiting). Sign out now calls AppProvider's signOut, counted in `signOuts`. */
function warningDialog(a) {
  const seen = { signOuts: 0 };
  const open = () => a.phase() === "warn" || a.phase() === "busy";
  const waiting = () => a.phase() === "busy";
  const buttons = () => (!open() ? [] : waiting() ? ["Sign out now"] : ["Stay signed in", "Sign out now"]);
  let focus = null;
  const focused = () => (buttons().includes(focus) ? focus : buttons()[0]);
  /** a button's click; true when it landed on a button that is still there */
  const press = (name) => {
    if (!buttons().includes(name)) return false;
    if (name === "Stay signed in") a.w.stay();
    else seen.signOuts++;
    return true;
  };
  return {
    seen,
    open,
    buttons,
    focused,
    /** the pointer moves to the button, presses and lets go */
    click(name) {
      a.input("pointermove");
      a.input("pointerdown");
      return press(name);
    },
    touch(name) {
      a.input("touchstart");
      return press(name);
    },
    key(k) {
      a.input("keydown");
      if (!open()) return false;
      const on = focused();
      if (k === "Tab") focus = buttons()[(buttons().indexOf(on) + 1) % buttons().length];
      else if (k === "Enter" || k === " ") return press(on);
      else if (k === "Escape" && !waiting()) a.w.stay();
      return true;
    },
  };
}

test("the warning's buttons work by mouse, touch and keyboard: input on the dialog doesn't count, so it can't close it first", (t) => {
  fake(t);
  /** a tab 13.5 minutes idle, showing the warning (1.5 minutes left) */
  const warned = () => {
    const store = memoryStore();
    const a = tab(store);
    t.mock.timers.tick((WARN_AT + 0.5) * MIN);
    assert.equal(a.phase(), "warn");
    return { a, d: warningDialog(a), store };
  };

  // the repro: the pointer's travel and press were input, closed the warning and unmounted Sign out now before its click
  let { a, d, store } = warned();
  assert.deepEqual(d.buttons(), ["Stay signed in", "Sign out now"]);
  assert.equal(d.click("Sign out now"), true, "the click lands");
  assert.equal(d.seen.signOuts, 1);
  ({ a, d } = warned());
  assert.equal(d.touch("Sign out now"), true, "touch");
  assert.equal(d.seen.signOuts, 1);

  // keyboard: Tab from Stay signed in reaches Sign out now (the repro: Tab closed the dialog); Enter and Space press it
  ({ a, d } = warned());
  assert.equal(d.focused(), "Stay signed in");
  assert.equal(d.key("Tab"), true, "Tab is a keydown: the dialog stays open");
  assert.equal(d.focused(), "Sign out now");
  d.key("Enter");
  assert.equal(d.seen.signOuts, 1, "Enter on Sign out now");
  ({ a, d } = warned());
  d.key("Tab");
  d.key("Tab");
  assert.equal(d.focused(), "Stay signed in", "Tab goes round the two buttons");
  d.key("Tab");
  d.key(" ");
  assert.equal(d.seen.signOuts, 1, "Space on Sign out now");

  // Stay signed in, by Enter, Space, Esc or a click: closes the warning and is stamped at once
  for (const how of ["Enter", " ", "Escape", "click"]) {
    ({ a, d, store } = warned());
    if (how === "click") d.click("Stay signed in");
    else d.key(how);
    assert.equal(a.phase(), "active", `Stay signed in by ${JSON.stringify(how)}`);
    assert.equal(d.open(), false);
    assert.equal(d.seen.signOuts, 0);
    assert.equal(store.get(I.ACTIVITY_KEY), String(Date.now()));
  }

  // input on the dialog that is no choice: the warning stays, the deadline doesn't move, and at 15 minutes it signs out
  ({ a, d, store } = warned());
  const stamp = store.get(I.ACTIVITY_KEY);
  for (const type of I.ACTIVITY_EVENTS) a.input(type);
  assert.equal(a.phase(), "warn");
  t.mock.timers.tick(MIN);
  assert.equal(store.get(I.ACTIVITY_KEY), stamp, "not stamped either");
  assert.equal(a.seen.signOuts, 0);
  t.mock.timers.tick(0.5 * MIN);
  assert.equal(a.seen.signOuts, 1, "no choice made: the sign-out at 15 minutes");

  // waiting for a save past the deadline: only Sign out now, focused; Esc and other input change nothing
  const b = tab(memoryStore(), { busy: () => true });
  t.mock.timers.tick(IDLE * MIN);
  assert.equal(b.phase(), "busy");
  const w = warningDialog(b);
  assert.deepEqual(w.buttons(), ["Sign out now"]);
  w.key("Escape");
  w.key("Tab");
  assert.equal(b.phase(), "busy");
  assert.equal(w.focused(), "Sign out now");
  assert.equal(w.click("Sign out now"), true);
  assert.equal(w.seen.signOuts, 1);
});

test("input after the deadline never revives the session (a laptop opened after a night, timers asleep)", (t) => {
  fake(t);
  let clock = T0;
  const store = memoryStore();
  const a = tab(store, { now: () => clock });
  clock = T0 + 8 * 60 * MIN; // eight hours later, no tick ran
  a.input("keydown");
  assert.equal(a.seen.signOuts, 1, "the deadline is checked before the key counts");
  assert.equal(store.get(I.ACTIVITY_KEY), String(T0), "the late key was not stamped");
  // the same with the tab coming back: visibilitychange and focus check at once
  clock = T0;
  const b = tab(memoryStore(), { now: () => clock });
  clock = T0 + (IDLE + 1) * MIN;
  b.w.check();
  assert.equal(b.seen.signOuts, 1);
});

test("a restored tab whose session went idle signs out at once; a fresh sign-in on this browser after an old stamp does not", (t) => {
  fake(t);
  const old = memoryStore(new Map([[I.ACTIVITY_KEY, String(T0 - 16 * 60 * MIN)]]));
  const restored = tab(old);
  assert.equal(restored.seen.signOuts, 1, "16 hours since the last input: out before anything is used");
  const store = memoryStore(new Map([[I.ACTIVITY_KEY, String(T0 - 16 * 60 * MIN)], [I.SIGNED_OUT_KEY, String(T0 - 2 * MIN)]]));
  I.markSignedIn(store, T0 - MIN); // the sign-in page, a minute before the app's first page has loaded
  const fresh = tab(store);
  assert.equal(fresh.seen.signOuts, 0);
  assert.equal(fresh.phase(), "active");
  assert.equal(store.get(I.ACTIVITY_KEY), String(T0 - MIN), "the sign-in is the stamp the other tabs see");
  assert.equal(store.get(I.SIGNED_OUT_KEY), null, "signed in again: the sign-in page's sentence is history");
  at(t, WARN_AT);
  assert.equal(fresh.phase(), "warn", "15 minutes from the sign-in (a minute before the load), not from the page load");
});

test("a restored idle tab isn't revived by a sign-in of the same account on another device: activity is this browser's own", (t) => {
  fake(t);
  // The repro: this browser's last input was 14 hours ago (an office PC closed at 5 pm, the session kept); the account
  // signed in on a laptop at home 20 minutes ago. IdleSignOut used to pass Firebase's lastSignInTime as signedInAt,
  // which Firebase refreshes on every page load from the account's latest sign-in on any device; the tab came back
  // active, with full staff access.
  const store = memoryStore(new Map([[I.ACTIVITY_KEY, String(T0 - 14 * 60 * MIN)]]));
  const restored = tab(store, { signedInAt: T0 - 20 * MIN });
  assert.deepEqual(restored.seen.views.map((v) => v.phase), ["signout"]);
  assert.equal(restored.seen.signOuts, 1);
  assert.equal(store.get(I.ACTIVITY_KEY), String(T0 - 14 * 60 * MIN), "nothing from the other device was stamped");
  // the same office PC: someone signs in on its own sign-in page, which is input here
  const again = memoryStore(new Map([[I.ACTIVITY_KEY, String(T0 - 14 * 60 * MIN)]]));
  I.markSignedIn(again, Date.now());
  const signedIn = tab(again);
  assert.deepEqual(signedIn.seen.views.map((v) => v.phase), ["active"]);
  at(t, WARN_AT - 1);
  assert.equal(signedIn.phase(), "active");
  at(t, IDLE);
  assert.equal(signedIn.seen.signOuts, 1, "and 15 minutes later with no input, out");
});

test("a browser clock far ahead never locks anyone out: a fresh sign-in stays in, every time, for the full 15 minutes", (t) => {
  fake(t);
  // fast by much more than the idle time, just past it, inside the warning window, and by half of it
  for (const fastBy of [120, IDLE + 1, WARN_AT + 1, Math.floor(IDLE / 2)]) {
    const browser = () => Date.now() + fastBy * MIN; // this browser's clock; Date.now() stands for real (server) time
    // a stamp left from yesterday's session in this browser (signing out doesn't clear it)
    const store = memoryStore(new Map([[I.ACTIVITY_KEY, String(browser() - 24 * 60 * MIN)]]));
    for (let attempt = 1; attempt <= 3; attempt++) {
      t.mock.timers.tick(2 * MIN);
      // The repro: the sign-in's time came in server time (lastSignInTime, passed in as before), 2 hours behind this
      // clock, so every sign-in was signed out at once. The sign-in page now stamps it with this browser's clock.
      I.markSignedIn(store, browser());
      const a = tab(store, { now: browser, signedInAt: Date.now() });
      assert.deepEqual(a.seen.views.map((v) => v.phase), ["active"], `${fastBy} min fast, sign-in #${attempt}`);
      assert.equal(a.seen.signOuts, 0);
      assert.equal(store.get(I.SIGNED_OUT_KEY), null);
      assert.equal(Number(store.get(I.ACTIVITY_KEY)), browser(), "the stamp is the sign-in, by this clock");
      a.w.stop();
    }
    // nor does the skew shorten the first idle window after a sign-in
    I.markSignedIn(store, browser());
    const a = tab(store, { now: browser });
    t.mock.timers.tick((WARN_AT - 1) * MIN);
    assert.equal(a.phase(), "active", `${fastBy} min fast: no warning before 13 minutes`);
    t.mock.timers.tick(MIN);
    assert.equal(a.phase(), "warn");
    t.mock.timers.tick(WARN * MIN);
    assert.equal(a.seen.signOuts, 1);
  }
});

test("the clock goes back while tabs are open: a tab's own input ahead counts as now, and input replaces the stamp left ahead", (t) => {
  fake(t);
  let fastBy = 120 * MIN; // until the clock is corrected
  const clock = () => Date.now() + fastBy;
  const store = memoryStore();
  const a = tab(store, { now: clock }); // the tab being worked in
  const b = tab(store, { now: clock }); // another tab of the browser
  at(t, 10);
  a.input();
  t.mock.timers.tick(1_000);
  assert.equal(store.get(I.ACTIVITY_KEY), String(T0 + 130 * MIN), "stamped by the fast clock");
  fastBy = 0; // corrected: that stamp is now 2 hours ahead, which no tab trusts
  t.mock.timers.tick(1_000);
  assert.equal(store.get(I.ACTIVITY_KEY), String(Date.now()), "A's input ahead counts as now, and is stamped again as now");
  // working in A: an input every 10 minutes (inside the 13 before the warning), for two hours
  let last = 10;
  for (let m = 20; m <= 130; m += 10) {
    last = m;
    at(t, m);
    a.input(); // working in A: before, nothing A did was stamped until its clock passed the stamp left ahead
    t.mock.timers.tick(1_000);
    assert.equal(store.get(I.ACTIVITY_KEY), String(T0 + m * MIN), `A's input at ${m} minutes is stamped`);
    assert.deepEqual([a.phase(), b.phase()], ["active", "active"], `B counts from it (${m} minutes)`);
  }
  assert.deepEqual([a.seen.signOuts, b.seen.signOuts], [0, 0], "no one working is signed out");
  at(t, last + IDLE);
  assert.deepEqual([a.seen.signOuts, b.seen.signOuts], [1, 1], "15 minutes after the last input");

  // a tab alone: its last input, stamped by the fast clock, counts from when the clock went back, not 2 hours later
  const back = last + IDLE; // minutes; the clock goes back 2 seconds later
  fastBy = 120 * MIN;
  const c = tab(memoryStore(), { now: clock });
  c.input();
  t.mock.timers.tick(1_000);
  fastBy = 0;
  t.mock.timers.tick(1_000);
  at(t, back + WARN_AT);
  assert.equal(c.phase(), "active");
  at(t, back + WARN_AT + 1);
  assert.equal(c.phase(), "warn", "13 minutes after the clock went back");
  at(t, back + IDLE + 1);
  assert.equal(c.seen.signOuts, 1);
});

test("a stamp from the future is never trusted: a restored tab with one signs out at once, and a sign-in replaces it", (t) => {
  fake(t);
  // written while this browser's clock was 3 hours fast; then the browser was closed and the clock corrected
  const store = memoryStore(new Map([[I.ACTIVITY_KEY, String(T0 + 3 * 60 * MIN)]]));
  const restored = tab(store);
  assert.deepEqual(restored.seen.views.map((v) => v.phase), ["signout"], "no input it can vouch for, and not a first load either");
  assert.equal(restored.seen.signOuts, 1);
  I.markSignedIn(store, Date.now());
  assert.equal(store.get(I.ACTIVITY_KEY), String(T0), "the sign-in replaces the stamp ahead");
  const fresh = tab(store);
  assert.equal(fresh.phase(), "active");
  at(t, WARN_AT - 1);
  assert.equal(fresh.phase(), "active");
  at(t, WARN_AT);
  assert.equal(fresh.phase(), "warn", "15 minutes from the sign-in, not from 3 hours ahead");
});

test("a fresh sign-in is never outrun by a stale stamp: not when the write fails, nor by another tab's older input", (t) => {
  fake(t);
  // a full quota: writes fail, removing works; the stale stamp is from a session that went idle
  const data = new Map([[I.ACTIVITY_KEY, String(T0 - 14 * 60 * MIN)]]);
  const localStorage = {
    getItem: (k) => data.get(k) ?? null,
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: (k) => void data.delete(k),
  };
  const g = globalThis;
  const had = Object.getOwnPropertyDescriptor(g, "window");
  Object.defineProperty(g, "window", { configurable: true, value: { localStorage } });
  try {
    I.markSignedIn(I.browserStore(), Date.now());
    assert.equal(data.has(I.ACTIVITY_KEY), false, "the stale stamp is gone");
    const a = tab(I.browserStore());
    assert.deepEqual(a.seen.views.map((v) => v.phase), ["active"], "no stamp: the load counts (before: out at once, every sign-in)");
    a.w.stop();
  } finally {
    if (had) Object.defineProperty(g, "window", had);
    else delete g.window;
  }
  // a tab's input from just before a sign-in in another tab, not stamped yet, doesn't replace the sign-in's stamp
  const store = memoryStore();
  const b = tab(store);
  at(t, 10);
  b.input(); // stamped at b's next tick, a second from now
  t.mock.timers.tick(500);
  I.markSignedIn(store, Date.now());
  t.mock.timers.tick(500);
  assert.equal(store.get(I.ACTIVITY_KEY), String(T0 + 10 * MIN + 500), "the newer stamp stays");
});

test("a save in flight holds the sign-out and it happens right after the save ends; a hung save holds it 2 minutes at most", (t) => {
  fake(t);
  let busy = true;
  const a = tab(memoryStore(), { busy: () => busy });
  at(t, IDLE);
  assert.equal(a.phase(), "busy");
  assert.equal(a.seen.signOuts, 0);
  a.input("keydown");
  assert.equal(a.phase(), "busy", "past the deadline, input doesn't revive it");
  at(t, IDLE + 1);
  busy = false;
  t.mock.timers.tick(1_000);
  assert.equal(a.seen.signOuts, 1, "the next tick after the save ends");
  busy = true;
  const b = tab(memoryStore(), { busy: () => busy });
  const born = (Date.now() - T0) / MIN;
  at(t, born + IDLE);
  assert.equal(b.phase(), "busy");
  at(t, born + IDLE + GRACE - 0.01);
  assert.equal(b.seen.signOuts, 0);
  at(t, born + IDLE + GRACE);
  assert.equal(b.seen.signOuts, 1, "a hung request can't keep a tab signed in");
});

test("cross-tab: input in another tab keeps this one in; Stay signed in there closes the warning here at once", (t) => {
  fake(t);
  const store = memoryStore(); // one browser
  const a = tab(store);
  const b = tab(store);
  const inB = WARN_AT - 3; // minutes
  at(t, inB);
  b.input("pointerdown"); // working in tab B
  at(t, WARN_AT);
  assert.equal(a.phase(), "active", "A counts from B's input");
  at(t, inB + WARN_AT - 1);
  assert.equal(a.phase(), "active");
  at(t, inB + WARN_AT);
  assert.deepEqual([a.phase(), b.phase()], ["warn", "warn"], "both warn together");
  b.w.stay();
  const stayed = inB + WARN_AT;
  assert.equal(b.phase(), "active");
  a.storageEvent(); // the browser tells A that B wrote the stamp
  assert.equal(a.phase(), "active", "A's warning closed without waiting for a tick");
  a.storageEvent("heinz.termSecret.x");
  at(t, stayed + IDLE - 1);
  assert.deepEqual([a.seen.signOuts, b.seen.signOuts], [0, 0]);
  at(t, stayed + IDLE);
  assert.deepEqual([a.seen.signOuts, b.seen.signOuts], [1, 1], "both reach the deadline (the first sign-out signs every tab out anyway)");
});

test("cross-tab: a stamp from a far-off clock never keeps a tab in; a stopped tab no longer listens", (t) => {
  fake(t);
  const store = memoryStore();
  const a = tab(store);
  store.set(I.ACTIVITY_KEY, String(T0 + 24 * 60 * MIN)); // a value no tab wrote at this time
  t.mock.timers.tick(1_000);
  assert.equal(store.get(I.ACTIVITY_KEY), String(T0), "replaced at the next tick by this tab's real (older) input");
  at(t, IDLE);
  assert.equal(a.seen.signOuts, 1);
  const b = tab(memoryStore());
  b.w.stop();
  at(t, 200);
  b.input();
  assert.equal(b.seen.signOuts, 0, "unmounted (signed out elsewhere): nothing runs");
});

test("storage blocked: no throw, the tab counts its own input; browserStore wraps every access in try/catch", (t) => {
  fake(t);
  // a window whose localStorage throws on access (a private window, blocked site data)
  const g = globalThis;
  const had = Object.getOwnPropertyDescriptor(g, "window");
  Object.defineProperty(g, "window", { configurable: true, value: { get localStorage() { throw new Error("blocked"); } } });
  try {
    const s = I.browserStore();
    assert.equal(s.get(I.ACTIVITY_KEY), null);
    assert.equal(s.ok, false);
    assert.doesNotThrow(() => s.set(I.ACTIVITY_KEY, "1"));
    assert.doesNotThrow(() => s.remove(I.ACTIVITY_KEY));
    const a = tab(s);
    at(t, 5);
    a.input();
    at(t, 5 + WARN_AT - 1);
    assert.equal(a.phase(), "active");
    at(t, 5 + IDLE);
    assert.equal(a.seen.signOuts, 1);
  } finally {
    if (had) Object.defineProperty(g, "window", had);
    else delete g.window;
  }
});

test("busy: a write in flight until it settles, resolved or rejected", async () => {
  assert.equal(I.busyNow(), false);
  let ok;
  let bad;
  const p1 = I.trackBusy(new Promise((r) => (ok = r)));
  const p2 = I.trackBusy(new Promise((_, r) => (bad = r)));
  assert.equal(I.busyNow(), true);
  ok("done");
  assert.equal(await p1, "done", "returned unchanged");
  assert.equal(I.busyNow(), true, "one still running");
  bad(new Error("503"));
  await assert.rejects(p2, /503/);
  await Promise.resolve();
  assert.equal(I.busyNow(), false);
});

test("wiring: AppShell renders the warning once; it signs out through the shell's signOut and is an accessible alert dialog", () => {
  const shell = read("src/components/AppShell.tsx");
  assert.match(shell, /^import \{ IdleSignOut \} from "\.\/IdleSignOut";$/m);
  assert.equal(shell.match(/<IdleSignOut signOut=\{signOut\} \/>/g)?.length, 1);
  assert.equal(shell.match(/<IdleSignOut/g)?.length, 1);
  assert.match(shell, /signOut,\n[\s\S]*?\} = useApp\(\);/, "AppProvider's signOut, the staff pages' one sign-out path");
  const c = read("src/components/IdleSignOut.tsx");
  assert.match(c, /export function IdleSignOut\(\{ signOut \}: \{ signOut: \(\) => Promise<void> \}\)/, "the shell's existing sign-out path");
  assert.ok(!/firebase\/auth|fbSignOut|localStorage/.test(c), "no second sign-out path, no raw storage");
  assert.match(c, /onSignOut: \(\) => void signOut\(\)/);
  assert.match(c, /store: browserStore\(\)/);
  // activity is this browser's own: never the account's server-side sign-in time (any device's latest sign-in)
  assert.ok(!/lastSignInTime|metadata\.|signedInAt|\buser\b/.test(c.replace(/^\s*\/\/.*$/gm, "")), "no account-wide sign-in time");
  assert.match(c, /busy: busyNow/);
  assert.match(c, /role="alertdialog"/);
  assert.match(c, /aria-labelledby=\{titleId\}/);
  assert.match(c, /aria-describedby=\{bodyId\}/);
  assert.match(c, /d\.showModal\(\)/, "a modal <dialog>: focus moves in and stays in");
  assert.match(c, /\(waiting \? outRef : stayRef\)\.current\?\.focus\(\)/, "Stay signed in has the keyboard focus");
  assert.match(c, />\s*Stay signed in\s*</);
  assert.match(c, /aria-hidden="true">\s*\{countdownShort/, "the ticking countdown is visual only");
  assert.match(c, /onCancel=\{\(e\) => \{\s*e\.preventDefault\(\);/);
  // the choices: plain buttons (a click comes from the mouse, a touch, Enter or Space) and the dialog's cancel (Esc =
  // Stay signed in); the dialog adds no input handlers of its own, and watchIdle ignores input while the warning shows
  // (it listens on window in the capture phase, before the buttons: otherwise the press closes the dialog first)
  assert.match(c, /<Button ref=\{stayRef\} type="button" variant="primary" onClick=\{\(\) => watch\.current\?\.stay\(\)\}>/);
  assert.match(c, /<Button ref=\{outRef\} type="button" onClick=\{\(\) => void signOut\(\)\.catch\(\(\) => undefined\)\}>/);
  assert.match(c, /e\.preventDefault\(\);[^\n]*\n\s*if \(!waiting\) watch\.current\?\.stay\(\);/);
  assert.ok(!/\bon(Key|Pointer|Mouse|Touch|Wheel)\w*=|addEventListener|stopPropagation/.test(c), "no handler of its own");
  const idleSrc = read("src/lib/idle.ts");
  assert.match(idleSrc, /for \(const type of ACTIVITY_EVENTS\) o\.target\.addEventListener\(type, activity, opts\);/);
  assert.match(idleSrc, /const opts = \{ capture: true, passive: true \} as const;/);
  assert.match(idleSrc, /const activity = \(\) => \{\s*if \(done\) return;(\s*\/\/[^\n]*)*\s*if \(shown !== "active"\) return check\(\);\s*count\(now\(\)\);\s*\};/);
  assert.match(idleSrc, /stay\(\) \{\s*if \(done\) return;\s*count\(now\(\)\);/, "Stay signed in counts while the warning shows");
  // every write request holds the sign-out (src/lib/api.ts request(): non-GET through trackBusy)
  const api = read("src/lib/api.ts");
  assert.match(api, /const res = await \(method === "GET" \? sending : trackBusy\(sending\)\);/);
  // the sign-in page says why
  const signin = read("src/app/signin/page.tsx");
  assert.match(signin, /idleNotice\(browserStore\(\)\.get\(SIGNED_OUT_KEY\), Date\.now\(\)\)/);
  assert.match(signin, /\{idleNote && state\.kind === "idle" && <Notice tone="info">\{idleNote\}<\/Notice>\}/);
  // a sign-in that just happened on the sign-in page is stamped as input on this browser: the popup's, and a redirect's
  // result; an already-signed-in visit (a restored idle session passing through) is not
  assert.match(signin, /^const stampSignIn = \(\) => markSignedIn\(browserStore\(\), Date\.now\(\)\);$/m);
  assert.equal(signin.match(/stampSignIn\(\)/g)?.length, 2, "the two places a sign-in happens");
  assert.match(signin, /\.then\(\(cred\) => \{\s*if \(cred\) stampSignIn\(\);[^\n]*\n\s*return auth\.authStateReady\(\);/);
  assert.match(signin, /cred = await racePopupClosed\(signInWithPopup\(auth, provider\), watch\.closed\);\s*\} finally \{\s*watch\.stop\(\);\s*hook\.restore\(\);\s*\}\s*stampSignIn\(\);/);
  assert.ok(!/lastSignInTime|metadata/.test(signin));
  // idle.ts touches localStorage only inside browserStore's try/catch
  const lib = read("src/lib/idle.ts");
  assert.equal(lib.match(/window\.localStorage/g)?.length, 1);
  assert.match(lib, /try \{\s*return fn\(window\.localStorage\);\s*\} catch \{/);
});

test("round 9 (QA S1): the advisor shell mounts the same warning once, through AdvisorProvider's signOut", () => {
  const adv = read("src/app/advisor/AdvisorShell.tsx");
  assert.match(adv, /^import \{ IdleSignOut \} from "@\/components\/IdleSignOut";$/m);
  assert.equal(adv.match(/<IdleSignOut signOut=\{signOut\} \/>/g)?.length, 1);
  assert.equal(adv.match(/<IdleSignOut/g)?.length, 1);
  // round 10 (A10): plus the operator's preview (its banner's End preview never signs anyone out)
  assert.match(adv, /const \{ me, home, signOut, accessUnconfirmed, clientIp, preview, endPreview, user \} = useAdvisor\(\);/, "the advisor's one sign-out path");
  // the advisor's writes go through api.ts request() like the staff pages', so a save in flight holds the sign-out there too
  const api = read("src/lib/api.ts");
  assert.match(api, /export const advisorRevert = [^\n]*=>\n\s*request<EditResult>\("POST",/);
  assert.ok(!/fetch\(/.test(adv), "no request of its own");
});

test("every sentence builds its minutes from the constants (no fixed 15, 13, 60, 58 or 55)", () => {
  const c = read("src/components/IdleSignOut.tsx");
  assert.match(c, /There was no activity for \$\{IDLE_MINUTES\} minutes\./);
  assert.match(c, /after \$\{IDLE_MINUTES\} minutes without activity in any scheduler tab\./);
  // round 9 wave 2 (QA U19): the sign-out time in the app's one format ("Oct 26, 4:44 PM ET"), not the browser's own
  assert.match(c, /^import \{ when \} from "@\/lib\/time-text";/m);
  assert.match(c, /signed out at \$\{when\(view\.signOutAt\)/);
  assert.ok(!/toLocale(Time)?String/.test(c), "no time format of its own");
  const lib = read("src/lib/idle.ts");
  assert.match(lib, /export const IDLE_SIGNED_OUT_TEXT = `You were signed out after \$\{IDLE_MINUTES\} minutes without activity\. Sign in again to continue\.`;/);
  for (const [file, text] of [["IdleSignOut.tsx", c], ["idle.ts", lib]]) {
    const words = text.replace(/^\s*\/\/.*$/gm, "");
    assert.ok(!/\b(15|13|60|58|55) minutes\b/.test(words), `${file}: a fixed number of minutes`);
  }
  assert.equal(I.IDLE_SIGNED_OUT_TEXT, "You were signed out after 60 minutes without activity. Sign in again to continue.");
});
