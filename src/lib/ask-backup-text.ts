// What Ask says when its model can't answer (2026-11-09), in one place for the server and the chat (pure, so a test pins
// each): Anthropic couldn't be used for this question, and the backup on the person's computer couldn't stand in
// either. Plain words, no error codes and no engine names (the owner's quiet-UX rule): what happened, that the typed
// commands, the schedule's own answers, Review and every check still work, and what to do. Which engine answered and
// why is the owner's to read, under Settings › System, never in the chat.

/** The backup's context window and output cap (local-model.ts loads it with these; the route checks a prompt against
 *  them before offering it, so a question too big for it is said so instead of silently left unanswered). */
export const LOCAL_CONTEXT = 8192;
export const LOCAL_MAX_OUTPUT = 600;
/** A prompt of this many (estimated) input tokens fits the backup, with its output and a little room. */
export const fitsBackup = (inputTokens: number): boolean => inputTokens + LOCAL_MAX_OUTPUT <= LOCAL_CONTEXT - 256;

/** Why the backup on this computer couldn't take the question: the server's (too_large: the prompt doesn't fit its
 *  context) or the chat's own reading of this computer. */
export type BackupState =
  | { kind: "none" } // the server didn't say, or the owner turned Ask's model off: no word about a backup
  | { kind: "unsupported" } // not Chrome on a computer, or no WebGPU (local-model.ts supportOf)
  | { kind: "downloading"; fraction: number | null }
  | { kind: "waiting" } // supported, not here yet: this computer starts its background download (local-model.ts shouldPrefetch)
  | { kind: "off" } // supported, but nothing will download it by itself: the switch is off, or Save-Data, too little space, the GPU lost lately
  | { kind: "ready" } // here now (it arrived after the question was sent; the chat offers it on the next question)
  | { kind: "too_large" }
  | { kind: "error" };

/** What still works, whatever the model does. */
export const ASK_STILL_WORKS = "You can still use the typed commands below, ask the schedule's own questions (schedule, sections, who is in, full, summary), and work in Review; every change is still checked against the schedule the same way.";

/** The lead sentence for each state. */
export function askDownLead(b: BackupState): string {
  switch (b.kind) {
    case "unsupported":
      return "Ask's model is unavailable right now, and this computer can't run the backup (it needs Chrome on a desktop or laptop whose graphics can run it).";
    case "downloading": {
      const pct = b.fraction !== null && Number.isFinite(b.fraction) ? Math.max(0, Math.min(99, Math.floor(b.fraction * 100))) : null;
      return `Ask's model is unavailable right now. The backup is downloading to this computer${pct !== null ? ` (${pct}% so far)` : ""}; once it is ready, Ask answers questions like this one with it.`;
    }
    case "waiting":
      return "Ask's model is unavailable right now. The backup isn't on this computer yet; it downloads in the background while you work, and Ask uses it once it is ready.";
    case "off":
      return "Ask's model is unavailable right now. The backup isn't on this computer; it can be downloaded in Settings, under \"Ask backup on this computer\".";
    case "ready":
      return "Ask's model is unavailable right now. The backup on this computer is ready now; ask again and it answers.";
    case "too_large":
      return "Ask's model is unavailable right now, and this question needs more of the schedule than the backup on this computer can read at once. Ask about one program, course or student instead.";
    case "error":
      return "Ask's model is unavailable right now, and the backup on this computer couldn't answer either.";
    default:
      return "Ask's model is unavailable right now.";
  }
}

/** The whole reply: the lead, what still works, then the hint with the typed forms (ask-plan.ts noModelHint). */
export const askDownText = (b: BackupState, hint: string): string => `${askDownLead(b)} ${ASK_STILL_WORKS}\n${hint}`;

/** The advisor's Ask has no backup: the same kind of sentence for an open question and for a change in free words. */
export const ADVISOR_MODEL_DOWN = "Ask's model is unavailable right now, so I can't work out an open question. The schedule's own answers still work: ask about one student, course or section, or try again in a few minutes.";
export const advisorChangeDown = (examples: string): string => `Ask's model is unavailable right now, so I can't read that change in free words. ${examples}`;
