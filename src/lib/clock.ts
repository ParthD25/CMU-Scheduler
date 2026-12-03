// Server only. The server's clock, in one place, so node:test can run the 48-hour ownership transfer (round 9), the
// chain's Eastern day boundaries (round 6.1) and advisor expiry against a fake server time. Production always reads the
// real clock.
// Every decision that the brief says is "server time" (round 6 §2.3) goes through here, never the client's clock.
import { Timestamp } from "firebase-admin/firestore";

type Hooks = { now?: () => number };
const hooks = (): Hooks | undefined =>
  process.env.NODE_ENV === "test" ? (globalThis as { __schedulerTestHooks?: Hooks }).__schedulerTestHooks : undefined;

/** Milliseconds since the epoch, by the server's clock (a test may move it). */
export const serverNow = (): number => hooks()?.now?.() ?? Date.now();

/** The same instant as a Firestore Timestamp (stored in documents, compared in transactions). */
export const serverTimestamp = (): Timestamp => Timestamp.fromMillis(serverNow());

/** The same instant as ISO text with milliseconds (chain entries, API answers). */
export const serverIso = (): string => new Date(serverNow()).toISOString();
