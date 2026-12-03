// node --test src/lib/event-words.test.mjs — round 9 (QA U3, U17): audit and access-log actions in plain words, never
// an underscore or an arrow; and the Details toggle that keeps run and version numbers off the page until asked. Round
// 10 (F7): the chain's event types in words too, and every operator.* and monitor.* type the server writes has its own.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "./ts-resolve.mjs";

const W = await import("./event-words.ts");

const src = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const RAW = /_|->|→/;

/** Every member of a string-literal union type in types.ts (`export type Name = | "a" | "b";`). */
function unionMembers(name) {
  const m = src("./types.ts").match(new RegExp(`export type ${name} =([^;]*);`));
  assert.ok(m, `types.ts declares ${name}`);
  return [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
}

test("the words QA asked for", () => {
  assert.equal(W.auditWords("change_undone"), "Change undone");
  assert.equal(W.auditWords("ask_change_undone"), "Change undone");
  assert.equal(W.auditWords("advisor_edit"), "Advisor edit");
  assert.equal(W.accessWords("advisor_edit"), "Advisor edit");
  assert.equal(W.roleChangeWords(null, "admin"), "Added as Admin");
  assert.equal(W.roleChangeWords("advisor", "advisor"), "Advisor access updated");
  // U3: "<who> <did what>", not "advisor edit_reverted"
  assert.equal(W.auditVerb("advisor_edit_reverted"), "reverted an edit");
  assert.equal(W.auditVerb("ask_change_undone"), "undid a change");
  assert.equal(W.auditVerb("ask_change_applied"), "applied a change");
});

test("every audit action has a label, and none reads as a raw name", () => {
  const actions = unionMembers("AuditAction");
  assert.ok(actions.length > 30);
  assert.deepEqual(Object.keys(W.AUDIT_WORDS).sort(), [...actions].sort());
  for (const a of actions) {
    assert.ok(!RAW.test(W.auditWords(a)), `${a}: ${W.auditWords(a)}`);
    assert.ok(!RAW.test(W.auditVerb(a)), `${a}: ${W.auditVerb(a)}`);
    assert.equal(W.auditVerb(a), W.auditVerb(a).toLowerCase(), `${a}: a verb phrase is lower case`);
  }
});

test("every access-log action has a label, and none reads as a raw name", () => {
  const actions = [
    ...unionMembers("AccessAction"),
    ...unionMembers("AdvisorLogAction"),
    ...unionMembers("OwnershipLogAction"),
    ...unionMembers("CoOwnerLogAction"),
    "sessions_revoked",
    "permissions_changed",
    "ask_prefs_cleared",
  ];
  assert.deepEqual(Object.keys(W.ACCESS_WORDS).sort(), [...actions].sort());
  for (const a of actions) assert.ok(!RAW.test(W.accessWords(a)), `${a}: ${W.accessWords(a)}`);
});

test("a name the maps don't know yet still reads as words", () => {
  assert.equal(W.plainWords("edit_reverted"), "Edit reverted");
  assert.equal(W.plainWords("__odd__name"), "Odd name");
  assert.equal(W.plainWords(""), "—");
  assert.equal(W.auditWords("something_new"), "Something new");
  assert.equal(W.auditVerb("something_new"), "something new");
  assert.equal(W.accessWords("something_new"), "Something new");
  assert.equal(W.auditWords("toString"), "ToString", "an Object.prototype name is not a known action");
});

test("role changes: added, removed, changed, updated; never 'none' or an arrow (U17)", () => {
  assert.equal(W.roleChangeWords(undefined, "editor"), "Added as Editor");
  assert.equal(W.roleChangeWords("editor", null), "Removed (was Editor)");
  assert.equal(W.roleChangeWords("editor", "admin"), "Changed from Editor to Admin");
  assert.equal(W.roleChangeWords("superadmin", "superadmin"), "Super admin access updated");
  assert.equal(W.roleChangeWords(null, null), "—");
  const roles = [null, "superadmin", "admin", "editor", "viewer", "advisor"];
  for (const a of roles) for (const b of roles) {
    const s = W.roleChangeWords(a, b);
    assert.ok(!RAW.test(s) && !/\bnone\b/i.test(s), `${a} to ${b}: ${s}`);
  }
});

test("RunDetails: one 'Details' button with aria-expanded; the numbers stay hidden until it opens", () => {
  const tsx = src("../components/RunDetails.tsx");
  assert.match(tsx, /^"use client";/);
  assert.match(tsx, /label = "Details"/);
  assert.match(tsx, /<button type="button"[^>]*aria-expanded=\{open\}[^>]*aria-controls=\{id\}/);
  assert.match(tsx, /useState\(false\)/, "closed by default");
  assert.match(tsx, /<div id=\{id\}[^>]*hidden=\{!open\}>\s*\{children\}/);
});

test("round 9 stream D (QA A1): advisor edits, reverts and Ask changes are activity rows with a count in words", () => {
  assert.deepEqual([...W.ADVISOR_ACTIVITY], ["advisor_edit", "advisor_revert", "advisor_ask_change"]);
  for (const a of W.ADVISOR_ACTIVITY) {
    assert.equal(W.isAdvisorActivity(a), true, a);
    assert.ok(!RAW.test(W.accessWords(a)), a);
  }
  for (const a of ["advisor_add", "advisor_signin", "add", "permissions_changed"]) assert.equal(W.isAdvisorActivity(a), false, a);
  assert.equal(W.accessWords("advisor_revert"), "Advisor undid a change");
  assert.equal(W.accessWords("advisor_ask_change"), "Advisor applied a change from Ask");
  assert.equal(W.changeCountWords(1), "1 change");
  assert.equal(W.changeCountWords(3), "3 changes");
  assert.equal(W.changeCountWords(1200), "1,200 changes");
  for (const bad of [0, -2, 1.5, "3", null, undefined, Number.NaN]) assert.equal(W.changeCountWords(bad), null, String(bad));
});

test("round 10 (F7): the three settings actions read as a label and, after a name, as a verb phrase", () => {
  assert.equal(W.auditWords("room_capacity_changed"), "Room capacity changed");
  assert.equal(W.auditWords("term_settings_changed"), "Term settings changed");
  assert.equal(W.auditWords("section_max_changed"), "Section max changed");
  assert.equal(W.auditVerb("room_capacity_changed"), "changed a room's capacity");
  assert.equal(W.auditVerb("term_settings_changed"), "changed the term's settings");
  assert.equal(W.auditVerb("section_max_changed"), "changed a section's max enrollment");
});

/** The AuditType union in audit-chain.ts: its exact names and its `area.${string}` prefixes (comments dropped first,
 *  since they may hold a semicolon). */
function auditTypes() {
  const m = src("./audit-chain.ts").replace(/\/\/[^\n]*/g, "").match(/export type AuditType =([^;]*);/);
  assert.ok(m, "audit-chain.ts declares AuditType");
  return {
    exact: [...m[1].matchAll(/\|\s*"([a-z_.]+)"/g)].map((x) => x[1]),
    prefixes: [...m[1].matchAll(/\|\s*`([a-z_]+\.)\$\{string\}`/g)].map((x) => x[1]),
  };
}

test("round 10 (F7): AuditType takes the operator's and Monitor's types; every chain type round 10 adds has its own words", () => {
  const { exact, prefixes } = auditTypes();
  for (const p of ["operator.", "monitor.", "schedule.", "settings."]) assert.ok(prefixes.includes(p), `AuditType has \`${p}\${string}\``);
  assert.deepEqual(
    Object.keys(W.CHAIN_WORDS).sort(),
    ["monitor.viewed", "operator.advisor_preview", "operator.pinned", "operator.signin_alert", "operator.viewed_term", "schedule.final_amended", "settings.room_decision", "settings.section_max", "settings.section_room"],
  );
  for (const [type, word] of Object.entries(W.CHAIN_WORDS)) {
    assert.ok(exact.includes(type) || prefixes.some((p) => type.startsWith(p)), `${type} is an AuditType`);
    assert.equal(W.chainWords(type), word);
    assert.ok(!RAW.test(word) && !word.includes("."), `${type}: ${word}`);
    assert.match(word, /^[A-Z]/, `${type}: a label starts with a capital`);
  }
  assert.equal(W.chainWords("schedule.final_amended"), "Final schedule amended");
  assert.equal(W.chainWords("settings.section_max"), "Section max changed");
  assert.equal(W.chainWords("operator.pinned"), "Operator account pinned");
  assert.equal(W.chainWords("monitor.viewed"), "Monitor viewed");
});

test("round 10 (F7): a chain type the map doesn't know reads as '<Area>: <words>', never a dot or an underscore", () => {
  assert.equal(W.chainWords("auth.sign_in_denied"), "Auth: sign in denied");
  assert.equal(W.chainWords("access.co_owner_added"), "Access: co owner added");
  assert.equal(W.chainWords("operator.signed_in"), "Operator: signed in");
  assert.equal(W.chainWords("data.export"), "Data: export");
  assert.equal(W.chainWords("schedule.a.b"), "Schedule: a b");
  assert.equal(W.chainWords("plain_name"), "Plain name");
  assert.equal(W.chainWords("term."), "Term");
  assert.equal(W.chainWords(".odd"), "Odd");
  assert.equal(W.chainWords("."), "—");
  assert.equal(W.chainWords(""), "—");
  assert.equal(W.chainWords("toString"), "ToString", "an Object.prototype name is not a known type");
});

/** Every quoted chain type the code writes ("area.name" with an AuditType area) in src and the Python engine; the
 *  words file itself and tests are left out, so a label nobody writes yet doesn't count. File names ("schedule.xlsx")
 *  aren't types. */
function writtenChainTypes() {
  const { exact, prefixes } = auditTypes();
  const areas = [...new Set([...exact.map((t) => t.split(".")[0]), ...prefixes.map((p) => p.slice(0, -1))])];
  const re = new RegExp(`["'\`]((?:${areas.join("|")})\\.[a-z_]+)["'\`]`, "g");
  const files = [];
  const walk = (dir, ext) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, ext);
      else if (ext.test(name) && !/\.test\.|^event-words\.ts$/.test(name)) files.push(p);
    }
  };
  walk(fileURLToPath(new URL("../", import.meta.url)), /\.tsx?$/);
  walk(fileURLToPath(new URL("../../scheduler/", import.meta.url)), /\.py$/);
  const found = new Set();
  for (const f of files) for (const m of readFileSync(f, "utf8").matchAll(re)) found.add(m[1]);
  return [...found].filter((t) => !/\.(xlsx|csv|json|ts|tsx|py)$/.test(t)).sort();
}

test("round 10 (F7): every chain type written reads as words; every operator.* and monitor.* one has its own label", () => {
  const types = writtenChainTypes();
  for (const t of ["auth.sign_in", "data.export", "schedule.run_created", "operator.pinned"]) assert.ok(types.includes(t), `found ${t}`);
  for (const t of types) {
    const word = W.chainWords(t);
    assert.ok(!RAW.test(word) && !word.includes("."), `${t}: ${word}`);
  }
  // the operator's and Monitor's entries are the ones the client and the operator read about: each gets words of its
  // own here (CHAIN_WORDS), not the "<Area>: <words>" fallback
  const missing = types.filter((t) => /^(operator|monitor)\./.test(t) && !Object.hasOwn(W.CHAIN_WORDS, t));
  assert.deepEqual(missing, [], `add these to CHAIN_WORDS in event-words.ts: ${missing.join(", ")}`);
});
