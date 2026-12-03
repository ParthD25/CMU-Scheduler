// node --test src/lib/dependabot.test.mjs — security T1.5: .github/dependabot.yml parses, and its keys are pinned.
// Three ecosystems (npm, pip, github-actions) at the repository root, weekly, every pull request against `testing`
// (feature branch → PR → testing → main), minor and patch bumps grouped into one pull request per ecosystem, majors
// one by one, a small open pull request limit and a 7-day cooldown. A typo in a key makes Dependabot reject the whole
// file (no pull requests at all, shown only on GitHub's Dependabot tab), so the exact key set is part of the pin.
// The YAML is read with js-yaml (eslint's own YAML reader, installed with the dev tools; load() is the safe schema in
// version 4: no custom tags, no code). The file was also checked with Python's yaml.safe_load when it was written.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const yaml = createRequire(import.meta.url)("js-yaml");
const config = yaml.load(readFileSync(join(ROOT, ".github", "dependabot.yml"), "utf8"));

const ECOSYSTEMS = ["npm", "pip", "github-actions"];
const UPDATE_KEYS = ["cooldown", "directory", "groups", "open-pull-requests-limit", "package-ecosystem", "schedule", "target-branch"];

test("dependabot.yml: version 2, exactly npm, pip and github-actions, each once, at the repository root", () => {
  assert.deepEqual(Object.keys(config).sort(), ["updates", "version"]);
  assert.equal(config.version, 2);
  assert.deepEqual(config.updates.map((u) => u["package-ecosystem"]), ECOSYSTEMS);
  for (const u of config.updates) assert.equal(u.directory, "/", u["package-ecosystem"]);
  // what each ecosystem reads is there
  for (const f of ["package.json", "package-lock.json", "requirements.in", "requirements.txt", "requirements-dev.txt", "requirements-ci.txt"]) assert.ok(existsSync(join(ROOT, f)), f);
  assert.ok(readdirSync(join(ROOT, ".github", "workflows")).some((n) => n.endsWith(".yml")), "workflows to update");
});

test("dependabot.yml: every ecosystem is weekly, targets testing, groups minor and patch, limits open pull requests and waits 7 days", () => {
  for (const u of config.updates) {
    const name = u["package-ecosystem"];
    assert.deepEqual(Object.keys(u).sort(), UPDATE_KEYS, `${name}: exactly these keys (a typo makes Dependabot refuse the file)`);
    assert.equal(u["target-branch"], "testing", `${name}: pull requests go to testing, never straight to main`);
    assert.equal(u.schedule.interval, "weekly", name);
    assert.equal(u.schedule.day, "monday", name);
    assert.match(u.schedule.time, /^\d{2}:\d{2}$/, name);
    assert.equal(u.schedule.timezone, "America/New_York", name);
    assert.ok(Number.isInteger(u["open-pull-requests-limit"]) && u["open-pull-requests-limit"] >= 1 && u["open-pull-requests-limit"] <= 5, `${name}: a small limit`);
    assert.deepEqual(u.cooldown, { "default-days": 7 }, name);
    const groups = Object.entries(u.groups);
    assert.equal(groups.length, 1, `${name}: one group`);
    const [groupName, group] = groups[0];
    assert.match(groupName, /^[a-z-]+-minor-and-patch$/, name);
    assert.deepEqual(group, { patterns: ["*"], "update-types": ["minor", "patch"] }, `${name}: minor and patch together; a major stays its own pull request`);
  }
});

test("dependabot.yml: the YAML reader rejects what Dependabot would (a self-test)", () => {
  assert.throws(() => yaml.load("version: 2\nupdates:\n  - package-ecosystem: npm\n   directory: /\n"), /bad indentation|end of the stream|YAMLException/i);
  assert.throws(() => yaml.load("a: !!js/function 'function () {}'\n"), /unknown tag/i, "no code-bearing tags");
});
