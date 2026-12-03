// The model in the person's browser, Ask's last resort (issue #106, 2026-10-30): when the API model is off or fails,
// a Qwen3 model running on this computer's GPU (WebLLM, WebGPU) answers the same prompt the server offers, and its
// answer goes back to the server, which checks it exactly as it checks the API model's (route.ts localAnswer). Chrome
// only (the office's browser; Safari is out of scope). Nothing here sends schedule data anywhere: the only network
// traffic is the one-time download of the model files, pinned below, from Hugging Face and GitHub.
//
// Imported only with import() (AskBox), so no page loads WebLLM (6.8 MB) until someone opts in.
import type { AppConfig, MLCEngine, ModelRecord } from "@mlc-ai/web-llm";
import { fitsBackup, LOCAL_CONTEXT, LOCAL_MAX_OUTPUT, type BackupState } from "./ask-backup-text";

/** A model the app can download. `model` and `model_lib` name exact commits, and `integrity` holds SRI hashes of the
 *  config, the WebGPU library and the tokenizer files, so a changed file is refused, never run. Pinned 2026-10-30 from
 *  the files of @mlc-ai/web-llm 0.2.86 (package.json); the weights are bound by the commit in their URL. */
interface LocalModel {
  id: string;
  /** The download, shown before anyone presses Download. */
  gb: string;
  record: ModelRecord;
}
const LIB = "https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/00fe7a40e57e5e8eb9fef87526a4bf28ad5846c0/web-llm-models/v0_2_86/base";
const TOKENIZER = {
  "tokenizer.json": "sha384-bBcp1iraOY8O3lJXFKDjSlRbqFZ2wbSX1HMscuq4lbj4bO+YyBt2tRf6Kj8+hxFw",
  "vocab.json": "sha384-CxGhTS1NVX8i9hq1UksLhoBAmfigy5nLCs2V87lPshTaQK0mPszWQekwj5z345il",
  "merges.txt": "sha384-66ul2ScvCaBYS31dLPJCuXn0edZNMSpHMfdd8NGJVfJILx4bqErOeJu24kZXgle0",
  "tokenizer_config.json": "sha384-rlrDftLopzGp9C88fYsVl7GDZqsdajkfE8KV+dI9TjEGTl7KDpUFBDFKvnJWcRTN",
};
/** The context window the app's prompts fit in (assistant-ask.ts staffAskPrompt; the files say 40960, the prebuilt
 *  records 4096), and the output cap: in ask-backup-text.ts since 2026-11-09, so the server checks a prompt against them
 *  before offering it. */
export { LOCAL_CONTEXT, LOCAL_MAX_OUTPUT };
/** One model (2026-10-30, measured with scripts/webgpu-spike.mjs on an 8 GB M2, the app's real prompt): Qwen3 4B 19 of 30
 *  of the spike's sentences, about 14 s each; Qwen3 1.7B 7 of 30, too unreliable to offer. Qwen3.5 4B needs web-llm
 *  0.2.87 for its JSON fix and Gemma 4 isn't in 0.2.86: measure them on the next pinned version. */
export const LOCAL_MODELS: readonly LocalModel[] = [
  {
    id: "Qwen3-4B-q4f16_1-MLC",
    gb: "2.3 GB",
    record: {
      model_id: "Qwen3-4B-q4f16_1-MLC",
      model: "https://huggingface.co/mlc-ai/Qwen3-4B-q4f16_1-MLC/resolve/a5c9fab855e3ccbdfed2e7e69683d75f30332161/",
      model_lib: `${LIB}/Qwen3-4B-q4f16_1_cs1k-webgpu.wasm`,
      vram_required_MB: 3431.59,
      low_resource_required: true,
      overrides: { context_window_size: LOCAL_CONTEXT },
      integrity: {
        config: "sha384-Yo1DjNqBDvWubvvsyygtHsm1QMVZSH2/kEysKCGdOFTlH3pYFhOkkv5HTm9H7EBV",
        model_lib: "sha384-UI6LgZYcCgIdelusHFxuBMRNhkUKhxLXvMmW71jcrJVQio574h1T1jFYJb8Ka9N8",
        tokenizer: TOKENIZER,
        onFailure: "error",
      },
    },
  },
];
const appConfig = (): AppConfig => ({ model_list: LOCAL_MODELS.map((m) => m.record) }); // the default cache (Cache Storage)

/** Chrome on a desktop with WebGPU and 16-bit shaders (the q4f16 builds need them), as a pure function of what the
 *  browser reports, so it can be tested. `why` is what the person reads (Settings): plain words, no GPU, WebGPU or
 *  shader talk (the owner's quiet-UX rule, 2026-11-05); `detail` is the technical reason, for the console only. */
export function supportOf(info: { brands: readonly string[]; mobile: boolean; gpu: boolean; f16: boolean }): { ok: true } | { ok: false; why: string; detail: string } {
  if (!info.brands.includes("Google Chrome") || info.mobile) return { ok: false, why: "The backup works in Chrome on a computer.", detail: "not Google Chrome on a desktop (client hints)" };
  if (!info.gpu) return { ok: false, why: "This computer can't run the backup.", detail: "no WebGPU adapter (the GPU is blocked or turned off)" };
  if (!info.f16) return { ok: false, why: "This computer can't run the backup.", detail: "the WebGPU adapter has no shader-f16 feature" };
  return { ok: true };
}

/** What this browser can do, read from the browser. */
export async function localSupport(): Promise<{ ok: true } | { ok: false; why: string; detail: string }> {
  const ua = (navigator as Navigator & { userAgentData?: { brands: { brand: string }[]; mobile: boolean } }).userAgentData;
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
  const adapter = gpu ? await gpu.requestAdapter().catch(() => null) : null;
  return supportOf({ brands: ua?.brands.map((b) => b.brand) ?? [], mobile: !!ua?.mobile, gpu: !!adapter, f16: !!adapter?.features.has("shader-f16") });
}

// ---------- the person's choice (a per-browser convenience; try/catch: storage can be blocked) ----------
const KEY = "askLocalModel";
/** The model id this browser opted into, or null. */
export function chosenModel(): string | null {
  try {
    const id = localStorage.getItem(KEY);
    return id && LOCAL_MODELS.some((m) => m.id === id) ? id : null;
  } catch {
    return null;
  }
}
function choose(id: string | null): void {
  try {
    if (id) localStorage.setItem(KEY, id);
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: the choice lasts this page only */
  }
}

const lib = () => import("@mlc-ai/web-llm");
/** The chosen model's files are in this browser's cache (a reload answers without downloading again). False when
 *  WebLLM itself can't be fetched (round 2, 2026-10-31): callers read this as a plain yes/no and never catch. */
export async function isDownloaded(id: string): Promise<boolean> {
  try {
    const { hasModelInCache } = await lib();
    return await hasModelInCache(id, appConfig());
  } catch {
    return false;
  }
}

// ---------- the lifecycle (round 2, 2026-10-31): load, unload and remove run one at a time through `serial`, in the
// order they were called, so a tab never builds two engines or has two on the GPU; and the load in flight is published
// before anything awaits, so every caller of the same model joins it instead of starting its own ----------
const stopped = () => new DOMException("Stopped", "AbortError");
const isAbort = (err: unknown) => err instanceof DOMException && err.name === "AbortError";
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(step: () => Promise<T>): Promise<T> {
  const p = chain.then(step);
  chain = p.catch(() => undefined);
  return p;
}

/** One load of one model, shared by every caller that asked for it while it ran. `keep`: a question wants the model
 *  (anyone but the background download), so the download leaves it loaded. `waiters`: the callers still waiting; the
 *  last one to Stop stops the load, an earlier one only stops waiting. `gen`: a newer load, unload() or remove()
 *  supersedes it, and a superseded load unloads what it built instead of installing it. */
interface Op {
  id: string;
  gen: number;
  keep: boolean;
  waiters: number;
  progress: Set<(fraction: number, text: string) => void>;
  stop: AbortController;
  done: Promise<void>;
}
/** The engine on the GPU, with the release of the GPU lock it holds (its own, never another load's). */
interface Held {
  id: string;
  engine: MLCEngine;
  release: () => void;
  keep: boolean;
  op: Op;
}
let gen = 0;
let op: Op | null = null;
let held: Held | null = null;

// one copy on the GPU per computer (2026-10-30): a Web Lock held for as long as a tab has the model loaded, so two open
// tabs never each hold ~3.4 GB; a second tab waits for the first to let go. Resolves with this load's own release.
async function acquireGpu(signal: AbortSignal): Promise<() => void> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks) return () => undefined;
  return new Promise<() => void>((granted, failed) => {
    locks.request("ask-model-gpu", { signal }, () => new Promise<void>((done) => granted(() => done()))).catch(failed);
  });
}
/** Unload the engine on the GPU and free its lock. Only ever run inside `serial`. */
async function drop(): Promise<void> {
  const h = held;
  held = null;
  if (!h) return;
  h.engine.interruptGenerate();
  await h.engine.unload().catch(() => undefined);
  h.release();
}

async function run(o: Op): Promise<void> {
  const live = () => !o.stop.signal.aborted && o.gen === gen;
  if (!live()) throw stopped();
  if (held?.id === o.id) {
    if (o.keep) held.keep = true;
    held.op = o;
    return;
  }
  await drop(); // another model was loaded
  const { MLCEngine } = await lib();
  if (!live()) throw stopped(); // remove() or unload() while WebLLM was still being fetched
  const e = new MLCEngine({ appConfig: appConfig(), initProgressCallback: (p) => o.progress.forEach((f) => f(p.progress, p.text)) });
  // WebLLM's own abort only cancels the downloads; a reload past them runs on, and is unloaded below
  const cut = () => void e.unload().catch(() => undefined);
  o.stop.signal.addEventListener("abort", cut, { once: true });
  let release: (() => void) | null = null;
  try {
    release = await acquireGpu(o.stop.signal);
    await e.reload(o.id, { context_window_size: LOCAL_CONTEXT });
    if (!live()) throw stopped();
  } catch (err) {
    await e.unload().catch(() => undefined);
    release?.();
    throw live() ? err : stopped();
  } finally {
    o.stop.signal.removeEventListener("abort", cut);
  }
  held = { id: o.id, engine: e, release, keep: o.keep, op: o };
  // WebLLM unloads its own engine when the GPU device is lost (device.lost calls this.unload()), at any time, idle too
  // (review 2026-10-31): `held` still naming it would keep the GPU lock with nothing on the GPU, so another tab waited
  // until this one next answered. Its unload, called while it is still held, frees it here. drop() clears `held` first.
  const own = e.unload.bind(e);
  e.unload = () => {
    if (held?.engine === e)
      void serial(async () => {
        if (held?.engine === e) await drop();
      });
    return own();
  };
  choose(o.id);
}

/** Download (once) and load a model, with progress 0–1; Cancel / Stop is the signal. The engine stays loaded to answer.
 *  A caller that asks while the same model is loading joins that load: its Stop ends its own wait, and stops the load
 *  only when no one else is waiting on it. */
export function load(id: string, onProgress: (fraction: number, text: string) => void, signal?: AbortSignal): Promise<void> {
  return join(id, onProgress, signal, true);
}
async function join(id: string, onProgress: (fraction: number, text: string) => void, signal: AbortSignal | undefined, keep: boolean, retried = false): Promise<void> {
  signal?.throwIfAborted();
  clearRelease();
  const joined = op?.id === id;
  if (!op || !joined) {
    op?.stop.abort(); // another model was on its way: this one supersedes it
    const mine: Op = { id, gen: ++gen, keep: false, waiters: 0, progress: new Set(), stop: new AbortController(), done: Promise.resolve() };
    mine.done = serial(() => run(mine)).finally(() => {
      if (op === mine) op = null;
    });
    op = mine;
  }
  const o = op;
  if (keep) {
    o.keep = true;
    if (held?.op === o) held.keep = true;
  }
  o.waiters++;
  o.progress.add(onProgress);
  let left = false;
  const leave = (): boolean => {
    if (left) return false;
    left = true;
    o.waiters--;
    o.progress.delete(onProgress);
    return true;
  };
  let quit = (): void => undefined;
  try {
    await new Promise<void>((ok, no) => {
      quit = () => {
        if (!leave()) return;
        if (o.waiters === 0) o.stop.abort();
        no(stopped());
      };
      signal?.addEventListener("abort", quit, { once: true });
      o.done.then(ok, no);
    });
  } catch (err) {
    // the load this caller joined failed by itself (not stopped): tried once afresh, and its other waiters join that one
    if (joined && !retried && !isAbort(err) && !signal?.aborted) {
      leave();
      signal?.removeEventListener("abort", quit);
      return join(id, onProgress, signal, keep, true);
    }
    throw err;
  } finally {
    leave();
    signal?.removeEventListener("abort", quit);
  }
}

let releaseTimer: ReturnType<typeof setTimeout> | null = null;
function clearRelease(): void {
  if (releaseTimer) clearTimeout(releaseTimer);
  releaseTimer = null;
}
/** Answers in progress: releaseSoon's timer waits for them. */
let answering = 0;
/** Let go of the model later (the drawer closed): a question in the next minutes answers without loading again. */
export function releaseSoon(ms = 5 * 60_000): void {
  clearRelease();
  releaseTimer = setTimeout(() => {
    releaseTimer = null;
    if (answering) releaseSoon(ms);
    else void unload();
  }, ms);
}

/** unload() and remove() calls so far in this tab: an answer whose model was let go under it doesn't load it back. */
let unloads = 0;
/** Supersede the load in flight, at once (before anything awaits). */
function cancel(): void {
  clearRelease();
  gen++;
  unloads++;
  op?.stop.abort();
  op = null;
}
/** Free the GPU memory, stopping a load in progress at any step (the files stay cached). */
export function unload(): Promise<void> {
  cancel();
  return serial(drop);
}

/** remove() calls so far in this tab: a background download that started before one keeps nothing. */
let removals = 0;
/** Forget the model: stop any load of it, unload it, delete its files from this browser and the choice. One serial
 *  step (review 2026-10-31): a load() called meanwhile used to slip in between the unload and the delete and end
 *  loaded with its files and choice gone; now it runs wholly after it, as a fresh download. */
export function remove(id: string): Promise<void> {
  removals++;
  cancel();
  return serial(async () => {
    await drop();
    try {
      const { deleteModelAllInfoInCache } = await lib();
      await deleteModelAllInfoInCache(id, appConfig());
    } catch {
      /* WebLLM or the cache can't be reached: nothing of it to delete here */
    }
    choose(null);
  });
}

// ---------- the download (2026-10-30; 2026-10-31, the owner's final decision): fetched once per computer in the background
// on a staff page only while Ask's own model has trouble (shouldPrefetch's apiTrouble), kept by Chrome after the tab
// closes, and fetched again by itself if Chrome evicted it while the trouble lasts ----------
const AUTO = "askLocalModelAuto";
const LOST = "askLocalModelLost";
/** "Download and keep it on this computer" (Settings): on unless this browser turned it off. */
export function autoDownloadOn(): boolean {
  try {
    return localStorage.getItem(AUTO) !== "off";
  } catch {
    return true;
  }
}
/** Off means not kept on this computer: it also stops this tab's download at any step and removes the model (round 2,
 *  2026-10-31: the storage event that stops other tabs' downloads never fires in the tab that made the change). */
export async function setAutoDownload(on: boolean): Promise<void> {
  try {
    if (on) localStorage.removeItem(AUTO);
    else localStorage.setItem(AUTO, "off");
  } catch {
    /* storage blocked: the default stays */
  }
  if (!on) await remove(LOCAL_MODELS[0].id);
}
/** The GPU gave out loading it here in the last day: don't try again in the background until then. */
function lostRecently(now: number): boolean {
  try {
    const at = Number(localStorage.getItem(LOST));
    return Number.isFinite(at) && now - at < 24 * 3600_000;
  } catch {
    return false;
  }
}
// ---------- when Ask's own model has trouble (2026-10-31, the owner's final decision): the background download starts
// only when Ask's own model is off or not set up, or an Ask request found it failing or unreachable (the route's
// `modelTrouble`), remembered for a week on this computer; with the API model working, nothing downloads by itself ----------
const TROUBLE = "askApiTroubleAt";
export const API_TROUBLE_DAYS = 7;
export const API_TROUBLE_EVENT = "ask-api-trouble";
/** An Ask request found Ask's own model failing or unreachable: remembered, and this tab's top bar is told. */
export function noteApiTrouble(now = Date.now()): void {
  try {
    localStorage.setItem(TROUBLE, String(now));
  } catch {
    /* storage blocked: only this visit knows */
  }
  try {
    window.dispatchEvent(new Event(API_TROUBLE_EVENT));
  } catch {
    /* no window (tests) */
  }
}
/** Ask's own model failed on this computer within the last week. */
export function apiTroubleRecently(now = Date.now()): boolean {
  try {
    const at = Number(localStorage.getItem(TROUBLE));
    return Number.isFinite(at) && at > 0 && now - at < API_TROUBLE_DAYS * 24 * 3600_000;
  } catch {
    return false;
  }
}

/** Whether to fetch the model in the background now: every condition, as a pure function so it can be tested.
 *  `apiTrouble` (2026-10-31): Ask's own model is off or failed lately; with it working, nothing downloads by itself. */
export function shouldPrefetch(c: {
  supported: boolean;
  serverAllows: boolean;
  apiTrouble: boolean;
  autoOn: boolean;
  saveData: boolean;
  freeBytes: number | null;
  downloaded: boolean;
  visible: boolean;
  askOpen: boolean;
  lostRecently: boolean;
}): boolean {
  return c.supported && c.serverAllows && c.apiTrouble && thisComputerFetches(c) && !c.downloaded && c.visible && !c.askOpen;
}
/** The free space the background download needs: the 2.3 GB model and room to spare. */
export const PREFETCH_NEED_BYTES = 2.6e9;
/** This computer's own conditions for the background download (shouldPrefetch's, and backupStateOf's "waiting"). */
const thisComputerFetches = (c: { autoOn: boolean; saveData: boolean; freeBytes: number | null; lostRecently: boolean }): boolean =>
  c.autoOn && !c.saveData && c.freeBytes !== null && c.freeBytes >= PREFETCH_NEED_BYTES && !c.lostRecently;
/** Free space Chrome would give this site, or null when it can't say (then nothing downloads). */
export async function freeBytes(): Promise<number | null> {
  try {
    const e = await navigator.storage.estimate();
    return typeof e.quota === "number" && typeof e.usage === "number" ? e.quota - e.usage : null;
  } catch {
    return null;
  }
}
export const lostRecentlyNow = (): boolean => lostRecently(Date.now());
/**
 * Fetch and check the model in the background, once per computer: only one tab does it (a Web Lock), the files are
 * checked by loading them once, then the GPU is freed, and Chrome is asked to keep them (storage.persist: no prompt in
 * Chrome; it may still say no, and then the files can be evicted under disk pressure and are fetched again later).
 * Resolves true when the model is ready on this computer; false when another tab is already downloading it (the lock
 * is taken) or it was switched off or removed meanwhile. `manual`: Settings' Download now, which doesn't depend on the
 * switch. A second call while this tab is already downloading joins that download (round 2, 2026-10-31: it used to
 * find this tab's own lock taken and answer false, which Settings words as "another tab").
 */
export async function prefetch(onProgressOf: (fraction: number) => void, signal?: AbortSignal, opts: { manual?: boolean } = {}): Promise<boolean> {
  const id = LOCAL_MODELS[0].id;
  // 2026-11-09: how far this tab's download is, for Ask's own sentence when its model is down (backupState)
  const onProgress = (f: number) => {
    downloading = f;
    onProgressOf(f);
  };
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  const removed = removals;
  const off = () => removals !== removed || (!opts.manual && !autoDownloadOn());
  const run = async (): Promise<boolean> => {
    const downloaded = await isDownloaded(id);
    if (off()) return false;
    if (downloaded) {
      choose(id);
      return true;
    }
    try {
      await join(id, (f) => onProgress(f), signal, false); // a background load: a question joining it keeps it
    } catch (err) {
      if (!isAbort(err)) {
        try {
          localStorage.setItem(LOST, String(Date.now()));
        } catch {
          /* storage blocked */
        }
      }
      throw err;
    }
    // switched off (in another tab: this tab's switch removes it itself) while it downloaded: not kept (review 2026-10-30)
    if (off()) {
      if (removals === removed) await remove(id);
      return false;
    }
    // checked; loaded again when Ask needs it, unless a question joined this load or asked for the model since
    await serial(async () => {
      if (held?.id === id && !held.keep) await drop();
    });
    if (removals !== removed) return false;
    choose(id);
    await navigator.storage?.persist?.().catch(() => false);
    return true;
  };
  if (!locks) return run();
  if (tabDownload) return (await tabDownload) ? run() : false;
  let got: (lock: boolean) => void = () => undefined;
  const mine = new Promise<boolean>((r) => (got = r));
  tabDownload = mine;
  try {
    return await locks.request("ask-model-download", { ifAvailable: true }, (lock) => {
      got(!!lock);
      return lock ? run() : false;
    });
  } finally {
    got(false); // the request failed before the callback ran
    if (tabDownload === mine) tabDownload = null;
    downloading = null;
  }
}
/** This tab's download, as a fraction, while it runs (null otherwise). */
let downloading: number | null = null;

/**
 * Where the backup stands on this computer (2026-11-09), for the sentence Ask says when its own model can't answer
 * and the backup couldn't stand in (ask-backup-text.ts askDownText): this computer can't run it, it is downloading
 * (how far, when this tab is the one downloading), it will download in the background, its automatic download is off,
 * or it is here now. Never throws.
 */
export async function backupState(): Promise<BackupState> {
  try {
    const support = await localSupport();
    if (!support.ok) {
      console.info("Ask's backup can't run here:", support.detail);
      return { kind: "unsupported" };
    }
    if (downloading !== null) return { kind: "downloading", fraction: downloading };
    if (await isDownloaded(LOCAL_MODELS[0].id)) return { kind: "ready" };
    const locks = (navigator as Navigator & { locks?: LockManager }).locks;
    const elsewhere = locks ? !!(await locks.query().catch(() => ({ held: [] as LockInfo[] }))).held?.some((l) => l.name === "ask-model-download") : false;
    const saveData = !!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
    return backupStateOf({ elsewhere, autoOn: autoDownloadOn(), saveData, freeBytes: await freeBytes(), lostRecently: lostRecentlyNow() });
  } catch {
    return { kind: "none" };
  }
}
/** backupState once the backup is neither here nor downloading in this tab (pure, tested): another tab downloading it;
 *  "waiting" only when this computer's own conditions let the background download start (review of PR 2: it promised a
 *  download that Save-Data, too little free space or a GPU lost in the last day would never start); otherwise "off",
 *  whose sentence points to Settings' own download. */
export function backupStateOf(c: { elsewhere: boolean; autoOn: boolean; saveData: boolean; freeBytes: number | null; lostRecently: boolean }): BackupState {
  if (c.elsewhere) return { kind: "downloading", fraction: null };
  return thisComputerFetches(c) ? { kind: "waiting" } : { kind: "off" };
}
/** This tab's own download: resolves whether it got the ask-model-download lock (else another tab has it). */
let tabDownload: Promise<boolean> | null = null;
/** Chrome agreed to keep this site's files (no eviction under disk pressure). */
export async function persisted(): Promise<boolean> {
  return (await navigator.storage?.persisted?.().catch(() => false)) ?? false;
}

/** The offer the server sends with its reply (route.ts `localModel`). */
export interface LocalOffer {
  system: string;
  prompt: string;
  promptHash: string;
  schema: Record<string, unknown>;
  inputTokens: number;
}

/** WebLLM let go of the model by itself: the GPU device was lost (it unloads its own pipelines then), so the engine
 *  answers ModelNotLoadedError, or a reload ends in DeviceLostError. */
const gpuLost = (err: unknown) => err instanceof Error && /ModelNotLoaded|DeviceLost/.test(`${err.name} ${err.message}`);

/** The loaded model's answer to an offer, decoded against the offer's schema; null when the prompt can't fit. When
 *  the GPU let go of the model (round 2, 2026-10-31), this tab unloads it and frees the GPU lock, loads it once more and
 *  asks again; a second loss is thrown, with nothing left loaded, so Ask's own answer stands. An unload() or remove()
 *  under the answer (Settings' switch off) is not a loss: it is thrown as it is, never loaded back (review 2026-10-31). */
export async function answer(offer: LocalOffer, signal?: AbortSignal): Promise<string | null> {
  if (!held) throw new Error("The backup on this computer is not loaded.");
  if (!fitsBackup(offer.inputTokens)) return null;
  answering++;
  try {
    for (let tries = 0; ; tries++) {
      const h = held;
      if (!h) throw new Error("The backup on this computer is not loaded.");
      const u = unloads;
      try {
        return await ask(h.engine, offer, signal);
      } catch (err) {
        if (!gpuLost(err) || signal?.aborted || unloads !== u) throw err;
        await serial(async () => {
          if (held === h) await drop();
        });
        if (tries > 0 || unloads !== u) throw err;
        await join(h.id, () => undefined, signal, true);
      }
    }
  } finally {
    answering--;
  }
}
async function ask(e: MLCEngine, offer: LocalOffer, signal?: AbortSignal): Promise<string> {
  const stop = () => e.interruptGenerate();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const r = await e.chat.completions.create({
      messages: [
        { role: "system", content: offer.system },
        { role: "user", content: offer.prompt },
      ],
      temperature: 0,
      max_tokens: LOCAL_MAX_OUTPUT,
      response_format: { type: "json_object", schema: JSON.stringify(offer.schema) },
      extra_body: { enable_thinking: false }, // Qwen3: answer without the thinking pass
    });
    if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
    return r.choices[0]?.message?.content ?? "";
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}
