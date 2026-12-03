// Where a run's upload record lives (round 8.1). A run built after the course picks uses a derived dataset (the
// checked upload plus the picks, build-choices.ts), stored with empty `inputs` and an empty import report and naming
// the upload it came from in `baseDatasetId`. The upload's own record (the Master sheet filed at Upload, the convert
// warnings such as rows left out for having no program) is on that base dataset. Pure: safe for node:test.

export interface DatasetSourceMeta {
  id: string;
  derived?: boolean;
  baseDatasetId?: string;
  sourceUploadId?: string;
}

/** The id of the dataset that holds the upload's record for this dataset: its base when derived, else itself. */
export function uploadRecordId(meta: DatasetSourceMeta): string {
  return meta.sourceUploadId ?? (meta.derived === true && meta.baseDatasetId ? meta.baseDatasetId : meta.id);
}
