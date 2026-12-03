// Local stack in one command: Firebase emulators (Auth + Firestore), the Python engine dev server and `next dev`,
// all with .env.local loaded. Ctrl+C stops everything. Always all-emulator: the emulator verifies no token
// signatures, so it is never paired with the real Firestore (Next and the engine refuse that combination). To put
// synthetic demo terms in the real project, seed here and copy them with scripts/copy-terms.mjs.
//   node scripts/dev-local.mjs                    everything local
//   node scripts/dev-local.mjs --seed             once ready, run scripts/seed.mjs, then stop everything
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const seed = args.has("--seed");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// .env.local -> process.env: KEY=VALUE lines, full-line # comments, optional quotes. Variables already set win.
const envFile = join(root, ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
} else {
  console.warn("dev-local: no .env.local (copy .env.example to .env.local).");
}

// Each child leads its own process group, so stopping it also stops what it spawned (npx -> firebase -> java).
// stdin is not inherited: a background process group must never wait on a terminal prompt.
const children = [];
const alive = (c) => c.exitCode === null && c.signalCode === null;
const signal = (c, sig) => {
  try {
    process.kill(process.platform === "win32" ? c.pid : -c.pid, sig);
  } catch {
    /* already gone */
  }
};
let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  children.forEach((c) => signal(c, "SIGINT"));
  for (const t0 = Date.now(); children.some(alive) && Date.now() - t0 < 10_000; ) await sleep(200);
  children.forEach((c) => signal(c, "SIGKILL")); // stragglers (e.g. the emulator JVM)
  process.exit(code);
}
process.on("SIGINT", () => stop(130));
process.on("SIGTERM", () => stop(143));
process.on("exit", () => children.forEach((c) => signal(c, "SIGKILL")));

function start(name, cmd, argv) {
  const child = spawn(cmd, argv, {
    cwd: root,
    env: process.env,
    stdio: ["ignore", "inherit", "inherit"],
    detached: process.platform !== "win32",
    // 2026-10-31: npx is npx.cmd on Windows, which Node only starts through a shell (its argv here is fixed, no input)
    shell: process.platform === "win32" && cmd === "npx",
  });
  child.on("exit", (code, sig) => {
    if (stopping) return;
    console.error(`dev-local: ${name} exited (${sig ?? code}); stopping everything.`);
    stop(1);
  });
  children.push(child);
  return child;
}

const portOpen = (port) =>
  new Promise((resolve) => {
    const s = connect(port, "127.0.0.1");
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });

const ports = { auth: 9099, firestore: 8080, next: 3000 };
// 2026-10-31: a production build's output (.next with a BUILD_ID) left in place made next dev serve a sign-in page that
// reloaded itself ~12 times a second; it is cleared first (next dev and the next build both make it again)
if (existsSync(join(root, ".next", "BUILD_ID"))) {
  rmSync(join(root, ".next"), { recursive: true, force: true });
  console.log("dev-local: cleared a production build's .next before starting next dev.");
}
start("firebase emulators", "npx", ["-y", "firebase-tools@15.33.0", "emulators:start", "--only", "auth,firestore", "--project", "cmu-scheduler"]);
if (existsSync(join(root, "scheduler", "devserver.py"))) {
  const venvPython = process.platform === "win32" ? join(root, ".venv", "Scripts", "python.exe") : join(root, ".venv", "bin", "python");
  start("engine", venvPython, ["-m", "scheduler.devserver", "--port", "8000"]);
  ports.engine = 8000;
} else {
  console.warn("dev-local: scheduler/devserver.py not found; skipping the engine (/api/engine will fail).");
}
// Loopback only: with emulator hosts set, the Admin SDK accepts unsigned tokens, so nothing else may reach it
// (and verifyUser / cloud.check_host refuse requests addressed to any other host name: DNS rebinding).
start("next dev", "npx", ["next", "dev", "--hostname", "127.0.0.1", "--port", "3000"]);

const t0 = Date.now();
while (!stopping) {
  const up = await Promise.all(Object.values(ports).map(portOpen));
  if (up.every(Boolean)) break;
  if (Date.now() - t0 > 180_000) {
    const down = Object.keys(ports).filter((_, i) => !up[i]);
    console.error(`dev-local: still not listening after 3 min: ${down.join(", ")}.`);
    await stop(1);
  }
  await sleep(500);
}

if (!stopping) {
  console.log(
    "\ndev-local: ready · app http://127.0.0.1:3000 · emulator UI http://127.0.0.1:4000 · Firestore emulator\n",
  );
  if (seed) {
    const s = spawn(process.execPath, [join(root, "scripts", "seed.mjs")], { cwd: root, env: process.env, stdio: "inherit" });
    s.on("exit", (code) => stop(code ?? 1));
  }
}
