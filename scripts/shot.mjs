// Full-page screenshot of one app route on the LOCAL stack, signed in through the Auth-emulator popup.
//   node scripts/shot.mjs <route> <out.png> [--email lead@example.edu] [--width 1440] [--term "Fall 2027"]
// --term picks that term in the spine's term picker first (otherwise the app opens the newest open term).
// /signin is shot signed out.
// Uses Playwright's Chromium, or the newest one cached under ~/Library/Caches/ms-playwright if that is missing.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const [route, out, ...rest] = process.argv.slice(2);
const opt = (name, fallback) => (rest.includes(`--${name}`) ? rest[rest.indexOf(`--${name}`) + 1] : fallback);
if (!route?.startsWith("/") || !out) {
  console.error('usage: node scripts/shot.mjs <route> <out.png> [--email lead@example.edu] [--width 1440] [--term "Fall 2027"]');
  process.exit(2);
}
const email = opt("email", "lead@example.edu");
const width = Number(opt("width", "1440"));
const termName = opt("term", null);
const BASE = "http://127.0.0.1:3000";

// Screenshots may only ever show emulator data.
const assertLocal = (url) => {
  if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("shot: refusing a non-local page.");
};

const cache = join(homedir(), "Library", "Caches", "ms-playwright");
const cached = existsSync(cache)
  ? readdirSync(cache)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
      .map((d) => join(cache, d, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"))
  : [];
const executablePath = [chromium.executablePath(), ...cached].find((p) => existsSync(p));

const browser = await chromium.launch({ executablePath });
try {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  // /signin itself is shot signed out (signed in, it forwards to the dashboard).
  if (route !== "/signin") {
    await page.goto(`${BASE}/signin`);
    assertLocal(page.url());
    // Emulator UI says "Choose a test account"; hosted Google says "Continue with Google".
    const [popup] = await Promise.all([
      page.waitForEvent("popup"),
      page.getByRole("button", { name: /Choose a test account|Continue with Google/ }).click(),
    ]);
    await popup.waitForLoadState();
    assertLocal(popup.url());
    const known = popup.getByText(email, { exact: true });
    if (await known.count()) {
      await known.first().click();
    } else {
      await popup.click("#add-account-button");
      await popup.click("#autogen-button");
      await popup.fill("#email-input", email);
      await popup.click("#sign-in");
    }
    await page.waitForURL((u) => u.pathname !== "/signin", { timeout: 30_000 }).catch(() => {
      throw new Error("shot: sign-in did not complete (is the address on the allowlist?).");
    });
    if (termName) {
      // Options read "<name>" or "<name> · final|archived". The pick lives in sessionStorage, so it survives the goto.
      const picker = page.locator("#term-select");
      await picker.waitFor({ state: "visible", timeout: 30_000 });
      const value = await picker.evaluate(
        (el, name) => [...el.options].find((o) => o.text === name || o.text.startsWith(`${name} · `))?.value ?? null,
        termName,
      );
      if (!value) throw new Error("shot: no term with that name in the term picker.");
      await picker.selectOption(value);
      await page.waitForFunction((v) => sessionStorage.getItem("termId") === v, value);
    }
  }
  await page.goto(BASE + route);
  assertLocal(page.url());
  // not "networkidle": the live-updates listener keeps a request open, so the network never goes idle
  await page.waitForLoadState("load");
  await page.locator("h1").first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  await page.waitForTimeout(Number(opt("settle", "2500")));
  await page.evaluate(() => document.fonts.ready);
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" }); // `next dev` badge
  await page.screenshot({ path: out, fullPage: true });
  console.log(`shot: ${route} -> ${out}`);
} catch (err) {
  console.error(err instanceof Error ? err.message : "shot failed");
  process.exitCode = 1;
} finally {
  await browser.close();
}
