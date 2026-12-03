// node --test src/lib/advisors.test.mjs — brief 4: roleFor expiry, the advisor date / scope helpers, rate limits.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { roleFor, hasRole, isStaffRole } = await import("./roles.ts");
const A = await import("./advisors.ts");
const { withAdvisorSignInLine, advisorSignInLine } = await import("./program-message.ts");

const NOW = Date.UTC(2026, 9, 21, 16, 0, 0); // 2026-10-21 12:00 in New York
const DAY = 86_400_000;
const doc = (expiresAt) => ({ role: "advisor", programs: ["BIDA"], expiresAt });

test("roleFor: an advisor row counts only while its end date is ahead, in every stored form", () => {
  const later = NOW + 5 * DAY;
  for (const v of [new Date(later), new Date(later).toISOString(), later, { toMillis: () => later }, { seconds: later / 1000 }, { _seconds: later / 1000 }]) {
    assert.equal(roleFor("ann@school.edu", true, doc(v), NOW), "advisor", JSON.stringify(v));
  }
  assert.equal(roleFor("ann@school.edu", true, doc(NOW - 1), NOW), null, "expired a millisecond ago");
  assert.equal(roleFor("ann@school.edu", true, doc(NOW), NOW), null, "the end instant itself is over");
  assert.equal(roleFor("ann@school.edu", true, doc(null), NOW), null, "no date, no access");
  assert.equal(roleFor("ann@school.edu", true, doc("not a date"), NOW), null);
  assert.equal(roleFor("ann@school.edu", true, "advisor", NOW), null, "a bare role string has no date");
  assert.equal(roleFor("ann@school.edu", true, null, NOW), null, "removed row");
  assert.equal(roleFor("ann@example.com", true, doc(later), NOW), null, "non-.edu");
  assert.equal(roleFor("ann@school.edu", false, doc(later), NOW), null, "unverified email");
  assert.equal(roleFor("ann@school.edu.com", true, doc(later), NOW), null, ".edu.com is not .edu");
});

test("roleFor: staff rows are unaffected by the new role; an advisor never passes a staff check", () => {
  assert.equal(roleFor("lead@school.edu", true, { role: "admin" }), "admin");
  assert.equal(roleFor("lead@school.edu", true, "editor"), "editor");
  assert.equal(roleFor("owner@example.edu", true, doc(NOW - DAY)), null); // an expired advisor row never counts, whoever it is
  for (const needed of ["editor", "admin", "superadmin"]) assert.equal(hasRole("advisor", needed), false, needed);
  assert.equal(hasRole("advisor", "advisor"), true);
  assert.equal(hasRole("editor", "advisor"), true);
  assert.equal(isStaffRole("advisor"), false);
  assert.equal(isStaffRole("editor"), true);
});

test("the server reads the whole access doc on every request (an expiry can't hide behind the role string)", () => {
  const src = readFileSync(new URL("./firebaseAdmin.ts", import.meta.url), "utf8");
  assert.ok(src.includes("parseAdvisorDoc"));
  assert.ok(/\.doc\(email\)\.get\(\)\)\.data\(\)/.test(src), "storedAccess reads .data(), not .get(\"role\")");
  assert.ok(src.includes("export async function requireAdvisor"));
});

test("parseAdvisorDoc: round trip, odd data never throws, staff rows are not advisors", () => {
  const g = A.parseAdvisorDoc("ann@school.edu", {
    role: "advisor",
    name: "  Ann  ",
    programs: ["BIDA", " MISM ", 7, ""],
    terms: ["t1"],
    newestTermOnly: true,
    workspaceId: "ws1",
    expiresAt: new Date(NOW + DAY),
    note: "n".repeat(500),
    addedBy: "erin@school.edu",
    lastSignInAt: null,
  });
  assert.equal(g.name, "Ann");
  assert.deepEqual(g.programs, ["BIDA", "MISM"]);
  assert.equal(g.newestTermOnly, true);
  assert.equal(g.expiresAt, new Date(NOW + DAY).toISOString());
  assert.equal(g.note.length, A.ADVISOR_NOTE_MAX);
  assert.equal(g.lastSignInAt, null);
  assert.equal(A.parseAdvisorDoc("x@school.edu", { role: "editor" }), null);
  assert.equal(A.parseAdvisorDoc("x@school.edu", undefined), null);
  const odd = A.parseAdvisorDoc("x@school.edu", { role: "advisor", programs: "BIDA", terms: null, expiresAt: {} });
  assert.deepEqual([odd.programs, odd.terms, odd.expiresAt], [[], [], ""]);
});

test("advisorStatus: active, expiring within 14 days, expired", () => {
  assert.deepEqual(A.advisorStatus({ expiresAt: new Date(NOW + 30 * DAY).toISOString() }, NOW), { status: "active", expiresInDays: 30, expiringSoon: false });
  assert.equal(A.advisorStatus({ expiresAt: new Date(NOW + 14 * DAY).toISOString() }, NOW).expiringSoon, true);
  assert.deepEqual(A.advisorStatus({ expiresAt: new Date(NOW - DAY).toISOString() }, NOW).status, "expired");
  assert.equal(A.advisorStatus({ expiresAt: new Date(NOW - DAY).toISOString() }, NOW).expiringSoon, false);
});

test("expiry count: calendar days in New York, so an end date of tomorrow is 1 day at any hour today", () => {
  const at = (iso) => Date.parse(iso);
  const left = (endYmd, now) => A.advisorStatus({ expiresAt: A.endOfDayIn(endYmd).toISOString() }, now);
  // today is Oct 21 (EDT): just after midnight, noon, late evening (UTC is already Oct 22), the last minute
  for (const now of ["2026-10-21T04:05:00Z", "2026-10-21T16:00:00Z", "2026-10-22T01:00:00Z", "2026-10-22T03:59:00Z"]) {
    assert.deepEqual(left("2026-10-21", at(now)), { status: "active", expiresInDays: 0, expiringSoon: true }, `today at ${now}`);
    assert.equal(left("2026-10-22", at(now)).expiresInDays, 1, `tomorrow at ${now}`);
    assert.equal(left("2026-10-24", at(now)).expiresInDays, 3, `in three days at ${now}`);
    assert.deepEqual(left("2026-10-20", at(now)), { status: "expired", expiresInDays: -1, expiringSoon: false }, `yesterday at ${now}`);
  }
  // DST ends Nov 1, 2026 (a 25-hour day): late on Oct 31, early and late on Nov 1
  assert.equal(left("2026-11-01", at("2026-11-01T03:30:00Z")).expiresInDays, 1); // Oct 31, 23:30 EDT
  assert.equal(left("2026-11-02", at("2026-11-01T03:30:00Z")).expiresInDays, 2);
  assert.equal(left("2026-11-01", at("2026-11-01T04:30:00Z")).expiresInDays, 0); // Nov 1, 00:30 EDT
  assert.equal(left("2026-11-02", at("2026-11-02T04:30:00Z")).expiresInDays, 1); // Nov 1, 23:30 EST
  // DST starts Mar 14, 2027 (a 23-hour day)
  assert.equal(left("2027-03-14", at("2027-03-14T04:30:00Z")).expiresInDays, 1); // Mar 13, 23:30 EST
  assert.equal(left("2027-03-15", at("2027-03-15T03:30:00Z")).expiresInDays, 1); // Mar 14, 23:30 EDT
  assert.equal(left("2027-03-14", at("2027-03-15T03:30:00Z")).expiresInDays, 0);
  // the 14-day hint counts calendar days too, across the DST change, late in the evening
  const lateOct21 = at("2026-10-22T03:30:00Z"); // Oct 21, 23:30 EDT
  assert.deepEqual(left("2026-11-04", lateOct21), { status: "active", expiresInDays: 14, expiringSoon: true });
  assert.deepEqual(left("2026-11-05", lateOct21), { status: "active", expiresInDays: 15, expiringSoon: false });
  assert.equal(A.calendarDaysUntil(at("2026-10-22T01:00:00Z"), at("2026-10-21T16:00:00Z")), 0, "Oct 21 evening is still Oct 21 in New York");
  assert.deepEqual([0, 1, 12].map(A.endsInText), ["today", "in 1 day", "in 12 days"]);
});

test("every place the count shows uses advisorStatus and endsInText (no elapsed-time rounding)", () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const access = read("../app/(app)/access/AdvisorsManager.tsx"); // round 10 (F6): Access › Advisors moved here
  // the pages count at render time from the end date (a tab left open past midnight stays right)
  assert.ok(access.includes("Expiring {ends}") && access.includes("calendarDaysUntil(Date.parse(row.expiresAt))"), "Access › Advisors Expiry chip");
  assert.ok(!/Math\.max\(row\.expiresInDays/.test(access));
  const home = read("../app/advisor/page.tsx");
  assert.ok(home.includes("calendarDaysUntil(Date.parse(home.expiresAt))") && home.includes("That is {endsInText(days)}"), "advisor home");
  assert.ok(read("../app/api/me/route.ts").includes("advisorStatus(advisor.advisor).expiresInDays"), "/api/me");
  assert.ok(!read("./advisors.ts").includes("Math.ceil"), "advisorStatus counts dates, not milliseconds");
});

test("end dates: end of that day in New York (DST included), defaults and limits", () => {
  assert.equal(A.endOfDayIn("2026-12-31").toISOString(), "2027-01-01T04:59:59.000Z"); // EST
  assert.equal(A.endOfDayIn("2027-07-04").toISOString(), "2027-07-05T03:59:59.000Z"); // EDT
  assert.equal(A.endOfDayIn("2026-11-01").toISOString(), "2026-11-02T04:59:59.000Z"); // the day DST ends
  assert.equal(A.endOfDayIn("2026-02-30"), null);
  assert.equal(A.endOfDayIn("12/31/2026"), null);
  const now = new Date(NOW);
  assert.equal(A.termEndYmd("Spring", 2027), "2027-05-31");
  assert.equal(A.defaultAdvisorEnd({ season: "Fall", year: 2026 }, now), "2026-12-31");
  assert.equal(A.defaultAdvisorEnd({ season: "Fall", year: 2027 }, now), A.maxAdvisorEndYmd(now), "clamped to a year out");
  assert.equal(A.advisorDateError("2026-10-20", now), "The end date can't be before today.");
  assert.match(A.advisorDateError("2028-01-01", now), /at most a year out/);
  assert.equal(A.advisorDateError("2026-12-31", now), null);
  assert.equal(A.advisorDateError(undefined, now), "Choose an end date (YYYY-MM-DD).");
  assert.equal(A.expiredMessage(new Date(NOW).toISOString()), "Your advisor access ended on Oct 21, 2026. Ask the program office to extend it.");
});

test("an end date of today is accepted (access lasts to the end of it), yesterday is refused, at any hour in New York", () => {
  // Oct 21 (EDT): just after midnight, noon, late evening when UTC is already Oct 22, the last minute
  for (const iso of ["2026-10-21T04:05:00Z", "2026-10-21T16:00:00Z", "2026-10-22T01:00:00Z", "2026-10-22T03:59:00Z"]) {
    const now = new Date(iso);
    assert.equal(A.advisorDateError("2026-10-21", now), null, `today at ${iso}`);
    assert.equal(A.advisorDateError("2026-10-20", now), "The end date can't be before today.", `yesterday at ${iso}`);
    assert.ok(A.endOfDayIn("2026-10-21").getTime() > now.getTime(), "today's end is still ahead");
  }
  // the Add form and the Extend dialog offer today as the earliest date, the same rule as the server
  const page = readFileSync(new URL("../app/(app)/access/AdvisorsManager.tsx", import.meta.url), "utf8"); // round 10 (F6)
  assert.equal(page.match(/min=\{todayYmd\(\)\}/g)?.length, 1, "Add form");
  assert.ok(page.includes("const minYmd = todayYmd();"), "Extend dialog");
  assert.ok(page.includes("const todayYmd = () => ymdIn(new Date());"));
  assert.ok(!page.includes("tomorrowYmd"));
});

test("advisorAddError: .edu only, staff refused, programs and terms required, a real end date", () => {
  const ok = { email: "new@school.edu", programs: ["BIDA"], terms: ["t1"], newestTermOnly: false, expiresYmd: "2026-12-31" };
  const now = new Date(NOW);
  assert.equal(A.advisorAddError(ok, { staff: false, now }), null);
  assert.match(A.advisorAddError({ ...ok, email: "new@example.com" }, { staff: false, now }), /\.edu/);
  assert.match(A.advisorAddError({ ...ok, email: "not an email" }, { staff: false, now }), /exact email/);
  assert.match(A.advisorAddError(ok, { staff: true, now }), /staff access/);
  assert.match(A.advisorAddError({ ...ok, programs: [] }, { staff: false, now }), /at least one program/);
  assert.match(A.advisorAddError({ ...ok, terms: [] }, { staff: false, now }), /at least one term/);
  assert.equal(A.advisorAddError({ ...ok, terms: [], newestTermOnly: true }, { staff: false, now }), null);
  // round 10 (A6): every term once it's final is a scope of its own
  assert.equal(A.advisorAddError({ ...ok, terms: [], autoPublished: true }, { staff: false, now }), null);
  assert.equal(A.advisorAddError({ ...ok, terms: [] }, { staff: false, now }), A.NO_TERM_CHOSEN);
  assert.match(A.advisorAddError({ ...ok, expiresYmd: "2020-01-01" }, { staff: false, now }), /can't be before today/);
});

test("resolveAdvisorTerms: picked live terms of the workspace; newest term only; deleted terms drop out", () => {
  // round 10 (A6): the newest term is one with a build (headRunId)
  const terms = [
    { id: "t1", year: 2027, createdAt: "2026-01-01", status: "open", workspaceId: "ws1", headRunId: "r1" },
    { id: "t2", year: 2026, createdAt: "2025-01-01", status: "final", workspaceId: "ws1", headRunId: "r2", finalRunId: "r2" },
    { id: "t9", year: 2028, createdAt: "2027-01-01", status: "deleted", workspaceId: "ws1", headRunId: "r9" },
    { id: "tx", year: 2029, createdAt: "2028-01-01", status: "open", workspaceId: "ws2", headRunId: "rx" },
  ];
  const ids = (g) => A.resolveAdvisorTerms({ terms: [], newestTermOnly: false, workspaceId: "ws1", ...g }, terms).map((t) => t.id);
  assert.deepEqual(ids({ terms: ["t1", "t2", "t9", "tx"] }), ["t1", "t2"]);
  assert.deepEqual(ids({ newestTermOnly: true }), ["t1"]);
  assert.deepEqual(ids({ terms: ["t9"] }), []);
  const g = { programs: ["BIDA"], expiresAt: new Date(NOW + DAY).toISOString() };
  assert.equal(A.advisorCovers(g, ["t1"], "BIDA", "t1", NOW), true);
  assert.equal(A.advisorCovers(g, ["t1"], "MAM", "t1", NOW), false);
  assert.equal(A.advisorCovers(g, ["t1"], "BIDA", "t2", NOW), false);
  assert.equal(A.advisorCovers(g, ["t1"], "BIDA", "t1", NOW + 2 * DAY), false, "expired");
  assert.equal(A.scopeRefusal(["BIDA"], ["Fall 2027"]), "Your advisor access covers BIDA in Fall 2027 only.");
  assert.equal(A.scopeLabel(["BIDA", "MISM"], ["Fall 2027", "Fall 2026"]), "BIDA + MISM in Fall 2027 and Fall 2026");
});

test("audit batching: schedule views, sign-ins (the request limit is persisted; see advisor-routes.test.mjs)", () => {
  assert.equal(A.shouldLogView("v@school.edu", "t1", NOW), true);
  assert.equal(A.shouldLogView("v@school.edu", "t1", NOW + 59 * 60_000), false);
  assert.equal(A.shouldLogView("v@school.edu", "t2", NOW + 1), true, "per term");
  assert.equal(A.shouldLogView("v@school.edu", "t1", NOW + 61 * 60_000), true);
  assert.equal(A.shouldLogSignIn(null, NOW), true);
  assert.equal(A.shouldLogSignIn(new Date(NOW - 10 * 60_000).toISOString(), NOW), false);
  assert.equal(A.shouldLogSignIn(new Date(NOW - 61 * 60_000).toISOString(), NOW), true);
  assert.equal(A.reasonError("ok"), "Say why in a few words (the reason is required).");
  assert.equal(A.reasonError("Works afternoons"), null);
  assert.match(A.reasonError("x".repeat(501)), /at most 500/);
});

test("email sign-in line: only when every To address has access; never twice; no token or query string", () => {
  const site = "https://scheduler.example.edu/";
  const line = advisorSignInLine(site);
  assert.equal(line, "Sign in to view or request changes: https://scheduler.example.edu/signin");
  assert.ok(!/[?#&=]|token|key/i.test(line.replace("Sign in", "")));
  const has = new Set(["ann@school.edu", "bob@school.edu"]);
  assert.ok(withAdvisorSignInLine("Hello", site, ["ann@school.edu"], has).endsWith(`${line}\n`));
  assert.equal(withAdvisorSignInLine("Hello", site, ["ann@school.edu", "x@school.edu"], has), "Hello");
  assert.equal(withAdvisorSignInLine("Hello", site, [], has), "Hello");
  const once = withAdvisorSignInLine("Hello", site, ["Ann@School.edu"], has);
  assert.equal(withAdvisorSignInLine(once, site, ["ann@school.edu"], has), once);
});
