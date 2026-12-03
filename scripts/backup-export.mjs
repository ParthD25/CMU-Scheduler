// Encrypted, read-only logical backup of the app's Firestore (security T1.7; plan §4: on the Spark plan Google's
// managed export, scheduled backups and point-in-time recovery all need billing, so this Admin SDK walk, run by the
// project owner on their own machine, is the no-cost copy outside Firestore). There is NO restore here (T3.2).
//   - It writes NOTHING to the database (src/lib/scripts-readonly.test.mjs runs the walk against the in-memory store
//     and asserts zero writes and an unchanged store; the chain guard in audit-chain.test.mjs lists it as a reader).
//   - What it reads, by default: the terms and the subcollections listed for permanent deletion in purge.ts,
//     except private scheduling clarifications, plus access, access_log, workspaces with their members, advisor activity
//     and personal scheduling rule approvals and proposals, users, system (the owner record, the transfer, the bootstrap tombstone, the activity log's head
//     and checkpoint) and purges.
//     On request (--collections): the activity log itself (its own verified, incremental copy is
//     scripts/audit-export.mjs --since, which is why it isn't in the default), audit_signin, email_log (legacy, no longer
//     written: the app sends no email since 2026-10-29) and the Files archive (archives, archive_log, archive_failures, archive_pending, archive_blobs with their parts). Never: app_settings
//     (the sealed model key: re-entered in the app), the rate counters, term_live, ask_prefs, user_prefs (the walkthrough flag).
//   - Spark allows 50,000 reads a day for the whole app, and every document read is one. It plans the walk first and
//     prints the estimate. Planning reads every term and run document in full (kept for the file, never read twice)
//     and runs one count query per collection it will page through (at least 1 read, 1 per 1,000 documents counted):
//     about 11 reads per term plus 2 per run with the default set (planBackup). Above 5,000 reads in all it then stops
//     unless --yes, above 40,000 it refuses (back up some terms per day with --terms, or only the head and final
//     runs' versions with --runs head); the planning reads are spent either way, on every try.
//   - The file: gzip(JSONL) sealed with AES-256-GCM under a key from scrypt(passphrase, random salt), a header of
//     counts only (scripts/backup-format.mjs). The passphrase comes from BACKUP_PASSPHRASE in this shell or a
//     hidden prompt, never from .env.local or a flag; at least 12 characters. The file is created readable by you
//     only, never over an existing file, never inside this repository, and not in a folder that looks cloud-synced
//     without --synced-folder-approved (plan T2.6: an encrypted disk, never a shared or cloud-synced folder without
//     CMU approval).
//   - It prints counts, collection names and read numbers only, never a value. --verify <file> decrypts in memory,
//     checks the authentication tag and the counts, and prints the same kind of summary.
// Target: the command always says which database (backupTarget below, security T1.7). --project <id> is the real
// project: it needs FIRESTORE_EMULATOR_HOST= (empty; .env.local sets it to the emulator, as for the other Admin SDK
// scripts, scripts/admin-target.mjs), credentials (gcloud ADC or FIREBASE_SERVICE_ACCOUNT, checked before
// connecting), and the id of the project the credentials reach. --emulator is the local emulator. --project while
// FIRESTORE_EMULATOR_HOST is set is refused, never quietly turned into a backup of the emulator's synthetic data; the
// file's header names the target that was read, and --verify says so when it was the emulator.
import { open, readFile, realpath, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { connect, hasGoogleCredentials, loadEnvLocal, Refusal, ROOT } from "./admin-target.mjs";
import { BackupError, checkPassphrase, groupOf, KDF, lineOf, sealBackup, verifyBackup } from "./backup-format.mjs";

await import(new URL("../src/lib/ts-resolve.mjs", import.meta.url).href);
const { CHAIN_COLLECTION } = await import(new URL("../src/lib/audit-chain.ts", import.meta.url).href);
const { TERM_SUBCOLLECTIONS } = await import(new URL("../src/lib/purge.ts", import.meta.url).href);

export const DEFAULT_COLLECTIONS = ["terms", "access", "access_log", "workspaces", "users", "system", "purges"];
export const OPTIONAL_COLLECTIONS = [CHAIN_COLLECTION, "audit_signin", "email_log" /* legacy, no longer written */, "archives"];
/** The Files archive's collections, backed up together under the one name "archives". */
const ARCHIVE_SET = ["archives", "archive_log", "archive_failures", "archive_pending"];
export const PAGE = 500;
export const CONFIRM_ABOVE = 5_000;
export const REFUSE_ABOVE = 40_000;
export const DAILY_READS = 50_000;

export const USAGE = `Usage: node scripts/backup-export.mjs (--project <id> | --emulator) --out <file> [--collections <a,b,...>] [--terms <id,...>] [--runs all|head] [--yes]
       node scripts/backup-export.mjs --verify <file>

Writes an encrypted, read-only backup of the app's Firestore to a new local file (never inside this repository), or
checks one. The passphrase (12 characters or more) comes from BACKUP_PASSPHRASE in this shell or a hidden prompt;
without it nothing is read. Writes nothing to the database. Prints counts only, never a value.
  --collections  default ${DEFAULT_COLLECTIONS.join(",")}; also ${OPTIONAL_COLLECTIONS.join(", ")}
  --terms        only these terms (their ids, as in the app's addresses), with everything under them
  --runs head    versions of each term's head run and final runs only (every run's own record is still kept)
  --yes          go ahead with a walk above ${CONFIRM_ABOVE.toLocaleString("en-US")} reads (the estimate is printed first; above
                 ${REFUSE_ABOVE.toLocaleString("en-US")} it refuses: Spark allows ${DAILY_READS.toLocaleString("en-US")} reads a day for the whole app)
  --project <id> the real project, the one the credentials reach; run it with FIRESTORE_EMULATOR_HOST= (empty) in
                 front, since .env.local points the scripts at the emulator (refused while that is set)
  --emulator     the local Firestore emulator instead (FIRESTORE_EMULATOR_HOST, as in .env.local): synthetic data
  --synced-folder-approved  write into a folder that looks cloud-synced (only with CMU's approval)
  --verify <file>  decrypt in memory, check the authentication tag and the counts in the header
Exit status: 0 written / verified, 3 the file doesn't verify, 2 refused, 1 failed.`;

/** Parse the command line. Throws Refusal (exit 2) for anything else. */
export function parseBackupArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        out: { type: "string" },
        verify: { type: "string" },
        collections: { type: "string" },
        terms: { type: "string" },
        runs: { type: "string" },
        project: { type: "string" },
        emulator: { type: "boolean" },
        yes: { type: "boolean" },
        "synced-folder-approved": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (err) {
    throw new Refusal(`${err.message}\n\n${USAGE}`);
  }
  const v = parsed.values;
  if (v.help) return { help: true };
  const list = (s) => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (v.verify?.trim()) {
    if (v.out || v.collections || v.terms || v.runs || v.yes || v.project || v.emulator) throw new Refusal("--verify takes only the file to check.");
    return { help: false, verify: v.verify.trim() };
  }
  if (!v.out?.trim()) throw new Refusal(`--out <file> is required (or --verify <file>): the backup always goes to a new local file.\n\n${USAGE}`);
  if (v.project?.trim() && v.emulator) throw new Refusal("--project names a real project and --emulator the local emulator: give one of them.");
  const collections = v.collections ? [...new Set(list(v.collections))] : [...DEFAULT_COLLECTIONS];
  const known = [...DEFAULT_COLLECTIONS, ...OPTIONAL_COLLECTIONS];
  const unknown = collections.filter((c) => !known.includes(c));
  if (unknown.length || !collections.length) throw new Refusal(`--collections takes ${known.join(", ")}; not ${unknown.join(", ") || "nothing"}.`);
  const terms = v.terms !== undefined ? [...new Set(list(v.terms))] : null;
  if (terms && (!terms.length || terms.some((t) => !/^[A-Za-z0-9_-]{1,128}$/.test(t)))) throw new Refusal("--terms takes term ids (letters, digits, - and _), separated by commas.");
  if (terms && !collections.includes("terms")) throw new Refusal("--terms needs terms in --collections.");
  const runs = v.runs ?? "all";
  if (runs !== "all" && runs !== "head") throw new Refusal("--runs takes all or head.");
  return {
    help: false,
    verify: null,
    out: v.out.trim(),
    collections,
    terms,
    runs,
    yes: !!v.yes,
    project: v.project?.trim() || null,
    emulator: !!v.emulator,
    syncedApproved: !!v["synced-folder-approved"],
  };
}

// ---------- which database ----------
/**
 * Which database the command asked for, checked against FIRESTORE_EMULATOR_HOST before anything connects: "project"
 * (--project, the variable empty) or "emulator" (--emulator, the variable set). Refusal for anything else, above all
 * --project while the variable points at the emulator (.env.local sets it): that run used to back up the emulator's
 * synthetic data and say "written", and --verify then said "ok" (security T1.7). `fromEnvLocal`: the value came
 * from .env.local, not this shell (named in the sentence so the person knows where to look).
 */
export function backupTarget({ project = null, emulator = false, emulatorHost = "", fromEnvLocal = false }) {
  const host = emulatorHost.trim();
  const where = `FIRESTORE_EMULATOR_HOST is set (${host}${fromEnvLocal ? ", from .env.local" : ""})`;
  if (project && host) {
    throw new Refusal(
      `--project ${project} names the real project, but ${where}, which points the script at the local emulator. For the real project, run it with FIRESTORE_EMULATOR_HOST= (empty) in front; to back up the emulator, use --emulator instead of --project. Nothing was read.`,
    );
  }
  if (project) return "project";
  if (emulator && host) return "emulator";
  if (emulator) throw new Refusal("--emulator, but FIRESTORE_EMULATOR_HOST isn't set (the local stack's .env.local sets it). Nothing was read.");
  if (host) {
    throw new Refusal(
      `${where}: add --emulator to back up the local emulator, or for the real project run it with FIRESTORE_EMULATOR_HOST= (empty) in front and add --project <id>. Nothing was read.`,
    );
  }
  throw new Refusal("this would read the real project: add --project <id> (the project the credentials reach). Nothing was read.");
}

/** Whether something answers on the emulator's host:port within `timeoutMs`. Without this check the Admin SDK would
 *  retry a stopped emulator forever, and the command would hang. */
export function emulatorAnswers(hostPort, { timeoutMs = 3_000 } = {}) {
  let url;
  try {
    url = new URL(`http://${hostPort.trim()}`);
  } catch {
    return Promise.resolve(false);
  }
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const port = Number(url.port);
  if (!host || !port) return Promise.resolve(false);
  return new Promise((done) => {
    const socket = createConnection({ host, port });
    const finish = (ok) => {
      socket.destroy();
      done(ok);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

/** The target as the file's header and the printed lines name it: the emulator's address and project, or the real
 *  project's id. */
export const targetLabel = ({ emulator, emulatorHost = "", projectId }) => (emulator ? `Firestore emulator ${emulatorHost.trim()}, project ${projectId}` : `Cloud Firestore project ${projectId}`);
const EMULATOR_LABEL = /^Firestore emulator /;

// ---------- where the file may go ----------
const SYNCED = /^(Dropbox|OneDrive( - .*)?|Google ?Drive|My Drive|iCloud ?Drive|Mobile Documents|CloudStorage|Box|Box Sync)$/i;

/** Where the backup goes, or Refusal: inside this repository (git would see it), over an existing file, into a missing
 *  folder, or into a folder that looks cloud-synced (unless approved). Resolves symlinks of the folder first. */
export async function checkOutPath(out, { root = ROOT, syncedApproved = false } = {}) {
  const abs = resolve(out);
  if (existsSync(abs)) throw new Refusal(`${abs} already exists; choose a new file (a backup is never overwritten).`);
  let dir;
  try {
    dir = await realpath(dirname(abs));
  } catch {
    throw new Refusal(`the folder for ${abs} doesn't exist.`);
  }
  const repo = await realpath(root);
  const rel = relative(repo, dir);
  if (rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) {
    throw new Refusal("the backup can't go inside this repository (a file there is one `git add` away from being committed); choose a folder on an encrypted disk outside it.");
  }
  if (!syncedApproved && dir.split(sep).some((part) => SYNCED.test(part))) {
    throw new Refusal("that folder looks cloud-synced; a backup holds student data and stays out of shared or synced folders unless CMU has approved it (then add --synced-folder-approved).");
  }
  return abs;
}

// ---------- the plan (count queries) and the walk ----------
const countReads = (n) => Math.max(1, Math.ceil(n / 1000));
/** Reads for paging through n documents PAGE at a time: one per document, plus one for a last, empty page. A
 *  collection the plan counted empty isn't walked at all (most terms have no change requests or advisor events). */
export const walkReads = (n, pageSize = PAGE) => (n === 0 ? 0 : n + (n % pageSize === 0 ? 1 : 0));

/**
 * Plan the backup without reading any leaf document: count each collection that will be paged through; read only the
 * parents whose children must be found (the term documents, each term's runs, the workspaces, the archive blobs),
 * and keep them for the file (never read twice). Returns {kept: [snapshot], walks: [{col, count}], planReads,
 * estimate (planReads + the walk's reads), skippedRuns}. Refusal for a --terms id that doesn't exist.
 */
export async function planBackup({ db, collections = DEFAULT_COLLECTIONS, terms = null, runs = "all", pageSize = PAGE }) {
  let planReads = 0;
  const kept = [];
  const walks = [];
  let skippedRuns = 0;
  const count = async (col) => {
    const snap = await col.count().get();
    const n = Number(snap.data().count) || 0;
    planReads += countReads(n);
    return n;
  };
  const readAll = async (col) => {
    const docs = [];
    let last = null;
    for (;;) {
      let q = col.orderBy("__name__").limit(pageSize);
      if (last) q = q.startAfter(last);
      const snap = await q.get();
      planReads += Math.max(1, snap.size);
      docs.push(...snap.docs);
      if (snap.size < pageSize) return docs;
      last = snap.docs[snap.docs.length - 1];
    }
  };
  const leaf = async (col) => walks.push({ col, count: await count(col) });
  for (const name of collections) {
    if (name === "terms") {
      let termSnaps;
      if (terms) {
        termSnaps = await db.getAll(...terms.map((id) => db.collection("terms").doc(id)));
        planReads += terms.length;
        const missing = termSnaps.filter((s) => !s.exists).map((s) => s.id);
        if (missing.length) throw new Refusal(`--terms: no term with the id ${missing.join(", ")}.`);
      } else termSnaps = await readAll(db.collection("terms"));
      for (const t of termSnaps) {
        kept.push(t);
        for (const sub of TERM_SUBCOLLECTIONS) {
          if (sub === "scheduling_clarifications") continue;
          const col = t.ref.collection(sub);
          if (sub !== "runs") {
            await leaf(col);
            continue;
          }
          const runSnaps = await readAll(col);
          kept.push(...runSnaps);
          for (const r of runSnaps) {
            if (runs === "head" && r.id !== t.get("headRunId") && r.get("status") !== "final") skippedRuns += 1;
            else await leaf(r.ref.collection("versions"));
          }
        }
      }
    } else if (name === "workspaces") {
      const ws = await readAll(db.collection("workspaces"));
      kept.push(...ws);
      for (const w of ws) {
        await leaf(w.ref.collection("members"));
        await leaf(w.ref.collection("advisor_activity")); // round 9 review: advisor edits, reverts and Ask changes
        await leaf(w.ref.collection("approved_exemption_rules"));
        await leaf(w.ref.collection("scheduling_rule_proposals")); // personal approved-rule pointers refer to these revisions
      }
    } else if (name === "archives") {
      for (const c of ARCHIVE_SET) await leaf(db.collection(c));
      const blobs = await readAll(db.collection("archive_blobs"));
      kept.push(...blobs);
      for (const b of blobs) await leaf(b.ref.collection("parts"));
    } else await leaf(db.collection(name));
  }
  const estimate = planReads + walks.reduce((a, w) => a + walkReads(w.count, pageSize), 0);
  return { kept, walks, planReads, estimate, skippedRuns };
}

/** The estimate as printed: reads planned, reads already spent, how it compares with the day's quota. */
export function estimateLines(plan) {
  const docs = plan.kept.length + plan.walks.reduce((a, w) => a + w.count, 0);
  const lines = [
    `read estimate: about ${plan.estimate.toLocaleString("en-US")} database reads for about ${docs.toLocaleString("en-US")} documents (${plan.planReads.toLocaleString("en-US")} of them already spent planning); Spark allows ${DAILY_READS.toLocaleString("en-US")} a day for the whole app.`,
  ];
  if (plan.skippedRuns) lines.push(`--runs head: the versions of ${plan.skippedRuns.toLocaleString("en-US")} older draft runs are left out (their run records are kept).`);
  return lines;
}

/** Whether to go ahead: Refusal above REFUSE_ABOVE, or above CONFIRM_ABOVE without --yes. */
export function gate(plan, { yes = false } = {}) {
  if (plan.estimate > REFUSE_ABOVE) {
    throw new Refusal(
      `about ${plan.estimate.toLocaleString("en-US")} reads is more than ${REFUSE_ABOVE.toLocaleString("en-US")} (it would leave the app under ${(DAILY_READS - REFUSE_ABOVE).toLocaleString("en-US")} for the rest of the Pacific day). Back up some terms per day (--terms) or only the head and final runs' versions (--runs head).`,
    );
  }
  if (plan.estimate > CONFIRM_ABOVE && !yes) {
    throw new Refusal(`about ${plan.estimate.toLocaleString("en-US")} reads is more than ${CONFIRM_ABOVE.toLocaleString("en-US")}: run again with --yes to go ahead (nothing was backed up).`);
  }
}

/** Walk the plan: the kept parents, then every planned collection page by page. Hands each document's JSONL line to
 *  `emit`. Returns {counts ({group: n}), documents, reads (of the walk)}. Reads only. */
export async function walkBackup({ plan, emit, pageSize = PAGE }) {
  const counts = {};
  let documents = 0;
  let reads = 0;
  const take = (snap) => {
    const path = snap.ref.path;
    emit(lineOf(path, snap.data()));
    const g = groupOf(path);
    counts[g] = (counts[g] ?? 0) + 1;
    documents += 1;
  };
  for (const snap of plan.kept) take(snap);
  for (const w of plan.walks) {
    if (w.count === 0) continue; // counted empty a moment ago: no read spent on it (walkReads)
    let last = null;
    for (;;) {
      let q = w.col.orderBy("__name__").limit(pageSize);
      if (last) q = q.startAfter(last);
      const snap = await q.get();
      reads += Math.max(1, snap.size);
      for (const d of snap.docs) take(d);
      if (snap.size < pageSize) break;
      last = snap.docs[snap.docs.length - 1];
    }
  }
  return { counts, documents, reads };
}

/**
 * The whole backup in memory: plan, gate, walk, seal. `db` is a Firestore (the Admin SDK's or the in-memory test
 * store). `onPlan(plan)` runs before any document is walked (the CLI prints the estimate there). Returns {header, bytes,
 * counts, documents, reads (plan + walk), estimate}. The plain JSONL never leaves this function.
 */
export async function exportBackup({ db, passphrase, collections, terms = null, runs = "all", yes = false, target = null, now = new Date(), kdf = KDF, onPlan = () => {}, pageSize = PAGE }) {
  checkPassphrase(passphrase);
  const plan = await planBackup({ db, collections, terms, runs, pageSize });
  onPlan(plan);
  gate(plan, { yes });
  const chunks = [];
  const walked = await walkBackup({ plan, emit: (line) => chunks.push(Buffer.from(line, "utf8")), pageSize });
  const { header, bytes } = await sealBackup({
    jsonl: Buffer.concat(chunks),
    counts: walked.counts,
    passphrase,
    kdf,
    meta: { createdAt: now.toISOString(), target, options: { collections: collections ?? DEFAULT_COLLECTIONS, terms: terms ? terms.length : "all", runs } },
  });
  chunks.length = 0;
  return { header, bytes, counts: walked.counts, documents: walked.documents, reads: plan.planReads + walked.reads, estimate: plan.estimate };
}

/** What the script prints after a backup or a --verify: counts per collection and totals, never a value. */
export function summaryLines({ counts, documents, reads = null, estimate = null, out, verified = false, header = null }) {
  const groups = Object.keys(counts).sort();
  const lines = [
    verified
      ? `ok: the authentication tag checks and the file holds ${documents.toLocaleString("en-US")} documents in ${groups.length} collections, as its header says (written ${header?.createdAt ?? "?"} from ${header?.target ?? "?"}).`
      : `${documents.toLocaleString("en-US")} documents from ${groups.length} collections written to ${out}, encrypted (AES-256-GCM, the key from the passphrase with scrypt); the file is readable by you only.`,
  ];
  for (const g of groups) lines.push(`  ${g}: ${counts[g].toLocaleString("en-US")}`);
  if (verified && EMULATOR_LABEL.test(String(header?.target ?? ""))) {
    lines.push("note: this file is a backup of the local Firestore emulator (synthetic data), not of a real project; it is no evidence of a real backup.");
  }
  if (reads !== null) lines.push(`${reads.toLocaleString("en-US")} database reads (estimated ${estimate.toLocaleString("en-US")}), 0 writes.`);
  if (!verified) lines.push(`Check it now and before you rely on it: node scripts/backup-export.mjs --verify ${out}`);
  return lines;
}

// ---------- the passphrase prompt ----------
/** Read a line from the terminal without echoing it; null when stdin isn't a terminal. */
export function readHidden(question, { input = process.stdin, output = process.stderr } = {}) {
  if (!input.isTTY) return Promise.resolve(null);
  return new Promise((resolveLine, reject) => {
    let value = "";
    const finish = (err) => {
      input.removeListener("data", onData);
      input.setRawMode(false);
      input.pause();
      output.write("\n");
      if (err) reject(err);
      else resolveLine(value);
    };
    const onData = (chunk) => {
      for (const ch of String(chunk)) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") return finish(null);
        if (ch === "\u0003") return finish(new Refusal("cancelled; nothing was read."));
        if (ch === "\u007f" || ch === "\b") value = [...value].slice(0, -1).join("");
        else value += ch;
      }
    };
    output.write(question);
    input.setRawMode(true);
    input.setEncoding("utf8");
    input.on("data", onData);
    input.resume();
  });
}

/** BACKUP_PASSPHRASE from this shell, else the prompt (twice for a new backup). Refusal when absent, short or mismatched. */
async function passphraseFor({ confirm }) {
  const fromEnv = process.env.BACKUP_PASSPHRASE;
  if (fromEnv) return checkPassphrase(fromEnv);
  const first = await readHidden("Backup passphrase (12 characters or more; not shown): ");
  checkPassphrase(first);
  if (confirm) {
    const again = await readHidden("The same passphrase again: ");
    if (again !== first) throw new Refusal("the two passphrases differ; nothing was read.");
  }
  return first;
}

// ---------- the command line ----------
async function main() {
  const say = (msg) => console.log(`backup-export: ${msg}`);
  const stop = (msg, code) => {
    console.error(`backup-export: ${msg}`);
    process.exit(code);
  };
  let args;
  try {
    args = parseBackupArgs(process.argv.slice(2));
  } catch (err) {
    return stop(err.message, 2);
  }
  if (args.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (args.verify) {
    let file;
    try {
      file = await readFile(resolve(args.verify));
    } catch {
      return stop(`${resolve(args.verify)} can't be read.`, 2);
    }
    try {
      const r = await verifyBackup(file, await passphraseFor({ confirm: false }));
      if (r.ok) for (const line of summaryLines({ counts: r.counts, documents: r.documents, verified: true, header: r.header })) say(line);
      else {
        say(`PROBLEMS: ${r.problems.length} (the authentication tag checks, so the file is as written, but it doesn't hold what its header says)`);
        for (const p of r.problems) say(`  ${p}`);
      }
      process.exit(r.ok ? 0 : 3);
    } catch (err) {
      if (err instanceof BackupError) return stop(err.message, 3);
      return stop(err instanceof Refusal ? err.message : `failed (${err?.constructor?.name ?? "error"}).`, err instanceof Refusal ? 2 : 1);
    }
  }
  let out;
  let passphrase;
  try {
    out = await checkOutPath(args.out, { syncedApproved: args.syncedApproved });
    passphrase = await passphraseFor({ confirm: true }); // before .env.local is read, which never supplies it anyway
  } catch (err) {
    return stop(err instanceof Refusal ? err.message : `failed (${err?.constructor?.name ?? "error"}).`, 2);
  }
  const loaded = loadEnvLocal({ skip: ["AUDIT_HMAC_KEYS", "BACKUP_PASSPHRASE"] });
  const emulatorHost = (process.env.FIRESTORE_EMULATOR_HOST ?? "").trim();
  // which database, all checked before connecting (security T1.7): the command must say, and must agree with
  // FIRESTORE_EMULATOR_HOST
  let kind;
  try {
    kind = backupTarget({ project: args.project, emulator: args.emulator, emulatorHost, fromEnvLocal: loaded.includes("FIRESTORE_EMULATOR_HOST") });
    if (kind === "project" && !hasGoogleCredentials(process.env)) {
      return stop("no Google credentials: run `gcloud auth application-default login`, or set FIREBASE_SERVICE_ACCOUNT. Nothing was read.", 2);
    }
  } catch (err) {
    return stop(err instanceof Refusal ? err.message : "the credentials can't be read. Nothing was read.", 2);
  }
  if (kind === "emulator" && !(await emulatorAnswers(emulatorHost))) {
    return stop(`nothing answers at ${emulatorHost} (FIRESTORE_EMULATOR_HOST): start the local stack with npm run dev:local first. Nothing was read.`, 2);
  }
  let file = null;
  try {
    const target = await connect();
    if (!target.emulator && target.projectId !== args.project) throw new Refusal(`the credentials reach project ${target.projectId}, not ${args.project}. Nothing was read.`);
    const label = targetLabel({ emulator: target.emulator, emulatorHost, projectId: target.projectId });
    say(`target ${label} (read-only)${target.emulator ? ": the local emulator's synthetic data, not a real project" : ""}`);
    const result = await exportBackup({
      db: target.db,
      passphrase,
      collections: args.collections,
      terms: args.terms,
      runs: args.runs,
      yes: args.yes,
      target: label,
      onPlan: (plan) => {
        for (const line of estimateLines(plan)) say(line);
      },
    });
    file = await open(out, "wx", 0o600); // student data, encrypted: readable by you only
    await file.write(result.bytes);
    await file.close();
    file = null;
    for (const line of summaryLines({ ...result, out })) say(line);
    process.exit(0);
  } catch (err) {
    if (file) {
      await file.close().catch(() => undefined);
      await rm(out, { force: true }).catch(() => undefined); // no half backup left behind
    }
    // a Refusal is one of our sentences; anything else is named by its type and code only (a message could quote data)
    stop(err instanceof Refusal || err instanceof BackupError ? err.message : `failed (${err?.constructor?.name ?? "error"}${err?.code ? ` ${err.code}` : ""}); no file was written.`, err instanceof Refusal ? 2 : 1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
