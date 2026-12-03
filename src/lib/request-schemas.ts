// Bounded Zod schemas for untrusted JSON (Ask, upload, and edit bodies).
// z.array() without .max() is a DoS (GHSA / zod 4.6.5); every request-body array is capped here.
import { z } from "zod";

export const ASK_ACTIONS_MAX = 2_000;
export const REQUEST_ARRAY_MAX = 100_000;
export const DATASET_PROGRAMS_MAX = 100;
export const SECTION_MEETINGS_MAX = 20;
export const ISSUES_MAX = 5_000;
export const EXEMPTION_IDS_MAX = 5_000;
export const ASK_REQUEST_MAX = 2_000;

const idField = z.string().regex(/^[A-Za-z0-9]{1,64}$/);

export const boundedArray = (max: number) => z.array(z.unknown()).max(max);

export function parseBoundedArray(value: unknown, max: number): unknown[] | null {
  const parsed = boundedArray(max).safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The staff Ask's body: the request and the term. The run and version on screen are optional (the route answers from
 *  the term's head state, so a question reaches a term with no run on screen, a final one included; ask-terms.ts). */
export const askBodySchema = z.object({
  request: z.string().trim().min(1).max(ASK_REQUEST_MAX),
  termId: idField,
  runId: idField.optional(),
  versionId: idField.optional(),
  /** The person's browser has a model loaded (issue #106): the server may offer it the prompt. */
  localModel: z.boolean().optional(),
  /** That model's answer to the offer: at most ask-model.ts ASK_LOCAL_TEXT_MAX characters, bound to the prompt by its hash. */
  localAnswer: z.object({ text: z.string().max(4000), promptHash: z.string().regex(/^[0-9a-f]{64}$/) }).optional(),
  /** 2026-11-09: that model didn't answer the offer (it failed to load or to answer, the prompt didn't fit, or the
   *  person pressed Stop while it worked): the server writes the owner's Logs entry the offer was waiting for (the
   *  Anthropic failure is still one when the person stopped the backup) and answers nothing new. */
  localFailed: z.object({ promptHash: z.string().regex(/^[0-9a-f]{64}$/), why: z.enum(["error", "too_large", "stopped"]) }).optional(),
});

export type AskBody = z.infer<typeof askBodySchema>;

export const assistantActionsSchema = boundedArray(ASK_ACTIONS_MAX);

export const exemptionAndrewIdsSchema = z.array(z.string()).max(EXEMPTION_IDS_MAX);

/** Rooms one batch PATCH /api/terms/{t}/rooms saves (2026-10-30, Ask's Room capacity workbook): 2 writes a room plus
 *  2 keeps the one transaction under Firestore's 500 (rooms-store.setRoomCaps). */
export const ROOM_CAPS_BATCH_MAX = 200;
/** The batch's shape only; each room's name and seats are checked with the single-room words (rooms-store.roomCapBody). */
export const roomCapsBatchSchema = z
  .array(z.object({ room: z.unknown(), seats: z.unknown(), expect: z.unknown().optional() }))
  .min(1)
  .max(ROOM_CAPS_BATCH_MAX);
