// node --test src/lib/room-keep.test.mjs — which locked rows a room past its seats keeps (the owner, 2026-11-20).
// The cases in tests/fixtures/room_keep_vectors.json are read by tests/test_room_keep.py too, so the engine
// (scheduler/room_keep.py) and the server's build gate (room-keep.ts, store.ts createRun) agree on every one.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { nextRoomConfirmed, protectedRowIds, roomConfirmedWire } = await import("./room-keep.ts");

const { cases } = JSON.parse(readFileSync(new URL("../../tests/fixtures/room_keep_vectors.json", import.meta.url), "utf8"));

for (const c of cases) {
  test(`shared vector: ${c.name}`, () => {
    assert.deepEqual([...protectedRowIds(c.rows, c.masterSeed, c.roomConfirmed)].sort(), [...c.protected].sort());
  });
}

const room = (members) => ({ members });

test("a confirmed save marks the locked rows it added, moved or locked in the room, and nothing else", () => {
  const before = [["s1", "95-703", "95-703 A", true], ["s2", "95-703", "95-703 B", true], ["s3", "95-703", "95-703 B", false], ["s5", "90-710", "90-710 A", true]];
  const after = [
    ["s1", "95-703", "95-703 A", true], // already there, no entry: not marked by this save
    ["s2", "95-703", "95-703 A", true], // moved into the room, locked
    ["s3", "95-703", "95-703 A", true], // moved in and locked
    ["s4", "95-703", "95-703 A", true], // new
    ["s6", "95-703", "95-703 A", false], // new but unlocked: the build may place it again
    ["s5", "90-710", "90-710 B", true], // moved into a room nobody confirmed
  ];
  assert.deepEqual(nextRoomConfirmed(before, after, {}, [room(["95-703 A"])]), {
    "s2|95-703": "95-703 A",
    "s3|95-703": "95-703 A",
    "s4|95-703": "95-703 A",
  });
  // newly locked in place counts as the save's own
  assert.deepEqual(nextRoomConfirmed([["s7", "95-703", "95-703 A", false]], [["s7", "95-703", "95-703 A", true]], {}, [room(["95-703 A"])]), {
    "s7|95-703": "95-703 A",
  });
});

test("the marker carries while the row stays locked where it is, and goes once it moves or is unlocked", () => {
  const map = { "s1|95-703": "95-703 A", "s2|95-703": "95-703 A", "s3|95-703": "95-703 A", "s4|95-703": "95-703 B" };
  const before = [["s1", "95-703", "95-703 A", true], ["s2", "95-703", "95-703 A", true], ["s3", "95-703", "95-703 A", true], ["s4", "95-703", "95-703 A", true]];
  const after = [["s1", "95-703", "95-703 A", true], ["s2", "95-703", "95-703 B", true], ["s3", "95-703", "95-703 A", false], ["s4", "95-703", "95-703 A", true]];
  // s1 stays; s2 moved (no confirm now); s3 unlocked; s4's entry names another section
  assert.deepEqual(nextRoomConfirmed(before, after, map, []), { "s1|95-703": "95-703 A" });
  assert.deepEqual(nextRoomConfirmed(before, before, null, []), {});
});

test("an undo or a restore keeps the entry of a row it puts back where the earlier version had it", () => {
  const earlier = [["s1", "95-703", "95-703 A", true]];
  const head = [["s1", "95-703", "95-703 B", true]];
  const back = { assignments: earlier, map: { "s1|95-703": "95-703 A" } };
  assert.deepEqual(nextRoomConfirmed(head, earlier, {}, [], back), { "s1|95-703": "95-703 A" });
  // put back elsewhere, or unlocked: gone
  assert.deepEqual(nextRoomConfirmed(head, [["s1", "95-703", "95-703 C", true]], {}, [], back), {});
  assert.deepEqual(nextRoomConfirmed(head, [["s1", "95-703", "95-703 A", false]], {}, [], back), {});
});

test("the wire form is [andrewId, course, sectionKey] rows", () => {
  assert.deepEqual(roomConfirmedWire({ "s1|95-703": "95-703 A", bad: "x" }), [["s1", "95-703", "95-703 A"]]);
  assert.deepEqual(roomConfirmedWire(undefined), []);
});
