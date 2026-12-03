// Shared by the two round 6 Admin SDK scripts (scripts/audit-export.mjs, scripts/owner-reset.mjs): which Firestore
// (and Firebase Auth) a script talks to, decided the way scripts/purge-term.mjs decides it. The rules drift check
// (scripts/verify/rules_drift.mjs, security T1.6) reads its service-account key through serviceAccountFrom below.
//   - .env.local is loaded first (KEY=VALUE lines; a variable already set in the shell wins, even when it is empty),
//     so by default a script targets the local emulators. AUDIT_HMAC_KEYS is NEVER taken from .env.local: the chain's
//     key is read from the shell that started the command, so it never has to sit in a file next to the code.
//   - Real project: `gcloud auth application-default login` (a Google account with access to the project), then run
//     with FIRESTORE_EMULATOR_HOST= and FIREBASE_AUTH_EMULATOR_HOST= (both empty) in front. A service-account key in
//     FIREBASE_SERVICE_ACCOUNT is used instead when it is set.
//   - One emulator without the other is refused for a script that uses Auth: an emulator's made-up user must never
//     decide what is written to the real database, and the other way round.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The variables of .env.local not already in the environment (`skip`: names never taken from the file). */
export function loadEnvLocal({ skip = [], file = join(ROOT, ".env.local"), env = process.env } = {}) {
  if (!existsSync(file)) return [];
  const loaded = [];
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || skip.includes(m[1]) || env[m[1]] !== undefined) continue;
    env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
    loaded.push(m[1]);
  }
  return loaded;
}

/** Thrown for a refusal the person can fix (exit status 2), never for a bug. */
export class Refusal extends Error {}

/**
 * The service-account key in FIREBASE_SERVICE_ACCOUNT (raw JSON or base64), or null when it is unset. The one reader of
 * that variable for every script (connect() below and scripts/verify/rules_drift.mjs, security T1.6). A value that
 * isn't a key is a Refusal whose message never quotes it: JSON.parse's own error repeats the start of its input,
 * which here would be the key.
 */
export function serviceAccountFrom(env = process.env) {
  const raw = (env.FIREBASE_SERVICE_ACCOUNT ?? "").trim();
  if (!raw) return null;
  let key = null;
  try {
    key = JSON.parse(raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8"));
  } catch {
    key = null;
  }
  if (!key || typeof key !== "object" || typeof key.client_email !== "string" || typeof key.private_key !== "string" || typeof key.project_id !== "string") {
    throw new Refusal("FIREBASE_SERVICE_ACCOUNT is set but isn't a service-account key (the JSON file's text, raw or base64).");
  }
  return key;
}

/** Where Google's client libraries look for Application Default Credentials (`gcloud auth application-default
 *  login` writes the file; GOOGLE_APPLICATION_CREDENTIALS or CLOUDSDK_CONFIG move it). */
export function adcPath(env = process.env, home = homedir(), platform = process.platform) {
  if (env.GOOGLE_APPLICATION_CREDENTIALS) return env.GOOGLE_APPLICATION_CREDENTIALS;
  if (env.CLOUDSDK_CONFIG) return join(env.CLOUDSDK_CONFIG, "application_default_credentials.json");
  if (platform === "win32") return join(env.APPDATA ?? join(home, "AppData", "Roaming"), "gcloud", "application_default_credentials.json");
  return join(home, ".config", "gcloud", "application_default_credentials.json");
}

/** Whether a script could authenticate to the real project at all (a service-account key, or an ADC file), decided
 *  without any network call, so a script that reads production refuses before connecting (security T1.6, T1.7). */
export function hasGoogleCredentials(env = process.env, { exists = existsSync, home = homedir(), platform = process.platform } = {}) {
  return !!serviceAccountFrom(env) || exists(adcPath(env, home, platform));
}

/**
 * Initialise the Admin SDK for a script: the emulators when their hosts are set, else FIREBASE_SERVICE_ACCOUNT, else
 * Application Default Credentials. `auth`: the script also needs Firebase Auth (both emulator hosts or neither).
 * Returns the Firestore, the Auth client (or null), where it points and who is running it (the ADC principal when it
 * can be found, a service account's address, "emulator", else "adc").
 */
export async function connect({ auth = false, env = process.env } = {}) {
  const { cert, initializeApp } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  const fsEmulator = (env.FIRESTORE_EMULATOR_HOST ?? "").trim();
  const authEmulator = (env.FIREBASE_AUTH_EMULATOR_HOST ?? "").trim();
  if (auth && !!fsEmulator !== !!authEmulator) {
    throw new Refusal("set both FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST (the emulators) or neither (the real project).");
  }
  let projectId = env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || env.FIREBASE_PROJECT_ID || "";
  const serviceAccount = fsEmulator ? null : serviceAccountFrom(env);
  let app;
  if (serviceAccount) {
    projectId = serviceAccount.project_id;
    app = initializeApp({ credential: cert(serviceAccount) });
  } else {
    if (!projectId) throw new Refusal("set NEXT_PUBLIC_FIREBASE_PROJECT_ID (see .env.example).");
    if (!fsEmulator) env.GOOGLE_CLOUD_QUOTA_PROJECT ||= projectId; // user ADC needs a quota project
    app = initializeApp({ projectId });
  }
  const db = getFirestore(app);
  let authClient = null;
  if (auth) {
    const { getAuth } = await import("firebase-admin/auth");
    authClient = getAuth(app);
  }
  const emulator = !!fsEmulator;
  const target = emulator ? `Firestore emulator ${fsEmulator}` : `Cloud Firestore project ${projectId}`;
  const principal = emulator ? "emulator" : await principalOf(serviceAccount);
  return { db, auth: authClient, emulator, projectId, target, principal };
}

/** Who the Google credentials belong to, best effort: a service account's address, the signed-in ADC user's address
 *  (from Google's token info), else "adc". Never throws. */
export async function principalOf(serviceAccount) {
  if (serviceAccount?.client_email) return String(serviceAccount.client_email);
  try {
    const { GoogleAuth } = await import("google-auth-library");
    const ga = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] });
    const creds = await ga.getCredentials();
    if (creds?.client_email) return String(creds.client_email);
    const client = await ga.getClient();
    const { token } = await client.getAccessToken();
    if (token && typeof client.getTokenInfo === "function") {
      const info = await client.getTokenInfo(token);
      if (info?.email) return String(info.email);
    }
  } catch {
    /* no ADC, offline, or a credential type without an address */
  }
  return "adc";
}

/** The chain entry's request fields for a script run (no client, no IP, no browser): the context audit-chain.ts reads. */
export const scriptContext = (route) => ({
  ip: null,
  ipSource: "missing",
  device: { id: null, idStatus: "missing", ua: `node ${process.version}`, browser: "script", browserVersion: "", os: process.platform, deviceType: "other" },
  requestId: `script-${Date.now().toString(36)}`,
  route,
  method: "SCRIPT",
  setCookie: null,
});
