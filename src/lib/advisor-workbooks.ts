// Server only. Round 2 audit (2026-10-31): the advisor workbooks (advisor_{PROGRAM}.xlsx) are made here, from the run,
// version and dataset the server reads itself, and filed with their provenance (archive.ts AdvisorProvenance). Until
// now the browser asked the stateless engine for them with its own copy of the schedule and posted the bytes back
// under labels it chose, so nothing tied an advisor's download to the schedule it claimed to be.
// why this shape: a staff route at the moments the browser filed them before (after Build and Mark final, and when
// staff download one from Export), not at the advisor's download: advisors may not call the engine (scheduler/cloud.py
// refuses their role), and generating there would need a credential of the server's own. The staff caller's sign-in is
// passed on, so the engine checks the same person and writes the same data.export entry as before.
import { ADVISOR_GENERATOR, clearPendingFiling, createArchiveFile, findGeneratedCopy, isTransientFilingError, recordArchiveFailure } from "./archive";
import { archiveFilename } from "./archive-naming";
import { HttpError, type User } from "./firebaseAdmin";
import { runSeats, termSeatsSheet } from "./rooms";
import { getRoomsOnFile } from "./rooms-store";
import { datasetIfPresent, getDataset, getRun, getVersion } from "./store";
import type { ArchiveFile, Term } from "./types";
import { camelKeys, snakeKeys } from "./wire-keys";

/** The engine's own time limit is 60 s (vercel.json maxDuration); a little more here so its own answer arrives. */
const ENGINE_CALL_MS = 65_000;

/** Where the engine answers. ENGINE_URL when set; on Vercel production the production domain's /api/engine
 *  (VERCEL_PROJECT_PRODUCTION_URL), on a preview the deployment's own (VERCEL_URL; both are the platform's, never the
 *  request's Host); else the local engine `next dev` proxies to (next.config.ts). Round 2 review (2026-10-31): production
 *  used VERCEL_URL, the per-deployment hostname that Standard Deployment Protection keeps behind Vercel sign-in, so
 *  every workbook failed with the engine's "401"; the production domain is the one Standard Protection leaves open. */
export function engineUrl(env: Record<string, string | undefined> = process.env): string {
  if (env.ENGINE_URL) return env.ENGINE_URL;
  if (env.VERCEL_ENV === "production" && env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${env.VERCEL_PROJECT_PRODUCTION_URL}/api/engine`;
  if (env.VERCEL_URL) return `https://${env.VERCEL_URL}/api/engine`;
  return "http://127.0.0.1:8000/api/engine";
}

export interface AdvisorWorkbookResult {
  program: string;
  file?: ArchiveFile;
  unchanged?: boolean;
  error?: string;
}

/** The engine's workbook for one program, from what the server loaded (never from the request). */
async function engineWorkbook(authorization: string, body: Record<string, unknown>): Promise<Buffer> {
  const res = await fetch(engineUrl(), {
    method: "POST",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify(snakeKeys({ op: "export", ...body })),
    signal: AbortSignal.timeout(ENGINE_CALL_MS),
  });
  const out = (camelKeys(await res.json().catch(() => ({}))) ?? {}) as { error?: unknown; file?: { data?: unknown } | null };
  // a 401 with no engine error of its own is Vercel's sign-in page in front of a protected deployment URL: say what fixes it
  const blocked = res.status === 401 && typeof out.error !== "string" && !process.env.ENGINE_URL;
  if (!res.ok) throw new HttpError(res.status === 403 ? 403 : 502, typeof out.error === "string" ? out.error.slice(0, 300) : blocked ? "The engine answered 401: this deployment's own address is behind Vercel Deployment Protection. Set ENGINE_URL to the production address's /api/engine (DEPLOYMENT.md)." : `The engine answered ${res.status}.`);
  if (!out.file || typeof out.file.data !== "string") throw new HttpError(502, "The engine sent back no workbook.");
  return Buffer.from(out.file.data, "base64");
}

/**
 * POST /api/terms/{t}/runs/{r}/advisor-workbooks: each asked-for program's workbook of the run at its head version,
 * generated and filed by the server. A program the run does not cover is refused; a version already filed answers its
 * copy (no engine call); a program the engine could not make is recorded under Files as before and answered with its
 * reason (the others still go). One program at a time: each export appends to the activity record.
 */
export async function fileAdvisorWorkbooks(user: User, term: Term, runId: string, programs: unknown, authorization: string): Promise<AdvisorWorkbookResult[]> {
  const run = await getRun(term.id, runId);
  const [version, ds] = await Promise.all([getVersion(term.id, run.id, run.headVersionId), getDataset(term.id, run.datasetId)]);
  const covered = run.programs.length ? run.programs : ds.dataset.programs.map((p) => p.name);
  const asked = Array.isArray(programs) ? programs.filter((p): p is string => typeof p === "string") : covered;
  const unknown = asked.filter((p) => !covered.includes(p));
  if (unknown.length || asked.length > 50) throw new HttpError(400, `This run has no workbook for ${unknown.slice(0, 5).join(", ") || "that many programs"}.`);
  const v = version.version;
  // PR 4a.1: the workbook shows each room's seats as every save on the run reads them (the lower of the run's and the
  // Rooms page's now), so a room lowered after the build reads OVER ROOM in it. Fail closed: when the saved seats can't
  // be read, no workbook is made (the call fails with why; the browser's filing retries or reports it), never one from
  // the run's own seats. The seats read go in the copy's identity (`seatsKey`).
  const { roomCaps, roomSheet } = await getRoomsOnFile(term.workspaceId);
  const latest = await datasetIfPresent(term.id, term.latestDatasetId);
  const seats = runSeats(ds.dataset, roomCaps, termSeatsSheet(latest?.dataset, roomSheet, term.id));
  const dataset = seats.dataset ?? ds.dataset;
  const runMeta = { term: term.name, number: run.number, version: v.number, status: run.status, practice: run.practice, dataMode: term.dataMode };
  const out: AdvisorWorkbookResult[] = [];
  for (const program of [...new Set(asked)]) {
    const kind = `advisor_${program}.xlsx`;
    const filename = archiveFilename({ termName: term.name, program, kind: `advisor_${program}`, originalName: kind, final: run.status === "final", dataMode: term.dataMode, runNumber: run.number, versionNumber: v.number });
    try {
      const same = await findGeneratedCopy(term.workspaceId, term.id, run, v.id, program, kind, seats.key);
      if (same) {
        // 2026-11-05: the copy on record is this output (a re-filing after a closed tab): nothing pending for it
        await clearPendingFiling({ workspaceId: term.workspaceId, termId: term.id, runId: run.id, kind, program, final: run.status === "final" });
        out.push({ program, file: same, unchanged: true });
        continue;
      }
      const bytes = await engineWorkbook(authorization, {
        dataset,
        assignments: version.assignments,
        unplaced: version.unplaced,
        settings: run.settings,
        programs: run.programs,
        file: kind,
        run: runMeta,
      });
      // no input hash on a generated copy, so createArchiveFile never answers "unchanged" for one (findGeneratedCopy did)
      const file = await createArchiveFile(
        user,
        // 2026-11-05: `final` names the batch of "filing pending" records this copy answers for (archive.ts)
        { year: term.year, program, filename, data: bytes.toString("base64"), source: "run", termId: term.id, runId: run.id, versionId: v.id, versionNumber: v.number, kind, workspaceId: term.workspaceId, final: run.status === "final" },
        { workspaceId: term.workspaceId, termId: term.id, runId: run.id, runNumber: run.number, versionId: v.id, versionNumber: v.number, runStatus: run.status, practice: !!run.practice, program, kind, generator: ADVISOR_GENERATOR, ...(seats.key ? { seatsKey: seats.key } : {}) },
      );
      out.push({ program, file });
    } catch (e) {
      // 2026-11-05 (Set B QA): a failure that passes (the chain busy, the quota) ends the call with its own status and
      // words (the programs already filed stay filed; findGeneratedCopy makes the browser's retry cheap) instead of
      // being written down as a permanent gap with "Could not produce this file."
      if (isTransientFilingError(e)) throw e;
      const reason = e instanceof HttpError ? e.message : "Could not produce this file.";
      // PR #131 review (Codex): the gap answers for the batch this copy was for, as the filing above
      await recordArchiveFailure(user, { year: term.year, program, filename, source: "run", termId: term.id, runId: run.id, kind, workspaceId: term.workspaceId, final: run.status === "final", reason }).catch(() => undefined);
      out.push({ program, error: reason });
    }
  }
  return out;
}
