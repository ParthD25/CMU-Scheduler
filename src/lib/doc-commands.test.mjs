// node --test src/lib/doc-commands.test.mjs — security T1.8: the Admin SDK script commands the operator docs give can
// be copied and run. Each `node scripts/….mjs` line of a fenced block, and each inline `scripts/….mjs --flag …`, goes
// through that script's own argument parser (a placeholder such as <new file> stands for a value). A command in a
// block must also have the environment the script needs: AUDIT_HMAC_KEYS for the two scripts that verify or sign the
// activity log, and, in the incident runbook and the backup guide (both act on the real project), the empty
// FIRESTORE_EMULATOR_HOST without which .env.local points the script at the local emulator. The runbook once told the
// reader to run `scripts/audit-export.mjs --since <the last export>`, which the script refuses (no --out).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const EXPORT = await import("../../scripts/audit-export.mjs");
const BACKUP = await import("../../scripts/backup-export.mjs");
const RESET = await import("../../scripts/owner-reset.mjs");
const DRIFT = await import("../../scripts/verify/rules_drift.mjs");

/** The scripts with an argument parser. `key`: the command needs AUDIT_HMAC_KEYS; `envLocal`: the script reads
 *  .env.local, so FIRESTORE_EMULATOR_HOST decides which database it reads. */
const SCRIPTS = {
  "scripts/audit-export.mjs": { parse: EXPORT.parseExportArgs, key: true, envLocal: true },
  "scripts/backup-export.mjs": { parse: BACKUP.parseBackupArgs, key: false, envLocal: true },
  "scripts/owner-reset.mjs": { parse: RESET.parseResetArgs, key: true, envLocal: true },
  "scripts/verify/rules_drift.mjs": { parse: DRIFT.parseDriftArgs, key: false, envLocal: false },
};
/** The docs whose commands act on the real project: an incident, the weekly backup. */
const REAL_PROJECT = ["docs/INCIDENT_RESPONSE.md", "docs/BACKUP.md"];
const DOCS = ["docs/INCIDENT_RESPONSE.md", "docs/BACKUP.md", "docs/DEPLOYMENT.md", "docs/HANDOFF.md", "docs/SECURITY.md", "README.md"];
const LOCAL_EMULATOR = "127.0.0.1:8080"; // what .env.example (and so .env.local) sets FIRESTORE_EMULATOR_HOST to
const PLACEHOLDER = "placeholder-value"; // a value every parser accepts where the doc shows <something>

/** A shell line's words as bash splits them: quotes removed, a trailing # comment dropped, and each <placeholder>
 *  one word (in a copied command it is what the reader replaces). */
function shellWords(line) {
  const text = line.replace(/<[^<>\n]+>/g, PLACEHOLDER);
  const words = [];
  let cur = null;
  let quote = null;
  for (const c of text) {
    if (quote) {
      if (c === quote) quote = null;
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      cur ??= "";
    } else if (/\s/.test(c)) {
      if (cur !== null) words.push(cur);
      cur = null;
    } else if (c === "#" && cur === null) break;
    else cur = (cur ?? "") + c;
  }
  if (cur !== null) words.push(cur);
  return words;
}

/** {env, script, args} of a command's words: NAME=value assignments, then node and the script. */
function commandOf(words) {
  const env = {};
  let i = 0;
  for (; i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]); i++) {
    const at = words[i].indexOf("=");
    env[words[i].slice(0, at)] = words[i].slice(at + 1);
  }
  if (words[i] === "node") i++;
  return { env, script: words[i], args: words.slice(i + 1) };
}

/** The fenced code blocks of a markdown text (indented ones too), backslash continuations joined: [[line]]. */
const fencedBlocks = (md) => [...md.matchAll(/^[ \t]*```[^\n]*\n([\s\S]*?)^[ \t]*```/gm)].map((m) => m[1].replace(/\\\n\s*/g, " ").split("\n"));
/** The inline code spans outside fenced blocks that name a script with flags, newlines in them read as spaces. */
const inlineCommands = (md) =>
  [...md.replace(/^[ \t]*```[^\n]*\n[\s\S]*?^[ \t]*```/gm, "").matchAll(/`([^`]+)`/g)].map((m) => m[1].replace(/\s+/g, " ")).filter((s) => /scripts\/[\w/-]+\.mjs --/.test(s));

/** What is wrong with the script commands of one doc: one sentence per problem. */
function problemsOf(rel, md) {
  const problems = [];
  const check = (where, { env, script, args }, inBlock, exported) => {
    const s = SCRIPTS[script];
    if (!s) return;
    try {
      s.parse(args);
    } catch (err) {
      problems.push(`${rel}: ${where}: the script refuses these flags (${err.message.split("\n")[0]})`);
      return;
    }
    if (!inBlock) return;
    if (s.key && !env.AUDIT_HMAC_KEYS && !exported.has("AUDIT_HMAC_KEYS")) problems.push(`${rel}: ${where}: AUDIT_HMAC_KEYS is not set for it`);
    if (s.envLocal && REAL_PROJECT.includes(rel)) {
      // --verify reads a file, not a database; --emulator says the emulator is meant
      const noDatabase = script === "scripts/backup-export.mjs" && (args.includes("--verify") || args.includes("--emulator"));
      if (!noDatabase && env.FIRESTORE_EMULATOR_HOST !== "") problems.push(`${rel}: ${where}: no FIRESTORE_EMULATOR_HOST= in front, so .env.local points it at the emulator`);
    }
    if (script === "scripts/backup-export.mjs" && !args.includes("--verify")) {
      const parsed = s.parse(args);
      const emulatorHost = "FIRESTORE_EMULATOR_HOST" in env ? env.FIRESTORE_EMULATOR_HOST : LOCAL_EMULATOR;
      try {
        BACKUP.backupTarget({ project: parsed.project, emulator: parsed.emulator, emulatorHost });
      } catch (err) {
        problems.push(`${rel}: ${where}: the script refuses this target (${err.message})`);
      }
    }
  };
  for (const block of fencedBlocks(md)) {
    const exported = new Set();
    for (const line of block) {
      if (/\bexport\s+AUDIT_HMAC_KEYS\b/.test(line)) exported.add("AUDIT_HMAC_KEYS");
      if (/\bunset\s+AUDIT_HMAC_KEYS\b/.test(line)) exported.delete("AUDIT_HMAC_KEYS");
      if (/\bnode\s+scripts\//.test(line)) check(`\`${line.trim()}\``, commandOf(shellWords(line)), true, exported);
    }
  }
  for (const span of inlineCommands(md)) {
    const words = shellWords(span);
    const at = words.findIndex((w) => /^scripts\/[\w/-]+\.mjs$/.test(w));
    check(`\`${span}\``, { env: {}, script: words[at], args: words.slice(at + 1) }, false, new Set());
  }
  return problems;
}

test("the command reader splits as bash does and finds the old runbook's mistakes", () => {
  assert.deepEqual(shellWords(`FIRESTORE_EMULATOR_HOST= node scripts/a.mjs --confirm "<owner address>" --to <new owner>   # note`), [
    "FIRESTORE_EMULATOR_HOST=",
    "node",
    "scripts/a.mjs",
    "--confirm",
    PLACEHOLDER,
    "--to",
    PLACEHOLDER,
  ]);
  assert.deepEqual(shellWords(`AUDIT_HMAC_KEYS="$(grep '^AUDIT_HMAC_KEYS=' .env.local | cut -d= -f2-)" node x`)[0], "AUDIT_HMAC_KEYS=$(grep '^AUDIT_HMAC_KEYS=' .env.local | cut -d= -f2-)");
  // the runbook's old lines, and a block without the key or the empty emulator variable
  const old = [
    "look. Take an export",
    "(`scripts/audit-export.mjs --since <the last export>`) early.",
    "```bash",
    "node scripts/audit-export.mjs --out ~/a.jsonl",
    "FIRESTORE_EMULATOR_HOST= node scripts/backup-export.mjs --project cmu-scheduler --emulator --out ~/b.bin",
    "node scripts/backup-export.mjs --project cmu-scheduler --out ~/b.bin",
    "```",
  ].join("\n");
  const found = problemsOf("docs/INCIDENT_RESPONSE.md", old);
  assert.equal(found.length, 6, found.join("\n"));
  assert.match(found.join("\n"), /--since <the last export>`: the script refuses these flags \(--out <file> is required/);
  assert.match(found.join("\n"), /--out ~\/a\.jsonl`: AUDIT_HMAC_KEYS is not set for it/);
  assert.match(found.join("\n"), /--out ~\/a\.jsonl`: no FIRESTORE_EMULATOR_HOST= in front/);
  assert.match(found.join("\n"), /--emulator --out ~\/b\.bin`: the script refuses these flags \(--project names a real project and --emulator/);
  assert.match(found.join("\n"), /--project cmu-scheduler --out ~\/b\.bin`: no FIRESTORE_EMULATOR_HOST= in front/);
  assert.match(found.join("\n"), /--project cmu-scheduler --out ~\/b\.bin`: the script refuses this target \(--project cmu-scheduler names the real project, but FIRESTORE_EMULATOR_HOST is set/);
  // the same direct parse the finding ran
  assert.throws(() => EXPORT.parseExportArgs(["--since", "last-export.jsonl"]), /--out <file> is required/);
});

test("every script command in the operator docs parses with the script's own parser and has the environment it needs", () => {
  const counted = {};
  for (const rel of DOCS) {
    const md = read(rel);
    assert.deepEqual(problemsOf(rel, md), [], rel);
    for (const block of fencedBlocks(md)) for (const line of block) if (/\bnode\s+scripts\//.test(line)) counted[rel] = (counted[rel] ?? 0) + 1;
    counted[rel] = (counted[rel] ?? 0) + inlineCommands(md).length;
  }
  // the runbook and the backup guide do give commands (the checks above saw them)
  assert.ok(counted["docs/INCIDENT_RESPONSE.md"] >= 6, JSON.stringify(counted));
  assert.ok(counted["docs/BACKUP.md"] >= 3, JSON.stringify(counted));
  assert.ok(counted["docs/DEPLOYMENT.md"] >= 5, JSON.stringify(counted));
  // each documented script's --help parses as help
  for (const [script, s] of Object.entries(SCRIPTS)) assert.equal(s.parse(["--help"]).help, true, script);
});

test("the runbook's export section: both commands as the script takes them, and --compare described as what it does", () => {
  const md = read("docs/INCIDENT_RESPONSE.md");
  const block = fencedBlocks(md).find((b) => b.some((l) => l.includes("scripts/audit-export.mjs")));
  assert.ok(block, "a block of export commands");
  const commands = block.filter((l) => /\bnode\s+scripts\//.test(l)).map((l) => commandOf(shellWords(l)));
  const flags = commands.map((c) => EXPORT.parseExportArgs(c.args));
  assert.ok(flags.some((f) => f.out && f.since) && flags.some((f) => f.out && f.compare), "one --since and one --compare, each with --out");
  for (const c of commands) assert.equal(c.env.FIRESTORE_EMULATOR_HOST, "", "the real project");
  assert.match(block.join("\n"), /read -rs AUDIT_HMAC_KEYS && export AUDIT_HMAC_KEYS/);
  const text = md.replace(/\s+/g, " ");
  assert.doesNotMatch(text, /to see which entries changed/, "--compare checks one entry of the earlier export; it does not list what changed");
  // the first rewritten entry: compared with the last full export plus the --since files after it (one --since file
  // alone would point at its own first entry)
  assert.match(text, /compare the new file entry by entry with the last \*full\* export plus every `--since` file taken after it/);
  assert.match(text, /compare it entry by entry with the last full export and the `--since` files after it/);
  assert.doesNotMatch(text, /compare the two files entry by entry/);
  assert.match(text, /Exit status 0 verified, 3 problems found, 2 refused \(no `--out`, no key, an existing file\), 1 failed\./);
  assert.ok(EXPORT.USAGE.includes("Exit status: 0 verified, 3 problems found, 2 refused (usage, missing key, existing file), 1 failed."), "as the script says");
});
