// node --test src/lib/settings-pointers.test.mjs — round 8.1 (C6): sentences that send someone somewhere point at a
// place that exists. The model key is a panel of its own on Settings (the sending account and the Email panel are gone
// since 2026-10-29, and there is no "Ask" panel); the page is "Export" (not "Exports"); Section capacity is on Review.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = join(ROOT, "src");

/** Every non-test .ts/.tsx file under src (pages, components, routes and lib: route and lib messages reach people). */
function sources(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(tsx|ts)$/.test(name) && !/\.test\./.test(name) && !name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}
/** The code without its comments (a comment is for developers, not a sentence anyone reads in the app). A `//` right
 *  after a colon or a quote is part of a URL or a string, not a comment. */
const code = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/(^|[^:"'`\\])\/\/.*$/, "$1"))
    .join("\n");

/** Files another stream owns that still carry an old pointer; each is named in that stream's handoff. Remove an entry
 *  once its file is fixed. */
const PENDING = {};

const FILES = sources(SRC).map((p) => ({ rel: relative(ROOT, p).split("\\").join("/"), text: code(readFileSync(p, "utf8")) }));

test("the strip keeps strings and URLs and drops comments", () => {
  assert.equal(code('const a = "https://x.edu/b"; // Settings › Ask\n/* Settings › Ask */ b'), 'const a = "https://x.edu/b"; \n b');
});

/** The sentences that name Settings › Email together with the sending account, its app password or Send test. A
 *  sentence runs from the last full stop, quote or tag edge before the pointer to the next one after it; strings
 *  joined with + count as one. */
function emailPairs(text) {
  const joined = text.replace(/["'`]\s*\+\s*["'`]/g, "");
  const out = [];
  for (const m of joined.matchAll(/Settings › Email/g)) {
    const before = joined.slice(Math.max(0, m.index - 300), m.index).split(/\.\s|["'`>]/).pop();
    const after = joined.slice(m.index, m.index + 300).split(/\.(?:\s|$)|["'`<]/)[0];
    const sentence = before + after;
    if (/sending account|app password|send test/i.test(sentence)) out.push(sentence.trim());
  }
  return out;
}

test("the pairing check catches the old sentences", () => {
  const old = [
    `export const NOT_SET_UP = "Email isn't set up yet: the App owner enters the sending account under Settings › Email.";`,
    `"Email login failed: Gmail rejected the sign-in. The App owner enters the app password again under Settings › Email (16 characters from " +`,
    "`sent because ${user.email} pressed Send test ` +\n    \"under Settings › Email.\\n\\nIf you can read this, email works.\";",
    `<p>The App owner saves the sending account under Settings › Email.</p>`,
  ];
  for (const s of old) assert.equal(emailPairs(s).length, 1, s);
  assert.deepEqual(emailPairs(`"Reply-to and the build note are under Settings › Email."`), [], "the Email panel's own settings are fine");
});

test("no sentence puts the sending account, its app password or Send test under Settings › Email", () => {
  for (const { rel, text } of FILES) assert.deepEqual(emailPairs(text), [], `${rel} (it is Settings › Sending account)`);
});

test("no sentence says Settings › Ask (the panel is Settings › Model key)", () => {
  for (const { rel, text } of FILES) {
    if (PENDING[rel]?.includes("Settings › Ask")) continue;
    assert.ok(!text.includes("Settings › Ask"), `${rel} still says Settings › Ask`);
  }
});

test("no sentence says Exports › or Results › Section capacity", () => {
  for (const { rel, text } of FILES) {
    assert.ok(!/\bExports ›/.test(text), `${rel} still says Exports › (the page is Export)`);
    assert.ok(!/Results › Section capacity/.test(text), `${rel} still says Results › Section capacity (it is on Review)`);
  }
});

test("the Undo final pointers name the real button, Undo final (admin), on Export", () => {
  // round 10 (A9): the requests card and the advisor store no longer send anyone to Undo final (an admin's approval on a
  // final term amends the FINAL run), so they are not in this list
  for (const rel of ["src/lib/ask-auto.ts", "src/lib/edits.ts"]) {
    const text = readFileSync(join(ROOT, rel), "utf8");
    assert.match(text, /Undo final \(admin\)[\s\S]{0,4}on Export/, rel);
  }
  const button = readFileSync(join(SRC, "components", "FinalRunActions.tsx"), "utf8");
  assert.match(button, /"Undo final \(admin\)"/, "the button's label");
});

/** "Exports" used as the name of a page ("on Exports", "the Exports page"); the page is "Export". "Exports" for the
 *  files themselves ("Exports are stamped DRAFT", a list item "**Exports.**") is fine. Round 8.1 review (F7). */
const EXPORTS_PAGE = /\b(?:on|to|open|from|under)\s+\**Exports\b|\bExports\**\s+(?:page|tab)\b/;
/** The old name of the Students page. */
const OLD_STUDENTS = "Adjust students";
/** README and every doc under docs/: each one sends someone somewhere. */
const DOCS = ["README.md", ...readdirSync(join(ROOT, "docs")).filter((n) => n.endsWith(".md")).map((n) => `docs/${n}`)];

test("the page-name checks catch the old doc lines and leave the files called exports alone", () => {
  for (const old of [
    "auto-filed under Files › Year › Program on every build. **Email program files** on Exports: recipients from the files",
    "(409) a version with a time conflict or a required course, the same\ngate the Exports page shows. Summary counts",
    "Open **Exports** page to download",
  ])
    assert.ok(EXPORTS_PAGE.test(old), old);
  for (const fine of [
    "7. **Exports.** Every download is Excel (`.xlsx`) with named sheets and headers.",
    "Exports are stamped DRAFT until the run is marked final",
    'shown in exports as "track (as uploaded)"',
    "Undo final (admin) on Export, or start a new draft",
    "**Email program files** on Export: recipients from the files",
    "gate the Export page shows",
  ])
    assert.ok(!EXPORTS_PAGE.test(fine), fine);
  assert.ok("Move / add / drop / swap from Adjust students or a class on the grid".includes(OLD_STUDENTS));
});

test("no sentence in the app names the Exports page or Adjust students", () => {
  for (const { rel, text } of FILES) {
    assert.ok(!EXPORTS_PAGE.test(text), `${rel} names the Exports page (it is Export)`);
    assert.ok(!text.includes(OLD_STUDENTS), `${rel} says ${OLD_STUDENTS} (the page is Students)`);
  }
});

test("the docs point at Settings › Advisor addresses, Settings › Model key, Export, Students and Review › Section capacity (and never at the gone Sending account under Email)", () => {
  assert.ok(DOCS.length > 5 && DOCS.includes("docs/DATA_FORMATS.md") && DOCS.includes("docs/API_CONTRACT.md"), DOCS.join(", "));
  for (const rel of DOCS) {
    const text = readFileSync(join(ROOT, rel), "utf8");
    assert.ok(!text.includes("Settings › Email › Sending account"), `${rel}: Settings › Email › Sending account`);
    assert.ok(!/sending account \(Settings › Email\)|under\s+Settings › Email\), the same panel/.test(text), `${rel}: the sending account under Settings › Email`);
    assert.ok(!text.includes("Settings › Ask"), `${rel}: Settings › Ask`);
    assert.ok(!/\bExports ›/.test(text), `${rel}: Exports ›`);
    assert.ok(!text.includes("Results › Section capacity"), `${rel}: Results › Section capacity`);
    assert.ok(!EXPORTS_PAGE.test(text), `${rel}: the Exports page (it is Export): ${EXPORTS_PAGE.exec(text)?.[0]}`);
    assert.ok(!text.includes(OLD_STUDENTS), `${rel}: ${OLD_STUDENTS} (the page is Students)`);
  }
});

// ---------- security T1.8: the incident runbook (and the T1.6/T1.7 docs it leans on) point at places that exist ----------
const RUNBOOK = "docs/INCIDENT_RESPONSE.md";
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/** The heading anchors GitHub makes for a markdown file: lower case, punctuation dropped, each space a hyphen. */
function anchorsOf(markdown) {
  const out = new Set();
  for (const m of markdown.matchAll(/^#{1,6}\s+(.+?)\s*$/gm)) out.add(m[1].trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-"));
  return out;
}

/** The relative markdown links of a doc under docs/: [{target (repo-relative path), anchor}]. */
function relativeLinks(rel) {
  const out = [];
  for (const m of read(rel).matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^[a-z]+:/i.test(m[1])) continue; // https:, mailto:
    const [file, anchor = null] = m[1].split("#");
    out.push({ target: file ? join("docs", file).split("\\").join("/") : rel, anchor });
  }
  return out;
}

/** The Settings panels that exist: the titles of the <Panel>s on the Settings page and its cards. */
const SETTINGS_DIR = join(SRC, "app", "(app)", "settings");
const PANELS = [
  ...new Set(
    readdirSync(SETTINGS_DIR)
      .filter((n) => n.endsWith(".tsx"))
      .flatMap((n) => [...readFileSync(join(SETTINGS_DIR, n), "utf8").matchAll(/<Panel\b[^>]*\btitle="([^"]+)"/g)].map((m) => m[1])),
  ),
];

test("the anchor maker spells headings as GitHub does, and the Settings panels are found", () => {
  assert.deepEqual(
    [...anchorsOf("## An integrity alert: Check now or the drift check finds a problem\n### The Admin SDK scripts (the Firebase project owner)\n## Break-glass: the owner's Google account")],
    ["an-integrity-alert-check-now-or-the-drift-check-finds-a-problem", "the-admin-sdk-scripts-the-firebase-project-owner", "break-glass-the-owners-google-account"],
  );
  for (const p of ["System", "Model key", "Ownership", "Advisor addresses"]) assert.ok(PANELS.includes(p), PANELS.join(", "));
});

test("INCIDENT_RESPONSE.md is in the docs guard, linked from SECURITY.md, and every link, script and Settings place it names exists", () => {
  for (const rel of [RUNBOOK, "docs/BACKUP.md"]) assert.ok(DOCS.includes(rel), `${rel} is checked by the doc pointer tests above`);
  assert.match(read("docs/SECURITY.md"), /\[INCIDENT_RESPONSE\.md\]\(INCIDENT_RESPONSE\.md\)/, "SECURITY.md links the runbook");
  for (const rel of [RUNBOOK, "docs/BACKUP.md", "docs/DEPLOYMENT.md", "docs/SECURITY.md"]) {
    for (const { target, anchor } of relativeLinks(rel)) {
      let text = null;
      try {
        text = read(target);
      } catch {
        assert.fail(`${rel} links ${target}, which doesn't exist`);
      }
      if (anchor) assert.ok(anchorsOf(text).has(anchor), `${rel} links ${target}#${anchor}, a heading that doesn't exist`);
    }
  }
  for (const rel of ["docs/BACKUP.md", "docs/DEPLOYMENT.md"]) assert.match(read(rel), /\]\(INCIDENT_RESPONSE\.md#[a-z-]+\)/, `${rel} sends incidents to the runbook`);
  const text = read(RUNBOOK);
  for (const m of text.matchAll(/`((?:scripts|src|docs)\/[\w./-]+\.(?:mjs|ts|tsx|md))/g)) assert.ok(statSync(join(ROOT, m[1])).isFile(), `${m[1]} exists`);
  const places = [...text.matchAll(/Settings › ([A-Z][a-z]+(?: [a-z]+)?)/g)].map((m) => m[1]);
  assert.ok(places.length >= 5, places.join(", "));
  for (const p of places) assert.ok(PANELS.some((panel) => p === panel || p.startsWith(`${panel} `)), `Settings › ${p} is not a Settings panel (${PANELS.join(", ")})`);
});

test("INCIDENT_RESPONSE.md holds what security T1.8 asks for, with roles, never a person's name", () => {
  const text = read(RUNBOOK).replace(/\s+/g, " ");
  for (const must of [
    "the App owner",
    "the scheduling lead",
    "the CMU Information Security Office",
    "Open item: confirm the contact",
    "1 Critical",
    "2 High",
    "3 Medium",
    "4 Low",
    "A lost or stolen device",
    "A leaked key or secret",
    "A suspected data exposure",
    "**append** a new pair",
    "**keep `k1`**",
    "`checkRevoked`",
    "**Check now**",
    "scripts/audit-export.mjs --out <new file> --compare",
    "FERPA",
    "Evidence to keep",
    "Download access review (CSV)",
    "scripts/verify/rules_drift.mjs --project cmu-scheduler",
    "`--verify`",
  ]) {
    assert.ok(text.includes(must), `the runbook says: ${must}`);
  }
  // roles only: the names the project has known, spelled in pieces (as no-hardcoded-names.test.mjs does)
  const NAMES = new RegExp(`\\b(?:${["Er" + "in", "Par" + "th", "Sar" + "ah", "Tan" + "vir"].join("|")})\\b`);
  for (const rel of [RUNBOOK, "docs/BACKUP.md"]) assert.doesNotMatch(read(rel), NAMES, `${rel} names roles, never people`);
});
