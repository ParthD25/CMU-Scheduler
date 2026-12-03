# How the scheduler works

Plain words for the program office, advisors and reviewers. The code this describes: `scheduler/engine.py` (the
schedule), `src/lib/ask-*.ts` and `src/lib/assistant-ask.ts` (Ask).

## 1. The schedule is built by rules, not by a model

Building a schedule never involves a language model, an outside service or any data leaving the app. The engine is a
fixed, step-by-step routine that does what the office does by hand, across every student at once. The same files and
settings always give the same schedule.

What it does, in order (`run()` in `scheduler/engine.py`):

1. **Reads the inputs**: the sections with their meeting times and seat limits, each program's required courses, the
   students, and the exemptions. Seats already taken by students outside this run (for example a course shared with
   all of CMU) count from the start. Which half of the semester a section meets in is read from its section letter,
   the same way for every file (the school workbooks from Drive or an upload, the Conflict Sheets, a sections CSV):
   a letter ending in an odd digit (`A1`, `A3`) is mini 1, an even digit (`A2`, `A4`) mini 2, a bare letter (`A`) the
   full semester. A Session or Mini column is used only for a bare letter and never overrides the letter. Two
   sections in different halves at the same clock time are not a conflict.
   Which course of an either-or requirement a student takes is settled in this order (2026-11-20, the owner, either-or
   defaults and exemptions, confirmed): a placement on the Master sheet, then an exemption, then Erin's answers on
   Upload, then a student's preference (only with the Build page's switch on; off until Erin confirms the rule), then
   the **default, the first course listed in the cell** (90-707 for Statistics (90-707; 90-711; 90-777), 90-710 for
   Economics (90-710; 90-709)). The default is applied automatically, for every program with such a cell, with no
   asking: there is no "which default" question any more. A preference comes from a Master tab whose name contains
   "preference" and never beats a placement, an exemption, an answer or a locked row. A preferred section is a soft
   wish: the engine takes it when the section has a seat, fits the student's week and the course stays within the
   balance band; it never overrides a room, a TBA answer or a Z section. One cell reader reads every exemptions cell:
   a cell that starts with Exempt, Exempted, Waived or Waiver is an exemption from the course the tab names (read
   whatever course number the tab gives, not the first), and a course number or a section is a placement. A cell it
   cannot read, or two tabs that disagree for one student, is not used: Upload asks Erin, and the build waits for her
   answer.
   **What a multi-course exemption means is a saved answer per program and cell** (the one build-time question that
   stays). Facts first: for each program and each of its multi-course either-or cells, the app works out from the
   Curriculum map and the exemptions which students are exempt from which course of the cell. A cell with at least
   one such student and no saved answer gets one question, in plain words with the real courses ("MSISPM students
   marked exempt from 90-707 in the requirement (90-707; 90-711; 90-777): exempt from all three, or just 90-707?"; a
   cell whose students are exempt from different courses names each). Two answers: **All of them** (no course from the
   requirement, as before) or **Just the named course** (skip it and move to one of the others). The build asks on
   the Build page / Upload / the Dashboard. The answer is saved on the term (`Term.exemptRules`) under a key made of
   the program and the cell's exact course list in cell order, `MSISPM|90-707;90-711;90-777` (`exempt_rule_key` in
   Python, `exemptRuleKey` in TypeScript; `tests/fixtures/either_or_vectors.json` pins it for both). So MS-DA's
   Economics, Policy & Politics and Python 2 or DFP cells each keep their own answer. Personal answers can be reused
   on later builds for the term. Reordering the same courses keeps a consistent answer. Adding or removing courses
   can prompt a new question. If older answers disagree, the editor chooses which answer to use. Every answer is shown and changeable on
   the Build page under 2. Policies, one control per program and cell. Under "just the named course", a student exempt
   from the named course takes one of the remaining courses: with the preferences switch on, the engine tries their
   preferred course first while it still has a seat after the students who need it (`engine._preferred`; never a hard
   pick, so a full preferred course moves them to another remaining course instead of leaving them with none), every
   such preference before any student without one is spread, so the last seat of a course goes to a student who
   prefers it;
   otherwise the engine spreads them evenly across the remaining courses by head count, not by seats (each goes to the
   remaining course with the fewest of them so far that still has a seat, a tie to the one with the fewest from every
   program that shares the cell; `engine._evenest`; once every remaining course is at its max, the students past the
   maxes are shared evenly too, the course least past its max first); one course per requirement still holds, never
   two. A preferred or even pick is made only where the seats left still hold every other student waiting to be spread
   (review, 2026-11-21; `engine._seats_hold`, a count of seats, not times): it never takes the one seat another student
   needs, such as the only free seat of a course a student with no other open course must take, which used to push
   that student past the max and then into a seat the Master had placed someone in. A course the spread gives that
   also sits in another, undecided cell of the program meets that cell too, so the cell's first course is not added on
   top (two Python cells sharing 95-888; `engine._settled_defaults`). That holds once the course is placed: the first
   course is held back, not dropped. A student the build could not place in the spread's course (no seat, or a class
   they cannot move in the way) takes the undecided cell's own first course after the last retry, or is listed for it
   under Needs attention; the spread's course stays listed for its own cell, and the build does not place it on top of
   the first course afterwards (`engine._fall_back`; review 2026-11-21, round 3: before, 90-819 was dropped before
   anything was placed, so a full 95-888 left the student with no course of the second cell and an open 90-819 seat was
   never tried). The same fallback applies when a Master Sheet replacement is eligible to satisfy the undecided cell.
   The same holds between two cells a student is spread over (review 2026-11-21, round 4): a student
   exempt from the first course of both Python cells is left 95-888 by each, and is asked for it once, counted once and
   listed once (before, twice each, with the same Needs attention row repeated). A cell that also has a course of its
   own, such as (90-819; 95-888; 90-777), tries it after the last retry, only for a student who holds no course of that
   cell (`engine._spread_cells`, `engine._spread_fall_back`). Cells that share only some of their courses are still
   spread on their own, while reusing an earlier requested course when it satisfies both cells. A new placement must
   not give the student two courses from the same either-or cell. This includes conflicts with office locks. Before
   writing unmet rows, the build tries an eligible fallback for a spread or undecided cell left empty by a released
   lock. If no valid option fits, Needs Attention lists the requirement for staff review.
   The final reporting step (`engine._list_unmet`) lists every requirement that still has no course and no row under Needs
   attention, with a reason that starts "requirement not met" (a Build page that released a clashing locked row of
   that course stores the clash in front of it, and nothing after it). The reason states facts only: the courses that
   meet the requirement, that the build added none, and what is known for certain about why (which of them are
   alternatives to a course the student already takes, a locked row the build released for a clash and did not place
   again, a course the time limit left untried, a course with no section the build may fill). Every row keeps all of
   its sentences, also when the rows of one course do not all have the same words, and Needs attention shows two such
   rows on one line only when their whole reasons agree, so a line is true of every student under it. It gives no
   advice, and no fix is suggested: whether a hand change is saved is Review's to say, on the student's week and the
   seats as they are then. It places nothing. A build's "already has an alternative" row (a course not added because
   the student holds another course of its cell) ends with "To switch, drop H and add K in Review." only when Review
   would take that switch for the student as the build leaves them, and the fire limit's such row never says what to
   do (round 7, `engine._settle_held_rows`); a requirement whose only rows are such rows about another cell gets a row
   of its own from this step. Round 8: such a row for a locked row the build released for a clash ("the files give
   this student X in the same requirement") is read on the end of the build too. When the build did not place X, the
   row says what is true then: the "requirement not met" row of the requirement it met, under its own course, when that
   requirement has no course; else the course of its cell the student holds; else the released course's own sections,
   as a request of its course (`engine._released_words`). So no such row says the student holds a course they do not.
   If the preferred course fails, the build tries a section of the original course with an open seat that fits the
   student's week and respects exemptions and either-or rules (`engine._retry_released_locks`, QUESTIONS.md question 15).
   The resulting placement is unlocked. The post-build check can offer an eligible section for staff approval. The
   "requirement not met" row is about its own requirement only: another requirement with no course whose rows are
   such rows about other requirements still gets a row of its own from this step. Mark Final counts an unplaced row
   for a requirement the build could not meet. A hand change saved in Review then reads that one student
   the same way (review 2026-11-22, rounds 4 to 6; `overrides.reconcile_requirements`): a row of theirs whose
   requirements they now hold a course of goes, also after a person meets the cell with another of its courses; a row
   that names, as what blocks its course, a section they no longer hold goes (round 7: "A blocked by 90-705 B" once
   the change swaps 90-705 B away), and so does one that calls a section free that now meets their week Monday to
   Thursday or has no seat (round 9: "section B is free now"); a row that says they hold a section or course they no longer hold goes (the
   build's "already has an alternative" row once the change drops that course or moves it to another section), and so
   does such a row that is still true when it is under a course of a requirement they have no course for, or when
   Review would refuse the switch it names (round 7); a "requirement not met" row that is no longer true of the
   requirement it names goes; and so does any other row of a requirement they have no course for whose course Review
   refuses them now. Round 8: a row of a course no requirement of theirs owes (an elective the office locked, released
   for a clash) never goes with a change; once its words are not true (round 9: also once a section it calls free is
   not free for them now) it says what the engine writes for that request on the week now, reading the sections as the
   build does with the term's answer to the TBA question (`overrides.request_reason`). A Build page's released row is read the same way: the locked row it
   says it clashed with counts as a blocker, and the sentence after its words is read again on the week now (the
   sections that fit, or that none does, and none when Review refuses the course). Every requirement still with no course is then listed. One the change leaves with no course gets
   a "requirement not met" row of its own ("… and had no course for it when a change was saved."), facts only and with
   no search for its fix, unless another row of the student is already under one of its courses, such as a build's
   row about a seat, a clash, a cell marked "neither", a course with no sections or the time limit. That row lists it
   and keeps the build's words; rows about other students' sections or seat counts are not read again, so another
   student's change can leave those out of date. So a hand switch that drops a course two cells shared lists the other cell
   instead of leaving it for Mark final to refuse, and no row's suggested fix offers a course Review refuses (round 6:
   such a fix gives "No single move frees a section"). Nothing is placed, and no other student's rows change. Round 9:
   a batch (Ask's Apply, the check's suggestion, Review's room fix or its swap with another student, Results' drop)
   reads each student it changed for the rows it made untrue: such a row goes as above (a row of a course no
   requirement owes is rewritten), and a requirement it listed gets a row of its own when no other row lists it
   (`overrides.reconcile_batch`, TS `advisor-scope.ts reconcileBatch`). A true row stays, and a requirement the batch
   leaves with no course and no row gets none (QUESTIONS.md question 13). Until a
   cell is answered, a multi-course
   exemption there waives the whole requirement. SINGLE-course
   requirements (AIM DFP 95-888, stats 95-796, MS-DA/HCA stats 90-777) are unchanged: exempt means no course, and
   nothing is asked. Upload's "Exemptions read" panel shows how each exemption was read and how the build applies it
   under that cell's answer.
2. **Keeps what you locked.** When a schedule is rebuilt on top of an earlier one, every placement you locked stays,
   and students outside the programs being scheduled keep their sections.
3. **Settles "course A or course B" picks.** Where a program lets a student take either of several courses, a student
   with no exemption, no placement and no preference takes the **first course listed in the cell** by default (2026-11-20,
   the owner): a build is never blocked waiting for a pick. The Upload panel still offers an OPTIONAL override per
   program: a different course, "either, fill by seats" (each student to the course with the most free seats left), or
   "neither" when no option has sections this term. An override is stored, audited and undoable per term, and never
   touches a student with an exemption or a placement for that choice (on a choice found only on the Conflict Sheets,
   for a program whose curriculum lists none of its courses, the override lists every course of it for the program, so
   the cell applies; without an override such a choice adds no course for that program). A pick saved under the old
   blocking "which
   default" question is no longer applied (2026-11-21, the owner): only a pick saved through the override carries the
   server's `override` mark, and Upload shows each older one as no longer applied.
3a. **Recommends a room for a class whose room is already past its seats; Erin decides** (PR 4b-1, 2026-11-11). When
   the Master sheet's own placements and prior enrollment put more students in a room at one moment than it has seats
   (Set B: 96 students in HBH 1206's 60 seats at Monday/Wednesday 9:30 in Mini 1), the engine works out which meeting
   could go to another room with enough free seats at every moment of it (counting every other class there at its
   max; Mini 1 and Mini 2 at one clock time never meet at once): the move that brings the room within its seats first,
   then the class needing fewer seats, the smallest room, the same building. Sections of one course meeting together
   move together. It only RECOMMENDS: nothing moves on its own. The Build page lists the recommendations pre-picked
   under **Accept recommendations and build**; that click saves them as the term's room decisions, and every build
   from then on moves those meetings' rooms (only while each still matches the files and still fits). When the click
   first asks the exempt question, or finds an answer saved since the page checked the rooms (another tab, a
   colleague; `exemptAnswersForAccept`), the rooms are checked again on the saved answers before anything is accepted,
   and a check that came out differently stops with the new recommendations listed (`acceptThenBuild`). A core-unit
   target saved on the Build page runs the page's room check again (both change the data the check signs). Only the room
   changes: the time, the section and every student in it stay, and the saved run (exports included) shows the room.
   Every build goes through this: Build schedule on Upload or the Dashboard checks the rooms on exactly what it is
   about to build and, with a recommendation open, builds nothing and opens the Build page instead.
3a. **Asks about classes with no set time** (the owner, 2026-11-19 late; 2026-11-20 external review). Before the first
   build of a term, the Build page, Upload's Build schedule and the Dashboard ask once: "Place students in classes with
   no set time?" The question is raised only for a class with no set time (TBA) an in-scope student still needs after
   exemptions and placements (`final-check.requirementsOf`, the twin of `models.Dataset.required_courses`); a program
   whose only student is exempt from its one TBA course raises nothing. The answer is kept with the term
   (`settingsDefaults.placeTba`) and sent as the `place_tba` setting. Yes is the behaviour before. With no, the sections
   a build may fill (`models.build_may_fill`) leave out every section with no meeting time: steps 4 to 7 never put a new
   student there, and the rows the build keeps (the office's own placements) stay. A required class whose sections all
   have no set time sends each of its students to Needs attention with one plain line per class. Until a term answers,
   a build that cannot show the dialog leaves TBA classes out: exclude is the safe default (the build plan's section 6),
   so an incomplete schedule is visible rather than a silent placement. The interactive surfaces still ask, so nothing
   changes there until the term answers.
3b. **Never fills a Z section** (the build plan's section 7, 2026-11-20). A section whose letter starts with Z
   (`models.is_z_letter`, twin `section-kind.ts isZSection`) is never one of the sections a build may fill, whatever
   the TBA answer. Only the letter decides; a remote section with another letter is ordinary. Steps 4 to 7 never put a
   new student there, its seats are never counted as free, and it has no share of its course. A row the build keeps
   there stays and is named in one run note. A required class with only Z sections sends each of its students to
   Needs attention with one plain line per class. A person can still place a student there by hand in Review.
4. **Places the hardest courses first**: courses with the fewest sections, then the most students. Within a course,
   the students with the fewest conflict-free options go first (ties are shuffled with a fixed seed, so nobody is
   favoured for being first in the alphabet).
5. **Gives each student the best conflict-free section with a free seat**: the one that best keeps each section at
   its share of the course (in proportion to each section's typed max; a section with none weighs its course's average
   max or its room, whichever is smaller; equal counts when nothing is known), keeps the
   two minis even, and keeps the day short. The max is the planning target (the smaller of the typed max and
   the room's seats): a seat under a max is always taken first, and when a student's earlier courses are in the way,
   the engine tries to move one of their unlocked courses to make room. Once a section's max is full, a student with
   no seat under a max anywhere may take a seat there up to the room's seats, never past the room (sections sharing a
   room at one moment are counted together against its seats, and the seats the room's other classes may still need
   are kept for them). When every section they could take has no seat left, the student is listed under Needs
   attention with the full sections named. No seat past a room is ever used (the Build page's old **Allow seats
   over the max**, which did as a last resort, is gone since 2026-11-10).
6. **Second pass** for anything it could not place the first time, after everything else has settled.
7. **Balances and tidies**, in this order (the owner, 2026-11-09): never past a room's seats at a moment, then as even
   as possible, then the max as the planning target (`scheduler/balance.py`, PR 3, 2026-11-10). Each section's share
   is by its typed max, capped at what its room lets it reach then; past the maxes, still by max up to each room. It
   moves students toward those shares, never below a section's locked rows, until the course's gap (the section most
   over its share less the one most under) is 2 seats or less, never 40 / 2. A conflict-sheet "avoid if" note or a
   Friday overlap only decides WHICH student moves (one whose day gets no longer first, then the cheapest), never
   whether: a student moved against one is named in the run's warnings. A section with no meeting time (DNM or TBA)
   joins the split like any other, with no room limit, when the build may fill it (step 3a). When the term said no,
   it is left out of the split, and the section report gives it its own load as its target. Master-locked rows never move. It also moves people
   out of over-capacity sections wherever a seat exists, and shortens long days: a student moves to another section
   of the same course when a seat is free there and the course's gap does not widen above 2 seats, and two
   students swap same-course sections (section sizes unchanged). Balancing has the last 3 seconds of the time limit
   to itself.
7a. **Keeps the Master sheet's placements and confirmed saves past a room** (the owner, 2026-11-20; build plan 8.2).
   Past a room's seats a build keeps only the Master sheet's own placements and rows a person saved with that room
   confirmed. Any other locked row in such a room moves to another section of the course with space, never past a
   room and never into a Monday to Thursday clash, and stays locked there. If none fits, Needs attention lists it
   with the reason. The build never adds a new student past a room. Rows of students outside the build's programs
   stay as they are. A room the kept rows fill past its seats when no room fits stays that way (Set B's HBH A301 on
   Friday 11:00 in Mini 1: 163 in 150 seats, all Master rows). The room is listed with its numbers (`room_flags`),
   the run's notes name it with how far over it is, and Results, the Dashboard and Export show it as OVER ROOM. Mark
   final asks about it. The rows the build moved or left are in the run's "Fire limit:" note. The ones moved are in
   Results under "Moved by the fire limit", and the ones left are in Needs attention with the reason. A save that confirms a room records the rows it put there on the version
   (`roomConfirmedAt`), and every later save carries them while they stay locked where they are.
8. **Explains what is left.** Every course it could not place gets a plain-language reason ("every section meets at
   the same time as …", "no seats left in …", "no sections offered this term") so a person can decide. Since
   2026-11-20 two more, one line per class: "93-861 has no set time this term, and this build does not place students
   in classes with no time" (the TBA answer no) and "95-898 has only Z sections this term (Z1), and the scheduler does
   not place students in Z sections". A full course whose other sections the build did not use says so after the
   full ones: "(not used by this build: Z1 is a Z section)".

Hard limits the engine never breaks: a student is never in two classes at the same time, the build never adds a
student to a room at or past its seats at a moment (the old "Allow seats over the max" setting is gone), and no room
changes unless Erin decided it (3a). The Master sheet's own placements and rows saved with the room confirmed may
leave a room past its seats (7a). The build reports it and adds nobody. The schedule op checks this itself after every build, apart from the placement code. The section max is the target each section
fills to first. A room's seats count everyone in it at the same moment, not per day: a 30-seat
room can hold 25 students from 8 to 12 and 30 from 1 to 3; sections in one room at overlapping times add up, and mini 1
and mini 2 never do. Everything else (balance, minis, day length) is a preference it optimises.

A person's change is checked by the same rules (2026-11-09; `scheduler/validator.py` and its twin
`src/lib/validator.ts`, asked by every save in `store.ts createVersion`, by the Python move op and by Ask). A clash
is never saved. A section past its max is saved only once confirmed. A student is never placed into a course they are
exempt from. A student is never placed in a second course of one requirement (2026-11-20, the build plan 3.6): when
they already take 90-711, adding 90-707 is refused, and Review offers the switch (drop 90-711 and add 90-707 in one
change). Moving a placement the Master sheet locked asks first.

A room past its seats is a question of its own (changed 2026-11-20; it was never saved before). A person's own save
that would put more students in a room than it has seats is asked about that room: the room, how many students it
would hold, its seats and the sections in it. This covers a hand edit and a hand batch in Students, the Python move
op and its preview, Undo last change, Restore this version, Restore run and a new draft from the FINAL run, and Ask's
Apply and Ask's undo. The save goes through once the person confirms that room with those numbers
(`confirmOverRoom`, each room as "HBH 1002 · 95-703 A 4/3"; `confirm_over_room` on the move op). A confirm for a
section's max never answers for a room. The activity log records the room and the numbers. The room stays counted as
OVER ROOM everywhere, and Mark final asks about it again. No confirm changes a room's seats.

Four changes are refused with no question, as before: an advisor's own edit or revert, an approval of a request, a
single Ask proposal, and a re-import. A build is refused by the server too: the build never adds a student to a room
that is at or past its seats.

Only what a change adds counts: Master-sheet rows already past a room never block an unrelated change.

The checks before marking a run final (`_preflight` in `scheduler/webapi.py`) are recomputed from scratch on the
saved schedule, independently of the engine: time conflicts, data integrity, unit targets, unplaced requests, the
section max (Maximum Enrollment, or the room when the sheet has none), room seats, practice runs and the term's data
mode. A room past its seats is a warning. Mark final names each room and how far over, and asks before it goes ahead.
A person's save into a full room asks in the same way (2026-11-20).

**Max section spread** is the largest gap from target over the courses (PR 3, 2026-11-10: per course, the section
most over its share less the one most under, one decimal; it was one section's largest distance from a share by seats,
so a run saved before carries no `spreadMeasure` and History marks the two "not comparable"; its terms, runs and
versions tables and the Dashboard's Previous years show such a spread with a faint "old measure" and never colour it).
Since 2026-11-20 it is measure 3: the same gap, read over the sections a build may fill (never a Z section, and no
class with no set time when the term said no). A run of measure 2 is "not comparable" with it and shows "old measure"
the same way.
A course above 2 says
why in the section report's note (set by the Master sheet's rows, the low room full then, every movable student has a
Mon-Thu class then, no single move helps, or the build reached its time limit before balancing finished). Results shows the spread once the
engine's report has arrived ("—" and "Checking" until then; the browser keeps no copy of the rule). One threshold
colours it everywhere: 2 seats or fewer is fine, more is a warning (`SPREAD_OK = 2` in `src/lib/spread.ts`, used by
Results, the Dashboard and History), so one run is the same colour on every page. Above `SPREAD_OK` the Results tile
also says what is in the worst course: `spreadCause` (`src/app/(app)/results/logic.ts`) takes the course with the
largest spread, finds its section furthest above its share, and counts that section's locked rows and the seats taken
there before this run. The tile adds "· in A1: n locked rows, m seats taken before this run" (`spreadNote`, each part
only when it is not 0); at `SPREAD_OK` or less it adds nothing (round 8.2: at a spread of 1 the counts read like a
cause). A row is locked when it is a kept Master sheet letter, a staff move, an approved request or an Ask apply, so
the note does not say which; it is information only and never changes the colour.

**What a convert lets through** (Upload, before the engine runs; `convertGate` in
`src/app/(app)/upload/upload-state.ts`): engine errors, and any warning group at the error level, stop the build as
before. Master sheet rows with no program (the `missing_program` group) are the one exception: Upload asks once per
set of workbooks (the convert signature) whether to build without them. "Build without them" is remembered as
`leftOutAckFor`, and "Build anyway" for a file name that names another term as `termHintAckFor`, both in the tab's
session memory; both are forgotten when a workbook changes (`invalidateConvert`) or the session is cleared
(`clearSession`: another term, sign-out).

**A class the programs use** (2026-11-20; `scheduler/program_use.py` and its twin `src/lib/program-use.ts`, with the
shared cases in `tests/fixtures/program_use_vectors.json`). A course counts when it is on any program's curriculum,
in any either-or set, placed into by a Master sheet cell (a placement value that is not EXEMPT), or held by a row of
the term (a placed student, a student left out of it, a Master sheet placement). With no programs every class counts.
The rule only decides what the browser shows by default. The converter marks four kinds of line as about one
section's inventory (`ImportReport.inventory_note`: TBA, -1 units, a room not on the room sheet, no meeting time),
and `src/lib/warning-fold.ts` folds a marked line only when its class is not one the programs use. Every other line
always shows. Class calendar, Section capacity, Section balance and Rooms › Needs a look list program classes with a
**Show every class** switch, and filter after loads and room counts are worked out. A row past its room's seats
always shows. Stored counts, downloads, builds and checks never read the rule.

## 2. Where a language model is used

A language model is used to understand what a person typed, and to suggest small fixes in the check after a build
(below). A suggestion is saved without a person's Apply in one case only: the check's one move right after a build.
The model never sees the uploaded workbooks, and nothing it says is trusted without a check:

- **Ask** (the Ask button in every staff page's header, round 9; its panel docks on the right) is one chat. A typed form is read by the app with no model at all:
  one student ("move x00000003 95-703 to C", "move x00000003 to a different section of 95-703") or many ("move every
  MISM student in 95-703 A to B", "drop 93-861 for every MEIM student", "put x00000004 in 95-703 A even if it's
  full", "fix all the time conflicts in BIDA", or a list of IDs, "move test0004, test0007, and test0022 from 90-713 A
  to 90-714 A", where each student is checked on their own: in the section named, and with a seat and no clash where
  they go; an Andrew ID with no digit counts once one ID of the list is a student the run has, so plain words never
  become a list). A question ("who is still unplaced?", "which sections are full?") is
  answered from the schedule itself, again with no model. Anything else goes to the model, only when a key is set up,
  and the model answers with the same small structured request (which students by program, course or section, which
  section to go to), never a list of Andrew IDs and never a decision. Either way the app expands the request against
  the real schedule one row at a time, with a running seat count, and shows one plan: student, course, from → to,
  seats before and after, and whether the week stays conflict-free. Rows that drop a requirement or go over a
  section's max are red and need a confirm; any row can be unticked. A request that names a student, course or
  section the term doesn't have is skipped with the reason, never invented. Nothing is saved until you press Apply;
  one Apply is one version, and one Undo takes it back. A follow-up ("only the MAM ones", "not x00000003") narrows
  the plan without a model. Ask never picks a Z section by itself (2026-11-20): "a different section of 95-703" and
  "fix the conflicts" skip it, while a Z section a person names is checked like any other. Locks, program mappings,
  access and settings are never changed from Ask. Ask also
  answers questions about earlier terms from their stored schedules ("how many MISM students took 95-703 in Fall
  2025", "who was in 95-703 A last fall", "compare Fall 2026 with this year"), again with no model for these
  patterns and with the term named on every line when the model is used; a change that names another term is
  refused, because changes are only ever made on the term on screen. Staff Ask's questions see every section of the
  term, also one no program lists (`staffTermView` in `src/lib/ask-terms.ts`: `scopedView` with
  `{ allSections: true }`), and count sections sharing a room and time together the way `src/lib/over-max.ts` does,
  so "full", "who is in" and "sections <course>" agree with the Dashboard, for a past term too. A student the working
  run doesn't have is named with the term and the run ("I don't see test0004 in Fall 2026, Run #4."); when the run
  was built before the term's newest upload, that upload is read once, only to say whether a new build would include
  the student. Plans and answers never use it.
- **The advisor chatbot** answers an advisor's questions about their own programs from the schedule on file, with the
  same limits. Its view is unchanged: only the sections its programs and their students use.

Which model, and with what key: one shared key for the whole app, never one per person. The App owner's key saved
under Settings › Model key comes first, else the server's keys, `GROQ_API_KEY` then `ANTHROPIC_API_KEY` (Settings ›
Model key shows which one is in use; a key the provider refuses, or whose account has no credit, gives way to the
next one; the switch Off there turns every key off); if none is set, the typed forms and the questions still work,
and a free-form request says so plainly. The key picks the provider (2026-11-14): an Anthropic key asks Anthropic's
Claude, a Groq key asks Groq's `openai/gpt-oss-120b` (the Anthropic account ran out of credit that day, and the owner
moved Ask to Groq's free tier, with the Groq key set on the server as `GROQ_API_KEY`). When
the API model can't answer, a small model running in the person's browser takes over (issue #106, still experimental): it
gets the same instructions, the same request and the same answer format, and its answer goes through the same repairs
and checks, so the same reading makes the same plan whichever model wrote it. Since 2026-11-20 a name the term does
not hold, such as a nickname, is never sent to the API model, so Ask answers that the student is not in this run. The API model is always tried first; after a
failure it is skipped for a minute or so (ten minutes for a refused key, or an account with no credit left), so nobody waits on a service that is down. A
question bigger than Groq takes in one request (its free tier counts 8K tokens a minute) skips Groq and goes to the
server's key, when one is set, or the backup; one no engine can take is said to be too broad. The calls go from the server to Anthropic's or Groq's API over HTTPS; the models are named in
`src/lib/ask-providers.ts`. There is no MCP server, no in-page 3D or WebGL, and no background agent.

What the API model reads (2026-11-20): no student by name. Before each call the server replaces every Andrew ID,
student name and email with a token made up for that one call (for example `S_4821`), and any name a person typed
that the term does not hold with "a student". The model answers with the tokens, and the server turns them back into
Andrew IDs before anyone sees the answer. A token the model was not given, or a real ID or name in its answer, means
the answer is not used. The list that links tokens to students is kept in memory for that call only. The backup in
the browser runs on the person's own computer, so it reads the request as written. Details: SECURITY.md, "What the
model sees".

### The check after a build (2026-11-20)

The rules place everyone. The check suggests small changes, and saves at most one move by itself (see below). Once a
build is saved, Review results asks the server to look at what the rules could not settle: requests still unplaced,
courses uneven past the band, rooms past their seats, long days, Friday overlaps, and questions only Erin answers (a
second course of one set, a placement in an exempt course). The engine lists these with its own measures (op
`check`, `scheduler/check.py`). A short summary of them, with every student as a token, goes to the same model Ask
uses. The model may suggest at most 5 small changes: move one student to another section of the same course, swap
two students in one course, or place an unplaced request in a named section.

Every suggestion then passes the same gates as a change Erin makes by hand: no Monday to Thursday clash, no exempt
course, one course per requirement, no section or room past its seats, never a Z section, never a class with no set
time when the term answered no, and never a locked row (the office's and Erin's own placements stay). The engine then
measures each one: it is kept only when it makes a figure better (fewer unplaced, a more even course, a room back
within its seats, a shorter day, one fewer Friday overlap) and none worse. One thing is applied by itself: right
after a fresh build, the first kept suggestion when it moves one unlocked student to another section of the same
course and title at the same times, with a free seat in a room whose seats are known. It is saved as the next version
the way Apply saves Ask's plan, so any editor can undo it, and the undo asks a hand change's questions (2026-11-25).
It is not applied by itself when this year has fewer sections of a course than last year's final schedule, when that
comparison could not run, or when the check did not see every question for Erin. The other suggestions were made for the version before it, so they are cleared, and the panel says how many;
its Check again checks the new version (2026-11-23). Otherwise Erin sees a
short list ("The check suggests 2 small changes") and applies all of it as one saved change (each suggestion was
measured with the ones before it, so the set goes whole) through
Ask's own path, with its confirms, its record in History and "What Ask did", and one Undo. With no model key, a
used-up budget or hourly Ask limit, an engine that does not answer, or a busy or failed model, the page says the
check did not run and why, and the build stays as it is.

When Ask's model fails (no key, a refused key, no credit left, too many requests, no answer in time, the service down,
a question too big for one request, an answer cut off, the day's
budget used up), the failure is noted in the owner's Records › Logs with how Ask carried on: the backup model on the
person's computer answered, the schedule's own data answered, or the person was told in plain words. Settings › System
says which engine is answering, since when and why. A key the owner switched off is on purpose and is not noted. The
rules above never wait on it.

## 3. What the app never does on its own

- It never emails anyone, posts to S3 (CMU's Student Services Suite) or any other system: every file is a download
  you take, and every download is recorded in History.
- It never changes access, roles or settings from a chat request.
- It never invents a student, a course or a section: every change names something that exists in the term's data,
  or it is refused.
- It never lets a draft school master pass for the final one: every master that is not the real FINAL (the FINAL run
  of a term with real or anonymized data) opens on a red tab saying what it is: "DRAFT" or "TEST RUN" on real or
  anonymized data, "TEST DATA · DRAFT" or "TEST DATA · TEST RUN" on a test term, "SYNTHETIC DEMO DATA · DRAFT" or
  "SYNTHETIC DEMO DATA · TEST RUN" on demo data. Only the real FINAL download comes without that tab; on a test or
  demo term even the FINAL carries one ("TEST DATA", "SYNTHETIC DEMO DATA"), so a rehearsal can't pass for the real
  class (`masterMarkTab` in `src/lib/school-master.ts`, `setNoticeSheet` in `src/lib/xlsx.ts`).
