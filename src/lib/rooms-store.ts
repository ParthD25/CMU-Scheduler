// Server only. Room capacities edited in the app (round 9): stored once per workspace on its document,
// workspaces/{id}.roomCaps[normalized room] = {room, seats, updatedBy, updatedAt}, so every term of the workspace uses
// them (Upload's convert and every build: rooms.ts). Each change is one transaction with its settings.room_capacity
// chain entry (room, before, after) and, round 10 (K5), a room_capacity_changed row in the audit log of the term it
// was changed from (marked workspace-wide); saving the number already saved writes nothing. Round 10 (K4): a section's Max
// Enrollment set in the app is the term's own, terms/{id}.sectionMax[section key] = {max, updatedBy, updatedAt}, kept
// across re-uploads; each change is one transaction with its settings.section_max chain entry and a section_max_changed
// row in the term's audit log. Round 11: a section moved to another room is the term's own too,
// terms/{id}.sectionRoom[section key] = {room, updatedBy, updatedAt}, the same transaction shape (settings.section_room,
// section_room_changed); never copied to a new term.
import { actorOf } from "./audit-actor";
import { appendAudit } from "./audit-chain";
import { adminDb, assertWritable, HttpError, liveTerm, type SignedIn } from "./firebaseAdmin";
import {
  normalizeRoom,
  ROOM_CAPS_MAX,
  ROOM_NAME_MAX,
  ROOM_SEATS_ERROR,
  roomSheetOf,
  SECTION_KEY_MAX,
  SECTION_MAX_ERROR,
  SECTION_MAXES_MAX,
  SECTION_ROOM_ERROR,
  SECTION_ROOMS_MAX,
  validSeats,
  validSectionMax,
} from "./rooms";
import { copiedAfterEdit, liveBump, termProgramCodes, writeAudit } from "./store";
import type { Transaction } from "firebase-admin/firestore";
import type { RoomCap, RoomCapsBatchAnswer, RoomSheet, SectionMax, SectionRoom, Term } from "./types";

const wsRef = (workspaceId: string) => adminDb().collection("workspaces").doc(workspaceId);

/** PR 4a.1: the capacities belong to the workspace, so a change reaches every open tab of every live term of it: the
 *  terms are read inside the change's transaction (before its first write), and seatsChanged bumps each one's
 *  term_live `seats` counter (and its programs', so an advisor's tab reads its seats again too) in the same commit.
 *  PR #153: store.ts createDataset uses the same pair when a Room capacity workbook becomes the rooms on file. */
export async function liveTermsOf(tx: Transaction, workspaceId: string): Promise<Pick<Term, "id" | "programs" | "programsInScope">[]> {
  const snap = await tx.get(adminDb().collection("terms").where("workspaceId", "==", workspaceId));
  return snap.docs
    .filter((d) => d.get("status") !== "deleted")
    .map((d) => ({ id: d.id, programs: (d.get("programs") as Term["programs"]) ?? [], programsInScope: (d.get("programsInScope") as string[]) ?? [] }));
}
export function seatsChanged(tx: Transaction, terms: readonly Pick<Term, "id" | "programs" | "programsInScope">[]): void {
  for (const t of terms) liveBump(tx, t.id, { seats: true, programs: termProgramCodes(t) });
}

/** The stored map as a list (by room), skipping anything that isn't a saved capacity. */
export function roomCapsOf(raw: unknown): RoomCap[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const out: RoomCap[] = [];
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    const c = v as Partial<RoomCap> | null;
    if (!c || typeof c.room !== "string" || !validSeats(c.seats)) continue;
    out.push({
      key,
      room: c.room,
      seats: c.seats,
      updatedBy: typeof c.updatedBy === "string" ? c.updatedBy : "",
      updatedAt: typeof c.updatedAt === "string" ? c.updatedAt : "",
    });
  }
  return out.sort((a, b) => a.room.localeCompare(b.room, "en", { numeric: true }));
}

export async function getRoomCaps(workspaceId: string): Promise<RoomCap[]> {
  return roomCapsOf((await wsRef(workspaceId).get()).get("roomCaps"));
}

/** 2026-11-05 (the owner's upload lifecycle rule): the workspace's edited capacities AND its rooms on file (the Room
 *  capacity workbook as last uploaded in any term, store.ts createDataset), from the one workspace read: what Upload's
 *  convert and the Rooms page start from. `roomSheet` null = none yet (the first setup). */
export async function getRoomsOnFile(workspaceId: string): Promise<{ roomCaps: RoomCap[]; roomSheet: RoomSheet | null }> {
  const snap = await wsRef(workspaceId).get();
  return { roomCaps: roomCapsOf(snap.get("roomCaps")), roomSheet: roomSheetOf(snap.get("roomSheet")) };
}

/** 2026-11-05: take one room off the workspace's rooms on file and clear its saved capacity (the Rooms page's Remove
 *  for a room on file that no section of this term uses: staff keep the list without re-uploading a workbook). One
 *  transaction: a settings.room_removed chain entry {room, onFile: the seats on file or null, saved: the saved
 *  capacity or null} (target workspaceId, termId) and a room_removed audit row on the term it was done from
 *  (workspace-wide). A room neither on file nor saved writes and records nothing. Answers both lists as they now are.
 *  The term's own datasets are never touched: a term whose files list the room keeps it until its next upload. */
export async function removeRoom(
  user: SignedIn,
  workspaceId: string,
  termId: string,
  body: Record<string, unknown>,
): Promise<{ roomCaps: RoomCap[]; roomSheet: RoomSheet | null }> {
  const { room, key } = roomCapBody({ ...body, seats: null });
  const ref = wsRef(workspaceId);
  return adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpError(404, "Workspace not found.");
    const raw = snap.get("roomCaps");
    const caps: Record<string, unknown> = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
    const sheet = roomSheetOf(snap.get("roomSheet"));
    const saved = roomCapsOf(caps).find((c) => c.key === key) ?? null;
    const onFile = sheet?.rooms.find((r) => normalizeRoom(r.room) === key) ?? null;
    if (!saved && !onFile) return { roomCaps: roomCapsOf(caps), roomSheet: sheet };
    // 2026-11-19 (review of #143, LOW 3): the terms are read only once something changes (still before the first write)
    const live = await liveTermsOf(tx, workspaceId);
    const update: Record<string, unknown> = {};
    if (saved) {
      delete caps[key];
      update.roomCaps = caps;
    }
    let nextSheet = sheet;
    if (onFile && sheet) {
      const rooms = sheet.rooms.filter((r) => normalizeRoom(r.room) !== key);
      nextSheet = rooms.length ? { ...sheet, rooms } : null;
      update.roomSheet = nextSheet; // null once the last room is gone: the first-setup gate asks for a workbook again
    }
    const details = { room: onFile?.room ?? saved?.room ?? room, onFile: onFile?.seats ?? null, saved: saved?.seats ?? null };
    await appendAudit(tx, actorOf(user), { type: "settings.room_removed", target: { workspaceId, termId }, details });
    writeAudit(tx, termId, user, "room_removed", { meta: { ...details, scope: "workspace", workspaceId } });
    tx.update(ref, update);
    seatsChanged(tx, live);
    return { roomCaps: roomCapsOf(caps), roomSheet: nextSheet };
  });
}

/** The body of a change, checked: a room name (1 to 80 characters, with a letter or digit) and seats (a whole
 *  number from 1 to 2000), or `seats: null` to go back to the room sheet's number. */
export function roomCapBody(body: Record<string, unknown>): { room: string; key: string; seats: number | null } {
  const room = typeof body.room === "string" ? body.room.trim() : "";
  if (!room || room.length > ROOM_NAME_MAX) throw new HttpError(400, `Name the room (1 to ${ROOM_NAME_MAX} characters).`);
  const key = normalizeRoom(room);
  if (!key) throw new HttpError(400, "Name the room with its building and number, e.g. HBH 1006.");
  if (body.seats !== null && !validSeats(body.seats)) throw new HttpError(400, ROOM_SEATS_ERROR);
  return { room, key, seats: body.seats as number | null };
}

/** Save one room's capacity for the workspace (or clear it), with its chain entry; answers the list as it now is,
 *  with the rooms on file (PR #153: so a clear told to an open tab falls back to the sheet even if GET /rooms has not
 *  landed). */
export async function setRoomCap(
  user: SignedIn,
  workspaceId: string,
  termId: string,
  body: Record<string, unknown>,
): Promise<{ roomCaps: RoomCap[]; roomSheet: RoomSheet | null }> {
  const { room, key, seats } = roomCapBody(body);
  const ref = wsRef(workspaceId);
  const db = adminDb();
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpError(404, "Workspace not found.");
    const raw = snap.get("roomCaps");
    const caps: Record<string, unknown> = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
    const current = roomCapsOf(caps).find((c) => c.key === key) ?? null;
    const before = current?.seats ?? null;
    if (before === seats) return; // the number already saved (or nothing to clear): nothing written, nothing logged
    const live = await liveTermsOf(tx, workspaceId);
    if (seats === null) delete caps[key];
    else {
      if (!current && Object.keys(caps).length >= ROOM_CAPS_MAX) {
        throw new HttpError(400, `A workspace keeps at most ${ROOM_CAPS_MAX.toLocaleString("en-US")} edited rooms. Clear one first.`);
      }
      caps[key] = { room, seats, updatedBy: user.email, updatedAt: new Date().toISOString() };
    }
    const details = { room: current?.room ?? room, before, after: seats };
    await appendAudit(tx, actorOf(user), { type: "settings.room_capacity", target: { workspaceId, termId }, details });
    // round 10 (K5): History's row, on the term it was changed from; the capacity is the whole workspace's
    writeAudit(tx, termId, user, "room_capacity_changed", { meta: { ...details, scope: "workspace", workspaceId } });
    tx.update(ref, { roomCaps: caps });
    seatsChanged(tx, live);
  });
  return getRoomsOnFile(workspaceId);
}

/** Save many rooms' capacities at once (Ask's Room capacity workbook, 2026-10-30), at most ROOM_CAPS_BATCH_MAX (the
 *  route checks): ONE transaction, the workspace read first, then ONE appendAudit with every room's
 *  settings.room_capacity entry (it reads the chain head with tx.get, and Firestore refuses a read after a write), then
 *  a room_capacity_changed row per room and the workspace write: 2N+2 writes, plus (PR 4a.1) one term_live bump per
 *  live term of the workspace (a handful: 402 + T stays well under Firestore's 500 for any real workspace). A room whose saved seats are no longer
 *  the caller's `expect` (someone changed it since the preview, or since Ask's Apply for an Undo) is skipped and named
 *  with the value it has now; the rest are applied. A room sent twice is a 400. The same number again writes nothing. */
export async function setRoomCaps(
  user: SignedIn,
  workspaceId: string,
  termId: string,
  list: readonly Record<string, unknown>[],
  opts: { via?: string } = {},
): Promise<RoomCapsBatchAnswer> {
  const items = list.map((body) => {
    const { room, key, seats } = roomCapBody(body);
    if (body.expect !== undefined && body.expect !== null && !validSeats(body.expect)) throw new HttpError(400, `${room}: ${ROOM_SEATS_ERROR}`);
    return { room, key, seats, expect: body.expect as number | null | undefined };
  });
  const keys = new Set<string>();
  for (const it of items) {
    if (keys.has(it.key)) throw new HttpError(400, `${it.room} is in the list twice; send each room once.`);
    keys.add(it.key);
  }
  const ref = wsRef(workspaceId);
  const via = opts.via ? { via: opts.via } : {};
  return adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpError(404, "Workspace not found.");
    const raw = snap.get("roomCaps");
    const caps: Record<string, unknown> = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
    const current = new Map(roomCapsOf(caps).map((c) => [c.key, c]));
    const changed: RoomCapsBatchAnswer["changed"] = [];
    const skipped: RoomCapsBatchAnswer["skipped"] = [];
    const now = new Date().toISOString();
    for (const it of items) {
      const cur = current.get(it.key);
      const before = cur?.seats ?? null;
      if (it.expect !== undefined && before !== it.expect) {
        skipped.push({ room: cur?.room ?? it.room, now: before });
        continue;
      }
      if (before === it.seats) continue;
      if (it.seats === null) delete caps[it.key];
      else {
        if (!cur && Object.keys(caps).length >= ROOM_CAPS_MAX) {
          throw new HttpError(400, `A workspace keeps at most ${ROOM_CAPS_MAX.toLocaleString("en-US")} edited rooms. Clear one first.`);
        }
        caps[it.key] = { room: it.room, seats: it.seats, updatedBy: user.email, updatedAt: now };
      }
      changed.push({ room: cur?.room ?? it.room, before, after: it.seats });
    }
    if (changed.length) {
      // 2026-11-19 (review of #143, LOW 3): the terms are read only once something changes (still before the first
      // write), so a list that changes nothing costs no read per term
      const live = await liveTermsOf(tx, workspaceId);
      const target = { workspaceId, termId };
      await appendAudit(tx, actorOf(user), changed.map((details) => ({ type: "settings.room_capacity", target, details: { ...details, ...via } })));
      for (const details of changed) writeAudit(tx, termId, user, "room_capacity_changed", { meta: { ...details, ...via, scope: "workspace", workspaceId } });
      tx.update(ref, { roomCaps: caps });
      seatsChanged(tx, live);
    }
    return { roomCaps: roomCapsOf(caps), roomSheet: roomSheetOf(snap.get("roomSheet")), changed, skipped };
  });
}

// ---------- round 10 (K4): a section's Max Enrollment, per term ----------
const termRef = (termId: string) => adminDb().collection("terms").doc(termId);

/** The stored map, skipping anything that isn't a saved max. */
export function sectionMaxOf(raw: unknown): Record<string, SectionMax> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, SectionMax> = {};
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    const m = v as Partial<SectionMax> | null;
    if (!m || !validSectionMax(m.max)) continue;
    out[key] = {
      max: m.max,
      updatedBy: typeof m.updatedBy === "string" ? m.updatedBy : "",
      updatedAt: typeof m.updatedAt === "string" ? m.updatedAt : "",
    };
  }
  return out;
}

/** The body of a change, checked: a section key as the files name it ("90-801 A1": a course and its section, 3 to 60
 *  characters) and a max (a whole number from 1 to 2000), or `max: null` to go back to the uploaded Maximum
 *  Enrollment. */
export function sectionMaxBody(body: Record<string, unknown>): { section: string; max: number | null } {
  const section = sectionKeyBody(body);
  if (body.max !== null && !validSectionMax(body.max)) throw new HttpError(400, SECTION_MAX_ERROR);
  return { section, max: body.max as number | null };
}

/** The section key of a change, checked (shared by a max and a room, round 11). */
function sectionKeyBody(body: Record<string, unknown>): string {
  const section = typeof body.section === "string" ? body.section.trim() : "";
  // a key is "<course> <section>"; no control characters, and never a Firestore-reserved "__…" name
  const control = [...section].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
  if (section.length < 3 || section.length > SECTION_KEY_MAX || !section.includes(" ") || section.startsWith("__") || control) {
    throw new HttpError(400, `Name the section as the files do, e.g. 90-801 A1 (3 to ${SECTION_KEY_MAX} characters).`);
  }
  return section;
}

/** Save one section's max for the term (or clear it): open terms only (409 otherwise, read again inside the
 *  transaction), with its chain entry and its term audit row; answers the term's maxes as they now are. The same
 *  number again (or clearing one not set) writes and records nothing. */
export async function setSectionMax(user: SignedIn, termId: string, body: Record<string, unknown>): Promise<Record<string, SectionMax>> {
  const { section, max } = sectionMaxBody(body);
  const ref = termRef(termId);
  return adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const term = liveTerm(snap);
    assertWritable(term);
    const all = sectionMaxOf(snap.get("sectionMax"));
    const before = all[section]?.max ?? null;
    if (before === max) return all;
    const next = { ...all };
    if (max === null) delete next[section];
    else {
      if (!all[section] && Object.keys(all).length >= SECTION_MAXES_MAX) {
        throw new HttpError(400, `A term keeps at most ${SECTION_MAXES_MAX.toLocaleString("en-US")} section maxes. Clear one first.`);
      }
      next[section] = { max, updatedBy: user.email, updatedAt: new Date().toISOString() };
    }
    await appendAudit(tx, actorOf(user), {
      type: "settings.section_max",
      target: { workspaceId: term.workspaceId, termId },
      details: { section, before, after: max },
    });
    // History's row (round 10, K5): the course is the key's first word, so History's course filter finds it
    writeAudit(tx, termId, user, "section_max_changed", { course: section.split(" ")[0], meta: { section, before, after: max } });
    const update: Record<string, unknown> = { sectionMax: next };
    const copied = copiedAfterEdit(term.copiedFrom, ["sectionMax"]); // round 10 (K3): no longer as copied
    if (copied) update.copiedFrom = copied;
    tx.update(ref, update);
    return next;
  });
}

// ---------- round 11: a section moved to another room, per term ----------
/** The stored map, skipping anything that isn't a saved room. */
export function sectionRoomOf(raw: unknown): Record<string, SectionRoom> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, SectionRoom> = {};
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    const r = v as Partial<SectionRoom> | null;
    if (!r || typeof r.room !== "string" || !normalizeRoom(r.room)) continue;
    out[key] = {
      room: r.room,
      updatedBy: typeof r.updatedBy === "string" ? r.updatedBy : "",
      updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : "",
    };
  }
  return out;
}

/** The body of a move, checked: a section key (as sectionMaxBody checks it) and a room (1 to 80 characters with a
 *  letter or digit, kept as sent: the page sends the files' spelling), or `room: null` to go back to the uploaded one. */
export function sectionRoomBody(body: Record<string, unknown>): { section: string; room: string | null } {
  const section = sectionKeyBody(body);
  if (body.room === null) return { section, room: null };
  const room = typeof body.room === "string" ? body.room.trim() : "";
  if (!room || room.length > ROOM_NAME_MAX || !normalizeRoom(room)) throw new HttpError(400, SECTION_ROOM_ERROR);
  return { section, room };
}

/** Move one section to another room for the term (or clear the move): open terms only (409 otherwise, read again
 *  inside the transaction), with its chain entry and its term audit row; answers the term's section rooms as they now
 *  are. The same room again (or clearing one not set) writes and records nothing. */
export async function setSectionRoom(user: SignedIn, termId: string, body: Record<string, unknown>): Promise<Record<string, SectionRoom>> {
  const { section, room } = sectionRoomBody(body);
  const ref = termRef(termId);
  return adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const term = liveTerm(snap);
    assertWritable(term);
    const all = sectionRoomOf(snap.get("sectionRoom"));
    const before = all[section]?.room ?? null;
    if (before === room) return all;
    const next = { ...all };
    if (room === null) delete next[section];
    else {
      if (!all[section] && Object.keys(all).length >= SECTION_ROOMS_MAX) {
        throw new HttpError(400, `A term keeps at most ${SECTION_ROOMS_MAX.toLocaleString("en-US")} section rooms. Clear one first.`);
      }
      next[section] = { room, updatedBy: user.email, updatedAt: new Date().toISOString() };
    }
    await appendAudit(tx, actorOf(user), {
      type: "settings.section_room",
      target: { workspaceId: term.workspaceId, termId },
      details: { section, before, after: room },
    });
    // History's row: the course is the key's first word, so History's course filter finds it
    writeAudit(tx, termId, user, "section_room_changed", { course: section.split(" ")[0], meta: { section, before, after: room } });
    tx.update(ref, { sectionRoom: next });
    return next;
  });
}
