// The pure half of the rules drift check (security T1.6; scripts/verify/rules_drift.mjs does the reading): pick the
// rules source out of a deployed ruleset, normalize both sides, and say whether they match, with a unified diff when
// they don't. No network, no credentials, no file access, so src/lib/rules-drift.test.mjs runs it on fixtures.
//   - Normalizing forgives only what a deploy or an editor changes without meaning to: CRLF vs LF line ends, a byte
//     order mark, whitespace at the end of a line and blank lines at the end of the file. Anything else, indentation
//     and comments included, is a difference: the deployed text should be the reviewed file byte for byte.
//   - A ruleset holds a list of files ({name, content}); the Firebase CLI deploys one, named after firebase.json's
//     "firestore.rules" entry. That name is picked; a ruleset with exactly one file gives that file; anything else is
//     refused rather than guessed (comparing the wrong file would print "match" for the wrong reason).

/** Thrown when the deployed ruleset can't be compared (no source, several files and none named as expected). */
export class CompareError extends Error {}

/** One rules text as compared: LF line ends, no BOM, no trailing whitespace on a line, no trailing blank lines. */
export function normalizeRules(text) {
  return String(text ?? "")
    .replace(/^﻿/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v]+$/, ""))
    .join("\n")
    .replace(/\n+$/, "");
}

/** The rules file of a ruleset resource ({source: {files: [{name, content}]}}): the one named `expected` (the path
 *  firebase.json deploys, or its last segment), else the only file. Returns {name, content}. */
export function pickRulesetSource(ruleset, expected = "firestore.rules") {
  const files = Array.isArray(ruleset?.source?.files) ? ruleset.source.files.filter((f) => f && typeof f.content === "string") : [];
  if (!files.length) throw new CompareError("the deployed ruleset has no source file to compare.");
  const base = (p) => String(p ?? "").split(/[\\/]/).pop();
  const named = files.filter((f) => f.name === expected || base(f.name) === base(expected));
  if (named.length === 1) return { name: String(named[0].name), content: named[0].content };
  if (files.length === 1 && !named.length) return { name: String(files[0].name ?? ""), content: files[0].content };
  throw new CompareError(`the deployed ruleset has ${files.length} files and ${named.length ? "more than one" : "none"} named ${expected}; compare them by hand.`);
}

/** Line operations from a to b: {op: " " | "-" | "+", text}. Longest common subsequence after trimming the common
 *  head and tail; a middle too big for the table (over 4M cells, far beyond any rules file) becomes "all of a's
 *  middle removed, all of b's added": still a correct diff, only not the shortest. */
export function diffLines(a, b) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  const ops = a.slice(0, pre).map((text) => ({ op: " ", text }));
  const n = am.length;
  const m = bm.length;
  if ((n + 1) * (m + 1) > 4_000_000) {
    for (const text of am) ops.push({ op: "-", text });
    for (const text of bm) ops.push({ op: "+", text });
  } else {
    // lcs[i][j] = the LCS length of am[i..] and bm[j..]
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = am[i] === bm[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (am[i] === bm[j]) {
        ops.push({ op: " ", text: am[i] });
        i++;
        j++;
      } else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) ops.push({ op: "-", text: am[i++] });
      else ops.push({ op: "+", text: bm[j++] });
    }
    while (i < n) ops.push({ op: "-", text: am[i++] });
    while (j < m) ops.push({ op: "+", text: bm[j++] });
  }
  for (const text of a.slice(a.length - suf)) ops.push({ op: " ", text });
  return ops;
}

/** A unified diff (the `diff -u` format) of two texts, `context` lines around each change; "" when they are equal. */
export function unifiedDiff(aText, bText, { fromLabel = "a", toLabel = "b", context = 3 } = {}) {
  const lines = (t) => (t === "" ? [] : t.split("\n"));
  const ops = diffLines(lines(aText), lines(bText));
  const changed = ops.map((o, k) => (o.op === " " ? -1 : k)).filter((k) => k >= 0);
  if (!changed.length) return "";
  // a line number in a and in b before each op (1-based for the header)
  const aAt = [];
  const bAt = [];
  let ai = 0;
  let bi = 0;
  for (const o of ops) {
    aAt.push(ai);
    bAt.push(bi);
    if (o.op !== "+") ai++;
    if (o.op !== "-") bi++;
  }
  aAt.push(ai);
  bAt.push(bi);
  // hunks: runs of changes no more than 2 × context unchanged lines apart
  const hunks = [];
  let start = changed[0];
  let end = changed[0];
  for (const k of changed.slice(1)) {
    if (k - end - 1 <= 2 * context) end = k;
    else {
      hunks.push([start, end]);
      start = end = k;
    }
  }
  hunks.push([start, end]);
  const out = [`--- ${fromLabel}`, `+++ ${toLabel}`];
  for (const [s, e] of hunks) {
    const from = Math.max(0, s - context);
    const to = Math.min(ops.length - 1, e + context);
    const slice = ops.slice(from, to + 1);
    const aLen = slice.filter((o) => o.op !== "+").length;
    const bLen = slice.filter((o) => o.op !== "-").length;
    const aStart = aLen ? aAt[from] + 1 : aAt[from];
    const bStart = bLen ? bAt[from] + 1 : bAt[from];
    out.push(`@@ -${aStart},${aLen} +${bStart},${bLen} @@`);
    for (const o of slice) out.push(`${o.op}${o.text}`);
  }
  return `${out.join("\n")}\n`;
}

/** Compare the deployed rules with the repo's: {match, lines (the repo file's, normalized), diff ("" on a match)}. */
export function compareRules(deployedText, repoText, { deployedLabel = "deployed", repoLabel = "firestore.rules" } = {}) {
  const deployed = normalizeRules(deployedText);
  const repo = normalizeRules(repoText);
  const lines = repo === "" ? 0 : repo.split("\n").length;
  if (deployed === repo) return { match: true, lines, diff: "" };
  return { match: false, lines, diff: unifiedDiff(deployed, repo, { fromLabel: deployedLabel, toLabel: repoLabel }) };
}
