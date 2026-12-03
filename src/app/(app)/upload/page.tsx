"use client";
// Step 1 · Upload & check data (mockup 03). Files stay in this tab's memory (session.ts). CSV and .xlsx PII columns
// that the engine does not use can still be dropped before `validate`. Andrew IDs and names are stored as uploaded.
// Mapping changes and row fixes re-run `validate`. Primary path: **Build schedule** (convert if needed → save
// dataset → schedule → /results). "Open run settings" is the quieter advanced path to /run.
import { ArrowRight, Circle, CircleCheck, CircleX, CloudDownload, FileText, Play, TriangleAlert, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useApp } from "@/components/AppProvider";
import { BuildStatus } from "@/components/BuildStatus";
import { PageHeader } from "@/components/PageHeader";
import { RunDetails } from "@/components/RunDetails";
import { RuledTable } from "@/components/RuledTable";
import { Button, Checklist, Chip, cx, Field, Notice, Panel, type ChecklistItem, type ChipTone } from "@/components/ui";
import { collapseWarnings, collapsedWarningLine } from "@/lib/warning-collapse";
import { foldGroup, foldNotes, foldSummary } from "@/lib/warning-fold";
import { programCourses } from "@/lib/program-use";
import * as api from "@/lib/api";
import {
  BUILD_STAGE,
  buildAndSaveRun,
  BuildBackedOut,
  isNewerDatasetConflict,
  NEWER_DATASET_NOTE,
  ROOM_RECOMMENDATIONS_HREF,
  RoomRecommendationsOpen,
  roomRecommendationsToast,
} from "@/lib/build-schedule";
import { showToast } from "@/lib/toast";
import { useClashingLetters } from "@/components/ClashingLettersDialog";
import { useTbaQuestion } from "@/components/TbaQuestionDialog";
import { useExemptRuleQuestion } from "@/components/ExemptRuleDialog";
import { masterSeedOf, NEWER_DATASET_UNSEEDED_NOTE, seedForAttempt, type MasterSeed } from "@/lib/build-schedule-seed";
import { ChoicesPanel, useChoices } from "@/components/ChoicesPanel";
import { SheetQuestionsPanel, sheetTexts } from "@/components/SheetQuestionsPanel";
import { PreferencesPanel, type PreferencesView } from "@/components/PreferencesPanel";
import { ExemptReadingPanel } from "@/components/ExemptReadingPanel";
import { exemptRulesOf } from "@/lib/exempt-rule";
import { cleanNotes, prefCount, preferencesSettingOf } from "@/lib/preferences";
import { useConfirm } from "@/components/ConfirmDialog";
import { curriculumChoicesOnFile, type ChoiceOnFile } from "@/lib/choices";
import { applySheetAnswers, fromConvert, mapQuestions, mapSignature, pendingSheet } from "@/lib/sheet-questions";
import { withUploadAnswers } from "@/lib/build-choices";
import { driveImportConfig, importFromDrive, isDriveDeclined, preloadDriveScripts } from "@/lib/drive-import";
import { reportFailure } from "@/lib/client-errors";
import { readBase64 } from "@/lib/files";
import { hasRole } from "@/lib/roles";
import { roomOverrides as roomOverridesOf, roomsOnFileCount } from "@/lib/rooms";
import {
  convertNote,
  datasetConvertNote,
  isErrorGroup,
  snapshotFromDataset,
  type ConvertSnapshot,
  type TermHint,
} from "@/lib/convert-snapshot";
import {
  checkedButUnsaved,
  clearConvertSnapshot,
  datasetFingerprint,
  forgetCheck,
  loadConvertSnapshot,
  markScheduleJustBuilt,
  memory,
  noteChecked,
  noteResolved,
  noteUnchecked,
  saveConvertSnapshot,
  schoolWorkbookFiles,
  setSessionValue,
  uploadedFiles,
  type PrefilledPolicy,
} from "@/lib/session";
import type {
  ColumnMapping,
  ColumnReport,
  Dataset,
  DatasetMeta,
  FileKind,
  FileReport,
  Issue,
  IssueAbout,
  RoomCapsAnswer,
  RoomDrift,
  Run,
  RowFix,
  SchoolWorkbookKey,
  TermWithHead,
  ValidateResult,
  Version,
  VersionData,
} from "@/lib/types";
import { SYNTH_ID_RE } from "@/lib/types";
import { isXlsx, listSheetNames } from "@/lib/xlsx";
import { DERIVED_SOURCES, normHeader } from "./csv";
import {
  acknowledgeLeftOut,
  acknowledgeTermHints,
  buildValidate,
  canValidate,
  combinedSizeProblem,
  decodeCsvBytes,
  draft as d,
  draftFor,
  encodingNote,
  filedInputIds,
  forgetConvert,
  forgetKind,
  inputVersion,
  isLatest,
  markConvertFailed,
  nextRequest,
  KINDS,
  MAX_BYTES,
  programPicksFor,
  rememberConvert,
  scheduleMemoryFor,
  setBundleExtras,
  setFiling,
  setPrefilledPolicy,
  setProgramPicks,
  setScheduleRows,
  updateDraft,
  userFilledSlot,
  type Prepared,
} from "./prepare";
import s from "./page.module.css";
import { exemptionList } from "./exemptions";
import { RoomDriftNotice } from "./RoomDriftNotice";
import { StoreSchedulePanel } from "./StoreSchedulePanel";
import { archiveSchoolInputs, archiveTableInputs } from "@/lib/auto-archive";
import {
  applyProgramMap,
  bundleSlotFiles,
  bundleSummaryLine,
  bundleWarningLines,
  csvAsFile,
  detectedProgramLines,
  effectiveProgramMap,
  pendingProgramCodes,
  picksForCodes,
  programCodeConfidence,
  programCodeCounts,
  programCodesTitle,
  restoredCodeConfidence,
  routeSchoolFiles,
  SCHOOL_KEYS,
  SCHOOL_SLOTS,
  slotPickProblem,
  termHintNotices,
  termHintQuestion,
  wrongSlotMessage,
  type CodeConfidence,
} from "./school-workbooks";
import {
  buildBlockedReason,
  canBuildFrom,
  canOpenRunSettings,
  choicesStepStop,
  PICK_SAVING_NOTE,
  SHEET_STEP_NOTE,
  capList,
  capListsInText,
  CONVERT_STALE_MESSAGE,
  convertGate,
  convertSignature,
  convertStillCurrent,
  filesLocked,
  isOleFile,
  leftOutQuestion,
  leftOutStopCount,
  isFirstSetup,
  offersDemoWorkbooks,
  OLE_MESSAGE,
  programsWithoutCores,
  requiredSchoolSlots,
  roomSlotNote,
  replaceDatasetBody,
  convertLineAbouts,
  convertReportIssues,
  groupsWithMarks,
  shownFirst,
  sameInputHashes,
  schoolFileChanged,
} from "./upload-state";

/** Match createDataset's data-mode ID gates so Erin sees the problem before Build schedule fails with 403. */
function dataModeIdBlock(term: TermWithHead, dataset: Dataset | null | undefined): string | null {
  if (!dataset) return null;
  const ids = [...dataset.students.map((s) => s.andrewId), ...Object.keys(dataset.exemptions)];
  if (!ids.length) return null;
  if (term.dataMode === "synthetic" && ids.some((id) => !SYNTH_ID_RE.test(id))) {
    return "This term is Synthetic demo data, but these Andrew IDs are not the demo shape (x + 8 hex). For school Excel workbooks, create a new term — Synthetic is only for the built-in demo seed.";
  }
  return null;
}

const SLOTS: Record<FileKind, { label: string; source: string }> = {
  // round 9, QA U7: the system's name, not "S3"
  sections: { label: "Course sections", source: "Student Services Suite file / Tableau export" },
  students: { label: "Students", source: "Student list (Slate / HCIS)" },
  programs: { label: "Program requirements", source: "Curriculum maps" },
  program_settings: { label: "Program settings", source: "Unit targets, advisors" },
  exemptions: { label: "Exemptions", source: "Exam results: the Master sheet's EXEMPT tabs, or pasted under What the files say · optional" },
};
/** The Build button's stages (round 8, U07), shown with the seconds so far by <BuildStatus>. */
const STAGE = {
  start: "Starting",
  convert: "Converting the school files",
  codes: "Checking the program codes",
  choices: "Checking the course choices",
  check: "Checking the files",
  save: "Saving the checked data",
  build: BUILD_STAGE, // "Building the schedule": buildAndSaveRun says it too, and the Stop shows with it (round 10, L2)
  file: "Filing the outputs",
} as const;
const FIELDS: Record<FileKind, Record<string, string>> = {
  sections: {
    course: "Course number",
    section: "Section",
    title: "Title",
    short_name: "Short name",
    units: "Units",
    days: "Days",
    start: "Start time",
    end: "End time",
    time: "Times",
    mini: "Mini",
    capacity: "Capacity",
    enrolled: "Seats held by others",
    // round 9: the room and its seats (the limit is the smaller of the max and the room), and Convert's own limit
    room: "Room",
    room_capacity: "Room seats",
    limit: "Limit (from Convert)",
  },
  students: { andrew_id: "Andrew ID", name: "Name", program: "Program" },
  programs: { program: "Program", course: "Core course", sheet: "Conflict Sheets tab" },
  program_settings: {
    program: "Program",
    core_unit_target: "Core unit target",
    elective_units: "Elective units",
    advisor_emails: "Advisor emails",
    director_emails: "Director emails",
  },
  exemptions: { andrew_id: "Andrew ID", course: "Exempt course" },
};
const MATCH: Record<ColumnReport["match"], [ChipTone, string]> = {
  auto: ["ok", "Auto"],
  confirm: ["warn", "Confirm"],
  derived: ["info", "Derived"],
  ignored: ["outline", "Not used"],
};
const ACCEPT = ".csv,.xlsx,.xlsm";
/** The filed workbook each slot's rows were read from after a Convert (the dataset's `inputs[kind].sourceFileId`). */
const SOURCE_WORKBOOK: Partial<Record<FileKind, SchoolWorkbookKey>> = {
  students: "master_sheet",
  exemptions: "master_sheet",
  sections: "conflict_sheets",
  programs: "curriculum_map",
  program_settings: "curriculum_map",
};
const plural = (n: number, w: string) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;
const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
const guessKind = (name: string): FileKind | null => {
  const n = name.toLowerCase();
  if (/setting/.test(n)) return "program_settings";
  if (/exempt/.test(n)) return "exemptions";
  if (/student|slate|hcis/.test(n)) return "students";
  if (/program|curric/.test(n)) return "programs";
  if (/section|course|tableau|s3/.test(n)) return "sections";
  return null;
};
const sameMapping = (a: ColumnMapping, b: ColumnMapping) => {
  const ka = Object.keys(a).filter((k) => a[k]);
  return ka.length === Object.keys(b).filter((k) => b[k]).length && ka.every((k) => a[k] === b[k]);
};
/** 2026-11-14 (PR #132 review): the fingerprint of what Upload's save sends createDataset (session.ts
 *  datasetFingerprint), from the check's dataset: the convert's rooms merged in and the Master sheet's letters. The
 *  rooms are the convert snapshot's copy, the rows as the store keeps them: the check is a useCallback and may not
 *  read the page's lastConvert ref. The check notes it and the save resolves it, both from here, so the two agree. */
function saveFingerprint(dataset: Dataset, termId: string): Promise<string> {
  const rooms = memory.convertedFrom ? loadConvertSnapshot(termId)?.rooms : undefined;
  return datasetFingerprint({ dataset: rooms ? { ...dataset, rooms } : dataset, masterSeed: scheduleMemoryFor(termId)?.rows });
}

export default function UploadPage() {
  const { term, canEdit } = useApp();
  if (!canEdit) {
    return (
      <>
        <PageHeader title="Upload & check data" flowStep={1} />
        <Notice tone="info">Your access is Read only: Review, the grid and History show the schedule.</Notice>
      </>
    );
  }
  if (!term) {
    return (
      <>
        <PageHeader title="Upload & check data" flowStep={1} />
        <Notice tone="info">No term yet. An admin starts a new term from History (or the dashboard).</Notice>
      </>
    );
  }
  return <UploadBody key={term.id} term={term} />;
}

function UploadBody({ term }: { term: TermWithHead }) {
  const { refreshTerms, mergeTerm, setRun, role, canEdit } = useApp();
  const router = useRouter();
  useState(() => draftFor(term.id, term.dataMode)); // reset the module draft for a new term or after the files were cleared
  const [, rerender] = useState(0);
  const bump = () => rerender((n) => n + 1);
  const restored = loadConvertSnapshot(term.id);
  const [selected, setSelected] = useState<FileKind>("sections");
  const [result, setResult] = useState<ValidateResult | null>(() => memory.validate);
  const [prepared, setPrepared] = useState<Prepared[]>([]);
  // 2026-11-14 (PR #132 fourth review): the last check failed (the engine or the network), so Check again is offered
  const [checkFailed, setCheckFailed] = useState(false);
  const [busy, setBusy] = useState<"validate" | "save" | "convert" | "build" | "store" | "drive" | null>(null);
  // 2026-11-05: the Google Drive import (src/lib/drive-import.ts), only when its three settings are set
  const drive = driveImportConfig();
  const driveOn = drive !== null;
  // Google's scripts load here, not on the click, so the consent window opens within the click (drive-import.ts)
  useEffect(() => {
    if (driveOn) preloadDriveScripts().catch(() => {}); // the click retries and reports a failed load
  }, [driveOn]);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [cardError, setCardError] = useState<Partial<Record<FileKind, string>>>({});
  const [datasets, setDatasets] = useState<DatasetMeta[]>([]);
  const [open, setOpen] = useState<{ key: string; what: "time" | "row" } | null>(null);
  const [mapName, setMapName] = useState("");
  const [exemptCourse, setExemptCourse] = useState("");
  const [exemptIds, setExemptIds] = useState("");
  const [exemptPreview, setExemptPreview] = useState<string[][]>([]);
  const [exemptMessage, setExemptMessage] = useState<string | null>(null);
  const [schoolFiles, setSchoolFiles] = useState<Partial<Record<SchoolWorkbookKey, File>>>(() =>
    Object.fromEntries(schoolWorkbookFiles) as Partial<Record<SchoolWorkbookKey, File>>,
  );
  const [schoolCardError, setSchoolCardError] = useState<Partial<Record<SchoolWorkbookKey, string>>>({});
  /** A workbook whose tabs say it belongs in another slot (QA U16): held until the person keeps or moves it. */
  const [slotDoubt, setSlotDoubt] = useState<{ key: SchoolWorkbookKey; file: File; message: string } | null>(null);
  const [bundleLines, setBundleLines] = useState<string[]>(() => restored?.lines ?? []);
  // 2026-11-20: what each line of bundleLines is about (warning-fold.ts), the same length; [] when not known
  const [bundleAbout, setBundleAbout] = useState<(IssueAbout | null)[]>(() => restored?.lineAbout ?? []);
  const [bundleGroups, setBundleGroups] = useState<ConvertSnapshot["groups"]>(() => restored?.groups ?? []);
  // round 10 (K2): the rooms whose saved capacity the last convert's files disagree with (this tab's convert only)
  const [roomDrift, setRoomDrift] = useState<RoomDrift[]>([]);
  // 2026-11-05 (the owner's upload lifecycle rule): the workspace's rooms on file and saved capacities (GET rooms), the
  // first-setup gate's facts: with rooms on file the Room capacity slot is optional and the convert reuses them; null
  // until read (the gate then asks for nothing it cannot know)
  const [roomsOnFile, setRoomsOnFile] = useState<RoomCapsAnswer | null>(null);
  // PR #131 review: whether the rooms on file are known (and for which term, so a term change reads as loading again
  // without a synchronous set in the effect); the gate and the convert fail closed until they are
  const [roomsOnFileRead, setRoomsOnFileRead] = useState<{ termId: string; state: "ready" | "failed" } | null>(null);
  const roomsOnFileState: "loading" | "ready" | "failed" = roomsOnFileRead?.termId === term.id ? roomsOnFileRead.state : "loading";
  const [detectedPrograms, setDetectedPrograms] = useState<string[]>(() => restored?.detectedPrograms ?? []);
  const [programMap, setProgramMap] = useState<Record<string, string>>(() => restored?.programMap ?? {});
  const [unknownTracks, setUnknownTracks] = useState<string[]>(() => restored?.unknownTracks ?? []);
  // How sure the converter was of each code (round 8, U02), restored with the convert; a code with no recorded
  // confidence counts as guessed, so a guess never turns exact when the page is opened again
  const [codeConfidence, setCodeConfidence] = useState<Record<string, CodeConfidence>>(() =>
    restored ? restoredCodeConfidence(restored) : {},
  );
  // The picks confirmed for this term (memory; read back from the latest dataset's inputs on mount)
  const [picks, setPicks] = useState<Record<string, string>>(() => programPicksFor(term.id));
  const [termHints, setTermHints] = useState<string[]>(() => (restored ? termHintNotices(restored.termHints, term) : []));
  const [rawStudentsCsv, setRawStudentsCsv] = useState(() => (restored ? memory.convertRawStudents ?? "" : ""));
  const [programOptions, setProgramOptions] = useState<string[]>(() => restored?.programOptions ?? []);
  const [bundleNote, setBundleNote] = useState<string | null>(() =>
    restored ? convertNote(restored, uploadedFiles.size > 0) : null,
  );
  const [buildStage, setBuildStage] = useState<string | null>(null);
  const [buildStartedAt, setBuildStartedAt] = useState<number | null>(null);
  // round 10 (L2): the build's Stop, offered while the engine works (BUILD_STAGE), never while the run is saved
  const stopRef = useRef<AbortController | null>(null);
  const [policy, setPolicy] = useState<PrefilledPolicy>(() => memory.prefilledPolicy);
  // The last convert's outcome as the Build flow needs it in the same tick (state set in convert is not visible to the
  // caller until the next render): the warning lines for the import report, the code confidence for the gate and the
  // term words for Build's "another term?" question. Round 11: and the room sheet's rows, saved on the dataset
  // (Dataset.rooms) so the Rooms page lists rooms no section uses; restored with the snapshot, because Build skips the
  // reconvert when the slots still come from the staged workbooks (memory.convertedFrom) and a page left and come back
  // to would otherwise save the dataset without them.
  // 2026-11-05: `roomsFile` is the Room capacity workbook the rooms came from (null when they were reused from the
  // workspace's rooms on file), so the saved dataset tells the server whether to make them the rooms on file.
  const lastConvert = useRef<{ lines: string[]; lineAbout: (IssueAbout | null)[]; confidence: Record<string, CodeConfidence>; termHints: TermHint[]; rooms: Dataset["rooms"]; roomsFile: string | null }>({
    lines: restored?.lines ?? [],
    lineAbout: restored?.lineAbout ?? [],
    confidence: restored ? restoredCodeConfidence(restored) : {},
    termHints: restored?.termHints ?? [],
    // only while the slots still come from that convert: after a reload the snapshot survives (sessionStorage) and
    // the staged workbooks do not, so a dataset built from plain CSVs must not inherit the old room list
    rooms: memory.convertedFrom ? restored?.rooms : undefined,
    roomsFile: memory.convertedFrom ? restored?.roomsFile ?? null : null,
  });
  const choices = useChoices(term.id);
  // 2026-11-20: the cells' text of this page's last Convert, by question id: the only place Upload shows it from (the
  // server never stores it), so after a reload a question names the tab and the row only
  const [sheetTextMap, setSheetTextMap] = useState<ReadonlyMap<string, readonly string[]>>(() => new Map());
  // 2026-11-20 (the build plan 4): the preferences rows this page's Convert read (page state only, never stored)
  const [prefView, setPrefView] = useState<PreferencesView | null>(null);
  const sheetPending = pendingSheet(choices.state.sheet?.questions ?? [], choices.state.sheet?.answers ?? []);
  // a pick is still saving: Build waits for it (the server would refuse with "choices need you" until it lands); the
  // ref is the same flag for a Build already running, which reads it after its own awaits
  const [choicesSaving, setChoicesSaving] = useState(false);
  const choicesSavingRef = useRef(false);
  const onChoicesSaving = (saving: boolean) => {
    choicesSavingRef.current = saving;
    setChoicesSaving(saving);
  };
  const { confirm, dialog: confirmDialog } = useConfirm();
  // locked letters that clash: the question before the engine runs (Build or Back; the Builder's decision 1, 2026-11-05)
  const { ask: askClashingLetters, dialog: clashingLettersDialog } = useClashingLetters();
  // 2026-11-20: the TBA question before a build, once per term (buildAndSaveRun onTbaQuestion)
  const { ask: askTba, dialog: tbaDialog } = useTbaQuestion();
  // 2026-11-20 (the owner, either-or exemptions): the exempt question per (program, cell) before a build
  const { ask: askExemptRule, dialog: exemptRuleDialog } = useExemptRuleQuestion();
  // true once Convert has listed this session's choices; new school files make the list stale until the next Convert
  const [choicesFresh, setChoicesFresh] = useState(false);
  // The checked dataset on file, read once (one document) when no fresh check result is in this tab, so the choices
  // panel can show seats left and students affected after a reload or from another device.
  const [savedDataset, setSavedDataset] = useState<{ id: string; dataset: Dataset } | null>(null);
  // 2026-11-05: a file the drop could not route with confidence, the slot the evidence leans to (preselected) and why
  const [slotPicks, setSlotPicks] = useState<{ file: File; key: SchoolWorkbookKey | ""; why?: string }[] | null>(null);

  async function addExemptions() {
    try {
      const previous = uploadedFiles.get("exemptions");
      if (previous && !/\.csv$/i.test(previous.name)) throw new Error("An exemption workbook is already selected. Remove it before entering a pasted list; it has been kept.");
      // the earlier list is read like any CSV: UTF-8, else Windows-1252 with a note (QA W14)
      const earlier = previous ? decodeCsvBytes(new Uint8Array(await previous.arrayBuffer())) : null;
      const next = exemptionList(exemptCourse, exemptIds, result?.dataset?.sections ?? [], earlier?.text ?? "");
      setFile("exemptions", new File([next.csv], "exemptions.csv", { type: "text/csv" }));
      setExemptMessage(
        // 2026-10-31: "1 exemption added … The pasted ID belongs", not "1 exemptions … All 1 pasted IDs"
        `${plural(next.added, "exemption")} added for ${next.course}. ${next.count === 1 ? "The pasted ID is" : `All ${next.count} pasted IDs are`} exempt from ${next.courses.length === 1 ? "this one course" : `each of these ${next.courses.length} courses`}.` +
          (next.names.length ? ` Skipped as names, not Andrew IDs: ${next.names.slice(0, 4).join(", ")}${next.names.length > 4 ? "…" : ""}.` : "") +
          (earlier?.fallback && previous ? ` ${encodingNote(previous.name)}` : ""),
      );
      setExemptPreview(next.entries);
      setExemptIds("");
    } catch (e) { setExemptMessage(message(e)); }
  }

  // the check reads only these of the term (canValidate, buildValidate): a save's latestDatasetId or a build's head run starts no re-check
  const programsKey = JSON.stringify(term.programs);
  const validate = useCallback(
    async (opts?: { manageBusy?: boolean; recheck?: boolean }): Promise<{ res: ValidateResult; prepared: Prepared[] } | null> => {
      const manageBusy = opts?.manageBusy !== false;
      // 2026-11-14 (PR #132 re-review): `recheck` = the same files checked again (Upload opened again, Build's own
      // check, the Store panel's): what Build knew stands until it answers, and after an engine or network failure.
      // Any other check follows an edit (a file, a mapping, a fix, a pick, a convert): the record still describes the
      // files before it, so they are unsaved until this check answers, and stay so if the engine fails
      const recheck = opts?.recheck === true;
      const mine = nextRequest();
      if (!recheck && uploadedFiles.size) noteUnchecked(term.id);
      // 2026-11-14 (PR #132 fourth review): and the stored result is of the files before the edit: Upload opened again
      // before this check answers starts with none (the result on screen stays until the answer)
      if (!recheck) memory.validate = null;
      let asked = false; // the engine was asked: a failure from here on is the engine's or the network's
      // 2026-11-14 (PR #132 fourth review): a re-check the term list started (a save refreshes it) runs during a build,
      // a save or a store: it shows "validate" only while nothing else is busy, and never clears what another set
      const doneBusy = () => setBusy((b) => (b === "validate" ? null : b));
      try {
        const built = canValidate(term) ? await buildValidate(term) : await null;
        if (!isLatest(mine)) return null;
        if (!built) {
          setResult(null);
          setPrepared([]);
          setCheckFailed(false);
          if (manageBusy) doneBusy();
          memory.validate = null;
          // 2026-11-14 (PR #132 review): a slot still empty is not the saved data; nothing staged is nothing to warn about
          if (uploadedFiles.size) noteUnchecked(term.id);
          else forgetCheck();
          return null;
        }
        if (manageBusy) setBusy((b) => b ?? "validate");
        const { req, prepared } = built;
        asked = true;
        const res = await api.engine("validate", req);
        if (!isLatest(mine)) return null;
        setResult(res);
        setPrepared(prepared);
        setError(null);
        setCheckFailed(false);
        memory.validate = res;
        if (!res.ok || !res.dataset) noteUnchecked(term.id);
        else {
          const fingerprint = await saveFingerprint(res.dataset, term.id); // with the convert's rooms and the Master letters
          if (isLatest(mine)) noteChecked(term.id, fingerprint);
        }
        return { res, prepared };
      } catch (e) {
        if (isLatest(mine)) {
          setError(message(e));
          setCheckFailed(asked); // Check again only after the engine was asked: a file that can't be read fails again
          // 2026-11-14 (PR #132 review): files that could not be read are not the saved data; an engine or network
          // failure of a re-check says nothing new about the same files, so what Build knew before stands (after an
          // edit it was made unsaved above). 2026-11-14 (fourth review): only when their last check answered for them:
          // a re-check that replaced an edit's check still running (Upload opened again, the term list refreshed)
          // finds the record pending, and the result on screen is of the files before that edit (pending after a
          // check that found errors too: that report could not open Build settings, and Check again brings it back)
          const pending = memory.checkedData?.termId === term.id && memory.checkedData.fingerprint === null;
          if (!asked || !recheck || pending) {
            noteUnchecked(term.id);
            // 2026-11-14 (PR #132 third review): the result on screen was for the files before this edit (or for
            // files that can no longer be read): dropped, so Open Build settings cannot save it as theirs and its
            // report is not shown as current; a remount reads no result either
            setResult(null);
            setPrepared([]);
            memory.validate = null;
          }
        }
        return null;
      } finally {
        if (manageBusy && isLatest(mine)) doneBusy();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the term fields the check reads, by value
    [term.id, term.dataMode, programsKey],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async: state changes only after the files are read
    void validate({ recheck: true }); // the files as they were left: every edit checked them already
  }, [validate]);
  // 2026-11-20 review: the check's Curriculum map questions reach the panel (and Build's gate) as soon as the check
  // answers, not only on Build. Synced only when the check has some and they differ from the stored ones (no write on
  // every check, and a check with none never drops an answer); saveDatasetFrom syncs them again on Build
  const checkedMap = useMemo(() => (result?.ok && result.dataset ? mapQuestions(result.placementImpact) : []), [result]);
  // review (2026-11-20): the Exemptions read panel's dataset, the checked one with Erin's answers on this page written in
  // (withUploadAnswers: an "exempt" answer about the exemptions sheet is an exemption the build applies)
  const shownDataset = result?.dataset ?? (savedDataset?.id === term.latestDatasetId ? savedDataset.dataset : null);
  const exemptReadDataset = useMemo(() => (shownDataset ? withUploadAnswers(shownDataset, choices.state) : null), [shownDataset, choices.state]);
  // review (2026-11-21): the course choices count the students a pick reaches as the build does: Erin's answers about the
  // exemptions sheet first (a student an answer made exempt, or placed, is never reached by a pick), the picks not
  // written in (a picked student must still count as affected)
  const choicesDataset = useMemo(() => (shownDataset ? applySheetAnswers(shownDataset, choices.state.sheet) : null), [shownDataset, choices.state.sheet]);
  const storedMapSig = choices.loaded ? mapSignature(choices.state.sheet?.questions) : null;
  const setChoiceState = choices.setState;
  useEffect(() => {
    if (!canEdit || !checkedMap.length || storedMapSig === null || mapSignature(checkedMap) === storedMapSig) return;
    let live = true;
    void api.syncSheetQuestions(term.id, checkedMap, ["map"])
      .then((asked) => { if (live) setChoiceState(asked); })
      // review of PR 170: every ApiError is said at once, where Upload says the other sync problems, not first on
      // Build: a refusal the server answered (the list too large to save, a closed term), a server error (500, 503),
      // no one signed in, and (round 6) the time limit: no answer in 90 seconds is api.ts's ApiError status 0, code
      // "timeout", "The server didn't answer in time; it may still have saved. Refresh to check." A request that
      // failed with no answer before its time limit (offline, a dropped connection: not an ApiError) stays quiet,
      // since Build syncs again
      .catch((e: unknown) => { if (live && e instanceof api.ApiError) setError(e.message); });
    return () => { live = false; };
  }, [canEdit, checkedMap, storedMapSig, term.id, setChoiceState]);
  // 2026-11-05: the workspace's rooms on file and saved capacities, for the first-setup gate and the Room capacity card
  // (one GET; a convert reads them again and refreshes this). Unreadable: the gate keeps Build off and says so (PR
  // #131 review: it used to ask for nothing it could not know, so a first setup could build without its workbooks).
  useEffect(() => {
    let live = true;
    api.getRoomCaps(term.id).then(
      (r) => {
        if (!live) return;
        setRoomsOnFile(r);
        setRoomsOnFileRead({ termId: term.id, state: "ready" });
      },
      () => {
        if (!live) return;
        setRoomsOnFile(null);
        setRoomsOnFileRead({ termId: term.id, state: "failed" });
      },
    );
    return () => {
      live = false;
    };
  }, [term.id, term.latestDatasetId]);
  const latestDatasetIdForPicks = term.latestDatasetId;
  useEffect(() => {
    api.listDatasets(term.id).then(
      (r) => {
        setDatasets(r.datasets);
        // the program-code picks confirmed for this term come back with its latest dataset (round 8, U04)
        const saved = r.datasets.find((x) => x.id === latestDatasetIdForPicks)?.inputs.students?.programMap;
        if (saved && Object.keys(saved).length && !Object.keys(programPicksFor(term.id)).length) {
          setProgramPicks(term.id, saved);
          setPicks(saved);
        }
      },
      () => setDatasets([]),
    );
  }, [term.id, latestDatasetIdForPicks]);
  // one place for a Build or Convert problem, under the top Build button, brought into view (QA U17)
  useEffect(() => {
    if (error) document.getElementById("build-problem")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [error]);
  const needSavedDataset = !result?.dataset && !!term.latestDatasetId && choices.state.items.length > 0;
  const latestDatasetId = term.latestDatasetId;
  useEffect(() => {
    if (!needSavedDataset || !latestDatasetId) return;
    let live = true;
    api.getDataset(term.id, latestDatasetId).then(
      (d) => live && setSavedDataset({ id: latestDatasetId, dataset: d.dataset }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [needSavedDataset, latestDatasetId, term.id]);

  // ---------- files ----------
  function assign(kind: FileKind, file: File | null, opts?: { sameSource?: boolean }): boolean {
    let problem: string | undefined;
    if (file && !/\.(csv|xlsx|xlsm)$/i.test(file.name)) problem = `${file.name}: save it as .csv or .xlsx before uploading.`;
    else if (file && file.size > MAX_BYTES) problem = `${file.name} is larger than 3 MB.`;
    setCardError((e) => ({ ...e, [kind]: problem }));
    if (problem) return false;
    if (file) uploadedFiles.set(kind, file);
    else uploadedFiles.delete(kind);
    forgetKind(kind, opts);
    return true;
  }
  /** A file chosen straight into a table slot: the convert's error group no longer describes what is on screen. */
  function setFile(kind: FileKind, file: File | null) {
    if (!assign(kind, file)) return;
    userFilledSlot(kind);
    setBundleGroups((groups) => groups.filter((g) => !isErrorGroup(g)));
    setError(null);
    setSelected(kind);
    bump();
    void validate();
  }
  /** The tab names of a workbook, or why it cannot be read: an OLE file (password-protected or an old .xls) is named
   *  as such before the zip reader sees it (QA W15); a reader error is reported, not swallowed (QA U22). */
  async function inspectWorkbook(file: File): Promise<{ sheets: string[]; problem: string | null }> {
    if (!isXlsx(file.name)) return { sheets: [], problem: null };
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (isOleFile(bytes.subarray(0, 8))) return { sheets: [], problem: OLE_MESSAGE };
      return { sheets: await listSheetNames(bytes), problem: null };
    } catch (e) {
      return { sheets: [], problem: message(e) };
    }
  }
  const stagedNote = "School workbooks staged. Press Build schedule (converts automatically) or Convert only to review first.";

  /** A drop of several files (or Upload files, or the Drive import). Returns the problems it could not show itself
   *  (a file it could not read), so a caller with problems of its own (the Drive import) can show them together. */
  async function addMany(files: FileList | File[] | null): Promise<string[]> {
    const list = Array.from(files ?? []);
    const unknown: string[] = [];
    const unreadable: string[] = [];
    let first: FileKind | null = null;
    const nextSchool: Partial<Record<SchoolWorkbookKey, File>> = {};
    const replaced: string[] = [];
    const schoolish: File[] = [];
    for (const f of list) {
      if (isXlsx(f.name)) schoolish.push(f);
      else {
        const kind = guessKind(f.name);
        if (!kind) unknown.push(f.name);
        else if (assign(kind, f)) {
          userFilledSlot(kind);
          first ??= kind;
        }
      }
    }
    if (schoolish.length) {
      const inspected = await Promise.all(
        schoolish.map(async (file) => ({ file, name: file.name, ...(await inspectWorkbook(file)) })),
      );
      for (const i of inspected) if (i.problem) unreadable.push(`${i.name}: ${i.problem}`);
      const readable = inspected.filter((i) => !i.problem);
      // 2026-11-05 (Set B QA): a file lands in a slot only on a confident match of its name and tabs; anything less
      // asks (the picker, with the slot the evidence leans to preselected and why), and a slot already holding
      // another workbook says so ("Replaced …") instead of the note being overwritten
      const routed = routeSchoolFiles(readable);
      for (const key of SCHOOL_KEYS) {
        const idx = routed.assigned[key];
        if (idx === undefined) continue;
        const previous = schoolWorkbookFiles.get(key);
        // routed by its own name and tabs, so the slot check is already done
        if (await assignSchool(key, readable[idx].file, { trusted: true })) {
          nextSchool[key] = readable[idx].file;
          if (previous && schoolFileChanged(previous, readable[idx].file)) replaced.push(`${previous.name} with ${readable[idx].file.name} (${SCHOOL_SLOTS[key].label})`);
        }
      }
      if (routed.unsure.length) {
        setSlotPicks(routed.unsure.map((i) => ({ file: readable[i].file, key: routed.suggested[i] ?? "", why: routed.why[i] })));
      } else {
        setSlotPicks(null);
      }
    }
    if (unreadable.length) {
      setError(unreadable.join(" "));
      reportFailure("upload", "workbook_unreadable", { count: unreadable.length }); // the owner's Logs: a count, no names
    }
    const notes = [
      unknown.length ? `Couldn't tell which slot ${unknown.join(", ")} belongs to. Use that file card instead.` : null,
      replaced.length ? `Replaced ${replaced.join("; ")}.` : null,
      Object.keys(nextSchool).length ? stagedNote : null,
    ].filter((n): n is string => !!n);
    setNote(notes.length ? notes.join(" ") : null);
    if (first) setSelected(first);
    bump();
    if (first) void validate();
    return unreadable;
  }

  /** "Import from Google Drive": the picked Sheets (exported as .xlsx), Excel and CSV files go through addMany, the
   *  same path as files dropped or chosen here, so the slots, the checks and the limits are an upload's. */
  async function importDrive() {
    if (!drive) return;
    setBusy("drive");
    setError(null);
    try {
      const { files, problems, cancelled } = await importFromDrive(drive);
      if (cancelled) return;
      // the owner's Logs: how many files Drive didn't hand over (a count; the sentences name files)
      if (problems.length) reportFailure("drive", "download_failed", { count: problems.length });
      // the import's own problems (a file Drive refused) and the drop's (a workbook that could not be read) together:
      // one used to overwrite the other
      const unreadable = files.length ? await addMany(files) : [];
      const all = [...unreadable, ...problems];
      if (all.length) setError(all.join(" "));
    } catch (e) {
      setError(message(e));
      // the owner's Logs: only what no server saw, and never the person closing or declining Google's window
      if (api.tabOwnFailure(e) && !isDriveDeclined(e)) reportFailure("drive", "import_failed");
    } finally {
      setBusy((b) => (b === "drive" ? null : b));
    }
  }

  async function applySlotPicks() {
    if (!slotPicks) return;
    // 2026-11-05: two picks for one slot are refused, named, before anything moves (the second used to replace the
    // first without a word)
    const clash = slotPickProblem(slotPicks);
    if (clash) {
      setError(clash);
      return;
    }
    const next: Partial<Record<SchoolWorkbookKey, File>> = {};
    const replaced: string[] = [];
    const leftover: NonNullable<typeof slotPicks> = [];
    for (const pick of slotPicks) {
      if (!pick.key) {
        leftover.push(pick);
        continue;
      }
      const previous = schoolWorkbookFiles.get(pick.key);
      // the slot is the person's own choice: no second opinion from the name or the tabs
      if (await assignSchool(pick.key, pick.file, { trusted: true })) {
        next[pick.key] = pick.file;
        if (previous && schoolFileChanged(previous, pick.file)) replaced.push(`${previous.name} with ${pick.file.name} (${SCHOOL_SLOTS[pick.key].label})`);
      }
    }
    setSlotPicks(leftover.length ? leftover : null);
    if (Object.keys(next).length) setNote(`${replaced.length ? `Replaced ${replaced.join("; ")}. ` : ""}${stagedNote}`);
  }
  /** Everything the last convert produced is stale once a workbook changes (QA U13): the slot CSVs it filled, the
   *  extras and schedule rows, the summary, warnings and groups, the engine's program map (the confirmed picks stay),
   *  the check result, the errors and the red group. Then the slot takes the new file. */
  function stageSchoolFile(key: SchoolWorkbookKey, file: File | null) {
    forgetConvert(); // also drops the answer of a check still running on the old slots
    setBusy((b) => (b === "validate" ? null : b));
    clearConvertSnapshot();
    setResult(null);
    setPrepared([]);
    setBundleNote(null);
    setBundleLines([]);
    setBundleAbout([]);
    setBundleGroups([]);
    setRoomDrift([]);
    setDetectedPrograms([]);
    setProgramMap({});
    setCodeConfidence({});
    setUnknownTracks([]);
    setRawStudentsCsv("");
    setProgramOptions([]);
    setTermHints([]);
    lastConvert.current = { lines: [], lineAbout: [], confidence: {}, termHints: [], rooms: undefined, roomsFile: null };
    setError(null);
    setNote(null);
    setChoicesFresh(false);
    if (file) schoolWorkbookFiles.set(key, file);
    else schoolWorkbookFiles.delete(key);
    setSchoolFiles(Object.fromEntries(schoolWorkbookFiles) as Partial<Record<SchoolWorkbookKey, File>>);
    bump();
  }
  /** Puts a workbook in a slot. A rejected file leaves the previous one in place and says so; a workbook whose tabs
   *  name another slot waits for "keep it here anyway" (QA U16) unless `trusted`; the same file again changes nothing. */
  async function assignSchool(key: SchoolWorkbookKey, file: File | null, opts?: { trusted?: boolean }): Promise<boolean> {
    const previous = schoolWorkbookFiles.get(key);
    const kept = previous ? ` Kept the previous file: ${previous.name}.` : "";
    let problem: string | undefined;
    if (file && !/\.(xlsx|xlsm)$/i.test(file.name)) problem = `${file.name}: school workbooks must be .xlsx.${kept}`;
    else if (file && file.size > MAX_BYTES) problem = `${file.name} is larger than 3 MB.${kept}`;
    else if (file && !opts?.trusted) {
      const look = await inspectWorkbook(file);
      if (look.problem) problem = `${file.name}: ${look.problem}${kept}`;
      else {
        // the name counts too (2026-11-05): Room_Capacity_F26.xlsx dropped on the Master sheet card is questioned
        // even when its tabs say nothing
        const wrong = wrongSlotMessage(key, look.sheets, file.name);
        if (wrong) {
          setSchoolCardError((e) => ({ ...e, [key]: undefined }));
          setSlotDoubt({ key, file, message: `${file.name}: ${wrong}${kept}` });
          return false;
        }
      }
    }
    setSchoolCardError((e) => ({ ...e, [key]: problem }));
    setSlotDoubt((doubt) => (doubt?.key === key ? null : doubt));
    if (problem) return false;
    if (!schoolFileChanged(previous, file)) return true;
    stageSchoolFile(key, file);
    if (previous && file) setNote(`Replaced ${previous.name} with ${file.name}.`);
    // 2026-11-14 (PR #132 third review): the last workbook removed: the slots left are checked again, so the page has
    // a result and Build reads what they are. A re-check: forgetConvert already made them unsaved if the convert's
    // slots, rooms or seed went, and kept the record when none was there (a stray workbook staged and removed leaves
    // saved files saved)
    if (!file && !schoolWorkbookFiles.size && canValidate(term)) void validate({ recheck: true });
    return true;
  }
  function setSchoolFile(key: SchoolWorkbookKey, file: File | null) {
    void assignSchool(key, file);
  }
  function changePolicy(next: PrefilledPolicy) {
    setPrefilledPolicy(next);
    setPolicy(next);
  }

  async function loadFakeSchoolFiles() {
    if (!offersDemoWorkbooks(term.dataMode)) return; // QA D8 (round 9): never into a real term, even if the button were shown
    setBusy("convert");
    setError(null);
    try {
      const res = await api.engine("school_synth", { students: 12 });
      const next: Partial<Record<SchoolWorkbookKey, File>> = {};
      for (const key of SCHOOL_KEYS) {
        const f = res.files[key];
        if (!f) continue;
        const bin = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
        next[key] = new File([bin], f.name, {
          type: f.contentType || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        });
      }
      for (const key of SCHOOL_KEYS) stageSchoolFile(key, next[key] ?? null);
      setSchoolCardError({});
      setSlotDoubt(null);
      setBundleNote(res.note);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  }
  /** The workbooks in the slots right now (the map is the source of truth; the state mirrors it). */
  const stagedSchoolFiles = (): Partial<Record<SchoolWorkbookKey, File>> =>
    Object.fromEntries(SCHOOL_KEYS.flatMap((k) => (schoolWorkbookFiles.get(k) ? [[k, schoolWorkbookFiles.get(k)]] : [])));

  /** The students CSV with the program codes mapped: exact codes as the converter mapped them, guessed and unknown
   *  codes only through a confirmed pick (QA U02). */
  const mappedStudentsCsv = (raw: string, map: Record<string, string>, confidence: Record<string, CodeConfidence>, chosen: Record<string, string>) =>
    applyProgramMap(raw, effectiveProgramMap(map, confidence, chosen));

  /** Convert staged school workbooks into the five table slots. Returns the codes still waiting for a pick, or null
   *  on failure (the error is on screen and nothing of the convert may be built from, QA U14). */
  async function convertSchoolFiles(opts?: { quiet?: boolean }): Promise<{ pendingCodes: string[] } | null> {
    const staged = stagedSchoolFiles();
    const present = SCHOOL_KEYS.filter((k) => staged[k]);
    if (!present.length) {
      setError("Choose at least one school workbook (Conflict Sheets, Curriculum map, Room capacity, or Master sheet).");
      return null;
    }
    // round 9: the room capacities edited in the app (Rooms page) win over the room sheet's at convert too; when they
    // can't be read the convert goes on with the sheet's numbers and says so
    let roomNote: string | null = null;
    const roomsRead = await api.getRoomCaps(term.id).then(
      (r) => r,
      (): RoomCapsAnswer | null => {
        roomNote = "Couldn't read the room capacities edited in the app; the room sheet's numbers were used. The next build still uses the edited ones.";
        return null;
      },
    );
    if (roomsRead) {
      setRoomsOnFile(roomsRead);
      setRoomsOnFileRead({ termId: term.id, state: "ready" });
    } else if (!staged.room_capacity) {
      // PR #131 review: with no Room capacity workbook in the slot the rooms on file ARE the room sheet; converting
      // without them would drop every room (no join, no limits, no drift) while the note said the sheet was used
      setError("Couldn't read the rooms on file for this workspace, so the files can't be converted without a Room capacity workbook. Try again in a moment, or drop the workbook.");
      return null;
    }
    const roomOverrides = roomsRead ? roomOverridesOf(roomsRead.roomCaps) : [];
    // 2026-11-05 (the owner's upload lifecycle rule): no Room capacity workbook in the slot: the workspace's rooms on
    // file (the workbook as last uploaded) go with the convert as its room sheet, so the join, the limits and the
    // drift notice work as with the file; a workbook in the slot wins and becomes the rooms on file once saved
    const roomSheet = !staged.room_capacity && roomsRead?.roomSheet?.rooms.length ? roomsRead.roomSheet.rooms : undefined;
    // 2026-11-05 (Codex review of PR #131): no Curriculum map in the slot: the term's cores on file hold both
    // alternatives of every "course A or course B" cell (validate merges them in as the fallback), so the choices a
    // map gave go with the convert too, read fresh here as the rooms are; the engine makes them this term's placement
    // groups and choice items. Without them the build would require both alternatives, so a list that can't be read
    // stops the convert, as the rooms on file do.
    let choicesOnFile: ChoiceOnFile[] = [];
    if (!staged.curriculum_map) {
      const saved = await api.getChoices(term.id).then(
        (c) => c,
        () => null,
      );
      if (!saved) {
        setError("Couldn't read the choices on file for this term, so the files can't be converted without a Curriculum map. Try again in a moment, or drop the workbook.");
        return null;
      }
      choicesOnFile = curriculumChoicesOnFile(saved.items);
    }
    // sent together as base64: four files under the per-file limit can still be too much for one request (QA W16)
    const tooBig = combinedSizeProblem(
      present.map((k) => ({ name: staged[k]!.name, size: staged[k]!.size })),
      undefined,
      roomOverrides,
    );
    if (tooBig) {
      setError(tooBig);
      return null;
    }
    setError(null);
    setBundleLines([]);
    setBundleAbout([]);
    setBundleNote(null);
    setRoomDrift([]);
    const files: Partial<Record<SchoolWorkbookKey, { name: string; data: string }>> = {};
    for (const key of present) {
      const f = staged[key]!;
      files[key] = { name: f.name, data: await readBase64(f) };
    }
    // A Test term's copy of the Master sheet may have its Andrew IDs blanked: rows get rowNNNN placeholders, with one
    // warning, instead of 600 errors. Real, anonymized and demo terms are unchanged.
    const res = await api.engine("school_bundle", {
      files,
      placeholderIds: term.dataMode === "test",
      ...(roomOverrides.length ? { roomOverrides } : {}),
      ...(roomSheet ? { roomSheet } : {}),
      ...(choicesOnFile.length ? { choicesOnFile } : {}),
    });
    // a workbook replaced or removed while this ran: the answer describes files no longer on screen
    if (!convertStillCurrent(staged, stagedSchoolFiles())) {
      setError(CONVERT_STALE_MESSAGE);
      return null;
    }
    // long header lists are cut to ten names (QA U19); the errors are shown once, under Build, not in the lines too
    // #112: a program-settings file the user put in the slot is never replaced by the map's core-unit targets
    const keepSettings =
      !!res.programSettingsCsv?.trim() && uploadedFiles.has("program_settings") && !memory.convertedKinds.includes("program_settings");
    const lines = [
      ...(roomNote ? [roomNote] : []),
      ...(keepSettings ? ["The Curriculum map's core-unit targets were not applied: a program-settings file is already in the slot."] : []),
      ...bundleWarningLines(res).map((l) => capListsInText(l)),
    ];
    // 2026-11-20: what each line and each group's lines are about, so the notes about classes no program uses fold
    const lineAbout = convertLineAbouts(res, lines);
    const groups = groupsWithMarks(res);
    const confidence = programCodeConfidence(res);
    const map = res.programMap ?? {};
    const chosen = picksForCodes(picks, Object.keys(confidence));
    const termWords = res.termHints ?? [];
    lastConvert.current = {
      lines,
      lineAbout,
      confidence,
      termHints: termWords,
      rooms: res.rooms?.length ? res.rooms : undefined,
      // the workbook's name only when the rooms came from it (the engine says which); reused rooms leave the store alone
      roomsFile: res.rooms?.length && staged.room_capacity && res.roomsSource !== "on_file" ? staged.room_capacity.name : null,
    };
    setBundleLines(lines);
    setBundleAbout(lineAbout);
    setBundleGroups(groups);
    setRoomDrift(res.roomDrift ?? []);
    setDetectedPrograms(detectedProgramLines(res));
    setProgramMap(map);
    setCodeConfidence(confidence);
    setUnknownTracks(res.unknownTracks ?? []);
    setTermHints(termHintNotices(termWords, term));
    const rawStudents = res.studentsCsv ?? "";
    setRawStudentsCsv(rawStudents);
    const options = [...new Set([...Object.values(map).filter(Boolean), ...Object.keys(res.studentsByProgram ?? {})])].sort((a, b) =>
      a.localeCompare(b),
    );
    setProgramOptions(options);
    // Engine errors and wrong files block as before. Rows without a program are asked about once per set of
    // workbooks (round 8.1, B1): "Build without them" goes on, "Fix the Master sheet first" blocks as before.
    const signature = convertSignature(staged);
    const gate = convertGate(res, memory.leftOutAckFor, signature);
    let block = gate.block;
    let leftOutStopped = 0;
    if (gate.ask) {
      const leaveOut = await confirm(leftOutQuestion(gate.ask));
      if (!convertStillCurrent(staged, stagedSchoolFiles())) {
        setError(CONVERT_STALE_MESSAGE);
        return null;
      }
      if (leaveOut) acknowledgeLeftOut(signature);
      else {
        block = [gate.ask.message || gate.ask.label];
        leftOutStopped = gate.ask.count;
      }
    }
    if (block) {
      setError(capListsInText(block.join(" ")));
      setBundleNote(null);
      markConvertFailed(leftOutStopped);
      bump();
      return null;
    }
    // Decisions are kept by item id across converts; the two raw counts explain where the list came from
    await choices.replace(res.choiceItems ?? [], {
      curriculumRows: res.summary?.unresolvedChoices ?? 0,
      orBlocks: res.summary?.orGroups ?? 0,
    });
    // 2026-11-20 (the build plan 3.1 and 5.1): the cells the build does not use until Erin answers (unreadable, or two
    // tabs that disagree), kept by question id across converts like the picks; the text stays on this page only
    choices.setState(await api.syncSheetQuestions(term.id, fromConvert(res.sheetQuestions), ["unreadable", "disagree"]));
    setSheetTextMap(sheetTexts(res.sheetQuestions));
    if (!convertStillCurrent(staged, stagedSchoolFiles())) {
      setError(CONVERT_STALE_MESSAGE);
      return null;
    }
    setChoicesFresh(true);
    setBundleExtras({
      placements: res.placements,
      placementGroups: res.placementGroups,
      softConstraints: res.softConstraints,
      preferences: res.preferences,
    });
    setPrefView({ notes: cleanNotes(res.preferenceNotes), tabs: res.preferenceTabs ?? [], notRead: res.preferenceTabsNotRead ?? [] });
    // The schedule the Students tab already holds (IDs and section keys), for the Store panel and the first build's
    // locked placements (F03); kept with the extras.
    setScheduleRows({
      termId: term.id,
      rows: res.schedule?.rows ?? [],
      unknownSections: res.schedule?.unknownSections ?? [],
      tbaSections: res.tbaSections ?? [],
      sourceName: staged.master_sheet?.name ?? null,
    });
    if (res.studentsCsv) res.studentsCsv = mappedStudentsCsv(res.studentsCsv, map, confidence, chosen);
    const slots = bundleSlotFiles(res);
    let first: FileKind | null = null;
    const filled: FileKind[] = [];
    for (const kind of KINDS) {
      const file = slots[kind];
      if (!file || (kind === "program_settings" && keepSettings)) continue;
      if (assign(kind, file)) {
        filled.push(kind);
        first ??= kind;
      }
    }
    rememberConvert(signature, filled);
    noteUnchecked(term.id); // 2026-11-14 (PR #132 review): unsaved until the check that follows answers
    // 2026-11-14 (PR #132 fourth review): and the result of the slots before it goes (rememberConvert forgot the stored
    // one), as a workbook change drops it: Build may stop before its check (a pick, a choice, Back on the term
    // question), and a failed check then has none to keep
    setResult(null);
    setPrepared([]);
    if (first) setSelected(first);
    const snap: ConvertSnapshot = {
      termId: term.id,
      summary: bundleSummaryLine(res),
      quiet: !!opts?.quiet,
      lines,
      lineAbout,
      groups,
      detectedPrograms: detectedProgramLines(res),
      programMap: map,
      programMapConfidence: confidence,
      unknownTracks: res.unknownTracks ?? [],
      programOptions: options,
      termHints: termWords,
      ...(lastConvert.current.rooms ? { rooms: lastConvert.current.rooms } : {}),
      ...(lastConvert.current.rooms && lastConvert.current.roomsFile ? { roomsFile: lastConvert.current.roomsFile } : {}),
    };
    saveConvertSnapshot(snap, rawStudents);
    setBundleNote(convertNote(snap, true));
    setNote(null);
    bump();
    // The originals and the slot CSVs go under Files in the background; the filed ids are kept so the dataset saved
    // next can name the documents its inputs came from (saveDatasetFrom waits a few seconds for them).
    setFiling(
      term.id,
      archiveSchoolInputs({
        term,
        files: staged,
        slots,
        programs: Object.keys(res.studentsByProgram ?? {}),
      }),
    );
    return { pendingCodes: pendingProgramCodes(confidence, chosen) };
  }
  async function convertSchool() {
    setBusy("convert");
    try {
      if (await convertSchoolFiles()) void validate();
    } catch (e) {
      setError(message(e));
      // the owner's Logs: only what no server saw (a refusal is the person's to fix; a route and api.engine log their own)
      if (api.tabOwnFailure(e)) reportFailure("upload", "convert_failed");
    } finally {
      setBusy(null);
    }
  }

  /** A program-code pick (QA U03): kept for the term, applied to the students CSV at once, saved with the dataset. */
  function pickProgramCode(code: string, value: string) {
    const next = { ...picks };
    if (value) next[code] = value;
    else delete next[code];
    setPicks(next);
    setProgramPicks(term.id, next);
    if (!rawStudentsCsv) return;
    const file = csvAsFile("students.csv", mappedStudentsCsv(rawStudentsCsv, programMap, codeConfidence, next));
    // the same Master sheet, codes mapped again: the filed workbooks stay the dataset's sources (round 8.1)
    if (file && assign("students", file, { sameSource: true })) {
      bump();
      void validate();
    }
  }

  /** The saved dataset's counts for the replace question (U20); its row counts when the full dataset cannot be read. */
  async function savedDatasetCounts(id: string): Promise<{ students: number; sections: number; programs: number }> {
    if (savedDataset?.id === id) {
      const ds = savedDataset.dataset;
      return { students: ds.students.length, sections: ds.sections.length, programs: ds.programs.length };
    }
    try {
      const { dataset } = await api.getDataset(term.id, id);
      return { students: dataset.students.length, sections: dataset.sections.length, programs: dataset.programs.length };
    } catch {
      const meta = datasets.find((x) => x.id === id);
      return {
        students: meta?.inputs.students?.rows ?? 0,
        sections: meta?.inputs.sections?.rows ?? 0,
        programs: meta?.inputs.programs?.rows ?? 0,
      };
    }
  }

  async function saveDatasetFrom(
    validated: ValidateResult,
    preparedRows: Prepared[],
  ): Promise<{ datasetId: string; dataset: Dataset; sheetWaiting: number }> {
    if (!validated.ok || !validated.dataset) throw new Error("Fix the file errors before building a schedule.");
    // 2026-11-20 (the build plan 3.5 and 13.7): the check's Curriculum map questions (a program's map lists one course
    // of a set, the Master places its students through another), kept by question id like the cell questions
    const asked = await api.syncSheetQuestions(term.id, mapQuestions(validated.placementImpact), ["map"]);
    choices.setState(asked);
    const sheetWaiting = pendingSheet(asked.sheet?.questions ?? [], asked.sheet?.answers ?? []).length;
    // round 11: the room sheet's rows ride on the dataset (validate builds it from the CSVs, which have no room list);
    // from this tab's convert, else from the snapshot it left (the ref is empty after a remount that skipped the convert)
    const snapshot = lastConvert.current.rooms ? null : memory.convertedFrom ? loadConvertSnapshot(term.id) : null;
    const rooms = lastConvert.current.rooms ?? snapshot?.rooms;
    // 2026-11-05: the Room capacity workbook the rooms came from, when they did: the server then makes them the
    // workspace's rooms on file; rooms reused from the rooms on file name no file and leave the store alone
    const roomsFile = lastConvert.current.rooms ? lastConvert.current.roomsFile : snapshot?.roomsFile ?? null;
    const dataset: Dataset = rooms ? { ...validated.dataset, rooms } : validated.dataset;
    const blocked = dataModeIdBlock(term, dataset);
    if (blocked) throw new Error(blocked);
    // The filed originals these inputs came from: a Convert's filing is already running (setFiling); files dropped
    // straight into the slots are filed now (archiveTableInputs). At most 20 s, then the inputs go without the ids.
    // (5 s was too short: the four workbooks are filed one at a time, each with its activity-log entry, and a dataset
    // saved without the ids has no "Use the Master sheet filed at Upload" on Export: round 8.1, found by the V2 audit.)
    const filed = await filedInputIds(term.id, 20_000, () =>
      archiveTableInputs({ term, files: uploadedFiles, programs: dataset.programs.map((p) => p.name) }),
    );
    const confirmedPicks = picksForCodes(picks, Object.keys(lastConvert.current.confidence));
    const inputs = Object.fromEntries(
      validated.reports.map((r) => {
        const p = preparedRows.find((x) => x.kind === r.kind);
        const fileId = filed[r.kind];
        const source = SOURCE_WORKBOOK[r.kind];
        const sourceFileId = source ? filed[source] : undefined;
        return [
          r.kind,
          {
            filename: r.filename,
            sha256: p?.sha256 ?? "",
            rows: r.rows,
            columns: r.columns.map((c) => c.name),
            mapping: r.mapping,
            mappingName: savedName(r.kind, r.mapping),
            droppedColumns: [...(p?.dropped ?? []).map(normHeader), ...r.droppedPii],
            ...(fileId ? { fileId } : {}),
            ...(sourceFileId ? { sourceFileId } : {}),
            ...(r.kind === "students" && Object.keys(confirmedPicks).length ? { programMap: confirmedPicks } : {}),
          },
        ];
      }),
    );
    // The question is asked only when the files differ from what is on file (U20), with both sides' counts.
    if (term.latestDatasetId && !sameInputHashes(preparedRows, datasets.find((x) => x.id === term.latestDatasetId))) {
      const saved = await savedDatasetCounts(term.latestDatasetId);
      const ok = await confirm({
        title: "Replace the saved dataset?",
        body: replaceDatasetBody(saved, {
          students: dataset.students.length,
          sections: dataset.sections.length,
          programs: dataset.programs.length,
        }),
        confirmLabel: "Replace",
      });
      if (!ok) {
        // kept on purpose: Build may use the saved dataset without saying these files are unsaved (added to what was
        // saved, never in its place: the saved files put back still read as saved), beside the latest dataset it kept
        noteResolved(term.id, await saveFingerprint(validated.dataset, term.id), term.latestDatasetId, true);
        throw new Error("Upload cancelled: the saved dataset was left as it is.");
      }
    }
    // The import report keeps what the browser decided while reading (a tab picked, an encoding assumed) and the
    // convert's placeholder-ID and unknown-section lines, so Results can show them later (W09).
    const browserNotes: Issue[] = preparedRows.flatMap((p) => p.notes.map((n) => ({ file: p.kind, row: null, message: n })));
    const convertNotes: Issue[] = convertReportIssues(lastConvert.current.lines, lastConvert.current.lineAbout);
    // 2026-11-20: every line is kept and acknowledged; the ones about classes the programs use come first (the rest
    // fold on Results and here), so a cut list never loses a line that shows
    const warnings = shownFirst(
      [...validated.warnings, ...browserNotes, ...convertNotes],
      programCourses(dataset, scheduleMemoryFor(term.id)?.rows ?? []),
    );
    // 2026-11-06 (the Builder's live QA, Set B): the Students tab's section cells go with the checked dataset (every
    // row; the switch under the Master card is a build-time choice), so a first build from the Build page or the
    // Dashboard locks them like this page's own Build schedule. Before, they lived only in this page's memory.
    const seedRows = scheduleMemoryFor(term.id)?.rows;
    const { datasetId } = await api.createDataset(term.id, {
      dataset,
      importReport: { errors: validated.errors, warnings },
      inputs,
      ...(seedRows?.length ? { masterSeed: seedRows } : {}),
      ...(rooms && roomsFile ? { roomSheet: { filename: roomsFile } } : {}),
    });
    setSessionValue("ackWarnings", JSON.stringify(warnings.map((w) => w.message)));
    noteResolved(term.id, await saveFingerprint(validated.dataset, term.id), datasetId); // the term's latest dataset now
    // 2026-11-14 (PR #132 fourth review): and this tab's term says so, for every caller (the Store panel's check
    // refreshed nothing): createDataset moves no schedule counter (a Room capacity workbook in the save bumps seats
    // only), and a refresh that fails must not leave Build reading the files just saved as unsaved. The refresh then
    // brings the rest of what the save wrote
    mergeTerm({ id: term.id, latestDatasetId: datasetId, programs: dataset.programs, programsInScope: [] }); // what createDataset wrote, over the entry as it is now
    await refreshTerms();
    return { datasetId, dataset, sheetWaiting };
  }

  /** The stage line under the Build button (U07); the clock starts with the first stage. */
  function stage(label: string | null) {
    setBuildStage(label);
    setBuildStartedAt((at) => (label === null ? null : at ?? Date.now()));
  }
  const headVersion = async (headRunId: string | null, headVersionId: string | null | undefined): Promise<VersionData | null> =>
    headRunId && headVersionId ? api.getVersion(term.id, headRunId, headVersionId) : null;

  /** The engine run and its saving. A createRun 409 because another tab saved a newer dataset (G01) is answered once:
   *  the term is re-read and the build repeated from that dataset, with a note. The Master letters of this page are
   *  never locked into that other upload's dataset. */
  async function buildFrom(datasetId: string, dataset: Dataset, head: VersionData | null, seed: MasterSeed | null): Promise<{ run: Run; version: Version }> {
    const build = (t: TermWithHead, id: string, ds: Dataset, h: VersionData | null, s: MasterSeed | null) =>
      buildAndSaveRun({ term: { ...t, latestDatasetId: id }, dataset: ds, datasetId: id, head: h, seed: h ? null : s, onClashingLetters: askClashingLetters, onTbaQuestion: askTba, onExemptRules: askExemptRule, onTermSaved: mergeTerm, onStage: stage, signal: stopRef.current?.signal });
    try {
      return await build(term, datasetId, dataset, head, seedForAttempt(seed, "first"));
    } catch (e) {
      if (!isNewerDatasetConflict(e)) throw e;
      setNote(seed && !head ? NEWER_DATASET_UNSEEDED_NOTE : NEWER_DATASET_NOTE);
      const fresh = await api.getTerm(term.id);
      const latest = fresh.term.latestDatasetId;
      if (!latest || latest === datasetId) throw e;
      // 2026-11-14 (PR #132 final verify): as on Build and the Dashboard, the files on this page are not that newer
      // dataset: no run is built from it, and Upload is already the page to save or remove them on
      if (checkedButUnsaved(term.id, latest)) {
        setNote(null); // it said "building from it"
        await refreshTerms(); // the page now reads it as the latest, so the next Build schedule asks "Replace the saved dataset?"
        throw new Error("A newer dataset was saved since this page loaded, and the files here are not it. No run was saved: press Build schedule again to save these files in its place, or remove them to build from it.");
      }
      const saved = await api.getDataset(term.id, latest);
      const freshHead = await headVersion(fresh.term.headRunId, fresh.headRun?.headVersionId);
      const retryTerm = { ...term, headRunId: fresh.term.headRunId, headRun: fresh.headRun };
      return build(retryTerm, latest, saved.dataset, freshHead, seedForAttempt(seed, "newer-dataset"));
    }
  }

  /** The Master sheet's own section letters, locked on a first build when the switch under the Master card is on. */
  const masterSeed = (): MasterSeed | null => {
    if (memory.prefilledPolicy !== "keep") return null;
    const rows = scheduleMemoryFor(term.id)?.rows;
    return rows?.length ? { rows } : null;
  };

  async function buildFromSavedDataset() {
    if (!term.latestDatasetId) throw new Error("No saved dataset yet. Drop school files or fill the table slots first.");
    stage("Reading the saved dataset");
    const saved = await api.getDataset(term.id, term.latestDatasetId);
    const head = await headVersion(term.headRunId, term.headRun?.headVersionId);
    stage(STAGE.build);
    // 2026-11-06 (the Builder's live QA, Set B): a build of the saved dataset locks the Master letters stored with it
    // (GET …/datasets/{id} masterSeed) when the switch under the Master card is on, like a build from this page's files
    const { run, version } = await buildFrom(term.latestDatasetId, saved.dataset, head, memory.prefilledPolicy === "keep" ? masterSeedOf(saved) : null);
    setRun(run.id, version.id);
    markScheduleJustBuilt();
    stage(STAGE.file);
    await refreshTerms();
    router.push("/results");
  }

  function stopBuild() {
    stage(null);
    setBusy(null);
  }

  /** One primary action: convert if needed → save dataset → schedule defaults → Results. */
  async function buildSchedule() {
    if (term.status !== "open") {
      setError("This term is closed. Start a new term from History to build a schedule.");
      return;
    }
    if (choicesSavingRef.current) {
      setNote(PICK_SAVING_NOTE);
      return;
    }
    setBusy("build");
    setError(null);
    stage(STAGE.start);
    stopRef.current = new AbortController();
    try {
      const staged = stagedSchoolFiles();
      const hasSchool = Object.keys(staged).length > 0;
      const hasSlots = uploadedFiles.has("sections") && uploadedFiles.has("students");

      if (!hasSlots && !hasSchool && term.latestDatasetId) {
        await buildFromSavedDataset();
        return;
      }

      // Converts whenever the workbooks on screen are not the ones the slots came from (U13), never from a stale set.
      let pendingCodes = memory.convertedKinds.includes("students") ? pendingProgramCodes(lastConvert.current.confidence, picks) : [];
      if (hasSchool && (!hasSlots || memory.convertedFrom !== convertSignature(staged))) {
        stage(STAGE.convert);
        const converted = await convertSchoolFiles({ quiet: true });
        if (!converted) {
          stopBuild();
          return;
        }
        pendingCodes = converted.pendingCodes;
      } else if (!hasSlots) {
        throw new Error("Drop the four school workbooks (or fill the table slots), then press Build schedule.");
      }
      stage(STAGE.codes);
      if (pendingCodes.length) {
        stopBuild();
        setNote(
          `${plural(pendingCodes.length, "program code")} need${pendingCodes.length === 1 ? "s" : ""} your pick: ${capList(pendingCodes)}. Confirm them under What the files say, then press Build schedule again.`,
        );
        return;
      }
      // a workbook whose file name names another term: asked once per set of workbooks (round 8.1, B2); the notice
      // under What the files say stays either way
      const signature = convertSignature(staged);
      const otherTerm = hasSchool ? termHintQuestion(lastConvert.current.termHints, term) : null;
      if (otherTerm && memory.termHintAckFor !== signature) {
        if (!(await confirm(otherTerm))) {
          stopBuild();
          return;
        }
        acknowledgeTermHints(signature);
      }
      stage(STAGE.choices);
      if (hasSlots && !hasSchool) {
        await choices.replace([]); // table slots carry no "A or B" choices; drop a stale list
        // nor a Master sheet's cells: drop the questions about them (the Curriculum map questions follow the check)
        choices.setState(await api.syncSheetQuestions(term.id, [], ["unreadable", "disagree"]));
      }
      // 2026-11-20 (the owner): an either-or cell with no office pick takes the first course by default, so Build no
      // longer stops for an undecided choice (no "which default" question). It still waits for an optional override
      // pick that is still saving, so the pick reaches this build.
      const choicesStop = choicesStepStop(choicesSavingRef.current);
      if (choicesStop) {
        stopBuild();
        setNote(choicesStop.note);
        return;
      }

      stage(STAGE.check);
      const checked = await validate({ manageBusy: false, recheck: true });
      if (!checked) throw new Error("Could not check the files. Make sure sections, students, and programs are present.");
      if (!checked.res.ok || !checked.res.dataset) {
        throw new Error(checked.res.errors[0]?.message ?? "Fix the file errors before building a schedule.");
      }

      stage(STAGE.save);
      const { datasetId, dataset, sheetWaiting } = await saveDatasetFrom(checked.res, checked.prepared);
      // 2026-11-20: a question about the exemptions sheet (the check may have found a Curriculum map one) waits for
      // Erin; the build would be refused, so it stops here with the panel above showing it
      if (sheetWaiting) {
        stopBuild();
        setNote(SHEET_STEP_NOTE);
        return;
      }

      stage(STAGE.build);
      const head = await headVersion(term.headRunId, term.headRun?.headVersionId);
      const { run, version } = await buildFrom(datasetId, dataset, head, masterSeed());
      setRun(run.id, version.id);
      markScheduleJustBuilt();
      stage(STAGE.file);
      await refreshTerms();
      router.push("/results");
    } catch (e) {
      // round 10 (L2): a Stop is no failure: buildAndSaveRun's toast says no run was saved; Back on the clashing-letters
      // question is the user's own choice (nothing built, nothing to say). EGM review (2026-11-11): room recommendations
      // to accept first: nothing was built; the Build page lists them, and its one click accepts them and builds (the
      // checked dataset is saved, so the Build page builds the same files)
      if (api.stopped(e) || e instanceof BuildBackedOut) {
        // nothing to show
      } else if (e instanceof RoomRecommendationsOpen) {
        showToast(roomRecommendationsToast(e));
        await refreshTerms();
        router.push(ROOM_RECOMMENDATIONS_HREF);
      } else setError(message(e));
      stopBuild();
    } finally {
      stopRef.current = null;
    }
  }
  const pick = (kind: FileKind) => document.getElementById(`file-${kind}`)?.click();
  const drop = (kind: FileKind) => (e: DragEvent) => {
    e.preventDefault();
    if (filesLocked(busy)) return; // a convert, build or save is using the files on screen
    const f = e.dataTransfer.files[0];
    if (f) setFile(kind, f);
  };
  const dropSchool = (key: SchoolWorkbookKey) => (e: DragEvent) => {
    e.preventDefault();
    if (filesLocked(busy)) return;
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 1) void addMany(files);
    else if (files[0]) setSchoolFile(key, files[0]);
  };

  // ---------- mapping ----------
  const reportOf = (kind: FileKind) => result?.reports.find((r) => r.kind === kind);
  const savedName = (kind: FileKind, mapping: ColumnMapping) =>
    term.savedMappings.find((m) => m.kind === kind && sameMapping(m.mapping, mapping))?.name ?? null;

  function setField(report: FileReport, col: string, field: string) {
    const names = new Set(report.columns.map((c) => c.name));
    const m: ColumnMapping = { ...report.mapping, ...d.mapping[report.kind] };
    for (const [f, c] of Object.entries(report.mapping)) {
      if (c === col || (!names.has(c) && DERIVED_SOURCES[c]?.includes(col))) m[f] = ""; // stops feeding its old field(s)
    }
    if (field && DERIVED_SOURCES[field]?.includes(col)) {
      for (const f of Object.keys(DERIVED_SOURCES)) if (DERIVED_SOURCES[f].includes(col)) m[f] = f; // derived column
    } else if (field) m[field] = col;
    updateDraft({ mapping: { ...d.mapping, [report.kind]: m } });
    bump();
    void validate();
  }
  function applyMapping(kind: FileKind, mapping: ColumnMapping | null) {
    const rest = Object.fromEntries(Object.entries(d.mapping).filter(([k]) => k !== kind));
    // a mapping saved before a field existed (programs' Conflict Sheets tab, #111) keeps that field's current column
    updateDraft({ mapping: mapping ? { ...rest, [kind]: { ...reportOf(kind)?.mapping, ...mapping } } : rest });
    bump();
    void validate();
  }
  async function saveMapping(report: FileReport) {
    const name = mapName.trim() || `${SLOTS[report.kind].label} ${term.name}`;
    setBusy("save");
    try {
      await api.saveMapping(term.id, { name, kind: report.kind, mapping: report.mapping });
      setNote(`Saved the ${SLOTS[report.kind].label.toLowerCase()} mapping as “${name}” for ${term.name}.`);
      setMapName("");
      await refreshTerms();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  }

  // ---------- fixes ----------
  function addFixes(fixes: RowFix[]) {
    const key = (f: RowFix) => JSON.stringify([f.file, f.row, f.column ?? "", f.exclude ?? false]);
    const have = new Set(d.fixes.map(key));
    updateDraft({ fixes: [...d.fixes, ...fixes.filter((f) => !have.has(key(f)))] });
    setOpen(null);
    bump();
    void validate();
  }
  /** Every CSV row of the same section as `row` (same values in the course/section columns). */
  function sectionRows(row: number): number[] {
    const rows = prepared.find((p) => p.kind === "sections")?.rows;
    const report = reportOf("sections");
    if (!rows || !report) return [row];
    const header = rows[0].map(normHeader);
    const idx = report.columns
      .filter((c) => c.field === "course" || c.field === "section")
      .map((c) => header.indexOf(c.name))
      .filter((i) => i >= 0);
    const target = rows[row - 1];
    if (!target || !idx.length) return [row];
    const key = (r: string[]) => idx.map((i) => r[i] ?? "").join("\u0000");
    return rows.flatMap((r, i) => (i > 0 && key(r) === key(target) ? [i + 1] : []));
  }
  /** "MW 9:30AM-10:50AM" -> value fixes for whichever columns hold days/times in this file. */
  function timeFixes(row: number, text: string): RowFix[] | null {
    const m = text.trim().match(/^([MTWRFSU]+)\s+(\S+)\s*[-–]\s*(\S+)$/i);
    const report = reportOf("sections");
    if (!m || !report) return null;
    const [, days, start, end] = m;
    const fixes = report.columns.flatMap((c): RowFix[] => {
      const value = DERIVED_SOURCES.time.includes(c.name)
        ? `${days.toUpperCase()} ${start}-${end}`
        : { days: days.toUpperCase(), time: `${start}-${end}`, start, end }[c.field ?? ""];
      return value === undefined ? [] : [{ file: "sections", row, column: c.name, value }];
    });
    return fixes.length ? fixes : null;
  }

  // ---------- advanced: save dataset and open Run settings ----------
  async function proceedToRun() {
    // the same waits as Build: program codes, a failed or out-of-date convert, choices and a pick still saving
    if (!canOpenRun || choicesSavingRef.current || !result?.ok || !result.dataset) return;
    // 2026-11-14 (PR #132 fourth review): the result on screen must be the last answer for the files on screen: an
    // edit or a convert leaves the record pending until its check answers, while the older result may still show
    const rec = memory.checkedData;
    if (rec?.termId !== term.id || rec.fingerprint === null) {
      setError("These files changed since this check. Wait for their check to finish, then press Open Build settings again.");
      return;
    }
    setBusy("save");
    try {
      const { sheetWaiting } = await saveDatasetFrom(result, prepared);
      // 2026-11-20 review: a question about the exemptions sheet waits for Erin; Run would refuse the build, so stay here
      if (sheetWaiting) {
        setBusy(null);
        setNote(SHEET_STEP_NOTE);
        return;
      }
      router.push("/run");
    } catch (e) {
      setError(message(e));
      setBusy(null);
    }
  }

  const hasSchoolStaged = SCHOOL_KEYS.some((k) => schoolFiles[k]);
  // 2026-11-14 (PR #132 fourth review): a failed check left no report and nothing else runs it again (the error's only
  // action is Dismiss): the same files are checked again from here (with workbooks staged, Build schedule does it)
  const canRetryCheck = checkFailed && !hasSchoolStaged && canValidate(term);
  // Build will convert first when the workbooks on screen are not the ones the slots came from (U13)
  const needsConvert = hasSchoolStaged && memory.convertedFrom !== convertSignature(schoolFiles);
  const codeCounts = programCodeCounts(codeConfidence, picks);
  // the program-code gate applies to a students slot the convert filled, not to a saved dataset or a file chosen by hand
  const codesGateOn = memory.convertedKinds.includes("students") && !needsConvert;
  const modeBlock = dataModeIdBlock(term, result?.dataset);
  // 2026-11-05 (the owner's upload lifecycle rule): what is on file. Rooms: the workspace's rooms on file plus saved
  // capacities (null until GET rooms answers: then the gate asks for nothing it cannot know yet). Programs: this term's
  // core lists (its last upload's, or the ones copied from the term it was started from).
  // PR #131 reviews: a rooms read that FAILED counts as nothing on file (the strictest reading: the checklist then
  // asks for the Room capacity workbook, and the staged workbooks satisfy it); while it is still LOADING the gate
  // waits. Neither ever reads as "optional" before the rooms on file are known.
  const docsOnFile = roomsOnFile
    ? { rooms: roomsOnFileCount(roomsOnFile.roomSheet, roomsOnFile.roomCaps), programs: term.programs.length }
    : roomsOnFileState === "failed"
      ? { rooms: 0, programs: term.programs.length }
      : null;
  // the school-workbook path: workbooks are staged, or nothing is staged and nothing else is there to build from
  const schoolPath = hasSchoolStaged || (!uploadedFiles.size && !term.latestDatasetId);
  const missingDocs = docsOnFile && schoolPath ? requiredSchoolSlots(schoolFiles, docsOnFile) : [];
  const docsUnknown: "loading" | undefined = schoolPath && roomsOnFileState === "loading" ? "loading" : undefined;
  const firstSetup = !!docsOnFile && isFirstSetup(docsOnFile) && !term.latestDatasetId;
  // a checked dataset with students in a program that has no core list: never built (the Curriculum map is needed)
  const coresMissing = result?.ok && result.dataset && !needsConvert ? programsWithoutCores(result.dataset, term.programsInScope) : [];
  const buildGate = {
    termOpen: term.status === "open",
    sheetBlock: sheetPending.length > 0 && (choicesFresh || !hasSchoolStaged),
    canValidate: canValidate(term),
    hasSchoolStaged,
    hasSavedDataset: !!term.latestDatasetId,
    slotsFilled: uploadedFiles.size > 0,
    convertFailed: memory.convertFailed,
    programCodesPending: codesGateOn ? codeCounts.pending : 0,
    resultFailed: !!result && !result.ok && !needsConvert,
    modeBlock: !!modeBlock,
    choicesSaving,
    missingDocs,
    coresMissing,
    docsUnknown,
  };
  const canBuild = canBuildFrom(buildGate);
  // the students a "Fix the Master sheet first" stopped at, when nothing else in the convert was wrong (kept in session
  // memory for after a page change, when the groups are gone)
  const leftOutStop = leftOutStopCount(memory.convertFailed, bundleGroups, memory.leftOutStop);
  // one sentence for the Build button's title and the line next to it (round 8.1, B1); it points at a list only
  // while the convert's error or a red group is on the page
  const blockedReason = buildBlockedReason({
    ...buildGate,
    leftOut: leftOutStop,
    problemsShown: !!error || bundleGroups.some(isErrorGroup),
  });
  const canOpenRun = canOpenRunSettings({
    resultOk: !!result?.ok && !!result.dataset,
    modeBlock: !!modeBlock,
    sheetPending: sheetPending.length > 0,
    choicesSaving,
    programCodesPending: codesGateOn ? codeCounts.pending : 0,
    convertFailed: memory.convertFailed,
    needsConvert,
  });
  const building = busy === "build";
  // the pickers, Remove buttons and drop targets wait while a convert, build or save uses the files on screen
  const locked = filesLocked(busy);
  const datasetFallbackNote = !bundleNote
    ? (() => {
        const latest = datasets.find((d) => d.id === term.latestDatasetId);
        if (!latest) return null;
        const snap = snapshotFromDataset(term.id, latest);
        return snap ? datasetConvertNote(snap) : null;
      })()
    : null;
  const convertBanner = bundleNote ?? datasetFallbackNote;

  // ---------- store the Master sheet's schedule (a past year, or a current term whose grid already has sections) ----------
  const schedule = scheduleMemoryFor(term.id);
  const storePanel =
    term.status === "open" && (term.past || !!schedule?.rows.length) ? (
      <StoreSchedulePanel
        term={term}
        rows={schedule?.rows ?? null}
        unknownSections={schedule?.unknownSections ?? []}
        tbaSections={schedule?.tbaSections ?? []}
        sourceName={schedule?.sourceName ?? null}
        converted={!!convertBanner}
        runValidate={() => validate({ manageBusy: false, recheck: true })}
        saveDataset={saveDatasetFrom}
        onBusy={(on) => setBusy(on ? "store" : null)}
        disabled={busy !== null && busy !== "store"}
        onStored={async (runId, versionId) => {
          await refreshTerms();
          setRun(runId, versionId);
          router.push("/history");
        }}
      />
    ) : null;

  // ---------- render helpers ----------
  const counts = result?.counts;
  const ds = result?.dataset;
  function cardStatus(kind: FileKind): { tone: ChipTone; text: string; icon: "ok" | "warn" | "bad" | "pending" } {
    const r = reportOf(kind);
    if (!uploadedFiles.has(kind)) {
      if (kind === "programs" && term.programs.length)
        return { tone: "outline", text: "Using the term's programs", icon: "pending" };
      // round 9, QA U12: plain words, not a second label next to "Test term" (a run without exemptions can't be final)
      if (kind === "exemptions")
        return convertBanner
          ? { tone: "warn", text: "None yet: the run can't be marked final", icon: "warn" }
          : { tone: "outline", text: hasSchoolStaged ? "Waiting for Convert" : "Optional", icon: "pending" };
      if (kind === "program_settings") return { tone: "outline", text: "Optional", icon: "pending" };
      return { tone: "outline", text: hasSchoolStaged ? "Waiting for Convert" : uploadedFiles.size ? "Required" : "Filled by Convert, or choose a file", icon: "pending" };
    }
    if (!r)
      return {
        tone: "neutral",
        text: busy === "validate" ? "Checking…" : memory.convertedKinds.includes(kind) ? "Filled by Convert" : "Waiting for the other files",
        icon: "pending",
      };
    const mapping = r.missing.length + r.columns.filter((c) => c.match === "confirm").length;
    if (r.errors.length) return { tone: "bad", text: plural(r.errors.length, "error"), icon: "bad" };
    if (mapping) return { tone: "warn", text: `Mapping needed: ${plural(mapping, "column")}`, icon: "warn" };
    if (r.warnings.length) return { tone: "warn", text: plural(r.warnings.length, "warning"), icon: "warn" };
    return { tone: "ok", text: "Ready", icon: "ok" };
  }
  /** "v3": how many different files of this kind the term has seen, counting the one checked now; null before a check. */
  function fileVersion(kind: FileKind): string | null {
    if (!reportOf(kind)) return null;
    return `v${inputVersion(datasets, kind, null, prepared.find((p) => p.kind === kind)?.sha256)}`;
  }
  function cardMeta(kind: FileKind): string {
    const r = reportOf(kind);
    if (!r)
      return uploadedFiles.has(kind) ? `${(uploadedFiles.get(kind)!.size / 1024).toFixed(1)} KB` : "No file chosen";
    // round 9 (production label rule): no " · v3" here; the file versions are under the cards' Details (fileVersion)
    if (!counts) return plural(r.rows, "row");
    switch (kind) {
      case "sections":
        return `${plural(counts.sections, "section")} · ${plural(counts.courses, "course")}`;
      case "students":
        return [plural(r.rows, "row"), ...Object.entries(counts.studentsByProgram).map(([p, n]) => `${p} ${n}`)].join(" · ");
      case "programs":
        return `${plural(counts.programs, "program")}${ds ? ` · ${plural(new Set(ds.programs.flatMap((p) => p.coreCourses)).size, "core course")}` : ""}`;
      case "program_settings":
        return ds ? ds.programs.map((p) => `${p.name} ${p.coreUnitTarget}+${p.electiveUnits}`).join(" · ") : plural(r.rows, "row");
      case "exemptions":
        return plural(counts.exemptions, "exemption");
    }
  }
  const fileName = (kind: FileKind | null) =>
    kind ? (uploadedFiles.get(kind)?.name ?? SLOTS[kind].label) : "Across files";
  const original = (kind: FileKind, col: string) =>
    prepared.find((p) => p.kind === kind)?.rows?.[0].find((h) => normHeader(h) === col) ?? col;

  const report = reportOf(selected);
  const saved = report ? savedName(selected, report.mapping) : null;
  const savedOptions = term.savedMappings.filter((m) => m.kind === selected && m.name !== saved);
  const fixCount = d.fixes.length;

  const issues: { issue: Issue; bad: boolean; key: string }[] = [
    ...(result?.errors ?? []).map((issue, i) => ({ issue, bad: true, key: `e${i}` })),
  ];
  // 2026-11-20 (the owner: Erin does not need notes about classes no program uses): once a check gave a dataset, the
  // lines the converter marked as about a class no program uses fold behind one closed line (warning-fold.ts). Before
  // that every line shows. Errors and every unmarked line always show.
  const programUse = result?.dataset ? programCourses(result.dataset, schedule?.rows ?? []) : null;
  const bundleFold = foldNotes(
    bundleLines.map((text, i) => ({ text, about: bundleAbout.length === bundleLines.length ? bundleAbout[i] : null })),
    programUse,
  );
  const checkFold = foldNotes(result?.warnings ?? [], programUse);
  const warningGroups = collapseWarnings(checkFold.shown.map((w) => w.message));
  const openIssue = issues.find((x) => x.key === open?.key);
  const openRows = openIssue?.issue.file ? prepared.find((p) => p.kind === openIssue.issue.file)?.rows : null;
  const items: ChecklistItem[] = issues.map(({ issue, bad, key }) => {
    const { file, row } = issue;
    const csvRows = file ? prepared.find((p) => p.kind === file)?.rows : null;
    const timeish = file === "sections" && row && /time|tba|day|meeting/i.test(issue.message);
    const isOpen = open?.key === key;
    return {
      id: key,
      status: bad ? "bad" : "warn",
      title: (
        <>
          {bad ? "Error" : "Warning"}{" "}
          <span className={cx("small muted", s.loc)}>
            <span className="mono">{fileName(file)}</span>
            {row ? ` · row ${row}` : ""}
          </span>
        </>
      ),
      detail: (
        <>
          {issue.message}
          <span className={s.actions}>
            {file && bad && (!row || file !== "sections") && (
              <Button size="sm" onClick={() => pick(file)}>
                Fix in file
              </Button>
            )}
            {file && row && bad && (file !== "sections" || !timeish) && (
              <Button size="sm" onClick={() => addFixes([{ file, row, exclude: true }])}>
                Exclude row
              </Button>
            )}
            {file === "sections" && row && bad && (
              <Button
                size="sm"
                onClick={() => addFixes(sectionRows(row).map((r) => ({ file, row: r, exclude: true })))}
              >
                Exclude section
              </Button>
            )}
            {timeish && (
              <Button
                size="sm"
                aria-expanded={isOpen && open.what === "time"}
                aria-controls="issue-detail"
                onClick={() => setOpen(isOpen ? null : { key, what: "time" })}
              >
                Enter time
              </Button>
            )}
            {!bad && csvRows && row && (
              <Button
                size="sm"
                aria-expanded={isOpen && open.what === "row"}
                aria-controls="issue-detail"
                onClick={() => setOpen(isOpen ? null : { key, what: "row" })}
              >
                View row
              </Button>
            )}
          </span>
        </>
      ),
    };
  });
  for (const g of warningGroups) {
    items.push({
      id: `wg-${g.key}`,
      status: "warn",
      title: (
        <>
          Warning <span className={cx("small muted", s.loc)}>{g.count === 1 ? "1 line" : `${g.count} lines`}</span>
        </>
      ),
      detail:
        g.count === 1 ? (
          g.label
        ) : (
          <>
            {collapsedWarningLine(g)}
            <details>
              <summary className="small muted">Show all {g.count}</summary>
              <ul>
                {g.items.map((line) => (
                  <li key={line} className="small muted">
                    {line}
                  </li>
                ))}
              </ul>
            </details>
          </>
        ),
    });
  }
  if (checkFold.folded.length) {
    items.push({
      id: "wg-folded",
      status: "warn",
      title: <>Notes about classes no program uses</>,
      detail: (
        <details>
          <summary className="small muted">{foldSummary(checkFold.folded.length)}</summary>
          <ul>
            {checkFold.folded.map((w, i) => (
              <li key={`${i}-${w.message}`} className="small muted">
                {w.message}
              </li>
            ))}
          </ul>
        </details>
      ),
    });
  }
  // #119, 2026-11-20 (the build plan 3.5 and 13.7): a Master placement into a set whose program lists one member is a
  // question in the panel above (Questions about the exemptions sheet). What is left here is a placement into a set
  // the program lists none of: the build does not use it. Nothing here changes the Master's cells.
  const impact = (result?.placementImpact ?? []).filter((r) => r.listed.length === 0);
  if (impact.length) {
    items.push({
      id: "placement-impact",
      status: "warn",
      title: (
        <>
          Placements the build does not use <span className={cx("small muted", s.loc)}>Master sheet vs Curriculum map</span>
        </>
      ),
      detail: (
        <>
          {plural(impact.length, "Master placement")} name{impact.length === 1 ? "s" : ""} a course the student&apos;s
          program does not list at all, so the build does not use {impact.length === 1 ? "it" : "them"}. The
          Master&apos;s cells are kept as written.
          <details>
            <summary className="small muted">Show the {plural(impact.length, "row")}</summary>
            <RuledTable
              caption="Master placements the Curriculum map does not use"
              tight
              maxHeight={360}
              rows={impact}
              rowKey={(r) => `${r.andrewId} ${r.group}`}
              columns={[
                { key: "andrewId", header: "Student", mono: true },
                { key: "program", header: "Program" },
                { key: "group", header: "Group", render: (r) => r.options.join(" / ") },
                { key: "placed", header: "Master placement", mono: true },
              ]}
            />
          </details>
        </>
      ),
    });
  }
  for (const p of prepared) {
    for (const note of p.notes) {
      items.push({
        id: `note-${p.kind}-${note}`,
        status: "warn",
        title: (
          <>
            Read with a note <span className={cx("small muted", s.loc)}><span className="mono">{fileName(p.kind)}</span></span>
          </>
        ),
        detail: note,
      });
    }
  }
  for (const kind of KINDS) {
    const p = prepared.find((x) => x.kind === kind);
    const r = reportOf(kind);
    const engineDropped = r?.droppedPii ?? [];
    if (!p?.dropped.length && !engineDropped.length) continue;
    items.push({
      id: `removed-${kind}`,
      status: "ok",
      title: (
        <>
          Removed{" "}
          <span className={cx("small muted", s.loc)}>
            <span className="mono">{fileName(kind)}</span>
          </span>
        </>
      ),
      detail: [
        p?.dropped.length
          ? `Columns ${p.dropped.map((c) => `“${c}”`).join(" and ")} were dropped in your browser before upload.`
          : "",
        engineDropped.length ? `The engine dropped ${engineDropped.map((c) => `“${c}”`).join(", ")} on import.` : "",
      ]
        .filter(Boolean)
        .join(" "),
    });
  }

  const errors = result?.errors.length ?? 0;
  const warnings = checkFold.shown.length; // the chip counts the lines shown; Build acknowledges every line
  const foldedWarnings = checkFold.folded.length;
  // one line under "What the files say": where exemptions come from and how many the Master sheet gave
  const exemptionsLine = result?.counts
    ? `${plural(result.counts.exemptions, "exemption")} read from the Master sheet (EXEMPT cells and tabs).`
    : uploadedFiles.has("exemptions")
      ? "Exemptions are staged; the count shows once the files are checked."
      : convertBanner
        ? "No exemptions in the Master sheet (EXEMPT cells and tabs). Without any, the run can't be marked final: build now, add them, build again."
        : "Exemptions come from the Master sheet's EXEMPT cells and tabs. Results that aren't in it go in the box below.";
  // the Advanced fold opens itself when a table file was chosen by hand (not filled by a convert) or a column needs a
  // pick; otherwise the person's own toggle stands
  const advancedOpen =
    (!hasSchoolStaged && KINDS.some((k) => uploadedFiles.has(k) && !memory.convertedKinds.includes(k))) ||
    (result?.reports ?? []).some((r) => r.missing.length > 0 || r.columns.some((c) => c.match === "confirm"));

  return (
    <>
      <PageHeader
        title="Upload & check data"
        flowStep={1}
        actions={
          <>
            {drive && (
              <Button variant="secondary" onClick={() => void importDrive()} disabled={locked || busy !== null}>
                <CloudDownload size={16} aria-hidden />
                {busy === "drive" ? "Importing…" : "Import from Google Drive"}
              </Button>
            )}
            <label className={cx("btn btn--secondary", s.fileBtn)}>
              <Upload size={16} aria-hidden />
              Upload files
              <input
                type="file"
                multiple
                accept={ACCEPT}
                disabled={locked}
                aria-label="Upload files (sorted into slots by file name and sheet contents)"
                onChange={(e) => {
                  void addMany(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
          </>
        }
      >
        Drop this term&apos;s school workbooks here. The app checks them, tells you what it could not read, and builds
        the schedule from this page with one button.
      </PageHeader>

      <Panel
        title="1 · Your school files"
        eyebrow="Four Excel files"
        actions={
          <Button
            variant="secondary"
            onClick={() => void convertSchool()}
            disabled={busy !== null || SCHOOL_KEYS.every((k) => !(schoolWorkbookFiles.get(k) ?? schoolFiles[k]))}
          >
            {busy === "convert" ? "Converting…" : "Convert only"}
          </Button>
        }
      >
        {term.latestDatasetId && !uploadedFiles.size && !convertBanner && (
          <Notice tone="ok">
            This term already has a checked dataset on file. Press <strong>Build schedule</strong> below, or drop new
            school files only if you want to replace it.
          </Notice>
        )}
        {/* 2026-11-05 (the owner's upload lifecycle rule): the completeness check. The first setup of a workspace asks
            for all four workbooks once; afterwards only what this term still needs is listed (the Master sheet and the
            Conflict Sheets every term; the Curriculum map until core lists are on file; the Room capacity workbook
            never again once rooms are on file). Build stays off until the list is empty. */}
        {missingDocs.length > 0 && (
          <Notice tone={firstSetup ? "info" : "warn"} title={firstSetup ? "First setup: every school workbook once" : "Still needed before Build"}>
            {firstSetup && (
              <p className="small">
                This workspace has no rooms or core lists on file yet, so the first build needs all four workbooks. After it, the
                rooms are kept on file for every later term (edit them on the Rooms page), and a new term needs only its Master
                sheet and Conflict Sheets (and the Curriculum map when a program&apos;s cores changed).
              </p>
            )}
            <Checklist
              items={SCHOOL_KEYS.map((key): ChecklistItem => {
                const missing = missingDocs.find((d) => d.key === key);
                const staged = !!(schoolWorkbookFiles.get(key) ?? schoolFiles[key]);
                const onFile =
                  key === "room_capacity" && docsOnFile?.rooms
                    ? `${docsOnFile.rooms} room${docsOnFile.rooms === 1 ? "" : "s"} on file`
                    : key === "curriculum_map" && term.programs.length
                      ? `${term.programs.length} program${term.programs.length === 1 ? "" : "s"} with cores on file`
                      : "optional";
                return {
                  id: key,
                  status: missing ? "pending" : "ok",
                  title: SCHOOL_SLOTS[key].label,
                  detail: missing ? missing.why : staged ? "staged" : onFile,
                };
              })}
            />
          </Notice>
        )}
        <p>
          Drop Conflict Sheets, Curriculum map, Room capacity, and Master sheet. Build schedule converts these for you;
          Convert only shows what they say (the next panel) without building. Placement groups (exactly one of several
          courses) stay as alternatives — nothing is invented. Students must include Andrew ID and Last + First, or one
          Name column. The original Master is filed under Year then Program as uploaded. A drop of several files is routed by filename and sheet names; if a file is
          unclear you will be asked which slot it belongs to.
        </p>
        {slotPicks && slotPicks.length > 0 && (
          <Notice tone="warn" title="Which slot is each file?">
            <p className="small">
              These files did not match a slot with confidence by name and sheet contents. Check the slot for each (a
              preselected one is only a suggestion), then apply.
            </p>
            <ul className="stack-sm" style={{ listStyle: "none", padding: 0, margin: "8px 0 0" }}>
              {slotPicks.map((pick, i) => (
                <li key={`${pick.file.name}-${i}`} className="cluster">
                  <span className="mono small">{pick.file.name}</span>
                  {pick.why && <span className="small muted">{pick.why}</span>}
                  <select
                    aria-label={`Slot for ${pick.file.name}`}
                    value={pick.key}
                    onChange={(e) => {
                      const key = e.target.value as SchoolWorkbookKey | "";
                      setSlotPicks((prev) => prev?.map((p, j) => (j === i ? { ...p, key } : p)) ?? null);
                    }}
                  >
                    <option value="">Choose a slot…</option>
                    {SCHOOL_KEYS.map((key) => (
                      <option key={key} value={key}>
                        {SCHOOL_SLOTS[key].label}
                      </option>
                    ))}
                  </select>
                </li>
              ))}
            </ul>
            <div className="cluster" style={{ marginTop: 8 }}>
              <Button size="sm" variant="primary" onClick={() => void applySlotPicks()} disabled={locked || slotPicks.every((p) => !p.key)}>
                Put files in these slots
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setSlotPicks(null)}>
                Cancel
              </Button>
            </div>
          </Notice>
        )}
        {/* QA D8 (round 9): only on a Test term or a demo-data term, never on a real one */}
        {offersDemoWorkbooks(term.dataMode) && (
          <p className="small">
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void loadFakeSchoolFiles()}>
              Load fake demo workbooks
            </Button>
            {" "}
            (test001 / Test Student 001 — not real people)
          </p>
        )}
        <ul className={s.cards} aria-label="School workbooks">
          {SCHOOL_KEYS.map((key) => {
            const file = schoolWorkbookFiles.get(key) ?? schoolFiles[key];
            return (
              <li
                key={key}
                className={cx("file-card", s.card)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={dropSchool(key)}
              >
                <div className={s.cardHead}>
                  <span className={s.cardTitle}>{SCHOOL_SLOTS[key].label}</span>
                  {file ? <CircleCheck size={17} aria-hidden className={s.ok} /> : <Circle size={17} aria-hidden className={s.pending} />}
                </div>
                <p className="small muted">{SCHOOL_SLOTS[key].source}</p>
                {/* 2026-11-05: the slot is optional once the workspace has rooms on file (the next convert reuses them) */}
                {key === "room_capacity" && !file && docsOnFile && (
                  <p className={cx("small", roomSlotNote(roomsOnFile?.roomSheet, roomsOnFile?.roomCaps.length ?? 0).required ? s.warn : "muted")}>
                    {roomSlotNote(roomsOnFile?.roomSheet, roomsOnFile?.roomCaps.length ?? 0).text}
                  </p>
                )}
                <p className={cx("mono small", s.fname)}>
                  <FileText size={14} aria-hidden />
                  {file?.name ?? "—"}
                </p>
                <div className="cluster">
                  <label className={cx("btn btn--sm btn--secondary", s.fileBtn)}>
                    {file ? "Replace" : "Choose file"}
                    <input
                      id={`school-${key}`}
                      type="file"
                      accept=".xlsx,.xlsm"
                      disabled={locked}
                      aria-label={`${file ? "Replace" : "Choose"} ${SCHOOL_SLOTS[key].label}`}
                      onChange={(e) => {
                        setSchoolFile(key, e.target.files?.[0] ?? null);
                        e.target.value = "";
                      }}
                    />
                  </label>
                  {file && (
                    <Button size="sm" variant="ghost" onClick={() => setSchoolFile(key, null)} disabled={locked} aria-label={`Remove ${SCHOOL_SLOTS[key].label}`}>
                      Remove
                    </Button>
                  )}
                </div>
                {schoolCardError[key] && <p className="field-error">{schoolCardError[key]}</p>}
                {slotDoubt?.key === key && (
                  <p className="field-error">
                    {slotDoubt.message}{" "}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void assignSchool(key, slotDoubt.file, { trusted: true })}
                      disabled={locked}
                      aria-label={`Keep ${slotDoubt.file.name} in the ${SCHOOL_SLOTS[key].label} slot anyway`}
                    >
                      Keep it here anyway
                    </Button>
                  </p>
                )}
                {key === "master_sheet" && (
                  <div className="stack-sm">
                    <label className="small">
                      <input
                        type="checkbox"
                        checked={policy === "keep"}
                        disabled={busy !== null}
                        onChange={(e) => changePolicy(e.target.checked ? "keep" : "resection")}
                      />{" "}
                      Keep the section letters already in the Master sheet as locked placements
                    </label>
                    <p className="tiny muted">
                      {policy === "keep"
                        ? schedule?.rows.length
                          ? `${plural(schedule.rows.length, "section cell")} read from the Students tab will be locked on the first build, from Build schedule here, the Build page or the Dashboard alike; a rebuild keeps its own locks.`
                          : "Section letters already in the Students tab become locked placements on the first build (the office's own placements)."
                        : "Re-section them instead (ignore the letters; a fresh build)"}
                    </p>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <p className="small muted">
          Limits: {MAX_BYTES / (1024 * 1024)} MB per file · 50,000 rows · 200 columns. Extra columns are ignored.
          Duplicate Andrew IDs and missing tabs are listed in the summary.
        </p>
      </Panel>
      {storePanel}

      <Panel title="2 · What the files say" eyebrow="After a convert">
        {convertBanner ? (
          <>
            <Notice tone="ok">{convertBanner}</Notice>
            {termHints.map((hint) => (
              <Notice key={hint} tone="warn">
                {hint}
              </Notice>
            ))}
            {detectedPrograms.length > 0 && (
              <Notice title="Programs in this file">
                <ul>
                  {detectedPrograms.map((line, i) => (
                    <li key={`${i}-${line}`}>{line}</li>
                  ))}
                </ul>
              </Notice>
            )}
            {Object.keys(codeConfidence).length > 0 && (
              <Notice tone={codeCounts.pending > 0 ? "warn" : "info"} title={programCodesTitle(codeCounts)}>
                <p className="small">
                  A code the files name exactly is applied as it is. A short or unknown code (MS, MS-DC, MS3) waits for
                  your pick: nothing is dropped or invented. Picks are kept for this term, applied after every convert and
                  saved with the dataset.
                </p>
                <ul className="stack-sm">
                  {Object.keys(codeConfidence)
                    .sort((a, b) => {
                      const rank = (c: string) => (picks[c] ? 2 : codeConfidence[c] === "unknown" ? 0 : codeConfidence[c] === "guessed" ? 1 : 3);
                      return rank(a) - rank(b) || a.localeCompare(b);
                    })
                    .map((code) => {
                      const confidence = codeConfidence[code];
                      const picked = picks[code] ?? "";
                      const guess = programMap[code] ?? "";
                      return (
                        <li key={code} className="cluster">
                          <span className="mono">{code}</span>
                          {picked ? (
                            <span className="small">confirmed</span>
                          ) : confidence === "guessed" ? (
                            <span className="small">guessed, confirm it</span>
                          ) : confidence === "unknown" ? (
                            <span className="small">needs a mapping</span>
                          ) : null}
                          <select
                            className="input"
                            value={picked || (confidence === "exact" ? guess : "")}
                            aria-label={`Map program code ${code}`}
                            disabled={!rawStudentsCsv || busy !== null}
                            onChange={(e) => pickProgramCode(code, e.target.value)}
                          >
                            {confidence !== "exact" && (
                              <option value="">{confidence === "guessed" && guess ? `Guessed: ${guess} (confirm)` : "Map this code…"}</option>
                            )}
                            <option value={code}>Use “{code}” as its own program</option>
                            {programOptions
                              .filter((n) => n !== code)
                              .map((n) => (
                                <option key={n} value={n}>
                                  {n}
                                </option>
                              ))}
                          </select>
                        </li>
                      );
                    })}
                </ul>
                {unknownTracks.length > 0 && codeCounts.pending === 0 && (
                  <p className="tiny muted">Every unknown code has a pick.</p>
                )}
              </Notice>
            )}
            {/* round 10 (K2): the drift, with "Use the sheet's 60" for admins; its warning group is the same text */}
            <RoomDriftNotice
              key={roomDrift.map((d) => `${d.room}:${d.sheet}:${d.saved}`).join("|")}
              termId={term.id}
              drift={roomDrift}
              canChange={hasRole(role, "admin") && canEdit}
            />
            {bundleGroups.length > 0 && (
              <div className="stack-sm">
                {bundleGroups.filter((g) => !(roomDrift.length && g.type === "room_drift"))
                  .map((g) => ({ g, f: foldGroup(g, programUse) }))
                  .filter(({ f }) => !f.hidden)
                  .map(({ g, f }, gi) => (
                    <Notice key={`${g.type}-${gi}`} tone={isErrorGroup(g) ? "bad" : "info"} title={`${g.label} · ${f.count}`}>
                      <p>{f.message}</p>
                      {f.examples.length > 0 && g.type !== "names_dropped" && (
                        <ul>
                          {f.examples.slice(0, 4).map((ex, ei) => (
                            <li key={`${ei}-${ex}`} className="small muted">{ex}</li>
                          ))}
                        </ul>
                      )}
                    </Notice>
                  ))}
              </div>
            )}
            {bundleLines.length > 0 && (
              <details className={s.bundleWarn}>
                <summary>
                  {plural(bundleFold.shown.length, "convert warning")} (unresolved choices, OR groups, TBA, placeholder IDs)
                </summary>
                <ul className={s.bundleList}>
                  {bundleFold.shown.slice(0, 80).map((line, i) => (
                    <li key={i}>{line.text}</li>
                  ))}
                  {bundleFold.shown.length > 80 && <li>…and {bundleFold.shown.length - 80} more</li>}
                </ul>
                {bundleFold.folded.length > 0 && (
                  <details>
                    <summary className="small muted">{foldSummary(bundleFold.folded.length)}</summary>
                    <ul className={s.bundleList}>
                      {bundleFold.folded.slice(0, 80).map((line, i) => (
                        <li key={i}>{line.text}</li>
                      ))}
                      {bundleFold.folded.length > 80 && <li>…and {bundleFold.folded.length - 80} more</li>}
                    </ul>
                  </details>
                )}
              </details>
            )}
          </>
        ) : (
          <p className={s.empty}>Drop the four files and press Build schedule or Convert only to see what they say.</p>
        )}
        <SheetQuestionsPanel
          termId={term.id}
          state={choices.state}
          onChange={choices.setState}
          editable={term.status === "open"}
          texts={sheetTextMap}
          dataset={shownDataset}
          onSaving={onChoicesSaving}
        />
        <PreferencesPanel
          view={prefView}
          stored={prefCount(result?.dataset ?? (savedDataset?.id === term.latestDatasetId ? savedDataset.dataset : null))}
          on={preferencesSettingOf(term)}
        />
        {/* 2026-11-20 (the owner): how each exemption was read and how the build applies it, under the term's saved
            answer for each (program, cell) (shown and changeable on the Build page under 2. Policies). Review: with
            Erin's answers above written in (withUploadAnswers), as the build reads them */}
        <ExemptReadingPanel
          dataset={exemptReadDataset}
          rules={exemptRulesOf(term)}
          termId={term.id}
          usePreferences={preferencesSettingOf(term)}
        />
        <ChoicesPanel
          termId={term.id}
          state={choices.state}
          onChange={choices.setState}
          editable={term.status === "open"}
          dataset={choicesDataset}
          onSaving={onChoicesSaving}
        />
        {term.dataMode === "synthetic" && (convertBanner || uploadedFiles.has("students")) && (
          <Notice tone="warn">
            This term is <strong>Synthetic demo data</strong>. Generated IDs (<code>x…</code> or{" "}
            <code>test001</code>) are allowed. Real Andrew IDs will be refused — start a new term for
            those.
          </Notice>
        )}
        <p className="small">{exemptionsLine}</p>
        <details>
          <summary>Add exam results that aren&apos;t in the Master yet</summary>
          <p>Paste Andrew IDs for one course. Spaces, tabs or new lines all work.</p>
          <Field label="Course name or number"><input value={exemptCourse} onChange={(e) => setExemptCourse(e.target.value)} placeholder="95-703 or exact course name" /></Field>
          <Field label="Andrew IDs"><textarea rows={5} value={exemptIds} onChange={(e) => setExemptIds(e.target.value)} placeholder="abc12 def34&#10;ghi56" /></Field>
          <Button onClick={() => void addExemptions()} disabled={!exemptCourse.trim() || !exemptIds.trim() || !!busy}>Add exemptions for this course</Button>
          {exemptMessage && <p role="status">{exemptMessage}</p>}
          {exemptPreview.length > 0 && <details><summary>{exemptPreview.length.toLocaleString()} exemption {exemptPreview.length === 1 ? "entry" : "entries"} · review list</summary><ul>{exemptPreview.slice(0, 200).map(([id, course]) => <li key={`${id}/${course}`}><span className="mono">{id}</span> · {course}</li>)}</ul>{exemptPreview.length > 200 && <p>Showing the first 200; all entries are included in validation.</p>}</details>}
        </details>
      </Panel>

      <Panel
        title="3 · Check and build"
        flush
        actions={
          result && (
            <>
              <Chip tone={errors ? "bad" : "ok"}>{plural(errors, "error")}</Chip>
              <Chip tone={warnings ? "warn" : "ok"}>{plural(warnings, "warning")}</Chip>
            </>
          )
        }
      >
        {building && <BuildStatus stage={buildStage} startedAt={buildStartedAt} onStop={buildStage === BUILD_STAGE ? () => stopRef.current?.abort() : null} />}
        <div className={s.pad} aria-live="polite">
          {busy === "validate" && (
            <p className="small muted" role="status">
              Checking the files…
            </p>
          )}
          {!result && busy !== "validate" && (
            <p className={s.empty}>
              {hasSchoolStaged
                ? "Build schedule converts the files and checks them first."
                : canRetryCheck
                  ? <>
                      The last check of these files didn&apos;t finish, so there is no report yet.{" "}
                      <Button size="sm" variant="ghost" onClick={() => void validate({ recheck: true })} disabled={busy !== null}>
                        Check again
                      </Button>
                    </>
                : uploadedFiles.size === 1 && uploadedFiles.has("exemptions") && term.latestDatasetId
                  ? // 2026-10-31: after pasting exemption results on a term with files on file, the generic line asked for
                    // the sections and students files with no reason; say why, and the way back to building as it was
                    "Pasted exemptions are checked together with the school files: drop the four files again and press Build schedule. To build with the files on file as they are, remove the exemptions file under Advanced."
                : uploadedFiles.size
                  ? "Choose the sections and students files (and programs, unless the term already has them) to check them."
                  : "Drop the four school files above, then press Build schedule."}
            </p>
          )}
          {result && items.length === 0 && (
            <p className="small">No problems found in {plural(result.reports.length, "file")}.</p>
          )}
          {items.length > 0 && <Checklist items={items} />}
          {openIssue?.issue.file && openIssue.issue.row && open && (
            <div id="issue-detail" className={s.expand}>
              <p className="small strong">
                <span className="mono">{fileName(openIssue.issue.file)}</span> · row {openIssue.issue.row}
              </p>
              {open.what === "row" ? (
                <dl className="kv small">
                  {(openRows?.[0] ?? []).map((h, i) => (
                    <Fragment key={i}>
                      <dt>{h}</dt>
                      <dd className="mono">{openRows?.[(openIssue.issue.row ?? 1) - 1]?.[i] || "—"}</dd>
                    </Fragment>
                  ))}
                </dl>
              ) : (
                <TimeFix
                  onApply={(text) => {
                    const fixes = timeFixes(openIssue.issue.row as number, text);
                    if (fixes) addFixes(fixes);
                    else
                      setError(
                        "Type the meeting as days and times, e.g. MW 9:30AM-10:50AM, and map the days/time columns first.",
                      );
                  }}
                />
              )}
            </div>
          )}
          {fixCount > 0 && (
            <p className={cx("small", s.fixLine)}>
              {plural(d.fixes.filter((f) => f.exclude).length, "row")} excluded ·{" "}
              {plural(new Set(d.fixes.filter((f) => !f.exclude).map((f) => f.row)).size, "row")} edited in this check
              (your file is unchanged).{" "}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  updateDraft({ fixes: [] });
                  bump();
                  void validate();
                }}
              >
                Clear fixes
              </Button>
            </p>
          )}
        </div>
        {modeBlock && (
          <Notice tone="bad" title="Wrong data mode for these files">
            {modeBlock}
          </Notice>
        )}
        {note && <Notice tone="ok">{note}</Notice>}
        {error && (
          <div id="build-problem">
            <Notice
              tone="bad"
              actions={
                <Button size="sm" variant="ghost" onClick={() => setError(null)}>
                  Dismiss
                </Button>
              }
            >
              {error}
            </Notice>
          </div>
        )}
        <div className={s.foot}>
          <p className="small muted">
            {blockedReason ??
              (result
                ? errors
                  ? "Fix errors before building."
                  : "Ready — Build schedule uses these checked files."
                : hasSchoolStaged
                  ? "Ready — Build schedule converts the school workbooks first."
                  : buildGate.canValidate
                    ? "Ready — Build schedule checks these files first."
                    : "Ready — Build schedule uses the dataset on file.")}
            {warnings + foldedWarnings > 0 && !errors && !blockedReason
              ? ` Building acknowledges ${plural(warnings + foldedWarnings, "warning")}${foldedWarnings ? `, ${foldedWarnings.toLocaleString("en-US")} of them about classes no program uses` : ""}.`
              : ""}
          </p>
          <div className={s.footActions}>
            <Button
              variant="primary"
              icon={Play}
              onClick={() => void buildSchedule()}
              disabled={!canBuild || busy !== null}
              title={blockedReason ?? undefined}
            >
              {building ? "Building…" : "Build schedule"}
            </Button>
            <Button
              variant="secondary"
              onClick={() => void proceedToRun()}
              disabled={!canOpenRun || busy !== null}
              title={choicesSaving ? "Saving your picks…" : undefined}
            >
              {busy === "save" ? "Saving…" : "Open Build settings"}
              <ArrowRight size={16} aria-hidden />
            </Button>
          </div>
        </div>
      </Panel>

      <details className={s.advanced} open={advancedOpen}>
        <summary>Advanced: the converted tables and column mapping</summary>
        <p className="small muted">
          Unit targets come from a “Core units: N” line in the Curriculum map or from Build settings; advisor emails are set on
          Build settings.
        </p>
        <ul className={s.cards} aria-label="Input files">
          {KINDS.filter((kind) => kind !== "program_settings" || uploadedFiles.has(kind)).map((kind) => {
            const st = cardStatus(kind);
            const file = uploadedFiles.get(kind);
            const Icon = { ok: CircleCheck, warn: TriangleAlert, bad: CircleX, pending: Circle }[st.icon];
            return (
              <li
                key={kind}
                className={cx("file-card", selected === kind && "file-card--selected", s.card)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={drop(kind)}
              >
                <div className={s.cardHead}>
                  <button
                    type="button"
                    className={s.cardTitle}
                    aria-pressed={selected === kind}
                    onClick={() => setSelected(kind)}
                  >
                    {SLOTS[kind].label}
                  </button>
                  <Icon size={17} aria-hidden className={s[st.icon]} />
                </div>
                <p className="small muted">{SLOTS[kind].source}</p>
                <p className={cx("mono small", s.fname)}>
                  <FileText size={14} aria-hidden />
                  {file?.name ?? "—"}
                </p>
                <p className="small muted">{cardMeta(kind)}</p>
                <p>
                  <Chip tone={st.tone}>{st.text}</Chip>
                </p>
                <div className="cluster">
                  <label className={cx("btn btn--sm btn--secondary", s.fileBtn)}>
                    {file ? "Replace" : "Choose file"}
                    <input
                      id={`file-${kind}`}
                      type="file"
                      accept={ACCEPT}
                      disabled={locked}
                      aria-label={`${file ? "Replace" : "Choose"} the ${SLOTS[kind].label.toLowerCase()} file`}
                      onChange={(e) => {
                        setFile(kind, e.target.files?.[0] ?? null);
                        e.target.value = "";
                      }}
                    />
                  </label>
                  {file && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setFile(kind, null)}
                      disabled={locked}
                      aria-label={`Remove the ${SLOTS[kind].label.toLowerCase()} file`}
                    >
                      Remove
                    </Button>
                  )}
                </div>
                {cardError[kind] && <p className="field-error">{cardError[kind]}</p>}
              </li>
            );
          })}
        </ul>
        {KINDS.some((k) => fileVersion(k)) && (
          <RunDetails>
            File versions:{" "}
            {KINDS.flatMap((k) => {
              const v = fileVersion(k);
              return v ? [`${SLOTS[k].label} ${v}`] : [];
            }).join(" · ")}
          </RunDetails>
        )}
        <Panel
          title={`Map columns · ${SLOTS[selected].label}`}
          flush
          actions={
            report && (
              <>
                <Chip tone="outline">
                  {report.filename}
                  {report.sheet ? ` · sheet “${report.sheet}”` : ""}
                </Chip>
                {saved && <span className="small muted">Saved as “{saved}”</span>}
                {savedOptions.slice(0, 3).map((m) => (
                  <Button key={m.name} size="sm" variant="ghost" onClick={() => applyMapping(selected, m.mapping)}>
                    Use “{m.name}”
                  </Button>
                ))}
              </>
            )
          }
        >
          {!report ? (
            <p className={s.empty}>
              {uploadedFiles.has(selected)
                ? busy === "validate"
                  ? "Reading the file…"
                  : canRetryCheck
                    ? "The last check didn't finish. Press Check again under 3 · Check and build to see the columns."
                    : "Columns appear once sections, students and programs are chosen."
                : `Choose the ${SLOTS[selected].label.toLowerCase()} file to see its columns.`}
            </p>
          ) : (
            <>
              <RuledTable
                caption={`Column mapping for ${report.filename}`}
                tight
                rows={report.columns}
                rowKey={(c) => c.name}
                empty="No columns found."
                columns={[
                  {
                    key: "name",
                    header: "Column in your file",
                    render: (c) => <strong>{original(selected, c.name)}</strong>,
                  },
                  {
                    key: "sample",
                    header: "Sample",
                    mono: true,
                    className: s.narrowHide,
                    render: (c) => c.sample || <span className="faint">—</span>,
                  },
                  {
                    key: "arrow",
                    header: <span className="sr-only">maps to</span>,
                    width: 24,
                    className: s.narrowHide,
                    render: () => <ArrowRight size={14} aria-hidden className="faint" />,
                  },
                  {
                    key: "field",
                    header: "Scheduler field",
                    render: (c) => (
                      <select
                        className={cx("input", s.fieldSelect, c.match === "confirm" && s.confirm)}
                        value={c.field ?? ""}
                        aria-label={`Scheduler field for ${original(selected, c.name)}`}
                        onChange={(e) => setField(report, c.name, e.target.value)}
                        disabled={busy !== null}
                      >
                        <option value="">Ignore</option>
                        {Object.entries(FIELDS[selected]).map(([f, label]) => (
                          <option key={f} value={f}>
                            {f === "days" && DERIVED_SOURCES.time.includes(c.name) ? "Days + times" : label}
                          </option>
                        ))}
                      </select>
                    ),
                  },
                  {
                    key: "parsed",
                    header: "Parsed as",
                    mono: true,
                    render: (c) => c.parsed,
                  },
                  {
                    key: "match",
                    header: "Match",
                    render: (c) => <Chip tone={MATCH[c.match][0]}>{MATCH[c.match][1]}</Chip>,
                  },
                ]}
              />
              {report.missing.length > 0 && (
                <div className={s.pad}>
                  <Notice tone="bad" title="Required fields without a column">
                    {report.missing.map((f) => FIELDS[selected][f] ?? f).join(", ")}. Pick the column that holds each.
                  </Notice>
                </div>
              )}
              <div className={s.foot}>
                <p className="small muted">
                  Preview: {cardMeta(selected)}
                  {d.mapping[selected] ? " · edited mapping" : ""}
                </p>
                <div className="cluster">
                  <Button onClick={() => applyMapping(selected, null)} disabled={!d.mapping[selected] || busy !== null}>
                    Reset to auto
                  </Button>
                  <input
                    className={cx("input", s.nameInput)}
                    value={mapName}
                    maxLength={60}
                    placeholder={`${SLOTS[selected].label} ${term.name}`}
                    aria-label="Name for the saved mapping"
                    onChange={(e) => setMapName(e.target.value)}
                  />
                  <Button
                    variant="dark"
                    onClick={() => void saveMapping(report)}
                    disabled={busy !== null || report.missing.length > 0}
                  >
                    Save mapping for this term
                  </Button>
                </div>
              </div>
            </>
          )}
        </Panel>
      </details>
      {confirmDialog}
      {clashingLettersDialog}
      {tbaDialog}
      {exemptRuleDialog}
    </>
  );
}

function TimeFix({ onApply }: { onApply: (text: string) => void }) {
  const [text, setText] = useState("");
  return (
    <form
      className={s.inlineForm}
      onSubmit={(e) => {
        e.preventDefault();
        onApply(text);
      }}
    >
      <Field label="Meeting days and times" hint="e.g. MW 9:30AM-10:50AM">
        <input value={text} onChange={(e) => setText(e.target.value)} autoFocus />
      </Field>
      <Button type="submit" size="sm" variant="dark">
        Apply
      </Button>
    </form>
  );
}
