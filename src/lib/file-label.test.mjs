// node --test src/lib/file-label.test.mjs — round 9 wave 2 (QA U16): History's wording and its documents' friendly names.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { friendlyFileName } = await import("./file-label.ts");
const history = () => readFileSync(new URL("../app/(app)/history/page.tsx", import.meta.url), "utf8");

test("QA U16: a filed document reads as the term, the file type and its program; the raw name is kept for hover", () => {
  const raw = "TEST_QA-security-2026-10-26-All-programs-school_master-20261026-163552.xlsx";
  assert.equal(friendlyFileName({ filename: raw, kind: "school_master", program: "All programs" }, "QA security 2026-10-26"), "QA security 2026-10-26 · School master");
  assert.equal(friendlyFileName({ filename: "Fall-2027-BIDA-advisor_BIDA-20271001-090000.xlsx", kind: "advisor_BIDA", program: "BIDA" }, "Fall 2027"), "Fall 2027 · Advisor BIDA", "the program is said once");
  assert.equal(
    friendlyFileName({ filename: "Fall-2027-BIDA-section_roster-95-703-A-20271001-090000.xlsx", kind: "section_roster-95-703-A", program: "BIDA" }, "Fall 2027"),
    "Fall 2027 · Section roster 95-703-A · BIDA",
  );
  assert.equal(friendlyFileName({ filename: "x-Shared-inputs-master_sheet-1.xlsx", kind: "master_sheet", program: "Shared inputs" }, "Fall 2027"), "Fall 2027 · Master sheet");
  assert.equal(friendlyFileName({ filename: "notes-20271001.pdf", kind: "meeting_notes", program: "MISM" }, "Fall 2027"), "Fall 2027 · Meeting notes · MISM (.pdf)");
  assert.equal(friendlyFileName({ filename: "handmade.csv", kind: "", program: "BIDA" }, "Fall 2027"), "handmade.csv", "no kind: its own name");
  assert.ok(!/_/.test(friendlyFileName({ filename: raw, kind: "school_master", program: "All programs" }, "Fall 2027")), "no underscores");
});

test("QA U16: History says 'Runs in this tool', and its Documents rows show the friendly name with the full name on hover", () => {
  const src = history();
  assert.ok(!src.includes("Pilot runs"), "the leftover word is gone");
  assert.match(src, /"Runs in this tool"/);
  assert.match(src, /label=\{friendlyFileName\(f, term\.name\)\}/);
  const rows = readFileSync(new URL("../components/FileRows.tsx", import.meta.url), "utf8");
  assert.match(rows, /title=\{label \? file\.filename : undefined\}/, "the full name on hover");
  assert.match(rows, /\(label \?\? file\.filename\)/);
});

test("round 9 (production label rule) on History: version kinds in words and the lock count behind Details", () => {
  const src = history();
  // round 9 (review): through review-words.versionKindWords, so a staff swap or a requirement drop (a batch without
  // via "ask") reads "Change" and an undone Ask change says so, as on Review
  assert.match(src, /<span className="tag">\{versionKindWords\(v, VERSION_KIND_WORDS\)\}<\/span>/);
  // round 10 stream V: the table moved to changelog-workbook.ts, shared with the Log tab and the change log
  const words = readFileSync(new URL("./changelog-workbook.ts", import.meta.url), "utf8");
  assert.match(src, /import \{[^}]*\bVERSION_KIND_WORDS\b[^}]*\} from "@\/lib\/changelog-workbook";/);
  assert.match(words, /\n  batch: "Change",/);
  assert.match(words, /\n  withdrawals: "Withdrawals applied",/);
  assert.ok(!/batch: "Ask change"/.test(src + words), "never every batch as Ask's");
  assert.match(src, /v\.kind === "batch" \? \(v\.via === "ask" \? "Ask" : "—"\)/);
  assert.ok(!src.includes('<span className="tag">{v.kind}</span>'), "never the raw kind");
  assert.match(src, /<RunDetails>\n\s+\{result\.data\.counts\.keptLocks\}/, "the kept-lock count is behind the Details toggle");
  assert.equal((src.match(/counts\.keptLocks/g) ?? []).length, 2, "and only there");
  assert.match(src, /<Chip tone="outline">Entries can&apos;t be edited<\/Chip>/);
});
