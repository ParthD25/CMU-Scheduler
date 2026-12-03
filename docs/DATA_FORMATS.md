# Input files

CSV or Excel (`.csv`, `.xlsx`, `.xlsm`; up to 3 MB each in the browser). Save legacy `.xls` as `.xlsx` or `.csv`
before uploading. Browser Excel uploads contain only the selected sheet's cleaned cell values and safe date/time
formats; ancillary sheets, metadata and macros are omitted. A workbook with several tabs is read from the tab named
for its slot (students / sections / programs / settings / exemptions patterns), else the first, with a note saying
which tab was used and which were not read; hidden tabs are never read. A password-protected workbook or an old
`.xls` is refused ("This file is password-protected or an old .xls. Remove the password or save it as .xlsx."); a file
that is an .xlsx inside is read as one, whatever its name. A workbook whose tabs add up to more than 2,000,000 cells
(counted from A1 to each tab's last row and column, merged ranges in full) or that has more than 20,000 merged ranges
is refused before it is read (round 2 audit, 2026-10-31; default, office to confirm). A CSV
is decoded as UTF-8; one that is not valid UTF-8 is read as Windows-1252 (Excel's usual CSV encoding) with a note,
never with replacement marks in names. The four school workbooks together must stay under 4.3 MB as sent. Header
names are flexible: capitalisation, spaces
and common variants are fine (`Course Number`, `course_id` and `Course` all work). Blank templates are in
[`templates/`](../templates). Synthetic examples: `python -m scheduler synth --out DIR`.

| File | Required | Source today |
|---|---|---|
| `sections` | yes | S3/SIO or the Tableau query |
| `students` | yes | Slate → HCIS accepted-student list |
| `programs` | yes (a new term reuses the last term's) | Curriculum map (first-semester core) |
| `program_settings` | optional (Convert fills it when the Curriculum map carries a `Core units: N` line) | Unit targets and advisor/director emails |
| `exemptions` | optional; without it a run is a practice run | June exemption-exam results |

## Column mapping (Upload page)

After you add a file, the Upload page shows (under Advanced) each column with the field it feeds and how it was matched: **Auto**
(known header), **Confirm** (close spelling; check it), **Derived** (built from other columns) or **Ignored**. Change
any match from the dropdown and save the mapping for the term so later uploads can reuse it. Name, email and other
personal columns are dropped and never stored.

## sections

One row per meeting. A section with a second meeting pattern (e.g. a recitation) gets another row with the same
course + section. A meeting row repeated for a section is one meeting.

| column | example | notes |
|---|---|---|
| course | `95-703` or `95703` | normalised to `95-703` |
| section | `A`, `B1` | |
| title | Database Management | optional |
| short_name | `DB` | optional (`short`, `nickname`, `abbreviation` too): the office's own short name for the course. The school workbooks' convert writes it from the Master sheet's Students tab headers (`95703\nDB`, `10-601\nML`, `0 units\n93840\nEIM\nSeminar` → `EIM Seminar`; one line, at most 40 characters). Ask reads it as the course's nickname ("move x00000003 to the DB section B") |
| units | 12 | default 12 for full-semester courses, 6 for minis |
| days | `MW`, `TR`, `M W`, `TuTh` | R = Thursday |
| start, end | `9:30AM`, `13:30` | or one `time` column such as `9:30AM-10:50AM` |
| mini | `Mini 1`/`1`/`A3`, `Mini 2`/`2`/`A4`, `AA`/blank/`full` | optional, and a **fallback only** (2026-11-05): the half comes from the **section letter** first (`A1`/`A3`/`B3` = mini 1, `A2`/`A4`/`H2` = mini 2, a bare letter = full); this column (or `Session`) is read only when the letter has no digit, never over it. A value it cannot read keeps the full semester and is named on its row; a cell that says the other half than the letter is named too ("the letter wins") |
| capacity | 70 | the max: Maximum Enrollment (`Maximum Enrollment`, `Max Enrollment`, `Max Enrl`, `Enrl Cap`, `Enrollment Cap`, `Class Capacity` work too). Round 9: the limit is the **smaller** of the max and the room's seats (the one that is known when the other is not); blank = no max (the room's seats are the limit when known, else no limit); a typed 0 is flagged and the room's seats stay the limit (a limit of 0 would mean no max); a max above 100,000 (such as 999999 for "unlimited") is flagged on its row and read as no max. A room column is never read as the max. The typed max is kept on its own in the dataset (`max_enrollment`) |
| room_capacity | 63 | optional (`room_seats`, `room_cap`, `seats` too): the room's seats ("Room seats" in the exports). A sheet with only a Room Capacity (or Seats) column uses it as the limit |
| section_limit | 63 | the convert's own column (Upload's sections CSV from the school workbooks, round 9): the limit with the room capacities edited in the app applied. Read only under this exact header; without it the limit is worked out from the max and the room |
| enrolled | 12 | seats already taken by students outside this run (e.g. other schools in ODI) |

**Tableau / S3 exports work as is:** `Subject` + `Catalog Nbr` → course, `Mtg Pattern` (`TR 9:30AM-10:50AM`) → days
and time, `Session` (`A3`, `A4`, `AA`) → mini (for a section whose letter has no mini digit; the letter decides
otherwise), `Enrl Cap` → capacity, `Tot Enrl` → enrolled, `Class Descr` → title.
`Facility ID`, `Room`, `Bldg`, `Instructor`, `Class Nbr` and `Component` are ignored.

**A Z section**: a section whose letter starts with Z (Z, Z1, ZA) is a Z section. The build never places a student in
one; a person can still place a student there by hand in Review. Only the letter decides: a remote section with
another letter is an ordinary section. Nothing in the file marks it, and nothing is stored for it.

**A TBA time** is kept: the section is a class with no set time (no meeting rows). Whether a build places students
in it is the term's answer to the TBA question (CLIENT_GUIDE, Build). **A blank time** leaves that row out. Rows the
check flags are listed with their row number; on the Upload page, fix each one with **Enter time**, **Exclude row**,
or **Exclude section** (drops every row of that section); the file itself is not changed.

## students

| column | example | notes |
|---|---|---|
| andrew_id | `test001` | letters + digits; an `@andrew.cmu.edu` email also works |
| program | `BIDA` | must match a program in `programs` (`track_code` and `degree_program_track_code` are accepted as this column's header too) |
| track | `MISMBI` | optional (`track_code`, `degree_program_track_code`): the code as uploaded when the mapping changed it; shown in exports as "track (as uploaded)" |

A gender column, if present, is ignored: it is never read, stored or exported. A Name cell written `Last, First`
(exactly one comma, two name-shaped parts) is read as `First Last`. A suffix or degree (Jr, Sr, II, III, IV, PhD, MD,
Esq) stays last: `Doe, Jane Jr.` and `Doe, Jr., Jane` become `Jane Doe Jr.`, and `Jane Doe, Jr.` is kept as it is.

On Erin’s **Master → Students** tab the required headers are `Andrew ID`, `Last`, `First`, and
`Degree Program Track Code`. Last and First are checked, then removed — never stored, logged, or exported.

## School workbooks (usual path)

Four files. They go in Upload's panel 1 (Your school files); what the convert read shows in panel 2 (What the files
say); the converted tables sit under Advanced. Layouts match Erin’s shared Drive copies (Oct 2026). Generate fake copies for tests with
`python -m scheduler school-synth --out DIR` (Andrew IDs `test001`…, names `Test Student 001`; 12 students by
default, the same set **Load fake demo workbooks** puts on Upload; round 9: that button shows only on a Test term or a
demo-data term, never on a real one).

| File | What we read |
|---|---|
| Conflict Sheets | 11 program tabs. Course + section are separate (`95-703`, `A`). Col A is an OR group only when it looks like `90819 OR`; other notes (`see below`, `use A & B 1st`) stay as notes. `try not to register for 94700 B1… if … 90707` is a soft constraint. 0-unit seminars are scheduled. A tab counts only with Course No, Section and Day headers; the rest are skipped and listed. A meeting on the same days as the courses tab but at another time is dropped with a warning naming both times: the courses tab wins. |
| Curriculum map | Merged column-A blocks are program boundaries. A block whose heading is not a program label (no code such as `MAM` in it) still ends the program above it: its courses are not read, and one warning names the row ("Curriculum map row 12: the program heading was not recognised, …"). `Arts Mgmt Prof Seminar (0 units)` is **not** a program. `90-710; 90-709` is a placement group (exactly one), not two required cores; the course listed first is the one a student with no placement takes. A program's block that lists the same courses again in another order (`90-709; 90-710` further down) is still one requirement: the cell listed first is used and one warning names the program and both cells (2026-11-22; two programs that order a cell differently each keep their own order). AIM and AIM-16 are the exception: each is given the cells of the other's block too, so an AIM block and an AIM-16 block that order one cell differently both take the order of the block listed first, with one warning for each program; a block headed for both programs that lists a set twice gives one warning for each program too. A cell reading `Core units: 48` (or `Required units 48`) in any cell of a program's block (column A included) is that program's core-unit target (1..400) and fills the program-settings table; `Total units` / bare `Units` lines are ambiguous and only warned about, `Elective …` lines are never a target, a per-course units column is never summed nor warned about, a merged column-A note is read once (on the block's first row), and two core lines in one block that disagree are both dropped with a warning. |
| Room capacity.xlsx | `Room Number` + `Capacity` (NBSP-tolerant). Joined via `Building Id` + `Room Number` (`HBH` + `1002.0` → `HBH 1002`). Erin’s typed room Capacity is compared; disagreements are warned and the sheet wins. Round 9: a capacity edited in the app (Rooms page) wins over the sheet's for that room, matched by name with spaces and punctuation ignored; round 10: it is named only when the files say another number ("Room HBH 1006: the room sheet says 38, your saved capacity is 30; kept 30", or "the courses tab says" when no room sheet row names the room), and the convert's answer lists those rooms as `room_drift` `[{room, sheet, saved, typed}]`. The limit is the smaller of the Maximum Enrollment and the room's seats; a room smaller than the max is warned ("Room HBH 1006 seats 38 but 90-819 A has max 40: the room's 38 seats are the limit."). |
| Master sheet | Tab `courses` (lowercase): combined key `90401 A1`, Actual/Maximum Enrollment, Building Id + Room Number, `-1` units, padded TBA. Tab `Students` as above. Ten `NNNNN exemptions` tabs: `Andrew ID, Last, First, Degree Program Track Code, exempt/placement`. One cell reader reads the Students tab and every exemptions or placement tab (2026-11-20; the cases are in `tests/fixtures/exemption_cell_vectors.json`). A cell that starts with Exempt, Exempted, Waived or Waiver (any case, words after it allowed, such as `Exempt - passed exam`) means exempt from the course the tab names, or (review, 2026-11-21) from the course it names when that is another course of the same either-or cell (`Exempt from 90-707` on the 90711 tab is an exemption from 90-707). For a single-course requirement no course of it is scheduled; for an either-or cell with several courses the saved exempt answer for that program and cell decides (none of its courses, or just the named one and another course of the cell instead). `exempt from 90711` is an exemption, never a placement into 90-711. A course number (`90711`, `90-711`) or a section (`90711 A`) places the student in that course. A dash pasted from Word or email (an en dash or a minus sign) and full-width digits read as a plain `-` and plain digits. Any other cell (two courses, `see note`, `pending`, a question mark, Exempt with what looks like a section, a student listed on a tab with a blank cell) is not used: Upload asks about it under Questions about the exemptions sheet. Two tabs (or two rows of one tab) that give one student different results for one requirement are asked too, and the build uses neither until Erin chooses. When the student's program lists one course of the set (MS-DA lists 90-777), Erin's answer is written against that course too: an exempt answer gives no course of the set, and a takes answer for another course replaces it. Hidden tabs are skipped. The Students tab's section letters become locked placements on the first build unless the switch on Upload is off; the stored-schedule review separates section keys listed as TBA (no meeting time) from keys missing on the courses tab. A Students row with no program / track is left out with a warning that names its Andrew ID (round 8.1): `master sheet row 7: test0004 has no program / track; row left out`; a Test term's blank-ID row (given a placeholder ID) keeps `master sheet row 7: no program / track; row left out`. These rows form the `missing_program` group (level error); Upload asks before it builds without them. |

**Preferences tabs** (2026-11-20, the build plan 4). A Master sheet tab whose name contains `preference` (any case,
such as `Statistics preferences` or `95-710 Preferences`) holds one row per student per requirement. Columns: `Andrew
ID` and a value column (a header with `preference`, `course`, `section` or `choice`, or the only column left once
Andrew ID, Last, First, Name and Degree Program Track Code are set aside, when at least one of its cells reads as a
course, a section or Exempt; an Email or Notes column is never read). The headers are on row 1. The value is a course (`90-707`) or a
section of a course (`90-707 A`), read with the same cell reader as the exemptions tabs. Such a tab is never read as
an exemptions or placement tab. A row with a blank Andrew ID or a blank value gives nothing. A hidden tab is not read.
A tab whose columns cannot be used, or whose row 1 is blank, is named on Upload as not read, with what it needs. A preference is not used, and
Upload says why, when: the Andrew ID is not on the Students tab; the cell cannot be read; the cell says Exempt; the
course is not one of the tab's requirement; the student is exempt from the requirement or placed in it (the exemption
or placement always stands; review, 2026-11-21: a student marked exempt from another course of their own program's
either-or cell keeps a preference for one of its other courses, used only when that cell's answer is "Just the named
course", note `if_moved`); Upload asks about the student's cells for it; the course is the only one of its
requirement and no section is named; the section is not on the courses tab; another row gives the same student a
different value for the same requirement (neither is used); or the student has more than 12. The rows that can be used
are stored on the dataset as `preferences` (Andrew ID to values); the notes are shown on Upload only and never stored.
The build uses them only with the Build page's policy on (2. Policies), off until the rule is confirmed.

**Mini** — one rule on every path (2026-11-05, `scheduler/timeparse.py mini_of`; the
school workbooks from Drive or an upload, the Conflict Sheets and a sections CSV all use it): the half of the semester
comes from the **section letter's trailing digit** — odd (`A1`, `A3`, `B3`) is mini 1, even (`A2`, `A4`, `H2`, `AA2`)
is mini 2; 1–4 are the office's letters and 5–9 follow the same parity; a letter with no trailing digit (`A`, `B`, `Z`)
is the full semester (mini `F`, never Friday). A `Session` / `Mini` column, where a Master variant or an export has
one, is read **only as a fallback** for a letter with no digit (`Mini 1`, `M2`, `1`, `A3`/`A4`, `Full`, Tableau's
`AA`); it never overrides a letter digit. A cell it cannot read (`Session 3`, a date) leaves the full semester and is
named on its row. Two sections in different halves at the same clock time are never a conflict.

**Term words** are read from the files and compared with the term on Upload: from Curriculum map cells, Conflict
Sheets tab names and header rows, and the four file names. A file name is read without its folder and its `.xlsx`,
`.xlsm`, `.xls` or `.csv` ending; a lower-to-upper join is split (`MasterSP25` → `Master SP25`) and
`_ - . , ( ) [ ] +` count as spaces (round 8.1). It takes a season word (`fall`, `autumn`, `spring`, `summer`,
`aut`, `spr`, `sum`) with a 2- or 4-digit year (`Spring2025`, `Fall25`, `Autumn '25`), a short code in capitals
(`FA`, `SP`, `SU`, `F`, `S`, `M`; `M` is summer: `SP25`, `F25`, `M26`) or `fa`, `sp`, `su` in any case (`sp25`),
or the year first (`2025 Spring`). Only years 2020–2039 count, so a room or course number is never read as a year, and a
year with no season (`Master sheet 2026`) is no hint. Each hint's source is `<Slot> file name` ("Master sheet file
name"). Cell and banner hints are read as before.

**Program names** differ across files. One editable table (`scheduler/program_aliases.py`) maps them: `MISMBI` → BIDA, `MSAISM16` → AIM-16, `HCAIT` → HCA, `MS,MS3,MS-DC` → MSPPM, `DA` → MS-DA, `MPM  PT` → MPM.

**The demo workbooks** (`scheduler/school_synth.py`; round 8.1 changes):
- New sections `90-713 A` (MW 12:30–1:50, HBH 1202, max 50) and `90-714 A` (TR 12:30–1:50, HBH 1204, max 60) on the
  `MS,MS3,MS-DC` and `DA` tabs and the courses tab, so the MSPPM and MS-DA course choice has a section on both sides;
  `90-836 A` (HCAIT tab, TR 2:00–3:20), `94-879 A2` (AIM tab, MW 2:00–3:20) and `95-703 B` (HCAIT tab, TR
  12:30–1:50).
- Courses-tab rows with a max for `95-703 B` (max 50, 6 enrolled, HBH 1206) and `95-891 C` (max 40, 4 enrolled, HBH
  1005); `95-891 A` / `B` now have 3 / 4 enrolled. ODI (`94-700 A1` / `B1` / `H2`) has 3 / 5 / 4 enrolled. `95-877 A`
  moved to TR 9:30 and `95-752 A` to MW 11:00.
- Students tab: a section letter only for a course the student's program lists (ODI for MSPPM, BIDA and MEIM; Intro
  to AI for AIM and AIM-16; `95703 B` for HCA). MSISPM students carry `90812 A`, and a new `91801\nStats` column gives
  MPM students `91801 A`. Every one of the 12 students has at least one letter. With every course choice set to the
  optional override **Either: fill by seats** (the demo's check; without it each cell takes its first course), a build
  that keeps the letters keeps 23 of them, places everyone with no time conflict
  and a max section spread of 2 or less.

## programs

One row per program × required first-semester core course.

| column | example | notes |
|---|---|---|
| program | `BIDA` | |
| course | `95-891` | |
| sheet | `HCAIT` | optional; the office's Conflict Sheets tab (Convert fills it); the export names its tab with it. Read only under this exact name (or `tab` / `conflict_sheets_tab`) |

## program_settings

| column | example | notes |
|---|---|---|
| program | `BIDA` | |
| core_unit_target | 48 | reported against each student's scheduled units |
| elective_units | 6 | units left open for electives |
| advisor_emails | `a@cmu.edu; b@cmu.edu` | "To" line on the advisor workbook |
| director_emails | `d@cmu.edu` | "CC" line |

## exemptions

| column | example |
|---|---|
| andrew_id | `abc12` |
| program | `BIDA` (optional) |
| course | `95-796` |

## Re-importing an edited schedule

Download the **working copy** (`schedule.xlsx` or `assignments.xlsx`) on the Export page, change
the `section` column (on the *Assignments* sheet of the workbook), and bring it back on the Re-import step. Changed rows are checked one by one: valid ones are
applied as locked edits, rows that would cause a conflict or name an unknown section are rejected with the row
number and reason, and students missing from the file are left as they were. Applying creates a new run. A DRAFT or
PRACTICE stamp sits on the separate *Cover* sheet, so stamped copies re-import fine.

Note, 2026-11-20. The Export page has no Re-import step today: no page sends a re-import. The rules above are what the
engine's `reimport` op and the server still apply if one is sent. A row that would put a room past its seats is
rejected there, with no question. A room past its seats is otherwise a warning a person can confirm: a change made by
hand in Students, an undo or a restore asks first, and Mark final asks about each such room.

## Exported workbooks (what changed in round 8)

- **File names** start with `DEMO_` (a demo term) or `TEST_` (a test term): the engine's downloads
  (`TEST_advisor_BIDA_Fall_2027_run3_FINAL.xlsx`), the program-files zip (`TEST_program_files_DRAFT_run3.zip`) and the
  workbooks in it, the History workbooks and the filed copies under Files
  (`TEST_[FINAL-]{term}-{program}-{kind}[-r{n}v{m}]-{YYYYMMDD-HHMMSS}.ext`). Real data: no prefix. Round 10: a run's
  output also names the run and version it was made from (`-r3v5`, the same "Run #3 v5" as its Cover), and a filed
  name is at most 180 characters (a long term, program or kind is shortened first).
- `section_capacity.xlsx`: a **Room seats** column right after **Max**. Max is the limit (round 9: the smaller of the
  Maximum Enrollment and the room's seats); Room seats is the room's size.
- The Students sheet of `schedule.xlsx` and the Units & flags and Details sheets of the advisor workbooks: a **track
  (as uploaded)** column right after program, present only when some student's Master-sheet code was mapped to another
  program; the `core_unit_target` and `units_vs_target` columns are absent when no program has a unit target.
- `conflict_sheets.xlsx`: Day and its times hold the meeting with the most class time per week (then the one on more
  days, then the files' order), Review the
  next one, and a last column **Also meets** anything further (`T 11:40AM-12:40PM; …`). Every regenerated workbook has
  a Cover whose last line reads "Regenerated by the scheduler from this run (tabs are program codes; the office's
  original tab names and colours are not reproduced)."
- **School master workbook** (Export; the office's own Students tab filled in, in the browser): a cell is cleared with a
  value-less `<c r s/>` (style kept); a cell the template lacks is created in row and column order with the column's
  sample style (the first prefilled data cell; round 8.1: the most common placement style, below), a missing row in
  order; `xl/workbook.xml` gets `<calcPr
  fullCalcOnLoad="1"/>` on every write (set on an existing calcPr, else inserted after definedNames, externalReferences,
  functionGroups or sheets); `docProps/core.xml` gets a `dc:description` such as "TEST DATA · DRAFT · Run #3 v2" (the
  part and its relationship are added when missing; nothing on a real FINAL master); the original tab name is kept.
  An EXEMPT cell is left alone unless the run gives the student that column's course and the run's dataset does not
  exempt them from it (an exemption answered "takes" on Upload, or a cell naming another course of the either-or cell,
  such as `Exempt 90707` under 90711 for a student who takes 90-711 under "Just the named course"): then the run's
  section is written over it. The filed copy has name cells blank and, on a pseudonymised term, hashed Andrew IDs.
  Round 8.2: the same mark is also a last tab the workbook opens on, named like the description without its run
  ("TEST DATA · DRAFT", "DRAFT", "TEST DATA"; " (2)" added when a tab of that name exists, ignoring case): a red tab
  colour (`FFC00000`), the description in A1 as a bold 20 pt red inline run, one plain line per row below, column A 100
  wide. Its part is the smallest free `xl/worksheets/sheetN.xml`, with the Students sheet's content type and
  relationship type and the next `sheetId`; every `workbookView activeTab` points at it (`<bookViews>` is added before
  `<sheets>` when missing) and `tabSelected` comes off every other tab. A later export finds an earlier tab by its A1
  (exactly a description the app writes), never by its name or part, and removes it with its `<sheet>` entry,
  relationship, content type, the parts only it used and its shared strings; a defined name local to it goes, later
  `localSheetId`s, `activeTab` and `firstSheet` move down, and an open tab that went becomes Students. A real FINAL
  master gets no tab. `xl/styles.xml` and `docProps/app.xml` stay as they were, and the data tabs keep their names, rows
  and columns. A workbook that would pass 200 parts gets no tab, and the download note says so.

## Exported workbooks (what changed in round 8.1)

- **School master workbook, newly filled cells.** A cell that had no value and gets one (the office's styled blank,
  or a cell the template lacks) takes the most common style of its column's filled cells that are not EXEMPT,
  Exempted, Waived or Waiver, else the most common such style across the course columns written. A prefilled cell the
  run writes over keeps its own style.
- **School master workbook, the highlight** (Export's **Highlight what this run changed**: on by default for a draft
  or test run, off by default for the FINAL master, switchable for each download). The cells the run fills, writes
  over with another section or clears get a
  light-yellow fill on top of their own style. `xl/styles.xml` (the styles part the workbook's relationships name) then
  changes too: one solid fill (`fgColor rgb="FFFFF2CC"`) is appended to `<fills>`, and one copy of each distinct base
  `<cellXfs>` entry using that fill (`applyFill="1"`) is appended to `<cellXfs>`; both `count` attributes are set to
  the real number of children, and namespace prefixes are kept. Without the highlight, `xl/styles.xml` stays byte for
  byte. Each highlighted base gets two entries, the base again and then its yellow copy, so a later export of that
  download recognises the app's own highlight and starts from the base style (old yellow is removed). A workbook with
  no styles part, or a styles part with no `<cellXfs>`, is written without the highlight, and the download note says
  so; a styles part with no `<fills>` gets one. A macro-enabled Master (`.xlsm`) keeps its content type and downloads
  as `.xlsm`. The filed
  copy is unaffected: it is rebuilt from the Students tab's values alone, so it has no styles.

## Stored shapes (round 8)

- A version written by an Ask Apply carries `via: "ask"` and `plan {id, request, intents}`; the undo of one carries
  `via: "ask"`, `revertOf` (the version it undid) and `changes` (the rows that went back). `changes[]` rows may carry
  `kind: "add"` with `to: null` (a course added back, needs a section); an unplaced row may carry the reason "added
  from Ask".
- A dataset built for a run from the latest upload plus the course picks is `derived` and names its `baseDatasetId`;
  `inputs.students.programMap` holds the program-code picks confirmed on Upload (codes and program names only).
- 2026-11-21: a course pick (`terms/{t}/choice_decisions/{id}`) saved through Upload's optional override carries
  `override: true`, written by the server. A stored pick without it was saved under the old "which default" question:
  it is kept and shown on Upload as no longer applied, and no build writes it into the derived dataset.
- Dataset JSON v1: a section may carry `room_capacity` (an integer ≥ 0, written only when > 0), `max_enrollment`
  (round 9: the Maximum Enrollment as typed, written only when > 0) and a student `track` (at most 40 characters,
  written only when set); older datasets keep their hash. A dataset from round 9's validate carries `records_max: true`,
  so a build knows a section with no `max_enrollment` has none typed.

## Rooms, units and rosters (round 9)

- **Room capacities edited in the app** (the Rooms page; admins and above) are kept once per workspace, by room name
  with spaces and punctuation ignored (`HBH 1006` = `hbh-1006`), as whole seats from 1 to 2,000; clearing one goes
  back to the room sheet's number. They apply at the next Convert on Upload (the engine's `room_overrides`) and at
  every build (the build reads them fresh and works each section's limit out again from its typed `max_enrollment`).
  A dataset uploaded before round 9 has no typed max: an edited room only lowers its limits until it is uploaded again.
- **Units against the target**: one formula everywhere, `units + freed - target`, where freed are the units of the
  courses the student is exempt from, except a course whose every either-or requirement the student still takes
  another course of (moved off it under "Just the named course", or a pick): that requirement already counts through
  the course they take. A course that also sits in a requirement the exemption waives ("All of them") still frees its
  units. A target of 0 or none is no target. Targets set for a term in the app win over
  the programs file's at every build. The advisor workbook names the students below the target on its Cover
  ("N student(s) below the unit target — see 'Units & flags'"), adds a **Below target** column ("Below by 12") and
  fills those rows light red.
- **Rosters for professors** (Export › Rosters for the Student Services Suite): `section_roster.xlsx` for one section
  (`{TEST_|DEMO_}95-703 A roster_{term}_{run}.xlsx`): Cover (stamps), **Section** (Course, Section, Title, Mini,
  Units, Meets, Room, Students) and **Roster** (Andrew ID, Name, CMU email `andrewid@andrew.cmu.edu`, Program,
  Meetings, Room, Mini / units; a Test term's placeholder ID `rowNNNN` gets no email). `section_rosters.zip` has one
  such workbook per section with students (`TEST_95-703 A roster.xlsx`). The single roster is filed under
  Files › All programs; the zip is not filed.

## Decisions for Erin to review

Shipped defaults so the four school files run without waiting. Override any of these.

| Topic | Decision |
|---|---|
| Exemption tab values | `exempt` / `EXEMPT` = waive the tab course (and its placement group). A course number (`90711` or `90-711`) = place into that course. Last/First required then dropped. Sample tabs were empty. |
| Program aliases | Single table in `scheduler/program_aliases.py`. `MISMBI` → BIDA, `MSAISM` → AIM, `MSAISM16` → AIM-16, `HCAIT`/`MSHCAIT` → HCA, `MS`/`MS3`/`MS-DC`/`MS,MS3,MS-DC` → MSPPM, `DA` → MS-DA, `MPM  PT` → MPM. AIM and AIM-16 stay distinct; they share conflict-sheet offerings. An exact alias is applied as it is; `MS`, `MS3`, `MS-DC` and any other guessed or unknown code wait for confirmation on Upload before Build (round 8). |
| Soft-constraint weight | `weight_avoid_if = 12`. Nudges “avoid X if in Y” notes. Never makes a seat infeasible. Not a slider. |
| Capacity | Round 9: the limit is the smaller of the Maximum Enrollment and the room's seats (the capacity edited in the app first, then the room sheet, then the typed `room Capacity`); the one that is known when the other is not; a typed 0 max is flagged and the room's seats stay the limit (a limit of 0 would mean no max; take a closed section off the courses tab). Typed vs sheet disagreements (e.g. HBH 1006 typed 34 vs sheet 38) are warned and the sheet wins; a room smaller than the max is warned and the room is the limit. |
| Mini | Every path: the section letter's trailing digit (odd `A1`/`A3` = mini 1, even `A2`/`A4` = mini 2; none = full). A `Session` / `Mini` column is a fallback for a bare letter only (`Mini 1`, `A3`/`A4`/`AA`, `Full`); it never overrides the letter. |
| Workspaces | Listed staff (Access admin/editor + `.edu`, or super admin) get a personal workspace on first visit. Invite only people already on the staff list (editor default, or admin). Unlisted addresses are refused. Super admin still owns app-wide Access. Being `.edu` alone is never enough. |
| Assistant | Off until the App owner enters a model key under Settings › Model key and turns it on (round 6; the `ASSISTANT_LLM` flag and browser-side keys are gone). |
| Manual edits | Move / add / drop / swap / place / override from Students or a class on the grid. Preview shows conflict and capacity; save-anyway is allowed with a warning. Manual placements lock so a re-run keeps them unless unlocked. Every save is a version (who, when, before/after) and can be undone. Edits appear in every export. |
| Exports | Every download is Excel (`.xlsx`) with named sheets and headers. CSV/TXT downloads are gone. Re-import still accepts an edited `.xlsx` (or a leftover `.csv`). |
| Programs to schedule | A Build schedules every uploaded program that has students and cores. Leftover `programsInScope` (old BIDA+MISM “pilot”) is ignored. |
