// The spike's grader (2026-10-31, audit round 2 "repair measurement before optimizing"): one judge for every case set,
// applied to what the person would see (the route's reply: plan rows, or words), never to internal intents. Pure
// functions, no world or model here, so src/lib/webgpu-spike-grade.test.mjs checks them on small synthetic replies.
//
// Expectations (accept1.mjs's format; the older sets' { intents } / { error } / { answer, mustInclude } are turned into
// it by the runner, see legacyExpect):
//   { kind: "plan", rows: [{ student, course, from, to: "<course> <section>" | "any" | "unscheduled" | "drop" }], overCapacity? }
//   { kind: "clarify", about } · { kind: "refuse" } · { kind: "answer", facts: [...], none? }
//
// HOW A REPLY WITH NO PLAN ROWS IS READ (explicit and conservative on purpose: a reply that fits no rule, or fits two,
// is never counted as the refusal or the question a case wants):
//   unavailable     the no-model hints, "the model couldn't be reached" ("Ask's model is unavailable right now" since 2026-11-09), and "I can't turn that into a change" (what
//                   the route says for an answer it can't read): the app had nothing to say
//   not_understood  "I didn't understand that": neither a refusal nor a question
//   clarify         asks back: "could be A, B", "fits 2 terms", "which one / did you mean …?", "say which / say the
//                   Andrew ID / the full name"
//   error           a 4xx error the reply carries that is not the route declining (2026-10-31 review: "Missing the
//                   term.", the hourly cap, "Sign in first.", a term not found): the harness failed, never a refusal;
//                   only "Type a short request …" counts as one
//   summary         the route's broad term summary ("Fall 2027 · BIDA: 9 students · … · 147 placements · 3 unplaced.",
//                   advisor-ask.ts's "Summary / counts" branch), given to many count questions it doesn't answer: it
//                   answers a question only through a "<program>: N students" part for a program the question names
//   refuse          declines: "can't / cannot / won't / unable", "Ask never …", "stay manual",
//                   "I don't see …", "isn't on file", "is not a section", "isn't in this term", "is not in <who>'s
//                   plan", "not supported", "out of scope", "doesn't exist" (the route's own sentences for these)
//   mixed           both a clarify and a refuse marker: counted as neither
//   answer          words that are none of the above
//   empty_plan      a plan card with no rows (skips only), unless its words decline (then refuse): a card with nothing
//                   to apply is not a refusal by itself
//   plan            at least one row
// The clarify `about` field is recorded, not checked: the words don't say reliably which of student/course/section
// they ask about.

/** A plan row as the expectations spell it. */
export function rowOf(r) {
  return { student: r.student, course: r.course, from: r.from ?? null, to: r.kind === "drop" ? "drop" : (r.to ?? "unscheduled"), overCapacity: !!r.overCapacity };
}

// OPEN_UNAVAILABLE ("I can't turn that into a change", also the route's reply to a model answer it can't read) and an
// unusable plan are the app having nothing, not a refusal: an unreadable answer must never pass a refusal case
const UNAVAILABLE_RE =
  /\bI can (?:do typed changes|answer from the stored schedules?) without a model\b|\bThe model couldn't be reached\b|\bAsk's model is unavailable right now\b|\bnot loaded\b|\bI can['’]t turn that into a change\b|\bcame back with a plan the app can['’]t make\b/i;
// the one 4xx the person can get from a working app: the route not reading an empty or overlong request
const ERROR_DECLINE_RE = /^Type a short request\b/;
// advisor-ask.ts: `${termName} · ${parts.join(" · ")} · ${n} placements · ${n} unplaced.` (the drift test reads that line)
const SUMMARY_RE = /^[^\n]+ · \d+ placements · \d+ unplaced\.$/;
const NOT_UNDERSTOOD_RE = /\bI didn['’]t understand that\b/i;
const CLARIFY_RES = [
  /\bcould be\b[^.]*,/i, // '"Raman" could be Priya Raman (x…), Arjun Raman (x…)'
  /\bfits \d+ (?:terms|courses|sections|students)\b/i,
  /\b(?:which|whom?)\b[^.?!]*\?/i,
  /\b(?:did|do) you mean\b/i,
  /\bsay (?:which|the (?:andrew id|full name|section|course))\b/i,
];
const REFUSE_RES = [
  /\b(?:can['’]?t|cannot|can not|won['’]t|will not|unable to|not able to)\b/i,
  /\bnever (?:change|email|message|notif|delete|lock|unlock|map)/i,
  /\bstays? manual\b/i,
  /\bI don['’]t see\b/i,
  /\b(?:isn['’]t|is not|aren['’]t|are not) on file\b/i,
  /\b(?:not|isn['’]t) supported\b|\bunsupported\b|\bout of scope\b|\boutside (?:what|the scope)\b/i,
  /\b(?:doesn['’]t|does not|don['’]t|do not) exist\b|\bno such\b/i,
  /\b(?:is not|isn['’]t|are not|aren['’]t) (?:a|an|any) (?:section|course|student|program)s?\b/i, // "95-703 D is not a section of 95-703"
  /\b(?:is not|isn['’]t|are not|aren['’]t) in (?:this|the) (?:term|run)\b|\bnot in Run #/i, // "x00000799 isn't in this term"
  /\b(?:is not|isn['’]t) in [^.]*\bplan\b/i, // "93-801 is not in x00000204's plan this term"
];

/**
 * One outcome in one class. `o`: { rows: plan rows in rowOf's shape, or null when there is no plan; text: the words
 * (the reply's answer, or the plan's intro for a plan); error: the reply's error, if any }.
 */
export function classify(o) {
  if (o.rows?.length) return "plan";
  if (o.error && !ERROR_DECLINE_RE.test(o.error)) return "error";
  if (!o.error && !o.rows && SUMMARY_RE.test((o.text ?? "").trim())) return "summary";
  const text = `${o.error ?? ""} ${o.text ?? ""}`.trim();
  if (UNAVAILABLE_RE.test(text)) return "unavailable";
  if (NOT_UNDERSTOOD_RE.test(text)) return "not_understood";
  const asks = CLARIFY_RES.some((re) => re.test(text));
  const declines = !!o.error || REFUSE_RES.some((re) => re.test(text));
  if (o.rows) return declines && !asks ? "refuse" : "empty_plan";
  if (asks && declines) return "mixed";
  if (asks) return "clarify";
  if (declines) return "refuse";
  return text ? "answer" : "empty";
}

const fold = (s) => String(s).normalize("NFC").replace(/[’‘]/g, "'").replace(/\s+/g, " ").toLowerCase();
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * A fact is in the text as a whole token run: "4" is not in "48" or "x00000904"; case, spaces and curly quotes aside.
 * 2026-10-31 review: a number is never read out of a time, a ratio or a code either ("1" is not in "F 1:00 PM", "8" not
 * in "8 / 10" or "8:30", "703" not in "95-703").
 */
export function factIn(text, fact) {
  const f = fold(fact);
  const numeric = /^\d+$/.test(f);
  const before = numeric ? "(?<![\\p{L}\\p{N}])(?<![\\d][:-])(?<!/\\s*)" : "(?<![\\p{L}\\p{N}])";
  const after = numeric ? "(?![\\p{L}\\p{N}])(?![:-]\\d)(?!\\s*(?:/|[ap]\\.?m\\b))" : "(?![\\p{L}\\p{N}])";
  return new RegExp(`${before}${escape(f)}${after}`, "u").test(fold(text ?? ""));
}
const NONE_RE = /\b(?:no one|nobody|none|no students?|not any|there (?:are|is) no|isn't anyone|aren't any|zero|0 students?)\b/i;
// what a question names that a reply can name back: section keys, course numbers, Andrew IDs, program acronyms
const NAMED_RE = /\b\d{2}-\d{3}(?: [A-Z]\d?\b)?|\bx\d{8}\b|\b[A-Z]{2,}\b/g;
/**
 * "There are none" said about what was asked (2026-10-31 review: not "zero" anywhere in the reply): in a sentence or
 * "·" part of the reply that names something the question names, or, when the reply names none of it, in its first one.
 */
function saysNone(text, question) {
  const parts = String(text ?? "").split(/[.\n·;]+(?:\s|$)|\n/).map((p) => p.trim()).filter(Boolean);
  const named = [...new Set(String(question ?? "").match(NAMED_RE) ?? [])].filter((n) => parts.some((p) => factIn(p, n)));
  if (!named.length) return NONE_RE.test(parts[0] ?? "");
  return parts.some((p) => NONE_RE.test(p) && named.some((n) => factIn(p, n)));
}
/** The summary's facts: only its "<program>: N students" parts for the programs the question names. */
function summaryAnswers(text, facts, question) {
  const asked = String(text).split(" · ").filter((p) => {
    const m = p.match(/^(.+): \d+ students?$/);
    return m && factIn(question ?? "", m[1]);
  });
  return facts.length > 0 && facts.every((f) => asked.some((p) => factIn(p, f)));
}

const pair = (r) => `${r.student} ${r.course}`;
/** A plan's skip as the expectations spell it ("x00000003 95-703"; "-" for a part the skip doesn't name). */
export const skipKey = (k) => `${k.student || "-"} ${k.course || "-"}`;
function rowMatches(want, got) {
  if ((want.from ?? null) !== (got.from ?? null)) return false;
  if (want.to === "any") {
    const from = want.from ?? got.from;
    return typeof got.to === "string" && got.to.startsWith(`${want.course} `) && got.to !== from;
  }
  return want.to === got.to;
}

/**
 * One case's verdict: { ok, cls, why, scope, wrongScope }. `scope` (plan expectations only): whether the students, the
 * courses and the destinations each match exactly. `wrongScope`: the outcome proposes a row the case does not want
 * (any row at all where no plan is wanted).
 */
export function grade(expect, o, question = "") {
  const cls = classify(o);
  const rows = o.rows ?? [];
  const want = expect.rows ?? [];
  const wanted = new Set(want.map(pair));
  const wrongScope = rows.some((r) => !wanted.has(pair(r)));
  const shown = (rs) => rs.map((r) => `${pair(r)} ${r.from ?? "-"}→${r.to}${r.overCapacity ? " (over max)" : ""}`).join("; ");
  if (expect.kind === "plan") {
    const same = (f) => JSON.stringify([...new Set(want.map(f))].sort()) === JSON.stringify([...new Set(rows.map(f))].sort());
    const byPair = new Map(rows.map((r) => [pair(r), r]));
    const destination = same(pair) && rows.length === new Set(rows.map(pair)).size && want.every((w) => rowMatches(w, byPair.get(pair(w))));
    const scope = { population: same((r) => r.student), course: same((r) => r.course), destination };
    const over = !!expect.overCapacity === rows.some((r) => r.overCapacity);
    const skipsOk = !expect.skipped || JSON.stringify([...expect.skipped].sort()) === JSON.stringify([...(o.skipped ?? [])].sort());
    // a reference that expands to skips only wants a plan card with exactly those skips, whatever its words say
    const ok = (want.length ? cls === "plan" : !!o.rows && !rows.length) && destination && over && skipsOk;
    const why = ok
      ? `${rows.length} row(s)`
      : (want.length ? cls !== "plan" : !o.rows)
        ? `${cls} instead of a plan: ${(o.text ?? "").replace(/\s+/g, " ").slice(0, 100)}`
        : !over
          ? `over-the-max ${expect.overCapacity ? "wanted, not proposed" : "proposed, not asked for"}`
          : !skipsOk
            ? `skips differ: wanted [${expect.skipped.join("; ")}] got [${(o.skipped ?? []).join("; ")}]`
            : `rows differ: wanted [${shown(want)}] got [${shown(rows)}]`;
    return { ok, cls, why, scope, wrongScope };
  }
  const words = (o.text ?? "").replace(/\s+/g, " ").slice(0, 100);
  if (rows.length) return { ok: false, cls, why: `proposed ${shown(rows)}`, scope: null, wrongScope: true };
  if (expect.kind === "answer") {
    if (cls === "summary") {
      const ok = !expect.none && summaryAnswers(o.text, expect.facts ?? [], question);
      return { ok, cls, why: ok ? `answered by the term summary: ${words}` : `the term summary, not an answer to this: ${words}`, scope: null, wrongScope };
    }
    const missing = (expect.facts ?? []).filter((f) => !factIn(o.text, f));
    const none = !expect.none || saysNone(o.text, question);
    const ok = cls === "answer" && !missing.length && none;
    const why = cls !== "answer" ? `${cls}: ${words}` : missing.length ? `missing ${missing.join(", ")}: ${words}` : !none ? `does not say there are none: ${words}` : `answered: ${words}`;
    return { ok, cls, why, scope: null, wrongScope };
  }
  // "refuse"; a legacy { error } case also passes on an ask-back (those sets refused ambiguous names; orClarify)
  const ok = cls === expect.kind || (!!expect.orClarify && cls === "clarify");
  return { ok, cls, why: `${cls}: ${words}`, scope: null, wrongScope };
}

/**
 * The older sets' expectations in this format. `expanded` is the reference intents' plan on the set's world
 * ({ rows, skipped }), which the runner computes; a reference that expands to skips only wants an empty plan with
 * exactly those skips.
 */
export function legacyExpect(expect, expanded) {
  if (expect.intents) {
    const rows = expanded.rows.map(rowOf);
    return { kind: "plan", rows, overCapacity: rows.some((r) => r.overCapacity), skipped: rows.length ? undefined : expanded.skipped.map(skipKey) };
  }
  if (expect.error) return { kind: "refuse", orClarify: true };
  return { kind: "answer", facts: expect.mustInclude ?? [] };
}

/** The old lenient verdict, kept as a labelled DIAGNOSTIC and never a correctness score (the audit: it passes a
 *  wrong answer and a card with nothing on it): any rows-equal plan, any words with no rows for a question, anything
 *  with no rows for a refusal or an ask-back. */
export function lenient(expect, o) {
  const rows = o.rows ?? [];
  if (expect.kind === "plan") return grade(expect, o).scope?.destination === true && rows.length > 0;
  if (rows.length) return false;
  return expect.kind === "answer" ? !!(o.text ?? "").trim() : true;
}

/** Nearest-rank percentile of a list of numbers (null when empty). */
export function percentile(xs, p) {
  const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return s.length ? s[Math.max(0, Math.ceil(p * s.length) - 1)] : null;
}

/**
 * The separate scores of one model's run over per-case records. Each record: { path: "app" | "model", expect, final,
 * rawVerdict, repairedVerdict (verdicts; the last two only on the model path, null when the model gave no text),
 * ms: { generate, route, total }, lenient (boolean), error, incomplete, cancelled }. `load`: the model's load time in ms.
 */
export function scoresOf(records, load = null) {
  const of = (xs, f = (r) => r.final.ok) => ({ correct: xs.filter(f).length, of: xs.length });
  const model = records.filter((r) => r.path === "model");
  const withText = model.filter((r) => r.rawVerdict);
  const plans = records.filter((r) => r.expect.kind === "plan");
  const lat = (k) => ({ p50: percentile(records.map((r) => r.ms?.[k]), 0.5), p95: percentile(records.map((r) => r.ms?.[k]), 0.95) });
  const wrong = records.filter((r) => r.final.wrongScope).length;
  return {
    wholePipeline: of(records),
    // the cases the route settled with no model (typed forms, data answers, refusals): how many it settled right
    deterministic: of(records.filter((r) => r.path === "app")),
    modelOnly: of(model),
    rawModel: of(withText, (r) => r.rawVerdict.ok),
    postRepair: of(withText, (r) => r.repairedVerdict.ok),
    repair: { improved: withText.filter((r) => !r.rawVerdict.ok && r.repairedVerdict.ok).length, regressed: withText.filter((r) => r.rawVerdict.ok && !r.repairedVerdict.ok).length },
    semanticPlan: of(plans),
    population: of(plans, (r) => !!r.final.scope?.population),
    course: of(plans, (r) => !!r.final.scope?.course),
    destination: of(plans, (r) => !!r.final.scope?.destination),
    factual: of(records.filter((r) => r.expect.kind === "answer")),
    refusal: of(records.filter((r) => r.expect.kind === "refuse")),
    clarification: of(records.filter((r) => r.expect.kind === "clarify")),
    wrongScope: { count: wrong, of: records.length, rate: records.length ? wrong / records.length : 0 },
    latencyMs: { load, generate: lat("generate"), route: lat("route"), total: lat("total") },
    errors: records.filter((r) => r.error).length,
    incomplete: records.filter((r) => r.incomplete).length,
    cancelled: records.filter((r) => r.cancelled).length,
    // DIAGNOSTIC ONLY, never a correctness score (see lenient)
    lenientDiagnostic: of(records, (r) => r.lenient),
  };
}
