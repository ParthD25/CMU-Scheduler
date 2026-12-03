// node --test src/lib/no-hardcoded-owner.test.mjs — round 6 §2.9: no address is hard-coded anywhere. The scan covers
// src/, api/, scheduler/, scripts/, tests/, docs/, .github/, firestore.rules and .env.example and fails on
//   - any address at a personal-mail domain (the two Google ones first of all), also URL-encoded ("%40");
//   - the old pinned literal, as a whole address or as its bare handle;
//   - the real CMU handles the project has known, at any cmu.edu domain;
//   - in .env.example, any address that isn't an example.com / example.edu / example.org placeholder.
// The forbidden strings are spelled in pieces here so this file never trips itself. The CI job runs the same
// personal-mail grep over the whole tree; this test runs on every `node --test`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SCAN = ["src", "api", "scheduler", "scripts", "tests", "docs", ".github", "firestore.rules", ".env.example"];
const SKIP_DIRS = new Set(["node_modules", ".next", ".venv", ".git", "__pycache__", "screens"]);
const BINARY = /\.(png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|otf|xlsx|xls|zip|gz|pyc|lock)$/i;

function walk(path, out) {
  const st = statSync(path);
  if (st.isDirectory()) {
    for (const name of readdirSync(path)) if (!SKIP_DIRS.has(name)) walk(join(path, name), out);
  } else if (!BINARY.test(path)) out.push(path);
  return out;
}
const files = SCAN.flatMap((p) => {
  try {
    return walk(join(ROOT, p), []);
  } catch {
    return []; // a scanned path that doesn't exist in this checkout
  }
});
const rel = (f) => relative(ROOT, f).split("\\").join("/");

const PERSONAL_DOMAINS = ["gm" + "ail", "google" + "mail", "yahoo", "outlook", "hotmail", "icloud", "proton"];
const PERSONAL = new RegExp(`[a-z0-9._%+-]+(?:@|%40)(?:${PERSONAL_DOMAINS.join("|")})\\.(?:com|me)\\b`, "gi");
const OLD_HANDLE = "pd" + "ave" + "7848";
const OLD_LITERAL = new RegExp(`${OLD_HANDLE}(?:@|%40)[a-z0-9.-]+`, "gi");
const OLD_HANDLE_RE = new RegExp(`\\b${OLD_HANDLE}\\b`, "gi");
const CMU_HANDLES = ["e" + "nl", "parth" + "dav", "parth" + "\\." + "dave", "parth" + "dave", "pd" + "ave"];
const CMU_REAL = new RegExp(`\\b(?:${CMU_HANDLES.join("|")})@(?:[a-z0-9-]+\\.)*cmu\\.edu\\b`, "gi");
const ANY_ADDRESS = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const PLACEHOLDER = /@(?:[a-z0-9-]+\.)*example\.(?:com|edu|org)$/i;

function hits(re, { only } = {}) {
  const out = [];
  for (const f of files) {
    if (only && !only(rel(f))) continue;
    const text = readFileSync(f, "utf8");
    text.split("\n").forEach((line, i) => {
      for (const m of line.matchAll(re)) out.push(`${rel(f)}:${i + 1}: ${m[0]}`);
    });
  }
  return out;
}

test("the scan covers the repo (not an empty directory)", () => {
  assert.ok(files.length > 150, `${files.length} files`);
  for (const must of ["src/lib/roles.ts", "firestore.rules", ".env.example", "scheduler/cloud.py", "api/engine.py", ".github/workflows/ci.yml", "docs/SECURITY.md"]) {
    assert.ok(files.some((f) => rel(f) === must), `${must} is scanned`);
  }
});

test("no address at a personal-mail domain anywhere (gmail, googlemail, yahoo, outlook, hotmail, icloud, proton; '@' or '%40')", () => {
  const found = hits(PERSONAL);
  assert.deepEqual(found, [], `personal-mail addresses are never committed; use example.com / example.edu / example.org:\n${found.join("\n")}`);
});

test("the old pinned owner literal is gone, as an address and as a bare handle", () => {
  const found = [...hits(OLD_LITERAL), ...hits(OLD_HANDLE_RE)];
  assert.deepEqual([...new Set(found)], [], `the round-5 bootstrap address must not appear anywhere:\n${found.join("\n")}`);
});

test("no real CMU handle at a cmu.edu domain (the client's and the builder's addresses stay out of the repo)", () => {
  const found = hits(CMU_REAL);
  assert.deepEqual(found, [], `real people's addresses are never committed; use name@andrew.cmu.edu only as a format example, or example.edu:\n${found.join("\n")}`);
});

test(".env.example holds only example.com / example.edu / example.org placeholders", () => {
  const bad = hits(ANY_ADDRESS, { only: (p) => p === ".env.example" }).filter((h) => !PLACEHOLDER.test(h.split(": ").slice(1).join(": ")));
  assert.deepEqual(bad, [], `.env.example is the template people copy; every address in it must be a placeholder:\n${bad.join("\n")}`);
});

test("the guard itself works: it would catch each forbidden form", () => {
  const sample = [`someone@${"gm" + "ail"}.com`, `you%40${"google" + "mail"}.com`, `${OLD_HANDLE}@anything.example`, OLD_HANDLE, `${"e" + "nl"}@andrew.cmu.edu`, `${"parth" + "dav"}@cmu.edu`].join("\n");
  assert.equal([...sample.matchAll(PERSONAL)].length, 2);
  assert.equal([...sample.matchAll(OLD_LITERAL)].length, 1);
  assert.equal([...sample.matchAll(OLD_HANDLE_RE)].length, 2);
  assert.equal([...sample.matchAll(CMU_REAL)].length, 2);
  assert.ok(PLACEHOLDER.test("name@example.edu") && PLACEHOLDER.test("x@andrew.example.edu") && !PLACEHOLDER.test("name@school.edu"));
  assert.equal([...`viewer@${"gm" + "ail"}.example.com`.matchAll(PERSONAL)].length, 0, "a placeholder under example.com is allowed");
  assert.equal([...`smtps://user:pw@smtp.${"gm" + "ail"}.com:465`.matchAll(PERSONAL)].length, 0, "an SMTP host is not an address");
});
