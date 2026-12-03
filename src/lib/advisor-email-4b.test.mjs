// node --test src/lib/advisor-email-4b.test.mjs — round 4b (QA B7–B10) against the REAL route handlers and the
// in-memory Firestore (src/lib/test-firestore.mjs): the expiry count in calendar days, an end date of today, and the
// message preview's sign-in line (the app sends no email since 2026-10-29: the send tests and "Also give advisor
// access" went with the sender).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { endOfDayIn, ymdIn } = await import("./advisors.ts");
const { advisorSignInLine, parseRecipients, previewMessage, previewProgram } = await import("./program-message.ts");
const { Timestamp } = await import("firebase-admin/firestore");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  me: await route("me"),
  advisor: await route("advisor"),
  advisors: await route("access/advisors"),
};

let env;
function fresh(...emails) {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of emails) forgetNoAccess(e);
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
/** Today and tomorrow in New York (tomorrow = the day after today's last second, right on a DST change too). */
const today = () => ymdIn(new Date());
const tomorrow = () => ymdIn(new Date(endOfDayIn(today()).getTime() + 1000));
const endsOn = (ymd) => fx.advisorDoc(["BIDA"], { expiresAt: Timestamp.fromDate(endOfDayIn(ymd)) });

// ---------- 4b-9: the expiry count ----------
test("4b-9: an end date of today counts 0 days and tomorrow 1, on /api/me, the advisor home and Access › Advisors", async () => {
  fresh("today@school.edu", "tomorrow@school.edu");
  env.seed("access/today@school.edu", endsOn(today()));
  env.seed("access/tomorrow@school.edu", endsOn(tomorrow()));
  assert.equal((await call(R.me, "GET", { email: "today@school.edu" })).json.advisor.expiresInDays, 0);
  assert.equal((await call(R.me, "GET", { email: "tomorrow@school.edu" })).json.advisor.expiresInDays, 1);
  assert.equal((await call(R.advisor, "GET", { email: "tomorrow@school.edu" })).json.expiresInDays, 1);
  const rows = (await call(R.advisors, "GET", { email: fx.ERIN })).json.advisors;
  const row = (email) => rows.find((a) => a.email === email);
  assert.deepEqual([row("today@school.edu").expiresInDays, row("today@school.edu").expiringSoon, row("today@school.edu").status], [0, true, "active"]);
  assert.deepEqual([row("tomorrow@school.edu").expiresInDays, row("tomorrow@school.edu").expiringSoon], [1, true]);
});

// ---------- 4b-10: an end date of today ----------
test("4b-10: add and extend accept today (until 23:59:59 New York); yesterday is refused with one wording", async () => {
  fresh("today2@school.edu", "old@school.edu");
  const yesterday = new Date(Date.parse(`${today()}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10); // calendar arithmetic
  const add = (expiresYmd) =>
    call(R.advisors, "POST", { email: fx.ERIN, body: { action: "add", email: "today2@school.edu", programs: ["BIDA"], terms: ["t1"], newestTermOnly: false, expiresYmd } });
  const past = await add(yesterday);
  assert.equal(past.status, 400);
  assert.equal(past.json.error, "The end date can't be before today.");
  assert.equal(env.db.read("access/today2@school.edu"), undefined);
  const ok = await add(today());
  assert.equal(ok.status, 201);
  assert.equal(env.db.read("access/today2@school.edu").expiresAt.toMillis(), endOfDayIn(today()).getTime());
  assert.equal(ok.json.advisors.find((a) => a.email === "today2@school.edu").status, "active");
  assert.equal((await call(R.me, "GET", { email: "today2@school.edu" })).json.role, "advisor");
  // Extend: an expired row comes back until the end of today; a past date gets the same refusal
  const extend = (expiresYmd) => call(R.advisors, "POST", { email: fx.ERIN, body: { action: "extend", email: "old@school.edu", expiresYmd } });
  const extPast = await extend(yesterday);
  assert.equal(extPast.status, 400);
  assert.equal(extPast.json.error, "The end date can't be before today.");
  assert.equal((await extend(today())).status, 200);
  assert.equal((await call(R.advisor, "GET", { email: "old@school.edu" })).status, 200);
});

// ---------- 4b-11: /exports › "Preview the full message" ----------
test("4b-11: the preview shows the picked program (else the first one with a To address) and the sign-in line only when it goes", () => {
  const row = (name, to = "", cc = "") => ({ name, to: parseRecipients(to), cc: parseRecipients(cc), subject: `${name} schedules`, body: `Hello ${name}` });
  const rows = [row("AIM"), row("BIDA", "ann@school.edu", "dir@school.edu"), row("HCA", "hca@school.edu")];
  assert.equal(previewProgram(rows, null).name, "BIDA", "AIM has no recipient, so it is not what goes out first");
  assert.equal(previewProgram(rows, "HCA").name, "HCA");
  assert.equal(previewProgram(rows, "AIM").name, "AIM", "a program without a recipient can still be looked at");
  assert.equal(previewProgram(rows, "GONE").name, "BIDA", "a program that left the list falls back");
  assert.equal(previewProgram([row("AIM")], null).name, "AIM");
  assert.equal(previewProgram([], null), undefined);
  const site = "https://scheduler.example.edu";
  const line = advisorSignInLine(site);
  const bida = rows[1];
  assert.equal(previewMessage(bida, site, null), "To: ann@school.edu\nCC: dir@school.edu\nSubject: BIDA schedules\n\nHello BIDA");
  assert.ok(!previewMessage(bida, site, new Set(["ann@school.edu"])).includes(line), "a CC without access: no line");
  assert.ok(previewMessage(bida, site, new Set(["ann@school.edu", "dir@school.edu"])).endsWith(`Hello BIDA\n\n${line}\n`));
  assert.ok(previewMessage(rows[2], site, new Set(["hca@school.edu"])).startsWith("To: hca@school.edu\nSubject: HCA schedules"), "no CC line when there is none");
  // the panel uses these (not rows[0]) and says whether the line goes
  const src = readFileSync(new URL("../app/(app)/exports/ProgramMessage.tsx", import.meta.url), "utf8");
  assert.ok(!src.includes("rows[0]"), "the preview never hard-codes the first program");
  assert.ok(src.includes("previewProgram(rows, previewName)") && src.includes("previewMessage(row, site, hasAccess)"));
  assert.ok(src.includes("No sign-in line: ") && src.includes("Includes the sign-in line: "));
});
