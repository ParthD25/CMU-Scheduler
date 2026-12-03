// One-click Build schedule smoke test (local emulators only).
//   npm run dev:local   (already running)
//   node scripts/verify-one-click.mjs
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "http://127.0.0.1:3000";
const EMAIL = "lead@example.edu";
const SCHOOL = join(root, "real_data/school-acceptance-20261013");
const FILES = [
  "Conflict Sheets.xlsx",
  "Curriculum map.xlsx",
  "Room capacity.xlsx",
  "Master sheet.xlsx",
].map((n) => join(SCHOOL, n));
const stamp = Date.now().toString(36);
const TERM = `One-click ${stamp}`;
const YEAR = String(2090 + (Date.now() % 9));

const cache = join(homedir(), "Library", "Caches", "ms-playwright");
const cached = existsSync(cache)
  ? readdirSync(cache)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
      .map((d) =>
        join(
          cache,
          d,
          "chrome-mac-arm64",
          "Google Chrome for Testing.app",
          "Contents",
          "MacOS",
          "Google Chrome for Testing",
        ),
      )
  : [];
const executablePath = [chromium.executablePath(), ...cached].find((p) => existsSync(p));

const browser = await chromium.launch({ executablePath });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(120_000);

try {
  await page.goto(`${BASE}/signin`);
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("button", { name: /Choose a test account|Continue with Google/ }).click(),
  ]);
  await popup.waitForLoadState();
  const known = popup.getByText(EMAIL, { exact: true });
  if (await known.count()) await known.first().click();
  else {
    await popup.click("#add-account-button");
    await popup.click("#autogen-button");
    await popup.fill("#email-input", EMAIL);
    await popup.click("#sign-in");
  }
  await page.waitForURL((u) => u.pathname !== "/signin", { timeout: 30_000 });
  console.log("signed in");

  await page.goto(`${BASE}/history#new-term`);
  await page.waitForLoadState("networkidle");
  const dialog = page.locator("dialog[open]");
  await dialog.waitFor({ state: "visible", timeout: 15_000 });
  await dialog.getByLabel("Year").fill(YEAR);
  await dialog.getByLabel("Name").fill(TERM);
  await dialog.getByLabel("Data mode").selectOption("test");
  await dialog.getByLabel("Copy programs and settings from").selectOption("");
  await dialog.getByRole("button", { name: "Create term and open Upload" }).click();
  await page.waitForURL((u) => u.pathname === "/upload", { timeout: 30_000 });
  console.log("term created → upload:", TERM);

  await page.locator('input[type="file"][multiple]').first().setInputFiles(FILES);
  await page.getByText(/School workbooks staged|Build schedule/i).first().waitFor({ timeout: 15_000 });
  console.log("files staged");

  await page.locator("button").filter({ hasText: /^Build schedule$/ }).first().click();
  console.log("clicked Build schedule");

  await page.waitForURL((u) => u.pathname === "/results", { timeout: 180_000 });
  await page.getByText("Schedule built").waitFor({ timeout: 15_000 });
  await page.getByText(/Run totals|Review results/i).first().waitFor({ timeout: 15_000 });
  console.log("PASS landed on results with success banner");
  console.log("URL:", page.url());
} catch (e) {
  console.error("FAIL", e.message);
  await page.screenshot({ path: join(root, "docs/screens/one-click-fail.png"), fullPage: true }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
