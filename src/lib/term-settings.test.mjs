// node --test src/lib/term-settings.test.mjs — round 9 (C1): the term fields autosave writes through PATCH
// /api/terms/{t}: Build settings (settingsDefaults), per-program unit targets and this term's own email To/CC
// (programRecipients), through the REAL route handler on the in-memory Firestore. Who may (editors and up, not
// viewers), which term status (open; To/CC also on a final term, never on an archived one), merge by program (null
// clears one), every value checked first, and a save that changes nothing writes nothing (no chain entry either) and
// never bumps the live doc. Synthetic addresses only.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { isEditorTermPatch, UNIT_TARGET_MAX } = await import("./store.ts");
const { chain, meter, seqOf } = await import("./chain-test.mjs");
const { personalExemptionAnswersRef } = await import("./personal-exemptions.ts");

const API = new URL("../app/api/", import.meta.url);
const R = { term: await import(new URL("terms/[termId]/route.ts", API).href) };
const VIEWER = "vera@school.edu";

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  env.seed(`access/${VIEWER}`, { role: "viewer", name: null, addedBy: fx.SUPER, addedAt: fx.past(10), updatedBy: fx.SUPER, updatedAt: fx.past(10) });
  env.seed(`workspaces/ws1/members/${VIEWER}`, { role: "editor", invitedBy: fx.ERIN, createdAt: fx.past(5) });
  env.seed(`users/${VIEWER}`, { personalWorkspaceId: null, workspaceIds: ["ws1"], createdAt: fx.past(5), updatedAt: fx.past(5) });
  for (const e of [fx.ERIN, fx.ED, VIEWER]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
}
const patch = (body, { email = fx.ED, termId = "t1" } = {}) => fx.call(R.term, "PATCH", { email, params: { termId }, body }, env);
const ok = (r, status = 200) => assert.equal(r.status, status, `${r.status} ${r.text.slice(0, 300)}`);
const term = (id = "t1") => env.db.read(`terms/${id}`);
const lastEntry = () => chain(env).at(-1);

test("isEditorTermPatch: the editor fields, never with a status", () => {
  for (const k of ["advisorEmails", "secretVerifier", "settingsDefaults", "unitTargets", "programRecipients", "exemptRules"]) assert.ok(isEditorTermPatch({ [k]: {} }), k);
  assert.ok(!isEditorTermPatch({ status: "archived" }));
  assert.ok(!isEditorTermPatch({ status: "archived", settingsDefaults: {} }), "a status makes it the admin's patch");
  assert.ok(!isEditorTermPatch({}));
});

test("settingsDefaults: an editor saves them (one term.updated entry, before and after); the same again writes nothing", async () => {
  fresh();
  const seq = seqOf(env);
  const r = await patch({ settingsDefaults: { weightBalance: 12, rebalance: false } });
  ok(r);
  assert.deepEqual(r.json.term.settingsDefaults, { weightBalance: 12, rebalance: false });
  assert.deepEqual(term().settingsDefaults, { weightBalance: 12, rebalance: false });
  assert.equal(seqOf(env), seq + 1);
  const e = lastEntry();
  assert.equal(e.type, "term.updated");
  assert.deepEqual(e.details.fields, ["settingsDefaults"]);
  assert.deepEqual(e.details.settingsDefaults, { before: {}, after: { weightBalance: 12, rebalance: false } });
  // the same value again (keys in another order): no write, no entry, the term as it is
  const m = await meter(env, () => patch({ settingsDefaults: { rebalance: false, weightBalance: 12 } }));
  ok(m.result);
  assert.equal(seqOf(env), seq + 1, "no chain entry for a save that changes nothing");
  assert.ok(!m.written.some((p) => p.startsWith("terms/")), `no term write: ${m.written.join(", ")}`);
  // never a live bump: open tabs don't refetch while someone types
  await patch({ settingsDefaults: { weightBalance: 13 } });
  assert.equal(env.db.read("term_live/t1"), undefined);
});

// Review round 9: the whole object replaced the saved one, so tab B (opened before tab A's save) put back A's older
// value for the setting B never touched. The server merges by key, and Build sends only what changed.
test("settingsDefaults: merged by key, so one tab's change never undoes another tab's", async () => {
  fresh();
  ok(await patch({ settingsDefaults: { weightMini: 5 } })); // tab A
  ok(await patch({ settingsDefaults: { weightBalance: 12 } })); // tab B, opened before A saved
  assert.deepEqual(term().settingsDefaults, { weightMini: 5, weightBalance: 12 });
  const e = lastEntry();
  assert.deepEqual(e.details.settingsDefaults, { before: { weightMini: 5 }, after: { weightMini: 5, weightBalance: 12 } });
  // a whole object still sets every key it names
  const all = { weightBalance: 10, weightOverCapacity: 60, weightMini: 3, weightLongDay: 4, maxDaySpanMinutes: 480, weightDayStack: 1, rebalance: true, seed: 7 };
  ok(await patch({ settingsDefaults: all }));
  assert.deepEqual(term().settingsDefaults, all);
  // re-pinned 2026-11-10: "Allow seats over the max" is gone. An old tab may still send allowOverCapacity (it used to
  // be one of these keys): accepted, whatever its value, and dropped, never a 400
  for (const value of [true, false]) ok(await patch({ settingsDefaults: { ...all, allowOverCapacity: value } }));
  assert.deepEqual(term().settingsDefaults, all);
  // PR #139 LOW 6: a stored retired key is dropped on the next write
  env.seed("terms/t1", { ...term(), settingsDefaults: { ...all, allowOverCapacity: true } });
  ok(await patch({ settingsDefaults: { weightBalance: 11 } }));
  assert.equal("allowOverCapacity" in term().settingsDefaults, false);
  assert.equal(term().settingsDefaults.weightBalance, 11);
});

test("settingsDefaults: unknown keys, wrong types and values outside the engine's bounds are refused, nothing written", async () => {
  fresh();
  const seq = seqOf(env);
  for (const [body, re] of [
    [{ nonsense: 1 }, /is not a build setting/],
    [{ weightBalance: "12" }, /invalid value/],
    [{ rebalance: 1 }, /invalid value/],
    [{ weightBalance: 99 }, /whole number from 1 to 30/],
    [{ maxDaySpanMinutes: 480.5 }, /whole number from 240 to 720/],
  ]) {
    const r = await patch({ settingsDefaults: body });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.json.error, re);
  }
  assert.deepEqual(term().settingsDefaults, {});
  assert.equal(seqOf(env), seq);
});

test("unitTargets: merged by program, null clears one, whole numbers 1-400 only", async () => {
  fresh();
  ok(await patch({ unitTargets: { BIDA: 36 } }));
  ok(await patch({ unitTargets: { MAM: 48 } }));
  assert.deepEqual(term().unitTargets, { BIDA: 36, MAM: 48 }, "the second save keeps the first program");
  const e = lastEntry();
  assert.deepEqual(e.details.unitTargets, { programs: ["MAM"], before: { MAM: null }, after: { MAM: 48 } }, "only the changed program");
  ok(await patch({ unitTargets: { BIDA: null } }));
  assert.deepEqual(term().unitTargets, { MAM: 48 });
  for (const v of [0, UNIT_TARGET_MAX + 1, 1.5, "36", -4]) {
    const r = await patch({ unitTargets: { MAM: v } });
    assert.equal(r.status, 400, String(v));
    assert.match(r.json.error, /MAM: a unit target is a whole number from 1 to 400/);
  }
  assert.deepEqual(term().unitTargets, { MAM: 48 });
  const seq = seqOf(env);
  ok(await patch({ unitTargets: { MAM: 48, BIDA: null } })); // the same, and clearing what is not set
  assert.equal(seqOf(env), seq, "nothing changed: no entry");
});

test("programRecipients: merged by program, addresses checked first; a final term still takes them, an archived one never", async () => {
  fresh();
  const r = await patch({ programRecipients: { BIDA: { to: "adv.one@school.edu, adv.two@school.edu", cc: "" } } });
  ok(r);
  assert.deepEqual(r.json.term.programRecipients, { BIDA: { to: "adv.one@school.edu, adv.two@school.edu", cc: "" } });
  ok(await patch({ programRecipients: { MAM: { to: "", cc: "dir@school.edu" } } }));
  assert.deepEqual(Object.keys(term().programRecipients), ["BIDA", "MAM"]);
  // a bad address anywhere: 400 naming it, nothing written (the good row in the same body included)
  const seq = seqOf(env);
  const badOne = await patch({ programRecipients: { BIDA: { to: "adv.three@school.edu", cc: "" }, MAM: { to: "not-an-address", cc: "" } } });
  assert.equal(badOne.status, 400);
  assert.match(badOne.json.error, /MAM: not an email address: not-an-address/);
  assert.equal(term().programRecipients.BIDA.to, "adv.one@school.edu, adv.two@school.edu");
  assert.equal(seqOf(env), seq);
  // round 9: null (an emptied row on Export) clears the program's row, so Settings and the files fill it again
  ok(await patch({ programRecipients: { MAM: null } }));
  assert.deepEqual(Object.keys(term().programRecipients), ["BIDA"]);
  // a final term: To/CC yes (its files are sent then), Build settings and unit targets no
  ok(await patch({ programRecipients: { BIDA: { to: "adv.one@school.edu", cc: "" } } }, { termId: "tpast" }));
  assert.equal((await patch({ settingsDefaults: { weightBalance: 12 } }, { termId: "tpast" })).status, 409);
  assert.equal((await patch({ unitTargets: { BIDA: 36 } }, { termId: "tpast" })).status, 409);
  // an archived term: nothing
  env.seed("terms/t2", { ...term("t2"), status: "archived" });
  const archived = await patch({ programRecipients: { BIDA: { to: "adv.one@school.edu", cc: "" } } }, { termId: "t2" });
  assert.equal(archived.status, 409);
  assert.match(archived.json.error, /archived/);
});

test("who: editors and admins save; a viewer is refused before anything is read or written", async () => {
  fresh();
  ok(await patch({ unitTargets: { BIDA: 36 } }, { email: fx.ERIN }));
  ok(await patch({ unitTargets: { BIDA: 40 } }, { email: fx.ED }));
  const seq = seqOf(env);
  for (const body of [{ settingsDefaults: { weightBalance: 12 } }, { unitTargets: { BIDA: 30 } }, { programRecipients: { BIDA: { to: "adv.one@school.edu", cc: "" } } }]) {
    assert.equal((await patch(body, { email: VIEWER })).status, 403, Object.keys(body)[0]);
  }
  assert.equal(term().unitTargets.BIDA, 40);
  assert.equal(seqOf(env), seq);
  // archive and delete stay the admin's
  assert.equal((await patch({ status: "archived" }, { email: fx.ED })).status, 403);
});

// ---------- round 10 (K3): a new term copies the unit targets, the To/CC and (when ticked) the section maxes ----------
const TERMS = await import(new URL("terms/route.ts", API).href);
const create = (body, email = fx.ERIN) => fx.call(TERMS, "POST", { email, body: { season: "Spring", year: 2028, dataMode: "real", ...body } }, env);
const SECTION_MAX = { "95-703 A": { max: 20, updatedBy: fx.ERIN, updatedAt: "2026-10-27T12:00:00.000Z" } };
function withSettings() {
  fresh();
  env.seed("terms/t1", {
    ...term("t1"),
    unitTargets: { BIDA: 36 },
    programRecipients: { BIDA: { to: "adv.one@school.edu", cc: "" } },
    sectionMax: SECTION_MAX,
  });
}

test("round 10 (K3): a new term copies the unit targets and the To/CC, records where from, and leaves the section maxes", async () => {
  withSettings();
  const seq = seqOf(env);
  const r = await create({ copyFromTermId: "t1" });
  ok(r, 201);
  const id = r.json.term.id;
  const doc = term(id);
  assert.deepEqual(doc.unitTargets, { BIDA: 36 });
  assert.deepEqual(doc.programRecipients, { BIDA: { to: "adv.one@school.edu", cc: "" } });
  assert.equal(doc.sectionMax, undefined, "not ticked: section letters change between terms");
  assert.deepEqual(doc.copiedFrom, { termId: "t1", name: "Fall 2027", fields: ["unitTargets", "programRecipients"] });
  assert.deepEqual(r.json.term.copiedFrom, doc.copiedFrom, "the answer says so too");
  const created = chain(env).filter((e) => e.seq > seq && e.type === "term.created");
  assert.equal(created.length, 1);
  assert.deepEqual(created[0].details.copiedFields, ["unitTargets", "programRecipients"]);
  const rows = env.db.list(`terms/${id}/audit`);
  assert.deepEqual(rows.find((x) => x.action === "term_created").meta.copiedFields, ["unitTargets", "programRecipients"]);
});

test("exemption answers merge per account and exact cell and never copy into another term", async () => {
  fresh();
  const STATS = "MSPPM|90-707;90-711;90-777";
  const ECON = "MSPPM|90-710;90-709";
  const own = (email = fx.ED) => env.db.read(personalExemptionAnswersRef("t1", `uid-${email}`).path)?.exemptRules;
  const get = (email) => fx.call(R.term, "GET", { email, params: { termId: "t1" } }, env);
  ok(await patch({ exemptRules: { [STATS]: "first_only" } }, { email: fx.ERIN }));
  assert.deepEqual(own(fx.ERIN), { [STATS]: "first_only" });
  assert.equal((await get(fx.ED)).json.term.exemptRules, undefined);
  ok(await patch({ exemptRules: { [STATS]: "whole", [ECON]: "whole" } }));
  assert.deepEqual(own(), { [STATS]: "whole", [ECON]: "whole" });
  assert.equal(lastEntry().type, "schedule.personal_exemptions_saved");
  assert.deepEqual(lastEntry().details, { count: 2 });
  ok(await patch({ exemptRules: { [STATS]: null } }));
  assert.deepEqual((await get(fx.ED)).json.term.exemptRules, { [ECON]: "whole" });
  assert.deepEqual((await get(fx.ERIN)).json.term.exemptRules, { [STATS]: "first_only" });
  // an unknown word is refused before anything is written
  const bad = await patch({ exemptRules: { [STATS]: "sometimes" } });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /an exempt rule is/);
  // a key that is not a program and its cell's courses (a bare program, as before the per-cell rule; one course) is refused
  for (const key of ["MSPPM", "MSPPM|90-707", "|90-707;90-711"]) {
    const r = await patch({ exemptRules: { [key]: "whole" } });
    assert.equal(r.status, 400, key);
    assert.match(r.json.error, /is not a program and its either-or courses/, key);
  }
  assert.deepEqual(own(), { [ECON]: "whole" }, "nothing written by a refused patch");
  // a viewer is refused
  assert.equal((await patch({ exemptRules: { [STATS]: "whole" } }, { email: VIEWER })).status, 403);
  env.seed("terms/t1", { ...term("t1"), exemptRules: { [STATS]: "first_only", "MSPPM|90-707;90-711": "whole" } });
  assert.deepEqual((await get(fx.ED)).json.term.exemptRules, { [ECON]: "whole" }, "legacy shared values cannot become personal answers");
  const r = await create({ copyFromTermId: "t1" });
  ok(r, 201);
  assert.equal(term(r.json.term.id).exemptRules, undefined);
  assert.ok(!term(r.json.term.id).copiedFrom?.fields.includes("exemptRules"));
});

test("review (2026-11-21): stored exempt answers have their own cap, so a term holding 100 answers for changed cells still saves a new one", async () => {
  // a key for a cell the Curriculum map has changed stays stored and is copied to each new term, and nothing in the app
  // clears it: under the programs' cap of 100 such a term could not save a new answer and every build that asks failed
  fresh();
  const stale = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`P${String(i).padStart(3, "0")}|90-707;90-7${String(i).padStart(2, "0")}`, "whole"]));
  const ref = personalExemptionAnswersRef("t1", `uid-${fx.ED}`);
  env.seed(ref.path, { exemptRules: stale });
  ok(await patch({ exemptRules: { "MSPPM|90-707;90-711;90-777": "first_only" } }));
  assert.equal(Object.keys(env.db.read(ref.path).exemptRules).length, 101);
  // the term's own cap: EXEMPT_RULES_MAX in all; one patch still names at most 100
  const { EXEMPT_RULES_MAX } = await import("./store.ts");
  assert.equal(EXEMPT_RULES_MAX, 500);
  const full = Object.fromEntries(Array.from({ length: EXEMPT_RULES_MAX }, (_, i) => [`Q${String(i).padStart(3, "0")}|90-707;90-711`, "whole"]));
  env.seed(ref.path, { exemptRules: full });
  const over = await patch({ exemptRules: { "MSPPM|90-707;90-711;90-777": "first_only" } });
  assert.equal(over.status, 400);
  assert.match(over.json.error, /A term keeps at most 500 either-or requirements here\./);
});

test("round 10 (K3): the section maxes come too only when ticked; copySectionMax must be true or false", async () => {
  withSettings();
  const r = await create({ copyFromTermId: "t1", copySectionMax: true });
  ok(r, 201);
  assert.deepEqual(term(r.json.term.id).sectionMax, SECTION_MAX);
  assert.deepEqual(term(r.json.term.id).copiedFrom.fields, ["unitTargets", "programRecipients", "sectionMax"]);
  const bad = await create({ copyFromTermId: "t1", copySectionMax: "yes", name: "Spring 2028 b" });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /copySectionMax must be true or false/);
  // nothing to copy from: no copied settings, no record
  const empty = await create({ name: "Spring 2028 c", copySectionMax: true });
  ok(empty, 201);
  const doc = term(empty.json.term.id);
  assert.equal(doc.copiedFrom, undefined);
  assert.equal(doc.unitTargets, undefined);
  assert.equal(doc.sectionMax, undefined);
  // round 10 (integration): a source with none of them set copies no empty maps and leaves no record
  fresh();
  const plainCopy = await create({ copyFromTermId: "t2" });
  ok(plainCopy, 201);
  assert.equal(term(plainCopy.json.term.id).copiedFrom, undefined);
  assert.equal(term(plainCopy.json.term.id).unitTargets, undefined);
  assert.equal(term(plainCopy.json.term.id).programRecipients, undefined);
  const { copiedSettings } = await import("./store.ts");
  assert.deepEqual(copiedSettings({ unitTargets: {}, programRecipients: { BIDA: { to: "a@school.edu", cc: "" } } }, true), {
    values: { programRecipients: { BIDA: { to: "a@school.edu", cc: "" } } },
    fields: ["programRecipients"],
  });
});

test("round 10 (K3): a copied setting changed by hand is no longer marked copied; a save that changes nothing keeps the mark", async () => {
  withSettings();
  const r = await create({ copyFromTermId: "t1" });
  ok(r, 201);
  const id = r.json.term.id;
  // the same targets again: nothing written, still copied
  ok(await patch({ unitTargets: { BIDA: 36 } }, { termId: id }));
  assert.deepEqual(term(id).copiedFrom.fields, ["unitTargets", "programRecipients"]);
  const seq = seqOf(env);
  const changed = await patch({ unitTargets: { BIDA: 40 } }, { termId: id });
  ok(changed);
  assert.deepEqual(term(id).copiedFrom, { termId: "t1", name: "Fall 2027", fields: ["programRecipients"] });
  assert.deepEqual(changed.json.term.copiedFrom.fields, ["programRecipients"], "the page's term loses the note at once");
  assert.deepEqual(lastEntry().details.fields, ["unitTargets"], "the chain names the setting, not the mark");
  assert.equal(seqOf(env), seq + 1);
  ok(await patch({ programRecipients: { BIDA: null } }, { termId: id }));
  assert.deepEqual(term(id).copiedFrom.fields, []);
});

test("round 10 (K3): the form ticks the section maxes only with a source; Build says where the unit targets came from", async () => {
  const { readFileSync } = await import("node:fs");
  const form = readFileSync(new URL("../components/NewTermForm.tsx", import.meta.url), "utf8");
  assert.match(form, /\.\.\.\(source && copySectionMax \? \{ copySectionMax: true \} : \{\}\),/);
  assert.match(form, /\{source && \(\s*<label[^>]*>\s*<input type="checkbox" checked=\{copySectionMax\}/);
  assert.match(form, /Also copy the section maxes set on the Rooms page/);
  assert.match(form, /the To\/CC per program for the message to paste/);
  // round 10 review's Workspace select stays: the copy choices are the chosen workspace's terms
  assert.match(form, /const copyChoices = pickWorkspace \? terms\.filter\(\(t\) => t\.workspaceId === workspaceId\) : terms;/);
  // round 10 (integration): Export's Email program files names copied To/CC too, until one is changed there
  const email = readFileSync(new URL("../app/(app)/exports/ProgramMessage.tsx", import.meta.url), "utf8");
  assert.match(email, /\{!testTerm && term\.copiedFrom\?\.fields\?\.includes\("programRecipients"\) && \(\s*<p className="small muted">\s*This term&apos;s own To\/CC were copied from \{term\.copiedFrom\.name\} when it was started\./);
  // and the e2e's kept-settings term is archived afterwards, so a second run against the same emulator starts clean
  const e2e = readFileSync(new URL("../../scripts/e2e.mjs", import.meta.url), "utf8");
  assert.match(e2e, /if \(r10k\.termId\) await call\("PATCH", `\/api\/terms\/\$\{r10k\.termId\}`, \{ status: "archived" \}\)/);
  const run = readFileSync(new URL("../app/(app)/run/page.tsx", import.meta.url), "utf8");
  assert.match(run, /\{term\.copiedFrom\?\.fields\?\.includes\("unitTargets"\) && \(\s*<p className="small muted">Copied from \{term\.copiedFrom\.name\} when this term was started\.<\/p>/);
  // a record without its list (hand-edited) is no copy, and an edit never fails on it
  const { copiedAfterEdit } = await import("./store.ts");
  assert.equal(copiedAfterEdit({ termId: "t1", name: "Fall 2027" }, ["unitTargets"]), null);
  assert.equal(copiedAfterEdit(undefined, ["unitTargets"]), null);
  assert.deepEqual(copiedAfterEdit({ termId: "t1", name: "Fall 2027", fields: ["unitTargets", "sectionMax"] }, ["sectionMax"]), { termId: "t1", name: "Fall 2027", fields: ["unitTargets"] });
});

// ---------- round 10 (K5): a settings save is in History too ----------
test("round 10 (K5): a save that changes the term's settings writes one term_settings_changed row with the chain's words; one that changes nothing writes none", async () => {
  fresh();
  const rows = () => env.db.list("terms/t1/audit").filter((x) => x.action === "term_settings_changed");
  ok(await patch({ unitTargets: { BIDA: 36 } }));
  ok(await patch({ unitTargets: { BIDA: 36 } })); // the same again
  ok(await patch({ settingsDefaults: { weightBalance: 12 } }));
  ok(await patch({ programRecipients: { BIDA: { to: "adv.one@school.edu", cc: "" } } }, { email: fx.ERIN }));
  const got = rows().sort((a, b) => a.meta.fields[0].localeCompare(b.meta.fields[0]));
  assert.deepEqual(got.map((x) => [x.actor, x.meta.fields]), [
    [fx.ERIN, ["programRecipients"]],
    [fx.ED, ["settingsDefaults"]],
    [fx.ED, ["unitTargets"]],
  ]);
  assert.deepEqual(got[2].meta.unitTargets, { programs: ["BIDA"], before: { BIDA: null }, after: { BIDA: 36 } });
  assert.deepEqual(got[1].meta.settingsDefaults, { before: {}, after: { weightBalance: 12 } });
  // each row says what its chain entry says, except a To/CC change: its programs, never the addresses (round 10,
  // integration: the row outlives the term's own To/CC and goes into every audit download)
  const entries = chain(env).filter((e) => e.type === "term.updated").map((e) => e.details);
  const { isDeepStrictEqual } = await import("node:util");
  for (const r of got.slice(1)) assert.ok(entries.some((d) => isDeepStrictEqual(d, r.meta)), JSON.stringify(r.meta));
  assert.deepEqual(got[0].meta, { fields: ["programRecipients"], programRecipients: { programs: ["BIDA"] } });
  assert.doesNotMatch(JSON.stringify(got[0].meta), /@/);
  assert.ok(entries.some((d) => JSON.stringify(d.programRecipients ?? {}).includes("adv.one@school.edu")), "the chain keeps the before/after");
  // the secret: its row says it was set, never its value
  ok(await patch({ secretVerifier: "a".repeat(64) }));
  const secret = rows().find((x) => x.meta.fields.includes("secretVerifier"));
  assert.deepEqual(secret.meta, { fields: ["secretVerifier"], secretVerifier: "set" });
  // refused saves write no row
  assert.equal((await patch({ unitTargets: { BIDA: 0 } })).status, 400);
  assert.equal((await patch({ unitTargets: { BIDA: 30 } }, { email: VIEWER })).status, 403);
  assert.equal(rows().length, 4);
});

// 2026-11-20 (the TBA question): the term's answer is a build setting of its own, saved by key like the others
test("settingsDefaults.placeTba: the TBA answer is saved and merged by key; a non-boolean is refused", async () => {
  fresh();
  ok(await patch({ settingsDefaults: { weightBalance: 12 } }));
  ok(await patch({ settingsDefaults: { placeTba: false } }));
  assert.deepEqual(term().settingsDefaults, { weightBalance: 12, placeTba: false });
  ok(await patch({ settingsDefaults: { placeTba: true } }));
  assert.equal(term().settingsDefaults.placeTba, true);
  for (const v of ["no", 0, null]) {
    const r = await patch({ settingsDefaults: { placeTba: v } });
    assert.equal(r.status, 400, String(v));
    assert.match(r.json.error, /invalid value/);
  }
  assert.deepEqual(term().settingsDefaults, { weightBalance: 12, placeTba: true });
});
