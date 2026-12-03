import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (err) {
      if (/^\.\.?\//.test(spec)) return next(`${spec}.ts`, ctx);
      // round 10 (F3): "next/server" (firebaseAdmin → error-log's after()), a package subpath with no exports map entry
      if (/^next\/[\w-]+$/.test(spec)) return next(`${spec}.js`, ctx);
      throw err;
    }
  },
});

const { estimateTokens } = await import("./assistant-limits.ts");
const { catalogFromDataset } = await import("./assistant-plan.ts");
const { askPrompt } = await import("./assistant-ask.ts");
const { askRefusal, scopeAskCatalog } = await import("./assistant-scope.ts");

function fakeTerm(n = 666) {
  const students = Array.from({ length: n }, (_, i) => ({
    andrewId: `s${i.toString(16).padStart(7, "0")}`,
    program: i % 3 === 0 ? "MEIM" : i % 3 === 1 ? "AIM" : "MSPPM",
  }));
  const sections = ["95-891 A", "95-891 B", "93-870 A"].map((key) => {
    const [course, section] = key.split(" ");
    return { course, section, capacity: 40 };
  });
  const catalog = catalogFromDataset({ students, sections, programs: [{ name: "MEIM" }, { name: "AIM" }, { name: "MSPPM" }] });
  const unplaced = students.filter((s) => s.program === "MEIM").map((s) => [s.andrewId, "93-861", "no sections this term"]);
  const assignments = students.slice(0, 10).map((s) => [s.andrewId, "95-891", "95-891 A", false]);
  return { catalog, unplaced, assignments };
}

test("Ask scope keeps a 666-student term well under the token cap", () => {
  const { catalog, unplaced, assignments } = fakeTerm(666);
  const full = askPrompt("move everyone", catalog, unplaced);
  const move = scopeAskCatalog("move s0000002 to another 95-891 section", catalog, unplaced, assignments);
  const movePrompt = askPrompt("move s0000002 to another 95-891 section", move.catalog, move.unplaced, move.placed);
  assert.ok(estimateTokens(movePrompt) < 4000);
  assert.ok(estimateTokens(movePrompt) < estimateTokens(full) / 5);
  assert.ok(move.catalog.students.some((s) => s.andrewId === "s0000002"));
  assert.ok(move.catalog.sections.every((s) => s.course === "95-891" || s.course === "93-861"));

  const meim = scopeAskCatalog("how many MEIM students still need 93-861?", catalog, unplaced, assignments);
  const meimPrompt = askPrompt("how many MEIM students still need 93-861?", meim.catalog, meim.unplaced, meim.placed);
  assert.ok(estimateTokens(meimPrompt) < 8000);
  assert.ok(meim.unplaced.length > 0);
  assert.ok(meim.unplaced.every((u) => u[1] === "93-861"));
});

test("Ask scope includes only referenced students so invented IDs stay unknown", () => {
  const { catalog, unplaced, assignments } = fakeTerm(20);
  const scoped = scopeAskCatalog("move zzstu999 into 95-891 A", catalog, unplaced, assignments);
  assert.ok(!scoped.catalog.students.some((s) => /zzstu999/i.test(s.andrewId)));
});

test("Ask refuses unknown students, invented sections, and students not enrolled in a course", () => {
  const catalog = catalogFromDataset({
    students: [
      { andrewId: "zzstu002", program: "MEIM" },
      { andrewId: "zzstu003", program: "AIM" },
    ],
    sections: [
      { course: "90-707", section: "A", capacity: 20 },
      { course: "90-707", section: "B", capacity: 20 },
      { course: "95-891", section: "A", capacity: 20 },
    ],
    programs: [{ name: "MEIM" }, { name: "AIM" }],
  });
  const assignments = [["zzstu002", "90-707", "90-707 A", false]];
  const unplaced = [];
  assert.match(askRefusal("move zzstu999 into 90-707 A", catalog, unplaced, assignments) ?? "", /zzstu999 isn't in this term/);
  assert.match(askRefusal("move zzstu002 into 99-999 Z", catalog, unplaced, assignments) ?? "", /99-999 Z isn't a section this term/);
  assert.match(askRefusal("move zzstu002 into 95-891 A", catalog, unplaced, assignments) ?? "", /zzstu002 isn't enrolled in 95-891 this term/);
  assert.equal(askRefusal("move zzstu002 to another 90-707 section", catalog, unplaced, assignments), null);
});

test("Ask matches typed Andrew IDs like zzstu002 directly", () => {
  const catalog = catalogFromDataset({
    students: [{ andrewId: "zzstu002", program: "MEIM" }],
    sections: [{ course: "90-707", section: "A", capacity: 20 }],
    programs: [{ name: "MEIM" }],
  });
  const assignments = [["zzstu002", "90-707", "90-707 A", false]];
  const scoped = scopeAskCatalog("move zzstu002 to another 90-707 section", catalog, [], assignments);
  assert.ok(scoped.catalog.students.some((s) => s.andrewId === "zzstu002"));
  assert.ok(scoped.placed.some((p) => p.andrewId === "zzstu002" && p.course === "90-707"));
});
