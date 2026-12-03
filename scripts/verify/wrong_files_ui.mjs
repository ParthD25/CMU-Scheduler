// Read-only browser check (V1, QA U16) of the Upload page's "wrong workbook in a slot" notice, on the LOCAL stack only
// (Next at 127.0.0.1:3000 with the Auth + Firestore emulators). Signs in as lead@example.edu through the emulator popup,
// picks a term, stages a Conflict Sheets-shaped workbook (synthetic, sentinel cells) in the Master sheet slot and asserts
// the card says "This looks like the Conflict Sheets workbook (tabs: ...)" with a "Keep it here anyway" button while
// every Build schedule button is disabled; then stages the right Master sheet and asserts the notice clears. Staging is
// client-side: nothing is built, converted, saved or stored. Prints PASS/FAIL lines with counts only.
//
//   node scripts/verify/wrong_files_ui.mjs <wrong.xlsx> <right.xlsx> <screenshot dir> [term name]
//
// The two workbooks come from scripts/verify/wrong_files.py (sentinel_workbook); keep them and the screenshots out of
// the repository (the scratchpad). The term defaults to the first open one in the picker; pass a name to choose one
// that has no saved dataset, so the Build button's state reflects the staged files alone.
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const BASE = process.env.BASE ?? "http://127.0.0.1:3000";
const EMAIL = "lead@example.edu";
const [wrongPath, rightPath, shotDir, termName] = process.argv.slice(2);
if (!wrongPath || !rightPath || !shotDir) {
  console.error("usage: node scripts/verify/wrong_files_ui.mjs <wrong.xlsx> <right.xlsx> <screenshot dir> [term name]");
  process.exit(2);
}
mkdirSync(shotDir, { recursive: true });

const fails = [];
function report(name, ok, detail) {
  console.log(`CASE ${name} ${ok ? "PASS" : "FAIL"}: ${detail}`);
  if (!ok) fails.push(name);
}
const assertLocal = (url) => {
  const h = new URL(url).hostname;
  if (!["127.0.0.1", "localhost"].includes(h)) throw new Error(`left the local stack: ${h}`);
};

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
page.setDefaultTimeout(30_000);
// a tripwire: this check must not convert or build (engine ops that hand back a file write the audit chain) nor send
// any write request; the page's own warm-up `ping` / `validate` calls are recorded by op name
const sent = { engineOps: {}, writes: 0 };
const FILE_OPS = ["school_bundle", "export"];
page.on("request", (r) => {
  const u = new URL(r.url());
  if (u.pathname === "/api/engine") {
    let op = "?";
    try {
      op = r.postDataJSON()?.op ?? "?";
    } catch {}
    sent.engineOps[op] = (sent.engineOps[op] ?? 0) + 1;
  } else if (u.pathname.startsWith("/api/") && !["GET", "HEAD", "OPTIONS"].includes(r.method())) sent.writes++;
});

try {
  // ---- sign in through the Auth emulator popup (scripts/e2e.mjs signIn) ----
  await page.goto(`${BASE}/signin`);
  assertLocal(page.url());
  const [popup] = await Promise.all([page.waitForEvent("popup"), page.getByRole("button", { name: "Choose a test account" }).click()]);
  await popup.waitForLoadState();
  assertLocal(popup.url());
  const known = popup.getByText(EMAIL, { exact: true });
  if (await known.count()) await known.first().click();
  else {
    await popup.click("#add-account-button");
    await popup.click("#autogen-button");
    await popup.fill("#email-input", EMAIL);
    await popup.click("#sign-in");
  }
  await page.waitForURL((u) => u.pathname !== "/signin", { timeout: 30_000 });
  await page.locator("#term-select").waitFor();
  report("U00 signed in through the emulator popup", true, `landed on ${new URL(page.url()).pathname}`);

  // ---- pick a term (client-side session state) and open /upload ----
  const select = page.locator("#term-select");
  const options = await select.locator("option").evaluateAll((els) => els.map((o) => ({ value: o.value, label: o.textContent ?? "" })));
  const wanted = termName
    ? options.find((o) => o.label.trim() === termName)
    : options.find((o) => o.value && !o.label.includes("·"));
  if (!wanted) throw new Error(`no matching term among ${options.length} option(s)`);
  await select.selectOption(wanted.value);
  await page.goto(`${BASE}/upload`);
  assertLocal(page.url());
  const cards = page.getByRole("list", { name: "School workbooks" });
  await cards.waitFor();
  const masterCard = cards.locator("li.file-card").filter({ has: page.locator(`#school-master_sheet`) });
  report("U01 /upload shows the four school workbook slots", (await cards.locator("li.file-card").count()) === 4,
    `slots=${await cards.locator("li.file-card").count()} term_options=${options.length}`);

  // ---- stage the wrong workbook in the Master sheet slot ----
  await page.locator("#school-master_sheet").setInputFiles(wrongPath);
  const notice = masterCard.locator("p.field-error");
  await notice.first().waitFor({ timeout: 15_000 });
  const text = (await notice.allTextContents()).join(" | ");
  const looksLike = /This looks like the Conflict Sheets workbook \(tabs: [^)]+\)\. Choose it in the Conflict Sheets slot/.test(text);
  const keep = masterCard.getByRole("button", { name: /^Keep .* in the Master sheet slot anyway$/ });
  const buildButtons = page.getByRole("button", { name: /^(Build schedule|Building…)$/ });
  const buildCount = await buildButtons.count();
  let disabled = 0;
  for (let i = 0; i < buildCount; i++) if (await buildButtons.nth(i).isDisabled()) disabled++;
  const staged = (await masterCard.locator("p.mono").textContent()) ?? "";
  await page.screenshot({ path: join(shotDir, "ui_1_wrong_in_master_slot.png"), fullPage: true });
  report("U02 wrong workbook staged: notice names the other slot and its tabs", looksLike && (await keep.count()) === 1,
    `notices=${await notice.count()} looks_like_text=${looksLike} keep_button=${await keep.count()} file_not_staged=${staged.trim() === "—"}`);
  report("U03 Build schedule is disabled while the slot is in doubt", buildCount > 0 && disabled === buildCount,
    `build_buttons=${buildCount} disabled=${disabled}`);
  console.log(`  notice text: ${text.replace(/\s+/g, " ").trim().slice(0, 220)}`);

  // ---- stage the right workbook: the notice clears ----
  await page.locator("#school-master_sheet").setInputFiles(rightPath);
  await masterCard.locator("p.mono").filter({ hasText: /\.xlsx$/ }).waitFor({ timeout: 15_000 });
  await page.waitForTimeout(500);
  const after = await notice.count();
  const shown = (await masterCard.locator("p.mono").textContent()) ?? "";
  let enabled = 0;
  for (let i = 0; i < buildCount; i++) if (!(await buildButtons.nth(i).isDisabled())) enabled++;
  await page.screenshot({ path: join(shotDir, "ui_2_right_in_master_slot.png"), fullPage: true });
  report("U04 right workbook staged: the notice clears and the file is in the slot", after === 0 && /\.xlsx$/.test(shown.trim()),
    `notices=${after} staged=${/\.xlsx$/.test(shown.trim())} build_buttons_enabled=${enabled}/${buildCount}`);

  const fileOps = FILE_OPS.reduce((n, op) => n + (sent.engineOps[op] ?? 0), 0);
  report("U05 read-only: no convert/build engine op, no write request", fileOps === 0 && sent.writes === 0,
    `engine_ops=${JSON.stringify(sent.engineOps)} file_ops=${fileOps} write_requests=${sent.writes}`);
} catch (e) {
  await page.screenshot({ path: join(shotDir, "ui_error.png"), fullPage: true }).catch(() => {});
  report("U99 run completed", false, String(e && e.message ? e.message : e).split("\n")[0].slice(0, 200));
} finally {
  await browser.close();
}
console.log(fails.length ? `FAILED (${fails.length}): ${fails.map((f) => f.split(" ")[0]).join(", ")}` : "ALL PASS");
process.exit(fails.length ? 1 : 0);
