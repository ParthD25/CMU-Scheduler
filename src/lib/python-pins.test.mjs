// node --test src/lib/python-pins.test.mjs — security T1.4: the Python dependencies are pinned, and a deploy installs
// exactly the versions CI tested, dependencies included.
//   requirements.in       the five runtime pins (exact == only): four chosen by hand, and opentelemetry-api, a
//                         dependency of theirs held at its patched release (GHSA-mf5v-w3w3-f6cg);
//   requirements-dev.txt  the dev tools, exact == only, on top of requirements.in (never the hashed requirements.txt:
//                         pip would then want a hash for every package, these tools included);
//   requirements-ci.txt   the hashed lock of both (uv pip compile --universal --generate-hashes, Python 3.11 and up)
//                         that both CI jobs install with pip --require-hashes;
//   requirements.txt      what Vercel installs for api/: requirements.in compiled against the CI lock (-c), so every
//                         package the runtime needs is there at the lock's version, marker and sha256, and pip and uv
//                         check the hashes when they install it.
// A pin changed in one file but not regenerated into the others would let CI test one version while a deploy installs
// another; these tests fail until the files are regenerated (the commands are in each lock's header).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/** PEP 503 name normalization (python-calamine and python_calamine are the same package). */
const norm = (name) => name.toLowerCase().replace(/[-_.]+/g, "-");

/** The requirement lines of a hand-written file: comments, blank lines and -r includes dropped. */
function requirementLines(text) {
  return text
    .split("\n")
    .map((l) => l.replace(/\s+#.*$/, "").replace(/^#.*$/, "").trim())
    .filter((l) => l && !l.startsWith("-r "));
}

/**
 * The pins of a uv-compiled lock: name → [{version, marker, hashes (the sha256 values), via (what needs it: package
 * names, or "-r file" / "-c file")}]. A package may appear once per Python range.
 */
function lockPins(text) {
  const pins = new Map();
  let cur = null;
  let inVia = false;
  for (const line of text.split("\n")) {
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)==([^\s;\\]+)\s*(?:;\s*([^\\]+?))?\s*\\?$/.exec(line);
    if (m) {
      cur = { version: m[2], marker: m[3] ?? null, hashes: [], via: [] };
      inVia = false;
      const key = norm(m[1]);
      pins.set(key, [...(pins.get(key) ?? []), cur]);
      continue;
    }
    const hash = /^\s+--hash=sha256:([0-9a-f]{64})/.exec(line);
    const via = /^\s+# via(?:\s+(\S.*))?$/.exec(line);
    const more = /^\s+#\s{3}(\S.*)$/.exec(line);
    if (hash && cur) cur.hashes.push(hash[1]);
    else if (via && cur) {
      inVia = true;
      if (via[1]) cur.via.push(via[1].trim());
    } else if (more && cur && inVia) cur.via.push(more[1].trim());
    else if (line.trim() && !/^\s*#/.test(line)) cur = null;
  }
  return pins;
}

/** The packages the runtime needs, by the lock's own "# via" graph: the roots and, again and again, every package
 *  something already in the set needs. */
function closureOf(lock, roots) {
  const set = new Set(roots.map(norm));
  for (let grew = true; grew; ) {
    grew = false;
    for (const [name, entries] of lock) {
      if (set.has(name)) continue;
      if (entries.some((e) => e.via.some((v) => !v.startsWith("-") && set.has(norm(v))))) {
        set.add(name);
        grew = true;
      }
    }
  }
  return set;
}

const runtimeIn = requirementLines(read("requirements.in"));
const dev = requirementLines(read("requirements-dev.txt"));
const lockText = read("requirements-ci.txt");
const lock = lockPins(lockText);
const deployText = read("requirements.txt");
const deploy = lockPins(deployText);
const ROOTS = ["pandas", "openpyxl", "python-calamine", "firebase-admin"];

test("requirements.in and requirements-dev.txt pin every package exactly (no >=, ~=, ranges or bare names); dev builds on requirements.in", () => {
  assert.ok(runtimeIn.length >= 4, runtimeIn.join(", "));
  assert.ok(dev.length >= 4, dev.join(", "));
  for (const line of [...runtimeIn, ...dev]) assert.match(line, /^[A-Za-z0-9][A-Za-z0-9._-]*==[0-9][A-Za-z0-9.+!-]*$/, `not an exact pin: ${line}`);
  const names = runtimeIn.map((l) => norm(l.split("==")[0]));
  for (const must of ROOTS) assert.ok(names.includes(must), `${must} is a runtime pin`);
  const devText = read("requirements-dev.txt");
  assert.match(devText, /^-r requirements\.in$/m, "dev installs the runtime pins too");
  assert.doesNotMatch(devText, /^-r requirements\.txt$/m, "never the hashed file: pip would want a hash for the dev tools too");
});

test("requirements-ci.txt is a universal hashed lock for Python 3.11 and up, made by the command in its header", () => {
  const header = lockText.split("\n").slice(0, 3).join("\n");
  assert.match(header, /uv pip compile requirements-dev\.txt --universal --generate-hashes --python-version 3\.11 -o requirements-ci\.txt/);
  assert.ok(lock.size >= 40, `${lock.size} packages locked (dependencies included)`);
  for (const [name, entries] of lock) {
    for (const e of entries) assert.ok(e.hashes.length >= 1, `${name}==${e.version} has a sha256`);
  }
  // CI's matrix is 3.11-3.13: no entry may be limited to Pythons outside it (a lock made for one Python only would
  // carry python_full_version markers on many lines or none for the others)
  for (const [name, entries] of lock) {
    if (entries.length > 1) for (const e of entries) assert.ok(e.marker, `${name}: more than one version needs a marker on each`);
  }
});

test("every pin in requirements.in and requirements-dev.txt is in the lock at the same version", () => {
  for (const line of [...runtimeIn, ...dev]) {
    const [name, version] = line.split("==");
    const entries = lock.get(norm(name));
    assert.ok(entries, `${name} is missing from requirements-ci.txt: regenerate it (command in its header)`);
    assert.ok(
      entries.every((e) => e.version === version),
      `${name}: requirements pin ${version}, the lock has ${entries.map((e) => e.version).join(", ")}: regenerate requirements-ci.txt`,
    );
  }
});

test("requirements.txt (Vercel's install) is requirements.in compiled against the CI lock, every package hashed", () => {
  const header = deployText.split("\n").slice(0, 3).join("\n");
  assert.match(header, /uv pip compile requirements\.in --universal --generate-hashes --python-version 3\.11 -c requirements-ci\.txt -o requirements\.txt/);
  assert.ok(deploy.size >= 40, `${deploy.size} packages: the runtime pins and all their dependencies`);
  for (const [name, entries] of deploy) {
    for (const e of entries) {
      assert.ok(e.hashes.length >= 1, `${name}==${e.version} has a sha256 (pip and uv then check every download)`);
      assert.ok(e.via.includes("-c requirements-ci.txt"), `${name}: held to the CI lock's version`);
    }
  }
  for (const root of ROOTS) assert.ok(deploy.get(root)?.every((e) => e.via.includes("-r requirements.in")), `${root} comes from requirements.in`);
});

test("a deploy installs exactly what CI tested: every package the runtime needs is in requirements.txt at the CI lock's version, marker and hashes", () => {
  // The runtime's packages, read off the CI lock's own "# via" graph from the four runtime pins (39 of these 43 were
  // missing from requirements.txt before, so Vercel resolved them to whatever was newest on the day of the build).
  const needed = closureOf(lock, ROOTS);
  assert.ok(needed.size >= 40, `${needed.size} packages in the runtime's closure`);
  for (const must of ["numpy", "requests", "urllib3", "cryptography", "protobuf", "grpcio", "google-auth", "google-cloud-firestore", "pyjwt"]) {
    assert.ok(needed.has(must), `${must} is a runtime dependency`);
  }
  assert.deepEqual([...deploy.keys()].sort(), [...needed].sort(), "requirements.txt holds the runtime's closure, nothing more and nothing less");
  const same = (e) => `${e.version} ${e.marker ?? "(every Python)"} ${[...e.hashes].sort().join(",")}`;
  for (const name of needed) {
    assert.deepEqual(deploy.get(name).map(same).sort(), lock.get(name).map(same).sort(), `${name}: requirements.txt and requirements-ci.txt must agree; regenerate requirements.txt (command in its header)`);
  }
});

// Round 10: uv by default, in CI as on Vercel; pip is gone from the workflow.
test("both CI jobs install the hashed lock with uv pip sync --require-hashes, never pip or an unhashed file", () => {
  const ci = read(".github/workflows/ci.yml");
  const installs = [...ci.matchAll(/uv pip sync[^\n]*/g)].map((m) => m[0]);
  assert.equal(installs.length, 2, installs.join("\n"));
  for (const cmd of installs) assert.match(cmd, /^uv pip sync --require-hashes requirements-ci\.txt$/);
  assert.doesNotMatch(ci, /^\s*-?\s*run:\s*(python3? -m )?pip\b/m, "no pip install step");
  assert.doesNotMatch(ci, /cache: pip/, "no pip cache");
  assert.match(ci, /astral-sh\/setup-uv@[0-9a-f]{40} # v\d+\.\d+\.\d+/, "setup-uv pinned by commit");
  assert.equal([...ci.matchAll(/cache-dependency-glob: requirements-ci\.txt/g)].length, 2, "the uv cache follows the lock");
  assert.match(ci, /python-version: \["3\.11", "3\.12", "3\.13"\]/, "the matrix the lock is made for");
  assert.match(ci, /run: \.venv\/bin\/python -m pytest -q/, "the tests run in the venv uv filled");
});

test("npm run setup:py and lock:py are the uv commands: the hashed install, and the two header commands in order", () => {
  const { scripts } = JSON.parse(read("package.json"));
  assert.equal(scripts["setup:py"], "uv venv --allow-existing && uv pip sync --require-hashes requirements-ci.txt");
  const steps = scripts["lock:py"].split(" && ");
  assert.equal(steps.length, 2);
  assert.equal(steps[0], lockText.split("\n")[1].replace(/^#\s+/, ""), "requirements-ci.txt first, with its header command");
  assert.equal(steps[1], deployText.split("\n")[1].replace(/^#\s+/, ""), "then requirements.txt, with its header command");
});

test("the lock reader sees what it should (a self-test on a small sample)", () => {
  const sample = [
    "numpy==2.4.6 ; python_full_version < '3.12' \\",
    `    --hash=sha256:${"a".repeat(64)}`,
    "    # via pandas",
    "numpy==2.5.4 ; python_full_version >= '3.12' \\",
    `    --hash=sha256:${"b".repeat(64)} \\`,
    `    --hash=sha256:${"c".repeat(64)}`,
    "    # via",
    "    #   -c requirements-ci.txt",
    "    #   pandas",
    "pandas==3.1.0 \\",
    `    --hash=sha256:${"e".repeat(64)}`,
    "    # via -r requirements.in",
    "python-calamine==0.9.0 \\",
    `    --hash=sha256:${"d".repeat(64)}`,
    "six==1.17.0 \\",
    `    --hash=sha256:${"f".repeat(64)}`,
    "    # via python-dateutil",
  ].join("\n");
  const pins = lockPins(sample);
  assert.deepEqual(pins.get("numpy"), [
    { version: "2.4.6", marker: "python_full_version < '3.12'", hashes: ["a".repeat(64)], via: ["pandas"] },
    { version: "2.5.4", marker: "python_full_version >= '3.12'", hashes: ["b".repeat(64), "c".repeat(64)], via: ["-c requirements-ci.txt", "pandas"] },
  ]);
  assert.deepEqual(pins.get("python-calamine"), [{ version: "0.9.0", marker: null, hashes: ["d".repeat(64)], via: [] }]);
  assert.deepEqual([...closureOf(pins, ["pandas"])].sort(), ["numpy", "pandas"], "six hangs off a package outside the set");
  assert.deepEqual(requirementLines("# c\n-r requirements.in\npandas==3.1.0    # why\n\n"), ["pandas==3.1.0"]);
  assert.equal(norm("Python_Calamine"), "python-calamine");
});
