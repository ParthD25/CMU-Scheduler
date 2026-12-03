// Firestore document cap is 1 MiB. Base64 inflates ~4/3, so each chunk stays at 700 KB of raw bytes.
// Used when Firebase Storage is not available (Spark / no bucket). No extra paid product.

export const FIRESTORE_CHUNK_BYTES = 700_000;
/** Encoded part JSON must stay under Firestore's 1,048,576-byte document cap. */
export const FIRESTORE_DOC_MAX = 1_048_576;

export function chunkBytes(bytes: Uint8Array, size = FIRESTORE_CHUNK_BYTES): Uint8Array[] {
  if (bytes.length === 0) return [bytes];
  const out: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += size) {
    out.push(bytes.subarray(i, Math.min(i + size, bytes.length)));
  }
  return out;
}

export function joinChunks(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export type BlobPartDoc = { n: number; data: string };

export type BlobMetaDoc = {
  contentType: string;
  size: number;
  chunkCount: number;
};

/** Split bytes into Firestore-safe base64 parts. Each part document stays under 1 MiB. */
export function encodeBlobParts(bytes: Uint8Array, contentType: string): {
  meta: BlobMetaDoc;
  parts: BlobPartDoc[];
} {
  const chunks = chunkBytes(bytes);
  const parts = chunks.map((c, n) => {
    const data = Buffer.from(c).toString("base64");
    const approx = data.length + 40;
    if (approx > FIRESTORE_DOC_MAX) {
      throw new Error("Archive chunk is too large for Firestore.");
    }
    return { n, data };
  });
  return {
    meta: { contentType, size: bytes.length, chunkCount: parts.length },
    parts,
  };
}

/** Reassemble current chunked docs or a legacy single `{ data }` blob. */
export function decodeBlobParts(
  meta: { chunkCount?: unknown; size?: unknown; data?: unknown },
  parts: BlobPartDoc[],
): Uint8Array {
  if (typeof meta.data === "string" && !Number(meta.chunkCount)) {
    return Buffer.from(meta.data, "base64");
  }
  const count = Number(meta.chunkCount);
  if (!Number.isInteger(count) || count < 1) {
    throw new Error("Archive blob is missing.");
  }
  const byN = new Map(parts.map((p) => [p.n, p.data]));
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    const data = byN.get(i);
    if (typeof data !== "string") throw new Error("Archive blob is missing.");
    chunks.push(Buffer.from(data, "base64"));
  }
  const joined = joinChunks(chunks);
  const size = Number(meta.size);
  if (Number.isInteger(size) && size >= 0 && joined.length !== size) {
    throw new Error("Archive blob is incomplete.");
  }
  return joined;
}
