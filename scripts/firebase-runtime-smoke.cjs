/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS is intentional: reproduce the server dependency loader. */
// Exercise the Firebase server dependency chain with Node require(esm) disabled,
// matching the production failure. Use generated keys and an in-memory JWKS endpoint.
const assert = require('node:assert/strict');
const { generateKeyPairSync, sign, verify } = require('node:crypto');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const jwks = require('jwks-rsa');
(async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'smoke-key', use: 'sig', alg: 'RS256' };
  const options = { jwksUri: 'https://example.invalid/jwks', fetcher: async () => ({ keys: [jwk] }) };
  const key = (await jwks(options).getSigningKey('smoke-key')).getPublicKey();
  const message = Buffer.from('runtime signature verification');
  const signature = sign('RSA-SHA256', message, privateKey);
  assert.equal(verify('RSA-SHA256', message, key, signature), true);
  assert.equal(verify('RSA-SHA256', Buffer.from('tampered'), key, signature), false);
  const enc = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const token = `${enc({ alg: 'RS256', kid: 'smoke-key' })}.${enc({ sub: 'smoke-user' })}.placeholder`;
  const passport = jwks.passportJwtSecret(options);
  const selected = await new Promise((resolve, reject) => passport({}, token, (error, result) => error ? reject(error) : resolve(result)));
  assert.equal(selected, key);
  const invalid = await new Promise((resolve, reject) => passport({}, 'invalid', (error, result) => error ? reject(error) : resolve(result)));
  assert.equal(invalid, null);
  const auth = getAuth(initializeApp({ projectId: 'runtime-smoke' }, 'runtime-smoke'));
  await assert.rejects(auth.verifyIdToken('invalid'), e => e.code === 'auth/argument-error');
  console.log('Firebase runtime smoke passed: ESM loading, JWKS key conversion, signature validation and invalid-token rejection.');
})().catch(error => { console.error(error); process.exitCode = 1; });
