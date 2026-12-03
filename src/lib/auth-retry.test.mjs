// node --test src/lib/auth-retry.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import "./ts-resolve.mjs";

const { fetchWithTokenRetry } = await import("./auth-retry.ts");

test("a 401 refreshes the token once (getIdToken(true)) and retries", async () => {
  const calls = [];
  const res = await fetchWithTokenRetry(
    async (token) => {
      calls.push(token);
      return { status: token === "fresh" ? 200 : 401 };
    },
    async (force) => (force ? "fresh" : "stale"),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(calls, ["stale", "fresh"]);
});

test("a second 401 is returned as is, and a 200 never refreshes", async () => {
  let refreshes = 0;
  const getToken = async (force) => {
    if (force) refreshes++;
    return "t";
  };
  assert.equal((await fetchWithTokenRetry(async () => ({ status: 401 }), getToken)).status, 401);
  assert.equal(refreshes, 1);
  assert.equal((await fetchWithTokenRetry(async () => ({ status: 200 }), getToken)).status, 200);
  assert.equal(refreshes, 1);
});

test("a failed refresh keeps the first 401 instead of throwing", async () => {
  const res = await fetchWithTokenRetry(
    async () => ({ status: 401 }),
    async (force) => {
      if (force) throw new Error("offline");
      return "stale";
    },
  );
  assert.equal(res.status, 401);
});
