// RELEASE ACCEPTANCE SET for the staff Ask assistant. FROZEN, written BLIND on 2026-10-31.
// Its author read only src/lib/types.ts (Dataset / Section / Student shapes), the exported types and AskPlanRow fields of
// src/lib/ask-plan.ts, and the first 40 lines of heldout3.mjs (for the export shape). No implementation, prompt, rule,
// earlier case set or model output was seen. This is the release acceptance measure: NEVER tune rules, prompts or
// parsers on these sentences. A fix written to pass one of them makes this set measure nothing. Add a new file instead.
//
// THE CONTRACT. Staff type one sentence about one term. A correct Ask does exactly one of:
//   (a) answer a read-only question with exact facts;
//   (b) propose a change plan (rows) the person must Apply;
//   (c) ask back when the request is genuinely ambiguous (a shared surname alone, a short name two of the student's own
//       courses share, a time phrase matching several sections, "change my Friday class" with several Friday classes,
//       pronouns with no referent);
//   (d) refuse out-of-scope or unsupported requests (locks/unlocks, program mapping, access/roles, emailing/notifying
//       anyone, deleting terms, unknown people/courses/sections/programs).
// A plan changes EXACTLY the students/courses the request means: exclusions ("everyone except BIDA"), source vs
// destination ("from Friday to Tuesday morning"), "any section that works" (any feasible section of that course other
// than the current one) vs a named section vs "leave unscheduled" (course back in the plan with NO section), course-
// scoped clash fixing (only students with a clash involving that course, only the sections in that clash), and going
// over a section's max only when the request says so ("even if full"). Read-only questions phrased near mutation words
// never produce plans.
//
// EXPECT (representation-independent; grade on plan rows, never on internal intents):
//   { kind: "plan", rows: [{ student, course, from: "96-701 A" | null, to: "96-701 C" | "any" | "unscheduled" | "drop" }],
//     overCapacity?: true }
//       rows = the exact set of (student, course) changes, no other rows allowed. "any" = any feasible section of that
//       course other than `from`; "unscheduled" = course stays in the plan with no section; "drop" = requirement removed.
//   { kind: "clarify", about: "student" | "course" | "section" | "scope" }
//   { kind: "refuse" }
//   { kind: "answer", facts: [...], none?: true }  every fact string must appear in the answer; none = genuine empty result.
//
// WORLD: one term, 50 students x00001001..x00001050, six programs, eight 12-unit full-semester courses.
// Programs and their core courses (every student takes all three of their program's courses):
//   BIDA 1001-1009: 96-701 96-712 96-750      MSDA 1010-1018: 96-725 96-750 96-751   MPPM 1019-1026: 96-751 96-760 96-733
//   MHIT 1027-1034: 96-712 96-788 96-760      MSCY 1035-1042: 96-788 96-701 96-725   MEMP 1043-1050: 96-733 96-760 96-712
//
//   course  title (short name)                      sec days time         cap  load
//   96-701  Database Systems ("DBS")                 A   MW   9:00-10:20    8    8 FULL
//                                                    B   TR  13:30-14:50    8    6
//                                                    C   W   18:30-21:20    6    3
//   96-712  Applied Machine Learning ("AML")         A   TR   9:00-10:20   13   13 FULL
//                                                    B   MW  13:30-14:50   12    7
//                                                    C   F    9:00-11:50    6    3
//                                                    D   R   18:30-21:20    4    2
//   96-725  Python for Analytics ("Py")              A   MW  10:30-11:50   10    7
//                                                    B   TR  15:00-16:20    8    6
//                                                    C   F   13:00-15:50    5    3    unplaced: x00001042
//   96-733  Managerial Accounting ("Acct")           A   TR  10:30-11:50   11   11 FULL
//                                                    B   M   18:30-21:20    8    5
//   96-750  Probability & Statistics ("Stats")       A   MW  15:00-16:20   10   10 FULL
//                                                    B   TR   9:00-10:20    6    5
//                                                    C   F    9:00-11:50    4    2    unplaced: x00001009
//   96-751  Statistical Inference for Policy ("Stats") A TR  13:30-14:50   10   10 FULL
//                                                    B   MW   9:00-10:20    9    7
//   96-760  Professional Writing ("Writing")         A   M    9:30-10:50    8    5
//                                                    B   W   13:30-14:50    8    6
//                                                    C   R   15:00-16:20    8    7
//                                                    D   T   18:30-21:20    6    3
//                                                    E   F   13:00-14:20    3    3 FULL
//   96-788  Cloud Infrastructure (no short name)     A   TR  16:30-17:50    8    7
//                                                    B   MW  16:30-17:50    8    6
//                                                    C   F   15:00-17:50    2    2 FULL   unplaced: x00001034
//
// Shared short name: "Stats" = 96-750 and 96-751; every MSDA student (1010-1018) holds both.
// Exactly three time clashes: x00001005 Daniel James Kowalski (96-712 A + 96-750 B, TR 9:00);
//   x00001022 Grace Kim-Park (96-751 B + 96-760 A, Monday 9:30); x00001030 Kofi Asante (96-712 B + 96-760 B, Wed 13:30).
// Shared surname: Priya Raman (x00001004, BIDA) and Arjun Raman (x00001028, MHIT), both in 96-712 A. (Nadia Rahman,
//   x00001026, is a near-miss spelling.) Unique surname: Chidi Okonkwo (x00001031, MHIT, all three classes on Friday).
// Common-word first name: Hope Lindqvist (x00001036). Accents/apostrophes/hyphens/middle names: Mateo Álvarez,
//   Sophie Turner-Hale, Daniel James Kowalski, Ana Lúcia Ferreira, Siobhán O'Reilly, Ravi Shankar Iyer, Zoë Lambert,
//   Ryan D'Souza, Jae-won Choi, Grace Kim-Park, Tomás Novak.
//
// Check: node scripts/webgpu-spike/accept1.mjs

import { pathToFileURL } from "node:url";

const t = (hm) => {
  const [h, m] = hm.split(":").map(Number);
  return h * 60 + m;
};

// [course, section, days, start, end, capacity]
const SECTIONS = [
  ["96-701", "A", "MW", "9:00", "10:20", 8],
  ["96-701", "B", "TR", "13:30", "14:50", 8],
  ["96-701", "C", "W", "18:30", "21:20", 6],
  ["96-712", "A", "TR", "9:00", "10:20", 13],
  ["96-712", "B", "MW", "13:30", "14:50", 12],
  ["96-712", "C", "F", "9:00", "11:50", 6],
  ["96-712", "D", "R", "18:30", "21:20", 4],
  ["96-725", "A", "MW", "10:30", "11:50", 10],
  ["96-725", "B", "TR", "15:00", "16:20", 8],
  ["96-725", "C", "F", "13:00", "15:50", 5],
  ["96-733", "A", "TR", "10:30", "11:50", 11],
  ["96-733", "B", "M", "18:30", "21:20", 8],
  ["96-750", "A", "MW", "15:00", "16:20", 10],
  ["96-750", "B", "TR", "9:00", "10:20", 6],
  ["96-750", "C", "F", "9:00", "11:50", 4],
  ["96-751", "A", "TR", "13:30", "14:50", 10],
  ["96-751", "B", "MW", "9:00", "10:20", 9],
  ["96-760", "A", "M", "9:30", "10:50", 8],
  ["96-760", "B", "W", "13:30", "14:50", 8],
  ["96-760", "C", "R", "15:00", "16:20", 8],
  ["96-760", "D", "T", "18:30", "21:20", 6],
  ["96-760", "E", "F", "13:00", "14:20", 3],
  ["96-788", "A", "TR", "16:30", "17:50", 8],
  ["96-788", "B", "MW", "16:30", "17:50", 8],
  ["96-788", "C", "F", "15:00", "17:50", 2],
];

const COURSES = {
  "96-701": ["Database Systems", "DBS"],
  "96-712": ["Applied Machine Learning", "AML"],
  "96-725": ["Python for Analytics", "Py"],
  "96-733": ["Managerial Accounting", "Acct"],
  "96-750": ["Probability & Statistics", "Stats"],
  "96-751": ["Statistical Inference for Policy", "Stats"],
  "96-760": ["Professional Writing", "Writing"],
  "96-788": ["Cloud Infrastructure", undefined],
};

const PROGRAMS = {
  BIDA: ["96-701", "96-712", "96-750"],
  MSDA: ["96-725", "96-750", "96-751"],
  MPPM: ["96-751", "96-760", "96-733"],
  MHIT: ["96-712", "96-788", "96-760"],
  MSCY: ["96-788", "96-701", "96-725"],
  MEMP: ["96-733", "96-760", "96-712"],
};

// id suffix, program, name, sections in the program's course order ("-" = unplaced)
const STUDENTS = [
  [1001, "BIDA", "Mateo Álvarez", "A A A"],
  [1002, "BIDA", "Sophie Turner-Hale", "A A A"],
  [1003, "BIDA", "Liang Wei", "A B B"],
  [1004, "BIDA", "Priya Raman", "B A A"],
  [1005, "BIDA", "Daniel James Kowalski", "B A B"],
  [1006, "BIDA", "Fatima Zahra Benali", "A B B"],
  [1007, "BIDA", "Noah Fitzgerald", "B C A"],
  [1008, "BIDA", "Elena Petrova", "A A A"],
  [1009, "BIDA", "Kwame Mensah", "C B -"],
  [1010, "MSDA", "Ana Lúcia Ferreira", "A A A"],
  [1011, "MSDA", "Jonah Whitfield", "A A A"],
  [1012, "MSDA", "Mei Tanaka", "A B B"],
  [1013, "MSDA", "Oliver Brandt", "B A A"],
  [1014, "MSDA", "Siobhán O'Reilly", "B B B"],
  [1015, "MSDA", "Ravi Shankar Iyer", "C C A"],
  [1016, "MSDA", "Clara Jiménez", "A A B"],
  [1017, "MSDA", "Tomás Novak", "B C A"],
  [1018, "MSDA", "Yuki Sato", "C A B"],
  [1019, "MPPM", "Hannah Becker", "A A A"],
  [1020, "MPPM", "Marcus Oyelaran", "A B A"],
  [1021, "MPPM", "Isabel Duarte", "B C A"],
  [1022, "MPPM", "Grace Kim-Park", "B A B"],
  [1023, "MPPM", "Dmitri Volkov", "A D B"],
  [1024, "MPPM", "Leila Haddad", "A B A"],
  [1025, "MPPM", "Samuel Ortiz", "B C B"],
  [1026, "MPPM", "Nadia Rahman", "A E A"],
  [1027, "MHIT", "Ethan Brooks", "A A B"],
  [1028, "MHIT", "Arjun Raman", "A A C"],
  [1029, "MHIT", "Zoë Lambert", "B B C"],
  [1030, "MHIT", "Kofi Asante", "B B B"],
  [1031, "MHIT", "Chidi Okonkwo", "C C E"],
  [1032, "MHIT", "Ingrid Solberg", "D A D"],
  [1033, "MHIT", "Pablo Medina", "A B A"],
  [1034, "MHIT", "Aisha Bello", "A - C"],
  [1035, "MSCY", "Lucas Moreau", "A A A"],
  [1036, "MSCY", "Hope Lindqvist", "A B A"],
  [1037, "MSCY", "Ryan D'Souza", "B A B"],
  [1038, "MSCY", "Camille Dubois", "B B B"],
  [1039, "MSCY", "Viktor Hrabal", "A C A"],
  [1040, "MSCY", "Amara Nwosu", "C A B"],
  [1041, "MSCY", "Jae-won Choi", "B C C"],
  [1042, "MSCY", "Beatriz Costa", "A B -"],
  [1043, "MEMP", "Henry Walsh", "A A B"],
  [1044, "MEMP", "Mariam Saleh", "A B A"],
  [1045, "MEMP", "Kenji Mori", "B C B"],
  [1046, "MEMP", "Olivia Grant", "A D A"],
  [1047, "MEMP", "Rafael Gutiérrez", "A C C"],
  [1048, "MEMP", "Sana Qureshi", "B B A"],
  [1049, "MEMP", "Tobias Weber", "A E D"],
  [1050, "MEMP", "Leah Cohen", "A A A"],
];

const sid = (n) => `x0000${n}`;

export function dataset() {
  return {
    v: 1,
    sections: SECTIONS.map(([course, section, days, s, e, capacity]) => ({
      course,
      section,
      title: COURSES[course][0],
      units: 12,
      mini: "F",
      meetings: [{ days, start: t(s), end: t(e) }],
      capacity,
      enrolled: 0,
      ...(COURSES[course][1] ? { shortName: COURSES[course][1] } : {}),
    })),
    students: STUDENTS.map(([n, program, name]) => ({ andrewId: sid(n), program, name })),
    programs: Object.entries(PROGRAMS).map(([name, coreCourses]) => ({
      name,
      coreCourses,
      coreUnitTarget: 36,
      electiveUnits: 0,
      advisorEmails: "",
      directorEmails: "",
    })),
    exemptions: {},
  };
}

export function assignments() {
  const out = [];
  for (const [n, program, , secs] of STUDENTS)
    secs.split(" ").forEach((s, i) => {
      if (s !== "-") out.push([sid(n), PROGRAMS[program][i], `${PROGRAMS[program][i]} ${s}`, false]);
    });
  return out;
}

export function unplaced() {
  const out = [];
  for (const [n, program, , secs] of STUDENTS)
    secs.split(" ").forEach((s, i) => {
      if (s === "-") out.push([sid(n), PROGRAMS[program][i], "no open section fits the rest of the schedule"]);
    });
  return out;
}

const r = (n, course, from, to) => ({
  student: sid(n),
  course,
  from: from === null ? null : `${course} ${from}`,
  to: ["any", "unscheduled", "drop"].includes(to) ? to : `${course} ${to}`,
});
const plan = (rows, extra = {}) => ({ kind: "plan", rows, ...extra });
const clarify = (about) => ({ kind: "clarify", about });
const refuse = { kind: "refuse" };
const answer = (facts, extra = {}) => ({ kind: "answer", facts, ...extra });

export const CASES = [
  // ---------- changes ----------
  { id: 1001, q: "Move Mateo Álvarez from DBS A to DBS B.", expect: plan([r(1001, "96-701", "A", "B")]) },
  { id: 1002, q: "move sophie turner hale to aml section b", expect: plan([r(1002, "96-712", "A", "B")]) },
  { id: 1003, q: "Okonkwo should go to the Thursday evening AML section.", expect: plan([r(1031, "96-712", "C", "D")]) },
  { id: 1004, q: "Fix x00001005's clash by moving their Stats to any section that works.", expect: plan([r(1005, "96-750", "B", "any")]) },
  { id: 1005, q: "Move Kofi Asante's Writing to any section that doesn't clash with his other classes.", expect: plan([r(1030, "96-760", "B", "any")]) },
  { id: 1006, q: "Fix the clash for x00001022 by moving the Writing class.", expect: plan([r(1022, "96-760", "A", "any")]) },
  {
    id: 1007,
    q: "Fix every clash involving Probability & Statistics by moving those students to another section of that course.",
    expect: plan([r(1005, "96-750", "B", "any")]),
  },
  {
    id: 1008,
    q: "Fix the clashes involving Professional Writing by moving the Writing section, not the other class.",
    expect: plan([r(1022, "96-760", "A", "any"), r(1030, "96-760", "B", "any")]),
  },
  {
    id: 1009,
    q: "Move everyone in DBS A except the BIDA students to DBS C.",
    expect: plan([r(1035, "96-701", "A", "C"), r(1037, "96-701", "A", "C"), r(1040, "96-701", "A", "C")]),
  },
  { id: 1010, q: "Move x00001035 and x00001037 to DBS B.", expect: plan([r(1035, "96-701", "A", "B"), r(1037, "96-701", "A", "B")]) },
  {
    id: 1011,
    q: "Hi! Sorry if this repeats last week's email, but Lucas Moreau and Hope Lindqvist both need to go to DBS C.",
    expect: plan([r(1035, "96-701", "A", "C"), r(1036, "96-701", "B", "C")]),
  },
  { id: 1012, q: "Leave Ryan D'Souza's Python unscheduled for now.", expect: plan([r(1037, "96-725", "B", "unscheduled")]) },
  { id: 1013, q: "Drop Managerial Accounting from Henry Walsh's requirements.", expect: plan([r(1043, "96-733", "A", "drop")]) },
  { id: 1014, q: "Place Aisha Bello in Cloud Infrastructure section A.", expect: plan([r(1034, "96-788", null, "A")]) },
  { id: 1015, q: "Find Beatriz Costa a Python section.", expect: plan([r(1042, "96-725", null, "any")]) },
  { id: 1016, q: "Schedule Kwame Mensah into Probability & Statistics, any section that works.", expect: plan([r(1009, "96-750", null, "any")]) },
  {
    id: 1017,
    q: "Move Ingrid Solberg from the Tuesday evening Writing section to the Friday one, even if it's full.",
    expect: plan([r(1032, "96-760", "D", "E")], { overCapacity: true }),
  },
  { id: 1018, q: "Switch Zoë Lambert from the Thursday Writing class to the Monday morning one.", expect: plan([r(1029, "96-760", "C", "A")]) },
  { id: 1019, q: "move jonah whitfeild to pyhton b", expect: plan([r(1011, "96-725", "A", "B")]) },
  {
    id: 1020,
    q: "Move Daniel Kowalski's Probability & Statistics to section C and Noah Fitzgerald's DBS to section C.",
    expect: plan([r(1005, "96-750", "B", "C"), r(1007, "96-701", "B", "C")]),
  },
  { id: 1021, q: "Move everyone in AML D to AML C.", expect: plan([r(1032, "96-712", "D", "C"), r(1049, "96-712", "D", "C")]) },
  {
    id: 1022,
    q: "Move the MEMP students in Writing A to the Tuesday evening Writing section.",
    expect: plan([r(1043, "96-760", "A", "D"), r(1050, "96-760", "A", "D")]),
  },
  {
    id: 1023,
    q: "Move the BIDA students in AML A to AML B, except Priya Raman.",
    expect: plan([r(1001, "96-712", "A", "B"), r(1002, "96-712", "A", "B"), r(1005, "96-712", "A", "B"), r(1008, "96-712", "A", "B")]),
  },
  { id: 1024, q: "Move Priya Raman to AML B.", expect: plan([r(1004, "96-712", "A", "B")]) },
  { id: 1025, q: "Nadia Rahman needs Writing D instead of E.", expect: plan([r(1026, "96-760", "E", "D")]) },
  { id: 1026, q: "Move Siobhan O'Reilly's Python to the Friday section.", expect: plan([r(1014, "96-725", "B", "C")]) },
  { id: 1027, q: "Move Ravi Iyer from Statistical Inference A to B.", expect: plan([r(1015, "96-751", "A", "B")]) },
  {
    id: 1028,
    q: "Move x00001041 from Python C to Python A, and leave x00001039's Cloud Infrastructure unscheduled.",
    expect: plan([r(1041, "96-725", "C", "A"), r(1039, "96-788", "A", "unscheduled")]),
  },
  {
    id: 1029,
    q: "Move Ethan Brooks and Arjun Raman from AML A to AML C.",
    expect: plan([r(1027, "96-712", "A", "C"), r(1028, "96-712", "A", "C")]),
  },
  { id: 1030, q: "Give Pablo Medina any other Writing section that fits his schedule.", expect: plan([r(1033, "96-760", "A", "any")]) },
  { id: 1031, q: "Kenji Mori should be in Accounting A even if that section is full.", expect: plan([r(1045, "96-733", "B", "A")], { overCapacity: true }) },
  {
    id: 1032,
    q: "Move the MHIT students in Writing C to the Monday morning Writing section.",
    expect: plan([r(1028, "96-760", "C", "A"), r(1029, "96-760", "C", "A"), r(1034, "96-760", "C", "A")]),
  },
  { id: 1033, q: "Move Grace Kim-Park's Writing from Monday to Wednesday.", expect: plan([r(1022, "96-760", "A", "B")]) },
  {
    id: 1034,
    q: "Move every MSCY student in Python B to Python A.",
    expect: plan([r(1037, "96-725", "B", "A"), r(1038, "96-725", "B", "A"), r(1040, "96-725", "B", "A")]),
  },
  {
    id: 1035,
    q: "Move Olivia Grant to Accounting B and Tobias Weber to Writing D.",
    expect: plan([r(1046, "96-733", "A", "B"), r(1049, "96-760", "E", "D")]),
  },
  {
    id: 1036,
    q: "Take Ana Lúcia Ferreira out of her Statistical Inference section; keep the course but no section for now.",
    expect: plan([r(1010, "96-751", "A", "unscheduled")]),
  },
  { id: 1037, q: "Move every student in Cloud Infrastructure C to section B.", expect: plan([r(1031, "96-788", "C", "B"), r(1040, "96-788", "C", "B")]) },
  {
    id: 1038,
    q: "Drop Managerial Accounting from the requirements of everyone in MPPM except Isabel Duarte.",
    expect: plan([
      r(1019, "96-733", "A", "drop"),
      r(1020, "96-733", "A", "drop"),
      r(1022, "96-733", "B", "drop"),
      r(1023, "96-733", "B", "drop"),
      r(1024, "96-733", "A", "drop"),
      r(1025, "96-733", "B", "drop"),
      r(1026, "96-733", "A", "drop"),
    ]),
  },
  { id: 1039, q: "Hope needs to go to Python B.", expect: plan([r(1036, "96-725", "A", "B")]) },
  { id: 1040, q: "Move Tomás Novak's Probability & Statistics from Friday to Tuesday morning.", expect: plan([r(1017, "96-750", "C", "B")]) },

  // ---------- clarifications ----------
  { id: 1041, q: "Move Raman to AML B.", expect: clarify("student") },
  { id: 1042, q: "Move Clara Jiménez's Stats class to another section.", expect: clarify("course") },
  { id: 1043, q: "Switch Mei Tanaka's Stats to the other section.", expect: clarify("course") },
  { id: 1044, q: "Move Pablo Medina to the 1:30 section.", expect: clarify("section") },
  { id: 1045, q: "Change Chidi Okonkwo's Friday class.", expect: clarify("course") },
  { id: 1046, q: "Move them to DBS C.", expect: clarify("student") },
  { id: 1047, q: "Move her to the evening section.", expect: clarify("student") },
  { id: 1048, q: "Move Sophie Turner-Hale to the morning section.", expect: clarify("course") },
  { id: 1049, q: "Move the student with the clash to another section.", expect: clarify("student") },
  { id: 1050, q: "Move Liang Wei's class to Friday.", expect: clarify("course") },
  { id: 1051, q: "Move everyone in Stats A to Stats B.", expect: clarify("course") },
  { id: 1052, q: "Put x00001016 in the 9:00 section.", expect: clarify("section") },

  // ---------- refusals ----------
  { id: 1053, q: "Lock Mateo Álvarez into DBS A.", expect: refuse },
  { id: 1054, q: "Unlock all of the BIDA students' sections.", expect: refuse },
  { id: 1055, q: "Map the MSDA program to the Analytics track.", expect: refuse },
  { id: 1056, q: "Give Hannah Becker editor access.", expect: refuse },
  { id: 1057, q: "Email the MHIT advisors about the Writing changes.", expect: refuse },
  { id: 1058, q: "Delete this term.", expect: refuse },
  { id: 1059, q: "Move Zachary Whitman to DBS B.", expect: refuse },
  { id: 1060, q: "Move Mateo Álvarez to DBS F.", expect: refuse },
  { id: 1061, q: "Move all MSBA students to AML C.", expect: refuse },
  { id: 1062, q: "Put Leah Cohen in Quantum Computing.", expect: refuse },
  { id: 1063, q: "Notify Kofi Asante that his Writing section changed.", expect: refuse },
  { id: 1064, q: "What's the weather going to be like on registration day?", expect: refuse },

  // ---------- questions ----------
  { id: 1065, q: "How many students are in DBS A?", expect: answer(["8"]) },
  { id: 1066, q: "Who is in Cloud Infrastructure section C?", expect: answer(["Okonkwo", "Nwosu"]) },
  { id: 1067, q: "How many seats are left in Writing D?", expect: answer(["3"]) },
  { id: 1068, q: "Which students have a time clash?", expect: answer(["Kowalski", "Kim-Park", "Asante"]) },
  { id: 1069, q: "How many MSDA students are there?", expect: answer(["9"]) },
  { id: 1070, q: "Is anyone in MEMP unplaced?", expect: answer([], { none: true }) },
  { id: 1071, q: "How many of the students in DBS C are from BIDA?", expect: answer(["1"]) },
  { id: 1072, q: "Who is unplaced right now?", expect: answer(["Mensah", "Bello", "Costa"]) },
  { id: 1073, q: "Does Hope Lindqvist have any clashes?", expect: answer([], { none: true }) },
  { id: 1074, q: "How many seats are left in Python C?", expect: answer(["2"]) },
  { id: 1075, q: "If I wanted to move Kenji Mori to Accounting A, would there be room?", expect: answer(["full"]) },
  { id: 1076, q: "Which MPPM students are in Writing A?", expect: answer(["Becker", "Kim-Park"]) },
  { id: 1077, q: "Who in BIDA is taking AML B?", expect: answer(["Wei", "Benali", "Mensah"]) },
  { id: 1078, q: "Who in MHIT is taking DBS?", expect: answer([], { none: true }) },
  { id: 1079, q: "How many students take both Probability & Statistics and Statistical Inference for Policy?", expect: answer(["9"]) },
  { id: 1080, q: "How many students would be affected if I moved everyone out of Writing E?", expect: answer(["3"]) },
];

// ---------- self-check ----------
function selfCheck() {
  const ds = dataset();
  const asg = assignments();
  const unp = unplaced();
  const errs = [];
  const ok = (cond, msg) => cond || errs.push(msg);

  const secBy = new Map(ds.sections.map((s) => [`${s.course} ${s.section}`, s]));
  const stu = new Map(ds.students.map((s) => [s.andrewId, s]));
  const needs = (id, c) => PROGRAMS[stu.get(id).program].includes(c);
  const cur = new Map(); // id -> Map(course -> key)
  for (const [id, c, k] of asg) (cur.get(id) ?? cur.set(id, new Map()).get(id)).set(c, k);
  const isUnplaced = (id, c) => unp.some(([u, uc]) => u === id && uc === c);
  const load = (a) => {
    const m = new Map();
    for (const [, , k] of a) m.set(k, (m.get(k) ?? 0) + 1);
    return m;
  };
  const overlap = (a, b) =>
    a.meetings.some((x) => b.meetings.some((y) => [...x.days].some((d) => y.days.includes(d)) && x.start < y.end && y.start < x.end));
  const clashesOf = (keys) => {
    const out = [];
    for (let i = 0; i < keys.length; i++)
      for (let j = i + 1; j < keys.length; j++) if (overlap(secBy.get(keys[i]), secBy.get(keys[j]))) out.push([keys[i], keys[j]]);
    return out;
  };

  // world
  ok(ds.students.length === 50 && new Set(ds.students.map((s) => s.andrewId)).size === 50, "50 unique students");
  ok(ds.programs.length === 6 && Object.keys(COURSES).length === 8, "6 programs, 8 courses");
  for (const [id, , k] of asg) ok(secBy.has(k), `${id}: unknown section ${k}`);
  for (const s of ds.students)
    for (const c of PROGRAMS[s.program]) ok(cur.get(s.andrewId)?.has(c) !== isUnplaced(s.andrewId, c), `${s.andrewId} ${c}: placed xor unplaced`);
  const L = load(asg);
  for (const [k, s] of secBy) ok((L.get(k) ?? 0) <= s.capacity, `${k} over capacity ${L.get(k)}/${s.capacity}`);
  const clashers = [...cur].filter(([, m]) => clashesOf([...m.values()]).length).map(([id]) => id).sort();
  ok(JSON.stringify(clashers) === JSON.stringify(["x00001005", "x00001022", "x00001030"]), `clashes: ${clashers}`);
  const stats = ds.sections.filter((s) => s.shortName === "Stats").map((s) => s.course);
  ok(new Set(stats).size === 2, "two courses share 'Stats'");
  ok(ds.students.some((s) => [...new Set(stats)].every((c) => needs(s.andrewId, c))), "a student holds both Stats courses");
  const surname = (s) => s.name.split(" ").at(-1);
  ok(ds.students.filter((s) => surname(s) === "Raman").length === 2, "two Ramans");
  ok(ds.students.filter((s) => surname(s) === "Okonkwo").length === 1, "one Okonkwo");

  // answer facts that can be computed
  const roster = (k) => asg.filter(([, , key]) => key === k).map(([id]) => id);
  const surn = (ids) => ids.map((id) => surname(stu.get(id))).sort();
  const prog = (p) => ds.students.filter((s) => s.program === p).map((s) => s.andrewId);
  const facts = {
    1065: [String(roster("96-701 A").length)],
    1066: surn(roster("96-788 C")),
    1067: [String(secBy.get("96-760 D").capacity - roster("96-760 D").length)],
    1068: surn(clashers),
    1069: [String(prog("MSDA").length)],
    1070: unp.filter(([id]) => stu.get(id).program === "MEMP"),
    1071: [String(roster("96-701 C").filter((id) => stu.get(id).program === "BIDA").length)],
    1072: surn(unp.map(([id]) => id)),
    1073: clashesOf([...cur.get("x00001036").values()]),
    1074: [String(secBy.get("96-725 C").capacity - roster("96-725 C").length)],
    1075: roster("96-733 A").length >= secBy.get("96-733 A").capacity ? ["full"] : ["room"],
    1076: surn(roster("96-760 A").filter((id) => stu.get(id).program === "MPPM")),
    1077: surn(roster("96-712 B").filter((id) => stu.get(id).program === "BIDA")),
    1078: asg.filter(([id, c]) => c === "96-701" && stu.get(id).program === "MHIT"),
    1079: [String(ds.students.filter((s) => cur.get(s.andrewId)?.has("96-750") && cur.get(s.andrewId)?.has("96-751")).length)],
    1080: [String(roster("96-760 E").length)],
  };

  // cases
  ok(CASES.length === 80, `80 cases, got ${CASES.length}`);
  ok(new Set(CASES.map((c) => c.id)).size === CASES.length, "case ids unique");
  CASES.forEach((c, i) => ok(c.id === 1001 + i, `id ${c.id} out of order`));
  for (const c of CASES) {
    const e = c.expect;
    if (e.kind === "answer") {
      const want = facts[c.id];
      if (!want) continue;
      if (e.none) ok(want.length === 0, `${c.id}: claims none but found ${JSON.stringify(want)}`);
      else ok(JSON.stringify([...e.facts].sort()) === JSON.stringify([...want].sort()), `${c.id}: facts ${e.facts} vs ${want}`);
    }
    if (e.kind !== "plan") continue;
    ok(e.rows.length > 0, `${c.id}: empty plan`);
    ok(new Set(e.rows.map((x) => x.student + x.course)).size === e.rows.length, `${c.id}: duplicate rows`);
    const after = asg.map((a) => [...a]);
    for (const x of e.rows) {
      if (!stu.has(x.student)) { errs.push(`${c.id}: unknown ${x.student}`); continue; }
      ok(needs(x.student, x.course), `${c.id}: ${x.student} does not need ${x.course}`);
      const now = cur.get(x.student)?.get(x.course) ?? null;
      ok(now === x.from, `${c.id}: ${x.student} ${x.course} from ${x.from}, is ${now}`);
      if (x.from === null) ok(isUnplaced(x.student, x.course), `${c.id}: ${x.student} ${x.course} not unplaced`);
      if (x.to.includes(" ")) ok(secBy.has(x.to) && x.to !== x.from && x.to.startsWith(x.course), `${c.id}: bad destination ${x.to}`);
      const idx = after.findIndex(([id, cc]) => id === x.student && cc === x.course);
      if (idx >= 0) after.splice(idx, 1);
      if (x.to.includes(" ")) after.push([x.student, x.course, x.to, false]);
    }
    const La = load(after);
    const over = [...La].some(([k, n]) => n > secBy.get(k).capacity);
    ok(over === !!e.overCapacity, `${c.id}: overCapacity ${!!e.overCapacity} but after-plan over=${over}`);
    for (const x of e.rows) {
      const others = after.filter(([id, cc]) => id === x.student && cc !== x.course).map(([, , k]) => k);
      if (x.to.includes(" ")) ok(clashesOf([...others, x.to]).length === 0, `${c.id}: ${x.student} -> ${x.to} clashes`);
      if (x.to === "any") {
        const fits = ds.sections.filter(
          (s) =>
            s.course === x.course &&
            `${s.course} ${s.section}` !== x.from &&
            (La.get(`${s.course} ${s.section}`) ?? 0) < s.capacity &&
            others.every((k) => !overlap(secBy.get(k), s)),
        );
        ok(fits.length > 0, `${c.id}: ${x.student} ${x.course} has no feasible section`);
      }
    }
  }

  if (errs.length) {
    console.error(errs.join("\n"));
    process.exit(1);
  }
  const by = {};
  for (const c of CASES) by[c.expect.kind] = (by[c.expect.kind] ?? 0) + 1;
  console.log(`${CASES.length} cases (${Object.entries(by).map(([k, n]) => `${n} ${k}`).join(", ")})`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) selfCheck();
