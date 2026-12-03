import assert from "node:assert/strict";
import { test } from "node:test";
import { groupStudentsByProgram, redactStudentIds, resolveProgramFilter, resolveStudentId } from "./student-lookup.ts";

test("resolveStudentId finds a stored id and a hashed original id", () => {
  const ids = ["sabcdef1", "s1234567", "zzstu002"];
  assert.equal(resolveStudentId("sabcdef1", ids), "sabcdef1");
  assert.equal(resolveStudentId("zzstu001", ids, "s1234567"), "s1234567");
  assert.equal(resolveStudentId("zzstu001", ids, null), null);
  assert.equal(resolveStudentId("zzstu", ids), "zzstu002");
  assert.equal(resolveStudentId("", ids, "s1234567"), null);
});

test("resolveStudentId matches a unique name", () => {
  const students = [
    { andrewId: "zzstu001", name: "Test Student" },
    { andrewId: "zzstu002", name: "Ada Lovelace" },
  ];
  assert.equal(resolveStudentId("test student", students), "zzstu001");
  assert.equal(resolveStudentId("Ada", students), "zzstu002");
  assert.equal(resolveStudentId("e", students), null);
});

test("resolveProgramFilter keeps All programs and does not snap to the first name", () => {
  const names = ["AIM", "MEIM", "MSPPM"];
  assert.equal(resolveProgramFilter("", names), "");
  assert.equal(resolveProgramFilter(null, names), "");
  assert.equal(resolveProgramFilter("AIM", names), "AIM");
  assert.equal(resolveProgramFilter("NOPE", names), "");
});

test("redactStudentIds hashes original IDs that match a stored student and leaves program codes", async () => {
  const hash = async (id) => (id.toLowerCase() === "zzstu001" ? "sabc1234" : `x-${id}`);
  const known = new Set(["sabc1234"]);
  const out = await redactStudentIds("move zzstu001 and MEIM into 93-870 A", hash, known);
  assert.equal(out, "move sabc1234 and MEIM into 93-870 A");
  assert.ok(!out.includes("zzstu001"));
});

test("groupStudentsByProgram groups by program then student, including All programs", () => {
  const students = [
    { andrewId: "b", program: "MEIM" },
    { andrewId: "a", program: "AIM" },
    { andrewId: "c", program: "AIM" },
  ];
  const all = groupStudentsByProgram(students, "");
  assert.deepEqual(
    all.map((g) => [g.program, g.students.map((s) => s.andrewId)]),
    [
      ["AIM", ["a", "c"]],
      ["MEIM", ["b"]],
    ],
  );
  assert.deepEqual(
    groupStudentsByProgram(students, "AIM").map((g) => g.students.map((s) => s.andrewId)),
    [["a", "c"]],
  );
});
