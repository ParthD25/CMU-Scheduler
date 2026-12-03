// node --test src/lib/quiet-ux.test.mjs — the owner's quiet-UX rule (2026-11-05): when anyone lands on the site, the
// app never narrates its own housekeeping. No "Downloading…" for a model, no model names (Qwen, WebLLM, WebGPU, GPU,
// Hugging Face), no sizes of what it fetches for itself, no draft-vs-final asset labels, no "loading this image",
// no cache warming, no percent that isn't the person's own wait. Progress UI only for the person's own action (Build
// running, an export preparing, a save in flight, Settings' Download now). Technical reasons live in the console and
// the error log, never on the page. Source pins, like production-labels.test.mjs and settings-pointers.test.mjs.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = join(ROOT, "src");
const rel = (p) => relative(ROOT, p).split("\\").join("/");

/** Every non-test .ts/.tsx file under `dir`. */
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
const stripComments = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/(^|[^:"'`\\])\/\/.*$/, "$1"))
    .join("\n");
/** The allowlist: a line that only logs is the console's, not the page's (console.*, logError, logEvent). */
const CONSOLE_LINE = /\b(console\.(warn|error|info|log|debug)|logError|logEvent)\(/;
const userFacing = (text) =>
  stripComments(text)
    .split("\n")
    .filter((line) => !CONSOLE_LINE.test(line))
    .join("\n");

/** The files anyone reads words from: every page and component, every route (their messages reach people), and the
 *  lib files that hold sentences for the app (*-words.ts, *-text.ts) plus the two that carry the backup's own words. */
const FILES = [
  ...sources(join(SRC, "app")),
  ...sources(join(SRC, "components")),
  ...sources(join(SRC, "lib")).filter((p) => /-(words|text)\.ts$/.test(p)),
  join(SRC, "lib", "ask-model.ts"),
  join(SRC, "lib", "local-model.ts"),
].map((p) => ({ rel: rel(p), text: readFileSync(p, "utf8") }));
const file = (r) => FILES.find((f) => f.rel === r) ?? assert.fail(`${r} is missing`);

/** Words a person must never read in the app, with the one file each may still appear in (never on the page: in a
 *  string the console gets, a storage key, a lock name or a pinned URL) and why. */
const BANNED = [
  // the engine and its stack
  { re: /\bWebLLM\b|\bWeb-?GLM\b|@mlc-ai|\bMLC\b/i, allow: { "src/lib/local-model.ts": "the import and the pinned model records; nothing here is rendered" } },
  { re: /\bWebGPU\b|\bGPU\b|\bVRAM\b|\bshader(s|-f16)?\b|\bwasm\b|\bWebAssembly\b/i, allow: { "src/lib/local-model.ts": "lock names, the pinned library URL and the console's `detail`; nothing here is rendered" } },
  { re: /\bQwen\b|Hugging ?Face|huggingface/i, allow: { "src/lib/local-model.ts": "the pinned model records" } },
  // the backup described as a model, or narrated
  { re: /backup model/i, allow: {} },
  { re: /model (in|on) (your|this|the) (browser|computer)|browser'?s model/i, allow: {} },
  { re: /Downloading[^"'`<\n]{0,40}\bmodel\b/i, allow: {} },
  // what the app fetches for itself, by size: only Settings' consent line, after the person chose Download now
  { re: /\b(fetch(es|ed|ing)?|download(s|ed|ing)?)\b[^"'`<\n]{0,60}\b\d+(\.\d+)?\s?(KB|MB|GB)\b/i, allow: { "src/components/BackupModel.tsx": "the Settings card's one consent line, before Download now" } },
  // asset narration
  { re: /\b(draft|final|low-?res|hi-?res|placeholder) (asset|image|version of the image)\b/i, allow: {} },
  { re: /loading (this|the|an?) (image|asset|picture)/i, allow: {} },
  { re: /\bcache[- ]warm|\bwarming (the|up)\b|\bpre-?warm/i, allow: {} },
  { re: /\btokens? (used|left|remaining|so far)\b|\binput tokens\b|\boutput tokens\b/i, allow: {} },
];

test("the strip keeps strings and URLs, drops comments and console lines", () => {
  assert.equal(userFacing('const a = "https://x.edu/b"; // WebGPU\n/* GPU */ b\nconsole.warn("backup model", err);\nc'), 'const a = "https://x.edu/b"; \n b\nc');
});

test("no page, component, route or app sentence carries model, download or asset narration", () => {
  const bad = [];
  for (const f of FILES) {
    const text = userFacing(f.text);
    for (const { re, allow } of BANNED) {
      if (f.rel in allow) continue;
      const lines = text.split("\n");
      lines.forEach((line, i) => {
        if (re.test(line)) bad.push(`${f.rel}:${i + 1}: ${line.trim().slice(0, 140)}  [${re}]`);
      });
    }
  }
  assert.deepEqual(bad, [], `words a person must never read in the app:\n${bad.join("\n")}`);
});

test("the allowlist is exact: every allowed file exists and still needs its allowance", () => {
  for (const { re, allow } of BANNED)
    for (const r of Object.keys(allow)) {
      assert.ok(FILES.some((f) => f.rel === r), `${r} (allowed for ${re}) is not scanned`);
      assert.match(userFacing(file(r).text), re, `${r} no longer needs its allowance for ${re}: remove it`);
    }
  // the one size a person reads is the consent line, once, before Download now
  const card = userFacing(file("src/components/BackupModel.tsx").text);
  assert.equal(card.match(/\b\d+(\.\d+)?\s?(KB|MB|GB)\b/g)?.length, 1, "one size, in the Settings card");
});

test("landing on a page says nothing about the backup: the top bar's fetch renders nothing, no percent, no Pause", () => {
  const src = userFacing(file("src/components/BackupModel.tsx").text);
  const status = src.slice(src.indexOf("export function BackupModelStatus"), src.indexOf("type CardState"));
  assert.match(status, /return null;\s*}\s*$/, "the background fetch renders nothing");
  assert.doesNotMatch(status, /<(span|p|div|Button|progress)\b|setPercent|role="status"|Pause|Downloading|%/, "no element, no live region, no progress");
  assert.match(status, /await m\.prefetch\(\(\) => undefined, ctl\.signal\);/, "progress is not read, so it cannot be shown");
  // the app shell still mounts it (the fetch itself is the owner's decision; only its narration is gone)
  assert.match(userFacing(file("src/components/AppShell.tsx").text), /<BackupModelStatus askOpen=\{askShown\} \/>/);
});

test("Settings: the card is 'Ask backup', plain words; progress only after Download now; failures are one plain sentence", () => {
  // the comments stripped, the console lines kept: this test checks that the errors go there
  const src = stripComments(file("src/components/BackupModel.tsx").text);
  assert.match(src, /<Panel title="Ask backup on this computer" eyebrow="Ask">/);
  assert.doesNotMatch(src, /Chrome only|Qwen|Hugging|GitHub/);
  const card = src.slice(src.indexOf("export function BackupModelCard"));
  assert.match(card, /state\.kind === "loading" \? \(\s*<div className="cluster" role="status">\s*<progress max=\{100\} value=\{state\.percent\} aria-label="Downloading the backup" \/>/, "the one progress bar, a live region, for the person's own Download now");
  assert.match(card, /why: DOWNLOAD_ELSEWHERE/);
  assert.match(card, /console\.warn\("Ask's backup model did not download:", err\);\s*setState\(\{ kind: "failed", why: DOWNLOAD_FAILED \}\);/, "the error goes to the console, the page gets the plain sentence");
  assert.doesNotMatch(card, /errorText\(/, "no raw error text on the page");
  assert.match(src, /const DOWNLOAD_FAILED = "The backup couldn't be set up on this computer\. Try again later\.";/);
  assert.match(src, /console\.info\("Ask's backup can't run here:", support\.detail\);/, "the technical reason is logged, not shown");
});

test("Ask's busy line: 'Preparing the assistant…' only while the backup loads for a question just asked; never a percent or a model name", () => {
  const src = userFacing(file("src/components/AskBox.tsx").text);
  assert.match(src, /export const ASK_PREPARING = "Preparing the assistant…";/);
  const notes = [...src.matchAll(/setBusyNote\(([^)]*)\)/g)].map((m) => m[1]);
  assert.ok(notes.length >= 2, "the busy line is set while the backup loads and cleared after");
  for (const n of notes) assert.match(n, /^(ASK_PREPARING|null)$/, `setBusyNote(${n}): only the neutral wait line or nothing`);
  assert.match(src, /\{busyNote \?\? "Thinking…"\}/);
  assert.doesNotMatch(src, /Thinking… \(/, "no 'Thinking… (backup model, 50%)'");
  assert.match(src, /await lm\.load\(localId, \(\) => undefined, stop\.signal\);/, "the load's progress is not read into the page");
});

test("the backup's own sentences are plain: why it can't run here, and a stale answer", () => {
  const lm = userFacing(file("src/lib/local-model.ts").text);
  const whys = [...lm.matchAll(/why: "([^"]+)"/g)].map((m) => m[1]);
  assert.ok(whys.length >= 3, "each unsupported case says why");
  for (const w of whys) assert.doesNotMatch(w, /GPU|WebGPU|shader|16-bit|model|adapter/i, w);
  assert.match(lm, /\{ ok: false; why: string; detail: string \}/, "the technical reason travels beside the sentence, for the console");
  assert.match(userFacing(file("src/lib/ask-model.ts").text), /export const ASK_LOCAL_STALE = "The schedule changed while Ask was answering; ask again\.";/);
});

test("first load narrates nothing: the sign-in page, the app shell and the access gate carry no download, model or percent words", () => {
  for (const r of ["src/app/signin/page.tsx", "src/components/AppShell.tsx", "src/components/AppProvider.tsx", "src/app/layout.tsx"]) {
    const text = userFacing(file(r).text);
    // "Downloading…" and "%" as rendered text; identifiers like canDownload are not sentences
    assert.doesNotMatch(text, />[^<{]*\b(Downloading|downloading|Preparing|Fetching|Warming)\b[^<{]*</, `${r} narrates a wait of its own`);
    assert.doesNotMatch(text, /\{percent\}|\d+%</, `${r} shows a percent`);
  }
});
