// V3 verifier for the Ask drawer and its Undo-later feature (round 8: QA A1–A12, U11), on the LOCAL stack only.
//   node scripts/verify/ask_script.mjs
// Creates a synthetic term "Spring 2004 v3ask <stamp>" by API, builds it from the fake demo workbooks on /upload in a
// real browser signed in as admin@example.edu (as scripts/e2e.mjs round 8 does; the keep-the-letters switch stays on),
// then runs 22 prompts: through POST /api/assistant/ask as admin and, where marked [UI], through the Ask drawer.
// Prints PASS/FAIL per prompt with counts and a table at the end. Never prints a student's name or an email: every
// line is redacted against the term's dataset. Screenshots go under V3_SHOTS (default: the session scratchpad's v3/).
// Needs editor@example.edu as an editor (added through /api/access when missing). Leaves the term in place.
// Round 9: the drawer is a panel docked on the right, opened through the fixed "Ask" button in the page header (the
// header bar, .main-bar); openAsk checks there is no other Ask button (no floating one) and that the panel is not modal.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// .env.local -> process.env (same rules as scripts/e2e.mjs: variables already set win).
const envFile = join(root, ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}
const BASE = process.env.E2E_BASE_URL || "http://127.0.0.1:3000";
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const LOCAL = ["127.0.0.1", "localhost"];
const isLocal = (url) => LOCAL.includes(new URL(url).hostname);
if (!isLocal(BASE) || !isLocal(`http://${AUTH}`) || !process.env.FIRESTORE_EMULATOR_HOST) {
  console.error("ask_script: refusing to run: the app and Auth must be local and FIRESTORE_EMULATOR_HOST must be set.");
  process.exit(2);
}
const SHOTS = process.env.V3_SHOTS || "/tmp/claude-0/-home-user-CMU-Student-Program-Scheduler/a9fe3970-1528-568f-86d6-46b2bd1882ec/scratchpad/v3";
mkdirSync(SHOTS, { recursive: true });

// ---------- small helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, msg) => {
  if (!ok) throw new Error(msg);
};
async function until(fn, what, timeout = 60_000) {
  for (const t0 = Date.now(); Date.now() - t0 < timeout; await sleep(250)) {
    if (await fn().catch(() => false)) return;
  }
  throw new Error(`timed out waiting for ${what}`);
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------- redaction: no name, no ID, no email in the output ----------
let redactions = [];
function setRedaction(students) {
  const ids = students.map((s) => s.andrewId).filter(Boolean);
  const names = students.flatMap((s) => {
    const n = String(s.name ?? "").trim().replace(/\s+/g, " ");
    if (!n) return [];
    const w = n.split(" ");
    // whole names, the "Last, First" form and each distinctive word (not the generic words synthetic names are made of)
    const GENERIC = new Set(["student", "students", "test", "demo", "sample", "fake", "name", "first", "last", "person", "user"]);
    return w.length >= 2 ? [n, `${w[w.length - 1]}, ${w.slice(0, -1).join(" ")}`, ...w.filter((x) => x.length >= 4 && !GENERIC.has(x.toLowerCase()))] : [n];
  });
  redactions = [];
  if (names.length) redactions.push([new RegExp(`\\b(?:${[...new Set(names)].sort((a, b) => b.length - a.length).map(esc).join("|")})\\b`, "gi"), "<name>"]);
  if (ids.length) redactions.push([new RegExp(`\\b(?:${ids.map(esc).join("|")})\\b`, "gi"), "<id>"]);
}
const redact = (text) => {
  let t = String(text).replace(/[\w.%+'-]+@[\w-]+(\.[\w-]+)+/g, "<email>");
  for (const [re, rep] of redactions) t = t.replace(re, rep);
  return t;
};
const log = (...a) => console.log(redact(a.join(" ")));

// ---------- results ----------
const results = [];
function record(n, title, ok, counts = "", reply = "") {
  results.push({ n, title, ok, counts, reply });
  log(`${ok ? "PASS" : "FAIL"}  ${n}. ${title}${counts ? ` · ${counts}` : ""}`);
  if (!ok && reply) log(`      reply: ${String(reply).replace(/\s+/g, " ").slice(0, 500)}`);
}
let page = null;
async function prompt(n, title, fn) {
  const t0 = Date.now();
  try {
    const r = await fn();
    record(n, `${title} (${((Date.now() - t0) / 1000).toFixed(1)} s)`, r.ok, r.counts, r.reply);
  } catch (e) {
    record(n, title, false, "error", e instanceof Error ? e.message : String(e));
    await page?.screenshot({ path: join(SHOTS, `fail-${n}.png`) }).catch(() => {});
  }
}

// ---------- API (tokens minted by the Auth emulator, as scripts/e2e.mjs does) ----------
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
const mint = async (sub, email, name) => (await signInIdp(sub, email, name)).idToken;
const BUSY = "The database was busy, so nothing was changed.";
let busyRetries = 0;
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
const admin = await mint("seed-admin", "admin@example.edu", "Team Admin");
check(admin, "the Auth emulator gave no admin token");
const call = (method, path, body) => callAs(admin, method, path, body);
const get = async (path) => {
  const r = await call("GET", path);
  if (r.status !== 200) throw new Error(`GET ${path.replace(/\/[A-Za-z0-9]{20,}/g, "/…")}: ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
  return r.body;
};

const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 12);
const termName = `Spring 2004 v3ask ${stamp}`;
let termId = "";
let runId = "";
/** The head state: {term, run, head: {version, assignments, unplaced}}. */
let cur = null;
async function refresh() {
  const { term } = await get(`/api/terms/${termId}`);
  const { run } = await get(`/api/terms/${termId}/runs/${term.headRunId}`);
  const head = await get(`/api/terms/${termId}/runs/${run.id}/versions/${run.headVersionId}`);
  cur = { term, run, head };
  return cur;
}
let ds = null;
let programOf = new Map();
const keyOf = (s) => `${s.course} ${s.section}`;
const letter = (key) => key.split(" ")[1];
const sectionsOf = (course) => ds.sections.filter((s) => s.course === course).map(keyOf).sort();
const coursesWithSections = () => [...new Set(ds.sections.map((s) => s.course))].sort();
const loadOf = (assignments, key) => assignments.filter((a) => a[2] === key).length;
const freeSeats = (assignments, key) => {
  const s = ds.sections.find((x) => keyOf(x) === key);
  return !s || !s.capacity ? Infinity : s.capacity - loadOf(assignments, key);
};
const rowsIn = (assignments, course, key) => assignments.filter((a) => a[1] === course && a[2] === key);
const ID_SHAPED = /^[A-Za-z][A-Za-z0-9._-]*\d[A-Za-z0-9._-]*$/;

/** Every API reply's `source` (prompt 19). */
const sources = [];
/** POST /api/assistant/ask as admin on the head version (the drawer's body), with one wait on a 429. */
async function ask(request, extra = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await call("POST", "/api/assistant/ask", { request, termId, runId, versionId: cur.head.version.id, ...extra });
    if (r.status === 429 && attempt === 0) {
      const wait = Math.min(Number((/in (\d+)s/.exec(r.body.error ?? "") ?? [])[1] ?? 60), 900);
      log(`      (Ask quota hit: waiting ${wait} s)`);
      await sleep(wait * 1000 + 1000);
      continue;
    }
    if (r.status === 200) sources.push(r.body.source);
    return r;
  }
}
const versionsPath = () => `/api/terms/${termId}/runs/${runId}/versions`;
const applyPlanOnce = (token, pl, req, confirm) =>
  callAs(token, "POST", versionsPath(), {
    kind: "batch",
    baseVersionId: pl.baseVersionId,
    reason: `Ask: ${req}`,
    actions: pl.rows.flatMap((r) => r.actions),
    ...(confirm ? { confirmOverCapacity: confirm } : {}),
    via: "ask",
    plan: { id: pl.id, request: req, intents: pl.intents },
  });
/** Policy G (2026-11-05): a plan over the max is confirmed with exactly the section keys the server's 400 over_capacity
 *  named as `pushed` (a bare `true` confirms nothing), as the Ask card does: one call, then one more with the keys. */
const applyPlan = async (token, pl, req) => {
  const first = await applyPlanOnce(token, pl, req, null);
  return first.status === 400 && first.body?.code === "over_capacity" && first.body.pushed?.length ? applyPlanOnce(token, pl, req, first.body.pushed) : first;
};
/** A hand move (Review's move panel body: the whole blobs, one pair changed) of `student`'s `course` to the first of
 *  `targets` the server accepts; null when none is. */
async function handMoveTo(token, student, course, targets, reason) {
  for (const to of targets) {
    await refresh();
    const { assignments, unplaced, version } = cur.head;
    const row = assignments.find((a) => a[0] === student && a[1] === course);
    if (!row || row[2] === to) continue;
    const rows = assignments.map((r) => (r === row ? [r[0], r[1], to, r[3]] : r));
    const r = await callAs(token, "POST", versionsPath(), { kind: "move", baseVersionId: version.id, reason, assignments: rows, unplaced, summary: version.summary, change: { student, course } });
    if (r.status === 201) {
      await refresh();
      return { ...r.body, student, course, from: row[2], to };
    }
    log(`      (hand move of ${student} ${course} → ${to}: ${r.status} ${String(r.body.error ?? "").slice(0, 100)})`);
  }
  return null;
}
/** A hand move of any row `pick` accepts (unlocked rows first) to another section of its course. */
async function handMoveAny(token, pick, reason, maxTries = 10) {
  await refresh();
  const { assignments } = cur.head;
  const candidates = assignments.filter((a) => pick(a) && sectionsOf(a[1]).length >= 2).sort((a, b) => Number(a[3]) - Number(b[3]));
  let tries = 0;
  for (const a of candidates) {
    const targets = sectionsOf(a[1])
      .filter((k) => k !== a[2] && freeSeats(assignments, k) >= 1)
      .sort((x, y) => freeSeats(assignments, y) - freeSeats(assignments, x));
    if (!targets.length) continue;
    if (tries++ >= maxTries) break;
    const moved = await handMoveTo(token, a[0], a[1], targets.slice(0, 2), reason);
    if (moved) return moved;
  }
  return null;
}

// ---------- browser ----------
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
page = await context.newPage();
page.setDefaultTimeout(60_000);
const shot = async (name) => {
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" }).catch(() => {});
  await page.screenshot({ path: join(SHOTS, name) }).catch(() => {});
};
/** Google sign-in through the Auth emulator's popup, on /signin. */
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
async function onTerm(path) {
  await page.goto(`${BASE}${path}`);
  await page.locator("#term-select").waitFor();
  if ((await page.locator("#term-select").inputValue()) !== termId) {
    await page.locator("#term-select").selectOption(termId);
    await until(async () => (await page.locator("#term-select").inputValue()) === termId, "the term on screen");
  }
}
const uiReplies = [];
page.on("response", (res) => {
  try {
    const u = new URL(res.url());
    if (u.pathname === "/api/assistant/ask" && res.request().method() === "POST") res.json().then((b) => uiReplies.push(b)).catch(() => {});
  } catch {
    /* not a URL we care about */
  }
});
const drawerOf = () => page.getByRole("dialog", { name: /Ask/ });
async function openAsk() {
  // round 9: through the header button, the only Ask button on the page
  check((await page.getByRole("button", { name: "Open Ask" }).count()) === 1, "more than one Ask button (a floating one?)");
  await page.locator(".main-bar").getByRole("button", { name: "Open Ask" }).click();
  const d = drawerOf();
  await d.waitFor();
  // docked and non-modal: the page beside it stays usable
  check(!(await page.locator("#ask-panel").evaluate((el) => el.matches(":modal"))), "the Ask panel opened as a modal");
  return d;
}
async function closeAsk() {
  await page.getByRole("button", { name: "Close Ask" }).click();
  await drawerOf().waitFor({ state: "hidden" });
}
async function askUI(drawer, text) {
  const n = uiReplies.length;
  const box = drawer.getByLabel(/^Ask (for a schedule change or a question|a question)$/);
  await box.fill(text);
  await box.press("Enter");
  await until(async () => uiReplies.length > n, "the drawer's reply", 120_000);
  await drawer.getByRole("status").waitFor({ state: "detached", timeout: 60_000 }).catch(() => {});
  await sleep(400);
  return uiReplies[uiReplies.length - 1];
}
const reviewVersions = () => page.locator("section.panel").filter({ has: page.locator("h2.panel-title", { hasText: /^Versions$/ }) });

// ---------- state shared between prompts ----------
let g4 = null; // the group move of prompt 4
let t5 = null; // the ID triple of prompt 5
let n13 = null; // the version number the drawer applied in 13
let state15 = null; // the plan, the editor's move and the undo of 15
let fromScheduleLabels = 0; // "from the schedule" labels seen in the drawer (19)
let otherActor = null; // the editor (or, failing membership, lead@example.edu)

try {
  log(`ask_script: term "${termName}" · screenshots in ${SHOTS}`);

  // ---------- setup: editor role, the term, the build ----------
  {
    const access = await call("GET", "/api/access");
    check(access.status === 200, `GET /api/access ${access.status}`);
    const row = (access.body.people ?? []).find((p) => p.email === "editor@example.edu");
    if (!row) check((await call("POST", "/api/access", { action: "add", email: "editor@example.edu", role: "editor" })).status === 201, "could not add the editor");
    else if (row.role !== "editor") check((await call("POST", "/api/access", { action: "update", email: "editor@example.edu", role: "editor" })).status === 200, "could not make the editor an editor");
    const editorTok = await mint("e2e-editor", "editor@example.edu", "Team Editor");
    const me = await callAs(editorTok, "GET", "/api/me");
    check(me.body.role === "editor", `editor@example.edu is ${me.body.role}`);
    const rowNow = ((await call("GET", "/api/access")).body.people ?? []).find((p) => p.email === "editor@example.edu");
    otherActor = { email: "editor@example.edu", token: editorTok, word: "editor", labels: [...new Set([rowNow?.name, "editor", "Editor"].filter(Boolean))] };
  }
  {
    const created = await call("POST", "/api/terms", { season: "Spring", year: 2004, name: termName, dataMode: "synthetic" });
    check(created.status === 201, `POST /api/terms ${created.status} ${JSON.stringify(created.body).slice(0, 160)}`);
    termId = created.body.term.id;
    // can the editor reach this term (workspace membership)? else lead@example.edu stands in and the report says so
    const probe = await callAs(otherActor.token, "GET", `/api/terms/${termId}`);
    if (probe.status !== 200) {
      log(`      (editor@example.edu cannot read the new term: ${probe.status}; lead@example.edu stands in for the "changed since by" check)`);
      const leadTok = await mint("seed-lead", "lead@example.edu", "Scheduling Lead");
      const rowLead = ((await call("GET", "/api/access")).body.people ?? []).find((p) => p.email === "lead@example.edu");
      otherActor = { email: "lead@example.edu", token: leadTok, word: "lead", labels: [...new Set([rowLead?.name, "lead", "Lead"].filter(Boolean))], standIn: true };
    }
  }
  await signIn(page, "admin@example.edu");
  {
    const t0 = Date.now();
    await onTerm("/upload");
    await page.getByRole("button", { name: "Load fake demo workbooks" }).click();
    await page.getByText(/Fake demo files only/).waitFor();
    await page.getByRole("button", { name: "Convert only" }).click();
    await page.locator("#store-schedule").waitFor({ state: "attached", timeout: 180_000 });
    await page.getByText(/section cells read from the Students tab/).waitFor();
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
    const decideChoices = async () => {
      let clicks = 0;
      for (let round = 0; round < 40; round++) {
        await page.getByText("Saving…").first().waitFor({ state: "detached", timeout: 15_000 }).catch(() => {});
        const all = page.getByRole("button", { name: /^Either, fill by seats, for all/, disabled: false });
        const one = page.getByRole("button", { name: /: either, fill by seats$/, disabled: false });
        const none = page.getByRole("button", { name: /: neither, no sections this term$/, disabled: false });
        if (await all.count()) await all.first().click();
        else if (await one.count()) await one.first().click();
        else if (await none.count()) await none.first().click();
        else break;
        clicks++;
        await page.waitForTimeout(400);
      }
      return clicks;
    };
    const keep = page.getByLabel("Keep the section letters already in the Master sheet as locked placements");
    check(await keep.isChecked(), "the keep-the-letters switch is not on by default");
    // the Build gate re-reads the picks from the server: on a slow machine a click may not be saved yet when Build is
    // pressed ("N choices need you before building"), so wait for the panel to say every choice is made, then press
    // again when the build stops without reaching /results
    let built = false;
    for (let attempt = 0; attempt < 5 && !built; attempt++) {
      const clicks = await decideChoices();
      await page.getByText("Every course choice is made").first().waitFor({ timeout: 120_000 }).catch(() => {});
      await page.getByText("Saving…").first().waitFor({ state: "detached", timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(2500);
      const build = page.getByRole("button", { name: /^(Build schedule|Building…)$/ }).first();
      await build.click();
      const t0 = Date.now();
      let outcome = null;
      while (Date.now() - t0 < 420_000) {
        if (new URL(page.url()).pathname === "/results") {
          outcome = "results";
          break;
        }
        const txt = (await build.textContent().catch(() => "")) ?? "";
        if (Date.now() - t0 > 8_000 && /Build schedule/.test(txt)) {
          outcome = "refused";
          break;
        }
        await sleep(1000);
      }
      if (outcome === "results") built = true;
      else {
        check(outcome === "refused", "the build neither reached /results nor stopped");
        const note = await page.getByText(/need(?:s)? you|press Build schedule again/).first().textContent().catch(() => "");
        log(`      (build attempt ${attempt + 1}: ${clicks} choice click(s); refused: ${String(note).replace(/\s+/g, " ").slice(0, 160)})`);
      }
    }
    check(built, "the build never reached /results");
    await refresh();
    runId = cur.run.id;
    ({ dataset: ds } = await get(`/api/terms/${termId}/datasets/${cur.run.datasetId}`));
    programOf = new Map(ds.students.map((s) => [s.andrewId, s.program]));
    setRedaction(ds.students);
    const locked = cur.head.assignments.filter((a) => a[3]).length;
    log(`setup: built Run #${cur.run.number} v${cur.head.version.number} in ${((Date.now() - t0) / 1000).toFixed(0)} s · ${picked} program code(s) confirmed · ${ds.students.length} students · ${ds.sections.length} sections · ${cur.head.assignments.length} placements (${locked} locked) · ${cur.head.unplaced.length} unplaced · model key: ${(await call("GET", "/api/assistant/ask")).body.enabled ? "SET" : "none"}`);
  }
  const S1 = ds.sections.some((s) => keyOf(s) === "95-703 A") ? "95-703 A" : sectionsOf(coursesWithSections()[0])[0];
  const course1 = S1.split(" ")[0];
  if (S1 !== "95-703 A") log(`      (95-703 A is not a section of this dataset: ${S1} stands in)`);

  // ---------- 1 ----------
  await prompt(1, `"how many students are in ${S1}" → a count, source rules, no plan`, async () => {
    const r = await ask(`how many students are in ${S1}`);
    const a = r.body.answer ?? "";
    const n = Number((/:\s*(\d+)\s+students?/.exec(a) ?? [])[1]);
    const actual = loadOf(cur.head.assignments, S1);
    const ok = r.status === 200 && n === actual && r.body.source === "rules" && !r.body.plan;
    return { ok, counts: `answered ${n} (roster ${actual}) · source ${r.body.source} · plan ${r.body.plan ? "yes" : "none"}`, reply: a };
  });

  // ---------- 2 ----------
  await prompt(2, `"who is in ${S1}" → the roster, no IDs invented`, async () => {
    const r = await ask(`who is in ${S1}`);
    const a = r.body.answer ?? "";
    const roster = new Set(rowsIn(cur.head.assignments, course1, S1).map((x) => x[0]));
    const ids = new Set(ds.students.map((s) => s.andrewId));
    const listed = [...ids].filter((id) => new RegExp(`\\b${esc(id)}\\b`).test(a));
    const tokens = (a.match(/\b[A-Za-z][A-Za-z0-9._-]*\d[A-Za-z0-9._-]*\b/g) ?? []).filter((t) => !/^\d/.test(t));
    const invented = tokens.filter((t) => !ids.has(t));
    const ok = r.status === 200 && listed.length === roster.size && listed.every((id) => roster.has(id)) && invented.length === 0 && r.body.source === "rules" && !r.body.plan;
    const wording = /of your students/.test(a) ? ' · wording "of your students" (staff)' : "";
    return { ok, counts: `${listed.length} IDs listed, roster ${roster.size}, ${invented.length} unknown token(s)${wording} · source ${r.body.source}`, reply: a };
  });

  // ---------- 3 ----------
  await prompt(3, '"which sections are full" / "is anything over the max" → staff wording, rooms counted together', async () => {
    const out = [];
    // a section's load is the seats taken outside the run (enrolled) plus this run's students, rooms counted
    // together (src/lib/over-max.ts); round 8.1: staff Ask lists every section, not only the courses programs use
    const enrolledOf = (k) => ds.sections.find((x) => keyOf(x) === k)?.enrolled ?? 0;
    const overStored = cur.run.summary?.overCapacitySections;
    for (const q of ["which sections are full", "is anything over the max", "any section over its max?"]) {
      const r = await ask(q);
      const a = r.body.answer ?? "";
      const staff = /at or over (?:the|its) max/.test(a) && /sections sharing a room are counted together/.test(a);
      const lines = [...a.matchAll(/^(\d{2}-\d{3} [A-Za-z]\d{0,2}): (\d+) \/ (\d+) seats taken(?: \(with ([^)]+)\))?/gm)];
      let loadsOk = true;
      for (const [, key, shown, cap, withKeys] of lines) {
        const group = [key, ...(withKeys ? withKeys.split(", ") : [])];
        const sum = group.reduce((s, k) => s + loadOf(cur.head.assignments, k) + enrolledOf(k), 0);
        if (Number(shown) !== sum || Number(shown) < Number(cap)) loadsOk = false;
      }
      // the header's second count is the Dashboard's figure (Builder's decision 4, 2026-11-05): "; k are over their own
      // max" (or "1 is over its own max" / "none is over its own max"), "and N room(s) … past … seats" when a room is an
      // event of its own; left out when every listed section is over its own max and no room is
      const m = /; (\d+|none) (?:are|is) over (?:its|their) own max(?:,? (?:and|but) (\d+) rooms? (?:is|are) past)?/.exec(a);
      const overShown = m ? (m[1] === "none" ? 0 : Number(m[1])) + (m[2] ? Number(m[2]) : 0) : lines.length;
      const countOk = typeof overStored !== "number" || overShown === overStored;
      out.push({ q, a, ok: r.status === 200 && staff && loadsOk && countOk && r.body.source === "rules", n: lines.length, grouped: lines.filter((l) => l[4]).length, loadsOk, countOk, overShown });
    }
    const ok = out.every((o) => o.ok);
    return { ok, counts: out.map((o) => `"${o.q}": ${o.n} section(s) listed, ${o.grouped} sharing a room, loads ${o.loadsOk ? "agree" : "DISAGREE"}, ${o.overShown} over (stored summary ${overStored ?? "n/a"}${o.countOk ? "" : " DISAGREES"})`).join(" · "), reply: out.filter((o) => !o.ok).map((o) => o.a).join(" || ") };
  });

  // ---------- 4 ----------
  /** Every (program, course, section → other section) group with a student in it, best first: two-section courses
   *  first (the three-section ones stay whole for the ID triple of 15), then small groups that fit the target's seats.
   *  A locked row can be planned (locks are the Students page's; a plan re-checks seats and the week only). */
  function pickGroups(assignments) {
    const out = [];
    for (const course of coursesWithSections()) {
      const keys = sectionsOf(course);
      if (keys.length < 2) continue;
      for (const key of keys) {
        const by = new Map();
        for (const a of rowsIn(assignments, course, key)) {
          const p = programOf.get(a[0]);
          if (!p) continue;
          const e = by.get(p) ?? { n: 0, unlocked: 0 };
          e.n++;
          if (!a[3]) e.unlocked++;
          by.set(p, e);
        }
        for (const to of keys.filter((k) => k !== key)) {
          const free = freeSeats(assignments, to);
          if (free < 1) continue;
          for (const [program, e] of by) {
            const score = (keys.length === 2 ? 1000 : 0) + (e.n <= free ? 100 : 0) + (e.n <= 4 ? 20 : 0) + Math.min(free, 10) - e.n;
            out.push({ program, course, from: key, to, n: e.n, unlocked: e.unlocked, score });
          }
        }
      }
    }
    return out.sort((a, b) => b.score - a.score);
  }
  await prompt(4, '"move all <program> students in <course> <section> to <other letter>" → a plan of move rows', async () => {
    const groups = pickGroups(cur.head.assignments);
    check(groups.length, "no program with a student in a section of a course with two sections");
    let last = null;
    for (const g of groups.slice(0, 4)) {
      g.request = `move all ${g.program} students in ${g.course} ${letter(g.from)} to ${letter(g.to)}`;
      const r = await ask(g.request);
      const p = r.body.plan;
      last = { g, r, p };
      if (r.status === 200 && p && p.rows.length >= 1) break;
      log(`      (group ${g.course} ${letter(g.from)} → ${letter(g.to)}, ${g.n} student(s): ${p ? `${p.rows.length} row(s); ${p.skipped.map((s) => s.reason).join("; ").slice(0, 140)}` : r.body.answer})`);
    }
    const { g, r, p } = last;
    const ok = r.status === 200 && !!p && p.rows.length >= 1 && p.rows.every((row) => row.kind === "move") && r.body.source === "rules";
    if (ok) g4 = g;
    return { ok, counts: `group of ${g.n} (${g.unlocked} unlocked) in ${g.course} ${letter(g.from)} → ${letter(g.to)} · plan ${p?.rows.length ?? 0} row(s)${p ? ` (${p.rows.filter((x) => x.kind === "move").length} move)` : ""} · ${p?.skipped.length ?? 0} skipped · source ${r.body.source}`, reply: r.body.answer };
  });

  // ---------- 5 ----------
  function pickTriples(assignments) {
    const out = [];
    for (const course of coursesWithSections()) {
      const keys = sectionsOf(course);
      if (keys.length < 2) continue;
      for (const key of keys) {
        const rows = rowsIn(assignments, course, key).filter((a) => ID_SHAPED.test(a[0]));
        if (rows.length < 3) continue;
        const others = keys.filter((k) => k !== key).sort((x, y) => freeSeats(assignments, y) - freeSeats(assignments, x));
        if (freeSeats(assignments, others[0]) < 3) continue;
        const sorted = [...rows].sort((a, b) => Number(a[3]) - Number(b[3])).slice(0, 3);
        out.push({ course, from: key, to: others[0], others, rows: sorted, nSections: keys.length, locked: sorted.filter((a) => a[3]).length, free: freeSeats(assignments, others[0]) });
      }
    }
    return out.sort((a, b) => Number(b.nSections >= 3) - Number(a.nSections >= 3) || a.locked - b.locked || b.free - a.free);
  }
  await prompt(5, '"move <id1>, <id2> and <id3> to <section key>" → rows for those who can move, skipped rows with a reason', async () => {
    t5 = pickTriples(cur.head.assignments)[0];
    check(t5, "no section with three students and another section with three free seats");
    t5.ids = t5.rows.map((a) => a[0]);
    t5.request = `move ${t5.ids[0]}, ${t5.ids[1]} and ${t5.ids[2]} to ${t5.to}`;
    const r = await ask(t5.request);
    const p = r.body.plan;
    const covered = p ? p.rows.length + p.skipped.length : 0;
    const reasons = p ? p.skipped.every((s) => s.reason && s.reason.length > 3) : false;
    const ok = r.status === 200 && !!p && p.rows.length >= 1 && covered === 3 && reasons && r.body.source === "rules";
    return { ok, counts: `plan ${p?.rows.length ?? 0} row(s) · ${p?.skipped.length ?? 0} skipped${p?.skipped.length ? ` (${p.skipped.map((s) => s.reason).join("; ").slice(0, 120)})` : ""} · ${t5.locked} of the 3 rows locked · source ${r.body.source}`, reply: r.body.answer };
  });

  // ---------- 6 ----------
  // the documented rule (API_CONTRACT, CLIENT_GUIDE): an ID list is refused as a whole until every ID is in the term,
  // naming the unknown ones together, so nobody is moved on a list with a typo in it
  await prompt(6, "the same with one unknown ID appended → the unknown ID named, nothing planned until the list is right", async () => {
    const r = await ask(`move ${t5.ids[0]}, ${t5.ids[1]}, ${t5.ids[2]} and zz9999v3 to ${t5.to}`);
    const a = r.body.answer ?? "";
    const named = /zz9999v3/.test(a) && /in .+, Run #\d+/.test(a); // round 8.1: names the term and the run
    const planned = !!r.body.plan && r.body.plan.rows.length >= 1;
    return { ok: r.status === 200 && named && !planned, counts: `unknown ID named: ${named} · plan: ${planned ? `${r.body.plan.rows.length} row(s)` : "none (as documented)"} · source ${r.body.source}`, reply: a };
  });

  // ---------- 7 ----------
  await prompt(7, '"add <course> back for <id>" (a course not in the student\'s plan) → an add plan, or a refusal naming why', async () => {
    const have = new Map();
    for (const row of [...cur.head.assignments, ...cur.head.unplaced]) have.set(row[0], (have.get(row[0]) ?? new Set()).add(row[1]));
    let pick = null;
    for (const s of ds.students) {
      if (!ID_SHAPED.test(s.andrewId)) continue;
      const h = have.get(s.andrewId) ?? new Set();
      const c = coursesWithSections().find((x) => !h.has(x));
      if (c) {
        pick = { id: s.andrewId, course: c };
        break;
      }
    }
    check(pick, "every student has every course in their plan");
    const r = await ask(`add ${pick.course} back for ${pick.id}`);
    const p = r.body.plan;
    const a = r.body.answer ?? "";
    const added = !!p && p.rows.length >= 1 && p.rows.every((row) => row.kind === "add" && row.actions[0]?.kind === "add");
    const refused = (!p || !p.rows.length) && /Nothing to apply|isn't|is not|can't|cannot|already|stay manual/i.test(a) && (a.includes(pick.course) || a.includes(pick.id));
    return { ok: r.status === 200 && (added || refused) && r.body.source === "rules", counts: added ? `plan: ${p.rows.length} add row(s) (${p.rows.map((x) => x.note).join("; ")})` : refused ? `refusal: "${a.slice(0, 120)}"` : "neither a plan nor a refusal", reply: a };
  });

  // ---------- 8 ----------
  await prompt(8, `"how many students took ${course1} in <first two words of the term name>" → answered for this term`, async () => {
    const two = termName.split(" ").slice(0, 2).join(" ");
    const three = termName.split(" ").slice(0, 3).join(" ");
    const r = await ask(`how many students took ${course1} in ${two}`);
    const a = r.body.answer ?? "";
    const okA = r.status === 200 && a.includes(termName) && !/isn't on file/.test(a);
    const r2 = await ask(`how many students took ${course1} in ${three}`);
    const a2 = r2.body.answer ?? "";
    const okB = r2.status === 200 && a2.includes(termName) && !/isn't on file/.test(a2);
    const n = (/:\s*(\d+)\s+students?/.exec(a) ?? [])[1];
    return { ok: okA && okB, counts: `"${two}": ${okA ? `answered for this term (${n ?? "?"} students)` : "NOT this term"} · "${three}" (name prefix): ${okB ? "answered for this term" : "NOT this term"}`, reply: `${a} || ${a2}` };
  });

  // ---------- 9 ----------
  await prompt(9, '"compare with Fall 1999" → "Fall 1999 isn\'t on file. Terms on file: …"', async () => {
    const r = await ask("compare with Fall 1999");
    const a = r.body.answer ?? "";
    const ok = r.status === 200 && a.startsWith("Fall 1999 isn't on file. Terms on file: ");
    const listed = ok ? a.slice("Fall 1999 isn't on file. Terms on file: ".length).split(", ").length : 0;
    return { ok, counts: `${listed} term(s) listed · source ${r.body.source}`, reply: a };
  });

  // ---------- 10 ----------
  await prompt(10, '"asdf qwer zxcv" → the not-understood reply with three example forms', async () => {
    const r = await ask("asdf qwer zxcv");
    const a = r.body.answer ?? "";
    const head = "I didn't understand that. Try one of these: ";
    const examples = a.startsWith(head) ? a.slice(head.length).replace(/\.\s*$/, "").split(" · ").length : 0;
    return { ok: r.status === 200 && examples === 3 && !r.body.plan, counts: `${examples} example(s) · source ${r.body.source}`, reply: a };
  });

  // ---------- 11 ----------
  await prompt(11, 'typed "undo" → nothing is undone by typing; where Undo lives', async () => {
    const r = await ask("undo");
    const a = r.body.answer ?? "";
    const ok = r.status === 200 && /^Nothing is undone by typing\./.test(a) && /Undo on the plan card/.test(a) && /What Ask did/.test(a) && /Review › Versions/.test(a) && !r.body.plan;
    return { ok, counts: `names the plan card, What Ask did, Review and History: ${ok}`, reply: a };
  });

  // ---------- 12 ----------
  await prompt(12, "a change with a runId that is not the head run → plans are made on the working run", async () => {
    const req = g4?.request ?? `move all students in ${S1} to ${letter(sectionsOf(course1).find((k) => k !== S1) ?? `${course1} Z`)}`;
    const r = await ask(req, { runId: "v3NotTheHeadRun00" });
    const a = r.body.answer ?? "";
    return { ok: r.status === 200 && a.startsWith("Plans are made on the working run") && !r.body.plan, counts: `plan ${r.body.plan ? "yes" : "none"}`, reply: a };
  });

  // ---------- 20 ----------
  await prompt(20, '"move everyone in 95-703 A to B in <past term on file>" → changes are made on the term on screen', async () => {
    const terms = (await get("/api/terms")).terms.filter((t) => t.id !== termId && t.status !== "deleted");
    const unique = (t) => terms.filter((x) => x.season === t.season && x.year === t.year).length === 1;
    const past = terms.find((t) => t.status === "final" && unique(t)) ?? terms.find((t) => unique(t)) ?? terms[0];
    check(past, "no other term on file");
    const r = await ask(`move everyone in 95-703 A to B in ${past.name}`);
    const a = r.body.answer ?? "";
    const want = `Changes are made on the term on screen (${termName}); ${past.name} is `;
    return { ok: r.status === 200 && a.startsWith(want) && !r.body.plan, counts: `other term: ${past.status} · plan ${r.body.plan ? "yes" : "none"}`, reply: a };
  });

  // ---------- 13 [UI] ----------
  await prompt(13, "[UI] drawer: prompt 4's plan card, Apply, the chat survives closing and reopening", async () => {
    await onTerm("/review");
    await reviewVersions().locator("ol > li").first().waitFor({ timeout: 120_000 });
    const drawer = await openAsk();
    await shot("13-drawer-open.png");
    // round 9 (QA U9): an empty chat shows 3 or 4 example chips; the box starts empty and a chip fills it, sending nothing
    const chips = drawer.locator('[aria-label="Examples"] button');
    if (await chips.count()) {
      const box = drawer.getByLabel(/^Ask (for a schedule change or a question|a question)$/);
      check((await box.inputValue()) === "", "the Ask box is not empty on open");
      const n = await chips.count();
      check(n >= 3 && n <= 4, `${n} example chips`);
      const sent = uiReplies.length;
      const first = ((await chips.first().textContent()) ?? "").trim();
      await chips.first().click();
      check((await box.inputValue()) === first, "a chip did not fill the box");
      await sleep(400);
      check(uiReplies.length === sent, "a chip sent a question");
      await box.fill("");
    }
    const reply = await askUI(drawer, g4.request);
    check(reply.plan && reply.plan.rows.length >= 1, `the drawer got no plan: ${reply.answer ?? reply.error}`);
    const card = drawer.locator('[aria-label="Proposed changes"]').last();
    await card.waitFor();
    const rows = await card.locator("ul > li").count();
    fromScheduleLabels += await drawer.getByText("from the schedule", { exact: true }).count();
    await shot("13-plan-card.png");
    const applyBtn = card.getByRole("button", { name: /^Apply \d+ change/ });
    check(await applyBtn.isEnabled(), "Apply is disabled on a fresh plan");
    await applyBtn.click();
    const applied = drawer.getByText(/Applied as version \d+/).first();
    await applied.waitFor({ timeout: 120_000 });
    n13 = Number((await applied.textContent()).match(/version (\d+)/)[1]);
    await until(async () => (await reviewVersions().locator("ol > li").first().textContent())?.includes(`Version ${n13} ·`), "Review's Versions panel to list the applied version");
    const before = await drawer.locator('[role="log"] > div').count();
    await shot("13-applied.png");
    await closeAsk();
    const again = await openAsk();
    const after = await again.locator('[role="log"] > div').count();
    const stillThere = await again.getByText(g4.request, { exact: true }).count();
    await shot("13-reopened.png");
    await refresh();
    const okMoved = reply.plan.rows.every((row) => cur.head.assignments.some((a) => a[0] === row.student && a[1] === row.course && a[2] === row.to));
    return { ok: rows >= 1 && !!n13 && before === after && after >= 3 && stillThere >= 1 && okMoved, counts: `card ${rows} row(s) · applied as v${n13} · turns before close ${before}, after reopen ${after} · request still shown ${stillThere} · rows moved on the head ${okMoved}` };
  });

  // ---------- 14 [UI] ----------
  await prompt(14, "[UI] a stale card after an unrelated API move by the editor; Apply off; the server refuses it (409)", async () => {
    const drawer = drawerOf();
    if (!(await drawer.count())) await openAsk();
    const reverse = `move all ${g4.program} students in ${g4.course} ${letter(g4.to)} to ${letter(g4.from)}`;
    const reply = await askUI(drawer, reverse);
    check(reply.plan && reply.plan.rows.length >= 1, `no plan for the reverse move: ${reply.answer ?? reply.error}`);
    const stalePlan = reply.plan;
    const card = drawer.locator('[aria-label="Proposed changes"]').last();
    await card.waitFor();
    const applyBtn = card.getByRole("button", { name: /^Apply \d+ change/ });
    check(await applyBtn.isEnabled(), "Apply is disabled before the unrelated move");
    const planStudents = new Set(stalePlan.rows.map((r) => r.student));
    const moved = await handMoveAny(otherActor.token, (a) => !planStudents.has(a[0]), `v3: unrelated move by the ${otherActor.word}`);
    check(moved, "no unrelated hand move could be saved");
    const staleText = drawer.getByText(/Made for version \d+; the schedule has moved on/).first();
    await staleText.waitFor({ timeout: 90_000 });
    const text = (await staleText.textContent()) ?? "";
    await until(async () => applyBtn.isDisabled(), "Apply to be disabled", 20_000);
    await shot("14-stale-card.png");
    const r = await applyPlan(admin, stalePlan, reverse);
    const refused = r.status === 409;
    await closeAsk();
    return { ok: refused && /Made for version \d+; the schedule has moved on/.test(text), counts: `card: "${text}" · Apply disabled · ${otherActor.word}'s move v${moved.version.number} · server ${r.status} "${r.body.error ?? ""}"`, reply: JSON.stringify(r.body).slice(0, 200) };
  });

  // ---------- 15 (API) ----------
  await prompt(15, "API: Undo later end to end (3-row ID-list plan, the editor moves one, admin reverts)", async () => {
    await refresh();
    let triples = pickTriples(cur.head.assignments).filter((t) => t.nSections >= 3);
    // the demo (round 8.1) keeps few students per section: gather three in one section of a three-section course by
    // hand first (admin moves of students who take the course in another section), so the plan can have three rows
    for (const course of triples.length ? [] : coursesWithSections().filter((c) => sectionsOf(c).length >= 3)) {
      for (const from of sectionsOf(course)) {
        let need = 3 - rowsIn(cur.head.assignments, course, from).filter((a) => ID_SHAPED.test(a[0])).length;
        const outside = cur.head.assignments.filter((a) => a[1] === course && a[2] !== from && ID_SHAPED.test(a[0]));
        for (const row of outside) {
          if (need <= 0) break;
          if (await handMoveTo(admin, row[0], course, [from], "v3: gather three students in one section")) need--;
        }
        await refresh();
        triples = pickTriples(cur.head.assignments).filter((t) => t.nSections >= 3);
        if (triples.length) break;
      }
      if (triples.length) break;
    }
    check(triples.length, "no course with three sections and three students in one of them (even after gathering)");
    let got = null;
    let asked = 0;
    for (const t of triples.slice(0, 3)) {
      for (const row of t.rows.filter((a) => a[3])) {
        await refresh();
        const un = await call("POST", versionsPath(), { kind: "unlock", baseVersionId: cur.head.version.id, reason: "v3: unlock a kept letter", change: { student: row[0], course: row[1] } });
        check(un.status === 201, `unlock: ${un.status} ${JSON.stringify(un.body).slice(0, 160)}`);
      }
      await refresh();
      const ids = t.rows.map((a) => a[0]);
      for (const to of t.others.filter((k) => freeSeats(cur.head.assignments, k) >= 3)) {
        if (asked++ >= 5) break;
        const request = `move ${ids[0]}, ${ids[1]} and ${ids[2]} to ${to}`;
        const planned = await ask(request);
        if (planned.status === 200 && planned.body.plan?.rows.length === 3) {
          got = { t, ids, to, request, plan: planned.body.plan };
          break;
        }
        log(`      (candidate ${t.course} ${letter(t.from)} → ${letter(to)}: ${planned.body.plan?.rows.length ?? 0} row(s); ${(planned.body.plan?.skipped ?? []).map((s) => s.reason).join("; ").slice(0, 140) || planned.body.answer})`);
      }
      if (got) break;
    }
    check(got, "no ID-list plan with exactly three rows");
    const { ids, to } = got;
    const course = got.t.course;
    const from = got.t.from;
    const applied = await applyPlan(admin, got.plan, got.request);
    check(applied.status === 201, `apply: ${applied.status} ${JSON.stringify(applied.body).slice(0, 200)}`);
    const vPlan = applied.body.version;
    const okApply = vPlan.via === "ask" && vPlan.plan?.id === got.plan.id && vPlan.changes?.length === 3;
    const planRows = Object.fromEntries(ids.map((id) => [id, applied.body.assignments.find((a) => a[0] === id && a[1] === course)]));
    // the editor moves the first of them somewhere else (a third section)
    const thirds = got.t.others.filter((k) => k !== to);
    const edMove = await handMoveTo(otherActor.token, ids[0], course, thirds, `v3: the ${otherActor.word} moves one of them elsewhere`);
    check(edMove, "the editor could not move one of the three rows to a third section");
    // admin: undo the plan later
    const undone = await call("POST", `/api/terms/${termId}/changes/revert`, { versionId: vPlan.id });
    check(undone.status === 201, `revert: ${undone.status} ${JSON.stringify(undone.body).slice(0, 240)}`);
    const u = undone.body;
    const left = u.left ?? [];
    const okCounts = u.reverted === 2 && (u.alreadyBack ?? 0) === 0 && left.length === 1 && left[0].student === ids[0] && left[0].course === course;
    const whoRe = new RegExp(`changed since by (?:${otherActor.labels.map(esc).join("|")})`, "i");
    const okReason = /changed since by /.test(left[0]?.reason ?? "") && whoRe.test(left[0]?.reason ?? "");
    const after = await get(`${versionsPath()}/${u.versionId}`);
    const back = ids.slice(1).map((id) => after.assignments.find((a) => a[0] === id && a[1] === course));
    const okBack = back.every((row) => row && row[2] === from && row[3] === false);
    const movedRow = after.assignments.find((a) => a[0] === ids[0] && a[1] === course);
    const okMoved = !!movedRow && movedRow[2] === edMove.to;
    const v = after.version;
    const okVersion = v.via === "ask" && v.revertOf === vPlan.id && !!v.undoTargetId;
    const history = await get(`/api/terms/${termId}/changes?history=1`);
    const hPlan = history.items.find((i) => i.id === vPlan.id);
    const hUndo = history.items.find((i) => i.id === u.versionId);
    const okHistory = !!hPlan && hPlan.kind === "apply" && hPlan.undoneBy === u.versionId && hPlan.rows === 3 && !!hUndo && hUndo.kind === "undo";
    state15 = { vPlan, u, edMove, ids, course, from, to, planRows };
    const reasonShown = (left[0]?.reason ?? "").replace(/by .*$/, "by <actor>");
    return {
      ok: okApply && okCounts && okReason && okBack && okMoved && okVersion && okHistory,
      counts: `plan v${vPlan.number} (3 rows, via ask ${okApply}) · ${otherActor.word}'s move v${edMove.version.number}${otherActor.standIn ? " (lead stood in: the editor has no membership)" : ""} · undo v${v.number}: reverted ${u.reverted}, alreadyBack ${u.alreadyBack}, left ${left.length} ("${reasonShown}", actor label matched ${okReason}) · 2 rows back in ${letter(from)} unlocked ${okBack} · changed row left ${okMoved} · via/revertOf/undoTargetId ${okVersion} · history apply.undoneBy + undo ${okHistory}`,
      reply: JSON.stringify({ reverted: u.reverted, alreadyBack: u.alreadyBack, left: left.map((l) => l.reason) }),
    };
  });

  // ---------- 17 (API; before the undo of the undo, so the plan is still undone) ----------
  await prompt(17, 'API: revert again → 409 "Nothing to undo"; a version of another run → 404 "isn\'t in the current run"', async () => {
    check(state15, "15 did not run");
    const again = await call("POST", `/api/terms/${termId}/changes/revert`, { versionId: state15.vPlan.id });
    const ok1 = again.status === 409 && String(again.body.error ?? "").startsWith("Nothing to undo");
    const others = (await get("/api/terms")).terms.filter((t) => t.id !== termId && t.status !== "deleted");
    let foreign = null;
    for (const t of others) {
      const d = await call("GET", `/api/terms/${t.id}`);
      if (d.status === 200 && d.body.headRun?.headVersionId) {
        foreign = d.body.headRun.headVersionId;
        break;
      }
    }
    check(foreign, "no other run's version id on file");
    const other = await call("POST", `/api/terms/${termId}/changes/revert`, { versionId: foreign });
    const ok2 = other.status === 404 && /isn't in the current run/.test(other.body.error ?? "");
    return { ok: ok1 && ok2, counts: `again: ${again.status} "${again.body.error ?? ""}" · other run's version: ${other.status} "${other.body.error ?? ""}"`, reply: `${JSON.stringify(again.body)} || ${JSON.stringify(other.body)}` };
  });

  // ---------- 16 (API) ----------
  await prompt(16, "API: undo of the undo (kind undo on the undo version) → the rows return to the plan's state", async () => {
    check(state15, "15 did not run");
    const { ids, course, planRows, edMove, u } = state15;
    const r = await call("POST", versionsPath(), { kind: "undo", baseVersionId: u.versionId, reason: "v3: undo the undo" });
    check(r.status === 201, `undo: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    const rows = r.body.assignments;
    const okBack = ids.slice(1).every((id) => {
      const now = rows.find((a) => a[0] === id && a[1] === course);
      const was = planRows[id];
      return now && was && now[2] === was[2] && now[3] === was[3];
    });
    const third = rows.find((a) => a[0] === ids[0] && a[1] === course);
    const okThird = !!third && third[2] === edMove.to;
    return { ok: okBack && okThird, counts: `v${r.body.version.number} kind ${r.body.version.kind} · 2 rows back as the plan left them ${okBack} · the ${otherActor.word}'s row still in its section ${okThird}` };
  });

  // ---------- 18 [UI] ----------
  await prompt(18, "[UI] History › Versions: Undo this Ask change on the standing Ask version, none on the undone one; drawer's What Ask did", async () => {
    check(state15 && n13, "13 or 15 did not run");
    await onTerm("/history");
    const vBtn = page.getByRole("button", { name: /^Versions \(\d+\)$/ }).first();
    await vBtn.waitFor({ timeout: 120_000 });
    await vBtn.click();
    const table = page.getByRole("table", { name: /^Versions of Run #/ });
    await table.waitFor();
    await table.locator("tbody tr").first().waitFor();
    await until(async () => (await table.locator("tbody tr").count()) >= 3, "the versions table to fill");
    const hStanding = await table.getByRole("button", { name: `Undo this Ask change: version ${n13}` }).count();
    const hUndone = await table.getByRole("button", { name: `Undo this Ask change: version ${state15.vPlan.number}` }).count();
    const hUndoRow = await table.locator("tbody tr").filter({ hasText: `Undo Ask v${state15.vPlan.number}:` }).count();
    const hAll = await table.getByRole("button", { name: /^Undo this Ask change: version \d+$/ }).count();
    await shot("18-history-versions.png");
    // Review's Versions panel too
    await onTerm("/review");
    await reviewVersions().locator("ol > li").first().waitFor({ timeout: 120_000 });
    const rStanding = await reviewVersions().getByRole("button", { name: `Undo this Ask change: version ${n13}` }).count();
    const rUndone = await reviewVersions().getByRole("button", { name: `Undo this Ask change: version ${state15.vPlan.number}` }).count();
    // the drawer's "What Ask did"
    const drawer = await openAsk();
    const did = drawer.locator("details").filter({ hasText: /What Ask did/ });
    await did.waitFor();
    await did.locator("summary").click();
    await did.getByText(/Undone, saved as version \d+/).first().waitFor({ timeout: 90_000 });
    const items = did.locator('ul[aria-label="What Ask did"] > li');
    const nItems = await items.count();
    const undoneItems = await items.filter({ hasText: /Undone, saved as version \d+/ }).count();
    const undoneAsRight = await items.filter({ hasText: `Version ${state15.vPlan.number}` }).filter({ hasText: `Undone, saved as version ${state15.u.versionNumber}` }).count();
    const undoItems = await items.filter({ hasText: /Undo Ask v\d+:/ }).count();
    const standingUndo = await did.getByRole("button", { name: `Undo: version ${n13}` }).count();
    const undoneUndo = await did.getByRole("button", { name: `Undo: version ${state15.vPlan.number}` }).count();
    await shot("18-what-ask-did.png");
    await closeAsk();
    const ok = hStanding === 1 && hUndone === 0 && hUndoRow >= 1 && rStanding === 1 && rUndone === 0 && undoneAsRight === 1 && undoItems >= 1 && standingUndo === 1 && undoneUndo === 0;
    return { ok, counts: `History: Undo control on v${n13} ${hStanding}, on undone v${state15.vPlan.number} ${hUndone}, ${hAll} in all, undo row "Undo Ask v${state15.vPlan.number}:" ${hUndoRow} · Review: ${rStanding} / ${rUndone} · What Ask did: ${nItems} item(s), ${undoneItems} marked undone (version ${state15.vPlan.number} "Undone, saved as version ${state15.u.versionNumber}" ${undoneAsRight}), ${undoItems} undo item(s), Undo button on v${n13} ${standingUndo}, on v${state15.vPlan.number} ${undoneUndo}` };
  });

  // ---------- 19 ----------
  await prompt(19, 'no model key: every reply has source "rules"; the drawer says "from the schedule"', async () => {
    const enabled = (await call("GET", "/api/assistant/ask")).body.enabled;
    const uiSources = uiReplies.map((r) => r.source);
    const allRules = sources.length > 0 && sources.every((s) => s === "rules") && uiSources.every((s) => s === "rules");
    return { ok: enabled === false && allRules && fromScheduleLabels >= 1, counts: `model key ${enabled ? "SET" : "none"} · ${sources.length} API replies + ${uiSources.length} drawer replies, all "rules": ${allRules} · "from the schedule" labels seen: ${fromScheduleLabels}` };
  });

  // ---------- 22 (round 8.2, review §4.2; before 21, which saves a newer dataset) ----------
  /** The either/or pair the review asked about (90-713 A → 90-714 A in the demo build) when 90-713 A holds a student;
   *  else the same pair the other way (the demo keeps one or two students in the pair, wherever "Either" put them);
   *  else a stand-in: the pair of a placement group whose source section holds the most ID-shaped students. */
  function pickSwitchPair(assignments) {
    const has = (key) => ds.sections.some((s) => keyOf(s) === key);
    const held = (key) => rowsIn(assignments, key.split(" ")[0], key).filter((a) => ID_SHAPED.test(a[0])).length;
    if (has("90-713 A") && has("90-714 A")) {
      if (held("90-713 A")) return { from: "90-713 A", to: "90-714 A", standIn: false };
      if (held("90-714 A")) return { from: "90-714 A", to: "90-713 A", standIn: true };
    }
    let best = null;
    for (const g of ds.placementGroups ?? []) {
      for (const c1 of g.courses) {
        for (const c2 of g.courses.filter((c) => c !== c1 && sectionsOf(c).length)) {
          for (const from of sectionsOf(c1)) {
            const n = held(from);
            if (n >= 1 && (!best || n > best.n)) best = { from, to: sectionsOf(c2)[0], n, standIn: true };
          }
        }
      }
    }
    return best;
  }
  await prompt(22, '"move a, b, c, and d from 90-713 A to 90-714 A" (Oxford comma, review §4.2) → switch rows or reasons, never "I don\'t see"', async () => {
    await refresh();
    const pair = pickSwitchPair(cur.head.assignments);
    check(pair, "no 90-713 A / 90-714 A in this dataset, and no placement group with two students in one section to stand in");
    if (pair.standIn) log(`      (90-713 A / 90-714 A are not sections of this dataset: ${pair.from} → ${pair.to} stands in)`);
    const [c1, c2] = [pair.from.split(" ")[0], pair.to.split(" ")[0]];
    // the students the review named were ID-shaped and held the source section; those of a program whose cores list both
    // courses (the group applies to them) and who don't hold the target's course come first
    const cores = new Map((ds.programs ?? []).map((p) => [p.name, new Set(p.coreCourses ?? [])]));
    const eligible = (id) => (cores.get(programOf.get(id)) ?? new Set()).has(c2) && !cur.head.assignments.some((a) => a[0] === id && a[1] === c2);
    const pick = () =>
      rowsIn(cur.head.assignments, c1, pair.from)
        .map((a) => a[0])
        .filter((id) => ID_SHAPED.test(id))
        .sort((x, y) => Number(eligible(y)) - Number(eligible(x)))
        .slice(0, 4);
    let ids = pick();
    // fewer than four: gather students who take the source course in another of its sections (as 15 does)
    for (const row of cur.head.assignments.filter((a) => a[1] === c1 && a[2] !== pair.from && ID_SHAPED.test(a[0]))) {
      if (ids.length >= 4) break;
      if (await handMoveTo(admin, row[0], c1, [pair.from], "v3: gather students in one section for the list move")) ids = pick();
    }
    check(ids.length >= 1, `no ID-shaped student holds ${pair.from}`);
    // still fewer than two (the demo keeps one or two students in the pair): the list is filled with students of the run
    // who don't take the source course at all, as a real list often is; the plan skips them with a reason
    const holders = ids.length;
    for (const id of [...new Set(cur.head.assignments.map((a) => a[0]))]) {
      if (ids.length >= Math.max(2, Math.min(4, holders + 2))) break;
      if (ID_SHAPED.test(id) && !ids.includes(id) && !cur.head.assignments.some((a) => a[0] === id && a[1] === c1)) ids.push(id);
    }
    // round 8.2 fix (review finding 1): real Andrew IDs often hold no digit, and one such ID made the whole list "I don't
    // see"; when the run has one, the list takes it (a student in the source section first, else any student of the
    // run, whom the plan skips with a reason), so this prompt tries that case too. The demo workbooks' IDs (test001 …)
    // all hold a digit, and a synthetic one (x + 8 hex) only lacks one by chance, so on the demo build there is
    // usually none and the list stays as above.
    const noDigit = (id) => /^[A-Za-z][A-Za-z0-9._-]*$/.test(id) && !/\d/.test(id) && id.length > 1;
    const plain =
      rowsIn(cur.head.assignments, c1, pair.from).map((a) => a[0]).find(noDigit) ?? [...new Set(cur.head.assignments.map((a) => a[0]))].find(noDigit) ?? null;
    if (plain && !ids.includes(plain)) ids.push(plain);
    check(ids.length >= 2, `fewer than two ID-shaped students in the run, so there is no list to move`);
    const list = ids.length > 2 ? `${ids.slice(0, -1).join(", ")}, and ${ids[ids.length - 1]}` : `${ids[0]}, and ${ids[1]}`;
    const request = `move ${list} from ${pair.from} to ${pair.to}`;
    const headBefore = cur.head.version.id;
    const r = await ask(request);
    await refresh();
    const unchanged = cur.head.version.id === headBefore; // a plan is not applied (this prompt never presses Apply)
    const a = r.body.answer ?? "";
    const p = r.body.plan;
    const rows = p?.rows ?? [];
    const skipped = p?.skipped ?? [];
    const covered = rows.length + skipped.length === ids.length;
    const switches = rows.every((row) => row.kind === "switch" && row.course === c1 && row.to === pair.to && row.actions.length === 2 && row.actions[0].kind === "drop" && row.actions[1].kind === "place");
    const reasons = skipped.every((s) => s.reason && s.reason.length > 3);
    const ok = r.status === 200 && !!p && rows.length >= 1 && covered && switches && reasons && r.body.source === "rules" && !/I don't see/.test(a) && unchanged;
    return {
      ok,
      counts: `${ids.length} student(s): ${holders} in ${pair.from}${pair.standIn ? " (stand-in)" : ""}, ${ids.length - holders} without ${c1}, ${ids.filter(eligible).length} of a program whose cores list ${c2} · an ID with no digit in the list: ${plain ? "yes" : "none in this run"} · plan ${rows.length} row(s), all switches ${switches} · ${skipped.length} skipped${skipped.length ? ` (${skipped.map((s) => s.reason).join("; ").slice(0, 160)})` : ""} · rows + skipped = ${ids.length}: ${covered} · source ${r.body.source} · "I don't see" in the answer: ${/I don't see/.test(a)} · head unchanged (not applied): ${unchanged}`,
      reply: a,
    };
  });

  // ---------- 21 (round 8.1, last: it saves a newer dataset on the term) ----------
  await prompt(21, 'API: an ID only in a newer upload → "is in the newest upload but not in Run #n. Build again"; an unknown ID names the term and run', async () => {
    await refresh();
    const extraId = "test0099";
    const program = ds.students[0].program;
    const newer = { ...ds, students: [...ds.students, { andrewId: extraId, program, name: "Test Student 099" }] };
    const saved = await call("POST", `/api/terms/${termId}/datasets`, { dataset: newer, importReport: { errors: [], warnings: [] }, inputs: {} });
    check(saved.status === 201, `saving a newer dataset answered ${saved.status}: ${JSON.stringify(saved.body).slice(0, 200)}`);
    await refresh();
    const latestMoved = cur.term.latestDatasetId !== cur.run.datasetId;
    const r1 = await ask(`move ${extraId} to ${S1}`);
    const a1 = r1.body.answer ?? "";
    const newest = new RegExp(`${extraId} is in the newest upload but not in Run #${cur.run.number}\\. Build again`).test(a1) && !r1.body.plan;
    const r2 = await ask(`move zz9998v3 to ${S1}`);
    const a2 = r2.body.answer ?? "";
    const unknown = new RegExp(`I don't see zz9998v3 in .+, Run #${cur.run.number}\\.`).test(a2) && !r2.body.plan;
    return { ok: r1.status === 200 && r2.status === 200 && latestMoved && newest && unknown, counts: `newer dataset saved: ${saved.status} (latest moved off the run's: ${latestMoved}) · newest-upload sentence: ${newest} · unknown ID names term and Run #${cur.run.number}: ${unknown}`, reply: [newest ? "" : a1, unknown ? "" : a2].filter(Boolean).join(" || ") };
  });
} catch (err) {
  log(`FATAL  ${err instanceof Error ? err.message : String(err)}`);
  await page?.screenshot({ path: join(SHOTS, "fatal.png"), fullPage: true }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}

// ---------- the table ----------
log("");
log(`RESULTS  term "${termName}"${termId ? ` (${termId})` : ""} · busy retries ${busyRetries}`);
for (const r of [...results].sort((a, b) => a.n - b.n)) log(`${String(r.n).padStart(2)}  ${r.ok ? "PASS" : "FAIL"}  ${r.title}${r.counts ? ` · ${r.counts}` : ""}`);
const failed = results.filter((r) => !r.ok);
log(`${results.length - failed.length} / ${results.length} passed${failed.length ? ` · failed: ${failed.map((r) => r.n).join(", ")}` : ""}`);
for (const r of failed) if (r.reply) log(`  ${r.n}: ${String(r.reply).replace(/\s+/g, " ").slice(0, 600)}`);
log(`rerun: node scripts/verify/ask_script.mjs`);
if (failed.length) process.exitCode = 1;
