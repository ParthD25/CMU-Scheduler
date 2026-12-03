// node --test src/lib/web-analytics.test.mjs — round 10 stream O (O5): Vercel Web Analytics stays off unless
// NEXT_PUBLIC_WEB_ANALYTICS is "1" in a production build; every page view leaves without its query and hash (the inline
// script and the TypeScript twin answer the same); the script and its beacon are same-origin, so the CSP's 'self' covers
// them and no outside host is added; the root layout mounts it behind the setting.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import "./ts-resolve.mjs";

const W = await import("./web-analytics.ts");
const C = await import("./csp.ts");

test("off unless NEXT_PUBLIC_WEB_ANALYTICS is 1 in a production build", () => {
  assert.equal(W.webAnalyticsOn({ NEXT_PUBLIC_WEB_ANALYTICS: "1", NODE_ENV: "production" }), true);
  for (const env of [{}, { NEXT_PUBLIC_WEB_ANALYTICS: "1", NODE_ENV: "development" }, { NEXT_PUBLIC_WEB_ANALYTICS: "true", NODE_ENV: "production" }, { NODE_ENV: "production" }]) {
    assert.equal(W.webAnalyticsOn(env), false, JSON.stringify(env));
  }
});

test("beforeSend: no query and no hash ever leave the browser; the inline script does exactly the same", () => {
  const ctx = { window: {}, URL };
  vm.runInNewContext(W.WEB_ANALYTICS_INIT, ctx);
  const [[name, inline]] = ctx.window.vaq;
  assert.equal(name, "beforeSend");
  const cases = [
    { type: "pageview", url: "https://scheduler.example.edu/results?term=t1&student=x00000003#row-4" },
    { type: "pageview", url: "https://scheduler.example.edu/advisor" },
    { type: "pageview", url: "not a url" },
    { type: "pageview", url: undefined },
  ];
  const want = ["https://scheduler.example.edu/results", "https://scheduler.example.edu/advisor", null, null];
  cases.forEach((e, i) => {
    const ts = W.beforeSend(e);
    const js = inline(e);
    assert.equal(ts?.url ?? null, want[i], `TypeScript: ${e.url}`);
    assert.equal(js?.url ?? null, want[i], `inline: ${e.url}`);
    if (ts) assert.equal(ts.type, "pageview");
  });
  assert.equal(W.strippedUrl("https://a.example.edu/x?y=1"), "https://a.example.edu/x");
});

test("same origin: the CSP's 'self' covers the script and the beacon, and no outside host is added for it", () => {
  assert.match(W.WEB_ANALYTICS_SCRIPT, /^\/_vercel\/insights\/script\.js$/, "a path on the app's own origin");
  for (const opts of [{ dev: false, emulators: false, authDomain: "x.firebaseapp.com", sameOriginAuth: false }]) {
    const d = Object.fromEntries(C.cspDirectives(opts));
    assert.ok(d["script-src"].includes("'self'"));
    assert.ok(d["connect-src"].includes("'self'"));
    assert.ok(!C.cspValue(opts).includes("vercel"), "no vercel host in the policy");
  }
});

test("the root layout mounts it behind the setting; no package was added for it", () => {
  const layout = readFileSync(new URL("../app/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /\{webAnalyticsOn\(process\.env\) && <WebAnalytics \/>\}/);
  const component = readFileSync(new URL("../components/WebAnalytics.tsx", import.meta.url), "utf8");
  assert.match(component, /<Script id="web-analytics-init" strategy="afterInteractive">\n\s+\{WEB_ANALYTICS_INIT\}\n\s+<\/Script>\n\s+<Script src=\{WEB_ANALYTICS_SCRIPT\} strategy="afterInteractive" \/>/);
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.dependencies["@vercel/analytics"], undefined);
});
