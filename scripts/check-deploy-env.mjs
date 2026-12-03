// npm run build runs this first (prebuild). On Vercel, a Production build or the shared `testing` Preview build stops
// when a setting the app needs is missing, instead of deploying a site where only the App owner can sign in
// (2026-10-31: the testing preview had no AUDIT_HMAC_KEYS, so every staff sign-in was refused at /api/me with 503 and
// the sign-in page said only "Sign-in failed"). Other branch previews and local builds are not checked. Names only:
// a value is never printed. 2026-11-14: it also stops when a model key is set under a NEXT_PUBLIC_ name (PUBLIC_KEY_NAMES).
//   node scripts/check-deploy-env.mjs        (exits 1, naming what is missing)
export const REQUIRED = [
  "FIREBASE_SERVICE_ACCOUNT",
  "SIGNIN_AUDIT_KEY",
  "AUDIT_HMAC_KEYS",
  "DEVICE_KEY",
  "SETTINGS_KEY",
  "NEXT_PUBLIC_FIREBASE_API_KEY",
  "NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN",
  "NEXT_PUBLIC_FIREBASE_PROJECT_ID",
  "NEXT_PUBLIC_FIREBASE_APP_ID",
];
/** The Preview branch everyone tests on; its settings must match Production's (it reads the same database). */
export const SHARED_PREVIEW_BRANCH = "testing";

const filled = (v) => typeof v === "string" && v.trim() !== "";
/** The keys whose example values (.env.example) must never reach a shared deployment (2026-11-02, SEC-010). */
export const SECRET_KEYS = ["SIGNIN_AUDIT_KEY", "AUDIT_HMAC_KEYS", "DEVICE_KEY", "SETTINGS_KEY"];
/** An example value copied from .env.example: "local-development-only", or an all-zero hex key (alone or as an
 *  `id:hex` entry of AUDIT_HMAC_KEYS). Only these known placeholders: a real key's length is not judged here. */
export const placeholder = (v) => typeof v === "string" && (/local-development-only/i.test(v) || /(^|[:,]\s*)0{32,}\s*(,|$)/.test(v.trim()));
/** Names that would put a model key in the browser's bundle (2026-11-14: the app's one shared Groq key is server only,
 *  GROQ_API_KEY, read in src/lib/secrets.ts alone). Next inlines every NEXT_PUBLIC_ variable into the pages, so a shared
 *  build with any of these set stops before the key could ship. GROQ_API_KEY itself is not REQUIRED: Ask answers typed
 *  commands without a key. Names only, never a value. */
export const PUBLIC_KEY_NAMES = ["NEXT_PUBLIC_GROQ_API_KEY", "NEXT_PUBLIC_ANTHROPIC_API_KEY", "NEXT_PUBLIC_MODEL_KEY"];

/** Which deployment this is, and what it is missing (empty when it isn't checked or has everything). */
export function checkDeployEnv(env = process.env) {
  const target =
    env.VERCEL !== "1" ? null
    : env.VERCEL_ENV === "production" ? "Production"
    : env.VERCEL_ENV === "preview" && env.VERCEL_GIT_COMMIT_REF === SHARED_PREVIEW_BRANCH ? `Preview (${SHARED_PREVIEW_BRANCH})`
    : null;
  if (!target || env.NEXT_PUBLIC_FIREBASE_EMULATORS === "1") return { target: null, missing: [], placeholders: [], publicKeys: [] };
  return {
    target,
    missing: REQUIRED.filter((name) => !filled(env[name])),
    placeholders: SECRET_KEYS.filter((name) => placeholder(env[name])),
    publicKeys: PUBLIC_KEY_NAMES.filter((name) => filled(env[name])),
  };
}

if (process.argv[1]?.endsWith("check-deploy-env.mjs")) {
  const { target, missing, placeholders, publicKeys } = checkDeployEnv();
  if (publicKeys.length) {
    console.error(
      `check-deploy-env: the ${target} build has ${publicKeys.join(", ")} set. A NEXT_PUBLIC_ variable is copied into every page the browser ` +
        `loads, so a model key there is public. Delete ${publicKeys.length === 1 ? "it" : "them"} in Vercel › Settings › Environment Variables ` +
        `(the key belongs in GROQ_API_KEY, marked Sensitive), revoke that key with its provider, then redeploy.`,
    );
    process.exit(1);
  }
  if (placeholders.length) {
    console.error(
      `check-deploy-env: the ${target} build has the example value of ${placeholders.join(", ")} (from .env.example). Set a real, ` +
        `random value in Vercel › Settings › Environment Variables, then redeploy.`,
    );
    process.exit(1);
  }
  if (missing.length) {
    console.error(
      `check-deploy-env: the ${target} build is missing ${missing.join(", ")}. Set ${missing.length === 1 ? "it" : "them"} in Vercel › Settings › ` +
        `Environment Variables (the same values as Production; the preview reads the same database), then redeploy.`,
    );
    process.exit(1);
  }
  if (target) console.log(`check-deploy-env: ${target} has every required setting.`);
}
