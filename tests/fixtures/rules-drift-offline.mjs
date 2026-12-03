// Loaded with `node --import` by src/lib/rules-drift.test.mjs only, to run scripts/verify/rules_drift.mjs end to end
// with no network at all (security T1.6). It sits here, not in src/, because no file under src/ may name the Rules
// API (owner-guards.test.mjs):
//   - no Google token endpoint is called: every google-auth-library client answers getAccessToken with a fake token
//     and records which kind of client was asked (and a service account's address, which is not a secret);
//   - the Rules API is a fake fetch that serves the release and a ruleset holding the file at RULES_DRIFT_FAKE_RULES;
//   - any other request, and any socket at all, fails.
// What happened goes to RULES_DRIFT_FAKE_LOG, one JSON line per event; no credential is ever written there.
import { appendFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";

const RULES_API = "https://firebaserules.googleapis.com/v1";
const PROJECT = process.env.RULES_DRIFT_FAKE_PROJECT;
const RULESET = `projects/${PROJECT}/rulesets/0a1b2c3d-offline`;
export const FAKE_TOKEN = "offline-test-token";
const log = (event) => appendFileSync(process.env.RULES_DRIFT_FAKE_LOG, `${JSON.stringify(event)}\n`);

// The script loads the library with import(); Node hands it this same CommonJS module, patched here first.
const google = createRequire(import.meta.url)("google-auth-library");
for (const name of ["OAuth2Client", "JWT", "UserRefreshClient", "Impersonated", "BaseExternalAccountClient", "ExternalAccountAuthorizedUserClient"]) {
  google[name].prototype.getAccessToken = async function getAccessToken() {
    log({ event: "token", client: this.constructor.name, email: typeof this.email === "string" ? this.email : null });
    return { token: FAKE_TOKEN, res: null };
  };
}

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  const headers = init.headers ?? {};
  log({ event: "fetch", url: u, method: init.method ?? "GET", bearer: headers.authorization === `Bearer ${FAKE_TOKEN}`, userProject: headers["x-goog-user-project"] ?? null });
  const json = (data) => new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
  if (u === `${RULES_API}/projects/${PROJECT}/releases/cloud.firestore`) {
    return json({ name: `projects/${PROJECT}/releases/cloud.firestore`, rulesetName: RULESET, updateTime: "2026-10-20T14:00:00.000000Z" });
  }
  if (u === `${RULES_API}/${RULESET}`) {
    return json({ name: RULESET, source: { files: [{ name: "firestore.rules", content: readFileSync(process.env.RULES_DRIFT_FAKE_RULES, "utf8"), fingerprint: "AAAA" }] } });
  }
  throw new TypeError("offline test: no such request");
};

net.Socket.prototype.connect = function connect() {
  log({ event: "socket" });
  throw new Error("offline test: no network");
};
