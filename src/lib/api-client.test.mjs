// node --test src/lib/api-client.test.mjs — round 6, the browser client's rules: a fresh sign-in is asked for only when
// the server says so and the call is retried ONCE; a browser-built file is made only after its claim was recorded (a
// failed claim means no file and a plain sentence); Ask's citations are cut like the server cuts them. Round 8 (G04/G05):
// a tab's own activity-record calls (filings, claims) run one at a time through `queued`, so they never contend with
// each other on the server's chain head; a failure never holds up the calls behind it. Round 10 (F1): every call has a
// time limit merged with its caller's Stop (one signal), a cut-off call reads in words (code "timeout" or "aborted"),
// and engine() tries once more only after a 502 or 503; a 504 reads in plain words and is never run twice.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./ts-resolve.mjs";

const api = await import("./api.ts");
const { ApiError, reauthRequired, retryAfterReauth, claimThenBuild, queued, withCitations } = api;

const reauth401 = () => new ApiError("Confirm it's you: sign in again to continue.", 401, "reauth_required");

test("reauth_required is recognised; a plain 401 or another 4xx is not", () => {
  assert.equal(reauthRequired(reauth401()), true);
  assert.equal(reauthRequired(new ApiError("Your sign-in expired.", 401)), false);
  assert.equal(reauthRequired(new ApiError("x", 403, "reauth_required")), false);
  assert.equal(reauthRequired(new Error("x")), false);
});

test("a 401 reauth_required → confirm it's you, then retry ONCE; a second refusal is returned as it is", async () => {
  const calls = [];
  let n = 0;
  const call = async () => {
    calls.push("call");
    if (n++ === 0) throw reauth401();
    return { transfer: { id: "t1" } };
  };
  const out = await retryAfterReauth(call, async () => void calls.push("reauth"));
  assert.deepEqual(out, { transfer: { id: "t1" } });
  assert.deepEqual(calls, ["call", "reauth", "call"]);

  const always = [];
  await assert.rejects(
    retryAfterReauth(async () => {
      always.push("call");
      throw reauth401();
    }, async () => void always.push("reauth")),
    (e) => reauthRequired(e),
  );
  assert.deepEqual(always, ["call", "reauth", "call"], "never a loop");
});

test("other failures are not retried and no Google window opens; a failed reauth stops before the retry", async () => {
  let reauths = 0;
  await assert.rejects(retryAfterReauth(async () => Promise.reject(new ApiError("A transfer is already pending. Cancel it first.", 409)), async () => void reauths++), /already pending/);
  assert.equal(reauths, 0);
  let calls = 0;
  await assert.rejects(
    retryAfterReauth(
      async () => {
        calls++;
        throw reauth401();
      },
      async () => {
        throw new ApiError("The Google window closed before you confirmed. Nothing was changed.", 400);
      },
    ),
    /closed before you confirmed/,
  );
  assert.equal(calls, 1);
});

test("a browser-built file: the claim is POSTed first, then the file is built", async () => {
  const order = [];
  const out = await claimThenBuild(
    async () => void order.push("claim"),
    async () => {
      order.push("build");
      return "cheat_sheet.xlsx";
    },
  );
  assert.equal(out, "cheat_sheet.xlsx");
  assert.deepEqual(order, ["claim", "build"]);
});

test("a failed claim (503: the activity record couldn't be written) means NO file and a plain sentence says why", async () => {
  let built = false;
  await assert.rejects(
    claimThenBuild(
      async () => {
        throw new ApiError("The activity log couldn't be written, so nothing was changed.", 503);
      },
      () => {
        built = true;
      },
    ),
    (e) => {
      assert.equal(e.message, "The file wasn't made, because the download couldn't be recorded: The activity log couldn't be written, so nothing was changed.");
      assert.equal(e.status, 503);
      return true;
    },
  );
  assert.equal(built, false);
  // the daily limit, and a network error with no answer
  await assert.rejects(claimThenBuild(async () => Promise.reject(new ApiError("Daily database limit reached; resets at midnight Pacific. Try again after the reset.", 503)), () => "x"), /^Error: The file wasn't made, because the download couldn't be recorded: Daily database limit reached/);
  await assert.rejects(claimThenBuild(async () => Promise.reject(new TypeError("Failed to fetch")), () => "x"), (e) => e.status === 503 && /Failed to fetch/.test(e.message));
});

test("citations: at most 20 of at most 200 characters, blanks dropped, and no field at all when there are none", () => {
  const long = "x".repeat(250);
  const body = withCitations({ student: "x00000001", citations: [" 95-703 A ", "", long, ...Array.from({ length: 30 }, (_, i) => `row ${i}`)] });
  assert.equal(body.citations.length, 20);
  assert.equal(body.citations[0], "95-703 A");
  assert.equal(body.citations[1].length, 200);
  assert.equal(body.student, "x00000001");
  assert.deepEqual(withCitations({ versionId: "v2", citations: [] }), { versionId: "v2" });
  assert.deepEqual(withCitations({ versionId: "v2", citations: undefined }), { versionId: "v2" });
  assert.ok(!("citations" in withCitations({ versionId: "v2" })));
});

// ---------- round 8: the tab's serial queue ----------
const tick = () => new Promise((r) => setTimeout(r, 5));

test("queued: calls started together run one at a time, in call order, each result to its own caller", async () => {
  const events = [];
  const job = (name, ms) => async () => {
    events.push(`${name} start`);
    await new Promise((r) => setTimeout(r, ms));
    events.push(`${name} end`);
    return name;
  };
  // the slowest first: without the queue "b" and "c" would start (and end) before "a"
  const results = await Promise.all([queued(job("a", 30)), queued(job("b", 1)), queued(job("c", 1))]);
  assert.deepEqual(results, ["a", "b", "c"]);
  assert.deepEqual(events, ["a start", "a end", "b start", "b end", "c start", "c end"]);
});

test("queued: a failure is the caller's alone; the calls behind it still run, in order", async () => {
  const events = [];
  const failing = queued(async () => {
    events.push("filing 1");
    throw new ApiError("The database was busy, so nothing was changed. Please try again.", 503);
  });
  const next = queued(async () => {
    events.push("filing 2");
    return "filed";
  });
  const later = queued(async () => {
    events.push("claim");
    return "claimed";
  });
  await assert.rejects(failing, (e) => e instanceof ApiError && e.status === 503);
  assert.equal(await next, "filed");
  assert.equal(await later, "claimed");
  assert.deepEqual(events, ["filing 1", "filing 2", "claim"]);
  // a function that throws before returning a promise is the same as a rejection
  await assert.rejects(
    queued(() => {
      throw new TypeError("no promise at all");
    }),
    /no promise at all/,
  );
  assert.equal(await queued(async () => "still running"), "still running");
});

test("queued: a call added while another runs waits for it; an idle queue starts the next call at once", async () => {
  let running = 0;
  let peak = 0;
  const job = async () => {
    running++;
    peak = Math.max(peak, running);
    await tick();
    running--;
  };
  const first = queued(job);
  await tick();
  const second = queued(job);
  await Promise.all([first, second, queued(job)]);
  assert.equal(peak, 1, "never two at once");
  const t0 = Date.now();
  await queued(async () => undefined);
  assert.ok(Date.now() - t0 < 50, "nothing to wait for");
});

test("the filings and the browser-side records go through the queue (source shape); claimThenBuild is unchanged", () => {
  const src = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
  assert.match(src, /export const postAudit = \(t: string, body: T\.PostAuditBody\) =>\n\s+queued\(\(\) => request</);
  assert.match(src, /export const uploadFile = \(body: \{[\s\S]*?\}\) =>\n\s+queued\(\(\) =>\n\s+request</);
  assert.match(src, /export const reportFilingFailure = \(body: \{[\s\S]*?\}\) => queued\(\(\) => request</);
  assert.match(src, /export async function claimThenBuild<R>\(claim: \(\) => Promise<unknown>, build: \(\) => Promise<R> \| R\): Promise<R> \{/);
  // round 2 audit (2026-10-31): the server's advisor workbook filing is a filing too (it appends to the chain)
  assert.match(src, /export const fileAdvisorWorkbooks = \(termId: string, runId: string, programs: string\[\]\) =>\n\s+queued\(\(\) =>\n\s+request</);
  assert.equal((src.match(/queued\(\(\) =>/g) ?? []).length, 4, "the three filing calls and the claim only; edits and reads are not queued");
});

// ---------- round 10 (F1): time limits, Stop, and the engine's retry ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reasonName = (signal) => signal.reason?.name;

test("the time limits: 90 s by default, 75 s for the engine, 40 s for Ask, 120 s for uploads; the words for a cut-off call", () => {
  assert.equal(api.REQUEST_TIMEOUT_MS, 90_000);
  assert.equal(api.ENGINE_TIMEOUT_MS, 75_000);
  assert.equal(api.ASK_TIMEOUT_MS, 40_000);
  assert.equal(api.UPLOAD_TIMEOUT_MS, 120_000);
  assert.ok(api.ENGINE_TIMEOUT_MS > 60_000, "past the engine's own 60 seconds (vercel.json maxDuration), so the server stops first");
  assert.equal(api.TIMEOUT_MESSAGE, "The server didn't answer in time; it may still have saved. Refresh to check.");
  assert.doesNotMatch(api.TIMEOUT_MESSAGE + api.ENGINE_TIMEOUT_TEXT, /\d\s*s\b|seconds/, "no seconds in the words");
  // API_CONTRACT §0 quotes the same words and limits
  const contract = readFileSync(new URL("../../docs/API_CONTRACT.md", import.meta.url), "utf8").replace(/\s+/g, " ");
  for (const words of [api.TIMEOUT_MESSAGE, api.ENGINE_TIMEOUT_TEXT, "(90 s; the engine 75 s, Ask 40 s, uploads 120 s)", "after a 502 or 503 only"]) {
    assert.ok(contract.includes(words), words);
  }
});

test("requestSignal: the limit alone when no Stop is given; a bad limit falls back to the default", () => {
  const seen = [];
  const real = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => {
    seen.push(ms);
    return real.call(AbortSignal, ms);
  };
  try {
    for (const timeoutMs of [undefined, 0, -5, Number.NaN, Number.POSITIVE_INFINITY, "40"]) api.requestSignal({ timeoutMs });
    api.requestSignal();
    api.requestSignal({ timeoutMs: 40_000 });
  } finally {
    AbortSignal.timeout = real;
  }
  assert.deepEqual(seen, [90_000, 90_000, 90_000, 90_000, 90_000, 90_000, 90_000, 40_000]);
});

test("requestSignal: the time limit aborts with a TimeoutError; the caller's Stop aborts first with its own reason", async () => {
  const limited = api.requestSignal({ timeoutMs: 15 });
  assert.equal(limited.aborted, false);
  await sleep(40);
  assert.equal(limited.aborted, true);
  assert.equal(reasonName(limited), "TimeoutError");

  const stop = new AbortController();
  const merged = api.requestSignal({ signal: stop.signal, timeoutMs: 60_000 });
  assert.notEqual(merged, stop.signal, "a new signal: the caller's stays its own");
  assert.equal(merged.aborted, false);
  stop.abort();
  assert.equal(merged.aborted, true, "at once");
  assert.equal(reasonName(merged), "AbortError");

  // the limit still applies with a Stop that never comes
  const never = new AbortController();
  const slow = api.requestSignal({ signal: never.signal, timeoutMs: 15 });
  await sleep(40);
  assert.equal(slow.aborted, true);
  assert.equal(reasonName(slow), "TimeoutError");
  assert.equal(never.signal.aborted, false, "the limit never stops the caller's controller");

  // a Stop pressed before the call starts
  const early = new AbortController();
  early.abort();
  assert.equal(api.requestSignal({ signal: early.signal }).aborted, true);
});

test("requestSignal on a browser without AbortSignal.any or AbortSignal.timeout: the same signal, by hand", async () => {
  const { any, timeout } = AbortSignal;
  AbortSignal.any = undefined;
  AbortSignal.timeout = undefined;
  try {
    const stop = new AbortController();
    const merged = api.requestSignal({ signal: stop.signal, timeoutMs: 25 });
    stop.abort();
    assert.equal(merged.aborted, true);
    assert.equal(reasonName(merged), "AbortError", "the Stop came first, and stays the reason");
    const limited = api.requestSignal({ signal: new AbortController().signal, timeoutMs: 15 });
    await sleep(40);
    assert.equal(limited.aborted, true);
    assert.equal(reasonName(limited), "TimeoutError");
    const early = new AbortController();
    early.abort();
    assert.equal(api.requestSignal({ signal: early.signal, timeoutMs: 15 }).aborted, true);
    await sleep(30); // let the hand-made limit fire before the real ones come back
  } finally {
    AbortSignal.any = any;
    AbortSignal.timeout = timeout;
  }
});

test("requestInit: the signal and the preview header only when given (the header on a GET only)", () => {
  const stop = new AbortController();
  const init = api.requestInit("POST", "tok", { a: 1 }, { signal: stop.signal, timeoutMs: 5 });
  assert.equal(init.signal, stop.signal);
  assert.ok(!("timeoutMs" in init), "the limit is the signal's business, not fetch's");
  assert.ok(!("signal" in api.requestInit("POST", "tok", { a: 1 })));
  const get = api.requestInit("GET", "tok", undefined, { previewAdvisor: "adv@example.edu" });
  assert.deepEqual(get.headers, { authorization: "Bearer tok", "x-preview-advisor": "adv@example.edu" });
  assert.equal(api.PREVIEW_ADVISOR_HEADER, "x-preview-advisor");
  assert.deepEqual(api.requestInit("POST", "tok", {}, { previewAdvisor: "adv@example.edu" }).headers, { authorization: "Bearer tok", "content-type": "application/json" }, "never on a write");
  assert.deepEqual(api.requestInit("GET", "tok", undefined, { previewAdvisor: "" }).headers, { authorization: "Bearer tok" });
});

test("abortedError: the time limit is code timeout, a Stop code aborted, both status 0; an answer or another failure stays as it is", () => {
  const limit = new AbortController();
  limit.abort(new DOMException("The operation timed out.", "TimeoutError"));
  const t = api.abortedError(new DOMException("The operation timed out.", "TimeoutError"), limit.signal);
  assert.ok(t instanceof ApiError);
  assert.deepEqual([t.message, t.status, t.code], [api.TIMEOUT_MESSAGE, 0, "timeout"]);
  assert.equal(api.timedOut(t), true);
  assert.equal(api.stopped(t), false);

  const stop = new AbortController();
  stop.abort();
  const a = api.abortedError(new DOMException("This operation was aborted", "AbortError"), stop.signal);
  assert.deepEqual([a.message, a.status, a.code], [api.ABORTED_MESSAGE, 0, "aborted"]);
  assert.equal(api.stopped(a), true);
  assert.equal(api.timedOut(a), false);
  // whatever fetch threw, the signal decides (a reason of the caller's own reads as a Stop)
  const own = new AbortController();
  own.abort("navigated away");
  assert.equal(api.abortedError(new TypeError("Failed to fetch"), own.signal).code, "aborted");

  const live = new AbortController().signal;
  const net = new TypeError("Failed to fetch");
  assert.equal(api.abortedError(net, live), net, "a network error with the signal untouched is not a time limit");
  const answer = new ApiError("Slow down", 429);
  assert.equal(api.abortedError(answer, limit.signal), answer, "an answer the server gave is never re-worded");
  // the lite access check counts a cut-off call as no answer (access-state.classifyCheckError)
  assert.equal(api.accessDenied(t), false);
});

test("unlessStopped: the promise's own result, or the Stop's words at once (before or during), and nothing left listening", async () => {
  assert.equal(await api.unlessStopped(Promise.resolve("warm")), "warm");
  assert.equal(await api.unlessStopped(Promise.resolve("warm"), new AbortController().signal), "warm");
  await assert.rejects(api.unlessStopped(Promise.reject(new ApiError("x", 500)), new AbortController().signal), /x/);

  const early = new AbortController();
  early.abort();
  await assert.rejects(api.unlessStopped(new Promise(() => {}), early.signal), (e) => api.stopped(e));

  const during = new AbortController();
  let settled = false;
  const pending = api.unlessStopped(new Promise(() => {}).then(() => (settled = true)), during.signal);
  setTimeout(() => during.abort(), 5);
  const t0 = Date.now();
  await assert.rejects(pending, (e) => api.stopped(e));
  assert.ok(Date.now() - t0 < 1_000, "at once, not when the warm-up ends");
  assert.equal(settled, false);

  const limit = new AbortController();
  limit.abort(new DOMException("The operation timed out.", "TimeoutError"));
  await assert.rejects(api.unlessStopped(new Promise(() => {}), limit.signal), (e) => api.timedOut(e));

  // a finished promise takes its listener away
  const target = new AbortController();
  let added = 0;
  let removed = 0;
  const { addEventListener, removeEventListener } = target.signal;
  target.signal.addEventListener = (...a) => (added++, addEventListener.apply(target.signal, a));
  target.signal.removeEventListener = (...a) => (removed++, removeEventListener.apply(target.signal, a));
  await api.unlessStopped(Promise.resolve(1), target.signal);
  await sleep(0);
  assert.deepEqual([added, removed], [1, 1]);
});

test("engine retry matrix: one more try after a 502 or 503 only; never after a 500, a 504, a refusal, a time limit or a Stop", async () => {
  const fail = (status, code = null) => new ApiError(status ? `Request failed (${status}).` : "cut off", status, code);
  const cases = [
    { name: "502", err: fail(502), calls: 2 },
    { name: "503", err: fail(503), calls: 2 },
    { name: "500", err: fail(500), calls: 1 },
    { name: "504", err: fail(504), calls: 1 },
    { name: "400", err: fail(400), calls: 1 },
    { name: "401", err: fail(401), calls: 1 },
    { name: "403", err: fail(403, "no_access"), calls: 1 },
    { name: "409", err: fail(409), calls: 1 },
    { name: "413", err: fail(413), calls: 1 },
    { name: "429", err: fail(429), calls: 1 },
    { name: "timeout", err: new ApiError(api.TIMEOUT_MESSAGE, 0, "timeout"), calls: 1 },
    { name: "aborted", err: new ApiError(api.ABORTED_MESSAGE, 0, "aborted"), calls: 1 },
    { name: "network", err: new TypeError("Failed to fetch"), calls: 1 },
  ];
  for (const c of cases) {
    let calls = 0;
    const waits = [];
    const out = api.withEngineRetry(
      async () => {
        calls++;
        throw c.err;
      },
      async (ms) => void waits.push(ms),
    );
    await assert.rejects(out, (e) => e === c.err || (c.name === "504" && e.status === 504), c.name);
    assert.equal(calls, c.calls, `${c.name}: ${c.calls} call(s)`);
    assert.deepEqual(waits, c.calls === 2 ? [api.ENGINE_RETRY_WAIT_MS] : [], `${c.name}: the wait`);
    assert.equal(api.engineRetryable(c.err), c.calls === 2, c.name);
  }
  assert.equal(api.ENGINE_RETRY_WAIT_MS, 700);
});

test("engine retry: a cold start that answers on the retry is a success; a second failure is the caller's, 504 in words", async () => {
  let n = 0;
  const out = await api.withEngineRetry(async () => {
    if (n++ === 0) throw new ApiError("Request failed (502).", 502);
    return { ok: true };
  }, async () => undefined);
  assert.deepEqual(out, { ok: true });
  assert.equal(n, 2);

  // a 503 then a 504: still only two calls, and the 504 reads in plain words
  let m = 0;
  await assert.rejects(
    api.withEngineRetry(async () => {
      throw new ApiError(`Request failed (${m++ === 0 ? 503 : 504}).`, m === 1 ? 503 : 504);
    }, async () => undefined),
    (e) => e instanceof ApiError && e.status === 504 && e.message === api.ENGINE_TIMEOUT_TEXT,
  );
  assert.equal(m, 2, "never a loop");

  // two 503s: the second is returned as it is
  const busy = new ApiError("The activity log couldn't be written, so nothing was changed.", 503);
  let k = 0;
  await assert.rejects(api.withEngineRetry(async () => { k++; throw busy; }, async () => undefined), (e) => e === busy);
  assert.equal(k, 2);

  // a 504 alone: one call, plain words, the status and code kept
  const timeout = await api.withEngineRetry(async () => { throw new ApiError("Request failed (504).", 504); }, async () => assert.fail("no wait")).catch((e) => e);
  assert.deepEqual([timeout.status, timeout.code, timeout.message], [504, null, api.ENGINE_TIMEOUT_TEXT]);
  assert.match(api.ENGINE_TIMEOUT_TEXT, /ran out of time/);
  assert.doesNotMatch(api.ENGINE_TIMEOUT_TEXT, /504|Request failed/);
});

test("the wiring (source shape): one signal per call, the limits per wrapper, the retry and the Stop on the engine", () => {
  const src = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
  const request = /async function request<R>\([\s\S]*?\n\}/.exec(src)?.[0] ?? "";
  assert.match(request, /const opts = \{ \.\.\.callOpts, signal: requestSignal\(callOpts\) \};/);
  assert.match(request, /fetch\(path, requestInit\(method, token, body, opts\)\)/);
  assert.match(request, /if \(data === null && opts\.signal\.aborted\) throw opts\.signal\.reason;/, "a cut-off read is no answer, not null");
  assert.match(request, /throw abortedError\(e, opts\.signal\);/);
  const engine = /export async function engine<O extends T\.EngineOp>\([\s\S]*?\n\}/.exec(src)?.[0] ?? "";
  assert.match(engine, /await unlessStopped\(warmEngine\(\), opts\?\.signal\)/);
  assert.match(engine, /return await withEngineRetry\(\(\) => engineOnce\(op, body, opts\)\);/);
  // round 10 (F3): the final failure is reported (a 500, a 502, a 504 or the time limit) and still thrown to the caller
  assert.match(engine, /const failure = engineFailure\(e\);\s*if \(failure\) reportEngineFailure\(op, failure, opts\?\.reportTermId\);\s*throw e;/);
  assert.doesNotMatch(src, /e\.status < 500/, "the old any-5xx retry is gone");
  assert.match(src, /request\("POST", "\/api\/engine", snakeKeys\(\{ op, \.\.\.body \}\), withLimit\(opts, ENGINE_TIMEOUT_MS\)\)/);
  assert.match(src, /"\/api\/assistant\/ask",\s*body,\s*withLimit\(opts, ASK_TIMEOUT_MS\),/);
  assert.match(src, /`\$\{advisorTerm\(t\)\}\/ask`, auto \? \{ question, auto \} : \{ question \}, withLimit\(opts, ASK_TIMEOUT_MS\)\)/);
  assert.match(src, /"\/api\/files",\s*body,\s*\{ timeoutMs: UPLOAD_TIMEOUT_MS \},/);
  assert.match(src, /`\$\{term\(t\)\}\/datasets`,\s*body,\s*\{ timeoutMs: UPLOAD_TIMEOUT_MS \}/);
  assert.equal((src.match(/timeoutMs: UPLOAD_TIMEOUT_MS/g) ?? []).length, 2, "the two uploads only");
});

test("2026-11-09 (Logs review): Upload reports a Convert or Drive failure only when no server saw it; never a refusal, a route's answer, the engine's or a Stop", () => {
  const { ApiError: E, tabOwnFailure } = api;
  assert.equal(tabOwnFailure(new Error("The Master sheet has no header row.")), true, "the tab's own code");
  assert.equal(tabOwnFailure(new TypeError("Failed to fetch")), true, "no answer at all");
  for (const e of [
    new E("That workbook isn't one Convert reads.", 422),
    new E("Invalid term id.", 400),
    new E("Something went wrong (ref 1a2b3c4d).", 500),
    new E("The database was busy, so nothing was changed. Please try again.", 503),
    new E("Only an admin can do this.", 403),
    new E(api.ABORTED_MESSAGE, 0, "aborted"),
    new E(api.TIMEOUT_MESSAGE, 0, "timeout"),
    Object.assign(new Error("stop"), { name: "AbortError" }),
    null,
  ]) assert.equal(tabOwnFailure(e), false, String(e?.message ?? e));
  const page = readFileSync(new URL("../app/(app)/upload/page.tsx", import.meta.url), "utf8");
  assert.match(page, /if \(api\.tabOwnFailure\(e\)\) reportFailure\("upload", "convert_failed"\);/);
  assert.match(page, /if \(api\.tabOwnFailure\(e\) && !isDriveDeclined\(e\)\) reportFailure\("drive", "import_failed"\);/);
});

test("round 10 (F3): engineFailure reports a 500, a 502, a 504 and the time limit only; never a refusal, a 503 or a Stop", () => {
  const { ApiError: E, engineFailure } = api;
  // round 10 review: the engine's own crash (api/engine.py answers 500 with a ref and prints the frames only to the
  // platform's log; no route wrapper sees it), so the tab is the only one who can count it
  assert.deepEqual(engineFailure(new E("Something went wrong (ref 1a2b3c4d).", 500)), { status: 500, code: null });
  assert.deepEqual(engineFailure(new E("Request failed (502).", 502)), { status: 502, code: null });
  assert.deepEqual(engineFailure(new E(api.ENGINE_TIMEOUT_TEXT, 504)), { status: 504, code: null });
  assert.deepEqual(engineFailure(new E(api.TIMEOUT_MESSAGE, 0, "timeout")), { status: 0, code: "timeout" });
  for (const e of [
    new E(api.ABORTED_MESSAGE, 0, "aborted"),
    new E("The database was busy, so nothing was changed. Please try again.", 503),
    new E("Only an admin can do this.", 403),
    new E("Invalid term id.", 400),
    new Error("Failed to fetch"),
    null,
  ]) {
    assert.equal(engineFailure(e), null, String(e?.message ?? e));
  }
});
