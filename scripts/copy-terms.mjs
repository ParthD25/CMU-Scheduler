// Copies synthetic demo terms from one Firestore to another with the Admin SDK: no server, no token checks. This is
// how the real project gets the seeded demo (the old `seed:cloud` paired unsigned emulator tokens with real data).
//   node scripts/copy-terms.mjs export <file.json>                          from the Firestore in .env.local (emulator)
//   FIRESTORE_EMULATOR_HOST= node scripts/copy-terms.mjs import <file.json> into the real project (gcloud ADC login)
// Only live synthetic terms travel, each with everything under it (datasets, runs, versions, audit, audit_client);
// access, access_log, audit_signin and purges never do. Import is create-only and refuses (writing nothing) when a
// live term with the same name exists. Prints counts only. Delete the file afterwards.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const fail = (msg, code = 1) => {
  console.error(`copy-terms: ${msg}`);
  process.exit(code);
};
const [mode, file] = process.argv.slice(2);
if (!["export", "import"].includes(mode) || !file) fail("usage: node scripts/copy-terms.mjs export|import <file.json>", 2);

// .env.local -> process.env (same rules as dev-local.mjs; variables already set, even to "", win).
const envFile = join(dirname(fileURLToPath(import.meta.url)), "..", ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}
const { initializeApp } = await import("firebase-admin/app");
const { getFirestore, Timestamp } = await import("firebase-admin/firestore");
const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID;
if (!projectId) fail("set NEXT_PUBLIC_FIREBASE_PROJECT_ID (see .env.example).");
if (!emulator) process.env.GOOGLE_CLOUD_QUOTA_PROJECT ||= projectId; // user ADC needs a quota project
const db = getFirestore(initializeApp({ projectId }));
console.log(`copy-terms: ${mode} ${emulator ? `Firestore emulator ${emulator}` : `Cloud Firestore project ${projectId}`}`);

// JSON can't hold Timestamps or Bytes: tag them.
const enc = (v) =>
  v instanceof Timestamp
    ? { __ts: [v.seconds, v.nanoseconds] }
    : v instanceof Uint8Array
      ? { __bytes: Buffer.from(v).toString("base64") }
      : Array.isArray(v)
        ? v.map(enc)
        : v && typeof v === "object"
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)]))
          : v;
const dec = (v) =>
  v?.__ts
    ? new Timestamp(...v.__ts)
    : v?.__bytes !== undefined
      ? Buffer.from(v.__bytes, "base64")
      : Array.isArray(v)
        ? v.map(dec)
        : v && typeof v === "object"
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dec(x)]))
          : v;
const live = (d) => d.get("status") !== "deleted";
let docs = 0;

if (mode === "export") {
  const dump = async (snap) => {
    docs++;
    const subs = {};
    for (const col of await snap.ref.listCollections()) {
      if (col.id === "scheduling_clarifications" || col.id === "exemption_answers") continue;
      subs[col.id] = await Promise.all((await col.get()).docs.map(dump));
    }
    return { id: snap.id, data: enc(snap.data()), subs };
  };
  const terms = (await db.collection("terms").get()).docs.filter((d) => live(d) && d.get("dataMode") === "synthetic");
  writeFileSync(file, JSON.stringify({ v: 1, terms: await Promise.all(terms.map(dump)) }));
  console.log(`copy-terms: exported ${terms.length} synthetic term(s), ${docs} document(s).`);
} else {
  if (!emulator && process.env.ALLOW_PRODUCTION_COPY !== "1") {
    fail("import into Cloud Firestore is disabled. Production starts empty. Set ALLOW_PRODUCTION_COPY=1 only to copy synthetic demo terms.");
  }
  const { terms } = JSON.parse(readFileSync(file, "utf8"));
  if (terms.some((t) => t.data.dataMode !== "synthetic")) fail("the file holds a term that is not synthetic; nothing copied.");
  const names = new Set((await db.collection("terms").get()).docs.filter(live).map((d) => String(d.get("name")).toLowerCase()));
  const taken = terms.filter((t) => names.has(String(t.data.name).toLowerCase())).length;
  if (taken) fail(`${taken} term(s) with the same name already exist; nothing copied.`);
  const writer = db.bulkWriter();
  const writes = [];
  const put = (col, node) => {
    writes.push(writer.create(col.doc(node.id), dec(node.data)));
    for (const [name, list] of Object.entries(node.subs)) for (const d of list) put(col.doc(node.id).collection(name), d);
  };
  for (const t of terms) put(db.collection("terms"), t);
  await writer.close();
  docs = (await Promise.all(writes)).length; // the first failed write (e.g. an existing id) throws
  console.log(`copy-terms: imported ${terms.length} term(s), ${docs} document(s).`);
}
