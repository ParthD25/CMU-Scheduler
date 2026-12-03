// Before any build: every "course A or course B" choice must have Erin's pick, and the picks are written into the
// dataset the run is built from. Nothing is ever picked for her. Round 9: the room capacities edited in the app
// (rooms.ts withRoomCaps: each section's limit is the smaller of its typed max and its room) and the unit targets set
// for the term (units.ts withUnitTargets) are applied first, at every build. Round 10 (K4): the term's section maxes
// (Rooms › Sections, rooms.ts withSectionMax) before the room capacities, so a limit is the smaller of the two.
// Round 11: the term's section rooms (rooms.ts withSectionRoom) before both, so a moved section's limit is worked out
// from its new room's seats.
// PR 4b-1: the pure transforms are split out (datasetForBuild), so the room check (build-schedule.ts checkRooms) runs
// on exactly the dataset the build uses, without saving it and without waiting on the picks (they never move a room).
// Erin's room decisions are NOT applied here: every build gives them to the engine (ScheduleRequest.roomDecisions),
// which applies the ones that still fit, after these transforms (scheduler/room_moves.py apply_decisions, the engine's
// _moved rule: the meeting's room, the section's room when none of its meetings is left in the old one, a limit worked
// out from the room worked out again), and sends back the sections they moved; the run is saved on a dataset with those
// rooms (datasetWithRoomMoves).
import { applyChoices, pendingItems, type ChoiceState } from "./choices";
import { applySheetAnswers, pendingSheet, sheetPendingHeadline } from "./sheet-questions";
import { applyPreferences, preferencesSettingOf } from "./preferences";
import { exemptionRulesForDataset, withExemptRules } from "./exempt-rule";
import { decisionList } from "./room-decisions";
import { withRoomCaps, withRoomsOnFile, withSectionMax, withSectionRoom, withSheetSeats } from "./rooms";
import type { CreateDatasetBody, CreateRunBody, Dataset, RoomCapsAnswer, RoomDecision, ScheduleResult, Section, Term } from "./types";
import { withUnitTargets } from "./units";

/** 2026-11-20: a question about the exemptions sheet has no answer yet (sheet-questions.ts). */
export class SheetQuestionsPendingError extends Error {
  readonly count: number;
  constructor(count: number) {
    super(`${sheetPendingHeadline(count)}. Answer ${count === 1 ? "it" : "them"} on the Upload page first.`);
    this.count = count;
  }
}

/** A derived dataset names the checked dataset it was built from (round 8, G01): the server lets a run point at it
 *  even when a newer dataset was saved meanwhile, as long as its base is the latest. */
export type DerivedDatasetBody = CreateDatasetBody & { baseDatasetId?: string };

export interface ChoiceDeps {
  getChoices: (termId: string) => Promise<ChoiceState>;
  createDataset: (termId: string, body: DerivedDatasetBody) => Promise<{ datasetId: string }>;
  /** Round 9: the workspace's edited room capacities, read fresh for each build; round 10 (K4): with the term's
   *  section maxes (`sectionMax`); round 11: and its section rooms (`sectionRoom`; both missing from an older server). */
  getRoomCaps: (termId: string) => Promise<RoomCapsAnswer>;
  /** Round 9: the term as saved now (its unit targets may have been changed since the page loaded). 2026-11-20 (the
   *  owner, either-or exemptions): and its saved exempt answers per program and cell (Term.exemptRules), read fresh for each
   *  build so a just-answered build applies them (exempt-rule.ts). */
  getTerm: (termId: string) => Promise<{ term: Pick<Term, "unitTargets"> & Partial<Pick<Term, "settingsDefaults" | "exemptRules" | "approvedExemptionRules">> }>;
}

/** The dataset a build uses, from the uploaded one (pure; PR 4b-1): the term's section rooms first (so the max and the
 *  capacities see each moved section's new room and its seats), its section maxes, the term's seats for a room the
 *  files name without any (2026-11-19: `termSheet`, rooms.ts withSheetSeats), the edited room capacities, the
 *  rooms only the room sheet names as the Rooms page has them now (where a recommendation may send a meeting), the
 *  term's unit targets and the picks. The SAME object as uploaded when nothing applies. 2026-11-20 (the build plan 4):
 *  `prefs`, the term's preferences setting and the (student, course) pairs the build keeps locked (preferences.ts
 *  lockedPairsOf): with it on, a student's course preference is written before the picks (applyPreferences). Off or
 *  missing: nothing changes. */
export function datasetForBuild(
  uploaded: Dataset,
  rooms: Pick<RoomCapsAnswer, "roomCaps" | "sectionMax" | "sectionRoom" | "roomSheet" | "termSheet">,
  unitTargets: Term["unitTargets"],
  choices: ChoiceState,
  prefs: { use: boolean; locked: ReadonlySet<string> } = NO_PREFS,
  exemptRules: Term["exemptRules"] = undefined,
  approved: Term["approvedExemptionRules"] = undefined,
): Dataset {
  const { roomCaps, sectionMax, sectionRoom, roomSheet, termSheet } = rooms;
  // round 11: the same object as uploaded when no section moved
  const dataset = withSectionRoom(uploaded, sectionRoom);
  // 2026-11-19 (review of #153, LOW 5): a room the files name without seats takes the term's number (GET …/rooms
  // termSheet, the one a save reads) before the capacities, so the dataset the run is stored on carries the seats the
  // engine planned to. Never over a number the files give; a saved capacity still replaces it (withRoomCaps).
  // The capacities go to withSheetSeats too: on a dataset from before round 9 it sets a no-max section's limit to the
  // filled seats, as the engine does, but leaves a room with a saved capacity to withRoomCaps.
  // 2026-11-09 (review finding): the rooms only the room sheet names, as the Rooms page has them now (a room taken off
  // the rooms on file, an edited seat count, a room added there)
  const seated = withRoomsOnFile(withRoomCaps(withSheetSeats(withSectionMax(dataset, sectionMax), termSheet, roomCaps), roomCaps), roomSheet, roomCaps);
  // 2026-11-20 (the owner, either-or exemptions): the term's saved exempt answers (per program and cell) written on the dataset
  // (Dataset.exemptRules) before the preferences and the picks, so groupState sees "remaining" (a first-only exemption)
  // when a preference is written and when the engine spreads the student; the SAME object when there are none.
  const { rules, pins } = exemptionRulesForDataset(uploaded, exemptRules, approved);
  const withRules = withExemptRules(withUnitTargets(seated, unitTargets), rules);
  const ruled = Object.keys(pins).length ? { ...withRules, exemptionApprovalIds: pins } : withRules;
  // 2026-11-20 (the build plan 3.1): Erin's answers about the exemptions sheet become Master marks BEFORE the picks, so a
  // pick never reaches an answered student (settledOnFile): exemption, then placement, then her answers, then a
  // student's preference (only with the term's setting on; the build plan 4), then a pick
  const answered = applySheetAnswers(ruled, choices.sheet);
  return applyChoices(applyPreferences(answered, prefs), choices.items, choices.decisions);
}

/** 2026-11-20 (review): the uploaded dataset with Erin's answers on Upload written in, in the build's order: her answers
 *  about the exemptions sheet (an "exempt" answer is an exemption), then her picks. The exempt question per (program,
 *  cell), the Build page's 2. Policies and Upload's Exemptions read panel read this, so an exemption that comes from an
 *  answer on Upload is asked about and shown like one in the files. The rooms, unit targets and preferences are left
 *  out: they never change who is exempt, and a preference only applies once the cell is answered. The SAME object when
 *  there is nothing to apply (or no choices were read). */
export function withUploadAnswers(ds: Dataset, choices: Pick<ChoiceState, "items" | "decisions" | "sheet"> | null | undefined): Dataset {
  if (!choices) return ds;
  return applyChoices(applySheetAnswers(ds, choices.sheet), choices.items, choices.decisions);
}

/** The preferences setting off: datasetForBuild as before 2026-11-20. */
const NO_PREFS: { use: boolean; locked: ReadonlySet<string> } = { use: false, locked: new Set() };

/** What a build reads before it runs (PR 4b-1): the dataset it uses (datasetForBuild), the picks still waiting, the
 *  term's room decisions in the order the engine applies them, and the Rooms page's answer (with the keys a room check
 *  is stamped with). Nothing is saved. `locked` (2026-11-20): the (student, course) pairs the build keeps locked
 *  (preferences.ts lockedPairsOf), so a preference never adds a second course to a requirement a lock holds. */
export async function buildInputs(termId: string, uploaded: Dataset, deps?: Omit<ChoiceDeps, "createDataset">, locked: ReadonlySet<string> = new Set()) {
  const d = deps ?? (await import("./api"));
  const [state, rooms, { term }] = await Promise.all([d.getChoices(termId), d.getRoomCaps(termId), d.getTerm(termId)]);
  const usePreferences = preferencesSettingOf(term);
  return {
    dataset: datasetForBuild(uploaded, rooms, term.unitTargets, state, { use: usePreferences, locked }, term.exemptRules, term.approvedExemptionRules),
    // the setting this read applied: the run records this one, so its marks and its setting come from one read
    usePreferences,
    // 2026-11-20 (the owner): an either-or cell with no office pick now takes the FIRST course by default, so an
    // undecided choice no longer blocks a build; the count stays only to show the overridable cells on Upload
    waiting: pendingItems(state.items, state.decisions).length,
    sheetWaiting: pendingSheet(state.sheet?.questions ?? [], state.sheet?.answers ?? []).length,
    roomDecisions: decisionList(rooms.roomDecisions),
    rooms,
  };
}

/**
 * Throws SheetQuestionsPendingError while a question about the exemptions sheet waits. 2026-11-20 (the owner): an
 * either-or cell with no office pick no longer blocks: it takes the first course by default (no "which default"
 * question), so an undecided choice is not an error here. Returns the dataset with the term's section
 * rooms, its section maxes, the edited room capacities, the term's unit targets and the picks applied
 * (datasetForBuild): the same dataset when there is nothing to apply, else a new content-addressed dataset saved for
 * the term as a *derived* dataset: the run points at it, but the term's latest dataset stays the checked files, so the
 * next build applies the picks of that day to the files again. (A derived dataset that became "latest" carried the
 * earlier picks as placements, and a changed pick, e.g. to "Either: fill by seats", then changed nothing.) PR 4b-1: with
 * the term's room decisions, for the engine (`roomDecisions`; empty when none). 2026-11-20: `usePreferences`, the
 * preferences setting this same read applied; the run's settings take it, so store.ts createRun checks the marks too.
 */
export async function datasetWithChoices(
  termId: string,
  uploaded: Dataset,
  datasetId: string,
  deps?: ChoiceDeps,
  locked: ReadonlySet<string> = new Set(),
): Promise<{ dataset: Dataset; datasetId: string; roomDecisions: RoomDecision[]; usePreferences: boolean }> {
  const d = deps ?? (await import("./api"));
  const { dataset: applied, sheetWaiting, roomDecisions, usePreferences } = await buildInputs(termId, uploaded, d, locked);
  if (sheetWaiting) throw new SheetQuestionsPendingError(sheetWaiting);
  if (applied === uploaded) return { dataset: uploaded, datasetId, roomDecisions, usePreferences };
  const body: DerivedDatasetBody = {
    dataset: applied,
    importReport: { errors: [], warnings: [] },
    inputs: {},
    derived: true,
    baseDatasetId: datasetId,
  };
  const saved = await d.createDataset(termId, body);
  return { dataset: applied, datasetId: saved.datasetId, roomDecisions, usePreferences };
}

/** PR 4b-1: the dataset with the rooms Erin's decisions gave the sections the engine sends back (`moved`, the
 *  engine's _moved rule applied: scheduler/room_moves.py): each meeting takes the engine's room and seats where they
 *  differ, and each moved section the engine's own room, room seats and limit (they change only when none of its
 *  meetings is left in its old room). Every other field is the dataset's own; times never change. The SAME object when
 *  nothing moved. */
export function withEngineRooms(ds: Dataset, moved: readonly Section[] | null | undefined): Dataset {
  if (!moved?.length) return ds;
  const keyOf = (s: Pick<Section, "course" | "section">) => `${s.course} ${s.section}`;
  const engine = new Map(moved.map((s) => [keyOf(s), s]));
  let changed = false;
  const sections = ds.sections.map((s) => {
    const e = engine.get(keyOf(s));
    if (!e) return s;
    changed = true;
    const meetings = s.meetings.map((m, i) => {
      const x = e.meetings[i];
      return x && x.room && x.room !== m.room ? { ...m, room: x.room, ...(x.roomCapacity ? { roomCapacity: x.roomCapacity } : {}) } : { ...m };
    });
    const out: Section = { ...s, meetings, capacity: e.capacity };
    if (e.room) out.room = e.room;
    if (e.roomCapacity && e.roomCapacity > 0) out.roomCapacity = e.roomCapacity;
    return out;
  });
  return changed ? { ...ds, sections } : ds;
}

/** The run body's room data (PR 4b-1): the rooms the engine left past their seats (`roomFlags`), the ids of the
 *  decisions it applied (`roomDecisions`, which the server records on the run from the term's own copy) and (EGM review)
 *  every student its fire limit took out of a full room (`fireLimit`, checked against the run's rows by the server);
 *  nothing when there are none, so an older run reads the same. 2026-11-20 (the owner): the fire limit moves only the
 *  locked rows that are not the Master sheet's own and were not saved with the room confirmed (room-keep.ts), so a
 *  first build's `fireLimit` is empty and a rebuild's lists those rows. */
export function roomData(
  result: Pick<ScheduleResult, "roomFlags" | "roomDecisions" | "fireLimit">,
): Pick<CreateRunBody, "roomFlags" | "roomDecisions" | "fireLimit"> {
  const applied = (result.roomDecisions ?? []).filter((d) => d.status === "applies").map((d) => d.id);
  return {
    ...(result.roomFlags?.length ? { roomFlags: result.roomFlags } : {}),
    ...(applied.length ? { roomDecisions: applied } : {}),
    ...(result.fireLimit?.length ? { fireLimit: result.fireLimit } : {}),
  };
}

/** The dataset a run is saved on once the engine applied Erin's room decisions: the built dataset with the rooms they
 *  gave written in, saved as a derived dataset of the term's latest upload (`uploadedDatasetId`, which createRun checks
 *  is still the latest), so the stored run, the dashboard figure, the save gate and the exports all read the rooms the
 *  engine placed into. The uploaded dataset is never changed; a build no decision moved keeps the dataset it was
 *  built on. */
export async function datasetWithRoomMoves(
  termId: string,
  built: { dataset: Dataset; datasetId: string },
  uploadedDatasetId: string,
  result: Pick<ScheduleResult, "movedSections">,
  deps?: Pick<ChoiceDeps, "createDataset">,
): Promise<{ dataset: Dataset; datasetId: string }> {
  const dataset = withEngineRooms(built.dataset, result.movedSections);
  if (dataset === built.dataset) return built;
  const d = deps ?? (await import("./api"));
  const body: DerivedDatasetBody = { dataset, importReport: { errors: [], warnings: [] }, inputs: {}, derived: true, baseDatasetId: uploadedDatasetId };
  const saved = await d.createDataset(termId, body);
  return { dataset, datasetId: saved.datasetId };
}
