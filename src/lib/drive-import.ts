// Google Drive import (2026-11-05, the scheduling lead's request): pick the school workbooks in Google Drive instead of
// downloading each one and uploading it again. A Google Sheet is exported as an Excel workbook (.xlsx, every tab kept);
// an Excel or CSV file in Drive is downloaded as it is. The result is plain File objects, handed to Upload's own
// multi-file path (addMany), so every check, the slot routing by tabs and the size limits are exactly an upload's.
//   - Access: Google's sign-in library asks for drive.file only, so the app can read the files the person picks in the
//     Picker and nothing else in their Drive. The token stays in this tab's memory for the one import and is revoked
//     as soon as the files are downloaded; nothing about it reaches the server.
//   - Off unless configured: the three NEXT_PUBLIC_GOOGLE_* settings (docs/DEPLOYMENT.md, "Google Drive import"). With
//     the client ID unset the button doesn't show and the CSP doesn't list the Google hosts (src/lib/csp.ts).
//   - Pure parts (the configuration, which files can be imported, how each one is fetched) are tested in
//     drive-import.test.mjs; the browser parts load Google's scripts only on Upload, and only when the import is set up.

/** Read the files the person picks with the Picker, and nothing else in their Drive. */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const GOOGLE_SHEET_MIME = "application/vnd.google-apps.spreadsheet";
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const XLSM_MIME = "application/vnd.ms-excel.sheet.macroEnabled.12";
export const CSV_MIME = "text/csv";
/** What the Picker offers: Google Sheets, Excel workbooks and CSV files. */
export const PICKABLE_MIME_TYPES = [GOOGLE_SHEET_MIME, XLSX_MIME, XLSM_MIME, CSV_MIME] as const;
/** At most this many files in one import (the four school workbooks plus a few table files). */
export const MAX_PICK = 8;
/** A downloaded file larger than this is refused before it is read (the upload's own limits still apply after). */
export const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

const GSI_SRC = "https://accounts.google.com/gsi/client";
const GAPI_SRC = "https://apis.google.com/js/api.js";
const DRIVE_FILES = "https://www.googleapis.com/drive/v3/files";

export interface DriveImportConfig {
  /** The OAuth client ID of the Google Cloud project (a Web application client whose origins list the app's hosts). */
  clientId: string;
  /** A browser API key restricted to the Picker API and the app's hosts. */
  apiKey: string;
  /** The Google Cloud project number (the Picker's app ID; files picked are opened for this project only). */
  appId: string;
}

/** The import's settings, or null when any of the three is missing (the button then stays hidden). Next.js inlines
 *  NEXT_PUBLIC_ values only where they are written out in full, so the three names are spelled out here. */
export function driveImportConfig(
  env: Record<string, string | undefined> = {
    NEXT_PUBLIC_GOOGLE_DRIVE_CLIENT_ID: process.env.NEXT_PUBLIC_GOOGLE_DRIVE_CLIENT_ID,
    NEXT_PUBLIC_GOOGLE_PICKER_API_KEY: process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY,
    NEXT_PUBLIC_GOOGLE_CLOUD_PROJECT_NUMBER: process.env.NEXT_PUBLIC_GOOGLE_CLOUD_PROJECT_NUMBER,
  },
): DriveImportConfig | null {
  const clientId = (env.NEXT_PUBLIC_GOOGLE_DRIVE_CLIENT_ID ?? "").trim();
  const apiKey = (env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY ?? "").trim();
  const appId = (env.NEXT_PUBLIC_GOOGLE_CLOUD_PROJECT_NUMBER ?? "").trim();
  if (!clientId || !apiKey || !/^\d+$/.test(appId)) return null;
  return { clientId, apiKey, appId };
}

/** One file the Picker returned (the fields this module reads). */
export interface PickedDoc {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes?: number;
}

/** How one picked file is fetched: its URL and the name of the File it becomes, or why it can't be imported. */
export type DownloadPlan = { url: string; filename: string } | { error: string };

const ID_RE = /^[A-Za-z0-9_-]{10,200}$/;
/** The extension each downloadable type implies (a file renamed in Drive may have lost it). */
const EXT_OF: Record<string, string> = { [XLSX_MIME]: ".xlsx", [XLSM_MIME]: ".xlsm", [CSV_MIME]: ".csv" };

/** A Google Sheet is exported as .xlsx (its tabs kept, as "Download › Microsoft Excel" does); an Excel or CSV file is
 *  downloaded as it is. Anything else, or an ID that doesn't look like a Drive ID, is refused with a sentence. */
export function downloadPlan(doc: PickedDoc): DownloadPlan {
  const name = (doc.name ?? "").trim() || "Untitled";
  if (!ID_RE.test(doc.id ?? "")) return { error: `${name}: not a Google Drive file.` };
  const id = encodeURIComponent(doc.id);
  if (doc.mimeType === GOOGLE_SHEET_MIME) {
    return {
      url: `${DRIVE_FILES}/${id}/export?mimeType=${encodeURIComponent(XLSX_MIME)}`,
      filename: /\.xlsx$/i.test(name) ? name : `${name.replace(/\.(xlsm|xls|csv)$/i, "")}.xlsx`,
    };
  }
  const ext = EXT_OF[doc.mimeType] ?? /\.(xlsx|xlsm|csv)$/i.exec(name)?.[0].toLowerCase();
  if (ext) {
    if (doc.sizeBytes && doc.sizeBytes > MAX_DOWNLOAD_BYTES) return { error: `${name} is larger than ${MAX_DOWNLOAD_BYTES / 1024 / 1024} MB.` };
    // supportsAllDrives: a file in a shared drive is otherwise answered 404. The name keeps (or gets back) the
    // extension its type implies, because Upload recognises a workbook by its name.
    return { url: `${DRIVE_FILES}/${id}?alt=media&supportsAllDrives=true`, filename: name.toLowerCase().endsWith(ext) ? name : `${name}${ext}` };
  }
  return { error: `${name}: only Google Sheets, Excel workbooks and CSV files can be imported.` };
}

/** The content type a downloaded file gets, from its name. */
const typeOf = (filename: string) => (/\.csv$/i.test(filename) ? CSV_MIME : /\.xlsm$/i.test(filename) ? XLSM_MIME : XLSX_MIME);

/** Download the picked files with the access token: the Files for Upload, and one sentence per file that failed.
 *  `fetchImpl` is injected for the tests. */
export async function downloadDriveFiles(
  docs: readonly PickedDoc[],
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ files: File[]; problems: string[] }> {
  const files: File[] = [];
  const problems: string[] = [];
  for (const doc of docs.slice(0, MAX_PICK)) {
    const plan = downloadPlan(doc);
    if ("error" in plan) {
      problems.push(plan.error);
      continue;
    }
    try {
      const res = await fetchImpl(plan.url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
      if (!res.ok) {
        problems.push(`${plan.filename}: Google Drive answered ${res.status}${res.status === 403 || res.status === 404 ? " (no access to this file)" : ""}.`);
        continue;
      }
      const bytes = await res.arrayBuffer();
      if (bytes.byteLength > MAX_DOWNLOAD_BYTES) {
        problems.push(`${plan.filename} is larger than ${MAX_DOWNLOAD_BYTES / 1024 / 1024} MB.`);
        continue;
      }
      files.push(new File([bytes], plan.filename, { type: typeOf(plan.filename) }));
    } catch {
      problems.push(`${plan.filename}: the download failed. Check the connection and try again.`);
    }
  }
  if (docs.length > MAX_PICK) problems.push(`Only the first ${MAX_PICK} files were imported.`);
  return { files, problems };
}

// ---------- browser only: Google's scripts, the token and the Picker ----------

/* Minimal shapes of the two Google libraries this module calls (loaded at run time, so no package types). */
interface TokenResponse {
  access_token?: string;
  error?: string;
}
interface GoogleGlobal {
  accounts: {
    oauth2: {
      initTokenClient(o: { client_id: string; scope: string; callback: (r: TokenResponse) => void; error_callback?: (e: { type?: string }) => void }): {
        requestAccessToken(o?: { prompt?: string }): void;
      };
      revoke(token: string, done?: () => void): void;
    };
  };
  picker: {
    DocsView: new (viewId?: unknown) => { setMimeTypes(m: string): unknown; setIncludeFolders(b: boolean): unknown; setSelectFolderEnabled(b: boolean): unknown };
    PickerBuilder: new () => PickerBuilder;
    ViewId: { DOCS: unknown };
    Feature: { MULTISELECT_ENABLED: unknown; SUPPORT_DRIVES: unknown };
    Action: { PICKED: string; CANCEL: string };
    Response: { ACTION: string; DOCUMENTS: string };
    Document: { ID: string; NAME: string; MIME_TYPE: string; SIZE_BYTES: string };
  };
}
interface PickerBuilder {
  addView(v: unknown): PickerBuilder;
  enableFeature(f: unknown): PickerBuilder;
  setMaxItems(n: number): PickerBuilder;
  setOAuthToken(t: string): PickerBuilder;
  setDeveloperKey(k: string): PickerBuilder;
  setAppId(id: string): PickerBuilder;
  setTitle(t: string): PickerBuilder;
  setCallback(cb: (data: Record<string, unknown>) => void): PickerBuilder;
  build(): { setVisible(v: boolean): void };
}
type W = Window & { google?: GoogleGlobal; gapi?: { load(name: string, o: { callback: () => void; onerror?: () => void }): void } };

const loading = new Map<string, Promise<void>>();
/** A script added once per page (only on Upload, and only when the import is configured). */
function loadScript(src: string): Promise<void> {
  const ready = loading.get(src);
  if (ready) return ready;
  const p = new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      loading.delete(src);
      s.remove();
      reject(new Error("Google's sign-in could not load. Check the connection (or an ad blocker) and try again."));
    };
    document.head.appendChild(s);
  });
  loading.set(src, p);
  return p;
}

/** The person closed Google's consent window or said no: their choice, not a failure (the owner's Logs skip it). */
const DECLINED = "drive_declined";
const declined = (message: string): Error => Object.assign(new Error(message), { code: DECLINED });
export const isDriveDeclined = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === DECLINED;

/** An access token for drive.file, from Google's consent window (the first time) or silently after. */
function requestToken(config: DriveImportConfig): Promise<string> {
  const g = (window as W).google;
  if (!g?.accounts?.oauth2) return Promise.reject(new Error("Google's sign-in did not start."));
  return new Promise((resolve, reject) => {
    const client = g.accounts.oauth2.initTokenClient({
      client_id: config.clientId,
      scope: DRIVE_SCOPE,
      callback: (r) => (r.access_token ? resolve(r.access_token) : reject(r.error === "access_denied" ? declined("Access to Google Drive was not granted.") : new Error("Google Drive access failed. Try again."))),
      error_callback: (e) => reject(e?.type === "popup_closed" ? declined("The Google window was closed before access was granted.") : new Error("Google's sign-in window was blocked. Allow pop-ups for this site and try again.")),
    });
    client.requestAccessToken({ prompt: "" });
  });
}

/** The Picker: the person chooses Sheets, Excel or CSV files; resolves with them, or [] on Cancel. */
function pick(config: DriveImportConfig, token: string): Promise<PickedDoc[]> {
  const w = window as W;
  return new Promise((resolve, reject) => {
    if (!w.gapi) return reject(new Error("The Google Drive picker did not load."));
    w.gapi.load("picker", {
      onerror: () => reject(new Error("The Google Drive picker did not load.")),
      callback: () => {
        const p = w.google!.picker;
        const view = new p.DocsView(p.ViewId.DOCS);
        view.setMimeTypes(PICKABLE_MIME_TYPES.join(","));
        view.setIncludeFolders(true);
        view.setSelectFolderEnabled(false);
        new p.PickerBuilder()
          .addView(view)
          .enableFeature(p.Feature.MULTISELECT_ENABLED)
          .enableFeature(p.Feature.SUPPORT_DRIVES)
          .setMaxItems(MAX_PICK)
          .setOAuthToken(token)
          .setDeveloperKey(config.apiKey)
          .setAppId(config.appId)
          .setTitle("Choose the school workbooks")
          .setCallback((data) => {
            const action = data[p.Response.ACTION];
            if (action === p.Action.CANCEL) return resolve([]);
            if (action !== p.Action.PICKED) return;
            const docs = (data[p.Response.DOCUMENTS] as Record<string, unknown>[] | undefined) ?? [];
            resolve(
              docs.map((d) => ({
                id: String(d[p.Document.ID] ?? ""),
                name: String(d[p.Document.NAME] ?? ""),
                mimeType: String(d[p.Document.MIME_TYPE] ?? ""),
                sizeBytes: Number(d[p.Document.SIZE_BYTES]) || undefined,
              })),
            );
          })
          .build()
          .setVisible(true);
      },
    });
  });
}

/** Google's two scripts, fetched when Upload opens rather than on the click: the consent window must open while the
 *  click still counts as the person's own action, and a first download of both scripts can outlast that. */
export function preloadDriveScripts(): Promise<void> {
  return Promise.all([loadScript(GSI_SRC), loadScript(GAPI_SRC)]).then(() => undefined);
}

/** Upload's "Import from Google Drive": the picked files as Files (ready for addMany), the problems to show, and
 *  whether the person cancelled. The access token is revoked before this returns, whatever happened. */
export async function importFromDrive(config: DriveImportConfig): Promise<{ files: File[]; problems: string[]; cancelled: boolean }> {
  await preloadDriveScripts(); // already settled when Upload preloaded them; a retry if that load failed
  const token = await requestToken(config);
  try {
    const docs = await pick(config, token);
    if (!docs.length) return { files: [], problems: [], cancelled: true };
    return { ...(await downloadDriveFiles(docs, token)), cancelled: false };
  } finally {
    (window as W).google?.accounts.oauth2.revoke(token);
  }
}
