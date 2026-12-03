// Round 11: user_prefs/{email}, a server-only collection (the rules' default deny covers it) for one person's UI
// preferences that must follow them across browsers: today only the walkthrough (src/lib/tour.ts). Keyed by the sign-in
// address like ask_prefs, so the App owner (who has no access row) has one too; never in the access row, whose
// existence decides who the owner is, and never in ask_prefs, which "Clear what Ask remembers" deletes. Removing the
// person deletes it in the same commit as the access (store.ts, owner.ts, advisor-store.ts).
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "./firebaseAdmin";
import { TOUR_VERSION, tourDoneOf } from "./tour";

/** The person's doc, for a removal to delete in its own transaction. */
export const userPrefsRef = (email: string) => adminDb().collection("user_prefs").doc(email);

/** 1 read. A missing doc is "not done". */
export async function readTourDone(email: string): Promise<boolean> {
  return tourDoneOf((await userPrefsRef(email).get()).data());
}

/** 1 write (set-merge), idempotent: the person finished or dismissed the current tour. */
export async function markTourDone(email: string): Promise<void> {
  await userPrefsRef(email).set({ tourDoneVersion: TOUR_VERSION, tourDoneAt: FieldValue.serverTimestamp(), updatedBy: email }, { merge: true });
}
