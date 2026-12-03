// node --test src/lib/advisor-units.test.mjs — round 9: the advisor view's Units column and below-target warning. One
// formula (units.ts: units + freed - target); the targets are the run's (round 9 review: Build writes the term's
// targets into the run's dataset, and the view no longer lays today's on top); units freed by an exemption count. The REAL advisor term route on the in-memory Firestore (advisor-fixture.mjs: BIDA's
// target is 24, every section 12 units; x00000003 and x00000004 still need 95-891, so they have 12 of 24).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { test } from "node:test";
import "./ts-resolve.mjs";

const S = await import("./advisor-scope.ts");
const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const termRoute = await import(new URL("../app/api/advisor/terms/[termId]/route.ts", import.meta.url).href);

const sec = (course, section, units) => ({ key: `${course} ${section}`, course, section, units });
const program = (name, coreUnitTarget) => ({ name, coreCourses: [], coreUnitTarget });

test("viewUnits: units placed + units freed by exemptions against the target; below, at, above and no target", () => {
  const view = {
    programs: [program("BIDA", 48), program("MAM", 0)],
    students: [
      { andrewId: "s1", program: "BIDA" },
      { andrewId: "s2", program: "BIDA" },
      { andrewId: "s3", program: "BIDA" },
      { andrewId: "s4", program: "MAM" },
    ],
    exemptions: { s2: ["90-111"] },
    sections: [sec("95-703", "A", 12), sec("95-703", "B", 12), sec("95-891", "A", 12), sec("90-111", "A", 12), sec("94-100", "A", 6)],
    assignments: [
      ["s1", "95-703", "95-703 A", false],
      ["s1", "95-891", "95-891 A", false],
      ["s1", "94-100", "94-100 A", false], // 30 of 48: below by 18
      ["s2", "95-703", "95-703 B", false],
      ["s2", "95-891", "95-891 A", false], // 24 + 12 exempt = 36 of 48: below by 12
      ["s3", "95-703", "95-703 A", false],
      ["s3", "95-891", "95-891 A", false],
      ["s3", "90-111", "90-111 A", false],
      ["s3", "94-100", "94-100 A", false],
      ["s3", "94-100", "94-100 A", false], // 48 + 6: above the target
      ["s4", "95-703", "95-703 A", false], // MAM has no target
    ],
  };
  const u = S.viewUnits(view);
  assert.equal(u.hasTargets, true);
  assert.deepEqual(u.below.map((r) => [r.andrewId, r.vsTarget]), [["s1", -18], ["s2", -12]]);
  const s2 = u.byStudent.get("s2");
  assert.deepEqual([s2.units, s2.freed, s2.target], [24, 12, 48]);
  assert.equal(S.unitsCell(s2), "36 / 48");
  assert.equal(S.belowTargetText(s2), "Below target by 12");
  assert.equal(S.belowTargetText(u.byStudent.get("s3")), null, "above the target: no chip");
  const s4 = u.byStudent.get("s4");
  assert.deepEqual([s4.target, s4.vsTarget, S.unitsCell(s4), S.belowTargetText(s4)], [null, null, "12", null]);
  assert.equal(S.viewUnits({ ...view, programs: [program("BIDA", 0), program("MAM", 0)] }).hasTargets, false);
  assert.equal(S.belowTargetLine(1), "1 student below the unit target");
  assert.equal(S.belowTargetLine(3), "3 students below the unit target");
});

function world(termExtra = {}) {
  const env = installTestFirestore();
  fx.seedWorld(env);
  env.seed("access/edie@school.edu", fx.advisorDoc(["BIDA"], { access: "edit", download: false }));
  forgetNoAccess("edie@school.edu");
  if (Object.keys(termExtra).length) env.seed("terms/t1", { ...env.db.read("terms/t1"), ...termExtra });
  return env;
}
const view = async (env) => {
  const r = await fx.call(termRoute, "GET", { email: "edie@school.edu", params: { termId: "t1" } }, env);
  assert.equal(r.status, 200, r.text);
  return r.json.view;
};

// Review round 9: the view laid the term's targets of today over a run built with others, so it disagreed with the
// workbook the advisor downloads from that run, and a target cleared on Build never left the view.
test("the advisor term route: the targets the run was built with; one set on Build since waits for the next build", async () => {
  const base = S.viewUnits(await view(world()));
  assert.deepEqual(base.below.map((r) => [r.andrewId, S.unitsCell(r), S.belowTargetText(r)]), [
    ["x00000003", "12 / 24", "Below target by 12"],
    ["x00000004", "12 / 24", "Below target by 12"],
  ]);
  const later = await view(world({ unitTargets: { BIDA: 36 } }));
  assert.equal(later.programs.find((p) => p.name === "BIDA").coreUnitTarget, 24, "the run's 24, as in its files");
  assert.equal(S.viewUnits(later).below.length, 2);
  // a run built with 36 (Build wrote it into the run's dataset): 36, whatever the term holds now (cleared here)
  const env = world();
  const ds = env.db.read("terms/t1/datasets/ds1");
  const data = JSON.parse(gunzipSync(ds.blob).toString());
  const built = { ...data, programs: data.programs.map((p) => (p.name === "BIDA" ? { ...p, coreUnitTarget: 36 } : p)) };
  env.seed("terms/t1/datasets/ds1", { ...ds, blob: gzipSync(Buffer.from(JSON.stringify(built))) });
  const raised = await view(env);
  assert.equal(raised.programs.find((p) => p.name === "BIDA").coreUnitTarget, 36);
  assert.equal(S.viewUnits(raised).below.length, 4, "everyone is under 36");
  assert.ok(!raised.programs.some((p) => p.name === "MAM"), "another program never reaches the view");
});

test("scopedView keeps the sections of a course a student is exempt from, so its units count", () => {
  const ds = fx.dataset();
  ds.sections.push({ ...ds.sections[0], course: "90-555", section: "A", title: "Exempt course", units: 6 });
  ds.exemptions = { x00000003: ["90-555"] };
  const v = S.scopedView(ds, fx.assignments(), fx.unplaced(), ["BIDA"]);
  assert.ok(v.sections.some((x) => x.course === "90-555"), "the exempt course's section is in the view");
  const u = S.viewUnits(v).byStudent.get("x00000003");
  assert.deepEqual([u.units, u.freed, u.vsTarget], [12, 6, -6]);
});

test("the page draws the Units column, the warning and Show only these from viewUnits", () => {
  const src = readFileSync(new URL("../app/advisor/[termId]/page.tsx", import.meta.url), "utf8");
  assert.match(src, /const units = useMemo\(\(\) => viewUnits\(view\), \[view\]\);/);
  assert.match(src, /header: units\.hasTargets \? "Units \/ target" : "Units"/);
  assert.match(src, /\{belowTargetLine\(below\)\}/);
  assert.match(src, /\{onlyBelow \? "Show all students" : "Show only these"\}/);
  assert.match(src, /aria-pressed=\{onlyBelow\}/);
  assert.match(src, /<Chip tone="bad">\{short\}<\/Chip>/);
  const store = readFileSync(new URL("./advisor-store.ts", import.meta.url), "utf8");
  assert.ok(!/withUnitTargets/.test(store), "neither the full view nor the light refetch lays the term's targets over the run's");
});
