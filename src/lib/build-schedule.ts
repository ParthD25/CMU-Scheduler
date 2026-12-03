// One-click Build schedule: default program pick + engine schedule + POST …/runs.
// Used from Upload (after convert/validate) and Dashboard (saved dataset, no Run visit).
// Round 10 (L2): a build can be stopped while the engine works (BuildScheduleOpts.signal, the Stop beside the status
// line). A stopped build saves no run, sends no "build failed" note and files nothing; the toast says so. The engine on
// the server runs on to its own time limit (scheduler/limits.py ENGINE_BUDGET_S) and its answer is dropped.
// 2026-11-05 (the Builder's decision 1): a build never saves a Monday-to-Thursday time conflict. Locked rows that clash
// (Master sheet letters on a first build, a head's locks on a rebuild) are released to the scheduler one side at a time
// (build-schedule-seed releaseLockedClashes); the page is told first (onClashingLetters: Build or Back) and a result
// that still held a clash would be refused, never offered with a "Save anyway".
// 2026-11-06 (the Builder's live QA, Set B): a first build from the Build page or the Dashboard skipped the Master
// sheet's letters, since the convert's rows lived only in the Upload page's memory; Upload's own Build applied them.
// The seed is now stored with the checked dataset (CreateDataset.masterSeed, read back by GET …/datasets/{id}), and a
// build with no `seed` of its own (undefined) and no head reads it from there (deps.getDataset), so every build
// button locks the letters. `seed: null` still means no seed on purpose.
// EGM review (2026-11-11, PR 4b-1): a build from Upload or the Dashboard runs the room check on exactly what it is about
// to build (the same dataset, starting rows, locks, scope and room decisions) before the engine places anyone. With a
// room recommendation open it builds NOTHING (RoomRecommendationsOpen): the page sends Erin to the Build page, whose one
// click accepts them and builds, so a room a recommended move would bring back to its seats is not left OVER ROOM.
// (Since the owner's 2026-11-20 decision a build keeps the Master sheet's own placements and rows saved with the room
// confirmed in such a room, and the fire limit moves every other locked row out of it.) A room check that fails stops
// the build too (it never builds blind).
// 2026-11-20 (the owner, 2026-11-19 late: the TBA question): before the room check, a term that has not answered "Place
// students in classes with no set time (TBA)?" is asked once (onTbaQuestion, tba-question.ts placeTbaFor) when the
// build's programs use such a class; the answer is saved to the term (deps.saveTbaAnswer) and sent as
// settings.placeTba. Back builds nothing (BuildBackedOut). A result with a new row in a class the build does not use is
// refused before it is saved (section-kind.ts rowsBuildMayNotAdd), as the server refuses it.
import * as api from "@/lib/api";
import { ApiError } from "@/lib/api";
import { engineProgramsArg, programsReadyToRun } from "@/lib/build-schedule-defaults";
import {
  keptLockedCount,
  keptToastTail,
  lockedStart,
  type LockedStart,
  markReleasedUnplaced,
  masterSeedOf,
  NEWER_DATASET_PREFIX,
  releasedWarnings,
  seedWarnings,
  type MasterSeed,
  type ReleasedLetter,
  type SeedResult,
} from "@/lib/build-schedule-seed";
import { buildInputs, datasetWithChoices, datasetWithRoomMoves, roomData, SheetQuestionsPendingError, withUploadAnswers, type ChoiceDeps } from "@/lib/build-choices";
import { pendingSheet } from "@/lib/sheet-questions";
import { ACCEPT_DECISIONS_MAX, decisionWire, ROOM_DECISIONS_MAX } from "@/lib/room-decisions";
import { clashSentence, hardConflicts, NEVER_SAVED } from "@/lib/final-check";
import { WARNING_MAX_CHARS } from "@/lib/warning-collapse";
import { cutWhole } from "@/lib/choices";
import { overMaxCountWords } from "@/lib/over-max";
import { pairKey } from "@/lib/validator";
import { roomConfirmedWire } from "@/lib/room-keep";
import { rowsBuildMayNotAdd, unfillableMessage } from "@/lib/section-kind";
import { placeTbaFor, type TbaQuestion } from "@/lib/tba-question";
import { assertBuildExemptRules, exemptRulesForBuild, sameExemptRules, type ExemptRuleQuestion } from "@/lib/exempt-rule";
import { lockedPairsOf } from "@/lib/preferences";
import { markCheckAfterBuild } from "@/lib/check-after-build";
import { getSessionValue } from "@/lib/session";
import { showToast } from "@/lib/toast";
import {
  SETTINGS_DEFAULTS,
  type Assignment,
  type CreateRunBody,
  type Dataset,
  type DatasetFull,
  type RoomCheckRequest,
  type RoomCheckResult,
  type Run,
  type ScheduleRequest,
  type ScheduleResult,
  type Settings,
  type StoppedEarly,
  type Term,
  type TermWithHead,
  type Version,
  type VersionData,
} from "@/lib/types";

export { engineProgramsArg, programsReadyToRun } from "@/lib/build-schedule-defaults";
export { NEWER_DATASET_NOTE } from "@/lib/build-schedule-seed";

/** The createRun 409 that means another tab saved a dataset since this page loaded (round 8, G01). */
export const isNewerDatasetConflict = (e: unknown): boolean =>
  e instanceof ApiError && e.status === 409 && e.message.startsWith(NEWER_DATASET_PREFIX);

function acknowledgedWarnings(): string[] {
  try {
    const v: unknown = JSON.parse(getSessionValue("ackWarnings") ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Round 10 (L2): the stages buildAndSaveRun reports (onStage). Stop is offered during BUILD_STAGE only: once the
 *  engine has answered and the run is being saved, it is too late to stop. */
export const BUILD_STAGE = "Building the schedule";
export const SAVE_STAGE = "Saving the run";
/** Round 10 (L2): the toast of a stopped build, on every build path (Upload, Dashboard, Run). It names the run only:
 *  on Upload the checked dataset (and a pick's dataset) is saved before the build starts, and stays. */
export const STOPPED_TOAST = { tone: "info", title: "Stopped. No run was saved.", text: "The build was stopped before it kept a schedule. Build again when you're ready." } as const;

/** EGM review (2026-11-11): the room check found room recommendations nobody has accepted, so the build did not run
 *  (Upload and the Dashboard send Erin to the Build page, which lists them under "Accept recommendations and build").
 *  Not a failure: no "Build failed" toast. */
export class RoomRecommendationsOpen extends Error {
  readonly count: number;
  constructor(count: number) {
    super(`${count} room recommendation${count === 1 ? "" : "s"} to accept first.`);
    this.name = "RoomRecommendationsOpen";
    this.count = count;
  }
}
/** Where Upload and the Dashboard send Erin for RoomRecommendationsOpen: the Build page, which lists them. */
export const ROOM_RECOMMENDATIONS_HREF = "/run";
/** The toast for RoomRecommendationsOpen: nothing was built. On Upload and the Dashboard ("other") it says the Build
 *  page lists them; on the Build page itself ("build": Codex review, #144, the rooms changed since the page checked
 *  them, say a newer upload) it says they are listed above Build, with `accepted`, the decisions the click before it
 *  saved, which stay saved. */
export function roomRecommendationsToast(e: RoomRecommendationsOpen, page: "build" | "other" = "other", accepted = 0) {
  const n = e.count;
  if (page === "other") {
    return { tone: "info", title: `${n} room recommendation${n === 1 ? "" : "s"} to review`, text: "Nothing was built yet. The Build page lists them: accept them there and the build runs." } as const;
  }
  return {
    tone: "info",
    title: `${n} room recommendation${n === 1 ? "" : "s"} to accept first`,
    text:
      `Nothing was built: the rooms changed since they were checked${accepted ? ` (the ${accepted} room decision${accepted === 1 ? "" : "s"} you accepted ${accepted === 1 ? "was" : "were"} saved)` : ""}. ` +
      `${n === 1 ? "It is" : "They are"} listed above Build: accept ${n === 1 ? "it" : "them"} to build.`,
  } as const;
}
/** A room check that failed before a build: nothing is built (EGM review: a build never runs without knowing whether a
 *  room move is recommended). */
export const roomCheckFailed = (why: string) => `The rooms couldn't be checked before the build, so nothing was built (${why}). Try again in a moment.`;

/** The room check on exactly the request a build is about to send (its dataset, starting rows, locks, scope and room
 *  decisions), before the engine places anyone (EGM review, 2026-11-11; Codex review, #144: on EVERY attempt, a retry
 *  from a newer upload included). A check that fails builds nothing (roomCheckFailed); a recommendation nobody has
 *  accepted builds nothing either (RoomRecommendationsOpen), unless `unsignedOk` and this server could not sign the
 *  check (no signing key, a preview or a dev server: nothing can be accepted there, so the Build page builds without
 *  them and says so, UNSIGNED_CHECK_WORDS). */
export async function roomsBeforeBuild(
  roomCheck: BuildDeps["roomCheck"],
  body: RoomCheckRequest,
  opts: { signal?: AbortSignal; unsignedOk?: boolean } = {},
): Promise<RoomCheckResult> {
  let check: RoomCheckResult;
  try {
    check = await roomCheck(body, { signal: opts.signal });
  } catch (e) {
    if (api.stopped(e)) throw e;
    throw new Error(roomCheckFailed(e instanceof Error ? e.message : "no answer"));
  }
  throwIfStopped(opts.signal);
  const open = check.recommendations.length;
  if (open && !(opts.unsignedOk && !check.verdict?.sig)) throw new RoomRecommendationsOpen(open);
  return check;
}

/** Round 10 (L2): `signal` has been stopped: the error a stopped call fails with (ApiError code "aborted"), thrown. */
export function throwIfStopped(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw api.abortedError(signal.reason, signal);
}

/** What a build calls on the way (round 10, L2), injectable like datasetWithChoices' deps so a node test can show
 *  that a stopped build saves no run and files nothing. The pages pass none: the real calls. */
export interface BuildDeps {
  choices?: ChoiceDeps;
  engine: (body: ScheduleRequest, opts: { signal?: AbortSignal; reportTermId: string }) => Promise<ScheduleResult>;
  /** EGM review (2026-11-11): the engine's room_check, run on the build's own request before it builds */
  roomCheck: (body: RoomCheckRequest, opts: { signal?: AbortSignal }) => Promise<RoomCheckResult>;
  createRun: (termId: string, body: CreateRunBody) => Promise<{ run: Run; version: Version }>;
  /** 2026-11-06: the dataset's meta with the Master seed stored at its upload (`masterSeed`), read for a first build
   *  the caller passes no `seed` to (undefined); the tables it also carries are not used. */
  getDataset: (termId: string, datasetId: string) => Promise<Pick<DatasetFull, "masterSeed">>;
  toast: typeof showToast;
  archive: (opts: Parameters<typeof import("./auto-archive").archiveRunInBackground>[0]) => Promise<void>;
  /** 2026-11-20: the term's answer to the TBA question, saved on its own (never through the slider autosave). Review
   *  (2026-11-21): resolves the term as saved, so the page's copy shows the answer (BuildScheduleOpts.onTermSaved). */
  saveTbaAnswer?: (termId: string, answer: boolean) => Promise<Term | void>;
  /** 2026-11-20 (the owner, either-or exemptions): the exempt answers (per program and cell) the build just asked for, saved on the
   *  term (Term.exemptRules), so the next datasetWithChoices read applies it (exempt-rule.ts). Resolves the term as saved. */
  saveExemptRules?: (termId: string, answers: Record<string, string>) => Promise<Term | void>;
  /** 2026-11-20: a build saved: Review results starts the check after a build once (check-after-build.ts). Never throws. */
  markCheck?: (termId: string, runId: string) => void;
}
const saveTbaAnswer = async (termId: string, answer: boolean): Promise<Term> =>
  (await api.patchTerm(termId, { settingsDefaults: { placeTba: answer } })).term;
const saveExemptRules = async (termId: string, answers: Record<string, string>): Promise<Term> =>
  (await api.patchTerm(termId, { exemptRules: answers })).term;
const BUILD_DEPS: BuildDeps = {
  saveTbaAnswer,
  saveExemptRules,
  markCheck: markCheckAfterBuild,
  engine: (body, opts) => api.engine("schedule", body, opts),
  roomCheck: (body, opts) => api.engine("room_check", body, opts),
  createRun: api.createRun,
  getDataset: api.getDataset,
  toast: showToast,
  archive: async (opts) => (await import("./auto-archive")).archiveRunInBackground(opts),
};

/** A build finished or failed: a toast now (and the tab title, when it is in the background). Used by every build path
 *  (Upload, Dashboard, Run). Round 10 (L2): a build stopped with its Stop is neither: reportBuildStopped. */
export function reportBuildOutcome(
  outcome:
    | { ok: true; termName: string; run: Run; summary: Run["summary"]; kept?: number }
    | { ok: false; termName: string; error: string },
  deps: Pick<BuildDeps, "toast"> = BUILD_DEPS,
): void {
  const { toast: showToast } = deps;
  if (outcome.ok) {
    const s = outcome.summary;
    showToast({
      tone: s.unplaced ? "info" : "ok",
      title: `Run #${outcome.run.number} built`,
      text:
        `${s.assignments} placements · ${s.unplaced} unplaced · ${overMaxCountWords(s.overCapacitySections)}` + // a section past its max or a room past its seats, once each (Builder's decision 4)
        (outcome.kept === undefined ? "" : keptToastTail(outcome.kept)),
    });
  } else {
    showToast({ tone: "bad", title: "Build failed", text: outcome.error });
  }
}

/** Round 10 (L2): a build stopped with its Stop: the toast (nothing failed, nothing was built). */
export function reportBuildStopped(toast: typeof showToast = showToast): void {
  toast({ ...STOPPED_TOAST });
}

/** What the page is told before the engine runs when locked rows clashed (the Builder's decision 1): each released
 *  row with the side that stays locked, the overlap and the sections of its course that fit the student's week. */
export interface ClashingLetters {
  /** "master": the Master sheet's letters on a first build; "head": the current schedule's locks on a rebuild */
  source: "master" | "head";
  released: ReleasedLetter[];
  dataset: Pick<Dataset, "sections" | "students">;
}

export interface BuildScheduleOpts {
  term: TermWithHead;
  dataset: Dataset;
  datasetId: string;
  /** Head version when re-running; omit for a first build. */
  head?: VersionData | null;
  settings?: Partial<Settings>;
  label?: string;
  /** Keep locks from the head version (default true). */
  keepLocks?: boolean;
  /** Round 8 (F03): the Master sheet's section letters, kept as locked placements on a first build (no head).
   *  2026-11-06: left out (undefined), a first build reads the seed stored with the dataset (deps.getDataset
   *  masterSeed); null means no seed on purpose (Upload's retry on another upload's dataset, seedForAttempt). */
  seed?: MasterSeed | null;
  /** What the build is doing now, for a status line (BUILD_STAGE, then SAVE_STAGE). */
  onStage?: (stage: string) => void;
  /** Locked rows clashed and one side of each pair is left to the scheduler: asked before the engine runs, with the
   *  details for a dialog (ClashingLettersDialog). Resolve true to build, false to go back (BuildBackedOut: nothing is
   *  built, no toast). Without it the build goes on and the run's warnings say what was released. */
  onClashingLetters?: (info: ClashingLetters) => Promise<boolean>;
  /** 2026-11-20: the TBA question (TbaQuestionDialog's useTbaQuestion): resolve true (Yes), false (No) or null (Back:
   *  BuildBackedOut). Asked only while the term has not answered and the build uses a class with no set time. Without
   *  it an unanswered term builds as before (yes). */
  onTbaQuestion?: (q: TbaQuestion) => Promise<boolean | null>;
  /** 2026-11-20 (the owner, either-or exemptions): the exempt question, one per (program, cell) (ExemptRuleDialog's
   *  useExemptRuleQuestion): resolve the answers by cell key, or null (Back: BuildBackedOut). Asked only while a
   *  program with a multi-course either-or cell has an exempt student and no saved answer. Without it an unanswered
   *  program waives the whole requirement (the engine's fallback). */
  onExemptRules?: (q: ExemptRuleQuestion) => Promise<Record<string, string> | null>;
  /** Review (2026-11-21): the term as an answer the build asked for (exempt, TBA) saved it, for the page's copy of the
   *  term (AppProvider mergeTerm), so the Build page's 2. Policies and Upload show the answer and do not ask again. */
  onTermSaved?: (term: Term) => void;
  /** Round 10 (L2): the page's Stop. Stopped before the engine answers (or as it answers), nothing is saved and the
   *  call fails with ApiError code "aborted" (api.stopped); once the run is being saved it is too late. */
  signal?: AbortSignal;
}

/** Review (2026-11-21): the exempt question per (program, cell), asked the same way by every build (buildAndSaveRun, the
 *  Build page's build and its accept). Erin's answers on Upload and the term's saved exempt answers are read fresh
 *  first, so an answer saved since the page loaded (a colleague's, another tab's, the build that came before) is not
 *  asked again; a question about the exemptions sheet still open stops the build before anything is asked or saved
 *  (SheetQuestionsPendingError); a Stop pressed during the reads is honoured before the dialog opens. Then
 *  exemptRulesForBuild asks, on the dataset with Erin's answers on Upload written in. The answers, or "back". */
export async function exemptRulesNow(args: {
  termId: string;
  dataset: Dataset;
  programs: readonly string[];
  read: Pick<ChoiceDeps, "getChoices" | "getTerm">;
  ask?: (q: ExemptRuleQuestion) => Promise<Record<string, string> | null>;
  save: (answers: Record<string, string>) => Promise<void>;
  onTermRead?: (term: Awaited<ReturnType<ChoiceDeps["getTerm"]>>["term"]) => void;
  signal?: AbortSignal;
}): Promise<Record<string, string> | "back"> {
  const [choices, { term }] = await Promise.all([args.read.getChoices(args.termId), args.read.getTerm(args.termId)]);
  throwIfStopped(args.signal);
  args.onTermRead?.(term);
  const waiting = pendingSheet(choices.sheet?.questions ?? [], choices.sheet?.answers ?? []).length;
  if (waiting) throw new SheetQuestionsPendingError(waiting);
  return exemptRulesForBuild({
    term: { id: args.termId, exemptRules: term.exemptRules, settingsDefaults: term.settingsDefaults, approvedExemptionRules: term.approvedExemptionRules },
    dataset: withUploadAnswers(args.dataset, choices),
    programs: args.programs,
    ask: args.ask,
    save: args.save,
  });
}

/** What the engine built, before it is saved: enough for saveBuilt() to finish without a second engine run. */
export interface Built {
  dataset: Dataset;
  datasetId: string;
  result: ScheduleResult;
  warnings: string[];
  programs: string[];
  selected: string[];
  seeded: SeedResult | null;
  kept: number;
}

/** The user answered Back to the clashing-letters question: nothing is built or saved, and nothing is reported (they
 *  chose it). The pages treat it like a Stop. */
export class BuildBackedOut extends Error {
  constructor() {
    super("The build was not started.");
    this.name = "BuildBackedOut";
  }
}

/** Review (2026-11-21): the exempt step of the Build page's "Accept recommendations and build" (run/page.tsx confirm):
 *  the exempt question as every build asks it (`ask`, exemptRulesNow behind the page's askExemptRules, told when an
 *  answer given in its dialog is saved), Back throwing BuildBackedOut. `moved`: the answers the build will use differ
 *  from `shown`, the ones the room check on the page ran on, because the dialog saved one or because one was saved
 *  elsewhere since the page checked (another tab's build, a colleague under 2. Policies: the term is read fresh and the
 *  page is not told). Either way the accept's write would refuse the check shown, so the rooms are checked again before
 *  the first accept (acceptThenBuild's `confirm` answers `moved`). */
export async function exemptAnswersForAccept(
  shown: Record<string, string>,
  ask: (onSaved: () => void) => Promise<Record<string, string> | "back">,
): Promise<{ rules: Record<string, string>; moved: boolean }> {
  let saved = false;
  const rules = await ask(() => {
    saved = true;
  });
  if (rules === "back") throw new BuildBackedOut();
  return { rules, moved: saved || !sameExemptRules(rules, shown) };
}

const STOPPED_WORDS: Record<StoppedEarly, string> = { place: "placing students", second_pass: "running its second pass", improve: "improving the schedule", balance: "balancing sections" };

/** The engine answered a schedule with a Monday-to-Thursday clash (it never makes one itself; only locked rows the
 *  release could not reach, a student outside the run's programs, could carry one). Refused, never saved: the
 *  message names the first pair. The server refuses the same body too (store.ts checkAssignments). */
export function clashingResultMessage(
  found: readonly [string, string, string][],
  scope?: { dataset: Pick<Dataset, "students">; programs: readonly string[] },
): string {
  const [aid] = found[0];
  // PR #131 review: the one way a clash reaches here is a student the run does not place (their program is not in
  // the build), whose locked pair the release leaves alone; the message says so and what to do, since on a first
  // build there is no schedule to unlock anything in
  const program = scope?.programs.length ? scope.dataset.students.find((s) => s.andrewId === aid)?.program : undefined;
  const outside = program !== undefined && !scope!.programs.includes(program);
  return (
    `The schedule still has ${found.length} time conflict${found.length === 1 ? "" : "s"}: ${clashSentence(found)}. ` +
    `${NEVER_SAVED}, so nothing was saved. ` +
    (outside
      ? `${aid} is in ${program}, a program this build does not schedule, so its placements were kept as they are. Give that program a core list so it is built too, or change one of the two placements (in Review, or on a first build in the Master sheet), then build again.`
      : "Unlock or move one of the two in the current schedule, then build again.")
  );
}

/** Locked rows clashed and one side of each pair was released: the page is asked first (onClashingLetters: Build or
 *  Back); Back is BuildBackedOut. Nothing released, or no hook: the build goes on. */
export async function confirmReleased(start: LockedStart, dataset: Dataset, onClashingLetters: BuildScheduleOpts["onClashingLetters"]): Promise<void> {
  if (!start.released.length || !onClashingLetters) return;
  const go = await onClashingLetters({ source: start.source, released: start.released, dataset });
  if (!go) throw new BuildBackedOut();
}

/** After the engine answered: a released row it could not place elsewhere stays in needs-attention with the clash and
 *  the real alternates named (markReleasedUnplaced; never put back as a locked clash; a "requirement not met" row
 *  gets the clash only), the kept count is the engine's when it reports one, and the run's warnings about the seed
 *  or the released locks are worded. `seededFromMaster` is the CreateRun field of a seeded first build (undefined
 *  otherwise). Mutates `result.unplaced`. */
export function lockedOutcome(
  start: LockedStart,
  result: Pick<ScheduleResult, "assignments" | "unplaced">,
  dataset: Dataset,
): { seeded: SeedResult | null; kept: number; warnings: string[]; seededFromMaster: CreateRunBody["seededFromMaster"] } {
  const { seeded, released, source } = start;
  const attention = markReleasedUnplaced(released, result, dataset, source);
  const kept = seeded ? keptLockedCount(result, seeded.kept) : 0;
  const warnings = seeded ? seedWarnings({ ...seeded, kept }, released, attention) : releasedWarnings(released, attention);
  return { seeded, kept, warnings, seededFromMaster: seeded ? { kept, unknown: seeded.unknown, notInDataset: seeded.notInDataset } : undefined };
}

/** Run the scheduler with recommended defaults and save as a new engine run. */
export async function buildAndSaveRun(
  opts: BuildScheduleOpts,
  deps: BuildDeps = BUILD_DEPS,
): Promise<{ run: Run; version: Version; programs: string[] }> {
  const { term } = opts;
  if (term.status !== "open") throw new Error("This term is closed. Open or start a new term to build a schedule.");
  // 2026-11-20 (the owner): an either-or cell with no office pick takes the first course by default (no "which default"
  // question), so a build is no longer blocked on choices; it still blocks on a question about the exemptions sheet
  // (SheetQuestionsPendingError) and on the exempt question per program and cell (exemptRulesForBuild, below).
  try {
    return await buildAndSaveRunInner({ ...opts, term }, deps);
  } catch (e) {
    // round 10 (L2): stopped with its Stop: the toast says no run was saved
    if (api.stopped(e)) {
      reportBuildStopped(deps.toast);
      throw e;
    }
    // a build on an upload the term has since replaced is retried by the page from the newest one: no failed note for it
    const staleDataset = e instanceof ApiError && e.status === 409 && e.message.startsWith("A newer dataset was saved");
    // Back on the clashing-letters question is the user's own choice, and room recommendations to accept first send
    // the page to the Build page: nothing failed, nothing to say here
    if (!staleDataset && !(e instanceof BuildBackedOut) && !(e instanceof RoomRecommendationsOpen)) {
      reportBuildOutcome({ ok: false, termName: term.name, error: e instanceof Error ? e.message : "Something went wrong." }, deps);
    }
    throw e;
  }
}

async function buildAndSaveRunInner(opts: BuildScheduleOpts, deps: BuildDeps): Promise<{ run: Run; version: Version; programs: string[] }> {
  const { term, head = null, keepLocks = true, signal } = opts;
  throwIfStopped(signal); // round 10 (L2): stopped already: not even the picks' dataset is written
  // 2026-11-20 (the owner, either-or exemptions): the exempt question per (program, cell), before the picks' dataset is
  // built, so the just-saved answer is read by datasetWithChoices (getTerm) and written on the dataset the run uses.
  // Asked once per multi-course either-or cell with an exempt student and no answer for its exact course list (a cell
  // the Curriculum map changed asks again); Back builds nothing.
  const exemptScope = engineProgramsArg(opts.dataset.programs.map((p) => p.name), programsReadyToRun(opts.dataset, term.programsInScope));
  // review (2026-11-20): asked on the dataset with Erin's answers on Upload written in (withUploadAnswers), so an
  // exemption that comes from an answer about the exemptions sheet is asked about too, as the build applies it; review
  // (2026-11-21): from a fresh read of the term and the answers, after the exemptions sheet's own questions
  const exemptRules = await exemptRulesNow({
    termId: term.id,
    dataset: opts.dataset,
    programs: exemptScope,
    read: deps.choices ?? api,
    ask: opts.onExemptRules,
    save: async (a) => {
      const saved = await (deps.saveExemptRules ?? saveExemptRules)(term.id, a);
      if (saved) opts.onTermSaved?.(saved);
    },
    signal,
  });
  if (exemptRules === "back") throw new BuildBackedOut();
  throwIfStopped(signal);
  // PR 4b-1: with the term's room decisions, which the engine applies (the ones that still fit) before it places anyone
  // 2026-11-20 (the build plan 4): the locks the build keeps, so a student's preference never adds a second course to
  // a requirement a locked row holds (only read with the term's preferences setting on)
  const { dataset, datasetId, roomDecisions, usePreferences } = await datasetWithChoices(term.id, opts.dataset, opts.datasetId, deps.choices, lockedPairsOf(head, keepLocks));
  assertBuildExemptRules(exemptRules, dataset);

  const selected = programsReadyToRun(dataset, term.programsInScope);
  if (!selected.length) {
    throw new Error(
      "No programs ready to schedule yet. Need students and core courses for at least one program in this term.",
    );
  }

  const allNames = dataset.programs.map((p) => p.name);
  const programs = engineProgramsArg(allNames, selected);
  // 2026-11-20: the TBA question, before anything else is checked or built (Back builds nothing)
  const placeTba = await placeTbaFor({
    term,
    dataset,
    programs,
    ask: opts.onTbaQuestion,
    save: async (a) => {
      const saved = await (deps.saveTbaAnswer ?? saveTbaAnswer)(term.id, a);
      if (saved) opts.onTermSaved?.(saved);
    },
  });
  if (placeTba === "back") throw new BuildBackedOut();
  throwIfStopped(signal);
  const settings: Settings = {
    ...SETTINGS_DEFAULTS,
    ...term.settingsDefaults,
    ...opts.settings,
    placeTba,
    // 2026-11-20 (the build plan 4): the setting the dataset's marks were made with (the same read of the term), never
    // a stale page's; store.ts createRun checks it against the term at commit
    usePreferences,
  };
  // A first build may start from the Master sheet's own section letters, locked (F03); a rebuild never re-seeds. On
  // either path two locked rows of one student that meet at once are not both kept: one side goes to the scheduler.
  // 2026-11-06: a caller with no seed of its own (the Dashboard, the Build page) gets the one stored with the dataset;
  // a rebuild, or a first build with the locks ignored, reads none
  const seed = opts.seed !== undefined ? opts.seed : head || !keepLocks ? null : masterSeedOf(await deps.getDataset(term.id, opts.datasetId));
  // 2026-11-20 (the owner; room-keep.ts): the rows a room past its seats keeps, sent to the engine: the Master seed
  // stored with the dataset (read on every rebuild, where it seeds nothing, whatever `seed` the caller passed: the
  // Dashboard and Upload pass `seed: null` on a rebuild; none when the locks are ignored or a first build has no seed)
  // and the head version's room-confirm marker. The server works the same set out from stored data (store.ts createRun)
  const keepSeed: MasterSeed | null = !keepLocks ? null : head ? masterSeedOf(await deps.getDataset(term.id, opts.datasetId)) : seed;
  const keepPastRoom = { masterSeed: [...(keepSeed?.rows ?? [])], roomConfirmed: roomConfirmedWire(head?.version.roomConfirmedAt) };
  throwIfStopped(signal);
  const start = lockedStart({ seed, head, keepLocks, dataset, programs });
  const wire = roomDecisions.length ? { roomDecisions: roomDecisions.map(decisionWire) } : {};
  // EGM review (2026-11-11): the room check on exactly this request first. A recommendation nobody has accepted means
  // no build here (the Build page's one click accepts it and builds); a check that fails means no build either
  await roomsBeforeBuild(
    deps.roomCheck,
    {
      dataset,
      settings: {},
      programs,
      locks: keepLocks ? "keep" : "ignore",
      assignments: start.assignments,
      unplaced: start.unplaced,
      ...wire,
      stamp: { termId: term.id, datasetId: opts.datasetId, headVersionId: head?.version.id ?? null, decisionsKey: null, roomsKey: null },
    },
    { signal },
  );
  await confirmReleased(start, dataset, opts.onClashingLetters);

  throwIfStopped(signal);
  opts.onStage?.(BUILD_STAGE);
  const result = await deps.engine(
    {
      dataset,
      settings,
      programs,
      locks: keepLocks ? "keep" : "ignore",
      assignments: start.assignments,
      unplaced: start.unplaced,
      ...wire,
      ...keepPastRoom,
    },
    { signal, reportTermId: term.id },
  );
  // round 10 (L2): a Stop that landed as the engine answered still saves nothing
  throwIfStopped(signal);
  const { seeded, kept, warnings: lockWarnings } = lockedOutcome(start, result, dataset);
  // round 8: each cut before a character, never inside an emoji (store.ts createRun keeps an older tab's cut)
  const warnings = [...result.warnings.map((w) => cutWhole(w, WARNING_MAX_CHARS)), ...lockWarnings];
  if (result.stoppedEarly)
    warnings.push(`The build stopped at its time limit while ${STOPPED_WORDS[result.stoppedEarly]}; the schedule is complete but less balanced.`);

  // the schedule is clash-free by construction (the locked rows no longer clash and the engine never makes a clash);
  // were one left, it is refused here and by the server: there is no "Save anyway"
  const clashes = hardConflicts(dataset, result.assignments);
  if (clashes.length) throw new Error(clashingResultMessage(clashes, { dataset, programs }));
  // 2026-11-20: nobody new in a class the build does not use (a Z section; the TBA answer "no"); the server refuses it too
  const unfillable = rowsBuildMayNotAdd(dataset.sections, result.assignments, keptStartRows(start.assignments, dataset, programs), placeTba);
  if (unfillable.length) throw new Error(unfillableMessage(unfillable[0]));
  // PR 4b-1: a meeting Erin's decision moved is saved with the run's dataset, so the dashboard figure, the save gate
  // and the exports read the room it was placed into (times never change)
  const onRooms = await datasetWithRoomMoves(term.id, { dataset, datasetId }, opts.datasetId, result, deps.choices);
  const built: Built = { ...onRooms, result, warnings, programs, selected, seeded, kept };
  return saveBuilt(opts, built, deps);
}

/** The start rows a build keeps where they are, as `${andrewId}|${course}|${key}`: the locked ones, and every row of a
 *  student outside the build's programs ([] = every program). rowsBuildMayNotAdd's `kept`. */
export function keptStartRows(
  rows: readonly Assignment[],
  dataset: Pick<Dataset, "students">,
  programs: readonly string[],
): Set<string> {
  const scope = new Set(programs);
  const program = new Map(dataset.students.map((st) => [st.andrewId, st.program]));
  const outside = (aid: string) => scope.size > 0 && !scope.has(program.get(aid) ?? "");
  return new Set(rows.filter((a) => a[3] || outside(a[0])).map((a) => `${pairKey(a[0], a[1])}|${a[2]}`));
}

/** Save what the engine built as a new engine run (the second half of a build). A Stop is not offered here (round 10,
 *  L2): once the engine has answered, saving is too late to stop. */
export async function saveBuilt(opts: BuildScheduleOpts, built: Built, deps: BuildDeps = BUILD_DEPS): Promise<{ run: Run; version: Version; programs: string[] }> {
  const { term, head = null, label } = opts;
  const { dataset, datasetId, result, warnings, programs, selected, seeded, kept } = built;
  opts.onStage?.(SAVE_STAGE);
  const headRunId = term.headRunId;
  const { run, version } = await deps.createRun(term.id, {
    kind: "engine",
    datasetId,
    settings: result.settings,
    programs,
    label: label?.trim() || undefined,
    baseRunId: headRunId,
    source: head && headRunId ? { runId: headRunId, versionId: head.version.id } : null,
    assignments: result.assignments,
    unplaced: result.unplaced,
    summary: result.summary,
    timingMs: result.timingMs,
    stoppedEarly: result.stoppedEarly ?? null, // round 10 (L1): the stage the engine's time limit stopped it in
    warnings,
    acknowledgedWarnings: acknowledgedWarnings(),
    ...(seeded ? { seededFromMaster: { kept, unknown: seeded.unknown, notInDataset: seeded.notInDataset } } : {}),
    ...roomData(result), // PR 4b-1: the decisions it applied (the server records them) and any room left past its seats
  });
  reportBuildOutcome({ ok: true, termName: term.name, run, summary: run.summary, ...(seeded ? { kept } : {}) }, deps);
  // 2026-11-20: Review results starts the check after a build once for this run (Erin applies its suggestions; it may
  // save one move by itself on version 1, build-check.ts runBuildCheck)
  try {
    deps.markCheck?.(term.id, run.id);
  } catch {
    /* a mark that can't be set never fails a saved build */
  }

  await deps.archive({
    term,
    dataset,
    runId: run.id,
    versionId: version.id,
    assignments: result.assignments,
    unplaced: result.unplaced,
    settings: result.settings,
    programs: selected,
    datasetId,
    runMeta: {
      term: term.name,
      number: run.number,
      version: version.number, // round 10 (F5): the build's v1, stamped "Run #3 v1"
      status: run.status,
      practice: run.practice,
      dataMode: term.dataMode,
    },
  });

  return { run, version, programs: selected };
}

/** EGM review (2026-11-11): the words for a room check this server can't sign (no signing key: a preview or a dev
 *  server): its recommendations can't be accepted (the write refuses them), so the build runs without them. */
export const UNSIGNED_CHECK_WORDS =
  "This server has no signing key (a preview or a dev server), so a room recommendation can't be accepted here. The build runs without them and leaves the Master sheet's placements where they are. A room past its seats shows as OVER ROOM.";

/** A build that failed after the accept before it: the failure's words say the decisions were saved (they were,
 *  whatever the build did), so nobody accepts them twice or thinks nothing happened. */
export const buildFailureText = (error: string, accepted = 0): string =>
  accepted ? `${error} ${accepted} room decision${accepted === 1 ? " was" : "s were"} saved; build again when ready.` : error;

/** Review (2026-11-21): Back on a question asked after an accept saved room decisions (the TBA question, the clashing
 *  letters on a retry): nothing was built, and the toast says the decisions stay. null when none were saved. */
export const backedOutAfterAccept = (accepted = 0) =>
  accepted ? { tone: "info" as const, title: "Nothing was built", text: buildFailureText("You went back, so no schedule was built.", accepted) } : null;

/** The recommendations one accept takes, in order: as many as fit in ACCEPT_DECISIONS_MAX decisions (at least one). */
export function acceptBatch<R extends { decisions: readonly unknown[] }>(recommendations: readonly R[]): R[] {
  const out: R[] = [];
  let n = 0;
  for (const r of recommendations) {
    if (out.length && n + r.decisions.length > ACCEPT_DECISIONS_MAX) break;
    out.push(r);
    n += r.decisions.length;
  }
  return out;
}

/** Batches an accept may take before the build (ROOM_DECISIONS_MAX / ACCEPT_DECISIONS_MAX, and one more): anything still
 *  open after them is the build's own room check to say (RoomRecommendationsOpen). */
const ACCEPT_ROUNDS_MAX = Math.ceil(ROOM_DECISIONS_MAX / ACCEPT_DECISIONS_MAX) + 1;

/** EGM review (2026-11-11): the Build page's "Accept recommendations and build", in its order: (1) a check this server
 *  could not sign is never sent to the write (it would be refused, again and again): the build runs without it and the
 *  toast says so; (2) the clashing-letters question first (`confirm`; Back, BuildBackedOut, accepts nothing); (3) the
 *  recommendations written as decisions, ACCEPT_DECISIONS_MAX at a time, each batch in one transaction, with a fresh
 *  signed check (`fresh`) before the next, since each batch changes the rooms (Codex review of #144); a refusal, say
 *  a 409 after the rooms changed, checks the rooms again and builds nothing, saying how many were saved before it;
 *  (4) the build, told the question was answered and how many decisions were saved (its failure says so:
 *  buildFailureText). Review (2026-11-21): when `confirm` says the exempt answers differ from the ones the shown check
 *  ran on (one saved on the click, or elsewhere since the page checked: the write digests the term's answers), the
 *  rooms are checked again before the first batch, which is accepted only as Erin was shown it (the rule between
 *  batches); a check that came out otherwise stops, and nothing is accepted or built. Returns which way it went. */
export async function acceptThenBuild(
  check: Pick<RoomCheckResult, "recommendations" | "verdict">,
  deps: {
    /** the questions before anything is accepted (Back: BuildBackedOut); true when the exempt answers the room check
     *  reads differ from the ones the shown check ran on (saved on the click, or elsewhere since), so the rooms are
     *  checked again before the first accept */
    confirm: () => Promise<boolean | void>;
    /** the write (its answer's `decisionsKey`: the term's decisions as they are after it) */
    accept: (verdict: RoomCheckResult["verdict"], accept: { id: string }[]) => Promise<{ decisionsKey?: string } | void>;
    /** a new room check on the term as it is now (after a batch was saved) */
    fresh: () => Promise<Pick<RoomCheckResult, "recommendations" | "verdict">>;
    build: (opts: { confirmed: boolean; accepted: number }) => Promise<void>;
    recheck: () => void;
    toast: typeof showToast;
  },
): Promise<"unsigned" | "backed_out" | "not_accepted" | "built"> {
  if (!check.verdict?.sig) {
    deps.toast({ tone: "info", title: "Built without the room recommendations", text: UNSIGNED_CHECK_WORDS });
    await deps.build({ confirmed: false, accepted: 0 });
    return "unsigned";
  }
  let answered: boolean | void;
  try {
    answered = await deps.confirm();
  } catch (e) {
    if (e instanceof BuildBackedOut) return "backed_out";
    deps.toast({ tone: "bad", title: "The room recommendations were not accepted", text: e instanceof Error ? e.message : "Something went wrong." });
    return "not_accepted";
  }
  let current = check;
  let accepted = 0;
  const failed = (e: unknown) => {
    const why = e instanceof Error ? e.message : "Something went wrong.";
    const saved = accepted ? ` ${accepted} room decision${accepted === 1 ? " was" : "s were"} saved before it.` : "";
    deps.toast({ tone: "bad", title: "The room recommendations were not accepted", text: `${why}${saved}` });
    deps.recheck();
    return "not_accepted" as const;
  };
  // EGM review of round 4: a later batch is accepted only when the batch just saved is the only change (the same files,
  // head and Rooms page; the term's decisions exactly what the accept answered) and it holds only recommendations Erin
  // was shown, each with the room she was shown. Anything else (a colleague's change meanwhile, a plan that came out
  // differently) stops, says how many were saved, and lists the rest above Build for her to look at.
  const first = check.verdict;
  const shown = new Map(check.recommendations.map((r) => [r.id, r]));
  const asShown = (r: (typeof check.recommendations)[number]) => {
    const s = shown.get(r.id);
    return !!s && s.toRoom === r.toRoom && s.ids.join("\n") === r.ids.join("\n");
  };
  /** A check made since holds only what Erin was shown, on the same files, head and Rooms page, with the term's room
   *  decisions as `decisionsKey` says they are now. */
  const asShownNow = (now: typeof check, decisionsKey: string | null | undefined) => {
    const v = now.verdict;
    return (
      !!v?.sig &&
      v.decisionsKey === decisionsKey &&
      v.roomsKey === first.roomsKey &&
      v.datasetId === first.datasetId &&
      v.headVersionId === first.headVersionId &&
      now.recommendations.every(asShown)
    );
  };
  // review (2026-11-21): an exempt answer saved on this click, or elsewhere since the page's check, changed what the
  // check ran on, so the write would refuse the check the page showed (run on other data): the rooms are checked again
  // first, with nothing accepted yet
  if (answered) {
    try {
      current = await deps.fresh();
    } catch (e) {
      return failed(e);
    }
    if (!current.recommendations.length) {
      await deps.build({ confirmed: true, accepted: 0 }); // the answer left no room to move: the build's own check runs
      return "built";
    }
    if (!asShownNow(current, first.decisionsKey)) {
      deps.toast({ tone: "info", ...RECHECKED_WORDS });
      deps.recheck();
      return "not_accepted";
    }
  }
  for (let round = 1; ; round++) {
    const batch = acceptBatch(current.recommendations);
    let answer: { decisionsKey?: string } | void;
    try {
      answer = await deps.accept(current.verdict, batch.map((r) => ({ id: r.id })));
    } catch (e) {
      return failed(e);
    }
    accepted += batch.reduce((n, r) => n + r.decisions.length, 0);
    if (batch.length === current.recommendations.length || round >= ACCEPT_ROUNDS_MAX) break;
    try {
      current = await deps.fresh(); // the batch just saved changed the rooms (and the check's stamp)
    } catch (e) {
      return failed(e);
    }
    if (!current.recommendations.length) break;
    if (!asShownNow(current, answer?.decisionsKey)) {
      deps.toast({ tone: "info", ...partialAcceptWords(accepted) });
      deps.recheck();
      return "not_accepted";
    }
  }
  await deps.build({ confirmed: true, accepted });
  return "built";
}

/** Review (2026-11-21): the rooms were checked again with the exempt answers saved now (one given on the click, or one
 *  saved elsewhere since the page checked them) and came out otherwise than shown, so nothing was accepted and nothing
 *  was built. */
export const RECHECKED_WORDS = {
  title: "The room recommendations changed",
  text: "The rooms were checked again with the exempt answers saved now and came out differently, so nothing was accepted and nothing was built. The answers stay saved. The new recommendations are listed above Build: accept them to build.",
};

/** EGM review of round 4: the rooms changed between two batches of one accept, so it stopped (nothing more accepted,
 *  nothing built). */
export const partialAcceptWords = (accepted: number) => ({
  title: `${accepted} room decision${accepted === 1 ? "" : "s"} saved; the rest need a look`,
  text: "The rooms changed while they were being accepted (a colleague's change, or a recommendation that came out differently), so nothing more was accepted and nothing was built. The rest are listed above Build: accept them to build.",
});

/** PR 4b-1: what the room check runs on: the build's own dataset (build-choices.ts buildInputs, nothing saved), its
 *  locks (lockedStart: the Master seed on a first build, the head's locks on a rebuild, kept or ignored) and scope. */
interface RoomCheckOpts {
  term: Pick<TermWithHead, "id" | "latestDatasetId">;
  dataset: Dataset;
  head?: VersionData | null;
  keepLocks?: boolean;
  /** the Master seed on a first build with the locks kept; null otherwise (lockedStart) */
  seed?: MasterSeed | null;
  /** the engine's programs argument ([] = all) */
  programs: string[];
  signal?: AbortSignal;
}

/** PR 4b-1: the rooms as the next build will find them (the engine's `room_check`): each saved decision's status, the
 *  recommendations pre-picked for Erin, the rooms no room fits and the units it can't size, with a verdict stamped with
 *  the term's latest dataset, its head version and the keys of its decisions and room inputs (GET …/rooms), which the
 *  decision write compares. The Build page calls it with its own choices (Keep locks, programs). */
export async function checkRooms(
  opts: RoomCheckOpts,
  deps: { choices?: Omit<ChoiceDeps, "createDataset">; engine?: (body: RoomCheckRequest, o: { signal?: AbortSignal }) => Promise<RoomCheckResult> } = {},
): Promise<RoomCheckResult> {
  const { term, head = null, keepLocks = true, programs } = opts;
  const inputs = await buildInputs(term.id, opts.dataset, deps.choices, lockedPairsOf(head, keepLocks));
  const start = lockedStart({ seed: opts.seed ?? null, head, keepLocks, dataset: inputs.dataset, programs });
  const run = deps.engine ?? ((body, o) => api.engine("room_check", body, o));
  return run(
    {
      dataset: inputs.dataset,
      settings: {},
      programs,
      locks: keepLocks ? "keep" : "ignore",
      assignments: start.assignments,
      unplaced: start.unplaced,
      ...(inputs.roomDecisions.length ? { roomDecisions: inputs.roomDecisions.map(decisionWire) } : {}),
      stamp: {
        termId: term.id,
        datasetId: term.latestDatasetId,
        headVersionId: head?.version.id ?? null,
        decisionsKey: inputs.rooms.decisionsKey ?? null,
        roomsKey: inputs.rooms.roomsKey ?? null,
      },
    },
    { signal: opts.signal },
  );
}
