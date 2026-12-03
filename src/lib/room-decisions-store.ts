// Server only. PR 4b-1 (the owner's rules, Parth, 2026-11-11): Erin's room decisions, the term's own,
// terms/{id}.roomDecisions[decision id] = RoomDecision (room-decisions.ts), at most ROOM_DECISIONS_MAX. Editors may write
// them (Parth's answer 1: a room for one meeting, fit-checked and audited), on open terms only, through their own route
// (POST /api/terms/{t}/room-decisions; the Rooms PATCH is admins' only).
//   * Accept: the browser sends the engine's room check (webapi.op_room_check) as it came back, with its verdict signed
//     by the engine (audit_chain.sign_room_verdict, with a key derived from the activity log's: roomCheckKey) and the
//     recommendations to accept. The signature proves only that the engine ran on what the BROWSER sent it, so the
//     verdict also carries the digest of that input (the build's dataset, the starting rows and locks, the decisions,
//     the lock choice, the scope and the term: webapi.room_check_digest). The write checks the signature, then INSIDE
//     its transaction compares the verdict's stamp with the term as it is now (the latest dataset, the head version,
//     the saved decisions and the Rooms page's inputs: roomsKeyOf) and works the digest out again from Firestore with
//     the same pure functions the page used (build-choices.ts datasetForBuild, build-schedule-seed.ts lockedStart,
//     room-decisions.ts decisionList: roomCheckInputNow). A check made on anything else is refused (409
//     stale_room_check) and the page checks again. So the fit check stays in the engine, with no TypeScript copy: a
//     room is saved only when the engine recommended it (or listed it as another room that fits) on exactly what the
//     term holds now. A unit's decisions are written together.
//   * Revoke: the decisions named, their units, and every decision that depends on one of them (it fit only because
//     that move was taken) are taken out together, each with its row.
// Each decision is one settings.room_decision chain entry and one room_decision_accepted / room_decision_revoked row in
// the term's audit log, written with the change; the term's live counter `decisions` moves in the same commit, so an
// open Build page checks its rooms again. The engine re-checks every decision at every room check and build: one that
// no longer matches the files or no longer fits is reported and not applied (room_moves.apply_decisions).
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Transaction } from "firebase-admin/firestore";
import { actorOf } from "./audit-actor";
import { appendAudit, chainKeys } from "./audit-chain";
import { datasetForBuild } from "./build-choices";
import { approvedExemptionRulesOf } from "./exempt-rule";
import { personalApprovedExemptionsRef, personalExemptionAnswersRef } from "./personal-exemptions";
import { lockedPairsOf, preferencesSettingOf } from "./preferences";
import { lockedStart, masterSeedOf } from "./build-schedule-seed";
import { adminDb, assertWritable, HttpError, liveTerm, type SignedIn } from "./firebaseAdmin";
import { canonicalJson, sha256Hex } from "./hash";
import {
  ACCEPT_DECISIONS_MAX,
  decisionList,
  decisionWire,
  meetingWords,
  revokeClosure,
  ROOM_DECISIONS_MAX,
  roomDecisionId,
  roomDecisionsOf,
} from "./room-decisions";
import { normalizeRoom, roomSheetOf, termSeatsSheet } from "./rooms";
import { roomCapsOf, sectionMaxOf, sectionRoomOf } from "./rooms-store";
import { getChoicesIn, getDataset, getVersion, liveBump, writeAudit } from "./store";
import type { Assignment, Dataset, RoomCap, RoomDecision, RoomDecisionWire, RoomSheet, RoomVerdict, SectionMax, SectionRoom, Term, Unplaced } from "./types";
import { snakeKeys } from "./wire-keys";

const termRef = (termId: string) => adminDb().collection("terms").doc(termId);
const wsRef = (workspaceId: string) => adminDb().collection("workspaces").doc(workspaceId);

/** A revoke takes out at most this many decisions at once (each is a chain entry and an audit row in one commit). */
const REVOKE_MAX = 200;
export const STALE_CHECK = "The rooms changed since this check (a new upload, a build, a room's seats or another decision). Check the rooms again, then accept.";
/** EGM review (2026-11-11): the verdict's digest is not the one Firestore gives: the check ran on other inputs than the
 *  term's own (its files and picks, the Rooms page, the locks it starts from, the decisions). */
export const OTHER_INPUT_CHECK = "This room check was not run on the term's own data (its files, picks, rooms, locks or room decisions). Check the rooms again, then accept. If this keeps happening, reload the page.";
/** The text the engine signs before the verdict's canonical JSON (audit_chain.py ROOM_VERDICT_PREFIX). */
const VERDICT_PREFIX = "room_check\n";
/** EGM review (2026-11-11): the label a room check's own key is derived with (audit_chain.py ROOM_CHECK_KEY_LABEL). */
const ROOM_CHECK_KEY_LABEL = "room_check:v1";

/** The key of the Rooms page's inputs a room check depends on: the workspace's saved capacities and rooms on file, and
 *  the term's section rooms and maxes (32 hex characters). Any change to one gives another key. */
function roomsKeyOf(
  caps: readonly Pick<RoomCap, "key" | "room" | "seats">[],
  sheet: Pick<RoomSheet, "rooms"> | null | undefined,
  sectionRoom: Readonly<Record<string, Pick<SectionRoom, "room">>>,
  sectionMax: Readonly<Record<string, Pick<SectionMax, "max">>>,
): string {
  const body = {
    caps: caps.map((c) => [c.key || normalizeRoom(c.room), c.seats]).sort(),
    sheet: (sheet?.rooms ?? []).map((r) => [normalizeRoom(r.room), r.seats]).sort(),
    rooms: Object.entries(sectionRoom).map(([k, v]) => [k, v.room]).sort(),
    maxes: Object.entries(sectionMax).map(([k, v]) => [k, v.max]).sort(),
  };
  return sha256Hex(canonicalJson(body)).slice(0, 32);
}

/** The key of a term's saved decisions (which meetings go to which rooms), 32 hex characters. */
export const decisionsKeyOf = (map: Readonly<Record<string, RoomDecision>>): string =>
  sha256Hex(canonicalJson(Object.values(map).map((d) => [d.id, normalizeRoom(d.toRoom), d.unit ?? [], d.dependsOn ?? []]).sort())).slice(0, 32);

/** The term's room keys and decisions as GET …/rooms answers them (one workspace read, the term already read). */
export function roomStampOf(term: Pick<Term, "sectionRoom" | "sectionMax" | "roomDecisions">, caps: readonly RoomCap[], sheet: RoomSheet | null) {
  const roomDecisions = roomDecisionsOf(term.roomDecisions);
  return {
    roomDecisions,
    decisionsKey: decisionsKeyOf(roomDecisions),
    roomsKey: roomsKeyOf(caps, sheet, sectionRoomOf(term.sectionRoom), sectionMaxOf(term.sectionMax)),
  };
}

/** HMAC-SHA256(audit key, "room_check:v1"): the key a room check is signed with, never the activity log's key itself
 *  (twin of audit_chain.py room_check_key). */
export const roomCheckKey = (auditKey: Buffer): Buffer => createHmac("sha256", auditKey).update(ROOM_CHECK_KEY_LABEL).digest();

/** HMAC-SHA256, under the room-check key derived from `auditKey` (roomCheckKey), over "room_check\n" + the canonical
 *  JSON of the verdict as the engine wrote it (snake_case; `kid` and `sig` left out), hex: the twin of audit_chain.py
 *  sign_room_verdict. */
export function verdictSig(verdict: Record<string, unknown>, auditKey: Buffer): string {
  const body: Record<string, unknown> = { ...verdict };
  delete body.kid;
  delete body.sig;
  return createHmac("sha256", roomCheckKey(auditKey)).update(VERDICT_PREFIX + canonicalJson(snakeKeys(body))).digest("hex");
}

/** What a room check runs on, as the request carries it (build-schedule.ts checkRooms): the term, the build's dataset,
 *  the scope and lock choice as the engine reads them, the starting rows and the decisions sent. */
interface RoomCheckInput {
  termId: string;
  dataset: Dataset;
  programs: readonly string[];
  locks: "keep" | "ignore";
  assignments: readonly Assignment[];
  unplaced: readonly Unplaced[];
  roomDecisions: readonly RoomDecisionWire[];
}

/** EGM review (2026-11-11): sha256 hex of the canonical JSON of a room check's input, snake_case as on the wire: the twin
 *  of webapi.py room_check_digest, which the engine puts in the verdict it signs. */
export const roomCheckDigest = (input: RoomCheckInput): string => sha256Hex(canonicalJson(snakeKeys(input)));

const bad = (message: string): never => {
  throw new HttpError(400, message);
};

/** The verdict sent back with an accept, checked: its shape, then its signature under the room-check key derived from
 *  one of the activity log's keys (roomCheckKey).
 *  400 for anything else, with words that say what to do. */
function checkVerdict(raw: unknown, keys = chainKeys()): RoomVerdict {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) bad("Send the room check's verdict as it came back.");
  const v = raw as Record<string, unknown>;
  if (v.v !== 1 || !Array.isArray(v.recommendations) || v.recommendations.length > 2000) bad("Send the room check's verdict as it came back.");
  if (typeof v.inputDigest !== "string" || (v.locks !== "keep" && v.locks !== "ignore") || !Array.isArray(v.programs) || !v.programs.every((p) => typeof p === "string")) {
    bad("This room check is from an older engine. Check the rooms again.");
  }
  if (typeof v.sig !== "string" || typeof v.kid !== "string") bad("This room check was not signed by the engine (it has no signing key), so nothing can be saved from it.");
  const key = keys?.all.get(v.kid as string);
  if (!key) bad("This room check was signed with a key this server doesn't have. Check the rooms again.");
  const want = Buffer.from(verdictSig(v, key!), "hex");
  const got = Buffer.from(String(v.sig), "hex");
  if (got.length !== want.length || !timingSafeEqual(got, want)) bad("This room check's verdict was changed after the engine signed it. Check the rooms again.");
  return v as unknown as RoomVerdict;
}

/** The term, the workspace and the head version read inside a transaction, and the stamp a verdict must carry now. */
async function stampNow(tx: Transaction, termId: string) {
  const snap = await tx.get(termRef(termId));
  const term = liveTerm(snap);
  assertWritable(term);
  const ws = await tx.get(wsRef(term.workspaceId));
  const head = term.headRunId ? await tx.get(termRef(termId).collection("runs").doc(term.headRunId)) : null;
  const headVersionId = head?.exists ? ((head.get("headVersionId") as string | undefined) ?? null) : null;
  const decisions = roomDecisionsOf(snap.get("roomDecisions"));
  const rooms = {
    roomCaps: roomCapsOf(ws.get("roomCaps")),
    roomSheet: roomSheetOf(ws.get("roomSheet")),
    sectionRoom: sectionRoomOf(snap.get("sectionRoom")),
    sectionMax: sectionMaxOf(snap.get("sectionMax")),
  };
  const roomsKey = roomsKeyOf(rooms.roomCaps, rooms.roomSheet, rooms.sectionRoom, rooms.sectionMax);
  return { term, decisions, rooms,
    stamp: { termId, datasetId: term.latestDatasetId, headVersionId, decisionsKey: decisionsKeyOf(decisions), roomsKey } };
}

/** EGM review (2026-11-11): what a room check on this term with this lock choice and scope runs on, worked out from
 *  Firestore as the Build page works it out (build-schedule.ts checkRooms): the latest dataset through datasetForBuild
 *  (the term's section rooms and maxes, the workspace's capacities and rooms on file, the unit targets, the picks),
 *  the rows lockedStart starts from (the Master seed stored with the dataset on a first build with the locks kept, else
 *  the head's rows with its locks kept or ignored) and the decisions in the order the engine applies them. The dataset
 *  and the head version are content-addressed (their ids are in the stamp the caller compares); the term, the
 *  workspace and the picks are read in the transaction. */
async function roomCheckInputNow(
  tx: Transaction,
  now: Awaited<ReturnType<typeof stampNow>>,
  choice: { locks: "keep" | "ignore"; programs: readonly string[] },
  uid: string,
): Promise<RoomCheckInput | null> {
  const { term, decisions, rooms, stamp } = now;
  if (!stamp.datasetId) return null;
  const choices = await getChoicesIn(tx, term.id);
  const meta = await getDataset(term.id, stamp.datasetId);
  const head = term.headRunId && stamp.headVersionId ? await getVersion(term.id, term.headRunId, stamp.headVersionId) : null;
  const keepLocks = choice.locks === "keep";
  // 2026-11-19 (review of #153, LOW 5): with the term's seats as GET …/rooms answers them (the page's `termSheet`)
  // 2026-11-20 (the build plan 4): with the term's preferences setting and the locks the build keeps, as the page's
  // checkRooms does; `term` is the snapshot stampNow read, so no new read
  const prefs = { use: preferencesSettingOf(term), locked: lockedPairsOf(head, keepLocks) };
  // review (2026-11-21): and the term's saved exempt answers per (program, either-or cell), as the page's buildInputs
  // passes them, from the same snapshot (no new read before the writes)
  const [personal, rules] = await tx.getAll(personalExemptionAnswersRef(term.id, uid), personalApprovedExemptionsRef(term.workspaceId, uid));
  const dataset = datasetForBuild(meta.dataset, { ...rooms, termSheet: termSeatsSheet(meta.dataset, rooms.roomSheet, term.id) }, term.unitTargets, choices, prefs,
    personal.get("exemptRules"), approvedExemptionRulesOf(rules.get("approvedExemptionRules")));
  const start = lockedStart({ seed: !head && keepLocks ? masterSeedOf(meta) : null, head, keepLocks, dataset, programs: choice.programs });
  return {
    termId: term.id,
    dataset,
    programs: choice.programs,
    locks: choice.locks,
    assignments: start.assignments,
    unplaced: start.unplaced,
    roomDecisions: decisionList(decisions).map(decisionWire),
  };
}

const courseOf = (section: string) => section.split(" ")[0];
const detailsOf = (d: RoomDecision, action: "accepted" | "revoked" | "reopened") => ({
  decision: d.id,
  section: d.section,
  meeting: meetingWords(d),
  from: d.fromRoom,
  to: d.toRoom,
  action,
});

/** Accept recommendations from a signed room check: `{verdict, accept: [{id, toRoom?}]}` (`toRoom`: the pick, else one
 *  of the other rooms the check listed for it). Answers the term's decisions and their key as they now are. */
export async function acceptRoomDecisions(user: SignedIn, termId: string, body: Record<string, unknown>) {
  const verdict = checkVerdict(body.verdict);
  if (!Array.isArray(body.accept) || !body.accept.length || body.accept.length > ACCEPT_DECISIONS_MAX) {
    bad(`Name 1 to ${ACCEPT_DECISIONS_MAX} recommendations to accept.`);
  }
  const recs = new Map(verdict.recommendations.map((r) => [r.id, r]));
  const now = new Date().toISOString();
  const seen = new Set<string>();
  const wanted: RoomDecision[] = [];
  for (const item of body.accept as unknown[]) {
    const a = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const rec = typeof a.id === "string" ? recs.get(a.id) : undefined;
    if (!rec) bad("A recommendation to accept is not in this room check. Check the rooms again.");
    if (seen.has(rec!.id)) bad(`${rec!.id} is in the list twice; send each recommendation once.`);
    seen.add(rec!.id);
    const pick = a.toRoom === undefined ? rec!.rooms[0] : rec!.rooms.find((r) => typeof a.toRoom === "string" && normalizeRoom(r) === normalizeRoom(a.toRoom));
    if (!pick) bad(`${String(a.toRoom)} is not a room this check found free for ${rec!.decisions[0]?.section ?? "that class"}.`);
    for (const d of rec!.decisions) {
      const id = roomDecisionId(d.section, d.days, d.start, d.end, d.mini, d.fromRoom);
      if (id !== d.id) bad("This room check's decisions don't read as they were signed. Check the rooms again.");
      wanted.push({
        id,
        section: d.section,
        days: d.days,
        start: d.start,
        end: d.end,
        mini: d.mini,
        fromRoom: d.fromRoom,
        toRoom: pick!,
        ...(d.unit && d.unit.length > 1 ? { unit: d.unit } : {}),
        ...(rec!.dependsOn.length ? { dependsOn: rec!.dependsOn } : {}),
        acceptedBy: user.email,
        acceptedAt: now,
      });
    }
  }
  // one transaction holds a chain entry and an audit row per decision: at most ACCEPT_DECISIONS_MAX of them (the Build
  // page sends more in batches, checking the rooms again between them)
  if (wanted.length > ACCEPT_DECISIONS_MAX) {
    bad(`One accept saves at most ${ACCEPT_DECISIONS_MAX} room decisions (these recommendations hold ${wanted.length}); accept them in batches.`);
  }
  return adminDb().runTransaction(async (tx) => {
    const now = await stampNow(tx, termId);
    const { term, decisions, stamp } = now;
    if (
      verdict.termId !== stamp.termId ||
      verdict.datasetId !== stamp.datasetId ||
      verdict.headVersionId !== stamp.headVersionId ||
      verdict.decisionsKey !== stamp.decisionsKey ||
      verdict.roomsKey !== stamp.roomsKey
    ) {
      throw new HttpError(409, STALE_CHECK, "stale_room_check");
    }
    // EGM review (2026-11-11): the stamp names the inputs; the digest proves the check ran on them, and on nothing the
    // browser changed on the way (a dataset with other seats, rows unlocked, a decision left out)
    const input = await roomCheckInputNow(tx, now, verdict, user.uid);
    if (!input || roomCheckDigest(input) !== verdict.inputDigest) throw new HttpError(409, OTHER_INPUT_CHECK, "stale_room_check");
    const next = { ...decisions };
    for (const d of wanted) next[d.id] = d;
    if (Object.keys(next).length > ROOM_DECISIONS_MAX) {
      throw new HttpError(400, `A term keeps at most ${ROOM_DECISIONS_MAX.toLocaleString("en-US")} room decisions. Revoke some first.`);
    }
    const target = { workspaceId: term.workspaceId, termId };
    await appendAudit(tx, actorOf(user), wanted.map((d) => ({ type: "settings.room_decision", target, details: detailsOf(d, "accepted") })));
    for (const d of wanted) writeAudit(tx, termId, user, "room_decision_accepted", { course: courseOf(d.section), meta: detailsOf(d, "accepted") });
    tx.update(termRef(termId), { roomDecisions: next });
    liveBump(tx, termId, { decisions: true });
    return { roomDecisions: next, decisionsKey: decisionsKeyOf(next) };
  });
}

/** Revoke decisions: `{revoke: [ids]}`. The ones named, their units and every decision depending on one of them are
 *  taken out together (each row says whether it was revoked or reopened with another). Ids not saved are ignored.
 *  2026-11-19 (review of #144): the answer also says how many this revoke took out (`revoked`, 0 when none was saved),
 *  counted inside the transaction, so the Build page's toast needs no read of its own. */
export async function revokeRoomDecisions(user: SignedIn, termId: string, body: Record<string, unknown>) {
  const named = Array.isArray(body.revoke) ? body.revoke : null;
  if (!named || !named.length || named.length > REVOKE_MAX || !named.every((x) => typeof x === "string" && x.length <= 200)) {
    bad(`Name 1 to ${REVOKE_MAX} room decisions to revoke.`);
  }
  return adminDb().runTransaction(async (tx) => {
    const { term, decisions } = await stampNow(tx, termId);
    const gone = revokeClosure(decisions, named as string[]);
    if (gone.length > REVOKE_MAX) bad(`That would revoke ${gone.length} decisions at once; revoke fewer.`);
    if (!gone.length) return { roomDecisions: decisions, decisionsKey: decisionsKeyOf(decisions), revoked: 0 };
    const next = { ...decisions };
    for (const id of gone) delete next[id];
    const asked = new Set(named as string[]);
    const rows = gone.map((id) => ({ d: decisions[id], action: asked.has(id) ? ("revoked" as const) : ("reopened" as const) }));
    const target = { workspaceId: term.workspaceId, termId };
    await appendAudit(tx, actorOf(user), rows.map(({ d, action }) => ({ type: "settings.room_decision", target, details: detailsOf(d, action) })));
    for (const { d, action } of rows) writeAudit(tx, termId, user, "room_decision_revoked", { course: courseOf(d.section), meta: detailsOf(d, action) });
    tx.update(termRef(termId), { roomDecisions: next });
    liveBump(tx, termId, { decisions: true });
    return { roomDecisions: next, decisionsKey: decisionsKeyOf(next), revoked: gone.length };
  });
}
