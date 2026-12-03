// node --test src/lib/request-context.test.mjs — round 6 §3.2, §6 (server part), §7 and §9.16–9.18, 9.20: the request
// context (IP, user agent, device cookie, request id) as units and through the REAL /api/me, the Origin check on every
// non-GET route, and that the device cookie never signs anyone in. Local mode (the emulators, node:test) records "local"
// and ignores client headers; "vercel mode" is switched on by setting VERCEL for one test and restored after.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const O = await import("./owner.ts");
const RC = await import("./request-context.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = {
  me: await route("me"),
  access: await route("access"),
  terms: await route("terms"),
  term: await route("terms/[termId]"),
  transfer: await route("owner/transfer"),
  prefs: await route("ask/prefs"),
};

const A = fx.SUPER;
const B = fx.ERIN;
const T0 = Date.UTC(2026, 9, 22, 14, 0, 0);
const S = 1000;

function fresh() {
  const env = installTestFirestore();
  fx.seedWorld(env);
  env.clock.set(T0);
  O.forgetPending();
  forgetWorkspaces();
  for (const e of [A, B, fx.ED]) {
    env.token(e);
    forgetNoAccess(e);
  }
  return env;
}

/** A request with any headers (host, origin, cookie, forwarded-for), a token when `email` is given. */
async function hit(mod, method, { env, email, token, headers = {}, body, params = {}, path = "/api/x" } = {}) {
  const h = { ...headers };
  if (email) h.authorization = env.token(email);
  if (token) h.authorization = token;
  if (body !== undefined) h["content-type"] = "application/json";
  const req = new Request(`http://localhost${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await mod[method](req, { params: Promise.resolve(params) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text, headers: res.headers };
}
const signIns = (env) => env.db.list("audit_chain").filter((e) => e.type === "auth.sign_in");
const lastSignIn = (env) => signIns(env).at(-1);
const withVercel = async (fn) => {
  process.env.VERCEL = "1";
  try {
    await fn();
  } finally {
    delete process.env.VERCEL;
  }
};
const headersOf = (o) => new Headers(o);

// ---------- IP ----------
test("clientIp (vercel mode): x-vercel-forwarded-for, then x-real-ip, then x-forwarded-for; the first valid address of a list; malformed → missing", () => {
  const ip = (h) => RC.clientIp(headersOf(h), "vercel");
  assert.deepEqual(ip({ "x-vercel-forwarded-for": "203.0.113.7", "x-real-ip": "198.51.100.9", "x-forwarded-for": "192.0.2.1" }), { ip: "203.0.113.7", ipSource: "x-vercel-forwarded-for" });
  assert.deepEqual(ip({ "x-real-ip": "198.51.100.9", "x-forwarded-for": "192.0.2.1" }), { ip: "198.51.100.9", ipSource: "x-real-ip" });
  assert.deepEqual(ip({ "x-forwarded-for": "192.0.2.1" }), { ip: "192.0.2.1", ipSource: "x-forwarded-for" });
  assert.deepEqual(ip({ "x-forwarded-for": " , junk, 999.1.1.1, 198.51.100.9, 10.0.0.1" }), { ip: "198.51.100.9", ipSource: "x-forwarded-for" }, "the first valid one");
  assert.deepEqual(ip({ "x-vercel-forwarded-for": "not-an-ip", "x-real-ip": "198.51.100.9" }), { ip: "198.51.100.9", ipSource: "x-real-ip" }, "a malformed first header falls through");
  assert.deepEqual(ip({ "x-vercel-forwarded-for": "2001:db8::1" }), { ip: "2001:db8::1", ipSource: "x-vercel-forwarded-for" });
  assert.deepEqual(ip({ "x-vercel-forwarded-for": "[2001:DB8::1]:443" }), { ip: "2001:db8::1", ipSource: "x-vercel-forwarded-for" }, "a bracketed address with a port, lower-cased");
  assert.deepEqual(ip({ "x-vercel-forwarded-for": "203.0.113.7:5" }), { ip: "203.0.113.7", ipSource: "x-vercel-forwarded-for" }, "a port is dropped");
  assert.deepEqual(ip({}), { ip: null, ipSource: "missing" });
  assert.deepEqual(ip({ "x-forwarded-for": "" }), { ip: null, ipSource: "missing" });
  assert.deepEqual(ip({ "x-forwarded-for": "<script>alert(1)</script>" }), { ip: null, ipSource: "missing" });
  assert.deepEqual(ip({ "x-forwarded-for": "1.2.3" }), { ip: null, ipSource: "missing" });
  assert.deepEqual(ip({ "x-forwarded-for": "x".repeat(100) }), { ip: null, ipSource: "missing" });
});

test("clientIp (local mode) ignores every client header: the emulators and node:test record 'local'", () => {
  const local = RC.clientIp(headersOf({ "x-vercel-forwarded-for": "203.0.113.7", "x-real-ip": "198.51.100.9", "x-forwarded-for": "192.0.2.1" }), "local");
  assert.deepEqual(local, { ip: "local", ipSource: "local" });
  assert.equal(RC.ipMode({}), "local");
  assert.equal(RC.ipMode({ VERCEL: "1" }), "vercel");
  assert.equal(RC.ipMode({ VERCEL: "" }), "local");
});

test("validIp: syntax only, IPv4 and IPv6, never anything else", () => {
  for (const ok of ["0.0.0.0", "255.255.255.255", "10.0.0.1", "::1", "fe80::1", "2001:db8:85a3::8a2e:370:7334", "[::1]", "[::1]:443"]) assert.ok(RC.validIp(ok), ok);
  for (const bad of [null, undefined, "", " ", "256.1.1.1", "1.2.3.4.5", "01.2.3.4", "1.2.3", "localhost", "1:2:3:4:5:6:7:8:9", ":::", "::1::2", "g::1", "1.2.3.4 ", "a".repeat(65), "1.2.3.4;rm -rf"]) {
    assert.equal(RC.validIp(bad), bad === "1.2.3.4 " ? "1.2.3.4" : null, String(bad));
  }
  assert.equal(RC.validIp("  203.0.113.7  "), "203.0.113.7", "trimmed");
  assert.equal(RC.validIp("2001:DB8::1"), "2001:db8::1", "lower-cased");
});

// ---------- user agent ----------
test("parseUserAgent: family, major, OS and device type for the common browsers, bots and nonsense (recorded as claimed, §9.17)", () => {
  const p = RC.parseUserAgent;
  assert.deepEqual(p("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"), { browser: "Chrome", browserVersion: "130", os: "Windows", deviceType: "desktop" });
  assert.deepEqual(p("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.2849.56"), { browser: "Edge", browserVersion: "130", os: "Windows", deviceType: "desktop" });
  assert.deepEqual(p("Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0"), { browser: "Firefox", browserVersion: "131", os: "Linux", deviceType: "desktop" });
  assert.deepEqual(p("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"), { browser: "Safari", browserVersion: "18", os: "macOS", deviceType: "desktop" });
  assert.deepEqual(p("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36"), { browser: "Chrome", browserVersion: "130", os: "Android", deviceType: "mobile" });
  assert.deepEqual(p("Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1"), { browser: "Safari", browserVersion: "17", os: "iOS", deviceType: "mobile" });
  assert.deepEqual(p("Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.37 Mobile/15E148 Safari/604.1"), { browser: "Chrome", browserVersion: "130", os: "iOS", deviceType: "mobile" });
  assert.deepEqual(p("Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1"), { browser: "Safari", browserVersion: "17", os: "iOS", deviceType: "tablet" });
  assert.deepEqual(p("Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"), { browser: "Chrome", browserVersion: "130", os: "Android", deviceType: "tablet" }, "Android without Mobile is a tablet");
  assert.deepEqual(p("Mozilla/5.0 (Linux; Android 13; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36"), { browser: "Samsung Internet", browserVersion: "26", os: "Android", deviceType: "mobile" });
  assert.deepEqual(p("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"), { browser: "Chrome", browserVersion: "130", os: "ChromeOS", deviceType: "desktop" });
  assert.deepEqual(p("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"), { browser: "bot", browserVersion: "", os: "other", deviceType: "bot" });
  assert.deepEqual(p("curl/8.5.0"), { browser: "bot", browserVersion: "", os: "other", deviceType: "bot" });
  assert.deepEqual(p("python-requests/2.32.3"), { browser: "bot", browserVersion: "", os: "other", deviceType: "bot" });
  assert.deepEqual(p("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/130.0.0.0 Safari/537.36"), { browser: "Chrome (headless)", browserVersion: "130", os: "Linux", deviceType: "desktop" });
  assert.deepEqual(p("nonsense 12345 <script>"), { browser: "other", browserVersion: "", os: "other", deviceType: "other" });
  assert.deepEqual(p(""), { browser: "unknown", browserVersion: "", os: "unknown", deviceType: "other" });
  assert.deepEqual(p(null), { browser: "unknown", browserVersion: "", os: "unknown", deviceType: "other" });
  assert.deepEqual(p("Chrome/999999999999999.1"), { browser: "Chrome", browserVersion: "999999999999999", os: "other", deviceType: "other" }, "a claimed version is recorded as claimed");
});

// ---------- device cookie ----------
test("device cookie: a signed value round-trips; a forged signature, a malformed value and no key are told apart; nothing is issued without a key", () => {
  const key = "unit-test-key";
  const fresh = RC.newDeviceCookie(key);
  assert.match(fresh.id, /^[0-9a-f]{32}$/);
  assert.match(fresh.header, new RegExp(`^${RC.DEVICE_COOKIE}=${fresh.id}\\.[0-9a-f]{32}; Path=/; Max-Age=${400 * 86400}; HttpOnly; Secure; SameSite=Strict$`));
  const value = fresh.header.split(";")[0].split("=")[1];
  assert.deepEqual(RC.checkDeviceCookie(`${RC.DEVICE_COOKIE}=${value}`, key), { id: fresh.id, idStatus: "valid" });
  assert.deepEqual(RC.checkDeviceCookie(`other=1; ${RC.DEVICE_COOKIE}=${value}; more=2`, key), { id: fresh.id, idStatus: "valid" }, "found among other cookies");
  const forged = `${fresh.id}.${"0".repeat(32)}`;
  assert.deepEqual(RC.checkDeviceCookie(`${RC.DEVICE_COOKIE}=${forged}`, key), { id: fresh.id, idStatus: "bad_signature" });
  assert.deepEqual(RC.checkDeviceCookie(`${RC.DEVICE_COOKIE}=${value}`, "another-key"), { id: fresh.id, idStatus: "bad_signature" }, "signed with another key (a rotated DEVICE_KEY)");
  assert.deepEqual(RC.checkDeviceCookie(`${RC.DEVICE_COOKIE}=garbage`, key), { id: null, idStatus: "bad_signature" });
  assert.deepEqual(RC.checkDeviceCookie(`${RC.DEVICE_COOKIE}=${fresh.id}`, key), { id: fresh.id, idStatus: "bad_signature" }, "no signature part: the well-formed random half is still recorded, as bad");
  assert.deepEqual(RC.checkDeviceCookie(`${RC.DEVICE_COOKIE}=${fresh.id}.${fresh.id}.x`, key), { id: fresh.id, idStatus: "bad_signature" });
  assert.deepEqual(RC.checkDeviceCookie(`${RC.DEVICE_COOKIE}=xyz.${fresh.id}`, key), { id: null, idStatus: "bad_signature" }, "a malformed random half is not recorded");
  assert.deepEqual(RC.checkDeviceCookie("", key), { id: null, idStatus: "missing" });
  assert.deepEqual(RC.checkDeviceCookie(null, key), { id: null, idStatus: "missing" });
  assert.deepEqual(RC.checkDeviceCookie("other=1", key), { id: null, idStatus: "missing" });
  assert.deepEqual(RC.checkDeviceCookie(`${RC.DEVICE_COOKIE}=${value}`, undefined), { id: fresh.id, idStatus: "bad_signature" }, "without a key nothing verifies");
  assert.equal(RC.newDeviceCookie(undefined), null, "nothing is issued without a key");
  assert.equal(RC.newDeviceCookie(""), null);
  assert.notEqual(RC.newDeviceCookie(key).id, RC.newDeviceCookie(key).id, "every issue is a new random id");
});

test("requestContextOf: the pieces of one request (id from x-vercel-id or random, the route path, the method, the truncated UA, the cookie decision)", () => {
  const env = { VERCEL: "1", DEVICE_KEY: "ctx-key" };
  const req = (headers, method = "GET") => new Request("http://localhost/api/terms/abc", { method, headers });
  const a = RC.requestContextOf(req({ "x-vercel-id": "iad1::abc-123", "x-vercel-forwarded-for": "203.0.113.7", "user-agent": "curl/8.5.0" }), "/api/terms/abc", env);
  assert.equal(a.requestId, "iad1::abc-123");
  assert.equal(a.route, "/api/terms/abc");
  assert.equal(a.method, "GET");
  assert.deepEqual({ ip: a.ip, ipSource: a.ipSource }, { ip: "203.0.113.7", ipSource: "x-vercel-forwarded-for" });
  assert.deepEqual({ ua: a.device.ua, browser: a.device.browser, deviceType: a.device.deviceType }, { ua: "curl/8.5.0", browser: "bot", deviceType: "bot" });
  assert.equal(a.device.idStatus, "new");
  assert.match(a.device.id, /^[0-9a-f]{32}$/);
  assert.match(a.setCookie, /^hz_dev=/);
  const b = RC.requestContextOf(req({ "user-agent": "x".repeat(1000) }, "POST"), "/api/x", env);
  assert.match(b.requestId, /^[0-9a-f]{16}$/, "a random id when Vercel's is missing");
  assert.equal(b.device.ua.length, RC.UA_MAX, "the raw UA is kept, truncated");
  assert.equal(b.method, "POST");
  assert.deepEqual({ ip: b.ip, ipSource: b.ipSource }, { ip: null, ipSource: "missing" });
  const tooLong = RC.requestContextOf(req({ "x-vercel-id": "y".repeat(121) }), "/api/x", env);
  assert.match(tooLong.requestId, /^[0-9a-f]{16}$/, "an oversized x-vercel-id is replaced");
  const valid = RC.newDeviceCookie("ctx-key");
  const c = RC.requestContextOf(req({ cookie: valid.header.split(";")[0] }), "/api/x", env);
  assert.deepEqual({ id: c.device.id, idStatus: c.device.idStatus, setCookie: c.setCookie }, { id: valid.id, idStatus: "valid", setCookie: null });
  const d = RC.requestContextOf(req({ cookie: `hz_dev=${valid.id}.${"f".repeat(32)}` }), "/api/x", env);
  assert.equal(d.device.idStatus, "bad_signature");
  assert.notEqual(d.device.id, valid.id, "a forged cookie gets a new id");
  assert.match(d.setCookie, /^hz_dev=/);
  const e = RC.requestContextOf(req({}), "/api/x", { VERCEL: "1" });
  assert.deepEqual({ id: e.device.id, idStatus: e.device.idStatus, setCookie: e.setCookie }, { id: null, idStatus: "missing", setCookie: null }, "no DEVICE_KEY: nothing issued");
  const local = RC.requestContextOf(req({ "x-forwarded-for": "203.0.113.7" }), "/api/x", { DEVICE_KEY: "k" });
  assert.deepEqual({ ip: local.ip, ipSource: local.ipSource }, { ip: "local", ipSource: "local" });
});

// ---------- through /api/me ----------
test("§9.18 /api/me issues the device cookie when missing (HttpOnly; Secure; SameSite=Strict; 400 days), keeps a valid one, replaces a forged one, and records the status in the chain", async () => {
  const env = fresh();
  const first = await hit(R.me, "GET", { env, email: B, path: "/api/me" });
  assert.equal(first.status, 200);
  const setCookie = first.headers.get("set-cookie");
  assert.match(setCookie, /^hz_dev=[0-9a-f]{32}\.[0-9a-f]{32}; Path=\/; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict$/);
  const value = setCookie.split(";")[0].split("=")[1];
  const id = value.split(".")[0];
  assert.deepEqual({ id: lastSignIn(env).device.id, idStatus: lastSignIn(env).device.idStatus }, { id, idStatus: "new" });
  env.clock.advance(S); // a new auth_time, so the next sign-in is logged too (one entry per session otherwise)
  const second = await hit(R.me, "GET", { env, email: B, path: "/api/me", headers: { cookie: `hz_dev=${value}` } });
  assert.equal(second.status, 200);
  assert.equal(second.headers.get("set-cookie"), null, "a valid cookie is kept");
  assert.deepEqual({ id: lastSignIn(env).device.id, idStatus: lastSignIn(env).device.idStatus }, { id, idStatus: "valid" });
  env.clock.advance(S);
  const forged = await hit(R.me, "GET", { env, email: B, path: "/api/me", headers: { cookie: `hz_dev=${id}.${"0".repeat(32)}` } });
  const reissued = forged.headers.get("set-cookie");
  assert.match(reissued, /^hz_dev=[0-9a-f]{32}\.[0-9a-f]{32}; /);
  const newId = reissued.split(";")[0].split("=")[1].split(".")[0];
  assert.notEqual(newId, id, "a forged cookie gets a new id");
  assert.deepEqual({ id: lastSignIn(env).device.id, idStatus: lastSignIn(env).device.idStatus }, { id: newId, idStatus: "bad_signature" });
  env.clock.advance(S);
  const lite = await hit(R.me, "GET", { env, email: B, path: "/api/me?lite=1" });
  assert.match(lite.headers.get("set-cookie") ?? "", /^hz_dev=/, "the lite check sets it too when missing");
  assert.equal(signIns(env).length, 3, "the lite check logs no sign-in");
  // a cookie from another browser copies: it is recorded as the same device (an honest limit, never auth)
  env.clock.advance(S);
  await hit(R.me, "GET", { env, email: fx.ED, path: "/api/me", headers: { cookie: `hz_dev=${value}` } });
  assert.deepEqual({ email: lastSignIn(env).actor.email, id: lastSignIn(env).device.id, idStatus: lastSignIn(env).device.idStatus }, { email: fx.ED, id, idStatus: "valid" });
});

test("no DEVICE_KEY: idStatus missing, nothing issued; the app still answers", async () => {
  const env = fresh();
  const keep = process.env.DEVICE_KEY;
  delete process.env.DEVICE_KEY;
  try {
    const r = await hit(R.me, "GET", { env, email: B, path: "/api/me" });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("set-cookie"), null);
    assert.deepEqual({ id: lastSignIn(env).device.id, idStatus: lastSignIn(env).device.idStatus }, { id: null, idStatus: "missing" });
  } finally {
    process.env.DEVICE_KEY = keep;
  }
});

test("§7 / §9.20 the device cookie never signs anyone in: cookie-only requests get 401 on every route", async () => {
  const env = fresh();
  const first = await hit(R.me, "GET", { env, email: A, path: "/api/me" });
  const cookie = first.headers.get("set-cookie").split(";")[0];
  const cases = [
    [R.me, "GET", "/api/me"],
    [R.me, "GET", "/api/me?lite=1"],
    [R.access, "GET", "/api/x"],
    [R.terms, "GET", "/api/x"],
    [R.transfer, "GET", "/api/x"],
    [R.transfer, "POST", "/api/x", { action: "cancel", id: "x" }],
    [R.access, "POST", "/api/x", { action: "add", email: "x@example.edu", role: "editor" }],
  ];
  for (const [mod, method, path, body] of cases) {
    const r = await hit(mod, method, { env, headers: { cookie }, path, body });
    assert.equal(r.status, 401, `${method} ${path}: ${r.text}`);
    assert.equal(r.json.error, "Sign in first.");
  }
  assert.equal(env.db.read("access/x@example.edu"), undefined);
});

// ---------- §7 Origin ----------
test("§7 the Origin check on every non-GET: a foreign origin → 403 (POST, PATCH, DELETE), the request's own host → ok, GET with a foreign origin → ok, no Origin → ok", async () => {
  const env = fresh();
  const FOREIGN = "This request came from another site.";
  const same = { host: "app.example.edu", origin: "https://app.example.edu" };
  const foreign = { host: "app.example.edu", origin: "https://evil.example" };
  const okStatus = (r, label) => assert.ok(r.status !== 403 && r.status < 500, `${label}: ${r.status} ${r.text.slice(0, 100)}`);
  // POST
  const post = (headers) => hit(R.access, "POST", { env, email: A, headers, body: { action: "add", email: "new@example.edu", role: "editor" } });
  let r = await post(foreign);
  assert.equal(r.status, 403);
  assert.equal(r.json.error, FOREIGN);
  assert.equal(env.db.read("access/new@example.edu"), undefined, "refused before the handler ran");
  okStatus(await post(same), "POST same host");
  assert.ok(env.db.read("access/new@example.edu"));
  okStatus(await hit(R.transfer, "POST", { env, email: A, headers: {}, body: { action: "cancel", id: "x" } }), "POST without an Origin (curl, scripts)");
  // PATCH
  const patch = (headers) => hit(R.term, "PATCH", { env, email: B, headers, params: { termId: "t1" }, body: { advisorEmails: {} } });
  r = await patch(foreign);
  assert.equal(r.status, 403);
  assert.equal(r.json.error, FOREIGN);
  okStatus(await patch(same), "PATCH same host");
  okStatus(await patch({}), "PATCH without an Origin");
  // DELETE
  const del = (headers) => hit(R.prefs, "DELETE", { env, email: B, headers });
  r = await del(foreign);
  assert.equal(r.status, 403);
  assert.equal(r.json.error, FOREIGN);
  okStatus(await del(same), "DELETE same host");
  okStatus(await del({}), "DELETE without an Origin");
  // GET is never checked (no state changes; a cross-site GET can't read the answer without the bearer anyway)
  r = await hit(R.me, "GET", { env, email: B, headers: foreign, path: "/api/me" });
  assert.equal(r.status, 200);
  r = await hit(R.terms, "GET", { env, email: B, headers: { origin: "null" } });
  assert.equal(r.status, 200);
  // a sandboxed/opaque origin and a garbage origin are foreign; a case difference in the host is not
  r = await hit(R.access, "POST", { env, email: A, headers: { host: "app.example.edu", origin: "null" }, body: { action: "add", email: "n2@example.edu", role: "editor" } });
  assert.equal(r.status, 403);
  r = await hit(R.access, "POST", { env, email: A, headers: { host: "app.example.edu", origin: "not a url" }, body: { action: "add", email: "n2@example.edu", role: "editor" } });
  assert.equal(r.status, 403);
  okStatus(await hit(R.access, "POST", { env, email: A, headers: { host: "App.Example.EDU", origin: "https://app.example.edu" }, body: { action: "add", email: "n3@example.edu", role: "editor" } }), "host case");
  // x-forwarded-host (a proxy in front) wins over Host
  okStatus(await hit(R.access, "POST", { env, email: A, headers: { host: "internal:3000", "x-forwarded-host": "app.example.edu", origin: "https://app.example.edu" }, body: { action: "add", email: "n4@example.edu", role: "editor" } }), "x-forwarded-host");
  r = await hit(R.access, "POST", { env, email: A, headers: { host: "app.example.edu", "x-forwarded-host": "other.example.edu", origin: "https://app.example.edu" }, body: { action: "add", email: "n5@example.edu", role: "editor" } });
  assert.equal(r.status, 403, "the forwarded host is the one that counts");
  // the check runs before auth: a foreign POST with no token is 403, not 401 (nothing about the account is revealed)
  r = await hit(R.access, "POST", { env, headers: foreign, body: { action: "add", email: "n6@example.edu", role: "editor" } });
  assert.equal(r.status, 403);
});

test("§7 local mode allows a loopback origin on a loopback host; vercel mode does not", async () => {
  const env = fresh();
  const body = { action: "cancel", id: "x" };
  for (const origin of ["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000"]) {
    const r = await hit(R.transfer, "POST", { env, email: A, headers: { host: "localhost:3000", origin }, body });
    assert.equal(r.status, 409, `${origin} in local mode: ${r.text}`); // the route's own answer (no transfer is pending)
  }
  const other = await hit(R.transfer, "POST", { env, email: A, headers: { host: "localhost:3000", origin: "http://evil.example:3000" }, body });
  assert.equal(other.status, 403);
  const notLoopbackHost = await hit(R.transfer, "POST", { env, email: A, headers: { host: "app.example.edu", origin: "http://localhost:3000" }, body });
  assert.equal(notLoopbackHost.status, 403, "a loopback origin on a public host is foreign");
  assert.equal(RC.originProblem(new Request("http://x/api/x", { method: "POST", headers: { host: "localhost:3000", origin: "http://127.0.0.1:3000" } }), "local"), null);
  assert.equal(RC.originProblem(new Request("http://x/api/x", { method: "POST", headers: { host: "localhost:3000", origin: "http://127.0.0.1:3000" } }), "vercel"), "This request came from another site.");
  assert.equal(RC.originProblem(new Request("http://x/api/x", { method: "POST", headers: { host: "app.example.edu", origin: "https://app.example.edu" } }), "vercel"), null);
  assert.equal(RC.originProblem(new Request("http://x/api/x", { method: "GET", headers: { host: "app.example.edu", origin: "https://evil.example" } }), "vercel"), null);
  assert.equal(RC.originProblem(new Request("http://x/api/x", { method: "HEAD", headers: { origin: "https://evil.example" } }), "vercel"), null);
  assert.equal(RC.originProblem(new Request("http://x/api/x", { method: "OPTIONS", headers: { origin: "https://evil.example" } }), "vercel"), null);
  assert.equal(RC.originProblem(new Request("http://x/api/x", { method: "POST" }), "vercel"), null, "no Origin: not a browser");
});

// ---------- §6 the IP in /api/me, §9.16 forged XFF ----------
test("§6 /api/me (full and lite) returns the IP as the server sees it; the lite check updates it; §9.16 local mode ignores a forged X-Forwarded-For", async () => {
  const env = fresh();
  const forged = { "x-forwarded-for": "203.0.113.7", "x-real-ip": "203.0.113.7", "x-vercel-forwarded-for": "203.0.113.7" };
  const local = await hit(R.me, "GET", { env, email: B, path: "/api/me", headers: forged });
  assert.equal(local.json.clientIp, "local");
  assert.equal(lastSignIn(env).ip, "local");
  assert.equal(lastSignIn(env).ipSource, "local");
  const localLite = await hit(R.me, "GET", { env, email: B, path: "/api/me?lite=1", headers: forged });
  assert.equal(localLite.json.clientIp, "local");
  await withVercel(async () => {
    env.clock.advance(S);
    const full = await hit(R.me, "GET", { env, email: B, path: "/api/me", headers: { "x-vercel-forwarded-for": "203.0.113.7" } });
    assert.equal(full.status, 200, full.text);
    assert.equal(full.json.clientIp, "203.0.113.7");
    assert.deepEqual({ ip: lastSignIn(env).ip, ipSource: lastSignIn(env).ipSource }, { ip: "203.0.113.7", ipSource: "x-vercel-forwarded-for" });
    const moved = await hit(R.me, "GET", { env, email: B, path: "/api/me?lite=1", headers: { "x-vercel-forwarded-for": "198.51.100.9" } });
    assert.equal(moved.json.clientIp, "198.51.100.9", "a network switch shows on the next lite check");
    assert.equal(moved.json.role, "admin");
    const realIp = await hit(R.me, "GET", { env, email: B, path: "/api/me?lite=1", headers: { "x-real-ip": "192.0.2.44" } });
    assert.equal(realIp.json.clientIp, "192.0.2.44");
    const missing = await hit(R.me, "GET", { env, email: B, path: "/api/me?lite=1" });
    assert.equal(missing.json.clientIp, null, "unknown is null, never a blank or a guess");
    const malformed = await hit(R.me, "GET", { env, email: B, path: "/api/me?lite=1", headers: { "x-vercel-forwarded-for": "<b>1.2.3</b>" } });
    assert.equal(malformed.json.clientIp, null);
  });
  assert.equal((await hit(R.me, "GET", { env, email: B, path: "/api/me?lite=1", headers: forged })).json.clientIp, "local", "back in local mode");
});

test("§9.17 a spoofed user agent is recorded as claimed and never decides anything", async () => {
  const env = fresh();
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0 FAKE/1";
  const r = await hit(R.me, "GET", { env, email: B, path: "/api/me", headers: { "user-agent": ua } });
  assert.equal(r.status, 200);
  assert.equal(r.json.role, "admin");
  const e = lastSignIn(env);
  assert.equal(e.device.ua, ua);
  assert.equal(e.device.browser, "Edge");
  assert.equal(e.device.browserVersion, "130");
  assert.equal(e.device.os, "Windows");
  env.clock.advance(S);
  const bot = await hit(R.me, "GET", { env, email: B, path: "/api/me", headers: { "user-agent": "Googlebot/2.1" } });
  assert.equal(bot.status, 200, "a bot UA is still answered: the bearer token decides");
  assert.equal(bot.json.role, "admin");
  assert.equal(lastSignIn(env).device.deviceType, "bot");
  env.clock.advance(S);
  const none = await hit(R.me, "GET", { env, email: B, path: "/api/me" });
  assert.equal(none.status, 200);
  assert.deepEqual({ ua: lastSignIn(env).device.ua, browser: lastSignIn(env).device.browser }, { ua: "", browser: "unknown" });
});

test("every chain entry carries the request context: route path, method, request id, device and IP", async () => {
  const env = fresh();
  const r = await hit(R.transfer, "POST", { env, email: A, path: "/api/owner/transfer", headers: { "x-vercel-id": "iad1::req-1", "user-agent": "curl/8.5.0" }, body: { action: "initiate", toEmail: B, toEmailConfirm: B } });
  assert.equal(r.status, 201, r.text);
  const entry = env.db.list("audit_chain").find((e) => e.type === "owner.transfer_initiated");
  assert.ok(entry, "the initiate wrote its chain entry");
  assert.deepEqual({ route: entry.route, method: entry.method, requestId: entry.requestId, ip: entry.ip, ipSource: entry.ipSource, browser: entry.device.browser, idStatus: entry.device.idStatus }, { route: "/api/owner/transfer", method: "POST", requestId: "iad1::req-1", ip: "local", ipSource: "local", browser: "bot", idStatus: "new" });
  assert.equal(RC.currentRequest(), null, "outside a request there is no context");
});
