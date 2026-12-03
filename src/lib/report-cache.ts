// In-tab cache of engine `report` results, shared by AppProvider (prefetch) and Results/Review/Grid.
import type { ReportResult } from "./types";

const reports = new Map<string, Promise<ReportResult>>();
const resolved = new Map<string, ReportResult>();

export function getReportPromise(versionId: string, start: () => Promise<ReportResult>): Promise<ReportResult> {
  let p = reports.get(versionId);
  if (!p) {
    p = start().then((r) => {
      resolved.set(versionId, r);
      return r;
    });
    reports.set(versionId, p);
    p.catch(() => reports.delete(versionId));
  }
  return p;
}

export function peekReport(versionId: string): ReportResult | undefined {
  return resolved.get(versionId);
}

/** Every cached report (they hold every program's student rows) goes when the session does. */
export function clearReports(): void {
  reports.clear();
  resolved.clear();
}

/** The cache key of a version's report read with `seatsKey`'s room seats (AppProvider runSeats: "" when the run's own),
 *  so a room lowered on the Rooms page gets a report with its new seats, and every page reads the same one. */
export const reportKey = (versionId: string, seatsKey = ""): string => (seatsKey ? `${versionId}#${seatsKey}` : versionId);

export function primeReport(versionId: string, r: ReportResult): void {
  resolved.set(versionId, r);
  reports.set(versionId, Promise.resolve(r));
}
