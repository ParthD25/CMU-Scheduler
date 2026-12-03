// Round 8 export audit (V2): one Playwright pass on the LOCAL stack (emulators) over two terms it creates, a synthetic
// term built from the demo workbooks (Master letters kept) and a test term built from synthetic school workbooks
// uploaded through the Upload page (re-sectioned). Downloads every export on /exports, reads the filed copies through
// /api/files, and checks them with scripts/verify/export_audit_check.py (openpyxl). Prints PASS/FAIL per check with
// counts only: no names, no IDs (output is redacted against the synthetic ID shape and an email pattern).
//   node scripts/verify/export_audit.mjs            (stack running: npm run dev:local)
//   V2_OUT=<dir> overrides where screenshots and downloads go.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const envFile = join(root, ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}
process.env.NO_PROXY = [process.env.NO_PROXY, "127.0.0.1,localhost"].filter(Boolean).join(",");
const BASE = process.env.E2E_BASE_URL || "http://127.0.0.1:3000";
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const LOCAL = ["127.0.0.1", "localhost"];
const isLocal = (url) => LOCAL.includes(new URL(url).hostname);
if (!isLocal(BASE) || !isLocal(`http://${AUTH}`) || !process.env.FIRESTORE_EMULATOR_HOST) {
  console.error("export_audit: refusing to run: the app and Auth must be local and FIRESTORE_EMULATOR_HOST must be set.");
  process.exit(2);
}
const OUT = process.env.V2_OUT || "/tmp/claude-0/-home-user-CMU-Student-Program-Scheduler/a9fe3970-1528-568f-86d6-46b2bd1882ec/scratchpad/v2";
const python = join(root, ".venv/bin/python");
const EMAIL = "admin@example.edu";
const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 12);
const PREFIX = { synthetic: "DEMO_", test: "TEST_" };
const STAMP_TEXT = { synthetic: "SYNTHETIC DEMO DATA", test: "TEST DATA" };

// ---------- helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const redact = (text) => String(text).replace(/[\w.%+'-]+@[\w-]+(\.[\w-]+)+/g, "<email>").replace(/\btest\d{3,6}\b/gi, "<id>");
async function until(fn, what, timeout = 60_000) {
  for (const t0 = Date.now(); Date.now() - t0 < timeout; await sleep(300)) {
    if (await fn().catch(() => false)) return;
  }
  throw new Error(`timed out waiting for ${what}`);
}
const results = [];
function report(term, check, ok, detail) {
  results.push({ term, check, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  [${term}] ${check} · ${redact(detail)}`);
}
function note(term, text) {
  console.log(`INFO  [${term}] ${redact(text)}`);
}
const sq = (s) => s.replace(/\s+/g, " ").trim();

mkdirSync(OUT, { recursive: true });
const dirs = {};
for (const t of ["synthetic", "test"]) {
  dirs[t] = { downloads: join(OUT, t, "downloads"), filed: join(OUT, t, "filed"), shots: join(OUT, t, "shots"), work: join(OUT, t, "work") };
  for (const d of Object.values(dirs[t])) mkdirSync(d, { recursive: true });
}
const schoolDir = join(OUT, "synth-school");
mkdirSync(schoolDir, { recursive: true });
const synth = spawnSync(python, ["-c", "import sys; from scheduler.school_synth import write_school_workbooks; write_school_workbooks(sys.argv[1], n_students=36)", schoolDir], { cwd: root, encoding: "utf8" });
if (synth.status !== 0) {
  console.error("FAIL  synthetic school workbooks: write_school_workbooks failed", synth.stderr.slice(-300));
  process.exit(1);
}
const SCHOOL_FILES = ["Conflict Sheets.xlsx", "Curriculum map.xlsx", "Room capacity.xlsx", "Master sheet.xlsx"].map((f) => join(schoolDir, f));

// over-max rule shared with the app (src/lib/over-max.ts) through the test resolver
await import(pathToFileURL(join(root, "src/lib/ts-resolve.mjs")).href);
const { overMaxSections, overMaxText } = await import(pathToFileURL(join(root, "src/lib/over-max.ts")).href);
// round 9: the units rule (units + freed - target) the advisor workbooks' below-target flags must agree with
const { belowTargetCount } = await import(pathToFileURL(join(root, "src/lib/units.ts")).href);

// ---------- browser ----------
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
const page = await context.newPage();
page.setDefaultTimeout(90_000);
// A source edit while this runs makes `next dev` Fast-Refresh the page, sometimes as a full reload (the Upload page
// then loses its staged workbooks, the Export page its chosen master). Own navigations are counted apart; a stage
// interrupted by any other load is repeated, and says so.
let loads = 0;
let ownLoads = 0;
page.on("load", () => loads++);
const goto = (url) => {
  ownLoads++;
  return page.goto(url);
};
const foreignLoads = () => loads - ownLoads;
async function stage(t, name, fn, attempts = 3) {
  for (let i = 1; ; i++) {
    const before = foreignLoads();
    try {
      return await fn();
    } catch (e) {
      if (foreignLoads() <= before || i >= attempts) throw e;
      note(t, `${name}: the page was reloaded under the browser (dev-server Fast Refresh after a source edit); stage repeated (${i + 1}/${attempts}) after "${sq(e.message).slice(0, 90)}"`);
      await sleep(3000);
    }
  }
}
let demoMasterBytes = null; // the demo Master as the engine handed it to the browser (op school_synth)
page.on("response", async (res) => {
  try {
    const req = res.request();
    if (new URL(req.url()).pathname !== "/api/engine" || req.method() !== "POST") return;
    if (req.postDataJSON()?.op !== "school_synth") return;
    const body = await res.json();
    const f = body?.files?.master_sheet;
    if (f?.data) demoMasterBytes = Buffer.from(f.data, "base64");
  } catch {
    /* not the response we want */
  }
});
const shot = (t, name) => page.screenshot({ path: join(dirs[t].shots, name), fullPage: false }).catch(() => undefined);

async function signIn(p, email) {
  if (new URL(p.url()).pathname !== "/signin") await p.goto(`${BASE}/signin`);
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
  await p.waitForURL((u) => u.pathname !== "/signin", { timeout: 60_000 });
  await p.locator("#term-select").waitFor();
}
const signInIdp = async (sub, email, name) => {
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
};
const BUSY = "The database was busy, so nothing was changed.";
let idToken = "";
const call = async (method, path, body) => {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(BASE + path, {
      method,
      headers: { authorization: `Bearer ${idToken}`, ...(body && { "content-type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
    const out = { status: r.status, body: await r.json().catch(() => ({})) };
    if (!(attempt < 2 && out.status === 503 && String(out.body.error ?? "").startsWith(BUSY))) return out;
    await sleep(1500);
  }
};
const get = async (path) => {
  const r = await call("GET", path);
  if (r.status !== 200) throw new Error(`GET ${path.replace(/\/[A-Za-z0-9]{20,}/g, "/…")}: ${r.status}`);
  return r.body;
};
async function fetchFiled(id, dest) {
  const r = await fetch(`${BASE}/api/files/${id}`, { headers: { authorization: `Bearer ${idToken}` } });
  if (r.status !== 200) throw new Error(`GET /api/files/{id}: ${r.status}`);
  const cd = r.headers.get("content-disposition") ?? "";
  const name = /filename="([^"]*)"/.exec(cd)?.[1] ?? "";
  const bytes = Buffer.from(await r.arrayBuffer());
  writeFileSync(dest, bytes);
  return { name, size: bytes.length };
}
const panel = (title) => page.locator("section.panel").filter({ has: page.locator("h2.panel-title", { hasText: title }) });
async function selectTerm(termId) {
  await page.locator("#term-select").waitFor();
  await page.locator("#term-select").selectOption(termId);
  await until(async () => (await page.locator("#term-select").inputValue()) === termId, "the term on screen");
}
async function nav(path) {
  await page.locator(`a.nav-item[href="${path}"]`).click();
  await page.waitForURL((u) => u.pathname === path);
}
// Every export first writes its claim on the activity-log chain; under contention (the build's background filing,
// another verifier on the same emulator) that write can fail: "The activity log couldn't be written, so nothing was
// changed." or the 503 "database was busy" sentence. As the message asks, the click is sent again (at most 3 times);
// every retry is counted and printed, never hidden.
// The zip's own cold-start sentence asks for the same ("click Download all program files again").
const RETRYABLE = /activity log couldn't be written|database was busy|export service was still starting/i;
let clickRetries = 0;
async function badNotice() {
  const bad = page.locator(".notice--bad");
  if (!(await bad.count())) return "";
  return sq(await bad.first().innerText().catch(() => ""));
}
/** Click `button`, wait for the browser download, save it under `dir` with the name the app chose. */
async function download(button, dir) {
  let dl = null;
  for (let attempt = 1; !dl; attempt++) {
    let got = null;
    const waiting = page.waitForEvent("download", { timeout: 240_000 }).then((d) => (got = d), () => undefined);
    await button.click();
    for (const t0 = Date.now(); !got && Date.now() - t0 < 240_000; await sleep(400)) {
      const bad = await badNotice();
      if (bad && RETRYABLE.test(bad)) break;
    }
    if (got) {
      dl = got;
      break;
    }
    const bad = await badNotice();
    if (!bad || !RETRYABLE.test(bad) || attempt >= 4) throw new Error(`no download after ${attempt} click(s)${bad ? `: "${bad}"` : ""}`);
    clickRetries++;
    void waiting;
    await sleep(2000 * attempt);
  }
  const name = dl.suggestedFilename();
  // two downloads may share the app's name (both zips are program_files_DRAFT_run1.zip): keep both on disk
  let path = join(dir, name);
  for (let i = 2; existsSync(path); i++) path = join(dir, name.replace(/(\.[a-z0-9]+)$/i, `__${i}$1`));
  await dl.saveAs(path);
  return { name, path };
}
/** The page's ok notice ("Downloaded …") after an export, then the buttons are free again. */
async function afterExport(button) {
  await until(async () => (await page.locator(".notice--ok", { hasText: /^Downloaded / }).count()) > 0 && (await button.isEnabled()), "the export to finish", 240_000);
}

// ---------- the build on Upload (demo workbooks or uploaded school workbooks) ----------
async function convertAndBuild(t, termId, { keep, files }) {
  await goto(`${BASE}/upload`);
  await selectTerm(termId);
  if (files) {
    await page.getByLabel("Upload files (sorted into slots by file name and sheet contents)").setInputFiles(files);
    await page.waitForTimeout(2000);
    const ask = page.getByText("Which slot is each file?");
    if (await ask.count()) {
      const selects = page.locator('select[aria-label^="Slot for "]');
      for (let i = 0, n = await selects.count(); i < n; i++) {
        const sel = selects.nth(i);
        const label = ((await sel.getAttribute("aria-label")) ?? "").toLowerCase();
        const slot = label.includes("master") ? "master_sheet" : label.includes("conflict") ? "conflict_sheets" : label.includes("curric") ? "curriculum_map" : label.includes("room") ? "room_capacity" : null;
        if (slot) await sel.selectOption(slot);
      }
      await page.getByRole("button", { name: "Put files in these slots" }).click();
      note(t, "the slot dialog asked; answered from the file names");
    }
    await page.getByText(/School workbooks staged/).waitFor({ timeout: 120_000 });
  } else {
    await page.getByRole("button", { name: "Load fake demo workbooks" }).click();
    await page.getByText(/Fake demo files only/).waitFor({ timeout: 120_000 });
  }
  await page.getByRole("button", { name: "Convert only" }).click();
  await page.locator("#store-schedule").waitFor({ state: "attached", timeout: 300_000 });
  await page.getByText(/section cells read from the Students tab/).waitFor({ timeout: 60_000 }).catch(() => undefined);
  // every guessed / unknown program code needs a pick before Build
  const codes = page.locator('select[aria-label^="Map program code"]');
  let picked = 0;
  for (let i = 0, n = await codes.count(); i < n; i++) {
    const sel = codes.nth(i);
    if (await sel.inputValue()) continue;
    const options = await sel.locator("option").evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
    await sel.selectOption(options.includes("MSPPM") ? "MSPPM" : options[0]);
    picked++;
  }
  // every "course A or course B" choice: either, fill by seats; Neither where nothing is on offer
  let answered = 0;
  for (let round = 0; round < 60; round++) {
    await page.getByText("Saving…").first().waitFor({ state: "detached", timeout: 20_000 }).catch(() => {});
    const all = page.getByRole("button", { name: /^Either, fill by seats, for all/, disabled: false });
    const one = page.getByRole("button", { name: /: either, fill by seats$/, disabled: false });
    const none = page.getByRole("button", { name: /: neither, no sections this term$/, disabled: false });
    if (await all.count()) await all.first().click();
    else if (await one.count()) await one.first().click();
    else if (await none.count()) await none.first().click();
    else break;
    answered++;
    await page.waitForTimeout(500);
  }
  const keepBox = page.getByLabel("Keep the section letters already in the Master sheet as locked placements");
  await keepBox.waitFor();
  const wasChecked = await keepBox.isChecked();
  if (keep && !wasChecked) await keepBox.check();
  if (!keep && wasChecked) await keepBox.uncheck();
  await page.getByText("Saving…").first().waitFor({ state: "detached", timeout: 20_000 }).catch(() => {});
  await until(async () => (await keepBox.isChecked()) === keep, "the Master-letters switch", 30_000);
  const policyLine = keep
    ? sq((await page.getByText(/read from the Students tab will be locked on the first build|become locked placements on the first build/).first().innerText().catch(() => "")))
    : sq((await page.getByText("Re-section them instead (ignore the letters; a fresh build)").innerText().catch(() => "")));
  await shot(t, "1-upload-before-build.png");
  // Build writes the activity log too: the same retry rule as download(); any other error notice is reported as-is
  const before = new Set((await page.locator(".notice--bad").allInnerTexts().catch(() => [])).map(sq));
  const newBad = async () => (await page.locator(".notice--bad").allInnerTexts().catch(() => [])).map(sq).find((x) => !before.has(x)) ?? "";
  let built = false;
  for (let attempt = 1; !built; attempt++) {
    await page.getByRole("button", { name: "Build schedule" }).first().click();
    let bad = "";
    for (const t0 = Date.now(); Date.now() - t0 < 480_000; await sleep(1000)) {
      if (new URL(page.url()).pathname === "/results") {
        built = true;
        break;
      }
      bad = await newBad();
      if (bad) break;
    }
    if (built) break;
    if (!bad) throw new Error("Build schedule: no navigation to /results and no error notice within 480 s");
    if (!RETRYABLE.test(bad) || attempt >= 3) throw new Error(`Build schedule (attempt ${attempt}): "${bad}"`);
    note(t, `Build schedule retried after "${bad}"`);
    clickRetries++;
    await sleep(3000 * attempt);
  }
  await page.locator(".figures .figure").first().waitFor({ timeout: 120_000 }).catch(() => undefined);
  await shot(t, "2-results.png");
  return { picked, answered, wasChecked, policyLine };
}

async function readRun(termId) {
  const { term } = await get(`/api/terms/${termId}`);
  const { runs } = await get(`/api/terms/${termId}/runs`);
  const run = runs.find((r) => r.id === term.headRunId);
  if (!run) throw new Error("no head run after the build");
  const v = await get(`/api/terms/${termId}/runs/${run.id}/versions/${run.headVersionId}`);
  const { dataset } = await get(`/api/terms/${termId}/datasets/${run.datasetId}`);
  return { term, run, version: v, dataset };
}

/** Everything on /exports for one term; `masterPath` is the Master workbook as it was uploaded. */
async function exportsFor(t, ctx, masterPath) {
  const { term, run, version, dataset } = ctx;
  const prefix = PREFIX[t];
  const D = dirs[t];
  await nav("/exports");
  await selectTerm(term.id);
  const zipBtn = page.getByRole("button", { name: "Download all program files (zip)" });
  await zipBtn.waitFor({ timeout: 120_000 });
  await until(() => zipBtn.isEnabled(), "the Export page to load the run", 120_000);
  await shot(t, "3-exports-top.png");
  const downloads = [];
  const grab = async (button, label) => {
    const d = await download(button, D.downloads);
    await afterExport(button).catch(() => undefined);
    downloads.push({ label, ...d });
    return d;
  };
  const assignmentsDl = await grab(page.getByRole("button", { name: "Download assignments as Excel" }), "assignments");
  const rostersDl = await grab(page.getByRole("button", { name: "Rosters for Student Services Suite (Excel)" }), "s3_rosters");
  // round 9: the picked section's roster for its professor, and every section's in one zip
  const pickedKey = /^Andrew IDs in (.+), one per line$/.exec((await page.locator('[aria-label^="Andrew IDs in "]').first().getAttribute("aria-label")) ?? "")?.[1] ?? null;
  const rosterDl = await grab(page.getByRole("button", { name: /^Download the roster of / }), "section_roster");
  const rostersZipDl = await grab(page.getByRole("button", { name: "Download every section's roster for professors (zip)" }), "section_rosters_zip");
  const conflictDl = await grab(page.getByRole("button", { name: "Conflict sheets (Excel)" }), "conflict_sheets");
  const capacityDl = await grab(page.getByRole("button", { name: "Section capacity (Excel)" }), "section_capacity");
  const zipDl = await grab(zipBtn, "program_files_zip");

  // ---- school master: choose the uploaded Master, read the notice, download ----
  const mp = panel("School master workbook");
  await mp.scrollIntoViewIfNeeded();
  const masterBtn = mp.getByRole("button", { name: /Download in school Excel format|Downloading…/ });
  const masterReady = () => until(async () => (await masterBtn.isEnabled()) || (await mp.locator(".field-error, .error, [role=alert]").count()) > 0, "the master preview", 120_000);
  // round 8.1: before a file is chosen the button says why it is off, and the Master filed at Upload can be used
  const reasonBefore = sq(await mp.innerText().catch(() => ""));
  const masterInfo = { reasonShown: /Choose the original master workbook above/.test(reasonBefore), filedButton: "absent" };
  const useFiled = mp.getByRole("button", { name: "Use the Master sheet filed at Upload" });
  if (await useFiled.count()) {
    await useFiled.click();
    await masterReady().catch(() => undefined);
    masterInfo.filedButton = (await masterBtn.isEnabled()) ? "ready" : `not ready: ${sq(await mp.locator(".field-error, .error, [role=alert]").first().innerText().catch(() => ""))}`;
    // the confirmation is the page's notice (act's result), not a line inside the panel
    masterInfo.usingLine = (await page.getByText(/Using .+, the Master sheet filed at Upload\./).count()) > 0;
  }
  if (masterInfo.filedButton !== "ready") {
    await mp.locator('input[type="file"]').setInputFiles(masterPath);
    await masterReady();
  }
  await page.waitForTimeout(800);
  const masterNotice = sq(await mp.locator(".notice").first().innerText().catch(() => ""));
  const clearedShown = Number((/(\d+) prefilled cells? cleared/.exec(masterNotice) || [])[1] ?? 0);
  const changedShown = Number((/(\d+) prefilled cells? changed by this run/.exec(masterNotice) || [])[1] ?? 0);
  await shot(t, "4-school-master-notice.png");
  const masterDl = await download(masterBtn, D.downloads);
  await until(async () => (await page.locator(".notice--ok", { hasText: /placements downloaded/ }).count()) > 0, "the master download note", 120_000).catch(() => undefined);
  const masterNote = sq(await page.locator(".notice--ok", { hasText: /placements downloaded/ }).first().innerText().catch(() => ""));
  downloads.push({ label: "school_master", ...masterDl });

  // ---- message panel (Program files to send): the To fields, the Test-term notice, the prepared subject, the second zip ----
  const email = page.locator("#message");
  const emailInfo = { present: (await email.count()) > 0 };
  let zip2Dl = null;
  if (emailInfo.present) {
    await email.scrollIntoViewIfNeeded();
    // the To and CC boxes are textareas labelled "<program> recipients" / "<program> CC"
    const toInputs = email.locator('textarea[aria-label$=" recipients"]');
    emailInfo.toCount = await toInputs.count();
    emailInfo.toValues = await toInputs.evaluateAll((els) => els.map((e) => e.value));
    emailInfo.testNotice = sq(await email.locator(".notice", { hasText: "Test term" }).first().innerText().catch(() => ""));
    emailInfo.subjectInput = await email.locator('input[maxlength="200"]').first().inputValue().catch(() => "");
    // round 8.1: the zip no longer waits for Prepare preview; it prepares each workbook itself
    const zipFirst = email.getByRole("button", { name: "Download zip + message" });
    if (await zipFirst.count()) {
      emailInfo.zipEnabledBeforePrepare = await zipFirst.first().isEnabled();
      if (emailInfo.zipEnabledBeforePrepare) {
        zip2Dl = await download(zipFirst.first(), D.downloads);
        downloads.push({ label: "email_zip", ...zip2Dl });
      }
    }
    const prepare = email.getByRole("button", { name: /^Prepare preview$|^Prepare again$/ });
    if (await prepare.count()) {
      // the same retry rule as download(): the prepare also claims the activity log first
      let ready = false;
      for (let attempt = 1; !ready && attempt <= 4; attempt++) {
        await prepare.first().click();
        for (const t0 = Date.now(); Date.now() - t0 < 300_000; await sleep(500)) {
          if (await email.getByRole("button", { name: "Prepare again" }).count()) {
            ready = true;
            break;
          }
          const bad = await badNotice();
          if (bad && RETRYABLE.test(bad)) break;
        }
        if (!ready) {
          const bad = await badNotice();
          emailInfo.prepareError = bad;
          if (!bad || !RETRYABLE.test(bad)) break;
          clickRetries++;
          await sleep(2000 * attempt);
        }
      }
      emailInfo.ready = ready;
      if (!ready) note(t, `Prepare preview did not get ready: "${emailInfo.prepareError}"`);
      await page.waitForTimeout(800);
      // the Subject field holds the shared template; the marked subject is in the per-program preview, which lives in a
      // closed <details> until it is opened
      await email.locator("summary", { hasText: "Preview the full message for one program" }).click().catch(() => undefined);
      const pre = email.locator('pre[aria-label="Message preview"]');
      await pre.first().waitFor({ timeout: 30_000 }).catch(() => undefined);
      if (await pre.count()) {
        const lines = (await pre.first().innerText()).split("\n").filter((l) => l.trim());
        emailInfo.toLine = lines.find((l) => l.startsWith("To:")) ?? "";
        emailInfo.subjectLine = lines.find((l) => l.startsWith("Subject:")) ?? "";
        const at = lines.findIndex((l) => l.startsWith("Subject:"));
        emailInfo.firstBodyLine = at >= 0 ? lines[at + 1] ?? "" : "";
      }
      const attachmentNames = await email.locator("td .mono.small").allInnerTexts().catch(() => []);
      emailInfo.attachments = attachmentNames.map((x) => x.split(" · ")[0].trim()).filter((x) => /\.xlsx$/i.test(x));
      await shot(t, "5-email-panel.png");
      const zip2 = email.getByRole("button", { name: "Download zip + message" });
      if (!zip2Dl && (await zip2.count())) {
        zip2Dl = await download(zip2.first(), D.downloads);
        downloads.push({ label: "email_zip", ...zip2Dl });
      } else if (!zip2Dl) emailInfo.zip2 = "no 'Download zip + message' button (email configured?)";
    }
  }

  // ---- filed copies: wait for the build's outputs and the export's master, then read them back ----
  let files = [];
  const wantKinds = ["s3_rosters.xlsx", "assignments.xlsx", "conflict_sheets.xlsx", "section_capacity.xlsx", "schedule.xlsx", "school_master.xlsx", "section_roster.xlsx"];
  await until(async () => {
    files = (await get(`/api/files?termId=${term.id}`)).files;
    return wantKinds.every((k) => files.some((f) => f.kind === k));
  }, "the filed copies", 240_000).catch((e) => note(t, `${e.message} (continuing with what is on file)`));
  files = (await get(`/api/files?termId=${term.id}`)).files;
  const filed = [];
  for (const f of files) {
    const dest = join(D.filed, `${f.id}__${f.filename}`);
    try {
      const r = await fetchFiled(f.id, dest);
      filed.push({ id: f.id, kind: f.kind, source: f.source, listed: f.filename, header: r.name, path: dest, size: r.size });
    } catch (e) {
      filed.push({ id: f.id, kind: f.kind, source: f.source, listed: f.filename, header: "", path: "", error: e.message });
    }
  }
  const filedMaster = filed.filter((f) => f.kind === "school_master.xlsx" && f.path).sort((a, b) => (a.listed < b.listed ? 1 : -1))[0];

  // ---- openpyxl reads ----
  const spec = {
    uploadedMaster: masterPath,
    exportedMaster: masterDl.path,
    filedMaster: filedMaster?.path ?? null,
    assignments: version.assignments,
    unplaced: version.unplaced,
    runPrograms: run.programs,
    studentPrograms: Object.fromEntries(dataset.students.map((st) => [st.andrewId, st.program])),
    rosters: rostersDl.path,
    assignmentsBook: assignmentsDl.path,
    capacity: capacityDl.path,
    zips: [zipDl.path, ...(zip2Dl ? [zip2Dl.path] : [])],
    conflict: conflictDl.path,
    sections: dataset.sections,
    // round 9: one section's roster (the picked section), the zip of every section's, and the filed roster
    sectionRoster: rosterDl.path,
    sectionRosterKey: pickedKey,
    sectionRostersZip: rostersZipDl.path,
    filedRoster: filed.filter((f) => f.kind === "section_roster.xlsx" && f.path).sort((a, b) => (a.listed < b.listed ? 1 : -1))[0]?.path ?? null,
  };
  const specPath = join(D.work, "spec.json");
  writeFileSync(specPath, JSON.stringify(spec));
  const py = spawnSync(python, ["-I", join(here, "export_audit_check.py"), specPath], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (py.status !== 0) throw new Error(`export_audit_check.py failed: ${py.stderr.trim().split("\n").pop()}`);
  const R = JSON.parse(py.stdout);
  writeFileSync(join(D.work, "check.json"), JSON.stringify(R, null, 2));

  // ======== (a) names ========
  const dlNames = downloads.map((d) => d.name);
  const badDl = dlNames.filter((n) => !n.startsWith(prefix));
  report(t, "(a) download names carry the prefix", badDl.length === 0, `${dlNames.length - badDl.length}/${dlNames.length} downloads start with ${prefix} · e.g. "${dlNames[0]}"${badDl.length ? ` · without: ${badDl.join(", ")}` : ""}`);
  for (const [i, zp] of spec.zips.entries()) {
    const names = R[`zip${i}`].names;
    const bad = names.filter((n) => !n.split("/").pop().startsWith(prefix));
    const xlsxBad = bad.filter((n) => /\.xlsx$/i.test(n));
    report(t, `(a) names inside zip ${i + 1} (${downloads.find((d) => d.path === zp)?.label})`, xlsxBad.length === 0, `${names.length - bad.length}/${names.length} entries start with ${prefix} · e.g. "${names[0]}"${bad.length ? ` · without: ${bad.join(", ")}` : ""}`);
  }
  const filedBad = filed.filter((f) => !f.listed.startsWith(prefix) || (f.header && !f.header.startsWith(prefix)));
  const bySource = Object.entries(filed.reduce((m, f) => ({ ...m, [f.source]: (m[f.source] ?? 0) + 1 }), {})).map(([k, v]) => `${v} ${k}`).join(", ");
  report(t, "(a) filed copies carry the prefix (list + content-disposition)", filed.length > 0 && filedBad.length === 0 && filed.every((f) => f.path), `${filed.length - filedBad.length}/${filed.length} filed documents start with ${prefix} (${bySource}) · e.g. "${filed[0]?.listed}"${filedBad.length ? ` · without: ${filedBad.map((f) => f.listed).join(", ")}` : ""}${filed.some((f) => !f.path) ? ` · ${filed.filter((f) => !f.path).length} could not be downloaded` : ""}`);

  // ======== (b) school master ========
  const M = R.master;
  const mism = Object.values(M.mismatch).reduce((a, b) => a + b, 0);
  report(t, "(b) master cells = run's section or blank", mism === 0, `${M.cellsChecked} course cells over ${M.studentRows} student rows (${M.inRunRows} in the run, ${M.courseColumns} course columns): ${M.matched} written, ${M.cleared} cleared, ${M.exempt} EXEMPT kept, ${M.uncovered} outside the run kept, ${M.blankKept} blank kept · mismatches ${JSON.stringify(M.mismatch)}`);
  report(t, "(b) cleared count = the page's notice", M.cleared === clearedShown && M.overwritten === changedShown, `recomputed ${M.cleared} cleared / ${M.overwritten} changed · notice: "${masterNotice || "(no notice)"}" · download note: "${masterNote}"`);
  report(t, "(b) xl/workbook.xml calcPr fullCalcOnLoad=1", M.fullCalcOnLoad, `${M.calcPr || "(no calcPr)"}`);
  const wantDesc = [STAMP_TEXT[t], run.status === "draft" ? "DRAFT" : "", `Run #${run.number} v${version.version.number}`].filter(Boolean);
  report(t, "(b) docProps/core.xml dc:description marks the data", wantDesc.every((w) => M.description.includes(w)), `"${M.description}" (expected ${wantDesc.join(" · ")})`);
  report(t, "(b) no formulas added", M.formulasExported === M.formulasUploaded, `<f> in uploaded ${M.formulasUploaded}, exported ${M.formulasExported}`);
  // round 8.1: the reason line, the filed Master, and the light-yellow highlight on what the run changed
  report(t, "(b) reason line before a file + Use the Master sheet filed at Upload", masterInfo.reasonShown && masterInfo.filedButton === "ready" && masterInfo.usingLine === true, `reason line shown: ${masterInfo.reasonShown} · filed Master button: ${masterInfo.filedButton} · "Using … filed at Upload" line: ${masterInfo.usingLine ?? false}`);
  const H = M.highlight ?? {};
  const hlShown = Number((/(\d+) changed cells? highlighted/.exec(masterNote) || [])[1] ?? -1);
  report(t, "(b) highlight: new, changed and cleared cells light yellow, nothing else", H.expected > 0 && H.missing === 0 && H.extra === 0 && H.stylesFill && hlShown === H.expected, `${H.expected} expected (${H.new} new, ${H.changed} changed, ${H.cleared} cleared) · ${H.found} yellow · missing ${H.missing} · extra ${H.extra} · styles.xml fill: ${H.stylesFill} · download note says ${hlShown}`);
  // round 8.2 (F10): a draft's master opens on its red "<STAMP> · DRAFT" tab: last, the only tab selected, A1 the description
  const K = M.markTab ?? {};
  const wantTab = [STAMP_TEXT[t], run.status === "draft" ? "DRAFT" : run.status === "test" ? "TEST RUN" : ""].filter(Boolean).join(" · ");
  const opensShown = /It opens on its “([^”]+)” tab\./.exec(masterNote)?.[1] ?? "";
  const markOk = K.last === wantTab && K.active === wantTab && JSON.stringify(K.selected) === JSON.stringify([wantTab]) && K.a1 === M.description && /C00000$/i.test(String(K.tabColor ?? "")) && opensShown === wantTab;
  report(t, "(b) mark tab: last, opens first, the only tab selected, A1 = the description", markOk, `tabs ${JSON.stringify(K.sheets)} · last "${K.last}" · opens on "${K.active}" · selected ${JSON.stringify(K.selected)} · A1 "${K.a1}" · tab colour ${K.tabColor} · download note names "${opensShown}" · expected "${wantTab}"`);
  if (M.filed) {
    report(t, "(b) filed master has blank name cells", M.filed.nameCellsFiled === 0 && M.filed.rows === M.studentRows && M.filed.idsEqualToUploaded === M.studentRows, `${M.filed.rows} rows · name cells: ${M.filed.nameCellsUploaded} in the upload → ${M.filed.nameCellsFiled} in the filed copy · ${M.filed.idsEqualToUploaded} IDs unchanged · filed name "${filedMaster.listed}" · description "${M.filed.description}"`);
  } else report(t, "(b) filed master has blank name cells", false, "no school_master.xlsx filed for this term");

  // ======== (c) rosters + assignments ========
  const lockedRows = version.assignments.filter((a) => a[3]).length;
  report(t, "(c) roster rows = assignment count", R.rosters.rosterRows === version.assignments.length, `${R.rosters.rosterRows} roster rows over ${R.rosters.sectionSheets} section sheets (Index sums ${R.rosters.indexStudents}) vs ${version.assignments.length} assignments · cover: ${JSON.stringify(R.rosters.cover)}`);
  report(t, "(c) assignments rows + locked = version", R.assignments.rows === version.assignments.length && R.assignments.locked === lockedRows, `${R.assignments.rows} rows, ${R.assignments.locked} locked vs version ${version.assignments.length} rows, ${lockedRows} locked · columns ${R.assignments.columns.join(",")}`);

  // ======== (c2) round 9: rosters for professors ========
  const SR = R.sectionRoster;
  const inKey = version.assignments.filter((a) => a[2] === pickedKey);
  const placeholders = inKey.filter((a) => /^row\d{4,}$/.test(a[0])).length;
  report(t, "(c2) one section's roster: rows, CMU emails, Cover stamp, Section sheet", !!SR && SR.columns && SR.rows === inKey.length && SR.idsMatch && SR.emailsOk === inKey.length - placeholders && SR.blankEmails === placeholders && SR.cover.includes(STAMP_TEXT[t]) && SR.sectionStudents === inKey.length && rosterDl.name.startsWith(`${prefix}${pickedKey} roster_`), `${SR?.rows ?? 0} rows vs ${inKey.length} placements in the picked section (${placeholders} placeholder ID(s): ${SR?.blankEmails ?? "?"} without an email) · ${SR?.emailsOk ?? 0} @andrew.cmu.edu addresses · IDs match: ${SR?.idsMatch} · sheets ${JSON.stringify(SR?.sheets)} · columns ${JSON.stringify(SR?.columns)} · cover ${JSON.stringify(SR?.cover)} · file "${rosterDl.name}"`);
  const RZ = R.sectionRostersZip;
  const withStudents = [...new Set(version.assignments.map((a) => a[2]))].sort();
  const wantNames = withStudents.map((k) => `${prefix}${k} roster.xlsx`).sort();
  report(t, "(c2) all sections (zip): one roster per section with students, rows add up", !!RZ && JSON.stringify(RZ.names) === JSON.stringify(wantNames) && RZ.rows === version.assignments.length && RZ.stamped === RZ.names.length, `${RZ?.names.length ?? 0} entries vs ${wantNames.length} sections with students · ${RZ?.rows ?? 0} rows vs ${version.assignments.length} placements · ${RZ?.stamped ?? 0} stamped "${STAMP_TEXT[t]}" · e.g. "${RZ?.names[0] ?? ""}" · zip "${rostersZipDl.name}"`);
  const filedZip = filed.filter((f) => f.kind === "section_rosters.zip").length;
  report(t, "(c2) the roster is filed (named for its section), the zip is not", !!R.filedRoster && R.filedRoster.rows === inKey.length && filedZip === 0 && filed.some((f) => f.kind === "section_roster.xlsx" && f.listed.includes(`section_roster-${pickedKey.replace(/[^\w.-]+/g, "-")}`)), `filed roster rows ${R.filedRoster?.rows ?? "none"} · ${filedZip} filed zip(s) · e.g. "${filed.find((f) => f.kind === "section_roster.xlsx")?.listed ?? ""}"`);

  // ======== (u) round 9: units against the target in the advisor workbooks ========
  const ZU = R.zip0;
  const pySlug = (text) => text.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "export"; // webapi._slug
  const unitRows = Object.entries(ZU.below ?? {}).map(([name, b]) => {
    const p = dataset.programs.find((x) => name.endsWith(".xlsx") && name.split("/").pop().startsWith(`${prefix}advisor_${pySlug(x.name)}_${pySlug(term.name)}_`));
    return { name, program: p?.name ?? name, ...b, expected: p ? belowTargetCount(dataset, version.assignments, [p.name]) : -1 };
  });
  const unitBad = unitRows.filter((u) => u.cover !== u.expected || u.flagged !== u.expected || u.filled !== u.expected);
  report(t, "(u) advisor workbooks: below-target Cover line = flagged rows = red rows = units.ts", unitRows.length > 0 && unitBad.length === 0, `${unitRows.length} workbooks · below target per program ${unitRows.map((u) => `${u.program} ${u.cover}/${u.flagged}/${u.filled} (units.ts ${u.expected})`).join(", ")}${unitBad.length ? ` · mismatched: ${unitBad.map((u) => u.program).join(", ")}` : ""}`);

  // ======== (d) over max ========
  const over = overMaxSections(dataset.sections, version.assignments);
  const overKeys = over.map((o) => o.key).sort();
  const capOver = R.capacity.overMax;
  report(t, "(d) section_capacity OVER MAX rows = over-max rule", JSON.stringify(capOver) === JSON.stringify(overKeys), `${capOver.length} OVER MAX rows of ${R.capacity.rows} vs ${overKeys.length} from over-max.ts${over.length ? ` · e.g. ${over[0].key} (${overMaxText(over[0])})` : ""}`);
  // the advisor workbooks' "Over max" sheets: each program lists the over-max sections of its core courses or with its students
  const studentProgram = new Map(dataset.students.map((s) => [s.andrewId, s.program]));
  const inRunPrograms = new Set([...version.assignments, ...version.unplaced].map((r) => studentProgram.get(r[0])).filter(Boolean));
  const relevant = new Set();
  for (const p of dataset.programs) {
    if (!inRunPrograms.has(p.name)) continue;
    const core = new Set(p.coreCourses);
    for (const s of dataset.sections) if (core.has(s.course)) relevant.add(`${s.course} ${s.section}`);
    for (const a of version.assignments) if (studentProgram.get(a[0]) === p.name) relevant.add(a[2]);
  }
  const expectedUnion = overKeys.filter((k) => relevant.has(k));
  const Z = R.zip0;
  report(t, "(d) advisor 'Over max' sheets (zip) = over-max rule for their programs", JSON.stringify(Z.overMaxUnion) === JSON.stringify(expectedUnion), `${Z.advisorBooks} advisor workbooks · ${Z.overMaxUnion.length} distinct Over max rows (per book: ${Object.values(Z.perBook).join("/")}) vs ${expectedUnion.length} expected of ${overKeys.length} over-max sections`);

  // ======== (e) conflict sheets ========
  const C = R.conflict;
  const cm = Object.values(C.mismatch).reduce((a, b) => a + b, 0);
  report(t, "(e) conflict sheets Day/Review/Also meets order + regenerated Cover", cm === 0 && C.regenerated && C.unknownSections === 0 && C.rows > 0, `${C.rows} rows on ${C.sheets} program tabs (${C.withReview} with a Review meeting, ${C.withAlso} with Also meets, ${C.unknownSections} not in the dataset) · mismatches ${JSON.stringify(C.mismatch)} · Cover: "${C.cover}"`);

  emailInfo.zip2Check = R.zip1 ? { books: R.zip1.advisorBooks, message: R.zip1.names.some((n) => /message_to_paste\.txt$/.test(n)) } : null;
  return { downloads, filed, emailInfo, masterNotice, masterNote, masterInfo, R };
}

/** (d) with real numbers. The synthetic data has no section over its max, so this posts a copy of the run's dataset
 *  whose outside-run seats (`enrolled`) push sections over: three on their own, one pair through a shared room and
 *  time (round 9, QA D1: held against the shared max, the sum of the two maxes; p fits alone, and is over only through
 *  the pair). A run reusing the head version's placements goes on that copy,
 *  then the Export page's section capacity workbook and program zip for it are checked against over-max.ts. */
async function overMaxExtension(t, ctx) {
  const { term, run, version } = ctx;
  const D = dirs[t];
  const meta = await get(`/api/terms/${term.id}/datasets/${run.datasetId}`);
  const changed = structuredClone(meta.dataset);
  const placed = new Map();
  for (const a of version.assignments) placed.set(a[2], (placed.get(a[2]) ?? 0) + 1);
  const keyOf = (s) => `${s.course} ${s.section}`;
  const usable = changed.sections.filter((s) => s.capacity > 0 && (placed.get(keyOf(s)) ?? 0) > 0 && s.room && !/\b(TBA|TBD|REMOTE|ONLINE)\b/i.test(s.room));
  if (usable.length < 5) throw new Error(`only ${usable.length} sections with a max, a room and placed students`);
  const solo = usable.slice(0, 3);
  for (const s of solo) s.enrolled = s.capacity + 2; // outside seats alone exceed the max
  const [p, q] = usable.slice(3, 5);
  q.room = p.room;
  q.mini = p.mini;
  q.meetings = structuredClone(p.meetings);
  q.capacity = p.capacity;
  p.enrolled = Math.max(0, p.capacity - (placed.get(keyOf(p)) ?? 0) - 1); // fits alone
  q.enrolled = Math.max(0, q.capacity - (placed.get(keyOf(q)) ?? 0) + 3); // 3 past its own max: the pair is 2 over the shared max
  const saved = await call("POST", `/api/terms/${term.id}/datasets`, { dataset: changed, importReport: { errors: [], warnings: [] }, inputs: meta.inputs });
  if (saved.status !== 201 || !saved.body.datasetId) throw new Error(`save dataset copy: ${saved.status} ${JSON.stringify(saved.body).slice(0, 160)}`);
  const created = await call("POST", `/api/terms/${term.id}/runs`, {
    kind: "engine", datasetId: saved.body.datasetId, settings: run.settings, programs: run.programs, label: "v2 over-max check",
    baseRunId: term.headRunId, source: null, assignments: version.assignments, unplaced: version.unplaced, summary: run.summary, warnings: [],
  });
  if (created.status !== 201) throw new Error(`create run on the copy: ${created.status} ${JSON.stringify(created.body).slice(0, 160)}`);
  const run2 = created.body.run;
  const expected = overMaxSections(changed.sections, version.assignments);
  const expectedKeys = expected.map((o) => o.key).sort();
  await goto(`${BASE}/exports`);
  await selectTerm(term.id);
  const zipBtn = page.getByRole("button", { name: "Download all program files (zip)" });
  await zipBtn.waitFor({ timeout: 120_000 });
  await until(() => zipBtn.isEnabled(), "the Export page to load the run", 120_000);
  await until(async () => (await page.getByText(`Run #${run2.number}`).count()) > 0, `Run #${run2.number} on the Export page`, 60_000).catch(() => undefined);
  await shot(t, "6-exports-over-max-run.png");
  const capBtn = page.getByRole("button", { name: "Section capacity (Excel)" });
  const capDl = await download(capBtn, D.downloads);
  await afterExport(capBtn).catch(() => undefined);
  const zipDl = await download(zipBtn, D.downloads);
  await afterExport(zipBtn).catch(() => undefined);
  const specPath = join(D.work, "spec-over-max.json");
  writeFileSync(specPath, JSON.stringify({ capacity: capDl.path, zips: [zipDl.path] }));
  const py = spawnSync(python, ["-I", join(here, "export_audit_check.py"), specPath], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (py.status !== 0) throw new Error(`export_audit_check.py failed: ${py.stderr.trim().split("\n").pop()}`);
  const R = JSON.parse(py.stdout);
  writeFileSync(join(D.work, "check-over-max.json"), JSON.stringify(R, null, 2));
  const capOver = R.capacity.overMax;
  const shared = expected.filter((o) => o.sharedWith.length).length;
  report(t, "(d) section_capacity OVER MAX rows = over-max rule (seats raised: 3 solo + 1 shared-room pair)", JSON.stringify(capOver) === JSON.stringify(expectedKeys) && expectedKeys.length >= 5, `Run #${run2.number} on the dataset copy: ${capOver.length} OVER MAX rows of ${R.capacity.rows} vs ${expectedKeys.length} from over-max.ts (${shared} via a shared room) · e.g. ${expected[0] ? `${expected[0].key} (${overMaxText(expected[0])})` : "none"} · file "${capDl.name}"`);
  const studentProgram = new Map(changed.students.map((s) => [s.andrewId, s.program]));
  const inRunPrograms = new Set([...version.assignments, ...version.unplaced].map((r) => studentProgram.get(r[0])).filter(Boolean));
  const relevant = new Set();
  for (const pr of changed.programs) {
    if (!inRunPrograms.has(pr.name)) continue;
    const core = new Set(pr.coreCourses);
    for (const s of changed.sections) if (core.has(s.course)) relevant.add(keyOf(s));
    for (const a of version.assignments) if (studentProgram.get(a[0]) === pr.name) relevant.add(a[2]);
  }
  const expectedUnion = expectedKeys.filter((k) => relevant.has(k));
  const Z = R.zip0;
  report(t, "(d) advisor 'Over max' sheets (zip) = over-max rule for their programs (seats raised)", JSON.stringify(Z.overMaxUnion) === JSON.stringify(expectedUnion) && expectedUnion.length > 0, `${Z.advisorBooks} advisor workbooks · ${Z.overMaxUnion.length} distinct Over max rows (per book: ${Object.values(Z.perBook).join("/")}) vs ${expectedUnion.length} expected of ${expectedKeys.length} over-max sections · zip "${zipDl.name}"`);
}

// ---------- run ----------
const argOf = (flag) => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : null);
const onlyOverMax = argOf("--over-max-term");
/** `--term <id or name>`: resume on a test term an earlier pass built (its Upload step done): the Export page checks,
 *  the email panel and the over-max extension, with the same synthetic Master the pass uploaded (regenerated here). */
const resumeTerm = argOf("--term");
/** (g) the Test term's email panel: no recipient filled in, the notice says so, the prepared subject starts with [TEST DATA]. */
function reportEmail(E) {
  const toEmpty = (E.toValues ?? []).every((v) => !v.trim());
  report("test", "(g) email To fields empty + notice", E.present && E.toCount > 0 && toEmpty && /recipients are not filled in/.test(E.testNotice ?? ""), `${E.toCount ?? 0} To field(s), ${(E.toValues ?? []).filter((v) => v.trim()).length} filled · notice: "${E.testNotice}" · preview To line: "${E.toLine ?? ""}"`);
  report("test", "(g) zip + message downloads without Prepare preview (it prepares the workbooks)", E.zipEnabledBeforePrepare === true && (E.zip2Check?.books ?? 0) > 0 && E.zip2Check?.message === true, `enabled before Prepare preview: ${E.zipEnabledBeforePrepare} · ${E.zip2Check?.books ?? 0} advisor workbook(s) · message_to_paste.txt: ${E.zip2Check?.message ?? false}${E.zip2 ? ` · ${E.zip2}` : ""}`);
  report("test", "(g) email subject starts with [TEST DATA]", /^Subject: \[TEST DATA\] /.test(E.subjectLine ?? ""), `preview "${E.subjectLine ?? "(no preview)"}" · subject input "${E.subjectInput ?? ""}" · first body line "${E.firstBodyLine ?? ""}" · attachments: ${(E.attachments ?? []).length}, e.g. "${(E.attachments ?? [])[0] ?? ""}"${E.prepareError ? ` · prepare error: "${E.prepareError}"` : ""}`);
}
let failed = false;
try {
  await signIn(page, EMAIL);
  idToken = (await signInIdp("seed-admin", EMAIL, "Team Admin")).idToken;
  const me = await get("/api/me");
  note("setup", `signed in as the seeded admin (role ${me.role ?? me.me?.role ?? "?"}) · stamp ${stamp}`);

  if (onlyOverMax || resumeTerm) {
    const wanted = onlyOverMax || resumeTerm;
    const { terms } = await get("/api/terms");
    const found = terms.find((x) => x.id === wanted) ?? terms.find((x) => x.name === wanted);
    if (!found) throw new Error("--term / --over-max-term: no such term (id or exact name)");
    const ctx = await readRun(found.id);
    note("test", `resuming on "${ctx.term.name}" (dataMode ${ctx.term.dataMode}, head Run #${ctx.run.number}, ${ctx.version.assignments.length} rows)`);
    if (resumeTerm) {
      if (ctx.term.dataMode !== "test") throw new Error("--term resumes a test term only (the synthetic term's master comes from the demo loader)");
      const out = await stage("test", "exports", () => exportsFor("test", ctx, SCHOOL_FILES[3]));
      reportEmail(out.emailInfo);
    }
    await stage("test", "over-max extension", () => overMaxExtension("test", ctx));
    throw Object.assign(new Error("done"), { done: true });
  }

  // ===== term 1: synthetic, demo workbooks, Master letters kept =====
  const synthName = `Spring 2004 v2 synth ${stamp}`;
  const c1 = await call("POST", "/api/terms", { season: "Spring", year: 2004, name: synthName, dataMode: "synthetic" });
  if (c1.status !== 201) throw new Error(`POST /api/terms (synthetic): ${c1.status} ${JSON.stringify(c1.body).slice(0, 200)}`);
  const synthId = c1.body.term.id;
  note("synthetic", `term "${synthName}" created (dataMode synthetic)`);
  const b1 = await stage("synthetic", "convert + build", () => convertAndBuild("synthetic", synthId, { keep: true }));
  note("synthetic", `${b1.picked} program code(s) confirmed · ${b1.answered} choice click(s) · switch was ${b1.wasChecked ? "on" : "off"} by default · "${b1.policyLine}"`);
  if (!demoMasterBytes) throw new Error("the engine's school_synth response was not captured (no demo Master bytes)");
  const demoMasterPath = join(dirs.synthetic.work, "uploaded_master.xlsx");
  writeFileSync(demoMasterPath, demoMasterBytes);
  const ctx1 = await readRun(synthId);
  {
    const { run, version } = ctx1;
    const locked = version.assignments.filter((a) => a[3]).length;
    const keptLine = (run.warnings ?? []).find((w) => /kept as locked/.test(w)) ?? "";
    const n = Number((/^(\d+) placements? from the Master sheet kept as locked/.exec(keptLine) || [])[1]);
    const kept = run.seededFromMaster?.kept;
    report("synthetic", "(f) kept letters: locked rows = seededFromMaster.kept = warning N", kept !== undefined && kept > 0 && locked === kept && n === kept, `Run #${run.number} v${version.version.number}: ${locked} locked of ${version.assignments.length} rows · seededFromMaster ${JSON.stringify(run.seededFromMaster ?? null)} · warning: "${keptLine || "(none)"}"`);
  }
  await stage("synthetic", "exports", () => exportsFor("synthetic", ctx1, demoMasterPath));

  // ===== term 2: test, synthetic school workbooks uploaded, re-sectioned =====
  const testName = `Fall 2005 v2 test ${stamp}`;
  const c2 = await call("POST", "/api/terms", { season: "Fall", year: 2005, name: testName, dataMode: "test" });
  if (c2.status !== 201) throw new Error(`POST /api/terms (test): ${c2.status} ${JSON.stringify(c2.body).slice(0, 200)}`);
  const testId = c2.body.term.id;
  note("test", `term "${testName}" created (dataMode test) · 4 school workbooks (36 students) from write_school_workbooks`);
  const b2 = await stage("test", "convert + build", () => convertAndBuild("test", testId, { keep: false, files: SCHOOL_FILES }));
  note("test", `${b2.picked} program code(s) confirmed · ${b2.answered} choice click(s) · switch was ${b2.wasChecked ? "on" : "off"} by default, turned off · "${b2.policyLine}"`);
  const ctx2 = await readRun(testId);
  {
    const { run, version } = ctx2;
    const locked = version.assignments.filter((a) => a[3]).length;
    report("test", "(f-control) re-sectioned build keeps nothing locked", locked === 0 && !run.seededFromMaster, `Run #${run.number} v${version.version.number}: ${locked} locked of ${version.assignments.length} rows · seededFromMaster ${JSON.stringify(run.seededFromMaster ?? null)} · ${(run.warnings ?? []).filter((w) => /kept as locked/.test(w)).length} kept-as-locked warning(s)`);
  }
  const out2 = await stage("test", "exports", () => exportsFor("test", ctx2, SCHOOL_FILES[3]));
  reportEmail(out2.emailInfo);
  await stage("test", "over-max extension", () => overMaxExtension("test", ctx2));
} catch (e) {
  if (!e?.done) {
    failed = true;
    console.error(`FAIL  ${redact(e instanceof Error ? e.stack ?? e.message : String(e))}`);
    await page.screenshot({ path: join(OUT, "failure.png"), fullPage: true }).catch(() => undefined);
  }
} finally {
  await browser.close();
}
const fails = results.filter((r) => !r.ok);
console.log(`\n${results.length - fails.length} PASS · ${fails.length} FAIL${failed ? " · aborted" : ""} · ${clickRetries} click(s) retried after an activity-log / busy notice`);
writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
process.exit(fails.length || failed ? 1 : 0);
