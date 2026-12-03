// node --test src/lib/deploy-env.test.mjs — 2026-10-31: a Production or testing-Preview build stops when a setting
// the app needs is missing (scripts/check-deploy-env.mjs, npm's prebuild), and the sign-in page says the server's
// reason instead of a bare "Sign-in failed" (src/lib/signin.ts signInErrorMessage).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "./ts-resolve.mjs";

const D = await import("../../scripts/check-deploy-env.mjs");
const { signInErrorMessage } = await import("./signin.ts");
const script = fileURLToPath(new URL("../../scripts/check-deploy-env.mjs", import.meta.url));
const full = Object.fromEntries(D.REQUIRED.map((n) => [n, "x"]));

test("only Production and the shared testing Preview are checked; local builds and other branch previews are not", () => {
  assert.deepEqual(D.checkDeployEnv({}), { target: null, missing: [], placeholders: [], publicKeys: [] }, "local build");
  assert.deepEqual(D.checkDeployEnv({ VERCEL: "1", VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "parth/some-branch" }), { target: null, missing: [], placeholders: [], publicKeys: [] });
  assert.deepEqual(D.checkDeployEnv({ VERCEL: "1", VERCEL_ENV: "production", ...full }), { target: "Production", missing: [], placeholders: [], publicKeys: [] });
  const { AUDIT_HMAC_KEYS, ...noChain } = full;
  assert.equal(AUDIT_HMAC_KEYS, "x");
  assert.deepEqual(D.checkDeployEnv({ VERCEL: "1", VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "testing", ...noChain, SETTINGS_KEY: "  " }), {
    target: "Preview (testing)",
    missing: ["AUDIT_HMAC_KEYS", "SETTINGS_KEY"],
    placeholders: [],
    publicKeys: [],
  });
});

test("2026-11-14: a model key under a NEXT_PUBLIC_ name stops a shared build (Next copies it into the pages); GROQ_API_KEY itself is never required", () => {
  assert.ok(!D.REQUIRED.includes("GROQ_API_KEY") && !D.REQUIRED.includes("ANTHROPIC_API_KEY"), "Ask answers typed commands without a key");
  assert.deepEqual(D.PUBLIC_KEY_NAMES, ["NEXT_PUBLIC_GROQ_API_KEY", "NEXT_PUBLIC_ANTHROPIC_API_KEY", "NEXT_PUBLIC_MODEL_KEY"]);
  const [groqValue, anthropicValue] = ["gsk_" + "secret-value", "sk-ant-" + "secret-value"]; // test values, not keys
  const leaked = { NEXT_PUBLIC_GROQ_API_KEY: groqValue, NEXT_PUBLIC_MODEL_KEY: " ", NEXT_PUBLIC_ANTHROPIC_API_KEY: anthropicValue };
  for (const target of [{ VERCEL_ENV: "production" }, { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "testing" }]) {
    assert.deepEqual(D.checkDeployEnv({ VERCEL: "1", ...target, ...full, ...leaked }).publicKeys, ["NEXT_PUBLIC_GROQ_API_KEY", "NEXT_PUBLIC_ANTHROPIC_API_KEY"], JSON.stringify(target));
  }
  assert.deepEqual(D.checkDeployEnv({ VERCEL: "1", VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "parth/x", ...leaked }).publicKeys, [], "other branch previews are not checked");
  assert.deepEqual(D.checkDeployEnv({ VERCEL: "1", VERCEL_ENV: "production", ...full, GROQ_API_KEY: groqValue }).publicKeys, [], "the server-only name is fine");
  const run = spawnSync(process.execPath, [script], { env: { PATH: process.env.PATH, VERCEL: "1", VERCEL_ENV: "production", ...full, NEXT_PUBLIC_GROQ_API_KEY: groqValue }, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Production build has NEXT_PUBLIC_GROQ_API_KEY set/);
  assert.ok(!run.stderr.includes("secret-value"), "the value is never printed");
});

test("the script exits 1 naming what is missing (never a value), 0 otherwise; npm runs it before every build", () => {
  const run = (env) => spawnSync(process.execPath, [script], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
  const bad = run({ VERCEL: "1", VERCEL_ENV: "production", ...full, AUDIT_HMAC_KEYS: "", DEVICE_KEY: "secret-value" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Production build is missing AUDIT_HMAC_KEYS\./);
  assert.ok(!bad.stderr.includes("secret-value"), "a value is printed");
  assert.equal(run({ VERCEL: "1", VERCEL_ENV: "production", ...full }).status, 0);
  assert.equal(run({}).status, 0, "a local build is never stopped");
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.scripts.prebuild, "node scripts/check-deploy-env.mjs");
});

test("the sign-in page says the server's reason; a Firebase code is still said in words", () => {
  const server = Object.assign(new Error("The activity log has no signing key (AUDIT_HMAC_KEYS), so nothing can be changed until it is set."), { code: null });
  assert.equal(signInErrorMessage(server), server.message);
  assert.equal(signInErrorMessage(Object.assign(new Error("This account doesn't have access."), { code: "no_access" })), "This account doesn't have access.");
  assert.equal(signInErrorMessage(Object.assign(new Error("x"), { code: "auth/popup-blocked" })), "The sign-in window was blocked. Allow pop-ups for this site and try again.");
  assert.equal(signInErrorMessage({}), "Sign-in failed. Try again.");
  const page = readFileSync(new URL("../app/signin/page.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /signInPopupMessage\(code\)/, "the page no longer swaps the server's reason for the generic line");
});

test("2026-11-02 (SEC-010): the .env.example values of the four signing and encryption keys stop a shared build; real ones don't", () => {
  const example = Object.fromEntries(readFileSync(new URL("../../.env.example", import.meta.url), "utf8").split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  for (const name of D.SECRET_KEYS) assert.ok(D.placeholder(example[name]), `${name}'s example value is caught`);
  assert.deepEqual(D.checkDeployEnv({ VERCEL: "1", VERCEL_ENV: "production", ...full, SETTINGS_KEY: example.SETTINGS_KEY, AUDIT_HMAC_KEYS: example.AUDIT_HMAC_KEYS }).placeholders, ["AUDIT_HMAC_KEYS", "SETTINGS_KEY"]);
  for (const real of ["9f2c4e1a7b3d5f60817293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8", "k1:9f2c4e1a7b3d5f60817293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8", "some-random-device-key"]) assert.equal(D.placeholder(real), false, real);
  const run = spawnSync(process.execPath, [script], { env: { PATH: process.env.PATH, VERCEL: "1", VERCEL_ENV: "production", ...full, DEVICE_KEY: example.DEVICE_KEY }, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /example value of DEVICE_KEY/);
  assert.ok(!run.stderr.includes(example.DEVICE_KEY), "the value is never printed");
});
