// node --test src/lib/local-model.test.mjs — the model in the browser (issue #106): who gets offered it, what it
// downloads (pinned), and that no page pays for WebLLM's 6.8 MB until someone opts in.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import "./ts-resolve.mjs";

const L = await import("./local-model.ts");
const ROOT = fileURLToPath(new URL("../..", import.meta.url)); // 2026-10-31: .pathname is "/C:/..." on Windows

test("supportOf: Chrome on a computer with WebGPU and 16-bit shaders; anything else says why", () => {
  const ok = { brands: ["Chromium", "Google Chrome", "Not=A?Brand"], mobile: false, gpu: true, f16: true };
  assert.deepEqual(L.supportOf(ok), { ok: true });
  for (const [what, info] of [
    ["Safari / Firefox (no client hints)", { ...ok, brands: [] }],
    ["Edge", { ...ok, brands: ["Chromium", "Microsoft Edge"] }],
    ["a phone", { ...ok, mobile: true }],
    ["no WebGPU", { ...ok, gpu: false }],
    ["no 16-bit shaders", { ...ok, f16: false }],
  ]) {
    const r = L.supportOf(info);
    assert.equal(r.ok, false, what);
    assert.ok(r.why.length > 10, what);
  }
});

test("every model is pinned: weights at a commit, the library at a commit with SRI hashes, an 8K window", () => {
  assert.ok(L.LOCAL_MODELS.length >= 1);
  for (const m of L.LOCAL_MODELS) {
    assert.match(m.record.model, /^https:\/\/huggingface\.co\/mlc-ai\/[\w.-]+\/resolve\/[0-9a-f]{40}\/$/, m.id);
    assert.match(m.record.model_lib, /^https:\/\/raw\.githubusercontent\.com\/mlc-ai\/binary-mlc-llm-libs\/[0-9a-f]{40}\/web-llm-models\/v0_2_86\/base\/[\w.-]+-webgpu\.wasm$/, m.id);
    const sri = /^sha(256|384|512)-[A-Za-z0-9+/]+=*$/;
    assert.match(m.record.integrity.config, sri, m.id);
    assert.match(m.record.integrity.model_lib, sri, m.id);
    assert.ok(Object.keys(m.record.integrity.tokenizer).includes("tokenizer.json"), m.id);
    for (const h of Object.values(m.record.integrity.tokenizer)) assert.match(h, sri, m.id);
    assert.equal(m.record.integrity.onFailure, "error", m.id);
    assert.equal(m.record.overrides.context_window_size, L.LOCAL_CONTEXT, m.id);
    assert.equal(m.record.model_id, m.id);
  }
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.dependencies["@mlc-ai/web-llm"], "0.2.86", "the library files are the ones built for this exact version");
});

test("WebLLM is loaded only with import(): only local-model.ts names it, and local-model.ts is only ever imported dynamically or for types", () => {
  const files = [];
  const walk = (dir) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(f) && !/\.test\./.test(f)) files.push(p);
    }
  };
  walk(join(ROOT, "src"));
  for (const p of files) {
    const text = readFileSync(p, "utf8");
    const rel = relative(ROOT, p).replaceAll("\\", "/");
    if (rel !== "src/lib/local-model.ts") assert.ok(!text.includes("@mlc-ai/web-llm"), `${rel} names @mlc-ai/web-llm`);
    else for (const line of text.split("\n").filter((l) => l.includes("@mlc-ai/web-llm") && /^\s*import\b/.test(l))) assert.match(line, /^import type /, line);
    for (const line of text.split("\n").filter((l) => /from\s+["']@\/lib\/local-model["']|from\s+["']\.\/local-model["']/.test(l))) {
      assert.match(line, /^import type /, `${rel}: ${line.trim()} (use import("@/lib/local-model"))`);
    }
  }
});

test("shouldPrefetch (2026-10-30): the background download starts only when every condition holds", () => {
  const ok = { supported: true, serverAllows: true, apiTrouble: true, autoOn: true, saveData: false, freeBytes: 5e9, downloaded: false, visible: true, askOpen: false, lostRecently: false };
  assert.equal(L.shouldPrefetch(ok), true);
  // 2026-10-31 (owner's final decision): with Ask's own model working (no trouble), nothing downloads by itself
  for (const [k, v] of [["supported", false], ["serverAllows", false], ["apiTrouble", false], ["autoOn", false], ["saveData", true], ["freeBytes", null], ["freeBytes", 1e9], ["downloaded", true], ["visible", false], ["askOpen", true], ["lostRecently", true]]) {
    assert.equal(L.shouldPrefetch({ ...ok, [k]: v }), false, `${k}=${v}`);
  }
});

test("review of PR 2: Ask's sentence says the backup 'downloads in the background' only when this computer would start it", () => {
  const ok = { elsewhere: false, autoOn: true, saveData: false, freeBytes: 5e9, lostRecently: false };
  assert.deepEqual(L.backupStateOf(ok), { kind: "waiting" });
  assert.deepEqual(L.backupStateOf({ ...ok, elsewhere: true }), { kind: "downloading", fraction: null });
  for (const [k, v] of [["autoOn", false], ["saveData", true], ["freeBytes", null], ["freeBytes", 1e9], ["lostRecently", true]]) {
    assert.deepEqual(L.backupStateOf({ ...ok, [k]: v }), { kind: "off" }, `${k}=${v}`);
  }
  // the AskBox: "ready" offers the backup on the next question; after it failed in this drawer, it is said as failed
  const box = readFileSync(join(ROOT, "src/components/AskBox.tsx"), "utf8");
  assert.match(box, /if \(state\.kind === "ready"\) \{\s+if \(backupFailed\.current\) state = \{ kind: "error" \};\s+else setLocalId\(lm\.chosenModel\(\) \?\? lm\.LOCAL_MODELS\[0\]\.id\);/);
  assert.match(box, /setLocalId\(null\);[^\n]*\n\s+backupFailed\.current = true;/);
});

test("2026-10-31: a failure of Ask's own model is remembered for a week; the top bar and the route wire it up", async () => {
  const store = new Map();
  const saved = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  try {
    const now = Date.parse("2026-10-31T12:00:00Z");
    assert.equal(L.apiTroubleRecently(now), false, "no failure yet");
    L.noteApiTrouble(now);
    assert.equal(L.apiTroubleRecently(now + 6 * 24 * 3600_000), true, "within the week");
    assert.equal(L.apiTroubleRecently(now + 8 * 24 * 3600_000), false, "after a week, the API is trusted again");
  } finally {
    globalThis.localStorage = saved;
  }
  const { readFileSync } = await import("node:fs");
  const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const bar = src("../components/BackupModel.tsx");
  assert.match(bar, /apiTrouble: !!status && \(!status\.enabled \|\| m\.apiTroubleRecently\(\)\)/, "off, or failed lately");
  assert.match(bar, /window\.addEventListener\("ask-api-trouble", again\)/, "a failure in this tab is acted on at once");
  assert.match(src("../components/AskBox.tsx"), /if \(res\.modelTrouble\) void import\("@\/lib\/local-model"\)\.then\(\(m\) => m\.noteApiTrouble\(\)\);/);
  const route = src("../app/api/assistant/ask/route.ts");
  // 2026-11-09: both model calls' catches go through takeOver, which flags a real failure, never a used-up budget or a Stop
  assert.equal(route.match(/modelTrouble = !isAskLocalError\(e\) && !isAskBudgetError\(e\) && !req\.signal\.aborted;/g)?.length, 1);
  assert.equal(route.match(/const e = await takeOver\(thrown\);/g)?.length, 2, "both model calls flag a real failure, never a used-up budget");
});

test("the backup model is not a chat of its own: one answer per question, no model panel in the drawer", async () => {
  const box = readFileSync(join(ROOT, "src/components/AskBox.tsx"), "utf8");
  assert.doesNotMatch(box, /add\(\{ role: "ask", text: "The model in this browser/, "no second turn for the backup model");
  assert.doesNotMatch(box, /<LocalModelPanel/);
  assert.match(box, /setTurns\(\(all\) => \(all\.at\(-1\)\?\.id === first \?/, "the checked answer takes the fallback's place");
  // the same source lines as Ask's own model (ask-source.ts, which the box draws): a plan checked against the schedule,
  // and (review of PR 170) the model's own words, which nothing checked
  const { ASK_SOURCE_LABEL } = await import("./ask-source.ts");
  assert.equal(ASK_SOURCE_LABEL.local, ASK_SOURCE_LABEL.model, "the same source line as Ask's own model");
  assert.equal(ASK_SOURCE_LABEL.local_words, ASK_SOURCE_LABEL.model_words, "and the same for its words");
  assert.match(box, /\{ASK_SOURCE_LABEL\[t\.source\]\}/, "the box draws the shared lines");
  const settings = readFileSync(join(ROOT, "src/app/(app)/settings/page.tsx"), "utf8");
  assert.match(settings, /<div id="backup-model" className="stack">\s+<BackupModelCard \/>/, "Settings has the card for every staff member");
});

// ---------- the lifecycle (round 2, 2026-10-31): load / unload / remove / prefetch / answer against a fake WebLLM and a
// fake Web Locks manager that behaves like the spec (one manager per origin, so shared by "tabs"; exclusive, FIFO, granted
// asynchronously; `signal` aborts a pending request; `ifAvailable` gets null when held or queued). No GPU, no network.
// Each "tab" is a fresh copy of the module (module state is per page; locks and localStorage are per origin).
const SEAM = 'const lib = () => import("@mlc-ai/web-llm");';
const SRC = readFileSync(join(ROOT, "src/lib/local-model.ts"), "utf8");
assert.ok(SRC.includes(SEAM), "local-model.ts still imports WebLLM through `lib`, the seam these tests replace");
// 2026-11-09: its one module import (the backup's limits and the sentence's states, shared with the server) by its full
// URL, since a data: module has no folder to resolve "./" against
const DEP = 'from "./ask-backup-text";';
assert.ok(SRC.includes(DEP), "local-model.ts imports ask-backup-text.ts");
const JS = stripTypeScriptTypes(SRC.replace(SEAM, "const lib = () => globalThis.__fakeLib();").replace(DEP, `from ${JSON.stringify(new URL("./ask-backup-text.ts", import.meta.url).href)};`));
const ID = L.LOCAL_MODELS[0].id;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const abortErr = () => new DOMException("aborted", "AbortError");
const OFFER = { system: "s", prompt: "p", promptHash: "h", schema: {}, inputTokens: 10 };

let W; // the world: engines, cache, counters
class FakeEngine {
  constructor() {
    W.created++;
    this.onGpu = false;
    this.reloading = null;
    W.engines.push(this);
    this.chat = {
      completions: {
        create: async () => {
          if (!this.onGpu) throw Object.assign(new Error("Model not loaded before trying to complete ChatCompletionRequest."), { name: "ModelNotLoadedError" });
          return { choices: [{ message: { content: '{"answer":"ok"}' } }] };
        },
      },
    };
  }
  reload(id) {
    W.reloadCalls++;
    W.active++;
    W.peakReloads = Math.max(W.peakReloads, W.active);
    return new Promise((res, rej) => {
      this.reloading = {
        ok: () => {
          W.active--;
          this.reloading = null;
          if (W.failReload === "lost") return rej(Object.assign(new Error("The WebGPU device was lost while loading the model."), { name: "DeviceLostError" }));
          if (W.failReload) return rej(new Error("reload failed (fake)"));
          W.cache.add(id); // the download filled the cache
          this.onGpu = true;
          W.peakOnGpu = Math.max(W.peakOnGpu, onGpu());
          res();
        },
        no: (e) => {
          W.active--;
          this.reloading = null;
          rej(e);
        },
      };
      if (W.autoMs != null) setTimeout(() => this.reloading?.ok(), W.autoMs);
    });
  }
  async unload() {
    W.unloads++;
    this.onGpu = false;
    // WebLLM's unload aborts only the downloads; past them (the GPU step) the reload runs on and loads anyway
    if (!W.gpuPhase) this.reloading?.no(new Error("Engine.unload() is called."));
  }
  interruptGenerate() {}
  /** WebLLM 0.2.86 on device.lost calls its own unload() (engine.ts reload's device.lost handler). The model is off
   *  the GPU from the loss itself, however long that unload then takes (2026-11-22: a slow unload in this fake used to
   *  leave it answering after the loss). */
  loseDevice() {
    this.onGpu = false;
    void this.unload();
  }
}
globalThis.__fakeLib = async () => {
  const n = ++W.imports;
  if (W.importMs) await sleep(W.importMs); // a first-time chunk fetch
  // a test holds the import with this number (1 for the first) until it calls W.releaseImport
  if (n === W.holdImport) await new Promise((r) => (W.releaseImport = r));
  if (W.failImport) throw new TypeError("Failed to fetch dynamically imported module (fake)");
  return {
    MLCEngine: FakeEngine,
    hasModelInCache: async (id) => W.cache.has(id),
    deleteModelAllInfoInCache: async (id) => void W.cache.delete(id),
  };
};
class Locks {
  constructor() {
    this.s = new Map();
  }
  st(name) {
    if (!this.s.has(name)) this.s.set(name, { held: null, queue: [], freed: 0 });
    return this.s.get(name);
  }
  request(name, opts, cb) {
    const st = this.st(name);
    return new Promise((resolve, reject) => {
      if (opts.signal?.aborted) return reject(opts.signal.reason ?? abortErr());
      if (opts.ifAvailable && (st.held || st.queue.length)) {
        Promise.resolve().then(() => cb(null)).then(resolve, reject);
        return;
      }
      const entry = { cb, resolve, reject };
      opts.signal?.addEventListener(
        "abort",
        () => {
          const i = st.queue.indexOf(entry);
          if (i >= 0) {
            st.queue.splice(i, 1);
            reject(opts.signal.reason ?? abortErr());
          }
        },
        { once: true },
      );
      st.queue.push(entry);
      this.pump(name);
    });
  }
  pump(name) {
    const st = this.st(name);
    if (st.held || !st.queue.length) return;
    const e = st.queue.shift();
    st.held = e;
    setTimeout(() => {
      const free = () => {
        st.held = null;
        st.freed++;
        this.pump(name);
      };
      Promise.resolve()
        .then(() => {
          this.onGrant?.(name); // round 9: a test counts what the holder does in the grant's own turn (reloadsOnGrant)
          return e.cb({ name, mode: "exclusive" });
        })
        .then(
          (v) => (free(), e.resolve(v)),
          (err) => (free(), e.reject(err)),
        );
    }, 0);
  }
  held(name) {
    return !!this.st(name).held;
  }
  waiting(name) {
    return this.st(name).queue.length;
  }
  /** How many times the lock was let go so far (whoever held it). */
  freed(name) {
    return this.st(name).freed;
  }
}
/** A lock that grants synchronously and never queues (the audit's own fake). */
class SyncLocks {
  constructor() {
    this.h = false;
  }
  request(_n, _o, cb) {
    this.h = true;
    return Promise.resolve(cb({})).finally(() => (this.h = false));
  }
  held() {
    return this.h;
  }
  waiting() {
    return 0;
  }
}
let locks;
let tabs = 0;
let store;
function world({ lockKind = "spec", autoMs = null } = {}) {
  W = {
    created: 0,
    engines: [],
    active: 0,
    peakReloads: 0,
    peakOnGpu: 0,
    unloads: 0,
    cache: new Set(),
    failImport: false,
    failReload: false,
    autoMs,
    importMs: 0,
    imports: 0,
    holdImport: 0,
    releaseImport: null,
    gpuPhase: false,
    reloadCalls: 0,
  };
  locks = lockKind === "spec" ? new Locks() : new SyncLocks();
  store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => void store.set(k, String(v)),
    removeItem: (k) => void store.delete(k),
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { locks, storage: { persist: async () => true, persisted: async () => true, estimate: async () => ({ quota: 1e10, usage: 0 }) } },
  });
}
const tab = () => import("data:text/javascript;base64," + Buffer.from(`${JS}\n// tab ${++tabs}\n`).toString("base64"));
/** A promise's state after `ms`, without consuming it. */
async function state(p, ms = 40) {
  let s = "pending";
  p.then(
    () => (s = "resolved"),
    (e) => (s = `rejected:${e?.name}`),
  );
  await sleep(ms);
  return s;
}
const openGates = () => W.engines.forEach((e) => e.reloading?.ok());
const onGpu = () => W.engines.filter((e) => e.onGpu).length;
const gpuLock = () => locks.held("ask-model-gpu");
/** How long a wait below may take: a few steps of the fake WebLLM, each slowed (an 80 ms import, 30 ms on each side of
 *  an unload, a 30 ms lock grant or cache read), on a busy machine, take well under it; a GPU lock freed a second late
 *  does not (2026-11-22, review of #170: 5 s let that pass). */
const SOON_MS = 500;
/** How long the engine's unload may take, the one step of the fake WebLLM before the GPU lock is let go (slowed to
 *  80 ms, with four CPU loops busy, it took at most 94 ms in 1,320 whole-file runs of round 6 under every slowed fake
 *  of round 5). The lock itself is looked at once that unload has returned (unloadsOf, below): round 7, a lock let go
 *  10 to 110 ms after it passed a wait of FREED_MS counted from the loss. Round 8: or counted in the turn that unload
 *  returned (freedOnUnload, below). */
const FREED_MS = 120;
/** How long a load may take to reach its reload gate once the lock it needs is free: WebLLM's import and the lock's
 *  grant (slowed to 80 ms, or 30 ms each, with four CPU loops busy, at most 108 ms in those runs), and no more: a lock
 *  the load before it freed 300 ms late does not fit (round 6: under SOON_MS it did). */
const GATE_MS = 200;
/** Waits for a state the next step needs, looked at every 2 ms, in place of a sleep that hopes it was long enough
 *  (2026-11-22: a slow import or unload in the fake WebLLM made those sleeps too short). It fails, naming what it
 *  waited for, when the state has not come within `ms`. */
async function until(check, what, ms = SOON_MS) {
  for (const end = Date.now() + ms; !check(); await sleep(2)) if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
}
/** How a promise settles, "resolved" or "rejected:<name>", waited for like until() (state() reads it after a fixed
 *  sleep instead). */
async function outcome(p, what, ms = SOON_MS) {
  let s = "pending";
  p.then(
    () => (s = "resolved"),
    (e) => (s = `rejected:${e?.name}`),
  );
  await until(() => s !== "pending", what, ms);
  return s;
}
/** A load has reached its download step: its engine is built, holds the GPU lock and waits at its reload gate. */
const atReloadGate = () => until(() => W.engines.some((e) => e.reloading), "a load to reach its reload gate");
/** The import a test holds (W.holdImport) has been reached and waits for W.releaseImport(). */
const atHeldImport = () => until(() => W.releaseImport, `import ${W.holdImport} to be reached`);
/** Nothing on the GPU and the GPU lock free (an unload frees the lock once the engine's unload has returned). */
const freed = () => onGpu() === 0 && !gpuLock();
/** Every call of `e.unload` from now on, as the promise it returned: WebLLM's own (a lost device calls it) and this tab's
 *  (local-model.ts wraps it). Round 7: the lock is let go in the same turn as the engine's unload returns, so a test
 *  waits for these (as long as the fake's unload takes, within FREED_MS), then looks at the lock at once. That look
 *  reads no clock, so a busy machine can't fail it, but it comes a poll of until() after the unload returned, so a lock
 *  let go 1 to 5 ms late could pass it (round 8: releaseSoon's test at be13ce6 passed one let go 5 ms late in 12 of 20
 *  runs). The tests that look also count the lock's let-gos in the unload's own turn (freedOnUnload, below). */
function unloadsOf(e) {
  const calls = [];
  const unload = e.unload;
  e.unload = function () {
    const p = unload.call(this);
    calls.push(p);
    return p;
  };
  return calls;
}
/** The rest of this turn of the event loop: every promise step queued now, and none of the timers due later. */
const nextTurn = () => new Promise((r) => setImmediate(r));
/** Every call of `e.unload` from now on, as a promise of how many times the GPU lock had been let go (Locks.freed) at
 *  the end of the turn in which that unload returned (round 8). drop() lets go of the lock in the promise steps right
 *  after the unload returns, so a lock let go on time is counted, and one let go even 1 ms later (a timer away) is not,
 *  however busy the machine: no clock is read. A count, not a look at the lock: a load queued behind the unload can
 *  ask for the lock in that same turn and hold it at its end. */
function freedOnUnload(e) {
  const counts = [];
  const unload = e.unload;
  e.unload = function () {
    const p = unload.call(this);
    counts.push(p.then(nextTurn, nextTurn).then(() => locks.freed("ask-model-gpu")));
    return p;
  };
  return counts;
}
/** Round 9 (review of round 8): every grant of the GPU lock from now on, as a promise of how many engine reloads started
 *  in the turn of the event loop in which the lock manager called the holder back. acquireGpu resolves in the promise
 *  steps right after that call, and run() calls the engine's reload in the next, so a load granted the lock on time has
 *  started its reload by the end of that turn, and one handed the grant even 1 ms later (a timer away) has started
 *  none, however busy the machine: no clock is read (round 8's review: a grant 25 to 150 ms late passed every wait of
 *  GATE_MS). */
function reloadsOnGrant() {
  const counts = [];
  locks.onGrant = (name) => {
    if (name !== "ask-model-gpu") return;
    const before = W.reloadCalls;
    counts.push(new Promise((r) => setImmediate(() => r(W.reloadCalls - before))));
  };
  return counts;
}
/** A promise's value, waited for like outcome(): it fails, naming what it waited for, unless it resolved within `ms`. */
async function valueOf(p, what, ms = SOON_MS) {
  assert.equal(await outcome(p, what, ms), "resolved", what);
  return p;
}
const quiet = (p) => p.catch(() => undefined);
/** A promise read later with state(): a rejection before then is not an unhandled one. */
const track = (p) => (p.catch(() => undefined), p);
/** After every scenario: the GPU lock is held exactly while an engine is on the GPU. */
const settled = (what = "") => assert.equal(gpuLock(), onGpu() > 0, `${what} GPU lock held=${gpuLock()} with ${onGpu()} engine(s) on the GPU`);

test("lifecycle: two load() calls at once (spec locks, and a lock that grants synchronously) build ONE engine, both resolve", async () => {
  for (const lockKind of ["spec", "sync"]) {
    world({ lockKind, autoMs: 10 });
    const T = await tab();
    const a = T.load(ID, () => {});
    const b = T.load(ID, () => {});
    assert.deepEqual([await outcome(a, `${lockKind}: the first load`), await state(b, 0)], ["resolved", "resolved"], lockKind);
    assert.equal(W.created, 1, lockKind);
    assert.equal(W.peakReloads, 1, lockKind);
    assert.equal(onGpu(), 1, lockKind);
    assert.equal(locks.waiting("ask-model-gpu"), 0, `${lockKind}: the second caller joined, never queued on its own tab's lock`);
    assert.equal(await state(T.answer(OFFER), 10), "resolved", lockKind);
    await T.unload();
    assert.equal(onGpu(), 0, `${lockKind}: no orphan`);
    settled(lockKind);
  }
});

test("lifecycle: background prefetch + Ask + Settings' Download now at once in one tab: one engine, and Ask keeps it loaded", async () => {
  world({ autoMs: 10 });
  W.importMs = 10;
  W.holdImport = 2; // the prefetch checks the files (import 1), then its load imports WebLLM (import 2): held there
  const T = await tab();
  const bg = T.prefetch(() => {});
  await atHeldImport(); // 2026-11-22: the prefetch's load is in its import step, waited for (a fixed 15 ms landed elsewhere)
  const ask = T.load(ID, () => {});
  let manual;
  const dl = T.prefetch(() => {}, undefined, { manual: true }).then((v) => (manual = v));
  W.releaseImport();
  assert.equal(await outcome(bg, "the background download"), "resolved");
  assert.equal(await state(ask, 0), "resolved");
  await dl;
  assert.equal(manual, true, "this tab's own download is joined, not reported as another tab's");
  assert.equal(W.created, 1);
  assert.equal(W.peakReloads, 1);
  assert.equal(onGpu(), 1, "Ask joined the background load, so the download left the model loaded");
  assert.equal(await state(T.answer(OFFER), 10), "resolved");
  assert.equal(T.chosenModel(), ID);
  settled();
  await T.unload();
  settled();
});

test("lifecycle: a prefetch on its own checks the model, then frees the GPU and its lock, and keeps the files and the choice", async () => {
  world({ autoMs: 10 });
  const T = await tab();
  assert.equal(await T.prefetch(() => {}), true);
  assert.equal(W.created, 1);
  assert.equal(onGpu(), 0);
  assert.equal(gpuLock(), false);
  assert.ok(W.cache.has(ID));
  assert.equal(T.chosenModel(), ID);
  assert.equal(await T.isDownloaded(ID), true);
});

test("lifecycle: Stop ends only its own wait while another caller still waits; the last caller's Stop stops the load", async () => {
  world();
  const T = await tab();
  const stopA = new AbortController();
  const a = T.load(ID, () => {}, stopA.signal); // started the load
  await atReloadGate(); // the load is downloading, however long WebLLM's import took (a fixed 20 ms could end before it)
  const b = T.load(ID, () => {}, new AbortController().signal);
  stopA.abort(); // the first caller stops; the second still waits
  assert.equal(await state(a, 10), "rejected:AbortError");
  assert.notEqual(W.engines[0].reloading, null, "the shared load goes on");
  openGates();
  assert.equal(await state(b, 10), "resolved");
  assert.equal(onGpu(), 1);
  settled();
  await T.unload();

  world();
  const U = await tab();
  const stop = new AbortController();
  const c = U.load(ID, () => {}, stop.signal);
  await atReloadGate(); // Stop lands in the download step, the step this case is about
  stop.abort(); // the only caller
  assert.equal(await state(c, 10), "rejected:AbortError");
  // the caller's wait ends at once; the stopped load then unloads its engine and frees the GPU lock, which takes as
  // long as the engine's unload does (a fixed 10 ms was too short for a slow one), and no more: SOON_MS fails a lock
  // freed a second late
  await until(() => !gpuLock(), "the stopped load to free the GPU lock", SOON_MS);
  assert.equal(onGpu(), 0);
  settled();
});

test("lifecycle: a Stop after the load finished never frees the loaded engine's GPU lock, so another tab can't load a second copy", async () => {
  world({ autoMs: 5 });
  const A = await tab();
  const stop = new AbortController();
  await Promise.all([A.load(ID, () => {}), A.load(ID, () => {}, stop.signal)]);
  stop.abort();
  await sleep(10);
  assert.equal(gpuLock(), true);
  const B = await tab();
  const c = B.load(ID, () => {});
  // 2026-11-22: tab B's load is waiting for the lock before the pending check (a slow import had not asked for it yet)
  await until(() => locks.waiting("ask-model-gpu") === 1, "tab B's load to wait for tab A's GPU lock");
  assert.equal(await state(c, 40), "pending", "tab B waits for tab A's lock");
  assert.equal(onGpu(), 1);
  await A.unload();
  assert.equal(await outcome(c, "tab B's load once A lets go"), "resolved", "and loads once A lets go");
  assert.equal(W.peakOnGpu, 1, "never two copies on the GPU");
  settled();
  await B.unload();
  settled();
});

test("lifecycle: remove() at every step of a load (import, lock wait, download, GPU step): nothing loaded, no files, no choice", async () => {
  // 2026-11-22: each step is waited for (a fixed sleep landed elsewhere when an import or unload of the fake was slow)
  const phases = {
    import: async () => {
      W.holdImport = 1; // the load's import of WebLLM, held until remove() has been called
      const T = await tab();
      const a = track(T.load(ID, () => {}));
      await atHeldImport();
      setTimeout(() => W.releaseImport(), 0); // runs after remove() is called below
      return { T, a };
    },
    "lock wait": async () => {
      W.autoMs = 5;
      const other = await tab();
      await other.load(ID, () => {}); // another tab holds the GPU
      W.autoMs = null;
      const T = await tab();
      const a = track(T.load(ID, () => {}));
      await until(() => locks.waiting("ask-model-gpu") === 1, "the load to wait for the other tab's GPU lock");
      return { T, a, other };
    },
    download: async () => {
      const T = await tab();
      const a = track(T.load(ID, () => {}));
      await atReloadGate();
      return { T, a };
    },
    "GPU step": async () => {
      W.gpuPhase = true; // WebLLM's unload can't stop it: the reload finishes, then this tab unloads what it built
      const T = await tab();
      const a = track(T.load(ID, () => {}));
      await atReloadGate();
      setTimeout(openGates, 20); // the GPU step ends while remove() waits for it
      return { T, a };
    },
  };
  for (const [phase, start] of Object.entries(phases)) {
    world();
    const { T, a, other } = await start();
    await T.remove(ID);
    assert.equal(await state(a, 10), "rejected:AbortError", phase);
    if (other) {
      assert.equal(W.engines[0].onGpu, true, `${phase}: the other tab's engine stays`);
      assert.equal(W.engines.slice(1).some((e) => e.onGpu), false, phase);
      assert.equal(locks.waiting("ask-model-gpu"), 0, `${phase}: the lock wait was given up`);
      await other.unload();
    }
    assert.equal(onGpu(), 0, phase);
    assert.equal(W.cache.has(ID), false, phase);
    assert.equal(T.chosenModel(), null, phase);
    await sleep(30);
    assert.equal(T.chosenModel(), null, `${phase}: no late load writes the choice back`);
    assert.equal(W.cache.has(ID), false, `${phase}: nor refills the cache`);
    settled(phase);
  }
});

test("lifecycle: Settings' switch off in the same tab stops the top bar's download at any step, and keeps nothing", async () => {
  // 2026-11-22: each step is waited for, not slept into (a fixed 15 or 40 ms landed elsewhere when an import or unload of
  // the fake was slow). The download checks the files (import 1), then its load imports WebLLM (import 2)
  const steps = {
    "before the lock": async () => {},
    "checking the files": () => atHeldImport(),
    "importing WebLLM": () => atHeldImport(),
    downloading: () => atReloadGate(),
  };
  const held = { "checking the files": 1, "importing WebLLM": 2 };
  for (const [step, reach] of Object.entries(steps)) {
    world();
    W.importMs = 10;
    W.holdImport = held[step] ?? 0;
    const T = await tab();
    const bg = track(T.prefetch(() => {}));
    await reach();
    // 2026-10-31: the gates open while the switch-off waits (it asks the load to stop at once, then waits for it); on a
    // busy machine the load could already be parked at a gate, and opening them only after the switch-off returned
    // left each waiting on the other (the suite's intermittent hang). Real loads have no gates. A held import is let go
    // the same way.
    const off = T.setAutoDownload(false);
    setTimeout(openGates, 0);
    setTimeout(() => W.releaseImport?.(), 0);
    await off;
    const s = await outcome(bg, `${step}: the download to end`);
    assert.ok(s === "rejected:AbortError" || s === "resolved", `${step}: ${s}`);
    if (s === "resolved") assert.equal(await bg, false, `${step}`);
    assert.equal(W.created <= 1, true, `${step}`);
    assert.equal(onGpu(), 0, `${step}`);
    assert.equal(W.cache.has(ID), false, `${step}`);
    assert.equal(T.chosenModel(), null, `${step}`);
    assert.equal(T.autoDownloadOn(), false, `${step}`);
    assert.equal(store.has("askLocalModelLost"), false, `${step}: a switch-off is not a GPU failure`);
    settled(`${step}`);
  }
});

test("lifecycle: WebLLM failing to download: isDownloaded answers false, load rejects, nothing held; it works once WebLLM loads", async () => {
  world({ autoMs: 5 });
  W.failImport = true;
  const T = await tab();
  assert.equal(await T.isDownloaded(ID), false);
  // waited for, not read after 10 ms: a slow import fails later
  assert.equal(await outcome(T.load(ID, () => {}), "the load to fail"), "rejected:TypeError");
  assert.equal(await outcome(T.remove(ID), "remove() to end"), "resolved");
  settled();
  W.failImport = false;
  await T.load(ID, () => {});
  assert.equal(onGpu(), 1);
  settled();
  await T.unload();
});

test("lifecycle: a failed reload (and DeviceLostError) rejects, unloads, frees the lock; the background download notes the GPU failure", async () => {
  for (const fail of [true, "lost"]) {
    world({ autoMs: 5 });
    W.failReload = fail;
    const T = await tab();
    // 2026-10-31: 200 ms, not 30: Windows timers tick every ~15.6 ms, so the 5 ms auto-load plus the failure missed 30.
    // 2026-11-22: waited for (a slow lock, cache read, import and unload of the fake add up past 200 ms)
    assert.equal(await outcome(T.prefetch(() => {}), `${fail}: the download to fail`), fail === "lost" ? "rejected:DeviceLostError" : "rejected:Error");
    assert.equal(onGpu(), 0);
    assert.equal(W.unloads >= 1, true);
    assert.ok(store.has("askLocalModelLost"), "not tried again in the background for a day");
    settled(String(fail));
  }
});

test("lifecycle: a joined load that fails by itself: its two waiters retry with one more engine, not two", async () => {
  world();
  const T = await tab();
  const a = T.load(ID, () => {});
  await atReloadGate(); // 2026-11-22: waited for (after a fixed 20 ms a slow import had built no engine, so the gate was never opened)
  const lets = locks.freed("ask-model-gpu"); // the load holds the GPU lock now
  const b = T.load(ID, () => {});
  const c = T.load(ID, () => {});
  W.failReload = true;
  openGates();
  // 200 ms, as before (2026-10-31: for Windows timers): the failure, the slowest unload and the lock's release fit in it
  assert.equal(await outcome(a, "the load to fail", 200), "rejected:Error", "the caller that started it gets the failure");
  W.failReload = false;
  // the failed load unloaded its engine and let go of its lock before it rejected (round 7: looked at, not only waited
  // for through the retry's gate): the lock was let go once, and the retry holds it now or asks for it
  assert.equal(locks.freed("ask-model-gpu"), lets + 1, "the failed load let go of its GPU lock before it rejected");
  // the retry imports WebLLM and is granted the lock, and no more (round 6: SOON_MS let the failed load free its lock
  // 300 or 450 ms late)
  await until(() => W.engines[1]?.reloading, "the retry to reach its reload gate", GATE_MS);
  openGates();
  assert.deepEqual([await outcome(b, "the retry to load", 20), await state(c, 0)], ["resolved", "resolved"]);
  assert.equal(W.created, 2);
  assert.equal(W.peakReloads, 1);
  settled();
  await T.unload();
  settled();
});

test("lifecycle: the GPU lost after loading: answer() unloads, frees the lock, loads once more and answers; a second loss leaves nothing", async () => {
  world({ autoMs: 5 });
  const T = await tab();
  await T.load(ID, () => {});
  W.engines[0].loseDevice();
  // waited for, not read after 30 ms: the unload and the second load take as long as the fake's steps do
  assert.equal(await outcome(T.answer(OFFER), "the answer after the loss"), "resolved");
  assert.equal(W.created, 2, "loaded once more");
  assert.equal(onGpu(), 1);
  settled();
  // lost again, and the GPU can't take the model back: Ask's own answer stands
  W.engines[1].loseDevice();
  W.failReload = "lost";
  assert.equal(await outcome(T.answer(OFFER), "the answer after the second loss"), "rejected:DeviceLostError");
  assert.equal(onGpu(), 0);
  settled();
  W.failReload = false;
  await T.load(ID, () => {}); // the next question loads it afresh
  assert.equal(await state(T.answer(OFFER), 10), "resolved");
  await T.unload();
  settled();
});

test("lifecycle (round 8): the GPU lost under an answer before WebLLM's own unload ran: answer() unloads the engine, lets go of the lock as that unload returns, loads once more and answers", async () => {
  world({ autoMs: 5 });
  const T = await tab();
  await T.load(ID, () => {});
  W.autoMs = null; // the load once more waits at its reload gate, opened below
  const e = W.engines[0];
  // the generation fails first; WebLLM's own unload (its device.lost handler) has not run, so the engine is still held
  // and answer()'s own catch unloads it (the test above loses the device first: its wrapper of unload does it there)
  e.chat.completions.create = async () => {
    throw Object.assign(new Error("The WebGPU device was lost while generating."), { name: "DeviceLostError" });
  };
  const lets = locks.freed("ask-model-gpu"); // the loaded engine holds the GPU lock
  const freedAt = freedOnUnload(e);
  const a = track(T.answer(OFFER));
  await until(() => freedAt.length > 0, "answer() to unload the lost engine");
  assert.equal(freedAt.length, 1, "one unload: answer()'s own");
  assert.equal(await valueOf(freedAt[0], "the lost engine's unload to return", FREED_MS), lets + 1, "answer() let go of the GPU lock as the engine's unload returned");
  assert.equal(onGpu(), 0);
  // the load once more: WebLLM's import and the lock's grant bring it to its reload gate, and no more
  await until(() => W.engines[1]?.reloading, "the load once more to reach its reload gate", GATE_MS);
  openGates();
  assert.equal(await outcome(a, "the answer on the engine loaded once more", 20), "resolved");
  assert.equal(W.created, 2, "loaded once more");
  assert.equal(onGpu(), 1);
  settled();
  e.loseDevice(); // WebLLM's own unload of the lost engine, late: the engine loaded since stays
  await nextTurn();
  assert.equal(onGpu(), 1);
  settled();
  await T.unload();
  settled();
});

test("lifecycle (review 2026-10-31): Settings' switch off while an answer generates: the answer fails, and nothing is loaded back", async () => {
  world({ autoMs: 5 });
  const T = await tab();
  await T.load(ID, () => {});
  const e = W.engines[0];
  // WebLLM's completion, unloaded under it, ends in ModelNotLoadedError: the same error as a lost GPU
  let fail;
  e.chat.completions.create = () => new Promise((_, no) => (fail = () => no(Object.assign(new Error("Model not loaded before trying to complete ChatCompletionRequest."), { name: "ModelNotLoadedError" }))));
  const unloadOwn = e.unload.bind(e);
  e.unload = async () => {
    await unloadOwn();
    fail?.();
  };
  const a = track(T.answer(OFFER));
  await sleep(5);
  await T.setAutoDownload(false);
  assert.equal(await state(a, 60), "rejected:ModelNotLoadedError");
  assert.equal(W.created, 1, "no second engine");
  assert.equal(onGpu(), 0);
  assert.equal(W.cache.has(ID), false, "the files stay deleted");
  assert.equal(T.chosenModel(), null);
  assert.equal(T.autoDownloadOn(), false);
  settled();
});

test("lifecycle (review 2026-10-31): a load() called while remove() runs loads afresh after it: engine, files and choice together", async () => {
  world({ autoMs: 5 });
  const T = await tab();
  await T.load(ID, () => {});
  W.autoMs = null; // the load after remove() waits at its reload gate, opened below
  const lets = locks.freed("ask-model-gpu"); // the loaded engine holds the GPU lock
  const freedAt = freedOnUnload(W.engines[0]);
  const grants = reloadsOnGrant();
  const r = T.remove(ID);
  const l = track(T.load(ID, () => {}));
  // remove() unloads the engine and lets go of its GPU lock as that unload returns, and no later: counted at the end of
  // that turn (round 8; round 7: the load's 500 ms wait let a lock let go 35 to 60 ms late pass)
  await until(() => freedAt.length > 0, "remove() to unload the engine");
  assert.equal(await valueOf(freedAt[0], "the engine's unload to return", FREED_MS), lets + 1, "remove() let go of the GPU lock as the engine's unload returned");
  await r;
  assert.equal(W.cache.has(ID), false, "remove() deleted the files before the load downloaded them again");
  assert.equal(T.chosenModel(), null, "and forgot the choice");
  // then the load runs: WebLLM's import and the lock's grant bring it to its reload gate, and no more; round 9: its
  // reload starts in the turn the lock is granted (a grant handed on 5 ms late passed the wait below)
  await until(() => W.engines[1]?.reloading, "the load after remove() to reach its reload gate", GATE_MS);
  assert.deepEqual(await Promise.all(grants), [1], "the load's reload started in the turn its GPU lock was granted");
  openGates();
  assert.equal(await outcome(l, "the load after remove()", 20), "resolved");
  assert.equal(W.created, 2, "a new engine, built after the delete");
  assert.equal(onGpu(), 1);
  assert.equal(W.cache.has(ID), true, "downloaded again");
  assert.equal(T.chosenModel(), ID);
  settled();
  await T.unload();
  settled();
});

test("lifecycle (review 2026-10-31): the GPU lost while idle frees this tab's GPU lock, so another tab loads; this tab's next load reloads", async () => {
  world({ autoMs: 5 });
  const A = await tab();
  await A.load(ID, () => {});
  const unloads = unloadsOf(W.engines[0]);
  const lets = locks.freed("ask-model-gpu"); // the loaded engine holds the GPU lock
  const freedAt = freedOnUnload(W.engines[0]);
  W.engines[0].loseDevice(); // WebLLM's own unload of the lost engine
  // this tab unloads it too, in the same turn (its wrapper of unload, local-model.ts), and lets the lock go once those
  // unloads return, and no later: waited for as long as the fake's unload takes, then the lock is looked at at once
  // (round 6: SOON_MS let a lock freed 150 to 450 ms late pass; round 7: FREED_MS from the loss, 10 to 110 ms late),
  // and its let-gos counted as this tab's unload returned (round 8: the look passed a lock let go 1 ms late)
  await nextTurn();
  assert.equal(await outcome(Promise.all(unloads), "the lost engine's unloads to return", FREED_MS), "resolved");
  assert.equal(gpuLock(), false, "the lock is let go once the lost engine's unload returns, with no engine");
  assert.equal(freedAt.length, 2, "WebLLM's own unload and this tab's");
  assert.equal(await valueOf(freedAt[1], "this tab's unload of the lost engine to return", FREED_MS), lets + 1, "the lock was let go as this tab's unload returned");
  const B = await tab();
  assert.equal(await outcome(track(B.load(ID, () => {})), "tab B's load"), "resolved");
  assert.equal(W.created, 2);
  assert.equal(onGpu(), 1);
  await B.unload();
  await A.load(ID, () => {});
  assert.equal(W.created, 3, "A loads again instead of reusing its dead engine");
  assert.equal(await state(A.answer(OFFER), 10), "resolved");
  await A.unload();
  settled();
});

test("lifecycle: releaseSoon's timer waits for an answer in progress, then frees the GPU", async () => {
  world({ autoMs: 5 });
  const T = await tab();
  await T.load(ID, () => {});
  const e = W.engines[0];
  let release;
  e.chat.completions.create = async () => {
    await new Promise((r) => (release = r));
    if (!e.onGpu) throw new Error("interrupted: engine unloaded mid-answer");
    return { choices: [{ message: { content: "{}" } }] };
  };
  const unloads = unloadsOf(e);
  const lets = locks.freed("ask-model-gpu"); // the loaded engine holds the GPU lock
  const freedAt = freedOnUnload(e);
  T.releaseSoon(10);
  const a = T.answer(OFFER);
  await sleep(30);
  assert.equal(onGpu(), 1, "kept while the answer runs");
  assert.equal(unloads.length, 0, "not unloaded while the answer runs");
  release();
  assert.equal(await state(a, 5), "resolved");
  // waited for, not read after 20 ms: the next tick of the 10 ms timer unloads the engine, which takes as long as the
  // fake's unload does; the GPU and its lock are free once that unload returns, and no later (round 6: SOON_MS let
  // drop() free the lock 150 to 450 ms late; round 7: FREED_MS, 50 or 100 ms late; round 8: the look below passed a
  // lock let go 5 ms late in 12 of 20 runs, so the let-go is also counted as the unload returned)
  await until(() => unloads.length > 0, "the timer to unload the engine once the answer is done", FREED_MS);
  assert.equal(await outcome(Promise.all(unloads), "the engine's unload to return", FREED_MS), "resolved");
  assert.equal(freed(), true, "the GPU and its lock are freed once the engine's unload returns");
  assert.equal(await valueOf(freedAt[0], "the engine's unload to return", FREED_MS), lets + 1, "the lock was let go as the engine's unload returned");
  settled();
});

test("lifecycle: a load while unload() waits on the GPU step: one reload at a time, and the new engine is kept with its own lock", async () => {
  world();
  W.gpuPhase = true;
  const T = await tab();
  const a = quiet(T.load(ID, () => {}));
  await atReloadGate(); // 2026-11-22: waited for (after a fixed 20 ms a slow import had built no engine yet)
  const lets = locks.freed("ask-model-gpu"); // the stopped load holds the GPU lock now
  const grants = reloadsOnGrant();
  const u = T.unload();
  const b = T.load(ID, () => {});
  await sleep(20); // the new load must not start a second reload meanwhile
  assert.equal(W.peakReloads, 1);
  openGates();
  await Promise.all([a, u]);
  // the stopped load unloaded what it built and let go of its lock before it rejected, so by the end of that turn the
  // lock was let go once (the new load may ask for it at once; round 7: a lock let go 25 to 130 ms late passed)
  await nextTurn();
  assert.equal(locks.freed("ask-model-gpu"), lets + 1, "the stopped load let go of its GPU lock before it rejected");
  // the new load imports WebLLM and is granted the lock, and no more (round 6: SOON_MS let the stopped load free its
  // lock 300 or 450 ms late)
  await until(() => W.engines[1]?.reloading, "the new load to reach its reload gate", GATE_MS);
  assert.deepEqual(await Promise.all(grants), [1], "round 9: the new load's reload started in the turn its GPU lock was granted");
  openGates();
  assert.equal(await outcome(b, "the new load", 20), "resolved");
  assert.equal(await state(T.answer(OFFER), 10), "resolved");
  assert.equal(W.created, 2);
  assert.equal(onGpu(), 1);
  settled();
  await T.unload();
  assert.equal(onGpu(), 0);
  settled();
});

test("lifecycle: across tabs: B's question waits for A's GPU lock and its Stop ends the wait; B's prefetch sees A's download", async () => {
  world({ autoMs: 5 });
  const A = await tab();
  const B = await tab();
  await A.load(ID, () => {});
  const stop = new AbortController();
  const b = B.load(ID, () => {}, stop.signal);
  await until(() => locks.waiting("ask-model-gpu") === 1, "tab B's load to wait for tab A's GPU lock");
  assert.equal(await state(b, 30), "pending");
  stop.abort();
  assert.equal(await state(b, 10), "rejected:AbortError");
  assert.equal(locks.waiting("ask-model-gpu"), 0);
  assert.equal(onGpu(), 1);
  await A.unload();
  settled();

  world();
  const C = await tab();
  const D = await tab();
  const c = quiet(C.prefetch(() => {}));
  // C's download is at its reload gate before D asks and before the gate is opened: after a fixed 20 ms a slow import
  // had not built C's engine yet, so openGates() opened nothing and the reload that came later was never let through
  await atReloadGate();
  assert.equal(await D.prefetch(() => {}), false, "another tab holds the download");
  assert.equal(await D.prefetch(() => {}, undefined, { manual: true }), false, "Download now there says another tab");
  openGates();
  assert.equal(await c, true);
  assert.equal(W.created, 1);
  settled();
});

test("lifecycle (round 9): a load's reload starts in the turn its GPU lock is granted: a first load, a load waiting for another tab's lock, and a load after the GPU was lost", async () => {
  // a first load, the lock free
  world();
  const A = await tab();
  let grants = reloadsOnGrant();
  const a = A.load(ID, () => {});
  await atReloadGate();
  assert.deepEqual(await Promise.all(grants), [1], "the first load's reload started in the turn its lock was granted");
  openGates();
  assert.equal(await outcome(a, "the first load"), "resolved");
  // another tab's load waits for A's lock, and is granted it when A lets go: its reload starts in that turn
  const B = await tab();
  grants = reloadsOnGrant();
  const b = B.load(ID, () => {});
  await until(() => locks.waiting("ask-model-gpu") === 1, "tab B's load to wait for tab A's GPU lock");
  assert.equal(grants.length, 0, "nothing granted while A holds the lock");
  await A.unload();
  await until(() => W.engines[1]?.reloading, "tab B's load to reach its reload gate", GATE_MS);
  assert.deepEqual(await Promise.all(grants), [1], "tab B's reload started in the turn A's lock was granted to it");
  openGates();
  assert.equal(await outcome(b, "tab B's load"), "resolved");
  // the GPU lost while idle: B lets go of the lock, and A's next load is granted it and reloads in that turn
  grants = reloadsOnGrant();
  W.engines[1].loseDevice();
  await until(() => !gpuLock(), "tab B to let go of the lost engine's lock", FREED_MS);
  const again = A.load(ID, () => {});
  await until(() => W.engines[2]?.reloading, "tab A's next load to reach its reload gate", GATE_MS);
  assert.deepEqual(await Promise.all(grants), [1], "tab A's reload started in the turn its lock was granted");
  openGates();
  assert.equal(await outcome(again, "tab A's next load"), "resolved");
  await A.unload();
  settled();
});
