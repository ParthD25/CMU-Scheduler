// Hard purge of one soft-deleted term, for a developer with Admin SDK access. Round 6: the normal way is in the app
// (History › Deleted terms › Delete permanently, the App owner: POST /api/terms/{termId}/purge, src/lib/purge.ts), which
// also writes the activity log's term.purged entry and keeps term_live and the day's write budget in mind; this script
// writes no activity-log entry. Deletes terms/{termId} and everything under it (datasets, runs, versions, audit,
// audit_client, audit_advisor, change_requests), then writes purges/{termId} {termName, deletedBy, deletedAt, purgedBy,
// purgedAt, docCount}, which survives as the record of who soft-deleted it and that the purge happened. Prints counts.
// Loads .env.local like scripts/dev-local.mjs, so by default it targets the Firestore emulator. To purge the real
// project: `gcloud auth application-default login`, then run with FIRESTORE_EMULATOR_HOST= (empty) in front.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const USAGE = `Usage: node scripts/purge-term.mjs <termId> --confirm "<term name>" --by <your email>

Permanently deletes a term that was soft-deleted in the app (History → Delete), with all its datasets, runs,
versions and audit events, then records purges/<termId> {termName, deletedBy, deletedAt, purgedBy, purgedAt,
docCount}.
Refuses unless the term exists, its status is "deleted" and --confirm matches its name exactly.
Target: the Firestore emulator when FIRESTORE_EMULATOR_HOST is set (as in .env.local); otherwise the project in
FIREBASE_SERVICE_ACCOUNT, or NEXT_PUBLIC_FIREBASE_PROJECT_ID via Application Default Credentials.`;

const fail = (msg, code = 1) => {
  console.error(`purge-term: ${msg}`);
  process.exit(code);
};

let opts;
try {
  opts = parseArgs({
    allowPositionals: true,
    options: { confirm: { type: "string" }, by: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
} catch (err) {
  fail(`${err.message}\n\n${USAGE}`, 2);
}
const { values, positionals } = opts;
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}
const [termId] = positionals;
if (positionals.length !== 1 || !values.confirm || !values.by?.trim()) fail(USAGE, 2);
if (!/^[A-Za-z0-9]{1,64}$/.test(termId)) fail("invalid term id.", 2);

// .env.local -> process.env (same rules as dev-local.mjs; variables already set, even to "", win).
const envFile = join(dirname(fileURLToPath(import.meta.url)), "..", ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}

// Same branch order as src/lib/firebaseAdmin.ts: emulator -> service account -> ADC.
const { cert, initializeApp } = await import("firebase-admin/app");
const { FieldValue, getFirestore } = await import("firebase-admin/firestore");
const emulator = process.env.FIRESTORE_EMULATOR_HOST;
let projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID;
let sa = (process.env.FIREBASE_SERVICE_ACCOUNT ?? "").trim();
let app;
if (!emulator && !process.env.FIREBASE_AUTH_EMULATOR_HOST && sa) {
  if (!sa.startsWith("{")) sa = Buffer.from(sa, "base64").toString("utf8");
  const key = JSON.parse(sa);
  projectId = key.project_id;
  app = initializeApp({ credential: cert(key) });
} else {
  if (!projectId) fail("set NEXT_PUBLIC_FIREBASE_PROJECT_ID (see .env.example).");
  if (!emulator) process.env.GOOGLE_CLOUD_QUOTA_PROJECT ||= projectId; // user ADC needs a quota project
  app = initializeApp({ projectId });
}
if (!emulator && process.env.ALLOW_PRODUCTION_PURGE !== "1") {
  fail("refusing Cloud Firestore purge without ALLOW_PRODUCTION_PURGE=1 (emulator is the default).");
}
console.log(`purge-term: target ${emulator ? `Firestore emulator ${emulator}` : `Cloud Firestore project ${projectId}`}`);

const db = getFirestore(app);
const ref = db.collection("terms").doc(termId);
const snap = await ref.get();
if (!snap.exists) fail("term not found.");
if (snap.get("status") !== "deleted") fail(`term status is "${snap.get("status")}"; soft-delete it in the app first.`);
if (snap.get("name") !== values.confirm) fail("--confirm does not match the term name; nothing deleted.");

let docCount = 0;
const writer = db.bulkWriter();
writer.onWriteResult(() => docCount++);
await db.recursiveDelete(ref, writer);
await writer.close();
await db.collection("purges").doc(termId).create({
  termName: values.confirm,
  deletedBy: snap.get("deletedBy") ?? null, // the soft delete's record goes with the term's audit log: keep it here
  deletedAt: snap.get("deletedAt") ?? null,
  purgedBy: values.by.trim().toLowerCase(),
  purgedAt: FieldValue.serverTimestamp(),
  docCount,
});
console.log(`purge-term: deleted ${docCount} document(s); purge record written.`);
