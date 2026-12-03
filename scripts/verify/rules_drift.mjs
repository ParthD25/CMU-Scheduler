// Rules drift check (security T1.6): are the Firestore rules DEPLOYED on the project the repo's firestore.rules?
// Read-only, two GETs on the Firebase Rules REST API and nothing else:
//   1. GET https://firebaserules.googleapis.com/v1/projects/{project}/releases/cloud.firestore  → its rulesetName
//      (the release the default database enforces);
//   2. GET https://firebaserules.googleapis.com/v1/{rulesetName}  → the ruleset's source files.
// The rules file is picked from the ruleset and compared with the repo's (the file firebase.json deploys) by the pure
// scripts/verify/rules_compare.mjs (line ends and trailing whitespace forgiven, nothing else).
//   - Exit 0 "match"; 1 "drift" with a unified diff (deployed → repo); 2 on anything else: a refusal (no --project,
//     no credentials, a service account of another project) or an error (HTTP status, network). Nothing is retried.
//   - Who and when (docs/DEPLOYMENT.md): the person who deploys the rules, before a rules deploy (the deployed rules
//     must still be the last reviewed ones, else someone changed them outside the repo) and after it (the deploy
//     took). It needs to READ rules only: firebaserules.releases.get and firebaserules.rulesets.get (the Firebase
//     Rules Viewer role), never a release or ruleset write; the app's own service account has no rules role at all.
//   - Credentials as the Admin SDK scripts take them (scripts/admin-target.mjs): FIREBASE_SERVICE_ACCOUNT (the key's
//     JSON, raw or base64), else the Application Default Credentials file, whatever it holds: a gcloud sign-in
//     (`gcloud auth application-default login`, with or without --impersonate-service-account), a service-account key
//     file named by GOOGLE_APPLICATION_CREDENTIALS (e.g. one with only the Rules Viewer role), or workload or
//     workforce identity federation. They are checked for BEFORE any network call; without any it refuses. It never
//     prints a credential, an access token or a response body (Google's error bodies can name the caller): only HTTP
//     statuses and plain sentences. .env.local is not read: it holds the emulator settings, and the emulators have no
//     deployed rules to compare with.
//   node scripts/verify/rules_drift.mjs --project cmu-scheduler
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { adcPath, Refusal, ROOT, serviceAccountFrom } from "../admin-target.mjs";
import { CompareError, compareRules, pickRulesetSource } from "./rules_compare.mjs";

export const RULES_API = "https://firebaserules.googleapis.com/v1";
// Round 9 (QA N2): firebase.readonly would match the read-only claim, but whether the Rules API's GETs accept it could
// not be checked offline, so the scope stays; the account's role (Rules Viewer) is what keeps this read-only.
// docs/DEPLOYMENT.md says how to try the narrower scope once against the project.
const SCOPE = "https://www.googleapis.com/auth/cloud-platform";

export const USAGE = `Usage: node scripts/verify/rules_drift.mjs --project <Firebase project id>

Compares the Firestore rules deployed on the project with the repo's firestore.rules (read-only: two GETs on the
Firebase Rules API). Exit status: 0 match, 1 drift (a unified diff, deployed → repo, is printed), 2 refused or failed.
Credentials: FIREBASE_SERVICE_ACCOUNT, else Application Default Credentials (gcloud auth application-default login,
or a service-account key file named by GOOGLE_APPLICATION_CREDENTIALS), for an account that may READ the project's
rules (firebaserules.releases.get and firebaserules.rulesets.get, e.g. the Firebase Rules Viewer role).
No write permission is needed or used. Run it before and after every rules deploy.`;

/** Parse the command line: {project, help}. Throws Refusal (exit 2) for anything else. */
export function parseDriftArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: false, options: { project: { type: "string" }, help: { type: "boolean", short: "h" } } });
  } catch (err) {
    throw new Refusal(`${err.message}\n\n${USAGE}`);
  }
  if (parsed.values.help) return { help: true, project: null };
  const project = parsed.values.project?.trim() ?? "";
  // a project id is 6-30 lower-case letters, digits and hyphens; anything else never reaches a URL
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)) throw new Refusal(`--project <Firebase project id> is required (the real project, e.g. the one in .firebaserc).\n\n${USAGE}`);
  return { help: false, project };
}

export { adcPath }; // where the ADC file is looked for: one place, scripts/admin-target.mjs

/** The kinds of Application Default Credentials file google-auth-library turns into a client: a gcloud sign-in, a
 *  service-account key file, a sign-in that impersonates a service account, workload and workforce identity
 *  federation. */
export const ADC_KINDS = ["authorized_user", "service_account", "impersonated_service_account", "external_account", "external_account_authorized_user"];
/** The kinds that are a person's sign-in: Google bills their calls to a quota project (x-goog-user-project). */
const USER_KINDS = ["authorized_user", "external_account_authorized_user"];

/**
 * The credentials to use, found without any network call: {kind: "service_account", key} from
 * FIREBASE_SERVICE_ACCOUNT, else {kind: <the ADC file's type>, file}. Only the first has a `key`: an ADC file is
 * loaded by google-auth-library itself (credentialClient), whatever kind it is, a service-account key file named by
 * GOOGLE_APPLICATION_CREDENTIALS included (security T1.6). Refusal when there are none, for an ADC file of a kind
 * the library doesn't know, or when a service-account key belongs to another project (a wrong --project should not
 * look like an access problem).
 */
export function findCredentials(project, { env = process.env, exists = existsSync, readFile = (f) => readFileSync(f, "utf8"), home = homedir(), platform = process.platform } = {}) {
  const key = serviceAccountFrom(env);
  if (key) {
    if (key.project_id !== project) throw new Refusal(`FIREBASE_SERVICE_ACCOUNT belongs to project ${key.project_id}, not ${project}.`);
    return { kind: "service_account", key };
  }
  const file = adcPath(env, home, platform);
  if (!exists(file)) {
    throw new Refusal(
      "no Google credentials: run `gcloud auth application-default login` with an account that may read the project's rules, or set FIREBASE_SERVICE_ACCOUNT. Nothing was read.",
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(readFile(file));
  } catch {
    throw new Refusal("the Application Default Credentials file can't be read as JSON; run `gcloud auth application-default login` again.");
  }
  // the kind comes from this list, never echoed from the file (only a key's project id is ever shown, as for
  // FIREBASE_SERVICE_ACCOUNT above)
  const kind = ADC_KINDS.find((k) => k === parsed?.type);
  if (!kind) {
    throw new Refusal(
      "the Application Default Credentials file isn't a kind of Google credentials this check knows (a gcloud sign-in, a service-account key, impersonation or identity federation); run `gcloud auth application-default login` again. Nothing was read.",
    );
  }
  if (kind === "service_account" && typeof parsed.project_id === "string" && parsed.project_id !== project) {
    throw new Refusal(`the service-account key in the Application Default Credentials file belongs to project ${parsed.project_id}, not ${project}.`);
  }
  return { kind, file };
}

/** Whether to send the project as x-goog-user-project: for a person's sign-in, which Google bills to a quota project. */
export const quotaProjectFor = (creds, project) => (USER_KINDS.includes(creds.kind) ? project : null);

/**
 * The google-auth-library client (the Admin SDK's own Google auth) for the credentials, built without any network
 * call: a JWT client for the key in FIREBASE_SERVICE_ACCOUNT, else the library's loader on the very file
 * findCredentials checked, which builds the right client for any kind (a key file found through
 * GOOGLE_APPLICATION_CREDENTIALS is a service account with no `key` here; security T1.6). `lib` is injectable.
 */
export async function credentialClient(creds, { lib = null } = {}) {
  const { GoogleAuth, JWT } = lib ?? (await import("google-auth-library"));
  if (creds.key) return new JWT({ email: creds.key.client_email, key: creds.key.private_key, scopes: [SCOPE] });
  return new GoogleAuth({ keyFilename: creds.file, scopes: [SCOPE] }).getClient();
}

/** An access token for the credentials. Never logged. */
async function accessToken(creds) {
  const client = await credentialClient(creds);
  const { token } = await client.getAccessToken();
  if (!token) throw new Refusal("Google returned no access token for these credentials; run `gcloud auth application-default login` again.");
  return token;
}

/** One plain sentence for a Rules API answer that isn't 200 (the status only; the body is never shown). */
export function httpProblem(status, what, project) {
  if (status === 401) return `Google refused the credentials for the ${what} (HTTP 401): they expired or were revoked; sign in again with \`gcloud auth application-default login\`.`;
  if (status === 403) {
    return `this account may not read project ${project}'s rules (HTTP 403 on the ${what}): it needs firebaserules.releases.get and firebaserules.rulesets.get (the Firebase Rules Viewer role, read-only), and with user credentials the Firebase Rules API enabled for the quota project.`;
  }
  if (status === 404) return what === "release" ? `project ${project} has no Firestore rules release (nothing deployed yet, or a wrong --project).` : `the released ruleset was not found (HTTP 404): it may have just been replaced; run the check again.`;
  if (status === 429) return `the Rules API is rate limiting this account (HTTP 429); wait a minute and run it again.`;
  return `the Rules API answered HTTP ${status} for the ${what}.`;
}

/**
 * Read the deployed Firestore rules: the release, then its ruleset. `fetch` and `token` are injected (the test passes a
 * fake; no network). `userProject`: sent as x-goog-user-project for user credentials, which Google bills to a quota
 * project. Returns {rulesetName, releasedAt, source: {name, content}}. Throws Refusal with one sentence on any problem.
 */
export async function readDeployedRules({ project, token, fetch = globalThis.fetch, userProject = null, expectedFile = "firestore.rules" }) {
  const headers = { authorization: `Bearer ${token}`, accept: "application/json", ...(userProject ? { "x-goog-user-project": userProject } : {}) };
  const get = async (path, what) => {
    let res;
    try {
      res = await fetch(`${RULES_API}/${path}`, { method: "GET", headers, redirect: "error" });
    } catch (err) {
      throw new Refusal(`the Rules API can't be reached for the ${what} (${err?.cause?.code ?? err?.constructor?.name ?? "network error"}).`);
    }
    if (res.status !== 200) throw new Refusal(httpProblem(res.status, what, project));
    try {
      return await res.json();
    } catch {
      throw new Refusal(`the Rules API's answer for the ${what} isn't JSON.`);
    }
  };
  const release = await get(`projects/${project}/releases/cloud.firestore`, "release");
  const rulesetName = String(release?.rulesetName ?? "");
  // only a ruleset of this project is ever fetched: the name goes into a URL
  if (!new RegExp(`^projects/${project}/rulesets/[A-Za-z0-9_-]+$`).test(rulesetName)) throw new Refusal("the release names no ruleset of this project.");
  const ruleset = await get(rulesetName, "ruleset");
  let source;
  try {
    source = pickRulesetSource(ruleset, expectedFile);
  } catch (err) {
    if (err instanceof CompareError) throw new Refusal(err.message);
    throw err;
  }
  return { rulesetName, releasedAt: typeof release.updateTime === "string" ? release.updateTime : null, source };
}

/** The rules file firebase.json deploys for Firestore (firestore.rules unless it says otherwise). */
export function repoRulesFile(root = ROOT) {
  try {
    const cfg = JSON.parse(readFileSync(join(root, "firebase.json"), "utf8"));
    const f = cfg?.firestore?.rules;
    if (typeof f === "string" && f && !f.includes("..")) return f;
  } catch {
    /* no firebase.json: the default name */
  }
  return "firestore.rules";
}

/** What the script prints for a result: the ruleset, the release time, match or drift (with the diff). */
export function driftLines({ project, rulesetName, releasedAt, rulesFile, result }) {
  const out = [`project ${project}: the released Firestore ruleset is ${rulesetName}${releasedAt ? ` (released ${releasedAt})` : ""}.`];
  if (result.match) out.push(`match: the deployed rules are the repo's ${rulesFile} (${result.lines} lines; line ends and trailing whitespace ignored).`);
  else out.push(`drift: the deployed rules differ from the repo's ${rulesFile}. Unified diff, deployed (-) → repo (+):`, result.diff.trimEnd());
  return out;
}

// ---------- the command line ----------
async function main() {
  const say = (msg) => console.log(`rules_drift: ${msg}`);
  const fail = (msg) => {
    console.error(`rules_drift: ${msg}`);
    process.exit(2);
  };
  let args;
  try {
    args = parseDriftArgs(process.argv.slice(2));
  } catch (err) {
    return fail(err.message);
  }
  if (args.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const rulesFile = repoRulesFile();
  let repoText;
  try {
    repoText = readFileSync(join(ROOT, rulesFile), "utf8");
  } catch {
    return fail(`the repo's ${rulesFile} can't be read.`);
  }
  try {
    const creds = findCredentials(args.project);
    const token = await accessToken(creds);
    const deployed = await readDeployedRules({
      project: args.project,
      token,
      userProject: quotaProjectFor(creds, args.project),
      expectedFile: rulesFile,
    });
    const result = compareRules(deployed.source.content, repoText, { deployedLabel: `deployed ${deployed.rulesetName} (${deployed.source.name})`, repoLabel: `repo ${rulesFile}` });
    for (const line of driftLines({ project: args.project, rulesetName: deployed.rulesetName, releasedAt: deployed.releasedAt, rulesFile, result })) say(line);
    process.exit(result.match ? 0 : 1);
  } catch (err) {
    // a Refusal is one of our sentences; anything else is named by its type only (never a message: it could hold a
    // path, a token fragment or a key)
    fail(err instanceof Refusal ? err.message : `failed (${err?.constructor?.name ?? "error"}${err?.code ? ` ${err.code}` : ""}); nothing was compared.`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
