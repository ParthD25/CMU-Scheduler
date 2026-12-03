import { engineUrl } from "./advisor-workbooks";
import { HttpError } from "./firebaseAdmin";
import { camelKeys, snakeKeys } from "./wire-keys";

export async function readEngine(
  authorization: string, op: "check" | "report", body: Record<string, unknown>,
  signal: AbortSignal | null | undefined, ms: number,
): Promise<Record<string, unknown>> {
  const timeout = AbortSignal.timeout(Math.max(0, Math.min(25_000, ms)));
  let res: Response;
  try {
    res = await fetch(engineUrl(), {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify(snakeKeys({ op, ...body })),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    throw new HttpError(502, "The scheduling engine did not answer. Try again.");
  }
  const out = (camelKeys(await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  if (!res.ok) throw new HttpError(res.status === 403 ? 403 : 502, typeof out.error === "string" ? out.error.slice(0, 300) : `The engine answered ${res.status}.`);
  return out;
}
