// node --test src/lib/no-hardcoded-names.test.mjs — round 6.1 fix 6: no person's name is hard-coded in anything a
// user can read. The app once said "Ask Erin to extend it" and "Erin approves or rejects"; that assumed who holds
// the job. Every non-test .ts / .tsx / .py file under src/, api/ and scheduler/ is scanned with its comments removed
// (// lines, /* */ blocks, JSDoc, {/* */} JSX comments; # lines and docstrings in Python), so what is left is what a
// person can see: string literals, template literals and JSX text. The scan fails on the first names the project has
// known, as whole words. Comments may still say who the client is; the screen may not.
// The names are spelled in pieces here so this file never names anyone itself. In the style of
// no-hardcoded-owner.test.mjs (the address guard); a self-test proves each stripper and the pattern bite.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SCAN = ["src", "api", "scheduler"];
const SKIP_DIRS = new Set(["node_modules", ".next", ".venv", ".git", "__pycache__"]);
const CODE = /\.(ts|tsx|py)$/;
const TEST_FILE = /\.test\.[a-z]+$/;

const FIRST_NAMES = ["Er" + "in", "Par" + "th"];
const NAME = new RegExp(`\\b(?:${FIRST_NAMES.join("|")})\\b`, "g");

/** The one legitimate mention: the builder's byline on the public showcase page (authorship, not a role the app
 *  assumes). Only that exact phrase, in that one file; any other mention there still fails. */
const ALLOW = new Map([["src/app/showcase/page.tsx", [new RegExp(`\\b${"Par" + "th"} Dave\\b`, "g")]]]);

function walk(path, out) {
  const st = statSync(path);
  if (st.isDirectory()) {
    for (const name of readdirSync(path)) if (!SKIP_DIRS.has(name)) walk(join(path, name), out);
  } else if (CODE.test(path) && !TEST_FILE.test(path)) out.push(path);
  return out;
}
const rel = (f) => relative(ROOT, f).split("\\").join("/");
const files = SCAN.flatMap((p) => {
  try {
    return walk(join(ROOT, p), []);
  } catch {
    return []; // a scanned path that doesn't exist in this checkout
  }
});

/** Characters after which a `/` starts a regex literal, not a division (plus the keywords below). */
const REGEX_AFTER = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "~", "^"]);
const REGEX_AFTER_WORD = /(?:^|[^\w$])(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else)\s*$/;

/** JS / TS / TSX with its comments blanked (newlines kept, so line numbers still match the file). A `//` or `/*`
 *  inside a string, a template literal or a regex literal is not a comment and is left alone. */
function stripJs(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") i++;
    } else if (c === "/" && d === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, "");
      i = stop;
    } else if (c === "/" && regexStartsHere(out)) {
      const end = regexEnd(src, i);
      if (end === -1) {
        out += c;
        i++;
      } else {
        out += src.slice(i, end);
        i = end;
      }
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < n && src[j] !== c) {
        if (src[j] === "\\") j++;
        else if (c !== "`" && src[j] === "\n") break;
        j++;
      }
      out += src.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}
function regexStartsHere(before) {
  const trimmed = before.replace(/\s+$/, "");
  if (!trimmed) return true;
  return REGEX_AFTER.has(trimmed[trimmed.length - 1]) || REGEX_AFTER_WORD.test(trimmed);
}
/** The index just past a regex literal's closing `/` and flags, or -1 when the line ends first (then it was a `/`). */
function regexEnd(src, start) {
  let j = start + 1;
  let inClass = false;
  while (j < src.length) {
    const c = src[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "\n") return -1;
    if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      j++;
      while (j < src.length && /[a-z]/i.test(src[j])) j++;
      return j;
    }
    j++;
  }
  return -1;
}

/** Python with `#` comments and docstrings blanked (newlines kept). A docstring is a triple-quoted string that starts
 *  a statement (module, class or function); a triple-quoted string used as a value stays, as does a `#` inside a
 *  string. (A triple-quoted value that begins a continuation line would be taken for a docstring: none does.) */
function stripPy(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  let atStatementStart = true;
  while (i < n) {
    const c = src[i];
    if (c === "#") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    const triple = src.startsWith('"""', i) ? '"""' : src.startsWith("'''", i) ? "'''" : null;
    if (triple) {
      const end = src.indexOf(triple, i + 3);
      const stop = end === -1 ? n : end + 3;
      const chunk = src.slice(i, stop);
      out += atStatementStart ? chunk.replace(/[^\n]/g, "") : chunk;
      i = stop;
      atStatementStart = false;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n") {
        if (src[j] === "\\") j++;
        j++;
      }
      out += src.slice(i, j + 1);
      i = j + 1;
      atStatementStart = false;
      continue;
    }
    out += c;
    if (c === "\n") atStatementStart = true;
    else if (!/\s/.test(c)) atStatementStart = false;
    i++;
  }
  return out;
}

const visible = (path, text) => (path.endsWith(".py") ? stripPy(text) : stripJs(text));

/** `file:line: text` for every whole-word first name left after comments are removed. */
function namesIn(path, text) {
  let shown = visible(path, text);
  for (const re of ALLOW.get(path) ?? []) shown = shown.replace(re, "");
  const out = [];
  shown.split("\n").forEach((line, i) => {
    if (NAME.test(line)) out.push(`${path}:${i + 1}: ${line.trim().slice(0, 140)}`);
    NAME.lastIndex = 0;
  });
  return out;
}

test("the scan covers the app, the engine and the API, and never a test file", () => {
  assert.ok(files.length > 100, `${files.length} files`);
  for (const must of ["src/lib/advisors.ts", "src/app/advisor/[termId]/page.tsx", "src/app/advisor/AdvisorProvider.tsx", "scheduler/cloud.py", "scheduler/models.py", "api/engine.py"]) {
    assert.ok(files.some((f) => rel(f) === must), `${must} is scanned`);
  }
  assert.deepEqual(files.map(rel).filter((f) => TEST_FILE.test(f)), []);
});

test("no person's first name in user-visible text: string literals, template literals and JSX text in src/, api/ and scheduler/", () => {
  const found = files.flatMap((f) => namesIn(rel(f), readFileSync(f, "utf8")));
  assert.deepEqual(found, [], `the screen never names a person; say "the program office" or "staff" (comments may name the client):\n${found.join("\n")}`);
});

test("the guard itself works: comments are ignored, strings and JSX text are not", () => {
  const e = FIRST_NAMES[0];
  const p = FIRST_NAMES[1];
  const js = [
    `// Ask ${e} to extend it (a line comment)`,
    `/* ${e} in a block */ const a = 1;`,
    `/** ${e} in JSDoc, with a 'quote */`,
    `{/* ${e} in a JSX comment */}`,
    `const url = "https://x.example/path"; const who = "Ask ${e}.";`, // the // in a string is not a comment
    `const re = /'/g; // ${e} after a regex literal holding a quote`,
    `<p>Waiting for ${e}</p>`,
    `const s = \`Ask ${p} to run it\`; const d = 4 / 2; // ${p} after a division`,
    `const no = "${e}ville and ${p}enon and ${e.toLowerCase()}@example.edu"; // lower case is an address, the other guard's job`,
    `const t = "${e}'s note"; // an apostrophe inside a string`,
  ].join("\n");
  assert.deepEqual(
    namesIn("src/x.tsx", js).map((h) => h.split(":")[1]),
    ["5", "7", "8", "10"],
  );
  const py = [
    `"""Parse ${e}'s workbooks (a module docstring)."""`,
    `# ${e} in a comment`,
    `def f():`,
    `    """${e} in a function docstring."""`,
    `    note = "Confirm with ${e} if"  # ${e} in a trailing comment`,
    `    return f"(marked by ${p}) {note}"`,
    `X = """${e} in a value string, not a docstring"""`,
    `y = 'a # ${e} inside a string'`,
    `z = '''`,
    `${p} in a value that continues`,
    `'''`,
  ].join("\n");
  assert.deepEqual(
    namesIn("scheduler/x.py", py).map((h) => h.split(":")[1]),
    ["5", "6", "7", "8", "10"],
  );
  // each hit is reported once per line, with the line's text
  assert.match(namesIn("scheduler/x.py", py)[0], /^scheduler\/x\.py:5: note = "Confirm with /);
});

test("the pattern bites on the sentences the app used to show", () => {
  const e = FIRST_NAMES[0];
  const p = FIRST_NAMES[1];
  for (const old of [`Ask ${e} to extend it.`, `Section changes are requests that ${e} approves or rejects.`, `Waiting for ${e}`, `Ask ${p} to run it with fewer workspaces.`, `(marked by ${e})`]) {
    assert.equal(namesIn("src/x.ts", `const s = "${old}";`).length, 1, old);
  }
});

test("the allowlist covers one phrase in one file, nothing more", () => {
  const p = FIRST_NAMES[1];
  const byline = `<p>${p} Dave · Team 10</p>`;
  assert.deepEqual(namesIn("src/app/showcase/page.tsx", byline), [], "the builder's byline on the showcase page");
  assert.equal(namesIn("src/app/showcase/page.tsx", `${byline}\n<p>Ask ${p}.</p>`).length, 1, "any other mention in that file still fails");
  assert.equal(namesIn("src/app/other/page.tsx", byline).length, 1, "the byline is not allowed elsewhere");
});
