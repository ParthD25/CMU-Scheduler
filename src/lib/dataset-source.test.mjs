// node --test src/lib/dataset-source.test.mjs — round 8.1: a run built after the course picks uses a derived dataset
// with no inputs and an empty import report; Export's "Use the Master sheet filed at Upload" and Results' convert
// warnings read the upload's record from the dataset it was derived from.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { uploadRecordId } = await import("./dataset-source.ts");
const SRC = fileURLToPath(new URL("../", import.meta.url));
const read = (...p) => readFileSync(join(SRC, ...p), "utf8");

test("a derived dataset's upload record is its base; an upload is its own", () => {
  assert.equal(uploadRecordId({ id: "d1", derived: true, baseDatasetId: "u1" }), "u1");
  assert.equal(uploadRecordId({ id: "u1" }), "u1");
  assert.equal(uploadRecordId({ id: "u1", derived: false, baseDatasetId: "x" }), "u1", "only a derived dataset points elsewhere");
  assert.equal(uploadRecordId({ id: "d0", derived: true }), "d0", "an old derived dataset with no base keeps its own (empty) record");
});

test("Export looks for the filed Master on the base upload of a derived run dataset", () => {
  const page = read("app", "(app)", "exports", "page.tsx");
  assert.match(page, /r\.inputs\.students\?\.sourceFileId \|\| uploadRecordId\(r\) === r\.id \? r : api\.getDataset\(term\.id, uploadRecordId\(r\)\)/);
});

test("Results lists the upload's convert warnings for a run built on a derived dataset", () => {
  const page = read("app", "(app)", "results", "page.tsx");
  assert.match(page, /datasets\?\.find\(\(d\) => d\.id === uploadRecordId\(runDataset\)\) \?\? runDataset/);
  assert.match(page, /uploadRecord\?\.importReport\.warnings/);
});

test("the dataset list carries the derived flag and the base id (same documents, no extra read)", () => {
  const store = read("lib", "store.ts");
  assert.match(store, /\.select\("importReport", "inputs", "uploadedBy", "uploadedAt", "derived", "baseDatasetId", "sourceUploadId"\)/);
});
