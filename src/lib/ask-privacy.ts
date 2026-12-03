// Server only (2026-11-20; the owner's privacy design of 2026-11-19 late, SEC-009). What a hosted model is allowed to
// see of a student: nothing that names one. Before any call to a hosted provider (ask-model.ts apiModelCall, the one
// place that reaches one), every roster Andrew ID, full name and email, and any name a person typed that the term
// does not hold, is replaced by a random per-call token (S_4821) or a neutral word ("a student"). The map from token
// to Andrew ID lives in the # private fields of one PrivacyCall object for that call only: it is never stored, logged,
// returned, put in an error or sent to the browser, and it is dropped when the call returns. Tokens are drawn at
// random for each hosted call. A browser offer can reconstruct its own tokens on replay from its nonce. The model's
// reply is mapped back here; a token that was never issued, or a raw roster ID or full name in the reply, is refused.
// Pure: no Firestore, no network. node:test runs it.
import { createHmac, randomInt } from "node:crypto";
import { looksLikeAndrewId } from "./advisor-ask";
import { NOT_A_PERSON, resolvePeople, type AskWorld, type Person } from "./ask-resolve";

/** Any token-shaped text: wider than what is issued, so every token-like word in a reply is checked. */
export const PRIVACY_TOKEN_RE = /\bS_\d{3,7}\b/gi;
/** Put in front of the system prompt of every hosted call. */
export const PRIVACY_SYSTEM_NOTE = "Students appear only as tokens like S_4821. Use a token exactly as given. Never write a name, an Andrew ID or an email.";

/** The people one call may name: the roster(s) the prompt is built from, and the free text a person typed. `catalog`
 *  and `keep`: course titles and short names, programs and rooms, which are never read as a person's name. */
export interface AskPeople {
  students: readonly { andrewId: string; name?: string | null; program?: string }[];
  typed?: readonly string[];
  catalog?: AskWorld["catalog"];
  keep?: readonly string[];
}

export type AskPrivacyWhy = "forged_token" | "raw_identity" | "unsent";
const PRIVACY_TEXT: Record<AskPrivacyWhy, string> = {
  forged_token: "The model's answer named a student it was not given.",
  raw_identity: "The model's answer named a student it was not given.",
  unsent: "A student's details were still in the prompt, so nothing was sent.",
};
/** A call refused by the privacy layer. Its message names no ID, name, token or map entry. */
export class AskPrivacyError extends Error {
  readonly code = "ask_privacy";
  readonly why: AskPrivacyWhy;
  constructor(why: AskPrivacyWhy) {
    super(PRIVACY_TEXT[why]);
    this.name = "AskPrivacyError";
    this.why = why;
  }
}
/** By its code, not instanceof (a dev reload evaluates this module again, with a class of its own). */
export const isAskPrivacyError = (err: unknown): err is AskPrivacyError => (err as { code?: unknown } | null)?.code === "ask_privacy";

type Hooks = { privacyToken?: (andrewId: string) => string };
/** Tests only (NODE_ENV=test, the same seam as groqBaseUrl): fixed tokens, so a canned reply can name them. */
const hooks = (): Hooks | undefined => (process.env.NODE_ENV === "test" ? (globalThis as { __schedulerTestHooks?: Hooks }).__schedulerTestHooks : undefined);

/** Accents folded, lower case: how names are compared. */
const fold = (s: string): string => s.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const words = (s: string): string[] => s.trim().split(/\s+/).filter(Boolean);
/** Whole words, any run of spaces between them. */
const phraseRe = (ws: readonly string[]): string => ws.map(esc).join("\\s+");
const L = "[\\p{L}\\p{N}]";

/** Words that start a sentence or name no one, beside the resolver's NOT_A_PERSON: a capitalised pair with one of them
 *  is not read as a name ("Move Maxie", "How Washington Works"). */
const NOT_A_NAME = new Set([
  ...NOT_A_PERSON,
  "move", "put", "place", "swap", "switch", "drop", "add", "assign", "give", "get", "enroll", "transfer", "shift", "send", "waive", "fix", "lock", "unlock", "undo",
  "what", "why", "how", "when", "where", "is", "are", "was", "were", "does", "do", "did", "can", "could", "should", "would", "will", "show", "list", "tell", "find", "check", "explain",
  "saturday", "sunday", "mon", "tue", "wed", "thu", "fri", "sat", "sun",
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
  "mr", "ms", "mrs", "mx", "dr", "prof", "professor", "section", "room", "hall", "building", "program", "mini", "ask", "ok", "okay", "thanks", "hi", "hello",
]);

/** Lower-case name words a person may type as plain English ("mark final", "will move"): read as a student's first
 *  name or surname only when typed with a capital (review 2026-11-20). */
const COMMON_LOWER = new Set(["will", "mark", "bill", "rose", "grace", "hope", "joy", "faith", "art", "chase", "dean", "drew", "guy", "jack", "page", "ray", "sky", "summer", "winter", "autumn", "dawn", "lane", "hunter", "frank", "earnest", "rich", "sterling", "major", "young", "long", "short", "white", "black", "green", "brown", "gray", "grey", "king", "case", "cash", "price", "may", "june"]);

interface Roster {
  /** lower-cased Andrew ID → the Andrew ID as stored */
  ids: Map<string, string>;
  /** [regex source, Andrew ID] for each full-name form, longest first. `single`: a name stored as one word (review
   *  2026-11-20), matched as a whole word typed with a capital, with `capRe` (accents folded, case kept) for the last
   *  check. */
  names: { re: RegExp; andrewId: string; plain: string; last: string; single?: RegExp }[];
  /** folded first name or surname → the students whose name holds it (3 letters or more, never a course, program,
   *  room or common word): what typed text is read for */
  nameWords: Map<string, Set<string>>;
  /** Andrew ID → the folded words of that student's name */
  wordsOf: Map<string, string[]>;
}

/** The words of a stored name, folded ("García-Lee" gives garcia and lee). */
const nameWordsOf = (name: string): string[] => fold(name).match(/[\p{L}'’]+/gu)?.map((w) => w.replace(/^['’]+|['’]+$/g, "")).filter(Boolean) ?? [];
/** A whole word whose first letter is a capital and whose other letters are any case. */
function capWordSrc(word: string): string {
  const [first, ...rest] = [...word];
  return esc(first.toUpperCase()) + rest.map((c) => (c.toLowerCase() === c.toUpperCase() ? esc(c) : `[${esc(c.toLowerCase())}${esc(c.toUpperCase())}]`)).join("");
}

function rosterOf(people: AskPeople, keep: ReadonlySet<string>): Roster {
  const ids = new Map<string, string>();
  const forms: { src: string; andrewId: string; len: number; plain: string; last: string; single?: RegExp; flags?: string }[] = [];
  const nameWords = new Map<string, Set<string>>();
  const wordsOf = new Map<string, string[]>();
  for (const s of people.students) {
    const id = s.andrewId?.trim();
    if (!id) continue;
    if (!ids.has(id.toLowerCase())) ids.set(id.toLowerCase(), id);
    // a name stored "Last, First" is read as "First Last"
    const stored = (s.name ?? "").normalize("NFC").trim();
    const comma = stored.match(/^([^,]+),\s*(.+)$/);
    const name = comma ? `${comma[2]} ${comma[1]}` : stored;
    wordsOf.set(id, nameWordsOf(name));
    for (const w of nameWordsOf(name)) {
      if ([...w].length < 3 || NOT_A_NAME.has(w) || keep.has(w)) continue;
      const set = nameWords.get(w) ?? new Set<string>();
      set.add(id);
      nameWords.set(w, set);
    }
    const ws = words(name);
    if (ws.length < 2) {
      // review 2026-11-20: a name stored as one word ("Madonna") is replaced too, as a whole word typed with a capital
      // (not a course, program, room or a word that starts a sentence), so it never goes out beside its token
      const w = ws[0];
      const f = w ? fold(w) : "";
      if (!w || [...f].length < 3 || NOT_A_NAME.has(f) || keep.has(f)) continue;
      const src = [...new Set([w, f])].map(capWordSrc).join("|");
      forms.push({ src: `(?:${src})`, andrewId: id, len: f.length + 1, plain: f, last: f, single: new RegExp(`(?<!${L})${capWordSrc(f)}(?!${L})`, "u"), flags: "gu" });
      continue;
    }
    const seen = new Set<string>();
    for (const form of [ws, words(fold(name))]) {
      const last = form[form.length - 1];
      const rest = form.slice(0, -1);
      // as stored ("First Last") and "Last, First"
      for (const src of [phraseRe(form), `${esc(last)}\\s*,\\s*${phraseRe(rest)}`]) {
        if (seen.has(src)) continue;
        seen.add(src);
        forms.push({ src, andrewId: id, len: form.join(" ").length + 1, plain: fold(ws.join(" ")), last: fold(last) });
      }
    }
  }
  forms.sort((a, b) => b.len - a.len);
  return {
    ids,
    names: forms.map((f) => ({ re: new RegExp(`(?<!${L})${f.src}(?!${L})`, f.flags ?? "giu"), andrewId: f.andrewId, plain: f.plain, last: f.last, ...(f.single ? { single: f.single } : {}) })),
    nameWords,
    wordsOf,
  };
}

/** One letter added, dropped, changed or two swapped, or the start of the word (3 letters or more): a typo of `b`. */
function nearWord(a: string, b: string): boolean {
  if (a === b || (a.length >= 3 && b.startsWith(a))) return true;
  if (a.length < 3 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/** Course titles and short names, programs and rooms, as folded words. */
function keepWordsOf(people: AskPeople): Set<string> {
  const out = new Set<string>();
  const add = (s: string | null | undefined) => {
    for (const w of fold(s ?? "").match(/[\p{L}\p{N}]+/gu) ?? []) out.add(w);
  };
  const c = people.catalog;
  for (const sec of c?.sections ?? []) {
    add(sec.title);
    add(sec.short);
    add(sec.course);
    for (const m of sec.meetings ?? []) add(m.room);
  }
  for (const p of c?.programs ?? []) add(p);
  for (const s of people.students) add(s.program);
  for (const k of people.keep ?? []) add(k);
  return out;
}

/** One hosted call's tokens. Create one per call (openPrivacyCall); drop it when the call returns. */
export class PrivacyCall {
  #byKey = new Map<string, string>(); // lower-cased Andrew ID → token
  #back = new Map<string, string>(); // token (upper case) → Andrew ID
  #roster: Roster;
  #people: AskPeople;
  #digits: number;
  #seed?: string;
  #idRe: RegExp | null;
  /** The words a person typed that name no one the term holds, found in typed text: replaced wherever they stand. */
  #neutral: { re: RegExp; to: string }[] = [];
  #typed: { raw: string; scrubbed: string }[] | null = null;

  constructor(people: AskPeople, seed?: string) {
    this.#people = people;
    this.#seed = seed;
    this.#keepCache = keepWordsOf(people);
    this.#roster = rosterOf(people, this.#keepCache);
    // 4 digits; 5 when the call may need more than 900 tokens (a tenth of the room, so draws rarely collide), and so on
    let d = 4;
    while (d < 7 && 9 * 10 ** (d - 1) < 10 * this.#roster.ids.size) d++;
    this.#digits = d;
    const all = [...this.#roster.ids.values()].sort((a, b) => b.length - a.length).map(esc);
    this.#idRe = all.length ? new RegExp(`(?<![\\w.@-])(?:${all.join("|")})(?![\\w-])`, "gi") : null;
  }

  /** Never shows the map (JSON.stringify, util.inspect). */
  toJSON(): Record<string, never> {
    return {};
  }
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return "PrivacyCall {}";
  }

  /** The token for this Andrew ID in this call (issued on first use). */
  #tokenOf(andrewId: string): string {
    const key = andrewId.toLowerCase();
    const had = this.#byKey.get(key);
    if (had) return had;
    const fixed = hooks()?.privacyToken;
    let token: string;
    if (fixed) {
      token = fixed(andrewId);
      if (this.#back.has(token.toUpperCase())) throw new Error("Two students were given the same test token.");
    } else {
      const lo = 10 ** (this.#digits - 1);
      let attempt = 0;
      do {
        const number = this.#seed
          ? lo + createHmac("sha256", this.#seed).update(JSON.stringify([key, attempt++])).digest().readUInt32BE(0) % (9 * lo)
          : randomInt(lo, lo * 10);
        token = `S_${number}`;
      }
      while (this.#back.has(token));
    }
    this.#byKey.set(key, token);
    this.#back.set(token.toUpperCase(), this.#roster.ids.get(key) ?? andrewId);
    return token;
  }

  #emails(s: string): string {
    return s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, (m) => {
      const [local, domain] = m.split("@");
      const id = this.#roster.ids.get(local.toLowerCase());
      return id && /(^|\.)cmu\.edu$/i.test(domain) ? this.#tokenOf(id) : "an email address";
    });
  }

  #ids(s: string): string {
    return this.#idRe ? s.replace(this.#idRe, (m) => this.#tokenOf(this.#roster.ids.get(m.toLowerCase()) ?? m)) : s;
  }

  #names(s: string): string {
    let out = s;
    const folded = fold(s);
    for (const n of this.#roster.names) {
      if (!folded.includes(n.last)) continue; // cheap: most names are not in the text
      n.re.lastIndex = 0;
      out = out.replace(n.re, () => this.#tokenOf(n.andrewId));
    }
    return out;
  }

  /** One typed string: emails, then the people the resolver finds, then unknown IDs and capitalised pairs. */
  #scrubTyped(raw: string): string {
    let t = this.#emails(neutralise(raw));
    const keep = this.#keepWords();
    const notName = (w: string) => {
      const p = fold(w).replace(/['’]s$/, "");
      return NOT_A_NAME.has(p) || keep.has(p);
    };
    // ID-like words that match no one (advisor-ask.ts's rule, as unknownStudentIds reads them), read before any token
    // is in the text: the person may have typed a student's ID from another term or a typo of one
    const unknownIds = [...new Set([...t.matchAll(/[A-Za-z][A-Za-z0-9._-]{1,20}/g)].map((m) => m[0].replace(/[._-]+$/, "")))].filter(
      (w) => looksLikeAndrewId(w) && !this.#roster.ids.has(w.toLowerCase()) && !keep.has(w.toLowerCase()) && !/^S_\d+$/i.test(w),
    );
    const persons: Person[] = this.#people.students.map((s) => ({ andrewId: s.andrewId, name: s.name ?? null, program: s.program }));
    /** `ids`: the roster students the span may be (a typo of another word of their name beside it is read with it) */
    const spans: { at: number; end: number; to: string; ids?: string[] }[] = [];
    // review 2026-11-20: a question names a student wherever the name stands ("does Avery have a Friday class"), so the
    // reader is asked for every capitalised name word (the reading advisor-ask.ts uses), not only where a person goes
    for (const m of resolvePeople(t, persons, this.#people.catalog, true)) {
      if (m.by === "pronoun") continue;
      const r = m.resolution;
      // a word that names no one where a person may go ("Why is ..."): kept, there is nothing to hide
      if (r.kind === "missing" && words(t.slice(m.at, m.end)).every(notName)) continue;
      let end = m.end;
      if (r.kind !== "unique") {
        // "Maxie Mam": the capitalised words right after a name that fits no one are part of it
        for (const w of t.slice(end).matchAll(/^(\s+)(\p{Lu}[\p{L}'’-]*)/gu)) {
          if (notName(w[2])) break;
          end += w[0].length;
        }
      }
      const ids = r.kind === "unique" ? [r.value.andrewId] : r.kind === "ambiguous" ? r.candidates.map((p) => p.andrewId) : undefined;
      spans.push({ at: m.at, end, to: r.kind === "unique" ? this.#tokenOf(r.value.andrewId) : r.kind === "ambiguous" ? "one of several students" : "a student", ids });
    }
    // a name the term does not hold: two capitalised words in a row that are not a course, program, room, day or month
    for (const m of t.matchAll(/(?<![\p{L}\p{N}_])(\p{Lu}[\p{L}'’-]+)\s+(\p{Lu}[\p{L}'’-]+)(?![\p{L}\p{N}_])/gu)) {
      const at = m.index!;
      const end = at + m[0].length;
      if (notName(m[1]) || notName(m[2]) || spans.some((x) => x.at < end && at < x.end)) continue;
      spans.push({ at, end, to: "a student" });
    }
    // review 2026-11-20: a roster student's first name or surname anywhere else, in any case ("avery quil", "how many
    // classes does Pike have"): that student's token, or "one of several students" when more than one has it. A word
    // that is also plain English (COMMON_LOWER) is read so only when typed with a capital.
    const ws = [...t.matchAll(/(?<![\p{L}\p{N}_])\p{L}[\p{L}'’]*/gu)].map((m) => ({ at: m.index!, end: m.index! + m[0].length, raw: m[0], w: fold(m[0]).replace(/['’]s$/, "").replace(/['’]+$/, "") }));
    const free = (at: number, end: number) => !spans.some((x) => x.at < end && at < x.end);
    for (const x of ws) {
      if (!free(x.at, x.end)) continue;
      const who = this.#roster.nameWords.get(x.w);
      if (!who || notName(x.w) || (COMMON_LOWER.has(x.w) && !/^\p{Lu}/u.test(x.raw))) continue;
      spans.push({ at: x.at, end: x.end, to: who.size === 1 ? this.#tokenOf([...who][0]) : "one of several students", ids: [...who] });
    }
    // the word right before or after a student's name, when it is a typo of another word of that name ("avery quil")
    for (const x of spans) {
      if (!x.ids) continue;
      const theirs = x.ids.flatMap((id) => this.#roster.wordsOf.get(id) ?? []);
      const typo = (y: (typeof ws)[number] | undefined, gapAt: number, gapEnd: number) =>
        !!y && free(y.at, y.end) && /^\s+$/.test(t.slice(gapAt, gapEnd)) && !notName(y.w) && theirs.some((n) => nearWord(y.w, n));
      const i = ws.findIndex((y) => y.at >= x.end);
      if (i >= 0 && typo(ws[i], x.end, ws[i].at)) {
        x.end = ws[i].end;
      }
      const j = ws.findLastIndex((y) => y.end <= x.at);
      if (j >= 0 && typo(ws[j], ws[j].end, x.at)) {
        x.at = ws[j].at;
      }
    }
    for (const x of spans.sort((a, b) => b.at - a.at)) {
      // what was replaced is replaced wherever else the prompt carries it (a first name alone, quoted elsewhere)
      this.#remember(t.slice(x.at, x.end), x.to);
      t = t.slice(0, x.at) + x.to + t.slice(x.end);
    }
    for (const w of unknownIds) {
      this.#remember(w, "a student");
      t = t.replace(new RegExp(`(?<![\\w.@-])${esc(w)}(?![\\w-])`, "gi"), "a student");
    }
    return t;
  }

  #keepCache: Set<string>;
  /** Course titles and short names, programs and rooms, as folded words. */
  #keepWords(): Set<string> {
    return this.#keepCache;
  }

  #remember(text: string, to: string): void {
    const ws = words(text.replace(/['’]s$/i, ""));
    if (!ws.length) return;
    // a name that is also a plain word ("Mark") is replaced elsewhere only with its capital ("mark final" stays)
    if (ws.length === 1 && COMMON_LOWER.has(fold(ws[0]))) {
      this.#neutral.push({ re: new RegExp(`(?<!${L})${capWordSrc(ws[0])}(?:['’]s)?(?!${L})`, "gu"), to });
      return;
    }
    this.#neutral.push({ re: new RegExp(`(?<!${L})${phraseRe(ws)}(?:['’]s)?(?!${L})`, "giu"), to });
  }

  #typedForms(): { raw: string; scrubbed: string }[] {
    if (this.#typed) return this.#typed;
    const out: { raw: string; scrubbed: string }[] = [];
    for (const t of this.#people.typed ?? []) {
      const raw = neutralise((t ?? "").normalize("NFC")).trim();
      if (!raw) continue;
      const scrubbed = this.#scrubTyped(t.normalize("NFC").trim());
      out.push({ raw, scrubbed });
      // as JSON would carry it (a schema value, a JSON prompt)
      const json = JSON.stringify(raw).slice(1, -1);
      if (json !== raw) out.push({ raw: json, scrubbed: JSON.stringify(scrubbed).slice(1, -1) });
    }
    this.#typed = out.sort((a, b) => b.raw.length - a.raw.length);
    return this.#typed;
  }

  /** Every roster ID, full name and email, and what a person typed, as the model may read it. */
  scrubText(s: string): string {
    let out = neutralise(s.normalize("NFC"));
    for (const t of this.#typedForms()) if (out.includes(t.raw)) out = out.split(t.raw).join(t.scrubbed);
    out = this.#emails(out);
    out = this.#ids(out);
    out = this.#names(out);
    for (const n of this.#neutral) out = out.replace(n.re, n.to);
    return out;
  }

  /** A JSON schema with its string values scrubbed (an enum carries Andrew IDs); property names are kept. */
  scrubSchema<T>(obj: T): T {
    // every string value scrubbed in one pass (an enum of a whole program's IDs would otherwise be thousands of passes),
    // joined by a character no value holds; one by one if any does
    const strings: string[] = [];
    const collect = (v: unknown): void => {
      if (typeof v === "string") strings.push(v);
      else if (Array.isArray(v)) v.forEach(collect);
      else if (v && typeof v === "object") Object.values(v as Record<string, unknown>).forEach(collect);
    };
    collect(obj);
    const SEP = "\u0000";
    let done = strings.some((x) => x.includes(SEP)) ? null : this.scrubText(strings.join(SEP)).split(SEP);
    if (!done || done.length !== strings.length) done = strings.map((x) => this.scrubText(x));
    let i = 0;
    const walk = (v: unknown): unknown => {
      if (typeof v === "string") return done[i++];
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)]));
      return v;
    };
    return walk(obj) as T;
  }

  /** The last check before anything is sent, stricter than the word scrub: any roster ID of 4 or more characters, or
   *  any full name, refuses the call. An ID with a digit counts anywhere, even glued inside another word
   *  ("notes_zq1001x"); an ID of letters only counts where no letter is right beside it (review 2026-11-20: an ID
   *  "even" is not in "uneven", "seat" not in "seats", so the fixed prompt text never refuses every call of a term),
   *  and "_" or a digit beside it still counts ("notes_even"). A one-word name counts as a whole word with a capital. */
  assertClean(s: string): void {
    const stripped = s.replace(PRIVACY_TOKEN_RE, " ");
    const text = fold(stripped).replace(/\s+/g, " ");
    for (const id of this.#roster.ids.keys()) {
      if (id.length < 4 || !text.includes(id)) continue;
      if (/\d/.test(id) || new RegExp(`(?<!\\p{L})${esc(id)}(?!\\p{L})`, "u").test(text)) throw new AskPrivacyError("unsent");
    }
    const kept = stripped.normalize("NFKD").replace(/\p{M}+/gu, "").replace(/\s+/g, " ");
    for (const n of this.#roster.names) {
      if (n.single ? n.single.test(kept) : text.includes(n.plain)) throw new AskPrivacyError("unsent");
    }
  }

  /** The model's text with each token mapped back to its Andrew ID. A token never issued, or a raw roster ID or full
   *  name, refuses the reply. */
  restore(text: string): string {
    if (this.#idRe) {
      this.#idRe.lastIndex = 0;
      if (this.#idRe.test(text)) throw new AskPrivacyError("raw_identity");
    }
    const folded = fold(text);
    for (const n of this.#roster.names) {
      // a one-word name is not refused in a reply: it may be a plain word at the start of a sentence
      if (n.single || !folded.includes(n.last)) continue;
      n.re.lastIndex = 0;
      if (n.re.test(text) || n.re.test(folded)) throw new AskPrivacyError("raw_identity");
    }
    return text.replace(PRIVACY_TOKEN_RE, (m) => {
      const id = this.#back.get(m.toUpperCase());
      if (!id) throw new AskPrivacyError("forged_token");
      return id;
    });
  }
}

/** Token-shaped text already in the input becomes "a code": no one can plant a token. */
function neutralise(s: string): string {
  return s.replace(PRIVACY_TOKEN_RE, "a code");
}

/** The privacy layer for one hosted call. */
export function openPrivacyCall(people: AskPeople, seed?: string): PrivacyCall {
  return new PrivacyCall(people, seed);
}
