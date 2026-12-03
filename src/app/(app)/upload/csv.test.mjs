// node --test "src/app/(app)/upload/csv.test.mjs"  (Node >= 23.6 strips the types from csv.ts)
import assert from "node:assert/strict";
import { test } from "node:test";
import { isNameHeader, isPii, normHeader, parseCsv, pseudonymizer, toCsv } from "./csv.ts";

test("pseudonym matches scheduler/privacy.pseudonym", async () => {
  const p = await pseudonymizer("term-secret");
  assert.equal(await p(" AbC12 "), "s47b0c08"); // python -c "from scheduler.privacy import pseudonym; print(pseudonym(' AbC12 ', 'term-secret'))"
  assert.match(await p("mzk48"), /^s[0-9a-f]{7}$/);
});

test("CSV: quotes, CRLF, blank lines; round trip", () => {
  const rows = parseCsv('﻿A,"b, c"\r\n\r\n1,"say ""hi"""\n2,\n'.replace(/^﻿/, ""));
  assert.deepEqual(rows, [["A", "b, c"], ["1", 'say "hi"'], ["2", ""]]);
  assert.deepEqual(parseCsv(toCsv(rows)), rows);
});

test("normHeader mirrors ingest._norm_header", () => {
  assert.equal(normHeader(" Catalog Nbr "), "catalog_nbr");
  assert.equal(normHeader("Full-Name!"), "full_name");
});

test("isPii mirrors privacy.is_pii (students and exemptions files)", () => {
  for (const h of ["first", "last", "surname", "given_name", "student_name", "legal_name", "personal_email", "birth_date", "dob", "phone_number", "name"])
    assert.ok(isPii(h), h);
  for (const h of ["andrew_id", "program", "course"]) assert.ok(!isPii(h), h);
  for (const h of ["gender", "sex"]) assert.ok(isPii(h), h);
});

test("isNameHeader keeps student name columns", () => {
  for (const h of ["name", "first", "last", "student_name", "full_name", "legal_name"]) assert.ok(isNameHeader(h), h);
  for (const h of ["gender", "email", "phone", "dob"]) assert.ok(!isNameHeader(h), h);
});
