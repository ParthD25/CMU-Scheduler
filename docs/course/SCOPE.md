# Problem statement and scope (issue #54)

## The user and the pain

The user is the **scheduling lead** of a graduate program office. Every July they place each incoming student into
sections of their program's first-semester core courses. Two weeks of work, weekends included:

- **Week 1, conflict resolution.** About 607 students, roughly 30 minutes each: read the student's program, drop the
  courses they are exempt from, find sections that do not clash, keep sections even, keep the two half-semester
  "minis" balanced, and respect room seat limits.
- **Week 2, data entry.** Typing every placement into the registration system (S3), section by section.

Advisors wait for the result, and every late change repeats part of the work.

## In scope

| Item | Status |
|---|---|
| First-semester core courses for every program in the office's Conflict Sheets workbook | Built (started with BIDA, then MISM, now all programs in the files) |
| Inputs: the four workbooks the office already keeps (Conflict Sheets, Curriculum map, Room capacity, Master sheet) | Built: read as-is, no retyping |
| Hard rules: no time clash, seat limits | Built: never broken unless a person allows over-capacity |
| Preferences: even sections, 2 + 2 minis, short days | Built as costs the engine minimises |
| "Course A or course B" picks | Built: the first course of the cell by default (2026-11-20, the owner); the person can override per program, and answers once per cell what an exemption from one of its courses means |
| Review, move, lock, undo, re-run around locks | Built |
| Outputs: paste-ready S3 rosters, per-program advisor workbooks, section capacity report | Built (files only) |
| Program advisors see their own students and request changes | Built (temporary sign-in, staff approve) |
| Plain-words assistant (Ask) and the agent demo in `agent/` | Built; the model reads and proposes, people apply |

## Out of scope

- Electives, spring term, and aligning with other schools' course timetables.
- **Writing to S3 or any university system.** Every link is a file the office uploads or downloads (see
  [INTEGRATION_MAP.md](INTEGRATION_MAP.md)).
- Sending email. The app gives text to paste; staff send it from their own mail (owner decision, 2026-10-29).
- Deciding anything a person should decide: course picks, over-capacity exceptions, final sign-off.

## What we asked and what we learned

| Question to the office | What we learned | Effect on the tool |
|---|---|---|
| Which files exist today? | Four workbooks already kept by hand | Read them directly instead of asking for new templates |
| Where do exemptions come from? | Typed into the Master sheet after placement exams | Exemptions read from the Master; a paste box covers late results |
| What does "even" mean? | No 60-20-5 splits; seats from other schools count | Balancing in proportion to seat limits, outside enrolment counted |
| How are "A or B" courses chosen? | By the student or the office, never automatically | The build stops and lists the picks needed |
| What if a room is too small? | The room's seats are the limit | Section limit = the smaller of the typed max and the room |
| Should the app email advisors? (project owner) | No | All outgoing email removed; copy-and-paste text instead |

Open question for the office: when the Master sheet and the Curriculum map disagree about a program's courses,
which wins (issue #119)?

The case: the Master places a student in a course of an "either/or" group (for example statistics, 90-707 / 90-711 /
90-777), but the student's program lists only one of those courses, or none, in the Curriculum map. The two choices:

- **The Curriculum map wins** (what the app does today): the student takes the course the map lists; the Master's
  placement is not used. Upload says so in a warning per program and course.
- **The Master wins**: the placed course replaces the listed one for that student, and is kept like the office's other
  placements, with a warning naming the program and course.

We have not chosen, and the app changes nothing on its own: the Master's cells are kept as written. After Convert,
Upload shows a "Decision needed" item with one row per student (program, group, Master placement, what the map lists,
and the course each choice would give). On the filled sample workbooks (synthetic IDs) that is 151 placements, of
which 19 would change: MS-DA students placed in 90-711 whose program lists 90-777. The other 132 name the course the
map already lists, so they come out the same either way.
