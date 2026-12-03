// node --test src/lib/settings-autosave.test.mjs — round 9 (C5): Settings forms save as you type. Advisor addresses save
// by row (PATCH /api/settings/program-recipients {programRecipientsPatch}, merged on the server, null clears a program);
// the model key keeps its explicit Save. Real route handler on the in-memory Firestore; synthetic addresses only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { entriesAfter, seqOf } = await import("./chain-test.mjs");

const R = { emailSettings: await import(new URL("../app/api/settings/program-recipients/route.ts", import.meta.url).href) };
let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
}
const patch = (body, email = fx.ED) => fx.call(R.emailSettings, "PATCH", { email, body }, env);
const ok = (r, status = 200) => assert.equal(r.status, status, `${r.status} ${r.text.slice(0, 300)}`);
const saved = () => env.db.read("workspaces/ws1").programRecipients;

test("programRecipientsPatch: one row at a time, merged into the saved map; null clears a row; the entry names only that row", async () => {
  fresh();
  ok(await patch({ programRecipients: { BIDA: { to: "adv.one@school.edu", cc: "" }, MAM: { to: "adv.two@school.edu", cc: "dir@school.edu" } } }));
  const since = seqOf(env);
  const r = await patch({ programRecipientsPatch: { MAM: { to: "adv.three@school.edu", cc: "dir@school.edu" } } });
  ok(r);
  assert.deepEqual(saved(), { BIDA: { to: "adv.one@school.edu", cc: "" }, MAM: { to: "adv.three@school.edu", cc: "dir@school.edu" } }, "BIDA kept");
  assert.deepEqual(r.json.programRecipients, saved());
  assert.deepEqual(entriesAfter(env, since).map((e) => [e.type, e.details]), [
    ["settings.email_program_recipients", { programs: ["MAM"], before: { MAM: { to: "adv.two@school.edu", cc: "dir@school.edu" } }, after: { MAM: { to: "adv.three@school.edu", cc: "dir@school.edu" } } }],
  ]);
  ok(await patch({ programRecipientsPatch: { BIDA: null } }));
  assert.deepEqual(Object.keys(saved()), ["MAM"]);
  // the same row again: nothing written, nothing logged
  const again = seqOf(env);
  ok(await patch({ programRecipientsPatch: { MAM: { to: "adv.three@school.edu", cc: "dir@school.edu" } } }));
  assert.equal(seqOf(env), again);
});

// Review round 9: Remember for every term on Export sent the whole map built from what the page loaded, and the
// workspace write (an update, so a cleared program goes) then dropped a program added under Settings since.
test("Remember for every term sends a patch, so a program added under Settings after Export loaded is kept", async () => {
  fresh();
  const { rememberedRecipients } = await import("./program-message.ts");
  ok(await patch({ programRecipients: { BIDA: { to: "adv.one@school.edu", cc: "" } } }));
  // Export loaded here (BIDA only); another tab now adds MISM under Settings › Advisor addresses
  ok(await patch({ programRecipientsPatch: { MISM: { to: "adv.four@school.edu", cc: "" } } }));
  const since = seqOf(env);
  const typed = [
    { name: "BIDA", to: "adv.one@school.edu", cc: "dir@school.edu" },
    { name: "MAM", to: "", cc: "" },
  ];
  ok(await patch({ programRecipientsPatch: rememberedRecipients(typed) }));
  assert.deepEqual(saved(), { BIDA: { to: "adv.one@school.edu", cc: "dir@school.edu" }, MISM: { to: "adv.four@school.edu", cc: "" } }, "MISM kept");
  assert.deepEqual(entriesAfter(env, since).map((e) => e.details.programs), [["BIDA"]], "the entry names only the typed row");
});

test("programRecipientsPatch: a bad address, a bad shape, or both forms at once are refused before anything is written", async () => {
  fresh();
  const since = seqOf(env);
  for (const [body, re] of [
    [{ programRecipientsPatch: { BIDA: { to: "not-an-address", cc: "" } } }, /BIDA: not an email address: not-an-address/],
    [{ programRecipientsPatch: { BIDA: "adv.one@school.edu" } }, /must map each program to \{to, cc\} or null/],
    [{ programRecipientsPatch: [] }, /must map each program/],
    [{ programRecipientsPatch: { BIDA: null }, programRecipients: {} }, /not both/],
  ]) {
    const r = await patch(body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.json.error, re);
  }
  assert.equal(seqOf(env), since);
  assert.equal(saved(), undefined);
});

test("Settings: the addresses form autosaves with a status line; the model key panel keeps its Save and stays write-only", () => {
  const read = (rel) => readFileSync(new URL(`../app/(app)/settings/${rel}`, import.meta.url), "utf8");
  const advisors = read("AdvisorEmails.tsx");
  const page = read("page.tsx");
  for (const gone of ["Save reply-to", "Save note address", "Save advisor emails for every term"]) {
    assert.ok(!advisors.includes(gone) && !page.includes(gone), gone);
  }
  // (round 10 review: `workspaceId` is the platform operator's open term's, undefined for everyone else)
  assert.match(advisors, /api\.patchProgramRecipients\(\{ programRecipientsPatch: patch, workspaceId \}, opts\)/);
  assert.match(advisors, /if \(!Object\.keys\(patch\)\.length\) return;/);
  assert.match(page, /import \{ AdvisorEmailsForm \} from "\.\/AdvisorEmails";/);
  assert.match(page, /<Panel title="Advisor addresses"/);
  // the app sends no email: no sending account or email settings panel is mounted
  assert.ok(!/SendingAccount|EmailSettings/.test(page));
  const src = read("ModelKey.tsx");
  assert.match(src, /"Saving…" : "Save"/, "ModelKey.tsx keeps its Save");
  assert.doesNotMatch(src, /useAutosave/, "ModelKey.tsx is never autosaved");
});
