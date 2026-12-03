# Heinz Program Scheduler: how it works

The scheduler builds first-semester core schedules for every incoming student in minutes instead of two weeks. It
never creates a time conflict, fills the sections of a course in proportion to their maxes, and gives you the files you need for S3 (the Student Services Suite) and for
advisors.

Open **https://cmu-scheduler-pi.vercel.app**, choose **Sign in with Google**, and use the `.edu` address you were
added with on the Access page. If the app has not appeared 8 seconds after a good sign-in, the button comes back with
"Taking longer than usual… reload this page." and a **Reload** button. After 60 minutes with no typing, clicking or
scrolling in any scheduler tab (advisor pages too), the app signs you out; 2 minutes before, a box asks "Are you still
there?" and **Stay signed in** keeps you in. Students cannot sign in, even with `@andrew.cmu.edu`. If someone needs access, ask a
super admin or the App owner to add them on the Access page first; a workspace invite alone is not enough. The hosted
app runs on the team’s Firebase/Vercel project (`cmu-scheduler`); nothing is written back to S3, Slate, or HCIS.

The first time you sign in, a short walkthrough opens: seven steps (what the app does, the order Upload → Build →
Review → Export, starting a term, the four school files and Convert, where problems show up, advisors, where to get
help) with **Back**, **Next** and **Done**; **Skip the tour** or Esc closes it. Once closed it stays closed on every
browser you use. Every page has a **Help** button beside its title; open it and press **Take the tour** to see the
walkthrough again. Advisors never see it.

## Starting a new term (incoming students)

On the dashboard, press **Start a new term** (or the same button on History), fill in the form and press **Create term
and open Upload**. That creates the term and takes you to **Upload**; the button uploads nothing itself. Then convert or
upload school files, add exemptions, and press **Build schedule**. You do not need to dig through settings
first. The form starts at the next term from today's date (in October, the coming Spring). **Copy programs and
settings from** is set to the newest term before it that isn't a test term (a test term is never picked for you, though
you can choose one); **Nothing: start empty** is a choice you make on purpose. The copy takes that term's programs,
advisor addresses, settings defaults, saved column mappings, its course choices (A or B) with the override picks made
there (a pick saved under the old "which default" question no longer applies, so it is not copied), and
the exempt-rule answers for either-or courses (the courses do not change term to term);
it copies no files, runs or schedules. Round 10: the copy also takes that
term's unit targets and its To/CC addresses per program (shown on Export before you paste the message); Build says
"Copied from <term>" under the unit targets until one is changed, and Export's **Program files to send** says the
To/CC were copied until one is changed there. **Also copy the section maxes set on the Rooms page** copies those too,
off unless ticked, since section letters can change between terms. For the current term the form says "Create the term,
then on Upload drop the four school workbooks and press Build schedule."

The dashboard's own **Build schedule** shows what it is doing ("Checking data…", "Building schedule…", "Filing
outputs…"), with no seconds counter and a still-working note after 45 seconds. While the engine works, a **Stop**
sits beside the status line (on Upload and Build settings too): it stops waiting, keeps no run, and the toast reads "Stopped. No run was saved." The uploaded files stay. A build that runs out of its
own time limit keeps the best schedule so far and says so; if it stopped while still placing, that version can't be
marked final until the rest is placed or the build runs again. If someone saved a newer upload since
the page loaded, Build refreshes the term and builds once from the newest dataset, with a toast "Newer upload found". The
dashboard's **Sections over the max** figure and its before-you-export checklist use the same rule as Results and Ask:
a section past its own max counts once, a room past its seats counts once however many sections share it at that time
(never once per section; a room over only because one class in it is over its own max is that class's count), and a
section with no max on file is never over.

## The steps

1. **Upload.** The page reads top to bottom in three panels, then an Advanced fold:
   - **1 · Your school files:** drop Conflict Sheets, Curriculum map, Room capacity, and Master sheet, or press
     **Import from Google Drive** (when it is set up) and pick the four files there: a Google Sheet comes in as an Excel
     workbook with every tab, so there is nothing to download first. **Build
     schedule** converts them for you; press **Convert only** to review what they say first. OR / multi-course
     curriculum cells become “exactly one of these” placement groups (never all required at once). Conflict-sheet
     notes such as “avoid 94-700 B1 if in 90-707” stay as soft preferences. A class listed as TBA is kept as a class with
     no set time, with a warning. Whether a build places students in it is the term's answer to one question (see
     **Classes with no set time (TBA)** under Build).
     A missing Andrew ID is an error (never invented).
   - **2 · What the files say:** the convert summary, the term check, the programs found (led by "6 of 12 programs have
     students in this file; no students for: …"), the program-code picks, the
     course choices, and the convert warnings grouped by type with counts (unknown section, unmapped program code,
     EXEMPT with no tab, missing over/under, messy room rows). One line says how many exemptions the Master sheet's
     EXEMPT cells and tabs gave; results that aren't in the Master go under **Add exam results that aren't in the
     Master yet** (one course, a list of Andrew IDs). Without any exemptions, the run can't be marked final: you can
     still build, then add them and build again before a final export. A rebuild keeps the rows already locked, so
     after adding exemptions check Review for a student who still holds a course they no longer need. Decided course
     choices that reach no student fold into one line ("14 choices affect no students").
   - **3 · Check and build:** the errors and warnings the check found, then the one **Build schedule** button (**Open
     Build settings** is the quieter path).
   - **Notes about classes no program uses.** Once the check has read the files, panels 2 and 3 show the notes about
     classes your programs use and fold the rest behind one closed line, "12 more notes are about classes no program
     uses". A class your programs use is one on a program's curriculum or either-or set, one a Master sheet cell places
     a student into, or one a student of the term holds. Only four kinds of note can fold: a class listed as TBA, a
     class with -1 units, a room not on the room sheet and a class with no meeting time. A note that names a student
     or a tab row, an error, a room past its seats and a note of the run always show. Open the closed line to read
     the folded notes. Build still acknowledges every note, and the counts saved with the files do not change.
   - **Advanced: the converted tables and column mapping** holds the four table slots the convert fills (course
     sections, students, program requirements, exemptions) and the column mapping for each; already-converted files
     can be dropped there directly. Unit targets come from a "Core units: N" line in the Curriculum map or from Build
     settings; advisor emails are set on Build settings.
   - **What Upload checks for you:**
     - **The right file in the right slot.** Each slot knows its workbook by its tabs and headers. A workbook whose
       tabs name another slot asks before it is kept: "This looks like the Conflict Sheets workbook (tabs: …). Choose
       it in the Conflict Sheets slot, or keep it here anyway." A wrong workbook that gets through is one error naming
       the slot and the tabs it found ("Master sheet: no Students tab found (looked for a tab named Students or
       Student; tabs: …). Is this the right workbook for this slot?"). Tabs the office hid are never read and are
       listed. A password-protected file or an old `.xls` is refused: "This file is password-protected or an old .xls.
       Remove the password or save it as .xlsx." A rejected replacement keeps the file that was there ("Kept the
       previous file: …"); an accepted one says "Replaced … with …". The four workbooks together must stay under 4.3 MB
       as sent (the engine takes at most 4.4 MB); past that the message names the two largest, so you can save them
       with fewer tabs or as values only.
     - **A changed workbook clears the convert.** Choose a different file (or remove one) and the converted tables are
       emptied; Build converts again before it builds, so a replaced workbook never builds from the old data. While a
       convert, a build or a save runs, the file buttons, Remove and the drop targets wait; a convert whose workbook
       changed anyway is not used ("A school workbook changed during the convert, so its result was not used. Press
       Build schedule or Convert only again."). A table file with several tabs is read from the tab named for its slot
       (a tab named exactly "Students" first, then one with the slot's word in its name such as "Student list", then a
       looser hint such as "Roster"), else the first, with a note saying which tabs were not read. A CSV that is not UTF-8 is read as Windows-1252 (Excel's usual CSV encoding) with a note
       under "Read with a note": check accented names, or save the file as CSV UTF-8 to be sure.
     - **Program codes must be confirmed.** The notice "Program codes · n confirmed · m need you" lists every code: one
       the files name exactly is applied as it is; a short or unknown code (MS, MS-DC, MS3) waits for your pick
       ("Guessed: MSPPM (confirm)" or "Map this code…"). Nothing is dropped or invented. Build stops until every such
       code has a pick ("2 program codes need your pick: MS, MS3. Confirm them under What the files say, then press Build
       schedule again."); the picks are kept for this term, applied after every convert and saved with the dataset.
     - **Rows without a program** are never guessed. When a convert would leave Master sheet rows out for having no
       program, a box asks first: "3 students have no program" lists them by row and Andrew ID ("Row 7: test0004";
       five at most, then "and 2 more") and offers **Build without them** or **Fix the Master sheet first**. Build
       without them leaves those rows out of this schedule; Upload remembers that answer for these files until one of
       them changes (or you open another term or sign out). Fix the Master sheet first keeps Build off with "3 students
       have no program on the Master sheet. Fill it in, save the file and choose it again." The convert's line names
       the ID ("master sheet row 7: test0004 has no program / track; row left out") and is kept with the saved upload, so Results lists it (also for a run built after the course picks).
       A blank-ID row on a Test term names the row only. An Andrew ID typed as an address keeps the part before the @,
       with one count.
     - **The courses tab wins.** When the Conflict Sheets give a section another time on the same days, the courses
       tab's time is used and the warning names both times. A courses-tab row repeated exactly is one meeting. A
       section the sheets list as TBA (no meeting time) has no set time. Whether a build places students in it is the
       term's answer to the TBA question (see Build). Students the Master sheet puts in one are listed under "Section
       keys listed as TBA (no meeting time)", apart from keys missing on the courses tab.
     - **The limit is the smaller of the max and the room (round 9).** A section's limit is the smaller of its
       Maximum Enrollment and its room's seats; when only one is known, that one ("95-703 A has no Maximum
       Enrollment; using the room's 63 seats"). A room smaller than the max is named: "Room HBH 1006 seats 38 but
       90-819 A has max 40: the room's 38 seats are the limit." A max typed as 0 is flagged; the room's seats stay
       the limit there (a limit of 0 would mean no max), so take a closed section off the courses tab. A room
       capacity changed on the **Rooms** page wins over the room sheet's. Round 10: Convert names it only when the
       files say another number, in a notice under **2 · What the files say**: "HBH 1006: the room sheet says 38, your saved
       capacity is 30; kept 30." An admin's **Use the sheet's 38** clears the saved capacity (for every term of the
       workspace, as on the Rooms page), and the next build uses the sheet's number; editors read the notice only.
       The notice belongs to that Convert: after a reload the same rooms are listed with the convert's warnings in that panel,
       and the Rooms page clears a saved capacity.
     - **A year check.** Term words found in the files are compared with the term: "The Curriculum map says Fall 2025;
       this term is Fall 2026." File names are read too, written with underscores, hyphens, short codes or the year
       first (`Master_Spring2025`, `SP25 Master`, `Fall25`, `2025 Spring`). When a workbook's file name names another
       term, Build schedule asks once: "The Master sheet file name says Spring 2025; this term is Fall 2026. Build
       anyway?", with **Build anyway** or **Go back**. The notice under What the files say stays either way, and a term
       word inside a sheet (a Curriculum map banner) stays a notice only.
     - **The Master sheet's section letters** are kept as locked placements on the first build (the office's own
       placements). The switch under the Master card, **Keep the section letters already in the Master sheet as locked
       placements**, is on by default; switch it off (**Re-section them instead**) for a fresh build. A letter for a
       course the student no longer needs is not kept: the student is exempt from it, or an exam placement or your
       course-choice pick names another option (with "Either: fill by seats", the first letter of the choice is kept).
       The run's warnings say how many were kept, how many named a section not on the courses tab (TBA or missing; left
       to the engine), how many were for students not in this dataset, how many were not kept because the student no
       longer needs that course, and which letters were left to the scheduler because two of a student's letters met at
       once. The build toast ends "· n kept from the Master sheet". The letters are saved with the checked dataset
       (2026-11-06), so it does not matter which button starts the first build: Build schedule here, the Dashboard's
       Build and the Build page (Open Build settings, or 02 Build in the sidebar, with **Keep locked assignments** on)
       all lock them and ask the same question when two of a student's letters clash; the Build page's Policies panel
       says so ("The 3,709 section cells read from the Master sheet's Students tab will be locked on this first
       build"), and switching Keep locked assignments off there ignores them, like Re-section them instead. A rebuild
       keeps the current schedule's own locks and never re-reads the letters.
     - **Section letters that clash.** A time conflict is never built or saved, so there is no "Save anyway". When two
       of a student's Master letters meet at once Monday to Thursday (a Friday overlap, or mini 1 and mini 2 at the
       same clock, is no clash), Build asks first, in a table by pattern: the letter that is easier to move is **left
       to the scheduler** (it goes into a section that fits the student's week), the other **stays locked**, and each
       student's line names the sections of the course that fit their week ("Sections of 95-703 that fit this
       student's week: A → B (same days, different time)") or that none does ("No other section of 95-703 fits this
       student's week; move one of the clashing courses instead."): those students go to needs attention unless the
       scheduler can move another of their courses to make room. **Build** goes on; **Back** builds nothing. The
       run's warnings say what was left to the scheduler, and a needs-attention row from a released letter says which
       letter clashed with which and lists the sections that fit, or says that no other section fits ("No other section
       of 95-703 fits this student's week.", with no advice after it since round 8). The warning that counts these rows
       says how many of each kind there are ("2 with the sections that fit named, 1 with no other section that fits the
       student's week"). A row the scheduler never tried in another section is counted on a line of its own ("1
       released placement was not tried in another section and is in needs attention: the files give the student
       another course of the same requirement, which the build did not place"; round 9). Two kinds of row list no sections, and that warning leaves them out: a released letter that
       comes back as "requirement not met" (2026-11-22; see Questions about the exemptions sheet below) says which
       letter clashed with which and then only what the build knows; and so does one of a course Review would refuse
       the student whatever the section (a course they are exempt from, or another course of a cell they already have a
       course of; round 8). A released letter is asked for as a course of its own, also an elective the files do not
       require (round 8: it was neither placed nor listed before): the scheduler puts it in another section that fits,
       or it is listed. When the files give the student a preferred course for the same requirement, the scheduler
       tries it first. If it cannot place that course, it tries another eligible section of the original course with
       a free seat. If no section fits, the issue stays in Needs Attention. A rebuild treats two
       clashing locks of the current schedule the same way. Only students of the programs being built are released:
       two clashing letters of a student in a program the build does not schedule stop the build, and the message
       names that program (give it a core list so it is built too, or change one of the two letters).
     - **Build schedule** converts if needed, runs every program that has students and cores, then opens Results.
       While it works the status line shows the stage, with no seconds counter ("Converting the school files", then
       Checking the program codes, Checking the course choices, Checking the files, Saving the checked data, Building
       the schedule, Saving the run, Filing the outputs), with a still-working note after 45 seconds. When the files
       differ from the saved dataset you are asked once, with both sides' counts ("Saved: 600 students · 120 sections
       · 11 programs → New: 598 · 120 · 11. Existing runs are kept."); the same files again ask nothing. After a
       reload the files chosen before are gone: the banner says so, and you choose them again to build. If someone
       saved a newer upload while the page was open, Build takes the newest one and says "A newer dataset was saved;
       building from it." The Master sheet letters read on this page are not kept for that other upload, and the note
       says so. Any Build or Convert problem is one notice under Check and build, with Dismiss. When Build is off,
       the Build button says why when you hover it, and the line next to it says the same ("2 program codes need
       your pick under What the files say.", "Answer the questions about the exemptions sheet in the panel above.",
       "This term is closed. Start a new term from History to build a schedule."); an undecided either-or cell is not a
       reason: it takes the first course by default. When Build is on, the line says what it will do
       ("Ready — Build schedule converts the school workbooks first.").
     - **Open Build settings** (the quieter path to the Build page) saves the checked files just as Build does, so it
       waits for the same things: program codes without a pick, a convert that failed or is out of date, a question
       about the exemptions sheet, and an override pick still saving.
   - **The tables themselves:** course sections (Tableau or Student Services Suite file), the accepted-student list,
     program core courses, and exemption results; a program-settings file is still read when one is dropped.
   The Students tab needs Andrew ID, a **Name** column (full name) or older Last + First columns, and the track code.
   Names are checked, then removed — they are never stored or logged. A Name cell written "Last, First" is read as
   "First Last". A track code the files name exactly (`MISMBI`) is applied; a guessed or unknown one waits for your
   pick before Build (above), and no code is ever dropped. The tool shows how it
   read each column; fix anything it asks about, such as a section with a TBA time.
   **If the files say “course A or course B”** (an OR cell on the Curriculum map, or an OR block on the Conflict
   Sheets whose courses the program's curriculum lists), a student with no exemption, no placement and no preference
   takes the **first course listed in the cell** by default (2026-11-20): the build runs without asking you to pick a
   default, so there is no "which default" question any more. The panel still lets you **override** a program if you
   want a different course: pick one, or **Use … for all** to give everyone with the same choice the same answer,
   **Either: fill by seats** (each student to the option with the most free seats; the build may later move a student
   to another option when a required course fits no other way), or **Neither** when no option has sections this term
   (those students then go under Needs attention). A pick applies to students in that program who have no exam
   placement or exemption for it; each option shows the seats left and how many students a pick affects, and a pick
   that needs more seats than are left asks you first. Overrides are
   saved per term, kept across re-uploads (you are told how many were kept, dropped or no longer apply; one that no
   longer applies is built as if nothing was picked until you pick again), copied with a
   term, and can be undone; both Build buttons and Open Build settings wait while an override saves ("Saving your
   picks…"). An override never touches a student with an exemption or a placement for that choice. On a choice found
   only on the Conflict Sheets, for a program whose curriculum lists none of its courses, an override lists every
   course of the choice for the program (as Either and Neither do), so it still reaches only the students it may.
   Without an override, such a choice adds no course for that program; when the curriculum lists one of its courses,
   students take that one. The panel says so on the choice ("MAM's curriculum lists none of these courses, so this
   choice adds no course for MAM unless you pick"), and its title counts such choices apart ("14 either-or courses
   take the first course by default; 2 more have no default"), so "first course" is said only where a build gives it.
   To make one a requirement, add the cell to the Curriculum map or make a pick. A Master Sheet replacement can
   also satisfy an undecided either-or requirement when the student is placed in the replacement course. If the
   replacement cannot be placed, the build still tries the either-or default and lists the replacement in
   **Needs attention**. Export lists students who already hold two courses of one requirement for you to confirm.
   If one program's block on the Curriculum map lists the same courses twice in two orders
   ("Python 2 or DFP (90-819; 95-888)" and, further down, "DFP or Python 2 (95-888;
   90-819)"), it is still one requirement, in the order listed first, and Upload shows a note, **Either-or
   requirement listed twice**, naming the program and both cells (2026-11-22). List it once on the map, in the order
   you mean, and convert again. Data uploaded before that may still hold the cell twice: a build reads it once, in
   the order listed first, so the repeat alone adds no second course. When the other listing
   has a pick of yours that the first does not, or a different answer about students exempt in it, the warning names
   it and says it is not read: pick or answer again for the requirement as listed first, or convert the files again.
   When a build asks about students exempt in it and your answer was saved for the listing it leaves out, the question
   and the Build page's Policies say that answer was for another listing of the requirement, which a build does not
   read (round 6; they said the Curriculum map had changed).
   Two programs may order the same courses differently; each keeps its own order. AIM
   and AIM-16 are the exception: the tool reads each one's block for both programs, so when the AIM block and the
   AIM-16 block order a cell differently, both programs take the order of the block listed first, and the note is
   shown for each of them. The note counts one line per program and repeated cell, so a cell under a heading for
   both programs counts once for AIM and once for AIM-16. An OR block on the Conflict Sheets that
   shares courses with a program's own Curriculum map cell but lists others too is not used for that program, and is
   not offered as an override for it: the map cell is the requirement, and Upload's notes say which block was left out.
   When you leave the Curriculum map slot empty because its core lists are already on file, the choices that map gave
   stay too: they are listed as "Curriculum map on file", your earlier overrides still apply, and each option's seats and
   availability come from this term's sections. Dropping a Curriculum map replaces them, as it replaces the cores.
   **Picks from the old "which default" question** (2026-11-21). Before the first course became the default, Upload
   made you pick a default for each of these choices before any build. Those picks are no longer applied: each such
   choice is built as if nothing was picked, which is its first course for a cell of the curriculum, and the panel says
   so on the choice ("Your earlier pick (…) was saved under the old "which default" question and is no longer
   applied"), with a note above the list. A choice found only on the Conflict Sheets says instead what its students
   take now: the one course the program's curriculum lists, or no course when it lists none. To use one again, pick it again
   on the choice: that pick is an override and applies. **Clear the old picks** removes the notes; it changes nothing a
   build uses. A new term copied from this one takes only the overrides.
   **Questions about the exemptions sheet** (2026-11-20). The build uses a student's exemption or placement only when
   the Master sheet is clear. A cell that starts with Exempt, Exempted, Waived or Waiver means the student is exempt
   from the course the tab names, read as whatever course number it gives ("exempt from 90-711" is an exemption, never
   a placement into 90-711). A cell that names another course of the same either-or cell is an exemption from the
   course it names: "Exempt from 90-707" on the 90711 exemptions tab is an exemption from 90-707. A course number or a
   section such as 90711 A places the student in that course. For a
   SINGLE-course requirement, exempt means no course, and nothing is asked. For a MULTI-course either-or cell (such as
   Statistics (90-707; 90-711; 90-777)), what the exemption means is an answer you give once for that program and that
   cell: **All of them** (the student takes no course from the requirement) or **Just the named course** (they skip
   the course the exemption names and move to one of the others, spread evenly; with the preferences switch on, a
   student's preferred course among them is used first; neither ever takes the one seat another student needs). If
   that course also belongs to another either-or cell of the program with no decision (two Python cells that share
   95-888), it meets that cell too, and the student is not given the other cell's first course on top. When the build
   cannot place the student in that course (it is full, or it meets a class they cannot move), they get the other
   cell's first course instead (90-819 here) and stay listed under Needs attention for the course they still need
   (95-888); if neither can be placed, they are listed for both. The build places one of the two, not both. A student
   exempt from the first course of both cells needs 95-888 for each: the build asks for it once, and when it cannot be
   placed the student appears once under Needs attention, not twice. When a program's either-or cells share courses,
   a build can end with one cell that has no course, for example a third cell that no course meets without being a
   second course of another cell. The build adds no course there. It lists the student under Needs attention with a
   line that says "requirement not met" (2026-11-22). The line starts with those words, unless Build left a clashing
   Master letter or locked row of that course to the scheduler: then the clash comes first ("90-713 A from the Master
   sheet clashed with 94-700 A (...) and was not kept;") and the words follow it. The line states facts only: the
   courses the student still needs, that the build added none, and what is known about why, when something is. That
   can be: which of those courses are alternatives to a course the student already takes, so that adding one would be
   a second course of one requirement; which locked row was left to the scheduler for a clash and not placed again;
   which course was not tried because the build stopped at its time limit; that the build gives only the first course
   of a requirement nothing is decided for; which course has no section the build may fill. Each student's line keeps
   all of these words, also when the words for several students under one course are not the same. Needs attention
   shows students on one such line only when every word of their lines is the same, so a line is true of every student
   under it. The line does not say what to do. It lists no sections to try, also when it starts with a clash, and no
   fix is suggested in that table. The post-build check may offer an eligible section for you to review and apply.
   You can also make a change in Review. Review reads the student's week, the seats and every
   course they hold, and says why when it cannot save the change. A line that starts "already has an alternative"
   says a course was not added because the student holds another course of its cell. It ends with "To switch, drop H
   and add K in Review." only when Review would take that switch for the student as the build leaves them, and
   otherwise with its facts; the line for a locked row the room limit took out ("taken out of a full room") never
   says what to do (2026-11-22, round 7). Such a line about a letter left to the scheduler ("the files give this
   student X in the same requirement") always names a course the student has at the end of the build (round 8): when
   the build did not place X, the line is the "requirement not met" line of that requirement, or names the course of
   the cell the student does have, or gives the letter's own sections. When the only lines under the courses of a requirement the student has no
   course for are such lines about another cell, or such a letter's "requirement not met" line about another
   requirement, that requirement gets a "requirement not met" line of its own. When you save a change for a student in Review, or
   an advisor's change is applied or reverted, their lines are brought up to date at once (2026-11-22): a line for a
   requirement the student now has a course for goes, also when you met it with another course of the cell; a line
   that says the student already has a section or course they no longer have goes ("already has an alternative:
   90-703 A ... is already placed (locked)" once you drop 90-703 or move it to another section), and so does such a
   line that is still true when it is under a course of a requirement the student has no course for, or when Review
   would refuse the switch it names (round 7); a line that names, as what blocks its course, a section the student
   no longer has goes ("A blocked by 90-705 B" once you swap 90-705 B for another course; round 7), and so does a line
   from a released letter whose locked row it clashed with the student no longer has (round 8), and a line that calls
   a section free ("section B is free now") once that section meets the student's week Monday to Thursday or has no
   seat (round 9); a line for a course no requirement of the student needs, such as an elective the office locked,
   never goes with a change: when its words are no longer true it says what the build would say for that course now
   (round 8). In Review it reads the sections as the build does with the term's answer to the TBA question (round 9);
   an advisor's change, applied or reverted, still counts a class with no set time among the sections it names. The
   sentence after a
   released letter's line, the sections that fit, is read again on the week the change leaves (round 8); a "requirement not met" line that is no longer true goes (it says the student still needs a
   requirement they now have a course for, or names a course as taken that they no longer take); and so does any
   other line for a requirement they have no course for, under a course Review refuses them now (one they are exempt
   from, or a second course of one requirement), except a line the time limit left. No line's suggested fix offers a
   course Review refuses (2026-11-22, round 6). Then every requirement the student still has no course for is listed.
   When the change leaves one with no course, for example the course you dropped or the other cell when a switch
   drops a course two cells shared, it gets its own "requirement not met" line ("… and had no course for it when a
   change was saved."), with no fix suggested, whatever the change was (a drop, a move, an add, a switch or a swap),
   unless the student already has another line under one of its courses, such as the build's line about a seat, a
   clash, a cell marked "neither", a course with no sections or the time limit. That line lists it instead, in the
   build's words (a line that names a section you have just dropped as what blocks its course is gone by then). Lines
   about other students' sections or seat counts are not read again, so another student's change can leave them out
   of date. A student has one
   line per course, so in the rare case where every course of a requirement already has a line for another
   requirement, those lines stand for it. No course is added for the student, and no other student's lines
   change. Mark final then finds nothing missing for that student. Changes
   saved together from a list (Ask's Apply, the check's suggestion, Review's room fix or its swap with another
   student, Results' drop) bring a line up to date only when they made it untrue (round 9): such a line goes as above
   (a line for a course no requirement needs is rewritten instead), and a requirement it listed gets its own
   "requirement not met" line when no other line lists it. A true line stays as it is, and a requirement the list
   leaves with no course and no line gets none: whether it should is an open question, since an Ask drop may mean to
   drop a requirement. The question
   names the real courses, for example "MSISPM students marked exempt from 90-707 in the requirement (90-707; 90-711;
   90-777): exempt from all three, or just 90-707?". When students of one cell are exempt from different courses, each
   course is named. A program with several such cells (MS-DA has Economics, Policy & Politics and Python 2 or DFP) gets one
   question per cell, and each cell keeps its own answer. The build asks on the Build page / Upload / the Dashboard
   only for a cell that has a student marked exempt from one of its courses and no answer yet. The answer is tied to
   the cell's exact list of courses: it is kept for the term and the next while the cell is unchanged, and if the
   Curriculum map adds, removes or reorders a course in the cell, the old answer no longer applies and the build asks
   again. Every answer is shown and changeable on the Build page under 2. Policies, one control per program and cell.
   **Exemptions read** on Upload shows how each exemption was read and how the build applies it under that cell's
   answer. Anything the reader cannot settle is a question under **Questions about the exemptions sheet** (above
   Exemptions read). It has three groups:
   - **Cells we could not read.** The cell names two courses, says "see note" or "pending", has a question mark, or the
     student is on an exemptions tab with a blank cell. Each row names the student, the tab and the row, and says why.
     Pick one answer: exempt, takes one of the courses, or not on the sheet (the build treats the student as not
     listed). **Treat all N as not on the sheet** answers every such row at once. For a requirement of several courses
     the exempt answer names the course it marks ("Exempt from 90-707"), and a note says the Build page's answer for
     that cell decides the rest. For a student whose program lists one course of the requirement (MS-DA and HCA list
     90-777 of Statistics) it reads "Exempt from Statistics" with no note: it means no course from the requirement, and
     nothing is asked on the Build page.
   - **Two tabs or two rows disagree.** The Students tab and an exemptions tab (or two tabs, or two rows of one tab)
     give one student different results for one requirement. No tab or row wins on its own: the build uses neither
     until you choose. **Use the Students tab for all N** answers every row between the same two tabs.
   A group with more than 10 questions is folded by tab and reason ("90711 exemptions: 110 cells. The student is
   listed on this tab, but the cell is blank."). Open a fold to answer its rows.
   - **The Curriculum map lists one course, the sheet another.** For example 19 MS-DA students have a 90-711 placement
     on the Master sheet while the MS-DA Curriculum map lists 90-777 only. One question per program and course, with
     two answers: they take the placed course instead, or they take the listed course and the placements are not used.
   Build schedule stays off until every question has an answer ("Answer the questions about the exemptions sheet in
   the panel above."). Your answers are kept for the term, kept across re-uploads while the cells stay the same (a
   changed cell is asked again), copied with a term, and can be undone. The cell's text is shown only right after a
   convert; after a reload the row names the tab and the row, so open the Master sheet to see the cell. Mark final
   waits for every answer too. Below the panel, **Placements the build does not use** lists Master placements into a
   course the student's program does not list at all; the Master's cells are kept as written.
2. **Build.** **All programs in this file** is the default (every program that has students and core courses). Skip
   notes are plain English (`MSPPM: 0 students in this file`). The hardest courses go first (for example Intro to AI).
   Sections of a course fill in proportion to their maxes (a section with twice the max takes twice the students, even
   when its room is smaller than the max; a section with no max counts as the course's average max or its room, whichever
   is smaller), a section fills to its max first (its Maximum Enrollment, or the room's seats
   when they are fewer; sections sharing a room are counted together against its seats). When more students need a
   course than its sections and rooms have seats, the extra students are listed under **Needs attention** with every full section named
   ("no seat: every section of 94-804 is full — A1 full (40 / 40); B1 full (40 / 40)"), so you can raise a max or add
   a section and build again. Students, Review and Results' Needs attention show that line worked out again from the
   seats and placements as they are now ("A1 full now: 50 / 40 (HBH 1202 has 45 seats)"), so a room lowered on the
   Rooms page or a later move never leaves an old number on screen; when it can't be, the build's words are shown with
   "(at build, Run #N)" after them. A row of Needs attention that holds several students shows the course's line only
   (which sections are full and which have seats); when one of them can't take a section with seats because it clashes
   with their other classes, that is said on that student's own line ("A2 clashes with 95-703 A"). Once a section's
   max is full, Build still seats a student who has no seat under a max
   anywhere up to the **room's seats**, never past the room (and never into the seats another class in that room may
   still need); those rows count as over the max, and the run's notes list the sections it did that in and, for a
   student still without a seat, say what bound each section (the room full, the room no bigger than the max, a
   meeting's room unknown, or the room's other classes). The build never seats a student past a room's seats: the Build
   page's old policy **Allow seats over the max**, which did, is gone (2026-11-10); a student with no seat left is
   listed under Needs attention with the full rooms named. Minis stay balanced (2 + 2, not 3 + 1), and very long days are avoided: a student is moved
   to another section of the same course when that shortens a long day without unbalancing the course. The order
   (2026-11-09): the build adds nobody to a room at or past its seats first, then sections as even as possible, then the max
   as the planning target. Every build evens each course out until the section most over its share and the one most
   under are at most 2 seats apart (never 40 / 2); placements locked from the Master sheet never move, so a course they
   alone keep uneven stays so and says so. When a course has more students than its maxes hold (the Master sheet's own
   placements can do that), the extra students are still shared by max, but each section only up to its room's seats.
   Evenness comes before a conflict-sheet "avoid if" note and before a Friday overlap (Parth, 2026-11-10): those only
   decide which student moves, and every student moved against one is named in the run's notes and in the section
   report. A section with no meeting time (DNM or TBA, such as 93-861 A) takes its share by its max like any other
   section when the term places students in classes with no set time: it has no room to fill and no time to clash.
   When the term said no, it takes nobody new and is left out of its course's split. The Build page's **Even section sizes** priority now only
   ranks where each student is first placed; **Stay under the section max** orders the move suggestions past a max. A room you take off the rooms on file, or whose seats you change on the Rooms page, counts that way
   at the next build: a class is never moved into it past what you set.
   **Classes with no set time (TBA)** (2026-11-20). Before a build, the app asks one question when the build has a
   class with no set time: "Place students in classes with no set time?" It names those classes. It asks on the Build
   page, and when you press Build schedule on Upload or on the Dashboard.
   - **Yes, place students:** students are placed in them, as before.
   - **No, leave them out:** the build places nobody new in them. A placement already there stays: the Master
     sheet's own, one a person locked, or one of a student outside the build. Needs attention lists each required
     class left out, one line per class: "93-861 has no set time this term, and this build does not place students
     in classes with no time". The suggested fix is "Place the student by hand in Review if they should take it."
     The run's notes say which classes were left out and how many students each. In Review the move preview still
     lists such a class, with the note "No set time. This build did not place students here. You can still pick it."
   - **Back** builds nothing.
   The answer is kept for the term. You can change it on the Build page under **2. Policies**, in the row **Place
   students in classes with no set time (TBA)**. Until the term answers, the app asks first. A build that cannot ask leaves those classes
   out and lists each required one under Needs attention, so the build never adds a new student to a class with no set
   time until you answer yes. A new term
   asks again: its answer is not copied from another term. A build whose classes all have a set time asks nothing.
   **Students' preferred courses** (2026-11-20). A Master sheet tab whose name contains "preference" lists a
   student's preferred course (90-707) or section (90-707 A), one row per student per requirement. Upload shows a
   **Preferences** panel after Convert: how many were read, how many can be used, and each row that is not used with
   the reason. An exemption or an exam placement always stands, and so does your answer on Upload. A tab whose columns
   cannot be read is named there with what it needs. After a reload the panel shows only the count on file; convert
   again to see the rows. The build uses preferences only when the Build page's **2. Policies** switch **Use students'
   preferred courses when nothing else decides** is on. It is off until the rule is confirmed, and a new term starts
   with it off. When it is on, a preference picks the course of an either-or requirement only for a student with no
   exemption, no placement, no answer on Upload and no locked row in it, and the program's pick no longer reaches that
   student. For a student moved off a course they are exempt from (**Just the named course**), the build tries their
   preferred course first while it has a seat, never the course they are exempt from; when it is full, or no section
   fits their week, they take another course of the requirement, and the rest are spread evenly. Every such preference
   is tried before the students with no preference are spread, so a student with no preference never takes the last
   seat of a course another student prefers. A preference is never used where it would take the one seat another
   student needs (one whose other courses are full, or whose seats are held for students the Master placed): that
   student keeps it, and the student who prefers it takes another course of the requirement. Such a preference is
   kept at Convert even though the student is marked exempt: Upload counts it as usable only under that answer, and
   under **All of them** it is not used. A preferred section is used when it has a seat,
   fits the student's week and keeps the sections even. It never overrides a lock, a room, a TBA answer or a Z section. Review shows each preference under the student's
   program line, with what happened to it. With the switch on, the check after a build also sees each preference the
   build could not meet and may suggest moving the student into that section; its automatic move never takes a student
   out of a section they prefer.
   **Z sections** (2026-11-20). A section whose letter starts with Z (Z, Z1, Z2, ZA) is a Z section. The build never
   places a student in one, never moves a student into one, and never suggests one. Only the letter decides: a remote
   section with another letter is an ordinary section. You can still put a student in a Z section by hand in Review.
   The move preview lists it with the note "Z section. The scheduler does not place students here. You can still pick
   it." It is never the best fit. A placement already in a Z section stays (the Master sheet's own, one a person
   locked, or one of a student outside the build), and the run's notes name each one: "2 students are in Z sections,
   kept as placed: …". A required class whose only sections are Z sections goes to Needs attention, one line per
   class: "95-898 has only Z sections this term (Z1), and the scheduler does not place students in Z sections". The
   suggested fix is "Place the student in the Z section by hand in Review if they should take it." A Z section has no
   share of its course in the section report. Its Why says "Z section: the scheduler does not place students here."
   **A room already past its seats** (the Master sheet's own placements in one room at one moment, more than it holds):
   nothing moves on its own. The Build page checks the rooms first and lists what it recommends, worked out for you:
   "Move 95-796 D1's MW 9:30AM-10:50AM (Mini 1) meeting from HBH 1206 to HBH A301 (150 seats): 96 students meet in HBH
   1206 then … and it has 60 seats" (the move that brings the room back within its seats first, then the class that
   needs fewer seats, the smallest room that fits). The button then reads **Accept recommendations and build**: your
   click saves them as room decisions and builds. When the click first asks what an exemption in an either-or
   requirement means, your answer is saved and the rooms are checked again before anything is accepted; if they come
   out differently, nothing is accepted or built yet and the new recommendations are listed above Build. The same
   happens when such an answer was saved since the page checked the rooms (in another tab, or by a colleague under 2.
   Policies), and saving a core-unit target on the Build page checks the rooms again at once. Only that
   meeting's room changes; the time, every student's section
   and every locked placement stay, and the run's files and pages show the new room. A decision stays with the term
   for the next builds; if the files change that meeting, or the room no longer fits, the Build page says "no longer
   matches the files" or "no longer fits; decide again" and the build leaves it out; **Revoke** beside it takes it out
   (with any decision that depends on it) and the rooms are checked again. Editors may accept. **Build schedule** on
   Upload or the Dashboard checks the rooms the same way first: with a recommendation open it builds nothing and opens
   the Build page, where your one click accepts and builds. If the rooms can't be checked, Build stays off until
   **Retry** works.
   **The build keeps the Master sheet's placements and confirmed saves past a room** (the owner, 2026-11-20). Past a
   room's seats a build keeps only two kinds of placement: the Master sheet's own, and a row a person saved with that
   room confirmed. Any other locked placement in such a room moves to another section of the course with space, never
   past a room and never into a Monday to Thursday clash, and stays locked there. If none fits, Needs attention lists
   it with the reason. The build never adds a new student past a room. When the kept placements fill a room past its
   seats and no room fits (Set B's HBH A301 on Friday 11:00 in Mini 1: 163 students in 150 seats, all from the Master
   sheet), the room is shown as **OVER ROOM** with how far over it is. You see it in the run's notes ("1 room holds
   more students than it has seats … HBH A301, F 11:00AM-12:20PM (Mini 1): 163 students in 150 seats, 13 over …"), in
   Results under Section capacity, on the Dashboard and on Export. **Mark final** asks about it. A placement the build
   moved or left is in the run's "Fire limit:" note. The ones moved are in Results under **Moved by the fire limit**,
   and the ones left are in **Needs attention** with the reason. To keep a student
   in a full room, place them by hand and confirm the room. A room confirmed before this change was saved has no
   record of its rows, so the next build may move them.
   To bring a room back to its seats, do one of these: accept a room recommendation on the Build page, move the class
   to a larger room on the Rooms page, unlock some placements in Students and build again, or move students to
   another section by hand. No setting makes a build take the Master sheet's placements out of a room. A placement
   you saved past a room's seats with the room confirmed is kept by the next build only while it is locked there. The
   move panel keeps it locked for you.
   A student moved with "Move N students to another section with
   space" on the room row is saved locked there, so the next build keeps the move (a default until Parth decides).
   Without the exemptions
   file the run is a **practice run**: fine for trying things, but it can't be final.
3. **Review.** See the results, anyone the tool couldn't place and why, each student's week, and a printable
   timetable grid. Results and Students have a Program picker (students / placed / needs attention); the Class calendar has its own
   program, course and section filters, with the calendar first. Its cheat sheet downloads for every program too: the
   button reads **Cheat sheet · all programs (XLSX)** (every section) or, with a program picked, **Cheat sheet · BIDA
   (XLSX)** (that program's core courses). With no program picked, the Class calendar draws the classes your programs
   use, with a muted line "40 more classes on the Master sheet are not used by any program." Tick **Show every
   class** to draw them all; this browser remembers it. The seats on each class still count every class in its room.
   Click a
   student to open their schedule. Move a student to another section; the tool warns you before a conflict. A section
   that shares its room and time with another is full when the two together are (the seat count ends ", shared with 95-752 A"),
   and a move past a room's seats asks first (changed 2026-11-20). The panel shows the room and its numbers before you
   save: "HBH 1002 would have 4 students at the same moment and it has 3 seats, 1 over (95-703 A)." Tick **Yes, go
   past this room's seats** to save. That tick is apart from the one for a section's max. The placement stays locked,
   so the next build keeps it. The room shows as OVER ROOM, and Mark final asks about it. A move past the section's
   own max but inside its room is saved once you confirm it. A student takes one course of one requirement (changed
   2026-11-20). When they already take 90-711 and you add 90-707, the course list says "90-707 (switch from 90-711)"
   and the panel starts with **Also drop** set to 90-711: "Switch: this drops 90-711 A and adds 90-707." Keep 90-711
   and the save stays off, with the reason and a **Switch instead** button. Ask does the same: "add 90-707 back"
   for that student is skipped, and Ask tells you the swap to ask for instead. Give a
   short reason, and lock the change so later runs keep it. The **Students** button at the top of Results opens the
   Students page. On Results, **Max section spread** is, for the worst course, how many seats separate the section most
   over its share from the one most under (hover the label). It is green at 2 or less, on Results, the
   Dashboard and History alike. Since 2026-11-20 it is measured without Z sections (and without classes with no set
   time when the term said no to them). History does not compare it with a run saved before 2026-11-20, which
   measured it another way. A spread saved before then has a faint "old measure" beside it in History's tables, in the
   Dashboard's Previous years and under the Dashboard's own Max section spread, and is never coloured. Build again to
   get the new figure. A course above 2 is marked Uneven in **Section balance** (hover it for why) and says why in the section
   report's Why column: set by the Master sheet's rows, the low section's room full at that time, every student who
   could move has a Monday-to-Thursday class then, no single move evens it out, or the build reached its time limit before balancing finished.
   The run's notes count them ("30 courses uneven, all explained"). When it is above 2, the tile also says what is in the worst course's section furthest
   above its share, for example "· in A1: 11 locked rows, 10 seats taken before this run" (locked rows are the Master
   sheet's kept letters and every placement changed by hand or with Ask). That is information to look into, not the
   reason for the spread, and it never changes the colour; a green tile has no such note.
   **Section balance** and **Section capacity** list the classes your programs use, and always a class whose room is
   past its seats. A muted line says how many more there are, and **Show every class** lists them all (each list
   remembers its own switch on this browser). The counts at the top of Section capacity still count every section,
   and a shown section still counts the hidden classes that share its room. The **Warnings** panel shows the notes about
   classes your programs use and folds the upload's notes about the rest behind one closed line with a count. The
   run's own notes, the room lines and the over-the-max lines always show. Files uploaded before 2026-11-20 fold
   nothing until they are uploaded again.
   In **Section balance** a course more than 2 seats off is marked
   Uneven, the black tick is the section
   max (its Maximum Enrollment, or the room when the sheet has none) and **Over max** marks a section past it. **Sections
   over the max** counts sections sharing a room and time together. The exports show a "track (as uploaded)" column
   when the Master sheet's code was mapped to another program.
   Round 9: the pages show no run or version numbers, lock counts or input versions up front; each page keeps them
   behind a **Details** toggle (on Results, under How this schedule was made). "Draft" is said once, on Export, and a
   Test term keeps its TEST DATA stamp. A run that is not the working draft still says so next to the title on
   Results, Students and the Class calendar (**Final**, **Test run** or **Older run**); an older run offers **Open the
   current schedule**, and a printed Class calendar keeps DRAFT or FINAL, as the files do. In **Section capacity** the Course filter lists "code · title": type part of
   a code or a title, or pick one. A "*" marks a section counted together with another that meets in the same room
   at the same time (the Why column names it). On the Dashboard a program with no students in the run says **Not in
   this run**, and Previous years shows each term as Final or Draft.
   **The check after a build (2026-11-20).** Right after a build saves, Review results runs a short check on its own
   (an editor, an open term, the working run). The rules have placed everyone; the check only looks for small fixes
   to what they could not settle, and suggests at most 5. Each one names the student, the section and what it fixes,
   for example "Move Ada Lovelace (x00000001) in 95-703 from 95-703 A to 95-703 B." with "95-703 is more even (gap 6
   to 2)". Every suggestion has already passed the same checks as a change you make by hand. Together they make
   nothing else worse (each one is measured with the ones above it already made).
   After your own fresh build, the check can apply one verified move for an unlocked student. The course, its title,
   the timetable, the units and the mini stay the same. The destination needs confirmed open seats, and the move must
   improve a measured result without widening the largest section gap. It is saved like a change from Ask
   (2026-11-25): it is in History and in Ask's "What Ask did", the student stays unlocked, and any editor can undo it,
   with the same questions a hand change asks (a room past its seats). The check only suggests, and moves nothing on
   its own, when this year offers fewer sections of a course than last year's final schedule, when it could not make
   that comparison, or when there were more staff questions than it could read. Review shows what changed and offers
   **Undo** and **Check again**. Any other suggestions were made for the version before that
   move, so they are cleared, and Review says how many there were (2026-11-23). **Check again** checks the new
   version and makes new suggestions for it. When the check suggests changes:
   - Press **Apply N changes**. They go in all together, never some of them, since each was measured with the
     others. They are saved as one version, with the same questions a hand change asks (a room
     past its seats, a Master-sheet placement). **Undo** takes them all back; the change is also in History and in
     Ask's "What Ask did".
   - Press **Check this schedule** (or **Check again**) to run it again at any time.
   When the check cannot run (no model key, today's model budget or your hourly Ask limit used up, the schedule
   engine not answering, the model busy or unreachable), the page says which and the build stays as it is. The check never moves a locked row, never uses a Z section, and never uses a
   class with no set time when you answered no to the TBA question. The model it asks sees no names or Andrew IDs.
4. **Files.** Every convert and every run is auto-saved under **Files → year → program** (school-wide files under
   “All programs” or “Shared inputs”). No extra save button. While a build's files are still being filed, Build,
   Results and Files say so and follow them as each one lands; a file that could not be stored, or a filing that did
   not finish (the page was closed or reloaded mid-way), is listed under Files with why, with **File this run's
   outputs now** (files exactly the missing ones from the stored run) and, for a gap that will never be re-filed, a
   **Dismiss** (editors and above; on the activity record). The gaps are grouped by term, and a term with more than
   one has **Dismiss all for this term** (for example, the old test terms built on previews). Download one file, a program zip, or a year zip. The
   Files page has a Term filter, and History › **Documents** lists one term's files with a place to add more, each by
   a short name (the term, the file type and its program; hover for the full file name). On a
   test term every filed name starts with TEST_, on a demo term with DEMO_ (before FINAL-), so a rehearsal file is
   never mistaken for the real class. A run's files also name the run and version they were made from (`-r3v5` in
   the filed name; "DRAFT · Run #3 v5" on a draft's Cover sheet, never in a new column). A tab files its outputs one
   at a time, so it never races itself.
5. **Export.** The per-program files (`advisor_PROGRAM.xlsx`) are at the top, with **Download all program files
   (zip)**; every build already files them under Files › Year › Program. Below: S3 rosters (Andrew IDs by course and
   section, ready to paste), the section capacity list, the school master export, and the whole schedule as one Excel
   workbook. **Download all program files** gives `program_files_DRAFT_run3.zip`, or `program_files_FINAL_run3.zip` for
   the FINAL run; on a test or demo term every download, zip and attachment starts with TEST_ or DEMO_. The checklist's
   **Section max** item counts the sections past their own max (each once), and **Room seats** each room past its seats
   at some moment. Room seats is yellow. Press **I've seen this**, or accept each room on the problem table. Mark
   final then names each room and how far over, and asks before it goes ahead. While the rooms' seats are
   still being read it says **Room seats: checking**, and **Room seats: unknown** when they can't be read (the daily
   database limit, say): Mark final and the downloads on the page wait until the seats are known, so no file shows a
   room as fine from the build's own seats. Results, Students and the Class calendar wait for them the same way; **Unit
   targets** says "No unit targets on file" when the curriculum map carries none, and counts a student's exemptions
   toward the target (round 9: units + freed units − target, the same everywhere).
   **Rosters for professors (round 9):** in the Student Services Suite rosters panel, pick a section and press **Download roster
   (Excel)**: one workbook for that section's professor with a Section sheet and a Roster of Andrew ID, name, CMU email
   (andrewid@andrew.cmu.edu), program, meetings, room, mini and units. **All sections (zip)** has one such workbook per
   section. The roster is filed under Files › All programs with its section in the name; the zip is not filed. **I've seen this** on a yellow item
   belongs to the run and version on screen, so a newer draft can be acknowledged and marked final while a FINAL run
   exists. Export shows "Draft" once, as the stamp next to **Mark this run as final**; the run and version numbers
   are under that panel's **Details** (round 9).
   **Program files:** the To (advisors) and CC (directors) columns show the addresses the message panel starts with:
   the term's own, else Settings › Advisor addresses, else the files. An empty cell says "No address yet · add under
   Settings › Advisor addresses"; on a Test term nothing is filled in and it says "Not filled on a Test term".
   **Status** is for the run the files come from (the FINAL run when one exists) and shows the first of: "Marked sent
   <who> · <when>", "Downloaded, not sent" (the program's workbook or the zip was downloaded) and "Not sent yet". The
   app sends no email (2026-10-29), so sending is yours: download, paste, send from your own mail client, then press
   **Mark as sent**, which is offered until the workbook is marked and is recorded against that same run and version.
   **Remember for every term** in the message panel updates the table straight away. The dashboard's Advisor workbook column reads the marks from that
   run too ("Sent Oct 20" or "Not sent"; "No run yet" before the first build, "Not in this run" for a program the run
   did not schedule).
   **School master workbook:** the run's sections are written into the office's own Students tab. A letter already in
   the sheet that this run does not confirm (the student is unplaced there, or the course is not required) is blanked,
   style kept. EXEMPT cells are not touched, nor Exempted, Waived or Waiver cells (Upload reads them as exemptions too),
   unless the run gives the student that column's course: an exemption you answered "takes" on Upload, or one that
   names another course of the requirement ("Exempt 90707" in the 90711 column of a student who takes 90-711 under
   **Just the named course**). There the run's section is written over the cell. The notice says how many prefilled
   cells were cleared and how many changed ("Prefilled cells changed"), or "Partial master" when the run does not
   cover every placement in the sheet.
   A cell the run newly fills looks like the column's prefilled placements (their most common style), never like an
   EXEMPT or Waived cell; a prefilled cell the run writes over keeps its own look. **Highlight what this run changed**
   gives a light-yellow fill to every cell the run fills, changes or clears, so they are easy to check. It is on by
   default for a draft or test run and off by default for the FINAL master, so the copy you send is plain; tick or
   untick it for one download. A choice holds for the status it was made under: after Mark final or Undo final the box
   starts from the new default again. A workbook that is itself an
   earlier highlighted download (a DRAFT used again) starts from its own look: its old yellow is removed, and only this
   run's changes are highlighted. The download note reads "<n> placements downloaded in the school master layout." (or
   "<n> placements downloaded." and the notice's words), then "<n> changed cells highlighted in light yellow." (or
   "This workbook has no styles part, so the changed cells were not highlighted." / "This workbook's styles part has no
   list of cell styles, so the changed cells were not highlighted."), or "No cells highlighted." with the box off. On
   any copy that is not the real FINAL it then ends "It opens on its “<tab>” tab.", naming the mark tab described
   below (or says why the tab could not be added). A
   macro-enabled Master (.xlsm), chosen or filed
   at Upload, downloads as .xlsm. When the upload the run was built from recorded the Master sheet it was read from (also for
   a run built after the course picks), **Use the Master sheet filed at Upload** takes that workbook from Files instead of choosing it again ("Using <file name>, the Master
   sheet filed at Upload."); it is fetched only when you press it, and the fetch is recorded like any download from
   Files. The line under **Download in school Excel format** says why it is off ("Choose the original master
   workbook above, or press Use the Master sheet filed at Upload.") or what it will do ("Downloads <file name> with
   this run's cells filled in.").
   Excel recalculates the workbook when it opens, and File › Info carries "TEST DATA · DRAFT · Run #3 v2" on anything
   that is not a real FINAL master (the FINAL run of a term with the real class or its anonymized copy). Such a master
   also opens on a red last tab named after that description without its run, whose first line is the description, so
   a renamed or forwarded copy can't pass for the final one: "DRAFT" or "TEST RUN" for the real class; "TEST DATA ·
   DRAFT", "TEST DATA · TEST RUN" or, on the FINAL too, "TEST DATA" on a test term; "SYNTHETIC DEMO DATA · DRAFT",
   "SYNTHETIC DEMO DATA · TEST RUN" or, on the FINAL too, "SYNTHETIC DEMO DATA" on demo data. Your own tabs keep their
   names and cells. A real FINAL
   master has neither, even when the workbook you chose had them (a DRAFT download used again, say): the old tab is
   taken off and the workbook opens on Students. A password-protected or old `.xls` master is refused with the sentence under Upload.
   The workbook you choose is not uploaded. Files keeps a copy of its Students tab with only Andrew IDs, programs and
   course cells: names and every other column are empty, and there are no other tabs. Re-exports are saved as a new
   Files version. **Program files to send** (next to Program files) prepares each program's workbook for its advisor
   and director and gives you the message to paste into your own email; the app sends nothing itself (2026-10-29).
   The addresses start from the same places as the Program files table (edit them in the panel), one subject and
   message apply to every program (each program's name, the term, DRAFT or FINAL and your name are filled in; under
   Subject a line shows it filled in, e.g. "For BIDA it reads: Heads-up: incoming BIDA schedules for Fall 2031
   (DRAFT)"), and **Preview the full message** shows any program's message in full. When a FINAL run exists, its
   files are the ones prepared. **Download zip + message** does not wait for **Prepare preview**: it prepares any
   program's workbook not prepared yet first (the button shows "Preparing BIDA…"), then downloads the zip with each
   workbook and `message_to_paste.txt` (recipients, subject and message per program). **Copy recipients** copies the
   To/CC lines, and **Open in my email** opens your own mail client with that program's addresses, subject and
   message filled in; attach the workbook from the zip and send it there, then press **Mark as sent** in the Program
   files table. A line under the main button says why it is off ("No program has students in this run, so there is
   nothing to download.") or what it does. **Copy recipients** is off until a row has a To address, and a line under
   it says why ("No To address yet · add one under Settings › Advisor addresses or type it here."; on a Test term "No
   To address yet. On a Test term the To fields start empty; type an address to copy it."). When no program has
   students in the run there is no row to type into: every button is off and only the main button's line says why.
   Students are never emailed. **Remember for every term** saves the typed addresses under
   Settings › Advisor addresses; a program left empty keeps what Settings had. Round 9: whatever you type in a To or CC
   box is also saved for this term as you type (a "Saved" line under the table; a row with a bad address waits until it
   is fixed) and comes back first next time, before Settings and the files. On a **Test term** Settings and the files
   fill in nothing (only what was typed for that Test term comes back); the panel says so and does not offer Remember for every term, the subject starts with [TEST DATA], the first
   line of the message says it is a TEST term, not the real class, and the zip and the attachments start with TEST_.
6. **Ask.** The **Ask** button at the top right of every page (in the header bar) opens a panel on the right; the
   page stays usable beside it, and Esc or the close button closes it. Under an empty chat a few example chips fill the
   box when clicked. Say what should change in plain words, for one
   student or many ("move every MISM student in 95-703 A to B", "drop 93-861 for every MEIM student"), or ask a
   question ("who is still unplaced?"). You get one plan with seats before and after; **Apply** saves it as one
   version and **Undo** takes it back. Rows in red drop a requirement or go over a section's max. Questions work for
   every staff role and about any term on file ("compare Fall 2026 with this year"); changes only on the open term.
   - **Undo an Ask change later.** Any Ask change on the working run can be undone from three places: **Undo** on its
     plan card, **What Ask did** at the bottom of the Ask drawer (its applies and undos, newest first, each with who,
     when and the request), and **Undo this Ask change** next to Restore under Review › Versions and History ›
     Versions. The rows still as the plan left them go back as one new version; a row someone changed since is named
     and left as it is ("x00000003 · 95-703: changed since by …"), even when that later change put it back where the
     plan had it, and so is one whose old section is gone or would clash. When the rows coming back would put a section
     over its max you are asked a second time ("Go over the max?") before anything changes; say yes and they all come
     back. The result reads "Undone 2 of 3 rows, saved as version 12. 1 left (changed since)." Review's **Undo last
     change** undoes the undo. Only Ask's own changes are undone here; Review's Undo last change and History's Restore
     cover the rest. Typing "undo" changes nothing: Ask tells you where the buttons are and names the Ask changes
     still in effect on the working run ("version 8 (Ask: "drop 93-861 for every MEIM student", 38 rows)").
   - **Check an Ask change.** "Verify the changes", "did my edits go through?" or "were the changes applied?" checks
     the newest Ask change row by row against the run's latest version: "… is in effect: all 38 rows are as it left
     them", or "36 of 38 rows …; changed since: x00000003 · 95-703 now 95-703 C", or "… was undone as version 9".
   - **Questions about a saved schedule** use its recorded counts, assignments and reasons whenever Ask can look
     them up, including questions beginning with “why” and questions about earlier terms. An open-ended question
     that the schedule lookup cannot answer can use the model when it is available.
   - **Courses and sections in words.** The model sees each section's course title and meeting days and times, so
     "python", "stats", "data viz" or "the Friday section" / "tue/thu mornings" find the right one, and so do the
     office's own short names from the Master sheet's Students headers ("DB", "ML", "ODI", "DFP"; a short name two
     courses share, such as "Stats", is read against the student's own courses). Typing the course number is still the
     surest. A name two students share, typed where a person goes ("move Patel to 95-703 B"), is
     asked back ("Patel could be Priya Patel (…), Rohan Patel (…). Say the full name or the Andrew ID.") instead of
     guessed. Ask never emails, messages or notifies anyone; it says so and points to Export.
   - **Rooms through Ask (2026-11-05).** After the first setup, a room is added, removed or resized on the Rooms page
     **or** here, without uploading a Room capacity workbook again. Type "set HBH 1002 to 40 seats", "add room HBH
     2008 with 35 seats", "remove room HBH 2008" or "clear HBH 1002's capacity" (back to the files' number): Ask
     answers with the room, the seats before and after, and the section limits that move ("HBH 1002: 38 seats → 40
     seats (the files say 38; a saved capacity wins, for every term of this workspace). Section limits: 95-703 A 38
     → 40 … Nothing changes until you press Apply; the next Build uses it.") and a card with **Apply**. Apply is the
     Rooms page's own save (admins with edit rights; everyone else reads "Read only: an admin changes room
     capacities." with the room's seats as they are), logged in History and the change log as "Room capacity … via
     Ask", and **Undo** on the card puts the saved number back; a room someone changed on the Rooms page since the
     card was made is left as they set it and named. Removing a room, or setting seats below what a section in it
     already holds, asks once more first. The Rooms page's rules hold: a room with sections in it says to move them
     first; a room on file for the workspace that nothing uses this term comes off the rooms on file, exactly as the
     Rooms page's Remove takes it (for every later term; a term whose own files name it keeps it until their next
     upload; no Undo, add the room again to bring it back); a room only this term's files name can't be removed
     (clear its capacity instead). "What rooms do we have" and "how
     many seats does HBH 1002 have" (or "what is in HBH 1002") answer from the same numbers the Rooms page shows,
     for every staff role.
   - **How Ask reads a change (round 2, 2026-10-31).** Before anything is planned, Ask reads the request once: who it
     is about and who it leaves out, the course and section, and where the students should go. Every plan is checked
     against that reading before it is shown, whichever model (Ask's own, the backup model on this computer, or none)
     wrote it, and a plan that does something else is refused with the reason. These are defaults; the office is to
     confirm each one:
     - A question ("how many seats are left in ODI C?", "could the MHI students move to C?") is answered and never
       becomes a plan: "That reads as a question, so nothing is planned. I can make this a plan if you ask for the
       change itself (for example: move … to …)." (Default; office to confirm.)
     - "Everyone in 90-718 B except MHI" leaves the MHI students out; a plan that moves one of them is refused. A
       "not" or "don't" Ask can't tie to the people it leaves out is asked back ("I can't tell who … leaves out. Say it
       with "except" …"), never planned. (Default; office to confirm.)
     - Where they go: a section you name, "a section that works" / "another section" (no section the request doesn't
       name is picked for you), or "with no section" (nothing is placed in a section). (Default; office to confirm.)
     - A surname one student has acts on that student (the plan card shows the full name and Andrew ID, and nothing
       changes until Apply); a surname two students share, "her" with no one named, or a short name two courses share
       that the student's own courses don't settle is asked back. (Default; office to confirm.)
     - A name the term does not hold, such as a nickname ("move Maxie to 95-703 C"), is no longer read by the model
       (2026-11-20): Ask answers that the student is not in this run. Use the full name or the Andrew ID. Before Ask
       asks its model anything, every Andrew ID, name and email is replaced by a code made up for that one question.
     - Apply checks the plan again on the latest version. When its rows are not what the plan's request gives there,
       nothing is saved: "These changes are not the plan Ask made (its rows don't match what the plan's request gives
       on this version). Ask again, then apply the new plan."
   - **The chat stays.** Apply, live updates and closing the drawer keep the conversation. A card made for an older
     version says "Made for version 5; the schedule has moved on. Ask again for a fresh plan." and can't be applied.
     Every answer says where it came from: "from the schedule", "from the model, checked against the schedule" (a plan
     whose rows Ask checked), "written by the model, not checked against the schedule" (the model's own words, such
     as its answer to an open question; a count or a roster asked for plainly is answered from the schedule), or "from
     the app" (Ask's own sentence when the model's reading gave no plan, such as "I can't turn that into a change").
     With one term on file Ask never mentions other terms. A question about something the schedule does not keep
     (nationality, a GPA, an age, housing, instructors) is answered "The schedule does not record nationality or
     citizenship. …" (round 8), and a count is given only when the schedule keeps everything the question names: "how
     many German students are in BIDA?" gets "The schedule does not record "German". It can count students by
     program, course or section." (round 9).
   - **More typed forms:** "move all BIDA students into 95-866 A"; "move x00000003, x00000004 and x00000005 to 95-703
     C"; "add 93-861 back for x00000003" or "put x00000003 back in 93-861 A" (without a section the course comes back
     as "needs a section"). "needs attention" leads with the grouped causes ("38 students: 93-861 has no sections this
     term"), then the rows. A request Ask can't read at all answers "I didn't understand that. Try one of these: …".
   - **Lists of IDs, with the section they come from:** "move test0004, test0007, test0022, and test0025 from 90-713 A
     to 90-714 A" plans one row per student (commas, ";", "and", ", and", "&" or "+" between the IDs, a comma after
     the last one too; spaces alone only between IDs that hold a digit, since a name's words are spaced too; "out of",
     "in" or no word instead of "from"; "to C" is a section of the course named first). An Andrew ID with no digit
     ("qzx") works in a list as long as one ID of the list is a student of the run; a section letter such as "A1" is
     never read as an ID. The students keep the course they
     hold, so a section of the other course in an either/or pair is a course switch, and someone it doesn't fit is
     skipped with the reason. Ask checks the section you name: "test0007 is in 90-713 B, not 90-713 A" skips that
     student. One ID takes the same words: "move test0007 out of 90-713 A into 90-714 A" (or "in 90-713 A to 90-714
     A") plans its one switch. "… even if it's full" takes the section they come from too ("move test0001 and
     test0002 from 95-703 A to 95-703 C even if it's full"); going over the max works only within one course, so a
     target in another course gets one sentence saying so (ask without "even if it's full" to switch, if it has a free
     seat). A list also works in the other forms ("swap 90-713 to 90-714 A for test0007 and test0022", "drop 93-861
     for test0004 and test0005", "fix the conflicts for test0004, test0005"), and an ID Ask can't find is named on its
     own (below), never the whole list as one student.
   - **A student Ask can't find** (an ID, a list of IDs or a name in a change; an ID in a question) is named with the
     term and the run Ask reads: "I don't see test0004 in Fall 2026, Run #4. Use the Andrew ID, or the name as the
     student list spells it." When that run was built before the term's newest upload and the newest upload has the student,
     Ask says so instead: "test0004 is in the newest upload but not in Run #4. Build again to include it." Plans and
     answers still come from the run; the newest upload is only looked at for this sentence.
   - **Every section counts.** Ask's questions see every section of the term, also one no program lists, so "full",
     "who is in", "sections <course>" and "how many took <course>" agree with the Dashboard. "full" counts sections
     sharing a room and time together and says how many of them are over the max, the number the Dashboard shows:
     "3 sections at or over the max (sections sharing a room are counted together); 2 are over it:". A section that
     shares its room reads "94-704 A: 32 / 30 seats taken (with 94-804 A) (0 left) · …", and "who is in" adds "It
     shares its room and time with 94-804 A: 32 of 30 seats taken together." A past term's "full" counts the same way and
     names the term. "full" is also understood as "over its max", "over the limit", "above capacity", "exceeds the
     max", "overbooked", "overenrolled" or "no more seats", and a request starting with "any" ("any section over its
     max?") is read as a question. An advisor's Ask is unchanged.

## Program advisors (temporary, one program at a time)

Advisors can sign in to see their own program's students and ask for section changes, or, if you allow it, make
them directly. You decide who, for which program(s) and term(s), until when, and what they may do.

- **What they may do (two settings, like sharing a document):** when you add an advisor you pick **Access** (Read
  only, the default: they ask for changes and you approve; or Can edit: they change sections themselves) and **Allow
  download/export** (off by default: they can't download their workbook, and their screen carries a faint watermark
  with their address). Change either later with **Permissions** on their row; it takes effect on their open screen
  within a second or so, without signing them out, and History records it as a sentence ("Erin changed … from Read
  only · download on to Can edit · download off"). Staff work the same way: the **Viewer** role can look at every page
  but change nothing, and each staff row has its own **Download/export** box. People added before this change keep
  what they had (advisors read only with downloads; staff with downloads).
- **Can-edit advisors:** their workbook view on screen (one row per student, one column per course) is where they
  click a cell to change a section. Only sections with seats left that don't clash are offered, the reason is
  required, and every change is its own version you can undo like any other; they can revert their own under **My
  changes**. If someone changed that student a moment before, they're told who and shown the latest. A revert never
  undoes someone else's later change, even one that put the student back in the same section: the advisor is told
  who did it (or, if it was their own newer change, to revert that one first). A change that was undone or reverted
  doesn't get in the way. A change from long ago (more than 50 versions back) can't be reverted from My changes; the
  advisor (or you, on Review) sets the section by hand instead. Each change, revert and change applied from Ask is
  also listed in the advisor log on the Advisors tab (round 9), so you see advisor edits without opening History.
  History's Restore isn't a way to undo one change: it brings back a whole earlier version, everyone's later changes
  included. When you approve a request and the student is no longer in the section the card
  showed, you're told who moved them and the card shows the latest.
- **Units against the target (round 9):** the advisor's sheet has a **Units** column, "36 / 48": the units the
  schedule places plus the units of courses the student is exempt from, against the program's core unit target (the
  target set on Build's program list wins over the programs file's, and shows here as soon as it is saved). A student
  under the target gets a "Below target by 12" chip, and a line above the sheet says "N students below the unit
  target" with **Show only these** to list just them. With no target on file the column shows the units only.
- **Their page (round 9):** a search box on the sheet finds a student by Andrew ID or name (every word typed must
  match; the title then reads "Schedule (3 of 115 students, matching “x0001”)"). With downloads off, one line says so
  where the workbook would be: "Downloads are off for your access. Ask the scheduling team if you need a file." The
  run and version numbers sit behind **Details** under the title, "Draft" is said once, by the workbook's download
  ("Final" on a final term), and notes and My changes describe each change in words rather than by version number
  (the number stays in the row's tooltip).
- **Seeing each other's changes:** when an advisor changes a section, your Review page and dashboard update within
  about two seconds with a note saying who changed what; the note stays about 12 seconds and **clicking it takes you
  to the change** (the student's week on the Class calendar, or the student's row on Students). The changed
  cell or row glows for about 10 seconds **from the moment it is on your screen**: if the Class calendar is further
  down the page, it still glows when you scroll to it within a minute of the change (both courses, when a student
  switched to the other course of a choice); your changes reach their screen the same way. Each change is announced
  once, and **Undo** on Review says whose change it takes back. (Until the database rules are updated, pages say "Live updates are off" and refresh when you come
  back to the tab.)

- **The Advisors tab (round 10):** admins and super admins manage advisors on **Advisors** in the left menu (Access
  keeps one line pointing there). An admin manages the advisors of the workspaces they own or are an admin of; when
  there are several, the Add form has a **Workspace** picker and the list a Workspace column. **Requests waiting** at
  the top lists what advisors asked for in every open or final term you manage, with Approve and Reject; the dashboard
  shows admins one line ("Advisor requests: N waiting · open Advisors"). **Sign out everywhere** on a row is there for
  admins too.
- **Every term once it's final (round 10):** ticked by default when you add an advisor (Permissions turns it on or
  off). The advisor then also sees each term of the workspace as soon as an admin marks a run in it final (never a
  test, demo or past term), and while it is a draft they see nothing of it. Marking final is an admin's step now
  (editors see "An admin marks the run final."); the app sends them no email about it (2026-10-29), so tell them
  yourself if they need to know. Their open screen picks the term up within a
  second. Advisors see the FINAL schedule, also while staff work on a new draft from it ("Staff are working on a
  revision of it"); Undo final takes the term away again from advisors who saw it only because it was final.
- **Changes to a FINAL schedule (round 10):** advisors send a change request (Can-edit advisors too); only an admin
  approves it, on the Advisors tab, and the approval saves a new version of the FINAL run, which stays final. Workbooks
  filed from the FINAL run before that are marked "Out of date" on the advisor's page and under Files.
- **Add an advisor:** the Advisors tab (admins and super admins). Enter their Google address (it must end in
  `.edu`), tick the term(s) (or "the newest term only", the newest term with a schedule), tick the program(s) from that
  term's files, and pick the end date. It starts at the end of the newest picked term (Fall → Dec 31), can be today (access lasts to the end of
  that day) and can be at most a year out. The table shows each advisor's programs, terms, when access ends in
  calendar days ("Expiring today", "Expiring in 1 day" for tomorrow; 14 days or fewer is flagged), and their last
  sign-in. **Extend** sets a later date or adds programs or terms. **Remove** ends access at once: an advisor with the
  tool open sees their student list disappear within a second or so and is signed out everywhere ("Signed out
  everywhere" in the log); if they sign in again they're told "Your advisor access was removed on <date>. Ask the program office if
  you still need it." Staff you remove or move to a lower role are also signed out everywhere (they sign in again
  with the new role). A "newest term only" advisor follows a new term within a second of you creating it. Expired
  advisors stay listed,
  greyed, until you remove them. The advisor log under the table can be filtered by advisor. Both logs list the newest
  entry first and can't be edited; a staff change reads as one sentence ("Added as Editor", "Changed from Editor to
  Admin", "Removed (was Admin)").
- **Telling an advisor:** adding one emails nothing; the app sends no email at all (2026-10-29). On their row,
  **Copy invite text** copies the sign-in link, their programs, terms and end date, ready to paste into an email you
  send yourself. The button is greyed for an advisor whose access has ended (Extend it first) or whose terms have all
  been deleted (Extend to add a term), so no invite says "in no term".
- **A staff member who should be an advisor instead:** there is no one-step switch, because a staff row already covers
  every program. A super admin removes their staff row first (Remove, under People with access), then you add them
  under Advisors.
- **What they see:** after signing in with Google, only their program(s) in their term(s): the student list, each
  student's schedule with times, live seats per section, and their program's workbook (the latest one the build
  filed). Nothing else: no other programs, no Master, no Upload, Run, Export, History, Files, Access or Settings. A
  staff address is never an advisor (staff already see everything).
- **Change requests:** an advisor picks a student's course and a new section (the same course, or the other option
  of a "course A or course B" choice) and says why. The tool only offers sections with seats left that don't clash
  with the student's week. Requests land on the term dashboard under **Advisor requests waiting** with a count. Above it, **Advisor edits
  today: N** counts the changes Can-edit advisors made themselves today (edits, reverts and changes applied from
  Ask) and opens History's audit log showing advisors only (Who › Advisors) (round 9). **Approve**
  checks seats again on the current schedule and saves it as a normal, undoable change; **Reject** takes an
  optional note. The advisor sees the outcome. If two advisors asked for the same last seat, the second approval
  says the section is full and nothing changes. A section that shares its room and time with another is full when
  the two together are ("is full (53 / 38, shared with 95-752 A)"), so a request filed before this rule may be
  refused at approval even though the advisor's picker showed a seat then. On a FINAL term only an admin approves, on the Advisors tab (round 10);
  rejecting works as is. A request from someone
  whose access was removed stays listed, marked "requester access removed".
- **The sign-in line in the message:** Export › Program files to send adds "Sign in to view or request changes:
  <site>/signin" to a program's message only when everyone it goes to (To and CC) has advisor access for that program
  and term. **Preview the full message** has a Program picker and shows the sign-in line when it would be included
  (or who lacks access); give access on the Advisors tab first. No links with codes are ever sent; they sign in with
  Google using that address.
- **Being told about requests:** the app sends no email; the dashboard's **Advisor requests waiting** count and the
  Advisors tab show them.
- **Ask, Auto mode:** a Can-edit advisor can type a change such as "move x00000003 95-703 to C", "move x00000003
  to a different section of 95-703" or "fix the time conflict for x00000001". Ask shows the proposed change with seats
  before and after and "no conflict"; nothing happens until **Apply** is pressed on that row, and **Undo** takes it
  back. The same move is never proposed twice, and once one is applied, any other Apply for that student's course in
  the answers already on the page turns off ("Already applied") until it is undone anywhere, under My changes or by
  staff included (round 9). Asking again gives a fresh proposal from where the student is now, with its own Apply.
  A list of up to 5 Andrew IDs ("move x00000003,
  x00000004 from 95-703 B to C") gets one proposal per student,
  each with its own Apply that works on its own and in any order: a seat one proposal takes is not offered to the
  next, a seat one would free is not offered to anyone (it may never be applied), and the seats shown are the
  schedule's as it is now, what that one Apply does; an ID that isn't one of your students
  reads "I don't see that in this term's data." (Your own Ask, the Ask button in every page's header, takes the same
  sentences and whole groups, and applies one
  plan with one click.) Ask remembers only
  which kinds of question each person asks (shown under "What Ask remembers", with a Clear button) to offer quick
  buttons; it never keeps the questions themselves. Typed commands and the quick buttons work without the
  open-question model; when a question isn't one of them and no model turns it into a change, Ask lists the forms
  that work.
  Ask answers the same way for a student of another program as for a name that doesn't exist, so it never tells an
  advisor who else is enrolled.
- **Their question box:** advisors can ask about their own students (a schedule, seats in a course, who is in a
  section such as "94-700 B1", who still needs a course, which sections are full or over capacity). It answers only
  from their program in that term, says which rows it used, and says "I don't see that in this term's data" rather
  than guess. A model's answer to a question says "written by the model, not checked against the schedule" and
  lists the rows it names (round 9). A section or course their students don't use gets the reason first: "90-707 A isn't one of your
  students' sections this term, so I can't show it." (round 9), whether it exists in another program or not at all. Open questions work best when they name a student, a course, a section or a weekday; a question about
  everything at once is answered "that covers too much, ask something narrower". It never gives contact details or
  changes anyone's access. Every question and answer is in the term's audit log. Enter sends the question and
  Shift+Enter starts a new line; Tab never sends, and neither does the Enter that finishes typing in an input method.
  A question under 3 characters isn't sent and doesn't count against the 10 an hour (round 9).
  Past the 10, the box says when to try again as a time, e.g. "You've used this hour's 10 questions. Try again at
  5:40 PM (in about 59 min)." (round 9); the hourly limits on downloads, change requests and edits say it the same way.

## The App owner and the owner's settings

One person is the **App owner**. (This is different from owning a *workspace*: the App owner is the one person who
looks after the app itself.) The App owner can do everything a super admin can, plus a few things only one person
should do. The Access page shows "App owner: <address> (since <date>)" above the staff list; that line can't be
edited or removed there.

- **Settings › Ownership: handing the app over.** Press **Transfer ownership…**, pick the person from the list, type
  their address again, and confirm with Google. You can also tick other addresses of your own on the staff list to
  remove at the same time.
  - **Who can receive it:** someone already on the Access page as **Admin** or **Super admin**, with a `.edu` Google
    address (no `+` in it), who has signed in to the app at least once. The app refuses anyone else, so a typo can't
    hand the app to a stranger.
  - **The 48 hours:** nothing changes for two days. The page shows "Ownership moves to <address> at <time ET>" with a
    countdown, and **Cancel transfer** stops it at any time until then. Only you can cancel. The person receiving it
    sees a banner with the same countdown and **needs to do nothing**: there is nothing to accept.
  - **When the 48 hours are up,** ownership moves on its own, at exactly that time, even if nobody is using the app
    then. The new owner gets every workspace, term, version and file you could reach; nothing is copied or lost. You
    lose all access and can't sign in again (your screen says "You're no longer the App owner. Ownership moved to
    <address> on <time ET>.").
  - While the transfer is waiting, nobody can change or remove the receiving person on the Access page (it says to
    cancel the transfer first).
  - **Every step shows in the Access page's log:** "App ownership transfer started" (you → the receiving person,
    with the time it takes effect), "App ownership transfer cancelled" (by you, or by the app at the 48-hour mark
    with the reason, for example that the person was no longer an Admin), and "App ownership moved".
- **Settings › System: is everything set up, and is the record intact?** This page lists the server's one-time
  settings by name only, as "set", "missing" or "still set but ignored" (never their values), today's activity count
  and limits, the record's estimated size, and how many changes were retried for a busy database since the server
  started (how many then went through, how many were still refused after the last retry). **Audit integrity** checks the app's hidden activity record, a
  permanent, tamper-evident list of every change, download and sign-in:
  - "Audit integrity: verified through #12,345 (Oct 21, 8:40 PM ET)" means every entry up to that number is exactly as
    it was written. Press **Check now** to check the newest entries (a long record may need a few presses).
  - "Whole record re-checked from the first entry: <date>" is the second line. A check normally looks only at entries
    newer than the last one; every 7 days a press starts over from the very first entry (2,000 entries per press, so
    on a long record it says "so far" and asks you to press again), and the date on that line moves when it gets to
    the end. If the line says "not yet" or the check mentions the saved checkpoint, nothing is wrong: the record is
    simply being checked from the start again.
  - "Activity record today (Eastern time, 2026-10-22): 185 entries" counts the day the way the office does, in
    Eastern time.
  - A problem shows as a plain sentence such as "Entry #1,204 was changed after it was written." That means someone
    changed or removed records outside the app (for example in the database console). Nothing in the app was changed by
    the check; tell Parth.
  - When a check finds a problem, the App owner sees a red banner on every page ("The activity record failed its
    integrity check on <date>. Open Settings › System."); the app sends no email about it (2026-10-29).
    The banner goes away once a later Check now has re-checked the whole record and found nothing wrong.
  - The record's contents are never shown to staff. It holds more detail than History (the IP address and browser of
    each action) and is kept for good; History and the Access log stay as the simpler views you use
    every day. (Round 10: the platform operator's Monitor shows its newest entries without any student data.)
  - Round 10: the page also lists the **optional** server settings by name ("set", "off (not set)" or "set but
    ignored"), Ask's spending today against its daily budget, how many kinds of error the error log holds (each failure,
    with who met it, is under Records › Logs), and, when a
    platform operator is configured, how its account is pinned (with the number to copy into the server's settings
    after its first sign-in).
- **Settings › Advisor addresses (round 9).** The To (advisors) and CC (program directors) per program that Export's
  message to paste starts from, for every term of the workspace. It saves as you type: a "Saving… / Saved" line under
  the form says so, and "Couldn't save · Try again" if a save fails; a row waits until every address in it is right.
  The model key below keeps its own **Save** button and is never shown again after saving.
- **Settings › Model key.** Ask's on/off switch for the AI model behind its free-form requests, and a place for a key.
  The app uses one shared key for everyone (since 2026-11-14 a Groq key set on the server); a key saved here takes over
  from it and, like the password, is never shown again after saving. The page says which key is in use, and the
  switch works with no key saved here: Off turns the model off for every key. Typed changes, questions about the
  schedule and the quick buttons work with no key at all.
- **Ask backup on this computer** (Settings, every staff member; Chrome on a computer only): when Ask's own model is
  off or can't be reached, a model running on this computer (about 2.3 GB) answers instead, in the same Ask chat with
  the same lines as Ask's own model ("from the model, checked against the schedule" under a plan, "written by the
  model, not checked against the schedule" under its own words, "from the app" under Ask's own sentence when the
  model's reading gave no plan, "from the schedule" under a fact Ask read from the term before asking a model); there
  is nothing else to open. Chrome downloads it by
  itself, once, in the background on a staff page, and keeps it after the tab or Chrome closes; if Chrome ever removes
  it to free disk space, it downloads again on the next visit. It never downloads on a "save data" connection, with
  too little free space, or while Ask is open. The background download says nothing on screen (2026-11-05, the owner's
  quiet-UX rule: the app never narrates what it fetches for itself; the only progress bar is the one in Settings after
  you press Download now). Settings shows whether it is on this computer, **Download now**, and the switch **Download
  it automatically if Ask can't be reached, and keep it on this computer** (turning it off also removes it). The
  download comes from fixed, hash-checked versions; the model's answers go only to this app's own server, which checks
  them against the schedule like any Ask answer. When Ask's own model is off, opening Ask loads the backup while you
  type and keeps it loaded for five minutes after Ask closes, so answers start without a load wait; while it loads for
  a question the busy line says "Preparing the assistant…" and nothing more; each answer still takes about 15 to 20
  seconds and is less accurate than Ask's own model (on 70 test requests it had
  never seen it got about 6 in 10 exactly right, 2026-10-30, scored before the round 2 grader of 2026-10-31 and not re-measured since); read its plan before pressing Apply, which is the only
  thing that changes the schedule. A plan it makes for a course the request doesn't name is refused with "Say the
  course number … and ask again". If the owner turns Ask's model off under Settings › Model key (with a key saved there or not; or its daily budget is 0), the
  backup model is off too. Since 2026-11-09 it reads exactly what Ask's own model reads and its plans go through the same
  checks; when it can't help (this computer can't run it, it is still downloading, the question is too big for it, or it
  failed), Ask says so in one sentence and lists the typed commands, which always work. Settings › System shows the
  owner which engine answered and why.
- **Download access review (CSV)** (Access page, above the staff list; super admins and the App owner): one file
  listing everyone who can sign in, with their role, what they can see, who added them and when, the end date
  (advisors) and when they last signed in. Use it for a regular "does everyone on this list still need access?"
  check; each download is recorded in the activity record.
- **Sign out everywhere** (Access page, on a person's row): signs that person out of every browser at once, for a lost
  or shared computer. Their access isn't changed; they simply sign in again. The App owner can do this for anyone, a
  co-owner for anyone but the App owner, a super admin for anyone below super admin.
- **Co-owners** (round 9; Access page, the **Co-owner** box on a super admin row, the App owner only): up to two super
  admins who can do everything the App owner can except handing the app over: Settings › System and Check now, the
  model key and the permanent delete. Google asks the App owner to confirm before each change;
  untick the box to take it back. Demoting or removing a super admin always asks to confirm first, the Access log
  records it, and the last super admin can't be removed or demoted.
- **Adding a super admin** (round 10; Access page, super admins and the App owner): pick **Super admin** in the Add
  form's Role list (or a row's Role list) and confirm in the box that says what a super admin can do. It takes one step
  and the Access log records that it was confirmed. There is no limit on how many there can be. The address must end
  in `.edu`, like every staff address.
- **The platform operator** (round 10): the Access page may say "A platform operator is configured (server setting)."
  That is one Google account named only in the server's settings, used to look after the app: it can see every
  workspace and open Settings › System and the read-only **Monitor**, but it is never the App owner (it can't hand the
  app over or choose co-owners) and it is not a row on the staff list, so nobody can remove it there. Everything it
  does, each sign-in included, is recorded in the activity record as "operator". It is
  only set up after the client approves it in writing; the App owner turns it off by removing the setting (the
  handoff guide says how).
- **Records › Logs** (2026-11-09; the App owner, co-owners and the platform operator): the failures and system
  problems anyone met, newest first: when (Eastern time), who, which part of the app (Ask, Engine and build, Upload,
  Google Drive, Files, Sign-in and permissions, Database, Server, Page crash), what failed, its code and message, the
  term, and whether the app carried on ("Local backup took over", "Retried and saved", "Answered from the schedule's
  data", "Told the person in plain words"). The same failure from the same person within 10 minutes is one line with a
  count. Filter by area and by Open / Resolved / All, **Mark resolved** a line (or every open line of the filter) and
  **Reopen** it, and **Export CSV**. A small number beside **Logs** in the menu counts the lines left open from the
  last 7 days; the app sends no email about them. An advisor shows as "An advisor at <domain>" and someone without
  access as "Someone at <domain>"; Database lines (the daily limit, a busy database) name nobody, since everyone met
  them. Nothing a student typed or any student's details are kept. "Mark all open … resolved" does up to 2,000 lines
  a press and says so when more are left. Lines go after 90 days. What people *did* stays under
  History and the Access log; the Logs hold failures only.
- **Restore** (History › Deleted terms; super admins, round 9): puts a deleted term back the way it was (open, final or
  archived), with its runs, versions, History and filed workbooks back in their folders. A term deleted before this
  round comes back archived (read-only), its workbooks under All programs. If another term has taken its name, rename
  or delete that one first.
- **Delete permanently** (History › Deleted terms): removes a deleted term for good: its runs, versions, uploads and
  History. Type the term's name and confirm with Google. A large term is deleted in steps ("Deleted 1,200 of about
  3,000…"). A short record that the term existed stays, the term's filed workbooks stay under Files, and the hidden
  activity record is never deleted.
- **Saving the model key, starting a transfer and deleting permanently** ask you to confirm it's
  you with Google first (the app needs a sign-in from the last 5 minutes). That's on purpose: these are the changes
  that matter most.

## The address on the watermark

People without download rights see a faint watermark over student data with their own address, the time, and now the
**IP address** the app sees for their connection (for example `ann@example.edu · 203.0.113.7 · Oct 21, 2026, 7:52 PM
ET`; "IP unknown" if the app can't tell). Only the person themselves sees it, on their own screen. It makes a photo or
screenshot traceable; it can't prevent one. The app's real record of who downloaded what, from where, is the hidden
activity record above.

## A daily limit you might see

The app records every change, download and sign-in. To keep one person (or a stuck script) from using up the
database's free daily allowance, each person can record at most 1,000 actions a day (the App owner 3,000). Past that
the app says "You've reached today's activity limit; it resets at midnight Eastern time." and refuses the action until
then (the day is counted in Eastern time, Pittsburgh's). A normal day uses a small fraction of it. The database's own
daily allowance is a separate thing and resets at midnight Pacific, which is what the "daily database limit" sentence
means when you see it. If the app ever says "The activity log couldn't be written, so
nothing was changed.", nothing was saved; try again in a minute. A busy database is retried on the server before you
ever see "The database was busy, so nothing was changed. Please try again.", so that message should be rare; pressing
the same control again is still the answer. Each tab also sends its filings (a build's outputs, Convert's workbooks)
and its download claims one at a time, so it never races itself.

## Rooms (round 9)

**Rooms** (under Records) lists every room this term's sections use, and every room whose capacity was changed here:
the room sheet's seats, **Your capacity**, the sections in the room and their limits as the next build works them out
(each section's limit is the smaller of its Maximum Enrollment and the room's seats). Admins and above type a capacity
and it saves by itself ("Saving…", then "Saved"); **Use the sheet's number** clears it. A capacity is kept for the
whole workspace, so every term uses it: at the next **Convert only** or **Build schedule** on Upload (Build schedule converts too) and at every build, which reads the
capacities again. Everyone else sees the list with "Read only: an admin changes room capacities." Every change is in
the activity log, and (round 10) in History's audit log of the term it was made from ("Room capacity", for the whole
workspace); a section's max ("Section max") and a change to the term's Build settings, unit targets, To/CC, advisor
addresses or secret ("Settings") are there too. A save that changes nothing adds no row. An upload from before round 9 has no typed max on file: a changed room only lowers its limits until
its files are uploaded again. Capacities stay with their workspace: a term of another workspace has its own.

**The room list** (round 11) is the Room capacity sheet's rooms (kept with the files from the convert on, so a room
no section uses is listed with "None this term" and the list follows every re-upload), the rooms the courses tab
names, and the rooms added here. **Add a room** (admins, under the table: a name and its seats) is for a room the
sheet does not have; it is listed as *Added here* and offered when a section is moved. **Remove** clears an added
room's saved capacity and takes it off the list; it shows only for a room added here that no section is in ("Move
its N sections first" otherwise). A room from the files has no Remove ("From the files"): the files are the source
of truth, and a re-upload would bring it straight back; clear its capacity with **Use the sheet's number** instead.

**The same through Ask (2026-11-05).** Every change this page makes can be asked for in the Ask drawer instead:
"set HBH 1002 to 40 seats", "add room HBH 2008 with 35 seats", "remove room HBH 2008", "clear HBH 1002's capacity";
"what rooms do we have" and "how many seats does HBH 1002 have" read this page's numbers back. Ask shows the room, the
seats before and after and the limits that move, saves only when you press **Apply** (the same save as this page,
same admin rule, logged as "via Ask"), and **Undo** puts it back; "remove room HBH 1004" for a room on file is this
page's own **Remove** (no Undo). Nothing here needs the Room capacity workbook
uploaded again: the capacities stay saved for the workspace from the first setup on.

**Sections** (round 10), under the rooms, lists every section of this term's files: its room, its max as uploaded,
**Your max**, its room's seats and the limit the next build works out. A max typed here is this term's own, saves by
itself, and wins over the uploaded Maximum Enrollment at every build, so the limit is the smaller of it and the
room's seats. It stays when the files are uploaded again; a max set for a section the files no longer have is listed
with **Clear**. Admins and above change it while the term is open; everyone else (and everyone once the term is
final) reads "Read only: an admin changes a section's max or room while the term is open." A new term copies the
section maxes only when **Also copy the section maxes set on the Rooms page** is ticked.

**Move a section** (round 11): the **Room** column is a list of the known rooms (the sheet's, the ones sections
already use, the ones added here); pick one and it saves at once. The move is this term's own, stays when the files
are uploaded again, and is applied first at every build: the section's limit becomes the smaller of its max and the
new room's seats (a room the files give no seats for leaves the max alone, with a note in the Limit column; save a
capacity for it under Room capacities to give it seats). A moved section counts with the new room's other sections
when they meet at the same time. **Use the uploaded room** puts it back, and shows only while the saved room differs
from the uploaded one; a move saved for a section the files no longer have is listed with **Clear**. Moves are never
copied to a new term. Convert on Upload still reports the files' rooms; the Rooms page shows the limit after moves.
Every move is in History ("Section room") and the change log.

**Needs a look** (round 11) is the Sections table's first view: the sections whose saved max or room differs from
the uploaded one, whose room is blank or a placeholder (TBA, remote, online), unknown to the files (seats unknown)
or smaller than the max, and the maxes or rooms saved for sections this upload lacks, each with a **Why**. A saved
max equal to the uploaded max has no effect and is not listed; empty the field to clear it. Switch to **All
sections, by course** for every section grouped by course (a course opens by itself when one of its sections needs
a look); the choice is remembered on this browser. **Find a course or section** filters both views as you type.
Since 2026-11-20 **Needs a look** lists a room problem (no room, a room not in the files, a room smaller than the
max) only for a class your programs use. A muted line says how many more there are: "180 more are classes no program
uses. Turn on Show every class to list them." A saved max, a moved room and a section the upload lacks are always
listed. **All sections, by course** and **Room capacities** are unchanged.

**Shared rooms** (round 2, 2026-10-31, issue #114). A room's seats are a physical limit, counted apart from each
section's own max. Sections listed in the same room (spelling and spaces don't matter: "HBH 1002" and "hbh-1002" are
one room) that meet at the same moment (a day in common, overlapping times, a mini in common; a full-semester section
meets in both minis) add up: the seats taken elsewhere plus the students placed, overrides included. Each section is
held to the busiest moment it meets in, so two classes that only touch end to start, or that overlap a third one at
different moments, are not all added together. That total is held against the room's seats; each section's own max
still applies inside it. The build never seats a student past either one while another section has room; Review,
staff Ask and advisor requests read the same rule (an advisor's own page and advisor Ask still count a section's
seats against its own max only). A save may go past a section's max once you confirm it. A save past a room's seats
has its own question (changed 2026-11-20; it was refused before). A move, swap, add, an Ask apply, an undo or a
restore that would put more students in a room at one moment than it has seats asks you first. The question names
the room, how many students it would hold, its seats and the sections in it then: "HBH 1206 would have 97 students
at the same moment and it has 60 seats, 37 over (95-796 D1 and 95-896 A meet there together). Save anyway?" Say yes
and the change is saved. The room then shows as OVER ROOM on the Dashboard, Results and Export, and the activity log
keeps the room and the numbers you confirmed. You confirm the amount you were shown. If the room holds more by the
time you answer, the app asks again. Confirming a section's max never answers for a room. Only what the save adds
counts: a room the Master sheet already puts past its seats does not block an unrelated change. No answer changes a
room's seats. These stay refused, with no question: an advisor's own edit, an approved request, a single Ask
proposal applied on its own, and a build. A build never adds a student to a room that is at or past its seats. The
Dashboard shows rooms past their seats as their own figure, apart from sections past their max. These are
conservative defaults until the office decides:

- When no file or saved capacity gives the room's seats, the old rule stays (the sum of the sections' maxes), and
  the confirmation and the Why column say "room seats unknown". When two sections in one room give different seats
  (the room sheet against a saved capacity, say), the smaller is used. TBA, remote and online rooms are never shared.
  (Default; office to confirm.)
- External enrollment on each row is read as that section's own count, and a student holds one section, so nobody is
  counted twice. (Default; office to confirm.)

Questions for the office (nothing is assumed beyond the defaults above):

1. Cross-listed sections in one room: is the limit the room's seats, with each section's own Maximum Enrollment
   still applying inside it?
2. External enrollment on a cross-listed pair: does the Master / S3 give each section's own count, or the combined
   count on both rows (which the sum would count twice)? Should a student listed in both sections count once?
3. Same room with overlapping but different times, or a full-semester and a mini section in one slot: one combined
   class, or a room double-booking to flag as a data error?
4. A room whose seats are unknown, or whose two numbers disagree: keep the sum of the maxes, or treat it as
   unlimited and flag it?
5. ~~May staff confirm a move past a room's seats the way they can past a section max?~~ Answered 2026-11-09 by the
   owner: no. A room's seats are a hard block on every save; only a section's max can be confirmed.
   Changed 2026-11-19 (build plan 8.2): Erin can approve a room past its seats when she marks the run final.
   Changed 2026-11-20: a hand save asks too. A move, swap, add, undo, restore or Ask apply that would put a room past
   its seats shows the room and its numbers and is saved once you say yes. An advisor's edit, an approved request and
   a single Ask proposal are still refused.
6. What "Shared max looks wrong — check the data" (a shared max under 5) should mean once the limit is the room's
   seats. Today it applies only to rooms with unknown seats.

**Units:** the advisor workbook names the students below their program's core unit target on its Cover ("3
student(s) below the unit target — see 'Units & flags'"), and the Units & flags sheet adds a **Below target** column
("Below by 12") with those rows in light red. Freed units from exemptions count toward the target. A unit target set
for the term in the app wins over the programs file's at the next build.

## Before you send anything

- **Time conflicts** shows 0.
- **Needs attention** is empty, or you have handled each row.
- **Section capacity** (Results): the build fills a section to its max first and goes past it only up to the
  room's seats, for a student with no other seat. The build never adds a student past the room.
  Anything red is over its max because of that, seats already taken in the Student Services Suite, a locked row, or a
  move someone confirmed; the row says why. Move students, or ask to raise the max in the Student
  Services Suite. **Max** is the
  smaller of the Maximum Enrollment and the room's seats (round 9) and **Room seats** is shown beside it; sections
  sharing a room and time are counted together. The same list is
  `section_capacity.xlsx`, filed on every build. Moving, swapping, or an Ask change that would push a section over its
  max asks you to confirm first. A section in a room holding more students than its seats at that moment says **OVER
  ROOM** (first, in red), with why: "OVER ROOM: 50 / 45 in HBH 1202 (+5); also over the max 50 / 40 (+10)". The same
  status is in the schedule workbook's Sections sheet, each program's Section loads and Results' Section capacity.
  Two classes sharing a room within its seats are never OVER ROOM, even when they are past their own maxes.
- **A room past its seats is a warning you can accept** (the build plan, 2026-11-19). The row shows the room, how
  many students are in it at that moment, its seats and how far over. It has **Override, that's OK**, like a section's
  row. Press it and the row says who accepted it and "still over". An accepted room is never hidden: it stays counted
  on the Dashboard, Results and Export. You accept the amount you were shown. If the room later holds more students
  or has fewer seats, its row asks again. **Override all** never covers a room, so each room is accepted by itself. A
  move by hand into a full room asks you first (2026-11-20). The row also keeps **Move N students to another section
  with space**, which opens Students with the moves filled in (students in the room's sections moved to another section of the same
  course whose room has space at that time, never a locked or Master-sheet placement, never into a time clash). Press
  the button there to save them; each one is checked like any move. When the course has only one section, or no other
  section has space, or the sections with space clash Monday to Thursday with the students' other classes, the row says
  which and points to the Rooms page (a larger room). When only locked rows fill the room it says "From the Master
  sheet: move the class to a larger room or release a lock" if they are the Master sheet's locks, and "Locked
  placements fill the room past its seats…" otherwise (some locked by hand, by Ask or by an approval, or a run from
  before the app kept where each lock came from). A section with no
  meeting time (TBA) can take students while it is under its own max. A room stays counted on the Dashboard, Results
  and Export until it is fixed, accepted or not. Each program's workbook lists these sections on its **Over max** sheet with a
  **Status** (OVER ROOM first, then OVER MAX), and its Cover counts the two apart.
- **Before you mark this run final** on the Export page is all green, or you have pressed **I've seen this** on each
  yellow item. **Room seats** is yellow while a room is past its seats. It names each room with how far over and a
  link to its fix. Clear it with **I've seen this**, or accept each room on the problem table. When you press **Mark
  as final**, the question lists each room: "HBH 1202 has 50 students at the same moment and it has 45 seats, 5 over
  (90-777 A1)." Press **Mark final** to accept the rooms as they are, or **Not yet**. The server checks the rooms
  again and History records which rooms were accepted, with their numbers. If a room changed while the question was
  open, a second question lists every room with its new numbers. The files still say OVER ROOM. A stored
  past year is not asked: its Room seats item says "Recorded as it was." **Section max** counts sections past their own max only.
- **Students in two courses of one requirement** (2026-11-20) is a yellow line on Export, for example "3 students
  are in two courses of one requirement", with their names and sections. It never stops Mark final. The Mark final
  question lists them, and pressing **Mark final** accepts them; History records who they were. To fix one first,
  drop one of the two courses in Review. Ask "who is in both 90-711 and 90-777" to list everyone placed in both of
  two courses. That also finds pairs no file puts in one requirement, and students a build kept in both because
  their rows were locked before the rule.
- You pressed **Mark as final.** It needs every question about the exemptions sheet answered (an either-or cell with
  no pick takes its first course) and shows the unplaced and over-max counts
  first (sections sharing a room counted together, as everywhere else). Until then every file says DRAFT. Final files are labelled FINAL in Files and the message to paste says FINAL. There is one
  FINAL run per term: to change it, press **Start a new draft from Run #N** (the FINAL stays until the draft is marked
  final in its place); an admin can also undo final.
- **Section capacity** shows Enrolled as "elsewhere + placed", so you can tell existing S3 seats from this run's
  placements; a max that the files give as text or a range shows as "max unknown".

## Version history

Every change is saved. Restore any earlier version, or a whole earlier run. Nothing is overwritten.

- **Undo last change** steps back one change at a time.
- **Undo this Ask change** (next to Restore under Review › Versions and History › Versions) takes back one Ask change
  from any point later, as described under Ask; History shows it as "Ask change undone by … · Undo Ask v5: …", and the
  rows left as they were are listed.
- The **Versions** list on the Review page shows who changed what, when, and why. Restoring a version adds a new
  version on top; the ones in between stay there.
- On the **History** page you can compare two runs and restore an older run as a new draft.
- Round 10: History reads versions like a history of commits. Under a run's **Versions**, each version has:
  - **Changes**: what that version changed, against the version it was made from (for a run's first version, the
    version it was built on or copied from), with the same Excel download as a compare.
  - **Open**: shows that version on Review results, read only. A notice says "Viewing version N (read only)" with
    **Back to current**. Changes and Mark final are made on the latest version only. Export builds that version's files,
    each marked with its run and version ("Run #3 v2").
  - **New draft from this version**: a new run copied from that version, which becomes the working run; the run it
    came from stays as it is. On a final term the term opens again and the FINAL run stays final until the new draft
    is marked final in its place.
- Next to the audit log, the **Version log** tab lists every version of the term's newest 30 runs, newest first: when,
  which run, what it was, who, what it was made from, how many placements it changed, and why. Filter it by run or by
  text, open any version from it, download it as a CSV, or take the **Change log** workbook (Versions, Changes,
  Uploads, Settings and About sheets; it needs Allow download/export, and History records who took it). A **FINAL
  amended** tag marks a change an admin approved on the final schedule.
- The audit log's **Settings changes** filter shows only the room capacities, section maxes and term settings changed
  in the app, each in words ("HBH 1006: 60 seats → 45 seats").

## Previous terms

The History page lists every term (Fall 2025, Fall 2026, …) with its runs and a log of everything that happened.
Past terms stay readable. **Start a new term** is the button for the next incoming class; **Copy programs and
settings from** is set to the newest earlier term that isn't a test term, and **Nothing: start empty** is an explicit
choice. **Create term and open Upload** creates it and opens Upload.

To keep an earlier year on file, an admin uses **Add a past year** on the History page and presses **Add past year
and open Upload**, uploads that year's four school workbooks on Upload and presses **Convert only**, then **Store this year's schedule**: the sections written in the
Master sheet's Students tab become the term's schedule, marked final, with nothing built and nothing changed (time
conflicts and courses without a section are listed as they were). If that year's schedule lives in a separate sheet
instead (a table with one row per student and course, or one sheet per section as S3 rosters come), **Or use a
schedule sheet** on the same panel reads it; only Andrew IDs, course numbers and section keys leave the browser. The
originals are kept under Files, and History › **Documents** lists every file of the term, with a place to add more. The year then sits in History as a final,
read-only term you can open, export and compare with. Ask can answer about any term on file ("how many MISM students
took 95-703 in Fall 2025", "who was in 95-703 A last fall", "compare Fall 2026 with this year"); changes are only
ever made on the term on screen.

## What is never automatic

- Nothing is entered into S3. A person pastes the rosters.
- The app sends no email. Program files and the message to paste go out from your own mail client, after you have
  seen the preview; nothing is ever sent to students. A build finished / failed note appears on the page.
- Nothing becomes final until you press **Mark as final**.
- Nothing is deleted on its own. Removing a term takes an admin typing the term's name, and deleting it for good
  takes the App owner typing it again and confirming with Google.
- Two things happen on their own. An ownership transfer the App owner started moves at the end of its 24 hours,
  unless the owner cancelled it. And after your own fresh build, the check may make one verified move for an unlocked
  student (see "The check after a build"), which any editor can undo.
- A gender column in the files is ignored. Nothing about gender is stored or used.

A term holding the real incoming class shows no mark. A **test term** (a rehearsal with copies of school files) shows
**Test term** on the dashboard checklist and stamps every file, and the app's own demo data shows **DEMO DATA**. Every file name
from such a term starts with TEST_ or DEMO_ (downloads, zips, filed copies); the real class's files
carry no stamp and no prefix. You pick this when
you create the term; it can't be changed afterwards.

## Decisions for Erin to review

We shipped these so the tool is usable without waiting. Change any of them and we will adjust.

1. **Exemption tabs.** Sample tabs were empty. A cell that starts with Exempt, Exempted, Waived or Waiver is an exemption from the course the tab names (a single-course requirement then takes no course; for an either-or cell with several courses, the saved answer for that program and cell decides); a course number (`90711` / `90-711`) or a section is the placed course. Every other cell, and two tabs that disagree, is asked on Upload under Questions about the exemptions sheet. Last / First are checked then dropped. If a filled tab uses different words, send one example row.
2. **Program names.** Upload applies a code the files name exactly and shows a pick for every other one (best-guess
   prefix matching, not a closed list). Typical guesses: `MISMBI` → BIDA (not MISM), `MSAISM` → AIM, `MSAISM16` →
   AIM-16, `MPM  PT` (two spaces) → MPM. A guessed or unknown code (`MS`, `MS-DC`, `MS3` included) waits for your
   confirmation before Build, and the picks are kept for the term. Nothing is dropped or invented.
3. **Soft notes.** “Avoid 94-700 B1/H2 if the student is in 90-707 or 90-711” prefers the other ODI section. Weight is 12 (enough to switch sections, never enough to leave someone unplaced).
4. **Workspaces.** Someone you add on the Access page joins your workspace, so they see its terms right away (admins and super admins as admin, editors and viewers as editor; a Viewer stays read only). The workspace's owner or an admin can also invite people already on the staff list (picker or exact email) as **editor** (default) or **admin**. An unlisted address shows “Ask a super admin to add this person first.” App-wide sign-in is managed on Access by a super admin or the App owner. Being `.edu` alone is never enough.
5. **Ask's model.** Typed changes and questions about the schedule work with no model at all. A request in free words uses a model only with the app's one shared key (the server's, a Groq key since 2026-11-14) or a key the App owner saved under Settings › Model key, and only while the switch there is On; it is sent only the rows a request is about, and every change it suggests is re-checked against the schedule before it is shown. Nothing changes until you press Apply.
6. **Manual edits.** Staff can move, add, drop, swap or place from Students or a class on the Class calendar, or with Ask. Each change shows conflict and capacity before save. A Monday-to-Thursday clash is never saved; a section past its max is saved once you confirm it; a room past its seats is saved once you confirm that room, shown with its numbers (2026-11-20; it was never saved before). A student is never placed into a course they are exempt from (the old "override an exemption" is gone, 2026-11-09): remove the exemption on Upload first. Moving, dropping or unlocking a placement that came from the Master sheet asks first in Students, on the Class calendar and in Ask's Apply ("This placement came from the Master sheet. Move it anyway?"). An approved advisor request, a Can-edit advisor's own edit or revert, and a single Ask proposal applied on its own do not ask: each already names the student and the section, so the move is recorded in the audit as confirmed by that act (the owner to confirm this exception). Manual placements lock so a re-run keeps them unless unlocked. Every save is a new version (who, when, before/after) and can be undone. An undo or restore that would put a room past its seats asks first, in every run, and is saved once you say yes ("HBH 1202 would have 58 students at the same moment and it has 50 seats, 8 over (90-777 A1). Restore anyway?"). This includes **New draft from this version** on History and **Start a new draft from Run #N** on a FINAL run. A run built before 2026-11-10 with the old **Allow seats over the max** on may have seated students past a room; its undo or restore asks the same question as any other run's (2026-11-20; before, it was refused).
7. **Exports.** Every download is Excel (`.xlsx`) with named sheets and headers. CSV/TXT buttons are gone.
8. **All programs.** A Build schedules every uploaded program that has students and cores. The old BIDA+MISM “pilot only” filter is not applied.
