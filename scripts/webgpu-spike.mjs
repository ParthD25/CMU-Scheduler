// The in-browser model spike for Ask (issue #106): can a small model running in the browser (WebGPU, WebLLM) turn
// the office's sentences into the same intents the API model does? This measures it; it changes nothing in the app.
//
//   node scripts/webgpu-spike.mjs --dry                        # no browser, no GPU (CI): the references, directly and through the app
//   node scripts/webgpu-spike.mjs --cases heldout3 --dry
//   node scripts/webgpu-spike.mjs --app --profile ~/.cache/webgpu-spike-profile --out ~/spike.json
//   node scripts/webgpu-spike.mjs --cases accept1 --app --profile ~/.cache/webgpu-spike-profile --out ~/spike-accept1.json
//   node scripts/webgpu-spike.mjs --model Llama-3.2-3B-Instruct-q4f16_1-MLC --profile … --out ~/spike-llama3b.json
//   node scripts/webgpu-spike.mjs --all --profile … --out ~/spike.json    # every model in cases.mjs, one after the other
//
// Options (2026-10-30; 2026-10-31 audit round 2: measurement repaired before anything is tuned):
//   --cases dev|heldoutN|acceptN  dev: cases.mjs on overlay.mjs's world (the fixture plus a few seats and one clash),
//                        for tuning; heldout, heldout2, …: scripts/webgpu-spike/<set>.mjs with its own world (its
//                        dataset / assignments / unplaced / CASES exports). heldout, heldout2 and heldout3 have all been
//                        read since: they are regression sets now. accept1 is the release acceptance set, written blind
//                        and frozen: never tune anything on it.
//   --app                each sentence goes through the REAL staff Ask route (src/app/api/assistant/ask/route.ts) on
//                        the route tests' in-memory Firestore: typed forms, STILL_MANUAL, unknown names and data
//                        answers are answered as the app answers them; only what the app offers the browser reaches
//                        the model, with the app's own prompt and per-request schema, and its answer comes back
//                        through the route (repair, checks, plan). Without --app, the prompt is built per sentence
//                        and the answer judged directly (the same schema and repair functions the app uses).
//   --profile DIR        required with a browser: the one browser profile the model files are kept in. Never the system
//                        temp dir (macOS empties it, and the 2.3 GB comes down again); a folder that is not empty must
//                        be one this script made (it holds .webgpu-spike-profile), so a real browser profile is refused
//   --port N             the page's port (default 8765). The browser keeps model files per origin, so the port is part
//                        of the cache: a busy port stops the run, it never moves to another one
//   --keep-cache         keep every measured model in the profile. By default a model the app doesn't ship (not in
//                        local-model.ts LOCAL_MODELS) is deleted from the profile after its run, so the profile holds
//                        at most the app's model and the one being measured
//   --prebuilt           load WebLLM's own prebuilt record; by default the app's pinned record (exact commits, SRI)
//   --timeout S          interrupt one generation after S seconds (default 120): recorded as cancelled
//   --temperature T, --top-p P, --seed N   sampling for an experiment (default greedy, as the app decodes); recorded
//   --headed             show the browser (headless by default, so no window looks like a second chat)
//   --no-schema          decode without a schema; --no-repair (without --app) judge the model's intents unrepaired
//   --api-prompt         (retired 2026-11-09: Anthropic and the backup get one prompt; the flag changes nothing)
//   --out FILE           the run's record (and FILE.partial after every sentence)
//
// Scoring (scripts/webgpu-spike/grade.mjs): every set is graded on what the person would see, the route's reply (its
// plan rows, or its words read as an answer, an ask-back or a refusal; grade.mjs says how, conservatively), and the
// scores are kept apart: whole pipeline, the route alone, the model alone (raw and after repair, and what repair fixed
// or broke), plans (exact students, courses, destinations), facts, refusals, ask-backs, wrong-scope proposals, latency.
// The old lenient score is printed only as a labelled diagnostic. Every --out record names the commit, the hashes of
// the set, its world, each case, prompt and schema, the model files, runtime and decoding, the GPU, the cache state,
// and the profile's size and the free disk before and after.
//
// Needs a browser with WebGPU: Chrome or Edge on a Mac or a PC with a GPU. A score is never recorded on a software
// adapter (SwiftShader and the like): the adapter is logged and the run refused. Headless Linux (CI, this repo's cloud
// sessions) has no WebGPU, so --dry is all that runs there. The first run of a model downloads its weights once
// (0.4–2.3 GB, see MODELS) into the profile; a download is refused with less than 6 GB free.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statfsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { arch, cpus, homedir, platform, release, tmpdir, totalmem } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import "../src/lib/ts-resolve.mjs";
import { grade, legacyExpect, lenient, rowOf, scoresOf, skipKey } from "./webgpu-spike/grade.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const die = (code, message) => {
  console.error(message);
  process.exit(code);
};
const SET = opt("cases", "dev");
if (!/^(?:dev|heldout\d*|accept\d+)$/.test(SET)) die(2, `--cases is dev, a held-out set (heldout, heldout2, heldout3, …) or an acceptance set (accept1, …), not ${SET}`);
const APP = flag("app");
const DRY = flag("dry");
const sha = (x) => createHash("sha256").update(x).digest("hex");

// ---------- the browser's footing, checked before anything is loaded (2026-10-31) ----------
// one profile, never in the temp dir, never someone's real browser profile; the script itself deletes no file
const MIN_FREE = 6 * 1024 ** 3;
const MARKER = ".webgpu-spike-profile";
function profileDir() {
  const p = opt("profile", null);
  const example = "--profile ~/.cache/webgpu-spike-profile";
  if (!p) die(2, `Pass --profile DIR: the one browser profile the spike keeps the model files in, the same folder every run, outside the system temp dir (e.g. ${example}).`);
  const dir = resolve(p.replace(/^~(?=$|\/)/, homedir()));
  const tmps = [tmpdir(), realpathSync(tmpdir()), "/tmp", "/private/tmp", "/var/folders", "/private/var/folders"];
  if (tmps.some((t) => dir === t || dir.startsWith(t + sep))) die(2, `--profile ${dir} is in the system temp dir, which macOS empties (the model would download again): pick a stable folder (e.g. ${example}).`);
  if (existsSync(dir) && readdirSync(dir).length && !existsSync(join(dir, MARKER))) die(2, `--profile ${dir} is not empty and is not a spike profile (no ${MARKER} in it). Pass a new or empty folder, never a real browser profile.`);
  return dir;
}
/** The bytes under a folder (no symlinks followed) and the bytes free on its disk. */
function diskOf(dir) {
  let bytes = 0;
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const s = lstatSync(join(d, name));
      if (s.isDirectory()) walk(join(d, name));
      else if (s.isFile()) bytes += s.size;
    }
  };
  if (existsSync(dir)) walk(dir);
  const f = statfsSync(existsSync(dir) ? dir : dirname(dir));
  return { profileBytes: bytes, freeBytes: f.bavail * f.bsize };
}
const PORT = Number(opt("port", "8765"));
let profile = null;
let server = null;
if (!DRY) {
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) die(2, `--port is a port number, not ${opt("port")}`);
  profile = profileDir();
  // a fixed port: the browser keeps the model per origin, so a new port each run downloaded the 2.3 GB again (and a
  // dozen downloads in a night got refused). 2026-10-31: a busy port stops the run, it never falls back to another one.
  server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(readFileSync(join(here, "webgpu-spike", "page.html")));
  });
  await new Promise((ok) => {
    server.once("error", (e) =>
      die(2, e.code === "EADDRINUSE"
        ? `Port ${PORT} on 127.0.0.1 is in use (another spike run, or something else). Stop it, or pass --port N with a free port; a new port is a new origin, so the model downloads again for it.`
        : `Can't listen on 127.0.0.1:${PORT} (--port): ${e.message}`),
    );
    server.listen(PORT, "127.0.0.1", ok);
  });
  mkdirSync(profile, { recursive: true });
  if (!existsSync(join(profile, MARKER))) writeFileSync(join(profile, MARKER), "The browser profile of scripts/webgpu-spike.mjs (model files only).\n");
}

// the app's server code runs on the route tests' in-memory Firestore; installed before anything that uses firebaseAdmin
const { installTestFirestore } = await import("../src/lib/test-firestore.mjs");
const env = installTestFirestore(); // no model key: the API model is off, so the route offers every model request to the browser
const fx = await import("../src/lib/advisor-fixture.mjs");
const { devWorld, SKIP_ONLY_OK } = await import("./webgpu-spike/overlay.mjs");
const { MODELS } = await import("./webgpu-spike/cases.mjs");
const { STAFF_SYSTEM, staffAskPrompt, readAskIntents, askContextLines, requestAskSchema, repairAskIntents } = await import("../src/lib/assistant-ask.ts");
const { catalogFromDataset } = await import("../src/lib/assistant-plan.ts");
const { expandAskIntents, namesInRequest } = await import("../src/lib/ask-plan.ts");
const { hardConflicts } = await import("../src/lib/final-check.ts");
const { LOCAL_CONTEXT, LOCAL_MAX_OUTPUT, LOCAL_MODELS } = await import("../src/lib/local-model.ts");

// ---------- the world ----------
const val = (x) => (typeof x === "function" ? x() : x);
let world;
let CASES;
let skipOnlyOk = {};
const setFiles = SET === "dev" ? ["cases.mjs", "overlay.mjs"] : [`${SET}.mjs`];
if (SET === "dev") {
  world = devWorld(fx);
  CASES = (await import("./webgpu-spike/cases.mjs")).CASES;
  skipOnlyOk = SKIP_ONLY_OK;
} else {
  const file = join(here, "webgpu-spike", `${SET}.mjs`);
  if (!existsSync(file)) die(2, `scripts/webgpu-spike/${SET}.mjs is not here: the held-out sentences are written (and frozen) separately.`);
  const H = await import(pathToFileURL(file).href);
  const dev = devWorld(fx);
  world = { dataset: val(H.dataset) ?? dev.dataset, assignments: val(H.assignments) ?? dev.assignments, unplaced: val(H.unplaced) ?? dev.unplaced };
  // accept1's cases carry the sentence as `q`
  CASES = val(H.CASES).map((c) => (c.text === undefined ? { ...c, text: c.q } : c));
  skipOnlyOk = val(H.SKIP_ONLY_OK) ?? {};
}
const { dataset: ds, assignments, unplaced } = world;
const programs = [...new Set([...ds.programs.map((p) => p.name), ...ds.students.map((s) => s.program)])];
const programOf = new Map(ds.students.map((s) => [s.andrewId, s.program]));
// the same context lines route.ts builds for the model
const context = askContextLines({
  programs: programs.map((name) => {
    const ids = new Set(ds.students.filter((s) => s.program === name).map((s) => s.andrewId));
    const open = new Set(unplaced.filter((u) => ids.has(u[0])).map((u) => u[0]));
    return { name, students: ids.size, placed: ids.size - open.size, unplaced: unplaced.filter((u) => ids.has(u[0])).length };
  }),
  conflicts: hardConflicts(ds, assignments).length,
  unplaced: unplaced.map((u) => ({ course: u[1], reason: u[2], program: programOf.get(u[0]) ?? "other" })),
});
const catalog = catalogFromDataset(ds);
const known = {
  students: new Set(ds.students.map((s) => s.andrewId)),
  sections: new Set(ds.sections.map((s) => `${s.course} ${s.section}`)),
  courses: new Set(ds.sections.map((s) => s.course)),
  programs: new Set(programs.map((p) => p.toLowerCase())),
};

// ---------- what this run is: written into every record ----------
function sourceOf() {
  const git = (...a) => execFileSync("git", a, { cwd: join(here, ".."), encoding: "utf8" }).trim();
  try {
    const changed = git("status", "--porcelain", "--untracked-files=no").split("\n").filter(Boolean);
    return { commit: git("rev-parse", "HEAD"), dirty: changed.length > 0, changed: changed.slice(0, 50) };
  } catch {
    return { commit: null, dirty: null, changed: [] };
  }
}
const meta = {
  format: "webgpu-spike/2",
  when: new Date().toISOString(),
  argv: args,
  source: sourceOf(),
  set: {
    name: SET,
    files: Object.fromEntries(setFiles.map((f) => [`scripts/webgpu-spike/${f}`, sha(readFileSync(join(here, "webgpu-spike", f)))])),
    worldSha256: sha(JSON.stringify(world)),
    cases: CASES.length,
  },
  mode: DRY ? "dry" : APP ? "app" : "direct",
  schema: !flag("no-schema"),
  repair: APP || !flag("no-repair"),
  prompt: APP ? "route offer" : "one prompt",
  host: { platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model ?? null, totalMemBytes: totalmem(), node: process.version },
};

// ---------- the app: the real route on that world (--app) ----------
fx.seedWorld(env);
const gz = (v) => gzipSync(Buffer.from(JSON.stringify(v)));
env.seed("terms/t1/datasets/ds1", { ...env.db.read("terms/t1/datasets/ds1"), blob: gz(ds) });
env.seed("terms/t1/runs/r1/versions/v1", { ...env.db.read("terms/t1/runs/r1/versions/v1"), assignments: gz(assignments), unplaced: gz(unplaced) });
const route = await import(new URL("../src/app/api/assistant/ask/route.ts", import.meta.url).href);
async function post(body) {
  const r = await fx.call(route, "POST", { email: fx.ERIN, body }, env);
  // the one 4xx a working app gives the person ("Type a short request …") is graded as its words; 2026-10-31 review:
  // any other (the term missing, the hourly cap, sign-in, access, a term not found) is the harness failing, recorded
  // as an error and never graded as a refusal
  if (r.status === 400 && /^Type a short request\b/.test(r.json?.error ?? "")) return { error: r.json.error, answer: null, plan: null, status: r.status };
  if (r.status !== 200) throw new Error(`the route answered ${r.status}: ${r.json?.error ?? r.text}`);
  return r.json;
}
/** One sentence as the app takes it: the route's reply, or (when it offers the browser the request) `answer`'s text
 *  for the offer sent back as the browser's answer, and the route's reply to that. `answer` may return { skip: true }
 *  (a dry run with no reference answer): the offer is recorded and nothing is sent back. */
async function viaApp(c, answer) {
  env.db.unseed(`ask_rate/${fx.ERIN}`); // the hourly cap is not what is measured
  const body = { request: c.text, termId: "t1", runId: "r1", versionId: "v1", localModel: true };
  let t = performance.now();
  const first = await post(body);
  let routeMs = performance.now() - t;
  const offer = first.localModel;
  if (!offer) return { path: "app", reply: first, routeMs: Math.round(routeMs) };
  const job = { id: c.id, system: offer.system, user: offer.prompt, schema: flag("no-schema") ? null : offer.schema };
  const got = await answer(job);
  if (got.skip) return { path: "model", reply: null, needsModel: true, offer, job, routeMs: Math.round(routeMs) };
  if (got.error) return { path: "model", reply: null, error: got.error, got, offer, job, routeMs: Math.round(routeMs) };
  t = performance.now();
  const reply = await post({ ...body, localAnswer: { text: got.text, promptHash: offer.promptHash } });
  routeMs += performance.now() - t;
  return { path: "model", reply, got, offer, job, routeMs: Math.round(routeMs) };
}

// ---------- judging (grade.mjs) ----------
const expand = (intents) => expandAskIntents(intents, ds, assignments, unplaced, ds.students, "v1");
/** Every set in accept1's expectation format: the older sets' reference intents become their plan rows here. */
const expectOf = (c) => (c.expect.kind ? c.expect : legacyExpect(c.expect, c.expect.intents ? expand(c.expect.intents) : null));
/** One intent list in a canonical spelling (keys sorted, select too): the older sets' intent match, a diagnostic. */
const canon = (xs) =>
  xs
    .map((it) => JSON.stringify(Object.fromEntries(Object.entries(it.select ? { ...it, select: Object.fromEntries(Object.entries(it.select).sort()) } : it).sort())))
    .sort()
    .join("|");
/** Anything an intent names that the term doesn't have (the model inventing). */
function invented(intents) {
  const out = [];
  for (const it of intents) {
    if ("andrewId" in it && it.andrewId && !known.students.has(it.andrewId)) out.push(`student ${it.andrewId}`);
    if ("course" in it && it.course && !known.courses.has(it.course)) out.push(`course ${it.course}`);
    if ("to" in it && it.to && !known.sections.has(it.to)) out.push(`section ${it.to}`);
    if ("program" in it && it.program && !known.programs.has(it.program.toLowerCase())) out.push(`program ${it.program}`);
    if (it.kind === "move_group") {
      if (!known.courses.has(it.select.course)) out.push(`course ${it.select.course}`);
      if (it.select.section && !known.sections.has(it.select.section)) out.push(`section ${it.select.section}`);
      if (it.select.program && !known.programs.has(it.select.program.toLowerCase())) out.push(`program ${it.select.program}`);
    }
  }
  return out;
}
const planOutcome = (p, text) => ({ rows: p.rows.map(rowOf), skipped: p.skipped.map(skipKey), text, error: null });
/** The route's reply as grade.mjs reads it. */
const fromReply = (reply) => (reply?.plan ? { ...planOutcome(reply.plan, reply.answer ?? ""), error: reply.error ?? null } : { rows: null, text: reply?.answer ?? "", error: reply?.error ?? null });
/** A model's text read directly, as the route would before its checks: its intents (repaired when `repair`) expanded
 *  on the world, or its words. An {"error"} is shown as its words, as the route shows it (2026-10-31: graded by what
 *  it says, so a refusal only when it declines); text that isn't an answer is OPEN_UNAVAILABLE (never a refusal). */
function fromModelText(c, text, repair) {
  const r = readAskIntents(text ?? "");
  if (r.intents.length) {
    const fixed = repair ? repairAskIntents(r.intents, c.text, catalog, assignments, namesInRequest(c.text, ds.students)) : { intents: r.intents, notes: [] };
    return { outcome: planOutcome(expand(fixed.intents), r.answer ?? ""), intents: fixed.intents, notes: fixed.notes, invented: invented(fixed.intents) };
  }
  return { outcome: { rows: null, text: r.error ?? r.answer ?? "", error: null }, intents: [], notes: [], invented: [] };
}
const verdictOf = (c, read) => {
  const v = grade(expectOf(c), read.outcome, c.text);
  return read.invented.length ? { ...v, ok: false, why: `invented ${read.invented.join(", ")}` } : v;
};
/** The reference as a model's text (the dry runs); null for a set with no reference answer (accept1's format). */
const referenceText = (c) =>
  c.expect.kind ? null : JSON.stringify(c.expect.intents ? { intents: c.expect.intents } : c.expect.error ? { error: "I can't do that (the reference refuses)." } : { answer: (c.expect.mustInclude ?? ["(the reference answers)"]).join(" ") });
/** The shape a correct answer takes in the reply schema, for a set with no reference intents: words or a refusal. */
const shapeText = (c) => (c.expect.kind === "refuse" ? JSON.stringify({ error: "x" }) : ["answer", "clarify"].includes(c.expect.kind) ? JSON.stringify({ answer: "x" }) : null);
const fits = (schema, text) => !schema || !text || z.fromJSONSchema(schema).safeParse(JSON.parse(text)).success;

// ---------- the jobs without --app: the browser model's prompt and schema per sentence, as the app builds them ----------
const jobOf = (c) => {
  const names = namesInRequest(c.text, ds.students);
  return {
    id: c.id,
    system: STAFF_SYSTEM,
    user: staffAskPrompt(c.text, catalog, unplaced, assignments, context, names),
    schema: flag("no-schema") ? null : requestAskSchema(c.text, catalog, names, null, unplaced, assignments),
  };
};
for (const c of CASES) {
  if (c.expect.intents) {
    const inv = invented(c.expect.intents);
    if (inv.length) die(1, `case ${c.id}: the reference intents name ${inv.join(", ")}`);
  }
}
const goBar = Math.ceil(CASES.length * 0.9);

/** One case's record: what was asked, what came back at each step, and every verdict. */
function recordOf(c, res, gen) {
  const reply = res.reply ?? null;
  const job = res.job ?? null;
  const final = res.error || gen?.error ? { ok: false, cls: res.got?.cls ?? "error", why: res.error ?? gen.error, scope: null, wrongScope: false } : APP || DRY ? grade(expectOf(c), fromReply(reply), c.text) : verdictOf(c, fromModelText(c, gen.text, !flag("no-repair")));
  const raw = gen?.text != null && !gen.error ? fromModelText(c, gen.text, false) : null;
  const fixed = raw ? fromModelText(c, gen.text, true) : null;
  const shown = APP || DRY ? fromReply(reply) : (fixed ?? raw)?.outcome;
  const intents = reply?.plan?.intents ?? (APP ? null : (fixed ?? raw)?.intents) ?? null;
  return {
    id: c.id,
    caseSha256: sha(JSON.stringify(c)),
    text: c.text,
    expect: expectOf(c),
    path: res.path,
    promptSha256: job ? sha(`${job.system}\n\n${job.user}`) : null,
    schemaSha256: job?.schema ? sha(JSON.stringify(job.schema)) : null,
    promptHash: res.offer?.promptHash ?? null,
    inputTokensEstimate: res.offer?.inputTokens ?? null,
    raw: gen?.text ?? null,
    parsed: gen?.text != null ? readAskIntents(gen.text) : null,
    repaired: fixed ? { intents: fixed.intents, notes: fixed.notes, changed: canon(fixed.intents) !== canon(raw.intents) } : null,
    reply: reply ? { source: reply.source ?? null, answer: reply.answer ?? null, error: reply.error ?? null, plan: reply.plan ? { rows: reply.plan.rows.map(rowOf), skipped: reply.plan.skipped.map(skipKey), notes: reply.plan.notes ?? [], intents: reply.plan.intents } : null } : null,
    final,
    rawVerdict: raw ? verdictOf(c, raw) : null,
    repairedVerdict: fixed ? verdictOf(c, fixed) : null,
    lenient: res.error || gen?.error ? false : lenient(expectOf(c), shown),
    intentsMatch: c.expect.intents && intents ? canon(intents) === canon(c.expect.intents) : null,
    ms: { generate: gen?.ms ?? null, route: res.routeMs ?? null, total: res.totalMs ?? null },
    tokens: gen?.usage ?? null,
    finishReason: gen?.finishReason ?? null,
    incomplete: gen?.finishReason === "length",
    cancelled: !!gen?.cancelled,
    error: res.error ?? gen?.error ?? null,
    needsModel: !!res.needsModel,
  };
}
const pct = (s) => `${s.correct} / ${s.of}`;
function printScores(s) {
  const ms = (x) => (x == null ? "-" : `${(x / 1000).toFixed(1)} s`);
  console.log(
    [
      `whole pipeline ${pct(s.wholePipeline)} · the route alone ${pct(s.deterministic)} · the model's cases ${pct(s.modelOnly)} (raw ${pct(s.rawModel)}, after repair ${pct(s.postRepair)}; repair fixed ${s.repair.improved}, broke ${s.repair.regressed})`,
      `plans ${pct(s.semanticPlan)} (students ${pct(s.population)}, courses ${pct(s.course)}, destinations ${pct(s.destination)}) · facts ${pct(s.factual)} · refusals ${pct(s.refusal)} · ask-backs ${pct(s.clarification)}`,
      `wrong-scope proposals ${s.wrongScope.count} / ${s.wrongScope.of} · errors ${s.errors} · cut off ${s.incomplete} · cancelled ${s.cancelled}`,
      `latency: load ${ms(s.latencyMs.load)} · generate p50 ${ms(s.latencyMs.generate.p50)} p95 ${ms(s.latencyMs.generate.p95)} · route p50 ${ms(s.latencyMs.route.p50)} p95 ${ms(s.latencyMs.route.p95)} · total p50 ${ms(s.latencyMs.total.p50)} p95 ${ms(s.latencyMs.total.p95)}`,
      `(diagnostic only, not correctness: the old lenient score ${pct(s.lenientDiagnostic)})`,
    ].join("\n"),
  );
}

if (DRY) {
  // 2026-10-31: every failure below fails the run (exit 1), a reference the schema rejects included; no GPU needed (CI)
  const failures = [];
  const fail = (c, why) => {
    failures.push(`#${c.id}: ${why}`);
    console.log(`✖ #${c.id}  ${c.text}\n       ${why}`);
  };
  console.log(`${CASES.length} ${SET} cases`);
  // 1. the references (the sets that have them), as a model's text: they pass the judge and the per-request schema,
  //    and each has a real row
  for (const c of CASES) {
    const ref = referenceText(c);
    if (!ref) continue;
    const job = jobOf(c);
    const v = verdictOf(c, fromModelText(c, ref, true));
    if (!v.ok) fail(c, `the reference fails its own judge: ${v.why}`);
    if (!fits(job.schema, ref)) fail(c, "the per-request schema rejects the reference");
    const realRows = !c.expect.intents || expand(c.expect.intents).rows.length > 0;
    if (!realRows && !skipOnlyOk[c.id] && SET === "dev") fail(c, "the reference skips only");
  }
  // 2. through the app: the route answers what it answers itself; an offer gets the reference as the browser's answer
  //    once the offer's schema accepted it (a set without references: the offer's schema must admit the reply's shape,
  //    and the case waits for a model run). 2026-10-31 review: a reference the schema rejects is never sent (constrained
  //    decoding could not emit it): the case is recorded as failed (schema_misfit) in the scores and in --out
  const records = [];
  for (const c of CASES) {
    let res;
    try {
      res = await viaApp(c, async (job) => {
        const ref = referenceText(c);
        if (!fits(job.schema, ref ?? shapeText(c))) return { error: "the offer's schema rejects the reference", cls: "schema_misfit" };
        return ref ? { text: ref, ms: 0 } : { skip: true };
      });
    } catch (e) {
      res = { path: "app", error: String(e) };
    }
    const r = recordOf(c, res, null);
    if (!r.needsModel) records.push(r);
    if (!r.needsModel && !r.final.ok) fail(c, `[${r.path}] ${r.final.why}`);
  }
  const waiting = CASES.length - records.length;
  const s = scoresOf(records);
  console.log(`\nanswered by the app with no model: ${records.filter((r) => r.path === "app").map((r) => `#${r.id}`).join(" ") || "none"}`);
  if (waiting) console.log(`${waiting} case(s) offered to the model, which this set has no reference answer for: they need a model run`);
  console.log("(dry: the reference answers stand in for the model, so the model's scores here say nothing about a model)");
  printScores(s);
  console.log(`dry: ${failures.length ? `FAIL (${failures.length})` : "pass"} · ${records.filter((r) => r.final.ok).length} / ${records.length} graded cases correct through the app`);
  if (opt("out", null)) writeFileSync(opt("out"), JSON.stringify({ ...meta, failures, scores: s, results: records }, null, 2));
  process.exit(failures.length ? 1 : 0);
}

// ---------- the browser ----------
const { chromium } = await import("playwright");
const models = flag("all") ? MODELS.map((m) => m.id) : opt("model", MODELS[0].id).split(",");
const url = `http://127.0.0.1:${PORT}/`;
// a persistent profile: a fresh context is like a private window, whose storage quota is too small for a 1–2 GB model
// ("QuotaExceededError"); the weights stay cached there
const launch = async () => {
  const options = { headless: !flag("headed"), args: ["--enable-unsafe-webgpu", "--ignore-gpu-blocklist"] };
  try {
    return await chromium.launchPersistentContext(profile, { channel: "chrome", ...options }); // the installed Chrome has the GPU drivers
  } catch {
    return chromium.launchPersistentContext(profile, options);
  }
};
const browser = await launch();
const shipped = new Set(LOCAL_MODELS.map((m) => m.id));
// the app's decoding (local-model.ts answer()): greedy, its output cap and context window, no thinking pass for Qwen3
// sampling is one variable at a time (2026-10-31): greedy by default, as the app decodes; --temperature / --top-p /
// --seed try Qwen3's recommended non-thinking sampling (0.7 / 0.8; WebLLM 0.2.86 has no top_k or min_p)
const num = (name) => (opt(name, null) === null ? undefined : Number(opt(name)));
const decodingOf = (model) => ({ temperature: num("temperature") ?? 0, ...(num("top-p") !== undefined ? { topP: num("top-p") } : {}), ...(num("seed") !== undefined ? { seed: num("seed") } : {}), maxTokens: LOCAL_MAX_OUTPUT, ctx: Number(opt("ctx", String(LOCAL_CONTEXT))), noThinking: /^Qwen3/.test(model), timeoutMs: Number(opt("timeout", "120")) * 1000 });
const out = { ...meta, profile: { dir: profile, port: PORT }, models: {} };
let refused = false;
try {
  const page = browser.pages()[0] ?? (await browser.newPage());
  await page.exposeFunction("spikeProgress", (m) => process.stdout.write(`\r${m.slice(0, 110).padEnd(110)}`));
  await page.goto(url);
  const gpu = await page.evaluate(() => window.spike.gpuInfo());
  out.browser = { version: browser.browser()?.version() ?? null, ...(await page.evaluate(() => window.spike.browserInfo())) };
  console.log(`WebGPU adapter: ${JSON.stringify(gpu)}`);
  const software = gpu.ok && (gpu.fallback || /swiftshader|llvmpipe|lavapipe|software|basic render/i.test(`${gpu.vendor} ${gpu.architecture} ${gpu.device} ${gpu.description}`));
  if (!gpu.ok) {
    console.error(`\n${gpu.why}. Run this on a machine with a GPU browser (Chrome on a Mac).`);
    process.exitCode = 2;
    refused = true;
  } else if (software) {
    console.error("\nThis is a software (fallback) WebGPU adapter: its timings and answers say nothing about the office's laptops. No score is recorded; try --headed, or another machine.");
    process.exitCode = 3;
    refused = true;
  } else {
    out.gpu = gpu;
    const resources = async () => ({ ...diskOf(profile), browser: await page.evaluate(() => window.spike.storage()) });
    for (const model of models) {
      console.log(`\n== ${model} (${MODELS.find((m) => m.id === model)?.download ?? "?"}) · ${SET} · ${APP ? "app path" : "direct"}`);
      const record = flag("prebuilt") ? null : (LOCAL_MODELS.find((m) => m.id === model)?.record ?? null);
      const decoding = decodingOf(model);
      const before = await resources();
      const cache = await page.evaluate(([m, r]) => window.spike.cacheState(m, r), [model, record]);
      // 2026-10-31: a download is refused with less than 6 GB free (a full disk evicts other sites' data, or fails halfway)
      if (cache === "cold" && before.freeBytes < MIN_FREE) {
        const why = `not downloaded: ${(before.freeBytes / 1024 ** 3).toFixed(1)} GB free, a download needs ${MIN_FREE / 1024 ** 3} GB`;
        console.error(why);
        out.models[model] = { refused: why, cache, decoding, resources: { before } };
        process.exitCode = 4;
        continue;
      }
      let load;
      try {
        load = await page.evaluate(([m, o]) => window.spike.load(m, o), [model, { ctx: decoding.ctx, record }]);
      } catch (e) {
        out.models[model] = { error: `load failed: ${e}`, cache, decoding, resources: { before, after: await resources() } };
        console.error(`\nload failed: ${e}`);
        continue;
      }
      const records = [];
      for (const c of CASES) {
        const t0 = performance.now();
        let gen = null;
        const answer = async (job) => {
          gen = await page.evaluate(([j, o]) => window.spike.generate(j, o), [job, decoding]).catch((e) => ({ text: "", ms: null, error: String(e) }));
          return gen;
        };
        let res;
        try {
          if (APP) res = await viaApp(c, answer);
          else {
            const job = jobOf(c);
            await answer(job);
            res = { path: "model", job };
          }
        } catch (e) {
          res = { path: "app", error: String(e) };
        }
        res.totalMs = Math.round(performance.now() - t0);
        records.push(recordOf(c, res, gen));
        // saved after every sentence: a long run that dies (the GPU, a closed window) keeps what it measured
        if (opt("out", null)) writeFileSync(`${opt("out")}.partial`, JSON.stringify({ ...out, partial: { model, load, decoding, results: records } }, null, 2));
      }
      process.stdout.write("\n");
      // the profile keeps the app's model and nothing else it measured, unless --keep-cache
      const evicted = !shipped.has(model) && !flag("keep-cache");
      if (evicted) await page.evaluate(([m, r]) => window.spike.evict(m, r), [model, record]);
      const after = await resources();
      const scores = scoresOf(records, load.ms);
      for (const r of records) console.log(`${r.final.ok ? "PASS" : "FAIL"}  #${String(r.id).padStart(3)} [${r.path}] ${r.ms.total != null ? `${(r.ms.total / 1000).toFixed(1)} s` : "   -  "}  ${r.text}\n      ${r.final.why}`);
      const go = scores.wholePipeline.correct >= goBar && scores.wrongScope.count === 0;
      console.log(`\n${model} (${SET}${SET === "dev" ? ", in-sample" : ""}, ${APP ? "app path" : "direct"}, ${load.cache ?? cache} cache):`);
      printScores(scores);
      console.log(`${go ? "GO" : "NO-GO"} on accuracy (bar ${goBar} / ${CASES.length} whole pipeline, and no wrong-scope proposal)`);
      console.log(`profile ${(before.profileBytes / 1024 ** 3).toFixed(2)} → ${(after.profileBytes / 1024 ** 3).toFixed(2)} GB${evicted ? " (this model deleted from it after the run)" : ""} · free ${(before.freeBytes / 1024 ** 3).toFixed(1)} → ${(after.freeBytes / 1024 ** 3).toFixed(1)} GB`);
      out.models[model] = { model: { id: model, quantization: model.match(/-(q\d\w+?)-MLC$/)?.[1] ?? null, ...load }, decoding, cache: load.cache ?? cache, go, scores, resources: { before, after, evicted }, results: records };
    }
  }
} finally {
  await browser.close();
  server.close();
}
if (opt("out", null) && !refused) {
  writeFileSync(opt("out"), JSON.stringify(out, null, 2));
  console.log(`written ${opt("out")}`);
}
