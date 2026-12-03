// Test helper (node:test only; not a *.test.mjs file, so the test glob never runs it on its own). The chain as the
// in-memory store holds it (round 6 §3): the entries in order, the head, a full verification (seq contiguous, links,
// HMACs, head), the newest entries after a call, write-fault injection, and a reads/writes meter for the report.
import assert from "node:assert/strict";
import "./ts-resolve.mjs";

const { entryHash, GENESIS_HASH, HEAD_DOC, parseChainKeys } = await import("./audit-chain.ts");

/** Every entry, by sequence. */
export const chain = (env) => env.db.list("audit_chain").sort((a, b) => a.seq - b.seq);
export const head = (env) => env.db.read(HEAD_DOC) ?? { seq: 0, hash: GENESIS_HASH };
export const seqOf = (env) => head(env).seq;

/** seq contiguous from 1, every prevHash links, every HMAC recomputes with the signing keys, and the head names the
 *  last entry: the whole chain as the owner's integrity check would walk it. */
export function assertChainOk(env, what = "the chain") {
  const keys = parseChainKeys(process.env.AUDIT_HMAC_KEYS);
  const entries = chain(env);
  let prevHash = GENESIS_HASH;
  entries.forEach((e, i) => {
    assert.equal(e.seq, i + 1, `${what}: seq ${e.seq} at position ${i + 1}`);
    assert.equal(e.id, String(e.seq).padStart(12, "0"), `${what}: doc id is the zero-padded seq`);
    assert.equal(e.prevHash, prevHash, `${what}: entry ${e.seq} links to the one before`);
    const entry = { ...e };
    delete entry.id; // the doc id is not part of the hashed entry
    assert.equal(entryHash(entry, keys.all.get(e.keyId)), e.hash, `${what}: entry ${e.seq} verifies`);
    prevHash = e.hash;
  });
  const h = head(env);
  assert.equal(h.seq, entries.length, `${what}: the head's seq is the last entry`);
  assert.equal(h.hash, prevHash, `${what}: the head's hash is the last entry's`);
  return entries;
}

/** The entries written after `since` (a seq), oldest first. */
export const entriesAfter = (env, since) => chain(env).filter((e) => e.seq > since);

/** The chain's actor for an address as the in-memory token checker spells it. */
export const actorFor = (email, role, extra = {}) => ({ email, uid: `uid-${email}`, role, kind: "user", ...extra });

/** Make every write to a path `where(path)` is true throw `err` (a Firestore error shape); the commit it belongs to
 *  then lands nothing (test-firestore's _commit is all or nothing). Returns the restore function. */
export function failWrites(env, where, err = Object.assign(new Error("RESOURCE_EXHAUSTED"), { code: 8 })) {
  const original = env.db._write;
  env.db._write = function (path, ...rest) {
    if (where(path)) throw err;
    return original.call(this, path, ...rest);
  };
  return () => {
    env.db._write = original;
  };
}

/** Record which paths a call writes (the business docs vs the logs) with the reads/writes deltas. */
export async function meter(env, fn) {
  const written = [];
  const original = env.db._write;
  const reads = env.db.reads;
  const writes = env.db.writes;
  env.db._write = function (path, ...rest) {
    written.push(path);
    return original.call(this, path, ...rest);
  };
  try {
    const result = await fn();
    return { result, reads: env.db.reads - reads, writes: env.db.writes - writes, written };
  } finally {
    env.db._write = original;
  }
}

/** A snapshot of every doc (path → JSON), to prove nothing changed. */
export const snapshot = (env) => new Map([...env.db.docs].map(([p, d]) => [p, JSON.stringify(d)]));
export function assertUnchanged(before, env, what, except = () => false) {
  const after = snapshot(env);
  for (const [p, v] of before) if (!except(p)) assert.equal(after.get(p), v, `${what}: ${p} changed`);
  for (const p of after.keys()) if (!before.has(p) && !except(p)) assert.fail(`${what}: ${p} was written`);
}
