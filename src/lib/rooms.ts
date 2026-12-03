// Room capacities edited in the app and the section limit (round 9). The owner's rule (26 Oct): a section's limit is
// the SMALLER of its typed Maximum Enrollment and its room's seats; the room's seats are the capacity edited in the app
// (the Rooms page) when one is saved for that room, else the room sheet's. Edits apply at convert (Upload sends them to
// the engine) and at every build (withRoomCaps, from build-choices). Python twins: scheduler/rooms.py normalize_room
// and section_limit (rooms.test.mjs runs both). Pure: no Firebase, safe for node:test.
import type { Dataset, RoomCap, RoomDrift, RoomSheet, Section, SectionMax, SectionRoom } from "./types";
import { isProgramSection } from "./program-use";
import { cutWhole } from "./choices";

/** An edited room capacity: whole seats from 1 to this (rooms.py ROOM_SEATS_MAX). */
export const ROOM_SEATS_MAX = 2000;
/** A room name sent with an edit: at most this many characters (rooms.py ROOM_NAME_MAX). */
export const ROOM_NAME_MAX = 80;
/** Edited rooms one workspace keeps, and one convert sends (rooms.py ROOM_OVERRIDES_MAX). */
export const ROOM_CAPS_MAX = 1000;
/** The Rooms page for staff below admin (and admins with read-only access). */
export const READ_ONLY_ROOMS = "Read only: an admin changes room capacities.";
/** The Rooms page's and the route's refusal for a seat count that can't be saved. */
export const ROOM_SEATS_ERROR = `Enter a whole number of seats from 1 to ${ROOM_SEATS_MAX}, or clear it to use the room sheet.`;

// ---------- 2026-11-05 (the owner's upload lifecycle rule): the workspace's rooms on file ----------
/** Rows and seats the rooms on file keep: the dataset's own bounds (store.ts DATASET_ROOMS_MAX and MAX_ENROLLMENT_MAX
 *  by value: store.ts is server-only, so the browser cannot import them; rooms.py DATASET_ROOMS_MAX). */
export const ROOM_SHEET_ROWS_MAX = 2000;
export const ROOM_SHEET_SEATS_MAX = 100_000;

/** The stored rooms on file as the app reads them (workspaces/{w}.roomSheet), skipping anything that isn't a room
 *  with seats; null when nothing usable is stored (the first setup: a Room capacity workbook is then required). */
export function roomSheetOf(raw: unknown): RoomSheet | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const rooms = roomSheetRooms(r.rooms);
  if (!rooms.length) return null;
  // round 9: each cut before a character, never inside one (choices.ts cutWhole)
  const text = (v: unknown, cap: number) => (typeof v === "string" ? cutWhole(v, cap) : "");
  return {
    rooms,
    filename: text(r.filename, 200),
    termId: text(r.termId, 64),
    termName: text(r.termName, 120),
    datasetId: text(r.datasetId, 64),
    uploadedBy: text(r.uploadedBy, 320),
    uploadedAt: text(r.uploadedAt, 40),
  };
}

/** 2026-11-05 (PR #131 review): a term before its first upload has no files of its own, so the Rooms page and Ask read
 *  the workspace's rooms on file as a dataset with nothing but rooms; a term with files reads those (its builds do). */
export function roomsOnFileDataset(sheet: Pick<RoomSheet, "rooms">): Dataset {
  return { v: 1, sections: [], students: [], programs: [], exemptions: {}, rooms: sheet.rooms };
}

/** A {room, seats} list as the rooms on file keep it: named rooms with whole seats in bounds, one row per room (the
 *  smaller of its rows, as filesSeatsByRoom reads the files), at most ROOM_SHEET_ROWS_MAX. */
export function roomSheetRooms(raw: unknown): { room: string; seats: number }[] {
  if (!Array.isArray(raw)) return [];
  const out: { room: string; seats: number }[] = [];
  const index = new Map<string, number>();
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const room = typeof r.room === "string" ? cutWhole(r.room.trim(), ROOM_NAME_MAX) : ""; // round 9: whole characters
    const key = normalizeRoom(room);
    const seats = r.seats;
    if (!key || typeof seats !== "number" || !Number.isInteger(seats) || seats < 1 || seats > ROOM_SHEET_SEATS_MAX) continue;
    const at = index.get(key);
    if (at !== undefined) {
      if (seats < out[at].seats) out[at] = { room: out[at].room, seats };
      continue;
    }
    if (out.length >= ROOM_SHEET_ROWS_MAX) break;
    index.set(key, out.length);
    out.push({ room, seats });
  }
  return out;
}

/** Whether the workspace has rooms to convert and build with when no Room capacity workbook is dropped: rooms on
 *  file, or capacities saved on the Rooms page (the engine takes an edited room's seats without a sheet). */
export const roomsOnFileCount = (sheet: Pick<RoomSheet, "rooms"> | null | undefined, caps: readonly unknown[]): number =>
  new Set([...(sheet?.rooms ?? []).map((r) => normalizeRoom(r.room)), ...caps.map((c) => (c as Pick<RoomCap, "key" | "room">).key || normalizeRoom((c as RoomCap).room))]).size;

/** "HBH 1002", "hbh-1002" and "HBH 1002" are one room: upper case, letters and digits only. */
export const normalizeRoom = (name: string): string =>
  String(name ?? "")
    .toUpperCase()
    .replace(/ /g, "")
    .replace(/[^A-Z0-9]/g, "");

/** The smaller of the typed max and the room's seats; the one that is known when the other is not; 0 when neither is. */
export function sectionLimit(maxEnrollment: number | null | undefined, seats: number | null | undefined): number {
  const m = maxEnrollment && maxEnrollment > 0 ? maxEnrollment : 0;
  const r = seats && seats > 0 ? seats : 0;
  return m && r ? Math.min(m, r) : m || r;
}

/** A seat count the Rooms page or the route can save: a whole number from 1 to ROOM_SEATS_MAX. */
export const validSeats = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= ROOM_SEATS_MAX;

/** What a Rooms page row autosaves for the text typed: the seats when they can be saved, null when the field is
 *  cleared, else `sent`, the value last sent (round 9 review). Typing 2500 passes 2, 25 and 250, all valid: when the
 *  entry turns invalid the value waiting to be saved goes back to the one sent, so the autosave cancels it instead of
 *  storing a prefix nobody meant. */
export function seatsToSave(text: string, sent: number | null): number | null {
  const t = text.trim();
  if (t === "") return null;
  const n = Number(t);
  return validSeats(n) ? n : sent;
}

/** Edited capacities by normalized room name (the stored map's key). */
export type RoomSeats = ReadonlyMap<string, number>;
export const seatsByRoom = (caps: readonly Pick<RoomCap, "key" | "room" | "seats">[]): RoomSeats =>
  new Map(caps.map((c) => [c.key || normalizeRoom(c.room), c.seats]));

/** Whether the dataset records the typed max (round 9 on): the engine's marker, which a round 9 dataset with no typed
 *  max anywhere (no Max Enrollment column) has too, or an edit could only lower its limits and a cleared one would stay
 *  (round 9). Datasets from before the marker that do have a typed max are round 9 ones as well. */
export const recordsMaxOf = (ds: Pick<Dataset, "recordsMax" | "sections">): boolean =>
  ds.recordsMax === true || ds.sections.some((s) => s.maxEnrollment !== undefined);

/** The section's limit with the edited capacities applied. A dataset from round 9 on records the typed max
 *  (`maxEnrollment`; missing = none typed) and the files' room seats (`roomCapacity`, without the convert's edit), so
 *  the limit is worked out again from those two and the edit saved now. A dataset uploaded before round 9 has no typed
 *  max anywhere: its `capacity` may be a max, so an edited room only ever lowers it (the smaller of the two) until the
 *  files are uploaded again. */
function limitOf(s: Section, seats: RoomSeats, recordsMax: boolean): { capacity: number; roomCapacity: number | undefined } {
  const key = normalizeRoom(s.room ?? "");
  const edited = key ? seats.get(key) : undefined;
  const roomCapacity = edited ?? s.roomCapacity;
  // never falls back to `capacity`: a convert's capacity has the edit saved then, so a cleared edit (of a room not on
  // the sheet too) would keep it; with no max and no seats the files give no limit (0 = no max) (round 9)
  if (recordsMax) return { capacity: sectionLimit(s.maxEnrollment, roomCapacity), roomCapacity };
  if (edited === undefined) return { capacity: s.capacity, roomCapacity };
  return { capacity: s.capacity > 0 ? Math.min(s.capacity, edited) : edited, roomCapacity };
}

/** The dataset with the edited room capacities applied (round 9): the SAME object when no limit or room seat count
 *  changes, so a build with nothing to apply keeps its dataset id. */
export function withRoomCaps(ds: Dataset, caps: readonly Pick<RoomCap, "key" | "room" | "seats">[]): Dataset {
  const seats = seatsByRoom(caps);
  const recordsMax = recordsMaxOf(ds);
  let changed = false;
  const sections = ds.sections.map((s) => {
    const next = limitOf(s, seats, recordsMax);
    // round 2 review (2026-10-31, #114): a meeting in its own room takes that room's edited seats too (the room count)
    const edited = (m: Section["meetings"][number]) => (m.room ? seats.get(normalizeRoom(m.room)) : undefined);
    const meetingsChange = s.meetings.some((m) => edited(m) !== undefined && edited(m) !== m.roomCapacity);
    if (next.capacity === s.capacity && (next.roomCapacity ?? 0) === (s.roomCapacity ?? 0) && !meetingsChange) return s;
    changed = true;
    const out: Section = { ...s, capacity: next.capacity };
    if (next.roomCapacity && next.roomCapacity > 0) out.roomCapacity = next.roomCapacity;
    if (meetingsChange) out.meetings = s.meetings.map((m) => (edited(m) === undefined ? m : { ...m, roomCapacity: edited(m) }));
    return out;
  });
  return changed ? { ...ds, sections } : ds;
}

/** PR 4a.1 review (MAJOR 2): each dataset withSavedSeatsLowered made, with the dataset as stored with the run it was
 *  made from, so the seats are always worked out from the stored one (runSeats), whichever of the two a caller holds. */
const STORED_OF = new WeakMap<Dataset, Dataset>();
/** The dataset as stored with the run: `ds` itself, unless withSavedSeatsLowered made it (then the one it lowered). */
export const storedSeatsOf = (ds: Dataset): Dataset => STORED_OF.get(ds) ?? ds;

/** A workspace Room capacity sheet belongs to `termId` when it names that term, or names none (a helper's `{rooms}`).
 *  Another term's upload overwrites `workspaces/{w}.roomSheet` and must not become this term's seats. */
export function thisTermSheet<T extends { termId?: string; rooms?: unknown }>(sheet: T | null | undefined, termId: string): T | null {
  if (!sheet) return null;
  return !sheet.termId || sheet.termId === termId ? sheet : null;
}

type FileRooms = Pick<Dataset, "sections" | "rooms">;
type Caps = readonly Pick<RoomCap, "key" | "room" | "seats">[];
type NamedSheet = Pick<RoomSheet, "rooms"> & { termId?: string };
const NO_FILES: FileRooms = { sections: [] };

/** Typed seats on the files, by normalized room. `max` is the runRoomsProblem gate (a derived run may claim the
 *  larger number); `min` is occupancy (over-max.ts roomSeatsOf). Placeholder rooms are left out. */
function fileSeatsMap(base: FileRooms, pick: "min" | "max"): Map<string, number> {
  const out = new Map<string, number>();
  const add = (room: string | undefined, seats: number | undefined) => {
    if (!room || isPlaceholderRoom(room) || !seats || seats <= 0) return;
    const key = normalizeRoom(room);
    if (!key) return;
    const prev = out.get(key);
    out.set(key, prev === undefined ? seats : pick === "max" ? Math.max(prev, seats) : Math.min(prev, seats));
  };
  for (const s of base.sections) {
    add(s.room, s.roomCapacity);
    for (const m of s.meetings) if (m.room) add(m.room, m.roomCapacity);
  }
  for (const r of base.rooms ?? []) add(r.room, r.seats);
  return out;
}

function fillMissingSeats(out: Map<string, number>, rooms: { room: string; seats: number }[] | undefined): void {
  for (const r of rooms ?? []) {
    if (!r.room || isPlaceholderRoom(r.room) || !r.seats || r.seats <= 0) continue;
    const key = normalizeRoom(r.room);
    if (key && !out.has(key)) out.set(key, r.seats);
  }
}

/** Normalized room → the seats the term gives it: a saved override (`caps`) when one exists, else the largest the
 *  term's own files (`base`: sections, meetings, Dataset.rooms) or `sheet` give it. Placeholder rooms are left out.
 *  `sheet` is termSeatsSheet (this term's files, then this term's sheet, then the workspace workbook only for rooms
 *  this term has no number for). Keep the max so a derived run claiming the larger file number still passes. */
export function termRoomSeats(base: FileRooms, caps: Caps, sheet: Pick<RoomSheet, "rooms"> | null | undefined): Map<string, number> {
  const out = fileSeatsMap(base, "max");
  for (const r of sheet?.rooms ?? []) {
    if (!r.room || isPlaceholderRoom(r.room) || !r.seats || r.seats <= 0) continue;
    const key = normalizeRoom(r.room);
    if (key) out.set(key, Math.max(out.get(key) ?? 0, r.seats));
  }
  for (const c of caps) {
    const key = c.key || normalizeRoom(c.room);
    if (key && !isPlaceholderRoom(c.room) && c.seats > 0) out.set(key, c.seats);
  }
  return out;
}

/** This term's latest-upload file seats as a `{rooms}` list (createDataset's answer): the smaller typed number, as
 *  occupancy. Null when the files name no real room. */
export function fileSeatsSheet(ds: FileRooms | null | undefined): Pick<RoomSheet, "rooms"> | null {
  if (!ds) return null;
  const labels = filesRoomLabels(ds);
  const rooms = [...fileSeatsMap(ds, "min")].map(([key, seats]) => ({ room: labels.get(key) ?? key, seats }));
  return rooms.length ? { rooms } : null;
}

/** This term's rooms as a `{rooms}` list: latest-upload file seats first (the smaller typed number, as occupancy),
 *  then this term's own sheet, then the workspace workbook only for rooms this term has no number for. Another
 *  term's 40 never replaces this term's 60. Null when none of those name a real room. */
export function termSeatsSheet(files: FileRooms | null | undefined, sheet: NamedSheet | null | undefined, termId: string): Pick<RoomSheet, "rooms"> | null {
  const out = fileSeatsMap(files ?? NO_FILES, "min");
  const own = thisTermSheet(sheet, termId);
  fillMissingSeats(out, own?.rooms);
  if (sheet && own !== sheet) fillMissingSeats(out, sheet.rooms);
  if (!out.size) return null;
  const labels = new Map(files ? filesRoomLabels(files) : []);
  for (const r of sheet?.rooms ?? []) {
    const key = normalizeRoom(r.room);
    if (key && r.room && !labels.has(key)) labels.set(key, r.room.trim());
  }
  return { rooms: [...out].map(([key, seats]) => ({ room: labels.get(key) ?? key, seats })) };
}

/** Normalized real room → the seats in effect now: a saved override (`caps`) when one exists, else this term's file
 *  seats (the smaller typed number), then `sheet` only for rooms the files have no number for. Callers pass
 *  termSeatsSheet so another term's workbook fills only those unknown rooms. An empty base with only `sheet` is this
 *  term's Room capacity rows (or the helper). Placeholder rooms and unusable numbers are left out. */
function seatsNowOf(
  caps: Caps | null | undefined,
  sheet?: Pick<RoomSheet, "rooms"> | null,
  base?: FileRooms | null,
): Map<string, number> {
  const saved = fileSeatsMap(base ?? NO_FILES, "min");
  fillMissingSeats(saved, sheet?.rooms);
  for (const c of caps ?? []) {
    const key = c.key || normalizeRoom(c.room);
    if (key && !isPlaceholderRoom(c.room) && validSeats(c.seats)) saved.set(key, c.seats);
  }
  return saved;
}

/** The real rooms that have a number in effect now (seatsNowOf's keys): the rooms withSavedSeatsLowered holds to the
 *  lower of the stored seats and that number. A restore leaves their claimed seats to that occupancy check
 *  (run-rooms.ts runRoomsProblem `heldNow`), so a Rooms change after the build never refuses rows that still fit. */
export function seatsNowRooms(caps: Caps | null | undefined, sheet?: Pick<RoomSheet, "rooms"> | null): ReadonlySet<string> {
  return new Set(seatsNowOf(caps, sheet).keys());
}

function applySeatsNow(ds: Dataset, saved: Map<string, number>): Dataset {
  if (!saved.size) return ds;
  /** The seats to read for `room` stored with `seats`, or undefined when they stay as stored. */
  const lower = (room: string | undefined, seats: number | undefined): number | undefined => {
    if (!room || isPlaceholderRoom(room)) return undefined;
    const now = saved.get(normalizeRoom(room));
    return now !== undefined && (!seats || seats <= 0 || now < seats) ? now : undefined;
  };
  let changed = false;
  const sections = ds.sections.map((s) => {
    const own = lower(s.room, s.roomCapacity);
    const meetings = s.meetings.map((m) => {
      const n = lower(m.room, m.roomCapacity);
      return n === undefined ? m : { ...m, roomCapacity: n };
    });
    if (own === undefined && meetings.every((m, i) => m === s.meetings[i])) return s;
    changed = true;
    return { ...s, ...(own === undefined ? {} : { roomCapacity: own }), meetings };
  });
  if (!changed) return ds;
  const out = { ...ds, sections };
  STORED_OF.set(out, storedSeatsOf(ds));
  return out;
}

/** 2026-11-10 (the owner's rule: a room's seats at one moment are a hard limit; review finding 5): the dataset a run
 *  is stored on, with each real room's seats read as the LOWER of the number stored with the run and the seats in
 *  effect now (a saved override, else this term's file/sheet seats: seatsNowOf / termSeatsSheet). Never raises above
 *  the override or the term's file/sheet number. Another term's workbook fills only rooms this term has no number
 *  for. A room the run stored no seats for takes the number now (no limit is higher than any). A raised capacity
 *  changes nothing: the run was built and checked against the stored number, and only a new build reads the higher
 *  one (withRoomCaps). Placeholder rooms (TBA, REMOTE) never pool, so a number saved for one is ignored. Only the
 *  room seats change; a section's limit (`capacity`) and its typed max stay as stored. Every save on an existing run
 *  (store.ts createVersion, restoreRun, edits.ts askUndo) and the Dashboard's room figure read the run through this,
 *  so a room lowered after the build — including a cleared override that falls back to this term's file seats, or to
 *  another term's workbook for a room this term never numbered — is flagged and never filled past its new number. The
 *  SAME object when nothing is lower. `base` is this term's uploaded files (latest dataset); omit it when `sheet`
 *  already is termSeatsSheet. */
export function withSavedSeatsLowered(
  ds: Dataset,
  caps: readonly Pick<RoomCap, "key" | "room" | "seats">[],
  sheet?: Pick<RoomSheet, "rooms"> | null,
  base?: FileRooms | null,
): Dataset {
  return applySeatsNow(ds, seatsNowOf(caps, sheet, base));
}

/** PR 4a review finding 2 (2026-11-10; the owner's rule: Erin always sees a real room overflow): the run's dataset with
 *  each room's seats as the lower of the run's and the seats in effect now (withSavedSeatsLowered above, the helper the
 *  server's saves and the Dashboard use), and a key naming the seats that actually bound ("" when none is lower). No
 *  override and no sheet: the run's own. PR 4a.1 review (MAJOR 2): ONE rule from the dataset as stored plus the seats
 *  now, whichever dataset the caller holds: given one already lowered (the Exports page's, at Mark final) it starts
 *  again from the stored one (storedSeatsOf), so the auto-filed copy's identity (archiveInputKey seatsKey) is the same
 *  from Mark final and from "File this run's outputs now", and a raised capacity since is read as the stored seats
 *  again. AppProvider useRunData (Results, Exports, Review, the Grid; it says when the seats are not read yet:
 *  seats-now.ts), auto-archive.ts archiveRunOutputs, the server's advisor workbooks. */
export function runSeats(
  ds: Dataset | null,
  caps: readonly Pick<RoomCap, "key" | "room" | "seats">[] | null,
  sheet?: Pick<RoomSheet, "rooms"> | null,
  base?: FileRooms | null,
): { dataset: Dataset | null; key: string } {
  if (!ds) return { dataset: ds, key: "" };
  const stored = storedSeatsOf(ds);
  const saved = seatsNowOf(caps, sheet, base);
  if (!saved.size) return { dataset: stored, key: "" };
  const lowered = applySeatsNow(stored, saved);
  if (lowered === stored) return { dataset: stored, key: "" };
  // one pass over the run: a room→seats map, not a scan of every section for every saved room
  const binds = new Map<string, number>();
  const consider = (room: string | undefined, seats: number | undefined) => {
    if (!room || isPlaceholderRoom(room)) return;
    const key = normalizeRoom(room);
    const now = key ? saved.get(key) : undefined;
    if (now !== undefined && (!seats || seats <= 0 || now < seats)) binds.set(key, now);
  };
  for (const s of stored.sections) {
    consider(s.room, s.roomCapacity);
    for (const m of s.meetings) consider(m.room, m.roomCapacity);
  }
  const key = [...binds.entries()]
    .map(([k, n]) => `${k}=${n}`)
    .sort()
    .join(",");
  return { dataset: lowered, key };
}

// a dataset's room sheet rows and their seats, as store.ts checks them (DATASET_ROOMS_MAX, MAX_ENROLLMENT_MAX)
const SHEET_ROWS_MAX = 2000;
const SHEET_SEATS_MAX = 100_000;

/** 2026-11-09 (the owner's room rule, scheduler/room_moves.py; review finding): the rooms only the room sheet names are
 *  rooms a room recommendation may send a meeting to (Dataset.rooms, read at the convert). Before a build they follow
 *  the Rooms page, so a recommendation never names a room staff took off or a seat count they changed: a row for a room no longer on
 *  the workspace's rooms on file (`sheet`; removeRoom) is dropped unless it has a saved capacity, a saved capacity
 *  replaces the sheet's seats, and the rooms on file and the rooms added on the Rooms page (a saved capacity for a
 *  room neither the sheet nor a section names) join. `sheet` null or missing (no rooms on file yet, or an older
 *  server's answer) drops nothing. Rooms the sections name are seated by withRoomCaps, as before. The SAME object
 *  when nothing changes, so a build keeps its dataset id. */
export function withRoomsOnFile(
  ds: Dataset,
  sheet: Pick<RoomSheet, "rooms"> | null | undefined,
  caps: readonly Pick<RoomCap, "key" | "room" | "seats">[],
): Dataset {
  const seats = seatsByRoom(caps);
  const onFile = sheet ? new Set(sheet.rooms.map((r) => normalizeRoom(r.room))) : null;
  const named = new Set(ds.sections.flatMap((s) => [s.room ?? "", ...s.meetings.map((m) => m.room ?? "")]).map(normalizeRoom).filter(Boolean));
  const rows: { room: string; seats: number }[] = [];
  const seen = new Map<string, number>(); // normalized room -> its row in `rows`
  const add = (room: string, n: number, own = false) => {
    const key = normalizeRoom(room);
    if (!key || !Number.isInteger(n) || n < 1 || n > SHEET_SEATS_MAX) return;
    const at = seen.get(key);
    if (at !== undefined) {
      // 2026-11-19 (review of #153, LOW 3): a dataset stored before 2026-11-10 can list one room on two rows; its
      // own rows read the smaller one (as filesSeatsByRoom and roomSheetRooms do), not the first. Only ever lower.
      const next = seats.get(key) ?? n;
      if (own && next < rows[at].seats) rows[at] = { room: rows[at].room, seats: next };
      return;
    }
    seen.set(key, rows.length);
    rows.push({ room: room.trim(), seats: seats.get(key) ?? n });
  };
  for (const r of ds.rooms ?? []) {
    const key = normalizeRoom(r.room);
    if (onFile && !onFile.has(key) && !seats.has(key)) continue; // taken off the rooms on file
    add(r.room, r.seats, true);
  }
  for (const r of sheet?.rooms ?? []) add(r.room, r.seats);
  for (const c of caps) if (!named.has(c.key || normalizeRoom(c.room))) add(c.room, c.seats);
  const out = rows.slice(0, SHEET_ROWS_MAX);
  const before = ds.rooms ?? [];
  if (out.length === before.length && out.every((r, i) => r.room === before[i].room && r.seats === before[i].seats)) return ds;
  if (!out.length) {
    const rest = { ...ds };
    delete rest.rooms;
    return rest;
  }
  return { ...ds, rooms: out };
}

/** Normalized real room -> the seats a `{rooms}` list gives it, as withSheetSeats reads them: whole numbers from 1 to
 *  SHEET_SEATS_MAX, the smaller one for a room listed twice, never a placeholder. */
function sheetSeatsOf(sheet: Pick<RoomSheet, "rooms"> | null | undefined): Map<string, number> {
  const known = new Map<string, number>();
  for (const r of sheet?.rooms ?? []) {
    if (!r.room || isPlaceholderRoom(r.room) || !Number.isInteger(r.seats) || r.seats < 1 || r.seats > SHEET_SEATS_MAX) continue;
    const key = normalizeRoom(r.room);
    if (key) known.set(key, Math.min(known.get(key) ?? r.seats, r.seats));
  }
  return known;
}

/** 2026-11-19 (review of #153, LOW 5): the dataset with the term's seats on every row that names a real room and
 *  carries none: a section's room, and a meeting's own room. The engine seats such rows itself at every op
 *  (scheduler/room_moves.py with_sheet_seats, this function's twin), so it planned to the number while the dataset the
 *  run is stored on had none, and the save refused the build ("…'s seats are missing from this run's sections").
 *  `sheet` is the term's seats as GET …/rooms answers them (`termSheet`, termSeatsSheet: this term's files, then its
 *  own sheet, then the workspace's workbook only for rooms this term has no number for): the number a save reads. Only
 *  a missing or 0 `roomCapacity` is filled. A number the files give is never replaced, a room listed twice gives the
 *  smaller one, and a placeholder (TBA, REMOTE) never gets seats. Runs BEFORE withRoomCaps, which works the limit out
 *  again from the seats and puts a saved capacity over them. No sheet (an older server's answer) fills nothing. The
 *  SAME object when nothing changes, so a build keeps its dataset id.
 *  A dataset from before round 9 records no typed max, so withRoomCaps cannot work its limit out again. There a
 *  section with no limit (`capacity` 0) in a filled room takes the room's seats as its limit, as the engine's twin
 *  does (derived when capacity == section_limit(max, 0)). A room with a saved capacity (`caps`) is left to
 *  withRoomCaps, so the saved number is the limit, as before. */
export function withSheetSeats(ds: Dataset, sheet: Pick<RoomSheet, "rooms"> | null | undefined, caps?: Caps): Dataset {
  const known = sheetSeatsOf(sheet);
  if (!known.size) return ds;
  const legacy = !recordsMaxOf(ds);
  const saved = seatsByRoom(caps ?? []);
  /** The seats to give a row in `room` that carries `seats`, or undefined when it stays as it is. */
  const fill = (room: string | undefined, seats: number | undefined): number | undefined =>
    !room || isPlaceholderRoom(room) || (seats ?? 0) > 0 ? undefined : known.get(normalizeRoom(room));
  let changed = false;
  const sections = ds.sections.map((s) => {
    const own = fill(s.room, s.roomCapacity);
    const meetings = s.meetings.map((m) => {
      const n = fill(m.room, m.roomCapacity);
      return n === undefined ? m : { ...m, roomCapacity: n };
    });
    const meetingsChange = meetings.some((m, i) => m !== s.meetings[i]);
    if (own === undefined && !meetingsChange) return s;
    changed = true;
    const out: Section = { ...s };
    if (own !== undefined) {
      out.roomCapacity = own;
      if (legacy && s.capacity === 0 && !saved.has(normalizeRoom(s.room ?? ""))) out.capacity = own;
    }
    if (meetingsChange) out.meetings = meetings;
    return out;
  });
  return changed ? { ...ds, sections } : ds;
}

// ---------- round 10 (K4): a section's Max Enrollment set in the app, per term ----------
/** A max set on Rooms › Sections: a whole number from 1 to this (the bound of a room's seats). */
export const SECTION_MAX_LIMIT = ROOM_SEATS_MAX;
/** Section maxes one term keeps. */
export const SECTION_MAXES_MAX = 1000;
/** A section key sent with a max ("90-801 A1"): at most this many characters. */
export const SECTION_KEY_MAX = 60;
export const SECTION_MAX_ERROR = `Enter a whole number from 1 to ${SECTION_MAX_LIMIT}, or clear it to use the uploaded Maximum Enrollment.`;
/** The Sections table for staff below admin, and on a term that is final or archived. */
export const READ_ONLY_SECTIONS = "Read only: an admin changes a section's max or room while the term is open.";
export const validSectionMax = (v: unknown): v is number => validSeats(v);
/** Trimmed (round 10, integration): the saved key is trimmed, so a course or section with stray spaces in the files
 *  still matches its max. */
export const sectionKeyOf = (s: Pick<Section, "course" | "section">): string => `${String(s.course ?? "").trim()} ${String(s.section ?? "").trim()}`;
/** The term's section maxes as the build reads them: section key -> max. */
export type SectionMaxes = Readonly<Record<string, Pick<SectionMax, "max">>>;

/** The dataset with the term's section maxes applied, BEFORE withRoomCaps (round 10, K4): the room rule then applies,
 *  so a section's limit is the smaller of its max set here and its room's seats. Whether the dataset records the typed
 *  max is worked out on the dataset as uploaded: one that does gets the max set here as its `maxEnrollment` (and the
 *  limit worked out again with the files' room seats); an older one, whose `capacity` may be a max, gets the smaller
 *  of the max set here and its room's seats as its `capacity`. The SAME object when nothing changes, so a build with
 *  no section max keeps its dataset id. */
export function withSectionMax(ds: Dataset, maxes: SectionMaxes | null | undefined): Dataset {
  const by = new Map(Object.entries(maxes ?? {}).flatMap(([k, v]) => (validSectionMax(v?.max) ? [[k, v.max] as const] : [])));
  if (!by.size) return ds;
  const recordsMax = recordsMaxOf(ds);
  let changed = false;
  const sections = ds.sections.map((s) => {
    const max = by.get(sectionKeyOf(s));
    if (max === undefined) return s;
    const capacity = sectionLimit(max, s.roomCapacity);
    if (capacity === s.capacity && (!recordsMax || s.maxEnrollment === max)) return s;
    changed = true;
    return recordsMax ? { ...s, maxEnrollment: max, capacity } : { ...s, capacity };
  });
  return changed ? { ...ds, sections } : ds;
}

/** The page's saved maxes (round 11: or rooms) after one row's autosave answered (round 10 review): only that row's
 *  key is taken from the answer, so an older answer arriving after a newer one (saves of different rows) can't drop
 *  another row's value. */
export function withSavedSectionMax<V>(prev: Readonly<Record<string, V>>, key: string, answer: Readonly<Record<string, V>> | null | undefined): Record<string, V> {
  const next = { ...prev };
  const v = answer?.[key];
  if (v) next[key] = v;
  else delete next[key];
  return next;
}

// ---------- round 11: a section moved to another room, per term ----------
/** Section rooms one term keeps. */
export const SECTION_ROOMS_MAX = 1000;
export const SECTION_ROOM_ERROR = "Name the room with its building and number, e.g. HBH 1006, or clear it to use the uploaded room.";
/** Twin of metrics.py is_placeholder_room: blank, TBA, TBD, REMOTE or ONLINE is no room (the engine never shares a
 *  max there), so the Rooms page flags it. */
export const isPlaceholderRoom = (room: string | null | undefined): boolean => !String(room ?? "").trim() || /\b(TBA|TBD|REMOTE|ONLINE)\b/i.test(String(room));
/** Round 2 re-review (2026-10-31, #114): the room a meeting carries when nobody typed one for its row. A placeholder,
 *  so it never pools and never inherits the section's room (policy G). Twin: models.py NO_ROOM. */
export const NO_ROOM = "TBA";
/** The dataset as the room count reads it (round 2 re-review): without the engine's `meetingRooms` mark the convert
 *  dropped every later row's room (datasets stored before meetings kept their rooms), so those meetings are TBA, not
 *  the first row's room, which pooled them falsely until the files were converted again. The SAME object when nothing
 *  changes. Twin: webapi.dataset_from_json. */
export function withLegacyMeetingRooms(ds: Dataset): Dataset {
  if (ds.meetingRooms === true) return ds;
  let changed = false;
  const sections = ds.sections.map((s) => {
    if (!s.room?.trim() || !s.meetings.slice(1).some((m) => !m.room)) return s;
    changed = true;
    return { ...s, meetings: s.meetings.map((m, i) => (i === 0 || m.room ? m : { ...m, room: NO_ROOM })) };
  });
  return changed ? { ...ds, sections } : ds;
}
/** The term's section rooms as the build reads them: section key -> room. */
export type SectionRooms = Readonly<Record<string, Pick<SectionRoom, "room">>>;

/** Round 2 re-review (2026-10-31, #114): the rooms a section's later rows name on their own, with their seats (a
 *  placeholder such as TBA left out). The room count gates seats there (over-max.ts roomSeatsOf), so the Rooms page
 *  lists and seats them too. */
const meetingRooms = (s: Pick<Section, "meetings">) => s.meetings.filter((m) => m.room && !isPlaceholderRoom(m.room)).map((m) => ({ room: m.room!.trim(), seats: m.roomCapacity ?? 0 }));

/** The files' seats for a room, by normalized name: the dataset's room sheet rows first, else any section already in
 *  that room with roomCapacity. */
export function filesSeatsByRoom(ds: Pick<Dataset, "rooms" | "sections">): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (const r of ds.rooms ?? []) {
    if (r.seats <= 0) continue;
    const key = normalizeRoom(r.room);
    if (!key) continue;
    const prev = out.get(key);
    out.set(key, prev === undefined ? r.seats : Math.min(prev, r.seats));
  }
  for (const s of ds.sections) {
    const key = normalizeRoom(s.room ?? "");
    if (key && !out.has(key) && s.roomCapacity && s.roomCapacity > 0) out.set(key, s.roomCapacity);
  }
  for (const s of ds.sections) {
    for (const m of meetingRooms(s)) if (!out.has(normalizeRoom(m.room)) && m.seats > 0) out.set(normalizeRoom(m.room), m.seats);
  }
  return out;
}

/** A room's name as the files spell it, by normalized name: the first section's in that room, else the sheet row's.
 *  The engine's same-room count (metrics.py shared_room_groups) matches the string upper-cased, not normalized, and
 *  never respells a section's room to the sheet's (school_bundle.apply_room_caps keeps Building + Room Number), so a
 *  moved section must carry the sections' spelling or it would stop sharing a max with the room's other sections
 *  (round 11 review). */
function filesRoomLabels(ds: Pick<Dataset, "rooms" | "sections">): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const s of ds.sections) {
    const room = (s.room ?? "").trim();
    const key = normalizeRoom(room);
    if (key && !out.has(key)) out.set(key, room);
  }
  for (const s of ds.sections) {
    for (const m of meetingRooms(s)) if (!out.has(normalizeRoom(m.room))) out.set(normalizeRoom(m.room), m.room);
  }
  for (const r of ds.rooms ?? []) {
    const key = normalizeRoom(r.room);
    if (key && !out.has(key)) out.set(key, r.room.trim());
  }
  return out;
}

/** The dataset with the term's section rooms applied, BEFORE withSectionMax and withRoomCaps (round 11): `room` becomes
 *  the saved one (spelled as the files spell it, else as saved) and `roomCapacity` the files' seats for that room
 *  (deleted, never 0, when the files don't know it: then the limit is the max alone). The limit itself is worked out
 *  again by withRoomCaps from the new seats. The SAME object when nothing changes (a saved room equal to the uploaded
 *  one changes nothing), so a build keeps its dataset id. */
export function withSectionRoom(ds: Dataset, rooms: SectionRooms | null | undefined): Dataset {
  const entries = Object.entries(rooms ?? {}).filter(([, v]) => typeof v?.room === "string" && normalizeRoom(v.room) !== "");
  if (!entries.length) return ds;
  const by = new Map(entries.map(([k, v]) => [k, v.room] as const));
  const seats = filesSeatsByRoom(ds);
  const labels = filesRoomLabels(ds);
  let changed = false;
  const sections = ds.sections.map((s) => {
    const saved = by.get(sectionKeyOf(s));
    if (saved === undefined) return s;
    const key = normalizeRoom(saved);
    const room = labels.get(key) ?? saved.trim();
    const roomCapacity = seats.get(key);
    if (room === (s.room ?? "").trim() && (roomCapacity ?? 0) === (s.roomCapacity ?? 0)) return s;
    changed = true;
    const out: Section = { ...s, room };
    if (roomCapacity) out.roomCapacity = roomCapacity;
    else delete out.roomCapacity;
    return out;
  });
  return changed ? { ...ds, sections } : ds;
}

/** The dataset as the next build sees it: the term's section rooms, then its section maxes, then the edited room
 *  capacities (the build's own order, build-choices.ts). 2026-11-19 (review of #153, LOW 5): with the term's seats
 *  (`termSheet`, GET …/rooms) on a room the files name without any, before the capacities, as the build does. */
const nextBuild = (
  ds: Dataset,
  caps: readonly RoomCap[],
  maxes: SectionMaxes | undefined,
  rooms: SectionRooms | undefined,
  termSheet?: Pick<RoomSheet, "rooms"> | null,
): Dataset => withRoomCaps(withSheetSeats(withSectionMax(withSectionRoom(ds, rooms), maxes), termSheet, caps), caps);

/** One row of Rooms › Sections: a section of this term's files with its max as uploaded, the max set here, its room
 *  as uploaded and as moved here, its room's seats and the limit the next build works out; or a max or room set for a
 *  section this upload doesn't have (`inUpload` false, listed so it can be cleared). */
export interface SectionRow {
  key: string;
  /** The room the next build uses: the one moved to here, else the uploaded one. */
  room: string;
  uploadedRoom: string;
  editedRoom: SectionRoom | null;
  uploadedMax: number | null;
  edited: SectionMax | null;
  roomSeats: number | null;
  limit: number;
  /** Round 11: a note beside the limit when the section was moved to a room whose seats the files don't know, or
   *  on a dataset from before round 9 (whose limit stays the uploaded room's). */
  limitNote: string | null;
  inUpload: boolean;
}

/** Whether the room saved here is another room than the uploaded one (the same room spelled otherwise is not). */
export const roomDiffers = (r: Pick<SectionRow, "uploadedRoom" | "editedRoom">): boolean =>
  !!r.editedRoom && normalizeRoom(r.editedRoom.room) !== normalizeRoom(r.uploadedRoom);

/** The Sections table's rows: every section of the files (one per key, in course order), then the maxes and rooms
 *  set for sections they don't have. `termSheet` (GET …/rooms; 2026-11-19): the term's seats for a room the files name
 *  without any, so the seats and the limit shown are the next build's (nextBuild). */
export function sectionRows(
  ds: Dataset | null,
  caps: readonly RoomCap[],
  maxes: Readonly<Record<string, SectionMax>>,
  rooms: Readonly<Record<string, SectionRoom>> = {},
  termSheet?: Pick<RoomSheet, "rooms"> | null,
): SectionRow[] {
  const applied = ds ? nextBuild(ds, caps, maxes, rooms, termSheet) : null;
  const recordsMax = ds ? recordsMaxOf(ds) : false;
  const rows: SectionRow[] = [];
  const seen = new Set<string>();
  for (const [i, s] of (ds?.sections ?? []).entries()) {
    const key = sectionKeyOf(s);
    if (seen.has(key)) continue;
    seen.add(key);
    const a = applied!.sections[i];
    const roomSeats = a.roomCapacity && a.roomCapacity > 0 ? a.roomCapacity : null;
    const row: SectionRow = {
      key,
      room: (a.room ?? "").trim(),
      uploadedRoom: (s.room ?? "").trim(),
      editedRoom: rooms[key] ?? null,
      uploadedMax: recordsMax ? (s.maxEnrollment ?? null) : s.capacity || null,
      edited: maxes[key] ?? null,
      roomSeats,
      limit: a.capacity,
      limitNote: null,
      inUpload: true,
    };
    // moved to a room the files give no seats for: a dataset that records the max is held to the max alone; an older
    // one keeps the uploaded room's limit at every move (withRoomCaps.limitOf only lowers it) until the files are
    // uploaded again
    if (roomDiffers(row) && (roomSeats === null || !recordsMax)) row.limitNote = recordsMax ? "limit: the max alone" : "limit: from the uploaded room until the files are uploaded again";
    rows.push(row);
  }
  const byKey = (a: SectionRow, b: SectionRow) => a.key.localeCompare(b.key, "en", { numeric: true });
  const extra = [...new Set([...Object.keys(maxes), ...Object.keys(rooms)])]
    .filter((k) => !seen.has(k))
    .map(
      (key): SectionRow => ({
        key,
        room: rooms[key]?.room ?? "",
        uploadedRoom: "",
        editedRoom: rooms[key] ?? null,
        uploadedMax: null,
        edited: maxes[key] ?? null,
        roomSeats: null,
        limit: 0,
        limitNote: null,
        inUpload: false,
      }),
    );
  return [...rows.sort(byKey), ...extra.sort(byKey)];
}

/** Why a row needs a look: "No room" (blank or a placeholder such as TBA), "Room not in the files (seats unknown)",
 *  "Room smaller than the max (38 < 40)"; null when none of these. A section the upload lacks has no room problem. */
export function sectionProblem(r: SectionRow): string | null {
  if (!r.inUpload) return null;
  if (!r.room) return "No room";
  if (isPlaceholderRoom(r.room)) return `No room (${r.room})`;
  if (r.roomSeats === null) return "Room not in the files (seats unknown)";
  const max = r.edited?.max ?? r.uploadedMax;
  if (max && r.roomSeats < max) return `Room smaller than the max (${r.roomSeats} < ${max})`;
  return null;
}

/** The rows that matter by default ("Needs a look"): a saved max or room that differs from the uploaded one, a room
 *  problem, or a section the upload lacks. A saved value equal to the uploaded one has no effect, so it is not here.
 *  2026-11-20 (the owner: Erin does not need notes about classes no program uses): with `use` (program-use.ts
 *  programCourses; null or missing = every class), a room problem alone lists only a class the programs use. A saved
 *  max, a moved room and a row the upload lacks are always listed: a person set them here. */
export const flaggedSectionRows = (rows: readonly SectionRow[], use: ReadonlySet<string> | null = null): SectionRow[] =>
  rows.filter(
    (r) =>
      !r.inUpload ||
      (r.edited && r.edited.max !== r.uploadedMax) ||
      roomDiffers(r) ||
      (sectionProblem(r) !== null && isProgramSection(use, r.key)),
  );

/** Course -> its rows, in the rows' order (the "All sections" view's collapsible groups). A plain loop: Object.groupBy
 *  is missing from older Safari. */
export function sectionsByCourse(rows: readonly SectionRow[]): [course: string, rows: SectionRow[]][] {
  const out: [string, SectionRow[]][] = [];
  const at = new Map<string, SectionRow[]>();
  for (const r of rows) {
    const course = r.key.split(" ")[0];
    let list = at.get(course);
    if (!list) {
      list = [];
      at.set(course, list);
      out.push([course, list]);
    }
    list.push(r);
  }
  return out;
}

/** The rooms the move control offers: every Rooms row's name (the sheet's rooms, saved capacities and rooms sections
 *  already name) but a placeholder (TBA: "No room" by another name), in the rows' order. A new room is added under
 *  Room capacities first. */
export const roomOptions = (rows: readonly RoomRow[]): string[] => rows.filter((r) => !isPlaceholderRoom(r.room)).map((r) => r.room);

/** One row of the Rooms page: a room this term's sections use, one the room sheet lists, or one edited for the
 *  workspace that neither names (`source` "added": only a saved capacity). `sheetSeats` is the number the term's files
 *  give (the room sheet, else the typed room Capacity; null when neither does); `edited` the saved capacity;
 *  `sections` the sections in it (moved ones included) with their limit as the next build works it out.
 *  `termSeats` (2026-11-19): the term's seats (`termSheet`) for a real room the files give no number, the one the
 *  next build seats its sections with (withSheetSeats); set only on such a row, so the page can say where the
 *  limit comes from. */
export interface RoomRow {
  key: string;
  room: string;
  source: "files" | "added";
  sheetSeats: number | null;
  termSeats?: number;
  edited: RoomCap | null;
  sections: { key: string; limit: number; maxEnrollment: number | null }[];
}

/** The Rooms page's rows, sorted by room: every room the dataset's room sheet lists or its sections name (placeholder
 *  rooms like TBA too, as typed) plus every edited room. `termSheet` (GET …/rooms; 2026-11-19): the term's seats for a
 *  room the files name without any, read for the sections' limits (nextBuild) and shown on the row (`termSeats`). */
export function roomRows(
  ds: Dataset | null,
  caps: readonly RoomCap[],
  maxes?: SectionMaxes,
  rooms?: SectionRooms,
  termSheet?: Pick<RoomSheet, "rooms"> | null,
): RoomRow[] {
  const byKey = new Map<string, RoomRow>();
  const edits = new Map(caps.map((c) => [c.key || normalizeRoom(c.room), c]));
  // the rooms the files know: the sheet's rows and the rooms sections are uploaded in (a room only a move or a saved
  // capacity names is "added": it can be removed once nothing is in it)
  const files = new Set([
    ...(ds?.rooms ?? []).map((r) => normalizeRoom(r.room)),
    ...(ds?.sections ?? []).flatMap((s) => [normalizeRoom(s.room ?? ""), ...meetingRooms(s).map((m) => normalizeRoom(m.room))]),
  ]);
  const row = (key: string, room: string): RoomRow => {
    const r = byKey.get(key) ?? { key, room, source: files.has(key) ? "files" : "added", sheetSeats: null, edited: edits.get(key) ?? null, sections: [] };
    byKey.set(key, r);
    return r;
  };
  // round 11: the sheet's rooms first, so a room no section uses is listed and names are spelled as the sheet does
  // 2026-11-19 (review of #153, LOW 3): a room on two rows shows the smaller number (as filesSeatsByRoom reads it)
  for (const r of ds?.rooms ?? []) {
    const key = normalizeRoom(r.room);
    if (!key || !(r.seats > 0)) continue;
    const listed = row(key, r.room.trim());
    listed.sheetSeats = listed.sheetSeats === null ? r.seats : Math.min(listed.sheetSeats, r.seats);
  }
  // round 10 (K4): the limits as the next build works them out, the term's section rooms and maxes first
  const applied = ds ? nextBuild(ds, caps, maxes, rooms, termSheet) : null;
  for (const [i, s] of (applied?.sections ?? []).entries()) {
    const key = normalizeRoom(s.room ?? "");
    if (!key) continue;
    const r = row(key, (s.room ?? "").trim());
    // the files' seats for the room come from the section as uploaded, not from a cap or a move applied since
    const uploaded = ds!.sections[i];
    if (r.sheetSeats === null && uploaded.roomCapacity && uploaded.roomCapacity > 0 && normalizeRoom(uploaded.room ?? "") === key) r.sheetSeats = uploaded.roomCapacity;
    r.sections.push({ key: sectionKeyOf(s), limit: s.capacity, maxEnrollment: s.maxEnrollment ?? null });
  }
  // round 2 re-review (2026-10-31, #114): a room only later rows name gates seats too, so it is listed with its seats
  // and the sections meeting there (once each)
  for (const [i, s] of (applied?.sections ?? []).entries()) {
    for (const m of meetingRooms(s)) {
      const key = normalizeRoom(m.room);
      const r = row(key, m.room);
      const uploaded = meetingRooms(ds!.sections[i]).find((u) => normalizeRoom(u.room) === key);
      if (r.sheetSeats === null && uploaded && uploaded.seats > 0) r.sheetSeats = uploaded.seats;
      if (!r.sections.some((x) => x.key === sectionKeyOf(s))) r.sections.push({ key: sectionKeyOf(s), limit: s.capacity, maxEnrollment: s.maxEnrollment ?? null });
    }
  }
  for (const [key, cap] of edits) {
    if (!byKey.has(key)) row(key, cap.room);
  }
  // the term's seats for a room the files give no number: what the next build seats its sections with
  const termSeats = sheetSeatsOf(termSheet);
  for (const r of byKey.values()) {
    const n = r.sheetSeats === null && !isPlaceholderRoom(r.room) ? termSeats.get(r.key) : undefined;
    if (n !== undefined) r.termSeats = n;
  }
  return [...byKey.values()].sort((a, b) => a.room.localeCompare(b.room, "en", { numeric: true }));
}

/** What Upload sends with a convert (`roomOverrides`, rooms.py room_overrides_from): one {room, seats} per edit. */
export const roomOverrides = (caps: readonly Pick<RoomCap, "room" | "seats">[]): { room: string; seats: number }[] =>
  caps.slice(0, ROOM_CAPS_MAX).map((c) => ({ room: cutWhole(c.room, ROOM_NAME_MAX), seats: c.seats })); // round 9: whole characters

// ---------- round 10 (K2): a saved capacity the files disagree with, at a convert ----------
const driftSource = (d: RoomDrift) => (d.typed ? "courses tab" : "room sheet");
/** Upload's line for one room: "HBH 1006: the room sheet says 60, your saved capacity is 45; kept 45." */
export const driftLine = (d: RoomDrift): string =>
  `${d.room}: the ${driftSource(d)} says ${d.sheet}, your saved capacity is ${d.saved}; kept ${d.saved}.`;
/** The admin's button: clear the saved capacity, so the files' number is the room's seats again. */
export const driftButton = (d: RoomDrift): string => `Use the ${d.typed ? "courses tab's" : "sheet's"} ${d.sheet}`;
/** The line once cleared: the convert on screen still has the saved number, the next build works the limit out again. */
export const driftCleared = (d: RoomDrift): string =>
  `${d.room}: the saved capacity is cleared; the next build uses the ${driftSource(d)}'s ${d.sheet} seats.`;

// ---------- Ask: a Room capacity workbook updates the saved numbers (2026-10-30) ----------
/** What a saved room capacity means, in the Rooms page's terms: Ask's card shows it before anything is saved, because
 *  the sheet's numbers become saved capacities, not the files (r2 critique 8). */
export const ROOM_CAPS_MEANING =
  "A saved room capacity wins over the files for every term of this workspace and takes effect at the next build.";

/** One room the sheet changes. `before` is the seats in effect now (the saved capacity, else the files'; null when
 *  neither knows the room), `after` the sheet's. `action` is what to save: the sheet's seats, or null when the sheet
 *  agrees with the files, so a saved capacity is cleared instead of kept as an override nobody needs. `sections` are
 *  the term's sections in that room with their limit as the next build works it out, before and after; `red` when the
 *  sheet's seats fall below a section's enrolled count. */
export interface RoomSheetRow {
  key: string;
  room: string;
  before: number | null;
  after: number;
  action: number | null;
  sections: { key: string; limitBefore: number; limitAfter: number; enrolled: number }[];
  red: boolean;
  isNew: boolean;
}
export interface RoomSheetPlan {
  rows: RoomSheetRow[];
  /** Rooms this term knows (files or saved) that the sheet doesn't list: left as they are. */
  notInFile: { room: string; seats: number | null }[];
  /** Sheet rows that change nothing. */
  unchanged: number;
  /** Sheet rows whose seats can't be saved (above ROOM_SEATS_MAX): never sent. */
  cannotSave: { room: string; seats: number }[];
}

/** The preview of a Room capacity workbook against this term (pure): which rooms change, what to save for each, and
 *  the limits of the sections in them, worked out by roomRows exactly as the Rooms page and the next build do.
 *  `enrolled` (section key -> count) replaces the dataset's own `enrolled`, e.g. with the run on screen's counts. A
 *  room listed twice on the sheet: the smaller of its rows, as filesSeatsByRoom reads the files. `termSheet`
 *  (GET …/rooms; 2026-11-19): the term's seats for a room the files name without any, so the limits and a row's
 *  `before` are the Rooms page's. It changes the words only: what is saved for a room is worked out as before. */
export function roomSheetPlan(
  ds: Dataset | null,
  caps: readonly RoomCap[],
  sheet: readonly { room: string; seats: number }[],
  opts: { maxes?: SectionMaxes; rooms?: SectionRooms; enrolled?: ReadonlyMap<string, number>; termSheet?: Pick<RoomSheet, "rooms"> | null } = {},
): RoomSheetPlan {
  const files = ds ? filesSeatsByRoom(ds) : new Map<string, number>();
  const saved = seatsByRoom(caps);
  const known = new Map(roomRows(ds, caps, opts.maxes, opts.rooms, opts.termSheet).map((r) => [r.key, r]));
  const enrolledOf = new Map<string, number>();
  for (const s of ds?.sections ?? []) if (!enrolledOf.has(sectionKeyOf(s))) enrolledOf.set(sectionKeyOf(s), s.enrolled ?? 0);
  const chosen = new Map<string, { room: string; seats: number }>();
  for (const r of sheet) {
    const key = normalizeRoom(r.room);
    if (!key) continue;
    const prev = chosen.get(key);
    if (!prev) chosen.set(key, { room: r.room, seats: r.seats });
    else if (r.seats < prev.seats) chosen.set(key, { room: prev.room, seats: r.seats });
  }
  const changes = new Map<string, { room: string; before: number | null; after: number; action: number | null }>();
  const cannotSave: RoomSheetPlan["cannotSave"] = [];
  let unchanged = 0;
  for (const r of chosen.values()) {
    const key = normalizeRoom(r.room);
    const fileSeats = files.get(key) ?? null;
    const before = saved.get(key) ?? fileSeats;
    if (before === r.seats) {
      unchanged++;
      continue;
    }
    // only a saved capacity can differ from the files here, so null always clears one
    const action = r.seats === fileSeats ? null : r.seats;
    if (action !== null && !validSeats(action)) cannotSave.push({ room: r.room, seats: r.seats });
    else changes.set(key, { room: known.get(key)?.room ?? r.room.trim(), before: before ?? known.get(key)?.termSeats ?? null, after: r.seats, action });
  }
  // every change at once: a room's capacity moves only the sections in that room, so one roomRows after is enough
  const afterCaps: RoomCap[] = caps.filter((c) => !changes.has(c.key || normalizeRoom(c.room)));
  for (const [key, c] of changes) if (c.action !== null) afterCaps.push({ key, room: c.room, seats: c.action, updatedBy: "", updatedAt: "" });
  const after = new Map(roomRows(ds, afterCaps, opts.maxes, opts.rooms, opts.termSheet).map((r) => [r.key, r]));
  const rows = [...changes].map(([key, c]): RoomSheetRow => {
    const limits = new Map((after.get(key)?.sections ?? []).map((s) => [s.key, s.limit]));
    const sections = (known.get(key)?.sections ?? []).map((s) => ({
      key: s.key,
      limitBefore: s.limit,
      limitAfter: limits.get(s.key) ?? s.limit,
      enrolled: opts.enrolled?.get(s.key) ?? enrolledOf.get(s.key) ?? 0,
    }));
    return { key, ...c, sections, red: sections.some((s) => c.after < s.enrolled), isNew: !known.has(key) };
  });
  const byRoom = (a: { room: string }, b: { room: string }) => a.room.localeCompare(b.room, "en", { numeric: true });
  const notInFile = [...known.values()]
    .filter((r) => !chosen.has(r.key) && !isPlaceholderRoom(r.room))
    .map((r) => ({ room: r.room, seats: r.edited?.seats ?? r.sheetSeats ?? r.termSeats ?? null }));
  return { rows: rows.sort(byRoom), notInFile, unchanged, cannotSave };
}
