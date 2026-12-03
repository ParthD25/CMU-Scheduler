// node --test src/lib/program-message.test.mjs — the pure helpers of the ready-to-paste message (recipients, templates, status).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs"; // program-message.ts imports ./time-text without an extension (round 9)

const emailLog = await import("./program-message.ts");
const {
  cleanProgramRecipients,
  DEFAULT_BODY,
  DEFAULT_SUBJECT,
  fillTemplate,
  latestEventBy,
  programFileStatus,
  mailtoLink,
  markTestTerm,
  parseRecipients,
  pasteMessage,
  recipientsFor,
  rememberedRecipients,
  TEST_TERM_BODY_LINE,
  TEST_TERM_RECIPIENTS_NOTE,
  TEST_TERM_SUBJECT_PREFIX,
} = emailLog;

test("recipients: commas, semicolons, new lines; lower-cased, deduped; other domains allowed; junk rejected", () => {
  const r = parseRecipients("A@andrew.cmu.edu, b@heinz.cmu.edu;\n a@andrew.cmu.edu  c@some-company.com nope@ <d@x.edu>");
  assert.deepEqual(r.ok, ["a@andrew.cmu.edu", "b@heinz.cmu.edu", "c@some-company.com", "d@x.edu"]);
  assert.deepEqual(r.bad, ["nope@"]);
  assert.deepEqual(parseRecipients(""), { ok: [], bad: [] });
});

test("templates: the same body for every program, placeholders filled; FINAL runs say FINAL", () => {
  const vars = { PROGRAM: "BIDA", TERM: "Fall 2027", STATUS: "FINAL", SENDER: "Erin" };
  assert.equal(fillTemplate(DEFAULT_SUBJECT, vars), "Heads-up: incoming BIDA schedules for Fall 2027 (FINAL)");
  const body = fillTemplate(DEFAULT_BODY, vars);
  assert.ok(body.includes("FINAL first-semester schedule workbook") && body.includes("before SIO") && body.endsWith("Erin"));
  assert.ok(!/\{[A-Z]+\}/.test(body));
});

test("fallback: a paste-ready message and a mailto link with subject and body", () => {
  const text = pasteMessage([{ program: "BIDA", to: ["a@andrew.cmu.edu"], cc: [], subject: "Subj", body: "Body", attachmentName: "advisor_BIDA.xlsx" }]);
  assert.ok(text.includes("=== BIDA ===") && text.includes("To: a@andrew.cmu.edu") && text.includes("Attach: advisor_BIDA.xlsx"));
  const link = mailtoLink(["a@andrew.cmu.edu"], ["d@andrew.cmu.edu"], "Heads up", "Line 1\nLine 2");
  assert.ok(link.startsWith("mailto:a@andrew.cmu.edu?cc=d%40andrew.cmu.edu&subject=Heads%20up&body=Line%201%0ALine%202"), link);
});

test("recipientsFor: a term override wins, then Settings (remembered per workspace), then the files", () => {
  const p = { name: "BIDA", advisorEmails: "files@andrew.cmu.edu", directorEmails: "dir@andrew.cmu.edu" };
  assert.deepEqual(recipientsFor(p, null), { to: "files@andrew.cmu.edu", cc: "dir@andrew.cmu.edu", source: "files" });
  assert.deepEqual(recipientsFor(p, { BIDA: { to: "set@andrew.cmu.edu", cc: "" } }), { to: "set@andrew.cmu.edu", cc: "dir@andrew.cmu.edu", source: "settings" });
  assert.deepEqual(recipientsFor(p, { BIDA: { to: "set@andrew.cmu.edu", cc: "setdir@andrew.cmu.edu" } }, "term@andrew.cmu.edu"), { to: "term@andrew.cmu.edu", cc: "setdir@andrew.cmu.edu", source: "term" });
  // round 9: a term row with no address at all is no row, so Settings and the files fill the program again
  const settings = { BIDA: { to: "set@andrew.cmu.edu", cc: "" } };
  assert.deepEqual(recipientsFor({ ...p, termRecipients: { to: " ", cc: "" } }, settings), recipientsFor(p, settings));
  assert.deepEqual(recipientsFor({ ...p, termRecipients: { to: "", cc: "own@andrew.cmu.edu" } }, settings), { to: "", cc: "own@andrew.cmu.edu", source: "term" });
  // Erin's files carry no addresses at all (true of the four sample workbooks): nothing is invented
  assert.deepEqual(recipientsFor({ name: "MAM", advisorEmails: "", directorEmails: "" }, {}), { to: "", cc: "", source: "none" });
});

test("a Test term: no recipient is filled in, the subject and the body say TEST, and the paste text carries both (round 8, F11 to F13)", () => {
  const p = { name: "BIDA", advisorEmails: "files@andrew.cmu.edu", directorEmails: "dir@andrew.cmu.edu" };
  const settings = { BIDA: { to: "set@andrew.cmu.edu", cc: "setdir@andrew.cmu.edu" } };
  assert.deepEqual(recipientsFor(p, settings, "term@andrew.cmu.edu", { testTerm: true }), { to: "", cc: "", source: "none" });
  assert.deepEqual(recipientsFor(p, settings, "term@andrew.cmu.edu", { testTerm: false }), recipientsFor(p, settings, "term@andrew.cmu.edu"));
  assert.equal(TEST_TERM_RECIPIENTS_NOTE, "Test term: recipients are not filled in; every file says TEST DATA");
  const vars = { PROGRAM: "BIDA", TERM: "Fall 2027", STATUS: "DRAFT", SENDER: "Staff" };
  const plain = { subject: fillTemplate(DEFAULT_SUBJECT, vars), body: fillTemplate(DEFAULT_BODY, vars) };
  const marked = markTestTerm(plain, true);
  assert.equal(marked.subject, `${TEST_TERM_SUBJECT_PREFIX}Heads-up: incoming BIDA schedules for Fall 2027 (DRAFT)`);
  assert.ok(marked.subject.startsWith("[TEST DATA] "));
  assert.equal(marked.body.split("\n")[0], TEST_TERM_BODY_LINE);
  assert.equal(TEST_TERM_BODY_LINE, "This is a TEST term, not the real class.");
  assert.ok(marked.body.endsWith(plain.body), "the message itself is unchanged below the first line");
  assert.deepEqual(markTestTerm(marked, true), marked, "never added twice");
  assert.deepEqual(markTestTerm(plain, false), plain, "other terms pass through");
  const text = pasteMessage([{ program: "BIDA", to: [], cc: [], subject: marked.subject, body: marked.body, attachmentName: "TEST_advisor_BIDA.xlsx" }]);
  assert.ok(text.includes("Subject: [TEST DATA] Heads-up") && text.includes("\n\nThis is a TEST term, not the real class.\n") && text.includes("To: (add recipient)"), text);
});

// Review round 8, finding 2: on a Test term every row starts blank; Remember once wiped every other program's entry.
test("Remember for every term: a blank row never overwrites a saved entry, and a Test term offers no Remember", () => {
  const saved = { BIDA: { to: "adv@school.edu", cc: "dir@school.edu" }, MAM: { to: "mam@school.edu", cc: "" }, OLD: { to: "old@school.edu", cc: "" } };
  const typed = [
    { name: "BIDA", to: "", cc: "" },
    { name: "MAM", to: "new@school.edu", cc: "" },
    { name: "HCA", to: " ", cc: "hdir@school.edu " },
    { name: "MSPPM", to: "", cc: "" },
  ];
  // round 9: only the typed rows, as a patch the server merges, so BIDA and OLD are not even sent
  assert.deepEqual(rememberedRecipients(typed), {
    MAM: { to: "new@school.edu", cc: "" },
    HCA: { to: "", cc: "hdir@school.edu" },
  });
  assert.deepEqual(rememberedRecipients([{ name: "BIDA", to: "", cc: "" }]), {});
  assert.deepEqual(saved.BIDA, { to: "adv@school.edu", cc: "dir@school.edu" }, "the saved map itself is not changed");
  // the panel saves through the helper, offers no Remember on a Test term, and never tells a Test term to press it
  const panel = readFileSync(new URL("../app/(app)/exports/ProgramMessage.tsx", import.meta.url), "utf8");
  // (round 10 review: the platform operator names this term's workspace; it owns none)
  assert.match(panel, /api\.patchProgramRecipients\(\{ programRecipientsPatch: rememberedRecipients\(typed\), workspaceId: operator \? term\.workspaceId : undefined \}\)/);
  assert.ok(!/programRecipients: rememberedRecipients/.test(panel), "never the whole map built from what the page loaded");
  assert.ok(!/\.\.\.\(info\?\.programRecipients \?\? \{\}\)/.test(panel), "no merge that lets blank rows through");
  assert.match(panel, /\{!testTerm && \(\s*<Button icon=\{Save\}/, "no Remember button on a Test term");
  assert.match(panel, /\{info && !testTerm && !filesHaveAddresses && programs\.length > 0 && \(/, "no 'press Remember' notice on a Test term");
  assert.match(panel, /if \(testTerm\) throw new Error\("A Test term does not save addresses\."\)/);
});

test("cleanProgramRecipients keeps bounded {to, cc} strings per program", () => {
  assert.deepEqual(cleanProgramRecipients({ BIDA: { to: " a@x.edu ", cc: 5 }, "": { to: "x" }, MAM: "nope" }), { BIDA: { to: "a@x.edu", cc: "5" } });
  assert.equal(cleanProgramRecipients([]), null);
  assert.equal(cleanProgramRecipients("x"), null);
});

// ---------- round 8.1 (C3, C4): Export › Program files status and acknowledgements ----------
const ev = (over = {}) => ({ id: "a", ts: "2026-10-20T14:00:00.000Z", actor: "staff0001@example.edu", action: "mark_sent", runId: "rFinal", versionId: "vF", meta: {}, ...over });

test("programFileStatus: marked sent > downloaded, not sent > not sent yet (the app sends no email, so no 'Emailed')", () => {
  const mark = ev({ action: "mark_sent", meta: { program: "BIDA" }, ts: "2026-10-20T16:00:00.000Z" });
  const dl = ev({ action: "export", meta: { file: "advisor_BIDA.xlsx" }, ts: "2026-10-20T17:00:00.000Z" });
  const marked = programFileStatus("BIDA", "rFinal", [dl, mark]);
  assert.equal(marked.state, "marked_sent", "a mark wins over a later download");
  assert.equal(marked.text, "Marked sent staff0001 · Oct 20, 12:00 PM ET", "round 9: New York time with the zone, whatever the machine's");
  assert.match(marked.detail, /^staff0001 · /);
  assert.equal(marked.actor, "staff0001@example.edu");

  assert.deepEqual({ ...programFileStatus("BIDA", "rFinal", [dl]) }, { state: "downloaded", label: "Downloaded, not sent", detail: "", text: "Downloaded, not sent", actor: "staff0001@example.edu" });
  const zip = ev({ action: "export", meta: { file: "advisors.zip" } });
  assert.equal(programFileStatus("MISM", "rFinal", [zip]).text, "Downloaded, not sent", "the all-programs zip counts for every program");
  assert.equal(programFileStatus("MISM", "rFinal", [dl]).text, "Not sent yet", "another program's workbook does not");
  assert.deepEqual({ ...programFileStatus("BIDA", "rFinal", []) }, { state: "not_sent", label: "Not sent yet", detail: "", text: "Not sent yet", actor: null });
  // only the run the files come from
  const draftMark = ev({ runId: "rDraft", meta: { program: "BIDA" } });
  const draftDl = ev({ runId: "rDraft", action: "export", meta: { file: "advisor_BIDA.xlsx" } });
  assert.equal(programFileStatus("BIDA", "rFinal", [draftMark, draftDl]).text, "Not sent yet");
  // with the files' version: a mark of that version first, else a mark of the run
  const v1Mark = ev({ runId: "r3", versionId: "v1", meta: { program: "BIDA" }, ts: "2026-10-19T22:10:01.000Z" });
  const v2Mark = ev({ runId: "r3", versionId: "v2", meta: { program: "BIDA" }, ts: "2026-10-20T16:00:00.000Z" });
  assert.equal(programFileStatus("BIDA", "r3", [v1Mark], "v2").state, "marked_sent");
  assert.equal(programFileStatus("BIDA", "r3", [v1Mark, v2Mark], "v2").actor, "staff0001@example.edu");
  assert.equal(programFileStatus("BIDA", "r4", [v1Mark], "v1").state, "not_sent", "another run's mark never counts");
});

test("C4: acknowledgements come from the run on screen (one version), 'sent' from the files run", () => {
  const events = [
    ev({ id: "1", action: "acknowledge", runId: "rDraft", versionId: "vD2", meta: { item: "over_max" }, ts: "2026-10-20T10:00:00.000Z" }),
    ev({ id: "2", action: "acknowledge", runId: "rDraft", versionId: "vD2", meta: { item: "over_max" }, ts: "2026-10-20T11:00:00.000Z" }),
    ev({ id: "3", action: "acknowledge", runId: "rDraft", versionId: "vD1", meta: { item: "unplaced" } }),
    ev({ id: "4", action: "acknowledge", runId: "rFinal", versionId: "vF", meta: { item: "unplaced" } }),
    ev({ id: "5", action: "mark_sent", runId: "rFinal", versionId: "vF", meta: { program: "BIDA" } }),
    ev({ id: "6", action: "mark_sent", runId: "rDraft", versionId: "vD2", meta: { program: "MISM" } }),
  ];
  const acks = latestEventBy(events, "acknowledge", "item", { runId: "rDraft", versionId: "vD2" });
  assert.deepEqual([...acks.keys()], ["over_max"], "another version's or another run's acknowledgement does not count");
  assert.equal(acks.get("over_max").id, "2", "the newest one");
  const sent = latestEventBy(events, "mark_sent", "program", { runId: "rFinal" });
  assert.deepEqual([...sent.keys()], ["BIDA"]);
});

// Round 8.1 review F2: the Program files table and the message panel start from one helper, so the table
// names the addresses the message goes to. The panel fills its rows before Settings › Advisor emails load, then once
// they do; the table reads Settings with the page.
test("F2: the Program files table and the email panel start from the same To / CC, a Test term included", () => {
  const { startingRecipients, refreshedRecipients } = emailLog;
  const programs = [
    { name: "MISM", count: 3, advisorEmails: "files-adv@example.edu", directorEmails: "files-dir@example.edu" },
    { name: "BIDA", count: 2, advisorEmails: "", directorEmails: "" },
    { name: "MSPPM", count: 1, advisorEmails: "files-adv2@example.edu", directorEmails: "", termAdvisorEmails: "term-adv@example.edu" },
    { name: "AIM", count: 1, advisorEmails: "files-adv3@example.edu", directorEmails: "files-dir3@example.edu" },
  ];
  const settings = {
    MISM: { to: "settings-adv@example.edu", cc: "settings-dir@example.edu" },
    BIDA: { to: "settings-bida@example.edu", cc: "" },
    MSPPM: { to: "settings-msppm@example.edu", cc: "settings-msppm-dir@example.edu" },
  };
  for (const testTerm of [false, true]) {
    const table = startingRecipients(programs, settings, { testTerm });
    const before = startingRecipients(programs, null, { testTerm }); // the panel's rows before Settings load
    const panel = refreshedRecipients(before, before, startingRecipients(programs, settings, { testTerm }));
    assert.deepEqual(panel, table, `testTerm ${testTerm}: the same recipients`);
    for (const p of programs) {
      const r = recipientsFor(p, settings, p.termAdvisorEmails, { testTerm });
      assert.deepEqual(table[p.name], { to: r.to, cc: r.cc }, "recipientsFor's rule: the term's own, else Settings, else the files");
    }
  }
  const table = startingRecipients(programs, settings);
  assert.deepEqual(table.MISM, { to: "settings-adv@example.edu", cc: "settings-dir@example.edu" }, "Settings before the files' addresses");
  assert.deepEqual(table.BIDA, { to: "settings-bida@example.edu", cc: "" });
  assert.deepEqual(table.MSPPM, { to: "term-adv@example.edu", cc: "settings-msppm-dir@example.edu" });
  assert.deepEqual(table.AIM, { to: "files-adv3@example.edu", cc: "files-dir3@example.edu" }, "the files when Settings have nothing");
  for (const r of Object.values(startingRecipients(programs, settings, { testTerm: true }))) assert.deepEqual(r, { to: "", cc: "" });
  // a field typed in before Settings load keeps the typing; the other fields follow Settings
  const before = startingRecipients(programs, null);
  const typed = { ...before, MISM: { to: "typed@example.edu", cc: before.MISM.cc } };
  const after = refreshedRecipients(typed, before, table);
  assert.deepEqual(after.MISM, { to: "typed@example.edu", cc: "settings-dir@example.edu" });
  assert.deepEqual(after.BIDA, table.BIDA);
});

// Round 8.1 review F6: a DRAFT v1 emailed before the run's v2 was marked FINAL does not make v2 read "Emailed" (the
// panel's send also recorded a mark of v1); Mark as sent stays offered for v2.
// Round 8.2 (review §4.3): Copy recipients said nothing when it was off, and on a Test term it is off until an address
// is typed. The reason names what to do; on a Test term it says the empty To fields are on purpose.
test("copyRecipientsWhy: a Test term says its To fields start empty; another term points at Settings › Advisor addresses", () => {
  const { copyRecipientsWhy } = emailLog;
  // the panel's rows, To only (round 8.2 review #10 moved the "no row has a To address" rule in here, with the rows)
  const noTo = [{ to: { ok: [] } }, { to: { ok: [] } }];
  assert.equal(copyRecipientsWhy(true, noTo), "No To address yet. On a Test term the To fields start empty; type an address to copy it.");
  assert.equal(copyRecipientsWhy(false, noTo), "No To address yet · add one under Settings › Advisor addresses or type it here.");
  assert.doesNotMatch(copyRecipientsWhy(true, noTo), /Settings/, "a Test term never reads Settings › Advisor addresses");
  for (const testTerm of [true, false]) assert.equal(copyRecipientsWhy(testTerm, [{ to: { ok: [] } }, { to: { ok: ["advisor@example.edu"] } }]), null, "on once one row has a To");
  // the pointer names a real panel of the Settings page
  const settingsPage = readFileSync(new URL("../app/(app)/settings/page.tsx", import.meta.url), "utf8");
  assert.match(settingsPage, /<Panel title="Advisor addresses"/);
});

// Review 8.2 #10: with no program row (no program has students in the files' run, so programs and rows are []) the
// reason read "No To address yet · add one under Settings › Advisor emails or type it here." next to the table's "No
// program has students in this run." There is no field to type into, so there is no copy reason; the panel keeps the
// button off and the main button's line says why (export-page.test.mjs).
test("copyRecipientsWhy: no program row, no reason to add an address, on any term", () => {
  const { copyRecipientsWhy } = emailLog;
  assert.equal(copyRecipientsWhy(false, []), null);
  assert.equal(copyRecipientsWhy(true, []), null);
});

// Round 9 (C4): this term's own To/CC (typed on Export, saved for the term) comes first, on a Test term too; Settings
// and the files still never fill a Test term.
test("recipientsFor: this term's own row first (Test term too), then the older override, Settings, the files", () => {
  const p = { name: "BIDA", advisorEmails: "files@andrew.cmu.edu", directorEmails: "dir@andrew.cmu.edu" };
  const settings = { BIDA: { to: "set@andrew.cmu.edu", cc: "setdir@andrew.cmu.edu" } };
  const own = { to: " own@andrew.cmu.edu ", cc: "" };
  assert.deepEqual(recipientsFor({ ...p, termRecipients: own }, settings, "term@andrew.cmu.edu"), { to: "own@andrew.cmu.edu", cc: "", source: "term" }, "as typed: an empty CC stays empty");
  assert.deepEqual(recipientsFor({ ...p, termRecipients: own }, settings, null, { testTerm: true }), { to: "own@andrew.cmu.edu", cc: "", source: "term" });
  assert.deepEqual(recipientsFor({ ...p, termRecipients: null }, settings, null, { testTerm: true }), { to: "", cc: "", source: "none" });
  assert.deepEqual(recipientsFor({ ...p, termRecipients: null }, settings), { to: "set@andrew.cmu.edu", cc: "setdir@andrew.cmu.edu", source: "settings" });
  const { startingRecipients } = emailLog;
  const rows = startingRecipients([{ ...p, termRecipients: own }, { name: "MAM", advisorEmails: "", directorEmails: "" }], settings, { testTerm: true });
  assert.deepEqual(rows, { BIDA: { to: "own@andrew.cmu.edu", cc: "" }, MAM: { to: "", cc: "" } });
});
