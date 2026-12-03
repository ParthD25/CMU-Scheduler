// node --test src/lib/timetable.test.mjs  (Node >= 23.6 strips the types from timetable.ts)
import assert from "node:assert/strict";
import { test } from "node:test";
import { fmtMinutes, lanes, meets, timetableRange, toPx, validInterval } from "./timetable.ts";

test("old or hostile timetable ranges allocate at most 25 hour ticks", () => {
  for (const bounds of [[-1e12, 1e12], [Infinity, NaN], [20, 8], [24, 24], [-Infinity, Infinity], [8.5, 20.5]]) {
    const [start, end] = timetableRange(...bounds);
    assert.ok(0 <= start && start < end && end <= 24);
    assert.ok(Array.from({ length: end - start + 1 }).length <= 25);
  }
  assert.deepEqual(timetableRange(8, 21), [8, 21]);
  assert.ok(validInterval({ day: "M", start: 0, end: 1440 }));
  for (const [start, end] of [[-1, 60], [60, 60], [90, 60], [0, 1e12], [NaN, Infinity], [0.5, 60]]) {
    assert.ok(!validInterval({ day: "M", start, end }));
  }
});

test("toPx", () => {
  assert.equal(toPx(90, 48), 72);
  assert.equal(toPx(15, 24), 6);
});

test("lanes: chained overlaps share one cluster, no two blocks overlap in a lane", () => {
  const blocks = [
    { day: "M", start: 540, end: 620 }, // 9:00-10:20  lane 0
    { day: "M", start: 600, end: 680 }, // 10:00-11:20 lane 1 (overlaps the first)
    { day: "M", start: 630, end: 700 }, // 10:30-11:40 lane 0 again (first one ended)
    { day: "M", start: 700, end: 760 }, // touches the third: new cluster, alone
    { day: "T", start: 540, end: 620 }, // other day: alone
  ];
  const p = lanes(blocks, 48, 480);
  assert.deepEqual(
    p.map((x) => [x.laneIndex, x.laneCount]),
    [[0, 2], [1, 2], [0, 2], [0, 1], [0, 1]],
  );
  assert.equal(p[0].top, 48);
  assert.equal(p[0].height, 64);
  for (let i = 0; i < blocks.length; i++)
    for (let j = i + 1; j < blocks.length; j++) {
      const [a, b] = [blocks[i], blocks[j]];
      if (a.day === b.day && p[i].laneIndex === p[j].laneIndex) assert.ok(a.end <= b.start || b.end <= a.start);
    }
});

test("lanes: three-way overlap needs three lanes", () => {
  const p = lanes(
    [
      { day: "W", start: 660, end: 740 },
      { day: "W", start: 660, end: 740 },
      { day: "W", start: 700, end: 760 },
    ],
    48,
    480,
  );
  assert.deepEqual(p.map((x) => x.laneIndex).sort(), [0, 1, 2]);
  assert.ok(p.every((x) => x.laneCount === 3));
});

test("fmtMinutes", () => {
  assert.equal(fmtMinutes(570), "9:30 AM");
  assert.equal(fmtMinutes(720), "12:00 PM");
  assert.equal(fmtMinutes(1110), "6:30 PM");
});

test("meets: one line per meeting, as in the course table", () => {
  assert.deepEqual(meets({ meetings: [{ days: "MW", start: 660, end: 740 }] }), ["MW 11:00 AM–12:20 PM"]);
  assert.deepEqual(meets({ meetings: [] }), ["No meeting time"]);
});

test("Saturday and Sunday meetings remain valid timetable blocks", () => {
  assert.ok(validInterval({ day: "S", start: 840, end: 920 }));
  assert.ok(validInterval({ day: "U", start: 840, end: 920 }));
  const p = lanes([{ day: "S", start: 840, end: 920 }, { day: "S", start: 900, end: 960 }], 48, 480);
  assert.deepEqual(p.map(x => x.laneCount), [2, 2]);
});
