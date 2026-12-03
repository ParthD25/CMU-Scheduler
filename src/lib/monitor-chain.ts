// Server only (round 10, O3). The Monitor's one read of the activity record: the newest entries, by seq, for
// monitor.ts to project (events) and count (today's exports). Read only: this file never writes, and it is the only
// Monitor file that names the record's collection (audit-chain.test.mjs keeps it so).
import type { Firestore } from "firebase-admin/firestore";
import { CHAIN_COLLECTION, type AuditEntry } from "./audit-chain";

/** The newest `n` entries, newest first (n reads; the ids are zero-padded seqs, and `seq` has its single-field index). */
export async function newestChainEntries(db: Firestore, n: number): Promise<{ entries: Partial<AuditEntry>[]; size: number }> {
  const snap = await db.collection(CHAIN_COLLECTION).orderBy("seq", "desc").limit(n).get();
  return { entries: snap.docs.map((d) => d.data() as Partial<AuditEntry>), size: snap.size };
}
