// node --test src/lib/whole-cuts.test.mjs — round 8 (review of PR 170): a text the app cuts to a length is cut before a
// character, never inside an emoji (a character outside the BMP is two UTF-16 units). A cut by unit kept the emoji's
// first half, a lone half of a surrogate pair: Firestore refuses one in a short text (a raw 500) and stores U+FFFD in
// its place in a longer one. The pages cut what they send (choices.ts cutWhole), the server cuts what it stores the same
// way, and a text a tab opened before round 8 still cuts by unit is kept up to the emoji (store.ts withoutCutHalf). The
// refusals of any other lone half are pinned on the emulator (tests/live-emulator.test.mjs, round 8).
// Round 9 (review of round 8): cutWhole kept a pair of halves together but cut inside an emoji made of several code
// points (a flag, a family joined with ZWJ, a skin tone); it now cuts at a grapheme's start (Intl.Segmenter), so every
// text cut with it keeps each character whole or leaves it out whole.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import "./ts-resolve.mjs";

const EMOJI = "\u{1F393}"; // two UTF-16 units
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("round 8: the texts the app sends are cut before a character: cited rows, error reports, the convert's lines, an Ask plan's request, a choice's group id", async () => {
  const { withCitations } = await import("./api.ts");
  const kept = withCitations({ citations: [`${"c".repeat(199)}${EMOJI}`, "short"] }).citations;
  assert.deepEqual(kept, ["c".repeat(199), "short"], "a cited row with an emoji across its 200th unit is kept up to it");

  const { clientReport, CLIENT_MESSAGE_MAX, CLIENT_STACK_MAX } = await import("./client-errors.ts");
  const err = new Error(`${"m".repeat(CLIENT_MESSAGE_MAX - 1)}${EMOJI}`);
  err.name = `${"N".repeat(59)}${EMOJI}`;
  err.stack = `${"s".repeat(CLIENT_STACK_MAX - 1)}${EMOJI}`;
  const report = clientReport(err, "", "/run");
  assert.deepEqual([report.message, report.name, report.stack], ["m".repeat(CLIENT_MESSAGE_MAX - 1), "N".repeat(59), "s".repeat(CLIENT_STACK_MAX - 1)]);

  const { convertReportIssues } = await import("../app/(app)/upload/upload-state.ts");
  const line = `row left out ${"x".repeat(386)}${EMOJI} more`; // the emoji is the 400th and 401st units
  assert.equal(line.indexOf(EMOJI), 399);
  assert.deepEqual(convertReportIssues([line], undefined).map((i) => i.message), [line.slice(0, 399)]);

  const { parseAskPlanRecord } = await import("./ask-plan.ts");
  const intents = [{ kind: "move", andrewId: "x00000003", course: "95-703", to: "95-703 C" }];
  assert.equal(parseAskPlanRecord({ id: "0123456789abcdef", request: `${"q".repeat(299)}${EMOJI}`, intents }).request, "q".repeat(299));

  // a choice's group id ("choice_<program>_<courses>", at most 40 units) with an emoji across its 40th unit
  const { applyChoices } = await import("./choices.ts");
  const program = `${"P".repeat(32)}${EMOJI}`;
  const ds = {
    v: 1,
    sections: [],
    students: [{ andrewId: "zzstu001", program }],
    programs: [{ name: program, coreCourses: ["90-819", "95-888"], coreUnitTarget: 0, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    exemptions: {},
    placements: {},
    placementGroups: [],
  };
  const it = { id: `${program}|90-819+95-888`, program, courses: ["90-819", "95-888"], options: [], sources: [] };
  const out = applyChoices(ds, [it], [{ itemId: it.id, program, courses: it.courses, pick: "90-819", decidedBy: "erin@andrew.cmu.edu", decidedAt: "2026-10-19T12:00:00Z", scope: "item", override: true }]);
  assert.deepEqual(out.placementGroups.map((g) => g.id), [`choice_${"P".repeat(32)}`], "the id ends before the emoji");
  assert.ok(!LONE.test(JSON.stringify(out.placementGroups)));
});

test("round 8: the pages that send a cut text cut it with cutWhole (Ask's reason and request, an advisor's Ask reason, a build's and a re-import's warnings, a missing file's reason)", () => {
  const box = src("../components/AskBox.tsx");
  assert.match(box, /reason: cutWhole\(`Ask: \$\{turn\.request \?\? ""\}`, 300\),/);
  assert.match(box, /request: cutWhole\(turn\.request \?\? "", 300\),/);
  const apply = src("./ask-apply.ts");
  assert.match(apply, /reason: cutWhole\(`Ask: \$\{request\}`, 300\),/);
  assert.match(apply, /request: cutWhole\(request, 300\),/);
  assert.match(src("../app/advisor/[termId]/page.tsx"), /reason: cutWhole\(`From Ask: \$\{q\}`, 500\),/);
  assert.match(src("../app/(app)/run/page.tsx"), /result\.warnings\.map\(\(w\) => cutWhole\(w, WARNING_MAX_CHARS\)\)/);
  assert.match(src("./build-schedule.ts"), /result\.warnings\.map\(\(w\) => cutWhole\(w, WARNING_MAX_CHARS\)\)/);
  assert.match(src("../app/(app)/upload/StoreSchedulePanel.tsx"), /cutWhole\(`\$\{w\.row \? `Row \$\{w\.row\}: ` : ""\}\$\{w\.message\}`, 300\)/);
  const archive = src("./auto-archive.ts");
  assert.match(archive, /const reasonOf = \(e: unknown, fallback: string\): string => cutWhole\(/);
  assert.match(archive, /reason: cutWhole\(reason, 300\) \}, d\);/);
  // and no cut by unit is left on those lines
  for (const [file, text] of [["AskBox.tsx", box], ["ask-apply.ts", apply], ["auto-archive.ts", archive]]) {
    assert.doesNotMatch(text, /`Ask: \$\{[^`]*\}`\.slice\(0, 300\)|request \?\? ""\)\.slice\(0, 300\)|request\.slice\(0, 300\)|\.slice\(0, 300\);\n|reason\.slice\(0, 300\)/, file);
  }
});

test("round 8: the error log drops a lone half from a reported message and cuts before a character", async () => {
  const EL = await import("./error-log.ts");
  assert.equal(EL.scrub("half\ud800 broke"), "half broke", "a lone half goes, as control characters do");
  const cut = EL.scrub(`cut ${"e".repeat(114)}${EMOJI} more words`); // the emoji is across the 119th unit
  assert.ok(!LONE.test(cut), JSON.stringify(cut));
  assert.equal(cut, `cut ${"e".repeat(114)}…`);
  assert.ok(cut.length <= EL.ERROR_MESSAGE_MAX);
});

// ---------- through the real routes on the in-memory Firestore ----------
const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const ungz = (b) => JSON.parse(gunzipSync(b).toString());
const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  runs: await route("terms/[termId]/runs"),
  datasets: await route("terms/[termId]/datasets"),
  versions: await route("terms/[termId]/runs/[runId]/versions"),
  files: await route("files"),
  advisors: await route("access/advisors"),
};
const t1 = { termId: "t1" };
let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED, "new.adv@school.edu"]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const ok = (r, status) => assert.equal(r.status, status, `${r.status} ${r.text.slice(0, 300)}`);
const newDocs = (coll, old = []) => env.db.list(coll).filter((d) => !old.includes(d.id));

test("round 8: a build's warning and an acknowledged line a tab opened before round 8 cut inside an emoji are kept up to it; any other lone half refuses the build in words", async () => {
  fresh();
  const body = (extra) => ({ kind: "engine", datasetId: "ds1", settings: {}, programs: [], baseRunId: "r1", assignments: fx.assignments(), unplaced: fx.unplaced(), summary: fx.SUMMARY, ...extra });
  const refused = await call(R.runs, "POST", { email: fx.ERIN, params: t1, body: body({ warnings: ["w\ud800x"] }) });
  assert.deepEqual([refused.status, refused.json.error], [400, "This request holds half of a character (part of an emoji), so nothing was saved."]);
  assert.deepEqual(newDocs("terms/t1/runs", ["r1"]), [], "nothing written");
  // the old run page cut a warning at WARNING_MAX_CHARS (4000) units; Upload cut a convert line at 400
  const r = await call(R.runs, "POST", { email: fx.ERIN, params: t1, body: body({ warnings: [`${"w".repeat(3999)}\ud83d`], acknowledgedWarnings: [`${"a".repeat(399)}\ud83d`] }) });
  ok(r, 201);
  const [run] = newDocs("terms/t1/runs", ["r1"]);
  assert.deepEqual(run.warnings, ["w".repeat(3999)]);
  const created = env.db.list("terms/t1/audit").find((e) => e.action === "run_created");
  assert.deepEqual(created.meta.acknowledgedWarnings, ["a".repeat(399)]);
});

test("round 8: a convert line a tab opened before round 8 cut inside an emoji is kept up to it; a lone half anywhere else in the files refuses the upload in words", async () => {
  fresh();
  const ds2 = (edit = (d) => d) => {
    const d = fx.dataset();
    d.sections[2].capacity = 2; // another dataset than ds1
    return edit(d);
  };
  const post = (body) => call(R.datasets, "POST", { email: fx.ERIN, params: t1, body });
  const FILES = "These files hold half of a character (part of an emoji), so nothing was saved.";
  for (const body of [
    { dataset: ds2((d) => ((d.students[0].name = "Ada\ud800"), d)), importReport: { errors: [], warnings: [] }, inputs: {} },
    { dataset: ds2(), importReport: { errors: [], warnings: [{ file: null, row: null, message: "w\ud800x" }] }, inputs: {} },
  ]) {
    const r = await post(body);
    assert.deepEqual([r.status, r.json?.error], [400, FILES], r.text.slice(0, 200));
  }
  assert.equal(env.db.read("terms/t1").latestDatasetId, "ds1", "nothing written");
  const r = await post({ dataset: ds2(), importReport: { errors: [], warnings: [{ file: null, row: null, message: `${"w".repeat(399)}\ud83d` }] }, inputs: {} });
  ok(r, 201);
  const stored = env.db.read(`terms/t1/datasets/${r.json.datasetId}`);
  assert.deepEqual(stored.importReport.warnings.map((w) => w.message), ["w".repeat(399)]);
});

test("round 8: what the server cuts to store, it cuts before a character: a hand batch's reason, a cited row, an Ask plan's request, an advisor's name and note, a missing file's reason", async () => {
  fresh();
  const P = await import("./ask-plan.ts");
  const post = (body) => call(R.versions, "POST", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body });
  const lock = [{ kind: "lock", andrewId: "x00000003", course: "95-703" }];
  let old = env.db.list("terms/t1/runs/r1/versions").map((v) => v.id);
  // a hand batch's reason, cut at 300 units, and its cited rows, cut at 200
  ok(await post({ kind: "batch", baseVersionId: "v1", reason: `${"r".repeat(299)}${EMOJI}`, actions: lock, citations: [`${"c".repeat(199)}${EMOJI}`] }), 201);
  let [v] = newDocs("terms/t1/runs/r1/versions", old);
  assert.equal(v.reason, "r".repeat(299));
  const batch = env.db.list("terms/t1/audit").find((e) => e.action === "batch");
  assert.deepEqual(batch.meta.citations, ["c".repeat(199)]);
  // an Ask plan's request, kept at 300 units with the version
  old = env.db.list("terms/t1/runs/r1/versions").map((x) => x.id);
  const head = env.db.read("terms/t1/runs/r1").headVersionId;
  const assignments = ungz(env.db.read(`terms/t1/runs/r1/versions/${head}`).assignments);
  const unplaced = ungz(env.db.read(`terms/t1/runs/r1/versions/${head}`).unplaced);
  const plan = P.expandAskIntents([{ kind: "move", andrewId: "x00000004", course: "95-703", to: "95-703 C" }], fx.dataset(), assignments, unplaced, fx.dataset().students, head);
  assert.equal(plan.rows.length, 1, JSON.stringify(plan.skipped));
  const request = `${"q".repeat(299)}${EMOJI}`;
  ok(await post({ kind: "batch", baseVersionId: head, reason: `Ask: ${request.slice(0, 200)}`, actions: plan.rows.flatMap((x) => x.actions), via: "ask", plan: { id: plan.id, request, intents: plan.intents } }), 201);
  [v] = newDocs("terms/t1/runs/r1/versions", old);
  assert.equal(v.plan.request, "q".repeat(299));

  // an advisor's name at 80 units and note at 300
  const ymd = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
  ok(await call(R.advisors, "POST", { email: fx.ERIN, body: { action: "add", email: "new.adv@school.edu", programs: ["BIDA"], newestTermOnly: true, expiresYmd: ymd, access: "read", download: false, name: `${"N".repeat(79)}${EMOJI}`, note: `${"n".repeat(299)}${EMOJI}` } }), 201);
  const row = env.db.read("access/new.adv@school.edu");
  assert.deepEqual([row.name, row.note], ["N".repeat(79), "n".repeat(299)]);

  // a missing file's reason, cut at 300: one the page cut inside an emoji (a tab opened before round 8), and one the
  // server cuts
  const gap = (reason) => ({ termId: "t1", year: 2027, program: "BIDA", filename: "Fall-2027-summary.xlsx", source: "run", runId: "r1", kind: "summary.xlsx", failure: true, reason });
  for (const reason of [`${"r".repeat(299)}\ud83c`, `${"r".repeat(299)}${EMOJI}`]) {
    const r = await call(R.files, "POST", { email: fx.ERIN, body: gap(reason) });
    ok(r, 200);
    assert.equal(r.json.error, "r".repeat(299));
  }
  assert.deepEqual(env.db.list("archive_failures").map((f) => f.reason), ["r".repeat(299), "r".repeat(299)], "each record of the missing file keeps its reason whole");
});

test("round 8: an Ask plan's reason, a change applied from Ask and the cited rows of a change or an advisor's edit are cut before a character, never refused for it", async () => {
  fresh();
  const EDIE = "edie@school.edu"; // a BIDA advisor who can edit
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Edie Advisor" }));
  forgetNoAccess(EDIE);
  const P = await import("./ask-plan.ts");
  const changes = await route("terms/[termId]/changes");
  const advisorChanges = await route("advisor/terms/[termId]/changes");
  // an Ask plan's batch: its reason is "via assistant: " and the first 200 units of what the page sent, here cut
  // inside an emoji (be13ce6 stored the first half alone, which Firestore stores as U+FFFD)
  let old = env.db.list("terms/t1/runs/r1/versions").map((x) => x.id);
  const plan = P.expandAskIntents([{ kind: "move", andrewId: "x00000004", course: "95-703", to: "95-703 C" }], fx.dataset(), fx.assignments(), fx.unplaced(), fx.dataset().students, "v1");
  assert.equal(plan.rows.length, 1, JSON.stringify(plan.skipped));
  const request = `${"q".repeat(194)}${EMOJI} tail`;
  ok(await call(R.versions, "POST", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { kind: "batch", baseVersionId: "v1", reason: `Ask: ${request}`, actions: plan.rows.flatMap((x) => x.actions), via: "ask", plan: { id: plan.id, request, intents: plan.intents } } }), 201);
  let [v] = newDocs("terms/t1/runs/r1/versions", old);
  assert.equal(v.reason, `via assistant: Ask: ${"q".repeat(194)}`);
  assert.equal(v.plan.request, request);
  // its undo: "Undo Ask v2: " and the plan's request, cut at 300 units (edits.ts), here inside an emoji
  fresh();
  const revert = await route("terms/[termId]/changes/revert");
  const long = `${"q".repeat(286)}${EMOJI}${"z".repeat(12)}`; // 300 units, the emoji at 286 and 287
  const applied2 = await call(R.versions, "POST", { email: fx.ERIN, params: { termId: "t1", runId: "r1" }, body: { kind: "batch", baseVersionId: "v1", reason: `Ask: ${long.slice(0, 100)}`, actions: plan.rows.flatMap((x) => x.actions), via: "ask", plan: { id: plan.id, request: long, intents: plan.intents } } });
  ok(applied2, 201);
  ok(await call(revert, "POST", { email: fx.ERIN, params: t1, body: { versionId: applied2.json.version.id } }), 201);
  const undone = env.db.list("terms/t1/runs/r1/versions").find((x) => typeof x.reason === "string" && x.reason.startsWith("Undo Ask"));
  assert.equal(undone.reason, `Undo Ask v2: ${"q".repeat(286)}`);
  // one change applied from Ask: its reason is cut at 300 units and its cited rows at 200 (be13ce6 refused this
  // request, whole as it was, with "This request holds half of a character", and stored a cited row's first half)
  fresh();
  old = env.db.list("terms/t1/runs/r1/versions").map((x) => x.id);
  const r = await call(changes, "POST", { email: fx.ERIN, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: `${"r".repeat(299)}${EMOJI}`, baseVersionId: "v1", citations: [`${"c".repeat(199)}${EMOJI}`] } });
  ok(r, 201);
  [v] = newDocs("terms/t1/runs/r1/versions", old);
  assert.equal(v.reason, `Ask (${fx.ERIN}): ${"r".repeat(299)}`);
  const applied = env.db.list("terms/t1/audit").find((e) => e.action === "ask_change_applied");
  assert.deepEqual(applied.meta.citations, ["c".repeat(199)]);
  // an advisor's edit from Ask: its cited rows the same
  fresh();
  env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Edie Advisor" }));
  forgetNoAccess(EDIE);
  ok(await call(advisorChanges, "POST", { email: EDIE, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: "after the swap", baseVersionId: "v1", via: "ask", citations: [`${"c".repeat(199)}${EMOJI}`] } }), 201);
  const cited = [...env.db.list("terms/t1/audit_advisor"), ...env.db.list("terms/t1/audit")].filter((e) => e.meta?.citations).flatMap((e) => e.meta.citations);
  assert.deepEqual(cited, ["c".repeat(199)]);
  assert.ok(!cited.some((c) => LONE.test(c)));
});

test("round 9: cutWhole cuts at a grapheme's start: a flag, a family joined with ZWJ, a skin tone, a keycap and a letter with its accent are kept whole or left out whole, at every cut point", async () => {
  const { cutWhole } = await import("./choices.ts");
  const seg = new Intl.Segmenter("en", { granularity: "grapheme" });
  const clusters = { flag: "\u{1F1FA}\u{1F1F8}", family: "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}", skin: "\u{1F44D}\u{1F3FD}", keycap: "1\uFE0F\u20E3", accent: "e\u0301", pair: EMOJI };
  for (const [name, x] of Object.entries(clusters)) {
    assert.equal([...seg.segment(x)].length, 1, `${name} is one character`);
    const text = `${"a".repeat(10)}${x}b`;
    for (let cut = 10; cut <= 10 + x.length; cut++) {
      const out = cutWhole(text, cut);
      // the cut never falls inside the character: it is all there (at its last unit) or not at all
      assert.equal(out, cut === 10 + x.length ? `${"a".repeat(10)}${x}` : "a".repeat(10), `${name} cut at ${cut}`);
      assert.ok(!LONE.test(out));
    }
    assert.equal(cutWhole(text, text.length), text);
  }
  // the round 7 and 8 cases hold as they were
  assert.deepEqual([cutWhole("abc", 3), cutWhole("abcd", 3), cutWhole("ab😀", 3), cutWhole("ab😀", 4), cutWhole("a😀b", 3), cutWhole("", 0), cutWhole("abc", 0)], ["abc", "abc", "ab", "ab😀", "a😀", "", ""]);
  // the sites that cut with it: a cited row, an error report, an advisor's name (store.ts, client-errors.ts, advisor-store.ts)
  const { withCitations } = await import("./api.ts");
  assert.deepEqual(withCitations({ citations: [`${"c".repeat(198)}${clusters.flag}`] }).citations, ["c".repeat(198)]);
  const { clientReport, CLIENT_MESSAGE_MAX } = await import("./client-errors.ts");
  assert.equal(clientReport(new Error(`${"m".repeat(CLIENT_MESSAGE_MAX - 2)}${clusters.family}`), "", "/run").message, "m".repeat(CLIENT_MESSAGE_MAX - 2));
});

test("round 9: an advisor's edit, the advisor page's Ask apply and the approval of an advisor's request keep a composed reason whole at 500 units, never refused for it", async () => {
  const EDIE = "edie@school.edu";
  const advisorChanges = await route("advisor/terms/[termId]/changes");
  const advisorRequests = await route("advisor/terms/[termId]/requests");
  const staffRequests = await route("terms/[termId]/requests");
  const freshEdie = () => {
    fresh();
    env.seed(`access/${EDIE}`, fx.advisorDoc(["BIDA"], { access: "edit", download: true, name: "Edie Advisor" }));
    forgetNoAccess(EDIE);
  };
  const FLAG = "\u{1F1FA}\u{1F1F8}";
  for (const x of [EMOJI, FLAG]) {
    // the server writes "<Ask|Advisor> edit (<email>): <reason>" and keeps 500 UTF-16 units: here the character spans the
    // 500th and 501st (round 8 kept its first half, and createVersion refused the edit: "This request holds half …")
    for (const [via, pre] of [["ask", `Ask edit (${EDIE}): `], [undefined, `Advisor edit (${EDIE}): `]]) {
      freshEdie();
      const old = env.db.list("terms/t1/runs/r1/versions").map((v) => v.id);
      const at = 499 - pre.length;
      const reason = `${"a".repeat(at)}${x}${"b".repeat(15)}`;
      const r = await call(advisorChanges, "POST", { email: EDIE, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason, baseVersionId: "v1", ...(via ? { via, citations: [] } : {}) } });
      ok(r, 201);
      const [v] = newDocs("terms/t1/runs/r1/versions", old);
      assert.equal(v.reason, `${pre}${"a".repeat(at)}`, `${via ?? "advisor"} edit`);
    }
    // the advisor page's Ask apply: its reason is cutWhole("From Ask: " + the question, 500), then composed again
    freshEdie();
    const q = `${"q".repeat(470 - EMOJI.length)}${x} b`;
    const pageReason = (await import("./choices.ts")).cutWhole(`From Ask: ${q}`, 500);
    let old = env.db.list("terms/t1/runs/r1/versions").map((v) => v.id);
    ok(await call(advisorChanges, "POST", { email: EDIE, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: pageReason, baseVersionId: "v1", via: "ask", citations: [] } }), 201);
    let [v] = newDocs("terms/t1/runs/r1/versions", old);
    assert.ok(!LONE.test(v.reason) && v.reason.length <= 500 && `Ask edit (${EDIE}): ${pageReason}`.startsWith(v.reason));
    // an advisor's request, approved: "Advisor request (<email>): <reason>" (round 8 refused every approval of it, and
    // the request stayed pending)
    freshEdie();
    const pre = `Advisor request (${EDIE}): `;
    const filed = await call(advisorRequests, "POST", { email: EDIE, params: t1, body: { student: "x00000003", course: "95-703", to: "95-703 C", reason: `${"a".repeat(499 - pre.length)}${x}${"b".repeat(15)}` } });
    ok(filed, 201);
    old = env.db.list("terms/t1/runs/r1/versions").map((v) => v.id);
    ok(await call(staffRequests, "POST", { email: fx.ERIN, params: t1, body: { id: filed.json.request.id, action: "approve" } }), 200);
    assert.equal(env.db.read(`terms/t1/change_requests/${filed.json.request.id}`).status, "approved");
    [v] = newDocs("terms/t1/runs/r1/versions", old);
    assert.equal(v.reason, `${pre}${"a".repeat(499 - pre.length)}`);
  }
});

test("round 9: Settings › Advisor addresses refuses a lone half in words and keeps a program, an address and a filed copy's program whole; rooms and an advisor's note are cut whole", async () => {
  fresh();
  const recipients = await route("settings/program-recipients");
  const patch = (body) => call(recipients, "PATCH", { email: fx.ERIN, body: { workspaceId: "ws1", ...body } });
  const HALF = "This request holds half of a character (part of an emoji), so nothing was saved.";
  // a lone half in a program, in an address, in the whole map: refused in words, nothing written (round 8: a raw 500
  // on the emulator, Firestore refusing the write)
  const before = env.db.read("workspaces/ws1").programRecipients ?? null;
  for (const body of [
    { programRecipientsPatch: { "BIDA\ud800": { to: "adv@school.edu", cc: "" } } },
    { programRecipientsPatch: { BIDA: { to: "adv\udc00@school.edu", cc: "" } } },
    { programRecipients: { "B\ud800": { to: "adv@school.edu", cc: "" } } },
    { programRecipientsPatch: { "BIDA\ud800": null } },
  ]) {
    const r = await patch(body);
    assert.deepEqual([r.status, r.json?.error], [400, HALF], JSON.stringify(body));
  }
  assert.deepEqual(env.db.read("workspaces/ws1").programRecipients ?? null, before);
  // a well-formed program of 41 units with an emoji across its 40th: kept up to the emoji (round 8 stored U+FFFD);
  // cleared by the same name
  const program = `${"P".repeat(39)}${EMOJI}`;
  let r = await patch({ programRecipientsPatch: { [program]: { to: "adv@school.edu", cc: "" } } });
  ok(r, 200);
  assert.deepEqual(Object.keys(env.db.read("workspaces/ws1").programRecipients), ["P".repeat(39)]);
  r = await patch({ programRecipientsPatch: { [program]: null } });
  ok(r, 200);
  assert.deepEqual(Object.keys(env.db.read("workspaces/ws1").programRecipients ?? {}), []);
  const { cleanProgramRecipients, markTestTerm } = await import("./program-message.ts");
  const to = `${"a".repeat(1999)}${EMOJI}`; // 2001 units: the emoji across the 2000th
  assert.deepEqual(cleanProgramRecipients({ [`${"Q".repeat(38)}\u{1F1FA}\u{1F1F8}`]: { to, cc: to } }), { ["Q".repeat(38)]: { to: "a".repeat(1999), cc: "a".repeat(1999) } });
  const marked = markTestTerm({ subject: "x".repeat(400), body: "y" }, true);
  assert.ok(!LONE.test(marked.subject) && !LONE.test(marked.body));

  // a filed copy's program, cut at 40 units: stored and answered whole (round 8 stored U+FFFD and answered a lone half)
  r = await call(R.files, "POST", { email: fx.ERIN, body: { termId: "t1", year: 2027, program, filename: "Fall-2027-summary.xlsx", source: "run", runId: "r1", kind: "summary.xlsx", contentBase64: Buffer.from("PK").toString("base64") } });
  if (r.status === 201) {
    assert.equal(r.json.file.program, "P".repeat(39));
    assert.ok(env.db.list("archives").every((a) => a.program !== `${"P".repeat(39)}\ud83c`));
  }
  const gap = await call(R.files, "POST", { email: fx.ERIN, body: { termId: "t1", year: 2027, program, filename: "Fall-2027-summary.xlsx", source: "run", runId: "r1", kind: "summary.xlsx", failure: true, reason: "no file" } });
  ok(gap, 200);
  const filed = env.db.list("archive_failures").map((f) => f.program);
  assert.ok(filed.length >= 1 && filed.every((p) => p === "P".repeat(39)), JSON.stringify(filed));

  // rooms: a stored room name and a room sent with a convert, cut at 80 units; an advisor's note shown at its cap
  const { roomSheetRooms, roomOverrides, ROOM_NAME_MAX } = await import("./rooms.ts");
  const room = `${"R".repeat(ROOM_NAME_MAX - 1)}${EMOJI}`;
  assert.deepEqual(roomSheetRooms([{ room, seats: 30 }]).map((x) => x.room), ["R".repeat(ROOM_NAME_MAX - 1)]);
  assert.deepEqual(roomOverrides([{ room, seats: 30 }]), [{ room: "R".repeat(ROOM_NAME_MAX - 1), seats: 30 }]);
  const { parseAdvisorDoc, ADVISOR_NOTE_MAX } = await import("./advisors.ts");
  assert.equal(parseAdvisorDoc("a@school.edu", { role: "advisor", note: `${"n".repeat(ADVISOR_NOTE_MAX - 1)}${EMOJI}` }).note, "n".repeat(ADVISOR_NOTE_MAX - 1));
});
