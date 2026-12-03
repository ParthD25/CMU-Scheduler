// node --test src/lib/node-engines.test.mjs — round 9, QA N6: one Node major everywhere. package.json's engines
// names it ("24.x", not ">=20": Vercel warned that an open range upgrades on its own; an exact major overrides the
// project's Node setting, which is 24.x today), the lockfile's root entry repeats it, CI's setup-node runs it and the
// docs say it. scripts/package.json declares the scripts ESM, so a plain .js there is a module and CommonJS stays .cjs.
// The MODULE_TYPELESS_PACKAGE_JSON warning seen when a script or test imports src/**/*.ts comes from those .ts files
// (no "type" over src/), not from scripts/; declaring that type changes how next.config.ts and the bundler load src/,
// so it waits for a change that can be checked with a build.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (...p) => readFileSync(join(ROOT, ...p), "utf8");
const MAJOR = "24";

test("package.json pins one Node major, and the lockfile's root entry says the same", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.deepEqual(pkg.engines, { node: `${MAJOR}.x` });
  const lock = JSON.parse(read("package-lock.json"));
  assert.deepEqual(lock.packages[""].engines, pkg.engines);
});

test("CI runs the pinned major, and the docs name it", () => {
  const workflows = readdirSync(join(ROOT, ".github", "workflows")).filter((n) => n.endsWith(".yml"));
  let named = 0;
  for (const f of workflows) {
    const y = read(".github", "workflows", f);
    const versions = [...y.matchAll(/node-version:\s*["']?([\w.]+)/g)].map((m) => m[1]);
    named += versions.length;
    for (const v of versions) assert.equal(v.split(".")[0], MAJOR, `${f} node-version ${v}`);
  }
  assert.ok(named > 0, "setup-node names a version");
  const ci = read(".github", "workflows", "ci.yml");
  assert.ok([...ci.matchAll(/node-version:\s*["']?([\w.]+)/g)].length > 0, "ci.yml setup-node names a version");
  for (const f of [["README.md"], ["docs", "DEPLOYMENT.md"], ["docs", "HANDOFF.md"]]) {
    const text = read(...f);
    assert.match(text, new RegExp(`Node ${MAJOR}\\b`), f.join("/"));
    assert.doesNotMatch(text, /Node (1\d|2[0-3])\+?\b/, `${f.join("/")}: no older Node major`);
  }
});

test("scripts/ is ESM: scripts/package.json says so, no plain .js, CommonJS only in .cjs", () => {
  assert.deepEqual(JSON.parse(read("scripts", "package.json")), { type: "module" });
  const files = readdirSync(join(ROOT, "scripts"), { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && !d.parentPath.includes("__pycache__"))
    .map((d) => join(d.parentPath, d.name).slice(ROOT.length));
  const js = files.filter((f) => /\.[cm]?js$/.test(f));
  assert.ok(js.length > 0, "scripts found");
  assert.deepEqual(js.filter((f) => f.endsWith(".js")), [], "a .js under scripts/ would load as ESM");
  for (const f of js.filter((f) => f.endsWith(".cjs"))) assert.match(read(f), /\brequire\(/, `${f} is CommonJS`);
  for (const f of js.filter((f) => f.endsWith(".mjs"))) assert.doesNotMatch(read(f), /\bmodule\.exports\b/, `${f} is ESM`);
});
