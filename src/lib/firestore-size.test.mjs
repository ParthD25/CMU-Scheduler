// node --test src/lib/firestore-size.test.mjs: a Firestore document's stored size by the documented rules (2026-11-22,
// review of PR 170). tests/live-emulator.test.mjs checks the same function against the emulator, down to the byte.
import assert from "node:assert/strict";
import { test } from "node:test";
import { initializeApp } from "firebase-admin/app";
import { GeoPoint, getFirestore, Timestamp } from "firebase-admin/firestore";
import "./ts-resolve.mjs";

const Z = await import("./firestore-size.ts");
// a reference made offline (no call is made): terms/t1/choices/sheet
const REF = getFirestore(initializeApp({ projectId: "demo-size-test" }, "firestore-size-test")).doc("terms/t1/choices/sheet");

test("the documented example: users/jeff/tasks/my_task_id with four fields is 147 bytes", () => {
  // firebase.google.com/docs/firestore/storage-size: a name of 44 bytes, field names of 31, values of 40, and 32
  const task = { type: "Personal", done: false, priority: 1, description: "Learn Cloud Firestore" };
  assert.equal(Z.firestoreDocSize("users/jeff/tasks/my_task_id", task), 147);
  assert.equal(Z.firestoreDocSize("users/jeff/tasks/my_task_id", {}), 44 + 32, "a document with no fields: its name and 32");
});

test("a string is its UTF-8 bytes + 1, whatever the letters", () => {
  for (const [text, bytes] of [["", 1], ["abc", 4], ["é", 3], ["€", 4], ["😀", 5], ["\ud800", 4], ["a😀é", 8]]) {
    assert.equal(Z.firestoreValueSize(text), bytes, JSON.stringify(text));
    assert.equal(Z.utf8Bytes(text), Buffer.byteLength(text, "utf8"), JSON.stringify(text));
  }
});

test("each kind of value: 8 for a number, a date or a timestamp; 1 for true, false and null; bytes their length; 16 for a point; a reference its name", () => {
  for (const [what, value, bytes] of [
    ["a whole number", 7, 8],
    ["a number with a fraction", 7.5, 8],
    ["true", true, 1],
    ["false", false, 1],
    ["null", null, 1],
    ["undefined, counted as null", undefined, 1],
    ["a Date", new Date(0), 8],
    ["a Timestamp", Timestamp.now(), 8],
    ["bytes", new Uint8Array(5), 5],
    ["a geographical point", new GeoPoint(40.44, -79.94), 16],
    ["a reference: its document's name", REF, 6 + 3 + 8 + 6 + 16],
  ]) {
    assert.equal(Z.firestoreValueSize(value), bytes, what);
  }
});

test("an array is the sum of its values and a map the sum of its names and values; an empty one counts 1", () => {
  assert.equal(Z.firestoreValueSize(["a", "bc", 3]), 2 + 3 + 8);
  assert.equal(Z.firestoreValueSize({ k: "", id: 1 }), 2 + 1 + 3 + 8);
  assert.equal(Z.firestoreValueSize([{ k: ["x"] }, {}]), 2 + 2 + 1, "a map in an array holding an array, then an empty map");
  assert.equal(Z.firestoreValueSize([]), 1, "the emulator charges an empty array 1 byte");
  assert.equal(Z.firestoreValueSize({}), 1, "and an empty map 1 byte (the documented rules say 0)");
  assert.equal(Z.firestoreValueSize({ path: "a", id: "b", firestore: "c" }), 5 + 2 + 3 + 2 + 10 + 2, "a plain map is a map, whatever its field names");
  assert.equal(Z.firestoreDocSize("p/x", { "é": { "€": "😀" } }), 2 + 2 + 16 + (3 + 4 + 5) + 32, "a field name is counted in UTF-8 too");
});
