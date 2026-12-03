// TypeScript mirror of docs/API_CONTRACT.md. Everything is camelCase; engine payloads are converted to and from
// snake_case by api.ts. Values are never converted, so FileKind and scheduler field names stay snake_case.

import type { ChoiceItem } from "./choices";
import type { ProgramRecipients } from "./program-message";
import type { ProblemId } from "./problem-id";
import type { HeldLockOrigin } from "./lock-origin";
import type { AskProvider } from "./ask-providers";
import type { ServerKeyEnv, ServerKeyShape } from "./secrets";

// ---------- basics ----------
/** superadmin > admin > editor > viewer > advisor. The App owner (round 6) is one server-only document, system/owner,
 *  and acts as a super admin with the owner-only powers; every other super admin is an Access row. A viewer (round 5)
 *  is read-only staff. An advisor (brief 4) is scoped to the programs and terms Erin picked, until an end date, and
 *  never a staff role. */
export type Role = "superadmin" | "admin" | "editor" | "viewer" | "advisor";
/** Staff: the three roles that run the workflow, and the read-only viewer. Round 10: Add takes any of them (AccessBody;
 *  a super admin only after a confirm), so the narrower add-only role type is retired. */
export type StaffRole = "superadmin" | "admin" | "editor" | "viewer";
/** real: the incoming class. test: a rehearsal with copies of school files (any ID shape; every page and file says
 *  TEST DATA). synthetic: the app's own generated demo data (demo IDs only). anonymized: pseudonymized IDs (legacy). */
export type DataMode = "synthetic" | "anonymized" | "real" | "test";
export type Season = "Fall" | "Spring" | "Summer";
export type TermStatus = "open" | "final" | "archived" | "deleted";
export type RunKind = "engine" | "reimport" | "restore" | "baseline" | "withdrawals";
export type RunStatus = "draft" | "final" | "test";
export type VersionKind = "engine" | "move" | "drop" | "add" | "swap" | "override" | "lock" | "unlock" | "reimport" | "restore" | "undo" | "batch" | "withdrawals";
export type FileKind = "sections" | "students" | "programs" | "program_settings" | "exemptions";
export type Mini = "1" | "2" | "F";

/** The stamp the engine prints on files (Cover sheet); real data carries none. */
export const DATA_MODE_STAMP: Record<DataMode, string> = {
  synthetic: "SYNTHETIC DEMO DATA",
  anonymized: "",
  real: "",
  test: "TEST DATA",
};
/** The mark the pages show: nothing for real student data (the normal case), a red mark for anything that isn't. */
export const DATA_MODE_SCREEN: Record<DataMode, string | null> = {
  synthetic: "DEMO DATA",
  anonymized: null,
  real: null,
  test: "TEST DATA",
};
/** File-name prefix for downloads from a term that isn't the real class ("TEST_program_files_run3.zip"). */
export const DATA_MODE_FILE_PREFIX: Record<DataMode, string> = { synthetic: "DEMO_", anonymized: "", real: "", test: "TEST_" };
/** Every data mode this build knows. */
export const DATA_MODES: readonly DataMode[] = ["synthetic", "anonymized", "real", "test"];
/** A term's data mode as one this build knows (round 9, QA D4). A missing mode, or one this build doesn't know (a term
 *  written by an older or newer build sharing the database), reads as "real": no mark on the page, no stamp in the
 *  files, no file-name prefix, and never a throw. Use it before every DATA_MODE_* lookup. */
export function dataModeOf(v: unknown): DataMode {
  return (DATA_MODES as readonly unknown[]).includes(v) ? (v as DataMode) : "real";
}
/** The choices offered when a term is created (anonymized is legacy and not offered). */
export const DATA_MODE_CHOICES: { value: DataMode; label: string; detail: string }[] = [
  { value: "real", label: "Real student data", detail: "The incoming class. Pages show no mark." },
  { value: "test", label: "Test term", detail: "A rehearsal with copies of school files. Every page and file is marked TEST DATA." },
  { value: "synthetic", label: "Demo data made by the app", detail: "Demo IDs only (x + 8 hex, or test001); a school file is refused." },
];
/** Andrew IDs in an anonymized term must match this (privacy.pseudonym format). */
export const ANON_ID_RE = /^s[0-9a-f]{7}$/;
/** Andrew IDs in a synthetic term's datasets must match this (scheduler/synth.py; no real Andrew ID has 9 characters). */
export const SYNTH_ID_RE = /^(x[0-9a-f]{8}|test\d{3,6})$/;

// ---------- dataset JSON v1 ----------
export interface Meeting {
  days: string; // letters from "MTWRFSU" (R = Thursday)
  start: number; // minutes after midnight
  end: number;
  /** Round 2 review (2026-10-31, #114): this meeting's own room when its row names another room than the section's,
   *  and that room's seats (0 / missing = unknown); missing = the section's room. The room count pools per meeting. */
  room?: string;
  roomCapacity?: number;
}
export interface Section {
  course: string;
  section: string;
  title: string;
  units: number;
  mini: Mini;
  meetings: Meeting[];
  capacity: number; // 0 = unknown / unlimited: the limit (round 9: the smaller of the max and the room, rooms.ts)
  enrolled: number; // seats held by students outside this run
  /** Optional: sections sharing a room at the same time (cross-listed) count once toward its max. */
  room?: string;
  /** The room's seats when known, as the files give them (a build's derived dataset: with the app's edit applied).
   *  `capacity` is the limit. 0 / missing = unknown. */
  roomCapacity?: number;
  /** Round 9: the Maximum Enrollment as typed on the courses tab, kept on its own so an edited room capacity can be
   *  applied later (the limit is the smaller of the two). Missing = none typed, and on every upload before round 9. */
  maxEnrollment?: number;
  /** The office's own short name for the course ("DB", "ML", "ODI"), from the Master sheet's Students tab headers
   *  (2026-10-30). Ask reads it as the course's nickname. Missing on files without one. */
  shortName?: string;
}
/** Round 9: a room capacity edited in the app (Rooms page), stored once per workspace under its normalized name. */
export interface RoomCap {
  /** The normalized room name (rooms.ts normalizeRoom); the stored map's key. */
  key: string;
  /** The room as it was typed. */
  room: string;
  seats: number;
  updatedBy: string;
  updatedAt: string;
}
/** One room of a batch PATCH /api/terms/{t}/rooms (2026-10-30, Ask's Room capacity workbook): `seats: null` goes back
 *  to the files' number; `expect` (the saved seats the caller saw, null for none) skips the room when that changed. */
export interface RoomCapChange {
  room: string;
  seats: number | null;
  expect?: number | null;
}
/** The batch's answer: the rooms as they now are, what changed, and the rooms skipped because their saved value was no
 *  longer `expect` (`now`: the value they have). */
export interface RoomCapsBatchAnswer {
  roomCaps: RoomCap[];
  /** PR #153: the rooms on file as they now are, so a batch clear told to an open tab falls back to the sheet. */
  roomSheet?: RoomSheet | null;
  changed: { room: string; before: number | null; after: number | null }[];
  skipped: { room: string; now: number | null }[];
}
/** 2026-11-05 (the owner's upload lifecycle rule): the workspace's rooms on file, `workspaces/{w}.roomSheet`: the Room
 *  capacity workbook as last uploaded in any term of the workspace (room names and seats), filled when a dataset whose
 *  rooms came from that workbook is saved (store.ts createDataset) and reused by every later convert and build that
 *  has no Room capacity workbook in the slot, so staff never re-upload it for a new term. A room is removed here
 *  from the Rooms page (`PATCH {room, remove: true}`); its seats are edited as a saved capacity (`roomCaps`). */
export interface RoomSheet {
  rooms: { room: string; seats: number }[];
  /** The workbook's file name as uploaded. */
  filename: string;
  /** The term and dataset it was uploaded with, and by whom, when. */
  termId: string;
  termName: string;
  datasetId: string;
  uploadedBy: string;
  uploadedAt: string;
}
/** GET and PATCH /api/terms/{t}/rooms (round 9): the workspace's edited room capacities, by room. */
export interface RoomCapsAnswer {
  roomCaps: RoomCap[];
  /** Round 10 (K4): the term's own section maxes, by section key (missing on answers from before round 10). */
  sectionMax?: Record<string, SectionMax>;
  /** Round 11: the term's own section rooms (a section moved to another room), by section key. */
  sectionRoom?: Record<string, SectionRoom>;
  /** 2026-11-05: the workspace's rooms on file (null: none yet, the first setup). Missing on older answers. */
  roomSheet?: RoomSheet | null;
  /** PR #153: the term's seats (rooms.ts termSeatsSheet): this term's latest upload (the smaller typed number), then
   *  its own sheet, then the workspace's workbook only for rooms this term has no number for (another term's number
   *  never replaces this term's). Read for run seats and, since 2026-11-19, by the build (rooms.ts withSheetSeats),
   *  the Rooms page and Ask. */
  termSheet?: Pick<RoomSheet, "rooms"> | null;
  /** PR 4b-1: the term's room decisions, and the keys a room check is stamped with (the decision write compares them):
   *  of the decisions, and of the room inputs above (capacities, rooms on file, section rooms and maxes). */
  roomDecisions?: Record<string, RoomDecision>;
  decisionsKey?: string;
  roomsKey?: string;
}
/** Round 10 (K4): one section's Max Enrollment set in the app (Rooms › Sections; admins, open terms). */
export interface SectionMax {
  max: number;
  updatedBy: string;
  updatedAt: string;
}
/** Round 11: a section moved to another room in the app (Rooms › Sections; admins, open terms). `room` is spelled as
 *  the files spell it, so the engine still counts it with the room's other sections (metrics.py shared_room_groups). */
export interface SectionRoom {
  room: string;
  updatedBy: string;
  updatedAt: string;
}
/** Round 10 (K3): the settings a new term copies from another term of its workspace (sectionMax only when ticked).
 *  2026-11-20 (the owner, either-or exemptions): `exemptRules`, the saved exempt answers per program and either-or
 *  cell, are copied too (a new term reuses each answer while its cell's courses are unchanged; exempt-rule.ts). */
export type CopiedTermField = "unitTargets" | "programRecipients" | "sectionMax" | "exemptRules";
export interface Student {
  andrewId: string;
  program: string;
  name?: string;
  /** The program code as uploaded (the Master sheet's track), when it differs from `program` after the mapping. */
  track?: string;
}
export interface PlacementGroup {
  id: string;
  courses: string[];
  programs: string[];
}
export interface SoftConstraint {
  kind: "avoid_if";
  avoidSections: string[];
  ifCourses: string[];
  text: string;
  programs: string[];
}
export interface Program {
  name: string;
  coreCourses: string[];
  coreUnitTarget: number;
  electiveUnits: number;
  advisorEmails: string;
  directorEmails: string;
  /** The office's Conflict Sheets tab this program came from; the export names its tab with it (#111). Missing on
   *  datasets uploaded before this and when no file named a tab. */
  sheet?: string;
}
export interface Dataset {
  v: 1;
  /** Round 9: the engine's validate read these sections, so a section with no `maxEnrollment` has none typed and every
   *  limit is worked out again at a build (rooms.ts withRoomCaps). Missing on every upload before round 9. */
  recordsMax?: true;
  /** Round 2 re-review (2026-10-31): a later meeting with no room of its own is in the section's room. Written by the
   *  engine only when such a meeting exists; without it those meetings read as TBA (rooms.ts withLegacyMeetingRooms). */
  meetingRooms?: true;
  /** Round 11: the Room capacity sheet as parsed at the convert, one row per room, so the Rooms page lists rooms no
   *  section uses and the list follows every re-upload. Missing on older uploads and when no sheet was given. */
  rooms?: { room: string; seats: number }[];
  sections: Section[];
  students: Student[];
  programs: Program[];
  exemptions: Record<string, string[]>; // andrewId -> exempt course numbers
  placements?: Record<string, Record<string, string>>; // andrewId -> group id -> course or EXEMPT
  placementGroups?: PlacementGroup[];
  softConstraints?: SoftConstraint[];
  /** 2026-11-20 (the build plan 4): a student's preferred course or section per requirement, from a Master tab named
   *  with "preference" (andrewId -> ["90-711", "90-711 B"]). Never a placement on its own: read only by
   *  preferences.ts (applyPreferences with the term's setting on, the Review line) and the engine's wish. Missing when
   *  there are none, so every other dataset keeps its id. */
  preferences?: Record<string, string[]>;
  /** 2026-11-20 (the owner, either-or defaults and exemptions): the saved answer, per program AND either-or cell, to
   *  "a student marked exempt from one course of this cell: exempt from all of them, or just the named course?"
   *  (final-check.ts exemptRuleKey "MSISPM|90-707;90-711;90-777" -> "whole" | "first_only"). final-check.ts groupState
   *  reads the key of the student's own program and the group's exact course list; a cell with no entry (never
   *  answered, or the map changed its courses) falls back to "whole". Missing when none is set, so every other dataset
   *  keeps its id. Twin: models.Dataset.exempt_rules. */
  exemptRules?: Record<string, string>;
  /** Approval revisions applied to this immutable build dataset, by exact exemption cell. */
  exemptionApprovalIds?: Record<string, string>;
}

export type Assignment = [andrewId: string, course: string, sectionKey: string, locked: boolean];
export type Unplaced = [andrewId: string, course: string, reason: string];

/** "95-703 A" */
export const sectionKey = (s: { course: string; section: string }) => `${s.course} ${s.section}`;

// ---------- settings ----------
export interface Settings {
  weightBalance: number;
  weightOverCapacity: number;
  weightMini: number;
  weightLongDay: number;
  maxDaySpanMinutes: number;
  weightDayStack: number;
  rebalance: boolean;
  /* 2026-11-10: no `allowOverCapacity`. The "Allow seats over the max" switch is gone: the max is the planning target,
   * a full section takes students up to its room's seats at that moment and never past the room, whatever the
   * settings. A stored term or an old client may still send the key; the server drops it (store.ts RETIRED_SETTINGS)
   * and the engine ignores it. A run stored with it on is restored and undone like any other (2026-11-20). */
  seed: number;
  /** 2026-11-20 (the owner, 2026-11-19 late; 2026-11-20 external review): the term's answer to "Place students in
   *  classes with no set time (TBA)?". true: as before. false: the build places nobody new in a section with no meeting
   *  time (section-kind.ts buildMayFill) and Needs attention lists each required class left out. Missing on a term's
   *  settingsDefaults means not answered yet: the Build page, Upload and the Dashboard ask first (tba-question.ts), and
   *  a build that cannot ask leaves TBA classes out (exclude is the safe default; the office's own rows are kept). Saved
   *  on its own, never by the Build page's slider autosave (term-autosave.ts SAVED_ON_THEIR_OWN). A run records the
   *  answer in run.settings.placeTba. */
  placeTba: boolean;
  /** 2026-11-20 (the build plan 4): the term's "Use students' preferred courses when nothing else decides". Off until
   *  Erin confirms the rule. Saved on its own from the Build page's Policies panel, never by the slider autosave
   *  (term-autosave.ts SAVED_ON_THEIR_OWN); a run records it in run.settings.usePreferences. On: a preference picks the
   *  course of an either-or requirement nothing else decides (preferences.ts applyPreferences), and a preferred section
   *  is a soft wish the engine honours when it has a seat, fits the week and keeps the sections even. */
  usePreferences: boolean;
}
/** The "Recommended" preset (engine defaults). */
export const SETTINGS_DEFAULTS: Settings = {
  weightBalance: 10,
  weightOverCapacity: 60,
  weightMini: 3,
  weightLongDay: 4,
  maxDaySpanMinutes: 480,
  weightDayStack: 1,
  rebalance: true,
  seed: 7,
  placeTba: true,
  usePreferences: false,
};
/** Inclusive [min, max]; the engine answers 400 outside these. */
export const SETTINGS_BOUNDS = {
  weightBalance: [1, 30],
  weightOverCapacity: [0, 100],
  weightMini: [0, 10],
  weightLongDay: [0, 10],
  maxDaySpanMinutes: [240, 720],
  weightDayStack: [0, 10],
  seed: [0, 2147483647],
} as const satisfies Partial<Record<keyof Settings, readonly [number, number]>>;

// ---------- engine report shapes ----------
export interface Summary {
  students: number;
  assignments: number;
  hardConflicts: number;
  unplaced: number;
  /** PR 3 (2026-11-10): the largest course gap from target (one decimal); `spreadMeasure` says which meaning it has. */
  maxSectionSpread: number;
  /** The meaning of maxSectionSpread (balance.SPREAD_MEASURE): 3 = the gap from target by typed max over the sections a
   *  build may fill, never a Z section (2026-11-20); 2 = the same gap over every section (PR 3); missing on a
   *  run saved before, which measured the largest distance of one section from a target by seats (1). History compares
   *  the figure only between runs of one measure (sameSpreadMeasure). */
  spreadMeasure?: number;
  /** "Sections over the max" (Builder's decision 4, 2026-11-05; over-max.ts overMaxCount, metrics.over_max_count): one
   *  count per event, each section past its own Maximum Enrollment plus each room past its seats with its sections
   *  held to their maxes, once however many sections meet there. A version saved before counted every section of an
   *  over-full room; the server recounts it on every write (serverSummary) and the compare (compare). */
  overCapacitySections: number;
  studentsWithLongDays: number;
  meanMiniImbalanceUnits: number;
}
export interface SectionRow {
  key: string;
  course: string;
  title: string;
  section: string;
  mini: Mini;
  times: string;
  assigned: number;
  existingEnrolled: number;
  totalLoad: number;
  /** The section's share of its course (the engine's balance.targets: by typed max, within what its room lets it
   *  reach). PR 3 (2026-11-10): null until the engine's report has arrived; the browser no longer works out its own. */
  target: number | null;
  capacity: number | null;
  overCapacity: boolean;
  /** The course's gap from target (PR 3: the largest load − target less the smallest, one decimal); null until the
   *  engine's report has arrived. */
  courseSpread: number | null;
  /** PR 3: why the course is still above the band, as an internal code (balance.uneven_reasons); "" when it is even.
   *  The sentence Erin reads is in capacityNote. */
  balanceReason?: string;
  /** Seats past the max (0 when within it). */
  overBy?: number;
  /** Builder's decision 4 (2026-11-05): seats past this section's OWN Maximum Enrollment (0 within it, or with no max),
   *  the figure's section event; `overBy` / `overCapacity` stay the side that binds (what a gate refuses). */
  ownOverBy?: number;
  /** The figure's room event(s) this section is in, "HBH 1002 · 94-704 A + 94-804 A" (several joined by "; "); "" for
   *  none. Counted once in the summary however many rows carry it. */
  roomEvent?: string;
  /** Plain-language why a section is over its max; "" when it is not. */
  capacityNote?: string;
  /** Load of this section plus the sections in its room at its tightest overlapping moment (round 2); equals
   *  totalLoad otherwise. */
  groupLoad?: number;
  /** "95-888 A1": the sections in its normalized room at that moment, counted together toward the room's limit. */
  sharedWith?: string;
  /** Round 9 (QA D1): the max a shared room is counted against (null when it does not share its room, or when it has
   *  none). Round 2 (2026-10-31, #114): that moment's limit, the room's seats when known, else the sum of the maxes
   *  (default; office to confirm). `overBy` and `overCapacity` use it. */
  sharedMax?: number | null;
  /** Round 9 (QA D1): the shared max is under 5: "check the data", not "Over by N". */
  checkData?: boolean;
  /** Round 8: load / max (null when the max is unknown); sections of a course are filled in proportion to their seats. */
  fillRatio?: number | null;
  /** Round 8: the room's seats when known (`capacity` is the section's own limit). Round 2 (#114): no longer display
   *  only: the ceiling of the sections that share the room at a moment (over-max.ts roomPools). */
  roomCapacity?: number | null;
}
export interface StudentRow {
  andrewId: string;
  name?: string;
  program: string;
  scheduledUnits: number;
  /** Absent (round 8) when no program carries a unit target: the school workbooks never set one. */
  coreUnitTarget?: number | null;
  unitsVsTarget?: number | null;
  /** The program code as uploaded, only when it differs from `program` after the mapping (round 8). */
  track?: string;
  electiveUnitsOpen: number | null;
  exemptions: string; // comma-joined, "" if none
  freedUnitsFromExemptions: number;
  mini1Units: number;
  mini2Units: number;
  longDays: number;
  unplacedCourses: string; // comma-joined, "" if none
  softCost: number;
}
/** 2026-11-05 (the owner's direction): one real alternate for a (student, course), as overrides.alternates_for and
 *  alternates.ts alternatesFor list them: the section, the one the student holds (`from`, null when none), whether it
 *  fits the week (no Monday-to-Thursday clash; `conflicts` names the clashes), whether it has a seat (`seats`: the
 *  binding side, "" with no max) and `phrase`, how it differs from the held section ("same days, different time"). */
export interface SuggestedAlternate {
  key: string;
  section: string;
  from: string | null;
  times: string;
  mini: Mini;
  fits: boolean;
  conflicts: string[];
  seat: boolean;
  seats: string;
  phrase: string;
  /** suggest_fix only: the unplaced course's section this alternate of the blocker frees. */
  frees?: string;
}
export interface SuggestFix {
  kind: "unlock" | "move" | "none";
  text: string;
  move?: { andrewId: string; course: string; from: string; to: string };
  /** The real alternates the student may pick among (an older engine sends none). */
  alternates?: SuggestedAlternate[];
}
export interface Reports {
  summary: Summary;
  sectionReport: SectionRow[];
  studentReport: StudentRow[];
  suggestFix: SuggestFix[]; // suggestFix[i] belongs to unplaced[i]
}
export interface Timings {
  inputs: number;
  place: number;
  secondPass: number;
  rebalance: number;
  verify: number;
  reports: number;
}
export interface DiffCounts {
  changed: number;
  added: number;
  removed: number;
}
/** 2026-11-20 (the owner: Erin does not need notes about classes no program uses): the kinds of line the converter
 *  marks as about one section's inventory (scheduler/ingest.py INVENTORY_KINDS). Only these lines may be folded. */
export const INVENTORY_KINDS = ["tba", "units", "room_unknown", "no_meeting"] as const;
export type InventoryKind = (typeof INVENTORY_KINDS)[number];
/** What a marked line is about: the section it names, or for "room_unknown" the room and the sections that name it.
 *  Display only (src/lib/warning-fold.ts): no stored count, download, build or check reads it. */
export interface IssueAbout {
  kind: InventoryKind;
  section?: string;
  room?: string;
  sections?: string[];
}
export interface Issue {
  file: FileKind | null;
  row: number | null; // 1-based sheet row, header = 1
  message: string;
  /** 2026-11-20: set only on a line the converter marks as about one section's inventory; missing on every other
   *  line and on import reports stored before this. */
  about?: IssueAbout;
}
export type PreflightCheckId =
  | "conflicts"
  | "integrity"
  | "unit_target"
  | "unplaced"
  | "over_capacity"
  /** "Room seats", a room past its seats. 2026-11-19 (build plan 8.2): a warning. Acknowledged as `over_room` (Export's
   *  "I've seen this") or room by room on the problem table; Mark final, and since 2026-11-20 a person's own save, ask
   *  by the room's label and numbers (`confirmOverRoom`). */
  | "over_room"
  | "practice"
  | "data_mode";
export interface PreflightCheck {
  id: PreflightCheckId;
  status: "ok" | "warn" | "bad";
  title: string;
  detail: string;
}
export interface Preflight {
  ok: boolean;
  checks: PreflightCheck[];
}
export type ExportFile =
  | "s3_rosters.xlsx"
  | "schedule.xlsx"
  | "assignments.xlsx"
  | "cheat_sheet.xlsx"
  | "conflict_sheets.xlsx"
  | "section_capacity.xlsx"
  /** Round 9: one section's roster (ExportRequest.section names it), and every section's roster in one zip. */
  | "section_roster.xlsx"
  | "section_rosters.zip"
  | `advisor_${string}.xlsx`;
/** Files the browser builds itself; audited like engine exports. */
export type AuditFile =
  | ExportFile
  | "school_master.xlsx"
  | "rejected.xlsx"
  | "diff.xlsx"
  | "audit.xlsx"
  | "advisors.zip"
  // round 10 stream V: the term's version log (History's Log tab, V4) and the change-log workbook (V5)
  | "term_log.csv"
  | "change_log.xlsx";

// ---------- engine ops ----------
export interface FileSpec {
  name: string;
  data: string; // base64
}
/** scheduler field (snake_case) -> normalized column; "" = leave unmapped */
export type ColumnMapping = Record<string, string>;
export interface RowFix {
  file: FileKind;
  row: number; // 1-based sheet row incl. header; data starts at 2
  column?: string; // normalized column name
  value?: string;
  exclude?: true;
}
export interface ColumnReport {
  name: string;
  sample: string;
  field: string | null;
  match: "auto" | "confirm" | "derived" | "ignored";
  parsed: string;
}
export interface FileReport {
  kind: FileKind;
  filename: string;
  sheet: string | null;
  rows: number;
  columns: ColumnReport[];
  mapping: ColumnMapping;
  missing: string[];
  droppedPii: string[];
  errors: Issue[];
  warnings: Issue[];
}
export interface DatasetCounts {
  students: number;
  programs: number;
  courses: number;
  sections: number;
  exemptions: number;
  studentsByProgram: Record<string, number>;
}

export interface ValidateRequest {
  files: Partial<Record<FileKind, FileSpec>>;
  mapping?: Partial<Record<FileKind, ColumnMapping>>;
  fixes?: RowFix[];
  fallbackPrograms?: Program[];
  /** From school-workbook convert; optional on the five-table path. */
  placements?: Record<string, Record<string, string>>;
  placementGroups?: PlacementGroup[];
  softConstraints?: SoftConstraint[];
  /** 2026-11-20: the preferences the convert read (only when there are some). */
  preferences?: Record<string, string[]>;
}
export interface ValidateResult {
  ok: boolean;
  dataset: Dataset | null;
  practice: boolean;
  reports: FileReport[];
  errors: Issue[];
  warnings: Issue[];
  /** #119: Master placements the curriculum map makes moot, with what each candidate policy would do. Optional: an
   *  older engine does not send it. */
  placementImpact?: PlacementImpactRow[];
  counts: DatasetCounts;
}
export interface PlacementImpactRow {
  andrewId: string;
  program: string;
  group: string;
  options: string[];
  /** the Master's cell, as written (never changed) */
  placed: string;
  /** the group's courses the program's curriculum lists */
  listed: string[];
  /** courses required from the group: today's rule (the curriculum map wins) */
  curriculumWins: string[];
  /** courses required from the group if the Master wins */
  masterWins: string[];
  differs: boolean;
  /** 2026-11-20: the column of an EXEMPT mark (placed "EXEMPT") */
  column?: string;
}

interface State {
  dataset: Dataset;
  assignments: Assignment[];
  unplaced: Unplaced[];
  settings: Partial<Settings>;
}
export interface ScheduleRequest extends State {
  programs: string[]; // [] = all
  locks: "keep" | "ignore";
  /** PR 4b-1: the term's saved room decisions (Term.roomDecisions, room-decisions.ts decisionList): the only room
   *  changes a build makes. `room_decisions` on the wire; missing = none. */
  roomDecisions?: RoomDecisionWire[];
  /** 2026-11-20 (the owner; room-keep.ts): the rows a room past its seats keeps, worked out by the engine on the base.
   *  `masterSeed`: the dataset's stored Master seed (DatasetFull.masterSeed; [] when the locks are ignored);
   *  `roomConfirmed`: the head version's roomConfirmedAt as [andrewId, course, sectionKey] rows. `master_seed` and
   *  `room_confirmed` on the wire; missing = nothing protected, so every lock in a room past its seats goes to the fire
   *  limit. The server works its own set out from stored data (store.ts createRun). */
  masterSeed?: ScheduleRow[];
  roomConfirmed?: ScheduleRow[];
}
/** PR 4b-1: one room decision as the engine reads it (scheduler/room_moves.py Decision): the section, the meeting's
 *  identity, the rooms, and the ids of its unit (itself included; missing when alone). */
export interface RoomDecisionWire {
  section: string;
  days: string;
  start: number;
  end: number;
  mini: Mini;
  fromRoom: string;
  toRoom: string;
  unit?: string[];
}
/** PR 4b-1: one of Erin's room decisions as the term keeps it (Term.roomDecisions[id], room-decisions-store.ts): the
 *  meeting moved (keyed by its section and identity, never its row index: room-decisions.ts roomDecisionId), the room it
 *  goes to, the unit it moves with, the recommendations or decisions it depends on (revoking one of those reopens it),
 *  and who accepted it and when. */
export interface RoomDecision extends RoomDecisionWire {
  id: string;
  dependsOn?: string[];
  acceptedBy: string;
  acceptedAt: string;
}
/** What one decision did on a build or a room check (room_moves.py DecisionStatus): "applies"; "done" (the meeting is
 *  already in that room); "stale" (no longer matches the files) or "no_fit" (no longer fits): not applied, decide again. */
export interface RoomDecisionStatus {
  id: string;
  section: string;
  status: "applies" | "done" | "stale" | "no_fit";
  why: string;
}
/** PR 4b-1: one recommended room move (room_moves.py Recommendation.as_dict), never applied until Erin accepts it: the
 *  unit's sections and meeting indexes, the meeting's time, the rooms, the seats it needs, the room's occupancy then,
 *  whether moving it clears the overage, the ids it depends on, the other rooms that fit (best first), the decisions
 *  accepting it writes, and the sentence. */
export interface RoomRecommendation {
  id: string;
  ids: string[];
  sections: string[];
  meetings: number[];
  days: string;
  start: number;
  end: number;
  mini: Mini;
  fromRoom: string;
  fromSeats: number;
  toRoom: string;
  toSeats: number;
  seatsNeeded: number;
  students: number;
  with: { section: string; students: number }[];
  clears: boolean;
  dependsOn: string[];
  alternatives: { room: string; seats: number }[];
  decisions: (RoomDecisionWire & { id: string })[];
  why: string;
}
/** PR 4b-1: sections of one course meeting together in a room past its seats, one with no typed max: not sized (room_moves.py RoomProblem). */
export interface RoomProblem {
  room: string;
  days: string;
  start: number;
  end: number;
  mini: Mini;
  sections: string[];
  missing: string[];
  why: string;
}
/** PR 4b-1 (the fire limit, engine.py FireOut; narrowed by the owner 2026-11-20 to the locks that are not the Master
 *  sheet's own and were not saved with the room confirmed, room-keep.ts): a student the build took out of a room its
 *  kept rows put past its seats: transferred to another section of the course (`to`), where they stay LOCKED (lock origin "fire"), or left
 *  unplaced (`to` null) with the fire limit's reason. `avoidIf` / `friday`: the transfer put them against an "avoid if"
 *  note or into a Friday overlap; `instead`: left out while the files ask for another course of the same choice group,
 *  which the build asked for instead. Kept on the run, every one (Run.fireLimit). */
export interface FireOut {
  andrewId: string;
  course: string;
  from: string;
  to: string | null;
  room: string;
  seats: number;
  days: string;
  start: number;
  end: number;
  mini: Mini;
  avoidIf?: boolean;
  friday?: boolean;
  instead?: string | null;
}
/** PR 4b-1: the inputs a room check is stamped with (the decision write compares them inside its transaction): the
 *  term, the dataset, the head version, and the keys of the saved decisions and of the Rooms page's inputs (GET …/rooms). */
export interface RoomStamp {
  termId: string | null;
  datasetId: string | null;
  headVersionId: string | null;
  decisionsKey: string | null;
  roomsKey: string | null;
}
/** PR 4b-1: what a decision write may save from one room check, signed by the engine (audit_chain.sign_room_verdict,
 *  with a key derived from the activity log's). `inputDigest` (EGM review): the digest of everything the check ran on
 *  (webapi.room_check_digest), which the write works out again from Firestore (room-decisions-store.ts). */
export interface RoomVerdict extends RoomStamp {
  v: 1;
  locks: "keep" | "ignore";
  programs: string[];
  inputDigest: string;
  recommendations: { id: string; ids: string[]; rooms: string[]; dependsOn: string[]; decisions: (RoomDecisionWire & { id: string })[] }[];
  kid: string | null;
  sig: string | null;
}
/** PR 4b-1: GET and POST /api/terms/{t}/room-decisions: the term's decisions as they now are, and their key. */
export interface RoomDecisionsAnswer {
  roomDecisions: Record<string, RoomDecision>;
  decisionsKey: string;
  /** A revoke's answer only (2026-11-19): how many decisions it took out, the ones named and the ones reopened with
   *  them. Missing from an older server's answer (a tab on this build after a rollback). */
  revoked?: number;
}
/** PR 4b-1: the `room_check` op (webapi.op_room_check): the build's own dataset, locks, scope and decisions. */
export interface RoomCheckRequest extends ScheduleRequest {
  stamp: RoomStamp;
}
export interface RoomCheckResult {
  decisions: RoomDecisionStatus[];
  recommendations: RoomRecommendation[];
  /** the rooms no room fits, even once every recommendation is taken: the build keeps them at their seats */
  unfitRooms: RoomFlag[];
  problems: RoomProblem[];
  verdict: RoomVerdict;
}
// ---------- the check after a build (2026-11-20; scheduler/check.py, build-check.ts) ----------
/** The figures a small fix must improve, read with the engine's own measures (scheduler/check.py figures). */
export interface CheckFigures {
  unplaced: number;
  clashes: number;
  /** seats past the balance band, summed over courses (rounded to 0.1) */
  uneven: number;
  roomOver: number;
  maxOver: number;
  longDays: number;
  friday: number;
}
export interface CheckOption {
  key: string;
  times: string;
  /** seats left at the binding side; null when no limit is known */
  free: number | null;
  /** the course and the section it would replace (long days and Friday overlaps) */
  course?: string;
  from?: string;
}
/** Why the build kept a student out of their preferred section (scheduler/check.py facts). */
export type CheckWishWhy = "locked" | "not_filled" | "clash" | "full" | "even";
/** What the rules could not settle (scheduler/check.py facts), each list capped, with each list's full count. */
export interface CheckFacts {
  unplaced: { andrewId: string; course: string; reason: string; options: CheckOption[] }[];
  uneven: { course: string; gap: number; band: number; code: string; move?: { andrewId: string; from: string; option: CheckOption }; sections: { key: string; load: number; target: number }[] }[];
  rooms: { room: string; when: string; seats: number; load: number; sections: string[] }[];
  longDays: { andrewId: string; day: string; mini: string; span: number; options: CheckOption[] }[];
  friday: { andrewId: string; a: string; b: string; options: CheckOption[] }[];
  questions: { andrewId: string; kind: "second_course" | "exempt"; courses: string[]; sections: string[] }[];
  /** 2026-11-20 (the build plan 4): a preferred section the student is not in, only with the term's preferences
   *  setting on. A wish, never a rule. Missing on an older engine's answer. */
  wishes?: { andrewId: string; course: string; wanted: string; has: string; why: CheckWishWhy; options: CheckOption[] }[];
  totals: Record<string, number>;
}
export interface CheckCandidate {
  id: string;
  changes: { andrewId: string; course: string; to: string }[];
}
export interface CheckRequest {
  mode: "facts" | "score";
  dataset: Dataset;
  assignments: Assignment[];
  unplaced: Unplaced[];
  settings?: Partial<Settings>;
  limits?: Record<string, number>;
  candidates?: CheckCandidate[];
}
export type WithdrawalPreviewRequest = Pick<CheckRequest, "dataset" | "assignments" | "unplaced" | "settings"> & {
  mode: "withdrawals";
  withdrawals: string[];
  programs: string[];
  rebalance: boolean;
};
export interface WithdrawalPreview {
  matched: string[];
  unmatched: string[];
  removedAssignments: number;
  removedRequests: number;
  moves: { andrewId: string; course: string; from: string; to: string }[];
  sections: { key: string; before: number; afterRemoval: number; afterRebalance: number }[];
  roomsOver: [number, number, number];
  stoppedEarly: boolean;
}
export interface ApplyWithdrawalsBody {
  runId: string;
  versionId: string;
  latestDatasetId: string | null;
  withdrawals: string[];
  moves?: WithdrawalPreview["moves"];
}
export type CheckResult =
  | { figures: CheckFigures; facts: CheckFacts }
  | { base: CheckFigures; accepted: CheckAccepted[]; rejected: { id: string; worse: string[] }[] };
/** One candidate the score kept: the figures around it, the courses whose gap it changed and the rooms (by label) it
 *  brought back within their seats. */
export interface CheckAccepted {
  maxSectionSpread?: number;
  id: string;
  before: CheckFigures;
  after: CheckFigures;
  gaps: { course: string; before: number; after: number }[];
  rooms: string[];
}
/** One suggestion of the check, as Erin reads it on Review results. */
export interface BuildCheckProposal {
  id: string;
  kind: "move" | "swap" | "place";
  /** "Move Ada Lovelace (x00000001) in 95-703 from 95-703 A to 95-703 B." */
  text: string;
  /** "one fewer unplaced request; 95-703 is more even (gap 6 to 2)" */
  fixes: string;
  /** Reserved for older clients. Explanations are the measured changes in `fixes`. */
  reason: string;
  /** the plan rows this suggestion is (two for a swap): ticked and unticked together */
  rowIds: string[];
}
export type BuildCheckWhy = "review_only" | "no_key" | "used_up" | "ask_limit" | "busy" | "engine" | "unreachable" | "unreadable" | "unsent" | "too_large";
export interface BuildCheckRequest {
  runId: string;
  versionId: string;
  afterBuild?: boolean;
  reviewOnly?: boolean;
  localModel?: boolean;
  localAnswer?: { offerToken: string; promptHash: string; text: string };
  localFailed?: { offerToken: string; promptHash: string };
}
export interface BuildCheckLocalOffer {
  system: string;
  prompt: string;
  promptHash: string;
  schema: Record<string, unknown>;
  inputTokens: number;
  offerToken: string;
}
/** The automatic correction a check after a fresh build saved (build-check.ts): the version it made and what it fixed.
 *  `notKept` (2026-11-23): how many other suggestions the check had kept on the version before it. They were made for
 *  that version, so none of them is sent; a check of the new version makes new ones. */
export interface BuildCheckApplied {
  versionId: string;
  versionNumber: number;
  parentVersionId: string | null;
  text: string;
  notKept: number;
}
export type SchedulingClarificationAction = "keep_unplaced" | "other";
export type SectionClarificationAction = "intentional" | "correct_upload" | "other";
export interface SectionClarification {
  course: string;
  action: SectionClarificationAction;
  note: string | null;
}
export type ExemptionRule = "whole" | "first_only";
export type ApprovedExemptionRules = Record<string, { rule: ExemptionRule; proposalId: string }>;
export interface SchedulingRuleProposal {
  id: string;
  subjectEmail: string | null;
  subjectKey: string | null;
  termId: string;
  cellKey: string;
  rule: ExemptionRule;
  state: "pending" | "approved" | "rejected" | "disabled" | "superseded";
  proposedAt: string;
}
export interface SchedulingClarification {
  course: string;
  action: SchedulingClarificationAction;
  note: string | null;
}
export interface SchedulingReviewSnapshot {
  sectionChanges?: { priorTermName: string; courses: { course: string; programs: string[]; missingSections: string[]; currentSections: string[] }[] };
  sectionClarifications?: SectionClarification[];
  versionId: string;
  unmetCourses: string[];
  recorded: boolean;
  clarifications?: SchedulingClarification[];
  clarificationsUnavailable?: boolean;
}
export interface OwnerSchedulingReviewIssue {
  sectionOfferingMissing?: true;
  id: string;
  recordKey: string;
  termId: string;
  course: string | null;
  failure?: SchedulingReviewFailure;
  state: "open" | "resolved";
  deleting?: true;
  occurrences: number;
  lastSeenAt: string;
  lastStaffAction?: SchedulingClarificationAction | SectionClarificationAction;
  lastStaffActionAt?: string;
}
export type SchedulingReviewFailure = "engine_build_report" | "engine_review_inputs" | "engine_facts" | "engine_score" | "model_unreachable" | "model_busy" | "model_unreadable" | "model_unsent" | "browser_error" | "withdrawal_preview" | "withdrawal_save" | "upload_convert" | "upload_workbook" | "drive_import" | "drive_download";
export interface OwnerSchedulingReviewPage {
  issues: OwnerSchedulingReviewIssue[];
  nextCursor: string | null;
}
export interface OwnerSchedulingOccurrencePage {
  occurrences: { id: string; at: string; runId: string | null; versionId: string | null }[];
  nextCursor: string | null;
}
export type BuildCheckResult = { review?: SchedulingReviewSnapshot } & (
  | { ran: true; applied?: BuildCheckApplied; plan: import("./ask-plan").AskPlan | null; proposals: BuildCheckProposal[]; dropped: number; before: CheckFigures; after: CheckFigures }
  | { ran: false; why: BuildCheckWhy; localModel?: BuildCheckLocalOffer }
);
export interface ScheduleResult extends Reports {
  assignments: Assignment[];
  unplaced: Unplaced[];
  timings: Timings;
  timingMs: number;
  practice: boolean;
  warnings: string[];
  settings: Settings;
  /** Round 8: locked placements of the base kept as they were (the Master sheet's letters on a first build). */
  keptLocked?: number;
  /** Round 10 (L1): the build reached the engine's time limit in this stage and answered the best schedule so far
   *  (null or missing: it finished). `stopped_early` on the wire. */
  stoppedEarly?: StoppedEarly | null;
  /** PR 4b-1 (the owner's rules, scheduler/room_moves.py): what each saved room decision did, the recommendations
   *  nobody has accepted (never applied), the units no recommendation can size, the rooms no room fits, and every room
   *  still past its seats (`roomFlags`: the Master sheet's own placements, rows saved with the room confirmed, rows
   *  outside the build and prior enrollment put it there; the build adds nobody). `fireLimit`: the other locked rows the
   *  fire limit moved out of such a room or left for a person (narrowed by the owner 2026-11-20; room-keep.ts). All
   *  also in `warnings`, in plain words. Missing from an engine before PR 4b-1. */
  roomDecisions?: RoomDecisionStatus[];
  roomRecommendations?: RoomRecommendation[];
  roomProblems?: RoomProblem[];
  unfitRooms?: RoomFlag[];
  fireLimit?: FireOut[];
  /** EGM review: the rooms the fire limit left past their seats because the rows past them are students outside the
   *  build's programs (engine.py FireOutside; never moved). */
  fireOutside?: { room: string; seats: number; days: string; start: number; end: number; mini: Mini; students: { andrewId: string; section: string }[] }[];
  roomFlags?: RoomFlag[];
  /** The sections Erin's decisions moved, whole, as the engine has them: the build saves the run on a dataset with
   *  these rooms (build-choices.ts datasetWithRoomMoves), so every reader of the run sees them. */
  movedSections?: Section[];
}
/** One meeting the engine moved to another room on its own (2026-11-09 to PR 4b-1, the RoomMove of then): kept on the
 *  runs of that time (Run.roomMoves), whose restore still accepts those rooms (run-rooms.ts, the legacy allowance).
 *  Those runs hold more fields (the moment, the seats, the sections sharing the room, why); a restore reads these. */
export interface RoomMove {
  section: string;
  meeting: number;
  toRoom: string;
}
/** A room past its seats at one moment with no free room to take any class in it (RoomFlag.as_dict): never overfilled. */
export interface RoomFlag {
  room: string;
  days: string;
  start: number;
  end: number;
  mini: Mini;
  students: number;
  seats: number;
  seatsNeeded: number;
  with: { section: string; students: number }[];
  why: string;
}
/** Round 10 (L1): where a build stopped at the time limit: placing students (some may be left unplaced), the second
 *  pass, or the improvement stages (the schedule is complete, only less balanced). */
/** PR 3 (2026-11-10): "balance" when the time limit cut the balancing step itself (it has the last seconds to itself). */
export type StoppedEarly = "place" | "second_pass" | "improve" | "balance";
/** PR 3 review: the run's programs too, so a reopened scoped rebuild counts the rows it kept outside them as fixed. */
export type ReportRequest = State & Scoped;
export interface ReportResult extends Reports {
  practice: boolean;
}
export interface PreviewMoveRequest extends State {
  andrewId: string;
  course: string;
}
export interface MoveCandidate {
  sectionKey: string;
  times: string;
  verdict: "ok" | "warn" | "blocked";
  conflicts: string[];
  /** Issue #114: the load and limit of the side that binds, the section's own or its room's pool; `sharedWith`
   *  names the sections counted with it when it is the pool (an older engine sends none). */
  loadBefore: number;
  loadAfter: number;
  capacity: number | null;
  sharedWith?: string[];
  daySpan: string;
  notes: string[];
  isCurrent: boolean;
  /** 2026-11-09: a room with known seats this section meets in has no seat for this student at some moment.
   *  2026-11-20: a person may still pick it and confirm the room (its own tick); the verdict is then "warn" and the
   *  section is never the best fit. An older engine sends none, or sends it with verdict "blocked". */
  roomFull?: boolean;
}
export interface PreviewMoveResult {
  andrewId: string;
  course: string;
  current: string | null;
  currentTimes: string | null;
  /** The plain mean load per section (older pages). */
  target: number;
  /** Round 8: each section's target, its share of the course by section max since 2026-11-10 (the engine's
   *  balance.targets), as the engine balances it. "Max section spread" is the largest gap between a course's sections,
   *  each measured from this target. */
  targets?: Record<string, number>;
  best: string | null;
  candidates: MoveCandidate[];
  /** 2026-11-05: every other section of the course for this student with its fit, seat and pattern phrase
   *  (alternatesFor); the panel offers the fitting ones in place of any "Save anyway". An older engine sends none. */
  alternates?: SuggestedAlternate[];
}
/** The run's programs ([] or omitted = all): unplaced marking and pre-flight only cover those students. */
interface Scoped {
  programs?: string[];
}
export interface ApplyMoveRequest extends State, Scoped {
  andrewId: string;
  course: string;
  to: string | null; // null = drop
  lock: boolean;
  /* 2026-11-10: no `force`. The op refuses a Monday-to-Thursday clash like every save (Review's "Save anyway" went on
   * 2026-11-05, the op's switch with it now); a `force` an old client sends is ignored. */
  confirmOverCapacity?: boolean; // required when the move puts the section over its max
  /** 2026-11-20: required when the move puts a room past its seats (wire name `confirm_over_room`). Its own flag: the
   *  section-max flag never covers a room. */
  confirmOverRoom?: boolean;
  alsoDrop?: string | null; // swap: drop this other course in the same save
}
export interface ApplyMoveResult extends Reports {
  assignments: Assignment[];
  unplaced: Unplaced[];
  from: string | null;
  to: string | null;
  alsoDrop?: string | null;
  alsoFrom?: string | null;
  diffCounts: DiffCounts;
}
export interface ReimportRequest extends State, Scoped {
  file: FileSpec;
  /** A stored past year is a record of what happened: keep clashing rows (locked, each clash once in `warnings`)
   *  instead of rejecting them. Default false. */
  keepConflicts?: boolean;
}
export interface ReimportResult {
  filename: string;
  accepted: { row: number; andrewId: string; course: string; from: string | null; to: string }[];
  rejected: {
    row: number | null;
    andrewId: string | null;
    course: string | null;
    sectionKey: string | null;
    reason: string;
  }[];
  warnings: { row: number | null; message: string }[];
  unchanged: number;
  missingFromFile: number;
  proposedAssignments: Assignment[];
  proposedUnplaced: Unplaced[];
  problems: string[];
  summary: Summary;
}
export interface ExportRequest extends State, Scoped {
  file?: ExportFile; // omitted -> preflight only
  program?: string; // cheat_sheet.xlsx only
  section?: string; // section_roster.xlsx only (round 9): a section key, "95-703 A"
  /** `version` (round 10, F5): the version's number; the stamp and cover then read "Run #3 v5" (without it, "Run #3"). */
  run: { term: string; number: number; version?: number; status: RunStatus; practice: boolean; dataMode: DataMode };
}
export interface ExportResult {
  preflight: Preflight;
  file: { name: string; contentType: string; data: string } | null;
}
export interface Change {
  andrewId: string;
  course: string;
  before: string | null;
  after: string | null;
}
export interface DiffRequest {
  a: Assignment[];
  b: Assignment[];
}
export interface DiffResult {
  changes: Change[];
}

/** School Conflict Sheets / curriculum / rooms → CSVs. Never expands OR alternatives into required cores. */
export type SchoolWorkbookKey = "conflict_sheets" | "curriculum_map" | "room_capacity" | "master_sheet";
export interface SchoolBundleRequest {
  files: Partial<Record<SchoolWorkbookKey, FileSpec>>;
  /** A Test term only: a Students-tab row with a blank Andrew ID gets a `rowNNNN` placeholder (and a blank name
   *  "Student row N") instead of being an error, with one warning saying how many. `placeholder_ids` on the wire. */
  placeholderIds?: boolean;
  /** Round 9: the room capacities edited in the app (Rooms page); they win over the room sheet's (rooms.ts). */
  roomOverrides?: { room: string; seats: number }[];
  /** 2026-11-05: the workspace's rooms on file (RoomSheet.rooms), sent when no Room capacity workbook is in the slot:
   *  the engine uses them as the room sheet (`room_sheet` on the wire). A workbook in the slot wins. */
  roomSheet?: { room: string; seats: number }[];
  /** 2026-11-05 (Codex review of PR #131): the term's "course A or course B" choices kept from an earlier Curriculum
   *  map (choices.ts curriculumChoicesOnFile), sent when no Curriculum map is in the slot: the engine makes them this
   *  term's placement groups and choice items (`choices_on_file` on the wire). A workbook in the slot wins. */
  choicesOnFile?: { program: string; courses: string[]; label: string }[];
}
/** camelCase as returned by `api.engine` (wire is snake_case). */
export interface SchoolBundleResult {
  ok: boolean;
  summary: {
    sections: number;
    distinctSections?: number;
    programCoreRows: number;
    students: number;
    exemptions: number;
    unresolvedChoices: number;
    orGroups: number;
    /** One per program and set of alternatives (both files merged): what the choices panel lists. */
    choiceItems?: number;
    rooms: number;
    placements?: number;
    /** Rows of `schedule` (the section cells of the Students tab). */
    scheduleRows?: number;
    /** 2026-11-20 (the build plan 4): the preferences the build may use, and the rows read that it does not use. */
    preferences?: number;
    preferencesNotUsed?: number;
    errors: string[];
    warnings: string[];
  };
  sectionsCsv: string;
  programsCsv: string;
  /** #112: `program,core_unit_target` rows from the Curriculum map's "Core units: N" lines; empty when it has none,
   *  missing on an older engine's answer. */
  programSettingsCsv?: string;
  roomsCsv: string;
  /** Round 11: the room sheet's rows, {room, seats}, for Dataset.rooms; missing on an older engine's answer. */
  rooms?: { room: string; seats: number }[];
  studentsCsv: string;
  exemptionsCsv: string;
  unresolvedChoices: { program: string; label: string; courses: string[] }[];
  orGroups: { sheet: string; label: string; members: string[] }[];
  /** The "course A or course B" choices of the files (one per program and set of alternatives): each takes its first
   *  course unless Erin picks an optional override on Upload (2026-11-20). */
  choiceItems?: ChoiceItem[];
  placements?: Record<string, Record<string, string>>;
  placementGroups?: PlacementGroup[];
  softConstraints?: SoftConstraint[];
  notes?: string[];
  errors: string[];
  warnings: string[];
  unknownTracks?: string[];
  guessedTracks?: string[];
  programMap?: Record<string, string>;
  warningGroups?: {
    type: string;
    label: string;
    count: number;
    examples: string[];
    message: string;
    /** "error" groups block Build (rows left out, a file that is not what its slot expects); the rest are warnings. */
    level?: "warn" | "error";
    /** 2026-11-20: the indexes in `warnings` of the group's lines; missing on the Errors group and an older engine. */
    members?: number[];
  }[];
  /** 2026-11-20: the warning lines about one section's inventory, each with what it is about (`message` is the line
   *  as it is in `warnings`); missing on an older engine's answer, and then nothing is folded. */
  inventory?: (IssueAbout & { message: string })[];
  studentsByProgram?: Record<string, number>;
  /** How sure the converter is of each program-code mapping: an exact alias or a program named in the files ("exact"),
   *  a prefix / qualifier / fixed-alias guess ("guessed", shown for confirmation), or no idea ("unknown"). */
  programMapConfidence?: Record<string, "exact" | "guessed" | "unknown">;
  /** The tab names found in each uploaded workbook (slot key → names), so a wrong file can be named. */
  tabsFound?: Partial<Record<string, string[]>>;
  /** Hidden tabs skipped per workbook (slot key → names). */
  hiddenTabs?: Partial<Record<string, string[]>>;
  /** Term words found in the files ("Fall 2025", "F26"), with where they came from, for a "wrong year?" check. */
  termHints?: { source: string; text: string }[];
  /** Section keys the courses tab or the Conflict Sheets list as TBA (no meeting time), so students in them can't be placed. */
  tbaSections?: string[];
  /** The schedule the Master sheet's Students tab already holds (a past year's record): the first section cell per
   *  (student, course), IDs and keys only. Rows naming a section not on the courses tab stay in (`unknownSections`
   *  lists the keys; `reimport` rejects those rows as "unknown section"); `duplicates` counts later cells for a
   *  (student, course) that already had one. */
  schedule?: {
    rows: ScheduleRow[];
    students: number;
    unknownSections: string[];
    duplicates: number;
  };
  /** Round 10 (K2): the rooms whose saved capacity the files disagree with (Upload's notice); missing on an older
   *  engine's answer. */
  roomDrift?: RoomDrift[];
  /** 2026-11-05: where `rooms` came from: the Room capacity workbook in the slot, the workspace's rooms on file sent
   *  as `roomSheet`, or neither (""). Missing on an older engine's answer. */
  roomsSource?: "workbook" | "on_file" | "";
  /** 2026-11-20: the exemptions cells the build does not use until Erin answers on Upload (sheet-questions.ts
   *  fromConvert reads them; the cells' text is shown from here only and never stored). Missing on an older engine. */
  sheetQuestions?: unknown[];
  /** 2026-11-20 (the build plan 4): the preferences the build may use (only those), a note per row read (why a row is
   *  not used; shown on Upload, never stored), the tabs read and the tabs whose columns could not be used. Missing on
   *  an older engine's answer. */
  preferences?: Record<string, string[]>;
  preferenceNotes?: import("./preferences").PreferenceNote[];
  preferenceTabs?: string[];
  preferenceTabsNotRead?: { sheet: string; why: string }[];
}
/** One row of a stored schedule: who, which course, which section. */
export type ScheduleRow = [andrewId: string, course: string, sectionKey: string];

/** Ask's Room capacity workbook (2026-10-30): one file read by the engine, nothing written, no file handed back. */
export interface RoomSheetRequest {
  file: FileSpec;
}
export interface RoomSheetResult {
  rooms: { room: string; seats: number }[];
  errors: string[];
  warnings: string[];
}
export interface SchoolSynthRequest {
  students?: number;
}
export interface SchoolSynthResult {
  ok: boolean;
  files: Record<string, { name: string; contentType: string; data: string }>;
  note: string;
}
export interface EngineOps {
  ping: { req: object; res: { ok: true } };
  validate: { req: ValidateRequest; res: ValidateResult };
  schedule: { req: ScheduleRequest; res: ScheduleResult };
  report: { req: ReportRequest; res: ReportResult };
  preview_move: { req: PreviewMoveRequest; res: PreviewMoveResult };
  apply_move: { req: ApplyMoveRequest; res: ApplyMoveResult };
  reimport: { req: ReimportRequest; res: ReimportResult };
  export: { req: ExportRequest; res: ExportResult };
  diff: { req: DiffRequest; res: DiffResult };
  school_bundle: { req: SchoolBundleRequest; res: SchoolBundleResult };
  school_synth: { req: SchoolSynthRequest; res: SchoolSynthResult };
  room_sheet: { req: RoomSheetRequest; res: RoomSheetResult };
  room_check: { req: RoomCheckRequest; res: RoomCheckResult };
  check: { req: CheckRequest | WithdrawalPreviewRequest; res: CheckResult | WithdrawalPreview };
}
export type EngineOp = keyof EngineOps;

// ---------- Next routes: documents ----------
export type WorkspaceRole = "owner" | "admin" | "editor";
export interface Workspace {
  id: string;
  name: string;
  ownerEmail: string;
  role: WorkspaceRole;
  createdAt: string;
}
export interface WorkspaceMember {
  email: string;
  role: WorkspaceRole;
  invitedBy: string;
  createdAt: string;
}
export interface Me {
  email: string;
  role: Role | null;
  realDataApproved: boolean;
  workspaces: Workspace[];
  currentWorkspaceId: string | null;
  assistantAskEnabled: boolean;
  staff: StaffPerson[];
  /** role "advisor": what they were granted (terms come from GET /api/advisor). */
  advisor?: AdvisorMe | null;
  /** role null because the advisor row's end date passed: the browser shows "Your advisor access ended on …". */
  advisorExpiredAt?: string | null;
  /** role null and an advisor row of this address was removed (newest `advisor_remove` in access_log; full GET only):
   *  sign-in shows "Your advisor access was removed on …" instead of "hasn't been added yet". */
  advisorRemovedAt?: string | null;
  /** Round 5 sharing permissions (permissions.ts), on the lite answer too, so an open tab follows a change at once:
   *  edit controls and download buttons appear or vanish without a reload. */
  canEdit: boolean;
  canDownload: boolean;
  /** Round 6: the App owner (system/owner), with every super admin power plus the owner-only ones. */
  owner: boolean;
  /** Round 9: a super admin the App owner made a co-owner (at most 2): the owner-only powers except handing the app
   *  over. Missing on answers from before round 9 (= false). */
  coOwner?: boolean;
  /** Round 10 (F2): the platform operator (PLATFORM_OPERATOR_EMAIL, a server setting): a super admin of every
   *  workspace with the owner powers, but never the App owner (no handover, no choosing co-owners). Missing = false. */
  operator?: boolean;
  /** A pending ownership transfer, shown ONLY to the owner and the recipient (null for everyone else). Times are the
   *  server's; the browser shows a countdown from `effectiveAt` corrected by `serverNow` and decides nothing. */
  ownerTransfer: { id: string; from: string; to: string; effectiveAt: string; serverNow: string } | null;
  /** The caller's address as the server sees it ("local" under the emulators, null when unknown): the watermark. */
  clientIp: string | null;
  /** The server's clock at this answer (ISO), for countdowns and timers; never trusted the other way round. */
  serverNow: string;
  /** role null with a reason the lock screen shows (round 6): the former owner after a transfer, or the owner's
   *  address signed in from a re-created Google account; round 10 (F2): the platform operator's address signed in
   *  from another Google account than the pinned one. */
  accessCode: "ownership_transferred" | "owner_mismatch" | "operator_mismatch" | null;
  /** accessCode "ownership_transferred": where ownership went, and when (ISO). */
  ownershipMovedTo: { email: string; effectiveAt: string } | null;
  /** Round 11: false only on the full call for a staff member who hasn't finished or dismissed the walkthrough
   *  (src/lib/tour.ts TOUR_VERSION). Missing or true = don't open it. */
  tourDone?: boolean;
}
export interface StaffPerson {
  email: string;
  name: string | null;
  role: Role;
}
export interface AccessPerson extends StaffPerson {
  email: string; // lower case; also the access/{email} doc id
  role: Role;
  /** Effective "Allow download/export" (round 5): a row without the field (written before) counts as on. */
  download: boolean;
  /** Round 9: a super admin row the App owner made a co-owner (missing = false). */
  coOwner?: boolean;
  addedBy: string;
  addedAt: string;
  updatedBy: string;
  updatedAt: string;
}
export type AccessAction = "add" | "update" | "remove";
/** access_log entries about advisors (brief 4): grants, extensions, removals, expiries and sign-ins. Round 9 (QA A1):
 *  a Can-edit advisor's direct edit, its revert, and a change applied from Ask, written with the change itself. */
export type AdvisorLogAction =
  | "advisor_add"
  | "advisor_extend"
  | "advisor_remove"
  | "advisor_expired"
  | "advisor_signin"
  | "advisor_edit"
  | "advisor_revert"
  | "advisor_ask_change";
/** access_log entries about an App ownership transfer (round 6.1): started by the owner, cancelled (by the owner, or
 *  by the system when the waiting time ends, 48 hours since round 9, if the recipient was no longer eligible or
 *  ownership had changed), completed.
 *  Written by src/lib/owner.ts in the transfer's own transaction; `email` is the recipient, `actor` the owner's
 *  address or "system"; role and previousRole are null; the details are in `transfer`. */
export type OwnershipLogAction = "ownership_transfer_started" | "ownership_transfer_cancelled" | "ownership_transfer_completed";
/** access_log entries about co-owners (round 9): the App owner marked a super admin as a co-owner, or cleared it. */
export type CoOwnerLogAction = "co_owner_added" | "co_owner_removed";
export interface AccessLogEntry {
  id: string;
  ts: string;
  actor: string;
  /** sessions_revoked (round 4b): the person was signed out everywhere after a remove or a downgrade.
   *  permissions_changed (round 5): Access (edit / read) or "Allow download/export" changed, before and after below.
   *  ask_prefs_cleared (round 5): the person cleared what Ask remembers about them. */
  action: AccessAction | AdvisorLogAction | OwnershipLogAction | CoOwnerLogAction | "sessions_revoked" | "permissions_changed" | "ask_prefs_cleared";
  email: string;
  role: Role | null; // null after a remove
  previousRole: Role | null; // null after an add
  /** ownership_transfer_* entries (round 6.1): the two addresses, the effective time (ISO), who cancelled it (the
   *  owner's address, or "system:recipient_ineligible" | "system:owner_changed") and the transfer's id. No uid. */
  transfer?: { from: string; to: string; effectiveAt: string; cancelledBy?: string; transferId?: string };
  /** sessions_revoked entries: why, and what Firebase answered ("no user": never signed in, nothing to revoke).
   *  Round 6: "signed_out" (Access › Sign out everywhere), "ownership_transferred" (the former App owner). */
  reason?: "removed" | "advisor_removed" | "downgraded" | "signed_out" | "ownership_transferred";
  result?: "revoked" | "no user" | "failed";
  name?: string | null;
  previousName?: string | null;
  /** advisor_* entries: the scope and dates involved. */
  programs?: string[];
  terms?: string[];
  newestTermOnly?: boolean;
  expiresAt?: string | null;
  previousExpiresAt?: string | null;
  /** permissions_changed and advisor_add / staff add entries (round 5): the two sharing settings, before and after. */
  access?: "edit" | "read";
  previousAccess?: "edit" | "read" | null;
  download?: boolean;
  previousDownload?: boolean | null;
  /** Round 9: advisor_edit / advisor_revert / advisor_ask_change entries: how many rows the change moved. */
  count?: number;
  /** Round 9: a super admin's demotion or removal was confirmed first; the row was (or still is) a co-owner. */
  confirmed?: boolean;
  coOwner?: boolean;
  /** Round 10 (A6): an advisor's add, extend or permissions entry records "every term once it's final" (and what it was). */
  autoPublished?: boolean;
  previousAutoPublished?: boolean;
}
export interface ArchiveFile {
  id: string;
  year: number;
  program: string;
  filename: string;
  contentType: string;
  size: number;
  source: "run" | "export" | "upload" | "manual";
  kind: string;
  termId: string;
  runId: string;
  /** Round 10 (F5): the version of `runId` the file was made from ("Run #3 v5" in its stamp); missing on files filed
   *  before round 10 and on uploads. */
  versionId?: string | null;
  versionNumber?: number | null;
  workspaceId: string;
  storagePath: string;
  backend: "storage" | "firestore";
  latest: boolean;
  deleted: boolean;
  termStatus: string;
  createdBy: string;
  createdAt: string;
  /** Round 2 audit (2026-10-31): sha256 of the stored bytes, computed by the server (missing on older files). */
  sha256?: string;
  /** Round 2 audit: set only on a workbook the server generated itself (archive.ts AdvisorProvenance); null otherwise. */
  generated?: {
    workspaceId: string;
    termId: string;
    runId: string;
    runNumber: number;
    versionId: string;
    versionNumber: number;
    /** Round 2 review (2026-10-31): the run's status and practice flag when generated (the cover stamp and the name). */
    runStatus: string;
    practice: boolean;
    program: string;
    kind: string;
    generator: string;
    sha256: string;
    /** PR 4a.1: the Rooms page's seats the copy was made with (rooms.ts runSeats' key; "" or missing: the run's own),
     *  so a room lowered since makes a new copy instead of answering with this one (findGeneratedCopy) */
    seatsKey?: string;
  } | null;
}
/** A Build/Export/Upload that could not be stored under Files. Shown until a later save of the same file succeeds. */
export interface ArchiveFailure {
  id: string;
  year: number;
  program: string;
  filename: string;
  source: ArchiveFile["source"];
  kind: string;
  termId: string;
  runId: string;
  workspaceId: string;
  reason: string;
  createdBy: string;
  createdAt: string;
  /** 2026-11-05: recorded at the day's activity limit, when the chain refused every entry: the gap doc alone, so the
   *  missing file is on record; the chain holds no `workspace.file_failed` entry for it. */
  unlogged?: boolean;
}
/** 2026-11-14: what "Dismiss all for this term" did (DELETE /api/files/failures?termId=, archive.ts
 *  dismissTermFilingGaps): the gaps and overdue pending records it removed, and whether more are still on record. */
export interface TermGapsDismissed {
  termId: string;
  gaps: number;
  pending: number;
  more: boolean;
}
/** 2026-11-05: one output of a run the browser still has to file (the server records every expected output when the
 *  run is created or marked final; the filing deletes it). `overdue`: past the filing's deadline, so it is shown as a
 *  gap ("the filing did not finish") with "File this run's outputs now"; before that, a filing in progress. */
export interface ArchivePending {
  id: string;
  workspaceId: string;
  termId: string;
  runId: string;
  versionId: string;
  year: number;
  kind: string;
  program: string;
  final: boolean;
  source: "run";
  createdBy: string;
  createdAt: string;
  deadlineAt: string;
  overdue: boolean;
}

/** GET /api/access (and every POST). `owner` is the App owner line (round 6: not a row; can't be edited here). */
export interface AccessList {
  owner: { email: string; since: string; pendingTo: string | null } | null;
  people: AccessPerson[];
  log: AccessLogEntry[]; // newest first, at most 200
  /** GET /api/access (round 10, O2): whether a platform operator is configured (a server setting; never its address). */
  operatorConfigured?: boolean;
}
/** GET /api/access/review (security T1.2): one row per person who can sign in, or whose stored row says so. Copied
 *  field by field from the rows (src/lib/access-review.ts): no uid, token, key or fingerprint. */
export interface AccessReviewRow {
  kind: "owner" | "staff" | "advisor";
  email: string;
  name: string | null;
  /** "App owner", "Super admin", "Admin", "Editor", "Viewer (read only)", "Advisor", or the stored value of an odd row. */
  role: string;
  /** Round 9 (QA S2): what sign-in grants today; "none" for a row it never honours (ended, non-.edu, unknown role). */
  access: "edit" | "read" | "none";
  download: boolean;
  /** An advisor's program codes; [] for staff and the owner (every program of the workspaces they belong to). */
  programs: string[];
  /** An advisor's terms by name ("Newest term only" when so); [] for staff and the owner. */
  terms: string[];
  addedBy: string;
  addedAt: string | null;
  changedBy: string;
  changedAt: string | null;
  /** An advisor's end date (ISO); null for staff and the owner, whose access has none. */
  endsAt: string | null;
  /** "active"; "ended" (an advisor past the end date); "not counted" (a row the server never honours: not a .edu
   *  address, a role the app doesn't know, or an id sign-in never reads, such as one with capital letters). */
  status: "active" | "ended" | "not counted";
  /** The latest sign-in known: Firebase Auth's record, or an advisor row's own stamp when later. */
  lastSignInAt: string | null;
  /** "recorded"; "never" (no Firebase account yet); "unknown" (the Auth lookup failed and no stamp is on the row). */
  lastSignIn: "recorded" | "never" | "unknown";
}
export interface AccessReviewCounts {
  rows: number;
  /** Access rows the code couldn't read at all: left out of `rows`, never shown (security T1.2). */
  notRead: number;
  owner: number;
  staff: number;
  advisors: number;
  superadmins: number;
  admins: number;
  editors: number;
  viewers: number;
  active: number;
  ended: number;
  notCounted: number;
  neverSignedIn: number;
  signInUnknown: number;
}
export interface AccessReview {
  generatedAt: string;
  generatedBy: string;
  counts: AccessReviewCounts;
  rows: AccessReviewRow[];
  /** "Rows not read: N. …" when rows were left out (the CSV's last line), else null. */
  note: string | null;
  /** GET /api/access/review (round 10, O2): a configured platform operator, on one line of its own (never its address). */
  operatorConfigured?: boolean;
}
export interface SavedMapping {
  name: string;
  kind: FileKind;
  mapping: ColumnMapping;
  savedBy: string;
  savedAt: string;
}
export interface Term {
  id: string;
  name: string;
  year: number;
  season: Season;
  status: TermStatus;
  workspaceId: string;
  dataMode: DataMode;
  programsInScope: string[]; // [] = all
  programs: Program[];
  /** Program → advisor emails; survives dataset re-upload and is used by Export. */
  advisorEmails?: Record<string, string>;
  /** Round 9: core-unit targets set in the app, program → units; a value here wins over the programs file's. */
  unitTargets?: Record<string, number>;
  /** Round 9: this term's own email To/CC per program (Export › Program files to send), saved as typed. */
  programRecipients?: Record<string, ProgramRecipients>;
  /** Round 10 (K4): a section's Max Enrollment set in the app, by section key ("90-801 A1"); kept across re-uploads.
   *  The build's limit is the smaller of this and the room's seats. */
  sectionMax?: Record<string, SectionMax>;
  /** Round 11: a section moved to another room in the app, by section key; kept across re-uploads, never copied to a
   *  new term. Applied before the section maxes and the room capacities at every build (rooms.ts withSectionRoom). */
  sectionRoom?: Record<string, SectionRoom>;
  /** 2026-11-20 (the owner, either-or defaults and exemptions): the saved answer, per program AND either-or cell, to
   *  "a student marked exempt from one course of this cell: exempt from all of them ("whole"), or just the named course
   *  ("first_only", moved to one of the others)?", keyed by final-check.ts exemptRuleKey ("MSISPM|90-707;90-711;
   *  90-777"). Saved for this account and term (exempt-rule.ts), kept across re-uploads, and editable under
   *  Policies on the Build page. A cell the Curriculum map changes has a new key,
   *  so its old answer no longer applies and the build asks again; an old key stays stored and never applies to another
   *  cell. Applied to the dataset at every build (build-choices.ts datasetForBuild -> Dataset.exemptRules, which the
   *  engine reads). Missing until answered: a multi-course exemption then waives the whole requirement, as before
   *  2026-11-20. Twin value words: final-check.ts EXEMPT_WHOLE / EXEMPT_FIRST_ONLY. */
  exemptRules?: Record<string, string>;
  /** This account's approved defaults for the workspace, attached to the detailed term read. Its term answers take precedence. */
  approvedExemptionRules?: ApprovedExemptionRules;
  /** PR 4b-1: Erin's room decisions (accepted room recommendations), by decision id (room-decisions.ts roomDecisionId);
   *  at most ROOM_DECISIONS_MAX, kept across re-uploads (one that no longer matches the files is reported and not
   *  applied), never copied to a new term. Every build gives them to the engine, which applies the ones that still fit. */
  roomDecisions?: Record<string, RoomDecision>;
  /** Round 10 (K3): the term these settings were copied from when it was created, and which ones (until edited). */
  copiedFrom?: { termId: string; name: string; fields: CopiedTermField[] };
  /** HMAC-SHA256 hex of the term secret (never the plaintext). Used to reject a mistyped secret. */
  secretVerifier?: string;
  createdBy: string;
  createdAt: string;
  headRunId: string | null;
  latestDatasetId: string | null;
  runCounter: number;
  settingsDefaults: Partial<Settings>;
  savedMappings: SavedMapping[];
  /** The one FINAL run of the term (null / missing = none). Program files and emails come from it when set. */
  finalRunId?: string | null;
  /** A past year added for its records (History › Add a past year): its schedule is stored from the Master sheet's
   *  Students tab, not built. Missing on older terms (= false). */
  past?: boolean;
  deletedBy: string | null;
  deletedAt: string | null;
  /** Round 9: the status a deleted term had, so History's Restore puts it back (missing on terms deleted before). */
  previousStatus?: Exclude<TermStatus, "deleted">;
  restoredBy?: string | null;
  restoredAt?: string | null;
  /** A permanent delete's running count (purge.ts), on a deleted term it has started on; such a term can't be restored
   *  (round 9 review), so History offers no Restore for it. */
  purge?: { deleted: number; chunks: number } | null;
}
/** A term as a name to resolve ("Fall 2025" in a question): no head run, no settings (store.ts listTermRefs). */
export interface TermRef {
  id: string;
  name: string;
  season: Season;
  year: number;
  status: TermStatus;
}
export interface VersionRef {
  runId: string;
  versionId: string;
}
export interface Run {
  id: string;
  number: number;
  kind: RunKind;
  status: RunStatus;
  datasetId: string;
  settings: Settings;
  programs: string[];
  practice: boolean;
  label: string;
  /** Round 8: a first build that kept the Master sheet's section letters as locked placements, with its counts. */
  seededFromMaster?: { kept: number; unknown: number; notInDataset: number };
  /** 2026-11-09 to PR 4b-1: the meetings an engine run of that time moved to a free room on its own (a restore of it
   *  still accepts those rooms: the legacy allowance, run-rooms.ts), and the rooms a run left past their seats, as data
   *  (the warnings say the same in words). Missing on other runs. */
  roomMoves?: RoomMove[];
  roomFlags?: RoomFlag[];
  /** PR 4b-1: the server's record of the room decisions the run was built on (Term.roomDecisions as they were, the
   *  ones its dataset uses): the only room changes the room gate accepts on it (run-rooms.ts); a restore copies it. */
  roomDecisions?: RoomDecision[];
  /** EGM review (2026-11-11): every student the build's fire limit took out of a room past its seats (transferred and
   *  locked, or left unplaced), checked against the run's rows (store.ts createRun); Results, the Dashboard and Needs
   *  attention list them all. Missing on other runs. */
  fireLimit?: FireOut[];
  createdBy: string;
  createdAt: string;
  timingMs: number | null;
  /** Round 10 (L1): the build stopped at the engine's time limit, and in which stage (null or missing: it finished). */
  stoppedEarly?: StoppedEarly | null;
  summary: Summary; // mirrors the head version
  warnings: string[];
  headVersionId: string;
  versionCounter: number;
  source: VersionRef | null;
  finalizedBy: string | null;
  finalizedAt: string | null;
  /** 2026-11-09: true when the run records Master-sheet locks (the rows themselves stay on the server); absent for a
   *  reimport, a baseline, or a run saved before they were recorded. The Dashboard says "from Master-sheet placements"
   *  only then. */
  masterLocked?: true;
}
export interface VersionChange {
  student: string;
  course: string;
  from: string | null;
  to: string | null;
  alsoDrop?: string;
  alsoFrom?: string | null;
  /** A manual save that kept a time conflict. Stored on older versions (Review's "Save anyway", gone 2026-11-05 by
   *  the owner's rule); the API still reads it (docs/API_CONTRACT.md), no page sends it. */
  conflictOverride?: boolean;
  conflictsWith?: string | null;
  kind?: string;
}
export interface Version {
  id: string;
  number: number;
  parentVersionId: string | null;
  kind: VersionKind;
  actor: string;
  createdAt: string;
  reason: string;
  summary: Summary;
  diffCounts: DiffCounts;
  change: VersionChange | null;
  /** Ask batch rows (MOVE/DROP/…) so History can list each change. */
  changes?: VersionChange[];
  /** Round 5: an advisor's direct edit ("advisor") or a change applied from an Ask proposal ("ask"). */
  via?: "advisor" | "ask";
  /** Round 8: the Ask plan a batch applied (its id, the request as typed, the intents), so it can be undone later. */
  plan?: AskPlanRecord;
  /** Round 5: a revert of an older own change (My changes, Ask's Undo) names the version it reverted. */
  revertOf?: string;
  /** Round 10 (A9): an advisor's change request an admin approved on the FINAL run, saved on it (the run stays final). */
  amendsFinal?: boolean;
  fromVersionId: string | null;
  undoTargetId: string | null; // null -> Undo disabled when this version is head
  /** 2026-11-09 (lock-origin.ts): how each locked row that is NOT a Master-sheet lock got its lock, by "aid|course"
   *  ("hand", "ask", "approval", "advisor", "reimport", "rebuild"); a row locked at its Master section reads "master" from the
   *  run's own record. Absent on a version saved before origins were recorded. */
  lockOrigins?: Record<string, HeldLockOrigin>;
  /** 2026-11-20 (the owner; room-keep.ts): the locked rows a person saved with their room confirmed past its seats, by
   *  "aid|course" -> the section the confirm covered. A build keeps such a row in a room past its seats while it stays
   *  locked there; every other non-Master lock in such a room is moved by the fire limit. Written by the server only
   *  (nextRoomConfirmed), carried by every save while the row stays put. Absent when empty, and on a version saved
   *  before 2026-11-20. */
  roomConfirmedAt?: Record<string, string>;
  /** Exact student and course-set keys for staff-confirmed requirement drops on this version. */
  confirmedRequirementDrops?: string[];
}
export interface InputMeta {
  filename: string;
  sha256: string;
  rows: number;
  columns: string[];
  mapping: ColumnMapping;
  mappingName: string | null;
  droppedColumns: string[];
  /** The filed original under Files this input came from (archives/{id}), when Convert filed it. */
  fileId?: string;
  /** The filed workbook the input was derived from (the Master sheet for students and exemptions, the Conflict Sheets
   *  for sections, the Curriculum map for programs). */
  sourceFileId?: string;
  /** The program-code mapping confirmed on Upload (raw track → program), kept with the students input (round 8). */
  programMap?: Record<string, string>;
}
export interface DatasetMeta {
  id: string;
  importReport: { errors: Issue[]; warnings: Issue[] };
  inputs: Partial<Record<FileKind, InputMeta>>;
  uploadedBy: string;
  uploadedAt: string;
  /** Built from a checked dataset plus the course picks (never the term's latest), and which dataset it came from. */
  derived?: boolean;
  baseDatasetId?: string;
  /** Original upload record, when this roster has confirmed withdrawals. */
  sourceUploadId?: string;
}
/** `GET …/datasets/{id}`: the meta with its tables and, since 2026-11-06 (the Builder's live QA, Set B), the Master
 *  sheet's section cells stored with the upload (`masterSeed`, absent or empty when none), so a first build from any
 *  page locks them, not only Upload's own Build schedule. */
export interface DatasetFull extends DatasetMeta {
  dataset: Dataset;
  masterSeed?: ScheduleRow[];
}
export type AuditAction =
  | "term_created"
  | "term_archived"
  | "term_deleted"
  | "term_restored" // round 9: History › Deleted terms › Restore
  | "dataset_uploaded"
  | "mapping_saved"
  | "choices_synced"
  | "choice_set"
  | "choice_undone"
  // 2026-11-20: the questions about the exemptions sheet (sheet-questions.ts)
  | "sheet_questions_synced"
  | "sheet_answer_set"
  | "sheet_answer_undone"
  | "run_created"
  | "move"
  | "drop"
  | "add"
  | "swap"
  | "override"
  | "lock"
  | "unlock"
  | "undo"
  | "batch"
  | "run_finalized"
  | "run_unfinalized"
  | "run_labelled"
  | "restore"
  | "export"
  | "copy_ids"
  | "acknowledge"
  | "mark_sent"
  // advisors (brief 4): server-recorded
  | "advisor_view"
  | "advisor_asked"
  | "change_requested"
  | "change_withdrawn"
  | "change_approved"
  | "change_rejected"
  // round 5: direct edits and Ask Auto (server-recorded, in the staff audit so they show in History)
  | "advisor_edit"
  | "advisor_edit_reverted"
  | "ask_change_applied"
  | "ask_change_undone"
  // round 10 (K5): settings edits, each written with the change itself, and nothing for a save that changes nothing
  | "room_capacity_changed"
  | "term_settings_changed"
  | "section_max_changed"
  // round 11: a section moved to another room (Rooms › Sections)
  | "section_room_changed"
  // 2026-11-05 (the owner's upload lifecycle rule): a room taken off the workspace's rooms on file (Rooms › Remove)
  | "room_removed"
  // PR 4b-1: a room recommendation accepted (one row per meeting), or a decision revoked (or reopened with one it
  // depended on)
  | "room_decision_accepted"
  | "room_decision_revoked";
export interface AuditEvent {
  id: string;
  ts: string;
  actor: string;
  action: AuditAction;
  runId: string | null;
  versionId: string | null;
  student: string | null;
  course: string | null;
  from: string | null;
  to: string | null;
  reason: string | null;
  meta: Record<string, unknown>;
}

// ---------- Next routes: bodies and responses ----------
export interface CreateTermBody {
  season: Season;
  year: number;
  name?: string;
  dataMode: DataMode;
  programsInScope?: string[];
  copyFromTermId?: string;
  workspaceId?: string;
  /** A past year added for its records (default false). */
  past?: boolean;
  /** Round 10 (K3): also copy the source term's section maxes (Rooms › Sections). Off unless ticked: section letters
   *  change between terms. Unit targets and this term's email To/CC are always copied with the other settings. */
  copySectionMax?: boolean;
}
export type PatchTermBody =
  | { status: "archived" }
  | { status: "deleted"; confirmName: string }
  | { advisorEmails: Record<string, string> }
  | { secretVerifier: string }
  // round 9 (autosave): Build settings for the next build, merged by key; per-program unit targets and this term's own
  // To/CC, merged by program (null clears a program)
  | { settingsDefaults: Partial<Settings> }
  | { unitTargets: Record<string, number | null> }
  | { programRecipients: Record<string, ProgramRecipients | null> }
  // 2026-11-20 (the owner, either-or exemptions): the saved exempt answer per program and either-or cell, by
  // exemptRuleKey ("whole" | "first_only"; null clears a cell), merged by key like the unit targets (exempt-rule.ts)
  | { exemptRules: Record<string, string | null> };
export interface SaveMappingBody {
  name: string;
  kind: FileKind;
  mapping: ColumnMapping;
}
export interface CreateDatasetBody {
  dataset: Dataset;
  importReport: { errors: Issue[]; warnings: Issue[] };
  inputs: Partial<Record<FileKind, InputMeta>>;
  /** Built from the term's latest dataset plus Erin's course picks: stored for the run, never made the latest. */
  derived?: boolean;
  /** The checked dataset a derived one was built from (round 8): a build on it counts as a build on that dataset. */
  baseDatasetId?: string;
  /** 2026-11-05: present when `dataset.rooms` came from a Room capacity workbook in this convert (its file name): the
   *  server then makes those rooms the workspace's rooms on file (RoomSheet). Absent when the rooms were reused from
   *  the rooms on file, or there are none: the store is left alone. */
  roomSheet?: { filename: string };
  /** 2026-11-06 (the Builder's live QA, Set B): the Students tab's section cells the convert read (ScheduleRow each),
   *  stored gzipped with the checked dataset and read back by `GET …/datasets/{id}` as `masterSeed`, so a first build
   *  from the Build page or the Dashboard locks them like Upload's own Build schedule. At most MASTER_SEED_MAX rows. A
   *  derived dataset (the picks written in) carries its base dataset's seed when the body has none. */
  masterSeed?: ScheduleRow[];
}
export interface CreateRunBody {
  kind: "engine" | "reimport" | "baseline";
  status?: "draft" | "test";
  datasetId: string;
  settings: Settings;
  programs: string[];
  label?: string;
  baseRunId: string | null;
  source?: VersionRef | null;
  assignments: Assignment[];
  unplaced: Unplaced[];
  summary: Summary;
  timingMs?: number;
  /** Round 10 (L1): the engine's `stoppedEarly`, stored on the run and in the activity record. */
  stoppedEarly?: StoppedEarly | null;
  warnings?: string[];
  acknowledgedWarnings?: string[];
  reimport?: { filename: string; applied: number; rejected: number };
  /** Round 8: a first build that kept the Master sheet's section letters as locked placements, with its counts. */
  seededFromMaster?: { kept: number; unknown: number; notInDataset: number };
  /** The rooms the engine left past their seats (ScheduleResult.roomFlags), engine runs only. */
  roomFlags?: RoomFlag[];
  /** PR 4b-1: the ids of the term's room decisions the engine applied (ScheduleResult.roomDecisions "applies"): the
   *  server records them on the run from the term's own copy, read inside its transaction. Engine runs only. */
  roomDecisions?: string[];
  /** EGM review: the fire limit's students (ScheduleResult.fireLimit), every one; engine runs only. */
  fireLimit?: FireOut[];
  // `allowConflicts` (the Build dialog's "Save anyway", gone 2026-11-05 by the Builder's decision 1) is no longer read:
  // an engine run with a Monday-to-Thursday clash is refused whatever the body says; a baseline run keeps its own.
}
/** status "draft" = undo Mark final (admin or super admin only). */
/** 2026-11-20 (the build plan 3.6): `confirmSecondAlternative` names the students in two courses of one requirement the
 *  person was shown at Mark final, each "aid|90-711+90-777" (validator.ts secondAlternativePairs). A confirm, never a
 *  block. */
export type PatchRunBody = { label?: string; status?: "final"; baseVersionId?: string; confirmOverRoom?: OverRoomConfirm; confirmSecondAlternative?: string[] } | { status: "draft" };
/** 2026-11-19 (build plan 8.2): Mark final with a room past its seats names each such room the person was shown, by
 *  its label and the numbers shown ("HBH 1206 · 95-796 D1 + 95-896 A 96/60": over-max.ts roomAcceptKey, the ones the
 *  server's own "over_room" question named as `pushed`). Its own field, never `confirmOverCapacity`. A bare `true`
 *  or a label without its numbers confirms nothing. 2026-11-20: a person's own save that grows a room past its seats
 *  (a hand edit or batch, an undo, a restore, Ask's Apply and Ask's undo) is asked and answered the same way, with
 *  the numbers the room would have after the save (validator.ts roomPushKey). */
export type OverRoomConfirm = string[];
/** move/drop: the engine's new state, checked by Next against the base (only the named pair may change; the stored
 *  from/to are Next's). lock/unlock: Next builds the new state from the base itself. */
/** Round 2 review (2026-10-31, policy G): a confirmation to go over a max covers only what was shown: the
 *  PushedSection keys the person confirmed (the ones the server's own "over_capacity" refusal named as `pushed`); any
 *  other section or room the save pushes past its limit is refused (code "over_capacity", naming it). 2026-11-05: a
 *  bare `true` confirms nothing (it waived rooms and sections nobody had seen). */
export type OverCapacityConfirm = string[];
/** 2026-11-09: a save that moves, drops, swaps, overrides or unlocks a Master-sheet placement names each such pair
 *  ("aid|course", the ones the server's own "master_lock" refusal named as `pushed`) once the person confirmed it. */
export type MasterLockConfirm = string[];
export type CreateVersionBody =
  | {
      kind: "move" | "drop" | "add" | "swap" | "override";
      baseVersionId: string;
      reason: string;
      assignments: Assignment[];
      unplaced: Unplaced[];
      summary: Summary;
      change: VersionChange;
      /** Required when the change puts a section over its max; the server refuses it otherwise. Round 2 review
       *  (2026-10-31): the keys of the sections (and rooms) the person was shown (OverCapacityConfirm). */
      confirmOverCapacity?: OverCapacityConfirm;
      /** 2026-11-20: the rooms this change fills past their seats, as the server's "over_room" question named them. */
      confirmOverRoom?: OverRoomConfirm;
      confirmMasterLocks?: MasterLockConfirm;
    }
  | { kind: "lock" | "unlock"; baseVersionId: string; reason: string; change: { student: string; course: string }; confirmMasterLocks?: MasterLockConfirm }
  | { kind: "restore"; baseVersionId: string; fromVersionId: string; reason?: string; confirmOverRoom?: OverRoomConfirm }
  | { kind: "undo"; baseVersionId: string; reason?: string; confirmOverRoom?: OverRoomConfirm }
  | {
      kind: "batch";
      baseVersionId: string;
      reason: string;
      actions: unknown[];
      confirmRequirementDrops?: true;
      confirmOverCapacity?: OverCapacityConfirm;
      confirmOverRoom?: OverRoomConfirm;
      confirmMasterLocks?: MasterLockConfirm;
      citations?: string[];
      /** Round 8: a plan applied from Ask says so and carries the plan, so it can be undone later (`askUndo`). */
      via?: "ask";
      plan?: AskPlanRecord;
    };
/** The Ask plan a batch version applied: enough to show "What Ask did" and to undo it later. */
export interface AskPlanRecord {
  id: string;
  request: string;
  intents: unknown[];
}
/** One row of "What Ask did" (GET /api/terms/{t}/changes): an Ask apply or the undo of one, on the term's head run. */
export interface AskHistoryItem {
  id: string;
  number: number;
  createdAt: string;
  actor: string;
  request: string;
  rows: number;
  kind: "apply" | "undo";
  /** The version that undid this apply, when one did. */
  undoneBy: string | null;
  revertible: boolean;
}
/** POST /api/terms/{t}/changes/revert on an Ask version: what came back and what was left as it is. */
export interface AskUndoResult {
  runId: string;
  versionId: string;
  versionNumber: number;
  parentVersionId: string | null;
  reverted: number;
  alreadyBack: number;
  left: { student: string; course: string; reason: string }[];
}
export interface RestoreRunBody {
  baseRunId: string | null;
  reason?: string;
  /** Round 10 (V3): a new draft from this version of the run (it must belong to the run); missing = the head. */
  fromVersionId?: string;
  /** 2026-11-20: the rooms the restored rows fill past their seats, as the server's "over_room" question named them. */
  confirmOverRoom?: OverRoomConfirm;
}
export type PostAuditBody = VersionRef &
  (
    | { action: "export"; file: AuditFile }
    | { action: "copy_ids"; sectionKey: string }
    /** `item`: a pre-flight check (the Exports page) or a problem pattern's id (the problem tables), accepted for the run. */
    | { action: "acknowledge"; item: PreflightCheckId | ProblemId }
    | { action: "mark_sent"; program: string }
  );

/** Staff rows: role viewer = "Read only"; `download` = "Allow download/export" (on unless unticked). Round 10 (O1): Add
 *  takes any staff role; adding a super admin is sent again with `confirm: true` after the page asked (409
 *  "confirm_required" until then). */
export type AccessBody =
  | { action: "add"; email: string; role: StaffRole; name?: string; download?: boolean; confirm?: boolean }
  /** `role` may be left out when `download` is sent (round 5): the stored role is kept. */
  /** `confirm` (round 9): demoting or removing a super admin (or a co-owner) is sent again with `confirm: true` after
   *  the page asked; without it the server answers 409 "confirm_required". */
  | { action: "update"; email: string; role?: Role; name?: string; download?: boolean; confirm?: boolean }
  | { action: "remove"; email: string; confirm?: boolean };
/** POST /api/owner/co-owners (round 9, the App owner only, fresh sign-in): mark a super admin as a co-owner, or clear it. */
export interface CoOwnerBody {
  email: string;
  coOwner: boolean;
}

export type TermWithHead = Term & { headRun: Run | null };
/** GET …/audit: server events (newest 10,000) and browser-recorded ones (newest 2,000), newest first. */
export interface AuditList {
  events: AuditEvent[];
  truncated: boolean; // a cap was hit; older events are kept in Firestore
  /** PR Q: where the next `?since=` starts (every event committed before it is in this answer). */
  asOf?: string;
  /** PR Q: GET …/audit/scoped?today=1 only: the advisors' schedule changes of this New York day (the day's counter). */
  advisorEditsToday?: number;
}
export interface VersionData {
  version: Version;
  assignments: Assignment[];
  unplaced: Unplaced[];
}
export interface CompareSide extends VersionRef {
  runNumber: number;
  versionNumber: number;
  label: string;
  summary: Summary;
}
export interface CompareResult {
  a: CompareSide;
  b: CompareSide;
  changes: Change[];
  counts: DiffCounts & { studentsChanged: number; studentsLostCourse: number; keptLocks: number };
}

// ---------- round 10 (stream V): the term's log and the change-log workbook ----------
/** One run in the term's log: what it is, where it came from, and its head; no assignments. */
export type TermLogRun = Pick<
  Run,
  "id" | "number" | "kind" | "status" | "label" | "createdBy" | "createdAt" | "timingMs" | "stoppedEarly" | "headVersionId" | "versionCounter" | "source" | "finalizedBy" | "finalizedAt"
>;
/** One version in the term's log: its metadata and parent link (a run's v1 links back through the run's `source`). */
export interface TermLogVersion
  extends Pick<Version, "id" | "number" | "parentVersionId" | "kind" | "actor" | "createdAt" | "reason" | "diffCounts" | "via" | "revertOf" | "amendsFinal" | "fromVersionId"> {
  runId: string;
  runNumber: number;
}
/** GET /api/terms/{t}/log?before=&limit= (round 10, V4; staff, read only): the newest 30 runs of the term and their
 *  versions, newest first, at most `limit` (≤ 200) versions a page. `nextBefore` (an ISO time) asks for the page
 *  before; `truncated` says older runs or versions were left out. */
export interface TermLog {
  runs: TermLogRun[];
  versions: TermLogVersion[];
  truncated: boolean;
  nextBefore: string | null;
}
/** One row of the change-log workbook's Changes sheet: one student's section of one course, before and after a version. */
export interface ChangeLogRow {
  runNumber: number;
  versionNumber: number;
  versionId: string;
  kind: VersionKind;
  actor: string;
  at: string;
  student: string;
  course: string;
  from: string | null;
  to: string | null;
}
/** One file of an upload (the Uploads sheet). */
export interface ChangeLogUpload {
  datasetId: string;
  uploadedBy: string;
  uploadedAt: string;
  kind: FileKind;
  filename: string;
  rows: number;
  sha256: string;
}
/** GET /api/terms/{t}/changelog (round 10, V5; needs Allow download/export): what the browser builds change_log.xlsx
 *  from (Versions, Changes, Uploads, Settings and About sheets). The server records the export before it answers, so
 *  a refused record means no data. At most 300 versions or 12,000 change rows; `truncated` when a cap was hit. */
export interface ChangeLogData {
  term: { id: string; name: string; status: TermStatus; dataMode: DataMode };
  generatedAt: string;
  generatedBy: string;
  versions: TermLogVersion[];
  changes: ChangeLogRow[];
  uploads: ChangeLogUpload[];
  /** The settings changes (room capacity, section max, term settings), newest first. */
  settings: AuditEvent[];
  truncated: boolean;
  runs: TermLogRun[];
}

// ---------- advisors (brief 4) ----------
export type { AdvisorGrant } from "./advisors";
import type { AdvisorGrant as AdvisorGrantT } from "./advisors";
import type { ChangeKind, ChangeTarget, ScopedView } from "./advisor-scope";
export type { ChangeKind, ChangeTarget, ScopedSection, ScopedView } from "./advisor-scope";

/** One row of the Access page's Advisors table. Expired rows stay listed (audit) until removed. */
export interface AdvisorRow extends AdvisorGrantT {
  status: "active" | "expired";
  expiresInDays: number;
  expiringSoon: boolean;
  /** Names of the terms the row resolves to right now (deleted terms have dropped out). */
  termNames: string[];
  /** Granted programs that are in none of those terms' files (renamed or removed). */
  missingPrograms: string[];
}
export interface AdvisorList {
  advisors: AdvisorRow[];
  log: AccessLogEntry[]; // advisor_* entries, newest first
  /** Round 10 (A2): the workspaces the caller manages advisors in, for the Add form's picker and each row's Extend. */
  workspaces: AdvisorWorkspace[];
}
export type AdvisorBody =
  | {
      action: "add";
      email: string;
      name?: string;
      programs: string[];
      terms: string[];
      newestTermOnly: boolean;
      /** "YYYY-MM-DD" (Heinz local): the row expires at the end of that day. */
      expiresYmd: string;
      note?: string;
      /** The workspace the terms belong to (default: the caller's own). */
      workspaceId?: string;
      /** Round 5: "Read only" (the default) or "Can edit", and "Allow download/export" (off by default). */
      access?: "edit" | "read";
      download?: boolean;
      /** Round 10 (A6): also every term of the workspace once a run in it is marked final (on by default on the page). */
      autoPublished?: boolean;
    }
  | {
      action: "extend";
      email: string;
      /** A new end date, and/or more programs or terms (the scope only ever widens here; Remove and re-add narrows it). */
      expiresYmd?: string;
      programs?: string[];
      terms?: string[];
      newestTermOnly?: boolean;
    }
  | { action: "remove"; email: string }
  /** Round 5: change the two sharing settings; unlike Extend it may narrow as well as widen. */
  /** Round 5: only the settings being changed (at least one); the other stays as stored, so a dialog opened before
   *  another admin's change can't write that change back. */
  | { action: "permissions"; email: string; access?: "edit" | "read"; download?: boolean; autoPublished?: boolean };
/** POST /api/access/advisors/check: has each address active advisor access covering this program and term (the
 *  message preview)? Addresses travel in the body, never in the URL. */
export interface AdvisorCheck {
  email: string;
  edu: boolean;
  staff: boolean;
  advisor: {
    programs: string[];
    expiresAt: string;
    status: "active" | "expired";
    /** Active, and the grant covers the program and term asked about. */
    covers: boolean;
  } | null;
}
export type AdvisorCheckBody = { emails: string[]; program: string; termId: string };

export interface AdvisorTermSummary {
  id: string;
  name: string;
  year: number;
  season: Season;
  status: TermStatus;
  /** The advisor's programs that are in this term's files. */
  programs: string[];
  headRunNumber: number | null;
  final: boolean;
  /** Round 10 (A7): the advisor sees the FINAL run while staff work on a newer draft: edits are off, requests stay on. */
  revising?: boolean;
}
/** GET /api/me for an advisor. */
export interface AdvisorMe {
  programs: string[];
  expiresAt: string;
  expiresInDays: number;
  note: string | null;
  newestTermOnly: boolean;
  /** Round 10 (A6): the advisor's grant also covers every published term of their workspace (a run in it marked final). */
  autoPublished?: boolean;
}
/** GET /api/advisor: the grant plus the terms it resolves to right now. */
export interface AdvisorHome extends AdvisorMe {
  email: string;
  terms: AdvisorTermSummary[];
}

export type ChangeRequestStatus = "pending" | "approved" | "rejected" | "withdrawn";
/** terms/{t}/change_requests/{id}: an advisor's proposed section change, decided by staff on the dashboard. */
export interface ChangeRequest {
  id: string;
  status: ChangeRequestStatus;
  requester: string;
  program: string;
  student: string;
  course: string;
  from: string | null;
  to: string;
  toCourse: string;
  kind: ChangeKind;
  reason: string;
  /** What the advisor was looking at when they asked. */
  runId: string;
  versionId: string;
  seats: { load: number; capacity: number };
  createdAt: string;
  updatedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  /** The version the approval created. */
  appliedRunId: string | null;
  appliedVersionId: string | null;
  /** The advisor's access was removed while this was pending: the request stays, marked. */
  requesterAccessRemoved: boolean;
  /** An approval in progress (≤ 60 s): withdraw and other decisions wait. */
  claim?: { by: string; at: number } | null;
  /** Round 10 (A9): filed on a FINAL term: only an admin approves it, as a new version of the FINAL run. */
  finalTerm?: boolean;
}
export type ChangeRequestBody =
  | { action?: "request"; student: string; course: string; to: string; reason: string; runId: string; versionId: string }
  | { action: "withdraw"; id: string };
/** `expectFrom` (round 5): the student's section of the course as the card showed it; approving over a later change is 409. */
export type DecideChangeBody = { id: string; action: "approve" | "reject"; note?: string; expectFrom?: string | null };
/** GET /api/terms/{t}/requests (staff): every request of the term, newest first, plus the pending count. */
export interface ChangeRequestList {
  requests: ChangeRequest[];
  pending: number;
}
/** GET /api/access/advisors/requests (round 10, A4; admin and above): the pending requests of every live term in the
 *  workspaces the caller manages, newest first, at most 50 a term (`truncated` when there were more). */
export interface AdvisorRequestsAcrossTerms {
  terms: { termId: string; termName: string; workspaceId: string; final: boolean; requests: ChangeRequest[]; truncated: boolean }[];
  pending: number;
  /** Round 10 (integration): live terms past the newest QUEUE_TERMS that weren't asked (absent when none). */
  termsLeftOut?: number;
}
/** POST /api/advisor/terms/{t}/ask: one question about the advisor's own programs in this term. */
export type AdvisorAskBody = { question: string; auto?: boolean };
export interface AdvisorAskResult {
  answer: string;
  /** The question was outside the advisor's scope, asked for an action, or asked for someone else's data. */
  refused: boolean;
  /** The student / section rows the answer comes from ("s0000001 95-703 A"); empty when it refused or saw nothing. */
  citations: string[];
  /** The answer came from the data directly (no model) or from the model over the scoped data. */
  source: "data" | "model";
  /** Auto (round 5 §6b): proposed changes, each applied only by its own Apply (the direct-edit route, via "ask"). */
  proposals?: import("./ask-auto").AutoProposal[];
}

/** GET /api/advisor/terms/{t}: one term as the advisor sees it. */
export interface AdvisorTermView {
  term: AdvisorTermSummary;
  run: { id: string; number: number; status: RunStatus; headVersionId: string; versionNumber: number } | null;
  view: ScopedView | null;
  requests: ChangeRequest[];
  /** The latest advisor workbook filed for each granted program (null when none yet). `outOfDate` (round 10, A9): it
   *  was made from an older version than the FINAL run's current one (an approved change came after it). `versionId`
   *  (round 10, F5): the version it was made from, null for a copy filed before round 10. */
  files: Record<string, { id: string; filename: string; createdAt: string; final: boolean; versionId?: string | null; outOfDate?: boolean } | null>;
}
export type AdvisorTargets = { current: string | null; courses: string[]; targets: ChangeTarget[] };

// ---------- round 6: the App owner's screens (client view of the owner and settings routes) ----------
export type TransferStatus = "pending" | "completed" | "cancelled";
/** GET/POST /api/owner/transfer: one transfer, times as ISO text (server time). `cancelledBy` is the owner's address
 *  or "system:owner_changed" / "system:recipient_ineligible". */
export interface TransferView {
  id: string;
  status: TransferStatus;
  from: string;
  to: string;
  initiatedAt: string;
  effectiveAt: string;
  completedAt: string | null;
  cancelledAt: string | null;
  cancelledBy: string | null;
  alsoRemove: string[];
}
/** An eligible recipient for the transfer dialog's select (the server re-checks everything at initiate). */
export interface TransferCandidate {
  email: string;
  name: string | null;
  role: Role;
}
export type OwnerTransferAnswer =
  | { owner: true; transfer: TransferView | null; candidates: TransferCandidate[]; bootstrapEnvStillSet: boolean }
  | { owner: false; transfer: TransferView | null; candidates?: TransferCandidate[] };
export type TransferBody =
  | { action: "initiate"; toEmail: string; toEmailConfirm: string; alsoRemove?: string[] }
  | { action: "cancel"; id: string };

/** Settings › System: each one-time server setting by name only, never a value. */
export type EnvState = "set" | "missing" | "ignored";
export interface SecretsStatus {
  keyConfigured: boolean;
  /** Which key Ask's open questions use: the one saved under Settings › Model key, the server's own, none (switched off), none at all. */
  modelSource: "stored" | "server" | "off" | "none";
  /** 2026-11-14: the server's key Ask uses when none is saved (the first usable one), by provider and fingerprint only. */
  server: { provider: AskProvider; fp: string } | null;
  /** `provider` (2026-11-14): whose key is saved, by its shape; null when this server's SETTINGS_KEY can't open it. */
  model: { fp: string; enabled: boolean; updatedAt: string; updatedBy: string; provider: AskProvider | null } | null;
}
export interface ChainStatusView {
  seq: number;
  day: string;
  dayCount: number;
  deniedToday: number;
  actorsAtCap: number;
  globalCapReached: boolean;
  estimatedBytes: number;
  sizeWarning: boolean;
  keyConfigured: boolean;
  signingKeyId: string | null;
  /** The stored checkpoint's state (round 6.1 fix 2); the two "lastVerified" fields come only from a valid one. */
  checkpoint: CheckpointState;
  lastVerifiedSeq: number;
  lastVerifiedAt: string | null;
  /** When the whole log was last re-checked from the first entry, and a re-check in progress (the entry reached). */
  lastFullAt: string | null;
  fullWalkSeq: number | null;
}
export type CheckpointState = "valid" | "none" | "unsigned" | "bad" | "unknown_key";
export interface SystemStatus {
  serverNow: string;
  env: Record<string, EnvState>;
  retiredStillSet: string[];
  bootstrapEnvStillSet: boolean;
  chain: ChainStatusView;
  lastQuotaOutageAt: string | null;
  /** Round 8: busy-database retries this server instance served (firebaseAdmin.contentionRetryStats); counts only. */
  contentionRetries?: { retries: number; rescued: number; exhausted: number };
  secrets: SecretsStatus;
  /** Round 10 (O2): the optional settings by name (operator, Monitor, Ask budget, Web Analytics), never a value. */
  optional?: Record<string, OptionalEnvState>;
  operator?: OperatorStatusView;
  ask?: AskTodayView | null;
  /** 2026-11-09: which engine answers Ask and why (ask-health.ts askHealthView); never a key character. */
  askHealth?: AskHealthView | null;
  errorLog?: ErrorLogView;
}
/** Who answered an Ask question (ask-health.ts): the API model, the backup on the person's computer, the schedule's own
 *  answer standing in, or only the plain message. The last three are FailureRecovered's words. "anthropic" is the
 *  stored id for the API model whichever provider it is (2026-11-14: Groq too), so older docs still read. */
export type AskEngine = "anthropic" | "local_backup" | "data_answer" | "fallback_message";
/** Settings › System's Ask engine lines (2026-11-09), persisted in system/ask_health. Times are ISO. The server's keys
 *  are described by their shape only (secrets.ts serverKeyShapes), with the fingerprint when usable, and each one names
 *  its variable (2026-11-14), so no line writes a variable's name of its own. */
export interface AskHealthView {
  /** The API model and its provider (2026-11-14): the first key's, when the page is viewed (Anthropic without a key). */
  model: string;
  provider: AskProvider;
  /** A key can be asked right now (ask-health.ts askApiAvailability). */
  usable: boolean;
  keySource: "stored" | "server" | "off" | "none";
  /** 2026-11-14: one per server key variable (GROQ_API_KEY, then ANTHROPIC_API_KEY), in the order Ask tries them.
   *  Missing from an older server's answer (a tab on this build after a rollback), so read with `?? []`. */
  serverKeys?: ServerKeyShape[];
  /** ANTHROPIC_BASE_URL set: every call goes to that address instead of Anthropic's (the tests' stand-in). Name only. */
  baseUrlSet: boolean;
  /** `provider`: whose key answered, or whose failure `reason` is (null: none, or recorded before it was kept). */
  last: { engine: AskEngine; at: string; reason: AskFailureReason | null; status: number | null; provider: AskProvider | null } | null;
  lastAnthropicAt: string | null;
  /** Whose key gave that last API answer (null: not known). */
  lastApiProvider: AskProvider | null;
  /** Since when something other than Anthropic has been answering, and why, from whose key (null while Anthropic
   *  answers). */
  takeover: { since: string; reason: AskFailureReason | null; status: number | null; provider: AskProvider | null } | null;
  /** Keys Ask skips for now (the circuit breaker), by fingerprint, where the key comes from (null: a key no longer in
   *  use), the variable a server key came from (null: the saved key, or not in use) and whose it is (the breaker's
   *  record for a key no longer in use; null: not recorded). */
  skipping: { fp: string; source: "stored" | "server" | null; envKey: ServerKeyEnv | null; provider: AskProvider | null; reason: AskFailureReason; status: number | null; until: string }[];
  /** The key saved under Settings › Model key was refused by Anthropic (401 / 403), and when. */
  storedKeyRefused: { fp: string; at: string; status: number | null } | null;
  /** 2026-11-14: a server key the provider refused (401 / 403), by its variable, while that is still the variable's
   *  value. Missing from an older server's answer, like serverKeys. */
  serverKeyRefused?: { envKey: ServerKeyEnv; fp: string; at: string; status: number | null }[];
  /** `providers` (2026-11-14, re-review 2): the one provider whose keys today's API answers (engines) and today's
   *  failures (reasons) came from, as recorded with them; null when two did, none did, or it wasn't recorded. */
  today: { day: string; engines: Record<AskEngine, number>; reasons: Record<AskFailureReason, number>; providers: { engines: AskProvider | null; reasons: AskProvider | null } };
}
/** POST /api/owner/audit/verify: counts and plain sentences only, never an entry's contents. */
export interface VerifyAnswer {
  /** No problem at all; `chainOk`: the entries and the head were fine (the stored checkpoint may not have been). */
  ok: boolean;
  chainOk: boolean;
  verifiedThrough: number;
  from: number;
  walked: number;
  more: boolean;
  headSeq: number;
  checkedAt: string;
  checkpoint: CheckpointState;
  /** This press was (part of) a re-check from the first entry; `fullDone` when it reached the head clean. */
  full: boolean;
  fullDone: boolean;
  lastFullAt: string | null;
  problems: { seq: number; kind: string; text: string }[];
  /** Security T1.9: the owner's integrity alert after this check (the banner on every page reads the same). */
  alert: IntegrityAlertView;
}
/** GET /api/owner/audit/alert and VerifyAnswer.alert (security T1.9, the App owner only): whether the activity record's
 *  integrity alert is open (a check found a problem, and no check of the whole record has passed since). Counts and
 *  times only, never an entry or a problem's detail. */
export interface IntegrityAlertView {
  open: boolean;
  /** The check that opened the alert, and the latest one that found a problem. */
  failedAt: string | null;
  lastFailedAt: string | null;
  clearedAt: string | null;
  /** How many problems the latest failing check found. */
  problems: number;
  /** "chain": a problem in the entries or the head; "checkpoint": only the saved checkpoint wasn't trusted. */
  severity: "chain" | "checkpoint" | null;
}
/** POST /api/settings/secrets: write-only; the answer carries the status (fingerprints) and a plain note. */
export type SecretsBody =
  | { kind: "model"; key: string; enabled: boolean }
  | { kind: "model"; enabled: boolean }
  | { kind: "model"; action: "remove" };
export interface SecretsAnswer {
  status: SecretsStatus;
  note: string;
}
/** POST /api/terms/{t}/purge: one chunk; call again until done. */
export interface PurgeAnswer {
  done: boolean;
  deleted: number;
  remaining: number;
  total: number;
}
/** POST /api/access/signout. */
export interface SignoutAnswer {
  result: "revoked" | "no user" | "failed";
}

// ---------- round 10: Ask's daily budget, the error log and the platform operator's Monitor ----------
/** One workspace's Ask spending today (Pacific day; round 10, F4): ask_budget/{workspace}_{day}. */
export interface AskBudgetStatus {
  workspaceId: string;
  /** "2026-10-27", the Pacific day the budget counts. */
  day: string;
  /** What calls settled to. */
  spentUsd: number;
  /** What calls still running hold (their worst case; a call killed mid-call keeps its hold until midnight). */
  reservedUsd: number;
  /** budgetUsd − spent − reserved, never below 0: a call goes ahead only when its own reservation fits in it. */
  remainingUsd: number;
  budgetUsd: number;
  calls: number;
  callsMax: number;
  /** Calls reserved and not yet settled (at most 5); one stays counted until midnight when an instance dies mid-call. */
  inFlight: number;
  /** The budget or the call count is used up: Ask answers in plain words, typed commands still work. */
  exhausted: boolean;
}
/** This server instance's Ask model calls since it started (counts only; Settings › System and the Monitor). */
export interface AskStats {
  calls: number;
  timeouts: number;
  failures: number;
  budgetRefusals: number;
  since: string;
}
/** Where an error log entry came from: a route's 5xx, the browser, or an engine call the browser saw fail. */
export type ErrorLogKind = "server" | "client" | "engine";
/** error_log/{fingerprint} (round 10, F3): one kind of error, counted. Never a request body, a query string, an
 *  address or student data: the message is scrubbed and the route is its pattern ("/api/terms/[id]/runs"). */
export interface ErrorLogEntry {
  /** The fingerprint: 16 hex of sha256 over the kind, route pattern, status, error name and top frames (a client
   *  error's: the kind, route pattern and name only; round 10 review). "overflow_<kind>" counts a kind's errors past
   *  its share of the log. */
  id: string;
  kind: ErrorLogKind;
  route: string;
  status: number | null;
  name: string;
  message: string;
  frame: string | null;
  count: number;
  firstAt: string;
  lastAt: string;
  /** The request id of the latest one, to find it in the platform's logs. */
  lastRef: string | null;
  /** The roles that met it. */
  roles: string[];
}
/** POST /api/errors (round 10, F3; any signed-in role, advisors too; at most 4 KB; answers 204): an error the browser
 *  met. `route` is the page's path pattern, never a query string. The server scrubs what it keeps. 2026-11-09 (Logs):
 *  `termId`, the term on screen (an id only); `crash`, a page the error boundary caught ("page", src/app/(app)/error.tsx)
 *  or the whole app ("app", global-error.tsx); and two kinds for the owner's Logs only (never error_log): "upload" and
 *  "drive", a code from a fixed list (FAILURE_REPORT_CODES) and how many files, never a file name or the browser's text. */
export type ErrorReportBody =
  | { kind: "client"; route: string; name: string; message: string; stack?: string; crash?: "page" | "app"; termId?: string }
  | { kind: "engine"; route: string; op: string; status: number; code?: string | null; termId?: string }
  | { kind: "upload" | "drive"; route: string; code: string; status?: number | null; count?: number; termId?: string };

/** 2026-11-09 (Logs): where a failure in the owner's Logs happened (failure-log.ts). */
export type FailureArea = "ask" | "engine" | "upload" | "drive" | "files" | "auth" | "database" | "api" | "client";
/** How the app carried on after a failure (null: it didn't). Display words in failure-text.ts RECOVERED_WORDS. */
export type FailureRecovered = "local_backup" | "retry" | "data_answer" | "fallback_message";
/** Why an Ask model call failed (ask-health.ts classifyAskError names it at the call; failure-log.ts logAskFailure keeps it).
 *  2026-11-14: no_credit (the account has no credit left), request_too_large (over the provider's per-request window,
 *  skipped before the call or a 413) and cut_off (the answer stopped at the output cap, or came back empty). Every
 *  list of reasons holds all of them (ask-health.ts ASK_REASONS, failure-log.ts ASK_REASON_CODES, failure-text.ts
 *  CODE_WORDS, system-text.ts REASON_COUNT; a test keeps them in step). */
export type AskFailureReason = "no_key" | "bad_key" | "no_credit" | "rate_limited" | "timeout" | "api_down" | "request_too_large" | "cut_off" | "budget" | "other";
/** failure_log/{id} as GET /api/owner/logs answers it (the App owner, co-owners and the platform operator only). The
 *  person is a staff user's address, or only the domain for someone without access (null for the platform operator,
 *  whose address stays a server setting); never a student's details, a request body, a query string or a key. */
export interface FailureEntry {
  id: string;
  /** The first time (ISO), the latest repeat and how many: repeats within 10 minutes add to the latest entry. */
  at: string;
  lastAt: string;
  count: number;
  area: FailureArea;
  /** A short code ("http_500", "timeout", "no_access"): failure-text.ts codeWords says it in words. */
  code: string;
  status: number | null;
  /** Scrubbed when written (error-log.ts scrub): no quoted text, addresses, ids or numbers. */
  message: string;
  /** The route or page as its pattern ("/api/terms/[id]/runs"). */
  route: string | null;
  /** The request id, to find it in the platform's own logs. */
  ref: string | null;
  email: string | null;
  domain: string | null;
  /** "owner", "co-owner", "operator", a role, or "none". */
  role: string;
  workspaceId: string | null;
  termId: string | null;
  termName: string | null;
  recovered: FailureRecovered | null;
  resolved: boolean;
  resolvedAt: string | null;
  resolvedBy: string | null;
}
export type FailureResolvedFilter = "open" | "resolved" | "all";
export interface FailureList {
  entries: FailureEntry[];
  /** The id to pass as `before` for the next (older) page; null at the end. */
  next: string | null;
}
export interface FailureCount {
  /** Entries not marked resolved from the last 7 days (null: couldn't be counted just now). */
  unresolvedWeek: number | null;
}
/** POST /api/owner/logs/resolve: these entries (at most 200), or with `all`, every entry of the filter (`area`, any
 *  when left out) that isn't in that state yet, 200 at a time (`more` says to send it again). */
export interface FailureResolveBody {
  resolved: boolean;
  ids?: string[];
  all?: boolean;
  area?: FailureArea | null;
}
export interface FailureResolveAnswer {
  changed: number;
  more: boolean;
}
/** One activity-record entry as the Monitor shows it (round 10, O3): ids, the type and a whitelist of detail fields;
 *  never the entry's student or program. */
export interface MonitorEvent {
  seq: number;
  at: string;
  type: string;
  actor: { email: string; role: string | null; kind: "user" | "script" | "system"; operator?: boolean };
  ip: string | null;
  route: string;
  method: string;
  target: { termId?: string; runId?: string; versionId?: string; workspaceId?: string; email?: string };
  details: Record<string, string | number | boolean | null>;
}
/** GET /api/monitor/events?types=&limit= (operator only): the newest entries, newest first. */
export interface MonitorEventList {
  events: MonitorEvent[];
  truncated: boolean;
  /** Round 11: answered from the server's minute-old slice (so the view's own entry isn't in it yet). */
  cached?: boolean;
}
/** GET /api/monitor/summary (round 10, O3; the platform operator only, signed in within the hour; cached 60 s): the
 *  app's health and activity in counts, times and addresses, no student data. */
export interface MonitorSummary {
  generatedAt: string;
  health: {
    chain: ChainStatusView | null;
    integrity: IntegrityAlertView | null;
    lastQuotaOutageAt: string | null;
    contentionRetries: { retries: number; rescued: number; exhausted: number } | null;
  };
  ask: { budgets: AskBudgetStatus[]; stats: AskStats | null };
  /** Rate-limit counters at 80% of their limit or more. */
  rateLimits: { key: string; used: number; limit: number; resetsAt: string | null }[];
  people: {
    byRole: Partial<Record<Role | "owner" | "operator", number>>;
    advisorsEndingSoon: { email: string; workspaceId: string; expiresAt: string }[];
    /** Sign-in accounts with no access row (new or stray Google accounts). */
    authWithoutAccess: { email: string | null; createdAt: string | null; lastSignInAt: string | null }[];
  };
  /** The last 5 runs of each live term. */
  runs: {
    termId: string;
    termName: string;
    runs: { id: string; number: number; status: RunStatus; createdAt: string; createdBy: string; timingMs: number | null; stoppedEarly: StoppedEarly | null }[];
  }[];
  /** Engine calls that ran out of time (504) in the error log. */
  engineTimeouts: number;
  topErrors: ErrorLogEntry[];
  /** Exports made today, per person. */
  activityToday: { email: string; exports: number }[];
  /** Round 10 (O3): the error log's numbers, whether it came from the 60-second cache, and the parts that couldn't be
   *  read (plain words). */
  errorLog?: ErrorLogView;
  /** Ask today as Settings › System words it: today's budgets summed, the budget and this instance's counts. */
  askToday?: AskTodayView;
  cached?: boolean;
  notes?: string[];
}
export type MonitorPlatformPart = "gcp" | "vercel";
/** GET /api/monitor/platform?part= (operator only; cached 5 minutes): Firebase and Google Cloud figures, or Vercel's.
 *  Each part is off until its server setting is set; `note` says so, or why the service didn't answer. */
export interface MonitorPlatform {
  part: MonitorPlatformPart;
  configured: boolean;
  fetchedAt: string | null;
  note: string | null;
  /** Figures by name, against their limit when there is one (Spark: 50,000 reads a day). */
  metrics: { key: string; label: string; value: number | string | null; limit?: number | null }[];
  /** Lists (recent deployments, runtime errors, admin activity), each row as plain fields. */
  lists?: Record<string, Record<string, string | number | boolean | null>[]>;
}

// ---------- round 10 stream K: kept settings (the fields the Foundation left to the stream) ----------
/** One room whose capacity saved in the app (Rooms page) differs from the files' seats at a convert (round 10, K2):
 *  `sheet` is the files' number, the room sheet's, or the courses tab's typed Capacity when no room sheet row names
 *  the room (`typed`); `saved` is the capacity kept. Only rooms a section uses, and only where the two differ. */
export interface RoomDrift {
  room: string;
  sheet: number;
  saved: number;
  typed: boolean;
}
// round 10 stream A: what the Advisors tab and the advisor view need beyond the foundation's types
/** One term as the Advisors tab picks it (round 10, A2): enough to choose terms and programs, never its schedule.
 *  `programs` are the codes its files carry (its programs plus any "programs in scope"); `published` is a run in it
 *  marked final (finalRunId set), the terms an advisor with `autoPublished` sees when it is not test or past. */
export interface AdvisorPickTerm {
  id: string;
  name: string;
  year: number;
  season: Season;
  status: TermStatus;
  createdAt: string;
  workspaceId: string;
  programs: string[];
  dataMode: DataMode;
  past: boolean;
  headRunId: string | null;
  published: boolean;
}
/** One workspace whose advisors the caller manages (round 10, A2): owner or admin of it, or every one for a super admin
 *  and the platform operator, with its live terms newest first. */
export interface AdvisorWorkspace {
  id: string;
  name: string;
  terms: AdvisorPickTerm[];
}
// round 10 stream O: the operator's disclosure, the one-step super admin add, Settings › System's round 10 rows and the
// Monitor's extra fields
/** POST /api/access add (round 10, O1): `workspaceId`, a workspace the caller administers (the operator: any) for the new
 *  staff member to join; left out, the adder's own (the operator's: none, and the note says so). */
export type AccessAddBody = Extract<AccessBody, { action: "add" }> & { workspaceId?: string };
/** One optional server setting (round 10, O2): off until set, so "off" is never a setup problem; "ignored": set but not
 *  usable (a .edu operator address, a value that isn't one). */
export type OptionalEnvState = "set" | "off" | "ignored";
/** Settings › System's platform operator line (round 10, O2): where its pins come from, never its address. */
export interface OperatorStatusView {
  email: OptionalEnvState;
  /** The uid pin: PLATFORM_OPERATOR_UID, the doc captured at its first sign-in (system/operator), or none yet. */
  uid: "env" | "captured" | "none";
  /** The captured uid and when, for the App owner to copy into PLATFORM_OPERATOR_UID (null: none captured). */
  capturedUid: string | null;
  capturedAt: string | null;
  googleSub: "env" | "captured" | "none";
}
/** This server instance's error-log numbers (error-log.ts ErrorLogStats), counts only. */
export interface ErrorLogStatsView {
  since: string;
  recorded: number;
  written: number;
  failed: number;
  writesToday: number;
  waiting: number;
  quota: number;
  busy: number;
  refused: number;
  dropped: number;
}
/** The error log as Settings › System and the Monitor show it: this instance's numbers and the docs kept (null: the
 *  count couldn't be read). */
export interface ErrorLogView {
  stats: ErrorLogStatsView;
  docs: number | null;
  /** 2026-11-09: the owner's failure log on this instance (failure-log.ts failureLogStats): counts only. */
  failures?: FailureLogStatsView;
}
/** The failure log's numbers on this instance since it started, and whether its writes are stopped or paused. */
export interface FailureLogStatsView {
  since: string;
  recorded: number;
  written: number;
  failed: number;
  pruned: number;
  writesToday: number;
  waiting: number;
  dropped: number;
  stoppedForToday: boolean;
  pausedUntil: string | null;
}
/** Ask today (round 10, O2): this instance's calls since it started, and today's spending summed over the workspaces
 *  (ask_budget/, the Pacific day). */
export interface AskTodayView {
  stats: AskStats;
  day: string;
  budgetUsd: number;
  callsMax: number;
  /** Settled, and still held by calls running (AskBudgetStatus), summed over the workspaces. */
  spentUsd: number;
  reservedUsd: number;
  calls: number;
  /** Workspaces that used Ask today, and those whose budget is used up. */
  workspaces: number;
  exhausted: number;
}
