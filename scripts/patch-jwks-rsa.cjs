/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS is intentional: reproduce the server dependency loader. */
// jwks-rsa 4.1.0 synchronously requires ESM-only jose 6. Vercel disables require(esm).
// Defer these imports until the async operation; keep the current crypto dependency.
// Remove when upstream fixes auth0/node-jwks-rsa#507. Fail closed on unfamiliar source.
const fs = require('node:fs');
const path = require('node:path');
const root = path.dirname(require.resolve('jwks-rsa'));
const version = require(path.join(root, '..', 'package.json')).version;
if (version !== '4.1.0') throw new Error('Review the jwks-rsa ESM workaround for this dependency version.');
const importLine = "const jose = require('jose');\n";
const patches = [
  ['utils.js', [['async function retrieveSigningKeys(jwks) {\n', "async function retrieveSigningKeys(jwks) {\n  const jose = await import('jose');\n"]]],
  ['integrations/passport.js', [
    ['return function secretProvider(req, rawJwtToken, cb) {', 'return async function secretProvider(req, rawJwtToken, cb) {'],
    ['    try {\n      decoded = {', "    try {\n      const jose = await import('jose');\n      decoded = {"]
  ]],
];
const updates = patches.map(([name, replacements]) => {
  const file = path.join(root, name);
  let source = fs.readFileSync(file, 'utf8');
  if (!source.includes(importLine) && replacements.every(([, after]) => source.includes(after))) return null;
  if (!source.startsWith(importLine)) throw new Error(`Review jwks-rsa patch: ${name}`);
  source = source.slice(importLine.length);
  for (const [before, after] of replacements) {
    if (source.split(before).length !== 2) throw new Error(`Review jwks-rsa patch: ${name}`);
    source = source.replace(before, after);
  }
  return { file, source };
});
for (const update of updates) if (update) fs.writeFileSync(update.file, update.source);
console.log('Verified jwks-rsa dynamic jose imports for server runtime compatibility.');
