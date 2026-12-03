// The Groq smoke check for Ask (2026-11-14, EGM synthesis item 9): real calls to Groq's openai/gpt-oss-120b with the
// request Ask sends (ask-model.ts: the same system prompt, prompt layout, reply schema, options and output cap), on the
// test fixture's world only, never real students; since 2026-11-20 through the privacy layer (ask-privacy.ts), as Ask
// sends it. The app never reads this. The owner runs it with the key in their
// own shell, never in a file. The key is typed at a prompt that doesn't echo it, so it never lands in the shell's
// history file either (re-review 2: `GROQ_SMOKE_KEY=gsk_… node …` on the command line goes to ~/.bash_history):
//
//   read -rs GROQ_SMOKE_KEY && export GROQ_SMOKE_KEY             # bash: paste the key, then Enter
//   node scripts/groq-smoke.mjs                                    # each fixture once
//   node scripts/groq-smoke.mjs --runs 5                           # five times each, for the spread of output tokens
//   node scripts/groq-smoke.mjs --probe                            # and one request over the window, for the 413's count
//   unset GROQ_SMOKE_KEY
//   (PowerShell 5.1 or 7: $env:GROQ_SMOKE_KEY = [Net.NetworkCredential]::new('', (Read-Host 'Groq key' -AsSecureString)).Password;
//    node scripts/groq-smoke.mjs; Remove-Item Env:GROQ_SMOKE_KEY)
//
// Prints only each call's status, finish reason, usage and whether the reply parses against the request's schema, and
// the numbers to record in the plan with the date: the real tokenizer slack (Groq's prompt tokens over the chars/4
// estimate of the system, the prompt and the schema), the output tokens at low reasoning effort (their 95th percentile
// sets ASK_MAX_OUTPUT_TOKENS), whether best-effort json_schema takes the schema (a 400 whose code isn't
// json_validate_failed says not: then structuredOutputs false), and with --probe what Groq counts against its
// tokens-a-minute window (the 413's "Requested N" beside the estimate with and without the output cap). Never the key,
// a prompt or a reply. Paced by Groq's own rate-limit headers (8K tokens a minute on the free tier), so a run takes a
// minute or two.
// 2026-11-14 (re-review): Groq checks a structured reply itself, so a reply that ran out of max_tokens, or one outside
// the schema, comes back as a 400 json_validate_failed, never a 200 "length": that is one generated reply refused, not
// the schema, so it is counted apart (a cut-off one with the cut-offs, at the output cap in the percentile), and only
// another 400 says the schema isn't taken. Re-review 2: json_object mode (structuredOutputs false) would refuse a
// cut-off one too, since it isn't valid JSON, but it checks no schema, so one outside the schema would come back as a
// 200 for Ask's tolerant reader (readAskIntents): many of those are a reason to try it. A refusal prints only Groq's
// error type and code, never its message or failed_generation, which can carry the generated text.
import "../src/lib/ts-resolve.mjs";

const KEY = process.env.GROQ_SMOKE_KEY?.trim() ?? "";
if (!KEY.startsWith("gsk_")) {
  console.error("Set GROQ_SMOKE_KEY to the Groq key (gsk_…) in this shell first; it is never printed or written anywhere.");
  process.exit(2);
}
const argv = process.argv.slice(2);
const RUNS = Math.max(1, Number(argv[argv.indexOf("--runs") + 1]) || 1);
const PROBE = argv.includes("--probe");

const { generateText } = await import("ai");
const { createGroq } = await import("@ai-sdk/groq");
const { z } = await import("zod");
const fx = await import("../src/lib/advisor-fixture.mjs");
const { devWorld } = await import("./webgpu-spike/overlay.mjs");
const AA = await import("../src/lib/assistant-ask.ts");
const { catalogFromDataset } = await import("../src/lib/assistant-plan.ts");
const { namesInRequest } = await import("../src/lib/ask-plan.ts");
const { hardConflicts } = await import("../src/lib/final-check.ts");
const { ASK_MAX_OUTPUT_TOKENS, estimateTokens } = await import("../src/lib/assistant-limits.ts");
const M = await import("../src/lib/ask-model.ts");
const { ASK_PROVIDERS } = await import("../src/lib/ask-providers.ts");
const { openPrivacyCall, PRIVACY_SYSTEM_NOTE } = await import("../src/lib/ask-privacy.ts");

// ---------- the fixtures: Ask's own request, built as the route builds it ----------
/** The dev world (the spike's) with `extra` more BIDA students unplaced in 95-891, for a program-wide question. */
function world(extra) {
  const { dataset: ds, assignments, unplaced } = devWorld(fx);
  for (let i = 0; i < extra; i++) {
    const id = `x2${String(i).padStart(7, "0")}`;
    ds.students.push({ andrewId: id, program: "BIDA" });
    unplaced.push([id, "95-891", "no seat in a section that fits their other courses"]);
  }
  return { ds, assignments, unplaced };
}
function build(name, request, extra = 0) {
  const { ds, assignments, unplaced } = world(extra);
  const catalog = catalogFromDataset(ds);
  const programs = [...new Set(ds.students.map((s) => s.program))];
  const programOf = new Map(ds.students.map((s) => [s.andrewId, s.program]));
  const context = AA.askContextLines({
    programs: programs.map((p) => {
      const ids = new Set(ds.students.filter((s) => s.program === p).map((s) => s.andrewId));
      const open = unplaced.filter((u) => ids.has(u[0]));
      return { name: p, students: ids.size, placed: ids.size - new Set(open.map((u) => u[0])).size, unplaced: open.length };
    }),
    conflicts: hardConflicts(ds, assignments).length,
    unplaced: unplaced.map((u) => ({ course: u[1], reason: u[2], program: programOf.get(u[0]) ?? "other" })),
  });
  const names = namesInRequest(request, ds.students);
  // 2026-11-20: through the privacy layer, as ask-model.ts sends it (ask-privacy.ts): the fixture's students as per-call
  // tokens, the note in front of the system prompt. The fixture is synthetic either way; this keeps the request the same
  const priv = openPrivacyCall({ students: ds.students, typed: [request], catalog });
  const prompt = priv.scrubText(AA.staffAskPrompt(request, catalog, unplaced, assignments, context, names));
  const schema = priv.scrubSchema(AA.requestAskSchema(request, catalog, names, null, unplaced, assignments));
  const system = `${PRIVACY_SYSTEM_NOTE}\n${priv.scrubText(AA.STAFF_SYSTEM)}`;
  for (const t of [system, prompt, JSON.stringify(schema)]) priv.assertClean(t);
  const estimate = estimateTokens(system) + estimateTokens(prompt);
  return { name, system, prompt, schema, estimate, withSchema: estimate + estimateTokens(JSON.stringify(schema)), cap: M.askInputCap("groq", schema) };
}
/** The question with as many more students as keep the estimate with the schema at or under `target` tokens. */
function sized(name, request, target) {
  let lo = 0;
  let hi = 4000;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (build(name, request, mid).withSchema <= target) lo = mid;
    else hi = mid - 1;
  }
  return build(name, request, lo);
}
const PROGRAM_WIDE = "Which BIDA students are still unplaced, and in which courses?";
const FIXTURES = [
  build("a group move", "move every MAM student in 95-703 A to 95-703 C"),
  build("a question", "which 95-703 sections are closest to full?"),
  // 100 tokens inside the window Ask allows Groq (askInputCap, the schema counted)
  sized("a program-wide question near the window", PROGRAM_WIDE, M.askInputCap("groq") - 100),
];

// ---------- one call, as ask-model.ts makes it (no retry: this measures) ----------
let limits = { remaining: null, resetMs: 0 };
const msOf = (v) => {
  // Groq's reset headers read like "7.66s", "1m2.5s" or "350ms"
  if (!v) return 0;
  let ms = 0;
  for (const [, n, unit] of String(v).matchAll(/([\d.]+)(ms|m|s|h)/g)) ms += Number(n) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[unit];
  return ms;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function callOnce(f) {
  const need = Math.ceil(f.withSchema * M.ASK_TOKENIZER_SLACK) + ASK_MAX_OUTPUT_TOKENS + 300;
  if (limits.remaining !== null && limits.remaining < need) await sleep(limits.resetMs + 500);
  let status = null;
  let headers = {};
  const seen = async (input, init) => {
    const res = await fetch(input, init);
    status = res.status;
    headers = Object.fromEntries(res.headers.entries());
    return res;
  };
  try {
    const r = await generateText({
      model: createGroq({ apiKey: KEY, fetch: seen })(ASK_PROVIDERS.groq.model),
      maxOutputTokens: ASK_MAX_OUTPUT_TOKENS,
      system: f.system,
      prompt: f.prompt,
      output: M.replyOutput(f.schema),
      providerOptions: M.GROQ_OPTIONS,
      maxRetries: 0,
      timeout: 60_000,
    });
    return { status, headers, finish: r.finishReason, usage: r.usage, text: r.text };
  } catch (e) {
    return { status: status ?? e?.statusCode ?? null, headers, error: e };
  } finally {
    const remaining = Number(headers["x-ratelimit-remaining-tokens"]);
    limits = { remaining: Number.isFinite(remaining) ? remaining : null, resetMs: Math.max(msOf(headers["x-ratelimit-reset-tokens"]), Number(headers["retry-after"] ?? 0) * 1000) };
  }
}
/** Whether the text parses against the request's schema, and as what; never the text. */
function parses(text, schema) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return "no (not JSON)";
  }
  const kind = Array.isArray(json?.intents) ? "intents" : typeof json?.answer === "string" ? "answer" : typeof json?.error === "string" ? "error" : "something else";
  return z.fromJSONSchema(schema).safeParse(json).success ? `yes (${kind})` : `no (${kind}, outside the schema)`;
}
/** The numbers in a refusal's message (Groq's 413 and 429 name its window's limit, what was requested and used); never
 *  its words. */
const numbersOf = (e) =>
  Object.fromEntries(
    ["Limit", "Requested", "Used"].flatMap((k) => {
      const m = new RegExp(`${k} (\\d+)`).exec(String(e?.message ?? ""));
      return m ? [[k.toLowerCase(), Number(m[1])]] : [];
    }),
  );
/** Groq's error type and code from a refusal's raw body (e.g. invalid_request_error, json_validate_failed), and whether
 *  its failed_generation is the fixed text of a reply that ran out of max_tokens; never the message or the generation. */
function groqError(e) {
  try {
    const b = JSON.parse(e?.responseBody ?? "")?.error ?? {};
    return { type: b.type ?? null, code: b.code ?? null, cutOff: /max completion tokens reached before generating a valid document/i.test(String(b.failed_generation ?? "")) };
  } catch {
    return { type: null, code: null, cutOff: false };
  }
}
const n = (v) => (typeof v === "number" ? v.toLocaleString("en-US") : "?");

// ---------- the run ----------
console.log(`Groq ${ASK_PROVIDERS.groq.model}, output cap ${ASK_MAX_OUTPUT_TOKENS}, ${RUNS} run(s) per fixture; nothing below is a prompt, a reply or the key.`);
const done = [];
for (const f of FIXTURES) {
  for (let run = 1; run <= RUNS; run++) {
    let r = await callOnce(f);
    if (r.status === 429) r = await callOnce(f); // paced by its retry-after; once
    const label = `${f.name} #${run}: estimate ${n(f.estimate)} (${n(f.withSchema)} with the schema; Groq's window takes ${n(f.cap)})`;
    if (r.error) {
      const { type, code, cutOff } = groqError(r.error);
      console.log(`${label} · HTTP ${r.status ?? "none"} ${r.error?.name ?? ""} ${JSON.stringify({ ...numbersOf(r.error), type, code })}${cutOff ? " · cut off at the output cap" : ""}`);
      done.push({ f, r });
      continue;
    }
    const inTokens = r.usage.inputTokens ?? null;
    const slack = inTokens ? inTokens / f.withSchema : null;
    console.log(`${label} · HTTP ${r.status} ${r.finish} · prompt ${n(inTokens)} tokens (slack ${slack ? slack.toFixed(2) : "?"}) · output ${n(r.usage.outputTokens)} (reasoning ${n(r.usage.outputTokenDetails?.reasoningTokens ?? r.usage.reasoningTokens)}) · parses: ${r.text ? parses(r.text, f.schema) : "no (empty)"}`);
    done.push({ f, r, slack });
  }
}
if (PROBE) {
  // about 7,300 tokens of prompt: over 8,000 with the output cap, under it without, so Groq's answer tells whether it
  // counts the cap up front (a 413 names what it counted: "Requested N"); a slack over 1.09 is over either way
  const f = sized("over the window", PROGRAM_WIDE, 7300);
  const r = await callOnce(f);
  const got = r.error ? numbersOf(r.error) : {};
  console.log(`probe: estimate ${n(f.estimate)} (${n(f.withSchema)} with the schema, ${n(f.withSchema + ASK_MAX_OUTPUT_TOKENS)} with the output cap) · HTTP ${r.status ?? "none"}${r.error ? ` · Groq counted ${n(got.requested)} against a limit of ${n(got.limit)}` : ` · accepted: prompt ${n(r.usage?.inputTokens)} tokens, so the output cap isn't counted up front`}`);
}

// ---------- the summary, for the plan ----------
const ok = done.filter((d) => !d.r.error);
const invalid = done.filter((d) => d.r.error && groqError(d.r.error).code === "json_validate_failed");
const truncated = invalid.filter((d) => groqError(d.r.error).cutOff);
const refused = done.filter((d) => d.r.status === 400 && groqError(d.r.error).code !== "json_validate_failed");
const slacks = ok.map((d) => d.slack).filter((s) => s !== null);
// a reply Groq refused for running out of max_tokens used the whole cap: counted at it, so the percentile isn't low
const outs = [...ok.map((d) => d.r.usage.outputTokens ?? 0), ...truncated.map(() => ASK_MAX_OUTPUT_TOKENS)].sort((a, b) => a - b);
const p95 = outs.length ? outs[Math.min(outs.length - 1, Math.ceil(outs.length * 0.95) - 1)] : null;
console.log("");
console.log(`calls: ${done.length}, answered ${ok.length}; statuses ${JSON.stringify(Object.fromEntries([...new Set(done.map((d) => d.r.status))].map((s) => [s, done.filter((d) => d.r.status === s).length])))}`);
console.log(`best-effort json_schema taken: ${refused.length ? `NO (${refused.length} 400s that aren't json_validate_failed, codes ${JSON.stringify(refused.map((d) => groqError(d.r.error).code))}: try structuredOutputs false)` : "yes (no 400 but json_validate_failed)"}`);
console.log(`replies Groq refused itself (400 json_validate_failed): ${invalid.length}, ${truncated.length} of them cut off at the output cap, ${invalid.length - truncated.length} outside the schema; json_object mode (structuredOutputs false) would refuse the cut-off ones too, but it checks no schema, so the outside-schema ones would come back as 200s for readAskIntents: many of those are a reason to try it`);
console.log(`tokenizer slack (Groq's prompt tokens / the estimate with the schema): max ${slacks.length ? Math.max(...slacks).toFixed(2) : "?"}, mean ${slacks.length ? (slacks.reduce((a, b) => a + b, 0) / slacks.length).toFixed(2) : "?"} (Ask allows ${M.ASK_TOKENIZER_SLACK})`);
console.log(`output tokens at low reasoning effort: 95th percentile ${n(p95)}, max ${n(outs.at(-1))} of the ${ASK_MAX_OUTPUT_TOKENS} cap (the cut-off 400s counted at it); cut off: ${ok.filter((d) => d.r.finish === "length").length + truncated.length} (${truncated.length} as Groq's 400)`);
