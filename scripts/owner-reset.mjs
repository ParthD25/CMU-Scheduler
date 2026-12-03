// Break-glass (round 6 §2.7): replace the App owner when the owner's Google account is lost, or was deleted and
// re-created (a new uid), so the in-app transfer can't be used. Run by a GCP project owner of the Firebase project
// (in practice Parth, who keeps the project, docs/HANDOFF.md), with the Admin SDK, like scripts/purge-term.mjs.
// It is honest about what it is: anyone who can run it already holds the project and could edit the database in the
// console. The value is that the reset is RECORDED in the hidden activity log (owner.break_glass), not silent.
//   Refuses unless --confirm "<current owner address>" equals system/owner.email (on a system whose owner record was
//   deleted in the console, --confirm none), and --to is a plain .edu address with a Firebase Auth user: verified,
//   signed in with Google before, its Google id (sub) known. Then, in ONE transaction (all or nothing):
//     - the new owner record: {email, uid, googleSub (from the Auth user's Google provider entry), since: now,
//       gen: gen + 1, transferId: null, previous: the old owner, pendingEffectiveAt / pendingTo: null};
//     - a pending transfer, if any, marked cancelled with cancelledBy "system:break_glass" (a transfer whose 48 hours
//       are over is refused instead: it already took effect, so let it complete and reset the new owner if needed);
//     - the new owner's own access row removed (the owner has no row; with one they'd be checked as that row), and
//       the old address's row too when the address changes; each logged as access.removed;
//     - when the address changes, the old owner's workspaces move to the new owner exactly as a completed transfer
//       moves them (owner.ts applyCompletion step 7), so nothing they could reach is lost;
//     - the chain entries, through src/lib/audit-chain.ts (one implementation of the hash): owner.break_glass with
//       actor {kind: "script", email: the Google principal running it, uid: ""}.
//   After the commit (best effort, never undoing the reset): the old account's sessions are revoked
//   (auth.sessions_revoked). The app sends no email (owner decision, 2026-10-29): whoever runs it tells both
//   addresses. Prints counts only, never the activity log's contents.
// Needs AUDIT_HMAC_KEYS in the shell (the Vercel value): the entry must be signed with the key the app verifies with,
// so without it nothing is changed. Target: the emulators by default (.env.local); the real project only with
// FIRESTORE_EMULATOR_HOST= FIREBASE_AUTH_EMULATOR_HOST= (empty), gcloud ADC and ALLOW_PRODUCTION_RESET=1.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Timestamp } from "firebase-admin/firestore";
import { connect, loadEnvLocal, Refusal, scriptContext } from "./admin-target.mjs";

await import(new URL("../src/lib/ts-resolve.mjs", import.meta.url).href);
const lib = (name) => import(new URL(`../src/lib/${name}.ts`, import.meta.url).href);
const { appendAudit, parseChainKeys } = await lib("audit-chain");
const { authUserProblem, foldEmail, parseOwnerDoc, parseTransferDoc, recipientAddressProblem, TRANSFER_DOC } = await lib("owner");
const { runWithRequestContext } = await lib("request-context");

export const USAGE = `Usage: AUDIT_HMAC_KEYS="<id:hex,...>" node scripts/owner-reset.mjs --confirm "<current owner address>" --to <new owner address>

Break-glass: makes --to the App owner when the owner's Google account is lost or was re-created, and records it in the
hidden activity log (owner.break_glass). --confirm must be the current App owner's address exactly ("none" only when the
owner record was deleted outside the app). --to must be a plain .edu address whose Google account has signed in to the
app before (it may be the same address, for a re-created account). A pending transfer is cancelled.
Target: the emulators by default (.env.local). The real project: FIRESTORE_EMULATOR_HOST= FIREBASE_AUTH_EMULATOR_HOST=
ALLOW_PRODUCTION_RESET=1, signed in with \`gcloud auth application-default login\` as a project owner.`;

export const BREAK_GLASS = "system:break_glass";
const MAX_TX_OPS = 500;

const usersDoc = (db, email) => db.collection("users").doc(email);
const wsDoc = (db, id) => db.collection("workspaces").doc(id);
const memberDoc = (db, id, email) => wsDoc(db, id).collection("members").doc(email);
const idsOf = (snap) => (Array.isArray(snap.get("workspaceIds")) ? snap.get("workspaceIds").filter((x) => typeof x === "string") : []);

/** Parse the command line: {confirm, to, help}. Throws Refusal (exit 2). */
export function parseResetArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: false, options: { confirm: { type: "string" }, to: { type: "string" }, help: { type: "boolean", short: "h" } } });
  } catch (err) {
    throw new Refusal(`${err.message}\n\n${USAGE}`);
  }
  const { confirm, to, help } = parsed.values;
  if (help) return { help: true, confirm: "", to: "" };
  if (!confirm?.trim() || !to?.trim()) throw new Refusal(`--confirm and --to are both required.\n\n${USAGE}`);
  return { help: false, confirm: confirm.trim(), to: to.trim() };
}

async function lookup(auth, email) {
  try {
    return await auth.getUserByEmail(email);
  } catch (err) {
    if (err?.code === "auth/user-not-found") return null;
    throw err;
  }
}

/**
 * The reset itself (the CLI below wraps it). `db` a Firestore, `auth` with getUserByEmail, `actor` the chain actor
 * ({kind: "script", email: principal, uid: "", role: null}), `keys` the parsed AUDIT_HMAC_KEYS, `now` server time (ms).
 * Throws Refusal with plain words when it changes nothing; any other throw also commits nothing.
 */
export async function resetOwner({ db, auth, confirm, to, actor, keys, now = Date.now() }) {
  if (!keys) throw new Refusal("set AUDIT_HMAC_KEYS in this shell (the Vercel value): the reset must be signed into the activity log, so nothing was changed.");
  const toEmail = foldEmail(to);
  const typed = foldEmail(confirm);
  const bad = recipientAddressProblem(toEmail);
  if (bad) throw new Refusal(`--to: ${bad}`);
  const authUser = await lookup(auth, toEmail);
  const authBad = authUserProblem(authUser);
  if (authBad) throw new Refusal(`--to: ${authBad}`);
  if ((authUser.email ?? "").toLowerCase() !== toEmail) throw new Refusal("--to: the Google account's address doesn't match exactly.");
  const googleSub = (authUser.providerData ?? []).find((p) => p.providerId === "google.com")?.uid;
  if (!googleSub) throw new Refusal("--to: the account has no Google sign-in on record.");
  const stamp = Timestamp.fromMillis(now);
  const out = await db.runTransaction(async (tx) => {
    // every read first (Firestore refuses a read after a write)
    const [o, t, b] = await tx.getAll(db.doc("system/owner"), db.doc(TRANSFER_DOC), db.doc("system/bootstrap"));
    const owner = parseOwnerDoc(o);
    if (!owner && !b.exists) throw new Refusal("the app has no owner yet: the first owner is set by the one-time bootstrap (docs/DEPLOYMENT.md), not by this script.");
    if (owner ? typed !== owner.email : typed !== "none") {
      throw new Refusal(owner ? "--confirm doesn't match the current App owner's address; nothing was changed." : 'the owner record is missing (deleted outside the app); run again with --confirm none to replace it.');
    }
    if (owner && owner.uid === authUser.uid && owner.email === toEmail && owner.googleSub === googleSub) {
      throw new Refusal("--to is already the App owner with this Google account; nothing to change.");
    }
    const transfer = parseTransferDoc(t);
    const pending = transfer?.status === "pending" ? transfer : null;
    if (pending && now >= pending.effectiveAt.toMillis()) {
      throw new Refusal(`a transfer to ${pending.to.email} took effect at ${pending.effectiveAt.toDate().toISOString()}; it completes on the next request to the app. Let it complete, then reset that owner if you still need to.`);
    }
    const from = owner?.email ?? null;
    const moving = !!from && from !== toEmail;
    const rowEmails = [...new Set([toEmail, ...(moving ? [from] : [])])];
    const rows = await tx.getAll(...rowEmails.map((e) => db.collection("access").doc(e)));
    const [usersFrom, usersTo] = moving ? await tx.getAll(usersDoc(db, from), usersDoc(db, toEmail)) : [null, null];
    const fromIds = usersFrom?.exists ? idsOf(usersFrom) : [];
    const wsSnaps = fromIds.length ? await tx.getAll(...fromIds.map((id) => wsDoc(db, id))) : [];
    const toMembers = fromIds.length ? await tx.getAll(...fromIds.map((id) => memberDoc(db, id, toEmail))) : [];
    const removed = rowEmails.filter((_, i) => rows[i].exists);
    const gen = (owner?.gen ?? pending?.ownerGen ?? 0) + 1;
    const newOwner = {
      email: toEmail,
      uid: authUser.uid,
      googleSub,
      since: stamp,
      gen,
      transferId: null,
      previous: owner ? { email: owner.email, uid: owner.uid } : null,
      pendingEffectiveAt: null,
      pendingTo: null,
    };
    const movedOwnership = moving ? fromIds.filter((_, i) => wsSnaps[i].exists && wsSnaps[i].get("ownerEmail") === from) : [];
    const joined = moving ? fromIds.filter((id, i) => wsSnaps[i].exists && wsSnaps[i].get("ownerEmail") !== from && !toMembers[i].exists) : [];
    await appendAudit(
      tx,
      actor,
      [
        {
          type: "owner.break_glass",
          target: { email: toEmail },
          details: {
            from,
            fromUid: owner?.uid ?? null,
            toUid: authUser.uid,
            gen,
            ownerRecordMissing: !owner,
            sameAddress: !moving && !!owner,
            cancelledTransferId: pending?.id ?? null,
            workspacesMoved: movedOwnership,
            workspacesJoined: joined,
          },
        },
        ...removed.map((email) => ({ type: "access.removed", target: { email }, details: { previousRole: String(rows[rowEmails.indexOf(email)].get("role") ?? "") || null, via: "break_glass" } })),
      ],
      { db, keys, now },
    );
    let ops = 3 + removed.length;
    tx.set(db.doc("system/owner"), newOwner);
    if (pending) {
      tx.set(db.doc(TRANSFER_DOC), { ...pending, status: "cancelled", cancelledAt: stamp, cancelledBy: BREAK_GLASS });
      ops += 1;
    }
    for (const email of removed) {
      tx.delete(db.collection("access").doc(email));
      tx.delete(db.collection("ask_prefs").doc(email));
      tx.delete(db.collection("user_prefs").doc(email)); // round 11: the walkthrough flag goes with the access
      ops += 3;
    }
    if (moving) {
      // as a completed transfer moves them: the old owner's memberships go; where they owned it, the new owner does
      const toIds = new Set(usersTo?.exists ? idsOf(usersTo) : []);
      fromIds.forEach((id, i) => {
        tx.delete(memberDoc(db, id, from));
        ops += 1;
        if (!wsSnaps[i].exists) return;
        if (movedOwnership.includes(id)) {
          tx.set(wsDoc(db, id), { ownerEmail: toEmail }, { merge: true });
          tx.set(memberDoc(db, id, toEmail), { role: "owner", invitedBy: from, createdAt: stamp }, { merge: true });
          ops += 2;
        } else if (joined.includes(id)) {
          tx.set(memberDoc(db, id, toEmail), { role: "admin", invitedBy: from, createdAt: stamp });
          ops += 1;
        }
        toIds.add(id);
      });
      if (usersFrom.exists) {
        tx.set(usersDoc(db, from), { workspaceIds: [], personalWorkspaceId: null, updatedAt: stamp }, { merge: true });
        ops += 1;
      }
      const personal = typeof usersTo.get("personalWorkspaceId") === "string" ? usersTo.get("personalWorkspaceId") : (movedOwnership[0] ?? null);
      tx.set(usersDoc(db, toEmail), { workspaceIds: [...toIds], personalWorkspaceId: personal, updatedAt: stamp, ...(usersTo.exists ? {} : { createdAt: stamp }) }, { merge: true });
      ops += 1;
    }
    if (ops > MAX_TX_OPS) throw new Refusal(`the reset touches ${ops} documents, more than one transaction can hold (${MAX_TX_OPS}); nothing was changed.`);
    return { owner, newOwner, pending, removed, movedOwnership, joined, ops };
  });
  return { ...out, entries: 1 + out.removed.length };
}

/** After the commit, best effort: the old account signed out everywhere, with its chain entry. Never throws. */
export async function revokeOld({ db, auth, actor, keys, previous, newUid }) {
  if (!previous?.uid || previous.uid === newUid) return "none";
  let result;
  try {
    await auth.revokeRefreshTokens(previous.uid);
    result = "revoked";
  } catch (err) {
    result = err?.code === "auth/user-not-found" ? "no user" : "failed";
  }
  try {
    await db.runTransaction((tx) => appendAudit(tx, actor, { type: "auth.sessions_revoked", target: { email: previous.email }, details: { reason: "break_glass", result } }, { db, keys }));
  } catch {
    /* the reset stands; the revoke's own entry is the one best-effort entry (R6-10) */
  }
  return result;
}

// ---------- the command line ----------
async function main() {
  const say = (msg) => console.log(`owner-reset: ${msg}`);
  let args;
  try {
    args = parseResetArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`owner-reset: ${err.message}`);
    process.exit(2);
  }
  if (args.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const keys = parseChainKeys(process.env.AUDIT_HMAC_KEYS); // from the shell only (never .env.local)
  if (!keys) {
    console.error('owner-reset: set AUDIT_HMAC_KEYS in this shell (the "id:hex,..." value from Vercel): the reset is signed into the activity log, so nothing was changed. `read -rs AUDIT_HMAC_KEYS && export AUDIT_HMAC_KEYS` keeps it out of the shell history.');
    process.exit(2);
  }
  loadEnvLocal({ skip: ["AUDIT_HMAC_KEYS"] });
  try {
    const target = await connect({ auth: true });
    if (!target.emulator && process.env.ALLOW_PRODUCTION_RESET !== "1") {
      throw new Refusal("refusing to change the real project without ALLOW_PRODUCTION_RESET=1 (the emulators are the default).");
    }
    say(`target ${target.target}; running as ${target.principal}`);
    const actor = { email: target.principal, uid: "", role: null, kind: "script" };
    await runWithRequestContext(scriptContext("scripts/owner-reset.mjs"), async () => {
      const r = await resetOwner({ db: target.db, auth: target.auth, confirm: args.confirm, to: args.to, actor, keys });
      say(`done: ${r.newOwner.email} is the App owner (record generation ${r.owner?.gen ?? "none"} → ${r.newOwner.gen}).`);
      say(`${r.pending ? "1 pending transfer cancelled" : "no pending transfer"}; ${r.removed.length} access row(s) removed; ${r.movedOwnership.length} workspace(s) moved, ${r.joined.length} joined; ${r.entries} activity-log entr${r.entries === 1 ? "y" : "ies"} written.`);
      const revoked = await revokeOld({ db: target.db, auth: target.auth, actor, keys, previous: r.newOwner.previous, newUid: r.newOwner.uid });
      if (revoked !== "none") say(`the previous owner's sessions: ${revoked}.`);
      say("email: none (the app sends no email since 2026-10-29); tell both addresses yourself.");
    });
    process.exit(0);
  } catch (err) {
    if (err instanceof Refusal) {
      console.error(`owner-reset: ${err.message}`);
      process.exit(2);
    }
    const name = err?.constructor?.name ?? "error";
    console.error(`owner-reset: failed (${name}${err?.code ? ` ${err.code}` : ""}${err?.status ? ` ${err.status}` : ""}); nothing was changed.${name === "ChainError" ? ` ${err.message}` : ""}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
