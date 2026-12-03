// node --test src/lib/live-watch.test.mjs — round 5 §4: what a term_live counter change means for one open tab, and the
// timing (1.5 s coalescing, held while hidden). The listener itself runs against the emulator in
// tests/live-emulator.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { createLiveGate, liveDiff, readCounter, EMPTY_COUNTER, LIVE_DEBOUNCE_MS } = await import("./live-watch.ts");

const c = (seq, extra = {}) => ({ ...EMPTY_COUNTER, seq, headRunId: "r1", headVersionId: "v1", programs: {}, requests: 0, ...extra });

test("readCounter: a missing doc is the empty counter; odd values read as zero", () => {
  assert.deepEqual(readCounter(undefined), EMPTY_COUNTER);
  assert.deepEqual(readCounter({ seq: "3", programs: { BIDA: 2, MAM: "x" }, headRunId: 7 }), { seq: 0, headRunId: null, headVersionId: null, programs: { BIDA: 2, MAM: 0 }, requests: 0, seats: 0, decisions: 0 });
});

test("liveDiff: staff wake for every change; an advisor only for its programs; schedule, requests or something else", () => {
  const a = c(1, { programs: { BIDA: 1, MAM: 1 } });
  const mamEdit = c(2, { headVersionId: "v2", programs: { BIDA: 1, MAM: 2 } });
  assert.deepEqual(liveDiff(a, mamEdit, "all"), { schedule: true, requests: false, seats: false, decisions: false, other: false });
  assert.equal(liveDiff(a, mamEdit, ["BIDA"]), null, "a MAM edit never refetches a BIDA advisor's page");
  assert.deepEqual(liveDiff(a, mamEdit, ["BIDA", "MAM"]), { schedule: true, requests: false, seats: false, decisions: false, other: false });
  const request = c(2, { programs: { BIDA: 2, MAM: 1 }, requests: 1 });
  assert.deepEqual(liveDiff(a, request, ["BIDA"]), { schedule: false, requests: true, seats: false, decisions: false, other: false });
  const final = c(2, { programs: { BIDA: 2, MAM: 2 } });
  assert.deepEqual(liveDiff(a, final, ["BIDA"]), { schedule: false, requests: false, seats: false, decisions: false, other: true });
  assert.equal(liveDiff(a, a, "all"), null);
});

function fakeTimers() {
  const timers = new Map();
  let n = 0;
  return {
    setTimer: (fn, ms) => (timers.set(++n, { fn, ms }), n),
    clearTimer: (id) => timers.delete(id),
    runAll() {
      for (const [id, t] of [...timers]) {
        timers.delete(id);
        t.fn();
      }
    },
    pending: () => [...timers.values()].map((t) => t.ms),
  };
}

test("the gate: the first counter is the baseline; changes within 1.5 s make one refetch with everything that moved", () => {
  const t = fakeTimers();
  const calls = [];
  const gate = createLiveGate({ programs: "all", onChange: (d, ctr) => calls.push([d, ctr.seq]), isHidden: () => false, ...t });
  gate.counter(c(5));
  assert.deepEqual(t.pending(), [], "the baseline is not a change");
  gate.counter(c(6, { headVersionId: "v2" }));
  gate.counter(c(7, { headVersionId: "v2", requests: 1 }));
  assert.deepEqual(t.pending(), [LIVE_DEBOUNCE_MS], "one timer for both");
  t.runAll();
  assert.deepEqual(calls, [[{ schedule: true, requests: true, seats: false, decisions: false, other: false }, 7]]);
  gate.counter(c(7, { headVersionId: "v2", requests: 1 }));
  assert.deepEqual(t.pending(), [], "the same counter again is nothing");
});

test("the gate: a change while the tab is hidden waits until it is shown; stop cancels", () => {
  const t = fakeTimers();
  let hidden = true;
  const calls = [];
  const gate = createLiveGate({ programs: ["BIDA"], onChange: (d) => calls.push(d), isHidden: () => hidden, ...t });
  gate.counter(c(1, { programs: { BIDA: 1 } }));
  gate.counter(c(2, { headVersionId: "v2", programs: { BIDA: 2 } }));
  t.runAll();
  assert.equal(calls.length, 0, "held while hidden");
  hidden = false;
  gate.shown();
  assert.deepEqual(calls, [{ schedule: true, requests: false, seats: false, decisions: false, other: false }]);
  gate.counter(c(3, { headVersionId: "v3", programs: { BIDA: 3 } }));
  gate.stop();
  t.runAll();
  assert.equal(calls.length, 1, "stopped: nothing fires");
});

test("PR 4a.1: the room capacities changed (the seats counter): a diff of its own, never 'something else', so a tab reads the seats again without reloading the terms", () => {
  const a = c(1, { programs: { BIDA: 1 } });
  const seats = c(2, { programs: { BIDA: 2 }, seats: 1 });
  assert.equal(readCounter({ seq: 2, seats: 1 }).seats, 1);
  assert.deepEqual(liveDiff(a, seats, "all"), { schedule: false, requests: false, seats: true, decisions: false, other: false });
  assert.deepEqual(liveDiff(a, seats, ["BIDA"]), { schedule: false, requests: false, seats: true, decisions: false, other: false }, "an advisor of the term's programs too");
  const t = fakeTimers();
  const calls = [];
  const gate = createLiveGate({ programs: "all", onChange: (d) => calls.push(d), isHidden: () => false, ...t });
  gate.counter(a);
  gate.counter(seats);
  gate.counter(c(3, { headVersionId: "v2", programs: { BIDA: 2 }, seats: 1 }));
  t.runAll();
  assert.deepEqual(calls, [{ schedule: true, requests: false, seats: true, decisions: false, other: false }], "merged with a schedule change in the same window");
});

test("PR 4b-1: the room decisions changed (the decisions counter): a diff of its own, so an open Build page checks its rooms again", () => {
  const a = c(1, { programs: { BIDA: 1 } });
  const decided = c(2, { programs: { BIDA: 1 }, decisions: 1 }); // the bump names no program
  assert.equal(readCounter({ seq: 2, decisions: 3 }).decisions, 3);
  assert.deepEqual(liveDiff(a, decided, "all"), { schedule: false, requests: false, seats: false, decisions: true, other: false });
  assert.equal(liveDiff(a, decided, ["BIDA"]), null, "an advisor's page never reads room decisions");
});
