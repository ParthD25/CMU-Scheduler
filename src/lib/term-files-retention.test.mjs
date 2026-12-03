// node --test src/lib/term-files-retention.test.mjs — issue #76 (uploaded files kept per term), VERIFY ONLY: through the
// REAL routes on the in-memory Firestore (no Storage bucket, so the Firestore-chunk backend), an uploaded workbook
// (a) lands as archives/{id} + archive_blobs/{id} + parts/0..n with its provenance recorded, (b) reads back byte for byte
// on a later request (a reload) and is not filed again for the same bytes, (c) is moved to Deleted terms on a soft
// delete and SURVIVES the term's permanent delete (by design: ARCHIVES_KEPT), and (d) a Files delete removes the blob
// and every part, leaving only a deleted:true tombstone. (e) pins a known gap: a failed blob delete is swallowed and
// leaves orphan parts (archive.ts deleteBytes; reported, not fixed here). Synthetic bytes only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { installTestFirestore } = await import("./test-firestore.mjs");
const fx = await import("./advisor-fixture.mjs");
const { forgetNoAccess } = await import("./firebaseAdmin.ts");
const { forgetWorkspaces } = await import("./workspaces.ts");
const { forgetPending } = await import("./owner.ts");
const { failWrites } = await import("./chain-test.mjs");
const { FIRESTORE_CHUNK_BYTES } = await import("./archive-chunks.ts");
const { ARCHIVES_KEPT } = await import("./purge.ts");

const API = new URL("../app/api/", import.meta.url);
const route = (p) => import(new URL(`${p}/route.ts`, API).href);
const R = { files: await route("files"), file: await route("files/[id]"), term: await route("terms/[termId]"), purge: await route("terms/[termId]/purge") };

let env;
function fresh() {
  env = installTestFirestore();
  fx.seedWorld(env);
  for (const e of [fx.ERIN, fx.ED, fx.SUPER]) {
    forgetNoAccess(e);
    forgetWorkspaces(e);
  }
  forgetPending();
}
const sha = (b) => createHash("sha256").update(b).digest("hex");
const paths = (prefix) => [...env.db.docs.keys()].filter((p) => p === prefix || p.startsWith(`${prefix}/`)).sort();
/** 2.5 chunks of synthetic bytes: three parts. */
const BYTES = Buffer.from(Array.from({ length: Math.floor(FIRESTORE_CHUNK_BYTES * 2.5) }, (_, i) => (i * 31 + 7) & 0xff));

const upload = (bytes = BYTES) =>
  fx.call(R.files, "POST", {
    email: fx.ERIN,
    body: { year: 2027, program: "BIDA", filename: "Fall-2027-students.xlsx", data: bytes.toString("base64"), source: "upload", kind: "students", termId: "t1", inputHash: sha(bytes) },
  }, env);
/** GET /api/files/{id} with the body kept as bytes (fx.call reads text). */
async function download(id, email = fx.ERIN) {
  const req = new Request(`http://localhost/api/files/${id}`, { headers: { authorization: env.token(email) } });
  const res = await R.file.GET(req, { params: Promise.resolve({ id }) });
  return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()) };
}
const del = (id) => fx.call(R.file, "DELETE", { email: fx.ERIN, params: { id } }, env);
/** archive_blobs ids with no live archives/{id} (bytes nothing can reach any more). */
const orphanBlobs = () => {
  const ids = new Set(paths("archive_blobs").map((p) => p.split("/")[1]));
  return [...ids].filter((id) => {
    const f = env.db.read(`archives/${id}`);
    return !f || f.deleted === true;
  });
};

test("#76 an uploaded workbook is stored in Firestore chunks with its provenance, and reads back after a reload", async () => {
  fresh();
  const r = await upload();
  assert.equal(r.status, 201, r.text);
  const id = r.json.file.id;
  const doc = env.db.read(`archives/${id}`);
  // provenance: who, when, which term/workspace/program, what kind, the bytes' hash, the backend and the size
  assert.equal(doc.createdBy, fx.ERIN);
  assert.ok(doc.createdAt, "createdAt recorded");
  assert.deepEqual(
    [doc.workspaceId, doc.termId, doc.year, doc.program, doc.kind, doc.source, doc.inputHash, doc.backend, doc.size, doc.deleted, doc.termStatus],
    ["ws1", "t1", 2027, "BIDA", "students", "upload", sha(BYTES), "firestore", BYTES.length, false, "open"],
  );
  assert.deepEqual(paths(`archive_blobs/${id}`), [`archive_blobs/${id}`, ...[0, 1, 2].map((n) => `archive_blobs/${id}/parts/${n}`)]);
  assert.equal(env.db.read(`archive_blobs/${id}`).chunkCount, 3);
  // the chain names the filed file
  const filed = [...env.db.docs.entries()].find(([, d]) => d?.type === "workspace.file_filed" && d.details?.fileId === id);
  assert.ok(filed, "a workspace.file_filed chain entry");

  // a later session (fresh caches): the same bytes come back, and the same upload is not stored twice
  forgetWorkspaces(fx.ERIN);
  forgetNoAccess(fx.ERIN);
  const got = await download(id);
  assert.equal(got.status, 200);
  assert.ok(got.bytes.equals(BYTES), "byte-for-byte round trip across 3 parts");
  const before = paths("archive_blobs").length;
  const again = await upload();
  assert.equal(again.status, 200, again.text); // 200 (not 201): nothing new was filed
  assert.deepEqual([again.json.file.id, again.json.unchanged], [id, true]);
  assert.equal(paths("archive_blobs").length, before, "no second copy of the chunks");
});

test("#76 term delete then purge: the term's subtree goes, its uploaded files stay (Deleted terms) until a Files delete removes every chunk", async () => {
  fresh();
  const id = (await upload()).json.file.id;
  // soft delete: the file moves to the Deleted terms folder, bytes untouched
  const soft = await fx.call(R.term, "PATCH", { email: fx.ERIN, params: { termId: "t1" }, body: { status: "deleted", confirmName: "Fall 2027" } }, env);
  assert.equal(soft.status, 200, soft.text);
  assert.equal(env.db.read(`archives/${id}`).termStatus, "deleted");
  const blobsBefore = paths(`archive_blobs/${id}`);
  assert.equal(blobsBefore.length, 4);

  // permanent delete (App owner, fresh sign-in): call again until done, as the browser does
  let p;
  for (let i = 0; i < 10; i++) {
    p = await fx.call(R.purge, "POST", { email: fx.SUPER, params: { termId: "t1" }, body: { confirmName: "Fall 2027" } }, env);
    assert.equal(p.status, 200, p.text);
    if (p.json.done) break;
  }
  assert.equal(p.json.done, true);
  assert.equal(p.json.note, ARCHIVES_KEPT);
  assert.deepEqual(paths("terms/t1"), [], "nothing left under terms/t1");
  assert.equal(env.db.read("term_live/t1"), undefined);
  assert.ok(env.db.read("purges/t1"), "the purge record");
  // what the purge keeps on purpose: the filed file, its blob and every part, still downloadable
  assert.deepEqual(paths(`archive_blobs/${id}`), blobsBefore);
  assert.equal(env.db.read(`archives/${id}`).deleted, false);
  const kept = await download(id);
  assert.ok(kept.status === 200 && kept.bytes.equals(BYTES), "the kept file still reads back");

  // Files › delete: the blob and all parts are gone, the metadata doc stays as a tombstone
  const d = await del(id);
  assert.equal(d.status, 200, d.text);
  assert.deepEqual(paths(`archive_blobs/${id}`), [], "no chunk left behind");
  const tomb = env.db.read(`archives/${id}`);
  assert.deepEqual([tomb.deleted, tomb.deletedBy], [true, fx.ERIN]);
  assert.equal((await download(id)).status, 404);
  assert.deepEqual(orphanBlobs(), []);
});

test("#76 known gap (archive.ts deleteBytes, reported not fixed): a failed chunk delete is swallowed and leaves orphan parts", async () => {
  fresh();
  const id = (await upload()).json.file.id;
  const restore = failWrites(env, (p) => p.startsWith(`archive_blobs/${id}`));
  const d = await del(id);
  restore();
  assert.equal(d.status, 200, "the delete answers ok");
  assert.equal(env.db.read(`archives/${id}`).deleted, true);
  // pins today's behaviour: the bytes are still stored, unreachable from Files, and nothing retries their removal
  assert.equal(paths(`archive_blobs/${id}`).length, 4);
  assert.deepEqual(orphanBlobs(), [id]);
});
