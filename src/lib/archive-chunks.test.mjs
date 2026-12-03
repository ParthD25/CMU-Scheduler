import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import {
  FIRESTORE_CHUNK_BYTES,
  FIRESTORE_DOC_MAX,
  chunkBytes,
  decodeBlobParts,
  encodeBlobParts,
  joinChunks,
} from "./archive-chunks.ts";
import { unzipNamedFiles, writeZipOfFiles } from "./xlsx.ts";

test("files a payload over 1 MB, then downloads it singly and in a zip, byte-identical", async () => {
  const payload = randomBytes(1_200_000);
  assert.ok(payload.length > 1_000_000);

  const stored = encodeBlobParts(payload, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.ok(stored.meta.chunkCount >= 2);
  assert.equal(stored.meta.size, payload.length);
  for (const part of stored.parts) {
    assert.ok(JSON.stringify(part).length < FIRESTORE_DOC_MAX);
    assert.ok(part.data.length <= Math.ceil((FIRESTORE_CHUNK_BYTES * 4) / 3) + 4);
  }

  const single = decodeBlobParts(stored.meta, stored.parts);
  assert.equal(Buffer.compare(Buffer.from(single), payload), 0);

  const zip = await writeZipOfFiles([{ name: "2027/All programs/schedule.xlsx", data: single }]);
  const unzipped = await unzipNamedFiles(zip);
  assert.equal(unzipped.length, 1);
  assert.equal(unzipped[0].name, "2027/All programs/schedule.xlsx");
  assert.equal(Buffer.compare(Buffer.from(unzipped[0].data), payload), 0);
});

test("a small file stays one Firestore part; a legacy single-doc blob still reads", () => {
  const small = Buffer.from("hello-archive");
  const stored = encodeBlobParts(small, "text/plain");
  assert.equal(stored.meta.chunkCount, 1);
  assert.equal(Buffer.compare(Buffer.from(decodeBlobParts(stored.meta, stored.parts)), small), 0);

  const legacy = decodeBlobParts({ data: small.toString("base64") }, []);
  assert.equal(Buffer.from(legacy).toString(), "hello-archive");
  assert.deepEqual(
    chunkBytes(new Uint8Array(FIRESTORE_CHUNK_BYTES + 1)).map((c) => c.length),
    [FIRESTORE_CHUNK_BYTES, 1],
  );
  assert.equal(joinChunks([new Uint8Array([1, 2]), new Uint8Array([3])]).length, 3);
});
