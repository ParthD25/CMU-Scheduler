// node --test src/lib/uv-docs.test.mjs — round 10: uv is the default for Python, in the docs as in CI and on Vercel.
// The setup instructions say npm run setup:py (uv venv + uv pip sync --require-hashes) and never send anyone back to
// pip or a hand-made venv, which installs without the hashes and drifts from the lock.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const DOCS = ["README.md", "docs/DEPLOYMENT.md", "docs/HANDOFF.md"];

test("the setup docs never install with pip or make a venv by hand", () => {
  for (const rel of DOCS) {
    const text = read(rel);
    assert.doesNotMatch(text, /(?<!uv )pip install/, `${rel}: pip install (use npm run setup:py, or uv pip sync)`);
    assert.doesNotMatch(text, /python3? -m venv/, `${rel}: python -m venv (use uv venv)`);
    assert.doesNotMatch(text, /\.venv\/bin\/pip\b/, `${rel}: .venv/bin/pip`);
  }
});

test("README and DEPLOYMENT give the uv setup: npm run setup:py, the hashed sync, and uv as a prerequisite", () => {
  for (const rel of ["README.md", "docs/DEPLOYMENT.md"]) {
    const text = read(rel);
    assert.match(text, /npm run setup:py/, rel);
    assert.match(text, /uv pip sync --require-hashes/, rel);
    assert.match(text, /\[uv\]\(https:\/\/docs\.astral\.sh\/uv\/\)/, `${rel} names uv as a prerequisite`);
  }
  assert.match(read("docs/DEPLOYMENT.md"), /uv venv --clear/, "how to start over from an old pip-made .venv");
  assert.match(read("docs/HANDOFF.md"), /uv pip sync --require-hashes requirements\.txt/, "the engine host installs the runtime lock");
});
