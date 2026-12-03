// The hidden activity log's read-only export (round 6 §3.6, decision D4): walks the chain (audit_chain, in sequence
// order), verifies every entry with the keys in AUDIT_HMAC_KEYS (taken from the shell at run time, never from a file),
// and writes the entries, exactly as stored, to a local JSONL file. It prints the sequence range, the count and
// ok / the problems (entry numbers and kinds only, never an entry's contents).
//   - It writes NOTHING to the database: no checkpoint, no chain entry (src/lib/scripts-readonly.test.mjs runs the
//     core below against the in-memory store and asserts zero writes; a guard in audit-chain.test.mjs greps this file).
//   - It checks what the owner's [Check now] checks (src/lib/audit-chain.ts verifyChain: contiguous sequence, links,
//     HMACs, the head), over the WHOLE chain from #1, plus two things only an outside copy can tell: that the in-app
//     checkpoint (system/audit_verify) is signed by the app's key (round 6.1 fix 2; "checkpoint_unsigned" otherwise)
//     and still names an entry that is there with the same hash, and, with --compare <earlier export>, that the last
//     entry of an earlier export is still there unchanged (deleting the newest entries together with the head is
//     invisible to a walk; it shows against a checkpoint or an export).
//   - Cost: one database read per entry, from the same daily quota as the app (Spark: 50,000 reads a day). A full
//     export of a year's log (about 70,000 entries at the measured realistic rate) would use more than a day's quota,
//     so after the first full export use --since <the last export>: it reads only the newer entries (plus 3), checks
//     that the earlier export's last entry is still there unchanged, and verifies the new ones from its hash.
//   - The hash is computed by audit-chain.ts itself (entryHash), loaded through src/lib/ts-resolve.mjs: one
//     implementation, the one the app signs with.
// Run by the Firebase project owner (Parth). Needs Node 24 (it loads the app's TypeScript). Default target: the
// emulator in .env.local; the real project with FIRESTORE_EMULATOR_HOST= (empty) and gcloud ADC (scripts/admin-target.mjs).
import { open, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { connect, loadEnvLocal, Refusal } from "./admin-target.mjs";

await import(new URL("../src/lib/ts-resolve.mjs", import.meta.url).href);
const chainLib = await import(new URL("../src/lib/audit-chain.ts", import.meta.url).href);
const { CHAIN_COLLECTION, GENESIS_HASH, HEAD_DOC, VERIFY_DOC, checkCheckpoint, entryHash, parseChainKeys, problemSentence, seqId } = chainLib;

export const USAGE = `Usage: AUDIT_HMAC_KEYS="<id:hex,...>" node scripts/audit-export.mjs --out <file.jsonl> [--compare <earlier.jsonl> | --since <earlier.jsonl>]

Exports the hidden activity log to a new local JSONL file (one entry per line, as stored) and verifies it from the
first entry to the head with the keys in AUDIT_HMAC_KEYS (the value from Vercel; read from this shell only, never from
.env.local). Writes nothing to the database. Refuses without --out, and refuses to overwrite an existing file.
Every entry read is one database read from the day's quota (Spark: 50,000 a day for the whole app).
  --compare <file>   an earlier export: its last entry must still be in the log, unchanged.
  --since <file>     export only the entries after an earlier export's last entry (which must still be there,
                     unchanged), verified from its hash: the cheap way to keep a complete set of exports.
Exit status: 0 verified, 3 problems found, 2 refused (usage, missing key, existing file), 1 failed.
Target: the Firestore emulator when FIRESTORE_EMULATOR_HOST is set (as in .env.local); otherwise the project in
FIREBASE_SERVICE_ACCOUNT, or NEXT_PUBLIC_FIREBASE_PROJECT_ID via Application Default Credentials.`;

export const EXPORT_PAGE = 1_000;

/** Parse the command line: {out, compare, help}. Throws Refusal (exit 2) for anything else. */
export function parseExportArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: false, options: { out: { type: "string" }, compare: { type: "string" }, since: { type: "string" }, help: { type: "boolean", short: "h" } } });
  } catch (err) {
    throw new Refusal(`${err.message}\n\n${USAGE}`);
  }
  const { out, compare, since, help } = parsed.values;
  if (help) return { help: true, out: null, compare: null, since: null };
  if (!out?.trim()) throw new Refusal(`--out <file> is required: the export always goes to a new local file.\n\n${USAGE}`);
  if (compare?.trim() && since?.trim()) throw new Refusal("use --compare or --since, not both (--since already checks the earlier export's last entry).");
  return { help: false, out: out.trim(), compare: compare?.trim() || null, since: since?.trim() || null };
}

/** The last entry of an earlier export (its last non-empty line): {seq, hash, count}. Throws Refusal when unreadable. */
export function lastOfExport(text) {
  const lines = text.split("\n").filter((l) => l.trim());
  if (!lines.length) throw new Refusal("the earlier export is empty.");
  let last;
  try {
    last = JSON.parse(lines[lines.length - 1]);
  } catch {
    throw new Refusal("the earlier export's last line is not an exported entry.");
  }
  if (!Number.isSafeInteger(last?.seq) || typeof last?.hash !== "string") throw new Refusal("the earlier export's last line is not an exported entry.");
  return { seq: last.seq, hash: last.hash, count: lines.length };
}

const headOf = (snap) => {
  const d = snap.data() ?? {};
  return { seq: typeof d.seq === "number" ? d.seq : 0, hash: typeof d.hash === "string" ? d.hash : GENESIS_HASH };
};

/**
 * Walk the whole chain in sequence order, hand each page of entries to `write` (JSONL text), and verify it the way
 * verifyChain does (gap, link, hash, key, head), plus the in-app checkpoint ("checkpoint") and an earlier export's last
 * entry ("export"). Reads only: the head, the checkpoint, the entries (1 read each, at least 1 per page), and the head
 * again at the end (entries written while the export runs are walked too, up to 3 rounds, so the head check is
 * against the newest head). `since` ({seq, hash}, an earlier export's last entry): read that one entry (it must still
 * be there with that hash, else "export"), then walk only what comes after it, linked from its hash. `db` is a
 * Firestore (the Admin SDK's or the in-memory test store).
 */
export async function exportChain({ db, keys, write, compareWith = null, since = null, pageSize = EXPORT_PAGE }) {
  let reads = 0;
  const cpSnap = await db.doc(VERIFY_DOC).get();
  reads += 1;
  const cp = checkCheckpoint(cpSnap.data(), keys);
  const checkpoint = cp.checkpoint && cp.checkpoint.seq > 0 ? { seq: cp.checkpoint.seq, hash: cp.checkpoint.hash, state: cp.state } : null;
  const problems = [];
  // the in-app checkpoint must be signed by the app's key (round 6.1 fix 2); the hash check below still runs on it
  if (checkpoint && cp.state !== "valid") problems.push({ seq: checkpoint.seq, kind: "checkpoint_unsigned", state: cp.state });
  let prevSeq = 0;
  let prevHash = GENESIS_HASH;
  let first = null;
  let count = 0;
  let cursor = null;
  let checkpointSeen = false;
  let compareSeen = false;
  const col = db.collection(CHAIN_COLLECTION);
  if (since) {
    const anchor = await col.doc(seqId(since.seq)).get();
    reads += 1;
    if (!anchor.exists || anchor.get("hash") !== since.hash) problems.push({ seq: since.seq, kind: "export" });
    else {
      const entry = anchor.data();
      const key = keys?.all.get(entry.keyId);
      if (!key) problems.push({ seq: since.seq, kind: "key" });
      else if (entryHash(entry, key) !== entry.hash) problems.push({ seq: since.seq, kind: "hash" }); // edited in place
    }
    prevSeq = since.seq;
    prevHash = since.hash;
    cursor = seqId(since.seq);
    if (checkpoint && checkpoint.seq <= since.seq) checkpointSeen = true; // before this walk: the earlier export covered it
  }
  const walk = async () => {
    for (;;) {
      let query = col.orderBy("__name__").limit(pageSize);
      if (cursor) query = query.startAfter(cursor);
      const snap = await query.get();
      reads += Math.max(1, snap.size);
      let text = "";
      for (const doc of snap.docs) {
        const entry = doc.data();
        const seq = Number(doc.id);
        text += `${JSON.stringify(entry)}\n`;
        count += 1;
        first ??= seq;
        cursor = doc.id;
        if (checkpoint && seq === checkpoint.seq) {
          checkpointSeen = true;
          if (entry.hash !== checkpoint.hash) problems.push({ seq, kind: "checkpoint" });
        }
        if (compareWith && seq === compareWith.seq) {
          compareSeen = true;
          if (entry.hash !== compareWith.hash) problems.push({ seq, kind: "export" });
        }
        if (seq !== prevSeq + 1 || entry.seq !== seq) {
          problems.push({ seq, kind: "gap" });
          prevSeq = seq;
          prevHash = typeof entry.hash === "string" ? entry.hash : prevHash;
          continue;
        }
        if (entry.prevHash !== prevHash) problems.push({ seq, kind: "link" });
        const key = keys?.all.get(entry.keyId);
        if (!key) problems.push({ seq, kind: "key" });
        else if (entryHash(entry, key) !== entry.hash) problems.push({ seq, kind: "hash" });
        prevSeq = seq;
        prevHash = entry.hash;
      }
      if (text) await write(text);
      if (snap.size < pageSize) return;
    }
  };
  await walk();
  let head = headOf(await db.doc(HEAD_DOC).get());
  reads += 1;
  for (let round = 0; round < 3 && head.seq > prevSeq; round++) {
    const before = count;
    await walk(); // the app appended while the export ran: take those too, then look at the head again
    head = headOf(await db.doc(HEAD_DOC).get());
    reads += 1;
    if (count === before) break;
  }
  if (head.seq !== prevSeq || head.hash !== prevHash) problems.push({ seq: head.seq, kind: "head" });
  if (checkpoint && !checkpointSeen) problems.push({ seq: checkpoint.seq, kind: "checkpoint" });
  if (compareWith && !compareSeen) problems.push({ seq: compareWith.seq, kind: "export" });
  return { ok: problems.length === 0, first, last: count ? prevSeq : null, count, since: since?.seq ?? null, headSeq: head.seq, checkpoint, problems, reads };
}

/** One plain sentence per problem: an entry number and what is wrong with it, never its contents. */
export function exportProblemSentence(p) {
  const n = p.seq.toLocaleString("en-US");
  if (p.kind === "checkpoint") return `Entry #${n}, where the last in-app check stopped, is missing or was changed since that check.`;
  if (p.kind === "checkpoint_unsigned") {
    const why = p.state === "bad" ? "its signature doesn't match" : p.state === "unknown_key" ? "it is signed with a key not in AUDIT_HMAC_KEYS" : "it has no signature";
    return `The in-app checkpoint (at entry #${n}) isn't signed by the app's key: ${why}. It was written by the app before checkpoints were signed, or by hand in the database; the app's next Check now ignores it and starts from the first entry.`;
  }
  if (p.kind === "export") return `Entry #${n}, the last entry of the earlier export, is missing or was changed since that export.`;
  return problemSentence(p);
}

/** What the script prints: counts and entry numbers only. */
export function summaryLines(result, out) {
  const range = result.count ? `#${result.first.toLocaleString("en-US")} to #${result.last.toLocaleString("en-US")}` : "no entries";
  const after = result.since ? ` after #${result.since.toLocaleString("en-US")} (the earlier export's last entry)` : "";
  const lines = [`${result.count.toLocaleString("en-US")} entries${after} (${range}) written to ${out}; the head is at #${result.headSeq.toLocaleString("en-US")}.`];
  if (result.checkpoint) lines.push(`The in-app checkpoint is at #${result.checkpoint.seq.toLocaleString("en-US")}${result.checkpoint.state === "valid" ? " (signed)" : " (NOT signed by the app's key)"}.`);
  if (result.ok) lines.push("ok: every entry verifies, the sequence is whole and the head matches.");
  else {
    lines.push(`PROBLEMS: ${result.problems.length}`);
    for (const p of result.problems.slice(0, 50)) lines.push(`  ${exportProblemSentence(p)}`);
    if (result.problems.length > 50) lines.push(`  … and ${result.problems.length - 50} more.`);
  }
  lines.push(`${result.reads.toLocaleString("en-US")} database reads, 0 writes.`);
  return lines;
}

// ---------- the command line ----------
async function main() {
  const say = (msg) => console.log(`audit-export: ${msg}`);
  let args;
  try {
    args = parseExportArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`audit-export: ${err.message}`);
    process.exit(2);
  }
  if (args.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const out = resolve(args.out);
  if (existsSync(out)) {
    console.error(`audit-export: ${out} already exists; choose a new file (an export is never overwritten).`);
    process.exit(2);
  }
  // the key from the shell only: snapshot it before .env.local is read (which never supplies it anyway)
  const keys = parseChainKeys(process.env.AUDIT_HMAC_KEYS);
  if (!keys) {
    console.error('audit-export: set AUDIT_HMAC_KEYS in this shell (the "id:hex,..." value from Vercel); the export always verifies. Tip: `read -rs AUDIT_HMAC_KEYS && export AUDIT_HMAC_KEYS` keeps it out of the shell history.');
    process.exit(2);
  }
  let compareWith = null;
  let since = null;
  try {
    if (args.compare) compareWith = lastOfExport(await readFile(resolve(args.compare), "utf8"));
    if (args.since) since = lastOfExport(await readFile(resolve(args.since), "utf8"));
  } catch (err) {
    console.error(`audit-export: ${err instanceof Refusal ? err.message : "the earlier export can't be read."}`);
    process.exit(2);
  }
  loadEnvLocal({ skip: ["AUDIT_HMAC_KEYS"] });
  let file = null;
  try {
    const target = await connect();
    say(`target ${target.target} (read-only)`);
    file = await open(out, "wx", 0o600); // personal data (addresses, IPs): readable by you only
    const result = await exportChain({ db: target.db, keys, compareWith, since, write: (text) => file.write(text) });
    await file.close();
    file = null;
    for (const line of summaryLines(result, out)) say(line);
    process.exit(result.ok ? 0 : 3);
  } catch (err) {
    if (file) {
      await file.close().catch(() => undefined);
      await rm(out, { force: true }).catch(() => undefined); // no half export left behind
    }
    console.error(`audit-export: ${err instanceof Refusal ? err.message : `failed (${err?.constructor?.name ?? "error"}${err?.code ? ` ${err.code}` : ""}); no file was kept.`}`);
    process.exit(err instanceof Refusal ? 2 : 1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
