import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (err) {
      if (/^\.\.?\//.test(spec)) return next(`${spec}.ts`, ctx);
      throw err;
    }
  },
});

const storage = (mem) => ({
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => void mem.set(k, String(v)),
  removeItem: (k) => void mem.delete(k),
  clear: () => mem.clear(),
  get length() {
    return mem.size;
  },
  key: (i) => [...mem.keys()][i] ?? null,
});
const mem = new Map(); // this tab (sessionStorage)
const device = new Map(); // the device (localStorage): only what older builds left there
globalThis.sessionStorage = storage(mem);
globalThis.localStorage = storage(device);
const keysOf = (m) => [...m.keys()].filter((k) => k.startsWith("heinz.termSecret"));

const {
  rememberTermSecret,
  readTermSecret,
  secretForTerm,
  adoptedLegacySecret,
  clearTermSecrets,
  termSecretVerifier,
  secretMatchesVerifier,
  termSecretLocked,
  lockedSecretStatus,
  lockedSecretNotice,
  adoptLegacyCopies,
} = await import("./term-secret.ts");

test("term secret is kept in this tab per term, never on the device", () => {
  mem.clear();
  device.clear();
  rememberTermSecret("termA", "alpha-secret-123456");
  assert.equal(readTermSecret("termA"), "alpha-secret-123456");
  assert.equal(readTermSecret("termB"), "");
  assert.equal(secretForTerm("termA"), "alpha-secret-123456");
  assert.deepEqual(keysOf(mem), ["heinz.termSecret.v1.termA"]);
  assert.deepEqual(keysOf(device), []);
});

// 2026-10-31 (round 2 H): an older build's device copy was once copied into whichever tab read it and never removed;
// it is now used only once it matches a term of the account's own, and only then taken into that account's record
// (round 2 H review: it was once taken on the first read, whatever the term; legacy-copies.test.mjs)
test("a secret an older build left in localStorage is never used unverified: the account takes it only once it matches", async () => {
  mem.clear();
  device.clear();
  clearTermSecrets();
  device.set("heinz.termSecret.v1.termA", "legacy-secret-0123456789");
  assert.equal(readTermSecret("termA"), "", "no account in this tab: not read");
  assert.deepEqual(keysOf(device), ["heinz.termSecret.v1.termA"]);
  mem.set("uid", "uA");
  assert.equal(readTermSecret("termA"), "", "never copied into the tab before it is checked");
  assert.deepEqual(keysOf(device), ["heinz.termSecret.v1.termA"], "reading moves nothing");
  assert.equal(device.get("heinz.legacyCopies.v1.uA"), undefined);
  assert.equal(await adoptLegacyCopies({ id: "termA", secretVerifier: await termSecretVerifier("another-secret-000000") }), "unverified");
  assert.equal(readTermSecret("termA"), "");
  assert.deepEqual(keysOf(device), ["heinz.termSecret.v1.termA"], "a copy that does not match stays shared");
  assert.equal(await adoptLegacyCopies({ id: "termA", secretVerifier: await termSecretVerifier("legacy-secret-0123456789") }), "adopted");
  assert.equal(readTermSecret("termA"), "legacy-secret-0123456789");
  assert.equal(adoptedLegacySecret("termA"), true);
  assert.deepEqual(keysOf(device), [], "out of the shared key once it matched");
  assert.equal(device.get("heinz.legacyCopies.v1.uA"), JSON.stringify({ secret: { termA: "legacy-secret-0123456789" }, ids: {} }));
  rememberTermSecret("termA", "typed-anew-in-this-tab");
  assert.equal(adoptedLegacySecret("termA"), false, "a secret typed in the tab is the person's own");
  assert.equal(device.get("heinz.legacyCopies.v1.uA"), JSON.stringify({ secret: { termA: "legacy-secret-0123456789" }, ids: {} }), "a new secret is written to the tab only");
  mem.delete("uid");
});

test("an in-hand draft secret wins over the remembered one", () => {
  mem.clear();
  rememberTermSecret("termA", "older-remembered-secret");
  assert.equal(secretForTerm("termA", "typed-in-this-tab"), "typed-in-this-tab");
});

test("clearTermSecrets wipes the tab's secrets and notes only; the device is left alone", () => {
  mem.clear();
  device.clear();
  rememberTermSecret("termA", "keep-me-in-tab-0123");
  mem.set("heinz.termSecretAck.v1.termA", "pending");
  device.set("heinz.termSecret.v1.termB", "left-by-an-older-build");
  device.set("other.key", "stays");
  clearTermSecrets();
  assert.equal(readTermSecret("termA"), "");
  assert.deepEqual(keysOf(mem), []);
  assert.deepEqual([...device.keys()], ["heinz.termSecret.v1.termB", "other.key"]);
  // 2026-10-31 (round 2 H): it is no longer handed to the next account in this tab (legacy-copies.test.mjs)
  assert.equal(readTermSecret("termB"), "", "not adopted by whoever reads next");
});

test("verifier is a 64-hex HMAC and rejects a different secret", async () => {
  const v = await termSecretVerifier("alpha-secret-123456");
  assert.match(v, /^[0-9a-f]{64}$/);
  assert.equal(await secretMatchesVerifier("alpha-secret-123456", v), true);
  assert.equal(await secretMatchesVerifier("a-different-secret-99", v), false);
  assert.equal(await secretMatchesVerifier("", v), false);
});

test("a remembered matching secret is confirmed, not 'enter the original'", () => {
  assert.equal(lockedSecretStatus("remembered-secret-16", true, 16), "saved");
  assert.equal(lockedSecretNotice("saved"), "Using this term's saved secret ✓");
  assert.equal(lockedSecretStatus("remembered-secret-16", null, 16), "checking");
  assert.equal(lockedSecretStatus("", null, 16), "enter");
  assert.equal(lockedSecretStatus("wrong-secret-000000", false, 16), "mismatch");
  assert.match(lockedSecretNotice("enter"), /Enter the original secret/);
  // the two states that disable Export's School master button
  assert.equal(lockedSecretStatus("", null, 16), "enter");
  assert.equal(lockedSecretStatus("x".repeat(16), false, 16), "mismatch");
});

test("a term with a verifier or dataset never looks unlocked", () => {
  assert.equal(termSecretLocked({ dataMode: "anonymized", latestDatasetId: "d1" }), true);
  assert.equal(termSecretLocked({ dataMode: "anonymized", secretVerifier: "ab" }), true);
  assert.equal(termSecretLocked({ dataMode: "anonymized" }), false);
  assert.equal(termSecretLocked({ dataMode: "synthetic", latestDatasetId: "d1" }), false);
});

// 2026-11-02 (SEC-011, Codex review on PR #127): adoption awaits WebCrypto; an account change meanwhile must not hand
// the first account's secret, custody record or ID map to the second
test("an account change while an older build's copy is being checked: nothing reaches the new account", async () => {
  mem.clear();
  device.clear();
  device.set("heinz.termSecret.v1.termA", "legacy-secret-0123456789");
  const verifier = await termSecretVerifier("legacy-secret-0123456789");
  mem.set("uid", "uA");
  const pending = adoptLegacyCopies({ id: "termA", secretVerifier: verifier }); // started by account A
  clearTermSecrets(); // sign-out, then account B signs in on the same tab (session.ts bindSession)
  mem.set("uid", "uB");
  assert.equal(await pending, "none");
  assert.equal(readTermSecret("termA"), "", "B's tab never gets A's secret");
  assert.equal(adoptedLegacySecret("termA"), false);
  assert.equal(device.get("heinz.legacyCopies.v1.uB"), undefined, "nothing claimed into B's record");
  assert.equal(device.get("heinz.legacyCopies.v1.uA"), undefined, "nor into A's after A left");
  assert.deepEqual(keysOf(device), ["heinz.termSecret.v1.termA"], "the shared copy stays where it was");
  mem.delete("uid");
});
