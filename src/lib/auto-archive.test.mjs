// node --test src/lib/auto-archive.test.mjs — round 10 (L5): the filing of a build's outputs has bounds. One file at a
// time, it stops after FILING_LIMIT_MS or FILING_FAILURES_IN_A_ROW failures in a row, and every file it did not try is
// reported under Files with why (fileInTurn, with fake jobs and a fake clock).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { DEPLOYMENT_PROTECTION_WORDS, FILING_FAILURES_IN_A_ROW, FILING_LIMIT_MS, FILING_RETRY_WAITS_MS, FILING_STOPPED_FAILURES, FILING_STOPPED_PROTECTED, FILING_STOPPED_TIME, FilingFailed, FilingPathStopped, fileInTurn, filingRetryable, withFilingRetry } =
  await import("./auto-archive.ts");
const { ApiError } = await import("./api.ts");

/** Jobs named f0, f1, …; `outcomes[i]` is what job i does: true filed, false failed (reported), "throw" threw. */
function jobs(outcomes, ran = []) {
  return outcomes.map((o, i) => ({
    file: `f${i}.xlsx`,
    program: "BIDA",
    run: async () => {
      ran.push(i);
      if (o === "throw") throw new Error("engine down");
      return o;
    },
  }));
}
const collect = () => {
  const reported = [];
  return { reported, notTried: async (job, reason) => void reported.push([job.file, reason]) };
};

test("the bounds: five minutes, three failures in a row", () => {
  assert.equal(FILING_LIMIT_MS, 5 * 60_000);
  assert.equal(FILING_FAILURES_IN_A_ROW, 3);
  for (const words of [FILING_STOPPED_FAILURES, FILING_STOPPED_TIME]) assert.doesNotMatch(words, /\d+ ?(s|sec|seconds|min|minutes)\b/, "no clock in the words");
  assert.equal(FILING_STOPPED_TIME, "Not filed: the filing stopped at its time limit. Download it from the Export page to file it.");
  assert.equal(FILING_STOPPED_FAILURES, "Not filed: the filing stopped after 3 failures in a row. Download it from the Export page to file it.");
});

test("every file is tried when they file, and a success resets the count of failures in a row", async () => {
  const ran = [];
  const { reported, notTried } = collect();
  const out = await fileInTurn(jobs([false, false, true, false, false, true, true], ran), notTried, () => 0);
  assert.deepEqual(out, { tried: 7, failed: 4, notTried: 0 });
  assert.deepEqual(ran, [0, 1, 2, 3, 4, 5, 6], "one at a time, in order");
  assert.deepEqual(reported, []);
});

test("three failures in a row stop it, a throw counts as one, and the rest are reported, never tried", async () => {
  const ran = [];
  const { reported, notTried } = collect();
  const out = await fileInTurn(jobs([true, false, "throw", false, true, true], ran), notTried, () => 0);
  assert.deepEqual(out, { tried: 4, failed: 3, notTried: 2 });
  assert.deepEqual(ran, [0, 1, 2, 3]);
  assert.deepEqual(reported, [
    ["f4.xlsx", FILING_STOPPED_FAILURES],
    ["f5.xlsx", FILING_STOPPED_FAILURES],
  ]);
});

test("past the time limit the files left are reported, never tried; a report that fails doesn't stop the others", async () => {
  let t = 0;
  const ran = [];
  const reported = [];
  const twoMinutesEach = jobs([true, true, true, true, true], ran).map((j) => ({ ...j, run: async () => ((t += 2 * 60_000), j.run()) }));
  const out = await fileInTurn(
    twoMinutesEach,
    async (job, reason) => {
      reported.push([job.file, reason]);
      if (job.file === "f3.xlsx") throw new Error("the server is down too");
    },
    () => t,
  );
  assert.deepEqual(out, { tried: 3, failed: 0, notTried: 2 }, "after 6 minutes of filing, the 4th is not started");
  assert.deepEqual(ran, [0, 1, 2]);
  assert.deepEqual(reported, [
    ["f3.xlsx", FILING_STOPPED_TIME],
    ["f4.xlsx", FILING_STOPPED_TIME],
  ]);
});

// ---------- 2026-11-08 (PR #131 test report): failures in a row are counted per path ----------
/** `n` jobs on one path: each `outcome` as in jobs(), named `${path}${i}.xlsx`. */
function onPath(path, outcomes, ran) {
  return jobs(outcomes, ran).map((j, i) => ({ ...j, file: `${path}${i}.xlsx`, path, run: async () => (ran.push(`${path}${i}`), j.run().finally(() => ran.pop())) }));
}

test("three advisor failures stop only the advisor path: the exports after them are all tried", async () => {
  const ran = [];
  const { reported, notTried } = collect();
  const all = [...onPath("advisor", [false, false, false, false, false], ran), ...onPath("export", [true, true, true, true, true], ran)];
  const out = await fileInTurn(all, notTried, () => 0);
  assert.deepEqual(out, { tried: 8, failed: 3, notTried: 2 });
  assert.deepEqual(ran, ["advisor0", "advisor1", "advisor2", "export0", "export1", "export2", "export3", "export4"]);
  assert.deepEqual(reported, [
    ["advisor3.xlsx", FILING_STOPPED_FAILURES],
    ["advisor4.xlsx", FILING_STOPPED_FAILURES],
  ]);
});

test("three export failures still stop the exports, and a success on one path never resets the other", async () => {
  const ran = [];
  const { reported, notTried } = collect();
  const all = [...onPath("export", [false, false], ran), ...onPath("advisor", [true], ran), ...onPath("x", [], ran)];
  all.push(...onPath("export", [false, true], ran).map((j, i) => ({ ...j, file: `export${i + 2}.xlsx` })));
  const out = await fileInTurn(all, notTried, () => 0);
  assert.deepEqual(out, { tried: 4, failed: 3, notTried: 1 }, "the advisor success between them leaves the exports' count at 2, then 3");
  assert.deepEqual(reported, [["export3.xlsx", FILING_STOPPED_FAILURES]]);
});

test("a job that throws FilingPathStopped stops its path at once with its reason; the time limit still bounds everything", async () => {
  const ran = [];
  const { reported, notTried } = collect();
  const protectedJob = (i) => ({ file: `advisor${i}.xlsx`, program: "BIDA", path: "advisor", run: async () => (ran.push(`advisor${i}`), Promise.reject(new FilingPathStopped(FILING_STOPPED_PROTECTED))) });
  const all = [protectedJob(0), protectedJob(1), protectedJob(2), ...onPath("export", [true, true], ran)];
  const out = await fileInTurn(all, notTried, () => 0);
  assert.deepEqual(out, { tried: 3, failed: 1, notTried: 2 });
  assert.deepEqual(reported, [
    ["advisor1.xlsx", FILING_STOPPED_PROTECTED],
    ["advisor2.xlsx", FILING_STOPPED_PROTECTED],
  ]);
  // the time limit: two minutes a job; three advisor failures stop that path (its next job says so), the exports run
  // until the clock passes five minutes, and every job left then is reported with its own path's reason
  let t = 0;
  const slow = (path, i, ok) => ({ file: `${path}${i}.xlsx`, program: "BIDA", path, run: async () => ((t += 2 * 60_000), ok) });
  const late = collect();
  const order = [slow("advisor", 0, false), slow("export", 0, true), slow("advisor", 1, false), slow("advisor", 2, false), slow("advisor", 3, false), slow("export", 1, true), slow("advisor", 4, false)];
  const timed = await fileInTurn(order, late.notTried, () => t);
  assert.deepEqual(timed, { tried: 3, failed: 2, notTried: 4 }, "6 minutes after three jobs: the limit has passed");
  assert.deepEqual(late.reported, [
    ["advisor2.xlsx", FILING_STOPPED_TIME],
    ["advisor3.xlsx", FILING_STOPPED_TIME],
    ["export1.xlsx", FILING_STOPPED_TIME],
    ["advisor4.xlsx", FILING_STOPPED_TIME],
  ]);
  // three advisor failures before the limit: the advisor jobs left read the failures, the exports the clock
  t = 0;
  const quick = (path, i, ok, ms) => ({ file: `${path}${i}.xlsx`, program: "BIDA", path, run: async () => ((t += ms), ok) });
  const late2 = collect();
  const order2 = [quick("advisor", 0, false, 1), quick("advisor", 1, false, 1), quick("advisor", 2, false, 1), quick("export", 0, true, FILING_LIMIT_MS), quick("advisor", 3, false, 1), quick("export", 1, true, 1)];
  assert.deepEqual(await fileInTurn(order2, late2.notTried, () => t), { tried: 4, failed: 3, notTried: 2 });
  assert.deepEqual(late2.reported, [
    ["advisor3.xlsx", FILING_STOPPED_FAILURES],
    ["export1.xlsx", FILING_STOPPED_TIME],
  ]);
});

test("the advisor path stops on the server's Deployment Protection words, and those words are the server's", () => {
  const server = readFileSync(new URL("./advisor-workbooks.ts", import.meta.url), "utf8");
  assert.ok(server.includes(DEPLOYMENT_PROTECTION_WORDS), "the client matches the server's own sentence");
  assert.match(FILING_STOPPED_PROTECTED, /^Not filed: .*Set ENGINE_URL and redeploy \(docs\/DEPLOYMENT\.md\).*File this run's outputs now\.$/);
  // 2026-11-14 (PR #132 review): an Export download files an advisor workbook through the same blocked server route
  assert.doesNotMatch(FILING_STOPPED_PROTECTED, /Export page/);
  const src = readFileSync(new URL("./auto-archive.ts", import.meta.url), "utf8");
  assert.match(src, /if \(files\.some\(\(f\) => f\.error\?\.includes\(DEPLOYMENT_PROTECTION_WORDS\)\)\) throw new FilingPathStopped\(FILING_STOPPED_PROTECTED\);\s+return !files\.some\(\(f\) => f\.error\);/);
  assert.match(src, /path: "advisor",/);
  assert.match(src, /path: "export", run: \(\) => saveExport\(file, program\)/);
});

test("a build's filing goes through fileInTurn, and a file not tried is reported like a failed one", () => {
  const src = readFileSync(new URL("./auto-archive.ts", import.meta.url), "utf8");
  assert.match(src, /await fileInTurn\(jobs, \(j, reason\) => report\(j\.file, j\.program, reason\)\);/);
  // 2026-11-05: a refusal the server already wrote down (FilingFailed, recorded) is not reported a second time
  assert.match(
    src,
    /const saveExport = async \(file: ExportFile, program: string\): Promise<boolean> => \{\s+try \{\s+await produceAndFile\(file, program\);\s+return true;\s+\} catch \(e\) \{\s+(\/\/[^\n]*\n\s+)?if \(!recorded\(e\)\) await report\(file, program, reasonOf\(e, "Could not produce this file\."\)\);\s+return false;/,
  );
  // PR #131 review (Codex): the report names the batch it was filing (`final`), so the server replaces that batch's
  // pending record only (the run marked final in another tab while the draft batch still ran keeps its FINAL record)
  // PR 4a.1 review: through the filing's server calls (`d`: api.ts, or node:test's stand-ins: seats-review.test.mjs)
  assert.match(src, /reportGap\(\{ year, program, filename: file, source: "run", termId: opts\.term\.id, runId: opts\.runId, kind: file, final: opts\.runMeta\.status === "final", reason: cutWhole\(reason, 300\) \}, d\)/); // round 8: cut before a character
  assert.match(src, /withFilingRetry\(\(\) => d\.reportFilingFailure\(body\)\)\.catch\(\(\) => undefined\)/, "a gap report is retried too, and never thrown at the caller");
  assert.doesNotMatch(src, /inPool/, "no pool without bounds is left");
});

// ---------- 2026-11-05 (Set B QA, finding 4): the job list is the server's expected-outputs rule ----------
test("a build's jobs come from expectedRunOutputs (the rule the server records as pending), `only` keeps the missing ones, every run output posts `final`, and File-now re-files from the stored run", () => {
  const src = readFileSync(new URL("./auto-archive.ts", import.meta.url), "utf8");
  assert.match(src, /const outputs = expectedRunOutputs\(opts\.programs, opts\.dataset\.programs\.map\(\(p\) => p\.name\)\)\.filter\(\s+\(o\) => !opts\.only \|\| opts\.only\.some\(\(x\) => x\.kind === o\.kind && x\.program === o\.program\),\s+\);/);
  assert.match(src, /if \(advisor\) jobs\.push\(advisorJob\(advisor\[1\]\)\);\s+else jobs\.push\(job\(o\.kind as ExportFile, o\.kind === "cheat_sheet\.xlsx" \? o\.program : folderForExport\(o\.kind\)\)\);/);
  assert.doesNotMatch(src, /const RUN_EXPORTS/, "one list of the school-wide exports, in archive-naming.ts");
  assert.match(src, /kind: file,\s+final: opts\.runMeta\.status === "final",/, "the FINAL batch's pending record is the one a FINAL copy clears");
  assert.match(src, /export async function refileRunOutputs\(opts: \{ term: TermWithHead; runId: string; only\?: readonly RunOutput\[\] \}, d: RunFilingDeps = api\): Promise<void> \{\s+const \{ run \} = await d\.getRun\(opts\.term\.id, opts\.runId\);/);
  assert.match(src, /d\.getVersion\(opts\.term\.id, run\.id, run\.headVersionId\), d\.getDataset\(opts\.term\.id, run\.datasetId\)/, "from what the server holds, never this tab's copy");
  assert.match(src, /programs: run\.programs,\s+datasetId: run\.datasetId,\s+only: opts\.only,/);
});

test("round 2 audit: advisor workbooks are filed by the server (never posted from here), after a build and from Export", () => {
  const src = readFileSync(new URL("./auto-archive.ts", import.meta.url), "utf8");
  assert.match(src, /if \(advisor\) jobs\.push\(advisorJob\(advisor\[1\]\)\);/);
  assert.match(src, /\(\{ files \} = await withFilingRetry\(\(\) => d\.fileAdvisorWorkbooks\(opts\.term\.id, opts\.runId, \[program\]\)\)\);/);
  assert.doesNotMatch(src, /jobs\.push\(job\(`advisor_/, "no advisor workbook goes through the browser's engine export and POST /api/files");
  assert.ok(
    src.includes("if (/^advisor_.+\\.xlsx$/.test(opts.file) && opts.runId) {\n      await withFilingRetry(() => api.fileAdvisorWorkbooks(opts.term.id, opts.runId!, [program]));\n      return;"),
    "an advisor workbook downloaded from Export is filed by the server",
  );
});

// ---------- 2026-11-05 (Set B QA): a failure that passes is tried again; a refusal is not ----------
test("what is worth one more try: busy or absent server, this tab's time limit, the network; never a refusal, a Stop or own code", () => {
  assert.deepEqual(FILING_RETRY_WAITS_MS, [700, 2_000]);
  for (const e of [new ApiError("busy", 503), new ApiError("bad gateway", 502), new ApiError("time", 0, "timeout"), new TypeError("Failed to fetch")]) {
    assert.equal(filingRetryable(e), true, e.message);
  }
  for (const e of [new ApiError("Use an Excel, CSV, or PDF file.", 400), new ApiError("not found", 404), new ApiError("flood", 429), new ApiError("fault", 500), new ApiError("Stopped.", 0, "aborted"), new Error("own"), new FilingFailed("not filed", true), "x"]) {
    assert.equal(filingRetryable(e), false, String(e instanceof Error ? e.message : e));
  }
});

test("withFilingRetry: a 503 twice then a filing is three calls with the two waits; the third failure is the caller's", async () => {
  const waits = [];
  const wait = async (ms) => void waits.push(ms);
  let calls = 0;
  const flaky = async () => {
    calls += 1;
    if (calls < 3) throw new ApiError("busy", 503);
    return { file: { id: "f1" } };
  };
  assert.deepEqual(await withFilingRetry(flaky, wait), { file: { id: "f1" } });
  assert.deepEqual([calls, waits], [3, [700, 2_000]]);

  calls = 0;
  waits.length = 0;
  await assert.rejects(
    withFilingRetry(async () => {
      calls += 1;
      throw new ApiError("The database was busy, so nothing was changed. Please try again.", 503);
    }, wait),
    (e) => e instanceof ApiError && e.status === 503,
  );
  assert.deepEqual([calls, waits], [3, [700, 2_000]], "three tries in all, then the last failure stands");
});

test("withFilingRetry: a refusal is thrown at once (the server recorded the gap), a time limit is tried again", async () => {
  const waits = [];
  let calls = 0;
  await assert.rejects(
    withFilingRetry(async () => {
      calls += 1;
      throw new ApiError("Use an Excel, CSV, or PDF file.", 400);
    }, async (ms) => void waits.push(ms)),
    (e) => e instanceof ApiError && e.status === 400,
  );
  assert.deepEqual([calls, waits], [1, []]);
  calls = 0;
  const out = await withFilingRetry(
    async () => {
      calls += 1;
      if (calls === 1) throw new ApiError("The server didn't answer in time; it may still have saved. Refresh to check.", 0, "timeout");
      return "unchanged";
    },
    async (ms) => void waits.push(ms),
  );
  assert.deepEqual([out, calls, waits], ["unchanged", 2, [700]]);
});

test("the uploaded workbooks and table files report a gap they could not close, once; the Export page's filing too", () => {
  const src = readFileSync(new URL("./auto-archive.ts", import.meta.url), "utf8");
  const uploads = src.slice(src.indexOf("export async function archiveSchoolInputs"), src.indexOf("export const FILING_LIMIT_MS"));
  assert.equal((uploads.match(/if \(!recorded\(e\)\) await reportGap\(\{ year, program, filename, source: "upload", termId: opts\.term\.id, kind/g) ?? []).length, 2, "both upload paths report (they used to drop the failure without a word)");
  const exported = src.slice(src.indexOf("export async function archiveExportedFile"));
  assert.match(exported, /if \(!recorded\(e\)\) \{\s+await reportGap\(\{ year: opts\.term\.year, program, filename, source: "export", termId: opts\.term\.id/);
  // PR #131 review (Codex): an export's report names the batch it was filing too (the run report's is checked above)
  assert.match(exported, /await reportGap\(\{[^\n]*kind, final: opts\.final === true, reason:/);
  assert.match(exported, /\}\s+throw e;\s+\}/, "then thrown as before (the Export page's catch stays the last resort)");
  assert.match(src, /const res = await postOneAtATime\(\(\) => withFilingRetry\(\(\) => d\.uploadFile\(body\)\)\);\s+if \(!res\.file\) throw new FilingFailed\(res\.error \?\? "Could not file this document\.", !!res\.failure\);/);
  assert.match(src, /\}, d: Pick<RunFilingDeps, "uploadFile"> = api\): Promise<ArchiveFile> \{/, "api.ts unless a test passes its own");
});
