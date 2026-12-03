// node --test src/lib/ci-deps.test.mjs — round 2 (2026-10-31), audit area I: the glob/minimatch advisories
// (GHSA-3g3m-2fjr-6pw4, GHSA-g3hv-75wg-m249) are fixed by two narrow overrides, Ruff is pinned and configured, and
// the workflows spend minutes only where they should. A blanket "minimatch" override would fix the audit and break
// ESLint: minimatch 11 is not callable, and eslint, @eslint/eslintrc and the react/import/jsx-a11y plugins call
// require("minimatch")(...). docs/SECURITY_REMEDIATION.md ("Dependency follow-up") has the reasoning.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (...p) => readFileSync(join(ROOT, ...p), "utf8");
// the workflows read as YAML (js-yaml, as dependabot.test.mjs reads dependabot.yml)
const yaml = createRequire(import.meta.url)("js-yaml");

test("package.json overrides glob and only the minimatch@^10 range, never every minimatch", () => {
  const { overrides } = JSON.parse(read("package.json"));
  assert.equal(overrides.glob, "14.0.3");
  assert.equal(overrides["minimatch@^10"], "11.0.3");
  assert.equal(overrides.minimatch, undefined, "a blanket override makes require('minimatch') uncallable for ESLint");
  const { devDependencies } = JSON.parse(read("package.json"));
  assert.match(devDependencies.eslint, /^\^9\./, "not npm audit's suggested eslint downgrade");
  assert.equal(devDependencies["eslint-config-next"], "16.4.6");
});

// 2026-11-19 (dependency review): the tinyglobby replacement is keyed by the Next ESLint plugin's exact version.
// A bump of eslint-config-next that keeps the old key still installs and audits clean, but the replacement is
// dropped and fast-glob 3 comes back with micromatch and braces. The key moves with the pin, in the same change.
test("the tinyglobby replacement is keyed to the pinned Next ESLint plugin, and the lockfile has no fast-glob chain", () => {
  const { devDependencies, overrides } = JSON.parse(read("package.json"));
  const key = `@next/eslint-plugin-next@${devDependencies["eslint-config-next"]}`;
  assert.deepEqual(Object.keys(overrides).filter((k) => k.startsWith("@next/eslint-plugin-next")), [key]);
  assert.deepEqual(overrides[key], { "fast-glob": "npm:tinyglobby@0.2.17" });
  const { packages } = JSON.parse(read("package-lock.json"));
  const at = (name) => Object.keys(packages).filter((k) => k === `node_modules/${name}` || k.endsWith(`/node_modules/${name}`));
  assert.equal(packages["node_modules/eslint-config-next"].version, devDependencies["eslint-config-next"]);
  assert.equal(packages["node_modules/@next/eslint-plugin-next"].version, devDependencies["eslint-config-next"]);
  assert.deepEqual(at("fast-glob").map((k) => [k, packages[k].name, packages[k].version]), [["node_modules/fast-glob", "tinyglobby", "0.2.17"]]);
  for (const name of ["micromatch", "braces"]) assert.deepEqual(at(name), [], `${name} is back: the replacement was dropped`);
});

// 2026-11-19 (dependency review): the patch releases of react, react-dom, firebase-admin and zod are in. These are
// floors, not pins: the next bump passes with no edit here, a downgrade does not.
test("react, react-dom, firebase-admin and zod are at least the 2026-11-19 patch releases; zod's two pins agree; jwks-rsa is still the patched one", () => {
  const { dependencies, overrides } = JSON.parse(read("package.json"));
  const { packages } = JSON.parse(read("package-lock.json"));
  const parts = (v) => v.replace(/^\^/, "").split(".").map(Number);
  const atLeast = (v, floor) => {
    const [a, b] = [parts(v), parts(floor)];
    const i = a.findIndex((n, j) => n !== b[j]);
    return i === -1 || a[i] > b[i];
  };
  for (const [name, floor] of [["react", "19.3.1"], ["react-dom", "19.3.1"], ["firebase-admin", "14.5.1"], ["zod", "4.6.7"]]) {
    assert.ok(atLeast(dependencies[name], floor), `package.json: ${name} ${dependencies[name]} is below ${floor}`);
    assert.ok(atLeast(packages[`node_modules/${name}`].version, floor), `lockfile: ${name} is below ${floor}`);
  }
  // zod is pinned twice: as a dependency and as an override for the copies the AI SDK asks for. Both lines move.
  assert.match(dependencies.zod, /^\d+\.\d+\.\d+$/, "an exact pin");
  assert.equal(overrides.zod, dependencies.zod);
  const zods = Object.entries(packages).filter(([k]) => k === "node_modules/zod" || k.endsWith("/node_modules/zod"));
  assert.deepEqual(zods.map(([k, v]) => [k, v.version]), [["node_modules/zod", dependencies.zod]]);
  // scripts/patch-jwks-rsa.cjs (postinstall) accepts jwks-rsa 4.1.0 only; firebase-admin is what brings it in.
  assert.equal(packages["node_modules/firebase-admin"].dependencies["jwks-rsa"], "^4.0.1");
  assert.equal(packages["node_modules/jwks-rsa"].version, "4.1.0");
});

test("the lockfile holds the patched glob and minimatch; the only older minimatch is 3.1.5 under ESLint 9 tooling", () => {
  const { packages } = JSON.parse(read("package-lock.json"));
  const at = (name) => Object.entries(packages).filter(([k]) => k === `node_modules/${name}` || k.endsWith(`/node_modules/${name}`));
  assert.deepEqual(at("glob").map(([k, v]) => [k, v.version]), [["node_modules/glob", "14.0.3"]]);
  assert.deepEqual(
    at("minimatch").map(([k, v]) => [k, v.version]).sort(),
    [
      ["node_modules/@eslint/config-array/node_modules/minimatch", "3.1.5"],
      ["node_modules/@eslint/eslintrc/node_modules/minimatch", "3.1.5"],
      ["node_modules/eslint-plugin-import/node_modules/minimatch", "3.1.5"],
      ["node_modules/eslint-plugin-jsx-a11y/node_modules/minimatch", "3.1.5"],
      ["node_modules/eslint-plugin-react/node_modules/minimatch", "3.1.5"],
      ["node_modules/eslint/node_modules/minimatch", "3.1.5"],
      ["node_modules/minimatch", "11.0.3"],
    ],
  );
  for (const [k] of at("minimatch").filter(([, v]) => v.version === "3.1.5")) assert.ok(packages[k].dev, `${k} is dev-only`);
});

test("Ruff is pinned, its rules are written out, and CI runs it", () => {
  assert.match(read("requirements-dev.txt"), /^ruff==0\.17\.1$/m);
  assert.match(read("requirements-ci.txt"), /^ruff==0\.17\.1 \\$/m, "in the hashed lock (npm run lock:py)");
  const cfg = read("ruff.toml");
  assert.match(cfg, /^target-version = "py311"$/m);
  assert.match(cfg, /^select = \["E4", "E7", "E9", "F"\]$/m, "an explicit rule set, so a Ruff upgrade cannot change it");
  assert.match(read(".github", "workflows", "ci.yml"), /^\s+- run: \.venv\/bin\/ruff check \.$/m);
  // Round 2 review (2026-10-31): E4/E7/E9/F is the pre-0.17 default set; 0.17 enables far more by default.
  const docs = read("docs", "SECURITY_REMEDIATION.md");
  for (const [name, text] of [["ruff.toml", cfg], ["SECURITY_REMEDIATION.md", docs]]) {
    assert.match(text, /pre-0\.17 defaults/, name);
    assert.doesNotMatch(text, /default rules as of 0\.17|Ruff's defaults, so/, name);
  }
});

test("the CI billing blocker is dated from the first refused run, not a later one", () => {
  // Round 2 review (2026-10-31): the last job that ran was 39072322751 (main, 2026-10-17 21:46Z); every run from
  // 39073576771 (2026-10-17 22:04Z) on has 0 steps. "since 2026-10-29" came from a 40-run sample.
  const docs = read("docs", "SECURITY_REMEDIATION.md").replace(/\s+/g, " ");
  assert.match(docs, /No CI job has started since 2026-10-17 22:04Z/);
  assert.match(docs, /39072322751 \(`main`, success, 2026-10-17 21:46Z\)/);
  assert.match(docs, /39073576771 \(2026-10-17 22:04Z\)/);
  assert.doesNotMatch(docs, /since 2026-10-29/);
});

// 2026-11-25 (round ten, after PR 171): the workflow policy. Push review runs on every branch push and calls ci.yml and
// trivy.yml, and two of its jobs hold what the branch's code must never reach: the comment job's write token and the
// Codex job's OpenAI key. A YAML syntax pass (actionlint) accepts a workflow that hands either to the branch, skips a
// check or fetches an unpinned tool. Round nine read every expression and every shell command with two hand-written
// readers, and its reviews found 36 ways past them. This version reads less and pins more:
//   1. Each job that writes or holds a secret is pinned whole, by a hash of the job as YAML reads it (keys sorted,
//      actions named without their commit, so Dependabot's SHA bumps still pass). Any change to it changes its hash
//      here, on purpose, after a review of the change.
//   2. Each workflow's name, triggers, token, env and concurrency are written out here, exactly.
//   3. Every other job names no secret, no `github.token` and not the whole `github` context, keeps the workflow's
//      read-only token (actions still get it through their default inputs), uses only these actions at a full commit
//      SHA, and runs the listed setup and check steps in order. The npm scripts a check runs are not pinned.
//   4. Every `run:` line that names an installer or downloader on the FETCHER list (pip, uv, npm, npx, curl, wget,
//      apt, docker, gh and the rest), alone or at the end of a path (`/usr/bin/curl`), in a job that is not pinned or
//      an npm script one runs, is listed exactly (a pinned job's lines are fixed by its hash). Tools missing from
//      that list are not read inside npm scripts.
// It reads YAML, not shell: a command spelled to hide what it runs is out of scope. Anyone who can push can change any
// workflow, so this guards against mistakes, not against people with push access.
// violations() holds every rule; the self-test below plants a break of each one and checks that it is caught.

const WORKFLOW_FILES = ["add-to-project.yml", "ci.yml", "firebase-rules.yml", "graphify.yml", "push-review.yml", "trivy.yml"];

// Pull requests run CI and Trivy themselves; every branch push runs them inside Push review. Under Push review
// (github.workflow is the caller's name) the group ends in the commit's SHA, so no commit's review cancels another's;
// on a pull request a newer push cancels the older run.
const perCommitUnderPushReview = (name) => ({
  group: `${name}-\${{ github.workflow }}-\${{ github.ref }}\${{ github.workflow == 'Push review' && format('-{0}', github.sha) || '' }}`,
  "cancel-in-progress": true,
});
const FIREBASE_PATHS = ["firestore.rules", "firestore.indexes.json", "firebase.json", ".firebaserc", ".github/workflows/firebase-rules.yml"];
const READ_ONLY = { contents: "read" };

/** Each workflow's top level, exactly. The names matter: ci.yml and trivy.yml give each commit its own concurrency
 *  group only when the caller is named "Push review". No workflow has `defaults`; only firebase-rules.yml has an
 *  `env`, and it holds whether a key is set, never the key. Push review runs on push only (never pull_request_target
 *  or workflow_run), so only someone who can push starts the jobs that hold its key and its write token. */
const TOP = {
  "add-to-project.yml": {
    name: "Add to team project",
    // pull_request, not pull_request_target (SEC-006): a fork's pull request never runs with the token
    on: { issues: { types: ["opened", "reopened", "transferred"] }, pull_request: { types: ["opened", "reopened"] } },
    permissions: { contents: "read", issues: "read", "pull-requests": "read" },
    jobs: ["add-to-project"],
  },
  "ci.yml": { name: "CI", on: { pull_request: null, workflow_call: null }, permissions: READ_ONLY, concurrency: perCommitUnderPushReview("ci"), jobs: ["python", "web"] },
  "firebase-rules.yml": {
    name: "Firestore rules",
    on: { push: { branches: ["main"], paths: FIREBASE_PATHS }, pull_request: { paths: FIREBASE_PATHS }, schedule: [{ cron: "17 12 * * 1" }], workflow_dispatch: null },
    permissions: READ_ONLY,
    env: { FIREBASE_TOOLS: "15.33.0", HAS_SA: "${{ secrets.GCP_SA_KEY != '' || secrets.FIREBASE_SERVICE_ACCOUNT != '' }}" },
    concurrency: { group: "${{ github.workflow }}-${{ github.event_name }}-${{ github.ref }}", "cancel-in-progress": true },
    jobs: ["test", "deploy", "drift"],
  },
  "graphify.yml": { name: "Graphify", on: "push", permissions: READ_ONLY, jobs: ["index"] },
  "push-review.yml": { name: "Push review", on: { push: { branches: ["**"] } }, permissions: READ_ONLY, jobs: ["ci", "trivy", "scheduling", "codex", "report"] },
  "trivy.yml": { name: "Trivy", on: { pull_request: null, workflow_call: null }, permissions: READ_ONLY, concurrency: perCommitUnderPushReview("trivy"), jobs: ["trivy"] },
};

/** The jobs that write or hold a secret, pinned whole (see jobHash). After a reviewed change, put the hash the failure
 *  prints. What each may do:
 *  - push-review.yml report: the only job with a write token. It checks out nothing and runs no action, so no branch
 *    code runs beside the token; it reads the other jobs' results through env and comments on each open PR at that
 *    head, or on the commit.
 *  - push-review.yml codex: the OpenAI key goes to the Codex action alone, read-only and without sudo, and only when
 *    the CODEX_PUSH_REVIEW variable is true. No script runs in the job.
 *  - firebase-rules.yml deploy and drift: the Google service-account key, on main only (a push, the weekly drift check
 *    or a run started by hand), never on a pull request.
 *  - add-to-project.yml add-to-project: the project token goes to that one action.
 *  The hash leaves out each action's commit so Dependabot's bumps pass; a new commit is only held to be a full SHA with
 *  its version beside it. The OpenAI key, the project token and the Google key go to openai/codex-action,
 *  actions/add-to-project and google-github-actions/auth, so check the release a bump of one of those brings. */
const PINNED_JOBS = {
  "add-to-project.yml add-to-project": "3e5113fba447ef3017d701df9a778aacc148f299b81350a45ef90e4e265912e8",
  "firebase-rules.yml deploy": "a448f0f50781c74d20c8f71484b849fd1f1ebf9e9c0741e116f36b053f3f4a83",
  "firebase-rules.yml drift": "040f5314bb6b91724544b4f2f7ca33b3fe85bb1a7849657e941c21538b2e4976",
  "push-review.yml codex": "dae2d722220f28b4780af40a53610e77b31b265721fe2adcbfffb42bbccf6d8a",
  "push-review.yml report": "6e550f2b1db533aca015fc35ebe3d2d8b63a66b6da2440dfbb319768d13d0cba",
};

/** A job that calls a workflow of this repository: exactly `uses`, so it hands over no inputs and no secrets. */
const CALLS = { "push-review.yml ci": "./.github/workflows/ci.yml", "push-review.yml trivy": "./.github/workflows/trivy.yml" };

const ACTIONS = ["actions/add-to-project", "actions/checkout", "actions/setup-node", "actions/setup-python", "actions/upload-artifact",
  "aquasecurity/trivy-action", "astral-sh/setup-uv", "google-github-actions/auth", "openai/codex-action"];
// what a job that is not pinned may have; no permissions, env, needs, container, services, defaults, environment or
// continue-on-error, and a step has no continue-on-error, working-directory or timeout
const JOB_KEYS = ["name", "runs-on", "timeout-minutes", "strategy", "outputs", "steps", "if"];
const STEP_KEYS = ["id", "name", "if", "uses", "with", "run", "env", "shell"];
const JOB_IF = { "firebase-rules.yml test": "github.event_name != 'schedule'" };
const STRATEGY = { "ci.yml python": { "fail-fast": false, matrix: { "python-version": ["3.11", "3.12", "3.13"] } } };
const STEP_ENV = ["PYTHONPATH"];

const afterSuccess = (id) => `\${{ !cancelled() && steps.${id}.outcome == 'success' }}`;
const lines = (...l) => `${l.join("\n")}\n`;
const RULES_TESTS = lines('if [ -n "${JAVA_HOME_21_X64:-}" ]; then export JAVA_HOME="$JAVA_HOME_21_X64" PATH="$JAVA_HOME_21_X64/bin:$PATH"; fi', "npm run test:rules");
const UV_SYNC_313 = "uv venv --python 3.13 && uv pip sync --require-hashes requirements-ci.txt";
const TRIVY = { "scan-type": "fs", "scan-ref": ".", "exit-code": "1", format: "table", version: "v0.70.0", timeout: "10m", cache: true, "skip-dirs": "node_modules,.next,.venv,venv,data,output,real_data" };
const CHECKOUT = { uses: "actions/checkout", with: { "persist-credentials": false } };
const SETUP_NODE = { uses: "actions/setup-node", with: { "node-version": 24, cache: "npm" } };
const setupPython = (version) => ({ uses: "actions/setup-python", with: { "python-version": version } });
const SETUP_UV = { uses: "astral-sh/setup-uv" };
const SETUP_UV_CACHED = { ...SETUP_UV, with: { "enable-cache": true, "cache-dependency-glob": "requirements-ci.txt" } };

/** Every ordered step of an ordinary job, including its setup. Action SHAs are checked separately. */
const STEPS = {
  "ci.yml python": [
    CHECKOUT,
    setupPython("${{ matrix.python-version }}"),
    SETUP_UV_CACHED,
    { id: "python-deps", run: "uv venv --python ${{ matrix.python-version }} && uv pip sync --require-hashes requirements-ci.txt" },
    { run: ".venv/bin/ruff check ." },
    { if: afterSuccess("python-deps"), run: ".venv/bin/python -m pytest -q" },
  ],
  "ci.yml web": [
    CHECKOUT,
    SETUP_NODE,
    { id: "node-deps", run: "npm ci" },
    // what ships has no known advisory (docs/SECURITY_REMEDIATION.md, "Dependency follow-up")
    { run: "npm audit --omit=dev --audit-level=moderate" },
    // git only: it runs whatever failed before it
    { name: "No unexpected personal emails", if: "${{ !cancelled() }}", run: lines(
      "hits=$(git grep -nIiE '@(gmail|googlemail|yahoo|outlook|hotmail|icloud|proton)\\.(com|me)' -- . ':!package-lock.json' || true)",
      "hits=$(printf '%s\\n' \"$hits\" | grep -v '^$' || true)",
      'if [ -n "$hits" ]; then',
      '  echo "$hits"',
      "  exit 1",
      "fi") },
    { if: afterSuccess("node-deps"), run: "npm run typecheck" },
    { if: afterSuccess("node-deps"), run: "npm run lint" },
    { if: afterSuccess("node-deps"), ...setupPython("3.13") },
    { if: afterSuccess("node-deps"), ...SETUP_UV_CACHED },
    { id: "python-deps", if: afterSuccess("node-deps"), run: UV_SYNC_313 },
    { if: afterSuccess("python-deps"), run: 'node --test "src/**/*.test.mjs"' },
    // the Ask study on the four regression sets: it needs the npm install only, so a failed Python install does not
    // skip it. accept1, the blind acceptance set, never runs (see violations).
    { if: afterSuccess("node-deps"), run: 'for s in dev heldout heldout2 heldout3; do node scripts/webgpu-spike.mjs --dry --cases "$s" || exit 1; done' },
    { name: "Firestore rules tests", if: afterSuccess("node-deps"), run: RULES_TESTS },
    { if: afterSuccess("node-deps"), run: "npm run build" },
  ],
  "trivy.yml trivy": [
    CHECKOUT,
    { name: "Trivy vuln + misconfig", uses: "aquasecurity/trivy-action", with: { ...TRIVY, scanners: "vuln,misconfig", severity: "HIGH,CRITICAL", "ignore-unfixed": true } },
    { name: "Trivy secrets", if: "${{ !cancelled() }}", uses: "aquasecurity/trivy-action", with: { ...TRIVY, scanners: "secret", "skip-setup-trivy": true } },
  ],
  "push-review.yml scheduling": [
    CHECKOUT,
    setupPython("3.13"),
    SETUP_UV,
    { run: UV_SYNC_313 },
    { name: "Audit pinned Python runtime dependencies", if: "${{ !cancelled() }}", run: "uvx --from pip-audit==2.10.1 pip-audit --disable-pip --no-deps -r requirements.txt" },
    // A step with no shell runs under bash -e, so the fixed run must not stop the commit's own cases; the step fails if
    // either failed. The seed is the commit's first 8 hex digits; the comment shows it.
    { name: "Run fixed and commit-seeded cases", if: "${{ !cancelled() }}", id: "cases", env: { PYTHONPATH: "." }, run: lines(
      "seed=$((16#${GITHUB_SHA:0:8}))",
      'echo "seed=$seed" >> "$GITHUB_OUTPUT"',
      "status=0",
      ".venv/bin/python scripts/review-scheduling.py --seed 1 --cases 32 || status=1",
      '.venv/bin/python scripts/review-scheduling.py --seed "$seed" --cases 128 || status=1',
      'exit "$status"') },
  ],
  "firebase-rules.yml test": [
    CHECKOUT,
    SETUP_NODE,
    { run: "npm ci --omit=dev" },
    // the deploy job, which holds the key, waits on this job: the project and the file paths it deploys
    { name: "Firestore config parses", run: lines(
      "node --input-type=module -e \"",
      "  import { readFileSync } from 'node:fs';",
      "  const rc = JSON.parse(readFileSync('.firebaserc', 'utf8'));",
      "  const fb = JSON.parse(readFileSync('firebase.json', 'utf8'));",
      "  JSON.parse(readFileSync('firestore.indexes.json', 'utf8'));",
      "  if (rc.projects?.default !== 'cmu-scheduler') throw new Error('unexpected default project in .firebaserc');",
      "  if (fb.firestore?.rules !== 'firestore.rules') throw new Error('firebase.json firestore.rules path');",
      "  if (fb.firestore?.indexes !== 'firestore.indexes.json') throw new Error('firebase.json firestore.indexes path');",
      "  const rules = readFileSync('firestore.rules', 'utf8');",
      "  if (!rules.includes(\\\"rules_version = '2';\\\")) throw new Error('firestore.rules missing rules_version');",
      "\"") },
    { name: "Firestore rules tests", run: RULES_TESTS },
  ],
  "graphify.yml index": [
    CHECKOUT,
    setupPython("3.12"),
    { name: "Build the code graph", shell: "bash", run: lines(
      "python -m pip install graphifyy==0.9.112",
      'source_dir="$(mktemp -d "$RUNNER_TEMP/graphify-source.XXXXXX")"',
      "git ls-files -z -- '*.py' '*.ts' '*.tsx' '*.js' '*.jsx' '*.mjs' '*.cjs' '*.css' '*.sh' \\",
      '  | tar --null -T - -cf - | tar -xf - -C "$source_dir"',
      'graphify extract "$source_dir" --code-only --max-workers 2 --out "$RUNNER_TEMP/graphify-build"',
      'graphify cluster-only "$RUNNER_TEMP/graphify-build" --no-label --no-viz',
      'test -s "$RUNNER_TEMP/graphify-build/graphify-out/graph.json"',
      'test -s "$RUNNER_TEMP/graphify-build/graphify-out/GRAPH_REPORT.md"') },
    { uses: "actions/upload-artifact", with: {
      name: "graphify-${{ github.sha }}",
      path: lines(
        "${{ runner.temp }}/graphify-build/graphify-out/graph.json",
        "${{ runner.temp }}/graphify-build/graphify-out/GRAPH_REPORT.md"),
      "retention-days": 7,
      "if-no-files-found": "error",
    } },
  ],
};

// A word that fetches or installs something as the step runs, alone or at the end of a path (`/usr/bin/curl`). A line
// with one, in a job that is not pinned or in an npm script such a job runs, must be one of FETCHES.
const FETCHER = /(?<![\w.-])(?:pip3?|pipx|uvx?|npx|npm|pnpm|yarn|bunx?|deno|curl|wget|go|cargo|gem|apt|apt-get|brew|docker|conda|poetry|gh)(?![\w-])|\bgit\s+(?:clone|fetch|pull|submodule)\b/;
const FETCHES = [
  // the hashed lock (security T1.4): every package at an exact version with its sha256
  "uv venv --python ${{ matrix.python-version }} && uv pip sync --require-hashes requirements-ci.txt",
  UV_SYNC_313,
  "npm ci",
  "npm ci --omit=dev",
  "npm audit --omit=dev --audit-level=moderate",
  "npm run typecheck",
  "npm run lint",
  "npm run test:rules",
  "npm run build",
  "uvx --from pip-audit==2.10.1 pip-audit --disable-pip --no-deps -r requirements.txt",
  // Graphify, at an exact version but not hashed (nor are pip-audit and firebase-tools); it builds the code graph and
  // runs no tests
  "python -m pip install graphifyy==0.9.112",
  // npm run test:rules
  'npx -y firebase-tools@15.33.0 emulators:exec --only firestore --project demo-cmu-scheduler "node --test --test-concurrency=1 tests/firestore-rules.test.mjs tests/live-emulator.test.mjs"',
];
// the scripts npm runs for `npm ci` and for `npm run NAME` (with preNAME and postNAME)
const NPM_CI_SCRIPTS = ["preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare"];

/** The text of each `${{ }}` in s, as GitHub reads it: up to the first `}}` that is not inside a '…' string. */
function expressions(s) {
  const found = [];
  for (let at = s.indexOf("${{"); at !== -1; at = s.indexOf("${{", at)) {
    let end = at + 3;
    for (let quoted = false; end < s.length && (quoted || !s.startsWith("}}", end)); end++) if (s[end] === "'") quoted = !quoted;
    found.push(s.slice(at + 3, end));
    at = end + 2;
  }
  return found;
}

/** Every key and string of a parsed value. */
function* strings(node) {
  if (typeof node === "string") yield node;
  else if (node !== null && typeof node === "object") for (const [key, child] of Object.entries(node)) {
    yield key;
    yield* strings(child);
  }
}

/** The JSON of a value with its keys sorted and each action named without its commit (`owner/repo`, lower case). */
function canonical(node, key) {
  if (key === "uses" && typeof node === "string") return JSON.stringify(node.split("@")[0].toLowerCase());
  if (Array.isArray(node)) return `[${node.map((n) => canonical(n)).join(",")}]`;
  if (node !== null && typeof node === "object") return `{${Object.keys(node).sort().map((k) => `${JSON.stringify(k)}:${canonical(node[k], k)}`).join(",")}}`;
  return JSON.stringify(node);
}
const jobHash = (job) => createHash("sha256").update(canonical(job)).digest("hex");
const actionName = (uses) => uses.split("@")[0];
const sameStep = (step, want) => isDeepStrictEqual(step.uses === undefined ? step : { ...step, uses: actionName(step.uses) }, want);

/** Every break of the policy in these workflow files (name → text) and npm scripts, as one line each. */
function violations(files, scripts) {
  const found = [];
  const fail = (message) => found.push(message);
  if (!isDeepStrictEqual(Object.keys(files).sort(), WORKFLOW_FILES)) fail(`the workflow files are ${Object.keys(files).sort().join(", ")}, not ${WORKFLOW_FILES.join(", ")}`);
  const parsed = {};
  for (const [f, text] of Object.entries(files)) {
    // js-yaml and GitHub's parser disagree on these (U+0085, U+2028 and U+2029 can end a comment for one of them)
    const odd = text.match(/[^\n\x20-\x7e\u00a0-\u2027\u202a-\ufefe\uff00-\uffff]/u);
    if (odd) fail(`${f}: character U+${odd[0].codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`);
    try {
      // the core schema: no merge keys (`<<`), and no yes/no/on/off booleans
      parsed[f] = yaml.load(text, { schema: yaml.CORE_SCHEMA });
    } catch (e) {
      fail(`${f}: ${e.message.split("\n")[0]}`);
    }
  }
  const versions = new Map();
  const fetchLines = [];
  const writers = [];
  for (const [f, wf] of Object.entries(parsed)) {
    const top = TOP[f];
    if (!top || wf === null || typeof wf !== "object" || typeof wf.jobs !== "object" || wf.jobs === null) {
      fail(`${f}: not a workflow this test knows`);
      continue;
    }
    for (const key of Object.keys(wf)) if (!["name", "on", "permissions", "env", "concurrency", "jobs"].includes(key)) fail(`${f}: top-level ${key}`);
    for (const key of ["name", "on", "permissions", "env", "concurrency"]) if (!isDeepStrictEqual(wf[key], top[key])) fail(`${f}: ${key} is ${JSON.stringify(wf[key])}`);
    if (!isDeepStrictEqual(Object.keys(wf.jobs), top.jobs)) fail(`${f}: jobs ${Object.keys(wf.jobs).join(", ")}`);
    for (const level of Object.values(wf.permissions ?? {})) if (level !== "read") fail(`${f}: the workflow token is ${level}`);
    const used = new Map();
    for (const [id, job] of Object.entries(wf.jobs)) {
      const where = `${f} ${id}`;
      if (job === null || typeof job !== "object") {
        fail(`${where}: not a job`);
        continue;
      }
      for (const scope of Object.entries(job.permissions ?? {})) if (scope[1] !== "read" && scope[1] !== "none") writers.push(`${where} ${scope.join(": ")}`);
      for (const step of Array.isArray(job.steps) ? job.steps : []) {
        if (step?.uses === undefined) continue;
        const m = String(step.uses).match(/^([a-z0-9-]+\/[a-z0-9._-]+)@[0-9a-f]{40}$/);
        if (!m) fail(`${where}: ${step.uses} is not an action at a full commit SHA (lower case)`);
        else {
          used.set(step.uses, (used.get(step.uses) ?? 0) + 1);
          if (!ACTIONS.includes(m[1])) fail(`${where}: ${m[1]} is not an action this test knows`);
        }
      }
      if (where in PINNED_JOBS) {
        const hash = jobHash(job);
        if (hash !== PINNED_JOBS[where]) fail(`${where} changed. It writes or holds a secret: review the change, then set its hash to ${hash}`);
        continue;
      }
      if (job.uses !== undefined || where in CALLS) {
        if (!isDeepStrictEqual(job, { uses: CALLS[where] })) fail(`${where}: calls ${JSON.stringify(job)}, not exactly ${CALLS[where]}`);
        continue;
      }
      for (const key of Object.keys(job)) if (!JOB_KEYS.includes(key)) fail(`${where}: ${key}`);
      if (job["runs-on"] !== "ubuntu-24.04") fail(`${where}: runs-on ${job["runs-on"]}`);
      if (!Number.isInteger(job["timeout-minutes"]) || job["timeout-minutes"] <= 0) fail(`${where}: no timeout`);
      if (job.if !== JOB_IF[where]) fail(`${where}: if ${job.if}`);
      if (!isDeepStrictEqual(job.strategy, STRATEGY[where])) fail(`${where}: strategy ${JSON.stringify(job.strategy)}`);
      // no secret, no token and no whole github context (toJSON(github) holds the token) anywhere in the job
      const values = [...strings(job)].flatMap(expressions);
      if (typeof job.if === "string") values.push(job.if);
      const steps = Array.isArray(job.steps) ? job.steps : [];
      for (const step of steps) if (typeof step?.if === "string") values.push(step.if);
      for (const value of values) {
        if (/secrets|github\.token|github(?!\.[a-z_])|tojson/.test(value.toLowerCase().replace(/\s+/g, ""))) fail(`${where}: reads \${{ ${value.trim()} }}`);
      }
      if (steps.length === 0) fail(`${where}: no steps`);
      for (const [n, step] of steps.entries()) {
        const at = `${where} step ${n}`;
        if (step === null || typeof step !== "object") {
          fail(`${at}: not a step`);
          continue;
        }
        for (const key of Object.keys(step)) if (!STEP_KEYS.includes(key)) fail(`${at}: ${key}`);
        if (step.shell !== undefined && step.shell !== "bash") fail(`${at}: shell ${step.shell}`);
        for (const name of Object.keys(step.env ?? {})) if (!STEP_ENV.includes(name)) fail(`${at}: env ${name}`);
        // a checkout leaves its token in .git/config for every later step unless told not to, and checks out this
        // commit
        if (String(step.uses).startsWith("actions/checkout@") && !isDeepStrictEqual(step.with, { "persist-credentials": false })) {
          fail(`${at}: a checkout with ${JSON.stringify(step.with)}, not only persist-credentials: false`);
        }
        if (typeof step.run === "string") for (const line of step.run.split("\n")) fetchLines.push([at, line.trim()]);
        else if (step.run !== undefined) fail(`${at}: run is not a script`);
      }
      const expected = STEPS[where] ?? [];
      for (const [index, check] of expected.entries()) {
        const step = steps[index];
        if (!step || typeof step !== "object" || !sameStep(step, check)) {
          fail(`${where}: the check ${JSON.stringify(check)} is missing, changed or out of order`);
          break;
        }
      }
      if (steps.length > expected.length) fail(`${where}: unexpected extra steps`);
    }
    // YAML does not retain comments. Require an annotation for each parsed action, including quoted YAML.
    for (const [uses, count] of used) {
      const ref = uses.replace(/[.]/g, "\\.");
      const annotated = new RegExp(`^[ \\t]*(?:-[ \\t]+)?(?:uses|"uses"|'uses'):[ \\t]*(?:${ref}|"${ref}"|'${ref}')[ \\t]+#[ \\t]*(v\\d[\\w.-]*)[ \\t]*$`, "gm");
      const named = [...files[f].matchAll(annotated)].map((match) => match[1]);
      if (named.length !== count) fail(`${f}: one or more uses of ${uses} names no version beside it`);
      for (const version of named) {
        const known = versions.get(uses);
        if (known && known !== version) fail(`${uses} is ${known} in one place and ${version} in another`);
        else versions.set(uses, version);
      }
    }
  }
  for (const where of Object.keys(STEPS)) {
    const [f, id] = where.split(" ");
    if (parsed[f]?.jobs?.[id] === undefined || where in PINNED_JOBS) fail(`${where}: a job with checks is gone or pinned`);
  }
  if (!isDeepStrictEqual(writers, ["push-review.yml report contents: write", "push-review.yml report pull-requests: write"])) fail(`the jobs that write are ${writers.join(", ")}`);
  // the npm scripts those lines run, with npm's own hooks
  const queue = fetchLines.flatMap(([, line]) => [...line.matchAll(/\bnpm (ci|run ([\w:.-]+))/g)].flatMap((m) => (m[2] ? [`pre${m[2]}`, m[2], `post${m[2]}`] : NPM_CI_SCRIPTS)));
  const ran = new Set();
  for (const name of queue) {
    if (ran.has(name) || scripts[name] === undefined) continue;
    ran.add(name);
    fetchLines.push([`npm run ${name}`, scripts[name]]);
    for (const m of scripts[name].matchAll(/\bnpm run ([\w:.-]+)/g)) queue.push(`pre${m[1]}`, m[1], `post${m[1]}`);
  }
  for (const [at, line] of fetchLines) if (FETCHER.test(line) && !FETCHES.includes(line)) fail(`${at}: fetches with ${line}`);
  // accept1, the blind acceptance set, is in no workflow and no npm script one runs
  for (const [f, wf] of Object.entries(parsed)) for (const s of strings(wf)) if (/accept1/i.test(s)) fail(`${f}: names accept1`);
  for (const name of ran) if (/accept1/i.test(scripts[name])) fail(`npm run ${name}: names accept1`);
  return found;
}

const workflowFiles = () => Object.fromEntries(readdirSync(join(ROOT, ".github", "workflows")).map((f) => [f, read(".github", "workflows", f)]));
const npmScripts = () => JSON.parse(read("package.json")).scripts;

test("every workflow keeps the policy: privileged jobs pinned, top levels exact, no secret outside them, every check and fetch listed", () => {
  assert.deepEqual(violations(workflowFiles(), npmScripts()), []);
});

test("the policy catches a planted break of each of its rules (a self-test)", () => {
  const real = workflowFiles();
  const scripts = npmScripts();
  /** The workflows with `from` replaced by `to` in one file; `from` must be there exactly once. */
  const planted = (f, from, to) => {
    assert.equal(real[f].split(from).length, 2, `${f}: the self-test's text ${JSON.stringify(from)} is not there exactly once`);
    return { ...real, [f]: real[f].replace(from, to) };
  };
  const NPM_AUDIT = "      - run: npm audit --omit=dev --audit-level=moderate\n";
  // pins read from the files, so Dependabot's bumps keep the self-test as it is
  const pinIn = (f, action) => real[f].match(new RegExp(`${action}@[0-9a-f]{40} # v[\\w.-]+`))[0];
  const UPLOAD = pinIn("graphify.yml", "actions/upload-artifact");
  const CHECKOUT = pinIn("graphify.yml", "actions/checkout");
  /** graphify.yml with only this for its one job */
  const graphifyJob = (body) => ({ ...real, "graphify.yml": `name: Graphify\non: push\npermissions:\n  contents: read\njobs:\n  index:${body}\n` });
  const JOB = "\n    runs-on: ubuntu-24.04\n    timeout-minutes: 15\n    steps:";
  const SCHEDULING_DEPS = "      - run: uv venv --python 3.13 && uv pip sync --require-hashes requirements-ci.txt\n";
  const cases = [
    // files and characters
    [{ ...real, "extra.yaml": real["graphify.yml"] }, /the workflow files are/],
    [planted("ci.yml", "name: CI\n\n", "name: CI # \u2028run: x\n\n"), /ci\.yml: character U\+2028/],
    [planted("ci.yml", "name: CI\n\n", "name: CI\r\n\n"), /ci\.yml: character U\+000D/],
    [planted("ci.yml", "name: CI\n\n", "name: CI\nname: CI\n\n"), /ci\.yml: duplicated mapping key/],
    // top levels
    [planted("ci.yml", "\non:\n", "\non:\n  push:\n"), /ci\.yml: on is/],
    [planted("push-review.yml", "\non:\n  push:\n", "\non:\n  pull_request_target:\n  push:\n"), /push-review\.yml: on is/],
    [planted("trivy.yml", "  cancel-in-progress: true\n", "  cancel-in-progress: false\n"), /trivy\.yml: concurrency is/],
    [planted("graphify.yml", "\npermissions:\n  contents: read\n", "\npermissions: write-all\n"), /graphify\.yml: permissions is/],
    [planted("graphify.yml", "\njobs:\n", "\ndefaults:\n  run:\n    shell: sh\njobs:\n"), /graphify\.yml: top-level defaults/],
    [planted("push-review.yml", "name: Push review\n", "name: Push checks\n"), /push-review\.yml: name is "Push checks"/],
    [planted("graphify.yml", "\njobs:\n  index:\n", "\njobs:\n  extra:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 1\n    steps:\n      - run: echo\n  index:\n"), /graphify\.yml: jobs extra, index/],
    [{ ...real, "graphify.yml": "[]\n" }, /graphify\.yml: not a workflow this test knows/],
    [planted("graphify.yml", "\npermissions:\n  contents: read\n", "\npermissions:\n  contents: write\n"), /graphify\.yml: the workflow token is write/],
    [graphifyJob(" x"), /graphify\.yml index: not a job/],
    [graphifyJob(`${JOB} []`), /graphify\.yml index: no steps/],
    [graphifyJob(`${JOB}\n      - x`), /graphify\.yml index step 0: not a step/],
    [graphifyJob(`${JOB}\n      - run: [a]`), /graphify\.yml index step 0: run is not a script/],
    // the pinned jobs
    [planted("push-review.yml", "    timeout-minutes: 5\n", "    timeout-minutes: 6\n"), /push-review\.yml report changed/],
    [planted("push-review.yml", "    timeout-minutes: 30\n", "    timeout-minutes: 30\n    env:\n      BASH_ENV: x\n"), /push-review\.yml codex changed/],
    [planted("firebase-rules.yml", "    needs: test\n", "    needs: test\n    environment: prod\n"), /firebase-rules\.yml deploy changed/],
    // a job that is not pinned
    [planted("push-review.yml", SCHEDULING_DEPS, `${SCHEDULING_DEPS}      - env:\n          K: \${{ secrets.OPENAI_API_KEY }}\n        run: x\n`), /scheduling: reads \$\{\{ secrets\.OPENAI_API_KEY \}\}/],
    [planted("push-review.yml", SCHEDULING_DEPS, `${SCHEDULING_DEPS}      - run: echo "\${{ 'a}}' || toJSON(github) }}"\n`), /scheduling: reads \$\{\{ 'a\}\}' \|\| toJSON\(github\) \}\}/],
    [planted("push-review.yml", SCHEDULING_DEPS, `${SCHEDULING_DEPS}      - if: github [ 'token' ] != ''\n        run: x\n`), /scheduling: reads/],
    [planted("push-review.yml", SCHEDULING_DEPS, `${SCHEDULING_DEPS}      - run: echo "\${{ github.token }}"\n`), /scheduling: reads \$\{\{ github\.token \}\}/],
    [planted("push-review.yml", SCHEDULING_DEPS, `${SCHEDULING_DEPS}      - run: echo "\${{ toJSON(github.event) }}"\n`), /scheduling: reads \$\{\{ toJSON\(github\.event\) \}\}/],
    [planted("push-review.yml", "\njobs:\n", "\nenv:\n  K: ${{ secrets.OPENAI_API_KEY }}\njobs:\n"), /push-review\.yml: env is/],
    [planted("push-review.yml", "    timeout-minutes: 15\n", "    timeout-minutes: 15\n    permissions:\n      id-token: write\n"), /scheduling: permissions/],
    [planted("push-review.yml", "    timeout-minutes: 15\n", "    timeout-minutes: 15\n    services:\n      db:\n        image: x\n"), /scheduling: services/],
    [planted("ci.yml", "    timeout-minutes: 30\n", "    timeout-minutes: 30\n    if: false\n"), /ci\.yml web: if false/],
    [planted("graphify.yml", "    runs-on: ubuntu-24.04\n", "    runs-on: self-hosted\n"), /graphify\.yml index: runs-on self-hosted/],
    [planted("graphify.yml", "    timeout-minutes: 15\n", ""), /graphify\.yml index: no timeout/],
    [planted("graphify.yml", "    timeout-minutes: 15\n", "    timeout-minutes: 0\n"), /graphify\.yml index: no timeout/],
    [planted("graphify.yml", "    timeout-minutes: 15\n", "    timeout-minutes: 15\n    permissions:\n      contents: write\n"), /the jobs that write are .*graphify\.yml index contents: write/],
    [planted("trivy.yml", "\n  trivy:\n", "\n  scan:\n"), /trivy\.yml trivy: a job with checks is gone or pinned/],
    [planted("ci.yml", "      fail-fast: false\n", "      fail-fast: true\n"), /ci\.yml python: strategy/],
    [planted("ci.yml", NPM_AUDIT, `${NPM_AUDIT}        continue-on-error: true\n`), /ci\.yml web step \d+: continue-on-error/],
    [planted("graphify.yml", "        shell: bash\n", "        shell: true {0}\n"), /graphify\.yml index step \d+: shell true \{0\}/],
    [planted("ci.yml", NPM_AUDIT, `${NPM_AUDIT}        env:\n          BASH_ENV: x\n`), /ci\.yml web step \d+: env BASH_ENV/],
    [planted("trivy.yml", "          persist-credentials: false\n", "          persist-credentials: false\n          ref: main\n"), /trivy\.yml trivy step 0: a checkout with/],
    [planted("graphify.yml", UPLOAD, UPLOAD.replace("actions/upload-artifact", "Actions/Upload-Artifact")), /Actions\/Upload-Artifact@\w+ is not an action at a full commit SHA/],
    [planted("graphify.yml", UPLOAD, "actions/upload-artifact@v4 # v4"), /upload-artifact@v4 is not an action at a full commit SHA/],
    [planted("graphify.yml", UPLOAD, UPLOAD.split(" #")[0]), /upload-artifact@\w+ names no version/],
    [planted("graphify.yml", CHECKOUT, CHECKOUT.replace(/# v[\w.-]+$/, "# v0.0.1")), /checkout@\w+ is v[\w.-]+ in one place and v[\w.-]+ in another/],
    [planted("graphify.yml", "actions/upload-artifact@", "someone/upload-artifact@"), /someone\/upload-artifact is not an action this test knows/],
    [planted("push-review.yml", "    uses: ./.github/workflows/ci.yml\n", "    uses: ./.github/workflows/ci.yml\n    secrets: inherit\n"), /push-review\.yml ci: calls/],
    // the checks
    [planted("ci.yml", "node-version: 24 #", "node-version: 22 #"), /ci\.yml web: the check .*setup-node/],
    [planted("ci.yml", NPM_AUDIT, `      - run: git status --short\n${NPM_AUDIT}`), /ci\.yml web: the check .*npm audit/],
    [planted("trivy.yml", "        with:\n          persist-credentials: false\n", "        with:\n          persist-credentials: false\n        if: false\n"), /trivy\.yml trivy: the check .*checkout/],
    [planted("graphify.yml", '          test -s "$RUNNER_TEMP/graphify-build/graphify-out/GRAPH_REPORT.md"\n', ""), /graphify\.yml index: the check .*Build the code graph/],
    [planted("graphify.yml", `uses: ${UPLOAD}`, `"uses": "${UPLOAD.split(" #")[0]}"`), /upload-artifact@\w+ names no version/],
    [planted("ci.yml", NPM_AUDIT, "      - run: npm audit --omit=dev --audit-level=moderate || true\n"), /ci\.yml web: the check \{"run":"npm audit/],
    [planted("ci.yml", '--cases "$s" || exit 1; done', '--cases "$s"; done'), /ci\.yml web: the check .*webgpu-spike/],
    [planted("ci.yml", "      - if: ${{ !cancelled() && steps.python-deps.outcome == 'success' }}\n        run: .venv/bin/python -m pytest -q\n", ""), /ci\.yml python: the check .*pytest/],
    [planted("ci.yml", "      - id: python-deps\n        run: uv venv --python ${{ matrix", "      - id: deps\n        run: uv venv --python ${{ matrix"), /ci\.yml python: the check \{"id":"python-deps"/],
    [planted("trivy.yml", '          exit-code: "1"\n          format: table\n          version: v0.70.0\n          timeout: 10m\n          cache: true\n          skip-setup-trivy: true\n',
      '          exit-code: "0"\n          format: table\n          version: v0.70.0\n          timeout: 10m\n          cache: true\n          skip-setup-trivy: true\n'), /trivy\.yml trivy: the check .*Trivy secrets/],
    [planted("push-review.yml", "--seed 1 --cases 32 || status=1", "--seed 1 --cases 32"), /scheduling: the check .*cases/],
    [planted("firebase-rules.yml", "            if (rc.projects?.default !== 'cmu-scheduler') throw new Error('unexpected default project in .firebaserc');\n", ""), /firebase-rules\.yml test: the check .*Firestore config parses/],
    // fetches and accept1
    [planted("push-review.yml", SCHEDULING_DEPS, `${SCHEDULING_DEPS}      - run: npx some-tool\n`), /scheduling step \d+: fetches with npx some-tool/],
    [planted("push-review.yml", SCHEDULING_DEPS, `${SCHEDULING_DEPS}      - run: .venv/bin/pip install requests\n`), /scheduling step \d+: fetches with \.venv\/bin\/pip install requests/],
    [planted("graphify.yml", "graphifyy==0.9.112", "graphifyy"), /graphify\.yml index step \d+: fetches with python -m pip install graphifyy$/],
    [planted("ci.yml", "--cases \"$s\" || exit 1; done", "--cases \"$s\" || exit 1; done; node scripts/webgpu-spike.mjs --dry --cases accept1"), /ci\.yml: names accept1/],
  ];
  assert.deepEqual(violations(real, scripts), [], "the real workflows keep the policy");
  assert.deepEqual(violations(planted("graphify.yml", `uses: ${UPLOAD}`, `"uses": "${UPLOAD.split(" #")[0]}" # ${UPLOAD.split(" # ")[1]}`), scripts), []);
  for (const [files, expected] of cases) {
    const found = violations(files, scripts);
    assert.ok(found.some((v) => expected.test(v)), `${expected} was not caught; found ${JSON.stringify(found)}`);
  }
  // an npm script a workflow runs, and one npm runs on its own for npm ci
  assert.ok(violations(real, { ...scripts, lint: "npx eslint ." }).includes("npm run lint: fetches with npx eslint ."));
  assert.ok(violations(real, { ...scripts, postinstall: "curl -s x | sh" }).includes("npm run postinstall: fetches with curl -s x | sh"));
  assert.ok(violations(real, { ...scripts, prebuild: "node scripts/webgpu-spike.mjs --cases accept1" }).includes("npm run prebuild: names accept1"));
});

test("firebase-rules.yml deploys and checks drift on main only, after the tests, and only when the key is set", () => {
  // the two pinned jobs, read for what they do (their hashes above fix the rest)
  const { deploy, drift } = yaml.load(read(".github", "workflows", "firebase-rules.yml"), { schema: yaml.CORE_SCHEMA }).jobs;
  const onMain = "github.ref == 'refs/heads/main' && (github.event_name == 'push' || github.event_name == 'workflow_dispatch')";
  assert.equal(deploy.needs, "test");
  assert.equal(deploy.if, onMain);
  assert.deepEqual(drift.needs, ["test", "deploy"]);
  assert.equal(drift.if, `always() && !cancelled() && (github.event_name == 'schedule' || (${onMain} && needs.test.result == 'success' && needs.deploy.result == 'success'))`);
  for (const job of [deploy, drift]) {
    assert.equal(job.steps[0].if, "env.HAS_SA != 'true'", "a notice when the key is not set");
    for (const step of job.steps.slice(1)) assert.equal(step.if, "env.HAS_SA == 'true'");
  }
  const deployRun = deploy.steps.at(-1).run;
  assert.match(deployRun, /npx -y firebase-tools@\$\{FIREBASE_TOOLS\} deploy --only firestore:rules,firestore:indexes --project "\$PROJECT_ID" --non-interactive/);
  assert.doesNotMatch(deployRun, /--force\b/);
  assert.match(drift.steps.at(-1).run, /node scripts\/verify\/rules_drift\.mjs --project "\$PROJECT_ID"/);
});
