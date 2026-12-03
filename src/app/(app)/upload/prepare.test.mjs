import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (err) {
      if (/^\.\.?\//.test(spec) || spec.startsWith("@/")) {
        const mapped = spec.startsWith("@/") ? `../../../${spec.slice(2)}` : spec;
        try {
          return next(`${mapped}.ts`, ctx);
        } catch {
          return next(mapped, ctx);
        }
      }
      throw err;
    }
  },
});

const mem = new Map();
// this tab (sessionStorage): where a term secret is remembered (2026-10-31, round 2 H: an older build's device copy is
// no longer read straight into the draft; legacy-copies.test.mjs)
globalThis.sessionStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => void mem.set(k, String(v)),
  removeItem: (k) => void mem.delete(k),
  clear: () => mem.clear(),
  get length() {
    return mem.size;
  },
  key: (i) => [...mem.keys()][i] ?? null,
};

const { draftDefaults, draftFor, generateTermSecret, draft, setFiling, forgetKind, filedInputIds } = await import("./prepare.ts");

test("anonymized draft leaves Pseudonymize off and does not invent a secret", () => {
  mem.clear();
  const defaults = draftDefaults("anonymized");
  assert.equal(defaults.pseudonymize, false);
  assert.equal(defaults.secret, "");
  const d = draftFor(`anon-${Date.now()}`, "anonymized");
  assert.equal(d.pseudonymize, false);
  assert.equal(d.secret, "");
});

test("remembered secret is reused but Pseudonymize stays off", () => {
  mem.clear();
  const termId = `anon-keep-${Date.now()}`;
  mem.set(`heinz.termSecret.v1.${termId}`, "remembered-secret-abcdef");
  Object.assign(draft, { termId: null, secret: "", mapping: {}, fixes: [], pseudonymize: false });
  const d = draftFor(termId, "anonymized");
  assert.equal(d.secret, "remembered-secret-abcdef");
  assert.equal(d.pseudonymize, false);
});

test("synthetic draft leaves Pseudonymize off", () => {
  const defaults = draftDefaults("synthetic");
  assert.equal(defaults.pseudonymize, false);
  assert.equal(defaults.secret, "");
  const d = draftFor(`synth-${Date.now()}`, "synthetic");
  assert.equal(d.pseudonymize, false);
  assert.equal(d.secret, "");
});

test("generated term secret is at least 16 hex characters", () => {
  const secret = generateTermSecret();
  assert.match(secret, /^[0-9a-f]{32}$/);
});

test("does not generate a secret when the term already has data", () => {
  mem.clear();
  const termId = `anon-locked-${Date.now()}`;
  Object.assign(draft, { termId: null, secret: "", mapping: {}, fixes: [], pseudonymize: false });
  const d = draftFor(termId, "anonymized", { lockSecret: true });
  assert.equal(d.secret, "");
  assert.equal(d.pseudonymize, false);
  assert.equal(draftDefaults("anonymized", "", { lockSecret: true }).secret, "");
});

const {
  bundleBodyBytes,
  combinedSizeProblem,
  decodeCsvBytes,
  encodingNote,
  ENGINE_MAX_BODY_BYTES,
  forgetConvert,
  isLatest,
  MAX_BUNDLE_BYTES,
  nextRequest,
  pickSheet,
} = await import("./prepare.ts");

test("a changed school workbook drops the answer of a check still running on the old slots", () => {
  const running = nextRequest();
  assert.equal(isLatest(running), true);
  forgetConvert();
  assert.equal(isLatest(running), false);
});

test("a CSV that is not UTF-8 is read as Windows-1252 with a note, never with replacement marks (W14)", () => {
  const utf8 = new TextEncoder().encode("andrew_id,name\ntest001,Test Student 001\n");
  assert.deepEqual(decodeCsvBytes(utf8), { text: "andrew_id,name\ntest001,Test Student 001\n", fallback: false });
  const bom = Uint8Array.from([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("a,b\n")]);
  assert.equal(decodeCsvBytes(bom).text, "a,b\n");
  // "é" as one byte (0xE9) is Windows-1252, not UTF-8
  const cp1252 = Uint8Array.from([...new TextEncoder().encode("andrew_id,name\ntest002,Test Student "), 0xe9, 0x0a]);
  const read = decodeCsvBytes(cp1252);
  assert.equal(read.fallback, true);
  assert.ok(read.text.endsWith("Test Student é\n"));
  assert.ok(!read.text.includes("�"));
  assert.match(encodingNote("students.csv"), /^students\.csv: the file is not UTF-8 text, so it was read as Windows-1252/);
});

test("the tab named for the slot's kind is read, else the first, with a note when there are several (G02)", () => {
  assert.deepEqual(pickSheet(["Students"], "students"), { sheet: undefined, note: null });
  assert.deepEqual(pickSheet([], "students"), { sheet: undefined, note: null });
  const picked = pickSheet(["Cover", "Students", "Notes"], "students", "list.xlsx");
  assert.equal(picked.sheet, "Students");
  assert.equal(picked.note, "list.xlsx: used tab “Students”; not read: Cover, Notes.");
  const first = pickSheet(["Sheet1", "Sheet2"], "sections", "export.xlsx");
  assert.equal(first.sheet, "Sheet1");
  assert.equal(first.note, "export.xlsx: used tab “Sheet1” (the first); not read: Sheet2.");
  assert.equal(pickSheet(["Rooms", "Course offerings"], "sections").sheet, "Course offerings");
  assert.equal(pickSheet(["Data", "EXEMPT 95-703"], "exemptions").sheet, "EXEMPT 95-703");
});

test("a tab named for the slot wins over an earlier tab that only contains a hint", () => {
  assert.equal(pickSheet(["Example", "Exemptions"], "exemptions").sheet, "Exemptions");
  assert.equal(pickSheet(["Waitlist", "Students"], "students").sheet, "Students");
  assert.equal(pickSheet(["Test scores", "Programs"], "programs").sheet, "Programs");
  assert.equal(pickSheet(["Course descriptions", "Sections"], "sections").sheet, "Sections");
  assert.equal(pickSheet(["Program settings", "Programs"], "programs").sheet, "Programs");
  assert.equal(pickSheet(["Programs", "Program settings"], "program_settings").sheet, "Program settings");
  // the slot's word beats a looser hint; among equals the earliest tab is read
  assert.equal(pickSheet(["Waitlist", "Student list"], "students").sheet, "Student list");
  assert.equal(pickSheet(["Spring sections", "Fall sections"], "sections").sheet, "Spring sections");
  assert.equal(pickSheet(["Notes", "Waivers"], "exemptions").sheet, "Waivers");
  const note = pickSheet(["Example", "Exemptions"], "exemptions", "exempt.xlsx").note;
  assert.equal(note, "exempt.xlsx: used tab “Exemptions”; not read: Example.");
});

test("four workbooks under the per-file limit can still be too much for one request; the largest are named (W16)", () => {
  const mb = 1_000_000;
  assert.equal(combinedSizeProblem([{ name: "a.xlsx", size: 1 * mb }, { name: "b.xlsx", size: 1 * mb }]), null);
  const problem = combinedSizeProblem([
    { name: "Conflict Sheets.xlsx", size: 0.4 * mb },
    { name: "Master sheet.xlsx", size: 2.9 * mb },
    { name: "Curriculum map.xlsx", size: 0.2 * mb },
    { name: "Room capacity.xlsx", size: 1.1 * mb },
  ]);
  assert.match(problem, /^The school workbooks are too large to send together \(6\.2 MB as sent; the limit is 4\.3 MB\)/);
  assert.match(problem, /The largest: Master sheet\.xlsx \(2\.9 MB\) and Room capacity\.xlsx \(1\.1 MB\)\./);
  // base64 grows a file by a third: 3.3 MB of bytes is 4.4 MB as sent
  assert.ok(combinedSizeProblem([{ name: "m.xlsx", size: 3.3 * mb }]));
});

test("the browser's bundle limit stays below the engine's body limit, counted as the engine counts it (bytes of the JSON body)", () => {
  const engine = readFileSync(new URL("../../../../api/engine.py", import.meta.url), "utf8");
  assert.equal(Number(/^MAX_BODY_BYTES = ([\d_]+)$/m.exec(engine)[1].replaceAll("_", "")), ENGINE_MAX_BODY_BYTES);
  assert.ok(MAX_BUNDLE_BYTES < ENGINE_MAX_BODY_BYTES);
  // a 3,000,000-byte Master and a 302,000-byte Curriculum map: 4,402,668 bytes of base64 alone, which the engine refuses
  const files = [
    { key: "master_sheet", name: "Master sheet.xlsx", size: 3_000_000 },
    { key: "curriculum_map", name: "Curriculum map — Fall.xlsx", size: 302_000 },
  ];
  assert.ok(combinedSizeProblem(files), "refused in the browser, before the engine's 413");
  // the count is never below the real request body (the request as api.engine sends it)
  const body = (list) =>
    Buffer.byteLength(
      JSON.stringify({
        op: "school_bundle",
        files: Object.fromEntries(list.map((f) => [f.key, { name: f.name, data: "A".repeat(Math.ceil(f.size / 3) * 4) }])),
        placeholder_ids: false,
      }),
    );
  const small = [
    { key: "conflict_sheets", name: "Conflict Sheets.xlsx", size: 1_200_000 },
    { key: "master_sheet", name: "Master sheet.xlsx", size: 2_000_000 },
  ];
  assert.ok(bundleBodyBytes(small) >= body(small));
  assert.ok(bundleBodyBytes(files) >= body(files));
  assert.equal(combinedSizeProblem(small), null);
  assert.ok(body(small) < ENGINE_MAX_BODY_BYTES);
});

test("the room capacities edited in the app are counted with the workbooks (round 9)", () => {
  const files = [{ key: "master_sheet", name: "Master sheet.xlsx", size: 1_000_000 }];
  const roomOverrides = Array.from({ length: 1000 }, (_, i) => ({ room: `HBH ${1000 + i}`, seats: 40 }));
  const body = Buffer.byteLength(
    JSON.stringify({
      op: "school_bundle",
      files: { master_sheet: { name: files[0].name, data: "A".repeat(Math.ceil(files[0].size / 3) * 4) } },
      placeholder_ids: false,
      room_overrides: roomOverrides,
    }),
  );
  assert.ok(bundleBodyBytes(files, roomOverrides) >= body);
  assert.ok(bundleBodyBytes(files, roomOverrides) > bundleBodyBytes(files));
  assert.equal(bundleBodyBytes(files, []), bundleBodyBytes(files));
  assert.ok(combinedSizeProblem(files, body - 1, roomOverrides), "a body over the limit is refused with the rooms counted");
});

test("a program-code pick keeps the filed workbooks' ids; a new file in a slot forgets them (round 8.1)", async () => {
  setFiling("t1", Promise.resolve({ master_sheet: "fM", conflict_sheets: "fC", students: "fS" }));
  forgetKind("students", { sameSource: true }); // the students CSV mapped again from the same Master sheet
  assert.deepEqual(await filedInputIds("t1", 1000), { master_sheet: "fM", conflict_sheets: "fC" });
  forgetKind("students"); // a new file chosen into the slot
  assert.deepEqual(await filedInputIds("t1", 1000), {}, "nothing is named after a new file");
  setFiling("t1", Promise.resolve({ master_sheet: "fM" }));
  assert.deepEqual(await filedInputIds("t2", 1000), {}, "another term's filing is never used");
});

test("2026-11-20 (the build plan 4): the convert's preferences go to validate like the placements, only when there are some", async () => {
  const { buildValidate, setBundleExtras } = await import("./prepare.ts");
  const term = { id: "t-prefs", dataMode: "synthetic", programs: [] };
  setBundleExtras({ placements: { test004: { "course_90-711": "90-711" } }, preferences: { test004: ["90-711 B"] } });
  const { req } = await buildValidate(term);
  assert.deepEqual(req.preferences, { test004: ["90-711 B"] });
  assert.deepEqual(req.placements, { test004: { "course_90-711": "90-711" } });
  setBundleExtras({ preferences: {} });
  assert.equal((await buildValidate(term)).req.preferences, undefined);
  setBundleExtras({});
  assert.equal((await buildValidate(term)).req.preferences, undefined);
  setBundleExtras(null);
});
