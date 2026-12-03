// node --test src/lib/store.test.mjs  (Node >= 23.6 strips the types; no emulator needed)
// Pure server logic, plus (round 8) the dataset freshness check on createRun through the real routes on the in-memory
// Firestore. The other Firestore paths (transactions, 409s, undo chain) are exercised by scripts/seed.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
// the lib uses extensionless relative imports (bundler style) and the "@/…" alias; let Node find the .ts files
import "./ts-resolve.mjs";

const { readFileSync } = await import("node:fs");
const { checkAssignments, checkEdit, createDataset, diffAssignments, hardConflicts, missingRequired, serverSummary, undoAuditFrom } = await import("./store.ts");
const { canonicalJson, datasetIdOf } = await import("./hash.ts");
const { adminApp, errorResponse, readBody, verifyUser } = await import("./firebaseAdmin.ts");
const { accessEmail, hasRole, inviteError, isEduEmail, realDataApproved, roleFor, staffAddError, UNLISTED_INVITE_MESSAGE } = await import("./roles.ts");

test("diffAssignments ports History.diff and counts", () => {
  const a = [
    ["s0000001", "95-703", "95-703 A", true],
    ["s0000001", "94-700", "94-700 B2", false],
    ["s0000002", "95-703", "95-703 C", true],
    ["s0000003", "95-891", "95-891 A", false],
  ];
  const b = [
    ["s0000001", "95-703", "95-703 A", true], // kept lock
    ["s0000001", "94-700", "94-700 B2", true], // lock-only change: not a change
    ["s0000002", "95-703", "95-703 A", false], // changed
    ["s0000004", "95-891", "95-891 B", false], // added
  ]; // s0000003 lost 95-891 (removed)
  const { changes, counts } = diffAssignments(a, b);
  assert.deepEqual(changes, [
    { andrewId: "s0000002", course: "95-703", before: "95-703 C", after: "95-703 A" },
    { andrewId: "s0000003", course: "95-891", before: "95-891 A", after: null },
    { andrewId: "s0000004", course: "95-891", before: null, after: "95-891 B" },
  ]);
  assert.deepEqual(counts, { changed: 1, added: 1, removed: 1, studentsChanged: 3, studentsLostCourse: 1, keptLocks: 1 });
  assert.equal(diffAssignments(b, b).changes.length, 0);
});

test("dataset id is order-independent for object keys, 32 hex", () => {
  assert.equal(canonicalJson({ b: [1, { d: 1, c: 2 }], a: "x" }), '{"a":"x","b":[1,{"c":2,"d":1}]}');
  const id = datasetIdOf({ v: 1, students: [], exemptions: { s1: ["95-703"] } });
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.equal(id, datasetIdOf({ exemptions: { s1: ["95-703"] }, students: [], v: 1 }));
});

const post = (body, headers = {}) => new Request("http://x/api", { method: "POST", body, headers });
const status = (p) => p.then(() => 200, (e) => e.status);

test("readBody: gender is never accepted; size and shape", async () => {
  assert.equal(await status(readBody(post(JSON.stringify({ a: [{ genders: {} }] })))), 400);
  assert.equal(await status(readBody(post(JSON.stringify({ students: [{ Gender: "F" }] })))), 400);
  assert.equal(await status(readBody(post(JSON.stringify({ inputs: { students: { mapping: { gender: "sex" } } } })))), 400);
  assert.equal(await status(readBody(post(JSON.stringify({ dataset: { students: [{ andrewId: "x00000001", program: "BIDA", gender: "F" }] } })))), 400);
  assert.equal(await status(readBody(post("[1]"))), 400);
  assert.equal(await status(readBody(post("{"))), 400);
  assert.equal(await status(readBody(post(JSON.stringify({ x: "y".repeat(1_000_001) })))), 413);
});

test("errorResponse never logs or returns the exception message", async () => {
  const logs = [];
  const orig = console.error;
  console.error = (...a) => logs.push(a.join(" "));
  const res = errorResponse(new TypeError("boom for abc12 jane@example.edu"));
  console.error = orig;
  assert.equal(res.status, 500);
  const text = JSON.stringify(await res.json()) + logs.join("\n");
  assert.ok(!text.includes("abc12") && !text.includes("jane@"), text);
  assert.ok(logs.join("\n").includes("TypeError"));
});

test("real student data is always approved", () => {
  const keep = process.env.REAL_DATA_APPROVED;
  delete process.env.REAL_DATA_APPROVED;
  assert.equal(realDataApproved(), true);
  process.env.REAL_DATA_APPROVED = "0";
  assert.equal(realDataApproved(), true);
  process.env.REAL_DATA_APPROVED = "1";
  assert.equal(realDataApproved(), true);
  if (keep === undefined) delete process.env.REAL_DATA_APPROVED;
  else process.env.REAL_DATA_APPROVED = keep;
});

test("roles: the access doc decides, nothing else; ranks; strict access emails", () => {
  process.env.SUPER_ADMIN_EMAILS = "Owner@Example.edu, @example.edu"; // retired (round 6): no env list grants anything
  process.env.ADMIN_EMAILS = "admin@example.edu"; // retired lists: ignored, so Remove on /access is final
  process.env.ALLOWED_EMAILS = "lead@example.edu";
  assert.equal(roleFor("owner@example.edu", true, "editor"), "editor");
  assert.equal(roleFor("Owner@Example.edu", true), null);
  for (const padded of [" owner@example.edu", "owner@example.edu ", "owner@example.edu\t", "owner@example.edu\u00a0"]) {
    assert.equal(accessEmail(padded), "owner@example.edu", JSON.stringify(padded)); // the lookup key is the exact folded address
    assert.equal(roleFor(padded, true), null, JSON.stringify(padded)); // and no row means no role, like the engine
  }
  assert.equal(roleFor("admin@example.edu", true, "editor"), "editor");
  assert.equal(roleFor("admin@example.edu", true), null);
  assert.equal(roleFor("lead@example.edu", true), null);
  assert.equal(roleFor("new@cmu.edu", true, "admin"), "admin");
  assert.equal(roleFor("new@cmu.edu", false, "admin"), null);
  assert.equal(roleFor("new@cmu.edu", true, "owner"), null); // unknown stored role = no access
  assert.equal(roleFor("other@example.edu", true), null);
  assert.equal(roleFor("owner@example.edu", false), null);
  delete process.env.SUPER_ADMIN_EMAILS;
  delete process.env.ADMIN_EMAILS;
  delete process.env.ALLOWED_EMAILS;
  assert.ok(hasRole("superadmin", "admin") && hasRole("superadmin", "superadmin") && hasRole("admin", "editor"));
  assert.ok(!hasRole("admin", "superadmin") && !hasRole("editor", "admin") && !hasRole(null, "editor"));
  assert.equal(accessEmail(" New@CMU.edu "), "new@cmu.edu");
  for (const v of ["@cmu.edu", "a@b@cmu.edu", "nobody", "a/b@cmu.edu", "a@cmu", `${"a".repeat(250)}@x.edu`, 42]) {
    assert.equal(accessEmail(v), null, String(v));
  }
});

test("a non-.edu user is rejected, whatever the row says", () => {
  assert.equal(roleFor("friend@example.com", true, "editor"), null);
  assert.equal(roleFor("friend@example.com", true, "superadmin"), null);
  assert.equal(roleFor("visitor@example.com", true), null);
  assert.ok(staffAddError("name@example.com"));
  assert.equal(isEduEmail("name@example.com") || isEduEmail("user@school.edu.com"), false);
});

test("an unlisted .edu user (a student) is rejected", () => {
  assert.equal(roleFor("student@andrew.cmu.edu", true), null);
  assert.equal(roleFor("student@cmu.edu", true, null), null);
  assert.equal(isEduEmail("name@andrew.cmu.edu") && isEduEmail("dean@cmu.edu"), true);
  assert.equal(staffAddError("name@andrew.cmu.edu"), null);
});

test("a listed .edu editor is allowed", () => {
  assert.equal(roleFor("lead@andrew.cmu.edu", true, "editor"), "editor");
  assert.equal(roleFor("lead@cmu.edu", true, "admin"), "admin");
});

test("no address is pinned in code: a Gmail address is never a super admin, and a stored .edu super admin is one", () => {
  for (const env of [undefined, "boss@example.edu", "boss@example.com"]) {
    if (env === undefined) delete process.env.SUPER_ADMIN_EMAILS;
    else process.env.SUPER_ADMIN_EMAILS = env;
    assert.equal(roleFor("boss@example.com", true), null, `no row, env ${env}`);
    assert.equal(roleFor("boss@example.edu", true), null, `no row, env ${env}`);
    assert.equal(roleFor("boss@example.edu", true, "superadmin"), "superadmin");
    assert.equal(roleFor("staff@andrew.cmu.edu", true, "admin"), "admin");
    assert.equal(roleFor("staff@andrew.cmu.edu", true, "editor"), "editor");
    assert.equal(roleFor("staff@andrew.cmu.edu", true, null), null);
  }
  delete process.env.SUPER_ADMIN_EMAILS;
});

test("a removed user is rejected right away", () => {
  // Next re-reads access/{email} on every request (no positive cache). After Remove, stored is null.
  assert.equal(roleFor("lead@andrew.cmu.edu", true, "editor"), "editor");
  assert.equal(roleFor("lead@andrew.cmu.edu", true, null), null);
});

test("an invite of an unlisted address is refused", () => {
  assert.equal(UNLISTED_INVITE_MESSAGE, "Ask a super admin to add this person first.");
  assert.equal(inviteError("student@andrew.cmu.edu", false), UNLISTED_INVITE_MESSAGE);
  assert.equal(inviteError("lead@andrew.cmu.edu", true), null);
  assert.equal(inviteError("not-an-email", false), "Enter a complete email address.");
});

test("adminApp refuses emulator settings in production and the Auth emulator without the Firestore one", () => {
  const keep = { ...process.env };
  try {
    process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9099";
    for (const fs of ["", undefined]) {
      if (fs === undefined) delete process.env.FIRESTORE_EMULATOR_HOST;
      else process.env.FIRESTORE_EMULATOR_HOST = fs;
      assert.throws(() => adminApp(), /without the Firestore emulator/); // unsigned test tokens + real data
    }
    process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
    process.env.NODE_ENV = "production"; // next start with .env.local
    assert.throws(() => adminApp(), /production server/);
  } finally {
    for (const k of ["FIREBASE_AUTH_EMULATOR_HOST", "FIRESTORE_EMULATOR_HOST", "NODE_ENV"]) {
      if (keep[k] === undefined) delete process.env[k];
      else process.env[k] = keep[k];
    }
  }
});

test("token checks ask Firebase for the disabled/revoked state (the emulator always does, so only this catches it)", () => {
  const src = readFileSync(new URL("./firebaseAdmin.ts", import.meta.url), "utf8");
  const calls = src.match(/verifyIdToken\([^)]*\)/g) ?? [];
  assert.deepEqual(calls, ["verifyIdToken(token, true)"]);
});

// ---------- schedule checks ----------
const sec = (course, section, days, start, end, mini = "F") => ({
  course, section, title: "", units: 12, mini, meetings: [{ days, start, end }], capacity: 0, enrolled: 0,
});
const ds = {
  v: 1,
  sections: [
    sec("95-703", "A", "MW", 600, 680),
    sec("95-891", "A", "M", 640, 700, "1"), // overlaps 95-703 A on Monday, mini 1 within F
    sec("95-891", "B", "M", 640, 700, "2"),
    sec("94-700", "A1", "TR", 600, 680, "1"),
    sec("94-700", "A2", "TR", 600, 680, "2"), // same time as A1, other mini: no clash
  ],
  students: [
    { andrewId: "x00000001", program: "P" },
    { andrewId: "x00000002", program: "P" },
  ],
  programs: [{ name: "P", coreCourses: ["95-703", "95-891"], coreUnitTarget: 24, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
  exemptions: { x00000002: ["95-891"] },
};

test("dataset writes reject invalid meeting times before reaching Firestore", async () => {
  for (const [start, end] of [[-1, 60], [60, 60], [90, 60], [0, 1e12], [0, 1441], [0.5, 60]]) {
    const dataset = structuredClone(ds);
    dataset.sections[0].meetings = [{ days: "M", start, end }];
    await assert.rejects(createDataset({ uid: "test", email: "test@example.edu", role: "editor" },
      { dataMode: "synthetic" }, { dataset }), (e) => e.status === 400 && /Meeting times/.test(e.message));
  }
});

test("dataset keeps a program's sheet and omits an empty one", async () => {
  // #111: the office's Conflict Sheets tab rides on the program; an empty one is left off so an older dataset keeps its id
  const { checkDatasetForTest } = await import("./store.ts");
  const dataset = structuredClone(ds);
  dataset.programs = [{ ...ds.programs[0], sheet: "HCAIT" }, { ...ds.programs[0], name: "Q", sheet: "" }, { ...ds.programs[0], name: "R" }];
  const out = checkDatasetForTest(dataset);
  assert.equal(out.programs[0].sheet, "HCAIT");
  assert.ok(!("sheet" in out.programs[1]) && !("sheet" in out.programs[2]));
  assert.equal(datasetIdOf(checkDatasetForTest(ds)), datasetIdOf(checkDatasetForTest(structuredClone(ds))));
  assert.notEqual(datasetIdOf(out), datasetIdOf(checkDatasetForTest(ds)));
  assert.throws(() => checkDatasetForTest({ ...dataset, programs: [{ ...ds.programs[0], sheet: "x".repeat(41) }] }));
});

test("2026-11-20 (the owner): a dataset's exempt answers are kept per program and cell; a bad key or value refuses it (twin of webapi.exempt_rules_from_json)", async () => {
  const { checkDatasetForTest } = await import("./store.ts");
  const key = "MSPPM|90-707;90-711;90-777";
  const out = checkDatasetForTest({ ...structuredClone(ds), exemptRules: { [key]: "first_only", "MSPPM|90-710;90-709": "sometimes" } });
  assert.deepEqual(out.exemptRules, { [key]: "first_only" }, "a value that is neither word is dropped");
  assert.ok(!("exemptRules" in checkDatasetForTest({ ...structuredClone(ds), exemptRules: {} })), "left out when empty, so a dataset keeps its id");
  // a bare program (how the answers were keyed before the per-cell rule), a one-course key, or a value that is not text
  for (const exemptRules of [{ MSPPM: "first_only" }, { "MSPPM|90-707": "whole" }, { [key]: 1 }]) {
    assert.throws(() => checkDatasetForTest({ ...structuredClone(ds), exemptRules }), /dataset\.exemptRules/, JSON.stringify(exemptRules));
  }
});

test("round 2 re-review: a dataset without the meetingRooms mark reads later meetings as TBA; with it, as written", async () => {
  // the convert dropped every later row's room before meetings kept them, so that row's room is unknown, not the first
  // row's (stored datasets pooled falsely until converted again); the engine marks a later meeting in its section's room
  const { checkDatasetForTest } = await import("./store.ts");
  const dataset = structuredClone(ds);
  dataset.sections[0] = { ...dataset.sections[0], room: "HBH 1002", meetings: [{ days: "M", start: 540, end: 620 }, { days: "F", start: 540, end: 620 }] };
  assert.deepEqual(checkDatasetForTest(dataset).sections[0].meetings, [{ days: "M", start: 540, end: 620 }, { days: "F", start: 540, end: 620, room: "TBA" }]);
  const marked = checkDatasetForTest({ ...dataset, meetingRooms: true });
  assert.equal(marked.meetingRooms, true);
  assert.deepEqual(marked.sections[0].meetings, [{ days: "M", start: 540, end: 620 }, { days: "F", start: 540, end: 620 }]);
  assert.ok(!("meetingRooms" in checkDatasetForTest(ds)), "left out when not sent, so a dataset keeps its id");
});

test("checkAssignments rejects clashes on a run, allows a flagged manual override", () => {
  const term = { dataMode: "synthetic" };
  const clashRows = [
    ["x00000001", "95-703", "95-703 A", true],
    ["x00000001", "95-891", "95-891 A", true],
  ];
  assert.equal(hardConflicts(ds, clashRows).length, 1);
  assert.equal(
    (() => {
      try {
        checkAssignments(clashRows, ds, term);
        return 200;
      } catch (e) {
        return e.status;
      }
    })(),
    400,
  );
  assert.deepEqual(checkAssignments(clashRows, ds, term, true), clashRows);
  const summary = serverSummary(
    { students: 0, assignments: 0, hardConflicts: 0, unplaced: 0, overCapacitySections: 0, maxSectionSpread: 0, studentsWithLongDays: 0, meanMiniImbalanceUnits: 0 },
    ds,
    clashRows,
    [],
  );
  assert.equal(summary.hardConflicts, 1);
  assert.equal(summary.assignments, 2);
});

test("undoAuditFrom reverses student/course/from/to for History and Review", () => {
  const fields = undoAuditFrom({ student: "x00000001", course: "95-891", from: "95-891 A", to: "95-891 B" }, "move");
  assert.deepEqual(fields.student, "x00000001");
  assert.equal(fields.course, "95-891");
  assert.equal(fields.from, "95-891 B");
  assert.equal(fields.to, "95-891 A");
  assert.equal(fields.meta.undoneKind, "move");
  const empty = undoAuditFrom(null, "undo");
  assert.equal(empty.student, null);
  assert.equal(empty.meta.undoneKind, "undo");
});

test("hardConflicts ports metrics.hard_conflicts (minis, days, times)", () => {
  assert.deepEqual(hardConflicts(ds, [["x00000001", "95-703", "95-703 A", false], ["x00000001", "95-891", "95-891 A", false]]), [
    ["x00000001", "95-703 A", "95-891 A"],
  ]);
  assert.deepEqual(hardConflicts(ds, [["x00000001", "94-700", "94-700 A1", false], ["x00000002", "94-700", "94-700 A2", false]]), []);
  assert.deepEqual(hardConflicts(ds, [["x00000001", "95-891", "95-891 A", false], ["x00000001", "94-700", "94-700 A1", false]]), []);
});

test("missingRequired: core courses minus exemptions, neither assigned nor unplaced, in the run's scope", () => {
  const a = [["x00000001", "95-703", "95-703 A", false], ["x00000002", "95-703", "95-703 A", false]];
  assert.equal(missingRequired(ds, [], a, []), 1); // x00000001 lacks 95-891; x00000002 is exempt from it
  assert.equal(missingRequired(ds, [], a, [["x00000001", "95-891", "no section"]]), 0);
  assert.equal(missingRequired(ds, ["OTHER"], [], []), 0); // out of scope and no row
});

test("checkEdit: an edit may only change the pair it names, and the audit facts come from the saved state", () => {
  const base = {
    assignments: [
      ["x00000001", "95-703", "95-703 A", false],
      ["x00000002", "95-703", "95-703 A", true],
      ["x00000002", "94-700", "94-700 A1", false],
    ],
    unplaced: [["x00000001", "95-891", "no section"]],
  };
  const status = (fn) => {
    try {
      fn();
      return 200;
    } catch (e) {
      return e.status;
    }
  };
  // lock/unlock are built from the base: whatever else the client sent is not stored
  const lock = checkEdit("lock", base, "x00000001", "95-703", null);
  assert.deepEqual(lock.assignments, [["x00000001", "95-703", "95-703 A", true], ...base.assignments.slice(1)]);
  assert.equal(lock.from, "95-703 A");
  assert.equal(lock.to, "95-703 A");
  assert.equal(status(() => checkEdit("lock", base, "x00000002", "95-703", null)), 400); // already locked
  assert.equal(status(() => checkEdit("unlock", base, "x00000001", "95-891", null)), 400); // no such placement
  // move: only the named pair changes; from/to are the server's
  const moved = { assignments: base.assignments.map((r, i) => (i === 2 ? ["x00000002", "94-700", "94-700 A2", true] : r)), unplaced: base.unplaced };
  const m = checkEdit("move", base, "x00000002", "94-700", moved);
  assert.deepEqual([m.from, m.to], ["94-700 A1", "94-700 A2"]);
  assert.equal(status(() => checkEdit("move", base, "x00000001", "95-703", moved)), 400); // names another pair
  const sneaky = { ...moved, assignments: moved.assignments.slice(1) }; // ...and also drops a placement
  assert.equal(status(() => checkEdit("move", base, "x00000002", "94-700", sneaky)), 400);
  const unlocks = { ...moved, assignments: moved.assignments.map((r, i) => (i === 1 ? [r[0], r[1], r[2], false] : r)) };
  assert.equal(status(() => checkEdit("move", base, "x00000002", "94-700", unlocks)), 400); // ...and unlocks another
  assert.equal(status(() => checkEdit("move", base, "x00000002", "94-700", { ...moved, unplaced: [] })), 400); // drops an unplaced row
  // drop: the pair goes, an unplaced row for it may be added
  const dropped = { assignments: base.assignments.slice(0, 2), unplaced: [...base.unplaced, ["x00000002", "94-700", "dropped"]] };
  const d = checkEdit("drop", base, "x00000002", "94-700", dropped);
  assert.deepEqual([d.from, d.to, d.unplacedAdded], ["94-700 A1", null, 1]);
  assert.equal(status(() => checkEdit("drop", base, "x00000002", "94-700", base)), 400); // nothing dropped
  // add / override: a new placement for a course the student did not have
  const added = {
    assignments: [...base.assignments, ["x00000001", "94-700", "94-700 A1", true]],
    unplaced: base.unplaced,
  };
  const a = checkEdit("add", base, "x00000001", "94-700", added);
  assert.deepEqual([a.from, a.to], [null, "94-700 A1"]);
  const o = checkEdit("override", base, "x00000001", "94-700", added);
  assert.equal(o.to, "94-700 A1");
  assert.equal(status(() => checkEdit("add", base, "x00000002", "94-700", moved)), 400); // already placed
  // swap: named course is added/moved and another course for the same student is dropped
  const swapped = {
    assignments: [
      ["x00000001", "95-703", "95-703 A", false],
      ["x00000002", "95-703", "95-703 A", true],
      ["x00000002", "95-891", "95-891 A", true],
    ],
    unplaced: [...base.unplaced, ["x00000002", "94-700", "dropped"]],
  };
  const sw = checkEdit("swap", base, "x00000002", "95-891", swapped, "94-700");
  assert.deepEqual([sw.from, sw.to, sw.alsoFrom], [null, "95-891 A", "94-700 A1"]);
  assert.equal(status(() => checkEdit("swap", base, "x00000002", "95-891", swapped, null)), 400);
  assert.equal(status(() => checkEdit("swap", base, "x00000002", "94-700", moved, "95-703")), 400); // 95-703 not dropped
});

test("emulator mode: requests addressed to any host but loopback are refused (421) before the token is read", async () => {
  const keep = process.env.FIRESTORE_EMULATOR_HOST;
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  try {
    const at = (host) => verifyUser(new Request("http://x/api/me", { headers: { host } })).then(() => 200, (e) => e.status);
    assert.equal(await at("evil.example:3000"), 421); // a DNS-rebinding page
    assert.equal(await at("127.0.0.1"), 421); // no port: not what the dev server is reached on
    for (const ok of ["127.0.0.1:3000", "localhost:3000", "[::1]:3000"]) assert.equal(await at(ok), 401, ok); // no token
  } finally {
    if (keep === undefined) delete process.env.FIRESTORE_EMULATOR_HOST;
    else process.env.FIRESTORE_EMULATOR_HOST = keep;
  }
});


test("dataset writes reject gender and unexpected student fields", async () => {
  const withGender = structuredClone(ds);
  withGender.students[0].gender = "F";
  await assert.rejects(createDataset({ uid: "test", email: "test@example.edu", role: "editor" },
    { dataMode: "synthetic" }, { dataset: withGender }), e => e.status === 400);
  const negative = structuredClone(ds); negative.sections[0].capacity = -20; // a negative max made the engine divide by zero
  await assert.rejects(createDataset({ uid: "test", email: "test@example.edu", role: "editor" },
    { dataMode: "synthetic" }, { dataset: negative }), e => e.status === 400 && /Section capacity must not be negative/.test(e.message));
  const extra = structuredClone(ds); extra.students[0].nickname = "Skip";
  await assert.rejects(createDataset({ uid: "test", email: "test@example.edu", role: "editor" },
    { dataMode: "synthetic" }, { dataset: extra }), e => e.status === 400 && /only andrewId, program, name and track/.test(e.message));
});

test("an exhausted Firestore quota is a 503 with a plain message, never a 500 (P0-1)", async () => {
  const { isQuotaError, QUOTA_MESSAGE } = await import("./firebaseAdmin.ts");
  const quiet = console.error;
  console.error = () => undefined;
  try {
    const grpc = Object.assign(new Error("8 RESOURCE_EXHAUSTED: Quota exceeded."), { code: 8 });
    const res = errorResponse(grpc);
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, QUOTA_MESSAGE);
    assert.match(QUOTA_MESSAGE, /midnight Pacific/);
    assert.ok(isQuotaError({ code: "resource-exhausted" }));
    assert.ok(isQuotaError(new Error("Quota exceeded.")));
    assert.ok(!isQuotaError(new Error("permission denied")));
    assert.equal(errorResponse(new Error("boom")).status, 500);
  } finally {
    console.error = quiet;
  }
});

test("an expired, revoked or malformed token is a 401, an Auth outage stays a 500 (P0-1)", async () => {
  const { authErrorStatus } = await import("./firebaseAdmin.ts");
  for (const code of ["auth/id-token-expired", "auth/id-token-revoked", "auth/user-disabled", "auth/argument-error"]) {
    assert.equal(authErrorStatus({ code }), 401, code);
  }
  assert.equal(authErrorStatus({ code: "auth/internal-error" }), null);
  assert.equal(authErrorStatus(new TypeError("fetch failed")), null);
  assert.equal(authErrorStatus(null), null);
  // and no token at all is a 401 before any Auth call
  const status = await verifyUser(new Request("http://127.0.0.1:3000/api/me")).then(() => 200, (e) => e.status);
  assert.equal(status, 401);
});

test("old stored settings with the removed gender/evening rule load and are ignored (B5)", async () => {
  const { createRun } = await import("./store.ts");
  void createRun; // checkSettings is internal: exercised through the exported serverSummary path's siblings below
  // checkSettings keeps unknown numeric / boolean keys (the engine ignores them) and refuses only invalid values
  const mod = await import("./store.ts");
  const check = mod.checkSettingsForTest;
  assert.ok(check, "checkSettingsForTest is exported for this test");
  const s = check({ seed: 7, noWomenEvening: true, weightEvening: 5 });
  assert.equal(s.seed, 7);
  assert.throws(() => check({ seed: 7, noWomenEvening: "yes" }), /invalid value/);
});

test("a dataset section may carry an optional room; old datasets without one are unchanged", async () => {
  const { checkDatasetForTest } = await import("./store.ts");
  const base = {
    v: 1,
    sections: [{ course: "95-703", section: "A", title: "", units: 12, mini: "F", meetings: [], capacity: 10, enrolled: 0 }],
    students: [{ andrewId: "x00000001", program: "BIDA" }],
    programs: [{ name: "BIDA", coreCourses: ["95-703"], coreUnitTarget: 12, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    exemptions: {},
  };
  assert.ok(!("room" in checkDatasetForTest(base).sections[0]));
  const withRoom = { ...base, sections: [{ ...base.sections[0], room: " HBH 1006 " }] };
  assert.equal(checkDatasetForTest(withRoom).sections[0].room, "HBH 1006");
  // round 2 review (2026-10-31, #114): a meeting keeps its own room and seats; none leaves the meeting (and id) as before
  const mtg = (m) => ({ ...base, sections: [{ ...base.sections[0], meetings: [{ days: "MW", start: 540, end: 620, ...m }] }] });
  assert.deepEqual(checkDatasetForTest(mtg({ room: " HBH 1500 ", roomCapacity: 10 })).sections[0].meetings, [{ days: "MW", start: 540, end: 620, room: "HBH 1500", roomCapacity: 10 }]);
  assert.deepEqual(checkDatasetForTest(mtg({ room: "", roomCapacity: 10 })).sections[0].meetings, [{ days: "MW", start: 540, end: 620 }]);
  assert.deepEqual(checkDatasetForTest(mtg({ room: "HBH 1500", roomCapacity: -3 })).sections[0].meetings, [{ days: "MW", start: 540, end: 620, room: "HBH 1500" }]);
  assert.equal(datasetIdOf(checkDatasetForTest(mtg({}))), datasetIdOf(checkDatasetForTest(mtg({ room: " " }))));
});

test("round 9 (F5): a section may carry its typed maxEnrollment; none, null or 0 leaves no field, a bad value is refused", async () => {
  const { checkDatasetForTest, MAX_ENROLLMENT_MAX } = await import("./store.ts");
  const section = { course: "95-703", section: "A", title: "", units: 12, mini: "F", meetings: [], capacity: 38, enrolled: 0, room: "HBH 1006", roomCapacity: 38 };
  const base = {
    v: 1,
    sections: [section],
    students: [{ andrewId: "x00000001", program: "BIDA" }],
    programs: [{ name: "BIDA", coreCourses: ["95-703"], coreUnitTarget: 12, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    exemptions: {},
  };
  const withMax = (v) => ({ ...base, sections: [{ ...section, maxEnrollment: v }] });
  // an upload from before round 9 is stored exactly as before, so its dataset id doesn't move
  const old = checkDatasetForTest(base);
  assert.ok(!("maxEnrollment" in old.sections[0]));
  for (const none of [undefined, null, 0]) {
    const d = checkDatasetForTest(withMax(none));
    assert.ok(!("maxEnrollment" in d.sections[0]), `${none}: no field`);
    assert.equal(datasetIdOf(d), datasetIdOf(old), `${none}: the same dataset id`);
  }
  assert.equal(checkDatasetForTest(withMax(40)).sections[0].maxEnrollment, 40);
  assert.equal(checkDatasetForTest(withMax(MAX_ENROLLMENT_MAX)).sections[0].maxEnrollment, MAX_ENROLLMENT_MAX);
  assert.notEqual(datasetIdOf(checkDatasetForTest(withMax(40))), datasetIdOf(old), "a typed max is part of the dataset");
  // the limit itself is unchanged: `capacity` is still what the engine holds a section to
  assert.equal(checkDatasetForTest(withMax(40)).sections[0].capacity, 38);
  // round 9 review: a whole number above the bound (999999 for "unlimited") is none typed, not a refused upload
  for (const big of [MAX_ENROLLMENT_MAX + 1, 999999]) {
    const d = checkDatasetForTest(withMax(big));
    assert.ok(!("maxEnrollment" in d.sections[0]), `${big}: no field`);
    assert.equal(d.sections[0].capacity, 38, `${big}: the limit stays`);
  }
  for (const badValue of [-1, 2.5, "40", NaN, Infinity, true, {}]) {
    assert.throws(() => checkDatasetForTest(withMax(badValue)), (e) => e.status === 400 && /maxEnrollment must be a whole number of seats from 1 to 100,000, or 0 for none\./.test(e.message), String(badValue));
  }
  // the engine's round 9 marker is kept (a build works every limit out again from it); anything but true is dropped
  assert.equal(checkDatasetForTest({ ...base, recordsMax: true }).recordsMax, true);
  assert.notEqual(datasetIdOf(checkDatasetForTest({ ...base, recordsMax: true })), datasetIdOf(old));
  for (const other of [false, "true", 1]) assert.ok(!("recordsMax" in checkDatasetForTest({ ...base, recordsMax: other })), String(other));
});

test("round 9 (F5): every file name the types name is one the server records an export of, the roster files included", async () => {
  const { auditFilesForTest } = await import("./store.ts");
  const files = auditFilesForTest();
  assert.ok(files.includes("section_roster.xlsx"), "one section's roster");
  assert.ok(files.includes("section_rosters.zip"), "every section's roster in one zip");
  const types = readFileSync(new URL("./types.ts", import.meta.url), "utf8");
  const block = (name) => {
    const m = new RegExp(`export type ${name} =([\\s\\S]*?);\\n`).exec(types);
    assert.ok(m, name);
    return [...m[1].matchAll(/"([a-z0-9_]+\.(?:xlsx|zip))"/g)].map((x) => x[1]);
  };
  const named = [...block("ExportFile"), ...block("AuditFile")];
  assert.ok(named.includes("section_roster.xlsx") && named.includes("section_rosters.zip"));
  for (const f of named) assert.ok(files.includes(f), `${f} is in AUDIT_FILES`);
  assert.equal(new Set(files).size, files.length, "no name twice");
});

test("round 8 (G01): a build on an upload the term has since replaced is refused; the latest, and a dataset derived from it, build", async () => {
  const { installTestFirestore } = await import("./test-firestore.mjs");
  const fx = await import("./advisor-fixture.mjs");
  const { forgetNoAccess } = await import("./firebaseAdmin.ts");
  const { STALE_DATASET } = await import("./store.ts");
  const runs = await import(new URL("../app/api/terms/[termId]/runs/route.ts", import.meta.url).href);
  const datasets = await import(new URL("../app/api/terms/[termId]/datasets/route.ts", import.meta.url).href);
  const env = installTestFirestore();
  fx.seedWorld(env);
  forgetNoAccess(fx.ERIN);
  const t1 = { termId: "t1" };
  const build = (datasetId) =>
    fx.call(runs, "POST", { email: fx.ERIN, params: t1, body: { kind: "engine", datasetId, settings: {}, programs: [], baseRunId: env.db.read("terms/t1").headRunId, assignments: fx.assignments(), unplaced: fx.unplaced(), summary: fx.SUMMARY } }, env);
  const upload = (dataset, extra = {}) => fx.call(datasets, "POST", { email: fx.ERIN, params: t1, body: { dataset, importReport: { errors: [], warnings: [] }, inputs: {}, ...extra } }, env);
  // a second upload (one more synthetic student) becomes the term's latest dataset
  const ds2 = fx.dataset();
  ds2.students.push({ andrewId: "x00000005", program: "BIDA", name: "Test Student 005" });
  const up = await upload(ds2);
  assert.equal(up.status, 201, up.text);
  const latest = up.json.datasetId;
  assert.equal(env.db.read("terms/t1").latestDatasetId, latest);
  // a page that still holds the first upload: refused with the plain sentence; the latest builds
  const stale = await build("ds1");
  assert.equal(stale.status, 409, stale.text);
  assert.equal(stale.json.error, STALE_DATASET);
  assert.equal(env.db.read("terms/t1").runCounter, 1, "nothing built");
  const ok = await build(latest);
  assert.equal(ok.status, 201, ok.text);
  // a dataset derived from the latest (the course picks applied) names its base, never becomes the latest, and builds
  const derived = (base, exemptions) => upload({ ...ds2, exemptions }, { derived: true, baseDatasetId: base });
  const d1 = await derived(latest, { x00000001: ["93-801"] });
  assert.equal(d1.status, 201, d1.text);
  assert.equal(env.db.read(`terms/t1/datasets/${d1.json.datasetId}`).baseDatasetId, latest);
  assert.equal(env.db.read("terms/t1").latestDatasetId, latest, "a derived dataset never becomes the latest");
  assert.equal((await build(d1.json.datasetId)).status, 201);
  // one derived from the older upload is refused like the older upload itself
  const d2 = await derived("ds1", { x00000002: ["93-801"] });
  assert.equal(d2.status, 201, d2.text);
  const staleDerived = await build(d2.json.datasetId);
  assert.equal(staleDerived.status, 409);
  assert.equal(staleDerived.json.error, STALE_DATASET);
  // a base that is not a dataset of this term is refused before anything is written
  assert.equal((await derived("nosuchdataset00000000000000000000", { x00000003: ["93-801"] })).status, 400);
  // round 8 code review: a derived dataset with no base (a page from before round 8) is told to reload
  const noBase = await upload({ ...ds2, exemptions: { x00000004: ["93-801"] } }, { derived: true });
  assert.equal(noBase.status, 400, noBase.text);
  assert.match(noBase.json.error, /Reload it, then build again/);
  // the same tables derived from two uploads are two datasets, each naming its own base: a newer upload whose tables
  // plus the picks match an earlier derived dataset builds (it used to keep the old base and be refused for good)
  const same = { x00000001: ["93-801"] };
  const fromLatest = await derived(latest, same);
  const ds3 = structuredClone(ds2);
  ds3.students.push({ andrewId: "x00000006", program: "BIDA", name: "Test Student 006" });
  const up3 = await upload(ds3);
  const latest3 = up3.json.datasetId;
  const fromNewest = await upload({ ...ds2, exemptions: same }, { derived: true, baseDatasetId: latest3 });
  assert.notEqual(fromNewest.json.datasetId, fromLatest.json.datasetId);
  assert.equal(env.db.read(`terms/t1/datasets/${fromNewest.json.datasetId}`).baseDatasetId, latest3);
  assert.equal((await build(fromNewest.json.datasetId)).status, 201);
});

test("round 8 code review: seededFromMaster is a first build's count only, whole and no more than the locked rows", async () => {
  const { installTestFirestore } = await import("./test-firestore.mjs");
  const fx = await import("./advisor-fixture.mjs");
  const { forgetNoAccess } = await import("./firebaseAdmin.ts");
  const runs = await import(new URL("../app/api/terms/[termId]/runs/route.ts", import.meta.url).href);
  const env = installTestFirestore();
  fx.seedWorld(env);
  forgetNoAccess(fx.ERIN);
  const build = (seededFromMaster, baseRunId = env.db.read("terms/t1").headRunId, assignments = fx.assignments()) =>
    fx.call(runs, "POST", { email: fx.ERIN, params: { termId: "t1" }, body: { kind: "engine", datasetId: "ds1", settings: {}, programs: [], baseRunId, assignments, unplaced: fx.unplaced(), summary: fx.SUMMARY, seededFromMaster } }, env);
  // on a rebuild (a head run exists) it is refused
  assert.equal((await build({ kept: 1, unknown: 0, notInDataset: 0 })).status, 400);
  // negative, fractional or huge counts are refused
  for (const bad of [{ kept: -5, unknown: 0, notInDataset: 0 }, { kept: 0, unknown: 1e308, notInDataset: 0 }, { kept: 0, unknown: 0, notInDataset: 0.5 }]) {
    assert.equal((await build(bad, null)).status, 400, JSON.stringify(bad));
  }
  // more kept than locked rows is refused; within them it is stored
  const locked = fx.assignments().map((a, i) => (i < 2 ? [a[0], a[1], a[2], true] : a));
  assert.equal((await build({ kept: 3, unknown: 0, notInDataset: 0 }, null, locked)).status, 400);
  env.seed("terms/t1", { ...env.db.read("terms/t1"), headRunId: null }); // a term with no schedule yet: a first build
  const ok = await build({ kept: 2, unknown: 1, notInDataset: 0 }, null, locked);
  assert.equal(ok.status, 201, ok.text);
});

// Re-pinned 2026-11-11 (PR 4b-1): an engine run no longer moves rooms. Re-pinned 2026-11-14 (the cleanup of #144):
// `roomMoves` from a browser are never read at all, so never checked and never stored (a run's legacy allowance, read on
// a restore, must never be something a browser sent); the room flags are kept as before.
test("2026-11-09: an engine run keeps its room flags as data, never the room moves a browser sends; a malformed flag or one on a reimport is refused", async () => {
  const { installTestFirestore } = await import("./test-firestore.mjs");
  const fx = await import("./advisor-fixture.mjs");
  const { forgetNoAccess } = await import("./firebaseAdmin.ts");
  const runs = await import(new URL("../app/api/terms/[termId]/runs/route.ts", import.meta.url).href);
  const env = installTestFirestore();
  fx.seedWorld(env);
  forgetNoAccess(fx.ERIN);
  const move = { section: "95-796 D1", meeting: 1, days: "MW", start: 570, end: 650, mini: "1", fromRoom: "HBH 1206", fromSeats: 60, toRoom: "HBH A301", toSeats: 150, seatsNeeded: 44, students: 96, with: [{ section: "95-796 D1", students: 42 }, { section: "95-896 A", students: 54 }], stage: "before", why: "95-796 D1 moved from HBH 1206 to HBH A301 …" };
  const flag = { room: "HBH 1", days: "TR", start: 570, end: 650, mini: "F", students: 70, seats: 60, seatsNeeded: 40, with: [], why: "HBH 1, TR 9:30AM-10:50AM: …" };
  const build = (extra, kind = "engine") =>
    fx.call(runs, "POST", { email: fx.ERIN, params: { termId: "t1" }, body: { kind, datasetId: "ds1", settings: {}, programs: [], baseRunId: env.db.read("terms/t1").headRunId, assignments: fx.assignments(), unplaced: fx.unplaced(), summary: fx.SUMMARY, ...(kind === "engine" ? {} : { reimport: { filename: "x.xlsx", applied: 1, rejected: 0 } }), ...extra } }, env);
  for (const bad of [{ roomFlags: [{ ...flag, seats: -1 }] }, { roomFlags: [{ ...flag, start: 2000 }] }, { roomFlags: "x" }]) {
    assert.equal((await build(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await build({ roomFlags: [flag] }, "reimport")).status, 400);
  assert.equal((await build({ roomDecisions: ["x"] }, "reimport")).status, 400);
  const ok = await build({ roomMoves: [move, { ...move, start: 2000 }, "x"], roomFlags: [flag] });
  assert.equal(ok.status, 201, ok.text);
  const run = env.db.read(`terms/t1/runs/${ok.json.run.id}`);
  assert.equal(run.roomMoves, undefined, "never read, never stored");
  assert.deepEqual(run.roomFlags, [flag]);
  const none = await build({});
  assert.equal(none.status, 201, none.text);
  assert.equal(env.db.read(`terms/t1/runs/${none.json.run.id}`).roomMoves, undefined, "no moves: no field, as on older runs");
});

test("round 11: a dataset may carry the room sheet's rows; none or an empty list leaves no field and keeps the id, a bad row is refused", async () => {
  const { checkDatasetForTest, DATASET_ROOMS_MAX } = await import("./store.ts");
  const base = {
    v: 1,
    sections: [{ course: "95-703", section: "A", title: "", units: 12, mini: "F", meetings: [], capacity: 38, enrolled: 0, room: "HBH 1006", roomCapacity: 38 }],
    students: [{ andrewId: "x00000001", program: "BIDA" }],
    programs: [{ name: "BIDA", coreCourses: ["95-703"], coreUnitTarget: 12, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    exemptions: {},
  };
  const old = checkDatasetForTest(base);
  assert.ok(!("rooms" in old));
  assert.ok(!("rooms" in checkDatasetForTest({ ...base, rooms: [] })));
  assert.equal(datasetIdOf(checkDatasetForTest({ ...base, rooms: [] })), datasetIdOf(old));
  const rooms = [{ room: " HBH 1006 ", seats: 38 }, { room: "HBH 2003", seats: 60 }];
  assert.deepEqual(checkDatasetForTest({ ...base, rooms }).rooms, [{ room: "HBH 1006", seats: 38 }, { room: "HBH 2003", seats: 60 }]);
  assert.notEqual(datasetIdOf(checkDatasetForTest({ ...base, rooms })), datasetIdOf(old), "the sheet is part of the dataset");
  assert.equal(DATASET_ROOMS_MAX, 2000);
  for (const bad of [[{ room: "HBH 1006", seats: 0 }], [{ room: "HBH 1006", seats: "38" }], [{ room: "", seats: 38 }], [{ seats: 38 }], Array.from({ length: DATASET_ROOMS_MAX + 1 }, () => ({ room: "R", seats: 1 })), {}]) {
    assert.throws(() => checkDatasetForTest({ ...base, rooms: bad }), (e) => e.status === 400, JSON.stringify(bad).slice(0, 50));
  }
});

test("2026-10-30: a section may carry the office's short name for its course; blank leaves no field (same dataset id)", async () => {
  const { checkDatasetForTest } = await import("./store.ts");
  const section = { course: "95-703", section: "A", title: "Database Management", units: 12, mini: "F", meetings: [], capacity: 38, enrolled: 0 };
  const base = {
    v: 1,
    sections: [section],
    students: [{ andrewId: "x00000001", program: "BIDA" }],
    programs: [{ name: "BIDA", coreCourses: ["95-703"], coreUnitTarget: 12, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    exemptions: {},
  };
  const withShort = (v) => ({ ...base, sections: [{ ...section, shortName: v }] });
  const old = checkDatasetForTest(base);
  for (const none of [undefined, "", "   "]) {
    const d = checkDatasetForTest(withShort(none));
    assert.ok(!("shortName" in d.sections[0]), `${JSON.stringify(none)}: no field`);
    assert.equal(datasetIdOf(d), datasetIdOf(old));
  }
  assert.equal(checkDatasetForTest(withShort(" Intro\nPython ")).sections[0].shortName, "Intro Python");
  assert.equal(checkDatasetForTest(withShort("x".repeat(90))).sections[0].shortName.length, 40);
});

test("2026-11-20 (the build plan 4): a dataset's preferences are kept when valid, left out when missing or empty (the id stays), refused when malformed", async () => {
  const { checkDatasetForTest } = await import("./store.ts");
  const plain = checkDatasetForTest(structuredClone(ds));
  assert.equal("preferences" in plain, false);
  assert.equal(datasetIdOf(checkDatasetForTest({ ...structuredClone(ds), preferences: {} })), datasetIdOf(plain));
  assert.equal(datasetIdOf(checkDatasetForTest({ ...structuredClone(ds), preferences: { s1: [] } })), datasetIdOf(plain));
  const kept = checkDatasetForTest({ ...structuredClone(ds), preferences: { s1: ["95-703 B", "90-711"] } });
  assert.deepEqual(kept.preferences, { s1: ["95-703 B", "90-711"] });
  assert.notEqual(datasetIdOf(kept), datasetIdOf(plain));
  for (const bad of [{ s1: ["90707B"] }, { s1: Array(13).fill("90-711") }, { s1: "90-711" }, ["s1"]]) {
    assert.throws(() => checkDatasetForTest({ ...structuredClone(ds), preferences: bad }), /preferences/);
  }
});
