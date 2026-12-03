// node --test src/lib/owner-text.test.mjs — round 6 §2.6, §3.7, §4.1, §4.3: the words of the App owner's screens
// (Ownership, System, the sending account, the model key, the Access page's owner line and "Sign out everywhere", the
// permanent delete), and guards that the retired server-variable sentences and the bring-your-own-key UI are gone.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import "./ts-resolve.mjs";

const T = await import("./owner-text.ts");

const AT = "2026-10-22T16:00:00.000Z"; // 12:00 PM ET

test("Ownership: the plain paragraph, the scheduled line, the pending line and the recipient's banner (§2.6)", () => {
  assert.equal(T.YOU_ARE_OWNER, "You're the App owner.");
  assert.equal(
    T.transferExplainer("erin@example.edu"),
    "Ownership moves to erin@example.edu automatically in 48 hours. You can cancel until then. After that you lose all access and can't sign in.",
  );
  assert.equal(T.transferScheduled(AT), "Transfer scheduled for Oct 22, 2026, 12:00 PM ET.");
  assert.equal(T.ownershipMoves("erin@example.edu", AT), "Ownership moves to erin@example.edu at Oct 22, 2026, 12:00 PM ET.");
  assert.equal(
    T.recipientBanner("owner@example.edu", AT),
    "owner@example.edu is making you the App owner. This happens automatically at Oct 22, 2026, 12:00 PM ET unless they cancel.",
  );
});

test("a transfer the system cancelled says why, in words; one the owner cancelled, or a pending one, says nothing here", () => {
  const t = (cancelledBy, status = "cancelled") => ({ status, cancelledBy, to: "erin@example.edu" });
  assert.equal(
    T.systemCancelledText(t("system:recipient_ineligible")),
    "The transfer to erin@example.edu was cancelled: when the 48 hours ended, erin@example.edu was no longer a current Admin or Super admin with a signed-in .edu Google account.",
  );
  assert.match(T.systemCancelledText(t("system:owner_changed")), /^The transfer to erin@example\.edu was cancelled: app ownership changed in the meantime/);
  assert.equal(
    T.systemCancelledText(t("system:break_glass")),
    "The transfer to erin@example.edu was cancelled: the project owner reset app ownership with the recovery procedure in the handoff guide.",
  );
  assert.equal(T.systemCancelledText(t("owner@example.edu")), null);
  assert.equal(T.systemCancelledText(t(null, "pending")), null);
  assert.equal(T.systemCancelledText(t("system:recipient_ineligible", "completed")), null);
});

test("the Access page: the owner line (not a row) and the pending note", () => {
  assert.equal(T.ownerLine("owner@example.edu", "2026-03-02T15:00:00.000Z"), "App owner: owner@example.edu (since Mar 2, 2026)");
  assert.match(T.ownerPendingNote("erin@example.edu", AT), /^Ownership moves to erin@example\.edu at Oct 22, 2026, 12:00 PM ET unless the App owner cancels\./);
  assert.match(T.ownerPendingNote("erin@example.edu", null), /when the 48-hour waiting time ends/, "a super admin who isn't the owner doesn't get the time");
});

test("Sign out everywhere: what each answer means, in words", () => {
  assert.deepEqual(T.signoutText("pat@example.edu", "revoked"), { ok: true, text: "pat@example.edu was signed out everywhere. Their access is unchanged; they can sign in again." });
  assert.equal(T.signoutText("pat@example.edu", "no user").ok, true);
  assert.match(T.signoutText("pat@example.edu", "no user").text, /never signed in/);
  assert.equal(T.signoutText("pat@example.edu", "failed").ok, false);
  assert.match(T.signoutConfirmBody("pat@example.edu"), /access isn't changed/);
});

test("the permanent delete: the progress line and the plain words", () => {
  assert.equal(T.purgeProgress(1200, 3000), "Deleted 1,200 of about 3,000…");
  assert.equal(T.purgeProgress(450, 400), "Deleted 450 of about 450…", "never 'of about' fewer than deleted");
  assert.match(T.purgeExplainer("Fall 2027"), /can't be undone/);
  assert.match(T.purgeExplainer("Fall 2027"), /activity record is never deleted/);
  assert.equal(T.purgeDone("Fall 2027"), "Fall 2027 was deleted permanently.");
});

test("Settings › System: env names as set / missing / still set but ignored, never a value; the bootstrap reminder word for word", () => {
  assert.deepEqual(T.envWords("SIGNIN_AUDIT_KEY", "set"), { words: "set", tone: "ok" });
  assert.deepEqual(T.envWords("DEVICE_KEY", "missing"), { words: "missing", tone: "bad" });
  assert.deepEqual(T.envWords("SOME_OLD_NAME", "ignored"), { words: "still set but ignored", tone: "warn" });
  assert.deepEqual(T.envWords("BOOTSTRAP_OWNER_EMAIL", "ignored"), { words: "still set but ignored", tone: "warn" });
  assert.equal(T.envWords("BOOTSTRAP_OWNER_EMAIL", "missing").tone, "ok", "after the first sign-in it isn't needed");
  assert.equal(T.envWords("FIREBASE_STORAGE_BUCKET", "ignored").words, "not used here");
  assert.equal(T.BOOTSTRAP_REMINDER, "BOOTSTRAP_OWNER_EMAIL is still set; it's ignored now. Remove it at handoff.");
});

test("Settings › System: the SETTINGS_KEY and AUDIT_HMAC_KEYS missing reasons in plain words", () => {
  const reasons = T.envMissingReasons({ AUDIT_HMAC_KEYS: "missing", SETTINGS_KEY: "missing", DEVICE_KEY: "set", BOOTSTRAP_OWNER_EMAIL: "missing", SIGNIN_AUDIT_KEY: "missing" });
  assert.equal(reasons.length, 3, "the bootstrap address being unset is not a problem");
  assert.match(reasons[0], /^AUDIT_HMAC_KEYS is missing, so the activity record can't be signed and every recorded action/);
  assert.match(reasons[1], /^SETTINGS_KEY is missing, so the model key can't be stored/);
  assert.match(reasons[2], /^SIGNIN_AUDIT_KEY is missing/);
  assert.deepEqual(T.envMissingReasons({ AUDIT_HMAC_KEYS: "set", SETTINGS_KEY: "set" }), []);
  assert.match(T.settingsKeyMissing("the sending account", "email stays off"), /^SETTINGS_KEY isn't set on the server, so the sending account can't be stored and email stays off\./);
});

test("Settings › System: the integrity line and [Check now]'s status sentence (counts only, never entry contents)", () => {
  assert.equal(T.integrityLine({ seq: 12_400, lastVerifiedSeq: 12_345, lastVerifiedAt: "2026-10-22T00:40:00.000Z", checkpoint: "valid" }), "Audit integrity: verified through #12,345 (Oct 21, 8:40 PM ET)");
  assert.equal(T.integrityLine({ seq: 40, lastVerifiedSeq: 0, lastVerifiedAt: null, checkpoint: "none" }), "Audit integrity: not checked yet (40 entries so far). Press Check now.");
  assert.equal(T.integrityLine({ seq: 0, lastVerifiedSeq: 0, lastVerifiedAt: null, checkpoint: "none" }), "Audit integrity: nothing recorded yet.");
  // a checkpoint this server's key didn't sign (the round 6 doc, or a hand-written one) counts as no check at all
  // (round 6.1 fix 2): the status route gives lastVerifiedSeq 0 for it, and the line says why
  const why = {
    unsigned: "The saved checkpoint isn't signed by this server, so the next check starts from the first entry.",
    bad: "The saved checkpoint was changed in the database after it was written, so the next check starts from the first entry.",
    unknown_key: "The saved checkpoint was signed with a key this server no longer has (AUDIT_HMAC_KEYS is missing an older key): add it back, or the next check starts from the first entry.",
  };
  for (const state of ["unsigned", "bad", "unknown_key"]) {
    assert.equal(T.integrityLine({ seq: 40, lastVerifiedSeq: 0, lastVerifiedAt: null, checkpoint: state }), `Audit integrity: not checked yet (40 entries so far). Press Check now. ${why[state]}`, state);
  }
  const base = { ok: true, chainOk: true, verifiedThrough: 12_345, from: 10_345, walked: 2_000, more: false, headSeq: 12_345, checkedAt: "2026-10-22T00:40:00.000Z", checkpoint: "valid", full: false, fullDone: false, lastFullAt: null, problems: [] };
  assert.equal(T.verifySentence(base), "Audit integrity: verified through #12,345 (Oct 21, 8:40 PM ET)");
  assert.equal(T.verifySentence({ ...base, verifiedThrough: 2_000, more: true, headSeq: 12_345 }), "Verified through #2,000 of #12,345 so far. Press Check now again to continue.");
  assert.match(T.verifySentence({ ...base, walked: 0 }), /Nothing new since the last check/);
  const bad = { ...base, ok: false, chainOk: false, problems: [{ seq: 1204, kind: "hash", text: "Entry #1,204 was changed after it was written." }] };
  assert.equal(T.verifySentence(bad), "Found 1 problem in the activity record (checked 2,000 entries after #10,345). Nothing was changed by this check.");
  assert.equal(T.verifyTone(bad), "bad");
  assert.equal(T.verifyTone(base), "ok");
  // the re-check from the first entry (round 6.1 fix 2): in progress, and done
  assert.equal(T.verifySentence({ ...base, from: 0, verifiedThrough: 2_000, more: true, full: true }), "Verified through #2,000 of #12,345 so far from the first entry. Press Check now again to continue.");
  assert.equal(T.verifySentence({ ...base, from: 10_000, walked: 2_345, full: true, fullDone: true, lastFullAt: "2026-10-22T00:40:00.000Z" }), "Audit integrity: verified through #12,345 (Oct 21, 8:40 PM ET), the whole record re-checked from the first entry.");
  // a checkpoint the server didn't trust, the entries fine: the owner sees it once (a warning, not a failure), the
  // count of problems in the record stays at what the entries showed, and the sentence is the walk's own
  const unsigned = { seq: 12_000, kind: "checkpoint", text: "The saved checkpoint wasn't signed by this server (it was written before checkpoints were signed, or by hand in the database), so the whole log is checked again from the first entry." };
  const cpOnly = { ...base, ok: false, chainOk: true, checkpoint: "unsigned", from: 0, walked: 12_345, full: true, fullDone: true, problems: [unsigned] };
  assert.equal(T.verifySentence(cpOnly), "Audit integrity: verified through #12,345 (Oct 21, 8:40 PM ET), the whole record re-checked from the first entry.");
  assert.equal(T.verifyTone(cpOnly), "warn");
  const cpAndEdit = { ...cpOnly, chainOk: false, problems: [unsigned, bad.problems[0]] };
  assert.equal(T.verifySentence(cpAndEdit), "Found 1 problem in the activity record (checked 12,345 entries after #0). Nothing was changed by this check.");
  assert.equal(T.verifyTone(cpAndEdit), "bad");
  // the second resting line: when the whole record was last re-checked from the first entry
  assert.equal(T.fullWalkLine({ seq: 12_400, lastFullAt: null, fullWalkSeq: null }), "Whole record re-checked from the first entry: not yet (the next Check now starts there).");
  assert.equal(T.fullWalkLine({ seq: 12_400, lastFullAt: "2026-10-22T00:40:00.000Z", fullWalkSeq: null }), "Whole record re-checked from the first entry: Oct 21, 8:40 PM ET (done again every 7 days).");
  assert.equal(
    T.fullWalkLine({ seq: 12_400, lastFullAt: "2026-10-22T00:40:00.000Z", fullWalkSeq: 2_000 }),
    "Whole record re-checked from the first entry: Oct 21, 8:40 PM ET (done again every 7 days). A re-check from the first entry is in progress: through #2,000 of #12,400 so far; press Check now to continue it.",
  );
  assert.match(T.fullWalkLine({ seq: 12_400, lastFullAt: null, fullWalkSeq: 4_000 }), /^Whole record re-checked from the first entry: not yet .* through #4,000 of #12,400 so far/);
});

test("Settings › System: today's count, the flood caps, the estimated size with the 600 MB warning, the last 503", () => {
  const chain = { seq: 50_000, day: "2026-10-21", dayCount: 185, deniedToday: 0, actorsAtCap: 0, globalCapReached: false, estimatedBytes: 60_000_000, sizeWarning: false, keyConfigured: true, signingKeyId: "k1", checkpoint: "none", lastVerifiedSeq: 0, lastVerifiedAt: null, lastFullAt: null, fullWalkSeq: null };
  const ok = T.chainLines(chain);
  // the day is the program office's (Eastern time), said plainly (round 6.1 fix 5)
  assert.equal(ok.today, "Activity record today (Eastern time, 2026-10-21): 185 entries; 50,000 in all.");
  assert.equal(T.chainLines({ ...chain, dayCount: 1 }).today, "Activity record today (Eastern time, 2026-10-21): 1 entry; 50,000 in all.");
  assert.equal(ok.caps, "Daily limits: none reached today.");
  assert.equal(ok.size, "Estimated size: 60 MB of the 1 GB database (a warning shows at 600 MB).");
  assert.equal(ok.sizeTone, "ok");
  const full = T.chainLines({ ...chain, globalCapReached: true, actorsAtCap: 2, deniedToday: 230, estimatedBytes: 612_000_000, sizeWarning: true });
  assert.match(full.caps, /^The app-wide daily limit is reached: until midnight Eastern time only the owner's sign-in/);
  assert.ok(!/Pacific/.test(`${ok.today} ${full.caps}`), "the Pacific day is the database quota's, never the activity record's");
  assert.match(full.caps, /2 people have reached today's activity limit\. 230 refused sign-ins today\./);
  assert.equal(full.capTone, "bad");
  assert.match(full.size, /612 MB of the 1 GB database\. Over 600 MB/);
  assert.equal(full.sizeTone, "warn");
  assert.match(T.quotaLine("2026-10-22T00:40:00.000Z"), /^Last "daily database limit" error this server saw: Oct 21, 2026, 8:40 PM ET\.$/);
  assert.match(T.quotaLine(null), /^No "daily database limit" error since this server started\.$/);
});

test("the model key: only a fingerprint and who saved it when, never the value", () => {
  assert.equal(T.savedLine({ fp: "…a1b2", updatedAt: "2026-10-21T18:00:00.000Z", updatedBy: "owner@example.edu" }), "Saved Oct 21, 2026 by owner@example.edu · fingerprint …a1b2");
});

// ---------- guards on the UI files (src/app, src/components) ----------
const SRC = fileURLToPath(new URL("../", import.meta.url));
function uiFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "api") out.push(...uiFiles(p)); // the server routes are not UI
    } else if (/\.(tsx|ts)$/.test(name)) out.push(p);
  }
  return out;
}
const UI = [...uiFiles(join(SRC, "app")), ...uiFiles(join(SRC, "components"))];

test("no UI text tells anyone to set a server variable for email or the model, and the bring-your-own key is gone (§4.1)", () => {
  for (const file of UI) {
    const text = readFileSync(file, "utf8");
    for (const bad of ["SMTP_URL", "RESEND_API_KEY", "EMAIL_FROM", "EMAIL_REPLY_TO", "ANTHROPIC_API_KEY", "GROQ_API_KEY", "ASSISTANT_LLM", "Parth sets", "llm-keys", "Bring your own", "apiKey: getLlmKey"]) {
      assert.ok(!text.includes(bad), `${file} still says ${bad}`);
    }
  }
  let gone = false;
  try {
    statSync(join(SRC, "lib", "llm-keys.ts"));
  } catch {
    gone = true;
  }
  assert.ok(gone, "src/lib/llm-keys.ts is deleted (BYO keys are gone)");
});

test("the Access page has no pinned super admins any more; it shows the owner line instead", () => {
  const access = readFileSync(join(SRC, "app", "(app)", "access", "page.tsx"), "utf8");
  assert.ok(!/pinned|superAdmins/.test(access));
  assert.match(access, /ownerLine\(data\.owner\.email, data\.owner\.since\)/);
});

test("client-built exports claim BEFORE building (§3.1): cheat sheet, school master, zips, audit and diff workbooks, copy IDs", () => {
  const read = (...p) => readFileSync(join(SRC, "app", "(app)", ...p), "utf8");
  const grid = read("grid", "page.tsx");
  assert.match(grid, /claimThenBuild\(\s*\(\) => postAudit\(term\.id, \{ action: "export", runId: run\.id, versionId: version\.id, file: "cheat_sheet\.xlsx" \}\),\s*\(\) =>\s*engine\("export"/);
  const exports = read("exports", "page.tsx");
  assert.match(exports, /claimThenBuild\(\(\) => record\(\{ \.\.\.filesRef, action: "export", file: "advisors\.zip" \}\), \(\) => saveZip\(zipName, zipped\)\)/);
  assert.match(exports, /copyAfterClaim\(\(\) => record\(\{ \.\.\.ref, action: "copy_ids", sectionKey: selKey \}\), \(\) => selIds\.join\("\\n"\)\)/);
  assert.match(exports, /claimThenBuild\(\(\) => record\(\{ \.\.\.ref, action: "export", file: "school_master\.xlsx" \}\), \(\) => previewMaster\(masterTemplate\)\)/);
  assert.ok(!/navigator\.clipboard\.writeText\(selIds/.test(exports), "no copy before the claim");
  const email = read("exports", "ProgramMessage.tsx");
  assert.match(email, /claimThenBuild\(\s*\(\) => api\.postAudit\(term\.id, \{ runId: source\.run\.id, versionId: source\.version\.id, action: "export", file: "advisors\.zip" \}\),\s*\(\) => saveZip\(/);
  const history = read("history", "page.tsx");
  assert.match(history, /claimThenBuild\(\(\) => record\(\{ \.\.\.auditRef, action: "export", file: "audit\.xlsx" \}\), build\)/);
  assert.match(history, /claimThenBuild\(\s*\(\) => record\(\{ runId: c\.b\.runId, versionId: c\.b\.versionId, action: "export", file: "diff\.xlsx" \}\),\s*\(\) =>\s*saveXlsx\(`diff_run/);
});

test("Ask's citations travel with apply (the staff plan's batch write and the advisor's Ask)", () => {
  const ask = readFileSync(join(SRC, "components", "AskBox.tsx"), "utf8");
  assert.match(ask, /kind: "batch",[\s\S]*?withCitations\(\{ citations: rows\.flatMap\(\(r\) => r\.citations\) \}\)/);
  const advisor = readFileSync(join(SRC, "app", "advisor", "[termId]", "page.tsx"), "utf8");
  assert.match(advisor, /via: "ask",\s*citations: p\.citations,/);
  assert.match(advisor, /api\.advisorRevert\(termId, versionId, p\.citations\)/);
  assert.match(advisor, /api\.advisorRevert\(termId, versionId, cited\.current\.get\(versionId\)\)/);
});
