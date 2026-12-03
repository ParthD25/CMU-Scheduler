// node --test src/lib/autosave.test.mjs — round 9, F6: the autosave controller under node:test's mock timers. A change
// saves 1.2 s after the last one; one save is in flight at most and the newest value wins (a change during a save
// queues exactly one follow-up); a value deep-equal to the saved one is never sent; "Try again" and flush (keepalive)
// save at once. Then source pins: the hook saves at once when the page is hidden or closed, and SaveStatus says
// "Saving…", "Saved" or "Couldn't save · Try again" in a status region. Synthetic values only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "./ts-resolve.mjs";

const A = await import("./autosave.ts");
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (p) => readFileSync(`${ROOT}${p}`, "utf8");

/** Lets settled saves run their callbacks (setImmediate isn't mocked; only setTimeout is). */
const settle = () => new Promise((r) => setImmediate(r));
const fake = (t) => t.mock.timers.enable({ apis: ["setTimeout"] });

/** A save function whose calls stay in flight until the test settles them. */
function saver() {
  const calls = [];
  const save = (value, opts) =>
    new Promise((resolve, reject) => {
      calls.push({ value, opts, resolve, reject });
    });
  return { calls, save, values: () => calls.map((c) => c.value) };
}
/** A controller, its save function and every state it reported. */
function setup(initial = { seats: 30 }, more = {}) {
  const s = saver();
  const states = [];
  const c = A.createAutosave({ initial, save: s.save, onState: (st) => states.push(st.status), ...more });
  return { c, s, states };
}

test("a change saves 1.2 s after the last one, not per keystroke", async (t) => {
  fake(t);
  const { c, s, states } = setup();
  c.change({ seats: 3 });
  t.mock.timers.tick(500);
  c.change({ seats: 31 });
  t.mock.timers.tick(1_199);
  assert.equal(s.calls.length, 0, "still waiting: the last change was 1.199 s ago");
  t.mock.timers.tick(1);
  assert.deepEqual(s.values(), [{ seats: 31 }], "one save, with the newest value");
  assert.deepEqual(s.calls[0].opts, {}, "no keepalive for an ordinary save");
  assert.equal(c.state.status, "saving");
  s.calls[0].resolve();
  await settle();
  assert.deepEqual(c.state, { status: "saved", error: null });
  assert.deepEqual(states, ["saving", "saved"], "an edit waiting for its 1.2 s says nothing");
  assert.equal(A.AUTOSAVE_DELAY_MS, 1_200);
});

test("a value deep-equal to the saved one is never sent; an edit undone within the wait sends nothing", async (t) => {
  fake(t);
  const { c, s, states } = setup({ room: "Hall 101", seats: 30, tags: ["lab"] });
  c.change({ tags: ["lab"], seats: 30, room: "Hall 101" }); // a new object, keys in another order
  t.mock.timers.tick(5_000);
  c.change({ room: "Hall 101", seats: 31, tags: ["lab"] });
  t.mock.timers.tick(600);
  c.change({ room: "Hall 101", seats: 30, tags: ["lab"], note: undefined }); // back again (undefined = missing)
  t.mock.timers.tick(5_000);
  assert.equal(s.calls.length, 0);
  assert.deepEqual(states, [], "nothing to report");
  c.flush({ keepalive: true });
  assert.equal(s.calls.length, 0, "a flush with nothing unsaved sends nothing either");
  // and after a save, the saved value is the new baseline
  c.change({ room: "Hall 101", seats: 32, tags: ["lab"] });
  t.mock.timers.tick(1_200);
  s.calls[0].resolve();
  await settle();
  c.change({ room: "Hall 101", seats: 32, tags: ["lab"] });
  t.mock.timers.tick(5_000);
  assert.equal(s.calls.length, 1);
  assert.equal(c.state.status, "saved");
});

// Review round 9: Build read the unit targets from the server while a target typed just before Run still waited for
// its 1.2 s, so the run was built without it. settle() saves now and ends once nothing is unsaved or in flight.
test("settle(): saves now, waits for the save (and an edit made during it), rejects when the save fails", async (t) => {
  fake(t);
  const { c, s } = setup();
  let done = false;
  await c.settle(); // nothing unsaved: at once, nothing sent
  assert.equal(s.calls.length, 0);
  c.change({ seats: 36 });
  const p = c.settle().then(() => (done = true));
  assert.deepEqual(s.values(), [{ seats: 36 }], "sent at once, without the 1.2 s wait");
  c.change({ seats: 40 }); // typed while it saves: no follow-up queued yet, only the timer
  s.calls[0].resolve();
  await settle();
  assert.equal(done, false, "not done while an edit is unsaved");
  assert.deepEqual(s.values(), [{ seats: 36 }, { seats: 40 }], "the newer edit is saved now, not after its 1.2 s");
  s.calls[1].resolve();
  await p;
  assert.equal(done, true);
  t.mock.timers.tick(5_000);
  assert.equal(s.calls.length, 2, "the cleared timer sends nothing more");
  // a failed save rejects with its message, and the edit stays unsaved
  c.change({ seats: 41 });
  const failed = c.settle();
  s.calls[2].reject(new Error("The server said no."));
  await assert.rejects(failed, /The server said no\./);
  assert.equal(c.state.status, "error");
});

test("one save in flight; changes during it make exactly one follow-up, with the newest value", async (t) => {
  fake(t);
  const { c, s, states } = setup();
  c.change({ seats: 31 });
  t.mock.timers.tick(1_200);
  assert.equal(s.calls.length, 1);
  c.change({ seats: 32 });
  t.mock.timers.tick(1_200);
  c.change({ seats: 33 });
  t.mock.timers.tick(1_200);
  c.change({ seats: 34 });
  t.mock.timers.tick(1_200);
  assert.equal(s.calls.length, 1, "never two saves at once (an older one could land last)");
  assert.equal(c.state.status, "saving");
  s.calls[0].resolve();
  await settle();
  assert.deepEqual(s.values(), [{ seats: 31 }, { seats: 34 }], "one follow-up, not three: the last value wins");
  s.calls[1].resolve();
  await settle();
  assert.equal(s.calls.length, 2);
  assert.deepEqual(states, ["saving", "saved"], "Saving… stays up through the follow-up");
});

test("a change during a save that comes back to the value in flight needs no follow-up", async (t) => {
  fake(t);
  const { c, s } = setup();
  c.change({ seats: 31 });
  t.mock.timers.tick(1_200);
  c.change({ seats: 40 });
  c.change({ seats: 31 });
  t.mock.timers.tick(1_200); // queues the follow-up while the first save runs
  s.calls[0].resolve();
  await settle();
  assert.equal(s.calls.length, 1, "the newest value is what was just saved");
  assert.equal(c.state.status, "saved");
});

test("a change made during a save that ends before the 1.2 s still saves once, when its wait is up", async (t) => {
  fake(t);
  const { c, s } = setup();
  c.change({ seats: 31 });
  t.mock.timers.tick(1_200);
  c.change({ seats: 32 });
  s.calls[0].resolve();
  await settle();
  assert.equal(c.state.status, "idle", "the screen no longer matches what was saved, so no 'Saved'");
  assert.equal(s.calls.length, 1);
  t.mock.timers.tick(1_200);
  assert.deepEqual(s.values(), [{ seats: 31 }, { seats: 32 }]);
});

test("a failed save says so and waits; Try again saves the newest value", async (t) => {
  fake(t);
  const { c, s, states } = setup();
  c.change({ seats: 31 });
  t.mock.timers.tick(1_200);
  s.calls[0].reject(new Error("The network is offline."));
  await settle();
  assert.deepEqual(c.state, { status: "error", error: "The network is offline." });
  t.mock.timers.tick(60_000);
  assert.equal(s.calls.length, 1, "no retry loop on its own");
  c.retry();
  assert.deepEqual(s.values(), [{ seats: 31 }, { seats: 31 }], "Try again saves at once, no wait");
  assert.equal(c.state.status, "saving");
  s.calls[1].resolve();
  await settle();
  assert.deepEqual(c.state, { status: "saved", error: null });
  assert.deepEqual(states, ["saving", "error", "saving", "saved"]);
  c.retry();
  assert.equal(s.calls.length, 2, "Try again with nothing unsaved sends nothing");
});

test("after a failure: a new edit saves after its wait, an undone edit clears the error, a follow-up still goes", async (t) => {
  fake(t);
  const { c, s } = setup();
  c.change({ seats: 31 });
  t.mock.timers.tick(1_200);
  s.calls[0].reject(new Error("Refused."));
  await settle();
  c.change({ seats: 32 });
  assert.equal(c.state.status, "error", "still unsaved until the next save starts");
  t.mock.timers.tick(1_200);
  assert.deepEqual(s.calls[1].value, { seats: 32 });
  s.calls[1].reject(new Error("Refused."));
  await settle();
  c.change({ seats: 30 }); // back to what the server holds
  assert.deepEqual(c.state, { status: "idle", error: null }, "nothing is unsaved any more");
  t.mock.timers.tick(5_000);
  assert.equal(s.calls.length, 2);

  // a save fails while a newer edit is queued: the newer edit is saved next
  c.change({ seats: 33 });
  t.mock.timers.tick(1_200);
  c.change({ seats: 34 });
  t.mock.timers.tick(1_200);
  s.calls[2].reject(new Error("Refused."));
  await settle();
  assert.deepEqual(s.calls[3]?.value, { seats: 34 });
  assert.equal(c.state.status, "saving");
});

test("a save function that throws before its promise counts as a failed save", async (t) => {
  fake(t);
  const c = A.createAutosave({
    initial: 1,
    save: () => {
      throw new Error("No term.");
    },
  });
  c.change(2);
  t.mock.timers.tick(1_200);
  await settle();
  assert.deepEqual(c.state, { status: "error", error: "No term." });
  const quiet = A.createAutosave({ initial: 1, save: () => Promise.reject("") });
  quiet.change(2);
  quiet.flush();
  await settle();
  assert.deepEqual(quiet.state, { status: "error", error: "The save failed." }, "an empty reason still reads as a failure");
});

test("flush saves now with keepalive; with a save in flight it asks for the follow-up, keepalive carried", async (t) => {
  fake(t);
  const { c, s } = setup();
  c.change({ seats: 31 });
  t.mock.timers.tick(300);
  c.flush({ keepalive: true }); // the page is hidden 0.3 s after the edit
  assert.deepEqual(s.calls.map((x) => [x.value, x.opts]), [[{ seats: 31 }, { keepalive: true }]]);
  t.mock.timers.tick(5_000);
  assert.equal(s.calls.length, 1, "the wait it skipped never fires a second save");
  c.change({ seats: 32 });
  c.flush({ keepalive: true });
  assert.equal(s.calls.length, 1, "still one in flight");
  s.calls[0].resolve();
  await settle();
  assert.deepEqual(s.calls.map((x) => [x.value, x.opts]).at(-1), [{ seats: 32 }, { keepalive: true }]);
  s.calls[1].resolve();
  await settle();
  c.flush();
  assert.equal(s.calls.length, 2);
  assert.equal(c.state.status, "saved");
});

test("dispose: the waiting edit is dropped unless flushed first, a save in flight and its follow-up still go, no reports", async (t) => {
  fake(t);
  const { c, s, states } = setup();
  c.change({ seats: 31 });
  t.mock.timers.tick(1_200);
  c.change({ seats: 32 });
  c.flush({ keepalive: true }); // what the hook does as the form unmounts
  c.dispose();
  const reported = states.length;
  s.calls[0].resolve();
  await settle();
  assert.deepEqual(s.values(), [{ seats: 31 }, { seats: 32 }], "the edit made just before leaving is not lost");
  s.calls[1].resolve();
  await settle();
  assert.equal(states.length, reported, "no state reports after dispose (the form is gone)");
  c.change({ seats: 99 });
  t.mock.timers.tick(5_000);
  c.retry();
  assert.equal(s.calls.length, 2, "changes after dispose are ignored");

  const other = setup();
  other.c.change({ seats: 40 });
  other.c.dispose();
  t.mock.timers.tick(5_000);
  assert.equal(other.s.calls.length, 0, "dispose without flush: the timer is gone");
});

test("sameValue: JSON deep equality", () => {
  const same = A.sameValue;
  assert.ok(same({ a: 1, b: [1, { c: "x" }] }, { b: [1, { c: "x" }], a: 1 }));
  assert.ok(same({ a: 1, b: undefined }, { a: 1 }), "an undefined property is a missing one");
  assert.ok(same(null, null) && same("x", "x") && same(NaN, NaN) && same([], []));
  assert.ok(!same({ a: 1 }, { a: "1" }));
  assert.ok(!same([1, 2], [2, 1]), "arrays keep their order");
  assert.ok(!same([], {}), "an array is not an object");
  assert.ok(!same({ a: null }, { a: undefined }), "null is a value");
  assert.ok(!same({ a: 1 }, { b: 1 }));
  assert.ok(!same(null, {}) && !same(0, null) && !same({ a: [1] }, { a: [1, 2] }));
});

test("the status words, and the hook and status line wired as the plan says", () => {
  assert.deepEqual(A.SAVE_STATUS_TEXT, { idle: "", saving: "Saving…", saved: "Saved", error: "Couldn't save" });
  const hook = read("src/lib/useAutosave.ts");
  assert.match(hook, /^"use client";/);
  assert.match(hook, /createAutosave/);
  assert.match(hook, /addEventListener\("visibilitychange"/);
  assert.match(hook, /visibilityState === "hidden"\) ctl\.current\?\.flush\(\{ keepalive: true \}\)/);
  assert.match(hook, /addEventListener\("pagehide"/);
  assert.match(hook, /c\.flush\(\{ keepalive: true \}\);[^\n]*\n\s*c\.dispose\(\);/, "an unmount flushes, then disposes");
  const ui = read("src/components/SaveStatus.tsx");
  assert.match(ui, /^"use client";/);
  assert.match(ui, /role="status" aria-live="polite"/);
  assert.match(ui, /SAVE_STATUS_TEXT\[status\]/);
  assert.match(ui, /\{" · "\}\s*<button type="button" className="link" onClick=\{onRetry\}>\s*Try again\s*<\/button>/);
});
