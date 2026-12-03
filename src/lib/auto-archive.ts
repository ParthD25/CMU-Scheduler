// Browser: file outputs and school inputs without asking Erin to pick a folder.
import * as api from "./api";
import { ApiError } from "./api";
import { filesForSchoolArchive } from "./archive-privacy";
import {
  SHARED_INPUTS,
  archiveFilename,
  archiveInputKey,
  expectedRunOutputs,
  exportArchiveKind,
  exportProgramArg,
  folderForExport,
  folderForSchoolInput,
  folderForTableInput,
  type RunOutput,
} from "./archive-naming";
import { cutWhole } from "./choices";
import { readBase64 } from "./files";
import { runSeats, thisTermSheet } from "./rooms";
import type { ArchiveFile, Dataset, ExportFile, FileKind, TermWithHead } from "./types";

/** An uploaded file as `POST /api/files` takes it, with the sha256 of its bytes: the server files one copy of the
 *  same bytes per term (Convert pressed again on the same workbooks costs one read per file, not a copy). */
async function fileToBody(file: File): Promise<{ filename: string; contentType: string; data: string; inputHash?: string }> {
  const inputHash = await sha256Bytes(await file.arrayBuffer()).catch(() => "");
  return {
    filename: file.name,
    contentType: file.type || "application/octet-stream",
    data: await readBase64(file),
    ...(inputHash ? { inputHash } : {}),
  };
}

/** One POST /api/files at a time from this tab: every filing appends to the term's chain, and parallel posts used to
 *  contend for it (G04/G05). The exports themselves are still produced in parallel; only the posting waits its turn.
 *  (Stream E adds the same queue inside api.ts for every chain-touching call; until then it lives here.) */
let postTail: Promise<unknown> = Promise.resolve();
function postOneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const next = postTail.then(fn, fn);
  postTail = next.catch(() => undefined);
  return next;
}

// ---------- 2026-11-05 (Set B QA, "Some files were not stored under Files"): a failure that passes is tried again ----------
/** How long the retries wait, in turn: one more try 0.7 s after the first failure, one more 2 s after the second,
 *  then the failure stands (and is reported under Files with its own words). */
export const FILING_RETRY_WAITS_MS: readonly number[] = [700, 2_000];

/** Whether a filing call is worth one more try: the server said busy or was not there (503, 502: the chain head
 *  lost to other writers past the server's own retries, a cold start), this tab's time limit passed (the server may
 *  still have filed it; the same inputs are then answered "unchanged", no copy), or the network dropped before any
 *  answer (fetch's own TypeError). Never a refusal (a 4xx: the request is wrong, and the server recorded the gap), a
 *  Stop, or a plain failure of this tab's own code. */
export function filingRetryable(e: unknown): boolean {
  if (e instanceof ApiError) return e.status === 502 || e.status === 503 || e.code === "timeout";
  return e instanceof TypeError;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** `call`, tried again after each failure filingRetryable says so about, FILING_RETRY_WAITS_MS apart (pure apart
 *  from the two callbacks, tested in node). The last failure is the caller's. */
export async function withFilingRetry<R>(call: () => Promise<R>, wait: (ms: number) => Promise<void> = sleep): Promise<R> {
  for (let i = 0; ; i++) {
    try {
      return await call();
    } catch (e) {
      if (i >= FILING_RETRY_WAITS_MS.length || !filingRetryable(e)) throw e;
      await wait(FILING_RETRY_WAITS_MS[i]);
    }
  }
}

/** The server answered a filing with "not filed" (a request it refused: the name, the size, the term). `recorded`:
 *  it wrote the gap under Files itself, so the caller must not report it a second time. */
export class FilingFailed extends Error {
  readonly recorded: boolean;
  constructor(message: string, recorded: boolean) {
    super(message);
    this.recorded = recorded;
  }
}
const recorded = (e: unknown): boolean => e instanceof FilingFailed && e.recorded;
// round 8: cut before a character, never inside an emoji (the files route keeps an older tab's cut up to it)
const reasonOf = (e: unknown, fallback: string): string => cutWhole(e instanceof Error && e.message ? e.message : fallback, 300);

/** The server calls a run's filing makes (api.ts). PR 4a.1 review: node:test passes stand-ins (as build-choices.ts
 *  ChoiceDeps), so the copy's identity from Mark final and from "File this run's outputs now" is checked end to end. */
export type RunFilingDeps = Pick<
  typeof api,
  "getRoomCaps" | "engine" | "uploadFile" | "reportFilingFailure" | "fileAdvisorWorkbooks" | "getRun" | "getVersion" | "getDataset"
>;

/** A gap under Files, in the server's record (the post-build notice and the Files page read these). Best effort: a
 *  report that cannot be written (the server busy past the retries) is dropped, never thrown at the caller. */
const reportGap = (body: Parameters<typeof api.reportFilingFailure>[0], d: Pick<RunFilingDeps, "reportFilingFailure"> = api): Promise<unknown> =>
  withFilingRetry(() => d.reportFilingFailure(body)).catch(() => undefined);

/** Files one document and answers its record (the copy already on record when the server deduplicated it). A failure
 *  that passes (busy, a time limit, the network) is tried again first (withFilingRetry); a refusal is FilingFailed. */
export async function archiveOne(body: {
  year: number;
  program: string;
  filename: string;
  contentType?: string;
  data: string;
  source: ArchiveFile["source"];
  termId?: string;
  runId?: string;
  kind?: string;
  inputHash?: string;
  /** Round 10 (F5): the version of `runId` the file was made from. */
  versionId?: string;
  versionNumber?: number;
  /** 2026-11-05: a FINAL run's output (the server clears the FINAL batch's "filing pending" record for it). */
  final?: boolean;
}, d: Pick<RunFilingDeps, "uploadFile"> = api): Promise<ArchiveFile> {
  const res = await postOneAtATime(() => withFilingRetry(() => d.uploadFile(body)));
  if (!res.file) throw new FilingFailed(res.error ?? "Could not file this document.", !!res.failure);
  return res.file;
}

/** sha256 hex of raw bytes (WebCrypto). */
async function sha256Bytes(bytes: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** sha256 hex of a string (WebCrypto). */
const sha256Text = (text: string) => sha256Bytes(new TextEncoder().encode(text));

/** Slot CSVs plus the original school workbooks (Master included), as uploaded, each with the hash of its bytes.
 *  Answers key → the filed document's id for every file that was filed. A file that could not be filed after the
 *  retries is left out of the answer and reported under Files with why (2026-11-05: it used to be dropped without a
 *  word), so the dataset's inputs link to what is on record and the gap is on record too. */
export async function archiveSchoolInputs(opts: {
  term: TermWithHead;
  files?: Partial<Record<string, File>>;
  slots?: Partial<Record<string, File>>;
  programs: string[];
}): Promise<Partial<Record<string, string>>> {
  const year = opts.term.year;
  const filed: Partial<Record<string, string>> = {};
  const jobs: Promise<void>[] = [];
  for (const { key, file } of filesForSchoolArchive({ slots: opts.slots, raw: opts.files })) {
    const program = folderForSchoolInput(key, opts.programs);
    const filename = archiveFilename({ termName: opts.term.name, program, kind: key, originalName: file.name, dataMode: opts.term.dataMode });
    jobs.push(
      (async () => {
        try {
          const b = await fileToBody(file);
          const row = await archiveOne({
            year,
            program,
            filename,
            contentType: b.contentType,
            data: b.data,
            source: "upload",
            termId: opts.term.id,
            kind: key,
            ...(b.inputHash ? { inputHash: b.inputHash } : {}),
          });
          filed[key] = row.id;
        } catch (e) {
          if (!recorded(e)) await reportGap({ year, program, filename, source: "upload", termId: opts.term.id, kind: key, reason: reasonOf(e, "Could not file this document.") });
        }
      })(),
    );
  }
  await Promise.allSettled(jobs);
  return filed;
}

/** The five table files dropped straight into the slots (students, sections, programs, program settings,
 *  exemptions), filed verbatim like the school workbooks: source upload, kind = the table, under the one program the
 *  files cover or Shared inputs, named by the existing rule, hashed the same way. Answers kind → the filed document's
 *  id for every file that was filed (a file that could not be filed is left out and reported under Files). */
export async function archiveTableInputs(opts: {
  term: TermWithHead;
  files: Map<FileKind, File> | Partial<Record<FileKind, File>>;
  programs: readonly string[];
}): Promise<Partial<Record<FileKind, string>>> {
  const year = opts.term.year;
  const entries: [FileKind, File][] = (opts.files instanceof Map ? [...opts.files.entries()] : (Object.entries(opts.files) as [FileKind, File | undefined][])).filter(
    (e): e is [FileKind, File] => !!e[1],
  );
  const filed: Partial<Record<FileKind, string>> = {};
  await Promise.allSettled(
    entries.map(async ([kind, file]) => {
      const program = folderForTableInput(kind, opts.programs);
      const filename = archiveFilename({ termName: opts.term.name, program, kind, originalName: file.name, dataMode: opts.term.dataMode });
      try {
        const b = await fileToBody(file);
        const row = await archiveOne({
          year,
          program,
          filename,
          contentType: b.contentType,
          data: b.data,
          source: "upload",
          termId: opts.term.id,
          kind,
          ...(b.inputHash ? { inputHash: b.inputHash } : {}),
        });
        filed[kind] = row.id;
      } catch (e) {
        if (!recorded(e)) await reportGap({ year, program, filename, source: "upload", termId: opts.term.id, kind, reason: reasonOf(e, "Could not file this document.") });
      }
    }),
  );
  return filed;
}

/** Round 10 (L5): the run-output filing's bounds. It stops after FILING_LIMIT_MS, or after FILING_FAILURES_IN_A_ROW
 *  failures in a row (the engine or the server is down, and the rest would fail the same way), and each file it did
 *  not try is reported under Files with why. With 8 programs a build files 21 exports, each with the engine's own
 *  time limit; without a bound a broken engine kept a tab busy for over half an hour. */
export const FILING_LIMIT_MS = 5 * 60_000;
export const FILING_FAILURES_IN_A_ROW = 3;
export const FILING_STOPPED_FAILURES = `Not filed: the filing stopped after ${FILING_FAILURES_IN_A_ROW} failures in a row. Download it from the Export page to file it.`;
export const FILING_STOPPED_TIME = "Not filed: the filing stopped at its time limit. Download it from the Export page to file it.";
/** 2026-11-08 (PR #131 test report): on a deployment whose own address is behind Vercel Deployment Protection, the
 *  server cannot reach the engine for an advisor workbook (advisor-workbooks.ts: "… behind Vercel Deployment
 *  Protection …"); every program would fail the same way, so the advisor path stops after the first. 2026-11-14 (PR
 *  #132 review): not "download it from the Export page": an advisor workbook downloaded there is filed through the
 *  same server route (archiveExportedFile), which fails the same way until ENGINE_URL is set and the app redeployed. */
export const FILING_STOPPED_PROTECTED =
  "Not filed: this deployment's engine address is behind Vercel Deployment Protection, so the server could not make advisor workbooks. Set ENGINE_URL and redeploy (docs/DEPLOYMENT.md), then use File this run's outputs now.";
export const DEPLOYMENT_PROTECTION_WORDS = "behind Vercel Deployment Protection";

/** Thrown by a job to stop the rest of its path at once, each reported with `reason` (fileInTurn). */
export class FilingPathStopped extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

/** One file of a build's filing: `run` answers false when it failed (and reported that itself). `path` names how
 *  the file is made (the server's advisor workbooks, or the browser's engine exports): failures in a row are counted
 *  per path, so one broken path never stops the other (2026-11-08, PR #131 test report: a preview's advisor workbooks
 *  all failed and the exports, which would have filed, were reported as "stopped after 3 failures in a row"). */
export interface FilingJob {
  file: string;
  program: string;
  path?: string;
  run: () => Promise<boolean>;
}

/** Round 10 (L5; pure apart from the callbacks, tested in node): the jobs one at a time (every engine export appends to
 *  the activity record's head document; round 8), until they are done, FILING_LIMIT_MS has passed since the first, or
 *  FILING_FAILURES_IN_A_ROW have failed in a row. Then each job not tried goes to `notTried` with the reason. */
export async function fileInTurn(
  jobs: readonly FilingJob[],
  notTried: (job: FilingJob, reason: string) => Promise<unknown>,
  now: () => number = Date.now,
): Promise<{ tried: number; failed: number; notTried: number }> {
  const start = now();
  const inARow = new Map<string, number>();
  const stopped = new Map<string, string>(); // path -> the reason its jobs not tried are reported with
  let tried = 0;
  let failed = 0;
  for (let i = 0; i < jobs.length; i++) {
    if (now() - start >= FILING_LIMIT_MS) {
      for (const job of jobs.slice(i)) await notTried(job, stopped.get(job.path ?? "") ?? FILING_STOPPED_TIME).catch(() => undefined);
      return { tried, failed, notTried: jobs.length - tried };
    }
    const job = jobs[i];
    const path = job.path ?? "";
    const stop = stopped.get(path);
    if (stop) {
      await notTried(job, stop).catch(() => undefined);
      continue;
    }
    tried++;
    let ok: boolean;
    try {
      ok = await job.run();
    } catch (e) {
      ok = false;
      if (e instanceof FilingPathStopped) stopped.set(path, e.reason);
    }
    const n = ok ? 0 : (inARow.get(path) ?? 0) + 1;
    inARow.set(path, n);
    if (!ok) failed++;
    if (n >= FILING_FAILURES_IN_A_ROW && !stopped.has(path)) stopped.set(path, FILING_STOPPED_FAILURES);
  }
  return { tried, failed, notTried: jobs.length - tried };
}

/**
 * After every build: the engine exports for the whole school (rosters, schedule, assignments, conflict sheets,
 * section capacity) plus advisor_{PROGRAM}.xlsx and a cheat sheet for every program in the run, all filed under
 * Files > Year > Program. The per-program advisor files are first so they land first.
 */
export async function archiveRunOutputs(opts: {
  term: TermWithHead;
  dataset: Dataset;
  runId: string;
  versionId: string;
  assignments: unknown;
  unplaced: unknown;
  settings: unknown;
  programs: string[];
  /** The run's dataset id when known: the input hash then needs no dataset JSON. */
  datasetId?: string | null;
  /** 2026-11-05: only these outputs (refileRunOutputs: the ones still missing); every output of the run otherwise. */
  only?: readonly RunOutput[];
  runMeta: {
    term: string;
    number: number;
    /** Round 10 (F5): the number of `versionId`; every file is stamped "Run #3 v5" and its filed name says -r3v5. */
    version: number;
    status: "draft" | "final" | "test";
    practice: boolean;
    dataMode: TermWithHead["dataMode"];
  };
}, d: RunFilingDeps = api): Promise<void> {
  const year = opts.term.year;
  const jobs: FilingJob[] = [];

  // Nothing was stored: say so under Files (the post-build notice polls these) instead of failing silently.
  // section_capacity.xlsx used to fail this way on every build and was simply never there.
  // PR #131 review (Codex): the report names the batch it was filing (draft or FINAL), so the server replaces that
  // batch's pending record and not the other's (the run marked final in another tab while this batch still ran)
  const report = (file: string, program: string, reason: string) =>
    reportGap({ year, program, filename: file, source: "run", termId: opts.term.id, runId: opts.runId, kind: file, final: opts.runMeta.status === "final", reason: cutWhole(reason, 300) }, d);
  // 2026-11-05: the outputs and their order are the one rule the server also records as "filing pending" when the run
  // is created or marked final (archive-naming.ts expectedRunOutputs): advisor workbooks, the school-wide exports, the
  // cheat sheets. `only` (File this run's outputs now) keeps just the ones still missing.
  const outputs = expectedRunOutputs(opts.programs, opts.dataset.programs.map((p) => p.name)).filter(
    (o) => !opts.only || opts.only.some((x) => x.kind === o.kind && x.program === o.program),
  );
  // PR 4a.1: every file is made with each room's seats as every save on the run reads them (the lower of the run's and
  // the Rooms page's now), read here whatever dataset the caller holds, and the seats read are part of each file's
  // identity (archiveInputKey seatsKey; the server's advisor copies carry them too). Fail closed: when they can't be
  // read, nothing is filed from the run's own seats; every output is reported under Files with why, to file again.
  // PR 4a.1 review (MAJOR 2): ONE rule, from the run's stored dataset plus the seats saved now (rooms.ts runSeats starts
  // from the stored dataset even when the caller holds one already lowered: the Exports page's, at Mark final), so Mark
  // final and "File this run's outputs now" (the stored dataset) give the same output the same identity.
  let seats: ReturnType<typeof runSeats>;
  try {
    const rooms = await d.getRoomCaps(opts.term.id);
    seats = runSeats(opts.dataset, rooms.roomCaps, thisTermSheet(rooms.termSheet ?? rooms.roomSheet, opts.term.id));
  } catch (e) {
    const why = `The rooms' seats could not be read (${reasonOf(e, "request failed")}), so this file was not made. File this run's outputs again.`;
    for (const o of outputs) await report(o.kind, o.kind === "cheat_sheet.xlsx" || /^advisor_/.test(o.kind) ? o.program : folderForExport(o.kind), why).catch(() => undefined);
    return;
  }
  const dataset = seats.dataset ?? opts.dataset;
  const saveExport = async (file: ExportFile, program: string): Promise<boolean> => {
    try {
      await produceAndFile(file, program);
      return true;
    } catch (e) {
      // a refusal the server already wrote down (FilingFailed, recorded) is not reported a second time
      if (!recorded(e)) await report(file, program, reasonOf(e, "Could not produce this file."));
      return false;
    }
  };
  const produceAndFile = async (file: ExportFile, program: string) => {
    // Same inputs and version as last time? Then the server answers with the file already on record (one read, no
    // write). Another version is filed anew, with its own stamp, name and versionId (round 10 review).
    const inputHash = await sha256Text(
      archiveInputKey({
        datasetId: opts.datasetId,
        dataset,
        assignments: opts.assignments,
        unplaced: opts.unplaced,
        settings: opts.settings,
        programs: opts.programs,
        file,
        program,
        runStatus: opts.runMeta.status,
        practice: opts.runMeta.practice,
        termName: opts.runMeta.term,
        versionId: opts.versionId,
        seatsKey: seats.key,
      }),
    ).catch(() => "");
    const res = await d.engine("export", {
      dataset,
      assignments: opts.assignments as never,
      unplaced: opts.unplaced as never,
      settings: opts.settings as never,
      programs: opts.programs,
      file,
      program: exportProgramArg(file, program),
      run: opts.runMeta,
    });
    if (!res.file) return;
    await archiveOne({
      year,
      program,
      filename: archiveFilename({
        termName: opts.term.name,
        program,
        kind: file.replace(/\.xlsx$/i, ""),
        originalName: res.file.name,
        final: opts.runMeta.status === "final",
        dataMode: opts.term.dataMode,
        runNumber: opts.runMeta.number,
        versionNumber: opts.runMeta.version,
      }),
      contentType: res.file.contentType,
      data: res.file.data,
      source: "run",
      termId: opts.term.id,
      runId: opts.runId,
      versionId: opts.versionId,
      versionNumber: opts.runMeta.version,
      kind: file,
      final: opts.runMeta.status === "final",
      ...(inputHash ? { inputHash } : {}),
    }, d);
  };

  const job = (file: ExportFile, program: string): FilingJob => ({ file, program, path: "export", run: () => saveExport(file, program) });
  // round 2 audit (2026-10-31): the advisor workbooks are made and filed by the server from the stored run (the only
  // copies advisors are served); it records a program it could not make under Files itself. 2026-11-05: a failure
  // that passes (the server busy, a time limit) is tried again first; the last one is reported with its own words.
  // 2026-11-08: the server records each program it could not make; when the reason is Deployment Protection every
  // program fails the same way, so the advisor path stops at once (the exports, made by this tab, still run)
  const advisorJob = (program: string): FilingJob => ({
    file: `advisor_${program}.xlsx`,
    program,
    path: "advisor",
    run: async () => {
      let files: { error?: string }[];
      try {
        ({ files } = await withFilingRetry(() => d.fileAdvisorWorkbooks(opts.term.id, opts.runId, [program])));
      } catch (e) {
        await report(`advisor_${program}.xlsx`, program, reasonOf(e, "Could not produce this file."));
        return false;
      }
      if (files.some((f) => f.error?.includes(DEPLOYMENT_PROTECTION_WORDS))) throw new FilingPathStopped(FILING_STOPPED_PROTECTED);
      return !files.some((f) => f.error);
    },
  });
  for (const o of outputs) {
    const advisor = /^advisor_(.+)\.xlsx$/.exec(o.kind);
    if (advisor) jobs.push(advisorJob(advisor[1]));
    else jobs.push(job(o.kind as ExportFile, o.kind === "cheat_sheet.xlsx" ? o.program : folderForExport(o.kind)));
  }
  // one export at a time: every engine export appends to the activity record's head document, and four at once kept
  // a person's own edit waiting behind them (round 8: the e2e walk saw a 19 s move answered "busy"); the filing is
  // background work, so it waits instead. Round 10 (L5): within bounds (fileInTurn); a file it did not try is reported.
  await fileInTurn(jobs, (j, reason) => report(j.file, j.program, reason));
}

export function archiveRunInBackground(opts: Parameters<typeof archiveRunOutputs>[0]): void {
  void archiveRunOutputs(opts).catch(() => undefined);
}

/**
 * 2026-11-05 (Set B QA): "File this run's outputs now" (Files, Build, Results): the outputs of a stored run filed again
 * from what the server holds (the run, its head version and its dataset), `only` the ones still missing when given. A
 * copy already on record is answered "unchanged" by the server (no new copy); what fails is reported under Files as
 * after a build. Awaited, so the button can say when it is done.
 */
export async function refileRunOutputs(opts: { term: TermWithHead; runId: string; only?: readonly RunOutput[] }, d: RunFilingDeps = api): Promise<void> {
  const { run } = await d.getRun(opts.term.id, opts.runId);
  const [v, ds] = await Promise.all([d.getVersion(opts.term.id, run.id, run.headVersionId), d.getDataset(opts.term.id, run.datasetId)]);
  await archiveRunOutputs({
    term: opts.term,
    dataset: ds.dataset,
    runId: run.id,
    versionId: v.version.id,
    assignments: v.assignments,
    unplaced: v.unplaced,
    settings: run.settings,
    programs: run.programs,
    datasetId: run.datasetId,
    only: opts.only,
    runMeta: { term: opts.term.name, number: run.number, version: v.version.number, status: run.status, practice: run.practice, dataMode: opts.term.dataMode },
  }, d);
}

/** A downloaded export is also filed (re-export after edits included). 2026-11-05: a filing that failed after the
 *  retries is reported under Files with why (the Export page's own catch kept it silent), then thrown as before. */
export async function archiveExportedFile(opts: {
  term: TermWithHead;
  runId?: string;
  file: string;
  program?: string;
  name: string;
  contentType: string;
  data: string;
  /** The run is final: the filed copy is named FINAL-… */
  final?: boolean;
  /** Round 9: section_roster.xlsx only, the section it is for (in the filed copy's name). */
  section?: string;
  /** Round 10 (F5): the run and version the download was made from (the filed name says -r3v5). */
  runNumber?: number;
  versionId?: string;
  versionNumber?: number;
}): Promise<void> {
  const program = folderForExport(opts.file, opts.program);
  // PR #131 review: a section roster's kind names its section ("section_roster-95-703-A", as the filed name and the
  // Files label do), so a gap for one section's roster clears only when THAT section's roster is filed
  const kind = opts.section ? exportArchiveKind(opts.file, opts.section) : opts.file;
  const filename = archiveFilename({
    termName: opts.term.name,
    program,
    kind: exportArchiveKind(opts.file, opts.section),
    originalName: opts.name,
    final: opts.final,
    dataMode: opts.term.dataMode,
    runNumber: opts.runNumber,
    versionNumber: opts.versionNumber,
  });
  try {
    // round 2 audit (2026-10-31): an advisor workbook downloaded from Export is filed by the server, which makes its own
    // copy of the run's head version (nothing new when that version is on record); the bytes downloaded here are not
    // what advisors are served
    if (/^advisor_.+\.xlsx$/.test(opts.file) && opts.runId) {
      await withFilingRetry(() => api.fileAdvisorWorkbooks(opts.term.id, opts.runId!, [program]));
      return;
    }
    // PR #131 review: the hash of the bytes travels with the filing, so a retry after a lost answer (the server may
    // have filed it) is answered "unchanged" instead of filing a second copy
    const inputHash = await sha256Text(opts.data);
    await archiveOne({
      year: opts.term.year,
      program,
      filename,
      contentType: opts.contentType,
      data: opts.data,
      source: "export",
      termId: opts.term.id,
      runId: opts.runId,
      inputHash,
      ...(opts.versionId && opts.versionNumber ? { versionId: opts.versionId, versionNumber: opts.versionNumber } : {}),
      kind,
      // PR #131 review (Codex): a FINAL run's export clears the FINAL batch's "filing pending" record for this output,
      // a draft's the draft batch's (the same key a run's own filing uses)
      final: opts.final === true,
    });
  } catch (e) {
    // PR #131 review (Codex): the report names the batch it was for (`final`), as the filing above
    if (!recorded(e)) {
      await reportGap({ year: opts.term.year, program, filename, source: "export", termId: opts.term.id, ...(opts.runId ? { runId: opts.runId } : {}), kind, final: opts.final === true, reason: reasonOf(e, "Could not file this document.") });
    }
    throw e;
  }
}

void SHARED_INPUTS;
