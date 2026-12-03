// Server only (round 10, O3). A Google OAuth access token for the Monitor's own read-only service account, so the
// platform operator's Monitor can read Cloud Monitoring and Cloud Logging without widening FIREBASE_SERVICE_ACCOUNT.
//   - MONITOR_GCP_SERVICE_ACCOUNT: the JSON key of a NEW service account (raw JSON or base64 of it) that holds only
//     Monitoring Viewer and Logging Viewer (docs/DEPLOYMENT.md). Unset: the GCP panel is off and nothing here runs.
//   - The JWT bearer grant (RFC 7523, Google's "service account" OAuth flow): a JWT {iss: the account, scope, aud: the
//     token endpoint, iat, exp ≤ 1 hour} signed RS256 with the key through node:crypto, so no new dependency; posted to
//     https://oauth2.googleapis.com/token for an access token. The endpoint is fixed here: the key file's own token_uri
//     is never followed, so a pasted key can't send its signed assertion anywhere else.
//   - The token is remembered per instance until 5 minutes before it expires; a failed exchange throws in plain words
//     (never the key, the assertion or the answer's body).
import { createSign } from "node:crypto";

export const GCP_TOKEN_URL = "https://oauth2.googleapis.com/token";
/** Read-only scopes: Cloud Monitoring time series and Cloud Logging entries. */
export const GCP_SCOPES = ["https://www.googleapis.com/auth/monitoring.read", "https://www.googleapis.com/auth/logging.read"] as const;
const LIFETIME_S = 3_600;
const EARLY_S = 300;

export interface ServiceAccount {
  clientEmail: string;
  privateKey: string;
  projectId: string;
}

/** MONITOR_GCP_SERVICE_ACCOUNT as raw JSON or base64 of it, or null when unset or not a service account key (a type
 *  "service_account" with client_email, a PEM private_key and project_id). Never throws. */
export function parseServiceAccount(raw: string | undefined): ServiceAccount | null {
  let text = (raw ?? "").trim();
  if (!text) return null;
  try {
    if (!text.startsWith("{")) text = Buffer.from(text, "base64").toString("utf8");
    const j = JSON.parse(text) as Record<string, unknown>;
    const ok =
      j.type === "service_account" &&
      typeof j.client_email === "string" &&
      /^[^@\s]+@[^@\s]+$/.test(j.client_email) &&
      typeof j.private_key === "string" &&
      j.private_key.includes("PRIVATE KEY") &&
      typeof j.project_id === "string" &&
      /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(j.project_id);
    return ok ? { clientEmail: j.client_email as string, privateKey: j.private_key as string, projectId: j.project_id as string } : null;
  } catch {
    return null;
  }
}

const b64url = (b: Buffer | string): string => Buffer.from(b).toString("base64url");

/** The signed JWT the token endpoint takes (header.claims.signature, base64url), valid for an hour from `nowS`. */
export function signedAssertion(sa: ServiceAccount, nowS: number, scopes: readonly string[] = GCP_SCOPES): string {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: sa.clientEmail, scope: scopes.join(" "), aud: GCP_TOKEN_URL, iat: nowS, exp: nowS + LIFETIME_S }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  return `${header}.${claims}.${b64url(signer.sign(sa.privateKey))}`;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
let memo: { account: string; token: string; until: number } | null = null;
/** Forget this instance's token (tests; a changed key). */
export const forgetGcpToken = (): void => {
  memo = null;
};

export const GCP_TOKEN_FAILED = (status: number) =>
  `Google didn't give the Monitor's service account a token (HTTP ${status}). Check MONITOR_GCP_SERVICE_ACCOUNT and that the key isn't disabled.`;

/** An access token for `sa` (remembered until 5 minutes before it expires). `fetchImpl` is the network (tests pass a
 *  recorded answer); `signal` bounds the exchange. */
export async function gcpAccessToken(sa: ServiceAccount, { fetchImpl = fetch as Fetch, now = Date.now(), signal }: { fetchImpl?: Fetch; now?: number; signal?: AbortSignal } = {}): Promise<string> {
  if (memo && memo.account === sa.clientEmail && now < memo.until) return memo.token;
  const nowS = Math.floor(now / 1000);
  const res = await fetchImpl(GCP_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signedAssertion(sa, nowS) }).toString(),
    signal,
  });
  if (!res.ok) throw new Error(GCP_TOKEN_FAILED(res.status));
  const body = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
  const token = typeof body?.access_token === "string" ? body.access_token : "";
  if (!token) throw new Error(GCP_TOKEN_FAILED(res.status));
  const lifetime = typeof body?.expires_in === "number" && body.expires_in > 0 ? body.expires_in : LIFETIME_S;
  memo = { account: sa.clientEmail, token, until: now + Math.max(0, lifetime - EARLY_S) * 1000 };
  return token;
}
