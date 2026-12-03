// node --test src/lib/gcp-token.test.mjs — round 10 stream O (O3): the Monitor's Google token. The service account key
// is parsed from raw JSON or base64 (anything else is no key); the JWT assertion is RS256, signed with node:crypto and
// verified here with the public half of a key generated for the test; the exchange goes to Google's fixed token
// endpoint (never the key file's token_uri), with the jwt-bearer grant; the token is remembered until 5 minutes before
// it expires; a refused exchange says so without the key or the answer. No network: a recorded answer stands in.
import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import "./ts-resolve.mjs";

const G = await import("./gcp-token.ts");

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const KEY = {
  type: "service_account",
  project_id: "demo-project",
  private_key_id: "0000",
  private_key: privateKey,
  client_email: "scheduler-monitor@demo-project.iam.gserviceaccount.com",
  token_uri: "https://evil.example.com/token",
};

test("parseServiceAccount: raw JSON or base64; anything that isn't a service account key is null", () => {
  const sa = G.parseServiceAccount(JSON.stringify(KEY));
  assert.deepEqual(sa, { clientEmail: KEY.client_email, privateKey, projectId: "demo-project" });
  assert.deepEqual(G.parseServiceAccount(Buffer.from(JSON.stringify(KEY)).toString("base64")), sa);
  for (const bad of [undefined, "", "  ", "{not json", JSON.stringify({ ...KEY, type: "authorized_user" }), JSON.stringify({ ...KEY, private_key: "x" }), JSON.stringify({ ...KEY, project_id: "Bad_Project" }), JSON.stringify({ ...KEY, client_email: "nope" })]) {
    assert.equal(G.parseServiceAccount(bad), null, String(bad).slice(0, 40));
  }
});

test("signedAssertion: an RS256 JWT for the read-only scopes, Google's token endpoint as audience, an hour long", () => {
  const sa = G.parseServiceAccount(JSON.stringify(KEY));
  const jwt = G.signedAssertion(sa, 1_800_000_000);
  const [h, c, sig] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url").toString()), { alg: "RS256", typ: "JWT" });
  assert.deepEqual(JSON.parse(Buffer.from(c, "base64url").toString()), {
    iss: KEY.client_email,
    scope: "https://www.googleapis.com/auth/monitoring.read https://www.googleapis.com/auth/logging.read",
    aud: "https://oauth2.googleapis.com/token",
    iat: 1_800_000_000,
    exp: 1_800_003_600,
  });
  const v = createVerify("RSA-SHA256");
  v.update(`${h}.${c}`);
  assert.ok(v.verify(publicKey, Buffer.from(sig, "base64url")), "the signature checks with the key's public half");
});

test("gcpAccessToken: the jwt-bearer grant to the fixed endpoint, remembered until 5 minutes before expiry; a refusal in plain words", async () => {
  G.forgetGcpToken();
  const sa = G.parseServiceAccount(JSON.stringify(KEY));
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ access_token: "ya29.recorded", expires_in: 3599, token_type: "Bearer" }), { status: 200 });
  };
  const t0 = 1_800_000_000_000;
  assert.equal(await G.gcpAccessToken(sa, { fetchImpl, now: t0 }), "ya29.recorded");
  assert.equal(calls[0].url, "https://oauth2.googleapis.com/token", "never the key file's token_uri");
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(body.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  assert.equal(body.get("assertion").split(".").length, 3);
  assert.equal(calls[0].init.method, "POST");
  // remembered: 50 minutes later no second exchange; 56 minutes later (within 5 minutes of the end) a new one
  await G.gcpAccessToken(sa, { fetchImpl, now: t0 + 50 * 60_000 });
  assert.equal(calls.length, 1);
  await G.gcpAccessToken(sa, { fetchImpl, now: t0 + 56 * 60_000 });
  assert.equal(calls.length, 2);
  G.forgetGcpToken();
  const refused = async () => new Response(JSON.stringify({ error: "invalid_grant", error_description: `bad key ${privateKey.slice(30, 60)}` }), { status: 400 });
  await assert.rejects(G.gcpAccessToken(sa, { fetchImpl: refused, now: t0 }), (err) => {
    assert.equal(err.message, G.GCP_TOKEN_FAILED(400));
    assert.ok(!err.message.includes("invalid_grant"));
    return true;
  });
});
