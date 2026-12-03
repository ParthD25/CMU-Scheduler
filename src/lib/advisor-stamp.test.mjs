// node --test src/lib/advisor-stamp.test.mjs — round 5 live retest (round 6 §12 items 1, 2, 5): the advisor home's stamp
// and sentence follow the live permission; a live permission change is told once in plain words (never a sign-out); a
// term link with the wrong letter case still says "Term not found." (kept as is, through the real route).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { advisorStamp, permissionChangeNotice } = await import("./access-state.ts");
const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");

test("§12.1 the stamp and the sentence: Can edit says CAN EDIT and the edit wording; Read only keeps today's text", () => {
  assert.deepEqual(advisorStamp(true), {
    stamp: "CAN EDIT",
    blurb: "You can change sections for your students directly; each change is saved and can be reverted under My changes.",
  });
  assert.deepEqual(advisorStamp(false), { stamp: "READ ONLY · REQUESTS", blurb: "Section changes are requests that staff approve or reject." });
});

test("§12.1 the advisor home reads the live permission (the provider's me), not a hard-coded stamp", () => {
  const page = readFileSync(new URL("../app/advisor/page.tsx", import.meta.url), "utf8");
  assert.match(page, /const \{ stamp, blurb \} = advisorStamp\(me\.canEdit\)/);
  assert.match(page, /<Stamp tone="ink">\{stamp\}<\/Stamp>/);
  assert.ok(!page.includes(">READ ONLY · REQUESTS<"), "no hard-coded stamp left");
  // the provider replaces `me` when a lite check brings new permissions, so the page re-renders with them
  const provider = readFileSync(new URL("../app/advisor/AdvisorProvider.tsx", import.meta.url), "utf8");
  assert.match(provider, /me: \{ \.\.\.g\.me, advisor, canEdit, canDownload \}/);
});

test("§12.2 one clear notice per live change: Read only, Can edit, downloads on, downloads off; nothing when nothing changed", () => {
  const edit = { canEdit: true, canDownload: false };
  const read = { canEdit: false, canDownload: false };
  assert.equal(permissionChangeNotice(edit, read), "Your access changed to Read only. You can still ask for changes.");
  assert.equal(permissionChangeNotice(read, edit), "Your access changed to Can edit.");
  assert.equal(permissionChangeNotice(read, { canEdit: false, canDownload: true }), "Downloads are now on for your access.");
  assert.equal(permissionChangeNotice({ canEdit: false, canDownload: true }, read), "Downloads are now off for your access.");
  assert.equal(permissionChangeNotice(edit, edit), null);
  // both at once (one Permissions save): still one notice, both sentences
  assert.equal(
    permissionChangeNotice({ canEdit: true, canDownload: true }, { canEdit: false, canDownload: false }),
    "Your access changed to Read only. You can still ask for changes. Downloads are now off for your access.",
  );
});

test("§12.2 the provider shows the notice as a toast and never signs out on a permission change", () => {
  const provider = readFileSync(new URL("../app/advisor/AdvisorProvider.tsx", import.meta.url), "utf8");
  assert.match(provider, /permissionChangeNotice\(shownPerms, \{ canEdit, canDownload \}\)/);
  assert.match(provider, /showToast\(\{ tone: "info", title: told \}/);
});

test("§12.5 the advisor term link is case-sensitive and a different-case id still says exactly \"Term not found.\"", async () => {
  const env = installTestFirestore();
  fx.seedWorld(env);
  forgetNoAccess("ann@school.edu");
  const route = await import(new URL("../app/api/advisor/terms/[termId]/route.ts", import.meta.url).href);
  const ok = await fx.call(route, "GET", { email: "ann@school.edu", params: { termId: "t1" } }, env);
  assert.equal(ok.status, 200);
  const wrongCase = await fx.call(route, "GET", { email: "ann@school.edu", params: { termId: "T1" } }, env);
  assert.equal(wrongCase.json.error, "Term not found.");
  assert.equal(wrongCase.status, 404);
});
