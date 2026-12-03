// node --test src/lib/over-max-figure.test.mjs — round 9 (QA D1, D2): the "Sections over the max" figure Results and
// the Dashboard share. Builder's decision 4 (2026-11-05): one count per physical event, a section past its own max once
// and a room past its seats once (however many sections meet there), never once per co-enrolled section. A suspect
// shared max ("check the data") is listed once per shared room and never counted as over. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { overMaxFigure, overMaxFigureLine, overMaxWarnings, overMaxSections, overMaxEvents, overMaxCount, overMaxCountWords } = await import("./over-max.ts");

const tu = [{ days: "TR", start: 600, end: 680 }];
const mw = [{ days: "MW", start: 570, end: 650 }];
// a cross-listed pair whose maxes add up to 4 (bad cross-list data), a pair with a sane shared max of 33 (room seats
// unknown), one alone, and a pair in a 60-seat room whose seats are known
const sections = [
  { course: "94-431", section: "B2", capacity: 2, enrolled: 0, room: "HBH 1202", mini: "2", meetings: tu },
  { course: "94-834", section: "B2", capacity: 2, enrolled: 0, room: "HBH 1202", mini: "2", meetings: tu },
  { course: "95-443", section: "A", capacity: 31, enrolled: 0, room: "HBH 2008", mini: "F", meetings: mw },
  { course: "95-843", section: "A", capacity: 2, enrolled: 0, room: "HBH 2008", mini: "F", meetings: mw },
  { course: "90-801", section: "A1", capacity: 3, enrolled: 0, room: "HBH 1004", mini: "1", meetings: mw },
  { course: "96-001", section: "A", capacity: 40, enrolled: 0, room: "HBH 1000", roomCapacity: 60, mini: "F", meetings: tu },
  { course: "96-002", section: "A", capacity: 40, enrolled: 0, room: "hbh-1000", roomCapacity: 60, mini: "F", meetings: tu },
];
const rows = (key, n) => Array.from({ length: n }, (_, i) => [`zzfig${key.replace(/\W/g, "")}${i}`, key.split(" ")[0], key, false]);
const hall = [...rows("96-001 A", 35), ...rows("96-002 A", 30)]; // 65 in 60 seats, both within their own max of 40

test("over: a section past its own max once, a room past its seats once; check the data: once per suspect room, never over", () => {
  const f = overMaxFigure(sections, [...rows("94-431 B2", 2), ...rows("95-443 A", 34), ...rows("90-801 A1", 3), ...hall]);
  assert.deepEqual(f.over.map((e) => [e.kind, e.key, e.load, e.capacity, e.overBy]), [
    ["section", "95-443 A", 34, 31, 3],
    ["room", "HBH 1000 · 96-001 A + 96-002 A", 65, 60, 5],
  ]);
  // a section past its own max inside a suspect pool is an event (its own max is real) and still "check the data"
  const sus = overMaxFigure(sections, rows("94-431 B2", 3));
  assert.deepEqual([sus.over.map((e) => [e.key, e.overBy]), sus.checkData.map((s) => s.key)], [[["94-431 B2", 1]], ["94-431 B2"]]);
  // 95-843 A (0 / 2) has no seat (its pool, 34 / 33, binds: overMaxSections still lists it, as the gates and the
  // capacity table read it) but is no event of its own: the room is over only through 95-443 A's own overage
  assert.deepEqual(overMaxSections(sections, [...rows("95-443 A", 34), ...hall]).map((s) => s.key), ["95-443 A", "95-843 A", "96-001 A", "96-002 A"]);
  assert.ok(!f.over.some((e) => e.key === "95-843 A"));
  assert.deepEqual(f.checkData.map((s) => s.key), ["94-431 B2"], "the pair's first key only");
  assert.ok(!f.over.some((e) => e.key === "90-801 A1"), "3 / 3 is at the max, not over (+0 is never listed)");
  // the room event is on every member of the moment, once; the count is the events
  const [a, b] = f.over.filter((e) => e.kind === "room").flatMap((e) => e.members);
  assert.deepEqual([a, b], ["96-001 A", "96-002 A"]);
  assert.equal(overMaxCount(sections, [...rows("94-431 B2", 2), ...rows("95-443 A", 34), ...rows("90-801 A1", 3), ...hall]), 2);
  assert.deepEqual(overMaxEvents(sections, hall).map((e) => e.key), ["HBH 1000 · 96-001 A + 96-002 A"]);
  // the room's overage is counted once however many sections meet there, and a section past its own max adds its own
  const both = overMaxFigure(sections, [...hall, ...rows("95-443 A", 32), ...rows("95-843 A", 3)]);
  assert.deepEqual(both.over.map((e) => [e.kind, e.key, e.overBy]), [["section", "95-443 A", 1], ["section", "95-843 A", 1], ["room", "HBH 1000 · 96-001 A + 96-002 A", 5]]);
  // a room over only because a class in it is over its own max is that class's event alone (clamped to the maxes, the
  // room would hold): 41 taken in 60 seats with 96-001 A at 41 / 40 is one section event
  const alone = overMaxFigure(sections, rows("96-001 A", 41));
  assert.deepEqual(alone.over.map((e) => [e.kind, e.key, e.overBy]), [["section", "96-001 A", 1]]);
});

test("PR #131 review: a section whose second meeting is in a smaller shared room counts that room once", () => {
  // 90-401 A: MW in its own 50-seat room (limit 30), TR in HBH 2010 (20 seats) shared with 90-801 A; 25 students
  const trSmall = [{ days: "TR", start: 840, end: 920, room: "HBH 2010", roomCapacity: 20 }];
  const two = [
    { course: "90-401", section: "A", capacity: 30, enrolled: 0, room: "HBH 1000", roomCapacity: 50, mini: "F", meetings: [...mw, ...trSmall] },
    { course: "90-801", section: "A", capacity: 20, enrolled: 0, room: "HBH 2010", roomCapacity: 20, mini: "F", meetings: trSmall },
  ];
  const events = overMaxEvents(two, rows("90-401 A", 25));
  assert.deepEqual(events.map((e) => [e.kind, e.key, e.load, e.capacity]), [["room", "HBH 2010 · 90-401 A + 90-801 A", 25, 20]]);
  assert.equal(overMaxCount(two, rows("90-401 A", 25)), 1);
  // alone in the small room, the one-section pool is the room's only event and still counts
  assert.deepEqual(overMaxEvents([two[0]], rows("90-401 A", 25)).map((e) => e.key), ["HBH 2010 · 90-401 A"]);
});

test("the line: the headline by what the events are, each event by eventText, then each suspect room by overMaxText", () => {
  const f = overMaxFigure(sections, [...rows("94-431 B2", 2), ...rows("95-443 A", 34), ...hall]);
  assert.equal(
    overMaxFigureLine(f, 1),
    // 2026-11-09: a room past its seats is listed first (in prod it sat behind 51 sections and was never on screen)
    "2 over the max (1 section past the max, 1 room past its seats): HBH 1000 · 96-001 A + 96-002 A (65 / 60 seats, +5 over) and 1 more Check the data: 94-431 B2 (Shared max of 4 looks wrong — check the data: 2 / 4, shared with 94-834 B2).",
  );
  assert.match(overMaxFigureLine(f), /: HBH 1000 · 96-001 A \+ 96-002 A \(65 \/ 60 seats, \+5 over\), 95-443 A \(34 \/ 31, \+3 over\) Check the data: /);
  assert.doesNotMatch(overMaxFigureLine(f), /\+-|\+0\b/, "no negative or zero overage");
  assert.equal(overMaxFigureLine(overMaxFigure(sections.slice(2), [])), "No section is over its max and no room is over its seats.");
  assert.equal(overMaxFigureLine(overMaxFigure(sections.slice(2), hall)), "1 room past its seats: HBH 1000 · 96-001 A + 96-002 A (65 / 60 seats, +5 over)");
  assert.equal(overMaxFigureLine(overMaxFigure(sections.slice(2), rows("90-801 A1", 5))), "1 section over the max: 90-801 A1 (5 / 3, +2 over)");
  assert.equal(overMaxCountWords(3), "3 over the max or a room's seats", "the stored figure alone: its breakdown is not known, and it holds rooms");
  // a suspect shared max is flagged even with nobody placed there: the data is what looks wrong
  assert.match(overMaxFigureLine(overMaxFigure(sections, [])), /^No section is over its max and no room is over its seats\. Check the data: 94-431 B2 \(Shared max of 4 looks wrong/);
});

test("Results, the Dashboard, the stored summary and the export confirmation read the one figure", async () => {
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const results = read("../app/(app)/results/page.tsx");
  const dashboard = read("../app/(app)/page.tsx");
  for (const [name, src] of [["results", results], ["dashboard", dashboard]]) {
    // PR #131 review (Codex): with the dataset's marker, so the figure reads the typed max, never the room-sized limit
    assert.match(src, /overMaxFigure\((?:dataset|ds)\.sections, (?:version|head)\.assignments, (?:dataset|ds)\.recordsMax\)/, name);
    // 2026-11-09: the Dashboard writes its two figures apart (roomSeatsLine, sectionMaxWords); Results keeps the one line
    assert.match(src, name === "results" ? /overMaxFigureLine\(/ : /roomSeatsLine\(roomsOpenEvents, 2\)/, name);
    assert.doesNotMatch(src, /\(\+\$\{/, `${name}: no hand-made "(+N)"`);
    assert.doesNotMatch(src, /totalLoad - \(r\.capacity/, `${name}: never one section's max`);
    assert.doesNotMatch(src, /overMaxSections\(/, `${name}: the figure is the events, never the rows a gate refuses`);
  }
  assert.match(results, /value=\{overFigure\.over\.length\}/, "Results counts what it lists");
  assert.match(dashboard, /id: "check-data"/, "the Dashboard's checklist says when a shared max looks wrong");
  assert.match(dashboard, /overMaxCountWords\(/, "the checklist's words say when an event is a room");
  assert.match(read("./store.ts"), /overCapacitySections: loads \? overMaxCountOf\(loads\) : overMaxCount\(ds\.sections, a, ds\.recordsMax\)/, "the stored summary is the figure");
  assert.match(read("./store.ts"), /sectionGroupLoads\(capDataset\.sections, assignments, capDataset\.recordsMax\)/, "the loads the version write's summary counts carry the marker");
  assert.match(read("./store.ts"), /overCapacitySections: overMaxCount\(ds\.sections, assignments, ds\.recordsMax\)/, "History's run compare recounts both runs");
  assert.match(read("../app/(app)/exports/page.tsx"), /overMaxCount\(dataset\.sections, version\.assignments, dataset\.recordsMax\)/, "the Mark-final confirmation");
  assert.match(read("./problems.ts"), /overMaxFigure\(dataset\.sections, assignments, dataset\.recordsMax\)/, "Problems' groups read the typed max too");
  assert.match(read("./problems.ts"), /for \(const e of f\.over\)/, "one problem group per event");
  assert.match(read("./ask-terms.ts"), /sectionGroupLoads\(ds\.sections, assignments, ds\.recordsMax\)/, "Ask's event count reads the typed max");
});

// Review round 9: Results wrote one warning per section of an over shared room, each saying to move the same N
// students, which read as N moves per section when N in all is enough. Builder's decision 4: one line per event.
test("Results warnings: one line per event, a section's with its course's free seats, a room's with the room's courses' and a larger room", () => {
  const f = overMaxFigure(sections, [...rows("95-443 A", 34), ...rows("90-801 A1", 5), ...hall]);
  const report = [
    { key: "95-443 B", course: "95-443", section: "B", capacity: 30, totalLoad: 20 },
    { key: "95-843 B", course: "95-843", section: "B", capacity: 10, totalLoad: 10 },
    { key: "90-801 A2", course: "90-801", section: "A2", capacity: 10, totalLoad: 6 },
    { key: "96-001 B", course: "96-001", section: "B", capacity: 40, totalLoad: 30 },
  ];
  assert.deepEqual(overMaxWarnings(f.over, report), [
    "90-801 A1 is over its max (5 / 3, +2 over). Ask to raise the max in the Student Services Suite, or move 2 students to A2 (4 free).",
    "95-443 A is over its max (34 / 31, +3 over). Ask to raise the max in the Student Services Suite, or move 3 students to B (10 free).",
    "HBH 1000 · 96-001 A + 96-002 A is over the room's seats (65 / 60 seats, +5 over). Move 5 students to 96-001 B (10 free), or ask for a larger room.",
  ]);
  // each side of a pair 1 over its own max (room seats unknown): two section lines, no room line
  const both = overMaxFigure(sections, [...rows("95-443 A", 32), ...rows("95-843 A", 3)]);
  assert.deepEqual(both.over.map((e) => e.key), ["95-443 A", "95-843 A"]);
  assert.deepEqual(overMaxWarnings(both.over, report), [
    "95-443 A is over its max (32 / 31, +1 over). Ask to raise the max in the Student Services Suite, or move 1 student to B (10 free).",
    "95-843 A is over its max (3 / 2, +1 over). Ask to raise the max in the Student Services Suite; the other sections are full too.",
  ]);
  assert.deepEqual(overMaxWarnings(overMaxFigure(sections.slice(2), hall).over, []), [
    "HBH 1000 · 96-001 A + 96-002 A is over the room's seats (65 / 60 seats, +5 over). The other sections are full too; ask for a larger room.",
  ]);
  assert.equal(f.over.length, 3, "the figure counts events");
  const page = readFileSync(new URL("../app/(app)/results/page.tsx", import.meta.url), "utf8");
  assert.match(page, /items\.push\(\.\.\.overMaxWarnings\(over\.over, rows\)\);/);
});

// PR #131 review (Codex): `capacity` is the LIMIT (rooms.ts limitOf: the smaller of the typed max and the room's seats),
// so a section whose room is smaller than its Maximum Enrollment was read as "over its max" at the room's size, and a
// room past its seats then counted twice (the section's event and the room's) with Results asking to raise a max that
// was never reached. The section event and the room's clamped test read the typed max when the dataset records one
// (maxEnrollment / recordsMax), else the limit as before; the seat gates keep reading the limit.
test("PR #131 review (Codex): a room smaller than the typed max is the room's event, never a section's", () => {
  const trMini2 = [{ days: "TR", start: 600, end: 680 }];
  const pair = [
    { course: "94-431", section: "B2", capacity: 40, maxEnrollment: 60, enrolled: 0, room: "HBH 1500", roomCapacity: 40, mini: "2", meetings: trMini2 },
    { course: "94-834", section: "B2", capacity: 40, maxEnrollment: 60, enrolled: 0, room: "hbh-1500", roomCapacity: 40, mini: "2", meetings: trMini2 },
  ];
  // 41 + 1 in 40 seats, both within their max of 60: one room event (42 / 40 seats), no "raise the max"
  const events = overMaxEvents(pair, [...rows("94-431 B2", 41), ...rows("94-834 B2", 1)]);
  assert.deepEqual(events.map((e) => [e.kind, e.key, e.load, e.capacity, e.overBy]), [["room", "HBH 1500 · 94-431 B2 + 94-834 B2", 42, 40, 2]]);
  assert.equal(overMaxCount(pair, [...rows("94-431 B2", 41), ...rows("94-834 B2", 1)]), 1);
  assert.deepEqual(overMaxWarnings(events, []), ["HBH 1500 · 94-431 B2 + 94-834 B2 is over the room's seats (42 / 40 seats, +2 over). The other sections are full too; ask for a larger room."]);
  // a section past its typed max is still its own event, at the typed max's numbers (61 / 60), and the room's:
  // 61 + 0 in 40 seats (two fixes)
  const past = overMaxEvents(pair, rows("94-431 B2", 61));
  assert.deepEqual(past.map((e) => [e.kind, e.key, e.load, e.capacity, e.overBy]), [["section", "94-431 B2", 61, 60, 1], ["room", "HBH 1500 · 94-431 B2 + 94-834 B2", 61, 40, 21]]);
  // alone in a room smaller than its max (max 40, 38 seats, limit 38) at 39: the room's event, not "39 / 38 over its max"
  const solo = [{ course: "90-819", section: "A", capacity: 38, maxEnrollment: 40, enrolled: 39, room: "HBH 1006", roomCapacity: 38, mini: "F", meetings: mw }];
  assert.deepEqual(overMaxEvents(solo, []).map((e) => [e.kind, e.key, e.load, e.capacity, e.overBy]), [["room", "HBH 1006 · 90-819 A", 39, 38, 1]]);
  const g = overMaxSections(solo, [])[0];
  assert.deepEqual([g.overBy, g.capacity, g.ownOverBy], [1, 38, 0], "the gate's side still reads the limit (38); the figure's own overage reads the max");
  // a section with no typed max in a dataset that records one (recordsMax, or a sibling carrying maxEnrollment) has
  // no max to be over: a room event when its seats are known, nothing when they are not
  const noMax = [
    { course: "90-819", section: "B", capacity: 38, enrolled: 39, room: "HBH 1006", roomCapacity: 38, mini: "F", meetings: mw },
    { course: "90-819", section: "C", capacity: 0, enrolled: 50, mini: "F", meetings: mw },
  ];
  assert.deepEqual(overMaxEvents(noMax, [], true).map((e) => [e.kind, e.key]), [["room", "HBH 1006 · 90-819 B"]]);
  assert.deepEqual(overMaxEvents([...noMax, solo[0]], []).map((e) => [e.kind, e.key]), [["room", "HBH 1006 · 90-819 B + 90-819 A"]], "a sibling's maxEnrollment says the max is on file");
  // a dataset from before the typed max was recorded (no maxEnrollment anywhere, no marker) reads the limit as its
  // max, as before; 2026-11-09: the room past its seats is the room's event too (real occupancy, the save gate's test)
  assert.deepEqual(overMaxEvents(noMax, []).map((e) => [e.kind, e.key, e.load, e.capacity]), [["section", "90-819 B", 39, 38], ["room", "HBH 1006 · 90-819 B", 39, 38]]);
});

// 2026-11-09 (the owner's rule): the Dashboard's two figures. Over a room's seats (a problem: each room event with its
// room, the sections in it at that moment and the numbers) and over the section max (the planning target, how many the
// Master sheet's own rows explain). The prod case: 90-707 A, a section event (39 Master rows + 2 enrolled in a max of
// 35, alone in a 63-seat room), was named under "1 room past its seats"; the room event was HBH 1206.
test("the Dashboard's figures: rooms by room and sections at that moment, sections over the max with the Master sheet's share", async () => {
  const { roomEventLine, roomSeatsLine, sectionMaxWords, fromMasterCount } = await import("./over-max.ts");
  const MW930 = [{ days: "MW", start: 570, end: 650 }];
  const secs = [
    { course: "90-707", section: "A", capacity: 35, maxEnrollment: 35, enrolled: 2, room: "HBH 1002", roomCapacity: 63, mini: "F", meetings: [{ days: "TR", start: 570, end: 650 }] },
    { course: "95-796", section: "D1", capacity: 44, maxEnrollment: 44, enrolled: 2, room: "HBH 1206", roomCapacity: 60, mini: "1", meetings: MW930 },
    { course: "95-896", section: "A", capacity: 45, maxEnrollment: 45, enrolled: 0, room: "HBH 1206", roomCapacity: 60, mini: "F", meetings: MW930 },
  ];
  const locked = (key, n, from = 0) => Array.from({ length: n }, (_, i) => [`m${key.replace(/\W/g, "")}${from + i}`, key.split(" ")[0], key, true]);
  const rowsAll = [...locked("90-707 A", 39), ...locked("95-796 D1", 40), ...locked("95-896 A", 54)];
  const seed = rowsAll.map(([a, c, k]) => [a, c, k]);
  const events = overMaxEvents(secs, rowsAll, true);
  const rooms = events.filter((e) => e.kind === "room");
  assert.deepEqual(rooms.map(roomEventLine), ["HBH 1206 · 95-796 D1 + 95-896 A (96 / 60 seats, +36)"]);
  assert.equal(roomSeatsLine(rooms), "HBH 1206 · 95-796 D1 + 95-896 A (96 / 60 seats, +36)");
  assert.equal(roomSeatsLine([]), "No room holds more students than its seats at any moment.");
  // the sections over their max are section events only: 90-707 A (41 / 35) and 95-896 A (54 / 45), never the room
  const sections = events.filter((e) => e.kind === "section");
  assert.deepEqual(sections.map((e) => [e.key, e.load, e.capacity]), [["90-707 A", 41, 35], ["95-896 A", 54, 45]]);
  assert.equal(fromMasterCount(events, secs, rowsAll, seed), 2);
  assert.equal(sectionMaxWords(2, 2), "2 sections over the max (planning target), all of them from Master-sheet placements");
  // nine hand moves into 90-707 A on top of 30 Master rows: the Master sheet's rows alone (32 / 35) do not pass the max
  const hand = [...locked("90-707 A", 30), ...Array.from({ length: 9 }, (_, i) => [`h${i}`, "90-707", "90-707 A", true]), ...locked("95-896 A", 54)];
  assert.equal(fromMasterCount(overMaxEvents(secs, hand, true), secs, hand, hand.filter((r) => r[0].startsWith("m")).map(([a, c, k]) => [a, c, k])), 1);
  assert.equal(sectionMaxWords(51, 49), "51 sections over the max (planning target), 49 of them from Master-sheet placements");
  assert.equal(sectionMaxWords(1, 1), "1 section over the max (planning target), from Master-sheet placements");
  assert.equal(sectionMaxWords(3, null), "3 sections over the max (planning target)");
  assert.equal(sectionMaxWords(0), "No section over its max (planning target)");
  assert.equal(fromMasterCount(events, secs, rowsAll, null), null, "no seed on hand: no claim");
});

test("2026-11-19 (build plan 8.2): Mark final's question names each room and how far over, in the same words for the server and Export", async () => {
  const { roomOverSentence, overRoomFinalQuestion, roomEventLabel } = await import("./over-max.ts");
  const ev = (room, members, load, capacity) => ({ kind: "room", key: roomEventLabel(room, members), room, members, load, capacity, overBy: load - capacity });
  const alone = ev("HBH 1202", ["90-777 A1"], 50, 45);
  const shared = ev("HBH 1206", ["95-796 D1", "95-896 A"], 96, 60);
  assert.equal(roomOverSentence(alone), "HBH 1202 has 50 students at the same moment and it has 45 seats, 5 over (90-777 A1).");
  assert.equal(roomOverSentence(shared), "HBH 1206 has 96 students at the same moment and it has 60 seats, 36 over (95-796 D1 and 95-896 A meet there together).");
  assert.equal(roomOverSentence(ev("HBH 1000", ["90-001 A", "90-002 A", "90-003 A"], 2, 1)), "HBH 1000 has 2 students at the same moment and it has 1 seat, 1 over (90-001 A, 90-002 A and 90-003 A meet there together).");
  assert.equal(overRoomFinalQuestion([alone]), "HBH 1202 has 50 students at the same moment and it has 45 seats, 5 over (90-777 A1). Mark final anyway? The files still say OVER ROOM.");
  assert.equal(
    overRoomFinalQuestion([shared]),
    "HBH 1206 has 96 students at the same moment and it has 60 seats, 36 over (95-796 D1 and 95-896 A meet there together). Mark final anyway? The files still say OVER ROOM.",
  );
  const seven = Array.from({ length: 7 }, (_, i) => ev(`HBH 10${i}`, [`90-10${i} A`], 11, 10));
  const q = overRoomFinalQuestion(seven);
  assert.equal(q, `${seven.slice(0, 5).map(roomOverSentence).join(" ")} And 2 more. Mark final anyway? The files still say OVER ROOM.`);
  assert.ok(!q.includes("HBH 105") && !q.includes("HBH 106"), "the first five by name, the rest by count");
  assert.doesNotMatch(q, /\u2014/, "no em dash in what a person reads");
});

test("2026-11-19: the Dashboard and Results keep counting an accepted room and show it as a warning with the word accepted", () => {
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const dash = read("../app/(app)/page.tsx");
  // the count: every room that is not `acknowledged`, and accepting a room never sets `acknowledged` (problems.ts)
  assert.match(dash, /e\.kind === "room" && roomGroups\(problems\)\.some\(\(g\) => !g\.acknowledged && g\.title === e\.key\)/);
  assert.match(dash, /const roomsAcceptedN = problemsReady \? roomsAccepted\(problems\)\.length : 0;/);
  assert.match(dash, /\$\{roomsAcceptedN \? `\$\{roomsAcceptedN\} accepted · ` : ""\}\$\{roomSeatsLine\(roomsOpenEvents, 2\)\}/);
  assert.match(dash, /tone=\{sum && problemsReady \? \(roomsOpen \? "warn" : "ok"\) : undefined\}/);
  assert.doesNotMatch(dash, /roomsOpen \? "bad"/, "a room past its seats is yellow, not red");
  // "accept it when you mark final" only where Mark final asks: a built run that is not FINAL yet (never a stored
  // past year, never a run that was asked already)
  assert.match(dash, /const roomsAskedAtFinal = run\?\.status !== "final" && run\?\.kind !== "baseline";/);
  assert.match(dash, /Move students to another section\$\{roomsAskedAtFinal \? ", ask for a larger room, or accept it when you mark final" : " or ask for a larger room"\}\.`/);
  assert.doesNotMatch(dash, /section, ask for a larger room, or accept it when you mark final\.`/, "never said whatever the run is");
  assert.doesNotMatch(dash, /roomAccepted\)\s*\.length\s*-|roomsOpen - roomsAcceptedN/, "the accepted are never subtracted");
  const results = read("../app/(app)/results/page.tsx");
  assert.match(results, /tone=\{overFigure\.over\.length \|\| overFigure\.checkData\.length \? "warn" : "ok"\}/);
  assert.doesNotMatch(results, /kind === "room"\) \? "bad"|g\.room\) \? "bad"/, "no red driven by a room");
  assert.match(results, /value=\{overFigure\.over\.length\}/, "the figure is every event, accepted or not");
  // History shows the recorded confirm
  assert.match(read("../app/(app)/history/page.tsx"), /Accepted past the room's seats: \$\{rooms\.slice\(0, 3\)\.join\(", "\)\}/);
});

// 2026-11-20 (the build plan's section 7): Results' "move N students to …" never offers a Z section
test("Results warnings never offer a Z section's free seats", () => {
  const f = overMaxFigure(sections, [...rows("95-443 A", 34)]);
  const report = [
    { key: "95-443 Z1", course: "95-443", section: "Z1", capacity: 30, totalLoad: 4 },
    { key: "95-443 B", course: "95-443", section: "B", capacity: 30, totalLoad: 20 },
  ];
  assert.deepEqual(overMaxWarnings(f.over, report), [
    "95-443 A is over its max (34 / 31, +3 over). Ask to raise the max in the Student Services Suite, or move 3 students to B (10 free).",
  ]);
  assert.deepEqual(overMaxWarnings(f.over, report.slice(0, 1)), [
    "95-443 A is over its max (34 / 31, +3 over). Ask to raise the max in the Student Services Suite; the other sections are full too.",
  ]);
});
