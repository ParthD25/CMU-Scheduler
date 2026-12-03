// Firebase client SDK (browser only): Google sign-in, and one Firestore listener on the user's own access row (the
// only document the rules let a browser read; src/lib/access-watch.ts). The web config is public by design and comes
// from NEXT_PUBLIC_* env vars. With NEXT_PUBLIC_FIREBASE_EMULATORS=1 both go to the local emulators.
import { getApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import { connectAuthEmulator, getAuth, GoogleAuthProvider, type Auth } from "firebase/auth";
import { connectFirestoreEmulator, getFirestore, type Firestore } from "firebase/firestore";

export const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

export const isFirebaseEmulator = process.env.NEXT_PUBLIC_FIREBASE_EMULATORS === "1";

export const isFirebaseConfigured = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);

/** Same-origin `/__/auth` popup. Off until Parth adds the Google OAuth redirect URI for the app host. */
export const sameOriginAuth = process.env.NEXT_PUBLIC_FIREBASE_SAME_ORIGIN_AUTH === "1";

export function resolveAuthDomain(opts?: {
  hostname?: string;
  sameOrigin?: boolean;
  emulator?: boolean;
  envDomain?: string;
}): string | undefined {
  const emulator = opts?.emulator ?? isFirebaseEmulator;
  const sameOrigin = opts?.sameOrigin ?? sameOriginAuth;
  const envDomain = opts?.envDomain ?? process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN;
  if (emulator) return envDomain;
  if (sameOrigin && opts?.hostname) return opts.hostname;
  return envDomain;
}

function authDomain(): string | undefined {
  return resolveAuthDomain({
    hostname: typeof window !== "undefined" ? window.location.hostname : undefined,
  });
}

const firebaseApp = (): FirebaseApp =>
  getApps().length ? getApp() : initializeApp({ ...firebaseConfig, authDomain: authDomain() });

export function firebaseAuth(): Auth {
  const auth = getAuth(firebaseApp());
  // emulatorConfig is set after the first connect, so this runs once even across hot reloads.
  if (isFirebaseEmulator && !auth.emulatorConfig) {
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  }
  return auth;
}

let firestoreEmulator = false;

/** Firestore on the same app, so it reads as the signed-in user. Used only to watch the user's own access row. */
export function firebaseDb(): Firestore {
  const db = getFirestore(firebaseApp());
  // Once per page load; after a hot reload the SDK ignores a second call with the same settings.
  if (isFirebaseEmulator && !firestoreEmulator) {
    connectFirestoreEmulator(db, "127.0.0.1", 8080);
    firestoreEmulator = true;
  }
  return db;
}

export function googleProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  // No `hd` hint: the account picker shows every Google account, and the server decides (staff list + .edu, or the
  // App owner's own account) — never this parameter.
  provider.setCustomParameters({ prompt: "select_account" });
  return provider;
}
