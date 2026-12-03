// Test helper (2026-11-20, ask-privacy.ts): fixed privacy tokens, so a model stand-in's canned reply can name the
// students it was given the way a real model does (as tokens), and checks that nothing that names a student reaches a
// stand-in. Production tokens are random per call; these are fixed only through the NODE_ENV=test seam.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

/** The token a student gets in every call while fixedTokensOn() is on. */
export const tok = (andrewId) => `S_${100000 + (parseInt(createHash("sha256").update(String(andrewId).toLowerCase()).digest("hex").slice(0, 8), 16) % 900000)}`;

/** Turn on fixed tokens (test-firestore.mjs installs __schedulerTestHooks; this adds to whatever it holds). */
export function fixedTokensOn() {
  process.env.NODE_ENV = "test"; // the seam ask-privacy.ts reads hooks through
  globalThis.__schedulerTestHooks ??= {};
  globalThis.__schedulerTestHooks.privacyToken = tok;
}
/** Back to random tokens. */
export function randomTokensOn() {
  if (globalThis.__schedulerTestHooks) delete globalThis.__schedulerTestHooks.privacyToken;
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A canned reply as a model would write it: each roster Andrew ID (whole word) as its fixed token. `roster`: Andrew
 *  IDs, or students ({ andrewId }). Longest first, so an ID inside a longer one is left alone. */
export function asModelReply(text, roster) {
  const ids = [...new Set(roster.map((s) => (typeof s === "string" ? s : s.andrewId)).filter(Boolean))].sort((a, b) => b.length - a.length);
  let out = String(text);
  for (const id of ids) out = out.replace(new RegExp(`(?<![\\w.@-])${escRe(id)}(?![\\w-])`, "gi"), tok(id));
  return out;
}

const fold = (s) => String(s).normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
/** Wrap a node:http server's handler list: every request body it receives, as text. */
export function recordBodies(server) {
  const bodies = [];
  server.prependListener("request", (req) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => bodies.push(body));
  });
  return bodies;
}
/** No roster Andrew ID, full name or email in any request body (accents folded). `roster`: students
 *  ({ andrewId, name? }). IDs are matched as whole words (JSON-escaped text included); names as whole phrases. */
export function assertNoIdentity(bodies, roster) {
  for (const raw of bodies) {
    // JSON escapes: a é in a body is é
    let text = String(raw);
    try {
      text = JSON.stringify(JSON.parse(text)).replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
    } catch {
      /* not JSON */
    }
    const t = fold(text);
    for (const s of roster) {
      const id = fold(s.andrewId);
      assert.ok(!new RegExp(`(?<![a-z0-9])${escRe(id)}(?![a-z0-9])`).test(t), `an Andrew ID reached the model (${id.length} characters)`);
      assert.ok(!t.includes(`${id}@`), "an email reached the model");
      if (s.name && s.name.trim().split(/\s+/).length >= 2) {
        const name = fold(s.name).trim().split(/\s+/).join("\\s+");
        assert.ok(!new RegExp(`(?<![a-z])${name}(?![a-z])`).test(t), "a student's name reached the model");
      }
    }
  }
}
