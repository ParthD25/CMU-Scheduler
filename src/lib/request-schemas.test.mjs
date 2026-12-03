import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ASK_ACTIONS_MAX,
  EXEMPTION_IDS_MAX,
  REQUEST_ARRAY_MAX,
  askBodySchema,
  assistantActionsSchema,
  exemptionAndrewIdsSchema,
  parseBoundedArray,
} from "./request-schemas.ts";

test("Ask body schema requires a short request and a term; the run and version on screen are optional", () => {
  const ok = askBodySchema.safeParse({
    request: "  move sabc1234 into 93-870 A  ",
    termId: "term1",
    runId: "run1",
    versionId: "ver1",
  });
  assert.equal(ok.success, true);
  if (ok.success) assert.equal(ok.data.request, "move sabc1234 into 93-870 A");
  assert.equal(askBodySchema.safeParse({ request: "", termId: "t", runId: "r", versionId: "v" }).success, false);
  assert.equal(askBodySchema.safeParse({ request: "x".repeat(2001), termId: "t", runId: "r", versionId: "v" }).success, false);
  assert.equal(askBodySchema.safeParse({ request: "move", termId: "../x", runId: "r", versionId: "v" }).success, false);
  // a question on a term with no run on screen (a final term, Upload before the first build) sends the term alone
  const bare = askBodySchema.safeParse({ request: "who was in 95-703 A in Fall 2025", termId: "term1" });
  assert.equal(bare.success, true);
  if (bare.success) assert.deepEqual([bare.data.runId, bare.data.versionId], [undefined, undefined]);
  assert.equal(askBodySchema.safeParse({ request: "summary", termId: "term1", runId: "r1" }).success, true, "one of the two is fine");
  assert.equal(askBodySchema.safeParse({ request: "summary" }).success, false, "the term is never optional");
  assert.equal(askBodySchema.safeParse({ request: "summary", termId: "term1", runId: "../x" }).success, false, "an id sent must still be an id");
  assert.equal(askBodySchema.safeParse({ request: "summary", termId: "term1", versionId: "" }).success, false);
});

test("request-body arrays are capped", () => {
  assert.deepEqual(parseBoundedArray(["a", "b"], 10), ["a", "b"]);
  assert.equal(parseBoundedArray("nope", 10), null);
  assert.equal(parseBoundedArray(Array.from({ length: REQUEST_ARRAY_MAX + 1 }, () => 1), REQUEST_ARRAY_MAX), null);
  assert.equal(exemptionAndrewIdsSchema.safeParse(Array.from({ length: EXEMPTION_IDS_MAX + 1 }, () => "abc12")).success, false);
  assert.equal(assistantActionsSchema.safeParse(Array.from({ length: ASK_ACTIONS_MAX + 1 }, () => ({ kind: "drop" }))).success, false);
  assert.equal(ASK_ACTIONS_MAX, 2_000);
});
