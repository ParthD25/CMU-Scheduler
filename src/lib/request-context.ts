// Server only (round 6 §3.2). One request context, carried by AsyncLocalStorage from `route()` to wherever a chain
// entry is written (audit-chain.ts), so no handler threads an IP or a device through its calls.
//   IP      the first valid address in x-vercel-forwarded-for, else x-real-ip, else x-forwarded-for. Vercel overwrites
//           x-forwarded-for with the client's public address, so none of these can be forged there; under the emulators
//           (and in node:test) the address is "local" and client-sent headers are ignored. On Vercel a missing header
//           gives ip null, ipSource "missing" and one console.warn with no PII.
//   UA      the raw user-agent (first 300 chars) and a tiny parse: browser family and major, OS, device type. Recorded
//           as claimed, never used for a decision.
//   Device  an HttpOnly, Secure, SameSite=Strict cookie `hz_dev = <random128>.<HMAC(DEVICE_KEY, random)>`, 400 days,
//           set by /api/me when missing or invalid. Stable per browser, not proof (a copied cookie copies); never auth.
//   Request x-vercel-id or a random id, the route path and method.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type IpSource = "x-vercel-forwarded-for" | "x-real-ip" | "x-forwarded-for" | "local" | "missing";
export type DeviceIdStatus = "valid" | "new" | "bad_signature" | "missing";
export type DeviceType = "desktop" | "mobile" | "tablet" | "bot" | "other";

export interface DeviceInfo {
  /** The random half of the cookie (never the signature), or null when none could be issued. */
  id: string | null;
  idStatus: DeviceIdStatus;
  ua: string;
  browser: string;
  browserVersion: string;
  os: string;
  deviceType: DeviceType;
}

export interface RequestContext {
  ip: string | null;
  ipSource: IpSource;
  device: DeviceInfo;
  requestId: string;
  route: string;
  method: string;
  /** The Set-Cookie value /api/me adds when the device cookie was missing or invalid (null: nothing to set). */
  setCookie: string | null;
  /** Round 10 (F3): who the request turned out to be, once verifyUser has run: the role ("none" without one,
   *  "operator" for the platform operator), never the address. The error log keeps it with a 5xx. */
  role?: string;
  /** 2026-11-09 (Logs): the same person for the owner's failure log (failure-log.ts), once verifyUser has run: the
   *  address, the role and the owner flags. Never read by the error log, which keeps the role only. */
  who?: { email: string; role: string | null; owner?: boolean; coOwner?: boolean; operator?: boolean };
}

export const DEVICE_COOKIE = "hz_dev";
export const DEVICE_COOKIE_DAYS = 400;
export const UA_MAX = 300;

const store = new AsyncLocalStorage<RequestContext>();

/** The context of the request being handled, or null outside `route()` (scripts, tests calling a lib directly). */
export const currentRequest = (): RequestContext | null => store.getStore() ?? null;

export const runWithRequestContext = <T>(ctx: RequestContext, fn: () => T): T => store.run(ctx, fn);

// ---------- IP ----------
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const HEX_GROUP = /^[0-9a-f]{1,4}$/i;

/** Hex groups of at most 4 digits: eight of them, or fewer with exactly one "::" (never ":::"). */
function validIpv6(s: string): boolean {
  if (s.length > 39 || !/^[0-9a-f:]+$/i.test(s) || s.includes(":::")) return false;
  const halves = s.split("::");
  if (halves.length > 2) return false;
  const groups = (half: string) => (half === "" ? [] : half.split(":"));
  const all = halves.flatMap(groups);
  if (!all.every((g) => HEX_GROUP.test(g))) return false;
  return halves.length === 2 ? all.length <= 7 : all.length === 8;
}

/** A syntactically valid IPv4 or IPv6 address (a "[::1]:443" or "1.2.3.4:5" form is unwrapped first), else null. */
export function validIp(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim();
  if (!s || s.length > 64) return null;
  const bracket = /^\[([0-9a-f:.]+)\](?::\d+)?$/i.exec(s);
  if (bracket) s = bracket[1];
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(s)) s = s.slice(0, s.lastIndexOf(":"));
  if (IPV4.test(s)) return s;
  if (s.includes(":") && validIpv6(s)) return s.toLowerCase();
  return null;
}

/** The first valid address in a comma-separated header. */
const firstIp = (header: string | null): string | null => {
  if (!header) return null;
  for (const part of header.split(",")) {
    const ip = validIp(part);
    if (ip) return ip;
  }
  return null;
};

export type IpMode = "vercel" | "local";

/** Vercel in production and preview; everything else (emulators, next dev, node:test) is local. */
export const ipMode = (env: Record<string, string | undefined> = process.env): IpMode => (env.VERCEL ? "vercel" : "local");

let warnedMissingIp = false;

/** Where the request came from, as the server sees it (never the client's say-so in local mode). */
export function clientIp(headers: Headers, mode: IpMode = ipMode()): { ip: string | null; ipSource: IpSource } {
  if (mode === "local") return { ip: "local", ipSource: "local" };
  const sources: [string, IpSource][] = [
    ["x-vercel-forwarded-for", "x-vercel-forwarded-for"],
    ["x-real-ip", "x-real-ip"],
    ["x-forwarded-for", "x-forwarded-for"],
  ];
  for (const [name, source] of sources) {
    const ip = firstIp(headers.get(name));
    if (ip) return { ip, ipSource: source };
  }
  if (!warnedMissingIp) {
    warnedMissingIp = true;
    console.warn("[request] no client IP header on this request (Vercel normally sets x-vercel-forwarded-for)");
  }
  return { ip: null, ipSource: "missing" };
}

// ---------- user agent ----------
export interface ParsedUa {
  browser: string;
  browserVersion: string;
  os: string;
  deviceType: DeviceType;
}

const major = (v: string | undefined) => (v ? v.split(".")[0] : "");

/** Family, major version, OS and device type from a user-agent string. Small on purpose: the raw string is kept too. */
export function parseUserAgent(raw: string | null | undefined): ParsedUa {
  const ua = (raw ?? "").slice(0, UA_MAX);
  if (!ua) return { browser: "unknown", browserVersion: "", os: "unknown", deviceType: "other" };
  const has = (re: RegExp) => re.test(ua);
  const ver = (re: RegExp) => major(re.exec(ua)?.[1]);
  let browser = "other";
  let browserVersion = "";
  // "bot" ends a word in Googlebot, Bingbot, AhrefsBot and friends, so no boundary is required before it
  if (has(/(bot|crawler|spider|curl|wget|python-requests|httpclient|headless)\b/i) && !has(/\bHeadlessChrome\b/)) {
    browser = "bot";
  } else if (has(/\bEdg(?:e|A|iOS)?\//)) {
    browser = "Edge";
    browserVersion = ver(/\bEdg(?:e|A|iOS)?\/(\d+[\d.]*)/);
  } else if (has(/\bOPR\//) || has(/\bOpera\b/)) {
    browser = "Opera";
    browserVersion = ver(/\b(?:OPR|Opera)\/(\d+[\d.]*)/);
  } else if (has(/\bSamsungBrowser\//)) {
    browser = "Samsung Internet";
    browserVersion = ver(/\bSamsungBrowser\/(\d+[\d.]*)/);
  } else if (has(/\bFirefox\//) || has(/\bFxiOS\//)) {
    browser = "Firefox";
    browserVersion = ver(/\b(?:Firefox|FxiOS)\/(\d+[\d.]*)/);
  } else if (has(/\bCriOS\//)) {
    browser = "Chrome";
    browserVersion = ver(/\bCriOS\/(\d+[\d.]*)/);
  } else if (has(/\bHeadlessChrome\//)) {
    browser = "Chrome (headless)";
    browserVersion = ver(/\bHeadlessChrome\/(\d+[\d.]*)/);
  } else if (has(/\bChrome\//) || has(/\bChromium\//)) {
    browser = "Chrome";
    browserVersion = ver(/\b(?:Chrome|Chromium)\/(\d+[\d.]*)/);
  } else if (has(/\bSafari\//) && has(/\bVersion\//)) {
    browser = "Safari";
    browserVersion = ver(/\bVersion\/(\d+[\d.]*)/);
  }
  let os = "other";
  if (has(/\bWindows NT\b/)) os = "Windows";
  else if (has(/\biPhone\b|\biPad\b|\biPod\b/)) os = "iOS";
  else if (has(/\bMac OS X\b|\bMacintosh\b/)) os = "macOS";
  else if (has(/\bAndroid\b/)) os = "Android";
  else if (has(/\bCrOS\b/)) os = "ChromeOS";
  else if (has(/\bLinux\b|\bX11\b/)) os = "Linux";
  let deviceType: DeviceType = "desktop";
  if (browser === "bot") deviceType = "bot";
  else if (has(/\biPad\b/) || (has(/\bAndroid\b/) && !has(/\bMobile\b/))) deviceType = "tablet";
  else if (has(/\bMobile\b|\biPhone\b|\bAndroid\b/)) deviceType = "mobile";
  else if (os === "other") deviceType = "other";
  return { browser, browserVersion, os, deviceType };
}

// ---------- device cookie ----------
const sign = (key: string, random: string) => createHmac("sha256", key).update(random).digest("hex").slice(0, 32);

/** The cookie's parts when it verifies against DEVICE_KEY; "bad_signature" or "missing" otherwise. */
export function checkDeviceCookie(cookieHeader: string | null, key: string | undefined): { id: string | null; idStatus: DeviceIdStatus } {
  const m = new RegExp(`(?:^|;\\s*)${DEVICE_COOKIE}=([^;]*)`).exec(cookieHeader ?? "");
  const raw = m?.[1]?.trim() ?? "";
  if (!raw) return { id: null, idStatus: "missing" };
  const parts = raw.split(".");
  if (parts.length !== 2 || !/^[0-9a-f]{32}$/.test(parts[0]) || !/^[0-9a-f]{32}$/.test(parts[1]) || !key) {
    return { id: /^[0-9a-f]{32}$/.test(parts[0] ?? "") ? parts[0] : null, idStatus: "bad_signature" };
  }
  const want = Buffer.from(sign(key, parts[0]));
  const got = Buffer.from(parts[1]);
  if (want.length === got.length && timingSafeEqual(want, got)) return { id: parts[0], idStatus: "valid" };
  return { id: parts[0], idStatus: "bad_signature" };
}

/** A fresh signed cookie value, or null without a key (nothing is issued, and the status stays as found). */
export function newDeviceCookie(key: string | undefined, random = randomBytes(16).toString("hex")): { id: string; header: string } | null {
  if (!key) return null;
  const value = `${random}.${sign(key, random)}`;
  const attrs = `Path=/; Max-Age=${DEVICE_COOKIE_DAYS * 86_400}; HttpOnly; Secure; SameSite=Strict`;
  return { id: random, header: `${DEVICE_COOKIE}=${value}; ${attrs}` };
}

// ---------- the context of one request ----------
/** Build the context from a request. `routePath` is the handler's path ("/api/terms/[termId]/changes"). */
export function requestContextOf(req: Request, routePath: string, env: Record<string, string | undefined> = process.env): RequestContext {
  const headers = req.headers;
  const { ip, ipSource } = clientIp(headers, ipMode(env));
  const ua = (headers.get("user-agent") ?? "").slice(0, UA_MAX);
  const parsed = parseUserAgent(ua);
  const key = env.DEVICE_KEY?.trim() || undefined;
  const cookie = checkDeviceCookie(headers.get("cookie"), key);
  let setCookie: string | null = null;
  let id = cookie.id;
  let idStatus = cookie.idStatus;
  if (idStatus !== "valid") {
    const fresh = newDeviceCookie(key);
    if (fresh) {
      setCookie = fresh.header;
      id = fresh.id;
      idStatus = cookie.idStatus === "bad_signature" ? "bad_signature" : "new";
    }
  }
  const vercelId = headers.get("x-vercel-id");
  return {
    ip,
    ipSource,
    device: { id, idStatus, ua, ...parsed },
    requestId: vercelId && vercelId.length <= 120 ? vercelId : randomBytes(8).toString("hex"),
    route: routePath,
    method: req.method,
    setCookie,
  };
}

// ---------- Origin check (round 6 §7, defence in depth; auth is a bearer header, never a cookie) ----------
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;

/** For a non-GET request with an Origin header: null when the origin is this host (or a loopback host in local mode),
 *  else the reason to answer 403. Requests without an Origin (curl, scripts, tests) are not browsers: allowed. */
export function originProblem(req: Request, mode: IpMode = ipMode()): string | null {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return null;
  const origin = req.headers.get("origin");
  if (!origin || origin === "null") return origin === "null" ? "This request came from another site." : null;
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return "This request came from another site.";
  }
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0].trim().toLowerCase();
  if (host && originHost === host) return null;
  if (mode === "local" && LOOPBACK_HOST.test(originHost) && LOOPBACK_HOST.test(host)) return null;
  return "This request came from another site.";
}
