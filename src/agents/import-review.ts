import { S } from "../strings.js";

export const sessionErrors = {
  ...S.sessions.errors,
  importedReviewRequired: S.transfer.reviewRequired,
};
export const runReasons = {
  ...S.schedules.reasons,
  projectFolderUnavailable: S.schedules.reasons.projectUnavailable,
  importedReviewRequired: S.transfer.reviewRequired,
};
