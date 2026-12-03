import { isCourseNumber } from "./choices";
import { isUnmetReason } from "./problem-id";
import type { SchedulingReviewFailure, Unplaced } from "./types";

export function unmetRequirementCourses(unplaced: readonly Unplaced[]): string[] {
  return [...new Set(unplaced.filter(([, course, reason]) =>
    isCourseNumber(course) && isUnmetReason(reason),
  ).map(([, course]) => course))].sort();
}

export const schedulingFailureLabel: Record<SchedulingReviewFailure, string> = {
  engine_build_report: "Staff browser reported a schedule build failure",
  engine_review_inputs: "Current scheduling data could not be loaded for review",
  engine_facts: "Schedule engine could not provide review facts",
  engine_score: "Schedule engine could not score suggestions",
  model_unreachable: "Hosted model could not be reached",
  model_busy: "Hosted model was busy",
  model_unreadable: "Hosted model answer could not be read",
  model_unsent: "Review withheld to protect student details",
  browser_error: "Browser model could not answer",
  withdrawal_preview: "Withdrawal preview could not run",
  withdrawal_save: "Withdrawal draft could not be saved",
  upload_convert: "School workbooks could not be converted",
  upload_workbook: "A school workbook could not be read",
  drive_import: "Google Drive import failed",
  drive_download: "A file selected from Google Drive could not be downloaded",
};
