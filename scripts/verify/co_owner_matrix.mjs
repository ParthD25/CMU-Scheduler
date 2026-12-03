// V5 verifier (round 9): the co-owner route matrix, on the LOCAL stack only (npm run dev:local, then npm run seed).
//   node scripts/verify/co_owner_matrix.mjs
// Four people against every owner-only route: the App owner (admin@example.edu, as scripts/seed.mjs makes it), a
// co-owner, a plain super admin and an admin (synthetic v5-*@example.edu rows the script adds through /api/access and
// /api/owner/co-owners as the owner, and removes again at the end). Each request is signed with a token the Auth
// emulator mints just before it (so its sign-in is fresh, and a "Sign out everywhere" can't spoil the next cell).
// The bodies are chosen so nothing is changed beyond the people it adds: the secrets save gets an empty body (400 after
// the guard), the permanent delete and the restore name a term that doesn't exist (404 after the guard), the transfer
// is a cancel with nothing pending (409 after the guard), and choosing a co-owner names an address with no row (400).
// "ok" in the table means the guard let the caller through (any answer but 401 / 403 / 5xx); the rest are statuses.
// Prints PASS/FAIL per cell and a table; exits 1 on any FAIL, 2 when it refuses to run. Prints no address of a real
// person: the cast is synthetic and the output names roles only.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// .env.local -> process.env (same rules as scripts/e2e.mjs: variables already set win).
const envFile = join(root, ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}
const BASE = process.env.E2E_BASE_URL || "http://127.0.0.1:3000";
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const LOCAL = ["127.0.0.1", "localhost"];
const isLocal = (url) => LOCAL.includes(new URL(url).hostname);
if (!isLocal(BASE) || !isLocal(`http://${AUTH}`) || !process.env.FIRESTORE_EMULATOR_HOST) {
  console.error("co_owner_matrix: refusing to run: the app and Auth must be local and FIRESTORE_EMULATOR_HOST must be set.");
  process.exit(2);
}

const CAST = {
  owner: { email: "admin@example.edu", sub: "seed-admin", name: "Team Admin" }, // the seeded App owner
  coOwner: { email: "v5-co@example.edu", sub: "v5-co", name: "V5 Co-owner" },
  superAdmin: { email: "v5-sa@example.edu", sub: "v5-sa", name: "V5 Super Admin" },
  admin: { email: "v5-admin@example.edu", sub: "v5-admin", name: "V5 Admin" },
};
const WHO = ["owner", "coOwner", "superAdmin", "admin"];
const NO_TERM = "v5NoSuchTerm0000";

/** A fresh emulator ID token for one of the cast (auth_time now: the owner-only writes need a sign-in ≤ 5 minutes). */
async function token(who) {
  const p = CAST[who];
  const res = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=fake-key`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ postBody: `id_token=${JSON.stringify({ sub: p.sub, email: p.email, email_verified: true, name: p.name })}&providerId=google.com`, requestUri: "http://localhost", returnSecureToken: true }),
  });
  const out = await res.json();
  if (!out.idToken) throw new Error(`the Auth emulator gave no token for the ${who}`);
  return out.idToken;
}

async function call(who, method, path, body) {
  const r = await fetch(BASE + path, {
    method,
    headers: { authorization: `Bearer ${await token(who)}`, ...(body !== undefined && { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

// ---------- the cast (added as the owner; idempotent) ----------
async function setUp() {
  const me = await call("owner", "GET", "/api/me");
  if (!me.body.owner) throw new Error("admin@example.edu is not the App owner here: run npm run seed first");
  for (const who of ["coOwner", "superAdmin", "admin"]) {
    const add = await call("owner", "POST", "/api/access", { action: "add", email: CAST[who].email, role: "admin", download: true });
    if (add.status !== 201 && add.status !== 409) throw new Error(`adding the ${who}: ${add.status} ${add.body.error ?? ""}`);
  }
  for (const who of ["coOwner", "superAdmin"]) {
    const up = await call("owner", "POST", "/api/access", { action: "update", email: CAST[who].email, role: "superadmin" });
    if (up.status !== 200) throw new Error(`making the ${who} a super admin: ${up.status} ${up.body.error ?? ""}`);
  }
  const co = await call("owner", "POST", "/api/owner/co-owners", { email: CAST.coOwner.email, coOwner: true });
  if (co.status !== 200) throw new Error(`marking the co-owner: ${co.status} ${co.body.error ?? ""} (at most 2: clear one under Access first)`);
  const check = await call("coOwner", "GET", "/api/me?lite=1");
  if (check.body.coOwner !== true) throw new Error("/api/me?lite=1 doesn't say coOwner for the co-owner");
  const plain = await call("superAdmin", "GET", "/api/me?lite=1");
  if (plain.body.coOwner !== false) throw new Error("/api/me?lite=1 says coOwner for a plain super admin");
}

// ---------- the matrix ----------
// [label, method, path, body, expected per WHO (owner, coOwner, superAdmin, admin)]; "skip" is not asked
const ROWS = [
  ["system", "GET", "/api/owner/system", undefined, ["ok", "ok", 403, 403]],
  ["verify (Check now)", "POST", "/api/owner/audit/verify", {}, ["ok", "ok", 403, 403]],
  ["alert", "GET", "/api/owner/audit/alert", undefined, ["ok", "ok", 403, 403]],
  ["secrets (read)", "GET", "/api/settings/secrets", undefined, ["ok", "ok", 403, 403]],
  ["secrets (save, empty body)", "POST", "/api/settings/secrets", {}, ["ok", "ok", 403, 403]],
  ["purge (no such term)", "POST", `/api/terms/${NO_TERM}/purge`, { confirmName: "nothing" }, ["ok", "ok", 403, 403]],
  ["transfer (cancel, none pending)", "POST", "/api/owner/transfer", { action: "cancel", id: "none" }, ["ok", 403, 403, 403]],
  ["co-owners (an address with no row)", "POST", "/api/owner/co-owners", { email: "v5-nobody@example.edu", coOwner: true }, ["ok", 403, 403, 403]],
  ["restore (no such term)", "POST", `/api/terms/${NO_TERM}/restore`, {}, ["ok", "ok", "ok", 403]],
  ["signout (the App owner)", "POST", "/api/access/signout", { email: CAST.owner.email }, ["skip", 403, 403, 403]],
  ["signout (a super admin row)", "POST", "/api/access/signout", { email: CAST.superAdmin.email }, ["ok", "ok", 403, 403]],
];

const got = (status) => (status === 401 || status === 403 || status >= 500 ? status : "ok");

async function main() {
  await setUp();
  const fails = [];
  const table = [];
  for (const [label, method, path, body, want] of ROWS) {
    const cells = [];
    for (let i = 0; i < WHO.length; i++) {
      if (want[i] === "skip") {
        cells.push("—");
        continue;
      }
      const r = await call(WHO[i], method, path, body);
      const g = got(r.status);
      const ok = g === want[i];
      cells.push(`${ok ? "" : "✗ "}${r.status}`);
      console.log(`${ok ? "PASS" : "FAIL"}  ${label} as ${WHO[i]}: ${r.status}${ok ? "" : ` (expected ${want[i]})`}`);
      if (!ok) fails.push(`${label} as ${WHO[i]}: ${r.status} ${String(r.body.error ?? "").slice(0, 120)}`);
    }
    table.push([label, ...cells]);
  }
  console.log(`\n${["route", ...WHO].join(" | ")}\n${table.map((row) => row.join(" | ")).join("\n")}`);
  await tearDown();
  if (fails.length) {
    console.log(`\n${fails.length} cell(s) failed:\n${fails.join("\n")}`);
    process.exit(1);
  }
  console.log(`\nAll ${table.length} routes answered as expected for all four people.`);
}

/** The cast goes again (the co-owner flag first, then the rows, confirmed; a last super admin stays, and says so). */
async function tearDown() {
  await call("owner", "POST", "/api/owner/co-owners", { email: CAST.coOwner.email, coOwner: false });
  for (const who of ["coOwner", "superAdmin", "admin"]) {
    const r = await call("owner", "POST", "/api/access", { action: "remove", email: CAST[who].email, confirm: true });
    if (r.status !== 200 && r.status !== 404) console.log(`note: the ${who} row stays (${r.status} ${r.body.error ?? ""})`);
  }
}

main().catch((err) => {
  console.error(`co_owner_matrix: ${err.message}`);
  process.exit(1);
});
