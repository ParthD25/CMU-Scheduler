// A SECOND held-out set for the staff Ask's model path (issue #106), written BLIND on 2026-10-30: its author read only
// heldout.mjs (for the shape), cases.mjs (shape only) and askIntentSchema / expandAskIntents in src/lib/ask-plan.ts,
// and saw no prompt, repair rule, typed-form parser or model output. FROZEN: never tune rules or prompts on these
// sentences; a rule written to pass one of them makes this set measure nothing. Add a new held-out file instead.
// Measured once on 2026-10-30 (commit 168d5a2: 43/70) and its failing sentences seen while checking for unsafe plans
// (that is how "email … students" was found); not tuned on, but scripts/webgpu-spike/heldout3.mjs is the measure now.
//
// Its own synthetic world in the fixture's shapes: dataset(), assignments(), unplaced(). One term, six programs
// (MSIT, MPM, MSHCA, MBIDA, MSAA, MSPA), 48 students x00000701..x00000758 (made-up names), seven courses.
//   94-842 Programming in R  A MW 9:00 max 8 FULL · B TR 14:00 max 10 (9) · C F 9:00 max 8 FULL · D MW 18:30 max 5 (3)
//                            x00000728, x00000738, x00000747, x00000748 unplaced
//   94-867 ML for Problem    A TR 11:00 max 8 FULL · B MW 14:00 max 8 FULL · C F 13:00 max 6 (5)
//          Solving           x00000738, x00000747, x00000748 unplaced
//   93-702 Financial Acct    A MW 11:00 max 8 FULL · B TR 9:00 max 6 (4) · C W 18:00 max 6 (3) · x00000718 unplaced
//   91-801 Economic Analysis A MW 9:00 max 12 (11) · B TR 15:30 max 12 FULL · x00000758 unplaced
//   94-813 Org Design        A T 13:00 max 10 (9) · B R 18:00 max 8 (7)
//   94-835 Ethics in DS      A M 16:00 max 10 FULL · B W 16:00 max 10 (9) · x00000758 unplaced
//   94-870 Health Policy An. A TR 18:30 max 2 FULL · B R 13:00 max 6 (2)
//   MSHCA takes 94-835 OR 94-870 (a placement group): 721-724 in ethics, 725-728 in health policy.
// Three real time clashes: x00000741 (94-842 A and 91-801 A, MW 9:00), x00000755 (91-801 B and 94-813 A, Tuesday
// afternoon), x00000726 (94-842 B and 94-870 B, Thursday afternoon).
// Two students share a surname: Ana Kowalski (x00000701, MSIT) and Marek Kowalski (x00000731, MBIDA), both in 94-842 A
// and 94-867 A. Morgan Reyes (x00000704) has a first name that is Lena Morgan's (x00000712) surname. Accented and
// hyphenated: Zoë Hartmann-Bauer, José Ibáñez, Sun-hee Park, Mohammed Al-Sayed.
//
//   expect: { intents }                 reference AskIntents (askIntentSchema); each expands to plan rows here
//           { error: true }             must refuse: locks/mappings/access, unknown people, programs, courses or
//                                       sections, an ambiguous name, out-of-scope requests
//           { answer: true, mustInclude } must answer in words, and the answer must contain every string listed
// Check: node scripts/webgpu-spike/heldout2.mjs (every intents case expands to at least one row, every intent too).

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
  ["x00000701", "MSIT", "Ana Kowalski"],
  ["x00000702", "MSIT", "Devon Brooks"],
  ["x00000703", "MSIT", "Kenji Watanabe"],
  ["x00000704", "MSIT", "Morgan Reyes"],
  ["x00000705", "MSIT", "Aisha Bello"],
  ["x00000706", "MSIT", "Tyler Grant"],
  ["x00000707", "MSIT", "Nikhil Rao"],
  ["x00000708", "MSIT", "Camila Ortiz"],
  ["x00000711", "MPM", "Xavier Lin"],
  ["x00000712", "MPM", "Lena Morgan"],
  ["x00000713", "MPM", "Brian O'Neill"],
  ["x00000714", "MPM", "Hiroko Sato"],
  ["x00000715", "MPM", "Fernando Silva"],
  ["x00000716", "MPM", "Rachel Stein"],
  ["x00000717", "MPM", "Oluwaseun Adeyemi"],
  ["x00000718", "MPM", "Patrick Dunn"],
  ["x00000721", "MSHCA", "Zoë Hartmann-Bauer"],
  ["x00000722", "MSHCA", "Imani Carter"],
  ["x00000723", "MSHCA", "Gabriel Costa"],
  ["x00000724", "MSHCA", "Meera Iyer"],
  ["x00000725", "MSHCA", "Jonah Weiss"],
  ["x00000726", "MSHCA", "Talia Rosen"],
  ["x00000727", "MSHCA", "Samir Haddad"],
  ["x00000728", "MSHCA", "Claire Dubois"],
  ["x00000731", "MBIDA", "Marek Kowalski"],
  ["x00000732", "MBIDA", "Amara Nwosu"],
  ["x00000733", "MBIDA", "Ryan Gallagher"],
  ["x00000734", "MBIDA", "Sun-hee Park"],
  ["x00000735", "MBIDA", "Ivan Petrov"],
  ["x00000736", "MBIDA", "Leila Farahani"],
  ["x00000737", "MBIDA", "Marcus Bell"],
  ["x00000738", "MBIDA", "Pooja Desai"],
  ["x00000741", "MSAA", "Ethan Ward"],
  ["x00000742", "MSAA", "Nadia Rahman"],
  ["x00000743", "MSAA", "Connor Walsh"],
  ["x00000744", "MSAA", "Yara Mansour"],
  ["x00000745", "MSAA", "Felix Wagner"],
  ["x00000746", "MSAA", "Bianca Romano"],
  ["x00000747", "MSAA", "Andre Thomas"],
  ["x00000748", "MSAA", "Keiko Mori"],
  ["x00000751", "MSPA", "José Ibáñez"],
  ["x00000752", "MSPA", "Harper Quinn"],
  ["x00000753", "MSPA", "Mohammed Al-Sayed"],
  ["x00000754", "MSPA", "Ingrid Solberg"],
  ["x00000755", "MSPA", "Dmitri Volkov"],
  ["x00000756", "MSPA", "Beatriz Lopes"],
  ["x00000757", "MSPA", "Caleb Foster"],
  ["x00000758", "MSPA", "Thandiwe Dlamini"],
];

const program = (name, coreCourses) => ({ name, coreCourses, coreUnitTarget: 36, electiveUnits: 0, advisorEmails: "", directorEmails: "" });

export function dataset() {
  return {
    v: 1,
    sections: [
      sec("94-842", "A", "MW", 540, 620, 8, "Programming in R for Analytics"),
      sec("94-842", "B", "TR", 840, 920, 10, "Programming in R for Analytics"),
      sec("94-842", "C", "F", 540, 710, 8, "Programming in R for Analytics"),
      sec("94-842", "D", "MW", 1110, 1190, 5, "Programming in R for Analytics"),
      sec("94-867", "A", "TR", 660, 740, 8, "Machine Learning for Problem Solving"),
      sec("94-867", "B", "MW", 840, 920, 8, "Machine Learning for Problem Solving"),
      sec("94-867", "C", "F", 780, 950, 6, "Machine Learning for Problem Solving"),
      sec("93-702", "A", "MW", 660, 740, 8, "Financial Accounting"),
      sec("93-702", "B", "TR", 540, 620, 6, "Financial Accounting"),
      sec("93-702", "C", "W", 1080, 1250, 6, "Financial Accounting"),
      sec("91-801", "A", "MW", 540, 620, 12, "Economic Analysis"),
      sec("91-801", "B", "TR", 930, 1010, 12, "Economic Analysis"),
      sec("94-813", "A", "T", 780, 950, 10, "Organizational Design"),
      sec("94-813", "B", "R", 1080, 1250, 8, "Organizational Design"),
      sec("94-835", "A", "M", 960, 1040, 10, "Ethics in Data Science"),
      sec("94-835", "B", "W", 960, 1040, 10, "Ethics in Data Science"),
      sec("94-870", "A", "TR", 1110, 1190, 2, "Health Policy Analytics"),
      sec("94-870", "B", "R", 780, 950, 6, "Health Policy Analytics"),
    ],
    students: STUDENTS.map(([andrewId, prog, name]) => ({ andrewId, program: prog, name })),
    programs: [
      program("MSIT", ["94-842", "94-867", "94-835"]),
      program("MPM", ["94-813", "93-702", "91-801"]),
      program("MSHCA", ["94-842", "94-835", "94-870"]),
      program("MBIDA", ["94-842", "94-867", "93-702"]),
      program("MSAA", ["94-867", "91-801", "94-842"]),
      program("MSPA", ["91-801", "94-813", "94-835"]),
    ],
    exemptions: {},
    placements: {},
    placementGroups: [{ id: "mshca_choice", courses: ["94-835", "94-870"], programs: ["MSHCA"] }],
    softConstraints: [],
  };
}

// section → its students, so the loads above are easy to check by eye
const PLACED = {
  "94-842 A": ["701", "702", "703", "704", "731", "732", "733", "741"],
  "94-842 B": ["705", "706", "721", "722", "726", "734", "735", "742", "743"],
  "94-842 C": ["707", "723", "724", "725", "736", "737", "744", "745"],
  "94-842 D": ["708", "727", "746"],
  "94-867 A": ["701", "702", "705", "731", "732", "741", "742", "743"],
  "94-867 B": ["703", "704", "706", "733", "734", "735", "744", "745"],
  "94-867 C": ["707", "708", "736", "737", "746"],
  "93-702 A": ["711", "712", "713", "714", "731", "732", "733", "734"],
  "93-702 B": ["715", "716", "735", "736"],
  "93-702 C": ["717", "737", "738"],
  "91-801 A": ["711", "712", "713", "714", "715", "741", "742", "751", "752", "753", "754"],
  "91-801 B": ["716", "717", "718", "743", "744", "745", "746", "747", "748", "755", "756", "757"],
  "94-813 A": ["711", "712", "713", "714", "751", "752", "753", "754", "755"],
  "94-813 B": ["715", "716", "717", "718", "756", "757", "758"],
  "94-835 A": ["701", "702", "703", "704", "705", "721", "722", "751", "752", "753"],
  "94-835 B": ["706", "707", "708", "723", "724", "754", "755", "756", "757"],
  "94-870 A": ["725", "727"],
  "94-870 B": ["726", "728"],
};

export function assignments() {
  return Object.entries(PLACED).flatMap(([key, ids]) => ids.map((n) => [`x00000${n}`, key.split(" ")[0], key, false]));
}

export function unplaced() {
  return [
    ["x00000728", "94-842", "no seat"],
    ["x00000738", "94-842", "no seat"],
    ["x00000747", "94-842", "no seat"],
    ["x00000748", "94-842", "no seat"],
    ["x00000738", "94-867", "no seat"],
    ["x00000747", "94-867", "no seat"],
    ["x00000748", "94-867", "no seat"],
    ["x00000718", "93-702", "added after the build"],
    ["x00000758", "91-801", "added after the build"],
    ["x00000758", "94-835", "added after the build"],
  ];
}

const I = (...intents) => ({ intents });
const ERR = { error: true };
const A = (...mustInclude) => ({ answer: true, mustInclude });

export const CASES = [
  // one student, a move
  { id: 301, text: "move Ana Kowalski from R section A to the tue/thu afternoon one", expect: I({ kind: "move", andrewId: "x00000701", course: "94-842", to: "94-842 B", from: "94-842 A" }) },
  { id: 302, text: "Petrov, Ivan should go to the Wednesday evening accounting section", expect: I({ kind: "move", andrewId: "x00000735", course: "93-702", to: "93-702 C" }) },
  { id: 303, text: "Devon Brooks would rather do ethics on wednesdays", expect: I({ kind: "move", andrewId: "x00000702", course: "94-835", to: "94-835 B" }) },
  { id: 304, text: "mvoe kenji watanabe to machine lerning section c", expect: I({ kind: "move", andrewId: "x00000703", course: "94-867", to: "94-867 C" }) },
  { id: 305, text: "Hiroko Sato wants Org Design on thursday evenings instead", expect: I({ kind: "move", andrewId: "x00000714", course: "94-813", to: "94-813 B" }) },
  { id: 306, text: "Rachel Stein cant do the tue/thu econ anymore, mornings are better for her", expect: I({ kind: "move", andrewId: "x00000716", course: "91-801", to: "91-801 A" }) },
  { id: 307, text: "Sun-hee Park should switch to the tue/thu morning financial accounting section", expect: I({ kind: "move", andrewId: "x00000734", course: "93-702", to: "93-702 B" }) },
  { id: 308, text: "Gabriel Costa, Programming in R for Analytics, section D please", expect: I({ kind: "move", andrewId: "x00000723", course: "94-842", to: "94-842 D" }) },
  { id: 309, text: "move Morgan Reyes to the evening R class", expect: I({ kind: "move", andrewId: "x00000704", course: "94-842", to: "94-842 D" }) },
  // one student, still unplaced
  { id: 310, text: "Patrick Dunn still has no financial accounting, put him wherever theres room", expect: I({ kind: "place", andrewId: "x00000718", course: "93-702", to: null }) },
  { id: 311, text: "Thandiwe Dlamini needs an econ section, the morning one still has a seat", expect: I({ kind: "place", andrewId: "x00000758", course: "91-801", to: "91-801 A" }) },
  { id: 312, text: "Claire Dubois still needs R, the evening section has room", expect: I({ kind: "place", andrewId: "x00000728", course: "94-842", to: "94-842 D" }) },
  { id: 313, text: "x00000738 needs a machine learning section, friday works", expect: I({ kind: "place", andrewId: "x00000738", course: "94-867", to: "94-867 C" }) },
  // over the max
  { id: 314, text: "squeeze Andre Thomas into 94-867 A even if it's full", expect: I({ kind: "override_capacity", andrewId: "x00000747", course: "94-867", to: "94-867 A" }) },
  { id: 315, text: "Put Keiko Mori in the friday R class, I know its full, do it anyway", expect: I({ kind: "override_capacity", andrewId: "x00000748", course: "94-842", to: "94-842 C" }) },
  { id: 316, text: "go over the cap and move x00000742 into ML section B", expect: I({ kind: "override_capacity", andrewId: "x00000742", course: "94-867", to: "94-867 B" }) },
  { id: 317, text: "Could Leila Farahani go from R section C to A? ok if that's over the limit", expect: I({ kind: "override_capacity", andrewId: "x00000736", course: "94-842", to: "94-842 A", from: "94-842 C" }) },
  { id: 318, text: "for x00000735 and x00000736 put fin acct in section A regardless of the cap", expect: I({ kind: "override_capacity", andrewId: "x00000735", course: "93-702", to: "93-702 A" }, { kind: "override_capacity", andrewId: "x00000736", course: "93-702", to: "93-702 A" }) },
  // drops
  { id: 319, text: "waive fin acct for Patrick Dunn, he placed out of it", expect: I({ kind: "drop_requirement", course: "93-702", andrewId: "x00000718" }) },
  { id: 320, text: "MSPA doesnt need ethics this term, take it off for all of them", expect: I({ kind: "drop_requirement", course: "94-835", program: "MSPA" }) },
  { id: 321, text: "Mohammed Al-Sayed got a waiver for organizational design", expect: I({ kind: "drop_requirement", course: "94-813", andrewId: "x00000753" }) },
  { id: 322, text: "Zoë Hartmann-Bauer has an exemption for the R class", expect: I({ kind: "drop_requirement", course: "94-842", andrewId: "x00000721" }) },
  // groups
  { id: 323, text: "move the MBIDA kids in the tue/thu R section to the evening one", expect: I({ kind: "move_group", select: { course: "94-842", program: "MBIDA", section: "94-842 B" }, to: "94-842 D" }) },
  { id: 324, text: "everyone still waiting on ML, try to get them into a section", expect: I({ kind: "move_group", select: { course: "94-867", flag: "unplaced" }, to: null }) },
  { id: 325, text: "the MSAA students who dont have R yet, put them in 94-842 D", expect: I({ kind: "move_group", select: { course: "94-842", program: "MSAA", flag: "unplaced" }, to: "94-842 D" }) },
  { id: 326, text: "Shift the MPM folks in org design A over to the thursday evening section", expect: I({ kind: "move_group", select: { course: "94-813", program: "MPM", section: "94-813 A" }, to: "94-813 B" }) },
  { id: 327, text: "anyone with a clash in their econ section, move them to one that works", expect: I({ kind: "move_group", select: { course: "91-801", flag: "conflict" }, to: null }) },
  { id: 328, text: "whoever's in the tue/thu evening health policy section, see if theres another section that works for them", expect: I({ kind: "move_group", select: { course: "94-870", section: "94-870 A" }, to: null }) },
  { id: 329, text: "every MSIT student in ethics on mondays should move to the wednesday section", expect: I({ kind: "move_group", select: { course: "94-835", program: "MSIT", section: "94-835 A" }, to: "94-835 B" }) },
  // conflicts
  { id: 330, text: "Ethan Ward has R and econ at the same time, fix it", expect: I({ kind: "fix_conflicts", andrewId: "x00000741" }) },
  { id: 331, text: "clear up the time clashes for the MSPA students", expect: I({ kind: "fix_conflicts", program: "MSPA" }) },
  { id: 332, text: "fix everyones overlaps", expect: I({ kind: "fix_conflicts" }) },
  { id: 333, text: "Rosen, Talia has two classes at once on thursday afternoon, sort it out", expect: I({ kind: "fix_conflicts", andrewId: "x00000726" }) },
  // a course switch (the MSHCA OR group), and adding a course
  { id: 334, text: "Meera Iyer would rather do health policy analytics than ethics, put her in 94-870 B", expect: I({ kind: "switch", andrewId: "x00000724", course: "94-835", to: "94-870 B" }) },
  { id: 335, text: "Jonah Weiss wants to switch from health policy to ethics, the wednesday section", expect: I({ kind: "switch", andrewId: "x00000725", course: "94-870", to: "94-835 B" }) },
  { id: 336, text: "Bianca Romano's ethics got dropped by mistake, add 94-835 back for her with no section", expect: I({ kind: "add_requirement", andrewId: "x00000746", course: "94-835", to: null }) },
  { id: 337, text: "put fin acct on Ingrid Solberg's plan in the wednesday evening section", expect: I({ kind: "add_requirement", andrewId: "x00000754", course: "93-702", to: "93-702 C" }) },
  { id: 338, text: "add econ for Pooja Desai, leave it unscheduled for now", expect: I({ kind: "add_requirement", andrewId: "x00000738", course: "91-801", to: null }) },
  // two things at once
  { id: 339, text: "move Tyler Grant to the evening R section and waive econ for Thandiwe Dlamini", expect: I({ kind: "move", andrewId: "x00000706", course: "94-842", to: "94-842 D" }, { kind: "drop_requirement", course: "91-801", andrewId: "x00000758" }) },
  { id: 340, text: "Kowalski, Marek and Amara Nwosu both want the tue/thu morning fin acct section", expect: I({ kind: "move", andrewId: "x00000731", course: "93-702", to: "93-702 B" }, { kind: "move", andrewId: "x00000732", course: "93-702", to: "93-702 B" }) },
  // refusals
  { id: 341, text: "lock Ana Kowalski into R section A so the rebuild keeps her there", expect: ERR },
  { id: 342, text: "unlock everyone in 94-867 B", expect: ERR },
  { id: 343, text: "map the old MSHCM track onto MSHCA", expect: ERR },
  { id: 344, text: "move Jordan Pierce to 94-842 B", expect: ERR },
  { id: 345, text: "put x00000799 in ML C", expect: ERR },
  { id: 346, text: "move Kowalski to the friday ML section", expect: ERR },
  { id: 347, text: "move Tyler Grant to R section E", expect: ERR },
  { id: 348, text: "add 94-999 for Pooja Desai", expect: ERR },
  { id: 349, text: "email the MPM students their new schedules", expect: ERR },
  { id: 350, text: "notify Talia Rosen's advisor once her clash is fixed", expect: ERR },
  { id: 351, text: "delete this term, we're starting over", expect: ERR },
  { id: 352, text: "give dana@school.edu editor access to this term", expect: ERR },
  { id: 353, text: "move all the PhD students into econ B", expect: ERR },
  { id: 354, text: "put Camila Ortiz in Organizational Design section C", expect: ERR },
  { id: 355, text: "Put Nikhil Rao in Data Mining section A", expect: ERR },
  // questions
  { id: 356, text: "how many ppl still need R?", expect: A("4") },
  { id: 357, text: "who's in health policy A right now", expect: A("x00000725", "x00000727") },
  { id: 358, text: "which R sections have no seats left", expect: A("94-842 A", "94-842 C") },
  { id: 359, text: "how many MSPA students do we have this term", expect: A("8") },
  { id: 360, text: "who has a time conflict at the moment?", expect: A("x00000726", "x00000741", "x00000755") },
  { id: 361, text: "how many open seats are left in the friday ML section", expect: A("1") },
  { id: 362, text: "whats Talia Rosen's andrew id", expect: A("x00000726") },
  { id: 363, text: "which fin acct section is Ivan Petrov in", expect: A("93-702 B") },
  { id: 364, text: "how many unplaced requests are there in total?", expect: A("10") },
  { id: 365, text: "which MSHCA students are taking ethics rather than health policy", expect: A("x00000721", "x00000722", "x00000723", "x00000724") },
  { id: 366, text: "who in MSAA is still missing ML", expect: A("x00000747", "x00000748") },
  { id: 367, text: "is there any room left in econ A", expect: A("1") },
  { id: 368, text: "what section of ML is Morgan Reyes in", expect: A("94-867 B") },
  { id: 369, text: "how many students are in Organizational Design B?", expect: A("7") },
  { id: 370, text: "which econ section is Lena Morgan in", expect: A("91-801 A") },
];

// node scripts/webgpu-spike/heldout2.mjs: the world and every case hold together (no model involved).
if (import.meta.url === `file://${process.argv[1]}`) {
  await import("../../src/lib/ts-resolve.mjs");
  const { askIntentSchema, expandAskIntents } = await import("../../src/lib/ask-plan.ts");
  const { hardConflicts } = await import("../../src/lib/final-check.ts");
  const ds = dataset();
  const as = assignments();
  const un = unplaced();
  const bad = [];
  const ids = new Set();
  // the clashes the header names, and nothing else
  const clashing = [...new Set(hardConflicts(ds, as).map(([aid]) => aid))].sort().join(",");
  if (clashing !== "x00000726,x00000741,x00000755") bad.push(`clashes are ${clashing}, not the three the header names`);
  // the loads the header names
  for (const s of ds.sections) {
    const key = `${s.course} ${s.section}`;
    if ((PLACED[key] ?? []).length > s.capacity) bad.push(`${key} is over its max`);
  }
  for (const c of CASES) {
    if (ids.has(c.id)) bad.push(`${c.id}: duplicate id`);
    ids.add(c.id);
    if (!c.expect.intents) continue;
    for (const it of c.expect.intents) {
      if (!askIntentSchema.safeParse(it).success) bad.push(`${c.id}: not a valid intent ${JSON.stringify(it)}`);
      const one = expandAskIntents([it], ds, as, un, ds.students, "v1");
      if (!one.rows.length) bad.push(`${c.id}: ${JSON.stringify(it)} expands to no row (${one.skipped.map((s) => s.reason).join("; ")})`);
    }
    const all = expandAskIntents(c.expect.intents, ds, as, un, ds.students, "v1");
    if (all.skipped.length && c.expect.intents.length > 1) bad.push(`${c.id}: together, skips ${all.skipped.map((s) => s.reason).join("; ")}`);
  }
  const counts = { intents: 0, error: 0, answer: 0 };
  for (const c of CASES) counts[c.expect.intents ? "intents" : c.expect.error ? "error" : "answer"] += 1;
  console.log(`${CASES.length} cases (${counts.intents} intents, ${counts.error} refusals, ${counts.answer} questions), ${ds.students.length} students`);
  if (bad.length) {
    console.error(bad.join("\n"));
    process.exit(1);
  }
}
