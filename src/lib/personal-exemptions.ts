import { createHash } from "node:crypto";
import { adminDb } from "./firebaseAdmin";

const accountKey = (uid: string) => createHash("sha256").update(uid).digest("hex");

export const personalExemptionAnswersRef = (termId: string, uid: string) =>
  adminDb().collection("terms").doc(termId).collection("exemption_answers").doc(accountKey(uid));

export const personalApprovedExemptionsRef = (workspaceId: string, uid: string) =>
  adminDb().collection("workspaces").doc(workspaceId).collection("approved_exemption_rules").doc(accountKey(uid));
