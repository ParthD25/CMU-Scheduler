// node --test src/lib/legacy-copies.test.mjs — round 2 H (2026-10-31): the term secrets and original-ID maps an older
// build left in localStorage, shared by every account in the browser (legacy-copies.ts, term-secret.ts,
// original-ids.ts): a secret is adopted into the tab only for a term in the account's own list and only when it matches
// that term's verifier, a map only for the entries that secret hashes to, and only then does the account take them
// into its own record (2026-10-31 review: custody was once taken on the first read, of every term's copies); the record
// goes once the person confirms saving the secret, or at once when the tab already held it; what cannot be verified
// stays shared, listed to the accounts that can open its term, never adopted. Sign-out, an account switch, an account
// that cannot open a term, several tabs, blocked storage and a migration cut off half way.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

/** A Storage over a Map; `fail` names the methods that throw (storage blocked or full). */
const storage = (mem, fail = new Set()) => {
  const guard = (name) => {
    if (fail.has(name)) throw Object.assign(new Error("SecurityError"), { name: "SecurityError" });
  };
  return {
    getItem: (k) => (guard("getItem"), mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => (guard("setItem"), void mem.set(k, String(v))),
    removeItem: (k) => (guard("removeItem"), void mem.delete(k)),
    clear: () => mem.clear(),
    get length() {
      guard("length");
      return mem.size;
    },
    key: (i) => [...mem.keys()][i] ?? null,
  };
};
const device = new Map(); // localStorage: one per browser
const tab1 = new Map(); // sessionStorage: one per tab
const tab2 = new Map();
const inTab = (mem, fail) => {
  globalThis.sessionStorage = storage(mem, fail);
};
const deviceFails = (fail) => {
  globalThis.localStorage = storage(device, fail);
};
inTab(tab1);
deviceFails();

const { bindSession } = await import("./session.ts");
const T = await import("./term-secret.ts");
const L = await import("./legacy-copies.ts");
const { originalIdOf } = await import("./original-ids.ts");
const { pseudonymizer } = await import("../app/(app)/upload/csv.ts");

const S = "synthetic-legacy-secret-0123456789"; // termA's secret (synthetic)
const OTHER = "a-different-secret-9876543210";
const V = await T.termSecretVerifier(S);
const hash = await pseudonymizer(S);
const P1 = await hash("alovelace");
const P2 = await hash("ghopper");
const MAP = JSON.stringify({ [P1]: "alovelace", [P2]: "ghopper", s0000001: "zzforeign" }); // the last is not S's
const termA = { id: "termA", secretVerifier: V };

/** A browser an older build used: termA's secret and map, termB's secret (another term's), and an unrelated key. */
function olderBuildDevice() {
  for (const m of [device, tab1, tab2]) m.clear();
  inTab(tab1);
  deviceFails();
  device.set("heinz.termSecret.v1.termA", S);
  device.set("heinz.originalIds.v1.termA", MAP);
  device.set("heinz.termSecret.v1.termB", OTHER);
  device.set("other.key", "stays");
}
const BOTH = ["termA", "termB"]; // account A's term list in most tests
const sharedCopy = (kind, termId, value) => ({ kind, termId, value, shared: true });
const mineCopy = (kind, termId, value) => ({ kind, termId, value, shared: false });
const record = (uid) => (device.has(`heinz.legacyCopies.v1.${uid}`) ? JSON.parse(device.get(`heinz.legacyCopies.v1.${uid}`)) : null);
const shared = () => [...device.keys()].filter((k) => k.startsWith("heinz.termSecret.v1.") || k.startsWith("heinz.originalIds.v1."));

test("legacy migration: reading moves nothing; a secret is adopted, and taken into the account's record, only once it matches a term of its own", async () => {
  olderBuildDevice();
  // no one signed in in this tab: nothing is read or moved
  assert.equal(T.readTermSecret("termA"), "");
  assert.deepEqual(shared().length, 3);
  bindSession("uA");
  assert.equal(T.readTermSecret("termA"), "", "never used before it is checked against the term");
  assert.equal(originalIdOf("termA", P1), null);
  assert.equal(shared().length, 3, "reading takes nothing");
  assert.equal(record("uA"), null);
  assert.deepEqual(L.legacyCopies(["termA"]), [sharedCopy("secret", "termA", S), sharedCopy("ids", "termA", MAP)], "only the terms named");
  assert.equal(device.get("other.key"), "stays");

  assert.equal(await T.adoptLegacyCopies(termA), "adopted");
  assert.equal(T.readTermSecret("termA"), S);
  assert.equal(T.adoptedLegacySecret("termA"), true);
  assert.deepEqual([originalIdOf("termA", P1), originalIdOf("termA", P2), originalIdOf("termA", "s0000001")], ["alovelace", "ghopper", null], "only the entries S hashes to");
  assert.deepEqual(record("uA"), { secret: { termA: S }, ids: { termA: MAP } }, "verified: termA's copies are A's, kept until the person confirms saving it");
  assert.deepEqual(shared(), ["heinz.termSecret.v1.termB"], "termB's copy is not A's to take");

  // termB's copy does not match termB's verifier; a term with no verifier cannot be checked: neither is adopted or taken
  assert.equal(await T.adoptLegacyCopies({ id: "termB", secretVerifier: V }), "unverified");
  assert.equal(await T.adoptLegacyCopies({ id: "termB" }), "unverified");
  assert.equal(T.readTermSecret("termB"), "");
  assert.equal(T.adoptedLegacySecret("termB"), false);
  assert.deepEqual(record("uA"), { secret: { termA: S }, ids: { termA: MAP } });
  assert.deepEqual(L.legacyCopies(BOTH), [mineCopy("secret", "termA", S), mineCopy("ids", "termA", MAP), sharedCopy("secret", "termB", OTHER)]);

  // "I've saved it": termA's secret leaves the device, and so do the map entries it verified
  assert.equal(await T.acknowledgeLegacySecret({ id: "termB", secretVerifier: V }), false, "nothing adopted for termB");
  assert.equal(await T.acknowledgeLegacySecret(termA), true);
  assert.deepEqual(record("uA"), { secret: {}, ids: { termA: JSON.stringify({ s0000001: "zzforeign" }) } });
  assert.equal(T.readTermSecret("termA"), S, "still in use in this tab");
  assert.equal(T.adoptedLegacySecret("termA"), false);
  assert.equal(originalIdOf("termA", P1), "alovelace");
  // the rest is the person's to discard; a shared copy another tab has since rewritten is not the one listed: it stays
  L.discardLegacyCopy(sharedCopy("secret", "termB", "not-the-value-there"));
  assert.equal(device.get("heinz.termSecret.v1.termB"), OTHER);
  L.discardLegacyCopy(sharedCopy("secret", "termB", OTHER));
  L.discardLegacyCopy(mineCopy("ids", "termA", JSON.stringify({ s0000001: "zzforeign" })));
  assert.equal(record("uA"), null, "nothing of the older build is left on the device");
  assert.deepEqual([...device.keys()], ["other.key"]);
  bindSession(null);
});

test("an account that cannot open a term never takes, sees or blocks its copies; the account that can open it adopts them", async () => {
  // the review's case (2026-10-31): termB's secret and map on a device; account A's term list has only termA
  for (const m of [device, tab1, tab2]) m.clear();
  inTab(tab1);
  deviceFails();
  const SB = "synthetic-termB-secret-0123456789";
  const VB = await T.termSecretVerifier(SB);
  const PB = await (await pseudonymizer(SB))("zzsynth");
  const MAPB = JSON.stringify({ [PB]: "zzsynth" });
  device.set("heinz.termSecret.v1.termB", SB);
  device.set("heinz.originalIds.v1.termB", MAPB);
  bindSession("uA");
  // A opens Review and Results for its own term (original-ids.ts load, term-secret.ts readTermSecret), and Export
  assert.equal(originalIdOf("termA", "x"), null);
  assert.equal(T.readTermSecret("termA"), "");
  assert.equal(await T.adoptLegacyCopies(termA), "none");
  assert.deepEqual(L.legacyCopies(["termA"]), [], "LegacyCopiesNotice lists nothing of termB to A");
  assert.equal(record("uA"), null, "A's record never holds termB's secret");
  assert.deepEqual([device.get("heinz.termSecret.v1.termB"), device.get("heinz.originalIds.v1.termB")], [SB, MAPB], "untouched");
  // B, which can open termB and holds its verifier, signs in in another tab of the same browser
  inTab(tab2);
  bindSession("uB");
  assert.deepEqual(L.legacyCopies(["termB"]), [sharedCopy("secret", "termB", SB), sharedCopy("ids", "termB", MAPB)]);
  assert.equal(await T.adoptLegacyCopies({ id: "termB", secretVerifier: VB }), "adopted");
  assert.equal(T.readTermSecret("termB"), SB);
  assert.equal(originalIdOf("termB", PB), "zzsynth");
  assert.deepEqual(record("uB"), { secret: { termB: SB }, ids: { termB: MAPB } });
  assert.deepEqual(shared(), [], "out of the shared keys, now B's");
  // back in A's tab: still nothing of termB, and A cannot reach B's record
  inTab(tab1);
  assert.deepEqual(L.legacyCopies(["termA"]), []);
  assert.equal(record("uA"), null);
  assert.equal(T.readTermSecret("termB"), "");
  inTab(tab2);
  bindSession(null);
  inTab(tab1);
  bindSession(null);
});

test("a verified secret this tab already held (typed in, not adopted): the device copies go at once", async () => {
  olderBuildDevice();
  bindSession("uA");
  T.rememberTermSecret("termA", S);
  assert.equal(await T.adoptLegacyCopies(termA), "removed", "the secret is gone from the device; the map's foreign entry stays listed");
  assert.deepEqual(record("uA"), { secret: {}, ids: { termA: JSON.stringify({ s0000001: "zzforeign" }) } });
  assert.deepEqual(shared(), ["heinz.termSecret.v1.termB"]);
  assert.equal(T.adoptedLegacySecret("termA"), false, "nothing waits for a confirmation");
  assert.equal(originalIdOf("termA", P2), "ghopper");
  // a typed secret that does not match: the older build's copy is adopted in its place (it is the term's)
  olderBuildDevice();
  bindSession("uA");
  T.rememberTermSecret("termA", "typo-secret-0000000000");
  assert.equal(await T.adoptLegacyCopies(termA), "adopted");
  assert.equal(T.readTermSecret("termA"), S);
  // retyping the secret makes it the person's own again: no "saved?" note
  T.rememberTermSecret("termA", "typed-anew-in-this-tab");
  assert.equal(T.adoptedLegacySecret("termA"), false);
  bindSession(null);
});

test("a verified secret in the tab and a shared copy that does not match: the map is checked and taken, the other secret stays shared", async () => {
  olderBuildDevice();
  device.set("heinz.termSecret.v1.termA", OTHER);
  bindSession("uA");
  T.rememberTermSecret("termA", S);
  assert.equal(await T.adoptLegacyCopies(termA), "unverified");
  assert.equal(T.readTermSecret("termA"), S, "the tab keeps the secret that matches");
  assert.equal(device.get("heinz.termSecret.v1.termA"), OTHER, "never taken: it did not verify");
  assert.deepEqual(record("uA"), { secret: {}, ids: { termA: JSON.stringify({ s0000001: "zzforeign" }) } });
  assert.deepEqual(L.legacyCopies(["termA"]), [mineCopy("ids", "termA", JSON.stringify({ s0000001: "zzforeign" })), sharedCopy("secret", "termA", OTHER)]);
  bindSession(null);
});

test("logout: sign-out sweeps the tab; the account's record stays, the only copy, and nobody signed out reads it", async () => {
  olderBuildDevice();
  bindSession("uA");
  assert.equal(await T.adoptLegacyCopies(termA), "adopted");
  bindSession(null);
  assert.deepEqual([...tab1.keys()].filter((k) => k.startsWith("heinz.")), [], "this tab's secret, notes and map are gone");
  assert.equal(T.readTermSecret("termA"), "");
  assert.equal(originalIdOf("termA", P1), null);
  assert.deepEqual(L.legacyCopies(BOTH), [], "signed out: nothing listed");
  assert.equal(await T.adoptLegacyCopies(termA), "none");
  assert.deepEqual(shared(), ["heinz.termSecret.v1.termB"]);
  assert.deepEqual(record("uA"), { secret: { termA: S }, ids: { termA: MAP } }, "never swept: it may be the only copy");
  // A signs in again: the same copies are A's to adopt
  bindSession("uA");
  assert.equal(await T.adoptLegacyCopies(termA), "adopted");
  assert.equal(T.readTermSecret("termA"), S);
  bindSession(null);
});

test("account switch A → B: B never sees what A verified, even for a term B can open with the right verifier", async () => {
  olderBuildDevice();
  bindSession("uA");
  assert.equal(await T.adoptLegacyCopies(termA), "adopted");
  bindSession("uB"); // another account in the same tab
  assert.equal(T.readTermSecret("termA"), "");
  assert.equal(originalIdOf("termA", P1), null);
  assert.equal(await T.adoptLegacyCopies(termA), "none");
  assert.equal(T.readTermSecret("termA"), "");
  assert.deepEqual(L.legacyCopies(["termA"]), []);
  assert.equal(await T.acknowledgeLegacySecret(termA), false);
  assert.equal(record("uB"), null);
  assert.deepEqual(record("uA"), { secret: { termA: S }, ids: { termA: MAP } }, "A's record untouched by B");
  // B's discard reaches only B's own record
  L.forgetLegacyCopy("secret", "termA");
  assert.equal(record("uA").secret.termA, S);
  bindSession(null);
});

test("several tabs: each adopts on its own, one confirming removes the device copy, the other keeps working and can confirm too", async () => {
  olderBuildDevice();
  inTab(tab1);
  bindSession("uA");
  assert.equal(await T.adoptLegacyCopies(termA), "adopted");
  inTab(tab2);
  bindSession("uA"); // a second tab of the same account (fresh sessionStorage)
  assert.equal(T.readTermSecret("termA"), "", "each tab has its own copy");
  assert.equal(await T.adoptLegacyCopies(termA), "adopted");
  inTab(tab1);
  assert.equal(await T.acknowledgeLegacySecret(termA), true);
  assert.equal(record("uA").secret.termA, undefined);
  inTab(tab2);
  assert.equal(T.readTermSecret("termA"), S, "the other tab keeps its copy");
  assert.equal(T.adoptedLegacySecret("termA"), true);
  assert.equal(await T.acknowledgeLegacySecret(termA), true, "and can confirm with nothing left to remove");
  assert.equal(T.adoptedLegacySecret("termA"), false);
  // an older build still open in a third tab writes termA's shared key again with another value: it does not match,
  // so it is never taken or adopted, and never lost (it stays shared, listed)
  device.set("heinz.termSecret.v1.termA", "written-later-by-an-old-tab");
  assert.equal(await T.adoptLegacyCopies(termA), "unverified");
  assert.equal(T.readTermSecret("termA"), S);
  assert.equal(device.get("heinz.termSecret.v1.termA"), "written-later-by-an-old-tab");
  assert.equal(record("uA").secret.termA, undefined);
  assert.ok(L.legacyCopies(["termA"]).some((c) => c.shared && c.kind === "secret" && c.value === "written-later-by-an-old-tab"));
  inTab(tab1);
  bindSession(null);
  inTab(tab2);
  bindSession(null);
});

test("blocked storage: nothing is moved or removed, and nothing throws", async () => {
  olderBuildDevice();
  bindSession("uA");
  // localStorage blocked outright (private mode, site data off)
  const before = [...device.entries()];
  deviceFails(new Set(["getItem", "setItem", "removeItem", "length"]));
  assert.equal(T.readTermSecret("termA"), "");
  assert.equal(originalIdOf("termA", P1), null);
  assert.deepEqual(L.legacyCopies(BOTH), []);
  assert.equal(await T.adoptLegacyCopies(termA), "none");
  // localStorage full: the secret verifies and is used in this tab, but the record cannot be written, so the shared
  // keys stay (the next adoption tries again)
  deviceFails(new Set(["setItem"]));
  assert.equal(await T.adoptLegacyCopies(termA), "adopted");
  assert.equal(T.readTermSecret("termA"), S);
  assert.deepEqual([...device.entries()], before, "the device as it was");
  // sessionStorage full: the tab cannot hold the secret, so nothing is adopted and nothing is taken
  deviceFails();
  tab1.clear();
  tab1.set("uid", "uA");
  inTab(tab1, new Set(["setItem"]));
  assert.equal(await T.adoptLegacyCopies(termA), "unverified");
  assert.equal(T.adoptedLegacySecret("termA"), false);
  assert.deepEqual([...device.entries()], before);
  inTab(tab1);
  bindSession(null);
});

test("a migration cut off half way: both copies are left, the next adoption finishes it; an unreadable record is never overwritten", async () => {
  olderBuildDevice();
  bindSession("uA");
  // the record is written, then the page dies before the shared keys go (removeItem throws)
  deviceFails(new Set(["removeItem"]));
  assert.equal(await T.adoptLegacyCopies(termA), "adopted");
  assert.deepEqual(record("uA"), { secret: { termA: S }, ids: { termA: MAP } });
  assert.equal(shared().length, 3, "the shared keys are still there");
  deviceFails();
  assert.equal(await T.adoptLegacyCopies(termA), "adopted", "still waiting for the person's confirmation");
  assert.deepEqual(shared(), ["heinz.termSecret.v1.termB"], "finished on the next adoption");
  assert.deepEqual(record("uA"), { secret: { termA: S }, ids: { termA: MAP } }, "nothing doubled or lost");
  bindSession(null);
  // a record that cannot be parsed is left as it is, and the shared copies stay shared rather than overwrite it
  olderBuildDevice();
  device.set("heinz.legacyCopies.v1.uA", "{not json");
  bindSession("uA");
  assert.equal(await T.adoptLegacyCopies(termA), "adopted", "the shared copy still verifies and is used in this tab");
  assert.equal(device.get("heinz.legacyCopies.v1.uA"), "{not json");
  assert.equal(shared().length, 3);
  bindSession(null);
});
