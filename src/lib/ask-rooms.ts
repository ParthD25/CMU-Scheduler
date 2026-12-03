// Ask's room edits (2026-11-05; the owner's rule: after the first setup, staff add, remove or resize a room on the
// Rooms tab OR ask the chatbot, without re-uploading a Room capacity workbook). Pure: node:test runs it.
//
// How a request gets here: the staff Ask route reads a sentence about a room with parseRoomCommand BEFORE the student
// forms, the data answers and the model, so "set HBH 1002 to 40 seats" never reaches a parser that knows courses only.
// A write becomes ONE preview card (RoomPlan) with the room, the seats before and after, the limits of the sections in
// it as the next build works them out, and the save Apply sends; the person applies it with one click through the
// Rooms page's own route (PATCH /api/terms/{t}/rooms {rooms: [{room, seats, expect}], via: "ask"}: the same
// authorization, the same validation, the same settings.room_capacity chain entry and room_capacity_changed audit row,
// marked via Ask), and undoes it with one. Removing a room on file for the workspace is the Rooms page's own Remove
// (PATCH …/rooms {room, remove: true}; PR #131 review, Codex). Reads ("what rooms do we have", "how many seats does
// HBH 1002 have") answer from the store: the saved capacities and the term's files (a term with none yet: the
// workspace's rooms on file), read exactly as the Rooms page reads them (rooms.ts roomRows), so Ask's numbers are the
// Rooms page's. 2026-11-19: with the term's seats too (rooms.ts termSeatsSheet, the page's `termSheet`), so a room the
// files name without seats has the limit and the seats the Rooms page shows and the next build uses.
import { normalize } from "./advisor-ask";
import { isPlaceholderRoom, normalizeRoom, ROOM_SEATS_ERROR, roomRows, roomSheetPlan, roomsOnFileDataset, type RoomRow, type SectionMaxes, type SectionRooms, termSeatsSheet, validSeats } from "./rooms";
import type { Assignment, Dataset, RoomCap, RoomSheet } from "./types";

// ---------- intents ----------

export type RoomIntent =
  /** "set HBH 1002 to 40 seats": the room's seats become `seats` (a saved capacity, for every term of the workspace). */
  | { kind: "room_set"; room: string; seats: number }
  /** "add room HBH 2008 with 35 seats"; `seats` null when the sentence names none (asked back). */
  | { kind: "room_add"; room: string; seats: number | null }
  /** "remove room HBH 2008": a room nothing uses this term leaves the list: one added in the app (its saved capacity
   *  with it), or one on file for the workspace (off the rooms on file, as the Rooms page's Remove takes it). */
  | { kind: "room_remove"; room: string }
  /** "clear HBH 1002's capacity", "use the sheet's number for HBH 1002": the saved capacity goes, the files' seats stand. */
  | { kind: "room_clear"; room: string }
  /** "what rooms do we have". */
  | { kind: "room_list" }
  /** "how many seats does HBH 1002 have", "what is in HBH 1002". */
  | { kind: "room_seats"; room: string };

export type RoomWriteIntent = Extract<RoomIntent, { kind: "room_set" | "room_add" | "room_remove" | "room_clear" }>;
export type RoomReadIntent = Extract<RoomIntent, { kind: "room_list" | "room_seats" }>;
export const isRoomWrite = (it: RoomIntent): it is RoomWriteIntent => it.kind !== "room_list" && it.kind !== "room_seats";

// ---------- the typed forms (no model) ----------

const LEAD = String.raw`^\s*(?:(?:please|pls|kindly)\s+|(?:can|could|would|will)\s+you\s+(?:please\s+)?|i\s+(?:want|need|would\s+like)\s+(?:you\s+)?to\s+)?`;
const END = String.raw`(?:\s*,?\s+(?:please|pls|thanks|thank\s+you))?\s*[.!?]?\s*$`;
/** A room as the files name it: a building code and a number ("HBH 1002", "hbh-1006", "HBH A301", "GHC 4215",
 *  "DH 2210A"; without a space, at most three letters: "hbh1006", never an Andrew ID like "test0004"). Never one of
 *  the small words that can stand before a number ("to 40"; round 8: "how many students are over 30" asks an age,
 *  never the seats of a room called OVER 30). */
const ROOM = String.raw`((?!(?:rooms?|to|at|in|on|for|the|a|an|with|of|is|seats?|has|from|by|and|or|now|be|over|under|above|below|than|about|around|aged?)\b)(?:[A-Za-z]{1,8}[\s-]+[A-Za-z]?\d{1,5}[A-Za-z]?|[A-Za-z]{1,3}\d{1,5}[A-Za-z]?))`;
const SEATS = String.raw`(\d{1,7})`;
const SEAT_WORD = String.raw`(?:\s*(?:seats?|students?|people|places?|chairs?|spots?))?`;
const CAP_WORD = String.raw`(?:capacity|seats?|seat\s+count|size|max|limit|cap)`;
const SHEET = String.raw`(?:the\s+)?(?:room\s+)?(?:sheet|file|files|upload|workbook)(?:'s)?(?:\s+(?:number|seats|capacity|value))?`;
const ROOM_LIST_WORDS = String.raw`(?:the\s+)?(?:rooms?(?:\s+(?:list|page|tab))?|list|workspace)`;

const re = (s: string) => new RegExp(s, "i");
/** Between the room and the number it is set to: a joining word or sign, or at least a space, never nothing (so "set
 *  HBH 2008" is not read as HBH 200 with 8 seats). */
const TO = String.raw`(?:\s*(?:to|at|=|:|->|→|as|with|is|be|should\s+be|down\s+to|up\s+to)\s*|\s+)`;
const SET_FORMS: RegExp[] = [
  // set [the capacity of] [room] HBH 1002 ['s capacity] [to] 40 [seats]
  re(`${LEAD}(?:set|change|update|make|bump|raise|lower|increase|decrease|reduce|cap|resize)\\s+(?:the\\s+)?(?:${CAP_WORD}\\s+(?:of|for|on|in)\\s+)?(?:room\\s+)?${ROOM}(?:'s)?(?:\\s+${CAP_WORD})?${TO}(?:now\\s+)?${SEATS}${SEAT_WORD}(?:\\s+(?:now|from\\s+now\\s+on|going\\s+forward))?${END}`),
  // give HBH 1002 40 seats
  re(`${LEAD}give\\s+(?:room\\s+)?${ROOM}\\s+${SEATS}${SEAT_WORD}${END}`),
  // [room] HBH 1002 [capacity] [now] has | holds | seats | is | = | : 40 [seats] [now]
  re(`^\\s*(?:the\\s+)?(?:room\\s+)?${ROOM}(?:'s)?(?:\\s+${CAP_WORD})?\\s*(?:now\\s+)?(?:has|holds|seats|fits|is|=|:|->|→|should\\s+be|becomes|is\\s+now|now\\s+has|now\\s+seats|has\\s+now)\\s*(?:now\\s+)?${SEATS}${SEAT_WORD}(?:\\s+now)?${END}`),
  // the capacity of HBH 1002 is 40
  re(`^\\s*(?:the\\s+)?${CAP_WORD}\\s+(?:of|for|in|on)\\s+(?:room\\s+)?${ROOM}\\s+(?:is|=|:|should\\s+be|becomes|is\\s+now)\\s*(?:now\\s+)?${SEATS}${SEAT_WORD}(?:\\s+now)?${END}`),
];
const ADD_WITH_SEATS = re(
  `${LEAD}(?:add|create|register|include|new)\\s+(?:a\\s+|the\\s+)?(?:new\\s+)?(?:room\\s+)?(?:called\\s+|named\\s+)?${ROOM}(?:\\s*[,(:]\\s*|\\s+(?:with|that\\s+(?:has|seats|holds)|seating|holding|of|at|for|=|->|→)\\s+|\\s+)${SEATS}${SEAT_WORD}\\s*\\)?(?:\\s+to\\s+${ROOM_LIST_WORDS})?${END}`,
);
const ADD_NO_SEATS = re(`${LEAD}(?:add|create|register|include|new)\\s+(?:a\\s+|the\\s+)?(?:new\\s+)?room\\s+(?:called\\s+|named\\s+)?${ROOM}(?:\\s+to\\s+${ROOM_LIST_WORDS})?${END}`);
const REMOVE = re(`${LEAD}(?:remove|delete|drop|take\\s+(?:out|off|away)|get\\s+rid\\s+of|forget)\\s+(?:the\\s+)?(?:room\\s+)?${ROOM}(?:\\s+(?:from|off)\\s+${ROOM_LIST_WORDS})?(?:\\s+as\\s+a\\s+room)?${END}`);
const CLEAR_FORMS: RegExp[] = [
  // clear [the] [saved] capacity of | for HBH 1002
  re(`${LEAD}(?:clear|reset|forget|remove|drop|undo|delete)\\s+(?:the\\s+)?(?:saved\\s+|edited\\s+|app\\s+|your\\s+|my\\s+|our\\s+)?(?:${CAP_WORD}|override|number|edit)\\s+(?:of|for|on|in)\\s+(?:room\\s+)?${ROOM}${END}`),
  // clear | reset [room] HBH 1002 ['s capacity] [back to the sheet's number]
  re(`${LEAD}(?:clear|reset)\\s+(?:the\\s+)?(?:room\\s+)?${ROOM}(?:'s)?(?:\\s+(?:${CAP_WORD}|override|number|edit))?(?:\\s+(?:back\\s+)?to\\s+${SHEET})?${END}`),
  // use the sheet's number for HBH 1002
  re(`${LEAD}(?:use|take|go\\s+back\\s+to|keep)\\s+${SHEET}\\s+for\\s+(?:room\\s+)?${ROOM}${END}`),
  // put | set HBH 1002 back to the sheet
  re(`${LEAD}(?:put|set|take)\\s+(?:room\\s+)?${ROOM}(?:'s\\s+(?:${CAP_WORD}|number))?\\s+back\\s+to\\s+${SHEET}${END}`),
];
const LIST_FORMS: RegExp[] = [
  re(`${LEAD}(?:what|which)\\s+rooms\\s+(?:do\\s+we\\s+(?:have|use)|are\\s+there|does\\s+this\\s+term\\s+(?:have|use)|do\\s+(?:we|they)\\s+have|exist|are\\s+(?:on\\s+file|saved|known|in\\s+use|listed|available))(?:\\s+(?:this\\s+term|on\\s+file|in\\s+this\\s+workspace|here))?${END}`),
  re(`${LEAD}(?:list|show|show\\s+me|give\\s+me|tell\\s+me)\\s+(?:the\\s+|all\\s+(?:the\\s+)?|our\\s+|every\\s+)?rooms?(?:\\s+(?:we\\s+have|on\\s+file|this\\s+term|and\\s+(?:their\\s+)?(?:seats|capacities)|with\\s+(?:their\\s+)?(?:seats|capacities)|list))?${END}`),
  re(`^\\s*(?:the\\s+)?(?:rooms?(?:\\s+list)?|room\\s+(?:capacities|list)|(?:what|which)\\s+rooms)\\s*\\??\\s*$`),
  re(`${LEAD}how\\s+many\\s+rooms(?:\\s+(?:do\\s+we\\s+have|are\\s+there|does\\s+this\\s+term\\s+(?:have|use)|are\\s+(?:on\\s+file|saved|in\\s+use)))?${END}`),
];
const SEATS_FORMS: RegExp[] = [
  // how many seats does | in HBH 1002 [have]
  re(`${LEAD}how\\s+many\\s+(?:seats|people|students|chairs|places)\\s+(?:does|do|can|will|is|are|in|for|has|fit\\s+in|fits?\\s+in|does\\s+room|are\\s+in|are\\s+there\\s+in)\\s+(?:there\\s+in\\s+|in\\s+)?(?:room\\s+)?${ROOM}(?:\\s+(?:have|hold|seat|fit|take|got|has))?${END}`),
  // what is the capacity of HBH 1002 · capacity of HBH 1002
  re(`${LEAD}(?:what(?:'s|\\s+is)\\s+(?:the\\s+)?)?(?:${CAP_WORD}|seat\\s+count)\\s+(?:of|for|in|on)\\s+(?:room\\s+)?${ROOM}${END}`),
  // how big is HBH 1002
  re(`${LEAD}how\\s+(?:big|large)\\s+is\\s+(?:room\\s+)?${ROOM}${END}`),
  // HBH 1002's capacity? · room HBH 1002 seats
  re(`^\\s*(?:room\\s+)?${ROOM}(?:'s)?\\s+(?:${CAP_WORD}|seat\\s+count)\\s*\\??\\s*$`),
  // what is in HBH 1002 · which sections meet in HBH 1002 · who uses HBH 1002 · tell me about HBH 1002
  re(`${LEAD}(?:what(?:'s|\\s+is)|(?:what|which)\\s+(?:sections?|classes?|courses?)\\s+(?:are|is|meets?|use|uses|are\\s+in|meet\\s+in|is\\s+in)|who\\s+(?:is|uses|meets|teaches)|what\\s+(?:meets|is\\s+scheduled|classes?\\s+(?:are|meet)))\\s+(?:in\\s+)?(?:room\\s+)?${ROOM}${END}`),
  re(`${LEAD}(?:tell\\s+me\\s+about|show\\s+(?:me\\s+)?|info\\s+(?:on|about)|details\\s+(?:of|for|on))\\s+(?:room\\s+)?${ROOM}${END}`),
];

/** "HBH 1002" as the files would spell it: one space between the building and the number, upper case. */
export const roomLabel = (raw: string): string =>
  raw
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, " ")
    .replace(/^([A-Z]+)(\d)/, "$1 $2");

/** The sentence as the parsers read it: normalized (advisor-ask.ts), one space between words, straight apostrophes. */
const clean = (q: string) => normalize(q).replace(/[‘’]/g, "'").trim().replace(/\s+/g, " ");

/** The request as one of the room forms, or null when it is about something else (the student forms get their turn). */
export function parseRoomCommand(question: string): RoomIntent | null {
  const q = clean(question);
  if (!q || q.length > 300) return null;
  for (const form of LIST_FORMS) if (form.test(q)) return { kind: "room_list" };
  // reads before writes: "how many seats does HBH 1002 have" names a room and no number to set
  for (const form of SEATS_FORMS) {
    const m = form.exec(q);
    if (m) return { kind: "room_seats", room: roomLabel(m[1]) };
  }
  for (const form of CLEAR_FORMS) {
    const m = form.exec(q);
    if (m) return { kind: "room_clear", room: roomLabel(m[1]) };
  }
  let m = ADD_WITH_SEATS.exec(q);
  if (m) return { kind: "room_add", room: roomLabel(m[1]), seats: Number(m[2]) };
  m = ADD_NO_SEATS.exec(q);
  if (m) return { kind: "room_add", room: roomLabel(m[1]), seats: null };
  for (const form of SET_FORMS) {
    m = form.exec(q);
    if (m) return { kind: "room_set", room: roomLabel(m[1]), seats: Number(m[2]) };
  }
  m = REMOVE.exec(q);
  if (m) return { kind: "room_remove", room: roomLabel(m[1]) };
  return null;
}

// ---------- the plan ----------

/** One room the plan changes. `before` is the seats in effect now (the saved capacity, else the files'; null when
 *  neither knows the room), `after` the seats in effect once applied (null: the room leaves the list), `action` what
 *  Apply saves (the seats, or null to clear the saved capacity), `expect` the saved seats this preview saw (null: none
 *  saved), so the save skips the room when someone changed it since. `sections` are the term's sections in the room with
 *  their limit as the next build works it out, before and after; `red` when the new seats fall below a section's
 *  current count. The sheet card (AskRoomSheet.tsx) shows rows of this shape too. `onFile` (PR #131 review, Codex): the
 *  room is on the workspace's rooms on file, so Apply is the Rooms page's own Remove (PATCH …/rooms {room, remove:
 *  true}: off the rooms on file for every later term, its saved capacity with it) rather than a capacity save; no Undo
 *  puts a room back on file, so the card offers none. */
export interface RoomChangeRow {
  key: string;
  room: string;
  before: number | null;
  after: number | null;
  action: number | null;
  expect: number | null;
  sections: { key: string; limitBefore: number; limitAfter: number; enrolled: number }[];
  red: boolean;
  isNew: boolean;
  onFile?: boolean;
}

export interface RoomPlan {
  /** What the row does, for the card's words and its confirm: a room resized, added, removed, or back to the files. */
  kind: "set" | "add" | "remove" | "clear";
  rows: RoomChangeRow[];
  /** The card's first sentence: the room, the seats before and after, the limits that move, and that nothing changes
   *  until Apply, which the next build uses. */
  intro: string;
  /** The caller may apply it (an admin with edit rights): the route says. */
  canApply: boolean;
}

/** What the plan reads: the term's files, the workspace's rooms on file, the saved capacities, its section maxes and
 *  moved sections (the Rooms page's own inputs), and the seats taken per section (the run's placed count plus the
 *  files' enrolled) for the red flag. */
export interface RoomWorld {
  /** The term's own files (its newest dataset); null before its first upload. */
  ds: Dataset | null;
  /** The workspace's rooms on file (workspaces/{w}.roomSheet; null or absent before the first Room capacity upload).
   *  A term with no files reads its rooms from here, as the Rooms page does; and these are the rooms the Rooms page's
   *  Remove takes off the list, so they are kept apart from the term's own files (PR #131 review, Codex: wrapped as
   *  the term's dataset they read as "in this term's files" and could never be removed through Ask). */
  sheet?: RoomSheet | null;
  caps: readonly RoomCap[];
  maxes?: SectionMaxes;
  rooms?: SectionRooms;
  enrolled?: ReadonlyMap<string, number>;
  /** 2026-11-19: the term's id. With it the rows read the term's seats (rooms.ts termSeatsSheet, what GET …/rooms
   *  answers as `termSheet`) for a room the files name without any, as the Rooms page and the build do. */
  termId?: string;
}

/** Section key -> seats taken: the run's placed students plus the files' `enrolled` (seats held outside the run). */
export function seatsTakenOf(ds: Pick<Dataset, "sections">, assignments: readonly Assignment[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of ds.sections) {
    const key = `${String(s.course ?? "").trim()} ${String(s.section ?? "").trim()}`;
    if (!out.has(key)) out.set(key, s.enrolled ?? 0);
  }
  for (const a of assignments) out.set(a[2], (out.get(a[2]) ?? 0) + 1);
  return out;
}

/** The dataset the rows are read from: the term's own files, else the rooms on file as a dataset with nothing but
 *  rooms (rooms.ts roomsOnFileDataset), exactly as the Rooms page reads a term before its first upload. */
const datasetOf = (w: RoomWorld): Dataset | null => w.ds ?? (w.sheet ? roomsOnFileDataset(w.sheet) : null);
/** The normalized names of the rooms on file (the Rooms page's onFileKeys). */
const onFileOf = (w: RoomWorld): Set<string> => new Set((w.sheet?.rooms ?? []).map((r) => normalizeRoom(r.room)));
/** The term's seats as the Rooms page gets them (GET …/rooms `termSheet`): worked out for a term with files and an id. */
const termSheetOf = (w: RoomWorld) => (w.ds && w.termId ? termSeatsSheet(w.ds, w.sheet, w.termId) : null);
/** The Rooms page's rows, with `caps` as the saved capacities. */
const rowsOf = (w: RoomWorld, caps: readonly RoomCap[] = w.caps): RoomRow[] => roomRows(datasetOf(w), caps, w.maxes, w.rooms, termSheetOf(w));
const known = (w: RoomWorld) => new Map(rowsOf(w).map((r) => [r.key, r]));
/** The seats the files give a row, else the term's seats for a room the files give no number (the next build's). */
const unsaved = (r: RoomRow): number | null => r.sheetSeats ?? r.termSeats ?? null;
/** The seats in effect for a Rooms row: the saved capacity, else the files', else the term's. */
const inEffect = (r: RoomRow): number | null => r.edited?.seats ?? unsaved(r);
/** Where the term's seats for a room the files give no number come from, in the Rooms page's words. */
const ON_FILE = "the rooms on file";
/** What a row's sheet seats are read from: the term's files, or (a term with none yet) the rooms on file. */
const filesWord = (w: RoomWorld): string => (w.ds ? "the files" : "the rooms on file");
/** Where a row's seats come from, in the Rooms page's words. */
const sourceOf = (r: RoomRow, w: RoomWorld): string =>
  r.edited
    ? r.sheetSeats !== null
      ? `saved capacity; ${filesWord(w)} say ${r.sheetSeats}`
      : r.termSeats !== undefined
        ? `saved capacity; ${ON_FILE} say ${r.termSeats}`
        : "saved capacity, added here"
    : r.sheetSeats !== null
      ? filesWord(w)
      : r.termSeats !== undefined
        ? ON_FILE
        : "no seats known";
const seatsText = (n: number | null) => (n === null ? "no seats known" : `${n} seat${n === 1 ? "" : "s"}`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The reply for a room the term doesn't know. */
export const roomNotFound = (room: string) => `I don't see a room called ${room} in this term's files or the saved rooms. Say "what rooms do we have" for the list.`;
/** A room the files name can't be removed (the files are the source of truth, and a re-upload would bring it back). */
export const roomFromFiles = (room: string, sheetSeats: number | null, saved: boolean) =>
  `${room} is in this term's files, so it can't be removed: a re-upload would bring it straight back.${saved ? ` To go back to the files' ${sheetSeats ?? "number"}, say: clear ${room}'s capacity.` : ""}`;
/** A room with sections in it can't be removed. */
export const roomInUse = (room: string, sections: readonly string[]) =>
  `${room} has ${plural(sections.length, "section")} in it this term (${sections.join(", ")}); move them to another room first (Rooms › Sections), then remove the room.`;
/** "add room HBH 2008" with no seats. */
export const roomSeatsMissing = (room: string) => `How many seats does ${room} have? Say: add room ${room} with 35 seats.`;
/** What a saved capacity means, for every write's card (the Rooms page's own sentence, rooms.ts ROOM_CAPS_MEANING, in
 *  fewer words). */
export const NEXT_BUILD = "Nothing changes until you press Apply; the next Build uses it.";
/** The line a saved change ends with (the card says it after Apply). A room taken off the rooms on file has no Undo
 *  (nothing puts a room back on file), so the way back is said: add it again, as a saved capacity. */
export const savedLine = (row: Pick<RoomChangeRow, "room" | "before" | "after" | "onFile">): string =>
  row.onFile
    ? `Removed ${row.room} from the rooms on file; every later term starts without it.${row.before !== null ? ` To bring it back, say: add room ${row.room} with ${row.before} seats.` : ""}`
    : row.after === null
      ? `Removed ${row.room} from the room list; its saved capacity went with it.`
      : `Saved ${row.room}: ${seatsText(row.before)} → ${seatsText(row.after)}. The next Build uses it.`;
/** The line an undo ends with. */
export const undoneLine = (row: Pick<RoomChangeRow, "room" | "before" | "after">): string =>
  row.after === null ? `Undone: ${row.room} is back on the room list with ${seatsText(row.before)}.` : `Undone: ${row.room} is back at ${seatsText(row.before)}. The next Build uses it.`;

const limitsText = (sections: RoomChangeRow["sections"]): string => {
  const moved = sections.filter((s) => s.limitBefore !== s.limitAfter);
  if (!moved.length) return sections.length ? " No section limit changes." : "";
  return ` Section limits: ${moved.map((s) => `${s.key} ${s.limitBefore || "no max"} → ${s.limitAfter || "no max"}${s.enrolled > s.limitAfter && s.limitAfter > 0 ? ` (${s.enrolled} taken)` : ""}`).join(", ")}.`;
};

export type RoomPlanResult = { plan: RoomPlan } | { answer: string };

/**
 * One write intent as a plan against the rooms in effect (pure): the row Apply saves, with the words. `canApply` is the
 * route's: an admin with edit rights. An intent that changes nothing, names a room the term doesn't know, or asks for
 * something the Rooms page refuses too (removing a room only the term's files name, or one with sections in it)
 * answers in one sentence instead, never a card with nothing to apply.
 */
export function roomPlanOf(it: RoomWriteIntent, w: RoomWorld, canApply: boolean): RoomPlanResult {
  const rows = known(w);
  const key = normalizeRoom(it.room);
  if (!key) return { answer: "Name the room with its building and number, e.g. HBH 1006." };
  const row = rows.get(key) ?? null;
  const label = row?.room ?? it.room;
  const savedSeats = row?.edited?.seats ?? null;

  if (it.kind === "room_set" || it.kind === "room_add") {
    if (it.seats === null) return { answer: roomSeatsMissing(label) };
    if (!validSeats(it.seats)) return { answer: ROOM_SEATS_ERROR };
    if (row && isPlaceholderRoom(row.room)) return { answer: `${row.room} is a placeholder, not a room; a placeholder never has seats.` };
    const sp = roomSheetPlan(datasetOf(w), w.caps, [{ room: label, seats: it.seats }], { maxes: w.maxes, rooms: w.rooms, enrolled: w.enrolled, termSheet: termSheetOf(w) });
    if (!sp.rows.length) {
      return { answer: `${label} already has ${seatsText(it.seats)} (${row ? sourceOf(row, w) : "saved"}). Nothing to change.` };
    }
    const r = sp.rows[0];
    const out: RoomChangeRow = { key: r.key, room: r.room, before: r.before, after: r.after, action: r.action, expect: savedSeats, sections: r.sections, red: r.red, isNew: r.isNew };
    let intro: string;
    if (r.isNew) {
      intro = `${r.room} isn't in this term's files or the saved rooms: this adds it with ${seatsText(r.after)}, listed as "Added here" on Rooms, for every term of this workspace. ${NEXT_BUILD}`;
    } else {
      const lead = it.kind === "room_add" ? `${r.room} is already listed (${seatsText(r.before)}, ${sourceOf(row!, w)}): its capacity becomes ${seatsText(r.after)}` : `${r.room}: ${seatsText(r.before)} → ${seatsText(r.after)}`;
      const how =
        r.action === null
          ? ` (${filesWord(w)}' number; the saved capacity is cleared)`
          : row!.sheetSeats !== null && row!.sheetSeats !== r.after
            ? ` (${filesWord(w)} say ${row!.sheetSeats}; a saved capacity wins, for every term of this workspace)`
            : row!.sheetSeats === null && row!.termSeats !== undefined && row!.termSeats !== r.after
              ? ` (${ON_FILE} say ${row!.termSeats}; a saved capacity wins, for every term of this workspace)`
              : " (a saved capacity, for every term of this workspace)";
      intro = `${lead}${how}.${limitsText(r.sections)}${r.red ? " In red: the new seats are below a section's current count." : ""} ${NEXT_BUILD}`;
    }
    return { plan: { kind: r.isNew ? "add" : "set", rows: [out], intro, canApply } };
  }

  if (!row) return { answer: roomNotFound(it.room) };
  const sectionKeys = row.sections.map((s) => s.key);

  if (it.kind === "room_remove") {
    // the Rooms page's own rule (rooms/page.tsx RoomsTable): a room only this term's files name is never removed; a
    // room with sections in it says to move them first; a room on file for the workspace that nothing uses goes off
    // the rooms on file through the page's Remove (rooms-store.removeRoom), a room added here through a cleared
    // capacity (PR #131 review, Codex: the rooms on file used to read as "in this term's files" and were refused)
    const onFile = onFileOf(w).has(key);
    if (row.source === "files" && !onFile) return { answer: roomFromFiles(row.room, row.sheetSeats, !!row.edited) };
    if (sectionKeys.length) return { answer: roomInUse(row.room, sectionKeys) };
    if (onFile) {
      const fileSeats = w.sheet?.rooms.find((r) => normalizeRoom(r.room) === key)?.seats ?? null;
      const inTermFiles = !!w.ds && row.source === "files";
      const out: RoomChangeRow = { key: row.key, room: row.room, before: inEffect(row), after: null, action: null, expect: savedSeats, sections: [], red: false, isNew: false, onFile: true };
      const what = `${seatsText(fileSeats)} on file${row.edited ? `, saved capacity ${row.edited.seats}` : ""}`;
      const also = `${row.edited ? "; its saved capacity goes with it" : ""}${inTermFiles ? "; this term's files keep it until their next upload" : ""}`;
      return { plan: { kind: "remove", rows: [out], intro: `Takes ${row.room} (${what}) off the rooms on file for every later term${also}. Nothing changes until you press Apply.`, canApply } };
    }
    if (!row.edited) return { answer: `${row.room} has nothing saved to remove.` };
    const out: RoomChangeRow = { key: row.key, room: row.room, before: row.edited.seats, after: null, action: null, expect: row.edited.seats, sections: [], red: false, isNew: false };
    return { plan: { kind: "remove", rows: [out], intro: `Removes ${row.room} (added here, ${seatsText(row.edited.seats)}) from the room list; its saved capacity goes with it. Nothing changes until you press Apply.`, canApply } };
  }

  // room_clear: the saved capacity goes; the files' seats stand (an added room nothing uses leaves the list). On a term
  // with no files of its own the seats are the rooms on file (filesWord; PR #131 review, Bugbot)
  if (!row.edited) {
    const now = row.sheetSeats !== null ? `${filesWord(w)}' ${row.sheetSeats} is in use` : row.termSeats !== undefined ? `${ON_FILE}' ${row.termSeats} is in use` : `${filesWord(w)} give it no seats`;
    return { answer: `${row.room} has no saved capacity; ${now}. Nothing to change.` };
  }
  if (row.source === "added" && !sectionKeys.length) {
    const out: RoomChangeRow = { key: row.key, room: row.room, before: row.edited.seats, after: null, action: null, expect: row.edited.seats, sections: [], red: false, isNew: false };
    return { plan: { kind: "remove", rows: [out], intro: `${row.room} was added here with ${seatsText(row.edited.seats)} and ${filesWord(w)} don't know it: clearing its capacity removes it from the room list. Nothing changes until you press Apply.`, canApply } };
  }
  const afterRows = new Map(rowsOf(w, w.caps.filter((c) => (c.key || normalizeRoom(c.room)) !== key)).map((r) => [r.key, r]));
  const limits = new Map((afterRows.get(key)?.sections ?? []).map((s) => [s.key, s.limit]));
  const sections = row.sections.map((s) => ({ key: s.key, limitBefore: s.limit, limitAfter: limits.get(s.key) ?? s.limit, enrolled: w.enrolled?.get(s.key) ?? 0 }));
  // 2026-11-19: a room the files give no number goes back to the term's seats, the number the next build uses
  const after = unsaved(row);
  const out: RoomChangeRow = { key: row.key, room: row.room, before: row.edited.seats, after, action: null, expect: row.edited.seats, sections, red: after !== null && sections.some((s) => after < s.enrolled), isNew: false };
  const how =
    after === null
      ? ` (${filesWord(w)} give it no seats: the sections in it are held to their max alone)`
      : row.sheetSeats === null
        ? ` (${filesWord(w)} give it no seats: back to ${ON_FILE}' number)`
        : ` (back to ${filesWord(w)}' number)`;
  return { plan: { kind: "clear", rows: [out], intro: `${row.room}: ${seatsText(row.edited.seats)} → ${seatsText(after)}${how}.${limitsText(sections)} ${NEXT_BUILD}`, canApply } };
}

// ---------- the reads ----------

/** Rooms listed in one answer before "and N more". */
export const ROOM_LIST_MAX = 60;

/** "what rooms do we have": every room the Rooms page lists, with the seats in effect, where they come from, and the
 *  sections in it this term. */
export function roomListAnswer(w: RoomWorld, termName: string): string {
  const rows = rowsOf(w);
  const real = rows.filter((r) => !isPlaceholderRoom(r.room));
  const placeholders = rows.filter((r) => isPlaceholderRoom(r.room));
  if (!real.length) return `${termName} has no rooms on file yet: no section names a room, the files have no room sheet, and no room capacity is saved. Add one with: add room HBH 1006 with 30 seats.`;
  const saved = real.filter((r) => r.edited).length;
  const added = real.filter((r) => r.source === "added").length;
  const head = `${plural(real.length, "room")} this term${saved ? ` (${saved} with a saved capacity${added ? `, ${added} added here` : ""})` : ""}:`;
  const line = (r: RoomRow) => {
    const from = r.edited ? (r.source === "added" ? "added here" : r.sheetSeats !== null && r.sheetSeats !== r.edited.seats ? `saved; ${filesWord(w)} say ${r.sheetSeats}` : "saved") : r.sheetSeats !== null ? "" : r.termSeats !== undefined ? ON_FILE : "no seats known";
    const seats = inEffect(r);
    return `${r.room}: ${seats === null ? "" : `${seats} seats`}${from ? `${seats === null ? "" : " "}(${from})` : ""} · ${r.sections.length ? r.sections.map((s) => s.key).join(", ") : "no section this term"}`;
  };
  const lines = real.slice(0, ROOM_LIST_MAX).map(line);
  if (real.length > ROOM_LIST_MAX) lines.push(`…and ${real.length - ROOM_LIST_MAX} more (see Rooms).`);
  if (placeholders.length) {
    const n = placeholders.reduce((sum, r) => sum + r.sections.length, 0);
    lines.push(`${plural(n, "section")} with no room (${placeholders.map((r) => r.room).join(", ")}).`);
  }
  return [head, ...lines].join("\n");
}

/** "how many seats does HBH 1002 have": the seats in effect, where they come from, and the sections in the room with
 *  their limits as the next build works them out. */
export function roomSeatsAnswer(room: string, w: RoomWorld): string {
  const key = normalizeRoom(room);
  const row = key ? known(w).get(key) : undefined;
  if (!row) return roomNotFound(room);
  if (isPlaceholderRoom(row.room)) return `${row.room} is a placeholder, not a room: ${plural(row.sections.length, "section")} this term ${row.sections.length === 1 ? "has" : "have"} no room (${row.sections.map((s) => s.key).join(", ") || "none"}).`;
  const seats = inEffect(row);
  const sections = row.sections.length
    ? ` Sections in it this term: ${row.sections.map((s) => `${s.key} (limit ${s.limit || "no max"}${s.maxEnrollment ? `, max ${s.maxEnrollment}` : ""}${w.enrolled?.has(s.key) ? `, ${w.enrolled.get(s.key)} taken` : ""})`).join(", ")}.`
    : " No section of this term meets in it.";
  return `${row.room}: ${seatsText(seats)} (${sourceOf(row, w)}).${sections}`;
}

/** The answer to a read intent. */
export function roomAnswer(it: RoomReadIntent, w: RoomWorld, termName: string): string {
  return it.kind === "room_list" ? roomListAnswer(w, termName) : roomSeatsAnswer(it.room, w);
}

/** A write by someone who can't make it (not an admin with edit rights; the Rooms page says the same): the room's
 *  seats as they are, then who changes them. */
export function roomReadOnlyAnswer(it: RoomWriteIntent, w: RoomWorld, readOnly: string): string {
  const key = normalizeRoom(it.room);
  const row = key ? known(w).get(key) : undefined;
  return row ? `${readOnly} ${roomSeatsAnswer(it.room, w)}` : readOnly;
}
