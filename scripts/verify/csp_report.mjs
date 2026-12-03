// Read-only browser check of the Report-Only Content-Security-Policy (security T1.1) on the LOCAL stack only (Next at
// http://127.0.0.1:3000 with the Auth + Firestore emulators: npm run dev:local). Signs in through the Auth-emulator
// popup the way scripts/verify/*.mjs do, opens the sign-in page and every staff page (/, /upload, /run, /results,
// /review, /grid, /exports, /history, /files, /settings, /access), and lists every "[Report Only]" CSP violation the
// browser printed to the console, grouped by directive and blocked host, with the pages it happened on. A clean run is
// the evidence the App owner needs before T3.1 (enforcing the policy). Exit 0 whatever it finds (it reports; it never
// fails a build); 2 when it refuses to run.
//   node scripts/verify/csp_report.mjs [address]        address: the emulator account (default the seeded App owner)
//
// It changes nothing: it only navigates, and every request that could change data (anything but GET to /api) is
// counted and listed by path, never by body. It prints no address, no student data and no query string (a blocked URL
// is cut to its origin and first path segment; anything shaped like an email is masked). Refuses any host but
// 127.0.0.1, for the app, the Auth emulator and the sign-in popup, and refuses an app whose policy doesn't name the
// emulators (it would sign in to a real Google account).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
await import(new URL("../../src/lib/ts-resolve.mjs", import.meta.url).href);
const { CSP_HEADER, AUTH_EMULATOR } = await import(new URL("../../src/lib/csp.ts", import.meta.url).href);

/** The pages opened after sign-in, in this order (the sign-in page itself is checked first, signed out). */
export const PAGES = ["/", "/upload", "/run", "/results", "/review", "/grid", "/exports", "/history", "/files", "/settings", "/access"];

/** Throws unless `url` is plain http on 127.0.0.1 (not even localhost: one loopback name, one answer). */
export function assertLoopback(url) {
  const u = new URL(url);
  if (u.protocol !== "http:" || u.hostname !== "127.0.0.1") throw new Error(`left the local stack: ${u.protocol}//${u.hostname}`);
  return u;
}

export const redact = (text) => String(text).replace(/[\w.%+'-]+@[\w-]+(\.[\w-]+)+/g, "<email>");

/** What a blocked URL is reported as: data:/blob: by scheme; otherwise its origin plus the first path segment, with
 *  no query string or fragment (the Firebase helper URLs carry the public web key; Firestore's carry session ids). */
export function blockedLabel(raw) {
  if (!raw) return "(none)";
  if (/^(data|blob):/i.test(raw)) return `${raw.split(":")[0].toLowerCase()}:`;
  try {
    const u = new URL(raw);
    const first = u.pathname.split("/").filter(Boolean)[0];
    return redact(`${u.origin}${first ? `/${first}` : ""}`);
  } catch {
    return redact(raw.split(/[?#]/)[0]).slice(0, 80);
  }
}

/**
 * One console line as { directive, blocked, what }, or null when it isn't a Report-Only CSP line. Chrome's wording:
 *   [Report Only] Refused to load the script 'https://x/y.js?z' because it violates the following Content Security
 *   Policy directive: "script-src 'self'". …
 *   [Report Only] Refused to execute inline script because it violates the following Content Security Policy …
 *   [Report Only] Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source of script
 *   in the following Content Security Policy directive: "script-src …".
 * `directive` is the directive's name (its first word), `blocked` a blockedLabel() or inline / eval.
 */
export function parseReportOnly(text) {
  const m = /^\[Report Only\] Refused to (.+?) because [\s\S]*?Content Security Policy directive: "([^"]*)"/.exec(String(text));
  if (!m) return null;
  const [, what, directiveText] = m;
  const directive = directiveText.trim().split(/\s+/)[0] || "(unknown)";
  const url = /'([^']+)'/.exec(what);
  const blocked = url ? blockedLabel(url[1]) : /inline/.test(what) ? "inline" : /evaluate|compile/.test(what) ? "eval" : "(none)";
  return { directive, blocked, what: what.replace(/\s*'[^']*'/, "").trim() };
}

/** Group violations ({ page, directive, blocked, what }) by directive + blocked: count and the pages, in first-seen
 *  order. */
export function groupViolations(list) {
  const groups = new Map();
  for (const v of list) {
    const key = `${v.directive} ${v.blocked}`;
    const g = groups.get(key) ?? { directive: v.directive, blocked: v.blocked, what: v.what, count: 0, pages: [] };
    g.count++;
    if (!g.pages.includes(v.page)) g.pages.push(v.page);
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** The summary lines (no address, no query string; redacted). `headers`: per page, which CSP headers were served. */
export function summaryLines({ violations, events, headers, writes, incomplete }) {
  const out = [];
  const groups = groupViolations(violations);
  const reportOnly = headers.filter((h) => h.reportOnly).length;
  const enforcing = headers.filter((h) => h.enforcing).length;
  out.push(`csp_report: ${incomplete ? `INCOMPLETE (${redact(incomplete)})` : "done"} · ${headers.length} page(s) opened`);
  out.push(`  header: ${CSP_HEADER} on ${reportOnly}/${headers.length} page(s); an enforcing Content-Security-Policy on ${enforcing}`);
  if (enforcing) out.push("  WARNING: a page sent an enforcing policy; only Report-Only is approved (T3.1 is not).");
  const enforced = events.filter((e) => e.disposition === "enforce").length;
  if (enforced) out.push(`  WARNING: ${enforced} violation(s) were ENFORCED (blocked), not just reported.`);
  out.push(`  console: ${violations.length} "[Report Only]" line(s) in ${groups.length} group(s); page events: ${events.length}`);
  for (const g of groups) {
    out.push(`  - ${g.directive} blocked ${g.blocked} (${g.what}) × ${g.count} on ${g.pages.join(", ")}`);
  }
  if (!groups.length && !incomplete) out.push("  no violations: the policy matches what these pages load.");
  const changed = Object.entries(writes);
  out.push(`  requests that could change data: ${changed.length ? changed.map(([k, n]) => `${k} × ${n}`).join(", ") : "none"}`);
  return out.map(redact);
}

async function main() {
  // .env.local -> process.env (variables already set win), as the other verify scripts do
  const envFile = join(root, ".env.local");
  if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  const BASE = process.env.E2E_BASE_URL || "http://127.0.0.1:3000";
  const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
  const EMAIL = process.argv[2] || "admin@example.edu";
  try {
    assertLoopback(BASE);
    assertLoopback(`http://${AUTH}`);
  } catch (e) {
    console.error(`csp_report: refusing to run: the app and the Auth emulator must be on http://127.0.0.1 (${e.message}).`);
    process.exit(2);
  }

  const { chromium } = await import("playwright");
  const violations = [];
  const events = [];
  const headers = [];
  const writes = {};
  let page$ = "/signin";
  let incomplete = null;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    // the cross-check: the document's own securitypolicyviolation events (their disposition says report vs enforce)
    await context.addInitScript(() => {
      window.__csp = [];
      document.addEventListener("securitypolicyviolation", (e) => window.__csp.push({ disposition: e.disposition }));
    });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on("console", (msg) => {
      const v = parseReportOnly(msg.text());
      if (v) violations.push({ page: page$, ...v });
    });
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (u.host !== new URL(BASE).host || !u.pathname.startsWith("/api/") || ["GET", "HEAD", "OPTIONS"].includes(r.method())) return;
      let op = "";
      try {
        op = u.pathname === "/api/engine" ? ` (${r.postDataJSON()?.op ?? "?"})` : "";
      } catch {}
      const key = `${r.method()} ${u.pathname.split("/").slice(0, 3).join("/")}${op}`;
      writes[key] = (writes[key] ?? 0) + 1;
    });
    const settle = async () => {
      await page.waitForTimeout(2_500); // listeners attach and late loads (the auth helper iframe) happen
      // taken out, not read: the sign-in hands over to "/" in the same document, which must not count twice
      const seen = await page.evaluate(() => (window.__csp ?? []).splice(0)).catch(() => []);
      events.push(...seen);
    };
    const open = async (path) => {
      page$ = path;
      const res = await page.goto(`${BASE}${path}`);
      assertLoopback(page.url());
      const h = res?.headers() ?? {};
      headers.push({ path, reportOnly: CSP_HEADER.toLowerCase() in h, enforcing: "content-security-policy" in h, value: h[CSP_HEADER.toLowerCase()] ?? "" });
      return h;
    };

    // ---- the sign-in page, signed out; its policy must name the Auth emulator or this is not the local stack ----
    await open("/signin");
    if (!headers[0].value.includes(AUTH_EMULATOR)) {
      throw new Error("the app's policy doesn't name the Auth emulator: start it with NEXT_PUBLIC_FIREBASE_EMULATORS=1 (npm run dev:local)");
    }
    await settle();
    // ---- sign in through the Auth emulator popup (scripts/verify/wrong_files_ui.mjs) ----
    const [popup] = await Promise.all([page.waitForEvent("popup"), page.getByRole("button", { name: "Choose a test account" }).click()]);
    await popup.waitForLoadState();
    assertLoopback(popup.url());
    const known = popup.getByText(EMAIL, { exact: true });
    if (await known.count()) await known.first().click();
    else {
      await popup.click("#add-account-button");
      await popup.click("#autogen-button");
      await popup.fill("#email-input", EMAIL);
      await popup.click("#sign-in");
    }
    await page.waitForURL((u) => u.pathname !== "/signin", { timeout: 30_000 });
    page$ = "/signin → /"; // the handoff: the same document, now the app
    await page.locator("#term-select").waitFor();
    await settle();
    // ---- every staff page, each a full load (a fresh document, so its own policy and its own reports) ----
    for (const path of PAGES) {
      await open(path);
      await page.locator("#term-select").waitFor();
      await settle();
    }
  } catch (e) {
    incomplete = (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 200);
  } finally {
    await browser.close();
  }
  for (const line of summaryLines({ violations, events, headers, writes, incomplete })) console.log(line);
  process.exit(0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
