// node --test src/lib/csp.test.mjs — security T1.1: the Content-Security-Policy is Report-Only (it reports, blocks
// nothing; enforcing is T3.1, after the App owner approves). Pins the header name, every directive and host, no
// 'unsafe-eval' outside `next dev`, the emulator hosts only with NEXT_PUBLIC_FIREBASE_EMULATORS=1, that a bad auth
// domain can't add a directive, that next.config.ts (loaded the way Next loads it) sends exactly this header next to
// the other security headers, that the enforcing header name appears nowhere in the app, and the helpers of
// scripts/verify/csp_report.mjs (the local-stack check the integrator runs).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "./ts-resolve.mjs";

const C = await import("./csp.ts");
const V = await import("../../scripts/verify/csp_report.mjs");
const ROOT = fileURLToPath(new URL("../../", import.meta.url));

const PROD = { dev: false, emulators: false, authDomain: "cmu-scheduler.firebaseapp.com", sameOriginAuth: false };
const PROD_VALUE =
  "default-src 'self'; " +
  // 'wasm-unsafe-eval' and the model hosts: the model in the browser (issue #106), fetched only after Download
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://apis.google.com; " +
  "style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; " +
  "font-src 'self'; " +
  "connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com https://huggingface.co https://us.aws.cdn.hf.co https://cas-bridge.xethub.hf.co https://cdn-lfs.hf.co https://cdn-lfs-us-1.hf.co https://raw.githubusercontent.com; " +
  "frame-src https://cmu-scheduler.firebaseapp.com; " +
  "object-src 'none'; " +
  "base-uri 'self'; " +
  "form-action 'self'; " +
  "frame-ancestors 'none'";
const directive = (value, name) => value.split("; ").find((d) => d.split(" ")[0] === name)?.split(" ").slice(1) ?? null;

test("the header is Report-Only, by its exact name: nothing is enforced", () => {
  assert.equal(C.CSP_HEADER, "Content-Security-Policy-Report-Only");
  assert.deepEqual(C.cspHeader({ NODE_ENV: "production" }), { key: "Content-Security-Policy-Report-Only", value: PROD_VALUE });
});

test("production: the exact policy, every directive once, in order", () => {
  assert.equal(C.cspValue(PROD), PROD_VALUE);
  const names = C.cspDirectives(PROD).map(([n]) => n);
  assert.deepEqual(names, ["default-src", "script-src", "style-src", "img-src", "font-src", "connect-src", "frame-src", "object-src", "base-uri", "form-action", "frame-ancestors"]);
  assert.equal(new Set(names).size, names.length);
  // the four the plan names, and default-src
  assert.deepEqual(directive(PROD_VALUE, "frame-ancestors"), ["'none'"]);
  assert.deepEqual(directive(PROD_VALUE, "object-src"), ["'none'"]);
  assert.deepEqual(directive(PROD_VALUE, "base-uri"), ["'self'"]);
  assert.deepEqual(directive(PROD_VALUE, "form-action"), ["'self'"]);
  assert.deepEqual(directive(PROD_VALUE, "default-src"), ["'self'"]);
  // ignored (with a warning) in a Report-Only policy; it comes with enforcement
  assert.ok(!PROD_VALUE.includes("upgrade-insecure-requests"));
});

test("no 'unsafe-eval', wildcard, plain http or loopback host in production; 'unsafe-eval' only under next dev", () => {
  for (const value of [PROD_VALUE, C.cspValue({ ...PROD, sameOriginAuth: true })]) {
    assert.ok(!value.includes("'unsafe-eval'"), value);
    assert.ok(!/(^|\s)(\*|https?:|https?:\/\/\*)(\s|;|$)/.test(value), "no wildcard or bare scheme source");
    assert.ok(!value.includes("http://"), "https only");
    assert.ok(!/127\.0\.0\.1|localhost/.test(value), "no emulator host");
  }
  const dev = C.cspValue({ ...PROD, dev: true });
  assert.deepEqual(directive(dev, "script-src"), ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", "'unsafe-eval'", "https://apis.google.com"]);
  assert.equal(dev.match(/'unsafe-eval'/g).length, 1, "scripts only");
  assert.equal(C.cspOptionsFromEnv({ NODE_ENV: "development" }).dev, true);
  for (const NODE_ENV of ["production", "test", undefined]) assert.equal(C.cspOptionsFromEnv({ NODE_ENV }).dev, false, String(NODE_ENV));
});

test("the emulator variant adds the two loopback emulators (and only with NEXT_PUBLIC_FIREBASE_EMULATORS=1)", () => {
  const emu = C.cspValue({ ...PROD, emulators: true });
  assert.deepEqual(directive(emu, "connect-src"), [
    "'self'",
    "https://identitytoolkit.googleapis.com",
    "https://securetoken.googleapis.com",
    "https://firestore.googleapis.com",
    "https://huggingface.co",
    "https://us.aws.cdn.hf.co",
    "https://cas-bridge.xethub.hf.co",
    "https://cdn-lfs.hf.co",
    "https://cdn-lfs-us-1.hf.co",
    "https://raw.githubusercontent.com",
    "http://127.0.0.1:9099",
    "http://127.0.0.1:8080",
  ]);
  assert.deepEqual(directive(emu, "frame-src"), ["https://cmu-scheduler.firebaseapp.com", "http://127.0.0.1:9099"]);
  // nothing else moves
  assert.equal(emu.replace(" http://127.0.0.1:9099 http://127.0.0.1:8080", "").replace(" http://127.0.0.1:9099", ""), PROD_VALUE);
  assert.equal(C.cspOptionsFromEnv({ NEXT_PUBLIC_FIREBASE_EMULATORS: "1" }).emulators, true);
  for (const v of ["0", "true", "", undefined]) assert.equal(C.cspOptionsFromEnv({ NEXT_PUBLIC_FIREBASE_EMULATORS: v }).emulators, false, String(v));
  // the local stack under next dev: both at once
  const local = C.cspHeader({ NODE_ENV: "development", NEXT_PUBLIC_FIREBASE_EMULATORS: "1" }).value;
  assert.ok(local.includes("'unsafe-eval'") && local.includes("http://127.0.0.1:8080"));
});

test("the auth domain: the env's, else the default; same-origin auth frames 'self'; a bad value never adds a directive", () => {
  assert.equal(C.cspOptionsFromEnv({}).authDomain, "cmu-scheduler.firebaseapp.com");
  assert.equal(C.DEFAULT_AUTH_DOMAIN, "cmu-scheduler.firebaseapp.com");
  assert.deepEqual(directive(C.cspHeader({ NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: "demo.example.edu" }).value, "frame-src"), ["https://demo.example.edu"]);
  assert.deepEqual(directive(C.cspHeader({}, "app.example.edu").value, "frame-src"), ["https://app.example.edu"], "next.config's host wins");
  assert.deepEqual(directive(C.cspValue({ ...PROD, sameOriginAuth: true }), "frame-src"), ["'self'", "https://cmu-scheduler.firebaseapp.com"]);
  assert.equal(C.cspOptionsFromEnv({ NEXT_PUBLIC_FIREBASE_SAME_ORIGIN_AUTH: "1" }).sameOriginAuth, true);
  for (const bad of ["evil.example; script-src *", "https://x.example", "x.example/path", "a b.example", "x.example:99999999", "-x.example", ""]) {
    const value = C.cspValue({ ...PROD, authDomain: bad });
    assert.equal(value.split("; ").length, 11, bad);
    assert.deepEqual(directive(value, "frame-src"), ["'none'"], `${bad}: dropped, and the empty directive says 'none'`);
    assert.equal(C.cleanHost(bad), null, bad);
  }
  assert.equal(C.cleanHost(" Demo.Example.EDU:8443 "), "demo.example.edu:8443");
});

/** next.config.ts as Next loads it (next/dist/build/next-config-ts: SWC to CommonJS plus its require hook, which is
 *  how `import … from "./src/lib/csp"` resolves), in a child process so its require hook never touches this one. */
function loadNextConfigHeaders(env) {
  const code = `
    const { createRequire } = require("node:module");
    const req = createRequire(${JSON.stringify(join(ROOT, "package.json"))});
    const { transpileConfig } = req("next/dist/build/next-config-ts/transpile-config.js");
    transpileConfig({ nextConfigPath: ${JSON.stringify(join(ROOT, "next.config.ts"))}, dir: ${JSON.stringify(ROOT)} })
      .then(async (m) => { const c = m.default ?? m; process.stdout.write(JSON.stringify({ headers: await c.headers(), rewrites: await c.rewrites() })); });`;
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("NEXT_PUBLIC_FIREBASE") && k !== "NODE_ENV"));
  return JSON.parse(execFileSync(process.execPath, ["-e", code], { cwd: ROOT, env: { ...clean, ...env }, encoding: "utf8" }));
}

test("next.config.ts sends the Report-Only header on every path, next to the six security headers, unchanged", () => {
  const { headers, rewrites } = loadNextConfigHeaders({ NODE_ENV: "production", NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: "cmu-scheduler.firebaseapp.com" });
  assert.equal(headers.length, 1);
  assert.equal(headers[0].source, "/:path*");
  assert.deepEqual(headers[0].headers, [
    { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
    { key: "Content-Security-Policy-Report-Only", value: PROD_VALUE },
  ]);
  // the /__/auth proxy and the CSP's helper iframe name the same host
  assert.deepEqual(rewrites.find((r) => r.source === "/__/auth/:path*"), { source: "/__/auth/:path*", destination: "https://cmu-scheduler.firebaseapp.com/__/auth/:path*" });
  const local = loadNextConfigHeaders({ NODE_ENV: "development", NEXT_PUBLIC_FIREBASE_EMULATORS: "1", NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: "cmu-scheduler.firebaseapp.com" });
  const csp = local.headers[0].headers.find((h) => h.key.startsWith("Content-Security-Policy"));
  assert.deepEqual(csp, C.cspHeader({ NODE_ENV: "development", NEXT_PUBLIC_FIREBASE_EMULATORS: "1" }));
});

test("nothing sends the enforcing header (enforcing is T3.1, after approval); CSP_HEADER is the one name next.config uses", () => {
  // a header key or a set/append/setHeader of the enforcing name, in any case (a check that READS it, like the verify
  // script's, is fine)
  const SENDS = /(\bkey\s*:\s*|\.(?:set|append|setHeader)\(\s*)["'`]Content-Security-Policy["'`]/i;
  const hits = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|mjs|js|py)$/.test(name) && !/\.test\.mjs$/.test(name) && SENDS.test(readFileSync(p, "utf8"))) hits.push(relative(ROOT, p));
    }
  };
  for (const dir of ["src", "scripts", "api"]) walk(join(ROOT, dir));
  const config = readFileSync(join(ROOT, "next.config.ts"), "utf8");
  if (SENDS.test(config)) hits.push("next.config.ts");
  assert.deepEqual(hits, []);
  assert.ok(!/Content-Security-Policy/i.test(config), "next.config.ts takes the name from csp.ts, never spells it");
  assert.match(config, /cspHeader\(process\.env, firebaseHost\)/);
  assert.ok(!readdirSync(join(ROOT, "src")).some((n) => /^(proxy|middleware)\./.test(n)), "no proxy.ts / middleware.ts sets headers of its own");
  // the self-test: the pattern bites on each way of sending it
  for (const s of [`{ key: "Content-Security-Policy", value }`, `res.headers.set('content-security-policy', v)`, "r.setHeader(`Content-Security-Policy`, v)"]) assert.ok(SENDS.test(s), s);
  assert.ok(!SENDS.test(`{ key: "Content-Security-Policy-Report-Only", value }`));
});

test("csp_report.mjs: Chrome's Report-Only lines parse to directive + blocked host, with no query string or address", () => {
  const P = V.parseReportOnly;
  assert.deepEqual(
    P(`[Report Only] Refused to load the script 'https://apis.google.com/js/api.js?onload=__iframefcb1' because it violates the following Content Security Policy directive: "script-src 'self'". Note that 'script-src-elem' was not explicitly set, so 'script-src' is used as a fallback.`),
    { directive: "script-src", blocked: "https://apis.google.com/js", what: "load the script" },
  );
  assert.deepEqual(
    P(`[Report Only] Refused to connect to 'http://127.0.0.1:8080/google.firestore.v1.Firestore/Listen/channel?gsessionid=abc&VER=8' because it violates the following Content Security Policy directive: "connect-src 'self'".`),
    { directive: "connect-src", blocked: "http://127.0.0.1:8080/google.firestore.v1.Firestore", what: "connect to" },
  );
  assert.deepEqual(P(`[Report Only] Refused to execute inline script because it violates the following Content Security Policy directive: "script-src 'self'". Either the 'unsafe-inline' keyword …`).blocked, "inline");
  assert.deepEqual(
    P(`[Report Only] Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source of script in the following Content Security Policy directive: "script-src 'self' 'unsafe-inline'".`),
    { directive: "script-src", blocked: "eval", what: "evaluate a string as JavaScript" },
  );
  assert.equal(P(`[Report Only] Refused to frame 'https://cmu-scheduler.firebaseapp.com/' because it violates the following Content Security Policy directive: "frame-src 'none'".`).blocked, "https://cmu-scheduler.firebaseapp.com");
  assert.equal(P(`[Report Only] Refused to load the image 'data:image/svg+xml,%3Csvg' because it violates the following Content Security Policy directive: "img-src 'self'".`).blocked, "data:");
  assert.equal(P(`[Report Only] Refused to connect to 'https://x.example/a@school.edu/b' because it violates the following Content Security Policy directive: "connect-src 'self'".`).blocked, "https://x.example/<email>");
  // an enforced violation, an ordinary error and a log line are not Report-Only lines
  assert.equal(P(`Refused to load the script 'https://x.example/a.js' because it violates the following Content Security Policy directive: "script-src 'self'".`), null);
  assert.equal(P("Failed to load resource: the server responded with a status of 404"), null);
});

test("csp_report.mjs: loopback only, the pages the plan names, and a summary with no address that flags enforcement", () => {
  for (const ok of ["http://127.0.0.1:3000", "http://127.0.0.1:9099/emulator/auth/handler?x=1"]) assert.doesNotThrow(() => V.assertLoopback(ok));
  for (const bad of ["http://localhost:3000", "https://127.0.0.1:3000", "https://cmu-scheduler.firebaseapp.com", "http://10.0.0.5:3000", "https://app.example.edu"]) {
    assert.throws(() => V.assertLoopback(bad), /left the local stack/, bad);
  }
  for (const p of ["/", "/upload", "/run", "/results", "/review", "/grid", "/exports", "/history", "/settings", "/access"]) assert.ok(V.PAGES.includes(p), p);
  const violations = [
    { page: "/signin", directive: "script-src", blocked: "https://apis.example/js", what: "load the script" },
    { page: "/", directive: "script-src", blocked: "https://apis.example/js", what: "load the script" },
    { page: "/", directive: "connect-src", blocked: "http://127.0.0.1:8080/x", what: "connect to" },
  ];
  const lines = V.summaryLines({
    violations,
    events: [{ disposition: "report" }, { disposition: "enforce" }],
    headers: [{ path: "/", reportOnly: true, enforcing: false }, { path: "/upload", reportOnly: true, enforcing: true }],
    writes: { "POST /api/engine (ping)": 1 },
    incomplete: "timed out waiting for lead@school.edu",
  });
  const text = lines.join("\n");
  assert.match(lines[0], /^csp_report: INCOMPLETE \(timed out waiting for <email>\) · 2 page\(s\) opened$/);
  assert.match(text, /Content-Security-Policy-Report-Only on 2\/2 page\(s\); an enforcing Content-Security-Policy on 1/);
  assert.match(text, /WARNING: a page sent an enforcing policy/);
  assert.match(text, /WARNING: 1 violation\(s\) were ENFORCED/);
  assert.match(text, /- script-src blocked https:\/\/apis\.example\/js \(load the script\) × 2 on \/signin, \//);
  assert.match(text, /3 "\[Report Only\]" line\(s\) in 2 group\(s\)/);
  assert.match(text, /requests that could change data: POST \/api\/engine \(ping\) × 1/);
  assert.ok(!text.includes("@"), "no address");
  const clean = V.summaryLines({ violations: [], events: [], headers: [{ path: "/", reportOnly: true, enforcing: false }], writes: {}, incomplete: null }).join("\n");
  assert.match(clean, /no violations: the policy matches what these pages load\./);
  assert.match(clean, /requests that could change data: none/);
});

test("csp_report.mjs refuses any app or Auth emulator that isn't on http://127.0.0.1 (exit 2, before a browser starts)", () => {
  for (const env of [{ E2E_BASE_URL: "https://cmu-scheduler.firebaseapp.com" }, { E2E_BASE_URL: "http://localhost:3000" }, { FIREBASE_AUTH_EMULATOR_HOST: "10.0.0.5:9099" }]) {
    const r = spawnSync(process.execPath, [join(ROOT, "scripts/verify/csp_report.mjs")], { cwd: ROOT, env: { ...process.env, E2E_BASE_URL: "http://127.0.0.1:3000", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099", ...env }, encoding: "utf8" });
    assert.equal(r.status, 2, JSON.stringify(env));
    assert.match(r.stderr, /csp_report: refusing to run: the app and the Auth emulator must be on http:\/\/127\.0\.0\.1/);
  }
});
