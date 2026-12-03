// Test helper (node:test only; not a *.test.mjs file): the world firestore-reads.test.mjs measures, the advisor
// fixture's term t1 (run r1 at v1) with a term's worth of activity behind it: about 1,500 audit events over the three
// logs, as a few weeks of QA leave them. Synthetic ids only.
//   audit (staff log): 1,150 moves over 30 days on older runs and r1, 4 advisor edits today (and today's counter at 4,
//   terms/t1/advisor_days, as createVersion writes it with them)
//   audit_client: 300 browser claims, of them on r1: 12 acknowledgements, 9 exports, 3 mark_sent; the rest on older runs
//   audit_advisor: 50 advisor views
import { Timestamp } from "firebase-admin/firestore";

const DAY = 86_400_000;
const ts = (msAgo) => Timestamp.fromMillis(Date.now() - msAgo);
/** The New York day of `ms` (advisor-activity.ts dayEt): the counter's document id. */
const dayEt = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const base = { runId: null, versionId: null, student: null, course: null, from: null, to: null, reason: null, meta: {} };

/** Seeds the events into env (installTestFirestore) for term `t`; ids are fixed so the counts never vary. */
export function seedAuditHistory(env, t = "t1", { erin = "erin@school.edu", ann = "ann@school.edu" } = {}) {
  let n = 0;
  const id = (p) => `${p}${String(++n).padStart(6, "0")}`;
  // the staff log: moves spread over 30 days (older runs and r1), the newest an hour ago
  for (let i = 0; i < 1150; i++) {
    const runId = i % 5 === 0 ? "r1" : `rold${i % 4}`;
    env.seed(`terms/${t}/audit/${id("s")}`, {
      ...base,
      ts: ts(3_600_000 + i * ((30 * DAY) / 1150)),
      actor: erin,
      action: "move",
      runId,
      versionId: "v1",
      student: `x${String(1000 + (i % 300)).padStart(8, "0")}`,
      course: "95-703",
      from: "95-703 A",
      to: "95-703 B",
      reason: "balance",
    });
  }
  // advisor edits today (written to the staff log, as createVersion does), 10 to 40 minutes ago
  for (let i = 0; i < 4; i++) {
    env.seed(`terms/${t}/audit/${id("e")}`, { ...base, ts: ts((10 + i * 10) * 60_000), actor: ann, action: "advisor_edit", runId: "r1", versionId: "v1", student: "x00000001", course: "95-703", meta: { program: "BIDA" } });
  }
  env.seed(`terms/${t}/advisor_days/${dayEt(Date.now())}`, { count: 4 });
  // the browser's claims: r1's acknowledgements, exports and marks, and older runs' claims
  const client = (action, extra, runId, msAgo) => env.seed(`terms/${t}/audit_client/${id("c")}`, { ...base, ts: ts(msAgo), actor: erin, action, runId, versionId: "v1", meta: extra });
  for (let i = 0; i < 12; i++) client("acknowledge", { item: `over_max:95-703 ${"ABC"[i % 3]}` }, "r1", (2 + i) * 3_600_000);
  for (let i = 0; i < 9; i++) client("export", { file: i % 2 ? "advisors.zip" : "schedule.xlsx" }, "r1", (3 + i) * 3_600_000);
  for (let i = 0; i < 3; i++) client("mark_sent", { program: ["BIDA", "MAM", "BIDA"][i] }, "r1", (4 + i) * 3_600_000);
  for (let i = 0; i < 276; i++) client(i % 3 ? "copy_ids" : "export", i % 3 ? { sectionKey: "95-703 A" } : { file: "schedule.xlsx" }, `rold${i % 4}`, (2 + i) * 3 * 3_600_000);
  // the advisors' own log: views
  for (let i = 0; i < 50; i++) {
    env.seed(`terms/${t}/audit_advisor/${id("a")}`, { ...base, ts: ts((1 + i) * 6 * 3_600_000), actor: ann, action: "advisor_view", runId: "r1", meta: { file: "advisor_BIDA.xlsx", program: "BIDA" } });
  }
  return n;
}

/** The FINAL run's claims while a newer draft (r1) is the head: exports and marks on run `rF`, which the Dashboard's
 *  "sent" and the Exports page's program status read beside the head's (review of 9c1b563: every other test passes r1
 *  for both runs, so a slip in passing or filtering the files run went unseen). Ids "f…", apart from the world's. */
export function seedFinalRunClaims(env, t = "t1", { erin = "erin@school.edu" } = {}) {
  const at = (i, action, meta, versionId) =>
    env.seed(`terms/${t}/audit_client/f${String(i).padStart(6, "0")}`, { ...base, ts: ts((5 + i) * 3_600_000), actor: erin, action, runId: "rF", versionId, meta });
  at(1, "mark_sent", { program: "MAM" }, "vF");
  at(2, "export", { file: "advisor_BIDA.xlsx" }, "vF");
  at(3, "export", { file: "schedule.xlsx" }, "vF");
  at(4, "mark_sent", { program: "BIDA" }, "vOld"); // an older version's mark: still "Marked sent" for the run
}

/** A heavy QA day: `n` staff moves since midnight New York (an hour or less ago, all after the day began at the
 *  file's fixed noon), none of them an advisor change. */
export function seedBusyDay(env, n, t = "t1", { erin = "erin@school.edu" } = {}) {
  for (let i = 0; i < n; i++) {
    env.seed(`terms/${t}/audit/b${String(i).padStart(6, "0")}`, { ...base, ts: ts(60_000 + i * 2_000), actor: erin, action: "move", runId: "r1", versionId: "v1", student: "x00000002", course: "95-703", from: "95-703 A", to: "95-703 B", reason: "balance" });
  }
}

/** An advisor change of yesterday (New York), with yesterday's counter: never today's. 26 hours before the file's
 *  fixed noon. */
export function seedYesterdaysAdvisorEdit(env, t = "t1", { ann = "ann@school.edu" } = {}) {
  env.seed(`terms/${t}/audit/y000001`, { ...base, ts: ts(26 * 3_600_000), actor: ann, action: "advisor_edit", runId: "r1", versionId: "v1", student: "x00000003", course: "95-703", meta: { program: "BIDA" } });
  env.seed(`terms/${t}/advisor_days/${dayEt(Date.now() - 26 * 3_600_000)}`, { count: 1 });
}

/** A term's worth of advisor changes before today (review of eb7414b): `n` advisor edits, reverts and Ask changes spread
 *  over the 60 days before the file's fixed noon (the newest 13 hours before it: yesterday), each day's counter beside
 *  them, as createVersion writes both. Ids "o…". */
export function seedOldAdvisorChanges(env, n, t = "t1", { ann = "ann@school.edu" } = {}) {
  const actions = ["advisor_edit", "advisor_edit_reverted", "ask_change_applied", "ask_change_undone"];
  const days = new Map();
  for (let i = 0; i < n; i++) {
    const at = ts(13 * 3_600_000 + i * ((59 * DAY) / n));
    env.seed(`terms/${t}/audit/o${String(i).padStart(6, "0")}`, { ...base, ts: at, actor: ann, action: actions[i % 4], runId: "r1", versionId: "v1", student: "x00000004", course: "95-703", meta: { program: "BIDA" } });
    const day = dayEt(at.toMillis());
    days.set(day, (days.get(day) ?? 0) + 1);
  }
  for (const [day, count] of days) env.seed(`terms/${t}/advisor_days/${day}`, { count });
}

/** An advisor's change request (round 4b), in the advisors' own log, naming a student: Review's student history shows
 *  it beside the staff log's events. */
export function seedAdvisorRequest(env, student, t = "t1", { ann = "ann@school.edu" } = {}) {
  env.seed(`terms/${t}/audit_advisor/q000001`, { ...base, ts: ts(5 * 3_600_000), actor: ann, action: "change_requested", runId: "r1", versionId: "v1", student, course: "95-703", to: "95-703 C", reason: "afternoon job", meta: { program: "BIDA" } });
}
