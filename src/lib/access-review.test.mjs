// node --test src/lib/access-review.test.mjs — security T1.2, the access review (GET /api/access/review), through the
// REAL route on the in-memory Firestore with synthetic people only: who may download it (the App owner and stored super
// admins; an admin, editor, viewer, advisor or outsider 403, signed out 401, and a refusal writes nothing), what it
// holds (the owner line, every staff and advisor row with role, scope, added by and at, end date, status and the last
// sign-in; never a uid, Google id, token, key or anything else a row happens to carry), the one chain entry per export
// (data.export, counts only, never an address), fail closed (no entry, no file), the CSV formula guard (csv.ts, shared
// with the browser's CSVs) and the Access page's button.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Timestamp } from "firebase-admin/firestore";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess, QUOTA_MESSAGE } = await import("./firebaseAdmin.ts");
const { forgetPending } = await import("./owner.ts");
const { ADVISOR_NOT_STAFF } = await import("./advisors.ts");
const { expiresAtOf } = await import("./roles.ts");
const { CHAIN_KEY_MISSING, HEAD_DOC } = await import("./audit-chain.ts");
const { csvCell, csvText } = await import("./csv.ts");
const AR = await import("./access-review.ts");
const { datedFileName } = await import("./file-download.ts");
const { chain, entriesAfter, failWrites, meter, seqOf } = await import("./chain-test.mjs");

const API = new URL("../app/api/", import.meta.url);
const R = { review: await import(new URL("access/review/route.ts", API).href), me: await import(new URL("me/route.ts", API).href) };

const OWNER = fx.SUPER; // the App owner: system/owner, no row
const SA = "sa@school.edu"; // a stored super admin
const LEAD = "lead@school.edu"; // admin (the scheduling lead's kind of row)
const EDIT = "editor1@school.edu"; // editor, downloads off
const VIEW = "viewer1@school.edu"; // read-only staff
const DASH = "-dash@school.edu"; // a valid address a spreadsheet would read as a formula
const ODD = "odd@school.edu"; // a hand-written row with a role the app doesn't know
const ADV = "adv1@school.edu"; // advisor: Can edit, two picked terms, one deleted, one gone
const NEWEST = "adv2@school.edu"; // advisor: newest term only
const ENDED = "adv3@school.edu"; // advisor whose end date passed
const PERSONAL = "adv4@example.com"; // a non-.edu advisor row: never honoured
const OUT = "nobody@school.edu"; // signed in, never added
const EVIL_NAME = '=HYPERLINK("http://example.invalid","click")';
const SECRETS = ["TOKEN-SHOULD-NEVER-LEAVE", "deadbeefcafebabe0011", "app-password-here"];
const NOW = Date.UTC(2026, 9, 26, 15, 0, 0); // the fake server clock: 11 AM Eastern, Oct 26, 2026
const DAY = 86_400_000;
const at = (days) => Timestamp.fromMillis(NOW + days * DAY);
const ADV_STAMP = "2026-10-24T12:00:00.000Z"; // the advisor row's own last sign-in stamp (/api/me, hourly)

let env;
function fresh() {
  env = installTestFirestore();
  env.clock.set(NOW);
  const staff = (role, extra = {}) => ({ role, name: null, addedBy: OWNER, addedAt: at(-100), updatedBy: OWNER, updatedAt: at(-50), ...extra });
  const advisor = (programs, extra = {}) =>
    fx.advisorDoc(programs, { addedBy: LEAD, addedAt: at(-10), updatedBy: LEAD, updatedAt: at(-10), workspaceId: "ws1", expiresAt: at(30), ...extra });
  env.seed("system/owner", fx.ownerDoc());
  // a row carrying fields that must never travel (nothing in the app writes these; a console edit could)
  env.seed(`access/${LEAD}`, staff("admin", { name: "Scheduling Lead", token: SECRETS[0], hmacKey: SECRETS[1], password: SECRETS[2] }));
  env.seed(`access/${SA}`, staff("superadmin"));
  env.seed(`access/${EDIT}`, staff("editor", { download: false, name: EVIL_NAME }));
  env.seed(`access/${VIEW}`, staff("viewer"));
  env.seed(`access/${DASH}`, staff("editor"));
  env.seed(`access/${ODD}`, staff("boss"));
  env.seed(`access/${ADV}`, advisor(["@SUM(1)", "BIDA"], { access: "edit", download: true, terms: ["t1", "tdel", "tgone"], lastSignInAt: Timestamp.fromMillis(Date.parse(ADV_STAMP)) }));
  env.seed(`access/${NEWEST}`, advisor(["MAM"], { terms: [], newestTermOnly: true }));
  env.seed(`access/${ENDED}`, advisor(["BIDA"], { expiresAt: at(-1) }));
  env.seed(`access/${PERSONAL}`, advisor(["BIDA"]));
  env.seed("terms/t1", { name: "Fall 2027", status: "open", workspaceId: "ws1" });
  env.seed("terms/tdel", { name: "Spring 2026", status: "deleted", workspaceId: "ws1" });
  for (const e of [OWNER, SA, LEAD, EDIT, VIEW, DASH, ODD, ADV, NEWEST, ENDED, PERSONAL, OUT]) forgetNoAccess(e);
  forgetPending();
  return env;
}
const get = (email, query = "") => fx.call(R.review, "GET", { email, path: `/api/access/review${query}` }, env);
const quota = () => Object.assign(new Error("8 RESOURCE_EXHAUSTED: Quota exceeded."), { code: 8 });

/** RFC 4180 back into rows (quotes, doubled quotes, CRLF), to read what a spreadsheet would. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') cell += text[i++];
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\r" && text[i + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i++;
    } else cell += c;
  }
  return rows;
}

test("csv.ts: a formula-looking text cell gets a leading apostrophe; numbers, booleans and blanks are written as they are; quoting is RFC 4180", () => {
  for (const lead of ["=", "+", "-", "@", "\t", "\r"]) assert.equal(csvCell(`${lead}1+1`).replace(/^"|"$/g, "").startsWith(`'${lead}`), true, JSON.stringify(lead));
  assert.equal(csvCell(-5), "-5", "a number is a number");
  assert.equal(csvCell(true), "true");
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(undefined), "");
  assert.equal(csvCell("plain"), "plain");
  assert.equal(csvCell('say "hi", twice'), '"say ""hi"", twice"');
  assert.equal(csvCell("two\nlines"), '"two\nlines"');
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvText(["a", "b"], [["=1", 2]]), "a,b\r\n'=1,2\r\n");
  // the browser's CSV downloads write through the same guard (one place, not two copies)
  const files = readFileSync(new URL("./files.ts", import.meta.url), "utf8");
  assert.match(files, /import \{ csvText, type CsvValue \} from "\.\/csv";/);
  assert.match(files, /new Blob\(\[csvText\(header, rows\)\]/);
  assert.ok(!/\^\[=\+\\-@\\t\\r\]/.test(files), "files.ts keeps no second copy of the pattern");
});

test("who may download it: the App owner and a stored super admin; an admin, editor, viewer, advisor or outsider 403, signed out 401; a refusal writes nothing", async () => {
  fresh();
  for (const [who, email, status, error] of [
    ["signed out", null, 401, "Sign in first."],
    // round 9 (QA S4): the refusal names the download, not "manage access" (a viewer too, not "read only")
    ["an admin", LEAD, 403, "Only a super admin can download the access review."],
    ["an editor", EDIT, 403, "Only a super admin can download the access review."],
    ["a viewer", VIEW, 403, "Only a super admin can download the access review."],
    ["an advisor", ADV, 403, ADVISOR_NOT_STAFF],
    ["an outsider", OUT, 403, null],
  ]) {
    const m = await meter(env, () => get(email ?? undefined));
    assert.equal(m.result.status, status, `${who}: ${m.result.text}`);
    if (error) assert.equal(m.result.json.error, error, who);
    assert.ok(m.result.json && !("rows" in m.result.json), `${who}: an error, never the list`);
    assert.ok(!m.result.text.includes(LEAD) || email === LEAD, `${who}: no address from the list`);
    assert.deepEqual(m.written.filter((p) => !p.startsWith("audit_chain/") && p !== HEAD_DOC), [], `${who}: nothing written`);
    assert.equal(seqOf(env), 0, `${who}: no chain entry for a refusal`);
  }
  for (const email of [OWNER, SA]) {
    const r = await get(email);
    assert.equal(r.status, 200, `${email}: ${r.text}`);
  }
  assert.equal(seqOf(env), 2, "one entry per export, nothing for the refusals");
});

test("the owner gets every row as CSV: the expected columns, the owner first, staff then advisors, scope by name, end dates, status and last sign-in; no-store, a dated attachment", async () => {
  fresh();
  env.token(LEAD); // signed in: Firebase Auth has a lastSignInTime for them
  env.authUser(LEAD, { metadata: { lastSignInTime: "Mon, 19 Oct 2026 13:00:00 GMT" } });
  env.authUser(ADV, { metadata: { lastSignInTime: "Mon, 01 Jun 2026 13:00:00 GMT" } }); // older than the row's own stamp
  const r = await get(OWNER);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.headers.get("content-type"), "text/csv; charset=utf-8");
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.headers.get("content-disposition"), 'attachment; filename="access_review_2026-10-26.csv"');
  const rows = parseCsv(r.text);
  assert.deepEqual(rows[0], [...AR.ACCESS_REVIEW_COLUMNS]);
  assert.deepEqual(rows[0], ["Kind", "Email", "Name", "Role", "Access", "Download/export", "Programs", "Terms", "Added by", "Added at", "Last changed by", "Last changed at", "End date", "Status", "Last sign-in"]);
  const body = rows.slice(1);
  const col = (name) => AR.ACCESS_REVIEW_COLUMNS.indexOf(name);
  const byEmail = new Map(body.map((row) => [row[col("Email")].replace(/^'/, ""), row]));
  assert.deepEqual(
    body.map((row) => [row[col("Kind")], row[col("Email")]]),
    [
      ["Owner", OWNER],
      ["Staff", `'${DASH}`],
      ["Staff", EDIT],
      ["Staff", LEAD],
      ["Staff", ODD],
      ["Staff", SA],
      ["Staff", VIEW],
      ["Advisor", ADV],
      ["Advisor", NEWEST],
      ["Advisor", ENDED],
      ["Advisor", PERSONAL],
    ],
    "the owner, then staff, then advisors, each by address (a formula-looking address is written as text)",
  );
  const owner = byEmail.get(OWNER);
  assert.deepEqual([owner[col("Role")], owner[col("Access")], owner[col("Download/export")], owner[col("End date")], owner[col("Status")]], ["App owner", "Can edit · manages access · App owner settings and handing the app over", "On", "No end date", "active"]);
  const lead = byEmail.get(LEAD);
  assert.deepEqual(
    [lead[col("Name")], lead[col("Role")], lead[col("Programs")], lead[col("Terms")], lead[col("Added by")], lead[col("Last changed by")], lead[col("End date")], lead[col("Status")], lead[col("Last sign-in")]],
    ["Scheduling Lead", "Admin", "All programs in their workspaces", "All terms in their workspaces", OWNER, OWNER, "No end date", "active", "2026-10-19T13:00:00.000Z"],
  );
  assert.match(lead[col("Added at")], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const editor = byEmail.get(EDIT);
  assert.deepEqual([editor[col("Name")], editor[col("Access")], editor[col("Download/export")], editor[col("Last sign-in")]], [`'${EVIL_NAME}`, "Can edit", "Off", "never"]);
  assert.equal(lead[col("Access")], "Can edit · creates and deletes terms · manages advisors", "round 9 (QA S2): what an admin really can do");
  assert.deepEqual([byEmail.get(VIEW)[col("Role")], byEmail.get(VIEW)[col("Access")]], ["Viewer (read only)", "Read only"]);
  assert.deepEqual([byEmail.get(SA)[col("Role")], byEmail.get(SA)[col("Access")], byEmail.get(SA)[col("Download/export")]], ["Super admin", "Can edit · manages access", "On"]);
  // round 9 (QA S2): a row sign-in never honours grants nothing, so it is "No access" with downloads off
  assert.deepEqual([byEmail.get(ODD)[col("Role")], byEmail.get(ODD)[col("Access")], byEmail.get(ODD)[col("Download/export")], byEmail.get(ODD)[col("Status")]], ["Unknown role (boss)", "No access", "Off", "not counted"]);
  const adv = byEmail.get(ADV);
  assert.deepEqual(
    [adv[col("Role")], adv[col("Access")], adv[col("Download/export")], adv[col("Programs")], adv[col("Terms")], adv[col("Added by")], adv[col("Status")]],
    ["Advisor", "Can edit (their programs only)", "On", "'@SUM(1); BIDA", "Fall 2027; Spring 2026 (deleted); tgone (no longer exists)", LEAD, "active"],
  );
  assert.equal(adv[col("Last sign-in")], ADV_STAMP, "the row's own stamp, later than Auth's record");
  assert.match(adv[col("End date")], /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(byEmail.get(NEWEST)[col("Terms")], AR.NEWEST_TERM_ONLY);
  assert.deepEqual([byEmail.get(ENDED)[col("Status")], byEmail.get(PERSONAL)[col("Status")]], ["ended", "not counted"]);
  assert.equal(byEmail.get(NEWEST)[col("Access")], "Read only (asks for changes)", "an advisor row without the field reads (round 5)");
  for (const gone of [ENDED, PERSONAL]) assert.deepEqual([byEmail.get(gone)[col("Access")], byEmail.get(gone)[col("Download/export")]], ["No access", "Off"], `${gone}: sign-in honours nothing (QA S2)`);
  // nothing a row or the owner record carries beyond these columns: no uid, Google id, token, key or password
  for (const s of [...SECRETS, `uid-${OWNER}`, `sub-${OWNER}`, "googleSub", "uid-"]) assert.ok(!r.text.includes(s), `the CSV holds no ${s}`);
});

test("?format=json: the same rows as JSON, each with exactly the documented fields and no others, plus the counts", async () => {
  fresh();
  env.token(SA);
  const r = await get(SA, "?format=json");
  assert.equal(r.status, 200, r.text);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.deepEqual(Object.keys(r.json).sort(), ["counts", "generatedAt", "generatedBy", "note", "operatorConfigured", "rows"]); // round 10 (O2)
  assert.equal(r.json.note, null, "every row read");
  assert.equal(r.json.generatedBy, SA);
  const FIELDS = ["access", "addedAt", "addedBy", "changedAt", "changedBy", "download", "email", "endsAt", "kind", "lastSignIn", "lastSignInAt", "name", "programs", "role", "status", "terms"];
  for (const row of r.json.rows) assert.deepEqual(Object.keys(row).sort(), FIELDS, row.email);
  assert.equal(r.json.rows.length, 11);
  assert.deepEqual(r.json.counts, { rows: 11, notRead: 0, owner: 1, staff: 6, advisors: 4, superadmins: 1, admins: 1, editors: 2, viewers: 1, active: 8, ended: 1, notCounted: 2, neverSignedIn: 9, signInUnknown: 0 });
  const sa = r.json.rows.find((x) => x.email === SA);
  assert.deepEqual([sa.lastSignIn, typeof sa.lastSignInAt], ["recorded", "string"], "signed in (env.token): Auth's record");
  assert.deepEqual(r.json.rows.find((x) => x.email === ADV).programs, ["@SUM(1)", "BIDA"], "JSON carries the raw value; only the CSV guards a spreadsheet");
  for (const s of [...SECRETS, `uid-${OWNER}`, `sub-${OWNER}`]) assert.ok(!r.text.includes(s), `the JSON holds no ${s}`);
  // an unknown format is refused before anything is read or recorded
  const bad = await get(SA, "?format=xlsx");
  assert.equal(bad.status, 400, bad.text);
  assert.equal(bad.json.error, 'format must be "csv" or "json".');
  assert.equal(seqOf(env), 1, "the JSON export's entry only");
});

test("each export appends exactly ONE chain entry: data.export, source access_review, the format and the counts, never the list or an address", async () => {
  fresh();
  const before = seqOf(env);
  const m = await meter(env, () => get(OWNER));
  assert.equal(m.result.status, 200, m.result.text);
  const added = entriesAfter(env, before);
  assert.equal(added.length, 1, "one entry");
  const [e] = added;
  assert.equal(e.type, "data.export");
  assert.deepEqual(e.actor, { email: OWNER, uid: `uid-${OWNER}`, role: "superadmin", kind: "user", owner: true });
  assert.match(e.target.file, /^access_review_\d{4}-\d{2}-\d{2}\.csv$/);
  assert.deepEqual(Object.keys(e.target), ["file"]);
  assert.equal(e.details.source, "access_review");
  assert.equal(e.details.format, "csv");
  const { source, format, ...counts } = e.details;
  assert.deepEqual([source, format], ["access_review", "csv"]);
  assert.ok(Object.values(counts).every((v) => Number.isInteger(v)), "counts only");
  // signed in: the owner (this very request) and the advisor with a row stamp; everyone else never
  assert.deepEqual(counts, { rows: 11, notRead: 0, owner: 1, staff: 6, advisors: 4, superadmins: 1, admins: 1, editors: 2, viewers: 1, active: 8, ended: 1, notCounted: 2, neverSignedIn: 9, signInUnknown: 0 });
  const recorded = JSON.stringify([e.target, e.details]);
  assert.ok(!recorded.includes("@"), "no address in the entry's target or details");
  // the export itself writes nothing but its entry (and the head)
  assert.deepEqual(m.written.filter((p) => !p.startsWith("audit_chain/") && p !== HEAD_DOC), []);
  // a second export is a second entry
  assert.equal((await get(OWNER, "?format=json")).status, 200);
  assert.deepEqual(chain(env).map((x) => [x.type, x.details.source, x.details.format]), [["data.export", "access_review", "csv"], ["data.export", "access_review", "json"]]);
});

test("fail closed: when the chain entry can't be written (the daily quota, no signing key) the answer is 503 in plain words and no list goes out", async () => {
  fresh();
  const restore = failWrites(env, (p) => p === HEAD_DOC, quota());
  try {
    for (const q of ["", "?format=json"]) {
      const r = await get(OWNER, q);
      assert.equal(r.status, 503, r.text);
      assert.deepEqual(r.json, { error: QUOTA_MESSAGE });
      assert.ok(!r.text.includes(LEAD) && !r.text.includes("Kind,Email"), "no row, no header");
    }
  } finally {
    restore();
  }
  assert.equal(seqOf(env), 0);
  const keys = process.env.AUDIT_HMAC_KEYS;
  delete process.env.AUDIT_HMAC_KEYS;
  try {
    const r = await get(SA);
    assert.equal(r.status, 503, r.text);
    assert.deepEqual(r.json, { error: CHAIN_KEY_MISSING });
  } finally {
    process.env.AUDIT_HMAC_KEYS = keys;
  }
  assert.equal(seqOf(env), 0);
  assert.equal((await get(OWNER)).status, 200, "and it goes through once the record can be written");
  assert.equal(seqOf(env), 1);
});

test("last sign-in: Auth's record, the advisor row's stamp when later, 'never' with no account, 'unknown' when the lookup fails (the export still goes; logged once, never the message)", async () => {
  fresh();
  env.authUser(LEAD, { metadata: { lastSignInTime: "Tue, 20 Oct 2026 09:30:00 GMT" } });
  env.authUser(ADV, { metadata: { lastSignInTime: "Mon, 26 Oct 2026 14:00:00 GMT" } }); // later than its row stamp
  const real = env.auth.getUserByEmail;
  env.auth.getUserByEmail = async (email) => {
    if (email === VIEW || email === EDIT) throw Object.assign(new Error(`auth outage for ${email}`), { code: "auth/internal-error" });
    return real(email);
  };
  const logged = [];
  const consoleError = console.error;
  console.error = (...a) => logged.push(a.join(" "));
  let r;
  try {
    r = await get(OWNER, "?format=json");
  } finally {
    console.error = consoleError;
    env.auth.getUserByEmail = real;
  }
  assert.equal(r.status, 200, r.text);
  const row = (email) => r.json.rows.find((x) => x.email === email);
  assert.deepEqual([row(LEAD).lastSignIn, row(LEAD).lastSignInAt], ["recorded", "2026-10-20T09:30:00.000Z"]);
  assert.equal(row(ADV).lastSignInAt, "2026-10-26T14:00:00.000Z", "Auth's later record wins over the hourly stamp");
  assert.deepEqual([row(VIEW).lastSignIn, row(VIEW).lastSignInAt], ["unknown", null]);
  assert.deepEqual([row(EDIT).lastSignIn, row(EDIT).lastSignInAt], ["unknown", null]);
  assert.deepEqual([row(SA).lastSignIn, row(SA).lastSignInAt], ["never", null], "no Firebase account yet");
  assert.equal(r.json.counts.signInUnknown, 2);
  assert.equal(logged.length, 1, "logged once for the export");
  assert.ok(!logged.join("\n").includes("@"), "the log line carries no address (type and frames only)");
});

/** The real SDK's doc() refuses, synchronously, a path that doesn't name a document (an id with one "/" names a
 *  collection); the in-memory store doesn't, so these tests add that refusal while they run. */
function sdkDocPaths() {
  const coll = Object.getPrototypeOf(env.db.collection("terms"));
  const real = coll.doc;
  coll.doc = function (id) {
    const ref = real.call(this, id);
    if (ref.path.split("/").length % 2) throw new Error(`Value for argument "documentPath" must point to a document, but was "${id}". Your path does not contain an even number of components.`);
    return ref;
  };
  return () => {
    coll.doc = real;
  };
}

test("odd hand-written rows (security T1.2): a date no Date can hold and a term id with a slash still give 200 with the row shown; a mixed-case id is 'not counted', as sign-in never reads it; a row the code can't read is left out, counted and noted, never shown", async () => {
  fresh();
  const HUGE = "huge@school.edu"; // admin, addedAt written in the console as 1e17 ms; updatedAt as {seconds: 1e14}
  const SLASH = "slash@school.edu"; // advisor whose terms hold "a/b" (doc() throws on it) and one real term
  const FAR = "far@school.edu"; // advisor whose end date is 1e17 ms: no instant, so never active
  const MIXED = "Boss@School.edu"; // an admin row under a mixed-case id
  env.seed(`access/${HUGE}`, { role: "admin", addedBy: OWNER, addedAt: 1e17, updatedAt: { seconds: 1e14 } });
  env.seed(`access/${SLASH}`, fx.advisorDoc(["BIDA"], { addedBy: LEAD, workspaceId: "ws1", expiresAt: at(30), terms: ["a/b", "t1"] }));
  env.seed(`access/${FAR}`, fx.advisorDoc(["BIDA"], { addedBy: LEAD, workspaceId: "ws1", expiresAt: 1e17 }));
  env.seed(`access/${MIXED}`, { role: "admin", addedBy: OWNER, addedAt: at(-5) });
  const unpatch = sdkDocPaths();
  let r;
  let csv;
  try {
    r = await get(OWNER, "?format=json");
    csv = await get(OWNER);
  } finally {
    unpatch();
  }
  assert.equal(r.status, 200, r.text);
  assert.equal(csv.status, 200, csv.text);
  const row = (email) => r.json.rows.find((x) => x.email === email);
  assert.deepEqual([row(HUGE).status, row(HUGE).addedAt, row(HUGE).changedAt], ["active", null, null], "shown (sign-in honours its role), the dates left blank");
  assert.deepEqual([row(SLASH).status, row(SLASH).terms], ["active", ["a/b (no longer exists)", "Fall 2027"]], "the odd id is never looked up");
  assert.deepEqual([row(FAR).status, row(FAR).endsAt], ["not counted", null]);
  assert.equal(row(MIXED).status, "not counted", "sign-in reads access/{the address in lower case}, never this row");
  // what the app really gives those addresses
  for (const [email, role] of [
    [MIXED, null],
    [MIXED.toLowerCase(), null],
    [FAR, null],
    [HUGE, "admin"],
  ]) {
    forgetNoAccess(email.toLowerCase());
    const me = await fx.call(R.me, "GET", { email, path: "/api/me" }, env);
    assert.equal(me.status, 200, `${email}: ${me.text}`);
    assert.equal(me.json.role, role, email);
  }
  assert.deepEqual([r.json.counts.notRead, r.json.note], [0, null]);

  // a value the code can't take at all (the real SDK hands back Firestore's own types; this stands in for any odd
  // row the code doesn't foresee): the row is left out and counted, the note says so, nothing of it travels
  class Unreadable {
    toMillis() {
      throw new RangeError("not a time");
    }
  }
  const WEIRD = "weird-row@school.edu";
  env.seed(`access/${WEIRD}`, { role: "admin", addedBy: OWNER, addedAt: new Unreadable() });
  const logged = [];
  const consoleError = console.error;
  console.error = (...a) => logged.push(a.join(" "));
  let j;
  let c;
  try {
    j = await get(OWNER, "?format=json");
    c = await get(OWNER);
  } finally {
    console.error = consoleError;
  }
  assert.equal(j.status, 200, j.text);
  assert.equal(c.status, 200, c.text);
  assert.equal(j.json.counts.notRead, 1);
  assert.equal(j.json.counts.rows, r.json.counts.rows, "every other row still there");
  assert.equal(
    j.json.note,
    "Rows not read: 1. One row of the access list couldn't be read, so it is left out of this review and its contents aren't shown. Fix or remove it in the Firebase console (Firestore, the access collection), then download the review again.",
  );
  assert.equal(AR.rowsNotReadNote(2).slice(0, 52), "Rows not read: 2. 2 rows of the access list couldn't");
  for (const text of [j.text, c.text]) assert.ok(!text.includes(WEIRD), "nothing of the row travels");
  const lines = parseCsv(c.text);
  assert.deepEqual(lines.at(-1), [j.json.note, ...AR.ACCESS_REVIEW_COLUMNS.slice(1).map(() => "")], "the CSV's last line, in the first column");
  assert.equal(lines.length, 1 + r.json.rows.length + 1);
  assert.deepEqual(chain(env).slice(-2).map((e) => e.details.notRead), [1, 1], "the chain entry counts it");
  assert.equal(logged.length, 2, "logged once per export");
  assert.ok(!logged.join("\n").includes("@"), "type and frames only");
});

test("pure parts: reviewRowOf copies only its fields, ownerRowOf leaves the uid and Google id behind, reviewCounts adds up", () => {
  const now = Date.UTC(2026, 9, 26);
  const row = AR.reviewRowOf(LEAD, { role: "admin", name: "  Scheduling Lead ", addedBy: OWNER, addedAt: "2026-01-01T00:00:00.000Z", token: "x", nested: { secret: 1 } }, new Map(), now);
  assert.deepEqual(row, {
    kind: "staff",
    email: LEAD,
    name: "Scheduling Lead",
    role: "Admin",
    access: "edit",
    download: true,
    programs: [],
    terms: [],
    addedBy: OWNER,
    addedAt: "2026-01-01T00:00:00.000Z",
    changedBy: "",
    changedAt: null,
    endsAt: null,
    status: "active",
    lastSignInAt: null,
    lastSignIn: "never",
  });
  const owner = AR.ownerRowOf(fx.ownerDoc(OWNER, { previous: { email: "before@school.edu", uid: "uid-before" } }));
  assert.equal(owner.addedBy, "before@school.edu");
  assert.ok(!JSON.stringify(owner).includes("uid-"), "no uid");
  assert.equal(AR.ownerRowOf(fx.ownerDoc()).addedBy, "", "the first owner, claimed at setup");
  assert.deepEqual(AR.withSignIn(row, { at: null, known: false }).lastSignIn, "unknown");
  assert.deepEqual(AR.withSignIn(row, { at: null, known: true }).lastSignIn, "never");
  assert.deepEqual(AR.withSignIn({ ...row, lastSignInAt: "2026-02-01T00:00:00.000Z" }, { at: "2026-01-01T00:00:00.000Z", known: true }).lastSignInAt, "2026-02-01T00:00:00.000Z");
  assert.equal(AR.accessReviewFileName("2026-10-27T03:30:00.000Z", "csv"), "access_review_2026-10-26.csv", "the Eastern date (11:30 PM on the 26th)");
  // round 9 (QA N5): the browser's fallback name, when no Content-Disposition came back, is the server's own name
  for (const at of ["2026-10-27T03:30:00.000Z", "2026-10-27T04:30:00.000Z", "2026-03-08T07:30:00.000Z", "2026-01-01T12:00:00.000Z"]) {
    assert.equal(datedFileName("access_review", "csv", new Date(at)), AR.accessReviewFileName(at, "csv"), at);
  }
  // a stored instant no Date can hold is no instant (roles.expiresAtOf), so the rows' ISO dates never throw
  assert.deepEqual([expiresAtOf(1e17), expiresAtOf(-1e17), expiresAtOf({ seconds: 1e14 }), expiresAtOf(8.64e15), expiresAtOf(Timestamp.fromMillis(NOW))], [null, null, null, 8.64e15, NOW]);
  assert.deepEqual(AR.reviewRowOf("x@school.edu", { role: "admin", addedAt: 1e17 }, new Map(), now).addedAt, null, "no RangeError");
  assert.equal(AR.reviewRowOf("Boss@School.edu", { role: "admin" }, new Map(), now).status, "not counted", "a mixed-case id is never read by sign-in");
  const counts = AR.reviewCounts([owner, row, { ...row, role: "Viewer (read only)", status: "not counted", lastSignIn: "unknown" }]);
  assert.deepEqual(counts, { rows: 3, notRead: 0, owner: 1, staff: 2, advisors: 0, superadmins: 0, admins: 1, editors: 0, viewers: 1, active: 2, ended: 0, notCounted: 1, neverSignedIn: 2, signInUnknown: 1 });
});

test("the Access page: the button sits in the panel only super admins and the App owner see, and downloads through the recorded route", () => {
  const page = readFileSync(new URL("../app/(app)/access/page.tsx", import.meta.url), "utf8");
  assert.match(page, /\{role === "superadmin" \? \(\s*<AccessManager \/>/, "AccessManager renders only for role superadmin (the App owner is one)");
  const manager = page.slice(page.indexOf("function AccessManager()"));
  assert.ok(manager.includes("Download access review (CSV)"), "the button is in AccessManager");
  // round 9 (QA S5): a help line under it says who is listed, what the columns mean and that the download is logged
  assert.match(manager, /<p className=\{cx\("tiny muted", s\.reviewHelp\)\}>\{ACCESS_REVIEW_HELP\}<\/p>/);
  const words = readFileSync(new URL("./access-text.ts", import.meta.url), "utf8");
  assert.match(words, /ACCESS_REVIEW_HELP =\n\s+"A CSV of everyone who can sign in: .*Each download is recorded in the activity log\.";/);
  assert.match(manager, /await api\.downloadAccessReview\(\)/);
  const before = page.slice(0, page.indexOf("function AccessManager()"));
  assert.ok(!before.includes("downloadAccessReview"), "nowhere else on the page");
  const api = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
  assert.match(api, /export const ACCESS_REVIEW_PATH = "\/api\/access\/review";/);
  assert.match(api, /downloadAuthenticated\(ACCESS_REVIEW_PATH, datedFileName\("access_review", "csv"\)\)/, "the fallback name is dated like the server's (round 9, QA N5)");
  // the route file holds the handler only; the work is in src/lib/access-review.ts
  const routeFile = readFileSync(new URL("../app/api/access/review/route.ts", import.meta.url), "utf8");
  assert.match(routeFile, /requireRole\(req, "superadmin", ACCESS_REVIEW_REFUSAL\)/);
  assert.ok(!/adminDb|appendAudit|csvText/.test(routeFile), "no logic in the route file");
});

test("round 9 (QA S2): Can edit comes from each person's real role and grants, row by row, for a mixed-role list", () => {
  const now = Date.UTC(2026, 9, 26, 15);
  const later = Timestamp.fromMillis(now + 30 * DAY);
  const earlier = Timestamp.fromMillis(now - DAY);
  const none = new Map();
  const row = (email, data) => AR.reviewRowOf(email, data, none, now);
  const cases = [
    // [who, row, access, download, the CSV's Access cell]
    ["owner", AR.ownerRowOf(fx.ownerDoc(OWNER)), "edit", true, "Can edit · manages access · App owner settings and handing the app over"],
    ["co-owner", row("co@school.edu", { role: "superadmin", coOwner: true }), "edit", true, "Can edit · manages access · App owner settings (not handing the app over)"],
    ["super admin", row("sa2@school.edu", { role: "superadmin", download: false }), "edit", true, "Can edit · manages access"],
    ["admin", row("ad@school.edu", { role: "admin" }), "edit", true, "Can edit · creates and deletes terms · manages advisors"],
    ["editor, downloads off", row("ed2@school.edu", { role: "editor", download: false }), "edit", false, "Can edit"],
    ["viewer", row("vw@school.edu", { role: "viewer" }), "read", true, "Read only"],
    ["viewer, downloads off", row("vw2@school.edu", { role: "viewer", download: false }), "read", false, "Read only"],
    ["advisor with edit", row("a1@school.edu", fx.advisorDoc(["BIDA"], { access: "edit", download: true, expiresAt: later })), "edit", true, "Can edit (their programs only)"],
    ["advisor without edit", row("a2@school.edu", fx.advisorDoc(["BIDA"], { access: "read", download: false, expiresAt: later })), "read", false, "Read only (asks for changes)"],
    ["advisor past the end date", row("a3@school.edu", fx.advisorDoc(["BIDA"], { access: "edit", download: true, expiresAt: earlier })), "none", false, "No access"],
    ["a non-.edu admin row", row("lead@example.com", { role: "admin" }), "none", false, "No access"],
    ["a mixed-case id", row("Boss@School.edu", { role: "superadmin" }), "none", false, "No access"],
    ["an unknown role", row("odd2@school.edu", { role: "boss" }), "none", false, "No access"],
  ];
  for (const [who, r, access, download, cell] of cases) {
    assert.deepEqual([r.access, r.download, AR.reviewAccessText(r)], [access, download, cell], who);
    assert.equal(AR.reviewCsvRow(r)[AR.ACCESS_REVIEW_COLUMNS.indexOf("Access")], cell, `${who}: the CSV cell`);
    assert.match(cell, /^(Can edit|Read only|No access)/, `${who}: a filter on the first words still works`);
  }
  assert.equal(cases.filter(([, r]) => r.access === "edit").length, 6, "not every row can edit");
  // a co-owner still counts as a super admin
  const counts = AR.reviewCounts(cases.map(([, r]) => r));
  assert.equal(counts.superadmins, 3, "the co-owner, the super admin and the mixed-case super admin row");
});

test("round 9 (QA N4): an advisor row parseAdvisorDoc can't read is counted as notRead by an explicit check, never a throw", () => {
  const src = readFileSync(new URL("./access-review.ts", import.meta.url), "utf8");
  assert.ok(!src.includes("parseAdvisorDoc(email, data)!"), "no non-null assertion");
  assert.match(src, /const g = parseAdvisorDoc\(email, data\);\n\s+if \(!g\) return null;/);
  assert.match(src, /if \(row\) read\.push\(row\);\n\s+else notRead \+= 1;/);
  // the null path itself: a row whose role reads "advisor" to roleFor and the branch (the first two reads) but not to
  // the parser (a value that changes under the code stands in for any odd row nobody foresaw)
  const flaky = { get role() { this.n = (this.n ?? 0) + 1; return this.n <= 2 ? "advisor" : "editor"; } };
  assert.equal(AR.reviewRowOf("flaky@school.edu", flaky, new Map(), Date.UTC(2026, 9, 26)), null);
});

test("round 10 (O2): a configured platform operator gets one line of its own in the CSV (never its address) and operatorConfigured in the JSON", async () => {
  fresh();
  env.token(SA);
  process.env.PLATFORM_OPERATOR_EMAIL = "operator@example.com";
  try {
    const csv = await get(SA);
    assert.equal(csv.status, 200, csv.text);
    assert.ok(!csv.text.includes("operator@example.com"), "the operator's address stays on the server");
    const rows = parseCsv(csv.text);
    const line = rows.find((r) => r[0] === "Platform operator");
    assert.deepEqual(line.slice(0, 5), ["Platform operator", "(server setting; address not shown)", "", "Platform operator · Super admin", "Can edit · manages access · every workspace · App owner settings (not handing the app over)"]);
    assert.equal(line.length, rows[0].length, "a whole row of cells");
    const json = await get(SA, "?format=json");
    assert.equal(json.json.operatorConfigured, true);
    assert.ok(!json.text.includes("operator@example.com"));
    assert.ok(!json.json.rows.some((r) => r.role.startsWith("Platform operator")), "no row: the rows are the access list");
    // a .edu value is refused, so no line
    process.env.PLATFORM_OPERATOR_EMAIL = "ops@school.edu";
    assert.ok(!parseCsv((await get(SA)).text).some((r) => r[0] === "Platform operator"));
  } finally {
    delete process.env.PLATFORM_OPERATOR_EMAIL;
  }
  assert.equal((await get(SA, "?format=json")).json.operatorConfigured, false);
});
