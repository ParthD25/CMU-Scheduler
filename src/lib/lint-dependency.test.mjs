import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { Linter } from "eslint";

// Next 16.4.6's only fast-glob consumer uses globSync(pattern, { onlyDirectories: true }).
// Exercise that real consumer so the narrowly scoped replacement cannot silently break monorepo linting.
const require = createRequire(import.meta.url);
const { getRootDirs } = require("@next/eslint-plugin-next/dist/utils/get-root-dirs.js");
const nextPlugin = require("@next/eslint-plugin-next");

test("Next ESLint root-directory resolution survives the brace-parser replacement", () => {
  const dir = mkdtempSync(join(tmpdir(), "next-lint-roots-"));
  try {
    for (const app of ["web", "admin", "other"]) mkdirSync(join(dir, app));
    writeFileSync(join(dir, "not-a-directory"), "fixture");
    // tinyglobby returns relative paths for absolute patterns. Next consumes them with fs/path;
    // verify the resolved directories and exercise the real consuming rule below.
    const roots = (rootDir) => getRootDirs({ cwd: dir, settings: { next: { rootDir } } }).map((p) => resolve(p)).sort();
    assert.deepEqual(roots(undefined), [dir]);
    assert.deepEqual(roots(join(dir, "web")), [join(dir, "web")]);
    assert.deepEqual(roots(`${dir}/*`), ["admin", "other", "web"].map((s) => join(dir, s)));
    assert.deepEqual(roots(`${dir}/{web,admin}/`), [join(dir, "admin"), join(dir, "web")]);
    assert.deepEqual(roots([`${dir}/web`, `${dir}/admin`, null]), [join(dir, "admin"), join(dir, "web")]);
    assert.deepEqual(roots(join(dir, "missing")), []);
    assert.deepEqual(roots(join(dir, "web").replaceAll("/", "\\")), [join(dir, "web")]);
    mkdirSync(join(dir, "web", "pages"));
    writeFileSync(join(dir, "web", "pages", "about.js"), "export default function Page() {}");
    mkdirSync(join(dir, "admin", "pages"));
    writeFileSync(join(dir, "admin", "pages", "dashboard.js"), "export default function Page() {}");
    const messages = new Linter().verify('const links = <><a href="/about">About</a><a href="/dashboard">Dashboard</a></>', {
      languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
      plugins: { "@next/next": nextPlugin },
      settings: { next: { rootDir: `${dir}/{web,admin}` } },
      rules: { "@next/next/no-html-link-for-pages": "error" },
    });
    assert.equal(messages.length, 2, JSON.stringify(messages));
    assert.ok(messages.every((m) => m.ruleId === "@next/next/no-html-link-for-pages"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
