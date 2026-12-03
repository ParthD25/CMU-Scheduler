// The Content-Security-Policy (security T1.1), sent as Report-Only: the browser blocks nothing and prints one
// "[Report Only] Refused to …" console line for each load the policy would have refused, so the policy is checked
// against the real app before it is ever enforced. Enforcing it (the same value under `Content-Security-Policy`) is
// T3.1 and waits for the App owner's approval once the reports are clean; scripts/verify/csp_report.mjs lists them on
// the local stack. No reporting endpoint yet: the console is the report (a collector route would be one more
// unauthenticated write path).
// Pure and import-free: next.config.ts loads it before the app is compiled (Next's config loader transpiles it), the
// header is built from the environment when `next build` / `next dev` starts, and csp.test.mjs pins every directive.

/** The header name. Report-Only on purpose; the enforcing name appears nowhere in the app until T3.1. */
export const CSP_HEADER = "Content-Security-Policy-Report-Only";

/** Firebase's helper host when NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN is unset (the `/__/auth` rewrite's default too). */
export const DEFAULT_AUTH_DOMAIN = "cmu-scheduler.firebaseapp.com";

// Every outside host the browser talks to, and why. Anything not listed here is reported.
/** Google's iframe loader (api.js, then more of it from the same host). firebase/auth loads it on every page that
 *  signs in or out, before it opens Firebase's hidden helper iframe (browserPopupRedirectResolver → _loadGapi). */
export const GAPI = "https://apis.google.com";
/** Firebase Auth's REST API: the project's sign-in settings, exchanging the Google credential, the account lookup
 *  behind onAuthStateChanged, and signing out. */
export const IDENTITY_TOOLKIT = "https://identitytoolkit.googleapis.com";
/** Firebase Auth's token service: the hourly refresh of the ID token every route checks (getIdToken). */
export const SECURE_TOKEN = "https://securetoken.googleapis.com";
/** Firestore's WebChannel: the browser's only reads, three listeners the rules allow (src/lib/access-watch.ts on
 *  access/{email} and system/owner, src/lib/live-watch.ts on term_live/{termId}). Everything else goes through /api. */
export const FIRESTORE = "https://firestore.googleapis.com";
/** NEXT_PUBLIC_FIREBASE_EMULATORS=1 only (src/lib/firebase.ts): the Auth emulator answers the REST calls and serves
 *  the helper iframe (emulator/auth/iframe); the Firestore emulator answers the listeners. Plain http on loopback. */
/** The model in the browser (issue #106, src/lib/local-model.ts), fetched only after the person presses Download: its
 *  weights and tokenizer at a pinned commit from Hugging Face, which redirects each file to a download host (seen from
 *  the US on 2026-10-30: us.aws.cdn.hf.co; the others are Hugging Face's documented ones). No wildcard (the policy has
 *  none): before T3.1 enforces it, run scripts/verify/csp_report.mjs on a download and add any host it reports. Its
 *  WebGPU library from GitHub's raw files, at a pinned commit and checked against an SRI hash before it runs. */
export const HUGGING_FACE = "https://huggingface.co";
export const HF_DOWNLOAD = ["https://us.aws.cdn.hf.co", "https://cas-bridge.xethub.hf.co", "https://cdn-lfs.hf.co", "https://cdn-lfs-us-1.hf.co"] as const;
export const GITHUB_RAW = "https://raw.githubusercontent.com";
/** 2026-11-05: the optional Google Drive import (src/lib/drive-import.ts), only when it is configured
 *  (NEXT_PUBLIC_GOOGLE_DRIVE_CLIENT_ID set). Google's sign-in library and its consent window ask for access to the
 *  files the person picks (drive.file); the Picker runs in a frame from docs.google.com (its script from GAPI); the
 *  Drive API downloads an Excel file or exports a Google Sheet as one. */
export const GOOGLE_ACCOUNTS = "https://accounts.google.com";
export const GOOGLE_DOCS = "https://docs.google.com";
export const GOOGLE_APIS = "https://www.googleapis.com";
export const AUTH_EMULATOR = "http://127.0.0.1:9099";
export const FIRESTORE_EMULATOR = "http://127.0.0.1:8080";

export interface CspOptions {
  /** `next dev`: React's development build evaluates strings for its error overlay ('unsafe-eval'). Never in a build. */
  dev: boolean;
  /** NEXT_PUBLIC_FIREBASE_EMULATORS === "1": adds the two loopback emulator hosts. Never set on Vercel. */
  emulators: boolean;
  /** The Firebase auth domain (a bare host): the hidden helper iframe `https://<authDomain>/__/auth/iframe` that
   *  signInWithPopup / signInWithRedirect open. The popup and the redirect are top-level windows, which no CSP
   *  directive governs. */
  authDomain: string;
  /** NEXT_PUBLIC_FIREBASE_SAME_ORIGIN_AUTH === "1": the auth domain is the app's own host (src/lib/firebase.ts
   *  resolveAuthDomain), so the helper iframe is same-origin (the `/__/auth` rewrite proxies it). */
  sameOriginAuth: boolean;
  /** NEXT_PUBLIC_GOOGLE_DRIVE_CLIENT_ID is set: the Drive import's three Google hosts are allowed (2026-11-05). */
  driveImport?: boolean;
}

/** One directive: its name and its sources, in order. */
export type CspDirective = readonly [name: string, sources: readonly string[]];

/** A bare host name with an optional port; anything else (a scheme, a path, a space, a ";") is dropped rather than
 *  pasted into the header, where a ";" would start a directive of its own. */
const HOST = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/i;
export const cleanHost = (host: string | undefined): string | null => {
  const h = (host ?? "").trim();
  return HOST.test(h) ? h.toLowerCase() : null;
};

/**
 * The directives, in the order they are sent. 'unsafe-inline' on scripts and styles is for Next.js's own inline
 * bootstrap scripts (self.__next_f) and React's style attributes; replacing it with per-request nonces (proxy.ts, every
 * page dynamically rendered) is a later task, before or with T3.1. `upgrade-insecure-requests` is left out: browsers
 * ignore it in a Report-Only policy (with a console warning) and HSTS already keeps the app on https.
 */
export function cspDirectives(opts: CspOptions): CspDirective[] {
  const emulator = (...hosts: string[]) => (opts.emulators ? hosts : []);
  const authHost = cleanHost(opts.authDomain);
  const drive = (...hosts: string[]) => (opts.driveImport ? hosts : []);
  return [
    // the fallback for every fetch type not named below (manifest, media, workers): the app's own origin only
    ["default-src", ["'self'"]],
    // 'wasm-unsafe-eval': WebAssembly only (the browser model's runtime, issue #106), not eval of strings
    ["script-src", ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", ...(opts.dev ? ["'unsafe-eval'"] : []), GAPI, ...drive(GOOGLE_ACCOUNTS)]],
    ["style-src", ["'self'", "'unsafe-inline'"]],
    // data: is the watermark tile (ProtectedData's SVG background image); icons are inline SVG or /icon.svg
    ["img-src", ["'self'", "data:"]],
    // no web fonts are loaded (globals.css names system font stacks; next/font went with #150), so font-src stays 'self'
    ["font-src", ["'self'"]],
    // 'self' is /api (the Next routes and the Python engine, proxied in dev) and, in dev, the hot-reload socket
    ["connect-src", ["'self'", IDENTITY_TOOLKIT, SECURE_TOKEN, FIRESTORE, HUGGING_FACE, ...HF_DOWNLOAD, GITHUB_RAW, ...drive(GOOGLE_APIS, GOOGLE_ACCOUNTS), ...emulator(AUTH_EMULATOR, FIRESTORE_EMULATOR)]],
    ["frame-src", [...(opts.sameOriginAuth ? ["'self'"] : []), ...(authHost ? [`https://${authHost}`] : []), ...drive(GOOGLE_DOCS, GOOGLE_ACCOUNTS), ...emulator(AUTH_EMULATOR)]],
    ["object-src", ["'none'"]],
    ["base-uri", ["'self'"]],
    ["form-action", ["'self'"]],
    // the CSP form of X-Frame-Options: DENY (both stay: older browsers read only the latter)
    ["frame-ancestors", ["'none'"]],
  ];
}

/** The header value: "name source source; name source …" (an empty directive is sent as "name 'none'"). */
export function cspValue(opts: CspOptions): string {
  return cspDirectives(opts)
    .map(([name, sources]) => `${name} ${sources.length ? sources.join(" ") : "'none'"}`)
    .join("; ");
}

/** The options as next.config.ts sees them: NODE_ENV and the public Firebase flags of the environment it starts in. */
export function cspOptionsFromEnv(env: Record<string, string | undefined>, authDomain?: string): CspOptions {
  return {
    dev: env.NODE_ENV === "development",
    emulators: env.NEXT_PUBLIC_FIREBASE_EMULATORS === "1",
    authDomain: authDomain || env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || DEFAULT_AUTH_DOMAIN,
    sameOriginAuth: env.NEXT_PUBLIC_FIREBASE_SAME_ORIGIN_AUTH === "1",
    driveImport: !!(env.NEXT_PUBLIC_GOOGLE_DRIVE_CLIENT_ID ?? "").trim(),
  };
}

/** The one header entry next.config.ts adds next to the other security headers. */
export function cspHeader(env: Record<string, string | undefined>, authDomain?: string): { key: string; value: string } {
  return { key: CSP_HEADER, value: cspValue(cspOptionsFromEnv(env, authDomain)) };
}
