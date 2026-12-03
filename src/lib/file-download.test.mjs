import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { datedFileName, fileDownloadPath, filenameFromDisposition, filesDownloadLevels, filesZipPath } from "./file-download.ts";

test("filenameFromDisposition prefers RFC 5987 then quoted filename", () => {
  assert.equal(filenameFromDisposition(null, "fallback.csv"), "fallback.csv");
  assert.equal(
    filenameFromDisposition('attachment; filename="Fall-2027-AIM-students.csv"'),
    "Fall-2027-AIM-students.csv",
  );
  assert.equal(
    filenameFromDisposition("attachment; filename*=UTF-8''AIM%20folder.zip", "x.zip"),
    "AIM folder.zip",
  );
});

test("download URLs cover file, program, year+program, year, and everything", () => {
  const levels = filesDownloadLevels({ fileId: "abc/def", year: 2027, program: "AIM" });
  assert.equal(levels.file, fileDownloadPath("abc/def"));
  assert.match(levels.file, /^\/api\/files\/abc%2Fdef$/);
  assert.equal(levels.yearProgram, "/api/files/zip?year=2027&program=AIM");
  assert.equal(levels.year, "/api/files/zip?year=2027");
  assert.equal(levels.everything, "/api/files/zip");
  assert.equal(filesZipPath(2027, "AIM"), levels.yearProgram);
  assert.equal(filesZipPath(), "/api/files/zip");
  // round 10 review: the platform operator names the workspace (it owns none)
  assert.equal(filesZipPath(2027, "AIM", "ws1"), "/api/files/zip?year=2027&program=AIM&workspaceId=ws1");
  assert.equal(filesZipPath(undefined, undefined, "ws1"), "/api/files/zip?workspaceId=ws1");
});

test("round 9 (QA N5): a fallback name is dated with the program office's (Eastern) date", () => {
  assert.equal(datedFileName("download", "xlsx", new Date("2026-10-26T16:44:00.000Z")), "download_2026-10-26.xlsx");
  assert.equal(datedFileName("download", "xlsx", new Date("2026-10-27T03:30:00.000Z")), "download_2026-10-26.xlsx", "11:30 PM on the 26th in Pittsburgh");
  assert.equal(datedFileName("download", "xlsx", new Date("2026-10-27T04:30:00.000Z")), "download_2026-10-27.xlsx");
  assert.equal(datedFileName("access_review", "csv", new Date("2026-07-04T03:59:00.000Z")), "access_review_2026-07-03.csv", "summer time (UTC-4)");
  assert.match(datedFileName("download", "xlsx"), /^download_\d{4}-\d{2}-\d{2}\.xlsx$/, "now, when no instant is given");
  // the server's name wins whenever it sent one; the dated name is only the fallback
  assert.equal(filenameFromDisposition('attachment; filename="access_review_2026-10-25.csv"', datedFileName("access_review", "csv")), "access_review_2026-10-25.csv");
  // api.ts uses it for the access review and for a download with no name at all
  const api = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
  assert.match(api, /downloadAuthenticated\(ACCESS_REVIEW_PATH, datedFileName\("access_review", "csv"\)\)/);
  assert.match(api, /fallbackName = datedFileName\("download", "xlsx"\)/);
  assert.doesNotMatch(api, /"access_review\.csv"/);
});
