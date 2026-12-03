// node --test src/lib/rooms.test.mjs — round 9 room limits: normalizeRoom and sectionLimit agree with the engine's
// twins (scheduler/rooms.py, run through Python), withRoomCaps applies edited capacities at a build (the same object
// when nothing changes; a dataset from before round 9 is only ever lowered), and the Rooms page rows. Synthetic data.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { normalizeRoom, sectionLimit, withRoomCaps, roomRows, roomOverrides, seatsToSave, validSeats, ROOM_SEATS_ERROR, ROOM_SEATS_MAX } = await import("./rooms.ts");

const python = existsSync(".venv/bin/python") ? ".venv/bin/python" : existsSync(".venv/Scripts/python.exe") ? ".venv/Scripts/python.exe" : "python3";
// Windows: the child reads stdin in its console encoding unless told otherwise, which mangles the non-ASCII room
// names this file compares (FÍ12, STRAßE9). UTF-8 on both sides keeps the parity check meaningful off CI.
process.env.PYTHONIOENCODING = "utf-8";
process.env.PYTHONUTF8 = "1";
const ROOM_NAMES = ["HBH 1002", "hbh-1002", "HBH 1002", " HBH  A301 ", "Hamburg Hall 2003", "TBA", "", "--", "ﬁ 12", "straße 9", "HBH 1006/1007"];
const LIMITS = [[40, 38], [40, 63], [40, 0], [0, 38], [0, 0], [38, 38], [-1, 30], [30, -1], [2000, 1], [1, 2000]];

test("normalizeRoom and sectionLimit match the engine's twins", () => {
  const code = `import json, sys
from scheduler.rooms import normalize_room, section_limit
names, limits = json.load(sys.stdin)
print(json.dumps([[normalize_room(n) for n in names], [section_limit(m, s) for m, s in limits]]))`;
  const out = spawnSync(python, ["-c", code], { input: JSON.stringify([ROOM_NAMES, LIMITS]), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const [pyNames, pyLimits] = JSON.parse(out.stdout);
  assert.deepEqual(ROOM_NAMES.map(normalizeRoom), pyNames);
  assert.deepEqual(LIMITS.map(([m, s]) => sectionLimit(m, s)), pyLimits);
  assert.deepEqual(LIMITS.map(([m, s]) => sectionLimit(m, s)), [38, 40, 40, 38, 0, 38, 30, 30, 1, 1]);
});

const mw = [{ days: "MW", start: 570, end: 650 }];
const sec = (section, extra) => ({ course: "90-819", section, title: "Synthetic course", units: 12, mini: "F", meetings: mw, enrolled: 0, ...extra });
const ds = (sections) => ({ v: 1, sections, students: [], programs: [], exemptions: {} });
const cap = (room, seats) => ({ key: normalizeRoom(room), room, seats, updatedBy: "staff@cmu.edu", updatedAt: "2026-10-26T12:00:00Z" });

test("a round 9 dataset: the limit is the smaller of the typed max and the room, edits win over the files", () => {
  const d = ds([
    sec("A", { capacity: 38, maxEnrollment: 40, room: "HBH 1006", roomCapacity: 38 }),
    sec("B", { capacity: 38, room: "hbh-1006", roomCapacity: 38 }), // no max typed: the room is the limit
    sec("C", { capacity: 40, maxEnrollment: 40, room: "HBH 7777" }), // room unknown
  ]);
  assert.equal(withRoomCaps(d, []), d, "nothing to apply: the same object (and dataset id)");
  const to30 = withRoomCaps(d, [cap("HBH 1006", 30)]);
  assert.deepEqual(to30.sections.map((s) => [s.capacity, s.roomCapacity]), [[30, 30], [30, 30], [40, undefined]]);
  const to45 = withRoomCaps(d, [cap("HBH 1006", 45), cap("hbh 7777", 12)]);
  assert.deepEqual(to45.sections.map((s) => s.capacity), [40, 45, 12]);
  assert.equal(d.sections[0].capacity, 38, "the input is not changed");
});

test("an edit cleared after a convert goes back to the files' number at the next build", () => {
  // converted with HBH 1006 edited to 30: the limit was 30, the files' room_capacity stayed 38
  const d = ds([sec("A", { capacity: 30, maxEnrollment: 40, room: "HBH 1006", roomCapacity: 38 })]);
  assert.equal(withRoomCaps(d, [cap("HBH 1006", 30)]).sections[0].capacity, 30);
  assert.equal(withRoomCaps(d, []).sections[0].capacity, 38);
});

test("a round 9 dataset with no typed max anywhere (recordsMax): an edit can raise the limit, and a cleared one goes", () => {
  // a courses tab with no Max Enrollment column: no section carries maxEnrollment, the engine's marker says round 9
  const d = { ...ds([sec("A", { capacity: 30, room: "HBH 1006", roomCapacity: 30 })]), recordsMax: true };
  assert.equal(withRoomCaps(d, []), d);
  assert.equal(withRoomCaps(d, [cap("HBH 1006", 45)]).sections[0].capacity, 45, "the edited room wins over the sheet");
  // converted with an edit of 45 over the sheet's 30: the edit cleared since goes back to the sheet's number
  const converted = { ...ds([sec("A", { capacity: 45, room: "HBH 1006", roomCapacity: 30 })]), recordsMax: true };
  assert.equal(withRoomCaps(converted, []).sections[0].capacity, 30);
  assert.equal(withRoomCaps(converted, [cap("HBH 1006", 45)]).sections[0].capacity, 45);
});

test("a cleared edit of a room not on the sheet leaves no limit, not the convert's edited one", () => {
  // converted with POS 151 (no sheet row, no typed seats) edited to 25: capacity 25, no roomCapacity, no max
  const d = ds([
    sec("A", { capacity: 25, room: "POS 151" }),
    sec("B", { capacity: 38, maxEnrollment: 40, room: "HBH 1006", roomCapacity: 38 }),
  ]);
  assert.equal(withRoomCaps(d, [cap("POS 151", 25)]).sections[0].capacity, 25);
  assert.deepEqual(withRoomCaps(d, []).sections.map((s) => s.capacity), [0, 38], "0 = no max: nobody has 25 on file");
  assert.equal(withRoomCaps({ ...d, sections: [d.sections[0]], recordsMax: true }, []).sections[0].capacity, 0);
});

test("a dataset from before round 9 (no typed max anywhere): an edit only lowers the limit", () => {
  const d = ds([
    sec("A", { capacity: 40, room: "HBH 1006", roomCapacity: 38 }), // round 8: the max won
    sec("B", { capacity: 0, room: "HBH 1006" }),
  ]);
  assert.equal(withRoomCaps(d, []), d);
  assert.deepEqual(withRoomCaps(d, [cap("HBH 1006", 30)]).sections.map((s) => s.capacity), [30, 30]);
  assert.deepEqual(withRoomCaps(d, [cap("HBH 1006", 50)]).sections.map((s) => s.capacity), [40, 50]);
});

test("Rooms page rows: rooms the term uses with their limits, and edited rooms nobody uses", () => {
  const d = ds([
    sec("A", { capacity: 38, maxEnrollment: 40, room: "HBH 1006", roomCapacity: 38 }),
    sec("B", { capacity: 25, maxEnrollment: 25, room: "hbh-1006", roomCapacity: 38 }),
    sec("C", { capacity: 0, room: "" }),
  ]);
  const rows = roomRows(d, [cap("HBH 1006", 30), cap("HBH 2003", 12)]);
  assert.deepEqual(
    rows.map((r) => [r.room, r.sheetSeats, r.edited?.seats ?? null, r.sections.map((x) => `${x.key}:${x.limit}`)]),
    [
      ["HBH 1006", 38, 30, ["90-819 A:30", "90-819 B:25"]],
      ["HBH 2003", null, 12, []],
    ],
  );
  assert.deepEqual(roomRows(null, []), []);
});

test("what a Rooms row autosaves: a valid entry, a cleared one, never the valid prefix of an invalid one", () => {
  assert.equal(seatsToSave("45", null), 45);
  assert.equal(seatsToSave(" 45 ", 30), 45);
  assert.equal(seatsToSave("", 30), null, "cleared: back to the room sheet");
  // typing 2500 with nothing sent: 2, 25 and 250 would wait to be saved; 2500 takes the wait back to nothing
  assert.deepEqual(["2", "25", "250", "2500"].map((t) => seatsToSave(t, null)), [2, 25, 250, null]);
  // with 25 already sent (a pause), the invalid entry goes back to 25: the save sent is left alone
  assert.equal(seatsToSave("2500", 25), 25);
  for (const bad of ["0", "-3", "2.5", "abc", String(ROOM_SEATS_MAX + 1)]) assert.equal(seatsToSave(bad, 38), 38, bad);
});

test("seat counts and what a convert sends", () => {
  assert.ok(validSeats(1) && validSeats(ROOM_SEATS_MAX));
  for (const bad of [0, -3, 2.5, ROOM_SEATS_MAX + 1, "40", null, NaN]) assert.equal(validSeats(bad), false, String(bad));
  assert.match(ROOM_SEATS_ERROR, /whole number of seats from 1 to 2000, or clear it to use the room sheet/);
  assert.deepEqual(roomOverrides([cap("HBH 1006", 30)]), [{ room: "HBH 1006", seats: 30 }]);
});

test("the Rooms page: admins edit with autosave per row, everyone else reads; Upload sends the edits with a convert", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../app/(app)/rooms/page.tsx", import.meta.url), "utf8");
  assert.match(page, /const editable = hasRole\(role, "admin"\) && canEdit;/);
  assert.match(page, /\{!editable && <Notice tone="info">\{READ_ONLY_ROOMS\}<\/Notice>\}/);
  assert.match(page, /useAutosave<number \| null>\(\s*good,\s*async \(seats, opts\) => \{\s*sent\.current = seats;\s*onSaved\(\(await api\.setRoomCap\(termId, \{ room: row\.room, seats \}, opts\)\)\.roomCaps\);/);
  // round 9 review: an entry that turns invalid goes back to the value sent, so a valid prefix is never saved
  assert.match(page, /setGood\(seatsToSave\(next, sent\.current\)\);/);
  // round 9 review: the table is keyed by term and file, so another term starts empty and its editors start fresh
  assert.match(page, /<RoomCapacities key=\{`\$\{termId \?\? ""\}\/\$\{datasetId \?\? ""\}`\}/);
  assert.doesNotMatch(page, /export default function RoomsPage\(\) \{[\s\S]*?useState[\s\S]*?\nfunction RoomCapacities/, "no term data is held above the keyed table");
  assert.match(page, /<SaveStatus status=\{autosave\.status\} onRetry=\{autosave\.retry\}/);
  assert.match(page, /Use the sheet&apos;s number/);
  for (const header of ["Room", "Room sheet", "Your capacity", "Sections in this room", "Section limits"]) assert.ok(page.includes(`header: "${header}"`), header);
  assert.deepEqual([...page.matchAll(/^export (?!default)/gm)], [], "a page file exports its component only");
  const upload = readFileSync(new URL("../app/(app)/upload/page.tsx", import.meta.url), "utf8");
  // 2026-11-05: one GET rooms per convert gives the edits AND the rooms on file; the edits still go as roomOverrides,
  // and the rooms on file go as the room sheet when no Room capacity workbook is in the slot
  assert.match(upload, /const roomsRead = await api\.getRoomCaps\(term\.id\)\.then\(/);
  assert.match(upload, /const roomOverrides = roomsRead \? roomOverridesOf\(roomsRead\.roomCaps\) : \[\];/);
  assert.match(upload, /\.\.\.\(roomOverrides\.length \? \{ roomOverrides \} : \{\}\),/);
  assert.match(upload, /const roomSheet = !staged\.room_capacity && roomsRead\?\.roomSheet\?\.rooms\.length \? roomsRead\.roomSheet\.rooms : undefined;/);
  assert.match(upload, /\.\.\.\(roomSheet \? \{ roomSheet \} : \{\}\),/);
  // the mapping table names every sections field the engine reads (scheduler/ingest.py SECTION_ALIASES)
  const ingest = readFileSync(new URL("../../scheduler/ingest.py", import.meta.url), "utf8");
  const aliases = /SECTION_ALIASES = \{([\s\S]*?)\n\}/.exec(ingest)[1];
  const fields = [...aliases.matchAll(/^ {4}"([a-z_]+)":/gm)].map((m) => m[1]);
  const shown = /sections: \{([\s\S]*?)\n {2}\},/.exec(upload)[1];
  for (const f of fields) assert.match(shown, new RegExp(`\\b${f}: "`), `the Upload mapping table has no label for ${f}`);
});

// ---------- round 10 (K2): a saved capacity the files disagree with ----------
test("round 10 (K2): the drift lines and the admin's button name the files' number and the kept one", async () => {
  const { driftLine, driftButton, driftCleared } = await import("./rooms.ts");
  const sheet = { room: "HBH 1006", sheet: 60, saved: 45, typed: false };
  const typed = { room: "POS 151", sheet: 60, saved: 45, typed: true };
  assert.equal(driftLine(sheet), "HBH 1006: the room sheet says 60, your saved capacity is 45; kept 45.");
  assert.equal(driftButton(sheet), "Use the sheet's 60");
  assert.equal(driftCleared(sheet), "HBH 1006: the saved capacity is cleared; the next build uses the room sheet's 60 seats.");
  assert.equal(driftLine(typed), "POS 151: the courses tab says 60, your saved capacity is 45; kept 45.");
  assert.equal(driftButton(typed), "Use the courses tab's 60");
  // the engine's answer arrives snake_case; the client's camelKeys gives the notice its fields
  const { camelKeys } = await import("./wire-keys.ts");
  assert.deepEqual(camelKeys({ room_drift: [{ room: "HBH 1006", sheet: 60, saved: 45, typed: false }] }), { roomDrift: [sheet] });
});

test("round 10 (K2): Upload shows the drift after a convert; only an admin with edit rights clears a saved capacity from it", async () => {
  const { readFileSync } = await import("node:fs");
  const upload = readFileSync(new URL("../app/(app)/upload/page.tsx", import.meta.url), "utf8");
  assert.match(upload, /setRoomDrift\(res\.roomDrift \?\? \[\]\);/);
  assert.match(upload, /canChange=\{hasRole\(role, "admin"\) && canEdit\}/);
  // a new workbook or a new convert drops the last drift (it described other files)
  assert.equal((upload.match(/setRoomDrift\(\[\]\);/g) ?? []).length, 2);
  // the warning group says the same: hidden while the notice is up
  assert.match(upload, /bundleGroups\.filter\(\(g\) => !\(roomDrift\.length && g\.type === "room_drift"\)\)/);
  const notice = readFileSync(new URL("../app/(app)/upload/RoomDriftNotice.tsx", import.meta.url), "utf8");
  assert.match(notice, /await api\.setRoomCap\(termId, \{ room: d\.room, seats: null \}\);/);
  assert.match(notice, /\{canChange && !done && \(/, "editors and viewers read it only");
  assert.match(notice, /\{done \? driftCleared\(d\) : driftLine\(d\)\}/);
  const school = readFileSync(new URL("../../scheduler/school_bundle.py", import.meta.url), "utf8");
  assert.match(school, /"room_drift": \[dict\(d\) for d in self\.room_drift\],/, "the convert's answer carries it");
});

// ---------- round 10 (K4): a section's max set in the app, applied before the room's seats ----------
const { withSectionMax, sectionRows, recordsMaxOf, validSectionMax, SECTION_MAX_LIMIT } = await import("./rooms.ts");
const mx = (max) => ({ max, updatedBy: "staff@cmu.edu", updatedAt: "2026-10-27T12:00:00Z" });

test("round 10 (K4): withSectionMax: the same object with nothing to apply; a round 9 dataset takes the max as its maxEnrollment", () => {
  const d = ds([
    sec("A", { capacity: 38, maxEnrollment: 40, room: "HBH 1006", roomCapacity: 38 }),
    sec("B", { capacity: 40, maxEnrollment: 40, room: "HBH 7777" }), // room unknown
    sec("C", { capacity: 38, room: "HBH 1006", roomCapacity: 38 }), // no max typed
  ]);
  assert.equal(withSectionMax(d, undefined), d);
  assert.equal(withSectionMax(d, {}), d);
  assert.equal(withSectionMax(d, { "90-819 Z": mx(5) }), d, "a section the files don't have");
  assert.equal(withSectionMax(d, { "90-819 A": { max: 0 }, "90-819 B": { max: 2.5 } }), d, "nothing valid to apply");
  const out = withSectionMax(d, { "90-819 A": mx(20), "90-819 B": mx(25), "90-819 C": mx(50) });
  assert.deepEqual(out.sections.map((s) => [s.maxEnrollment, s.capacity]), [[20, 20], [25, 25], [50, 38]], "the room's 38 still caps C");
  assert.equal(d.sections[0].maxEnrollment, 40, "the input is not changed");
  // the max already as set: the same object
  assert.equal(withSectionMax(out, { "90-819 A": mx(20) }), out);
});

test("round 10 (K4): the limit is the smaller of the max set here and the room's seats, the edited room's too", () => {
  const d = ds([
    sec("A", { capacity: 38, maxEnrollment: 40, room: "HBH 1006", roomCapacity: 38 }),
    sec("B", { capacity: 38, maxEnrollment: 40, room: "hbh-1006", roomCapacity: 38 }),
  ]);
  const both = (maxes, caps) => withRoomCaps(withSectionMax(d, maxes), caps).sections.map((s) => s.capacity);
  assert.deepEqual(both({ "90-819 A": mx(20) }, []), [20, 38]);
  assert.deepEqual(both({ "90-819 A": mx(60) }, []), [38, 38], "above the room: the room's seats");
  assert.deepEqual(both({ "90-819 A": mx(60) }, [cap("HBH 1006", 50)]), [50, 40], "a bigger edited room: the max set here, else the typed one");
  assert.deepEqual(both({ "90-819 A": mx(20) }, [cap("HBH 1006", 12)]), [12, 12], "a smaller edited room wins");
});

test("round 10 (K4): a dataset from before round 9 (no typed max): the max set here and the room's seats, then an edit only lowers", () => {
  const d = ds([sec("A", { capacity: 40, room: "HBH 1006", roomCapacity: 38 }), sec("B", { capacity: 30, room: "POS 151" })]);
  assert.equal(recordsMaxOf(d), false);
  const out = withSectionMax(d, { "90-819 A": mx(20), "90-819 B": mx(45) });
  assert.deepEqual(out.sections.map((s) => [s.capacity, s.maxEnrollment]), [[20, undefined], [45, undefined]], "no maxEnrollment written: still an older dataset");
  assert.equal(recordsMaxOf(out), false);
  assert.deepEqual(withRoomCaps(out, [cap("POS 151", 25)]).sections.map((s) => s.capacity), [20, 25]);
});

test("round 10 (K4): the build's limit matches the engine's rule (scheduler/rooms.py section_limit of the max set here and the room)", () => {
  // [typed max, room sheet seats, edited room seats or null, max set here]
  const CASES = [[40, 38, null, 20], [40, 38, null, 60], [40, 38, 50, 60], [40, 38, 12, 20], [40, 0, null, 25], [0, 38, null, 30], [40, 38, 45, 1], [40, 38, null, 2000]];
  const ts = CASES.map(([max, sheet, edited, set]) => {
    const d = { ...ds([sec("A", { capacity: sectionLimit(max, sheet), ...(max ? { maxEnrollment: max } : {}), room: "HBH 1006", ...(sheet ? { roomCapacity: sheet } : {}) })]), recordsMax: true };
    return withRoomCaps(withSectionMax(d, { "90-819 A": mx(set) }), edited ? [cap("HBH 1006", edited)] : []).sections[0].capacity;
  });
  const code = `import json, sys
from scheduler.rooms import section_limit
print(json.dumps([section_limit(s, e if e is not None else r) for _m, r, e, s in json.load(sys.stdin)]))`;
  const out = spawnSync(python, ["-c", code], { input: JSON.stringify(CASES), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(ts, JSON.parse(out.stdout));
  assert.deepEqual(ts, [20, 38, 50, 12, 25, 30, 1, 38]);
});

test("round 10 (K4): Rooms › Sections rows: the max as uploaded, the max set here, the room's seats, the limit; a max for a section not in the files", () => {
  const d = ds([
    sec("B", { capacity: 38, maxEnrollment: 40, room: "HBH 1006", roomCapacity: 38 }),
    sec("A", { capacity: 25, maxEnrollment: 25, room: "HBH 1006", roomCapacity: 38 }),
    sec("A", { capacity: 25, maxEnrollment: 25, room: "HBH 1006", roomCapacity: 38 }), // the same key twice: one row
    sec("C", { capacity: 0 }),
  ]);
  const rows = sectionRows(d, [cap("HBH 1006", 30)], { "90-819 B": mx(20), "90-819 Z1": mx(9) });
  assert.deepEqual(
    rows.map((r) => [r.key, r.room, r.uploadedMax, r.edited?.max ?? null, r.roomSeats, r.limit, r.inUpload]),
    [
      ["90-819 A", "HBH 1006", 25, null, 30, 25, true],
      ["90-819 B", "HBH 1006", 40, 20, 30, 20, true],
      ["90-819 C", "", null, null, null, 0, true],
      ["90-819 Z1", "", null, 9, null, 0, false],
    ],
  );
  // the Rooms table's limits follow the maxes too
  assert.deepEqual(roomRows(d, [cap("HBH 1006", 30)], { "90-819 B": mx(20) })[0].sections.map((x) => `${x.key}:${x.limit}`), ["90-819 B:20", "90-819 A:25", "90-819 A:25"]);
  assert.deepEqual(sectionRows(null, [], { "90-819 Z1": mx(9) }).map((r) => r.inUpload), [false]);
  assert.ok(validSectionMax(1) && validSectionMax(SECTION_MAX_LIMIT) && !validSectionMax(0) && !validSectionMax(SECTION_MAX_LIMIT + 1));
});

test("round 10 (K4): the Rooms page edits a section's max with autosave, admins only, open terms only; the build applies it first", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../app/(app)/rooms/page.tsx", import.meta.url), "utf8");
  assert.match(page, /const sectionsEditable = editable && term\?\.status === "open";/);
  assert.match(page, /const answer = \(await api\.setSectionMax\(termId, \{ section: row\.key, max \}, opts\)\)\.sectionMax;/);
  assert.match(page, /\{!sectionsEditable && <Notice tone="info">\{READ_ONLY_SECTIONS\}<\/Notice>\}/);
  for (const header of ["Section", "Max as uploaded", "Your max", "Room seats", "Limit"]) assert.ok(page.includes(`header: "${header}"`), header);
  assert.match(page, /\{row\.inUpload \? "Use the uploaded max" : "Clear"\}/);
  const build = readFileSync(new URL("./build-choices.ts", import.meta.url), "utf8");
  // 2026-11-09: the sheet-only rooms follow the Rooms page as well (withRoomsOnFile), after the capacities
  // 2026-11-19 (review of #153, LOW 5): the term's seats for a room the files name without any (withSheetSeats), after
  // the max and before the capacities; the Rooms page gives its rows the same seats (rooms-sheet-seats.test.mjs)
  assert.match(build, /withRoomsOnFile\(withRoomCaps\(withSheetSeats\(withSectionMax\(dataset, sectionMax\), termSheet, roomCaps\), roomCaps\), roomSheet, roomCaps\)/);
  assert.match(page, /roomRows\(ds, caps, maxes, rooms, termSheet\)/);
  assert.match(page, /sectionRows\(ds, caps, maxes, rooms, termSheet\)/);
  assert.match(page, /setTermSheet\(r\.termSheet \?\? null\);/);
  assert.match(build, /withUnitTargets\(seated, unitTargets\)/); // PR 4b-1: in datasetForBuild, the term's targets passed in
});

test("round 10 review: an older section-max answer arriving last keeps the other row's newer max", async () => {
  const { withSavedSectionMax } = await import("./rooms.ts");
  const m = (max) => ({ max, updatedBy: "admin@example.edu", updatedAt: "2026-10-01T00:00:00Z" });
  const ansA = { "90-801 A1": m(20) }; // save A committed first
  const ansB = { "90-801 A1": m(20), "90-801 B1": m(25) }; // save B committed second; its answer arrives first
  let state = {};
  state = withSavedSectionMax(state, "90-801 B1", ansB);
  state = withSavedSectionMax(state, "90-801 A1", ansA);
  assert.deepEqual(Object.keys(state).sort(), ["90-801 A1", "90-801 B1"]);
  assert.equal(state["90-801 B1"].max, 25);
  // a cleared max drops only that row; an answer without the map clears it too
  assert.deepEqual(Object.keys(withSavedSectionMax(state, "90-801 A1", { "90-801 B1": m(25) })), ["90-801 B1"]);
  assert.deepEqual(Object.keys(withSavedSectionMax(state, "90-801 B1", undefined)), ["90-801 A1"]);
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../app/(app)/rooms/page.tsx", import.meta.url), "utf8");
  assert.match(page, /onSaved\(\(prev\) => withSavedSectionMax\(prev, row\.key, answer\)\);/);
  assert.match(page, /<MaxEditor termId=\{termId\} row=\{r\} onSaved=\{setMaxes\} \/>/);
});

test("round 10 (integration): a course or section with stray spaces in the files still matches its saved (trimmed) max", () => {
  const d = ds([sec(" A1 ", { course: "90-819 ", capacity: 38, maxEnrollment: 40, room: "HBH 1006", roomCapacity: 38 })]);
  const out = withSectionMax(d, { "90-819 A1": mx(20) });
  assert.deepEqual([out.sections[0].maxEnrollment, out.sections[0].capacity], [20, 20]);
  const rows = sectionRows(d, [], { "90-819 A1": mx(20) });
  assert.deepEqual(rows.map((r) => [r.key, r.inUpload, r.limit]), [["90-819 A1", true, 20]], "one row, not an extra 'not in this upload' one");
});

// ---------- round 11: a section moved to another room, applied first; the room sheet on the dataset ----------
const { withSectionRoom, filesSeatsByRoom, roomSheetRooms, sectionProblem, flaggedSectionRows, sectionsByCourse, roomOptions, roomDiffers, isPlaceholderRoom } = await import("./rooms.ts");
const rm = (room) => ({ room, updatedBy: "staff@cmu.edu", updatedAt: "2026-10-29T12:00:00Z" });
/** A round 9 convert's dataset with the room sheet on it (round 11): HBH 1006 (38) and HBH 2003 (60, nobody there). */
const sheetDs = () => ({
  ...ds([
    sec("A", { capacity: 38, maxEnrollment: 40, room: "HBH 1006", roomCapacity: 38 }),
    sec("B", { capacity: 30, maxEnrollment: 30, room: "POS 151", roomCapacity: 45 }), // typed Capacity, no sheet row
    sec("C", { capacity: 40, maxEnrollment: 40, room: "HBH 7777" }), // room unknown
  ]),
  recordsMax: true,
  rooms: [{ room: "HBH 1006", seats: 38 }, { room: "HBH 2003", seats: 60 }],
});

test("round 11: isPlaceholderRoom matches the engine's twin (metrics.py is_placeholder_room)", () => {
  const names = ["HBH 1006", "TBA", "tba", "CMU REMOTE", "ONLINE", "TBD", "", "   ", "TBATE 1", "Online Hall 2", "REMOTE-1"];
  const code = `import json, sys
from scheduler.metrics import is_placeholder_room
print(json.dumps([is_placeholder_room(n) for n in json.load(sys.stdin)]))`;
  const out = spawnSync(python, ["-c", code], { input: JSON.stringify(names), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(names.map(isPlaceholderRoom), JSON.parse(out.stdout));
  assert.deepEqual(names.map(isPlaceholderRoom), [false, true, true, true, true, true, true, true, false, true, true]);
});

test("round 11: withSectionRoom: the same object when nothing moves; a move takes the files' spelling and seats, else deletes roomCapacity", () => {
  const d = sheetDs();
  assert.equal(withSectionRoom(d, undefined), d);
  assert.equal(withSectionRoom(d, {}), d);
  assert.equal(withSectionRoom(d, { "90-819 A": rm("hbh-1006") }), d, "the uploaded room spelled otherwise: nothing changes");
  assert.equal(withSectionRoom(d, { "90-819 Z": rm("HBH 2003") }), d, "a section the files don't have");
  assert.equal(withSectionRoom(d, { "90-819 A": rm("--") }), d, "no letters or digits: not a room");
  assert.deepEqual([...filesSeatsByRoom(d)], [["HBH1006", 38], ["HBH2003", 60], ["POS151", 45]], "the sheet first, then a section's typed seats");
  const dup = [{ room: "HBH 1006", seats: 99 }, { room: "hbh-1006", seats: 38 }, { room: "HBH 7777", seats: 12 }];
  assert.deepEqual(roomSheetRooms(dup), [{ room: "HBH 1006", seats: 38 }, { room: "HBH 7777", seats: 12 }], "first row bigger: keep the smaller");
  assert.deepEqual([...filesSeatsByRoom({ v: 1, sections: [], students: [], programs: [], exemptions: {}, rooms: dup })], [["HBH1006", 38], ["HBH7777", 12]]);
  // A to the empty sheet room, B to A's room spelled as the sheet does, C to a room nobody knows
  const out = withSectionRoom(d, { "90-819 A": rm("HBH 2003"), "90-819 B": rm("hbh 1006"), "90-819 C": rm("WEH 5201") });
  assert.deepEqual(out.sections.map((s) => [s.room, s.roomCapacity]), [["HBH 2003", 60], ["HBH 1006", 38], ["WEH 5201", undefined]]);
  assert.ok(!("roomCapacity" in out.sections[2]), "deleted, never 0: the derived dataset differs from the files only where it must");
  assert.deepEqual(d.sections.map((s) => s.room), ["HBH 1006", "POS 151", "HBH 7777"], "the input is not changed");
  // a room only a section names: that section's spelling, its typed seats
  const toPos = withSectionRoom(d, { "90-819 A": rm("pos-151") }).sections[0];
  assert.deepEqual([toPos.room, toPos.roomCapacity], ["POS 151", 45]);
  // the sheet spells a room otherwise than the sections ("HBH1006" vs the engine's Building + Room Number): the moved
  // section takes the sections' spelling, so metrics.py shared_room_groups still counts it with the room's others
  const respelled = { ...d, rooms: [{ room: "HBH1006", seats: 38 }, { room: "HBH 2003", seats: 60 }] };
  assert.equal(withSectionRoom(respelled, { "90-819 B": rm("hbh 1006") }).sections[1].room, "HBH 1006");
  // a section uploaded with stray spaces in its room cell and a saved room equal to it: nothing changes
  const spacedRoom = ds([sec("A", { capacity: 38, maxEnrollment: 40, room: " HBH 1006 ", roomCapacity: 38 })]);
  assert.equal(withSectionRoom(spacedRoom, { "90-819 A": rm("HBH 1006") }), spacedRoom);
  // the limit follows at the build's next steps: the max alone where the seats are unknown, the room where smaller
  const built = withRoomCaps(withSectionMax(out, { "90-819 B": mx(50) }), []);
  assert.deepEqual(built.sections.map((s) => s.capacity), [40, 38, 40]);
  // a capacity saved for the unknown room gives it seats
  assert.equal(withRoomCaps(out, [cap("WEH 5201", 25)]).sections[2].capacity, 25);
  // a dataset from before round 9: the uploaded room's limit stays (withRoomCaps only lowers) until the files are uploaded again
  const old = ds([sec("A", { capacity: 38, room: "HBH 1006", roomCapacity: 38 }), sec("B", { capacity: 60, room: "HBH 2003", roomCapacity: 60 })]);
  const moved = withSectionRoom(old, { "90-819 A": rm("HBH 2003") });
  assert.deepEqual([moved.sections[0].room, moved.sections[0].roomCapacity, withRoomCaps(moved, []).sections[0].capacity], ["HBH 2003", 60, 38]);
});

test("round 11: Sections rows with a moved section: its new room, seats and limit; rows for saved rooms the upload lacks", () => {
  const d = sheetDs();
  const rooms = { "90-819 A": rm("HBH 2003"), "90-819 C": rm("WEH 5201"), "90-819 Z1": rm("HBH 1006") };
  const rows = sectionRows(d, [], { "90-819 B": mx(30) }, rooms);
  assert.deepEqual(
    rows.map((r) => [r.key, r.room, r.uploadedRoom, r.editedRoom?.room ?? null, r.roomSeats, r.limit, r.limitNote, r.inUpload]),
    [
      ["90-819 A", "HBH 2003", "HBH 1006", "HBH 2003", 60, 40, null, true],
      ["90-819 B", "POS 151", "POS 151", null, 45, 30, null, true],
      ["90-819 C", "WEH 5201", "HBH 7777", "WEH 5201", null, 40, "limit: the max alone", true],
      ["90-819 Z1", "HBH 1006", "", "HBH 1006", null, 0, null, false],
    ],
  );
  assert.deepEqual(rows.map(roomDiffers), [true, false, true, true]);
  // a dataset from before round 9: every move keeps the uploaded room's limit, so the note says so even where the
  // files know the new room's seats
  const old = ds([sec("A", { capacity: 38, room: "HBH 1006", roomCapacity: 38 }), sec("B", { capacity: 60, room: "HBH 2003", roomCapacity: 60 })]);
  const oldRow = sectionRows(old, [], {}, { "90-819 A": rm("HBH 2003") })[0];
  assert.deepEqual([oldRow.roomSeats, oldRow.limit, oldRow.limitNote], [60, 38, "limit: from the uploaded room until the files are uploaded again"]);
  // the same room spelled otherwise is not a move
  assert.equal(roomDiffers(sectionRows(d, [], {}, { "90-819 A": rm("hbh-1006") })[0]), false);
  // the Rooms table: the moved section under its new room, not the old; the sheet's empty room listed; sources
  const rr = roomRows(d, [cap("WEH 5201", 25), cap("ZZZ 1", 9)], {}, rooms);
  assert.deepEqual(
    rr.map((r) => [r.room, r.source, r.sheetSeats, r.edited?.seats ?? null, r.sections.map((x) => `${x.key}:${x.limit}`)]),
    [
      ["HBH 1006", "files", 38, null, []],
      ["HBH 2003", "files", 60, null, ["90-819 A:40"]],
      ["POS 151", "files", 45, null, ["90-819 B:30"]],
      ["WEH 5201", "added", null, 25, ["90-819 C:25"]], // only a move and a saved capacity name it: not from the files
      ["ZZZ 1", "added", null, 9, []],
    ],
  );
  assert.deepEqual(roomOptions(rr), ["HBH 1006", "HBH 2003", "POS 151", "WEH 5201", "ZZZ 1"]);
  // a placeholder room (TBA) is listed as typed but never offered as a move's target: that would be "No room" again
  const withTba = roomRows({ ...d, sections: [...d.sections, sec("T", { capacity: 40, maxEnrollment: 40, room: "TBA" })] }, [], {}, {});
  assert.ok(withTba.some((r) => r.room === "TBA"));
  assert.deepEqual(roomOptions(withTba), ["HBH 1006", "HBH 2003", "HBH 7777", "POS 151"]);
  // a section key with stray spaces still lands under its room with the trimmed key (sectionKeyOf everywhere)
  const spaced = ds([sec(" A1 ", { course: "90-819 ", capacity: 38, maxEnrollment: 40, room: "HBH 1006", roomCapacity: 38 })]);
  assert.deepEqual(roomRows(spaced, [], {}, { "90-819 A1": rm("HBH 2003") }).map((r) => [r.room, r.sections.map((x) => x.key)]), [["HBH 2003", ["90-819 A1"]]]);
});

test("round 11: why a row needs a look, and which rows the default view keeps", () => {
  const d = {
    ...ds([
      sec("A", { capacity: 38, maxEnrollment: 40, room: "HBH 1006", roomCapacity: 38 }), // room smaller than the max
      sec("B", { capacity: 25, maxEnrollment: 25, room: "HBH 1006", roomCapacity: 38 }), // fine
      sec("C", { capacity: 40, maxEnrollment: 40, room: "" }), // no room
      sec("D", { capacity: 40, maxEnrollment: 40, room: "TBA" }), // placeholder
      sec("E", { capacity: 40, maxEnrollment: 40, room: "HBH 7777" }), // unknown room
      sec("F", { capacity: 25, maxEnrollment: 25, room: "HBH 1006", roomCapacity: 38 }), // a saved max equal to the uploaded one
      sec("G", { capacity: 25, maxEnrollment: 25, room: "HBH 1006", roomCapacity: 38 }), // a saved max that differs
      sec("H", { capacity: 25, maxEnrollment: 25, room: "HBH 1006", roomCapacity: 38 }), // moved
    ]),
    recordsMax: true,
  };
  const rows = sectionRows(d, [], { "90-819 F": mx(25), "90-819 G": mx(20), "90-819 Z": mx(5) }, { "90-819 H": rm("HBH 2003") });
  assert.deepEqual(
    rows.map((r) => [r.key, sectionProblem(r)]),
    [
      ["90-819 A", "Room smaller than the max (38 < 40)"],
      ["90-819 B", null],
      ["90-819 C", "No room"],
      ["90-819 D", "No room (TBA)"],
      ["90-819 E", "Room not in the files (seats unknown)"],
      ["90-819 F", null],
      ["90-819 G", null],
      ["90-819 H", "Room not in the files (seats unknown)"],
      ["90-819 Z", null],
    ],
  );
  assert.deepEqual(flaggedSectionRows(rows).map((r) => r.key), ["90-819 A", "90-819 C", "90-819 D", "90-819 E", "90-819 G", "90-819 H", "90-819 Z"]);
  // 2026-11-20: with the classes the programs use, a room problem alone lists only a program class; a saved max (G,
  // Z), a moved room (H) and a row the upload lacks (Z) are always listed. null is every class, as before.
  assert.deepEqual(flaggedSectionRows(rows, new Set(["95-703"])).map((r) => r.key), ["90-819 G", "90-819 H", "90-819 Z"]);
  assert.deepEqual(flaggedSectionRows(rows, new Set(["90-819"])).map((r) => r.key), flaggedSectionRows(rows).map((r) => r.key));
  assert.deepEqual(flaggedSectionRows(rows, null), flaggedSectionRows(rows));
  // a saved capacity for the unknown room ends that problem; a max set here counts as the max
  assert.equal(sectionProblem(sectionRows(d, [cap("HBH 7777", 50)], {}, {})[4]), null);
  assert.equal(sectionProblem(sectionRows(d, [], { "90-819 B": mx(60) }, {})[1]), "Room smaller than the max (38 < 60)");
  // grouped by course, in the rows' order
  const two = [...rows, ...sectionRows(ds([sec("A", { course: "95-703", capacity: 0 })]), [], {})];
  assert.deepEqual(sectionsByCourse(two).map(([c, list]) => [c, list.length]), [["90-819", 9], ["95-703", 1]]);
});

test("round 11: the Rooms page moves a section from a select, saved once per pick and merged per row; Add a room and Remove", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../app/(app)/rooms/page.tsx", import.meta.url), "utf8");
  assert.match(page, /<select aria-label=\{`Room of \$\{row\.key\}`\}/, "a select of known rooms, never free text");
  assert.doesNotMatch(page, /<datalist/);
  assert.match(page, /const answer = \(await api\.setSectionRoom\(termId, \{ section: row\.key, room \}, opts\)\)\.sectionRoom;/);
  assert.equal((page.match(/onSaved\(\(prev\) => withSavedSectionMax\(prev, row\.key, answer\)\);/g) ?? []).length, 2, "a max and a room each merge their own row only");
  assert.match(page, /\{row\.inUpload \? "Use the uploaded room" : "Clear"\}/);
  assert.match(page, /\{saved !== null && saved !== row\.uploadedMax && \(/, "Use the uploaded max only where the saved max differs");
  assert.match(page, /setRooms\(r\.sectionRoom \?\? \{\}\);/);
  assert.match(page, /<select aria-label="Show"/);
  assert.match(page, /<details key=\{course\} className=\{s\.course\} open=\{needs > 0\}>/);
  assert.match(page, /api\.setRoomCap\(termId, \{ room: r\.room, seats: null \}\)/, "Remove clears the saved capacity");
  // 2026-11-05 (the owner's upload lifecycle rule): a room on file for the workspace that nothing in this term uses is
  // removable (it leaves the rooms on file, api.removeRoom); a room only this term's files name still is not
  assert.match(page, /if \(onFile\.has\(r\.key\)\) onRemoved\(await api\.removeRoom\(termId, r\.room\)\);/, "a room on file leaves the store");
  assert.match(page, /r\.source === "files" && !onFile\.has\(r\.key\) \? \(/, "a room only this term's files name is never removable");
  assert.match(page, /From this term&apos;s files/);
  for (const header of ["Actions", "Why"]) assert.ok(page.includes(`header: "${header}"`), header);
  const build = readFileSync(new URL("./build-choices.ts", import.meta.url), "utf8");
  assert.match(build, /const dataset = withSectionRoom\(uploaded, sectionRoom\);/, "the section rooms first");
});

// ---------- issue #114: the seat rule matches the engine's twin (scheduler/occupancy.py) ----------
test("issue #114: seatSide / hasSeat / seatsLeftOf match the engine's twin (occupancy.seat_check) on every edge case", async () => {
  const { sectionGroupLoads, seatSide, hasSeat, seatsLeftOf } = await import("./over-max.ts");
  const mw5 = [{ days: "MW", start: 1020, end: 1100 }];
  const tr = [{ days: "TR", start: 1020, end: 1100 }];
  const s = (course, section, extra) => ({ course, section, title: "", units: 12, mini: "F", meetings: mw5, capacity: 0, enrolled: 0, ...extra });
  const sections = [
    s("10-001", "A", { capacity: 10, enrolled: 4 }), // alone, under
    s("10-002", "A", { capacity: 10, enrolled: 10 }), // alone, at
    s("10-003", "A", { capacity: 10, enrolled: 12 }), // alone, over
    s("10-004", "A", { capacity: 0, enrolled: 50 }), // alone, no max
    s("20-001", "A", { capacity: 3, enrolled: 2, room: "HBH 1206" }), // pair under the shared max (36 / 38)
    s("20-002", "A", { capacity: 35, enrolled: 34, room: "hbh 1206 " }),
    s("21-001", "A", { capacity: 3, enrolled: 2, room: "HBH 1207" }), // pair at the shared max (38 / 38)
    s("21-002", "A", { capacity: 35, enrolled: 36, room: "HBH 1207" }),
    s("22-001", "A", { capacity: 3, enrolled: 2, room: "HBH 1208" }), // pair over (53 / 38), the issue's case
    s("22-002", "A", { capacity: 35, enrolled: 51, room: "HBH 1208" }),
    s("23-001", "A", { capacity: 2, enrolled: 2, room: "HBH 1209" }), // own max binds inside a roomy pool (2 / 2, 16 / 32)
    s("23-002", "A", { capacity: 30, enrolled: 14, room: "HBH 1209" }),
    s("24-001", "A", { capacity: 3, enrolled: 3, room: "HBH 1210" }), // one side without a max: no pool, own max only
    s("24-002", "A", { capacity: 0, enrolled: 90, room: "HBH 1210" }),
    s("25-001", "A", { capacity: 2, enrolled: 1, room: "HBH 1211" }), // suspect shared max (4): own max only
    s("25-002", "A", { capacity: 2, enrolled: 9, room: "HBH 1211" }),
    s("26-001", "A", { capacity: 10, enrolled: 9, room: "HBH A301" }), // a three-way room: 29 / 30
    s("26-002", "A", { capacity: 10, enrolled: 10, room: "HBH A301" }),
    s("26-003", "A", { capacity: 10, enrolled: 10, room: "HBH A301" }),
    s("27-001", "A", { capacity: 3, enrolled: 2, room: "TBA" }), // a placeholder pair never pools
    s("27-002", "A", { capacity: 35, enrolled: 51, room: "TBA" }),
    s("28-001", "A", { capacity: 3, enrolled: 2, room: "HBH 1212" }), // same room, another time: not shared
    s("28-002", "A", { capacity: 35, enrolled: 51, room: "HBH 1212", meetings: tr }),
    s("29-001", "A", { capacity: 3, enrolled: 2, room: "HBH 1213", mini: "F" }), // mini F against a missing mini
    { course: "29-002", section: "A", title: "", units: 12, meetings: mw5, capacity: 35, enrolled: 51, room: "HBH 1213" },
    s("30-001", "A", { capacity: 3, enrolled: 2, room: "HBH 1214", mini: "1" }), // mini 1 against mini 2: not shared
    s("30-002", "A", { capacity: 35, enrolled: 51, room: "HBH 1214", mini: "2" }),
    // round 2 (#114, audit section 7): the room's seats are the pooled limit when known, not the sum of the maxes
    s("40-001", "A", { capacity: 10, enrolled: 6, room: "HBH 1002", roomCapacity: 10 }), // the audit's 6 + 6 in 10 seats
    s("40-002", "A", { capacity: 10, enrolled: 6, room: "hbh-1002", roomCapacity: 10 }), // another spelling, one room
    s("41-001", "A", { capacity: 10, enrolled: 5, room: "HBH 1003", roomCapacity: 10 }), // overlapping, not identical
    s("41-002", "A", { capacity: 10, enrolled: 5, room: "HBH 1003", roomCapacity: 10, meetings: [{ days: "MW", start: 1050, end: 1130 }] }),
    s("42-001", "A", { capacity: 10, enrolled: 6, room: "HBH 1004", roomCapacity: 10 }), // same room, another slot
    s("42-002", "A", { capacity: 10, enrolled: 6, room: "HBH 1004", roomCapacity: 10, meetings: tr }),
    s("43-001", "A", { capacity: 10, enrolled: 6, room: "HBH 1005", roomCapacity: 10, mini: "F" }), // full semester vs mini 1
    s("43-002", "A", { capacity: 10, enrolled: 6, room: "HBH 1005", roomCapacity: 10, mini: "1" }),
    // a chain: 44-001 and 44-003 never meet together (one ends at 18:00, the other starts then), so 44-002's busiest
    // moment holds 8, not all 12
    s("44-001", "A", { capacity: 10, enrolled: 4, room: "HBH 1006", roomCapacity: 10, meetings: [{ days: "MW", start: 1020, end: 1080 }] }),
    s("44-002", "A", { capacity: 10, enrolled: 4, room: "HBH 1006", roomCapacity: 10, meetings: [{ days: "MW", start: 1050, end: 1110 }] }),
    s("44-003", "A", { capacity: 10, enrolled: 4, room: "HBH 1006", roomCapacity: 10, meetings: [{ days: "MW", start: 1080, end: 1140 }] }),
    s("45-001", "A", { capacity: 10, enrolled: 4, room: "HBH 1007", roomCapacity: 12 }), // seats disagree: the smaller, 8
    s("45-002", "A", { capacity: 10, enrolled: 4, room: "HBH 1007", roomCapacity: 8 }),
    s("46-001", "A", { capacity: 2, enrolled: 1, room: "HBH 1008", roomCapacity: 3 }), // maxes add up to 4, but the room's 3
    s("46-002", "A", { capacity: 2, enrolled: 2, room: "HBH 1008", roomCapacity: 3 }), // seats are known: no "check the data"
    s("47-001", "A", { capacity: 10, enrolled: 6, room: "HBH 1009", roomCapacity: 10 }), // a partner with no max still fills it
    s("47-002", "A", { capacity: 0, enrolled: 6, room: "HBH 1009" }),
    s("48-001", "A", { capacity: 10, enrolled: 6, room: "TBA", roomCapacity: 10 }), // a placeholder never pools, seats or not
    s("48-002", "A", { capacity: 10, enrolled: 6, room: "TBA", roomCapacity: 10 }),
  ];
  const rows = [["s1", "20-002", "20-002 A", false], ["s2", "10-001", "10-001 A", false]];
  const ts = Object.fromEntries(
    [...sectionGroupLoads(sections, rows).values()].map((g) => [g.key, { load: seatSide(g).load, limit: seatSide(g).capacity, seats_left: seatsLeftOf(g), has_seat: hasSeat(g), shared_with: seatSide(g).sharedWith }]),
  );
  const code = `import json, sys
from scheduler.models import Dataset, Meeting, Section
from scheduler.occupancy import seat_check
sections, rows = json.load(sys.stdin)
ds = Dataset(sections={}, students={}, programs={}, exemptions={})
for s in sections:
    sec = Section(s["course"], s["section"], "", 12, s.get("mini", "F"), [Meeting(**m) for m in s["meetings"]], s["capacity"], s["enrolled"], s.get("room", ""), s.get("roomCapacity", 0))
    ds.sections[sec.key] = sec
load = {k: s.enrolled for k, s in ds.sections.items()}
for r in rows:
    load[r[2]] += 1
print(json.dumps(seat_check(ds, load)))`;
  const out = spawnSync(python, ["-c", code], { input: JSON.stringify([sections, rows]), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(ts, JSON.parse(out.stdout));
  // and the numbers themselves, so a twin that drifts the same way on both sides is caught too
  const pick = (k) => [ts[k].has_seat, ts[k].seats_left, ts[k].load, ts[k].limit, ts[k].shared_with];
  assert.deepEqual(pick("10-001 A"), [true, 5, 5, 10, []]);
  assert.deepEqual(pick("10-002 A"), [false, 0, 10, 10, []]);
  assert.deepEqual(pick("10-003 A"), [false, -2, 12, 10, []]);
  assert.deepEqual(pick("10-004 A"), [true, null, 50, 0, []]);
  assert.deepEqual(pick("20-001 A"), [true, 1, 2, 3, []]); // 37 / 38 pooled: a tie reads as the own max
  assert.deepEqual(pick("20-002 A"), [false, 0, 35, 35, []]); // own max at 35 after the placed student
  assert.deepEqual(pick("21-001 A"), [false, 0, 38, 38, ["21-002 A"]]);
  assert.deepEqual(pick("22-001 A"), [false, -15, 53, 38, ["22-002 A"]]);
  assert.deepEqual(pick("23-001 A"), [false, 0, 2, 2, []]);
  assert.deepEqual(pick("23-002 A"), [true, 16, 14, 30, []]);
  assert.deepEqual(pick("24-001 A"), [false, 0, 3, 3, []]);
  assert.deepEqual(pick("24-002 A"), [true, null, 90, 0, []]);
  assert.deepEqual(pick("25-001 A"), [true, 1, 1, 2, []]);
  assert.deepEqual(pick("26-001 A"), [true, 1, 9, 10, []]); // 29 / 30 pooled: the same 1 left, a tie
  assert.deepEqual(pick("26-002 A"), [false, 0, 10, 10, []]);
  assert.deepEqual(pick("27-001 A"), [true, 1, 2, 3, []]);
  assert.deepEqual(pick("28-001 A"), [true, 1, 2, 3, []]);
  assert.deepEqual(pick("29-001 A"), [false, -15, 53, 38, ["29-002 A"]]);
  assert.deepEqual(pick("30-001 A"), [true, 1, 2, 3, []]);
  // round 2: the room's seats bind (the sum of the maxes would have said 12 / 20, room to spare)
  assert.deepEqual(pick("40-001 A"), [false, -2, 12, 10, ["40-002 A"]]);
  assert.deepEqual(pick("40-002 A"), [false, -2, 12, 10, ["40-001 A"]]);
  assert.deepEqual(pick("41-001 A"), [false, 0, 10, 10, ["41-002 A"]], "overlapping times share the room");
  assert.deepEqual(pick("42-001 A"), [true, 4, 6, 10, []], "another slot: its own max only");
  assert.deepEqual(pick("43-002 A"), [false, -2, 12, 10, ["43-001 A"]], "a full-semester section meets in mini 1 too");
  assert.deepEqual(pick("44-002 A"), [true, 2, 8, 10, ["44-001 A"]], "the busiest moment (8), never all three (12)");
  assert.deepEqual(pick("44-001 A"), [true, 2, 8, 10, ["44-002 A"]]);
  assert.deepEqual(pick("44-003 A"), [true, 2, 8, 10, ["44-002 A"]]);
  assert.deepEqual(pick("45-001 A"), [false, 0, 8, 8, ["45-002 A"]], "the smaller of 12 and 8 seats");
  assert.deepEqual(pick("46-001 A"), [false, 0, 3, 3, ["46-002 A"]], "a 3-seat room gates (sum-of-maxes 4 would read as check the data)");
  assert.deepEqual(pick("47-001 A"), [false, -2, 12, 10, ["47-002 A"]], "a partner with no max can't overfill a room with known seats");
  assert.deepEqual(pick("48-001 A"), [true, 4, 6, 10, []], "TBA never pools");

  // the REPORTS read the same side (issue #114): overMaxSections against section_report, [over_by, load, limit] per
  // section over, on the same data; a suspect shared max keeps its pooled "check the data" numbers on both sides
  const { overMaxSections } = await import("./over-max.ts");
  const tsOver = Object.fromEntries(
    overMaxSections(sections, rows).map((s) => {
      const b = s.checkData ? { load: s.groupLoad, capacity: s.sharedMax } : seatSide(s);
      return [s.key, [s.overBy, b.load, b.capacity]];
    }),
  );
  const report = `import json, sys
from scheduler.models import Dataset, Meeting, Schedule, Section
from scheduler.metrics import section_report
sections, rows = json.load(sys.stdin)
ds = Dataset(sections={}, students={}, programs={}, exemptions={})
for s in sections:
    sec = Section(s["course"], s["section"], "", 12, s.get("mini", "F"), [Meeting(**m) for m in s["meetings"]], s["capacity"], s["enrolled"], s.get("room", ""), s.get("roomCapacity", 0))
    ds.sections[sec.key] = sec
rep = section_report(ds, Schedule({(r[0], r[1]): r[2] for r in rows}))
print(json.dumps({f"{r.course} {r.section}": [int(r.over_by), int(r.seat_load), int(r.seat_max)] for r in rep.itertuples() if r.over_capacity}))`;
  const rep = spawnSync(python, ["-c", report], { input: JSON.stringify([sections, rows]), encoding: "utf8" });
  assert.equal(rep.status, 0, rep.stderr);
  assert.deepEqual(tsOver, JSON.parse(rep.stdout));
  // the numbers themselves: a section alone, the pair the pool binds, the pair a member's own max binds
  assert.deepEqual(tsOver["10-003 A"], [2, 12, 10]);
  assert.deepEqual(tsOver["22-001 A"], [15, 53, 38], "the pool binds: pooled numbers");
  assert.deepEqual(tsOver["22-002 A"], [16, 51, 35], "its room-mate is 16 over its own max, the tighter side");
  assert.deepEqual(tsOver["21-002 A"], [1, 36, 35], "over its own max while the pool is only at its limit (38 / 38)");
  assert.deepEqual(tsOver["25-002 A"], [6, 10, 4], "a suspect pool keeps the check-the-data reading");
  assert.equal(tsOver["21-001 A"], undefined, "at the pooled limit, under its own: not over");
  assert.deepEqual([tsOver["40-001 A"], tsOver["43-001 A"], tsOver["47-002 A"]], [[2, 12, 10], [2, 12, 10], [2, 12, 10]], "the room over, on every member");
  assert.equal(tsOver["44-002 A"], undefined, "a chain of overlaps is not one big pool");
  assert.equal(tsOver["42-001 A"], undefined);
});

// ---------- Ask: a Room capacity workbook updates the saved numbers (2026-10-30) ----------
test("roomSheetPlan: what the sheet changes, what to save, and the section limits the next build works out", async () => {
  const { roomSheetPlan, ROOM_CAPS_MEANING } = await import("./rooms.ts");
  const d = {
    ...ds([
      sec("A", { room: "HBH 1006", roomCapacity: 38, maxEnrollment: 40, capacity: 38, enrolled: 30 }),
      sec("B", { room: "HBH 2003", roomCapacity: 45, maxEnrollment: 40, capacity: 40, enrolled: 0 }),
      sec("C", { room: "HBH 3001", roomCapacity: 20, maxEnrollment: 20, capacity: 20, enrolled: 0 }),
      sec("D", { room: "TBA", maxEnrollment: 10, capacity: 10 }),
    ]),
    recordsMax: true,
    rooms: [{ room: "HBH 1006", seats: 38 }, { room: "HBH 2003", seats: 45 }, { room: "HBH 3001", seats: 20 }, { room: "WEH 5201", seats: 60 }],
  };
  // HBH 2003 has a saved 30 (limit 30); the sheet now says 45 again, the files' number: the saved one is cleared
  const caps = [cap("HBH 2003", 30)];
  const plan = roomSheetPlan(d, caps, [
    { room: "hbh-1006", seats: 25 }, // lowered below A's 30 enrolled
    { room: "HBH 2003", seats: 45 },
    { room: "HBH 3001", seats: 20 }, // unchanged
    { room: "HBH 1006", seats: 99 }, // a room twice: the smaller row (25)
    { room: "GHC 4401", seats: 50 }, // a room nobody knows
    { room: "POS 152", seats: 5000 }, // can't be saved
  ]);
  assert.deepEqual(
    plan.rows.map((r) => [r.room, r.before, r.after, r.action, r.red, r.isNew, r.sections.map((s) => [s.key, s.limitBefore, s.limitAfter, s.enrolled])]),
    [
      ["GHC 4401", null, 50, 50, false, true, []],
      ["HBH 1006", 38, 25, 25, true, false, [["90-819 A", 38, 25, 30]]],
      ["HBH 2003", 30, 45, null, false, false, [["90-819 B", 30, 40, 0]]],
    ],
  );
  assert.equal(plan.unchanged, 1);
  assert.deepEqual(plan.cannotSave, [{ room: "POS 152", seats: 5000 }]);
  assert.deepEqual(plan.notInFile, [{ room: "WEH 5201", seats: 60 }], "left as is; a placeholder room (TBA) is not listed");
  // the bigger row first: still the smaller one (PR #154 review)
  const biggerFirst = roomSheetPlan(d, caps, [{ room: "HBH 1006", seats: 99 }, { room: "hbh-1006", seats: 25 }]);
  assert.deepEqual(biggerFirst.rows.map((r) => [r.room, r.after]), [["HBH 1006", 25]]);
  // the run's counts replace the dataset's enrolled
  const run = roomSheetPlan(d, caps, [{ room: "HBH 1006", seats: 25 }], { enrolled: new Map([["90-819 A", 10]]) });
  assert.equal(run.rows[0].red, false);
  // a sheet that agrees with a saved number changes nothing; no dataset still plans
  assert.equal(roomSheetPlan(d, caps, [{ room: "HBH 2003", seats: 30 }]).rows.length, 0);
  assert.deepEqual(roomSheetPlan(null, [], [{ room: "HBH 1", seats: 9 }]).rows.map((r) => [r.action, r.isNew]), [[9, true]]);
  assert.match(ROOM_CAPS_MEANING, /wins over the files for every term .* next build/);
});

// ---------- round 2 review (2026-10-31, #114): each meeting row keeps its own room ----------
// The engine read a section's rows into one room (the first row's), so 90-711 A / 94-879 B2 / 95-703 E pooled in
// HBH 1002 on TR 14:00 (they are in 1204, 1206 and 1002 then), and 94-431 A2 + 94-834 A2 in HBH 1500 on F 9:00 were
// missed. The engine reads the rows (ingest.load_sections), its dataset JSON goes to the browser, and both twins agree.
const MULTI_ROOM_CSV = `course,section,mini,days,start,end,max_enrollment,enrolled,room,room_capacity
90-711,A,F,F,15:30,16:50,40,10,HBH 1002,20
90-711,A,F,TR,14:00,15:20,40,10,HBH 1204,60
94-879,B2,2,F,14:00,15:20,40,10,HBH 1002,20
94-879,B2,2,TR,14:00,15:20,40,10,HBH 1206,60
95-703,E,F,TR,14:00,15:20,40,10,HBH 1002,20
94-431,A2,2,MW,9:00,10:20,40,6,HBH 2000,80
94-431,A2,2,F,9:00,10:20,40,6,HBH 1500,10
94-834,A2,2,F,9:00,10:20,40,6,hbh-1500,10
`;
test("round 2 review: a section's meetings pool in their own rooms, the same in the engine and the browser", async () => {
  const { camelKeys } = await import("./wire-keys.ts");
  const { sectionGroupLoads, sharedRoomGroups, seatSide, hasSeat, seatsLeftOf, seatText } = await import("./over-max.ts");
  const { pushedOverCapacity } = await import("./capacity.ts");
  const code = `import io, json, sys
from scheduler.ingest import load_sections
from scheduler.models import Dataset
from scheduler.occupancy import Occupancy, seat_check
from scheduler.webapi import dataset_to_json
ds = Dataset(load_sections(io.StringIO(sys.stdin.read())), {}, {}, {})
load = {k: s.enrolled for k, s in ds.sections.items()}
occ = Occupancy(ds)
notes = {k: occ.room_note(load, k) for k in ds.sections}
print(json.dumps([dataset_to_json(ds)["sections"], seat_check(ds, load), notes]))`;
  const out = spawnSync(python, ["-c", code], { input: MULTI_ROOM_CSV, encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const [wire, py, notes] = JSON.parse(out.stdout);
  const sections = camelKeys(wire);
  assert.deepEqual(sections.find((s) => s.course === "94-431").meetings, [
    { days: "MW", start: 540, end: 620 },
    { days: "F", start: 540, end: 620, room: "HBH 1500", roomCapacity: 10 },
  ]);
  const groups = sectionGroupLoads(sections, []);
  const ts = Object.fromEntries([...groups.values()].map((g) => [g.key, { load: seatSide(g).load, limit: seatSide(g).capacity, seats_left: seatsLeftOf(g), has_seat: hasSeat(g), shared_with: seatSide(g).sharedWith }]));
  assert.deepEqual(ts, py);
  assert.deepEqual(Object.fromEntries(sharedRoomGroups(sections)), { "94-431 A2": ["94-834 A2"], "94-834 A2": ["94-431 A2"] });
  assert.deepEqual(["90-711 A", "94-879 B2", "95-703 E"].map((k) => [ts[k].load, ts[k].limit, ts[k].shared_with]), [[10, 20, []], [10, 20, []], [10, 20, []]]);
  // the room named is the moment's room (HBH 1500, 10 seats), not the section's first row's (HBH 2000, 80)
  assert.equal(seatText(groups.get("94-431 A2")), "12 / 10, shared with 94-834 A2 in HBH 1500 (10 seats)");
  assert.equal(notes["94-431 A2"], " in HBH 1500 (10 seats)");
  assert.equal(notes["90-711 A"], "");
  // a save that adds a student there names that room; a move into 90-711 A names nothing
  assert.deepEqual(pushedOverCapacity([], [["x00000001", "94-834", "94-834 A2", false]], sections), [
    { key: "94-834 A2", load: 13, capacity: 10, sharedWith: ["94-431 A2"], room: "hbh-1500", roomSeats: 10 },
  ]);
  assert.deepEqual(pushedOverCapacity([], [["x00000001", "90-711", "90-711 A", false]], sections), []);
  // an edited room capacity reaches a meeting in its own room too (the build's withRoomCaps)
  const edited = withRoomCaps({ v: 1, recordsMax: true, sections, students: [], programs: [], exemptions: {} }, [{ key: "HBH1500", room: "HBH 1500", seats: 14 }]);
  assert.equal(edited.sections.find((s) => s.course === "94-431").meetings[1].roomCapacity, 14);
  assert.equal(seatText(sectionGroupLoads(edited.sections, []).get("94-431 A2")), "12 / 14, shared with 94-834 A2 in HBH 1500 (14 seats)");
  assert.equal(withRoomCaps(edited, [{ key: "HBH1500", room: "HBH 1500", seats: 14 }]), edited, "nothing to apply: the same object");
});

// ---------- round 2 re-review (2026-10-31, #114): no room is no pool; rooms only meeting rows name are listed ----------
// A later row with a blank Room cell inherited the first row's room (94-834 A2 read over capacity, 12 / 10, in HBH
// 1002); a dataset stored before meetings kept their rooms pooled every later meeting there; a room only later rows
// name gated seats but was missing from the Rooms page; and one time in two rooms was listed twice.
const BLANK_ROOM_CSV = `course,section,mini,days,start,end,max_enrollment,enrolled,room,room_capacity
94-431,A2,2,MW,9:00,10:20,40,6,HBH 1002,10
94-431,A2,2,F,9:00,10:20,40,6,,
94-834,A2,2,F,9:00,10:20,40,6,HBH 1002,10
`;
test("round 2 re-review: a later row with a blank room never pools, the same in the engine and the browser", async () => {
  const { camelKeys } = await import("./wire-keys.ts");
  const { sectionGroupLoads, sharedRoomGroups, seatText } = await import("./over-max.ts");
  const { pushedOverCapacity } = await import("./capacity.ts");
  const code = `import io, json, sys
from scheduler.ingest import load_sections
from scheduler.models import Dataset, Schedule
from scheduler.occupancy import shared_room_groups
from scheduler.overrides import validate_schedule
from scheduler.webapi import dataset_to_json
ds = Dataset(load_sections(io.StringIO(sys.stdin.read())), {}, {}, {})
print(json.dumps([dataset_to_json(ds)["sections"], shared_room_groups(ds), validate_schedule(ds, Schedule())]))`;
  const out = spawnSync(python, ["-c", code], { input: BLANK_ROOM_CSV, encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const [wire, groups, problems] = JSON.parse(out.stdout);
  assert.deepEqual([groups, problems], [{}, []]);
  const sections = camelKeys(wire);
  assert.deepEqual(sections.find((s) => s.course === "94-431").meetings, [{ days: "MW", start: 540, end: 620 }, { days: "F", start: 540, end: 620, room: "TBA" }]);
  assert.deepEqual(Object.fromEntries(sharedRoomGroups(sections)), {});
  assert.equal(seatText(sectionGroupLoads(sections, []).get("94-834 A2")), "6 / 10"); // its own limit (the room of its own row), not 12 / 10
  assert.deepEqual(pushedOverCapacity([], [["x00000001", "94-834", "94-834 A2", false]], sections), []);
});

test("round 2 re-review: a dataset stored before meetings kept their rooms reads its later meetings as TBA", async () => {
  const { withLegacyMeetingRooms, NO_ROOM } = await import("./rooms.ts");
  const { sharedRoomGroups } = await import("./over-max.ts");
  const { camelKeys } = await import("./wire-keys.ts");
  const tr = { days: "TR", start: 840, end: 920 };
  const f = (t) => ({ days: "F", start: t, end: t + 80 });
  const sec = (course, section, meetings) => ({ course, section, title: course, units: 6, mini: "F", meetings, capacity: 40, enrolled: 10, room: "HBH 1002", roomCapacity: 20 });
  const legacy = { v: 1, recordsMax: true, sections: [sec("90-711", "A", [f(930), tr]), sec("94-879", "B2", [f(840), tr]), sec("95-703", "E", [tr])], students: [], programs: [], exemptions: {} };
  assert.deepEqual(Object.keys(Object.fromEntries(sharedRoomGroups(legacy.sections))), ["90-711 A", "94-879 B2", "95-703 E"], "the false pool before");
  const read = withLegacyMeetingRooms(legacy);
  assert.deepEqual(read.sections[0].meetings, [f(930), { ...tr, room: NO_ROOM }]);
  assert.equal(read.sections[2], legacy.sections[2], "one meeting: unchanged");
  assert.deepEqual(Object.fromEntries(sharedRoomGroups(read.sections)), {});
  assert.equal(withLegacyMeetingRooms(read), read, "read twice: the same object");
  const marked = { ...legacy, meetingRooms: true };
  assert.equal(withLegacyMeetingRooms(marked), marked);
  // the engine's twin (webapi.dataset_from_json) reads it the same way
  const code = `import json, sys
from scheduler.webapi import dataset_from_json, dataset_to_json
print(json.dumps(dataset_to_json(dataset_from_json(json.load(sys.stdin)))["sections"]))`;
  const snake = { v: 1, records_max: true, students: [], programs: [], exemptions: {}, sections: legacy.sections.map(({ roomCapacity, ...s }) => ({ ...s, room_capacity: roomCapacity })) };
  const out = spawnSync(python, ["-c", code], { input: JSON.stringify(snake), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(camelKeys(JSON.parse(out.stdout)).map((s) => s.meetings), read.sections.map((s) => s.meetings));
});

test("round 2 re-review: a room only meeting rows name is on the Rooms page with its seats; one time in two rooms shows once", async () => {
  const { filesSeatsByRoom, withSectionRoom } = await import("./rooms.ts");
  const { sectionGroupLoads, seatText, hasSeat } = await import("./over-max.ts");
  const { meets } = await import("./timetable.ts");
  const fri = { days: "F", start: 540, end: 620 };
  const sec = (course, room, roomCapacity, meetings) => ({ course, section: "A2", title: course, units: 6, mini: "2", capacity: 40, maxEnrollment: 40, enrolled: 8, room, roomCapacity, meetings });
  const ds = {
    v: 1, recordsMax: true, students: [], programs: [], exemptions: {},
    sections: [
      sec("94-431", "HBH 2000", 80, [{ days: "MW", start: 540, end: 620 }, { ...fri, room: "HBH 1500", roomCapacity: 10 }]),
      sec("94-900", "HBH 2100", 60, [{ days: "TR", start: 840, end: 920 }, { ...fri, room: "hbh 1500", roomCapacity: 10 }]),
      sec("95-100", "HBH 2200", 50, [{ days: "MW", start: 840, end: 920 }]),
    ],
  };
  const g = sectionGroupLoads(ds.sections, []).get("94-431 A2");
  assert.deepEqual([seatText(g), hasSeat(g)], ["16 / 10, shared with 94-900 A2 in HBH 1500 (10 seats)", false]);
  assert.deepEqual(roomRows(ds, []).map((r) => [r.room, r.source, r.sheetSeats, r.sections.map((x) => x.key)]), [
    ["HBH 1500", "files", 10, ["94-431 A2", "94-900 A2"]],
    ["HBH 2000", "files", 80, ["94-431 A2"]],
    ["HBH 2100", "files", 60, ["94-900 A2"]],
    ["HBH 2200", "files", 50, ["95-100 A2"]],
  ]);
  assert.deepEqual([...filesSeatsByRoom(ds)], [["HBH2000", 80], ["HBH2100", 60], ["HBH2200", 50], ["HBH1500", 10]]);
  // a section moved into that room takes its seats and its spelling
  const moved = withSectionRoom(ds, { "95-100 A2": { room: "hbh-1500" } }).sections[2];
  assert.deepEqual([moved.room, moved.roomCapacity], ["HBH 1500", 10]);
  // a TBA meeting (no room typed) is no room on the page
  const tba = { ...ds, sections: [sec("94-431", "HBH 2000", 80, [{ days: "MW", start: 540, end: 620 }, { ...fri, room: "TBA" }])] };
  assert.deepEqual(roomRows(tba, []).map((r) => r.room), ["HBH 2000"]);
  // two rows at one time in two rooms: two meetings for the count, one time on screen
  assert.deepEqual(meets({ meetings: [{ days: "TR", start: 540, end: 620 }, { days: "TR", start: 540, end: 620, room: "HBH 3000", roomCapacity: 30 }] }), ["TR 9:00 AM–10:20 AM"]);
});

// ---------- Builder's decision 4 (2026-11-05): the over-max figure matches the engine's twin (occupancy.over_max_check) ----------
test("the over-max figure (sections past their own max, rooms past their seats once each) matches occupancy.over_max_check", async () => {
  const { overMaxEvents, overMaxCount, sectionGroupLoads } = await import("./over-max.ts");
  const mw = [{ days: "MW", start: 540, end: 620 }];
  const twice = [...mw, { days: "TR", start: 780, end: 860 }];
  const s = (course, section, extra) => ({ course, section, title: "", units: 12, mini: "F", meetings: mw, capacity: 0, enrolled: 0, ...extra });
  const sections = [
    s("10-003", "A", { capacity: 10, enrolled: 12 }), // alone, past its own max
    s("22-001", "A", { capacity: 3, enrolled: 2, room: "HBH 1208" }), // seats unknown: the pool (53 / 38) binds both, but only 22-002 A is past its own max
    s("22-002", "A", { capacity: 35, enrolled: 51, room: "HBH 1208" }),
    s("40-001", "A", { capacity: 10, enrolled: 6, room: "HBH 1002", roomCapacity: 10 }), // 7 + 6 in 10 seats: one room event
    s("40-002", "A", { capacity: 10, enrolled: 6, room: "hbh-1002", roomCapacity: 10 }),
    s("50-001", "A", { capacity: 30, enrolled: 33, room: "HBH 1202", roomCapacity: 40 }), // 41 / 40 with 50-001 A past its own max: its event and the room's (2026-11-09)
    s("50-002", "A", { capacity: 10, enrolled: 8, room: "HBH 1202", roomCapacity: 40 }),
    s("51-001", "A", { capacity: 33, enrolled: 33, room: "HBH 1203", roomCapacity: 40 }), // the same room with the max raised: a room event
    s("51-002", "A", { capacity: 10, enrolled: 8, room: "HBH 1203", roomCapacity: 40 }),
    s("60-001", "A", { capacity: 40, enrolled: 10, room: "HBH 3001", roomCapacity: 5 }), // alone in a room smaller than its max: a room event
    s("25-001", "A", { capacity: 2, enrolled: 1, room: "HBH 1211" }), // a suspect shared max never counts; 25-002 A is past its own max
    s("25-002", "A", { capacity: 2, enrolled: 9, room: "HBH 1211" }),
    s("70-001", "A", { capacity: 10, enrolled: 6, room: "HBH 1300", roomCapacity: 10, meetings: twice }), // together twice a week: one event
    s("70-002", "A", { capacity: 10, enrolled: 6, room: "HBH 1300", roomCapacity: 10, meetings: twice }),
  ];
  const rows = [["s1", "40-001", "40-001 A", false]];
  const events = overMaxEvents(sections, rows);
  const ts = {
    count: events.length,
    sections: events.filter((e) => e.kind === "section").map((e) => ({ key: e.key, load: e.load, capacity: e.capacity, over_by: e.overBy })),
    rooms: events.filter((e) => e.kind === "room").map((e) => ({ key: e.key, room: e.room, members: e.members, load: e.load, seats: e.capacity, over_by: e.overBy })),
    by_section: Object.fromEntries([...sectionGroupLoads(sections, rows).values()].map((g) => [g.key, { own_over_by: g.ownOverBy, room_events: g.roomEvents.map((e) => e.key) }])),
  };
  const code = `import json, sys
from scheduler.models import Dataset, Meeting, Section
from scheduler.occupancy import over_max_check
sections, rows = json.load(sys.stdin)
ds = Dataset(sections={}, students={}, programs={}, exemptions={})
for s in sections:
    sec = Section(s["course"], s["section"], "", 12, s.get("mini", "F"), [Meeting(**m) for m in s["meetings"]], s["capacity"], s["enrolled"], s.get("room", ""), s.get("roomCapacity", 0))
    ds.sections[sec.key] = sec
load = {k: s.enrolled for k, s in ds.sections.items()}
for r in rows:
    load[r[2]] += 1
print(json.dumps(over_max_check(ds, load)))`;
  const out = spawnSync(python, ["-c", code], { input: JSON.stringify([sections, rows]), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const py = JSON.parse(out.stdout);
  // the same events, whatever order each side lists them in
  const byKey = (list) => [...list].sort((a, b) => a.key.localeCompare(b.key));
  assert.deepEqual({ ...ts, sections: byKey(ts.sections), rooms: byKey(ts.rooms) }, { ...py, sections: byKey(py.sections), rooms: byKey(py.rooms) });
  assert.equal(overMaxCount(sections, rows), ts.count);
  // and the numbers themselves, so a twin that drifts the same way on both sides is caught too
  assert.deepEqual(byKey(ts.sections).map((e) => [e.key, e.load, e.capacity, e.over_by]), [["10-003 A", 12, 10, 2], ["22-002 A", 51, 35, 16], ["25-002 A", 9, 2, 7], ["50-001 A", 33, 30, 3]]);
  assert.deepEqual(byKey(ts.rooms).map((e) => [e.key, e.load, e.seats, e.over_by]), [
    ["HBH 1002 · 40-001 A + 40-002 A", 13, 10, 3],
    ["HBH 1202 · 50-001 A + 50-002 A", 41, 40, 1],
    ["HBH 1203 · 51-001 A + 51-002 A", 41, 40, 1],
    ["HBH 1300 · 70-001 A + 70-002 A", 12, 10, 2],
    ["HBH 3001 · 60-001 A", 10, 5, 5],
  ]);
  assert.equal(ts.count, 9);
  assert.deepEqual(ts.by_section["40-002 A"], { own_over_by: 0, room_events: ["HBH 1002 · 40-001 A + 40-002 A"] });
  assert.deepEqual(ts.by_section["50-002 A"], { own_over_by: 0, room_events: ["HBH 1202 · 50-001 A + 50-002 A"] }, "the room is past its seats whoever is past their max");
});

// PR #131 review (Codex): a dataset that records the typed max (records_max / maxEnrollment): the figure reads the
// Maximum Enrollment, not `capacity` (the limit, the smaller of the max and the room's seats), on both sides alike
test("the over-max figure reads the typed max, not the room-sized limit, the same in the engine and the browser", async () => {
  const { overMaxEvents, overMaxCount, sectionGroupLoads } = await import("./over-max.ts");
  const mw = [{ days: "MW", start: 540, end: 620 }];
  const s = (course, section, extra) => ({ course, section, title: "", units: 12, mini: "F", meetings: mw, capacity: 0, enrolled: 0, ...extra });
  const sections = [
    s("80-001", "A", { capacity: 40, maxEnrollment: 60, enrolled: 41, room: "HBH 1500", roomCapacity: 40 }), // 41 + 1 in 40 seats, maxes of 60: the room's event alone
    s("80-002", "A", { capacity: 40, maxEnrollment: 60, enrolled: 1, room: "hbh-1500", roomCapacity: 40 }),
    s("81-001", "A", { capacity: 38, maxEnrollment: 40, enrolled: 39, room: "HBH 1006", roomCapacity: 38 }), // alone in a room smaller than its max: the room's event
    s("82-001", "A", { capacity: 40, maxEnrollment: 60, enrolled: 61, room: "HBH 1501", roomCapacity: 40 }), // past the typed max AND the room: both events
    s("82-002", "A", { capacity: 40, maxEnrollment: 60, enrolled: 0, room: "HBH 1501", roomCapacity: 40 }),
    s("83-001", "A", { capacity: 30, maxEnrollment: 30, enrolled: 33, room: "HBH 1202", roomCapacity: 40 }), // 41 / 40 with it past its own max: its event and the room's
    s("83-002", "A", { capacity: 10, maxEnrollment: 10, enrolled: 8, room: "HBH 1202", roomCapacity: 40 }),
    s("84-001", "A", { capacity: 38, enrolled: 39, room: "HBH 1007", roomCapacity: 38 }), // no typed max: no max to be over; its room is the event
    s("85-001", "A", { capacity: 0, enrolled: 50 }), // no typed max, no room: nothing
    s("86-001", "A", { capacity: 10, maxEnrollment: 10, enrolled: 12 }), // past its max, no room: its event
  ];
  const rows = [["s1", "80-002", "80-002 A", false]];
  const events = overMaxEvents(sections, rows, true);
  const ts = {
    count: events.length,
    sections: events.filter((e) => e.kind === "section").map((e) => ({ key: e.key, load: e.load, capacity: e.capacity, over_by: e.overBy })),
    rooms: events.filter((e) => e.kind === "room").map((e) => ({ key: e.key, room: e.room, members: e.members, load: e.load, seats: e.capacity, over_by: e.overBy })),
    by_section: Object.fromEntries([...sectionGroupLoads(sections, rows, true).values()].map((g) => [g.key, { own_over_by: g.ownOverBy, room_events: g.roomEvents.map((e) => e.key) }])),
  };
  const code = `import json, sys
from scheduler.models import Dataset, Meeting, Section
from scheduler.occupancy import over_max_check
sections, rows = json.load(sys.stdin)
ds = Dataset(sections={}, students={}, programs={}, exemptions={}, records_max=True)
for s in sections:
    sec = Section(s["course"], s["section"], "", 12, s.get("mini", "F"), [Meeting(**m) for m in s["meetings"]], s["capacity"], s["enrolled"], s.get("room", ""), s.get("roomCapacity", 0), s.get("maxEnrollment", 0))
    ds.sections[sec.key] = sec
load = {k: s.enrolled for k, s in ds.sections.items()}
for r in rows:
    load[r[2]] += 1
print(json.dumps(over_max_check(ds, load)))`;
  const out = spawnSync(python, ["-c", code], { input: JSON.stringify([sections, rows]), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const py = JSON.parse(out.stdout);
  const byKey = (list) => [...list].sort((a, b) => a.key.localeCompare(b.key));
  assert.deepEqual({ ...ts, sections: byKey(ts.sections), rooms: byKey(ts.rooms) }, { ...py, sections: byKey(py.sections), rooms: byKey(py.rooms) });
  assert.equal(overMaxCount(sections, rows, true), ts.count);
  // the numbers themselves: a section event at the typed max's numbers, a room event at the room's
  assert.deepEqual(byKey(ts.sections).map((e) => [e.key, e.load, e.capacity, e.over_by]), [["82-001 A", 61, 60, 1], ["83-001 A", 33, 30, 3], ["86-001 A", 12, 10, 2]]);
  assert.deepEqual(byKey(ts.rooms).map((e) => [e.key, e.load, e.seats, e.over_by]), [
    ["HBH 1006 · 81-001 A", 39, 38, 1],
    ["HBH 1007 · 84-001 A", 39, 38, 1],
    ["HBH 1202 · 83-001 A + 83-002 A", 41, 40, 1],
    ["HBH 1500 · 80-001 A + 80-002 A", 43, 40, 3],
    ["HBH 1501 · 82-001 A + 82-002 A", 61, 40, 21],
  ]);
  assert.equal(ts.count, 8);
  assert.deepEqual(ts.by_section["80-001 A"], { own_over_by: 0, room_events: ["HBH 1500 · 80-001 A + 80-002 A"] }, "within its max of 60: no section event");
  assert.deepEqual(ts.by_section["84-001 A"], { own_over_by: 0, room_events: ["HBH 1007 · 84-001 A"] }, "no typed max: never over its max");
  // the gates still read the limit: 80-001 A's gate overage is the room's (43 / 40), whatever its max of 60 says
  assert.equal(sectionGroupLoads(sections, rows, true).get("80-001 A").overBy, 3);
});

// 2026-11-19 (review of #153, LOW 3): a dataset stored before 2026-11-10 can list one room on two rows of its room
// sheet. Saves hold the room to the smaller number (filesSeatsByRoom, termSeatsSheet), so the Rooms page and the
// build's room list read the smaller one too, not the first row's.
test("a stored dataset that lists one room twice: the Rooms page and the build read the smaller seats, as a save does", async () => {
  const { withRoomsOnFile, termSeatsSheet, filesSeatsByRoom, withSavedSeatsLowered, roomSheetRooms } = await import("./rooms.ts");
  const twice = [{ room: "HBH 1002", seats: 60 }, { room: "hbh-1002", seats: 40 }, { room: "HBH 1004", seats: 25 }, { room: "HBH 1002", seats: 55 }];
  const d = { ...ds([sec("A", { capacity: 40, maxEnrollment: 40, room: "HBH 1002", roomCapacity: 60 })]), recordsMax: true, rooms: twice };
  // what a save reads: the smaller row
  assert.equal(filesSeatsByRoom(d).get("HBH1002"), 40);
  const sheet = termSeatsSheet(d, null, "t1");
  assert.deepEqual(sheet.rooms, [{ room: "HBH 1002", seats: 40 }, { room: "HBH 1004", seats: 25 }]);
  assert.equal(withSavedSeatsLowered(d, [], sheet).sections[0].roomCapacity, 40);
  // the Rooms page: one row per room, at the smaller number (it showed 60)
  assert.deepEqual(roomRows(d, []).map((r) => [r.room, r.sheetSeats]), [["HBH 1002", 40], ["HBH 1004", 25]]);
  // the build's room list: the same (it offered 60), spelled as the first row, with or without the rooms on file
  const smaller = [{ room: "HBH 1002", seats: 40 }, { room: "HBH 1004", seats: 25 }];
  assert.deepEqual(withRoomsOnFile(d, null, []).rooms, smaller);
  assert.deepEqual(withRoomsOnFile(d, { rooms: roomSheetRooms(twice) }, []).rooms, smaller);
  // the smaller row first reads the same: a later, bigger row never raises it
  const lowFirst = { ...d, rooms: [twice[1], twice[0], twice[2]] };
  assert.deepEqual(withRoomsOnFile(lowFirst, null, []).rooms, [{ room: "hbh-1002", seats: 40 }, { room: "HBH 1004", seats: 25 }]);
  assert.deepEqual(Object.fromEntries(roomRows(lowFirst, []).map((r) => [r.key, r.sheetSeats])), { HBH1002: 40, HBH1004: 25 });
  // a row that is no seat count is skipped, as before
  assert.deepEqual(withRoomsOnFile({ ...d, rooms: [twice[0], { room: "HBH 1002", seats: 0 }, { room: "HBH 1002", seats: 40.5 }] }, null, []).rooms, [{ room: "HBH 1002", seats: 60 }]);
  // a saved capacity still replaces the sheet's number, whatever the rows say
  assert.deepEqual(withRoomsOnFile(d, null, [cap("HBH 1002", 50)]).rooms, [{ room: "HBH 1002", seats: 50 }, { room: "HBH 1004", seats: 25 }]);
  assert.deepEqual(roomRows(d, [cap("HBH 1002", 50)]).map((r) => [r.sheetSeats, r.edited?.seats ?? null]), [[40, 50], [25, null]]);
  // only the dataset's own rows are compared: the rooms on file never replace a row the dataset has (the same object)
  const once = { ...d, rooms: [twice[0], twice[2]] };
  assert.equal(withRoomsOnFile(once, { rooms: [{ room: "HBH 1002", seats: 40 }, { room: "HBH 1004", seats: 25 }] }, []), once);
});
