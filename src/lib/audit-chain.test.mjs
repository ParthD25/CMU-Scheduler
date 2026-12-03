// node --test src/lib/audit-chain.test.mjs — the chain's own tests (round 6 §3.3, §3.5, §3.7, §3.9, §9.21–25): canonical
// JSON and the HMAC vectors shared with the Python twin (tests/fixtures/audit_vectors.json, verified here and by
// pytest), what appendAudit costs and when it may be called inside a transaction, every verify case (an edited field,
// a deleted entry, a swapped order, a forged tail with and without the key, a rotated key, a stale head, the 2,000-entry
// checkpoint walk), the flood caps and the Eastern day (looped to the caps, writes counted; round 6.1 fix 5), fail
// closed (a missing key, a throwing head write, appendAuditNow's error mapping, Firestore's ABORTED), chainStatus, 20
// parallel appends, a timing baseline, the plain sentences the owner sees, and the signed checkpoint (round 6.1 fix 2:
// its vectors shared with Python, a moved or unsigned checkpoint, the 7-day re-check from the first entry across
// presses, through the real [Check now] route). Everything runs on the in-memory store; the emulator numbers
// (contention, latency) are the live tests'.
//   Regenerating the vectors (only after a deliberate format change, which is a cross-language break):
//   AUDIT_VECTORS_WRITE=1 node --test src/lib/audit-chain.test.mjs
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
let env = installTestFirestore();
const C = await import("./audit-chain.ts");
const { canonicalJson } = await import("./hash.ts");
const { runWithRequestContext } = await import("./request-context.ts");
const { errorResponse, forgetNoAccess, QUOTA_MESSAGE } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { forgetPending } = await import("./owner.ts");
const fx = await import("./advisor-fixture.mjs");
const { assertChainOk, assertUnchanged, failWrites, meter, snapshot } = await import("./chain-test.mjs");
const { ALERT_READS_MAX } = await import("./integrity-alert.ts");

const VECTORS_PATH = new URL("../../tests/fixtures/audit_vectors.json", import.meta.url);
const K1 = "11".repeat(32);
const K2 = "22".repeat(32);
const KEYS1 = C.parseChainKeys(`k1:${K1}`);
const KEYS12 = C.parseChainKeys(`k1:${K1},k2:${K2}`);
const KEYS2 = C.parseChainKeys(`k2:${K2}`);
const NOW = Date.UTC(2026, 9, 22, 15, 4, 5, 678); // 2026-10-22T15:04:05.678Z = 11:04 AM EDT (8:04 AM PDT), Oct 22
const NOW_ISO = "2026-10-22T15:04:05.678Z";
const DAY = 86_400_000;

const ANN = { email: "ann@example.edu", uid: "uid-ann", role: "admin", kind: "user" };
const BOB = { email: "bob@example.edu", uid: "uid-bob", role: "editor", kind: "user" };
const OWNER = { email: "owner@example.edu", uid: "uid-owner", role: "superadmin", kind: "user", owner: true };
const OUTSIDER = { email: "someone@example.com", uid: "uid-someone", role: null, kind: "user" };
// round 10 (F2): the platform operator, as audit-actor.actorOf and the engine's actor_of name it
const OPERATOR = { email: "operator@example.com", uid: "uid-operator", role: "operator", kind: "user", operator: true };
const staff = (i) => ({ email: `staff${i}@example.edu`, uid: `uid-staff${i}`, role: "editor", kind: "user" });
const outsider = (i) => ({ email: `out${i}@example.com`, uid: `uid-out${i}`, role: null, kind: "user" });

function fresh(now = NOW) {
  env = installTestFirestore();
  env.clock.set(now);
  return env;
}
/** appendAudit inside one in-memory transaction, with the k1 key unless `opts.keys` says otherwise. */
const append = (actor, events, opts = {}) => env.db.runTransaction((tx) => C.appendAudit(tx, actor, events, { db: env.db, keys: KEYS1, ...opts }));
const entries = () => env.db.list(C.CHAIN_COLLECTION).sort((a, b) => (a.id < b.id ? -1 : 1));
const head = () => env.db.read(C.HEAD_DOC);
const entryPath = (seq) => `${C.CHAIN_COLLECTION}/${C.seqId(seq)}`;
const seedHead = (over = {}) =>
  env.db.seed(C.HEAD_DOC, { seq: 0, hash: C.GENESIS_HASH, keyId: "k1", day: C.chainDay(env.clock.now()), dayCount: 0, dayActors: {}, deniedToday: 0, ...over });
const chainError = (status, message) => (err) => err instanceof C.ChainError && err.status === status && (message === undefined || err.message === message);
const counts = () => ({ reads: env.db.reads, writes: env.db.writes });
const since = (c) => ({ reads: env.db.reads - c.reads, writes: env.db.writes - c.writes });
/** Run `fn` with console.error silenced (the failures below are deliberate; logError prints their stack frames).
 *  Returns what fn returns and how many errors were logged. */
async function quietly(fn) {
  const real = console.error;
  let logged = 0;
  console.error = () => {
    logged += 1;
  };
  try {
    return { result: await fn(), logged };
  } finally {
    console.error = real;
  }
}
const quotaError = () => Object.assign(new Error("8 RESOURCE_EXHAUSTED: Quota exceeded."), { code: 8 });
const abortedError = () => Object.assign(new Error("10 ABORTED: Too much contention on these documents. Please try again."), { code: 10 });
const DEVICE = {
  id: "0123456789abcdef0123456789abcdef",
  idStatus: "valid",
  ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  browser: "Chrome",
  browserVersion: "130",
  os: "macOS",
  deviceType: "desktop",
};
const NO_DEVICE = { id: null, idStatus: "missing", ua: "", browser: "unknown", browserVersion: "", os: "unknown", deviceType: "other" };
const CTX = {
  ip: "203.0.113.7",
  ipSource: "x-vercel-forwarded-for",
  device: DEVICE,
  requestId: "iad1::abcd-1760000000000-0123456789ab",
  route: "/api/terms/t1/files/schedule.xlsx",
  method: "GET",
  setCookie: null,
};

// ---------- the cross-language vectors ----------
const fakeHash = (label) => createHash("sha256").update(label).digest("hex");
const baseEntry = (over = {}) => ({
  v: 1,
  seq: 42,
  at: "2026-10-22T15:04:05.678Z",
  type: "data.export",
  actor: { ...ANN },
  ip: "203.0.113.7",
  ipSource: "x-vercel-forwarded-for",
  device: { ...DEVICE },
  requestId: "iad1::abcd-1760000000000-0123456789ab",
  route: "/api/terms/t1/files/schedule.xlsx",
  method: "GET",
  target: { termId: "t1", runId: "r1", file: "schedule_Fall_2027_run3.xlsx" },
  details: { op: "export", program: "BIDA" },
  prevHash: fakeHash("the entry before"),
  keyId: "k1",
  ...over,
});

/** Every control character, the JSON escapes, the separators JS and Python both leave alone, and invisible text. */
const CONTROL = Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)).join("") + '\u007f"\\/  ';
const INVISIBLE = "­​﻿‍�";

/** [name, key hex, entry without hash]: synthetic entries covering what the two implementations could disagree on. */
function vectorSpecs() {
  return [
    ["ascii_basic", K1, baseEntry()],
    [
      "genesis",
      K1,
      baseEntry({ seq: 1, type: "owner.bootstrapped", actor: { ...OWNER }, target: { email: "owner@example.edu" }, details: { uid: "uid-owner" }, prevHash: C.GENESIS_HASH, route: "/api/me" }),
    ],
    [
      "unicode_strings",
      K1,
      baseEntry({
        type: "schedule.override",
        target: { termId: "t1", student: "x00000001", program: "MISM" },
        details: {
          note: "café — 中文 — \u{1F600} — Ωmega",
          name: "José Ñandú",
          mixed: "aéb中c\u{1F600}d",
          astral: "\u{1D518}\u{1D52B}\u{1D526} \u{1F469}‍\u{1F4BB} \u{1F1FA}\u{1F1F8}",
          hangul: "한글",
          rtl: "שלום",
        },
      }),
    ],
    [
      "nested_details",
      K1,
      baseEntry({
        type: "access.permissions_changed",
        target: { email: "advisor@example.edu" },
        details: {
          before: { access: "read", download: false, nested: { deeper: { z: 1, a: [1, 2, { b: null }] } } },
          after: { access: "edit", download: true, nested: { deeper: { a: [], z: 0 } } },
        },
      }),
    ],
    [
      "arrays",
      K1,
      baseEntry({
        type: "schedule.batch",
        details: {
          moves: [
            ["x00000001", "95-703", "95-703 A", "95-703 B"],
            ["x00000002", "95-891", null, "95-891 A"],
          ],
          counts: [0, 1, -1, 9007199254740991, -9007199254740991],
          flags: [true, false, null],
          empty: [],
          objects: [{ b: 2, a: 1 }, {}],
        },
      }),
    ],
    ["empty_details", K1, baseEntry({ type: "auth.sign_in", target: {}, details: {}, ip: null, ipSource: "missing", device: { ...NO_DEVICE }, route: "/api/me", requestId: "s-0123456789ab" })],
    ["control_chars", K1, baseEntry({ details: { text: `tab\tnewline\nreturn\r${CONTROL}`, invisible: INVISIBLE, emptyString: "" } })],
    ["long_string", K1, baseEntry({ type: "request.created", details: { reason: "The schedule was exported for the advisors' meeting. ".repeat(100) } })],
    ["rotated_key", K2, baseEntry({ seq: 43, keyId: "k2", prevHash: fakeHash("the last k1 entry") })],
    [
      "owner_actor_flag",
      K1,
      baseEntry({
        type: "settings.email",
        actor: { ...OWNER },
        ipSource: "x-real-ip",
        method: "POST",
        route: "/api/owner/settings/email",
        target: {},
        details: { field: "smtp", fp: "…a1b2", enabled: true, n: 0 },
      }),
    ],
    [
      "engine_export",
      K1,
      baseEntry({
        seq: 7,
        route: "/api/engine",
        method: "POST",
        requestId: "iad1::engine-0123456789ab",
        target: { file: "cheat_sheet_BIDA_Fall_2027_run3.xlsx", program: "BIDA" },
        details: { op: "export", file: "cheat_sheet.xlsx", program: "BIDA", term: "Fall 2027", run: 3, status: "draft" },
      }),
    ],
    // round 10 (F2): the platform operator's engine export (role "operator", operator: true; pytest appends it for real)
    [
      "operator_actor_flag",
      K1,
      baseEntry({
        seq: 8,
        actor: { ...OPERATOR },
        route: "/api/engine",
        method: "POST",
        requestId: "iad1::engine-ba9876543210",
        target: { file: "schedule_Fall_2027_run3.xlsx" },
        details: { op: "export", file: "schedule.xlsx", term: "Fall 2027", run: 3, status: "draft" },
      }),
    ],
  ];
}

function vectors() {
  return vectorSpecs().map(([name, keyHex, entry]) => ({
    name,
    key_hex: keyHex,
    key_id: entry.keyId,
    prev_hash: entry.prevHash,
    entry,
    canonical: canonicalJson(entry),
    hash: C.entryHash(entry, Buffer.from(keyHex, "hex")),
  }));
}

// ---------- canonical JSON and HMAC ----------
test("canonical JSON: keys sorted at every depth by UTF-16 code units, undefined dropped, arrays in order, text escaped as JSON", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: "é中\u{1F600}" }, u: undefined }), '{"a":{"c":"é中\u{1F600}","d":[3,{"y":2,"z":1}]},"b":1}');
  assert.equal(canonicalJson([undefined, null, 1, "x", [], {}]), '[null,null,1,"x",[],{}]');
  // the escapes: \b \f \n \r \t by name, every other control character as \u00xx in lower case; DEL, "/", U+2028 and
  // U+2029 left as they are (JSON.stringify and Python's json.dumps(ensure_ascii=False) agree on all of these)
  assert.equal(canonicalJson("\u0000\u0007\b\t\n\u000b\f\r\u001b\u001f"), '"\\u0000\\u0007\\b\\t\\n\\u000b\\f\\r\\u001b\\u001f"');
  assert.equal(canonicalJson('"\\/\u007f  '), '"\\"\\\\/\u007f  "');
  // "\u{1F600}" (surrogates 0xD83D 0xDE00) sorts before "～" by UTF-16 code units, after it by code points: the Python
  // twin sorts by UTF-16 code units for this reason (pytest checks the same literal)
  assert.equal(canonicalJson({ "～": 1, "\u{1F600}": 2, B: 3, a: 4, 10: 5, 9: 6 }), '{"10":5,"9":6,"B":3,"a":4,"\u{1F600}":2,"～":1}');
  assert.equal(canonicalJson({ n: 0, m: -1, big: 9007199254740991, t: true, f: false, z: null }), '{"big":9007199254740991,"f":false,"m":-1,"n":0,"t":true,"z":null}');
  assert.equal(canonicalJson({ z: { b: 1, a: 2 }, a: 1 }), canonicalJson({ a: 1, z: { a: 2, b: 1 } }));
  assert.equal(canonicalJson(""), '""');
  assert.equal(canonicalJson(null), "null");
  // why decimals are refused (below): JS prints 1.0 as "1" and 1e21 as "1e+21"; Python prints "1.0" and an int's digits
  assert.equal(canonicalJson({ a: 1.0, b: 1e21 }), '{"a":1,"b":1e+21}');
});

test("whole numbers only: a decimal, NaN, Infinity or an unsafe integer anywhere in details or target is refused with a clear error", async () => {
  fresh();
  for (const bad of [{ x: 1.5 }, { a: { b: [0.25] } }, { n: NaN }, { n: Infinity }, { n: -Infinity }, { n: 2 ** 53 }, { n: 1e21 }, { list: [1, [2, 2.5]] }, { n: -0.5 }]) {
    const w = env.db.writes;
    await assert.rejects(
      C.appendAuditNow(ANN, { type: "schedule.move", details: bad }, { db: env.db }),
      (err) => err instanceof C.AuditDetailsError && /whole numbers only/.test(err.message) && /details[.[]/.test(err.message),
    );
    assert.equal(env.db.writes, w);
    assert.equal(head(), undefined);
  }
  await assert.rejects(C.appendAuditNow(ANN, { type: "schedule.move", details: { a: { b: [0.25] } } }, { db: env.db }), /details\.a\.b\[0\] is 0\.25/);
  await assert.rejects(C.appendAuditNow(ANN, { type: "schedule.move", target: { student: 1.5 } }, { db: env.db }), /target\.student is 1\.5/);
  // inside a business transaction the whole action fails, as with any chain error
  await assert.rejects(
    env.db.runTransaction(async (tx) => {
      await tx.get(env.db.doc("terms/t1"));
      await C.appendAudit(tx, ANN, { type: "term.created", details: { minutes: 1.5 } }, { db: env.db, keys: KEYS1 });
      tx.set(env.db.doc("terms/t1"), { name: "never" });
    }),
    C.AuditDetailsError,
  );
  assert.equal(env.db.read("terms/t1"), undefined);
  // a route answers a caller's bug as a 500 with a ref (never the message), not as a chain outage
  const res = errorResponse(new C.AuditDetailsError("Chain entries take whole numbers only (details.x is 1.5)"));
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /^Something went wrong \(ref [0-9a-f]{8}\)\.$/);
  // whole numbers, booleans, null, strings and nesting are fine; undefined values are dropped (Firestore would refuse them)
  const ok = await C.appendAuditNow(
    ANN,
    {
      type: "schedule.move",
      target: { termId: "t1", runId: undefined },
      details: { n: 1, neg: -3, zero: 0, negZero: -0, big: Number.MAX_SAFE_INTEGER, bool: true, nul: null, list: [1, 2], nested: { a: undefined, b: "x" }, gone: undefined },
    },
    { db: env.db },
  );
  assert.deepEqual(ok.entries[0].target, { termId: "t1" });
  assert.deepEqual(ok.entries[0].details, { n: 1, neg: -3, zero: 0, negZero: 0, big: Number.MAX_SAFE_INTEGER, bool: true, nul: null, list: [1, 2], nested: { b: "x" } });
  assert.ok(Object.is(ok.entries[0].details.negZero, 0), "-0 is stored as 0 (Firestore would keep a -0.0 double)");
  assert.equal(ok.entries[0].hash, C.entryHash(ok.entries[0], C.chainKeys().signing.key));
  // oversized details are replaced by a note, never refused (bytes = the canonical text's length, as the Python twin)
  const big = await C.appendAuditNow(ANN, { type: "schedule.batch", details: { text: "x".repeat(9_000) } }, { db: env.db });
  assert.deepEqual(big.entries[0].details, { truncated: true, bytes: 9_011 });
  assert.doesNotThrow(() => C.assertIntegersOnly({ a: [1, { b: 2 }], c: "1.5", d: undefined }));
  assert.throws(() => C.assertIntegersOnly({ a: [1, { b: 2.5 }] }), /details\.a\[1\]\.b is 2\.5/);
});

test("well-formed text: half an emoji (a lone surrogate) is stored and hashed as U+FFFD, so the entry verifies after Firestore's UTF-8", async () => {
  fresh();
  const cut = "\u{1F600}".slice(0, 1); // what "...😀".slice(0, n) leaves behind
  assert.equal(C.wellFormed(`ok${cut}`), "ok�");
  assert.equal(C.wellFormed("\udc00x\ud800"), "�x�");
  assert.equal(C.wellFormed("\u{1F600}\ud800\u{1F600}"), "\u{1F600}�\u{1F600}");
  assert.equal(C.wellFormed("plain \u{1F600} text"), "plain \u{1F600} text");
  assert.deepEqual(C.wellFormed({ [`k${cut}`]: [cut, 1, null, { x: cut }] }), { "k�": ["�", 1, null, { x: "�" }] });
  const out = await C.appendAuditNow(ANN, { type: "schedule.override", target: { student: `x${cut}` }, details: { note: `long note ${cut}` } }, { db: env.db });
  const e = out.entries[0];
  assert.equal(e.details.note, "long note �");
  assert.equal(e.target.student, "x�");
  // the UTF-8 round trip Firestore makes changes nothing now
  const stored = JSON.parse(Buffer.from(JSON.stringify(env.db.read(entryPath(1))), "utf8").toString("utf8"));
  assert.equal(C.entryHash(stored, C.chainKeys().signing.key), e.hash);
  assert.equal((await C.verifyChain(env.db, C.chainKeys())).ok, true);
});

test("keys: AUDIT_HMAC_KEYS reads as 'the last signs, every one verifies'; malformed parts are skipped; none is null", () => {
  assert.equal(KEYS12.signing.id, "k2");
  assert.equal(KEYS12.signing.key.toString("hex"), K2);
  assert.deepEqual([...KEYS12.all.keys()], ["k1", "k2"]);
  assert.equal(KEYS12.all.get("k1").toString("hex"), K1);
  const sloppy = C.parseChainKeys(` k1 : ${K1} , bad, k3:zz, :${K2}, k2:${K2} `);
  assert.equal(sloppy.signing.id, "k2");
  assert.deepEqual([...sloppy.all.keys()], ["k1", "k2"]);
  assert.equal(C.parseChainKeys(""), null);
  assert.equal(C.parseChainKeys(undefined), null);
  assert.equal(C.parseChainKeys("k1:abc"), null); // too short to be a key
  assert.equal(C.parseChainKeys(`${"k".repeat(33)}:${K1}`), null); // an id past 32 chars
  assert.equal(C.chainKeys({ AUDIT_HMAC_KEYS: `k9:${K1}` }).signing.id, "k9");
  assert.equal(C.chainKeys({}), null);
});

test("HMAC: a fixed key and entry give a fixed hash over prevHash + newline + canonical JSON; the hash field is left out", () => {
  const v = vectors()[0];
  const key = Buffer.from(K1, "hex");
  assert.equal(C.entryHash(v.entry, key), v.hash);
  assert.equal(createHmac("sha256", key).update(`${v.entry.prevHash}\n${canonicalJson(v.entry)}`).digest("hex"), v.hash);
  assert.equal(C.entryHash({ ...v.entry, hash: "junk" }, key), v.hash);
  assert.notEqual(C.entryHash(v.entry, Buffer.from(K2, "hex")), v.hash);
  assert.notEqual(C.entryHash({ ...v.entry, details: { ...v.entry.details, program: "MAM" } }, key), v.hash);
  assert.notEqual(C.entryHash({ ...v.entry, prevHash: C.GENESIS_HASH }, key), v.hash);
  assert.equal(C.GENESIS_HASH, "0".repeat(64));
  assert.equal(C.seqId(42), "000000000042");
  assert.equal(C.seqId(1), "000000000001");
});

test("the cross-language vectors (tests/fixtures/audit_vectors.json) are exactly what node computes, and recompute from scratch", () => {
  const computed = vectors();
  if (process.env.AUDIT_VECTORS_WRITE === "1") writeFileSync(VECTORS_PATH, `${JSON.stringify(computed, null, 2)}\n`);
  const stored = JSON.parse(readFileSync(VECTORS_PATH, "utf8"));
  assert.ok(stored.length >= 8, "at least 8 vectors");
  assert.deepEqual(stored, computed);
  const names = stored.map((v) => v.name);
  for (const want of ["ascii_basic", "unicode_strings", "nested_details", "arrays", "empty_details", "control_chars", "long_string", "genesis", "operator_actor_flag"]) assert.ok(names.includes(want), want);
  const keysOf = (v) => (Array.isArray(v) ? v.flatMap(keysOf) : v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [k, ...keysOf(x)]) : []);
  for (const v of stored) {
    assert.match(v.key_hex, /^[0-9a-f]{64}$/);
    assert.equal(v.key_id, v.entry.keyId);
    assert.equal(v.prev_hash, v.entry.prevHash);
    assert.equal(v.entry.hash, undefined, "the entry is stored without its hash");
    assert.equal(canonicalJson(v.entry), v.canonical);
    assert.equal(C.entryHash(v.entry, Buffer.from(v.key_hex, "hex")), v.hash);
    assert.equal(createHmac("sha256", Buffer.from(v.key_hex, "hex")).update(`${v.prev_hash}\n${v.canonical}`).digest("hex"), v.hash);
    for (const k of keysOf(v.entry)) assert.match(k, /^[\x20-\x7e]+$/, `ASCII key ${k} in ${v.name}`);
    assert.deepEqual(C.wellFormed(v.entry), v.entry, `${v.name} is what appendAudit would store`);
    assert.doesNotThrow(() => C.assertIntegersOnly(v.entry, v.name));
  }
  assert.equal(stored.find((v) => v.name === "genesis").prev_hash, "0".repeat(64));
  assert.equal(stored.find((v) => v.name === "rotated_key").key_id, "k2");
  assert.ok(stored.find((v) => v.name === "control_chars").canonical.includes("\\u0000"));
  assert.ok(stored.find((v) => v.name === "unicode_strings").canonical.includes("\u{1F600}"), "unicode stays unescaped");
  assert.equal(new Set(stored.map((v) => v.hash)).size, stored.length, "no two vectors share a hash");
});

// ---------- the request context the Python engine rebuilds (tests/fixtures/request_context_vectors.json) ----------
const RC = await import("./request-context.ts");
const CONTEXT_VECTORS_PATH = new URL("../../tests/fixtures/request_context_vectors.json", import.meta.url);
const DEVICE_VECTOR_KEY = "vector-device-key";
function contextVectors() {
  const uas = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.2849.56",
    "Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.37 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/131.0 Mobile/15E148 Safari/605.1.15",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/130.0.2849.80 Mobile/15E148 Safari/605.1.15",
    "Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Linux; Android 13; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
    "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/114.0.0.0",
    "Opera/9.80 (Windows NT 6.1) Presto/2.12.388 Version/12.18",
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)",
    "CURL/8.5.0",
    "python-requests/2.32.3",
    "Wget/1.21",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/130.0.0.0 Safari/537.36",
    "Mozilla/5.0 Headless browser",
    "nonsense 12345 <script>",
    "",
    "Chrome/999999999999999.1",
    "éChrome/42.0 éWindows NT 10.0", // a latin-1 letter before a word: JS's \b is ASCII-only
    "Mozilla/5.0 (Édition; Linux) Firefox/120.0",
    `${"x".repeat(299)} Chrome/130.0`, // past the 300 characters kept: not parsed
    `Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 ${"y".repeat(400)}`,
  ];
  const ips = [
    "0.0.0.0", "255.255.255.255", "10.0.0.1", "203.0.113.7", "::1", "fe80::1", "2001:db8:85a3::8a2e:370:7334", "2001:DB8::1",
    "1:2:3:4:5:6:7:8", "[::1]", "[::1]:443", "[2001:DB8::1]:443", "203.0.113.7:5", "  203.0.113.7  ", "1.2.3.4 ",
    "203.0.113.7 ", "\u0085203.0.113.7", "﻿203.0.113.7", "", " ", "256.1.1.1", "1.2.3.4.5", "01.2.3.4", "1.2.3",
    "localhost", "1:2:3:4:5:6:7:8:9", ":::", "::1::2", "g::1", "a".repeat(65), "1.2.3.4;rm -rf", "::ffff:1.2.3.4",
    "١.٢.٣.٤", "1.2.3.4\n", "12345::", "1:2:3:4:5:6:7::", "[1.2.3.4]", "1.2.3.4:", null,
  ];
  const headerSets = [
    { "x-vercel-forwarded-for": "203.0.113.7", "x-real-ip": "198.51.100.9", "x-forwarded-for": "192.0.2.1" },
    { "x-real-ip": "198.51.100.9", "x-forwarded-for": "192.0.2.1" },
    { "x-forwarded-for": "192.0.2.1" },
    { "x-forwarded-for": " , junk, 999.1.1.1, 198.51.100.9, 10.0.0.1" },
    { "x-vercel-forwarded-for": "not-an-ip", "x-real-ip": "198.51.100.9" },
    { "x-vercel-forwarded-for": "[2001:DB8::1]:443" },
    {},
    { "x-forwarded-for": "" },
    { "x-forwarded-for": "<script>alert(1)</script>" },
  ];
  const fixed = "0123456789abcdef0123456789abcdef";
  const valid = RC.newDeviceCookie(DEVICE_VECTOR_KEY, fixed).header.split(";")[0];
  const cookies = [
    [valid, DEVICE_VECTOR_KEY],
    [`other=1; ${valid}; more=2`, DEVICE_VECTOR_KEY],
    [`other=1;\t${valid}`, DEVICE_VECTOR_KEY],
    [`hz_dev=${fixed}.${"0".repeat(32)}`, DEVICE_VECTOR_KEY],
    [valid, "another-key"],
    [valid, null],
    ["hz_dev=garbage", DEVICE_VECTOR_KEY],
    [`hz_dev=${fixed}`, DEVICE_VECTOR_KEY],
    [`hz_dev=${fixed}.${fixed}.x`, DEVICE_VECTOR_KEY],
    [`hz_dev=xyz.${fixed}`, DEVICE_VECTOR_KEY],
    [`hz_dev=${fixed.toUpperCase()}.${fixed}`, DEVICE_VECTOR_KEY],
    [`hz_dev= ${valid.slice(7)} `, DEVICE_VECTOR_KEY],
    [`xhz_dev=${valid.slice(7)}`, DEVICE_VECTOR_KEY],
    ["", DEVICE_VECTOR_KEY],
    [null, DEVICE_VECTOR_KEY],
    ["other=1", DEVICE_VECTOR_KEY],
  ];
  return {
    ua: uas.map((ua) => [ua, RC.parseUserAgent(ua)]),
    valid_ip: ips.map((ip) => [ip, RC.validIp(ip)]),
    client_ip: headerSets.flatMap((h) => ["vercel", "local"].map((mode) => [h, mode, RC.clientIp(new Headers(h), mode)])),
    cookie: cookies.map(([c, key]) => [c, key, RC.checkDeviceCookie(c, key ?? undefined)]),
  };
}

test("the request-context vectors (tests/fixtures/request_context_vectors.json): the UA parse, IP checks and device cookie the engine rebuilds", () => {
  const computed = contextVectors();
  if (process.env.AUDIT_VECTORS_WRITE === "1") writeFileSync(CONTEXT_VECTORS_PATH, `${JSON.stringify(computed, null, 2)}\n`);
  const stored = JSON.parse(readFileSync(CONTEXT_VECTORS_PATH, "utf8"));
  assert.deepEqual(stored, computed);
  assert.ok(stored.ua.length >= 25 && stored.valid_ip.length >= 30 && stored.cookie.length >= 12);
  assert.deepEqual(stored.cookie[0][2], { id: "0123456789abcdef0123456789abcdef", idStatus: "valid" });
  assert.equal(stored.valid_ip.find(([ip]) => ip === "١.٢.٣.٤")[1], null, "only ASCII digits are digits");
});

// ---------- appendAudit ----------
test("appendAudit inside a transaction: 1 read + 2 writes per entry, contiguous seq, zero-padded ids, the head follows", async () => {
  fresh();
  const c0 = counts();
  const first = await append(ANN, { type: "data.export", target: { termId: "t1", file: "schedule.xlsx" }, details: { op: "export" } });
  assert.deepEqual(since(c0), { reads: 1, writes: 2 });
  assert.equal(first.entries.length, 1);
  const e1 = first.entries[0];
  assert.equal(e1.v, 1);
  assert.equal(e1.seq, 1);
  assert.equal(e1.at, "2026-10-22T15:04:05.678Z");
  assert.equal(e1.prevHash, C.GENESIS_HASH);
  assert.equal(e1.keyId, "k1");
  assert.equal(e1.hash, C.entryHash(e1, KEYS1.signing.key));
  assert.deepEqual(e1.actor, { email: "ann@example.edu", uid: "uid-ann", role: "admin", kind: "user" });
  assert.deepEqual(e1.target, { termId: "t1", file: "schedule.xlsx" });
  assert.deepEqual(e1.details, { op: "export" });
  assert.deepEqual(
    Object.keys(e1).sort(),
    ["actor", "at", "details", "device", "hash", "ip", "ipSource", "keyId", "method", "prevHash", "requestId", "route", "seq", "target", "type", "v"],
  );
  assert.deepEqual(
    entries().map((e) => e.id),
    ["000000000001"],
  );
  assert.deepEqual(env.db.read(entryPath(1)), e1);
  let h = head();
  assert.deepEqual(h, { seq: 1, hash: e1.hash, keyId: "k1", day: "2026-10-22", dayCount: 1, dayActors: { "uid-ann": { n: 1, lastAuthTime: null } }, deniedToday: 0 });

  const second = await append(OWNER, { type: "schedule.move", details: { from: "95-703 A", to: "95-703 B" } });
  assert.equal(second.entries[0].seq, 2);
  assert.equal(second.entries[0].prevHash, e1.hash);
  assert.deepEqual(second.entries[0].actor, { ...OWNER }); // R6-21: the owner's entries say so
  assert.deepEqual(since(c0), { reads: 2, writes: 4 });

  // several events in one call: 1 read + (n + 1) writes, still contiguous and linked
  const c1 = counts();
  const many = await append(ANN, [
    { type: "access.added", target: { email: "x@example.edu" } },
    { type: "access.removed", target: { email: "y@example.edu" } },
    { type: "workspace.member_added", target: { workspaceId: "ws1", email: "x@example.edu" } },
  ]);
  assert.deepEqual(since(c1), { reads: 1, writes: 4 });
  assert.deepEqual(
    many.entries.map((e) => e.seq),
    [3, 4, 5],
  );
  assert.equal(many.entries[0].prevHash, second.entries[0].hash);
  assert.equal(many.entries[1].prevHash, many.entries[0].hash);
  assert.equal(many.entries[2].prevHash, many.entries[1].hash);
  assert.deepEqual(
    entries().map((e) => e.id),
    ["000000000001", "000000000002", "000000000003", "000000000004", "000000000005"],
  );
  h = head();
  assert.equal(h.seq, 5);
  assert.equal(h.hash, many.entries[2].hash);
  assert.equal(h.dayCount, 5);
  assert.deepEqual(h.dayActors, { "uid-ann": { n: 4, lastAuthTime: null }, "uid-owner": { n: 1, lastAuthTime: null } });
  assert.deepEqual(many.head, h);
  const v = await C.verifyChain(env.db, KEYS1);
  assert.equal(v.ok, true);
  assert.equal(v.verifiedThrough, 5);
  assert.equal(v.headSeq, 5);
  // a system actor (a script, the lazy completion) has no daily tally
  await append(C.SYSTEM_ACTOR, { type: "owner.transfer_completed" });
  assert.deepEqual(Object.keys(head().dayActors).sort(), ["uid-ann", "uid-owner"]);
  // the doc ids sort as the sequence does past 9, 99, 999 (zero-padded to 12)
  assert.ok(C.seqId(10) > C.seqId(9) && C.seqId(1_000) > C.seqId(999) && C.seqId(999_999_999_999).length === 12);
});

test("the read-before-write convention: appendAudit after a business write throws (as Firestore would) and nothing is committed", async () => {
  fresh();
  await assert.rejects(
    env.db.runTransaction(async (tx) => {
      tx.set(env.db.doc("terms/t1"), { name: "x" });
      await C.appendAudit(tx, ANN, { type: "term.created" }, { db: env.db, keys: KEYS1 });
    }),
    /reads to be executed before all writes/,
  );
  assert.equal(entries().length, 0);
  assert.equal(env.db.read("terms/t1"), undefined);
  // the right order: business reads, then appendAudit once, then business writes
  await env.db.runTransaction(async (tx) => {
    const snap = await tx.get(env.db.doc("terms/t1"));
    assert.equal(snap.exists, false);
    await C.appendAudit(tx, ANN, { type: "term.created", target: { termId: "t1" } }, { db: env.db, keys: KEYS1 });
    tx.set(env.db.doc("terms/t1"), { name: "Fall 2027" });
  });
  assert.equal(entries().length, 1);
  assert.equal(env.db.read("terms/t1").name, "Fall 2027");
  // a second appendAudit in the same transaction would be a read after the first one's writes: one call per transaction
  await assert.rejects(
    env.db.runTransaction(async (tx) => {
      await C.appendAudit(tx, ANN, { type: "term.created" }, { db: env.db, keys: KEYS1 });
      await C.appendAudit(tx, ANN, { type: "term.archived" }, { db: env.db, keys: KEYS1 });
    }),
    /reads to be executed before all writes/,
  );
  assert.equal(entries().length, 1);
});

test("appendAuditNow: its own transaction for events outside one (downloads, sign-ins, email), signed with the env key", async () => {
  fresh();
  const c0 = counts();
  const out = await C.appendAuditNow(ANN, { type: "data.export", target: { file: "advisor_BIDA.xlsx" } }, { db: env.db });
  assert.deepEqual(since(c0), { reads: 1, writes: 2 });
  assert.equal(out.entries[0].seq, 1);
  assert.equal(out.entries[0].keyId, "t1"); // installTestFirestore's AUDIT_HMAC_KEYS
  assert.equal(out.head.seq, 1);
  assert.equal(head().keyId, "t1");
  // explicit keys and clock, for a script or a test
  const later = await C.appendAuditNow(BOB, { type: "data.export" }, { db: env.db, keys: KEYS12, now: NOW + 1_000 });
  // another signing key than the head's (t1 → k2): the rotation is recorded first, then the event
  assert.deepEqual(later.entries.map((e) => e.type), ["audit.key_rotated", "data.export"]);
  assert.deepEqual([later.entries[1].keyId, later.entries[1].at, later.entries[0].prevHash], ["k2", "2026-10-22T15:04:06.678Z", out.entries[0].hash]);
  const v = await C.verifyChain(env.db, C.parseChainKeys(`t1:${"ab".repeat(32)},k2:${K2}`));
  assert.equal(v.ok, true);
  assert.equal(v.verifiedThrough, 3);
});

test("appendAuditNow fails closed in plain words: a cap, a missing key and the quota pass through; anything else is 503 'nothing was changed'", async () => {
  fresh();
  await C.appendAuditNow(ANN, { type: "schedule.move" }, { db: env.db });
  const before = snapshot(env);
  const isHeadOrEntry = (p) => p === C.HEAD_DOC || p.startsWith(`${C.CHAIN_COLLECTION}/`);
  // the daily quota (code 8) at the head write passes through unchanged: the route answers QUOTA_MESSAGE
  let restore = failWrites(env, (p) => p === C.HEAD_DOC, quotaError());
  await assert.rejects(C.appendAuditNow(ANN, { type: "schedule.move" }, { db: env.db }), (err) => err.code === 8 && !(err instanceof C.ChainError));
  restore();
  // contention past the retries (ABORTED, code 10) and any other failure become CHAIN_WRITE_FAILED (503)
  for (const err of [abortedError(), new Error("14 UNAVAILABLE: the backend went away"), Object.assign(new Error("INTERNAL"), { code: 13 })]) {
    restore = failWrites(env, isHeadOrEntry, err);
    const { logged } = await quietly(() => assert.rejects(C.appendAuditNow(ANN, { type: "schedule.move" }, { db: env.db }), chainError(503, C.CHAIN_WRITE_FAILED)));
    assert.equal(logged, 1, "the cause is logged (type and frames only), the answer is plain words");
    restore();
  }
  // a read that throws (the head can't be read) is the same
  const DocRef = env.db.doc(C.HEAD_DOC).constructor;
  const realGet = DocRef.prototype.get;
  DocRef.prototype.get = async function () {
    if (this.path === C.HEAD_DOC) throw new Error("DEADLINE_EXCEEDED");
    return realGet.call(this);
  };
  try {
    await quietly(() => assert.rejects(C.appendAuditNow(ANN, { type: "schedule.move" }, { db: env.db }), chainError(503, C.CHAIN_WRITE_FAILED)));
  } finally {
    DocRef.prototype.get = realGet;
  }
  // the chain's own refusals pass through with their own words
  await assert.rejects(C.appendAuditNow(ANN, { type: "schedule.move" }, { db: env.db, keys: null }), chainError(503, C.CHAIN_KEY_MISSING));
  env.db.seed(C.HEAD_DOC, { ...head(), dayActors: { "uid-ann": { n: C.ACTOR_DAILY_CAP, lastAuthTime: null } } });
  const capped = snapshot(env);
  await assert.rejects(C.appendAuditNow(ANN, { type: "schedule.move" }, { db: env.db }), chainError(429, C.FLOOD_MESSAGE));
  assertUnchanged(capped, env, "a refused append");
  assertUnchanged(before, env, "every failed append", (p) => p === C.HEAD_DOC);
  assert.equal(entries().length, 1);
  // what a route answers for each
  const answers = await Promise.all(
    [quotaError(), new C.ChainError(503, C.CHAIN_WRITE_FAILED), new C.ChainError(503, C.CHAIN_KEY_MISSING), new C.ChainError(429, C.FLOOD_MESSAGE)].map(async (err) => {
      const res = errorResponse(err);
      return [res.status, (await res.json()).error];
    }),
  );
  assert.deepEqual(answers, [
    [503, QUOTA_MESSAGE],
    [503, "The activity log couldn't be written, so nothing was changed."],
    [503, C.CHAIN_KEY_MISSING],
    [429, "You've reached today's activity limit; it resets at midnight Eastern time."],
  ]);
});

test("Firestore's ABORTED (contention past the retries) answers 503 'nothing was changed, try again', never a 500", async () => {
  for (const code of [10, "aborted", "ABORTED"]) {
    const res = errorResponse(Object.assign(new Error("ABORTED: Too much contention"), { code }));
    assert.equal(res.status, 503, String(code));
    assert.deepEqual(await res.json(), { error: "The database was busy, so nothing was changed. Please try again." });
  }
  const other = errorResponse(Object.assign(new Error("FAILED_PRECONDITION"), { code: 9 }));
  assert.equal(other.status, 500);
});

test("an entry carries the request context when there is one, and honest blanks when there isn't", async () => {
  fresh();
  const inCtx = await runWithRequestContext(CTX, () => append(ANN, { type: "data.export" }));
  const e = inCtx.entries[0];
  assert.equal(e.ip, "203.0.113.7");
  assert.equal(e.ipSource, "x-vercel-forwarded-for");
  assert.deepEqual(e.device, DEVICE);
  assert.equal(e.requestId, CTX.requestId);
  assert.equal(e.route, "/api/terms/t1/files/schedule.xlsx");
  assert.equal(e.method, "GET");
  assert.ok(!("setCookie" in e), "the cookie header is never in an entry");
  const outCtx = (await append(ANN, { type: "data.export" })).entries[0];
  assert.equal(outCtx.ip, null);
  assert.equal(outCtx.ipSource, "missing");
  assert.deepEqual(outCtx.device, NO_DEVICE);
  assert.match(outCtx.requestId, /^s-[0-9a-f]{12}$/);
  assert.equal(outCtx.route, "");
  assert.equal(outCtx.method, "");
});

// ---------- verify ----------
/** n entries by ANN, each with its index in the details. */
async function chainOf(n, actor = ANN, keys = KEYS1) {
  for (let i = 1; i <= n; i++) await append(actor, { type: "schedule.move", details: { i } }, { keys });
}
const mutate = (seq, fn) => env.db.seed(entryPath(seq), fn(env.db.read(entryPath(seq))));
const remove = (seq) => env.db.unseed(entryPath(seq));
const kinds = (v) => v.problems.map((p) => `${p.seq}:${p.kind}`);

test("verify: a clean chain, an empty chain, and an edited field (hash at that entry, the rest still linked)", async () => {
  fresh();
  const empty = await C.verifyChain(env.db, KEYS1);
  // no stored checkpoint: a walk from the first entry, which reaches the (empty) head clean, so it counts as a full walk
  assert.deepEqual(empty, {
    ok: true,
    chainOk: true,
    verifiedThrough: 0,
    verifiedHash: C.GENESIS_HASH,
    from: 0,
    walked: 0,
    more: false,
    headSeq: 0,
    problems: [],
    reads: 3,
    checkpoint: "none",
    full: true,
    fullDone: true,
    lastFullAt: NOW_ISO,
    next: { seq: 0, hash: C.GENESIS_HASH, at: NOW_ISO, by: "", lastFullAt: NOW_ISO, full: null },
  });
  await chainOf(6);
  const w = env.db.writes;
  const clean = await C.verifyChain(env.db, KEYS1);
  assert.equal(env.db.writes, w, "verifying writes nothing");
  assert.equal(clean.ok, true);
  assert.equal(clean.verifiedThrough, 6);
  assert.equal(clean.verifiedHash, head().hash);
  assert.equal(clean.walked, 6);
  assert.equal(clean.reads, 8); // head + checkpoint + 6 entries
  mutate(3, (e) => ({ ...e, details: { ...e.details, i: 99 } }));
  const edited = await C.verifyChain(env.db, KEYS1);
  assert.equal(edited.ok, false);
  assert.deepEqual(kinds(edited), ["3:hash"]);
  assert.equal(edited.verifiedThrough, 2);
  // an edit to the actor, the time, the ip, the type, the device or the key id is caught the same way
  for (const [field, value] of [
    ["actor", { ...ANN, email: "mallory@example.edu" }],
    ["at", "2026-10-22T15:04:05.679Z"],
    ["ip", "198.51.100.9"],
    ["type", "schedule.drop"],
    ["device", { ...NO_DEVICE, ua: "curl/8" }],
    ["target", { student: "x00000009" }],
  ]) {
    fresh();
    await chainOf(3);
    mutate(2, (e) => ({ ...e, [field]: value }));
    assert.deepEqual(kinds(await C.verifyChain(env.db, KEYS1)), ["2:hash"], field);
  }
  // an edited seq field (the doc id kept) reads as a gap at that id; an added field breaks the hash
  fresh();
  await chainOf(3);
  mutate(2, (e) => ({ ...e, seq: 7 }));
  assert.deepEqual(kinds(await C.verifyChain(env.db, KEYS1)), ["2:gap"]);
  fresh();
  await chainOf(3);
  mutate(2, (e) => ({ ...e, note: "added later" }));
  assert.deepEqual(kinds(await C.verifyChain(env.db, KEYS1)), ["2:hash"]);
});

test("verify: a deleted entry (gap), whole entries swapped (gap + link), contents swapped (hash on both)", async () => {
  fresh();
  await chainOf(6);
  remove(3);
  const gap = await C.verifyChain(env.db, KEYS1);
  assert.equal(gap.ok, false);
  assert.deepEqual(kinds(gap), ["4:gap"]);
  assert.equal(gap.verifiedThrough, 2);
  assert.equal(gap.walked, 5);
  // the first entry deleted
  fresh();
  await chainOf(3);
  remove(1);
  assert.deepEqual(kinds(await C.verifyChain(env.db, KEYS1)), ["2:gap"]);

  // two whole docs exchanged (each keeps its own seq, prevHash and hash): out of order, and the links break after
  fresh();
  await chainOf(6);
  const two = env.db.read(entryPath(2));
  const three = env.db.read(entryPath(3));
  env.db.seed(entryPath(2), three);
  env.db.seed(entryPath(3), two);
  const swapped = await C.verifyChain(env.db, KEYS1);
  assert.deepEqual(kinds(swapped), ["2:gap", "3:gap", "4:link"]);
  assert.equal(swapped.verifiedThrough, 1);

  // the same with the seq fields rewritten to match the doc ids: every link and hash breaks
  fresh();
  await chainOf(6);
  const a2 = env.db.read(entryPath(2));
  const a3 = env.db.read(entryPath(3));
  env.db.seed(entryPath(2), { ...a3, seq: 2 });
  env.db.seed(entryPath(3), { ...a2, seq: 3 });
  const reordered = await C.verifyChain(env.db, KEYS1);
  assert.deepEqual(kinds(reordered), ["2:link", "2:hash", "3:link", "3:hash", "4:link"]);
  assert.equal(reordered.verifiedThrough, 1);

  // two entries' contents exchanged (type, details, time), the chain fields kept: the hash catches both
  fresh();
  await chainOf(6);
  const a = env.db.read(entryPath(2));
  const b = env.db.read(entryPath(3));
  env.db.seed(entryPath(2), { ...a, type: b.type, details: b.details, at: b.at });
  env.db.seed(entryPath(3), { ...b, type: a.type, details: a.details, at: a.at });
  const contents = await C.verifyChain(env.db, KEYS1);
  assert.deepEqual(kinds(contents), ["2:hash", "3:hash"]);
  assert.equal(contents.verifiedThrough, 1);
});

test("verify: a forged tail without the key is caught; with the key it is undetectable (the honest limit, §3.8)", async () => {
  fresh();
  await chainOf(4);
  const last = env.db.read(entryPath(4));
  const forge = (key, seq = 5) => {
    const entry = { ...last, seq, at: "2026-10-22T16:00:00.000Z", type: "access.added", target: { email: "mallory@example.edu" }, details: {}, prevHash: env.db.read(entryPath(seq - 1)).hash, keyId: "k1" };
    const hash = C.entryHash(entry, key);
    env.db.seed(entryPath(seq), { ...entry, hash });
    env.db.seed(C.HEAD_DOC, { ...head(), seq, hash });
    return hash;
  };
  forge(Buffer.from(K2, "hex")); // someone with Firestore access but not the Vercel env
  const caught = await C.verifyChain(env.db, KEYS1);
  assert.equal(caught.ok, false);
  assert.deepEqual(kinds(caught), ["5:hash"]);
  assert.equal(caught.verifiedThrough, 4);
  assert.equal(caught.headSeq, 5);
  // a guessed key is as good as none, and so is a plain SHA-256 of the same text
  forge(Buffer.from("deadbeef".repeat(8), "hex"), 5);
  assert.deepEqual(kinds(await C.verifyChain(env.db, KEYS1)), ["5:hash"]);
  const entry5 = { ...env.db.read(entryPath(5)) };
  delete entry5.hash;
  env.db.seed(entryPath(5), { ...entry5, hash: createHash("sha256").update(`${entry5.prevHash}\n${canonicalJson(entry5)}`).digest("hex") });
  assert.deepEqual(kinds(await C.verifyChain(env.db, KEYS1)), ["5:hash", "5:head"]);
  // rewriting an OLD entry and every one after it, consistently, without the key: caught at the first rewritten one
  fresh();
  await chainOf(6);
  let prev = env.db.read(entryPath(2)).hash;
  for (let seq = 3; seq <= 6; seq++) {
    const e = { ...env.db.read(entryPath(seq)), details: { i: seq * 10 }, prevHash: prev };
    delete e.hash;
    const hash = C.entryHash(e, Buffer.from(K2, "hex"));
    env.db.seed(entryPath(seq), { ...e, hash });
    prev = hash;
  }
  env.db.seed(C.HEAD_DOC, { ...head(), hash: prev });
  const rewritten = await C.verifyChain(env.db, KEYS1);
  assert.deepEqual(kinds(rewritten), ["3:hash", "4:hash", "5:hash", "6:hash"]);
  assert.equal(rewritten.verifiedThrough, 2);
  // with the real signing key a forged tail verifies: the chain detects, it does not prevent (§3.8)
  fresh();
  await chainOf(4);
  const hash = forge(KEYS1.signing.key, 5);
  const undetected = await C.verifyChain(env.db, KEYS1);
  assert.equal(undetected.ok, true);
  assert.equal(undetected.verifiedThrough, 5);
  assert.equal(undetected.verifiedHash, hash);
});

test("verify: rotation — entries signed by k1 then k2 verify with both keys; with only k2 the k1 entries report 'key'", async () => {
  fresh();
  await chainOf(2, ANN, KEYS1);
  await chainOf(2, ANN, KEYS12);
  // the first entry the new key signs is preceded by one audit.key_rotated entry (the brief's §5 step 2), once
  assert.deepEqual(
    entries().map((e) => [e.keyId, e.type === "audit.key_rotated" ? "rotated" : "event"]),
    [["k1", "event"], ["k1", "event"], ["k2", "rotated"], ["k2", "event"], ["k2", "event"]],
  );
  const rotated = env.db.read(entryPath(3));
  assert.deepEqual([rotated.details, rotated.actor.kind, rotated.actor.email], [{ from: "k1", to: "k2" }, "system", ""]);
  assert.equal(head().keyId, "k2");
  const both = await C.verifyChain(env.db, KEYS12);
  assert.equal(both.ok, true);
  assert.equal(both.verifiedThrough, 5);
  // the same keys in the env, as production reads them
  assert.equal((await C.verifyChain(env.db, C.chainKeys({ AUDIT_HMAC_KEYS: `k1:${K1},k2:${K2}` }))).ok, true);
  const only2 = await C.verifyChain(env.db, KEYS2);
  assert.equal(only2.ok, false);
  assert.deepEqual(kinds(only2), ["1:key", "2:key"]);
  assert.equal(only2.verifiedThrough, 0);
  const only1 = await C.verifyChain(env.db, KEYS1);
  assert.deepEqual(kinds(only1), ["3:key", "4:key", "5:key"]);
  assert.equal(only1.verifiedThrough, 2);
  const none = await C.verifyChain(env.db, null);
  assert.deepEqual(kinds(none), ["1:key", "2:key", "3:key", "4:key", "5:key"]);
  // the links are still checked across the rotation
  assert.equal(env.db.read(entryPath(3)).prevHash, env.db.read(entryPath(2)).hash);
  // a k2 entry relabelled as k1 (to dodge the rotation) is a hash problem, not a pass
  mutate(3, (e) => ({ ...e, keyId: "k1" }));
  assert.deepEqual(kinds(await C.verifyChain(env.db, KEYS12)), ["3:hash"]);
  // a fresh chain (no head yet) records no rotation: there was no earlier key
  fresh();
  await chainOf(1, ANN, KEYS12);
  assert.equal(entries().length, 1);
  assert.notEqual(entries()[0].type, "audit.key_rotated");
});

test("verify: head mismatch — the newest entries deleted with a stale head, a changed head hash, a head behind the entries", async () => {
  fresh();
  await chainOf(6);
  remove(5);
  remove(6);
  const tail = await C.verifyChain(env.db, KEYS1);
  assert.equal(tail.ok, false);
  assert.deepEqual(kinds(tail), ["6:head"]);
  assert.equal(tail.verifiedThrough, 4); // the surviving entries are sound
  assert.equal(tail.headSeq, 6);

  fresh();
  await chainOf(3);
  env.db.seed(C.HEAD_DOC, { ...head(), hash: "ab".repeat(32) });
  assert.deepEqual(kinds(await C.verifyChain(env.db, KEYS1)), ["3:head"]);

  fresh();
  await chainOf(3);
  env.db.seed(C.HEAD_DOC, { ...head(), seq: 2, hash: env.db.read(entryPath(2)).hash });
  assert.deepEqual(kinds(await C.verifyChain(env.db, KEYS1)), ["2:head"]);

  // the head deleted outright: an empty head (seq 0) against 3 entries
  fresh();
  await chainOf(3);
  env.db.unseed(C.HEAD_DOC);
  assert.deepEqual(kinds(await C.verifyChain(env.db, KEYS1)), ["0:head"]);

  // deleting the newest entries AND rewriting the head to match is only caught against a checkpoint
  fresh();
  await chainOf(6);
  const cp = await C.verifyChain(env.db, KEYS1);
  remove(6);
  env.db.seed(C.HEAD_DOC, { ...head(), seq: 5, hash: env.db.read(entryPath(5)).hash });
  assert.equal((await C.verifyChain(env.db, KEYS1, { checkpoint: null })).ok, true, "without a checkpoint the shortened chain looks whole");
  const against = await C.verifyChain(env.db, KEYS1, { checkpoint: { seq: cp.verifiedThrough, hash: cp.verifiedHash } });
  assert.equal(against.ok, false);
  assert.deepEqual(kinds(against), ["5:head"]);
});

test("verify: the checkpoint walk — 2,000 entries per call, 'more' until the end, the next call resumes from the checkpoint", async () => {
  fresh();
  const N = 2_050;
  let prev = C.GENESIS_HASH;
  for (let seq = 1; seq <= N; seq++) {
    // seeded directly (cheap): the same entries appendAudit would write, hashed with entryHash
    const entry = baseEntry({ seq, at: new Date(NOW + seq * 1000).toISOString(), type: "schedule.move", details: { i: seq }, prevHash: prev, keyId: "k1" });
    const hash = C.entryHash(entry, KEYS1.signing.key);
    env.db.seed(entryPath(seq), { ...entry, hash });
    prev = hash;
  }
  seedHead({ seq: N, hash: prev, dayCount: N });
  const c0 = counts();
  const first = await C.verifyChain(env.db, KEYS1);
  assert.equal(first.walked, 2_000);
  assert.equal(first.more, true);
  assert.equal(first.ok, true);
  assert.equal(first.verifiedThrough, 2_000);
  assert.equal(first.verifiedHash, env.db.read(entryPath(2_000)).hash);
  assert.equal(first.from, 0);
  assert.equal(first.headSeq, N);
  assert.equal(first.reads, 2_002); // the head, the checkpoint doc, 2,000 entries
  assert.deepEqual(since(c0), { reads: 2_002, writes: 0 });
  const c1 = counts();
  const second = await C.verifyChain(env.db, KEYS1, { checkpoint: { seq: first.verifiedThrough, hash: first.verifiedHash } });
  assert.equal(second.from, 2_000);
  assert.equal(second.walked, 50);
  assert.equal(second.more, false);
  assert.equal(second.ok, true);
  assert.equal(second.verifiedThrough, N);
  assert.equal(second.reads, 51); // the head + 50 entries (the checkpoint was given)
  assert.deepEqual(since(c1), { reads: 51, writes: 0 });
  // the stored checkpoint (system/audit_verify, written by the route) is used when none is given: SIGNED, and with
  // a from-the-start walk recent enough (round 6.1 fix 2), the walk resumes after it
  const signed = (cp) => C.signCheckpoint({ at: NOW_ISO, by: "owner@example.edu", lastFullAt: NOW_ISO, full: null, ...cp }, KEYS1);
  env.db.seed(C.VERIFY_DOC, signed({ seq: 2_000, hash: first.verifiedHash }));
  const third = await C.verifyChain(env.db, KEYS1);
  assert.equal(third.from, 2_000);
  assert.equal(third.walked, 50);
  assert.equal(third.reads, 52);
  assert.equal(third.checkpoint, "valid");
  assert.equal(third.full, false);
  // the same checkpoint WITHOUT its signature (what the round 6 code wrote, or a hand-written doc) is not resumed
  // from: the walk starts at the first entry and says why
  env.db.seed(C.VERIFY_DOC, { seq: 2_000, hash: first.verifiedHash, at: NOW_ISO, by: "owner@example.edu" });
  const legacy = await C.verifyChain(env.db, KEYS1);
  assert.equal(legacy.from, 0);
  assert.equal(legacy.walked, 2_000);
  assert.equal(legacy.reads, 2_002);
  assert.equal(legacy.checkpoint, "unsigned");
  assert.equal(legacy.full, true);
  assert.equal(legacy.chainOk, true);
  assert.equal(legacy.ok, false);
  assert.deepEqual(legacy.problems, [{ seq: 2_000, kind: "checkpoint", state: "unsigned" }]);
  env.db.seed(C.VERIFY_DOC, signed({ seq: 2_000, hash: first.verifiedHash }));
  // a checkpoint whose hash no longer matches reports the first entry after it
  const wrong = await C.verifyChain(env.db, KEYS1, { checkpoint: { seq: 2_000, hash: "ff".repeat(32) } });
  assert.deepEqual(kinds(wrong), ["2001:link"]);
  // a tamper in the second batch is found by the second call, at the right entry number
  mutate(2_031, (e) => ({ ...e, details: { i: 0 } }));
  const tampered = await C.verifyChain(env.db, KEYS1);
  assert.deepEqual(kinds(tampered), ["2031:hash"]);
  assert.equal(tampered.verifiedThrough, 2_030);
  // a smaller batch for the same walk
  const small = await C.verifyChain(env.db, KEYS1, { max: 100, checkpoint: null });
  assert.equal(small.walked, 100);
  assert.equal(small.more, true);
  assert.equal(small.reads, 101);
});

// ---------- flood caps and the Eastern day ----------
test("flood caps, looped: a person's 1,001st entry of the day is refused with 429 and nothing is written; the owner's cap is 3,000", async () => {
  fresh();
  const c0 = counts();
  for (let i = 1; i <= C.ACTOR_DAILY_CAP; i++) await C.appendAuditNow(ANN, { type: "data.export", details: { i } }, { db: env.db, keys: KEYS1 });
  assert.deepEqual(since(c0), { reads: 1_000, writes: 2_000 }, "1,000 entries cost 1,000 reads and 2,000 writes");
  assert.equal(head().dayActors["uid-ann"].n, 1_000);
  assert.equal(head().seq, 1_000);
  const before = snapshot(env);
  const c1 = counts();
  for (let i = 0; i < 25; i++) await assert.rejects(C.appendAuditNow(ANN, { type: "data.export", target: { file: "schedule.xlsx" } }, { db: env.db, keys: KEYS1 }), chainError(429, C.FLOOD_MESSAGE));
  assert.deepEqual(since(c1), { reads: 25, writes: 0 }, "a refused append reads the head and writes nothing");
  assertUnchanged(before, env, "refused past the cap");
  // inside a business transaction the change is refused with it
  await assert.rejects(
    env.db.runTransaction(async (tx) => {
      await tx.get(env.db.doc("terms/t1"));
      await C.appendAudit(tx, ANN, { type: "schedule.move" }, { db: env.db, keys: KEYS1 });
      tx.set(env.db.doc("terms/t1"), { name: "never" });
    }),
    chainError(429, C.FLOOD_MESSAGE),
  );
  assert.equal(env.db.read("terms/t1"), undefined);
  // another person is not affected
  assert.equal((await append(BOB, { type: "schedule.move" })).entries.length, 1);
  // a multi-event call that would cross the cap fails as a whole
  env.db.seed(C.HEAD_DOC, { ...head(), dayActors: { ...head().dayActors, "uid-bob": { n: 999, lastAuthTime: null } } });
  const seqBefore = head().seq;
  await assert.rejects(append(BOB, [{ type: "schedule.move" }, { type: "schedule.move" }]), chainError(429, C.FLOOD_MESSAGE));
  assert.equal(head().seq, seqBefore);
  assert.equal(head().dayActors["uid-bob"].n, 999);
  // the owner's cap is 3,000: past 1,000 they go on (looped), at 3,000 they stop
  fresh();
  for (let i = 1; i <= C.OWNER_DAILY_CAP; i++) await C.appendAuditNow(OWNER, { type: "schedule.move", details: { i } }, { db: env.db, keys: KEYS1 });
  assert.equal(head().dayActors["uid-owner"].n, 3_000);
  await assert.rejects(C.appendAuditNow(OWNER, { type: "schedule.move" }, { db: env.db, keys: KEYS1 }), chainError(429, C.FLOOD_MESSAGE));
  // even at their cap the owner can sign in, run the integrity check and change Settings › System
  const now = (event) => C.appendAuditNow(OWNER, event, { db: env.db, keys: KEYS1 });
  assert.equal((await now({ type: "auth.sign_in", authTime: 1_760_000_000 })).entries.length, 1);
  assert.equal((await now({ type: "audit.verified", details: { ok: true } })).entries.length, 1);
  assert.equal((await now({ type: "settings.email", details: { fp: "…a1b2" } })).entries.length, 1);
  assert.equal(head().dayActors["uid-owner"].n, 3_003);
  // someone else at their own cap gets no exemption for a settings change
  fresh();
  seedHead({ dayActors: { "uid-ann": { n: C.ACTOR_DAILY_CAP, lastAuthTime: null } }, dayCount: C.ACTOR_DAILY_CAP, seq: 0 });
  await assert.rejects(append(ANN, { type: "settings.email_reply_to" }), chainError(429, C.FLOOD_MESSAGE));
  assertChainOk(env, "3,003 owner entries");
  assert.equal(C.ACTOR_DAILY_CAP, 1_000);
  assert.equal(C.OWNER_DAILY_CAP, 3_000);
});

test("the global cap, looped: past 5,000 entries a day everything is refused except the owner's sign-in, the integrity check and Settings", async () => {
  fresh();
  const c0 = counts();
  for (let a = 0; a < 5; a++) for (let i = 1; i <= 1_000; i++) await C.appendAuditNow(staff(a), { type: "schedule.move", details: { i } }, { db: env.db, keys: KEYS1 });
  assert.deepEqual(since(c0), { reads: 5_000, writes: 10_000 }, "the most the chain itself can write in a day: 5,000 entries + their head writes");
  assert.equal(head().dayCount, 5_000);
  const before = snapshot(env);
  await assert.rejects(append(staff(9), { type: "schedule.move" }), chainError(429, C.FLOOD_MESSAGE)); // a fresh person
  await assert.rejects(append(OWNER, { type: "schedule.move" }), chainError(429, C.FLOOD_MESSAGE)); // the owner's other actions too
  await assert.rejects(append(ANN, { type: "auth.sign_in", authTime: 1 }), chainError(429, C.FLOOD_MESSAGE)); // a staff sign-in is not exempt
  await assert.rejects(append(OWNER, { type: "data.export" }), chainError(429, C.FLOOD_MESSAGE));
  assertUnchanged(before, env, "refused past the global cap");
  // a denied sign-in past the global cap is counted, never refused and never an entry (it is denied either way)
  const denied = await append(OUTSIDER, { type: "auth.sign_in_denied", details: { reason: "no_access" } });
  assert.equal(denied.entries.length, 0);
  assert.equal(head().deniedToday, 1);
  assert.equal(head().seq, 5_000);
  // the exempt ones are written, and still counted
  assert.equal((await append(OWNER, { type: "auth.sign_in", authTime: 1_760_000_000 })).entries.length, 1);
  assert.equal((await append(OWNER, { type: "audit.verified", details: { ok: true } })).entries.length, 1);
  assert.equal((await append(OWNER, { type: "settings.email", details: { fp: "…a1b2" } })).entries.length, 1);
  assert.equal((await append(OWNER, { type: "settings.model", details: { enabled: false } })).entries.length, 1);
  // a NON-owner's settings change (an editor's program recipients, a build-note opt-in) is NOT exempt: it is refused
  await assert.rejects(append(ANN, { type: "settings.email_program_recipients", details: { programs: 1 } }), chainError(429, C.FLOOD_MESSAGE));
  assert.equal(head().dayCount, 5_004);
  assert.equal(head().seq, 5_004);
  // a new Eastern day lifts the cap
  env.clock.set(NOW + DAY);
  const d = await append(staff(9), { type: "schedule.move" });
  assert.equal(d.entries.length, 1);
  assert.equal(head().day, "2026-10-23");
  assert.equal(head().dayCount, 1);
  assert.equal(C.GLOBAL_DAILY_CAP, 5_000);
});

test("denied sign-ins: 200 individual entries a day, then deniedToday counts with no entry; one per account per day; countOnly never writes one", async () => {
  fresh();
  const denied = { type: "auth.sign_in_denied", details: { domain: "example.com", reason: "no_access" } };
  const c0 = counts();
  for (let i = 1; i <= C.DENIED_DAILY_CAP; i++) assert.equal((await append(outsider(i), denied)).entries.length, 1);
  assert.deepEqual(since(c0), { reads: 200, writes: 400 });
  assert.equal(head().deniedToday, 200);
  assert.equal(head().seq, 200);
  // past 200: counted, one head write, no entry
  const c1 = counts();
  for (let i = 201; i <= 250; i++) assert.equal((await append(outsider(i), denied)).entries.length, 0);
  assert.deepEqual(since(c1), { reads: 50, writes: 50 });
  assert.equal(head().deniedToday, 250);
  assert.equal(head().seq, 200);
  assert.equal(entries().length, 200);
  // the same account again the same day: already on record, nothing counted, NOTHING written (the head read only)
  const c2 = counts();
  for (let i = 0; i < 300; i++) await append(outsider(i % 2 === 0 ? 7 : 233), denied);
  assert.deepEqual(since(c2), { reads: 300, writes: 0 }, "an outsider calling /api/me in a loop costs no writes");
  assert.equal(head().deniedToday, 250);
  assert.deepEqual(head().dayActors["uid-out7"], { n: 1, lastAuthTime: null, denied: true });
  assert.deepEqual(head().dayActors["uid-out233"], { n: 0, lastAuthTime: null, denied: true });
  // countOnly (the caller already knows this one is a repeat elsewhere) never writes an entry
  fresh();
  assert.equal((await append(OUTSIDER, { ...denied, countOnly: true })).entries.length, 0);
  assert.equal(head().deniedToday, 1);
  assert.equal(head().seq, 0);
  // a denied sign-in doesn't hide a later one that matters: the former owner, denied after acting today, is logged once
  fresh();
  await append({ ...OWNER, owner: undefined, role: "superadmin" }, { type: "schedule.move" });
  const formerOwner = { ...OWNER, owner: undefined, role: null };
  assert.equal((await append(formerOwner, { ...denied, details: { reason: "ownership_transferred" } })).entries.length, 1);
  assert.equal((await append(formerOwner, { ...denied, details: { reason: "ownership_transferred" } })).entries.length, 0);
  // the next Eastern day the account is logged again
  env.clock.set(NOW + DAY);
  assert.equal((await append(formerOwner, denied)).entries.length, 1);
  assert.equal(C.DENIED_DAILY_CAP, 200);
});

test("dayActors is bounded to 500 people a day: the 501st is counted in dayCount only and never refused", async () => {
  fresh();
  for (let i = 0; i < C.DAY_ACTORS_MAX; i++) await append(staff(i), { type: "schedule.move" });
  assert.equal(Object.keys(head().dayActors).length, 500);
  const extra = staff(500);
  const r = await append(extra, { type: "schedule.move" });
  assert.equal(r.entries.length, 1);
  assert.equal(Object.keys(head().dayActors).length, 500);
  assert.equal(head().dayActors["uid-staff500"], undefined);
  assert.equal(head().dayCount, 501);
  for (let i = 0; i < 3; i++) await append(extra, { type: "schedule.move" });
  assert.equal(head().dayCount, 504);
  assert.equal(Object.keys(head().dayActors).length, 500);
  // an untracked person isn't refused even far past 1,000 (the global cap still bounds the day)
  env.db.seed(C.HEAD_DOC, { ...head(), dayCount: 4_000 });
  for (let i = 0; i < 3; i++) assert.equal((await append(extra, { type: "schedule.move" })).entries.length, 1);
  // a known person still counts, and their sign-in memo still works
  await append(staff(7), { type: "auth.sign_in", authTime: 5 });
  assert.deepEqual(head().dayActors["uid-staff7"], { n: 2, lastAuthTime: 5 });
  assert.equal((await append(staff(7), { type: "auth.sign_in", authTime: 5 })).entries.length, 0);
  assert.equal(C.DAY_ACTORS_MAX, 500);
});

test("a new Eastern day resets the counters (not the chain), including across the DST changes (round 6.1 fix 5)", async () => {
  // 23:59:59.999 EDT on Oct 21 is 03:59:59.999Z on Oct 22; midnight EDT is 04:00:00.000Z
  assert.equal(C.chainDay(Date.UTC(2026, 9, 22, 3, 59, 59, 999)), "2026-10-21");
  assert.equal(C.chainDay(Date.UTC(2026, 9, 22, 4, 0, 0, 0)), "2026-10-22");
  // DST ends on the first Sunday of November (Nov 1, 2026, at 2:00 EDT): midnight Eastern on Nov 2 is 05:00Z (EST),
  // no longer 04:00Z
  assert.equal(C.chainDay(Date.UTC(2026, 10, 2, 4, 59, 59, 999)), "2026-11-01");
  assert.equal(C.chainDay(Date.UTC(2026, 10, 2, 5, 0, 0, 0)), "2026-11-02");
  // the 25-hour day itself: 1:30 AM happens twice on Nov 1 and both are Nov 1
  assert.equal(C.chainDay(Date.UTC(2026, 10, 1, 5, 30)), "2026-11-01"); // 1:30 EDT
  assert.equal(C.chainDay(Date.UTC(2026, 10, 1, 6, 30)), "2026-11-01"); // 1:30 EST
  // DST starts on the second Sunday of March (Mar 8, 2026, at 2:00 EST): midnight Eastern on Mar 9 is 04:00Z (EDT) again
  assert.equal(C.chainDay(Date.UTC(2026, 2, 9, 3, 59, 59, 999)), "2026-03-08");
  assert.equal(C.chainDay(Date.UTC(2026, 2, 9, 4, 0, 0, 0)), "2026-03-09");
  assert.equal(C.chainDay(Date.UTC(2026, 2, 8, 4, 59, 59, 999)), "2026-03-07");
  assert.equal(C.chainDay(Date.UTC(2026, 2, 8, 5, 0, 0, 0)), "2026-03-08");
  // New Year's in Eastern time, while UTC is already on Jan 1
  assert.equal(C.chainDay(Date.UTC(2027, 0, 1, 4, 59, 59, 999)), "2026-12-31");
  assert.equal(C.chainDay(Date.UTC(2027, 0, 1, 5, 0, 0, 0)), "2027-01-01");
  assert.equal(C.CHAIN_TZ, "America/New_York");
  // the Spark quota's day is still Pacific (purge.ts's daily share of deletes counts on it): between midnight and
  // 3 AM Eastern the cap day is already the new one while the quota day is not
  assert.equal(C.SPARK_TZ, "America/Los_Angeles");
  assert.equal(C.pacificDay(Date.UTC(2026, 9, 22, 4, 0, 0, 0)), "2026-10-21");
  assert.equal(C.pacificDay(Date.UTC(2026, 9, 22, 6, 59, 59, 999)), "2026-10-21");
  assert.equal(C.pacificDay(Date.UTC(2026, 9, 22, 7, 0, 0, 0)), "2026-10-22");
  assert.notEqual(C.chainDay(Date.UTC(2026, 9, 22, 5, 0, 0, 0)), C.pacificDay(Date.UTC(2026, 9, 22, 5, 0, 0, 0)));
  assert.equal(C.chainDay(Date.UTC(2026, 9, 22, 7, 0, 0, 0)), C.pacificDay(Date.UTC(2026, 9, 22, 7, 0, 0, 0)));

  fresh(Date.UTC(2026, 10, 2, 4, 59, 59, 0)); // still Nov 1 in Eastern time (EST)
  await append(ANN, { type: "schedule.move" });
  await append(OUTSIDER, { type: "auth.sign_in_denied" });
  env.db.seed(C.HEAD_DOC, { ...head(), dayCount: 40, deniedToday: 3, dayActors: { "uid-ann": { n: 40, lastAuthTime: 123 } } });
  const lastHash = head().hash;
  env.clock.set(Date.UTC(2026, 10, 2, 5, 0, 0, 0)); // midnight EST, Nov 2
  const r = await append(ANN, { type: "schedule.move" });
  const h = head();
  assert.equal(h.day, "2026-11-02");
  assert.equal(h.dayCount, 1);
  assert.equal(h.deniedToday, 0);
  assert.deepEqual(h.dayActors, { "uid-ann": { n: 1, lastAuthTime: null } });
  assert.equal(h.seq, 3); // the sequence never resets
  assert.equal(r.entries[0].prevHash, lastHash); // and neither does the chain
  assert.equal(r.entries[0].at, "2026-11-02T05:00:00.000Z");
  // one second before midnight the old day's counters still apply, at midnight they don't (a person at their cap too)
  fresh(Date.UTC(2026, 9, 22, 3, 59, 59, 0));
  seedHead({ day: "2026-10-21", dayCount: 5_000, dayActors: { "uid-ann": { n: 1_000, lastAuthTime: null } } });
  await assert.rejects(append(ANN, { type: "schedule.move" }), chainError(429));
  await assert.rejects(append(BOB, { type: "schedule.move" }), chainError(429));
  env.clock.set(Date.UTC(2026, 9, 22, 4, 0, 0, 0));
  assert.equal((await append(ANN, { type: "schedule.move" })).entries.length, 1);
  assert.equal(head().dayActors["uid-ann"].n, 1);
  // and on the spring-forward day (Mar 8, 2026, a 23-hour day) the reset is at 05:00Z before and 04:00Z after
  fresh(Date.UTC(2026, 2, 8, 4, 59, 0, 0));
  seedHead({ day: "2026-03-07", dayCount: 5_000 });
  await assert.rejects(append(ANN, { type: "schedule.move" }), chainError(429));
  env.clock.set(Date.UTC(2026, 2, 8, 5, 0, 0, 0));
  assert.equal((await append(ANN, { type: "schedule.move" })).entries.length, 1);
  assert.equal(head().day, "2026-03-08");
  // the words say which day it is
  assert.equal(C.FLOOD_MESSAGE, "You've reached today's activity limit; it resets at midnight Eastern time.");
});

test("sign-in dedupe: the same auth_time is the same session (no second entry, no write); a new auth_time is a new sign-in", async () => {
  fresh();
  const signIn = (actor, authTime) => append(actor, { type: "auth.sign_in", authTime, details: { role: actor.role } });
  assert.equal((await signIn(ANN, 1_760_000_000)).entries.length, 1);
  assert.equal(head().dayActors["uid-ann"].lastAuthTime, 1_760_000_000);
  const c0 = counts();
  const again = await signIn(ANN, 1_760_000_000);
  assert.equal(again.entries.length, 0);
  assert.deepEqual(since(c0), { reads: 1, writes: 0 }, "a reload of the same session reads the head and writes nothing");
  assert.equal(head().seq, 1);
  assert.deepEqual(head().dayActors["uid-ann"], { n: 1, lastAuthTime: 1_760_000_000 });
  const later = await signIn(ANN, 1_760_003_600);
  assert.equal(later.entries.length, 1);
  assert.equal(head().dayActors["uid-ann"].lastAuthTime, 1_760_003_600);
  // going back to an older session's auth_time is a new entry too (only the last one is remembered)
  assert.equal((await signIn(ANN, 1_760_000_000)).entries.length, 1);
  // the memo is per person
  assert.equal((await signIn(BOB, 1_760_003_600)).entries.length, 1);
  // a sign-in without an auth_time is never deduped
  assert.equal((await append(ANN, { type: "auth.sign_in" })).entries.length, 1);
  assert.equal((await append(ANN, { type: "auth.sign_in" })).entries.length, 1);
  // a new Eastern day forgets the memo: the first sign-in of the day is logged again (and the reset is written)
  env.clock.set(NOW + DAY);
  assert.equal((await signIn(ANN, 1_760_000_000)).entries.length, 1);
  // a sign-in by the owner is remembered too
  assert.equal((await signIn(OWNER, 7)).entries.length, 1);
  assert.equal((await signIn(OWNER, 7)).entries.length, 0);
  // in one call with another event, only the deduped sign-in is skipped
  const both = await append(ANN, [{ type: "auth.sign_in", authTime: 1_760_000_000 }, { type: "data.export" }]);
  assert.deepEqual(
    both.entries.map((e) => e.type),
    ["data.export"],
  );
  const v = await C.verifyChain(env.db, KEYS1);
  assert.equal(v.ok, true);
  assert.equal(v.verifiedThrough, head().seq);
});

// ---------- fail closed ----------
test("fail closed: no AUDIT_HMAC_KEYS is ChainError 503 with no writes; a throwing head write (quota, code 8) writes nothing", async () => {
  fresh();
  await append(ANN, { type: "schedule.move" });
  const before = snapshot(env);
  const w = env.db.writes;
  await assert.rejects(append(ANN, { type: "schedule.move" }, { keys: null }), chainError(503, C.CHAIN_KEY_MISSING));
  assertUnchanged(before, env, "no key");
  assert.equal(env.db.writes, w);
  // through the environment, as production reads it: every logged action refused, the head untouched
  const saved = process.env.AUDIT_HMAC_KEYS;
  for (const missing of [undefined, "", "k1:short", "not a key at all"]) {
    if (missing === undefined) delete process.env.AUDIT_HMAC_KEYS;
    else process.env.AUDIT_HMAC_KEYS = missing;
    try {
      await assert.rejects(C.appendAuditNow(ANN, { type: "schedule.move" }, { db: env.db }), chainError(503, C.CHAIN_KEY_MISSING));
      assert.equal(C.chainKeys(), null);
    } finally {
      process.env.AUDIT_HMAC_KEYS = saved;
    }
  }
  assertUnchanged(before, env, "no key in the env");
  // a business transaction whose append fails commits nothing of its own either
  await assert.rejects(
    env.db.runTransaction(async (tx) => {
      await tx.get(env.db.doc("terms/t1"));
      await C.appendAudit(tx, ANN, { type: "term.created" }, { db: env.db, keys: null });
      tx.set(env.db.doc("terms/t1"), { name: "never" });
    }),
    /AUDIT_HMAC_KEYS/,
  );
  assertUnchanged(before, env, "a business transaction without a key");
  // the head write throws the daily quota at commit (the store's commit is all or nothing, like Firestore's)
  const restore = failWrites(env, (p) => p === C.HEAD_DOC, quotaError());
  try {
    await assert.rejects(append(ANN, { type: "schedule.move" }), (err) => err.code === 8);
    await assert.rejects(
      env.db.runTransaction(async (tx) => {
        await tx.get(env.db.doc("terms/t1"));
        await C.appendAudit(tx, ANN, { type: "term.created" }, { db: env.db, keys: KEYS1 });
        tx.set(env.db.doc("terms/t1"), { name: "never" });
      }),
      (err) => err.code === 8,
    );
  } finally {
    restore();
  }
  assertUnchanged(before, env, "a throwing head write");
  assert.equal(env.db.writes, w);
  // and a write that throws as it is staged (a wrapped transaction): the same, nothing lands
  const throwingSet = (tx) => ({ get: (r) => tx.get(r), create: (r, d) => tx.create(r, d), set: () => { throw quotaError(); } });
  await assert.rejects(env.db.runTransaction((tx) => C.appendAudit(throwingSet(tx), ANN, { type: "schedule.move" }, { db: env.db, keys: KEYS1 })), (err) => err.code === 8);
  assertUnchanged(before, env, "a head write that throws when staged");
  // the route answers: 503 with the quota message, 503 with the key message
  const res = errorResponse(quotaError());
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: QUOTA_MESSAGE });
  const noKey = errorResponse(new C.ChainError(503, C.CHAIN_KEY_MISSING));
  assert.equal(noKey.status, 503);
  assert.deepEqual(await noKey.json(), { error: C.CHAIN_KEY_MISSING });
});

// ---------- through real routes: a download's appendAuditNow, a business transaction's ABORTED, sign-in spam ----------
const API = new URL("../app/api/", import.meta.url);
const R = {
  me: await import(new URL("me/route.ts", API).href),
  file: await import(new URL("files/[id]/route.ts", API).href),
  versions: await import(new URL("terms/[termId]/runs/[runId]/versions/route.ts", API).href),
  verify: await import(new URL("owner/audit/verify/route.ts", API).href),
  system: await import(new URL("owner/system/route.ts", API).href),
};
function world() {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  forgetPending();
  return env;
}
const call = (mod, method, opts = {}) => fx.call(mod, method, opts, env);
const download = () => call(R.file, "GET", { email: fx.ERIN, params: { id: "fbida" }, path: "/api/files/fbida" });
const lock = () =>
  call(R.versions, "POST", {
    email: fx.ERIN,
    params: { termId: "t1", runId: "r1" },
    path: "/api/terms/t1/runs/r1/versions",
    body: { kind: "lock", baseVersionId: env.db.read("terms/t1/runs/r1").headVersionId, reason: "keep it", change: { student: "x00000001", course: "95-703" } },
  });

test("routes: a download whose chain write fails answers 503 in plain words and sends no file; ABORTED on an edit is 503 'try again'", async () => {
  world();
  const ok = await download();
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json, null, "the file itself");
  const isChain = (p) => p === C.HEAD_DOC || p.startsWith(`${C.CHAIN_COLLECTION}/`);
  for (const [err, message] of [
    [abortedError(), C.CHAIN_WRITE_FAILED],
    [new Error("14 UNAVAILABLE"), C.CHAIN_WRITE_FAILED],
    [quotaError(), QUOTA_MESSAGE],
  ]) {
    const before = snapshot(env);
    const restore = failWrites(env, isChain, err);
    try {
      const { result: refused } = await quietly(download);
      assert.equal(refused.status, 503, refused.text);
      assert.deepEqual(refused.json, { error: message }, "JSON, not the file's bytes");
      assert.ok(!refused.text.includes("PK fake workbook"));
    } finally {
      restore();
    }
    assertUnchanged(before, env, `a download whose entry failed (${message})`);
    assert.ok(!snapshot(env).has(entryPath(2)), "no entry for the refused download");
  }
  // an edit whose transaction loses to other writers past the retries (ABORTED at commit): nothing changes, 503
  const before = snapshot(env);
  const restore = failWrites(env, (p) => p === C.HEAD_DOC, abortedError());
  let edit;
  try {
    edit = (await quietly(lock)).result;
  } finally {
    restore();
  }
  assert.equal(edit.status, 503, edit.text);
  assert.deepEqual(edit.json, { error: "The database was busy, so nothing was changed. Please try again." });
  assertUnchanged(before, env, "an aborted edit");
  const retried = await lock();
  assert.equal(retried.status, 201, retried.text);
  assertChainOk(env, "after the retry");
});

test("§9.23 sign-in spam: one outsider calling the full /api/me 100 times is one chain entry and costs the chain no further writes", async () => {
  world();
  const spammer = "spammer@example.com";
  const first = await meter(env, () => call(R.me, "GET", { email: spammer, path: "/api/me" }));
  assert.equal(first.result.status, 200);
  assert.equal(first.result.json.role, null);
  const chainWrites = (m) => m.written.filter((p) => p === C.HEAD_DOC || p.startsWith(`${C.CHAIN_COLLECTION}/`)).length;
  assert.equal(chainWrites(first), 2, "the first denied sign-in: its entry and the head");
  const rest = await meter(env, async () => {
    for (let i = 0; i < 99; i++) {
      forgetNoAccess(spammer);
      const r = await call(R.me, "GET", { email: spammer, path: "/api/me" });
      assert.equal(r.status, 200);
    }
  });
  assert.equal(chainWrites(rest), 0, "99 more: no chain writes");
  assert.equal(env.db.list(C.CHAIN_COLLECTION).filter((e) => e.type === "auth.sign_in_denied").length, 1);
  assert.equal(head().deniedToday, 1);
  console.log(`# measured: sign-in spam, first full /api/me ${first.reads} reads / ${first.writes} writes; the next 99: ${rest.reads} reads / ${rest.writes} writes in all (${[...new Set(rest.written.map((p) => p.split("/")[0]))].join(", ") || "nothing"})`);
});

// ---------- status ----------
test("chainStatus: today's counts, people at their cap, the size estimate (seq × 1,200 bytes) and the 600 MB warning", async () => {
  fresh();
  const r0 = env.db.reads;
  const empty = await C.chainStatus(env.db, NOW);
  assert.equal(env.db.reads - r0, 1);
  assert.deepEqual(empty, {
    seq: 0,
    day: "2026-10-22",
    dayCount: 0,
    deniedToday: 0,
    actorsAtCap: 0,
    globalCapReached: false,
    estimatedBytes: 0,
    sizeWarning: false,
    keyConfigured: true,
    signingKeyId: "t1",
  });
  await chainOf(3);
  const live = await C.chainStatus(env.db, NOW);
  assert.deepEqual([live.seq, live.dayCount, live.estimatedBytes], [3, 3, 3_600]);
  seedHead({ seq: 524_287, hash: fakeHash("x"), dayCount: 12, deniedToday: 3, dayActors: { "uid-ann": { n: 1_000, lastAuthTime: null }, "uid-bob": { n: 2, lastAuthTime: null } } });
  const s = await C.chainStatus(env.db, NOW);
  assert.equal(s.seq, 524_287);
  assert.equal(s.dayCount, 12);
  assert.equal(s.deniedToday, 3);
  assert.equal(s.actorsAtCap, 1);
  assert.equal(s.globalCapReached, false);
  assert.equal(s.estimatedBytes, 524_287 * 1_200);
  assert.equal(s.sizeWarning, false);
  seedHead({ seq: 524_288, hash: fakeHash("y"), dayCount: 5_000 });
  const warn = await C.chainStatus(env.db, NOW);
  assert.equal(warn.estimatedBytes, 629_145_600); // 600 MB exactly
  assert.equal(warn.sizeWarning, true);
  assert.equal(warn.globalCapReached, true);
  assert.equal(C.ENTRY_BYTES_ESTIMATE, 1_200);
  assert.equal(C.CHAIN_SIZE_WARN_BYTES, 600 * 1024 * 1024);
  // yesterday's head counts as zero today (the size doesn't)
  seedHead({ seq: 10, hash: fakeHash("z"), day: "2026-10-21", dayCount: 9, deniedToday: 2, dayActors: { "uid-ann": { n: 1_000, lastAuthTime: null } } });
  const stale = await C.chainStatus(env.db, NOW);
  assert.deepEqual([stale.seq, stale.dayCount, stale.deniedToday, stale.actorsAtCap, stale.globalCapReached, stale.estimatedBytes], [10, 0, 0, 0, false, 12_000]);
  const saved = process.env.AUDIT_HMAC_KEYS;
  delete process.env.AUDIT_HMAC_KEYS;
  try {
    const noKey = await C.chainStatus(env.db, NOW);
    assert.equal(noKey.keyConfigured, false);
    assert.equal(noKey.signingKeyId, null);
  } finally {
    process.env.AUDIT_HMAC_KEYS = saved;
  }
  assert.ok(!JSON.stringify(s).includes("uid-ann"), "counts, never who");
});

// ---------- contention and timing ----------
test("20 parallel appends (Promise.all): no fork, no gap, no lost entry; those past the retries fail closed and land on a retry", async (t) => {
  fresh();
  // The in-memory store is optimistic like Firestore's client: a transaction whose head read changed under it re-runs,
  // 5 attempts, then ABORTED. With no backoff between attempts every round of 20 simultaneous appends commits a few and
  // the rest give up; each of those is a clean 503 that wrote nothing, and pressing again lands it. (Firestore's server
  // SDK locks and backs off between attempts; the emulator's 20-in-parallel numbers are the live tests'.)
  let pending = Array.from({ length: 20 }, (_, i) => i);
  const rounds = [];
  while (pending.length) {
    const { result: results } = await quietly(() => Promise.allSettled(pending.map((i) => C.appendAuditNow(ANN, { type: "schedule.move", details: { i } }, { db: env.db }))));
    for (const r of results) if (r.status === "rejected") assert.ok(chainError(503, C.CHAIN_WRITE_FAILED)(r.reason), String(r.reason));
    const landed = results.filter((r) => r.status === "fulfilled").length;
    assert.ok(landed >= 1, "every round commits at least one");
    rounds.push(landed);
    pending = pending.filter((_, k) => results[k].status === "rejected");
    // after every round: contiguous from 1, linked, the head on the last entry
    assertChainOk(env, `after round ${rounds.length}`);
  }
  assert.deepEqual(
    entries().map((e) => e.seq),
    Array.from({ length: 20 }, (_, i) => i + 1),
  );
  assert.deepEqual(entries().map((e) => e.details.i).sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i), "every append landed exactly once");
  assert.equal(head().seq, 20);
  assert.equal(head().dayCount, 20);
  assert.equal(head().dayActors["uid-ann"].n, 20);
  const v = await C.verifyChain(env.db, C.chainKeys());
  assert.equal(v.ok, true);
  assert.equal(v.verifiedThrough, 20);
  t.diagnostic(`in-memory, 20 parallel appends: committed per round ${rounds.join(", ")}; ${env.db.aborts} attempts re-run`);
  console.log(`# measured: 20 parallel appends in the in-memory store commit ${rounds.join(" + ")} over ${rounds.length} rounds (${env.db.aborts} attempts re-run on a changed head)`);
});

test("baseline: p50/p95 of 20 sequential appends in the in-memory store (the emulator numbers are the live tests')", async (t) => {
  fresh();
  // warm up the code paths once, so the first sample isn't the module's first run
  await C.appendAuditNow(BOB, { type: "schedule.move" }, { db: env.db });
  const times = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    await runWithRequestContext(CTX, () => C.appendAuditNow(ANN, { type: "schedule.move", details: { i } }, { db: env.db }));
    times.push(performance.now() - t0);
  }
  const sorted = [...times].sort((a, b) => a - b);
  const p = (q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
  assert.equal(head().seq, 21);
  assert.ok(sorted.every((ms) => Number.isFinite(ms) && ms >= 0));
  const line = `in-memory append, 20 sequential: p50 ${p(0.5).toFixed(3)} ms, p95 ${p(0.95).toFixed(3)} ms, max ${sorted[19].toFixed(3)} ms`;
  t.diagnostic(line);
  console.log(`# measured: ${line}`);
});

// ---------- §9.21 / §3.4: append-only, by construction ----------
test("guard: only the chain modules name the audit_chain collection, and they only ever create an entry (no set, update or delete)", async () => {
  const { readdirSync, readFileSync: read, statSync } = await import("node:fs");
  const root = new URL("../../", import.meta.url);
  const walk = (dir) =>
    readdirSync(new URL(dir, root)).flatMap((name) => {
      const rel = `${dir}${name}`;
      if (name === "node_modules" || name === "__pycache__" || name.startsWith(".")) return [];
      return statSync(new URL(rel, root)).isDirectory() ? walk(`${rel}/`) : [rel];
    });
  const isTest = (f) => /\.test\.mjs$/.test(f) || /(^|\/)(chain-test|test-firestore|ts-resolve)\.mjs$/.test(f);
  const sources = ["src/", "api/", "scheduler/", "scripts/"].flatMap(walk).filter((f) => /\.(ts|tsx|mjs|js|cjs|py)$/.test(f) && !isTest(f));
  // naming it: the literal, or the CHAIN_COLLECTION constant the scripts import (security T1.7 widened the net: the
  // constant used to go unseen here)
  const COLLECTION = /["'`]audit_chain["'`/]|\bCHAIN_COLLECTION\b/;
  const naming = sources.filter((f) => COLLECTION.test(read(new URL(f, root), "utf8")));
  // the read-only scripts may name it too: the export (§3.6) and the encrypted backup (security T1.7); round 10 (O3): and
  // the platform operator's Monitor, which reads the newest entries to project them; nothing else may
  const READERS = ["scripts/audit-export.mjs", "scripts/backup-export.mjs", "src/lib/monitor-chain.ts"];
  assert.deepEqual(naming.filter((f) => !READERS.includes(f)).sort(), ["scheduler/audit_chain.py", "src/lib/audit-chain.ts"]);
  assert.deepEqual(naming.filter((f) => READERS.includes(f)).sort(), READERS, "both readers are seen by this guard");
  for (const f of naming) {
    const lines = read(new URL(f, root), "utf8").split("\n");
    const touching = lines.filter((l) => /CHAIN_COLLECTION|audit_chain["'`/]/.test(l) && /\.(set|update|delete|create|add|remove)\s*\(/.test(l));
    if (READERS.includes(f)) {
      assert.deepEqual(touching, [], `${f} writes nothing to the chain`);
      assert.doesNotMatch(lines.join("\n"), /\.(set|update|create)\(|runTransaction|\.batch\(\)|bulkWriter/, `${f} writes nothing at all`);
    } else {
      assert.ok(touching.length >= 1, `${f} creates entries`);
      for (const l of touching) assert.match(l, /\.create\(\s*(db|store)\.collection\(CHAIN_COLLECTION\)\.(doc|document)\(/, `${f}: ${l.trim()}`);
    }
    assert.doesNotMatch(lines.join("\n"), /\.delete\(\s*\)|recursiveDelete|listDocuments/, `${f} deletes nothing`);
  }
});

// ---------- §9.23: download spam through the real route, looped to the cap ----------
test("§9.23 download spam: 1,000 downloads by one person are 1,000 entries; the 1,001st is refused (429) with no file and no write", async () => {
  world();
  const m = await meter(env, async () => {
    for (let i = 0; i < C.ACTOR_DAILY_CAP; i++) {
      const r = await download();
      assert.equal(r.status, 200, r.text);
    }
  });
  const chainWrites = m.written.filter((p) => p === C.HEAD_DOC || p.startsWith(`${C.CHAIN_COLLECTION}/`)).length;
  assert.equal(chainWrites, 2_000, "an entry and a head write per download");
  assert.equal(head().seq, 1_000);
  const refused = await meter(env, () => download());
  assert.equal(refused.result.status, 429);
  assert.deepEqual(refused.result.json, { error: C.FLOOD_MESSAGE });
  assert.equal(refused.writes, 0, "refused: nothing written");
  assert.ok(!refused.result.text.includes("PK fake workbook"));
  // someone else in the same workspace still downloads
  forgetNoAccess(fx.ED);
  const ed = await call(R.file, "GET", { email: fx.ED, params: { id: "fbida" }, path: "/api/files/fbida" });
  assert.equal(ed.status, 200, ed.text);
  assertChainOk(env, "after the download spam");
  console.log(`# measured: download spam, 1,000 downloads ${m.reads} reads / ${m.writes} writes in all (${(m.reads / 1_000).toFixed(1)} / ${(m.writes / 1_000).toFixed(1)} each); the refused 1,001st ${refused.reads} reads / ${refused.writes} writes`);
});

// ---------- the owner's sentences ----------
test("the owner's sentences name an entry number and nothing else: never an email, IP, device, type or detail", async () => {
  fresh();
  const secrets = ["ann@example.edu", "uid-ann", "203.0.113.7", "s3cret-detail", "schedule.move", "Chrome", "Macintosh", "iad1::", "k1"];
  await runWithRequestContext(CTX, () =>
    append(ANN, [
      { type: "schedule.move", details: { note: "s3cret-detail" } },
      { type: "schedule.move", details: { note: "s3cret-detail" } },
      { type: "schedule.move", details: { note: "s3cret-detail" } },
      { type: "schedule.move", details: { note: "s3cret-detail" } },
    ]),
  );
  mutate(2, (e) => ({ ...e, details: { note: "edited" } }));
  remove(3);
  env.db.seed(C.HEAD_DOC, { ...head(), hash: fakeHash("stale") });
  const v = await C.verifyChain(env.db, KEYS1);
  assert.equal(v.ok, false);
  assert.deepEqual(kinds(v), ["2:hash", "4:gap", "4:head"]);
  assert.ok(!("entries" in v));
  const text = JSON.stringify(v.problems);
  for (const s of secrets) assert.ok(!text.includes(s), `the problems mention ${s}`);
  for (const p of v.problems) {
    const sentence = C.problemSentence(p);
    assert.match(sentence, /#\d/);
    for (const s of secrets) assert.ok(!sentence.includes(s), `${p.kind} sentence mentions ${s}`);
  }
  for (const kind of ["gap", "hash", "link", "head", "key"]) {
    const sentence = C.problemSentence({ seq: 1_204, kind });
    assert.ok(sentence.includes("1,204"), sentence);
    assert.doesNotMatch(sentence, /[{}"]/);
    for (const s of secrets) assert.ok(!sentence.includes(s));
  }
  assert.equal(C.problemSentence({ seq: 1_204, kind: "hash" }), "Entry #1,204 was changed after it was written.");
  assert.match(C.problemSentence({ seq: 7, kind: "key" }), /AUDIT_HMAC_KEYS/);
  // the checkpoint's sentences (round 6.1 fix 2): why it wasn't trusted, and that the walk starts over; no hash, no key
  for (const state of ["unsigned", "bad", "unknown_key", undefined]) {
    const sentence = C.problemSentence({ seq: 1_204, kind: "checkpoint", state });
    assert.match(sentence, /^The saved checkpoint/);
    assert.match(sentence, /from the first entry\.$/);
    assert.doesNotMatch(sentence, /[{}"]|[0-9a-f]{16}/);
    for (const s of secrets.filter((x) => x !== "k1")) assert.ok(!sentence.includes(s));
  }
  assert.match(C.problemSentence({ seq: 1, kind: "checkpoint", state: "unsigned" }), /wasn't signed by this server/);
  assert.match(C.problemSentence({ seq: 1, kind: "checkpoint", state: "bad" }), /signature doesn't match/);
  assert.match(C.problemSentence({ seq: 1, kind: "checkpoint", state: "unknown_key" }), /AUDIT_HMAC_KEYS is missing an older key/);
});

// ---------- round 6.1 fix 2: the signed checkpoint and the re-check from the first entry ----------
const CHECKPOINT_VECTORS_PATH = new URL("../../tests/fixtures/audit_checkpoint_vectors.json", import.meta.url);
/** [name, key hex, checkpoint]: the shapes the route stores (a first check, a re-check in progress with and without an
 *  earlier full walk, an empty log), signed with k1 and k2. Python signs the same bytes (tests/test_audit_chain.py). */
function checkpointVectors() {
  const specs = [
    ["first_check", K1, { seq: 42, hash: fakeHash("entry 42"), at: NOW_ISO, by: "owner@example.edu", lastFullAt: NOW_ISO, full: null }],
    ["re_check_in_progress", K1, { seq: 70_000, hash: fakeHash("entry 70000"), at: "2026-10-15T12:00:00.000Z", by: "owner@example.edu", lastFullAt: "2026-10-15T12:00:00.000Z", full: { seq: 2_000, hash: fakeHash("entry 2000"), startedAt: NOW_ISO } }],
    ["never_fully_walked", K2, { seq: 2_000, hash: fakeHash("entry 2000"), at: NOW_ISO, by: "owner@example.edu", lastFullAt: null, full: { seq: 2_000, hash: fakeHash("entry 2000"), startedAt: NOW_ISO } }],
    ["empty_log", K1, { seq: 0, hash: C.GENESIS_HASH, at: NOW_ISO, by: "owner@example.edu", lastFullAt: NOW_ISO, full: null }],
  ];
  return specs.map(([name, keyHex, checkpoint]) => ({ name, key_hex: keyHex, checkpoint, body: C.checkpointBody(checkpoint), sig: C.checkpointSig(checkpoint, Buffer.from(keyHex, "hex")) }));
}
const press = () => call(R.verify, "POST", { email: fx.SUPER, body: {}, path: "/api/owner/audit/verify" });
const status = () => call(R.system, "GET", { email: fx.SUPER, path: "/api/owner/system" });
const cpDoc = () => env.db.read(C.VERIFY_DOC);
const edit = (e) => ({ ...e, details: { ...e.details, edited: true } });
const verifiedEntries = () => entries().filter((e) => e.type === "audit.verified");
/** n entries signed with the env key (what the app writes), seeded directly with the head: cheap for thousands. */
function seedChain(n, keys = C.chainKeys()) {
  let prev = C.GENESIS_HASH;
  for (let seq = 1; seq <= n; seq++) {
    const entry = baseEntry({ seq, at: new Date(NOW - (n - seq) * 1000).toISOString(), type: "schedule.move", details: { i: seq }, prevHash: prev, keyId: keys.signing.id });
    const hash = C.entryHash(entry, keys.signing.key);
    env.db.seed(entryPath(seq), { ...entry, hash });
    prev = hash;
  }
  env.db.seed(C.HEAD_DOC, { seq: n, hash: prev, keyId: keys.signing.id, day: C.chainDay(env.clock.now()), dayCount: 0, dayActors: {}, deniedToday: 0 });
  return prev;
}

test("the checkpoint's signature (fix 2): HMAC over the canonical JSON of every field but keyId and sig, the vectors shared with Python, and every state checkCheckpoint can answer", () => {
  const computed = checkpointVectors();
  if (process.env.AUDIT_VECTORS_WRITE === "1") writeFileSync(CHECKPOINT_VECTORS_PATH, `${JSON.stringify(computed, null, 2)}\n`);
  const stored = JSON.parse(readFileSync(CHECKPOINT_VECTORS_PATH, "utf8"));
  assert.deepEqual(stored, computed);
  assert.ok(stored.length >= 4);
  for (const v of stored) {
    const key = Buffer.from(v.key_hex, "hex");
    const { seq, hash, at, by, lastFullAt, full } = v.checkpoint;
    assert.equal(canonicalJson({ seq, hash, at, by, lastFullAt, full }), v.body, v.name);
    assert.equal(createHmac("sha256", key).update(v.body).digest("hex"), v.sig, v.name);
    const keys = C.parseChainKeys(`kv:${v.key_hex}`);
    assert.equal(C.checkCheckpoint(C.signCheckpoint(v.checkpoint, keys), keys).state, "valid", v.name);
    assert.deepEqual(Object.keys(v.checkpoint).sort(), ["at", "by", "full", "hash", "lastFullAt", "seq"]);
  }
  assert.equal(new Set(stored.map((v) => v.sig)).size, stored.length);
  // every state
  const cp = { seq: 42, hash: fakeHash("42"), at: NOW_ISO, by: "owner@example.edu", lastFullAt: NOW_ISO, full: null };
  const ok = C.signCheckpoint(cp, KEYS12);
  assert.equal(ok.keyId, "k2");
  assert.match(ok.sig, /^[0-9a-f]{64}$/);
  assert.deepEqual(C.checkCheckpoint(ok, KEYS12), { state: "valid", checkpoint: cp });
  assert.deepEqual(C.checkCheckpoint(undefined, KEYS12), { state: "none", checkpoint: null });
  assert.equal(C.checkCheckpoint({}, KEYS12).state, "none");
  assert.equal(C.checkCheckpoint({ seq: "42", hash: cp.hash }, KEYS12).state, "none");
  assert.equal(C.checkCheckpoint({ seq: -1, hash: cp.hash }, KEYS12).state, "none");
  // the round 6 doc (seq, hash, at, by, nothing else): unsigned, with its fields readable for the report
  const legacy = C.checkCheckpoint({ seq: 42, hash: cp.hash, at: NOW_ISO, by: "owner@example.edu" }, KEYS12);
  assert.equal(legacy.state, "unsigned");
  assert.deepEqual(legacy.checkpoint, { ...cp, lastFullAt: null }, "a round 6 doc has never walked the whole log");
  assert.equal(C.checkCheckpoint({ ...ok, sig: undefined }, KEYS12).state, "unsigned");
  assert.equal(C.checkCheckpoint({ ...ok, keyId: undefined }, KEYS12).state, "unsigned");
  assert.equal(C.checkCheckpoint({ ...ok, keyId: "k9" }, KEYS12).state, "unknown_key");
  assert.equal(C.checkCheckpoint(ok, KEYS1).state, "unknown_key", "signed by k2, the server holds k1 only");
  assert.equal(C.checkCheckpoint(ok, null).state, "unknown_key");
  assert.equal(C.checkCheckpoint({ ...ok, sig: `${ok.sig.startsWith("0") ? "1" : "0"}${ok.sig.slice(1)}` }, KEYS12).state, "bad");
  assert.equal(C.checkCheckpoint({ ...ok, sig: "nonsense" }, KEYS12).state, "bad");
  assert.equal(C.checkCheckpoint({ ...ok, sig: "" }, KEYS12).state, "bad");
  // every signed field counts: moving the entry, its hash, the time, the person, the date of the last full walk or
  // the re-check's progress marker (to skip an edited entry) breaks the signature
  for (const patch of [
    { seq: 43 },
    { hash: fakeHash("43") },
    { at: "2026-10-23T00:00:00.000Z" },
    { by: "mallory@example.edu" },
    { lastFullAt: "2026-10-23T00:00:00.000Z" },
    { lastFullAt: null },
    { full: { seq: 2_000, hash: fakeHash("2000"), startedAt: NOW_ISO } },
  ]) {
    assert.equal(C.checkCheckpoint({ ...ok, ...patch }, KEYS12).state, "bad", JSON.stringify(patch));
  }
  const walking = C.signCheckpoint({ ...cp, full: { seq: 2_000, hash: fakeHash("2000"), startedAt: NOW_ISO } }, KEYS12);
  assert.equal(C.checkCheckpoint(walking, KEYS12).state, "valid");
  assert.equal(C.checkCheckpoint({ ...walking, full: { ...walking.full, seq: 3_000 } }, KEYS12).state, "bad");
  assert.equal(C.checkCheckpoint({ ...walking, full: null }, KEYS12).state, "bad");
  // after a rotation the older key still verifies; keyId and sig themselves are not in the signed text
  const older = C.signCheckpoint(cp, KEYS1);
  assert.equal(older.keyId, "k1");
  assert.equal(C.checkCheckpoint(older, KEYS12).state, "valid");
  assert.equal(C.checkpointSig({ ...cp, keyId: "zz", sig: "junk" }, KEYS1.signing.key), C.checkpointSig(cp, KEYS1.signing.key));
  assert.notEqual(C.checkpointSig(cp, KEYS1.signing.key), C.checkpointSig(cp, KEYS2.signing.key));
  // a checkpoint's signature is never an entry's hash: a known hash can't be pasted in as one
  assert.notEqual(C.checkpointSig(cp, KEYS1.signing.key), C.entryHash(baseEntry({ prevHash: cp.hash }), KEYS1.signing.key));
  assert.equal(C.FULL_WALK_DAYS, 7);
  assert.equal(C.fullWalkDue(null, NOW), true);
  assert.equal(C.fullWalkDue("not a date", NOW), true);
  assert.equal(C.fullWalkDue(NOW_ISO, NOW + 7 * DAY - 1), false);
  assert.equal(C.fullWalkDue(NOW_ISO, NOW + 7 * DAY), true);
});

test("fix 2 (1): an entry edited at or behind the checkpoint is invisible to the next press and found by the 7-day re-check from the first entry (the real [Check now] route)", async () => {
  world();
  env.clock.set(NOW);
  for (let i = 0; i < 6; i++) assert.equal((await download()).status, 200);
  const first = await press();
  assert.equal(first.status, 200, first.text);
  assert.deepEqual([first.json.ok, first.json.checkpoint, first.json.full, first.json.fullDone, first.json.from, first.json.verifiedThrough, first.json.lastFullAt], [true, "none", true, true, 0, 6, NOW_ISO]);
  // the stored checkpoint is signed with the server's key, and says when the whole log was last walked
  const doc = cpDoc();
  assert.equal(doc.keyId, "t1");
  assert.deepEqual([doc.seq, doc.lastFullAt, doc.full, doc.by], [6, NOW_ISO, null, fx.SUPER]);
  assert.equal(doc.sig, C.checkpointSig({ seq: doc.seq, hash: doc.hash, at: doc.at, by: doc.by, lastFullAt: doc.lastFullAt, full: doc.full }, C.chainKeys().signing.key));
  assert.equal(C.checkCheckpoint(doc, C.chainKeys()).state, "valid");
  // an entry behind the checkpoint edited in the database: a press an hour later resumes after the checkpoint and
  // does NOT see it (the documented limit), it only walks the first press's own entry
  const original3 = env.db.read(entryPath(3));
  mutate(3, edit);
  env.clock.advance(60 * 60 * 1000);
  const soon = await press();
  assert.deepEqual([soon.json.ok, soon.json.full, soon.json.from, soon.json.walked], [true, false, 6, 1]);
  // a millisecond short of 7 days: still from the checkpoint
  env.clock.set(NOW + 7 * DAY - 1);
  const almost = await press();
  assert.deepEqual([almost.json.ok, almost.json.full], [true, false]);
  const before = cpDoc();
  // 7 days after the last from-the-start walk, a press starts at the first entry and finds the edit
  env.clock.set(NOW + 7 * DAY);
  const week = await press();
  assert.equal(week.status, 200, week.text);
  assert.deepEqual([week.json.ok, week.json.chainOk, week.json.full, week.json.from, week.json.checkpoint], [false, false, true, 0, "valid"]);
  assert.deepEqual(kinds(week.json), ["3:hash"]);
  assert.equal(week.json.problems[0].text, "Entry #3 was changed after it was written.");
  // a problem never moves the checkpoint, so the next press reports it again
  assert.deepEqual(cpDoc(), before);
  assert.deepEqual(kinds((await press()).json), ["3:hash"]);
  // the entry put back as it was: the walk completes, the date of the whole-log check moves, the checkpoint is the head
  env.db.seed(entryPath(3), original3);
  const restored = await press();
  assert.deepEqual([restored.json.ok, restored.json.full, restored.json.fullDone, restored.json.lastFullAt, restored.json.verifiedThrough], [true, true, true, new Date(NOW + 7 * DAY).toISOString(), head().seq - 1]);
  // AT the checkpoint: the checkpoint entry itself edited is just as invisible to a resume, and found a week later
  const at = cpDoc().seq;
  mutate(at, edit);
  env.clock.advance(60 * 60 * 1000);
  assert.equal((await press()).json.ok, true, "the entry the checkpoint names is not re-read by a resume");
  env.clock.advance(7 * DAY);
  assert.deepEqual(kinds((await press()).json), [`${at}:hash`]);
  // every press left an audit.verified entry saying what it did (the checkpoint's state, from the start or not)
  assert.deepEqual(
    verifiedEntries().map((e) => [e.details.checkpoint, e.details.full, e.details.fullDone, e.details.problems]),
    [["none", true, true, 0], ["valid", false, false, 0], ["valid", false, false, 0], ["valid", true, false, 1], ["valid", true, false, 1], ["valid", true, true, 0], ["valid", false, false, 0], ["valid", true, false, 1]],
  );
});

test("fix 2 (2): a checkpoint moved past an edited entry WITHOUT the key (no signature, a wrong one, an unknown key id, the round 6 doc) is ignored: the press walks from the first entry, finds the edit and reports the checkpoint; a clean walk then replaces it with a signed one", async () => {
  world();
  env.clock.set(NOW);
  for (let i = 0; i < 6; i++) assert.equal((await download()).status, 200);
  assert.equal((await press()).json.ok, true);
  const original2 = env.db.read(entryPath(2));
  mutate(2, edit);
  const N = head().seq; // 7: six downloads and the press's own entry
  const realHash = env.db.read(entryPath(N)).hash;
  const forged = { seq: N, hash: realHash, at: NOW_ISO, by: fx.SUPER, lastFullAt: NOW_ISO, full: null };
  const variants = [
    ["no signature", forged, "unsigned"],
    ["a wrong signature", { ...forged, keyId: "t1", sig: "ab".repeat(32) }, "bad"],
    ["a signature under an unknown key id", C.signCheckpoint(forged, C.parseChainKeys(`zz:${K2}`)), "unknown_key"],
    ["the round 6 doc (seq, hash, at, by)", { seq: N, hash: realHash, at: NOW_ISO, by: fx.SUPER }, "unsigned"],
  ];
  for (const [what, doc, state] of variants) {
    env.db.seed(C.VERIFY_DOC, doc);
    // resumed after {seq, hash} as the round 6 code did, this walk would be clean: the edit at #2 is behind it
    assert.equal((await C.verifyChain(env.db, C.chainKeys(), { checkpoint: { seq: N, hash: realHash } })).ok, true, `${what}: what a resume would say`);
    const r = await press();
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.json.ok, r.json.chainOk, r.json.checkpoint, r.json.from, r.json.full], [false, false, state, 0, true], what);
    assert.deepEqual(kinds(r.json), [`${N}:checkpoint`, "2:hash"], what);
    assert.match(r.json.problems[0].text, /^The saved checkpoint.*from the first entry\.$/, what);
    assert.equal(r.json.problems[1].text, "Entry #2 was changed after it was written.");
    // nothing clean to store: the doc is left as it was, and the status page trusts none of it
    assert.deepEqual(env.db.read(C.VERIFY_DOC), doc, what);
    const s = await status();
    assert.deepEqual([s.json.chain.checkpoint, s.json.chain.lastVerifiedSeq, s.json.chain.lastVerifiedAt, s.json.chain.lastFullAt, s.json.chain.fullWalkSeq], [state, 0, null, null, null], what);
  }
  // the entry put back as it was: the next press walks clean from the first entry, reports the untrusted checkpoint
  // ONCE (ok: false, chainOk: true) and replaces it with a signed one; the press after that is quiet
  env.db.seed(entryPath(2), original2);
  env.db.seed(C.VERIFY_DOC, variants[0][1]);
  const clean = await press();
  assert.deepEqual([clean.json.ok, clean.json.chainOk, clean.json.full, clean.json.fullDone, clean.json.checkpoint], [false, true, true, true, "unsigned"]);
  assert.deepEqual(kinds(clean.json), [`${N}:checkpoint`]);
  const stored = cpDoc();
  assert.equal(C.checkCheckpoint(stored, C.chainKeys()).state, "valid");
  assert.deepEqual([stored.seq, stored.lastFullAt, stored.full, stored.keyId], [head().seq - 1, NOW_ISO, null, "t1"]);
  const quiet = await press();
  assert.deepEqual([quiet.json.ok, quiet.json.checkpoint, quiet.json.full, quiet.json.from], [true, "valid", false, stored.seq]);
  assert.deepEqual(verifiedEntries().map((e) => e.details.checkpoint), ["none", "unsigned", "bad", "unknown_key", "unsigned", "unsigned", "valid"]);
  assertChainOk(env, "after the moved checkpoints");
});

test("fix 2 (3): a checkpoint moved past an edited entry WITH the key is accepted — the honest limit: whoever holds the key and the database can rewrite the record; only a walk from the first entry (the 7-day re-check, the export) sees behind it", async () => {
  world();
  env.clock.set(NOW);
  for (let i = 0; i < 6; i++) assert.equal((await download()).status, 200);
  assert.equal((await press()).json.ok, true);
  mutate(2, edit);
  const N = head().seq;
  env.db.seed(C.VERIFY_DOC, C.signCheckpoint({ seq: N, hash: env.db.read(entryPath(N)).hash, at: NOW_ISO, by: fx.SUPER, lastFullAt: NOW_ISO, full: null }, C.chainKeys()));
  const r = await press();
  assert.deepEqual([r.json.ok, r.json.checkpoint, r.json.full, r.json.from, r.json.walked], [true, "valid", false, N, 0]);
  assert.deepEqual(kinds(await C.verifyChain(env.db, C.chainKeys(), { checkpoint: null })), ["2:hash"], "a walk from the first entry sees it");
  env.clock.set(NOW + 7 * DAY);
  assert.deepEqual(kinds((await press()).json), ["2:hash"]);
});

test("fix 2 (4, 6): a re-check from the first entry continues across presses (2,000 entries each; never more than 2,002 reads plus the status reads), sets lastFullAt only when it reaches the head clean, and a problem found midway pins it there", async () => {
  world();
  env.clock.set(NOW);
  const N0 = 4_100;
  seedChain(N0);
  const presses = [];
  let alertOpen = false; // security T1.9: the owner's integrity alert as the press before left it
  const metered = async (what) => {
    const m = await meter(env, () => press());
    assert.equal(m.result.status, 200, `${what}: ${m.result.text}`);
    // the walk's 2,002 at most, plus auth 2 and the entry's head read; security T1.9 adds the alert record: exactly 1
    // on a quiet press, at most ALERT_READS_MAX on one that can change the alert (a problem found, or an alert open)
    const alertReads = !m.result.json.ok || alertOpen ? ALERT_READS_MAX : 1;
    assert.ok(m.reads <= C.VERIFY_BATCH + 2 + 3 + alertReads, `${what}: ${m.reads} reads (the walk's 2,002 at most, plus auth 2, the entry's head read and ${alertReads} for the alert)`);
    alertOpen = m.result.json.alert.open;
    presses.push([what, m.reads, m.writes, m.result.json.walked]);
    return m.result.json;
  };
  const shape = (r) => [r.from, r.walked, r.more, r.full, r.fullDone, r.verifiedThrough, r.lastFullAt];
  const p1 = await metered("press 1");
  assert.deepEqual(shape(p1), [0, 2_000, true, true, false, 2_000, null]);
  let doc = cpDoc();
  assert.deepEqual([doc.seq, doc.lastFullAt, doc.full], [2_000, null, { seq: 2_000, hash: env.db.read(entryPath(2_000)).hash, startedAt: NOW_ISO }]);
  assert.equal(C.checkCheckpoint(doc, C.chainKeys()).state, "valid");
  assert.equal(head().seq, N0 + 1, "the press's own entry moved the head");
  // the next press continues after #2,000 (not from #1), even though the head moved
  const p2 = await metered("press 2");
  assert.deepEqual(shape(p2), [2_000, 2_000, true, true, false, 4_000, null]);
  doc = cpDoc();
  assert.deepEqual([doc.seq, doc.full.seq, doc.full.startedAt, doc.lastFullAt], [4_000, 4_000, NOW_ISO, null]);
  const s1 = await status();
  assert.deepEqual([s1.json.chain.checkpoint, s1.json.chain.lastVerifiedSeq, s1.json.chain.lastFullAt, s1.json.chain.fullWalkSeq], ["valid", 4_000, null, 4_000]);
  env.clock.advance(1_000);
  const p3 = await metered("press 3");
  // the walk is dated from its start (press 1, NOW), not from this press: a replayed marker can't postpone the next one
  assert.deepEqual(shape(p3), [4_000, N0 + 2 - 4_000, false, true, true, N0 + 2, NOW_ISO]);
  doc = cpDoc();
  assert.deepEqual([doc.seq, doc.full, doc.lastFullAt, doc.at], [N0 + 2, null, NOW_ISO, new Date(NOW + 1_000).toISOString()]);
  const s2 = await status();
  assert.deepEqual([s2.json.chain.lastVerifiedSeq, s2.json.chain.lastFullAt, s2.json.chain.fullWalkSeq], [N0 + 2, doc.lastFullAt, null]);
  // an ordinary press: after the checkpoint only
  const p4 = await metered("press 4");
  assert.deepEqual(shape(p4).slice(0, 5), [N0 + 2, 1, false, false, false]);
  // 7 days on, a walk from the first entry again: the checkpoint stays as it is (still "verified through") while
  // the walk is in progress; a problem found midway pins the walk there and never sets lastFullAt
  const fullAt = doc.lastFullAt;
  const T7 = NOW + 7 * DAY; // 7 days after the last from-the-start walk STARTED (press 1)
  env.clock.set(T7 - 1);
  assert.equal((await metered("press 4b")).full, false, "a millisecond short of 7 days: still from the checkpoint");
  env.clock.set(T7);
  const p5 = await metered("press 5");
  assert.deepEqual(shape(p5).slice(0, 5), [0, 2_000, true, true, false]);
  doc = cpDoc();
  assert.deepEqual([doc.seq, doc.full.seq, doc.lastFullAt, doc.full.startedAt], [N0 + 4, 2_000, fullAt, new Date(T7).toISOString()]);
  const s3 = await status();
  assert.deepEqual([s3.json.chain.lastVerifiedSeq, s3.json.chain.lastFullAt, s3.json.chain.fullWalkSeq], [N0 + 4, fullAt, 2_000]);
  const original = env.db.read(entryPath(3_000));
  mutate(3_000, edit);
  const p6 = await metered("press 6");
  assert.deepEqual([p6.from, kinds(p6), p6.ok, p6.chainOk], [2_000, ["3000:hash"], false, false]);
  assert.deepEqual(cpDoc(), doc, "a problem moves nothing");
  const p7 = await metered("press 7");
  assert.deepEqual([p7.from, kinds(p7)], [2_000, ["3000:hash"]]);
  assert.deepEqual(cpDoc(), doc);
  env.db.seed(entryPath(3_000), original);
  const p8 = await metered("press 8");
  assert.deepEqual(shape(p8).slice(0, 5), [2_000, 2_000, true, true, false]);
  assert.equal(cpDoc().full.seq, 4_000);
  const p9 = await metered("press 9");
  assert.deepEqual([p9.from, p9.more, p9.full, p9.fullDone, p9.ok, p9.verifiedThrough, p9.lastFullAt], [4_000, false, true, true, true, head().seq - 1, new Date(T7).toISOString()]);
  doc = cpDoc();
  assert.deepEqual([doc.seq, doc.full, doc.lastFullAt], [head().seq - 1, null, new Date(T7).toISOString()]);
  assert.ok(presses.every(([, reads]) => reads <= 2_005 + ALERT_READS_MAX), JSON.stringify(presses));
  console.log(`# measured: [Check now] presses over a ${N0}-entry log (reads / writes / entries walked): ${presses.map(([w, r, wr, n]) => `${w} ${r}/${wr}/${n}`).join("; ")}. A full walk took 3 presses; 2,000 entries + 2 per press (+1 for the owner's alert record, more only while a press can change it), so the measured realistic year (~70k entries) is ~35 presses.`);
  assertChainOk(env, "after the chunked re-check");
});

test("fix 2 (7, review): a signed in-progress marker put back into the database (a replay needs no key) can't hide an edit past the next 7-day re-check: a finished walk is dated from its start", async () => {
  world();
  env.clock.set(NOW);
  seedChain(4_100);
  assert.equal((await press()).status, 200); // press 1: a walk from #1, marker at #2,000, started NOW
  const marker = cpDoc();
  assert.deepEqual([marker.full.seq, marker.full.startedAt], [2_000, NOW_ISO]);
  env.clock.advance(60_000);
  assert.equal((await press()).status, 200); // press 2
  env.clock.advance(60_000);
  const done = await press(); // press 3: reached the head
  assert.deepEqual([done.json.fullDone, done.json.lastFullAt], [true, NOW_ISO], "dated from the start");
  // a day later someone with database access edits entry #5, puts the captured marker back (its signature checks) and
  // cuts the three checks' own entries off the end with the head moved back, so nothing in the log is newer than it
  env.clock.set(NOW + DAY);
  mutate(5, edit);
  env.db.seed(C.VERIFY_DOC, marker);
  const last = env.db.read(entryPath(4_100));
  for (const seq of [4_101, 4_102, 4_103]) env.db.unseed(entryPath(seq));
  env.db.seed(C.HEAD_DOC, { ...head(), seq: 4_100, hash: last.hash });
  assert.equal(C.checkCheckpoint(cpDoc(), C.chainKeys()).state, "valid", "a replayed doc verifies: that is the limit");
  let r = await press();
  assert.deepEqual([r.json.from, r.json.full, r.json.ok], [2_000, true, true], "the walk continues after the replayed marker and never re-reads #5");
  while (r.json.more) r = await press();
  assert.deepEqual([r.json.fullDone, r.json.lastFullAt], [true, NOW_ISO], "finished: dated from the replayed walk's start, not from today");
  assert.equal(cpDoc().lastFullAt, NOW_ISO);
  // so 7 days after that start (6 days from the replay) the next press walks from #1 and finds the edit
  env.clock.set(NOW + 7 * DAY - 1);
  assert.equal((await press()).json.full, false, "a millisecond short: still from the checkpoint");
  env.clock.set(NOW + 7 * DAY);
  const found = await press();
  assert.deepEqual([found.json.from, found.json.full, kinds(found.json)], [0, true, ["5:hash"]], "found by the re-check from the first entry");
});

test("fix 2 (9, review): a replayed checkpoint is caught outright when a later check is still in the log: that check's entry names the checkpoint it wrote", async () => {
  world();
  env.clock.set(NOW);
  seedChain(4_100);
  assert.equal((await press()).status, 200); // press 1: marker at #2,000; entry #4,101 says storedSeq 2,000
  const marker = cpDoc();
  env.clock.advance(60_000);
  assert.equal((await press()).status, 200); // press 2: entry #4,102 says storedSeq 4,000
  env.clock.advance(60_000);
  assert.equal((await press()).json.fullDone, true); // press 3: entry #4,103 says storedSeq 4,102 (the walk before its own entry)
  assert.equal(verifiedEntries().at(-1).details.storedSeq, 4_102);
  env.clock.set(NOW + DAY);
  mutate(5, edit);
  env.db.seed(C.VERIFY_DOC, marker); // put back: seq 2,000, marker 2,000
  const a = await press(); // continues after the replayed marker: 2,001–4,000, nothing newer than the doc in that range yet
  assert.deepEqual([a.json.from, a.json.more, a.json.ok], [2_000, true, true]);
  const r = await press(); // 4,001–4,103: press 3's entry (#4,103) says it wrote a checkpoint at 4,102, past this walk's 4,000
  assert.deepEqual([r.json.from, r.json.chainOk, r.json.ok, kinds(r.json)], [4_000, true, false, ["4103:checkpoint"]], "a later check's checkpoint lies past the one held: it was put back");
  assert.equal(r.json.problems[0].state, "rolled_back");
  assert.match(r.json.problems[0].text, /put back from an earlier copy/);
  const fresh = cpDoc();
  assert.deepEqual([C.checkCheckpoint(fresh, C.chainKeys()).state, fresh.lastFullAt, fresh.full], ["valid", null, null], "the fresh doc carries no lastFullAt: the next press starts from the first entry");
  const next = await press();
  assert.deepEqual([next.json.from, next.json.full, kinds(next.json)], [0, true, ["5:hash"]], "found at once, not 6 days later");
});

test("fix 2 (8, review): a deleted checkpoint is reported when the log holds an earlier check that wrote one; the route writes a fresh signed doc and the next press is quiet", async () => {
  world();
  env.clock.set(NOW);
  seedChain(10);
  const first = await press(); // writes entry #11 (audit.verified, chainOk) and the signed checkpoint
  assert.deepEqual([first.json.ok, first.json.verifiedThrough], [true, 10]);
  assert.ok(cpDoc());
  env.db.unseed(C.VERIFY_DOC); // someone with database access deletes it (no key needed)
  env.clock.advance(60_000);
  const r = await press();
  assert.deepEqual([r.json.checkpoint, r.json.from, r.json.full, r.json.chainOk, r.json.ok], ["none", 0, true, true, false]);
  assert.deepEqual(r.json.problems.map((p) => [p.seq, p.kind, p.state]), [[11, "checkpoint", "missing"]]);
  assert.match(r.json.problems[0].text, /^The saved checkpoint is missing: the check recorded at entry #11 had written one/);
  assert.equal(C.checkCheckpoint(cpDoc(), C.chainKeys()).state, "valid", "a fresh signed doc over the clean walk");
  const quiet = await press();
  assert.deepEqual([quiet.json.ok, quiet.json.checkpoint, quiet.json.from], [true, "valid", 11], "resumes after the fresh checkpoint (#11, the walk before this press's own entry)");
  // an empty log, or one with no earlier check, says nothing about a missing doc (there was none to delete)
  world();
  env.clock.set(NOW);
  seedChain(3);
  assert.deepEqual([(await press()).json.ok, cpDoc().seq], [true, 3]);
});

test("fix 2 (5): checkpointStatus / GET /api/owner/system trust only a checkpoint whose signature checks; the status route's reads", async () => {
  world();
  env.clock.set(NOW);
  const r0 = env.db.reads;
  assert.deepEqual(await C.checkpointStatus(env.db, C.chainKeys()), { checkpoint: "none", lastVerifiedSeq: 0, lastVerifiedAt: null, lastFullAt: null, fullWalkSeq: null });
  assert.equal(env.db.reads - r0, 1);
  const cp = { seq: 5, hash: fakeHash("5"), at: NOW_ISO, by: fx.SUPER, lastFullAt: "2026-10-20T00:00:00.000Z", full: { seq: 2, hash: fakeHash("2"), startedAt: NOW_ISO } };
  env.db.seed(C.VERIFY_DOC, C.signCheckpoint(cp, C.chainKeys()));
  assert.deepEqual(await C.checkpointStatus(env.db), { checkpoint: "valid", lastVerifiedSeq: 5, lastVerifiedAt: NOW_ISO, lastFullAt: "2026-10-20T00:00:00.000Z", fullWalkSeq: 2 });
  for (const [doc, state] of [
    [{ seq: 5, hash: fakeHash("5"), at: NOW_ISO, by: fx.SUPER }, "unsigned"],
    [{ ...C.signCheckpoint(cp, C.chainKeys()), sig: "ff".repeat(32) }, "bad"],
    [C.signCheckpoint(cp, KEYS2), "unknown_key"],
  ]) {
    env.db.seed(C.VERIFY_DOC, doc);
    assert.deepEqual(await C.checkpointStatus(env.db), { checkpoint: state, lastVerifiedSeq: 0, lastVerifiedAt: null, lastFullAt: null, fullWalkSeq: null }, state);
  }
  const m = await meter(env, () => status());
  assert.equal(m.result.status, 200, m.result.text);
  assert.equal(m.writes, 0);
  assert.deepEqual([m.result.json.chain.checkpoint, m.result.json.chain.lastVerifiedSeq, m.result.json.chain.lastVerifiedAt, m.result.json.chain.lastFullAt, m.result.json.chain.fullWalkSeq], ["unknown_key", 0, null, null, null]);
  assert.ok(!JSON.stringify(m.result.json).includes(fakeHash("5")), "never a hash");
  console.log(`# measured: GET /api/owner/system = ${m.reads} reads / ${m.writes} writes (auth, the head, the checkpoint, the secrets status)`);
});
