// Server only. Canonical JSON (object keys sorted recursively, no whitespace) and sha256, for dataset ids.
import { createHash } from "node:crypto";

export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? "null" : canonicalJson(x))).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

export const sha256Hex = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** First 32 hex chars of sha256(canonicalJson(dataset)). */
export const datasetIdOf = (dataset: unknown) => sha256Hex(canonicalJson(dataset)).slice(0, 32);
