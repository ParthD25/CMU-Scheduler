// 2026-11-14: which service answers Ask's API model, told by the key's shape. The owner moved Ask to Groq the same day
// (the Anthropic account ran out of credit), on Groq's free tier: a key picks its provider by its prefix, with no
// setting or picker, whether it is the server's (one shared key for the whole app, read in secrets.ts) or one pasted
// under Settings › Model key. The rows hold no variable names: secrets.ts keeps those, beside the one place they are read.
// A leaf module with no imports: secrets.ts (the keys), ask-model.ts (the call), ask-health.ts and system-text.ts (the
// owner's lines) all read it, and secrets.ts can't import ask-model.ts, which imports secrets.ts.
export type AskProvider = "anthropic" | "groq";

export interface AskProviderRow {
  /** The service's name in Settings › System. */
  name: string;
  /** Every key of this service starts with it. */
  prefix: string;
  /** The model Ask asks. */
  model: string;
  /** What one request may hold. "input": the prompt's estimate alone (system + prompt, chars/4) at most `cap`, the
   *  rule Anthropic has had since round 6. "tpm": the service counts a request as its prompt plus its output cap
   *  against a tokens-a-minute limit and refuses a bigger one outright (Groq answers 413), so the prompt and the reply
   *  schema with the tokenizer slack, plus the output cap and `margin` for the chat framing, must fit. */
  window: { kind: "input"; cap: number } | { kind: "tpm"; tokensPerMinute: number; margin: number };
}

export const ASK_PROVIDERS: Readonly<Record<AskProvider, AskProviderRow>> = {
  anthropic: { name: "Anthropic", prefix: "sk-ant-", model: "claude-haiku-5-5", window: { kind: "input", cap: 20_000 } },
  // Groq's free tier for openai/gpt-oss-120b, as the owner's console listed it on 2026-11-14: 30 requests and 8K tokens
  // a minute, 1K requests and 200K tokens a day. The largest chat model on the tier, with JSON Schema output.
  groq: { name: "Groq", prefix: "gsk_", model: "openai/gpt-oss-120b", window: { kind: "tpm", tokensPerMinute: 8_000, margin: 300 } },
};

/** A provider as stored (system/ask_health, a pending backup offer's why): one of ASK_PROVIDERS' ids. */
export const isAskProvider = (v: unknown): v is AskProvider => typeof v === "string" && Object.hasOwn(ASK_PROVIDERS, v);

/** The provider a key belongs to, by its prefix; null for any other shape. */
export function providerOfKey(key: string): AskProvider | null {
  for (const p of Object.keys(ASK_PROVIDERS) as AskProvider[]) if (key.startsWith(ASK_PROVIDERS[p].prefix)) return p;
  return null;
}
