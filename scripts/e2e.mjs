// End-to-end walk through the whole workflow in a real browser, on the LOCAL stack only (Auth + Firestore emulators).
//   npm run dev:local     (one terminal; a fresh emulator is fine, the seed is not needed)
//   npm run e2e           (another terminal) = node scripts/e2e.mjs
// The browser and the API are one admin@example.edu: the e2e creates it in the Auth emulator with the Google sub
// "seed-admin" (as scripts/seed.mjs does) before the popup picks it, so a seeded and a fresh emulator behave alike.
// Signs in as admin@example.edu through the Auth-emulator popup, creates a synthetic term "Spring 2001 e2e <stamp>"
// on /history (year 2001 so it never becomes the default term) and walks upload -> run -> results -> review (move,
// lock, undo, move, restore a version) -> grid -> exports (confirm the warnings, S3 rosters, copy IDs, the assignments
// workbook) -> API concurrency checks (parallel runs / versions on one base, stale finalize: exactly one wins, the
// rest 409; the parallel runs leave a second run as the head) -> history (restore Run #1 as a new run) -> review (one
// move on it) -> history (compare) -> mark final; then checks the audit log and every run's version
// chain through the API; then, on /access, adds an e2e person as editor, makes them admin, removes them and checks the
// access log, and checks roles through the API (editor: 403 on terms and access; admin: creates and deletes a term,
// 403 on access); then the security guards on a second throwaway term (server-checked edits, audit separation and
// dedupe, finalize gate, the dataset upload race, emulator host / forged / disabled tokens, denied sign-in records)
// and, last, a sign-out in another tab clearing this tab's files. The terms are left in place (the guards term
// archived). Prints PASS/FAIL per step, exits 1 on the first failure, and
// never prints Andrew IDs or emails (output is redacted against the generated students file and an email pattern).
// Refuses to run unless the app URL is local and FIRESTORE_EMULATOR_HOST is set (.env.local is loaded first).
import { spawnSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { chromium } from "playwright";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// .env.local -> process.env (same rules as dev-local.mjs: variables already set win).
const envFile = join(root, ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}

const BASE = process.env.E2E_BASE_URL || "http://127.0.0.1:3000";
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const EMAIL = "admin@example.edu";
const LOCAL = ["127.0.0.1", "localhost"];
const isLocal = (url) => LOCAL.includes(new URL(url).hostname);
if (!isLocal(BASE) || !isLocal(`http://${AUTH}`) || !process.env.FIRESTORE_EMULATOR_HOST) {
  console.error("e2e: refusing to run: the app and Auth must be local and FIRESTORE_EMULATOR_HOST must be set.");
  process.exit(2);
}
// round 10 (integration): stream O's block needs the platform operator configured; say so before the run, not after it
if ((process.env.PLATFORM_OPERATOR_EMAIL ?? "").trim().toLowerCase() !== "operator@example.com") {
  console.error("e2e: preflight: set PLATFORM_OPERATOR_EMAIL=operator@example.com in .env.local and restart npm run dev:local.");
  process.exit(2);
}
const assertLocal = (url) => {
  if (!isLocal(url)) throw new Error("left the local stack");
};

// ---------- small helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, msg) => {
  if (!ok) throw new Error(msg);
};
async function until(fn, what, timeout = 30_000) {
  for (const t0 = Date.now(); Date.now() - t0 < timeout; await sleep(200)) {
    if (await fn().catch(() => false)) return;
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** RFC 4180 CSV (quoted fields, "" escapes). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      rows.push([...row, cell]);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows;
}

// ---------- synthetic data ----------
const work = mkdtempSync(join(tmpdir(), "scheduler-e2e-"));
const data = join(work, "synth");
const python = existsSync(join(root, ".venv/bin/python")) ? join(root, ".venv/bin/python") : "python3";
const synth = spawnSync(python, ["-m", "scheduler", "synth", "--out", data, "--programs", "BIDA", "MISM"], {
  cwd: root,
  encoding: "utf8",
});
if (synth.status !== 0) {
  console.error("FAIL  synthetic data: `python -m scheduler synth` failed.");
  process.exit(1);
}
const KINDS = ["sections", "students", "programs", "program_settings", "exemptions"];
function privacyWorkbook(csv, sheet, out) {
  const result = spawnSync(python, ["-c", `
import csv, sys, openpyxl
from openpyxl.comments import Comment
w=openpyxl.Workbook(); s=w.active; s.title=sys.argv[2]
with open(sys.argv[1], newline="") as f:
    rows=list(csv.reader(f))
s.append(rows[0]+["Full Name","Email","student_id","user_id"])
for row in rows[1:]: s.append(row+["Browser Privacy Sentinel","sentinel@example.edu","Browser Alternate Sentinel","Browser User Sentinel"])
s["A2"].comment=Comment("Browser Comment Sentinel","Browser Author Sentinel")
n=w.create_sheet("Hidden Sentinel"); n.append(["Browser Hidden Sentinel"]); n.sheet_state="hidden"
w.properties.creator="Browser Creator Sentinel"
w.save(sys.argv[3])
`, csv, sheet, out], { encoding: "utf8" });
  check(result.status === 0, "could not generate the synthetic privacy workbook");
  return out;
}
const studentsXlsx = privacyWorkbook(join(data, "students.csv"), "Students", join(data, "students.xlsx"));
/** The spreadsheet the browser sent to the engine: a rebuilt one-sheet package (6 parts) with every sentinel gone,
 *  except `kept` (the students file keeps Name / First / Last so Results and exports can show them). */
function checkCleanWorkbook(spec, expectedSheet, kept = []) {
  check(spec?.data, "no spreadsheet payload captured from browser");
  const result = spawnSync(python, ["-c", `
import sys, json, base64, io, zipfile, openpyxl
b=base64.b64decode(sys.stdin.read())
kept=json.loads(sys.argv[2])
sentinels=["Browser Alternate Sentinel","Browser User Sentinel","Browser Privacy Sentinel","sentinel@example.edu","Browser Comment Sentinel","Browser Author Sentinel","Browser Hidden Sentinel","Browser Creator Sentinel"]
with zipfile.ZipFile(io.BytesIO(b)) as z:
    blob=b"".join(z.read(n) for n in z.namelist()).decode()
    assert len(z.namelist())==6, z.namelist()
    leaked=[s for s in sentinels if s not in kept and s in blob]
    assert not leaked, f"leaked {leaked}"
    missing=[s for s in kept if s not in blob]
    assert not missing, f"kept column missing {missing}"
w=openpyxl.load_workbook(io.BytesIO(b)); assert w.sheetnames==[sys.argv[1]], w.sheetnames
`, expectedSheet, JSON.stringify(kept)], { input: spec.data, encoding: "utf8" });
  const why = (result.stderr || "").trim().split("\n").pop() ?? "";
  check(result.status === 0, `spreadsheet request retained personal or ancillary workbook data, or lost a kept column (${why})`);
}
const studentIds = parseCsv(readFileSync(join(data, "students.csv"), "utf8"))
  .slice(1)
  .map((r) => r[0])
  .filter(Boolean);
const idPattern = new RegExp(`\\b(${studentIds.map((s) => s.replace(/[^a-z0-9]/gi, "\\$&")).join("|")})\\b`, "gi");
const redact = (text) =>
  String(text)
    .replace(/[\w.%+'-]+@[\w-]+(\.[\w-]+)+/g, "<email>")
    .replace(idPattern, "<id>");

const temporaryAuthUsers = new Set();
/** Auth-emulator Google sign-in with a fixed IdP `sub` (creates the account the first time): {idToken, localId}. */
async function idpSignIn(sub, email, name) {
  const res = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=fake-key`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      postBody: `id_token=${JSON.stringify({ sub, email, email_verified: true, name })}&providerId=google.com`,
      requestUri: "http://localhost",
      returnSecureToken: true,
    }),
  });
  return res.json();
}
const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 12);
const termName = `Spring 2001 e2e ${stamp}`;

// ---------- browser ----------
const cache = join(homedir(), "Library", "Caches", "ms-playwright");
const cached = existsSync(cache)
  ? readdirSync(cache)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
      .map((d) => join(cache, d, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"))
  : [];
const executablePath = [chromium.executablePath(), ...cached].find((p) => existsSync(p));
// 120 s: right after `npm run dev:local` starts, the first compiles can starve a cold Chromium past the default 30 s
const browser = await chromium.launch({ executablePath, timeout: 120_000 });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(BASE).origin });
const page = await context.newPage();
page.setDefaultTimeout(30_000);
let lastStudentsUpload;
page.on("request", (request) => {
  if (new URL(request.url()).pathname !== "/api/engine" || request.method() !== "POST") return;
  const body = request.postDataJSON();
  if (body.op === "validate") lastStudentsUpload = body.files?.students;
});

/** Client-side navigation through the spine (keeps the tab's in-memory upload state). */
async function go(path, p = page) {
  await p.locator(`a.nav-item[href="${path}"]`).click();
  await p.waitForURL((u) => u.pathname === path);
  assertLocal(p.url());
}

/** Google sign-in through the Auth emulator's popup, on /signin of tab `p`. */
/** The first-time walkthrough (round 11) opens over the page for a staff account that has not seen it yet, which on a
 *  fresh emulator is every account. Close it whenever it shows, before any action on the page (Playwright runs the
 *  handler when the button appears, so its timing never matters). Step 1 asserts the tour itself before the guard. */
const tourGuarded = new WeakSet();
async function guardTour(p) {
  if (tourGuarded.has(p)) return;
  tourGuarded.add(p);
  await p.addLocatorHandler(p.getByRole("button", { name: "Skip the tour" }), (skip) => skip.click());
}

async function signIn(p, email, { checkTour = false } = {}) {
  if (!checkTour) await guardTour(p);
  if (new URL(p.url()).pathname !== "/signin") await p.goto(`${BASE}/signin`);
  assertLocal(p.url());
  const [popup] = await Promise.all([p.waitForEvent("popup"), p.getByRole("button", { name: "Choose a test account" }).click()]);
  await popup.waitForLoadState();
  assertLocal(popup.url());
  const known = popup.getByText(email, { exact: true });
  if (await known.count()) await known.first().click();
  else {
    await popup.click("#add-account-button");
    await popup.click("#autogen-button");
    await popup.fill("#email-input", email);
    await popup.click("#sign-in");
  }
  await p.waitForURL((u) => u.pathname !== "/signin", { timeout: 30_000 });
  await p.locator("#term-select").waitFor();
}
const panel = (title) =>
  page.locator("section.panel").filter({ has: page.locator("h2.panel-title", { hasText: title }) });
const reasonDialog = () => page.locator("dialog[open]");
/** Click `button`, wait for the browser download, save it under `name`; `expect` checks the file name the app chose. */
async function download(button, name, expect) {
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), button.click()]);
  if (expect) check(expect.test(dl.suggestedFilename()), `downloaded "${dl.suggestedFilename()}", expected ${expect}`);
  const path = join(work, name);
  await dl.saveAs(path);
  return path;
}

// Review: the Versions panel lists newest first. Each item reads "Version 5 · Undo · latest" (round 9, QA U10); the
// version's kind is on its data-kind attribute.
const versionItems = () => panel(/^Versions$/).locator("ol > li");
async function latestVersion() {
  const items = versionItems();
  return { n: await items.count(), kind: await items.first().locator("[data-kind]").getAttribute("data-kind") };
}
// An edit can lose its Firestore transaction (round 6 serializes every logged change on the audit chain's head): the
// app answers 503 "The database was busy, so nothing was changed. Please try again." and shows that text (page notice
// or form error). `again` clicks the same control once more, as the message asks; every retry is counted and printed
// on the step's PASS line and in the summary, so a contention problem is reported, never hidden. At most 2 per edit.
const BUSY = "The database was busy, so nothing was changed.";
let busyRetries = 0;
async function waitVersion(n, kind, again) {
  let retried = 0;
  await until(async () => {
    const v = await latestVersion();
    if (v.n === n && v.kind === kind) return true;
    if (again && retried < 2 && (await page.getByText(BUSY).count())) {
      retried++;
      busyRetries++;
      const dismiss = page.getByRole("button", { name: "Dismiss" });
      if (await dismiss.count()) await dismiss.first().click();
      await again();
      await until(async () => (await page.getByText(BUSY).count()) === 0, "the busy notice to clear", 10_000).catch(() => {});
    }
    return false;
  }, `v${n} (${kind}) in the Versions panel${retried ? ` (after ${retried} retry/retries on "${BUSY}")` : ""}`);
}

/** Walk the student list until one course has a conflict-free ("No conflict") section; move it there, locked. */
async function moveOne(reason) {
  const before = (await latestVersion()).n;
  const rows = page.getByRole("table", { name: "Students" }).locator("tbody tr.is-selectable");
  await rows.first().waitFor();
  const n = Math.min(await rows.count(), 30);
  for (let i = 0; i < n; i++) {
    await rows.nth(i).click();
    const courses = page.getByRole("table", { name: /^Courses for / });
    await courses.waitFor();
    const moves = courses.getByRole("button", { name: /^Move / });
    const m = await moves.count();
    for (let j = 0; j < m; j++) {
      await moves.nth(j).click();
      const form = page.locator('form[aria-label^="Move "]');
      await form.waitFor();
      await until(
        async () => (await form.locator("input[type=radio]").count()) > 0 || (await form.locator(".notice--bad").count()) > 0,
        "the move preview",
      );
      const ok = form.locator("label.option--ok input[type=radio]:not([disabled])");
      if (await ok.count()) {
        await ok.first().check();
        await form.getByLabel(/^Reason/).fill(reason);
        await form.getByLabel("Lock after saving so re-runs keep it").check();
        const save = form.getByRole("button", { name: /^Move section / });
        await save.click();
        await waitVersion(before + 1, "move", () => save.click());
        return;
      }
      await form.getByRole("button", { name: "Cancel" }).click();
      await form.waitFor({ state: "detached" });
    }
  }
  throw new Error("no student in the list has a course with a conflict-free section to move to");
}

/** Exports: confirm ("I've seen this") every pre-flight warning of the version on screen; returns how many there were. */
const PREFLIGHT = "Before you mark this run final";
async function acknowledgeAll() {
  const pre = panel(PREFLIGHT);
  await pre.locator(".checklist").waitFor({ timeout: 60_000 });
  const buttons = pre.getByRole("button", { name: /^I've seen this: / });
  let n = 0;
  for (let c = await buttons.count(); c > 0; c = await buttons.count()) {
    await buttons.first().click();
    await until(async () => (await buttons.count()) < c, "the acknowledgement to be recorded");
    n++;
  }
  // checklist titles carry a screen-reader prefix ("OK: "), so match inside .checklist-title, unanchored
  await pre.locator(".checklist-title").filter({ hasText: /Reviewed by |Nothing to review/ }).waitFor();
  check((await pre.locator(".checklist-item--bad").count()) === 0, "the pre-flight check reports a problem");
  return n;
}

// ---------- steps ----------
let current = "";
async function step(name, fn) {
  current = name;
  const t0 = Date.now();
  const busyBefore = busyRetries;
  const detail = await fn();
  const busy = busyRetries - busyBefore;
  const note = busy ? ` · RETRIED ${busy}× after "${BUSY}" (503)` : "";
  console.log(`PASS  ${name}${detail ? ` · ${redact(detail)}` : ""}${note} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}

let termId = null;
try {
  await step("sign in as admin through the Auth emulator", async () => {
    // One identity for the browser and the API: on a fresh emulator the popup would otherwise autogenerate an account
    // with a random Google sub, and the API's "seed-admin" token below would be a second person (403 on everything the
    // first one owns). Creating "seed-admin" first makes the popup list it, and signIn() picks it by email.
    // An emulator that already holds an admin@example.edu made by an older popup run (another sub) answers with no
    // token: say how to clear it rather than a generic failure.
    const admin = await idpSignIn("seed-admin", EMAIL, "Team Admin");
    check(
      admin.idToken,
      `the Auth emulator gave no token for ${EMAIL} (an older run left a second account with that email): stop npm run dev:local and start it again on a fresh emulator`,
    );
    // the walkthrough is checked on a fresh emulator only: an account that already closed it never sees it again
    if (!admin.isNewUser) {
      await signIn(page, EMAIL);
      return "the admin account existed already: walkthrough not checked";
    }
    await signIn(page, EMAIL, { checkTour: true });
    // round 11: a staff account's first sign-in opens the walkthrough; Skip closes it for good (one user_prefs write)
    const skip = page.getByRole("button", { name: "Skip the tour" });
    await skip.waitFor({ timeout: 15_000 });
    check(/What this app does/.test(await page.locator("dialog[open]").innerText()), "the tour does not open on its first step");
    // the dismissal is saved by POST /api/me/tour (sent after the app reads its sign-in token): wait for that answer,
    // which is the thing that keeps the tour closed, before reloading
    const [saved] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === "/api/me/tour" && r.request().method() === "POST", { timeout: 15_000 }),
      skip.click(),
    ]);
    check(saved.ok(), `saving the dismissed tour answered ${saved.status()}`);
    await skip.waitFor({ state: "hidden" });
    await page.reload();
    await page.locator("#term-select").waitFor();
    await page.waitForTimeout(3_000); // the tour opens once /api/me answers: give it the time it would take
    check((await skip.count()) === 0, "the tour opened again after Skip and a reload");
    await guardTour(page);
    return "walkthrough opened once, Skip saved, gone after a reload";
  });

  await step(`/history: New term "${termName}" (synthetic)`, async () => {
    await go("/history");
    // an empty History shows the button twice (header and empty state); either opens the same dialog
    await page.getByRole("button", { name: "Start a new term" }).first().click();
    const dlg = reasonDialog();
    await dlg.getByLabel("Season").selectOption("Spring");
    await dlg.getByLabel("Year").fill("2001");
    await dlg.getByLabel("Name", { exact: true }).fill(termName);
    await dlg.getByLabel("Data mode").selectOption("synthetic");
    await dlg.getByLabel("Copy programs and settings from").selectOption("");
    await dlg.getByRole("button", { name: "Create term and open Upload" }).click();
    // the form goes straight to Upload once the term exists (no "created" note stays on History)
    await page.waitForURL("**/upload", { timeout: 60_000 });
    await until(
      async () => (await page.locator("#term-select option:checked").textContent()) === termName,
      "the new term to be selected",
    );
  });

  await step("/upload: attach five files, verify cleaned Excel request, check, open Build settings", async () => {
    await go("/upload");
    // The multi-file input routes CSVs to the table slots by name but treats every .xlsx as a school workbook (Conflict
    // Sheets, Curriculum map, ...), so the students workbook goes through the Students slot's own input.
    await page
      .getByLabel(/^Upload files \(sorted into slots/)
      .setInputFiles(KINDS.filter((k) => k !== "students").map((k) => join(data, `${k}.csv`)));
    await page.locator("#file-students").setInputFiles(studentsXlsx);
    for (const k of KINDS) {
      await page.locator(".file-card").filter({ hasText: `${k}.${k === "students" ? "xlsx" : "csv"}` }).waitFor();
    }
    // "Build schedule" is the one-click path (dataset -> schedule -> /results); the walk takes the advanced one via /run
    const cont = page.getByRole("button", { name: "Open Build settings" });
    await until(
      async () =>
        (await cont.isEnabled()) &&
        // the count line shows once the server has checked the file (before that it reads "N rows"); the version is
        // under Details now (round 9)
        (await page.locator(".file-card").filter({ hasText: "exemptions.csv" }).getByText(/^\d+ exemptions?$/).count()) > 0,
      "validation of all five files",
      60_000,
    );
    const v = panel("3 · Check and build");
    check((await v.getByText("0 errors", { exact: true }).count()) === 1, "the file check reports errors");
    // the "Full Name" column stays (names are kept on the students file by design); email, alternate IDs, the comment,
    // the hidden sheet and the document properties must be gone
    checkCleanWorkbook(lastStudentsUpload, "Students", ["Browser Privacy Sentinel"]); // the rebuilt sheet keeps the tab's name (round 8)
    const warnings = (await v.locator(".chip").nth(1).textContent())?.trim();
    await cont.click();
    await page.waitForURL((u) => u.pathname === "/run", { timeout: 60_000 });
    return `0 errors, ${warnings}`;
  });

  await step("/run: label and Build schedule", async () => {
    const run = page.getByRole("button", { name: "Build schedule" });
    await until(() => run.isEnabled(), "the dataset to load on /run");
    await page.locator("#run-label").fill("e2e first run");
    await run.click();
    await page.waitForURL((u) => u.pathname === "/results", { timeout: 180_000 });
  });

  await step("/results: ledger figures and the Needs attention table", async () => {
    const figures = page.locator(".figures .figure");
    await until(async () => (await figures.count()) >= 6, "the ledger figures", 60_000);
    const values = await page.locator(".figures .figure-value").allTextContents();
    check(values.every((x) => x.trim()), "a ledger figure is empty");
    const table = page.getByRole("table", { name: "Needs attention" });
    await table.waitFor();
    const rows = await table.locator("tbody tr:not(.ruled-empty)").count();
    return `${values.length} figures · ${rows} request(s) needing attention`;
  });

  // Review loads the audit log whole when it opens, then only what each edit added (?since=<newest ts>)
  const auditReads = { full: 0, delta: 0, atOpen: 0 };
  const countAudit = (req) => {
    const u = new URL(req.url());
    if (req.method() === "GET" && /\/api\/terms\/[^/]+\/audit$/.test(u.pathname))
      auditReads[u.searchParams.has("since") || u.searchParams.has("after") ? "delta" : "full"]++;
  };
  page.on("request", countAudit);
  await step("/review: move a course to a conflict-free section (reason, lock after moving)", async () => {
    await go("/review");
    await versionItems().first().waitFor({ timeout: 60_000 });
    auditReads.atOpen = auditReads.full; // 1, or 2 under React's dev StrictMode double mount
    await moveOne("e2e: free an afternoon");
    return "v2 move";
  });

  await step("/review: lock another course with a reason", async () => {
    const before = (await latestVersion()).n;
    const rows = page.getByRole("table", { name: "Students" }).locator("tbody tr.is-selectable");
    for (let i = 0; ; i++) {
      const lock = page.getByRole("table", { name: /^Courses for / }).locator('button[aria-pressed="false"][aria-label^="Lock "]');
      if (await lock.count()) {
        await lock.first().click();
        break;
      }
      check(i < 30, "no unlocked placement to lock");
      await rows.nth(i).click();
    }
    await reasonDialog().locator("input").fill("e2e: keep this section");
    const confirmLock = () => reasonDialog().getByRole("button", { name: "Lock", exact: true }).click();
    await confirmLock();
    await waitVersion(before + 1, "lock", confirmLock);
    return `v${before + 1} lock`;
  });

  await step("/review: Undo last change", async () => {
    const before = (await latestVersion()).n;
    const undo = () => page.getByRole("button", { name: "Undo last change" }).click();
    await undo();
    await waitVersion(before + 1, "undo", undo);
    return `v${before + 1} undo`;
  });

  await step("/review: move again", async () => {
    await moveOne("e2e: second move");
    return `v${(await latestVersion()).n} move`;
  });

  await step("/review: Versions panel, restore an earlier version with a reason", async () => {
    const before = (await latestVersion()).n;
    await versionItems().last().getByRole("button", { name: "Restore this version" }).click();
    await reasonDialog().locator("input").fill("e2e: back to the engine result");
    const confirmRestore = () => reasonDialog().getByRole("button", { name: "Restore this version" }).click();
    await confirmRestore();
    await waitVersion(before + 1, "restore", confirmRestore);
    await until(async () => auditReads.delta >= 5, "the audit refresh after the restore");
    page.off("request", countAudit);
    check(auditReads.full === auditReads.atOpen, `Review re-read the whole audit log ${auditReads.full - auditReads.atOpen} times in 5 edits`);
    return `v${before + 1} restore (copy of v1) · audit read whole on open only, then ${auditReads.delta} delta reads`;
  });

  await step("/grid: blocks render and never overlap inside a day column", async () => {
    await go("/grid");
    // the default view is the weekly class calendar; the overlap check below is for one student's week (Timetable).
    // The radio itself is visually hidden (segmented control), so click its label.
    await page.getByRole("radiogroup", { name: "View" }).getByText("One student").click();
    await page.locator(".timetable .tt-block").first().waitFor({ timeout: 60_000 });
    const days = await page.locator(".timetable .tt-day").evaluateAll((uls) =>
      uls.map((ul) => {
        const r = [...ul.querySelectorAll(".tt-block")].map((li) => li.getBoundingClientRect());
        let overlaps = 0;
        for (let i = 0; i < r.length; i++)
          for (let j = i + 1; j < r.length; j++) {
            const [a, b] = [r[i], r[j]];
            if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5)
              overlaps++;
          }
        return { blocks: r.length, overlaps };
      }),
    );
    const blocks = days.reduce((s, d) => s + d.blocks, 0);
    const overlaps = days.reduce((s, d) => s + d.overlaps, 0);
    check(blocks > 0, "the grid has no blocks");
    check(overlaps === 0, `${overlaps} overlapping block pair(s) in a day column`);
    return `${blocks} blocks in ${days.length} day columns, 0 overlaps`;
  });

  await step("/grid: the cheat sheet downloads for All programs (round 8.1)", async () => {
    // the button no longer waits for a program: with All programs it says so and builds every section
    const pick = page.locator('select[aria-label="Program"]').first();
    if (await pick.count()) await pick.selectOption("");
    const btn = page.getByRole("button", { name: "Cheat sheet · all programs (XLSX)" });
    await btn.waitFor({ timeout: 30_000 });
    check(await btn.isEnabled(), "the all-programs cheat sheet button is disabled");
    const path = await download(btn, "cheat_sheet.xlsx", /^DEMO_.*\.xlsx$/);
    const result = spawnSync(python, ["-c", "import sys, openpyxl; w=openpyxl.load_workbook(sys.argv[1], read_only=True); print(len(w.sheetnames))", path], { encoding: "utf8" });
    check(result.status === 0, "the cheat sheet is not a readable workbook");
    return `downloaded for all programs, ${result.stdout.trim()} sheet(s)`;
  });

  await step("/exports: confirm each pre-flight warning (I've seen this)", async () => {
    await go("/exports");
    return `${await acknowledgeAll()} confirmed`;
  });

  await step("/exports: download the Student Services Suite rosters workbook (Index sheet)", async () => {
    const path = await download(
      page.getByRole("button", { name: "Rosters for Student Services Suite (Excel)" }),
      "s3_rosters.xlsx",
      /^DEMO_s3_rosters_.*\.xlsx$/, // a demo term's downloads say so in their name (round 8)
    );
    const result = spawnSync(python, ["-c", `
import sys, openpyxl
w=openpyxl.load_workbook(sys.argv[1], read_only=True)
assert "Index" in w.sheetnames, w.sheetnames
print(",".join(w.sheetnames[:4]))
`, path], { encoding: "utf8" });
    check(result.status === 0, "s3_rosters.xlsx is not a readable workbook with an Index sheet");
    return result.stdout.trim();
  });

  await step("/exports: copy the IDs of one section", async () => {
    const copy = page.getByRole("button", { name: /^Copy \d+ IDs$/ });
    const n = Number((await copy.textContent()).match(/\d+/)[0]);
    await copy.click();
    await page.getByText(/^Copied \d+ IDs for /).waitFor();
    const lines = (await page.evaluate(() => navigator.clipboard.readText())).split("\n").filter(Boolean).length;
    check(lines === n, "the clipboard does not hold the section's IDs");
    return `${n} IDs on the clipboard`;
  });

  // Whole schedule (Excel): one row per student and course (there is no re-import of an edited sheet any more).
  await step("/exports: download the assignments workbook (Assignments sheet)", async () => {
    const path = await download(
      page.getByRole("button", { name: "Download assignments as Excel" }),
      "assignments.xlsx",
      /^DEMO_.*assignments.*\.xlsx$/,
    );
    const result = spawnSync(python, ["-c", `
import sys, openpyxl
w=openpyxl.load_workbook(sys.argv[1], read_only=True)
assert "Assignments" in w.sheetnames, w.sheetnames
rows=[r for r in w["Assignments"].iter_rows(values_only=True) if any(c is not None for c in r)]
head=[str(c).strip().lower() for c in rows[0]]
assert {"andrew_id", "course", "section", "locked"} <= set(head), head
assert len(rows) > 1, "no assignment rows"
print(f"{len(rows) - 1} rows · sheets {','.join(w.sheetnames)}")
`, path], { encoding: "utf8" });
    check(result.status === 0, "assignments.xlsx is not a workbook with an Assignments sheet (andrew_id/course/section/locked)");
    return result.stdout.trim();
  });

  // ---------- API (tokens minted by the Auth emulator, as scripts/seed.mjs does) ----------
  /** Emulator sign-in: {idToken, localId}. */
  const signInIdp = async (sub, email, name) => {
    const result = await idpSignIn(sub, email, name);
    if (result.localId && !["admin@example.edu", "lead@example.edu", "editor@example.edu"].includes(email))
      temporaryAuthUsers.add(result.localId);
    return result;
  };
  const mint = async (sub, email, name) => (await signInIdp(sub, email, name)).idToken;
  const idToken = await mint("seed-admin", EMAIL, "Team Admin");
  // A request can lose its Firestore transaction on the serialized audit-chain head (even GET /api/me, which logs a
  // sign-in): 503 "The database was busy, so nothing was changed. Please try again." As the UI helper does, send it
  // once more (twice at most), counted into busyRetries and printed on the PASS line. The parallel-write races pass
  // retryBusy = false: their point is what one burst answers.
  const callAs = async (token, method, path, body, retryBusy = true) => {
    for (let attempt = 0; ; attempt++) {
      const r = await fetch(BASE + path, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body && { "content-type": "application/json" }) },
        body: body && JSON.stringify(body),
      });
      const out = { status: r.status, body: await r.json().catch(() => ({})) };
      if (!(retryBusy && attempt < 2 && out.status === 503 && String(out.body.error ?? "").startsWith(BUSY))) return out;
      busyRetries++;
      await sleep(1500);
    }
  };
  const call = (method, path, body, retryBusy = true) => callAs(idToken, method, path, body, retryBusy);
  const get = async (path) => {
    const r = await call("GET", path);
    if (r.status !== 200) throw new Error(`GET ${path.replace(/\/[A-Za-z0-9]{20,}/g, "/…")}: ${r.status}`);
    return r.body;
  };
  const STALE = "Someone changed this run; reload.";
  /** The same write fired in parallel from one base: exactly one 201, every other one 409 STALE. */
  async function race(path, bodies) {
    const out = await Promise.all(bodies.map((b) => call("POST", path, b, false)));
    const won = out.filter((r) => r.status === 201);
    const lost = out.filter((r) => r.status === 409 && r.body.error === STALE);
    const got = out.map((r) => `${r.status}${r.body.error ? ` ${r.body.error}` : ""}`).join(" | ");
    check(won.length === 1 && lost.length === bodies.length - 1, `want 1 × 201 + ${bodies.length - 1} × 409, got ${got}`);
    return won[0].body;
  }

  let fresh = null; // {run, version} of the run the parallel POST …/runs created
  await step("API: 3 parallel POST …/runs on the same head → 1 created, 2 × 409", async () => {
    check(idToken, "the Auth emulator gave no token");
    termId = (await get("/api/terms")).terms.find((t) => t.name === termName)?.id;
    check(termId, "the e2e term is missing from /api/terms");
    const { term, headRun } = await get(`/api/terms/${termId}`);
    const base = await get(`/api/terms/${termId}/runs/${headRun.id}/versions/${headRun.headVersionId}`);
    const body = {
      kind: "engine",
      datasetId: headRun.datasetId,
      settings: headRun.settings,
      programs: headRun.programs,
      label: "e2e concurrency",
      baseRunId: term.headRunId,
      source: { runId: headRun.id, versionId: headRun.headVersionId },
      assignments: base.assignments,
      unplaced: base.unplaced,
      summary: base.version.summary,
    };
    fresh = await race(`/api/terms/${termId}/runs`, [body, body, body]);
    const after = (await get(`/api/terms/${termId}`)).term;
    const numbers = (await get(`/api/terms/${termId}/runs`)).runs.map((r) => r.number);
    check(new Set(numbers).size === numbers.length, `run numbers repeat: ${numbers.join(", ")}`);
    check(after.runCounter === term.runCounter + 1, `runCounter went ${term.runCounter} → ${after.runCounter}`);
    check(numbers.length === after.runCounter && Math.max(...numbers) === after.runCounter, "runCounter disagrees with the runs on file");
    check(after.headRunId === fresh.run.id && fresh.run.number === after.runCounter, "the created run is not the new head");
    return `Run #${fresh.run.number} · runCounter ${term.runCounter} → ${after.runCounter}`;
  });

  await step("API: 5 parallel lock/unlock versions on the new run's v1 → 1 created, 4 × 409", async () => {
    const path = `/api/terms/${termId}/runs/${fresh.run.id}`;
    const v1 = await get(`${path}/versions/${fresh.version.id}`);
    check(v1.assignments.length >= 5, "the new run has fewer than 5 assignments");
    const bodies = v1.assignments.slice(0, 5).map(([aid, course, key, locked], i) => ({
      kind: locked ? "unlock" : "lock",
      baseVersionId: v1.version.id,
      reason: `e2e: concurrent edit ${i + 1}`,
      assignments: v1.assignments.map((a, j) => (j === i ? [aid, course, key, !locked] : a)),
      unplaced: v1.unplaced,
      summary: v1.version.summary,
      change: { student: aid, course, from: key, to: key },
    }));
    const won = await race(`${path}/versions`, bodies);
    const { run } = await get(path);
    const { versions } = await get(`${path}/versions`);
    check(run.versionCounter === fresh.run.versionCounter + 1, `versionCounter went ${fresh.run.versionCounter} → ${run.versionCounter}`);
    check(versions.length === run.versionCounter, `${versions.length} versions for versionCounter ${run.versionCounter}`);
    check(run.headVersionId === won.version.id && won.version.parentVersionId === v1.version.id, "the winner is not the head on top of v1");
    return `versionCounter ${fresh.run.versionCounter} → ${run.versionCounter}`;
  });

  await step("API: PATCH finalize with a stale baseVersionId → 409", async () => {
    const path = `/api/terms/${termId}/runs/${fresh.run.id}`;
    const r = await call("PATCH", path, { status: "final", baseVersionId: fresh.version.id });
    check(r.status === 409 && r.body.error === STALE, `got ${r.status} ${r.body.error ?? ""}`);
    const { run } = await get(path);
    const { term } = await get(`/api/terms/${termId}`);
    check(run.status === "draft" && term.status === "open", `run ${run.status}, term ${term.status} after the refused finalize`);
    return "run still draft, term still open";
  });

  // The parallel POST above made Run #2 the term's head, so History can restore Run #1 (the head run's Restore is
  // disabled). The browser's working run is still Run #1 until the restore switches it to the new Run #3.
  await step("/history: restore Run #1 as a new run (reason dialog) → Run #3, the working run", async () => {
    await go("/history");
    await page.getByRole("button", { name: "Restore Run #1 as a new draft run" }).click();
    await reasonDialog().locator("input").fill("e2e: restore the engine run");
    await reasonDialog().getByRole("button", { name: "Restore as a new run" }).click();
    await page.getByText(/^Restored Run #1 as Run #3/).waitFor();
    return "Run #3";
  });

  // Run #3 v1 is a copy of Run #1's head, so a compare of the two would be empty: one more move gives it a change.
  await step("/review: move one course on Run #3 (the restored run)", async () => {
    await go("/review");
    await waitVersion(1, "restore");
    await moveOne("e2e: third move, on the restored run");
    return "Run #3 v2 move";
  });

  await step("/history: compare Run #1 → Run #3 shows the change", async () => {
    await go("/history");
    // History pre-ticks two runs; clear them so exactly Run #1 and Run #3 are compared
    const boxes = page.getByRole("checkbox", { name: /^Compare Run #\d+$/ });
    await boxes.first().waitFor();
    for (let i = 0, n = await boxes.count(); i < n; i++) await boxes.nth(i).uncheck();
    for (const n of [1, 3]) await page.getByLabel(`Compare Run #${n}`, { exact: true }).check();
    await panel("Compare Run #1 → Run #3").waitFor();
    const view = page.getByRole("button", { name: /^View \d+ changes$/ });
    await view.waitFor();
    const k = Number((await view.textContent()).match(/\d+/)[0]);
    check(k >= 1, "the compare shows no changes");
    await view.click();
    const rows = await page.getByRole("table", { name: "Changed placements" }).locator("tbody tr:not(.ruled-empty)").count();
    check(rows === k, "the changes table does not list every change");
    return `${k} change(s)`;
  });

  // The browser has Run #3 open (its working run) while the API-made Run #2 is the head; finalizing Run #3 makes it
  // the head again. Mark final asks for a confirmation first.
  await step("/exports: confirm the warnings and mark Run #3 final (FINAL stamp)", async () => {
    await go("/exports");
    const acks = await acknowledgeAll();
    // round 9 (production label rule): the run number is under the panel's Details, so the run on screen is read there
    const pre0 = panel(PREFLIGHT);
    await pre0.getByRole("button", { name: "Details", exact: true }).click();
    await pre0.getByText(/^Run #3 · v\d+/).waitFor();
    const final = page.getByRole("button", { name: "Mark this run as final" });
    await until(() => final.isEnabled(), "Mark this run as final to be enabled");
    await final.click();
    const dlg = reasonDialog();
    await dlg.getByRole("heading", { name: "Mark this run as FINAL?" }).waitFor();
    await dlg.getByRole("button", { name: "Mark final" }).click();
    const pre = panel(PREFLIGHT);
    await pre.locator(".stamp").filter({ hasText: /^FINAL$/ }).waitFor();
    await pre.locator(".notice-title", { hasText: "Run #3 is FINAL" }).waitFor();
    return `${acks} confirmed · FINAL`;
  });

  await step("API: the term is final and its audit log has every expected action", async () => {
    const { term } = await get(`/api/terms/${termId}`);
    check(term.status === "final", `term status is ${term.status}`);
    const actions = new Set((await get(`/api/terms/${termId}/audit`)).events.map((e) => e.action));
    const want = ["dataset_uploaded", "run_created", "move", "lock", "undo", "restore", "export", "copy_ids", "acknowledge", "run_finalized"];
    const missing = want.filter((a) => !actions.has(a));
    check(!missing.length, `audit log lacks ${missing.join(", ")}`);
    return `${want.length} actions present`;
  });

  await step("API: version chains (parent links, head, restore/undo sources)", async () => {
    const { term } = await get(`/api/terms/${termId}`);
    const { runs } = await get(`/api/terms/${termId}/runs`);
    const head = runs.find((r) => r.id === term.headRunId);
    check(head && head.status === "final" && head.number === 3, "the head run is not the final Run #3");
    const kinds = {};
    for (const run of runs) {
      const { versions } = await get(`/api/terms/${termId}/runs/${run.id}/versions`);
      const ids = new Set(versions.map((v) => v.id));
      versions.forEach((v, i) => {
        check(v.number === i + 1, `Run #${run.number}: version numbers are not 1..n`);
        check(v.parentVersionId === (i ? versions[i - 1].id : null), `Run #${run.number} v${v.number}: broken parent link`);
        if (v.fromVersionId)
          check(ids.has(v.fromVersionId) || v.fromVersionId === run.source?.versionId, `Run #${run.number} v${v.number}: unknown source version`);
        if (v.undoTargetId) check(ids.has(v.undoTargetId), `Run #${run.number} v${v.number}: unknown undo target`);
      });
      check(run.headVersionId === versions.at(-1)?.id, `Run #${run.number}: head is not the newest version`);
      check(run.versionCounter === versions.length, `Run #${run.number}: version counter is off`);
      kinds[run.number] = versions.map((v) => v.kind).join(">");
    }
    const one = runs.find((r) => r.number === 1);
    check(kinds[1] === "engine>move>lock>undo>move>restore", `Run #1 versions are ${kinds[1]}`);
    check(/^engine>(lock|unlock)$/.test(kinds[fresh.run.number]), `Run #${fresh.run.number} versions are ${kinds[fresh.run.number]}`);
    check(kinds[3] === "restore>move", `Run #3 versions are ${kinds[3]}`);
    check(head.source?.runId === one.id && head.source?.versionId === one.headVersionId, "Run #3 is not a copy of Run #1's head");
    return Object.entries(kinds)
      .sort()
      .map(([n, k]) => `#${n} ${k}`)
      .join(" · ");
  });

  // ---------- access (the e2e account is the App owner, seeded by scripts/seed.mjs; round 6) ----------
  // Step names and details never print the address.
  const person = `e2e-person-${stamp}@example.edu`;
  const people = () => page.getByRole("table", { name: "People with access" });
  // ---------- a past year on file: stored from the Master sheet, documents per term, Ask across terms ----------
  const pastName = `Fall 2002 e2e past ${stamp}`;
  let pastTermId = "";
  // a LedgerFigure reads "<label> <value> <sub>" in the DOM (the label's paragraph comes first)
  const figure = (text, label) => {
    const m = text.match(new RegExp(`${label}\\s+(\\d[\\d,]*)`, "i"));
    return m ? Number(m[1].replace(/,/g, "")) : NaN;
  };

  await step(`/history: Add a past year "${pastName}" (past: true) → /upload`, async () => {
    await go("/history");
    await page.getByRole("button", { name: "Add a past year" }).click();
    const dlg = page.locator("dialog[open]");
    await dlg.getByLabel("Season").selectOption("Fall");
    await dlg.getByLabel("Year").fill("2002");
    await dlg.getByLabel("Name").fill(pastName);
    await dlg.getByLabel("Data mode").selectOption("synthetic");
    await dlg.getByRole("button", { name: "Add past year and open Upload" }).click();
    await page.waitForURL((u) => u.pathname === "/upload");
    await until(async () => (await page.locator("#term-select option:checked").textContent())?.includes(pastName), "the past year selected on Upload");
    pastTermId = await page.locator("#term-select").inputValue();
    const { term } = await get(`/api/terms/${pastTermId}`);
    check(term.past === true && term.status === "open", `past ${term.past}, status ${term.status}`);
    return "created with past: true · selected on Upload";
  });

  await step("/upload: demo workbooks → Convert only → Store this year's schedule: check, then store as final", async () => {
    await page.getByRole("button", { name: "Load fake demo workbooks" }).click();
    await page.getByText(/Fake demo files only/).waitFor();
    await page.getByRole("button", { name: "Convert only" }).click();
    const panel = page.locator("#store-schedule");
    const checkBtn = panel.getByRole("button", { name: "Check the stored schedule" });
    await checkBtn.waitFor({ timeout: 120_000 });
    const note = (await panel.innerText()).replace(/\s+/g, " ");
    const cells = note.match(/(\d[\d,]*) section cells for (\d+) students read from/);
    check(cells && Number(cells[2]) === 12, `the panel did not read the demo grid: ${note.slice(0, 160)}`);
    await checkBtn.click();
    await panel.getByText("Placements read").waitFor({ timeout: 120_000 });
    const card = (await panel.innerText()).replace(/\s+/g, " ");
    const read = figure(card, "Placements read");
    const unmatched = figure(card, "Rows not matched");
    check(read > 0 && read <= Number(cells[1]) && unmatched === 0, `review card: ${read} read, ${unmatched} not matched (${cells[1]} cells)`);
    await panel.getByRole("button", { name: "Store as final" }).click();
    const dlg = page.locator("dialog[open]");
    await dlg.getByRole("button", { name: "Store as final" }).click();
    await page.waitForURL((u) => u.pathname === "/history", { timeout: 120_000 });
    await page.locator("tr", { hasText: pastName }).filter({ hasText: "Stored from the Master sheet" }).first().waitFor();
    const { term } = await get(`/api/terms/${pastTermId}`);
    check(term.status === "final", `the past year is ${term.status}, not final`);
    const { runs } = await get(`/api/terms/${pastTermId}/runs`);
    const stored = runs.find((r) => r.id === term.headRunId);
    check(stored?.kind === "baseline" && stored.status === "final" && stored.label === "Stored from the Master sheet", `head run: ${stored?.kind} ${stored?.status} "${stored?.label}"`);
    return `${read} placements stored · Run #${stored.number} baseline, FINAL · History row says "Stored from the Master sheet"`;
  });

  await step("API: GET /api/files?termId lists the past year's four workbooks once each, filed as originals", async () => {
    const WORKBOOKS = ["master_sheet", "conflict_sheets", "curriculum_map", "room_capacity"];
    let files = [];
    await until(async () => {
      files = (await get(`/api/files?termId=${pastTermId}`)).files;
      return WORKBOOKS.every((k) => files.some((f) => f.kind === k));
    }, "the four workbooks filed under the past year", 60_000);
    for (const k of WORKBOOKS) {
      const rows = files.filter((f) => f.kind === k);
      check(rows.length === 1 && rows[0].source === "upload" && rows[0].termId === pastTermId, `${k}: ${rows.length} filed (${rows.map((r) => r.source).join(", ")})`);
    }
    check(files.every((f) => f.termId === pastTermId), "a file of another term came back");
    const other = await call("GET", "/api/files?termId=nosuchterm0000000000");
    check(other.status === 404, `an unknown term id answered ${other.status}`);
    return `${files.length} documents on file for the past year · the four workbooks once each · unknown term 404`;
  });

  await step("API + UI: Ask answers across terms with {request, termId} only; a change naming the past year is refused", async () => {
    const ask = (request) => call("POST", "/api/assistant/ask", { request, termId });
    const cmp = await ask(`compare ${pastName} with this term`);
    check(cmp.status === 200 && /compared with/.test(cmp.body.answer ?? ""), `compare: ${cmp.status} ${JSON.stringify(cmp.body).slice(0, 200)}`);
    check(cmp.body.answer.includes(pastName) && cmp.body.answer.includes(termName), "the comparison does not name both terms");
    const change = await ask(`move everyone in 95-703 A to B in ${pastName}`);
    check(change.status === 200 && (change.body.answer ?? "").startsWith(`Changes are made on the term on screen (${termName}); ${pastName} is final.`), `change: ${change.status} ${JSON.stringify(change.body).slice(0, 200)}`);
    const unknown = await ask("how many students took 95-703 in Fall 1999?");
    check(unknown.status === 200 && (unknown.body.answer ?? "").startsWith("Fall 1999 isn't on file."), `unknown: ${unknown.status} ${JSON.stringify(unknown.body).slice(0, 200)}`);
    // the drawer on a final term (the e2e term, not the past year the Store left on screen): questions mode,
    // answered from the stored schedules
    await go("/history");
    await page.locator("#term-select").selectOption(termId);
    await until(async () => (await page.locator("#term-select").inputValue()) === termId, "the e2e term on screen");
    await page.getByRole("button", { name: "Open Ask" }).click();
    const drawer = page.getByRole("dialog", { name: /Ask/ });
    const box = drawer.getByLabel("Ask a question");
    await box.fill(`compare ${pastName} with this term`);
    await box.press("Enter");
    await drawer.getByText(/compared with/).waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Close Ask" }).click();
    return "compare answered · change on the past year refused · Fall 1999 not on file · drawer answered on the final term";
  });

  // ---------- round 8: a first build keeps the Master sheet's letters as locked placements; Ask undo-later ----------
  const prefName = `Spring 2003 e2e prefilled ${stamp}`;
  let prefTermId = "";
  let prefRun = null;

  await step(`/upload: "${prefName}" from the demo workbooks → Convert → confirm the guessed program code → Build keeps the Master sheet's section letters as locked placements`, async () => {
    const created = await call("POST", "/api/terms", { season: "Spring", year: 2003, name: prefName, dataMode: "synthetic" });
    check(created.status === 201, `POST /api/terms ${created.status}`);
    prefTermId = created.body.term.id;
    await page.goto(`${BASE}/upload`);
    await page.locator("#term-select").waitFor();
    await page.locator("#term-select").selectOption(prefTermId);
    await until(async () => (await page.locator("#term-select").inputValue()) === prefTermId, "the prefilled term on screen");
    await page.getByRole("button", { name: "Load fake demo workbooks" }).click();
    await page.getByText(/Fake demo files only/).waitFor();
    await page.getByRole("button", { name: "Convert only" }).click();
    // on a current term the Store panel is a collapsed <details>: it exists once Convert has read the Master's section cells
    await page.locator("#store-schedule").waitFor({ state: "attached", timeout: 120_000 });
    await page.getByText(/section cells read from the Students tab/).waitFor();
    // the demo Master's guessed code: Build is blocked until every guessed or unknown code has a pick
    const codes = page.locator('select[aria-label^="Map program code"]');
    let picked = 0;
    for (let i = 0, n = await codes.count(); i < n; i++) {
      const sel = codes.nth(i);
      if (await sel.inputValue()) continue;
      const options = await sel.locator("option").evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
      await sel.selectOption(options.includes("MSPPM") ? "MSPPM" : options[0]);
      picked++;
    }
    // every "course A or course B" choice: either, fill by seats; "Neither" where no option has sections this term
    // (only enabled buttons: a group with nothing on offer keeps its disabled "for all" button)
    for (let round = 0; round < 40; round++) {
      await page.getByText("Saving…").first().waitFor({ state: "detached", timeout: 15_000 }).catch(() => {});
      const all = page.getByRole("button", { name: /^Either, fill by seats, for all/, disabled: false });
      const one = page.getByRole("button", { name: /: either, fill by seats$/, disabled: false });
      const none = page.getByRole("button", { name: /: neither, no sections this term$/, disabled: false });
      if (await all.count()) await all.first().click();
      else if (await one.count()) await one.first().click();
      else if (await none.count()) await none.first().click();
      else break;
      await page.waitForTimeout(400);
    }
    const keep = page.getByLabel("Keep the section letters already in the Master sheet as locked placements");
    check(await keep.isChecked(), "the keep-the-letters switch is not on by default");
    await page.getByRole("button", { name: "Build schedule" }).first().click();
    await page.waitForURL((u) => u.pathname === "/results", { timeout: 240_000 });
    const { term } = await get(`/api/terms/${prefTermId}`);
    const { runs } = await get(`/api/terms/${prefTermId}/runs`);
    prefRun = runs.find((r) => r.id === term.headRunId);
    check(prefRun, "no head run after the build");
    const keptLine = prefRun.warnings.find((w) => /kept as locked/.test(w));
    check(keptLine, `the run's warnings do not say how many letters were kept: ${prefRun.warnings.slice(0, 3).join(" | ")}`);
    const kept = Number((keptLine.match(/^(\d+) placements?/) || [])[1]);
    const v = await get(`/api/terms/${prefTermId}/runs/${prefRun.id}/versions/${prefRun.headVersionId}`);
    const locked = v.assignments.filter((a) => a[3]).length;
    check(kept > 0 && locked === kept, `kept ${kept} letters but ${locked} rows are locked`);
    check(!prefRun.seededFromMaster || prefRun.seededFromMaster.kept === kept, "the run's seeded counts disagree with its warning");
    return `${picked} program code(s) confirmed · Run #${prefRun.number} · ${kept} letters kept as locked placements (${locked} locked rows)`;
  });

  await step("/upload: a Master row with no program asks before it is left out; declining keeps Build off with the reason (round 8.1)", async () => {
    const dir = join(work, "noprog");
    const made = spawnSync(python, ["-c", `
import sys, json, openpyxl
from scheduler.school_synth import write_school_workbooks
paths = write_school_workbooks(sys.argv[1], n_students=12)
master = [p for k, p in paths.items() if "master" in k][0]
wb = openpyxl.load_workbook(master)
ws = wb["Students"]
for r in range(1, 6):
    heads = [str(c.value or "") for c in ws[r]]
    col = next((i for i, h in enumerate(heads) if "track" in h.lower()), None)
    if col is not None:
        ws.cell(row=r + 1, column=col + 1).value = None
        break
wb.save(master)
print(json.dumps([str(p) for p in paths.values()]))
`, dir], { cwd: root, encoding: "utf8" });
    check(made.status === 0, `writing the workbooks failed: ${made.stderr.slice(-300)}`);
    const files = JSON.parse(made.stdout.trim().split("\n").pop());
    const created = await call("POST", "/api/terms", { season: "Spring", year: 2002, name: `Spring 2002 e2e no program ${stamp}`, dataMode: "synthetic" });
    check(created.status === 201, `POST /api/terms ${created.status}`);
    const noProgTermId = created.body.term.id;
    await page.goto(`${BASE}/upload`);
    await page.locator("#term-select").waitFor();
    await page.locator("#term-select").selectOption(noProgTermId);
    await until(async () => (await page.locator("#term-select").inputValue()) === noProgTermId, "the no-program term on screen");
    await page.getByLabel("Upload files (sorted into slots by file name and sheet contents)").setInputFiles(files);
    const ask = async () => {
      await page.getByRole("button", { name: "Convert only" }).click();
      await page.getByText(/^1 student has no program$/).waitFor({ timeout: 120_000 });
    };
    await ask();
    check(await page.getByText("They will be left out of this schedule.").count() > 0, "the dialog does not say the student is left out");
    await page.getByRole("button", { name: "Fix the Master sheet first" }).click();
    await page.getByText(/1 student has no program on the Master sheet\. Fill it in, save the file and choose it again\./).first().waitFor({ timeout: 30_000 });
    const build = page.getByRole("button", { name: "Build schedule" }).first();
    check(!(await build.isEnabled()), "Build is on after declining");
    await ask();
    await page.getByRole("button", { name: "Build without them" }).click();
    await page.locator("#store-schedule").waitFor({ state: "attached", timeout: 120_000 });
    const reasonGone = (await page.getByText(/has no program on the Master sheet/).count()) === 0;
    check(reasonGone, "the no-program reason stays after Build without them");
    // the next steps work on the prefilled term on screen: put it back
    await page.locator("#term-select").selectOption(prefTermId);
    await until(async () => (await page.locator("#term-select").inputValue()) === prefTermId, "the prefilled term back on screen");
    return "dialog shown twice · declined: Build off with the reason · accepted: convert went on, reason gone";
  });

  await step("API: Ask apply (several rows), a second Ask change on one of them, then Undo later brings the rest back and names what changed since", async () => {
    const { term } = await get(`/api/terms/${prefTermId}`);
    const runId = term.headRunId;
    const { run } = await get(`/api/terms/${prefTermId}/runs/${runId}`);
    const head = await get(`/api/terms/${prefTermId}/runs/${runId}/versions/${run.headVersionId}`);
    const { dataset } = await get(`/api/terms/${prefTermId}/datasets/${run.datasetId}`);
    // a course with at least three sections and at least two students in one of them
    const byCourse = new Map();
    for (const s of dataset.sections) byCourse.set(s.course, [...(byCourse.get(s.course) ?? []), `${s.course} ${s.section}`]);
    let pick = null;
    for (const [course, keys] of byCourse) {
      if (keys.length < 3) continue;
      for (const key of keys) {
        const rows = head.assignments.filter((a) => a[1] === course && a[2] === key);
        if (rows.length >= 2 && (!pick || rows.length > pick.rows.length)) pick = { course, from: key, rows: rows.slice(0, 3), keys };
      }
    }
    check(pick, "no course with three sections and two students in one of them");
    pick.ids = pick.rows.map((r) => r[0]);
    // the Master's kept letters are locked: unlock the chosen rows first (one version each) so a plan may move them;
    // the undo later must bring them back unlocked, as the plan found them
    let baseId = run.headVersionId;
    for (const r of pick.rows.filter((a) => a[3])) {
      const un = await call("POST", `/api/terms/${prefTermId}/runs/${runId}/versions`, { kind: "unlock", baseVersionId: baseId, reason: "e2e: unlock a kept letter", change: { student: r[0], course: r[1] } });
      check(un.status === 201, `unlock: ${un.status} ${JSON.stringify(un.body).slice(0, 160)}`);
      baseId = un.body.version.id;
    }
    const load = (key) => head.assignments.filter((a) => a[2] === key).length;
    const others = pick.keys.filter((k) => k !== pick.from).sort((a, b) => load(a) - load(b));
    const [to, third] = [others[0], others[1]];
    const request = `move ${pick.ids.join(", ")} to ${to}`;
    const ask = (body) => call("POST", "/api/assistant/ask", { termId: prefTermId, runId, versionId: baseId, ...body });
    const planned = await ask({ request });
    // a row the plan skips (a seat gone, a clash with the student's other classes) is named with its reason; two moves are enough here
    check(planned.status === 200 && planned.body.plan && planned.body.plan.rows.length >= 2, `plan: ${planned.status} ${JSON.stringify(planned.body).slice(0, 900)}`);
    check(planned.body.source === "rules", `the plan's source is ${planned.body.source}`);
    const plan = planned.body.plan;
    const skippedWhy = (plan.skipped ?? []).map((s) => s.reason).join("; ");
    pick.ids = plan.rows.map((r) => r.student);
    // policy G (2026-11-05): a confirmation names the section keys the server's own 400 over_capacity listed as `pushed`
    // (a bare `true` confirms nothing), so an over-the-max plan is applied in two calls, as the Ask card does
    const applyOnce = (pl, req, confirm) => call("POST", `/api/terms/${prefTermId}/runs/${runId}/versions`, {
      kind: "batch", baseVersionId: pl.baseVersionId, reason: `Ask: ${req}`, actions: pl.rows.flatMap((r) => r.actions),
      ...(confirm ? { confirmOverCapacity: confirm } : {}), via: "ask", plan: { id: pl.id, request: req, intents: pl.intents },
    });
    const apply = async (pl, req) => {
      const first = await applyOnce(pl, req, null);
      return first.status === 400 && first.body?.code === "over_capacity" && first.body.pushed?.length ? applyOnce(pl, req, first.body.pushed) : first;
    };
    const applied = await apply(plan, request);
    check(applied.status === 201, `apply: ${applied.status} ${JSON.stringify(applied.body).slice(0, 200)}`);
    const v1 = applied.body.version;
    check(v1.via === "ask" && v1.plan?.id === plan.id && (v1.changes?.length ?? 0) === pick.ids.length, "the version does not record the Ask plan");
    // a second Ask change moves the first of those students somewhere else
    const request2 = `move ${pick.ids[0]} ${pick.course} to ${third.split(" ")[1]}`;
    const planned2 = await ask({ request: request2, versionId: v1.id });
    check(planned2.status === 200 && planned2.body.plan?.rows.length === 1, `second plan: ${planned2.status} ${JSON.stringify(planned2.body).slice(0, 240)}`);
    const applied2 = await apply(planned2.body.plan, request2);
    check(applied2.status === 201, `second apply: ${applied2.status} ${JSON.stringify(applied2.body).slice(0, 200)}`);
    // undo the first plan later: the untouched rows go back, the changed one stays and is named
    const undone = await call("POST", `/api/terms/${prefTermId}/changes/revert`, { versionId: v1.id });
    check(undone.status === 201, `undo: ${undone.status} ${JSON.stringify(undone.body).slice(0, 240)}`);
    const u = undone.body;
    check(u.reverted === pick.ids.length - 1 && u.left.length === 1 && u.left[0].student === pick.ids[0] && /changed since by/.test(u.left[0].reason), `undo result: ${JSON.stringify(u).slice(0, 240)}`);
    const after = await get(`/api/terms/${prefTermId}/runs/${runId}/versions/${u.versionId}`);
    for (const id of pick.ids.slice(1)) {
      const row = after.assignments.find((a) => a[0] === id && a[1] === pick.course);
      check(row && row[2] === pick.from && row[3] === false, `${id} is not back in ${pick.from} unlocked`);
    }
    const moved = after.assignments.find((a) => a[0] === pick.ids[0] && a[1] === pick.course);
    check(moved && moved[2] === third, "the row changed since was not left alone");
    check(after.version.via === "ask" && after.version.revertOf === v1.id && after.version.undoTargetId, "the undo version is not marked as an Ask undo of the plan");
    const history = await get(`/api/terms/${prefTermId}/changes?history=1`);
    const first = history.items.find((i) => i.id === v1.id);
    check(first && first.kind === "apply" && first.undoneBy === u.versionId && first.rows === pick.ids.length, `history: ${JSON.stringify(history.items.slice(0, 3)).slice(0, 300)}`);
    check(history.items.some((i) => i.id === u.versionId && i.kind === "undo"), "the undo is not listed");
    // 2026-10-31: the drawer keeps no history list; typing "undo the most recent change" answers with the newest Ask
    // change still in effect (with its Undo button) or says there is none, and changes nothing by itself
    await page.goto(`${BASE}/review`);
    await page.locator("#term-select").waitFor();
    await page.getByRole("button", { name: "Open Ask" }).click();
    const drawer = page.getByRole("dialog", { name: /Ask/ });
    check((await drawer.getByText(/What Ask did|What Ask remembers/).count()) === 0, "the drawer still shows a history or memory panel");
    const headBeforeTyped = (await get(`/api/terms/${prefTermId}/runs/${runId}`)).run.headVersionId;
    await drawer.getByLabel("Ask for a schedule change or a question").fill("undo the most recent change");
    await drawer.getByLabel("Ask for a schedule change or a question").press("Enter");
    await drawer.getByText(/The most recent Ask change is version \d+|There is no Ask change on the working run to undo/).first().waitFor({ timeout: 30_000 });
    check((await get(`/api/terms/${prefTermId}/runs/${runId}`)).run.headVersionId === headBeforeTyped, "typing undo changed the schedule");
    await page.getByRole("button", { name: "Close Ask" }).click();
    return `${pick.ids.length}-row plan applied as v${v1.number}${skippedWhy ? ` (plan skipped: ${skippedWhy.slice(0, 80)})` : ""} · second change on one row · undo: ${u.reverted} back, ${u.left.length} left ("${u.left[0].reason.slice(0, 40)}…") · typed undo answers in the drawer`;
  });

  await step("API: a build on a dataset the term has since replaced is refused with the newer-dataset sentence", async () => {
    const { term } = await get(`/api/terms/${prefTermId}`);
    const { run } = await get(`/api/terms/${prefTermId}/runs/${term.headRunId}`);
    const meta = await get(`/api/terms/${prefTermId}/datasets/${run.datasetId}`);
    // save the tables again with one section's max raised: a new checked dataset, which becomes the term's latest
    const changed = structuredClone(meta.dataset);
    changed.sections[0].capacity += 1;
    const saved = await call("POST", `/api/terms/${prefTermId}/datasets`, { dataset: changed, importReport: { errors: [], warnings: [] }, inputs: meta.inputs });
    check(saved.status === 201 && saved.body.created, `save dataset: ${saved.status} ${JSON.stringify(saved.body).slice(0, 160)}`);
    const stale = await call("POST", `/api/terms/${prefTermId}/runs`, {
      kind: "engine", datasetId: run.datasetId, settings: run.settings, programs: [], baseRunId: term.headRunId, source: null,
      assignments: [], unplaced: [], summary: run.summary, warnings: [],
    });
    check(stale.status === 409 && String(stale.body.error).startsWith("A newer dataset was saved"), `stale build: ${stale.status} ${JSON.stringify(stale.body).slice(0, 160)}`);
    return `409 "${String(stale.body.error).slice(0, 60)}…"`;
  });

  await step("/access: the super admin adds an e2e person as editor", async () => {
    await go("/access");
    await page.getByRole("heading", { name: "Access", level: 1 }).waitFor();
    const form = page.getByRole("form", { name: "Add a staff member" });
    await form.getByLabel("Google account email").fill(person);
    await form.getByLabel("Role").selectOption("editor");
    await form.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByText(`${person} added as Editor.`).waitFor();
    const role = people().getByLabel(`Role for ${person}`);
    check((await role.inputValue()) === "editor", "the new row does not show Editor");
  });

  await step("/access: change the e2e person's role to admin", async () => {
    await people().getByLabel(`Role for ${person}`).selectOption("admin");
    await page.getByText(`${person} is now Admin.`).waitFor();
  });

  await step("/access: remove the e2e person (confirm dialog)", async () => {
    await people().getByRole("button", { name: `Remove ${person}` }).click();
    await reasonDialog().getByRole("button", { name: "Remove access" }).click();
    await page.getByText(`${person} no longer has access.`).waitFor();
    await reasonDialog().waitFor({ state: "detached" });
    check((await people().getByLabel(`Role for ${person}`).count()) === 0, "the removed person is still listed");
  });

  await step("/access: the access log shows the add, the role change and the remove", async () => {
    const rows = page.getByRole("table", { name: "Access log" }).locator("tbody tr").filter({ hasText: person });
    const got = [];
    for (let i = 0; i < (await rows.count()); i++) {
      const td = await rows.nth(i).locator("td").allTextContents(); // when, who, action, person, role change
      got.push(`${td[2]}: ${td[4]}`);
    }
    // newest first; a removal also signs the person out everywhere, logged as its own (newer) entry. Round 9 (QA U17):
    // plain words, no arrows or "none": a staff add, change or remove is one sentence in the Action column
    const want = ["Signed out everywhere: Removed (was Admin)", "Removed (was Admin): —", "Changed from Editor to Admin: —", "Added as Editor: —"];
    check(got.join(" | ") === want.join(" | "), `access log rows: ${got.join(" | ")}`);
    return "4 entries: added, changed role, removed, signed out everywhere";
  });

  await step("API: editor gets 403 on POST /api/terms and /api/access; admin can create a term but not manage access", async () => {
    // make sure the seeded roles exist (the e2e must not depend on the seed), the standing super admin row included:
    // the App owner has no row and doesn't count, so without it the first super admin a later step adds is "the last
    // super admin" and can't be removed again (seed.mjs adds the same row for the same reason)
    const { people: list } = (await call("GET", "/api/access")).body;
    for (const [email, role] of [["lead@example.edu", "admin"], ["editor@example.edu", "editor"], ["super@example.edu", "superadmin"]]) {
      const had = list.find((p) => p.email === email);
      const confirm = role === "superadmin" ? { confirm: true } : {}; // round 10 (O1): a super admin is added confirmed
      const r = had
        ? had.role === role
          ? { status: 200 }
          : await call("POST", "/api/access", { action: "update", email, role, ...confirm })
        : await call("POST", "/api/access", { action: "add", email, role, ...confirm });
      check(r.status === 200 || r.status === 201, `setting up a seeded role: ${r.status}`);
    }
    const editor = await mint("e2e-editor", "editor@example.edu", "Team Editor");
    const lead = await mint("seed-lead", "lead@example.edu", "Scheduling Lead");
    check((await callAs(editor, "GET", "/api/me")).body.role === "editor", "editor@example.edu is not an editor");
    check((await callAs(lead, "GET", "/api/me")).body.role === "admin", "lead@example.edu is not an admin");
    const name = `Spring 2001 e2e lead ${stamp}`;
    const newTerm = { season: "Spring", year: 2001, name, dataMode: "synthetic" };
    const add = { action: "add", email: person, role: "editor" };
    const e1 = await callAs(editor, "POST", "/api/terms", newTerm);
    const e2 = await callAs(editor, "POST", "/api/access", add);
    check(e1.status === 403 && e2.status === 403, `editor: POST /api/terms ${e1.status}, POST /api/access ${e2.status}`);
    const created = await callAs(lead, "POST", "/api/terms", newTerm);
    check(created.status === 201, `admin: POST /api/terms ${created.status}`);
    const a1 = await callAs(lead, "GET", "/api/access");
    const a2 = await callAs(lead, "POST", "/api/access", add);
    check(a1.status === 403 && a2.status === 403, `admin: GET /api/access ${a1.status}, POST /api/access ${a2.status}`);
    const del = await callAs(lead, "PATCH", `/api/terms/${created.body.term.id}`, { status: "deleted", confirmName: name });
    check(del.status === 200, `admin: delete the term ${del.status}`);
    // the deleted term is gone for everyone but a super admin, who still sees who deleted it and its audit log
    const deletedAudit = `/api/terms/${created.body.term.id}/audit`;
    const listed = (await call("GET", "/api/terms?deleted=1")).body.terms?.find((t) => t.id === created.body.term.id);
    check(listed?.deletedBy === "lead@example.edu" && listed.deletedAt, "super admin: the deleted term is not listed with who deleted it");
    check((await call("GET", deletedAudit)).body.events?.some((e) => e.action === "term_deleted"), "super admin: no term_deleted event");
    const l1 = await callAs(lead, "GET", deletedAudit);
    const l2 = await callAs(lead, "GET", "/api/terms?deleted=1");
    check(l1.status === 404 && l2.status === 403, `admin: deleted term audit ${l1.status}, deleted list ${l2.status}`);
    return "editor 403 × 2 · admin created and deleted a term, 403 × 2 on /api/access · super admin still reads its audit";
  });

  // ---------- security guards (issue #75 review), on a second throwaway synthetic term ----------
  const PROJECT = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "cmu-scheduler";
  const docRoot = `projects/${PROJECT}/databases/(default)/documents`;
  const fsUrl = `http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/${docRoot}`;
  const owner = { authorization: "Bearer owner", "content-type": "application/json" }; // emulator admin access
  await step("Firestore rules: anonymous and signed-in browsers cannot read or write", async () => {
    for (const headers of [{}, { authorization: `Bearer ${idToken}` }]) {
      const read = await fetch(`${fsUrl}/terms/${termId}`, { headers });
      const write = await fetch(`${fsUrl}/security_probes/${stamp}`, {
        method: "PATCH", headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ fields: { probe: { booleanValue: true } } }),
      });
      check(read.status === 403 && write.status === 403, `direct Firestore access: read ${read.status}, write ${write.status}`);
    }
    return "anonymous and authenticated read/write denied (403 × 4)";
  });
  const fsCommit = async (writes) => {
    for (let i = 0; i < writes.length; i += 500) {
      const r = await fetch(`${fsUrl}:commit`, { method: "POST", headers: owner, body: JSON.stringify({ writes: writes.slice(i, i + 500) }) });
      check(r.ok, `emulator commit: ${r.status}`);
    }
  };
  /** Raw HTTP (fetch can't set Host). `slow`: send 10 bytes, run `during`, then the rest. */
  const raw = (url, { method = "GET", headers = {}, body, during } = {}) =>
    new Promise((resolve, reject) => {
      const u = new URL(url);
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const req = httpRequest(
        { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: { ...headers, ...(data && { "content-type": "application/json", "content-length": data.length }) } },
        (res) => {
          let t = "";
          res.on("data", (c) => (t += c));
          res.on("end", () => resolve({ status: res.statusCode, body: (() => { try { return JSON.parse(t); } catch { return {}; } })() }));
        },
      );
      req.on("error", reject);
      if (!during) return req.end(data ?? undefined);
      req.write(data.subarray(0, 10));
      setTimeout(() => during().then(() => req.end(data.subarray(10)), (e) => (req.destroy(), reject(e))), 3000);
    });
  const SUMMARY = { students: 1, assignments: 2, hardConflicts: 0, unplaced: 0, maxSectionSpread: 0, overCapacitySections: 0, studentsWithLongDays: 0, meanMiniImbalanceUnits: 0 };
  const S = "x0000e2e1"; // a generated ID: synthetic terms refuse anything else
  const section = (course, sec, days, start, end) => ({ course, section: sec, title: "", units: 12, mini: "F", meetings: [{ days, start, end }], capacity: 0, enrolled: 0 });
  const guardDataset = (exempt) => ({
    v: 1,
    sections: [section("95-703", "A", "M", 600, 680), section("95-891", "A", "M", 640, 700), section("95-891", "B", "T", 600, 680), section("95-891", "C", "W", 600, 680)],
    students: [{ andrewId: S, program: "P" }],
    programs: [{ name: "P", coreCourses: ["95-703", "95-891"], coreUnitTarget: 24, electiveUnits: 0, advisorEmails: "", directorEmails: "" }],
    exemptions: { [S]: [exempt] }, // not a core course: not practice, nothing waived
  });
  const g = {}; // the guards term: {id, run, v1, v2, v3, datasetId}
  const G = (path = "") => `/api/terms/${g.id}${path}`;
  const audit = async () => (await get(G("/audit")));

  await step("API: a schedule with a time conflict is refused; stored summaries are the server's", async () => {
    const name = `Spring 2001 e2e guards ${stamp}`;
    const t = await call("POST", "/api/terms", { season: "Spring", year: 2001, name, dataMode: "synthetic" });
    check(t.status === 201, `create the guards term: ${t.status}`);
    g.id = t.body.term.id;
    const d = await call("POST", G("/datasets"), { dataset: guardDataset("00-001"), importReport: { errors: [], warnings: [] }, inputs: {} });
    check(d.status === 201, `upload: ${d.status}`);
    g.datasetId = d.body.datasetId;
    for (const [start, end] of [[-1, 60], [60, 60], [90, 60], [0, 1e12], [0, 1441], [0.5, 60]]) {
      const dataset = guardDataset("00-001");
      dataset.sections[0].meetings = [{ days: "M", start, end }];
      const invalid = await call("POST", G("/datasets"), { dataset, importReport: { errors: [], warnings: [] }, inputs: {} });
      check(invalid.status === 400, `invalid meeting persisted: ${invalid.status}`);
    }
    const again = await call("POST", G("/datasets"), { dataset: guardDataset("00-001"), importReport: { errors: [], warnings: [] }, inputs: {} });
    check(again.status === 201 && again.body.created === false, `the same dataset again: ${again.status}`);
    const run = (assignments, summary = SUMMARY) =>
      call("POST", G("/runs"), { kind: "engine", datasetId: g.datasetId, settings: {}, programs: [], baseRunId: null, source: null, assignments, unplaced: [], summary });
    const clash = await run([[S, "95-703", "95-703 A", false], [S, "95-891", "95-891 A", false]]); // both Monday 10:40-11:20
    check(clash.status === 400 && /time conflict/.test(clash.body.error ?? ""), `conflicting run: ${clash.status}`);
    const ok = await run([[S, "95-703", "95-703 A", false], [S, "95-891", "95-891 B", false]], { ...SUMMARY, hardConflicts: 0, assignments: 99 });
    check(ok.status === 201, `clean run: ${ok.status}`);
    check(ok.body.run.summary.assignments === 2 && ok.body.version.summary.students === 1, "the stored summary repeats the client's numbers");
    Object.assign(g, { run: ok.body.run.id, v1: ok.body.version.id });
    const uploads = (await audit()).events.filter((e) => e.action === "dataset_uploaded").length;
    check(uploads === 1, `${uploads} dataset_uploaded events for one dataset uploaded twice`);
    return "clash 400 · clean run 201 · server summary · one upload event";
  });

  await step("API: edits are checked against the base; the audit records what was saved", async () => {
    const V = G(`/runs/${g.run}/versions`);
    const base = await get(`${V}/${g.v1}`);
    // a lock whose body also drops a placement: Next builds the lock itself, so the drop is not saved
    const lock = await call("POST", V, { kind: "lock", baseVersionId: g.v1, reason: "e2e lock", change: { student: S, course: "95-703", from: "x", to: "y" }, assignments: base.assignments.slice(0, 1), unplaced: [], summary: SUMMARY });
    check(lock.status === 201, `lock: ${lock.status}`);
    check(lock.body.assignments.length === 2 && lock.body.assignments.find((a) => a[1] === "95-703")[3] === true, "the lock saved the client's blobs");
    g.v2 = lock.body.version.id;
    const moveTo = (course, rows) => call("POST", V, { kind: "move", baseVersionId: g.v2, reason: "e2e move", change: { student: S, course }, assignments: rows, unplaced: [], summary: SUMMARY });
    const moved = lock.body.assignments.map((a) => (a[1] === "95-891" ? [a[0], a[1], "95-891 C", a[3]] : a));
    const lie = await moveTo("95-703", moved); // claims 95-703, changes 95-891
    check(lie.status === 400 && /doesn't match/.test(lie.body.error ?? ""), `mislabelled move: ${lie.status}`);
    const unlockToo = await moveTo("95-891", moved.map((a) => (a[1] === "95-703" ? [a[0], a[1], a[2], false] : a)));
    check(unlockToo.status === 400, `move that also unlocks another course: ${unlockToo.status}`);
    const move = await moveTo("95-891", moved);
    check(move.status === 201, `move: ${move.status}`);
    g.v3 = move.body.version.id;
    const events = (await audit()).events;
    const lockEvent = events.find((e) => e.action === "lock");
    const moveEvent = events.find((e) => e.action === "move");
    check(lockEvent.from === "95-703 A" && lockEvent.to === "95-703 A" && lockEvent.meta.locksChanged === 1, "the lock event repeats the client's claim");
    check(lockEvent.meta.diffCounts.removed === 0, "the lock event hides a removal");
    check(moveEvent.from === "95-891 B" && moveEvent.to === "95-891 C" && moveEvent.meta.diffCounts.changed === 1, "the move event is not the saved change");
    return "lock built by Next · 2 mismatches 400 · move audited B → C";
  });

  await step("API: no-op label/mapping and repeated client events add nothing; client values must be real", async () => {
    const R = G(`/runs/${g.run}`);
    check((await call("PATCH", R, { label: "e2e guards" })).status === 200, "first label");
    const same = await call("PATCH", R, { label: "e2e guards" });
    check(same.status === 400, `the same label again: ${same.status}`);
    const map = { name: "e2e", kind: "students", mapping: { andrew_id: "Andrew ID" } };
    check((await call("POST", G("/mappings"), map)).status === 200 && (await call("POST", G("/mappings"), map)).status === 200, "mappings");
    const ev = (await audit()).events;
    check(ev.filter((e) => e.action === "run_labelled").length === 1 && ev.filter((e) => e.action === "mapping_saved").length === 1, "a no-op was audited");
    const ref = { runId: g.run, versionId: g.v3 };
    const a = await call("POST", G("/audit"), { action: "copy_ids", ...ref, sectionKey: "95-891 C" });
    const b = await call("POST", G("/audit"), { action: "copy_ids", ...ref, sectionKey: "95-891 C" });
    check(a.status === 201 && b.status === 201 && a.body.event.id === b.body.event.id, "a repeated copy_ids made a second event");
    for (const body of [{ action: "copy_ids", sectionKey: "95-891 B" }, { action: "mark_sent", program: "NOPE" }, { action: "export", file: "advisor_NOPE.xlsx" }]) {
      const r = await call("POST", G("/audit"), { ...ref, ...body });
      check(r.status === 400, `${body.action} with a made-up value: ${r.status}`);
    }
    check((await call("POST", G("/audit"), { action: "mark_sent", ...ref, program: "P" })).status === 201, "mark_sent P");
    return "label 400 · mapping no-op · copy_ids deduped · 3 made-up values 400";
  });

  // The merged log (staff, browser and advisor events): ?after=<event id> is everything strictly after that event's
  // instant, ?since=<instant> (what Review sends) everything at or after it. The copy_ids and mark_sent recorded by the
  // step above came after the lock, so they belong in both deltas; the lock itself only in `since`.
  await step("API: Review's delta reads (?since= / ?after=) return only what is new, across the three logs", async () => {
    const { events } = await audit();
    const lock = events.find((e) => e.action === "lock");
    const older = ["lock", "term_created", "dataset_uploaded", "run_created"];
    const after = (await get(G(`/audit?after=${lock.id}`))).events.map((e) => e.action);
    check(
      ["move", "copy_ids", "mark_sent"].every((a) => after.includes(a)) && older.every((a) => !after.includes(a)),
      `after the lock: ${after.join(", ")}`,
    );
    const since = (await get(G(`/audit?since=${encodeURIComponent(lock.ts)}`))).events.map((e) => e.action);
    check(
      ["lock", "move", "copy_ids"].every((a) => since.includes(a)) && older.slice(1).every((a) => !since.includes(a)),
      `since the lock: ${since.join(", ")}`,
    );
    const vs = (await get(G(`/runs/${g.run}/versions?after=1`))).versions.map((v) => v.number);
    check(vs.join() === "2,3", `versions after 1: ${vs.join()}`);
    return `${after.length} events after the lock, ${since.length} since it · 2 versions after v1`;
  });

  await step("API: 10,001 browser-recorded events can't push a server event out of the audit log", async () => {
    const now = Date.now() + 60_000; // newer than every server event
    const ev = (i) => ({
      update: {
        name: `${docRoot}/terms/${g.id}/audit_client/flood${i}`,
        fields: Object.fromEntries([
          ["ts", { timestampValue: new Date(now + i).toISOString() }],
          ["actor", { stringValue: "flood@example.org" }],
          ["action", { stringValue: "copy_ids" }],
          ...["runId", "versionId", "student", "course", "from", "to", "reason"].map((k) => [k, { nullValue: null }]),
          ["meta", { mapValue: { fields: { sectionKey: { stringValue: "95-891 C" } } } }],
        ]),
      },
    });
    await fsCommit(Array.from({ length: 10_001 }, (_, i) => ev(i)));
    const { events, truncated } = await audit();
    const actions = new Set(events.map((e) => e.action));
    const missing = ["term_created", "dataset_uploaded", "run_created", "lock", "move", "run_labelled"].filter((x) => !actions.has(x));
    check(!missing.length, `the flood hid ${missing.join(", ")}`);
    check(truncated === true && events.filter((e) => e.action === "copy_ids").length === 2000, "the client events are not capped, or truncation is not reported");
    return `${events.length} events · every server event listed · truncated reported`;
  });

  await step("API: Mark final re-checks the version (time conflict, missing course) → 409", async () => {
    const V = (id) => `${docRoot}/terms/${g.id}/runs/${g.run}/versions/${id}`;
    const blob = (v) => ({ bytesValue: gzipSync(Buffer.from(JSON.stringify(v))).toString("base64") });
    await fsCommit([
      { update: { name: V("legacyclash"), fields: { assignments: blob([[S, "95-703", "95-703 A", false], [S, "95-891", "95-891 A", false]]), unplaced: blob([]) } } },
      { update: { name: V("legacymissing"), fields: { assignments: blob([[S, "95-703", "95-703 A", false]]), unplaced: blob([]) } } },
    ]); // versions stored before Next refused clashes
    const fin = (v) => call("PATCH", G(`/runs/${g.run}`), { status: "final", baseVersionId: v });
    const a = await fin("legacyclash");
    const b = await fin("legacymissing");
    check(a.status === 409 && /time conflict/.test(a.body.error ?? ""), `finalize a conflicting version: ${a.status}`);
    check(b.status === 409 && /required course/.test(b.body.error ?? ""), `finalize a version missing a course: ${b.status}`);
    check((await get(G())).term.status === "open", "the term changed");
    return "409 × 2 · term still open";
  });

  await step("API: an upload still in flight when the term is archived is refused (409), changing nothing", async () => {
    const before = (await get(G())).term;
    const r = await raw(BASE + G("/datasets"), {
      method: "POST",
      headers: { authorization: `Bearer ${idToken}` },
      body: { dataset: guardDataset("00-002"), importReport: { errors: [], warnings: [] }, inputs: {} },
      during: async () => check((await call("PATCH", G(), { status: "archived" })).status === 200, "archive the guards term"),
    });
    check(r.status === 409, `the held upload got ${r.status}`);
    const after = (await get(G())).term;
    check(after.status === "archived" && after.latestDatasetId === before.latestDatasetId, "the archived term was changed");
    check((await get(G("/datasets"))).datasets.length === 1, "a dataset was stored after the archive");
    const last = (await audit()).events.find((e) => !["copy_ids", "export", "acknowledge", "mark_sent"].includes(e.action));
    check(last.action === "term_archived", `newest server event is ${last.action}`);
    return "409 · term, datasets and audit unchanged";
  });

  await step("API: emulator mode answers loopback host names only (DNS rebinding) → 421", async () => {
    const auth = { authorization: `Bearer ${idToken}` };
    const evil = { ...auth, host: "evil.example:3000" };
    const me = await raw(`${BASE}/api/me`, { headers: evil });
    const viaNext = await raw(`${BASE}/api/engine`, { method: "POST", headers: evil, body: { op: "diff", a: [], b: [] } });
    const direct = await raw("http://127.0.0.1:8000/api/engine", { method: "POST", headers: { ...auth, host: "evil.example:8000" }, body: { op: "diff", a: [], b: [] } });
    const okMe = await raw(`${BASE}/api/me`, { headers: auth });
    check(me.status === 421 && viaNext.status === 421 && direct.status === 421, `got ${me.status} / ${viaNext.status} / ${direct.status}`);
    check(okMe.status === 200, `loopback: ${okMe.status}`);
    return "/api/me, /api/engine (via Next and direct): 421";
  });

  await step("API: forged unsigned tokens and disabled users are refused by Next and the engine (401)", async () => {
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const forged = `${b64({ alg: "none", typ: "JWT" })}.${b64({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: `forged${stamp}`, user_id: `forged${stamp}`, auth_time: now, iat: now, exp: now + 3600, email: EMAIL, email_verified: true, firebase: { sign_in_provider: "google.com", identities: {} } })}.`;
    const engineAs = (t) => callAs(t, "POST", "/api/engine", { op: "diff", a: [], b: [] });
    const f1 = await callAs(forged, "GET", "/api/me");
    const f2 = await engineAs(forged);
    check(f1.status === 401 && f2.status === 401, `forged token: Next ${f1.status}, engine ${f2.status}`);
    const probe = await signInIdp(`e2e-revoke-${stamp}`, `e2e-revoke-${stamp}@example.org`, "Revoke Probe");
    const b1 = await callAs(probe.idToken, "GET", "/api/me");
    const b2 = await engineAs(probe.idToken);
    check(b1.status === 200 && b2.status === 403, `before disabling: ${b1.status} / ${b2.status}`);
    const dis = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:update`, { method: "POST", headers: owner, body: JSON.stringify({ localId: probe.localId, disableUser: true }) });
    check(dis.ok, `disable the probe: ${dis.status}`);
    const a1 = await callAs(probe.idToken, "GET", "/api/me");
    const a2 = await engineAs(probe.idToken);
    check(a1.status === 401 && a2.status === 401, `after disabling, the same token: Next ${a1.status}, engine ${a2.status}`);
    return "forged 401 × 2 · disabled 401 × 2";
  });

  await step("API: one denied sign-in record per address per day, keyed by an HMAC, written by /api/me only", async () => {
    const email = `e2e-stranger-${stamp}@example.org`;
    const key = process.env.SIGNIN_AUDIT_KEY;
    check(key, "SIGNIN_AUDIT_KEY is not set (.env.example)");
    const prefix = createHmac("sha256", key).update(email).digest("hex").slice(0, 16);
    const uids = new Set();
    for (let i = 0; i < 3; i++) {
      const s = await signInIdp(`e2e-stranger-${stamp}`, email, "Stranger"); // same Google account, new Firebase uid each time
      uids.add(s.localId);
      check((await callAs(s.idToken, "GET", "/api/me")).body.role === null, "the stranger has a role");
      check((await callAs(s.idToken, "GET", "/api/terms")).status === 403, "the stranger got past /api/terms");
      const del = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:delete?key=fake-key`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idToken: s.idToken }) });
      check(del.ok, `self-delete: ${del.status}`);
    }
    const docs = [];
    for (let token = ""; ; ) {
      const r = await (await fetch(`${fsUrl}/audit_signin?pageSize=300${token && `&pageToken=${token}`}`, { headers: owner })).json();
      docs.push(...(r.documents ?? []));
      if (!(token = r.nextPageToken)) break;
    }
    const mine = docs.filter((d) => d.name.split("/").pop().startsWith(`${prefix}_`));
    check(uids.size === 3 && mine.length === 1, `${uids.size} uids made ${mine.length} record(s)`);
    const sha = createHash("sha256").update(email).digest("hex");
    const fields = mine[0].fields;
    check(Object.keys(fields).sort().join() === "domain,ts" && !JSON.stringify(fields).includes(sha), "the record stores more than ts and domain");
    return "3 accounts → 1 record · fields ts, domain";
  });

  await step("API: Next remembers \"no access\" for a while (no read per request); an add on /access clears it", async () => {
    const email = `e2e-cache-${stamp}@example.edu`; // staff rows must be .edu addresses (the API answers 400 otherwise)
    const t = await mint(`e2e-cache-${stamp}`, email, "Cache Probe");
    check((await callAs(t, "GET", "/api/me")).body.role === null, "the probe starts with a role");
    await fsCommit([{ update: { name: `${docRoot}/access/${email}`, fields: { role: { stringValue: "editor" } } } }]); // behind the app's back
    check((await callAs(t, "GET", "/api/me")).body.role === null, "the access doc was read again on the next request");
    check((await call("POST", "/api/access", { action: "update", email, role: "editor" })).status === 200, "update on /access");
    // The update forgets the memo in the /api/access route's module instance ("this instance answers the new role at
    // once"). Under `next dev` (Turbopack) every route bundle holds its own copy of firebaseAdmin.ts, so /api/me's copy
    // is only outlived (NO_ACCESS_MS = 3 s); one shared instance flips at once. Pass within the memo window and say how
    // long it took, so a slow clear is visible on the PASS line.
    const t0 = Date.now();
    await until(async () => (await callAs(t, "GET", "/api/me")).body.role === "editor", "the new role after the update on /access (memo window is 3 s)", 6_000);
    const waited = Date.now() - t0;
    check((await call("POST", "/api/access", { action: "remove", email })).status === 200, "remove the probe");
    return `cached denial · cleared by /access ${waited < 500 ? "at once" : `after ${(waited / 1000).toFixed(1)} s (NOT at once: memo expiry; under next dev the clear stays in the /api/access bundle)`}`;
  });

  // round 9 stream A: the header Ask button and docked panel (QA D3 chip, QA U9 chips), the red brand block, the Rooms
  // item, the Help toggle and the term-name eyebrow (QA U1), the one no-sections summary on Review, and the idle
  // sign-out at 15 minutes with the warning at 13 on staff pages and on /advisor (QA S1), under Playwright's clock in
  // contexts of their own (a clock is installed for a whole context, and an idle sign-out there must not touch this tab).
  const r9OnTerm = async (path) => {
    await go(path);
    if ((await page.locator("#term-select").inputValue()) !== termId) {
      await page.locator("#term-select").selectOption(termId);
      await until(async () => (await page.locator("#term-select").inputValue()) === termId, "the e2e term on screen");
    }
  };
  await step("UI (round 9 A): the Ask button sits in the header; its panel docks on the right, non-modal, and names the run", async () => {
    await r9OnTerm("/review");
    await page.getByLabel("Search Andrew ID or name").waitFor({ timeout: 60_000 });
    const asks = page.getByRole("button", { name: "Open Ask" });
    check((await asks.count()) === 1, `${await asks.count()} Ask buttons (a floating one?)`);
    const button = page.locator(".main-bar").getByRole("button", { name: "Open Ask" });
    check((await button.textContent())?.trim() === "Ask", "the header button does not read Ask");
    await button.click();
    const drawer = page.getByRole("dialog", { name: /Ask/ });
    await drawer.waitFor();
    check(!(await page.locator("#ask-panel").evaluate((el) => el.matches(":modal"))), "the panel opened as a modal");
    check((await button.getAttribute("aria-expanded")) === "true", "the button does not say the panel is open");
    // a wide window (1440 px) makes room for the panel instead of covering the page
    const pad = await page.locator("main.main").evaluate((el) => getComputedStyle(el).paddingRight);
    check(pad === "460px", `the page did not make room for the panel (padding-right ${pad})`);
    // QA D3: the chip names the run (after Loading… at most), never "no run yet" on a term that has one
    const line = drawer.getByText(/^Run #\d+( · version \d+)? · /);
    await line.waitFor({ timeout: 30_000 });
    check((await drawer.getByText(/no run yet/).count()) === 0, "the chip says no run yet");
    const chip = (await line.textContent())?.trim();
    // QA U9: on an empty chat, 3 or 4 example chips fill the (empty) box and send nothing
    const examples = drawer.locator('[aria-label="Examples"] button');
    let chips = "chat not empty";
    if (await examples.count()) {
      const box = drawer.getByLabel(/^Ask (for a schedule change or a question|a question)$/);
      check((await box.inputValue()) === "", "the Ask box is not empty");
      const n = await examples.count();
      check(n >= 3 && n <= 4, `${n} example chips`);
      const first = ((await examples.first().textContent()) ?? "").trim();
      await examples.first().click();
      check((await box.inputValue()) === first, "the chip did not fill the box");
      check((await drawer.getByText("Thinking…").count()) === 0, "a chip sent the question");
      await box.fill("");
      chips = `${n} chips`;
    }
    // the page beside it stays usable: a click on the page leaves the panel open
    await page.locator("h1.ph-title").click();
    check(await drawer.isVisible(), "a click on the page closed the panel");
    // Esc closes it and focus goes back to the header button
    await drawer.getByRole("button", { name: "Close Ask" }).focus();
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
    check(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") === "Open Ask"), "focus did not return to the Ask button");
    check((await page.locator(".app.ask-open").count()) === 0, "the page still makes room for a closed panel");
    return `chip "${chip}" · ${chips} · non-modal, docked · Esc returns focus`;
  });

  await step("UI (round 9 A): Review shows the courses with no sections as one summary line with a details list", async () => {
    await r9OnTerm("/review");
    await page.getByLabel("Search Andrew ID or name").waitFor({ timeout: 60_000 });
    const titles = page.locator(".notice-title");
    await sleep(500);
    const all = (await titles.allTextContents()).map((x) => x.trim());
    const old = all.filter((x) => /: no sections this term$/.test(x));
    check(old.length === 0, `a warning per course is back: ${old.join(" | ")}`);
    const summary = all.filter((x) => /no sections this term \(\d+ students?\)$/.test(x));
    check(summary.length <= 1, `${summary.length} no-sections warnings`);
    if (!summary.length) return "no course without sections in this run";
    const many = summary[0].match(/^(\d+) courses have no sections this term/);
    const notice = page.locator(".notice").filter({ has: page.locator(".notice-title", { hasText: summary[0] }) });
    const details = notice.locator("details.no-section-details");
    if (many) {
      check(!(await details.evaluate((d) => d.open)), "the course list starts open with several courses");
      await details.locator("summary").click();
    }
    const items = details.locator(".no-section-list > li");
    await items.first().waitFor();
    check((await items.count()) === (many ? Number(many[1]) : 1), "the list does not hold every course");
    if (many) await details.locator("summary").click();
    return `"${summary[0]}" · ${await items.count()} course(s) listed`;
  });

  await step("UI (round 9 A): red brand block, a Rooms item, the Help toggle remembered per page, the term name as the eyebrow", async () => {
    const brand = await page.locator(".spine-brand").evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color]);
    check(brand[0] === "rgb(196, 18, 48)" && brand[1] === "rgb(255, 255, 255)", `the brand block is ${brand.join(" / ")}`);
    check((await page.locator('a.nav-item[href="/rooms"]').count()) === 1, "no Rooms item in the sidebar");
    await r9OnTerm("/grid");
    const header = page.locator("header.page-header");
    await header.waitFor();
    const { term } = await get(`/api/terms/${termId}`);
    // QA U1: the term's name only
    await until(async () => (await header.locator(".eyebrow").textContent())?.trim() === term.name, "the eyebrow to read the term name only");
    const help = header.getByRole("button", { name: "Help" });
    const lede = header.locator(".ph-lede");
    check((await help.getAttribute("aria-expanded")) === "false" && !(await lede.isVisible()), "the help is not collapsed by default");
    await help.click();
    check((await help.getAttribute("aria-expanded")) === "true" && (await lede.isVisible()), "Help did not open the help");
    check((await page.locator(".step-rail").count()) === 1, "the step rail is gone");
    // remembered for this page across a reload, and not for another page
    await page.reload();
    await page.locator("#term-select").waitFor();
    await until(async () => (await page.locator("header.page-header").getByRole("button", { name: "Help" }).getAttribute("aria-expanded")) === "true", "the open help to be remembered");
    await go("/history");
    check((await page.locator("header.page-header").getByRole("button", { name: "Help" }).getAttribute("aria-expanded")) === "false", "another page's help opened too");
    await go("/grid");
    await page.locator("header.page-header").getByRole("button", { name: "Help" }).click(); // put it back
    return `brand ${brand[0]} · Rooms item · eyebrow "${term.name}" · Help remembered on /grid only`;
  });

  /** A context of its own with Playwright's clock installed before anything loads; signs `email` in on its sign-in page. */
  const r9ClockedTab = async (email, landed) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.clock.install();
    const p = await ctx.newPage();
    p.setDefaultTimeout(30_000);
    await guardTour(p);
    await p.goto(`${BASE}/signin`);
    assertLocal(p.url());
    const [popup] = await Promise.all([p.waitForEvent("popup"), p.getByRole("button", { name: "Choose a test account" }).click()]);
    await popup.waitForLoadState();
    const known = popup.getByText(email, { exact: true });
    if (await known.count()) await known.first().click();
    else {
      await popup.click("#add-account-button");
      await popup.click("#autogen-button");
      await popup.fill("#email-input", email);
      await popup.click("#sign-in");
    }
    await p.waitForURL((u) => landed.test(u.pathname), { timeout: 60_000 });
    return { ctx, p };
  };
  const idleWarning = (p) => p.getByRole("alertdialog", { name: "Are you still there?" });

  await step("UI (round 9 A): staff idle sign-out: no warning at 12 minutes, the warning by 13 with 15 in its words; Stay signed in", async () => {
    const { ctx, p } = await r9ClockedTab(EMAIL, /^\/(?!signin)/);
    try {
      await p.locator("#term-select").waitFor();
      await p.locator(".main-bar").waitFor();
      await p.clock.fastForward("12:00");
      await sleep(1_500);
      check((await idleWarning(p).count()) === 0, "a warning before 13 minutes");
      await p.clock.fastForward("01:15");
      await idleWarning(p).waitFor({ timeout: 15_000 });
      const words = (await idleWarning(p).textContent()) ?? "";
      check(/after 15 minutes without activity in any scheduler tab/.test(words), `the warning says: ${words.slice(0, 160)}`);
      await idleWarning(p).getByRole("button", { name: "Stay signed in" }).click();
      await idleWarning(p).waitFor({ state: "hidden" });
      check(new URL(p.url()).pathname !== "/signin", "Stay signed in signed out");
      return "warning between 12:00 and 13:15 · \"after 15 minutes\" · Stay signed in keeps the tab";
    } finally {
      await ctx.close();
    }
  });

  await step("UI (round 9 A, QA S1): an advisor tab warns at 13 minutes and signs out at 15, and the sign-in page says why", async () => {
    const advisor = `e2e-idle-advisor-${stamp}@example.edu`;
    const ymd = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    const add = await call("POST", "/api/access/advisors", { action: "add", email: advisor, programs: ["BIDA"], terms: [termId], expiresYmd: ymd, access: "read", download: false });
    check(add.status === 201, `add the advisor: ${add.status} ${JSON.stringify(add.body).slice(0, 200)}`);
    const { ctx, p } = await r9ClockedTab(advisor, /^\/advisor/);
    try {
      await p.getByRole("navigation", { name: "Advisor" }).waitFor();
      await p.clock.fastForward("13:20");
      await idleWarning(p).waitFor({ timeout: 15_000 });
      const words = (await idleWarning(p).textContent()) ?? "";
      check(/after 15 minutes without activity/.test(words), `the advisor's warning says: ${words.slice(0, 160)}`);
      await p.clock.fastForward("01:50");
      await p.waitForURL((u) => u.pathname === "/signin", { timeout: 30_000 });
      await p.getByText("You were signed out after 15 minutes without activity. Sign in again to continue.").waitFor();
      return "advisor: warning at 13:20 · signed out by 15:10 · the sign-in page says \"after 15 minutes\"";
    } finally {
      await ctx.close();
      const gone = await call("POST", "/api/access/advisors", { action: "remove", email: advisor });
      check(gone.status === 200, `remove the advisor: ${gone.status}`);
    }
  });
  // end round 9 stream A

  // round 9 stream D: the Access page (QA A1, A2, A3), the access review's real permissions (QA S2), co-owners, the
  // guards on super admin changes, and History's Restore. One block, before the last step (which signs out). The
  // people are synthetic e2e-r9-* rows, removed again at the end of the block.
  const r9 = { co: `e2e-r9-co-${stamp}@example.edu`, sa: `e2e-r9-sa-${stamp}@example.edu`, viewer: `e2e-r9-viewer-${stamp}@example.edu`, advisor: `e2e-r9-adv-${stamp}@example.edu` };
  const r9Token = (who) => mint(`e2e-r9-${who}-${stamp}`, r9[who], `R9 ${who}`);
  // round 9 review: choosing co-owners asks for a sign-in at most 5 minutes old (requireFreshSignIn), and the run's
  // first owner token is older than that by this block on a slow run, so those calls sign the owner in again first
  const freshOwner = () => mint("seed-admin", EMAIL, "Team Admin");
  await step("API (round 9): two super admins and a viewer for the block; the access review says each one's real permission (QA S2)", async () => {
    for (const [email, role] of [[r9.co, "admin"], [r9.sa, "admin"], [r9.viewer, "viewer"]]) {
      const r = await call("POST", "/api/access", { action: "add", email, role, download: true });
      check(r.status === 201, `add ${role}: ${r.status} ${r.body.error ?? ""}`);
    }
    // round 10 (O1): making a row a super admin is confirmed, like adding one
    for (const email of [r9.co, r9.sa]) check((await call("POST", "/api/access", { action: "update", email, role: "superadmin", confirm: true })).status === 200, "promote to super admin (confirmed)");
    const review = await call("GET", "/api/access/review?format=json");
    check(review.status === 200, `the review: ${review.status}`);
    const row = (email) => review.body.rows.find((x) => x.email === email);
    check(row(r9.viewer)?.access === "read", `the viewer reads "${row(r9.viewer)?.access}"`);
    check(row(r9.sa)?.access === "edit" && row(EMAIL)?.kind === "owner", "the super admin edits; the owner line is there");
    check(review.body.rows.some((x) => x.access !== "edit"), "every row says it can edit");
    return `viewer read · super admin edit · ${review.body.rows.length} rows`;
  });

  await step("API (round 9): the App owner makes a co-owner; owner tools yes, handover no; /api/me says so on both checks", async () => {
    const mark = await callAs(await freshOwner(), "POST", "/api/owner/co-owners", { email: r9.co, coOwner: true });
    check(mark.status === 200 && mark.body.people.find((p) => p.email === r9.co)?.coOwner === true, `mark: ${mark.status} ${mark.body.error ?? ""}`);
    const co = await r9Token("co");
    const sa = await r9Token("sa");
    check((await callAs(co, "GET", "/api/me?lite=1")).body.coOwner === true, "lite /api/me: coOwner");
    check((await callAs(co, "GET", "/api/me")).body.coOwner === true, "full /api/me: coOwner");
    check((await callAs(sa, "GET", "/api/me?lite=1")).body.coOwner === false, "a plain super admin is no co-owner");
    check((await callAs(co, "GET", "/api/owner/system")).status === 200, "the co-owner opens System");
    const plain = await callAs(sa, "GET", "/api/owner/system");
    check(plain.status === 403 && plain.body.error === "Only the App owner or a co-owner can do this.", `a plain super admin on System: ${plain.status}`);
    const handover = await callAs(co, "POST", "/api/owner/transfer", { action: "cancel", id: "none" });
    check(handover.status === 403, `the co-owner on the transfer: ${handover.status}`);
    const choose = await callAs(co, "POST", "/api/owner/co-owners", { email: r9.sa, coOwner: true });
    check(choose.status === 403, `a co-owner choosing co-owners: ${choose.status}`);
    return "co-owner: System 200, transfer 403, choosing 403 · plain super admin: System 403";
  });

  await step("/access (round 9): the Co-owner column, and demoting a super admin asks first and is logged as confirmed", async () => {
    await go("/access");
    await page.getByRole("heading", { name: "Access", level: 1 }).waitFor();
    check((await people().getByLabel(`Co-owner: ${r9.co}`).isChecked()), "the co-owner's box is ticked");
    check(!(await people().getByLabel(`Co-owner: ${r9.sa}`).isChecked()), "the plain super admin's box is clear");
    check((await page.getByText("everything the App owner can do except handing the app over", { exact: false }).count()) > 0, "the co-owner role line");
    // without confirm the server asks (409), while the plain super admin is still there (afterwards the co-owner is the
    // last super admin row, and the answer is that refusal instead)
    const ask = await call("POST", "/api/access", { action: "update", email: r9.co, role: "admin" });
    check(ask.status === 409 && ask.body.code === "confirm_required", `demote a co-owner without confirm: ${ask.status} ${ask.body.code ?? ""}`);
    await people().getByLabel(`Role for ${r9.sa}`).selectOption("admin");
    const dlg = reasonDialog();
    await dlg.getByText(`${r9.sa} is a super admin.`, { exact: false }).waitFor();
    await dlg.getByRole("button", { name: "Make them Admin" }).click();
    await page.getByText(`${r9.sa} is now Admin.`).waitFor();
    const log = await call("GET", "/api/access");
    const entry = log.body.log.find((l) => l.email === r9.sa && l.action === "update");
    check(entry?.confirmed === true, "the Access log row records the confirm");
    return "confirm dialog → Admin · log confirmed · 409 confirm_required without it";
  });

  await step("/advisors (round 9; round 10, A1): the advisor log shows an advisor's edit in words (QA A1)", async () => {
    const t = (await get(`/api/terms/${termId}`)).term;
    // round 9 review: an advisor's edit row lives in its workspace's advisor_activity, not access_log
    await fsCommit([{ update: { name: `${docRoot}/workspaces/${t.workspaceId}/advisor_activity/e2e-r9-edit-${stamp}`, fields: {
      workspaceId: { stringValue: t.workspaceId }, ts: { timestampValue: new Date().toISOString() }, actor: { stringValue: r9.advisor },
      action: { stringValue: "advisor_edit" }, email: { stringValue: r9.advisor }, role: { stringValue: "advisor" }, previousRole: { stringValue: "advisor" },
      terms: { arrayValue: { values: [{ stringValue: termId }] } }, count: { integerValue: "2" },
    } } }]);
    // round 10 (A1): the advisor tools moved from /access to their own tab
    await go("/advisors");
    await page.reload();
    const advisorLog = page.getByRole("table", { name: "Advisor log" });
    const row = advisorLog.locator("tbody tr").filter({ hasText: r9.advisor }).first();
    await row.waitFor();
    const text = (await row.locator("td").allTextContents()).join(" | ");
    check(text.includes("Advisor edit") && text.includes("2 changes") && text.includes(termName), `advisor log row: ${text}`);
    check(!/advisor_edit/.test(text), "a raw action id on screen");
    return "Advisor edit · 2 changes · the term";
  });

  await step("/advisors (round 9; round 10, A1): Add advisor keeps the typed address and Access ends follows the picked term (QA A2, A3)", async () => {
    const form = page.getByRole("form", { name: "Add an advisor" });
    await form.getByLabel("Google account email").fill(r9.advisor);
    // the box's name carries the term's status once it isn't open, e.g. "… (final)"
    const termBox = new RegExp(`^${termName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( \\((final|archived)\\))?$`);
    await form.getByRole("checkbox", { name: termBox }).check();
    const hint = await form.locator(".field").filter({ has: page.getByLabel("Access ends") }).textContent();
    check(hint.includes(termName), `the hint names the picked term: ${hint}`);
    const end = await form.getByLabel("Access ends").inputValue();
    // round 9 review: Spring 2001 ended (May 31, 2001), so the default is today, the box's own min, never a past day
    const today = await form.getByLabel("Access ends").getAttribute("min");
    check(end === today, `Access ends for the ended Spring 2001 term is today (${today}): ${end}`);
    check(hint.includes("ended") && hint.includes("the default is today"), `the hint says the term ended: ${hint}`);
    check((await form.getByLabel("Google account email").inputValue()) === r9.advisor, "the typed address survived the pick");
    await form.getByLabel("Google account email").fill("");
    await form.getByRole("button", { name: "Add advisor" }).click();
    await form.getByText("Enter one exact email address", { exact: false }).waitFor(); // the first press answers
    return `hint names the term · end ${end} · an empty address is answered`;
  });

  await step("/history (round 9): a deleted term comes back with Restore, open as it was", async () => {
    const name = `Spring 2002 e2e restore ${stamp}`;
    const t = (await get(`/api/terms/${termId}`)).term;
    const made = await call("POST", "/api/terms", { season: "Spring", year: 2002, name, workspaceId: t.workspaceId, dataMode: "synthetic" });
    check(made.status === 201, `create: ${made.status} ${made.body.error ?? ""}`);
    const id = made.body.term.id;
    check((await call("PATCH", `/api/terms/${id}`, { status: "deleted", confirmName: name })).status === 200, "delete");
    await go("/history");
    const deleted = page.getByRole("table", { name: "Deleted terms" });
    await deleted.getByRole("button", { name: `Restore ${name}` }).click();
    const dlg = reasonDialog();
    await dlg.getByText(`${name} comes back open`, { exact: false }).waitFor();
    await dlg.getByRole("button", { name: "Restore", exact: true }).click();
    await page.getByText(`${name} is back (open).`).waitFor();
    const back = (await get(`/api/terms/${id}`)).term;
    check(back.status === "open" && back.restoredBy === EMAIL, `restored: ${back.status}`);
    check((await call("PATCH", `/api/terms/${id}`, { status: "deleted", confirmName: name })).status === 200, "tidy: delete it again");
    return "deleted → Restore → open";
  });

  await step("API (round 9): the block's people go again (the co-owner cleared first; super admins removed confirmed)", async () => {
    check((await callAs(await freshOwner(), "POST", "/api/owner/co-owners", { email: r9.co, coOwner: false })).status === 200, "clear the co-owner");
    for (const email of [r9.co, r9.sa, r9.viewer]) {
      const r = await call("POST", "/api/access", { action: "remove", email, confirm: true });
      check(r.status === 200, `remove: ${r.status} ${r.body.error ?? ""}`);
    }
    return "3 rows removed";
  });

  // round 9 wave 2 stream A: Review in plain words on the prefilled term (its first build kept the Master sheet's
  // letters as locks): no run stamp, "Version 5 · Undo · latest", the run number behind Details, the Locked filter
  // explained (QA U10, D9); and no second Undo behind an Ask change's Undo dialog (QA D11). The Ask change to undo is
  // a standing one on the head run, or one made here through the rules planner (an unlocked row moved to another
  // section); the dialog is cancelled, so nothing changes.
  await step("UI (round 9 A2): Review labels in words, Locked explained, no header Undo behind the Ask undo dialog", async () => {
    const { term } = await get(`/api/terms/${prefTermId}`);
    const runId = term.headRunId;
    const { run } = await get(`/api/terms/${prefTermId}/runs/${runId}`);
    const listed = async () => (await get(`/api/terms/${prefTermId}/runs/${runId}/versions`)).versions;
    const standingAsk = (vs) => {
      const undone = new Set(vs.map((v) => v.revertOf).filter(Boolean));
      return vs.filter((v) => v.via === "ask" && !v.revertOf && v.changes?.length && !undone.has(v.id)).at(-1) ?? null;
    };
    const editable = term.status === "open" && run.status === "draft";
    let ask = editable ? standingAsk(await listed()) : null;
    let made = "";
    if (editable && !ask) {
      const head = await get(`/api/terms/${prefTermId}/runs/${runId}/versions/${run.headVersionId}`);
      const { dataset } = await get(`/api/terms/${prefTermId}/datasets/${run.datasetId}`);
      const sections = new Map();
      for (const s of dataset.sections) sections.set(s.course, [...(sections.get(s.course) ?? []), s.section]);
      let baseId = run.headVersionId;
      for (const row of head.assignments.filter((a) => (sections.get(a[1]) ?? []).length >= 2).slice(0, 12)) {
        if (row[3]) {
          const un = await call("POST", `/api/terms/${prefTermId}/runs/${runId}/versions`, { kind: "unlock", baseVersionId: baseId, reason: "e2e: unlock for an Ask change", change: { student: row[0], course: row[1] } });
          if (un.status !== 201) continue;
          baseId = un.body.version.id;
        }
        const to = sections.get(row[1]).find((sec) => `${row[1]} ${sec}` !== row[2]);
        const request = `move ${row[0]} ${row[1]} to ${to}`;
        const planned = await call("POST", "/api/assistant/ask", { termId: prefTermId, runId, versionId: baseId, request });
        const plan = planned.body?.plan;
        if (planned.status !== 200 || plan?.rows.length !== 1) continue;
        const applyOnce = (confirm) => call("POST", `/api/terms/${prefTermId}/runs/${runId}/versions`, {
          kind: "batch", baseVersionId: plan.baseVersionId, reason: `Ask: ${request}`, actions: plan.rows.flatMap((r) => r.actions),
          ...(confirm ? { confirmOverCapacity: confirm } : {}), via: "ask", plan: { id: plan.id, request, intents: plan.intents },
        });
        let applied = await applyOnce(null);
        // policy G (2026-11-05): confirm exactly the keys the 400 named, never a bare `true`
        if (applied.status === 400 && applied.body?.code === "over_capacity" && applied.body.pushed?.length) applied = await applyOnce(applied.body.pushed);
        if (applied.status !== 201) continue;
        ask = applied.body.version;
        made = ` (made here: ${request})`;
        break;
      }
    }
    await go("/review");
    if ((await page.locator("#term-select").inputValue()) !== prefTermId) {
      await page.locator("#term-select").selectOption(prefTermId);
      await until(async () => (await page.locator("#term-select").inputValue()) === prefTermId, "the prefilled term on screen");
    }
    await page.getByLabel("Search Andrew ID or name").waitFor({ timeout: 60_000 });
    const versions = panel(/^Versions$/);
    await versions.locator("ol > li").first().waitFor({ timeout: 60_000 });
    // QA U10: no "Run #1 · Draft" stamp; versions in words; the run number only behind Details
    const stamps = await page.locator(".ph-stamps").allInnerTexts();
    check(!stamps.some((x) => /Run #|Draft/i.test(x)), `a run stamp on Review: ${stamps.join(" | ")}`);
    const first = ((await versions.locator("ol > li").first().locator("[data-kind]").innerText()) ?? "").trim();
    check(/^Version \d+ · [A-Z][a-z].*?( · (latest|viewing))?$/.test(first), `the newest version reads "${first}"`);
    check(/ · latest$/.test(first), `the newest version is not marked latest: "${first}"`);
    check(!/Run #/.test(await versions.innerText()), "a run number shows in the Versions panel before Details");
    await versions.getByRole("button", { name: "Details" }).click();
    check(new RegExp(`Run #${run.number}\\b`).test(await versions.innerText()), "Details does not show the run number");
    await versions.getByRole("button", { name: "Details" }).click();
    // QA D9: the Locked filter says what is locked, and that the first build kept letters from the Master sheet
    const locked = page.getByRole("group", { name: "Filter students" }).getByRole("button", { name: /^Locked/ });
    const lockedTitle = (await locked.getAttribute("title")) ?? "";
    check(/locked placement/.test(lockedTitle) || /No placement is locked/.test(lockedTitle), `the Locked filter's hover: "${lockedTitle}"`);
    if (run.seededFromMaster?.kept) check(/kept from the Master sheet/.test(lockedTitle), `no Master sheet in "${lockedTitle}"`);
    await locked.click();
    const line = page.locator("p.tiny.muted", { hasText: /locked placement|No placement is locked/ }).first();
    await line.waitFor();
    const lockedLine = (await line.innerText()).trim();
    await locked.click();
    // QA D11: while the Ask change's Undo asks, the header's Undo isn't there behind the dialog; Cancel brings it back
    const headerUndo = () => page.locator(".ph-actions button", { hasText: /^Undo (last change|.+'s change)$/ });
    if (!ask) return `labels "${first}" · Locked: "${lockedLine.slice(0, 80)}…" · D11 not exercised (${editable ? "no Ask change could be made" : `run ${run.status}, term ${term.status}`})`;
    await until(async () => (await versions.getByRole("button", { name: `Undo this Ask change: version ${ask.number}` }).count()) === 1, `the Undo on version ${ask.number}`, 60_000);
    check((await headerUndo().count()) === 1, "no header Undo before the dialog");
    const headBefore = (await get(`/api/terms/${prefTermId}/runs/${runId}`)).run.headVersionId;
    await versions.getByRole("button", { name: `Undo this Ask change: version ${ask.number}` }).click();
    const dlg = page.locator("dialog[open]");
    await dlg.getByRole("heading", { name: "Undo this Ask change?" }).waitFor();
    check((await dlg.innerText()).includes(`of version ${ask.number}.`), "the question does not name the version in words");
    check((await headerUndo().count()) === 0, "a second Undo button sits behind the Undo dialog");
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await dlg.waitFor({ state: "detached" }).catch(() => undefined);
    await until(async () => (await headerUndo().count()) === 1, "the header Undo back after Cancel", 10_000);
    check((await get(`/api/terms/${prefTermId}/runs/${runId}`)).run.headVersionId === headBefore, "Cancel changed the schedule");
    // round 9 review: the same from the Ask panel beside the page (2026-10-31: a typed "undo that change" offers the
    // newest Ask change with its Undo): the header's Undo is hidden behind that dialog too, and the Versions list's
    // Undo is off meanwhile; Cancel brings both back
    await page.locator(".main-bar").getByRole("button", { name: "Open Ask" }).click();
    const drawer = page.getByRole("dialog", { name: "Ask", exact: true });
    await drawer.getByLabel("Ask for a schedule change or a question").fill("undo that change");
    await drawer.getByLabel("Ask for a schedule change or a question").press("Enter");
    await drawer.getByText(/The most recent Ask change is version \d+|There is no Ask change on the working run to undo/).last().waitFor({ timeout: 30_000 });
    const fromPanel = drawer.getByRole("button", { name: `Undo: version ${ask.number}`, exact: true });
    let panelNote = "panel: a newer Ask change was offered";
    if (await fromPanel.count()) {
      await fromPanel.click();
      const confirm = page.getByRole("dialog", { name: "Undo this Ask change?" });
      await confirm.waitFor();
      check((await headerUndo().count()) === 0, "a header Undo sits behind the Undo dialog opened from the Ask panel");
      check(await versions.getByRole("button", { name: `Undo this Ask change: version ${ask.number}` }).isDisabled(), "the Versions list's Undo stays on during the Ask panel's undo");
      await confirm.getByRole("button", { name: "Cancel" }).click();
      await confirm.waitFor({ state: "detached" }).catch(() => undefined);
      await until(async () => (await headerUndo().count()) === 1, "the header Undo back after Cancel in the Ask panel", 10_000);
      check((await get(`/api/terms/${prefTermId}/runs/${runId}`)).run.headVersionId === headBefore, "Cancel in the Ask panel changed the schedule");
      panelNote = "panel: hidden too, back after Cancel";
    }
    await drawer.getByRole("button", { name: "Close Ask" }).click();
    await drawer.waitFor({ state: "hidden" });
    return `labels "${first}" · Locked: "${lockedLine.slice(0, 80)}…" · Ask undo on version ${ask.number}${made}: header Undo hidden behind the dialog, back after Cancel · ${panelNote}`;
  });
  // round 9 wave 2 stream B: Export keeps run numbers under Details and names no "Draft · Run #" (production label
  // rule); the email panel shows its subject filled in for a program instead of the raw {PROGRAM} placeholders, and
  // "Select Prepare preview to see the files" (QA U15); the rosters button names the Student Services Suite (QA U7).
  await step("UI (round 9 B): /exports: run numbers only under Details; the email subject shown filled in; 'Select Prepare preview'", async () => {
    await r9OnTerm("/exports");
    const pre = panel(PREFLIGHT);
    const details = pre.getByRole("button", { name: "Details", exact: true });
    await details.waitFor({ timeout: 120_000 });
    // the panel titles, chips and stamps this page draws (the FINAL run's notice and buttons, a shared component, aren't)
    const labels = [
      ...(await page.locator("main h2.panel-title").allInnerTexts()),
      ...(await page.locator("main .stamp, main .chip").allInnerTexts()),
    ].join(" | ");
    check(!/Run #\d|RUN #\d|Draft · Run|DRAFT · RUN/.test(labels), `a run number outside Details: ${labels.match(/[^|]*(Run #\d|RUN #\d)[^|]*/i)?.[0]}`);
    await details.click();
    check(/Run #\d+ · v\d+/.test(await pre.innerText()), "Details shows the run and version");
    const email = page.locator("#message");
    const intro = (await email.getByText(/^One message per program/).first().innerText()).replace(/\s+/g, " ");
    check(!/\{(PROGRAM|TERM|STATUS|SENDER)\}/.test(intro) && /name, the term, DRAFT or FINAL and your name filled in/.test(intro), `intro: ${intro.slice(0, 160)}`);
    const example = (await email.getByText(/^For .+ it reads:/).first().innerText()).replace(/\s+/g, " ");
    check(/^For \S+ it reads: .*Heads-up: incoming \S+ schedules for /.test(example) && !example.includes("{"), `example: ${example}`);
    const attach = email.getByText("Select Prepare preview to see the files");
    check((await attach.count()) > 0 || (await email.getByRole("button", { name: "Prepare again" }).count()) > 0, "no 'Select Prepare preview' line before a prepare");
    await page.getByRole("button", { name: "Rosters for Student Services Suite (Excel)" }).waitFor();
    return `${example.slice(0, 90)} · Details opened`;
  });
  // end round 9 wave 2 stream B
  // round 9 wave 2 stream C: the production label rule on Results, the Dashboard, Build, the Class calendar and
  // Settings (run numbers only under Details, no Draft stamp, plain words, ET times), the searchable course filter on
  // Results (QA U8), and wide Settings boxes (QA U18). Read-only: nothing is saved.
  const r9c2On = async (path, id) => {
    if (new URL(page.url()).pathname === "/signin" || !(await page.locator("#term-select").count())) await signIn(page, EMAIL);
    await page.goto(`${BASE}${path}`);
    await page.locator("#term-select").waitFor();
    if ((await page.locator("#term-select").inputValue()) !== id) await page.locator("#term-select").selectOption(id);
    await until(async () => (await page.locator("#term-select").inputValue()) === id, `the term on ${path}`);
  };
  /** The page's visible words: `hidden` Details content is not in innerText. */
  // innerText follows the CSS: figure labels, tags and stamps read in capitals (text-transform), so words are matched
  // without case where they can sit in one of those
  const r9c2Text = async () => (await page.locator("main").innerText()).replace(/\s+/g, " ");

  await step("round 9 wave 2 C: /results: 'Review results', no run stamp, the run under Details; the course filter searches titles (QA U5, U7, U8, D13)", async () => {
    await r9c2On("/results", prefTermId);
    await page.getByRole("heading", { level: 1, name: "Review results", exact: true }).waitFor({ timeout: 60_000 });
    const figures = page.locator(".figures .figure");
    await until(async () => (await figures.count()) >= 6, "the ledger figures", 60_000);
    check((await page.locator(".page-header .stamp").count()) === 0, "a stamp next to the Results title");
    const text = await r9c2Text();
    check(!/Run #\d/.test(text), "a run number shows before Details is opened");
    check(/Mini balance/i.test(text) && /units apart on average \(best is 0\)/.test(text), "the mini balance figure's words");
    check(/[\d,]+ of [\d,]+ course requests? placed/.test(text), "'N of M course requests placed'");
    const how = panel("How this schedule was made");
    await how.getByRole("button", { name: "Details" }).click();
    await until(async () => /\bRun\s+#\d+/i.test(await how.innerText()), "the run number under Details"); // "Run" and "#3" are a dt and a dd
    const cap = page.locator("section#capacity");
    const box = cap.getByRole("combobox", { name: "Course" }); // a search input with a list is a combobox
    const labels = await cap.locator("datalist option").evaluateAll((os) => os.map((o) => o.value));
    const titled = labels.find((l) => / · \S{4,}/.test(l));
    check(titled, `no course in the filter has a title: ${labels.slice(0, 3).join(", ")}`);
    const [code, title] = titled.split(" · ");
    await box.fill(titled);
    const keys = async () => cap.locator("tbody tr:not(.ruled-empty) td:first-child").allTextContents();
    await until(async () => (await keys()).length > 0 && (await keys()).every((k) => k.trim().startsWith(`${code} `)), `only ${code} after picking it`);
    const word = title.trim().split(/\s+/).find((w) => w.length >= 4) ?? title.trim();
    await box.fill(word.slice(0, 4).toLowerCase());
    await until(async () => (await keys()).some((k) => k.trim().startsWith(`${code} `)), `"${word.slice(0, 4).toLowerCase()}" finds ${code}`);
    await box.fill("");
    return `${labels.length} courses as "code · title" · "${titled}" picked, then found by "${word.slice(0, 4).toLowerCase()}"`;
  });

  await step("round 9 wave 2 C: Dashboard: 'Status', no Draft stamp, Final/Draft for previous years, plain words and ET times (QA U1, U3, U4, D5, U19)", async () => {
    await r9c2On("/", termId);
    const programs = page.getByRole("table", { name: "Programs this term" });
    await programs.waitFor({ timeout: 60_000 });
    const headers = (await programs.locator("thead th").allTextContents()).map((h) => h.trim());
    check(headers.includes("Status") && !headers.some((h) => /Run #/.test(h)), `Programs headers: ${headers.join(" | ")}`);
    check((await page.locator(".page-header .stamp").count()) === 0, "a stamp next to Term overview");
    // D5: a program with 0 students says "Not in this run", never a review status
    const rows = await programs.locator("tbody tr:not(.ruled-empty)").evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.innerText.trim())));
    const studentsAt = headers.indexOf("Students");
    const statusAt = headers.indexOf("Status");
    const empty = rows.filter((r) => r[studentsAt] === "0");
    for (const r of empty) check(/^not in this run$/i.test(r[statusAt] ?? ""), `${r[0]} has 0 students but says "${r[statusAt]}"`);
    const previous = page.getByRole("table", { name: "Previous years" });
    const words = (await previous.locator("tbody tr:not(.ruled-empty)").evaluateAll((trs) => trs.map((tr) => tr.querySelectorAll("td")[1]?.innerText.trim() ?? ""))).filter(Boolean);
    check(words.every((w) => /^(final|draft)$/i.test(w)), `Previous years: ${words.join(", ")}`);
    const activity = panel("Recent activity");
    await activity.locator("time").first().waitFor({ timeout: 60_000 });
    const times = await activity.locator("time").allTextContents();
    check(times.every((t) => / (AM|PM) ET$/.test(t.trim())), `activity times: ${times.slice(0, 3).join(", ")}`);
    const said = await activity.innerText();
    check(!/\b(edit_reverted|change_undone|change_applied|advisor_edit|ask_change|run_created)\b/.test(said) && !/Run #\d/.test(said), `the activity list has a raw event name or a run number: ${said.slice(0, 160)}`);
    return `${rows.length} programs (${empty.length} with 0 students) · ${words.length} previous year(s): ${[...new Set(words)].join("/") || "none"} · ${times.length} times in ET`;
  });

  await step("round 9 wave 2 C: /run and /grid: Build is the one word; no run number or DRAFT before Details (QA U13, U11)", async () => {
    await r9c2On("/run", prefTermId);
    await panel("Build").getByRole("button", { name: "Build schedule", exact: true }).waitFor({ timeout: 60_000 });
    const build = await r9c2Text();
    check(!/Run scheduler|Run #\d|\d+ locks? in /.test(build), "Build shows the old words, a run number or a lock count");
    await panel("Build").getByRole("button", { name: "Details" }).click();
    await until(async () => /Run #\d+/.test(await panel("Build").innerText()), "the next run's number under Details");
    await r9c2On("/grid", prefTermId);
    await page.getByRole("heading", { level: 1, name: "Class calendar", exact: true }).waitFor();
    await page.getByRole("radiogroup", { name: "View" }).waitFor({ timeout: 60_000 });
    check((await page.locator(".page-header .stamp").count()) === 0, "a run stamp on the Class calendar");
    check(!/Run #?\d|\bdraft\b/i.test(await r9c2Text()), "the Class calendar shows a run number or DRAFT");
    return "Build panel and button · run numbers under Details · calendar without RUN #1 · DRAFT";
  });

  await step("round 9 wave 2 C: /settings: the advisor address boxes fit an address; no sending account or email panel (the app sends no email, 2026-10-29)", async () => {
    await r9c2On("/settings", termId);
    await page.locator("main h2.panel-title", { hasText: "Advisor addresses" }).waitFor({ timeout: 60_000 });
    const advisorTo = page.getByLabel(/ · To \(advisors\)$/).first();
    const toWidth = (await advisorTo.count()) ? ((await advisorTo.boundingBox())?.width ?? 0) : null;
    if (toWidth !== null) check(toWidth >= 280, `an advisor To box is ${Math.round(toWidth)} px wide`);
    const titles = (await page.locator("main h2.panel-title").allInnerTexts()).join(" | ");
    check(!/Sending account|Email settings|^Email$/im.test(titles), `an email panel on /settings: ${titles}`);
    check((await page.getByLabel("Replies go to").count()) === 0 && (await page.getByRole("button", { name: "Send test" }).count()) === 0, "a reply-to box or Send test on /settings");
    return `advisor To ${toWidth === null ? "none on this term" : `${Math.round(toWidth)} px`} · no email panels`;
  });
  // end of round 9 wave 2 stream C
  // round 9 wave 2 stream E: the advisor's term page. A Read-only, download-off advisor of one program of the prefilled
  // term: Ask leads a section outside their rows with the reason (QA A13); on /advisor one line says downloads are off
  // (QA A10), the run and version numbers sit behind Details (production label rule), and the sheet's search finds a
  // student by Andrew ID (QA A11). The advisor's page in its own browser context, so tab A is left as it is.
  const r9w2e = { email: `e2e-r9w2-adv-${stamp}@example.edu`, token: "", program: "", students: [] };
  const r9w2eAs = (method, path, body) => callAs(r9w2e.token, method, path, body);
  await step("round 9 wave 2 E: API: Ask says why it can't show a section outside the advisor's rows (QA A13)", async () => {
    const { term } = await get(`/api/terms/${prefTermId}`);
    const programs = [...new Set([...(term.programs ?? []).map((p) => p.name), ...(term.programsInScope ?? [])])];
    const expiresYmd = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    // the first program with students in the prefilled term's schedule
    for (const program of programs) {
      const add = await call("POST", "/api/access/advisors", { action: "add", email: r9w2e.email, programs: [program], terms: [prefTermId], newestTermOnly: false, expiresYmd, access: "read", download: false, workspaceId: term.workspaceId });
      check(add.status === 200 || add.status === 201, `add the e2e advisor: ${add.status} ${add.body.error ?? ""}`);
      r9w2e.token ||= await mint(`e2e-r9w2-adv-${stamp}`, r9w2e.email, "R9W2 Probe");
      const v = await r9w2eAs("GET", `/api/advisor/terms/${prefTermId}`);
      check(v.status === 200, `GET the advisor term: ${v.status} ${v.body.error ?? ""}`);
      if (v.body.view?.students?.length) {
        r9w2e.program = program;
        r9w2e.students = v.body.view.students;
        break;
      }
      check((await call("POST", "/api/access/advisors", { action: "remove", email: r9w2e.email })).status === 200, "remove the e2e advisor before the next program");
      r9w2e.token = ""; // the removal signs the advisor out everywhere
      await sleep(1100);
    }
    check(r9w2e.program, "no program of the prefilled term has students in its schedule");
    const r = await r9w2eAs("POST", `/api/advisor/terms/${prefTermId}/ask`, { question: "who is in 99-999 Z?" });
    check(r.status === 200, `Ask: ${r.status} ${r.body.error ?? ""}`);
    check(r.body.answer === "99-999 Z isn't one of your students' sections this term, so I can't show it.", `the answer: ${r.body.answer}`);
    return `${r9w2e.program}: ${r9w2e.students.length} students · "${r.body.answer}"`;
  });

  await step("round 9 wave 2 E: /advisor: downloads-off line, run and version behind Details, search by Andrew ID (QA A10, A11)", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adv = await ctx.newPage();
    adv.setDefaultTimeout(30_000);
    try {
      await adv.goto(`${BASE}/signin`);
      const [popup] = await Promise.all([adv.waitForEvent("popup"), adv.getByRole("button", { name: "Choose a test account" }).click()]);
      await popup.waitForLoadState();
      assertLocal(popup.url());
      const known = popup.getByText(r9w2e.email, { exact: true });
      if (await known.count()) await known.first().click();
      else {
        await popup.click("#add-account-button");
        await popup.click("#autogen-button");
        await popup.fill("#email-input", r9w2e.email);
        await popup.click("#sign-in");
      }
      await adv.waitForURL((u) => u.pathname.startsWith("/advisor"), { timeout: 30_000 });
      await adv.goto(`${BASE}/advisor/${prefTermId}`);
      assertLocal(adv.url());
      const total = r9w2e.students.length;
      await adv.getByText(`Schedule (${total} students)`, { exact: true }).first().waitFor({ timeout: 60_000 });
      // QA A10
      await adv.getByText("Downloads are off for your access. Ask the scheduling team if you need a file.", { exact: true }).waitFor();
      check((await adv.getByRole("button", { name: "Download workbook" }).count()) === 0, "a download button for a download-off advisor");
      // production label rule: no run or version number in the header until Details opens
      const eyebrow = (await adv.locator(".page-header .eyebrow").first().innerText()).trim();
      check(!/\bRun\b|version/i.test(eyebrow), `the eyebrow: ${eyebrow}`);
      check((await adv.getByText(/^DRAFT$/).count()) === 0, "a DRAFT stamp in the header");
      const details = adv.getByRole("button", { name: "Details", exact: true });
      check((await details.getAttribute("aria-expanded")) === "false", "Details starts closed");
      check(!(await adv.getByText(/^Run \d+ · version \d+$/).isVisible()), "the run number shows before Details opens");
      await details.click();
      await adv.getByText(/^Run \d+ · version \d+$/).waitFor();
      // QA A11: search by Andrew ID, then something nobody matches, then clear
      const search = adv.getByRole("searchbox", { name: "Search the schedule by Andrew ID or name" });
      const id = r9w2e.students[0].andrewId;
      await search.fill(id);
      await adv.getByText(`Schedule (1 of ${total} students, matching “${id}”)`, { exact: true }).waitFor();
      const sheet = adv.getByRole("table", { name: "Schedule: one row per student, one column per course" });
      check((await sheet.locator("tbody tr").count()) === 1, `rows for ${id}: ${await sheet.locator("tbody tr").count()}`);
      await search.fill("zz-nobody-r9w2");
      await adv.getByText("No student's Andrew ID or name matches “zz-nobody-r9w2”.", { exact: true }).waitFor();
      await search.fill("");
      await adv.getByText(`Schedule (${total} students)`, { exact: true }).first().waitFor();
      return `downloads-off line, no download button · eyebrow "${eyebrow}" · Details opens the run · search: 1 of ${total} for ${id}, none for a stranger, all again`;
    } finally {
      await ctx.close();
      if (r9w2e.program) await call("POST", "/api/access/advisors", { action: "remove", email: r9w2e.email });
    }
  });
  // end of round 9 wave 2 stream E
  // round 9 wave 2 stream D: Start a new term's defaults (QA D6, D7), the Access page's role pills, plain log words and
  // This workspace following a removal (QA A4, A9, U17), and an advisor's invite (QA A5). One block, before the last step.
  await step("/history (round 9 wave 2): Start a new term defaults to the next term from today and never copies from a test term (QA D6, D7)", async () => {
    await go("/history");
    await page.getByRole("button", { name: "Start a new term" }).first().click();
    const dlg = reasonDialog();
    const now = new Date(); // the same rule as term-calendar.nextTermFrom: Jan–May → Summer, Jun–Jul → Fall, Aug–Dec → next Spring
    const want = now.getMonth() < 5 ? ["Summer", now.getFullYear()] : now.getMonth() < 7 ? ["Fall", now.getFullYear()] : ["Spring", now.getFullYear() + 1];
    const season = await dlg.getByLabel("Season").inputValue();
    const year = Number(await dlg.getByLabel("Year").inputValue());
    check(season === want[0] && year === want[1], `the form starts at ${season} ${year}, not ${want.join(" ")}`);
    const source = (await dlg.getByLabel("Copy programs and settings from").locator("option:checked").textContent()) ?? "";
    check(!source.includes("(test term)"), `a test term is the default copy source: ${source}`);
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await reasonDialog().waitFor({ state: "detached" });
    return `${season} ${year} · copies from "${source.trim()}"`;
  });

  await step("/access (round 9 wave 2): a staff row shows its pill and line; removing it leaves This workspace without a reload; the log in words (QA A4, A9, U17)", async () => {
    const w2 = `e2e-r9w2-staff-${stamp}@example.edu`;
    await go("/access");
    const form = page.getByRole("form", { name: "Add a staff member" });
    await form.getByLabel("Google account email").fill(w2);
    await form.getByLabel("Role").selectOption("editor");
    await form.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByText(`${w2} added as Editor.`).waitFor();
    const row = people().locator("tbody tr").filter({ hasText: w2 });
    const cell = (await row.locator("td").nth(2).textContent()) ?? "";
    check(cell.includes("Editor") && cell.includes("can't create, archive or delete terms"), `the role cell: ${cell}`);
    const members = page.getByRole("table", { name: "People in this workspace" });
    await until(async () => (await members.locator("tbody tr").filter({ hasText: w2 }).count()) === 1, "the new staff member in This workspace");
    check(((await members.locator("tbody tr").filter({ hasText: w2 }).textContent()) ?? "").includes("Editor"), "the workspace role in words");
    await people().getByRole("button", { name: `Remove ${w2}` }).click();
    await reasonDialog().getByRole("button", { name: "Remove access" }).click();
    await page.getByText(`${w2} no longer has access.`).waitFor();
    // QA A4: no reload: the list is read again after the change
    await until(async () => (await members.locator("tbody tr").filter({ hasText: w2 }).count()) === 0, "the removed person to leave This workspace");
    await page.getByText("Newest first · entries can't be edited").first().waitFor();
    const log = page.getByRole("table", { name: "Access log" }).locator("tbody tr").filter({ hasText: w2 });
    const words = (await log.allTextContents()).join(" | ");
    check(words.includes("Added as Editor") && words.includes("Removed (was Editor)") && !words.includes("→") && !/\bnone\b/.test(words), `the log: ${words.slice(0, 240)}`);
    return "pill + line · gone from This workspace without a reload · Added as Editor / Removed (was Editor)";
  });

  await step("/advisors (round 9 wave 2; round 10, A1): an advisor row copies its invite text; there is no Email invite (the app sends no email, 2026-10-29)", async () => {
    const adv = `e2e-r9w2-adv-${stamp}@example.edu`;
    const ymd = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    const add = await call("POST", "/api/access/advisors", { action: "add", email: adv, programs: ["BIDA"], terms: [termId], expiresYmd: ymd, access: "read", download: false });
    check(add.status === 201, `add the advisor: ${add.status} ${JSON.stringify(add.body).slice(0, 200)}`);
    try {
      // round 10 (A1): the advisor rows are on the Advisors tab; the reload loads the list again so the advisor added
      // through the API is on it (the nav link doesn't reload when the page is already there)
      await go("/advisors");
      await page.reload();
      await page.getByRole("button", { name: `Copy invite text for ${adv}` }).click();
      // the clipboard may be refused in a headless browser: then the page shows the text to copy by hand
      const box = page.getByLabel(`Invite text for ${adv}`, { exact: true }); // not the "Copy invite text for" button
      const copied = page.getByText(`Invite text for ${adv} copied.`, { exact: false });
      await until(async () => (await box.count()) > 0 || (await copied.count()) > 0, "the invite copied or shown");
      const text = (await box.count()) ? await box.inputValue() : await page.evaluate(() => navigator.clipboard.readText()).catch(() => "");
      if (text) {
        check(text.includes(new URL(page.url()).origin) && text.includes(`BIDA in ${termName}`) && text.includes(adv), `the invite text: ${text.slice(0, 240)}`);
      }
      // the app sends no email: Copy invite text is the only invite, and nothing on the row sends
      check((await page.getByRole("button", { name: /Email invite/ }).count()) === 0, "an Email invite button on the Advisors tab");
      return `${text ? "invite text checked" : "copied (clipboard not readable here)"} · no Email invite`;
    } finally {
      const gone = await call("POST", "/api/access/advisors", { action: "remove", email: adv });
      check(gone.status === 200, `remove the advisor: ${gone.status}`);
    }
  });
  // end round 9 wave 2 stream D

  // ---------- last: a sign-out in another tab clears this tab's files ----------
  await step("UI: sign-out in another tab forgets this tab's files; the next account starts clean", async () => {
    const tabB = await context.newPage();
    tabB.setDefaultTimeout(30_000);
    await tabB.goto(`${BASE}/`);
    await tabB.locator("#term-select").waitFor();
    await go("/upload", tabB);
    await tabB.locator("#file-students").setInputFiles(join(data, "students.csv"));
    await tabB.getByLabel("Replace the students file").waitFor();
    await page.getByRole("button", { name: "Sign out" }).click(); // tab A
    await tabB.waitForURL((u) => u.pathname === "/signin");
    await signIn(tabB, "editor@example.edu");
    await go("/upload", tabB);
    // round 11: an empty table slot sits inside the closed "Advanced" section, so the input is there but not visible
    await tabB.getByLabel("Choose the students file").waitFor({ state: "attached" });
    check((await tabB.getByLabel("Replace the students file").count()) === 0, "the previous account's students file is still loaded");
    const termBefore = await tabB.locator("#term-select").inputValue();
    await tabB.reload();
    await tabB.locator("#term-select").waitFor();
    await until(async () => (await tabB.locator("#term-select").inputValue()) === termBefore, "the same term after a reload");
    return "files cleared for the next account · a reload keeps the term";
  });

  // round 9 stream B: rooms edited in the app (autosave, admins only, applied by the next build) and the professors'
  // rosters on Export. The step before signed tab A out, so it signs in again first.
  await step("round 9: /rooms: an admin's capacity saves by itself; an editor can't change it; the next build uses the smaller limit", async () => {
    await signIn(page, EMAIL);
    const { term } = await get(`/api/terms/${prefTermId}`);
    const { dataset } = await get(`/api/terms/${prefTermId}/datasets/${term.latestDatasetId}`);
    const sec = dataset.sections.find((x) => x.room && x.capacity > 2 && !/TBA|REMOTE|ONLINE/i.test(x.room));
    check(sec, "no section of the prefilled term names a room");
    const seats = sec.capacity - 1; // below the section's limit, so the next build's limit is this number
    await page.goto(`${BASE}/rooms`);
    await page.locator("#term-select").selectOption(prefTermId);
    await until(async () => (await page.locator("#term-select").inputValue()) === prefTermId, "the prefilled term on /rooms");
    const box = page.getByLabel(`Capacity of ${sec.room}`);
    await box.waitFor({ timeout: 60_000 });
    await box.fill(String(seats));
    await page.getByRole("status").filter({ hasText: /^Saved$/ }).first().waitFor({ timeout: 30_000 });
    const saved = (await get(`/api/terms/${prefTermId}/rooms`)).roomCaps.find((c) => c.room === sec.room);
    check(saved?.seats === seats, `the edited capacity was not saved: ${JSON.stringify(saved)}`);
    const editor = await mint("e2e-editor", "editor@example.edu", "Team Editor");
    const refused = await callAs(editor, "PATCH", `/api/terms/${prefTermId}/rooms`, { room: sec.room, seats: 1 });
    check(refused.status === 403, `an editor changed a room capacity: ${refused.status}`);
    // the build's own step (build-choices.datasetWithChoices) on the real routes: the dataset it builds from
    const { pathToFileURL } = await import("node:url");
    await import(pathToFileURL(join(root, "src/lib/ts-resolve.mjs")).href);
    const { datasetWithChoices } = await import(pathToFileURL(join(root, "src/lib/build-choices.ts")).href);
    const ok = (r) => (r.status === 200 || r.status === 201 ? r.body : Promise.reject(new Error(`${r.status} ${JSON.stringify(r.body).slice(0, 120)}`)));
    const built = await datasetWithChoices(prefTermId, dataset, term.latestDatasetId, {
      getChoices: async (t) => ok(await call("GET", `/api/terms/${t}/choices`)),
      createDataset: async (t, body) => ok(await call("POST", `/api/terms/${t}/datasets`, body)),
      getRoomCaps: async (t) => ok(await call("GET", `/api/terms/${t}/rooms`)),
      getTerm: async (t) => ok(await call("GET", `/api/terms/${t}`)),
    });
    const limit = built.dataset.sections.find((x) => x.course === sec.course && x.section === sec.section)?.capacity;
    check(built.datasetId !== term.latestDatasetId && limit === seats, `the build's limit is ${limit}, expected ${seats}`);
    // clear it again: the page's "Use the sheet's number", saved by itself
    await box.locator("..").getByRole("button", { name: "Use the sheet's number" }).click();
    await until(async () => !(await get(`/api/terms/${prefTermId}/rooms`)).roomCaps.some((c) => c.room === sec.room), "the capacity to be cleared");
    return `${sec.course} ${sec.section} in its room: limit ${sec.capacity} → ${limit} on a build after the edit · editor 403 · cleared`;
  });

  await step("round 9: /exports: one section's roster and every section's (zip), with CMU emails and DEMO_ names", async () => {
    await page.goto(`${BASE}/exports`);
    await page.locator("#term-select").selectOption(termId);
    await until(async () => (await page.locator("#term-select").inputValue()) === termId, "the e2e term on /exports");
    const one = page.getByRole("button", { name: /^Download the roster of / });
    await one.waitFor({ timeout: 120_000 });
    const rosterPath = await download(one, "section_roster.xlsx", /^DEMO_.+ roster_.+\.xlsx$/);
    const zipPath = await download(page.getByRole("button", { name: "Download every section's roster for professors (zip)" }), "section_rosters.zip", /^DEMO_section_rosters_.+\.zip$/);
    const result = spawnSync(python, ["-c", `
import sys, zipfile, io, openpyxl
w = openpyxl.load_workbook(sys.argv[1])
assert w.sheetnames == ["Cover", "Section", "Roster"], w.sheetnames
rows = list(w["Roster"].iter_rows(values_only=True))
assert list(rows[0]) == ["Andrew ID", "Name", "CMU email", "Program", "Meetings", "Room", "Mini / units"], rows[0]
assert rows[1:] and all(r[2] == f"{r[0]}@andrew.cmu.edu" for r in rows[1:])
assert "SYNTHETIC DEMO DATA" in [r[0] for r in w["Cover"].iter_rows(values_only=True)]
z = zipfile.ZipFile(sys.argv[2])
names = z.namelist()
assert names and all(n.startswith("DEMO_") and n.endswith(" roster.xlsx") for n in names), names[:3]
print(f"{len(rows) - 1} students on the roster · {len(names)} rosters in the zip")
`, rosterPath, zipPath], { encoding: "utf8" });
    check(result.status === 0, `the roster files are not as expected: ${result.stderr.trim().split("\n").pop()}`);
    return result.stdout.trim();
  });
  // end of round 9 stream B
  // round 9 stream C: no build timer anywhere; Build settings, unit targets, this term's To/CC and the Settings email
  // addresses save by themselves and survive a reload; the Dashboard's "Advisor edits today" opens History's audit log
  // showing advisors only; Results' "Below unit target" figure. The step before signed tab A out: sign in again first.
  const r9cOnTerm = async (path, id) => {
    if (new URL(page.url()).pathname === "/signin" || !(await page.locator("#term-select").count())) await signIn(page, EMAIL);
    await page.goto(`${BASE}${path}`);
    await page.locator("#term-select").waitFor();
    if ((await page.locator("#term-select").inputValue()) !== id) await page.locator("#term-select").selectOption(id);
    await until(async () => (await page.locator("#term-select").inputValue()) === id, `the term on ${path}`);
  };
  const r9cSaved = (scope) => scope.getByRole("status").filter({ hasText: /^Saved$/ }).first().waitFor({ timeout: 30_000 });
  const r9cNoTimer = async () => {
    const text = await page.locator("main").innerText();
    for (const re of [/Time used/, /\d s limit/, /well under/i, /deterministic/i, /\bseed \d/]) check(!re.test(text), `the page shows ${re}`);
  };

  await step("round 9 C: /run: no timer; a priority and a unit target save by themselves and survive a reload", async () => {
    await r9cOnTerm("/run", prefTermId);
    await page.locator("#w-weightMini").waitFor({ timeout: 60_000 });
    await r9cNoTimer();
    const slider = page.locator("#w-weightMini");
    const before = Number(await slider.inputValue());
    await slider.focus();
    await page.keyboard.press(before < 10 ? "ArrowRight" : "ArrowLeft");
    const want = before < 10 ? before + 1 : before - 1;
    await r9cSaved(panel("3. Priorities"));
    check((await get(`/api/terms/${prefTermId}`)).term.settingsDefaults.weightMini === want, "the priority was not saved for the term");
    const box = panel("1. Programs to schedule").getByRole("textbox").first();
    await box.waitFor({ timeout: 60_000 });
    const program = (await panel("1. Programs to schedule").locator('label[for^="unit-target-"]').first().textContent())?.trim();
    await box.fill("36");
    await r9cSaved(panel("1. Programs to schedule"));
    check((await get(`/api/terms/${prefTermId}`)).term.unitTargets?.[program] === 36, "the unit target was not saved for the term");
    await page.reload();
    await page.locator("#w-weightMini").waitFor({ timeout: 60_000 });
    check(Number(await page.locator("#w-weightMini").inputValue()) === want, "the priority did not survive a reload");
    check((await panel("1. Programs to schedule").getByRole("textbox").first().inputValue()) === "36", "the unit target did not survive a reload");
    // Build shows a plain line while it builds, never a clock
    const run = page.getByRole("button", { name: "Build schedule" });
    await until(() => run.isEnabled(), "Build schedule to be enabled", 60_000);
    await run.click();
    let line = false;
    await until(async () => {
      line ||= (await page.getByText("Building the schedule…").count()) > 0;
      return new URL(page.url()).pathname === "/results";
    }, "the build to finish", 180_000);
    return `weightMini ${before} → ${want} · ${program} target 36 · both after a reload · ${line ? "\"Building the schedule…\" shown" : "built before the line was seen"}`;
  });

  await step("round 9 C: /results: no build time, over-max in one formatter, and Below unit target with a target set", async () => {
    await r9cOnTerm("/results", prefTermId);
    const figures = page.locator(".figures .figure");
    await until(async () => (await figures.count()) >= 6, "the ledger figures", 60_000);
    await r9cNoTimer();
    const over = (await figures.filter({ hasText: "Sections over the max" }).locator(".figure-sub").textContent())?.trim() ?? "";
    check(!/\(\+-|\(\+0\)|\+-\d/.test(over), `a negative or zero overage is listed: ${over}`);
    const below = figures.filter({ hasText: "Below unit target" });
    await below.waitFor({ timeout: 30_000 });
    const belowValue = (await below.locator(".figure-value").textContent())?.trim(); // read before leaving /results
    const run = (await panel("How this schedule was made").locator("dd").first().textContent()) ?? "";
    check(!/\d\.\d s\b/.test(run), `the run line shows a build time: ${run}`);
    // clear the target and the priority again (both save by themselves)
    await r9cOnTerm("/run", prefTermId);
    const box = panel("1. Programs to schedule").getByRole("textbox").first();
    await box.waitFor({ timeout: 60_000 });
    await box.fill("");
    await r9cSaved(panel("1. Programs to schedule"));
    await panel("3. Priorities").getByRole("button", { name: "Reset" }).click();
    await r9cSaved(panel("3. Priorities"));
    return `Below unit target ${belowValue} · over-max line "${over.slice(0, 60)}" · target and priorities reset`;
  });

  await step("round 9 C: /exports: a To typed in the message panel is kept for the term after a reload", async () => {
    await r9cOnTerm("/exports", termId);
    const to = page.getByRole("textbox", { name: / recipients$/ }).first();
    await to.waitFor({ timeout: 120_000 });
    const program = ((await to.getAttribute("aria-label")) ?? "").replace(/ recipients$/, "");
    await to.fill("e2e.advisor@example.edu");
    await r9cSaved(panel("Program files to send"));
    check((await get(`/api/terms/${termId}`)).term.programRecipients?.[program]?.to === "e2e.advisor@example.edu", "the To was not saved for the term");
    await page.reload();
    const again = page.getByRole("textbox", { name: `${program} recipients` });
    await again.waitFor({ timeout: 120_000 });
    await until(async () => (await again.inputValue()) === "e2e.advisor@example.edu", "the saved To after a reload");
    return `${program}: To kept after a reload`;
  });

  await step("round 9 C: Dashboard: Advisor edits today opens History's audit log showing advisors only", async () => {
    await r9cOnTerm("/", termId);
    // round 10 (A4): a super admin's dashboard has the one line to the Advisors tab instead of the requests card
    await page.getByRole("link", { name: /^Advisor requests: (…|\d+ waiting) · open Advisors/ }).first().waitFor({ timeout: 60_000 });
    const link = page.getByRole("link", { name: /^Advisor edits today: \d+/ });
    await link.waitFor({ timeout: 60_000 });
    const label = (await link.textContent())?.trim();
    await link.click();
    await page.waitForURL((u) => u.pathname === "/history" && u.hash === "#audit-advisors");
    const who = page.getByLabel("Show events by");
    await who.waitFor({ timeout: 60_000 });
    await until(async () => (await who.inputValue()) === "advisor", "the audit log to show advisors only");
    await r9cNoTimer();
    return `${label} · History › Who: Advisors`;
  });
  // end of round 9 stream C
  // round 9 stream E: the advisor view. A Can-edit advisor of one program of the prefilled term: a direct edit and its
  // revert write advisor_edit / advisor_revert rows to Access › Advisors (QA A1); Ask refuses an empty or 2-character
  // question before the hourly count (QA A6); and on /advisor the Units column with the below-target line and Show only
  // these, Enter-only sending, and one Apply per move (QA A7). API calls as the admin and as the advisor; the advisor's
  // page in its own browser context, so tab A is left as it is.
  const r9eEmail = `e2e-adv-${stamp}@example.edu`;
  const r9e = { token: "", program: "", move: null };
  const r9eAs = (method, path, body) => callAs(r9e.token, method, path, body);

  await step("round 9 E: API: an advisor's edit and its revert write advisor_edit / advisor_revert rows to the Access log (QA A1)", async () => {
    const { term } = await get(`/api/terms/${prefTermId}`);
    const programs = [...new Set([...(term.programs ?? []).map((p) => p.name), ...(term.programsInScope ?? [])])];
    check(programs.length > 0, "the prefilled term lists no program");
    const expiresYmd = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    // the first program the advisor can find a free, clash-free section for
    for (const program of programs) {
      const add = await call("POST", "/api/access/advisors", { action: "add", email: r9eEmail, programs: [program], terms: [prefTermId], newestTermOnly: false, expiresYmd, access: "edit", download: false, workspaceId: term.workspaceId });
      check(add.status === 200 || add.status === 201, `add the e2e advisor: ${add.status} ${add.body.error ?? ""}`);
      r9e.token ||= await mint(`e2e-adv-${stamp}`, r9eEmail, "Advisor Probe");
      check((await r9eAs("GET", "/api/me")).body.role === "advisor", "the e2e advisor is not an advisor");
      const v = await r9eAs("GET", `/api/advisor/terms/${prefTermId}`);
      check(v.status === 200, `GET the advisor term: ${v.status} ${v.body.error ?? ""}`);
      for (const [student, course, from] of (v.body.view?.assignments ?? []).slice(0, 40)) {
        const t = await r9eAs("POST", `/api/advisor/terms/${prefTermId}/targets`, { student, course });
        const to = t.body.targets?.find((x) => x.verdict === "ok" && x.course === course && x.key !== from);
        if (to) {
          r9e.program = program;
          r9e.move = { student, course, from, to: to.key, base: v.body.run.headVersionId };
          break;
        }
      }
      if (r9e.move) break;
      check((await call("POST", "/api/access/advisors", { action: "remove", email: r9eEmail })).status === 200, "remove the e2e advisor before the next program");
      // the removal signs the advisor out everywhere: the next program gets a token minted after it
      r9e.token = "";
      await sleep(1100);
    }
    check(r9e.move, "no program of the prefilled term had a free section to move a student to");
    const { student, course, to, base } = r9e.move;
    const edit = await r9eAs("POST", `/api/advisor/terms/${prefTermId}/changes`, { student, course, to, reason: "e2e: round 9 advisor edit", baseVersionId: base });
    check(edit.status === 201, `the advisor's edit: ${edit.status} ${edit.body.error ?? ""}`);
    const logOf = async (action) => (await get("/api/access/advisors")).log.filter((l) => l.email === r9eEmail && l.action === action);
    const edits = await logOf("advisor_edit");
    check(edits.length === 1 && edits[0].count === 1 && edits[0].terms?.[0] === prefTermId, `advisor_edit rows: ${JSON.stringify(edits.map((l) => [l.count, l.terms]))}`);
    const back = await r9eAs("POST", `/api/advisor/terms/${prefTermId}/changes/revert`, { versionId: edit.body.versionId });
    check(back.status === 201, `the revert: ${back.status} ${back.body.error ?? ""}`);
    check((await logOf("advisor_revert")).length === 1, "no advisor_revert row after the revert");
    return `${r9e.program}: ${course} ${r9e.move.from} → ${to} and back · Access log: advisor_edit, advisor_revert (count 1, this term)`;
  });

  await step("round 9 E: API: Ask refuses an empty or 2-character question before the hourly count; Auto sends each move once (QA A6, A7)", async () => {
    const rate = async () => {
      const r = await fetch(`${fsUrl}/ask_rate/${encodeURIComponent(r9eEmail)}`, { headers: owner });
      return r.status === 404 ? 0 : ((await r.json()).fields?.hits?.arrayValue?.values ?? []).length;
    };
    const before = await rate();
    for (const question of ["", "  ", "ab"]) {
      const r = await r9eAs("POST", `/api/advisor/terms/${prefTermId}/ask`, { question });
      check(r.status === 400 && /^Type a question/.test(r.body.error ?? ""), `${JSON.stringify(question)}: ${r.status} ${r.body.error ?? ""}`);
    }
    check((await rate()) === before, "a refused question counted against the hourly limit");
    const { student, course, to } = r9e.move;
    const auto = await r9eAs("POST", `/api/advisor/terms/${prefTermId}/ask`, { question: `move ${student} ${course} to ${to.slice(course.length + 1)}`, auto: true });
    check(auto.status === 200, `Ask Auto: ${auto.status} ${auto.body.error ?? ""}`);
    const keys = (auto.body.proposals ?? []).map((p) => [p.student, p.course, p.from, p.to].join("|"));
    check(keys.length >= 1 && new Set(keys).size === keys.length, `proposals: ${keys.length}, distinct ${new Set(keys).size}`);
    check((await rate()) === before + 1, "a real question did not count once");
    return `"", "  " and "ab" → 400, the count unchanged · Auto: ${keys.length} proposal(s), each move once`;
  });

  await step("round 9 E: /advisor: Units column and Show only these; Enter sends, Tab doesn't; one Apply per move (QA A6, A7)", async () => {
    // a unit target nobody reaches, so the below-target line must show (Build's program list saves the same field).
    // Round 9 (review): the advisor view counts with the targets its run was built with (Build writes the term's into
    // the run's dataset), so a run is saved with it: the head version's rows again, on a derived dataset carrying 400
    const target = await call("PATCH", `/api/terms/${prefTermId}`, { unitTargets: { [r9e.program]: 400 } });
    if (target.status === 200) {
      const { term } = await get(`/api/terms/${prefTermId}`);
      const { run } = await get(`/api/terms/${prefTermId}/runs/${term.headRunId}`);
      const v = await get(`/api/terms/${prefTermId}/runs/${run.id}/versions/${run.headVersionId}`);
      const { dataset } = await get(`/api/terms/${prefTermId}/datasets/${run.datasetId}`);
      const withTarget = { ...dataset, programs: dataset.programs.map((p) => (p.name === r9e.program ? { ...p, coreUnitTarget: 400 } : p)) };
      const d = await call("POST", `/api/terms/${prefTermId}/datasets`, { dataset: withTarget, importReport: { errors: [], warnings: [] }, inputs: {}, derived: true, baseDatasetId: term.latestDatasetId });
      check(d.status === 201 || d.status === 200, `the dataset with the target: ${d.status} ${JSON.stringify(d.body).slice(0, 160)}`);
      const built = await call("POST", `/api/terms/${prefTermId}/runs`, {
        kind: "engine", datasetId: d.body.datasetId, settings: run.settings, programs: run.programs, baseRunId: run.id,
        source: { runId: run.id, versionId: run.headVersionId }, assignments: v.assignments, unplaced: v.unplaced, summary: run.summary, warnings: [],
      });
      check(built.status === 201, `the run with the target: ${built.status} ${JSON.stringify(built.body).slice(0, 160)}`);
    }
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adv = await ctx.newPage();
    adv.setDefaultTimeout(30_000);
    try {
      await adv.goto(`${BASE}/signin`);
      const [popup] = await Promise.all([adv.waitForEvent("popup"), adv.getByRole("button", { name: "Choose a test account" }).click()]);
      await popup.waitForLoadState();
      assertLocal(popup.url());
      const known = popup.getByText(r9eEmail, { exact: true });
      if (await known.count()) await known.first().click();
      else {
        await popup.click("#add-account-button");
        await popup.click("#autogen-button");
        await popup.fill("#email-input", r9eEmail);
        await popup.click("#sign-in");
      }
      await adv.waitForURL((u) => u.pathname.startsWith("/advisor"), { timeout: 30_000 });
      await adv.goto(`${BASE}/advisor/${prefTermId}`);
      assertLocal(adv.url());
      await adv.getByText(/^Schedule \(\d+/).first().waitFor({ timeout: 60_000 });
      const units = adv.getByRole("columnheader", { name: /^Units/ });
      check((await units.count()) === 1, "no Units column on the advisor's sheet");
      let filter = "no target set (PATCH unitTargets not accepted)";
      if (target.status === 200) {
        await adv.getByText(/students? below the unit target/).first().waitFor({ timeout: 30_000 });
        const only = adv.getByRole("button", { name: "Show only these" });
        await only.click();
        await adv.getByRole("button", { name: "Show all students" }).waitFor();
        await adv.getByText(/below the unit target\)$/).first().waitFor();
        check((await adv.getByText("Below target by", { exact: false }).count()) > 0, "no Below target chip");
        await adv.getByRole("button", { name: "Show all students" }).click();
        filter = "below-target line · Show only these and back";
      }
      // QA A6: Tab and a too-short Enter send nothing; Enter sends a real question once
      const asks = [];
      adv.on("request", (r) => r.method() === "POST" && /\/api\/advisor\/terms\/[^/]+\/ask$/.test(new URL(r.url()).pathname) && asks.push(r.url()));
      const box = adv.getByLabel("Question", { exact: true });
      await box.fill("ab");
      await box.press("Tab");
      await box.focus();
      await box.press("Enter");
      await adv.getByText("Type a question of at least 3 characters.").waitFor();
      check(asks.length === 0, `${asks.length} question(s) sent for Tab or a 2-character Enter`);
      await box.fill("summary");
      await box.press("Enter");
      await adv.locator("p.small.strong", { hasText: /^summary$/ }).first().waitFor({ timeout: 60_000 });
      check(asks.length === 1, `${asks.length} questions sent for one Enter`);
      // QA A7: the same move asked twice; once one Apply succeeds, the other is off until Undo
      const { student, course, to } = r9e.move;
      await adv.getByLabel("Auto: propose changes (you apply each one)").check();
      const q = `move ${student} ${course} to ${to.slice(course.length + 1)}`;
      for (let i = 0; i < 2; i++) {
        await box.fill(q);
        await box.press("Enter");
        await until(async () => (await adv.getByRole("button", { name: `Apply: ${student} ${course} to ${to}` }).count()) === i + 1, `Apply buttons after ask ${i + 1}`, 60_000);
      }
      const applies = adv.getByRole("button", { name: `Apply: ${student} ${course} to ${to}` });
      await applies.first().click();
      await adv.getByText(/Applied \(version \d+\)/).first().waitFor({ timeout: 60_000 });
      await until(async () => (await applies.count()) === 1 && (await applies.first().isDisabled()), "the other Apply to turn off");
      await adv.getByText(/Already applied \(version \d+\)\./).first().waitFor();
      await adv.getByRole("list", { name: "Proposed changes" }).getByRole("button", { name: "Undo" }).first().click();
      await until(async () => (await applies.count()) === 1 && (await applies.first().isEnabled()), "the other Apply to turn back on after Undo");
      return `Units column · ${filter} · Tab and "ab" sent nothing, Enter sent once · the same move's second Apply off after Apply, on after Undo`;
    } finally {
      await ctx.close();
      if (target.status === 200) await call("PATCH", `/api/terms/${prefTermId}`, { unitTargets: { [r9e.program]: null } });
      if (r9e.move) await call("POST", "/api/access/advisors", { action: "remove", email: r9eEmail });
    }
  });
  // end of round 9 stream E
  // round 10 stream L: Stop on Build and on Ask. The engine's schedule op (and Ask's request) is held in the browser
  // with a route, Stop is pressed while it is out, and the route then drops it, so the server never sees it: the toast
  // says no run was saved, the run count is unchanged, no build email is asked for, and Ask puts the question back.
  // Its own browser context, signed in as the admin (the steps before signed tab A out).
  const r10lStopped = "Stopped. No run was saved.";
  /** A context whose `pathname` POSTs (an engine op `op`, when given) are held until `release()`, then dropped. */
  async function r10lHeld(pathname, op = null) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage();
    p.setDefaultTimeout(30_000);
    const held = [];
    await ctx.route(`**${pathname}`, async (route) => {
      const body = route.request().method() === "POST" ? route.request().postDataJSON() : null;
      if (!body || (op && body.op !== op)) return route.continue();
      await new Promise((release) => held.push(release));
      await route.abort().catch(() => undefined); // the page stopped it already: nothing reaches the server
    });
    await signIn(p, EMAIL);
    return { ctx, p, held, release: () => held.splice(0).forEach((r) => r()) };
  }
  const r10lRuns = async () => (await get(`/api/terms/${prefTermId}/runs`)).runs.length;
  const r10lOnTerm = async (p, path) => {
    await p.goto(`${BASE}${path}`);
    assertLocal(p.url());
    await p.locator("#term-select").waitFor();
    await p.locator("#term-select").selectOption(prefTermId);
    await until(async () => (await p.locator("#term-select").inputValue()) === prefTermId, "the prefilled term on screen");
  };

  await step("round 10 L: Stop on Build (Upload and Run): the engine call held, Stop → \"Stopped. No run was saved.\", no run, no build email", async () => {
    check((await get(`/api/terms/${prefTermId}`)).term.status === "open", "the prefilled term is not open");
    const before = await r10lRuns();
    const w = await r10lHeld("/api/engine", "schedule");
    try {
      // Upload: Build schedule from the dataset on file (buildAndSaveRun; BuildStatus offers Stop while it builds)
      await r10lOnTerm(w.p, "/upload");
      const build = w.p.getByRole("button", { name: "Build schedule" }).first();
      await until(() => build.isEnabled(), "Upload's Build schedule to be enabled", 60_000);
      await build.click();
      await until(async () => w.held.length === 1, "the schedule op to go out", 60_000);
      const stop = w.p.getByRole("button", { name: "Stop", exact: true });
      await stop.waitFor();
      await stop.click();
      await w.p.locator(".toasts").getByText(r10lStopped, { exact: true }).waitFor({ timeout: 30_000 });
      await until(async () => (await stop.count()) === 0, "Stop to go once the build stopped");
      check((await w.p.locator("#build-problem").count()) === 0, "Upload shows a stop as an error");
      check(new URL(w.p.url()).pathname === "/upload", "Upload moved on after Stop");
      w.release();
      // Run: its own build path, Stop until the engine answers
      await r10lOnTerm(w.p, "/run");
      const run = w.p.getByRole("button", { name: "Build schedule" });
      await until(() => run.isEnabled(), "Run's Build schedule to be enabled", 60_000);
      await run.click();
      await until(async () => w.held.length === 1, "the Run page's schedule op to go out", 60_000);
      const stop2 = w.p.getByRole("button", { name: "Stop", exact: true });
      await stop2.click();
      await w.p.locator(".toasts").getByText(r10lStopped, { exact: true }).first().waitFor({ timeout: 30_000 });
      await until(async () => (await w.p.getByText("Building the schedule…").count()) === 0, "the Run page back to idle");
      check((await w.p.getByText("Build failed").count()) === 0, "a stop read as a failed build");
      w.release();
      await sleep(1500);
      const after = await r10lRuns();
      check(after === before, `runs ${before} → ${after}: a stopped build saved a run`);
      return `Upload and Run: Stop while the engine worked · "${r10lStopped}" · runs still ${after} · no build email`;
    } finally {
      w.release();
      await w.ctx.close();
    }
  });

  // round 10 integration: the Dashboard's one-click Build (a term with a dataset and no run yet), its own term so the
  // prefilled term's runs don't hide the button; archived afterwards
  await step("round 10 L: Stop on Build (Dashboard): a term with its files and no run, Stop → no run, no build email", async () => {
    const t = await call("POST", "/api/terms", { season: "Spring", year: 2002, name: `Spring 2002 e2e stop ${stamp}`, dataMode: "synthetic" });
    check(t.status === 201, `create the Stop term: ${t.status} ${JSON.stringify(t.body).slice(0, 160)}`);
    const id = t.body.term.id;
    const w = await r10lHeld("/api/engine", "schedule");
    try {
      const d = await call("POST", `/api/terms/${id}/datasets`, { dataset: guardDataset("00-001"), importReport: { errors: [], warnings: [] }, inputs: {} });
      check(d.status === 201, `upload: ${d.status}`);
      await w.p.goto(`${BASE}/`);
      assertLocal(w.p.url());
      await w.p.locator("#term-select").waitFor();
      await w.p.locator("#term-select").selectOption(id);
      const build = w.p.getByRole("button", { name: "Build schedule", exact: true });
      await until(() => build.isEnabled(), "the Dashboard's Build schedule to be enabled", 60_000);
      await build.click();
      await until(async () => w.held.length === 1, "the Dashboard's schedule op to go out", 60_000);
      const stop = w.p.getByRole("button", { name: "Stop", exact: true });
      await stop.click();
      await w.p.locator(".toasts").getByText(r10lStopped, { exact: true }).waitFor({ timeout: 30_000 });
      await until(async () => (await stop.count()) === 0, "Stop to go once the build stopped");
      check(new URL(w.p.url()).pathname === "/", "the Dashboard moved on after Stop");
      await build.waitFor(); // back to its Build schedule, no error line
      w.release();
      await sleep(1500);
      const runs = (await get(`/api/terms/${id}/runs`)).runs.length;
      check(runs === 0, `${runs} run(s) after a stopped Dashboard build`);
      return `Dashboard: Stop while the engine worked · "${r10lStopped}" · no run · no build email`;
    } finally {
      w.release();
      await w.ctx.close();
      await call("PATCH", `/api/terms/${id}`, { status: "archived" }).catch(() => undefined);
    }
  });

  await step("round 10 L: Stop on Ask: the question held, Stop → the chat says it stopped and the question is back in the box", async () => {
    const w = await r10lHeld("/api/assistant/ask");
    try {
      await r10lOnTerm(w.p, "/review");
      await w.p.locator(".main-bar").getByRole("button", { name: "Open Ask" }).click();
      const drawer = w.p.getByRole("dialog", { name: "Ask", exact: true });
      const box = drawer.getByRole("textbox", { name: /^Ask (for a schedule change or a question|a question)$/ });
      await box.fill("summary");
      await box.press("Enter");
      await until(async () => w.held.length === 1, "the question to go out", 30_000);
      check((await drawer.getByRole("button", { name: "Ask", exact: true }).count()) === 0, "Ask stays beside Stop");
      await drawer.getByRole("button", { name: "Stop", exact: true }).click();
      await drawer.getByText("Stopped. Nothing was changed; your question is back in the box.", { exact: true }).waitFor({ timeout: 30_000 });
      await until(async () => (await box.inputValue()) === "summary", "the question back in the box");
      await drawer.getByRole("button", { name: "Ask", exact: true }).waitFor();
      check((await drawer.getByRole("button", { name: "Stop", exact: true }).count()) === 0, "Stop stays after it stopped");
      // round 10 (integration): the click that stopped it sent nothing more (it used to land on the submit Ask)
      await sleep(1000);
      check(w.held.length === 1, `${w.held.length} questions went out; Stop sent it again`);
      w.release();
      await drawer.getByRole("button", { name: "Close Ask" }).click();
      return "Stop took Ask's place while the question was out · the chat says it stopped · \"summary\" back in the box";
    } finally {
      w.release();
      await w.ctx.close();
    }
  });
  // end of round 10 stream L

  // round 10 stream K: kept settings. A new term copied from the prefilled term takes its unit targets, its To/CC and
  // (ticked) its section maxes, and Build says where the targets came from until one is changed; a section's max set
  // on Rooms › Sections saves by itself, is the next build's limit, and stays when the files are uploaded again; a
  // saved room capacity the room sheet disagrees with is named after Convert, and the admin's "Use the sheet's 63"
  // clears it. Its own browser context and sign-in (the steps before signed tab A out); the prefilled term's settings
  // are put back in the finally.
  const r10k = { ctx: null, page: null, termId: "", name: `Spring 2004 e2e kept ${stamp}`, dataset: null, program: "", srcKey: "", srcMax: null, target: null, recipients: null, roomSet: false };
  const r10kRoom = (r) => String(r ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const r10kOnTerm = async (path) => {
    const kp = r10k.page;
    await kp.goto(`${BASE}${path}`);
    assertLocal(kp.url());
    await kp.locator("#term-select").waitFor();
    await kp.locator("#term-select").selectOption(r10k.termId);
    await until(async () => (await kp.locator("#term-select").inputValue()) === r10k.termId, `the kept-settings term on ${path}`);
  };
  /** The build's own step (build-choices.datasetWithChoices) on the real routes, as in round 9 stream B. */
  const r10kBuild = async (dataset, datasetId) => {
    const { pathToFileURL } = await import("node:url");
    await import(pathToFileURL(join(root, "src/lib/ts-resolve.mjs")).href);
    const { datasetWithChoices } = await import(pathToFileURL(join(root, "src/lib/build-choices.ts")).href);
    const ok = (r) => (r.status === 200 || r.status === 201 ? r.body : Promise.reject(new Error(`${r.status} ${JSON.stringify(r.body).slice(0, 120)}`)));
    return datasetWithChoices(r10k.termId, dataset, datasetId, {
      getChoices: async (t) => ok(await call("GET", `/api/terms/${t}/choices`)),
      createDataset: async (t, body) => ok(await call("POST", `/api/terms/${t}/datasets`, body)),
      getRoomCaps: async (t) => ok(await call("GET", `/api/terms/${t}/rooms`)),
      getTerm: async (t) => ok(await call("GET", `/api/terms/${t}`)),
    });
  };
  try {
    await step("round 10 (K3): a new term copied from the prefilled one takes its unit targets, To/CC and (ticked) section maxes; Build says so until one changes", async () => {
      const { term: pref } = await get(`/api/terms/${prefTermId}`);
      const { dataset } = await get(`/api/terms/${prefTermId}/datasets/${pref.latestDatasetId}`);
      r10k.dataset = dataset;
      r10k.program = dataset.programs[0].name;
      r10k.target = pref.unitTargets?.[r10k.program] ?? null;
      r10k.recipients = pref.programRecipients?.[r10k.program] ?? null;
      const set = await call("PATCH", `/api/terms/${prefTermId}`, { unitTargets: { [r10k.program]: 30 }, programRecipients: { [r10k.program]: { to: "advisor.kept@example.edu", cc: "" } } });
      check(set.status === 200, `the prefilled term's settings: ${set.status} ${JSON.stringify(set.body).slice(0, 160)}`);
      const src = dataset.sections.find((x) => x.capacity > 3);
      check(src, "no section of the prefilled term has a limit above 3");
      r10k.srcKey = `${src.course} ${src.section}`;
      r10k.srcMax = (await get(`/api/terms/${prefTermId}/rooms`)).sectionMax?.[r10k.srcKey]?.max ?? null;
      const max = await call("PATCH", `/api/terms/${prefTermId}/rooms`, { section: r10k.srcKey, max: 3 });
      check(max.status === 200, `the prefilled term's section max: ${max.status} ${JSON.stringify(max.body).slice(0, 160)}`);

      r10k.ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const kp = (r10k.page = await r10k.ctx.newPage());
      kp.setDefaultTimeout(30_000);
      await signIn(kp, EMAIL);
      await kp.goto(`${BASE}/history`);
      await kp.getByRole("button", { name: "Start a new term" }).first().click();
      const dlg = kp.locator("dialog[open]");
      await dlg.getByLabel("Season").selectOption("Spring");
      await dlg.getByLabel("Year").fill("2004");
      await dlg.getByLabel("Name", { exact: true }).fill(r10k.name);
      await dlg.getByLabel("Data mode").selectOption("synthetic");
      // with more than one workspace the form asks which (round 10 review): the prefilled term's, whose terms it copies
      const ws = dlg.getByLabel("Workspace", { exact: true });
      if (await ws.count()) await ws.selectOption(pref.workspaceId);
      await dlg.getByLabel("Copy programs and settings from").selectOption(prefTermId);
      await dlg.getByLabel("Also copy the section maxes set on the Rooms page").check();
      await dlg.getByRole("button", { name: "Create term and open Upload" }).click();
      await kp.waitForURL("**/upload", { timeout: 60_000 });
      r10k.termId = (await get("/api/terms")).terms.find((t) => t.name === r10k.name)?.id ?? "";
      check(r10k.termId, "the new term is missing from /api/terms");
      const { term } = await get(`/api/terms/${r10k.termId}`);
      check(term.unitTargets?.[r10k.program] === 30, `unit targets not copied: ${JSON.stringify(term.unitTargets)}`);
      check(term.programRecipients?.[r10k.program]?.to === "advisor.kept@example.edu", "the To/CC were not copied");
      check(term.sectionMax?.[r10k.srcKey]?.max === 3, `the ticked section maxes were not copied: ${JSON.stringify(term.sectionMax)}`);
      const fields = term.copiedFrom?.fields ?? [];
      check(term.copiedFrom?.termId === prefTermId && ["unitTargets", "programRecipients", "sectionMax"].every((f) => fields.includes(f)), `copiedFrom: ${JSON.stringify(term.copiedFrom)}`);
      // the files, so Build shows the unit targets
      const up = await call("POST", `/api/terms/${r10k.termId}/datasets`, { dataset, importReport: { errors: [], warnings: [] }, inputs: {} });
      check(up.status === 201 || up.status === 200, `upload: ${up.status} ${JSON.stringify(up.body).slice(0, 160)}`);
      await r10kOnTerm("/run");
      const note = kp.getByText(`Copied from ${prefName} when this term was started.`, { exact: true });
      await note.waitFor({ timeout: 60_000 });
      // a changed target: the note goes, on screen and on the term
      await kp.locator(`[id="unit-target-${r10k.program}"]`).fill("31");
      await note.waitFor({ state: "detached", timeout: 30_000 });
      await until(async () => !((await get(`/api/terms/${r10k.termId}`)).term.copiedFrom?.fields ?? []).includes("unitTargets"), "the copied mark to go from the unit targets");
      return `copied ${fields.join(", ")} from "${prefName}" · Build said so until a target changed`;
    });

    await step("round 10 (K4): /rooms › Sections: an admin's max saves by itself, is the next build's limit, and stays after a re-upload; an editor can't set one", async () => {
      const kp = r10k.page;
      const { roomCaps } = await get(`/api/terms/${r10k.termId}/rooms`);
      const seatsOf = (x) => roomCaps.find((c) => r10kRoom(c.room) === r10kRoom(x.room))?.seats ?? (x.roomCapacity || Infinity);
      const sec = r10k.dataset.sections.find((x) => x.capacity > 2 && `${x.course} ${x.section}` !== r10k.srcKey && seatsOf(x) > 1);
      check(sec, "no section to set a max on");
      const key = `${sec.course} ${sec.section}`;
      const want = Math.max(1, Math.min(20, sec.capacity - 1, seatsOf(sec)));
      // round 11: Rooms › Sections opens on "Needs a look"; a section with nothing to look at is under "All sections",
      // in its course's collapsible group, the way a person finds it (Show, then the search box, then the group)
      const showSection = async () => {
        const show = kp.getByLabel("Show", { exact: true });
        await show.waitFor({ timeout: 60_000 });
        await show.selectOption("all");
        await kp.getByLabel("Find a course or section").fill(key);
        // a closed group's table is not in the accessibility tree: find the group by its summary's course number
        const group = kp.locator("details").filter({ has: kp.locator("summary > strong", { hasText: new RegExp(`^${sec.course}$`) }) });
        if (!(await group.evaluate((d) => d.open))) await group.locator("summary").click();
        const field = kp.getByLabel(`Max enrollment of ${key}`, { exact: true });
        await field.waitFor({ timeout: 60_000 });
        return field;
      };
      await r10kOnTerm("/rooms");
      const box = await showSection();
      await box.fill(String(want));
      await until(async () => (await get(`/api/terms/${r10k.termId}/rooms`)).sectionMax?.[key]?.max === want, `${key}'s max to be saved`);
      const limitOf = (ds) => ds.sections.find((x) => x.course === sec.course && x.section === sec.section)?.capacity;
      const { term } = await get(`/api/terms/${r10k.termId}`);
      const built = await r10kBuild(r10k.dataset, term.latestDatasetId);
      check(built.datasetId !== term.latestDatasetId && limitOf(built.dataset) === want, `the build's limit is ${limitOf(built.dataset)}, expected ${want}`);
      // the files again (one title changed, so it is a new upload): the max stays, on the term and on the page
      const again = structuredClone(r10k.dataset);
      again.sections[0] = { ...again.sections[0], title: `${again.sections[0].title} (again)` };
      const up = await call("POST", `/api/terms/${r10k.termId}/datasets`, { dataset: again, importReport: { errors: [], warnings: [] }, inputs: {} });
      check(up.status === 201, `re-upload: ${up.status} ${JSON.stringify(up.body).slice(0, 160)}`);
      check((await get(`/api/terms/${r10k.termId}/rooms`)).sectionMax?.[key]?.max === want, "the re-upload dropped the section's max");
      const rebuilt = await r10kBuild(again, up.body.datasetId);
      check(limitOf(rebuilt.dataset) === want, `after the re-upload the build's limit is ${limitOf(rebuilt.dataset)}, expected ${want}`);
      await r10kOnTerm("/rooms"); // a fresh load of the page, on the new upload
      check((await (await showSection()).inputValue()) === String(want), "the page lost the max after the re-upload");
      const editor = await mint("e2e-editor", "editor@example.edu", "Team Editor");
      const refused = await callAs(editor, "PATCH", `/api/terms/${r10k.termId}/rooms`, { section: key, max: 1 });
      check(refused.status === 403, `an editor set a section's max: ${refused.status}`);
      return `${key}: limit ${sec.capacity} → ${want} on a build after the edit and after a re-upload · editor 403`;
    });

    await step("round 10 (K2): /upload: Convert names a saved room capacity the room sheet disagrees with; the admin's \"Use the sheet's 63\" clears it", async () => {
      const kp = r10k.page;
      const saved = await call("PATCH", `/api/terms/${r10k.termId}/rooms`, { room: "HBH 1002", seats: 45 });
      check(saved.status === 200, `saving HBH 1002: ${saved.status}`);
      r10k.roomSet = true;
      await r10kOnTerm("/upload");
      await kp.getByRole("button", { name: "Load fake demo workbooks" }).click();
      await kp.getByText(/Fake demo files only/).waitFor();
      await kp.getByRole("button", { name: "Convert only" }).click();
      await kp.getByText("HBH 1002: the room sheet says 63, your saved capacity is 45; kept 45.", { exact: true }).waitFor({ timeout: 120_000 });
      await kp.getByRole("button", { name: "Use the sheet's 63", exact: true }).click();
      await kp.getByText("HBH 1002: the saved capacity is cleared; the next build uses the room sheet's 63 seats.", { exact: true }).waitFor();
      const { roomCaps } = await get(`/api/terms/${r10k.termId}/rooms`);
      check(!roomCaps.some((c) => r10kRoom(c.room) === "HBH1002"), "HBH 1002's saved capacity is still there");
      r10k.roomSet = false;
      return "HBH 1002: sheet 63, saved 45 → notice → cleared from it";
    });
  } finally {
    await r10k.ctx?.close();
    // the prefilled term as it was (later blocks use it), and the workspace's room capacity
    if (r10k.program) await call("PATCH", `/api/terms/${prefTermId}`, { unitTargets: { [r10k.program]: r10k.target }, programRecipients: { [r10k.program]: r10k.recipients } });
    if (r10k.srcKey) await call("PATCH", `/api/terms/${prefTermId}/rooms`, { section: r10k.srcKey, max: r10k.srcMax });
    if (r10k.roomSet && r10k.termId) await call("PATCH", `/api/terms/${r10k.termId}/rooms`, { room: "HBH 1002", seats: null });
    // round 10 (integration): the kept-settings term archived, so runs against the same emulator don't pile up open
    // Spring 2004 terms (each run's name carries its stamp)
    if (r10k.termId) await call("PATCH", `/api/terms/${r10k.termId}`, { status: "archived" }).catch(() => undefined);
  }
  // end of round 10 stream K
  // round 10 stream V: versions like git. A term of its own made through the API (Run #1: v1 the build, v2 one move),
  // then, in a browser context of its own signed in as the admin (the step before the last signed tab A out): History's
  // Changes on v2 and its download, Open v1 read only and its files stamped and filed as v1, a new draft from v1, the
  // Version log tab with its CSV, and the change-log workbook's five sheets.
  const r10v = { id: "", name: `Spring 2002 e2e versions ${stamp}`, run: "", v1: "", v2: "", ctx: null, page: null };
  const r10vOn = async (path) => {
    const p = r10v.page;
    if (!p) throw new Error("the round 10 V tab is not open");
    if (new URL(p.url()).pathname !== path) await go(path, p);
    if ((await p.locator("#term-select").inputValue()) !== r10v.id) await p.locator("#term-select").selectOption(r10v.id);
    await until(async () => (await p.locator("#term-select").inputValue()) === r10v.id, `the versions term on ${path}`);
    return p;
  };
  const r10vDownload = async (button, expect) => {
    const [dl] = await Promise.all([r10v.page.waitForEvent("download", { timeout: 60_000 }), button.click()]);
    check(expect.test(dl.suggestedFilename()), `downloaded "${dl.suggestedFilename()}", expected ${expect}`);
    const path = join(work, `r10v-${dl.suggestedFilename()}`);
    await dl.saveAs(path);
    return path;
  };
  const r10vVersions = async (p) => {
    const open = p.getByRole("button", { name: /^Versions \(\d+\)$/ }).first();
    if ((await open.getAttribute("aria-expanded")) !== "true") await open.click();
    await p.getByRole("table", { name: "Versions of Run #1" }).waitFor();
  };

  // round 10 (integration): the tab closed and the term archived whatever happens in the steps, so a failed step leaks
  // no browser context and runs against the same emulator don't pile up open Spring 2002 terms
  try {
    await step("round 10 V: API: a term of its own, Run #1 built (v1) and one move (v2); a browser tab of its own, signed in", async () => {
      const t = await call("POST", "/api/terms", { season: "Spring", year: 2002, name: r10v.name, dataMode: "synthetic" });
      check(t.status === 201, `create the versions term: ${t.status} ${JSON.stringify(t.body).slice(0, 160)}`);
      r10v.id = t.body.term.id;
      const T = (path = "") => `/api/terms/${r10v.id}${path}`;
      const d = await call("POST", T("/datasets"), { dataset: guardDataset("00-001"), importReport: { errors: [], warnings: [] }, inputs: {} });
      check(d.status === 201, `upload: ${d.status}`);
      const built = await call("POST", T("/runs"), {
        kind: "engine", datasetId: d.body.datasetId, settings: {}, programs: [], baseRunId: null, source: null,
        assignments: [[S, "95-703", "95-703 A", false], [S, "95-891", "95-891 B", false]], unplaced: [], summary: SUMMARY,
      });
      check(built.status === 201, `build: ${built.status} ${JSON.stringify(built.body).slice(0, 160)}`);
      Object.assign(r10v, { run: built.body.run.id, v1: built.body.version.id });
      const moved = await call("POST", T(`/runs/${r10v.run}/versions`), {
        kind: "move", baseVersionId: r10v.v1, reason: "e2e: round 10 versions move", change: { student: S, course: "95-891" },
        assignments: [[S, "95-703", "95-703 A", false], [S, "95-891", "95-891 C", false]], unplaced: [], summary: SUMMARY,
      });
      check(moved.status === 201, `move: ${moved.status} ${JSON.stringify(moved.body).slice(0, 160)}`);
      r10v.v2 = moved.body.version.id;
      r10v.ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
      r10v.page = await r10v.ctx.newPage();
      r10v.page.setDefaultTimeout(30_000);
      await signIn(r10v.page, EMAIL);
      return "Run #1 v1 (95-891 B) → v2 (95-891 C) · signed in in its own tab";
    });

    await step("round 10 V: /history: Changes on v2 lists its one change against v1, and its download names both versions", async () => {
      const p = await r10vOn("/history");
      await r10vVersions(p);
      await p.getByRole("button", { name: "Changes in version 2 of Run #1" }).click();
      const table = p.getByRole("table", { name: "Changes in v2 of Run #1" });
      await table.waitFor();
      const rows = table.locator("tbody tr:not(.ruled-empty)");
      await until(async () => (await rows.count()) === 1, "one changed placement");
      const text = (await rows.first().innerText()).replace(/\s+/g, " ");
      check(/95-891/.test(text) && /\bB\b/.test(text) && /\bC\b/.test(text), `the change row reads "${text}"`);
      await r10vDownload(p.getByRole("button", { name: "Changes (.xlsx)" }), /^DEMO_diff_run1v1_run1v2_.+\.xlsx$/);
      return "95-891 B → C · DEMO_diff_run1v1_run1v2_….xlsx";
    });

    await step("round 10 V: Open v1: read only on Results; Export builds v1's file, stamped Run #1 v1 and filed -r1v1-", async () => {
      const p = await r10vOn("/history");
      await r10vVersions(p);
      await p.getByRole("button", { name: "Open version 1 of Run #1" }).click();
      await p.waitForURL((u) => u.pathname === "/results");
      await p.locator(".notice-title", { hasText: "Viewing version 1 (read only)" }).waitFor({ timeout: 60_000 });
      check((await p.getByRole("button", { name: "Back to current", exact: true }).count()) === 1, "no Back to current");
      await go("/exports", p);
      await p.locator(".notice-title", { hasText: "Viewing version 1 (read only)" }).waitFor({ timeout: 60_000 });
      const path = await r10vDownload(p.getByRole("button", { name: "Download the full schedule as Excel" }), /^DEMO_.*schedule.*\.xlsx$/);
      const stamped = spawnSync(python, ["-c", `
import sys, openpyxl
w = openpyxl.load_workbook(sys.argv[1], read_only=True)
cells = [str(c) for s in w.worksheets for r in s.iter_rows(values_only=True) for c in r if c is not None]
assert any("Run #1 v1" in c for c in cells), "no Run #1 v1 stamp"
assert not any("Run #1 v2" in c for c in cells), "stamped with the head"
print("stamped Run #1 v1")
`, path], { encoding: "utf8" });
      check(stamped.status === 0, `the opened version's file: ${stamped.stderr.trim().split("\n").pop()}`);
      let filed = null;
      await until(async () => {
        filed = (await get(`/api/files?termId=${r10v.id}`)).files.find((f) => /schedule/.test(f.kind) && f.versionId === r10v.v1);
        return !!filed;
      }, "the opened version's schedule filed under Files", 60_000);
      check(/-r1v1-/.test(filed.filename) && filed.versionNumber === 1, `filed as ${filed.filename.replace(/^.*?-(r\d+v\d+)-.*$/, "$1")} (v${filed.versionNumber})`);
      // Back to current returns the tab to the latest version
      await p.getByRole("button", { name: "Back to current", exact: true }).click();
      await until(async () => (await p.locator(".notice-title", { hasText: "Viewing version 1 (read only)" }).count()) === 0, "the read-only notice to go");
      return `${stamped.stdout.trim()} · filed -r1v1- · Back to current`;
    });

    await step("round 10 V: /history: New draft from version 1 → Run #2, the working run, a copy of v1", async () => {
      const p = await r10vOn("/history");
      await r10vVersions(p);
      await p.getByRole("button", { name: "New draft from version 1 of Run #1" }).click();
      const dlg = p.locator("dialog[open]");
      await dlg.locator("input").fill("e2e: branch from the first build");
      await dlg.getByRole("button", { name: "Start the new draft" }).click();
      await p.getByText(/^Run #2 is a new draft from v1 of Run #1; it is now the working run\.$/).waitFor({ timeout: 60_000 });
      const { term } = await get(`/api/terms/${r10v.id}`);
      const { run } = await get(`/api/terms/${r10v.id}/runs/${term.headRunId}`);
      check(run.number === 2 && run.source?.runId === r10v.run && run.source?.versionId === r10v.v1, `the new run: #${run.number} from ${JSON.stringify(run.source)}`);
      const copy = await get(`/api/terms/${r10v.id}/runs/${run.id}/versions/${run.headVersionId}`);
      check(copy.assignments.some((a) => a[1] === "95-891" && a[2] === "95-891 B"), "the new draft is not a copy of v1");
      return "Run #2 from Run #1 v1 (95-891 B)";
    });

    await step("round 10 V: /history: the Version log tab lists every version newest first, and its CSV says the same", async () => {
      const p = await r10vOn("/history");
      await p.getByRole("tab", { name: "Version log" }).click();
      const table = p.getByRole("table", { name: `Version log for ${r10v.name}` });
      await table.waitFor();
      const rows = table.locator("tbody tr:not(.ruled-empty)");
      await until(async () => (await rows.count()) === 3, "three versions in the log");
      const first = (await rows.first().innerText()).replace(/\s+/g, " ").toLowerCase();
      check(first.includes("#2") && first.includes("run #1 v1"), `the newest row reads "${first}"`);
      const csv = parseCsv(readFileSync(await r10vDownload(p.getByRole("button", { name: "Log (.csv)" }), /^DEMO_term_log_.+\.csv$/), "utf8"));
      check(csv[0].join(",") === "when,run,version,what,who,made_from,changed,added,removed,reason,final_amended", `CSV header ${csv[0].join(",")}`);
      const body = csv.slice(1).filter((r) => r.length > 1);
      check(body.length === 3 && body[0][1] === "2" && body[0][5] === "Run #1 v1" && body[1][2] === "2" && body[1][5] === "v1", `CSV rows ${JSON.stringify(body.map((r) => [r[1], r[2], r[5]]))}`);
      return "Run #2 v1 (from Run #1 v1), Run #1 v2, Run #1 v1 · the CSV the same";
    });

    await step("round 10 V: the change log: five sheets with the move among the changes, and History records who took it", async () => {
      const p = await r10vOn("/history");
      const tab = p.getByRole("tab", { name: "Version log" });
      if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
      const path = await r10vDownload(p.getByRole("button", { name: "Change log (.xlsx)" }), /^DEMO_change_log_.+\.xlsx$/);
      const result = spawnSync(python, ["-c", `
import sys, openpyxl
w = openpyxl.load_workbook(sys.argv[1], read_only=True)
assert w.sheetnames == ["Versions", "Changes", "Uploads", "Settings", "About"], w.sheetnames
versions = [r for r in w["Versions"].iter_rows(values_only=True)][1:]
changes = [r for r in w["Changes"].iter_rows(values_only=True)][1:]
about = {r[0]: r[1] for r in w["About"].iter_rows(values_only=True)}
assert len(versions) == 3, versions
assert any(r[6] == "95-891" and r[7] == "95-891 B" and r[8] == "95-891 C" for r in changes), changes
assert about.get("Complete") == "Yes", about.get("Complete")
print(f"{len(versions)} versions · {len(changes)} change rows · complete")
`, path], { encoding: "utf8" });
      check(result.status === 0, `change_log.xlsx: ${result.stderr.trim().split("\n").pop()}`);
      const files = new Set((await get(`/api/terms/${r10v.id}/audit`)).events.filter((e) => e.action === "export").map((e) => e.meta?.file));
      check(files.has("change_log.xlsx") && files.has("term_log.csv") && files.has("diff.xlsx"), `the export rows: ${[...files].join(", ")}`);
      return `${result.stdout.trim()} · History: change_log.xlsx, term_log.csv, diff.xlsx`;
    });
  } finally {
    await r10v.ctx?.close().catch(() => undefined);
    if (r10v.id) await call("PATCH", `/api/terms/${r10v.id}`, { status: "archived" }).catch(() => undefined);
  }
  // end of round 10 stream V

  // round 10 stream A: the Advisors tab, Mark final for admins, advisors seeing a term once it's final, a request on the
  // FINAL term approved on the tab, and an admin's sign-out of an advisor. Its own term (anonymized data, so it can be
  // published to advisors: a demo term never is), its own browser contexts, signed in here (the main tab was signed
  // out by an earlier step). Synthetic addresses only.
  const r10a = {
    termName: `Fall 2004 e2e advisors ${stamp}`,
    termId: "",
    workspaceId: "",
    program: "",
    runId: "",
    auto: `e2e-r10a-auto-${stamp}@example.edu`,
    token: "",
  };
  const r10aAs = (method, path, body) => callAs(r10a.token, method, path, body);
  /** A test account's Google sign-in on a fresh tab of `ctx`, landing on `path` (the advisor view has no term picker). */
  async function r10aSignIn(ctx, email, path) {
    const p = await ctx.newPage();
    p.setDefaultTimeout(30_000);
    await guardTour(p);
    await p.goto(`${BASE}/signin`);
    const [popup] = await Promise.all([p.waitForEvent("popup"), p.getByRole("button", { name: "Choose a test account" }).click()]);
    await popup.waitForLoadState();
    assertLocal(popup.url());
    const known = popup.getByText(email, { exact: true });
    if (await known.count()) await known.first().click();
    else {
      await popup.click("#add-account-button");
      await popup.click("#autogen-button");
      await popup.fill("#email-input", email);
      await popup.click("#sign-in");
    }
    await p.waitForURL((u) => u.pathname !== "/signin", { timeout: 30_000 });
    if (path) await p.goto(`${BASE}${path}`);
    assertLocal(p.url());
    return p;
  }
  const r10aEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  await step("round 10 A: API: an anonymized term with a draft schedule (copied from the prefilled term) for the advisor steps", async () => {
    // round 10 (integration): a run that stopped part way left its term (FINAL, so published to every-final-term
    // advisors) and its advisor behind; archive and remove them first, so runs against one emulator don't pile up
    const leftTerms = (await get("/api/terms")).terms.filter((t) => /^Fall 2004 e2e advisors /.test(t.name) && (t.status === "open" || t.status === "final"));
    for (const t of leftTerms) await call("PATCH", `/api/terms/${t.id}`, { status: "archived" });
    const leftAdvisors = (await get("/api/access/advisors")).advisors.filter((a) => /^e2e-r10a-auto-/.test(a.email));
    for (const a of leftAdvisors) await call("POST", "/api/access/advisors", { action: "remove", email: a.email });
    const { term: pref } = await get(`/api/terms/${prefTermId}`);
    const { run } = await get(`/api/terms/${prefTermId}/runs/${pref.headRunId}`);
    const v = await get(`/api/terms/${prefTermId}/runs/${run.id}/versions/${run.headVersionId}`);
    const { dataset } = await get(`/api/terms/${prefTermId}/datasets/${run.datasetId}`);
    r10a.workspaceId = pref.workspaceId;
    const made = await call("POST", "/api/terms", { season: "Fall", year: 2004, name: r10a.termName, workspaceId: pref.workspaceId, dataMode: "anonymized" });
    check(made.status === 201, `create the term: ${made.status} ${made.body.error ?? ""}`);
    r10a.termId = made.body.term.id;
    // no required course (so Mark final's gate passes on the copied rows) and an exemption (so it isn't a practice run)
    const first = dataset.students[0]?.andrewId;
    const copy = { ...dataset, programs: dataset.programs.map((p) => ({ ...p, coreCourses: [] })), exemptions: Object.keys(dataset.exemptions).length ? dataset.exemptions : { [first]: [] } };
    const d = await call("POST", `/api/terms/${r10a.termId}/datasets`, { dataset: copy, importReport: { errors: [], warnings: [] }, inputs: {} });
    check(d.status === 201 || d.status === 200, `the dataset: ${d.status} ${JSON.stringify(d.body).slice(0, 160)}`);
    const built = await call("POST", `/api/terms/${r10a.termId}/runs`, {
      kind: "engine", datasetId: d.body.datasetId, settings: run.settings, programs: run.programs, baseRunId: null,
      assignments: v.assignments, unplaced: v.unplaced, summary: run.summary, warnings: [],
    });
    check(built.status === 201, `the run: ${built.status} ${JSON.stringify(built.body).slice(0, 160)}`);
    r10a.runId = built.body.run.id;
    // round 10 (integration): the advisor's program is one with a student who has a free section of the same course to
    // move to (the A9 step asks for that move); the first program with a student had none once the prefilled term's
    // head version changed. changeTargets is what the advisor's targets route answers with.
    const { pathToFileURL } = await import("node:url");
    await import(pathToFileURL(join(root, "src/lib/ts-resolve.mjs")).href);
    const { changeTargets } = await import(pathToFileURL(join(root, "src/lib/advisor-scope.ts")).href);
    const programOf = new Map(copy.students.map((st) => [st.andrewId, st.program]));
    const movable = (name) =>
      v.assignments.some(([student, course, from]) => programOf.get(student) === name && changeTargets(copy, v.assignments, student, course).targets.some((x) => x.verdict === "ok" && x.course === course && x.key !== from));
    r10a.program = copy.programs.find((p) => movable(p.name))?.name ?? "";
    check(r10a.program, "no program of the copied dataset has a student with a free section to move to");
    // the editor of the e2e works in this workspace; round 10 (integration): invited only when not a member yet (an
    // invite sets the role, so it would demote someone another block made an admin there)
    const members = (await get(`/api/workspaces/${pref.workspaceId}/members`)).members ?? [];
    if (!members.some((m) => m.email === "editor@example.edu")) {
      const inv = await call("POST", `/api/workspaces/${pref.workspaceId}/members`, { email: "editor@example.edu", role: "editor" });
      check(inv.status === 200 || inv.status === 201, `the editor in the workspace: ${inv.status} ${inv.body.error ?? ""}`);
    }
    return `${r10a.termName} (anonymized): Run #${built.body.run.number}, draft · ${r10a.program}`;
  });

  await step("round 10 A (A1, A5): an editor has no Advisors tab and /advisors says so; their Mark final is disabled and refused", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const p = await r10aSignIn(ctx, "editor@example.edu", "/");
      await p.locator("#term-select").waitFor();
      check((await p.locator('a.nav-item[href="/access"]').count()) === 1, "the Access item");
      check((await p.locator('a.nav-item[href="/advisors"]').count()) === 0, "an editor has an Advisors item");
      await p.goto(`${BASE}/advisors`);
      await p.getByText("Only admins and super admins manage advisors.", { exact: true }).waitFor();
      check((await p.getByRole("form", { name: "Add an advisor" }).count()) === 0, "an editor got the Add form");
      await p.goto(`${BASE}/exports`);
      await p.locator("#term-select").selectOption(r10a.termId);
      await until(async () => (await p.locator("#term-select").inputValue()) === r10a.termId, "the advisors' term on /exports");
      const mark = p.getByRole("button", { name: "Mark this run as final" });
      await mark.waitFor({ timeout: 60_000 });
      check(await mark.isDisabled(), "an editor's Mark final is enabled");
      await p.getByText("An admin marks the run final.", { exact: true }).waitFor();
      const editor = await mint("e2e-editor", "editor@example.edu", "Team Editor");
      const { run } = await get(`/api/terms/${r10a.termId}/runs/${r10a.runId}`);
      const refused = await callAs(editor, "PATCH", `/api/terms/${r10a.termId}/runs/${r10a.runId}`, { status: "final", baseVersionId: run.headVersionId });
      check(refused.status === 403 && /^Only an admin marks a run final/.test(refused.body.error ?? ""), `an editor's mark final: ${refused.status} ${refused.body.error ?? ""}`);
      return "no Advisors item · the notice · Mark final disabled with the line · PATCH 403";
    } finally {
      await ctx.close();
    }
  });

  await step("round 10 A (A2, A6): an admin adds an advisor on /advisors with the workspace picker, every final term on, no term picked", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const p = await r10aSignIn(ctx, EMAIL, "/");
      await p.locator("#term-select").waitFor();
      await p.locator('a.nav-item[href="/advisors"]').click();
      await p.waitForURL((u) => u.pathname === "/advisors");
      await p.getByRole("heading", { name: "Advisors", level: 1 }).waitFor();
      // the queue sits first on the tab
      await p.getByText("Section changes advisors asked for, in every live term you manage", { exact: true }).waitFor();
      const form = p.getByRole("form", { name: "Add an advisor" });
      await form.waitFor({ timeout: 60_000 });
      await form.getByLabel("Google account email").fill(r10a.auto);
      const ws = form.getByLabel("Workspace", { exact: true });
      if (await ws.count()) await ws.selectOption(r10a.workspaceId);
      const auto = form.getByRole("checkbox", { name: /^Every term once it's final/ });
      check(await auto.isChecked(), "every final term is not on by default");
      await form.getByRole("checkbox", { name: r10a.program, exact: true }).check();
      await form.getByRole("button", { name: "Add advisor" }).click();
      await p.getByText(`${r10a.auto} can sign in as an advisor`, { exact: false }).waitFor({ timeout: 30_000 });
      const row = (await get("/api/access/advisors")).advisors.find((a) => a.email === r10a.auto);
      check(row?.autoPublished === true && row.terms.length === 0 && row.workspaceId === r10a.workspaceId, `the row: ${JSON.stringify(row ?? {}).slice(0, 200)}`);
      r10a.token = await mint(`e2e-r10a-${stamp}`, r10a.auto, "Advisor Auto");
      const home = await r10aAs("GET", "/api/advisor");
      check(home.status === 200 && !home.body.terms.some((t) => t.id === r10a.termId), `the draft term reached the advisor: ${home.status} ${JSON.stringify(home.body.terms ?? []).slice(0, 160)}`);
      return `${r10a.program} · every term once it's final · nothing to see while the term is a draft`;
    } finally {
      await ctx.close();
    }
  });

  await step("round 10 A (A8): an admin marks the term final; the advisor's open home picks it up without a reload, FINAL on the page", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const adv = await r10aSignIn(ctx, r10a.auto, null);
      await adv.waitForURL((u) => u.pathname.startsWith("/advisor"), { timeout: 30_000 });
      await adv.getByRole("navigation", { name: "Advisor" }).waitFor({ timeout: 60_000 });
      const link = adv.getByRole("link", { name: new RegExp(`^${r10aEsc(r10a.termName)} · final$`) });
      check((await link.count()) === 0, "the term is listed before it is final");
      const { run } = await get(`/api/terms/${r10a.termId}/runs/${r10a.runId}`);
      const fin = await call("PATCH", `/api/terms/${r10a.termId}/runs/${r10a.runId}`, { status: "final", baseVersionId: run.headVersionId });
      check(fin.status === 200, `mark final: ${fin.status} ${fin.body.error ?? ""}`);
      // the row stamp wakes the tab's access listener, which reloads the home (no reload, no 5-minute poll)
      await until(async () => (await link.count()) === 1, "the final term in the open advisor home", 30_000);
      await link.click();
      await adv.waitForURL((u) => u.pathname === `/advisor/${r10a.termId}`);
      await adv.locator(".stamp").filter({ hasText: /^FINAL$/i }).first().waitFor({ timeout: 60_000 });
      return "listed without a reload · FINAL stamp on the term page";
    } finally {
      await ctx.close();
    }
  });

  await step("round 10 A (A9, A4): a Can-edit advisor's change on the FINAL term is a request; an admin approves it on /advisors; FINAL changes, still final", async () => {
    const perm = await call("POST", "/api/access/advisors", { action: "permissions", email: r10a.auto, access: "edit" });
    check(perm.status === 200, `Can edit: ${perm.status} ${perm.body.error ?? ""}`);
    const view = await r10aAs("GET", `/api/advisor/terms/${r10a.termId}`);
    check(view.status === 200 && view.body.run?.status === "final", `the advisor's view: ${view.status} ${view.body.run?.status ?? ""}`);
    let move = null;
    for (const [student, course, from] of (view.body.view?.assignments ?? []).slice(0, 40)) {
      const t = await r10aAs("POST", `/api/advisor/terms/${r10a.termId}/targets`, { student, course });
      const to = t.body.targets?.find((x) => x.verdict === "ok" && x.course === course && x.key !== from);
      if (to) {
        move = { student, course, from, to: to.key };
        break;
      }
    }
    check(move, "no student of the advisor's program has a free section to move to");
    const edit = await r10aAs("POST", `/api/advisor/terms/${r10a.termId}/changes`, { ...move, reason: "e2e: round 10 edit on FINAL", baseVersionId: view.body.run.headVersionId });
    check(edit.status === 409 && /^This term is final\. Send a change request/.test(edit.body.error ?? ""), `an edit on the FINAL term: ${edit.status} ${edit.body.error ?? ""}`);
    const req = await r10aAs("POST", `/api/advisor/terms/${r10a.termId}/requests`, { ...move, reason: "e2e: round 10 request on FINAL", runId: view.body.run.id, versionId: view.body.run.headVersionId });
    check(req.status === 201 && req.body.request.finalTerm === true, `the request: ${req.status} ${req.body.error ?? ""}`);
    const editor = await mint("e2e-editor", "editor@example.edu", "Team Editor");
    const byEditor = await callAs(editor, "POST", `/api/terms/${r10a.termId}/requests`, { id: req.body.request.id, action: "approve", expectFrom: move.from });
    check(byEditor.status === 403, `an editor's approval on FINAL: ${byEditor.status}`);
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const p = await r10aSignIn(ctx, EMAIL, "/advisors");
      const region = p.getByRole("region", { name: `Requests waiting in ${r10a.termName}` });
      await region.waitFor({ timeout: 60_000 });
      check((await region.getByText("FINAL", { exact: true }).count()) > 0, "the term is not marked FINAL in the queue");
      await region.getByRole("button", { name: new RegExp(`^Approve ${r10aEsc(move.student)} `) }).click();
      const dlg = p.locator("dialog[open]");
      await dlg.getByRole("heading", { name: "Approve this change?" }).waitFor();
      await dlg.getByRole("button", { name: "Approve and apply" }).click();
      await p.getByText(`Approved: ${move.student}`, { exact: false }).waitFor({ timeout: 60_000 });
    } finally {
      await ctx.close();
    }
    const after = await r10aAs("GET", `/api/advisor/terms/${r10a.termId}`);
    const now = after.body.view?.assignments.find((a) => a[0] === move.student && a[1] === move.course)?.[2];
    check(now === move.to && after.body.run.status === "final" && after.body.run.id === r10a.runId, `the advisor's view after: ${now} · ${after.body.run?.status}`);
    const { term } = await get(`/api/terms/${r10a.termId}`);
    check(term.status === "final" && term.finalRunId === r10a.runId, `the term after: ${term.status}`);
    return `${move.course} ${move.from} to ${move.to}: edit 409 · request on FINAL · editor 403 · approved on /advisors · still FINAL`;
  });

  await step("round 10 A (A3): an admin signs an advisor out everywhere; a plain admin only the advisors of their own workspace", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const p = await r10aSignIn(ctx, EMAIL, "/advisors");
      await p.getByRole("button", { name: `Sign ${r10a.auto} out everywhere` }).click();
      await p.locator("dialog[open]").getByRole("button", { name: "Sign out everywhere" }).click();
      await until(async () => (await r10aAs("GET", "/api/me")).status === 401, "the advisor's token to be refused");
    } finally {
      await ctx.close();
    }
    // lead@example.edu, a plain admin: the advisors of a workspace they own or are an admin of only
    const lead = await mint("seed-lead", "lead@example.edu", "Scheduling Lead");
    const leadRole = (await callAs(lead, "GET", "/api/me")).body.workspaces?.find((w) => w.id === r10a.workspaceId)?.role ?? null;
    const manages = leadRole === "owner" || leadRole === "admin";
    const byLead = await callAs(lead, "POST", "/api/access/signout", { email: r10a.auto });
    check(byLead.status === (manages ? 200 : 403), `lead (${leadRole ?? "not a member"} of the workspace) signing the advisor out: ${byLead.status}`);
    const staffRow = await callAs(lead, "POST", "/api/access/signout", { email: "editor@example.edu" });
    check(staffRow.status === 403, `a plain admin signed a staff member out: ${staffRow.status}`);
    const log = (await get("/api/access/advisors")).log.find((l) => l.email === r10a.auto && l.action === "sessions_revoked");
    check(log?.workspaceId === r10a.workspaceId, "no sign-out row for the workspace in the advisor log");
    const gone = await call("POST", "/api/access/advisors", { action: "remove", email: r10a.auto });
    check(gone.status === 200, `remove the advisor: ${gone.status}`);
    // round 10 (integration): the term archived (a FINAL term no longer published), so runs don't pile up live terms
    const arch = await call("PATCH", `/api/terms/${r10a.termId}`, { status: "archived" });
    check(arch.status === 200, `archive the advisors' term: ${arch.status} ${arch.body.error ?? ""}`);
    return `signed out from the tab (the old token 401) · lead ${manages ? "may" : "may not"} (${leadRole ?? "not a member"}) · a staff row 403 · removed · term archived`;
  });
  // end round 10 stream A

  // round 10 stream O: a super admin added in one step (asked first, logged as confirmed), the platform operator
  // disclosed on /access (never a row), the operator's first sign-in pinning its account, every workspace's terms in its
  // picker, the read-only Monitor with the platform panels off, and everyone else refused on /api/monitor/*. Its own
  // browser context; the people are synthetic e2e-r10o-* rows and operator@example.com (PLATFORM_OPERATOR_EMAIL in
  // .env.local), removed or unpinned again here.
  const r10o = {
    operator: (process.env.PLATFORM_OPERATOR_EMAIL ?? "").trim().toLowerCase(),
    sa: `e2e-r10o-sa-${stamp}@example.edu`,
    ui: `e2e-r10o-ui-${stamp}@example.edu`,
    ed: `e2e-r10o-ed-${stamp}@example.edu`,
    opToken: "",
  };
  const r10oCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const r10oOwner = await r10oCtx.newPage();
  r10oOwner.setDefaultTimeout(30_000);
  try {
    await step("round 10 O: API: adding a super admin asks first (409, nothing written), then one step, logged as confirmed", async () => {
      const ask = await call("POST", "/api/access", { action: "add", email: r10o.sa, role: "superadmin" });
      check(ask.status === 409 && ask.body.code === "confirm_required", `add without confirm: ${ask.status} ${ask.body.code ?? ""}`);
      check(!(await get("/api/access")).people.some((p) => p.email === r10o.sa), "the unconfirmed add wrote a row");
      const ok = await call("POST", "/api/access", { action: "add", email: r10o.sa, role: "superadmin", confirm: true });
      check(ok.status === 201, `add confirmed: ${ok.status} ${ok.body.error ?? ""}`);
      check(ok.body.people.find((p) => p.email === r10o.sa)?.role === "superadmin", "not a super admin row");
      const row = ok.body.log.find((l) => l.email === r10o.sa && l.action === "add");
      check(row?.role === "superadmin" && row.confirmed === true, `the Access log row: ${JSON.stringify(row ?? null)}`);
      check(ok.body.operatorConfigured === true, "GET/POST /api/access says an operator is configured");
      check(!JSON.stringify(ok.body).includes(r10o.operator), "the operator's address in the Access list");
      return "409 confirm_required → 201 superadmin · Access log confirmed · operatorConfigured, no address";
    });

    await step("round 10 O: /access: the operator line; Super admin on Add asks (danger) and adds in one step; Download reads Always", async () => {
      await signIn(r10oOwner, EMAIL);
      await go("/access", r10oOwner);
      await r10oOwner.getByRole("heading", { name: "Access", level: 1 }).waitFor();
      await r10oOwner.getByText("A platform operator is configured (server setting).", { exact: true }).waitFor();
      const people = r10oOwner.getByRole("table", { name: "People with access" });
      await people.locator("tbody tr").first().waitFor();
      check((await people.getByText(r10o.operator, { exact: true }).count()) === 0, "the operator is a staff row");
      const form = r10oOwner.getByRole("form", { name: "Add a staff member" });
      await form.getByLabel("Google account email").fill(r10o.ui);
      await form.getByLabel("Role", { exact: true }).selectOption("superadmin");
      await form.getByText("Download/export: Always", { exact: true }).waitFor();
      await form.getByRole("button", { name: "Add", exact: true }).click();
      const dlg = r10oOwner.locator("dialog[open]");
      await dlg.getByText(`${r10o.ui} will manage this staff list`, { exact: false }).waitFor();
      await dlg.getByRole("button", { name: "Add super admin" }).click();
      await r10oOwner.getByText(`${r10o.ui} added as Super admin.`, { exact: false }).waitFor();
      check((await people.getByText(r10o.ui, { exact: true }).count()) === 1, "the new super admin's row");
      const log = (await get("/api/access")).log.find((l) => l.email === r10o.ui && l.action === "add");
      check(log?.confirmed === true && log.role === "superadmin", "the page's add is logged as confirmed");
      return "operator line, no operator row · Super admin → confirm → added · Always";
    });

    await step("round 10 O: the operator's first sign-in pins its account; it sees every workspace's terms; the spine names it", async () => {
      // a fresh capture on every run: the account below is new (the run deletes its accounts at the end), and any
      // operator account an earlier run left in the emulator (stopped before its cleanup, or added through the popup)
      // is deleted first, so the popup below lists exactly the one this run pins
      const del = await fetch(`${fsUrl}/system/operator`, { method: "DELETE", headers: owner });
      check(del.ok || del.status === 404, `unpin: ${del.status}`);
      const authAdmin = `http://${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}`;
      const stale = await (await fetch(`${authAdmin}/accounts:lookup`, { method: "POST", headers: owner, body: JSON.stringify({ email: [r10o.operator] }) })).json();
      const staleIds = (stale.users ?? []).map((u) => u.localId);
      if (staleIds.length) {
        const gone = await fetch(`${authAdmin}/accounts:batchDelete`, { method: "POST", headers: owner, body: JSON.stringify({ localIds: staleIds, force: true }) });
        check(gone.ok, `deleting ${staleIds.length} earlier operator account(s): ${gone.status}`);
      }
      r10o.opToken = await mint(`e2e-r10o-operator-${stamp}`, r10o.operator, "Platform Operator");
      const me = await callAs(r10o.opToken, "GET", "/api/me");
      check(me.status === 200 && me.body.operator === true && me.body.role === "superadmin", `operator /api/me: ${me.status} ${JSON.stringify({ role: me.body.role, operator: me.body.operator })}`);
      check(me.body.owner === false && me.body.currentWorkspaceId === null, "the operator is no App owner and owns no workspace");
      const opTerms = (await callAs(r10o.opToken, "GET", "/api/terms")).body.terms ?? [];
      const ownerTerms = (await get("/api/terms")).terms;
      check(opTerms.some((t) => t.id === termId) && opTerms.some((t) => t.id === prefTermId), "the operator doesn't see the run's terms");
      check(opTerms.length >= ownerTerms.length, `operator ${opTerms.length} terms, owner ${ownerTerms.length}`);
      const pinned = await callAs(r10o.opToken, "GET", "/api/monitor/events?types=operator&limit=20");
      check(pinned.status === 200 && pinned.body.events.some((e) => e.type === "operator.pinned"), `operator.pinned in the record: ${pinned.status}`);
      // the browser: the popup picks the same account. Round 10 (integration): in a browser of its own, as the operator
      // is another person: a page beside the App owner's shares its sign-in, so /signin could land on the owner's
      // session (or the two sign-ins race) instead of the operator's
      const opCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const op = await opCtx.newPage();
      op.setDefaultTimeout(30_000);
      try {
        await signIn(op, r10o.operator);
        const role = (await op.locator(".user-role").innerText()).trim();
        check(role.toLowerCase() === "platform operator · super admin", `spine role: ${role}`);
        const options = await op.locator("#term-select option").allTextContents();
        check(options.some((o) => o.startsWith(termName)), "the term picker misses the run's term");
        await go("/monitor", op);
        await op.getByRole("heading", { name: "Monitor", level: 1 }).waitFor();
        for (const title of ["Health", "Activity record", "Error log", "Firebase and Google Cloud", "Vercel"]) {
          await op.locator("section.panel").filter({ has: op.locator("h2.panel-title", { hasText: new RegExp(`^${title}$`, "i") }) }).first().waitFor();
        }
        check((await op.getByText(/^Off: set MONITOR_GCP_SERVICE_ACCOUNT/).count()) === 1, "the Google Cloud panel isn't off");
        check((await op.getByText(/^Off: set MONITOR_VERCEL_TOKEN/).count()) === 1, "the Vercel panel isn't off");
        const events = op.getByRole("table", { name: "Activity record entries" });
        await events.getByText("Monitor viewed", { exact: true }).first().waitFor();
      } finally {
        await opCtx.close();
      }
      return `pinned · ${opTerms.length} terms (owner ${ownerTerms.length}) · Monitor panels · platform off`;
    });

    await step("round 10 O: API: the Monitor answers the operator only (App owner, super admin, editor: 403); no student id in its events", async () => {
      const ed = await call("POST", "/api/access", { action: "add", email: r10o.ed, role: "editor" });
      check(ed.status === 201, `add the editor: ${ed.status}`);
      const tokens = { owner: idToken, superadmin: await mint(`e2e-r10o-sa-${stamp}`, r10o.sa, "R10 SA"), editor: await mint(`e2e-r10o-ed-${stamp}`, r10o.ed, "R10 Ed") };
      for (const [who, token] of Object.entries(tokens)) {
        for (const path of ["/api/monitor/summary", "/api/monitor/events", "/api/monitor/errors", "/api/monitor/platform?part=gcp"]) {
          const r = await callAs(token, "GET", path);
          check(r.status === 403, `${who} on ${path}: ${r.status}`);
        }
      }
      const summary = await callAs(r10o.opToken, "GET", "/api/monitor/summary");
      check(summary.status === 200 && summary.body.people.byRole.operator === 1, `the summary: ${summary.status}`);
      const events = await callAs(r10o.opToken, "GET", "/api/monitor/events?limit=200");
      check(events.status === 200 && events.body.events.length > 0, `events: ${events.status}`);
      check(!new RegExp(idPattern.source, "i").test(JSON.stringify(events.body)), "a student id in the Monitor's events");
      check(events.body.events.every((e) => e.target.student === undefined && e.target.program === undefined), "a student or program target");
      const platform = await callAs(r10o.opToken, "GET", "/api/monitor/platform?part=vercel");
      check(platform.status === 200 && platform.body.configured === false, `vercel part: ${platform.status} ${platform.body.configured}`);
      return `3 × 4 refusals · summary · ${events.body.events.length} events, no student id · vercel off`;
    });

    // round 10 (integration, A10): the operator previews one advisor's view, read only, through the x-preview-advisor
    // header; anyone else is refused, and every write stays 403 for it. A synthetic advisor of its own, removed again.
    await step("round 10 A10: API: the operator previews an advisor's view read only; the App owner may not; a write through it is 403", async () => {
      const adv = `e2e-r10a-preview-${stamp}@example.edu`;
      const { term } = await get(`/api/terms/${prefTermId}`);
      const program = r10a.program || (term.programs ?? [])[0]?.name;
      check(program, "no program in the prefilled term");
      const expiresYmd = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      const add = await call("POST", "/api/access/advisors", { action: "add", email: adv, programs: [program], terms: [prefTermId], newestTermOnly: false, expiresYmd, access: "edit", download: false, workspaceId: term.workspaceId });
      check(add.status === 200 || add.status === 201, `add the advisor: ${add.status} ${add.body.error ?? ""}`);
      try {
        const as = async (token, method, path, body) => {
          const r = await fetch(BASE + path, {
            method,
            headers: { authorization: `Bearer ${token}`, "x-preview-advisor": adv, ...(body && { "content-type": "application/json" }) },
            body: body && JSON.stringify(body),
          });
          return { status: r.status, body: await r.json().catch(() => ({})) };
        };
        const home = await as(r10o.opToken, "GET", "/api/advisor");
        check(home.status === 200 && home.body.email === adv && home.body.terms.some((t) => t.id === prefTermId), `the preview home: ${home.status} ${home.body.error ?? ""}`);
        const view = await as(r10o.opToken, "GET", `/api/advisor/terms/${prefTermId}`);
        check(view.status === 200 && view.body.view?.students.every((st) => st.program === program), `the preview term: ${view.status} ${view.body.error ?? ""}`);
        const byOwner = await as(idToken, "GET", "/api/advisor");
        check(byOwner.status === 403, `the App owner's preview: ${byOwner.status}`);
        const [student, course] = view.body.view?.assignments?.[0] ?? [];
        const write = await as(r10o.opToken, "POST", `/api/advisor/terms/${prefTermId}/requests`, { student, course, to: "x", reason: "e2e: a preview never writes", runId: view.body.run?.id, versionId: view.body.run?.headVersionId });
        check(write.status === 403, `a request through the preview: ${write.status}`);
        // the Monitor keeps its events list a minute per server instance (round 11 review: Spark reads), and the step
        // before just filled it, so the operator asks again, as they would, until the kept copy is renewed: every 5 s,
        // at most 75 s (each ask is one monitor.viewed entry, so not the 200 ms of until())
        let logged = false;
        for (const t0 = Date.now(); !logged && Date.now() - t0 < 75_000; ) {
          const looked = await callAs(r10o.opToken, "GET", "/api/monitor/events?types=operator&limit=50");
          logged = looked.status === 200 && looked.body.events.some((e) => e.type === "operator.advisor_preview" && e.target.email === adv);
          if (!logged) await sleep(5_000);
        }
        check(logged, "no operator.advisor_preview entry in the record (asked for 75 s)");
        return `${program}: home and term previewed · owner 403 · write 403 · logged`;
      } finally {
        await call("POST", "/api/access/advisors", { action: "remove", email: adv });
      }
    });
  } finally {
    await r10oCtx.close();
    for (const email of [r10o.sa, r10o.ui, r10o.ed]) await call("POST", "/api/access", { action: "remove", email, confirm: true });
    await fetch(`${fsUrl}/system/operator`, { method: "DELETE", headers: owner }).catch(() => undefined);
  }
  // end round 10 stream O

  console.log(`e2e: all steps passed. Terms "${termName}" and its guards term are left in place.`);
  if (busyRetries)
    console.log(`e2e: NOTE ${busyRetries} edit(s) first answered 503 "${BUSY} Please try again." and needed a second click (see the RETRIED steps above).`);
  rmSync(work, { recursive: true, force: true });
} catch (err) {
  // 30 lines: a click's call log names what covered the element near its end (8 cut it off)
  const msg = (err instanceof Error ? err.message : String(err)).split("\n").slice(0, 30).join("\n      ");
  console.log(`FAIL  ${current}: ${redact(msg)}`);
  const shot = join(work, "failure.png");
  await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
  console.log(`e2e: failed. Screenshot and files kept in ${work}`);
  process.exitCode = 1;
} finally {
  // Only users created by this run, only on the already-validated loopback Auth emulator.
  try {
    process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH;
    const { initializeApp, deleteApp } = await import("firebase-admin/app");
    const { getAuth } = await import("firebase-admin/auth");
    const app = initializeApp({ projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "cmu-scheduler" }, "e2e-cleanup");
    const auth = getAuth(app);
    for (const uid of temporaryAuthUsers) {
      await auth.deleteUser(uid).catch((e) => { if (e.code !== "auth/user-not-found") throw e; });
    }
    await deleteApp(app);
    console.log(`e2e: cleaned up ${temporaryAuthUsers.size} temporary Auth accounts; saved term history retained.`);
  } catch {
    console.error("e2e: temporary Auth account cleanup failed.");
    process.exitCode = 1;
  }
  await browser.close();
}
