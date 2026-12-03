// node --test src/lib/backup-export.test.mjs — security T1.7: the encrypted backup file and the script's command line,
// without a database (the read-only walk itself is in scripts-readonly.test.mjs, against the in-memory store).
//   scripts/backup-format.mjs  Firestore values round-trip with their types; encrypt → decrypt gives the same bytes;
//                              a wrong passphrase, any changed byte (ciphertext, tag, header) or a cut file fails;
//                              a header asking for an absurd key derivation is refused before deriving; --verify's
//                              count check; no stored value and no passphrase in the file in plain text.
//   scripts/backup-export.mjs  the refusals before anything is read: no --out, a file inside the repository, an existing
//                              file, a cloud-synced folder, no or a short passphrase, the real project without
//                              --project or without credentials, --project while FIRESTORE_EMULATOR_HOST is set, the
//                              emulator without --emulator or with nothing answering (no hang); the target named in
//                              the header; --verify's exit statuses and what it prints (a note for an emulator file).
// Synthetic values only; the CLI runs pin FIRESTORE_EMULATOR_HOST to empty so no run can reach a local emulator.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { initializeApp } from "firebase-admin/app";
import { GeoPoint, getFirestore, Timestamp } from "firebase-admin/firestore";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const F = await import("../../scripts/backup-format.mjs");
const B = await import("../../scripts/backup-export.mjs");
const { Refusal } = await import("../../scripts/admin-target.mjs");
const SCRIPT = join(ROOT, "scripts", "backup-export.mjs");

const PASS = "test-only passphrase, long enough";
const FAST = { name: "scrypt", N: 2 ** 14, r: 8, p: 1 };
const MARK = "x0000beef"; // a synthetic student id that must never appear in a file or an output
const lines = [
  F.lineOf("terms/t1", { name: "Fall 2099", createdAt: new Timestamp(1_900_000_000, 5), status: "open" }),
  F.lineOf("terms/t1/runs/r1/versions/v1", { assignments: Buffer.from(`${MARK} 95-703 A`), n: 1 }),
  F.lineOf("access/someone@example.edu", { role: "editor", addedAt: new Timestamp(1_800_000_000, 0) }),
].join("");
const counts = { terms: 1, "terms/*/runs/*/versions": 1, access: 1 };
const seal = (opts = {}) => F.sealBackup({ jsonl: lines, counts, passphrase: PASS, kdf: FAST, meta: { createdAt: "2099-10-26T12:00:00.000Z", target: "test" }, ...opts });

test("Firestore values round-trip with their types (Timestamp, Bytes, GeoPoint, a reference, nested maps and arrays, a map with its own $type)", () => {
  const db = getFirestore(initializeApp({ projectId: "demo-backup-test" }, "backup-test"));
  const value = {
    s: "text",
    n: 3.5,
    i: -7,
    b: true,
    z: null,
    t: new Timestamp(1_761_000_000, 123_000_000),
    bytes: Buffer.from([0, 1, 2, 250]),
    geo: new GeoPoint(40.44, -79.94),
    ref: db.doc("terms/t1"),
    arr: [1, "two", { three: new Timestamp(1, 2) }],
    nested: { deeper: { list: [Buffer.from("x")] } },
    tricky: { $type: "timestamp", seconds: 1 }, // a stored map that happens to have a $type key
    nan: Number.NaN,
  };
  const json = JSON.parse(JSON.stringify(F.encodeValue(value)));
  const back = F.decodeValue(json, { ref: (p) => db.doc(p) });
  assert.deepEqual(back.t, value.t);
  assert.ok(back.t instanceof Timestamp);
  assert.deepEqual(back.bytes, value.bytes);
  assert.ok(Buffer.isBuffer(back.bytes));
  assert.ok(back.geo instanceof GeoPoint && back.geo.isEqual(value.geo));
  assert.equal(back.ref.path, "terms/t1");
  assert.deepEqual(back.arr, value.arr);
  assert.deepEqual(back.nested, value.nested);
  assert.deepEqual(back.tricky, value.tricky, "a user map with a $type key is not mistaken for a typed value");
  assert.ok(Number.isNaN(back.nan));
  for (const k of ["s", "n", "i", "b", "z"]) assert.equal(back[k], value[k]);
  assert.deepEqual(F.decodeValue(json).ref, { $type: "ref", path: "terms/t1" }, "without a ref maker a reference stays a path");
  // an unknown type stops the backup instead of losing data
  assert.throws(() => F.encodeValue({ when: new Date() }), (e) => e instanceof F.BackupError && /unsupported type \(Date\)/.test(e.message));
  assert.throws(() => F.encodeValue(new Map()), F.BackupError);
});

test("groupOf names a document's collection with the ids starred", () => {
  assert.equal(F.groupOf("terms/t1"), "terms");
  assert.equal(F.groupOf("terms/t1/runs/r1/versions/v3"), "terms/*/runs/*/versions");
  assert.equal(F.groupOf("archive_blobs/f1/parts/0"), "archive_blobs/*/parts");
});

test("the passphrase: required, at least 12 characters (not bytes), compared in Unicode NFC", async () => {
  for (const missing of [undefined, null, ""]) assert.throws(() => F.checkPassphrase(missing), (e) => e instanceof Refusal && /no passphrase: set BACKUP_PASSPHRASE/.test(e.message));
  assert.throws(() => F.checkPassphrase("elevenchars"), /at least 12 characters/);
  assert.equal(F.checkPassphrase("twelve chars"), "twelve chars");
  assert.throws(() => F.checkPassphrase("ééééééééééé"), /at least 12/, "11 characters, 22 bytes: still too short");
  // the same passphrase typed composed or decomposed opens the same file
  const composed = "café passphrase";
  const decomposed = composed.normalize("NFD");
  assert.notEqual(composed, decomposed);
  const { bytes } = await seal({ passphrase: composed });
  const opened = await F.openBackup(bytes, decomposed);
  assert.equal(opened.jsonl.toString("utf8"), lines);
  await assert.rejects(seal({ passphrase: "short" }), Refusal);
});

test("encrypt → decrypt round trip: the same JSONL back, the header holds counts and settings only", async () => {
  const { header, bytes } = await seal();
  assert.deepEqual(Object.keys(header).sort(), ["cipher", "content", "counts", "createdAt", "documents", "format", "kdf", "options", "target", "v"]);
  assert.equal(header.format, "cmu-scheduler-backup");
  assert.equal(header.v, 1);
  assert.deepEqual(header.counts, { access: 1, terms: 1, "terms/*/runs/*/versions": 1 });
  assert.equal(header.documents, 3);
  assert.equal(header.cipher.name, "aes-256-gcm");
  assert.equal(Buffer.from(header.cipher.nonce, "base64").length, 12);
  assert.equal(Buffer.from(header.kdf.salt, "base64").length, 16);
  const firstLine = bytes.subarray(0, bytes.indexOf(0x0a)).toString("utf8");
  assert.deepEqual(JSON.parse(firstLine), header, "line 1 is the header, as returned");
  const { jsonl } = await F.openBackup(bytes, PASS);
  assert.equal(jsonl.toString("utf8"), lines);
  // a fresh salt and nonce every time: the same content never gives the same file
  const again = await seal();
  assert.notEqual(again.header.kdf.salt, header.kdf.salt);
  assert.notEqual(again.header.cipher.nonce, header.cipher.nonce);
  assert.ok(!again.bytes.equals(bytes));
  // the default key derivation (N = 2^17, 128 MiB) works within Node's limits
  const strong = await F.sealBackup({ jsonl: lines, counts, passphrase: PASS });
  assert.equal(strong.header.kdf.N, 2 ** 17);
  assert.equal((await F.openBackup(strong.bytes, PASS)).jsonl.toString("utf8"), lines);
});

test("a wrong passphrase, any changed byte (ciphertext, tag, header) or a cut file fails the authentication tag; nothing is decrypted", async () => {
  const { bytes, header } = await seal();
  const fails = async (file, what, pass = PASS) =>
    assert.rejects(F.openBackup(file, pass), (e) => e instanceof F.BackupError && /passphrase is wrong, or the file was changed|cut short|isn't a backup/.test(e.message), what);
  await fails(bytes, "a wrong passphrase", "another passphrase, long enough");
  const nl = bytes.indexOf(0x0a);
  const flip = (i) => {
    const b = Buffer.from(bytes);
    b[i] ^= 0x01;
    return b;
  };
  await fails(flip(nl + 5), "a ciphertext byte");
  await fails(flip(bytes.length - 1), "a tag byte");
  await fails(bytes.subarray(0, bytes.length - 1), "the last byte cut");
  await fails(Buffer.concat([bytes, Buffer.from([0])]), "a byte added");
  await fails(bytes.subarray(0, nl + 10), "most of the body cut");
  // the header is authenticated too: a changed date or nonce (still a valid header) fails the tag
  const swapHeader = (h) => Buffer.concat([Buffer.from(JSON.stringify(h)), bytes.subarray(nl)]);
  await fails(swapHeader({ ...header, createdAt: "2000-01-01T00:00:00.000Z" }), "the date in the header");
  await fails(swapHeader({ ...header, target: "elsewhere" }), "the target in the header");
  const nonce = Buffer.from(header.cipher.nonce, "base64");
  nonce[0] ^= 1;
  await fails(swapHeader({ ...header, cipher: { ...header.cipher, nonce: nonce.toString("base64") } }), "the nonce");
  await fails(swapHeader({ ...header, counts: { ...header.counts, access: 2 }, documents: 4 }), "the counts");
  // not a backup, a later version, an absurd key derivation: refused before any key is derived
  await assert.rejects(F.openBackup(Buffer.from("hello\nworld"), PASS), /isn't a backup file/);
  await assert.rejects(F.openBackup(swapHeader({ ...header, v: 2 }), PASS), /format version 2/);
  const t0 = Date.now();
  await assert.rejects(F.openBackup(swapHeader({ ...header, kdf: { ...header.kdf, N: 2 ** 24 } }), PASS), /key derivation settings outside the limits/);
  await assert.rejects(F.openBackup(swapHeader({ ...header, kdf: { ...header.kdf, r: 64 } }), PASS), /outside the limits/);
  assert.ok(Date.now() - t0 < 2_000, "refused without deriving");
});

test("--verify's check: counts per collection against the header; nothing of the contents comes back", async () => {
  const ok = await F.verifyBackup((await seal()).bytes, PASS);
  assert.equal(ok.ok, true, ok.problems.join("\n"));
  assert.equal(ok.documents, 3);
  assert.deepEqual(ok.counts, counts);
  assert.deepEqual(Object.keys(ok).sort(), ["counts", "documents", "header", "ok", "problems"]);
  // a file written with counts that don't match its contents (the tag is fine: it was sealed that way)
  const wrong = await F.verifyBackup((await seal({ counts: { terms: 2, "terms/*/runs/*/versions": 1, access: 1 } })).bytes, PASS);
  assert.equal(wrong.ok, false);
  assert.ok(wrong.problems.some((p) => /^terms: the header says 2 documents, the file holds 1\.$/.test(p)), wrong.problems.join("\n"));
  const dupes = await F.verifyBackup((await seal({ jsonl: lines + lines.split("\n")[0] + "\nnot json\n", counts: { terms: 2, "terms/*/runs/*/versions": 1, access: 1 } })).bytes, PASS);
  assert.deepEqual(dupes.problems, ["1 lines aren't documents.", "1 documents appear more than once."]);
});

test("the file never holds a stored value or the passphrase in plain text", async () => {
  const { bytes } = await seal();
  const text = bytes.toString("latin1");
  for (const v of [MARK, "someone@example.edu", "Fall 2099", "95-703", PASS]) assert.ok(!text.includes(v), v);
  assert.ok(!bytes.includes(Buffer.from([0x1f, 0x8b, 0x08])), "not even the gzip stream is visible");
});

// ---------- the command line ----------
const tmp = () => mkdtempSync(join(tmpdir(), "backup-export-"));
/** Run the script with a minimal environment: no credentials, no emulator (pinned empty so .env.local can't point it at
 *  one), HOME a fresh folder (no ADC file), stdin not a terminal (no prompt). */
function cli(args, extraEnv = {}, cwd = tmp(), timeout = 60_000) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: cwd, FIRESTORE_EMULATOR_HOST: "", ...extraEnv }, timeout });
}

test("backup-export refuses before reading anything: no --out, inside the repository, over a file, a synced folder, no or a short passphrase", () => {
  const dir = tmp();
  const none = cli([]);
  assert.equal(none.status, 2, none.stderr);
  assert.match(none.stderr, /--out <file> is required \(or --verify <file>\)/);
  const inRepo = cli(["--out", join(ROOT, "backup-in-repo.bin")], { BACKUP_PASSPHRASE: PASS });
  assert.equal(inRepo.status, 2, inRepo.stderr);
  assert.match(inRepo.stderr, /can't go inside this repository/);
  assert.ok(!existsSync(join(ROOT, "backup-in-repo.bin")));
  const nested = cli(["--out", join(ROOT, "docs", "x.bin")], { BACKUP_PASSPHRASE: PASS });
  assert.match(nested.stderr, /can't go inside this repository/);
  writeFileSync(join(dir, "old.bin"), "");
  const over = cli(["--out", join(dir, "old.bin")], { BACKUP_PASSPHRASE: PASS });
  assert.equal(over.status, 2);
  assert.match(over.stderr, /already exists/);
  const noDir = cli(["--out", join(dir, "missing", "x.bin")], { BACKUP_PASSPHRASE: PASS });
  assert.match(noDir.stderr, /doesn't exist/);
  mkdirSync(join(dir, "Dropbox"));
  const synced = cli(["--out", join(dir, "Dropbox", "x.bin")], { BACKUP_PASSPHRASE: PASS });
  assert.equal(synced.status, 2);
  assert.match(synced.stderr, /looks cloud-synced.*--synced-folder-approved/);
  const noPass = cli(["--out", join(dir, "new.bin")]);
  assert.equal(noPass.status, 2, noPass.stderr);
  assert.match(noPass.stderr, /no passphrase: set BACKUP_PASSPHRASE/);
  const short = cli(["--out", join(dir, "new.bin")], { BACKUP_PASSPHRASE: "too short" });
  assert.equal(short.status, 2);
  assert.match(short.stderr, /at least 12 characters/);
  assert.ok(!existsSync(join(dir, "new.bin")), "nothing was written");
  for (const r of [inRepo, over, synced, noPass, short]) assert.ok(!r.stderr.includes(PASS) && !r.stdout.includes(PASS), "the passphrase is never echoed");
});

test("backup-export refuses the real project without --project, and without credentials, before connecting", () => {
  const dir = tmp();
  const noProject = cli(["--out", join(dir, "b.bin")], { BACKUP_PASSPHRASE: PASS }, dir);
  assert.equal(noProject.status, 2, noProject.stderr);
  assert.match(noProject.stderr, /this would read the real project: add --project <id>.*Nothing was read\./);
  const noCreds = cli(["--out", join(dir, "b.bin"), "--project", "demo-backup-test"], { BACKUP_PASSPHRASE: PASS }, dir);
  assert.equal(noCreds.status, 2, noCreds.stderr);
  assert.match(noCreds.stderr, /no Google credentials.*Nothing was read\./);
  assert.ok(!existsSync(join(dir, "b.bin")));
  // flags are checked before anything else
  for (const [args, pattern] of [
    [["--out", "x.bin", "--collections", "terms,app_settings"], /--collections takes .*not app_settings/],
    [["--out", "x.bin", "--terms", "a/b"], /--terms takes term ids/],
    [["--out", "x.bin", "--collections", "access", "--terms", "t1"], /--terms needs terms in --collections/],
    [["--out", "x.bin", "--runs", "newest"], /--runs takes all or head/],
    [["--verify", "x.bin", "--out", "y.bin"], /--verify takes only the file/],
  ]) {
    assert.throws(() => B.parseBackupArgs(args), (e) => e instanceof Refusal && pattern.test(e.message), args.join(" "));
  }
  assert.deepEqual(B.parseBackupArgs(["--out", "x.bin"]), {
    help: false,
    verify: null,
    out: "x.bin",
    collections: B.DEFAULT_COLLECTIONS,
    terms: null,
    runs: "all",
    yes: false,
    project: null,
    emulator: false,
    syncedApproved: false,
  });
});

test("backup-export --project while FIRESTORE_EMULATOR_HOST is set (as .env.local sets it) is refused, never a backup of the emulator; it no longer hangs", () => {
  // the finding's exact command: before, it printed "target Firestore emulator 127.0.0.1:1 (read-only)" and hung
  // (with the emulator running it wrote the emulator's data and exited 0, and --verify said ok)
  const dir = tmp();
  const t0 = Date.now();
  const r = cli(["--project", "cmu-scheduler", "--out", join(dir, "b.bin")], { FIRESTORE_EMULATOR_HOST: "127.0.0.1:1", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-x", BACKUP_PASSPHRASE: PASS }, dir, 20_000);
  assert.equal(r.status, 2, `refused with status 2 (status ${r.status}, signal ${r.signal}): ${r.stderr}`);
  assert.match(r.stderr, /--project cmu-scheduler names the real project, but FIRESTORE_EMULATOR_HOST is set \(127\.0\.0\.1:1\), which points the script at the local emulator\./);
  assert.match(r.stderr, /run it with FIRESTORE_EMULATOR_HOST= \(empty\) in front; to back up the emulator, use --emulator instead of --project\. Nothing was read\./);
  assert.doesNotMatch(r.stdout, /target/, "it never connected");
  assert.ok(!existsSync(join(dir, "b.bin")), "no file");
  assert.ok(Date.now() - t0 < 15_000, "at once");
  // the rest of the matrix, decided before connecting
  const host = "127.0.0.1:8080";
  assert.equal(B.backupTarget({ project: "cmu-scheduler" }), "project");
  assert.equal(B.backupTarget({ emulator: true, emulatorHost: host }), "emulator");
  assert.throws(() => B.backupTarget({ project: "cmu-scheduler", emulatorHost: host, fromEnvLocal: true }), (e) => e instanceof Refusal && /\(127\.0\.0\.1:8080, from \.env\.local\)/.test(e.message));
  assert.throws(() => B.backupTarget({ emulatorHost: host }), (e) => e instanceof Refusal && /add --emulator to back up the local emulator, or for the real project .* add --project <id>\. Nothing was read\./.test(e.message));
  assert.throws(() => B.backupTarget({ emulator: true }), (e) => e instanceof Refusal && /--emulator, but FIRESTORE_EMULATOR_HOST isn't set/.test(e.message));
  assert.throws(() => B.backupTarget({}), (e) => e instanceof Refusal && /this would read the real project: add --project <id>/.test(e.message));
  assert.throws(() => B.parseBackupArgs(["--out", "x.bin", "--project", "cmu-scheduler", "--emulator"]), (e) => e instanceof Refusal && /give one of them/.test(e.message));
  assert.throws(() => B.parseBackupArgs(["--verify", "x.bin", "--emulator"]), /--verify takes only the file/);
  // the command line: the emulator without --emulator, --emulator without an emulator, --emulator with none running
  const quiet = cli(["--out", join(dir, "c.bin")], { FIRESTORE_EMULATOR_HOST: host, BACKUP_PASSPHRASE: PASS }, dir);
  assert.equal(quiet.status, 2, quiet.stderr);
  assert.match(quiet.stderr, /add --emulator/);
  const none = cli(["--emulator", "--out", join(dir, "c.bin")], { BACKUP_PASSPHRASE: PASS }, dir);
  assert.equal(none.status, 2, none.stderr);
  assert.match(none.stderr, /--emulator, but FIRESTORE_EMULATOR_HOST isn't set/);
  const t1 = Date.now();
  const down = cli(["--emulator", "--out", join(dir, "c.bin")], { FIRESTORE_EMULATOR_HOST: "127.0.0.1:1", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-x", BACKUP_PASSPHRASE: PASS }, dir, 20_000);
  assert.equal(down.status, 2, `${down.signal} ${down.stderr}`);
  assert.match(down.stderr, /nothing answers at 127\.0\.0\.1:1 \(FIRESTORE_EMULATOR_HOST\): start the local stack with npm run dev:local first\. Nothing was read\./);
  assert.ok(Date.now() - t1 < 15_000, "a stopped emulator is a refusal, not a hang");
  assert.ok(!existsSync(join(dir, "c.bin")));
});

test("the header names the target that was read, and --verify of an emulator backup says it is not a real one", async () => {
  assert.equal(B.targetLabel({ emulator: false, projectId: "cmu-scheduler" }), "Cloud Firestore project cmu-scheduler");
  assert.equal(B.targetLabel({ emulator: true, emulatorHost: " 127.0.0.1:8080 ", projectId: "demo-x" }), "Firestore emulator 127.0.0.1:8080, project demo-x");
  const dir = tmp();
  const emu = await seal({ meta: { createdAt: "2099-10-26T12:00:00.000Z", target: B.targetLabel({ emulator: true, emulatorHost: "127.0.0.1:8080", projectId: "demo-x" }) } });
  writeFileSync(join(dir, "emu.bin"), emu.bytes);
  const v = cli(["--verify", join(dir, "emu.bin")], { BACKUP_PASSPHRASE: PASS }, dir);
  assert.equal(v.status, 0, v.stderr);
  assert.match(v.stdout, /written 2099-10-26T12:00:00\.000Z from Firestore emulator 127\.0\.0\.1:8080, project demo-x\)/);
  assert.match(v.stdout, /note: this file is a backup of the local Firestore emulator \(synthetic data\), not of a real project/);
  const real = await seal({ meta: { createdAt: "2099-10-26T12:00:00.000Z", target: B.targetLabel({ emulator: false, projectId: "cmu-scheduler" }) } });
  writeFileSync(join(dir, "real.bin"), real.bytes);
  const r = cli(["--verify", join(dir, "real.bin")], { BACKUP_PASSPHRASE: PASS }, dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /from Cloud Firestore project cmu-scheduler\)/);
  assert.doesNotMatch(r.stdout, /note:/);
});

test("emulatorAnswers: true for a listening port, false for a closed one, at once", async () => {
  const { createServer } = await import("node:net");
  const server = createServer((s) => s.end());
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address();
  assert.equal(await B.emulatorAnswers(`127.0.0.1:${port}`), true);
  await new Promise((ok) => server.close(ok));
  assert.equal(await B.emulatorAnswers(`127.0.0.1:${port}`, { timeoutMs: 2_000 }), false);
  assert.equal(await B.emulatorAnswers("127.0.0.1"), false, "no port");
  assert.equal(await B.emulatorAnswers("not a host:port"), false);
});

test("backup-export --verify: 0 and counts only for a good file, 3 for a wrong passphrase or a changed byte, 2 for a missing file", async () => {
  const dir = tmp();
  const file = join(dir, "good.bin");
  const { bytes } = await seal();
  writeFileSync(file, bytes);
  const ok = cli(["--verify", file], { BACKUP_PASSPHRASE: PASS }, dir);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /ok: the authentication tag checks and the file holds 3 documents in 3 collections, as its header says/);
  assert.match(ok.stdout, /terms\/\*\/runs\/\*\/versions: 1/);
  for (const v of [MARK, "someone@example.edu", "Fall 2099", PASS]) assert.ok(!ok.stdout.includes(v) && !ok.stderr.includes(v), `never ${v}`);
  const wrong = cli(["--verify", file], { BACKUP_PASSPHRASE: "another passphrase, long enough" }, dir);
  assert.equal(wrong.status, 3, wrong.stderr);
  assert.match(wrong.stderr, /passphrase is wrong, or the file was changed/);
  const tampered = Buffer.from(bytes);
  tampered[tampered.length - 20] ^= 0x80;
  writeFileSync(join(dir, "bad.bin"), tampered);
  const bad = cli(["--verify", join(dir, "bad.bin")], { BACKUP_PASSPHRASE: PASS }, dir);
  assert.equal(bad.status, 3);
  const mismatch = await seal({ counts: { terms: 5, "terms/*/runs/*/versions": 1, access: 1 } });
  writeFileSync(join(dir, "mismatch.bin"), mismatch.bytes);
  const counted = cli(["--verify", join(dir, "mismatch.bin")], { BACKUP_PASSPHRASE: PASS }, dir);
  assert.equal(counted.status, 3);
  assert.match(counted.stdout, /PROBLEMS: 2/);
  const missing = cli(["--verify", join(dir, "nope.bin")], { BACKUP_PASSPHRASE: PASS }, dir);
  assert.equal(missing.status, 2);
  const noPass = cli(["--verify", file], {}, dir);
  assert.equal(noPass.status, 2);
  assert.match(noPass.stderr, /no passphrase/);
  assert.equal(readFileSync(file).equals(bytes), true, "--verify never changes the file");
});

test("docs/BACKUP.md says what the script does: its flags, its limits, the default collections and the storage rules (plan T2.6)", () => {
  const doc = readFileSync(join(ROOT, "docs", "BACKUP.md"), "utf8").replace(/\s+/g, " ");
  for (const flag of ["--out", "--verify", "--project cmu-scheduler", "--emulator", "--terms", "--runs head", "--yes", "--collections", "--synced-folder-approved", "BACKUP_PASSPHRASE"]) {
    assert.ok(doc.includes(flag), flag);
    if (flag.startsWith("--") && flag !== "--project cmu-scheduler") assert.ok(B.USAGE.includes(flag.split(" ")[0]), `the script takes ${flag}`);
  }
  assert.ok(doc.includes(`${B.CONFIRM_ABOVE.toLocaleString("en-US")} reads`) && doc.includes(`above ${B.REFUSE_ABOVE.toLocaleString("en-US")}`), "the two limits as the script has them");
  for (const c of B.DEFAULT_COLLECTIONS) assert.ok(doc.includes(`\`${c}\``), `the default set names ${c}`);
  for (const rule of ["encrypted disk", "Keep 4 to 8 copies", "Never in a shared or cloud-synced folder", "without CMU's approval", "at least 12 characters", "no restore yet"]) {
    assert.ok(doc.includes(rule), rule);
  }
  const deployment = readFileSync(join(ROOT, "docs", "DEPLOYMENT.md"), "utf8");
  assert.match(deployment, /\| `scripts\/backup-export\.mjs --out <file>` \|.*\[BACKUP\.md\]\(BACKUP\.md\) \| nothing \(a test proves zero writes\) \|/);
});

test("guard: the backup script reads only (no write call on any database object, no listDocuments), and never takes the passphrase from .env.local", () => {
  const src = readFileSync(SCRIPT, "utf8");
  assert.doesNotMatch(src, /\.(set|update|create|delete)\(|runTransaction|\.batch\(\)|bulkWriter|recursiveDelete|listDocuments/);
  assert.match(src, /loadEnvLocal\(\{ skip: \["AUDIT_HMAC_KEYS", "BACKUP_PASSPHRASE"\] \}\)/);
  assert.match(src, /open\(out, "wx", 0o600\)/, "a new file, readable by its owner only");
  const fmt = readFileSync(join(ROOT, "scripts", "backup-format.mjs"), "utf8");
  assert.doesNotMatch(fmt, /writeFile|console\.|process\.env/, "the format module neither writes nor prints nor reads the environment");
});
