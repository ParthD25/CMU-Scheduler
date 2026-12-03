// node --test src/lib/room-decisions.test.mjs — PR 4b-1 (the owner's rules, Parth, 2026-11-11): Erin's room decisions,
// through the REAL route on the in-memory Firestore. Editors may accept a room recommendation from a room check the
// engine signed, on open terms only, inside a transaction that compares the check's stamp with the term as it is; each
// decision is one settings.room_decision chain entry and one audit row, and the term's live counter moves; revoking one
// reopens the decisions that depend on it. Synthetic data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { assertChainOk, entriesAfter, seqOf } = await import("./chain-test.mjs");
const { parseChainKeys } = await import("./audit-chain.ts");
const D = await import("./room-decisions.ts");
const S = await import("./room-decisions-store.ts");
const { readCounter } = await import("./live-watch.ts");

const store = await import("./store.ts");
const { checkRooms } = await import("./build-schedule.ts");
const { masterSeedOf } = await import("./build-schedule-seed.ts");

const route = await import(new URL("../app/api/terms/[termId]/room-decisions/route.ts", import.meta.url).href);
const rooms = await import(new URL("../app/api/terms/[termId]/rooms/route.ts", import.meta.url).href);
const termRoute = await import(new URL("../app/api/terms/[termId]/route.ts", import.meta.url).href);
const t1 = { termId: "t1" };

function world() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  env.seed("access/vera@school.edu", { role: "viewer", name: null, addedBy: fx.SUPER, addedAt: fx.past(100), updatedBy: fx.SUPER, updatedAt: fx.past(100) });
  env.seed("workspaces/ws1/members/vera@school.edu", { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(100) });
  for (const e of [fx.ERIN, fx.ED, fx.SUPER, "vera@school.edu"]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  return env;
}
const post = (env, email, body) => fx.call(route, "POST", { email, params: t1, body }, env);
const key = () => parseChainKeys(process.env.AUDIT_HMAC_KEYS);

// a recommendation as the engine answers it (camelCase, as api.engine gives it): 95-703 A's meeting from HBH 1002 to
// HBH 2000 (or HBH 3000, the other room that fits), depending on nothing; and one for 95-703 B that depends on it
const decisionOf = (section, start, end, from, to, extra = {}) => ({ id: D.roomDecisionId(section, "MW", start, end, "F", from), section, days: "MW", start, end, mini: "F", fromRoom: from, toRoom: to, ...extra });
const REC_A = { id: decisionOf("95-703 A", 540, 620, "HBH 1002", "HBH 2000").id, ids: [decisionOf("95-703 A", 540, 620, "HBH 1002", "HBH 2000").id], rooms: ["HBH 2000", "HBH 3000"], dependsOn: [], decisions: [decisionOf("95-703 A", 540, 620, "HBH 1002", "HBH 2000")] };
const REC_B = { id: decisionOf("95-703 B", 780, 860, "HBH 1003", "HBH 1002").id, ids: [decisionOf("95-703 B", 780, 860, "HBH 1003", "HBH 1002").id], rooms: ["HBH 1002"], dependsOn: [REC_A.id], decisions: [decisionOf("95-703 B", 780, 860, "HBH 1003", "HBH 1002")] };

/** What the Build page sends the engine's room_check for this term now (build-schedule.ts checkRooms, through the real
 *  routes and store reads), with `doctor` changing it on the way as a browser could; the request as the engine gets it. */
async function roomCheckRequest(env, { keepLocks = true, doctor = (b) => b } = {}) {
  const meta = await store.getDataset("t1", "ds1");
  const headVersionId = env.db.read("terms/t1/runs/r1").headVersionId;
  const head = await store.getVersion("t1", "r1", headVersionId);
  let sent = null;
  await checkRooms(
    { term: { id: "t1", latestDatasetId: "ds1" }, dataset: meta.dataset, head, keepLocks, seed: head ? null : masterSeedOf(meta), programs: [] },
    {
      choices: {
        getChoices: () => store.getChoices("t1"),
        getRoomCaps: async () => (await fx.call(rooms, "GET", { email: fx.ED, params: t1 }, env)).json,
        getTerm: async () => (await fx.call(termRoute, "GET", { email: fx.ED, params: t1 }, env)).json,
      },
      engine: async (body) => {
        sent = doctor(JSON.parse(JSON.stringify(body)));
        return { decisions: [], recommendations: [], unfitRooms: [], problems: [], verdict: {} };
      },
    },
  );
  return sent;
}

/** A verdict as the engine answers the Build page's room check now (its stamp, its scope, the digest of what it ran on:
 *  webapi.room_check_digest's twin), signed as the engine does. `over` changes the verdict after the engine wrote it. */
async function verdict(env, recommendations, over = {}, opts = {}) {
  const req = await roomCheckRequest(env, opts);
  const body = {
    v: 1,
    ...req.stamp,
    locks: req.locks,
    programs: req.programs,
    inputDigest: S.roomCheckDigest({
      termId: req.stamp.termId,
      dataset: req.dataset,
      programs: req.programs,
      locks: req.locks,
      assignments: req.assignments,
      unplaced: req.unplaced,
      roomDecisions: req.roomDecisions ?? [],
    }),
    recommendations,
    ...over,
  };
  return { ...body, kid: key().signing.id, sig: S.verdictSig(body, key().signing.key) };
}

test("the decision id is the engine's: the section and the meeting's identity, never its row", () => {
  assert.equal(D.roomDecisionId("95-796 D1", "MW", 570, 650, "1", "HBH 1206"), "95-796 D1|MW|570|650|1|HBH1206");
  assert.equal(D.meetingWords({ section: "95-796 D1", days: "MW", start: 570, end: 650, mini: "1" }), "95-796 D1's MW 9:30 AM-10:50 AM (Mini 1) meeting");
  // stored decisions are read back whole or not at all, with their ids worked out again
  const stored = { junk: { section: "95-703 A" }, x: { ...decisionOf("95-703 A", 540, 620, "HBH 1002", "HBH 2000"), id: "lies", acceptedBy: "e", acceptedAt: "2" } };
  assert.deepEqual(Object.keys(D.roomDecisionsOf(stored)), [REC_A.id]);
  // the engine tries the oldest first, each kept when it fits beside what is kept already (the earlier ones that did
  // not fit are tried again after each one kept)
  const map = { b: { ...REC_B.decisions[0], acceptedBy: "e", acceptedAt: "2026-11-11T10:00:00Z" }, a: { ...REC_A.decisions[0], acceptedBy: "e", acceptedAt: "2026-11-11T09:00:00Z" } };
  assert.deepEqual(D.decisionList(D.roomDecisionsOf(map)).map((d) => d.section), ["95-703 A", "95-703 B"]);
  assert.deepEqual(D.decisionWire(D.roomDecisionsOf(map)[REC_A.id]), { section: "95-703 A", days: "MW", start: 540, end: 620, mini: "F", fromRoom: "HBH 1002", toRoom: "HBH 2000" });
});

test("revoking a decision takes its unit and (transitively) every decision that depends on it", () => {
  const u1 = decisionOf("90-710 A", 660, 740, "HBH A301", "HBH 1002");
  const u2 = decisionOf("90-710 B", 660, 740, "HBH A301", "HBH 1002");
  const unit = [u1.id, u2.id];
  const c = decisionOf("95-703 C", 540, 620, "HBH 1004", "HBH A301", { dependsOn: [u1.id] });
  const d = decisionOf("95-703 D", 540, 620, "HBH 1005", "HBH 1004", { dependsOn: [c.id] });
  const e = decisionOf("95-703 E", 540, 620, "HBH 1006", "HBH 1007");
  const map = Object.fromEntries([{ ...u1, unit }, { ...u2, unit }, c, d, e].map((x) => [x.id, x]));
  assert.deepEqual(D.revokeClosure(map, [u2.id]), [u1.id, u2.id, c.id, d.id].sort());
  assert.deepEqual(D.revokeClosure(map, [e.id]), [e.id]);
  assert.deepEqual(D.revokeClosure(map, ["not saved"]), []);
});

test("the verdict's signature is the engine's (audit_chain.sign_room_verdict): the same derived key, the same text", () => {
  // tests/test_room_moves.py pins the same value from Python for the same verdict (KNOWN_SIG). EGM review: signed with
  // HMAC(audit key, "room_check:v1"), never with the activity log's key itself
  const small = { v: 1, datasetId: "d1", headVersionId: null, decisionsKey: "", roomsKey: "", locks: "keep", programs: [], recommendations: [] };
  const audit = Buffer.from("ab".repeat(32), "hex");
  assert.equal(S.verdictSig(small, audit), "e5e13f135eb0ecaf580a61bcde028adad5bc00dd15ee9ace158484e8d2213c07");
  assert.equal(S.verdictSig({ ...small, kid: "t1", sig: "x" }, audit), "e5e13f135eb0ecaf580a61bcde028adad5bc00dd15ee9ace158484e8d2213c07", "kid and sig are left out");
  assert.notDeepEqual(S.roomCheckKey(audit), audit);
});

test("the room check's digest is the engine's (webapi.room_check_digest): canonical JSON of the snake_case input", () => {
  // tests/test_room_moves.py pins the same value from Python (KNOWN_DIGEST): a whole number, a decimal, accented text,
  // keys that sort by UTF-16 code unit
  const dataset = {
    sections: [{ course: "95-703", section: "A", units: 6, title: "Caf\u00e9 \u00e9t\u00e9", meetings: [{ days: "MW", start: 540, end: 620, roomCapacity: 40 }], z: 0.1, a: 1.5e-7 }],
    students: [],
    bKey: true,
    B_key: null,
  };
  const input = {
    termId: "t1",
    dataset,
    programs: ["BIDA"],
    locks: "keep",
    assignments: [["x1", "95-703", "95-703 A", true]],
    unplaced: [["x2", "95-703", "no seat"]],
    roomDecisions: [{ section: "95-703 A", days: "MW", start: 540, end: 620, mini: "F", fromRoom: "HBH 1002", toRoom: "HBH 2000" }],
  };
  assert.equal(S.roomCheckDigest(input), "15b2710c53b13db0c3a1c26241c3b8ec12397ce54e3ce72906a76228bb16b571");
});

test("an editor accepts a signed room check: the decisions, one chain entry and one audit row each, the live counter", async () => {
  const env = world();
  const since = seqOf(env);
  const before = readCounter(env.db.read("term_live/t1")).decisions;
  const v = await verdict(env, [REC_A]);
  const r = await post(env, fx.ED, { action: "accept", verdict: v, accept: [{ id: REC_A.id }] });
  assert.equal(r.status, 200, r.text);
  const saved = env.db.read("terms/t1").roomDecisions;
  assert.deepEqual(Object.keys(saved), [REC_A.id]);
  assert.deepEqual(
    { ...saved[REC_A.id], acceptedAt: "t" },
    { ...REC_A.decisions[0], acceptedBy: fx.ED, acceptedAt: "t" },
  );
  assert.equal(r.json.decisionsKey, S.decisionsKeyOf(D.roomDecisionsOf(saved)));
  const [entry] = entriesAfter(env, since);
  assert.equal(entry.type, "settings.room_decision");
  assert.deepEqual(entry.details, { decision: REC_A.id, section: "95-703 A", meeting: "95-703 A's MW 9:00 AM-10:20 AM meeting", from: "HBH 1002", to: "HBH 2000", action: "accepted" });
  assertChainOk(env);
  const rows = env.db.list("terms/t1/audit").filter((a) => a.action === "room_decision_accepted");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].course, "95-703");
  assert.equal(readCounter(env.db.read("term_live/t1")).decisions, before + 1, "an open Build page checks its rooms again");
  // the rooms route answers the decision and the new key
  const after = (await fx.call(rooms, "GET", { email: fx.ED, params: t1 }, env)).json;
  assert.deepEqual(Object.keys(after.roomDecisions), [REC_A.id]);
  assert.equal(after.decisionsKey, r.json.decisionsKey);
});

test("review (2026-11-21): a term with a saved exempt answer still accepts: the write rebuilds the dataset with the answers, as the page does", async () => {
  const termRoute = await import(new URL("../app/api/terms/[termId]/route.ts", import.meta.url).href);
  const env = world();
  const saved = await fx.call(termRoute, "PATCH", { email: fx.ED, params: t1, body: { exemptRules: { "MISM|95-703;95-891": "first_only" } } }, env);
  assert.equal(saved.status, 200, saved.text);
  // the page's check carries the term's answers (buildInputs -> datasetForBuild), so the engine signs a digest over them
  assert.deepEqual((await roomCheckRequest(env)).dataset.exemptRules, { "MISM|95-703;95-891": "first_only" });
  const v = await verdict(env, [REC_A]);
  const r = await post(env, fx.ED, { action: "accept", verdict: v, accept: [{ id: REC_A.id }] });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.keys(env.db.read("terms/t1").roomDecisions), [REC_A.id]);
});

test("another user's answer does not invalidate the editor's signed room check", async () => {
  const env = world();
  const signed = await verdict(env, [REC_A]);
  const changed = await fx.call(termRoute, "PATCH", { email: fx.ERIN, params: t1, body: { exemptRules: { "MISM|95-703;95-891": "first_only" } } }, env);
  assert.equal(changed.status, 200, changed.text);
  const accepted = await post(env, fx.ED, { action: "accept", verdict: signed, accept: [{ id: REC_A.id }] });
  assert.equal(accepted.status, 200, accepted.text);
});

test("review (2026-11-21): Accept recommendations and build works on the first click when it asks the exempt question", async () => {
  const termRoute = await import(new URL("../app/api/terms/[termId]/route.ts", import.meta.url).href);
  const { acceptThenBuild } = await import("./build-schedule.ts");
  const env = world();
  // the page's room check, run before the click: no exempt answer saved yet
  const shown = await verdict(env, [REC_A]);
  const toasts = [];
  let built = 0;
  const out = await acceptThenBuild({ recommendations: [REC_A], verdict: shown }, {
    // the Build page's confirm: the exempt question asked and its answer saved to the term (PATCH), as askExemptRules does
    confirm: async () => {
      const p = await fx.call(termRoute, "PATCH", { email: fx.ED, params: t1, body: { exemptRules: { "MISM|95-703;95-891": "first_only" } } }, env);
      assert.equal(p.status, 200, p.text);
      // review (2026-11-21): the check the page showed is the one the write refuses once the answer is saved (run on
      // other data: the digest covers the answers), before anything is accepted, so the rooms must be checked again
      const stale = await post(env, fx.ED, { action: "accept", verdict: shown, accept: [{ id: REC_A.id }] });
      assert.equal(stale.status, 409, stale.text);
      assert.equal(stale.json.error, S.OTHER_INPUT_CHECK);
      return true;
    },
    accept: async (v, accept) => {
      const r = await post(env, fx.ED, { action: "accept", verdict: v, accept });
      if (r.status !== 200) throw new Error(`${r.status} ${r.json?.error ?? r.text}`);
      return r.json;
    },
    // the page's checkRooms on the term as it is now (with the answer), signed as the engine signs it
    fresh: async () => ({ recommendations: [REC_A], verdict: await verdict(env, [REC_A]) }),
    build: async () => void built++,
    recheck: () => {},
    toast: (t) => toasts.push(t),
  });
  assert.deepEqual([out, built, toasts], ["built", 1, []]);
  assert.deepEqual(Object.keys(env.db.read("terms/t1").roomDecisions), [REC_A.id]);
});

test("review (2026-11-21): an exempt answer saved elsewhere since the page's room check: the first click checks the rooms again and builds", async () => {
  // another tab's build (Upload, the Dashboard) or a colleague under 2. Policies saves the answer by PATCH, which tells no
  // open page; this page's click reads the term fresh (exemptRulesNow), finds the cell answered and asks nothing, but the
  // answers now differ from the ones its check ran on (exemptAnswersForAccept, as run/page.tsx's confirm calls it)
  const termRoute = await import(new URL("../app/api/terms/[termId]/route.ts", import.meta.url).href);
  const { acceptThenBuild, exemptAnswersForAccept, exemptRulesNow } = await import("./build-schedule.ts");
  for (const elsewhere of [{ "MISM|95-703;95-891": "first_only" }, { "MISM|95-703;95-891": "whole" }]) {
    const env = world();
    const shown = await verdict(env, [REC_A]); // the page's check, with no answer saved
    const shownRules = {}; // the answers it ran on (the page's state: checkKey)
    const p = await fx.call(termRoute, "PATCH", { email: fx.ED, params: t1, body: { exemptRules: elsewhere } }, env);
    assert.equal(p.status, 200, p.text);
    const meta = await store.getDataset("t1", "ds1");
    const steps = [];
    const toasts = [];
    const out = await acceptThenBuild({ recommendations: [REC_A], verdict: shown }, {
      confirm: async () => {
        const { rules, moved } = await exemptAnswersForAccept(shownRules, (onSaved) =>
          exemptRulesNow({
            termId: "t1", dataset: meta.dataset, programs: [],
            read: { getChoices: () => store.getChoices("t1"), getTerm: async () => (await fx.call(termRoute, "GET", { email: fx.ED, params: t1 }, env)).json },
            ask: async () => assert.fail("the term has the answer: nothing is asked"),
            save: async () => onSaved(),
          }),
        );
        assert.deepEqual(rules, elsewhere);
        steps.push("confirm");
        return moved;
      },
      accept: async (v, accept) => {
        steps.push(v === shown ? "accept shown" : "accept fresh");
        const r = await post(env, fx.ED, { action: "accept", verdict: v, accept });
        if (r.status !== 200) throw new Error(`${r.status} ${r.json?.error ?? r.text}`);
        return r.json;
      },
      fresh: async () => (steps.push("fresh"), { recommendations: [REC_A], verdict: await verdict(env, [REC_A]) }),
      build: async () => void steps.push("build"),
      recheck: () => void steps.push("recheck"),
      toast: (t) => toasts.push(t),
    });
    assert.deepEqual([out, steps, toasts], ["built", ["confirm", "fresh", "accept fresh", "build"], []], JSON.stringify(elsewhere));
    assert.deepEqual(Object.keys(env.db.read("terms/t1").roomDecisions), [REC_A.id]);
  }
  // nothing saved since the check: the answers are the ones it ran on, and the check shown is accepted as it is
  const env = world();
  const shown = await verdict(env, [REC_A]);
  const steps = [];
  const out = await acceptThenBuild({ recommendations: [REC_A], verdict: shown }, {
    confirm: async () => (await exemptAnswersForAccept({}, async () => ({}))).moved,
    accept: async (v, accept) => {
      steps.push(v === shown ? "accept shown" : "accept fresh");
      const r = await post(env, fx.ED, { action: "accept", verdict: v, accept });
      assert.equal(r.status, 200, r.text);
      return r.json;
    },
    fresh: async () => assert.fail("no second check"),
    build: async () => void steps.push("build"),
    recheck: () => assert.fail("no recheck"),
    toast: () => assert.fail("no toast"),
  });
  assert.deepEqual([out, steps], ["built", ["accept shown", "build"]]);
});

test("Codex review (#144): one accept saves at most ACCEPT_DECISIONS_MAX decisions, inside Firestore's 500 writes", async () => {
  const env = world();
  // two recommendations of 101 meetings each (units): 202 decisions, past one accept's 200
  const unitOf = (letter) => {
    const decisions = Array.from({ length: 101 }, (_, i) => decisionOf(`95-${String(100 + i)} ${letter}`, 540, 620, "HBH 1002", "HBH 2000"));
    const ids = decisions.map((d) => d.id);
    return { id: ids[0], ids, rooms: ["HBH 2000"], dependsOn: [], decisions: decisions.map((d) => ({ ...d, unit: ids })) };
  };
  const v = await verdict(env, [unitOf("A"), unitOf("B")]);
  const r = await post(env, fx.ED, { action: "accept", verdict: v, accept: [{ id: unitOf("A").id }, { id: unitOf("B").id }] });
  assert.equal(r.status, 400, r.text);
  assert.match(r.json.error, /One accept saves at most 200 room decisions \(these recommendations hold 202\)/);
  assert.deepEqual(env.db.read("terms/t1").roomDecisions ?? {}, {}, "nothing saved");
  assert.equal(D.ACCEPT_DECISIONS_MAX, 200);
});

test("a stale check is refused inside the transaction: another decision, a room's seats, a new head or upload since", async () => {
  const env = world();
  const v = await verdict(env, [REC_A]);
  // the rooms changed since: a saved capacity
  env.seed("workspaces/ws1", { ...env.db.read("workspaces/ws1"), roomCaps: { HBH2000: { room: "HBH 2000", seats: 4, updatedBy: fx.ERIN, updatedAt: "2026-11-11" } } });
  const seats = await post(env, fx.ED, { action: "accept", verdict: v, accept: [{ id: REC_A.id }] });
  assert.equal(seats.status, 409, seats.text);
  assert.equal(seats.json.code, "stale_room_check");
  assert.equal(seats.json.error, S.STALE_CHECK);
  // checked again: accepted; the same check a second time is stale (the decisions changed)
  const fresh = await verdict(env, [REC_A]);
  assert.equal((await post(env, fx.ED, { action: "accept", verdict: fresh, accept: [{ id: REC_A.id }] })).status, 200);
  assert.equal((await post(env, fx.ED, { action: "accept", verdict: fresh, accept: [{ id: REC_A.id }] })).status, 409);
  // another head version or another upload
  for (const over of [{ headVersionId: "vOld" }, { datasetId: "dsOld" }]) {
    const old = await verdict(env, [REC_B], over);
    assert.equal((await post(env, fx.ED, { action: "accept", verdict: old, accept: [{ id: REC_B.id }] })).status, 409, JSON.stringify(over));
  }
  assert.deepEqual(Object.keys(env.db.read("terms/t1").roomDecisions), [REC_A.id], "nothing else saved");
});

test("a check the engine ran on doctored inputs is refused, however well it is signed", async () => {
  // EGM review (2026-11-11): the signature proves only that the engine ran on what the browser sent it. The write works
  // the digest out again from Firestore (the dataset, the picks, the Rooms page, the starting rows and locks, the
  // decisions) and refuses one that differs
  const env = world();
  const doctored = [
    // a room's seats raised in the dataset sent
    (b) => ({ ...b, dataset: { ...b.dataset, sections: b.dataset.sections.map((x, i) => (i ? x : { ...x, roomCapacity: 999, capacity: 999 })) } }),
    // the rows sent with their locks turned (locked rows that fill a room sent unlocked, or the other way)
    (b) => ({ ...b, assignments: b.assignments.map((a) => [a[0], a[1], a[2], !a[3]]) }),
    // a row left out
    (b) => ({ ...b, assignments: b.assignments.slice(1) }),
  ];
  for (const doctor of doctored) {
    const v = await verdict(env, [REC_A], {}, { doctor });
    const r = await post(env, fx.ED, { action: "accept", verdict: v, accept: [{ id: REC_A.id }] });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error, S.OTHER_INPUT_CHECK);
    assert.equal(r.json.code, "stale_room_check");
  }
  // the locks ignored is a check of its own: the verdict says so, and the write works out the rows for it
  const ignored = await verdict(env, [REC_A], {}, { keepLocks: false });
  assert.equal(ignored.locks, "ignore");
  assert.equal((await post(env, fx.ED, { action: "accept", verdict: ignored, accept: [{ id: REC_A.id }] })).status, 200);
  // a verdict of another term, or one claiming the locks were kept when the rows sent were the ignore ones
  const other = await verdict(env, [REC_B], { termId: "t2" });
  assert.equal((await post(env, fx.ED, { action: "accept", verdict: other, accept: [{ id: REC_B.id }] })).status, 409);
  const claimed = await verdict(env, [REC_B], { locks: "keep" }, { keepLocks: false });
  assert.equal((await post(env, fx.ED, { action: "accept", verdict: claimed, accept: [{ id: REC_B.id }] })).status, 409);
  assert.deepEqual(Object.keys(env.db.read("terms/t1").roomDecisions), [REC_A.id], "only the honest check saved anything");
});

test("only what the engine signed: a changed room, an unsigned check or another room than it found is refused", async () => {
  const env = world();
  const v = await verdict(env, [REC_A]);
  const tampered = { ...v, recommendations: [{ ...REC_A, decisions: [{ ...REC_A.decisions[0], toRoom: "HBH 9999" }] }] };
  const t = await post(env, fx.ED, { action: "accept", verdict: tampered, accept: [{ id: REC_A.id }] });
  assert.equal(t.status, 400);
  assert.match(t.json.error, /changed after the engine signed it/);
  const unsigned = await post(env, fx.ED, { action: "accept", verdict: { ...v, kid: null, sig: null }, accept: [{ id: REC_A.id }] });
  assert.equal(unsigned.status, 400);
  assert.match(unsigned.json.error, /not signed by the engine/);
  const elsewhere = await post(env, fx.ED, { action: "accept", verdict: v, accept: [{ id: REC_A.id, toRoom: "HBH 9999" }] });
  assert.equal(elsewhere.status, 400);
  assert.match(elsewhere.json.error, /HBH 9999 is not a room this check found free for 95-703 A/);
  assert.equal((await post(env, fx.ED, { action: "accept", verdict: v, accept: [{ id: "nope" }] })).status, 400);
  assert.equal(env.db.read("terms/t1").roomDecisions, undefined, "nothing saved");
  // the other room the check found is a pick (4b-2's "Pick another room"): saved to it
  const pick = await post(env, fx.ED, { action: "accept", verdict: v, accept: [{ id: REC_A.id, toRoom: "hbh-3000" }] });
  assert.equal(pick.status, 200, pick.text);
  assert.equal(env.db.read("terms/t1").roomDecisions[REC_A.id].toRoom, "HBH 3000");
});

test("editors and above on open terms only; a viewer, a final term and the 1,000-decision cap are refused", async () => {
  const env = world();
  const v = await verdict(env, [REC_A]);
  assert.equal((await post(env, "vera@school.edu", { action: "accept", verdict: v, accept: [{ id: REC_A.id }] })).status, 403);
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "final" });
  assert.equal((await post(env, fx.ED, { action: "accept", verdict: v, accept: [{ id: REC_A.id }] })).status, 409);
  assert.equal((await post(env, fx.ED, { action: "revoke", revoke: [REC_A.id] })).status, 409);
  env.seed("terms/t1", { ...env.db.read("terms/t1"), status: "open" });
  const many = Object.fromEntries(
    Array.from({ length: D.ROOM_DECISIONS_MAX }, (_, i) => decisionOf(`90-${String(100 + i).padStart(3, "0")} A`, 540, 620, "HBH 1", "HBH 2", { acceptedBy: "e", acceptedAt: "t" })).map((d) => [d.id, d]),
  );
  env.seed("terms/t1", { ...env.db.read("terms/t1"), roomDecisions: many });
  const full = await post(env, fx.ED, { action: "accept", verdict: await verdict(env, [REC_A]), accept: [{ id: REC_A.id }] });
  assert.equal(full.status, 400, full.text);
  assert.match(full.json.error, /at most 1,000 room decisions/);
  assert.equal((await post(env, fx.ED, { action: "dance" })).status, 400);
});

test("revoking one decision reopens the ones that depend on it, in the same transaction, each with its row", async () => {
  const env = world();
  assert.equal((await post(env, fx.ED, { action: "accept", verdict: await verdict(env, [REC_A]), accept: [{ id: REC_A.id }] })).status, 200);
  assert.equal((await post(env, fx.ED, { action: "accept", verdict: await verdict(env, [REC_B]), accept: [{ id: REC_B.id }] })).status, 200);
  assert.deepEqual(env.db.read("terms/t1").roomDecisions[REC_B.id].dependsOn, [REC_A.id]);
  const since = seqOf(env);
  const r = await post(env, fx.ERIN, { action: "revoke", revoke: [REC_A.id] });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(env.db.read("terms/t1").roomDecisions, {});
  // 2026-11-19 (review of #144): the answer counts what this revoke took out, the one named and the one reopened
  assert.deepEqual(r.json, { roomDecisions: {}, decisionsKey: S.decisionsKeyOf({}), revoked: 2 });
  assert.deepEqual(entriesAfter(env, since).map((e) => [e.details.section, e.details.action]), [["95-703 A", "revoked"], ["95-703 B", "reopened"]]);
  assert.deepEqual(env.db.list("terms/t1/audit").filter((a) => a.action === "room_decision_revoked").map((a) => a.meta.action).sort(), ["reopened", "revoked"]);
  assertChainOk(env);
  // nothing saved to revoke: nothing written
  const again = seqOf(env);
  const none = await post(env, fx.ED, { action: "revoke", revoke: [REC_A.id] });
  assert.equal(none.status, 200);
  assert.equal(none.json.revoked, 0);
  assert.equal(seqOf(env), again);
});

test("2026-11-19 (review of #144): the Build page's revoke toast counts from the revoke's own answer, with no read beside it", () => {
  // it read the decisions before and counted the difference: a colleague's accept or revoke in between skewed the
  // number, and every revoke cost one more GET …/room-decisions
  const page = readFileSync(new URL("../app/(app)/run/page.tsx", import.meta.url), "utf8");
  const revoke = page.slice(page.indexOf("async function revoke(id: string)"), page.indexOf("// ---------- actions ----------"));
  assert.match(revoke, /const \{ revoked \} = await api\.revokeRoomDecisions\(term\.id, \[id\]\);/);
  assert.match(revoke, /title: `\$\{plural\(gone, "room decision"\)\} revoked`/);
  assert.doesNotMatch(page, /api\.getRoomDecisions\(/);
});

test("the build's room check is stamped with what the write compares, from the Build page's own choices", async () => {
  const { checkRooms } = await import("./build-schedule.ts");
  const sent = [];
  const ds = fx.dataset();
  const decision = { ...REC_A.decisions[0], acceptedBy: fx.ED, acceptedAt: "2026-11-11T09:00:00Z" };
  const answer = { decisions: [], recommendations: [], unfitRooms: [], problems: [], verdict: {} };
  await checkRooms(
    { term: { id: "t1", latestDatasetId: "ds1" }, dataset: ds, head: null, keepLocks: true, seed: { rows: [["x00000001", "95-703", "95-703 A"]] }, programs: [] },
    {
      choices: {
        getChoices: async () => ({ items: [], decisions: [] }),
        getRoomCaps: async () => ({ roomCaps: [], roomDecisions: { [decision.id]: decision }, decisionsKey: "dk", roomsKey: "rk" }),
        getTerm: async () => ({ term: {} }),
      },
      engine: async (body) => (sent.push(body), answer),
    },
  );
  assert.deepEqual(sent[0].stamp, { termId: "t1", datasetId: "ds1", headVersionId: null, decisionsKey: "dk", roomsKey: "rk" });
  assert.equal(sent[0].locks, "keep");
  assert.deepEqual(sent[0].roomDecisions, [D.decisionWire(decision)]);
  assert.deepEqual(sent[0].assignments, [["x00000001", "95-703", "95-703 A", true]], "the Master seed, locked, as the first build starts from");
});

test("review of #144: one click's decisions are listed by id in code-unit order, the order the engine checks them in", () => {
  // localeCompare put "|" before letters ("…|T|…" before "…|TR|…"); Python's sort, which room_moves.recommend uses to
  // check a click's decisions, puts it after them. With no typed max the order decides which move takes a section's
  // room, so the two must agree, or an accepted move reads "no longer fits" at once
  const one = (id) => ({ id, acceptedAt: "2026-11-11T12:00:00.000Z" });
  const listed = D.decisionList({ a: one("13-103 B|T|570|700|2|R3"), b: one("13-103 B|TR|570|650|2|R3"), c: one("13-103 A|T|570|700|2|R3") });
  assert.deepEqual(
    listed.map((d) => d.id),
    ["13-103 A|T|570|700|2|R3", "13-103 B|TR|570|650|2|R3", "13-103 B|T|570|700|2|R3"],
  );
  assert.deepEqual(listed.map((d) => d.id), [...listed.map((d) => d.id)].sort(), "JavaScript's default sort is code-unit order too");
});
