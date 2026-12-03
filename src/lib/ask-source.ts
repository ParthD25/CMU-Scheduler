// Where a staff Ask answer came from (the route's `source`, round 8 QA A7) and the line the Ask drawer draws under it
// (AskBox). Pure: safe for node:test, the browser and the server.
//
// Schedule facts come from stored records. App rules, permissions, hints and errors are app guidance.
// Model plans use the checked label after server validation. Free-form model text keeps the unverified label.

export type AskSource = "rules" | "model" | "local" | "model_words" | "local_words" | "app";

/** The line under an answer. Ask's own model and the backup share each line: the backup is plumbing, not a chat. */
export const ASK_SOURCE_LABEL: Record<AskSource, string> = {
  rules: "from the schedule",
  model: "from the model, checked against the schedule",
  local: "from the model, checked against the schedule",
  model_words: "written by the model, not checked against the schedule",
  local_words: "written by the model, not checked against the schedule",
  app: "from the app",
};

/** The source a reply names; a reply that names none is the schedule's own (the route always names one). */
export const askSourceOf = (source: unknown): AskSource =>
  typeof source === "string" && Object.hasOwn(ASK_SOURCE_LABEL, source) ? (source as AskSource) : "rules";

/** The source of text a model wrote itself: `by` is the engine that wrote it (translateAskIntents' `source`). */
export const wordsSource = (by: "model" | "local"): AskSource => (by === "local" ? "local_words" : "model_words");

/** Round 9 (review of round 8): the line under an advisor's Ask answer the model wrote. The advisor's route keeps a
 *  model's answer only when advisor-ask.ts checkModelAnswer passes it: every ID, course and section it names is one of
 *  the rows it was sent, and it names at least one (its citations). Its numbers and its other words are not read, so
 *  the page says so in staff Ask's words. An answer built from the schedule, the app's own sentence after a model's
 *  answer was not kept (no citations), and a change the model proposed (each checked as a typed one is) get none. */
export const advisorWordsLine = (a: { source: string; citations: readonly string[]; proposals?: readonly unknown[] }): string | null =>
  a.source === "model" && !a.proposals?.length && a.citations.length > 0 ? ASK_SOURCE_LABEL.model_words : null;
