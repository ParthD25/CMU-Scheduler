import type { NextConfig } from "next";
import { cspHeader, DEFAULT_AUTH_DOMAIN } from "./src/lib/csp";

// The Firebase auth domain: the `/__/auth` proxy and the CSP's helper-iframe host (security T1.1) name the same one.
const firebaseHost = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || DEFAULT_AUTH_DOMAIN;

const nextConfig: NextConfig = {
  // 2026-11-02 (SEC-008): no X-Powered-By: Next.js header
  poweredByHeader: false,
  // firebase-admin uses Node APIs; keep it out of the client/server bundles.
  serverExternalPackages: ["firebase-admin"],
  // A stray package-lock.json in a parent directory would otherwise make Turbopack guess the wrong root.
  turbopack: { root: __dirname },
  // Static builds otherwise fan out workers according to available CPUs. This project runs in constrained local and CI
  // environments, where concurrent webpack/static-generation workers can exhaust the Node heap before compilation ends.
  experimental: {
    cpus: 1,
    staticGenerationMaxConcurrency: 1,
    staticGenerationMinPagesPerWorker: 999,
    webpackMemoryOptimizations: true,
  },
  // In `next dev` the Python engine runs on :8000 (scripts/dev-local.mjs). A server-side proxy keeps it same-origin
  // (no CORS). On Vercel, /api/engine is the Python function itself.
  async rewrites() {
    // Auth helpers stay available. Same-origin authDomain is off until NEXT_PUBLIC_FIREBASE_SAME_ORIGIN_AUTH=1
    // (and Parth adds https://<app-host>/__/auth/handler as a Google OAuth redirect URI).
    const auth = [
      { source: "/__/firebase/init.json", destination: "/api/firebase-init" },
      { source: "/__/auth/:path*", destination: `https://${firebaseHost}/__/auth/:path*` },
    ];
    if (process.env.NODE_ENV === "development") {
      return [{ source: "/api/engine", destination: "http://127.0.0.1:8000/api/engine" }, ...auth];
    }
    return auth;
  },
  // The sign-in page is /signin; /login is what people type (and what the old error screen linked to).
  async redirects() {
    return [{ source: "/login", destination: "/signin", permanent: false }];
  },
  // same-origin-allow-popups: Firebase Google sign-in needs window.closed on the popup. The CSP is Report-Only (security
  // T1.1, src/lib/csp.ts): it reports and blocks nothing. Enforcing it is T3.1, once the App owner approves.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          cspHeader(process.env, firebaseHost),
        ],
      },
    ];
  },
};

export default nextConfig;
