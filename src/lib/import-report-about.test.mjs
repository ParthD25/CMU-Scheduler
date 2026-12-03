// node --test src/lib/import-report-about.test.mjs — 2026-11-20 (the owner: Erin does not need notes about classes no
// program uses): the dataset route keeps a warning's `about` (what a line the converter marked is about) with its
// strings bounded, drops one it cannot read without refusing the upload, and never changes the stored counts. Through
// the REAL dataset routes on the in-memory Firestore. Synthetic fixture only.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");

const API = new URL("../app/api/", import.meta.url);
const R = { datasets: await import(new URL("terms/[termId]/datasets/route.ts", API).href) };

test("an Issue's about is kept bounded, an unreadable one is dropped, and every line is kept", async () => {
  const env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  const warnings = [
    { file: "sections", row: 8, message: "90-700 A has no meeting time yet (TBA); kept, never a time conflict", about: { kind: "tba", section: "90-700 A" } },
    { file: null, row: null, message: "Room 'BH A53' is not in the room capacity sheet", about: { kind: "room_unknown", room: "BH A53", sections: ["90-825 A"], extra: "x" } },
    { file: null, row: null, message: "a line with a kind no reader writes", about: { kind: "student", section: "90-700 A" } },
    { file: null, row: null, message: "a room named by too many sections", about: { kind: "room_unknown", room: "DNM DNM", sections: Array.from({ length: 51 }, (_, i) => `90-${i} A`) } },
    { file: null, row: null, message: "unknown section 10-601 A (student placement; not invented)" },
  ];
  const dataset = { ...fx.dataset(), students: [...fx.dataset().students, { andrewId: "x00000005", program: "BIDA", name: "New Student" }] };
  const saved = await fx.call(R.datasets, "POST", { email: fx.ERIN, params: { termId: "t1" }, body: { dataset, importReport: { errors: [], warnings }, inputs: {} } }, env);
  assert.equal(saved.status, 201, saved.text);
  const doc = env.db.read(`terms/t1/datasets/${saved.json.datasetId}`);
  const kept = doc.importReport.warnings;
  assert.equal(kept.length, 5, "every line is kept");
  assert.deepEqual(kept.map((w) => w.message), warnings.map((w) => w.message));
  assert.deepEqual(kept[0].about, { kind: "tba", section: "90-700 A" });
  assert.deepEqual(kept[1].about, { kind: "room_unknown", room: "BH A53", sections: ["90-825 A"] });
  assert.equal("about" in kept[2], false, "an unknown kind is no about, never a refused upload");
  assert.deepEqual(kept[3].about, { kind: "room_unknown", room: "DNM DNM" }, "too many keys: kept without them, so it never folds");
  assert.equal("about" in kept[4], false);
});
