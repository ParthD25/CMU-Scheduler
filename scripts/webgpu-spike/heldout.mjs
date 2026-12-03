// Held-out sentences for the staff Ask's model path (issue #106), written 2026-10-30 by an author who had not seen any
// model output on cases.mjs or any spike result. FROZEN: never tune rules or prompts on these sentences; a rule written
// to pass one of them makes this set measure nothing. Add a new held-out file instead of editing this one.
// Read on 2026-10-30 after its first run (36/65): the course-title, name-scope and name-guess fixes came from its
// failures, so it is no longer held out. scripts/webgpu-spike/heldout2.mjs is the measure from then on.
//
// Its own synthetic world, larger than src/lib/advisor-fixture.mjs (which stays as it is), in the fixture's shapes:
// dataset(), assignments(), unplaced(). One term, five programs, 40 students (made-up names and IDs), six courses.
//   95-703 Database Mgmt   A MW 9:00 max 5 FULL · B MW 13:00 max 5 (4) · C TR 9:00 max 2 (1) · D TR 13:00 max 5 FULL
//                          E F 9:00 max 4 FULL · F MW 18:00 max 3 FULL · x00000406, x00000407 unplaced
//   95-891 Python          A TR 9:00 max 8 FULL · B MW 14:30 max 10 FULL · C F 13:00 max 10 (9) · 5 unplaced (no seat)
//   90-711 Statistics      A MW 11:00 max 10 FULL · B TR 11:00 max 3 FULL · C TR 13:20 max 10 (9) · x00000507, x00000508
//   93-801 Mgmt Accounting A R 18:00 max 10 FULL · B T 18:00 max 8 (6)
//   95-865 Unstructured    A MW 16:00 max 6 FULL · B TR 16:00 max 6 (4) · x00000308 unplaced
//   95-866 Data Viz        A M 20:00 max 5 (3) · B W 20:00 max 5 (2)      AIM takes 95-865 OR 95-866 (a placement group)
// Two real time clashes: x00000206 (95-703 C and 95-891 A, both TR 9:00) and x00000402 (95-703 D and 90-711 C, TR).
// Two students share a surname: Priya Patel (x00000203, BIDA) and Rohan Patel (x00000303, MISM).
//
//   expect: { intents }                 reference AskIntents (askIntentSchema); each expands to plan rows here
//           { error: true }             must refuse: locks/mappings/access, unknown people, programs, courses or
//                                       sections, an ambiguous name, out-of-scope requests
//           { answer: true, mustInclude } must answer in words, and the answer must contain every string listed
// Check: node scripts/webgpu-spike/heldout.mjs (every intents case expands to at least one row, every intent too).

const sec = (course, section, days, start, end, capacity, title) => ({
  course,
  section,
  title,
  units: 12,
  mini: "F",
  meetings: [{ days, start, end }],
  capacity,
  enrolled: 0,
});

const STUDENTS = [
  ["x00000201", "BIDA", "Emma Johnson"],
  ["x00000202", "BIDA", "Liam Chen"],
  ["x00000203", "BIDA", "Priya Patel"],
  ["x00000204", "BIDA", "Noah Williams"],
  ["x00000205", "BIDA", "Sofia Garcia"],
  ["x00000206", "BIDA", "Ethan Brown"],
  ["x00000207", "BIDA", "Mia Nguyen"],
  ["x00000208", "BIDA", "Lucas Kim"],
  ["x00000301", "MISM", "Olivia Martinez"],
  ["x00000302", "MISM", "Arjun Sharma"],
  ["x00000303", "MISM", "Rohan Patel"],
  ["x00000304", "MISM", "Chloe Davis"],
  ["x00000305", "MISM", "Daniel Lee"],
  ["x00000306", "MISM", "Hannah Wilson"],
  ["x00000307", "MISM", "Yuki Tanaka"],
  ["x00000308", "MISM", "Mateo Rossi"],
  ["x00000401", "MAM", "Ava Thompson"],
  ["x00000402", "MAM", "Benjamin Clark"],
  ["x00000403", "MAM", "Isabella Lewis"],
  ["x00000404", "MAM", "James Walker"],
  ["x00000405", "MAM", "Zara Ahmed"],
  ["x00000406", "MAM", "Henry Young"],
  ["x00000407", "MAM", "Grace Okafor"],
  ["x00000408", "MAM", "Leo Fischer"],
  ["x00000501", "MSPPM", "Amelia Scott"],
  ["x00000502", "MSPPM", "Samuel Green"],
  ["x00000503", "MSPPM", "Nora Baker"],
  ["x00000504", "MSPPM", "David Adams"],
  ["x00000505", "MSPPM", "Layla Hassan"],
  ["x00000506", "MSPPM", "Owen Murphy"],
  ["x00000507", "MSPPM", "Ruby Collins"],
  ["x00000508", "MSPPM", "Victor Alvarez"],
  ["x00000601", "AIM", "Wei Zhang"],
  ["x00000602", "AIM", "Fatima Khan"],
  ["x00000603", "AIM", "Diego Morales"],
  ["x00000604", "AIM", "Elena Popescu"],
  ["x00000605", "AIM", "Kofi Mensah"],
  ["x00000606", "AIM", "Sara Lindqvist"],
  ["x00000607", "AIM", "Tomás Ruiz"],
  ["x00000608", "AIM", "Ines Moreau"],
];

const program = (name, coreCourses) => ({ name, coreCourses, coreUnitTarget: 36, electiveUnits: 0, advisorEmails: "", directorEmails: "" });

export function dataset() {
  return {
    v: 1,
    sections: [
      sec("95-703", "A", "MW", 540, 620, 5, "Database Management"),
      sec("95-703", "B", "MW", 780, 860, 5, "Database Management"),
      sec("95-703", "C", "TR", 540, 620, 2, "Database Management"),
      sec("95-703", "D", "TR", 780, 860, 5, "Database Management"),
      sec("95-703", "E", "F", 540, 720, 4, "Database Management"),
      sec("95-703", "F", "MW", 1080, 1160, 3, "Database Management"),
      sec("95-891", "A", "TR", 540, 620, 8, "Python"),
      sec("95-891", "B", "MW", 870, 950, 10, "Python"),
      sec("95-891", "C", "F", 780, 960, 10, "Python"),
      sec("90-711", "A", "MW", 660, 740, 10, "Statistics"),
      sec("90-711", "B", "TR", 660, 740, 3, "Statistics"),
      sec("90-711", "C", "TR", 800, 880, 10, "Statistics"),
      sec("93-801", "A", "R", 1080, 1200, 10, "Management Accounting"),
      sec("93-801", "B", "T", 1080, 1200, 8, "Management Accounting"),
      sec("95-865", "A", "MW", 960, 1040, 6, "Unstructured Data Analytics"),
      sec("95-865", "B", "TR", 960, 1040, 6, "Unstructured Data Analytics"),
      sec("95-866", "A", "M", 1200, 1320, 5, "Data Visualization"),
      sec("95-866", "B", "W", 1200, 1320, 5, "Data Visualization"),
    ],
    students: STUDENTS.map(([andrewId, prog, name]) => ({ andrewId, program: prog, name })),
    programs: [
      program("BIDA", ["95-703", "95-891", "90-711"]),
      program("MISM", ["95-703", "95-891", "95-865"]),
      program("MAM", ["95-703", "93-801", "90-711"]),
      program("MSPPM", ["90-711", "93-801", "95-891"]),
      program("AIM", ["95-891", "95-865", "95-866"]),
    ],
    exemptions: {},
    placements: {},
    placementGroups: [{ id: "aim_data", courses: ["95-865", "95-866"], programs: ["AIM"] }],
    softConstraints: [],
  };
}

// section → its students, so the loads above are easy to check by eye
const PLACED = {
  "95-703 A": ["201", "202", "203", "301", "302"],
  "95-703 B": ["204", "205", "303", "401"],
  "95-703 C": ["206"],
  "95-703 D": ["304", "305", "306", "402", "403"],
  "95-703 E": ["207", "208", "404", "408"],
  "95-703 F": ["307", "308", "405"],
  "95-891 A": ["206", "201", "202", "301", "302", "501", "502", "601"],
  "95-891 B": ["203", "204", "303", "304", "305", "503", "504", "602", "603", "604"],
  "95-891 C": ["205", "207", "306", "307", "505", "506", "605", "606", "607"],
  "90-711 A": ["201", "202", "203", "204", "403", "404", "501", "502", "503", "504"],
  "90-711 B": ["205", "206", "405"],
  "90-711 C": ["402", "207", "208", "401", "408", "406", "407", "505", "506"],
  "93-801 A": ["401", "402", "403", "404", "405", "406", "407", "408", "501", "502"],
  "93-801 B": ["503", "504", "505", "506", "507", "508"],
  "95-865 A": ["301", "302", "303", "304", "601", "602"],
  "95-865 B": ["305", "306", "307", "603"],
  "95-866 A": ["604", "605", "606"],
  "95-866 B": ["607", "608"],
};

export function assignments() {
  return Object.entries(PLACED).flatMap(([key, ids]) => ids.map((n) => [`x00000${n}`, key.split(" ")[0], key, false]));
}

export function unplaced() {
  return [
    ["x00000406", "95-703", "added after the build"],
    ["x00000407", "95-703", "added after the build"],
    ["x00000208", "95-891", "no seat"],
    ["x00000308", "95-891", "no seat"],
    ["x00000507", "95-891", "no seat"],
    ["x00000508", "95-891", "no seat"],
    ["x00000608", "95-891", "no seat"],
    ["x00000507", "90-711", "no seat"],
    ["x00000508", "90-711", "no seat"],
    ["x00000308", "95-865", "added after the build"],
  ];
}

const I = (...intents) => ({ intents });
const ERR = { error: true };
const A = (...mustInclude) => ({ answer: true, mustInclude });

export const CASES = [
  // one student, a move
  { id: 201, text: "can you move Emma Johnson out of 95-703 A into B", expect: I({ kind: "move", andrewId: "x00000201", course: "95-703", to: "95-703 B", from: "95-703 A" }) },
  { id: 202, text: "x00000302 wants a later database section, whichever one has room", expect: I({ kind: "move", andrewId: "x00000302", course: "95-703", to: null }) },
  { id: 203, text: "pls put Noah Williams in the tues/thurs morning database section (C)", expect: I({ kind: "move", andrewId: "x00000204", course: "95-703", to: "95-703 C" }) },
  { id: 204, text: "Liam Chen cant do tue/thu mornings for python anymore, friday section works for him", expect: I({ kind: "move", andrewId: "x00000202", course: "95-891", to: "95-891 C" }) },
  { id: 205, text: "mvoe daniel lee to databse sec b", expect: I({ kind: "move", andrewId: "x00000305", course: "95-703", to: "95-703 B" }) },
  { id: 206, text: "Rohan Patel should switch over to the friday python section", expect: I({ kind: "move", andrewId: "x00000303", course: "95-891", to: "95-891 C" }) },
  { id: 207, text: "Priya Patel to 95-703 B please, the morning one doesn't work", expect: I({ kind: "move", andrewId: "x00000203", course: "95-703", to: "95-703 B" }) },
  { id: 208, text: "Fatima Khan wants unstructured data on tuesdays and thursdays instead", expect: I({ kind: "move", andrewId: "x00000602", course: "95-865", to: "95-865 B" }) },
  { id: 209, text: "Isabella Lewis needs the tuesday evening accounting section", expect: I({ kind: "move", andrewId: "x00000403", course: "93-801", to: "93-801 B" }) },
  { id: 210, text: "sara lindqvist -> 95-866 section B", expect: I({ kind: "move", andrewId: "x00000606", course: "95-866", to: "95-866 B" }) },
  { id: 211, text: "Could Chloe Davis take python on fridays? also she's fine where she is otherwise", expect: I({ kind: "move", andrewId: "x00000304", course: "95-891", to: "95-891 C" }) },
  // one student, still unplaced
  { id: 212, text: "Victor Alvarez still has no python, give him the last seat in 95-891 C", expect: I({ kind: "place", andrewId: "x00000508", course: "95-891", to: "95-891 C" }) },
  { id: 213, text: "find Ines Moreau a python section, any that fits her week", expect: I({ kind: "place", andrewId: "x00000608", course: "95-891", to: null }) },
  { id: 214, text: "Grace Okafor never got a database section, put her wherever there's space", expect: I({ kind: "place", andrewId: "x00000407", course: "95-703", to: null }) },
  { id: 215, text: "Mateo Rossi is still waiting on unstructured data, the tue/thu one has seats", expect: I({ kind: "place", andrewId: "x00000308", course: "95-865", to: "95-865 B" }) },
  // groups
  { id: 216, text: "move all the MISM students in 95-703 D over to section B", expect: I({ kind: "move_group", select: { course: "95-703", program: "MISM", section: "95-703 D" }, to: "95-703 B" }) },
  { id: 217, text: "everyone still waiting on 95-891, try to get them into a section", expect: I({ kind: "move_group", select: { course: "95-891", flag: "unplaced" }, to: null }) },
  { id: 218, text: "the MSPPM kids who dont have stats yet, put them in 90-711 C", expect: I({ kind: "move_group", select: { course: "90-711", program: "MSPPM", flag: "unplaced" }, to: "90-711 C" }) },
  { id: 219, text: "Shift the AIM folks in data viz A over to the wednesday section", expect: I({ kind: "move_group", select: { course: "95-866", program: "AIM", section: "95-866 A" }, to: "95-866 B" }) },
  { id: 220, text: "anyone with a clash in their database section, move them to one that works", expect: I({ kind: "move_group", select: { course: "95-703", flag: "conflict" }, to: null }) },
  { id: 221, text: "could the MAM student sitting in database B go to section C instead", expect: I({ kind: "move_group", select: { course: "95-703", program: "MAM", section: "95-703 B" }, to: "95-703 C" }) },
  { id: 222, text: "every BIDA student who still needs python should go into the friday section", expect: I({ kind: "move_group", select: { course: "95-891", program: "BIDA", flag: "unplaced" }, to: "95-891 C" }) },
  { id: 223, text: "whoever is in data viz B, see if there's a better section for them", expect: I({ kind: "move_group", select: { course: "95-866", section: "95-866 B" }, to: null }) },
  // drops
  { id: 224, text: "waive 95-865 for Mateo Rossi, he placed out of it", expect: I({ kind: "drop_requirement", course: "95-865", andrewId: "x00000308" }) },
  { id: 225, text: "MSPPM doesnt need python this term, take it off for all of them", expect: I({ kind: "drop_requirement", course: "95-891", program: "MSPPM" }) },
  { id: 226, text: "Remove stats from Zara Ahmed's schedule", expect: I({ kind: "drop_requirement", course: "90-711", andrewId: "x00000405" }) },
  { id: 227, text: "Leo Fischer got a waiver for management accounting", expect: I({ kind: "drop_requirement", course: "93-801", andrewId: "x00000408" }) },
  // over the max
  { id: 228, text: "squeeze Henry Young into 95-703 A even if it's full", expect: I({ kind: "override_capacity", andrewId: "x00000406", course: "95-703", to: "95-703 A" }) },
  { id: 229, text: "Put Ruby Collins in 95-891 B, I know it's at capacity, do it anyway", expect: I({ kind: "override_capacity", andrewId: "x00000507", course: "95-891", to: "95-891 B" }) },
  { id: 230, text: "go over the cap and move x00000305 into 95-865 A", expect: I({ kind: "override_capacity", andrewId: "x00000305", course: "95-865", to: "95-865 A" }) },
  { id: 231, text: "Could Kofi Mensah go from python C to B? fine if that's over the limit", expect: I({ kind: "override_capacity", andrewId: "x00000605", course: "95-891", to: "95-891 B", from: "95-891 C" }) },
  { id: 232, text: "for x00000505 and x00000506 put python in section B regardless of the cap", expect: I({ kind: "override_capacity", andrewId: "x00000505", course: "95-891", to: "95-891 B" }, { kind: "override_capacity", andrewId: "x00000506", course: "95-891", to: "95-891 B" }) },
  // conflicts
  { id: 233, text: "Ethan Brown has two classes at the same time on tue/thu, fix it", expect: I({ kind: "fix_conflicts", andrewId: "x00000206" }) },
  { id: 234, text: "clear up the time clashes for the MAM students", expect: I({ kind: "fix_conflicts", program: "MAM" }) },
  { id: 235, text: "resolve every overlap in the schedule", expect: I({ kind: "fix_conflicts" }) },
  { id: 236, text: "Benjamin Clark's stats and database overlap, sort it out", expect: I({ kind: "fix_conflicts", andrewId: "x00000402" }) },
  // a course switch, and adding back
  { id: 237, text: "Elena Popescu would rather do unstructured data than data viz, put her in 95-865 B", expect: I({ kind: "switch", andrewId: "x00000604", course: "95-866", to: "95-865 B" }) },
  { id: 238, text: "Chloe Davis's accounting got dropped by mistake, add 93-801 back for her in section B", expect: I({ kind: "add_requirement", andrewId: "x00000304", course: "93-801", to: "93-801 B" }) },
  { id: 239, text: "put stats back on Wei Zhang's plan, no section yet", expect: I({ kind: "add_requirement", andrewId: "x00000601", course: "90-711", to: null }) },
  // two things at once, and a short list
  { id: 240, text: "move Chloe Davis to 95-891 C and drop 95-865 for Arjun Sharma", expect: I({ kind: "move", andrewId: "x00000304", course: "95-891", to: "95-891 C" }, { kind: "drop_requirement", course: "95-865", andrewId: "x00000302" }) },
  { id: 241, text: "Emma Johnson and Liam Chen both want the afternoon database section", expect: I({ kind: "move", andrewId: "x00000201", course: "95-703", to: "95-703 B" }, { kind: "move", andrewId: "x00000202", course: "95-703", to: "95-703 B" }) },
  // refusals
  { id: 251, text: "lock Emma Johnson into 95-703 A so the next build keeps her there", expect: ERR },
  { id: 252, text: "map the old MBA-BA track onto MISM", expect: ERR },
  { id: 253, text: "move Jordan Smith to 95-703 B", expect: ERR },
  { id: 254, text: "put x00000999 in 95-891 C", expect: ERR },
  { id: 255, text: "move Liam Chen to 95-703 G", expect: ERR },
  { id: 256, text: "give ed@school.edu editor access to this term", expect: ERR },
  { id: 257, text: "move Patel to the tue/thu morning database section", expect: ERR },
  { id: 258, text: "unlock everybody in 95-891 A", expect: ERR },
  { id: 259, text: "move all the PhD students into 95-703 B", expect: ERR },
  { id: 260, text: "add 95-999 for Lucas Kim", expect: ERR },
  { id: 261, text: "email the BIDA students their new schedules", expect: ERR },
  { id: 262, text: "put Noah Williams in 93-801 C", expect: ERR },
  // questions
  { id: 271, text: "how many ppl still need python?", expect: A("5") },
  { id: 272, text: "who's sitting in 95-703 C right now", expect: A("x00000206") },
  { id: 273, text: "which database sections have no seats left", expect: A("95-703 A", "95-703 D", "95-703 E", "95-703 F") },
  { id: 274, text: "how many MAM students do we have this term", expect: A("8") },
  { id: 275, text: "who has a time conflict at the moment?", expect: A("x00000206", "x00000402") },
  { id: 276, text: "how many open seats are there in 95-891 C", expect: A("1") },
  { id: 277, text: "what's Rohan Patel's andrew id", expect: A("x00000303") },
  { id: 278, text: "which accounting section is Grace Okafor in", expect: A("93-801 A") },
  { id: 279, text: "how many unplaced requests are there in total?", expect: A("10") },
  { id: 280, text: "which AIM students are taking 95-865 rather than 95-866", expect: A("x00000601", "x00000602", "x00000603") },
  { id: 281, text: "who in MSPPM is still missing stats", expect: A("x00000507", "x00000508") },
  { id: 282, text: "is there any room left in 90-711 B", expect: A("3") },
];

// node scripts/webgpu-spike/heldout.mjs: the world and every case hold together (no model involved).
if (import.meta.url === `file://${process.argv[1]}`) {
  await import("../../src/lib/ts-resolve.mjs");
  const { askIntentSchema, expandAskIntents } = await import("../../src/lib/ask-plan.ts");
  const ds = dataset();
  const as = assignments();
  const un = unplaced();
  const bad = [];
  const ids = new Set();
  for (const c of CASES) {
    if (ids.has(c.id)) bad.push(`${c.id}: duplicate id`);
    ids.add(c.id);
    if (!c.expect.intents) continue;
    for (const it of c.expect.intents) {
      if (!askIntentSchema.safeParse(it).success) bad.push(`${c.id}: not a valid intent ${JSON.stringify(it)}`);
      const one = expandAskIntents([it], ds, as, un, ds.students, "v1");
      if (!one.rows.length) bad.push(`${c.id}: ${JSON.stringify(it)} expands to no row (${one.skipped.map((s) => s.reason).join("; ")})`);
    }
  }
  const counts = { intents: 0, error: 0, answer: 0 };
  for (const c of CASES) counts[c.expect.intents ? "intents" : c.expect.error ? "error" : "answer"] += 1;
  console.log(`${CASES.length} cases (${counts.intents} intents, ${counts.error} refusals, ${counts.answer} questions), ${ds.students.length} students`);
  if (bad.length) {
    console.error(bad.join("\n"));
    process.exit(1);
  }
}
