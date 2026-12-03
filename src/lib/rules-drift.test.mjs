// node --test src/lib/rules-drift.test.mjs — security T1.6: the rules drift check, without the network.
//   scripts/verify/rules_compare.mjs  the pure compare: normalizing (line ends, BOM, trailing whitespace, trailing
//                                     blank lines, nothing else), the rules file picked from a ruleset's files, the
//                                     unified diff (checked by applying it back, strictly, on 300 generated pairs);
//   scripts/verify/rules_drift.mjs    the two GETs (release → ruleset) against a fake fetch: the URLs, the bearer
//                                     header, a match and a drift fixture, every HTTP problem as one sentence that never
//                                     carries the token or the response body; the credential check (none → refused
//                                     before any network call); every credential shape scripts/admin-target.mjs
//                                     accepts gets its own google-auth-library client (fake credential objects, no
//                                     token asked for); the whole command, run offline
//                                     (tests/fixtures/rules-drift-offline.mjs), with a service-account key file in
//                                     GOOGLE_APPLICATION_CREDENTIALS and with a gcloud sign-in; the command line's
//                                     refusals and exit status 2.
// The fixtures are the repo's own firestore.rules and small made-up rules; no real credential or project data.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CMP = await import("../../scripts/verify/rules_compare.mjs");
const DRIFT = await import("../../scripts/verify/rules_drift.mjs");
const { Refusal } = await import("../../scripts/admin-target.mjs");
const SCRIPT = join(ROOT, "scripts", "verify", "rules_drift.mjs");

const REPO_RULES = readFileSync(join(ROOT, "firestore.rules"), "utf8");
const PROJECT = "demo-drift-test";
const TOKEN = "ya29.test-only-token-never-printed";
const RULESET = `projects/${PROJECT}/rulesets/0a1b2c3d-4e5f-6789-abcd-ef0123456789`;

/** A fake Rules API: answers the release and the ruleset, records every request. */
function fakeApi({ deployed = REPO_RULES, releaseStatus = 200, rulesetStatus = 200, files = null, rulesetName = RULESET, body = null } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const json = (status, data) => ({ status, json: async () => data, text: async () => JSON.stringify(data) });
    if (url.endsWith("/releases/cloud.firestore")) {
      if (releaseStatus !== 200) return json(releaseStatus, body ?? { error: { message: "Permission denied for caller someone@example.org" } });
      return json(200, { name: `projects/${PROJECT}/releases/cloud.firestore`, rulesetName, updateTime: "2026-10-20T14:00:00.000000Z" });
    }
    if (rulesetStatus !== 200) return json(rulesetStatus, body ?? { error: { message: "nope" } });
    return json(200, { name: rulesetName, source: { files: files ?? [{ name: "firestore.rules", content: deployed, fingerprint: "AAAA" }] } });
  };
  return { fetch, calls };
}

// ---------- the pure compare ----------
test("normalizeRules forgives CRLF, a BOM, trailing whitespace and trailing blank lines, and nothing else", () => {
  const base = "rules_version = '2';\nservice cloud.firestore {\n  match /x/{y} { allow get: if false; }\n}";
  for (const variant of [
    base.replace(/\n/g, "\r\n"),
    `\uFEFF${base}`,
    base.replace(/;\n/g, ";   \n").replace(/\{\n/g, "{\t\n"),
    `${base}\n\n\n`,
    `${base}\r\n \r\n`,
  ]) {
    assert.equal(CMP.normalizeRules(variant), base, JSON.stringify(variant));
    assert.equal(CMP.compareRules(variant, base).match, true);
  }
  for (const different of [base.replace("  match", "    match"), base.replace("false", "true"), `// a comment\n${base}`, base.replace("\n}", "\n\n}")]) {
    assert.equal(CMP.compareRules(different, base).match, false, JSON.stringify(different));
  }
});

test("match fixture: the repo's own firestore.rules, deployed with CRLF line ends and trailing spaces, is a match", () => {
  const deployed = REPO_RULES.split("\n").map((l) => `${l}  `).join("\r\n");
  const r = CMP.compareRules(deployed, REPO_RULES);
  assert.equal(r.match, true);
  assert.equal(r.diff, "");
  assert.equal(r.lines, CMP.normalizeRules(REPO_RULES).split("\n").length);
  assert.ok(r.lines > 50, `${r.lines} lines in firestore.rules`);
});

test("drift fixture: one rule opened up in the console is a drift, with a unified diff deployed (-) → repo (+)", () => {
  const deployed = "rules_version = '2';\nservice cloud.firestore {\n  match /databases/{db}/documents {\n    match /{doc=**} {\n      allow read: if true;\n    }\n  }\n}\n";
  const repo = "rules_version = '2';\nservice cloud.firestore {\n  match /databases/{db}/documents {\n    match /{doc=**} {\n      allow read: if false;\n    }\n  }\n}\n";
  const r = CMP.compareRules(deployed, repo, { deployedLabel: "deployed X", repoLabel: "repo firestore.rules" });
  assert.equal(r.match, false);
  assert.equal(
    r.diff,
    [
      "--- deployed X",
      "+++ repo firestore.rules",
      "@@ -2,7 +2,7 @@",
      " service cloud.firestore {",
      "   match /databases/{db}/documents {",
      "     match /{doc=**} {",
      "-      allow read: if true;",
      "+      allow read: if false;",
      "     }",
      "   }",
      " }",
      "",
    ].join("\n"),
  );
  // and on the real file: a removed deny line and an added rule, both shown, in one or more hunks
  const opened = REPO_RULES.replace("rules_version = '2';", "rules_version = '2';\n// edited in the console") + "\n// another\n";
  const d = CMP.compareRules(opened, REPO_RULES);
  assert.equal(d.match, false);
  assert.match(d.diff, /^-\/\/ edited in the console$/m);
  assert.match(d.diff, /^-\/\/ another$/m);
  assert.ok(applyUnified(CMP.normalizeRules(opened), d.diff) === CMP.normalizeRules(REPO_RULES), "the diff turns the deployed rules into the repo's");
});

/** Apply a unified diff strictly (every context and removed line exactly where the header says; no offset, no fuzz). */
function applyUnified(aText, diff) {
  const a = aText === "" ? [] : aText.split("\n");
  const out = [];
  let ai = 0;
  const lines = diff.replace(/\n$/, "").split("\n");
  assert.ok(lines[0].startsWith("--- ") && lines[1].startsWith("+++ "), "the two file lines");
  for (let k = 2; k < lines.length; ) {
    const h = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(lines[k]);
    assert.ok(h, `a hunk header: ${lines[k]}`);
    const [aStart, aLen, bStart, bLen] = h.slice(1).map(Number);
    const at = aLen ? aStart - 1 : aStart;
    assert.ok(at >= ai, "hunks in order, not overlapping");
    assert.equal(out.length + (at - ai), bLen ? bStart - 1 : bStart, "the + start matches the output so far");
    while (ai < at) out.push(a[ai++]);
    let seenA = 0;
    let seenB = 0;
    for (k++; k < lines.length && !lines[k].startsWith("@@"); k++) {
      const [op, text] = [lines[k][0], lines[k].slice(1)];
      if (op === " " || op === "-") {
        assert.equal(a[ai], text, `line ${ai + 1} as the hunk says`);
        ai++;
        seenA++;
      }
      if (op === " " || op === "+") {
        out.push(text);
        seenB++;
      }
    }
    assert.equal(seenA, aLen, "the - count");
    assert.equal(seenB, bLen, "the + count");
  }
  while (ai < a.length) out.push(a[ai++]);
  return out.join("\n");
}

test("unifiedDiff: equal texts give nothing; 300 generated pairs each apply back exactly (strict positions and counts)", () => {
  assert.equal(CMP.unifiedDiff("a\nb", "a\nb"), "");
  assert.equal(CMP.unifiedDiff("", "x"), "--- a\n+++ b\n@@ -0,0 +1,1 @@\n+x\n");
  assert.equal(CMP.unifiedDiff("x", ""), "--- a\n+++ b\n@@ -1,1 +0,0 @@\n-x\n");
  let seed = 20261026;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let t = 0; t < 300; t++) {
    const a = Array.from({ length: Math.floor(rnd() * 30) }, () => `l${Math.floor(rnd() * 6)}`);
    const b = a.filter(() => rnd() > 0.2).map((x) => (rnd() < 0.15 ? `m${Math.floor(rnd() * 6)}` : x));
    if (rnd() < 0.3) b.splice(Math.floor(rnd() * (b.length + 1)), 0, "new");
    const [A, B] = [a.join("\n"), b.join("\n")];
    const d = CMP.unifiedDiff(A, B, { context: Math.floor(rnd() * 4) });
    if (A === B) assert.equal(d, "");
    else assert.equal(applyUnified(A, d), B, JSON.stringify({ A, B, d }));
  }
});

test("pickRulesetSource: the file firebase.json deploys, else the only file; several without it, or none, are refused", () => {
  const f = (name, content = name) => ({ name, content, fingerprint: "x" });
  assert.deepEqual(CMP.pickRulesetSource({ source: { files: [f("other.rules"), f("firestore.rules", "THE ONE")] } }), { name: "firestore.rules", content: "THE ONE" });
  assert.deepEqual(CMP.pickRulesetSource({ source: { files: [f("rules/firestore.rules", "NESTED")] } }, "firestore.rules"), { name: "rules/firestore.rules", content: "NESTED" });
  assert.deepEqual(CMP.pickRulesetSource({ source: { files: [f("database.rules", "ONLY")] } }), { name: "database.rules", content: "ONLY" });
  assert.throws(() => CMP.pickRulesetSource({ source: { files: [f("a.rules"), f("b.rules")] } }), (e) => e instanceof CMP.CompareError && /2 files and none named firestore\.rules/.test(e.message));
  assert.throws(() => CMP.pickRulesetSource({ source: { files: [f("firestore.rules"), f("x/firestore.rules")] } }), /more than one/);
  for (const empty of [{}, { source: {} }, { source: { files: [] } }, { source: { files: [{ name: "firestore.rules" }] } }, null]) {
    assert.throws(() => CMP.pickRulesetSource(empty), (e) => e instanceof CMP.CompareError && /no source file/.test(e.message));
  }
});

// ---------- the two GETs (fake fetch) ----------
test("readDeployedRules: GET the release, then its ruleset, with the bearer token; a match and a drift through the same path", async () => {
  const api = fakeApi();
  const got = await DRIFT.readDeployedRules({ project: PROJECT, token: TOKEN, fetch: api.fetch });
  assert.deepEqual(
    api.calls.map((c) => c.url),
    [`https://firebaserules.googleapis.com/v1/projects/${PROJECT}/releases/cloud.firestore`, `https://firebaserules.googleapis.com/v1/${RULESET}`],
  );
  for (const c of api.calls) {
    assert.equal(c.init.method, "GET", "read-only: GET and nothing else");
    assert.equal(c.init.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(c.init.headers["x-goog-user-project"], undefined, "a service account needs no quota project header");
    assert.equal(c.init.body, undefined);
  }
  assert.equal(got.rulesetName, RULESET);
  assert.equal(got.releasedAt, "2026-10-20T14:00:00.000000Z");
  assert.equal(got.source.name, "firestore.rules");
  const match = CMP.compareRules(got.source.content, REPO_RULES);
  assert.equal(match.match, true);
  const lines = DRIFT.driftLines({ project: PROJECT, rulesetName: got.rulesetName, releasedAt: got.releasedAt, rulesFile: "firestore.rules", result: match });
  assert.match(lines.join("\n"), /^match: the deployed rules are the repo's firestore\.rules \(\d+ lines;/m);
  // user credentials send the quota project
  const user = fakeApi({ deployed: REPO_RULES.replace("allow get", "allow read") });
  const drifted = await DRIFT.readDeployedRules({ project: PROJECT, token: TOKEN, fetch: user.fetch, userProject: PROJECT });
  assert.ok(user.calls.every((c) => c.init.headers["x-goog-user-project"] === PROJECT));
  const drift = CMP.compareRules(drifted.source.content, REPO_RULES);
  assert.equal(drift.match, false);
  const out = DRIFT.driftLines({ project: PROJECT, rulesetName: drifted.rulesetName, releasedAt: null, rulesFile: "firestore.rules", result: drift }).join("\n");
  assert.match(out, /^drift: the deployed rules differ from the repo's firestore\.rules\. Unified diff, deployed \(-\) → repo \(\+\):$/m);
  assert.match(out, /^-.*allow read/m);
  assert.match(out, /^\+.*allow get/m);
  assert.ok(!out.includes(TOKEN));
});

test("readDeployedRules: every problem is one sentence with the HTTP status, never the token or the response body", async () => {
  const cases = [
    [{ releaseStatus: 401 }, /HTTP 401.*expired or were revoked/],
    [{ releaseStatus: 403 }, /may not read project demo-drift-test's rules \(HTTP 403 on the release\).*firebaserules\.releases\.get and firebaserules\.rulesets\.get.*read-only/],
    [{ releaseStatus: 404 }, /has no Firestore rules release/],
    [{ releaseStatus: 500 }, /answered HTTP 500 for the release/],
    [{ rulesetStatus: 403 }, /HTTP 403 on the ruleset/],
    [{ rulesetStatus: 404 }, /released ruleset was not found/],
    [{ rulesetStatus: 429 }, /rate limiting/],
    [{ rulesetName: "projects/another-project/rulesets/abc" }, /names no ruleset of this project/],
    [{ rulesetName: `projects/${PROJECT}/rulesets/../../evil` }, /names no ruleset of this project/],
    [{ files: [{ name: "a.rules", content: "x" }, { name: "b.rules", content: "y" }] }, /2 files and none named firestore\.rules/],
  ];
  for (const [opts, pattern] of cases) {
    const api = fakeApi(opts);
    await assert.rejects(
      DRIFT.readDeployedRules({ project: PROJECT, token: TOKEN, fetch: api.fetch }),
      (err) => {
        assert.ok(err instanceof Refusal, err.message);
        assert.match(err.message, pattern);
        for (const secret of [TOKEN, "someone@example.org", "Permission denied", "nope"]) assert.ok(!err.message.includes(secret), `never ${secret}`);
        return true;
      },
      JSON.stringify(opts),
    );
    if (opts.rulesetName) assert.equal(api.calls.length, 1, "a ruleset of another project is never fetched");
  }
  const down = async () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
  };
  await assert.rejects(DRIFT.readDeployedRules({ project: PROJECT, token: TOKEN, fetch: down }), /can't be reached for the release \(ENOTFOUND\)/);
});

// ---------- credentials and the command line ----------
test("findCredentials: FIREBASE_SERVICE_ACCOUNT (this project only), else the ADC file; none at all is refused before any network call", () => {
  const key = { type: "service_account", project_id: PROJECT, client_email: "reader@demo-drift-test.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\nTESTONLY\n-----END PRIVATE KEY-----\n" };
  const noFiles = { exists: () => false, home: "/nowhere", platform: "linux" };
  assert.deepEqual(DRIFT.findCredentials(PROJECT, { env: { FIREBASE_SERVICE_ACCOUNT: JSON.stringify(key) }, ...noFiles }), { kind: "service_account", key });
  const b64 = Buffer.from(JSON.stringify(key)).toString("base64");
  assert.equal(DRIFT.findCredentials(PROJECT, { env: { FIREBASE_SERVICE_ACCOUNT: b64 }, ...noFiles }).kind, "service_account");
  assert.throws(() => DRIFT.findCredentials("other-project", { env: { FIREBASE_SERVICE_ACCOUNT: JSON.stringify(key) }, ...noFiles }), /belongs to project demo-drift-test, not other-project/);
  // a value that isn't a key: refused without quoting it (JSON.parse's own message would)
  assert.throws(
    () => DRIFT.findCredentials(PROJECT, { env: { FIREBASE_SERVICE_ACCOUNT: '{"private_key": "SECRET-PART' }, ...noFiles }),
    (e) => e instanceof Refusal && /isn't a service-account key/.test(e.message) && !e.message.includes("SECRET"),
  );
  assert.throws(() => DRIFT.findCredentials(PROJECT, { env: {}, ...noFiles }), (e) => e instanceof Refusal && /no Google credentials.*Nothing was read/.test(e.message));
  // the ADC file: where gcloud writes it, or GOOGLE_APPLICATION_CREDENTIALS / CLOUDSDK_CONFIG
  // 2026-10-31: expected with the host's join, as adcPath builds it, so the test also passes on Windows
  assert.equal(DRIFT.adcPath({}, "/home/u", "linux"), join("/home/u", ".config", "gcloud", "application_default_credentials.json"));
  assert.equal(DRIFT.adcPath({ CLOUDSDK_CONFIG: "/cfg" }, "/home/u", "linux"), join("/cfg", "application_default_credentials.json"));
  assert.equal(DRIFT.adcPath({ GOOGLE_APPLICATION_CREDENTIALS: "/k.json" }, "/home/u", "linux"), "/k.json");
  assert.match(DRIFT.adcPath({ APPDATA: "C:\\Users\\u\\AppData\\Roaming" }, "C:\\Users\\u", "win32"), /gcloud.application_default_credentials\.json$/);
  const adcFile = join("/home/u", ".config", "gcloud", "application_default_credentials.json");
  const adc = { exists: (f) => f === adcFile, readFile: () => '{"type": "authorized_user", "refresh_token": "TESTONLY"}', home: "/home/u", platform: "linux" };
  assert.deepEqual(DRIFT.findCredentials(PROJECT, { env: {}, ...adc }), { kind: "authorized_user", file: adcFile });
  assert.throws(() => DRIFT.findCredentials(PROJECT, { env: {}, ...adc, readFile: () => "not json" }), /can't be read as JSON/);
});

// ---------- every credential shape admin-target.mjs accepts (fake credential objects; no token is ever asked for) ----------
const FAKE_KEY = "-----BEGIN PRIVATE KEY-----\nTESTONLY-NOT-A-KEY\n-----END PRIVATE KEY-----\n";
const SA_EMAIL = `rules-reader@${PROJECT}.iam.gserviceaccount.com`;
const CRED = {
  service_account: { type: "service_account", project_id: PROJECT, private_key_id: "0123abcd", private_key: FAKE_KEY, client_email: SA_EMAIL, client_id: "1234567890", token_uri: "https://oauth2.googleapis.com/token" },
  authorized_user: { type: "authorized_user", client_id: "000-test.apps.googleusercontent.com", client_secret: "TESTONLY-SECRET", refresh_token: "TESTONLY-REFRESH", quota_project_id: PROJECT },
  impersonated_service_account: {
    type: "impersonated_service_account",
    service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${SA_EMAIL}:generateAccessToken`,
    source_credentials: { type: "authorized_user", client_id: "000-test.apps.googleusercontent.com", client_secret: "TESTONLY-SECRET", refresh_token: "TESTONLY-REFRESH" },
    delegates: [],
  },
  external_account: {
    type: "external_account",
    audience: "//iam.googleapis.com/projects/123456/locations/global/workloadIdentityPools/test-pool/providers/test-provider",
    subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
    token_url: "https://sts.googleapis.com/v1/token",
    credential_source: { file: "/nonexistent/offline-test-token" },
  },
  external_account_authorized_user: {
    type: "external_account_authorized_user",
    audience: "//iam.googleapis.com/locations/global/workforcePools/test-pool/providers/test-provider",
    refresh_token: "TESTONLY-REFRESH",
    token_url: "https://sts.googleapis.com/v1/oauthtoken",
    token_info_url: "https://sts.googleapis.com/v1/introspect",
    client_id: "test-client",
    client_secret: "TESTONLY-SECRET",
  },
};
const SECRETS = [FAKE_KEY, "TESTONLY-NOT-A-KEY", "TESTONLY-SECRET", "TESTONLY-REFRESH"];

test("credentials: a service-account key file named by GOOGLE_APPLICATION_CREDENTIALS, and every other shape admin-target.mjs accepts, gets its own client from the file found, without a TypeError or a network call", async () => {
  const G = await import("google-auth-library");
  const dir = mkdtempSync(join(tmpdir(), "rules-drift-creds-"));
  const file = (name, obj) => {
    const f = join(dir, name);
    writeFileSync(f, typeof obj === "string" ? obj : JSON.stringify(obj));
    return f;
  };
  const find = (env, home = join(dir, "home")) => DRIFT.findCredentials(PROJECT, { env, home, platform: "linux" });
  // the finding: an ADC file of type service_account has no `key`; the library loads that very file
  const saFile = file("sa.json", CRED.service_account);
  const sa = find({ GOOGLE_APPLICATION_CREDENTIALS: saFile });
  assert.deepEqual(sa, { kind: "service_account", file: saFile }, "an ADC key file: the file, not a key read by this script");
  const saClient = await DRIFT.credentialClient(sa);
  assert.ok(saClient instanceof G.JWT, saClient.constructor.name);
  assert.equal(saClient.email, SA_EMAIL, "the key file's own service account");
  assert.deepEqual(saClient.scopes, ["https://www.googleapis.com/auth/cloud-platform"]);
  assert.equal(DRIFT.quotaProjectFor(sa, PROJECT), null, "a service account needs no quota project header");
  // FIREBASE_SERVICE_ACCOUNT, raw and base64: a JWT client from the key in the variable, ahead of any ADC file
  for (const value of [JSON.stringify(CRED.service_account), Buffer.from(JSON.stringify(CRED.service_account)).toString("base64")]) {
    const env = find({ FIREBASE_SERVICE_ACCOUNT: value, GOOGLE_APPLICATION_CREDENTIALS: saFile });
    assert.equal(env.kind, "service_account");
    assert.ok(env.key && !env.file, "the variable wins over the ADC file");
    const c = await DRIFT.credentialClient(env);
    assert.ok(c instanceof G.JWT);
    assert.equal(c.email, SA_EMAIL);
  }
  // the ADC file wherever admin-target.mjs looks for it: CLOUDSDK_CONFIG, and the gcloud default under HOME
  mkdirSync(join(dir, "cfg"));
  assert.throws(() => find({ CLOUDSDK_CONFIG: join(dir, "cfg") }), /no Google credentials/, "an empty gcloud folder is no credentials");
  const userFile = file(join("cfg", "application_default_credentials.json"), CRED.authorized_user);
  const u = find({ CLOUDSDK_CONFIG: join(dir, "cfg") });
  assert.deepEqual(u, { kind: "authorized_user", file: userFile });
  assert.ok((await DRIFT.credentialClient(u)) instanceof G.UserRefreshClient);
  assert.equal(DRIFT.quotaProjectFor(u, PROJECT), PROJECT, "a person's sign-in sends the quota project");
  mkdirSync(join(dir, "home", ".config", "gcloud"), { recursive: true });
  const shapes = [
    ["impersonated_service_account", G.Impersonated, (c) => assert.equal(c.targetPrincipal, SA_EMAIL), null],
    ["external_account", G.BaseExternalAccountClient, (c) => assert.match(c.audience, /workloadIdentityPools/), null],
    ["external_account_authorized_user", G.ExternalAccountAuthorizedUserClient, () => {}, PROJECT],
  ];
  for (const [kind, Client, check, quota] of shapes) {
    const f = file(join("home", ".config", "gcloud", "application_default_credentials.json"), CRED[kind]);
    const creds = find({});
    assert.deepEqual(creds, { kind, file: f }, kind);
    const c = await DRIFT.credentialClient(creds);
    assert.ok(c instanceof Client, `${kind}: ${c.constructor.name}`);
    check(c);
    assert.equal(DRIFT.quotaProjectFor(creds, PROJECT), quota, kind);
  }
  // refused before any network call, never echoing the file: an unknown kind, a key of another project
  const unknown = file("odd.json", { type: "TESTONLY-SECRET", private_key: FAKE_KEY });
  assert.throws(() => find({ GOOGLE_APPLICATION_CREDENTIALS: unknown }), (e) => e instanceof Refusal && /isn't a kind of Google credentials this check knows/.test(e.message) && SECRETS.every((s) => !e.message.includes(s)));
  const other = file("other.json", { ...CRED.service_account, project_id: "another-project" });
  assert.throws(() => find({ GOOGLE_APPLICATION_CREDENTIALS: other }), (e) => e instanceof Refusal && /belongs to project another-project, not demo-drift-test/.test(e.message) && SECRETS.every((s) => !e.message.includes(s)));
  // the library itself is what gets the file (an injected fake records what it was handed)
  const handed = [];
  const lib = {
    JWT: class {
      constructor(o) {
        handed.push(["JWT", o.email]);
      }
    },
    GoogleAuth: class {
      constructor(o) {
        handed.push(["GoogleAuth", o.keyFilename, o.scopes]);
      }
      async getClient() {
        return "client";
      }
    },
  };
  assert.equal(await DRIFT.credentialClient(sa, { lib }), "client");
  assert.deepEqual(handed, [["GoogleAuth", saFile, ["https://www.googleapis.com/auth/cloud-platform"]]]);
});

const FIXTURE = pathToFileURL(join(ROOT, "tests", "fixtures", "rules-drift-offline.mjs")).href;
/** Run the whole command with no network (the fixture fakes the token and the Rules API, and fails any socket), in a
 *  bare environment: PATH, a fresh HOME, and `env`. Returns the run and what the fixture recorded. */
function offline(env, rules = REPO_RULES) {
  const dir = mkdtempSync(join(tmpdir(), "rules-drift-offline-"));
  writeFileSync(join(dir, "deployed.rules"), rules);
  const logFile = join(dir, "events.jsonl");
  writeFileSync(logFile, "");
  const run = spawnSync(process.execPath, ["--import", FIXTURE, SCRIPT, "--project", PROJECT], {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir, RULES_DRIFT_FAKE_LOG: logFile, RULES_DRIFT_FAKE_RULES: join(dir, "deployed.rules"), RULES_DRIFT_FAKE_PROJECT: PROJECT, ...env },
    timeout: 60_000,
  });
  const events = readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { run, events };
}

test("rules_drift --project with only GOOGLE_APPLICATION_CREDENTIALS=<service-account key file> runs to a match (it failed with a TypeError before), offline, printing no credential", () => {
  const dir = mkdtempSync(join(tmpdir(), "rules-drift-sa-"));
  writeFileSync(join(dir, "sa.json"), JSON.stringify(CRED.service_account));
  const { run, events } = offline({ GOOGLE_APPLICATION_CREDENTIALS: join(dir, "sa.json") });
  assert.doesNotMatch(run.stderr, /TypeError/);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^rules_drift: match: the deployed rules are the repo's firestore\.rules/m);
  assert.deepEqual(
    events.map((e) => e.event),
    ["token", "fetch", "fetch"],
    "one token, then the release and the ruleset; no socket",
  );
  assert.deepEqual(events[0], { event: "token", client: "JWT", email: SA_EMAIL }, "the key file's own service account asked for the token");
  for (const f of events.slice(1)) {
    assert.equal(f.method, "GET");
    assert.equal(f.bearer, true);
    assert.equal(f.userProject, null, "a service account sends no quota project");
  }
  for (const s of [...SECRETS, "offline-test-token"]) assert.ok(!run.stdout.includes(s) && !run.stderr.includes(s), "never a credential or a token");
  // the same file with a drift: exit 1 and the diff
  const drifted = offline({ GOOGLE_APPLICATION_CREDENTIALS: join(dir, "sa.json") }, REPO_RULES.replace("allow get", "allow read"));
  assert.equal(drifted.run.status, 1, drifted.run.stderr);
  assert.match(drifted.run.stdout, /^rules_drift: drift: /m);
});

test("rules_drift with a gcloud sign-in under CLOUDSDK_CONFIG: the user's client, the quota project header, a match, offline", () => {
  const dir = mkdtempSync(join(tmpdir(), "rules-drift-user-"));
  writeFileSync(join(dir, "application_default_credentials.json"), JSON.stringify(CRED.authorized_user));
  const { run, events } = offline({ CLOUDSDK_CONFIG: dir });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^rules_drift: match: /m);
  assert.deepEqual(events.map((e) => e.event), ["token", "fetch", "fetch"]);
  assert.equal(events[0].client, "UserRefreshClient");
  for (const f of events.slice(1)) assert.equal(f.userProject, PROJECT, "user credentials name the quota project");
  for (const s of SECRETS) assert.ok(!run.stdout.includes(s) && !run.stderr.includes(s));
});

test("rules_drift command line: --project is required and checked; no credentials refuses with status 2 before any network call; --help", () => {
  assert.throws(() => DRIFT.parseDriftArgs([]), (e) => e instanceof Refusal && /--project <Firebase project id> is required/.test(e.message));
  for (const bad of ["x", "UPPER-case1", "a/../b", "project id", "-leading"]) assert.throws(() => DRIFT.parseDriftArgs(["--project", bad]), Refusal, bad);
  assert.throws(() => DRIFT.parseDriftArgs(["--project", PROJECT, "--write"]), Refusal);
  assert.deepEqual(DRIFT.parseDriftArgs(["--project", ` ${PROJECT} `]), { help: false, project: PROJECT });
  assert.equal(DRIFT.repoRulesFile(), "firestore.rules", "what firebase.json deploys");
  const home = mkdtempSync(join(tmpdir(), "rules-drift-"));
  const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: home, encoding: "utf8", env: { PATH: process.env.PATH, HOME: home }, timeout: 60_000 });
  const none = run([]);
  assert.equal(none.status, 2, none.stderr);
  assert.match(none.stderr, /--project <Firebase project id> is required/);
  const noCreds = run(["--project", PROJECT]);
  assert.equal(noCreds.status, 2, noCreds.stderr);
  assert.match(noCreds.stderr, /no Google credentials: run `gcloud auth application-default login`.*Nothing was read\./);
  assert.equal(noCreds.stdout, "");
  writeFileSync(join(home, "bad.json"), "{");
  const badSa = spawnSync(process.execPath, [SCRIPT, "--project", PROJECT], { cwd: home, encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, FIREBASE_SERVICE_ACCOUNT: "{not-a-key SECRET" }, timeout: 60_000 });
  assert.equal(badSa.status, 2);
  assert.ok(!badSa.stderr.includes("SECRET"), "the variable's value is never echoed");
  const help = run(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /0 match, 1 drift .* 2 refused or failed/);
  assert.match(help.stdout, /No write permission is needed or used/);
});

test("guard: the drift check only reads (GET), names no rules-writing call, and lives outside the server code", () => {
  const src = readFileSync(SCRIPT, "utf8");
  assert.doesNotMatch(src, /method:\s*["'](?:POST|PUT|PATCH|DELETE)["']/i);
  assert.doesNotMatch(src, /releases\.(?:create|patch|update|delete)|rulesets\.(?:create|delete)|:test\b|firebase-tools|deploy --only/);
  assert.equal((src.match(/method: "GET"/g) ?? []).length, 1, "the one request helper, GET only");
  const compare = readFileSync(join(ROOT, "scripts", "verify", "rules_compare.mjs"), "utf8");
  assert.doesNotMatch(compare, /fetch\(|https?:\/\/|node:fs|process\.env/, "the compare module is pure");
});
