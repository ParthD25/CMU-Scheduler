# API contract

The single source of truth for the browser, the Next.js route handlers (`src/app/api/**`, `src/lib/store.ts`) and the
Python engine (`api/engine.py`, `scheduler/webapi.py`). TypeScript mirror: `src/lib/types.ts`. Typed client:
`src/lib/api.ts`. If code and this file disagree, change this file first, then the code.

**2026-11-05 (the owner's upload lifecycle rule: first setup, then only what changes).** A workspace's first build
needs every school workbook once; after it the Room capacity workbook is optional and the Curriculum map is needed
only while core lists are missing. The rooms: a dataset saved with `roomSheet: {filename}` (the browser sends it when
`dataset.rooms` came from a Room capacity workbook in that convert) makes those rooms the workspace's **rooms on
file**, `workspaces/{w}.roomSheet = {rooms: [{room, seats}], filename, termId, termName, datasetId, uploadedBy,
uploadedAt}` (the whole list, replaced by the next workbook; never written by a derived dataset, a dataset without
rooms or one whose rooms were reused). `GET /api/terms/{t}/rooms` answers it as `roomSheet` (null before the first
upload); Upload's convert sends `roomSheet.rooms` to `school_bundle` as `room_sheet` when no Room capacity workbook is
in the slot, and the engine uses them as the room sheet (`rooms_source: "on_file"`; a workbook in the slot wins,
`"workbook"`), so `Dataset.rooms`, the limits and the drift notice are as with the file. `PATCH /api/terms/{t}/rooms
{room, remove: true}` (admin, edit rights) takes a room off the rooms on file and clears its saved capacity: one
`settings.room_removed` chain entry `{room, onFile, saved}` and a `room_removed` audit row (`meta {room, onFile,
saved, scope: "workspace", workspaceId}`); a room neither on file nor saved writes nothing. The Build gate
(`upload-state.ts requiredSchoolSlots`, `programsWithoutCores`): the Master sheet and the Conflict Sheets every term;
the Curriculum map while `term.programs` is empty, and a checked dataset with students in a program that has no core
list never builds (the engine only warns); the Room capacity workbook while the workspace has neither rooms on file
nor a saved capacity. `validate` with both a `programs` file and `fallback_programs` now merges them (a program the
file lacks comes whole from the fallback; one in both keeps the file's cores plus the fallback's, and the fallback's
settings where the file has none); the browser sends the term's `programs` as the fallback whenever no Curriculum map
was dropped, so a programs slot the convert filled from seminar cores alone no longer replaces the term's core lists.
A programs file chosen by hand, or a Curriculum map in the slot, stays the whole truth (no fallback sent). The choices
go with the cores (Codex review of PR #131): those core lists hold both alternatives of every "course A or course B"
cell, so a convert with no Curriculum map in the slot also sends the term's saved choice items that a Curriculum map
gave (`choices.ts curriculumChoicesOnFile` → `school_bundle.choices_on_file: [{program, courses, label}]`, at most
200); the engine makes them this term's placement groups and choice items by the same rule as the map's own cells (the
same item ids, so the overrides on file still apply, while a pick saved under the old "which default" question still
does not; titles and availability from this term's sections; source `"Curriculum map on file"`). Without them the
fallback cores would require both alternatives. A map in the slot ignores them.

**2026-11-05 (room edits through Ask; the owner's rule: after the first setup, staff add, remove or resize a room on
the Rooms tab OR ask the chatbot, never by re-uploading a Room capacity workbook).** `POST /api/assistant/ask` reads a
sentence about a room BEFORE the term words, the student forms, the data answers and the model (`src/lib/ask-rooms.ts
parseRoomCommand`; a room is a building code and a number, "HBH 1002", "hbh-1006", "HBH A301"): `room_set` ("set HBH
1002 to 40 seats", "HBH 1002 has 40 seats now", "change HBH 1002's capacity to 40"), `room_add` ("add room HBH 2008
with 35 seats"; without a count the answer asks for it), `room_remove` ("remove room HBH 2008"), `room_clear` ("clear
HBH 1002's capacity", "use the sheet's number for HBH 1002"), and the reads `room_list` ("what rooms do we have") and
`room_seats` ("how many seats does HBH 1002 have", "what is in HBH 1002"). Reads answer from the store for every
staff role, read exactly as the Rooms page reads it (`rooms.ts roomRows` on the term's newest files, the workspace's
saved capacities, the term's section maxes and moved sections): the seats in effect, where they come from (the
files, or a saved capacity), and the sections in the room with their limits as the next build works them out. A write
answers `{answer, plan: null, source: "rules", roomPlan: RoomPlan}`, `RoomPlan = {kind: "set" | "add" | "remove" |
"clear", rows: RoomChangeRow[], intro, canApply}`, `RoomChangeRow = {key, room, before, after, action, expect,
sections: {key, limitBefore, limitAfter, enrolled}[], red, isNew, onFile?}` (`before` / `after`: the seats in effect, null for
none known / the room leaving the list; `action`: what Apply saves, null = clear the saved capacity; `expect`: the
saved seats the preview saw; `red`: the new seats fall below a section's current count, the run's placed students
plus the files' enrolled; `onFile` (PR #131 review, Codex): the room is on the workspace's rooms on file, so Apply is
the Rooms page's own Remove, `PATCH …/rooms {room, remove: true}`, with its `settings.room_removed` entry and
`room_removed` row, no Undo); the answer is the card's `intro`, which names the room, the seats before and after, the
limits that move, and ends "Nothing changes until you press Apply; the next Build uses it." The card goes only to an
admin with edit rights (`canApply`; the Rooms page's own rule): anyone else gets `"Read only: an admin changes room
capacities."` with the room's seats as they are. Apply is the Rooms page's own route, `PATCH /api/terms/{t}/rooms
{rooms: [{room, seats: action, expect}], via: "ask"}` (2026-10-30's batch form): the same `requireRole("admin")` and
edit-rights gate, the same `roomCapBody` validation, one transaction with its `settings.room_capacity` chain entry
`{room, before, after, via: "ask"}` and `room_capacity_changed` audit row (`meta.via: "ask"`; History and the change
log say "Every term of this workspace · via Ask"), a room someone changed since the preview skipped and named; Undo
sends the saved values back the same way. The card's words after Apply: "Saved HBH 1002: 38 seats → 40 seats. The
next Build uses it." (a removal: "Removed HBH 2008 from the room list; its saved capacity went with it."; a room taken
off the rooms on file: "Removed HBH 1004 from the rooms on file; every later term starts without it. To bring it back,
say: add room HBH 1004 with 60 seats."). "Remove room X" follows the Rooms page's Remove rule: a room with sections in
it says to move them first; a room on file for the workspace that nothing uses this term (on a term with no files
yet, or one whose own files name it too: they keep it until their next upload) is a `remove` card with `onFile`; a
room only the term's files name is refused ("… is in this term's files, so it can't be removed"). The server reads the
workspace's rooms on file (`roomSheet`) beside the term's own files, never as them (`RoomWorld.sheet`). The
Rooms page's refusals hold: a room only the term's files name is never removed ("a re-upload would bring it straight
back"; with a saved capacity, the way back to the files' number is named), a room with sections in it says to move them first,
the same number again is "Nothing to change", a count outside 1–2000 is the route's own 400 sentence. Removing a
room or setting seats below a section's count asks the drawer's confirm first (as a plan's rows in red do). The
saved capacity reaches the next build as before: `build-choices.datasetWithChoices` reads `GET …/rooms` and applies
`withRoomCaps`, and Upload's convert sends `roomOverrides` to `school_bundle` (`apply_room_caps`). The no-model
hints list the room forms; the model's instruction answers a room sentence it is given with the typed forms.

**2026-10-29 (the owner's decision: the app sends no email).** Gone: nodemailer and the Gmail sending account (`SecretsChange`
kind `smtp`, `POST /api/settings/secrets/test`), `GET/POST /api/terms/{t}/email` (the program-file send and its send
log), `GET/PATCH /api/email/settings`, `POST /api/email/notify` (build notes), `POST /api/access/advisors/invite`
(the invite send; Copy invite text stays), Mark final's `notifyAdvisors` and the `advisor_notices` dedupe, the
change-request and staff access notes, the ownership-transfer notices, the operator sign-in alert and the
integrity-alert email. Kept: every address as an identity, the per-program To/CC as text for the message to paste (now
`GET/PATCH /api/settings/program-recipients {programRecipients?, programRecipientsPatch?}` + `workspaceId`, the
same `settings.email_program_recipients` chain entry), Export's zip + `message_to_paste.txt`, Copy recipients, the
mailto link per program, the sign-in line (through `POST /api/access/advisors/check`) and `mark_sent`. Legacy
`email_log` rows and `email.*` / `settings.smtp_*` / `operator.signin_alert` entries stay readable; nothing writes
them. Older entries below that describe a send describe what the app did before this date.

**2026-11-05 (Set B QA, Files auto-store: every run output is filed or has a gap on record).**
- **Filing pending.** `POST /api/terms/{t}/runs` and `PATCH …/runs/{r}` `{status: "final"}` write one
  `archive_pending/{sha256(key)}` doc per output the browser is expected to file (`archive-naming.ts
  expectedRunOutputs`: `advisor_{P}.xlsx` per program the run covers, the five school-wide exports under All programs,
  `cheat_sheet.xlsx` per program; `final` says which batch), in the run's own transaction. `POST /api/files` with
  `source: "run"`, or `source: "export"` for the same run's output downloaded from Export (PR #131 review: before,
  only a run filing matched, so an export filed after a closed tab left its overdue record behind), deletes the
  output's record in the filing's transaction (the body may carry `final: true` for a FINAL run's copy; the server's
  advisor filing passes the run's status itself), an "unchanged" answer clears it too, and a gap report
  (`failure: true`) replaces it. PR #131 review (Codex): the gap report carries the same `final` (the browser sends
  the batch it was filing; the server's advisor filing and a filing the server refused use the run's status), and
  replaces that batch's record only: the run marked final while its draft batch was still filing used to lose the
  FINAL record to a draft filing's failure, and a late draft success then cleared the gap. A report without `final`
  (a tab opened before the field existed) still replaces both batches' records. Mark final replaces the draft batch's records with the FINAL batch's; Undo
  final removes them. A record older than 10 minutes (`archive.ts FILING_DEADLINE_MS`) is a gap the pages show as
  "the filing did not finish" (a reload or a closed tab mid-filing used to leave the rest unfiled and unreported).
- **`GET /api/files` and `GET /api/files?failures=1`** add `pending: ArchivePending[]` (`{id, termId, runId, versionId,
  kind, program, final, createdAt, deadlineAt, overdue}`; `?termId=` answers `pending: []`). The post-build notice
  follows `pending` until nothing is in progress instead of polling for 30 s; its "File this run's outputs now"
  re-files exactly the missing outputs from the stored run (`auto-archive.ts refileRunOutputs`: the run, its head
  version and dataset read from the server).
- **`DELETE /api/files/failures/{id}`** (editor or above, a current member of the record's own workspace, else 404;
  the operator as on every Files route) dismisses a gap (`archive_failures`) or an overdue pending record
  (`archive_pending`) that will never be re-filed, with a `workspace.file_gap_dismissed` chain entry in the same
  transaction; 200 `{id, pending}`. 2026-11-19 (review of #146): a pending record still inside its deadline
  (`archive.ts FILING_DEADLINE_MS`) is a filing in progress, not a gap, and is refused with 409 `"This file is still
  being filed."` (checked after the workspace check, so another workspace's record stays 404; the record stays and
  nothing is written to the chain). Refused at the day's activity limit like every change (429).
- **`DELETE /api/files/failures?termId=`** (2026-11-14; guarded the same way) dismisses every gap of one term and
  its pending records past their deadline (a record still inside it is a filing in progress and stays), at most 400
  per call, with ONE `workspace.file_gaps_dismissed` chain entry (`details: {gaps, pending, files, runs, unlogged,
  unloggedFiles?, more}`: up to 20 distinct names as the Files page shows them, up to 20 distinct run ids, and how many of the
  gaps were recorded at the day's activity limit, with their names; each name or id is cut short and the lists are
  halved until the details fit under the chain's limit, so the counts always reach it whole) in the same transaction; 200 `{termId, gaps,
  pending, more}` (`more`: some are still on record, dismiss again). 404 `"No filing gaps are listed for this term."`
  when it has none on record; 404 `"Workspace not found."` when they are another workspace's (as every Files route).
  The Files page's "Dismiss all for this term" sends it; it exists because the test terms built on previews before
  PR #132 left dozens of gaps each on the real workspace (their engine call got Vercel Deployment Protection's 401).
- **The activity log's daily cap no longer loses a file.** At the cap the filing itself is still refused (429, fail
  closed), but the gap report is written as the gap doc alone, marked `unlogged: true` (no `workspace.file_failed`
  entry; the Files page shows it like any other gap, with the limit as its reason, and File-now re-files it the next
  day). Before, the report was refused too and the file went missing with nothing on record. Every other failure
  (the chain busy, the daily quota, a missing key) is still a 503 the browser retries.
- **Export page:** a failed pre-flight (`engine export` with no `file`) shows "The checks could not run: …" with a
  Try again, and the Mark-final reason says so, instead of "Checking this run…" standing for ever.
- The backup script's `archives` set now includes `archive_pending`.

**Oct 2026 (Erin / Parth):** gender is not used anywhere. A gender column in an upload is ignored; dataset students are
`{andrewId, program}` only and any `gender` / `genders` / `sex` key is 400. Unknown settings keys are ignored. Terms are scoped by `workspaceId`; invite-by-email
workspaces live at `/api/workspaces`. The LLM assistant is 404 unless `ASSISTANT_LLM=1`. Dataset v1 may also
carry `placements`, `placement_groups`, and `soft_constraints`.

**2026-10-19 (Erin's answers):**
- **The room-seat rule** (the Builder's decision, 2026-11-06, PR #131; the live Set B QA, 1 -> 69 unplaced; broadened
  the same day: the office's own load no longer gates it, since 90-777 A1 at 39 office rows + 1 of 40 left 18 students
  unplaced with 50 seats in the room): once a section's max is full, whoever filled it, a student with no seat under a
  max anywhere may be seated there up to the physical room's seats, never past the room,
  never past a room shared at that moment (`occupancy.Occupancy.raise_to_room`; the room pools keep gating), and never
  into the seats the room's other classes may still fill up to their own maxes (PR #131 review: the ceiling is the
  room's seats less each partner's max, or its office load when already past it; `room_ceiling_for` says why a section
  was or was not raised: raised / no_max / no_room / no_bigger / partners, and names the room that bound). The max
  stays the planning target: such a section is taken only when no section under its max fits (PR #131 review, Codex:
  every chooser, `_best_section`, the repair's targets, an "either" pick, the rebalance's destinations and a long-day
  move, takes a conflict-free seat under its own max first, whatever the soft costs say, and a raised section's seat
  past its max only when there is none: `engine._under_max`; before, the Friday-overlap cost could outrank the balance
  gap and seat a student at 21 / 20 while a sibling had a legal seat), its seats past the max count as over the max in
  every figure, and a fill-by-seats split counts its seats under the max only (`seats_under_max`). Conservative: every room the section meets in must have known seats (the smallest counts; a
  placeholder room or a TBA section is never raised) and the ceiling must hold more than the max. The answer carries
  the raised sections (`Schedule.room_ceilings`, not in JSON) and `warnings` gets `"N section(s) whose max was full took
  students up to the room's seats, never past the room or past the seats its other classes may need …: 90-777 A1 (max
  40): 50 / 50 seats in HBH 1202, …"` (`webapi.room_raised_note`; a ceiling below the room reads "50 / 46 of the 60
  seats in … this class may use"). The build seats nobody past a room: the "Allow seats over the max" escape hatch is gone
  (2026-11-10). Live Set B: 3,780 / 3,789, 9 unplaced (8 MS-DA, 90-777 A1 at the room's 50; the BIDA 95-703 deadlock).
- **The room is the hard ceiling; the max is the planning target** (the capacity rule, restated 2026-11-09; HANDOFF
  "The capacity rule"; it was "the max is a hard ceiling" on 2026-11-05 and "a hard limit whenever a feasible
  placement exists" before). `capacity` is the smaller of the typed max and the room's seats and is where even fill
  aims; a room shared by several sections at one moment holds no more than its seats in all (`occupancy.Occupancy`).
  By default the engine never seats a student past the room-seat rule below: a student whose course has no seat left in any section they can take is an unplaced row whose reason starts
  `no seat` and names each section with its numbers (`"no seat: every section of 94-804 is full — A1 full (40 / 40);
  B1 full (40 / 40)"`, or `"no seat for this student in … — A full (5 / 5); B blocked by …"` when a clash is in the
  way too; a room that binds reads `"150 / 150 in HBH A301 (150 seats)"`). Such rows are retried like any other. The
  setting `allow_over_capacity` that brought back the old last resort (a seat past the max and past the room) was
  removed on 2026-11-10 (live Set B seated 90-777 A1 at 58 in HBH 1202's 50 seats with it on); a request that still
  sends it gets the plain build (§1 settings). A within-capacity repair is tried before a raised seat past a max
  (before 2026-11-05 the first step already accepted a full section).
  `section_report` rows carry `capacity_status` (`over_room|over|full|near|ok|unknown`, near = 90%), `over_by`,
  `programs` and `capacity_note` (plain-language why a section is over: the office's own rows past a max, or a raised
  seat). PR 4a.1 (2026-11-10, GAP 2): `over_room` when the row is in one of the figure's room events (`room_event`
  non-empty: the room's real occupancy past its known seats at a moment, `Occupancy.room_events`, never the binding
  side, which mixes in the sum of the pooled sections' maxes), ranked first; its `capacity_note` starts "OVER ROOM: 50
  / 45 in HBH 1202 (+5); also over the max 50 / 40 (+10)." The Section capacity workbook (Status "OVER ROOM", red, first),
  the schedule workbook's Sections sheet, the program workbook's Section loads (and its "Over max" sheet) and Results'
  Section capacity panel (`capacity.ts` status `over_room`, "Over room") all read it. PR 4a.1 review: the program
  workbook's "Over max" sheet has a Status column after Title (OVER ROOM rows first, then OVER MAX), and its Cover line
  counts the two apart: "N section(s) over the max; M section(s) over their room's seats — see the 'Over max' sheet;
  don't promise a seat there" (each part only when non-zero).
  `weight_over_capacity` only ranks `preview_move`'s candidates past a max (a seat a person confirms).
  `suggest_fix` for a `no seat` row is `{kind: "none"}` whose text names the full section ("No conflict, but every
  section that fits is full: …"): the fix is a seat, not a move.
- **An either-or group nobody settled takes its first course** (2026-11-20, the owner; `models.Dataset.required_courses`):
  no "which default" question, no unplaced row for the choice. The only choice-gap row left is `neither option offered`
  (a group staff marked neither); the first course can still get an ordinary row (`no seat`, a class left out for TBA),
  and a group whose other course the student already holds locked gets `already has an alternative`. Neither kind is
  retried. See §3 "Choices". Round 7 (2026-11-22): such a row ends with `" To switch, drop {H} and add {K} in
  Review."` only when Review takes that switch for the student as the build leaves them (`validator.switch_refused`:
  not exempt from K, K no second course of one requirement once H is dropped, a section of K that meets none of the
  rest Monday to Thursday; seats are a person's to confirm), and otherwise ends with its facts (`"…, so {K} was not
  added: a student takes one of them."`); the fire limit's such row is `"already has an alternative: {H}, an
  alternative to {K} in the files, is already placed (locked), so the locked {K} row (taken out of a full room) was
  not added again: a student takes one of them."` (`engine.fire_held_reason`; it said "add K by hand only if this
  student should take both", which Review always refuses). A requirement with no course whose every row is such a row
  about another cell gets a row of its own from the build's last step, below.
  2026-11-22: a requirement that ends a build with no course and no row gets one from the build's last step
  (`engine._list_unmet`; it places nothing). This happens when two either-or cells of one student share a course and
  the course the build asks for is skipped for one of them: held back for the other, or counted as met by a locked
  row (QUESTIONS.md, questions 4 and 5). The reason states facts only, each true when the build ended, and never what
  a person can do (round 2: the first text named a hand change, "A person can add {course} in Review" or "To switch,
  drop {held} and add {course}", which Review could refuse for a clash, a full room or a second held alternative). The
  engine's reason starts `requirement not met`: `"requirement not met: this student still needs {A or B}, and the
  build added no course for it."`, then none or more of these sentences, in this order:
  - `" {X} is an alternative to {H}, which the student already takes, so it would be a second course of one
    requirement."` (`"{X and Y} are alternatives to {H and I}, which the student already takes, so each would be a
    second course of one requirement."`). One sentence per set of held courses. Every course of the requirement that
    the move op refuses as a second course is named, with every held course it is an alternative to
    (`Dataset.sets_for`).
  - `" The student's locked {Z} row met this requirement, but it clashed with another locked row, was left to the
    scheduler and was not placed again."`: a lock the build released (`Schedule.released_locks`) in a course of the
    requirement. `" The student's locked {Z} row, an alternative to {course} in the files, clashed with another locked
    row, was left to the scheduler and was not placed again."` when that row is in another undecided cell with the
    same first course, which the build counted as met by it.
  - `" {Z}, an alternative to {course} in the files, was not tried: the build stopped at the time limit."`
  - `" Nothing is decided for this requirement, so the build gives only its first course, {course}."`: an undecided
    cell whose first course is named as an alternative above while another of its courses is not.
  - `" {C} has no section this build may fill."` (`"{C and D} have no section this build may fill."`).

  Every row keeps all of its sentences (round 4), also when the rows of one course do not all have the same words:
  each reason is its own student's (the courses they hold, their released lock). Round 3 cut such rows to their first
  sentence, so that one line could not show a student under another's words, and hid why on every row it cut; the
  line rule below does that job. The step only adds rows: a row kept for a student outside the build is never
  changed, whatever a new row of its course says. A version a round 3 build stored can still hold rows cut that way.

  The reason a version stores can have words in front of the engine's. When a Build page released a clashing locked
  row of the course before the build and the row comes back like this, the browser stores `"{from} from the Master
  sheet clashed with {clashWith} ({overlap}) and was not kept; {the engine's reason}"` (on a rebuild, `"the locked
  {from} clashed with …"`; `build-schedule-seed.ts markReleasedUnplaced`). Nothing is put after the engine's
  words: no sentence of sections that fit, which every other released row that comes back unplaced gets (§3 Runs,
  `seededFromMaster`), unless Review refuses the student every section of its course (round 8). Since round 8 that
  sentence states the fact only: `"Sections of X that fit this student's week: …"` or `"No other section of X fits
  this student's week."` (`advisor-scope.ts fitLine`; its old "move one of the clashing courses instead" named no
  move, and Review could refuse the one a person tried). A saved change reads the locked row a released row says it
  clashed with as it reads a blocker, and the sentence again on the week it leaves (`overrides.reconcile_requirements`).
  So such a reason is found by `requirement not met:` anywhere in it (`problem-id.ts isUnmetReason`, and
  `webapi._reports` for the fix), not by how it starts.

  One line, one set of words: Needs attention (`problems.ts groupProblems`) puts two rows on one line only when
  their whole reasons agree, so a line shows each student under it their own words. A reason longer than 200
  UTF-16 units has the id `unplaced:{course}|{its first 188 UTF-16 units}~{an 11-character digest of the whole reason}`
  (`problem-id.ts unplacedProblemId`; round 7: 187 units when the 188th and 189th are the two halves of one emoji, so an
  id never holds half of one), which is what `POST …/audit` takes as the `item` of an `acknowledge` for that line; a
  reason of 200 units or fewer keeps `unplaced:{course}|{the reason}`. An `item` (or any value posted there) that
  holds a lone half of a surrogate pair is a 400 in words before anything is read: Firestore stored U+FFFD in its
  place, so the line never showed as acknowledged. Round 6: this was for reasons of
  this kind alone, and every other long reason kept its first 200 characters, so two released rows whose clash and
  seats agreed that far shared an id and a line (one student shown under another's words, and an acknowledgement of
  one accepted the other). Now every long reason gets the digest, so a saved run's acknowledgement of such a row (a
  long reason of any other kind), made before this change, names its first 200 characters, no longer matches it, and
  the row asks again once.

  Which course the row is under is a rule, not advice: the first course of the requirement that has a section the
  build may fill and is no alternative to a course the student holds; when each such course is one, the first of
  them; with no such section, the first course that is no such alternative, else the first. Its `suggest_fix` is
  `{kind: "none", text: "Left for a person. The build adds no course for this requirement."}`: no search, no advice.
  A requirement is read as Mark final reads it (`models.Dataset.requirements`, the twin of `final-check.ts
  requirementsOf`), so a built version no longer fails Mark final's "neither placed nor listed" check for it: the row
  counts as one unplaced request.

  A hand change (round 4, 2026-11-22; rounds 5 and 6 the same day). Once `apply_move` has made a change, it reads that
  one student as Mark final does (`overrides.reconcile_requirements`; TS twin `advisor-scope.ts reconcileRequirements`,
  which `applyChange` runs for one checked change on the server's own path, `edits.ts applyCheckedChange`, and a
  revert runs once it takes a placement back, `edits.ts unplace`). A row of the student goes, whatever wrote it
  (`overrides.reconcile_takes_out`, TS `reconcileTakesOut`), when it lists only requirements they hold a course of (a
  build's `requirement not met` or `already has an alternative` row, a row the time limit left, an earlier change's
  row); when it says they hold a section or course that they do not hold now (round 6, `overrides.held_claim`, TS
  `heldClaim`: the engine's `already has an alternative` rows, `"{H}, an alternative to {K} in the files, is already
  placed (locked)"` while they hold section H locked and `"the files give this student {X} in the same requirement"`
  while they hold X, wherever those words start; such a row stayed word for word once a change dropped H or moved it,
  and kept the cell the change left with no course from a row of its own), and, round 7, such a row that is still
  true when it is under a course of a requirement they have no course for or when Review refuses the switch it names
  now (`validator.switch_refused`, TS `switchRefused`); when it names, as what blocks its course, a section they do
  not hold now (round 7, `overrides.named_blockers`, TS `namedBlockers`: the `blocked by` lists of a seat or clash
  row, each key with its ` (locked)` or ` (an 'either' pick; …)` note), or calls a section free (`"section B is free
  now"`) that now meets their week Monday to Thursday, has no seat or is no section the build may fill (round 9,
  `overrides._free_now_false`, TS `freeNowFalse`); when it is a `requirement not met` row that is no longer true (the courses it says they still need are not
  exactly those of a requirement they have no course for, or what it says about the courses they take is not true
  now; a build's row may say more after that, such as a released lock or an untried course, and keeps it); or when it
  is any other row of a requirement they have no course for, under a course Review refuses them now (one they are
  exempt from, or a second course of one requirement with a course they take). A row the time limit left offers no
  hand action and stays, and so does a row under a course no requirement holds. No row's `suggest_fix` offers a
  course Review refuses (round 6: `overrides.review_refuses`, see `suggest_fix` below). Then every requirement still
  with no course gets a row naming it, unless a `requirement not met` row of theirs names it already or another row of
  theirs is under a course of it (a build's row about a seat, a clash, a cell marked "neither", a course with no
  sections, the time limit; that row keeps the build's words, which no longer name a section the change has just
  dropped; rows about other students' sections or seat counts are not read, and another student's change can leave
  those out of date):
  `"requirement not met: this student still needs {A or B}, and had no course for it when a change was saved."`, then
  the `" {X} is an alternative to {H}, …"` sentences above and nothing else (`engine.unmet_saved_reason`). Facts true
  when the change was saved, and no advice. It is under the first of those courses with no row of the student that
  is no alternative to a course they hold, else the first with no row. A student has one row a course, so the
  requirements with fewer courses are read first; when every course of a requirement already has a row naming another
  one, none is added, and those rows list it, as Mark final reads a row under any course of a requirement. Its
  `suggest_fix` is `{kind: "none", text: "Left for a person. The saved change added no course for this
  requirement."}` (`webapi.UNMET_SAVED_FIX`). Nothing is placed and no course is chosen. Every other student's rows go
  back byte for byte. Round 4 ended two known limits: a switch (`also_drop`) that dropped a course two cells shared
  left the other cell with no course and no row, which Mark final refused (question 4: drop 90-819, add 90-713); and a
  row stayed as the build wrote it after a person met its cell with another course of it. Round 5 ended two more: a
  row whose cell the change met stayed word for word while another cell that holds its course was still owed (its
  words then said "still needs X or Y" of a student holding Y, or named a course as held that they no longer take,
  and the other cell was named nowhere); and a change that is no switch listed what it left missing with a search,
  which could offer a course Review refuses. A `batch` body (Ask's Apply, the check's suggestion, Review's room fix
  and its swap with another student, Results' drop; `assistant-plan.ts applyAssistantActions`) was not read this way,
  so it saved rows it made untrue (round 9, review of 2026-11-23). Now the versions route reads each student a batch
  changed (a section or a lock) for those rows only (`advisor-scope.ts reconcileBatch`, Python twin
  `overrides.reconcile_batch`, which the check's score applies too, `check._apply`): a row that is not true now goes as
  above (one of a course no requirement owes is rewritten), and a requirement it listed gets the row above when no
  other row lists it. A true row stays, also one this op would replace with its requirement's own row, and no row is
  written for a requirement the batch leaves with no course and no row (QUESTIONS.md question 13). A server-prepared
  batch (an Ask undo) puts rows back as they were and is not read. Round 9 also reads the run's TBA answer: the op
  passes `settings.place_tba`, and the save gate `run.settings.placeTba`, to the reconcile, so a row it rewrites reads
  the sections as the build does.
- `export` accepts `file: "section_capacity.xlsx"` (every section, enrolled/max, over and near max first, over rows red).
  `program` is valid only with `cheat_sheet.xlsx`; with any other file (including `advisor_{PROGRAM}.xlsx`) it is a 400.
- `apply_move` takes `confirm_over_capacity: boolean`; without it a move that puts the section over its max is a 400
  ("… would be over its max …"). `POST …/versions` takes `confirmOverCapacity` for move/add/swap/override and `batch`
  (Ask) bodies and refuses with 400 when the change pushes a section past its max without it.
  Round 2 review (2026-10-31, policy G): `confirmOverCapacity` is the list of section keys the person was shown; a
  section (or its room) the save pushes past its limit that is not on the list is refused with 400
  `{error, code: "over_capacity", pushed: [keys]}`, the message naming each one with its room and seats. Ask's Apply
  sends none first, shows that message, then sends exactly `pushed`; Review's move panel sends the section it previewed.
  2026-11-05 (AI-layer audit): a bare `true` confirms NOTHING any more, on a hand-posted edit body as on a batch (it
  was a blanket waiver: a room past its seats that nobody saw, or a section pushed on a head that moved since the
  person was asked); the Ask undo's 409 (`POST …/changes/revert`) carries the same `code` and `pushed`, and only those
  keys sent back confirm it (`capacity.confirmedKeysOf`, the one reader for both). §6 opens with the table of every
  write path an Ask answer can lead to and its gates.
- 2026-11-09 (the owner's rules; HANDOFF "The capacity rule", "The validator"). `confirmOverCapacity` waives a
  section's max only. It never waives a room.
- **Never a second course of one requirement (2026-11-20; the build plan 3.6).** A hand edit, a hand batch or an Ask
  batch that newly places a student in a course while their rows after the save hold another course of an either-or
  set that applies to them (`final-check.ts setsFor`, the twin of `models.Dataset.sets_for`: the program's own sets,
  plus a set its curriculum lists one member of when a Master mark crosses inside it) answers 400 `{error, code:
  "second_alternative", pushed}` and writes nothing. `error` is "x00000005 already takes 90-711 (90-711 A). 90-707
  and 90-711 are one requirement, so a student takes one of them, not two. To switch, drop 90-711 and add 90-707 in
  one change." (then " (N more in this change.)"); `pushed` names each as `"aid|course|held key"`. No field confirms
  it. The same change with the held course dropped (a `swap` with `change.alsoDrop`) is saved. A re-import
  (`POST …/runs` kind `reimport`) is refused the same way (" (N more rows in this re-import.)"). An undo, a restore
  and Ask's undo put back an earlier state and are not checked. Review's move panel starts "Also drop" on the held
  course and offers "Switch instead"; Ask's add-back is skipped with the same sentence and "To switch, ask: swap
  90-711 to 90-707 A for x00000005.". The validator code is `second_alternative` in both languages.
- **A room past its seats on a person's own save is a question (2026-11-20; build plan 8.2 and 10).** A save that puts
  more students in a room with known seats than it has seats at some moment, and grows that moment, answers 400
  `{error, code: "over_room", pushed}` and writes nothing. `pushed` names every room the save grows past its seats,
  each as its label and the numbers it would have: `"HBH 1206 · 95-796 D1 + 95-896 A 97/60"` (students at that moment
  after the save / seats; `validator.ts roomPushKey`, the spelling Mark final uses). `error` is the question: "HBH 1206
  would have 97 students at the same moment and it has 60 seats, 37 over (95-796 D1 and 95-896 A meet there
  together). Save anyway?" (the first five rooms, then "And N more."; "Undo anyway?" and "Restore anyway?" on an undo
  and a restore). The save goes through when the body's `confirmOverRoom: string[]` holds every one of those keys. A
  bare `true`, a label without its numbers, other numbers, another room's key, a section key, or the room's key in
  `confirmOverCapacity` confirm nothing, and the same answer comes back. The numbers are the ones at the commit, read
  inside the transaction, so a room that grew or was lowered since the question is asked again. A confirmed room
  waives the max of the sections inside it at that moment only; any other section the save pushes past its max is
  still asked (`over_capacity`). The room's question comes before the Master-sheet question and before
  `over_capacity`. The saved version's chain entry and the term's audit row record `overRoomConfirmed: string[]` (the
  same keys; at most 50 names and 6,000 characters, then `overRoomCount`). No confirm changes a room's seats, and the
  room stays counted as OVER ROOM on every page and file; Mark final asks about it again.
  Asked this way: `POST …/versions` with `kind` move, add, swap, override or drop and `batch` (a hand batch and Ask's
  Apply), `kind: "undo"` and `kind: "restore"` relative to the head, `POST …/runs/{r}/restore` relative to the term's
  head (Restore run, a new draft from a version, a new draft from the FINAL run), and the Ask undo of a plan
  (`POST …/changes/revert`, 400 `over_room` with `pushed`, then its 409 `over_capacity` as before).
  Refused with no question (400 `{error, code: "over_room"}`, no `pushed`, whatever the body carries): a single
  checked change that meets a full room at its commit (an advisor's edit or revert, an approval of a request, one Ask
  proposal or its undo: `VersionOpts.roomsHard`; their own check refuses a full section with a 409 before that), a
  re-import and a build. The words name the room and the numbers: "This change would put more students in a room than
  it has seats at the same moment: HBH 1206 · 95-796 D1 + 95-896 A, 97 / 60 seats (96 before). Pick another section,
  or ask the office for a larger room." A caller tells a question from a refusal by `pushed`, never by the code.
  `POST …/runs` with `kind: "reimport"` is read relative to its `source` version (else the
  head version of `baseRunId`; "This re-import would put…"; 2026-11-10: a reimport that newly places a student into a
  course they are exempt from is a 400 with the exemption's words, pairs its source already had excepted). 2026-11-10
  (PR 2): `kind: "engine"` too ("This build would put… The build never adds a student to a room that is at or past
  its seats. Build again."): a room moment the build fills past its seats is refused unless prior enrollment and the rows
  a room past its seats keeps already filled it that far. Those rows (the owner, 2026-11-20: past a room only the
  Master sheet's own placements and rows a person saved with the room confirmed are kept; `src/lib/room-keep.ts`) are
  read from stored data only: a row the run has LOCKED for a student the build covers, at the section the seed stored
  with the dataset names, or at the section the source version's (else the head's) `roomConfirmedAt` names for it;
  and a row of a student outside the build's `programs` that the source version (else the head) has at the same
  section, locked or not, or that is locked at the seed's section. A row merely sent as locked is not one of them, and
  neither is a hand, rebuild or Ask lock with no room confirm (the engine's fire limit moves those out of a full room). A run saved with a room past its seats records the rooms on its `schedule.run_created` entry
  and its `run_created` audit row as `overRoomKept: string[]` (each "<room label> <students>/<seats>" with the seats
  at the commit; at most 50 names and 6,000 characters, then `overRoomCount`). It is never `overRoomConfirmed`:
  nobody confirmed these rooms, and Mark final asks about them; and when the run's dataset is derived (`derived: true`), it must keep the
  uploaded files' sections, minis, meeting times and prior enrollment (`baseDatasetId`, else the term's latest
  upload), give no room more seats than the Rooms page's saved capacity (else the most the files, the Room capacity
  sheet or the rooms on file give it), and move a meeting to another room only as the room saved for its section on
  the Rooms page or by one of the term's room decisions the run records (`roomDecisions`, never into a placeholder; on
  a restore of a run saved between 2026-11-09 and PR 4b-1, also the moves its engine made on its own then); a
  placeholder room's seats (CMU REMOTE)
  are not checked, as it never pools. Else 400 `"This run's rooms don't match the term's: … Build again."`
  (`store.ts checkRunRooms`, `run-rooms.ts`; a reimport's dataset and Restore run's restored dataset are checked the
  same way). Not held: a
  `baseline` run (a past year, kept as it was). An undo, a restore or Restore run of a run built with the old
  `settings.allowOverCapacity: true` is held like any other since 2026-11-10 (it used to be exempt). Since 2026-11-20
  it is asked the same question as any other run (its own refusal sentence, "This run was built with 'Allow seats
  over the max' …", is gone). A room's question comes before the Master-sheet question: a
  save the room stops never asks `master_lock` first. A room whose seats nobody knows keeps the sum of the maxes and
  stays a confirmable `over_capacity` ("room seats unknown").
- 2026-11-10 (review finding 5; HANDOFF "Which seat number binds after a Rooms-page edit"). On an existing run (every
  `kind` of `POST …/runs/{r}/versions`, the Ask undo and `POST …/runs/{r}/restore`) each room's seats are read as the
  LOWER of the run's stored dataset's number and the workspace's capacity saved now (`GET …/rooms` `roomCaps`;
  normalized room; placeholders ignored; `store.ts withSeatsNow`, `rooms.ts withSavedSeatsLowered`), on both sides of
  the `over_room` "grows past" comparison. A capacity lowered on the Rooms page after the build is therefore binding:
  a save that adds a student to a room now past its lowered seats is 400 `over_room`, asked with the seats now in the
  key (`pushed: ["HBH 1002 · 95-703 A 4/2"]`; a key made from the run's own stored seats confirms nothing); a save
  that adds nobody to it is not asked. A raised capacity never raises a run's seats (only a new
  build reads it). A room the run stored no seats for (once checked against the sum of its sections' maxes, "room
  seats unknown") takes the saved number as its seats. The staff Ask (`POST /api/assistant/ask`) and the advisor
  routes read the head through `edits.ts headState`, which reads the same seats, so a plan's rows and the Apply's
  re-expansion (`ASK_PLAN_MISMATCH`) agree. A new run (`kind: "engine"`, `"reimport"`) is unchanged: its dataset
  carries the saved capacities (`withRoomCaps`) and is checked as above. The section's limit (`capacity`) and the
  over-the-max confirmation are unchanged.
  `apply_move` stops at a room with no seat left even with `confirm_over_capacity: true` ("95-703 A has no seat left
  in its room (4 / 3 seats in HBH 1002). Confirm that you want to go past the room's seats."). 2026-11-20: it takes
  `confirm_over_room: boolean` (must be true or false), the room's own confirmation, and saves the move with it
  (`validator.staff_policy(confirm_over, confirm_room)`); that flag never answers for a section max, a clash or an
  exempt course. It refuses a course the student is exempt from. `preview_move` candidates carry `room_full` (and the
  note "Room full (…)") and an "Exempt from …" note. A `room_full` candidate's `verdict` is `"warn"` (it was
  `"blocked"`): a person may pick it. It is never rated, so it is never `best` and never "Best fit".
  2026-11-20 (the build plan 3.6): `apply_move` refuses a second course of an either-or set the student already
  takes another course of (validator `second_alternative`, the sentence above); with `also_drop` naming the held
  course it is a switch, saved, and the dropped course is not listed as unplaced. `preview_move` gives such a
  candidate the note "Already takes 90-711 (90-711 A). Choosing this switches: 90-711 is dropped.", `verdict`
  `"warn"`, and never rates it. `reimport` refuses a row that newly places a student in such a course, against the
  base rows and the file's earlier rows, with the same sentence (not with `keep_conflicts`).
- 2026-11-09: a save that newly places a student into a course they are exempt from (the uploaded exemptions and the
  Master sheet's EXEMPT marks) is a 400 ("<id> is exempt from <course> this term, so it can't be placed there. Remove
  the exemption on Upload first."); no confirmation. Only rows the save adds count.
- 2026-11-09: a save that moves, drops, swaps, overrides or unlocks a placement locked at the section the Master sheet
  named is a 400 `{error, code: "master_lock", pushed: ["aid|course", …]}` until `confirmMasterLocks` names those pairs
  (same reader as `confirmOverCapacity`); the confirmed pairs are in the audit (`masterLocksConfirmed`). An undo, a
  restore and the Ask undo are not asked; a single checked change (an approved request, an advisor's or Ask's one
  change, a revert) is recorded as confirmed by its own act (`masterLocksByAct`: no dialog on those pages; the pair
  is in the audit's `masterLocksConfirmed`). The run document keeps its Master-locked rows (gzipped `masterLocks`,
  worked out from the dataset's Master seed at `POST …/runs`; never sent to a page; a run that has them reads
  `masterLocked: true`) and each version a `lockOrigins` map (`"aid|course"` → `"hand" | "ask" | "approval" |
  "advisor" | "reimport" | "rebuild"`; `"advisor"`: an advisor's own direct edit or revert) for its other locked rows;
  `src/lib/lock-origin.ts lockOriginOf` reads both. An undo and a restore copy the origins of the version they copy;
  the Ask undo gives a lock it puts back the origin it had on the version the Ask was applied to. Firestore does not
  index `lockOrigins` (`firestore.indexes.json` `fieldOverrides`: one key per locked row would be thousands of index
  entries per version). 2026-11-20 (the owner; `src/lib/room-keep.ts nextRoomConfirmed`): each version also keeps
  `roomConfirmedAt`, `"aid|course"` → the section key, for the locked rows a person saved with a room confirmed past
  its seats. A save whose rooms were confirmed (`confirmOverRoom`: a move, a hand batch, Ask's Apply, an undo, a
  restore of a version or of a run, Ask's undo) adds every locked row it put in one of those rooms' sections that is
  new, moved or newly locked there. Every save carries an entry while its row stays locked at that section; an undo,
  a restore and Ask's undo keep the entry of a row they put back where the earlier version had it; the first version
  of a run carries the entries of rows still locked where the source (else the head) had them. A single checked
  change (`roomsHard`) confirms no room, so it only carries. Written by the server only, stored only when not empty,
  not gzipped, not in the audit chain (which records `overRoomConfirmed`). A version saved before this change has
  none, so a room confirm saved between 2026-11-20's two room changes is not kept by the next build.
- 2026-11-09 (PR review): the exemption refusal is not read for the Ask undo, as it never was for undo and restore: a
  row the undo puts back (a Master row in an exempt course that Ask dropped) comes back as History's Undo brings it.
- 2026-11-05 (the owner's rule: a Monday-to-Thursday overlap is a hard conflict, a Friday overlap is allowed): `POST
  …/versions` refuses with 400 a save that would put a student into a NEW time conflict. The message names the clash
  and the real alternates: `"… A Monday-to-Thursday overlap is never saved; a Friday overlap is allowed and needs
  nothing. Sections of 95-703 that fit this student's week: A → B (same days, different time; full, 3 / 3)."` (the
  moved course's other sections that fit that student's week, each with how it differs from the one they hold:
  `src/lib/alternates.ts`, twin of `overrides.alternates_for`), or `"No other section of 95-703 fits this student's
  week; move one of the clashing courses instead."`. A `batch` body (Review's swap with another student, an Ask plan,
  any posted action list) is refused the same way. There is NO "Save anyway" in any page (the owner's direction, until
  Erin asks for one after her live test), and none in the API either (PR #131 review): `change.conflictOverride: true` on
  a move / add / swap / override body is still accepted and recorded on the change (older stored versions carry it,
  audit-text reads it) but no longer lets a save through. Conflicts the base version already holds (a stored past year's
  schedule, a `baseline` run; a version saved before this rule) are not new and never block a later save; `restore` and
  `undo` copy an earlier version and are not checked. Before this the flag was only recorded and every edit's clashes
  were kept whatever the request said. A new run never carries one either (the Builder's decision 1, below under
  `POST …/runs`): the engine (`engine.clashing_locks_to_release`) releases one side of every clashing locked pair,
  and the Build pages work out the same side first, for their question and their warnings, and send the rows still
  locked (round 8: they sent the released side unlocked, so the engine took it for an ordinary row and an elective the
  office locked was neither placed nor listed). A released row is a request of its own course whether or not the
  files require it (PR #131 review, Codex: an elective the office locked by hand): the engine places it in another
  section of that course that fits, else lists it in `unplaced` with the clash named; it is never dropped. One in an
  "either, fill by seats" cell of the student is asked for with that cell. The exception: when the files give the
  student another course X of the released row's requirement (a pick), the engine asks for X and never tries the
  released course K; when X is not placed either, K's row says so before the engine's words for its sections now:
  `"the files give this student {X} in the same requirement, which the build did not place, so the locked {K} row (left
  to the scheduler for a clash) was not tried in another section; …"` (round 9, `engine.released_not_tried_reason`; the
  Build pages count such rows on a warning line of their own, `build-schedule-seed.ts releasedWarnings`). Whether the
  build should try K is QUESTIONS.md question 15. A saved change never drops the row of such a course no requirement
  owes either (round 8): once its words are not true it says what the engine writes for that request on the week now
  (`overrides.request_reason`; round 9: also once a section it calls free is not free for the student now, and with the
  run's TBA answer).
- 2026-11-05 (minis): two sections in different halves of the semester (A3 / A4, mini 1 / mini 2) at one clock time are
  not a conflict; a full-semester section (mini `F`, never Friday) clashes with either half. The school bundle reads the
  half from the section letter: a trailing 1 or 3 after a letter is the first half, 2 or 4 the second (A1 / A2, A3 / A4,
  H2, B4); before this a trailing 3 or 4 read as the full semester.
- 2026-11-05 (one mini parser; the owner's decisions 2 and 3): `scheduler/timeparse.py mini_of(section, session)` is
  the single rule for the school workbooks (`parse_master_course`, `parse_conflict_sheets`: a Drive import or an
  upload) and the sections CSV (`ingest.load_sections`); nothing in the browser infers a mini. The section letter's
  trailing digit decides: odd → `"1"`, even → `"2"` (1–4 are the
  office's letters; 5–9 follow the parity); no digit → `"F"`. A Session / Mini cell is read only for a letter with no
  digit (`session_mini`: `Mini 1`, `M2`, `1`, `1.0`, `A3`/`A4`/`B3`, `Full`, `AA`; anything else is not understood),
  never over a letter digit. The import report names the row when a cell is not understood (`… Session / Mini 'x' not
  recognised; read as the full semester`) or says the other half than the letter (`… the letter wins`). Before this
  the CSV path read the column alone (A1 / A2 with no column were full-semester sections; `A1` in the column was an
  error on the row) and the workbook path read the letter alone and ignored any Session column.
- `PATCH …/runs/{runId}` with `{ status: "draft" }` undoes Mark final (admin or super admin); audit `run_unfinalized`.

**2026-10-19 (brief 2: P0 fixes, email, edge cases):**
- **401 vs 503.** Any `auth/*` token error is 401 ("sign in again"; the browser refreshes the token once and retries).
  An exhausted Firestore quota (`RESOURCE_EXHAUSTED`) is **503** `"Daily database limit reached; resets at midnight
  Pacific. Try again after the reset."` on Next and on the engine. `GET /api/me?lite=1` answers token + role only
  (the browser's access check: when its own access row changes, at an advisor's end date, and every 5 minutes while
  the tab is visible). 2026-11-19 (review of #142): when the tab's row or owner-doc listener woke the check it sends
  `?lite=1&changed=1`: the server reads the access row itself instead of its one-minute memory (1 read). A woken check
that got no answer (a 503, no network) is asked again with `changed=1` on the retry or the next poll, and a change of
the row's co-owner flag wakes the check too. The flag does
  nothing on the full call or for someone without a row. `GET /api/files?failures=1` answers the filing failures only.
- **Auto-filing is content-addressed:** `POST /api/files` takes `inputHash` (sha256 of the export inputs); a run output
  with the same hash answers 200 `{file, unchanged: true}` instead of writing.
- **Choices:** a pick may also be `"ANY"` ("either, fill by seats": the engine places each student in proportion to
  the free seats of each option) or `"NONE"` ("neither": no option is offered; Build proceeds and the engine records
  an unplaced row starting `neither option offered`). `options[].available` (from Convert) marks courses with no
  section this term; a decision whose option is unavailable is pending again. `sync` answers `lastSync: {kept,
  dropped, reopened, retired, at}` and deletes decisions whose choice is gone. `POST /api/terms` with `copyFromTermId`
  copies `choices/items` and the `choice_decisions` that are overrides (`term_created.meta.copiedChoices`; 2026-11-21:
  a decision saved under the retired "which default" question is not copied, `retiredChoicesNotCopied`).
  `school_bundle.summary.choice_items` is the number the panel shows (one per program and alternatives, both files
  merged).
- **Final:** `Term.finalRunId` names the one FINAL run. `PATCH …/runs/{r}` `status: "final"` is 409 while a question
  about the exemptions sheet waits (2026-11-20: an either-or cell with no pick takes its first course, so an open
  choice no longer blocks it); marking a newer draft final demotes the previous FINAL in the same transaction (audited
  `run_unfinalized` with `replacedBy`). `POST …/runs/{r}/restore` is allowed on a final term (a new draft from the
  FINAL run; the term reopens, the FINAL run stays final).
- **Dataset / reports:** `sections[].room` is optional; `section_report` rows carry `group_load` and `shared_with`
  (sections in the same room at the same time count together). `section_capacity.xlsx` shows Existing and Placed.
  Export file names carry the run number: `advisor_BIDA_Fall_2027_run3.xlsx`, `…_run3_FINAL.xlsx` for a final run.
  A non-numeric max in an upload is `capacity: 0` ("max unknown") with a row warning.
- **Email (gone 2026-10-29):** this round's `GET/POST /api/terms/{t}/email`, `GET/PATCH /api/email/settings`,
  `POST /api/email/notify` and `POST /api/access` `add`'s `inviteEmail` were removed when the app stopped sending
  email; the per-program To/CC moved to `GET/PATCH /api/settings/program-recipients` (top of this file).

**2026-10-21 (round 4b: QA fix pass on advisor logins, `.round4/FIXES.md`):**
- **Real-time lock.** `firestore.rules` lets a signed-in browser with a verified email `get` its own `access/{email}`
  row and nothing else; every tab listens to it and runs the lite `/api/me` check when the row is deleted or its role,
  end date or advisor scope changes, plus a local timer to an advisor's end date and a 5-minute fallback while the tab
  is visible. Removal and staff downgrades revoke the person's Firebase sessions (`sessions_revoked` in `access_log`),
  so an old ID token gets 401 everywhere.
- **Error codes.** A 403 meaning the account has no access at all carries `code`: `"access_ended"` or `"no_access"`
  (§3); the advisor view locks on any 401 or a coded 403.
- `GET /api/me` adds `advisorRemovedAt`; `POST /api/access/advisors/check` answers `{checks, site}`; pending
  `ChangeRequest.from` is the student's current section; the advisor workbook is the newest copy the server generated
  for the advisor's run (round 2 audit, 2026-10-31: no longer `archives.latest`);
  Ask sends the model only the rows a question is about;
  `expiresInDays` counts calendar days in New York and an end date may be today.

**2026-10-22 (round 5: sharing permissions, direct edits, live updates, screenshot deterrence, Ask Auto; `.round5/BRIEF.md`):**
- **Two settings on every share.** Advisor rows carry `access: "edit" | "read"` and `download: boolean`; staff rows
  carry `download`, and staff have a new role `viewer` (read-only staff). Rows written before round 5 have neither
  field and keep what they did (an advisor reads and downloads; staff download). New advisors default to Read only with
  download off (the Export page grants nothing since 2026-10-29: advisors are added on the Advisors tab). `permissionsOf(role, row)`
  (`src/lib/permissions.ts`) decides on every request; `GET /api/me` answers `canEdit` and `canDownload`.
- **Enforced on the server, every route.** Staff reads admit `viewer`; staff writes need `editor` (a viewer gets 403
  `"Your access is Read only. Ask a super admin if you need to make changes."`). Downloads and exports
  (`GET /api/files/{id}` except `?meta=1`, `GET /api/files/zip`, the advisor workbook,
  `POST …/audit` export / copy_ids, the engine's file operations) also need download on, else 403 `"Your access
  doesn't include downloads. Ask the program office if you need the file."`. `src/lib/access-matrix.test.mjs` states the expected
  answer of every route for 13 kinds of person in one table and fails when a route or method is missing from it.
- **Permissions.** `POST /api/access/advisors {action: "permissions", email, access, download}` (400 when nothing
  would change) and `POST /api/access` `add` / `update` with `download` write a `permissions_changed` access-log entry
  (`access`, `previousAccess`, `download`, `previousDownload`) whenever the effective access or download changes.
  Permission changes don't sign anyone out; a staff downgrade (to `viewer` too) still revokes sessions (4b). Both
  write only what was sent: `permissions` with only `access` or only `download` keeps the other as stored, and a staff
  `update` with only `download` keeps the role stored when it commits (a change another admin made after the page
  loaded is never written back).
- **Direct edits** (Can-edit advisors): `POST /api/advisor/terms/{t}/changes`, `POST …/changes/revert` and
  `GET …/changes[?via=ask]` (§3 Advisors). Each change is its own version (`Version.via: "advisor" | "ask"`), checked
  like an approved request on the current head, and revertible. A change to a student who moved since the page loaded
  is 409 `"The schedule just changed (by <who>). Here's the latest; try again."`, naming only someone who changed that
  student, or who made a new head run (a build or run restore) meanwhile; a save to another student in between is
  retried on the new head. Nothing ever lands in a run that stopped being the head. 60 edits per person per hour (429).
  A revert and Ask's Undo never overwrite a later change to that student's course that is still in effect (409, naming
  who); one too far back to check (more than 50 versions) is refused. An approval sent with `expectFrom` (the
  dashboard always sends it) is refused when the student's section now differs from the one the card showed.
- **Live updates.** `term_live/{termId}` = `{seq, at, headRunId, headVersionId, programs: {<P>: n}, requests, seats,
  decisions}` (PR 4b-1: `decisions` moves with the term's room decisions; an open Build page checks its rooms again) is
  bumped in the same transaction or batch as every version, run, restore, finalize / unfinalize, archive / delete and
  change-request write. PR 4a.1: `seats` (and every program's counter) moves on every live (not deleted) term of the
  workspace when its room capacities change (`PATCH …/rooms`: one room, a batch, or a room removed; the terms are read
  inside that transaction): a staff tab reads `GET …/rooms` again (also when the window gets focus back, at most once
  per 10 s), and an advisor's tab makes its light refetch, which reads the seats now. The advisor view (the full
  `GET /api/advisor/terms/{t}` and `?live=1`) reads each room's seats as a save does; when they can't be read it answers
  `view.seatsUnknown: true` with every section's `seatsLeft` null and no `seat` (the page says "Seats unknown"), never
  the run's own seats; the advisors' targets, edits and answers fail instead (`advisorRun`, fail closed). Browsers listen to that one document (rules: any active user; it holds no student data) and
  refetch through `GET /api/advisor/terms/{t}?live=1&run=&version=&since=` (2 reads) or
  `GET /api/terms/{t}/live?run=&version=&since=` (3 reads), which answer the new view plus `lastChanges` (at most 5
  entries in the caller's scope, each `{actor, at, student, course, from, to, toCourse, versionId}`; changes outside it are only
  counted, never the caller's own versions, and an actor's programs show only where the viewer shares them). An advisor's listener ignores bumps for
  other programs. An answer older than the one on screen is dropped (its changes are still told, once). Until the rule
  is deployed the listener fails; pages say "Live updates are off" and refetch on focus.
- **Ask.** `GET /api/ask/prefs` and `DELETE /api/ask/prefs` only read or clear historical intent counts for the
  verified Firebase UID. Clearing those counts logs `ask_prefs_cleared`. Ask no longer writes these counts, and
  access removal deletes the document in the same transaction.
  Advisor Auto mode: `POST …/advisor/terms/{t}/ask {question, auto: true}` answers `proposals` (`AutoProposal`:
  student, course, from, to, seats before → after, conflict, citations, `baseVersionId`), each applied on its own
  through the edit routes (`via: "ask"`) and undone through the revert routes. Typed commands (move / put / swap /
  fix) need no model; an open request without a model answers `"Open requests aren't available right now…"`.
  **Staff Ask** (the header Ask button; `src/lib/ask-plan.ts`): `POST /api/assistant/ask {request, termId, runId?,
  versionId?, plan?: {id, intents}}` → `{error, answer, plan: AskPlan | null}`. Term words in the request ("in Fall
  2025", "last fall", "compare Fall 2026 with this year") are resolved against the caller's terms (`listTermRefs`,
  `src/lib/ask-terms.ts`): a term not on file answers "<term> isn't on file. Terms on file: …"; a term word that
  fits two live terms (same season and year, one name in two workspaces, a shared prefix) answers `"<word>" fits N
  terms: …. Say which one by its full name, or "this term" for the one on screen.` before any read, plan or
  remembered pref; an exact full name (or a name without its trailing date) always wins (#120); a question about
  another term (at most two) is answered from that term's head version with no model (course × program counts, who
  was in a section, a term's summary, a comparison of two terms as labelled lines), else by the model with per-term
  summary lines and at most one other term's scoped catalog; a change that names another term answers "Changes are
  made on the term on screen (<current>); <other> is final." Questions are open to every staff role on every term
  (final and archived included); plans only to editors on an open term. The request is read by the typed
  parsers first (one student, or a group: `move_group` with a selector `{program?, course, section?, flag?:
  "unplaced" | "conflict"}`, `drop_requirement`, `override_capacity`, `fix_conflicts`), then answered from the data
  when it is a question, then sent to the model (only with a key) which answers with the same intents. Every intent
  is validated (zod, at most 50) and expanded on the server against the head version with a running seat count:
  `AskPlan = {id (sha256 of baseVersionId + actions, 16 hex), baseVersionId, rows: AskPlanRow[], skipped: {student,
  course, reason}[], summary, intents}`, `AskPlanRow = {id, kind: "move" | "place" | "switch" | "drop" | "override",
  student, name, program, course, from, to, seatsFrom, seatsTo, note, red, overCapacity, actions: AssistantAction[],
  citations}`. Drops and over-max placements are `red` and need the person's confirm; a plan never has more than 400
  rows. Apply = one `POST …/versions {kind: "batch", baseVersionId: plan.baseVersionId, reason, actions,
  confirmOverCapacity?, citations?}` (one version, `changes[]`, audit meta carries the citations); Undo =
  `POST …/versions {kind: "undo", baseVersionId}`. A follow-up sends the previous `plan.intents` back; "only the
  MAM ones", "not <id>" and "yes" are refined without a model. Locks, mappings, access and settings answer a fixed
  sentence. With no key, a free-form request lists the typed forms. Asking for a file without download is refused
  before anything runs. Auto answers a student of another program exactly like a
  student who doesn't exist, and a section of another program's course exactly like a section that doesn't exist; a
  model answer may repeat a name the question typed, in any spelling (only names the asker didn't give are refused).
  Round 2 (2026-10-31; `src/lib/ask-resolve.ts`): the route reads the request once (`resolveAskRequest`) before
  anything is planned: the people it names and leaves out, programs included and excluded ("except MHI"), courses,
  the source sections and the destination (`{kind: "section", key} | {kind: "best_feasible"} | {kind:
  "leave_unscheduled"}`). `askBackOf` asks the one question it needs before planning (a person several students could
  be, "her" with no one named, a short name several of the request's courses share, a time no section meets at, a
  negation it could not read), with `plan: null`. A request read as a question (`isQuestion`) gets the schedule's or the
  model's answer and never a plan, whatever intents the model read into it; with no answer, `QUESTION_NOT_A_PLAN`. Every plan, from the typed parsers, the API
  model, the browser model or a follow-up, passes `planViolation` before it is answered (2026-11-09: both models get
  the same prompt, reply schema and repairs first): a student or program the
  request leaves out, a student it does not name, a course it does not name, a section after "with no section", a
  section the model picked for "a section that works", or an over-max row without "even if it's full" refuses the
  plan with the reason. These readings are defaults; the office is to confirm them (docs/CLIENT_GUIDE.md, Ask).

**2026-10-23 (round 6: App ownership, the hidden activity log, run it from the app; `.round6/BRIEF.md`):**
- **The App owner** is one server-only document, `system/owner`, with no access row. A caller is the owner only when
  the token's uid, email AND Google id (`firebase.identities["google.com"][0]`) match it, the email is verified and the
  provider is Google. It is read only for an address with no access row (staff and advisors pay 0 extra reads). The
  first owner is claimed once through `BOOTSTRAP_OWNER_EMAIL` on an empty system (closed for good by the
  `system/bootstrap` tombstone); after that ownership moves only through `POST /api/owner/transfer` (a 48-hour cancel
  window, then automatic) or the break-glass script. `SUPER_ADMIN_EMAILS` and the pinned address are gone, and so is
  the "last super admin" rule (R6-17).
- **New routes** (§3 "App owner"): `GET/POST /api/owner/transfer`, `POST /api/owner/audit/verify`, `GET
  /api/owner/system`, `GET/POST /api/settings/secrets`, `POST
  /api/terms/{t}/purge`, `POST /api/access/signout`.
- **`GET /api/me`** adds `owner`, `ownerTransfer` (owner and recipient only), `clientIp`, `serverNow`, `accessCode`,
  `ownershipMovedTo`, and sets the `hz_dev` device cookie. `AccessList` has `owner` instead of `superAdmins`, and
  `AccessPerson.pinned` is gone.
- **Codes.** 401 `"reauth_required"` (an owner-only action needs a Google sign-in at most 5 minutes old: the browser
  re-authenticates and retries once); 403 `"ownership_transferred"` (the former owner, after a completed transfer).
  429 when a daily activity limit is reached; 503 when the activity log can't be written (nothing is changed). A
  non-GET request with a foreign `Origin` is 403 `"This request came from another site."`.
- **The activity log** (`audit_chain/{seq}`, SECURITY.md): one HMAC-chained entry per event, appended in the same
  transaction as the change it records (1 read + 2 writes), never shown in the app, never deleted. A failed append
  fails the action (fail closed). The engine (`/api/engine`) answers the same 429 / 503 and writes `data.export` before
  it returns a file (`export` with a file, `school_bundle`).
- **Ask's fallback** (§12 item 3): a request that matches no form and that no model turned into a change (none set
  up, the model failed, or it found no change) answers `"I can't turn that into a change. I can propose: move
  <student> <course> to <section>; move <Andrew ID>, <Andrew ID> from <course> <section> to <section>; move <student>
  to a different section of <course>; put <student> in <course> <section>; swap <course> to <other course> <section>
  for <student>; fix the conflicts for <student>."` (the list form since round 8.2). The 2026-10-19 entry's "Open
  requests aren't available right now…" is the older wording.
- **Gone env vars:** `SUPER_ADMIN_EMAILS`, `SMTP_URL`, `RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_REPLY_TO`, `APP_URL`,
  `ASSISTANT_LLM`, `NEXT_PUBLIC_ASSISTANT_LLM`, `REAL_DATA_APPROVED` (and, 2026-11-14, `Model_Key`, the name the Groq
  key was first given in Vercel). The model key is
  entered by the owner in the app (encrypted with `SETTINGS_KEY`; the sending account went with the app's email,
  2026-10-29); `ANTHROPIC_API_KEY` is read again as Ask's fallback
  when no key is saved (`secrets.modelKey`; a saved key switched off turns the model off); 2026-11-14: `GROQ_API_KEY`,
  the app's one shared key, is read before it (`secrets.ts SERVER_KEYS`); links use the request's own origin;
  `realDataApproved()` is always true. New: `AUDIT_HMAC_KEYS`, `DEVICE_KEY`, `SETTINGS_KEY`, `BOOTSTRAP_OWNER_EMAIL`
  (one time). Older entries above that name the gone variables describe what was true then.

**2026-10-25 (past years on file):**
- **Documents per term.** `GET /api/files?termId=<id>` answers `{files, failures: [], workspaceId, scrubbed: []}` with
  that term's live filed documents only (staff who can read the term; another workspace's term is 404, a deleted or
  archived term still lists, a bad id is 400; no folder sweep, no failures). `POST /api/files` with `source: "upload"`
  is content-addressed like `"run"`: `inputHash` is the sha256 of the uploaded bytes, and the same bytes filed again in
  the same term answer 200 `{file, unchanged: true}` with no new document (Convert pressed twice files each workbook
  once); `"manual"` and `"export"` are filed every time. The browser files the direct five-table uploads the same way
  (`kind` = the table, under its one program or `Shared inputs`).
- **Where a file is filed (Codex audit, 2026-10-30).** `POST /api/files` with a `termId` files into that term's
  workspace, for anyone who can edit the term (another workspace's term is 404; a final, archived or deleted term still
  takes files); a `workspaceId` in the body is ignored then. Without a `termId` the body names `workspaceId` (one of the
  caller's, else 404 "Workspace not found."); a caller with exactly one workspace may leave it out, anyone else gets
  400 "Choose the term or the workspace to file this in." The Files page's "Add a file" with no term open names the
  workspace on screen. (Before: everyone but the operator filed into their own workspace, else their first, whatever
  the term.)

**2026-10-25 (round 8: the QA pass on dafc959, Undo an Ask change later, the capacity and balance rules):**
- **The max is Maximum Enrollment.** `Section.capacity` keeps meaning "the limit": the courses tab's Maximum
  Enrollment when it has one, else the room's seats (the room sheet's match first, then the typed room Capacity); a
  typed 0 is flagged as a max of 0 (not "no Maximum Enrollment"); the room's seats stay the limit there, because the
  engine reads a limit of 0 as no max.
  New `Section.room_capacity` (JSON `room_capacity`, CSV column `room_capacity`) is the room's seats, display only. A
  room smaller than the max is a warning ("Room HBH 1002 seats 38 but 95-703 A has max 40: the max 40 is the limit;
  check the room."); the max stays the limit. Every "over the max" count (Ask, the Dashboard, `serverSummary`, Results,
  the pre-flight, Mark final) comes from one rule, `src/lib/over-max.ts` and `metrics.section_report`: sections sharing
  a room and time count together, a placeholder room (TBA, remote, online) is no room, and a section with no max is
  never over.
- **One seat rule for shared rooms (issue #114, 2026-10-30).** Every gate reads it, not only the reports: the engine's
  seat check and capacity relief, `preview_move` / `apply_move`, the import check (`validate_schedule`), the `POST
  …/versions` `confirmOverCapacity` gate, the Ask-undo gate, assistant batches, advisor requests and approvals, Ask plans. The rule (`src/lib/over-max.ts`
  `seatSide` / `hasSeat` / `seatsLeftOf`, Python twin `scheduler/occupancy.py` `Occupancy`, twin-tested in
  rooms.test.mjs): a section has a seat only when its own load is under its own max (when it has one) AND, when it
  shares a room and time, the pooled load is under the pooled limit (the sum of the group's maxes); over is either
  side over, seats left the smaller remainder. The pooled side does not gate when a member has no max or the shared
  max is under `SHARED_MAX_MIN` (the report still says "check the data"); placeholder rooms never pool; a section
  moved in Rooms pools by its moved room. Refusals print the side that binds: a section that shares nothing keeps
  today's "(3 / 3)"; a pooled one reads "53 / 38, shared with 95-752 A". Additive fields: `preview_move`
  `candidates[].shared_with`, `ChangeTarget.sharedWith / groupLoad / sharedMax`, `Seats.sharedWith`,
  `PushedSection.sharedWith`; `candidates[].load_before / load_after / capacity` and `MovePreview.to_load_after /
  to_capacity` are the binding side's numbers, while `ChangeCheck.load / capacity` (the request record's "seats when
  asked") stay the section's own. The reports read the same side: `sectionGroupLoads` `overBy` and `section_report`
  `over_by` / `over_capacity` / `capacity_status` are the binding side's overage (`seatSide` / `Occupancy.binding`),
  so the Section capacity table, the advisor workbook's "Over max" sheet and the staff Ask's "which sections are
  full" lines read exactly what a gate refuses. The FIGURE "Sections over the max" (the Dashboard, Results, the stored
  summary `over_capacity_sections` / `overCapacitySections`, Problems, the export confirmation, the preflight and Ask's
  second count) is `metrics.over_max_events` / `over-max.ts overMaxEvents` since 2026-11-05 (Builder's decision 4): one
  count per physical event, each section past its OWN Maximum Enrollment (`section_report.own_over_by` /
  `OverMaxSection.ownOverBy`) plus each room holding more students than its seats at a moment (its real occupancy,
  the save gate's test; 2026-11-09: before, every section in it was first held to its own max)
  (`section_report.room_event`, "HBH 1002 · 94-704 A + 94-804 A"; `OverMaxSection.roomEvents`), a room once however
  many sections meet there, never once per co-enrolled section. The max the figure reads is the TYPED Maximum
  Enrollment (`max_enrollment` / `maxEnrollment`) when the dataset records one (`records_max` / `recordsMax`, or any
  section carrying it), never `capacity`, the limit (the smaller of the max and the room's seats): a section in a room
  smaller than its max is the room's event, not "over its max" at the room's size, and a room past its seats counts
  once (PR #131 review, Codex; `Occupancy.own_max` / `OverMaxSection.ownMax`, a section event's `capacity` is that
  max); a section with no typed max in such a dataset has no section event; a dataset from before the typed max was
  recorded reads the limit as before. The gates and `over_by` / `overBy` keep the limit. `overMaxText` prints the binding side's numbers, ", shared with X" only when the
  pool binds ("4 / 3, +1 over" for a section over its own max inside a roomy pool; "53 / 38, +15 over, shared with
  95-752 A" when the pool binds); a suspect shared max (under `SHARED_MAX_MIN`) keeps its round 9 "check the data"
  reading whole, pooled numbers and overage, since no gate reads that pool. `SectionRow` gains
  `seat_load` / `seat_max` (the binding side's load and limit; `seat_max` null with no max on either side);
  `group_load`, `shared_with` and `shared_max` stay the pool's. `metrics.is_placeholder_room`, `shared_room_groups`,
  `shared_max`, `shared_max_suspect` and `SHARED_MAX_MIN` moved to `scheduler/occupancy.py` and stay importable from
  `metrics`. Dataset JSON is unchanged.
  Round 2 (2026-10-31, #114 revisited): the pool is no longer "the same room and time". A section pools with the
  sections in its normalized room at each moment it meets (a day in common, overlapping times, a mini in common;
  `roomMoments` / `occupancy.room_moments`), and each moment's limit is the room's seats (`room_capacity`, no longer
  display only; the smaller when two sections of the room disagree), else, with seats unknown, the sum of the
  moment's maxes as before; the side that binds is the tightest moment (`roomPools`, `sectionGroupLoads`).
  `SeatSide` and the refusals name the room and its seats (`poolSuffix`: ", shared with 90-801 A1 in HBH 1002 (10
  seats)", or "(room seats unknown)" on a confirmation). Going past a room's known seats is its own code (`over_room`,
  2026-11-09, the owner's answer; it took the same `confirmOverCapacity` as a section max before). 2026-11-19: Mark
  final confirms a room past its seats by room label and numbers in `confirmOverRoom`. 2026-11-20: a person's own
  save does too, in the same field (above). Unknown seats
  keeping the sum of the maxes, the smaller of two seat counts and external `enrolled` read as the section's own count
  are defaults; office to confirm (docs/CLIENT_GUIDE.md, Shared rooms). The advisor view and advisor Ask still count a section's
  own max (`scopedView`, `AskScope.groupLoads` unset); advisor requests (`changeTargets`) read the room rule.
- **Sections fill in proportion to their seats.** When every section of a course has a max, the engine's cost, repair
  and rebalance work on the fill ratio (load / max): a section with twice the seats takes twice the students. When a
  section has no max, equal counts, as before. By default the fill stops at the maxes where no room is bigger: 70 students
  in 20 + 40 seats (rooms unknown or no bigger) end 20 / 40 with ten `no seat` rows, and the rebalance never moves
  anyone into a full section; where a room is bigger, the leftover students are seated up to its seats (the room-seat
  rule). (Until 2026-11-10 `allow_over_capacity` held the ratio past the room as well, near 23 / 47 with everyone
  placed; the setting is gone.) `SectionRow.target` is that share,
  `fill_ratio` the ratio (null without a max) and `course_spread` = round(max |load − target|) over the course;
  `Summary.max_section_spread` keeps its name and is the largest `course_spread` (it was fullest minus emptiest).
  Second engine pass (2026-11-05): the share counts the seats a section can really fill (`engine.effective_seats`):
  a section whose room pool another course has filled is held at what the room leaves it and the students it cannot
  take are shared over its siblings by their seats, so `target` and `course_spread` measure imbalance the engine
  could remove, not a room's pooled limit (two 58-seat sections, one in a full 150-seat pool, read spread 28 before).
- **Undo an Ask change later.** An Ask Apply is a `batch` version with `via: "ask"` and the `plan {id, request,
  intents}` it applied; any editor can undo it from the plan card, "What Ask did" (the Ask drawer), Review › Versions
  or History › Versions through `POST /api/terms/{t}/changes/revert` (§3 Versions): the rows still as the plan left
  them go back in ONE new version, rows changed since are named and left. `GET /api/terms/{t}/changes?history=1` lists
  the head run's Ask applies and undos. Audit `ask_change_applied` / `ask_change_undone`; chain `schedule.batch` (with
  the plan's id and request) / `schedule.ask_undone`.
- **Ask.** `POST /api/assistant/ask` answers `source: "rules" | "model" | "local" | "model_words" | "local_words" |
  "app"` (`src/lib/ask-source.ts`; the drawer labels each answer "from the schedule" / "from the model, checked against
  the schedule" / "written by the model, not checked against the schedule" / "from the app"). `rules` is for facts
  and typed plan rows derived from the schedule. `app` is for policy, permission refusals, hints, application errors,
  and missing-data guidance. The same distinction applies with the hosted or browser model enabled. `model` and
  `local` identify validated plans. `model_words` and `local_words` identify unverified prose.
  Recognized numeric questions are answered from schedule data within the viewer's scope or get an explanation of
  what Ask can report. This includes counts and the active schedule's mean number of distinct scheduled courses per
  student and percentage of students with at least one placement. Both denominators include students with no placements.
  Providers do not receive those numeric requests. Comparisons between terms use the existing recorded-count forms.
  The request also accepts
  `plan.baseVersionNumber` (a card made for an older
  version is marked stale and can't be applied). New replies: a typed "undo" → `"Nothing is undone by typing. Press
  Undo on the plan card, or open 'What Ask did' at the bottom to undo an earlier Ask change (also under Review ›
  Versions and History › Versions)."`; a `runId` that is not the head run → `"Plans are made on the working run; the
  run on screen is not it. Open the working run first."` (and a `versionId` that is not the latest version → `"Plans are made on the latest version, v13; this page shows an older one. Reload the page, then ask again."`, since plans are computed on the latest version); a request in which no token matches a course, section,
  program, ID, name or known verb → `"I didn't understand that. Try one of these: …"` with three examples (no model
  call). New intent `add_requirement {andrewId, course, to?: string | null}` and assistant action `add {andrewId,
  course, to?}` ("add 93-861 back for x00000003", "put x00000003 back in 93-861 A"): with a section the row is placed
  and locked, without one it is unplaced with the reason "added from Ask". New typed forms: a group into one section
  ("move all BIDA students into 95-866 A" → `move_group {select: {program, course}, to}`) and a list of IDs separated by
  commas, spaces, "and", ", and" (round 8.2), "&" or "+" (round 8.2 fix: also ";" and a comma after the last ID;
  spaces alone only between IDs that hold a digit; an ID with no digit counts when at least one piece of the list is
  an Andrew ID of the caller's scope, the run for staff and the advisor's programs for an advisor; a section-shaped
  piece such as "A1" makes it no list) (unknown IDs each named once, with the term and the run (`NOT_IN_TERM`, the
  round 8.1 "A student the run doesn't have" item below): `"I don't see <id> and <id> in <term>, Run #<n>. Use the
  Andrew ID, or the name as the student list spells it."`; the whole list waits until every ID is in the run, and an
  ID only the term's newest upload has gets that item's "Build again" sentence instead; more than 50 IDs: `"That list
  has n students; one request takes at most 50. Split it into smaller lists and ask once for each."`, since the
  version records at most 50 intents for the undo). Round 8.2:
  the list may name where the students come from, `move <ids> [from | out of | in] <course> [<letter>] to <section,
  or a letter of that course>` ("move test0004, test0007, and test0022 from 90-713 A to 90-714 A"); the intents take
  that course, so a target in the other course of an either/or group plans as a `switch` row (drop + place). A typed
  source letter rides on the `move` intent as optional `from` (a section key; stored intents without it still parse),
  and a student not in that section is skipped: `"test0007 is in 90-713 B, not 90-713 A"` (the one-student "move …
  [from | out of | in] <course> <letter> to …" too; round 8.2 fix: it takes the list's source words, so "move test0007
  out of 90-713 A into 90-714 A" is one `move` intent with `from`, not a student called "test0007 out of"). A list is
  also read where a one-student or group form names its student ("swap … for <ids>", "fix the conflicts for <ids>",
  "move <ids> to a different section of …" (IDs joined without "and"), "drop … for <ids>", "… even if it's full",
  "add … back for <ids>"): one intent per ID, same rules. Round 8.2 fix: "… even if it's full" (and "anyway", "over
  the max") reads the same optional source before its target, `override_capacity` gains optional `from` (checked
  like a move's), and its `course` is the source's; a target in another course is answered before any student is
  looked up with `"Going over a section's max works only within one course, and 90-714 A is not a section of 90-713.
  To switch to 90-714, ask without \"even if it's full\": a switch needs a free seat."` (`overMaxOneCourse`; an
  intent from the model or a follow-up that crosses courses is skipped with the same words). The advisor Auto
  (`…/advisor/terms/{t}/ask`) proposes one change per ID on a running seat count, at most 5 (more, or a "fix" list:
  one sentence); an ID outside the advisor's programs answers `"I don't see that in this term's data."` like one
  nobody has. Round 8.2 fix: the running count only takes seats (a proposal's target seat is held for the next; the
  seat it would free is not offered, since it may never be applied), so every proposal passes the changes route on
  the head alone and in any order, and each proposal's `seatsFrom` / `seatsTo` are the head's.
  A typed parse that fails only on an unknown "who"
  tries the model first when one is on, else that sentence. The staff "full" answer counts sections sharing a room and
  time together: `"No section is at or over its max right now (sections sharing a room are counted together)."` With
  one term on file the drawer never mentions other terms.
- **A newer upload wins.** `POST …/runs` (kind `engine`) is 409 `"A newer dataset was saved for this term since this
  page loaded. Reload, then build again."` unless `datasetId` is the term's latest or a derived dataset whose
  `baseDatasetId` is the latest; the clients refresh the term and build once more from the newest dataset. `POST
  …/datasets` with `derived: true` takes and stores `baseDatasetId` (400 `"Unknown baseDatasetId."` when it is not a
  dataset of this term); `inputs.students.programMap` keeps the confirmed program-code picks; `CreateRun.seededFromMaster`
  records a first build that kept the Master sheet's letters as locked placements.
- **Which pages seed a first build** (2026-11-06, the Builder's live QA on Set B). The Master sheet's section cells are
  stored with the checked dataset (`CreateDataset.masterSeed`, read back as `DatasetFull.masterSeed`), so a first build
  (no head run) locks them from every build button alike: Upload's Build schedule (the convert's rows, or the stored
  seed when it builds the saved dataset), the Dashboard's Build and the Build page (`/run`, with "Keep locked
  assignments" on; off, the letters are ignored). Each posts `seededFromMaster` and asks about clashing letters the same
  way (build-schedule.ts `lockedStart` / `confirmReleased` / `lockedOutcome`; `buildAndSaveRun` with no `seed` reads the
  dataset's seed itself, `seed: null` is no seed on purpose). A rebuild keeps the head's own locks and never re-seeds.
- **Convert (`school_bundle`)** answers `program_map_confidence`, `tabs_found`, `hidden_tabs`, `term_hints`,
  `tba_sections` and `warning_groups[].level`; `sections_csv` gains `room` and `room_capacity`, `students_csv` a last
  column `track`; a wrong workbook in a slot is one error naming the slot and its tabs ("Is this the right workbook for
  this slot?"); hidden tabs are never read; no cell text of an unrecognised tab is echoed.
- **File names.** The engine's exports (`_export_file`) and the browser's filed copies (`archiveFilename`), zips
  (`programFilesZipName`) and the workbooks in them start with `DEMO_` (synthetic) or `TEST_` (test), added once; real and
  anonymized terms add nothing, and `DATA_MODE_STAMP.real` is `""`. Every file refusal (`validate`, `reimport`,
  `school_bundle`) names the uploaded file, and an OLE file (an old `.xls`, or a workbook saved with a password) is
  refused before parsing. `schedule` answers `kept_locked`.
- **A busy database is retried on the server** (`installContentionRetry`, §6 The activity log) before the 503; the
  browser sends its filings and claims one at a time (`api.ts` `queued`). `GET /api/owner/system` adds
  `contentionRetries`.

**2026-10-26 (round 8.1: staff Ask counts every section, unknown students name the run, Upload asks before leaving
rows out, file-name term hints, the school master highlight, Export status):**
- **Staff Ask sees every section.** `POST /api/assistant/ask` builds the staff view with `staffTermView`
  (`src/lib/ask-terms.ts`): `scopedView(…, { allSections: true })`, the loads of `sectionGroupLoads`
  (`src/lib/over-max.ts`) and the head run's number, for the term on screen and for a term the request names. So
  "full", "who is in", "sections <course>" and "how many <program> students took <course>" also cover sections no
  program lists, and count sections sharing a room and time together, as the Dashboard does. The "full" header is
  `"<n> section(s) at or over the max (sections sharing a room are counted together); <k> are over it:"` (`"; 1 is
  over it"`, `"; none is over it"`, left out when every listed section is over), so it can be matched with the
  Dashboard's over-max count. A named term's "full" counts shared rooms too and names the term: `"<n> sections at or
  over the max in <term> (sections sharing a room are counted together)…"`, or `"No section is at or over its max in
  <term> (sections sharing a room are counted together)."` (the term on screen keeps the round 8 sentence). A
  section that shares its room reads `"<key>: <group load> / <max> seats taken (with <other keys>) (<n> left) ·
  <times> · mini <m>"`, and "who is in" adds `" It shares its room and time with <keys>: <group load> of <max> seats
  taken together."`. The advisor view (`scopedView` without the option) and its answers are unchanged.
- **The widened "full".** The question also matches "over its / their max", "over the maximum", "over the limit",
  "above / past / beyond capacity", "exceeds the max", "overbooked", "overenrolled" and "no more seats"
  (`FULL_RE`), and a request starting with "any", "anything", "anyone" or "anybody" counts as a question
  (`looksLikeQuestion`).
- **A student the run doesn't have.** `NOT_IN_TERM(who, where)` names the term and the run: `"I don't see <who> in
  <term>, Run #<n>. Use the Andrew ID, or the name as the student list spells it."` (the round 8 entry's "in this
  term" is the older wording), for a typed change (one ID, an ID list or a name) and for a question that names an ID
  the run doesn't have. When the head run was built on neither `term.latestDatasetId` nor a derived dataset whose
  `baseDatasetId` is it (`newerUploadId`), the route reads that newest upload once, only on this refusal path: the
  students it has get `"<id> is in the newest upload but not in Run #<n>. Build again to include it."` (`"<id> and
  <id> are in the newest upload but not in Run #<n>. Build again to include them."`), the rest the sentence above
  (`notInRunReply`). Plans and answers never use the newest upload. A question about a named term: `"I don't see
  <id> in <term>, Run #<n>."` (staff; the advisor's `"I don't see <id> among the <programs> in <term> students."` is
  unchanged). The three no-model hints end `"… the App owner adds a model key under Settings › Model key (or sets one
  on the server)."` (2026-11-14, with the shared GROQ_API_KEY). Round 8 of the review of PR 170: only with no key set
  up; with Ask's model switched off they end `"… Ask's model is switched off, so Ask can't read anything else in free
  words."`, in an outage on the typed forms alone, and after a model read the request with nothing to show they start
  `"I couldn't turn that into a change or an answer. These typed changes work: …"` (or `"These questions work from the
  stored schedule: …"`) (`noModelHint`, `HintPath` in `src/lib/ask-plan.ts`).
- **Convert (`school_bundle`).** No shape change. A Master row left out for having no program names its Andrew ID in
  `warnings` and in the `missing_program` group's `examples` (`"master sheet row 7: test0004 has no program / track;
  row left out"`; a placeholder ID is not named), and `term_hints` read from file names take more shapes
  (`term_hints_in_name`: underscores, hyphens, short codes such as `SP25`, the year first). §2 `school_bundle`.
- **Upload.** `convertGate` (`src/app/(app)/upload/upload-state.ts`): engine errors and every error-level group
  other than `missing_program` block as before; `missing_program` asks once per convert signature ("3 students have
  no program", rows and IDs, five at most, then "and 2 more"; **Build without them** / **Fix the Master sheet
  first**). Build asks once per convert signature when a file-name hint names another term (`termHintQuestion`:
  "The Master sheet file name says Spring 2025; this term is Fall 2026. Build anyway?", **Build anyway** / **Go
  back**). Both answers live in session memory (`leftOutAckFor`, `termHintAckFor`), cleared by `invalidateConvert`
  and `clearSession`. The dataset's import report also keeps the "row left out" lines (`REPORT_WORTHY`, §3
  Datasets). The convert summary in sessionStorage (`convertSummary`, `ConvertSnapshot`) gains `termHints:
  {source, text}[]` (at most 20 pairs; `source` at most 80 characters, `text` at most 40); an older snapshot reads
  as `[]`. Both Build buttons carry a title saying why Build is off (`buildBlockedReason`).
- **School master export** (in the browser; `src/lib/school-master.ts`, `src/lib/xlsx.ts`). A cell the run newly
  fills takes its column's placement style (DATA_FORMATS.md). `SchoolMasterContext.highlight` (Export's "Highlight
  what this run changed"; its default is `highlightByDefault(status)`: on for a draft or test run, off for a FINAL
  master, and a pick holds for the status it was made under) gives new, changed and cleared cells a light-yellow fill:
  `xl/styles.xml` gains one solid fill (`FFFFF2CC`) and one `cellXfs` copy per distinct base style
  (`applyFill="1"`), with both counts updated; without it the styles part stays byte for byte. The result adds
  `highlighted` (cells) and `highlightSkipped` (`"This workbook has no styles part, so the changed cells were not
  highlighted."`, else null). "Use the Master sheet filed at Upload" appears when the run's dataset has
  `inputs.students.sourceFileId`, read from its base upload when the run's dataset is derived (empty `inputs`;
  `uploadRecordId`, `src/lib/dataset-source.ts`; Results reads the base's import report the same way), and fetches
  `GET /api/files/{id}` on the click only, one `data.export` chain entry per fetch.
- **School master mark tab (round 8.2).** `schoolMasterExport` hands every given `mark` to `Xlsx.setNoticeSheet`
  (`src/lib/xlsx.ts`). A master that is not the real FINAL gets a last tab named `masterMarkTab(mark)` (the
  description without " · Run #n vN": "TEST DATA · DRAFT", "DRAFT", "TEST DATA"; at most 31 characters) with the
  description in A1 and `masterMarkLines(mark)` below; every workbook view opens on it and no other tab is selected.
  An earlier one is found by its A1 (`isMasterMarkA1`: exactly the descriptions `masterDocDescription` writes) and
  removed first, so a real FINAL (description "") removes it and adds none; no `mark` leaves the tabs as they are.
  `SchoolMasterResult` adds `markTab` (the tab added, else null) and `markSkipped` (why it was not added, else null:
  `NOTICE_TOO_MANY_PARTS` past 200 parts, then "File › Info still says “<description>”."). Export's download note adds
  " It opens on its “<tab>” tab." (or that reason). The filed copy (`sanitizeSchoolMasterForArchive`) is still the
  Students tab alone. The package changes are in DATA_FORMATS.md.
- **Export events.** `acknowledge` is recorded and read against the run and version on screen (the draft when a
  FINAL run also exists), `mark_sent` against the run the program files come from (`Term.finalRunId`, else the head
  run); the Dashboard's Advisor workbook column reads `mark_sent` from that run (§3 Audit). Program files To / CC use
  the message panel's `recipientsFor` (nothing filled on a Test term), and Status is Marked sent >
  Downloaded, not sent > Not sent yet (`programFileStatus`; no send log since 2026-10-29). "Download zip + message" prepares any missing workbook
  itself before it records the `advisors.zip` export.
- **Cheat sheet with no program.** The Class calendar's All programs sends `export {file: "cheat_sheet.xlsx"}` with
  no `program` (`exportProgramArg`), and the engine builds every section, as it always could; the button reads
  "Cheat sheet · all programs (XLSX)" or "Cheat sheet · <PROGRAM> (XLSX)".
- **Pointers.** Messages name places that exist: Settings › Advisor addresses, Settings › Model key, Undo final
  (admin) on Export, Review › Section capacity (`src/lib/settings-pointers.test.mjs`).

**2026-10-26 (round 9, stream B: room limits, rooms edited in the app, one units formula, rosters):**
- **A section's limit is the smaller of its typed max and its room.** `Section.capacity` is the limit:
  `section_limit(max, seats)` (`scheduler/rooms.py`, twin `src/lib/rooms.ts sectionLimit`): the smaller of the
  Maximum Enrollment and the room's seats, the one that is known when the other is not. The room's seats are the
  capacity edited in the app (below) when one is saved for the room, else the room sheet's, else the typed room
  Capacity. New `Section.max_enrollment` (JSON `max_enrollment`, written only when > 0) keeps the typed max, so a
  build can work the limit out again. A room smaller than the max: `"Room HBH 1006 seats 38 but 90-819 A has max 40:
  the room's 38 seats are the limit."` (past five sections one line ending "the room's seats are the limit; check the
  rooms"). The pre-flight's Section max detail says "(the smaller of Maximum Enrollment and the room's seats)".
- **Room capacities edited in the app.** `GET /api/terms/{t}/rooms` (staff who can read the term) and `PATCH`
  `{room, seats}` (admin and above, edit rights; `seats: null` clears it) answer `{roomCaps: RoomCap[]}`. Stored once
  per workspace (`workspaces/{w}.roomCaps[normalized room] = {room, seats, updatedBy, updatedAt}`, at most 1,000),
  one `settings.room_capacity` chain entry per change `{room, before, after}`; the same number again writes and logs
  nothing. 400: `"Enter a whole number of seats from 1 to 2000, or clear it to use the room sheet."`. Room names
  match with spaces and punctuation ignored (`normalize_room` / `normalizeRoom`).
- **They apply at convert and at every build.** `school_bundle` takes `room_overrides: {room, seats}[]` (room 1–80
  characters, seats 1–2000, at most 1,000; else 400 before any file is read) and warns `"Room HBH 1006: capacity
  changed in the app to 30 (room sheet says 38); using 30"` (group `room_edited`). Its `sections_csv` names the limit
  `section_limit` next to `max_enrollment` (as typed) and `room_capacity` (the files' seats, without the edit);
  `validate` keeps that limit (field `limit`, matched only by its exact header). Every build
  (`build-choices.datasetWithChoices`) reads the edits and the term fresh and applies `withRoomCaps` then
  `withUnitTargets` before the course picks; nothing to apply keeps the dataset id. `validate`'s dataset carries
  `records_max: true` (round 9 review), so a build works every limit out again from `max_enrollment` and
  `room_capacity` even when no section has a typed max. A dataset uploaded before round 9 has neither: an edit only
  lowers its limits.
- **One units formula.** `units_vs_target = units + freed - target` (freed: the units of the courses the student is
  exempt from, `models.Dataset.freed_courses` / `units.ts freedCourses`, except a course every either-or group of the
  student's program that holds it is "remaining" or "pick" in; one that also sits in a waived group still counts),
  `metrics.units_vs_target` and `src/lib/units.ts unitsVsTarget`; the student report used `units -
  target`. The pre-flight checks students with exemptions too: `"N student(s) below their core unit target
  (exemptions count toward it): …"`, else `"Every student meets their core unit target (exemptions count toward
  it)."`. Term unit targets (1–400) win over the programs file's at every build. `advisor_<P>.xlsx`: a Cover line
  `"N student(s) below the unit target — see 'Units & flags'"`, a "Below target" column ("Below by 12") and light red
  rows on Units & flags.
- **Rosters for professors.** `export` takes `file: "section_roster.xlsx"` with `section` (a section this schedule
  places students in; else 400, and `section` with any other file is a 400) and `file: "section_rosters.zip"`. See
  §2 `export`.

## 0. Conventions

**Two servers, one origin.**
- **Engine**: `POST /api/engine` (Vercel Python function; in `next dev` a rewrite in `next.config.ts` forwards it to
  `http://127.0.0.1:8000/api/engine`). Stateless compute; it reads `access/{email}` (and, round 6, `system/owner` for an
  address with no row) for the role check (§4), and its one write (round 6, built in this round) is the activity-log
  entry it appends before it returns a file. Next must never define `src/app/api/engine`.
- **Next routes**: everything else under `/api/` (Node runtime, Admin SDK). The main Firestore writer. The browser
  reads Firestore only through listeners: its own `access/{email}` row (the real-time lock), from round 5
  `term_live/{termId}` of the term on screen (live updates: a counter with no student data), and from round 6, for
  the App owner only, `system/owner`; the rules deny everything else.
- The browser orchestrates: it calls the engine for compute, then posts the result to Next to persist.

**Auth.** Every request sends `Authorization: Bearer <Firebase ID token>`. Next and the engine both verify the token
(signature, expiry, and Firebase's disabled/revoked state: one Auth lookup per request), `email_verified === true`,
and the caller's role. Addresses are exact and lower-cased. No address is configured anywhere (round 6: the App owner
is the `system/owner` document; `SUPER_ADMIN_EMAILS` is gone). The token is a Bearer header, never a cookie (the
`hz_dev` device cookie is recorded, never used for auth), and every non-GET request whose `Origin` is not the
request's own host (loopback hosts in emulator mode) is 403 `"This request came from another site."`. With emulator
variables set (local only), both servers answer only requests whose `Host` (and, at the engine, `X-Forwarded-Host`) is `127.0.0.1`, `localhost` or `[::1]` with a port, else 421; the Auth emulator without the
Firestore emulator is refused at start-up, and Next refuses emulator variables under `next start` and on Vercel.

**Roles.** `superadmin` > `admin` > `editor` > `viewer` > `advisor`; each staff role can do everything the ones below
it can. `viewer` (round 5) is read-only staff: every staff read, no write. `advisor` (brief 4) is not a staff role: it opens only the `/api/advisor/…` routes, scoped to
programs and terms, and every staff route answers it 403 `"Advisor access covers only the advisor view (your
programs and terms)."`
Sign-in is allowed only if the email is verified and one of these is true (first match wins):
1. `superadmin`: the App owner (round 6: the one server-only document `system/owner`, matched by the token's uid,
   email and Google sub; it has no access row and no address is written in the code), or an `access/{email}` doc
   with role `"superadmin"` **and** a `.edu` address.
2. listed staff: `access/{email}.role` is `"admin"`, `"editor"` or `"viewer"` **and** the address ends in `.edu` (`cmu.edu`,
   `andrew.cmu.edu`, or any other `.edu`). Being `.edu` alone is never enough.
3. advisor: `access/{email}.role` is `"advisor"`, the address ends in `.edu`, and `expiresAt` is still ahead.
   `roleFor` gets the whole doc and checks the date on **every** request, so an expired or removed advisor is refused
   on the next call; an expired advisor gets 403 `"Your advisor access ended on <Mon D, YYYY>. Ask the program office to extend
   it."` (and `GET /api/me` answers `role: null` with `advisorExpiredAt`). One doc per address, so staff wins: an
   address with a staff row is never an advisor (Add advisor refuses it; a staff add over an advisor row replaces it
   and logs `advisor_remove`). The engine never accepts advisors (it has no program filter).

A workspace invite does **not** grant sign-in or engine access. Owners may invite only people already on the staff
list; an unlisted address is 400 with `"Ask a super admin to add this person first."` Workspace membership still
scopes terms. A listed editor who is a workspace member can call the engine because they have an access doc.

Nothing else grants access. The token email is matched exactly (lower-cased, never trimmed). Next and the engine
re-read the access doc on every request so a Remove rejects the next call (found roles are not cached). Removing
someone also deletes their workspace memberships. The last super admin row can't be removed or demoted (round 9; the
App owner, who always exists and is not a row, doesn't count, and neither do rows a pending transfer deletes), and the
recipient of a pending transfer can't be changed or removed by anyone (409). "No access"
is remembered per instance for 3 s (an add on `/access` clears it on that instance); a Firestore error fails the
request (Next 500 / engine 403) and is never remembered. The engine has no role-specific ops: any role may call it.

**JSON.** Request and response bodies are JSON. Responses carry `Cache-Control: no-store`. Every non-2xx response has
the body `{"error": "<plain-language message>"}`. Messages never contain gender; 5xx messages never contain
exception text. `api.ts` throws `ApiError` (an `Error` whose `message` is `body.error` and whose `status` is the HTTP
status) for every non-2xx.
Round 10 (F1): every `api.ts` call has a time limit (90 s; the engine 75 s, Ask 40 s, uploads 120 s) and may carry
its caller's Stop (an `AbortSignal`, merged with the limit). A call cut off by its limit throws `ApiError` status 0
code `"timeout"` ("The server didn't answer in time; it may still have saved. Refresh to check."); a stopped one,
status 0 code `"aborted"`. `engine()` tries a call once more, 700 ms later, after a 502 or 503 only, never after a
500, a 504, a time limit or a Stop; a 504 (the platform stopped the engine) reads "The scheduling engine ran out of
time before it answered, so nothing came back. Try again in a moment."

**Words (round 8 of the review of PR 170, 2026-11-23).** A request whose words hold a lone half of a surrogate pair
(half of an emoji: Firestore refuses one in a text under 40 UTF-16 units, a raw 500, and stores U+FFFD in place of one
in a longer text) is a 400 in words before anything is read or written, on every route that stores a text the request
sent or names a document by one: `"This request holds half of a character (part of an emoji), so nothing was saved."`
(`HALF_REFUSAL`, `src/lib/store.ts`), for a dataset `"These files hold half of a character (part of an emoji), so
nothing was saved."`, the choices and sheet routes' own words (§3 Choices), and on the advisor's Ask, before the hourly
count, `"This question holds half of a character (part of an emoji), so it was not asked. Type it again."`. Round 8 adds
a run (its label, warnings and acknowledged warnings), a dataset (the import report, the files' names and columns, a
program's advisor emails), the note on a decided request, an advisor's or a staff member's name or note, a filed copy,
the model key and the advisor's question; `tests/live-emulator.test.mjs` tries each on the emulator. Round 9 adds a
program's recipients (`program-recipients.ts`: a raw 500 for a short program name, U+FFFD stored for a long one, and a
program with a lone half cleared with a 200 that stored nothing). A text an app page cut by UTF-16 unit (a change's
`reason`, an Ask plan's `request`, its cited rows, a run's warnings, a missing file's reason) first drops the one
first half it may end in (`withoutCutHalf`): the pages cut before a character since round 8, but a tab opened before a
deploy runs its old code until it is reloaded, and the app makes no tab reload. Text the server cuts with `cutWhole`
(`src/lib/choices.ts`) is cut before a character, never inside one: a hand batch's reason, an Ask plan's request, a
change applied from Ask (its reason at 300 units: a whole reason with an emoji at the cut was refused as holding half
of one), cited rows, the advisor's audit entry. Round 9 cuts these whole too, which were cut by UTF-16 unit: a
change's reason at 500 (`edits.ts`: an advisor's edit, by hand or from their Ask, and a request staff approve, each
refused when its whole reason had an emoji at the cut), a program's recipients and a Test term's message, a filed
copy's program, file name and reason, a missing file's program, a room's name and the room sheet's texts, an advisor's
note and an error report's stack lines. Since round 9 `cutWhole` cuts at a character as it is shown
(`Intl.Segmenter`), so a flag or an emoji with a skin tone is kept or dropped whole. An Ask plan's reason (200 units,
`assistantReason`) and an Ask undo's reason (300 units) are still cut by UTF-16 unit, then drop the one first half the
cut may end in (`withoutCutHalf`): never half of an emoji's code, but a flag or an emoji with a skin tone at the cut
can keep its first part only.

**Casing.**
- Engine wire = snake_case. Next wire = camelCase. TypeScript = camelCase everywhere.
- `api.ts` `engine()` converts request keys camel→snake and response keys snake→camel. Next routes are called with no
  conversion. Anything Next stores that came from the engine (dataset, assignments, unplaced, summary, settings) is
  stored in its camelCase form.
- Conversion rule (copy it exactly into any other client, e.g. `scripts/seed.mjs`):
  - snake→camel touches only keys matching `^[a-z][a-z0-9_]*$`: each `_x` becomes `X` (`mini1_units` → `mini1Units`).
  - camel→snake touches only keys matching `^[a-z][a-zA-Z0-9]*$`: each `X` becomes `_x`.
  - Every other key is left alone: Andrew IDs (lower case, no `_`), program codes (upper case), section keys (contain a
    space), course numbers (contain `-`).
  - The **values** of keys named `files`, `mapping` and `exemptions` are copied verbatim, because their own
    keys are data (file kinds such as `program_settings`, scheduler field names, Andrew IDs).
  - Values are never converted. Enum strings (`program_settings`, `s3_rosters.xlsx`) and scheduler field names
    (`core_unit_target`) stay snake_case in TS.
  - Engine keys never have a digit right after `_`, and TS keys never have two capitals in a row, so the conversion
    round-trips.

**IDs.** `termId`, `runId`, `versionId` and server audit ids are Firestore auto ids; browser-recorded audit ids are
32 hex characters (§3 Audit). `datasetId` = first 32 hex chars of
`sha256(canonicalJson(dataset))` (canonical JSON = object keys sorted recursively, no whitespace; `src/lib/hash.ts`).
Next answers 400 for any path id that does not match `^[A-Za-z0-9]{1,64}$`.

**Times.** Firestore stores `Timestamp`s; JSON responses carry ISO 8601 UTC strings. Class times are minutes after
midnight. Days are letters from `MTWRF` (R = Thursday). Mini is `"1" | "2" | "F"` (F = full semester).

**Section key** = `"<course> <section>"`, e.g. `"95-703 A"`. It is derived, never stored on a section.

**Size limits.**

| What | Limit | Status |
|---|---|---|
| Engine request body | 4,400,000 bytes | 413 |
| One uploaded file (decoded) | 3 MB | 400 |
| The four school workbooks together, as sent: the `school_bundle` request body (base64 data, names and keys) | 4,300,000 bytes ("4.3 MB"), below the engine's 4,400,000 | refused in the browser before the request, naming the two largest files (round 8) |
| Next POST/PATCH body | 1,000,000 bytes | 413 |
| `assignments` JSON in a Next body | 200,000 bytes | 400 |
| Anything over 4.5 MB | rejected by Vercel itself (non-JSON body) | 413 |

**Status codes.** 400 invalid request · 401 missing, expired, revoked or disabled sign-in · 403 not allowed (no
access, role, or data-mode gate) · 404 not found (a deleted term is not found) · 405 wrong method · 409 conflict
(stale base, term final or archived, finalize a practice/test run or a version with a conflict or missing course,
nothing to undo, duplicate term name, a transfer already pending, the pending recipient's row, a build on a dataset
that is no longer the term's latest upload: round 8) · 413 body too large ·
421 emulator mode reached through a non-loopback host name · 429 an hourly limit, or (round 6) today's activity limit
("You've reached today's activity limit; it resets at midnight Eastern time.") · 500 unexpected · 503 the daily database
quota, or (round 6) the activity log couldn't be written ("…so nothing was changed."; a busy database: "The database
was busy, so nothing was changed. Please try again.", answered, since round 8, only after the server has itself run the
transaction again up to 3 more rounds; §6). Round 6 also adds 401 `code: "reauth_required"` (fresh sign-in)
and 403 `code: "ownership_transferred"` (§3).

## 1. Shared shapes (engine wire, snake_case)

```ts
type FileKind = "sections" | "students" | "programs" | "program_settings" | "exemptions"
type Mini = "1" | "2" | "F"

type Dataset = {                       // "dataset JSON v1"
  v: 1,
  records_max?: true,          // round 9: written by validate (a section with no max_enrollment has none typed)
  sections: { course: string, section: string, title: string, units: number, mini: Mini,
              meetings: { days: string, start: number, end: number }[],
              capacity: number,        // the planning target (round 9: the smaller of the typed max and the room's
                                       // seats); 0 = unknown / unlimited. Seating stops at the room, not here
                                       // (the room-seat rule)
              enrolled: number,        // seats held by students outside this run
              room?: string,
              room_capacity?: number,  // round 8: the room's seats; written only when > 0
              max_enrollment?: number }[],  // round 9: the Maximum Enrollment as typed; written only when > 0
  students: { andrew_id: string, program: string,
              track?: string }[],      // round 8: the program code as uploaded, only when the mapping changed it
                                       // (≤ 40 characters; written only when set)
  programs: { name: string, core_courses: string[], core_unit_target: number, elective_units: number,
              advisor_emails: string, director_emails: string,
              sheet?: string }[],      // #111: the office's Conflict Sheets tab (≤ 40 characters; written only when set)
  exemptions: { [andrew_id: string]: string[] }             // exempt course numbers
}
type Program    = Dataset["programs"][number]
type Assignment = [andrew_id: string, course: string, section_key: string, locked: boolean]
type Unplaced   = [andrew_id: string, course: string, reason: string]
```

- `dataset_from_json(dataset_to_json(ds))` equals `ds`.
- Deterministic order, because the dataset id is a hash: `sections` by section key, `students` by `andrew_id`,
  `programs` by `name`, each `exemptions` list sorted; `core_courses` keep curriculum (file) order.
- A dataset never contains gender. A `gender` / `genders` / `sex` key anywhere in a request body is rejected (400).
- **Practice**: a dataset with no exemptions (`exemptions` is `{}`) produces practice runs.
- Round 8: `room_capacity` and `track` are written only when set, so a dataset from before keeps its hash. A negative
  or non-integer `room_capacity`, or a `track` over 40 characters, is the usual 400 "not a valid dataset".

**Settings** (`Settings.from_dict` with bounds). Missing keys take the default; unknown keys are ignored; a value of
the wrong type or out of range → 400 naming the key (no clamping).

| key | default | bounds |
|---|---|---|
| `weight_balance` | 10 | 1–30 |
| `weight_over_capacity` | 60 | 0–100 |
| `weight_mini` | 3 | 0–10 |
| `weight_long_day` | 4 | 0–10 |
| `max_day_span_minutes` | 480 | 240–720, integer |
| `weight_day_stack` | 1 | 0–10 |
| `rebalance` | true | boolean |
| `place_tba` | true | boolean (2026-11-20, the TBA question): the term's answer to "Place students in classes with no set time?". false: the build places nobody new in a section with no meeting time (`models.build_may_fill`), kept rows stay, each request left out is unplaced with "`<course>` has no set time this term, and this build does not place students in classes with no time" (one text per course; its `suggest_fix` is `{kind: "none", text: "Place the student by hand in Review if they should take it."}`), and `warnings` gets "This build does not place students in classes with no set time (TBA). Left out: 94-125 (32 students). Needs attention lists them, one line per class." (or "… No required class was left out."). The section report gives such a section its own load as `target`, leaves it out of `course_spread` and the uneven reasons, and its `capacity_note` starts "No set time: this build did not place students here."; `preview_move` never rates it (never `best`), gives it the note "No set time. This build did not place students here. You can still pick it." and leaves it out of `targets`. A course with full timed sections ends its "no seat" reason with " (not used by this build: B has no set time)". `result.settings.place_tba` echoes it, and the run stores it as `settings.placeTba`. On a build (the `schedule` op and `createRun`) an absent `place_tba` / `placeTba` is read as false (exclude): no answer means do not place new students in classes with no set time, so a TBA row sent with no answer is refused (2026-11-20 external review). The browser always sends an explicit boolean, so an absent key arises only from an old or non-UI client. Display and interaction ops (`check`, `preview_move`, `report`, `apply_move`, `reimport`) keep the neutral include default (true), so a saved run with no `placeTba` still renders as before. The check after a build (`build-check.ts`) sends the run's answer, and for a run saved without one the term's (`tbaAnswerOf`; true only while the term has none, review 2026-11-25), so its suggestions follow the answer staff gave. A non-boolean is 400 "setting 'place_tba' must be true or false". |
| `use_preferences` | false | boolean (2026-11-20, the build plan 4): the term's "Use students' preferred courses when nothing else decides". The course pick is written by the app before the engine (`src/lib/preferences.ts applyPreferences`, `scheduler/preferences.py apply_preferences`); here only a preferred section: with it true, every other section of a course whose section the student prefers costs `WISH_COST` (25) more, so the student takes it only when it has a seat, no Monday to Thursday clash, is a section the build may fill, and balancing keeps the course within the band. `result.settings.use_preferences` echoes it; the run stores it as `settings.usePreferences`, and `createRun` refuses (409 "The setting for students' preferred courses changed. Build again.") an engine run whose value differs from the term's. A non-boolean is 400 "setting 'use_preferences' must be true or false". |
| ~~`allow_over_capacity`~~ | — | removed 2026-11-10: accepted with any value and ignored (never a 400), so an old client or a term's stored settings still build; nothing seats past a room |
| `seed` | 7 | 0–2147483647, integer |

```ts
type Summary = { students, assignments, hard_conflicts, unplaced, max_section_spread, over_capacity_sections,
                 students_with_long_days: number, mean_mini_imbalance_units: number,
                 spread_measure: number }   // metrics.Summary; spread_measure (PR 3, 2026-11-10) = 2: max_section_spread
                 // is the largest course gap from target (one decimal); a stored run without it measured the old way.
                 // 2026-11-20: 3, the same gap read over the sections a build may fill (models.build_may_fill: never a
                 // Z section, and no section with no set time when place_tba is false); History calls a run of any
                 // other measure "not comparable"
                 // over_capacity_sections (2026-11-05, Builder's decision 4) = metrics.over_max_events: the sections
                 // past their own max + the rooms past their seats with their sections held to their maxes, a room once
                 // max_section_spread (round 8) = the largest course_spread: the worst section's distance from its
                 // seats-proportional share, in seats (it was fullest minus emptiest)
type SectionRow = { key: string, course, title, section, mini, times: string, assigned, existing_enrolled,
                    total_load, group_load, shared_with: string,   // round 2: the load with, and the names of, the
                                                    // sections in its normalized room at its tightest overlapping moment
                    shared_max: number | null,      // round 2: that moment's limit, the room's seats when known, else the
                                                    // sum of the maxes (default; office to confirm); null alone or without one
                    seat_load, seat_max: number | null,   // issue #114: the load and limit of the side that binds (own or pool)
                    over_by, capacity_status: string, check_data: boolean,
                    own_over_by: number,            // 2026-11-05 (Builder's decision 4): seats past the section's OWN max,
                                                    // the figure's section event (over_by stays the binding side's)
                    room_event: string,             // the figure's room event(s) this row is in, "HBH 1002 · 94-704 A +
                                                    // 94-804 A" ("; "-joined; "" for none), counted once in the summary
                    target: number,                 // round 8: the course's students × this max / the sum of the course's
                                                    // maxes when every section has a max, else total / n
                    fill_ratio: number | null,      // round 8: total_load / capacity (2 decimals); null without a max
                    capacity: number | null,        // the limit (Maximum Enrollment, else the room)
                    room_capacity: number | null,   // the room's seats ("Room seats"), the ceiling of the room's pools
                                                    // (round 2, #114; no longer display only)
                    over_capacity: boolean, course_spread,   // PR 3: course_spread = max(load − target) − min(load − target)
                    balance_reason: string }                  // over the course, one decimal; balance_reason: why a course
                    // above 2 is uneven ("locked_floor" | "room_full" | "holders_clash" | "needs_chain" | "stopped" |
                    // "movable", "" when even), its sentence in capacity_note
type StudentRow = { andrew_id, program,
                    track?: string,                 // round 8: the code as uploaded ("track (as uploaded)"); present only
                                                    // when some student's track differs from the program
                    scheduled_units,
                    core_unit_target?: number | null, units_vs_target?: number | null,   // round 8: both absent when no
                                                    // program has a core_unit_target > 0
                    elective_units_open: number | null,
                    exemptions: string,          // comma-joined course numbers, "" if none
                    freed_units_from_exemptions, mini1_units, mini2_units, long_days,
                    unplaced_courses: string,    // comma-joined, "" if none
                    soft_cost: number }
type SuggestFix = { kind: "unlock" | "move" | "none", text: string,
                    move?: { andrew_id, course, from: string, to: string } }   // present only for kind "move"
type Reports = { summary: Summary, section_report: SectionRow[], student_report: StudentRow[],
                 suggest_fix: SuggestFix[] }     // suggest_fix[i] belongs to unplaced[i] (see each op)
type Timings = { inputs, place, second_pass, rebalance, verify, reports: number }       // milliseconds
type Issue = { file: FileKind | null, row: number | null, message: string,  // row: 1-based sheet row, header = 1
               about?: IssueAbout }   // 2026-11-20: only on a line the reader marked as about one section's inventory
type IssueAbout = { kind: "tba" | "units" | "room_unknown" | "no_meeting",
                    section?: string,     // the section key the line names ("90-700 A")
                    room?: string, sections?: string[] }   // room_unknown: the room and the section keys that name it
type PreflightCheckId = "conflicts" | "integrity" | "unit_target" | "unplaced" | "over_capacity" | "practice" | "data_mode"
type Preflight = { ok: boolean,                                   // true when no check is "bad"
                   checks: { id: PreflightCheckId, status: "ok" | "warn" | "bad", title: string, detail: string }[] }
type ExportFile = "s3_rosters.xlsx" | "schedule.xlsx" | "assignments.xlsx"
                | "cheat_sheet.xlsx" | "conflict_sheets.xlsx" | `advisor_${string}.xlsx`  // advisor_<PROGRAM>.xlsx
                | "section_capacity.xlsx" | "section_roster.xlsx" | "section_rosters.zip"   // round 9: rosters
```

`suggest_fix`: a locked blocker → kind `unlock` ("Unlock 94-700 D1 and re-run"); else one unlocked blocker can move to
another conflict-free section on a copy → kind `move` with `move` filled ("Move 94-700 E2 → C2 (same days, different
time), then 95-717 fits in B2"); else kind `none` ("No single move frees a section"). Every `move` suggestion is
verified with `preview_move`. Round 6 (review, 2026-11-22): a course Review refuses the student whatever the section
(they are exempt from it, or it would be a second course of one requirement with a course they hold:
`overrides.review_refuses`, `apply_move`'s own check) gets that plain `none` fix with `alternates: []`, also on a
row the TBA answer left out (whose fix otherwise says to place the student by hand): every other fix offers the
course. A row kept
after a change gave "96-701 A has no conflict; assign it in Review" once the student took 96-702 of the same cell,
and the move op then refused 96-701 A. A course that already has a conflict-free section (e.g. after a manual drop) → kind
`none`, text `"<section key> has no conflict; assign it in Review"`. 2026-11-05 (the owner's direction on
needs-attention): every fix carries `alternates`, the real alternates the student may pick among, one row per section
`{key, section, from, times, mini, fits, conflicts, seat, seats, phrase, frees?}` (`overrides.alternates_for`): for a
`move` or `unlock`, each section of the blocker that frees the target (`frees` names it); for a fitting course, its
fitting sections; `[]` when no single move frees one. `phrase` is how the section differs from the one the student
holds (`pattern_phrase`: "same days, different time", "MW → TR", "once a week (R) instead of MW", "mini 2 instead of
mini 1, same days and time"; with no held section, its own pattern "TR 2:00PM-3:20PM, mini 2").

## 2. Engine: `POST /api/engine`

Body `{"op": "<op>", ...}`. Missing/unknown op → 400. Every call verifies the token first (401/403). Any other
method (HEAD, OPTIONS, …) → 405 with `Allow: POST`; a request http.server can't parse → 400; both as JSON.
Bad input, including engine `ValueError`s such as a conflicting move → 400 with the message. Anything else → 500
`{"error": "Something went wrong (ref <8 hex>)."}`; the log line holds the ref, exception type and traceback frames,
never the exception message.

Round 6 (built in this round, `scheduler/audit_chain.py`): `export` with a `file`, and `school_bundle`, append a
`data.export` entry to the activity log (the same entry shape, hash, head and daily caps as Next) once the request is
checked and **before** the file is built; when the entry can't be written the answer is 429 or 503 and no file. The
pre-flight alone (`export` without `file`) and every other op write nothing.

Ops that take `dataset` also take `assignments` + `unplaced` (current state; `[]` when there is none) and `settings`
(partial allowed). Unknown students/sections in `assignments` → 400 for every op except `schedule` (which drops them
with a warning) and `diff` (which does not need a dataset).

### `ping`

```ts
request  { op: "ping" }
response { ok: true }
```

Cheap warm-up. The browser sends this on sign-in so a later `validate` / `schedule` / `report` does not pay a cold Python start.

### `validate`

```ts
request  { op: "validate",
           files: { [kind in FileKind]?: { name: string, data: string } },   // base64; .csv/.xlsx/.xlsm/.xls
           mapping?: { [kind in FileKind]?: { [field: string]: string } },   // field -> normalized column; "" = leave unmapped
           fixes?: { file: FileKind, row: number, column?: string, value?: string, exclude?: true }[],  // ≤ 500
           fallback_programs?: Program[] }      // used when no "programs" file is sent (term.programs)
response { ok: boolean,                         // no errors anywhere and a dataset was built
           dataset: Dataset | null,             // null when ok is false
           practice: boolean,                   // no exemptions
           reports: FileReport[],               // one per sent file, in FileKind order
           errors: Issue[], warnings: Issue[],  // every file's issues + cross-file warnings (file null)
           placement_impact: PlacementImpact[], // #119: [] when none, or when the dataset is over the workload limit
           counts: { students, programs, courses, sections, exemptions: number,   // exemptions = (student, course) pairs
                     students_by_program: { [program: string]: number } } }
type FileReport = { kind: FileKind, filename: string, sheet: string | null, rows: number,  // data rows
                    columns: { name: string,           // normalized header: lower case, non-alphanumerics -> "_"
                               sample: string,         // raw value from the first data row ("" if blank)
                               field: string | null,   // scheduler field it feeds (snake), null = not used
                               match: "auto" | "confirm" | "derived" | "ignored",
                               parsed: string }[],     // how the first row parses for that field ("" if unused)
                    mapping: { [field: string]: string },   // effective mapping (send it back / save it)
                    missing: string[],                      // required fields with no column
                    dropped_pii: string[],                  // columns dropped as PII (privacy.PII_COLUMNS)
                    errors: Issue[], warnings: Issue[] }
// #119, read-only: one row per placement into a choice group the student's program lists fewer than two members of
// (Dataset.groups_for does not apply the group, so the build ignores the placement). The office has not decided which
// file wins; the engine today follows curriculum_wins. `placements` in the dataset are returned as sent.
type PlacementImpact = { andrew_id: string, program: string, group: string,
                         options: string[],          // the group's courses
                         placed: string,             // the Master's cell, as written
                         listed: string[],           // the group's courses the program's curriculum lists (0 or 1)
                         curriculum_wins: string[],  // courses required from the group today (after exemptions)
                         master_wins: string[],      // courses required from the group if the Master wins
                         differs: boolean,           // the two policies require different courses
                         column?: string }           // 2026-11-20: placed "EXEMPT": the column the EXEMPT mark is under
// 2026-11-20: an EXEMPT mark under a member the program does not list, where it lists exactly one other member (MS-DA
// EXEMPT under 90-711), is a row too: placed "EXEMPT", curriculum_wins the listed course, master_wins []. EXEMPT on the
// program's own listed course gives none. Upload turns each row that differs with one listed course into a question
// (one per program and pair: "map|<program>|<placed>|<listed>", options "sheet" and "map"); validate's warning for
// them reads "{n} {program} placement(s) into {course}: the curriculum map lists only {m} of {set} for {program}.
// Upload asks which course they take." A row whose program lists none of the set stays a note.
```

- Required: `sections`, `students`, and `programs` (or `fallback_programs`). Missing required file, unknown kind, bad
  base64, bad extension, file > 3 MB, malformed `mapping`/`fixes`/`fallback_programs` → 400. File content problems
  are **not** 400: they come back as `ok: false` with `errors`. Round 8: every file refusal starts with the uploaded
  file's name (`"<name>: file 'students' is larger than 3 MB"`, `"<name>: file 'students' must be .csv or .xlsx"`,
  `"<name>: file 'students' is not valid base64"`, `"<name>: this file is empty"`, `"<name>: this isn't a real Excel
  file; save it as .xlsx and try again"`), and a file whose first 8 bytes are the OLE magic `D0 CF 11 E0 A1 B1 1A E1`
  (an old `.xls`, or a workbook saved with a password) is 400 `"<name>: this file is password-protected or an old .xls;
  remove the password or save it as .xlsx"` before anything is parsed. `reimport` and `school_bundle` refuse files the
  same way.
- Match: exact alias → `auto`; `difflib` close match ≥ 0.75 → `confirm`; built from other columns (Subject + Catalog
  Nbr → course; Mtg Pattern → days + time) → `derived`; `IGNORED_COLUMNS` or unmatched → `ignored`.
- **Fixes** are applied to the file's table right after header normalization (so `column` is a `columns[].name`),
  before derived columns are built, mapping, and loading. `exclude: true` drops the row; otherwise `column` is set to
  `value` in that row. `row` is the 1-based spreadsheet row including the header (data starts at 2). A row outside the
  file or an unknown column → 400. This one mechanism covers the Upload page's "Exclude row", "Exclude section"
  (exclude every row of that section) and "Enter time". Value fixes are applied before exclusions.
- A `mapping` entry naming a column that is not in the file is skipped with a warning and that field is matched
  automatically, so a saved mapping from an older file still works. A file that can't be read at all is an error
  issue (`row: null`), not a 400.
- Size caps (CSV and .xlsx alike): more than 50,000 data rows → one error issue `"<file>: spreadsheet has more than
  50000 rows"`. CSV logical records (including multiline headers) with more than 200 columns are rejected before
  building a table. Every .xlsx (per-file and `school_bundle` alike) is checked from its zip directory and cell
  coordinates before any sheet is opened (`scheduler/xlsx.py` `check_workbook`; python-calamine would otherwise
  allocate a dense range out to the far cell): more than 200 parts, more than 30 MB unzipped, or a cell past row 50,001
  or column 200 is one error issue (validate/reimport) or one `errors` entry naming the slot (`school_bundle`, `ok:
  false`): `"this workbook has more than 200 parts; save a copy with only the data tabs and choose it again"`, `"this
  workbook is more than 30 MB when unzipped"`, `"a tab reaches row <n>; 50,000 rows at most. Delete the rows below the
  data and choose it again"`, `"a tab reaches column <XFD>; 200 columns at most. Delete the columns past the data and
  choose it again"` (coordinates only, never a cell value). .xlsx columns past the 200th were silently ignored before
  and are refused now. Round 2 audit (F, 2026-10-31): the cells of every tab entry a read follows are
  added up, counted from A1 to each tab's last row and column (each merged range in full), and more than
  `MAX_XLSX_CELLS` = 2,000,000 (`scheduler/limits.py`) is refused before a reader opens the file: `"this workbook's
  tabs add up to <n> cells, counted from A1 to each tab's last row and column (or each merged range in full);
  2,000,000 at most. …"`; more than 20,000 merged ranges (`MAX_XLSX_MERGES`): `"this workbook has <n> merged ranges;
  20,000 at most. …"` (both defaults; office to confirm). The format is taken from the bytes, not the name: a file
  that starts with the zip magic (an .xlsx renamed .xls or .csv) is read and checked as an .xlsx; a real legacy
  `.xls` stays refused. Each file's errors and warnings, and the cross-file warnings,
  list the first 200 issues plus one `{row: null, message: "and N more"}`.
- PII columns are dropped on ingest and never echoed (a PII column is kept only when it feeds a field, e.g. `email` as
  the Andrew ID). A gender column is ignored like any other PII column. Error messages may quote Andrew IDs, never
  names.

### `schedule`

```ts
request  { op: "schedule", dataset, settings,
           programs: string[],            // programs to (re)schedule; [] = all in the dataset
           locks: "keep" | "ignore",
           assignments: Assignment[], unplaced: Unplaced[],   // base = current head version, [] for a first run
           room_decisions?: RoomDecision[],   // PR 4b-1: the term's room decisions (Term.roomDecisions), ≤ 1,000
           master_seed?: [andrew_id, course, section_key][],     // 2026-11-20: the dataset's stored Master seed
           room_confirmed?: [andrew_id, course, section_key][],  // 2026-11-20: the head version's roomConfirmedAt
         }
// RoomDecision { section, days, start, end, mini, from_room, to_room, unit?: string[] }   (the id is worked out
//               again: "<section>|<days>|<start>|<end>|<mini>|<from_room normalized>", room_moves.decision_id)
response Reports & { assignments: Assignment[], unplaced: Unplaced[],   // suggest_fix aligned with this unplaced
           timings: Timings, timing_ms: number, practice: boolean,
           warnings: string[],            // e.g. base assignments dropped because the student/section is gone
           kept_locked: number,           // round 8: locked base placements kept as they were (at the same section;
                                          // a fire-limit move or a Mon-Thu clash release is not counted)
           stopped_early: "place" | "second_pass" | "improve" | "balance" | null,   // round 10 (PR 3: "balance"): the stage the time limit stopped
           settings: Settings,            // effective settings (defaults filled)
           room_decisions: DecisionStatus[],          // PR 4b-1: what each decision did
           room_recommendations: Recommendation[],    // moves recommended, never applied (scheduler/room_moves.py)
           room_problems: RoomProblem[],              // units no recommendation can size
           unfit_rooms: RoomFlag[],                   // rooms no room fits, even with every recommendation taken
           fire_limit: FireOut[],                     // the unprotected locked rows moved out of a full room or left
           fire_outside: FireOutside[],               // rooms the fire limit took from, still past their seats with outside rows
           room_flags: RoomFlag[],                    // every room still past its seats: protected rows, outside rows, prior enrollment
           moved_sections: Section[] }    // the sections the decisions moved, whole (dataset JSON), for the run's dataset
// DecisionStatus { id, section, status: "applies" | "done" | "stale" | "no_fit", why }
// Recommendation { id, ids, sections, meetings (indexes), days, start, end, mini, from_room, from_seats, to_room,
//                  to_seats, seats_needed, students, with: [{section, students}], clears, depends_on: string[],
//                  alternatives: [{room, seats}], decisions: (RoomDecision & {id})[], why }
// RoomProblem { room, days, start, end, mini, sections, missing, why }
// FireOut { andrew_id, course, from, to: string | null, room, seats, days, start, end, mini, avoid_if, friday,
//           instead: string | null }   // to: the section transferred to (kept locked there); null: left unplaced
// FireOutside { room, seats, days, start, end, mini, students: [{andrew_id, section}] }
// RoomFlag { room, days, start, end, mini, students, seats, seats_needed, with: [{section, students}], why }
```

- PR 4b-1 (the owner's rules, 2026-11-11; from 2026-11-09 the engine moved rooms on its own, which it no longer does):
  `room_decisions` are applied first, each only while its meeting (by identity, never row index) is still in
  `from_room` and `to_room` (a room with known seats) still fits beside the decisions kept before it
  (tried oldest first, a unit as one group (units linked through a shared member are one group), each kept when it fits beside what is kept already; after each one kept, the earlier ones that did not fit are tried again before any later one, so a later decision never pushes out an earlier one that fits and one that no longer fits never pushes out a newer one; what is kept is never taken back; with no typed max a raised room-derived limit is checked in the section's other rooms too; and the rooms keep the seats they had before the decisions, so a decision never hands a room's other classes more seats. The recommendations are checked the way accepting them will be judged, `room_moves.recommend`: every one applies once accepted, even when it lets an older decision fit again; one that still would not after 8 re-plans is left out. The app lists one click's decisions by id in code-unit order, the engine's own); otherwise its status is `stale` ("no longer matches the
  files; decide again"), `no_fit` ("no longer fits; decide again") or `done` (already in that room), and it is not
  applied. A unit's decisions (`unit`) stand or fall together. Applying one changes the meeting's room; the section's
  room follows when none of its meetings is left in the old one, and a limit worked out from the room is worked out
  again. Then a room past its seats at one moment (the same-moment occupancy of `occupancy.py`, Friday included; Mini 1
  and Mini 2 never meet at once) on the office's own load (prior enrollment + kept rows) gets a RECOMMENDATION, found
  on a scratch copy and never applied: one unit (the sections of one course meeting together in that room at the same
  times; a partner with no typed max is a `room_problems` entry instead) to a room that fits at every moment of the
  meeting, every other class there counted at its need (the larger of its max and its students). Order: a move that
  clears the overage (`clears`), then the smaller need, the smallest room, the same building, the name; `depends_on`
  names the earlier recommendations or saved decisions it fits only because of. Candidates are the sections' rooms
  with known seats and `Dataset.rooms`, the rooms the saved decisions emptied included (read on the files before the
  decisions); never a placeholder. A room no recommendation relieves is in `unfit_rooms`. A row that names a physical
  room but carries no seats gets the room's seats when the dataset is read (the rows' seats, else `Dataset.rooms`; a
  limit worked out from the room follows: `room_moves.with_sheet_seats`, every op), so the placement, the room flags
  and the recommendations count the same seats (Codex review of #144: the placement did not read a sheet-only room's
  seats). 2026-11-19 (review of #153): the browser's build fills the same rows before
  it sends and stores the dataset (`rooms.ts withSheetSeats`, from `GET …/rooms` `termSheet`; never over a number the
  files give, and a saved capacity still goes over it), so the dataset a run is stored on carries those seats. Before,
  the engine planned to them while the stored dataset had none, and the save refused the build.
  **Past a room's seats a build keeps only the Master sheet's own placements and rows saved with the room confirmed**
  (the owner, 2026-11-20; build plan 8.2). `master_seed` and `room_confirmed` name them: a base row LOCKED at the
  section a `master_seed` row or a `room_confirmed` row names for it is protected (`scheduler/room_keep.py
  protected_pairs`; the same rule as `src/lib/room-keep.ts`, with shared test vectors in
  `tests/fixtures/room_keep_vectors.json`). Both missing: nothing is protected. A bad shape (not a list of three short
  texts) is a 400. Protected rows and every row of a student outside the build's `programs` stay in their sections,
  locked as they were, also in a room they fill past its seats. Any other locked row of a covered student that sits
  in a room past its seats goes to the fire limit, before anyone is placed: the room is brought back to its seats, or
  to what the protected and outside rows alone hold there, from the section furthest past its own max first; within
  it a student with another section of the course that has space and meets at a time they are free (never a Z
  section, never a class with no set time when `place_tba` is false, never past a room) is moved there and kept
  LOCKED; else the first by Andrew ID is released to the placement, and left unplaced with "no seat: <room> is full
  on <when> (<seats> seats); the room can't be overfilled" when nothing else fits. Each one is a `fire_limit` entry.
  A room the fire limit took from and had to leave past its seats with students outside the build's programs is a
  `fire_outside` entry. `warnings` has one "Fire limit:" line: "Fire limit: HBH 1002 is full on MW 9:00AM-10:20AM (3
  seats). Locked placements that are not the Master sheet's own, and were not saved with this room confirmed, put
  more students there, so the build moved them out; the room can't be overfilled. Flagged: 95-703 A. 1 student(s)
  moved to another section of the course with space, kept locked there and flagged in Needs attention: x00000001
  95-703 A -> 95-703 B. To keep a student in a full room, place them by hand and confirm the room." (at most 20 names
  per list; "… left for a person in Needs attention: …" for the rest). The build adds nobody to a room at or past its
  seats, and evens each course out around the rows that stay. Every room still past its seats is a `room_flags` entry
  (room, time, students, seats, the sections with their loads), and `warnings` has one line for them all: "1 room
  holds more students than it has seats. They are the Master sheet's own placements, rows a person saved with the
  room confirmed, students outside this build's programs or students enrolled before, so the build left them where
  they are and added nobody to this room: HBH A301, F 11:00AM-12:20PM (Mini 1): 163 students in 150 seats, 13 over
  (90-710 A 49, 90-710 B 49, 94-804 B1 65). It shows as OVER ROOM. Mark final will ask about it. To fix it, move a
  class to a larger room or move students to another section." (the first 8 rooms by name, then "and N more"). The op checks its own answer apart
  from the placement code: a room moment with more students than max(its seats, the protected and outside rows there,
  plus prior enrollment) adds the warning
  "The independent check found a room this build filled past its seats; do not export it." 2026-11-20: a result row
  in a section the build may not fill (a Z section, or `place_tba` false and no set time) that is not a kept row adds
  "The independent check found a student this build placed in a Z section or a class with no set time it does not
  use; do not export it." (`webapi.rows_the_build_may_not_add`). Rows kept in a Z section are named in one line: "2
  students are in Z sections, kept as placed: test0001 (95-796 Z1), test0002 (95-866 Z2). The scheduler does not place
  students in Z sections." (`webapi.z_kept_note`, the first 5 rows, then "and N more"). A required course whose only
  sections are Z sections leaves each request unplaced with "95-898 has only Z sections this term (Z1), and the
  scheduler does not place students in Z sections" (one text per course) and the `suggest_fix` `{kind: "none", text:
  "Place the student in the Z section by hand in Review if they should take it."}`. A full course with a Z section
  ends its "no seat" reason with " (not used by this build: Z1 is a Z section)". In the section report a Z section's
  `target` is its own load, it is left out of `course_spread` and the uneven reasons, and its `capacity_note` starts
  "Z section: the scheduler does not place students here." (then "Kept as placed: N students." when it holds rows).
  (From 2026-11-11 the fire limit took every kept row out of a full room; #160 turned it off on 2026-11-20; the owner's
  later decision the same day brought it back for the rows that are not protected.) Each decision that
  did not apply, the open recommendations (one line, at most 8 sentences), the problems and the room flags are in
  `warnings` too. The Build pages save the run on a derived dataset of the latest upload with `moved_sections` written
  in (`build-choices.ts datasetWithRoomMoves` / `withEngineRooms`: each meeting takes the engine's room and seats where
  they differ; a moved section its `room`, `room_capacity` and `capacity`), so every reader of the run sees the
  decided rooms; with none the run keeps the dataset it was built on. The request's dataset is never changed.

### `room_check` (PR 4b-1)

```ts
request  { op: "room_check", dataset, programs: string[], locks: "keep" | "ignore",
           assignments: Assignment[], unplaced: Unplaced[],   // the build's own start (lockedStart: the Master seed or the head)
           room_decisions?: RoomDecision[],
           stamp: { term_id, dataset_id, head_version_id, decisions_key, rooms_key } }   // strings ≤ 200 or null, echoed into the verdict
response { decisions: DecisionStatus[], recommendations: Recommendation[], unfit_rooms: RoomFlag[], problems: RoomProblem[],
           verdict: { v: 1, term_id, dataset_id, head_version_id, decisions_key, rooms_key, locks, programs,
                      input_digest: string,   // sha256 hex of everything the check ran on (webapi.room_check_digest)
                      recommendations: [{ id, ids, rooms: string[], depends_on, decisions: (RoomDecision & {id})[] }],
                      kid: string | null, sig: string | null } }
```

- The rooms as the next build will find them, on exactly what it uses (the page's own transforms, `datasetForBuild`;
  the same locks and scope; the same decisions): `engine.room_check`, which shares `kept_rows` and the office's load
  with `engine.run`. Nothing is stored. `verdict.rooms` is the pick then the other rooms that fit. `input_digest`
  (EGM review, 2026-11-11): sha256 hex of the canonical JSON (keys sorted by UTF-16 code unit, no whitespace,
  JavaScript's numbers: `hash.ts canonicalJson`) of `{term_id, dataset, programs (as the op read them), locks,
  assignments, unplaced, room_decisions}` as the request carried them; the decision write works it out again from
  Firestore. The handler (`api/engine.py`) signs the verdict with the room-check key, HMAC-SHA256(the activity log's
  signing key, `"room_check:v1"`) (never the activity log's key itself): `sig` = HMAC-SHA256 over `"room_check\n"` + its
  canonical JSON (snake_case keys, `kid` and `sig` left out), `kid` the key id (`audit_chain.sign_room_verdict`); with
  no key both are null and nothing can be saved from it (the Build page then builds without accepting, and says so).
  The Build page calls it with its own choices (Keep locks, programs) and the stamp from `GET …/rooms` (`decisionsKey`,
  `roomsKey`) and the term (`term_id`, `latestDatasetId`, the head version). Upload's and the Dashboard's Build run it
  too, on the exact request they are about to build (`build-schedule.ts buildAndSaveRun`), and build nothing while a
  recommendation is open: they open the Build page instead.
- 2026-11-10 (PR 3, balancing in the owner's order; `scheduler/balance.py`): targets by typed max (`Occupancy.own_max`;
  a section with no max weighs min(its course's average max, its room's seats), with neither an equal share), in two
  stages that meet at the switch-over (capped at min(max, the room's reach), then past the caps by max up to the reach);
  the engine moves toward them never below a section's fixed rows, until the course's gap from target is at most 2.
  Soft costs no longer veto a balancing move: every student moved against an "avoid if" note or into a Friday overlap
  is named in the schedule op's `warnings` ("N student(s) were moved to even out a course …") and the section report's
  `capacity_note`; the op adds "N courses uneven, all explained (…)" when any course stays above 2 (2026-11-19: the
  brackets count the courses under one fixed label per reason, so the line stays short however many there are; the
  clash group reads "Students' Mon-Thu classes at the low section's time: N"). An untimed section
  (no meeting time) joins the split with no room ceiling (2026-11-20: only one the build may fill, never a Z section,
  and with `place_tba` true). `stopped_early` may be `"balance"`: every other stage stops 3 s
  before the deadline and balancing runs to it. `weight_balance` ranks the first placement only.
- 2026-11-09 (the owner's balancing order: no room overflow, then as even as possible, then the max): when a course's
  students are more than its sections' maxes hold, the balance targets past the max are the one seat-proportional
  level each section can reach in its room (`engine.proportional_targets` with an Occupancy), and the rebalance may
  move an unlocked student into a section past its max when its room has the seat (a raised ceiling or the room's own
  seats at that moment). Below the maxes nothing changed.

- Round 10 (L1): the engine has a time limit of its own, `ENGINE_BUDGET_S` (scheduler/limits.py) from the start of
  the op, leaving 15 of the platform's 60 seconds for the sign-in check, parsing, the reports and the answer. Each stage
  checks the clock as it goes (per student while placing and in the second pass, per iteration of the rebalance, per
  candidate of the day-shortening swaps, per student of the capacity relief, per row of the leftovers' retry). Out of
  time while placing, the requests not reached are listed in `unplaced` with the reason "not placed: the build stopped
  at the time limit" (their `suggest_fix` says so, with no search) and the version can't be marked final until they are
  placed or the build runs again; out of time later, the complete schedule so far is answered as it is. Either way
  `stopped_early` names the stage, `warnings` ends with "The build stopped at the time limit; this is the best schedule
  so far. Build again with fewer programs to finish.", the independent conflict check still runs, and `createRun` keeps
  `stoppedEarly` on the run, in the chain details and in the activity row. The local dev server and Streamlit have the
  same limit; the CLI has none.
- Round 10 (L2): Build's Stop (Dashboard, Upload, Run; offered while the engine works, never while the run is saved)
  aborts the page's request: no run is saved, no "build failed" email goes out, and the toast reads "Stopped. No
  run was saved." (the uploaded dataset stays). The engine on the server is not told: it runs on to the limit above and its answer is dropped.

- 2026-11-05 (the Builder's live Set B QA): when "no seat" rows are left whose course is full in every section and most of
  those seats are the base's LOCKED rows (the Master sheet's own placements) plus prior enrollment, `warnings` carries
  one line (`webapi.locked_full_note`): `"69 request(s) have no seat because every section of 90-777, 95-703, 95-896 is
  full, and most of those seats are placements already locked (the Master sheet's own) and prior enrollment, not the
  scheduler's: 90-777 (18: A1 39 locked + 1 / 40: …); … A full section takes students up to its room's seats; these
  rooms have none left, and the build never adds a student to a room at or past its seats. Raise the max (up to the
  room) or add a section in the files, move the class to a larger room on the Rooms page, or unlock some of the
  office's placements in Students and build again."` (2026-11-20: it said "a room's seats are a hard limit" and named
  the page Review. 2026-11-10: the way out "Allow seats over the max" is gone with the switch.) With the room-seat rule (2026-11-06) each
  section says what bound it, naming the room that did: `"room full (HBH 1202, 50 seats)"`, `"a meeting's room seats
  are unknown, so the max holds"`, `"the room holds no more than the max (HBH 2011 has 10 seats)"` or `"the room's other
  classes may still need its seats up to their maxes (HBH 1204, 60 seats)"`. `tests/test_live_setb.py` pins the term:
  3,780 / 9 (90-777 A1 at its room's 50 seats; the BIDA 95-703 deadlock), the same with the old switch's flag sent
  (it was 3,788 / 1 with 90-777 A1 at 58 / 50 until 2026-11-10).
- Round 8: `kept_locked` counts the locked pairs of the base the run kept as they were (the Master sheet's letters a
  first build locked, a person's locks). It is a count, not a warning: keeping a lock is the normal outcome, and the
  page words the first build's count itself ("{n} placements from the Master sheet kept as locked …").
- Round 8: sections of one course fill **in proportion to their seats**. When every section of the course has a max,
  the balance term of the cost, the repair order and the rebalance pass use the fill ratio (load / max): the
  rebalance moves students from a section more than `engine.BALANCE_BAND` (2 seats since 2026-11-05: generally even,
  ±1–3 is fine) above its share to one more than the band below it, with the usual conflict, room, lock and personal-cost guards (equal maxes reproduce the old rule); a full
  destination receives nobody (since 2026-11-05 by default, and on every setting since 2026-11-10). The long-day pass (`_shorten_days`) also moves a
  student to a sibling seat when that shortens a long day and keeps both sections within the band of their share
  (`engine.BALANCE_BAND`, the rebalance's band), besides the load-preserving swaps. When a section has no max the
  rebalance keeps the old rule (fuller to emptier by head count, loads differing by 2 or more, only into a section with
  room). A negative `capacity` or `enrolled` is refused (400). When a
  section has no max, head counts, as before. The engine and `metrics.section_report` share `proportional_targets`.
- Second engine pass (2026-11-05): (a) the targets and the balance term use each section's effective seats (above);
  (b) a room several courses meet in at once is **shared by need** during the placement pass
  (`engine._pool_reservations`): its open seats are apportioned to the courses by what each needs from the room (its
  demand less the open seats of its sections elsewhere), so the course placed first no longer takes the whole room and
  leaves the next one `no seat` rows; the reservation is lifted before the second pass, and the reasons never mention
  it; (c) a repair gets a bounded **second level** from the second pass on (`engine._second_level`, `REPAIR_BUDGET`
  checks): when a blocker's alternates all clash with one more of the student's unlocked courses, that course moves to
  its own alternate first, so a core needing two coordinated moves is placed rather than listed (never a seat past the
  limit, never a Monday-to-Thursday clash); the alternate's seat, its shared room included, is checked after that
  course is lifted, since that course can be the very class filling the alternate's room at that moment (PR #131
  review, Codex), and checked again once the course has its new seat; (d) the rebalance runs once more after the leftovers' retry, whose repairs
  could leave a course lopsided; (e) the long-day swap search's budget is 300,000 checks (`SWAP_CHECKS`), at most 600
  per student (`SWAP_CHECKS_PER_STUDENT`), and a spent budget ends the swapping, not the move rounds.

- `locks: "keep"`: `run(ds, settings, base=current, programs=set(programs) or None)`; locked pairs and every
  assignment of an out-of-scope student are kept. `locks: "ignore"`: same, but in-scope locks are cleared;
  out-of-scope students keep theirs (their assignments are kept as they are).
  Empty `assignments` → no base.
- Unknown program in `programs` → 400.
- Deterministic for the same inputs and settings.

### `check` (2026-11-20: the check after a build)

```ts
request  { op: "check", mode: "facts", dataset, assignments: Assignment[], unplaced: Unplaced[], settings?,
           limits?: { unplaced?, uneven?, rooms?, long_days?, friday?, questions?, wishes? } }   // each 0..200; defaults 40/16/12/20/20/12/12
response { figures: Figures, facts: { unplaced: [{ andrew_id, course, reason, options: Option[] }],
           uneven: [{ course, gap, band, code, sections: [{ key, load, target }] }],
           rooms: [{ room, when, seats, load, sections: string[] }],
           long_days: [{ andrew_id, day, mini, span, options: Option[] }],
           friday: [{ andrew_id, a, b, options: Option[] }],
           questions: [{ andrew_id, kind: "second_course" | "exempt", courses: string[], sections: string[] }],
           wishes: [{ andrew_id, course, wanted, has, why: "locked" | "not_filled" | "clash" | "full" | "even", options: Option[] }],   // 2026-11-20: only with settings.use_preferences; a preferred section the student is not in (options only for "even")
           totals: { [list]: number } } }
request  { op: "check", mode: "score", dataset, assignments, unplaced, settings?,
           candidates: [{ id, changes: [{ andrew_id, course, to }] }] }                  // at most 50
response { base: Figures, accepted: [{ id, before: Figures, after: Figures, gaps: [{ course, before, after }], rooms: string[] }],
           rejected: [{ id, worse: string[] }] }   // worse: figure names, "invalid" or "none_better"
request  { op: "check", mode: "withdrawals", dataset, assignments, unplaced, settings?,
           programs?: string[], withdrawals: string[], rebalance?: boolean }   // 1–200 exact stored IDs
response { matched: string[], unmatched: string[], removed_assignments, removed_requests,
           moves: [{ andrew_id, course, from, to }], sections: [{ key, before, after_removal, after_rebalance }],
           rooms_over: [before, after_removal, after_rebalance], stopped_early: boolean }
Figures  { unplaced, clashes, uneven, room_over, max_over, long_days, friday }
Option   { key, times, free: number | null, course?, from? }   // at most 3 per row
```

`scheduler/check.py`. It reads the schedule with the engine's own measures and adds no rule. `uneven` sums each
course's gap past the balance band over the sections a build may fill; `room_over` and `max_over` are seats past a
room and past a section's own max; `long_days` is the engine's long mini-day count. An option has a seat, adds no
Monday to Thursday clash, is never a Z section and is a section the build may fill (the run's `place_tba`). `score`
applies the candidates greedily in the order given to a working copy, and keeps one only when no figure is higher and
one is lower. A change to a locked row, an unknown student or section, or a request the student does not have is
`invalid`. The op never writes and never changes its input.

`withdrawals` previews removal from all placements and open requests for the matched IDs. Optional rebalancing uses
the draft's section rules and current room seats, keeps remaining locks, and only proposes same-course moves in
courses affected by removals. Review results holds the input and preview in the signed-in tab.

`POST /api/terms/{t}/withdrawals` takes `{runId, versionId, latestDatasetId, withdrawals, moves?}` from a
confirmed preview. The editor must still have access to the current open draft. The server recomputes any selected
moves and checks the current room seats. The save creates a draft run and a filtered roster together and preserves the
original run and uploaded file. The latest roster used by subsequent builds also omits the withdrawn students.

### `report`

Reports for a stored version without changing it (used after reload and when opening any version).

```ts
request  { op: "report", dataset, assignments, unplaced, settings, programs?: string[] }
response Reports & { practice: boolean }       // suggest_fix aligned with the request's unplaced
```

`programs` (PR 3 review, 2026-11-10): the run's programs (`[]` or none = all). A scoped rebuild kept the unlocked rows
of students outside them as they were, so the report counts those rows as fixed (the section report's
`balance_reason`), the same as the fresh run did; `apply_move` reads its `programs` the same way.

### `preview_move`

Evaluates **every** section of the course for one student.

```ts
request  { op: "preview_move", dataset, assignments, unplaced, settings, andrew_id: string, course: string }
response { andrew_id, course, current: string | null,       // current section key, null if unplaced
           current_times: string | null,
           target: number,                                  // mean total load of the course's sections (older pages)
           targets: {[section_key]: number},                // round 8: each section's share (PR 3: by typed max)
           gap: number,                                     // PR 3: the course's gap from those targets now
           best: string | null,                             // non-blocked section with the lowest soft cost
           alternates: SuggestedAlternate[],                // 2026-11-05: every other section with fits / seat / phrase (alternates_for)
           candidates: { section_key: string, times: string,
                         verdict: "ok" | "warn" | "blocked",
                         conflicts: string[],               // section keys it clashes with (blocked iff non-empty)
                         load_before: number, load_after: number,   // enrolled + assigned; equal for the current section
                         capacity: number | null,
                         day_span: string,                  // e.g. "Tue/Thu 9:30 AM–12:20 PM (8 h 50)"; hours shown when over max_day_span
                         notes: string[],                   // e.g. "Time conflict with 94-700 B2", "Back-to-back after 95-891 B",
                                                            //      "Long day", "Over capacity (76 / 75)", "Best fit"; on a blocked
                                                            //      section also "Fits instead: B (same days, different time), D (MW → TR)"
                                                            //      or "No other section of 95-703 fits this week" (2026-11-05)
                         room_full?: boolean,               // a room it meets in has no seat for this student at some moment
                         is_current: boolean }[] }          // sorted by section key
```

`warn` = no conflict but at least one soft note (back-to-back, long day, over capacity, room full). 2026-11-20: a
`room_full` section is `warn`, not `blocked` (its note is "Room full (4 / 3 seats in HBH 1002)"). A person may pick
it and confirm the room on `apply_move`. It is never rated, so it is never `best`. Unknown student or a
course with no sections → 400. Back-to-back = another of the student's sections (shared mini, shared day) ends at
most 10 minutes before this one starts ("after") or starts at most 10 minutes after it ends ("before"). `day_span` is
the student's longest day among the section's meeting days with the section in place; the `(h mm)` suffix and the
"Long day" note appear only when it exceeds `max_day_span_minutes`. `best` = the lowest engine soft cost (the
student's personal cost plus the balance and over-capacity terms; round 8: the balance term uses the fill ratio when
every section of the course has a max, head counts otherwise). `target` is still the course mean.
2026-11-20: a Z section (its letter starts with Z, `models.is_z_letter`) is listed like any section but gets the note
"Z section. The scheduler does not place students here. You can still pick it.", is `warn`, is never `best` and is
left out of `targets` and `gap`; `alternates` never holds one. `apply_move` still moves a student there.

### `apply_move`

```ts
request  { op: "apply_move", dataset, assignments, unplaced, settings, andrew_id, course,
           to: string | null,               // section key; null = drop
           lock: boolean,                   // lock the moved pair ("Lock after moving")
           also_drop?: string | null,       // swap: another course of the student dropped in the same change
           confirm_over_capacity?: boolean, // the person confirmed going past the section's max
           confirm_over_room?: boolean,     // 2026-11-20: the person confirmed going past the room's seats (its own flag)
           programs?: string[] }            // the run's programs; [] or omitted = all
response Reports & { assignments, unplaced, from: string | null, to: string | null,
           also_drop: string | null, also_from: string | null,   // the dropped course and the section it left
           diff_counts: { changed, added, removed: number } }
```

A conflicting move → 400 with `"<to> conflicts with <keys>. Sections of <course> that fit this student's week: A → B
(same days, different time)."` (2026-11-05: the real alternates, `overrides.alternates_line`). 2026-11-10 (PR 2): the
op reads the clash from the validator's verdict (`clash_mon_thu`) with the exemption and the room, and refuses it
whatever the body says: the old `force: true` that kept a clash is ignored and the answer has no `forced`. A room
with no seat left answers 400 `"<to> has no seat left in its room (n / seats seats in <room>[, with <keys>]). Confirm
that you want to go past the room's seats."` until `confirm_over_room: true` is sent (2026-11-20; refused outright
before). `confirm_over_capacity` never answers for a room, and `confirm_over_room` never answers for a section max, a
clash or an exempt course. A refused
move answers nothing but the 400, so an `also_drop` sent with it is not applied anywhere. With `also_drop` the drop is applied first and `to` is checked
against the week that leaves (PR #131 review, Codex): a swap whose new section clashes only with the dropped course is
clash-free and saved in one step; a clash with any course the student keeps is still refused. Review's move panel and
the `POST …/versions` gate read the same week (the saved rows no longer hold the dropped course). After the change
(round 4, 2026-11-22) the op reads the changed student only, and every other student's rows go back as they came.
Round 5: whatever the change (a move, an add, a drop, a switch or a swap), what it leaves with no course is listed by
`reconcile_requirements` alone (§0, "A hand change"): a `requirement not met` row, facts only, whose fix is no search,
unless a build's row of the student is already under a course of it (a seat, a clash, "neither", no sections), which
then lists it with the build's words (round 6: they can name as the blocker the section the change dropped).
Before round 5 a change that was no switch first ran `mark_missing_as_unplaced` for that student (`"not assigned in
imported schedule"` under the course owed, `"… (either of A / B)"` for a cell) and a drop added `[andrew_id, course,
"dropped by a manual change"]`, each with a search for its fix; the search reads seats and clashes only, so it could
offer a course that would be a second course of one requirement ("90-706 A has no conflict; assign it in Review"),
which Review then refused. Before round 4 the op ran `mark_missing_as_unplaced` over the run's whole scope, so one
student's change could list another student's course. Lock/unlock without a move needs no engine call (see §7).
`lock: false` also clears an existing lock on the moved pair. The engine's flag is the panel's preview only: when the save puts the pair back into the section it
had in the run's first version, the server restores that version's flag instead (issue #118, below).

### `reimport`

The Export page's re-import step is gone; the op now serves **Upload › Store this year's schedule** (a past year):
the browser sends the Master sheet's section letters as a three-column CSV with `assignments: []` and
`keep_conflicts: true`, and the answer becomes a `baseline` run. The seed and the command line use it the same way.

```ts
request  { op: "reimport", dataset, assignments, unplaced, settings,
           programs?: string[],                        // the run's programs; [] or omitted = all
           keep_conflicts?: boolean,                   // default false; true keeps clashing rows (locked) and lists each clash once in warnings ("<key> conflicts with <keys>") — a stored past year
           file: { name: string, data: string } }      // edited schedule.xlsx (sheet "Assignments") or a CSV
response { filename: string,
           accepted: { row, andrew_id, course, from: string | null, to: string }[],
           rejected: { row: number | null, andrew_id: string | null, course: string | null,
                       section_key: string | null, reason: string }[],
           warnings: { row: number | null, message: string }[],     // e.g. over capacity (applied anyway; flagged)
           unchanged: number,               // rows identical to the base
           missing_from_file: number,       // base students with no row in the file (left unchanged)
           proposed_assignments: Assignment[], proposed_unplaced: Unplaced[],
           problems: string[],              // independent validate_schedule on the proposal
           summary: Summary }
```

Needs columns `andrew_id`, `course`, `section` (`locked` optional) → else 400. Unknown student, unknown section,
section not of the course (`"<key> is not a section of <course>"`; 2026-11-19: the preview rejects it now, as the
save does), or a duplicate `(andrew_id, course)` row → rejected. Each changed row is checked against
the student's proposed week (base plus all of that student's changed rows, so a swap works in any row order); clashing
rows are rejected `"conflicts with <keys>"`, last in file order first, until the rest fit. 2026-11-10 (PR 2, so the
preview and the save agree) a row that newly places a student into a course they are exempt from is rejected (the
exemption's words), and the rows left are read together, as the save gate reads them: a room moment with known
seats that the file fills past its seats, and grows, gives up its latest rows in file order that add to it until it
is back at its seats or at what the base had there (`"<key> has no seat left in its room (n / seats in <room>…).
Pick another section, or ask the office for a larger room."`; a re-import asks nothing, 2026-11-20); a move inside a full room adds nobody, and a swap between two full rooms
passes in either order. A room rejection can unwind a swap that needed it; the clash rejections are then worked out
again, so a row that clashed only with a rejected row is accepted. The rest are
**locked** → accepted. `keep_conflicts: true` (a stored past year) is the one deliberate exception: every row is kept,
clashes reported as warnings, rooms and exemptions unchecked, as the `baseline` save keeps them. `locked` (optional): on an unchanged row it sets or clears the lock (an accepted
row with `from === to`); changed rows are always locked. Unplaced marking and `problems` cover the run's scope (as in
`apply_move`). A past year's master sheet is imported the same way with `assignments: []`.

### `export`

```ts
request  { op: "export", dataset, assignments, unplaced, settings,
           file?: ExportFile,                // omitted → preflight only
           program?: string,                 // cheat_sheet.xlsx only: limit to one program's core courses;
                                             // omitted → every section (the Class calendar's All programs, round 8.1)
           section?: string,                 // round 9: section_roster.xlsx only, and required there: "95-703 A"
           programs?: string[],              // the run's programs; [] or omitted = all (pre-flight scope)
           run: { term: string, number: number, version?: number, status: "draft" | "final" | "test",
                  practice: boolean, data_mode: "synthetic" | "anonymized" | "real" | "test" } }
                                             // round 9 (QA D4): a missing or unknown data_mode reads as "real";
                                             // any other bad field is named ("'run.number' must be a whole number")
                                             // round 10 (F5): version is the version's number (a whole number from
                                             // 1, else "'run.version' must be a whole number from 1"); omitted, the
                                             // stamps say "Run #3" as before
response { preflight: Preflight,
           file: { name: string, content_type: string, data: string } | null }   // base64
```

- Preflight is recomputed independently of the optimizer on every call (`overrides.validate_schedule`,
  `metrics.hard_conflicts`, unit targets, unplaced, over-capacity). Checks, in this order:
  `conflicts` (bad if any hard conflict), `integrity` (bad if an assignment names an unknown student/section or a
  section of another course, or a student in the run's scope is missing a required course without an unplaced row;
  round 4, 2026-11-22: a requirement is read as Mark final reads it, `models.Dataset.requirements`, so a cell with a
  pick is met by any of its courses, and a pick or a Master replacement whose course is also an undecided cell's
  first course is checked too; before, a switch away from a pick read "missing required course {pick}" here while
  Mark final found nothing missing, and the Export page held Mark final back for it),
  `unit_target` (warn if a student in the run's scope is below the core unit target, round 9: units + freed - target,
  so exemptions count toward it and are no longer skipped; round 8: ok
  `"No unit targets on file (the curriculum map carries none)."` when no program has a target),
  `unplaced` (warn if any), `over_capacity` (titled "Section max" since round 8; PR 4a.1: the sections past their own
  Maximum Enrollment only, each once; warn if any, detail `"N section(s) past Maximum Enrollment: 95-885 B (72 / 70),
  …"`, else `"No section is past its Maximum Enrollment."`), `over_room` (titled "Room seats": each room past its
  seats at some moment, once, `metrics.over_max_events`; the two counts add up to `Summary.over_capacity_sections`.
  2026-11-19, build plan 8.2: warn if any, no longer bad, so `preflight.ok` stays true with a room over. Detail
  `"1 room has more students than seats at the same moment: HBH 1202 · 90-777 A1 (50 / 45 seats, +5). Mark final asks
  you to accept each room."` (a run that is FINAL was asked already, so its detail ends after the rooms; Export replaces
  the closing sentence with "Recorded as it was." on a stored past year, which is never asked), with several `"2 rooms have more students than seats at the same moment: …"` naming up
  to 10, else `"No room holds more students than its seats."`), `practice`
  (warn when practice), `data_mode` (warn for synthetic "files are marked DEMO" and for test "every file is marked
  TEST DATA"; ok for real and anonymized).
- Stamps: `DRAFT · Run #<number> v<version>` unless status is final; `PRACTICE` when practice; `SYNTHETIC DEMO DATA` or
  `TEST DATA` by data mode (real and anonymized add none). With any stamp, every `.xlsx` gets a first sheet named `Cover` listing term, run number
  and the stamps. All downloads are `.xlsx`. Round 10 (F5): with `run.version` the stamp and the Cover's first line
  name the version too (`DRAFT · Run #3 v5`, `Fall 2027 · Run #3 v5 (final)`); the version is in the Cover and stamp
  lines only, never in a new column, so the office's templates keep their columns. The `data.export` chain entry's
  details carry `version` when it was sent. A real FINAL file still has no stamp and no Cover.
- `cheat_sheet.xlsx`: one sheet per mini, 15-minute rows 8:00–21:00, merged cells per meeting, solid fills, hatch for
  mini 2. `conflict_sheets.xlsx`: one sheet per office tab (`Program.sheet`, else the program code; #111) in the school
  Conflict Sheets layout, ordered by the first member's program code; programs sharing a tab share one worksheet, and a
  name over 31 characters or alike another (case aside) is renamed (`" 2"`) and named on the Cover; overlapping
  sections share a fill color. Round 8: the Day columns hold the meeting with the most class time per week (days × minutes; then the one
  on more days; then the order the office's files gave, so a one-day evening lecture stays ahead of a shorter, earlier
  review), the Review columns
  the next one, and any further meeting goes under a last column "Also meets" (`"T 11:40AM-12:40PM; …"`); every
  regenerated workbook has a Cover with the line "Regenerated by the scheduler from this run. Tabs keep the office's
  Conflict Sheets names where the files gave one (a program with no tab is named by its code); the office's colours are
  not reproduced.", then "Tabs renamed for Excel (31 characters, no two alike): …" when a tab was renamed. `advisor_<P>.xlsx`: `P` must be a program
  in the dataset (else 400).
- Round 8 columns: `section_capacity.xlsx` gains "Room seats" right after "Max" (the room's seats; "Max" is the
  limit). The Students sheet of `schedule.xlsx` and the Units & flags and Details sheets of `advisor_<P>.xlsx` gain
  "track (as uploaded)" right after program, only when some student's track differs from the program, and drop the
  `core_unit_target` / `units_vs_target` columns when no program has a unit target.
- `name` is the suggested download name: `{DEMO_|TEST_|}<file stem>[_<program>]_<term with non-alphanumerics as
  _>_run<n>[_FINAL].xlsx`: the prefix by `run.data_mode` (round 8: `synthetic` → `DEMO_`, `test` → `TEST_`, none for
  real and anonymized), the run number, and `_FINAL` for a final run. E.g. `s3_rosters_Fall_2027_run3.xlsx`,
  `DEMO_schedule_Fall_2027_run3.xlsx`, `TEST_advisor_BIDA_Fall_2027_run3_FINAL.xlsx`. The browser's own files carry the
  same prefix once (§3 Files, round 8). `content_type`: xlsx
  `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.
- Round 9 rosters: `section_roster.xlsx` (name `{DEMO_|TEST_|}<course> <section> roster_<term>_run<n>[_FINAL].xlsx`):
  Cover (the stamps), "Section" (Course, Section, Title, Mini, Units, Meets, Room, Students) and "Roster" (Andrew ID,
  Name, CMU email `<andrew id>@andrew.cmu.edu`, none for a `rowNNNN` placeholder, Program, Meetings, Room, Mini /
  units). `section_rosters.zip` (`content_type` `application/zip`): one such workbook per section with students,
  entries `{DEMO_|TEST_|}<course> <section> roster.xlsx`. The roster's chain entry carries `details.section`.
- Uploaded text is never a live formula: every `.xlsx` cell is written as text.
- Files the browser builds itself (no engine call): `diff.xlsx` (compare),
  `audit.xlsx` (audit log). They are still audited as exports.

### `school_bundle`

```ts
request  { op: "school_bundle",
           room_overrides?: { room: string, seats: number }[],  // round 9: capacities edited in the app (Rooms page)
           room_sheet?: { room: string, seats: number }[],      // 2026-11-05: the workspace's rooms on file (RoomSheet.rooms, at most 2,000; seats 1–100,000), the room sheet when no room_capacity file is sent; a file wins; a bad row → 400
           choices_on_file?: { program: string, courses: string[], label?: string }[],  // 2026-11-05 (Codex review of PR #131): the term's "A or B" choices kept from an earlier Curriculum map (at most 200; 2–6 courses each), this term's placement groups and choice items when no curriculum_map file is sent (source "Curriculum map on file"); a file wins; a bad entry → 400
           placeholder_ids?: boolean,        // Test term only (the browser sends it when term.dataMode is "test"): a Students row with a blank Andrew ID gets row0002… and the name "Student row N", with one warning; a non-boolean → 400
           files: { conflict_sheets?: FileSpec, curriculum_map?: FileSpec, room_capacity?: FileSpec,
                    master_sheet?: FileSpec } }
response { ok, summary, sections_csv, programs_csv, rooms_csv, students_csv, exemptions_csv,
           program_settings_csv,   // #112: program,core_unit_target rows from the Curriculum map's "Core units: N" lines; "" when it has none
           rooms: { room: string, seats: number }[],         // round 11: the room sheet's rows, for Dataset.rooms
           unresolved_choices, or_groups, errors, warnings,
           warning_groups: { type, label, count, examples, message, level: "warn" | "error",   // level: round 8
                             members?: number[] }[],   // 2026-11-20: the indexes in `warnings` of the group's lines
           inventory: { message, kind, section, room, sections }[],   // 2026-11-20: the lines of `warnings` marked as
                                                     // about one section's inventory (TBA, -1 units, a room not on the
                                                     // room sheet, no meeting time); `message` is the line as written
           unknown_tracks: string[], guessed_tracks: string[],   // round 8: guessed_tracks = every non-exact code
           program_map_confidence: { [raw_code: string]: "exact" | "guessed" | "unknown" },   // round 8
           tabs_found: { [slot: string]: string[] }, hidden_tabs: { [slot: string]: string[] },   // round 8, per workbook
           term_hints: { source: string, text: string }[],   // round 8: "Fall 2026" seen in the files; source = the slot
                                                             // label or "{Slot} file name" (round 8.1: more shapes)
           tba_sections: string[],                           // round 8: section keys the sheets list as TBA (no time)
           room_drift: { room, sheet, saved, typed }[],      // round 10 (K2): a room_overrides room whose files' seats
                                                             // (the room sheet's, else the typed Capacity: typed true)
                                                             // differ from the saved ones, which were kept (not saved
                                                             // with the upload: after a reload only the room_drift
                                                             // warning group shows, without Upload's notice)
           rooms_source: "workbook" | "on_file" | "",          // 2026-11-05: where `rooms` came from: the room_capacity file, the room_sheet sent (no file), or neither
           sheet_questions: SheetQuestion[],                 // 2026-11-20: the exemptions cells the build does not use until Erin answers (below); summary.sheet_questions_unreadable / _disagree count them
           preferences: { [andrew_id: string]: string[] },  // 2026-11-20 (the build plan 4): the preferences the build may use ("90-711", "90-711 B"); summary.preferences counts them
           preference_notes: { andrew_id, sheet, row, value, label, why, where?, placed?, other_sheet?, other_row?, cell_why? }[],   // one per row read (a same-value repeat is none); why: used, unknown_student, unreadable, is_exempt_word, other_course, exempt, placed, asked, no_choice, no_section, two_values, too_many; summary.preferences_not_used counts the rest. Never the cell's text; shown on Upload, never stored
           preference_tabs: string[],                        // the tabs whose name contains "preference" that gave rows
           preference_tabs_not_read: { sheet, why: "no_id" | "no_value" }[],   // such a tab whose columns cannot be used
           schedule: { rows: [andrew_id, course, section_key][], students, unknown_sections: string[], duplicates } }  // the Students tab's section cells (first per student and course; unknown keys kept and listed, never invented); summary.schedule_rows counts them
  // SheetQuestion (2026-11-20, the build plan 3.1 and 5.1): one per student and requirement (a term either-or set
  // holding the cell's course, overlapping sets joined, else the course alone) with an unreadable cell, or with two
  // tabs that give different results. No mark and no exemption row is written for it.
  //   { id: "<andrew_id>|<requirement>", kind: "unreadable" | "disagree", andrew_id, courses: string[], label,
  //     cells: { sheet ("Students" for the Students tab), row, course ("" = a tab named for no course),
  //              read: "exempt" | "placement" | "unreadable", value: "EXEMPT" | course | "", section, why, named,
  //              text }[],             // text: the cell, at most 60 characters; in this answer only, never stored
  //     options: { id: "exempt" | "takes:<course>" | "instead:<column>:<course>" | "not_listed", label }[],  // ≤ 8
  //     fingerprint }                  // 16 hex; changes when a cell behind the question changes
  // why: question | words | section_like | two_courses | other_course | no_course | blank. The reader
  // (read_exemption_cell; the cases are tests/fixtures/exemption_cell_vectors.json): an exempt word first (Exempt,
  // Exempted, Waived, Waiver; trailing words allowed) = exempt from the cell's requirement; a course number or a
  // section key = a placement; "exempt from <course>" = exempt, never a placement; anything else = unreadable.
  // Parses school Excel workbooks into uploadable CSVs. Multi-course / OR curriculum cells become
  // unresolved_choices (not required cores). Review meetings become second meeting rows. TBA skipped.
  // Master Students → students + EXEMPT→exemptions (blank IDs get synthetic placeholders).
```

Round 8:
- **Capacity.** `apply_room_caps`: `capacity` in `sections_csv` is the limit = the courses tab's Maximum Enrollment
  when the cell is filled, a typed 0 included (headers `Maximum Enrollment`, `Max Enrollment`, `Enrl Cap`, `Enrollment Cap`, `Class Capacity`), else the
  room's seats (the room sheet's match first, then the typed room Capacity); the new column `room_capacity` is the
  room's seats, display only, and `room` travels too. Warnings: `"Room {room} seats {r} but {course sec} has max {m}:
  the max {m} is the limit; check the room."` (one count line past 5 sections), `"{course sec} has no Maximum
  Enrollment; using the room's {r} seats"`, `"{n} sections have no max and no known room capacity"`, `"Room {room}:
  typed capacity {t}, room sheet says {r}; using the room sheet's {r} seats"`, `"courses tab: no Maximum Enrollment
  column found (looked for …); every section's max is unknown"`, `"{course sec} has a Maximum Enrollment of 0. A limit of 0
  would mean no max, so the room's seats are used until the sheet is fixed. If the section is closed, take it off the
  courses tab."`. Groups `room_smaller`, `no_max_room` and
  `zero_max`. The five-table sections import follows the same rule (a typed 0 max is flagged in one count warning and the room stays the limit).
- **Program codes.** `program_map_confidence` says how sure the mapping of each raw code is: `exact` (an alias as
  written, or a program the Curriculum map or the Conflict Sheets name; a code that only its own students carry into
  the programs, through a filled seminar column, is not exact), `guessed` (the short fixed aliases `MS`, `MS3`, `MS-DC`, an alias plus a
  qualifier, a leading token or a prefix match) or `unknown` (nothing matched; the program stays "" and nothing is
  invented). The browser applies only `exact` codes and blocks Build until every other code has a pick (§3 Datasets,
  `programMap`). `students_csv` ends with a `track` column: the code as uploaded when the mapping changes it, empty
  when equal.
- **Wrong files.** Each slot's parser recognises its workbook by headers or tabs; a wrong workbook, a file whose every
  tab is hidden, or a file that is not a `.xlsx` is one **error** naming the slot and the tabs: `"Master sheet: no
  Students tab found (looked for a tab named Students or Student; tabs: …). Is this the right workbook for this slot?"`,
  `"Conflict Sheets: no tab has Course No / Section / Day headers (tabs: …). Is this the right workbook for this
  slot?"`, `"Curriculum map: no program cores parsed (tabs: …). …"`, `"{Slot label}: every tab is hidden (tabs: …).
  Unhide a tab or choose another file."` (any slot; the hidden tabs are named, and that slot is not read), `"Room
  capacity: no Room Number and Capacity headers found on the first tab (tabs: …). …"` (also for a first tab
  with course-list headers: Course, Section, Subject, Catalog Nbr, Class Section, a Maximum Enrollment name), `"Room
  capacity: this looks like the Master sheet, not a room list (tabs: …). …"` (a courses, Students or exemptions tab),
  `"Conflict Sheets: this looks like the Master sheet, not the Conflict Sheets (tabs: …). …"` (two of those kinds of
  tab, or only such tabs), `"{Slot label}: this file is not an Excel workbook (.xlsx). Save it as .xlsx and choose it
  again."`. Hidden tabs are never read and are listed once per workbook (`"{Slot label}: {n} hidden tab(s) skipped: …"`,
  group `hidden_tabs`). No cell text of an unrecognised tab is ever echoed, only tab names. A Conflict Sheets tab counts
  only with Course No, Section and Day headers (skipped tabs listed in one warning), and a courses, Students or
  exemptions tab never counts (`"Conflict Sheets: {n} Master sheet tab(s) skipped: …"`), so no program is named after
  it; a curriculum banner must look like a program label. A merged column-A block whose label is not one still ends the
  program above it; its courses are not read, with one warning naming the row, never the label (`"Curriculum map row
  {r}: the program heading was not recognised, so {n} course row(s) under it were not read. Start the heading with the
  program code (for example MAM) and convert again."`, group `curriculum_heading`).
- **One either-or requirement per program and set of courses (2026-11-22).** Curriculum map cells are matched by their
  order, so two programs that order a cell differently get a `placement_groups` entry each. A cell that lists, for a
  program that already has it, the same courses in another order adds nothing for that program (no second group of
  its own, and no place in another program's group of that order): the cell listed first is the requirement, and its
  order gives the default course and the saved exempt answer's key. One warning per program and repeated cell names
  both cells:
  `"Curriculum map [{program}]: row {r} '{cell}' lists the same courses as row {q} '{first cell}', in another order.
  They are one either-or requirement for {program}, so the order listed first is used: {course} is the first course,
  the one a student takes by default. List the requirement once on the Curriculum map, in the order you mean, and
  convert again."` (`"Curriculum map on file [{program}]: '{cell}' lists … '{first cell}', …"` for choices carried
  as `choices_on_file`, which have no row). Group `either_or_repeat` ("Either-or requirement listed twice"), level
  `warn`; `ok` stays true. The same order listed twice is one cell and says nothing.
  The group's `count` is the number of these warnings: the repeated cells per program. Round 2: a cell the reader
  gives a program twice is still one warning for it. A block headed for two programs ("AIM and AIM-16") that lists a
  set in two orders gives one warning for each program and a count of 2 (before, each warning twice and a count of
  4). The group's `message` for a count above 1 says how it counts: `"{n} cells on the Curriculum map list the
  courses of an either-or requirement their program already has, in another order (a cell read for two programs is
  counted once for each). The order listed first is used. List each requirement once, in the order you mean, and
  convert again."`
  Round 5 (2026-11-22): a dataset saved before this convert, with a group for each listing of such a cell, is read
  the same way by every build: the program reads one group per set of courses, the one listed first
  (`models.Dataset.groups_for`, `final-check.ts groupsFor`; another program's own group of those courses is never
  merged with it), and the `schedule` op adds one warning per program and repeated cell (`models.repeated_groups_notes`):
  `"{program}: the either-or requirement ({A}; {B}) is listed again as ({B}; {A}). It is one requirement, so the build
  reads it once, as listed first: {A} is the first course, the one a student takes by default."`, then, when the
  listing left out carries something the first does not, `" {n} student(s) of {program} has/have a pick saved for the
  second listing that the first does not have (e.g. {aid}: {pick}); it is not read."` and `" The saved answer for
  students exempt in it is "{answer}" for the second listing and "{answer}" for the first; the second is not
  read."` (`"… and none for the first, so the build asks for one; …"` when the first has none; said only when a student
  of the program is exempt in the cell), and last `" Convert the term's files again to list it once."`. A warning,
  never a question: an answer would be saved for the listing read and the other would still differ.
  **AIM and AIM-16** still share requirements. For the same set of courses, each uses its own dedicated block
  first, then a shared block, then a copy inherited from the other program. The selected order is used in both
  the placement group and the choice item. Older dataset snapshots retain their stored order.
- **Groups and rows.** `warning_groups[].level` is `"error"` for the Errors group and `missing_program` (`"{n} student
  rows have no program/track and were left out (rows …)"`), `"warn"` otherwise. Round 8.1: each such row's warning
  (and so the group's `examples`) names its Andrew ID, `"master sheet row {r}: {andrew_id} has no program / track; row
  left out"`; a placeholder ID (a Test term's blank-ID row) is not named: `"master sheet row {r}: no program / track;
  row left out"`. The group's message and level are unchanged and `ok` stays true: the browser asks before it builds
  without these rows (`convertGate`, the round 8.1 entry at the top). Other new groups: `email_ids` (an
  Andrew ID typed as an address keeps the part before `@`), `unreadable_cell` (2026-11-20, in place of
  `unreadable_section_cell`: one line per tab, `"{tab}: {n} cell(s) could not be read (rows 5 and 9). Upload asks about
  each one."`, the Students tab named "Students tab", no cell's text; message `"{n} cell(s) on the Master sheet could
  not be read. Upload lists each one by tab, row and student under Questions about the exemptions sheet."`),
  `sheet_disagree` (2026-11-20: `"{aid}: {tab} row {r} and {tab} row {s} disagree about {courses}. Upload asks which
  is right; the build uses neither until you choose."`), `unmapped_program`, `tba`. `tba_sections` lists the keys the courses tab or the Conflict Sheets
  skipped as TBA; a student placement into one of them is reported as `"unknown section {key} (student placement; the
  sheets list it as TBA, no meeting time; not invented)"`, and the `unknown_section` group message appends the TBA
  count. The courses tab's time wins over the Conflict Sheets on the same days (`"{course sec}: Conflict Sheets say
  TR 11:00AM, the courses tab says TR 11:30AM; using the courses tab"`); a courses-tab row repeated exactly is one
  meeting (`"courses tab: {n} duplicate row(s) removed …"`). `validate` warns once per program and course when a
  placement names a group the program lists fewer than two members of (`"{n} {program} placement(s) into {course}
  ignored: the curriculum map lists only {listed} of {courses} for {program}, so the group does not apply."`), and
  returns the same placements one row per student as `placement_impact` (#119, see the `validate` response). A Name
  cell `"Last, First"` (exactly one comma, two name-shaped parts) is read as `"First Last"`; a suffix or degree
  stays last (`"Doe, Jr., Jane"` -> `"Jane Doe Jr."`) and `"Jane Doe, Jr."` is kept. `term_hints` come from
  curriculum cells, Conflict Sheets tab names and header rows, and the four file names; the browser compares them
  with the term's season and year. Round 8.1: file names are read by `term_hints_in_name` (cells and banners still by
  `term_hints_in`): the base name without `.xlsx` / `.xlsm` / `.xls` / `.csv`, a lower-to-upper join split
  (`MasterSP25` → `Master SP25`), `_ - . , ( ) [ ] +` read as spaces; a season word (`fall`, `autumn`, `spring`,
  `summer`, `aut`, `spr`, `sum`) with a 2- or 4-digit year, a short code `FA` / `SP` / `SU` / `F` / `S` / `M` in
  capitals (`M` = summer) or `fa` / `sp` / `su` in any case, or the year first (`2025 Spring`); years 2020–2039 only.
  `Master_SP25.xlsx` → `{source: "Master sheet file name", text: "Spring 2025"}`.

### `diff`

```ts
request  { op: "diff", a: Assignment[], b: Assignment[] }
response { changes: { andrew_id, course, before: string | null, after: string | null }[] }  // sorted by (andrew_id, course)
```

`History.diff` semantics: a pair appears when its section differs (lock changes alone are not changes).

## 3. Next routes (camelCase on the wire)

Every route: `requireUser` (401/403) → `requireRole` → for term-scoped routes `requireTerm(termId, {forWrite})`:
404 when the term is missing or `status === "deleted"`; with `forWrite`, 409 when the term is `final` or `archived`
("This term is final; it can't be changed."). Run/version/dataset ids must belong to that term (else 404).
TS shapes: `src/lib/types.ts` (`Term`, `Run`, `Version`, `AuditEvent`, …).

Round 5: every staff **read** below marked `editor` (each GET, `POST …/audit` export / copy_ids, `POST /api/assistant/ask`)
admits `viewer` too; writes stay `editor` (a viewer: 403). Downloads also need download on (403 otherwise). The
per-person answer of every route is pinned in `src/lib/access-matrix.test.mjs`.

```ts
type Term = { id, name: string, year: number, season: "Fall" | "Spring" | "Summer",
              status: "open" | "final" | "archived" | "deleted",
              dataMode: "synthetic" | "anonymized" | "real" | "test",        // immutable
              programsInScope: string[],          // [] = all programs
              programs: Program[],                // from the latest dataset; copied into new terms
              createdBy: string, createdAt: string,
              headRunId: string | null, latestDatasetId: string | null, runCounter: number,
              settingsDefaults: Partial<Settings>,
              savedMappings: { name, kind: FileKind, mapping: { [field]: column }, savedBy, savedAt }[],
              deletedBy: string | null, deletedAt: string | null }
type Run = { id, number, kind: "engine" | "reimport" | "restore" | "baseline", status: "draft" | "final" | "test",
             datasetId, settings: Settings, programs: string[], practice: boolean, label: string,
             createdBy, createdAt, timingMs: number | null,
             summary: Summary,                    // mirrors the head version's summary
             warnings: string[], headVersionId: string, versionCounter: number,
             source: { runId, versionId } | null, finalizedBy: string | null, finalizedAt: string | null }
type Version = { id, number, parentVersionId: string | null,
                 kind: "engine" | "move" | "drop" | "add" | "swap" | "override" | "lock" | "unlock" | "reimport" | "restore" | "undo" | "batch",
                 // "batch" = one staff Ask plan (several changes in `changes[]`); "reimport" = the v1 of a
                 // "baseline" run (a past year stored from its Master sheet) or of an older re-import run
                 actor, createdAt, reason: string, summary: Summary,
                 diffCounts: { changed, added, removed },
                 change: { student, course, from: string | null, to: string | null } | null,  // move/drop/lock/unlock
                 // issue #118: a HAND move/add/swap/override (Review, an advisor's edit or revert, an approval) that
                 // puts a pair back into the section it had in the run's version 1 saves version 1's lock flag, not
                 // the caller's (the engine's row comes back unlocked; a kept Master lock stays), and `reason` ends
                 // "; moved back; lock cleared" or "; moved back; lock kept" ("locks restored" when a swap puts two
                 // pairs back with different version-1 flags); the audit entry lists `locksRestored`. Review's "swap
                 // with another student" (a hand `batch`, no `via`) follows the same rule.
                 // Version 1 is the baseline (a rebuild's v1 carries the locks it kept; a restore's v1 is the restored
                 // state), so a lock set by hand after v1 is cleared by a later detour back. Ask applies, Ask undo,
                 // lock/unlock, drop, undo and restore are unchanged.
                 changes?: VersionChange[],        // batch: one row per change (kind move | place | switch | drop |
                                                   // override | add; round 8: "add" with to null = added back, unplaced)
                 via?: "advisor" | "ask",          // round 5: an advisor's direct edit; a change applied or undone from Ask
                 roomConfirmedAt?: Record<string, string>,  // 2026-11-20: "aid|course" -> section, the locked rows saved
                                                   // with a room confirmed; a build keeps them past the room (room-keep.ts)
                 plan?: { id: string, request: string, intents: unknown[] },   // round 8: the Ask plan a batch applied
                                                   // (id 16 hex, request ≤ 300 characters, at most 50 intents)
                 revertOf?: string,                // round 5 / 8: the version this one reverted or undid
                 fromVersionId: string | null,     // restore/undo: the version copied
                 undoTargetId: string | null }     // what "Undo" restores when this version is head (§5)
type AuditEvent = { id, ts, actor, action: AuditAction, runId: string | null, versionId: string | null,
                    student: string | null, course: string | null, from: string | null, to: string | null,
                    reason: string | null, meta: { [k: string]: unknown } }
```

| Route | Role | Request | 2xx response | Errors |
|---|---|---|---|---|
| `GET /api/me` | any valid token | — | `Me` (below): `{email, role, canEdit, canDownload, realDataApproved, workspaces, currentWorkspaceId, assistantLlmEnabled, assistantAskEnabled, staff, advisor, advisorExpiredAt, advisorRemovedAt, owner, coOwner, ownerTransfer, clientIp, serverNow, accessCode, ownershipMovedTo, tourDone}` | 401, 503 |
| `POST /api/me/tour` | staff (viewers included; `requireUser`) | — (no body) | `{ok: true, tourDone: true}` (round 11: the walkthrough was finished or dismissed; one merged write to `user_prefs/{email}`) | 401, 403 |
| `GET /api/access` | superadmin | — | AccessList | 401, 403 |
| `POST /api/access` | superadmin (round 9: a co-owner row only by the owner) | AccessChange (round 9: `confirm: true` to demote or remove a super admin; round 10: and to add or promote one) | 201 (add) / 200 `AccessList & {workspaceNote}` | 400, 403 (2026-11-19: also when the caller's own access row is no longer a super admin's at the moment of the change; it is read inside the transaction, so a super admin removed or demoted elsewhere changes nothing. The App owner and the operator have no row and are not read; the App owner is told by the role on the request or by the owner record read in the same transaction, so a handover that completed on another instance is seen at once), 404 (round 10: a named workspace the caller doesn't administer), 409 (`confirm_required`; the last super admin, not counting rows a pending transfer deletes) |
| `GET /api/access/review` (security T1.2) | superadmin (stored super admins and the owner) | `?format=csv` (default) \| `json` | CSV file \| AccessReview | 400, 401, 403, 429, 503 |
| `POST /api/access/signout` (round 6, built in this round) | superadmin (the owner: anyone; a co-owner, round 9: any row; a super admin: rows below super admin) | `{email}` | `{result: "revoked" \| "no user" \| "failed"}` | 400, 403 |
| `GET /api/owner/transfer` | staff; the owner, or a pending recipient | — | `{transfer: TransferView \| null, candidates, owner, bootstrapEnvStillSet?}` | 403 |
| `POST /api/owner/transfer` | the owner (initiate: fresh sign-in) | `{action: "initiate", toEmail, toEmailConfirm, alsoRemove?}` \| `{action: "cancel", id}` | 201 / 200 `{transfer: TransferView}` | 400, 401, 403, 409 (round 9: `alsoRemove` lists every super admin besides the recipient) |
| `POST /api/owner/co-owners` (round 9) | the owner, fresh sign-in | `{email, coOwner: boolean}` | AccessList | 400, 401 `reauth_required`, 403, 409 (at most 2; a pending recipient) |
| `POST /api/owner/audit/verify` | the owner or a co-owner (round 9) | — | VerifyAnswer | 403, 429, 503 |
| `GET /api/owner/audit/alert` (security T1.9) | the owner or a co-owner | — | IntegrityAlertView | 401, 403 |
| `GET /api/owner/system` | the owner or a co-owner (round 10: or the platform operator) | — | SystemStatus | 403 |
| `GET /api/monitor/summary` (round 10, O3) | the platform operator only, signed in within the hour (`MONITOR_ALLOWED_IPS` when set) | — | MonitorSummary (cached 60 s) | 401 (`reauth_required`), 403 |
| `GET /api/monitor/events` (round 10, O3) | the platform operator only, as above | `?types=` (types or areas, comma-separated, ≤ 20), `?limit=` (1–200, default 100) | MonitorEventList | 400, 401, 403, 429, 503 (no entry, no events) |
| `GET /api/monitor/errors` (round 10, O3) | the platform operator only, as above | — | `{errors: ErrorLogEntry[], cached}` (the newest 50, kept 60 s) | 401, 403 |
| `GET /api/monitor/platform` (round 10, O3) | the platform operator only, as above | `?part=gcp \| vercel` | MonitorPlatform (cached 5 minutes; `configured: false` until its setting is set) | 400, 401, 403 |
| `GET /api/settings/secrets` (built in this round) | the owner or a co-owner | — | SecretsStatus | 403 |
| `POST /api/settings/secrets` (built in this round) | the owner or a co-owner, fresh sign-in | SecretsChange | `{status: SecretsStatus, note}` | 400, 401, 403, 503 `settings_key_missing` |
| `POST /api/terms/{t}/purge` (built in this round) | the owner or a co-owner, fresh sign-in | `{confirmName}` | `{done, deleted, remaining, total, note}` | 400, 401, 403, 404, 409 |
| `POST /api/terms/{t}/restore` (round 9) | superadmin (the owner and co-owners too) who is a member of the term's workspace | — | `{term}`: back to `previousStatus` (archived when none was kept); `term.restored`, a `term_restored` audit row, files back in their folders (a failed file move is finished by the next Files load) | 401, 403, 404 (purged; not a member of its workspace), 409 (not deleted; a live term has the name; a permanent delete has started) |
| `GET /api/terms` | editor (`?deleted=1`: superadmin) | — | `{terms: (Term & {headRun: Run \| null})[]}` | 401, 403 |
| `POST /api/terms` | admin | CreateTerm | 201 `{term}` | 400, 403, 404, 409 |
| `GET /api/terms/{t}` | editor (a deleted term: superadmin) | — | `{term, headRun: Run \| null}` | 404 |
| `PATCH /api/terms/{t}` | admin (status) · editor (the editor fields) | PatchTerm | `{term}` | 400, 404, 409 |
| `POST /api/terms/{t}/mappings` | editor | SaveMapping | `{savedMappings}` | 400, 404, 409 |
| `GET /api/terms/{t}/rooms` (round 9) | viewer | — | `{roomCaps: RoomCap[], roomSheet: RoomSheet \| null, termSheet: {rooms} \| null, sectionMax, sectionRoom, roomDecisions, decisionsKey, roomsKey}` (round 10, 11; `roomSheet` 2026-11-05; `termSheet` PR #153: the term's own seats, below; the last three PR 4b-1) | 404 |
| `GET /api/terms/{t}/room-decisions` (PR 4b-1) | viewer | — | `{roomDecisions, decisionsKey}` | 404 |
| `POST /api/terms/{t}/room-decisions` (PR 4b-1) | editor, edit rights, open term | `{action: "accept", verdict, accept: [{id, toRoom?}]}` or `{action: "revoke", revoke: [ids]}` | `{roomDecisions, decisionsKey}`, and for a revoke also `revoked` (2026-11-19: how many decisions it took out, the ones named and the ones reopened with them; 0 when none was saved) | 400, 403, 404, 409 (`stale_room_check`) |
| `PATCH /api/terms/{t}/rooms` (round 9) | admin, edit rights | `{room, seats \| null}` (round 11: "Add a room" and "Remove" use this) | `{roomCaps: RoomCap[], sectionMax, sectionRoom}` | 400, 403, 404 |
| `PATCH /api/terms/{t}/rooms` (2026-11-05) | admin, edit rights | `{room, remove: true}` (on its own: the Rooms page's Remove for a room on file) | `{roomCaps, roomSheet, sectionMax, sectionRoom}` | 400, 403, 404 |
| `PATCH /api/terms/{t}/rooms` (round 10, K4) | admin, edit rights, open term | `{section, max \| null}` | `{roomCaps: RoomCap[], sectionMax, sectionRoom}` | 400, 403, 404, 409 |
| `PATCH /api/terms/{t}/rooms` (round 11) | admin, edit rights, open term | `{section, room \| null}` | `{roomCaps: RoomCap[], sectionMax, sectionRoom}` | 400, 403, 404, 409 |
| `GET /api/terms/{t}/choices` | editor | — | `ChoiceState` | 404 |
| `POST /api/terms/{t}/choices` | editor | Choices body | `ChoiceState` | 400, 404, 409 |
| `GET /api/terms/{t}/datasets` | editor | — | `{datasets: DatasetMeta[]}` | 404 |
| `POST /api/terms/{t}/datasets` | editor | CreateDataset | 201 `{datasetId, created}` | 400, 403, 404, 409, 413 |
| `GET /api/terms/{t}/datasets/{id}` | editor | — | `DatasetMeta & {dataset}` | 404 |
| `GET /api/terms/{t}/runs` | editor | — | `{runs: Run[]}` | 404 |
| `POST /api/terms/{t}/runs` | editor | CreateRun | 201 `{run, version}` | 400, 403, 404, 409, 413 |
| `GET /api/terms/{t}/runs/{r}` | editor | — | `{run}` | 404 |
| `PATCH /api/terms/{t}/runs/{r}` | editor (`status: "draft"`: admin) | PatchRun | `{run}` | 400, 404, 409 |
| `GET /api/terms/{t}/runs/{r}/versions[?after=<number>]` | editor | — | `{versions: Version[]}` | 400, 404 |
| `POST /api/terms/{t}/runs/{r}/versions` | editor | CreateVersion | 201 `{run, version, assignments, unplaced}` | 400, 403, 404, 409, 413 |
| `GET /api/terms/{t}/runs/{r}/versions/{v}` | editor | — | `{version, assignments, unplaced}` | 404 |
| `POST /api/terms/{t}/runs/{r}/restore` | editor | RestoreRun | 201 `{run, version, assignments, unplaced}` | 400, 403, 404, 409 |
| `POST /api/terms/{t}/runs/{r}/advisor-workbooks` (round 2 audit) | editor | `{programs?: string[]}` (else every program the run covers) | 200 `{files: [{program, file?, unchanged?, error?}]}`: the server reads the run, its head version and dataset, asks the engine for each workbook (the caller's ID token passed on), and files it with server-written provenance (`archives.generated`: workspace, term, run, version, the run's status and practice flag, program, kind, generator, sha256; a status change, e.g. Mark final on the same version, files a new copy). PR 4a.1: the dataset sent is read with each room's seats as every save reads them (`withSavedSeatsLowered` with the Rooms page's now), and the seats read are part of the copy's identity (`generated.seatsKey`, set when a room is lowered), so a lowered room files a new copy; when the saved seats can't be read nothing is made (fail closed: 5xx). The browser's auto-filing of the other outputs does the same (`archiveInputKey` `seatsKey`; unreadable seats: every output reported under Files), with one rule for the identity from the run's stored dataset plus the seats saved now (`rooms.ts runSeats`, whichever dataset the caller holds: Mark final on the Export page passes the page's, already lowered; "File this run's outputs now" the stored one), so one output has one `inputHash`. The only copies advisors are served; anything posted to `POST /api/files` stays staff-only | 400 (a program the run does not cover), 403, 404, 5xx (the seats unreadable) |
| `GET /api/terms/{t}/compare?a=<runId>:<versionId>&b=<runId>:<versionId>` | editor | — | Compare | 400, 404 |
| `GET /api/terms/{t}/log[?before=<ISO instant>][&limit=<1–200>]` (round 10, V4) | viewer | — | TermLog | 400, 404 |
| `GET /api/terms/{t}/changelog` (round 10, V5) | viewer with Allow download/export | — | ChangeLogData | 403, 404, 503 |
| `GET /api/terms/{t}/audit[?since=<ISO instant>][?after=<eventId>]` | editor (a deleted term: superadmin) | — | `{events: AuditEvent[], truncated: boolean, asOf: string}` | 400, 404 |
| `GET /api/terms/{t}/audit/scoped[?runs=<id>[,<id>]][&recent=<n>][&today=1]` (PR Q) | viewer (a deleted term: superadmin) | — | `{events: AuditEvent[], truncated: boolean, asOf: string, advisorEditsToday?: number}` | 400, 404 |
| `POST /api/terms/{t}/audit/scoped` (PR Q, a read) | viewer (a deleted term: superadmin) | `{student}` | `{events: AuditEvent[], truncated: boolean, asOf: string}` | 400, 404 |
| `POST /api/terms/{t}/audit` | editor | PostAudit | 201 `{event}` | 400, 404 |
| `GET /api/terms/{t}/requests` | editor | — | ChangeRequestList | 404 |
| `POST /api/terms/{t}/requests` | editor | DecideChange | `{request, applied: VersionRef \| null}` | 400, 404, 409 |
| `GET /api/terms/{t}/live?run=&version=&since=` | viewer | — | `{newRun: true, headRunId}` \| `{newRun: false, headRunId, version: Version & {assignments, unplaced}, lastChanges}` | 400, 404 |
| `GET /api/terms/{t}/changes[?history=1]` | viewer | — | `{changes: OwnChange[]}` (the caller's own Ask changes in the head run, newest 20); with `history=1` (round 8) `{items: AskHistoryItem[], canEdit}`: the head run's Ask applies and undos, newest 50 | 404 |
| `POST /api/terms/{t}/changes` | editor | `{student, course, to, reason, baseVersionId}` | 201 `{runId, versionId, versionNumber, parentVersionId, change, seats}` | 400, 403, 404, 409, 429 |
| `POST /api/terms/{t}/changes/revert` | editor | `{versionId, confirmOverCapacity?, confirmOverRoom?, citations?}` | 201 `AskUndoResult` for an Ask plan of the head run (round 8, anyone's); 201 `{runId, versionId, versionNumber, parentVersionId, change}` for an older single-change Ask version (the caller's own, round 5) | 400, 403, 404, 409 |
| `GET /api/ask/prefs` | any role | — | `AskPrefsView {prefs, defaultTermName, chips, remembers}` | 401, 403 |
| `DELETE /api/ask/prefs` | any role | — | `{ok: true}` | 401, 403 |
| `GET /api/access/advisors` | admin | — | AdvisorList | 403 |
| `POST /api/access/advisors` | admin | AdvisorBody | 201 (add) / 200 AdvisorList | 400, 403, 404, 409 |
| `POST /api/access/advisors/check` | editor | `{emails, program, termId}` | `{checks: AdvisorCheck[]}` | 400, 404 |
| `GET /api/advisor` | advisor | — | AdvisorHome | 403 |
| `GET /api/advisor/terms/{t}` | advisor | — | AdvisorTermView (round 9: `view.programs` carry the term's `unitTargets` where set, and `view.sections` include the courses a student is exempt from, for the Units column) | 403, 404 |
| `POST /api/advisor/terms/{t}/targets` | advisor | `{student, course}` | AdvisorTargets | 400, 403, 404 |
| `POST /api/advisor/terms/{t}/requests` | advisor | ChangeRequestBody | 201 `{request}` (withdraw: 200) | 400, 403, 404, 409, 429 |
| `GET /api/advisor/terms/{t}/files/{program}` | advisor, download on | — | round 2 audit (2026-10-31): the newest `advisor_{P}.xlsx` the server generated for the advisor's run (FINAL, else head), checked against its provenance and the sha256 of its bytes on every download, always `content-type` xlsx. `?older=1`: the copy of a run numbered before the advisor's when that run has none (never a newer run, e.g. the draft started from FINAL), named `OLDER-r{run}v{version}-…` with `x-workbook-older: r{run}v{version}` | 403, 404 (not produced yet; a copy that fails its check), 429 (30 an hour), 503 (the run could not be read to check it) |
| `POST /api/advisor/terms/{t}/ask` | advisor | `{question, auto?}` | AdvisorAskResult (+ `proposals` with `auto` and Can edit, each move once: round 9, QA A7) | 400 (also an empty or under-3-character question, refused before the hourly count: round 9, QA A6), 403, 404, 429 |
| `GET /api/advisor/terms/{t}?live=1&run=&version=&since=` | advisor | — | `{term, run, view, lastChanges}` (the light refetch) | 403, 404 |
| `GET /api/advisor/terms/{t}/changes[?via=ask]` | advisor | — | `{changes: OwnChange[]}` (own changes, newest 20) | 403, 404 |
| `POST /api/advisor/terms/{t}/changes` | advisor, Can edit | `{student, course, to, reason, baseVersionId, via?: "ask"}` | 201 EditResult | 400, 403, 404, 409, 429 |
| `POST /api/advisor/terms/{t}/changes/revert` | advisor, Can edit | `{versionId}` (one of their own changes) | 201 EditResult | 400, 403, 404, 409 |

All 401/403 apply to every route; the table lists the route-specific ones. A 403 that means the account has no access
at all carries a `code` next to `error` (round 4b): `{"error": "Your advisor access ended on <date>. Ask the program office to
extend it.", "code": "access_ended"}` or `{"error": "This account doesn't have access. …", "code": "no_access"}`. A 403
that refuses one term, program or student, an advisor on a staff route, staff on an advisor route, or a role too low
has no `code`; 401s have none. The advisor view locks on any 401 or a coded 403 (`api.accessDenied`). Round 6: the
former App owner gets 403 `{"error": "You're no longer the App owner. Ownership moved to <email> on <time ET>.",
"code": "ownership_transferred"}` (only that uid); the owner's address signing in from a re-created Google account
gets 403 `"This Google account was re-created, so it no longer holds app ownership. See the recovery steps in the
handoff guide."` with `code: "no_access"`; an owner-only action without a fresh sign-in gets 401 `{"error": "Confirm
it's you: sign in again to continue.", "code": "reauth_required"}`.

### `GET /api/me`
Any account with a valid ID token. `role` is null when the email is unverified or has no role (§0 Roles); the route
then records the denied sign-in (§6; this route only, the first call of every sign-in) and still answers 200.
`realDataApproved` is always true (round 6: the env flag is gone). When `role` is set, `staff` is the staff directory
(email, name, role) used by the workspace invite picker; otherwise `staff` is `[]`. For `role: "advisor"`, `workspaces` and
`staff` are empty and `advisor` is `{programs, expiresAt, expiresInDays, note, newestTermOnly}` (the sign-in is logged
at most once an hour; 2026-11-19: the `access_log` entry's id is made from the address, the grant's `addedAt` and the
clock hour, hashed (`advisor-store.ts advisorSignInLogId`), so two server instances cannot both write it, and a grant
removed and added again in the same hour gets its own entry;
`expiresInDays` counts calendar days in New York: 0 = access ends today, 1 = tomorrow); for an
advisor whose end date passed, `role` is null and `advisorExpiredAt` is that date (and the grant's one
`advisor_expired` access-log entry is written, not on `?lite=1`). `advisorRemovedAt` (round 4b, full GET only): for a
verified .edu address with no role and no lapsed grant, the newest `advisor_remove` in `access_log` (ISO), so the
sign-in page says "Your advisor access was removed on <date>. Ask the program office if you still need it."; memoized 10 minutes
per server instance; null otherwise.

Round 6 fields (full and lite):
```ts
Me & { owner: boolean,                    // the App owner (role is then "superadmin")
       coOwner?: boolean,                 // round 9: a super admin the owner made a co-owner (full and lite)
       operator?: boolean,                // round 10: the platform operator (PLATFORM_OPERATOR_EMAIL; role "superadmin")
       ownerTransfer: { id, from, to, effectiveAt, serverNow } | null,   // ONLY to the owner and the recipient
       clientIp: string | null,           // as the server sees it: "local" under the emulators, null when unknown
       serverNow: string,                 // the server clock (ISO), for countdowns and timers
       accessCode: "ownership_transferred" | "owner_mismatch" | "operator_mismatch" | null,  // role null with a reason
       ownershipMovedTo: { email, effectiveAt } | null }                  // with "ownership_transferred"
```
The full call (not `?lite=1`) records the sign-in in the activity log (`auth.sign_in` once per session;
`auth.sign_in_denied`, capped; `owner.identity_mismatch`), reads `system/owner` once (the recipient's banner), and
answers `Set-Cookie: hz_dev=…; Path=/; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict` when the device cookie is
missing or invalid. A failed sign-in entry is a 503 for an account that would have access, except the owner's (so the
owner can reach Settings › System); a denied sign-in's entry is best effort. The lite call costs staff 1 read and the
owner 2; it reads the owner doc for a pending recipient this instance knows of. `assistantLlmEnabled` and
`assistantAskEnabled` follow the stored model key (built in this round; false on the lite call). Round 10 (F2): for the
platform operator's address while no uid is pinned (no `PLATFORM_OPERATOR_UID`, no `system/operator`), the full call
pins it (`system/operator` and the `operator.pinned` entry, one transaction) and answers `operator: true`; the lite call
and every other route answer "no access" until then. Another Google account with that address gets
`accessCode: "operator_mismatch"`. Round 10 review: the operator owns no workspace, so its `currentWorkspaceId` is null
(its tab uses the open term's), and where anyone else gets "their own workspace, else their first" it names one instead:
`POST /api/terms` and the advisor add take `workspaceId` (400 without); `POST /api/files` files into its `termId`'s
workspace (400 without a term or a `workspaceId`); `GET /api/files` without a term, `GET /api/files/zip` and `GET`/`PATCH /api/settings/program-recipients` take
`workspaceId` (in the query, or the PATCH body; the files routes are 400 without it, the recipients fall back to the
caller's own workspace); `/api/files/{id}` uses the file's own. A staff member it adds on the Access page joins no workspace,
unless the add names one (round 10, O1: `workspaceId`). Round 10 (O4) emailed the App owner about each new operator session; gone since
2026-10-29 (the `auth.sign_in` entry stays; old `operator.signin_alert` entries still read in words).

Round 11: `tourDone?: boolean` is false only on the full call for a staff member whose `user_prefs/{email}` doc has no
`tourDoneVersion` at or above the app's `TOUR_VERSION` (`src/lib/tour.ts`); the lite call and advisors always get
true, and a failed read of the flag answers true (no tour, never a blocked sign-in). The read (+1 for staff on the
full call, in parallel with the workspace and directory reads; the lite call stays 1 read) is the browser's cue to open
the seven-step walkthrough once; a missing doc means every existing staff member sees it once after this round ships.

### `POST /api/me/tour` (round 11)
Staff only, viewers included (`requireUser`, like every staff read): an advisor is told the view is for staff
(`ADVISOR_NOT_STAFF`, uncoded), anyone without a role gets the usual no-access 403 (coded `no_access` / `access_ended` /
`ownership_transferred`). No body: the version is the server's `TOUR_VERSION`
and the address comes from the token. One set-merge write of `user_prefs/{email}` `{tourDoneVersion, tourDoneAt,
updatedBy}`; idempotent, so a second close in another tab costs one more write and changes nothing. Not in the audit
chain (a UI preference, like the Help toggle). The browser sends it on EVERY close of the walkthrough (Done, Skip, Esc,
a page link), once per tab; Help › Take the tour reopens it for free. Answers `{ok: true, tourDone: true}`.

### `POST /api/errors` (round 10, F3)
Anyone signed in with a role, advisors included (403 coded otherwise). Body ≤ 4 KB (413), `ErrorReportBody`:
`{kind: "client", route, name, message, stack?}` (an uncaught error in a tab: `src/lib/client-errors.ts`, mounted by
AppProvider and AdvisorProvider, each kind once per tab, at most 10 a tab an hour, sent with keepalive) or
`{kind: "engine", route, op, status: 0 | 500 | 502 | 504, code?}` (`api.engine`'s final 500, 502, 504 or time limit;
the engine's own 500 too, which api/engine.py only prints to the platform's log); anything
else is 400. 30 an hour per person per server instance, in memory (429). Answers 204, with no chain entry and no read
beyond the sign-in check's. `route` is the page's path pattern; the server makes it its own pattern again, scrubs the
message (no quoted text, address or token with a digit; 120 characters) and keeps only the top frame of the stack.
Round 10 review: a client error's name is kept only when it is a standard one (else "Error"), and a client error is
told apart by its route pattern and that name only, never by the frames or names a tab sends.
Every route's 5xx is recorded the same way by the route wrapper (`firebaseAdmin.route`), except the daily quota's and
the busy 503s, which are counted in memory only. What is kept is written to `error_log/{fingerprint}` (§4) after the
answer (`next/server` `after()`): a fingerprint at most once per 10 minutes per instance, at most 200 writes per
instance per Pacific day (at most 60 of them for the reports a tab sends, so the rest stay for server errors), 1–3
reads and 1 write each. Round 10 review: each write has 5 seconds; one still running then (the SDK retrying its commit,
on the quota or a slow connection) pauses that instance's writes for 10 minutes, doubling up to 4 hours while writes
stay late (a write that lands clears it); one that fails on the quota stops them until the Pacific day rolls over. The
counts wait in memory meanwhile.
2026-11-09 (the owner's Logs): every report may carry `termId` (the term on screen, an id), a client error `crash:
"page" | "app"` (an error boundary caught it: `src/app/(app)/error.tsx`, `src/app/global-error.tsx`), and two more
kinds go to the failure log only, never `error_log/`: `{kind: "upload", route, code: "convert_failed" |
"workbook_unreadable", status?, count?}` and `{kind: "drive", route, code: "import_failed" | "download_failed",
status?, count?}` (count 1–50 files; never a file name or the browser's words). The Upload page sends these only for
a failure no server saw (`api.tabOwnFailure`: the tab's own code, or no answer at all; never a refusal, a route's 5xx
or 403, the engine's failures, a Stop, or the person closing or declining Google's consent window). Each accepted
report is also an entry in `failure_log/` (below) with the signed-in person.

### Records › Logs: `/api/owner/logs` (2026-11-09)
The owner's failure log (`src/lib/failure-log.ts`, the only writer of `failure_log/`): failures and system issues only,
never the activity record. Every route is `requireOwnerPowers` (the App owner, co-owners, the platform operator; 403
for a plain super admin and everyone else); the Origin check applies to the POST.
- **What becomes an entry** (`logFailure(area, {code, status?, message?, err?, user?, workspaceId?, termId?,
  recovered?, route?, ref?})`, never throws, counted in memory and written after the answer): every route's 5xx
  (`firebaseAdmin.route`: area `files` for the files routes, `engine` for the runs routes, `upload` for the datasets
  routes, `ask` for the Ask routes, else `api`; code `http_<status>`); the daily quota's and the busy 503s (area
  `database`, code `quota` | `busy`) and a transaction the contention retry saved (`contention`, recovered `retry`);
  every 403 a route answers (area `auth`, the reason code only: an HttpError's code or one read from its fixed
  sentence, `role_too_low`, `read_only`, `owner_only`, …) and a denied sign-in on the full `GET /api/me` (`no_access`,
  `access_ended`, `ownership_transferred`, `operator_mismatch`, `identity_mismatch`); each `POST /api/errors` report
  (`client`, `engine`, `upload`, `drive`); a filing gap (`files`, `filing_gap`: the gap itself stays in
  `archive_failures/`); an Ask model call that failed (`logAskFailure({reason: "no_key" | "bad_key" | "no_credit" |
  "rate_limited" | "timeout" | "api_down" | "request_too_large" | "cut_off" | "budget" | "other", status, recovered,
  user, termId, workspaceId})`, from the staff and the advisor Ask routes' catches, the advisor's Auto change, and
  `no_key` when a question needed the model and no key is set at all; a key the owner switched off is on purpose and
  is not logged). `recovered`: null, `local_backup`, `retry`, `data_answer` or `fallback_message`.
- **Who:** a staff user's address and role; an advisor's and someone without access's domain only (role `advisor` or
  `none`); the operator's role only; a database entry nobody (role `anyone`). Someone without a role never has a term or
  workspace kept (a path's id is whatever they typed).
- **Coalesced:** the same person, area, code and term (the database's: area and code only) within 10 minutes of the
  latest entry adds to its `count` and `lastAt` (one marked resolved gets a new entry). A kind is written at most once a
  minute per instance (the database's once per 10 minutes). 2026-11-19 (review of #136): what is counted between a
  kind's writes is written after the next answer of any route once the kind is due (`flushFailuresIfDue`, called by
  `firebaseAdmin.route`: in memory only, no read), not only after that kind's next failure. A repeat is added in one
  transaction (the read, the resolved check and the increment), so an entry marked resolved meanwhile keeps its mark
  and its count, and the repeat gets a new entry. At most 150 writes per instance per Pacific day (50 for a
  tab's reports, 40 for refusals), 10 per answer, 1 write each (plus 1 read when adding to an entry), 5 s each (a late
  write pauses the log 10 minutes, doubling to 4 hours; a write that lands after its 5 s deadline no longer lifts the
  pause; the quota's refusal stops it for the day), 8 s for the whole flush after one answer (what is left waits). At most 1,000 kinds wait in memory per instance; when full, a kind whose
  share is used up for the day goes first, then, for a server's failure, the oldest refusal or tab report. Settings ›
  System and the Monitor show this instance's numbers, and when the log has stopped for the day or is paused.
- **`GET /api/owner/logs`** `?area=<area>&resolved=open|resolved|all&before=<id>` (open by default): `FailureList`
  `{entries: FailureEntry[], next}`, newest first by `at`, 50 a page, the last 90 days only (the export too); `next`
  is the id to pass as `before`. Term names are read at answer time (kept 10 minutes). 400 for an unknown area, filter
  or page id; 409 when `before` is no longer on file (the 90-day prune or the cap took it: refresh). A read also runs
  the 90-day prune after the answer, at most once an hour per instance (2026-11-10: the app keeps retention itself; no
  Firestore TTL policy, which needs billing on). 2026-11-19 (review of #138): only once the page was read (a refused
  read takes no hourly slot), not while the log is paused, stopped for today or out of today's writes, and within the
  same 5 s deadline as a write. No chain entry.
- **`GET /api/owner/logs/count`**: `{unresolvedWeek}`, entries not resolved from the last 7 days (a `count()`, kept a
  minute per instance; null when it couldn't be counted). The nav's number beside Logs.
- **`POST /api/owner/logs/resolve`** `FailureResolveBody {resolved, ids?: string[] (1–200), all?: true, area?}`:
  `{changed, more}`. By ids (those on file), or with `all` every entry from the last 90 days (the ones the page
  shows) of the area (or of every area) not in that state yet, 200 at a time (`more`: send it again). Sets `resolved`, `resolvedAt` (server time) and `resolvedBy` (the
  address; "Platform operator" for the operator), or clears them. Writes `failure_log/` only, no chain entry.
- **`GET /api/owner/logs/export`** `?area=&resolved=`: the CSV (`csv.ts`, the formula guard on every text cell),
  newest first, at most 2,000 rows (a last line says so past that), file `failure_log_<ET date>.csv`; downloads must
  be on for the caller; one `data.export` entry (source `failure_log`, rows, area, resolved) before the answer.

### Ask's model call (round 10, F4)
Every model call of `POST /api/assistant/ask` and `POST /api/advisor/terms/{t}/ask` goes through
`src/lib/ask-model.ts` `callAskModel`: at most one retry, a 20-second limit on the whole call (the retry and its wait
included) and the request's own signal (a closed tab or a Stop ends the call); both routes set `maxDuration = 30`.
2026-11-09 (`src/lib/ask-health.ts`): a failure is thrown as an `AskApiError` naming its reason (`no_key`, `bad_key`
401/403, `rate_limited` 429, `timeout`, `api_down` 5xx or no connection, `other`; a used-up day stays `AskBudgetError`,
reason `budget`; 2026-11-14: `no_credit` for a 400 saying the credit balance is too low, `request_too_large` for a 413
or a request the key's provider can't take in one call, skipped before anything is reserved, and `cut_off` for an
answer that stopped at the output cap or came back empty, charged at its usage, or Groq's 400 `json_validate_failed`
whose `failed_generation` says the output cap ran out, charged as one attempt at its worst case; each `AskApiError`
carries its key's `provider`). A 429 ends the call at once (no retry inside the 20 s). A key is skipped for a while after a failure
(10 min after `bad_key` or `no_credit`, the retry-after up to 2 min after `rate_limited`, 1 min after `api_down` / `timeout`),
persisted in `system/ask_health` (read at most every 30 s per instance; written after the answer that changed a
breaker, the saved key's standing or the takeover, and otherwise, for counts alone, at most once a minute per instance).
`GET /api/assistant/ask` `enabled` is false while the call would skip every key (a saved key refused gives way to the
server's; any other open breaker holds for every key). 2026-11-14 (re-review 2): the gate the routes check before a
model call reads the question's size as the call does, so a key the question is too big for never holds the keys
after it (the advisor's question with its own size). A key passed over for size that isn't refused makes the question
usable, since the call answers it or says too broad. Re-review 3: the staff Ask and the advisor's Auto change build
their prompt later, so before the build every key is taken as one the question may be too big for (`askFitsUnbuilt`):
only keys known refused (`bad_key`) then hold the gate, and a rate limit or an outage is reported by the call's own
walk, with no call made and nothing reserved. `enabled` reads every key as fitting.
The keys are tried in order (the saved one switched on, then the server's: since 2026-11-14 `GROQ_API_KEY`, then
`ANTHROPIC_API_KEY`, each a different value): a key refused with 401/403, or since 2026-11-14 one whose account has no
credit, gives way to the next key on the same question, whatever its source, at the call and the gate alike; a rate
limit, an outage or a timeout ends the call for every key. The refused call's reservation is handed back (2026-11-14:
so is one refused for no credit, a 413 or a 429, none of which is billed).
2026-11-14: the key's shape picks the provider (`src/lib/ask-providers.ts`): an `sk-ant-…` key (saved, or the server's
`ANTHROPIC_API_KEY`) asks Anthropic's `claude-haiku-5-5`, a `gsk_…` key (saved, or `GROQ_API_KEY`) asks Groq's `openai/gpt-oss-120b`
(`POST /api/settings/secrets` takes either shape; `SecretsStatus.model.provider` says whose key is saved). A key is
skipped, named `request_too_large`, when its provider's per-request window can't hold the request: Groq's 8K tokens a
minute hold ceil((system + prompt + schema, chars/4) × 1.25) + the output cap + 300 of framing, Anthropic's the 20K
input cap. The early size check takes the loosest engine that may answer (the backup's 7,336 when it may stand in);
the staff Ask drops another term's block only when that lets the first key answer, or when the whole prompt is over
every engine, and offers the backup the prompt without it when only that fits the backup (the answer coming back is
matched against that prompt). A key skipped for size earlier in the walk is what the call throws (`request_too_large`)
even when a later key then fails (its own failure is still counted and opens its breaker); a real 413 is that skip too
(the next key is tried); a key skipped for size whose breaker is open as `bad_key` is skipped under that reason,
unless a later key that isn't refused is also skipped for size (re-review 3): then the call throws `request_too_large`,
and the gate reads the question as usable.
Without a backup offer, both Ask routes answer `request_too_large` as the question being too broad (`TOO_BROAD`), the
advisor's question and Auto change alike, never "unavailable".
The staff Ask sends the reply schema as the provider's structured output, the same schema the backup decodes against:
Anthropic's `output_config.format`, Groq's `response_format: {type: "json_schema", json_schema: {strict: false}}` with
`reasoning_effort: "low"`. With `localModel: true`, any failure but a Stop becomes the backup's offer (`localModel`) when
its prompt fits the backup's context; otherwise, and without a backup, the reply's `askDown: {why: "message" |
"too_large", hint}` marks the "model unavailable" sentence (`src/lib/ask-backup-text.ts`), which the chat words for the
person's computer. `localFailed: {promptHash, why: "error" | "too_large" | "stopped"}` reports that the backup didn't
answer a pending offer (it failed, didn't fit, or the person pressed Stop while it worked): the Logs entry is written
(`fallback_message`) and nothing else is answered; one with no pending offer behind it counts against the hourly Ask
quota. A `localAnswer` is logged `local_backup` only once the route takes it; one refused (an answer for another
prompt) is logged `fallback_message`. 2026-11-19 (review of #137): a person's `ask_rate` row keeps up to 3 pending
offers (`localOffers`, one a prompt hash, each for 60 minutes, the quota's own hour: `LOCAL_OFFER_MS`; it was 5
minutes, and a second tab's late answer was charged again), so a question asked in a second tab keeps the first
tab's offer. An answer to an offer older than 60 minutes counts against the hourly Ask quota like a new question. A Stop of the API model's own call is not logged on either route. `GET /api/owner/system` carries `askHealth`
(owner powers): the engine answering, since when and why, today's counts by engine and reason, the key source, and
each server key by its shape (never a character): since 2026-11-14 `serverKeys: ({envKey: "GROQ_API_KEY" |
"ANTHROPIC_API_KEY", provider} & ({state: "ok", fp} | {state: "not_set"} | {state: "malformed", length, problem}))[]`,
one per variable in the order Ask tries them, where `serverKey` (`ANTHROPIC_API_KEY`'s shape alone) was (no longer
sent since 2026-11-19; a reader treats a missing `serverKeys` or `serverKeyRefused`, an older server's answer, as
empty);
`serverKeyRefused: {envKey, fp, at, status}[]`, a server key the provider refused, while that is still the variable's
value; and each `skipping` entry's `envKey` (null for the saved key or a key no longer in use). 2026-11-14: `model`
and `provider` are the first key's, and each
`skipping` entry names its key's `provider` (for a key no longer in use, the one its breaker recorded); `last`,
`takeover` and `lastApiProvider` (beside `lastAnthropicAt`) name the provider they came from, since the walk can
cross providers; `today.providers` (re-review 2) names the one provider whose
keys today's answers (`engines`) and failures (`reasons`) came from, as recorded with them, null when two did or it
wasn't recorded. A provider not recorded is null throughout and reads as "the model service", never the keys in use
now; `usable`: a key can be asked now. Each
workspace has a daily budget on the Pacific day: `ASK_DAILY_BUDGET_USD` (env, default 0.25) and 400 calls. One
transaction (1 read + 1 write) on `ask_budget/{workspace}_{day}` (§4) reserves the call and its largest possible cost
(the whole prompt and the output cap at the API model's price, `ASK_PRICE_USD_PER_MTOK`: since 2026-11-14 one price
for both providers, $0.15 in and $0.60 out per million tokens, at least each one's list price, with an output cap of
1,000 tokens) before the
model is asked, so questions racing on one workspace cannot pass the budget; at most 5 calls in flight per workspace
(`inFlight`). When the day is used up, no model is asked, nothing is written (a refusal is 1 read) and the answer is
`"Ask's daily budget for this workspace is used up; typed commands still work. It resets at midnight Pacific."`
(staff: `source: "rules"`; advisor: `source: "data"`); a sixth question in flight gets `"Ask is already answering
several questions for this workspace; try again in a moment. Typed commands still work."` One transaction after the
call (1 read + 1 write) settles the reservation to the answer's usage. Round 2 H (2026-10-31; a hard cap, the default
chosen, office to confirm): a call is admitted only when spent + reserved + its own reservation fit in the budget; the
reservation is the whole prompt with 25% tokenizer slack plus the output cap, once for each of its two attempts; the
settle is keyed by the reservation's id (`reservations.{id}`), so a retried settle charges nothing twice, and it never
charges more than the reservation (a call that used more is logged). A call that did not answer (the time limit, a
Stop, an API error) keeps its whole reservation, and so does a failed settle (default; office to confirm). The reservation transaction is given `maxAttempts: 2`, so the SDK's
backoff cannot eat the route's 30 s before the model call starts: at the database's daily write limit, or when it is
unavailable or the transaction is lost to contention, no model is asked and the routes answer that the model couldn't
be reached (typed commands still work); such a loss counts in `AskStats.failures`. `AskBudgetStatus.inFlight` is the
doc's `inFlight` as stored (the Monitor's In flight column); each reservation also writes `inFlightAt` (server ISO
time), and the next reservation reads a count whose `inFlightAt` is older than 3 minutes as 0 and starts it again at 1,
so instances killed between reserve and settle cannot keep a workspace at "try again in a moment" until midnight (a
doc without `inFlightAt` keeps its count). A typed
change whose student the run doesn't have still answers that, as it does when the model can't be reached.

### Access (superadmin)
Who may sign in, managed on `/access`. Emails travel only in JSON bodies, never in a path or query string.
```ts
AccessPerson = { email, name: string | null, role: Role, addedBy, addedAt, updatedBy, updatedAt,  // email = doc id
                 download: boolean } // round 5: "Allow download/export" (a row without the field: true)
AccessLogEntry = { id, ts, actor, action: "add" | "update" | "remove" | AdvisorLogAction | "sessions_revoked"
                     | "permissions_changed" | "ask_prefs_cleared"             // round 5: + access, previousAccess,
                     | "ownership_transfer_started" | "ownership_transfer_cancelled"  //   download, previousDownload
                     | "ownership_transfer_completed", email,                  // round 6.1: the hand-over (below)
                   role: Role | null, previousRole: Role | null,
                   name?: string | null, previousName?: string | null,
                   reason?: "removed" | "advisor_removed" | "downgraded"    // sessions_revoked only
                          | "signed_out" | "ownership_transferred",           // round 6 (built in this round)
                   result?: "revoked" | "no user" | "failed",
                   transfer?: { from, to, effectiveAt: ISO, cancelledBy?: string, transferId?: string } }
                   // round 6.1, ownership_transfer_* only: actor = the owner's address | "system", email = the
                   // recipient, role/previousRole null, cancelledBy = the owner | "system:recipient_ineligible" |
                   // "system:owner_changed"; written in the transfer's own transaction; never a uid or a token
AccessList = { owner: { email, since, pendingTo: string | null } | null,   // round 6: the App owner line (not a row)
               people: AccessPerson[],     // staff rows, sorted by email
               log: AccessLogEntry[],      // access_log, ts desc, the newest 200, merged with the newest 200
                                           // advisor activity rows (round 9 review: workspaces/{ws}/advisor_activity)
               operatorConfigured?: boolean } // round 10 (O2): a platform operator is configured (never its address)
AccessChange = { action: "add", email, role: StaffRole, name?: string, download?: boolean,
                 confirm?: boolean,        // round 10 (O1): required to add a super admin (else 409 confirm_required)
                 workspaceId?: string }    // round 10 (O1): a workspace the caller administers (the operator: any)
             | { action: "update", email, role: Role, name?: string, download?: boolean }
             | { action: "update", email, download: boolean, name?: string }   // round 5: keeps the stored role
             | { action: "remove", email }
```
`email` is trimmed and lower-cased, then must be one exact address: ≤ 254 characters, exactly one `@`, not leading,
a dotted domain, no `/` (else 400). Staff `add` requires a `.edu` address (else 400). Round 6: any super admin row
can be demoted or removed (the owner is not a row); while a transfer is pending, `update` or `remove` of the
recipient's row is 409 `"<email> is receiving app ownership. Cancel the transfer first."` for every caller, the owner
included (round 6.1: the check reads `system/owner` inside the change's own transaction, so a transfer started at the
same moment makes the change's commit retry and answer 409; the two can never both land). An `add` joins the person to
the adder's workspace in the same transaction (admin for admin and super
admin, editor otherwise) and answers `workspaceNote` (one sentence for the page; the access-note email and its `inviteEmail` are gone,
2026-10-29). Round 10 (O1): `add` takes any staff role; adding a super admin, or an `update` that makes a row one,
answers 409 `confirm_required` ("<email> would become a super admin, who manages this staff list (other super admins
included). Confirm to give them super admin.") until it is sent again with `confirm: true`, and nothing is written
before that; the chain entry and the `access_log` row then carry `confirmed: true`. No cap and no fresh sign-in. Every
`add` and `update` needs a `.edu` address, a super admin's too. An `add` may name `workspaceId`: the person joins that
workspace instead of the adder's, when the caller owns or administers it (the platform operator administers every
one), else 404; the platform operator owns none, so with no `workspaceId` its add joins no workspace and the note
says to add them from a workspace's Members list. `workspaceId` on anything but an `add` is 400.
`add` on an existing person → 409; `update`/`remove` on a missing one → 404. Each change and its `access_log` entry
(who, when, before, after) are written in one transaction; the response is the refreshed AccessList. Removing someone
rejects their next request and deletes their workspace memberships; removing someone or lowering their role also
revokes their Firebase sessions after the change commits (`sessions_revoked` entry; never fails the change), so an ID
token they hold gets 401. Adding someone takes effect within 3 s (at once
on the Next instance that handled the add). Workspace invite of an address that is not on this list is 400:
`"Ask a super admin to add this person first."`

**`GET /api/access/review`** (security T1.2, `src/lib/access-review.ts`): the access review for a periodic check of
who can sign in. Super admins and the App owner only (everyone else 403 "Only a super admin can download the access
review." (round 9, QA S4), signed out 401). One row per person: the App
owner line, every staff row and every advisor row (odd hand-written rows too, marked `"not counted"`), owner first,
then staff, then advisors, each by address. `"active"` means a sign-in of that address gets the row today: sign-in
reads `access/{the address in lower case}` only, so a row under any other id (capital letters, spaces) is `"not
counted"`, and an end date no date can hold (a hand-written `1e17`) is no end date. A row the code can't read at all
is left out, counted in `counts.notRead`, and `note` says so in plain words ("Rows not read: 1. …", also the CSV's
last line, in its first column); nothing of that row is shown. One odd row never fails the whole review. `access` and
`download` (round 9, QA S2) are what the person can really do today: the role a verified sign-in of the address gets
(the rule every request applies) with the row's own settings, so a row that isn't honoured (`"ended"`, `"not
counted"`) is `"none"` with downloads off. The CSV's Access cell says it per role, always starting with "Can edit",
"Read only" or "No access" (an admin: "Can edit · creates and deletes terms · manages advisors"; a co-owner's Role
reads "Super admin · co-owner").
```ts
AccessReviewRow = { kind: "owner" | "staff" | "advisor", email, name: string | null,
                    role: string,                    // "App owner" | "Super admin" | … | "Advisor" | "Unknown role (…)"
                    access: "edit" | "read" | "none", download: boolean,   // round 9 (QA S2): what sign-in grants today
                    programs: string[], terms: string[],   // advisors only (terms by name; "Newest term only")
                    addedBy, addedAt: ISO | null, changedBy, changedAt: ISO | null,
                    endsAt: ISO | null,              // advisors only: staff rows and the owner have no end date
                    status: "active" | "ended" | "not counted",
                    lastSignInAt: ISO | null,        // Firebase Auth's record, or the advisor row's stamp when later
                    lastSignIn: "recorded" | "never" | "unknown" }   // "unknown": the Auth lookup failed
AccessReview = { generatedAt: ISO, generatedBy, counts: AccessReviewCounts, rows: AccessReviewRow[],
                 note: string | null }    // "Rows not read: N. …" when counts.notRead > 0
```
The default answer is a CSV file (`access_review_<Eastern date>.csv`, the columns Kind, Email, Name, Role, Access,
Download/export, Programs, Terms, Added by, Added at, Last changed by, Last changed at, End date, Status, Last
sign-in) written through `src/lib/csv.ts`, the formula guard the browser's CSVs use; `?format=json` answers
`AccessReview`; any other format is 400. Rows are copied field by field: no uid, Google id, token, key or
fingerprint. Each export first appends one `data.export` chain entry (`target.file`, `details: {source:
"access_review", format, …counts}`, never an address); when it can't be written the answer is 429 / 503 in the
chain's words and nothing is sent. `no-store`. Cost: one read per access row, the owner record, one per advisor-picked
term, one Firebase Auth lookup per person (not a Firestore read), and the entry's transaction.

### App owner (round 6)
The one server-only owner record and its routes (`src/lib/owner.ts`, `src/app/api/owner/**`). The owner is a super
admin for every check (`role: "superadmin"`, `owner: true`) with these extra powers; a super admin who isn't the owner
gets 403 `"Only the App owner can do this."`, an advisor the advisor sentence.
```ts
TransferView = { id, status: "pending" | "completed" | "cancelled", from, to,   // addresses
                 initiatedAt, effectiveAt,          // effectiveAt = initiatedAt + 48 h exactly (server time)
                 completedAt: string | null, cancelledAt: string | null,
                 cancelledBy: string | null,        // the owner's address, or "system:owner_changed" |
                                                    // "system:recipient_ineligible" | "system:break_glass"
                 alsoRemove: string[] }
VerifyAnswer = { ok, chainOk, verifiedThrough, from, walked, more, headSeq, checkedAt,
                 checkpoint: CheckpointState, full, fullDone, lastFullAt,        // round 6.1 fix 2
                 problems: { seq, kind: "gap" | "link" | "hash" | "head" | "key" | "checkpoint", text }[] }   // never entry contents
CheckpointState = "valid" | "none" | "unsigned" | "bad" | "unknown_key"   // the stored checkpoint's signature
SystemStatus = { serverNow, env: { [NAME]: "set" | "missing" | "ignored" }, retiredStillSet: string[],
                 bootstrapEnvStillSet: boolean,
                 chain: { seq, day /* Eastern, YYYY-MM-DD */, dayCount, deniedToday, actorsAtCap, globalCapReached,
                          estimatedBytes, sizeWarning, keyConfigured, signingKeyId,
                          checkpoint: CheckpointState, lastVerifiedSeq, lastVerifiedAt,   // 0 / null unless "valid"
                          lastFullAt, fullWalkSeq },                                      // round 6.1 fix 2
                 lastQuotaOutageAt: string | null,  // the last daily-quota 503 this server instance answered
                 contentionRetries?: { retries, rescued, exhausted: number },   // round 8: busy-database retries this
                                                    // instance served since it started (counts only)
                 secrets: SecretsStatus }
```
- **`GET /api/owner/transfer`** (staff): the owner gets `{transfer, candidates, owner: true, bootstrapEnvStillSet}`,
  where `transfer` is the latest transfer in any status and `candidates` the eligible recipients for the dialog's select
  (`{email, name, role}`: `.edu` admin or super admin rows whose Google account has signed in; one Auth lookup per
  row); the recipient of a PENDING transfer gets `{transfer, candidates: [], owner: false}`; anyone else 403 `"Only the
  App owner can see this."`.
- **`POST /api/owner/transfer {action: "initiate", toEmail, toEmailConfirm, alsoRemove?}`** (the owner): 401
  `reauth_required` unless the token's `auth_time` is at most 5 minutes old by server time (30 s of skew either way; a
  future one is refused too). `toEmail` must equal `toEmailConfirm` after trimming and lower-casing (400 "The two
  addresses don't match…"). The recipient is checked on the server (400 with the reason): last domain label exactly
  `edu` (`^[a-z0-9._-]+@([a-z0-9-]+\.)*[a-z0-9-]+\.edu$`), no `+` part ("Use the plain address (no + part)."), not
  the owner ("You already own the app."), a Firebase Auth user that is verified, signs in with Google and has signed in
  before, whose address is exactly this one, and a current `admin` or `superadmin` row. `alsoRemove` (at most 20) must
  be existing rows and not the recipient. 409 `"A transfer is already pending. Cancel it first."`; 409 "Ownership
  changed under you. Reload and try again." when the owner record's `gen` moved. One transaction writes the pending
  transfer, the owner record's `pendingEffectiveAt` / `pendingTo` (gen + 1) and `owner.transfer_initiated`. 201
  `{transfer}`; the app sends no email about it (2026-10-29).
- **`POST /api/owner/transfer {action: "cancel", id}`** (the initiating owner only; no fresh sign-in): 409 "No transfer
  is pending."; 403 for anyone but the owner who started it (the recipient and super admins included); 409 for another
  `id`; at or after `effectiveAt`, 409 `"Too late: ownership moved at <time ET>."` and the transfer completes instead
  (also when the request that asks is the former owner's, whose `verifyUser` already ran the completion). Before it:
  `cancelled`, `owner.transfer_cancelled`, 200 `{transfer}`. Any other `action` is 400.
- **During the 48 hours** the owner keeps every power except a second initiate (409) and changing the recipient's row:
  `POST /api/access` `update` / `remove` of `pendingTo` is 409 for every caller (Sign out everywhere still works).
  Eligibility is checked again at completion.
- **Completion** (`completeTransferIfDue`, lazy, idempotent, no cron) runs at the start of the next authenticated
  request at or after `effectiveAt`, by anyone, on a server instance that knows of the pending transfer (every read
  of `system/owner` tells it: the owner's own requests, every full `/api/me`, an outsider's sign-in, the initiate).
  One transaction: re-read the transfer and the
  owner record (another owner or `gen` → cancelled `system:owner_changed`), re-check the recipient (else cancelled
  `system:recipient_ineligible`), write the new owner record with `since = effectiveAt` and `previous = from`, mark the
  transfer `completed`, delete `access/{to}`, `access/{from}` and every `alsoRemove` row (with their `ask_prefs`), move
  the old owner's workspaces (memberships of `from` deleted; where `from` owned a workspace, `to` owns it; elsewhere
  `to` joins as admin), and append `owner.transfer_completed {effectiveAt, completedAt, lagMs, trigger}` plus one
  `access.removed` per row. After the commit: `revokeSessions` for `from` and each `alsoRemove` address (logged; a
  failure doesn't undo anything) and the notices. Authority is decided from `effectiveAt`: the old owner is not the
  owner at or after it even if the completion runs later.
- **`POST /api/owner/audit/verify`** (the owner, no fresh sign-in, only when pressed): walks at most 2,000 entries
  (at most 2,000 entry reads + 3, plus the owner's alert record: 1, at most 2 on a press that can change it; the app
  sends no email about it), recomputes every HMAC, checks the sequence, the links and the head; writes
  `audit.verified` (its details record `checkpoint`, `full`, `fullDone`, `from`, `verifiedThrough`, `walked`,
  `problems`) and, over a clean walk, the new **signed** checkpoint (round 6.1 fix 2: `{seq, hash, at, by, lastFullAt,
  full, keyId, sig}`, `sig` = HMAC-SHA256 under `keyId` over the canonical JSON of the other six). Where it starts:
  after the stored checkpoint when its signature checks and a walk from the first entry reached the head clean less
  than 7 days ago; otherwise from the first entry, continuing across presses where the signed progress marker says
  (`full`). An unsigned, tampered or unknown-key checkpoint adds one `kind: "checkpoint"` problem (`ok: false`,
  `chainOk: true` when the entries were fine) and is replaced by a signed one over a clean walk, so it is reported
  once. `checkpoint` is the stored doc's state when the press started, `full` whether this press walked from the
  first entry, `fullDone` whether that walk reached the head clean in this press, `lastFullAt` when one last did.
  `more: true` when entries remain (press again). A problem in the entries stores nothing. Problem sentences name an
  entry number only. 429 / 503 as for any logged action. Security T1.9 (`src/lib/integrity-alert.ts`; the route only
  checks the owner): any problem opens the owner's integrity alert (`system/audit_alert`) in the same transaction, and
  the answer carries `alert: IntegrityAlertView`; the entry's details add `alert: "none" | "opened" | "still_open" |
  "cleared"`. While the alert is open, the press after one that found a problem in the entries resuming from the
  checkpoint resumes there again and starts no walk from the first entry, the 7-day one included (`verifyChain` option
  `pinned`), so it reports the same entry and never answers "verified" over it; once a press passes there, presses
  walk from the first entry when the last whole walk began before the latest failure (`fullWalkAfter`), and a press
  that passes with a whole walk begun at or after it clears the alert. The app sends no email about the alert (2026-10-29): the banner and
  Settings › System show it.
- **`GET /api/owner/audit/alert`** (security T1.9, the owner; anyone else the usual refusal, whether or not an alert is
  open): 1 read. `IntegrityAlertView = { open, failedAt: ISO | null, lastFailedAt: ISO | null, clearedAt: ISO | null,
  problems: number, severity: "chain" | "checkpoint" | null, email: { state: "claimed" | "sent" | "failed" | "off",
  at: ISO, attempts, error: string | null } | null }`: times, counts and the email's state only. The app shell asks it
  once per mount for the owner's banner; Settings › System hands the banner each Check now answer.
- **`GET /api/owner/system`** (the owner; round 9 co-owners; round 10 the platform operator; built by
  `src/lib/system-status.ts`, which the Monitor shares): each one-time env item by name as set / missing / ignored (never a value;
  `BOOTSTRAP_OWNER_EMAIL` is "ignored" while still set), the gone variables still set, the chain's status (today's
  count on the Eastern day, the caps, the estimated size at 1.2 KB per entry, a warning at 600 MB, whether a signing
  key is set and its id), the last checkpoint (`lastVerifiedSeq` / `lastVerifiedAt` only from a checkpoint whose
  signature checks: an unsigned one reads as 0 / null with `checkpoint: "unsigned"`; `lastFullAt` and the re-check in
  progress `fullWalkSeq`), the last quota 503 this instance saw, round 8 `contentionRetries` (`contentionRetryStats()`:
  retry rounds run, transactions that then went through, transactions still refused as busy; per server instance, like
  `lastQuotaOutageAt`; Settings › System shows them as one line), and the secrets' status. Exact Firestore usage is
  console-only (or the Monitor's GCP panel). Round 10 (O2): `optional: Record<name, "set" | "off" | "ignored">` (the
  operator's, the Monitor's, `ASK_DAILY_BUDGET_USD`, `NEXT_PUBLIC_WEB_ANALYTICS`; off is never a setup problem),
  `operator?: OperatorStatusView` (only while one is configured: `uid: "env" | "captured" | "none"`, `capturedUid`,
  `capturedAt`, `googleSub`; 1 read of `system/operator`; never the address),
  `ask: AskTodayView | null` (today's `ask_budget/` docs summed: spent, calls, workspaces, used up; this instance's
  `askStats()`), `errorLog: {stats, docs}` (this instance's `errorLogStats()` and a count of `error_log/`, 1 read per
  1,000 docs). About 9 reads.

### The platform operator's Monitor (round 10, O3)
`src/lib/monitor.ts` (with `monitor-chain.ts`, `monitor-gcp.ts`, `monitor-vercel.ts`, `gcp-token.ts`). Every route is
`requireOperator`: the platform operator only (403 for everyone else, the App owner included), a sign-in at most an
hour old (401 `reauth_required`: the page asks for a Google confirm), and an allowed address when `MONITOR_ALLOWED_IPS`
is set (403). Read only; refreshed by hand.
- **`GET /api/monitor/summary`**: `MonitorSummary` = `{generatedAt, health: {chain, integrity, lastQuotaOutageAt,
  contentionRetries}, ask: {budgets: AskBudgetStatus[], stats}, askToday, rateLimits: {key, used, limit, resetsAt}[]
  (at 80% or more of the hour), people: {byRole (+ owner, operator), advisorsEndingSoon (14 days), authWithoutAccess
  (Firebase Auth accounts of the last 30 days with no access row)}, runs (the last 5 of the newest 10 live terms, with
  timingMs and stoppedEarly), engineTimeouts (the 504s' count in the error log), topErrors (10), activityToday
  ({email, exports} per person: exports among the newest 80 entries; no email counts since 2026-10-29), errorLog,
  cached, notes}`. Cached 60 s per instance; each part capped, at most 300 reads (a test pins
  `SUMMARY_READS_MAX`); a part that fails is empty and named in `notes`. A best-effort `monitor.viewed` entry.
- **`GET /api/monitor/events?types=&limit=`**: writes `monitor.viewed` FIRST (fail closed: a refused entry answers
  its error and no events), then reads the newest 200 entries (round 11: kept 60 s per instance unfiltered, so a
  type-filter change within the minute reads nothing; a kept slice is up to a minute old and lacks the view's own
  entry; `cached` in the answer and in the entry says so), keeps those of the types asked (an exact type, an
  area like `access`, or a prefix ending in `.`), at most `limit`. `MonitorEvent = {seq, at, type, actor: {email,
  role, kind, operator?}, ip, route (its pattern: no query, every id or program segment `[id]`), method, target:
  {termId?, runId?, versionId?, workspaceId?, email?}, details}`: `details` keeps only whitelisted keys (`role`, `previousRole`, `via`, `domain`, `confirmed`,
  `coOwner`, `download`, `wasAdvisor`, `source`, `format`, `rows`, `count`, `status`, `kind`, `view`, `operator`,
  `timingMs`, `stoppedEarly`, `number`, `runNumber`, `versionNumber`, `provider`, `cached`, and a denied sign-in's
  `reason` code) whose values are flags, numbers or codes without spaces. Never `target.student`, `target.program` or
  any other detail, nor `target.file` (an export's file name carries the program). `truncated`: more matched than
  answered, or the scan reached 200. A Monitor page load calls all five routes: at most 550 reads
  (`MONITOR_PAGE_READS_MAX`: the summary's 300, the events' 200, the errors' 50) on a cold instance, about none within
  the minute, and five `monitor.viewed` entries.
- **`GET /api/monitor/errors`**: the newest 50 `error_log/` docs by `lastAt` as `ErrorLogEntry`, kept 60 s per instance
  (`cached` in the answer and in the entry); best-effort entry.
- **`GET /api/monitor/platform?part=gcp|vercel`**: `MonitorPlatform = {part, configured, fetchedAt, note, metrics:
  {key, label, value, limit?}[], lists?}`; `configured: false` with a note naming the setting until it is set (no
  call). GCP (`MONITOR_GCP_SERVICE_ACCOUNT`): a JWT bearer grant signed with `node:crypto` to Google's fixed token
  endpoint; Cloud Monitoring v3 `timeSeries.list` for today since midnight Pacific (`firestore.googleapis.com/document/
  read_ops_count`, `write_ops_count`, `delete_ops_count` against 50,000 / 20,000 / 20,000; `rules/evaluation_count`
  by `metric.label.result`; `serviceruntime.googleapis.com/api/request_count` for `identitytoolkit.googleapis.com` by
  response class) and Cloud Logging v2 `entries:list` (the newest 20 Admin Activity entries of 7 days). Vercel
  (`MONITOR_VERCEL_TOKEN`, `MONITOR_VERCEL_PROJECT_ID`, optional `MONITOR_VERCEL_TEAM_ID`): `GET /v7/deployments`,
  the newest READY production deployment's `runtime-logs` stream (3 seconds, 200 lines; errors and 5xx counted, rows
  with level, status, source and the route pattern, never a message), `GET /v1/security/firewall/attack-status`,
  `GET /v1/query/web-analytics/visits/count` (24 hours). 8 seconds a call; a refusal is a plain note and the other
  figures still answer. A fetched part is cached 5 minutes per instance; `maxDuration = 30`. A best-effort entry.
- **The break-glass** (`scripts/owner-reset.mjs`, no route; DEPLOYMENT.md, HANDOFF.md) is the only other writer of
  `system/owner` (and the emulator seed).

### Settings secrets, permanent delete, Sign out everywhere (round 6, built in this round)
Built by parallel work in this round; described here from their contracts (the integrator reconciles the details).
```ts
SecretsStatus = { keyConfigured: boolean,      // SETTINGS_KEY set on the server
                  modelSource: "stored" | "server" | "off" | "none",
                  server: { provider: "anthropic" | "groq", fp } | null,   // 2026-11-14: the server's first usable key (GROQ_API_KEY, then ANTHROPIC_API_KEY)
                  model: { fp, enabled, updatedAt, updatedBy, readable, provider: "anthropic" | "groq" | null } | null }   // fp: "…a1b2", never the value; kind "smtp" is gone (2026-10-29); provider by the key's shape, null when it doesn't open (2026-11-14)
SecretsChange = { kind: "model", key, enabled } | { kind: "model", enabled } | { kind: "model", action: "remove" }
// { kind: "model", enabled } with no key saved (2026-11-14): the switch alone, for the server's keys. Off is kept as
// model {enabled: false, updatedAt, updatedBy} with nothing sealed (chain entry settings.model_toggled, fp null); On
// clears it (model null), a 200 even with none on the server (the note says Ask answers typed commands only). On
// with nothing stored at all (no key, no Off switch) and none on the server is a 400 "No model key is stored."
// remove: a key removed while switched off leaves that Off switch behind it; one removed while on leaves model null
// key: sk-ant-… (Anthropic) or, since 2026-11-14, gsk_… (Groq), 20 to 200 characters; anything else is a 400
```
- **`GET /api/settings/secrets`** (the owner): `SecretsStatus`. **`POST /api/settings/secrets`** (the owner, fresh
  sign-in → 401 `reauth_required`): one save, switch or remove per call, in one transaction with its `settings.*`
  chain entry (fingerprint and on/off only); 503 `{code: "settings_key_missing"}` without `SETTINGS_KEY` (removing
  still works, and since 2026-11-14 so do the switch alone with no key saved and switching a saved key Off, which open
  and seal nothing; switching a saved key On still needs it); answers `{status, note}`. AES-256-GCM with `SETTINGS_KEY` in `app_settings/secrets`; write-only. The model field is written whole
  (`update` when the doc exists), so nothing of a removed key stays behind an Off switch.
- **`POST /api/terms/{t}/purge {confirmName}`** (the owner, fresh sign-in): the term must exist with status
  `deleted` (409 otherwise) and `confirmName` must equal its name (400). Each call deletes at most 400 records in one
  transaction with one chain entry (`term.purge_progress`) and answers `{done, deleted, remaining, total, note}`; the
  browser calls again until `done`. The final call deletes the term doc and writes `purges/{t}` and `term.purged`.
  At most 4,000 deletes per term per Pacific day. Filed workbooks, the email log and the chain stay.
- **`POST /api/access/signout {email}`** (super admin route): the owner may sign anyone out (a row or not, the owner
  and the pending recipient included); a super admin only rows below super admin (else 403 in plain words). Revokes the
  person's refresh tokens without changing their access, then writes `auth.sessions_revoked` and an `access_log` row
  (`sessions_revoked`, reason `signed_out`), both best effort. Answers `{result}`.

### `GET /api/terms`
All terms except deleted, sorted by `year` desc then `createdAt` desc, each with its head run (one extra read per term).
`?deleted=1` (superadmin only): the soft-deleted terms instead (History → Deleted terms: `deletedBy`, `deletedAt`;
`GET /api/terms/{t}` and `GET …/audit` still answer for them to a super admin; every other route stays 404).

### `POST /api/terms` (admin)
```ts
CreateTerm = { season: "Fall" | "Spring" | "Summer", year: number,      // 2000–2100
               name?: string,                  // 1–40 chars; default "<season> <year>"
               dataMode: DataMode,
               past?: boolean,                 // a past year stored from its files (History › Add a past year); default false; stored on the term
               programsInScope?: string[],     // default: copied, else []
               copyFromTermId?: string,        // copies programs, settingsDefaults (without placeTba), savedMappings, programsInScope,
                                               // advisorEmails, the choices; round 10 (K3): unitTargets and programRecipients
               copySectionMax?: boolean }      // round 10 (K3): also the source's sectionMax (default false)
```
New term: `status "open"`, `runCounter 0`, `headRunId`/`latestDatasetId` null (round 6: `dataMode "real"` is no
longer gated by an env flag). `dataMode "test"` is a rehearsal with copies of school files: any ID shape, every page
and file marked TEST DATA, downloads prefixed `TEST_`, finalizable. The form offers real, test and synthetic;
anonymized stays accepted for existing terms. 404 unknown `copyFromTermId`. 409 when a non-deleted term has the same name
(case-insensitive). Audit `term_created`. Round 10 (K3): a copy records `copiedFrom: {termId, name, fields}`, `fields`
the copied settings that held anything (`"unitTargets" | "programRecipients" | "sectionMax"`; also
`term_created.meta.copiedFields` and the chain's `copiedFields`); a source with none of them set copies no empty maps
and records no `copiedFrom`. Build shows "Copied from <name>" under the unit targets while `fields` has `unitTargets`,
and Export's Program files to send says the To/CC were copied while it has `programRecipients`. A non-boolean
`copySectionMax` is 400. Personal exemption answers stay in the term where the account saved them.

### `PATCH /api/terms/{t}` (admin)
`PatchTerm = {status: "archived"} | {status: "deleted", confirmName: string}`. Archive from `open` or `final` (else 409).
Delete (soft) needs `confirmName === term.name` (else 400); sets `deletedBy/At`. Exempt from the final/archived 409.
Audit `term_archived` / `term_deleted`. Permanent delete: `POST /api/terms/{t}/purge` (round 6, the App owner, below).

Editor patches (no `status`; editors and up): `{advisorEmails}`, `{secretVerifier}` and, round 9 (autosave),
`{settingsDefaults: Partial<Settings>}` (known keys, the engine's types and bounds; the next build starts from them;
2026-11-20: `placeTba` is the term's TBA answer, missing until it answers, saved on its own by the Build page and the
build's question, never by the settings autosave, and not copied to a new term),
`{unitTargets: {[program]: 1–400 | null}}` and `{programRecipients: {[program]: {to, cc} | null}}` (every address
checked). Unit targets and To/CC merge by program (null clears one; ≤ 100 programs). 2026-11-20 (the owner, either-or
exemptions): `{exemptRules: {["<program>|<c1>;<c2>..."]: "whole" | "first_only" | null}}`, the saved answer per
program and multi-course either-or cell, keyed by the program and the cell's exact course list in cell order (2–12
courses; `parseExemptRuleKey`, the same as Python's `parse_exempt_rule_key`). A save or null clear supersedes older
orders of that program's same course set. A build writes the consistent answer under the current cell order and asks
the editor to settle conflicting answers that affect an exempt student. There may be ≤ 100
keys in one patch and ≤ 500 stored per account and term (`EXEMPT_RULES_MAX`), an open term only (409). An audit entry
records the number of changed answers. The detailed term read returns the caller's own answers and approved personal
defaults for that workspace. A key whose cell the Curriculum map has since changed stays stored and applies only to
that original cell. Settings, unit targets, advisor
emails and the secret need an open term (409); a term's own To/CC can also change on a final term, never on an archived
one. Each save that changes something is one `term.updated` chain entry with the changed fields (before/after, the
changed programs only); a save that changes nothing writes and records nothing. No live bump. Round 10 (K3): a save
that changes the unit targets or the To/CC takes that field out of `copiedFrom.fields`. Round 10 (K5): each such save
also writes a `term_settings_changed` audit row in the same transaction, `meta` the chain entry's details (`fields`,
the changed programs' before/after, `advisorEmailPrograms`, `secretVerifier: "set"`, never the verifier itself), except
that a To/CC change is `programRecipients: {programs}` there, never the addresses (the chain keeps the before/after).

### `POST /api/terms/{t}/mappings` (editor, forWrite)
`SaveMapping = {name: string (1–60), kind: FileKind, mapping: {[field]: column}}` (≤ 40 entries, strings ≤ 80).
Replaces the saved mapping with the same `name` and `kind`, else appends (max 20 per term → 400). Audit
`mapping_saved`; re-saving an identical mapping changes and records nothing.

### Room capacities (round 9)
`GET /api/terms/{t}/rooms` → `{roomCaps: RoomCap[]}` (`RoomCap = {key, room, seats, updatedBy, updatedAt}`, by room),
the term's workspace's edited room capacities. `PATCH /api/terms/{t}/rooms` `{room: string (1–80, a letter or digit),
seats: integer 1–2000 | null}` (admin and above, edit rights): saves or clears one room, one transaction with its
`settings.room_capacity` chain entry `{room, before, after}` (target workspaceId, termId); the same number again
writes nothing. At most 1,000 edited rooms per workspace (400 for a new one past that). Used at Upload's convert and
at every build (rooms.ts). Round 10 (K5): a change also writes a `room_capacity_changed` audit row on the term it was
made from, `meta {room, before, after, scope: "workspace", workspaceId}` (the capacity is the whole workspace's).

Round 10 (K4): a section's Max Enrollment set in the app is the term's own: `Term.sectionMax: {[section key]: {max,
updatedBy, updatedAt}}`, kept across re-uploads (an upload never touches it) and copied to a new term only with
`copySectionMax`. Both answers above carry it as `sectionMax`. `PATCH /api/terms/{t}/rooms` `{section: "90-801 A1"
(the files' "<course> <section>", 3–60 characters), max: integer 1–2000 | null}` (admin and above, edit rights, an
open term: 409 once final or archived, read again in the transaction): saves or clears one section, one transaction
with its `settings.section_max` chain entry `{section, before, after}` (target workspaceId, termId) and a
`section_max_changed` audit row (`course` the key's course, `meta {section, before, after}`); the same max again (or
clearing one not set) writes nothing; at most 1,000 per term. Every build applies them first (rooms.ts
`withSectionMax`, then `withRoomCaps`; a section's key is its course and section trimmed, as the saved key is): a dataset that records the typed max takes the max set here as its
`maxEnrollment`, an older one as its `capacity` (with the files' room seats), so the limit is the smaller of the max
set here and the room's seats. A max set here also takes `sectionMax` out of `copiedFrom.fields`.

PR 4b-1 (rooms): Erin's room decisions are the term's too: `Term.roomDecisions: {[id]: {id, section, days, start, end,
mini, fromRoom, toRoom, unit?: string[], dependsOn?: string[], acceptedBy, acceptedAt}}` (the id as the engine's `decision_id`; at most 1,000; kept across re-uploads, never copied to a new term).
`GET …/rooms` also answers `roomDecisions`, `decisionsKey` (32 hex: the decisions' ids, rooms, units and dependencies)
and `roomsKey` (32 hex: the workspace's saved capacities and rooms on file, the term's section rooms and maxes), the
keys a room check's verdict is stamped with. `GET /api/terms/{t}/room-decisions` (staff) answers `{roomDecisions,
decisionsKey}`. `POST /api/terms/{t}/room-decisions` (editor and above, edit rights, an open term: 409 once final or
archived): `{action: "accept", verdict, accept: [{id, toRoom?}]}` (1–200 recommendations holding at most 200 decisions,
`ACCEPT_DECISIONS_MAX`: each is a chain entry and an audit row in one transaction; more is 400 "One accept saves at
most 200 room decisions …"; the Build page accepts more in batches with a fresh room check between, and stops when
anything but its own batch changed meanwhile or the next batch holds a recommendation, or a room, Erin was not shown)
saves the decisions of the named
recommendations from the room check's verdict as it came back: 400 unless its signature verifies under the room-check
key derived from one of `AUDIT_HMAC_KEYS` (unsigned, another key, or anything changed after signing), an id is one of
its recommendations and `toRoom` (default the pick) one of its `rooms`; then INSIDE the transaction the stamp must
equal the term now (the term, latest dataset, head run's head version, `decisionsKey`, `roomsKey`) else 409
`stale_room_check` ("The rooms changed since this check …"), and the verdict's `input_digest` must equal the digest the
server works out from Firestore with the page's own pure functions (`datasetForBuild` on the latest dataset with the
term's section rooms and maxes, the workspace's capacities and rooms on file, the unit targets and the picks read in the
transaction, and, 2026-11-19, the term's seats: `termSeatsSheet` of the latest dataset and the rooms on file, what
`GET …/rooms` answers as `termSheet`; `lockedStart` with the verdict's `locks` and `programs`, the Master seed stored with the dataset on a first
build with the locks kept, else the head version; `decisionList`) else 409 `stale_room_check` ("This room check was
not run on the term's own data … If this keeps happening, reload the page.": the signature alone proves only that the engine ran on what the browser sent); the
cap is a 400. `{action: "revoke", revoke: [ids]}` (1–200) removes those, their unit members and,
transitively, every decision whose `dependsOn` names one of them (at most 200 at once). Each decision written or
removed is one `settings.room_decision` chain entry `{decision, section, meeting, from, to, action: "accepted" |
"revoked" | "reopened"}` (target workspaceId, termId) and one `room_decision_accepted` / `room_decision_revoked` audit
row (`course`, the same `meta`), and the term's `term_live` doc gains `decisions: increment(1)` in the same commit (the
Build page checks its rooms again). Both answer `{roomDecisions, decisionsKey}` as they now are. 2026-11-19 (review
of #144): a revoke's answer also carries `revoked: number`, how many decisions it took out, counted inside the
transaction (0 when none of the ids was saved). The Build page's toast reads it instead of a `GET` before the revoke.

Round 11 (rooms): a section moved to another room in the app is the term's own too: `Term.sectionRoom: {[section
key]: {room, updatedBy, updatedAt}}`, kept across re-uploads and never copied to a new term (not a `CopiedTermField`).
All answers above carry it as `sectionRoom`. `PATCH /api/terms/{t}/rooms` `{section: "90-801 A1" (as for a max),
room: string (1–80, a letter or digit; sent as the files spell it, since the engine's same-room count matches the
string, not the normalized name) | null}` (admin and above, edit rights, an open term: 409 once final or archived, read
again in the transaction): saves or clears one section, one transaction with its `settings.section_room` chain entry
`{section, before, after}` (room strings; null = the uploaded room) and a `section_room_changed` audit row (`course`
the key's course, `meta {section, before, after}`); the same room again (or clearing one not set) writes nothing; at
most 1,000 per term. A body with `section` and `room` is a move; with `section` and `max` a max. Every build applies
the moves FIRST (rooms.ts `withSectionRoom`, then `withSectionMax`, then `withRoomCaps`): the section's `room` becomes
the saved one and its `roomCapacity` the files' seats for that room (the dataset's room sheet rows, else a section
uploaded in it; the key is deleted, never 0, when the files don't know the room, so the limit is the max alone); the
limit is then worked out again from the new seats. A saved room equal to the uploaded one changes nothing, so the
dataset keeps its id. The build runs in the browser: a tab loaded before this deploy builds without moves, as a tab
from before round 10 built without section maxes.

`Dataset.exemptRules?: {[key]: "whole" | "first_only"}` (either-or exemptions: the build initiator's effective answers,
written by the browser on the dataset a run is built from; the key as in `PATCH /api/terms/{t}`; a value that is
neither word is dropped, a malformed key or a value that is not text is 400; missing or empty = no field; the engine's
`exempt_rules`, read by `models.Dataset.exempt_rule_for`). `POST …/runs` with `kind: "engine"` is a 409 when the run's
dataset carries other answers than the initiator has at the commit (`"The answers about students exempt in an
either-or requirement changed while this was building. Build again."`). `Dataset.preferences?: {[andrewId]: string[]}` (2026-11-20, the build plan 4: at most 12 values per student, each a course `90-707` or a section `90-707 A`, at most 40 characters; missing or empty = no field, so every other dataset keeps its id; the engine's `preferences`, read by `preferences.py`, and a malformed one is "not a valid dataset (v1)"). `Dataset.rooms?: {room: string (1–80), seats: integer 1–100,000}[]` (at most 2,000 rows; missing or empty = no field,
so an upload without a room sheet keeps its id): the Room capacity sheet as parsed at the convert. The `school_bundle`
op answers it as `rooms: [{room, seats}]` next to `rooms_csv` (the `room` and `capacity` columns by name; rows the
check above would refuse are left out) and Upload puts it on the dataset it saves, so the Rooms page lists sheet rooms
no section uses and the list follows every re-upload (a changed sheet is a new dataset id). Since 2026-11-09 the
engine's `dataset_from_json` reads it (`Dataset.rooms`, the same bounds; a malformed list is a 400 "'dataset.rooms': …")
so a room recommendation may offer a room no section uses, and `dataset_to_json` writes it back only when there are rows. The Rooms page's room list is the sheet's rooms + rooms
sections name + saved capacities; "Add a room" saves a capacity for a room the files lack (`Added here`), "Remove"
clears it, and only for a room the files don't name that no section is in (the files are the source of truth).

2026-11-05 (the owner's upload lifecycle rule): the workbook is uploaded once. `RoomSheet = {rooms: {room, seats}[],
filename, termId, termName, datasetId, uploadedBy, uploadedAt}` at `workspaces/{w}.roomSheet` is the Room capacity
workbook as last uploaded in any term of the workspace, written by `POST …/datasets` when the body carries
`roomSheet: {filename}` next to a non-derived dataset with `rooms` (the dataset's rooms become the whole list; the
`data.import` entry and the `dataset_uploaded` row carry `roomsOnFile` and `roomSheetFile`). `GET …/rooms` answers
it as `roomSheet` (null before the first such upload; the term read is unchanged, the workspace read already made).
Upload's convert sends `roomSheet.rooms` as `school_bundle.room_sheet` when the Room capacity slot is empty, so a
returning term's dataset carries the same `rooms` without the file; the browser then posts the dataset WITHOUT
`roomSheet`, so a reuse never rewrites the store (and never undoes a removal). The Rooms page lists the rooms on file
for a term with no files yet (its first convert will use them) and, for a room on file that no section of this term
uses, offers "Remove": `PATCH …/rooms {room, remove: true}` (admin, edit rights; any other key beside `room` is 400)
takes it off `roomSheet.rooms` (the record goes to null with the last room) and clears its saved capacity, one
transaction with a `settings.room_removed` chain entry `{room, onFile: seats on file | null, saved: saved capacity |
null}` (target workspaceId, termId) and a `room_removed` audit row on the term it was done from (`meta {room, onFile,
saved, scope: "workspace", workspaceId}`); a room neither on file nor saved writes and records nothing (200). The
term's own datasets are never rewritten: a term whose files list the room keeps it until its next upload. Cost: GET
unchanged (3 reads); a removal 4 reads (term, member, workspace, chain head) and 4 writes (workspace, chain entry and
head, audit row); an upload that fills the store adds one workspace read and one write to `POST …/datasets`.

PR #153: `GET …/rooms` also answers `termSheet: {rooms: {room, seats}[]} | null`, the term's own seats (`rooms.ts
termSeatsSheet`): the seats its latest upload gives a room (the smaller number when it is typed twice), then the
workbook on file when this term uploaded it, then the workspace's workbook only for rooms this term has no number for.
Null when none of those names a real room. A run's seats are read with it (`runSeats`). 2026-11-19 (review of #153):
the build reads it too (`datasetForBuild`: a row in a real room with no seats takes its number, `withSheetSeats`), and
so do the Rooms page's seats and limits for such a section. The Rooms page's Room sheet cell and Ask's room answers
show that number for a room the files give none, marked "rooms on file" (`RoomRow.termSeats`). On a dataset from
before round 9, which records no typed max, `withSheetSeats` also sets a no-max section's limit to the seats it
filled in, as the engine's twin does; a room with a saved capacity is left to `withRoomCaps`.

2026-11-05 (room edits through Ask, see the dated entry at the top): the same route is the Apply of a room edit typed in
Ask ("set HBH 1002 to 40 seats", "add room HBH 2008 with 35 seats", "remove room HBH 2008", "clear HBH 1002's
capacity"), sent as the batch form `{rooms: [{room, seats, expect}], via: "ask"}` the Room capacity workbook uses, so
the gate, the validation, the chain entry and the audit row (both with `via: "ask"`) are this route's; "remove room
HBH 1004" for a room on file that nothing uses is the Rooms page's own `{room, remove: true}` (PR #131 review, Codex;
logged as that Remove is, no `via`). Ask answers
"what rooms do we have" and "how many seats does HBH 1002 have" from the same stored data the Rooms page shows: the
term's own files when it has them, else the workspace's rooms on file (`roomSheet`), so a term before its first upload
lists the rooms its first convert will use instead of "I don't see a room".

Read/write cost (Spark): `GET /rooms` unchanged (term + member + workspace = 3 reads; `sectionRoom` rides on the
term read). A move, `PATCH {section, room}`: `requireTermAccess` reads the term and the member doc, the transaction
reads the term again and the chain head, then writes the term, the chain entry and the audit row, and the answer
carries the workspace doc's capacities (`getRoomCaps`): **5 reads, 3 writes** per change (4 reads when nothing
changes, nothing written), the same as a section max (K4); the fifth read is the workspace doc the answer carries.
Add / Remove a room reuse `setRoomCap`: 4 reads, 3 writes. A build adds **0** operations (the moves arrive in the `getRoomCaps` answer it
already makes). The Rooms page loads with 1 GET rooms + 1 GET dataset = 4 reads, as before; the dataset blob grows
about 30 bytes per room sheet row. No Firestore rules change: every write is server-side.

### Choices (editor; POST is forWrite)
"Course A or course B" decisions. Convert (`school_bundle`) returns `choice_items`; the browser posts them with `sync`.
2026-11-20 (the owner): an item with no decision never blocks a build. A cell of the program's curriculum takes its
FIRST course by default; an item found on the Conflict Sheets only takes one only when the program's curriculum lists
two or more of its courses (else the one listed course stays as it is, or no course is added: `choices.ts
choiceDefault`, which words every line Upload shows about an item with no pick; review 2026-11-21, round 4). A decision
is an optional override that Erin makes and can undo.
2026-11-21 (the owner, "Stop applying them"): every decision saved under the retired blocking "which default" question
stops applying. The mark decides, never a date: `set` writes `override: true` on each decision it saves (the server
sets it; a request's own `override`, `decidedBy` or `decidedAt` is never read, only `itemId` and `pick`), and a stored
decision without it is a retired one. `GET` answers the overrides in `decisions`, the only list any page applies
(`applyChoices`, which also skips a decision without the mark), and the retired ones in `retired`, which Upload shows
on their choice as no longer applied; the choice is built as if nothing was picked (its first course for a cell the
program's curriculum lists two or more courses of; Upload words the others, `choices.ts choiceDefault`) until Erin
picks again, and that pick is an override. A page loaded before this change reads the same `decisions`, so it never
builds on a retired one either.
Firestore rules are unchanged: browsers can neither read nor write `choice_decisions` (`tests/firestore-rules.test.mjs`),
so the mark can only come from `set`, which checks the editor role and writes the chain entry. A forged mark would
gain nothing an editor's new pick does not, but no path lets a retired decision apply without a new, recorded pick.
```ts
ChoiceItem  = { id: "PROGRAM|90-819+95-888",            // program + sorted courses: stable across converts
                program: string, courses: string[],      // 2–6 course numbers
                options: { course: string, title: string }[],
                sources: { file: "Curriculum map" | "Curriculum map on file" | "Conflict Sheets",  // "on file" (2026-11-05): carried by a convert with no map in the slot (school_bundle.choices_on_file)
                           sheet: string, rows: number[], label: string }[] }
ChoiceDecision = { itemId, program, courses, pick, decidedBy, decidedAt, scope: "item" | "same",
                   override?: true }                     // 2026-11-21: set by `set` only; missing = saved under the retired question, never applied
ChoiceState = { items: ChoiceItem[], decisions: ChoiceDecision[],   // decisions: the overrides only
                retired?: ChoiceDecision[],              // 2026-11-21: the retired ones (no mark), shown on Upload; missing from an older server
                lastSync?: { kept, dropped, reopened, retired?, at } | null }   // retired: kept, never applied (missing from a sync before 2026-11-21, which counted them as kept)
POST { action: "sync", items: ChoiceItem[] }             // replace the list with what the latest Convert found (≤ 200); [] clears it
POST { action: "set", picks: { itemId, pick }[], scope }  // pick ∈ item.courses; scope "same" = one pick applied to every listed item; writes override: true
POST { action: "undo", itemIds: string[],               // the override goes: the item is built as if nothing was picked (a cell's first course); on a retired one, clears it (it never applied)
       retiredOnly?: boolean }                           // 2026-11-21: true = clear the retired ones only, an override stays (Upload's "Clear the old picks"); not a boolean = 400
// 2026-11-20: the questions about the exemptions sheet, next to the choices (sheet-questions.ts)
SheetState  = { questions: SheetQuestion[], answers: SheetAnswer[], lastSync: { kept, reopened, dropped, at } | null }
SheetAnswer = { questionId, kind, fingerprint, answer, decidedBy, decidedAt, scope }
GET  → ChoiceState & { sheet: SheetState }
POST { action: "sync_sheet", questions, kinds?: ("unreadable" | "disagree" | "map")[] }  // replace the questions of these kinds (all when absent); the others stay
POST { action: "set_sheet", answers: { questionId, answer }[], scope: "item" | "same" }  // answer ∈ the question's options
POST { action: "undo_sheet", questionIds: string[] }      // the question needs an answer again
```
A Convert's cell questions (`sheet_questions`, without `text`) are synced with kinds unreadable and disagree; the save
of the checked data syncs the map questions (kind `map`: `{ id: "map|<program>|<placed>|<listed>", program, courses,
label, placed, column, listed, students: string[] (≤ 500), options: sheet | map, fingerprint }`); Upload also syncs
the map questions as soon as a check finds new ones, and says a refusal of that sync where it says its other sync
problems (review of PR 170: it was said only on Build), and its time limit the same way (no answer in 90 seconds is
the client's `ApiError` status 0, code `timeout`: "The server didn't answer in time; it may still have saved. Refresh
to check."); only a request that failed with no answer before then (offline, a dropped connection) stays quiet, and
the save on Build syncs again. The server checks the list (`cleanSheetQuestions`; any cell
`text` is refused, 400 `"exemption sheet questions are not valid."`; more than 1,000 is 400 `"More than 1,000 cells
need an answer. Fix the Master sheet first, then convert again."`). A short text (a label, a tab name, a section) is
cut to its most before a character, never inside one (2026-11-22, review of PR 170: a cut inside an emoji made the
sync a raw 500). A lone half of a surrogate pair (half an emoji, which Firestore refuses in a short text) anywhere in
the request is the same 400 before anything is read or written (round 7; round 6 dropped one from a text). Every
action of the route does the same: `set_sheet` and `undo_sheet` with that 400 (round 6: an answer's document is
named by the sha256 of the id's UTF-8, where the half reads as U+FFFD, so `undo_sheet` found the answer of a stored
id with U+FFFD in that place and its log write failed, a raw 500), and `sync`, `set` and `undo` with 400 `"choice
items are not valid."` (round 7: a program with one, or an undo of an id with one, was a raw 500). A choice's
title, file, sheet and label are cut before an emoji too, never inside it. The
list a sync would store (the kept questions of the other kinds, then the ones sent) is one document, so it must fit
in 1 MiB less 1 KiB by Firestore's size rules (`MAX_SHEET_BYTES`, `firestore-size.ts`; the 1 KiB holds the
document's other fields, also in a copied term). Two requests under the 1 MB cap can add up to more (review of PR
170): such a sync is 400 before any write, the stored list, its answers and the chain as they were, nothing dropped:
`"The 380 Curriculum map questions and the 520 questions about exemptions sheet cells already saved are too large to
save together. The questions saved before stay as they are. Fix the Master sheet or the Curriculum map so fewer
questions come up, then convert again."` (the sent kinds first; with nothing kept, `"The … are too large to
save."`). An answer is kept while the question's fingerprint is the same and the answer is one of its options; a
changed one is asked again, a gone one is deleted. `set_sheet` refuses an unknown question (`"That question is not in the latest
Convert. Convert the files again."`) or answer (`"That answer is not one of the choices for this question."`). Stored
at `terms/{t}/choices/sheet` and `terms/{t}/sheet_answers/{sha256(questionId)[:32]}`; copied with a term
(`term_created.meta.copiedSheetAnswers`) and purged with it. Chain entries: `data.import` (`sheet_questions_synced`),
`schedule.sheet_answers_set`, `schedule.sheet_answers_undone`. `POST …/runs` with `kind: "engine"` is a 409 while one
waits (`"{n} questions about the exemptions sheet need you before building. Answer them on the Upload page first."`),
and so is Mark final (`"{n} questions about the exemptions sheet still need an answer on the Upload page; mark final
after a build with every question answered."`). Both read the questions and answers once before the work and again
inside the write's transaction, before any write, so a question another tab saves in between, or while the
transaction is retried, refuses the build or Mark final in the same words and nothing is written (2026-11-22, review
of PR 170). The browser writes each answer into the dataset the run is built from
as a Master mark, before the picks (`applySheetAnswers`): exempt marks the course EXEMPT, `takes:C` writes
`course_C = C`, `instead:A:B` writes `course_A = B`, `not_listed` nothing; a map answer `sheet` writes
`course_<listed> = placed` per student, `map` writes `course_<placed> = listed`. Nothing is ever answered automatically.
Decisions live at `terms/{t}/choice_decisions/{sha256(itemId)[:32]}`; the list at `terms/{t}/choices/items`. Every change is
audited (`choices_synced`, `choice_set`, `choice_undone`). An item with no pick no longer makes `POST …/runs` a 409
(2026-11-20: a cell's first course is the default). The browser writes the overrides into the dataset the run is built from
(`applyChoices`): for every student of that program with no exam placement and no exemption for the choice, the
placement is the pick, written on the program's own group with those courses. A program whose curriculum lists none
of the choice's courses (a choice found on the Conflict Sheets only) gets every course of it added, for any pick (review,
2026-11-21), so the group applies and the pick never reaches an exempt or placed student. A retired decision is never
written (2026-11-21). `POST …/runs` and Mark final read no decision, and the room-decision write's own work-out of the build's
dataset (`getChoicesIn`) reads the overrides only, as the page does. A `sync` keeps a retired decision while its choice
is listed (counted `retired` in `lastSync` and in the `choices_synced` chain entry and row, never `kept`) and deletes
it with its choice; it never adds the mark. `set` over a retired decision names it in the record (`previousRetired:
true` next to `previous`, in the `schedule.choices_set` chain entry's `picks[]` and the `choice_set` row; the entry
carries `override: true`), and `undo` of one says so (`retired: true` in the `schedule.choices_undone` entry's
`items[]` and the `choice_undone` row; Upload's **Clear the old picks** sends the undo with `retiredOnly: true`, so an
override saved meanwhile on one of those choices stays). `POST /api/terms` with
`copyFromTermId` copies the overrides only, still marked; the retired ones stay behind, counted in
`term_created.meta.retiredChoicesNotCopied` and the `term.created` entry (absent when none). History and the
dashboard read a `choice_set` row without `override: true` as one saved under the old question, no longer applied.

### Datasets (editor; POST is forWrite)
```ts
DatasetMeta   = { id, importReport: { errors: Issue[], warnings: Issue[] },
                  inputs: { [kind in FileKind]?: InputMeta }, uploadedBy, uploadedAt,
                  derived?: boolean, baseDatasetId?: string }   // a dataset built for a run from the latest plus the
                                                                 // course picks, and (round 8) which dataset it came from
InputMeta     = { filename: string, sha256: string,          // sha256 hex of the uploaded file bytes (WebCrypto)
                  rows: number, columns: string[], mapping: { [field]: column },
                  mappingName: string | null, droppedColumns: string[],   // PII dropped in the browser + by the engine
                  fileId?: string, sourceFileId?: string,                 // the filed copy under Files, and the filed original workbook it was converted from
                  programMap?: { [rawCode: string]: string } }            // round 8, students only: the program-code picks confirmed on Upload
CreateDataset = { dataset: Dataset, importReport, inputs, derived?: boolean, baseDatasetId?: string,
                  roomSheet?: { filename: string },   // 2026-11-05: present when dataset.rooms came from a Room capacity workbook in this convert: they become the workspace's rooms on file (RoomSheet); absent when reused or none
                  masterSeed?: ScheduleRow[] }        // 2026-11-06: the Students tab's section cells the convert read ([andrewId, course, sectionKey] each), stored with the checked dataset
DatasetFull   = DatasetMeta & { dataset: Dataset, masterSeed?: ScheduleRow[] }   // GET …/datasets/{id}: masterSeed absent when the upload stored none
```
`masterSeed` (2026-11-06, the Builder's live QA on Set B): Upload posts every section cell its convert read from the
Master sheet's Students tab (the Upload page's switch "Keep the section letters…" is a build-time choice, not a
save-time one), at most 20,000 rows, each three texts (andrewId and course 1–40 characters, sectionKey 1–60); a longer
list, a row that is not a three-item list or a bad text is 400 (`"masterSeed must be a list of at most 20000 items."`,
`"masterSeed[3] must be [andrewId, course, sectionKey]."`, `"masterSeed[3] course must be text of 1–40 characters."`),
and nothing is saved. The rows are stored gzipped on the dataset document (field `seed`, as `blob` holds the tables),
read back by `GET …/datasets/{id}` as `masterSeed` (absent when none; `GET …/datasets` never lists them), and counted in
the `dataset_uploaded` audit row (`masterSeedRows`). A **derived** dataset posted without `masterSeed` copies its base
dataset's seed (the browser's derived body carries none), so the build that follows it still seeds. Before this the rows
lived only in the Upload page's memory and a first build from the Build page or the Dashboard skipped the letters.
`importReport` lines may carry `about` (2026-11-20, `Issue.about`). It is display only: the server keeps a known kind
with its strings bounded (a section key up to 60 characters, a room up to 80, at most 50 section keys) and drops an
`about` it cannot read, never the line and never the upload. A room named by more than 50 sections keeps its kind and
room without keys, so it never folds. The stored counts (`dataset_uploaded`'s `errors` and `warnings`) are the number
of lines, as before, and no download writes an `about` column.
`POST`: checks the dataset shape (`v === 1`; students have `andrewId` and `program`), rejects
unexpected student keys (400), applies the data-mode gate to every `students[].andrewId` and `exemptions` key,
computes the id, then in one transaction re-reads the term (404 deleted, 409 final/archived: the term may have changed
while the body was arriving), creates the doc if absent (never overwrites; `created: false` otherwise), sets
`term.latestDatasetId = id` and `term.programs = dataset.programs`, and audits `dataset_uploaded`. Posting the
dataset that is already the latest changes and records nothing. A **derived** dataset (`derived: true`: the checked
dataset plus the course picks, built by the browser just before a run) is stored for the run and never becomes
`latestDatasetId`; round 8: it carries `baseDatasetId`, the checked dataset it was built from, which must be a dataset
of this term (else 400 `"Unknown baseDatasetId."`), so a build on it counts as a build on that dataset (Runs, below).
A derived dataset without `baseDatasetId` (a page from before round 8) is refused with 400 `"This page is older than the
server. Reload it, then build again."`, and a derived dataset's id hashes its base with its tables, so the same tables
derived from another upload are another dataset that names its own base.
`inputs.students.programMap` (round 8) holds the program-code picks confirmed on Upload (raw code → program; codes and
program names only), kept per term and read back from the latest dataset. `importReport.warnings` may also hold the
browser's own notes with `file` set to the slot kind (the tab a workbook was read from, a CSV read as Windows-1252) and
the Convert's placeholder-ID, unknown-section and TBA lines with `file: null`; round 8.1 adds the Convert's "row left
out" lines (`"master sheet row 7: test0004 has no program / track; row left out"`), which name the Andrew ID. A
derived dataset carries an empty `importReport` and empty `inputs`.
`GET …/datasets`: newest first, without blobs. Input "versions" (e.g. "sections v3") are derived in the browser:
the version of kind K in dataset D = number of distinct `inputs[K].sha256` among datasets uploaded up to D.

### Runs
```ts
CreateRun = { kind: "engine" | "reimport" | "baseline", status?: "draft" | "test",   // default draft; Build sends "engine", Upload › Store this year's
                                                                                      // schedule sends "baseline"; "reimport" stays accepted for the seed and the CLI
              datasetId: string, settings: Settings, programs: string[], label?: string,   // ≤ 80
              baseRunId: string | null,                  // term.headRunId the client rendered from
              source?: { runId, versionId } | null,      // version the assignments were computed from / compared to
              assignments: Assignment[], unplaced: Unplaced[], summary: Summary,
              timingMs?: number, warnings?: string[],    // ≤ 100 items, each ≤ 4,000 chars (was 300: it cut the engine's lines)
              acknowledgedWarnings?: string[],           // ≤ 100; audit meta only
              reimport?: { filename: string, applied: number, rejected: number },  // required for reimport/baseline
              seededFromMaster?: { kept: number, unknown: number, notInDataset: number },   // round 8: a first build that
                                                         // kept the Master sheet's letters as locked placements
              roomFlags?: RoomFlag[],                    // 2026-11-09: rooms left past their seats (the op's room_flags),
                                                         // ≤ 2,000, stored on the run as data
              roomDecisions?: string[],                  // PR 4b-1: the ids of the term's decisions the engine applied,
                                                         // ≤ 1,000
              fireLimit?: FireOut[] }                    // EGM review: the op's fire_limit, camelCase, one per student
                                                         // and course, at most the run's rows (an engine since 2026-11-20
                                                         // sends none; still read for an older one); all three refused on a
                                                         // reimport or baseline. A `roomMoves` (an engine from before
                                                         // PR 4b-1) is never read: a run's legacy allowance is never what
                                                         // a browser sent
PatchRun  = { label?: string } & ({} | { status: "final", baseVersionId: string, confirmOverRoom?: string[], confirmSecondAlternative?: string[] } | { status: "draft" })   // "draft" = undo Mark final, admin or super admin (round 10 review: an admin only in a workspace they own or are an admin of, as Mark final)
```
- PR 4b-1: `roomDecisions` names saved decisions only (409 "A room decision this build used was revoked or changed
  while it ran. Build again." otherwise, and again when any differs from the term's copy inside the transaction); the
  run stores the term's own copies as `Run.roomDecisions`, its record. The room gate on a derived dataset
  (`run-rooms.ts`) accepts a meeting in another room than the files' only as the Rooms page's section room or a
  decision in that record (no longer "any room with known seats"). `POST …/runs/{r}/restore` reads the restored run's
  own record and, for a run saved between 2026-11-09 and PR 4b-1, the moves its engine recorded (`Run.roomMoves`, by
  meeting index: the legacy allowance, a restore only), and copies both onto the new run.
- EGM review (2026-11-11): `fireLimit` is checked against the run's own rows (a student with `to` must be locked in that
  section of the course, one without in its `unplaced`; sections of the dataset; else 400 "fireLimit[i] doesn't match
  this run's rows: …"; one record per student and course, so the run's own rows bound the list, Codex review #144) and
  stored whole as `Run.fireLimit`, gzipped on the run document (`fireLimitGz`; a page reads the list) so thousands of
  records stay inside Firestore's document limit (Results, the Dashboard and Needs attention list every one; a restore
  copies it; the run listing, `GET …/runs`, leaves it out). `POST …/runs` takes up to 4 MB, so the records fit beside
  the rows. A transferred row's lock origin is `"fire"` (`Version.lockOrigins`). An `acknowledge` audit
  item `fire:<from>|<to>` (the "Moved by the fire limit" group of the students transferred from one section to
  another) must name a transfer of the run's `fireLimit`. Changed 2026-11-20 (the owner): the room gate's baseline for
  an engine run is prior enrollment plus the protected rows (above: the locked rows of the students it covers at the
  section the stored Master seed or the source's, else the head's, `roomConfirmedAt` names; `room-keep.ts
  protectedRowIds`) and the rows of students outside its programs. So a build that keeps the Master sheet's own four
  rows in a 3-seat room is saved (201, `overRoomKept: ["HBH 1002 · 95-703 A 4/3"]`), and one more row there is refused
  400 `over_room` ("… 5 / 3 seats (4 before). The build never adds a student to a room that is at or past its seats.
  Build again.", no `pushed`). The same four as hand locks with no room confirm are refused ("… 4 / 3 seats (0 before)
  …"): the engine moves one out and the run is saved with that row's lock origin `"fire"`. The first version's
  `roomConfirmedAt` carries the source's (else the head's) entries of rows still locked where it had them.
- `POST …/runs` (forWrite) runs in one transaction: `term.headRunId === baseRunId` else 409; when
  `source.runId === baseRunId`, that run's `headVersionId === source.versionId` else 409 (an edit made since would be
  lost); `number =
  ++term.runCounter`; `practice` is computed by Next (dataset has no exemptions; any body value is ignored; always false for a baseline run); creates
  the run and its v1 (`kind "engine"` for engine runs, `"reimport"` for reimport and baseline); v1 `diffCounts` against
  `source` when given, else `{changed: 0, added: n, removed: 0}`; sets `term.headRunId`. Validates assignments (§6; a
  baseline run may carry time conflicts, recorded as they were and counted in the server's summary).
  400 unknown `datasetId`/`source`. Audit `run_created`.
- 2026-11-05 (the Builder's decision 1): an `engine` or `reimport` run with a Monday-to-Thursday time conflict is
  refused with 400 whatever the body says: `"The schedule has 1 time conflict: x00000001: 95-703 C and 95-891 A meet at
  the same time Monday to Thursday. A Monday-to-Thursday overlap is never saved; a Friday overlap is allowed and needs
  nothing. Sections of 95-703 that fit this student's week: A → B (same days, different time)."` (the count, the first
  pair, the rule and the real alternates for the side that is easier to move: `store.runConflictMessage`). The old
  `allowConflicts: true` (the Build dialog's "Save anyway, I accept these") is no longer read and is not recorded in
  the audit entry. Only a `baseline` run keeps its clashes: a stored past year's schedule is shown as it was, never
  created. The Build pages never reach this 400: before the engine runs they unlock one side of every clashing locked
  pair (the Master sheet's letters on a first build, the head's locks on a rebuild; the side that is easier to move,
  `sideToMove`, unless only the other side has a section that fits the student's week), ask once ("Section letters
  that clash": Build / Back) and refuse a result that still clashes.
- 2026-11-20 (the TBA question and Z sections): with `kind: "engine"`, a row in a section the build may not fill that
  is not one of the rows the build kept (the room gate's own baseline: a kept locked row, a Master row, a row of a
  student outside the build's programs) is 400 "This build placed a student in a class it does not use: 95-796 Z1 (a
  Z section). The scheduler never does that, so the page sent something the build did not make. Build again." For a
  Z section this holds whatever `settings.placeTba` says. For a section with no set time it holds only when
  `settings.placeTba` is false, and the words are "(no set time, and this build does not place students in classes
  with no time)" (`section-kind.ts rowsBuildMayNotAdd`; no read). Reimport and baseline runs are not checked. The
  Build pages refuse the same result before they send it.
- Round 8 (G01): with `kind: "engine"`, `datasetId` must be the term's `latestDatasetId` or a derived dataset whose
  `baseDatasetId` is it (a derived dataset from before round 8, with no base, passes), checked before and again inside
  the transaction against the live term; otherwise 409 `"A newer dataset was saved for this term since this page
  loaded. Reload, then build again."` The Dashboard and the Run page catch it, refresh the term, read the newest
  dataset and head run and build once more (toast "Newer upload found"); Upload's Build does the same with the note
  "A newer dataset was saved; building from it." That retry never sends this page's Master sheet letters as
  `seededFromMaster` rows, since they were read for another upload; when the first attempt had them, the note adds
  "The Master sheet letters read on this page were not kept: they belong to another upload."
- Round 8 (F03): `seededFromMaster` records a first build (no head run) that kept the Master sheet's section letters as
  locked placements: `kept` rows seeded `[andrewId, course, key, true]`, `unknown` rows naming a section not on the
  courses tab (TBA or missing, left to the engine), `notInDataset` rows for students not in this dataset. Before
  seeding, the browser leaves out a row for a course the student no longer needs in the dataset the run is built from
  (the course-choice picks applied): an exemption from it, or a placement group of the student's program whose
  recorded placement is EXEMPT, `NONE`, another course, or `ANY` already met by an earlier row (the engine's
  `required_courses` rules). Those rows are not in `kept` and are counted only in the warning. The browser puts the
  matching sentences in `warnings` (`"{kept} placements from the Master sheet kept as locked (the office's own
  placements); {u} name a section not on the courses tab (TBA or missing) and were left to the engine; {n} are for
  students not in this dataset; {d} were not kept because the student no longer needs that course (an exemption, an
  exam placement or a course choice)"`, each part after the first only when its count is not 0). The kept rows never
  clash with each other (2026-11-05, the Builder's decision 1): when two of a student's letters meet at once Monday to
  Thursday one side is left to the scheduler, unlocked (a Friday overlap and two minis at one clock time are no clash;
  for the students of the programs the build schedules only: the engine keeps a student outside them as they are, so a
  clashing pair of theirs is refused by the page with the program named, `build-schedule.ts clashingResultMessage`),
  and the warnings add `"{n} students: {from} was left to the scheduler instead of locked because it clashed with
  {clashWith} ({overlap})"` per pattern, larger first, then, when the scheduler could not place a released letter
  elsewhere, one line that counts those rows by what their reason ends with: `"{n} released placements could not be
  placed in another section and are in needs attention, with the sections that fit named"` when each row names a
  section that fits, `"…, with no other section that fits the student's week"` when none does, and `"…: {a} with
  the sections that fit named, {b} with no other section that fits the student's week"` when some do (2026-11-22,
  review of #170: the line said "with the sections that fit named" also of rows that name none; a row's line is read
  against the rows the engine placed, so it can differ from what the release said before the build). Such a row
  stays in `unplaced` (never put back as a locked clash) and its reason
  reads `"{from} from the Master sheet clashed with {clashWith} ({overlap}) and was not kept; {the engine's reason}.
  {alternatesLine}"` (`src/lib/build-schedule-seed.ts` releaseLockedClashes / markReleasedUnplaced; on a rebuild
  the head's locks get the same treatment, with "the locked {from}" in place of "{from} from the Master sheet"). A
  released row the time limit left keeps the engine's reason first, `"not placed: the build stopped at the time
  limit; {from} … and was not kept. {alternatesLine}"`, so the final gate still counts it as stopped (PR #131
  review, Codex). A released row that comes back as `requirement not met` (2026-11-22; the note of that date above
  §0, under "An either-or group nobody settled takes its first course") gets the clash in front and nothing
  after, `"{from} … and was not kept; {the engine's reason}"`: its reason states facts only, and
  the alternates line could name a section Review refuses as a second course. It is not counted in the "released
  placements … in needs attention" warning, which counts every other released row that came back unplaced: a row
  whose reason says "No other section of {course} fits this student's week" is counted as one "with no other section
  that fits the student's week", never as one with the sections named. Every
  released row comes back from the engine as an assignment or an `unplaced` row, a course the student's curriculum
  does not require included (PR #131 review, Codex: `engine.run` asks for each released row's course on its own).
- `GET …/runs`: `number` desc, limit 200.
- Next recomputes `summary.students`, `assignments`, `hardConflicts` (0), `unplaced` and `overCapacitySections`
  (`overMaxCount`: the figure's events, Builder's decision 4);
  `summary` must have exactly the `Summary` keys (else 400) and the other three are stored as the engine reported
  them. Audit meta `diffCounts` is Next's; `reimport` counts are the browser's.
- `PATCH …/runs/{r}` (forWrite): `label` → audit `run_labelled` (the same label again → 400 "Nothing to change").
  `status: "final"` → 409 when the version `baseVersionId` has a time conflict or a required course of a student in
  the run's scope (its programs, `[]` = all, plus anyone with a row) that is neither assigned nor unplaced (the
  engine pre-flight's `conflicts` and `integrity` checks), or when `run.practice` or `run.status === "test"` or
  `run.headVersionId !== baseVersionId`. 2026-11-19 (the owner's build plan, 8.2: the office can approve an overage and
  the amount is shown; it replaces the 409 of PR 4a.1): a room that holds more students than its seats at some moment
  is a question. The body takes `confirmOverRoom?: string[]`, one entry per room the person was shown: the
  room's label and the numbers shown, students at that moment / seats (`"HBH 1202 · 90-777 A1 50/45"`,
  `"HBH 1206 · 95-796 D1 + 95-896 A 96/60"`: `over-max.ts roomAcceptKey`; up to 300 characters each; its own field,
  never `confirmOverCapacity`; `true`, a string, a number or a label without its numbers confirms nothing). The
  numbers are part of the entry so the amount accepted is the amount shown: a room that holds more students or has
  fewer seats at the commit is asked about again. While any room past its seats is not named this way, the answer is
  400 `{error, code: "over_room", pushed}` and nothing is written. `pushed` names every room past its seats in the
  same form, named or not, and `error` is the question: "HBH 1202 has 50 students at the same moment
  and it has 45 seats, 5 over (90-777 A1). Mark final anyway? The files still say OVER ROOM." (the first five rooms,
  then "And N more."; Export's second dialog lists every entry of `pushed` on its own line, "HBH 1202 · 90-777 A1: 50
  students at the same moment, 30 seats, 20 over.", and sends exactly those). The seats are the Rooms page's now, read inside the transaction before any write, as every
  save reads them, so a room lowered since the page loaded is asked about with the numbers at the commit. When every
  room is named the run is marked final and the rooms are recorded with their numbers as `overRoomConfirmed`
  (`["HBH 1202 · 90-777 A1 50/45"]`: the entries as confirmed; the first 50, or fewer when they add up to more than
  6,000 characters, with `overRoomCount` whenever fewer than all are named, so the chain entry is never truncated) on the chain entry
  `schedule.finalized` and in the `run_finalized` meta; with no room over, neither field is written and a
  `confirmOverRoom` that was sent is ignored. A label-only PATCH never reads it. An "I've seen this" or an accepted
  room on the problem table is not this confirm: only the entries on this request are. No seats number changes.
  2026-11-20 (the build plan 3.6): students in two courses of one either-or set that applies to them
  (`validator.ts secondAlternativePairs`) are a question too, after the rooms', never a block. The body takes
  `confirmSecondAlternative?: string[]`, one entry per student and set, `"x00000005|90-707+90-711"` (the courses
  held, in the set's order). While any is not named, the answer is 400 `{error, code: "second_alternative", pushed}`
  and nothing is written: `error` is "1 student is in two courses of one requirement: x00000005 (90-707 A and
  90-711 A). A student should take one of them. You can fix this in Review, or mark final anyway." (the first five,
  then ", and N more"), `pushed` every entry. Once all are named the run is marked final and `schedule.finalized`
  records `secondAlternativeConfirmed` (the first 50 keys) and `secondAlternativeCount`; with none, neither is written.
  Export's checklist shows an amber line, "3 students are in two courses of one requirement", and the Mark final
  dialog lists them and sends their keys. A
  baseline run skips the conflict, missing-course, room, two-courses and exemptions-sheet question checks (a stored year is recorded as it
  was: never asked, nothing recorded) while the practice, test, head and STALE checks still apply; sets
  `run.status/finalizedBy/finalizedAt`, `term.headRunId = r`,
  `term.status = "final"`; touches no other run. Audit `run_finalized`.

### Versions
```ts
CreateVersion =
  | { kind: "move" | "drop", baseVersionId: string, reason: string,   // 1–500 chars
      assignments: Assignment[], unplaced: Unplaced[], summary: Summary,   // the engine's apply_move result
      change: { student: string, course: string } }                       // from/to, if sent, are ignored
  | { kind: "lock" | "unlock", baseVersionId: string, reason: string, change: { student: string, course: string } }
  | { kind: "restore", baseVersionId: string, fromVersionId: string, reason?: string, confirmOverRoom?: string[] }
  | { kind: "undo", baseVersionId: string, reason?: string, confirmOverRoom?: string[] }
  | { kind: "batch", baseVersionId: string, reason: string, actions: AssistantAction[],   // one staff Ask plan (round 5),
      confirmOverCapacity?: string[], citations?: string[],   // or, without `via`, a batch saved by hand (below)
                                                   // policy G: the keys shown (a bare true confirms nothing)
      confirmOverRoom?: string[],                  // 2026-11-20: the rooms an "over_room" question named, each as
                                                   // "<room label> <students>/<seats>"; move, add, swap and override
                                                   // bodies take it too, beside confirmOverCapacity
      via?: "ask", plan?: { id: string, request: string, intents: AskIntent[] } }   // round 8: an Ask Apply says so and
                                                   // carries the plan it applied; via "ask" without a valid plan is 400
```
Edits are checked against the base version, inside the transaction: **lock/unlock** are built by Next (flip that one
pair's flag; 400 if it has no placement or already has that flag; any blobs sent are ignored). **move/drop** may
change only the named `(student, course)`: every other pair keeps its section and lock flag, and unplaced rows of
other pairs may be added but not removed; a move must give the pair a different section, a drop must remove it.
Round 4 (2026-11-22; `store.ts checkEdit` with the run's dataset): a row of the named student may also go when the
reconcile takes it out (`advisor-scope.ts reconcileTakesOut`, the twin of `overrides.reconcile_takes_out`: what the
move op and `applyChange` take out; round 5: a row that lists only requirements the saved rows give them a course
of, a `requirement not met` row that is not true of them now, or a row of a requirement they have no course for
under a course Review refuses them now; round 6: a row that says they hold a section or course the saved rows do not
give them, while such a row that is still true may not go), and a new unplaced row must be the named student's own. Anything else → 400 "The edit doesn't match the change". The stored `change.from/to` and the audit's from/to are the
base's and the new version's sections for that pair.
One transaction (forWrite): `run.headVersionId === baseVersionId` else 409 "Someone changed this run; reload.";
`number = ++run.versionCounter`; `parentVersionId = baseVersionId`. For restore the blobs and summary are copied
server-side from `fromVersionId` (same run, else 404). For undo the server copies `base.undoTargetId` (null → 409
"Nothing to undo"). `diffCounts` is computed by Next against the parent. Sets `run.headVersionId` and `run.summary`.
Audit: `move|drop|lock|unlock` (student, course, from, to, reason; meta `{versionNumber, diffCounts, locksChanged,
unplacedAdded, locksRestored?: {student, course, locked}[]}`, the last only when a pair went back to its version-1
section, #118), `undo` (meta `{versionNumber, diffCounts, locksChanged, fromVersionId}`), `restore` (meta
`{…, scope: "version", fromVersionId}`). Response includes the new version's `assignments` and `unplaced`.
`GET …/versions`: `number` asc, no blobs; `?after=<n>`: only versions with `number > n` (Review refreshes with it
after each edit). `GET …/versions/{v}`: decompressed.

**Ask changes and their undo (round 8).** An Ask Apply is `kind: "batch"` with `via: "ask"` and the `plan`
(`parseAskPlanRecord`: id 16 hex, request cut to 300 characters, at most 50 valid intents; `via: "ask"` without a
valid plan → 400 `"The plan this Apply names is malformed. Ask again, then apply the new plan."`). `createVersion`
stores `via` and `plan` on the version, puts `plan {id, request}` on the chain entry (type stays `schedule.batch`) and
records the summary audit event as `ask_change_applied` (the per-row events keep their kinds). Review's drop and the
move panels write plain batches, unchanged. 2026-11-19 (review of #143): a batch without `via` (Review's room fix,
swap and dropped requirement; Results' drop) stores `reason` as sent, trimmed and cut at 300 characters, on the version
and on the summary audit row (`"N change(s)"` when none is sent; the version's reason is then empty; with a move back
(issue #118) the note follows either one, so with none sent the row reads `"N change(s); moved back; lock cleared"`).
History's audit tab and `audit.xlsx` tag a hand batch's row "Change" (it read "Ask"; Ask's own rows keep "Ask change"
and "Ask undo"). Only `via: "ask"
is stored as `"via assistant: …"`, with the summary row `"N changes via assistant"`. History used to read a person's
own room fix as the assistant's. Round 2 (2026-10-31): inside the transaction, on the base version,
`createVersion` expands the stored `plan.intents` again (`expandAskIntents`, as the Ask route did); unless that gives
the same plan id and `actions` are some of its rows, whole (`actionsOfRows`: rows may be unticked), it is 400
`ASK_PLAN_MISMATCH` (`"These changes are not the plan Ask made (its rows don't match what the plan's request gives on
this version). Ask again, then apply the new plan."`) and nothing is written.

`POST /api/terms/{t}/changes/revert {versionId, confirmOverCapacity?, confirmOverRoom?, citations?}` on such a version
(`undoAskVersion`, `src/lib/edits.ts`): any editor, any Ask plan of the head run, however many versions since, the
latest one included (the same path either way). Every (student, course) pair the plan touched is looked at on its
own: `before` is the row of the version's parent (lock flag included), `asLeft` the row as the plan left it, `now`
the row on the head. Already `before` → counted in `alreadyBack`. Not as the plan left it → left with the reason
`"changed since by <who>"` (the actor's label). As the plan left it, but put there by a later change still in effect
(moved away and back, or the plan undone and the row set again by hand) → left the same way (`laterChangeOf`, round
5's rule; past REVERT_WALK = 50 versions nobody can tell and the row is treated as untouched). Otherwise → back to
`before` (the lock flag and an unplaced reason are restored), unless the return is to a section that is gone (left
`"<key> is not a section this term any more"`) or would clash (left `"clashes with <keys> now"`). Removals go before
placements so a switch reverses cleanly. Seats are judged once, on the final state, as `createVersion` counts them
(`pushedOverCapacity` against the head: a swap, a chain of moves or a lock-only row frees or keeps the seat it needs):
when the rows that go back would fill a room past its seats, nothing is written until `confirmOverRoom` names those
rooms (2026-11-20: 400 `{error, code: "over_room", pushed}`, "… Undo anyway?"; asked first; it was a refusal before);
when they would push a section over its max, nothing is written until `confirmOverCapacity` names
those sections' keys (409 `{error, code: "over_capacity", pushed}`, the keys the message names; 2026-11-05: a bare
`true` confirms nothing), and then every row goes back. The undo's records carry `overRoomConfirmed` and
`overCapacityConfirmed`. An older single-change Ask version (the own-change revert below) is never asked about a
room: it is refused (400 `over_room`, no `pushed`). The rows that go back are saved as ONE version through
`VersionOpts.preparedBatch {assignments, unplaced, changes}`: `createVersion` skips the parse and apply of `actions`
but still runs `checkAssignments`, `checkUnplaced`, `serverSummary` and the over-max confirmation on the
server-computed state, and keeps the reason as given (no "via assistant:" lead-in). The undo version: `kind: "batch"`,
`via: "ask"`, `revertOf` = the Ask version, `changes` = the rows that went back, reason `"Undo Ask v{n}: {request}"`
(300 characters), `undoTargetId` = its parent (the latest version when the plan was the latest, the plan itself), so
Review's Undo last change undoes the undo; audit `ask_change_undone`
(meta `revertOf`, `revertOfNumber`), chain `schedule.ask_undone`. Answer 201 `AskUndoResult = {runId, versionId,
versionNumber, parentVersionId, reverted, alreadyBack, left: {student, course, reason}[]}`. 404 `"That Ask change
isn't in the current run; a newer build or restore replaced it."` when the version is not in the head run. 409:
`"Nothing to undo: every row of this Ask change was changed since or is already back."` when every row left was
changed since; `"Nothing to undo: <student> <course>: <reason>[; …]."` (at most five, then "and N more") when a row was
left for another reason (a clash, a section gone); `"This undo would go over the max: <key> would hold n of max[; …].
Confirm to go over the max."` (with `code: "over_capacity"` and the keys as `pushed`) until `confirmOverCapacity` names
those keys; `"This version isn't an Ask change. Undo last change on
Review and Restore on History cover it."` for any version without `via: "ask"` (a plain Review or History version is
never undone, or recorded as an Ask undo, through this route); `"This version
already undoes an Ask change. To take that back, use Undo last change on Review while it is the latest version, or
restore an earlier version."`; `"The version before this Ask change can't be read, so it can't be undone here. Restore
an earlier version instead."`. The term must be open (the approval's 409 sentence otherwise) and the Ask edit rate
applies (60 an hour, 429). An older single-change Ask version (round 5's one-row apply, an advisor's Auto) keeps the
round 5 own-change revert, 403 for someone else's.

`GET /api/terms/{t}/changes?history=1` → `{items: AskHistoryItem[], canEdit}` ("What Ask did"): the head run's
versions with `via: "ask"` (`listAskVersions`: one equality filter, no `orderBy`, so no composite index; at most 50,
sorted newest first in code), each `{id, number, createdAt, actor, request, rows, kind: "apply" | "undo", undoneBy,
revertible}`. `request` is the stored plan's, else the reason without its "via assistant: " / "Ask: " lead-in; `rows`
the rows the plan touched (for an undo, the rows it took back); `undoneBy` the newest listed version whose `revertOf`
is this one, else null; `revertible` = an apply with `changes`, not undone, the term open and the caller can edit.
Without the flag the round 5 answer `{changes: OwnChange[]}`. Known limit: a plan undone and then brought back with
Review's Undo last change still shows as undone (Undo last change writes a plain `undo` version with no `revertOf`);
it can be undone again with Review's Undo last change while that is the latest version.

### `POST /api/terms/{t}/check` (editor, forWrite; 2026-11-20)

```ts
request  { runId: string, versionId: string, afterBuild?: boolean, reviewOnly?: boolean,
           localModel?: boolean, localAnswer?: { offerToken, promptHash, text }, localFailed?: { offerToken, promptHash } }
response { ran: true, plan: AskPlan | null, proposals: BuildCheckProposal[], dropped: number, before: CheckFigures, after: CheckFigures,
           applied?: { versionId, versionNumber, parentVersionId, text, notKept: number } }
       | { ran: false, why: "review_only" | "no_key" | "used_up" | "ask_limit" | "busy" | "engine" | "unreachable" | "unreadable" | "unsent" | "too_large",
           localModel?: { system, prompt, schema, inputTokens, offerToken, promptHash } }
BuildCheckProposal { id, kind: "move" | "swap" | "place", text, fixes, reason, rowIds: string[] }   // reason is always ""
```

`src/lib/build-check.ts`, `maxDuration = 60`. A final or archived term is 409; a viewer 403. The quota is Ask's
(`ask_rate`), the hosted budget Ask's (`ask_budget`). Scheduling review records use their own storage. Order: the
engine's `check` (facts) with the caller's sign-in, a summary of at most 3,000 estimated tokens (U, E, R, L, F, Q lines,
trimmed from the end), one call through `callAskModel` with `CHECK_SYSTEM` and `CHECK_SCHEMA` (every Andrew ID a
per-call token, ask-privacy.ts), then each proposal through the check's refusals (a locked row, a Z section, a class
with no set time when the run answered no, a choice nobody made) and `expandAskIntents` plus the save gates (exemption,
either-or, Monday to Thursday clash, section and room seats), then the engine's `check` (score). `plan` is Ask's plan of
the kept proposals on the head version; it is applied with `POST /api/terms/{t}/runs/{r}/versions` (`kind: "batch"`,
`via: "ask"`, `plan: { id, request, intents }`, where `request` is "The check after the build: N changes"), which
re-expands it on its base version, and undone with `POST /api/terms/{t}/changes/revert`. Without a model key or browser
fallback, the check returns `no_key` before calling the engine. Review 2026-11-20: Ask's hourly limit per person answers `ask_limit` (not `busy`, which is the
provider's 429); an engine call that fails, times out or returns no facts answers `engine` (not `unreachable`, which is
the model); a prompt the privacy layer would not send answers `unsent`. The whole check has one 50 s deadline
(`CHECK_DEADLINE_MS`): each engine call gets at most 25 s of what is left, and the model call keeps 5 s back for the
score call, so the answer comes inside `maxDuration` and the page's 60 s limit. The suggestions are applied all together
or not at all: the engine scores each one on top of the ones before it.

When a downloaded browser model is ready and the owner's model settings allow it, a hosted failure can return an
offer with per-offer student tokens. A browser answer or failure spends the offer once. The server binds it to the
Firebase UID, workspace, term, run, version and prompt. It checks the current draft and scores the answer through the
same gates. Browser proposals require manual Apply.

`afterBuild: true` (Review results right after a build) on the run's version 1 of the head run, from the editor who
built it, with `runId` and `versionId` naming that version: when the first kept suggestion is a move of one unlocked
row to another section of the same course, with the same title, times, units and mini, a room whose seats are known
and a free seat, a figure better, none worse and no larger section spread (`canAutoMove` has the rest; the engine's E
lines offer only a section with the same title), it is saved on its own as version 2. Review 2026-11-25 (QUESTIONS.md
14, B): the save is Ask's plan of that one row, the way Apply saves one, so any editor can undo it. `createVersion`
gets `kind: "batch"`, `via: "ask"` and `plan: { id, request: "Automatic build check: <what it fixes>", intents }`,
re-expands the plan on version 1 and requires the head run, and is audited `ask_change_applied` with
`source: "build_review"`. The row keeps its unlocked flag; the version carries `changes` and `plan`, so
`POST /api/terms/{t}/changes/revert` undoes it through Ask's undo for any editor, with a hand change's questions
(400 `over_room`, 409 `over_capacity`). Editor access and the head are read again just before the save (403, 409).
Nothing is saved by itself when the answer came from the browser model, when the year-before comparison lists a
course with fewer sections or could not run, or when `facts.questions` is shorter than `totals.questions`.
`applied` names it, `plan` is null and `proposals` is empty: the other kept suggestions were made for version 1, so
none of them is sent, and `applied.notKept` (2026-11-23) says how many there were. `review` (unmet requirements,
section changes) is about version 1 and comes back beside `applied`. A check of the new version
(`versionId: applied.versionId`, what the panel's Check again sends) makes new ones and saves nothing by itself.
When the save answers 400 or 409, version 1 stays as it is and the suggestions come back as usual.

### `POST /api/terms/{t}/runs/{r}/restore` (forWrite)
`RestoreRun = {baseRunId: string | null, reason?: string, fromVersionId?: string, confirmOverRoom?: string[]}`
(2026-11-20: `confirmOverRoom` answers the restore's "over_room" question, §0; the `restore` audit row and the
chain's `schedule.restore` then carry `overRoomConfirmed`). Transaction: `term.headRunId ===
baseRunId` else 409; creates run R′ (`kind "restore"`, `status "draft"`, `datasetId/settings/programs/practice/label`
copied from R, `source = {runId: R, versionId: V}`) with v1 = copy of V (`kind "restore"`, `fromVersionId = V`,
diffCounts against it = zero); `term.headRunId = R′`. R is untouched. V is R's head, or (round 10, V3) `fromVersionId`:
a new draft from any version of R, like a branch from an older commit (400 `"fromVersionId must be a version of this
run."` when R has no such version). Audit `restore` (meta `{scope: "run", fromRunId, fromVersionId, fromVersionNumber,
fromHead, fromFinal, reopenedTerm}`; `fromFinal` only when V is the FINAL run's head) and the chain's
`schedule.restore` carry the same.

### `GET /api/terms/{t}/compare?a=<runId>:<versionId>&b=<runId>:<versionId>`
Both versions in this term (ids in the query never contain Andrew IDs). Diff is a TS port of `History.diff`.
```ts
Compare = { a: CompareSide, b: CompareSide,
            changes: { andrewId, course, before: string | null, after: string | null }[],  // sorted
            counts: { changed, added, removed,        // section differs / only in b / only in a
                      studentsChanged,                // distinct students in changes
                      studentsLostCourse,             // distinct students with a removed pair
                      keptLocks } }                   // pairs locked in both a and b with the same section
CompareSide = { runId, versionId, runNumber, versionNumber, label, summary }
```
Cross-term comparisons (different students) compare `headRun.summary` from `GET /api/terms` in the browser.
History's version list (round 10, V1) compares each version with its parent: the version before it in its run, or for
a run's v1 the run's `source` (the version a rebuild was built on or a restore copied); the term's first build has none.

### `GET /api/terms/{t}/log?before=&limit=` (round 10, V4; staff, read only)
The term's versions like `git log --all`, newest first: `TermLog = {runs: TermLogRun[], versions: TermLogVersion[],
truncated, nextBefore}`. `runs` are the newest 30 runs (metadata, no summary); `versions` at most `limit` (default 100,
at most 200) across them, each `{id, runId, runNumber, number, parentVersionId, kind, actor, createdAt, reason,
diffCounts, fromVersionId, via?, revertOf?, amendsFinal?}`: never a placement, a change row or a summary.
`nextBefore` (an ISO instant, ms) asks for the page before with `?before=`; a page never ends between two versions of
the same millisecond. `truncated`: older versions (another page) or older runs (more than 30) were left out. Reads:
the 30 runs, then each run's versions a fair share of the page at a time (doubling, at most 10), only as the
newest-first merge needs them (no composite index, no collection-group query); it writes nothing. 400 for a `before`
that isn't an instant or a `limit` outside 1–200.

### `GET /api/terms/{t}/changelog` (round 10, V5; Allow download/export)
What the browser builds `change_log.xlsx` from (History › Version log › Change log): `ChangeLogData = {term: {id, name,
status, dataMode}, generatedAt, generatedBy, runs: TermLogRun[], versions: TermLogVersion[], changes: ChangeLogRow[],
uploads: ChangeLogUpload[], settings: AuditEvent[], truncated}`. `versions`: the newest 300 versions of the newest 30
runs, newest first. `changes` (`{runNumber, versionNumber, versionId, kind, actor, at, student, course, from, to}`):
each edit's stored rows (a swap's dropped course is a row of its own), or for a build, restore, undo or imported sheet
the diff of its placements against its parent (at most 100 such versions, 2 version reads each, cached); the term's
first build has none. At most 20,000 rows. `uploads`: each file of the newest 100 uploads (a dataset derived for one
build is left out and doesn't count; at most 200 datasets are looked through). `settings`: the `room_capacity_changed`,
`section_max_changed` and `term_settings_changed` rows (one `in` query, at most 200 in all), newest first; past that
cap the rows kept are cut by document id, not by time (no composite index). `truncated`: a cap was hit. Reads: a few
hundred on a term of ordinary size; the worst case is about 1,600 per download (`CHANGELOG_READS_MAX`, a test pins
it: 30 runs, up to 960 version reads with the merge's look-ahead, 200 for the diffs, 201 datasets, 201 settings
rows), and nothing throttles it beyond the download permission. The export is recorded BEFORE the answer, in one
transaction: a `data.export` chain entry (target `{termId, file: "change_log.xlsx"}`, the counts only) every time, and
the first time this person takes it at this head an `export` row in `audit_client` (`meta {file, scope: "term"}`, so
History shows who took it; the head's version is read from the head run even when it is older than the newest 30); a
failed record is the chain's 503 and no data. `change_log.xlsx` and `term_log.csv` (the Log tab's CSV, saved as `term_log_<term>.csv`, claimed
through `POST …/audit` like any browser-built file) are in the export file names. Sheets: Versions, Changes, Uploads,
Settings and About (what the file is, who made it when, and which cap cut it short).

### Audit
`GET`: `{events, truncated}`, `ts` desc: the newest 10,000 server-recorded events (`audit`) merged with the newest
2,000 browser-recorded ones (`audit_client`) and the newest 2,000 advisor-caused ones (`audit_advisor`, brief 4), each read in pages of 500 with a cursor; `truncated` is true when either
cap was hit (History says so). Being separate collections, browser-recorded events can never push a server event out.
`?since=<ISO instant>` (round 6.1): the events of all three logs (staff, browser claims, advisors) at or after that instant, newest first, at most 500 per log (a page sends the `asOf` of its last answer and drops the events it already holds, by id; Review used it until PR Q); `?after=<eventId>` (an event of any of the three logs): the events strictly after it, the same way
(`truncated` if more; the page then reads again in full or scoped); unknown id → 400. Filtering by user/action happens in the
browser. Every answer carries `asOf` (PR Q): an instant 10 s before the server started reading (a margin for the
skew between its clock and Firestore's commit times); every event committed before it is in the answer, so a page
passes it as its next `?since=` and drops what it already holds by id.

`GET …/audit/scoped` (PR Q, the Spark plan's 50,000 reads a day): what the Dashboard, Results and Exports show,
without reading the whole log. Each part is optional and the answer merges them newest first, by id, with `asOf` as
above. `runs` (at most 2 run ids, else 400): each run's `acknowledge`, `export` and `mark_sent` events from
`audit_client`, one query per run and action with two equality filters and no `orderBy` (Firestore serves them from
its automatic single-field indexes: no composite index), at most 2,000 each; unlike the whole log's newest 2,000 browser
claims, an older acknowledgement is never missed. `recent` (0 to 50, else 400): the newest n events of each of the
three logs, so the newest n of the merged log are among them (Recent activity). `today=1`: `advisorEditsToday`, the
advisors' schedule changes (`advisor_edit`, `advisor_edit_reverted`, `ask_change_applied`, `ask_change_undone`, written
by an advisor; a plan applied by staff is not one) of this New York day (as the Dashboard counts it; the quota's day is
Pacific), read from the day's counter `terms/{t}/advisor_days/{YYYY-MM-DD}` (§4): one document read, 0 when it does not
exist, whatever the term holds (review of eb7414b: the earlier `in` query on `action` read the term's advisor changes of
every day, up to 2,000 in no order). No event is read for it. `truncated` when a run's query hit 2,000. Cost: one read per
event returned, at least one per query (the Dashboard's: 3 per run + 3 queries + the counter). Same access as
`GET …/audit`: any staff role in the term's workspace, a read-only viewer included; a super admin also reads a deleted
term's.

`POST …/audit/scoped` `{student}` (PR Q, review of eb7414b; a read, a POST so the Andrew ID travels in the body, never
the URL; any other field → 400): that student's events, for Review's "History for <student>", which shows the events
whose `student` is that student. One equality on `student` in the staff log and one in the advisors' log, no `orderBy`
(single-field indexes), newest first, at most 2,000 each (`truncated`); `audit_client` is not read, because a browser
claim is always written with `student: null`. Every server event carries the field (null when it names no student), so
none is missed, and unlike the whole log's newest 10,000 an older event of the student is never cut. Cost: one read per
event, at least 2. Same access as GET.

`POST …/audit` (not forWrite: allowed on final and archived terms) records client-asserted events:
```ts
PostAudit = { action: "export", runId, versionId, file: ExportFile | "rejected.xlsx" | "diff.xlsx" | "audit.xlsx" | "school_master.xlsx" }
          | { action: "copy_ids", runId, versionId, sectionKey: string }
          | { action: "acknowledge", runId, versionId, item: PreflightCheckId }
          | { action: "mark_sent", runId, versionId, program: string }
```
The server stamps `actor` and `ts`, verifies the run and version exist, and stores the extra field in `meta`. The value
must be real (else 400): `sectionKey` a section the version assigns students to; `program` (and `P` in
`advisor_<P>.xlsx`) a program of the run's dataset. The doc id is `sha256(actor, action, runId, versionId, value)`
written with `create()`: a repeat answers 201 with the first event instead of adding one. Any other key or action →
400. SECURITY.md labels these "recorded by the browser". Pre-flight acknowledgements, "Reviewed by" and advisor "Sent"
status are derived from these events. Round 8.1: Export records and reads `acknowledge` against the run and version
on screen (the draft when a FINAL run also exists: the one that gets marked final), and `mark_sent` against the run
the program files come from (`Term.finalRunId`, else the head run), as the message panel does; the Dashboard reads
`mark_sent` from that run too. Export's Program files Status is, in order (no send log since 2026-10-29):
the newest `mark_sent`, an `export` of `advisor_<P>.xlsx` or `advisors.zip` (that run), else not sent.
2026-11-19 (the owner's build plan, 8.2; it replaces PR 4a.1's "no acknowledge ever covers a room"): a room past its
seats is accepted on its own id only, `over_max:<room> · <sections> <students>/<seats>` (`roomAcceptKey`, the same
text Mark final confirms). The server takes that `item` when it is the label and the numbers of a room this version
has past its seats with the seats saved now (else 400 "item must name a problem this version has."). The numbers are
in the id, so an accept stands only for the amount shown: when the room later holds more students or has fewer
seats, its row reads not accepted again and is still counted. The pre-flight's `over_room` ("Room seats") is an `item` too (`store.ts PREFLIGHT_IDS`): Export's
"I've seen this". Nothing else accepts a room: not one of its sections' ids (`over_max:<section>`, whatever its `ts`;
one before 2026-11-05 used to stand for the room), not the whole `over_capacity` check, and `over_room` itself says
the list was seen, not that a room is accepted. An accepted room is never hidden: `problems.ts groupProblems` sets
`ProblemGroup.roomAccepted` and never `acknowledged`, so the Dashboard's "Over a room's seats" figure, Results'
figure and Export's "Room seats" keep counting it. The Dashboard's line and Export's item say how many are accepted,
and Results' table says who accepted each room. "Accepted" there means an accept on the problem table; a room
accepted in the Mark final dialog is on the finalize entry and in History. None of these is Mark final's
confirm (`confirmOverRoom`, above). A room row keeps its fix (`room-fix.ts`): the
moves of unlocked students to sections of the same course whose rooms have space at that moment, with no
Monday-to-Thursday clash, pre-filled on Review (`/review#fix-room/<room event>`) and saved as one `kind: "batch"` of
`move` actions through every save gate; else the Rooms page, with why (`RoomFix`: `one_section`, `no_space` and
`clash` with the courses that have no other section named apart, `locked` by `master` | `locks` | `enrolled`;
"From the Master sheet" only for Master-sheet locks: `Run.masterLocked` and no other origin in `Version.lockOrigins`).
A section with no meeting is a target while under its own max. A page reads the run only once the Rooms page's seats
are read (`seats-now.ts`): until then Results, Review and the Class calendar wait (or say the seats are unknown), and
Export's `over_room` check shows "checking" / "unknown" and Mark final waits, so its dialog can name each room.

### Advisors (brief 4)
Program advisors sign in with Google and see only their programs in their terms. Shapes in `src/lib/types.ts`
(section "advisors (brief 4)"); helpers in `advisors.ts` (dates, scope, limits), `advisor-scope.ts` (what an advisor
may see and ask for), `advisor-ask.ts` (the chatbot) and `advisor-store.ts` (Firestore).
```ts
AdvisorBody = { action: "add", email, name?, programs: string[], terms: termId[], newestTermOnly: boolean,
                expiresYmd: "YYYY-MM-DD", note?, workspaceId?,   // ends at the end of that day, New York time
                access?: "edit" | "read", download?: boolean }   // round 5; default "read", false
            | { action: "extend", email, expiresYmd?, programs?, terms?, newestTermOnly? }  // only widens
            | { action: "permissions", email, access?: "edit" | "read", download?: boolean }  // round 5; one or both
            | { action: "remove", email }
AdvisorList = { advisors: AdvisorRow[], log: AccessLogEntry[] }   // advisor_* entries, newest first, ≤ 200
AdvisorRow  = AdvisorGrant & { status: "active" | "expired", expiresInDays /* calendar days, New York; 0 = today */,
                               expiringSoon /* active and ≤ 14 calendar days */,
                               termNames: string[] /* live terms only */, missingPrograms: string[] }
AdvisorCheck = { email, edu, staff, advisor: { programs, expiresAt, status, covers } | null }
// POST /api/access/advisors/check answers { checks: AdvisorCheck[], site } (site: the sign-in line's link, the request
// origin, for the /exports preview; round 6: APP_URL is gone)
AdvisorHome = { email, programs, expiresAt, expiresInDays, note, newestTermOnly, terms: AdvisorTermSummary[] }
AdvisorTermView = { term, run: {id, number, status, headVersionId, versionNumber} | null, view: ScopedView | null,
                    requests: ChangeRequest[] /* the advisor's own */, files: { [program]: {id, filename, createdAt, final,
                    versionId /* round 10 (F5): the version it was made from; null if filed before */} | null } }
ChangeRequestBody = { student, course, to, reason, runId, versionId } | { action: "withdraw", id }
DecideChange = { id, action: "approve" | "reject", note?, expectFrom?: string | null }  // the section the card showed
AdvisorAskResult = { answer, refused: boolean, citations: string[], source: "data" | "model",
                     proposals?: AutoProposal[] }   // round 5 Auto
EditResult = { runId, versionId, versionNumber, change: {student, course, from, to, toCourse},
               seats: {before, after, capacity} | null }
OwnChange = { id, number, createdAt, kind, via: "advisor" | "ask" | null, change, reason, revertible }
```
- **Direct edits (round 5).** Can edit only (`access: "edit"`; Read only: 403 `"Your access is Read only. Use Request
  a change."`); the term open (final: the same 409 as approving). The target goes through the same check as a change
  request (same course or an allowed alternative, no clash, not full) on the current head; `baseVersionId` is the
  version the page showed: if that student's rows changed since, 409 with who changed them, otherwise the change
  lands on the head (a save to another student between the check and the commit is retried once on the new head; a
  new head run in between is 409 naming who made it, and nothing is saved to either run). Saved as one version
  (`via: "advisor"`, or `"ask"` from Auto), audited `advisor_edit` / `ask_change_applied`, and bumps `term_live`.
  Revert: the head version → an undo; an older one → its re-checked inverse (a placement from unplaced → unplaced
  again); audited `advisor_edit_reverted` / `ask_change_undone`; the inverse is saved with `revertOf` (the version it
  reverts). Round 9 (QA A1): each edit, Ask apply and revert also writes an access-log row in the version's own
  transaction (`advisor_edit` / `advisor_ask_change` / `advisor_revert`, with `workspaceId`, `terms: [t]`, `count: 1`,
  `runId`, `versionId`, no student id), so the Advisors tab lists advisor edits; both commit or neither does. Round 9
  review: the row goes to `workspaces/{ws}/advisor_activity`, not `access_log`, and both Access logs read it in its own
  window of 200 (per workspace, single-field `orderBy`), so a busy week of edits never pushes a staff, co-owner or
  grant row out. An older change is not reverted while a later change to that student's course is still in effect, even
  one that put the student back in the same section: 409 `"Can't revert this change now: <student>'s <course> was
  changed again after it (by <who>)."`, or `"…you changed <student>'s <course> again after it; revert the newer change
  first."` when that later change is the caller's own edit (a restore is named like anyone's change). A change that
  was taken back doesn't count: an undo jumps to the version it copied, and a revert cancels the change it names. When
  the student is already where they were before the change: `"…is already back where it was before this change."`.
  The check walks at most 50 versions (anyone's) back from the head; a change further back is refused with
  `"…it is too far back to check what changed since. Set the section by hand instead."` (a change exactly 50 back is
  still checked). History has no per-change undo: its Restore copies a whole version, later changes included.
- **Approving** sends `expectFrom`, the section the card showed as the student's current one: if the student's
  section now differs, 409 naming who and the request stays pending (claim released); a fresh card approves on top of
  the move. Only the section is compared: a student moved away and back since the card loaded approves as shown.
  Without `expectFrom` (a caller other than the dashboard) the approval applies on the current head, as in round 4,
  recording the section the student really moved from. The approval is checked and saved like a direct edit (the
  same retry and the same head-run rule).
- **Workbook downloads** (`GET …/files/{program}`): 30 an hour per advisor (`advisor_download_rate`), counted before
  the workbook is read or audited; a refused try writes nothing.
- **Who manages whom:** an admin sees, extends and removes only the advisors of workspaces they own or are an admin
  of (round 10; others are 404; log entries carry `workspaceId` and are filtered the same way); a super admin sees all.
  `POST /api/access/advisors/check` reports an advisor row of another workspace as no advisor access.
- **Add** (admin or super admin): `.edu` only; refused for a staff address; terms picked from the workspace's live
  terms (or `newestTermOnly`: the newest live term, resolved on every request); programs must be in the picked terms'
  files (when they have files); `expiresYmd` today or later (access lasts to 23:59:59 New York time; refused with
"The end date can't be before today.") and at most a year out (the page defaults to the newest
  picked term's end: Fall → Dec 31, Spring → May 31, Summer → Aug 31). `add` on an existing row → 409. Every add,
  extend and remove writes an `access_log` entry in the same transaction.
- **Scope, every request:** the grant resolves to its live terms (deleted terms drop out). A live term outside the
  grant → 403 `"Your advisor access covers BIDA in Fall 2027 only."`; an unknown or deleted term → 404. Every student
  id in a body must belong to a granted program, else 403 (`"x… is not a student in your programs (BIDA)."`, without
  saying whether it exists elsewhere). `ScopedView` holds the granted programs' students, rows and exemptions and
  the sections their programs and students use, with seat counts that include every student (a count, never who).
- **Targets:** only for a course in that student's plan (else 400), so no other program's timetable or seats.
- **Change requests:** the target must be a section of the same course or of an alternative the engine allows (an
  applying "course A or course B" group, minus exempt and already-held courses), must not clash with the student's
  week, and must not be at or over its max; reason 3–500 characters. At most 20 requests **and withdrawals** per
  advisor per hour, kept in Firestore (`advisor_request_rate/{email}`, so it holds across server instances; 429), and
  25 pending per advisor and term; a duplicate pending request → 409. Approve re-runs the same check on the
  **current** head version (the second request for a last seat → 409 "…is full"). It first claims the request in a
  transaction (`claim: {by, at}`, 60 s): while claimed, a withdraw or another decision is 409 "Staff are deciding this
  request right now"; a failed apply releases the claim. It then saves an ordinary version
  through `POST …/versions` logic (`move`, `add`, `swap`, or `add` with `alsoDrop` for an alternative of an unplaced
  course; locked, undoable, reason `"Advisor request (<email>): <reason>"`); the approved request stores the section
the change really moved the student from. A **pending** request's `from` is the student's current section for that
course in the head version when listed (null if they no longer hold it; an advisor sees it only while the student is
still in their programs), not the one stored when asked. On a final term (round 10, A9) only an admin approves (an
  editor: 403), and the approval is saved as a new version of the FINAL run, which stays final (below); reject still
  works for editors. A pending request whose requester lost access (removed or expired) stays, with
  `requesterAccessRemoved: true` (worked out when listed).
- **Files:** the newest live filed `advisor_{P}.xlsx` of the term for a granted program, the head run's copy when it
  has one (`archives`: the copy flagged `latest` when it was filed, one read; files from before the flag are flagged on
  first look; a flag left on a copy the rule below never serves is dropped on the first look that finds nothing to
  serve, one write per such doc, once); none yet → 404 with plain words. Only a build's or an export's copy (`source` run/export, naming its
  run) is ever served or flagged; a person's own file or an uploaded workbook is never the advisor's workbook, whatever
  kind it claims (security review). Advisors can't run the engine, so nothing is produced on their request.
- **Ask:** answered from the `ScopedView` only. Refused before any data answer or model call: other programs or
  terms, every program / the whole school / a bare "all students" (one nothing ties to the advisor's data: "all
  students who need attention", "every student's schedule" or "all students in 95-703 A" are answered), actions and
  access or role changes, and personal
  details (emails, phone numbers, contact details, addresses, …). A course / section outside the advisor's rows (unknown
  or another program's, the same words) → `"<key> isn't one of your students' sections this term, so I can't show
  it."` / `"<code> isn't a course your programs use this term, so I can't show it."` (round 9, QA A13); answers list the rows they come from; sections may be written "94-700 B1", "94-700 section B1",
  "section B1 of 94-700" or "94-700-B1". A question no pattern covers goes to the model only when
  the App owner has stored and switched on a model key under Settings › Model key (round 6, built in this round; it
  replaced `ANTHROPIC_API_KEY`), with only the rows it is about (named students, sections, courses or a weekday; full
  sections; unplaced rows; time conflicts) under the 20k input cap; a question that names nothing, or whose rows are
  over the cap, gets "That question covers too much of this term's data…" (no model call); one that names nothing to
  pick rows by gets "I can't tell which of your students' rows that question is about…" with the commands that work;
  with no model set up, "Open questions aren't available right now…" with the commands; a recognised question with
  nothing to show gets "none" (with or without a model); a failed model call says so. A model answer naming any student (by ID or
  name), section, program or term outside its rows is replaced by the same "I don't see that" sentence. Round 8 of the
  review of PR 170: a question about something the schedule does not record gets `"The schedule does not record
  <what>. It has each student's Andrew ID, name, program and sections."` (`src/lib/ask-unrecorded.ts`) in place of the
  data answer and where no model is asked (no rows to send, no model set up or switched on, rows over the cap); a
  refusal (personal details among them) is said first, and a question the data answers leave to the model still goes
  there. Round 9: a count or a summary is given only when every qualifier in the question is something the schedule
  records (as on the staff Ask): a named kind gets `"The schedule does not record <what>. It can count students by
  program, course or section."`, and words the advisor's view does not hold get `"I can't find "<words>" among your
  students, their courses or their sections this term. I can count your students by program, course or section."`.
  The page shows a model's kept answer with "written by the model, not checked against the schedule" and its rows
  after "Rows it names:" (`src/lib/ask-source.ts advisorWordsLine`); an answer from the data keeps "From:". The
  model's own words when Auto makes no change come as `source: "data"` with no citations, so they show with no line.
  10 questions per advisor per hour (staff keep 30). Every question and answer is audited (round 8: a question
  with a lone half of a surrogate pair was answered and its entry, which Firestore refused, left out without a word; it
  is now refused before the hourly count, so every question answered has its entry).
- **The sign-in line (the send itself is gone, 2026-10-29):** the message to paste adds `"Sign in to view or request
  changes: <the site's origin>/signin"` only when **every** recipient (To and CC: one body goes to all) has an active
  advisor row covering that program and term (`advisorSignInLine`, from `POST /api/access/advisors/check`). No tokens
  or magic links. `grantAdvisorAccess` and `changeRequestEmail` went with the send; access is given on the Advisors
  tab.

#### Round 10 (stream A): the Advisors tab, FINAL terms for advisors
- **Where:** the staff page `/advisors` (admins and above; the nav item too) holds the advisor tools that sat at the
  bottom of Access. **Who manages whom** is narrower: an admin manages the advisors of workspaces they **own or are an
  admin of** (an editor membership no longer counts; an add elsewhere is 403); a super admin and the platform operator,
  every workspace. `AdvisorList.workspaces: { id, name, terms: AdvisorPickTerm[] }[]` lists them with their live terms
  (newest first), for the Add form's Workspace picker and each row's Extend. Extend refuses a term of another
  workspace and a program the covered terms' files don't carry (400), as Add does.
- **`GET /api/access/advisors/requests`** (admin and above, reads only): `AdvisorRequestsAcrossTerms = { terms: {termId,
  termName, workspaceId, final, requests: ChangeRequest[], truncated}[], pending }`: each open or final term of the
  managed workspaces with something pending (one equality query per term, at most 50 each), newest term first (by year,
  season, then creation), each pending `from` the student's section now. Integration: at most the newest 100 live terms
  are asked (`termsLeftOut?: number` counts the rest, and the tab says so), and a super admin's list of every
  workspace's live terms reads at most 500 term docs. Decisions still go through `POST /api/terms/{t}/requests`. The
  dashboard shows one line ("Advisor requests: N waiting · open Advisors") to an admin who manages the term's workspace
  (owner or admin of it; a super admin everywhere); editors, and an admin who only edits there, keep the card.
- **`POST /api/access/signout`** asks for an admin: a plain admin may sign out an advisor row of a workspace they own or
  are an admin of (anything else 403); super admins, co-owners and the operator as before. An advisor's sign-out
  (`sessions_revoked`, reason `signed_out`, the row's `workspaceId`) is listed in that workspace's `AdvisorList.log`;
  a staff one stays in the Access log only.
- **Mark final** (`PATCH …/runs/{r}` with `status`) needs an admin (an editor: 403 `"Only an admin marks a run final:
  …"`) who manages the term's workspace, as the queue does (an admin who only edits there: 403 `"Only an owner or admin
  of this term's workspace …"`; the Export page disables the button with that line); a label alone stays an editor's.
  `notifyAdvisors` is gone (2026-10-29: the app sends no advisor_published email; an old client's field is ignored). Marking final and Undo
  final stamp `scopeChangedAt` on the workspace's rows with `newestTermOnly` or `autoPublished`, so open advisor tabs
  pick the change up within a second.
- **`autoPublished`** (Add, default on in the page, off for an API call without it; Permissions turns it on or off):
  the grant also covers every **published** term of its workspace: a run in it marked final (`finalRunId`), not
  archived or deleted, real or anonymized data, not a past year. Terms resolve picked ∪ newest ∪ published, newest
  first by year and season, at most 20. "Newest term only" skips test terms, past years, terms with no build and
  (integration) archived terms.
- **Advisors see the FINAL run** once one is marked final (`advisorRun`), also while staff work on a newer draft
  started from it (`AdvisorTermSummary.revising`: edits are off then, 409, and requests stay on); view, light refetch,
  targets, requests, My changes and Ask all use it. (Round 10 review) While a draft from FINAL is the head, a plain
  version write on the FINAL run (save, restore, undo, lock) answers 409 `"The FINAL run changes only through an
  approved request. To change it, start a new draft from it, or use Undo final."`; History doesn't offer its restore.
- **Change requests on a FINAL term:** an advisor's direct edit or Ask proposal answers 409 `"This term is final. Send a
  change request; an admin approves it on the Advisors tab."`; the request carries `finalTerm: true`. An admin's
  approval (an admin of the term's workspace or its owner, or a super admin: anyone else 403, rejecting stays staff's) runs `createVersion` with `amendFinal`: inside the transaction the term must be final with its FINAL run as
  the head and the run changed (else 409), only then is the write lock skipped; the version is tagged `amendsFinal`
  and recorded as `schedule.final_amended`, with the live bump; the request's `change_approved` row carries
  `meta.amendsFinal: true` (History's "FINAL amended" note). Builds and History restores on a final term stay
  refused. `AdvisorTermView.files[P]`: `final` from the stored run (no filename test), `outOfDate` when the FINAL run
  has a newer version than the copy's `versionId` (Files marks it too).
- **The platform operator's preview** (A10): `GET /api/advisor` and `GET /api/advisor/terms/{t}` (with `?live=1`) take
  the header `x-preview-advisor: <advisor's address>` from the operator only (403 for anyone else, and on any other
  method or advisor route), with the operator's own checks as on the Monitor (a sign-in within the hour, else 401
  `reauth_required`; `MONITOR_ALLOWED_IPS`, else 403): the answer is that active advisor's own view, read only, with no `advisor_view` row; one
  chain entry `operator.advisor_preview` per advisor and hour is written first (fail closed). The page keeps the
  address in the tab's sessionStorage, never the URL.
- **Ask Stop** (A11): the advisor's Ask box aborts its call; the route's request signal ends the model call.

## 4. Firestore data model (Admin SDK only; a browser may get its own access row, `term_live/{t}`, `system/owner` as the owner)

```
terms/{termId}                     Term fields (§3) minus `id`; timestamps as Timestamp
terms/{t}/datasets/{datasetId}     blob: Bytes (gzip JSON of the camelCase Dataset), importReport, inputs,
                                   uploadedBy, uploadedAt
terms/{t}/choices/items            items (ChoiceItem[]), syncedBy, syncedAt
terms/{t}/choice_decisions/{key}   ChoiceDecision fields; deleted on undo (the audit event keeps the pick); override: true
                                   on one saved from 2026-11-21 (none = saved under the retired question, never applied)
terms/{t}/runs/{runId}             Run fields (§3) minus `id`
terms/{t}/runs/{r}/versions/{v}    Version fields (§3) minus `id`, plus
                                   assignments: Bytes (gzip JSON Assignment[]), unplaced: Bytes (gzip JSON Unplaced[])
                                   (Firestore forbids nested arrays, hence gzip)
terms/{t}/audit/{eventId}          server-recorded AuditEvent fields minus `id`; ts = server timestamp; append-only
terms/{t}/audit_client/{id}        browser-recorded events (export, copy_ids, acknowledge, mark_sent); same fields;
                                   id = sha256(actor, action, runId, versionId, value)[:32]; append-only
terms/{t}/audit_advisor/{auto}     events an advisor's own actions cause (advisor_view, advisor_asked,
                                   change_requested, change_withdrawn); same fields; merged into GET …/audit (newest
                                   2,000), so advisor activity never pushes a staff event out of the 10,000
terms/{t}/advisor_days/{YYYY-MM-DD}  count — the advisors' schedule changes of that New York day (PR Q), incremented in
                                   the same transaction as each one's audit event (createVersion); read by
                                   GET …/audit/scoped?today=1; deleted with the term (purge.ts TERM_SUBCOLLECTIONS)
audit_signin/{hmac(email)[:16]}_{YYYY-MM-DD}   ts, domain — HMAC-SHA256 keyed with SIGNIN_AUDIT_KEY; create()
purges/{termId}                    termName, deletedBy, deletedAt, purgedBy, purgedAt, docCount — written by the
                                   in-app permanent delete (round 6, built in this round) or the developer script
access/{email}                     role ("admin" | "editor"), addedBy, addedAt, updatedBy, updatedAt; doc id = the
                                   lower-cased exact address. Written only by POST /api/access; read by every request
access_log/{auto}                  ts (server), actor, action ("add" | "update" | "remove"), email, role,
                                   previousRole — append-only, written with create() in the same transaction;
                                   advisor entries (advisor_add | advisor_extend | advisor_remove | advisor_signin |
                                   advisor_expired) add workspaceId, programs, terms, newestTermOnly, expiresAt and
                                   previousExpiresAt (ISO strings). advisor_expired: actor "system", one per grant,
                                   id expired_{sha256(email "\n" expiresAt)[:24]}, written by GET /api/me the first
                                   time the advisor signs in after the end date (create(), so two tabs write one).
                                   advisor_signin (2026-11-19): id
                                   signin_{sha256(email "\n" addedAt "\n" clock hour)[:24]}, create(), so two server
                                   instances write one an hour, and a grant removed and added again in the same hour
                                   gets its own entry.
                                   sessions_revoked (round 4b): reason, result, role/previousRole (+ workspaceId for
                                   an advisor), written with create() right AFTER the removal or downgrade commits
workspaces/{ws}/advisor_activity/{auto}  round 9 review: an advisor's own edit, revert or Ask change: the access_log row
                                   shape (advisor_edit | advisor_revert | advisor_ask_change), created in the
                                   version's own transaction; read ts desc, 200 per workspace
access/{email} (advisor)           role "advisor", name, programs, terms, newestTermOnly, workspaceId, expiresAt
                                   (Timestamp, required), note, addedBy/At, updatedBy/At, lastSignInAt, scopeChangedAt
                                   (round 4b: stamped on newest-term-only rows when a term of the workspace is created,
                                   archived or deleted, so their open tabs re-check)
terms/{t}/change_requests/{id}     ChangeRequest fields minus id; status pending → approved | rejected | withdrawn;
                                   id = a reversed millisecond clock (11 base-36 chars) + 18 random hex, so an
                                   equality query on `requester` returns newest first with no composite index
email_log/{auto}                   legacy, no longer written (2026-10-29); old rows stay readable and backed up on request
term_live/{termId}                 round 5: seq, at (server), headRunId, headVersionId, programs {<P>: n}, requests,
                                   seats (PR 4a.1: the workspace's room capacities changed), decisions (PR 4b-1:
                                   the term's room decisions changed);
                                   bumped (merge, increments) in the same transaction / batch as the write it reports
ask_prefs/{email}                  Historical defaultTermId, defaultProgram, intents {<template>: n}, updatedAt.
                                   The verified Firebase UID must match the document's uid for reads and Clear.
                                   Unattributed documents are hidden. Access removal also deletes the document.
user_prefs/{email}                 round 11: tourDoneVersion (number), tourDoneAt (server time), updatedBy (= the id);
                                   the walkthrough flag, read by the full GET /api/me (staff, 1 read) and written by
                                   POST /api/me/tour (1 merged write per person per version). Server only (the default
                                   deny; no rule names it); the App owner has one too (no access row). Deleted beside
                                   ask_prefs in the removal's own commit (store.ts, owner.ts, advisor-store.ts)
edit_rate/{email}                  round 5: the direct-edit quota (60 per hour), like ask_rate
advisor_download_rate/{email}      round 5: workbook downloads (30 per hour); a refused hit writes nothing
access/{email}.access / .download  round 5: advisor "edit" | "read" and download; staff download (missing = legacy)
terms/{t}/runs/{r}/versions/{v}.via  round 5: "advisor" | "ask" on direct edits (missing = staff)
terms/{t}/runs/{r}/versions/{v}.revertOf  round 5: on a revert of an older own change, the version it reverted
terms/{t}/runs/{r}/versions/{v}.plan      round 8: {id, request, intents} on a batch applied from Ask (via "ask"); the
                                   undo of one is a batch with via "ask" and revertOf = that version. "What Ask did"
                                   reads where("via", "==", "ask") limit 50 (one equality, no orderBy, no index)
terms/{t}/datasets/{d}.derived / .baseDatasetId   a dataset built for a run from the latest plus the course picks (never
                                   the term's latestDatasetId) and, round 8, the checked dataset it was built from
terms/{t}/datasets/{d}.inputs.students.programMap   round 8: the program-code picks confirmed on Upload (code → program)
archives/{id}.latest               true on the newest copy of a (workspace, term, program, kind), set when it is filed
                                   (the one before is un-flagged in the same transaction; old files flagged on first
                                   look); the advisor view's one-read workbook lookup (equality filters only). An
                                   advisor_{P}.xlsx copy is flagged only when it is a build's or an export's (source
                                   run/export) made from its run's head version for its own program (one run read:
                                   a missing run or a mismatch is a no, a read that fails is a yes on the labels; a
                                   manual or uploaded copy costs no read and is never flagged or served; a re-filing
                                   matched by inputHash re-flags its copy under the same gate). A flag left on a copy
                                   the rule never serves is dropped on the first advisor look that finds nothing
archives/{id}.versionId / .versionNumber   round 10 (F5): the version of runId a run output or a download was made
                                   from, as `POST /api/files` sent it (kept only with a runId, an id of letters and
                                   digits and a whole number from 1, both or neither; else null, as on uploads and on
                                   files filed before round 10). No extra read or write: the same doc write. The filed
                                   name says it too (`…-{kind}-r3v5-{YYYYMMDD-HHMMSS}.xlsx`, at most 180 characters), and
                                   the `workspace.file_filed` entry carries target.versionId and details.versionNumber
system/owner                       round 6: email, uid, googleSub, since, gen, transferId, previous {email, uid} | null,
                                   pendingEffectiveAt, pendingTo {email, uid} | null. Written only by src/lib/owner.ts
                                   (bootstrap, initiate, cancel, completion), scripts/owner-reset.mjs and the emulator
                                   seed; always replaced whole, never deleted. Rules: get by the owner's own uid only
system/owner_transfer              round 6: the latest transfer: id (128-bit random hex), status, from, to, ownerGen,
                                   alsoRemove, initiatedAt, effectiveAt, completedAt, cancelledAt, cancelledBy
system/bootstrap                   round 6: claimedAt, by {email, uid}: the tombstone that closes the bootstrap; never
                                   deleted by code
system/audit_head                  round 6: seq, hash, keyId, day (Eastern since round 6.1; Pacific in round 6),
                                   dayCount, dayActors {<uid>: {n, lastAuthTime, denied?}} (≤ 500 a day), deniedToday
system/audit_alert                 security T1.9: the owner's integrity alert: open, failureId (a hash of the problems),
                                   severity, failedAt, lastFailedAt, problems (a count), clearedAt, pinned (the next
                                   check resumes from the checkpoint, where the latest failure was found), mail
                                   {failureId, severity, state, at, attempts, sentAt, error}; no entry contents;
                                   server-only
system/audit_verify                round 6: seq, hash, at, by: the last clean integrity check (the next one resumes
                                   here). Round 6.1: + lastFullAt (when a walk from #1 last reached the head clean),
                                   full {seq, hash, startedAt} | null (such a walk in progress), keyId, sig (HMAC over
                                   the canonical JSON of the six others; a doc whose sig doesn't check is ignored)
audit_chain/{seq, 12 digits}       round 6: the activity log's entries (SECURITY.md "Every entry"); created only, in the
                                   transaction of the change they record; never updated, deleted or shown
app_settings/secrets               round 6 (built in this round): model {enc, iv, tag, fp, enabled, updatedAt, updatedBy};
                                   AES-256-GCM, SETTINGS_KEY (a legacy smtp field from before 2026-10-29 is ignored);
                                   2026-11-14: or model {enabled: false, updatedAt, updatedBy} alone, the switch Off
                                   with no key saved (the server's keys are not used)
terms/{t}.purge                    round 6 (built in this round): the permanent delete's running count {deleted, chunks,
                                   day, dayDeleted, by}
access_log sessions_revoked        round 6: reason also signed_out (Sign out everywhere) | ownership_transferred
access_log ownership_transfer_*    round 6.1: _started | _cancelled | _completed, created by src/lib/owner.ts in the
                                   transfer's own transaction: ts (server), actor (the owner's address | "system"),
                                   email (the recipient), role and previousRole null, transfer {from, to,
                                   effectiveAt, cancelledBy?, transferId}. No uid, no token
error_log/{fingerprint}            round 10 (F3): one kind of error (ErrorLogEntry minus id): kind ("server" | "client" |
                                   "engine"), route (a pattern: ids as [id], no query), status, name, message
                                   (scrubbed), frame (the top one, a code location), count, firstAt, lastAt, lastRef
                                   (the request id; server only), roles. id = 16 hex of sha256 over kind, route,
                                   status, name and the top 3 frames (a client error's: kind, route and name only;
                                   round 10 review). Never a body, a query, an address or student data. At most 1,000
                                   docs, shared out by kind (round 10 review: 700 server, 200 client, 100 engine); past
                                   its kind's share a new kind is counted on error_log/overflow_<kind> (overflow_server,
                                   overflow_client, overflow_engine). Written only by src/lib/error-log.ts; server-only
failure_log/{auto id}              2026-11-09: one failure, or a run of the same one (FailureEntry minus id and
                                   termName): at, lastAt, count, area, code, status, message (scrubbed), route (a pattern),
                                   ref (the request id), email (a staff user's; null for an advisor, someone without
                                   access, the platform operator and a database entry), domain (an advisor or someone
                                   without access: the address's domain only), role ("owner" | "co-owner" | "operator" |
                                   a staff role | "advisor" | "none" | "unknown" | "anyone" for a database entry),
                                   workspaceId, termId (both null without a role), recovered, resolved, resolvedAt, resolvedBy, fingerprint (16 hex over area,
                                   code, person and term). Never a body, a query, a token, a key or a student's
                                   details. Kept 90 days by the app's own prune (no TTL policy). At most
                                   5,000 docs (the oldest resolved, then the oldest, are pruned).
                                   Written only by src/lib/failure-log.ts; server-only
ask_budget/{workspace}_{day}       round 10 (F4): one workspace's Ask model calls on one Pacific day ("2026-10-27"):
                                   workspaceId, day, microUsd (settled + open reservations), reservations ({id:
                                   micro-USD held}, 0 once settled; round 2 H), calls, inFlight, inputTokens,
                                   outputTokens (each a FieldValue.increment, set with merge), inFlightAt (ISO, the
                                   last reservation), updatedAt. One transaction (1 read + 1 write) before each model call reserves the
                                   call and its largest possible cost, one transaction (1 read + 1 write) after it settles
                                   that reservation id to the answer's usage, never above what it holds;
                                   at most 5 calls in flight per workspace, a count whose inFlightAt is older than 3
                                   minutes reading as 0; a refusal is 1 read and nothing written. Written only by src/lib/ask-model.ts;
                                   server-only
```
None of the round 6 documents is readable by a browser except `system/owner` by its own owner; `audit_chain/*` and
every other `system/*` and `app_settings/*` document are denied to everyone.
Measured: 607 students → dataset 20 KB (4.5 KB gzipped), 3,035 assignments 113 KB (12.6 KB gzipped). No chunking.

## 5. Semantics

- **Run** = a line of work on one dataset. Engine runs and run restores each create a new run (older terms may also
  hold re-import applies and baseline imports), which becomes `term.headRunId`. "Superseded" is never stored: the UI shows it for
  `status === "draft" && run.id !== term.headRunId`. `test` runs show "Test".
- **Version** = immutable snapshot inside a run. Move, drop, lock, unlock, undo and version-restore each create a new
  version whose parent is the previous head. Nothing is overwritten or deleted.
- **Restore a version** (Versions panel): `kind "restore"` with `fromVersionId`; the versions in between stay
  visible and restorable (this also covers "redo").
- **Undo last change**: `kind "undo"`. Each version stores `undoTargetId`, computed at creation:
  v1 → `null`; move/drop/lock/unlock/restore → `parentVersionId`; undo of F → `F.undoTargetId`; a batch (an Ask
  Apply, or round 8 the undo of one) → `parentVersionId`, so Undo last change also takes back an Ask undo.
  So repeated Undo walks back one step at a time instead of toggling. The button is disabled when the head version's
  `undoTargetId` is null.
- **Restore a whole run** (History): `POST …/runs/{r}/restore` (§3). Used for older runs and to compare before locking.
- **Finalize**: `PATCH …/runs/{r} {status: "final", baseVersionId}` (§3). The term becomes `final`; after that every
  forWrite route answers 409, while reads, exports and audit POSTs keep working.
- **Practice**: a run on a dataset without exemptions; it can never be finalized and its exports are stamped PRACTICE.
- **New term**: created from a `<dialog>` on `/history`; copies programs, settings defaults, saved mappings and
  programs in scope from `copyFromTermId`. The Upload page sends `term.programs` as `fallback_programs` when no
  programs file is chosen.
- **Soft delete**: `PATCH /terms/{t} {status: "deleted", confirmName}`; the term disappears from every route (404),
  except a super admin's `GET /api/terms?deleted=1`, `GET /api/terms/{t}` and `GET …/audit`.

## 6. Rules

**Write paths and their gates (2026-11-05, the AI-layer audit).** Parth's rule: the deterministic engine does the bulk
work; Ask only verifies and makes small legal tweaks inside the same guardrails (cores, exemptions, capacity, the
Monday-to-Thursday rule with Friday allowed, minis), so every change an Ask answer can lead to is checked at the
server exactly as a hand edit is, whatever the model said. The Ask route itself (`POST /api/assistant/ask`) writes
nothing: it answers, or returns a plan, a `roomPlan` or an `undo` offer the person applies with one click, and the
model never applies anything. In the table: **Mon–Thu** = `final-check.newConflicts` on the saved state inside the
transaction (a Friday overlap is allowed; two sections in different minis at one clock time are no clash; a clash the
base already held is not new; the refusal names the real alternates, `alternates.alternatesFor`, never "Save anyway");
**seats** = `capacity.pushedOverCapacity` against the planning target, `min(room seats, section max)` (`over-max.ts seatSide`: a hand edit past the target asks for a confirmation; only Build seats up to the room on its own), saved only
for the section keys the body's `confirmOverCapacity` list names (`capacity.confirmedKeysOf`: a bare `true` confirms
nothing). A room the saved rows fill past its seats is its own question since 2026-11-20 (§0): the plan's Apply and
the plan's undo answer 400 `{code: "over_room", pushed}` until `confirmOverRoom` names each room with its numbers; a
single apply, an advisor's edit and an approval are refused with no question. **re-derived** = the server recomputes from the stored intents or its own state and refuses what differs.

| Write path | Caller → server call | Role / term | Mon–Thu | Seats | Validity (re-derived at the server) | Recorded |
|---|---|---|---|---|---|---|
| Ask plan applied (the staff drawer's Apply) | `POST …/runs/{r}/versions {kind: "batch", via: "ask", plan, actions, confirmOverCapacity?}` → `store.createVersion` | editor+ with edit rights, a member of the term's workspace, term open, never the FINAL run, `baseVersionId` = the run's head (409 STALE) | 400 with the clash and the alternates | 400 `{code: "over_capacity", pushed}` unless every pushed key is in the list | `edits.askApplyOpts`: a well-formed plan record (400); `expandAskIntents` again on the base version: the same plan id and `actions` some of its rows, whole (400 `ASK_PLAN_MISMATCH`); `applyAssistantActions`: a student of the run, a section of the term and of the course, an `add` without a section only for a course with sections or a program's core, a `drop` only for a pair in the plan | the version's `via: "ask"`, `plan`, `changes[]`; chain `schedule.batch` with the plan; audit `ask_change_applied` plus one event per row (`overCapacityConfirmed` in meta) |
| Ask single apply (one row at a time) | `POST /api/terms/{t}/changes {student, course, to, reason, baseVersionId}` → `edits.staffAskApply` → `applyCheckedChange` | editor+, term open (409 on final or archived), the Ask edit rate (429) | `advisor-scope.checkChangeRequest` refuses a clash (409); `createVersion` checks the saved state again | `checkChangeRequest` refuses a full section (409); no confirmation exists on this path | a student of the run (400); per-student STALE (409 naming who moved them); a section of the course or of an alternative the engine allows | version `via: "ask"`; audit `ask_change_applied`; chain `schedule.ask_applied` |
| Ask undo (the card's Undo, "What Ask did") | `POST /api/terms/{t}/changes/revert {versionId, confirmOverCapacity?}` → `edits.undoAskVersion` → `createVersion` with `preparedBatch` | editor+, term open, the head run only (404 / 409) | every returning row is checked against the student's week now (left as "clashes with … now"); `createVersion` checks the final state again | 409 `{code: "over_capacity", pushed}` unless every pushed key is in the list; `createVersion` runs the same reader on the same keys | only a version with `via: "ask"` and rows; a row changed since is left, naming who | version `kind: "batch"`, `via: "ask"`, `revertOf`; audit `ask_change_undone`; chain `schedule.ask_undone` |
| Ask room edit ("set HBH 1006 to 40 seats") | `PATCH /api/terms/{t}/rooms {rooms: [{room, seats, expect}], via: "ask"}` → `rooms-store.setRoomCaps` | admin+ with edit rights (the Rooms page's own gate); the capacities are the workspace's, so the term's status does not gate them | n/a | n/a: the next Build reads the new seats (the target is `min(room seats, max)`; a full section is raised to the room) | each room's name and seats as one room's save checks them; `expect` skips a room whose saved value moved | chain `settings.room_capacity` and audit `room_capacity_changed`, both `via: "ask"` |
| Advisor Ask Auto apply | `POST /api/advisor/terms/{t}/changes {student, course, to, reason, baseVersionId, via: "ask"}` → `advisor-store.advisorEdit` → `applyCheckedChange` | an advisor with Can edit, a student of her programs (403), term open | `checkChangeRequest` (409), then `createVersion` | `checkChangeRequest` refuses a full section (409) | a section of the course or of an alternative the engine allows; per-student STALE | version `via: "ask"`; audit `ask_change_applied`; the advisor activity row in the same transaction |
| Advisor change request accepted | `POST /api/terms/{t}/requests {id, action: "approve", expectFrom?}` → `advisor-store.decideChangeRequest` → `applyCheckedChange` | editor+ (an admin of the workspace on a FINAL term); the request still pending | re-checked on the HEAD at approval (409 "Can't apply this request now: … clashes with …"), however it stood when filed | re-checked on the head (409 "… is full …") | `expectFrom` against the head's section (409 naming who moved it) | an ordinary version (or `amendsFinal`); audit `change_approved`; chain `request.decided` |
| A requirement dropped or added back through Ask | the `drop` / `add` rows of the first path (`drop_requirement`, `add_requirement` intents) | as the first path | as the first path (an `add` into a section is a placement) | as the first path | `drop`: the (student, course) pair must be in the plan; `add`: a course with sections or a program's core and a student of the run; an `add` into a section: a section of that course with a seat and no clash | the row's own kind on the version and in the audit (`drop` / `add`) |
| Advisor Ask question | `POST /api/advisor/terms/{t}/ask` | — | — | — | — | writes nothing but `advisor_asked` |

Not gates of Ask's own: `restore` and `undo` (`kind: "undo"`, Review's Undo last change) copy an earlier version
whose conflicts and seats were decided when it was saved (a room they would fill past its seats is asked about,
2026-11-20); `lock` / `unlock` change no row. The Python `apply_move`'s
`confirm_over_capacity: boolean` and `confirm_over_room: boolean` are the engine's own switches and write nothing; the save they precede is the
`POST …/versions` row above. `src/lib/ask-gates.test.mjs` runs every row of this table against the real route
handlers, with adversarial plans (a section that doesn't exist, a student outside the term, a Friday-overlap "fix", a
move into a clash, a forged plan id).

- **Concurrency.** Run creation (`POST …/runs`, `POST …/restore`) checks `term.headRunId === baseRunId` and, for
  `POST …/runs` when `source.runId === baseRunId`, that run's `headVersionId === source.versionId`; version
  creation and finalize check `run.headVersionId === baseVersionId`, inside `db.runTransaction`. A mismatch → 409
  "Someone changed this run; reload." The client always sends the id it rendered from. Round 8: `POST …/runs` with
  `kind: "engine"` also checks that `datasetId` is the term's latest upload or derived from it (`baseDatasetId`), else
  409 "A newer dataset was saved for this term since this page loaded. Reload, then build again."; the clients refresh
  the term and build once more from the newest dataset.
- **Data-mode gate.** `dataMode` is set at creation and never changes. Round 6: `real` is no longer gated by an env
  flag (`REAL_DATA_APPROVED` is gone; `realDataApproved()` is always true). `POST …/datasets`, `…/runs`,
  `…/versions`, `…/restore` refuse (403), for bodies that carry Andrew IDs, when `dataMode === "anonymized"` and any
  ID fails `^s[0-9a-f]{7}$`. `POST …/datasets` in a synthetic term also refuses
  (403) any student or exemption ID that fails `^x[0-9a-f]{8}$` (the `synth.py` shape; 9 characters, which no real
  Andrew ID has), so a real sheet can't be stored under a SYNTHETIC label; runs and versions are already limited to
  the dataset's students. The term secret is at least 16 characters (browser and `privacy.anonymize_frame`).
  Browser pseudonymization (anonymized terms) matches
  `privacy.pseudonym`: `"s" + hex(HMAC-SHA256(key = utf8(secret), msg = utf8(id.trim().toLowerCase())))[0:7]`,
  secret typed by the user and kept in memory only. The pages mark only what isn't real student data: synthetic
  `DEMO DATA`, test `TEST DATA`; real and anonymized terms show no mark (files: `SYNTHETIC DEMO DATA` / `TEST DATA`
  on the Cover sheet, none for real).
- **Assignment validation** (Next, `POST …/runs` and move/drop/lock/unlock versions): an array of
  `[string, string, string, boolean]`, JSON ≤ 200,000 bytes, `(andrewId, course)` unique, every `andrewId` a student
  of the run's dataset, every `sectionKey` a section of the dataset whose course equals `course`; `unplaced` an array
  of `[string, string, string]` whose `andrewId` is a student of the dataset; no student in two sections that meet at
  the same time (a port of `metrics.hard_conflicts`: the minis overlap, `F` = both, and two meetings share a day
  and overlap) → 400 "The schedule has N time conflict(s)"; `reason` ≤ 500 chars and required for
  move/drop/lock/unlock.
- **No composite indexes.** Every query is one single-field `orderBy` on one subcollection (runs by `number` desc,
  versions by `number` asc, optionally `where number > n` on the same field, datasets by `uploadedAt` desc, `audit`
  and `audit_client` by `ts` in pages of 500). Terms
  are fetched whole and filtered in code. Audit filtering is done in the browser on fetched rows, which keeps Andrew
  IDs out of query strings. A future filter+orderBy query must add an entry to `firestore.indexes.json` and deploy it before merging.
- **Advisor scope (brief 4).** Every advisor-reachable route (`/api/advisor/…`, `/api/me`) cuts its answer to the
  advisor's programs and granted live terms on the server; anything else is 403 (404 for an unknown term). Student
  ids travel in POST bodies (`targets`, `requests`); the file route carries a program code only. The Firestore rules
  let a browser get only its own access row and (round 5) `term_live/{t}` while its row is active
  (`npm run test:rules`). `advisor_view` is written at most once per advisor, term and hour (per server instance) and for each
  workbook download; `advisor_signin` at most once per advisor and hour. Tests: `src/lib/advisor-routes.test.mjs`
  calls the real route handlers against an in-memory Firestore and checks every staff route against an advisor.
- **No PII in URLs or logs.** A selected student lives in the URL hash (`/review#mzk48`) or component state, never in
  a query string or path; access emails travel in JSON bodies only. Engine and Next log the exception type and stack frames only, never the message
  (round 10: the error log, `error_log/`, keeps a scrubbed message with no quoted text, address or token with a digit;
  2026-11-09: the owner's failure log, `failure_log/`, keeps the same plus a staff user's address, never an advisor's or a student's). Denied
  sign-ins (`GET /api/me` only) write `audit_signin/{hmac(email)[:16]}_{date}` with `create()` (one per address per
  day, however many Firebase accounts it has; no raw or plain-hashed email).
- **App owner (round 6).** The owner is the caller whose token uid, email and Google id match `system/owner` (verified,
  Google provider), read only when there is no access row. One pending transfer at a time; it takes effect at exactly
  `effectiveAt` (initiate + 48 h, server time) and completes in one idempotent transaction on the next request;
  during the window the recipient's row can't be changed by anyone (409). Nothing deletes `system/owner`; it is only
  replaced whole (guard tests). Fresh sign-in (`auth_time` ≤ 5 min, 401 `reauth_required`) for initiate, the secrets
  writes and the permanent delete; never for cancel.
- **The activity log (round 6).** Every business write and every file the server hands out has a chain entry in the
  same transaction or before the response (the route matrix test records it per route and person). `appendAudit` is
  called once per transaction, after its reads and before its writes; a failed append fails the action (429 past a
  daily cap, 503 otherwise) and nothing is committed. Refused requests write nothing. The only best-effort entry is
  the post-commit `auth.sessions_revoked`. Round 8: every write runs in a transaction that, when Firestore answers ABORTED past the SDK's own five
  attempts, is run again up to 3 more rounds after `80·2^i + random(0..120)` ms (i = 0..2: 80–200, 160–280, 320–440 ms)
  before 503 `"The database was busy, so nothing was changed. Please try again."` (`installContentionRetry` in
  `src/lib/firebaseAdmin.ts`, one wrapper on `Firestore.prototype.runTransaction` next to `installQuotaFailFast`,
  installed once on first use, never twice even across module reloads; each round is a fresh transaction that
  re-reads and asks the SDK for at most 2 attempts of its own; the whole retry gives up after 12 s; a failed round
  commits nothing; nothing is logged per round). The daily-quota 503, the activity record's 429 / 503 and every 4xx
  pass through unchanged. The engine's own appends (`scheduler/audit_chain.py append_entry`, an export's or a school
  bundle's entry) get the same 3 rounds, backoff, 2 attempts per round and 12 s bound around the Python
  transactional helper before `CHAIN_WRITE_FAILED`. The browser sends its Node chain-touching calls (`uploadFile`, `reportFilingFailure`,
  `postAudit`) one at a time per tab (`api.ts` `queued`); the run-output filings' engine exports run one at a time
  after a build, so they never race each other.
- **Audit actions.** Server-stamped: `term_created` (meta `{name, dataMode, copyFromTermId}`), `term_archived`,
  `term_deleted` (`{name}`), `dataset_uploaded` (`{datasetId, created, files: {kind: filename}, rows: {kind: n},
  mappingNames: {kind: name}, droppedColumns: {kind: string[]}}`), `mapping_saved` (`{name, kind}`), `run_created`
  (`{kind, number, programs, practice, timingMs, acknowledgedWarnings, source,
  diffCounts, reimport, overRoomKept?, overRoomCount?}`: since 2026-11-20 the rooms an engine run left past their
  seats because the office's own placements fill them, each "<room label> <students>/<seats>"), `move`/`drop`/`lock`/`unlock` (top-level student, course, from, to, reason; meta
  `{versionNumber, diffCounts, locksChanged, unplacedAdded, locksRestored?: {student, course, locked}[]}`, all
  server-computed, `locksRestored` only when a pair went back to its version-1 section, #118), `undo` (`{versionNumber,
  diffCounts, locksChanged, fromVersionId}`), `run_finalized` (`{number, versionId, replaced, overRoomConfirmed?, overRoomCount?}`: the rooms accepted past their seats at Mark final, each "<room label> <students>/<seats>"), `run_unfinalized` (`{number, wasFinalizedBy, wasFinalizedAt}`),
  `run_labelled` (`{label}`), `choices_synced` (`{count, kept, dropped, reopened, retired, at}`), `choice_set` (`{itemId,
  program, courses, pick, scope, previous, override: true, previousRetired?: true}`; 2026-11-21: a row without
  `override` was saved under the retired "which default" question), `choice_undone` (`{itemId, program, courses, pick,
  retired?: true}`: `retired` when the pick cleared was such a one); a `move`/`add`/`swap`/`override`/`batch` that went over a section
  max also carries `overCapacityConfirmed: ["95-891 A 31/30", …]` in meta,
  `restore` (`{scope, fromRunId?, fromVersionId}`), advisor events `advisor_view` (`{programs, students}` or
  `{file, program}`), `advisor_asked` (`{question, answer, refused, source, programs}`, both cut to at most 300 / 500
  UTF-16 units before a character, never inside one: round 8), `change_requested` / `change_withdrawn` / `change_approved` / `change_rejected` (top-level student,
  course, from, to; meta `{requestId, program, kind?, toCourse?, requester?, requesterReason?}`; the decision note is
  the event's `reason`), round 5 `advisor_edit` / `advisor_edit_reverted` / `ask_change_applied` /
  `ask_change_undone` (top-level student, course, from, to, reason; meta as for a move, plus `program` on an advisor's edit and
  `revertOf` / `revertOfNumber` on a revert). Round 8: a batch applied from Ask records its summary event as
  `ask_change_applied` (meta as a batch's, with the plan's citations when sent) and the undo of one as
  `ask_change_undone` (meta `revertOf`, `revertOfNumber`, `kind: "batch"`); the chain entry of the apply is
  `schedule.batch` with `plan {id, request}`, of the undo `schedule.ask_undone`.
  Client-asserted (`audit_client`): `export` (`{file}`), `copy_ids`
  (`{sectionKey}`), `acknowledge` (`{item}`), `mark_sent` (`{program}`). Top-level collection only: `audit_signin`.
  Events never carry gender.

## 7. Who calls what

| Step | Calls |
|---|---|
| Sign in | Firebase Google popup → `GET /api/me`; `role === null` → denied screen showing the user's own address |
| Walkthrough (round 11) | `GET /api/me` answers `tourDone: false` → AppProvider opens the seven-step dialog once (this tab's latch, reset on sign-out) → any close → `POST /api/me/tour` once per tab; Help › Take the tour on any staff page reopens it with no call |
| Boot (`(app)/layout.tsx`) | if session `termId` is empty: `GET /api/terms` → first `open` term → set `termId`, `runId = term.headRunId`, `versionId = headRun.headVersionId` |
| Upload | browser drops PII columns (CSV) and optionally pseudonymizes → engine `validate {files, mapping?, fixes?, fallbackPrograms?}` (again after each mapping change or fix) → optional `POST …/mappings` → "Continue": `POST …/datasets {dataset, importReport, inputs}`; keep the result in `memory.validate`; acknowledged warnings in session `ackWarnings` |
| Run | dataset = `memory.validate?.dataset` ?? `GET …/datasets/{term.latestDatasetId}`; base = `GET …/runs/{headRunId}/versions/{headVersionId}` (or none) → engine `schedule` → `POST …/runs {kind: "engine", baseRunId: term.headRunId, source: base ref, …}` → set `runId`, `versionId`; round 8: a 409 "A newer dataset was saved…" → `GET /api/terms/{t}` → the newest dataset and head run → build once more |
| Results / Review / Grid load | `GET …/runs/{r}` → `GET …/datasets/{run.datasetId}` → `GET …/versions/{v}` → engine `report {dataset, assignments, unplaced, settings: run.settings}`; Review also `GET …/versions` once per run, then after each new head version only `GET …/versions?after=<n>`; the student history is `POST …/audit/scoped {student}` for the selected student (PR Q; about 2 reads plus one per event of theirs), held per student in the tab and read again only when a version the held answer hasn't seen touched that student or no one in particular |
| Move / drop | engine `preview_move` → engine `apply_move {to, lock}` → `POST …/versions {kind: "move" \| "drop", baseVersionId, reason, assignments, unplaced, summary, change}` |
| Lock / unlock | `POST …/versions {kind: "lock" \| "unlock", baseVersionId, reason, change: {student, course}}` (Next flips the flag) |
| Undo | `POST …/versions {kind: "undo", baseVersionId}` |
| Restore a version | `POST …/versions {kind: "restore", fromVersionId, baseVersionId, reason?}` |
| Export | engine `export` without `file` → pre-flight; each download: engine `export {file}` → save → `POST …/audit {action: "export", file}`; copy IDs → `POST …/audit copy_ids`; acknowledge → `POST …/audit acknowledge`; mark sent → `POST …/audit mark_sent`; Mark final → `PATCH …/runs/{r} {status: "final", baseVersionId}`. The School master for an `anonymized` term needs the term secret in this tab (the field above its button; checked against `term.secretVerifier` when set) or the button is off; a secret an older build kept in localStorage is copied into the tab on first use and left on the device, never deleted or swept (the sign-out sweep clears sessionStorage only; residual: legacy copies remain on the device); no Firestore effect |
| Dashboard / Results / Exports events (PR Q) | Dashboard: `GET …/audit/scoped?runs=<head>[,<files run>]&recent=6&today=1`, then on a live change `GET …/audit?since=<newest event's ts>`; its runs' part is held in the tab (`run-events.ts`; 2026-11-19: only while that read is still the page's own); 2026-11-19: `GET …/audit/scoped?today=1` again once the New York day the count was read for is over (on window focus, when the tab is shown again, each minute while shown). Results (`runs=<run>`) and Exports (`runs=<run>,<files run>`) read the scoped events once per tab, then only `GET …/audit?since=<asOf>` on every page and version change (3 reads when nothing is new; a run not held, a `truncated` answer, or, 2026-11-19, runs the tab no longer holds when the answer arrives read the scoped events again); Exports' status reload after the message panel reads its two runs scoped again |
| History | `GET /api/terms`, `GET …/runs`; compare → `GET …/compare?a=&b=`; restore → `POST …/runs/{r}/restore {baseRunId}`; audit → `GET …/audit` (Excel built in the browser + audit `export audit.xlsx`) |
| New term / archive / delete (admin) | `POST /api/terms` · `PATCH /api/terms/{t}` |
| Access (superadmin) | `GET /api/access`; add / change role / promote / demote / remove → `POST /api/access {action, email, role?, name?}` (round 10: adding or promoting a super admin with `confirm: true`; the operator's add with an optional `workspaceId`) |
| Advisors tab (admin; round 10) | `GET /api/access/advisors`; add / extend / permissions / remove → `POST /api/access/advisors {action, email, …}`; Copy invite text builds the invite words in the browser (no send, 2026-10-29); the queue → `GET /api/access/advisors/requests`, decide → `POST /api/terms/{t}/requests` |
| Monitor (the platform operator, round 10) | `GET /api/monitor/summary`, `GET /api/monitor/events?types=&limit=`, `GET /api/monitor/errors`, `GET /api/monitor/platform?part=gcp` and `?part=vercel`, all on Refresh |
| Live updates (round 5) | listener on `term_live/{t}` → staff `GET /api/terms/{t}/live?run&version&since` · advisor `GET /api/advisor/terms/{t}?live=1&run&version&since` (1.5 s coalescing, held while the tab is hidden) |
| Advisor direct edit (round 5) | cell → `POST …/advisor/terms/{t}/targets` → Save → `POST …/advisor/terms/{t}/changes`; My changes → `GET …/changes`, Revert → `POST …/changes/revert` |
| Ask Auto (round 5, advisors) | advisor `POST …/advisor/terms/{t}/ask {question, auto: true}` → Apply one proposal → the edit route (`via: "ask"`) → Undo → the revert route |
| Ask (staff, the header Ask button) | `POST /api/assistant/ask {request, termId, runId, versionId, plan?}` → one plan → Apply: `POST …/versions {kind: "batch", baseVersionId, reason, actions, confirmOverCapacity?, citations?, via: "ask", plan: {id, request, intents}}` → Undo: `POST …/versions {kind: "undo", baseVersionId}`; a follow-up sends `plan: {id, intents}` back. Round 8, undo later (the card's Undo, "What Ask did", Review › Versions, History › Versions): `POST …/changes/revert {versionId, confirmOverCapacity?}` (the over-the-max 409 names the keys as `pushed`; exactly those go back); "What Ask did": `GET …/changes?history=1`. Room edits (2026-11-05): "set HBH 1002 to 40 seats" → `roomPlan` → Apply: `PATCH /api/terms/{t}/rooms {rooms: [{room, seats, expect}], via: "ask"}` → Undo: the same with the saved values back; a room on file removed ("remove room HBH 1004", row `onFile`) → Apply: `PATCH …/rooms {room, remove: true}`, no Undo |
| Advisor sign-in | `GET /api/me` → `role: "advisor"` → `/advisor`; `GET /api/advisor`; each term `GET /api/advisor/terms/{t}`; `role: null` + `advisorExpiredAt` → the "access ended" screen; `advisorRemovedAt` → "removed on <date>"; open tab: listener on `access/{own email}` → `GET /api/me?lite=1&changed=1` (2026-11-19; the end-date timer and the 5-minute check send the plain `?lite=1`) |
| Advisor change request | `POST …/advisor/terms/{t}/targets {student, course}` → pick a section and a reason → `POST …/advisor/terms/{t}/requests` |
| Advisor requests waiting (dashboard) | `GET /api/terms/{t}/requests` → Approve / Reject → `POST /api/terms/{t}/requests {id, action, note?, expectFrom}` |
| Program files to send (brief 4; no send since 2026-10-29) | To/CC per program → `GET/PATCH /api/settings/program-recipients`; the preview's sign-in line → `POST /api/access/advisors/check {emails, program, termId}` per program; Download zip + message and Open in my email are built in the browser; Mark as sent → the `mark_sent` client event |
| Settings › Ownership (round 6) | `GET /api/owner/transfer`; Transfer → Google `reauthenticateWithPopup` → `POST /api/owner/transfer {action: "initiate", …}` (a 401 `reauth_required` → re-authenticate, retry once); Cancel → `POST … {action: "cancel", id}`; the countdown from `effectiveAt` and `/api/me`'s `serverNow` |
| The owner's open tab (round 6, built in this round) | listener on `system/owner` (a change or a permission error) → `GET /api/me?lite=1&changed=1` (2026-11-19: the server reads the access row itself); a one-shot timer at `effectiveAt` + 1 s → `GET /api/me?lite=1`; either → the lock screen on `ownership_transferred` |
| Settings › System (round 6) | `GET /api/owner/system`; Check now → `POST /api/owner/audit/verify` (again while `more`) |
| Model key (round 6, built in this round) | `GET /api/settings/secrets`; save / switch / remove → Google re-auth → `POST /api/settings/secrets` (kind `model` only since 2026-10-29) |
| Delete permanently (round 6, built in this round) | History › Deleted terms → Google re-auth → `POST /api/terms/{t}/purge {confirmName}` until `done` |
| Sign out everywhere (round 6, built in this round) | Access row → confirm → `POST /api/access/signout {email}` |
