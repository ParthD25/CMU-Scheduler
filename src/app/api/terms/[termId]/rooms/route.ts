import { HttpError, json, readBody, requireRole, requireTermAccess, route } from "@/lib/firebaseAdmin";
import { ROOM_CAPS_BATCH_MAX, roomCapsBatchSchema } from "@/lib/request-schemas";
import { roomStampOf } from "@/lib/room-decisions-store";
import { termSeatsSheet } from "@/lib/rooms";
import { getRoomCaps, getRoomsOnFile, removeRoom, sectionMaxOf, sectionRoomOf, setRoomCap, setRoomCaps, setSectionMax, setSectionRoom } from "@/lib/rooms-store";
import { datasetIfPresent, HALF_REFUSAL, loneHalfIn } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { termId: string };

/** Round 9: the room capacities edited in the app for the term's workspace (any staff member who can read the term);
 *  round 10 (K4): with the term's own section maxes (`sectionMax`); round 11: and its section rooms (`sectionRoom`),
 *  both from the term already read. 2026-11-05: and the workspace's rooms on file (`roomSheet`, null before the first
 *  upload of a Room capacity workbook), from the same workspace read. PR 4b-1: and the term's room decisions with the
 *  keys a room check is stamped with (`decisionsKey`, `roomsKey`: room-decisions-store.ts roomStampOf), so a build gives
 *  the engine the decisions and the room check the inputs its verdict names, all from these two reads. */
export const GET = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "viewer");
  const term = await requireTermAccess(user, termId);
  const onFile = await getRoomsOnFile(term.workspaceId);
  const latest = await datasetIfPresent(term.id, term.latestDatasetId);
  const termSheet = termSeatsSheet(latest?.dataset, onFile.roomSheet, term.id);
  return json({ ...onFile, termSheet, sectionMax: sectionMaxOf(term.sectionMax), sectionRoom: sectionRoomOf(term.sectionRoom), ...roomStampOf(term, onFile.roomCaps, onFile.roomSheet) });
});

/** Round 9: one room's capacity, {room, seats} (seats null: back to the room sheet's number). Admins and above; one
 *  transaction with its settings.room_capacity chain entry (rooms-store.setRoomCap). Round 10 (K4): or one section's
 *  max in this term, {section, max} (max null: back to the uploaded Maximum Enrollment): admins and above, open terms
 *  only, with its settings.section_max entry (rooms-store.setSectionMax). Round 11: or one section's room in this
 *  term, {section, room} (room null: back to the uploaded room), the same gates (rooms-store.setSectionRoom). All
 *  answer the rooms, the maxes and the section rooms. */
export const PATCH = route<P>(async (req, { termId }) => {
  const user = await requireRole(req, "admin");
  const body = await readBody(req);
  // round 7: a room's name or a section's key with a lone half of a surrogate pair, which Firestore refuses in a short
  // text (a raw 500): refused in words before anything is read or written (store.ts loneHalfIn)
  if (loneHalfIn(body)) throw new HttpError(400, HALF_REFUSAL);
  // 2026-11-05 (the owner's upload lifecycle rule): {room, remove: true} takes the room off the workspace's rooms on
  // file and clears its saved capacity (rooms-store.removeRoom), the gates of one room's capacity; answers both lists
  if (body.remove !== undefined) {
    if (body.remove !== true || body.rooms !== undefined || body.section !== undefined || body.seats !== undefined) {
      throw new HttpError(400, "Send {room, remove: true} on its own to take a room off the rooms on file.");
    }
    const term = await requireTermAccess(user, termId, { edit: true });
    return json({ ...(await removeRoom(user, term.workspaceId, term.id, body)), sectionMax: sectionMaxOf(term.sectionMax), sectionRoom: sectionRoomOf(term.sectionRoom) });
  }
  // 2026-10-30 (Ask's Room capacity workbook): {rooms: [{room, seats|null, expect?}]}, at most ROOM_CAPS_BATCH_MAX, in
  // one transaction (rooms-store.setRoomCaps), with the gates of one room's capacity; answers what changed and the
  // rooms skipped because their saved value was no longer `expect`
  if (body.rooms !== undefined) {
    if (body.room !== undefined || body.section !== undefined) throw new HttpError(400, "Send one room or a list of rooms, not both.");
    const list = roomCapsBatchSchema.safeParse(body.rooms);
    if (!list.success) throw new HttpError(400, `Send 1 to ${ROOM_CAPS_BATCH_MAX} rooms, each with its room and seats.`);
    const term = await requireTermAccess(user, termId, { edit: true });
    const via = body.via === "ask" ? "ask" : undefined;
    return json({ ...(await setRoomCaps(user, term.workspaceId, term.id, list.data, { via })), sectionMax: sectionMaxOf(term.sectionMax), sectionRoom: sectionRoomOf(term.sectionRoom) });
  }
  if (body.section !== undefined) {
    const term = await requireTermAccess(user, termId, { forWrite: true });
    // the body says which: a room moves the section, else it is a max (sectionMaxBody refuses one without `max`);
    // both at once is refused, never a max silently dropped (round 11 review)
    if (body.room !== undefined && body.max !== undefined) throw new HttpError(400, "Send a section's max or its room, not both.");
    const moved = body.room !== undefined;
    const sectionRoom = moved ? await setSectionRoom(user, term.id, body) : sectionRoomOf(term.sectionRoom);
    const sectionMax = moved ? sectionMaxOf(term.sectionMax) : await setSectionMax(user, term.id, body);
    return json({ roomCaps: await getRoomCaps(term.workspaceId), sectionMax, sectionRoom });
  }
  const term = await requireTermAccess(user, termId, { edit: true });
  return json({ ...(await setRoomCap(user, term.workspaceId, term.id, body)), sectionMax: sectionMaxOf(term.sectionMax), sectionRoom: sectionRoomOf(term.sectionRoom) });
});
