// Test fixture for the round-2 Ask fixes (node:test only, not a *.test.mjs file). Synthetic data only.
//
// SAVED: the browser model's saved answers (WebLLM Qwen3-4B-q4f16_1-MLC, run 2026-10-31T04:26Z) to five heldout3
// requests, copied verbatim from the round-2 audit's evidence (round2-evidence/r10-final-heldout3.json, results[].answer)
// so the route can be replayed against them with no model. Each one passed the offered schema and became an applicable
// plan that contradicted its request (audit finding 1). The requests and the world are scripts/webgpu-spike/heldout3.mjs
// (frozen; made-up names); nothing here is tuned on them.
import { gzipSync } from "node:zlib";

const think = (json) => `<think>\n\n</think>\n\n${json}`;
export const SAVED = {
  409: think('{"intents":[{"kind":"move_group","select":{"course":"95-718","section":"95-718 C","flag":"unplaced"},"to":"94-806 D"}]}'),
  426: think('{"intents":[{"kind":"move_group","select":{"course":"95-718","section":"95-718 B","flag":"conflict"},"to":"95-718 C"}]}'),
  427: think('{"intents":[{"kind":"fix_conflicts","program":"MSBA"},{"kind":"fix_conflicts","program":"MPPA"},{"kind":"fix_conflicts","program":"MHI"},{"kind":"fix_conflicts","program":"MSEP"},{"kind":"fix_conflicts","program":"MAIS"},{"kind":"fix_conflicts","program":"MSRM"}]}'),
  437: think('{"intents":[{"kind":"add_requirement","andrewId":"x00000957","course":"94-806","to":"94-806 D"}]}'),
  438: think('{"intents":[{"kind":"add_requirement","andrewId":"x00000956","course":"93-744","to":"93-744 A"}]}'),
};

const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));

/** After advisor-fixture.seedWorld: terms/t1's run r1 v1 holds `world` ({ dataset, assignments, unplaced }). */
export function seedRun(env, world) {
  env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(world.dataset) });
  env.seed("terms/t1/runs/r1/versions/v1", { ...env.db.read("terms/t1/runs/r1/versions/v1"), assignments: gz(world.assignments), unplaced: gz(world.unplaced) });
}

/** The heldout3 world plus one synthetic student who holds BOTH "Stats" courses (91-812 A and 92-760 A). */
export function withTaraVoss(world) {
  const w = structuredClone(world);
  w.dataset.programs.push({ name: "MSDS", coreCourses: ["91-812", "92-760", "94-806"], coreUnitTarget: 36, electiveUnits: 0, advisorEmails: "", directorEmails: "" });
  w.dataset.students.push({ andrewId: "x00000999", program: "MSDS", name: "Tara Voss" });
  w.assignments.push(["x00000999", "91-812", "91-812 A", false], ["x00000999", "92-760", "92-760 A", false], ["x00000999", "94-806", "94-806 A", false]);
  return w;
}
