"use client";
// Step 2 · Build the schedule (mockup 04). Programs, policies and priorities -> engine `schedule` on the term's latest
// dataset with the head version as the base -> POST …/runs -> /results. "Validate only" checks without saving.
// Round 9 wave 2 (QA U13): one word, "Build", for the title, the panel and the button (the /run URL stays); the run and
// version numbers, the input versions and the lock count sit behind the Build panel's Details toggle.
// PR 4b-1 (the owner's rules, Parth, 2026-11-11): the engine never moves a room on its own. The page runs the room check
// on its own choices (Keep locks, programs) and lists the recommendations pre-picked under one primary button, "Accept
// recommendations and build": Erin's click writes them as room decisions (room-decisions-store.ts), then builds. A
// decision that no longer applies (with Revoke), a room no room fits (the build leaves the Master sheet's
// own placements and rows saved with the room confirmed where they are, moves every other locked row out of it or
// leaves it for a person, adds nobody to it, and the room shows as OVER ROOM: the owner, 2026-11-20)
// and a unit it can't size are said above the button. EGM review (2026-11-11): a room check that failed keeps Build off
// (Retry); the clashing-letters question is asked before anything is accepted; a build that fails after the accept says
// the decisions were saved; with no signing key (a preview or a dev server) the build runs without accepting and says
// so. Upload's and the Dashboard's Build send Erin here when a recommendation is open (build-schedule.ts
// RoomRecommendationsOpen). Per-line "Pick another room" / "Leave for me" are PR 4b-2.
import { CircleCheck, CircleStop, LoaderCircle, Play, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "@/components/AppProvider";
import { ArchiveFilingNotice } from "@/components/ArchiveFilingNotice";
import { PageHeader } from "@/components/PageHeader";
import { RunDetails } from "@/components/RunDetails";
import { SaveStatus } from "@/components/SaveStatus";
import {
  Button,
  ButtonLink,
  Checklist,
  Chip,
  cx,
  Notice,
  Panel,
  RunSteps,
  type ChecklistItem,
  type RunStep,
} from "@/components/ui";
import * as api from "@/lib/api";
import { checkedButUnsaved, getSessionValue, useCheckedButUnsaved } from "@/lib/session";
import { changedPrograms, changedSettings, fileTargetHint, parseUnitTarget, unitTargetsValue, unitTargetTexts } from "@/lib/term-autosave";
import { useAutosave } from "@/lib/useAutosave";
import {
  dataModeOf,
  SETTINGS_BOUNDS,
  SETTINGS_DEFAULTS,
  type Dataset,
  type DatasetMeta,
  type RoomCheckResult,
  type ScheduleResult,
  type Settings,
  type TermWithHead,
  type VersionData,
} from "@/lib/types";
import { programSkipNotes } from "@/lib/build-schedule-defaults";
import { buildInputs, datasetWithChoices, datasetWithRoomMoves, roomData, withUploadAnswers } from "@/lib/build-choices";
import { cutWhole, type ChoiceState } from "@/lib/choices";
import {
  acceptThenBuild,
  backedOutAfterAccept,
  BuildBackedOut,
  buildFailureText,
  checkRooms,
  confirmReleased,
  exemptAnswersForAccept,
  exemptRulesNow,
  keptStartRows,
  lockedOutcome,
  reportBuildOutcome,
  reportBuildStopped,
  RoomRecommendationsOpen,
  roomRecommendationsToast,
  roomsBeforeBuild,
  throwIfStopped,
  UNSIGNED_CHECK_WORDS,
} from "@/lib/build-schedule";
import { decisionWire } from "@/lib/room-decisions";
import { lockedStart, masterSeedOf, type MasterSeed } from "@/lib/build-schedule-seed";
import { roomConfirmedWire } from "@/lib/room-keep";
import { useClashingLetters } from "@/components/ClashingLettersDialog";
import { useConfirm } from "@/components/ConfirmDialog";
import { useTbaQuestion } from "@/components/TbaQuestionDialog";
import { rowsBuildMayNotAdd, tbaClassesInBuild, unfillableMessage } from "@/lib/section-kind";
import { placeTbaFor, TBA_POLICY_LABEL, tbaAnswerOf, tbaPolicyWords } from "@/lib/tba-question";
import { useExemptRuleQuestion } from "@/components/ExemptRuleDialog";
import {
  EXEMPT_FIRST_ONLY,
  EXEMPT_RULE_FIRST_ONLY,
  EXEMPT_RULE_POLICY_LABEL,
  EXEMPT_RULE_WHOLE,
  EXEMPT_WHOLE,
  earlierExemptAnswer,
  assertBuildExemptRules,
  exemptRuleLabel,
  exemptRulePolicyLegend,
  exemptRulePolicyWords,
  exemptRulesOf,
  exemptionRulesForDataset,
  multiCourseCells,
  savedExemptRule,
  withExemptRules,
  type ExemptRuleCell,
} from "@/lib/exempt-rule";
import type { ExemptionRule } from "@/lib/types";
import { lockedPairsOf, POLICY_LABEL as PREFS_POLICY_LABEL, policyWords as prefsPolicyWords, prefCount, preferencesSettingOf } from "@/lib/preferences";
import { overMaxCountWords } from "@/lib/over-max";
import { WARNING_MAX_CHARS } from "@/lib/warning-collapse";
import { requestsPlacedLine } from "@/lib/run-words";
import { showToast } from "@/lib/toast";
import { buildValidate, canValidate, inputsLine } from "../upload/prepare";
import s from "./page.module.css";

type Weight = "weightBalance" | "weightOverCapacity" | "weightMini" | "weightLongDay";
const SLIDERS: { key: Weight; label: string; hint: (st: Settings) => string }[] = [
  {
    key: "weightBalance",
    label: "Even section sizes",
    // PR 3 (2026-11-10): evenness is a rule now, not a weight: the build always evens each course out to a gap of 2
    // (by each section's max, up to its room), whatever this is set to; it only ranks where a student is FIRST placed
    hint: () =>
      "Ranks where each student is first placed. Every build then evens each course out to within 2 seats of each section's share (by its max, up to its room), whatever this is set to; a student it moves against an 'avoid if' note or into a Friday overlap is named.",
  },
  {
    key: "weightOverCapacity",
    label: "Stay under the section max",
    // 2026-11-10: the "Allow seats over the max" switch is gone; the build never seats past a room, and this weight
    // only orders the move suggestions in Students that go past a max (a seat a person confirms)
    hint: () =>
      "Ranks the move suggestions in Students that go past a section's max. A build never needs it: the max is the planning target, a full section takes students up to its room's seats at that moment, the build never adds a student past the room, and a student with no seat left is listed under Needs attention.",
  },
  {
    key: "weightMini",
    label: "Balance minis (2 + 2, not 3 + 1)",
    hint: () => "Penalises mini-1 vs mini-2 unit imbalance per student.",
  },
  {
    key: "weightLongDay",
    label: "Avoid long days",
    hint: (st) => `A day longer than ${st.maxDaySpanMinutes / 60} h (first class start to last class end) is flagged.`,
  },
];
const MODE_WORDS = { synthetic: "demo data only", anonymized: "real IDs and names", real: "real IDs and names", test: "test data" } as const;
const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
/** Round 8 (QA G01): the server refuses to save a run built from a dataset that is no longer the term's latest (someone
 *  saved a newer upload since this page loaded). The page then refreshes and builds from the newest one, once. */
const staleDataset = (e: unknown): e is api.ApiError =>
  e instanceof api.ApiError && e.status === 409 && e.message.startsWith("A newer dataset was saved");
const n = (x: number) => x.toLocaleString();
const plural = (x: number, w: string) => `${n(x)} ${w}${x === 1 ? "" : "s"}`;

type Phase =
  | { kind: "idle" }
  | {
      // round 9: no start or end time is kept: the page shows no timer and no "how fast it ran" (timingMs is still
      // stored with the run and sent by the API)
      kind: "run";
      result?: ScheduleResult;
      saved?: number;
      error?: string;
      status?: number;
    }
  | { kind: "check"; busy: boolean; title: string; items: ChecklistItem[] };

export default function RunPage() {
  const { term, canEdit } = useApp();
  if (!canEdit) {
    return (
      <>
        <PageHeader title="Build the schedule" flowStep={2} />
        <Notice tone="info">Your access is Read only: Review, the grid and History show the schedule.</Notice>
      </>
    );
  }
  if (!term) {
    return (
      <>
        <PageHeader title="Build the schedule" flowStep={2} />
        <Notice tone="info">No term yet. An admin creates one on History.</Notice>
      </>
    );
  }
  return <RunBody key={term.id} term={term} />;
}

/** The Build page's 2. Policies controls for the saved exempt answers, one fieldset per (program, either-or cell)
 *  (exempt-rule.ts multiCourseCells). Cells with a student marked exempt in the current files are shown; the rest fold
 *  into a details list, since their answer changes nothing this term. Neither radio is checked until answered. */
function ExemptRulePolicies({
  cells,
  saved,
  disabled,
  frozen,
  usePreferences,
  onChange,
  approved,
  onPropose,
}: {
  cells: ExemptRuleCell[];
  saved: Record<string, string>;
  disabled: boolean;
  frozen: boolean;
  /** the preferences switch above: the words promise a preference only while it is on */
  usePreferences: boolean;
  onChange: (key: string, rule: string | null) => void;
  approved: Record<string, string>;
  onPropose: (cell: ExemptRuleCell, rule: ExemptionRule) => void;
}) {
  if (!cells.length) return null;
  const row = (cell: ExemptRuleCell, i: number, group: string) => {
    const termRule = savedExemptRule(saved, cell.program, cell.courses);
    const defaultRule = cell.conflicting ? undefined : approved[cell.key];
    const rule = termRule ?? defaultRule;
    const name = `exempt-rule-${group}-${i}`;
    return (
      <fieldset key={cell.key} className={s.tbaPolicy} disabled={disabled} aria-describedby={`${name}-desc`}>
        <legend className="strong">{exemptRulePolicyLegend(cell)}</legend>
        <span className={s.tbaChoices}>
          <label>
            <input type="radio" name={name} checked={rule === EXEMPT_WHOLE} onChange={() => onChange(cell.key, EXEMPT_WHOLE)} /> {EXEMPT_RULE_WHOLE}
          </label>
          <label>
            <input type="radio" name={name} checked={rule === EXEMPT_FIRST_ONLY} onChange={() => onChange(cell.key, EXEMPT_FIRST_ONLY)} /> {EXEMPT_RULE_FIRST_ONLY}
          </label>
        </span>
        <p id={`${name}-desc`} className="small muted">
          {exemptRulePolicyWords(rule, cell, frozen, usePreferences).join(" ")}
          {!termRule && defaultRule && " Uses your approved default in this workspace."}
        </p>
        {(termRule === EXEMPT_WHOLE || termRule === EXEMPT_FIRST_ONLY) && !frozen && (
          <Button size="sm" disabled={disabled} onClick={() => onPropose(cell, termRule)}>Propose as a future rule</Button>
        )}
        {!termRule && defaultRule && !frozen && (
          <Button size="sm" disabled={disabled} onClick={() => onChange(cell.key, defaultRule)}>Keep this answer for this term</Button>
        )}
        {termRule && defaultRule && !frozen && (
          <Button size="sm" disabled={disabled} onClick={() => onChange(cell.key, null)}>Use my approved default</Button>
        )}
      </fieldset>
    );
  };
  const asked = cells.filter((c) => c.named.length);
  const quiet = cells.filter((c) => !c.named.length);
  return (
    <div className="stack-sm">
      <p className="strong">{EXEMPT_RULE_POLICY_LABEL}</p>
      <p className="small muted">A student with no exemption takes the first course listed. Your answer applies to builds you start for this term. A default for your future builds requires App Owner approval.</p>
      {asked.map((c, i) => row(c, i, "a"))}
      {quiet.length > 0 && (
        <details>
          <summary className="small">
            {quiet.length} more either-or requirement{quiet.length === 1 ? "" : "s"} with no student marked exempt in the current files
          </summary>
          <div className="stack-sm">{quiet.map((c, i) => row(c, i, "q"))}</div>
        </details>
      )}
    </div>
  );
}

function RunBody({ term }: { term: TermWithHead }) {
  const { setRun, refreshTerms, mergeTerm, roomsTick, canEdit } = useApp();
  const router = useRouter();
  // 2026-11-06 (the Builder's live QA, Set B): `masterSeed` is the Master sheet's section cells stored with the dataset
  // (GET …/datasets/{id}), locked on a first build here like Upload's own Build schedule; null when it has none
  // review (2026-11-20): `choices`, Erin's answers on Upload (null when they could not be read), so 2. Policies reads the
  // exemptions the build applies (withUploadAnswers), also one that comes from an answer about the exemptions sheet
  const [data, setData] = useState<{ dataset: Dataset; masterSeed: MasterSeed | null; datasets: DatasetMeta[]; head: VersionData | null; choices: ChoiceState | null } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [keepLocks, setKeepLocks] = useState(true);
  const [settings, setSettings] = useState<Settings>({
    ...SETTINGS_DEFAULTS,
    ...term.settingsDefaults,
  });
  // round 9 (C2): the settings save for the term as they change (1.2 s after the last change; a closed term saves
  // nothing); the next build, here or from Upload's and the Dashboard's Build, starts from them. Only the settings
  // changed since the last save are sent (the server merges by key), so another tab's change to the rest stays
  const savedSettings = useRef<Partial<Settings>>({ ...SETTINGS_DEFAULTS, ...term.settingsDefaults });
  const settingsSave = useAutosave(
    settings,
    async (v, opts) => {
      const patch = changedSettings(v, savedSettings.current);
      if (!Object.keys(patch).length) return;
      const r = await api.patchTerm(term.id, { settingsDefaults: patch }, opts);
      // the baseline is what THIS tab loaded or sent, never the server's merge: a key another tab saved since stays
      // stale here but equal to the baseline, so it is never sent back over the newer value
      savedSettings.current = { ...savedSettings.current, ...patch };
      mergeTerm(r.term);
    },
    { key: term.id, enabled: term.status === "open" },
  );
  // round 9 (review): the unit-target form's settle(), so a build waits for a target typed just before it
  const targetsSaved = useRef<(() => Promise<void>) | null>(null);
  const [label, setLabel] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  // round 10 (L2): the build's Stop, offered while the engine works; once it has answered, the run is being saved
  const stopRef = useRef<AbortController | null>(null);
  // the clashing-letters question before the engine runs (Build / Back), wired like the Dashboard's
  const { ask: askClashingLetters, dialog: clashingLettersDialog } = useClashingLetters();
  // 2026-11-20 (the TBA question): the term's answer, undefined until it answers (the next build asks first). Saved on
  // its own (saveTbaAnswer), never by the settings autosave above (term-autosave.ts SAVED_ON_THEIR_OWN)
  const { ask: askTba, dialog: tbaDialog } = useTbaQuestion();
  const [tbaAnswer, setTbaAnswer] = useState<boolean | undefined>(() => tbaAnswerOf(term));
  // review: a newer answer on the term (a colleague's change, read when the terms refresh) replaces the one shown here
  // (state adjusted while rendering, not in an effect); the server refuses a build sent with an older one
  const termTba = tbaAnswerOf(term);
  const [seenTermTba, setSeenTermTba] = useState(termTba);
  if (termTba !== seenTermTba) {
    setSeenTermTba(termTba);
    setTbaAnswer(termTba);
  }
  const [tbaSaving, setTbaSaving] = useState(false);
  async function saveTbaAnswer(answer: boolean) {
    const r = await api.patchTerm(term.id, { settingsDefaults: { placeTba: answer } });
    savedSettings.current = { ...savedSettings.current, placeTba: answer };
    setTbaAnswer(answer);
    setSettings((st) => ({ ...st, placeTba: answer }));
    mergeTerm(r.term);
  }
  async function changeTbaAnswer(answer: boolean) {
    setTbaSaving(true);
    try {
      await saveTbaAnswer(answer);
    } catch (e) {
      showToast({ tone: "bad", title: "The answer was not saved", text: message(e) });
    } finally {
      setTbaSaving(false);
    }
  }

  // 2026-11-20 (the build plan 4): the term's "Use students' preferred courses when nothing else decides", off until
  // Erin confirms the rule. Saved on its own, like the TBA answer; a newer value on the term replaces the one shown
  const termPrefs = preferencesSettingOf(term);
  const [usePrefs, setUsePrefs] = useState(termPrefs);
  const [seenTermPrefs, setSeenTermPrefs] = useState(termPrefs);
  if (termPrefs !== seenTermPrefs) {
    setSeenTermPrefs(termPrefs);
    setUsePrefs(termPrefs);
  }
  const [prefsSaving, setPrefsSaving] = useState(false);
  async function changeUsePreferences(v: boolean) {
    setPrefsSaving(true);
    try {
      const r = await api.patchTerm(term.id, { settingsDefaults: { usePreferences: v } });
      savedSettings.current = { ...savedSettings.current, usePreferences: v };
      setUsePrefs(v);
      setSettings((st) => ({ ...st, usePreferences: v }));
      mergeTerm(r.term);
    } catch (e) {
      showToast({ tone: "bad", title: "The setting was not saved", text: message(e) });
    } finally {
      setPrefsSaving(false);
    }
  }

  // Personal answers and approved defaults are loaded from the detailed term read, separately from the shared term list.
  // A build asks again when a changed course list has no answer for its exact cell key.
  const { ask: askExemptRule, dialog: exemptRuleDialog } = useExemptRuleQuestion();
  const ruleConfirmation = useConfirm();
  const [approvedRules, setApprovedRules] = useState<TermWithHead["approvedExemptionRules"]>();
  const [exemptRules, setExemptRules] = useState<Record<string, string>>({});
  const [exemptSaving, setExemptSaving] = useState(false);
  const [proposingRule, setProposingRule] = useState(false);
  async function saveExemptRules(answers: Record<string, string>) {
    const r = await api.patchTerm(term.id, { exemptRules: answers });
    setExemptRules(exemptRulesOf(r.term));
  }
  /** Review (2026-11-21): the exempt question as every build on this page asks it (build-schedule.ts exemptRulesNow: the
   *  term and Upload answers read fresh, the exemptions sheet's questions first, a Stop honoured before the dialog).
   *  Policies shows the fresh personal answers, including ones saved by the same account on another device.
   *  `onSaved`: told once an answer given in the dialog is saved to the term. */
  async function askExemptRules(fromDs: Dataset, signal?: AbortSignal, onSaved?: () => void) {
    const save = async (answers: Record<string, string>) => {
      await saveExemptRules(answers);
      onSaved?.();
    };
    return exemptRulesNow({ termId: term.id, dataset: fromDs, programs: enginePrograms, read: api, ask: askExemptRule, save, signal, onTermRead: (saved) => {
      setExemptRules(exemptRulesOf(saved));
      setApprovedRules(saved.approvedExemptionRules);
    } });
  }
  async function proposeRule(cell: ExemptRuleCell, rule: ExemptionRule) {
    if (!await ruleConfirmation.confirm({
      title: "Propose a future exemption rule?",
      body: `${cell.program} · ${cell.courses.join(" → ")}. ${exemptRuleLabel(rule)}. The App Owner can approve this default for your future builds in this workspace.`,
      confirmLabel: "Submit proposal",
    })) return;
    setProposingRule(true);
    try {
      const saved = await api.proposeSchedulingRule(term.id, cell.key, rule, crypto.randomUUID());
      showToast({ tone: "ok", title: saved.state === "pending" ? "Proposal awaiting App Owner review" : "Proposal already on file" });
    } catch (error) {
      showToast({ tone: "bad", title: "Could not submit the proposal", text: message(error) });
    } finally {
      setProposingRule(false);
    }
  }
  async function changeExemptRule(key: string, rule: string | null) {
    setExemptSaving(true);
    try {
      if (rule === null) {
        const saved = await api.patchTerm(term.id, { exemptRules: { [key]: null } });
        setExemptRules(exemptRulesOf(saved.term));
      } else {
        await saveExemptRules({ [key]: rule });
      }
    } catch (e) {
      showToast({ tone: "bad", title: "The answer was not saved", text: message(e) });
    } finally {
      setExemptSaving(false);
    }
  }

  const datasetId = term.latestDatasetId;
  const headRunId = term.headRunId;
  const headVersionId = term.headRun?.headVersionId ?? null;
  useEffect(() => {
    if (!datasetId) return;
    let live = true;
    Promise.all([
      api.getDataset(term.id, datasetId),
      api.listDatasets(term.id),
      headRunId && headVersionId ? api.getVersion(term.id, headRunId, headVersionId) : null,
      api.getChoices(term.id).catch(() => null),
      api.getTerm(term.id),
    ]).then(
      ([d, list, head, choices, current]) => {
        if (!live) return;
        setData({ dataset: d.dataset, masterSeed: masterSeedOf(d), datasets: list.datasets, head, choices });
        setExemptRules(exemptRulesOf(current.term));
        setApprovedRules(current.term.approvedExemptionRules);
      },
      (e) => live && setLoadError(message(e)),
    );
    return () => {
      live = false;
    };
  }, [term.id, datasetId, headRunId, headVersionId]);

  // ---------- derived ----------
  const ds = data?.dataset ?? null;
  // 2026-11-20 (the owner, either-or exemptions): the facts per (program, either-or cell) for 2. Policies, read once
  // per dataset (they loop over every student), with Erin's answers on Upload written in (review: as the build reads them)
  const answeredDs = useMemo(() => (ds ? withUploadAnswers(ds, data?.choices) : null), [ds, data?.choices]);
  const effectiveRules = ds ? exemptionRulesForDataset(ds, exemptRules, approvedRules) : { rules: exemptRules, pins: {} };
  const exemptCells = useMemo(() => {
    const cells = answeredDs ? multiCourseCells(answeredDs) : [];
    const conflicts = answeredDs ? exemptionRulesForDataset(answeredDs, exemptRules, approvedRules).conflicts : new Set();
    return cells.map((c) => {
      if (conflicts.has(c.key)) return { ...c, conflicting: true as const };
      const earlier = earlierExemptAnswer(exemptRules, c, cells);
      return earlier ? { ...c, earlier } : c;
    });
  }, [answeredDs, exemptRules, approvedRules]);
  const approvedForCells = answeredDs ? exemptionRulesForDataset(answeredDs, undefined, approvedRules).rules : {};
  const head = data?.head ?? null;
  const programs = ds ? [...ds.programs].sort((a, b) => a.name.localeCompare(b.name)) : [];
  const byProgram = new Map<string, number>();
  for (const st of ds?.students ?? []) byProgram.set(st.program, (byProgram.get(st.program) ?? 0) + 1);
  const excluded = (p: string) => term.programsInScope.length > 0 && !term.programsInScope.includes(p);
  const readyNames = programs
    .filter((p) => !excluded(p.name) && (byProgram.get(p.name) ?? 0) > 0 && p.coreCourses.length > 0)
    .map((p) => p.name);
  const selected = picked ?? readyNames;
  const enginePrograms = programs.every((p) => selected.includes(p.name)) ? [] : selected; // [] = all
  const students = selected.reduce((sum, p) => sum + (byProgram.get(p) ?? 0), 0);
  const locks = head?.assignments.filter((a) => a[3]).length ?? 0;
  // 2026-11-06: the Master sheet's section cells on file for this dataset, locked on a first build (no head) while Keep
  // locked assignments is on, as Upload's note says; none on a rebuild (it keeps its own locks)
  const masterRows = !head && data?.masterSeed ? data.masterSeed.rows.length : 0;
  const practice = ds ? Object.keys(ds.exemptions).length === 0 : false;
  // 2026-11-08: files on Upload (Convert only) but not saved: say so, and never build from the older dataset;
  // 2026-11-14 (PR #132 review): read reactively, so a check that lands after this page drew counts at once
  const unsaved = useCheckedButUnsaved(term.id, term.latestDatasetId);
  const exemptionPairs = ds ? Object.values(ds.exemptions).reduce((sum, c) => sum + c.length, 0) : 0;
  const recommended =
    SLIDERS.every((x) => settings[x.key] === SETTINGS_DEFAULTS[x.key]) &&
    settings.maxDaySpanMinutes === SETTINGS_DEFAULTS.maxDaySpanMinutes;
  const frozen = term.status !== "open";
  const nextNumber = term.runCounter + 1;
  const running = phase.kind === "run" && phase.saved === undefined && !phase.error;
  const checking = phase.kind === "check" && phase.busy;

  // ---------- PR 4b-1: the room check, on this page's own choices ----------
  // run again when the dataset, the head, Keep locks, the programs, the room decisions or the capacities change (the
  // term's live counter: AppProvider roomsTick) or after an accept that failed (`recheck`); review (2026-11-21): and
  // when an exempt answer, the preferences switch or a core-unit target saved on this page changes (each changes the
  // dataset the check runs on, which the accept's write digests)
  const [recheck, setRecheck] = useState(0);
  const [accepting, setAccepting] = useState(false);
  const programsKey = enginePrograms.join(",");
  const masterSeed = data?.masterSeed ?? null;
  const headVersion = head?.version.id ?? "";
  const unitTargetsKey = JSON.stringify(term.unitTargets ?? {});
  // the check the page shows answers this key; a newer key (or none yet) reads as "checking"
  const checkKey = [datasetId, headVersion, keepLocks, programsKey, roomsTick, recheck, usePrefs, unitTargetsKey, JSON.stringify(effectiveRules)].join("|");
  const [rooms, setRooms] = useState<{ key: string; result: RoomCheckResult | null; error: string | null }>({ key: "", result: null, error: null });
  useEffect(() => {
    if (!ds || !datasetId || frozen) return;
    let live = true;
    const stop = new AbortController();
    checkRooms({
      term: { id: term.id, latestDatasetId: datasetId },
      dataset: ds,
      head,
      keepLocks,
      seed: !head && keepLocks ? masterSeed : null,
      programs: programsKey ? programsKey.split(",") : [],
      signal: stop.signal,
    }).then(
      (result) => live && setRooms({ key: checkKey, result, error: null }),
      (e) => live && !api.stopped(e) && setRooms({ key: checkKey, result: null, error: message(e) }),
    );
    return () => {
      live = false;
      stop.abort();
    };
  }, [term.id, ds, datasetId, head, keepLocks, masterSeed, programsKey, frozen, checkKey]);
  const roomsBusy = rooms.key !== checkKey;
  const recommendations = rooms.result?.recommendations ?? [];
  const lostDecisions = (rooms.result?.decisions ?? []).filter((d) => d.status === "stale" || d.status === "no_fit");
  // EGM review (2026-11-11): a check this server can't sign (no signing key: a preview or a dev server) can't be accepted
  // (the write refuses it); the build then runs without the recommendations and says so, never a loop of refusals
  const unsigned = recommendations.length > 0 && !rooms.result?.verdict?.sig;
  const roomsFailed = !!rooms.error && !roomsBusy;
  const [revoking, setRevoking] = useState<string | null>(null);

  /** Erin's click: the exempt question and the clashing-letters question first (Back accepts nothing), then the
   *  pre-picked recommendations written as room decisions (one transaction), then the build. A check the rooms changed
   *  under (409) is run again and nothing is built: the page shows the new recommendations. */
  async function acceptAndBuild() {
    // merge of #144 into #132: the accept saves room decisions before it builds, so files on Upload not saved stop it
    // first (runScheduler's own check would come after decisions were already saved for the older dataset)
    if (checkedButUnsaved(term.id, term.latestDatasetId)) {
      router.push("/upload");
      return;
    }
    const check = rooms.result;
    const dataset = ds;
    if (!check?.recommendations.length || !dataset) return void runScheduler();
    // the exempt answers the room check on screen ran on (checkKey holds them)
    const shownRules = effectiveRules.rules;
    setAccepting(true);
    await acceptThenBuild(check, {
      // the question the build would ask, on the same rows the room check started from, before anything is saved
      confirm: async () => {
        // review (2026-11-21): the exempt question before anything is accepted (Back saves no decision), so the
        // clashing-letters check below reads the dataset with the answer, as the build does; the build then finds it
        // saved and does not ask again. An answer saved here, or one saved since the page checked the rooms (another
        // tab, a colleague: exemptRulesNow reads the term fresh), changes what the room check ran on (the write
        // digests the term's answers), so the accept checks the rooms again first (acceptThenBuild, `true`)
        const { moved, rules } = await exemptAnswersForAccept(shownRules, (onSaved) => askExemptRules(dataset, undefined, onSaved));
        const inputs = await buildInputs(term.id, dataset, undefined, lockedPairsOf(head, keepLocks));
        assertBuildExemptRules(rules, inputs.dataset);
        const start = lockedStart({ seed: !head && keepLocks ? masterSeed : null, head, keepLocks, dataset: inputs.dataset, programs: enginePrograms });
        await confirmReleased(start, inputs.dataset, askClashingLetters);
        return moved;
      },
      accept: (verdict, accept) => api.acceptRoomDecisions(term.id, verdict, accept),
      // more than one batch (Codex review of #144): the rooms checked again, as the page's own check does, between them
      fresh: () =>
        checkRooms({
          term: { id: term.id, latestDatasetId: datasetId },
          dataset,
          head,
          keepLocks,
          seed: !head && keepLocks ? masterSeed : null,
          programs: enginePrograms,
        }),
      build: async (o) => {
        setAccepting(false);
        await runScheduler(o);
      },
      recheck: () => setRecheck((n) => n + 1),
      toast: showToast,
    }).finally(() => setAccepting(false));
  }

  /** EGM review (2026-11-11): take out a decision that no longer applies (with every decision that depends on it). */
  async function revoke(id: string) {
    setRevoking(id);
    try {
      // 2026-11-19 (review of #144): the count is the revoke's own answer (it was a read before and the difference
      // after, which a colleague's accept or revoke in between could skew); never under 1 in the toast, as before
      const { revoked } = await api.revokeRoomDecisions(term.id, [id]);
      const gone = Math.max(1, revoked ?? 0);
      showToast({ tone: "ok", title: `${plural(gone, "room decision")} revoked`, text: "The rooms are checked again for the next build." });
      setRecheck((n) => n + 1);
    } catch (e) {
      showToast({ tone: "bad", title: "The room decision was not revoked", text: message(e) });
    } finally {
      setRevoking(null);
    }
  }

  // ---------- actions ----------
  /** `confirmed`: the clashing-letters question was answered before the accept (acceptAndBuild), so the first attempt
   *  does not ask it again; `accepted`: the room decisions the accept saved, said if the build then fails. */
  async function runScheduler(opts: { confirmed?: boolean; accepted?: number } = {}) {
    if (!ds || !datasetId) return;
    // 2026-11-14 (PR #132 review): read again at the click; files on Upload not saved go there, never the older dataset
    if (checkedButUnsaved(term.id, term.latestDatasetId)) {
      router.push("/upload");
      return;
    }
    let asked = !!opts.confirmed;
    const pageSettings = settings;
    setPhase({ kind: "run" });
    const stop = new AbortController();
    stopRef.current = stop;
    let result: ScheduleResult | undefined;
    /** One attempt from one dataset and base version: the picks written in, the engine, then the run saved. `seed` is
     *  the Master sheet's letters stored with that dataset (null: none, or the locks are ignored), locked on a first
     *  build (no base) by lockedStart; a rebuild keeps the base's own locks and never re-seeds. */
    const scheduleAndSave = async (fromDs: Dataset, fromDatasetId: string, base: VersionData | null, baseRunId: string | null, seed: MasterSeed | null) => {
      throwIfStopped(stop.signal); // round 10 (L2)
      // 2026-11-20 (the owner, either-or exemptions): the exempt question per (program, cell), before the picks' dataset is
      // built, so the just-saved answer is read by datasetWithChoices (getTerm). Back builds nothing. The hook remembers
      // an answer for a retry; a cell answered on the Policies panel below is not asked again.
      // review (2026-11-20): asked on the dataset with Erin's answers on Upload written in, as the build applies them;
      // review (2026-11-21): from a fresh read of the term, after the exemptions sheet's own questions (askExemptRules)
      const exemptAnswer = await askExemptRules(fromDs, stop.signal);
      if (exemptAnswer === "back") throw new BuildBackedOut();
      throwIfStopped(stop.signal);
      // an either-or cell with no office pick takes the first course by default (no "which default" question); builds
      // from the dataset with the picks (if any) and the exempt rule written in.
      // PR 4b-1: with the term's room decisions, which the engine applies (the ones that still fit) before placing anyone
      const { dataset: runDs, datasetId: runDatasetId, roomDecisions, usePreferences: prefsApplied } = await datasetWithChoices(term.id, fromDs, fromDatasetId, undefined, lockedPairsOf(base, keepLocks));
      assertBuildExemptRules(exemptAnswer, runDs);
      throwIfStopped(stop.signal);
      // two locked rows of one student that meet at once Monday to Thursday are not both kept (the Builder's decision 1,
      // 2026-11-05): the side that is easier to move is unlocked and left to the scheduler, the page is asked first
      // (Section letters that clash: Build / Back), the run's warnings say so, and one it could not place elsewhere is
      // in needs attention with the clash and the real alternates named. 2026-11-06: the same steps as buildAndSaveRun's
      // (lockedStart, confirmReleased, lockedOutcome), so a first build here seeds from the Master letters too.
      const start = lockedStart({ seed, head: base, keepLocks, dataset: runDs, programs: enginePrograms });
      const request = {
        dataset: runDs,
        programs: enginePrograms,
        locks: keepLocks ? ("keep" as const) : ("ignore" as const),
        assignments: start.assignments,
        unplaced: start.unplaced,
        ...(roomDecisions.length ? { roomDecisions: roomDecisions.map(decisionWire) } : {}),
      };
      // Codex review (#144): the rooms checked on exactly this attempt's request before anyone is placed, a retry from
      // a newer upload included (the page's own check ran on the files it loaded): a recommendation nobody has accepted
      // builds nothing and is listed above Build. A server that can't sign the check builds without them, as the
      // page's own unsigned path does (roomsBeforeBuild's unsignedOk).
      await roomsBeforeBuild(
        (body, o) => api.engine("room_check", body, o),
        {
          ...request,
          settings: {},
          stamp: { termId: term.id, datasetId: fromDatasetId, headVersionId: base?.version.id ?? null, decisionsKey: null, roomsKey: null },
        },
        { signal: stop.signal, unsignedOk: true },
      );
      await confirmReleased(start, runDs, asked ? undefined : askClashingLetters);
      asked = false; // a retry from a newer upload asks again: its rows are not the ones answered
      // 2026-11-20: the TBA question, once per term (the hook remembers an answer for a retry)
      const placeTba = await placeTbaFor({
        term: { id: term.id, settingsDefaults: tbaAnswer === undefined ? term.settingsDefaults : { ...term.settingsDefaults, placeTba: tbaAnswer } },
        dataset: runDs,
        programs: enginePrograms,
        ask: askTba,
        save: saveTbaAnswer,
      });
      if (placeTba === "back") throw new BuildBackedOut();
      throwIfStopped(stop.signal);
      // the page's priorities, this term's TBA answer and the preferences setting the dataset's marks were made with
      // (the same read of the term; store.ts createRun checks both against the term at commit)
      const settings: Settings = { ...pageSettings, placeTba, usePreferences: prefsApplied };
      // 2026-11-20 (the owner; room-keep.ts): the rows a room past its seats keeps, the Master seed stored with this
      // dataset (also on a rebuild, where it seeds nothing; none when the locks are ignored) and the base version's
      // room-confirm marker. The server works the same set out from stored data (store.ts createRun)
      const keepPastRoom = { masterSeed: [...(seed?.rows ?? [])], roomConfirmed: roomConfirmedWire(base?.version.roomConfirmedAt) };
      const answer = await api.engine("schedule", { ...request, settings, ...keepPastRoom }, { signal: stop.signal, reportTermId: term.id });
      throwIfStopped(stop.signal); // a Stop that landed as the engine answered still saves nothing
      const locked = lockedOutcome(start, answer, runDs);
      // nobody new in a class the build does not use (a Z section; the TBA answer "no"); the server refuses it too
      const unfillable = rowsBuildMayNotAdd(runDs.sections, answer.assignments, keptStartRows(start.assignments, runDs, enginePrograms), placeTba);
      if (unfillable.length) throw new Error(unfillableMessage(unfillable[0]));
      result = answer;
      setPhase({ kind: "run", result });
      // PR 4b-1: the rooms Erin's decisions moved meetings to are saved with the run's dataset
      const onRooms = await datasetWithRoomMoves(term.id, { dataset: runDs, datasetId: runDatasetId }, fromDatasetId, answer);
      const saved = await api.createRun(term.id, {
        kind: "engine",
        datasetId: onRooms.datasetId,
        settings: result.settings,
        programs: enginePrograms,
        label: label.trim() || undefined,
        baseRunId,
        source: base && baseRunId ? { runId: baseRunId, versionId: base.version.id } : null,
        assignments: result.assignments,
        unplaced: result.unplaced,
        summary: result.summary,
        timingMs: result.timingMs,
        stoppedEarly: result.stoppedEarly ?? null, // round 10 (L1): the stage the engine's time limit stopped it in
        // round 8: each cut before a character, never inside an emoji (store.ts createRun keeps an older tab's cut)
        warnings: [...result.warnings.map((w) => cutWhole(w, WARNING_MAX_CHARS)), ...locked.warnings],
        acknowledgedWarnings: acknowledged(),
        ...(locked.seededFromMaster ? { seededFromMaster: locked.seededFromMaster } : {}), // the counts of a seeded first build, as Upload posts them
        ...roomData(result), // PR 4b-1: the decisions it applied (the server records them) and any room left past its seats
      });
      return { ...saved, runDs: onRooms.dataset, runDatasetId: onRooms.datasetId, result, kept: locked.seeded ? locked.kept : undefined };
    };
    try {
      // round 9 (review): a unit target typed just now (its save still waiting or in flight) is saved first, since the
      // build reads the term's targets from the server; the run, its files and Results then use the same one
      settingsSave.flush();
      await (targetsSaved.current?.() ?? Promise.resolve()).catch((e: unknown) => {
        throw new Error(`The unit targets did not save, so nothing was built: ${message(e)}`);
      });
      let built: Awaited<ReturnType<typeof scheduleAndSave>>;
      try {
        // a first build with Keep locked assignments on locks the Master letters on file; off, they are ignored
        built = await scheduleAndSave(ds, datasetId, head, headRunId, keepLocks ? (data?.masterSeed ?? null) : null);
      } catch (e) {
        if (!staleDataset(e)) throw e;
        // G01: someone saved a newer upload since this page loaded. Refresh the term, say so, and build from it once.
        await refreshTerms();
        const fresh = await api.getTerm(term.id);
        const latest = fresh.term.latestDatasetId;
        if (!latest || latest === datasetId) throw e;
        // round 10 review (L2): the first result is not saved; clear it so Stop shows again for the rebuild's engine
        // call, and a failed rebuild never shows the old dataset's result
        result = undefined;
        setPhase({ kind: "run" });
        // 2026-11-14 (PR #132 fourth review): read again for the newer dataset, as at the click (a colleague saved it
        // while this build ran): the files on Upload in this tab are not it, so they go there and no run is saved
        if (checkedButUnsaved(term.id, latest)) {
          showToast({ tone: "info", title: "Newer upload found", text: `A newer dataset was saved since this page loaded, and the files on Upload in this tab are not it. No run was saved${opts.accepted ? ` (the ${plural(opts.accepted, "room decision")} you accepted ${opts.accepted === 1 ? "was" : "were"} saved)` : ""}: save or remove those files on Upload, then build.` });
          setPhase({ kind: "idle" });
          router.push("/upload");
          return;
        }
        showToast({
          tone: "info",
          title: "Newer upload found",
          text: "A newer dataset was saved since this page loaded. Building from that one instead.",
        });
        const [freshData, freshHead] = await Promise.all([
          api.getDataset(term.id, latest),
          fresh.headRun ? api.getVersion(term.id, fresh.headRun.id, fresh.headRun.headVersionId) : Promise.resolve(null),
        ]);
        // the newer upload's own Master letters (stored with it), not the ones this page loaded
        built = await scheduleAndSave(freshData.dataset, latest, freshHead, fresh.headRun?.id ?? null, keepLocks ? masterSeedOf(freshData) : null);
      }
      const { run, version, runDs, runDatasetId } = built;
      setPhase({ kind: "run", result: built.result, saved: run.number });
      setRun(run.id, version.id);
      reportBuildOutcome({ ok: true, termName: term.name, run, summary: run.summary, ...(built.kept === undefined ? {} : { kept: built.kept }) });
      const { archiveRunInBackground } = await import("@/lib/auto-archive");
      archiveRunInBackground({
        term,
        dataset: runDs,
        runId: run.id,
        versionId: version.id,
        assignments: built.result.assignments,
        unplaced: built.result.unplaced,
        settings: built.result.settings,
        programs: selected,
        datasetId: runDatasetId,
        runMeta: {
          term: term.name,
          number: run.number,
          version: version.number, // round 10 (F5)
          status: run.status,
          practice: run.practice,
          dataMode: term.dataMode,
        },
      });
      await refreshTerms();
      router.push("/results");
    } catch (e) {
      if (api.stopped(e) || e instanceof BuildBackedOut) {
        // round 10 (L2): stopped with its Stop: the toast says no run was saved; Back on the clashing-letters question
        // is the user's own choice (nothing built, nothing saved, nothing to say)
        if (api.stopped(e)) reportBuildStopped();
        // review (2026-11-21): Back after the accept saved room decisions: say they stay (nothing else changed)
        else if (opts.accepted) showToast(backedOutAfterAccept(opts.accepted)!);
        setPhase({ kind: "idle" });
        return;
      }
      if (e instanceof RoomRecommendationsOpen) {
        // Codex review (#144): the rooms changed since the page checked them (a newer upload, a colleague's decision):
        // nothing was built; the page checks again and lists the recommendations above Build. Not a failure
        showToast(roomRecommendationsToast(e, "build", opts.accepted));
        setRecheck((n) => n + 1);
        setPhase({ kind: "idle" });
        return;
      }
      // EGM review (2026-11-11): the accept before this build was saved whatever the build did; the failure says so
      const failed = buildFailureText(message(e), opts.accepted);
      reportBuildOutcome({ ok: false, termName: term.name, error: failed });
      setPhase({
        kind: "run",
        result,
        error: failed,
        status: e instanceof api.ApiError ? e.status : undefined,
      });
    } finally {
      stopRef.current = null;
    }
  }

  async function validateOnly() {
    setPhase({ kind: "check", busy: true, title: "Checking…", items: [] });
    try {
      if (canValidate(term)) {
        const { req } = await buildValidate(term);
        const v = await api.engine("validate", req);
        setPhase({
          kind: "check",
          busy: false,
          title: "Checked the files from this session",
          items: [
            v.errors.length
              ? {
                  status: "bad",
                  title: `${plural(v.errors.length, "error")} in the files`,
                  detail: v.errors[0].message,
                  action: (
                    <ButtonLink href="/upload" size="sm">
                      Fix on Upload
                    </ButtonLink>
                  ),
                }
              : { status: "ok", title: "No errors in the files" },
            {
              status: v.warnings.length ? "warn" : "ok",
              title: plural(v.warnings.length, "warning"),
              detail: v.warnings[0]?.message,
            },
            {
              status: v.practice ? "warn" : "ok",
              title: v.practice
                ? "No exemptions: this would be a practice run"
                : `${n(v.counts.exemptions)} exemptions loaded`,
            },
            {
              status: "ok",
              title: `${n(v.counts.students)} students · ${n(v.counts.sections)} sections · ${n(v.counts.courses)} courses`,
            },
          ],
        });
      } else if (head && term.headRun) {
        const run = term.headRun;
        const dataset = run.datasetId === datasetId && ds ? ds : (await api.getDataset(term.id, run.datasetId)).dataset;
        const r = await api.engine("report", {
          dataset,
          assignments: head.assignments,
          unplaced: head.unplaced,
          settings: run.settings,
          programs: run.programs,
        });
        const sum = r.summary;
        setPhase({
          kind: "check",
          busy: false,
          title: "Checked the current schedule (nothing saved)",
          items: [
            {
              status: sum.hardConflicts ? "bad" : "ok",
              title: plural(sum.hardConflicts, "time conflict"),
              detail: "Independent of the optimizer",
            },
            {
              status: sum.unplaced ? "warn" : "ok",
              title: plural(sum.unplaced, "unplaced request"),
              detail: `${n(sum.assignments)} placed`,
            },
            {
              status: sum.overCapacitySections ? "warn" : "ok",
              title: overMaxCountWords(sum.overCapacitySections), // a section past its max or a room past its seats, once each (Builder's decision 4)
            },
            {
              status: "ok",
              title: `Max section spread ${sum.maxSectionSpread} · ${n(sum.studentsWithLongDays)} students with a long day`,
            },
          ],
        });
      } else {
        setPhase({
          kind: "check",
          busy: false,
          title: "Nothing to check yet",
          items: [{ status: "pending", title: "Upload files or build the schedule first." }],
        });
      }
    } catch (e) {
      setPhase({ kind: "check", busy: false, title: "Check failed", items: [{ status: "bad", title: message(e) }] });
    }
  }

  // ---------- progress ----------
  const r = phase.kind === "run" ? phase.result : undefined;
  const failed = phase.kind === "run" && !!phase.error;
  const engineState = (i: number): RunStep["status"] =>
    r
      ? "done"
      : phase.kind !== "run"
        ? "pending"
        : failed
          ? i === 0
            ? "error"
            : "pending"
          : i === 0
            ? "current"
            : "pending";
  const steps: RunStep[] = [
    {
      label: "Check inputs",
      detail: `${n(students)} students · ${n(ds?.sections.length ?? 0)} sections · ${n(exemptionPairs)} exemptions · locked placements ${keepLocks ? "kept" : "ignored"}`,
      status: engineState(0),
    },
    {
      label: "Place scarcest courses first",
      detail: r
        ? requestsPlacedLine(r.summary.assignments, r.summary.assignments + r.summary.unplaced)
        : "Courses with the fewest sections go first",
      status: engineState(1),
    },
    {
      label: "Repair conflicts",
      detail: r ? `${n(r.summary.unplaced)} requests have no feasible section` : "Second pass for anything left over",
      status: engineState(2),
    },
    {
      label: "Rebalance sections",
      detail: r ? `Max section spread ${r.summary.maxSectionSpread}` : "Evens out section sizes",
      status: engineState(3),
    },
    {
      label: "Independent conflict check",
      detail: r ? `${n(r.summary.hardConflicts)} time conflicts` : "Re-verifies every student's week",
      status: engineState(4),
    },
    { label: "Section and student reports", status: engineState(5) },
    {
      label: "Save to History",
      detail: `${term.name} · ${MODE_WORDS[dataModeOf(term.dataMode)]}`,
      status: phase.kind !== "run" || !r ? "pending" : phase.saved ? "done" : failed ? "error" : "current",
    },
  ];

  return (
    <>
      <PageHeader title="Build the schedule" flowStep={2}>
        The settings behind Build schedule: which programs to include, the policies and priorities, and the build
        itself. Most terms only need the defaults, which the Upload page&apos;s Build schedule button already uses.
      </PageHeader>
      <ArchiveFilingNotice termId={term.id} />

      {frozen && (
        <Notice tone="warn">
          {term.name} is {term.status}; it can&apos;t get new runs.
        </Notice>
      )}
      {unsaved && (
        <Notice
          tone="warn"
          title="Files on Upload not saved yet"
          actions={
            <ButtonLink href="/upload" variant="primary" size="sm">
              Go to Upload
            </ButtonLink>
          }
        >
          The files on Upload in this tab are not this term&apos;s saved data yet
          {datasetId ? ", so Build would use the files saved before" : ""}. On Upload, fix any errors and press Open Build
          settings (or Build schedule) to save them, or remove them; then build here.
        </Notice>
      )}
      {!datasetId && !unsaved && (
        <Notice
          tone="info"
          title="No checked files yet"
          actions={
            <ButtonLink href="/upload" variant="primary" size="sm">
              Go to Upload
            </ButtonLink>
          }
        >
          Upload and check this term&apos;s files first; runs always use the latest checked data.
        </Notice>
      )}
      {loadError && <Notice tone="bad">{loadError}</Notice>}

      <div className={s.cols}>
        <div className="stack">
          <Panel
            title="1. Programs to schedule"
            actions={<span className="small muted">Other programs keep their current assignments</span>}
          >
            {!ds ? (
              <p className={s.empty}>
                {datasetId ? "Loading the term's data…" : "Programs appear once the files are checked."}
              </p>
            ) : (
              <div className={s.tiles} role="group" aria-label="Programs to schedule">
                <label className={cx("tile", s.tile)}>
                  <input
                    type="checkbox"
                    checked={readyNames.length > 0 && readyNames.every((p) => selected.includes(p))}
                    disabled={frozen || !readyNames.length}
                    onChange={(e) => setPicked(e.target.checked ? readyNames : [])}
                  />
                  <span className="grow">
                    <span className="strong">All programs in this file</span>
                    <span className={cx("small muted", s.block)}>
                      Default. Only programs that have students and core courses in the uploaded files.
                    </span>
                  </span>
                </label>
                {programs.map((p) => {
                  const off = excluded(p.name);
                  const count = byProgram.get(p.name) ?? 0;
                  return (
                    <label key={p.name} className={cx("tile", s.tile)}>
                      <input
                        type="checkbox"
                        checked={selected.includes(p.name)}
                        disabled={off || frozen || count === 0 || !p.coreCourses.length}
                        onChange={(e) =>
                          setPicked(e.target.checked ? [...selected, p.name] : selected.filter((x) => x !== p.name))
                        }
                      />
                      <span className="grow">
                        <span className="strong">{p.name}</span>
                        <span className={cx("small muted", s.block)}>
                          {n(count)} students{off ? "" : ` · ${p.coreCourses.length} core courses`}
                        </span>
                      </span>
                      {off && <Chip tone="outline">After pilot</Chip>}
                    </label>
                  );
                })}
                {ds && programSkipNotes(ds).map((line) => (
                  <p key={line} className="small muted">
                    {line}
                  </p>
                ))}
              </div>
            )}
            {ds && <UnitTargets term={term} programs={programs} frozen={frozen} settleRef={targetsSaved} />}
          </Panel>

          <Panel title="2. Policies">
            <div className={s.policy}>
              <input
                id="keep-locks"
                type="checkbox"
                role="switch"
                className="toggle"
                checked={keepLocks}
                onChange={(e) => setKeepLocks(e.target.checked)}
                aria-describedby="keep-locks-desc"
              />
              <label htmlFor="keep-locks" className="strong">
                Keep locked assignments
              </label>
              <p id="keep-locks-desc" className={cx("small muted", s.policyText)}>
                {/* round 9 wave 2: the lock count is under Build › Details */}
                {/* 2026-11-06: a first build says what the Master letters on file will do, as Upload's note under the Master card does */}
                {head
                  ? keepLocks
                    ? "Locked placements in the current schedule are never changed by the engine."
                    : "Locked placements will be cleared for the selected programs: those students can move."
                  : masterRows
                    ? keepLocks
                      ? `No locks yet: this is the term's first build. The ${plural(masterRows, "section cell")} read from the Master sheet's Students tab will be locked on this first build (the office's own placements); a rebuild keeps its own locks.`
                      : `No locks yet: this is the term's first build. The ${plural(masterRows, "section cell")} read from the Master sheet's Students tab are ignored: a fresh build.`
                    : "No locks yet: this is the term's first build."}
              </p>
            </div>
            <div className={s.policy}>
              <input
                id="other-seats"
                type="checkbox"
                role="switch"
                className="toggle"
                checked
                readOnly
                aria-readonly="true"
                onClick={(e) => e.preventDefault()}
                aria-describedby="other-seats-desc"
              />
              <label htmlFor="other-seats" className="strong">
                Count seats already held by other schools
              </label>
              <p id="other-seats-desc" className={cx("small muted", s.policyText)}>
                Always on. Uses “Tot Enrl” from the Student Services Suite file (e.g. ODI shared with all of CMU).
              </p>
            </div>
            {/* 2026-11-20 (the owner, 2026-11-19 late): the TBA question, answered here or before the next build */}
            <fieldset className={s.tbaPolicy} disabled={frozen || tbaSaving || running} aria-describedby="place-tba-desc">
              <legend className="strong">{TBA_POLICY_LABEL}</legend>
              <span className={s.tbaChoices}>
                <label>
                  <input type="radio" name="place-tba" checked={tbaAnswer === true} onChange={() => void changeTbaAnswer(true)} /> Yes
                </label>
                <label>
                  <input type="radio" name="place-tba" checked={tbaAnswer === false} onChange={() => void changeTbaAnswer(false)} /> No
                </label>
              </span>
              <p id="place-tba-desc" className="small muted">
                {/* review (2026-11-20): with the saved exempt answers written on (a student moved off an exempt course needs
                    the course they move to), as placeTbaFor reads the build's dataset */}
                {tbaPolicyWords(tbaAnswer, answeredDs ? tbaClassesInBuild(withExemptRules(answeredDs, effectiveRules.rules), enginePrograms) : [], frozen).join(" ")}
              </p>
            </fieldset>
            {/* 2026-11-20 (the build plan 4): students' preferred courses, off until Erin confirms the rule */}
            <div className={s.policy}>
              <input
                id="use-preferences"
                type="checkbox"
                role="switch"
                className="toggle"
                checked={usePrefs}
                disabled={frozen || prefsSaving || running}
                onChange={(e) => void changeUsePreferences(e.target.checked)}
                aria-describedby="use-preferences-desc"
              />
              <label htmlFor="use-preferences" className="strong">
                {PREFS_POLICY_LABEL}
              </label>
              <p id="use-preferences-desc" className={cx("small muted", s.policyText)}>
                {prefsPolicyWords(usePrefs, prefCount(ds), frozen).join(" ")}
              </p>
            </div>
            {/* 2026-11-20 (the owner, either-or exemptions): one control per (program, either-or cell), naming the cell's
                real courses. A cell with a student marked exempt in the current files comes first; the others fold
                below (their answer is still settable). Not answered: the next build asks; until then a student marked
                exempt there takes none of the courses. */}
            <ExemptRulePolicies cells={exemptCells} saved={exemptRules} approved={approvedForCells} disabled={frozen || exemptSaving || running || proposingRule} frozen={frozen} usePreferences={usePrefs} onChange={(key, rule) => void changeExemptRule(key, rule)} onPropose={(cell, rule) => void proposeRule(cell, rule)} />
            {ruleConfirmation.dialog}
            {/* 2026-11-10: no "Allow seats over the max" switch. The owner's rule decides it: the max is the planning
                target, a full section takes students up to its room's seats at that moment, the build never adds a
                student past the room, and a student with no seat left is listed under Needs attention. 2026-11-20: the
                Master sheet's placements and rows saved with the room confirmed stay where they are, also in a room
                they fill past its seats (OVER ROOM); any other lock there is moved or left for a person. */}
          </Panel>

          <Panel
            title="3. Priorities"
            actions={
              <>
                <Chip tone="outline">Preset: {recommended ? "Recommended" : "Custom"}</Chip>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={recommended}
                  onClick={() => setSettings((st) => ({ ...st, ...SETTINGS_DEFAULTS, placeTba: st.placeTba }))}
                >
                  Reset
                </Button>
              </>
            }
          >
            {SLIDERS.map((x) => {
              const [min, max] = SETTINGS_BOUNDS[x.key];
              const id = `w-${x.key}`;
              return (
                <div key={x.key} className={s.slider}>
                  <div className={s.sliderHead}>
                    <label htmlFor={id} className="strong">
                      {x.label}
                    </label>
                    <output htmlFor={id} className="mono small">
                      {x.key === "weightLongDay" ? `> ${settings.maxDaySpanMinutes / 60} h · ` : ""}weight{" "}
                      {settings[x.key]}
                    </output>
                  </div>
                  <input
                    id={id}
                    type="range"
                    min={min}
                    max={max}
                    step={1}
                    value={settings[x.key]}
                    disabled={frozen}
                    aria-describedby={`${id}-hint`}
                    onChange={(e) => setSettings((st) => ({ ...st, [x.key]: Number(e.target.value) }))}
                  />
                  <p id={`${id}-hint`} className="small muted">
                    {x.hint(settings)}
                  </p>
                </div>
              );
            })}
            {/* round 9 (C2): saved as they change; Reset saves the recommended values the same way */}
            <p className="small muted">
              {frozen ? "This term is closed: the settings are not saved." : "Saved for this term as you change them. The next build starts from these settings."}
            </p>
            <SaveStatus status={settingsSave.status} onRetry={settingsSave.retry} />
          </Panel>
        </div>

        <div className="stack">
          <Panel title="Build">
            <dl className={cx("kv", s.kv)}>
              <dt>Term</dt>
              <dd className="strong">{term.name}</dd>
              <dt>Programs</dt>
              <dd>
                {datasetId && !ds && !loadError
                  ? "Loading…"
                  : `${selected.length ? selected.join(", ") : "None selected"} (${n(students)} students)`}
              </dd>
              <dt>
                <label htmlFor="run-label">Label</label>
              </dt>
              <dd>
                <input
                  id="run-label"
                  className="input"
                  value={label}
                  maxLength={80}
                  placeholder="e.g. after the room fixes"
                  onChange={(e) => setLabel(e.target.value)}
                />
              </dd>
              <dt>Exemptions</dt>
              <dd>
                {!ds ? (
                  "—"
                ) : practice ? (
                  <span className={cx("tone-warn", s.icon)}>
                    <TriangleAlert size={14} aria-hidden /> None loaded: a Practice run that can&apos;t be finalized
                  </span>
                ) : (
                  <span className={s.icon}>
                    <CircleCheck size={14} aria-hidden className="tone-ok" /> June results loaded ({n(exemptionPairs)})
                  </span>
                )}
              </dd>
              <dt>Builds on</dt>
              {/* round 9 (review): what happens to the locks follows the Keep locked assignments switch */}
              <dd>
                {head && term.headRun
                  ? keepLocks
                    ? "The current schedule, with its locked placements kept, except a lock in a room past its seats that is not the Master sheet's and was not saved with the room confirmed"
                    : "The current schedule, with locks cleared for the selected programs"
                  : masterRows && keepLocks
                    ? "Nothing yet: first build, with the Master sheet's section letters locked"
                    : "Nothing yet: first build"}
              </dd>
            </dl>
            <RunDetails>
              <dl className="kv">
                <dt>Next</dt>
                <dd>Run #{nextNumber}</dd>
                <dt>Builds on</dt>
                <dd>{head && term.headRun ? `Run #${term.headRun.number} · v${head.version.number}` : "—"}</dd>
                <dt>Locks</dt>
                <dd>{head ? `${plural(locks, "lock")} ${keepLocks ? "kept" : "ignored"}` : masterRows ? `${plural(masterRows, "Master sheet letter")} ${keepLocks ? "locked" : "ignored"}` : "—"}</dd>
                <dt>Inputs</dt>
                <dd>{data && datasetId ? inputsLine(data.datasets, datasetId) : "—"}</dd>
              </dl>
            </RunDetails>
            <RoomCheckNotes
              rooms={rooms}
              busy={roomsBusy}
              recommendations={recommendations}
              lost={lostDecisions}
              frozen={frozen}
              unsigned={unsigned}
              onRetry={() => setRecheck((n) => n + 1)}
              onRevoke={canEdit ? (id) => void revoke(id) : undefined}
              revoking={revoking}
            />
            <div className={s.buttons}>
              <Button
                variant="primary"
                icon={Play}
                className="grow"
                onClick={() => void (recommendations.length ? acceptAndBuild() : runScheduler())}
                disabled={!ds || unsaved || !selected.length || frozen || running || checking || accepting || (roomsBusy && !!ds && !frozen) || (roomsFailed && !frozen)}
              >
                {running ? "Building…" : accepting ? "Accepting…" : recommendations.length && !unsigned ? "Accept recommendations and build" : "Build schedule"}
              </Button>
              <Button onClick={() => void validateOnly()} disabled={running || checking}>
                Validate only
              </Button>
            </div>
          </Panel>

          {phase.kind === "check" ? (
            <Panel title={phase.title} actions={<Chip tone="outline">Nothing saved</Chip>}>
              <div aria-live="polite">
                {phase.busy ? (
                  <p className="small muted" role="status">
                    Checking…
                  </p>
                ) : (
                  <Checklist items={phase.items} />
                )}
              </div>
            </Panel>
          ) : (
            <Panel
              accent={phase.kind === "run"}
              title={
                phase.kind !== "run"
                  ? "Progress"
                  : phase.saved
                    ? "Schedule saved"
                    : failed
                      ? "Build stopped"
                      : "Building"
              }
            >
              <div className="stack-sm" aria-live="polite">
                {/* round 9: a plain line while it builds, no timer and no time limit shown */}
                {running && (
                  <div className="cluster">
                    <p className={cx("small", s.icon)} role="status">
                      <LoaderCircle size={14} className="spin" aria-hidden /> Building the schedule…
                    </p>
                    {/* round 10 (L2): Stop while the engine works, never once it has answered (the run is being saved) */}
                    {!r && (
                      <Button size="sm" icon={CircleStop} onClick={() => stopRef.current?.abort()}>
                        Stop
                      </Button>
                    )}
                  </div>
                )}
                <RunSteps steps={steps} />
                {phase.kind === "run" && phase.error && (
                  <Notice
                    tone="bad"
                    actions={
                      phase.status === 409 && (
                        <Button size="sm" onClick={() => void refreshTerms()}>
                          Reload
                        </Button>
                      )
                    }
                  >
                    {phase.error}
                  </Notice>
                )}
                {phase.kind === "run" &&
                  r?.warnings.map((w, i) => (
                    <Notice key={i} tone="warn">
                      {w}
                    </Notice>
                  ))}
              </div>
            </Panel>
          )}
        </div>
      </div>
      {clashingLettersDialog}
      {tbaDialog}
      {exemptRuleDialog}
    </>
  );
}

/** PR 4b-1: what the room check found, above the Build button: the recommendations the button accepts (each in plain
 *  words), the decisions that no longer apply (each with Revoke for an editor), the rooms no room fits (2026-11-20: the
 *  build leaves the Master sheet's placements and confirmed saves in them, moves the other locks out, and they show as
 *  OVER ROOM) and the units it can't size. A check that failed keeps Build
 *  off and offers Retry (EGM review: a build never runs without knowing whether a room move is recommended). Quiet when
 *  there is nothing to say. */
function RoomCheckNotes({
  rooms,
  busy,
  recommendations,
  lost,
  frozen,
  unsigned,
  onRetry,
  onRevoke,
  revoking,
}: {
  rooms: { result: RoomCheckResult | null; error: string | null };
  busy: boolean;
  recommendations: RoomCheckResult["recommendations"];
  lost: RoomCheckResult["decisions"];
  frozen: boolean;
  unsigned: boolean;
  onRetry: () => void;
  onRevoke?: (id: string) => void;
  revoking: string | null;
}) {
  if (frozen) return null;
  if (busy) return <p className="small muted" role="status">Checking the rooms…</p>;
  if (rooms.error)
    return (
      <Notice tone="warn" title="The rooms couldn't be checked">
        <p className="small">
          {rooms.error} Build stays off until they are: a build never runs without knowing whether a room move is
          recommended.
        </p>
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
      </Notice>
    );
  const r = rooms.result;
  if (!r) return null;
  return (
    <div className="stack-sm" aria-live="polite">
      {recommendations.length > 0 && (
        <Notice tone="info" title={`${plural(recommendations.length, "room recommendation")} to accept`}>
          <p className="small">
            A room is past its seats at the time below. Accepting moves only the meeting&apos;s room (nobody moves and
            the time stays), then builds. Nothing changes until you accept.
          </p>
          <ul className="small">
            {recommendations.map((x) => (
              <li key={x.id}>{x.why}</li>
            ))}
          </ul>
          {unsigned && <p className="small">{UNSIGNED_CHECK_WORDS}</p>}
        </Notice>
      )}
      {lost.length > 0 && (
        <Notice tone="warn" title={`${plural(lost.length, "room decision")} no longer ${lost.length === 1 ? "applies" : "apply"}`}>
          <ul className="small">
            {lost.map((d) => (
              <li key={d.id}>
                {d.section}: {d.why}
                {onRevoke && (
                  <>
                    {" "}
                    <Button size="sm" variant="ghost" disabled={revoking !== null} aria-label={`Revoke the room decision for ${d.section}`} onClick={() => onRevoke(d.id)}>
                      {revoking === d.id ? "Revoking…" : "Revoke"}
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
          <p className="small">
            The build leaves such a decision out. Revoke it (with any decision that depends on it), and the room check
            recommends again.
          </p>
        </Notice>
      )}
      {r.unfitRooms.length > 0 && (
        <Notice tone="warn" title="No room fits">
          <ul className="small">
            {r.unfitRooms.map((f) => (
              <li key={`${f.room} ${f.days} ${f.start} ${f.mini}`}>{f.why}</li>
            ))}
          </ul>
          <p className="small">
            The build keeps the Master sheet&apos;s placements and rows saved with this room confirmed where they
            are. It moves any other locked placement to another section with space, or lists it in Needs attention,
            and it adds nobody to the room. The room shows as OVER ROOM with how far over it is, and Mark final will ask about it. To bring it back to
            its seats, move a class to a larger room on the Rooms page or move students to another section in Students.
          </p>
        </Notice>
      )}
      {r.problems.map((x) => (
        <Notice key={`${x.room} ${x.days} ${x.start}`} tone="warn">
          {x.why}
        </Notice>
      ))}
    </div>
  );
}

/** Round 9 (C3): one core-unit target per program for this term (Term.unitTargets), saved as typed. An empty box uses
 *  the programs file's target (its placeholder says which); a value here wins over the file's for this term. */
function UnitTargets({
  term,
  programs,
  frozen,
  settleRef,
}: {
  term: TermWithHead;
  programs: Dataset["programs"];
  frozen: boolean;
  settleRef: RefObject<(() => Promise<void>) | null>;
}) {
  const { mergeTerm } = useApp();
  const names = programs.map((p) => p.name);
  const [texts, setTexts] = useState<Record<string, string>>(() => unitTargetTexts(names, term.unitTargets));
  // what the server holds: each save sends only the programs that differ from it
  const saved = useRef<Record<string, number>>(term.unitTargets ?? {});
  const value = unitTargetsValue(texts);
  const status = useAutosave(
    value,
    async (v, opts) => {
      const patch = changedPrograms(v, saved.current);
      if (!Object.keys(patch).length) return;
      const r = await api.patchTerm(term.id, { unitTargets: patch }, opts);
      saved.current = r.term.unitTargets ?? {};
      mergeTerm(r.term);
    },
    { key: term.id, enabled: !frozen },
  );
  const settle = status.settle;
  useEffect(() => {
    settleRef.current = settle;
    return () => {
      settleRef.current = null;
    };
  }, [settleRef, settle]);
  return (
    <div className={s.targets}>
      <p className="strong small">Core-unit targets for this term</p>
      <p className="small muted">
        A student is below target when their units, plus the units their exemptions free, come to less than this. Leave a
        box empty to use the programs file&apos;s number.
      </p>
      {/* round 10 (K3): copied with the new term, until someone changes one */}
      {term.copiedFrom?.fields?.includes("unitTargets") && (
        <p className="small muted">Copied from {term.copiedFrom.name} when this term was started.</p>
      )}
      <div className={s.targetRows}>
        {programs.map((p) => {
          const id = `unit-target-${p.name}`;
          const text = texts[p.name] ?? "";
          const invalid = parseUnitTarget(text) === undefined;
          return (
            <div key={p.name} className={s.targetRow}>
              <label htmlFor={id} className="small">
                {p.name}
              </label>
              <input
                id={id}
                className="input"
                inputMode="numeric"
                value={text}
                disabled={frozen}
                placeholder={fileTargetHint(p.coreUnitTarget)}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? `${id}-error` : undefined}
                onChange={(e) => setTexts((cur) => ({ ...cur, [p.name]: e.target.value }))}
              />
              {invalid && (
                <span id={`${id}-error`} className="small tone-bad">
                  A whole number from 1 to 400, or empty
                </span>
              )}
            </div>
          );
        })}
      </div>
      <SaveStatus status={status.status} onRetry={status.retry} />
    </div>
  );
}

function acknowledged(): string[] {
  try {
    const v: unknown = JSON.parse(getSessionValue("ackWarnings") ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 100) : [];
  } catch {
    return [];
  }
}
