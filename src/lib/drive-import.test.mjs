// node --test src/lib/drive-import.test.mjs — 2026-11-05: the Google Drive import (src/lib/drive-import.ts): off unless
// configured, Google Sheets exported as .xlsx and Excel/CSV files downloaded as they are, everything else refused, the
// access token sent only to Google's Drive API, and the files handed to Upload's own multi-file path.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const D = await import("./drive-import.ts");
const C = await import("./csp.ts");
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
const env = { NEXT_PUBLIC_GOOGLE_DRIVE_CLIENT_ID: "123-abc.apps.googleusercontent.com", NEXT_PUBLIC_GOOGLE_PICKER_API_KEY: "picker-key-placeholder", NEXT_PUBLIC_GOOGLE_CLOUD_PROJECT_NUMBER: "123456789012" };

test("off unless all three settings are set (the project number is digits)", () => {
  assert.deepEqual(D.driveImportConfig(env), { clientId: env.NEXT_PUBLIC_GOOGLE_DRIVE_CLIENT_ID, apiKey: env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY, appId: "123456789012" });
  for (const k of Object.keys(env)) assert.equal(D.driveImportConfig({ ...env, [k]: " " }), null, `${k} missing`);
  assert.equal(D.driveImportConfig({ ...env, NEXT_PUBLIC_GOOGLE_CLOUD_PROJECT_NUMBER: "my-project" }), null, "the number, not the ID");
  assert.equal(D.driveImportConfig({}), null);
});

test("2026-11-09 (Logs review): closing Google's window or declining access is the person's choice, never an import failure", () => {
  const src = read("./drive-import.ts");
  assert.match(src, /r\.error === "access_denied" \? declined\(/);
  assert.match(src, /e\?\.type === "popup_closed" \? declined\(/);
  assert.equal(D.isDriveDeclined(new Error("Google Drive access failed. Try again.")), false);
  assert.equal(D.isDriveDeclined(Object.assign(new Error("x"), { code: "drive_declined" })), true);
  assert.equal(D.isDriveDeclined(null), false);
});

test("read the files the person picks only: drive.file, never all of Drive", () => {
  assert.equal(D.DRIVE_SCOPE, "https://www.googleapis.com/auth/drive.file");
  assert.doesNotMatch(read("./drive-import.ts"), /auth\/drive(\.readonly)?["'`]/, "no drive or drive.readonly scope");
});

test("a Google Sheet is exported as .xlsx; Excel and CSV files are downloaded as they are; anything else is refused", () => {
  assert.deepEqual(D.downloadPlan({ id: ID, name: "Master sheet", mimeType: D.GOOGLE_SHEET_MIME }), {
    url: `https://www.googleapis.com/drive/v3/files/${ID}/export?mimeType=${encodeURIComponent(D.XLSX_MIME)}`,
    filename: "Master sheet.xlsx",
  });
  assert.equal(D.downloadPlan({ id: ID, name: "Room capacity.xlsx", mimeType: D.GOOGLE_SHEET_MIME }).filename, "Room capacity.xlsx");
  assert.equal(D.downloadPlan({ id: ID, name: "Conflict Sheets.csv", mimeType: D.GOOGLE_SHEET_MIME }).filename, "Conflict Sheets.xlsx");
  assert.deepEqual(D.downloadPlan({ id: ID, name: "Curriculum map.xlsx", mimeType: D.XLSX_MIME }), { url: `https://www.googleapis.com/drive/v3/files/${ID}?alt=media&supportsAllDrives=true`, filename: "Curriculum map.xlsx" });
  assert.equal(D.downloadPlan({ id: ID, name: "sections.csv", mimeType: "text/csv" }).filename, "sections.csv");
  // a file renamed in Drive without its extension gets it back from its type (Upload knows a workbook by its name)
  assert.equal(D.downloadPlan({ id: ID, name: "Master sheet", mimeType: D.XLSX_MIME }).filename, "Master sheet.xlsx");
  assert.equal(D.downloadPlan({ id: ID, name: "Macros", mimeType: D.XLSM_MIME }).filename, "Macros.xlsm");
  assert.equal(D.downloadPlan({ id: ID, name: "rooms", mimeType: "text/csv" }).filename, "rooms.csv");
  assert.equal(D.downloadPlan({ id: ID, name: "Rooms.XLSX", mimeType: D.XLSX_MIME }).filename, "Rooms.XLSX");
  assert.match(D.downloadPlan({ id: ID, name: "Notes", mimeType: "application/vnd.google-apps.document" }).error, /only Google Sheets, Excel workbooks and CSV files/);
  assert.match(D.downloadPlan({ id: "../../etc", name: "x.xlsx", mimeType: D.XLSX_MIME }).error, /not a Google Drive file/, "an ID never shapes the URL path");
  assert.match(D.downloadPlan({ id: ID, name: "big.xlsx", mimeType: D.XLSX_MIME, sizeBytes: D.MAX_DOWNLOAD_BYTES + 1 }).error, /larger than/);
});

test("downloads send the token to Google's Drive API only, become Files for Upload, and report failures in words", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization });
    if (url.includes("export")) return new Response(new Uint8Array([80, 75, 3, 4]), { status: 200 });
    if (url.includes("denied")) return new Response("", { status: 403 });
    return new Response("a,b\n1,2\n", { status: 200 });
  };
  const docs = [
    { id: ID, name: "Master sheet", mimeType: D.GOOGLE_SHEET_MIME },
    { id: "deniedFileId12345", name: "Room capacity.xlsx", mimeType: D.XLSX_MIME },
    { id: "csvFileId1234567", name: "programs.csv", mimeType: "text/csv" },
    { id: ID, name: "Slides", mimeType: "application/vnd.google-apps.presentation" },
  ];
  const { files, problems } = await D.downloadDriveFiles(docs, "tok-123", fetchImpl);
  assert.deepEqual(files.map((f) => [f.name, f.type]), [["Master sheet.xlsx", D.XLSX_MIME], ["programs.csv", "text/csv"]]);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /Room capacity\.xlsx: Google Drive answered 403 \(no access to this file\)/);
  assert.match(problems[1], /Slides: only Google Sheets/);
  assert.ok(calls.every((c) => c.url.startsWith("https://www.googleapis.com/drive/v3/files/") && c.auth === "Bearer tok-123"));
  assert.equal(calls.length, 3, "a refused file is never fetched");
});

test("Upload offers the import only when configured and hands the files to addMany; the token is revoked after", () => {
  const page = read("../app/(app)/upload/page.tsx");
  assert.match(page, /const drive = driveImportConfig\(\);/);
  assert.match(page, /\{drive && \(\s*<Button[^>]*onClick=\{\(\) => void importDrive\(\)\}/);
  // 2026-11-05: addMany answers the problems it could not show itself (an unreadable workbook), shown with Drive's own
  assert.match(page, /const \{ files, problems, cancelled \} = await importFromDrive\(drive\);[\s\S]*?const unreadable = files\.length \? await addMany\(files\) : \[\];\s*const all = \[\.\.\.unreadable, \.\.\.problems\];/);
  const lib = read("./drive-import.ts");
  assert.match(lib, /\} finally \{\s*\(window as W\)\.google\?\.accounts\.oauth2\.revoke\(token\);/, "the token never outlives the import");
  // the consent window opens within the click: Google's scripts are loaded when Upload opens, not after the click
  assert.match(page, /useEffect\(\(\) => \{\s*if \(driveOn\) preloadDriveScripts\(\)/);
  assert.doesNotMatch(lib, /localStorage|sessionStorage|\/api\//, "the token is never stored or sent to the app's server");
});

test("the CSP lists the three Google hosts only when the import is configured", () => {
  const off = C.cspValue(C.cspOptionsFromEnv({ NODE_ENV: "production" }));
  for (const h of [C.GOOGLE_ACCOUNTS, C.GOOGLE_DOCS, C.GOOGLE_APIS]) assert.ok(!off.includes(h), `${h} off`);
  const on = C.cspDirectives(C.cspOptionsFromEnv({ NODE_ENV: "production", NEXT_PUBLIC_GOOGLE_DRIVE_CLIENT_ID: env.NEXT_PUBLIC_GOOGLE_DRIVE_CLIENT_ID }));
  const dir = (n) => on.find(([name]) => name === n)[1];
  assert.ok(dir("script-src").includes(C.GOOGLE_ACCOUNTS) && dir("script-src").includes(C.GAPI));
  assert.ok(dir("connect-src").includes(C.GOOGLE_APIS));
  assert.ok(dir("frame-src").includes(C.GOOGLE_DOCS) && dir("frame-src").includes(C.GOOGLE_ACCOUNTS));
});
