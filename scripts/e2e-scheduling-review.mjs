// Local browser smoke test. Start npm run dev:local, then run npm run e2e:scheduling-review.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { chromium } from "playwright";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { dataset, seedWorld } from "../src/lib/advisor-fixture.mjs";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const origin = new URL(process.env.E2E_BASE_URL || "http://127.0.0.1:3000");
const isLoopback = (host) => ["127.0.0.1", "localhost", "[::1]"].includes(host);
const localEmulator = (address) => Boolean(address) && isLoopback(new URL(`http://${address}`).hostname);
assert.ok(isLoopback(origin.hostname) && localEmulator(process.env.FIRESTORE_EMULATOR_HOST) &&
  localEmulator(process.env.FIREBASE_AUTH_EMULATOR_HOST), "Use a local app and loopback Firebase emulators.");

const email = "admin@example.edu";
const tag = randomBytes(5).toString("hex");
const termId = `review${tag}`;
const priorId = `prior${tag}`;
const priorName = `Prior fall smoke ${tag}`;
const temp = await mkdtemp(join(tmpdir(), "cmu-scheduling-review-"));
const app = initializeApp({ projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "cmu-scheduler" }, `review-smoke-${tag}`);
const db = getFirestore(app);
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM_PATH || undefined });
  const page = await browser.newPage({ acceptDownloads: true });
  page.setDefaultTimeout(30_000);
  await page.addLocatorHandler(page.getByRole("button", { name: "Skip the tour" }), (button) => button.click());
  const go = (path) => page.goto(new URL(path, origin).href);
  await go("/signin");
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("button", { name: "Choose a test account" }).click(),
  ]);
  await popup.waitForLoadState();
  const known = popup.getByText(email, { exact: true });
  if (await known.count()) await known.first().click();
  else {
    await popup.locator("#add-account-button").click();
    await popup.locator("#autogen-button").click();
    await popup.locator("#email-input").fill(email);
    await popup.locator("#sign-in").click();
  }
  await page.waitForURL((url) => url.pathname !== "/signin");
  const workspaceId = (await db.doc(`users/${email}`).get()).get("personalWorkspaceId");
  assert.ok(workspaceId, "The local test account did not open a workspace.");
  const terms = await db.collection("terms").where("workspaceId", "==", workspaceId).select("year", "season").get();
  const fallYears = new Set(terms.docs.filter((term) => term.get("season") === "Fall").map((term) => term.get("year")));
  const currentYear = Array.from({ length: 49 }, (_, index) => 2099 - index)
    .find((year) => !fallYears.has(year) && !fallYears.has(year - 1));
  assert.ok(currentYear, "Use a fresh emulator for another scheduling smoke run.");

  const fixture = new Map();
  seedWorld({ seed: (path, value) => fixture.set(path, value) });
  const original = dataset();
  original.students = Array.from({ length: 10 }, (_, i) => ({
    andrewId: `x${String(i + 1).padStart(8, "0")}`, program: "BIDA", name: `Example Student ${i + 1}`,
  }));
  for (const section of original.sections) {
    if (section.course === "95-703") Object.assign(section, { capacity: 10, maxEnrollment: 10, enrolled: 0 });
  }
  const latest = { ...original, sections: original.sections.filter(({ course, section }) => course !== "95-703" || section !== "C") };
  const assignments = latest.students.map(({ andrewId }, i) => [andrewId, "95-703", i < 5 ? "95-703 A" : "95-703 B", i === 0]);
  const withdrawals = latest.students.slice(5, 9).map(({ andrewId }) => andrewId);
  const termPath = `terms/${termId}`;
  const runPath = `${termPath}/runs/r1`;
  const priorPath = `terms/${priorId}`;
  const makeTerm = (name, year, fields = {}) => ({
    ...fixture.get("terms/t1"), workspaceId, dataMode: "synthetic", name, year, ...fields,
  });
  const makeDataset = (ds) => ({ ...fixture.get("terms/t1/datasets/ds1"), blob: gzipSync(JSON.stringify(ds)) });
  await Promise.all([
    db.doc(termPath).set(makeTerm(`Scheduling smoke ${tag}`, currentYear)),
    db.doc(`${termPath}/datasets/ds1`).set(makeDataset(latest)),
    db.doc(runPath).set(fixture.get("terms/t1/runs/r1")),
    db.doc(`${runPath}/versions/v1`).set({
      ...fixture.get("terms/t1/runs/r1/versions/v1"), assignments: gzipSync(JSON.stringify(assignments)), unplaced: gzipSync("[]"),
    }),
    db.doc(priorPath).set(makeTerm(priorName, currentYear - 1, { status: "final", finalRunId: "r1" })),
    db.doc(`${priorPath}/datasets/ds1`).set(makeDataset(original)),
    db.doc(`${priorPath}/runs/r1`).set({ ...fixture.get("terms/t1/runs/r1"), status: "final" }),
  ]);

  await go("/results");
  await page.locator("#term-select").selectOption(termId);
  await page.getByRole("button", { name: "Check this schedule", exact: true }).click();
  await page.getByText(`Fewer sections than ${priorName}`, { exact: true }).waitFor();
  await page.getByText(/Previously listed 95-703 C/).waitFor();
  const answers = page.getByRole("region", { name: "Clarify changes in section offerings" });
  const note = "Synthetic follow-up about section timing.";
  await answers.getByLabel("Staff answer").selectOption("other");
  await answers.getByLabel("What needs clarification?").fill(note);
  await answers.getByRole("button", { name: "Save answer" }).click();
  await answers.getByText(note, { exact: true }).waitFor();
  await go("/scheduling-review");
  const issue = page.getByRole("table", { name: "Scheduling review records" }).getByRole("row")
    .filter({ hasText: `Scheduling smoke ${tag}` }).filter({ hasText: "95-703" });
  await issue.waitFor();
  assert.ok(!(await page.locator("body").innerText()).includes(note));
  await issue.getByRole("button", { name: "Delete record", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete record", exact: true }).click();
  await issue.waitFor({ state: "hidden" });
  console.log("PASS  prior-year section flag, private staff note, and owner deletion");

  await go("/results");
  await page.locator("#term-select").selectOption(termId);
  await page.getByRole("button", { name: "Open Ask", exact: true }).click();
  const ask = page.getByRole("textbox", { name: "Ask for a schedule change or a question" });
  await ask.fill("preview withdrawals synthetic-private-text");
  const asked = page.waitForRequest((req) => req.method() === "POST" && new URL(req.url()).pathname === "/api/assistant/ask");
  await ask.press("Enter");
  assert.ok(!(await asked).postData()?.includes("synthetic-private-text"));
  await page.getByRole("link", { name: /withdrawal preview/i }).click();
  const panel = page.locator("#withdrawals");
  await panel.getByLabel("Student IDs").fill(withdrawals.join(" "));
  await panel.getByRole("button", { name: "Preview with rebalancing" }).click();
  await panel.getByText("1 proposed section move", { exact: true }).waitFor();
  assert.equal((await db.doc(termPath).get()).get("headRunId"), "r1");
  await panel.getByRole("button", { name: "Apply withdrawals and moves" }).click();
  const response = page.waitForResponse((res) => res.request().method() === "POST" && new URL(res.url()).pathname === `/api/terms/${termId}/withdrawals`);
  await page.getByRole("button", { name: "Save new draft" }).click();
  const saved = await response;
  assert.equal(saved.status(), 201, "Could not save the confirmed withdrawal draft.");
  const revised = await saved.json();
  assert.equal(revised.run.status, "draft");
  assert.equal(revised.run.source.versionId, "v1");
  assert.equal(revised.assignments.length, 6);
  assert.equal((await db.doc(termPath).get()).get("latestDatasetId"), revised.run.datasetId);
  assert.equal((await db.doc(runPath).get()).get("headVersionId"), "v1");

  await go("/exports");
  await page.locator("#term-select").selectOption(termId);
  const file = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download the full schedule as Excel" }).click();
  const path = join(temp, "draft.xlsx");
  await (await file).saveAs(path);
  execFileSync(process.env.E2E_PYTHON || (existsSync(".venv/bin/python") ? ".venv/bin/python" : "python3"), ["-c", `
import sys
from zipfile import ZipFile
with ZipFile(sys.argv[1]) as book:
    xml = b' '.join(book.read(name) for name in book.namelist() if name.startswith('xl/') and name.endswith('.xml'))
assert b'DRAFT' in xml and sys.argv[2].encode() in xml
assert all(ident.encode() not in xml for ident in sys.argv[3:])
`, path, latest.students.at(-1).andrewId, ...withdrawals]);
  console.log("PASS  private Ask shortcut, read-only preview, confirmed new draft, and Excel contents");
} finally {
  await browser?.close();
  await deleteApp(app);
  await rm(temp, { recursive: true, force: true });
}
