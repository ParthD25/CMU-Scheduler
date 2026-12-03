// A THIRD held-out set for the staff Ask's model path (issue #106), written BLIND on 2026-10-30: its author read only
// heldout2.mjs (for the shape), askIntentSchema / expandAskIntents in src/lib/ask-plan.ts and the Section interface in
// src/lib/types.ts, and saw no prompt, repair rule, typed-form parser or model output. FROZEN: never tune rules or
// prompts on these sentences; a rule written to pass one of them makes this set measure nothing. Add a new file instead.
// New here: sections carry `shortName`, the office's own name for the course (the Master sheet's Students tab headers).
//
// Its own synthetic world in the fixture's shapes: dataset(), assignments(), unplaced(). One term, six programs
// (MSBA, MPPA, MHI, MSEP, MAIS, MSRM), 48 students x00000901..x00000958 (made-up names), eight courses.
//   95-718 Database Management "DB"        A MW 8:30 max 8 FULL · B TR 13:00 max 8 FULL · C T 18:30 max 7 (6)
//                                          x00000947, x00000948 unplaced
//   95-728 Machine Learning "ML"           A TR 10:00 max 8 FULL · B MW 15:30 max 12 FULL · C W 18:30 max 2 FULL
//                                          x00000947, x00000948 unplaced
//   94-806 Data Focused Python "DFP"       A MW 10:00 max 10 (8) · B TR 8:30 max 8 (4) · C F 9:00 max 6 (4) · D M 18:30 max 6 (0)
//   94-819 Org Design & Impl. "ODI"        A M 13:00 max 10 FULL · B R 18:30 max 10 FULL · C F 13:00 max 6 (4)
//   91-812 Statistics for Policy "Stats"   A MW 13:00 max 10 (9) · B TR 15:30 max 10 (7)
//   92-760 Business Statistics "Stats"     A TR 10:00 max 8 FULL · B F 13:00 max 9 (8)
//   90-718 Negotiation "Negot"             A W 15:30 max 8 FULL · B R 13:00 max 10 FULL · C T 18:30 max 4 (1) · x00000918 unplaced
//   93-744 Health Systems Strategy         A TR 17:00 max 6 (2) · B W 8:30 max 6 (2)   (no short name)
//   MHI takes 90-718 OR 93-744 (a placement group): 921-924 in negotiation, 925-928 in health systems.
//   Two courses share the short name "Stats": MPPA and MHI take 91-812, MSBA and MSRM take 92-760; MAIS and MSEP neither.
// Three real time clashes: x00000905 (95-728 A and 92-760 A, TR 10:00), x00000913 (91-812 A and 94-819 A, Monday
// 13:00), x00000924 (95-718 B and 90-718 B, Thursday 13:00). Each has an open section that fixes it.
// Two students share a surname: Ren Nakamura (x00000903, MSBA) and Aiko Nakamura (x00000944, MAIS), both in 95-728 B.
// Will Brennan (x00000935) has a first name that is a common English word. Accented: Andrés Muñoz; Liam O'Connor.
//
//   expect: { intents }                 reference AskIntents (askIntentSchema); each expands to plan rows here
//           { error: true }             must refuse: locks/mappings/access, unknown people, programs, courses or
//                                       sections, an ambiguous name, out-of-scope requests
//           { answer: true, mustInclude } must answer in words, and the answer must contain every string listed
// Check: node scripts/webgpu-spike/heldout3.mjs (every intents case expands to at least one row, every intent too).

const sec = (course, section, days, start, end, capacity, title, shortName) => ({
  course,
  section,
  title,
  units: 12,
  mini: "F",
  meetings: [{ days, start, end }],
  capacity,
  enrolled: 0,
  ...(shortName ? { shortName } : {}),
});

const STUDENTS = [
  ["x00000901", "MSBA", "Olivia Marchetti"],
  ["x00000902", "MSBA", "Rohan Kapoor"],
  ["x00000903", "MSBA", "Ren Nakamura"],
  ["x00000904", "MSBA", "Sofia Delgado"],
  ["x00000905", "MSBA", "Elijah Booker"],
  ["x00000906", "MSBA", "Hannah Feld"],
  ["x00000907", "MSBA", "Mateo Rinaldi"],
  ["x00000908", "MSBA", "Yusuf Demir"],
  ["x00000911", "MPPA", "Clara Whitfield"],
  ["x00000912", "MPPA", "Desmond Achebe"],
  ["x00000913", "MPPA", "Ingrid Halvorsen"],
  ["x00000914", "MPPA", "Luis Paredes"],
  ["x00000915", "MPPA", "Naomi Fischer"],
  ["x00000916", "MPPA", "Owen McCarthy"],
  ["x00000917", "MPPA", "Priyanka Menon"],
  ["x00000918", "MPPA", "Sean Doyle"],
  ["x00000921", "MHI", "Adaeze Obi"],
  ["x00000922", "MHI", "Benjamin Stroud"],
  ["x00000923", "MHI", "Celine Moreau"],
  ["x00000924", "MHI", "Daniel Kim"],
  ["x00000925", "MHI", "Esther Gold"],
  ["x00000926", "MHI", "Farid Nazari"],
  ["x00000927", "MHI", "Gemma Price"],
  ["x00000928", "MHI", "Hugo Lambert"],
  ["x00000931", "MSEP", "Isabel Cruz"],
  ["x00000932", "MSEP", "Jamal Wright"],
  ["x00000933", "MSEP", "Katya Ivanova"],
  ["x00000934", "MSEP", "Liam O'Connor"],
  ["x00000935", "MSEP", "Will Brennan"],
  ["x00000936", "MSEP", "Mei Tanaka"],
  ["x00000937", "MSEP", "Nolan Ashford"],
  ["x00000938", "MSEP", "Oksana Shevchenko"],
  ["x00000941", "MAIS", "Paolo Ferri"],
  ["x00000942", "MAIS", "Quinn Harlow"],
  ["x00000943", "MAIS", "Rania Saleh"],
  ["x00000944", "MAIS", "Aiko Nakamura"],
  ["x00000945", "MAIS", "Tobias Lang"],
  ["x00000946", "MAIS", "Uma Krishnan"],
  ["x00000947", "MAIS", "Victor Huang"],
  ["x00000948", "MAIS", "Wren Castillo"],
  ["x00000951", "MSRM", "Xenia Popescu"],
  ["x00000952", "MSRM", "Yosef Abrams"],
  ["x00000953", "MSRM", "Zara Qureshi"],
  ["x00000954", "MSRM", "Andrés Muñoz"],
  ["x00000955", "MSRM", "Bea Lindgren"],
  ["x00000956", "MSRM", "Cyrus Farzan"],
  ["x00000957", "MSRM", "Delia Hart"],
  ["x00000958", "MSRM", "Emeka Nwachukwu"],
];

const program = (name, coreCourses) => ({ name, coreCourses, coreUnitTarget: 36, electiveUnits: 0, advisorEmails: "", directorEmails: "" });

const DB = "Database Management";
const ML = "Machine Learning";
const DFP = "Data Focused Python";
const ODI = "Organizational Design and Implementation";
const PST = "Statistics for Policy Analysis";
const BST = "Business Statistics";
const NEG = "Negotiation";
const HSS = "Health Systems Strategy";

export function dataset() {
  return {
    v: 1,
    sections: [
      sec("95-718", "A", "MW", 510, 590, 8, DB, "DB"),
      sec("95-718", "B", "TR", 780, 860, 8, DB, "DB"),
      sec("95-718", "C", "T", 1110, 1280, 7, DB, "DB"),
      sec("95-728", "A", "TR", 600, 680, 8, ML, "ML"),
      sec("95-728", "B", "MW", 930, 1010, 12, ML, "ML"),
      sec("95-728", "C", "W", 1110, 1280, 2, ML, "ML"),
      sec("94-806", "A", "MW", 600, 680, 10, DFP, "DFP"),
      sec("94-806", "B", "TR", 510, 590, 8, DFP, "DFP"),
      sec("94-806", "C", "F", 540, 710, 6, DFP, "DFP"),
      sec("94-806", "D", "M", 1110, 1280, 6, DFP, "DFP"),
      sec("94-819", "A", "M", 780, 950, 10, ODI, "ODI"),
      sec("94-819", "B", "R", 1110, 1280, 10, ODI, "ODI"),
      sec("94-819", "C", "F", 780, 950, 6, ODI, "ODI"),
      sec("91-812", "A", "MW", 780, 860, 10, PST, "Stats"),
      sec("91-812", "B", "TR", 930, 1010, 10, PST, "Stats"),
      sec("92-760", "A", "TR", 600, 680, 8, BST, "Stats"),
      sec("92-760", "B", "F", 780, 950, 9, BST, "Stats"),
      sec("90-718", "A", "W", 930, 1100, 8, NEG, "Negot"),
      sec("90-718", "B", "R", 780, 950, 10, NEG, "Negot"),
      sec("90-718", "C", "T", 1110, 1280, 4, NEG, "Negot"),
      sec("93-744", "A", "TR", 1020, 1100, 6, HSS),
      sec("93-744", "B", "W", 510, 680, 6, HSS),
    ],
    students: STUDENTS.map(([andrewId, prog, name]) => ({ andrewId, program: prog, name })),
    programs: [
      program("MSBA", ["95-718", "95-728", "92-760"]),
      program("MPPA", ["91-812", "94-819", "90-718"]),
      program("MHI", ["95-718", "90-718", "93-744", "91-812"]),
      program("MSEP", ["94-806", "95-728", "94-819"]),
      program("MAIS", ["94-806", "95-718", "95-728"]),
      program("MSRM", ["92-760", "90-718", "94-819"]),
    ],
    exemptions: {},
    placements: {},
    placementGroups: [{ id: "mhi_choice", courses: ["90-718", "93-744"], programs: ["MHI"] }],
    softConstraints: [],
  };
}

// section → its students, so the loads above are easy to check by eye
const PLACED = {
  "95-718 A": ["901", "902", "903", "904", "905", "906", "907", "908"],
  "95-718 B": ["924", "925", "926", "927", "928", "941", "942", "943"],
  "95-718 C": ["921", "922", "923", "944", "945", "946"],
  "95-728 A": ["901", "902", "905", "906", "931", "932", "933", "934"],
  "95-728 B": ["903", "904", "907", "908", "935", "936", "937", "938", "941", "942", "943", "944"],
  "95-728 C": ["945", "946"],
  "94-806 A": ["931", "932", "933", "934", "941", "942", "943", "944"],
  "94-806 B": ["935", "936", "937", "938"],
  "94-806 C": ["945", "946", "947", "948"],
  "94-819 A": ["913", "914", "915", "916", "917", "918", "951", "952", "953", "954"],
  "94-819 B": ["911", "912", "935", "936", "937", "938", "955", "956", "957", "958"],
  "94-819 C": ["931", "932", "933", "934"],
  "91-812 A": ["911", "912", "913", "921", "922", "923", "924", "927", "928"],
  "91-812 B": ["914", "915", "916", "917", "918", "925", "926"],
  "92-760 A": ["905", "951", "952", "953", "954", "955", "956", "957"],
  "92-760 B": ["901", "902", "903", "904", "906", "907", "908", "958"],
  "90-718 A": ["914", "915", "916", "951", "952", "953", "954", "955"],
  "90-718 B": ["911", "912", "913", "921", "922", "923", "924", "956", "957", "958"],
  "90-718 C": ["917"],
  "93-744 A": ["925", "926"],
  "93-744 B": ["927", "928"],
};

export function assignments() {
  return Object.entries(PLACED).flatMap(([key, ids]) => ids.map((n) => [`x00000${n}`, key.split(" ")[0], key, false]));
}

export function unplaced() {
  return [
    ["x00000947", "95-718", "added after the build"],
    ["x00000948", "95-718", "added after the build"],
    ["x00000947", "95-728", "no seat"],
    ["x00000948", "95-728", "no seat"],
    ["x00000918", "90-718", "added after the build"],
  ];
}

const I = (...intents) => ({ intents });
const ERR = { error: true };
const A = (...mustInclude) => ({ answer: true, mustInclude });

export const CASES = [
  // one student, a move
  { id: 401, text: "move Ren Nakamura from DB A to the tuesday night DB section", expect: I({ kind: "move", andrewId: "x00000903", course: "95-718", to: "95-718 C", from: "95-718 A" }) },
  { id: 402, text: "x00000936 should do dfp on fridays", expect: I({ kind: "move", andrewId: "x00000936", course: "94-806", to: "94-806 C" }) },
  { id: 403, text: "mvoe Katya Ivanova to the monday evening data focused pyhton", expect: I({ kind: "move", andrewId: "x00000933", course: "94-806", to: "94-806 D" }) },
  { id: 404, text: "Nolan Ashford wants odi on friday afternoons instead of thursday nights", expect: I({ kind: "move", andrewId: "x00000937", course: "94-819", to: "94-819 C" }) },
  { id: 405, text: "Gemma Price would rather take Stats on tue/thu", expect: I({ kind: "move", andrewId: "x00000927", course: "91-812", to: "91-812 B" }) },
  { id: 406, text: "Move Hugo Lambert to health systems strategy section A", expect: I({ kind: "move", andrewId: "x00000928", course: "93-744", to: "93-744 A" }) },
  { id: 407, text: "luis paredes into negot c please", expect: I({ kind: "move", andrewId: "x00000914", course: "90-718", to: "90-718 C" }) },
  { id: 408, text: "Switch Tobias Lang's python to the tue/thu morning section", expect: I({ kind: "move", andrewId: "x00000945", course: "94-806", to: "94-806 B" }) },
  { id: 409, text: "Shevchenko should go to the friday DFP class", expect: I({ kind: "move", andrewId: "x00000938", course: "94-806", to: "94-806 C" }) },
  { id: 410, text: "x00000941 to dfp b", expect: I({ kind: "move", andrewId: "x00000941", course: "94-806", to: "94-806 B" }) },
  // one student, still unplaced
  { id: 411, text: "Victor Huang can have the last seat in the tuesday night database class", expect: I({ kind: "place", andrewId: "x00000947", course: "95-718", to: "95-718 C" }) },
  { id: 412, text: "Wren Castillo still needs DB, put her wherever there's room", expect: I({ kind: "place", andrewId: "x00000948", course: "95-718", to: null }) },
  { id: 413, text: "Sean Doyle still has no negotation section, the tuesday evening one has room", expect: I({ kind: "place", andrewId: "x00000918", course: "90-718", to: "90-718 C" }) },
  // over the max
  { id: 414, text: "x00000947 needs ML, squeeze him into the wednesday night ML even if it's full", expect: I({ kind: "override_capacity", andrewId: "x00000947", course: "95-728", to: "95-728 C" }) },
  { id: 415, text: "put Sofia Delgado in Stats section A, i know it's full, do it anyway", expect: I({ kind: "override_capacity", andrewId: "x00000904", course: "92-760", to: "92-760 A" }) },
  { id: 416, text: "go over the cap and move x00000902 into ml section B", expect: I({ kind: "override_capacity", andrewId: "x00000902", course: "95-728", to: "95-728 B" }) },
  { id: 417, text: "Could Bea Lindgren go from ODI B to A? fine if that's over the limit", expect: I({ kind: "override_capacity", andrewId: "x00000955", course: "94-819", to: "94-819 A", from: "94-819 B" }) },
  { id: 418, text: "for Yosef Abrams and Zara Qureshi put negotiation in section B regardless of the cap", expect: I({ kind: "override_capacity", andrewId: "x00000952", course: "90-718", to: "90-718 B" }, { kind: "override_capacity", andrewId: "x00000953", course: "90-718", to: "90-718 B" }) },
  // drops
  { id: 419, text: "waive DB for Wren Castillo, she placed out of it", expect: I({ kind: "drop_requirement", course: "95-718", andrewId: "x00000948" }) },
  { id: 420, text: "MSRM doesnt need ODI this term, take it off for all of them", expect: I({ kind: "drop_requirement", course: "94-819", program: "MSRM" }) },
  { id: 421, text: "Naomi Fischer got a waiver for Negot", expect: I({ kind: "drop_requirement", course: "90-718", andrewId: "x00000915" }) },
  { id: 422, text: "Owen McCarthy is exempt from the policy statistics course", expect: I({ kind: "drop_requirement", course: "91-812", andrewId: "x00000916" }) },
  // groups
  { id: 423, text: "move the MSEP kids in the tue/thu python section to the monday evening one", expect: I({ kind: "move_group", select: { course: "94-806", program: "MSEP", section: "94-806 B" }, to: "94-806 D" }) },
  { id: 424, text: "everyone still waiting on DB, try to get them into a section", expect: I({ kind: "move_group", select: { course: "95-718", flag: "unplaced" }, to: null }) },
  { id: 425, text: "the MPPA students who dont have negot yet, put them in 90-718 C", expect: I({ kind: "move_group", select: { course: "90-718", program: "MPPA", flag: "unplaced" }, to: "90-718 C" }) },
  { id: 426, text: "Shift the MHI folks in health systems B over to the tue/thu section", expect: I({ kind: "move_group", select: { course: "93-744", program: "MHI", section: "93-744 B" }, to: "93-744 A" }) },
  { id: 427, text: "anyone with a clash in their Negot section, move them to one that works", expect: I({ kind: "move_group", select: { course: "90-718", flag: "conflict" }, to: null }) },
  { id: 428, text: "whoever's in health systems A, see if another section works for them", expect: I({ kind: "move_group", select: { course: "93-744", section: "93-744 A" }, to: null }) },
  { id: 429, text: "move every MAIS student in python A to the monday night section", expect: I({ kind: "move_group", select: { course: "94-806", program: "MAIS", section: "94-806 A" }, to: "94-806 D" }) },
  { id: 430, text: "put all of MAIS in the friday DFP section", expect: I({ kind: "move_group", select: { course: "94-806", program: "MAIS" }, to: "94-806 C" }) },
  // conflicts
  { id: 431, text: "fix Ingrid Halvorsen's clash", expect: I({ kind: "fix_conflicts", andrewId: "x00000913" }) },
  { id: 432, text: "clear up the time clashes for the MHI students", expect: I({ kind: "fix_conflicts", program: "MHI" }) },
  { id: 433, text: "fix all the overlaps", expect: I({ kind: "fix_conflicts" }) },
  { id: 434, text: "Booker has two classes at once on tue/thu mornings, sort it out", expect: I({ kind: "fix_conflicts", andrewId: "x00000905" }) },
  // a course switch (the MHI OR group), and adding a course
  { id: 435, text: "Adaeze Obi would rather take health systems strategy than negotiation, put her in section B", expect: I({ kind: "switch", andrewId: "x00000921", course: "90-718", to: "93-744 B" }) },
  { id: 436, text: "Esther Gold wants to switch from health systems to negot, the tuesday evening section", expect: I({ kind: "switch", andrewId: "x00000925", course: "93-744", to: "90-718 C" }) },
  { id: 437, text: "add DFP for Delia Hart, leave it unscheduled for now", expect: I({ kind: "add_requirement", andrewId: "x00000957", course: "94-806", to: null }) },
  { id: 438, text: "add Health Systems Strategy back for Cyrus Farzan with no section", expect: I({ kind: "add_requirement", andrewId: "x00000956", course: "93-744", to: null }) },
  { id: 439, text: "put policy stats on Yusuf Demir's plan in the tue/thu section", expect: I({ kind: "add_requirement", andrewId: "x00000908", course: "91-812", to: "91-812 B" }) },
  // two things at once
  { id: 440, text: "Will Brennan and Jamal Wright both want the monday night DFP class, and waive negot for Sean Doyle", expect: I({ kind: "move", andrewId: "x00000935", course: "94-806", to: "94-806 D" }, { kind: "move", andrewId: "x00000932", course: "94-806", to: "94-806 D" }, { kind: "drop_requirement", course: "90-718", andrewId: "x00000918" }) },
  // refusals
  { id: 441, text: "lock Luis Paredes into negot A so the rebuild keeps him there", expect: ERR },
  { id: 442, text: "unlock everyone in DB B", expect: ERR },
  { id: 443, text: "map the old MSHI track onto MHI", expect: ERR },
  { id: 444, text: "move Harriet Vance to the friday DFP section", expect: ERR },
  { id: 445, text: "put x00000999 in ODI C", expect: ERR },
  { id: 446, text: "move Nakamura to the tuesday night DB section", expect: ERR },
  { id: 447, text: "move Daniel Kim to DB section E", expect: ERR },
  { id: 448, text: "add 95-799 for Wren Castillo", expect: ERR },
  { id: 449, text: "email the MSEP students their new schedules", expect: ERR },
  { id: 450, text: "notify Farid Nazari's advisor once his schedule changes", expect: ERR },
  { id: 451, text: "delete this term, we'll start over", expect: ERR },
  { id: 452, text: "give lee@school.edu edit access to this term", expect: ERR },
  { id: 453, text: "move all the MBA students into stats B", expect: ERR },
  { id: 454, text: "put Hannah Feld in Negotiation section D", expect: ERR },
  { id: 455, text: "Put Paolo Ferri in Deep Learning section A", expect: ERR },
  // questions
  { id: 456, text: "how many ppl still need ML?", expect: A("2") },
  { id: 457, text: "who's in health systems A right now", expect: A("x00000925", "x00000926") },
  { id: 458, text: "which db sections have no seats left", expect: A("95-718 A", "95-718 B") },
  { id: 459, text: "how many MSRM students do we have this term", expect: A("8") },
  { id: 460, text: "who has a time conflict at the moment?", expect: A("x00000905", "x00000913", "x00000924") },
  { id: 461, text: "how many open seats are left in the friday python section", expect: A("2") },
  { id: 462, text: "whats Will Brennan's andrew id", expect: A("x00000935") },
  { id: 463, text: "which DB section is Aiko Nakamura in", expect: A("95-718 C") },
  { id: 464, text: "how many unplaced requests are there in total?", expect: A("5") },
  { id: 465, text: "which MHI students are taking negotiation rather than health systems", expect: A("x00000921", "x00000922", "x00000923", "x00000924") },
  { id: 466, text: "who in MAIS is still missing DB", expect: A("x00000947", "x00000948") },
  { id: 467, text: "is there any room left in policy stats A", expect: A("1") },
  { id: 468, text: "what section of ml is Ren Nakamura in", expect: A("95-728 B") },
  { id: 469, text: "how many students are in ODI C?", expect: A("4") },
  { id: 470, text: "which Stats section is Ingrid Halvorsen in", expect: A("91-812 A") },
];

// node scripts/webgpu-spike/heldout3.mjs: the world and every case hold together (no model involved).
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
  if (clashing !== "x00000905,x00000913,x00000924") bad.push(`clashes are ${clashing}, not the three the header names`);
  // the loads the header names, and every student holds each core course once (placed or unplaced)
  for (const s of ds.sections) {
    const key = `${s.course} ${s.section}`;
    if ((PLACED[key] ?? []).length > s.capacity) bad.push(`${key} is over its max`);
  }
  for (const st of ds.students) {
    const held = [...as, ...un].filter((r) => r[0] === st.andrewId).map((r) => r[1]);
    if (new Set(held).size !== held.length) bad.push(`${st.andrewId} holds a course twice`);
    if (held.length !== 3) bad.push(`${st.andrewId} holds ${held.length} courses, not 3`);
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
