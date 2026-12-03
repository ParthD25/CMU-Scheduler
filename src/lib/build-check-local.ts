import { randomBytes } from "node:crypto";
import { z } from "zod";
import { fitsBackup } from "./ask-backup-text";
import { ASK_LOCAL_TEXT_MAX, askPromptHash } from "./ask-model";
import { openPrivacyCall, PRIVACY_SYSTEM_NOTE, type AskPeople } from "./ask-privacy";
import { estimateTokens } from "./assistant-limits";
import { rememberLocalOffer, spendLocalOffer } from "./assistant-rate";
import { adminDb, assertWritable, HttpError, liveTerm, type User } from "./firebaseAdmin";
import { requireClarificationEditor } from "./scheduling-review";
import type { BuildCheckLocalOffer } from "./types";

const offerKey = z.string().regex(/^[a-f0-9]{64}$/);
const offerResponse = z.object({ offerToken: offerKey, promptHash: offerKey });
const localAnswer = offerResponse.extend({ text: z.string().max(ASK_LOCAL_TEXT_MAX) });
const STALE = "This browser check expired or the schedule changed. Check again.";

interface Scope {
  workspaceId: string;
  termId: string;
  runId: string;
  versionId: string;
}

export function readBuildCheckLocalReply(body: Record<string, unknown>) {
  if (body.localAnswer === undefined && body.localFailed === undefined) return null;
  if (body.localAnswer !== undefined && body.localFailed !== undefined) throw new HttpError(400, "Send one browser check result.");
  if (body.localFailed !== undefined) {
    const failed = offerResponse.safeParse(body.localFailed);
    if (failed.success) return { kind: "failed" as const, ...failed.data };
  } else {
    const answer = localAnswer.safeParse(body.localAnswer);
    if (answer.success) return { kind: "answer" as const, ...answer.data };
  }
  throw new HttpError(400, "The browser check result is invalid.");
}

function offerScope(user: User, scope: Scope, offerToken: string): string {
  return JSON.stringify(["build-check", user.uid, scope.workspaceId, scope.termId, scope.runId, scope.versionId, offerToken]);
}

export async function requireLiveBuildCheckLocal(user: User, scope: Scope): Promise<void> {
  const term = adminDb().collection("terms").doc(scope.termId);
  await adminDb().runTransaction(async (tx) => {
    const [termSnap, runSnap] = await tx.getAll(term, term.collection("runs").doc(scope.runId));
    const current = liveTerm(termSnap);
    if (current.workspaceId !== scope.workspaceId) throw new HttpError(404, "Term not found.");
    await requireClarificationEditor(tx, scope.workspaceId, user);
    assertWritable(current);
    if (!runSnap.exists || current.headRunId !== scope.runId || current.finalRunId === scope.runId ||
        runSnap.get("headVersionId") !== scope.versionId || runSnap.get("status") === "final") throw new HttpError(409, STALE);
  });
}

function modelInput(system: string, prompt: string, schema: Record<string, unknown>, students: AskPeople["students"], offerToken: string) {
  // A nonce unique to this offer lets the server reconstruct the pseudonyms on replay. The model sees only the
  // scrubbed fields, and the token-to-student map never leaves this request.
  const privacy = openPrivacyCall({ students, typed: [] }, offerToken);
  const scrubbedSystem = `${PRIVACY_SYSTEM_NOTE}\n${privacy.scrubText(system)}`;
  const scrubbedPrompt = privacy.scrubText(prompt);
  const scrubbedSchema = privacy.scrubSchema(schema);
  privacy.assertClean(scrubbedSystem);
  privacy.assertClean(scrubbedPrompt);
  privacy.assertClean(JSON.stringify(scrubbedSchema));
  const promptHash = askPromptHash(scrubbedSystem, JSON.stringify([scrubbedPrompt, scrubbedSchema]));
  return { privacy, system: scrubbedSystem, prompt: scrubbedPrompt, schema: scrubbedSchema, promptHash };
}

export async function offerBuildCheckLocal(user: User, scope: Scope, system: string, prompt: string, schema: Record<string, unknown>, students: AskPeople["students"]): Promise<BuildCheckLocalOffer | null> {
  const offerToken = randomBytes(32).toString("hex");
  const input = modelInput(system, prompt, schema, students, offerToken);
  const inputTokens = estimateTokens(input.system) + estimateTokens(input.prompt);
  if (!fitsBackup(inputTokens)) return null;
  await requireLiveBuildCheckLocal(user, scope);
  await rememberLocalOffer(user.email, input.promptHash, null, undefined, offerScope(user, scope, offerToken));
  return { offerToken, system: input.system, prompt: input.prompt, schema: input.schema, promptHash: input.promptHash, inputTokens };
}

export async function spendBuildCheckLocal(user: User, scope: Scope, replay: z.infer<typeof offerResponse>): Promise<void> {
  await requireLiveBuildCheckLocal(user, scope);
  const spent = await spendLocalOffer(user.email, replay.promptHash, undefined, offerScope(user, scope, replay.offerToken), true);
  if (!spent) throw new HttpError(409, STALE);
}

export function restoreBuildCheckLocal(replay: z.infer<typeof localAnswer>, system: string, prompt: string, schema: Record<string, unknown>, students: AskPeople["students"]): string {
  const input = modelInput(system, prompt, schema, students, replay.offerToken);
  if (input.promptHash !== replay.promptHash) throw new HttpError(409, STALE);
  return input.privacy.restore(replay.text);
}
